//! The sampling loop: collect, attribute, measure, aggregate, publish.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

use crate::aggregator::{Context, Measured, Totals, aggregate};
use crate::collectors::{NetworkReading, PlatformCollector, RawSample};
use crate::history::{History, Point, RANGE_STEPS};
use crate::identity::{AppIdentity, Source};
use crate::model::{
    AppKind, AppRow, CollectorStatus, EngineLoad, Frame, FrameRequest, Settings, Snapshot,
};
use crate::rates::{Counters, ProcessKey};
use crate::registry::{Observed, Registry};

/// How long the first pass waits so the next one has something to diff.
const PRIME_DELAY: Duration = Duration::from_millis(500);

pub enum Control {
    Settings(Settings),
    Pause(bool),
    Shutdown,
}

/// What the UI reads; updated after every pass.
#[derive(Default)]
pub struct Shared {
    pub snapshot: Snapshot,
    pub history: History,
    pub settings: Settings,
    pub paused: bool,
}

/// The result of one pass.
pub struct Tick {
    pub snapshot: Snapshot,
    pub points: Vec<(String, Point)>,
}

pub struct Engine<C: PlatformCollector> {
    sys: System,
    collector: C,
    counters: Counters,
    registry: Registry,
    totals: HashMap<String, Totals>,
    /// Network rates from the newest sample that had any.
    network_rates: HashMap<u32, (f64, f64)>,
    previous_apps: HashMap<u32, String>,
    previous_children_cpu: Option<u64>,
    /// Last reason reported for missing network data, to log it once.
    network_problem: Option<String>,
    last_tick: Instant,
    started: Instant,
    started_unix: u64,
    seq: u64,
    pub settings: Settings,
}

impl<C: PlatformCollector> Engine<C> {
    pub fn new(collector: C) -> Result<Self, String> {
        let mut sys = System::new().map_err(|err| err.to_string())?;
        sys.refresh_memory();
        Ok(Self {
            sys,
            collector,
            counters: Counters::default(),
            registry: Registry::default(),
            totals: HashMap::new(),
            network_rates: HashMap::new(),
            previous_apps: HashMap::new(),
            previous_children_cpu: None,
            network_problem: None,
            last_tick: Instant::now(),
            started: Instant::now(),
            started_unix: unix_time().as_secs(),
            seq: 0,
            settings: Settings::default(),
        })
    }

    pub fn apply_settings(&mut self, settings: Settings) {
        self.settings = settings.clamped();
        self.collector.apply_settings(&self.settings);
    }

    pub fn tick(&mut self) -> Tick {
        let now = Instant::now();
        let dt = now.duration_since(self.last_tick).as_secs_f64().max(0.001);
        self.last_tick = now;

        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            process_refresh_kind(),
        );
        let samples = self.collector.sample(&self.sys);
        let network = self.collector.network();

        let inputs: Vec<_> = samples.iter().map(|sample| sample.input.clone()).collect();
        let mut identities = self.collector.resolve(&inputs);
        self.registry.stabilise(&inputs, &mut identities);
        if self.settings.group_by_signature {
            self.merge_by_signature(&samples, &mut identities);
        }

        let (measured, network_available) = self.measure(samples, identities, network, dt);
        let engine = self.load(&measured, dt);

        let sampled_at_ms = unix_time().as_millis() as u64;
        self.observe(&measured, sampled_at_ms);

        let collector = &mut self.collector;
        let apps = aggregate(
            &measured,
            &mut Context {
                platform: collector.platform(),
                network_available,
                totals: &self.totals,
                signature: &mut |path| collector.signature(path),
            },
        );

