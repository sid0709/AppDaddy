//! Per-process network bytes from the kernel network ETW provider. Starting a
//! trace session needs administrator rights.

use std::collections::HashMap;
use std::mem::offset_of;
use std::sync::{Arc, Mutex, MutexGuard};

use ferrisetw::EventRecord;
use ferrisetw::parser::Parser;
use ferrisetw::provider::Provider;
use ferrisetw::schema_locator::SchemaLocator;
use ferrisetw::trace::{UserTrace, stop_trace_by_name};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Diagnostics::Etw::{EVENT_TRACE_PROPERTIES, QueryAllTracesW};

use super::native::{process_counters, wide_to_string};

/// Microsoft-Windows-Kernel-Network.
const PROVIDER: &str = "7DD42A49-5329-4832-8DFD-43D979153A88";

/// Followed by the PID of the process that owns the session.
const SESSION_PREFIX: &str = "AppDaddy-";

/// The most sessions Windows can be configured to run at once.
const MAX_SESSIONS: usize = 256;

type Bytes = Arc<Mutex<HashMap<u32, (u64, u64)>>>;

pub struct NetworkTrace {
    pending: Bytes,
    // Dropping the trace stops the session.
    _trace: UserTrace,
}

impl NetworkTrace {
    pub fn start() -> Result<Self, String> {
        stop_abandoned_sessions();
        let pending: Bytes = Arc::default();
        let shared = Arc::clone(&pending);
        let provider = Provider::by_guid(PROVIDER)
            .level(5)
            .add_callback(move |record, locator| on_event(record, locator, &shared))
            .build();
        let trace = UserTrace::new()
            .named(format!("{SESSION_PREFIX}{}", std::process::id()))
            .enable(provider)
            .start_and_process()
            .map_err(|err| format!("Network tracing needs administrator rights. {err:?}"))?;
        Ok(Self {
            pending,
            _trace: trace,
        })
    }

    /// Bytes received and sent per process since the previous call.
    pub fn take(&self) -> HashMap<u32, (u64, u64)> {
        std::mem::take(&mut *lock(&self.pending))
    }
}

/// A session outlives a process that was killed, and Windows only has room for
/// a few dozen of them.
fn stop_abandoned_sessions() {
    let Some(running) = process_counters() else {
        return;
    };
    for name in session_names() {
        let owner = name
            .strip_prefix(SESSION_PREFIX)
            .and_then(|pid| pid.parse::<u32>().ok());
        if owner.is_some_and(|pid| !running.contains_key(&pid)) {
            let _ = stop_trace_by_name(&name);
        }
    }
}

fn session_names() -> Vec<String> {
    #[repr(C)]
    #[derive(Clone)]
    struct Session {
        properties: EVENT_TRACE_PROPERTIES,
        name: [u16; 1024],
        log_file: [u16; 1024],
    }
    let mut empty = Session {
        properties: EVENT_TRACE_PROPERTIES::default(),
        name: [0; 1024],
        log_file: [0; 1024],
    };
    empty.properties.Wnode.BufferSize = size_of::<Session>() as u32;
    empty.properties.LoggerNameOffset = offset_of!(Session, name) as u32;
    empty.properties.LogFileNameOffset = offset_of!(Session, log_file) as u32;
    let mut sessions = vec![empty; MAX_SESSIONS];
    let mut pointers: Vec<*mut EVENT_TRACE_PROPERTIES> = sessions
        .iter_mut()
        .map(|session| (&raw mut *session).cast())
        .collect();
    let mut count = 0u32;
    // SAFETY: each pointer leads to a whole `Session`, whose size and name
    // offsets are set above.
    let status = unsafe { QueryAllTracesW(&mut pointers, &mut count) };
    if status != ERROR_SUCCESS {
        return Vec::new();
    }
    sessions
        .iter()
        .take(count as usize)
        .filter_map(|session| wide_to_string(&session.name))
        .collect()
}

fn on_event(record: &EventRecord, locator: &SchemaLocator, pending: &Mutex<HashMap<u32, (u64, u64)>>) {
    // TCP and UDP send and receive, over IPv4 and IPv6.
    let sent = match record.event_id() {
        10 | 26 | 42 | 58 => true,
        11 | 27 | 43 | 59 => false,
        _ => return,
    };
    let Ok(schema) = locator.event_schema(record) else {
        return;
    };
    let parser = Parser::create(record, schema.as_ref());
    let (Ok(pid), Ok(size)) = (
        parser.try_parse::<u32>("PID"),
        parser.try_parse::<u32>("size"),
    ) else {
        return;
    };
    let mut pending = lock(pending);
    let entry = pending.entry(pid).or_default();
    if sent {
        entry.1 = entry.1.saturating_add(u64::from(size));
    } else {
        entry.0 = entry.0.saturating_add(u64::from(size));
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

/// These start real sessions, so they need administrator rights, and share one
/// session name, so they need `--test-threads=1`.
#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;
    use std::time::Duration;

    use super::{NetworkTrace, SESSION_PREFIX, session_names, stop_abandoned_sessions};
    use ferrisetw::provider::Provider;
    use ferrisetw::trace::UserTrace;

    #[test]
    #[ignore = "needs administrator rights"]
    fn traffic_is_counted_for_the_process_that_caused_it() {
        const SIZE: usize = 4 << 20;
        let trace = NetworkTrace::start().expect("an elevated session");
        thread::sleep(Duration::from_secs(1));

        let listener = TcpListener::bind("127.0.0.1:0").expect("a port");
        let address = listener.local_addr().expect("an address");
        let sender = thread::spawn(move || {
            let mut stream = TcpStream::connect(address).expect("a connection");
            stream.write_all(&vec![7; SIZE]).expect("sent");
        });
        let mut received = Vec::new();
        let (mut stream, _) = listener.accept().expect("a client");
        stream.read_to_end(&mut received).expect("received");
        sender.join().expect("the sender");
        assert_eq!(received.len(), SIZE);

        // Real-time buffers are handed over about once a second.
        thread::sleep(Duration::from_secs(3));
        let counted = trace.take();
        let (rx, tx) = counted.get(&std::process::id()).copied().unwrap_or_default();
        assert!(rx >= SIZE as u64 && tx >= SIZE as u64, "rx {rx}, tx {tx}");
    }

    #[test]
    #[ignore = "needs administrator rights"]
    fn sessions_of_dead_processes_are_stopped() {
        // PIDs are multiples of four, so nothing can be running as this one.
        let name = format!("{SESSION_PREFIX}4000000001");
        let abandoned = UserTrace::new()
            .named(name.clone())
            .enable(Provider::by_guid(super::PROVIDER).build())
            .start_and_process()
            .expect("an elevated session");
        assert!(session_names().contains(&name));
        stop_abandoned_sessions();
        assert!(!session_names().contains(&name));
        drop(abandoned);
    }
}
