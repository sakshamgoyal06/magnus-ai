import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Db } from "../db/db.js";
import type { GoogleClaims } from "../google/google.js";

/**
 * Accounts and sessions. Everything here runs on the server's own connection (`root`), because
 * it happens before anyone is signed in or across users. User data never goes through here.
 */

export interface AuthUser {
  id: string;
  email: string | null;
  name: string | null;
  picture: string | null;
  role: "user" | "admin";
  status: "active" | "disabled";
  timeZone: string;
  onboarded: boolean;
  isOwner: boolean;
}

export type SignupMode = "open" | "invite" | "closed";

export class AuthError extends Error {
  constructor(public code: "invite_required" | "signup_closed" | "disabled" | "email_unverified" | "bad_code", message: string, public status = 403) {
    super(message);
  }
}

const SESSION_DAYS = 90;
export const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const token = (bytes = 32) => randomBytes(bytes).toString("base64url");

type UserRow = {
  id: string; email: string | null; name: string | null; picture: string | null; role: "user" | "admin";
  status: "active" | "disabled"; time_zone: string; onboarded: boolean; is_owner: boolean;
};
const USER_COLS = `u.id, u.email, u.name, u.picture, u.role, u.status, u.time_zone, u.onboarded, u.is_owner`;
export const toUser = (u: UserRow): AuthUser => ({
  id: u.id, email: u.email, name: u.name, picture: u.picture, role: u.role, status: u.status,
  timeZone: u.time_zone, onboarded: u.onboarded, isOwner: u.is_owner,
});

/** Who is calling: a session token, or (until Saksham switches over) the old owner token. */
export async function userFromBearer(root: Db, header: string | undefined, ownerToken: string | null): Promise<AuthUser | null> {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  if (!m) return null;
  const t = m[1];
  if (ownerToken) {
    const a = Buffer.from(t), b = Buffer.from(ownerToken);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      const [u] = await root.query<UserRow>(`select ${USER_COLS} from users u where u.is_owner`);
      return u && u.status === "active" ? toUser(u) : null;
    }
  }
  const [u] = await root.query<UserRow & { session_id: string; stale: boolean }>(
    `select ${USER_COLS}, s.id as session_id, s.last_used_at < now() - interval '1 hour' as stale
     from sessions s join users u on u.id = s.user_id
     where s.token_hash = $1 and s.expires_at > now()`,
    [hash(t)],
  );
  if (!u || u.status !== "active") return null;
  if (u.stale) {
    // Sliding expiry, touched at most hourly so most requests don't write.
    await Promise.all([root.query(
      `update sessions set last_used_at = now(), expires_at = now() + make_interval(days => $2) where id = $1`,
      [u.session_id, SESSION_DAYS],
    ), root.query(`update users set last_seen_at = now() where id = $1`, [u.id])]);
  }
  return toUser(u);
}

/**
 * Google said who this is. Find their account, claim the owner account by email, or make a new
 * one if sign-ups allow it. Returns the user id.
 */
