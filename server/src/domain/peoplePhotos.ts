import { randomUUID } from "node:crypto";
import type { Db } from "../db/db.js";
import { BoardError, LINK_SECONDS } from "./board.js";
import type { PhotoStore } from "./boardPhotos.js";
import type { Photo } from "./itemPhotos.js";
import { getPerson, type Person } from "./people.js";
import { learnReady } from "./trips.js";

/** One photo per person, in the same private bucket as the others. The app gets a signed link in `photo_link`. */

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** People with a link to their photo. If storage doesn't answer, they still come back, without links. */
export async function withPersonLinks(store: PhotoStore | null, people: Person[]): Promise<Person[]> {
  const paths = people.flatMap((p) => (p.photo ? [p.photo] : []));
  if (!store || !paths.length) return people;
  let links: Record<string, string>;
  try { links = await store.sign(paths, LINK_SECONDS); } catch { return people; }
  return people.map((p) => (p.photo && links[p.photo] ? { ...p, photo_link: links[p.photo]! } : p));
}

/** Set their photo (null takes it off). The new one has its own path, so a phone never shows the old one from its cache. */
export async function setPersonPhoto(db: Db, store: PhotoStore | null, userId: string, id: string, photo: Photo | null): Promise<Person> {
  if (!store || !(await learnReady(db))) throw new BoardError("Photos of people aren't set up on the server yet", 503);
  const before = await getPerson(db, id);
  if (!before) throw new BoardError("Not found", 404);
  const path = photo ? `${userId}/people/${id}-${randomUUID().slice(0, 8)}.${EXT[photo.mimeType] ?? "jpg"}` : null;
  if (photo) await store.put(path!, photo.data, photo.mimeType);
  const [after] = await db.query<Person>(`update people set photo = $2, updated_at = now() where id = $1 returning *`, [id, path]);
  if (before.photo) await store.remove([before.photo]).catch((e) => console.error("old photo of a person not removed", e));
  return (await withPersonLinks(store, [after!]))[0]!;
}

/** Every photo of a person this account has, for deleting the account. */
export async function removeAllPeoplePhotos(db: Db, store: PhotoStore | null): Promise<void> {
  if (!store || !(await learnReady(db))) return;
  const rows = await db.query<{ photo: string }>(`select photo from people where photo is not null`);
  if (rows.length) await store.remove(rows.map((r) => r.photo));
}
