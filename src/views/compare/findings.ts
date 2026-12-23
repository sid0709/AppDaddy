/** Plain-language conclusions drawn from the comparison. */

import { fmtMem, fmtRate, pct } from "../../core/format";
import type { Model } from "../../core/model";
import { html, type Html } from "../../ui/dom";
import { EYEBROW, MONO, card } from "../shared";
import type { Comparison, Running } from "./context";

interface Finding {
  label: string;
  color: string;
  text: string;
  sub: string;
}

/** Below this an application's CPU is noise, and ratios against it absurd. */
const IDLE_CPU = 0.05;

function findings(model: Model, comparison: Comparison): Finding[] {
  const { running, lowMem, highMem, lowCpu, highCpu, range } = comparison;
  if (!lowMem || !highMem || !lowCpu || !highCpu) {
    return [
      {
        label: "Comparison",
        color: "var(--tx3)",
        text:
          running.length === 0
            ? "Add applications to start comparing."
            : "Add one more running application to see how they compare.",
        sub: "Use Add applications or a quick set",
      },
    ];
  }

  const saving = highMem.app.mem > 0 ? Math.round((1 - lowMem.app.mem / highMem.app.mem) * 100) : 0;
  const cpu =
    highCpu.avg < IDLE_CPU
      ? "None of these applications used measurable CPU."
      : lowCpu.avg < IDLE_CPU
        ? `${highCpu.name} averaged ${pct(highCpu.avg)} CPU while ${lowCpu.name} was idle.`
        : `${highCpu.name} averaged ${(highCpu.avg / lowCpu.avg).toFixed(1)}× the CPU of ${lowCpu.name}.`;

  const count = (item: Running) => item.app.procs.length;
  const most = running.reduce((best, item) => (count(item) > count(best) ? item : best));
  const fewest = running.reduce((best, item) => (count(item) < count(best) ? item : best));

  const list: Finding[] = [
    {
      label: "Memory",
      color: lowMem.slot,
      text: `${lowMem.name} uses ${saving}% less memory than ${highMem.name}.`,
      sub: `${fmtMem(lowMem.app.mem)} vs ${fmtMem(highMem.app.mem)}`,
    },
    {
      label: `CPU, last ${range}`,
      color: highCpu.slot,
      text: cpu,
      sub: `${pct(highCpu.avg)} vs ${pct(lowCpu.avg)} · peak ${pct(highCpu.peak)}`,
    },
    {
      label: "Processes",
      color: most.slot,
      text: `${most.name} runs ${count(most)} processes; ${fewest.name} runs ${count(fewest)}.`,
      sub: "Helpers, tabs and GPU processes included",
    },
  ];

  const traffic = (item: Running) => item.app.down + item.app.up;
  const busiest = running.reduce((best, item) => (traffic(item) > traffic(best) ? item : best));
  if (model.netOff) {
    list.push({
      label: "Network",
      color: "var(--tx3)",
      text: model.win
        ? "Network comparison is off until the ETW session is elevated."
        : "Network comparison is off: per-app statistics are unavailable.",
      sub: model.win ? "Settings › Elevated ETW session" : "Settings › Collectors",
    });
  } else {
    list.push({
      label: "Network",
      color: busiest.slot,
      text:
        traffic(busiest) < 0.05
          ? "None of these applications is using the network right now."
          : `${busiest.name} is moving the most data right now.`,
      sub: `↓ ${fmtRate(busiest.app.down)} · ↑ ${fmtRate(busiest.app.up)}`,
    });
  }
  return list;
}

export function findingsPanel(model: Model, comparison: Comparison): Html {
  return html`<section class="rise" data-key="findings" aria-label="Findings" style="animation-delay: 120ms; flex: 1 1 290px; min-width: 0; padding: 18px 20px; display: flex; flex-direction: column; ${card(30)}">
<div style="${EYEBROW}">Findings · last ${comparison.range}</div>
${findings(model, comparison).map(
  (finding) => html`<div style="padding: 14px 0; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; gap: 4px">
<div style="display: flex; align-items: center; gap: 8px; ${MONO}; font-size: 10.5px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--tx3)"><span aria-hidden="true" style="width: 8px; height: 8px; border-radius: 50%; background: ${finding.color}"></span>${finding.label}</div>
<div style="font-size: 14px; font-weight: 500; line-height: 1.45; text-wrap: pretty">${finding.text}</div>
<div style="${MONO}; font-size: 11.5px; color: var(--tx2)">${finding.sub}</div>
</div>`,
)}
</section>`;
}
