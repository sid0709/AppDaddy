//! macOS attribution rules, strongest signal first:
//!
//! 1. AppKit / `Info.plist` identify the bundle the process belongs to.
//! 2. The kernel's *responsible process* (XPC services, spawned tools).
//! 3. The parent chain.
//! 4. Fallbacks: system services, orphans, standalone executables.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

use std::path::{Path, PathBuf};

use super::{
    AppIdentity, BundleMeta, ProcessInput, Source, orphan_identity, pid_index, start_order_ok,
    system_identity,
};
use crate::model::AppKind;

pub const SYSTEM_NAME: &str = "macOS System";

pub trait BundleCatalog {
    fn lookup(&self, bundle_path: &Path) -> Option<BundleMeta>;
}

/// What a process's own executable says about it.
enum Direct {
    Strong(AppIdentity),
    /// A developer tool shipped inside an app (Xcode's `git`); whoever
    /// launched it owns it, and the enclosing app is only a last resort.
    Weak(AppIdentity),
    None,
}

pub fn resolve<'a>(processes: &'a [ProcessInput], bundles: &'a dyn BundleCatalog) -> Vec<AppIdentity> {
    let direct = processes
        .iter()
        .map(|process| direct_identity(process, bundles))
        .collect();
    let mut resolver = Resolver {
        processes,
        index: pid_index(processes),
        direct,
        bundles,
        done: vec![None; processes.len()],
        visiting: vec![false; processes.len()],
    };
    (0..processes.len())
        .map(|position| resolver.identify(position, 0))
        .collect()
}

struct Resolver<'a> {
    processes: &'a [ProcessInput],
    bundles: &'a dyn BundleCatalog,
    index: std::collections::HashMap<u32, usize>,
    direct: Vec<Direct>,
    done: Vec<Option<AppIdentity>>,
    visiting: Vec<bool>,
}

/// Deeper chains than this are almost certainly a cycle.
const MAX_DEPTH: usize = 48;

impl Resolver<'_> {
    fn identify(&mut self, position: usize, depth: usize) -> AppIdentity {
        if let Some(done) = &self.done[position] {
            return done.clone();
        }
        if self.visiting[position] || depth > MAX_DEPTH {
            return self.fallback(position);
        }
        self.visiting[position] = true;
        let identity = match &self.direct[position] {
            Direct::Strong(identity) => identity.clone(),
            Direct::Weak(_) | Direct::None => self
                .inherited(position, depth)
                .unwrap_or_else(|| self.fallback(position)),
        };
        self.visiting[position] = false;
        self.done[position] = Some(identity.clone());
        identity
    }

    fn inherited(&mut self, position: usize, depth: usize) -> Option<AppIdentity> {
        let process = &self.processes[position];
        let pid = process.pid;
        let parent_pid = process.parent_pid;

        if let Some(responsible) = process.responsible_pid.filter(|other| *other != pid)
            && let Some(&owner) = self.index.get(&responsible)
        {
            let identity = self.identify(owner, depth + 1);
            if identity.is_app() {
                return Some(identity.via(Source::Responsible));
            }
        }

        // pid 1 is launchd: it adopts orphans and starts services, so it
        // never says anything about ownership.
        let parent = parent_pid
            .filter(|parent| *parent > 1 && *parent != pid)
            .and_then(|parent| self.index.get(&parent).copied())?;
        if !start_order_ok(&self.processes[parent], &self.processes[position]) {
            return None;
        }
        let identity = self.identify(parent, depth + 1);
        match identity.kind {
            AppKind::System => None,
            AppKind::Orphan => Some(identity.via(Source::Orphan)),
            _ => Some(identity.via(Source::ParentChain)),
        }
    }

    fn fallback(&self, position: usize) -> AppIdentity {
        if let Direct::Weak(identity) = &self.direct[position] {
            return identity.clone();
        }
        let process = &self.processes[position];
        let Some(exe) = &process.exe else {
            return if process.current_user {
                orphan_identity()
            } else {
                system_identity(SYSTEM_NAME)
            };
        };
        if is_system_exe(exe) {
            return system_identity(SYSTEM_NAME);
        }
        if is_orphan(process) {
            return orphan_identity();
        }
        executable_identity(exe, self.bundles)
    }
}

