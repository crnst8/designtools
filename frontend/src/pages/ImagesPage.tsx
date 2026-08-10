import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Toast } from "../hooks";
import { api, proxied, type NewScan, type ScrapedImage, type ScrapeResult } from "../lib/api";
import { formatBytes, hostOf, type Handoff, type ImagesRestore, type Tab } from "../lib/handoff";

interface Props {
  active: boolean;
  initialUrl: string | null;
  restore: ImagesRestore | null;
  onUrlConsumed: () => void;
  onRestored: () => void;
  onScanned: (scan: NewScan) => void;
  onSend: (to: Tab, payload?: Handoff) => void;
  push: (msg: string, tone?: Toast["tone"], swatch?: string) => void;
}

type SortKey = "size" | "bytes" | "name" | "order";

const SORTS: { key: SortKey; label: string }[] = [
  { key: "size", label: "Dimensions" },
  { key: "bytes", label: "File size" },
  { key: "name", label: "Name" },
  { key: "order", label: "Page order" },
];

const MIN_DIMENSIONS = [0, 200, 400, 800, 1200];

export default function ImagesPage({
  active,
  initialUrl,
  restore,
  onUrlConsumed,
  onRestored,
  onScanned,
  onSend,
  push,
}: Props) {
  const [url, setUrl] = useState("");
  const [sameDomain, setSameDomain] = useState(false);
  const [includeCss, setIncludeCss] = useState(true);
  const [minDimension, setMinDimension] = useState(200);

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ScrapeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<SortKey>("size");
  const [zipping, setZipping] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  const run = useCallback(
    async (target: string) => {
      const trimmed = target.trim();
      if (!trimmed) return;
      setBusy(true);
      setError(null);
      setSelected(new Set());
      try {
        const r = await api.scrapeImages({
          url: trimmed,
          sameDomain,
          includeCss,
          minDimension,
        });
        setResult(r);
        if (!r.images.length) {
          push("No images matched — try lowering the minimum size", "info");
        } else {
          push(`Found ${r.images.length} image${r.images.length === 1 ? "" : "s"}`, "ok");
          // Auto-save to history so this scrape can be reopened without re-fetching.
          onScanned({
            kind: "images",
            url: r.pageUrl,
            title: r.title,
            thumb: null,
            summary: {
              count: r.images.length,
              bytes: r.images.reduce((n, i) => n + i.bytes, 0),
            },
            payload: r,
          });
        }
      } catch (e) {
        setResult(null);
        setError(e instanceof Error ? e.message : "Scrape failed");
      } finally {
        setBusy(false);
      }
    },
    [sameDomain, includeCss, minDimension, push, onScanned]
  );

  // Reopening a recorded scrape: replay the stored result, no network.
  useEffect(() => {
    if (!restore) return;
    setResult(restore.result);
    setUrl(restore.result.pageUrl);
    setSelected(new Set());
    setError(null);
    setBusy(false);
    onRestored();
  }, [restore, onRestored]);

  // A site scan in the Extract tab can throw its URL over here.
  useEffect(() => {
    if (!initialUrl) return;
    setUrl(initialUrl);
    onUrlConsumed();
    run(initialUrl);
  }, [initialUrl, onUrlConsumed, run]);

  useEffect(() => {
    if (active && !result && !busy) inputRef.current?.focus();
  }, [active, result, busy]);

  const images = useMemo(() => {
    const list = [...(result?.images ?? [])];
    switch (sort) {
      case "size":
        return list.sort((a, b) => b.width * b.height - a.width * a.height);
      case "bytes":
        return list.sort((a, b) => b.bytes - a.bytes);
      case "name":
        return list.sort((a, b) => a.filename.localeCompare(b.filename));
      default:
        return list;
    }
  }, [result, sort]);

  const toggle = useCallback((u: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(u)) next.delete(u);
      else next.add(u);
      return next;
    });
  }, []);

  const allSelected = images.length > 0 && selected.size === images.length;

  const downloadZip = useCallback(async () => {
    const urls = (selected.size ? images.filter((i) => selected.has(i.url)) : images).map((i) => i.url);
    if (!urls.length) return;
    setZipping(true);
    try {
      await api.bundle(urls, `${hostOf(result?.pageUrl ?? "images")}-images`);
      push(`Downloading ${urls.length} image${urls.length === 1 ? "" : "s"}`, "ok");
    } catch (e) {
      push(e instanceof Error ? e.message : "Download failed", "err");
    } finally {
      setZipping(false);
    }
  }, [images, selected, result, push]);

  const openInPalette = useCallback(
    (img: ScrapedImage) => {
      onSend("palette", {
        kind: "image",
        src: proxied(img.url),
        name: img.filename,
        sourceUrl: img.url,
      });
    },
    [onSend]
  );

  /** Straight onto the moodboard — the board fetches them, we only pass URLs. */
  const sendToBoard = useCallback(
    (picked: ScrapedImage[]) => {
      if (!picked.length) return;
      onSend("board", {
        kind: "board",
        items: picked.slice(0, 40).map((i) => ({ imageUrl: i.url, title: i.filename })),
      });
    },
    [onSend]
  );

  const totalBytes = images.reduce((n, i) => n + i.bytes, 0);

  return (
    <main className={`page ${active ? "" : "page--hidden"}`}>
      <div className="urlbar">
        <form
          className="urlbar__form"
          onSubmit={(e) => {
            e.preventDefault();
            run(url);
          }}
        >
          <input
            ref={inputRef}
            className="urlbar__input"
            type="text"
            inputMode="url"
            spellCheck={false}
            placeholder="Paste a page URL to pull every image off it"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn btn--primary" type="submit" disabled={busy || !url.trim()}>
            {busy ? "Scanning…" : "Scrape"}
          </button>
        </form>

        <div className="urlbar__opts">
          <label className="opt">
            <span>Min size</span>
            <select value={minDimension} onChange={(e) => setMinDimension(Number(e.target.value))}>
              {MIN_DIMENSIONS.map((d) => (
                <option key={d} value={d}>
                  {d ? `${d}px` : "Any"}
                </option>
              ))}
            </select>
          </label>
          <label className="opt opt--check">
            <input type="checkbox" checked={sameDomain} onChange={(e) => setSameDomain(e.target.checked)} />
            <span>Same domain only</span>
          </label>
          <label className="opt opt--check">
            <input type="checkbox" checked={includeCss} onChange={(e) => setIncludeCss(e.target.checked)} />
            <span>Include CSS backgrounds</span>
          </label>
        </div>
      </div>

      {error && <div className="banner banner--err">{error}</div>}

      {result && (
        <div className="resultbar">
          <div className="resultbar__meta">
            <strong>{images.length}</strong> image{images.length === 1 ? "" : "s"}
            <span className="dot">·</span>
            {formatBytes(totalBytes)}
            <span className="dot">·</span>
            <span className="muted">{result.title ?? hostOf(result.pageUrl)}</span>
            {result.truncated && <span className="pill pill--warn">capped at 400 candidates</span>}
          </div>
          <div className="resultbar__actions">
            <button
              className="btn btn--ghost"
              onClick={() => setSelected(allSelected ? new Set() : new Set(images.map((i) => i.url)))}
            >
              {allSelected ? "Clear selection" : "Select all"}
            </button>
            <label className="opt">
              <span>Sort</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                {SORTS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="btn btn--ghost"
              onClick={() => sendToBoard(selected.size ? images.filter((i) => selected.has(i.url)) : images)}
              disabled={!images.length}
            >
              Add {selected.size ? selected.size : "all"} to board
            </button>
            <button className="btn btn--primary" onClick={downloadZip} disabled={zipping || !images.length}>
              {zipping
                ? "Zipping…"
                : `Download ${selected.size ? selected.size : "all"} .zip`}
            </button>
          </div>
        </div>
      )}

      <div className="page__scroll">
        {busy && !result && <div className="placeholder">Fetching the page and probing every candidate…</div>}

        {!busy && !result && !error && (
          <div className="empty-state">
            <div className="empty-state__art" aria-hidden>
              <span /><span /><span /><span /><span /><span />
            </div>
            <h1>Pull every image off a page</h1>
            <p>
              Finds <code>&lt;img&gt;</code>, <code>srcset</code>, lazy-load attributes, gallery links,
              Open Graph art and CSS backgrounds — then reports each one's real dimensions and weight.
            </p>
            <p className="empty-state__hint">
              Only download images you have the right to. Check the site's terms before scraping.
            </p>
          </div>
        )}

        {result && !images.length && !busy && (
          <div className="placeholder">
            Nothing matched. {result.found > 0 && `${result.found} candidates were found but filtered out — `}
            try “Any” for minimum size.
          </div>
        )}

        {images.length > 0 && (
          <div className="grid">
            {images.map((img) => (
              <figure
                key={img.url}
                className={`card ${selected.has(img.url) ? "is-selected" : ""}`}
                onClick={() => toggle(img.url)}
              >
                <div className="card__thumb">
                  <img src={proxied(img.url)} alt="" loading="lazy" />
                  <span className="card__check" aria-hidden>
                    {selected.has(img.url) ? "✓" : ""}
                  </span>
                </div>
                <figcaption className="card__body">
                  <span className="card__name" title={img.filename}>
                    {img.filename}
                  </span>
                  <span className="card__meta">
                    {img.width && img.height ? `${img.width}×${img.height}` : img.format ?? "—"}
                    <span className="dot">·</span>
                    {formatBytes(img.bytes)}
                    <span className="tag tag--src">{img.source}</span>
                  </span>
                </figcaption>
                <div className="card__actions" onClick={(e) => e.stopPropagation()}>
                  <button className="btn btn--ghost" onClick={() => openInPalette(img)}>
                    Palette
                  </button>
                  <button className="btn btn--ghost" onClick={() => sendToBoard([img])}>
                    Board
                  </button>
                  <a className="btn btn--ghost" href={proxied(img.url, true)} download>
                    Save
                  </a>
                  <a className="btn btn--ghost" href={img.url} target="_blank" rel="noreferrer noopener">
                    Open
                  </a>
                </div>
              </figure>
            ))}
          </div>
        )}
      </div>
    </main>
  );
}
