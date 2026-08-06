import { useEffect, useRef, useState } from "react";
import { rgbToHex, readableInk, type RGB } from "../lib/color";
import { sampleAt, type Rect } from "../lib/image";

export type Mode = "pick" | "crop";

interface Props {
  imageURL: string;
  source: HTMLCanvasElement; // native-resolution source of truth
  mode: Mode;
  sampleSize: number;
  crop: Rect | null; // normalised 0..1
  onPick: (rgb: RGB) => void;
  onCrop: (rect: Rect) => void;
}

interface Hover {
  fx: number;
  fy: number;
  rgb: RGB;
}

const LOUPE = 104;
const ZOOM = 9;

export default function ImageStage({ imageURL, source, mode, sampleSize, crop, onPick, onCrop }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const loupeRef = useRef<HTMLCanvasElement>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const nw = source.width;
  const nh = source.height;

  function fracFromEvent(e: { clientX: number; clientY: number }) {
    const rect = wrapRef.current!.getBoundingClientRect();
    return {
      fx: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      fy: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  }

  function handleMove(e: React.MouseEvent) {
    const { fx, fy } = fracFromEvent(e);
    if (mode === "crop" && drag) {
      setDrag({ ...drag, x1: fx, y1: fy });
      return;
    }
    if (mode === "pick") {
      const rgb = sampleAt(source, Math.floor(fx * nw), Math.floor(fy * nh), sampleSize);
      setHover({ fx, fy, rgb });
    }
  }

  function handleDown(e: React.MouseEvent) {
    if (mode !== "crop") return;
    const { fx, fy } = fracFromEvent(e);
    setDrag({ x0: fx, y0: fy, x1: fx, y1: fy });
  }

  function handleUp() {
    if (mode === "crop" && drag) {
      const x = Math.min(drag.x0, drag.x1);
      const y = Math.min(drag.y0, drag.y1);
      const w = Math.abs(drag.x1 - drag.x0);
      const h = Math.abs(drag.y1 - drag.y0);
      setDrag(null);
      if (w > 0.02 && h > 0.02) onCrop({ x, y, w, h });
    }
  }

  function handleClick() {
    if (mode === "pick" && hover) onPick(hover.rgb);
  }

  // Draw the magnifier loupe whenever the hovered point changes.
  useEffect(() => {
    if (mode !== "pick" || !hover || !loupeRef.current) return;
    const ctx = loupeRef.current.getContext("2d")!;
    const cx = Math.floor(hover.fx * nw);
    const cy = Math.floor(hover.fy * nh);
    const span = Math.round(LOUPE / ZOOM);
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, LOUPE, LOUPE);
    ctx.drawImage(source, cx - span / 2, cy - span / 2, span, span, 0, 0, LOUPE, LOUPE);
    // crosshair
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 1;
    const c = LOUPE / 2;
    ctx.strokeRect(c - ZOOM / 2, c - ZOOM / 2, ZOOM, ZOOM);
    ctx.strokeStyle = "rgba(0,0,0,0.5)";
    ctx.strokeRect(c - ZOOM / 2 - 1, c - ZOOM / 2 - 1, ZOOM + 2, ZOOM + 2);
  }, [hover, mode, nw, nh, source]);

  const dragRect = drag
    ? {
        left: `${Math.min(drag.x0, drag.x1) * 100}%`,
        top: `${Math.min(drag.y0, drag.y1) * 100}%`,
        width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
        height: `${Math.abs(drag.y1 - drag.y0) * 100}%`,
      }
    : null;

  const cropStyle = crop
    ? { left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }
    : null;

  const hex = hover ? rgbToHex(hover.rgb[0], hover.rgb[1], hover.rgb[2]) : "";
  const flipDown = hover ? hover.fy < 0.32 : false;

  return (
    <div className={`stage stage--${mode}`} onMouseUp={handleUp}>
      <div
        ref={wrapRef}
        className="canvas-wrap"
        onMouseMove={handleMove}
        onMouseDown={handleDown}
        onMouseLeave={() => setHover(null)}
        onClick={handleClick}
      >
        <div className="canvas-frame">
          <img src={imageURL} alt="source" draggable={false} />
          {cropStyle && !drag && <div className="crop-rect crop-rect--active" style={cropStyle} />}
          {dragRect && <div className="crop-rect crop-rect--drawing" style={dragRect} />}
        </div>

        {mode === "pick" && hover && (
          <div
            className={`loupe ${flipDown ? "loupe--down" : ""}`}
            style={{ left: `${hover.fx * 100}%`, top: `${hover.fy * 100}%` }}
          >
            <canvas ref={loupeRef} width={LOUPE} height={LOUPE} />
            <div
              className="loupe__readout"
              style={{ background: hex, color: readableInk(hover.rgb[0], hover.rgb[1], hover.rgb[2]) }}
            >
              {hex}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