/// Reparented to launchd, not a launchd service, and nobody else is
/// responsible for it: its owner is unknown.
fn is_orphan(process: &ProcessInput) -> bool {
    process.current_user
        && process.parent_pid == Some(1)
        && !process.launchd_job
        && process
            .responsible_pid
            .is_none_or(|responsible| responsible == process.pid)
}

fn direct_identity(process: &ProcessInput, bundles: &dyn BundleCatalog) -> Direct {
    if let Some(identity) = running_app_identity(process, bundles) {
        return Direct::Strong(identity);
    }
    let Some(exe) = &process.exe else {
        return Direct::None;
    };
    let Some((path, toolchain)) = owning_bundle(exe, bundles) else {
        return Direct::None;
    };
    if is_system_bundle(&path) && !user_facing(process) {
        return Direct::None;
    }
    let identity = bundle_identity(&path, bundles.lookup(&path), None, Source::BundlePath);
    if toolchain {
        Direct::Weak(identity)
    } else {
        Direct::Strong(identity)
    }
}

fn running_app_identity(
    process: &ProcessInput,
    bundles: &dyn BundleCatalog,
) -> Option<AppIdentity> {
    let running = process.running_app.as_ref()?;
    let path = running.bundle_path.as_ref()?;
    if !is_app_dir(path) {
        return None;
    }
    let meta = bundles.lookup(path);
    let bundle_id = running
        .bundle_id
        .clone()
        .or_else(|| meta.as_ref().map(|item| item.bundle_id.clone()));
    if is_helper_bundle(path, bundle_id.as_deref()) {
        return None;
    }
    if is_system_bundle(path) && !user_facing(process) {
        return None;
    }
    // Login items and other apps nested inside an app belong to the outer one.
    if let Some((outer, false)) = owning_bundle(path, bundles)
        && outer != *path
    {
        return Some(bundle_identity(
            &outer,
            bundles.lookup(&outer),
            None,
            Source::RunningApp,
        ));
    }
    Some(bundle_identity(path, meta, bundle_id, Source::RunningApp))
}

fn user_facing(process: &ProcessInput) -> bool {
    process.owns_window || process.running_app.as_ref().is_some_and(|app| app.regular)
}

fn bundle_identity(
    path: &Path,
    meta: Option<BundleMeta>,
    bundle_id: Option<String>,
    source: Source,
) -> AppIdentity {
    let bundle_id = bundle_id.or_else(|| meta.as_ref().map(|item| item.bundle_id.clone()));
    AppIdentity {
        app_id: bundle_id
            .clone()
            .unwrap_or_else(|| format!("bundle:{}", path.display())),
        name: display_name(path, meta.as_ref()),
        kind: AppKind::Bundle,
        source,
        bundle_id,
        bundle_path: Some(path.to_path_buf()),
    }
}

fn executable_identity(exe: &Path, bundles: &dyn BundleCatalog) -> AppIdentity {
    let file = exe
        .file_name()
        .and_then(|file| file.to_str())
        .unwrap_or("Program");
    let name = wrapper_name(exe, bundles).unwrap_or_else(|| readable_name(file));
    AppIdentity {
        app_id: format!("exe:{}", exe.display()),
        name,
        kind: AppKind::Executable,
        source: Source::Path,
        bundle_id: None,
        bundle_path: None,
    }
}

/// Extensions and services are not applications, but their wrapper often
/// carries a proper name ("OBS Virtual Camera").
fn wrapper_name(exe: &Path, bundles: &dyn BundleCatalog) -> Option<String> {
    let wrapper = exe.ancestors().find(|item| {
        matches!(
            item.extension().and_then(|ext| ext.to_str()),
            Some("systemextension" | "appex" | "xpc")
        )
    })?;
    let name = bundles.lookup(wrapper)?.name;
    (!name.is_empty() && !is_identifier(&name)).then_some(name)
}

/// A reverse-DNS identifier such as `com.vendor.Tool.helper`.
fn is_identifier(name: &str) -> bool {
    let mut parts = name.split('.');
    matches!(
        parts.next(),
        Some("com" | "org" | "net" | "io" | "ai" | "app" | "dev" | "co" | "me")
    ) && parts.count() >= 2
}

