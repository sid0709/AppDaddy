//! The two system tools the collector relies on.

use std::collections::{HashMap, HashSet};
use std::process::Command;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PsRow {
    pub parent_pid: u32,
    pub cpu_ns: u64,
    pub resident: u64,
}

/// `ps` is setuid root, so unlike libproc it can see CPU time and memory of
/// processes owned by other users.
pub fn ps_usage() -> HashMap<u32, PsRow> {
    let output = Command::new("/bin/ps")
        .args(["-A", "-o", "pid=,ppid=,cputime=,rss="])
        .output();
    let Ok(output) = output else {
        return HashMap::new();
    };
    parse_ps(&String::from_utf8_lossy(&output.stdout))
}

fn parse_ps(text: &str) -> HashMap<u32, PsRow> {
    text.lines()
        .filter_map(|line| {
            let mut columns = line.split_whitespace();
            let pid = columns.next()?.parse().ok()?;
            let parent_pid = columns.next()?.parse().ok()?;
            let cpu_ns = parse_cpu_time(columns.next()?)?;
            let kilobytes: u64 = columns.next()?.parse().ok()?;
            Some((
                pid,
                PsRow {
                    parent_pid,
                    cpu_ns,
                    resident: kilobytes.saturating_mul(1024),
                },
            ))
        })
        .collect()
}

/// `minutes:seconds.hundredths`, or with a leading hours field.
fn parse_cpu_time(text: &str) -> Option<u64> {
    let mut seconds = 0.0f64;
    for part in text.split(':') {
        seconds = seconds * 60.0 + part.parse::<f64>().ok()?;
    }
    Some((seconds * 1e9).round() as u64)
}

/// PIDs of the services launchd runs for this user. They have launchd as their
/// parent without being orphans.
pub fn launchd_jobs() -> HashSet<u32> {
    let Ok(output) = Command::new("/bin/launchctl").arg("list").output() else {
        return HashSet::new();
    };
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.split_whitespace().next()?.parse().ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{PsRow, parse_ps};

    #[test]
    fn cpu_time_and_memory_are_converted() {
        let rows = parse_ps("    1     0  36:31.31   6032\n  420     1 1262:45.55  68288\nbad line\n");
        assert_eq!(
            rows[&1],
            PsRow {
                parent_pid: 0,
                cpu_ns: 2_191_310_000_000,
                resident: 6_176_768,
            }
        );
        assert_eq!(rows[&420].cpu_ns, 75_765_550_000_000);
        assert_eq!(rows.len(), 2);
    }
}
