import { describe, expect, it } from "vitest";
import { asUser, createPgDb, serializeJson } from "./db.js";

describe("jsonb parameters", () => {
  it("send JSON text as it is and stringify anything else once", () => {
    expect(serializeJson(JSON.stringify([{ slug: "watch" }]))).toBe('[{"slug":"watch"}]');
    expect(serializeJson({ day: "2026-12-11" })).toBe('{"day":"2026-12-11"}');
    expect(serializeJson(null)).toBe("null");
  });

  // Needs a real Postgres (PGlite doesn't use postgres.js): LIFEOS_TEST_PG_URL=postgres://localhost:5432/postgres
  const url = process.env.LIFEOS_TEST_PG_URL;
  it.skipIf(!url)("reach Postgres as objects and arrays, not strings", async () => {
    const db = createPgDb(url!);
    try {
      const [row] = await db.query<{ t: string; n: number; v: unknown }>(
        `select jsonb_typeof($1::jsonb) as t, (select count(*)::int from jsonb_array_elements($1::jsonb)) as n, $2::jsonb as v`,
        [JSON.stringify([{ a: 1 }, { a: 2 }]), JSON.stringify({ day: "2026-12-11" })],
      );
      expect(row).toEqual({ t: "array", n: 2, v: { day: "2026-12-11" } });
    } finally {
      await db.close();
    }
  });

  it.skipIf(!url)("set the user before the first query even though setup isn't awaited on its own", async () => {
    const db = createPgDb(url!);
    try {
      await db.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'lifeos_app') then create role lifeos_app; end if; end $$`);
      const uid = "00000000-0000-4000-8000-0000000000aa";
      // Several reads sent at once in one request: all run as the user, in the request's transaction.
      const rows = await asUser(db, uid, (tx) => Promise.all([1, 2, 3].map((n) =>
        tx.query<{ u: string; r: string; n: number }>(`select current_setting('app.user_id') as u, current_user as r, $1::int as n`, [n]))));
      expect(rows.map((r) => r[0])).toEqual([1, 2, 3].map((n) => ({ u: uid, r: "lifeos_app", n })));
      // Outside the request the setting is gone (it was local to the transaction).
      const [after] = await db.query<{ r: string }>(`select current_user as r`);
      expect(after.r).not.toBe("lifeos_app");
      // A failure inside rolls the whole request back.
      await db.query(`create table if not exists pipe_t (n int)`);
      await db.query(`grant all on pipe_t to lifeos_app`);
      await expect(asUser(db, uid, async (tx) => {
        await Promise.all([tx.query(`insert into pipe_t values (1)`), tx.query(`select 1/0`)]);
      })).rejects.toThrow();
      const [{ n }] = await db.query<{ n: number }>(`select count(*)::int as n from pipe_t`);
      expect(n).toBe(0);
      await db.query(`drop table pipe_t`);
    } finally {
      await db.close();
    }
  });
});
