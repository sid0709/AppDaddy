mod aggregator;
mod collectors;
mod engine;
mod history;
mod identity;
mod model;
mod rates;
mod registry;
#[cfg(target_os = "windows")]
mod taskbar;

use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

use tauri::{Emitter, Manager, RunEvent};

use crate::collectors::{NativeCollector, installed_apps as scan_installed_apps};
use crate::engine::{Control, Shared, lock};
use crate::model::{Frame, FrameRequest, InstalledApp, Settings};

const PLATFORM: &str = if cfg!(target_os = "windows") {
    "win"
} else {
    "mac"
};

struct AppState {
    shared: Arc<Mutex<Shared>>,
    control: Sender<Control>,
    sampler: Mutex<Option<JoinHandle<()>>>,
}

// `async` keeps serialization and file system work off the UI thread.
#[tauri::command(async)]
fn frame(state: tauri::State<'_, AppState>, request: FrameRequest) -> Frame {
    engine::frame(&lock(&state.shared), &request, PLATFORM)
}

#[tauri::command(async)]
fn set_settings(state: tauri::State<'_, AppState>, settings: Settings) {
    let settings = settings.clamped();
    lock(&state.shared).settings = settings;
    let _ = state.control.send(Control::Settings(settings));
}

#[tauri::command(async)]
fn set_paused(state: tauri::State<'_, AppState>, paused: bool) {
    lock(&state.shared).paused = paused;
    let _ = state.control.send(Control::Pause(paused));
}

#[tauri::command(async)]
fn installed_apps() -> Vec<InstalledApp> {
    scan_installed_apps()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            for window in app.webview_windows().values() {
                #[cfg(target_os = "windows")]
                if let Err(err) = taskbar::set_icon(window.hwnd()?.0) {
                    eprintln!("the taskbar icon could not be set: {err}");
                }
                // Not earlier: WebView2 can take seconds to start, and until
                // then the window is blank and does not respond, which makes
                // the Windows taskbar settle for a generic icon.
                window.show()?;
            }
            let shared: Arc<Mutex<Shared>> = Arc::default();
            let (control, commands) = channel();
            let handle = app.handle().clone();
            let published = Arc::clone(&shared);
            let sampler = std::thread::Builder::new()
                .name("sampler".to_string())
                .spawn(move || {
                    engine::run(NativeCollector::new(), &published, &commands, |seq| {
                        let _ = handle.emit("sampled", seq);
                    });
                })?;
            app.manage(AppState {
                shared,
                control,
                sampler: Mutex::new(Some(sampler)),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            frame,
            set_settings,
            set_paused,
            installed_apps
        ])
        .build(tauri::generate_context!())
        .expect("error while building the application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                // Let the sampler drop the collector so its subprocesses end.
                let state = app.state::<AppState>();
                let _ = state.control.send(Control::Shutdown);
                let sampler = state
                    .sampler
                    .lock()
                    .unwrap_or_else(|err| err.into_inner())
                    .take();
                if let Some(sampler) = sampler {
                    let _ = sampler.join();
                }
            }
        });
}
