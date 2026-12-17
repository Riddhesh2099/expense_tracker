// Keep-style notes and checklists (bucket lists) for a trip. Pure UI: the trip page encrypts and stores them.
import { useEffect, useId, useRef, useState } from "react";
import { CheckSquare, NotebookPen, Pin, PinOff, Plus, Trash2, X } from "lucide-react";
import { type ChecklistItem, newItemId, NOTE_LIMITS, noteProblem, PACKING_TEMPLATES, packingChecklist, toBody, toItems } from "./notes";
import { confirmDialog } from "./dialogs";

export type TripNote = {
  title: string;
  body: string; // plain text; empty for checklists
  items: ChecklistItem[] | null; // null = text note, array = checklist
  color: NoteColor;
  pinned: boolean;
};
type Stored = TripNote & { id: string; by: string; createdAt: Date };
export type NoteColor = "plain" | "yellow" | "green" | "blue" | "pink" | "purple";

const COLORS: NoteColor[] = ["plain", "yellow", "green", "blue", "pink", "purple"];

export function NotesBoard({
  notes,
  onAdd,
  onSave,
  onRemove,
}: {
  notes: Stored[];
  onAdd: (note: TripNote) => Promise<void>;
  onSave: (id: string, note: TripNote) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const sorted = [...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.getTime() - a.createdAt.getTime());
  const open = notes.find((n) => n.id === openId) ?? null;

  return (
    <section className="panel notes-board">
      <div className="panel-title">
        <NotebookPen size={18} />
        <h2>Notes &amp; bucket list</h2>
        <span className="summary-count">{notes.length}</span>
      </div>
      <Composer onAdd={onAdd} />
      {sorted.length ? (
        <div className="notes-grid">
          {sorted.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              onOpen={() => setOpenId(note.id)}
              onToggle={(itemId) =>
                onSave(note.id, {
                  ...note,
                  items: note.items?.map((i) => (i.id === itemId ? { ...i, done: !i.done } : i)) ?? null,
                })
              }
              onPin={() => onSave(note.id, { ...note, pinned: !note.pinned })}
            />
          ))}
        </div>
      ) : (
        <p className="hint">Packing lists, places to eat, a bucket list for the trip… everyone in the trip can edit.</p>
      )}
      {open && (
        <NoteDialog
          key={open.id}
          note={open}
          onClose={async (next) => {
            setOpenId(null);
            if (next) await onSave(open.id, next);
          }}
          onRemove={async () => {
            if (!(await confirmDialog({ title: "Delete this note?", body: "It's removed for everyone in the trip.", confirmLabel: "Delete", danger: true }))) return;
            setOpenId(null);
            await onRemove(open.id);
          }}
        />
      )}
    </section>
  );
}

