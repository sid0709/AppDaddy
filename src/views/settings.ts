/** The Settings view: appearance, sampling, attribution and collectors. */

import type { Model } from "../core/model";
import type { State } from "../core/state";
import { html, type Html } from "../ui/dom";
import { MONO, card, segment } from "./shared";
import { THEMES } from "./shell";

const INTERVALS: [number, string][] = [
  [500, "0.5s"],
  [1000, "1s"],
  [2000, "2s"],
  [5000, "5s"],
];

interface Signal {
  name: string;
  source: string;
  weight: "STRONG" | "CONFIRMS" | "HINT";
}

const RESOLVER: Record<"mac" | "win", Signal[]> = {
  mac: [
    { name: "Bundle identifier", source: "NSRunningApplication / Info.plist", weight: "STRONG" },
    { name: "App bundle path", source: "proc_pidpath (libproc), walked up to .app", weight: "STRONG" },
    { name: "Code signature team", source: "Security framework (SecCode)", weight: "CONFIRMS" },
    {
      name: "Process hierarchy",
      source: "Parent pid, and responsible pid for XPC services",
      weight: "STRONG",
    },
    { name: "Window ownership", source: "AppKit window list per pid", weight: "HINT" },
  ],
  win: [
    {
      name: "Package identity",
      source: "MSIX / AppX package family (GetPackageFamilyName)",
      weight: "STRONG",
    },
    { name: "Executable path", source: "QueryFullProcessImageName", weight: "STRONG" },
    { name: "Authenticode publisher", source: "WinVerifyTrust on the image", weight: "CONFIRMS" },
    { name: "Process hierarchy", source: "Parent pid of each process", weight: "STRONG" },
    { name: "Window ownership", source: "Top-level windows per pid", weight: "HINT" },
  ],
};

const WEIGHTS: Record<Signal["weight"], string> = {
  STRONG: "var(--ok)",
  CONFIRMS: "var(--accTx)",
  HINT: "var(--tx3)",
};

type Toggle = "dedupe" | "orphans" | "etw" | "groupBySignature";