/// Privileged helpers are often named by identifier; `com.vendor.Some-Tool.helper`
/// reads better as "Some Tool helper".
fn readable_name(file: &str) -> String {
    if !is_identifier(file) {
        return file.to_string();
    }
    let parts: Vec<&str> = file.split('.').collect();
    let last = parts[parts.len() - 1];
    let generic = ["helper", "agent", "daemon", "service", "xpc"]
        .iter()
        .any(|word| last.eq_ignore_ascii_case(word));
    let kept = if generic { 2 } else { 1 };
    parts[parts.len() - kept..].join(" ").replace(['-', '_'], " ")
}

/// The name Finder shows, except where the folder name is an identifier
/// (`zoom.us`) or a short form of the product name (`Docker`).
pub fn display_name(path: &Path, meta: Option<&BundleMeta>) -> String {
    let file = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Application");
    let stem = file.strip_suffix(".bundle").unwrap_or(file);
    let stem = stem.strip_suffix(".app").unwrap_or(stem);
    if let Some(meta) = meta
        && !meta.name.is_empty()
    {
        let extends_stem = meta.name.len() > stem.len() && meta.name.starts_with(stem);
        if extends_stem || stem.contains('.') {
            return meta.name.clone();
        }
    }
    stem.to_string()
}

fn is_app_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.ends_with(".app") || name.ends_with(".app.bundle"))
}

/// The application that owns `path`, and whether `path` is merely a developer
/// tool shipped inside it.
pub fn owning_bundle(path: &Path, bundles: &dyn BundleCatalog) -> Option<(PathBuf, bool)> {
    let mut apps: Vec<&Path> = path.ancestors().filter(|item| is_app_dir(item)).collect();
    apps.reverse();
    let outermost = *apps.first()?;

    // Xcode ships whole applications (Simulator, Instruments) that are their
    // own apps, and command line tools that are not.
    let text = path.to_string_lossy();
    for marker in ["/Contents/Developer/Applications/", "/Contents/Applications/"] {
        if text.contains(marker)
            && let Some(nested) = apps.iter().find(|item| {
                item.parent()
                    .is_some_and(|parent| format!("{}/", parent.display()).ends_with(marker))
            })
        {
            return Some((nested.to_path_buf(), false));
        }
    }
    if text.contains("/Contents/Developer/") {
        return Some((outermost.to_path_buf(), true));
    }

    let chosen = apps
        .iter()
        .find(|item| {
            let id = bundles.lookup(item).map(|meta| meta.bundle_id);
            !is_helper_bundle(item, id.as_deref())
        })
        .copied()
        .unwrap_or(outermost);
    Some((chosen.to_path_buf(), false))
}

fn is_helper_bundle(bundle_path: &Path, bundle_id: Option<&str>) -> bool {
    if bundle_path
        .components()
        .any(|component| component.as_os_str() == "Helpers")
    {
        return true;
    }
    if let Some(bundle_id) = bundle_id {
        let id = bundle_id.to_ascii_lowercase();
        if id.ends_with(".helper") || id.contains(".helper.") {
            return true;
        }
    }
    bundle_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .is_some_and(|stem| stem.to_ascii_lowercase().contains("helper"))
}

/// Bundles that are part of the OS itself; only the ones with a user
/// interface are listed as applications.
pub fn is_system_bundle(path: &Path) -> bool {
    let text = path.to_string_lossy();
    [
        "/System/Library/",
        "/System/iOSSupport/",
        "/System/Volumes/Preboot/Cryptexes/OS/",
        "/System/Cryptexes/OS/",
        "/usr/",
        "/Library/Apple/",
    ]
    .iter()
    .any(|prefix| text.starts_with(prefix))
}

