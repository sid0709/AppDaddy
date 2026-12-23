/** Navigation rail and header around whichever view is open. */

import logo from "../../assets/avatar.svg";
import { hms } from "../core/format";
import type { Model } from "../core/model";
import type { State, Theme, View } from "../core/state";
import { html, type Html } from "../ui/dom";
import { GLASS, MONO, card, segment } from "./shared";

const VIEWS: { view: View; nav: string; title: string; subtitle: string; icon: string }[] = [
  {
    view: "compare",
    nav: "Compare",
    title: "Compare",
    subtitle:
      "Pick the applications you care about and watch them side by side. Each one includes all of its helper processes.",
    icon: "M2 14V8 M6 14V3 M10 14V10 M14 14V6",
  },
  {
    view: "overview",
    nav: "Apps",
    title: "Applications",
    subtitle:
      "Every process grouped under the app it belongs to. Tick Compare to add an app to your comparison.",
    icon: "M2 3h12v10H2z M2 7h12 M6 7v6",
  },
  {
    view: "history",
    nav: "History",
    title: "History",
    subtitle: "Usage over time per application. Click an app below to hide or show its line.",
    icon: "M2 13l3-5 3 3 3-6 3 4",
  },
  {
    view: "events",
    nav: "Events",
    title: "Lifecycle events",
    subtitle: "Processes starting, exiting and changing which app they belong to.",
    icon: "M3 4h10 M3 8h10 M3 12h6",
  },
  {
    view: "settings",
    nav: "Settings",
    title: "Settings",
    subtitle: "How the engine samples and attributes resources.",
    icon: "M8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5z M8 1v2 M8 13v2 M1 8h2 M13 8h2 M3 3l1.4 1.4 M11.6 11.6L13 13 M3 13l1.4-1.4 M11.6 4.4L13 3",
  },
];

export const THEMES: { theme: Theme; label: string; icon: string }[] = [
  {
    theme: "light",
    label: "Light",
    icon: "M8 5a3 3 0 1 0 0 6a3 3 0 1 0 0-6z M8 1v1.5 M8 13.5V15 M1 8h1.5 M13.5 8H15 M3 3l1 1 M12 12l1 1 M3 13l1-1 M12 4l1-1",
  },
  { theme: "dark", label: "Dark", icon: "M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5z" },
  { theme: "system", label: "System", icon: "M2 3h12v8H2z M6 14h4 M8 11v3" },
];

const PAGE = [
  "font-variant-numeric: tabular-nums",
  "min-height: 100vh",
  "box-sizing: border-box",
  "padding: 24px",
  "font-family: Inter, system-ui, sans-serif",
  "color: var(--tx)",
  "background-color: var(--bg)",
  "background-image: var(--bgimg), linear-gradient(var(--grid) 1px, transparent 1px), linear-gradient(90deg, var(--grid) 1px, transparent 1px)",
  "background-size: auto, 32px 32px, 32px 32px",
].join("; ");

const SHELL = `max-width: 1500px; margin: 0 auto; box-sizing: border-box; padding: 14px; display: flex; flex-wrap: wrap; gap: 14px; align-items: flex-start; background: var(--shell); border: 1px solid var(--line2); border-radius: 36px; box-shadow: var(--shadow); ${GLASS}`;

export function shell(model: Model, state: State, content: Html): Html {
  return html`<div class="page th-${state.theme}" style="${PAGE}">
<div class="shell" style="${SHELL}">
${navigation(state)}
<main style="flex: 999 1 640px; min-width: 0; display: flex; flex-direction: column; gap: 14px">
${header(model, state)}
${content}
</main>
</div>
</div>`;
}

