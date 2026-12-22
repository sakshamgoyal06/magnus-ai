import { randomBytes } from "node:crypto";
import type { Db } from "../db/db.js";
import type { Item } from "../domain/types.js";
import { open, parseKey, seal } from "./crypto.js";

/**
 * One Google account, signed in on the server (see the "LifeOS Google sign-in" design doc).
 * One consent screen asks for every feature; any box left unticked just turns that feature off.
 * Gmail is draft-only: LifeOS never asks to send.
 */

export const FEATURE_SCOPES = {
  basic: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile"],
  // calendar.app.created lets LifeOS make its own "LifeOS" calendar and manage only the events on it.
  calendar: ["https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/calendar.app.created"],
  gmail: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose"],
  youtube: ["https://www.googleapis.com/auth/youtube"],
  contacts: ["https://www.googleapis.com/auth/contacts.readonly"],
  tasks: ["https://www.googleapis.com/auth/tasks"],
  drive: ["https://www.googleapis.com/auth/drive.file"],
  photos: ["https://www.googleapis.com/auth/photospicker.mediaitems.readonly"],
} as const;
export const FEATURES = ["calendar", "gmail", "youtube", "contacts", "tasks", "drive", "photos"] as const;
export type Feature = Exclude<keyof typeof FEATURE_SCOPES, "basic">;

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  tokenKey: string;
  timeZone: string;
}

type Fetch = typeof fetch;

const RECONNECT = "Google sign-in has expired or was removed. Reconnect Google in Settings.";

export class GoogleError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

export interface GoogleClaims { sub: string; email: string | null; emailVerified: boolean; name: string | null; picture: string | null }
export interface AuthState { userId: string | null; purpose: "signin" | "connect"; appRedirect: string | null; invite: string | null }
type Tokens = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };

/**
 * Google for one LifeOS user. `db` answers as that user (row-level security), so every
 * google_account / google_resources query only ever sees their row. `system` is the server's own
 * connection, used only for the one-time sign-in states, which exist before anyone is signed in.
 */
export class Google {
  private key: Buffer;
  private system: Db;
  constructor(private db: Db, private cfg: GoogleConfig, private http: Fetch = fetch, system?: Db) {
    this.key = parseKey(cfg.tokenKey);
    this.system = system ?? db;
  }

  /** The same Google setup, answering as whoever `db` is scoped to. */
  withDb(db: Db) { return new Google(db, this.cfg, this.http, this.system); }

  get redirectUri() { return `${this.cfg.publicUrl.replace(/\/$/, "")}/google/callback`; }

  async status() {
    const [a] = await this.db.query<{ email: string | null; scopes: string[]; connected_at: string; needs_reconnect_at: string | null; gmail_read_at: string | null }>(
      `select email, scopes, connected_at, needs_reconnect_at, gmail_read_at from google_account where user_id = lifeos_uid()`,
    );
    // A sign-in Google turned down still shows (and keeps its settings) but no feature works until reconnected.
    const live = !!a && !a.needs_reconnect_at;
    const has = (f: Feature) => live && FEATURE_SCOPES[f].every((s) => a!.scopes.includes(s));
    return {
      configured: true,
      connected: live,
      needsReconnect: !!a?.needs_reconnect_at,
      needsReconnectSince: a?.needs_reconnect_at ?? null,
      gmailReadAt: a?.gmail_read_at ?? null,
      email: a?.email ?? null,
      connectedAt: a?.connected_at ?? null,
      features: Object.fromEntries(FEATURES.map((f) => [f, has(f)])) as Record<Feature, boolean>,
    };
  }

  private async newState(s: AuthState, scopes: string[]) {
    const state = randomBytes(24).toString("base64url");
    await this.system.query(`delete from google_auth_states where created_at < now() - interval '10 minutes'`);
    await this.system.query(
      `insert into google_auth_states (state, scopes, user_id, purpose, app_redirect, invite) values ($1, $2, $3, $4, $5, $6)`,
      [state, scopes, s.userId, s.purpose, s.appRedirect, s.invite],
    );
    const p = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: this.redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: s.purpose === "signin" ? "select_account" : "consent",
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  }

