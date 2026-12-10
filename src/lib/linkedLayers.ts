/**
 * Linked layers: the same layer repeated on several designs — a logo, an
 * address block, a tagline on every label of a range — kept in step.
 *
 * Layers that share a `linkId` are one family. While syncing is on, an edit
 * to one member is carried to the others in the same undo step. What is
 * carried is the CHANGE, not the whole layer:
 *
 *  - only the fields the edit touched are copied, so a member that was given
 *    a different colour on purpose keeps it when another's text is edited;
 *  - settings that are groups of fields (typography, layer style) are merged
 *    field by field for the same reason;
 *  - position, size and rotation move by the same amount rather than to the
 *    same place, so a member nudged on one design stays nudged — and they can
 *    be left out altogether;
 *  - visibility, the group a layer sits in and its place in the stack belong
 *    to each design and are never carried.
 *
 * With syncing off the links stay — the members can still be stepped
 * through — but every edit is local.
 */
import { useSyncExternalStore } from "react";
import type { LabelDesign, LabelElement } from "../types";
import { fitPointText, isPointText } from "./textLayout";
import { newId } from "./units";

/* ---------------------------------------------------------------------
 * Preferences
 * ------------------------------------------------------------------ */

export const LINK_PREFS_KEY = "label-number-generator:linked-layers:v1";

export interface LinkPrefs {
  /** Carry an edit to one linked layer over to the others. */
  sync: boolean;
  /** Carry moves, resizes and rotations too. */
  geometry: boolean;
}

export const DEFAULT_LINK_PREFS: LinkPrefs = { sync: true, geometry: true };

let prefsCache: { raw: string | null; prefs: LinkPrefs } | null = null;
/** In-memory prefs when storage refuses to save, so the choice still holds this session. */
let unsavedPrefs: string | null = null;
const prefListeners = new Set<() => void>();

const readPrefsRaw = (): string | null => {
  if (unsavedPrefs !== null) return unsavedPrefs;
  try {
    return localStorage.getItem(LINK_PREFS_KEY);
  } catch {
    return null;
  }
};

export const getLinkPrefs = (): LinkPrefs => {
  const raw = readPrefsRaw();
  if (prefsCache && prefsCache.raw === raw) return prefsCache.prefs;
  let prefs = DEFAULT_LINK_PREFS;
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (typeof v === "object" && v !== null) {
      const r = v as Record<string, unknown>;
      prefs = {
        sync: typeof r.sync === "boolean" ? r.sync : DEFAULT_LINK_PREFS.sync,
        geometry: typeof r.geometry === "boolean" ? r.geometry : DEFAULT_LINK_PREFS.geometry,
      };
    }
  } catch {
    prefs = DEFAULT_LINK_PREFS;
  }
  prefsCache = { raw, prefs };
  return prefs;
};

export const setLinkPrefs = (patch: Partial<LinkPrefs>): void => {
  const raw = JSON.stringify({ ...getLinkPrefs(), ...patch });
  try {
    localStorage.setItem(LINK_PREFS_KEY, raw);
    unsavedPrefs = null;
  } catch {
    unsavedPrefs = raw;
  }
  prefListeners.forEach((l) => l());
};

const subscribePrefs = (listener: () => void) => {
  prefListeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === LINK_PREFS_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    prefListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
};

export const useLinkPrefs = (): LinkPrefs => useSyncExternalStore(subscribePrefs, getLinkPrefs, getLinkPrefs);

/* ---------------------------------------------------------------------
 * Families
 * ------------------------------------------------------------------ */

/** Smart object contents open in a tab are a view of another design, not a design to link across. */
const isDocument = (d: LabelDesign) => !d.smartContentOf;

export interface LinkedMember {
  designId: string;
  designName: string;
  elementId: string;
  elementName: string;
}

