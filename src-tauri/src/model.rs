//! Cross-platform data model shared by the engine and the UI.
//!
//! Units: CPU is percent of one logical core (a process using two cores
//! reports 200), memory and totals are bytes, rates are bytes per second.

use serde::{Deserialize, Serialize};

/// How an application row was identified.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AppKind {
    /// A macOS application bundle.
    Bundle,
    /// A packaged (MSIX / AppX) Windows application.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Package,
    /// A standalone program identified by its executable or product.
    Executable,
    /// Shared operating-system services, grouped under one row.
    System,
    /// Processes that could not be tied to an application.
    Orphan,
}

/// Colour of the dot next to an identity signal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Tone {
    Ok,
    Warn,
    Accent,
    Muted,
}

/// One signal that contributed to (or failed to contribute to) an identity.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Evidence {
    pub label: String,
    pub value: String,
    pub tone: Tone,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessRow {
    pub pid: u32,
    pub name: String,
    pub role: &'static str,
    /// 0 for the application's main process, 1 for its children, and so on.
    pub depth: u8,
    pub cpu: f64,
    pub memory: u64,
    pub resident: u64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppRow {
    pub id: String,
    pub name: String,
    pub kind: AppKind,
    /// Short badge such as `VM`, `Ambiguous` or `Shared`.
    pub flag: Option<&'static str>,
    pub note: Option<String>,
    pub confidence: f64,
    /// Bundle identifier, package family or executable path.
    pub identifier: String,
    pub evidence: Vec<Evidence>,
    pub cpu: f64,
    /// Physical footprint (macOS) or private working set (Windows).
    pub memory: u64,
    /// Sum of resident set sizes, which counts shared pages repeatedly.
    pub resident: u64,
    pub rx_rate: Option<f64>,
    pub tx_rate: Option<f64>,
    pub read_rate: f64,
    pub write_rate: f64,
    pub rx_total: Option<u64>,
    pub tx_total: Option<u64>,
    pub read_total: u64,
    pub write_total: u64,
    pub processes: Vec<ProcessRow>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum EventKind {
    Spawned,
    Exited,
    Regrouped,
    Orphaned,
    Identified,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub id: u64,
    pub at_ms: u64,
    pub kind: EventKind,
    pub text: String,
    pub pid: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct CollectorStatus {
    pub name: &'static str,
    pub state: String,
    pub ok: bool,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineLoad {
    /// Percent of one core used by the engine and its collector processes.
    pub cpu: f64,
    pub memory: u64,
}

/// An installed application, used to offer apps that are not running yet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct InstalledApp {
    pub id: String,
    pub name: String,
}

/// Everything measured in one collector pass.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub seq: u64,
    pub sampled_at_ms: u64,
    pub uptime_secs: f64,
    pub logical_cpus: u32,
    pub total_memory: u64,
    pub engine: EngineLoad,
    pub collectors: Vec<CollectorStatus>,
    pub apps: Vec<AppRow>,
    pub events: Vec<Event>,
}

/// One application's history at one resolution: 60 buckets, oldest first.
/// `None` marks a bucket with no sample (not running, or not yet monitored).
#[derive(Clone, Debug, Default, Serialize)]
pub struct Series {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub cpu: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub mem: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rss: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub rx: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tx: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub read: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub write: Vec<Option<f64>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub count: Vec<Option<f64>>,
}

/// What the UI wants back from the `frame` command.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FrameRequest {
    /// Index into [`crate::history::RANGE_STEPS`].
    pub range: usize,
    /// Applications to return history for; `None` means all of them.
    pub ids: Option<Vec<String>>,
    /// Series names to fill (`cpu`, `mem`, `rss`, `rx`, `tx`, `read`,
    /// `write`, `count`); empty means every series.
    pub metrics: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub platform: &'static str,
    pub paused: bool,
    pub interval_ms: u64,
    pub snapshot: Snapshot,
    pub step_secs: u64,
    pub series: std::collections::BTreeMap<String, Series>,
    /// Last 30 one-second CPU values per application, for sparklines.
    pub spark: std::collections::BTreeMap<String, Vec<Option<f64>>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub interval_ms: u64,
    /// Merge background helpers into the one app signed by the same team.
    pub group_by_signature: bool,
    /// Per-app network on Windows uses a kernel ETW session.
    pub etw: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            interval_ms: 1000,
            group_by_signature: true,
            etw: true,
        }
    }
}

impl Settings {
    /// Keeps the sampling interval inside the range the engine supports.
    pub fn clamped(mut self) -> Self {
        self.interval_ms = self.interval_ms.clamp(500, 10_000);
        self
    }
}
