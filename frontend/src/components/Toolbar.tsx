import type { Mode } from "./ImageStage";

interface Props {
  mode: Mode;
  sampleSize: number;
  hasCrop: boolean;
  sourceName: string;
  onMode: (m: Mode) => void;
  onSample: (n: number) => void;
  onResetCrop: () => void;
  onReplace: () => void;
}

const SAMPLES = [1, 3, 5];

export default function Toolbar({
  mode,
  sampleSize,
  hasCrop,
  sourceName,
  onMode,
  onSample,
  onResetCrop,
  onReplace,
}: Props) {
  return (
    <div className="toolbar">
      <div className="segmented" role="tablist">
        <button className={mode === "pick" ? "is-active" : ""} onClick={() => onMode("pick")} title="Eyedropper (I)">
          <span className="ico">⊙</span> Pick
        </button>
        <button className={mode === "crop" ? "is-active" : ""} onClick={() => onMode("crop")} title="Crop region (C)">
          <span className="ico">⌗</span> Crop
        </button>
      </div>

      {mode === "pick" && (
        <label className="sample">
          sample
          <select value={sampleSize} onChange={(e) => onSample(Number(e.target.value))}>
            {SAMPLES.map((s) => (
              <option key={s} value={s}>{s}×{s}</option>
            ))}
          </select>
        </label>
      )}

      {hasCrop && (
        <button className="btn btn--ghost" onClick={onResetCrop} title="Extract from the whole image again">
          ↺ Full image
        </button>
      )}

      <div className="toolbar__spacer" />
      <span className="toolbar__name" title={sourceName}>{sourceName}</span>
      <button className="btn btn--ghost" onClick={onReplace} title="Load a different image">Replace</button>
    </div>
  );
}
