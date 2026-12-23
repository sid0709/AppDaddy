//! Windows attribution: package identity, then product name and install
//! folder, then the parent chain for helpers that ship nothing of their own.
//! Path handling is done on strings so the rules can be tested anywhere.

#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use std::collections::{HashMap, HashSet};

use super::{
    AppIdentity, ProcessInput, Source, orphan_identity, pid_index, start_order_ok,
    system_identity,
};
use crate::model::AppKind;

pub const SYSTEM_NAME: &str = "Windows System";

pub fn resolve(processes: &[ProcessInput]) -> Vec<AppIdentity> {
    let alive: HashSet<u32> = processes.iter().map(|process| process.pid).collect();
    let mut identities: Vec<Option<AppIdentity>> = processes
        .iter()
        .map(system_identity_if_needed)
        .collect();
    let mut keys: Vec<Option<String>> = processes
        .iter()
        .zip(&identities)
        .map(|(process, identity)| {
            identity
                .is_none()
                .then(|| provisional_key(process))
                .flatten()
        })
        .collect();
    upgrade_shared_ids(processes, &mut keys);

    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, key) in keys.iter().enumerate() {
        if let Some(key) = key {
            groups.entry(key.clone()).or_default().push(index);
        }
    }
    for (key, members) in groups {
        let identity = AppIdentity {
            name: group_name(processes, &members),
            kind: kind_for_key(&key),
            source: source_for_key(&key),
            app_id: key,
            bundle_id: members
                .iter()
                .find_map(|index| processes[*index].package_family.clone()),
            bundle_path: None,
        };
        for index in members {
            identities[index] = Some(identity.clone());
        }
    }

    // Programs with no identity of their own whose parent is gone.
    for (index, process) in processes.iter().enumerate() {
        if identities[index]
            .as_ref()
            .is_some_and(|identity| identity.source != Source::Path)
        {
            continue;
        }
        let parent_gone = process
            .parent_pid
            .is_none_or(|parent| !alive.contains(&parent));
        let anonymous = process.product_name.is_none()
            && process.package_family.is_none()
            && process.aumid.is_none();
        if identities[index].is_none() || (parent_gone && anonymous) {
            identities[index] = Some(orphan_identity());
        }
    }

    let parents = pid_index(processes);
    for _ in 0..8 {
        let mut changed = false;
        for (index, process) in processes.iter().enumerate() {
            if matches!(
                identities[index].as_ref().map(|identity| identity.kind),
                Some(AppKind::System)
            ) {
                continue;
            }
            if process.package_family.is_some() || process.aumid.is_some() {
                continue;
            }
            let Some(parent_index) = process
                .parent_pid
                .and_then(|parent| parents.get(&parent).copied())
            else {
                continue;
            };
            let parent = &processes[parent_index];
            if !start_order_ok(parent, process) || !inherit_hint(process, parent) {
                continue;
            }
            let Some(parent_identity) = identities[parent_index].clone() else {
                continue;
            };
            if !parent_identity.is_app() {
                continue;
            }
            if identities[index]
                .as_ref()
                .is_some_and(|identity| identity.app_id == parent_identity.app_id)
            {
                continue;
            }
            identities[index] = Some(parent_identity.via(Source::ParentChain));
            changed = true;
        }
        if !changed {
            break;
        }
    }

    identities
        .into_iter()
        .map(|identity| identity.unwrap_or_else(orphan_identity))
        .collect()
}

fn system_identity_if_needed(process: &ProcessInput) -> Option<AppIdentity> {
    // The kernel's own processes run no file, and services hide theirs from
    // users who are not administrators.
    let Some(exe) = process.exe.as_ref() else {
        return Some(system_identity(SYSTEM_NAME));
    };
    is_system_path(&exe.to_string_lossy()).then(|| system_identity(SYSTEM_NAME))
}

fn provisional_key(process: &ProcessInput) -> Option<String> {
    let exe = process.exe.as_ref()?;
    let text = normalize_win(&exe.to_string_lossy());
    if let Some(product) = process
        .product_name
        .as_ref()
        .map(|name| name.trim())
        .filter(|name| !name.is_empty())
        && let Some(key) = product_key(&text, product)
    {
        return Some(key);
    }
    Some(format!("exe:{}", text.to_ascii_lowercase()))
}

