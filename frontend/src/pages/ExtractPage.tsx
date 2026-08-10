import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import FontPreview, { renderWeight } from "../components/FontPreview";
import SaveDialog from "../components/SaveDialog";
import ExportMenu from "../components/ExportMenu";
import { copyText, type Toast } from "../hooks";
import { readableInk } from "../lib/color";
import type { NamedColor } from "../lib/export";
import {
  api, proxied, type Engine, type FontAsset, type NewScan, type SiteExtraction, type SiteSwatch,
} from "../lib/api";
import { formatBytes, hostOf, type Handoff, type SiteRestore, type Tab } from "../lib/handoff";

interface Props {
  active: boolean;
  restore: SiteRestore | null;
  onRestored: () => void;
  onScanned: (scan: NewScan) => void;
  onSend: (to: Tab, payload?: Handoff) => void;
  onScrapeImages: (url: string) => void;
  onSaved: () => void;
  push: (msg: string, tone?: Toast["tone"], swatch?: string) => void;
}

const SPECIMEN = "The quick brown fox jumps over the lazy dog";

const ROLE_LABEL: Record<SiteSwatch["role"], string> = {
  background: "surface",
  text: "text",
  accent: "accent",
  border: "border",
  other: "misc",
};

/** Group font files by family so a 12-file variable set reads as one entry. */
function groupFonts(fonts: FontAsset[]): { family: string; files: FontAsset[] }[] {
  const groups = new Map<string, FontAsset[]>();
  for (const f of fonts) {
    const key = f.family || "Unidentified";
    const list = groups.get(key);
    if (list) list.push(f);
    else groups.set(key, [f]);
  }
  return [...groups.entries()]
    .map(([family, files]) => ({
      family,
      files: files.sort((a, b) => renderWeight(a.weight) - renderWeight(b.weight)),
    }))
    .sort((a, b) => b.files.length - a.files.length || a.family.localeCompare(b.family));
}

/** `1 1000` (a variable-font range) reads better as `1–1000`. */
function formatWeight(weight: string): string {
  const nums = weight?.match(/\d+/g);
  if (!nums?.length) return "—";
  return nums.length > 1 ? `${nums[0]}\u2013${nums[nums.length - 1]}` : nums[0];
}

/** Pick one file per family to render the specimen with — prefer a regular upright. */
function specimenFile(files: FontAsset[]): FontAsset {
  const upright = files.filter((f) => f.style !== "italic" && f.style !== "oblique");
  const pool = upright.length ? upright : files;
  const scored = pool.map((f) => ({ f, d: Math.abs(renderWeight(f.weight) - 400) }));
  scored.sort((a, b) => a.d - b.d || b.f.bytes - a.f.bytes);
  return scored[0].f;
}

