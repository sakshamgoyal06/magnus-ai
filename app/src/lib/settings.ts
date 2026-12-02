import * as SecureStore from "expo-secure-store";

export interface Connection { serverUrl: string; token: string }

const KEY = "lifeos.connection";

export async function loadConnection(): Promise<Connection | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    return raw ? (JSON.parse(raw) as Connection) : null;
  } catch {
    return null;
  }
}

export async function saveConnection(c: Connection): Promise<void> {
  await SecureStore.setItemAsync(KEY, JSON.stringify({ serverUrl: normaliseUrl(c.serverUrl), token: c.token.trim() }));
}

export async function clearConnection(): Promise<void> {
  await SecureStore.deleteItemAsync(KEY);
}

export function normaliseUrl(url: string): string {
  let u = url.trim().replace(/\/+$/, "");
  if (u && !/^https?:\/\//.test(u)) u = `https://${u}`;
  return u;
}