/// The identity of an unpackaged application: its install folder and product.
pub fn product_key(exe: &str, product: &str) -> Option<String> {
    let folder = win_parent(exe)?;
    // Squirrel (Slack, Discord, Figma) installs every update into a new
    // `app-1.2.3` folder; the application is still the same one.
    let folder = match folder.rsplit_once('\\') {
        Some((install, version)) if is_squirrel_version(version) => install,
        _ => &folder,
    };
    Some(format!(
        "product:{}|{}",
        folder.to_ascii_lowercase(),
        product.to_ascii_lowercase()
    ))
}

fn is_squirrel_version(folder: &str) -> bool {
    folder
        .strip_prefix("app-")
        .is_some_and(|version| version.starts_with(|first: char| first.is_ascii_digit()))
}

/// Everything that ships with Windows has the product name "Microsoft®
/// Windows® Operating System", in the system's language, which says nothing
/// about the program.
pub fn names_windows_itself(product: &str) -> bool {
    product.contains("Microsoft® Windows®")
}

fn upgrade_shared_ids(processes: &[ProcessInput], keys: &mut [Option<String>]) {
    let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
    for (index, key) in keys.iter().enumerate() {
        if let Some(key) = key {
            groups.entry(key.clone()).or_default().push(index);
        }
    }
    for members in groups.values() {
        let upgraded = unanimous_value(processes, members, |process| {
            process.package_family.clone()
        })
        .map(|package| format!("pkg:{package}"))
        .or_else(|| {
            unanimous_value(processes, members, |process| process.aumid.clone())
                .map(|aumid| format!("aumid:{aumid}"))
        });
        if let Some(upgraded) = upgraded {
            for index in members {
                keys[*index] = Some(upgraded.clone());
            }
        }
    }
}

fn unanimous_value(
    processes: &[ProcessInput],
    members: &[usize],
    read: impl Fn(&ProcessInput) -> Option<String>,
) -> Option<String> {
    let mut found: Option<String> = None;
    for index in members {
        let Some(value) = read(&processes[*index]) else {
            continue;
        };
        if value.is_empty() {
            continue;
        }
        match &found {
            Some(previous) if previous != &value => return None,
            Some(_) => {}
            None => found = Some(value),
        }
    }
    found
}

fn kind_for_key(key: &str) -> AppKind {
    if key.starts_with("pkg:") {
        AppKind::Package
    } else {
        AppKind::Executable
    }
}

fn source_for_key(key: &str) -> Source {
    if key.starts_with("pkg:") || key.starts_with("aumid:") {
        Source::Package
    } else if key.starts_with("product:") {
        Source::Product
    } else {
        Source::Path
    }
}

fn group_name(processes: &[ProcessInput], members: &[usize]) -> String {
    // A package can hold several products. The oldest process that is not a
    // helper is the application, and naming it first keeps the name stable.
    let mut members = members.to_vec();
    members.sort_by_key(|index| {
        let process = &processes[*index];
        (cmd_has_type_hint(&process.cmd), process.start_time, process.pid)
    });
    for index in &members {
        if let Some(name) = processes[*index]
            .product_name
            .as_ref()
            .map(|name| name.trim())
            .filter(|name| !name.is_empty())
        {
            return name.to_string();
        }
    }
    let stem = |index: &usize| {
        processes[*index]
            .exe
            .as_ref()
            .and_then(|exe| win_file_stem(&exe.to_string_lossy()))
    };
    members
        .iter()
        .find_map(stem)
        .or_else(|| members.first().map(|index| processes[*index].name.clone()))
        .unwrap_or_else(|| "Application".to_string())
}

fn inherit_hint(child: &ProcessInput, parent: &ProcessInput) -> bool {
    if cmd_has_type_hint(&child.cmd) {
        return true;
    }
    let (Some(child_exe), Some(parent_exe)) = (child.exe.as_ref(), parent.exe.as_ref()) else {
        return false;
    };
    let child_text = normalize_win(&child_exe.to_string_lossy());
    let parent_text = normalize_win(&parent_exe.to_string_lossy());
    // WebView2 is one shared install that draws the windows of many apps.
    if win_file_name(&child_text).eq_ignore_ascii_case("msedgewebview2.exe") {
        return true;
    }
    // Explorer starts programs from the Windows folder; it does not own them.
    win_parent(&parent_text)
        .is_some_and(|dir| !is_windows_folder(&dir) && is_inside_dir(&child_text, &dir))
}

fn cmd_has_type_hint(cmd: &[String]) -> bool {
    cmd.iter().any(|arg| {
        let lower = arg.to_ascii_lowercase();
        lower.starts_with("--type=") || lower.contains(" --type=")
    })
}

