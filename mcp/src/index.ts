// Design Tools MCP server.
//
// Gives an agent the same workspace the UI drives: moodboards, saved palette
// collections, site extraction, image scraping and scan history. It is a client
// of the HTTP API, not of Postgres, so an agent adding a reference and a person
// watching the board see the same thing at the same time.
//
// Run: DESIGN_TOOLS_API=http://localhost:3031 npx tsx src/index.ts   (stdio)

import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { API_BASE, ApiError, client, type BoardItem } from "./client.ts";
import { slimItem, toSwatches } from "./shape.ts";

const server = new McpServer(
  { name: "designtools", version: "1.0.0" },
  {
    instructions:
      "Design Tools: moodboards, colour palettes and font extraction. Boards hold visual " +
      "references (pasted images, remote images, full-page screenshots); collections hold " +
      "saved palettes. Use view_board_item to actually look at a reference — everything else " +
      "returns metadata only, because thumbnails are large. Screenshots take a few seconds; " +
      "add_to_board waits for them by default.",
  }
);

// ------------------------------------------------------------------ output ----

const asJson = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

const asError = (e: unknown) => ({
  isError: true,
  content: [
    {
      type: "text" as const,
      text: e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e),
    },
  ],
});

/**
 * Who is driving. The MCP tab's playground sets a label; a real agent client
 * announces itself during `initialize`.
 */
function clientLabel(): string | null {
  if (process.env.MCP_CLIENT_LABEL) return process.env.MCP_CLIENT_LABEL;
  const info = server.server.getClientVersion();
  return info ? `${info.name}${info.version ? ` ${info.version}` : ""}` : null;
}

/** A one-line gist of a result, for the activity feed. */
function summarise(result: any): string {
  const parts: string[] = [];
  for (const c of result?.content ?? []) {
    if (c.type === "image") parts.push(`image ${c.mimeType}`);
    else if (typeof c.text === "string") parts.push(c.text.replace(/\s+/g, " "));
  }
  return parts.join(" ").slice(0, 280);
}

/**
 * Every tool goes through here. Two jobs: a backend that's down has to read as a
 * tool error rather than a crash, and every call is reported to the activity
 * feed so the MCP tab can show what agents did. The report is fire-and-forget —
 * observation must never delay or break the thing being observed.
 */
function guard<A extends unknown[]>(tool: string, fn: (...args: A) => Promise<any>) {
  return async (...args: A) => {
    const started = Date.now();
    let result: any;
    try {
      result = await fn(...args);
    } catch (e) {
      result = asError(e);
    }
    const ok = !result?.isError;
    client.reportActivity({
      tool,
      client: clientLabel(),
      ok,
      ms: Date.now() - started,
      args: args[0] ?? {},
      summary: ok ? summarise(result) : null,
      error: ok ? null : summarise(result),
    });
    return result;
  };
}

// ------------------------------------------------------------------ boards ----

server.registerTool(
  "list_boards",
  {
    title: "List moodboards",
    description: "Every moodboard with its item count. Start here to find a board id.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  guard("list_boards", async () => {
    const boards = await client.listBoards();
    // `covers` is an array of base64 thumbnails; strip it.
    return asJson(boards.map(({ covers, ...b }) => b));
  })
);

server.registerTool(
  "get_board",
  {
    title: "Get a moodboard",
    description:
      "A board and all of its items: titles, source URLs, dimensions and the colours " +
      "extracted from each reference. Images themselves come from view_board_item.",
    inputSchema: { board_id: z.string().describe("Board id from list_boards") },
    annotations: { readOnlyHint: true },
  },
  guard("get_board", async ({ board_id }) => {
    const board = await client.getBoard(board_id);
    return asJson({ ...board, covers: undefined, items: board.items.map(slimItem) });
  })
);

server.registerTool(
  "create_board",
  {
    title: "Create a moodboard",
    description: "Make an empty board to collect references on.",
    inputSchema: {
      name: z.string().describe("Board name"),
      note: z.string().optional().describe("What this board is for"),
      tags: z.array(z.string()).optional(),
    },
  },
  guard("create_board", async (args) => {
    const board = await client.createBoard(args);
    return asJson({ id: board.id, name: board.name, note: board.note, tags: board.tags });
  })
);

