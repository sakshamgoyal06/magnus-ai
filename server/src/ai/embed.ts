import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Turns texts into lists of numbers that are close when the meanings are close, across English, Hindi and Hinglish. */
export interface Embedder {
  /** One per text, in order. Each has length 1. */
  embed(texts: string[]): Promise<Float32Array[]>;
  /** A message is coming: get ready while the rest is read. */
  warm(): void;
}

const IDLE_MS = 10 * 60_000;
/** About 1.5 KB each, so 15 MB at most. */
const KEEP = 10_000;

/**
 * The model in Dockerfile, run in embedWorker.ts. Vectors are kept by their text, so an edited item is never
 * matched by its old words and there is nothing in the database to keep in step.
 */
export class LocalEmbedder implements Embedder {
  private child: ChildProcess | null = null;
  private waiting = new Map<number, { done: (v: Float32Array[]) => void; fail: (e: Error) => void }>();
  private known = new Map<string, Float32Array>();
  private next = 1;
  private idle: NodeJS.Timeout | null = null;
  constructor(private dir: string, private idleMs = IDLE_MS) {}

  warm(): void {
    this.start();
    this.rest();
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    const missing = [...new Set(texts.filter((t) => !this.known.has(t)))];
    if (missing.length) {
      const made = await this.ask(missing);
      if (this.known.size + made.length > KEEP) this.known.clear();
      const now = new Map(missing.map((t, i) => [t, made[i]!]));
      for (const [t, v] of now) this.known.set(t, v);
      // Anything cleared just now is asked for again next time; this answer needs all of them.
      const gone = texts.filter((t) => !this.known.has(t));
      if (gone.length) return this.embed(texts);
    }
    return texts.map((t) => this.known.get(t)!);
  }

  close(): void {
    if (this.idle) clearTimeout(this.idle);
    this.child?.kill();
    this.child = null;
    for (const w of this.waiting.values()) w.fail(new Error("The meaning model stopped"));
    this.waiting.clear();
  }

  private ask(texts: string[]): Promise<Float32Array[]> {
    const child = this.start();
    const id = this.next++;
    return new Promise<Float32Array[]>((done, fail) => {
      this.waiting.set(id, { done, fail });
      child.send({ id, texts }, (e) => { if (e) { this.waiting.delete(id); fail(e); } });
    }).finally(() => this.rest());
  }

  private start(): ChildProcess {
    if (this.child) return this.child;
    const file = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "./embedWorker.ts" : "./embedWorker.js", import.meta.url));
    // It needs none of the server's keys.
    const child = fork(file, [this.dir], { serialization: "advanced", env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV } });
    // It never keeps the server from stopping.
    child.unref();
    child.channel?.unref();
    child.on("message", (m: { id: number; vectors?: Float32Array[]; error?: string }) => {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.vectors) w?.done(m.vectors); else w?.fail(new Error(m.error));
    });
    const over = (why: Error) => {
      // One already replaced has nothing waiting on it: what waits now belongs to the new one.
      if (this.child !== child) return;
      this.child = null;
      for (const w of this.waiting.values()) w.fail(why);
      this.waiting.clear();
    };
    child.on("error", over);
    child.on("exit", () => over(new Error("The meaning model stopped")));
    return (this.child = child);
  }

  private rest(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => { if (this.waiting.size) this.rest(); else this.close(); }, this.idleMs);
    this.idle.unref();
  }
}

/** Null when the model isn't there (on a laptop, in tests, or if the build couldn't fetch it): word search still works. */
export function localEmbedder(dir: string): LocalEmbedder | null {
  return ["model_quantized.onnx", "tokenizer.json", "tokenizer_config.json"].every((f) => existsSync(join(dir, f))) ? new LocalEmbedder(dir) : null;
}
