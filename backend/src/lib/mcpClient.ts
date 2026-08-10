// A live MCP client pointed at our own MCP server.
//
// The MCP tab needs the real tool catalogue and a real way to invoke a tool, and
// the honest way to get both is to be an MCP client: spawn `mcp/bin/...`, speak
// the protocol, and show exactly what an agent would see. No second copy of the
// tool definitions, no drift.
//
// The loop is not as circular as it looks: this backend spawns the MCP server,
// which calls this backend's HTTP API. Those are different surfaces, and the MCP
// server never calls the playground.

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
/** backend/src/lib -> repo root -> mcp/bin/designtools-mcp.mjs */
export const MCP_ENTRY = resolve(process.env.MCP_ENTRY ?? join(here, "../../../mcp/bin/designtools-mcp.mjs"));

/** What an MCP client would be configured with — shown in the UI to copy. */
export function installCommand(): string {
  return `claude mcp add designtools -- node ${MCP_ENTRY}`;
}

export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

export interface McpSnapshot {
  connected: boolean;
  server: { name: string; version: string } | null;
  tools: McpTool[];
  resourceTemplates: { uriTemplate: string; name?: string; description?: string }[];
  entry: string;
  command: string;
  error: string | null;
}

let client: Client | null = null;
let connecting: Promise<Client> | null = null;
let lastError: string | null = null;

async function connect(): Promise<Client> {
  if (client) return client;
  if (connecting) return connecting;

  connecting = (async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [MCP_ENTRY],
      // The child talks to us over HTTP; point it back at this process.
      env: {
        ...(process.env as Record<string, string>),
        DESIGN_TOOLS_API: `http://127.0.0.1:${process.env.PORT ?? 3031}`,
        // Tags the playground's own calls in the activity feed.
        MCP_CLIENT_LABEL: "playground",
      },
      stderr: "ignore",
    });
    const c = new Client({ name: "designtools-playground", version: "1.0.0" });
    await c.connect(transport);
    // A child that dies (crash, dependency missing) must not leave a stale handle.
    c.onclose = () => {
      if (client === c) client = null;
    };
    client = c;
    lastError = null;
    return c;
  })();

  try {
    return await connecting;
  } catch (e) {
    lastError = e instanceof Error ? e.message : String(e);
    client = null;
    throw e;
  } finally {
    connecting = null;
  }
}

export async function snapshot(): Promise<McpSnapshot> {
  const base = {
    entry: MCP_ENTRY,
    command: installCommand(),
    tools: [] as McpTool[],
    resourceTemplates: [] as McpSnapshot["resourceTemplates"],
  };
  try {
    const c = await connect();
    const [tools, templates] = await Promise.all([
      c.listTools(),
      c.listResourceTemplates().catch(() => ({ resourceTemplates: [] })),
    ]);
    const info = c.getServerVersion();
    return {
      ...base,
      connected: true,
      server: info ? { name: String(info.name), version: String(info.version) } : null,
      tools: tools.tools as unknown as McpTool[],
      resourceTemplates: templates.resourceTemplates as McpSnapshot["resourceTemplates"],
      error: null,
    };
  } catch (e) {
    return {
      ...base,
      connected: false,
      server: null,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function callTool(name: string, args: Record<string, unknown>) {
  const c = await connect();
  return c.callTool({ name, arguments: args });
}

export function clientError(): string | null {
  return lastError;
}

export async function closeMcpClient(): Promise<void> {
  await client?.close().catch(() => {});
  client = null;
}
