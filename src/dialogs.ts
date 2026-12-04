// Native <dialog> replacements for window.confirm / window.prompt (Modern Web Guidance: dialog, Rule 1).
// The browser provides the modal semantics, focus containment, Esc / back-gesture dismissal, ::backdrop and focus
// return to the invoker, so there is no role="dialog", aria-modal, focus trap or Esc handler here.
// Built with createElement + textContent only: messages can contain user text (expense titles, names).

type Base = { title: string; body?: string; confirmLabel?: string; cancelLabel?: string };

let seq = 0;

function open<T>(opts: Base & { danger?: boolean; field?: { label: string; value: string; maxLength?: number } }, read: (choice: string, input: HTMLInputElement | null) => T) {
  return new Promise<T>((resolve) => {
    const id = `app-dialog-${++seq}`;
    const dialog = document.createElement("dialog");
    dialog.className = "app-dialog";
    dialog.setAttribute("aria-labelledby", `${id}-title`);
    dialog.setAttribute("closedby", "any"); // Esc, back gesture and click outside all cancel (progressive enhancement)

    const heading = document.createElement("h1"); // first heading in the modal's scope
    heading.id = `${id}-title`;
    heading.textContent = opts.title;
    dialog.append(heading);

    if (opts.body) {
      const body = document.createElement("p");
      body.id = `${id}-body`;
      body.textContent = opts.body;
      dialog.setAttribute("aria-describedby", body.id);
      dialog.append(body);
    }

    const form = document.createElement("form");
    form.method = "dialog";

    let input: HTMLInputElement | null = null;
    if (opts.field) {
      const label = document.createElement("label");
      label.htmlFor = `${id}-field`;
      label.textContent = opts.field.label;
      input = document.createElement("input");
      input.id = `${id}-field`;
      input.name = "value";
      input.value = opts.field.value;
      input.required = true;
      input.autofocus = true; // primary field first
      if (opts.field.maxLength) input.maxLength = opts.field.maxLength;
      form.append(label, input);
    }

    const actions = document.createElement("div");
    actions.className = "app-dialog-actions";
    const cancel = document.createElement("button");
    cancel.type = "submit";
    cancel.value = "cancel";
    cancel.formNoValidate = true; // cancelling never needs a valid field
    cancel.className = "ghost";
    cancel.textContent = opts.cancelLabel ?? "Cancel";
    const confirm = document.createElement("button");
    confirm.type = "submit";
    confirm.value = "confirm";
    confirm.textContent = opts.confirmLabel ?? "OK";
    if (opts.danger) {
      confirm.classList.add("danger-button");
      cancel.autofocus = true; // the safe action gets focus in a destructive confirmation
    } else if (!input) {
      confirm.autofocus = true;
    }
    actions.append(cancel, confirm);
    form.append(actions);
    dialog.append(form);

    if (!("closedBy" in HTMLDialogElement.prototype)) {
      // Light-dismiss fallback (Safari): press and release both outside the dialog's box.
      const outside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      dialog.addEventListener("pointerdown", (e) => (pressedOutside = outside(e)));
      dialog.addEventListener("pointerup", (e) => pressedOutside && outside(e) && dialog.close());
    }

    dialog.addEventListener("close", () => {
      const choice = dialog.returnValue; // "" = dismissed (Esc, back, click outside)
      dialog.returnValue = "";
      dialog.remove();
      resolve(read(choice, input));
    });

    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Resolves true only when the confirm button was chosen. `danger` focuses Cancel and styles the action red. */
export function confirmDialog(opts: Base & { danger?: boolean }) {
  return open(opts, (choice) => choice === "confirm");
}

/** Resolves the trimmed text, or null when cancelled or left empty. */
export function promptDialog(opts: Base & { label: string; value?: string; maxLength?: number }) {
  return open({ ...opts, field: { label: opts.label, value: opts.value ?? "", maxLength: opts.maxLength } }, (choice, input) =>
    choice === "confirm" ? input?.value.trim() || null : null,
  );
}