/** Every layer with this link id, in design order then layer order. */
export const linkFamily = (designs: LabelDesign[], linkId: string | undefined): LinkedMember[] => {
  if (!linkId) return [];
  const out: LinkedMember[] = [];
  for (const d of designs) {
    if (!isDocument(d)) continue;
    for (const e of d.elements) {
      if (e.linkId === linkId) out.push({ designId: d.id, designName: d.name, elementId: e.id, elementName: e.name });
    }
  }
  return out;
};

/** How many layers each link id has. A link with one member left links nothing. */
export const linkSizes = (designs: LabelDesign[]): Map<string, number> => {
  const sizes = new Map<string, number>();
  for (const d of designs) {
    if (!isDocument(d)) continue;
    for (const e of d.elements) if (e.linkId) sizes.set(e.linkId, (sizes.get(e.linkId) ?? 0) + 1);
  }
  return sizes;
};

/** The member after (or before) this one, wrapping round; null when the layer is linked to nothing. */
export const stepLinked = (
  designs: LabelDesign[],
  designId: string,
  elementId: string,
  direction: 1 | -1
): { member: LinkedMember; index: number; total: number } | null => {
  const design = designs.find((d) => d.id === designId);
  const el = design?.elements.find((e) => e.id === elementId);
  const family = linkFamily(designs, el?.linkId);
  if (family.length < 2) return null;
  const at = family.findIndex((m) => m.designId === designId && m.elementId === elementId);
  if (at < 0) return null;
  const index = (at + direction + family.length) % family.length;
  return { member: family[index], index, total: family.length };
};

/* ---------------------------------------------------------------------
 * Linking and unlinking
 * ------------------------------------------------------------------ */

const matchKey = (e: LabelElement) => `${e.type}\u0000${e.name.trim().toLowerCase()}`;

export interface LinkOutcome {
  designs: LabelDesign[];
  /** Layers on other designs that joined a link. */
  linked: number;
  /** How many of the chosen layers found at least one match. */
  matched: number;
  /** Names of the chosen layers with no match on any other design. */
  unmatched: string[];
  /** The other designs that were looked in. */
  searched: number;
}

/**
 * Link layers of design `designId` with the same layer on every other design:
 * the layer of the same kind and name. Where a design has several of that
 * name, they pair up in order — the second "Text" with the second "Text".
 * Existing differences between the layers are kept; only later edits sync.
 * `elementIds` null means every layer of the design.
 */
export const linkMatching = (
  designs: LabelDesign[],
  designId: string,
  elementIds: string[] | null,
  makeId: () => string = newId
): LinkOutcome => {
  const source = designs.find((d) => d.id === designId);
  const others = designs.filter((d) => isDocument(d) && d.id !== designId);
  const none: LinkOutcome = { designs, linked: 0, matched: 0, unmatched: [], searched: others.length };
  if (!source || !isDocument(source)) return none;

  // nth layer of each kind-and-name, per design.
  const index = (d: LabelDesign) => {
    const byKey = new Map<string, LabelElement[]>();
    for (const e of d.elements) byKey.set(matchKey(e), [...(byKey.get(matchKey(e)) ?? []), e]);
    return byKey;
  };
  const sourceIndex = index(source);
  const otherIndex = new Map(others.map((d) => [d.id, index(d)]));
  const chosen = source.elements.filter((e) => elementIds === null || elementIds.includes(e.id));

  /** element id → the link id it takes, per design. */
  const assign = new Map<string, Map<string, string>>();
  const set = (dId: string, eId: string, linkId: string) => {
    const m = assign.get(dId) ?? new Map<string, string>();
    assign.set(dId, m);
    m.set(eId, linkId);
  };
  let linked = 0;
  let matched = 0;
  const unmatched: string[] = [];
  for (const s of chosen) {
    const nth = (sourceIndex.get(matchKey(s)) ?? []).indexOf(s);
    const targets: { design: LabelDesign; el: LabelElement }[] = [];
    for (const d of others) {
      const el = otherIndex.get(d.id)?.get(matchKey(s))?.[nth];
      if (el) targets.push({ design: d, el });
    }
    if (targets.length === 0) {
      // Already linked to something that is still there counts as matched, not as a miss.
      if (linkFamily(designs, s.linkId).length < 2) unmatched.push(s.name);
      continue;
    }
    matched += 1;
    const linkId = s.linkId ?? makeId();
    if (!s.linkId) set(source.id, s.id, linkId);
    for (const t of targets) {
      if (t.el.linkId === linkId) continue;
      set(t.design.id, t.el.id, linkId);
      linked += 1;
    }
  }
  if (assign.size === 0) return { ...none, matched, unmatched };
  return {
    designs: designs.map((d) => {
      const m = assign.get(d.id);
      if (!m) return d;
      return { ...d, elements: d.elements.map((e) => (m.has(e.id) ? ({ ...e, linkId: m.get(e.id) } as LabelElement) : e)) };
    }),
    linked,
    matched,
    unmatched,
    searched: others.length,
  };
};

