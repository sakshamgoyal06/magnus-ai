import postgres from "postgres";
import { assertNotHealthDatabase } from "../env.js";

/** The one database seam: plain parameterised SQL in, rows out. */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
  /** Run fn as one user in one transaction (see asUser), without a separate round trip to open it. */
  asUser?<T>(userId: string, fn: (tx: Db) => Promise<T>): Promise<T>;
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
    // Opening a connection takes several round trips: keep a few ready between visits. Low enough that
    // the old and new server fit in Supabase's 15 session-pooler slots together during a deploy.
    min: 4,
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
  // postgres.js asks the server for the parameter types before every query that has parameters: one more
  // round trip (0.1 s) each, with everything sent alongside it waiting its turn, so Promise.all saved
  // nothing. The answer is the same every time for the same text, so keep it and send the types along.
  const types = new Map<string, number[]>();
  const inside = (s: postgres.Sql | postgres.TransactionSql | postgres.ReservedSql): Db => {
    const tx: Db = {
      async query<T>(text: string, params: unknown[] = []) {
        const known = types.get(text);
        const typed = known?.length === params.length ? params.map((v, i) => sql.typed(v as never, known[i]!)) : params;
        const rows = await s.unsafe(text, typed as never[]);
        if (!known && params.length) {
          if (types.size >= 2_000) types.clear();
          types.set(text, [...rows.statement.types]);
        }
        return rows as unknown as T[];
      },
      transaction: (fn) => fn(tx),
      close: async () => {},
    };
    return tx;
  };
  return {
    query: (text, params) => inside(sql).query(text, params),
    transaction: async <T>(fn: (tx: Db) => Promise<T>) => (await sql.begin((tx) => fn(inside(tx)))) as T,
    asUser: async (userId, fn) => runAsUser(await sql.reserve(), userId, inside, fn),
    close: () => sql.end(),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * One user's transaction on a connection of its own. "begin" and the switch to that user go out as a
 * single message with fn's first query right behind it, so opening the transaction costs no round trip.
 *
 * Why no query of fn's can run as anyone else: Postgres handles a connection's messages in order; if any
 * part of the first message fails the transaction is aborted and every later query is refused; and a
 * reserved connection that drops rejects what was sent on it rather than moving it to another one.
 */
async function runAsUser<T>(
  conn: postgres.ReservedSql, userId: string, inside: (s: postgres.ReservedSql) => Db, fn: (tx: Db) => Promise<T>,
): Promise<T> {
  try {
    if (!UUID.test(userId)) throw new Error("Not a user id");
    const opened = conn.unsafe(
      `begin; select set_config('role', 'lifeos_app', true), set_config('app.user_id', '${userId}', true)`,
    ).execute();
    opened.catch(() => {});
    const sent = new Set<Promise<unknown>>();
    let ended = false;
    let broken: unknown = null;
    const raw = inside(conn);
    const tx: Db = {
      query<R>(text: string, params?: unknown[]) {
        // A query left running after fn returned must not land outside the transaction.
        if (ended) return Promise.reject(new Error("The transaction has ended"));
        const q = raw.query<R>(text, params);
        const watched: Promise<unknown> = q.then(() => {}, (e) => { broken ??= e; }).finally(() => sent.delete(watched));
        sent.add(watched);
        return q;
      },
      transaction: (inner) => inner(tx),
      close: async () => {},
    };
    try {
      const out = await fn(tx);
      ended = true;
      await opened;
      await Promise.all(sent);
      // Any failed query aborted the transaction, even if fn carried on: nothing was saved, so say so.
      if (broken) throw broken;
      const done = await conn.unsafe("commit");
      if (done.command !== "COMMIT") throw new Error("The database rolled this back instead of saving it");
      return out;
    } catch (e) {
      ended = true;
      await conn.unsafe("rollback").catch(() => {});
      throw e;
    }
  } finally {
    conn.release();
  }
}

/** The person whose data LifeOS had before accounts existed (see the users migration). */
export const OWNER_ID = "00000000-0000-4000-8000-000000000001";

/**
 * Run fn as one user: inside one transaction, switch to the lifeos_app role and set app.user_id,
 * so row-level security limits every query to that user's rows and stamps new rows with them.
 */
export async function asUser<T>(root: Db, userId: string, fn: (tx: Db) => Promise<T>): Promise<T> {
  if (root.asUser) return root.asUser(userId, fn);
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
