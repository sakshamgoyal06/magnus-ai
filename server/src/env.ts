import { z } from "zod";

/** The health app's Supabase project. LifeOS must never connect to it. */
export const HEALTH_APP_PROJECT_REF = "uktsxijrewbqjcjnrfdv";

const schema = z.object({
  LIFEOS_DATABASE_URL: z.string().min(1),
  LIFEOS_OWNER_TOKEN: z.string().min(24, "LIFEOS_OWNER_TOKEN must be at least 24 characters"),
  ANTHROPIC_API_KEY: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  // Captures go code → Haiku → Sonnet (see ai/router.ts). Opus is not used for captures.
  LIFEOS_MODEL_FAST: z.string().default("claude-haiku-5-5"),
  LIFEOS_MODEL_SMART: z.string().default("claude-sonnet-5-5"),
  LIFEOS_CAPTURE_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  LIFEOS_TZ: z.string().default("Asia/Kolkata"),
  // Google sign-in (optional; all four turn it on). See the "LifeOS Google sign-in" design doc.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  LIFEOS_PUBLIC_URL: z.string().url().optional(),
  LIFEOS_TOKEN_KEY: z.string().optional(),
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
  const env = schema.parse(source);
  assertNotHealthDatabase(env.LIFEOS_DATABASE_URL);
  return env;
}
