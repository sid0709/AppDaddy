//! Works out which application each process belongs to.
//!
//! The resolvers are pure functions over [`ProcessInput`], so the platform
//! rules can be tested without a live system.

use std::collections::HashMap;
use std::path::PathBuf;

use crate::model::AppKind;

pub mod macos;
pub mod roles;
pub mod windows;

/// What AppKit knows about a process (macOS only).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RunningApp {
    pub bundle_id: Option<String>,
    pub bundle_path: Option<PathBuf>,
    pub localized_name: Option<String>,
    /// Has a Dock icon (`NSApplicationActivationPolicyRegular`).
    pub regular: bool,
}

/// Identity signals gathered for one process.
#[derive(Clone, Debug, Default)]
pub struct ProcessInput {
    pub pid: u32,
    pub start_time: u64,
    pub parent_pid: Option<u32>,
    /// macOS "responsible process": what Activity Monitor groups by.
    pub responsible_pid: Option<u32>,
    pub name: String,
    pub exe: Option<PathBuf>,
    pub cmd: Vec<String>,
    pub running_app: Option<RunningApp>,
    pub owns_window: bool,
    /// Managed by the user's launchd domain (so not an orphan).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub launchd_job: bool,
    /// Owned by the user running the monitor.
    pub current_user: bool,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub product_name: Option<String>,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub aumid: Option<String>,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub package_family: Option<String>,
}

/// The signal that placed a process in its application.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// AppKit reports this process as the application itself.
    RunningApp,
    /// The executable lives inside the application bundle.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    BundlePath,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Package,
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    Product,
    Responsible,
    ParentChain,
    /// Signed by the same team as the application.
    Signature,
    /// A program identified by its executable path alone.
    Path,
    System,
    Orphan,
}

impl Source {
    /// Human wording used in lifecycle events.
    pub fn describe(self) -> &'static str {
        match self {
            Source::RunningApp => "bundle identifier",
            Source::BundlePath => "bundle path",
            Source::Package => "package identity",
            Source::Product => "product identity",
            Source::Responsible => "responsible process",
            Source::ParentChain => "parent chain",
            Source::Signature => "code signature",
            Source::Path => "executable path",
            Source::System => "system path",
            Source::Orphan => "no owner found",
        }
    }

    /// Weak attributions never replace an earlier one inherited from an app.
    pub fn is_weak(self) -> bool {
        matches!(self, Source::Path | Source::System | Source::Orphan)
    }

    /// Attributions that depend on a relationship that can later disappear.
    pub fn is_inherited(self) -> bool {
        matches!(
            self,
            Source::Responsible | Source::ParentChain | Source::Signature
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppIdentity {
    pub app_id: String,
    pub name: String,
    pub kind: AppKind,
    pub source: Source,
    pub bundle_id: Option<String>,
    pub bundle_path: Option<PathBuf>,
}

impl AppIdentity {
    /// The same application, reached through a different signal.
    pub fn via(&self, source: Source) -> Self {
        Self {
            source,
            ..self.clone()
        }
    }

    /// Applications that other processes may be attributed to.
    pub fn is_app(&self) -> bool {
        !matches!(self.kind, AppKind::System | AppKind::Orphan)
    }
}

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BundleMeta {
    pub bundle_id: String,
    pub name: String,
    /// `LSUIElement` or `LSBackgroundOnly`: no Dock icon.
    pub background: bool,
}

pub const SYSTEM_APP_ID: &str = "system";
pub const ORPHAN_APP_ID: &str = "orphan";

pub fn system_identity(name: &str) -> AppIdentity {
    AppIdentity {
        app_id: SYSTEM_APP_ID.to_string(),
        name: name.to_string(),
        kind: AppKind::System,
        source: Source::System,
        bundle_id: None,
        bundle_path: None,
    }
}

pub fn orphan_identity() -> AppIdentity {
    AppIdentity {
        app_id: ORPHAN_APP_ID.to_string(),
        name: "Unattributed".to_string(),
        kind: AppKind::Orphan,
        source: Source::Orphan,
        bundle_id: None,
        bundle_path: None,
    }
}

pub fn pid_index(processes: &[ProcessInput]) -> HashMap<u32, usize> {
    processes
        .iter()
        .enumerate()
        .map(|(index, process)| (process.pid, index))
        .collect()
}

/// A recycled parent PID would have started after its "child".
pub fn start_order_ok(parent: &ProcessInput, child: &ProcessInput) -> bool {
    parent.start_time == 0 || child.start_time == 0 || parent.start_time <= child.start_time
}
