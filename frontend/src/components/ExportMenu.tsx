import { useEffect, useRef, useState } from "react";
import {
  encodeASE,
  encodeACO,
  encodeCSS,
  encodeJSON,
  encodeGPL,
  hexList,
  download,
  safeName,
  type NamedColor,
} from "../lib/export";
import { copyText } from "../hooks";

interface Props {
  name: string;
  colors: NamedColor[];
  onToast: (msg: string, tone?: "ok" | "err" | "info") => void;
}

type FormatKey = "ase" | "aco" | "css" | "json" | "gpl" | "hex";

interface Item {
  key: FormatKey;
  label: string;
  hint: string;
  run(): void;
}

const STORAGE_KEY = "palette-default-format";

function loadDefault(): FormatKey {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if ((v as FormatKey | null) && ["ase", "aco", "css", "json", "gpl", "hex"].includes(v!)) return v as FormatKey;
  } catch { /* noop */ }
  return "ase";
}

export default function ExportMenu({ name, colors, onToast }: Props) {
  const [open, setOpen] = useState(false);
  const [defaultKey, setDefaultKey] = useState<FormatKey>(loadDefault);
  const ref = useRef<HTMLDivElement>(null);
  const file = safeName(name);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, defaultKey); } catch { /* noop */ }
  }, [defaultKey]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const disabled = colors.length === 0;

  const items: Item[] = [
    {
      key: "ase",
      label: "Photoshop Library",
      hint: ".ase",
      run() {
        download(encodeASE(name || "Palette", colors), `${file}.ase`, "application/octet-stream");
        onToast("Exported Photoshop library (.ase)", "ok");
        setOpen(false);
      },
    },
    {
      key: "aco",
      label: "Color Swatches",
      hint: ".aco",
      run() {
        download(encodeACO(colors), `${file}.aco`, "application/octet-stream");
        onToast("Exported .aco", "ok");
        setOpen(false);
      },
    },
    {
      key: "css",
      label: "CSS variables",
      hint: ".css",
      async run() {
        await copyText(encodeCSS(name, colors));
        onToast("CSS copied to clipboard", "ok");
        setOpen(false);
      },
    },
    {
      key: "json",
      label: "JSON",
      hint: ".json",
      run() {
        download(encodeJSON(name, colors), `${file}.json`, "application/json");
        onToast("Exported .json", "ok");
        setOpen(false);
      },
    },
    {
      key: "gpl",
      label: "GIMP palette",
      hint: ".gpl",
      run() {
        download(encodeGPL(name, colors), `${file}.gpl`, "text/plain");
        onToast("Exported .gpl", "ok");
        setOpen(false);
      },
    },
    {
      key: "hex",
      label: "Copy all hex",
      hint: "⧉",
      async run() {
        await copyText(hexList(colors));
        onToast("Hex codes copied", "ok");
        setOpen(false);
      },
    },
  ];

  const def = items.find((i) => i.key === defaultKey) ?? items[0];

  return (
    <div className="export" ref={ref}>
      <button className="btn btn--primary" disabled={disabled} onClick={() => def.run()}>
        Export {def.hint}
      </button>
      <button className="btn btn--split" disabled={disabled} aria-label="more formats" onClick={() => setOpen((o) => !o)}>
        ▾
      </button>
      {open && (
        <div className="menu">
          <div className="menu__head">Format</div>
          {items.map((it) => (
            <button
              key={it.key}
              className="menu__item"
              onClick={() => {
                setDefaultKey(it.key);
                it.run();
              }}
            >
              <span>
                {it.key === defaultKey && <span className="menu__check">✓ </span>}
                {it.label}
              </span>
              <span className="menu__hint">{it.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
