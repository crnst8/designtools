import Swatch from "./Swatch";
import ExportMenu from "./ExportMenu";
import type { Palette, Swatch as SwatchT } from "../lib/extract";
import type { NamedColor } from "../lib/export";

interface Props {
  palette: Palette | null;
  picked: SwatchT[];
  busy: boolean;
  name: string;
  onCopy: (hex: string) => void;
  onRemovePick: (index: number) => void;
  onClearPicks: () => void;
  onCopyAll: () => void;
  onSave: () => void;
  onToast: (msg: string, tone?: "ok" | "err" | "info") => void;
}

function toNamed(s: SwatchT): NamedColor {
  return { name: s.name, rgb: s.rgb, hex: s.hex };
}

export default function PalettePanel({
  palette,
  picked,
  busy,
  name,
  onCopy,
  onRemovePick,
  onClearPicks,
  onCopyAll,
  onSave,
  onToast,
}: Props) {
  const primary = palette?.primary ?? [];
  const secondary = palette?.secondary ?? [];

  // De-dupe by hex; picked colours lead since they're intentional.
  const seen = new Set<string>();
  const exportColors: NamedColor[] = [];
  for (const s of [...picked, ...primary, ...secondary]) {
    if (seen.has(s.hex)) continue;
    seen.add(s.hex);
    exportColors.push(toNamed(s));
  }

  const hasPalette = primary.length + secondary.length + picked.length > 0;

  return (
    <aside className={`panel ${busy ? "panel--busy" : ""}`}>
      <div className="panel__scroll">
        {picked.length > 0 && (
          <section className="group">
            <header className="group__head">
              <h2>Picked</h2>
              <button className="link" onClick={onClearPicks}>clear</button>
            </header>
            <div className="picks">
              {picked.map((s, i) => (
                <Swatch key={`${s.hex}-${i}`} swatch={s} variant="pick" onCopy={onCopy} onRemove={() => onRemovePick(i)} />
              ))}
            </div>
          </section>
        )}

        <section className="group">
          <header className="group__head">
            <h2>Primary</h2>
            <span className="group__sub">most prominent</span>
          </header>
          {primary.length ? (
            <div className="primaries">
              {primary.map((s, i) => (
                <Swatch key={`${s.hex}-${i}`} swatch={s} variant="primary" onCopy={onCopy} />
              ))}
            </div>
          ) : (
            <p className="empty-hint">Drop an image to extract its palette.</p>
          )}
        </section>

        {secondary.length > 0 && (
          <section className="group">
            <header className="group__head">
              <h2>Secondary</h2>
              <span className="group__sub">supporting tones</span>
            </header>
            <div className="secondaries">
              {secondary.map((s, i) => (
                <Swatch key={`${s.hex}-${i}`} swatch={s} variant="secondary" onCopy={onCopy} />
              ))}
            </div>
          </section>
        )}
      </div>

      {hasPalette && (
        <footer className="panel__actions">
          <button className="btn" onClick={onCopyAll}>Copy hex</button>
          <button className="btn" onClick={onSave}>Save…</button>
          <ExportMenu name={name} colors={exportColors} onToast={onToast} />
        </footer>
      )}
    </aside>
  );
}