server.registerTool(
  "add_to_board",
  {
    title: "Add references to a moodboard",
    description:
      "Add one or more references. Each entry is a page url (captured as a full-page " +
      "screenshot, colours extracted), an image_url (fetched and stored), or a note. " +
      "Screenshots take a few seconds; this waits for them unless wait is false.",
    inputSchema: {
      board_id: z.string(),
      items: z
        .array(
          z.object({
            url: z.string().optional().describe("Page URL — screenshotted in full"),
            image_url: z.string().optional().describe("Direct image URL — stored as-is"),
            note: z.string().optional().describe("Text-only reference card"),
            title: z.string().optional(),
            tags: z.array(z.string()).optional(),
          })
        )
        .min(1)
        .max(20),
      wait: z
        .boolean()
        .optional()
        .describe("Wait for screenshots to finish before returning (default true)"),
    },
  },
  guard("add_to_board", async ({ board_id, items, wait }) => {
    const { items: created } = await client.addItems(
      board_id,
      items.map((i) => ({ url: i.url, imageUrl: i.image_url, note: i.note, title: i.title, tags: i.tags }))
    );
    const settled = wait === false ? created : await waitForCaptures(board_id, created);
    return asJson({ added: settled.length, items: settled.map(slimItem) });
  })
);

/** Poll the rows the server is still filling in. Gives up rather than hanging. */
async function waitForCaptures(boardId: string, created: BoardItem[]): Promise<BoardItem[]> {
  const deadline = Date.now() + 75_000;
  const out = [...created];
  for (let i = 0; i < out.length; i++) {
    while (out[i].status === "capturing" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1200));
      out[i] = await client.getItem(boardId, out[i].id).catch(() => out[i]);
    }
  }
  return out;
}

server.registerTool(
  "view_board_item",
  {
    title: "Look at a board reference",
    description:
      "Returns the actual image for one board item so it can be examined. Defaults to the " +
      "stored preview (about 520px); set full to true for the original, which for a page " +
      "screenshot can be very tall.",
    inputSchema: {
      board_id: z.string(),
      item_id: z.string(),
      full: z.boolean().optional().describe("Fetch the original instead of the preview"),
    },
    annotations: { readOnlyHint: true },
  },
  guard("view_board_item", async ({ board_id, item_id, full }) => {
    const item = await client.getItem(board_id, item_id);
    if (item.status === "capturing") {
      return asError(new Error("That item is still being captured — try again in a few seconds."));
    }
    if (full && item.blob) {
      const { data, mime } = await client.getBlob(item.blob);
      return { content: [{ type: "image" as const, data: data.toString("base64"), mimeType: mime }] };
    }
    if (!item.thumb) {
      if (item.kind === "note") return asJson({ note: item.note });
      return asError(new Error(item.error ?? "That item has no image."));
    }
    // Stored as a data URL; MCP wants the payload and the type separately.
    const [, mime, b64] = /^data:([^;]+);base64,(.+)$/.exec(item.thumb) ?? [];
    if (!b64) return asError(new Error("Stored preview is unreadable."));
    return { content: [{ type: "image" as const, data: b64, mimeType: mime }] };
  })
);

server.registerTool(
  "update_board_item",
  {
    title: "Retitle or annotate a board item",
    description: "Change an item's title, note or tags.",
    inputSchema: {
      board_id: z.string(),
      item_id: z.string(),
      title: z.string().optional(),
      note: z.string().optional(),
      tags: z.array(z.string()).optional(),
    },
  },
  guard("update_board_item", async ({ board_id, item_id, ...patch }) =>
    asJson(slimItem(await client.updateItem(board_id, item_id, patch)))
  )
);

