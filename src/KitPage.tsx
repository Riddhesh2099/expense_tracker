// Travel kit (/kit): tools that aren't tied to one trip. A flight tracker, and two packing templates per account
// that can be ticked off right here or copied into a trip's (encrypted) notes.
import { FormEvent, useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { Backpack, Check, Luggage, Pencil, PlaneTakeoff, RotateCcw, Send, Trash2 } from "lucide-react";
import { db } from "./firebase";
import { collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, serverTimestamp, setDoc } from "./store";
import { confirmDialog } from "./dialogs";
import { flightStatusUrl, normalizeFlightNumber } from "./lib";
import { NOTE_LIMITS, PACKING_TEMPLATES, toItems } from "./notes";
import type { TripNote } from "./TripNotes";
import { open, type Sealed, seal } from "./tripCrypto";
import { keyFor, savedCodes, type TripMeta } from "./tripKeys";

const SLOTS = ["slot1", "slot2"] as const;
type Slot = (typeof SLOTS)[number];
type Template = { name: string; items: string }; // items: one per line

export function KitApp({ user }: { user: User }) {
  const [templates, setTemplates] = useState<Partial<Record<Slot, Template>>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    if (!db) return;
    return onSnapshot(
      collection(db, "users", user.uid, "packing"),
      (snap) => setTemplates(Object.fromEntries(snap.docs.map((d) => [d.id, d.data() as Template]))),
      (err) => setError(`Couldn't load your templates: ${err.message}`),
    );
  }, [user.uid]);

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <a className="eyebrow" href="/">
            ← Ridventure
          </a>
          <h1>Travel kit</h1>
        </div>
      </header>
      {error && <p className="error banner">{error}</p>}
      <section className="workspace">
        <section className="panel">
          <div className="panel-title">
            <Luggage size={18} />
            <h2>Packing templates</h2>
          </div>
          <p className="hint">Two per account. Pack straight from one here, or copy it into a trip's notes for the group.</p>
          <div className="kit-slots">
            {SLOTS.map((slot) => (
              <TemplateSlot key={slot} uid={user.uid} slot={slot} template={templates[slot]} />
            ))}
          </div>
        </section>
        <div className="side-stack">
          <TrackFlight />
        </div>
      </section>
    </main>
  );
}

