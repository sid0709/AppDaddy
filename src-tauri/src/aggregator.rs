//! Folds measured processes into one row per application, with its process
//! tree and the evidence behind the grouping.

use std::cmp::Reverse;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

use crate::collectors::Signature;
use crate::identity::roles::{self, RoleContext};
use crate::identity::{AppIdentity, ProcessInput, Source, start_order_ok};
use crate::model::{AppKind, AppRow, Evidence, ProcessRow, Tone};

/// One process with its identity and this pass's measurements.
pub struct Measured {
    pub input: ProcessInput,
    pub identity: AppIdentity,
    /// Percent of one core.
    pub cpu: f64,
    pub memory: u64,
    pub resident: u64,
    pub read_rate: f64,
    pub write_rate: f64,
    pub rx_rate: Option<f64>,
    pub tx_rate: Option<f64>,
    pub restricted: bool,
}

/// Bytes moved by an app since monitoring began, including by processes that
/// have since exited.
#[derive(Clone, Copy, Debug, Default)]
pub struct Totals {
    pub rx: u64,
    pub tx: u64,
    pub read: u64,
    pub write: u64,
}

pub struct Context<'a> {
    pub platform: &'static str,
    pub network_available: bool,
    pub totals: &'a HashMap<String, Totals>,
    pub signature: &'a mut dyn FnMut(&Path) -> Option<Signature>,
}

pub fn aggregate(measured: &[Measured], context: &mut Context<'_>) -> Vec<AppRow> {
    let mut order: Vec<&str> = Vec::new();
    let mut groups: HashMap<&str, Vec<&Measured>> = HashMap::new();
    for process in measured {
        let id = process.identity.app_id.as_str();
        groups
            .entry(id)
            .or_insert_with(|| {
                order.push(id);
                Vec::new()
            })
            .push(process);
    }
    let mut rows: Vec<AppRow> = order
        .iter()
        .map(|id| application(&groups[id], context))
        .collect();
    // A stable order for lists that do not sort: by name, catch-all groups last.
    rows.sort_by_cached_key(|row| {
        let group = match row.kind {
            AppKind::System => 1,
            AppKind::Orphan => 2,
            _ => 0,
        };
        (group, row.name.to_lowercase(), row.id.clone())
    });
    rows
}

fn application(members: &[&Measured], context: &mut Context<'_>) -> AppRow {
    let main = main_index(members);
    let identity = &members[main].identity;
    let tree = tree_order(members, main);
    let windows = context.platform == "win";

    let app_key = match (&identity.bundle_id, windows) {
        (Some(id), false) => id.clone(),
        _ => members[main]
            .input
            .exe
            .as_deref()
            .map(file_name)
            .unwrap_or_default(),
    };

    let processes: Vec<ProcessRow> = tree
        .iter()
        .map(|&(index, depth)| {
            let process = members[index];
            let role = roles::role(
                &process.input,
                &RoleContext {
                    kind: identity.kind,
                    app_key: &app_key,
                    is_main: index == main,
                    own_code: is_own_code(process, members[main]),
                },
            );
            ProcessRow {
                pid: process.input.pid,
                name: display_name(process, &identity.name),
                role,
                depth,
                cpu: process.cpu,
                memory: process.memory,
                resident: process.resident,
            }
        })
        .collect();

    let totals = context
        .totals
        .get(&identity.app_id)
        .copied()
        .unwrap_or_default();
    let network = context.network_available;
    let has_vm = members
        .iter()
        .any(|process| roles::is_virtual_machine(&process.input));
    let flag = match identity.kind {
        AppKind::Orphan => Some("Ambiguous"),
        AppKind::System => Some("Shared"),
        _ if has_vm => Some("VM"),
        _ => None,
    };

    AppRow {
        id: identity.app_id.clone(),
        name: identity.name.clone(),
        kind: identity.kind,
        flag,
        note: note(members, main, has_vm, windows),
        confidence: confidence(identity.source),
        identifier: identifier(identity, members[main], windows),
        evidence: evidence(members, main, context),
        cpu: members.iter().map(|process| process.cpu).sum(),
        memory: members.iter().map(|process| process.memory).sum(),
        resident: members.iter().map(|process| process.resident).sum(),
        rx_rate: network.then(|| members.iter().filter_map(|process| process.rx_rate).sum()),
        tx_rate: network.then(|| members.iter().filter_map(|process| process.tx_rate).sum()),
        read_rate: members.iter().map(|process| process.read_rate).sum(),
        write_rate: members.iter().map(|process| process.write_rate).sum(),
        rx_total: network.then_some(totals.rx),
        tx_total: network.then_some(totals.tx),
        read_total: totals.read,
        write_total: totals.write,
        processes,
    }
}

