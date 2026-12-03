import { ClaudeBrain } from "./ai/claude.js";
import { ClaudeJournaler, RoutedJournaler } from "./ai/journal.js";
import { RoutedBrain } from "./ai/router.js";
import { ElevenLabsTranscriber } from "./ai/transcribe.js";
import { createApp } from "./app.js";
import { createPgDb } from "./db/db.js";
import { weeklyReflection } from "./domain/journal.js";
import { runResumeTriggers } from "./domain/resume.js";
import { localDate } from "./domain/time.js";
import { loadEnv } from "./env.js";
import { Google } from "./google/google.js";
import { ClaudeMail } from "./ai/gmail.js";
import { syncGmailSpends } from "./domain/spends.js";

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
    })
  : null;
// Haiku reads the few bank emails code can't, and writes Gmail drafts.
const mail = new ClaudeMail({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST });
const app = createApp({
  mail,
  db,
  brain: new RoutedBrain({
    fast: new ClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: env.LIFEOS_CAPTURE_EFFORT }),
    smart: new ClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: env.LIFEOS_CAPTURE_EFFORT }),
  }),
  journaler,
  google,
  transcriber: env.ELEVENLABS_API_KEY ? new ElevenLabsTranscriber(env.ELEVENLABS_API_KEY) : null,
  ownerToken: env.LIFEOS_OWNER_TOKEN,
  timeZone: env.LIFEOS_TZ,
});

// Daily jobs run once per date (job_runs keeps a key per day), checked every 10 minutes.
async function tick() {
  const today = localDate(new Date(), env.LIFEOS_TZ);
  const [claimed] = await db.query(
    `insert into job_runs (job, run_on) values ('resume_triggers', $1) on conflict do nothing returning job`, [today],
  );
  if (claimed) await runResumeTriggers(db, today);
  // Sunday evening (after 18:00 local), once: a short note on the week's journal.
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: env.LIFEOS_TZ, hour: "2-digit", hour12: false }).format(new Date()));
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: env.LIFEOS_TZ, weekday: "short" }).format(new Date());
  if (weekday === "Sun" && hour >= 18) {
    const [weekly] = await db.query(
      `insert into job_runs (job, run_on) values ('journal_weekly', $1) on conflict do nothing returning job`, [today],
    );
    if (weekly) await weeklyReflection(db, journaler, today);
  }
  // Spends from bank emails, once an hour, when Gmail is connected.
  if (google && (await google.status()).features.gmail) {
    const [spends] = await db.query(
      `insert into job_runs (job, run_on) values ($1, $2) on conflict do nothing returning job`, [`gmail_spends_${hour}`, today],
    );
    if (spends) await syncGmailSpends(db, google, mail);
  }
}
setInterval(() => { tick().catch((e) => console.error("job failed", e)); }, 10 * 60_000);
tick().catch((e) => console.error("job failed", e));

app.listen(env.PORT, () => console.log(`LifeOS server on :${env.PORT}`));