function navigation(state: State): Html {
  const active = VIEWS.findIndex((entry) => entry.view === state.view);
  return html`<nav class="navcol" aria-label="Main" style="flex: 0 0 84px; display: flex; flex-direction: column; align-items: center; gap: 12px; align-self: stretch">
<img class="navround navlogo" src="${logo}" alt="AppDaddy" width="64" height="64" draggable="false" style="border-radius: 50%; box-shadow: var(--shadow)">
<div class="navrail" style="position: relative; width: 84px; box-sizing: border-box; padding: 10px 8px; display: flex; flex-direction: column; gap: 6px; background: var(--card); border: 1px solid var(--line); border-radius: 42px; box-shadow: var(--shadow); ${GLASS}">
<span class="navpill" aria-hidden="true" style="position: absolute; left: 8px; right: 8px; top: 10px; height: 62px; border-radius: 22px; background: var(--sel); box-shadow: 0 6px 16px rgba(0,0,0,0.18); transform: translateY(${active * 68}px); transition: transform 0.5s cubic-bezier(.3,1.35,.45,1)"></span>
${VIEWS.map((entry) => {
  const on = entry.view === state.view;
  return html`<button class="${on ? "rail navactive" : "rail"}" data-act="view" data-arg="${entry.view}" aria-current="${on ? "page" : "false"}" style="position: relative; transition: background 0.3s, color 0.35s; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; min-height: 62px; border: none; border-radius: 22px; background: transparent; color: ${on ? "var(--selTx)" : "var(--tx2)"}">
<svg width="20" height="20" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${entry.icon}"></path></svg>
<span style="font-size: 10.5px; font-weight: 600; letter-spacing: 0.01em">${entry.nav}</span>
</button>`;
})}
</div>
<div class="navspace" style="flex: 1"></div>
<button class="navround" data-act="pause" aria-label="${state.paused ? "Resume live sampling" : "Pause live sampling"}" aria-pressed="${state.paused ? "true" : "false"}" style="width: 64px; height: 64px; border-radius: 50%; border: 1px solid var(--line); background: var(--card); box-shadow: var(--shadow); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 3px">
<span class="${state.paused ? "" : "pulse"}" aria-hidden="true" style="width: 10px; height: 10px; border-radius: 50%; background: ${state.paused ? "var(--tx3)" : "var(--ok)"}"></span>
<span style="${MONO}; font-size: 10px; font-weight: 600; letter-spacing: 0.1em; color: var(--tx2)">${state.paused ? "PAUSED" : "LIVE"}</span>
</button>
</nav>`;
}

function header(model: Model, state: State): Html {
  const entry = VIEWS.find((view) => view.view === state.view) ?? VIEWS[0];
  const snapshot = model.frame?.snapshot;
  const readouts = [
    { label: "UPTIME", value: snapshot ? hms(snapshot.uptimeSecs) : "—" },
    { label: "SAMPLE", value: `${(state.interval / 1000).toFixed(1)}s` },
    { label: "ENGINE", value: snapshot ? `${snapshot.engine.cpu.toFixed(2)}%` : "—" },
  ];
  return html`<header class="hdr rise" style="display: flex; flex-wrap: wrap; align-items: center; gap: 14px; padding: 14px 16px 14px 24px; ${card(28)}">
<div style="flex: 1 1 300px; min-width: 0">
<div style="${MONO}; font-size: 11px; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: var(--tx3)">AppDaddy / ${entry.title}</div>
<h1 style="margin: 2px 0 0; font-family: 'Space Grotesk', Inter, sans-serif; font-size: 26px; font-weight: 600; letter-spacing: -0.015em">${entry.title}</h1>
<div style="font-size: 13px; color: var(--tx2); margin-top: 2px">${entry.subtitle}</div>
</div>
<div class="hide-sm" style="display: flex; gap: 18px; padding: 0 6px; ${MONO}">
${readouts.map(
  (readout) =>
    html`<div style="display: flex; flex-direction: column; gap: 2px"><span style="font-size: 10.5px; letter-spacing: 0.12em; color: var(--tx3)">${readout.label}</span><span style="font-size: 13px; font-weight: 500; color: var(--tx)">${readout.value}</span></div>`,
)}
</div>
<div title="Collectors are chosen for the system this runs on" style="display: flex; align-items: center; gap: 8px; min-height: 40px; padding: 0 14px; border: 1px solid var(--line); border-radius: 99px; background: var(--card2); font-size: 13px; color: var(--tx2)">
<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="1.5" y="2" width="11" height="8" rx="1.5"></rect><path d="M5 12.5h4"></path></svg>${model.win ? "Windows" : "macOS"} · detected
</div>
<div role="group" aria-label="Appearance" style="display: flex; padding: 4px; gap: 2px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px">
${THEMES.map(({ theme, label, icon }) => {
  const option = segment(state.theme === theme);
  return html`<button data-act="theme" data-arg="${theme}" aria-pressed="${option.pressed}" aria-label="${label}" title="${label}" style="width: 36px; height: 36px; border: none; border-radius: 50%; display: flex; align-items: center; justify-content: center; background: ${option.bg}; color: ${option.fg}; transition: background 0.25s, color 0.25s"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${icon}"></path></svg></button>`;
})}
</div>
</header>`;
}