/// The process that *is* the application: AppKit's running app if there is
/// one, otherwise the oldest top-level executable of the app itself.
fn main_index(members: &[&Measured]) -> usize {
    let pids: HashMap<u32, usize> = members
        .iter()
        .enumerate()
        .map(|(index, process)| (process.input.pid, index))
        .collect();
    let score = |index: &usize| {
        let process = members[*index];
        let input = &process.input;
        let bundle = process.identity.bundle_path.as_deref();
        let is_running_app = input
            .running_app
            .as_ref()
            .is_some_and(|app| app.regular && app.bundle_path.as_deref() == bundle);
        let main_executable = bundle.is_some_and(|bundle| {
            input
                .exe
                .as_ref()
                .is_some_and(|exe| exe.starts_with(bundle.join("Contents/MacOS")))
        });
        let top_level = input
            .parent_pid
            .is_none_or(|parent| !pids.contains_key(&parent));
        let plain = !input.cmd.iter().any(|arg| arg.starts_with("--type="));
        (
            is_running_app,
            process.identity.source == Source::RunningApp,
            main_executable,
            // Helpers that joined through another process are not the app.
            !process.identity.source.is_inherited(),
            plain,
            top_level,
            Reverse(input.start_time),
            Reverse(input.pid),
        )
    };
    (0..members.len()).max_by_key(|index| score(index)).unwrap_or(0)
}

/// Depth-first order from the main process; unrelated roots (XPC services,
/// second instances) follow at depth 1.
fn tree_order(members: &[&Measured], main: usize) -> Vec<(usize, u8)> {
    let pids: HashMap<u32, usize> = members
        .iter()
        .enumerate()
        .map(|(index, process)| (process.input.pid, index))
        .collect();
    let parent_of = |index: usize| {
        let child = &members[index].input;
        child
            .parent_pid
            .and_then(|parent| pids.get(&parent).copied())
            .filter(|&parent| parent != index && start_order_ok(&members[parent].input, child))
    };
    let mut children: Vec<Vec<usize>> = vec![Vec::new(); members.len()];
    let mut roots = Vec::new();
    for index in 0..members.len() {
        match parent_of(index) {
            Some(parent) if index != main => children[parent].push(index),
            _ if index != main => roots.push(index),
            _ => {}
        }
    }
    let sort_key = |index: &usize| {
        let input = &members[*index].input;
        (sibling_rank(input), input.pid)
    };
    for list in &mut children {
        list.sort_by_key(sort_key);
    }
    roots.sort_by_key(sort_key);

    let mut visited = vec![false; members.len()];
    let mut order = Vec::with_capacity(members.len());
    let mut walk = |start: usize, depth: u8, order: &mut Vec<(usize, u8)>| {
        let mut stack = vec![(start, depth)];
        while let Some((index, depth)) = stack.pop() {
            if std::mem::replace(&mut visited[index], true) {
                continue;
            }
            order.push((index, depth));
            for &child in children[index].iter().rev() {
                stack.push((child, depth.saturating_add(1)));
            }
        }
    };
    walk(main, 0, &mut order);
    for &root in &roots {
        walk(root, 1, &mut order);
    }
    for index in 0..members.len() {
        walk(index, 1, &mut order);
    }
    order
}

/// GPU first, then renderers, services and finally everything else.
fn sibling_rank(input: &ProcessInput) -> u8 {
    let role = roles::role(
        input,
        &RoleContext {
            kind: AppKind::Bundle,
            app_key: "",
            is_main: false,
            own_code: true,
        },
    );
    match role {
        "GPU" => 0,
        "Renderer" => 1,
        "Network" => 2,
        "Utility" => 3,
        "Ext host" => 4,
        "Service" => 5,
        "Helper" => 6,
        "VM" => 8,
        _ => 7,
    }
}