        self.seq += 1;
        let points = apps.iter().map(|app| (app.id.clone(), point(app))).collect();
        let snapshot = Snapshot {
            seq: self.seq,
            sampled_at_ms,
            uptime_secs: self.started.elapsed().as_secs_f64(),
            logical_cpus: std::thread::available_parallelism()
                .map_or(1, |count| count.get() as u32),
            total_memory: self.sys.total_memory(),
            engine,
            collectors: self.collector.statuses(),
            apps,
            events: self.registry.events(),
        };
        Tick { snapshot, points }
    }

    /// Hands a helper executable to the one app on screen that was signed by
    /// the same team. Apps with their own bundle are never merged.
    fn merge_by_signature(&mut self, samples: &[RawSample], identities: &mut [AppIdentity]) {
        let on_screen: HashSet<String> = samples
            .iter()
            .zip(identities.iter())
            .filter(|(sample, identity)| {
                identity.is_app()
                    && (sample.input.owns_window
                        || sample.input.running_app.as_ref().is_some_and(|app| app.regular))
            })
            .map(|(_, identity)| identity.app_id.clone())
            .collect();

        let mut teams: HashMap<String, Option<AppIdentity>> = HashMap::new();
        let mut seen = HashSet::new();
        for (sample, identity) in samples.iter().zip(identities.iter()) {
            if !on_screen.contains(&identity.app_id) || !seen.insert(identity.app_id.clone()) {
                continue;
            }
            let path = identity.bundle_path.as_ref().or(sample.input.exe.as_ref());
            let team = path
                .and_then(|path| self.collector.signature(path))
                .and_then(|signature| signature.team);
            if let Some(team) = team {
                // Two apps from one vendor make the team ambiguous.
                teams
                    .entry(team)
                    .and_modify(|owner| *owner = None)
                    .or_insert_with(|| Some(identity.clone()));
            }
        }
        if teams.values().all(Option::is_none) {
            return;
        }

        for (sample, identity) in samples.iter().zip(identities.iter_mut()) {
            let bare = matches!(identity.kind, AppKind::Executable | AppKind::Orphan)
                && matches!(identity.source, Source::Path | Source::Orphan);
            if !bare || on_screen.contains(&identity.app_id) {
                continue;
            }
            let team = sample
                .input
                .exe
                .as_ref()
                .and_then(|path| self.collector.signature(path))
                .and_then(|signature| signature.team);
            if let Some(Some(owner)) = team.and_then(|team| teams.get(&team)) {
                *identity = owner.via(Source::Signature);
            }
        }
    }

    fn measure(
        &mut self,
        samples: Vec<RawSample>,
        identities: Vec<AppIdentity>,
        network: NetworkReading,
        dt: f64,
    ) -> (Vec<Measured>, bool) {
        let apps: HashMap<u32, String> = samples
            .iter()
            .zip(&identities)
            .map(|(sample, identity)| (sample.input.pid, identity.app_id.clone()))
            .collect();

        let network_available = match network {
            NetworkReading::Unavailable(reason) => {
                if self.network_problem.as_ref() != Some(&reason) {
                    eprintln!("per-app network is unavailable: {reason}");
                    self.network_problem = Some(reason);
                }
                self.network_rates.clear();
                false
            }
            NetworkReading::Bytes { by_pid, seconds } => {
                let seconds = seconds.unwrap_or(dt);
                for (pid, (rx, tx)) in &by_pid {
                    // A process may have exited since its bytes were counted.
                    let app = apps.get(pid).or_else(|| self.previous_apps.get(pid));
                    if let Some(app) = app {
                        let totals = self.totals.entry(app.clone()).or_default();
                        totals.rx = totals.rx.saturating_add(*rx);
                        totals.tx = totals.tx.saturating_add(*tx);
                    }
                }
                if seconds > 0.0 {
                    self.network_rates = by_pid
                        .into_iter()
                        .map(|(pid, (rx, tx))| {
                            (pid, (rx as f64 / seconds, tx as f64 / seconds))
                        })
                        .collect();
                }
                true
            }
        };
        self.previous_apps = apps;

        let mut live: HashSet<ProcessKey> = HashSet::with_capacity(samples.len());
        let measured = samples
            .into_iter()
            .zip(identities)
            .map(|(sample, identity)| {
                let key = (sample.input.pid, sample.input.start_time);
                live.insert(key);
                let started_while_watching = sample.input.start_time >= self.started_unix
                    && sample.input.start_time > 0;
                let [cpu_ns, read, write] = self.counters.advance(
                    key,
                    [sample.cpu_time_ns, sample.read_total, sample.write_total],
                    started_while_watching,
                );
                let totals = self.totals.entry(identity.app_id.clone()).or_default();
                totals.read = totals.read.saturating_add(read);
                totals.write = totals.write.saturating_add(write);
                let cpu = cpu_ns as f64 / (dt * 1e9) * 100.0;
                let rates = network_available.then(|| {
                    self.network_rates
                        .get(&sample.input.pid)
                        .copied()
                        .unwrap_or_default()
                });
                Measured {
                    input: sample.input,
                    identity,
                    cpu,
                    memory: sample.memory,
                    resident: sample.resident,
                    read_rate: read as f64 / dt,
                    write_rate: write as f64 / dt,
                    rx_rate: rates.map(|(rx, _)| rx),
                    tx_rate: rates.map(|(_, tx)| tx),
                    restricted: sample.restricted,
                }
            })
            .collect();
        self.counters.retain(&live);
        (measured, network_available)
    }

    /// The engine's own cost: this process, its collector subprocesses and
    /// the short-lived tools it has already waited for.
    fn load(&mut self, measured: &[Measured], dt: f64) -> EngineLoad {
        let mut ours: HashSet<u32> = self.collector.helper_pids().into_iter().collect();
        ours.insert(std::process::id());
        // nettop is a child of the `script` wrapper we spawn.
        let wrapped: Vec<u32> = measured
            .iter()
            .filter(|process| {
                process
                    .input
                    .parent_pid
                    .is_some_and(|parent| parent != std::process::id() && ours.contains(&parent))
            })
            .map(|process| process.input.pid)
            .collect();
        ours.extend(wrapped);

        let mut load = EngineLoad::default();
        for process in measured.iter().filter(|process| ours.contains(&process.input.pid)) {
            load.cpu += process.cpu;
            load.memory += process.memory;
        }
        if let Some(children) = reaped_children_cpu_ns() {
            if let Some(previous) = self.previous_children_cpu {
                load.cpu += children.saturating_sub(previous) as f64 / (dt * 1e9) * 100.0;
            }
            self.previous_children_cpu = Some(children);
        }
        load
    }

    fn observe(&mut self, measured: &[Measured], at_ms: u64) {
        let platform = self.collector.platform();
        let alive: HashSet<u32> = measured.iter().map(|process| process.input.pid).collect();
        let names: Vec<String> = measured
            .iter()
            .map(|process| crate::identity::roles::process_name(&process.input))
            .collect();
        let observed: Vec<Observed<'_>> = measured
            .iter()
            .zip(&names)
            .map(|(process, name)| {
                let parent = process.input.parent_pid;
                let parent_lost = if platform == "win" {
                    parent.is_some_and(|parent| !alive.contains(&parent))
                } else {
                    parent == Some(1)
                };
                Observed {
                    key: (process.input.pid, process.input.start_time),
                    parent_pid: parent,
                    parent_lost,
                    name,
                    identity: &process.identity,
                }
            })
            .collect();
        self.registry.update(&observed, platform, at_ms);
    }
}

