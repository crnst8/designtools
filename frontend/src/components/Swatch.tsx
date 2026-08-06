import { memo } from "react";
import type { Swatch as SwatchT } from "../lib/extract";
import { readableInk } from "../lib/color";

interface Props {
  swatch: SwatchT;
  variant: "primary" | "secondary" | "pick";
  onCopy: (hex: string) => void;
  onRemove?: () => void;
}

function SwatchView({ swatch, variant, onCopy, onRemove }: Props) {
  const ink = readableInk(swatch.rgb[0], swatch.rgb[1], swatch.rgb[2]);
  const pct = Math.round(swatch.ratio * 100);

  return (
    <button
      type="button"
      className={`swatch swatch--${variant}`}
      style={{ background: swatch.hex, color: ink }}
      onClick={() => onCopy(swatch.hex)}
      title={`${swatch.name} · ${swatch.hex}${pct ? ` · ${pct}%` : ""} — click to copy`}
    >
      {onRemove && (
        <span
          className="swatch__x"
          role="button"
          aria-label="remove"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
        >
          ×
        </span>
      )}

      <span className="swatch__caption">
        <span className="swatch__hex">{swatch.hex}</span>
        {variant === "primary" && (
          <span className="swatch__meta">
            {swatch.name}
            {pct > 0 && <span className="swatch__pct">{pct}%</span>}
          </span>
        )}
      </span>
      <span className="swatch__copyhint" style={{ color: ink }}>
        copy
      </span>
    </button>
  );
}

export default memo(SwatchView);
