import { useEffect, useMemo, useState } from "react";
import { proxied, type FontAsset } from "../lib/api";

/**
 * Renders a specimen in the site's actual font file.
 *
 * The file is loaded through our proxy, so it's same-origin and the FontFace API
 * will accept it — this is the payoff of pulling the real bytes rather than just
 * reporting a family name.
 */

let seq = 0;

interface Props {
  font: FontAsset;
  sample: string;
  size: number;
}

/**
 * Variable fonts declare a range ("1 1000"). That's legal in an @font-face
 * descriptor but not as a computed `font-weight`, so the element needs a single
 * value — pick the one nearest regular inside the range.
 */
export function renderWeight(weight: string): number {
  const nums = (weight ?? "").match(/\d+/g)?.map(Number) ?? [];
  if (!nums.length) return 400;
  if (nums.length === 1) return nums[0];
  const [lo, hi] = [Math.min(...nums), Math.max(...nums)];
  return Math.min(Math.max(400, lo), hi);
}

export default function FontPreview({ font, sample, size }: Props) {
  const family = useMemo(() => `dt-preview-${++seq}`, []);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");

  useEffect(() => {
    let cancelled = false;
    let loaded: FontFace | null = null;

    let face: FontFace;
    try {
      face = new FontFace(family, `url("${proxied(font.url)}")`, {
        weight: font.weight || "400",
        style: font.style || "normal",
      });
    } catch {
      // Some sites ship descriptors Chrome won't accept; the file still renders.
      face = new FontFace(family, `url("${proxied(font.url)}")`);
    }

    face
      .load()
      .then((f) => {
        if (cancelled) return;
        document.fonts.add(f);
        loaded = f;
        setState("ready");
      })
      .catch(() => {
        if (!cancelled) setState("failed");
      });

    return () => {
      cancelled = true;
      if (loaded) document.fonts.delete(loaded);
    };
  }, [family, font.url, font.weight, font.style]);

  if (state === "failed") {
    return <span className="specimen specimen--failed">preview unavailable</span>;
  }

  return (
    <span
      className={`specimen ${state === "loading" ? "specimen--loading" : ""}`}
      style={{
        fontFamily: `"${family}", sans-serif`,
        fontWeight: renderWeight(font.weight),
        fontStyle: font.style || "normal",
        fontSize: size,
      }}
    >
      {sample}
    </span>
  );
}