fn is_own_code(process: &Measured, main: &Measured) -> bool {
    let Some(exe) = &process.input.exe else {
        return false;
    };
    if let Some(bundle) = &process.identity.bundle_path {
        return exe.starts_with(bundle);
    }
    let parent = |path: &Path| -> PathBuf {
        let text = path.to_string_lossy();
        let cut = text.rfind(['/', '\\']).unwrap_or(0);
        PathBuf::from(&text[..cut])
    };
    main.input
        .exe
        .as_ref()
        .is_some_and(|main_exe| parent(exe) == parent(main_exe))
}

fn display_name(process: &Measured, app: &str) -> String {
    let unnamed_service = process
        .input
        .running_app
        .as_ref()
        .is_none_or(|running| running.localized_name.is_none());
    if unnamed_service && let Some(name) = roles::webkit_service_name(app, &process.input) {
        return name;
    }
    roles::process_name(&process.input)
}

fn file_name(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.rsplit(['/', '\\']).next().unwrap_or("").to_string()
}

fn confidence(source: Source) -> f64 {
    match source {
        Source::RunningApp | Source::Package => 0.98,
        Source::BundlePath => 0.95,
        Source::Product | Source::Responsible | Source::ParentChain => 0.9,
        Source::Signature => 0.8,
        Source::Path => 0.75,
        Source::System => 0.6,
        Source::Orphan => 0.42,
    }
}

fn identifier(identity: &AppIdentity, main: &Measured, windows: bool) -> String {
    match identity.kind {
        AppKind::System => "System services".to_string(),
        AppKind::Orphan if windows => "No package identity".to_string(),
        AppKind::Orphan => "No bundle identifier".to_string(),
        _ => identity.bundle_id.clone().unwrap_or_else(|| {
            main.input
                .exe
                .as_ref()
                .map(|exe| exe.display().to_string())
                .unwrap_or_else(|| identity.app_id.clone())
        }),
    }
}

fn row(label: &str, value: impl Into<String>, tone: Tone) -> Evidence {
    Evidence {
        label: label.to_string(),
        value: value.into(),
        tone,
    }
}

fn signature_row(label: &str, signature: Option<Signature>, expected: Tone) -> Evidence {
    match signature {
        None => row(label, "Checking\u{2026}", Tone::Muted),
        Some(signature) if !signature.signed => row(label, "Unsigned", Tone::Warn),
        Some(signature) if signature.adhoc => row(label, "Signed ad hoc", Tone::Accent),
        Some(signature) => {
            let value = match signature.publisher {
                Some(publisher) => format!("Signed ({publisher})"),
                None => "Signed".to_string(),
            };
            row(label, value, expected)
        }
    }
}

/// How the other processes are connected to the main one.
fn hierarchy(members: &[&Measured], main: usize) -> (&'static str, String) {
    let pid = members[main].input.pid;
    if members.len() == 1 {
        return ("Process hierarchy", format!("Single process, pid {pid}"));
    }
    let by_pid: HashMap<u32, &ProcessInput> = members
        .iter()
        .map(|process| (process.input.pid, &process.input))
        .collect();
    let descends = |start: &ProcessInput| {
        let mut current = start;
        for _ in 0..members.len() {
            match current.parent_pid {
                Some(parent) if parent == pid => return true,
                Some(parent) => match by_pid.get(&parent) {
                    Some(next) => current = next,
                    None => return false,
                },
                None => return false,
            }
        }
        false
    };
    let others = members.len() - 1;
    let descendants = members
        .iter()
        .enumerate()
        .filter(|(index, process)| *index != main && descends(&process.input))
        .count();
    let responsible = members
        .iter()
        .enumerate()
        .filter(|(index, process)| {
            *index != main
                && !descends(&process.input)
                && process.input.responsible_pid == Some(pid)
        })
        .count();
    let plural = |count: usize, one: &str, many: &str| {
        format!("{count} {}", if count == 1 { one } else { many })
    };
    if descendants == others {
        let text = format!("{} of pid {pid}", plural(others, "descendant", "descendants"));
        ("Process hierarchy", text)
    } else if descendants == 0 && responsible == others {
        let services = plural(others, "XPC service", "XPC services");
        ("Responsible process", format!("{services}, responsible pid {pid}"))
    } else {
        let mut text = format!("{} of pid {pid}", plural(descendants, "descendant", "descendants"));
        if responsible > 0 {
            text.push_str(&format!(", {responsible} via responsible process"));
        }
        let rest = others - descendants - responsible;
        if rest > 0 {
            text.push_str(&format!(", {rest} by app identity"));
        }
        ("Process hierarchy", text)
    }
}

