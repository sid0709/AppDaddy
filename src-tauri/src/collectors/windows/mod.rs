//! Windows: sysinfo for the process list, the kernel's process table for
//! counters, Win32 for package identity, ETW for network, WinVerifyTrust for
//! publishers.

mod native;
mod network;
mod signature;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

use sysinfo::System;

use crate::collectors::{
    NetworkReading, PlatformCollector, RawSample, Signature, SignatureStore, sort_installed,
};
use crate::identity::{AppIdentity, ProcessInput, windows as identity};
use crate::model::{CollectorStatus, InstalledApp, Settings};

use self::network::NetworkTrace;

pub struct WindowsCollector {
    products: HashMap<String, Option<String>>,
    signatures: SignatureStore,
    network: Option<Result<NetworkTrace, String>>,
    counters_ok: bool,
}

impl WindowsCollector {
    pub fn new() -> Self {
        Self {
            products: HashMap::new(),
            signatures: SignatureStore::new(signature::read_signature),
            network: Some(NetworkTrace::start()),
            counters_ok: true,
        }
    }

    fn product_name(&mut self, exe: &Path) -> Option<String> {
        self.products
            .entry(exe.to_string_lossy().to_ascii_lowercase())
            .or_insert_with(|| native::product_name(exe))
            .clone()
    }
}

impl PlatformCollector for WindowsCollector {
    fn platform(&self) -> &'static str {
        "win"
    }

    fn sample(&mut self, sys: &System) -> Vec<RawSample> {
        let windows = native::window_owners();
        let counters = native::process_counters();
        self.counters_ok = counters.is_some();
        let counters = counters.unwrap_or_default();
        let mut samples = Vec::with_capacity(sys.processes().len());
        for (pid, process) in sys.processes() {
            let pid = pid.as_u32();
            if pid == 0 {
                continue;
            }
            // Missing means it exited after sysinfo listed it.
            let Some(counted) = counters.get(&pid) else {
                continue;
            };
            let package = native::package_identity(pid);
            let restricted = package.is_none();
            let package = package.unwrap_or_default();
            // Parts of the kernel, such as Registry, have an empty path.
            let exe = process
                .exe()
                .filter(|exe| !exe.as_os_str().is_empty())
                .map(PathBuf::from);
            let product_name = exe.as_deref().and_then(|exe| self.product_name(exe));
            let input = ProcessInput {
                pid,
                start_time: counted.start_time,
                parent_pid: process
                    .parent()
                    .map(|parent| parent.as_u32())
                    .filter(|parent| *parent > 0),
                name: process.name().to_string_lossy().into_owned(),
                exe,
                cmd: process
                    .cmd()
                    .iter()
                    .map(|arg| arg.to_string_lossy().into_owned())
                    .collect(),
                owns_window: windows.contains(&pid),
                current_user: !restricted,
                product_name,
                aumid: package.aumid,
                package_family: package.family,
                ..ProcessInput::default()
            };
            samples.push(RawSample {
                input,
                cpu_time_ns: counted.cpu_time_ns,
                memory: counted.private_working_set,
                resident: counted.working_set,
                read_total: counted.read_total,
                write_total: counted.write_total,
                restricted: false,
            });
        }
        samples
    }

    fn network(&mut self) -> NetworkReading {
        match &self.network {
            Some(Ok(trace)) => NetworkReading::Bytes {
                by_pid: trace.take(),
                seconds: None,
            },
            Some(Err(err)) => NetworkReading::Unavailable(err.clone()),
            None => NetworkReading::Unavailable(
                "The elevated ETW session is turned off.".to_string(),
            ),
        }
    }

    fn resolve(&self, processes: &[ProcessInput]) -> Vec<AppIdentity> {
        identity::resolve(processes)
    }

    fn signature(&mut self, path: &Path) -> Option<Signature> {
        self.signatures.get(path)
    }

    fn statuses(&self) -> Vec<CollectorStatus> {
        let network = match &self.network {
            Some(Ok(_)) => ("OK", true),
            Some(Err(_)) => ("Needs admin", false),
            None => ("Off", false),
        };
        let counters = if self.counters_ok {
            ("OK", true)
        } else {
            ("Unavailable", false)
        };
        [
            ("Kernel process table", counters),
            ("ETW kernel network", network),
        ]
        .into_iter()
        .map(|(name, (state, ok))| CollectorStatus {
            name,
            state: state.to_string(),
            ok,
        })
        .collect()
    }

    fn apply_settings(&mut self, settings: &Settings) {
        match (settings.etw, &self.network) {
            (false, Some(_)) => self.network = None,
            (true, None) => self.network = Some(NetworkTrace::start()),
            _ => {}
        }
    }

    fn helper_pids(&self) -> Vec<u32> {
        Vec::new()
    }
}

