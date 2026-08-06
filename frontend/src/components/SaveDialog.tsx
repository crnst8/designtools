import { useEffect, useRef, useState } from "react";

interface Props {
  defaultName: string;
  saving: boolean;
  onSave: (name: string, tags: string[]) => void;
  onClose: () => void;
}

export default function SaveDialog({ defaultName, saving, onSave, onClose }: Props) {
  const [name, setName] = useState(defaultName);
  const [tagText, setTagText] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
    nameRef.current?.select();
  }, []);

  function commitTag() {
    const parts = tagText
      .split(",")
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean);
    if (parts.length) {
      setTags((prev) => [...new Set([...prev, ...parts])].slice(0, 24));
      setTagText("");
    }
  }

  function submit() {
    const finalTags = [...tags];
    const trailing = tagText.trim().toLowerCase();
    if (trailing) finalTags.push(trailing);
    onSave(name.trim() || defaultName, [...new Set(finalTags)]);
  }

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal" onMouseDown={(e) => e.stopPropagation()}>
        <h2 className="modal__title">Save palette</h2>

        <label className="field">
          <span>Name</span>
          <input
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submit()}
            placeholder="Untitled palette"
          />
        </label>

        <label className="field">
          <span>Tags</span>
          <input
            value={tagText}
            onChange={(e) => setTagText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                commitTag();
              }
            }}
            placeholder="brand, warm, autumn — Enter to add"
          />
        </label>

        {tags.length > 0 && (
          <div className="chips">
            {tags.map((t) => (
              <button key={t} className="chip chip--removable" onClick={() => setTags(tags.filter((x) => x !== t))}>
                {t} <span>×</span>
              </button>
            ))}
          </div>
        )}

        <div className="modal__actions">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn--primary" onClick={submit} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>
    </div>
  );
}
