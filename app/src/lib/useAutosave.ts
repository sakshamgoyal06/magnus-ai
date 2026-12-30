import { useEffect, useReducer, useRef } from "react";
import { AppState } from "react-native";
import { Autosave, type Words } from "./autosave";

/**
 * Boxes that save themselves. `stored` is what's saved now and `save` keeps a change: use saveText() from sync.ts in it,
 * so the words are on the phone before the page is gone, with or without a signal. `done` runs once after writing ends:
 * refresh the rest of the app there, not on every pause.
 *
 *   const words = useAutosave({ notes: item.notes ?? "" }, (p) => saveText(`/v1/items/${id}`, { notes: p.notes || null }));
 *   <Field {...words.box("notes")} hint={words.hint} />
 */
export function useAutosave<T extends Words>(stored: T, save: (patch: Partial<T>) => unknown, done?: () => void) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const now = useRef({ save, done });
  now.current = { save, done };
  const ref = useRef<Autosave<T> | null>(null);
  const a = ref.current ??= new Autosave<T>({ save: (p) => now.current.save(p), done: () => now.current.done?.(), changed: redraw });

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => { if (s !== "active") void a.flush(); });
    return () => { sub.remove(); void a.leave(); };
  }, [a]);

  const value = { ...stored, ...a.typed } as T;
  return {
    value,
    set: (patch: Partial<T>) => a.set(patch),
    box: <K extends keyof T & string>(k: K) => ({
      value: value[k] as string,
      onChangeText: (v: string) => a.set({ [k]: v } as unknown as Partial<T>),
      onFocus: () => a.focus(k),
      onBlur: () => a.blur(k),
    }),
    /** Save now. Await it before another change to the same thing. */
    flush: () => a.flush(),
    hint: a.state === "saving" ? "Saving…" : a.state === "saved" ? "Saved" : "Saves as you write",
  };
}
