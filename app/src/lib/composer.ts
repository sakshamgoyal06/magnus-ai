import { emit, useTopic } from "./bus";
import type { ChatRow } from "./db";

/**
 * Lets Chat talk to the composer that lives in the tab bar: put words in the box (a suggestion),
 * or start editing a message you sent. The composer reads this with useComposer().
 */
export interface ComposerRequest {
  /** Words to put in the box. */
  text: string;
  /** Editing this message (the newest version of its turn). Null for a plain draft. */
  editing: ChatRow | null;
  /** Bumped on each request so the same words twice still land. */
  n: number;
}

let req: ComposerRequest | null = null;
let n = 0;

export function fillComposer(text: string) {
  req = { text, editing: null, n: ++n };
  emit("composer");
}
export function editInComposer(head: ChatRow, text: string) {
  req = { text, editing: head, n: ++n };
  emit("composer");
}
export function useComposer(): ComposerRequest | null {
  useTopic("composer");
  return req;
}
