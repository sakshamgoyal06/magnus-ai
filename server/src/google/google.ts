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
  basic: ["openid", "https://www.googleapis.com/auth/userinfo.email"],
  calendar: ["https://www.googleapis.com/auth/calendar.events"],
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

export class GoogleError extends Error {
  constructor(message: string, public status = 409) { super(message); }
}

export class Google {
  private key: Buffer;
  constructor(private db: Db, private cfg: GoogleConfig, private http: Fetch = fetch) {
    this.key = parseKey(cfg.tokenKey);
  }

  get redirectUri() { return `${this.cfg.publicUrl.replace(/\/$/, "")}/google/callback`; }

  async status() {
    const [a] = await this.db.query<{ email: string | null; scopes: string[]; connected_at: string }>(
      `select email, scopes, connected_at from google_account where id = 1`,
    );
    const has = (f: Feature) => !!a && FEATURE_SCOPES[f].every((s) => a.scopes.includes(s));
    return {
      configured: true,
      connected: !!a,
      email: a?.email ?? null,
      connectedAt: a?.connected_at ?? null,
      features: Object.fromEntries(FEATURES.map((f) => [f, has(f)])) as Record<Feature, boolean>,
    };
  }

  /** A one-time sign-in link for the app to open in the browser. */
  async authUrl(features: Feature[]): Promise<string> {
    const scopes = [...FEATURE_SCOPES.basic, ...features.flatMap((f) => FEATURE_SCOPES[f])];
    const state = randomBytes(24).toString("base64url");
    await this.db.query(`delete from google_auth_states where created_at < now() - interval '10 minutes'`);
    await this.db.query(`insert into google_auth_states (state, scopes) values ($1, $2)`, [state, scopes]);
    const p = new URLSearchParams({
      client_id: this.cfg.clientId,
      redirect_uri: this.redirectUri,
      response_type: "code",
      scope: scopes.join(" "),
      access_type: "offline",
      include_granted_scopes: "true",
      prompt: "consent",
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  }

  /** Google sends the browser back here with a code; swap it for tokens and keep them sealed. */
  async callback(code: string, state: string): Promise<{ email: string | null }> {
    const [st] = await this.db.query<{ state: string }>(
      `delete from google_auth_states where state = $1 and created_at > now() - interval '10 minutes' returning state`, [state],
    );
    if (!st) throw new GoogleError("This sign-in link has expired. Start again from LifeOS Settings.", 400);
    const tok = await this.token({ grant_type: "authorization_code", code, redirect_uri: this.redirectUri });
    const email = emailFromIdToken(tok.id_token);
    const scopes = (tok.scope ?? "").split(" ").filter(Boolean);
    const [prev] = await this.db.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_account where id = 1`);
    const refresh = tok.refresh_token ? seal(this.key, tok.refresh_token) : prev?.refresh_token_enc;
    if (!refresh) throw new GoogleError("Google didn't send a long-lived sign-in. Disconnect and connect again.", 400);
    await this.db.query(
      `insert into google_account (id, email, scopes, refresh_token_enc, access_token_enc, access_expires_at)
       values (1, $1, $2, $3, $4, now() + make_interval(secs => $5))
       on conflict (id) do update set email = coalesce(excluded.email, google_account.email), scopes = excluded.scopes,
         refresh_token_enc = excluded.refresh_token_enc, access_token_enc = excluded.access_token_enc,
         access_expires_at = excluded.access_expires_at, updated_at = now()`,
      [email, scopes, refresh, seal(this.key, tok.access_token), Math.max(0, (tok.expires_in ?? 3600) - 60)],
    );
    return { email };
  }

  async disconnect() {
    const [a] = await this.db.query<{ refresh_token_enc: string }>(`select refresh_token_enc from google_account where id = 1`);
    if (a) {
      try {
        await this.http("https://oauth2.googleapis.com/revoke", {
          method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: open(this.key, a.refresh_token_enc) }),
        });
      } catch { /* deleted below either way */ }
    }
    await this.db.query(`delete from google_account where id = 1`);
  }

  /** A fresh access token, refreshed when it's about to expire. */
  async accessToken(need: Feature): Promise<string> {
    const [a] = await this.db.query<{ scopes: string[]; refresh_token_enc: string; access_token_enc: string | null; fresh: boolean }>(
      `select scopes, refresh_token_enc, access_token_enc, coalesce(access_expires_at > now(), false) as fresh
       from google_account where id = 1`,
    );
    if (!a) throw new GoogleError("Google isn't connected. Connect it in Settings.");
    if (!FEATURE_SCOPES[need].every((s) => a.scopes.includes(s))) {
      throw new GoogleError(`Allow ${need} for Google in Settings first.`);
    }
    if (a.fresh && a.access_token_enc) return open(this.key, a.access_token_enc);
    const tok = await this.token({ grant_type: "refresh_token", refresh_token: open(this.key, a.refresh_token_enc) });
    await this.db.query(
      `update google_account set access_token_enc = $1, access_expires_at = now() + make_interval(secs => $2), updated_at = now() where id = 1`,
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
      if (body.error === "invalid_grant") {
        await this.db.query(`delete from google_account where id = 1`);
        throw new GoogleError("Google sign-in has expired or was removed. Connect Google again in Settings.");
      }
      throw new GoogleError(`Google sign-in failed (${body.error ?? res.status})`, 502);
    }
    return body as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string; id_token?: string };
  }

  private async api<T>(need: Feature, url: string, init: RequestInit = {}): Promise<T> {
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

  // ---------- Calendar ----------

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
    const ev = await this.api<{ id: string; htmlLink: string }>(
      "calendar", "https://www.googleapis.com/calendar/v3/calendars/primary/events",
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
      await this.api("calendar", `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`, { method: "DELETE" });
    } catch (e) {
      // Already gone from the calendar is fine.
      if (!(e instanceof GoogleError && /\((404|410)\)/.test(e.message))) throw e;
    }
  }
}

function nextDay(d: string) {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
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
