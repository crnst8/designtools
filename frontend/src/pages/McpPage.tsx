// The MCP control surface.
//
// What an agent sees, and what agents have done. The tool catalogue and the Run
// button are not a reimplementation — the backend keeps a real MCP client
// attached to a real spawned server, so this drives the same protocol an agent
// does and cannot drift from it.

import { useCallback, useEffect, useMemo, useState } from "react";
import SchemaForm, { buildArguments, type FormValues } from "../components/SchemaForm";
import { copyText, type Toast } from "../hooks";
import {
  api,
  type McpActivity,
  type McpCallResult,
  type McpStatus,
  type McpTool,
} from "../lib/api";
import { formatBytes, relativeTime } from "../lib/handoff";

interface Props {
  active: boolean;
  push: (msg: string, tone?: Toast["tone"], swatch?: string) => void;
}

/** Agents work in the background; the feed refreshes while you're looking at it. */
const ACTIVITY_POLL_MS = 3000;

export default function McpPage({ active, push }: Props) {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [values, setValues] = useState<FormValues>({});
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<McpCallResult | null>(null);
  const [callError, setCallError] = useState<string | null>(null);
  const [activity, setActivity] = useState<McpActivity[]>([]);
  const [pruning, setPruning] = useState(false);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.mcpStatus());
    } catch {
      setStatus(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshActivity = useCallback(async () => {
    try {
      setActivity(await api.mcpActivity(60));
    } catch {
      /* the status strip already reports a dead backend */
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    refreshActivity();
  }, [refreshStatus, refreshActivity]);

  // Only while the tab is visible: this is an observation view, and polling a
  // hidden tab every three seconds buys nothing.
  useEffect(() => {
    if (!active) return;
    const t = setInterval(refreshActivity, ACTIVITY_POLL_MS);
    return () => clearInterval(t);
  }, [active, refreshActivity]);

  const tool: McpTool | null = useMemo(
    () => status?.tools.find((t) => t.name === selected) ?? null,
    [status, selected]
  );

  // Land on the first tool so the panel is never an empty frame.
  useEffect(() => {
    if (!selected && status?.tools.length) setSelected(status.tools[0].name);
  }, [status, selected]);

  const pick = useCallback((name: string) => {
    setSelected(name);
    setValues({});
    setResult(null);
    setCallError(null);
  }, []);

  const run = useCallback(async () => {
    if (!tool) return;
    const { args, errors } = buildArguments(tool.inputSchema, values);
    if (errors.length) {
      setCallError(errors.join(" · "));
      return;
    }
    setRunning(true);
    setCallError(null);
    setResult(null);
    try {
      const r = await api.mcpCall(tool.name, args);
      setResult(r);
      push(r.ok ? `${tool.name} ok · ${r.tookMs}ms` : `${tool.name} returned an error`, r.ok ? "ok" : "err");
    } catch (e) {
      setCallError(e instanceof Error ? e.message : "Call failed");
    } finally {
      setRunning(false);
      refreshActivity();
    }
  }, [tool, values, push, refreshActivity]);

  const prune = useCallback(
    async (dry: boolean) => {
      setPruning(true);
      try {
        const r = await api.pruneBlobs(dry);
        push(
          r.removed
            ? `${dry ? "Would free" : "Freed"} ${formatBytes(r.freed)} from ${r.removed} blob${
                r.removed === 1 ? "" : "s"
              }`
            : `Nothing to prune (${r.scanned} blobs, ${r.skippedRecent} too recent)`,
          "ok"
        );
      } catch (e) {
        push(e instanceof Error ? e.message : "Prune failed", "err");
      } finally {
        setPruning(false);
      }
    },
    [push]
  );

  const copyCommand = useCallback(async () => {
    if (!status) return;
    push((await copyText(status.command)) ? "Install command copied" : "Copy failed", "ok");
  }, [status, push]);

  const clearFeed = useCallback(async () => {
    try {
      await api.clearMcpActivity();
      setActivity([]);
    } catch {
      push("Could not clear the feed", "err");
    }
  }, [push]);

  return (
    <main className={`page ${active ? "" : "page--hidden"}`}>
      <div className="mcp__bar">
        <span className={`mcp__dot ${status?.connected ? "is-up" : "is-down"}`} aria-hidden />
        <strong>{status?.server ? `${status.server.name} ${status.server.version}` : "MCP server"}</strong>
        <span className="muted">
          {status?.connected
            ? `${status.tools.length} tools · ${status.resourceTemplates.length} resources`
            : loading
              ? "checking…"
              : "not reachable"}
        </span>
        <code className="mcp__cmd" title={status?.command}>
          {status?.command ?? "—"}
        </code>
        <button className="icon-btn icon-btn--sm" onClick={copyCommand} title="Copy install command">
          ⧉
        </button>
        <div className="mcp__baractions">
          <button className="btn btn--ghost" onClick={() => prune(true)} disabled={pruning}>
            Prune blobs (dry)
          </button>
          <button className="btn btn--ghost" onClick={() => prune(false)} disabled={pruning}>
            Prune
          </button>
          <button className="btn btn--ghost" onClick={refreshStatus}>
            Reconnect
          </button>
        </div>
      </div>

      {status && !status.connected && status.error && (
        <div className="banner banner--err">
          Couldn’t start the MCP server: {status.error}
          <br />
          <span className="muted">Run `npm install` in `mcp/`, then hit Reconnect.</span>
        </div>
      )}

      <div className="mcp">
        <aside className="mcp__tools">
          <div className="group__head">
            <span>Tools</span>
            <span className="group__sub">{status?.tools.length ?? 0}</span>
          </div>
          {(status?.tools ?? []).map((t) => (
            <button
              key={t.name}
              className={`mcp__tool ${selected === t.name ? "is-active" : ""}`}
              onClick={() => pick(t.name)}
            >
              <span className="mcp__toolname">{t.name}</span>
              {t.annotations?.destructiveHint && <i className="mcp__flag mcp__flag--danger">del</i>}
              {t.annotations?.readOnlyHint && <i className="mcp__flag">read</i>}
            </button>
          ))}
          {status?.resourceTemplates.length ? (
            <>
              <div className="group__head">
                <span>Resources</span>
              </div>
              {status.resourceTemplates.map((r) => (
                <div className="mcp__resource" key={r.uriTemplate}>
                  <code>{r.uriTemplate}</code>
                </div>
              ))}
            </>
          ) : null}
        </aside>

        <section className="mcp__main">
          {tool ? (
            <div className="mcp__runner">
              <header className="mcp__toolhead">
                <h2>{tool.title ?? tool.name}</h2>
                <code>{tool.name}</code>
                {tool.description && <p>{tool.description}</p>}
              </header>

              <SchemaForm schema={tool.inputSchema} values={values} onChange={setValues} />

              <div className="mcp__runbar">
                <button className="btn btn--primary" onClick={run} disabled={running || !status?.connected}>
                  {running ? "Running…" : "Run"}
                </button>
                {result && <span className="muted">{result.tookMs}ms</span>}
                {callError && <span className="mcp__err">{callError}</span>}
              </div>

              {result && (
                <div className={`mcp__result ${result.ok ? "" : "is-err"}`}>
                  {(result.result.content ?? []).map((c, i) =>
                    c.type === "image" ? (
                      <img
                        key={i}
                        className="mcp__resultimg"
                        src={`data:${(c as any).mimeType};base64,${(c as any).data}`}
                        alt="tool result"
                      />
                    ) : (
                      <pre key={i}>{(c as any).text ?? JSON.stringify(c, null, 2)}</pre>
                    )
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="placeholder">
              {loading ? "Starting the MCP server…" : "No tools — the server isn’t reachable."}
            </div>
          )}

          <div className="mcp__activity">
            <div className="group__head">
              <span>Activity</span>
              <span className="group__sub">
                every call, from any client
                {activity.length > 0 && (
                  <button className="link" onClick={clearFeed}>
                    clear
                  </button>
                )}
              </span>
            </div>
            {!activity.length && <p className="mcp__noargs">Nothing yet. Run a tool, or point an agent at it.</p>}
            {activity.map((a) => (
              <div className={`mcp__row ${a.ok ? "" : "is-err"}`} key={a.id}>
                <span className="mcp__rowtool">{a.tool}</span>
                <span className="mcp__rowclient">{a.client ?? "unknown"}</span>
                <span className="mcp__rowms">{a.ms}ms</span>
                <span className="mcp__rowwhen">{relativeTime(a.created_at)}</span>
                <span className="mcp__rowtext" title={a.error ?? a.summary ?? ""}>
                  {a.error ?? a.summary}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}