function TemplateSlot({ uid, slot, template }: { uid: string; slot: Slot; template?: Template }) {
  const [mode, setMode] = useState<"view" | "edit" | "pack" | "send">("view");
  const [draft, setDraft] = useState<Template>({ name: "", items: "" });
  const [error, setError] = useState("");
  const ref = db ? doc(db, "users", uid, "packing", slot) : null;

  function startEdit(from?: string) {
    setDraft(template && !from ? template : { name: from ?? "", items: from ? (PACKING_TEMPLATES[from] ?? []).join("\n") : "" });
    setError("");
    setMode("edit");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const items = toItems(draft.items);
    if (!draft.name.trim()) return setError("Give it a name.");
    if (!items.length) return setError("Add at least one item, one per line.");
    if (!ref) return;
    // Writes are applied locally at once (and queued offline); only a server rejection comes back here.
    setDoc(ref, { name: draft.name.trim().slice(0, 40), items: items.map((i) => i.text).join("\n"), updatedAt: serverTimestamp() }).catch(
      (caught: unknown) => setError(caught instanceof Error ? caught.message : "Couldn't save the template."),
    );
    setMode("view");
  }

  async function remove() {
    if (!ref || !(await confirmDialog({ title: `Delete "${template?.name}"?`, confirmLabel: "Delete", danger: true }))) return;
    await deleteDoc(ref);
    clearTicks(slot);
    setMode("view");
  }

  if (mode === "edit") {
    const lines = draft.items.split("\n").filter((l) => l.trim()).length;
    return (
      <form className="kit-slot" onSubmit={save}>
        <label className="field-label">
          Name
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={40} required placeholder="e.g. Beach weekend" />
        </label>
        <label className="field-label">
          Items, one per line ({lines}/{NOTE_LIMITS.items})
          <textarea
            value={draft.items}
            onChange={(e) => setDraft({ ...draft, items: e.target.value })}
            rows={10}
            placeholder={"Passport\nCharger\nSunscreen"}
          />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="kit-actions">
          <button type="button" className="ghost small-button" onClick={() => setMode("view")}>
            Cancel
          </button>
          <button className="small-button">
            <Check size={16} />
            Save template
          </button>
        </div>
      </form>
    );
  }

  if (!template) {
    return (
      <div className="kit-slot empty">
        <Backpack size={22} aria-hidden="true" />
        <p>Empty slot</p>
        <label className="visually-hidden" htmlFor={`start-${slot}`}>
          Start a template
        </label>
        <select id={`start-${slot}`} value="" onChange={(e) => e.target.value && startEdit(e.target.value === "blank" ? "" : e.target.value)}>
          <option value="">Create a template…</option>
          <option value="blank">Blank</option>
          {Object.keys(PACKING_TEMPLATES).map((name) => (
            <option key={name} value={name}>
              Start from {name}
            </option>
          ))}
        </select>
      </div>
    );
  }

  const items = template.items.split("\n").filter(Boolean);
  return (
    <div className="kit-slot">
      <div className="kit-slot-head">
        <h3>{template.name}</h3>
        <span className="hint">{items.length} items</span>
      </div>
      {mode === "pack" ? (
        <PackNow slot={slot} items={items} onClose={() => setMode("view")} />
      ) : mode === "send" ? (
        <SendToTrip uid={uid} template={template} onClose={() => setMode("view")} />
      ) : (
        <>
          <p className="kit-preview">{items.slice(0, 6).join(" · ")}{items.length > 6 ? " …" : ""}</p>
          <div className="kit-actions">
            <button type="button" className="small-button" onClick={() => setMode("pack")}>
              <Check size={16} />
              Pack now
            </button>
            <button type="button" className="ghost small-button" onClick={() => setMode("send")}>
              <Send size={16} />
              Use for a trip
            </button>
            <button type="button" className="icon-only ghost" aria-label={`Edit ${template.name}`} onClick={() => startEdit()}>
              <Pencil size={16} />
            </button>
            <button type="button" className="icon-only ghost danger" aria-label={`Delete ${template.name}`} onClick={() => void remove()}>
              <Trash2 size={16} />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// Ticks while packing are per device (you pack on one phone); the template itself stays untouched.
const ticksKey = (slot: Slot) => `ridv-pack-${slot}`;
function readTicks(slot: Slot): string[] {
  try {
    return JSON.parse(localStorage.getItem(ticksKey(slot)) ?? "[]");
  } catch {
    return [];
  }
}
function clearTicks(slot: Slot) {
  try {
    localStorage.removeItem(ticksKey(slot));
  } catch {
    // storage blocked: nothing to clear
  }
}

function PackNow({ slot, items, onClose }: { slot: Slot; items: string[]; onClose: () => void }) {
  const [ticked, setTicked] = useState<string[]>(() => readTicks(slot));
  useEffect(() => {
    try {
      localStorage.setItem(ticksKey(slot), JSON.stringify(ticked));
    } catch {
      // storage blocked: ticks last until the page closes
    }
  }, [slot, ticked]);
  const toggle = (item: string) => setTicked(ticked.includes(item) ? ticked.filter((t) => t !== item) : [...ticked, item]);
  return (
    <>
      <p className="hint">
        {ticked.filter((t) => items.includes(t)).length} of {items.length} packed
      </p>
      <ul className="pack-list">
        {items.map((item) => (
          <li key={item}>
            <label>
              <input type="checkbox" checked={ticked.includes(item)} onChange={() => toggle(item)} />
              <span>{item}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="kit-actions">
        <button type="button" className="ghost small-button" onClick={() => setTicked([])}>
          <RotateCcw size={16} />
          Untick all
        </button>
        <button type="button" className="small-button" onClick={onClose}>
          Done
        </button>
      </div>
    </>
  );
}

/** Copy a template into a trip as a checklist note, sealed with that trip's key like every other note. */
function SendToTrip({ uid, template, onClose }: { uid: string; template: Template; onClose: () => void }) {
  const [trips, setTrips] = useState<{ id: string; name: string; key: CryptoKey }[] | null>(null);
  const [picked, setPicked] = useState("");
  const [sent, setSent] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!db) return;
    let alive = true;
    (async () => {
      const codes = savedCodes();
      const ids = (await getDocs(collection(db!, "users", uid, "trips"))).docs.map((d) => d.id).filter((id) => codes[id]);
      const opened = await Promise.all(
        ids.map(async (id) => {
          try {
            const key = await keyFor(id, codes[id]);
            const snap = await getDoc(doc(db!, "trips", id));
            return { id, key, name: (await open<TripMeta>(key, snap.data() as Sealed, `trips/${id}`)).name };
          } catch {
            return null; // deleted, removed, or locked on this device
          }
        }),
      );
      if (alive) setTrips(opened.filter((t) => t !== null));
    })().catch(() => alive && setTrips([]));
    return () => {
      alive = false;
    };
  }, [uid]);

  async function send() {
    const trip = trips?.find((t) => t.id === picked);
    if (!db || !trip) return;
    setError("");
    try {
      const ref = doc(collection(db, "trips", trip.id, "notes"));
      const note: TripNote = { title: template.name, body: "", items: toItems(template.items), color: "plain", pinned: false };
      await setDoc(ref, { by: uid, createdAt: serverTimestamp(), ...(await seal(trip.key, note, ref.path)) });
      setSent(trip.id);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't add it to the trip.");
    }
  }

  if (sent) {
    return (
      <p className="hint">
        Added to the trip's notes. <a href={`/trip?t=${sent}`}>Open the trip →</a>{" "}
        <button type="button" className="link-button" onClick={onClose}>
          Close
        </button>
      </p>
    );
  }
  if (!trips) return <p className="hint">Loading your trips…</p>;
  if (!trips.length) return <p className="hint">No trips unlocked on this device yet.</p>;
  return (
    <>
      <label className="field-label">
        Add a copy to
        <select value={picked} onChange={(e) => setPicked(e.target.value)}>
          <option value="">Choose a trip…</option>
          {trips.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {error && <p className="error">{error}</p>}
      <div className="kit-actions">
        <button type="button" className="ghost small-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="small-button" onClick={() => void send()} disabled={!picked}>
          <Send size={16} />
          Add to trip
        </button>
      </div>
    </>
  );
}

function TrackFlight() {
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
    <form className="panel form-panel" onSubmit={track}>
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
          aria-describedby="flight-hint"
        />
      </label>
      <p id="flight-hint" className={problem ? "error" : "hint"}>
        {problem || "Opens today's live status (departure, arrival, delays, gate) in a new tab."}
      </p>
      <button>
        <PlaneTakeoff size={18} />
        Track
      </button>
    </form>
  );
}
