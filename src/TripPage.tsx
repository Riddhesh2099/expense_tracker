import { type CSSProperties, FormEvent, lazy, type PointerEvent as ReactPointerEvent, type ReactNode, Suspense, useEffect, useId, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";
import {
  ArrowRightLeft,
  Camera,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Images,
  KeyRound,
  LogOut,
  Plane,
  PlaneTakeoff,
  Plus,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  setDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  Timestamp,
  updateDoc,
  writeBatch,
} from "./store";
import { db } from "./firebase";
import { flightStatusUrl, formatInputDate, isValidVpa, maskVpa, normalizeFlightNumber, upiPayUrl } from "./lib";
import { balances, computeShares, formatCurrency, parseMoney, simplify } from "./split";
import { cachedRates, COMMON_CURRENCIES, convert, fetchRates, RATES_SOURCE, rateOf, type Rates } from "./currency";
import { NotesBoard, type TripNote } from "./TripNotes";
import { PlacePicker, useTripWeather, WeatherWidget } from "./TripWeather";
import type { Place } from "./weather";
import { confirmDialog, promptDialog } from "./dialogs";
import { inCurrency, type Person, type TripExpense, tripExpensesToCsv } from "./tripReport";
import { SpendingCard } from "./TripSpendingCard";

// The Spending view is the only part of a trip that charts, so it (and the chart library) loads on demand.
const TripSpending = lazy(() => import("./TripSpending"));
import {
  lookupId,
  newTripCode,
  newTripKey,
  normalizeCode,
  open,
  openBytes,
  pendingTripCode,
  safeUrl,
  seal,
  sealBytes,
  setPendingTripCode,
  type Sealed,
  unwrapTripKey,
  wrapTripKey,
} from "./tripCrypto";

// ---------- types (everything below lives encrypted inside {iv, c}) ----------

type TripMeta = { name: string; currency: string; place?: Place };
type TripSettlement = { from: string; to: string; amount: number; currency: string; date: string };
type TripLink = { title: string; url: string };
type Item<T> = T & { id: string; by: string; createdAt: Date };
type ItemKind = "people" | "expenses" | "settlements" | "links" | "notes";

// ---------- codes kept on this device (the server never sees them) ----------

const CODES = "ridv-trip-codes";

function savedCodes(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(CODES) ?? "{}");
  } catch {
    return {};
  }
}

// ponytail: codes sit in localStorage (readable by any script on this origin); a passphrase-wrapped store
// would survive XSS better, at the cost of typing a passphrase per device.
function rememberCode(tripId: string, code: string | null) {
  const all = savedCodes();
  if (code) all[tripId] = code;
  else delete all[tripId];
  try {
    localStorage.setItem(CODES, JSON.stringify(all));
  } catch {
    // storage blocked: the trip works until the tab closes
  }
}

const inviteLink = (code: string) => `${window.location.origin}/join#${code}`;

function downloadCsv(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${name.replace(/[^\w.-]+/g, "-")}-${formatInputDate(new Date())}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0); // revoking synchronously is flaky in Safari
}
const toDate = (v: unknown) => (v instanceof Timestamp ? v.toDate() : new Date());
const errorText = (caught: unknown, fallback: string) => (caught instanceof Error ? caught.message : fallback);

async function keyFor(tripId: string, code: string) {
  if (!db) throw new Error("Not connected.");
  const snap = await getDoc(doc(db, "tripCodes", await lookupId(code)));
  if (!snap.exists() || snap.data()?.tripId !== tripId) throw new Error("That code doesn't open this trip.");
  return unwrapTripKey(snap.data() as { iv: string; wrapped: string }, code);
}

/** Join with a code: find the trip by the code's hash, prove the code by unwrapping the key, add membership. */
async function joinTrip(user: User, input: string) {
  if (!db) throw new Error("Not connected.");
  const code = normalizeCode(input);
  if (!code) throw new Error("That doesn't look like a trip code. It's 36 characters, like 0f8fad5b-d9cb-469f-….");
  const lookup = await lookupId(code);
  const snap = await getDoc(doc(db, "tripCodes", lookup));
  if (!snap.exists()) throw new Error("No trip uses that code. Check it with whoever shared it.");
  const { tripId } = snap.data() as { tripId: string };
  await unwrapTripKey(snap.data() as { iv: string; wrapped: string }, code);
  let alreadyMember = false;
  try {
    alreadyMember = (await getDoc(doc(db, "trips", tripId))).exists();
  } catch {
    alreadyMember = false; // permission denied = not a member yet
  }
  const batch = writeBatch(db);
  if (!alreadyMember) batch.set(doc(db, "trips", tripId, "members", user.uid), { via: lookup, joinedAt: serverTimestamp() });
  batch.set(doc(db, "users", user.uid, "trips", tripId), { joinedAt: serverTimestamp() });
  await batch.commit();
  rememberCode(tripId, code);
  return tripId;
}

// ---------- cover photo (encrypted JPEGs in trips/{id}/media/{banner,icon}) ----------

const MAX_PHOTO_BYTES = 450_000; // keeps the sealed base64 under the 900k-char rules cap with room to spare

/**
 * Re-encode through a canvas: resizes, and drops EXIF metadata (GPS location, camera) from the original.
 * `square` center-crops to a side of `maxW`; otherwise fits inside maxW x maxH.
 */
async function toJpeg(file: File, maxW: number, maxH: number, square = false) {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("This browser can't read that image format. Try a JPEG or PNG.");
  });
  let [sx, sy, sw, sh] = [0, 0, bitmap.width, bitmap.height];
  let w: number;
  let h: number;
  if (square) {
    const side = Math.min(sw, sh);
    [sx, sy, sw, sh] = [(sw - side) / 2, (sh - side) / 2, side, side];
    w = h = Math.min(maxW, side);
  } else {
    const scale = Math.min(1, maxW / sw, maxH / sh);
    [w, h] = [Math.round(sw * scale), Math.round(sh * scale)];
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.getContext("2d")?.drawImage(bitmap, sx, sy, sw, sh, 0, 0, w, h);
  bitmap.close();
  for (const quality of [0.82, 0.7, 0.55, 0.4]) {
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality));
    if (blob && blob.size <= MAX_PHOTO_BYTES) return new Uint8Array(await blob.arrayBuffer());
  }
  throw new Error("That photo is too large even after compressing. Try a smaller one.");
}

async function saveCoverPhoto(tripId: string, key: CryptoKey, uid: string, file: File) {
  if (!db) return;
  if (!file.type.startsWith("image/")) throw new Error("Pick an image file (JPEG, PNG or WebP).");
  if (file.size > 30_000_000) throw new Error("That file is over 30 MB. Pick a smaller photo.");
  const [banner, icon] = await Promise.all([toJpeg(file, 1600, 900), toJpeg(file, 160, 160, true)]);
  const batch = writeBatch(db);
  batch.set(doc(db, "trips", tripId, "media", "banner"), { by: uid, updatedAt: serverTimestamp(), ...(await sealBytes(key, banner, `trips/${tripId}/media/banner`)) });
  batch.set(doc(db, "trips", tripId, "media", "icon"), { by: uid, updatedAt: serverTimestamp(), ...(await sealBytes(key, icon, `trips/${tripId}/media/icon`)) });
  await batch.commit();
}

