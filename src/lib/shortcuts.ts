/**
 * Customisable keyboard shortcuts.
 *
 * Every keyboard command the editor understands is an *action* with a stable
 * id and a list of default *bindings*. The user's changes are stored as
 * overrides — only the actions they changed — so a later version that adds or
 * changes a default still reaches everyone who never touched that action.
 *
 * A binding is a canonical string: modifiers in the order Mod, Alt, Shift,
 * then the key, joined by "+" — "Mod+Shift+Z", "Alt+Backspace", "[", "F".
 * "Mod" is Ctrl, or ⌘ on a Mac (either is accepted on every platform, as
 * before). Keys are named after the unshifted key on the keyboard, so
 * Shift+/ is the "?" key and Shift+= the "+" key.
 *
 * Overrides are written to localStorage synchronously on every change, so a
 * reload or a crash straight after a change keeps it; other open tabs pick
 * the change up through the `storage` event.
 */
import { useSyncExternalStore } from "react";
import { TOOL_FAMILIES, TOOLS } from "./tools";
import type { ToolId } from "./tools";

export const SHORTCUTS_KEY = "label-number-generator:shortcuts:v1";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/* ---------------------------------------------------------------------
 * Actions
 * ------------------------------------------------------------------ */

/**
 * Where an action listens. "editor" actions work anywhere in the editor.
 * "selectionTool" actions only while a selection tool is active, and then
 * win over an editor action on the same keys (Ctrl+A selects pixels with the
 * marquee, layers otherwise) — that sharing is deliberate, not a conflict.
 */
export type ShortcutScope = "editor" | "selectionTool";

export interface ShortcutAction {
  id: string;
  label: string;
  category: ShortcutCategory;
  defaults: string[];
  scope?: ShortcutScope;
  /** Also works on the Home screen. */
  home?: boolean;
  /** Fires again while the key is held (zoom, brush size, undo). */
  repeat?: boolean;
  /** Extra words the search should find it by. */
  keywords?: string;
}

export const SHORTCUT_CATEGORIES = ["File", "Edit", "Select", "Layer", "Filter", "View", "Brush", "Tools", "Help"] as const;
export type ShortcutCategory = (typeof SHORTCUT_CATEGORIES)[number];

/** The tool actions: one per tool slot. A family's key picks its current tool, Shift+key cycles it. */
const toolActions = (): ShortcutAction[] => {
  const out: ShortcutAction[] = [];
  const familyDone = new Set<string>();
  for (const t of TOOLS) {
    const family = TOOL_FAMILIES.find((f) => f.tools.includes(t.id));
    if (family) {
      if (familyDone.has(family.id)) continue;
      familyDone.add(family.id);
      out.push({
        id: `tool.${family.id}`,
        label: family.label,
        category: "Tools",
        defaults: [t.shortcut],
        keywords: family.tools.map((id) => TOOLS.find((d) => d.id === id)?.label ?? id).join(" "),
      });
      out.push({
        id: `toolCycle.${family.id}`,
        label: `${family.label}: next in the slot`,
        category: "Tools",
        defaults: [`Shift+${t.shortcut}`],
        keywords: "cycle",
      });
    } else {
      out.push({ id: `tool.${t.id}`, label: `${t.label} tool`, category: "Tools", defaults: [t.shortcut] });
    }
  }
  return out;
};

