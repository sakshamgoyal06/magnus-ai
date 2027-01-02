import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";

const made: (EventEmitter & { sent: { id: number }[] })[] = [];
vi.mock("node:child_process", () => ({
  fork: () => {
    const child = Object.assign(new EventEmitter(), { sent: [] as { id: number }[], unref() {}, kill() {}, send(m: { id: number }) { this.sent.push(m); } });
    made.push(child);
    return child;
  },
}));

it("a stopped model's late exit leaves its replacement's work alone", async () => {
  const { LocalEmbedder } = await import("./embed.js");
  const e = new LocalEmbedder("/none");
  const first = e.embed(["a"]);
  e.close();
  await expect(first).rejects.toThrow("stopped");
  const second = e.embed(["b"]);
  made[0]!.emit("exit");
  made[1]!.emit("message", { id: made[1]!.sent[0]!.id, vectors: [new Float32Array([1])] });
  expect(await second).toEqual([new Float32Array([1])]);
  e.close();
});
