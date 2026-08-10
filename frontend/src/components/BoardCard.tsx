// One reference on a moodboard.
//
// The card renders from `thumb` alone — a small JPEG data URL that came down with
// the board query — so a 300-item board paints without a single extra request.
// The original is only fetched when you open the lightbox or download it.

import { blobUrl, itemSrc, type BoardItem } from "../lib/api";
import { formatBytes, hostOf } from "../lib/handoff";

interface Props {
  item: BoardItem;
  /** Optimistic cards are still uploading; they have no id to act on yet. */
  pending?: boolean;
  onOpen: (item: BoardItem) => void;
  onPalette: (item: BoardItem) => void;
  onDelete: (item: BoardItem) => void;
  onDragStart?: (item: BoardItem) => void;
  onDragOver?: (item: BoardItem) => void;
  onDrop?: () => void;
  isDropTarget?: boolean;
}

export default function BoardCard({
  item,
  pending,
  onOpen,
  onPalette,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
  isDropTarget,
}: Props) {
  const src = itemSrc(item);
  const busy = pending || item.status === "capturing";
  const failed = item.status === "failed";

  return (
    <figure
      className={`bcard bcard--${item.kind} ${busy ? "is-busy" : ""} ${failed ? "is-failed" : ""} ${
        isDropTarget ? "is-drop" : ""
      }`}
      draggable={!busy && !!onDragStart}
      onDragStart={(e) => {
        // Firefox refuses to start a drag without payload, even an unused one.
        e.dataTransfer.setData("text/plain", item.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart?.(item);
      }}
      onDragOver={(e) => {
        if (!onDragOver) return;
        e.preventDefault();
        onDragOver(item);
      }}
      onDrop={(e) => {
        if (!onDrop) return;
        // Stop the page-level drop handler treating a reorder as a new import.
        e.preventDefault();
        e.stopPropagation();
        onDrop();
      }}
    >
      <div className="bcard__frame" onClick={() => !busy && src && onOpen(item)}>
        {src ? (
          <img src={src} alt={item.title ?? ""} loading="lazy" />
        ) : failed ? (
          <div className="bcard__state bcard__state--err">
            <strong>Couldn’t add this</strong>
            <span>{item.error ?? "Unknown error"}</span>
          </div>
        ) : item.kind === "note" ? (
          <div className="bcard__note">{item.note}</div>
        ) : (
          <div className="bcard__state">
            <span className="bcard__spinner" aria-hidden />
            <span>{item.kind === "shot" ? "Screenshotting…" : "Uploading…"}</span>
          </div>
        )}

        {busy && src && <span className="bcard__spinner bcard__spinner--overlay" aria-hidden />}

        {item.colors.length > 0 && (
          <div className="bcard__strip" aria-hidden>
            {item.colors.slice(0, 6).map((c) => (
              <i key={c.hex} style={{ background: c.hex }} />
            ))}
          </div>
        )}
      </div>

      <figcaption className="bcard__body">
        <span className="bcard__name" title={item.title ?? item.source_url ?? ""}>
          {item.title ?? (item.source_url ? hostOf(item.source_url) : "Untitled")}
        </span>
        <span className="bcard__meta">
          {item.width > 0 && `${item.width}×${item.height}`}
          {item.bytes > 0 && (
            <>
              <span className="dot">·</span>
              {formatBytes(item.bytes)}
            </>
          )}
          {item.kind === "shot" && <span className="tag tag--site">shot</span>}
        </span>
      </figcaption>

      {!pending && (
        <div className="bcard__actions" onClick={(e) => e.stopPropagation()}>
          {item.blob && (
            <button className="btn btn--ghost" onClick={() => onPalette(item)}>
              Palette
            </button>
          )}
          {item.blob && (
            <a className="btn btn--ghost" href={blobUrl(item.blob, true)} download>
              Save
            </a>
          )}
          {item.source_url && (
            <a className="btn btn--ghost" href={item.source_url} target="_blank" rel="noreferrer noopener">
              Source
            </a>
          )}
          <button className="btn btn--ghost" onClick={() => onDelete(item)} title="Remove from board">
            ✕
          </button>
        </div>
      )}
    </figure>
  );
}
