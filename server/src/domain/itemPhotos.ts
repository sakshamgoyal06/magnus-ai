import type { Db } from "../db/db.js";
import { BoardError, LINK_SECONDS } from "./board.js";
import type { PhotoStore } from "./boardPhotos.js";
import type { Item } from "./types.js";

/**
 * Photos kept with an item (moments): files in the same private bucket as Board pictures, their paths
 * on items.photos. The app gets signed links by path in `photo_links`, never the bucket itself.
 */

/** At most this many photos on one item. */
export const MAX_ITEM_PHOTOS = 10;

export interface Photo { data: Buffer; mimeType: string }

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

let ready = false; // once the column is there it stays there, so ask until the first yes
/** False until item_photos.sql has been run on this database. */
export async function itemPhotosReady(db: Db): Promise<boolean> {
  if (ready) return true;
  const rows = await db.query(
    `select 1 from information_schema.columns where table_schema = 'public' and table_name = 'items' and column_name = 'photos'`,
  );
  return (ready = rows.length > 0);
}

/** Uploads photos and returns their paths. The name decides the path, so sending the same one again overwrites it. */
export async function storeItemPhotos(store: PhotoStore, userId: string, name: string, photos: Photo[]): Promise<string[]> {
  return Promise.all(photos.map(async (p, i) => {
    const path = `${userId}/items/${name}-${i}.${EXT[p.mimeType] ?? "jpg"}`;
    await store.put(path, p.data, p.mimeType);
    return path;
  }));
}

/** Adds stored photos to an item: ones already there are skipped, and it stops at the limit. */
export async function attachPhotos(db: Db, itemId: string, paths: string[]): Promise<{ item: Item | null; added: string[] }> {
  let item: Item | null = null;
  const added: string[] = [];
  for (const path of paths) {
    const [row] = await db.query<Item>(
      `update items set photos = array_append(photos, $2::text), updated_at = now()
       where id = $1 and deleted_at is null and not ($2::text = any(photos)) and cardinality(photos) < $3 returning *`,
      [itemId, path, MAX_ITEM_PHOTOS],
    );
    if (row) { item = row; added.push(path); }
  }
  return { item, added };
}

/** Takes photos off an item. The files stay in storage. */
export async function detachPhotos(db: Db, itemId: string, paths: string[]): Promise<Item | null> {
  const [row] = await db.query<Item>(
    `update items set photos = array(select p from unnest(photos) with ordinality as u(p, n) where not (p = any($2::text[])) order by n),
       updated_at = now() where id = $1 returning *`,
    [itemId, paths],
  );
  return row ?? null;
}

/** Items with a signed link for each photo. If storage doesn't answer, the items still come back, without links. */
export async function withPhotoLinks<T extends Item>(store: PhotoStore | null, items: T[]): Promise<T[]> {
  const paths = [...new Set(items.flatMap((i) => i.photos ?? []))];
  if (!store || !paths.length) return items;
  let links: Record<string, string>;
  try { links = await store.sign(paths, LINK_SECONDS); } catch { return items; }
  return items.map((i) => (i.photos?.length
    ? { ...i, photo_links: Object.fromEntries(i.photos.filter((p) => links[p]).map((p) => [p, links[p]!])) }
    : i));
}

/** Add one photo from the item's page. clientId is the app's id for this add, so a retry never adds it twice. */
export async function addItemPhoto(
  db: Db, store: PhotoStore | null, userId: string, itemId: string, clientId: string, photo: Photo,
): Promise<Item> {
  if (!store || !(await itemPhotosReady(db))) throw new BoardError("Photos aren't set up on the server yet", 503);
  const [item] = await db.query<Item>(`select * from items where id = $1 and deleted_at is null`, [itemId]);
  if (!item) throw new BoardError("Not found", 404);
  // Sent before and the answer got lost: it is already there, also when the item is full now.
  if (item.photos?.some((p) => p.includes(`/${itemId}-${clientId}-`))) return (await withPhotoLinks(store, [item]))[0]!;
  if ((item.photos?.length ?? 0) >= MAX_ITEM_PHOTOS) throw new BoardError(`Up to ${MAX_ITEM_PHOTOS} photos on one item.`, 409);
  const paths = await storeItemPhotos(store, userId, `${itemId}-${clientId}`, [photo]);
  const { item: after } = await attachPhotos(db, itemId, paths);
  return (await withPhotoLinks(store, [after ?? item]))[0]!;
}

/** Remove one photo for good: off the item and out of storage. */
export async function removeItemPhoto(db: Db, store: PhotoStore | null, itemId: string, path: string): Promise<Item> {
  if (!store || !(await itemPhotosReady(db))) throw new BoardError("Photos aren't set up on the server yet", 503);
  const [item] = await db.query<Item>(`select * from items where id = $1 and deleted_at is null`, [itemId]);
  if (!item) throw new BoardError("Not found", 404);
  if (!item.photos?.includes(path)) return (await withPhotoLinks(store, [item]))[0]!; // already gone
  await store.remove([path]);
  return (await withPhotoLinks(store, [(await detachPhotos(db, itemId, [path]))!]))[0]!;
}

/** Every item photo this person has, for deleting their account. */
export async function removeAllItemPhotos(db: Db, store: PhotoStore | null): Promise<void> {
  if (!store || !(await itemPhotosReady(db))) return;
  const rows = await db.query<{ path: string }>(`select unnest(photos) as path from items`);
  if (rows.length) await store.remove(rows.map((r) => r.path));
}