/// Folders of the Windows directory that hold services and background parts of
/// the system. Explorer and packaged system apps live outside them.
const SYSTEM_FOLDERS: &[&str] = &[
    "system32",
    "syswow64",
    "winsxs",
    "servicing",
    "uus",
    "microsoft.net",
];

pub fn is_system_path(path: &str) -> bool {
    let parts: Vec<String> = win_parts(path)
        .into_iter()
        .map(|part| part.to_ascii_lowercase())
        .collect();
    parts
        .windows(2)
        .any(|pair| pair[0] == "windows" && SYSTEM_FOLDERS.contains(&pair[1].as_str()))
}

/// `C:\Windows` itself, on any drive.
fn is_windows_folder(dir: &str) -> bool {
    let parts = win_parts(dir);
    parts.len() == 2 && parts[1].eq_ignore_ascii_case("windows")
}

fn normalize_win(path: &str) -> String {
    path.replace('/', "\\")
}

fn win_parts(path: &str) -> Vec<String> {
    normalize_win(path)
        .split('\\')
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect()
}

fn win_parent(path: &str) -> Option<String> {
    let mut parts = win_parts(path);
    if parts.len() < 2 {
        return None;
    }
    parts.pop();
    Some(parts.join("\\"))
}

pub fn win_file_name(path: &str) -> String {
    win_parts(path).pop().unwrap_or_default()
}

fn win_file_stem(path: &str) -> Option<String> {
    let file = win_file_name(path);
    if file.is_empty() {
        return None;
    }
    let stem = if file.to_ascii_lowercase().ends_with(".exe") && file.len() > 4 {
        file[..file.len() - 4].to_string()
    } else {
        file
    };
    if stem.is_empty() { None } else { Some(stem) }
}

