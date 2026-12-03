import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { setAuthSessionOpen } from "./authSession";
import { ApiError, getConnection, request, setConnection } from "./api";
import { emit } from "./bus";
import { getKv, setKv, wipeLocal } from "./db";
import { clearConnection, normaliseUrl, saveConnection } from "./settings";

/**
 * Sign-in for the public LifeOS: "Continue with Google" on the LifeOS server, one account per person.
 * The old owner-token connection still works through the hidden server override on the sign-in screen.
 * Contract: /mnt/project-files/lifeos/auth-api-contract.md (server branch claude/multi-user).
 */

export interface User {
  id: string; email: string; name: string | null; picture: string | null;
  role: "user" | "admin"; timeZone: string | null; onboarded: boolean;
}
export interface UsageCounts { captures: number; journal: number; aiReads: number; drafts: number }
export interface Me { user: User; usage: { today: UsageCounts; limits: UsageCounts } }
export interface AdminUser {
  id: string; email: string; name: string | null; role: "user" | "admin"; status: string;
  createdAt: string; lastSeenAt: string | null; usageToday: Partial<UsageCounts> | number | null;
}

const APP_RETURN = "lifeos://auth";
const OVERRIDE_KEY = "server.override";

/** The LifeOS server built into the app. EXPO_PUBLIC_LIFEOS_SERVER_URL at build time wins over app.json → extra.serverUrl. */
export function builtInServer(): string {
  const fromEnv = process.env.EXPO_PUBLIC_LIFEOS_SERVER_URL;
  const fromConfig = (Constants.expoConfig?.extra as { serverUrl?: string } | undefined)?.serverUrl;
  return normaliseUrl(fromEnv || fromConfig || "");
}

/** Hidden testing override (long-press the logo on the sign-in screen). Empty = the built-in server. */
export function serverOverride(): string | null { return getKv<string>(OVERRIDE_KEY); }
export function setServerOverride(url: string | null) { setKv(OVERRIDE_KEY, url ? normaliseUrl(url) : null); }
export function serverUrl(): string { return serverOverride() || builtInServer(); }

export const cachedUser = () => getKv<User>("auth.user");
function rememberUser(u: User) { setKv("auth.user", u); emit("account"); }

export type SignInResult = { ok: true; user: User } | { ok: false; reason: "cancelled" | "invite_required" | "signup_closed" | "disabled" | "error"; message: string };

const ERROR_TEXT: Record<string, string> = {
  invite_required: "LifeOS is invite-only for now. Enter your invite code and try again.",
  signup_closed: "New sign-ups are closed right now. Try again later.",
  disabled: "This account has been turned off. Contact the LifeOS team if you think that's a mistake.",
};

/** Opens Google sign-in on the LifeOS server and finishes it when the browser returns to lifeos://auth. */
export async function signInWithGoogle(invite?: string): Promise<SignInResult> {
  const server = serverUrl();
  if (!server) return { ok: false, reason: "error", message: "This build has no server address. Long-press the LifeOS logo to set one." };
  const p = new URLSearchParams({ app: APP_RETURN });
  if (invite?.trim()) p.set("invite", invite.trim());
  setAuthSessionOpen(true);
  let res: WebBrowser.WebBrowserAuthSessionResult;
  try { res = await WebBrowser.openAuthSessionAsync(`${server}/auth/google/start?${p}`, APP_RETURN); }
  finally { setTimeout(() => setAuthSessionOpen(false), 2000); } // the router may see the link a moment later
  if (res.type !== "success") return { ok: false, reason: "cancelled", message: "Sign-in was cancelled." };
  return finishSignIn(res.url);
}

const inFlight = new Map<string, Promise<SignInResult>>();

/**
 * Finishes sign-in from the lifeos://auth?code=… (or ?error=…) link. Safe to call twice for the same link:
 * the auth session and the router can both see it, and a one-time code can only be exchanged once.
 */