export const SHORTCUT_ACTIONS: ShortcutAction[] = [
  { id: "file.import", label: "Import / open a file…", category: "File", defaults: ["Mod+O"], home: true, keywords: "open" },
  { id: "file.save", label: "Save project…", category: "File", defaults: ["Mod+S"] },
  { id: "file.export", label: "Export image or PDF…", category: "File", defaults: ["Mod+Shift+E"] },
  { id: "file.print", label: "Print…", category: "File", defaults: ["Mod+P"] },

  { id: "edit.undo", label: "Undo", category: "Edit", defaults: ["Mod+Z"], repeat: true },
  { id: "edit.redo", label: "Redo", category: "Edit", defaults: ["Mod+Shift+Z", "Mod+Y"], repeat: true },
  { id: "edit.duplicate", label: "Duplicate layers", category: "Edit", defaults: ["Mod+D"] },
  { id: "edit.selectAllLayers", label: "Select all layers", category: "Edit", defaults: ["Mod+A"] },
  { id: "edit.delete", label: "Delete layers (or the selected pixels)", category: "Edit", defaults: ["Delete", "Backspace"], keywords: "remove clear" },
  { id: "edit.transform", label: "Free Transform", category: "Edit", defaults: ["Mod+T", "Mod+Alt+T"], keywords: "scale rotate" },
  { id: "edit.fill", label: "Fill…", category: "Edit", defaults: ["Shift+F5", "Shift+Backspace"] },
  { id: "edit.fillForeground", label: "Fill with the foreground colour", category: "Edit", defaults: ["Alt+Backspace"] },
  { id: "edit.fillForegroundPreserve", label: "Fill with the foreground colour, keeping transparency", category: "Edit", defaults: ["Alt+Shift+Backspace"] },
  { id: "edit.fillBackground", label: "Fill with the background colour", category: "Edit", defaults: ["Mod+Backspace"] },
  { id: "edit.fillBackgroundPreserve", label: "Fill with the background colour, keeping transparency", category: "Edit", defaults: ["Mod+Shift+Backspace"] },
  { id: "edit.findReplace", label: "Find and replace…", category: "Edit", defaults: ["Mod+Shift+F"], keywords: "search text font colour" },
  { id: "edit.swapColors", label: "Swap foreground and background colours", category: "Edit", defaults: ["X"] },
  { id: "edit.defaultColors", label: "Default colours (black / white)", category: "Edit", defaults: ["D"] },

  { id: "select.all", label: "Select all pixels (with a selection tool)", category: "Select", defaults: ["Mod+A"], scope: "selectionTool" },
  { id: "select.deselect", label: "Deselect pixels (with a selection tool)", category: "Select", defaults: ["Mod+D"], scope: "selectionTool" },
  { id: "select.reselect", label: "Reselect", category: "Select", defaults: ["Mod+Shift+D"] },
  { id: "select.inverse", label: "Inverse", category: "Select", defaults: ["Mod+Shift+I"], keywords: "invert" },
  { id: "select.refine", label: "Select and Mask…", category: "Select", defaults: ["Mod+Alt+R"], keywords: "refine" },
  { id: "select.feather", label: "Feather…", category: "Select", defaults: ["Shift+F6"] },
  { id: "select.fromPath", label: "Load the active path as a selection", category: "Select", defaults: ["Mod+Enter"] },
  { id: "select.addPath", label: "Add the active path to the selection", category: "Select", defaults: ["Mod+Shift+Enter"] },
  { id: "select.subtractPath", label: "Subtract the active path from the selection", category: "Select", defaults: ["Mod+Alt+Enter"] },

  { id: "layer.viaCopy", label: "Layer via copy", category: "Layer", defaults: ["Mod+J"] },
  { id: "layer.group", label: "Group layers", category: "Layer", defaults: ["Mod+G"] },
  { id: "layer.ungroup", label: "Ungroup", category: "Layer", defaults: ["Mod+Shift+G"] },
  { id: "layer.forward", label: "Bring forward", category: "Layer", defaults: ["Mod+]"], repeat: true, keywords: "arrange order" },
  { id: "layer.backward", label: "Send backward", category: "Layer", defaults: ["Mod+["], repeat: true, keywords: "arrange order" },
  { id: "layer.front", label: "Bring to front", category: "Layer", defaults: ["Mod+Shift+]"], keywords: "arrange order" },
  { id: "layer.back", label: "Send to back", category: "Layer", defaults: ["Mod+Shift+["], keywords: "arrange order" },

  { id: "layer.nextLinked", label: "Next linked layer (same layer, next design)", category: "Layer", defaults: ["Alt+]"], repeat: true, keywords: "artboard jump link" },
  { id: "layer.prevLinked", label: "Previous linked layer (same layer, previous design)", category: "Layer", defaults: ["Alt+["], repeat: true, keywords: "artboard jump link" },

  { id: "filter.last", label: "Last filter, again", category: "Filter", defaults: ["Mod+Alt+F"], keywords: "repeat" },
  { id: "filter.cameraRaw", label: "Camera Raw Filter…", category: "Filter", defaults: ["Mod+Shift+A"] },
  { id: "filter.liquify", label: "Liquify…", category: "Filter", defaults: ["Mod+Shift+X"] },
  { id: "filter.vanishingPoint", label: "Vanishing Point…", category: "Filter", defaults: ["Mod+Alt+V"] },

  { id: "view.zoomIn", label: "Zoom in", category: "View", defaults: ["=", "Shift+=", "Mod+=", "Mod+Shift+="], repeat: true },
  { id: "view.zoomOut", label: "Zoom out", category: "View", defaults: ["-", "Mod+-"], repeat: true },
  { id: "view.fit", label: "Fit on screen", category: "View", defaults: ["0", "Mod+0"] },
  { id: "view.actualSize", label: "Actual size (100%)", category: "View", defaults: ["Mod+1"] },
  { id: "view.grid", label: "Grid", category: "View", defaults: ["Mod+'"] },
  { id: "view.rulers", label: "Rulers", category: "View", defaults: ["Mod+R"] },
  { id: "view.guides", label: "Guides", category: "View", defaults: ["Mod+;"] },
  { id: "view.lockGuides", label: "Lock guides", category: "View", defaults: ["Mod+Alt+;"] },
  { id: "view.snapGuides", label: "Snap to guides", category: "View", defaults: ["Mod+Shift+;"] },
  { id: "view.focus", label: "Distraction-free mode", category: "View", defaults: ["F"], keywords: "focus fullscreen" },

  { id: "brush.smaller", label: "Smaller brush", category: "Brush", defaults: ["["], repeat: true, keywords: "size" },
  { id: "brush.larger", label: "Larger brush", category: "Brush", defaults: ["]"], repeat: true, keywords: "size" },
  { id: "brush.softer", label: "Softer brush", category: "Brush", defaults: ["Shift+["], repeat: true, keywords: "hardness" },
  { id: "brush.harder", label: "Harder brush", category: "Brush", defaults: ["Shift+]"], repeat: true, keywords: "hardness" },

  ...toolActions(),
  { id: "tool.nextShape", label: "Next shape for the Shape tool", category: "Tools", defaults: ["Shift+U"] },

  { id: "help.shortcuts", label: "Keyboard shortcuts", category: "Help", defaults: ["Shift+/"], keywords: "help keys" },
];

