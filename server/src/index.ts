import { ClaudeBrain } from "./ai/claude.js";
import { RoutedBrain } from "./ai/router.js";
import { ElevenLabsTranscriber } from "./ai/transcribe.js";
import { createApp } from "./app.js";
import { createPgDb } from "./db/db.js";
import { runResumeTriggers } from "./domain/resume.js";
import { localDate } from "./domain/time.js";
import { loadEnv } from "./env.js";

const env = loadEnv();
const db = createPgDb(env.LIFEOS_DATABASE_URL);
const app = createApp({
  db,
  brain: new RoutedBrain({
    fast: new ClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_FAST, effort: env.LIFEOS_CAPTURE_EFFORT }),
    smart: new ClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.LIFEOS_MODEL_SMART, effort: env.LIFEOS_CAPTURE_EFFORT }),
  }),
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
}
setInterval(() => { tick().catch((e) => console.error("job failed", e)); }, 10 * 60_000);
tick().catch((e) => console.error("job failed", e));

app.listen(env.PORT, () => console.log(`LifeOS server on :${env.PORT}`));