/// Well-known applications at their default install locations, so they can be
/// watched before they are launched.
const KNOWN_APPS: &[(&str, &str)] = &[
    ("ProgramFiles", r"Google\Chrome\Application\chrome.exe"),
    ("LOCALAPPDATA", r"Google\Chrome\Application\chrome.exe"),
    ("ProgramFiles(x86)", r"Microsoft\Edge\Application\msedge.exe"),
    ("ProgramFiles", r"Microsoft\Edge\Application\msedge.exe"),
    ("ProgramFiles", r"Mozilla Firefox\firefox.exe"),
    ("LOCALAPPDATA", r"Programs\Microsoft VS Code\Code.exe"),
    ("ProgramFiles", r"Microsoft VS Code\Code.exe"),
    ("ProgramFiles", r"Docker\Docker\Docker Desktop.exe"),
    ("APPDATA", r"Zoom\bin\Zoom.exe"),
    ("ProgramFiles", r"Zoom\bin\Zoom.exe"),
    ("LOCALAPPDATA", r"slack\slack.exe"),
    ("LOCALAPPDATA", r"Figma\Figma.exe"),
    ("APPDATA", r"Spotify\Spotify.exe"),
];

pub fn installed_apps() -> Vec<InstalledApp> {
    let mut seen = HashSet::new();
    let apps = KNOWN_APPS
        .iter()
        .filter_map(|(variable, relative)| {
            let exe = Path::new(&std::env::var_os(variable)?).join(relative);
            if !exe.is_file() {
                return None;
            }
            let name = native::product_name(&exe)?;
            // The same key the resolver gives the app once it runs.
            let id = identity::product_key(&exe.to_string_lossy(), &name)?;
            seen.insert(id.clone()).then_some(InstalledApp { id, name })
        })
        .collect();
    sort_installed(apps)
}

/// These read the machine they run on.
#[cfg(test)]
mod tests {
    use std::path::Path;

    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

    use super::{native, signature};

    #[test]
    fn the_process_table_agrees_with_the_documented_calls() {
        let pid = std::process::id();
        let mut sys = System::new().expect("a process list");
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_cpu().with_memory(),
        );
        let table = native::process_counters().expect("a process table");
        let own = table[&pid];
        let known = sys.process(Pid::from_u32(pid)).expect("this process");
        assert!(own.start_time.abs_diff(known.start_time()) <= 1);
        assert!(own.working_set.abs_diff(known.memory()) < 8 << 20);
        assert!(own.private_working_set > 0);
        assert!(own.private_working_set <= own.working_set);

        // Services are included, with or without administrator rights.
        let measured = table.values().filter(|counters| counters.working_set > 0).count();
        assert!(measured > 20 && measured * 10 > table.len() * 9, "{measured} of {}", table.len());
    }

    #[test]
    fn a_busy_process_uses_cpu_time() {
        let pid = std::process::id();
        let read = || native::process_counters().expect("a process table")[&pid].cpu_time_ns;
        let before = read();
        let started = std::time::Instant::now();
        while started.elapsed().as_millis() < 300 {
            std::hint::black_box(started);
        }
        // Other tests share this process, so only the lower bound is certain.
        assert!(read() - before >= 150_000_000, "{} ns", read() - before);
    }

    #[test]
    fn programs_of_windows_are_named_and_signed() {
        let explorer = Path::new(r"C:\Windows\explorer.exe");
        let name = native::product_name(explorer).expect("a name");
        assert!(name.contains("Explorer"), "{name}");
        let signed = signature::read_signature(explorer);
        assert!(signed.signed);
        assert!(signed.publisher.is_some_and(|publisher| publisher.contains("Microsoft")));

        let own = std::env::current_exe().expect("this program");
        assert!(!signature::read_signature(&own).signed);
    }
}
