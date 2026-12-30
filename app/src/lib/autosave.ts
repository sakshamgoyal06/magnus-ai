/**
 * Writing that keeps itself. What's typed is saved after a short pause, when the box is left, when the page closes and
 * when the app goes to the background, so there is never anything to tap. Plain code, no React: see useAutosave.
 */
export type Words = Record<string, string>;
export type SaveState = "idle" | "saving" | "saved";

export const PAUSE_MS = 800;

export class Autosave<T extends Words> {
  /** What's in the boxes. It wins over anything that arrives from the server until the box is left. */
  typed: Partial<T> = {};
  state: SaveState = "idle";
  private unsaved: Partial<T> = {};
  private timer: ReturnType<typeof setTimeout> | null = null;
  private last: Promise<void> = Promise.resolve();
  private running = 0;
  private focused: keyof T | null = null;
  private wrote = false;
  private opts: { save: (patch: Partial<T>) => unknown; changed?: () => void; done?: () => void; pause?: number };

  constructor(opts: { save: (patch: Partial<T>) => unknown; changed?: () => void; done?: () => void; pause?: number }) { this.opts = opts; }

  set(patch: Partial<T>) {
    this.typed = { ...this.typed, ...patch };
    this.unsaved = { ...this.unsaved, ...patch };
    this.state = "saving"; // never "Saved" beside words that aren't
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), this.opts.pause ?? PAUSE_MS);
    this.opts.changed?.();
  }

  focus(key: keyof T) { this.focused = key; }
  /** Left the box: save now, then let the page show what's stored. */
  blur(key: keyof T) {
    if (this.focused === key) this.focused = null;
    void this.leave();
  }

  /** Save what isn't saved yet. The save starts before this returns, so it's safe on the way out. */
  flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (!Object.keys(this.unsaved).length) return this.last;
    const patch = this.unsaved;
    this.unsaved = {};
    this.wrote = true;
    this.running++;
    this.state = "saving";
    let sent: unknown;
    try { sent = this.opts.save(patch); } catch (e) { sent = Promise.reject(e); }
    const before = this.last;
    this.last = Promise.resolve(sent).then(() => {}, () => {
      // Not kept: it counts as unsaved again, unless newer words took its place.
      this.unsaved = { ...patch, ...this.unsaved };
    }).then(() => before).then(() => {
      this.running--;
      if (!this.running) this.state = Object.keys(this.unsaved).length ? "idle" : "saved";
      this.opts.changed?.();
    });
    this.opts.changed?.();
    return this.last;
  }

  /** Leaving the box or the page: save, then tell the rest of the app once. */
  async leave() {
    await this.flush();
    if (this.running || Object.keys(this.unsaved).length) return;
    if (this.wrote) { this.wrote = false; this.opts.done?.(); }
    const kept = this.focused;
    this.typed = kept != null && kept in this.typed ? { [kept]: this.typed[kept] } as Partial<T> : {};
    this.opts.changed?.();
  }
}

/** Text on its way to the server. `key` says whose words they are: one key is always sent in order, newest words last. */
export interface TextOp { key: string; method: "PATCH" | "PUT"; path: string; json: Record<string, unknown> }

/** Newer words take the place of older ones still waiting; other boxes on the same page come along. */
export function mergeText(waiting: TextOp[], next: TextOp): TextOp {
  return { ...next, json: Object.assign({}, ...waiting.filter((w) => w.key === next.key).map((w) => w.json), next.json) };
}