const ACTION_BY_ID = new Map(SHORTCUT_ACTIONS.map((a) => [a.id, a]));
export const actionById = (id: string): ShortcutAction | undefined => ACTION_BY_ID.get(id);

/** The tool action that selects a tool: its family's slot, or its own. */
export const toolActionId = (tool: ToolId): string => {
  const family = TOOL_FAMILIES.find((f) => f.tools.includes(tool));
  return family ? `tool.${family.id}` : `tool.${tool}`;
};

/**
 * Keys that are not customisable, shown in the dialog for reference. Some
 * are fixed because the editor relies on them (Esc, Enter, arrows, Space);
 * the rest are mouse gestures.
 */
export const FIXED_SHORTCUTS: [string, string][] = [
  ["Esc", "Cancel; drop the pixel selection, then deselect layers"],
  ["Enter", "Apply a crop or transform"],
  ["Arrows", "Nudge 1 mm (Shift: 0.1 mm)"],
  ["Space (hold)", "Pan with any tool"],
  ["Tab", "Move between fields and buttons"],
  [`${isMac ? "⌘" : "Ctrl+"}C / ${isMac ? "⌘" : "Ctrl+"}V`, "Copy / paste an image from the clipboard"],
  ["Alt + scroll", "Zoom in / out at the cursor"],
  [`${isMac ? "⌘" : "Ctrl"} + scroll / pinch`, "Zoom in / out at the cursor"],
  ["Shift-drag / Alt-drag", "Add to / subtract from a selection"],
  ["Shift-click a layer", "Select a range of layers"],
  [`${isMac ? "⌘" : "Ctrl"}-click a layer`, "Add / remove one layer"],
  ["Drag from a ruler", "New guide (Shift: snap to ruler ticks)"],
  ["Double-click a guide", "Edit guide"],
  ["Right-click (transforming)", "Skew, distort, perspective, warp, rotate, flip"],
  ["Right-click (Move tool)", "Pick from the layers under the pointer"],
];

/* ---------------------------------------------------------------------
 * Bindings
 * ------------------------------------------------------------------ */

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "OS", "AltGraph", "CapsLock", "Fn", "Hyper", "Super"]);

