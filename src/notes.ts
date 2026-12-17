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

/** One-tap packing checklists. Start from one, then edit like any checklist (it's encrypted like every note). */
export const PACKING_TEMPLATES: Record<string, string[]> = {
  Essentials: [
    "ID / passport", "Phone + charger", "Power bank", "Wallet, cards and some cash", "House keys", "Medicines",
    "Toothbrush and toiletries", "Sunglasses", "Water bottle", "Earphones",
  ],
  Beach: [
    "Swimwear", "Sunscreen (SPF 50)", "Flip-flops", "Hat or cap", "Beach towel", "After-sun / aloe gel", "Dry bag",
    "Light cotton clothes", "Insect repellent", "Waterproof phone pouch",
  ],
  "Trek / hike": [
    "Trekking shoes (broken in)", "Rain jacket / poncho", "Thermal layer", "Woollen socks", "Backpack rain cover",
    "Headlamp + spare batteries", "First-aid kit", "Energy snacks", "Trekking pole", "Water purification tablets",
    "Cap and sunscreen", "Quick-dry towel",
  ],
  International: [
    "Passport (6+ months valid) + visa", "Travel insurance", "Forex card / local cash", "Universal power adapter",
    "Copies of documents (cloud + paper)", "Local SIM / eSIM", "Flight tickets", "Hotel bookings",
    "Emergency contacts", "Pen for immigration forms",
  ],
  "Work trip": [
    "Laptop + charger", "Company ID", "Formal outfit", "Notebook and pen", "HDMI / USB-C adapter", "Business cards",
    "Receipts envelope (for claims)", "Presentation clicker",
  ],
  Weekend: ["Two outfits", "Sleepwear", "Toiletries", "Phone charger", "Comfortable shoes", "Light jacket", "Snacks for the road"],
};

export function packingChecklist(name: string): { title: string; items: ChecklistItem[] } {
  return { title: `Packing: ${name}`, items: (PACKING_TEMPLATES[name] ?? []).map((text) => ({ id: newItemId(), text, done: false })) };
}
