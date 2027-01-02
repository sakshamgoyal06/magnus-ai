/**
 * The meaning model, in a process of its own: it needs about 300 MB while loaded, and the only sure way to give
 * that back is to end the process. embed.ts starts it when a message comes in and stops it when chat goes quiet.
 * Nothing leaves the server, and it costs nothing per message.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Tokenizer } from "@huggingface/tokenizers";
import { InferenceSession, Tensor } from "onnxruntime-node";

const dir = process.argv[2]!;
const json = (f: string) => JSON.parse(readFileSync(join(dir, f), "utf8")) as object;
const tokenizer = new Tokenizer(json("tokenizer.json"), json("tokenizer_config.json"));
const session = await InferenceSession.create(join(dir, "model_quantized.onnx"), { intraOpNumThreads: 2, interOpNumThreads: 1 });
const MAX_TOKENS = 128;
const BATCH = 16;

async function batch(texts: string[]): Promise<Float32Array[]> {
  const ids = texts.map((t) => {
    const e = tokenizer.encode(t).ids;
    // Long ones keep their start and the closing mark.
    return e.length > MAX_TOKENS ? [...e.slice(0, MAX_TOKENS - 1), e.at(-1)!] : e;
  });
  const width = Math.max(...ids.map((i) => i.length)), shape = [ids.length, width];
  const input = new BigInt64Array(ids.length * width), mask = new BigInt64Array(ids.length * width);
  input.fill(1n); // the padding token
  ids.forEach((row, r) => row.forEach((id, c) => { input[r * width + c] = BigInt(id); mask[r * width + c] = 1n; }));
  const feeds: Record<string, Tensor> = {
    input_ids: new Tensor("int64", input, shape), attention_mask: new Tensor("int64", mask, shape),
    token_type_ids: new Tensor("int64", new BigInt64Array(input.length), shape),
  };
  for (const k of Object.keys(feeds)) if (!session.inputNames.includes(k)) delete feeds[k];
  const out = Object.values(await session.run(feeds))[0]!;
  const data = out.data as Float32Array, size = out.dims[2]!;
  // The average of each word's numbers, scaled to length 1, so a dot product compares two texts.
  return ids.map((row, r) => {
    const v = new Float32Array(size);
    row.forEach((_, c) => { for (let k = 0; k < size; k++) v[k]! += data[(r * width + c) * size + k]!; });
    const length = Math.hypot(...v) || 1;
    return v.map((x) => x / length);
  });
}

process.on("message", async ({ id, texts }: { id: number; texts: string[] }) => {
  try {
    const vectors: Float32Array[] = [];
    for (let i = 0; i < texts.length; i += BATCH) vectors.push(...await batch(texts.slice(i, i + BATCH)));
    process.send!({ id, vectors });
  } catch (e) { process.send!({ id, error: e instanceof Error ? e.message : String(e) }); }
});
// The server went away: so does this.
process.on("disconnect", () => process.exit(0));