const CODE_KEYS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backslash: "\\",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

/** A shifted character, back to its key (US layout) — for events that carry no `code`. */
const SHIFTED: Record<string, string> = {
  "{": "[",
  "}": "]",
  ":": ";",
  '"': "'",
  "<": ",",
  ">": ".",
  "?": "/",
  "|": "\\",
  _: "-",
  "+": "=",
  "~": "`",
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
};

const NAMED_ALIASES: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  Esc: "Escape",
  Del: "Delete",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Left: "ArrowLeft",
  Right: "ArrowRight",
};

interface KeyLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

const compose = (mod: boolean, alt: boolean, shift: boolean, key: string): string =>
  [mod && "Mod", alt && "Alt", shift && "Shift", key].filter(Boolean).join("+");

/**
 * The binding a key event stands for, or null for a lone modifier. Letters
 * follow the keyboard layout (the key marked Z is Z); punctuation and digits
 * follow the physical key, so Shift and Alt don't change what was pressed.
 */
export const eventToBinding = (e: KeyLike): string | null => {
  const raw = e.key ?? "";
  if (!raw || MODIFIER_KEYS.has(raw) || raw === "Unidentified" || raw === "Dead") {
    // A dead key (Alt+letter on a Mac) still has a physical key to go by.
    if (!(raw === "Dead" && e.code && /^Key[A-Z]$/.test(e.code))) return null;
  }
  const code = e.code ?? "";
  let shift = !!e.shiftKey;
  let key: string;
  if (NAMED_ALIASES[raw]) key = NAMED_ALIASES[raw];
  else if (/^[a-z]$/i.test(raw)) key = raw.toUpperCase();
  else if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (CODE_KEYS[code]) key = CODE_KEYS[code];
  else if (SHIFTED[raw]) {
    key = SHIFTED[raw];
    shift = true;
  } else if (raw.length === 1) key = raw;
  else key = raw.charAt(0).toUpperCase() + raw.slice(1);
  return compose(!!(e.ctrlKey || e.metaKey), !!e.altKey, shift, key);
};

/** A binding string in canonical form, or null when it isn't one. */
export const normalizeBinding = (value: unknown): string | null => {
  if (typeof value !== "string" || !value || value.length > 40) return null;
  const parts = value.split("+");
  const key = parts.pop() ?? "";
  if (!key || MODIFIER_KEYS.has(key)) return null;
  const mods = new Set(parts.map((p) => p.trim()));
  for (const m of mods) if (m !== "Mod" && m !== "Alt" && m !== "Shift") return null;
  if (mods.size !== parts.length) return null;
  return compose(mods.has("Mod"), mods.has("Alt"), mods.has("Shift"), key.length === 1 ? key.toUpperCase() : key);
};

const KEY_LABELS: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  Delete: "Del",
  Backspace: isMac ? "⌫" : "Backspace",
  Enter: isMac ? "↩" : "Enter",
  "=": "=",
  "-": "−",
};

/** How a binding reads in menus and tooltips: "Ctrl+Shift+Z", or "⇧⌘Z" on a Mac. */
export const formatBinding = (binding: string): string => {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set(parts);
  // Shift+/ and Shift+= are the "?" and "+" keys: show what's printed on them.
  if (mods.size === 1 && mods.has("Shift") && (key === "/" || key === "=")) return key === "/" ? "?" : "+";
  const label = KEY_LABELS[key] ?? key;
  if (isMac) {
    return `${mods.has("Alt") ? "⌥" : ""}${mods.has("Shift") ? "⇧" : ""}${mods.has("Mod") ? "⌘" : ""}${label}`;
  }
  return [mods.has("Mod") && "Ctrl", mods.has("Alt") && "Alt", mods.has("Shift") && "Shift", label].filter(Boolean).join("+");
};

/** The same, in the form `aria-keyshortcuts` wants ("Control+Shift+Z"). */
export const ariaBinding = (binding: string): string => {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  return [...parts.map((p) => (p === "Mod" ? (isMac ? "Meta" : "Control") : p)), key === " " ? "Space" : key].join("+");
};

/**
 * Bindings that can't be assigned. Esc cancels the recording itself; the rest
 * the editor needs for itself, so taking them would break something else.
 */