export function finishSignIn(url: string): Promise<SignInResult> {
  const q = new URL(url.replace("lifeos://", "https://lifeos.invalid/")).searchParams;
  const error = q.get("error");
  if (error) {
    const reason = (["invite_required", "signup_closed", "disabled"].includes(error) ? error : "error") as Exclude<SignInResult, { ok: true }>["reason"];
    return Promise.resolve({ ok: false, reason, message: q.get("message") || ERROR_TEXT[error] || "Google sign-in didn't work. Try again." });
  }
  const code = q.get("code");
  if (!code) return Promise.resolve({ ok: false, reason: "error", message: "Google sign-in didn't return a code. Try again." });
  const existing = inFlight.get(code);
  if (existing) return existing;
  const run = exchange(code);
  inFlight.set(code, run);
  return run;
}

async function exchange(code: string): Promise<SignInResult> {
  const server = serverUrl();
  try {
    const device = `${Platform.OS} · LifeOS ${Constants.expoConfig?.version ?? ""}`.trim();
    const r = await request<{ token: string; user: User }>("/auth/exchange", { method: "POST", json: { code, device } }, { serverUrl: server, token: "" });
    const c = { serverUrl: server, token: r.token };
    await saveConnection(c);
    setConnection(c);
    rememberUser(r.user);
    return { ok: true, user: r.user };
  } catch (e) {
    return { ok: false, reason: "error", message: e instanceof ApiError && e.status === 400 ? "That sign-in link expired. Try again." : e instanceof Error ? e.message : String(e) };
  }
}

/** Forget this phone's session: token, cached data, offline queue. The server copy stays. */
export async function forgetThisPhone() {
  const override = serverOverride();
  await clearConnection();
  setConnection(null);
  wipeLocal();
  if (override) setServerOverride(override);
  emit("account");
}

let signingOut = false;
/** Any 401 means the session is gone (signed out elsewhere, deleted, disabled). Go back to sign-in once. */
export function onUnauthorized() {
  if (signingOut || !getConnection()) return;
  signingOut = true;
  void forgetThisPhone().finally(() => { signingOut = false; emit("signedOut"); });
}

export const account = {
  async me() {
    const m = await request<Me>("/v1/me");
    rememberUser(m.user);
    setKv("auth.usage", m.usage);
    return m;
  },
  async update(b: { name?: string; timeZone?: string; onboarded?: boolean }) {
    const { user } = await request<{ user: User }>("/v1/me", { method: "PATCH", json: b });
    rememberUser(user);
    return user;
  },
  async signOut() {
    await request("/v1/auth/signout", { method: "POST", json: {} }).catch(() => {});
    await forgetThisPhone();
  },
  async signOutEverywhere() {
    await request("/v1/auth/signout-all", { method: "POST", json: {} });
    await forgetThisPhone();
  },
  /** Downloads everything the server has for this account and opens the share sheet to save it. */
  async exportAll() {
    const data = await request<unknown>("/v1/me/export", { timeoutMs: 120_000 });
    const file = new File(Paths.cache, `lifeos-export-${new Date().toISOString().slice(0, 10)}.json`);
    if (file.exists) file.delete();
    file.create();
    file.write(JSON.stringify(data, null, 1));
    await Sharing.shareAsync(file.uri, { mimeType: "application/json", dialogTitle: "Save your LifeOS export" });
  },
  async deleteAccount(confirm: string) {
    await request("/v1/me/delete", { method: "POST", json: { confirm } });
    await forgetThisPhone();
  },
};

export const DELETE_PHRASE = "delete my account";

export const admin = {
  users: () => request<{ users: AdminUser[] }>("/v1/admin/users"),
  invite: (uses: number, note: string) => request<{ code: string }>("/v1/admin/invites", { method: "POST", json: { uses, note } }),
  disable: (id: string) => request<{ ok: boolean }>(`/v1/admin/users/${id}/disable`, { method: "POST", json: {} }),
  enable: (id: string) => request<{ ok: boolean }>(`/v1/admin/users/${id}/enable`, { method: "POST", json: {} }),
};

export function deviceTimeZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata"; } catch { return "Asia/Kolkata"; }
}
