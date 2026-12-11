import { getKv, setKv } from "./db";

/**
 * Whether this phone has been through the first-run journey. For a Google account the server's `onboarded`
 * flag decides (see the root layout) and this is set to match; the owner-token connection has only this.
 * Profile → Replay onboarding shows it again.
 */
const KEY = "onboarding.done";
export const onboardingDone = () => !!getKv<boolean>(KEY);
export const markOnboardingDone = () => setKv(KEY, true);