fn is_inside_dir(path: &str, dir: &str) -> bool {
    let path = normalize_win(path);
    let dir = normalize_win(dir).trim_end_matches('\\').to_string();
    let path_lower = path.to_ascii_lowercase();
    let dir_lower = dir.to_ascii_lowercase();
    path_lower == dir_lower || path_lower.starts_with(&(dir_lower + "\\"))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{names_windows_itself, product_key, resolve};
    use crate::identity::ProcessInput;
    use crate::model::AppKind;

    fn process(
        pid: u32,
        parent: Option<u32>,
        start: u64,
        exe: &str,
        cmd: &[&str],
        product: Option<&str>,
    ) -> ProcessInput {
        ProcessInput {
            pid,
            start_time: start,
            parent_pid: parent,
            name: exe.rsplit('\\').next().unwrap_or(exe).to_string(),
            exe: Some(PathBuf::from(exe)),
            cmd: cmd.iter().map(|arg| (*arg).to_string()).collect(),
            product_name: product.map(str::to_string),
            current_user: true,
            ..ProcessInput::default()
        }
    }

    #[test]
    fn chrome_canary_and_conhost_stay_separate() {
        let stable = r"C:\Program Files\Google\Chrome\Application\chrome.exe";
        let proxy = r"C:\Program Files\Google\Chrome\Application\chrome_proxy.exe";
        let canary = r"C:\Users\me\AppData\Local\Google\Chrome SxS\Application\chrome.exe";
        let chrome = Some("Google Chrome");
        let processes = vec![
            process(10, Some(4), 1000, stable, &["chrome.exe"], chrome),
            process(11, Some(10), 1100, stable, &["chrome.exe", "--type=renderer"], chrome),
            process(12, Some(10), 1100, stable, &["chrome.exe", "--type=gpu-process"], chrome),
            process(13, Some(10), 1100, stable, &["chrome.exe", "--type=utility"], chrome),
            process(14, Some(10), 1100, stable, &["chrome.exe", "--type=renderer"], chrome),
            process(15, Some(10), 1100, proxy, &["chrome_proxy.exe"], chrome),
            process(20, Some(4), 1000, canary, &["chrome.exe"], chrome),
            process(30, Some(10), 1200, r"C:\Windows\System32\conhost.exe", &[], None),
            process(31, Some(10), 1200, r"C:\temp\chrome-helper.exe", &["helper.exe", "--type=utility"], None),
            process(32, Some(10), 500, r"C:\temp\old-helper.exe", &["old.exe", "--type=utility"], None),
        ];
        let identities = resolve(&processes);
        let stable_id = identities[0].app_id.clone();
        for index in 1..6 {
            assert_eq!(identities[index].app_id, stable_id, "{index}");
        }
        assert_eq!(identities[0].name, "Google Chrome");
        assert_ne!(identities[6].app_id, stable_id);
        assert_eq!(identities[7].kind, AppKind::System);
        assert_eq!(identities[8].app_id, stable_id);
        assert_ne!(identities[9].app_id, stable_id);
    }

    #[test]
    fn system_services_are_grouped_and_anonymous_orphans_are_flagged() {
        let processes = vec![
            process(
                1,
                None,
                1,
                r"C:\Windows\System32\svchost.exe",
                &["svchost.exe", "-k", "netsvcs"],
                Some("Microsoft Windows Operating System"),
            ),
            process(2, Some(999), 5, r"C:\tools\worker.exe", &["worker.exe"], None),
            ProcessInput {
                pid: 4,
                name: "Registry".to_string(),
                current_user: true,
                ..ProcessInput::default()
            },
        ];
        let identities = resolve(&processes);
        assert_eq!(identities[2].kind, AppKind::System);
        assert_eq!(identities[0].kind, AppKind::System);
        assert_eq!(identities[1].kind, AppKind::Orphan);
    }

    #[test]
    fn webview_processes_belong_to_the_app_whose_window_they_draw() {
        let webview = r"C:\Program Files (x86)\Microsoft\EdgeWebView\Application\131.0.1\msedgewebview2.exe";
        let product = Some("Microsoft Edge WebView2");
        let browser = &["msedgewebview2.exe", "--embedded-browser-webview=1"];
        let renderer = &["msedgewebview2.exe", "--type=renderer"];
        let processes = vec![
            process(10, None, 1, r"C:\Program Files\AppDaddy\AppDaddy.exe", &[], Some("AppDaddy")),
            process(20, None, 1, r"C:\Program Files\Mail\mail.exe", &[], Some("Mail")),
            // Renderers come first: attribution must not depend on the order.
            process(12, Some(11), 3, webview, renderer, product),
            process(22, Some(21), 3, webview, renderer, product),
            process(11, Some(10), 2, webview, browser, product),
            process(21, Some(20), 2, webview, browser, product),
        ];
        let names: Vec<_> = resolve(&processes).into_iter().map(|found| found.name).collect();
        assert_eq!(names, ["AppDaddy", "Mail", "AppDaddy", "Mail", "AppDaddy", "Mail"]);
    }

    #[test]
    fn explorer_is_an_app_and_does_not_own_what_it_starts() {
        let processes = vec![
            // Its parent, userinit.exe, always exits.
            process(10, Some(9), 1, r"C:\Windows\explorer.exe", &[], Some("Windows Explorer")),
            process(11, Some(10), 2, r"C:\Windows\regedit.exe", &[], Some("Registry Editor")),
            process(12, Some(10), 2, r"C:\Windows\servicing\TrustedInstaller.exe", &[], None),
        ];
        let identities = resolve(&processes);
        assert_eq!(identities[0].name, "Windows Explorer");
        assert_eq!(identities[0].kind, AppKind::Executable);
        assert_eq!(identities[1].name, "Registry Editor");
        assert_eq!(identities[2].kind, AppKind::System);
        assert!(names_windows_itself("Microsoft® Windows® Operating System"));
        assert!(names_windows_itself("Betriebssystem Microsoft® Windows®"));
        assert!(!names_windows_itself("Microsoft Edge"));
    }

    #[test]
    fn an_update_does_not_change_which_app_it_is() {
        let key = |exe| product_key(exe, "Slack");
        let installed = key(r"C:\Users\me\AppData\Local\slack\slack.exe");
        assert_eq!(installed.as_deref(), Some(r"product:c:\users\me\appdata\local\slack|slack"));
        assert_eq!(key(r"C:\Users\me\AppData\Local\slack\app-4.41.0\slack.exe"), installed);
        assert_ne!(key(r"C:\Users\me\AppData\Local\slack\app-data\slack.exe"), installed);
    }

    #[test]
    fn a_package_is_named_after_its_oldest_program() {
        let folder = r"C:\Program Files\WindowsApps\Terminal_1.0_x64__abc";
        let mut processes = vec![
            process(30, Some(20), 9, &format!(r"{folder}\OpenConsole.exe"), &[], Some("Console Host")),
            process(20, None, 5, &format!(r"{folder}\WindowsTerminal.exe"), &[], Some("Windows Terminal")),
        ];
        for process in &mut processes {
            process.package_family = Some("Terminal_abc".to_string());
        }
        for identity in resolve(&processes) {
            assert_eq!(identity.name, "Windows Terminal");
            assert_eq!(identity.kind, AppKind::Package);
        }
    }
}