  /** Sign in to LifeOS: only name and email. Features ask for their own permissions later. */
  signInUrl(o: { appRedirect: string; invite: string | null }) {
    return this.newState({ userId: null, purpose: "signin", appRedirect: o.appRedirect, invite: o.invite }, [...FEATURE_SCOPES.basic]);
  }

  /** A one-time link for the signed-in user to allow more Google features. */
  async authUrl(features: Feature[], appRedirect: string | null = null): Promise<string> {
    const [me] = await this.db.query<{ id: string | null }>(`select lifeos_uid() as id`);
    if (!me?.id) throw new GoogleError("Sign in first.", 401);
    const scopes = [...FEATURE_SCOPES.basic, ...features.flatMap((f) => FEATURE_SCOPES[f])];
    return this.newState({ userId: me.id, purpose: "connect", appRedirect, invite: null }, scopes);
  }

  /** Use up a one-time state (expires after 10 minutes). */
  async takeState(state: string): Promise<AuthState> {
    const [st] = await this.system.query<{ user_id: string | null; purpose: string; app_redirect: string | null; invite: string | null }>(
      `delete from google_auth_states where state = $1 and created_at > now() - interval '10 minutes'
       returning user_id, purpose, app_redirect, invite`, [state],
    );
    if (!st) throw new GoogleError("This sign-in link has expired. Start again from LifeOS.", 400);
    return { userId: st.user_id, purpose: st.purpose === "signin" ? "signin" : "connect", appRedirect: st.app_redirect, invite: st.invite };
  }

  /** Swap Google's code for tokens and read who signed in. */
  async exchange(code: string): Promise<{ tokens: Tokens; claims: GoogleClaims }> {
    const tokens = await this.token({ grant_type: "authorization_code", code, redirect_uri: this.redirectUri });
    const claims = claimsFromIdToken(tokens.id_token);
    if (!claims) throw new GoogleError("Google didn't say who signed in. Try again.", 400);
    return { tokens, claims };
  }

  /** Keep this user's Google tokens, sealed. */
  async storeTokens(tok: Tokens, email: string | null) {
    const scopes = (tok.scope ?? "").split(" ").filter(Boolean);
    const [prev] = await this.db.query<{ refresh_token_enc: string; scopes: string[] }>(
      `select refresh_token_enc, scopes from google_account where user_id = lifeos_uid()`,
    );
    const refresh = tok.refresh_token ? seal(this.key, tok.refresh_token) : prev?.refresh_token_enc;
    if (!refresh) throw new GoogleError("Google didn't send a long-lived sign-in. Disconnect Google in Settings and connect again.", 400);
    // include_granted_scopes: Google returns everything granted so far, but keep earlier ones if it doesn't.
    const all = [...new Set([...(prev?.scopes ?? []), ...scopes])];
    await this.db.query(
      `insert into google_account (email, scopes, refresh_token_enc, access_token_enc, access_expires_at)
       values ($1, $2, $3, $4, now() + make_interval(secs => $5))
       on conflict (user_id) do update set email = coalesce(excluded.email, google_account.email), scopes = excluded.scopes,
         refresh_token_enc = excluded.refresh_token_enc, access_token_enc = excluded.access_token_enc,
         access_expires_at = excluded.access_expires_at, needs_reconnect_at = null, updated_at = now()`,
      [email, all, refresh, seal(this.key, tok.access_token), Math.max(0, (tok.expires_in ?? 3600) - 60)],
    );
  }

  /** Old single-step flow, kept for tests and the connect page: take the state, swap the code, store. */
  async callback(code: string, state: string): Promise<{ email: string | null }> {
    await this.takeState(state);
    const { tokens, claims } = await this.exchange(code);
    await this.storeTokens(tokens, claims.email);
    return { email: claims.email };
  }