export async function userForGoogle(
  root: Db, c: GoogleClaims, o: { ownerEmail: string | null; signup: SignupMode; invite: string | null },
): Promise<AuthUser> {
  return root.transaction(async (tx) => {
    const [known] = await tx.query<UserRow>(`select ${USER_COLS} from users u where u.google_sub = $1`, [c.sub]);
    if (known) {
      if (known.status !== "active") throw new AuthError("disabled", "This LifeOS account is turned off. Contact the LifeOS team.");
      const [u] = await tx.query<UserRow>(
        `update users u set email = $2, name = coalesce(u.name, $3), picture = $4, last_seen_at = now() where u.id = $1 returning ${USER_COLS}`,
        [known.id, c.email, c.name, c.picture],
      );
      return toUser(u);
    }
    if (!c.emailVerified || !c.email) throw new AuthError("email_unverified", "Use a Google account with a verified email address.");

    if (o.ownerEmail && c.email.toLowerCase() === o.ownerEmail.toLowerCase()) {
      const [u] = await tx.query<UserRow>(
        `update users u set google_sub = $1, email = $2, name = coalesce(u.name, $3), picture = $4, last_seen_at = now()
         where u.is_owner and u.google_sub is null returning ${USER_COLS}`,
        [c.sub, c.email, c.name, c.picture],
      );
      if (u) return toUser(u);
    }

    const [sameEmail] = await tx.query<{ id: string }>(`select id from users where lower(email) = lower($1)`, [c.email]);
    if (sameEmail) throw new AuthError("disabled", "This email already has a LifeOS account under a different Google sign-in.");

    let invite: string | null = null;
    if (o.signup === "closed") throw new AuthError("signup_closed", "LifeOS isn't taking new sign-ups right now.");
    if (o.signup === "invite") {
      const code = (o.invite ?? "").trim().toUpperCase();
      const [used] = code
        ? await tx.query<{ code: string }>(`update invites set uses_left = uses_left - 1 where code = $1 and uses_left > 0 returning code`, [code])
        : [];
      if (!used) throw new AuthError("invite_required", code ? "That invite code isn't valid or has been used." : "LifeOS is invite-only for now. Enter your invite code.");
      invite = used.code;
    }
    const [u] = await tx.query<UserRow>(
      `insert into users as u (google_sub, email, name, picture, invite_code, last_seen_at) values ($1, $2, $3, $4, $5, now())
       returning ${USER_COLS}`,
      [c.sub, c.email, c.name, c.picture, invite],
    );
    return toUser(u);
  });
}

/** A one-time code the app swaps for a session (valid 2 minutes). */
export async function newAuthCode(root: Db, userId: string): Promise<string> {
  const code = token(24);
  await root.query(`delete from auth_codes where created_at < now() - interval '2 minutes'`);
  await root.query(`insert into auth_codes (code_hash, user_id) values ($1, $2)`, [hash(code), userId]);
  return code;
}

export async function exchangeCode(root: Db, code: string, device: string | null): Promise<{ token: string; user: AuthUser }> {
  const [c] = await root.query<{ user_id: string }>(
    `delete from auth_codes where code_hash = $1 and created_at > now() - interval '2 minutes' returning user_id`, [hash(code)],
  );
  if (!c) throw new AuthError("bad_code", "That sign-in has expired. Sign in again.", 400);
  const t = token();
  await root.query(
    `insert into sessions (user_id, token_hash, device, expires_at) values ($1, $2, $3, now() + make_interval(days => $4))`,
    [c.user_id, hash(t), device?.slice(0, 120) ?? null, SESSION_DAYS],
  );
  const [u] = await root.query<UserRow>(`select ${USER_COLS} from users u where u.id = $1`, [c.user_id]);
  return { token: t, user: toUser(u) };
}

export async function signOut(root: Db, header: string | undefined) {
  const m = /^Bearer (.+)$/.exec(header ?? "");
  if (m) await root.query(`delete from sessions where token_hash = $1`, [hash(m[1])]);
}

export async function signOutAll(root: Db, userId: string) {
  await root.query(`delete from sessions where user_id = $1`, [userId]);
}

/** Delete an account and, through the foreign keys, every row that belongs to it. */
export async function deleteAccount(root: Db, userId: string) {
  await root.query(`delete from users where id = $1`, [userId]);
}

export async function newInvite(root: Db, by: string, uses: number, note: string | null): Promise<string> {
  const code = randomBytes(5).toString("hex").toUpperCase();
  await root.query(`insert into invites (code, uses_left, note, created_by) values ($1, $2, $3, $4)`, [code, uses, note, by]);
  return code;
}

/** The app sends the browser back to LifeOS only, never to a web page. */
export function safeAppRedirect(v: unknown): string {
  const s = typeof v === "string" ? v : "";
  return /^(lifeos|exp|exps):\/\/[\w.\-:/]*$/.test(s) ? s : "lifeos://auth";
}