export default function ExtractPage({
  active,
  restore,
  onRestored,
  onScanned,
  onSend,
  onScrapeImages,
  onSaved,
  push,
}: Props) {
  const [url, setUrl] = useState("");
  const [engine, setEngine] = useState<Engine>("browser");
  const [browserOk, setBrowserOk] = useState<boolean | null>(null);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<SiteExtraction | null>(null);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [zipping, setZipping] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api
      .capabilities()
      .then((c) => setBrowserOk(c.browser))
      .catch(() => setBrowserOk(false));
  }, []);

  useEffect(() => {
    if (active && !data && !busy) inputRef.current?.focus();
  }, [active, data, busy]);

  // Reopening a recorded scan: replay the stored result. This is the whole point
  // of history — a browser-engine scan costs seconds, reopening costs nothing.
  useEffect(() => {
    if (!restore) return;
    setData(restore.result);
    setUrl(restore.result.finalUrl);
    setError(null);
    setBusy(false);
    onRestored();
  }, [restore, onRestored]);

  const run = useCallback(async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.extractSite({ url: trimmed, engine });
      setData(r);
      const n = r.fonts.length;
      push(
        `${r.all.length} colours · ${n} font file${n === 1 ? "" : "s"} · ${(r.tookMs / 1000).toFixed(1)}s`,
        "ok"
      );
      // Auto-save to history. The screenshot rides in `thumb` rather than the
      // payload so the list can render without pulling the whole result.
      onScanned({
        kind: "site",
        url: r.finalUrl,
        title: r.title,
        thumb: r.screenshot,
        summary: {
          count: r.all.length,
          fonts: n,
          engine: r.engine,
          colors: r.primary.map((s) => s.hex),
        },
        payload: r,
      });
    } catch (e) {
      setData(null);
      setError(e instanceof Error ? e.message : "Extraction failed");
    } finally {
      setBusy(false);
    }
  }, [url, engine, push, onScanned]);

  const families = useMemo(() => (data ? groupFonts(data.fonts) : []), [data]);

  const copyHex = useCallback(
    (hex: string) => {
      copyText(hex);
      push(`${hex} copied`, "ok", hex);
    },
    [push]
  );

  const exportColors: NamedColor[] = useMemo(() => {
    if (!data) return [];
    const seen = new Set<string>();
    const out: NamedColor[] = [];
    for (const s of [...data.primary, ...data.secondary]) {
      if (seen.has(s.hex)) continue;
      seen.add(s.hex);
      out.push({ name: s.name, rgb: s.rgb, hex: s.hex });
    }
    return out;
  }, [data]);

  const downloadFonts = useCallback(async () => {
    if (!data?.fonts.length) return;
    setZipping(true);
    try {
      await api.bundle(data.fonts.map((f) => f.url), `${hostOf(data.finalUrl)}-fonts`);
      push(`Downloading ${data.fonts.length} font files`, "ok");
    } catch (e) {
      push(e instanceof Error ? e.message : "Download failed", "err");
    } finally {
      setZipping(false);
    }
  }, [data, push]);

  const openInPalette = useCallback(() => {
    if (!data) return;
    onSend("palette", {
      kind: "palette",
      name: data.title ?? hostOf(data.finalUrl),
      primary: data.primary,
      secondary: data.secondary,
      sourceUrl: data.finalUrl,
      thumb: data.screenshot,
      fonts: data.fonts.map((f) => ({
        family: f.family,
        url: f.url,
        format: f.format,
        weight: f.weight,
        style: f.style,
        bytes: f.bytes,
      })),
    });
  }, [data, onSend]);

  const doSave = useCallback(
    async (saveName: string, saveTags: string[]) => {
      if (!data) return;
      setSaving(true);
      try {
        await api.save({
          name: saveName,
          tags: saveTags,
          sourceName: data.title,
          sourceUrl: data.finalUrl,
          thumb: data.screenshot,
          primary: data.primary,
          secondary: data.secondary,
          fonts: data.fonts.map((f) => ({
            family: f.family,
            url: f.url,
            format: f.format,
            weight: f.weight,
            style: f.style,
            bytes: f.bytes,
          })),
        });
        setSaveOpen(false);
        push("Saved to collections", "ok");
        onSaved();
      } catch (e) {
        push(e instanceof Error ? e.message : "Save failed", "err");
      } finally {
        setSaving(false);
      }
    },
    [data, push, onSaved]
  );

  return (
    <main className={`page ${active ? "" : "page--hidden"}`}>
      <div className="urlbar">
        <form
          className="urlbar__form"
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <input
            ref={inputRef}
            className="urlbar__input"
            type="text"
            inputMode="url"
            spellCheck={false}
            placeholder="Paste a site URL to lift its palette and font files"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn btn--primary" type="submit" disabled={busy || !url.trim()}>
            {busy ? "Scanning…" : "Extract"}
          </button>
        </form>

        <div className="urlbar__opts">
          <div className="segmented segmented--sm">
            <button
              className={engine === "browser" ? "is-active" : ""}
              onClick={() => setEngine("browser")}
              title="Loads the page in headless Chrome: real network fonts, colours weighted by rendered area"
            >
              Browser
            </button>
            <button
              className={engine === "static" ? "is-active" : ""}
              onClick={() => setEngine("static")}
              title="Fetches HTML + CSS and mines them as text. Fast, but blind to anything JS injects"
            >
              Static
            </button>
          </div>
          {browserOk === false && engine === "browser" && (
            <span className="pill pill--warn">Chrome unavailable — will fall back to static</span>
          )}
        </div>
      </div>

      {error && <div className="banner banner--err">{error}</div>}

      <div className="page__scroll">
        {busy && (
          <div className="placeholder">
            {engine === "browser"
              ? "Loading the page in headless Chrome, watching the network for font files…"
              : "Fetching HTML and stylesheets…"}
          </div>
        )}

        {!busy && !data && !error && (
          <div className="empty-state">
            <div className="empty-state__art empty-state__art--extract" aria-hidden>
              <span style={{ background: "#ff5470" }} />
              <span style={{ background: "#5b8cff" }} />
              <span style={{ background: "#00d9c0" }} />
              <b>Aa</b>
            </div>
            <h1>Lift a site's colours and fonts</h1>
            <p>
              Loads the page in a real browser, weights every colour by how much of the screen it
              actually covers, and captures the webfont files straight off the network.
            </p>
            <p className="empty-state__hint">
              Fonts and colours are downloaded for reference. Check the licence before you ship
              someone else's typeface.
            </p>
          </div>
        )}

        {data && !busy && (
          <div className="extraction">
            <header className="extraction__head">
              {data.screenshot && (
                <img className="extraction__shot" src={data.screenshot} alt={`Screenshot of ${data.finalUrl}`} />
              )}
              <div className="extraction__meta">
                <h1>{data.title ?? hostOf(data.finalUrl)}</h1>
                <a href={data.finalUrl} target="_blank" rel="noreferrer noopener" className="extraction__url">
                  {data.finalUrl}
                </a>
                <div className="extraction__stats">
                  <span className={`pill pill--${data.engine === "browser" ? "ok" : "dim"}`}>
                    {data.engine} engine
                  </span>
                  <span>{(data.tookMs / 1000).toFixed(1)}s</span>
                  <span className="dot">·</span>
                  <span>{data.all.length} colours</span>
                  <span className="dot">·</span>
                  <span>{data.fonts.length} font files</span>
                  <span className="dot">·</span>
                  <span>{data.stylesheets.length} stylesheets</span>
                </div>
                <div className="extraction__actions">
                  <button className="btn" onClick={openInPalette}>Open in Palette</button>
                  <button className="btn" onClick={() => onScrapeImages(data.finalUrl)}>Scrape images</button>
                  <button
                    className="btn"
                    onClick={() =>
                      onSend("board", {
                        kind: "board",
                        items: [{ url: data.finalUrl, title: data.title ?? hostOf(data.finalUrl) }],
                      })
                    }
                  >
                    Add to board
                  </button>
                  <button className="btn" onClick={() => setSaveOpen(true)}>Save…</button>
                  <ExportMenu
                    name={data.title ?? hostOf(data.finalUrl)}
                    colors={exportColors}
                    onToast={push}
                  />
                </div>
              </div>
            </header>

            {data.warnings.map((w) => (
              <div className="banner banner--warn" key={w}>{w}</div>
            ))}

            <section className="section">
              <header className="section__head">
                <h2>Palette</h2>
                <span className="section__sub">weighted by how much of the page each colour covers</span>
              </header>
              <div className="site-primaries">
                {data.primary.map((s) => (
                  <button
                    key={s.hex}
                    className="site-swatch"
                    style={{ background: s.hex, color: readableInk(s.rgb[0], s.rgb[1], s.rgb[2]) }}
                    onClick={() => copyHex(s.hex)}
                    title={s.properties.join(", ")}
                  >
                    <span className="site-swatch__role">{ROLE_LABEL[s.role]}</span>
                    <span className="site-swatch__hex">{s.hex}</span>
                    <span className="site-swatch__pct">{(s.ratio * 100).toFixed(1)}%</span>
                  </button>
                ))}
              </div>
              {data.secondary.length > 0 && (
                <div className="site-secondaries">
                  {data.secondary.map((s) => (
                    <button
                      key={s.hex}
                      className="site-chip"
                      style={{ background: s.hex, color: readableInk(s.rgb[0], s.rgb[1], s.rgb[2]) }}
                      onClick={() => copyHex(s.hex)}
                      title={`${s.name} · ${s.properties.join(", ")}`}
                    >
                      {s.hex}
                    </button>
                  ))}
                </div>
              )}
            </section>

            {data.tokens.length > 0 && (
              <section className="section">
                <header className="section__head">
                  <h2>Design tokens</h2>
                  <span className="section__sub">
                    {data.tokens.length} colour custom properties declared on :root
                  </span>
                </header>
                <div className="tokens">
                  {data.tokens.map((t) => (
                    <button key={t.name} className="token" onClick={() => copyHex(t.hex)} title={t.value}>
                      <span className="token__chip" style={{ background: t.hex }} />
                      <code className="token__name">{t.name}</code>
                      <code className="token__val">{t.hex}</code>
                    </button>
                  ))}
                </div>
              </section>
            )}

            <section className="section">
              <header className="section__head">
                <h2>Fonts</h2>
                <span className="section__sub">
                  {data.fonts.length
                    ? `${families.length} famil${families.length === 1 ? "y" : "ies"} · ${data.fonts.length} files`
                    : "no webfonts found"}
                </span>
                {data.fonts.length > 0 && (
                  <button className="btn btn--ghost" onClick={downloadFonts} disabled={zipping}>
                    {zipping ? "Zipping…" : "Download all .zip"}
                  </button>
                )}
              </header>

              {families.map((group) => {
                const spec = specimenFile(group.files);
                const bytes = group.files.reduce((n, f) => n + f.bytes, 0);
                return (
                  <article className="fontcard" key={group.family}>
                    <div className="fontcard__head">
                      <h3>{group.family}</h3>
                      <span className="fontcard__meta">
                        {group.files.length} file{group.files.length === 1 ? "" : "s"}
                        <span className="dot">·</span>
                        {formatBytes(bytes)}
                        {spec.format && <span className="tag">{spec.format}</span>}
                      </span>
                    </div>

                    <div className="fontcard__specimen">
                      <FontPreview font={spec} sample={SPECIMEN} size={30} />
                      <FontPreview font={spec} sample="0123456789 &amp; ?!" size={17} />
                    </div>

                    <ul className="fontfiles">
                      {group.files.map((f) => (
                        <li key={f.url} className="fontfile">
                          <span className={`fontfile__src fontfile__src--${f.source.replace("@", "")}`}>
                            {f.source === "network" ? "network" : f.source}
                          </span>
                          <span className="fontfile__weight">
                            {formatWeight(f.weight)}
                            {f.style === "italic" ? " italic" : ""}
                          </span>
                          <span className="fontfile__name" title={f.url}>{f.filename}</span>
                          <span className="fontfile__bytes">{formatBytes(f.bytes)}</span>
                          <a className="btn btn--ghost" href={proxied(f.url, true)} download>
                            Save
                          </a>
                        </li>
                      ))}
                    </ul>
                  </article>
                );
              })}

              {data.families.length > 0 && (
                <div className="stacks">
                  <h3>Declared stacks</h3>
                  {data.families.slice(0, 6).map((f) => (
                    <div className="stack" key={f.stack}>
                      <span className={`tag tag--${f.role}`}>{f.role}</span>
                      <code className="stack__name">{f.stack}</code>
                      <span className="stack__usage">{(f.usage * 100).toFixed(0)}% of text</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      {saveOpen && data && (
        <SaveDialog
          defaultName={data.title ?? hostOf(data.finalUrl)}
          saving={saving}
          onSave={doSave}
          onClose={() => setSaveOpen(false)}
        />
      )}
    </main>
  );
}
