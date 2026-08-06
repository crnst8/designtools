import { useState } from "react";
import { formatBytes, hostOf, relativeTime } from "../lib/handoff";
import type { Collection, ScanSummary, TagCount } from "../lib/api";

export type DrawerView = "saved" | "history";

interface Props {
  open: boolean;
  collections: Collection[];
  history: ScanSummary[];
  tags: TagCount[];
  activeTag: string | null;
  apiUp: boolean;
  onClose: () => void;
  onFilter: (tag: string | null) => void;
  onOpen: (c: Collection) => void;
  onDelete: (c: Collection) => void;
  onOpenScan: (s: ScanSummary) => void;
  onDeleteScan: (s: ScanSummary) => void;
  onClearHistory: () => void;
}

/** One-line description of what a recorded scan contains. */
function scanMeta(s: ScanSummary): string {
  const bits: string[] = [];
  if (s.kind === "images") {
    bits.push(`${s.summary.count ?? 0} image${s.summary.count === 1 ? "" : "s"}`);
    if (s.summary.bytes) bits.push(formatBytes(s.summary.bytes));
  } else {
    bits.push(`${s.summary.count ?? 0} colours`);
    if (s.summary.fonts) bits.push(`${s.summary.fonts} font${s.summary.fonts === 1 ? "" : "s"}`);
    if (s.summary.engine) bits.push(s.summary.engine);
  }
  return bits.join(" · ");
}

export default function CollectionsDrawer({
  open,
  collections,
  history,
  tags,
  activeTag,
  apiUp,
  onClose,
  onFilter,
  onOpen,
  onDelete,
  onOpenScan,
  onDeleteScan,
  onClearHistory,
}: Props) {
  const [view, setView] = useState<DrawerView>("saved");

  return (
    <>
      <div className={`drawer-scrim ${open ? "is-open" : ""}`} onClick={onClose} />
      <aside className={`drawer ${open ? "is-open" : ""}`}>
        <header className="drawer__head">
          <div className="segmented segmented--sm">
            <button className={view === "saved" ? "is-active" : ""} onClick={() => setView("saved")}>
              Saved{collections.length ? ` · ${collections.length}` : ""}
            </button>
            <button className={view === "history" ? "is-active" : ""} onClick={() => setView("history")}>
              History{history.length ? ` · ${history.length}` : ""}
            </button>
          </div>
          <button className="icon-btn" onClick={onClose} aria-label="close">×</button>
        </header>

        {!apiUp && (
          <p className="drawer__note">Backend offline — start it with <code>./dev start</code>.</p>
        )}

        {view === "saved" ? (
          <>
            {tags.length > 0 && (
              <div className="drawer__tags">
                <button
                  className={`chip ${activeTag === null ? "is-active" : ""}`}
                  onClick={() => onFilter(null)}
                >
                  all
                </button>
                {tags.map((t) => (
                  <button
                    key={t.tag}
                    className={`chip ${activeTag === t.tag ? "is-active" : ""}`}
                    onClick={() => onFilter(t.tag)}
                  >
                    {t.tag} <span className="chip__n">{t.count}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="drawer__list">
              {collections.length === 0 && apiUp && (
                <p className="drawer__note">
                  No saved palettes yet. Extract one and hit <strong>Save</strong>.
                </p>
              )}
              {collections.map((c) => {
                const colors = [...c.primary_colors, ...c.secondary_colors];
                return (
                  <article key={c.id} className="saved" onClick={() => onOpen(c)}>
                    {c.thumb && <img className="saved__thumb" src={c.thumb} alt="" />}
                    <div className="saved__body">
                      <div className="saved__row">
                        <h3>{c.name}</h3>
                        <button
                          className="icon-btn icon-btn--sm"
                          aria-label="delete"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDelete(c);
                          }}
                        >
                          🗑
                        </button>
                      </div>
                      <div className="saved__strip">
                        {colors.slice(0, 12).map((s, i) => (
                          <span key={i} style={{ background: s.hex }} title={s.hex} />
                        ))}
                      </div>
                      {c.tags.length > 0 && (
                        <div className="saved__tags">
                          {c.tags.map((t) => (
                            <span key={t} className="tag">{t}</span>
                          ))}
                        </div>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </>
        ) : (
          <>
            {history.length > 0 && (
              <div className="drawer__tags drawer__tags--right">
                <button className="link" onClick={onClearHistory}>clear history</button>
              </div>
            )}

            <div className="drawer__list">
              {history.length === 0 && apiUp && (
                <p className="drawer__note">
                  Nothing scanned yet. Every scrape and site extraction is recorded here
                  automatically — reopening one is instant.
                </p>
              )}
              {history.map((s) => (
                <article key={s.id} className="saved" onClick={() => onOpenScan(s)}>
                  {s.thumb ? (
                    <img className="saved__thumb" src={s.thumb} alt="" />
                  ) : (
                    <span className={`saved__thumb saved__thumb--kind saved__thumb--${s.kind}`}>
                      {s.kind === "images" ? "▨" : "◑"}
                    </span>
                  )}
                  <div className="saved__body">
                    <div className="saved__row">
                      <h3>{s.title || hostOf(s.url)}</h3>
                      <button
                        className="icon-btn icon-btn--sm"
                        aria-label="delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteScan(s);
                        }}
                      >
                        🗑
                      </button>
                    </div>
                    {s.summary.colors?.length ? (
                      <div className="saved__strip">
                        {s.summary.colors.slice(0, 12).map((hex, i) => (
                          <span key={i} style={{ background: hex }} title={hex} />
                        ))}
                      </div>
                    ) : (
                      <div className="saved__url">{hostOf(s.url)}</div>
                    )}
                    <div className="saved__meta">
                      <span className={`tag tag--${s.kind}`}>
                        {s.kind === "images" ? "images" : "extract"}
                      </span>
                      <span>{scanMeta(s)}</span>
                      <span className="saved__when">{relativeTime(s.created_at)}</span>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </aside>
    </>
  );
}
