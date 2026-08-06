import { useCallback, useEffect, useRef, useState } from "react";

export interface Toast {
  id: number;
  msg: string;
  tone: "ok" | "err" | "info";
  swatch?: string;
}

let toastSeq = 0;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  const dismiss = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
    const tm = timers.current.get(id);
    if (tm) clearTimeout(tm);
    timers.current.delete(id);
  }, []);

  const push = useCallback(
    (msg: string, tone: Toast["tone"] = "info", swatch?: string) => {
      const id = ++toastSeq;
      setToasts((t) => [...t.slice(-3), { id, msg, tone, swatch }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), 1900)
      );
    },
    [dismiss]
  );

  useEffect(() => () => timers.current.forEach((t) => clearTimeout(t)), []);

  return { toasts, push, dismiss };
}

/** Copy text to clipboard with a graceful fallback. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      return true;
    } catch {
      return false;
    }
  }
}
