// Trip codes kept on this device (the server never sees them), and turning a code into the trip's key.
import { db } from "./firebase";
import { doc, getDoc } from "./store";
import { lookupId, unwrapTripKey } from "./tripCrypto";
import type { Place } from "./weather";

/** What's inside a trip doc's ciphertext. */
export type TripMeta = { name: string; currency: string; place?: Place };

const CODES = "ridv-trip-codes";

export function savedCodes(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CODES) ?? "{}");
  } catch {
    return {};
  }
}

// ponytail: codes sit in localStorage (readable by any script on this origin); a passphrase-wrapped store
// would survive XSS better, at the cost of typing a passphrase per device.
export function rememberCode(tripId: string, code: string | null) {
  const all = savedCodes();
  if (code) all[tripId] = code;
  else delete all[tripId];
  try {
    localStorage.setItem(CODES, JSON.stringify(all));
  } catch {
    // storage blocked: the trip works until the tab closes
  }
}

export async function keyFor(tripId: string, code: string) {
  if (!db) throw new Error("Not connected.");
  const snap = await getDoc(doc(db, "tripCodes", await lookupId(code)));
  if (!snap.exists() || snap.data()?.tripId !== tripId) throw new Error("That code doesn't open this trip.");
  return unwrapTripKey(snap.data() as { iv: string; wrapped: string }, code);
}
