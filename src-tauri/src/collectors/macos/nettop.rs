//! Per-process network bytes from `nettop` in delta mode.
//!
//! `nettop` only flushes line by line on a terminal, so it runs under
//! `script(1)`. Its input must be an open pipe: given `/dev/null` it reads
//! end-of-file in a loop and burns a whole core.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::os::unix::process::CommandExt;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Instant;

use crate::collectors::NetworkReading;

#[derive(Default)]
struct Accumulator {
    by_pid: HashMap<u32, (u64, u64)>,
    seconds: f64,
    error: Option<String>,
}

pub struct Nettop {
    child: Child,
    // Held open for the life of the child; see the module comment.
    _stdin: ChildStdin,
    shared: Arc<Mutex<Accumulator>>,
}

impl Nettop {
    pub fn spawn() -> Result<Self, String> {
        let mut child = Command::new("/usr/bin/script")
            .args(["-q", "/dev/null", "/usr/bin/nettop"])
            .args(["-P", "-L", "0", "-n", "-x", "-d", "-s", "1"])
            .args(["-J", "bytes_in,bytes_out"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .map_err(|err| format!("Could not start nettop: {err}"))?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            let _ = child.kill();
            return Err("nettop produced no output".to_string());
        };
        let shared: Arc<Mutex<Accumulator>> = Arc::default();
        let reader = Arc::clone(&shared);
        std::thread::Builder::new()
            .name("nettop".to_string())
            .spawn(move || read_output(stdout, &reader))
            .map_err(|err| err.to_string())?;
        Ok(Self {
            child,
            _stdin: stdin,
            shared,
        })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    pub fn take(&self) -> NetworkReading {
        let mut state = lock(&self.shared);
        if let Some(error) = &state.error {
            return NetworkReading::Unavailable(error.clone());
        }
        NetworkReading::Bytes {
            by_pid: std::mem::take(&mut state.by_pid),
            seconds: Some(std::mem::take(&mut state.seconds)),
        }
    }
}

impl Drop for Nettop {
    fn drop(&mut self) {
        // SAFETY: the child leads its own process group, which holds nettop.
        unsafe {
            libc::killpg(self.child.id() as libc::pid_t, libc::SIGKILL);
        }
        let _ = self.child.wait();
    }
}

fn read_output(stdout: ChildStdout, shared: &Mutex<Accumulator>) {
    let mut blocks = BlockReader::default();
    let mut reader = BufReader::new(stdout);
    let mut line = Vec::new();
    loop {
        line.clear();
        // Process names are raw bytes and need not be valid UTF-8.
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => break,
            Ok(_) => {}
            Err(err) => {
                lock(shared).error = Some(format!("nettop stopped reading: {err}"));
                return;
            }
        }
        let text = String::from_utf8_lossy(&line);
        if let Some(block) = blocks.push(text.trim(), Instant::now()) {
            let mut state = lock(shared);
            state.seconds += block.seconds;
            for row in block.rows {
                let entry = state.by_pid.entry(row.pid).or_default();
                entry.0 = entry.0.saturating_add(row.bytes_in);
                entry.1 = entry.1.saturating_add(row.bytes_out);
            }
        }
    }
    lock(shared).error = Some("nettop exited.".to_string());
}

#[derive(Debug, PartialEq, Eq)]
struct Row {
    pid: u32,
    bytes_in: u64,
    bytes_out: u64,
}

struct Block {
    rows: Vec<Row>,
    seconds: f64,
}

/// Splits the stream into samples. The first one holds lifetime totals for the
/// open connections rather than a delta, so it is discarded.
#[derive(Default)]
struct BlockReader {
    headers: u32,
    last_header: Option<Instant>,
    rows: Vec<Row>,
}

impl BlockReader {
    fn push(&mut self, line: &str, now: Instant) -> Option<Block> {
        if !is_header(line) {
            if self.headers > 0
                && let Some(row) = parse_row(line)
            {
                self.rows.push(row);
            }
            return None;
        }
        let rows = std::mem::take(&mut self.rows);
        let seconds = self
            .last_header
            .map_or(0.0, |previous| now.duration_since(previous).as_secs_f64());
        self.headers = self.headers.saturating_add(1);
        self.last_header = Some(now);
        (self.headers >= 3).then_some(Block { rows, seconds })
    }
}

fn is_header(line: &str) -> bool {
    line.contains("bytes_in") && line.contains("bytes_out")
}

/// `name.pid,bytes_in,bytes_out,` where the name may itself contain commas and
/// dots, so the line is read from the right.
fn parse_row(line: &str) -> Option<Row> {
    let line = line.strip_suffix(',').unwrap_or(line);
    let mut columns = line.rsplitn(3, ',');
    let bytes_out = columns.next()?.trim().parse().ok()?;
    let bytes_in = columns.next()?.trim().parse().ok()?;
    let (_, pid) = columns.next()?.rsplit_once('.')?;
    Some(Row {
        pid: pid.trim().parse().ok()?,
        bytes_in,
        bytes_out,
    })
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use super::{BlockReader, Row, parse_row};

    #[test]
    fn rows_are_read_from_the_right() {
        assert_eq!(
            parse_row("Code Helper (Pl.54480,7,8,"),
            Some(Row { pid: 54480, bytes_in: 7, bytes_out: 8 })
        );
        assert_eq!(
            parse_row("Foo, Inc. 2.1.99,0,12,"),
            Some(Row { pid: 99, bytes_in: 0, bytes_out: 12 })
        );
        assert_eq!(parse_row(",bytes_in,bytes_out,"), None);
    }

    #[test]
    fn the_cumulative_first_block_is_skipped() {
        let start = Instant::now();
        let header = "\u{4}\u{8}\u{8},bytes_in,bytes_out,";
        let mut reader = BlockReader::default();
        let at = |seconds| start + Duration::from_secs(seconds);
        assert!(reader.push(header, at(0)).is_none());
        assert!(reader.push("launchd.1,500000,500000,", at(0)).is_none());
        assert!(reader.push(header, at(1)).is_none());
        assert!(reader.push("Google Chrome H.10858,40,5,", at(1)).is_none());
        let block = reader.push(header, at(2)).expect("second sample is complete");
        assert_eq!(block.rows, [Row { pid: 10858, bytes_in: 40, bytes_out: 5 }]);
        assert!((block.seconds - 1.0).abs() < 1e-9);
    }
}
