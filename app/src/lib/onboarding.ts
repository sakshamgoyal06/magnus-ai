import { getKv, setKv } from "./db";

/**
 * Whether this phone has been through the first-run journey for the signed-in account. Local on purpose:
 * every account sees it once on each new phone, the owner too, even when the server already knows them.
 * Signing out wipes the phone's data, so the next sign-in sees it again. Profile → Replay onboarding resets it.
 */
const KEY = "onboarding.done";
export const onboardingDone = () => !!getKv<boolean>(KEY);
export const markOnboardingDone = () => setKv(KEY, true);
