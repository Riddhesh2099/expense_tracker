import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaV3Provider } from "firebase/app-check";
import { getAuth, signOut } from "firebase/auth";
import { clearIndexedDbPersistence, initializeFirestore, persistentLocalCache, persistentMultipleTabManager, terminate } from "firebase/firestore";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const missingConfig = Object.entries(firebaseConfig)
  .filter(([, value]) => !value)
  .map(([key]) => key);

export const hasFirebaseConfig = missingConfig.length === 0;
export const missingFirebaseConfig = missingConfig;

export const app = hasFirebaseConfig ? initializeApp(firebaseConfig) : null;

// App Check: proves requests come from this app (not a script with a stolen-looking web key), so Firestore can
// refuse quota-burning traffic once enforcement is on in the Firebase console. Off until a reCAPTCHA v3 site key
// is configured. In dev, a debug token is printed to the console; register it under App Check > Manage debug tokens.
// ponytail: enforcing App Check on Firestore also blocks the `ridv` CLI (plain REST, no App Check token) — keep it
// in monitoring mode, or give the CLI a debug token, before turning enforcement on.
const recaptchaSiteKey = import.meta.env.VITE_RECAPTCHA_SITE_KEY;
if (app && recaptchaSiteKey) {
  if (import.meta.env.DEV) (self as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  initializeAppCheck(app, { provider: new ReCaptchaV3Provider(recaptchaSiteKey), isTokenAutoRefreshEnabled: true });
}
export const auth = app ? getAuth(app) : null;
// Persistent local cache: data you've seen opens offline, and writes made offline are queued on this device and
// synced when the connection is back. The cache holds personal expenses in plaintext, so signing out wipes it (below).
export const db = app ? initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }) : null;

/** Sign out AND wipe this device's offline copy of the data, so the next person on a shared device can't read it. */
export async function signOutAndWipeDevice() {
  if (auth) await signOut(auth);
  if (db) {
    await terminate(db);
    await clearIndexedDbPersistence(db).catch(() => {}); // another tab still open: it's cleared on that tab's sign-out
  }
  window.location.assign("/"); // fresh Firestore instance on reload
}
