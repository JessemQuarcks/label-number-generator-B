/**
 * Gestures, for the undo history: every press anywhere in the page starts a
 * new gesture, and so does every key press outside a text field. Edits made
 * during one gesture (or after it, before the next: a stroke that finishes
 * rendering after the button comes up) can merge into one undo step; edits
 * from two gestures never do.
 *
 * Not new gestures: a held key repeating (holding an arrow nudges as one
 * step), modifier keys (Shift pressed mid-drag to constrain it), any key while
 * a pointer is down, and typing in a field (keystrokes merge by time instead).
 */

let seq = 0;
let held = 0;
let installed = false;

const down = () => {
  seq++;
  held++;
};
const up = () => {
  held = Math.max(0, held - 1);
};
const reset = () => {
  held = 0;
};

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Fn"]);

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? "") || !!el.isContentEditable);
};

const key = (e: KeyboardEvent) => {
  if (e.repeat || held > 0 || MODIFIERS.has(e.key) || isTyping(e.target)) return;
  seq++;
};

/** Listen for presses on the window, once. Capture phase, so nothing can stop it. */
export const installGestureTracking = () => {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("pointerdown", down, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
  // A release outside the window (or a lost capture) must not leave a press "held" forever.
  window.addEventListener("blur", reset);
  window.addEventListener("keydown", key, true);
};

/** The current gesture, and whether a pointer is still down in it. */
export const currentGesture = (): { gesture: number; held: boolean } => ({ gesture: seq, held: held > 0 });

/** Start a new gesture without a press: undo and redo, keyboard commands that must not merge. */
export const breakGesture = () => {
  seq++;
};
