// Cross-tool hand-offs. The tools are one workspace: an image scraped in Images
// should open in Palette; a site's colours should land in the same panel that
// image palettes do; either can be thrown onto a board. This is the shared
// vocabulary for that.

import type { Swatch } from "./extract";
import type { FontRef, NewBoardItem, ScrapeResult, SiteExtraction } from "./api";

export type Tab = "palette" | "images" | "extract" | "board" | "mcp";

export interface ImageHandoff {
  kind: "image";
  /** Already-proxied, same-origin URL so canvas reads stay untainted. */
  src: string;
  name: string;
  /** Original remote URL, kept for provenance on save. */
  sourceUrl?: string;
}

export interface PaletteHandoff {
  kind: "palette";
  name: string;
  primary: Swatch[];
  secondary: Swatch[];
  sourceUrl?: string;
  fonts?: FontRef[];
  /** Optional preview image (screenshot data URL) to save as the thumbnail. */
  thumb?: string | null;
}

/**
 * References on their way to the open moodboard. Carries `NewBoardItem`s rather
 * than pixels: Images sends remote URLs, Extract sends the page it just scanned,
 * Palette sends the image it is holding — the board decides how to ingest each.
 */
export interface BoardHandoff {
  kind: "board";
  items: NewBoardItem[];
}

export type Handoff = ImageHandoff | PaletteHandoff | BoardHandoff;

/**
 * Replaying a recorded scan back into the tool that produced it. Distinct from
 * `Handoff`: a hand-off moves a *result* between tools, a restore rehydrates a
 * tool's own state from history without touching the network.
 */
export interface ImagesRestore {
  kind: "images";
  result: ScrapeResult;
}

export interface SiteRestore {
  kind: "site";
  result: SiteExtraction;
}

export type Restore = ImagesRestore | SiteRestore;

export const formatBytes = (n: number): string => {
  if (!n) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
};

export const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** Compact relative time for history rows: "just now", "12m", "3h", "5d". */
export const relativeTime = (iso: string): string => {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const secs = Math.max(0, (Date.now() - then) / 1000);
  if (secs < 45) return "just now";
  if (secs < 3600) return `${Math.round(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h ago`;
  if (secs < 86400 * 7) return `${Math.round(secs / 86400)}d ago`;
  return new Date(then).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};