  async disconnect() {
    const [a] = await this.db.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_account where user_id = lifeos_uid()`);
    if (a) {
      try {
        await this.http("https://oauth2.googleapis.com/revoke", {
          method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: open(this.key, a.refresh_token_enc) }),
        });
      } catch { /* deleted below either way */ }
    }
    await this.db.query(`delete from google_account where user_id = lifeos_uid()`);
    await this.db.query(`delete from google_resources where user_id = lifeos_uid()`);
  }

  /** Gmail was just read for spends (for "last read 14 min ago" and the quiet-inbox check). */
  async markGmailRead() {
    await this.db.query(`update google_account set gmail_read_at = now() where user_id = lifeos_uid()`);
  }

  /** A fresh access token, refreshed when it's about to expire. */
  async accessToken(need: Feature): Promise<string> {
    const [a] = await this.db.query<{ scopes: string[]; refresh_token_enc: string; access_token_enc: string | null; fresh: boolean; needs_reconnect_at: string | null }>(
      `select scopes, refresh_token_enc, access_token_enc, coalesce(access_expires_at > now(), false) as fresh, needs_reconnect_at
       from google_account where user_id = lifeos_uid()`,
    );
    if (!a) throw new GoogleError("Google isn't connected. Connect it in Settings.");
    if (a.needs_reconnect_at) throw new GoogleError(RECONNECT);
    if (!FEATURE_SCOPES[need].every((s) => a.scopes.includes(s))) {
      throw new GoogleError(`Allow ${need} for Google in Settings first.`);
    }
    if (a.fresh && a.access_token_enc) return open(this.key, a.access_token_enc);
    const tok = await this.token({ grant_type: "refresh_token", refresh_token: open(this.key, a.refresh_token_enc) });
    await this.db.query(
      `update google_account set access_token_enc = $1, access_expires_at = now() + make_interval(secs => $2), updated_at = now()
       where user_id = lifeos_uid()`,
      [seal(this.key, tok.access_token), Math.max(0, (tok.expires_in ?? 3600) - 60)],
    );
    return tok.access_token;
  }

  private async token(params: Record<string, string>) {
    const res = await this.http("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...params, client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string; error?: string;
    };
    if (!res.ok || !body.access_token) {
      if (body.error === "invalid_grant" && params.grant_type === "refresh_token") {
        // Keep the connection and its settings; mark it so the app asks for a reconnect (one tap) instead
        // of Gmail quietly stopping. Reconnecting clears the mark.
        await this.db.query(`update google_account set needs_reconnect_at = coalesce(needs_reconnect_at, now()) where user_id = lifeos_uid()`);
        throw new GoogleError(RECONNECT);
      }
      throw new GoogleError(`Google sign-in failed (${body.error ?? res.status})`, 502);
    }
    return body as Tokens;
  }

  /** Signed request to a Google API; used by google/youtube.ts too. */
  async api<T>(need: Feature, url: string, init: RequestInit = {}): Promise<T> {
    const token = await this.accessToken(need);
    const res = await this.http(url, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers as Record<string, string>) },
    });
    if (res.status === 204) return null as T;
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new GoogleError(`Google ${need} request failed (${res.status})`, 502);
    return body as T;
  }

  // ---------- ids LifeOS keeps (calendar, playlists, cursors) ----------

  async resource(key: string): Promise<string | null> {
    const [r] = await this.db.query<{ value: string }>(`select value from google_resources where user_id = lifeos_uid() and key = $1`, [key]);
    return r?.value ?? null;
  }
  async setResource(key: string, value: string | null) {
    if (value == null) { await this.db.query(`delete from google_resources where user_id = lifeos_uid() and key = $1`, [key]); return; }
    await this.db.query(
      `insert into google_resources (key, value) values ($1, $2) on conflict (user_id, key) do update set value = excluded.value, updated_at = now()`,
      [key, value],
    );
  }

  // ---------- Calendar ----------

  /** The separate "LifeOS" calendar, made on first use so LifeOS never clutters the main one. */
  async calendarId(): Promise<string> {
    const known = await this.resource("calendar");
    if (known) return known;
    const cal = await this.api<{ id: string }>("calendar", "https://www.googleapis.com/calendar/v3/calendars", {
      method: "POST", body: JSON.stringify({ summary: "LifeOS", timeZone: this.cfg.timeZone, description: "Events and reminders added from LifeOS" }),
    });
    await this.setResource("calendar", cal.id);
    return cal.id;
  }

  /** Put an event or reminder on the primary calendar. Reminders become a 15-minute block. */
  async addToCalendar(item: Item): Promise<{ id: string; link: string }> {
    const start = item.event_start ?? item.remind_at;
    const allDay = !start && item.due_date;
    if (!start && !allDay) throw new GoogleError("This item has no date or time to put on the calendar.", 400);
    const tz = this.cfg.timeZone;
    const body = allDay
      ? { start: { date: item.due_date }, end: { date: nextDay(item.due_date!) } }
      : {
          start: { dateTime: start, timeZone: tz },
          end: { dateTime: item.event_end ?? new Date(Date.parse(start!) + (item.event_start ? 60 : 15) * 60_000).toISOString(), timeZone: tz },
        };
    const calendarId = await this.calendarId();
    const ev = await this.api<{ id: string; htmlLink: string }>(
      "calendar", `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
      {
        method: "POST",
        body: JSON.stringify({
          summary: item.title,
          description: [item.notes, item.original_text && item.original_text !== item.title ? `“${item.original_text}”` : null, "Added by LifeOS"]
            .filter(Boolean).join("\n\n"),
          location: item.place ?? undefined,
          ...body,
          extendedProperties: { private: { lifeosItemId: item.id } },
        }),
      },
    );
    return { id: ev.id, link: ev.htmlLink };
  }

  async removeFromCalendar(eventId: string) {
    try {
      const calendarId = await this.calendarId();
      await this.api("calendar", `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { method: "DELETE" });
    } catch (e) {
      // Already gone from the calendar is fine.
      if (!isGone(e)) throw e;
    }
  }

  // ---------- YouTube and YouTube Music ----------

  /** The private "LifeOS Watch" / "LifeOS Songs" playlist, made on first use. Songs play in YouTube Music too. */
  async playlistId(list: "watch" | "songs"): Promise<string> {
    const key = `playlist.${list}`;
    const known = await this.resource(key);
    if (known) return known;
    const pl = await this.api<{ id: string }>("youtube", "https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", {
      method: "POST",
      body: JSON.stringify({
        snippet: { title: list === "watch" ? "LifeOS Watch" : "LifeOS Songs", description: "Kept in step with your LifeOS list" },
        status: { privacyStatus: "private" },
      }),
    });
    await this.setResource(key, pl.id);
    return pl.id;
  }

  /** The video for a list item: its own YouTube link if it has one, else the top search result. */
  async findVideo(item: Pick<Item, "title" | "url" | "list" | "person">): Promise<{ id: string; title: string } | null> {
    const own = youtubeIdFromUrl(item.url);
    if (own) return { id: own, title: item.title };
    const q = [item.title, item.person, item.list === "watch" ? "trailer" : null].filter(Boolean).join(" ");
    const p = new URLSearchParams({ part: "snippet", type: "video", maxResults: "1", q, regionCode: "IN" });
    if (item.list === "songs") p.set("videoCategoryId", "10");
    const r = await this.api<{ items?: { id: { videoId: string }; snippet: { title: string } }[] }>(
      "youtube", `https://www.googleapis.com/youtube/v3/search?${p}`,
    );
    const v = r.items?.[0];
    return v ? { id: v.id.videoId, title: v.snippet.title } : null;
  }

  async addToPlaylist(list: "watch" | "songs", videoId: string): Promise<string> {
    const playlistId = await this.playlistId(list);
    try {
      const r = await this.api<{ id: string }>("youtube", "https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
        method: "POST",
        body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } }),
      });
      return r.id;
    } catch (e) {
      // The playlist was deleted in YouTube: make a new one once.
      if (!isGone(e)) throw e;
      await this.setResource(`playlist.${list}`, null);
      return this.addToPlaylist(list, videoId);
    }
  }

  async removeFromPlaylist(playlistItemId: string) {
    try {
      await this.api("youtube", `https://www.googleapis.com/youtube/v3/playlistItems?id=${encodeURIComponent(playlistItemId)}`, { method: "DELETE" });
    } catch (e) {
      if (!isGone(e)) throw e;
    }
  }

  // ---------- Gmail (read and drafts; LifeOS never sends) ----------

  async searchMail(q: string, max = 50): Promise<string[]> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    do {
      const p = new URLSearchParams({ q, maxResults: String(Math.min(100, max - ids.length)) });
      if (pageToken) p.set("pageToken", pageToken);
      const r = await this.api<{ messages?: { id: string }[]; nextPageToken?: string }>(
        "gmail", `https://gmail.googleapis.com/gmail/v1/users/me/messages?${p}`,
      );
      ids.push(...(r.messages ?? []).map((m) => m.id));
      pageToken = r.nextPageToken;
    } while (pageToken && ids.length < max);
    return ids;
  }

  async readMail(id: string): Promise<MailMessage> {
    const m = await this.api<GmailMessage>("gmail", `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`);
    const header = (n: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";
    return {
      id: m.id,
      at: new Date(Number(m.internalDate)).toISOString(),
      from: header("from"),
      subject: header("subject"),
      text: mailText(m.payload) || m.snippet || "",
    };
  }

  /** Save a draft in Gmail. LifeOS has no permission to send it; Saksham reviews and sends it himself. */
  async createDraft(d: { to?: string | null; subject: string; body: string }): Promise<{ id: string; link: string }> {
    const raw = [
      d.to ? `To: ${d.to}` : null,
      `Subject: =?UTF-8?B?${Buffer.from(d.subject, "utf8").toString("base64")}?=`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from(d.body, "utf8").toString("base64"),
    ].filter((l) => l !== null).join("\r\n");
    const r = await this.api<{ id: string; message: { id: string } }>("gmail", "https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST", body: JSON.stringify({ message: { raw: Buffer.from(raw, "utf8").toString("base64url") } }),
    });
    return { id: r.id, link: `https://mail.google.com/mail/u/0/#drafts?compose=${r.message.id}` };
  }

  async deleteDraft(id: string) {
    try {
      await this.api("gmail", `https://gmail.googleapis.com/gmail/v1/users/me/drafts/${encodeURIComponent(id)}`, { method: "DELETE" });
    } catch (e) {
      if (!isGone(e)) throw e;
    }
  }
}

