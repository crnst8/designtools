import { useCallback, useEffect, useRef, useState } from "react";
import ImageStage, { type Mode } from "../components/ImageStage";
import Toolbar from "../components/Toolbar";
import PalettePanel from "../components/PalettePanel";
import SaveDialog from "../components/SaveDialog";
import { copyText, type Toast } from "../hooks";
import { extractAsync } from "../lib/paletteWorker";
import { loadImage, toCanvas, toImageData, makeThumb, type Rect } from "../lib/image";
import { rgbToHex, colorName, type RGB } from "../lib/color";
import type { Palette, Swatch as SwatchT } from "../lib/extract";
import { api, type FontRef } from "../lib/api";
import type { ImageHandoff, PaletteHandoff } from "../lib/handoff";

interface Loaded {
  url: string;
  canvas: HTMLCanvasElement;
  name: string;
  /** Set when the image came from the web rather than a local file. */
  sourceUrl?: string;
}

interface Props {
  active: boolean;
    /** Board hand-offs never reach here; App routes them to the board. */
  handoff: ImageHandoff | PaletteHandoff | null;
  onConsumed: () => void;
  onSaved: () => void;
  push: (msg: string, tone?: Toast["tone"], swatch?: string) => void;
}

const MAX_SAMPLE_DIM = 256;

function baseName(file: string): string {
  return file.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || "Untitled palette";
}

function pickedSwatch(rgb: RGB): SwatchT {
  return {
    hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
    rgb,
    population: 0,
    ratio: 0,
    name: colorName(rgb[0], rgb[1], rgb[2]),
  };
}