/** Decrypted photo as an object URL (revoked when it changes or the component goes away); null if none. */
function usePhoto(key: CryptoKey | null, tripId: string, slot: "banner" | "icon") {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!db || !key) return;
    let current: string | null = null;
    let alive = true;
    const unsubscribe = onSnapshot(
      doc(db, "trips", tripId, "media", slot),
      async (snap) => {
        let next: string | null = null;
        if (snap.exists()) {
          try {
            next = URL.createObjectURL(new Blob([await openBytes(key, snap.data() as Sealed, `trips/${tripId}/media/${slot}`)], { type: "image/jpeg" }));
          } catch {
            next = null;
          }
        }
        if (!alive) return next && URL.revokeObjectURL(next);
        if (current) URL.revokeObjectURL(current);
        current = next;
        setUrl(next);
      },
      () => setUrl(null),
    );
    return () => {
      alive = false;
      unsubscribe();
      if (current) URL.revokeObjectURL(current);
    };
  }, [key, tripId, slot]);
  return url;
}

const firstName = (user: User) => user.displayName?.split(" ")[0] || user.email?.split("@")[0] || "";

// ---------- pages ----------

export function TripsApp({ user }: { user: User }) {
  const tripId = new URLSearchParams(window.location.search).get("t");
  return tripId ? <TripView user={user} tripId={tripId} /> : <TripList user={user} />;
}

function TripList({ user }: { user: User }) {
  const [trips, setTrips] = useState<{ id: string; joinedAt: Date }[]>([]);
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [photo, setPhoto] = useState<File | null>(null);
  const [place, setPlace] = useState<Place | undefined>();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Which tile's form is open. Until they pick one, the new-trip form shows only when there are no trips yet.
  const [chosen, setPanel] = useState<"new" | "flight" | null | undefined>();
  const panel = chosen === undefined ? (trips.length ? null : "new") : chosen;

  useEffect(() => {
    if (!db) return;
    return onSnapshot(
      query(collection(db, "users", user.uid, "trips"), orderBy("joinedAt", "desc")),
      (snap) => setTrips(snap.docs.map((d) => ({ id: d.id, joinedAt: toDate(d.data().joinedAt) }))),
      (err) => setError(`Couldn't load your trips: ${err.message}`),
    );
  }, [user.uid]);

  // A code typed on the sign-in page, or a /join#code link: join straight away.
  useEffect(() => {
    const fromLink = window.location.pathname === "/join" ? normalizeCode(window.location.hash) : null;
    const pending = fromLink ?? pendingTripCode();
    if (!pending) return;
    setPendingTripCode(null);
    setBusy(true);
    joinTrip(user, pending)
      .then((id) => window.location.assign(`/trip?t=${id}`))
      .catch((caught) => {
        setCode(pending);
        setError(errorText(caught, "Couldn't join that trip."));
        setBusy(false);
      });
  }, [user]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!db) return;
    setBusy(true);
    setError("");
    try {
      const tripRef = doc(collection(db, "trips"));
      const tripCode = newTripCode();
      const key = await newTripKey();
      const lookup = await lookupId(tripCode);
      const batch = writeBatch(db);
      batch.set(tripRef, { owner: user.uid, createdAt: serverTimestamp(), ...(await seal(key, { name: name.trim(), currency, ...(place && { place }) } satisfies TripMeta, `trips/${tripRef.id}`)) });
      batch.set(doc(db, "trips", tripRef.id, "members", user.uid), { via: "owner", joinedAt: serverTimestamp() });
      batch.set(doc(db, "tripCodes", lookup), { tripId: tripRef.id, ...(await wrapTripKey(key, tripCode)) });
      batch.set(doc(db, "users", user.uid, "trips", tripRef.id), { joinedAt: serverTimestamp() });
      await batch.commit();
      rememberCode(tripRef.id, tripCode);
      // Separate write: rules check membership against the state before a batch, so this can't ride along.
      const me = firstName(user);
      if (me) {
        const personRef = doc(collection(db, "trips", tripRef.id, "people"));
        await setDoc(personRef, {
          by: user.uid,
          createdAt: serverTimestamp(),
          ...(await seal(key, { name: me, uid: user.uid } satisfies Person, personRef.path)),
        });
      }
      let photoFailed = false;
      if (photo) {
        // The trip exists either way; a bad photo shouldn't lose it. They can retry from the trip page.
        await saveCoverPhoto(tripRef.id, key, user.uid, photo).catch(() => (photoFailed = true));
      }
      window.location.assign(`/trip?t=${tripRef.id}&new=1${photoFailed ? "&photo=failed" : ""}`);
    } catch (caught) {
      setError(errorText(caught, "Couldn't create the trip."));
      setBusy(false);
    }
  }

  async function join(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      window.location.assign(`/trip?t=${await joinTrip(user, code)}`);
    } catch (caught) {
      setError(errorText(caught, "Couldn't join that trip."));
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <a className="eyebrow" href="/">
            ← Ridventure
          </a>
          <h1>Trips</h1>
        </div>
      </header>
      {error && <p className="error banner">{error}</p>}
      <section className="workspace">
        <section className="panel">
          <div className="panel-title">
            <Plane size={18} />
            <h2>Your trips</h2>
          </div>
          {trips.length ? (
            <div className="trip-cards">
              {trips.map((trip) => (
                <TripCard key={trip.id} tripId={trip.id} uid={user.uid} />
              ))}
            </div>
          ) : (
            <p className="hint">No trips yet. Create one, or join with a code a friend sent you.</p>
          )}
        </section>
        <div className="side-stack">
          <div className="action-tiles">
            <button
              type="button"
              className={`action-tile ${panel === "new" ? "active" : ""}`}
              aria-expanded={panel === "new"}
              aria-controls="trip-action-panel"
              onClick={() => setPanel(panel === "new" ? null : "new")}
            >
              <Plus size={20} aria-hidden="true" />
              <strong>New trip</strong>
              <span>Start a shared, encrypted trip</span>
            </button>
            <button
              type="button"
              className={`action-tile ${panel === "flight" ? "active" : ""}`}
              aria-expanded={panel === "flight"}
              aria-controls="trip-action-panel"
              onClick={() => setPanel(panel === "flight" ? null : "flight")}
            >
              <PlaneTakeoff size={20} aria-hidden="true" />
              <strong>Track a flight</strong>
              <span>Live status by flight number</span>
            </button>
          </div>
          {panel === "new" && (
            <form id="trip-action-panel" className="panel form-panel" onSubmit={create}>
              <div className="panel-title">
                <Plus size={18} />
                <h2>New trip</h2>
              </div>
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Trip name, e.g. Bali 2027" required maxLength={80} />
              <label className="field-label">
                Preferred currency
                <CurrencySelect value={currency} onChange={setCurrency} rates={cachedRates()} />
              </label>
              <PlacePicker label="Destination (optional, for local time and weather)" value={place} onPick={setPlace} />
              <label className="field-label">
                Cover photo (optional)
                <input type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
              </label>
              <button disabled={busy}>
                <Check size={18} />
                {busy ? "Creating…" : "Create trip"}
              </button>
            </form>
          )}
          {panel === "flight" && <TrackFlight id="trip-action-panel" />}
          <form className="panel form-panel" onSubmit={join}>
            <div className="panel-title">
              <KeyRound size={18} />
              <h2>Join with a code</h2>
            </div>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Trip code or invite link"
              autoComplete="off"
              spellCheck={false}
              required
            />
            <button disabled={busy}>Join trip</button>
          </form>
        </div>
      </section>
    </main>
  );
}

