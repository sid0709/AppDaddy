/** Applications the design knows by name: their colours and quick sets. */

import type { AppKind, Platform } from "./types";

export type KnownApp =
  | "chrome"
  | "safari"
  | "edge"
  | "firefox"
  | "code"
  | "zoom"
  | "docker"
  | "figma"
  | "slack"
  | "spotify"
  | "finder"
  | "teams";

interface Known {
  ids: string[];
  names: string[];
  color: string;
}

const KNOWN: Record<KnownApp, Known> = {
  chrome: { ids: ["com.google.Chrome"], names: ["google chrome"], color: "#3B82F6" },
  safari: { ids: ["com.apple.Safari"], names: ["safari"], color: "#0EA5E9" },
  edge: { ids: ["com.microsoft.edgemac"], names: ["microsoft edge"], color: "#10B981" },
  firefox: { ids: ["org.mozilla.firefox"], names: ["firefox", "mozilla firefox"], color: "#F97316" },
  code: { ids: ["com.microsoft.VSCode"], names: ["visual studio code"], color: "#6366F1" },
  zoom: { ids: ["us.zoom.xos"], names: ["zoom", "zoom.us", "zoom workplace"], color: "#F59E0B" },
  docker: { ids: ["com.docker.docker"], names: ["docker", "docker desktop"], color: "#14B8A6" },
  figma: { ids: ["com.figma.Desktop"], names: ["figma"], color: "#A855F7" },
  slack: { ids: ["com.tinyspeck.slackmacgap"], names: ["slack"], color: "#EC4899" },
  spotify: { ids: ["com.spotify.client"], names: ["spotify"], color: "#22C55E" },
  finder: {
    ids: ["com.apple.finder"],
    names: ["finder", "file explorer", "windows explorer"],
    color: "#64748B",
  },
  teams: {
    ids: ["com.microsoft.teams2", "com.microsoft.teams"],
    names: ["microsoft teams"],
    color: "#8B5CF6",
  },
};

export function isKnownApp(known: KnownApp, id: string, name: string): boolean {
  const entry = KNOWN[known];
  return entry.ids.includes(id) || entry.names.includes(name.toLowerCase());
}

const PALETTE = [
  "#3B82F6",
  "#0EA5E9",
  "#10B981",
  "#F97316",
  "#6366F1",
  "#F59E0B",
  "#14B8A6",
  "#A855F7",
  "#EC4899",
  "#22C55E",
  "#8B5CF6",
  "#06B6D4",
  "#84CC16",
  "#F43F5E",
];

export function appColor(id: string, name: string, kind: AppKind): string {
  if (kind === "orphan") return "#EAB308";
  if (kind === "system") return "#64748B";
  const known = Object.values(KNOWN).find(
    (entry) => entry.ids.includes(id) || entry.names.includes(name.toLowerCase()),
  );
  if (known) return known.color;
  let hash = 0;
  for (let index = 0; index < id.length; index++) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length];
}

/** The letter on an application's avatar. Vendor prefixes tell nothing apart. */
export function initial(name: string, kind: AppKind): string {
  if (kind === "orphan") return "?";
  const short = name.replace(/^(Microsoft|Apple|Visual Studio)\s+/i, "");
  const letter = short.match(/[\p{L}\p{N}]/u)?.[0] ?? "?";
  return letter.toUpperCase();
}

export const DEFAULT_WATCH: Record<Platform, KnownApp[]> = {
  mac: ["chrome", "safari", "edge"],
  win: ["chrome", "edge", "firefox"],
};

export const QUICK_SETS: { label: string; apps: Record<Platform, KnownApp[]> }[] = [
  {
    label: "Browsers",
    apps: { mac: ["chrome", "safari", "edge", "firefox"], win: ["chrome", "edge", "firefox"] },
  },
  {
    label: "Chat and calls",
    apps: { mac: ["slack", "zoom", "teams"], win: ["slack", "zoom", "teams"] },
  },
  { label: "Dev tools", apps: { mac: ["code", "docker"], win: ["code", "docker"] } },
];