export interface MailMessage { id: string; at: string; from: string; subject: string; text: string }
interface GmailPart { mimeType?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] }
interface GmailMessage { id: string; internalDate: string; snippet?: string; payload?: GmailPart }

/** Plain text of an email: the text/plain part, else the HTML part with tags stripped. */
export function mailText(part?: GmailPart): string {
  if (!part) return "";
  const decode = (d?: string) => (d ? Buffer.from(d, "base64url").toString("utf8") : "");
  const find = (p: GmailPart, type: string): string | null => {
    if (p.mimeType === type && p.body?.data) return decode(p.body.data);
    for (const c of p.parts ?? []) { const t = find(c, type); if (t) return t; }
    return null;
  };
  const plain = find(part, "text/plain");
  if (plain) return decodeEntities(plain).replace(/\s+/g, " ").trim();
  const html = find(part, "text/html");
  return html
    ? decodeEntities(html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
    : "";
}

/** HTML entities and invisible characters out: "&#8202;" (hair space), "1,&zwnj;00,&zwnj;000", "&#39;". */
export function decodeEntities(t: string): string {
  const named: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "'", lsquo: "'", zwnj: "", zwj: "" };
  return t
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n: string) => named[n.toLowerCase()] ?? m)
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad]/g, "")
    .replace(/[\u00a0\u2000-\u200a\u202f\u205f]/g, " ");
}

export function youtubeIdFromUrl(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : null;
}

const isGone = (e: unknown) => e instanceof GoogleError && /\((404|410)\)/.test(e.message);

function nextDay(d: string) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

/** Who signed in, from Google's id_token. It came straight from Google's token endpoint over TLS, so no signature check is needed. */
export function claimsFromIdToken(idToken?: string): GoogleClaims | null {
  if (!idToken) return null;
  try {
    const p = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8")) as {
      sub?: string; email?: string; email_verified?: boolean; name?: string; picture?: string;
    };
    if (!p.sub) return null;
    return { sub: p.sub, email: p.email ?? null, emailVerified: p.email_verified === true, name: p.name ?? null, picture: p.picture ?? null };
  } catch {
    return null;
  }
}

/** The email claim from Google's id_token. It came straight from Google over TLS, so no signature check is needed here. */
export function emailFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8")) as { email?: string };
    return payload.email ?? null;
  } catch {
    return null;
  }
}
