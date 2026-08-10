// Thin typed client for the Design Tools backend.
//
// The MCP server deliberately owns no state and talks to no database: it is a
// second front end onto the same API the web app uses, so anything an agent does
// shows up in the running UI immediately (and vice versa).

export const API_BASE = (process.env.DESIGN_TOOLS_API ?? "http://localhost:3031").replace(/\/$/, "");

/** Site scans and screenshots are slow by nature; don't cut them off. */
const DEFAULT_TIMEOUT = 120_000;

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; timeout?: number } = {}
): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), init.timeout ?? DEFAULT_TIMEOUT);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      headers: init.body === undefined ? undefined : { "content-type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: ctl.signal,
    });
  } catch (e) {
    throw new ApiError(
      `Can't reach the Design Tools API at ${API_BASE}. Is it running? (./dev start) — ${
        e instanceof Error ? e.message : e
      }`,
      0
    );
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(body.error ?? `Request failed (${res.status})`, res.status);
  }
  return (await res.json()) as T;
}

// ------------------------------------------------------------------- types ----

export interface Swatch {
  hex: string;
  rgb: [number, number, number];
  population: number;
  ratio: number;
  name: string;
}

export interface BoardSummary {
  id: string;
  name: string;
  note: string | null;
  tags: string[];
  item_count: number;
  covers: string[];
  created_at: string;
  updated_at: string;
}

export interface BoardItem {
  id: string;
  board_id: string;
  kind: "image" | "shot" | "note";
  status: "ready" | "capturing" | "failed";
  title: string | null;
  note: string | null;
  tags: string[];
  source_url: string | null;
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

export interface Board extends BoardSummary {
  items: BoardItem[];
}

export interface NewBoardItem {
  url?: string;
  imageUrl?: string;
  dataUrl?: string;
  note?: string;
  title?: string | null;
  tags?: string[];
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
  fonts: { family: string; url: string | null; format: string | null; weight: string; style: string; bytes: number }[];
  created_at: string;
}

export interface ScanSummary {
  id: string;
  kind: "images" | "site";
  url: string;
  title: string | null;
  summary: Record<string, unknown>;
  created_at: string;
}

// ------------------------------------------------------------------- calls ----

export const client = {
  health: () => request<{ ok: boolean }>("/api/health", { timeout: 5000 }),

  // boards
  listBoards: () => request<BoardSummary[]>("/api/boards"),
  getBoard: (id: string) => request<Board>(`/api/boards/${id}`),
  createBoard: (body: { name: string; note?: string; tags?: string[] }) =>
    request<Board>("/api/boards", { method: "POST", body }),
  updateBoard: (id: string, body: { name?: string; note?: string; tags?: string[] }) =>
    request<BoardSummary>(`/api/boards/${id}`, { method: "PATCH", body }),
  deleteBoard: (id: string) => request<void>(`/api/boards/${id}`, { method: "DELETE" }),

  addItems: (id: string, items: NewBoardItem[]) =>
    request<{ items: BoardItem[] }>(`/api/boards/${id}/items`, { method: "POST", body: { items } }),
  getItem: (boardId: string, itemId: string) =>
    request<BoardItem>(`/api/boards/${boardId}/items/${itemId}`),
  updateItem: (boardId: string, itemId: string, body: { title?: string; note?: string; tags?: string[] }) =>
    request<BoardItem>(`/api/boards/${boardId}/items/${itemId}`, { method: "PATCH", body }),
  deleteItem: (boardId: string, itemId: string) =>
    request<void>(`/api/boards/${boardId}/items/${itemId}`, { method: "DELETE" }),
  boardPalette: (id: string) =>
    request<{ primary: Swatch[]; secondary: Swatch[]; items: number }>(`/api/boards/${id}/palette`),

  // collections
  listCollections: (params: { tag?: string; q?: string } = {}) => {
    const qs = new URLSearchParams();
    if (params.tag) qs.set("tag", params.tag);
    if (params.q) qs.set("q", params.q);
    return request<Collection[]>(`/api/collections${qs.toString() ? `?${qs}` : ""}`);
  },
  getCollection: (id: string) => request<Collection>(`/api/collections/${id}`),
  saveCollection: (body: Record<string, unknown>) =>
    request<Collection>("/api/collections", { method: "POST", body }),
  deleteCollection: (id: string) => request<void>(`/api/collections/${id}`, { method: "DELETE" }),
  tags: () => request<{ tag: string; count: number }[]>("/api/tags"),

  // the URL-driven tools
  extractSite: (body: { url: string; engine?: "browser" | "static"; screenshot?: boolean }) =>
    request<Record<string, any>>("/api/extract/site", { method: "POST", body }),
  scrapeImages: (body: { url: string; minDimension?: number; sameDomain?: boolean; includeCss?: boolean }) =>
    request<Record<string, any>>("/api/scrape/images", { method: "POST", body }),

  // history
  listScans: (kind?: "images" | "site") =>
    request<ScanSummary[]>(`/api/scans${kind ? `?kind=${kind}` : ""}`),
  getScan: (id: string) => request<Record<string, any>>(`/api/scans/${id}`),

  /**
   * Report a tool call to the activity feed the MCP tab renders. Deliberately
   * fire-and-forget and deliberately never awaited by a tool: observation must
   * not slow down, or break, the thing being observed.
   */
  reportActivity(entry: {
    tool: string;
    client: string | null;
    ok: boolean;
    ms: number;
    args: unknown;
    summary?: string | null;
    error?: string | null;
  }): void {
    fetch(`${API_BASE}/api/mcp/activity`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(entry),
      signal: AbortSignal.timeout(4000),
    }).catch(() => {});
  },

  /** Raw bytes of a stored original, for handing an agent an actual picture. */
  async getBlob(key: string): Promise<{ data: Buffer; mime: string }> {
    const res = await fetch(`${API_BASE}/api/blobs/${key}`);
    if (!res.ok) throw new ApiError(`Blob ${key} not found`, res.status);
    return {
      data: Buffer.from(await res.arrayBuffer()),
      mime: res.headers.get("content-type") ?? "application/octet-stream",
    };
  },
};