function Composer({ onAdd }: { onAdd: (note: TripNote) => Promise<void> }) {
  const [expanded, setExpanded] = useState(false);
  const templateId = useId();
  const [draft, setDraft] = useState<TripNote>({ title: "", body: "", items: null, color: "plain", pinned: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const empty = !draft.title.trim() && !draft.body.trim() && !draft.items?.some((i) => i.text.trim());

  async function save() {
    if (empty) return reset();
    const problem = noteProblem(draft);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await onAdd({ ...draft, title: draft.title.trim(), items: draft.items?.filter((i) => i.text.trim()) ?? null });
      reset();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't save the note.");
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setDraft({ title: "", body: "", items: null, color: "plain", pinned: false });
    setError("");
    setExpanded(false);
  }

  if (!expanded) {
    return (
      <div className="note-composer collapsed">
        <button type="button" className="composer-start" onClick={() => setExpanded(true)}>
          Take a note…
        </button>
        <button
          type="button"
          className="icon-only ghost"
          aria-label="New checklist"
          title="New checklist (bucket list)"
          onClick={() => {
            setDraft({ ...draft, items: [{ id: newItemId(), text: "", done: false }] });
            setExpanded(true);
          }}
        >
          <CheckSquare size={18} />
        </button>
        <label className="visually-hidden" htmlFor={templateId}>
          Start a packing list
        </label>
        <select
          id={templateId}
          className="template-select"
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            setDraft({ ...draft, ...packingChecklist(e.target.value), body: "" });
            setExpanded(true);
          }}
        >
          <option value="">Packing list…</option>
          {Object.keys(PACKING_TEMPLATES).map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
      </div>
    );
  }

  // Not a <form>: Enter must add a checklist line (or a newline), never save the note, like Keep.
  return (
    <div className={`note-composer note-${draft.color}`}>
      <NoteFields note={draft} onChange={setDraft} autoFocus />
      {error && <p className="error">{error}</p>}
      <div className="note-toolbar">
        <ColorPicker value={draft.color} onChange={(color) => setDraft({ ...draft, color })} />
        <ModeToggle note={draft} onChange={setDraft} />
        <span className="spacer" />
        <button type="button" className="ghost small-button" onClick={reset}>
          Cancel
        </button>
        <button type="button" className="small-button" onClick={() => void save()} disabled={busy || empty}>
          Save
        </button>
      </div>
    </div>
  );
}

function NoteCard({
  note,
  onOpen,
  onToggle,
  onPin,
}: {
  note: Stored;
  onOpen: () => void;
  onToggle: (itemId: string) => void;
  onPin: () => void;
}) {
  const open = (note.items ?? []).filter((i) => !i.done);
  const done = (note.items ?? []).filter((i) => i.done);
  return (
    <article className={`note-card note-${note.color}`}>
      <button type="button" className="note-pin icon-only ghost" onClick={onPin} aria-label={note.pinned ? "Unpin" : "Pin"}>
        {note.pinned ? <PinOff size={15} /> : <Pin size={15} />}
      </button>
      {/* The card body opens the editor; checkboxes inside toggle without opening it. */}
      <div
        className="note-open"
        role="button"
        tabIndex={0}
        onClick={onOpen}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onOpen())}
        aria-label={`Open note ${note.title || ""}`.trim()}
      >
        {note.title && <h3>{note.title}</h3>}
        {note.items ? (
          <ul className="note-checklist">
            {[...open, ...done].slice(0, 10).map((item) => (
              <li key={item.id} className={item.done ? "done" : ""}>
                <input
                  type="checkbox"
                  checked={item.done}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => onToggle(item.id)}
                  aria-label={item.text}
                />
                <span>{item.text}</span>
              </li>
            ))}
            {open.length + done.length > 10 && <li className="more">+{open.length + done.length - 10} more</li>}
          </ul>
        ) : (
          <p className="note-body">{note.body}</p>
        )}
      </div>
    </article>
  );
}

