import postgres from "postgres";
import { assertNotHealthDatabase } from "../env.js";

/** The one database seam: plain parameterised SQL in, rows out. */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * A json/jsonb parameter. The code passes JSON text (JSON.stringify(...)), like pg and PGlite expect.
 * postgres.js's default stringifies it again, so Postgres got a JSON string ("{\"day\":...}") instead
 * of the object: every jsonb value was saved as a string, and jsonb_array_elements on one fails with
 * "cannot extract elements from a scalar" (every chat message failed with 503 after Organize).
 * Text goes through as it is; anything else is stringified once.
 */
export function serializeJson(x: unknown): string {
  return typeof x === "string" ? x : JSON.stringify(x);
}

export function createPgDb(url: string): Db {
  assertNotHealthDatabase(url);
  const sql = postgres(url, {
    max: 10,
    ssl: url.includes("localhost") ? false : "require",
    prepare: false,
    // Dates stay "YYYY-MM-DD" strings, timestamps ISO strings, numerics numbers: the same shapes the app sends.
    types: {
      date: { to: 1082, from: [1082], serialize: (x: string) => x, parse: (x: string) => x },
      timestamptz: {
        to: 1184, from: [1184, 1114],
        serialize: (x: string | Date) => (x instanceof Date ? x.toISOString() : x),
        parse: (x: string) => new Date(x).toISOString(),
      },
      numeric: { to: 1700, from: [1700], serialize: (x: number) => String(x), parse: (x: string) => Number(x) },
      json: { to: 114, from: [114, 3802], serialize: serializeJson, parse: (x: string) => JSON.parse(x) },
    },
  });
  const wrap = (s: postgres.Sql | postgres.TransactionSql): Db => ({
    async query<T>(text: string, params: unknown[] = []) {
      const rows = await s.unsafe(text, params as never[]);
      return rows as unknown as T[];
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      if ("begin" in s) return (await (s as postgres.Sql).begin((tx) => fn(wrap(tx)))) as T;
      return fn(wrap(s));
    },
    async close() {
      if ("end" in s) await (s as postgres.Sql).end();
    },
  });
  return wrap(sql);
}

/** The person whose data LifeOS had before accounts existed (see the users migration). */
export const OWNER_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Run fn as one user: inside one transaction, switch to the lifeos_app role and set app.user_id,
 * so row-level security limits every query to that user's rows and stamps new rows with them.
 */
export async function asUser<T>(root: Db, userId: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  return root.transaction(async (tx) => {
    // Not awaited on its own: the request's first query is sent right behind it on the same
    // connection, saving a round trip on every request. Postgres runs them in order, so the role
    // and user are set before anything reads; if it fails, the transaction fails with it.
    const ready = tx.query(`select set_config('role', 'lifeos_app', true), set_config('app.user_id', $1, true)`, [userId]);
    ready.catch(() => {});
    const out = await fn(tx);
    await ready;
    return out;
  });
}

export type ScopedDb = Db & { root: Db; userId: string };

/** A Db where every query runs as one user (each query is its own short transaction). For jobs and tests. */
export function scopedDb(root: Db, userId: string): ScopedDb {
  return {
    root,
    userId,
    query: (text, params) => asUser(root, userId, (tx) => tx.query(text, params)),
    transaction: (fn) => asUser(root, userId, fn),
    close: () => root.close(),
  };
}