const withoutLink = (e: LabelElement): LabelElement => {
  const { linkId: _old, ...rest } = e;
  void _old;
  return rest as LabelElement;
};

/**
 * Take layers out of their links. A link left with a single member is
 * removed from that member too, so nothing shows as linked to nothing.
 */
export const unlinkLayers = (designs: LabelDesign[], designId: string, elementIds: string[]): LabelDesign[] => {
  const gone = new Set(elementIds);
  let changed = false;
  let next = designs.map((d) => {
    if (d.id !== designId || !d.elements.some((e) => gone.has(e.id) && e.linkId)) return d;
    changed = true;
    return { ...d, elements: d.elements.map((e) => (gone.has(e.id) && e.linkId ? withoutLink(e) : e)) };
  });
  if (!changed) return designs;
  const sizes = linkSizes(next);
  next = next.map((d) => {
    if (!isDocument(d) || !d.elements.some((e) => e.linkId && (sizes.get(e.linkId) ?? 0) < 2)) return d;
    return { ...d, elements: d.elements.map((e) => (e.linkId && (sizes.get(e.linkId) ?? 0) < 2 ? withoutLink(e) : e)) };
  });
  return next;
};

/* ---------------------------------------------------------------------
 * Syncing
 * ------------------------------------------------------------------ */

type Rec = Record<string, unknown>;
const isPlain = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Identity, and what belongs to one design: never carried across a link. */
const LOCAL_KEYS = new Set(["id", "type", "linkId", "groupId", "visible", "sourceId"]);
const GEOMETRY_KEYS = new Set(["x", "y", "width", "height", "rotation"]);
const MIN_SIZE_MM = 0.1;

const sameValue = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

type FieldChange =
  | { kind: "delta"; delta: number }
  /** A group of settings: only the ones that changed. `value` is the whole group, for a member that has none. */
  | { kind: "merge"; set: Rec; remove: string[]; value: unknown }
  | { kind: "set"; value: unknown };

/** What an edit changed on a layer, as something that can be replayed on another. */
const diffElement = (was: LabelElement, now: LabelElement, geometry: boolean): Map<string, FieldChange> => {
  const a = was as unknown as Rec;
  const b = now as unknown as Rec;
  const changes = new Map<string, FieldChange>();
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (LOCAL_KEYS.has(key) || a[key] === b[key]) continue;
    if (GEOMETRY_KEYS.has(key)) {
      if (geometry && typeof a[key] === "number" && typeof b[key] === "number") {
        changes.set(key, { kind: "delta", delta: (b[key] as number) - (a[key] as number) });
      }
      continue;
    }
    if (isPlain(a[key]) && isPlain(b[key])) {
      const x = a[key] as Rec;
      const y = b[key] as Rec;
      const set: Rec = {};
      const remove: string[] = [];
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (sameValue(x[k], y[k])) continue;
        if (y[k] === undefined) remove.push(k);
        else set[k] = y[k];
      }
      if (Object.keys(set).length || remove.length) changes.set(key, { kind: "merge", set, remove, value: y });
      continue;
    }
    if (!sameValue(a[key], b[key])) changes.set(key, { kind: "set", value: b[key] });
  }
  // Point text sizes its own box: after a text or type change the box that
  // moved here is a result, and each member works out its own.
  if (isPointText(now) && (changes.has("text") || changes.has("typography") || changes.has("textMode"))) {
    for (const key of ["x", "y", "width", "height"]) changes.delete(key);
  }
  return changes;
};

