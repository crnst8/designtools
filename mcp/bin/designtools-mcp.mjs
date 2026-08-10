#!/usr/bin/env node
// Launcher for MCP clients.
//
// The server is TypeScript run through tsx, same as the backend — there is no
// build step in this repo. MCP clients spawn a single command, so this resolves
// the local tsx and hands over stdio untouched (stdout is the protocol channel).

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tsx = join(root, "node_modules", ".bin", "tsx");
const entry = join(root, "src", "index.ts");

if (!existsSync(tsx)) {
  console.error(`[designtools-mcp] dependencies missing — run: npm install --prefix ${root}`);
  process.exit(1);
}

const child = spawn(tsx, [entry], { stdio: "inherit", env: process.env });
child.on("exit", (code, signal) => process.exit(signal ? 1 : (code ?? 0)));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
