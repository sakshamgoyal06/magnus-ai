/**
 * True while the app itself is waiting on a Google page (sign-in or a permission) in the in-app browser.
 * The browser hands the lifeos://auth or lifeos://google link straight back to that call, so the router
 * should not also open a screen for it. Kept dependency-free: +native-intent loads it very early.
 */
let open = false;
export function setAuthSessionOpen(v: boolean) { open = v; }
export function authSessionOpen() { return open; }
