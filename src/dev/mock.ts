/**
 * Development only: stands in for the engine in a plain browser by replaying
 * the design prototype's simulated machine, so the two can be compared pixel
 * for pixel. `?os=win`, `?t=<seconds>` and `?paused` pick the moment shown.
 */

import type { Backend } from "../core/backend";
import type {
  AppEvent,
  AppRow,
  EventKind,
  Evidence,
  Frame,
  FrameRequest,
  Platform,
  Series,
  Values,
} from "../core/types";

type SampleProcess = [
  mac: string,
  win: string,
  role: string,
  cpu: number,
  mem: number,
  depth: number,
  count: number,
];

interface Sample {
  id: string;
  name: string;
  winName?: string;
  ini: string;
  color: string;
  tint: string;
  sh: number;
  only?: Platform;
  idle?: Platform | "both";
  net: [number, number];
  disk: [number, number];
  mac: string;
  macPath: string;
  win: string;
  pub: string;
  pkg: string;
  flag?: string;
  note?: string;
  orphan?: boolean;
  p: SampleProcess[];
}

const NZ = (t: number, s: number) =>1+0.35*Math.sin(t*0.61+s)+0.18*Math.sin(t*1.73+s*2.1)+0.08*Math.sin(t*4.1+s*0.7);
const SL = (t: number, s: number) =>1+0.05*Math.sin(t*0.03+s)+0.02*Math.sin(t*0.4+s);
const APPS: Sample[] = [
{id:'chrome',name:'Google Chrome',ini:'G',color:'#3B82F6',tint:'',sh:0.24,net:[820,96],disk:[140,60],mac:'com.google.Chrome',macPath:'/Applications/Google Chrome.app',win:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',pub:'Google LLC',pkg:'Not packaged (Win32)',p:[['Google Chrome','chrome.exe','Browser',3.2,420,0,1],['Google Chrome Helper (GPU)','chrome.exe --type=gpu-process','GPU',4.1,310,1,1],['Google Chrome Helper (Renderer)','chrome.exe --type=renderer','Renderer',2.6,260,1,5],['Google Chrome Helper','chrome.exe --type=utility (network)','Utility',0.9,90,1,1],['Google Chrome Helper','chrome.exe --type=utility (storage)','Utility',0.3,48,1,1],['chrome_crashpad_handler','chrome.exe --type=crashpad-handler','Helper',0,8,1,1]]},
{id:'safari',name:'Safari',ini:'S',color:'#0EA5E9',tint:'',sh:0.18,only:'mac',net:[600,70],disk:[60,30],mac:'com.apple.Safari',macPath:'/Applications/Safari.app',win:'',pub:'Apple Inc.',pkg:'',note:'Safari\u2019s web content, GPU and networking processes are XPC services started by launchd, so they are not Safari\u2019s children. They are attributed through the responsible-process ID macOS records for each XPC service.',p:[['Safari','','Browser',2.0,260,0,1],['Safari Web Content','','Renderer',1.6,190,1,4],['Safari Graphics and Media','','GPU',1.8,140,1,1],['Safari Networking','','Network',0.6,70,1,1]]},
{id:'edge',name:'Microsoft Edge',ini:'E',color:'#10B981',tint:'',sh:0.24,net:[540,60],disk:[90,40],mac:'com.microsoft.edgemac',macPath:'/Applications/Microsoft Edge.app',win:'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',pub:'Microsoft Corporation',pkg:'Not packaged (Win32)',p:[['Microsoft Edge','msedge.exe','Browser',2.8,380,0,1],['Microsoft Edge Helper (GPU)','msedge.exe --type=gpu-process','GPU',3.0,260,1,1],['Microsoft Edge Helper (Renderer)','msedge.exe --type=renderer','Renderer',2.1,220,1,4],['Microsoft Edge Helper','msedge.exe --type=utility (network)','Utility',0.7,80,1,1],['Microsoft Edge Helper','msedge.exe --type=utility (storage)','Utility',0.2,40,1,1]]},
{id:'firefox',name:'Firefox',ini:'F',color:'#F97316',tint:'',sh:0.2,idle:'mac',net:[300,40],disk:[50,35],mac:'org.mozilla.firefox',macPath:'/Applications/Firefox.app',win:'C:\\Program Files\\Mozilla Firefox\\firefox.exe',pub:'Mozilla Corporation',pkg:'Not packaged (Win32)',p:[['firefox','firefox.exe','Browser',2.4,400,0,1],['Firefox Web Content','firefox.exe -contentproc (tab)','Renderer',1.8,180,1,3],['Firefox GPU Helper','firefox.exe -contentproc (gpu)','GPU',1.5,150,1,1],['Firefox Utility','firefox.exe -contentproc (utility)','Utility',0.4,60,1,1]]},
{id:'code',name:'Visual Studio Code',ini:'C',color:'#6366F1',tint:'',sh:0.12,net:[8,3],disk:[220,180],mac:'com.microsoft.VSCode',macPath:'/Applications/Visual Studio Code.app',win:'%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe',pub:'Microsoft Corporation',pkg:'Not packaged (Win32)',p:[['Code','Code.exe','Main',1.0,180,0,1],['Code Helper (GPU)','Code.exe --type=gpu-process','GPU',0.6,120,1,1],['Code Helper (Renderer)','Code.exe --type=renderer','Renderer',2.2,380,1,1],['Code Helper (Plugin)','Code.exe --type=utility (extension host)','Ext host',3.0,420,1,1],['node (tsserver.js)','node.exe (tsserver.js)','Child',5.5,640,2,1],['rust-analyzer','rust-analyzer.exe','Child',8.0,1100,2,1]]},
{id:'zoom',name:'Zoom',ini:'Z',color:'#F59E0B',tint:'',sh:0.08,net:[1400,1100],disk:[5,8],mac:'us.zoom.xos',macPath:'/Applications/zoom.us.app',win:'%APPDATA%\\Zoom\\bin\\Zoom.exe',pub:'Zoom Video Communications, Inc.',pkg:'Not packaged (Win32)',p:[['zoom.us','Zoom.exe','Main',6.5,380,0,1],['CptHost','CptHost.exe','Helper',2.0,90,1,1],['aomhost','aomhost64.exe','Helper',0.6,40,1,1]]},
{id:'docker',name:'Docker Desktop',ini:'D',color:'#14B8A6',tint:'',sh:0.05,net:[210,140],disk:[640,880],mac:'com.docker.docker',macPath:'/Applications/Docker.app',win:'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',pub:'Docker Inc',pkg:'Not packaged (Win32)',flag:'VM',note:'The Linux VM runs in a hypervisor process the OS reports separately. It is attributed here through its parent chain on macOS and the docker-desktop WSL distro on Windows. Guest network traffic is partly attributed: traffic that leaves through the VM bridge is counted, host-only traffic is not.',p:[['Docker Desktop','Docker Desktop.exe','Main',0.6,160,0,1],['com.docker.backend','com.docker.backend.exe','Service',1.4,210,1,1],['com.docker.vpnkit','vpnkit.exe','Network',0.5,40,2,1],['com.apple.Virtualization.VirtualMachine','vmmem (WSL: docker-desktop)','VM',12,2048,1,1]]},
{id:'figma',name:'Figma',ini:'F',color:'#A855F7',tint:'',sh:0.2,net:[60,22],disk:[18,10],mac:'com.figma.Desktop',macPath:'/Applications/Figma.app',win:'%LOCALAPPDATA%\\Figma\\Figma.exe',pub:'Figma, Inc.',pkg:'Not packaged (Win32)',p:[['Figma','Figma.exe','Main',0.8,200,0,1],['Figma Helper (GPU)','Figma.exe --type=gpu-process','GPU',2.4,260,1,1],['Figma Helper (Renderer)','Figma.exe --type=renderer','Renderer',3.1,520,1,2]]},
{id:'slack',name:'Slack',ini:'S',color:'#EC4899',tint:'',sh:0.2,net:[45,12],disk:[12,20],mac:'com.tinyspeck.slackmacgap',macPath:'/Applications/Slack.app',win:'%LOCALAPPDATA%\\slack\\slack.exe',pub:'Slack Technologies',pkg:'Not packaged (Win32)',p:[['Slack','slack.exe','Main',1.1,210,0,1],['Slack Helper (GPU)','slack.exe --type=gpu-process','GPU',0.8,150,1,1],['Slack Helper (Renderer)','slack.exe --type=renderer','Renderer',1.4,240,1,2]]},
{id:'spotify',name:'Spotify',ini:'S',color:'#22C55E',tint:'',sh:0.15,net:[320,8],disk:[30,45],mac:'com.spotify.client',macPath:'/Applications/Spotify.app',win:'%APPDATA%\\Spotify\\Spotify.exe',pub:'Spotify AB',pkg:'Not packaged (Win32)',p:[['Spotify','Spotify.exe','Main',1.2,190,0,1],['Spotify Helper (GPU)','Spotify.exe --type=gpu-process','GPU',0.5,90,1,1],['Spotify Helper (Renderer)','Spotify.exe --type=renderer','Renderer',1.0,170,1,1],['Spotify Helper','Spotify.exe --type=utility (audio)','Utility',0.7,60,1,1]]},
{id:'finder',name:'Finder',winName:'File Explorer',ini:'F',color:'#64748B',tint:'',sh:0,net:[0.4,0.1],disk:[12,3],mac:'com.apple.finder',macPath:'/System/Library/CoreServices/Finder.app',win:'C:\\Windows\\explorer.exe',pub:'Microsoft Windows',pkg:'Not packaged (system)',p:[['Finder','explorer.exe','Main',0.4,110,0,1]]},
{id:'teams',name:'Microsoft Teams',ini:'T',color:'#8B5CF6',tint:'',sh:0.2,idle:'both',net:[200,150],disk:[20,20],mac:'com.microsoft.teams2',macPath:'/Applications/Microsoft Teams.app',win:'MSTeams_8wekyb3d8bbwe',pub:'Microsoft Corporation',pkg:'MSTeams_8wekyb3d8bbwe',p:[['MSTeams','ms-teams.exe','Main',2,300,0,1]]},
{id:'orphan',name:'Unattributed',ini:'?',color:'#EAB308',tint:'',sh:0,net:[4,1],disk:[2,1],orphan:true,flag:'Ambiguous',mac:'No bundle identifier',macPath:'\u2014',win:'No package identity',pub:'Unsigned',pkg:'\u2014',note:'These processes could not be tied to an application with confidence: their parent exited before they were first sampled, and they carry no bundle or package identity. They are kept together rather than silently dropped or guessed.',p:[['node (parent exited, PPID 1)','node.exe (parent exited)','Orphan',1.8,150,0,1],['python3 worker.py','python.exe worker.py','Unknown',0.9,80,0,1]]}
];

const MB = 1048576;
const KB = 1024;
const STEPS = [1, 15, 60, 1440];

const available = (app: Sample, platform: Platform) => !(app.only && app.only !== platform);
const isIdle = (app: Sample, platform: Platform) => app.idle === "both" || app.idle === platform;
const identity = (app: Sample) => (app.orphan ? "orphan" : app.mac);
const nameOn = (app: Sample, platform: Platform) =>
  platform === "win" && app.winName ? app.winName : app.name;

/** The prototype's `appsAt`: every running application at time `t`. */
function appsAt(t: number, platform: Platform) {
  const win = platform === "win";
  return APPS.filter((app) => available(app, platform) && !isIdle(app, platform)).map((app, ai) => {
    const procs: { pid: number; name: string; role: string; depth: number; cpu: number; mem: number }[] = [];
    app.p.forEach((p, pi) => {
      let count = p[6];
      if (p[2] === "Renderer") {
        if (app.id === "chrome") count += Math.floor(t / 9) % 3;
        else if (app.id === "edge") count += Math.floor((t + 4) / 13) % 2;
        else if (app.id === "safari") count += Math.floor((t + 7) / 17) % 2;
      }
      for (let j = 0; j < count; j++) {
        const seed = ai * 7.3 + pi * 2.1 + j * 1.7;
        procs.push({
          pid: 20311 + ai * 1311 + pi * 97 + j * 11,
          name: win ? p[1] : p[0],
          role: p[2],
          depth: p[5],
          cpu: Math.max(0, p[3] * NZ(t, seed)),
          mem: p[4] * SL(t, seed) * (1 + j * 0.07),
        });
      }
    });
    const cpu = procs.reduce((sum, p) => sum + p.cpu, 0);
    const memSum = procs.reduce((sum, p) => sum + p.mem, 0);
    return {
      app,
      procs,
      cpu,
      memSum,
      mem: memSum * (1 - app.sh),
      down: app.net[0] * NZ(t * 0.8, ai + 0.5),
      up: app.net[1] * NZ(t * 0.9, ai + 1.5),
      dr: app.disk[0] * NZ(t * 0.7, ai + 2.5),
      dw: app.disk[1] * NZ(t * 0.75, ai + 3.5),
    };
  });
}

type Moment = ReturnType<typeof appsAt>[number];

function evidence(moment: Moment, platform: Platform): Evidence[] {
  const { app, procs } = moment;
  const win = platform === "win";
  const root = procs[0];
  const hierarchy =
    app.id === "safari"
      ? `${procs.length - 1} XPC services, responsible pid ${root.pid}`
      : `${procs.length - 1} descendants of pid ${root.pid}`;
  const row = (label: string, value: string, tone: Evidence["tone"]) => ({ label, value, tone });
  if (app.orphan) {
    return [
      row("Bundle / package", win ? "No package identity" : "No bundle identifier", "warn"),
      row("Parent chain", win ? "Parent pid exited; no job object" : "Reparented to launchd (pid 1)", "warn"),
      row("Code signature", "Unsigned interpreter", "accent"),
      row("Executable path", win ? "C:\\Users\\[you]\\AppData\\\u2026\\node.exe" : "/usr/local/bin/node", "accent"),
    ];
  }
  return win
    ? [
        row("Executable path", app.win, "ok"),
        row("Authenticode publisher", app.pub, "ok"),
        row("Package identity", app.pkg, "muted"),
        row("Process hierarchy", hierarchy, "ok"),
      ]
    : [
        row("Bundle identifier", app.mac, "ok"),
        row("App bundle path", app.macPath, "ok"),
        row("Code signature", `Signed (${app.pub})`, "ok"),
        row(app.id === "safari" ? "Responsible process" : "Process hierarchy", hierarchy, "ok"),
      ];
}

function appRow(moment: Moment, t: number, platform: Platform, netOff: boolean): AppRow {
  const { app, procs } = moment;
  const secs = t + 5400;
  return {
    id: identity(app),
    name: nameOn(app, platform),
    kind: app.orphan ? "orphan" : "bundle",
    flag: app.flag ?? null,
    note: app.note ?? null,
    confidence: app.orphan ? 0.42 : 0.98,
    identifier: platform === "win" ? app.win : app.mac,
    evidence: evidence(moment, platform),
    cpu: moment.cpu,
    memory: moment.mem * MB,
    resident: moment.memSum * MB,
    rxRate: netOff ? null : moment.down * KB,
    txRate: netOff ? null : moment.up * KB,
    readRate: moment.dr * KB,
    writeRate: moment.dw * KB,
    rxTotal: netOff ? null : app.net[0] * secs * KB,
    txTotal: netOff ? null : app.net[1] * secs * KB,
    readTotal: app.disk[0] * secs * KB,
    writeTotal: app.disk[1] * secs * KB,
    processes: procs.map((p) => ({
      pid: p.pid,
      name: p.name,
      role: p.role,
      depth: p.depth,
      cpu: p.cpu,
      memory: p.mem * MB,
      resident: p.mem * MB,
    })),
  };
}

function events(t: number, platform: Platform): AppEvent[] {
  const win = platform === "win";
  const templates: [EventKind, string][] = [
    ["Spawned", `${win ? "chrome.exe --type=renderer" : "Google Chrome Helper (Renderer)"} started and joined Google Chrome via parent chain`],
    ["Exited", `${win ? "slack.exe --type=renderer" : "Slack Helper (Renderer)"} exited; Slack now has 3 processes`],
    ["Regrouped", "rust-analyzer moved from Unattributed to Visual Studio Code after its parent was resolved"],
    ["Orphaned", `node lost its parent (${win ? "parent pid exited" : "reparented to launchd"}); kept in Unattributed for review`],
    ["Identified", win ? "New application resolved: msedge.exe via Authenticode publisher" : "Safari Web Content attributed to Safari via responsible process (its parent is launchd)"],
    ["Spawned", `${win ? "msedge.exe --type=renderer" : "Microsoft Edge Helper (Renderer)"} started and joined Microsoft Edge`],
  ];
  const start = new Date();
  start.setHours(15, 33, 0, 0);
  const list: AppEvent[] = [];
  for (let k = Math.floor(t); list.length < 200 && k > t - 400 && k >= 0; k--) {
    if (k % 4 !== 0) continue;
    const [kind, text] = templates[(k / 4) % templates.length];
    list.push({ id: k, atMs: start.getTime() + k * 1000, kind, text, pid: 20311 + ((k * 37) % 9000) });
  }
  return list;
}

export function mockBackend(): Backend {
  const query = new URLSearchParams(location.search);
  const platform: Platform = query.get("os") === "win" ? "win" : "mac";
  let t = Number(query.get("t") ?? 180);
  let paused = query.has("paused");
  let interval = 1000;
  let etw = true;
  let listener = () => {};
  let timer = 0;
  const schedule = () => {
    clearInterval(timer);
    timer = window.setInterval(() => {
      if (paused) return;
      t += interval / 1000;
      listener();
    }, interval);
  };

  const build = (request: FrameRequest): Frame => {
    const netOff = platform === "win" && !etw;
    const step = STEPS[request.range] ?? 1;
    const now = appsAt(t, platform);
    const history = Array.from({ length: 60 }, (_, index) => appsAt(t - (59 - index) * step, platform));
    const recent = Array.from({ length: 30 }, (_, index) => appsAt(t - (29 - index), platform));

    const series: Record<string, Series> = {};
    const spark: Record<string, Values> = {};
    now.forEach((moment, position) => {
      const id = identity(moment.app);
      spark[id] = recent.map((all) => all[position].cpu);
      if (request.ids && !request.ids.includes(id)) return;
      const over = (value: (m: Moment) => number | null) => history.map((all) => value(all[position]));
      series[id] = {
        cpu: over((m) => m.cpu),
        mem: over((m) => m.mem * MB),
        rss: over((m) => m.memSum * MB),
        rx: over((m) => (netOff ? null : m.down * KB)),
        tx: over((m) => (netOff ? null : m.up * KB)),
        read: over((m) => m.dr * KB),
        write: over((m) => m.dw * KB),
        count: over((m) => m.procs.length),
      };
    });

    return {
      platform,
      paused,
      intervalMs: interval,
      stepSecs: step,
      series,
      spark,
      snapshot: {
        seq: Math.round(t * 1000),
        sampledAtMs: Date.now(),
        uptimeSecs: t + 5400,
        logicalCpus: 10,
        totalMemory: 32768 * MB,
        engine: {
          cpu: 0.18 + 0.15 * (1000 / interval) + 0.05 * Math.sin(t),
          memory: (17.6 + 0.2 * Math.sin(t * 0.1)) * MB,
        },
        collectors:
          platform === "win"
            ? [
                { name: "Kernel process table", state: "OK", ok: true },
                { name: "ETW kernel network", state: etw ? "OK" : "Needs admin", ok: etw },
              ]
            : [
                { name: "libproc", state: "OK", ok: true },
                { name: "Network Statistics", state: "OK", ok: true },
                { name: "AppKit", state: "OK", ok: true },
              ],
        apps: now.map((moment) => appRow(moment, t, platform, netOff)),
        events: events(t, platform),
      },
    };
  };

  return {
    frame: async (request) => build(request),
    setSettings: async (settings) => {
      interval = settings.intervalMs;
      etw = settings.etw;
      schedule();
      listener();
    },
    setPaused: async (value) => {
      paused = value;
    },
    installedApps: async () =>
      APPS.filter((app) => available(app, platform) && isIdle(app, platform)).map((app) => ({
        id: identity(app),
        name: nameOn(app, platform),
      })),
    onSampled: async (callback) => {
      listener = callback;
    },
    onFocus: async () => {},
    setWindowTheme: async () => {},
  };
}