fn evidence(members: &[&Measured], main: usize, context: &mut Context<'_>) -> Vec<Evidence> {
    let process = members[main];
    let identity = &process.identity;
    let windows = context.platform == "win";
    let exe = process.input.exe.clone();
    let exe_text = exe
        .as_ref()
        .map_or_else(|| "Unavailable".to_string(), |exe| exe.display().to_string());
    let target = identity.bundle_path.clone().or_else(|| exe.clone());
    let signature_label = if windows {
        "Authenticode publisher"
    } else {
        "Code signature"
    };

    match identity.kind {
        AppKind::System => {
            let location = if windows {
                "Processes from the Windows system folders"
            } else {
                "Processes from /System, /usr, /bin and /sbin"
            };
            let vendor = if windows { "Microsoft" } else { "Apple" };
            vec![
                row("Scope", location, Tone::Muted),
                row(signature_label, format!("Part of the OS ({vendor})"), Tone::Ok),
                row(
                    "Process hierarchy",
                    format!("{} services and background processes", members.len()),
                    Tone::Muted,
                ),
            ]
        }
        AppKind::Orphan => {
            let (identity_label, missing, chain) = if windows {
                (
                    "Package identity",
                    "No package identity",
                    "Parent pid exited; no owner",
                )
            } else {
                (
                    "Bundle identifier",
                    "No bundle identifier",
                    "Reparented to launchd (pid 1)",
                )
            };
            let signature = target.as_deref().and_then(|path| (context.signature)(path));
            vec![
                row(identity_label, missing, Tone::Warn),
                row("Parent chain", chain, Tone::Warn),
                signature_row(signature_label, signature, Tone::Accent),
                row("Executable path", exe_text, Tone::Accent),
            ]
        }
        _ => {
            let signature = target.as_deref().and_then(|path| (context.signature)(path));
            let (hierarchy_label, hierarchy_text) = hierarchy(members, main);
            let hierarchy = row(hierarchy_label, hierarchy_text, Tone::Ok);
            if windows {
                let package = match identity.kind {
                    AppKind::Package => identity.bundle_id.clone(),
                    _ => None,
                };
                let unsigned = signature.as_ref().is_some_and(|signature| !signature.signed);
                vec![
                    row("Executable path", exe_text, Tone::Ok),
                    if package.is_some() && unsigned {
                        // Store apps carry one signature for the whole package.
                        row(signature_label, "On the package, not the file", Tone::Muted)
                    } else {
                        signature_row(signature_label, signature, Tone::Ok)
                    },
                    match package {
                        Some(package) => row("Package identity", package, Tone::Ok),
                        None => row("Package identity", "Not packaged (Win32)", Tone::Muted),
                    },
                    hierarchy,
                ]
            } else if let Some(bundle) = &identity.bundle_path {
                vec![
                    match &identity.bundle_id {
                        Some(id) => row("Bundle identifier", id, Tone::Ok),
                        None => row("Bundle identifier", "No bundle identifier", Tone::Warn),
                    },
                    row("App bundle path", bundle.display().to_string(), Tone::Ok),
                    signature_row(signature_label, signature, Tone::Ok),
                    hierarchy,
                ]
            } else {
                vec![
                    row("Bundle identifier", "None (standalone program)", Tone::Muted),
                    row("Executable path", exe_text, Tone::Ok),
                    signature_row(signature_label, signature, Tone::Ok),
                    hierarchy,
                ]
            }
        }
    }
}

