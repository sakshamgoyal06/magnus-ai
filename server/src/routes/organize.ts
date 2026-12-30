import type { NextFunction, Request, Response, Router } from "express";
import { z } from "zod";
import type { PhotoStore } from "../domain/boardPhotos.js";
import { withPersonLinks } from "../domain/peoplePhotos.js";
import { learnReady, liveTrips, tripViews } from "../domain/trips.js";
import type { Db } from "../db/db.js";
import { deleteLesson, recentLessons } from "../domain/lessons.js";
import { archiveList, createList, LIST_TEMPLATES, listSummaries, mergeList, updateList } from "../domain/lists.js";
import { moveItem, unsorted } from "../domain/organize.js";
import {
  createPerson, deletePerson, getPerson, mergePeople, listPeople, listView, peopleFor, PERSON_ROLES, resolvePerson, tagPerson, untagPerson, updatePerson,
} from "../domain/people.js";
import { searchItems } from "../domain/search.js";
import { getItem } from "../domain/items.js";
import { ItemType, ListName, Pillar, type Item } from "../domain/types.js";

type Handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => void;

export interface OrganizeRouteDeps { db: Db; today: () => string; photos: PhotoStore | null }

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** Your own lists, people, the Unsorted tray, moving things, search, and what Magnus learned from your fixes. */
export function organizeRoutes(r: Router, h: Handler, { db, today, photos }: OrganizeRouteDeps) {
  // ---------- lists ----------
  r.get("/lists", h(async (_req, res) => {
    const year = today().slice(0, 4);
    res.json({ year, lists: await listSummaries(db, year) });
  }));

  r.post("/lists", h(async (req, res) => {
    const b = z.object({
      name: z.string().min(1).max(60), description: z.string().max(200).nullish(),
      template: z.enum(LIST_TEMPLATES).nullish(), icon: z.string().max(8).nullish(), pillar: Pillar.nullish(),
    }).parse(req.body);
    res.status(201).json(await createList(db, b));
  }));

  r.patch("/lists/:slug", h(async (req, res) => {
    const b = z.object({
      name: z.string().min(1).max(60).optional(), description: z.string().max(200).nullable().optional(),
      template: z.enum(LIST_TEMPLATES).optional(), icon: z.string().max(8).nullable().optional(), pillar: Pillar.nullable().optional(),
    }).parse(req.body);
    const list = await updateList(db, ListName.parse(req.params.slug), b);
    if (!list) { res.status(404).json({ error: "Not found" }); return; }
    res.json(list);
  }));

  r.delete("/lists/:slug", h(async (req, res) => {
    const ok = await archiveList(db, ListName.parse(req.params.slug));
    res.status(ok ? 200 : 409).json({ ok });
  }));

  r.post("/lists/:slug/merge", h(async (req, res) => {
    const b = z.object({ into: ListName }).parse(req.body);
    const r2 = await mergeList(db, ListName.parse(req.params.slug), b.into);
    if (!r2) { res.status(409).json({ error: "Can't merge those lists" }); return; }
    res.json(r2);
  }));

  // One list with someone: mine, together (neither has seen it), recommend (you liked it, they haven't seen it).
  r.get("/lists/:slug/view", h(async (req, res) => {
    const q = z.object({ view: z.enum(["mine", "together", "recommend"]).default("mine"), person: z.string().uuid().optional() }).parse(req.query);
    res.json({ items: await listView(db, ListName.parse(req.params.slug), q.view, q.person ?? null) });
  }));

  // ---------- the Unsorted tray and moving things ----------
  r.get("/unsorted", h(async (_req, res) => { res.json({ items: await unsorted(db) }); }));

  r.post("/items/:id/move", h(async (req, res) => {
    const b = z.object({ list: ListName.nullable().optional(), type: ItemType.optional(), newListName: z.string().min(1).max(60).optional() }).parse(req.body);
    const r2 = await moveItem(db, String(req.params.id), b, { canCreateLists: true });
    if (!r2) { res.status(404).json({ error: "Not found" }); return; }
    res.json({ item: r2.item, before: r2.before, newList: r2.createdList });
  }));

  // "Keep it here": the guess was right. Counts as placed by you, no lesson needed.
  r.post("/items/:id/confirm", h(async (req, res) => {
    const [item] = await db.query<Item>(
      `update items set routed_by = 'you', needs_sort = false, confidence = 1, updated_at = now() where id = $1 and deleted_at is null returning *`,
      [String(req.params.id)],
    );
    if (!item) { res.status(404).json({ error: "Not found" }); return; }
    res.json(item);
  }));

  // Who an item is linked to, and changing it from the item screen.
  r.get("/items/:id/people", h(async (req, res) => {
    const id = String(req.params.id);
    res.json({ people: (await peopleFor(db, [id])).get(id) ?? [] });
  }));

  r.post("/items/:id/people", h(async (req, res) => {
    const b = z.object({
      personId: z.string().uuid().optional(), name: z.string().min(1).max(80).optional(),
      role: z.enum(PERSON_ROLES), remove: z.boolean().optional(),
    }).refine((x) => x.personId || x.name).parse(req.body);
    const id = String(req.params.id);
    if (!(await getItem(db, id))) { res.status(404).json({ error: "Not found" }); return; }
    const personId = b.personId ?? (await resolvePerson(db, b.name!)).person.id;
    if (b.remove) await untagPerson(db, id, personId, b.role);
    else await tagPerson(db, id, personId, b.role);
    res.json({ people: (await peopleFor(db, [id])).get(id) ?? [] });
  }));

  // ---------- people ----------
  const PersonBody = z.object({
    name: z.string().min(1).max(80), aliases: z.array(z.string().max(60)).max(20).optional(),
    relation: z.string().max(60).nullish(), birthday: date.nullish(), notes: z.string().max(2000).nullish(), tastes: z.string().max(1000).nullish(),
  });

  r.get("/people", h(async (_req, res) => { res.json({ people: await withPersonLinks(photos, await listPeople(db)) }); }));

  r.post("/people", h(async (req, res) => { res.status(201).json(await createPerson(db, PersonBody.parse(req.body))); }));

  // A person with everything linked to them: memories about them, gifts for them, what they owe, what you share.
  r.get("/people/:id", h(async (req, res) => {
    const person = await getPerson(db, String(req.params.id));
    if (!person) { res.status(404).json({ error: "Not found" }); return; }
    const items = await db.query<Item & { role: string }>(
      `select i.*, ip.role from item_people ip join items i on i.id = ip.item_id
       where ip.person_id = $1 and i.deleted_at is null order by i.updated_at desc limit 300`,
      [person.id],
    );
    const trips = (await learnReady(db)) ? await tripViews(db, (await liveTrips(db, today())).filter((t) => t.people.includes(person.id))) : [];
    res.json({ person: (await withPersonLinks(photos, [person]))[0], items, trips });
  }));

  r.patch("/people/:id", h(async (req, res) => {
    const p = await updatePerson(db, String(req.params.id), PersonBody.partial().parse(req.body));
    if (!p) { res.status(404).json({ error: "Not found" }); return; }
    res.json((await withPersonLinks(photos, [p]))[0]);
  }));

  r.delete("/people/:id", h(async (req, res) => { res.json({ ok: await deletePerson(db, String(req.params.id)) }); }));

  // "Same person as...": this one folds into the other and becomes one of their nicknames.
  r.post("/people/:id/merge", h(async (req, res) => {
    const b = z.object({ into: z.string().uuid() }).parse(req.body);
    const p = await mergePeople(db, String(req.params.id), b.into);
    if (!p) { res.status(404).json({ error: "Not found" }); return; }
    res.json(p);
  }));

  // ---------- search, and what Magnus learned ----------
  r.get("/search", h(async (req, res) => {
    const q = z.object({ q: z.string().min(1).max(200) }).parse(req.query);
    res.json({ items: await searchItems(db, q.q, 30) });
  }));

  r.get("/lessons", h(async (_req, res) => { res.json({ lessons: await recentLessons(db, 200) }); }));
  r.delete("/lessons/:id", h(async (req, res) => { res.json({ ok: await deleteLesson(db, String(req.params.id)) }); }));
}
