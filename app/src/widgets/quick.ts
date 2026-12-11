import { getConnection, setConnection } from "../lib/api";
import { chatRow } from "../lib/db";
import { journalPrefix, widgetFlash, type QuickCapture } from "../lib/logic";
import { preparePhoto } from "../lib/photos";
import { loadConnection } from "../lib/settings";
import { capture, flush } from "../lib/sync";
import type { Flash } from "./widgets";

export { parseQuick } from "../lib/logic";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Runs with the app closed: queue the capture exactly like the in-app capture bar (so it's in Chat, works
 * offline and files itself), send it, and wait for Magnus's answer. The widget's background task has 30 s
 * in all, so after 18 s the answer is left for Chat.
 */
export async function sendQuick(q: QuickCapture): Promise<Flash> {
  if (!getConnection()) setConnection(await loadConnection());
  const said = q.text ?? (q.imageUri ? "📷 Photo" : null);
  if (!getConnection()) return { state: "failed", said, reply: "Open LifeOS and sign in first." };

  // "journal: …" / "diary: …" goes to the journal, as in the app.
  const diary = q.text && !q.imageUri ? journalPrefix(q.text) : null;
  if (diary) {
    const { journal } = await import("../lib/journal");
    await journal({ kind: q.kind === "voice" ? "voice" : "text", text: diary });
    return { state: "reply", said, reply: "Kept in your journal." };
  }

  const imageUris = q.imageUri ? [await preparePhoto(q.imageUri)] : [];
  const kind = imageUris.length ? "photo" : q.kind === "voice" ? "voice" : "text";
  const id = await capture({ kind, text: q.text ?? null, imageUris });
  await Promise.race([flush(), sleep(18_000)]);
  return widgetFlash(said, chatRow(id), chatRow(`${id}:r`));
}
