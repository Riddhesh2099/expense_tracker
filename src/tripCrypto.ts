// End-to-end encryption for trips (WebCrypto only; works in browsers and Node).
//
// The trip code (a random UUID, 122 bits) never leaves the members' browsers:
//   lookupId = SHA-256("ridv-trip-lookup:" + code)    -> doc id of tripCodes/{lookupId}, so the code can be found
//   wrapKey  = HKDF-SHA256(code, "ridv-trip-wrap-v1") -> AES-GCM key that encrypts the trip key
//   tripKey  = random AES-256-GCM key                 -> encrypts every trip document's content
// Firestore only ever holds lookupId, the wrapped trip key and ciphertext, so neither Google nor anyone
// reading the database can decrypt a trip without its code. Rules still gate who may read at all.

export type Sealed = { iv: string; c: string };

const subtle = globalThis.crypto.subtle;
const text = new TextEncoder();

const toB64 = (bytes: ArrayBuffer | Uint8Array) => {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const newTripCode = () => globalThis.crypto.randomUUID();

/** Accepts a pasted code or a join link (…/join#<code>); returns the canonical code, or null. */
export function normalizeCode(input: string) {
  const raw = input.trim().toLowerCase().split("#").pop() ?? "";
  return UUID.test(raw) ? raw : null;
}

const PENDING = "ridv-pending-trip";

/** A code typed on the sign-in page, waiting (this tab only) for the person to be signed in. */
export function pendingTripCode() {
  try {
    return sessionStorage.getItem(PENDING);
  } catch {
    return null;
  }
}

export function setPendingTripCode(code: string | null) {
  try {
    if (code) sessionStorage.setItem(PENDING, code);
    else sessionStorage.removeItem(PENDING);
  } catch {
    // storage blocked: they can paste the code again on the Trips page
  }
}

export async function lookupId(code: string) {
  return hex(await subtle.digest("SHA-256", text.encode(`ridv-trip-lookup:${code}`)));
}

async function wrapKeyFor(code: string) {
  const material = await subtle.importKey("raw", text.encode(code), "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: text.encode("ridv-trip-wrap-v1"), info: text.encode("trip-key") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export const newTripKey = () => subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);

// `context` is AES-GCM additional data: the document path a ciphertext belongs to (e.g. "trips/T/expenses/X").
// Decryption fails if the ciphertext is moved or replayed into another document, so neither the server nor an
// ex-member with write access can swap a settlement into an expense or resurrect a deleted item elsewhere.
async function encryptBytes(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>, context?: string): Promise<Sealed> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const c = await subtle.encrypt({ name: "AES-GCM", iv, ...(context && { additionalData: text.encode(context) }) }, key, bytes);
  return { iv: toB64(iv), c: toB64(c) };
}

async function decryptBytes(key: CryptoKey, sealed: Sealed, context?: string) {
  const params = { name: "AES-GCM", iv: fromB64(sealed.iv) };
  if (!context) return new Uint8Array(await subtle.decrypt(params, key, fromB64(sealed.c)));
  try {
    return new Uint8Array(await subtle.decrypt({ ...params, additionalData: text.encode(context) }, key, fromB64(sealed.c)));
  } catch {
    // ponytail: items sealed before context binding (Dec 2026) still open without it; they get bound the next time
    // they're saved (or when the owner rotates the trip code). Drop this fallback once old trips are rotated.
    return new Uint8Array(await subtle.decrypt(params, key, fromB64(sealed.c)));
  }
}

/** The trip key, encrypted with a key only the code can derive. Stored as tripCodes/{lookupId}. */
export async function wrapTripKey(tripKey: CryptoKey, code: string) {
  const raw = new Uint8Array(await subtle.exportKey("raw", tripKey));
  const { iv, c } = await encryptBytes(await wrapKeyFor(code), raw);
  return { iv, wrapped: c };
}

/** Throws "That code doesn't open this trip." if the code is wrong (AES-GCM authentication fails). */
export async function unwrapTripKey(stored: { iv: string; wrapped: string }, code: string) {
  try {
    const raw = await decryptBytes(await wrapKeyFor(code), { iv: stored.iv, c: stored.wrapped });
    return subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  } catch {
    throw new Error("That code doesn't open this trip.");
  }
}

/** Raw bytes (e.g. a JPEG) without the JSON/base64 detour, so photos stay ~1.33x their size once stored. */
export const sealBytes = (key: CryptoKey, bytes: Uint8Array<ArrayBuffer>, context: string) => encryptBytes(key, bytes, context);
export const openBytes = (key: CryptoKey, sealed: Sealed, context: string) => decryptBytes(key, sealed, context);

/** `context` = the Firestore path of the document this ciphertext is stored in. */
export async function seal(key: CryptoKey, value: unknown, context: string): Promise<Sealed> {
  return encryptBytes(key, text.encode(JSON.stringify(value)), context);
}

export async function open<T>(key: CryptoKey, sealed: Sealed, context: string): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await decryptBytes(key, sealed, context))) as T;
}

/** Only http(s) links are kept: a javascript: or data: URL in a shared trip would run in everyone's browser. */
export function safeUrl(input: string) {
  try {
    const url = new URL(input.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}
