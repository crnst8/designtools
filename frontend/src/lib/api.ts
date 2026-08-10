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

// -------------------------------------------------------------- moodboards ----

export type BoardItemKind = "image" | "shot" | "note";
/** `capturing` is a screenshot still being taken; the card renders as a spinner. */
export type BoardItemStatus = "ready" | "capturing" | "failed";

export interface BoardItem {
  id: string;
  board_id: string;
  kind: BoardItemKind;
  status: BoardItemStatus;
  title: string | null;
  note: string | null;
  tags: string[];
  source_url: string | null;
  /** Blob key for the original. Null for notes and for items still capturing. */
  blob: string | null;
  mime: string | null;
  bytes: number;
  width: number;
  height: number;
  thumb: string | null;
  colors: Swatch[];
  error: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  note: string | null;
  tags: string[];
  item_count: number;
  /** Up to four item thumbnails, for the board switcher. */
  covers: string[];
  created_at: string;
  updated_at: string;
}

export interface Board extends BoardSummary {
  items: BoardItem[];
}

/**
 * One item to add. Exactly one source wins, checked in this order: pasted bytes,
 * a remote image, a page to screenshot, then a plain note.
 */
export interface NewBoardItem {
  dataUrl?: string;
  imageUrl?: string;
  url?: string;
  note?: string;
  title?: string | null;
  tags?: string[];
  sourceUrl?: string | null;
  /** Client-computed preview + palette, so the server never has to decode. */
  thumb?: string | null;
  colors?: Swatch[];
  width?: number;
  height?: number;
}

/** Same-origin URL for a stored original. */
export function blobUrl(key: string, download = false): string {
  return `/api/blobs/${key}${download ? "?download" : ""}`;
}

/** What a card should show: the thumbnail if we have one, else the original. */
export function itemSrc(item: BoardItem): string | null {
  if (item.thumb) return item.thumb;
  return item.blob ? blobUrl(item.blob) : null;
}

// --------------------------------------------------------------------- mcp ----

/** JSON Schema as the MCP server emits it — only the parts the form renders. */
export interface JsonSchema {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  minimum?: number;
  maximum?: number;
}

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: JsonSchema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

export interface McpStatus {
  connected: boolean;
  server: { name: string; version: string } | null;
  tools: McpTool[];
  resourceTemplates: { uriTemplate: string; name?: string; description?: string }[];
  entry: string;
  /** The line to paste into an MCP client's config. */
  command: string;
  error: string | null;
}

export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: string; [k: string]: unknown };

export interface McpCallResult {
  ok: boolean;
  tookMs: number;
  result: { content?: McpContent[]; isError?: boolean };
}

export interface McpActivity {
  id: string;
  tool: string;
  /** Which client made the call — an agent's name, or "playground". */
  client: string | null;
  ok: boolean;
  ms: number;
  args: Record<string, unknown>;
  summary: string | null;
  error: string | null;
  created_at: string;
}

export interface PruneResult {
  scanned: number;
  referenced: number;
  removed: number;
  freed: number;
  skippedRecent: number;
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

/** Hand a downloaded blob to the browser as a file. */
async function saveBlob(blob: Blob, filename: string): Promise<void> {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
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

  // moodboards
  boards(): Promise<BoardSummary[]> {
    return fetch("/api/boards").then((r) => json<BoardSummary[]>(r));
  },

  board(id: string): Promise<Board> {
    return fetch(`/api/boards/${id}`).then((r) => json<Board>(r));
  },

  createBoard(input: { name: string; note?: string; tags?: string[] }): Promise<Board> {
    return post<Board>("/api/boards", input);
  },

  updateBoard(id: string, patch: { name?: string; note?: string; tags?: string[] }): Promise<BoardSummary> {
    return fetch(`/api/boards/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<BoardSummary>(r));
  },

  removeBoard(id: string): Promise<void> {
    return fetch(`/api/boards/${id}`, { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Delete failed");
    });
  },

  /** Add a batch in one round trip. Screenshots come back as `capturing` rows. */
  addBoardItems(id: string, items: NewBoardItem[]): Promise<{ items: BoardItem[] }> {
    return post<{ items: BoardItem[] }>(`/api/boards/${id}/items`, { items });
  },

  updateBoardItem(
    boardId: string,
    itemId: string,
    patch: { title?: string | null; note?: string | null; tags?: string[] }
  ): Promise<BoardItem> {
    return fetch(`/api/boards/${boardId}/items/${itemId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).then((r) => json<BoardItem>(r));
  },

  removeBoardItem(boardId: string, itemId: string): Promise<void> {
    return fetch(`/api/boards/${boardId}/items/${itemId}`, { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Delete failed");
    });
  },

  reorderBoard(id: string, ids: string[]): Promise<void> {
    return fetch(`/api/boards/${id}/order`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Reorder failed");
    });
  },

  boardPalette(id: string): Promise<{ primary: SiteSwatch[]; secondary: SiteSwatch[]; items: number }> {
    return fetch(`/api/boards/${id}/palette`).then((r) => json(r));
  },

  boardCapabilities(): Promise<{ capture: boolean; reason: string | null }> {
    return fetch("/api/boards-capabilities").then((r) => json(r));
  },

  async bundleBoard(id: string, name: string): Promise<void> {
    const res = await fetch(`/api/boards/${id}/bundle`, { method: "POST" });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as { error?: string }).error ?? "Download failed");
    }
    await saveBlob(await res.blob(), `${name}.zip`);
  },

  // mcp
  mcpStatus(): Promise<McpStatus> {
    return fetch("/api/mcp/status").then((r) => json<McpStatus>(r));
  },

  /** Runs the tool for real, through the protocol, exactly as an agent would. */
  mcpCall(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    return post<McpCallResult>("/api/mcp/call", { name, arguments: args });
  },

  mcpActivity(limit = 60): Promise<McpActivity[]> {
    return fetch(`/api/mcp/activity?limit=${limit}`).then((r) => json<McpActivity[]>(r));
  },

  clearMcpActivity(): Promise<void> {
    return fetch("/api/mcp/activity", { method: "DELETE" }).then((r) => {
      if (!r.ok && r.status !== 204) throw new Error("Clear failed");
    });
  },

  pruneBlobs(dry = false): Promise<PruneResult> {
    return fetch(`/api/blobs/prune${dry ? "?dry" : ""}`, { method: "POST" }).then((r) =>
      json<PruneResult>(r)
    );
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
    await saveBlob(await res.blob(), `${name}.zip`);
  },
};
