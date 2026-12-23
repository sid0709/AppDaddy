//! macOS: sysinfo for the process list, libproc for counters, AppKit and
//! CoreGraphics for identity, `nettop` for network and `ps` for processes
//! owned by other users.

mod appkit;
mod bundles;
mod codesign;
mod libproc;
mod nettop;
mod system;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use sysinfo::System;

pub use bundles::installed_apps;

use self::bundles::PlistBundleCatalog;
use self::libproc::{Responsibility, Timebase};
use self::nettop::Nettop;
use crate::collectors::{
    NetworkReading, PlatformCollector, RawSample, Signature, SignatureStore,
};
use crate::identity::{AppIdentity, ProcessInput, macos};
use crate::model::{CollectorStatus, Settings};

const WINDOW_REFRESH: Duration = Duration::from_secs(3);

pub struct MacCollector {
    timebase: Timebase,
    responsibility: Responsibility,
    bundles: PlistBundleCatalog,
    signatures: SignatureStore,
    nettop: Result<Nettop, String>,
    /// Responsibility is fixed for the life of a process.
    responsible: HashMap<(u32, u64), Option<u32>>,
    window_owners: HashSet<u32>,
    windows_read_at: Option<Instant>,
    launchd: HashSet<u32>,
    /// Processes already checked against the launchd job list.
    launchd_checked: HashSet<(u32, u64)>,
    appkit_apps: usize,
    network_ok: bool,
}

impl MacCollector {
    pub fn new() -> Self {
        Self {
            timebase: Timebase::current(),
            responsibility: Responsibility::load(),
            bundles: PlistBundleCatalog::default(),
            signatures: SignatureStore::new(codesign::read_signature),
            nettop: Nettop::spawn(),
            responsible: HashMap::new(),
            window_owners: HashSet::new(),
            windows_read_at: None,
            launchd: HashSet::new(),
            launchd_checked: HashSet::new(),
            appkit_apps: 0,
            network_ok: true,
        }
    }

    fn refresh_window_owners(&mut self) {
        let stale = self
            .windows_read_at
            .is_none_or(|at| at.elapsed() >= WINDOW_REFRESH);
        if stale {
            self.window_owners = appkit::window_owners();
            self.windows_read_at = Some(Instant::now());
        }
    }

    /// Fills in other users' processes, which libproc refuses to describe.
    fn fill_restricted(samples: &mut [RawSample]) {
        if !samples.iter().any(|sample| sample.restricted) {
            return;
        }
        let rows = system::ps_usage();
        for sample in samples.iter_mut().filter(|sample| sample.restricted) {
            let Some(row) = rows.get(&sample.input.pid) else {
                continue;
            };
            sample.cpu_time_ns = row.cpu_ns;
            sample.resident = row.resident;
            sample.memory = row.resident;
            if sample.input.parent_pid.is_none() && row.parent_pid > 0 {
                sample.input.parent_pid = Some(row.parent_pid);
            }
        }
    }

    /// `launchctl` only runs when there is a new candidate to check.
    fn mark_launchd_jobs(&mut self, samples: &mut [RawSample]) {
        let candidate = |sample: &RawSample| {
            sample.input.current_user && sample.input.parent_pid == Some(1)
        };
        let unchecked = samples.iter().any(|sample| {
            candidate(sample)
                && !self
                    .launchd_checked
                    .contains(&(sample.input.pid, sample.input.start_time))
        });
        if unchecked {
            self.launchd = system::launchd_jobs();
            self.launchd_checked = samples
                .iter()
                .filter(|sample| candidate(sample))
                .map(|sample| (sample.input.pid, sample.input.start_time))
                .collect();
        }
        for sample in samples.iter_mut() {
            sample.input.launchd_job = self.launchd.contains(&sample.input.pid);
        }
    }
}

impl PlatformCollector for MacCollector {
    fn platform(&self) -> &'static str {
        "mac"
    }

    fn sample(&mut self, sys: &System) -> Vec<RawSample> {
        let running = appkit::running_apps();
        self.appkit_apps = running.len();
        self.refresh_window_owners();

        let mut samples = Vec::with_capacity(sys.processes().len());
        for (pid, process) in sys.processes() {
            let pid = pid.as_u32();
            if pid == 0 {
                continue;
            }
            let start_time = process.start_time();
            let usage = libproc::usage(pid, self.timebase);
            let responsible_pid = *self
                .responsible
                .entry((pid, start_time))
                .or_insert_with(|| self.responsibility.of(pid));
            let input = ProcessInput {
                pid,
                start_time,
                parent_pid: process
                    .parent()
                    .map(|parent| parent.as_u32())
                    .filter(|parent| *parent > 0),
                responsible_pid,
                name: process.name().to_string_lossy().into_owned(),
                exe: process.exe().map(PathBuf::from),
                cmd: process
                    .cmd()
                    .iter()
                    .map(|arg| arg.to_string_lossy().into_owned())
                    .collect(),
                running_app: running.get(&pid).cloned(),
                owns_window: self.window_owners.contains(&pid),
                current_user: usage.is_some(),
                ..ProcessInput::default()
            };
            samples.push(RawSample {
                input,
                cpu_time_ns: usage.map_or(0, |usage| usage.cpu_ns),
                memory: usage.map_or(0, |usage| usage.footprint),
                resident: usage.map_or(0, |usage| usage.resident),
                read_total: usage.map_or(0, |usage| usage.read),
                write_total: usage.map_or(0, |usage| usage.written),
                restricted: usage.is_none(),
            });
        }

        let live: HashSet<(u32, u64)> = samples
            .iter()
            .map(|sample| (sample.input.pid, sample.input.start_time))
            .collect();
        self.responsible.retain(|key, _| live.contains(key));
        Self::fill_restricted(&mut samples);
        self.mark_launchd_jobs(&mut samples);
        samples
    }

    fn network(&mut self) -> NetworkReading {
        let reading = match &self.nettop {
            Ok(nettop) => nettop.take(),
            Err(err) => NetworkReading::Unavailable(err.clone()),
        };
        self.network_ok = !matches!(reading, NetworkReading::Unavailable(_));
        reading
    }

    fn resolve(&self, processes: &[ProcessInput]) -> Vec<AppIdentity> {
        macos::resolve(processes, &self.bundles)
    }

    fn signature(&mut self, path: &Path) -> Option<Signature> {
        self.signatures.get(path)
    }

    fn statuses(&self) -> Vec<CollectorStatus> {
        let status = |name, ok: bool, problem: &str| CollectorStatus {
            name,
            ok,
            state: if ok { "OK" } else { problem }.to_string(),
        };
        vec![
            status("libproc", true, ""),
            status("Network Statistics", self.network_ok, "Unavailable"),
            status("AppKit", self.appkit_apps > 0, "No data"),
        ]
    }

    fn apply_settings(&mut self, _settings: &Settings) {}

    fn helper_pids(&self) -> Vec<u32> {
        self.nettop.iter().map(Nettop::pid).collect()
    }
}