function TrackFlight({ id }: { id: string }) {
  const [input, setInput] = useState("");
  const [problem, setProblem] = useState("");

  function track(event: FormEvent) {
    event.preventDefault();
    const flight = normalizeFlightNumber(input);
    if (!flight) return setProblem("That doesn't look like a flight number. Try something like 6E 2134 or AI 101.");
    setProblem("");
    window.open(flightStatusUrl(flight), "_blank", "noopener,noreferrer");
  }

  return (
    <form id={id} className="panel form-panel" onSubmit={track}>
      <div className="panel-title">
        <PlaneTakeoff size={18} />
        <h2>Track a flight</h2>
      </div>
      <label className="field-label">
        Flight number
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="e.g. 6E 2134"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          required
          aria-invalid={Boolean(problem)}
          aria-describedby={`${id}-hint`}
        />
      </label>
      <p id={`${id}-hint`} className={problem ? "error" : "hint"}>
        {problem || "Opens today's live status (departure, arrival, delays, gate) in a new tab."}
      </p>
      <button>
        <PlaneTakeoff size={18} />
        Track
      </button>
    </form>
  );
}

function TripCard({ tripId, uid }: { tripId: string; uid: string }) {
  const code = savedCodes()[tripId];
  const [meta, setMeta] = useState<TripMeta | null>(null);
  const [key, setKey] = useState<CryptoKey | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "locked" | "gone">(code ? "loading" : "locked");
  const icon = usePhoto(state === "ok" ? key : null, tripId, "icon");

  useEffect(() => {
    if (!db || !code) return;
    let alive = true;
    (async () => {
      try {
        const tripKey = await keyFor(tripId, code);
        const snap = await getDoc(doc(db!, "trips", tripId));
        if (!snap.exists()) throw new Error("gone");
        const value = await open<TripMeta>(tripKey, snap.data() as Sealed, `trips/${tripId}`);
        if (alive) {
          setMeta(value);
          setKey(tripKey);
          setState("ok");
        }
      } catch {
        if (alive) setState("gone");
      }
    })();
    return () => {
      alive = false;
    };
  }, [tripId, code]);

  async function forget() {
    if (!db || !(await confirmDialog({ title: "Remove this trip from your list?", confirmLabel: "Remove", danger: true }))) return;
    await deleteDoc(doc(db, "users", uid, "trips", tripId));
    rememberCode(tripId, null);
  }

  return (
    <a className="trip-card" href={`/trip?t=${tripId}`}>
      <span className="trip-card-icon">{icon ? <img src={icon} alt="" /> : <Plane size={18} />}</span>
      <span className="trip-card-text">
        <strong>{state === "ok" ? meta?.name : state === "loading" ? "Unlocking…" : state === "locked" ? "Locked trip" : "Unavailable"}</strong>
        <span>
          {state === "ok"
            ? `Preferred currency ${meta?.currency}`
            : state === "locked"
              ? "Open it and enter the code to unlock on this device"
              : state === "gone"
                ? "Deleted, or you were removed"
                : ""}
        </span>
      </span>
      {state === "gone" && (
        <button
          type="button"
          className="icon-only ghost"
          aria-label="Remove from list"
          onClick={(event) => {
            event.preventDefault();
            forget();
          }}
        >
          <Trash2 size={16} />
        </button>
      )}
    </a>
  );
}

