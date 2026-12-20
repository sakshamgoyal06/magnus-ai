/** A share from another app waiting on the share sheet: handed from the root layout to /share. */
export interface PendingShare {
  url: string | null;
  /** Words that came with the share, without the link (a title, a caption, a tweet). */
  words: string | null;
  app: string | null;
  imageUris: string[];
}

let pending: PendingShare | null = null;

export function setPendingShare(s: PendingShare) { pending = s; }
export function takePendingShare(): PendingShare | null {
  const s = pending;
  pending = null;
  return s;
}