const round = (v: number) => Math.round(v * 1000) / 1000;

const applyChange = (target: Rec, key: string, change: FieldChange): void => {
  if (change.kind === "delta") {
    const current = typeof target[key] === "number" ? (target[key] as number) : 0;
    const next = round(current + change.delta);
    target[key] = key === "width" || key === "height" ? Math.max(MIN_SIZE_MM, next) : next;
    return;
  }
  if (change.kind === "merge" && isPlain(target[key])) {
    const merged: Rec = { ...(target[key] as Rec), ...change.set };
    for (const k of change.remove) delete merged[k];
    target[key] = merged;
    return;
  }
  if (change.value === undefined) delete target[key];
  else target[key] = change.value;
};

export interface SyncOptions {
  /** Carry moves, resizes and rotations. */
  geometry: boolean;
  /** Layers whose edits stay local this time. */
  exclude?: ReadonlySet<string>;
  /** The design being edited: where two members changed the same thing, its layer wins. */
  activeId?: string | null;
}

/**
 * Carry what changed on linked layers between `before` and `after` over to
 * the other members of their links. Returns `after` itself when there is
 * nothing to carry. A member that changed a field itself in the same edit
 * keeps its own value for it.
 */
export const syncLinkedLayers = (before: LabelDesign[], after: LabelDesign[], opts: SyncOptions): LabelDesign[] => {
  if (before === after) return after;
  const prevById = new Map(before.map((d) => [d.id, d]));
  interface Source {
    elementId: string;
    type: string;
    changes: Map<string, FieldChange>;
  }
  const byLink = new Map<string, Source[]>();
  const own = new Map<string, Map<string, FieldChange>>();
  const ordered = [...after].sort((a, b) => Number(b.id === opts.activeId) - Number(a.id === opts.activeId));
  for (const d of ordered) {
    const prev = prevById.get(d.id);
    if (!prev || !isDocument(d) || prev.elements === d.elements) continue;
    const prevEls = new Map(prev.elements.map((e) => [e.id, e]));
    for (const el of d.elements) {
      if (!el.linkId) continue;
      const was = prevEls.get(el.id);
      // A layer that is new, was just linked or changed kind has no edit to carry.
      if (!was || was === el || was.linkId !== el.linkId || was.type !== el.type) continue;
      const changes = diffElement(was, el, opts.geometry);
      if (changes.size === 0) continue;
      own.set(el.id, changes);
      if (opts.exclude?.has(el.id)) continue;
      byLink.set(el.linkId, [...(byLink.get(el.linkId) ?? []), { elementId: el.id, type: el.type, changes }]);
    }
  }
  if (byLink.size === 0) return after;

  const at = Date.now();
  let any = false;
  const out = after.map((d) => {
    if (!isDocument(d)) return d;
    let changed = false;
    const elements = d.elements.map((el) => {
      const sources = el.linkId ? byLink.get(el.linkId) : undefined;
      if (!sources) return el;
      const mine = own.get(el.id);
      let next: Rec | null = null;
      const done = new Set<string>();
      for (const source of sources) {
        if (source.elementId === el.id || source.type !== el.type) continue;
        for (const [key, change] of source.changes) {
          // Its own edit to the same field stands; so does the first member's to reach it.
          if (mine?.has(key) || done.has(key)) continue;
          done.add(key);
          next ??= { ...(el as unknown as Rec) };
          applyChange(next, key, change);
        }
      }
      if (!next) return el;
      changed = true;
      return next as unknown as LabelElement;
    });
    if (!changed) return d;
    any = true;
    // Point text on the other designs sizes its box to its new words, as it does on this one.
    return { ...fitPointText(d, { ...d, elements }), updatedAt: at };
  });
  return any ? out : after;
};
