// Note size limits and text <-> checklist conversion (pure; used by src/TripNotes.tsx).
// Worst case within these limits (6 bytes per char once JSON-escaped) seals to < 100k chars, the cap that
// firestore.rules `sealed()` enforces on every trip item, so a note the editor allows can always be saved.

export const NOTE_LIMITS = { title: 100, body: 5000, items: 50, itemText: 200 } as const;

export type ChecklistItem = { id: string; text: string; done: boolean };

export const newItemId = () => globalThis.crypto.randomUUID().slice(0, 8);

/** Each non-empty line becomes an item, trimmed to the item limits. */
export function toItems(body: string): ChecklistItem[] {
  return body
    .split("\n")
    .map((line) => line.trim().slice(0, NOTE_LIMITS.itemText))
    .filter(Boolean)
    .slice(0, NOTE_LIMITS.items)
    .map((text) => ({ id: newItemId(), text, done: false }));
}

export const toBody = (items: ChecklistItem[]) => items.map((i) => i.text).join("\n").slice(0, NOTE_LIMITS.body);

/** Why a note can't be saved, or null if it fits. */
export function noteProblem(note: { title: string; body: string; items: ChecklistItem[] | null }) {
  if (note.title.length > NOTE_LIMITS.title) return `Title is over ${NOTE_LIMITS.title} characters.`;
  if (note.body.length > NOTE_LIMITS.body) return `Note is over ${NOTE_LIMITS.body.toLocaleString("en-IN")} characters.`;
  if (note.items && note.items.length > NOTE_LIMITS.items) return `Checklists hold up to ${NOTE_LIMITS.items} items.`;
  if (note.items?.some((i) => i.text.length > NOTE_LIMITS.itemText)) return `List items are up to ${NOTE_LIMITS.itemText} characters.`;
  return null;
}