function NoteDialog({
  note,
  onClose,
  onRemove,
}: {
  note: Stored;
  onClose: (next: TripNote | null) => void;
  onRemove: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<TripNote>({
    title: note.title,
    body: note.body,
    items: note.items,
    color: note.color,
    pinned: note.pinned,
  });

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  // Save on close only if something changed: one write per edit session, not per keystroke.
  const close = () => {
    const changed = JSON.stringify(draft) !== JSON.stringify({ title: note.title, body: note.body, items: note.items, color: note.color, pinned: note.pinned });
    const problem = changed ? noteProblem(draft) : null;
    if (problem) return setError(problem); // stay open so nothing is lost
    onClose(changed ? { ...draft, items: draft.items?.filter((i) => i.text.trim()) ?? null } : null);
  };

  return (
    <dialog
      ref={ref}
      className={`note-dialog note-${draft.color}`}
      onCancel={(e) => {
        e.preventDefault(); // Escape: close through our handler so edits are saved
        close();
      }}
      onClick={(e) => e.target === ref.current && close()} // click on the backdrop
    >
      <div className="note-dialog-inner">
        <NoteFields note={draft} onChange={setDraft} />
        {error && <p className="error">{error}</p>}
        <div className="note-toolbar">
          <ColorPicker value={draft.color} onChange={(color) => setDraft({ ...draft, color })} />
          <ModeToggle note={draft} onChange={setDraft} />
          <button type="button" className="icon-only ghost danger" onClick={onRemove} aria-label="Delete note">
            <Trash2 size={16} />
          </button>
          <span className="spacer" />
          <button type="button" className="small-button" onClick={close}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
}

/** "4,100 / 5,000" once a field passes 80% of its limit; nothing before that. */
function Counter({ used, limit, unit = "" }: { used: number; limit: number; unit?: string }) {
  if (used < limit * 0.8) return null;
  return (
    <span className={`note-counter ${used >= limit ? "full" : ""}`} aria-live="polite">
      {used.toLocaleString("en-IN")} / {limit.toLocaleString("en-IN")}
      {unit}
    </span>
  );
}

function NoteFields({ note, onChange, autoFocus = false }: { note: TripNote; onChange: (n: TripNote) => void; autoFocus?: boolean }) {
  const setItems = (items: ChecklistItem[]) => onChange({ ...note, items });
  const listFull = (note.items?.length ?? 0) >= NOTE_LIMITS.items;
  return (
    <>
      <input
        className="note-title-input"
        value={note.title}
        onChange={(e) => onChange({ ...note, title: e.target.value })}
        placeholder="Title"
        maxLength={NOTE_LIMITS.title}
        aria-label="Note title"
      />
      {note.items ? (
        <ul className="note-checklist editing">
          {note.items.map((item, index) => (
            <li key={item.id} className={item.done ? "done" : ""}>
              <input
                type="checkbox"
                checked={item.done}
                onChange={() => setItems(note.items!.map((i) => (i.id === item.id ? { ...i, done: !i.done } : i)))}
                aria-label={`Done: ${item.text || "item"}`}
              />
              <input
                value={item.text}
                autoFocus={autoFocus && index === note.items!.length - 1}
                onChange={(e) => setItems(note.items!.map((i) => (i.id === item.id ? { ...i, text: e.target.value } : i)))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (listFull) return;
                    const next = [...note.items!];
                    next.splice(index + 1, 0, { id: newItemId(), text: "", done: false });
                    setItems(next);
                  }
                }}
                placeholder="List item"
                maxLength={NOTE_LIMITS.itemText}
                aria-label="List item"
              />
              <button
                type="button"
                className="icon-only ghost"
                onClick={() => setItems(note.items!.filter((i) => i.id !== item.id))}
                aria-label="Remove item"
              >
                <X size={14} />
              </button>
            </li>
          ))}
          <li className="list-foot">
            {listFull ? (
              <span className="hint small">Checklists hold up to {NOTE_LIMITS.items} items.</span>
            ) : (
              <button
                type="button"
                className="link-button add-item"
                onClick={() => setItems([...note.items!, { id: newItemId(), text: "", done: false }])}
              >
                <Plus size={14} />
                List item
              </button>
            )}
            <Counter used={note.items.length} limit={NOTE_LIMITS.items} unit=" items" />
          </li>
        </ul>
      ) : (
        <>
          <textarea
            className="note-body-input"
            value={note.body}
            onChange={(e) => onChange({ ...note, body: e.target.value })}
            placeholder="Take a note…"
            rows={4}
            maxLength={NOTE_LIMITS.body}
            autoFocus={autoFocus}
            aria-label="Note text"
          />
          <Counter used={note.body.length} limit={NOTE_LIMITS.body} />
        </>
      )}
    </>
  );
}

function ModeToggle({ note, onChange }: { note: TripNote; onChange: (n: TripNote) => void }) {
  return (
    <button
      type="button"
      className="icon-only ghost"
      aria-label={note.items ? "Turn into a text note" : "Turn into a checklist"}
      title={note.items ? "Text note" : "Checklist"}
      onClick={() =>
        onChange(note.items ? { ...note, body: toBody(note.items), items: null } : { ...note, items: toItems(note.body), body: "" })
      }
    >
      {note.items ? <NotebookPen size={16} /> : <CheckSquare size={16} />}
    </button>
  );
}

function ColorPicker({ value, onChange }: { value: NoteColor; onChange: (c: NoteColor) => void }) {
  return (
    <div className="color-dots" role="radiogroup" aria-label="Note colour">
      {COLORS.map((color) => (
        <button
          key={color}
          type="button"
          role="radio"
          aria-checked={value === color}
          aria-label={color}
          className={`color-dot note-${color} ${value === color ? "on" : ""}`}
          onClick={() => onChange(color)}
        />
      ))}
    </div>
  );
}
