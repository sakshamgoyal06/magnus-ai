import { authSessionOpen } from "../lib/authSession";

// Share to LifeOS arrives as a deep link from expo-share-intent; open Chat underneath and the root layout opens the share sheet on top.
// Google sign-in and permission links come back to the in-app browser call that opened them; while that call is
// waiting, don't also open a screen. If the app was restarted in between, /auth and /google finish the job.
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  try {
    if (path.includes("dataUrl=")) return "/chat";
    if (!initial && authSessionOpen() && /^(lifeos:\/\/|\/)(auth|google)\b/.test(path)) return null;
    return path;
  } catch {
    return "/";
  }
}
