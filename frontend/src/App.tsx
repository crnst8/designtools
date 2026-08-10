import { useCallback, useEffect, useState } from "react";
import PalettePage from "./pages/PalettePage";
import ImagesPage from "./pages/ImagesPage";
import ExtractPage from "./pages/ExtractPage";
import BoardPage from "./pages/BoardPage";
import McpPage from "./pages/McpPage";
import CollectionsDrawer from "./components/CollectionsDrawer";
import { useToasts } from "./hooks";
import { api, type Collection, type NewScan, type ScanSummary, type TagCount } from "./lib/api";
import type { Handoff, Restore, Tab } from "./lib/handoff";

const TABS: { key: Tab; label: string; hint: string }[] = [
  { key: "palette", label: "Palette", hint: "Extract colours from an image" },
  { key: "images", label: "Images", hint: "Pull every image off a page" },
  { key: "extract", label: "Extract", hint: "A site's colours and font files" },
  { key: "board", label: "Board", hint: "Collect references on a moodboard" },
  { key: "mcp", label: "MCP", hint: "What agents can do, and what they did" },
];

const TAB_KEYS = ["1", "2", "3", "4", "5"];

export default function App() {
  const [tab, setTab] = useState<Tab>("palette");
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [scrapeUrl, setScrapeUrl] = useState<string | null>(null);

  const [restore, setRestore] = useState<Restore | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [history, setHistory] = useState<ScanSummary[]>([]);
  const [tags, setTags] = useState<TagCount[]>([]);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [apiUp, setApiUp] = useState(true);

  const { toasts, push, dismiss } = useToasts();

  const refreshHistory = useCallback(async () => {
    try {
      setHistory(await api.scans());
    } catch {
      /* the drawer already surfaces backend-offline */
    }
  }, []);

  const refreshCollections = useCallback(async (tag: string | null) => {
    const up = await api.health();
    setApiUp(up);
    if (!up) return;
    try {
      const [cols, tg] = await Promise.all([api.list(tag ? { tag } : {}), api.tags()]);
      setCollections(cols);
      setTags(tg);
    } catch {
      setApiUp(false);
    }
  }, []);

  useEffect(() => {
    refreshCollections(activeTag);
  }, [activeTag, refreshCollections]);

  useEffect(() => {
    refreshHistory();
  }, [refreshHistory]);

  /**
   * Auto-save a scan. Deliberately fire-and-forget: history is a convenience, and
   * a failure here must never interrupt the result the user is looking at.
   */
  const recordScan = useCallback(
    async (scan: NewScan) => {
      try {
        await api.recordScan(scan);
        refreshHistory();
      } catch {
        /* silent — the drawer shows backend state */
      }
    },
    [refreshHistory]
  );

  const openScan = useCallback(
    async (s: ScanSummary) => {
      try {
        const full = await api.scan(s.id);
        if (full.kind === "images") {
          setRestore({ kind: "images", result: full.payload });
          setTab("images");
        } else {
          setRestore({ kind: "site", result: full.payload });
          setTab("extract");
        }
        setDrawerOpen(false);
        push(`Reopened ${s.title || s.url}`, "info");
      } catch {
        push("Could not reopen that scan", "err");
      }
    },
    [push]
  );

  const deleteScan = useCallback(
    async (s: ScanSummary) => {
      try {
        await api.removeScan(s.id);
        refreshHistory();
      } catch {
        push("Delete failed", "err");
      }
    },
    [push, refreshHistory]
  );

  const clearHistory = useCallback(async () => {
    if (!window.confirm("Clear all scan history?")) return;
    try {
      await api.clearScans();
      refreshHistory();
      push("History cleared", "info");
    } catch {
      push("Could not clear history", "err");
    }
  }, [push, refreshHistory]);

  /** Any tool can throw work at any other tool; this is the only path between them. */
  const send = useCallback((to: Tab, payload?: Handoff) => {
    if (payload) setHandoff(payload);
    setTab(to);
  }, []);

  const scrapeSite = useCallback((url: string) => {
    setScrapeUrl(url);
    setTab("images");
  }, []);

  const openCollection = useCallback(
    (c: Collection) => {
      setHandoff({
        kind: "palette",
        name: c.name,
        primary: c.primary_colors,
        secondary: c.secondary_colors,
        sourceUrl: c.source_url ?? undefined,
        fonts: c.fonts,
        thumb: c.thumb,
      });
      setTab("palette");
      setDrawerOpen(false);
      push(`Loaded "${c.name}"`, "info");
    },
    [push]
  );

  const deleteCollection = useCallback(
    async (c: Collection) => {
      if (!window.confirm(`Delete "${c.name}"?`)) return;
      try {
        await api.remove(c.id);
        push("Deleted", "info");
        refreshCollections(activeTag);
      } catch {
        push("Delete failed", "err");
      }
    },
    [activeTag, push, refreshCollections]
  );

  // ⌘1…⌘5 jumps between tools; G toggles the shared collections drawer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
      if ((e.metaKey || e.ctrlKey) && TAB_KEYS.includes(e.key)) {
        e.preventDefault();
        setTab(TABS[Number(e.key) - 1].key);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey) return;
      if (e.key.toLowerCase() === "g") setDrawerOpen((o) => !o);
      if (e.key === "Escape" && drawerOpen) setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand__dots" aria-hidden>
            <i style={{ background: "#ff5470" }} />
            <i style={{ background: "#00d9c0" }} />
            <i style={{ background: "#ffd166" }} />
          </span>
          <span className="brand__name">design tools</span>
        </div>

        <nav className="tabs" role="tablist">
          {TABS.map((t, i) => (
            <button
              key={t.key}
              role="tab"
              aria-selected={tab === t.key}
              className={tab === t.key ? "is-active" : ""}
              title={`${t.hint}  (⌘${i + 1})`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="topbar__actions">
          <button className="btn btn--ghost" onClick={() => setDrawerOpen(true)} title="Saved palettes (G)">
            Collections{collections.length ? ` · ${collections.length}` : ""}
          </button>
        </div>
      </header>

      {/* All five stay mounted: a 6-second site scan must survive a tab switch. */}
      <PalettePage
        active={tab === "palette"}
        handoff={handoff && handoff.kind !== "board" ? handoff : null}
        onConsumed={() => setHandoff(null)}
        onSaved={() => refreshCollections(activeTag)}
        push={push}
      />
      <ImagesPage
        active={tab === "images"}
        initialUrl={scrapeUrl}
        restore={restore?.kind === "images" ? restore : null}
        onUrlConsumed={() => setScrapeUrl(null)}
        onRestored={() => setRestore(null)}
        onScanned={recordScan}
        onSend={send}
        push={push}
      />
      <ExtractPage
        active={tab === "extract"}
        restore={restore?.kind === "site" ? restore : null}
        onRestored={() => setRestore(null)}
        onScanned={recordScan}
        onSend={send}
        onScrapeImages={scrapeSite}
        onSaved={() => refreshCollections(activeTag)}
        push={push}
      />
      <BoardPage
        active={tab === "board"}
        handoff={handoff?.kind === "board" ? handoff : null}
        onConsumed={() => setHandoff(null)}
        onSend={send}
        push={push}
      />
      <McpPage active={tab === "mcp"} push={push} />

      <CollectionsDrawer
        open={drawerOpen}
        collections={collections}
        history={history}
        tags={tags}
        activeTag={activeTag}
        apiUp={apiUp}
        onClose={() => setDrawerOpen(false)}
        onFilter={setActiveTag}
        onOpen={openCollection}
        onDelete={deleteCollection}
        onOpenScan={openScan}
        onDeleteScan={deleteScan}
        onClearHistory={clearHistory}
      />

      <div className="toasts">
        {toasts.map((t) => (
          <button key={t.id} className={`toast toast--${t.tone}`} onClick={() => dismiss(t.id)}>
            {t.swatch && <span className="toast__chip" style={{ background: t.swatch }} />}
            {t.msg}
          </button>
        ))}
      </div>
    </div>
  );
}
