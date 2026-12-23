import "@fontsource/inter/200.css";
import "@fontsource/inter/300.css";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/space-grotesk/500.css";
import "@fontsource/space-grotesk/600.css";
import "@fontsource/space-grotesk/700.css";
import "./styles.css";

import { isTauri } from "@tauri-apps/api/core";

import { App } from "./app";
import { tauriBackend, type Backend } from "./core/backend";

async function backend(): Promise<Backend> {
  // In a plain browser, development builds replay the design's sample data.
  if (import.meta.env.DEV && !isTauri()) return (await import("./dev/mock")).mockBackend();
  return tauriBackend;
}

const root = document.querySelector("#app");
if (root) void backend().then((chosen) => new App(root, chosen).start());