function useSealed<T>(key: CryptoKey | null, path: string, onError: (message: string) => void) {
  const [items, setItems] = useState<Item<T>[]>([]);
  useEffect(() => {
    if (!db || !key) return;
    let alive = true;
    const unsubscribe = onSnapshot(
      query(collection(db, path), orderBy("createdAt", "desc")),
      async (snap) => {
        const opened = await Promise.all(
          snap.docs.map(async (d) => {
            const data = d.data();
            try {
              return { ...(await open<T>(key, data as Sealed, `${path}/${d.id}`)), id: d.id, by: data.by as string, createdAt: toDate(data.createdAt) };
            } catch {
              return null; // not decryptable with this key: skip rather than crash
            }
          }),
        );
        if (alive) setItems(opened.filter((x) => x !== null) as Item<T>[]);
      },
      (err) => onError(err.message),
    );
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [key, path, onError]);
  return items;
}

function TripView({ user, tripId }: { user: User; tripId: string }) {
  const [code, setCode] = useState(savedCodes()[tripId] ?? "");
  const [key, setKey] = useState<CryptoKey | null>(null);
  const [meta, setMeta] = useState<TripMeta | null>(null);
  const [owner, setOwner] = useState("");
  const [error, setError] = useState("");
  const [rates, setRates] = useState<Rates | null>(cachedRates());
  const [syncing, setSyncing] = useState(false);
  const params = new URLSearchParams(window.location.search);
  const isNew = params.get("new") === "1";
  const [photoBusy, setPhotoBusy] = useState(false);
  const banner = usePhoto(key, tripId, "banner");
  const icon = usePhoto(key, tripId, "icon");
  const weather = useTripWeather(meta?.place);

  useEffect(() => {
    if (params.get("photo") === "failed") setError("The trip was created, but the cover photo couldn't be saved. Try another one.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function changePhoto(file: File | undefined) {
    if (!file || !key) return;
    setPhotoBusy(true);
    setError("");
    try {
      await saveCoverPhoto(tripId, key, user.uid, file);
    } catch (caught) {
      setError(errorText(caught, "Couldn't save the photo."));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function removePhoto() {
    if (!db || !(await confirmDialog({ title: "Remove the cover photo?", body: "It's removed for everyone in the trip.", confirmLabel: "Remove", danger: true }))) return;
    const batch = writeBatch(db);
    batch.delete(doc(db, "trips", tripId, "media", "banner"));
    batch.delete(doc(db, "trips", tripId, "media", "icon"));
    await batch.commit();
  }

  useEffect(() => {
    if (!code) return;
    keyFor(tripId, code)
      .then(setKey)
      .catch((caught) => setError(errorText(caught, "Couldn't unlock this trip.")));
  }, [tripId, code]);

  useEffect(() => {
    if (!db || !key) return;
    return onSnapshot(
      doc(db, "trips", tripId),
      async (snap) => {
        if (!snap.exists()) return setError("This trip was deleted.");
        setOwner(snap.data()?.owner ?? "");
        setMeta(await open<TripMeta>(key, snap.data() as Sealed, `trips/${tripId}`));
      },
      (err) => setError(`You're not a member of this trip (${err.message}).`),
    );
  }, [tripId, key]);

  const onError = useMemo(() => (message: string) => setError(message), []);
  const newestPeople = useSealed<Person>(key, `trips/${tripId}/people`, onError);
  const people = useMemo(() => [...newestPeople].reverse(), [newestPeople]); // in the order they joined
  const expenses = useSealed<TripExpense>(key, `trips/${tripId}/expenses`, onError);
  const settlements = useSealed<TripSettlement>(key, `trips/${tripId}/settlements`, onError);
  const links = useSealed<TripLink>(key, `trips/${tripId}/links`, onError);
  const notes = useSealed<TripNote>(key, `trips/${tripId}/notes`, onError);

  async function sync() {
    setSyncing(true);
    try {
      setRates(await fetchRates());
      setError("");
    } catch (caught) {
      setError(errorText(caught, "Couldn't refresh rates."));
    } finally {
      setSyncing(false);
    }
  }

  // Refresh on open when the saved rates are missing or older than 6 hours.
  useEffect(() => {
    if (!rates || Date.now() - rates.fetched > 6 * 3600_000) void sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addItem(kind: ItemKind, value: unknown) {
    if (!db || !key) return;
    const ref = doc(collection(db, "trips", tripId, kind)); // id first: the ciphertext is bound to its path
    await setDoc(ref, { by: user.uid, createdAt: serverTimestamp(), ...(await seal(key, value, ref.path)) });
  }

  // Re-encrypts the whole item; rules only let iv/c change, so author and createdAt stay as they were.
  async function updateItem(kind: ItemKind, id: string, value: unknown) {
    if (!db || !key) return;
    await updateDoc(doc(db, "trips", tripId, kind, id), { ...(await seal(key, value, `trips/${tripId}/${kind}/${id}`)) });
  }

  async function removeItem(kind: ItemKind, id: string) {
    if (!db) return;
    await deleteDoc(doc(db, "trips", tripId, kind, id));
  }

  async function saveMeta(next: TripMeta) {
    if (!db || !key) return;
    await updateDoc(doc(db, "trips", tripId), { ...(await seal(key, next, `trips/${tripId}`)) });
  }

  if (!key) {
    return (
      <main className="shell">
        <header className="topbar">
          <div>
            <a className="eyebrow" href="/trips">
              ← Trips
            </a>
            <h1>Locked trip</h1>
          </div>
        </header>
        <UnlockForm
          error={error}
          onUnlock={async (input) => {
            const next = normalizeCode(input);
            if (!next) return setError("That doesn't look like a trip code.");
            setError("");
            try {
              await joinTrip(user, next);
              setCode(next);
            } catch (caught) {
              setError(errorText(caught, "Couldn't unlock this trip."));
            }
          }}
        />
      </main>
    );
  }

  const me = people.find((p) => p.uid === user.uid);
  const currency = meta?.currency ?? "INR";
  const exportCsv = () => downloadCsv(`${meta?.name || "trip"}-expenses`, tripExpensesToCsv(expenses, people, currency, rates));

  if (params.get("view") === "spending") {
    return (
      <Suspense
        fallback={
          <div className="centered" role="status">
            Loading spending…
          </div>
        }
      >
        <TripSpending
          tripId={tripId}
          tripName={meta?.name ?? ""}
          people={people}
          expenses={expenses}
          currency={currency}
          rates={rates}
          onExport={exportCsv}
        />
      </Suspense>
    );
  }

  return (
    <main className="shell trip-shell">
      <header
        className={`trip-hero ${banner ? "has-photo" : weather ? `weather-cover phase-${weather.phase} sky-${weather.sky ?? "clear"}` : ""}`}
        style={banner ? { backgroundImage: `linear-gradient(180deg, rgba(15,23,42,0.15), rgba(15,23,42,0.7)), url(${banner})` } : undefined}
      >
        <div className="trip-hero-main">
          {icon && <img className="trip-hero-icon" src={icon} alt="" />}
          <div>
            <a className="eyebrow" href="/trips">
              ← Trips
            </a>
            <h1>{meta?.name ?? "…"}</h1>
            <p className="trip-hero-meta">
              End-to-end encrypted
              <InfoTip label="What's encrypted">
                Names, amounts, notes, links, photos and the destination are encrypted in your browser with the trip code;
                our database only stores ciphertext. Not encrypted: who is in the trip (account ids), when things were
                added, and how many there are. To show local weather, the destination is sent to Open-Meteo, and
                exchange rates come from open.er-api.com.
              </InfoTip>
              · {people.length} {people.length === 1 ? "person" : "people"}
            </p>
            {weather && <WeatherWidget weather={weather} compact={Boolean(banner)} />}
          </div>
        </div>
        <div className="trip-hero-side">
          {owner === user.uid && (
            <div className="photo-actions">
              <label className={`photo-button ${photoBusy ? "busy" : ""}`}>
                <Camera size={15} />
                {photoBusy ? "Saving…" : banner ? "Change photo" : "Add cover photo"}
                <input
                  type="file"
                  accept="image/*"
                  disabled={photoBusy}
                  onChange={(e) => {
                    void changePhoto(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
              </label>
              {banner && (
                <button className="photo-button" onClick={removePhoto} aria-label="Remove cover photo">
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          )}
          <details className="place-edit">
            <summary>{meta?.place ? `Change destination (${meta.place.name})` : "Add destination"}</summary>
            <PlacePicker value={meta?.place} onPick={(next) => meta && saveMeta({ ...meta, place: next })} />
          </details>
          <label className="field-label preferred">
            Preferred currency
            <CurrencySelect value={currency} onChange={(next) => meta && saveMeta({ ...meta, currency: next })} rates={rates} />
          </label>
        </div>
      </header>

      {error && <p className="error banner">{error}</p>}
      {isNew && <ShareCard code={code} highlight={params.get("reset") === "1" ? "Access reset. Share the new code" : "Trip created. Share this code"} />}
      {!me && <JoinAsPerson suggested={firstName(user)} onAdd={(name) => addItem("people", { name, uid: user.uid } satisfies Person)} />}

      <section className="trip-layout">
        <TripSplit
          tripId={tripId}
          onExport={exportCsv}
          people={people}
          expenses={expenses}
          settlements={settlements}
          currency={currency}
          rates={rates}
          meId={me?.id}
          canRemove={(by) => by === user.uid || owner === user.uid}
          tripName={meta?.name ?? "Trip"}
          onAdd={addItem}
          onRemove={removeItem}
        />
        <div className="side-stack">
          <SpendingCard tripId={tripId} people={people} expenses={expenses} currency={currency} rates={rates} />
          <Converter rates={rates} preferred={currency} syncing={syncing} onSync={sync} />
          <LinksCard links={links} onAdd={(link) => addItem("links", link)} onRemove={(id) => removeItem("links", id)} />
          <PeopleCard
            people={people}
            onAdd={(name) => addItem("people", { name } satisfies Person)}
            canEdit={(by) => by === user.uid || owner === user.uid}
            onSetUpi={(p, upi) => updateItem("people", p.id, { name: p.name, ...(p.uid && { uid: p.uid }), ...(upi && { upi }) } satisfies Person)}
          />
          {!isNew && <ShareCard code={code} />}
          <TripDanger user={user} tripId={tripId} code={code} tripKey={key} isOwner={owner === user.uid} />
        </div>
      </section>

      <NotesBoard
        notes={notes}
        onAdd={(note) => addItem("notes", note)}
        onSave={(id, note) => updateItem("notes", id, note)}
        onRemove={(id) => removeItem("notes", id)}
      />
    </main>
  );
}

function UnlockForm({ error, onUnlock }: { error: string; onUnlock: (code: string) => Promise<void> }) {
  const [input, setInput] = useState("");
  return (
    <form
      className="panel form-panel narrow"
      onSubmit={(e) => {
        e.preventDefault();
        void onUnlock(input);
      }}
    >
      <div className="panel-title">
        <KeyRound size={18} />
        <h2>Enter the trip code</h2>
      </div>
      <p className="hint">Trips are end-to-end encrypted. Each device needs the code once; ask whoever shared the trip.</p>
      <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Trip code or invite link" autoComplete="off" spellCheck={false} />
      {error && <p className="error">{error}</p>}
      <button>Unlock</button>
    </form>
  );
}

function JoinAsPerson({ suggested, onAdd }: { suggested: string; onAdd: (name: string) => Promise<void> }) {
  const [name, setName] = useState(suggested);
  return (
    <form
      className="panel join-banner"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void onAdd(name.trim());
      }}
    >
      <UserPlus size={18} />
      <span>What should the group call you?</span>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Your name" required maxLength={40} />
      <button>Add me</button>
    </form>
  );
}

function CurrencySelect({ value, onChange, rates }: { value: string; onChange: (c: string) => void; rates: Rates | null }) {
  const others = Object.keys(rates?.rates ?? {}).filter((c) => !COMMON_CURRENCIES.includes(c)).sort();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Currency">
      <optgroup label="Common">
        {COMMON_CURRENCIES.map((c) => (
          <option key={c}>{c}</option>
        ))}
      </optgroup>
      {others.length > 0 && (
        <optgroup label="All">
          {others.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </optgroup>
      )}
    </select>
  );
}

// ---------- left pane: split ----------

function TripSplit({
  tripId,
  onExport,
  people,
  expenses,
  settlements,
  currency,
  rates,
  meId,
  canRemove,
  tripName,
  onAdd,
  onRemove,
}: {
  tripId: string;
  onExport: () => void;
  people: Item<Person>[];
  expenses: Item<TripExpense>[];
  settlements: Item<TripSettlement>[];
  currency: string;
  rates: Rates | null;
  meId?: string;
  /** Only whoever added an expense/payment, or the trip owner, can remove it (enforced by the rules too). */
  canRemove: (by: string) => boolean;
  tripName: string;
  onAdd: (kind: "expenses" | "settlements", value: unknown) => Promise<void>;
  onRemove: (kind: "expenses" | "settlements", id: string) => Promise<void>;
}) {
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "Someone";
  const money = (n: number) => formatCurrency(n, currency);

  // Everything is shown in the preferred currency. Shares were frozen in the currency the trip used at entry;
  // if the preferred currency changed since, convert them with today's rates.
  const { net, unconverted, total } = useMemo(() => {
    let missing = 0;
    let sum = 0;
    const converted = expenses.flatMap((e) => {
      const c = inCurrency(e, currency, rates);
      if (!c) {
        missing++;
        return [];
      }
      sum += c.amount;
      return [{ amount: c.amount, paidBy: e.paidBy, shares: c.shares }];
    });
    const paid = settlements.flatMap((s) => {
      const amount = convert(s.amount, s.currency, currency, rates);
      if (amount === null) {
        missing++;
        return [];
      }
      return [{ from: s.from, to: s.to, amount }];
    });
    return { net: balances(people.map((p) => ({ id: p.id, name: p.name })), converted, paid), unconverted: missing, total: sum };
  }, [expenses, settlements, people, currency, rates]);

  const transfers = simplify(net);
  const sorted = [...expenses].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.getTime() - a.createdAt.getTime());

  return (
    <div className="split-pane">
      <section className="panel">
        <div className="panel-title">
          <ArrowRightLeft size={18} />
          <h2>Balances</h2>
          <a className="summary-count link-chip" href={`?t=${tripId}&view=spending`} title="See spending by person and by day">
            {money(total)} total →
          </a>
        </div>
        {unconverted > 0 && <p className="hint warn">{unconverted} item(s) can't be converted to {currency} yet. Press Sync rates.</p>}
        {people.length ? (
          <ul className="balance-list">
            {people.map((p) => {
              const v = net[p.id] ?? 0;
              return (
                <li key={p.id}>
                  <span className="avatar">{p.name.charAt(0).toUpperCase()}</span>
                  <span>
                    {p.name}
                    {p.id === meId && <em> (you)</em>}
                  </span>
                  <strong className={v > 0 ? "pos" : v < 0 ? "neg" : ""}>
                    {v > 0 ? `gets ${money(v)}` : v < 0 ? `owes ${money(-v)}` : "settled"}
                  </strong>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hint">Add people to start splitting.</p>
        )}
        {transfers.length > 0 && (
          <div className="settle-list">
            <h3>Settle up</h3>
            {transfers.map((t) => (
              <div className="settle-row" key={`${t.from}-${t.to}`}>
                <span>
                  <strong>{nameOf(t.from)}</strong> pays <strong>{nameOf(t.to)}</strong> {money(t.amount)}
                </span>
                {(() => {
                  // Only the payer sees it, only for INR (UPI's currency), only when the payee saved a UPI id.
                  const payee = people.find((p) => p.id === t.to);
                  if (t.from !== meId || currency !== "INR" || !payee?.upi || !isValidVpa(payee.upi)) return null;
                  return (
                    <a
                      className="small-button upi-pay"
                      href={upiPayUrl({ vpa: payee.upi, name: payee.name, amount: t.amount, note: tripName })}
                      title={`Opens your UPI app to pay ${maskVpa(payee.upi)}. Check the name it shows before paying.`}
                    >
                      Pay via UPI
                    </a>
                  );
                })()}
                <button
                  className="ghost small-button"
                  onClick={() =>
                    onAdd("settlements", {
                      from: t.from,
                      to: t.to,
                      amount: t.amount,
                      currency,
                      date: formatInputDate(new Date()),
                    } satisfies TripSettlement)
                  }
                >
                  <Check size={16} />
                  Paid
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <TripExpenseForm people={people} currency={currency} rates={rates} meId={meId} onAdd={(e) => onAdd("expenses", e)} />

      <section className="panel">
        <div className="panel-title">
          <Plane size={18} />
          <h2>Trip expenses</h2>
          <button
            className="ghost small-button push-right"
            onClick={onExport}
            disabled={!expenses.length}
            title="Download all trip expenses as CSV"
          >
            <Download size={15} />
            CSV
          </button>
        </div>
        {sorted.length ? (
          <ul className="txn-list">
            {sorted.map((e) => {
              const inPreferred = convert(Object.values(e.shares).reduce((a, b) => a + b, 0), e.base, currency, rates);
              return (
                <li className="txn-row" key={e.id}>
                  <span className="cat-badge trip-badge" aria-hidden="true">
                    {e.currency}
                  </span>
                  <div className="expense-main">
                    <strong>{e.title}</strong>
                    <span>
                      {nameOf(e.paidBy)} paid · {Object.keys(e.shares).length} people · {e.date}
                    </span>
                  </div>
                  <div className="amount-stack">
                    <strong className="expense-amount">{formatCurrency(e.amount, e.currency)}</strong>
                    {e.currency !== currency && inPreferred !== null && <span>≈ {money(inPreferred)}</span>}
                  </div>
                  {canRemove(e.by) && (
                    <div className="row-actions">
                      <button
                        className="icon-only ghost danger"
                        onClick={async () =>
                          (await confirmDialog({ title: `Delete "${e.title}"?`, body: "It's removed for everyone in the trip.", confirmLabel: "Delete", danger: true })) &&
                          onRemove("expenses", e.id)
                        }
                        aria-label={`Delete ${e.title}`}
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="hint">No trip expenses yet.</p>
        )}
        {settlements.length > 0 && (
          <details className="settled">
            <summary>{settlements.length} payment(s) recorded</summary>
            <ul>
              {settlements.map((s) => (
                <li key={s.id}>
                  {nameOf(s.from)} paid {nameOf(s.to)} {formatCurrency(s.amount, s.currency)} · {s.date}
                  {canRemove(s.by) && (
                    <button className="link-button" onClick={() => onRemove("settlements", s.id)}>
                      undo
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
    </div>
  );
}

function TripExpenseForm({
  people,
  currency,
  rates,
  meId,
  onAdd,
}: {
  people: Item<Person>[];
  currency: string;
  rates: Rates | null;
  meId?: string;
  onAdd: (e: TripExpense) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [amount, setAmount] = useState("");
  const [entered, setEntered] = useState(currency);
  const [paidBy, setPaidBy] = useState("");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [date, setDate] = useState(formatInputDate(new Date()));
  const [error, setError] = useState("");

  const payer = people.some((p) => p.id === paidBy) ? paidBy : (meId ?? people[0]?.id ?? "");
  const participants = people.map((p) => p.id).filter((id) => !excluded.includes(id));
  const parsed = parseMoney(amount);
  const rate = rateOf(entered, currency, rates);
  const preview = Number.isFinite(parsed) && parsed > 0 && rate !== null ? Math.round(parsed * rate * 100) / 100 : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    try {
      if (rate === null) throw new Error(`No exchange rate for ${entered} yet. Press Sync rates.`);
      if (preview === null) throw new Error("Enter an amount greater than zero.");
      const shares = computeShares(preview, "equal", participants);
      await onAdd({ title: title.trim(), amount: parsed, currency: entered, base: currency, rate, paidBy: payer, shares, date });
      setTitle("");
      setAmount("");
    } catch (caught) {
      setError(errorText(caught, "Couldn't add the expense."));
    }
  }

  if (!people.length) return null;
  return (
    <form className="panel form-panel" onSubmit={submit}>
      <div className="panel-title">
        <Plus size={18} />
        <h2>Add trip expense</h2>
      </div>
      <div className="field-grid">
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What for?" required maxLength={80} />
        <div className="amount-field">
          <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount" inputMode="decimal" required />
          <CurrencySelect value={entered} onChange={setEntered} rates={rates} />
        </div>
        <label className="field-label">
          Paid by
          <select value={payer} onChange={(e) => setPaidBy(e.target.value)}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field-label">
          Date
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
        </label>
      </div>
      <div className="chip-row" role="group" aria-label="Split between">
        {people.map((p) => (
          <label key={p.id} className={`chip ${excluded.includes(p.id) ? "" : "on"}`}>
            <input
              type="checkbox"
              checked={!excluded.includes(p.id)}
              onChange={(e) => setExcluded(e.target.checked ? excluded.filter((x) => x !== p.id) : [...excluded, p.id])}
            />
            {p.name}
          </label>
        ))}
      </div>
      {entered !== currency && (
        <p className="hint">
          {preview !== null
            ? `≈ ${formatCurrency(preview, currency)} at 1 ${entered} = ${rate?.toFixed(4)} ${currency} (rate saved with the expense)`
            : rate === null
              ? `No ${entered} rate yet. Press Sync rates.`
              : ""}
        </p>
      )}
      {error && <p className="error">{error}</p>}
      <button disabled={!participants.length}>
        <Check size={18} />
        Add · split {participants.length} ways
      </button>
    </form>
  );
}

// ---------- right pane ----------

function Converter({ rates, preferred, syncing, onSync }: { rates: Rates | null; preferred: string; syncing: boolean; onSync: () => void }) {
  const [amount, setAmount] = useState("100");
  const [from, setFrom] = useState(preferred === "USD" ? "EUR" : "USD");
  const [to, setTo] = useState(preferred);
  const value = parseMoney(amount);
  const result = Number.isFinite(value) ? convert(value, from, to, rates) : null;
  const age = rates ? Math.round((Date.now() - rates.updated) / 3600_000) : null;

  return (
    <section className="panel converter">
      <div className="panel-title">
        <ArrowRightLeft size={18} />
        <h2>Currency converter</h2>
        <button className="ghost small-button sync" onClick={onSync} disabled={syncing} aria-label="Sync live rates">
          <RefreshCw size={15} className={syncing ? "spin" : ""} />
          {syncing ? "Syncing" : "Sync rates"}
        </button>
      </div>
      <div className="converter-grid">
        <input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" aria-label="Amount to convert" />
        <CurrencySelect value={from} onChange={setFrom} rates={rates} />
        <button
          type="button"
          className="icon-only ghost"
          onClick={() => {
            setFrom(to);
            setTo(from);
          }}
          aria-label="Swap currencies"
        >
          <ArrowRightLeft size={16} />
        </button>
        <CurrencySelect value={to} onChange={setTo} rates={rates} />
      </div>
      <p className="converter-result">{result === null ? "—" : formatCurrency(result, to)}</p>
      <p className="hint small">
        {rates
          ? `Rates from ${new Date(rates.updated).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}${age !== null && age > 30 ? " (stale)" : ""} · `
          : "No rates yet · "}
        <a href={RATES_SOURCE} target="_blank" rel="noopener noreferrer">
          Rates By Exchange Rate API
        </a>
      </p>
    </section>
  );
}

function LinksCard({
  links,
  onAdd,
  onRemove,
}: {
  links: Item<TripLink>[];
  onAdd: (link: TripLink) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const safe = safeUrl(url);
    if (!safe) return setError("Paste a full link starting with https://");
    setError("");
    await onAdd({ title: title.trim() || new URL(safe).hostname, url: safe });
    setTitle("");
    setUrl("");
  }

  return (
    <section className="panel">
      <div className="panel-title">
        <Images size={18} />
        <h2>Photos &amp; links</h2>
        <InfoTip label="How links are stored">
          Links are saved end-to-end encrypted: only people in this trip can read them, not us. We never open or read
          your photos, only the link you paste. Remove a link, or delete the trip, and it's deleted from our database.
        </InfoTip>
      </div>
      <div className="linktree">
        {links.map((link) => {
          const href = safeUrl(link.url); // re-checked on read: never trust what's stored
          return href ? (
            <div className="link-tile" key={link.id}>
              <a href={href} target="_blank" rel="noopener noreferrer">
                <Link2 size={18} aria-hidden="true" /> {/* no favicon service: it would tell Google which links a trip holds */}
                <span>{link.title}</span>
                <ExternalLink size={14} />
              </a>
              <button className="icon-only ghost danger" onClick={() => onRemove(link.id)} aria-label={`Remove ${link.title}`}>
                <Trash2 size={14} />
              </button>
            </div>
          ) : null;
        })}
      </div>
      <form className="link-form" onSubmit={submit}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title, e.g. Day 1 photos" maxLength={60} />
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://photos.app.goo.gl/…" inputMode="url" required />
        {error && <p className="error">{error}</p>}
        <button className="ghost">
          <Plus size={16} />
          Add link
        </button>
      </form>
    </section>
  );
}

/** "?" button with a short explanation: hover (mouse), tap (touch) or focus (keyboard) shows it; Escape hides. */
// popover="hint" is unsupported in Safari: there the browser reports "manual", which a click-opened toggletip would
// never close. Switch it to "auto" in beforetoggle (the browser reads the type after that event).
const HINT_SUPPORTED = (() => {
  const probe = document.createElement("div");
  probe.setAttribute("popover", "hint");
  return probe.popover === "hint";
})();

/**
 * "?" toggletip (Modern Web Guidance: interest-triggered-tooltips, toggletip pattern). Click / tap / Enter opens it via
 * popovertarget; mouse hover opens it too. The native popover gives light dismiss, Esc and top-layer rendering.
 */
function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const id = `tip-${useId().replace(/[^\w-]/g, "")}`;
  const tipRef = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const tip = tipRef.current;
    if (!tip) return;
    const before = (e: Event) => {
      if (!HINT_SUPPORTED && (e as ToggleEvent).newState === "open") tip.popover = "auto";
    };
    const toggle = (e: Event) => setOpen((e as ToggleEvent).newState === "open"); // aria-expanded follows the popover
    tip.addEventListener("beforetoggle", before);
    tip.addEventListener("toggle", toggle);
    return () => {
      tip.removeEventListener("beforetoggle", before);
      tip.removeEventListener("toggle", toggle);
    };
  }, []);

  // Mouse only: touch and keyboard use the button. Leaving the trigger *and* the tip (a DOM child) hides it, so the
  // pointer can move onto the text (WCAG 1.4.13 hoverable).
  const show = (e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && !tipRef.current?.matches(":popover-open")) tipRef.current?.showPopover?.();
  };
  const hide = (e: ReactPointerEvent) => {
    if (e.pointerType === "mouse" && tipRef.current?.matches(":popover-open")) tipRef.current?.hidePopover?.();
  };

  // Explicit, per-instance anchor pair: the implicit popovertarget anchor isn't applied in every browser yet.
  const anchor = `--${id}`;

  return (
    <span className="info-tip" onPointerEnter={show} onPointerLeave={hide}>
      <button
        type="button"
        className="info-tip-button"
        aria-label={label}
        aria-expanded={open}
        style={{ anchorName: anchor } as CSSProperties}
        {...({ popovertarget: id, popovertargetaction: "show" } as Record<string, string>)}
      >
        ?
      </button>
      <span
        ref={tipRef}
        id={id}
        role="tooltip"
        className="info-tip-text"
        style={{ positionAnchor: anchor } as CSSProperties}
        {...({ popover: "hint" } as Record<string, string>)}
      >
        {children}
      </span>
    </span>
  );
}

function PeopleCard({
  people,
  onAdd,
  canEdit,
  onSetUpi,
}: {
  people: Item<Person>[];
  onAdd: (name: string) => Promise<void>;
  /** Only whoever added a person, or the trip owner, may change their UPI id (so nobody can swap in their own). */
  canEdit: (by: string) => boolean;
  onSetUpi: (person: Item<Person>, upi: string | undefined) => Promise<void>;
}) {
  const [name, setName] = useState("");

  async function editUpi(person: Item<Person>) {
    const input = await promptDialog({
      title: `UPI id for ${person.name}`,
      label: "UPI id, like name@okhdfc. Encrypted with the trip; leave empty to remove it.",
      value: person.upi ?? "",
      maxLength: 100,
      confirmLabel: "Save",
    });
    if (input === null) return;
    const upi = input.trim();
    if (upi && !isValidVpa(upi)) {
      await confirmDialog({ title: "That isn't a UPI id", body: "It should look like name@bank, for example ankit@okhdfc.", confirmLabel: "OK" });
      return;
    }
    await onSetUpi(person, upi || undefined);
  }

  return (
    <section className="panel">
      <div className="panel-title">
        <Users size={18} />
        <h2>People</h2>
      </div>
      <div className="chip-row">
        {people.map((p) =>
          canEdit(p.by) ? (
            <button type="button" className="chip on" key={p.id} onClick={() => void editUpi(p)} title="Set UPI id for settle-up">
              {p.name}
              <span className="chip-note">{p.upi ? maskVpa(p.upi) : "+ UPI"}</span>
            </button>
          ) : (
            <span className="chip on static" key={p.id}>
              {p.name}
              {p.upi && <span className="chip-note">{maskVpa(p.upi)}</span>}
            </span>
          ),
        )}
      </div>
      <form
        className="category-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void onAdd(name.trim());
          setName("");
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add someone (no account needed)" maxLength={40} />
        <button>Add</button>
      </form>
    </section>
  );
}

function ShareCard({ code, highlight }: { code: string; highlight?: string }) {
  const [shown, setShown] = useState(Boolean(highlight));
  const [copied, setCopied] = useState("");
  const copy = async (what: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(what);
    setTimeout(() => setCopied(""), 1500);
  };
  return (
    <section className={`panel share-card ${highlight ? "highlight" : ""}`}>
      <div className="panel-title">
        <KeyRound size={18} />
        <h2>{highlight ?? "Invite friends"}</h2>
      </div>
      <p className="hint">
        Anyone with the code can join and read this trip. It's the only key: we can't see it or recover it, so keep a copy.
      </p>
      <code className="trip-code">{shown ? code : "••••••••-••••-••••-••••-••••••••••••"}</code>
      <div className="form-actions">
        <button className="ghost small-button" onClick={() => setShown(!shown)}>
          {shown ? "Hide" : "Show"}
        </button>
        <button className="ghost small-button" onClick={() => copy("code", code)}>
          <Copy size={15} />
          {copied === "code" ? "Copied" : "Copy code"}
        </button>
        <button className="ghost small-button" onClick={() => copy("link", inviteLink(code))}>
          <Copy size={15} />
          {copied === "link" ? "Copied" : "Copy invite link"}
        </button>
      </div>
    </section>
  );
}

const TRIP_ITEM_KINDS = ["people", "expenses", "settlements", "links", "notes"] as const;

/**
 * Owner-only "reset access": new code + new trip key, every document re-encrypted, everyone else removed, the old
 * code deleted. Nobody can rejoin with an old link, and anything they copied stays under a key that's no longer used.
 * One atomic batch, so a failure leaves the trip exactly as it was. Returns the new code.
 * ponytail: one batch caps at 500 writes (~490 items); chunk it with a key-version marker if a trip outgrows that.
 */
async function resetTripAccess(user: User, tripId: string, oldCode: string, oldKey: CryptoKey) {
  if (!db) throw new Error("Not connected.");
  const newCode = newTripCode();
  const newKey = await newTripKey();
  const batch = writeBatch(db);
  let writes = 0;
  const rekey = async (path: string, data: Sealed) => {
    batch.update(doc(db!, path), { ...(await seal(newKey, await open(oldKey, data, path), path)) });
    writes++;
  };

  const trip = await getDoc(doc(db, "trips", tripId));
  await rekey(`trips/${tripId}`, trip.data() as Sealed);
  for (const kind of TRIP_ITEM_KINDS) {
    for (const d of (await getDocs(collection(db, "trips", tripId, kind))).docs) await rekey(d.ref.path, d.data() as Sealed);
  }
  for (const d of (await getDocs(collection(db, "trips", tripId, "media"))).docs) {
    const bytes = await openBytes(oldKey, d.data() as Sealed, d.ref.path);
    batch.set(d.ref, { by: user.uid, updatedAt: serverTimestamp(), ...(await sealBytes(newKey, bytes, d.ref.path)) });
    writes++;
  }
  for (const d of (await getDocs(collection(db, "trips", tripId, "members"))).docs) {
    if (d.id !== user.uid) {
      batch.delete(d.ref);
      writes++;
    }
  }
  batch.delete(doc(db, "tripCodes", await lookupId(oldCode)));
  batch.set(doc(db, "tripCodes", await lookupId(newCode)), { tripId, ...(await wrapTripKey(newKey, newCode)) });
  if (writes + 2 > 500) throw new Error("This trip is too big to reset in one go (over ~490 items).");
  await batch.commit();
  rememberCode(tripId, newCode);
  return newCode;
}

function TripDanger({ user, tripId, code, tripKey, isOwner }: { user: User; tripId: string; code: string; tripKey: CryptoKey; isOwner: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function resetAccess() {
    const sure = await confirmDialog({
      title: "Reset who can open this trip?",
      body:
        "Everyone except you is removed, and the current code and invite link stop working. You get a new code to " +
        "share with the people who should stay. Use this if a link leaked or someone should no longer have access.",
      confirmLabel: "Reset access",
      danger: true,
    });
    if (!sure) return;
    setBusy(true);
    setError("");
    try {
      await resetTripAccess(user, tripId, code, tripKey);
      window.location.assign(`/trip?t=${tripId}&new=1&reset=1`); // shows the new code to share
    } catch (caught) {
      setError(errorText(caught, "Couldn't reset access. Nothing was changed."));
      setBusy(false);
    }
  }

  async function leave() {
    if (!db || !(await confirmDialog({ title: "Leave this trip?", body: "You can rejoin with the code.", confirmLabel: "Leave trip", danger: true }))) return;
    setBusy(true);
    const batch = writeBatch(db);
    batch.delete(doc(db, "trips", tripId, "members", user.uid));
    batch.delete(doc(db, "users", user.uid, "trips", tripId));
    await batch.commit();
    rememberCode(tripId, null);
    window.location.assign("/trips");
  }

  async function destroy() {
    const sure = await confirmDialog({
      title: "Delete this trip?",
      body: "Everything in it is deleted for everyone. This can't be undone.",
      confirmLabel: "Delete trip",
      danger: true,
    });
    if (!db || !sure) return;
    setBusy(true);
    // ponytail: one batch caps at 500 writes; chunk it if a trip ever holds more items than that.
    const batch = writeBatch(db);
    for (const kind of ["people", "expenses", "settlements", "links", "notes", "media", "members"]) {
      (await getDocs(collection(db, "trips", tripId, kind))).docs.forEach((d) => batch.delete(d.ref));
    }
    batch.delete(doc(db, "tripCodes", await lookupId(code)));
    batch.delete(doc(db, "users", user.uid, "trips", tripId));
    batch.delete(doc(db, "trips", tripId));
    await batch.commit();
    rememberCode(tripId, null);
    window.location.assign("/trips");
  }

  return (
    <div className="trip-danger">
      {isOwner ? (
        <>
          <button className="link-button danger-link" onClick={resetAccess} disabled={busy}>
            <KeyRound size={15} />
            Reset access (new code)
          </button>
          <button className="link-button danger-link" onClick={destroy} disabled={busy}>
            <Trash2 size={15} />
            Delete trip
          </button>
          {error && <p className="error">{error}</p>}
        </>
      ) : (
        <button className="link-button danger-link" onClick={leave} disabled={busy}>
          <LogOut size={15} />
          Leave trip
        </button>
      )}
    </div>
  );
}