export default function PalettePage({ active, handoff, onConsumed, onSaved, push }: Props) {
  const [img, setImg] = useState<Loaded | null>(null);
  const [name, setName] = useState("Untitled palette");
  const [palette, setPalette] = useState<Palette | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<Mode>("pick");
  const [sampleSize, setSampleSize] = useState(1);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [picked, setPicked] = useState<SwatchT[]>([]);
  const [dragOver, setDragOver] = useState(false);

  const [saveOpen, setSaveOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Carried through from a site extraction so a saved palette keeps its origin.
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [fonts, setFonts] = useState<FontRef[]>([]);
  const [thumbOverride, setThumbOverride] = useState<string | null>(null);

  const fileRef = useRef<HTMLInputElement>(null);
  const imgRef = useRef<Loaded | null>(null);
  imgRef.current = img;

  // ---- extraction ----------------------------------------------------------
  const extract = useCallback(
    async (canvas: HTMLCanvasElement, region: Rect | null) => {
      setBusy(true);
      const native: Rect | undefined = region
        ? {
            x: Math.floor(region.x * canvas.width),
            y: Math.floor(region.y * canvas.height),
            w: Math.max(1, Math.ceil(region.w * canvas.width)),
            h: Math.max(1, Math.ceil(region.h * canvas.height)),
          }
        : undefined;
      const data = toImageData(canvas, MAX_SAMPLE_DIM, native);
      const p = await extractAsync(data);
      setPalette(p);
      setBusy(false);
    },
    []
  );

  /** Load a URL (blob: or proxied http:) into the stage and extract from it. */
  const adopt = useCallback(
    async (url: string, label: string, remoteUrl?: string) => {
      const el = await loadImage(url);
      const canvas = toCanvas(el);
      // Only object URLs need releasing; proxied http URLs are plain requests.
      const prev = imgRef.current;
      if (prev?.url.startsWith("blob:")) URL.revokeObjectURL(prev.url);
      setImg({ url, canvas, name: label, sourceUrl: remoteUrl });
      setName(baseName(label));
      setCrop(null);
      setPicked([]);
      setMode("pick");
      setSourceUrl(remoteUrl ?? null);
      setFonts([]);
      setThumbOverride(null);
      await extract(canvas, null);
    },
    [extract]
  );

  const loadFile = useCallback(
    async (file: File | Blob, label?: string) => {
      if (file.type && !file.type.startsWith("image/")) {
        push("That doesn't look like an image", "err");
        return;
      }
      try {
        const nm = label ?? (file instanceof File ? file.name : "Pasted image");
        await adopt(URL.createObjectURL(file), nm);
      } catch {
        push("Could not load that image", "err");
      }
    },
    [adopt, push]
  );

  // ---- hand-offs from the other tools --------------------------------------
  useEffect(() => {
    if (!handoff) return;
    let cancelled = false;

    (async () => {
      if (handoff.kind === "image") {
        setBusy(true);
        try {
          await adopt(handoff.src, handoff.name, handoff.sourceUrl);
        } catch {
          if (!cancelled) push("Could not load that image", "err");
        } finally {
          if (!cancelled) setBusy(false);
        }
      } else {
        // A palette with no image: show the swatches, drop any stale canvas.
        const prev = imgRef.current;
        if (prev?.url.startsWith("blob:")) URL.revokeObjectURL(prev.url);
        setImg(null);
        setCrop(null);
        setPicked([]);
        setPalette({ primary: handoff.primary, secondary: handoff.secondary, sampled: 0 });
        setName(handoff.name);
        setSourceUrl(handoff.sourceUrl ?? null);
        setFonts(handoff.fonts ?? []);
        setThumbOverride(handoff.thumb ?? null);
      }
      if (!cancelled) onConsumed();
    })();

    return () => {
      cancelled = true;
    };
  }, [handoff, adopt, onConsumed, push]);

  // ---- interactions --------------------------------------------------------
  const onPick = useCallback(
    (rgb: RGB) => {
      const s = pickedSwatch(rgb);
      setPicked((prev) => (prev.some((p) => p.hex === s.hex) ? prev : [s, ...prev].slice(0, 16)));
      copyText(s.hex);
      push(`${s.hex} copied`, "ok", s.hex);
    },
    [push]
  );

  const onCrop = useCallback(
    (rect: Rect) => {
      setCrop(rect);
      setMode("pick");
      if (img) extract(img.canvas, rect);
    },
    [img, extract]
  );

  const resetCrop = useCallback(() => {
    setCrop(null);
    if (img) extract(img.canvas, null);
  }, [img, extract]);

  const copyHex = useCallback(
    (hex: string) => {
      copyText(hex);
      push(`${hex} copied`, "ok", hex);
    },
    [push]
  );

  const copyAll = useCallback(() => {
    const all = [...picked, ...(palette?.primary ?? []), ...(palette?.secondary ?? [])];
    const seen = new Set<string>();
    const hexes = all.filter((s) => !seen.has(s.hex) && seen.add(s.hex)).map((s) => s.hex);
    if (!hexes.length) return;
    copyText(hexes.join("\n"));
    push(`${hexes.length} hex codes copied`, "ok");
  }, [picked, palette, push]);

  // Warm the extraction worker on mount so the first real drop is instant.
  useEffect(() => {
    try {
      extractAsync(new ImageData(1, 1));
    } catch {
      /* ImageData unavailable — sync fallback handles it */
    }
  }, []);

  const doSave = useCallback(
    async (saveName: string, saveTags: string[]) => {
      setSaving(true);
      try {
        const seen = new Set<string>();
        const primary: SwatchT[] = [];
        for (const s of [...picked, ...(palette?.primary ?? [])]) {
          if (seen.has(s.hex)) continue;
          seen.add(s.hex);
          primary.push(s);
        }
        const secondary = (palette?.secondary ?? []).filter((s) => !seen.has(s.hex));
        await api.save({
          name: saveName,
          tags: saveTags,
          sourceName: img?.name ?? null,
          sourceUrl,
          thumb: img ? makeThumb(img.canvas) : thumbOverride,
          primary,
          secondary,
          fonts,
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
    [picked, palette, img, sourceUrl, fonts, thumbOverride, push, onSaved]
  );

  // ---- window: drag/drop, paste, keyboard (only while this tab is showing) ---
  useEffect(() => {
    if (!active) return;
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      setDragOver(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragOver(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      setDragOver(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) loadFile(file);
    };
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith("image/"));
      const file = item?.getAsFile();
      if (file) {
        e.preventDefault();
        loadFile(file, "Pasted image");
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("paste", onPaste);
      setDragOver(false);
    };
  }, [active, loadFile]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (palette) setSaveOpen(true);
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      switch (e.key.toLowerCase()) {
        case "i": setMode("pick"); break;
        case "c": setMode("crop"); break;
        case "escape":
          if (saveOpen) setSaveOpen(false);
          else if (crop) resetCrop();
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, palette, saveOpen, crop, resetCrop]);

  return (
    <main className={`page ${active ? "" : "page--hidden"} ${dragOver ? "is-dragover" : ""}`}>
      <div className="workspace">
        <section className="stage-col">
          {img ? (
            <>
              <Toolbar
                mode={mode}
                sampleSize={sampleSize}
                hasCrop={!!crop}
                sourceName={img.name}
                onMode={setMode}
                onSample={setSampleSize}
                onResetCrop={resetCrop}
                onReplace={() => fileRef.current?.click()}
              />
              <ImageStage
                imageURL={img.url}
                source={img.canvas}
                mode={mode}
                sampleSize={sampleSize}
                crop={crop}
                onPick={onPick}
                onCrop={onCrop}
              />
              {busy && <div className="busy-pill">extracting…</div>}
            </>
          ) : palette ? (
            <div className="palette-only">
              <div className="palette-only__card">
                {thumbOverride && <img src={thumbOverride} alt="" className="palette-only__shot" />}
                <h1>{name}</h1>
                {sourceUrl ? (
                  <p>
                    from{" "}
                    <a href={sourceUrl} target="_blank" rel="noreferrer noopener">
                      {sourceUrl}
                    </a>
                  </p>
                ) : (
                  <p>Loaded palette — no source image.</p>
                )}
                <button className="btn" onClick={() => fileRef.current?.click()}>
                  Open an image
                </button>
              </div>
            </div>
          ) : (
            <div className="dropzone" onClick={() => fileRef.current?.click()}>
              <div className="dropzone__art" aria-hidden>
                <span style={{ background: "#ff5470" }} />
                <span style={{ background: "#ffd166" }} />
                <span style={{ background: "#00d9c0" }} />
                <span style={{ background: "#5b8cff" }} />
              </div>
              <h1>Drop an image to extract its palette</h1>
              <p>
                Drag &amp; drop,{" "}
                <button className="link" onClick={(e) => { e.stopPropagation(); fileRef.current?.click(); }}>
                  browse
                </button>
                , or paste from clipboard
                <kbd>⌘V</kbd>
              </p>
              <p className="dropzone__hint">
                Then eyedrop exact colours, crop a region, save &amp; export to Photoshop.
              </p>
            </div>
          )}
        </section>

        <PalettePanel
          palette={palette}
          picked={picked}
          busy={busy}
          name={name}
          onCopy={copyHex}
          onRemovePick={(i) => setPicked((p) => p.filter((_, idx) => idx !== i))}
          onClearPicks={() => setPicked([])}
          onCopyAll={copyAll}
          onSave={() => setSaveOpen(true)}
          onToast={push}
        />
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) loadFile(f);
          e.target.value = "";
        }}
      />

      {saveOpen && (
        <SaveDialog defaultName={name} saving={saving} onSave={doSave} onClose={() => setSaveOpen(false)} />
      )}

      {dragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay__inner">Drop image to extract</div>
        </div>
      )}
    </main>
  );
}