fn note(members: &[&Measured], main: usize, has_vm: bool, windows: bool) -> Option<String> {
    let identity = &members[main].identity;
    let app = &identity.name;
    let mut notes = Vec::new();
    match identity.kind {
        AppKind::Orphan => {
            let identity = if windows {
                "product or package identity"
            } else {
                "bundle or package identity"
            };
            notes.push(format!(
                "These processes could not be tied to an application with confidence: their parent \
                 exited and they carry no {identity}. They are kept together rather than silently \
                 dropped or guessed."
            ));
        }
        AppKind::System => notes.push(
            "Shared operating-system services that cannot be tied to one application. They are \
             grouped so their usage stays visible without being guessed onto another app."
                .to_string(),
        ),
        _ => {}
    }
    let has_webkit_services = members.iter().any(|process| {
        process.identity.source == Source::Responsible
            && process
                .input
                .exe
                .as_ref()
                .is_some_and(|exe| exe.to_string_lossy().contains("com.apple.WebKit."))
    });
    if has_webkit_services {
        notes.push(format!(
            "{app}'s web content, GPU and networking processes are XPC services started by \
             launchd, so they are not {app}'s children. They are attributed through the \
             responsible-process ID macOS records for each XPC service."
        ));
    }
    if has_vm {
        notes.push(
            "A virtual machine runs in a hypervisor process the OS reports separately. Its CPU \
             and memory are counted here; traffic that stays inside the VM is not."
                .to_string(),
        );
    }
    let restricted = members.iter().filter(|process| process.restricted).count();
    if restricted > 0 && identity.kind != AppKind::System {
        notes.push(format!(
            "{restricted} of these processes belong to another user, so only their CPU time and \
             resident memory can be read."
        ));
    }
    (!notes.is_empty()).then(|| notes.join(" "))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::path::PathBuf;

    use super::{Context, Measured, Totals, aggregate};
    use crate::identity::{AppIdentity, ProcessInput, Source};
    use crate::model::AppKind;

    fn identity() -> AppIdentity {
        AppIdentity {
            app_id: "com.google.Chrome".to_string(),
            name: "Google Chrome".to_string(),
            kind: AppKind::Bundle,
            source: Source::BundlePath,
            bundle_id: Some("com.google.Chrome".to_string()),
            bundle_path: Some(PathBuf::from("/Applications/Google Chrome.app")),
        }
    }

    fn measured(pid: u32, parent: u32, exe: &str, cmd: &str, cpu: f64) -> Measured {
        Measured {
            input: ProcessInput {
                pid,
                parent_pid: Some(parent),
                exe: Some(PathBuf::from(format!(
                    "/Applications/Google Chrome.app/Contents/{exe}"
                ))),
                cmd: vec![cmd.to_string()],
                ..ProcessInput::default()
            },
            identity: identity(),
            cpu,
            memory: 100,
            resident: 150,
            read_rate: 1.0,
            write_rate: 2.0,
            rx_rate: Some(10.0),
            tx_rate: Some(1.0),
            restricted: false,
        }
    }

    #[test]
    fn children_sum_to_the_parent_and_form_a_tree() {
        let processes = [
            measured(30, 10, "Frameworks/H (Renderer)", "--type=renderer", 40.0),
            measured(20, 10, "Frameworks/H (GPU)", "--type=gpu-process", 100.0),
            measured(10, 1, "MacOS/Google Chrome", "", 100.0),
        ];
        let totals = HashMap::from([(
            "com.google.Chrome".to_string(),
            Totals { rx: 500, ..Totals::default() },
        )]);
        let mut unsigned = |_: &std::path::Path| None;
        let apps = aggregate(
            &processes,
            &mut Context {
                platform: "mac",
                network_available: true,
                totals: &totals,
                signature: &mut unsigned,
            },
        );
        assert_eq!(apps.len(), 1);
        let app = &apps[0];
        assert!((app.cpu - 240.0).abs() < 1e-9);
        assert_eq!((app.memory, app.resident), (300, 450));
        assert_eq!(app.rx_rate, Some(30.0));
        assert_eq!(app.rx_total, Some(500));
        let tree: Vec<_> = app.processes.iter().map(|p| (p.pid, p.role, p.depth)).collect();
        assert_eq!(tree, [(10, "Browser", 0), (20, "GPU", 1), (30, "Renderer", 1)]);
        assert_eq!(app.evidence[3].value, "2 descendants of pid 10");
    }
}