fn point(app: &AppRow) -> Point {
    Point {
        cpu: app.cpu,
        memory: app.memory as f64,
        resident: app.resident as f64,
        rx: app.rx_rate,
        tx: app.tx_rate,
        read: app.read_rate,
        write: app.write_rate,
        processes: app.processes.len() as f64,
    }
}

/// The collectors read CPU, memory and I/O counters themselves.
fn process_refresh_kind() -> ProcessRefreshKind {
    ProcessRefreshKind::nothing()
        .with_exe(UpdateKind::OnlyIfNotSet)
        .with_cmd(UpdateKind::OnlyIfNotSet)
}

fn unix_time() -> Duration {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn reaped_children_cpu_ns() -> Option<u64> {
    let mut usage = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    // SAFETY: the buffer is a valid `rusage`.
    let status = unsafe { libc::getrusage(libc::RUSAGE_CHILDREN, usage.as_mut_ptr()) };
    if status != 0 {
        return None;
    }
    // SAFETY: filled on success.
    let usage = unsafe { usage.assume_init() };
    let nanos = |time: libc::timeval| {
        time.tv_sec as u64 * 1_000_000_000 + time.tv_usec as u64 * 1_000
    };
    Some(nanos(usage.ru_utime) + nanos(usage.ru_stime))
}

#[cfg(not(target_os = "macos"))]
fn reaped_children_cpu_ns() -> Option<u64> {
    None
}

pub fn lock(shared: &Mutex<Shared>) -> MutexGuard<'_, Shared> {
    shared.lock().unwrap_or_else(|err| err.into_inner())
}

/// Runs until [`Control::Shutdown`]; `on_sample` is told about each new pass.
pub fn run<C: PlatformCollector>(
    collector: C,
    shared: &Arc<Mutex<Shared>>,
    control: &Receiver<Control>,
    on_sample: impl Fn(u64),
) {
    let mut engine = match Engine::new(collector) {
        Ok(engine) => engine,
        Err(err) => {
            lock(shared).snapshot.collectors = vec![CollectorStatus {
                name: "Process list",
                state: err,
                ok: false,
            }];
            on_sample(0);
            return;
        }
    };
    engine.apply_settings(lock(shared).settings);
    engine.tick();
    let mut paused = false;
    let mut next = Instant::now() + PRIME_DELAY;

    loop {
        // Sleep until the next pass, applying anything the UI sends meanwhile.
        match control.recv_timeout(next.saturating_duration_since(Instant::now())) {
            Ok(Control::Shutdown) | Err(RecvTimeoutError::Disconnected) => return,
            Ok(Control::Settings(settings)) => {
                let previous = engine.settings.interval_ms;
                engine.apply_settings(settings);
                if engine.settings.interval_ms != previous {
                    next = Instant::now()
                        + Duration::from_millis(engine.settings.interval_ms);
                }
                continue;
            }
            Ok(Control::Pause(pause)) => {
                if paused && !pause {
                    next = Instant::now();
                }
                paused = pause;
                continue;
            }
            Err(RecvTimeoutError::Timeout) => {}
        }

        let interval = Duration::from_millis(engine.settings.interval_ms);
        next += interval;
        if next <= Instant::now() {
            next = Instant::now() + interval;
        }
        if paused {
            continue;
        }
        let tick = engine.tick();
        let seq = tick.snapshot.seq;
        {
            let mut shared = lock(shared);
            let points = tick.points.iter().map(|(id, point)| (id.as_str(), *point));
            shared.history.record(
                tick.snapshot.uptime_secs,
                interval.as_secs_f64(),
                points,
            );
            shared.snapshot = tick.snapshot;
        }
        on_sample(seq);
    }
}

