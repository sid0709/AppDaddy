/**
 * Looks inside the running Windows app through WebView2's debugging port:
 * the engine must deliver data, and AppDaddy must own the processes that draw
 * its window. Saves a picture of the main views to the folder given.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const folder = process.argv[2];

async function page() {
  for (let attempt = 0; attempt < 40; attempt++) {
    const targets = await fetch("http://127.0.0.1:9222/json").then((r) => r.json(), () => []);
    const found = targets.find((target) => target.type === "page");
    if (found) return found.webSocketDebuggerUrl;
    await sleep(500);
  }
  throw new Error("WebView2's debugging port did not answer");
}

const socket = new WebSocket(await page());
await new Promise((resolve, reject) => {
  socket.onopen = resolve;
  socket.onerror = reject;
});
const waiting = new Map();
socket.onmessage = ({ data }) => {
  const { id, result, error } = JSON.parse(data);
  if (error) waiting.get(id)?.reject(new Error(error.message));
  else waiting.get(id)?.resolve(result);
};
let next = 0;
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    waiting.set(++next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params }));
  });
async function evaluate(expression) {
  const { result, exceptionDetails } = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? "script error");
  return result.value;
}

// Enough passes for rates, signatures and charts.
await sleep(12_000);
const request = JSON.stringify({ range: 0, ids: [], metrics: [] });
const frame = await evaluate(`window.__TAURI_INTERNALS__.invoke("frame", { request: ${request} })`);
const { apps, collectors } = frame.snapshot;
for (const app of [...apps].sort((a, b) => b.memory - a.memory)) {
  const memory = `${(app.memory / 2 ** 20).toFixed(0)} MB`.padStart(8);
  const cpu = `${app.cpu.toFixed(1)}%`.padStart(7);
  console.log(`${app.name.padEnd(52)} ${String(app.processes.length).padStart(4)}p ${cpu} ${memory}`);
}
console.log(collectors.map((collector) => `${collector.name}: ${collector.state}`).join(", "));

const problems = collectors.filter((c) => !c.ok).map((c) => `${c.name} is ${c.state}`);
const own = apps.find((app) => app.name === "AppDaddy");
const drawing = own?.processes.filter((p) => p.name.startsWith("msedgewebview2.exe")) ?? [];
console.log("AppDaddy:", own?.processes.map((p) => `${p.name} [${p.role}]`).join(", "));
if (drawing.length < 3) problems.push("AppDaddy does not own its WebView2 processes");
if (apps.some((app) => app.name.includes("Operating System"))) problems.push("an app is named after Windows");

for (const view of ["compare", "overview", "settings"]) {
  await evaluate(`document.querySelector('[data-act="view"][data-arg="${view}"]').click()`);
  await sleep(2500);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(folder, `screenshot-${view}.png`), Buffer.from(data, "base64"));
}
socket.close();
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
