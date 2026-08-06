// Typed client for the Design Tools backend. Uses the Vite dev proxy (/api -> :3031).
import type { Swatch } from "./extract";

// ------------------------------------------------------------- collections ----

export interface FontRef {
  family: string;
  url: string | null;
  format: string | null;
  weight: string;
  style: string;
  bytes: number;
}

export interface Collection {
  id: string;
  name: string;
  tags: string[];
  source_name: string | null;
  source_url: string | null;
  thumb: string | null;
  primary_colors: Swatch[];
  secondary_colors: Swatch[];
  fonts: FontRef[];
  created_at: string;
}

export interface TagCount {
  tag: string;
  count: number;
}

export interface SaveInput {
  name: string;
  tags: string[];
  sourceName?: string | null;
  sourceUrl?: string | null;
  thumb?: string | null;
  primary: Swatch[];
  secondary: Swatch[];
  fonts?: FontRef[];
}

// ------------------------------------------------------------------ images ----

export interface ScrapedImage {
  url: string;
  source: string;
  filename: string;
  width: number;
  height: number;
  bytes: number;
  contentType: string;
  format: string | null;
  ok: boolean;
  error: string | null;
}

export interface ScrapeResult {
  pageUrl: string;
  title: string | null;
  found: number;
  truncated: boolean;
  images: ScrapedImage[];
}

export interface ScrapeOptions {
  url: string;
  sameDomain?: boolean;
  minBytes?: number;
  minDimension?: number;
  includeCss?: boolean;
}

// ----------------------------------------------------------------- extract ----

export type Engine = "browser" | "static";

export interface SiteSwatch extends Swatch {
  properties: string[];
  role: "background" | "text" | "accent" | "border" | "other";
}

export interface FontAsset {
  family: string;
  weight: string;
  style: string;
  format: string | null;
  url: string;
  filename: string;
  bytes: number;
  source: "network" | "@font-face" | "preload";
  unicodeRange: string | null;
  display: string | null;
}

export interface FamilyUse {
  stack: string;
  primary: string | null;
  usage: number;
  sample: string;
  maxSize: number;
  role: "display" | "body" | "mono" | "other";
}

export interface SiteExtraction {
  engine: Engine;
  url: string;
  finalUrl: string;
  title: string | null;
  screenshot: string | null;
  primary: SiteSwatch[];
  secondary: SiteSwatch[];
  all: SiteSwatch[];
  tokens: { name: string; value: string; hex: string }[];
  fonts: FontAsset[];
  families: FamilyUse[];
  stylesheets: string[];
  warnings: string[];
  tookMs: number;
}

// ------------------------------------------------------------- scan history ----

export type ScanKind = "images" | "site";

/** What the history list renders from — deliberately without the full payload. */
export interface ScanSummary {
  id: string;
  kind: ScanKind;
  url: string;
  title: string | null;
  thumb: string | null;
  summary: {
    /** images: how many were kept. site: how many colours were found. */
    count?: number;
    bytes?: number;
    fonts?: number;
    engine?: Engine;
    /** A few hexes so the row can show a colour strip without loading the payload. */
    colors?: string[];
  };
  created_at: string;
}

export interface ImagesScan extends ScanSummary {
  kind: "images";
  payload: ScrapeResult;
}

export interface SiteScan extends ScanSummary {
  kind: "site";
  payload: SiteExtraction;
}

export type Scan = ImagesScan | SiteScan;

export interface NewScan {
  kind: ScanKind;
  url: string;
  title?: string | null;
  thumb?: string | null;
  summary: ScanSummary["summary"];
  payload: unknown;
}

// -------------------------------------------------------------------- core ----

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return res.json() as Promise<T>;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((r) => json<T>(r));
}

/** Route a remote asset through the backend so canvas reads stay untainted. */
export function proxied(url: string, download = false): string {
  return `/api/proxy?url=${encodeURIComponent(url)}${download ? "&download" : ""}`;
}

export const api = {
  async health(): Promise<boolean> {
    try {
      const r = await fetch("/api/health");
      return r.ok;
    } catch {
      return false;
    }
  },

  // collections
  list(params: { tag?: string; q?: string } = {}): Promise<Collection[]> {
    const qs = new URLSearchParams();
    if (params.tag) qs.set("tag", params.tag);
    if (params.q) qs.set("q", params.q);
    const suffix = qs.toString() ? `?${qs}` : "";
    return fetch(`/api/collections${suffix}`).then((r) => json<Collection[]>(r));
  },

  tags(): Promise<TagCount[]> {
    return fetch("/api/tags").then((r) => json<TagCount[]>(r));
  },

  save(input: SaveInput): Promise<Collection> {
    return post<Collection>("/api/collections", input);
  },

  update(id: string, patch: { name?: string; tags?: string[] }): Promise<Collection> {
    return fetch(`/api/collections/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<Collection>(r));
  },

  remove(id: string): Promise<void> {
    return fetch(`/api/collections/${id}`, { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Delete failed");
    });
  },

  // images
  scrapeImages(opts: ScrapeOptions): Promise<ScrapeResult> {
    return post<ScrapeResult>("/api/scrape/images", opts);
  },

  // site extraction
  capabilities(): Promise<{ browser: boolean; reason: string | null }> {
    return fetch("/api/extract/capabilities").then((r) => json(r));
  },

  extractSite(opts: {
    url: string;
    engine?: Engine;
    screenshot?: boolean;
    width?: number;
  }): Promise<SiteExtraction> {
    return post<SiteExtraction>("/api/extract/site", opts);
  },

  // scan history
  scans(kind?: ScanKind): Promise<ScanSummary[]> {
    return fetch(`/api/scans${kind ? `?kind=${kind}` : ""}`).then((r) => json<ScanSummary[]>(r));
  },

  scan(id: string): Promise<Scan> {
    return fetch(`/api/scans/${id}`).then((r) => json<Scan>(r));
  },

  recordScan(scan: NewScan): Promise<ScanSummary> {
    return post<ScanSummary>("/api/scans", scan);
  },

  removeScan(id: string): Promise<void> {
    return fetch(`/api/scans/${id}`, { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Delete failed");
    });
  },

  clearScans(): Promise<void> {
    return fetch("/api/scans", { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Clear failed");
    });
  },

  /** Download a set of remote assets as one zip. Returns once the file is handed off. */
  async bundle(urls: string[], name: string): Promise<void> {
    const res = await fetch("/api/bundle", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ urls, name }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? "Bundle failed");
    }
    const blob = await res.blob();
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = `${name}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  },
};
