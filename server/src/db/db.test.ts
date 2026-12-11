import { describe, expect, it } from "vitest";
import { createPgDb, serializeJson } from "./db.js";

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
});
