import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";

import type { EngineSettings, Frame, FrameRequest, InstalledApp } from "./types";

/** Everything the UI needs from the monitoring engine. */
export interface Backend {
  frame(request: FrameRequest): Promise<Frame>;
  setSettings(settings: EngineSettings): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
  installedApps(): Promise<InstalledApp[]>;
  /** Calls `listener` after every collector pass. */
  onSampled(listener: () => void): Promise<void>;
  /** Calls `listener` with the window's focus, now and on every change. */
  onFocus(listener: (focused: boolean) => void): Promise<void>;
  /** `null` follows the system appearance. */
  setWindowTheme(theme: "light" | "dark" | null): Promise<void>;
}

export const tauriBackend: Backend = {
  frame: (request) => invoke<Frame>("frame", { request }),
  setSettings: (settings) => invoke("set_settings", { settings }),
  setPaused: (paused) => invoke("set_paused", { paused }),
  installedApps: () => invoke<InstalledApp[]>("installed_apps"),
  onSampled: async (listener) => {
    await listen("sampled", () => listener());
  },
  onFocus: async (listener) => {
    const current = getCurrentWindow();
    await current.onFocusChanged(({ payload }) => listener(payload));
    listener(await current.isFocused());
  },
  setWindowTheme: (theme) => getCurrentWindow().setTheme(theme),
};