server.registerTool(
  "remove_board_item",
  {
    title: "Remove an item from a board",
    description: "Delete one reference. The board itself is untouched.",
    inputSchema: { board_id: z.string(), item_id: z.string() },
    annotations: { destructiveHint: true },
  },
  guard("remove_board_item", async ({ board_id, item_id }) => {
    await client.deleteItem(board_id, item_id);
    return asJson({ removed: item_id });
  })
);

server.registerTool(
  "delete_board",
  {
    title: "Delete a moodboard",
    description: "Delete a board and every item on it. Not reversible.",
    inputSchema: { board_id: z.string() },
    annotations: { destructiveHint: true },
  },
  guard("delete_board", async ({ board_id }) => {
    await client.deleteBoard(board_id);
    return asJson({ deleted: board_id });
  })
);

server.registerTool(
  "get_board_palette",
  {
    title: "Palette for a whole moodboard",
    description:
      "Merge every item's colours into one ranked palette for the board — the colour story " +
      "of the references taken together.",
    inputSchema: { board_id: z.string() },
    annotations: { readOnlyHint: true },
  },
  guard("get_board_palette", async ({ board_id }) => asJson(await client.boardPalette(board_id)))
);

// ------------------------------------------------------------- collections ----

server.registerTool(
  "list_collections",
  {
    title: "List saved palettes",
    description: "Saved colour palettes, optionally filtered by tag or name.",
    inputSchema: {
      tag: z.string().optional(),
      q: z.string().optional().describe("Substring match on the name"),
    },
    annotations: { readOnlyHint: true },
  },
  guard("list_collections", async (args) => {
    const cols = await client.listCollections(args);
    return asJson(
      cols.map(({ thumb, primary_colors, secondary_colors, ...c }) => ({
        ...c,
        colors: primary_colors.map((s) => s.hex),
        secondary: secondary_colors.map((s) => s.hex),
      }))
    );
  })
);

server.registerTool(
  "get_collection",
  {
    title: "Get a saved palette",
    description: "Full swatch data (hex, rgb, share, name) and any captured fonts.",
    inputSchema: { collection_id: z.string() },
    annotations: { readOnlyHint: true },
  },
  guard("get_collection", async ({ collection_id }) => {
    const { thumb, ...c } = await client.getCollection(collection_id);
    return asJson(c);
  })
);

server.registerTool(
  "save_collection",
  {
    title: "Save a palette",
    description:
      "Store a palette so it shows up in the app's Collections drawer. Colours are hex " +
      "strings; the first list is the primary palette.",
    inputSchema: {
      name: z.string(),
      primary: z.array(z.string()).min(1).describe("Hex colours, e.g. #ff5470"),
      secondary: z.array(z.string()).optional(),
      tags: z.array(z.string()).optional(),
      source_url: z.string().optional(),
    },
  },
  guard("save_collection", async ({ name, primary, secondary, tags, source_url }) => {
    const p = toSwatches(primary);
    const s = toSwatches(secondary ?? []);
    const invalid = [...p.invalid, ...s.invalid];
    if (invalid.length) {
      return asError(new Error(`Not 6-digit hex colours: ${invalid.join(", ")}`));
    }
    const saved = await client.saveCollection({
      name,
      tags: tags ?? [],
      sourceUrl: source_url ?? null,
      primary: p.swatches,
      secondary: s.swatches,
    });
    return asJson({ id: saved.id, name: saved.name });
  })
);

server.registerTool(
  "delete_collection",
  {
    title: "Delete a saved palette",
    description: "Remove a palette from the collections drawer.",
    inputSchema: { collection_id: z.string() },
    annotations: { destructiveHint: true },
  },
  guard("delete_collection", async ({ collection_id }) => {
    await client.deleteCollection(collection_id);
    return asJson({ deleted: collection_id });
  })
);

// -------------------------------------------------------------- extraction ----