pub fn is_system_exe(exe: &Path) -> bool {
    let text = exe.to_string_lossy();
    if text.starts_with("/usr/local/") {
        return false;
    }
    [
        "/System/",
        "/usr/",
        "/bin/",
        "/sbin/",
        "/Library/Apple/",
        "/Library/Developer/PrivateFrameworks/",
        "/Library/Developer/CoreSimulator/Volumes/",
    ]
    .iter()
        .any(|prefix| text.starts_with(prefix))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};

    use super::{BundleCatalog, resolve};
    use crate::identity::{AppIdentity, BundleMeta, ProcessInput, RunningApp, Source};
    use crate::model::AppKind;

    struct MapCatalog(HashMap<PathBuf, BundleMeta>);

    impl BundleCatalog for MapCatalog {
        fn lookup(&self, bundle_path: &Path) -> Option<BundleMeta> {
            self.0.get(bundle_path).cloned()
        }
    }

    fn catalog(entries: &[(&str, &str, &str)]) -> MapCatalog {
        MapCatalog(
            entries
                .iter()
                .map(|(path, id, name)| {
                    (
                        PathBuf::from(path),
                        BundleMeta {
                            bundle_id: (*id).to_string(),
                            name: (*name).to_string(),
                            background: false,
                        },
                    )
                })
                .collect(),
        )
    }

    fn process(pid: u32, parent: u32, exe: &str) -> ProcessInput {
        ProcessInput {
            pid,
            start_time: u64::from(pid),
            parent_pid: Some(parent),
            responsible_pid: Some(pid),
            name: exe.rsplit('/').next().unwrap_or(exe).to_string(),
            exe: Some(PathBuf::from(exe)),
            current_user: true,
            ..ProcessInput::default()
        }
    }

    fn responsible(mut process: ProcessInput, pid: u32) -> ProcessInput {
        process.responsible_pid = Some(pid);
        process
    }

    const CHROME: &str = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    const RENDERER: &str = "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/131/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)";

    fn chrome_catalog() -> MapCatalog {
        catalog(&[(
            "/Applications/Google Chrome.app",
            "com.google.Chrome",
            "Google Chrome",
        )])
    }

    fn ids(found: &[AppIdentity]) -> Vec<&str> {
        found.iter().map(|item| item.app_id.as_str()).collect()
    }

    #[test]
    fn programs_outside_applications_get_readable_names() {
        let extension = "/Library/SystemExtensions/1/com.obsproject.obs-studio.mac-camera-extension.systemextension";
        let processes = [
            process(10, 1, &format!("{extension}/Contents/MacOS/com.obsproject.obs-studio.mac-camera-extension")),
            process(11, 1, "/Library/PrivilegedHelperTools/com.vendor.macOS.Adobe-Downloader.helper"),
            process(12, 1, "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/x/com.apple.CoreSimulator.Service"),
        ];
        let mut processes = processes.to_vec();
        for process in &mut processes {
            process.launchd_job = true;
        }
        let bundles = catalog(&[(extension, "com.obsproject.camera", "OBS Virtual Camera")]);
        let found = resolve(&processes, &bundles);
        assert_eq!(found[0].name, "OBS Virtual Camera");
        assert_eq!(found[1].name, "Adobe Downloader helper");
        assert_eq!(found[2].kind, AppKind::System);
    }

    #[test]
    fn helpers_second_instances_and_spawned_tools_share_one_bundle() {
        let processes = vec![
            process(100, 1, CHROME),
            process(101, 100, RENDERER),
            process(105, 1, RENDERER),
            process(200, 1, CHROME),
            process(9, 100, "/tmp/chrome-crashpad"),
            // A system shell spawned by the app is still part of the app...
            process(300, 100, "/bin/zsh"),
            // ...while a launchd daemon from the same folders is not.
            process(8, 1, "/usr/libexec/trustd"),
        ];
        let mut processes = processes;
        processes[4].start_time = 900;
        let found = resolve(&processes, &chrome_catalog());
        assert_eq!(ids(&found)[..6], ["com.google.Chrome"; 6]);
        assert_eq!(found[0].name, "Google Chrome");
        assert_eq!(found[5].source, Source::ParentChain);
        assert_eq!(found[6].kind, AppKind::System);
    }

    #[test]
    fn electron_helper_joins_the_outer_app() {
        let processes = vec![
            process(1001, 1, "/Applications/Slack.app/Contents/MacOS/Slack"),
            process(
                1002,
                1001,
                "/Applications/Slack.app/Contents/Frameworks/Slack Helper.app/Contents/MacOS/Slack Helper",
            ),
        ];
        let bundles = catalog(&[
            ("/Applications/Slack.app", "com.tinyspeck.slackmacgap", "Slack"),
            (
                "/Applications/Slack.app/Contents/Frameworks/Slack Helper.app",
                "com.tinyspeck.slackmacgap.helper",
                "Slack Helper",
            ),
        ]);
        let found = resolve(&processes, &bundles);
        assert_eq!(found[0].app_id, "com.tinyspeck.slackmacgap");
        assert_eq!(found[1].app_id, found[0].app_id);
        assert_eq!(found[0].name, "Slack");
    }

    #[test]
    fn xpc_services_follow_the_responsible_process() {
        let safari = "/Applications/Safari.app/Contents/MacOS/Safari";
        let web = "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.WebContent.xpc/Contents/MacOS/com.apple.WebKit.WebContent";
        let processes = vec![
            process(50, 1, safari),
            responsible(process(51, 1, web), 50),
        ];
        let bundles = catalog(&[("/Applications/Safari.app", "com.apple.Safari", "Safari")]);
        let found = resolve(&processes, &bundles);
        assert_eq!(found[1].app_id, "com.apple.Safari");
        assert_eq!(found[1].source, Source::Responsible);
    }

    #[test]
    fn developer_tools_belong_to_whoever_runs_them() {
        let git = "/Applications/Xcode.app/Contents/Developer/usr/bin/git";
        let code = "/Applications/Visual Studio Code.app/Contents/MacOS/Code";
        let processes = vec![
            process(10, 1, code),
            responsible(process(11, 10, git), 10),
            // Nobody else to claim it: it stays with Xcode.
            process(12, 1, git),
            process(
                13,
                1,
                "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator",
            ),
        ];
        let bundles = catalog(&[
            ("/Applications/Visual Studio Code.app", "com.microsoft.VSCode", "Code"),
            ("/Applications/Xcode.app", "com.apple.dt.Xcode", "Xcode"),
            (
                "/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app",
                "com.apple.iphonesimulator",
                "Simulator",
            ),
        ]);
        let found = resolve(&processes, &bundles);
        assert_eq!(
            ids(&found),
            [
                "com.microsoft.VSCode",
                "com.microsoft.VSCode",
                "com.apple.dt.Xcode",
                "com.apple.iphonesimulator"
            ]
        );
        assert_eq!(found[0].name, "Visual Studio Code");
    }

    #[test]
    fn orphans_services_and_local_programs_are_told_apart() {
        let mut service = process(60, 1, "/opt/homebrew/bin/postgres");
        service.launchd_job = true;
        let processes = vec![
            process(61, 1, "/usr/local/bin/node"),
            service,
            process(62, 61, "/opt/homebrew/bin/esbuild"),
        ];
        let found = resolve(&processes, &catalog(&[]));
        assert_eq!(found[0].kind, AppKind::Orphan);
        assert_eq!(found[1].kind, AppKind::Executable);
        assert_eq!(found[1].app_id, "exe:/opt/homebrew/bin/postgres");
        assert_eq!(found[2].kind, AppKind::Orphan);
    }

    #[test]
    fn appkit_identifies_an_app_running_from_a_code_sign_clone() {
        let clone = "/private/var/folders/x/code_sign_clone.ab/Google Chrome.app.bundle/Contents/MacOS/Google Chrome";
        let mut main = process(70, 1, clone);
        main.running_app = Some(RunningApp {
            bundle_id: Some("com.google.Chrome".to_string()),
            bundle_path: Some(PathBuf::from("/Applications/Google Chrome.app")),
            localized_name: Some("Google Chrome".to_string()),
            regular: true,
        });
        let found = resolve(&[main], &chrome_catalog());
        assert_eq!(found[0].app_id, "com.google.Chrome");
        assert_eq!(found[0].source, Source::RunningApp);
    }

    #[test]
    fn background_parts_of_the_os_are_grouped_as_system() {
        let dock_extra = "/System/Library/CoreServices/Siri.app/Contents/MacOS/Siri";
        let finder = "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder";
        let mut window_owner = process(81, 1, finder);
        window_owner.owns_window = true;
        let bundles = catalog(&[
            ("/System/Library/CoreServices/Finder.app", "com.apple.finder", "Finder"),
            ("/System/Library/CoreServices/Siri.app", "com.apple.Siri", "Siri"),
        ]);
        let found = resolve(&[process(80, 1, dock_extra), window_owner], &bundles);
        assert_eq!(found[0].kind, AppKind::System);
        assert_eq!(found[1].app_id, "com.apple.finder");
    }
}
