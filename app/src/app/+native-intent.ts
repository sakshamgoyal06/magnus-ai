// Share to LifeOS arrives as a deep link from expo-share-intent; send it to Chat, where the root layout files it.
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  try {
    if (path.includes("dataUrl=")) return "/chat";
    return path;
  } catch {
    return "/";
  }
}
