import { HEALTH_APP_PROJECT_REF } from "../env.js";

/** Where Board pictures live: a private bucket. The app only ever sees short-lived signed links. */
export interface PhotoStore {
  put(path: string, data: Buffer, mimeType: string): Promise<void>;
  remove(paths: string[]): Promise<void>;
  /** Signed links for reading, by path. A path that can't be signed is left out. */
  sign(paths: string[], expiresInSeconds: number): Promise<Record<string, string>>;
}

export const BOARD_BUCKET = "board";

/** Supabase Storage over its REST API, with the LifeOS project's service key (server only). */
export class SupabasePhotoStore implements PhotoStore {
  private base: string;
  constructor(url: string, private key: string, private bucket = BOARD_BUCKET, private http: typeof fetch = fetch) {
    if (url.includes(HEALTH_APP_PROJECT_REF)) {
      throw new Error("LIFEOS_SUPABASE_URL points at the health app's Supabase project. LifeOS has its own; refusing to start.");
    }
    this.base = url.replace(/\/+$/, "") + "/storage/v1";
  }

  private headers(extra: Record<string, string> = {}) {
    return { authorization: `Bearer ${this.key}`, apikey: this.key, ...extra };
  }

  private async check(res: Response, what: string) {
    if (res.ok) return;
    const text = await res.text().catch(() => "");
    throw new Error(`Photo ${what} failed (${res.status})${text ? `: ${text.slice(0, 200)}` : ""}`);
  }

  async put(path: string, data: Buffer, mimeType: string) {
    const res = await this.http(`${this.base}/object/${this.bucket}/${encodePath(path)}`, {
      method: "POST",
      headers: this.headers({ "content-type": mimeType, "x-upsert": "true", "cache-control": "max-age=31536000" }),
      body: new Uint8Array(data),
    });
    await this.check(res, "upload");
  }

  async remove(paths: string[]) {
    if (!paths.length) return;
    for (const p of paths) this.links.delete(p);
    const res = await this.http(`${this.base}/object/${this.bucket}`, {
      method: "DELETE",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ prefixes: paths }),
    });
    await this.check(res, "delete");
  }

  /** Links already made, reused for half their life: no trip to storage, and the phone keeps its cached picture. */
  private links = new Map<string, { url: string; until: number }>();

  async sign(paths: string[], expiresInSeconds: number) {
    const now = Date.now();
    const out: Record<string, string> = {};
    const fresh = paths.filter((p) => {
      const l = this.links.get(p);
      if (l && l.until > now) out[p] = l.url;
      return !out[p];
    });
    if (!fresh.length) return out;
    const res = await this.http(`${this.base}/object/sign/${this.bucket}`, {
      method: "POST",
      headers: this.headers({ "content-type": "application/json" }),
      body: JSON.stringify({ expiresIn: expiresInSeconds, paths: fresh }),
    });
    await this.check(res, "link");
    const rows = (await res.json()) as { path?: string; signedURL?: string | null; error?: string | null }[];
    if (this.links.size > 5_000) this.links.clear();
    for (const r of rows) {
      if (!r.path || !r.signedURL) continue;
      out[r.path] = this.base + r.signedURL;
      this.links.set(r.path, { url: out[r.path]!, until: now + (expiresInSeconds * 1000) / 2 });
    }
    return out;
  }
}

function encodePath(p: string) {
  return p.split("/").map(encodeURIComponent).join("/");
}

/** In memory, for tests. */
export class MemoryPhotoStore implements PhotoStore {
  files = new Map<string, { data: Buffer; mimeType: string }>();
  async put(path: string, data: Buffer, mimeType: string) { this.files.set(path, { data, mimeType }); }
  async remove(paths: string[]) { for (const p of paths) this.files.delete(p); }
  async sign(paths: string[]) {
    return Object.fromEntries(paths.filter((p) => this.files.has(p)).map((p) => [p, `https://photos.test/${p}?token=t`]));
  }
}