/// Builds the response to the UI's `frame` request.
pub fn frame(shared: &Shared, request: &FrameRequest, platform: &'static str) -> Frame {
    let range = request.range.min(RANGE_STEPS.len() - 1);
    let apps = &shared.snapshot.apps;
    let ids: Vec<&str> = match &request.ids {
        Some(ids) => ids.iter().map(String::as_str).collect(),
        None => apps.iter().map(|app| app.id.as_str()).collect(),
    };
    let series: BTreeMap<_, _> = ids
        .into_iter()
        .map(|id| {
            (
                id.to_string(),
                shared.history.series(id, range, &request.metrics),
            )
        })
        .collect();
    let cpu_only = ["cpu".to_string()];
    let spark: BTreeMap<_, _> = apps
        .iter()
        .map(|app| {
            let cpu = shared.history.series(&app.id, 0, &cpu_only).cpu;
            (app.id.clone(), cpu[cpu.len().saturating_sub(30)..].to_vec())
        })
        .collect();
    Frame {
        platform,
        paused: shared.paused,
        interval_ms: shared.settings.interval_ms,
        snapshot: shared.snapshot.clone(),
        step_secs: RANGE_STEPS[range],
        series,
        spark,
    }
}

#[cfg(test)]
mod tests {
    use std::thread;
    use std::time::{Duration, Instant};

    use super::Engine;
    use crate::collectors::NativeCollector;

    /// `cargo test -- --ignored --nocapture` prints what this machine looks like.
    #[test]
    #[ignore = "samples the live machine"]
    fn live_sample_attributes_processes() {
        let mut engine = Engine::new(NativeCollector::new()).expect("engine");
        engine.tick();
        let mut tick = None;
        for _ in 0..5 {
            thread::sleep(Duration::from_secs(1));
            let started = Instant::now();
            tick = Some(engine.tick());
            eprintln!("pass took {:?}", started.elapsed());
        }
        let snapshot = tick.expect("a pass").snapshot;
        assert!(!snapshot.apps.is_empty());
        assert!(snapshot.engine.memory > 0);
        assert!(snapshot.apps.iter().all(|app| app.memory <= app.resident || cfg!(target_os = "macos")));

        let mut apps = snapshot.apps.clone();
        apps.sort_by(|a, b| b.memory.cmp(&a.memory));
        let mb = |bytes: u64| bytes / (1 << 20);
        eprintln!(
            "{} apps, {} processes, engine {:.1}% cpu {} MB, collectors {:?}",
            apps.len(),
            apps.iter().map(|app| app.processes.len()).sum::<usize>(),
            snapshot.engine.cpu,
            mb(snapshot.engine.memory),
            snapshot.collectors.iter().map(|c| (c.name, c.state.as_str())).collect::<Vec<_>>(),
        );
        for app in &apps {
            eprintln!(
                "{:<34} {:?} {:>3}p cpu {:>6.1} mem {:>6}MB rss {:>6}MB net {:>9.0} disk {:>8.0} conf {:.2} {}",
                app.name,
                app.kind,
                app.processes.len(),
                app.cpu,
                mb(app.memory),
                mb(app.resident),
                app.rx_rate.unwrap_or(-1.0),
                app.read_rate + app.write_rate,
                app.confidence,
                app.identifier,
            );
        }
        for name in ["Google Chrome", "Visual Studio Code", "Mail", "Claude", "Windows Explorer", "Unattributed"] {
            if let Some(app) = snapshot.apps.iter().find(|app| app.name == name) {
                eprintln!("--- {name}: {:?}", app.flag);
                for row in &app.evidence {
                    eprintln!("    {}: {} ({:?})", row.label, row.value, row.tone);
                }
                for process in app.processes.iter().take(14) {
                    eprintln!(
                        "    {:indent$}{} [{}] pid {} cpu {:.1} mem {}MB",
                        "",
                        process.name,
                        process.role,
                        process.pid,
                        process.cpu,
                        mb(process.memory),
                        indent = usize::from(process.depth) * 2,
                    );
                }
            }
        }
    }
}
