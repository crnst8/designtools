// Full-size view of one board item, with ←/→ to walk the board and Esc to leave.
//
// This is the only place the original blob is ever requested; everywhere else
// renders the stored thumbnail.

import { useEffect } from "react";
import { blobUrl, type BoardItem } from "../lib/api";
import { formatBytes, hostOf } from "../lib/handoff";

interface Props {
  item: BoardItem;
  onClose: () => void;
  onStep: (delta: number) => void;
  onPalette: (item: BoardItem) => void;
}

export default function Lightbox({ item, onClose, onStep, onPalette }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") onStep(1);
      else if (e.key === "ArrowLeft") onStep(-1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, onStep]);

  const src = item.blob ? blobUrl(item.blob) : item.thumb;

  return (
    <div className="lightbox" onClick={onClose}>
      <div className="lightbox__stage" onClick={(e) => e.stopPropagation()}>
        {src ? <img src={src} alt={item.title ?? ""} /> : <div className="lightbox__note">{item.note}</div>}
      </div>

      <div className="lightbox__bar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox__meta">
          <strong>{item.title ?? "Untitled"}</strong>
          {item.width > 0 && (
            <span className="muted">
              {item.width}×{item.height}
              <span className="dot">·</span>
              {formatBytes(item.bytes)}
            </span>
          )}
          {item.source_url && (
            <a className="link" href={item.source_url} target="_blank" rel="noreferrer noopener">
              {hostOf(item.source_url)}
            </a>
          )}
        </div>
        <div className="lightbox__actions">
          {item.colors.length > 0 && (
            <span className="lightbox__strip" aria-hidden>
              {item.colors.slice(0, 8).map((c) => (
                <i key={c.hex} style={{ background: c.hex }} title={c.hex} />
              ))}
            </span>
          )}
          {item.blob && (
            <button className="btn btn--ghost" onClick={() => onPalette(item)}>
              Open in Palette
            </button>
          )}
          {item.blob && (
            <a className="btn btn--ghost" href={blobUrl(item.blob, true)} download>
              Download
            </a>
          )}
          <button className="btn btn--ghost" onClick={onClose}>
            Close <kbd>esc</kbd>
          </button>
        </div>
      </div>
    </div>
  );
}