export const reservedReason = (binding: string): string | null => {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const mods = new Set(parts);
  if (key === "Escape") return "Esc is kept for cancelling.";
  if (key === "Tab") return "Tab is kept for moving between fields.";
  if (key === "Space" && !mods.has("Mod") && !mods.has("Alt")) return "Space is kept for panning with any tool.";
  if (key.startsWith("Arrow")) return "The arrow keys are kept for nudging.";
  if (key === "Enter" && mods.size === 0) return "Enter is kept for applying a crop or transform.";
  if (mods.size === 1 && mods.has("Mod") && (key === "C" || key === "V" || key === "X"))
    return `${formatBinding(binding)} is kept for copy and paste.`;
  return null;
};

/** Bindings the browser or the system usually keeps for itself; allowed, with a warning. */
export const browserWarning = (binding: string): string | null => {
  const taken = ["Mod+W", "Mod+N", "Mod+T", "Mod+Q", "Mod+Shift+N", "Mod+Shift+T", "Mod+Shift+W", "F11", "F12", "Alt+F4"];
  return taken.includes(binding)
    ? `Your browser may keep ${formatBinding(binding)} for itself, so it might not reach the editor in a browser tab.`
    : null;
};

/* ---------------------------------------------------------------------
 * Keymaps
 * ------------------------------------------------------------------ */

/** Action id → its bindings, for every action. */
export type Keymap = Record<string, string[]>;
/** The actions the user changed, and what to. */
export type Overrides = Record<string, string[]>;

export const defaultKeymap = (): Keymap =>
  Object.fromEntries(SHORTCUT_ACTIONS.map((a) => [a.id, [...a.defaults]]));

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Overrides read back from storage, checked: unknown actions and bad bindings are dropped. */
export const normalizeOverrides = (value: unknown): Overrides => {
  const src = value && typeof value === "object" ? (value as { overrides?: unknown }).overrides : null;
  if (!src || typeof src !== "object" || Array.isArray(src)) return {};
  const out: Overrides = {};
  for (const [id, list] of Object.entries(src as Record<string, unknown>)) {
    const action = ACTION_BY_ID.get(id);
    if (!action || !Array.isArray(list)) continue;
    const clean: string[] = [];
    for (const b of list) {
      const n = normalizeBinding(b);
      if (n && !reservedReason(n) && !clean.includes(n)) clean.push(n);
    }
    if (!sameList(clean, action.defaults)) out[id] = clean.slice(0, 8);
  }
  return out;
};

export const applyOverrides = (overrides: Overrides): Keymap => ({ ...defaultKeymap(), ...overrides });

export const isCustomised = (overrides: Overrides, id: string) => id in overrides;

const scopeOf = (a: ShortcutAction): ShortcutScope => a.scope ?? "editor";

/**
 * The actions that already use `binding` in a way that would clash with
 * `id`: same keys, same scope. An editor action and a selection-tool action
 * may share keys — the selection tool's wins while it's active — so those are
 * returned separately as `shared`.
 */
export const findConflicts = (
  keymap: Keymap,
  id: string,
  binding: string
): { conflicts: ShortcutAction[]; shared: ShortcutAction[] } => {
  const self = ACTION_BY_ID.get(id);
  const conflicts: ShortcutAction[] = [];
  const shared: ShortcutAction[] = [];
  for (const action of SHORTCUT_ACTIONS) {
    if (action.id === id || !keymap[action.id]?.includes(binding)) continue;
    if (self && scopeOf(self) !== scopeOf(action)) shared.push(action);
    else conflicts.push(action);
  }
  return { conflicts, shared };
};

/** Every binding used by more than one action in the same scope (after edits in another tab, say). */
export const allConflicts = (keymap: Keymap): Map<string, string[]> => {
  const seen = new Map<string, string[]>();
  for (const action of SHORTCUT_ACTIONS) {
    for (const b of keymap[action.id] ?? []) {
      const k = `${scopeOf(action)}|${b}`;
      seen.set(k, [...(seen.get(k) ?? []), action.id]);
    }
  }
  const byAction = new Map<string, string[]>();
  for (const [k, ids] of seen) {
    if (ids.length < 2) continue;
    const binding = k.slice(k.indexOf("|") + 1);
    for (const id of ids) byAction.set(id, [...(byAction.get(id) ?? []), binding]);
  }
  return byAction;
};

