import { z } from "zod";

/** The health app's Supabase project. LifeOS must never connect to it. */
export const HEALTH_APP_PROJECT_REF = "uktsxijrewbqjcjnrfdv";

const schema = z.object({
  LIFEOS_DATABASE_URL: z.string().min(1),
  LIFEOS_OWNER_TOKEN: z.string().min(24, "LIFEOS_OWNER_TOKEN must be at least 24 characters"),
  ANTHROPIC_API_KEY: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  LIFEOS_CAPTURE_MODEL: z.string().default("claude-opus-5-5"),
  LIFEOS_CAPTURE_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  LIFEOS_TZ: z.string().default("Asia/Kolkata"),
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