server.registerTool(
  "extract_site",
  {
    title: "Extract a site's colours and fonts",
    description:
      "Load a page in headless Chrome and report its palette weighted by rendered area, its " +
      ":root design tokens, the font files it actually loads and the stacks it uses. Takes " +
      "a few seconds. Results are auto-saved to scan history.",
    inputSchema: {
      url: z.string(),
      engine: z
        .enum(["browser", "static"])
        .optional()
        .describe("static skips Chrome: faster, no computed styles or font capture"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  guard("extract_site", async ({ url, engine }) => {
    const r = await client.extractSite({ url, engine, screenshot: false });
    return asJson({
      url: r.finalUrl,
      title: r.title,
      engine: r.engine,
      primary: r.primary,
      secondary: r.secondary,
      tokens: r.tokens,
      families: r.families,
      fonts: (r.fonts ?? []).map((f: any) => ({
        family: f.family,
        weight: f.weight,
        style: f.style,
        format: f.format,
        url: f.url,
        bytes: f.bytes,
      })),
      warnings: r.warnings,
    });
  })
);

server.registerTool(
  "scrape_images",
  {
    title: "List every image on a page",
    description:
      "Find images from <img>, srcset, lazy-load attributes, gallery links, Open Graph tags " +
      "and CSS backgrounds, each with its real dimensions and byte size. Pair with " +
      "add_to_board to pull the good ones onto a board.",
    inputSchema: {
      url: z.string(),
      min_dimension: z.number().optional().describe("Ignore images smaller than this (default 200)"),
      same_domain: z.boolean().optional(),
      include_css: z.boolean().optional().describe("Also mine linked stylesheets (default true)"),
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  guard("scrape_images", async ({ url, min_dimension, same_domain, include_css }) => {
    const r = await client.scrapeImages({
      url,
      minDimension: min_dimension,
      sameDomain: same_domain,
      includeCss: include_css,
    });
    return asJson({
      page: r.pageUrl,
      title: r.title,
      found: r.found,
      images: (r.images ?? []).map((i: any) => ({
        url: i.url,
        width: i.width,
        height: i.height,
        bytes: i.bytes,
        source: i.source,
      })),
    });
  })
);

server.registerTool(
  "list_scans",
  {
    title: "Recent scans",
    description: "History of image scrapes and site extractions, newest first.",
    inputSchema: { kind: z.enum(["images", "site"]).optional() },
    annotations: { readOnlyHint: true },
  },
  guard("list_scans", async ({ kind }) => asJson(await client.listScans(kind)))
);

// --------------------------------------------------------------- resources ----

server.registerResource(
  "board",
  new ResourceTemplate("board://{board_id}", {
    list: async () => {
      const boards = await client.listBoards();
      return {
        resources: boards.map((b) => ({
          uri: `board://${b.id}`,
          name: b.name,
          description: `${b.item_count} reference${b.item_count === 1 ? "" : "s"}`,
          mimeType: "application/json",
        })),
      };
    },
  }),
  { title: "Moodboard", description: "A moodboard and its references", mimeType: "application/json" },
  async (uri, { board_id }) => {
    const board = await client.getBoard(String(board_id));
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify({ ...board, covers: undefined, items: board.items.map(slimItem) }, null, 2),
        },
      ],
    };
  }
);

server.registerResource(
  "collection",
  new ResourceTemplate("collection://{collection_id}", {
    list: async () => {
      const cols = await client.listCollections();
      return {
        resources: cols.map((c) => ({
          uri: `collection://${c.id}`,
          name: c.name,
          description: c.primary_colors.map((s) => s.hex).join(" "),
          mimeType: "application/json",
        })),
      };
    },
  }),
  { title: "Palette", description: "A saved colour palette", mimeType: "application/json" },
  async (uri, { collection_id }) => {
    const { thumb, ...c } = await client.getCollection(String(collection_id));
    return {
      contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(c, null, 2) }],
    };
  }
);

// ------------------------------------------------------------------- start ----

// stdout is the transport — anything logged there corrupts the protocol.
await client.health().catch(() => {
  console.error(`[designtools-mcp] warning: no API at ${API_BASE}. Tools will error until it starts.`);
});

await server.connect(new StdioServerTransport());
console.error(`[designtools-mcp] ready, talking to ${API_BASE}`);