/**
 * The actions bound to `binding`, best first: selection-tool actions ahead of
 * editor ones while a selection tool is active, then in list order. The
 * caller tries each until one applies.
 */
export const actionsFor = (keymap: Keymap, binding: string, ctx: { selectionTool: boolean; home?: boolean }): ShortcutAction[] => {
  const hits = SHORTCUT_ACTIONS.filter((a) => keymap[a.id]?.includes(binding));
  return hits
    .filter((a) => (ctx.home ? a.home : true))
    .filter((a) => scopeOf(a) !== "selectionTool" || ctx.selectionTool)
    .sort((a, b) => (scopeOf(b) === "selectionTool" ? 1 : 0) - (scopeOf(a) === "selectionTool" ? 1 : 0));
};

/* ---------------------------------------------------------------------
 * Store
 * ------------------------------------------------------------------ */

interface Snapshot {
  raw: string | null;
  overrides: Overrides;
  keymap: Keymap;
}

let cache: Snapshot | null = null;
const listeners = new Set<() => void>();

const readRaw = (): string | null => {
  try {
    return localStorage.getItem(SHORTCUTS_KEY);
  } catch {
    return cache?.raw ?? null;
  }
};

/** In-memory overrides when storage refuses to save, so the change still works this session. */
let unsaved: string | null = null;

const snapshot = (): Snapshot => {
  const raw = unsaved ?? readRaw();
  if (cache && cache.raw === raw) return cache;
  let overrides: Overrides = {};
  try {
    overrides = raw ? normalizeOverrides(JSON.parse(raw)) : {};
  } catch {
    overrides = {};
  }
  cache = { raw, overrides, keymap: applyOverrides(overrides) };
  return cache;
};

const emit = () => listeners.forEach((l) => l());

/** The current keymap. Cheap: it is re-read only when the stored text changes. */
export const getKeymap = (): Keymap => snapshot().keymap;
export const getOverrides = (): Overrides => snapshot().overrides;

/**
 * Save the overrides now. Returns false when the browser refuses (storage full
 * or blocked); the change then applies until the editor is reloaded.
 */
export const saveOverrides = (overrides: Overrides): boolean => {
  const clean = normalizeOverrides({ overrides });
  const raw = JSON.stringify({ version: 1, overrides: clean });
  let ok = true;
  try {
    if (Object.keys(clean).length === 0) localStorage.removeItem(SHORTCUTS_KEY);
    else localStorage.setItem(SHORTCUTS_KEY, raw);
    unsaved = null;
  } catch {
    unsaved = raw;
    ok = false;
  }
  emit();
  return ok;
};

/** Give an action these bindings, taking them off any action they clashed with. */
export const setBindings = (id: string, bindings: string[], takeFrom: string[] = []): boolean => {
  const current = snapshot();
  const next: Overrides = { ...current.overrides };
  next[id] = bindings;
  for (const other of takeFrom) {
    next[other] = (current.keymap[other] ?? []).filter((b) => !bindings.includes(b));
  }
  return saveOverrides(next);
};

export const resetAction = (id: string): boolean => {
  const next = { ...snapshot().overrides };
  delete next[id];
  return saveOverrides(next);
};

export const resetAllShortcuts = (): boolean => saveOverrides({});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SHORTCUTS_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
};

/** The keymap, re-rendering when it changes (here or in another tab). */
export const useKeymap = (): Keymap => useSyncExternalStore(subscribe, getKeymap, getKeymap);
export const useShortcutOverrides = (): Overrides =>
  useSyncExternalStore(subscribe, getOverrides, getOverrides);

/** The first binding of an action, formatted for a menu or tooltip; undefined when it has none. */
export const shortcutLabel = (id: string, keymap: Keymap = getKeymap()): string | undefined => {
  const b = keymap[id]?.[0];
  return b ? formatBinding(b) : undefined;
};

/** The key that picks a tool, for tooltips: "V", "Shift+M"… */
export const toolShortcut = (tool: ToolId, keymap: Keymap = getKeymap()): string | undefined =>
  shortcutLabel(toolActionId(tool), keymap);

export const ariaShortcuts = (id: string, keymap: Keymap = getKeymap()): string | undefined => {
  const list = keymap[id] ?? [];
  return list.length ? list.map(ariaBinding).join(" ") : undefined;
};
