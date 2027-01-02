// Fetches the meaning model at one fixed version and checks every byte of it. Used by the Dockerfile.
// On a laptop: node scripts/fetch-model.mjs models/meaning, then LIFEOS_MEANING_DIR=models/meaning
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const dir = process.argv[2];
const from = "https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/resolve/2c4055b12046f11709e9df2c122e59ffbdc2f900/";
const files = {
  "tokenizer.json": "b60b6b43406a48bf3638526314f3d232d97058bc93472ff2de930d43686fa441",
  "tokenizer_config.json": "3f5961b9ac86288cccdb97f32fb848d6187c78e1603958c53f3ea1f296b7d8a2",
  "onnx/model_quantized.onnx": "66fc00f5f29afcaff34092e1bdd20008ca3918265a82fb9695a551e510cc4ebc",
};
mkdirSync(dir, { recursive: true });
try {
  for (const [file, sha] of Object.entries(files)) {
    let data = null, why = "";
    for (let n = 0; n < 4 && !data; n++) {
      if (n) await new Promise((r) => setTimeout(r, 5_000 * n));
      try {
        const res = await fetch(from + file, { signal: AbortSignal.timeout(120_000) });
        if (!res.ok) throw new Error(`status ${res.status}`);
        data = Buffer.from(await res.arrayBuffer());
      } catch (e) { why = e.message; }
    }
    if (!data) throw new Error(`${file}: ${why}`);
    if (createHash("sha256").update(data).digest("hex") !== sha) throw new Error(`${file} is not the file we checked`);
    writeFileSync(join(dir, basename(file)), data);
  }
  console.log("Meaning model ready");
} catch (e) {
  for (const f of Object.keys(files)) rmSync(join(dir, basename(f)), { force: true });
  console.warn(`WARNING: no meaning model (${e.message}). Stored things will be found by their words only.`);
}
