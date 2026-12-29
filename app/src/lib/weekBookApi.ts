import { request } from "./api";
import { emit } from "./bus";
import type { Book, Shelf, Trip } from "./weekBook";

type TripIn = { title: string; from: string; to: string };
const changed = async <T,>(p: Promise<T>): Promise<T> => { const out = await p; emit("journal"); return out; };

export const bookApi = {
  shelf: () => request<Shelf>("/v1/journal/shelf"),
  week: (day: string) => request<Book>(`/v1/journal/week/${day}`),
  trip: (id: string) => request<{ trip: Trip; book: Book }>(`/v1/journal/trips/${id}`),
  makeTrip: (t: TripIn) => changed(request<Trip>("/v1/journal/trips", { method: "POST", json: t })),
  editTrip: (id: string, t: TripIn) => changed(request<Trip>(`/v1/journal/trips/${id}`, { method: "PUT", json: t })),
  removeTrip: (id: string) => changed(request<{ ok: boolean }>(`/v1/journal/trips/${id}`, { method: "DELETE" })),
  restoreTrip: (id: string) => changed(request<Trip>(`/v1/journal/trips/${id}/restore`, { method: "POST", json: {} })),
};
