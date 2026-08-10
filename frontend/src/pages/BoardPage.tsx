// Moodboard.
//
// Three ways in, all of them meant to be one gesture: paste (⌘V anywhere), drop,
// or type a URL. Everything lands optimistically — a dropped image is on the
// board before the request leaves, and a page screenshot appears as a live card
// that resolves itself a few seconds later.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import BoardCard from "../components/BoardCard";
import Lightbox from "../components/Lightbox";
import type { Toast } from "../hooks";
import {
  api,
  blobUrl,
  type Board,
  type BoardItem,
  type BoardSummary,
  type NewBoardItem,
  type SiteSwatch,
} from "../lib/api";
import { classifyUrl, isImageFile, prepareDataTransfer, prepareFiles } from "../lib/board";
import { hostOf, type BoardHandoff, type Handoff, type Tab } from "../lib/handoff";

interface Props {
  active: boolean;
  handoff: BoardHandoff | null;
  onConsumed: () => void;
  onSend: (to: Tab, payload?: Handoff) => void;
  push: (msg: string, tone?: Toast["tone"], swatch?: string) => void;
}

/** How often to re-check a board that still has screenshots in flight. */
const POLL_MS = 1500;

let tmpSeq = 0;

/** A card to show while the real row is still being written. */
function optimistic(input: NewBoardItem, boardId: string): BoardItem {
  return {
    id: `tmp-${++tmpSeq}`,
    board_id: boardId,
    kind: input.url ? "shot" : input.note && !input.dataUrl ? "note" : "image",
    status: "capturing",
    title: input.title ?? (input.url ? hostOf(input.url) : null),
    note: input.note ?? null,
    tags: [],
    source_url: input.sourceUrl ?? input.url ?? input.imageUrl ?? null,
    blob: null,
    mime: null,
    bytes: 0,
    width: input.width ?? 0,
    height: input.height ?? 0,
    thumb: input.thumb ?? null,
    colors: input.colors ?? [],
    error: null,
    position: Number.MAX_SAFE_INTEGER,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

export default function BoardPage({ active, handoff, onConsumed, onSend, push }: Props) {
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [pending, setPending] = useState<BoardItem[]>([]);
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [palette, setPalette] = useState<{ primary: SiteSwatch[]; secondary: SiteSwatch[] } | null>(null);
  const [canCapture, setCanCapture] = useState(true);
  const [renaming, setRenaming] = useState(false);

  const fileRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const dragItem = useRef<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const items = useMemo(() => [...(board?.items ?? []), ...pending], [board, pending]);

  // ------------------------------------------------------------- loading ----

  const refreshBoards = useCallback(async (): Promise<BoardSummary[]> => {
    const list = await api.boards();
    setBoards(list);
    return list;
  }, []);

  const loadBoard = useCallback(async (id: string) => {
    const full = await api.board(id);
    setBoard(full);
    setPalette(null);
    return full;
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [list, caps] = await Promise.all([api.boards(), api.boardCapabilities()]);
        if (cancelled) return;
        setCanCapture(caps.capture);
        setBoards(list);
        // A board tool with no board is a dead end; make the first one silently.
        const first = list[0] ?? (await api.createBoard({ name: "Moodboard" }));
        if (cancelled) return;
        if (!list.length) setBoards(await api.boards());
        setBoardId(first.id);
        setBoard(await api.board(first.id));
      } catch {
        push("Backend offline — boards need the API", "err");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [push]);

  // Screenshots finish after the request that started them. Poll until they do —
  // deliberately not gated on `active`, so a capture survives a tab switch.
  const capturing = items.some((i) => i.status === "capturing" && !i.id.startsWith("tmp-"));
  useEffect(() => {
    if (!capturing || !boardId) return;
    const t = setInterval(() => {
      loadBoard(boardId).catch(() => {});
    }, POLL_MS);
    return () => clearInterval(t);
  }, [capturing, boardId, loadBoard]);

  // -------------------------------------------------------------- adding ----

  const add = useCallback(
    async (inputs: NewBoardItem[]) => {
      if (!inputs.length || !boardId) return;
      const ghosts = inputs.map((i) => optimistic(i, boardId));
      setPending((p) => [...p, ...ghosts]);
      try {
        await api.addBoardItems(boardId, inputs);
        await loadBoard(boardId);
        refreshBoards().catch(() => {});
        const shots = inputs.filter((i) => i.url).length;
        push(
          shots
            ? `Capturing ${shots} page${shots === 1 ? "" : "s"}…`
            : `Added ${inputs.length} item${inputs.length === 1 ? "" : "s"}`,
          "ok"
        );
      } catch (e) {
        push(e instanceof Error ? e.message : "Could not add that", "err");
      } finally {
        const ids = new Set(ghosts.map((g) => g.id));
        setPending((p) => p.filter((g) => !ids.has(g.id)));
      }
    },
    [boardId, loadBoard, refreshBoards, push]
  );

  const addFiles = useCallback(
    async (files: File[]) => {
      const usable = files.filter(isImageFile);
      if (!usable.length) return;
      try {
        await add(await prepareFiles(usable));
      } catch {
        push("Could not read those files", "err");
      }
    },
    [add, push]
  );

  const submitUrl = useCallback(() => {
    const classified = classifyUrl(url);
    if (!classified) {
      push("That doesn’t look like a URL", "err");
      return;
    }
    setUrl("");
    add([classified]);
  }, [url, add, push]);

  // Paste and drop are the primary inputs, so they listen at the window. Gated on
  // `active` because all four pages stay mounted.
  useEffect(() => {
    if (!active || !boardId) return;
    const onPaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      // Let the URL field handle its own paste; everything else is board input.
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (!e.clipboardData) return;
      prepareDataTransfer(e.clipboardData).then((prepared) => {
        if (prepared.length) add(prepared);
      });
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [active, boardId, add]);

  useEffect(() => {
    if (!active) return;
    const over = (e: DragEvent) => {
      // A card being reordered carries no files; don't flash the import overlay.
      if (dragItem.current) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (e.relatedTarget === null) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      setDragging(false);
      if (dragItem.current || !e.dataTransfer) return;
      e.preventDefault();
      prepareDataTransfer(e.dataTransfer).then((prepared) => {
        if (prepared.length) add(prepared);
        else push("Nothing usable in that drop", "info");
      });
    };
    // A reorder that ends on empty space must not leave the drag latched on.
    const end = () => {
      dragItem.current = null;
      setDragOverId(null);
      setDragging(false);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", end);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", end);
    };
  }, [active, add, push]);

  // Another tool throwing references over: Images sends URLs, Extract sends a page.
  useEffect(() => {
    if (!handoff) return;
    onConsumed();
    add(handoff.items);
  }, [handoff, onConsumed, add]);

  useEffect(() => {
    if (active && !loading && !items.length) urlRef.current?.focus();
  }, [active, loading, items.length]);

  // ------------------------------------------------------------- mutating ----

  const removeItem = useCallback(
    async (item: BoardItem) => {
      if (!boardId) return;
      setBoard((b) => (b ? { ...b, items: b.items.filter((i) => i.id !== item.id) } : b));
      try {
        await api.removeBoardItem(boardId, item.id);
        refreshBoards().catch(() => {});
      } catch {
        push("Could not remove that", "err");
        loadBoard(boardId).catch(() => {});
      }
    },
    [boardId, loadBoard, refreshBoards, push]
  );

  const commitReorder = useCallback(() => {
    const from = dragItem.current;
    dragItem.current = null;
    const to = dragOverId;
    setDragOverId(null);
    if (!from || !to || from === to || !board || !boardId) return;

    const list = [...board.items];
    const fromIdx = list.findIndex((i) => i.id === from);
    const toIdx = list.findIndex((i) => i.id === to);
    if (fromIdx < 0 || toIdx < 0) return;
    list.splice(toIdx, 0, ...list.splice(fromIdx, 1));
    setBoard({ ...board, items: list });
    api.reorderBoard(boardId, list.map((i) => i.id)).catch(() => push("Reorder failed", "err"));
  }, [board, boardId, dragOverId, push]);

  const newBoard = useCallback(async () => {
    const name = window.prompt("Name the board", "Moodboard");
    if (!name) return;
    try {
      const created = await api.createBoard({ name });
      await refreshBoards();
      setBoardId(created.id);
      setBoard({ ...created, items: [] });
      push(`Created "${created.name}"`, "ok");
    } catch {
      push("Could not create that board", "err");
    }
  }, [refreshBoards, push]);

  const rename = useCallback(
    async (name: string) => {
      setRenaming(false);
      if (!boardId || !board || !name.trim() || name === board.name) return;
      setBoard({ ...board, name });
      try {
        await api.updateBoard(boardId, { name });
        refreshBoards().catch(() => {});
      } catch {
        push("Rename failed", "err");
      }
    },
    [board, boardId, refreshBoards, push]
  );

  const deleteBoard = useCallback(async () => {
    if (!board || !boardId) return;
    if (!window.confirm(`Delete "${board.name}" and its ${board.items.length} items?`)) return;
    try {
      await api.removeBoard(boardId);
      const list = await refreshBoards();
      const next = list[0] ?? (await api.createBoard({ name: "Moodboard" }));
      setBoardId(next.id);
      setBoard(await api.board(next.id));
      push("Board deleted", "info");
    } catch {
      push("Could not delete that board", "err");
    }
  }, [board, boardId, refreshBoards, push]);

  const switchBoard = useCallback(
    async (id: string) => {
      setBoardId(id);
      setPending([]);
      try {
        await loadBoard(id);
      } catch {
        push("Could not open that board", "err");
      }
    },
    [loadBoard, push]
  );

  // -------------------------------------------------------------- outputs ----

  const buildPalette = useCallback(async () => {
    if (!boardId) return;
    try {
      const p = await api.boardPalette(boardId);
      setPalette(p);
      if (!p.primary.length) push("No colours on this board yet", "info");
    } catch {
      push("Could not build a palette", "err");
    }
  }, [boardId, push]);

  const sendPaletteToTool = useCallback(() => {
    if (!palette || !board) return;
    onSend("palette", {
      kind: "palette",
      name: board.name,
      primary: palette.primary,
      secondary: palette.secondary,
      thumb: board.items.find((i) => i.thumb)?.thumb ?? null,
    });
  }, [palette, board, onSend]);

  const openInPalette = useCallback(
    (item: BoardItem) => {
      if (!item.blob) return;
      setLightbox(null);
      onSend("palette", {
        kind: "image",
        src: blobUrl(item.blob),
        name: item.title ?? "board image",
        sourceUrl: item.source_url ?? undefined,
      });
    },
    [onSend]
  );

  const download = useCallback(async () => {
    if (!boardId || !board) return;
    try {
      await api.bundleBoard(boardId, board.name);
      push("Downloading board…", "ok");
    } catch (e) {
      push(e instanceof Error ? e.message : "Download failed", "err");
    }
  }, [boardId, board, push]);

  const lightboxItem = items.find((i) => i.id === lightbox) ?? null;
  const stepLightbox = useCallback(
    (delta: number) => {
      const viewable = items.filter((i) => i.blob);
      const idx = viewable.findIndex((i) => i.id === lightbox);
      if (idx < 0 || !viewable.length) return;
      setLightbox(viewable[(idx + delta + viewable.length) % viewable.length].id);
    },
    [items, lightbox]
  );

  // ---------------------------------------------------------------- render ----

  return (
    <main className={`page ${active ? "" : "page--hidden"}`}>
      <div className="urlbar">
        <form
          className="urlbar__form"
          onSubmit={(e) => {
            e.preventDefault();
            submitUrl();
          }}
        >
          <input
            ref={urlRef}
            className="urlbar__input"
            type="text"
            inputMode="url"
            spellCheck={false}
            placeholder="Paste a screenshot, drop images, or type a URL to capture the page"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button className="btn" type="button" onClick={() => fileRef.current?.click()}>
            Upload
          </button>
          <button className="btn btn--primary" type="submit" disabled={!url.trim()}>
            Add
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              addFiles(Array.from(e.target.files ?? []));
              e.target.value = "";
            }}
          />
        </form>

        <div className="urlbar__opts">
          <label className="opt">
            <span>Board</span>
            <select value={boardId ?? ""} onChange={(e) => switchBoard(e.target.value)}>
              {boards.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.item_count})
                </option>
              ))}
            </select>
          </label>
          <button className="btn btn--ghost" onClick={newBoard}>
            New board
          </button>
        </div>
      </div>

      {!canCapture && (
        <div className="banner banner--warn">
          Chrome isn’t available, so page URLs can’t be screenshotted. Pasting and uploading images
          still work.
        </div>
      )}

      {board && (
        <div className="resultbar">
          <div className="resultbar__meta">
            {renaming ? (
              <input
                className="board__rename"
                autoFocus
                defaultValue={board.name}
                onBlur={(e) => rename(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setRenaming(false);
                }}
              />
            ) : (
              <button className="board__name" onClick={() => setRenaming(true)} title="Rename">
                {board.name}
              </button>
            )}
            <span className="dot">·</span>
            <strong>{items.length}</strong> item{items.length === 1 ? "" : "s"}
            {capturing && <span className="pill pill--warn">capturing…</span>}
          </div>
          <div className="resultbar__actions">
            <button className="btn btn--ghost" onClick={buildPalette} disabled={!items.length}>
              Board palette
            </button>
            <button className="btn btn--ghost" onClick={download} disabled={!items.length}>
              Download .zip
            </button>
            <button className="btn btn--ghost" onClick={deleteBoard}>
              Delete board
            </button>
          </div>
        </div>
      )}

      {palette && palette.primary.length > 0 && (
        <div className="board-palette">
          <div className="board-palette__swatches">
            {[...palette.primary, ...palette.secondary].map((c) => (
              <button
                key={c.hex}
                className="board-palette__chip"
                style={{ background: c.hex }}
                title={`${c.name} ${c.hex}`}
                onClick={() => {
                  navigator.clipboard?.writeText(c.hex);
                  push(`Copied ${c.hex}`, "ok", c.hex);
                }}
              />
            ))}
          </div>
          <button className="btn btn--ghost" onClick={sendPaletteToTool}>
            Open in Palette
          </button>
          <button className="icon-btn icon-btn--sm" onClick={() => setPalette(null)} title="Hide">
            ✕
          </button>
        </div>
      )}

      <div className="page__scroll">
        {loading && <div className="placeholder">Loading boards…</div>}

        {!loading && !items.length && (
          <div className="empty-state">
            <div className="empty-state__art" aria-hidden>
              <span /><span /><span /><span /><span /><span />
            </div>
            <h1>Collect references, fast</h1>
            <p>
              Hit <kbd>⌘V</kbd> to drop in a screenshot, drag images straight onto this page, or
              paste a URL and get a full-page capture with its colours pulled out.
            </p>
            <p className="empty-state__hint">
              Everything here is readable by agents over MCP — boards, items and palettes.
            </p>
          </div>
        )}

        {items.length > 0 && (
          <div className="bgrid">
            {items.map((item) => (
              <BoardCard
                key={item.id}
                item={item}
                pending={item.id.startsWith("tmp-")}
                isDropTarget={dragOverId === item.id}
                onOpen={(i) => setLightbox(i.id)}
                onPalette={openInPalette}
                onDelete={removeItem}
                onDragStart={(i) => {
                  dragItem.current = i.id;
                }}
                onDragOver={(i) => setDragOverId(i.id)}
                onDrop={commitReorder}
              />
            ))}
          </div>
        )}
      </div>

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-overlay__inner">Drop to add to {board?.name ?? "the board"}</div>
        </div>
      )}

      {lightboxItem && (
        <Lightbox
          item={lightboxItem}
          onClose={() => setLightbox(null)}
          onStep={stepLightbox}
          onPalette={openInPalette}
        />
      )}
    </main>
  );
}
