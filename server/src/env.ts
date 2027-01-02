import { z } from "zod";

/** The health app's Supabase project. LifeOS must never connect to it. */
export const HEALTH_APP_PROJECT_REF = "uktsxijrewbqjcjnrfdv";

const schema = z.object({
  LIFEOS_DATABASE_URL: z.string().min(1),
  // The pre-accounts token: signs in as the owner until the app switches to Google sign-in. Optional now.
  LIFEOS_OWNER_TOKEN: z.string().min(24, "LIFEOS_OWNER_TOKEN must be at least 24 characters").optional(),
  // Google sign-in with this email claims the owner account (all data from before accounts existed).
  LIFEOS_OWNER_EMAIL: z.string().email().optional(),
  // Who may make a new account: anyone, invite code holders, or nobody.
  LIFEOS_SIGNUP: z.enum(["open", "invite", "closed"]).default("invite"),
  // Stop all AI calls once the estimated spend in the last 24 hours crosses this (USD).
  LIFEOS_DAILY_AI_BUDGET_USD: z.coerce.number().positive().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  // Haiku tidies voice notes (misheard Hinglish, names, punctuation) before filing. "off" files them as heard.
  LIFEOS_VOICE_TIDY: z.enum(["on", "off"]).default("on"),
  // The model that finds stored things by meaning (ai/embed.ts). The Dockerfile puts it there; "off" searches by words only.
  LIFEOS_MEANING_DIR: z.string().default("/app/models/meaning"),
  // Captures go code → Haiku → Sonnet (see ai/router.ts). Opus is not used for captures.
  LIFEOS_MODEL_FAST: z.string().default("claude-haiku-5-5"),
  LIFEOS_MODEL_SMART: z.string().default("claude-sonnet-5-5"),
  LIFEOS_CAPTURE_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  /** Haiku (the everyday chat tier) answers without thinking first: about 3x fewer tokens to wait for. "adaptive" turns it back on. */
  LIFEOS_FAST_THINKING: z.enum(["off", "adaptive"]).default("off"),
  LIFEOS_TZ: z.string().default("Asia/Kolkata"),
  // Goal check: how many days between Magnus's reviews of goals vs. what actually happened. 0 turns it off.
  LIFEOS_REVIEW_EVERY_DAYS: z.coerce.number().int().min(0).max(30).default(3),
  // Google sign-in (optional; all four turn it on). See the "LifeOS Google sign-in" design doc.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  LIFEOS_PUBLIC_URL: z.string().url().optional(),
  LIFEOS_TOKEN_KEY: z.string().optional(),
  // The Board's pictures: the LifeOS Supabase project's URL and service role key (Storage, private "board" bucket).
  LIFEOS_SUPABASE_URL: z.string().url().optional(),
  LIFEOS_SUPABASE_SERVICE_KEY: z.string().optional(),
  // Places: Google Maps Platform key for Places API (New) and Routes API, restricted to those two APIs.
  GOOGLE_MAPS_SERVER_KEY: z.string().optional(),
  // Magnus Health link. Each person's read-only `lifeos` token lives on their health_summaries row;
  // this one is only the owner's fallback. LifeOS never reads the health database.
  HEALTH_APP_TOKEN: z.string().startsWith("mgt_", "HEALTH_APP_TOKEN is the health app's LifeOS token (mgt_…)").optional(),
  HEALTH_APP_URL: z.string().url().default("https://crewai-production-c221.up.railway.app"),
  PORT: z.coerce.number().default(8080),
});

export type Env = z.infer<typeof schema>;

export function assertNotHealthDatabase(url: string): void {
  if (url.includes(HEALTH_APP_PROJECT_REF)) {
    throw new Error(
      "LIFEOS_DATABASE_URL points at the health app's Supabase project. LifeOS has its own database; refusing to start.",
    );
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // A variable left blank in Railway counts as not set.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const env = schema.parse(cleaned);
  assertNotHealthDatabase(env.LIFEOS_DATABASE_URL);
  if (env.LIFEOS_SUPABASE_URL) assertNotHealthDatabase(env.LIFEOS_SUPABASE_URL);
  return env;
}
