import { Linking } from "react-native";
import { request } from "./api";
import { emit } from "./bus";
import { cacheItems, getKv, setKv } from "./db";
import type { Item } from "./types";

/** Google sign-in lives on the LifeOS server; the phone only opens the one-time link and shows status. */
export type GoogleFeature = "calendar" | "gmail" | "youtube" | "contacts" | "tasks" | "drive" | "photos";
export interface GoogleStatus {
  configured: boolean; connected: boolean; email: string | null; features: Record<GoogleFeature, boolean>;
}

export const FEATURE_LABEL: Record<GoogleFeature, string> = {
  calendar: "Calendar", gmail: "Gmail (read, drafts)", youtube: "YouTube", contacts: "Contacts", tasks: "Tasks", drive: "Drive", photos: "Photos picker",
};

export const cachedGoogle = () => getKv<GoogleStatus>("google.status");

export async function googleStatus(): Promise<GoogleStatus> {
  const s = await request<GoogleStatus>("/v1/google");
  setKv("google.status", s);
  return s;
}

export async function connectGoogle() {
  const { url } = await request<{ url: string }>("/v1/google/connect", { method: "POST", json: {} });
  await Linking.openURL(url);
}

export async function disconnectGoogle() {
  await request("/v1/google/disconnect", { method: "POST", json: {} });
  await googleStatus();
}

/** Add an event or reminder to Google Calendar; Undo removes it again. */
export async function addToCalendar(id: string): Promise<Item> {
  const item = await request<Item>(`/v1/items/${id}/calendar`, { method: "POST", json: {} });
  cacheItems([item]); emit("items");
  return item;
}
export async function removeFromCalendar(id: string): Promise<Item> {
  const item = await request<Item>(`/v1/items/${id}/calendar`, { method: "DELETE" });
  cacheItems([item]); emit("items");
  return item;
}
