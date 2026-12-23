//! What each process does inside its application, and what to call it.

use std::path::Path;

use super::ProcessInput;
use crate::model::AppKind;

/// Bundle identifiers and executable names whose main process is a browser.
const BROWSERS: &[&str] = &[
    "com.google.chrome",
    "com.google.chrome.beta",
    "com.google.chrome.canary",
    "org.chromium.chromium",
    "com.apple.safari",
    "com.apple.safaritechnologypreview",
    "com.microsoft.edgemac",
    "org.mozilla.firefox",
    "com.brave.browser",
    "com.operasoftware.opera",
    "com.vivaldi.vivaldi",
    "company.thebrowser.browser",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "opera.exe",
    "vivaldi.exe",
];

/// Editors whose "Plugin" helper hosts extensions.
const EDITORS: &[&str] = &["com.microsoft.vscode", "com.todesktop.230313mzl4w4u92", "code.exe", "cursor.exe"];

/// Runtimes that are only meaningful together with the script they run.
const INTERPRETERS: &[&str] = &["node", "python", "python3", "ruby", "java", "deno", "bun"];

pub struct RoleContext<'a> {
    pub kind: AppKind,
    /// Bundle identifier on macOS, main executable name on Windows.
    pub app_key: &'a str,
    pub is_main: bool,
    /// The executable ships with the application.
    pub own_code: bool,
}

pub fn is_browser(app_key: &str) -> bool {
    let key = app_key.to_ascii_lowercase();
    BROWSERS.iter().any(|item| *item == key)
}

fn is_editor(app_key: &str) -> bool {
    let key = app_key.to_ascii_lowercase();
    EDITORS.iter().any(|item| *item == key)
}

pub fn is_virtual_machine(process: &ProcessInput) -> bool {
    let name = executable_name(process).to_ascii_lowercase();
    name.contains("virtualization.virtualmachine")
        || name.starts_with("vmmem")
        || name.starts_with("qemu-system")
        || name == "com.docker.virtualization"
}

/// The value of a `--type=` switch, as Chromium and Electron pass it.
fn type_switch(cmd: &[String]) -> Option<String> {
    let joined = cmd.join(" ");
    let lower = joined.to_ascii_lowercase();
    let index = lower.find("--type=")?;
    let token = lower[index + "--type=".len()..]
        .split_whitespace()
        .next()
        .unwrap_or("")
        .trim_matches(|c: char| c == '"' || c == '\'')
        .to_string();
    (!token.is_empty()).then_some(token)
}

fn switch_value(cmd: &[String], name: &str) -> Option<String> {
    let joined = cmd.join(" ");
    let prefix = format!("--{name}=");
    let index = joined.find(&prefix)?;
    joined[index + prefix.len()..]
        .split_whitespace()
        .next()
        .map(str::to_string)
}