export function settingsView(model: Model, state: State): Html {
  const platform = model.win ? "Windows" : "macOS";
  const snapshot = model.frame?.snapshot;
  const overhead = snapshot
    ? `${snapshot.engine.cpu.toFixed(2)}% CPU · ${(snapshot.engine.memory / 1048576).toFixed(1)} MB`
    : "—";

  const toggles: { key: Toggle; label: string; description: string }[] = [
    {
      key: "dedupe",
      label: "Deduplicate shared memory",
      description:
        "Subtract pages shared between processes of the same app so helpers are not counted twice.",
    },
    {
      key: "orphans",
      label: "Keep orphaned processes",
      description:
        "Show processes whose parent exited and that have no identity in an Unattributed group.",
    },
    ...(model.win
      ? [
          {
            key: "etw" as const,
            label: "Elevated ETW session",
            description:
              "Per-app network bytes on Windows come from kernel ETW events. Run AppDaddy as administrator to receive them.",
          },
        ]
      : []),
    {
      key: "groupBySignature",
      label: "Group helpers by code signature",
      description: "Treat helper executables signed by the same team or publisher as one app.",
    },
  ];

  const section = `padding: 20px 22px; display: flex; flex-direction: column`;

  return html`<div data-key="view-settings" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(min(380px, 100%), 1fr)); gap: 14px; align-items: start">
<section class="rise" style="${section}; gap: 14px; ${card(30)}">
<h2 style="margin: 0; font-size: 16px; font-weight: 600">Appearance</h2>
<div role="group" aria-label="Appearance" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px">
${THEMES.map(({ theme, label, icon }) => {
  const on = state.theme === theme;
  return html`<button data-act="theme" data-arg="${theme}" aria-pressed="${segment(on).pressed}" style="display: flex; flex-direction: column; align-items: center; gap: 6px; min-height: 72px; justify-content: center; border: 1px solid ${on ? "var(--sel)" : "var(--line)"}; border-radius: 18px; background: ${on ? "var(--card2)" : "transparent"}; font-size: 13px; font-weight: 600"><svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="${icon}"></path></svg>${label}</button>`;
})}
</div>
<h2 style="margin: 8px 0 0; font-size: 16px; font-weight: 600">Sampling</h2>
<div style="font-size: 13px; color: var(--tx2)">Interval between collector passes. Shorter is smoother and costs more.</div>
<div role="group" aria-label="Sampling interval" style="display: flex; padding: 4px; gap: 2px; background: var(--card2); border: 1px solid var(--line); border-radius: 99px; align-self: flex-start">
${INTERVALS.map(([interval, label]) => {
  const option = segment(state.interval === interval);
  return html`<button data-act="interval" data-arg="${interval}" aria-pressed="${option.pressed}" style="min-height: 36px; min-width: 56px; padding: 0 10px; border: none; border-radius: 99px; font-size: 12px; ${MONO}; background: ${option.bg}; color: ${option.fg}">${label}</button>`;
})}
</div>
<h2 style="margin: 8px 0 0; font-size: 16px; font-weight: 600">Attribution</h2>
${toggles.map(({ key, label, description }) => {
  const on = state[key];
  return html`<div style="display: flex; gap: 14px; align-items: center; padding: 12px 0; border-top: 1px solid var(--line)">
<div style="flex: 1"><div style="font-size: 14px; font-weight: 500">${label}</div><div style="font-size: 12px; color: var(--tx2); margin-top: 2px">${description}</div></div>
<button data-act="toggle" data-arg="${key}" role="switch" aria-checked="${on ? "true" : "false"}" aria-label="${label}" style="flex: none; width: 48px; height: 28px; padding: 3px; border: none; border-radius: 99px; background: ${on ? "var(--sel)" : "var(--tickSoft)"}; display: flex; justify-content: ${on ? "flex-end" : "flex-start"}; transition: background 0.25s"><span style="width: 22px; height: 22px; border-radius: 50%; background: ${on ? "var(--selTx)" : "#FFFFFF"}"></span></button>
</div>`;
})}
</section>
<div style="display: flex; flex-direction: column; gap: 14px">
<section class="rise" style="${section}; gap: 10px; ${card(30)}">
<h2 style="margin: 0; font-size: 16px; font-weight: 600">Collectors on ${platform}</h2>
${(snapshot?.collectors ?? []).map((collector) => {
  const color = collector.ok ? "var(--ok)" : "var(--warn)";
  return html`<div style="display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 13px">
<span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; background: ${color}"></span>
<span style="flex: 1">${collector.name}</span>
<span style="${MONO}; font-size: 11px; letter-spacing: 0.1em; color: ${color}">${collector.state}</span>
</div>`;
})}
<div style="${MONO}; font-size: 12px; color: var(--tx2)">Engine overhead · ${overhead}</div>
</section>
<section class="rise" style="${section}; gap: 10px; ${card(30)}">
<h2 style="margin: 0; font-size: 16px; font-weight: 600">Identity resolver order</h2>
<div style="font-size: 13px; color: var(--tx2)">Signals are tried top to bottom on ${platform}. The first strong match names the application; weaker signals only confirm it.</div>
${RESOLVER[model.platform].map(
  (signal, index) => html`<div style="display: flex; gap: 12px; align-items: center; padding: 10px 12px; background: var(--card2); border: 1px solid var(--line); border-radius: 16px">
<span style="flex: none; width: 26px; height: 26px; border-radius: 50%; display: flex; align-items: center; justify-content: center; ${MONO}; font-size: 12px; border: 1px solid var(--line2)">${index + 1}</span>
<div style="flex: 1"><div style="font-size: 13px; font-weight: 600">${signal.name}</div><div style="font-size: 12px; color: var(--tx2)">${signal.source}</div></div>
<span style="${MONO}; font-size: 10.5px; letter-spacing: 0.1em; color: ${WEIGHTS[signal.weight]}">${signal.weight}</span>
</div>`,
)}
</section>
</div>
</div>`;
}
