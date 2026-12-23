//! Platform collectors. Each one turns native process, network and identity
//! data into the same [`RawSample`]s; everything above this layer is shared.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex, MutexGuard};

use sysinfo::System;

use crate::identity::{AppIdentity, ProcessInput};
use crate::model::{CollectorStatus, InstalledApp, Settings};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[cfg(target_os = "macos")]
pub use macos::{MacCollector as NativeCollector, installed_apps};
#[cfg(target_os = "windows")]
pub use windows::{WindowsCollector as NativeCollector, installed_apps};

/// One process as the operating system reports it in a single pass.
#[derive(Clone, Debug, Default)]
pub struct RawSample {
    pub input: ProcessInput,
    /// Cumulative CPU time.
    pub cpu_time_ns: u64,
    pub memory: u64,
    pub resident: u64,
    pub read_total: u64,
    pub write_total: u64,
    /// Another user's process: only CPU time and resident size are readable.
    pub restricted: bool,
}

/// Bytes moved by each process since the previous call.
#[derive(Debug)]
pub enum NetworkReading {
    Bytes {
        by_pid: HashMap<u32, (u64, u64)>,
        /// Seconds the bytes were counted over; `None` means since the
        /// previous call, zero means nothing new has arrived.
        seconds: Option<f64>,
    },
    Unavailable(String),
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Signature {
    pub signed: bool,
    /// Signed locally without a certificate chain.
    pub adhoc: bool,
    pub publisher: Option<String>,
    /// Developer team (macOS) or certificate subject (Windows).
    pub team: Option<String>,
}

pub trait PlatformCollector {
    fn platform(&self) -> &'static str;
    fn sample(&mut self, sys: &System) -> Vec<RawSample>;
    fn network(&mut self) -> NetworkReading;
    fn resolve(&self, processes: &[ProcessInput]) -> Vec<AppIdentity>;
    /// The cached signature of an executable or bundle. Unknown paths are
    /// read in the background and answered on a later call.
    fn signature(&mut self, path: &Path) -> Option<Signature>;
    fn statuses(&self) -> Vec<CollectorStatus>;
    fn apply_settings(&mut self, settings: &Settings);
    /// Subprocesses the collector runs, counted as engine overhead.
    fn helper_pids(&self) -> Vec<u32>;
}

/// Reads signatures on a worker thread so a slow disk never stalls sampling.
pub struct SignatureStore {
    cache: Arc<Mutex<HashMap<PathBuf, Option<Signature>>>>,
    requests: Sender<PathBuf>,
}

impl SignatureStore {
    pub fn new(read: fn(&Path) -> Signature) -> Self {
        let cache: Arc<Mutex<HashMap<PathBuf, Option<Signature>>>> = Arc::default();
        let (requests, queue) = channel::<PathBuf>();
        let shared = Arc::clone(&cache);
        std::thread::Builder::new()
            .name("signatures".to_string())
            .spawn(move || {
                for path in queue {
                    let signature = read(&path);
                    lock(&shared).insert(path, Some(signature));
                }
            })
            .ok();
        Self { cache, requests }
    }

    pub fn get(&self, path: &Path) -> Option<Signature> {
        let mut cache = lock(&self.cache);
        if let Some(known) = cache.get(path) {
            return known.clone();
        }
        cache.insert(path.to_path_buf(), None);
        let _ = self.requests.send(path.to_path_buf());
        None
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|err| err.into_inner())
}

/// Shared by the installed-application scanners.
pub(crate) fn sort_installed(mut apps: Vec<InstalledApp>) -> Vec<InstalledApp> {
    apps.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    apps.dedup_by(|next, first| next.id == first.id);
    apps
}