pub fn role(process: &ProcessInput, context: &RoleContext<'_>) -> &'static str {
    match context.kind {
        AppKind::System => return "Service",
        AppKind::Orphan => {
            return if process.parent_pid == Some(1) {
                "Orphan"
            } else {
                "Unknown"
            };
        }
        _ => {}
    }
    if is_virtual_machine(process) {
        return "VM";
    }

    let name = executable_name(process);
    let lower = name.to_ascii_lowercase();
    let exe = process
        .exe
        .as_ref()
        .map(|path| path.to_string_lossy().into_owned())
        .unwrap_or_default();

    if let Some(kind) = type_switch(&process.cmd) {
        return match kind.as_str() {
            "gpu-process" => "GPU",
            "renderer" => "Renderer",
            "utility" => {
                let hosts_node = switch_value(&process.cmd, "utility-sub-type")
                    .is_some_and(|sub| sub.contains("NodeService"));
                if hosts_node && is_editor(context.app_key) && lower.contains("plugin") {
                    "Ext host"
                } else {
                    "Utility"
                }
            }
            _ => "Helper",
        };
    }
    // Firefox passes the child's type as its last argument.
    if process.cmd.iter().any(|arg| arg == "-contentproc") {
        return match process.cmd.last().map(String::as_str) {
            Some("tab") => "Renderer",
            Some("gpu") => "GPU",
            Some("socket") => "Network",
            Some("utility" | "rdd") => "Utility",
            _ => "Helper",
        };
    }
    if exe.contains("com.apple.WebKit.WebContent") {
        return "Renderer";
    }
    if exe.contains("com.apple.WebKit.GPU") {
        return "GPU";
    }
    if exe.contains("com.apple.WebKit.Networking") || lower.contains("vpnkit") {
        return "Network";
    }
    if lower.ends_with("(renderer)") {
        return "Renderer";
    }
    if lower.ends_with("(gpu)") {
        return "GPU";
    }
    if lower.ends_with("(plugin)") {
        return if is_editor(context.app_key) {
            "Ext host"
        } else {
            "Utility"
        };
    }
    if lower.contains("crashpad") {
        return "Helper";
    }
    if lower == "com.docker.backend" || lower == "com.docker.backend.exe" {
        return "Service";
    }
    if context.is_main {
        return if is_browser(context.app_key) {
            "Browser"
        } else {
            "Main"
        };
    }
    // XPC services macOS starts on the application's behalf (open panels,
    // autofill) are services, not programs the application spawned.
    if !context.own_code && exe.contains(".xpc/") {
        return "Service";
    }
    if !context.own_code {
        return "Child";
    }
    "Helper"
}

/// The executable's file name, which unlike the kernel's process name is not
/// truncated.
pub fn executable_name(process: &ProcessInput) -> String {
    process
        .exe
        .as_deref()
        .and_then(file_name)
        .unwrap_or_else(|| process.name.clone())
}

fn file_name(path: &Path) -> Option<String> {
    let text = path.to_string_lossy();
    text.rsplit(['/', '\\'])
        .next()
        .filter(|part| !part.is_empty())
        .map(str::to_string)
}

fn script_argument(cmd: &[String]) -> Option<String> {
    cmd.iter()
        .skip(1)
        .find(|arg| !arg.starts_with('-') && !arg.is_empty())
        .and_then(|arg| file_name(Path::new(arg)))
}

/// Name shown in process lists.
pub fn process_name(process: &ProcessInput) -> String {
    let name = executable_name(process);
    // XPC services are identified by reverse-DNS executable names; AppKit
    // knows the readable one ("Safari Web Content").
    let is_service = process
        .exe
        .as_ref()
        .is_some_and(|path| path.to_string_lossy().contains(".xpc/"));
    if is_service
        && let Some(readable) = process
            .running_app
            .as_ref()
            .and_then(|app| app.localized_name.clone())
    {
        return readable;
    }
    let stem = name
        .to_ascii_lowercase()
        .trim_end_matches(".exe")
        .trim_end_matches(|c: char| c.is_ascii_digit() || c == '.')
        .to_string();
    if INTERPRETERS.contains(&stem.as_str())
        && let Some(script) = script_argument(&process.cmd)
    {
        return format!("{name} ({script})");
    }
    if name.to_ascii_lowercase().ends_with(".exe")
        && let Some(kind) = type_switch(&process.cmd)
    {
        return format!("{name} --type={kind}");
    }
    name
}

/// A readable name for a WebKit service AppKit has not named.
pub fn webkit_service_name(app: &str, process: &ProcessInput) -> Option<String> {
    let exe = process.exe.as_ref()?.to_string_lossy().into_owned();
    let service = exe.rsplit('/').next()?;
    let label = if service.starts_with("com.apple.WebKit.WebContent") {
        "Web Content"
    } else if service == "com.apple.WebKit.GPU" {
        "Graphics and Media"
    } else if service == "com.apple.WebKit.Networking" {
        "Networking"
    } else {
        return None;
    };
    Some(format!("{app} {label}"))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::{RoleContext, process_name, role};
    use crate::identity::ProcessInput;
    use crate::model::AppKind;

    fn process(exe: &str, cmd: &[&str]) -> ProcessInput {
        ProcessInput {
            pid: 10,
            name: "x".to_string(),
            exe: Some(PathBuf::from(exe)),
            cmd: cmd.iter().map(|arg| (*arg).to_string()).collect(),
            ..ProcessInput::default()
        }
    }

    fn context(app_key: &str, is_main: bool, own_code: bool) -> RoleContext<'_> {
        RoleContext {
            kind: AppKind::Bundle,
            app_key,
            is_main,
            own_code,
        }
    }

    #[test]
    fn chromium_switches_and_helper_names_decide_the_role() {
        let gpu = process("/x/Google Chrome Helper (GPU)", &["h", "--type=gpu-process"]);
        assert_eq!(role(&gpu, &context("com.google.Chrome", false, true)), "GPU");
        let main = process("/x/Google Chrome", &["c"]);
        assert_eq!(role(&main, &context("com.google.Chrome", true, true)), "Browser");
        let host = process(
            "/x/Code Helper (Plugin)",
            &["h", "--type=utility", "--utility-sub-type=node.mojom.NodeService"],
        );
        assert_eq!(role(&host, &context("com.microsoft.VSCode", false, true)), "Ext host");
        let tool = process("/usr/bin/git", &["git"]);
        assert_eq!(role(&tool, &context("com.microsoft.VSCode", false, false)), "Child");
    }

    #[test]
    fn interpreters_are_named_with_their_script() {
        let node = process("/usr/local/bin/node", &["node", "--max-old-space-size=8192", "/a/b/tsserver.js"]);
        assert_eq!(process_name(&node), "node (tsserver.js)");
        let python = process("/usr/bin/python3.12", &["python3", "worker.py"]);
        assert_eq!(process_name(&python), "python3.12 (worker.py)");
    }
}
