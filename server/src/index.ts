import { ClaudeBrain } from "./ai/claude.js";
import { ClaudeJournaler, RoutedJournaler } from "./ai/journal.js";
import { RoutedBrain } from "./ai/router.js";
import { ElevenLabsTranscriber } from "./ai/transcribe.js";
import { ClaudePlanSayer } from "./ai/planSay.js";
import { ClaudeTidier } from "./ai/tidy.js";
import { localEmbedder } from "./ai/embed.js";
import { createApp } from "./app.js";
import { GoogleMaps } from "./google/maps.js";
import { cachedPreview } from "./domain/linkPreview.js";
import { createPgDb } from "./db/db.js";
import { loadEnv } from "./env.js";
import { Google } from "./google/google.js";
import { ClaudeMail } from "./ai/gmail.js";
import { runAllJobs } from "./jobs.js";
import { ClaudeReviewer, RoutedReviewer } from "./ai/review.js";
import { ClaudeBoardCoach } from "./ai/board.js";
import { ClaudeYearCoach } from "./ai/newYear.js";
import { ClaudePathCoach, RoutedPathCoach } from "./ai/path.js";
import { SupabasePhotoStore } from "./domain/boardPhotos.js";
import { ClaudeWhatNow, RoutedWhatNow } from "./ai/whatNowAi.js";

const env = loadEnv();
const db = createPgDb(env.LIFEOS_DATABASE_URL);
// Journal: Haiku structures each entry; Sonnet only for long entries, retries and the Sunday note.
const journaler = new RoutedJournaler({
  fast: new ClaudeJournaler({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: "low" }),
  smart: new ClaudeJournaler({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: "low" }),
});
const google = env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.LIFEOS_PUBLIC_URL && env.LIFEOS_TOKEN_KEY
  ? new Google(db, {
      clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, publicUrl: env.LIFEOS_PUBLIC_URL,
      tokenKey: env.LIFEOS_TOKEN_KEY, timeZone: env.LIFEOS_TZ,
    }, fetch, db)
  : null;
// Haiku reads the few bank emails code can't, and writes Gmail drafts.
const mail = new ClaudeMail({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST });
// Goal check: Haiku reads the gathered facts; Sonnet only if Haiku's answer doesn't validate.
const reviewer = new RoutedReviewer({
  fast: new ClaudeReviewer({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: "medium" }),
  smart: new ClaudeReviewer({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: "low" }),
});
// The Board: pictures in the LifeOS project's private bucket; Haiku writes the tap options.
const photos = env.LIFEOS_SUPABASE_URL && env.LIFEOS_SUPABASE_SERVICE_KEY
  ? new SupabasePhotoStore(env.LIFEOS_SUPABASE_URL, env.LIFEOS_SUPABASE_SERVICE_KEY)
  : null;
const boardCoach = new ClaudeBoardCoach({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST });
const yearCoach = new ClaudeYearCoach({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST });
// A goal's path: Haiku asks the questions and splits a step; Sonnet writes the plan itself (a few times a month per goal).
const pathCoach = new RoutedPathCoach({
  fast: new ClaudePathCoach({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: "low" }),
  smart: new ClaudePathCoach({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: "medium" }),
});
// What now: Haiku writes the why line and tags tasks; Sonnet writes the weekly taste summary only.
const whatNow = new RoutedWhatNow({
  fast: new ClaudeWhatNow({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: "low" }),
  smart: new ClaudeWhatNow({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: "low" }),
});
const embedder = localEmbedder(env.LIFEOS_MEANING_DIR);
if (!embedder) console.warn("Search by meaning is off: no model at LIFEOS_MEANING_DIR. Stored things are found by their words only.");
const app = createApp({
  embedder,
  preview: (url) => cachedPreview(url),
  // Places: map search and day routes. Without the key, pins still work and search says it isn't set up.
  maps: env.GOOGLE_MAPS_SERVER_KEY ? new GoogleMaps(env.GOOGLE_MAPS_SERVER_KEY) : null,
  photos,
  boardCoach,
  yearCoach,
  pathCoach,
  whatNow,
  mail,
  reviewer,
  reviewEveryDays: env.LIFEOS_REVIEW_EVERY_DAYS,
  db,
  brain: new RoutedBrain({
    fast: new ClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: env.LIFEOS_CAPTURE_EFFORT, thinking: env.LIFEOS_FAST_THINKING }),
    smart: new ClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: env.LIFEOS_CAPTURE_EFFORT }),
  }),
  journaler,
  google,
  // Voice notes: Haiku fixes what the phone's recognizer misheard before filing. LIFEOS_VOICE_TIDY=off turns it off.
  planSayer: new ClaudePlanSayer({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST }),
  tidier: env.LIFEOS_VOICE_TIDY === "off" ? null : new ClaudeTidier({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST }),
  transcriber: env.ELEVENLABS_API_KEY ? new ElevenLabsTranscriber(env.ELEVENLABS_API_KEY) : null,
  ownerToken: env.LIFEOS_OWNER_TOKEN ?? null,
  ownerEmail: env.LIFEOS_OWNER_EMAIL ?? null,
  signup: env.LIFEOS_SIGNUP,
  aiBudgetUsd: env.LIFEOS_DAILY_AI_BUDGET_USD ?? null,
  timeZone: env.LIFEOS_TZ,
});

// Per-user jobs (resume triggers, Sunday journal note, goal check, hourly Gmail spends, the health app
// summary every 30 minutes), checked every 10 minutes.
// Each person's token is on their health_summaries row; HEALTH_APP_TOKEN is the owner's fallback.
const health = { url: env.HEALTH_APP_URL, ownerToken: env.HEALTH_APP_TOKEN ?? null };
const tick = () => runAllJobs(db, { journaler, google, mail, reviewer, reviewEveryDays: env.LIFEOS_REVIEW_EVERY_DAYS, whatNow, health }).catch((e) => console.error("jobs failed", e));
setInterval(tick, 10 * 60_000);
void tick();

app.listen(env.PORT, () => console.log(`LifeOS server on :${env.PORT}`));
