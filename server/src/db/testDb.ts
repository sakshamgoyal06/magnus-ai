import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite, types } from "@electric-sql/pglite";
import { OWNER_ID, scopedDb, type Db, type ScopedDb } from "./db.js";

const migrationsDir = join(fileURLToPath(new URL(".", import.meta.url)), "../../../supabase/migrations");

/**
 * An in-memory Postgres with the LifeOS migrations applied, for tests. It answers as the owner
 * user through row-level security, like a signed-in request; `.root` is the unrestricted connection.
 */
export async function createTestDb(): Promise<ScopedDb> {
  return scopedDb(await createRootTestDb(), OWNER_ID);
}

export async function createRootTestDb(): Promise<Db> {
  const pg = new PGlite({
    parsers: {
      [types.DATE]: (v: string) => v,
      [types.TIMESTAMPTZ]: (v: string) => new Date(v).toISOString(),
      [types.NUMERIC]: (v: string) => Number(v),
    },
  });
  for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    await pg.exec(readFileSync(join(migrationsDir, f), "utf8"));
  }
  const wrap = (q: Pick<PGlite, "query">, top: boolean): Db => ({
    async query<T>(text: string, params: unknown[] = []) {
      return (await q.query<T>(text, params as unknown[])).rows;
    },
    async transaction<T>(fn: (tx: Db) => Promise<T>) {
      if (!top) return fn(wrap(q, false));
      return (pg as PGlite).transaction((tx) => fn(wrap(tx, false)));
    },
    async close() {
      if (top) await pg.close();
    },
  });
  return wrap(pg, true);
}
