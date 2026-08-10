# Design Tools MCP server

Gives an agent the same workspace the web app drives: **moodboards**, saved
**palette collections**, **site extraction**, **image scraping** and scan
history.

It is a client of the HTTP API on `:3031`, not of Postgres. Anything an agent
does shows up in the running UI immediately, and anything you do in the UI is
visible to the agent — there is one source of truth.

## Install

```bash
./dev start                       # backend must be running
claude mcp add designtools -- node /absolute/path/to/design/mcp/bin/designtools-mcp.mjs
```

Any MCP client works; the launcher speaks stdio and takes no arguments.

```jsonc
// generic MCP client config
{
  "mcpServers": {
    "designtools": {
      "command": "node",
      "args": ["/absolute/path/to/design/mcp/bin/designtools-mcp.mjs"],
      "env": { "DESIGN_TOOLS_API": "http://localhost:3031" }
    }
  }
}
```

`DESIGN_TOOLS_API` defaults to `http://localhost:3031`.

## Tools

**Moodboards**

| Tool | What it does |
| --- | --- |
| `list_boards` | Every board with its item count |
| `get_board` | A board's items: titles, sources, dimensions, per-item colours |
| `create_board` | New empty board |
| `add_to_board` | Add page URLs (screenshotted), image URLs, or notes — waits for captures |
| `view_board_item` | **Returns the actual image**, so a reference can be looked at |
| `update_board_item` | Retitle / annotate / tag an item |
| `remove_board_item`, `delete_board` | Removal |
| `get_board_palette` | One merged palette across every reference on the board |

**Palettes**

`list_collections`, `get_collection`, `save_collection`, `delete_collection`.

**Extraction**

`extract_site` (colours weighted by rendered area, `:root` tokens, font files
and stacks), `scrape_images` (every image on a page with real dimensions),
`list_scans`.

## Resources

`board://{board_id}` and `collection://{collection_id}`, both listable.

## The MCP tab

The app's fifth tab is the control surface for this server: status, the install
command, the full tool catalogue with schemas, a form to run any tool for real,
and a feed of every call from every client.

The catalogue and the runner are not a reimplementation — the backend keeps a
live MCP *client* attached to a spawned copy of this server, so what you see is
what an agent sees. The activity feed works the other way round: agents run
their own copy of this server, so `guard()` reports every call to
`POST /api/mcp/activity`, fire-and-forget.

## Notes

- **Images never travel as text.** Every tool strips base64 previews; a whole
  board would otherwise be hundreds of thousands of tokens. `view_board_item`
  is the only way to see a picture, and it returns the ~520px preview unless
  you pass `full: true`.
- **Screenshots take seconds.** `add_to_board` polls until the capture lands
  (up to 75s) so an agent gets a finished item back. Pass `wait: false` to
  return immediately with `status: "capturing"`.
- **`save_collection` takes hex strings** and rejects anything that isn't a
  6-digit hex, naming the offender.

## Development

```bash
npm test        # node:test — payload shaping
npm run typecheck
npm start       # run the server directly on stdio
```
