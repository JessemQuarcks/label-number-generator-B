/**
 * The preset library: every preset the user has saved — brushes, gradients,
 * layer styles, strokes and Camera Raw presets — behind one interface, so
 * they can be browsed, renamed, grouped, exported and imported together.
 *
 * Stroke and Camera Raw presets stay in the storage they always had (the
 * Layer Style and Camera Raw dialogs read it directly); brushes, gradients
 * and whole layer styles, and the list of groups, are kept under the
 * library's own key. Everything read back is validated per kind, so a stale
 * or hand-edited entry can't reach a filter or a brush.
 *
 * Every change is written at once, and to every store or to none: if the
 * browser refuses one write, the ones before it are put back.
 */
import { useSyncExternalStore } from "react";
import type { Gradient, LayerStyle, StrokeStyle } from "../../types";
import type { BrushSettings } from "../brush";
import { BRUSH_PRESETS, BRUSH_TIPS, DEFAULT_BRUSH } from "../brush";
import { GRADIENT_PRESETS } from "../gradients";
import { normalizeBrush } from "../workspace";
import { normalizeGradient, normalizeLayerStyle, normalizeOne } from "../styleStorage";
import { defaultStyle, enabledStyles, styleLabel } from "../layerStyle";
import { loadStrokeEntries, MAX_STROKE_PRESETS, STROKE_PRESETS_KEY, writeStrokeEntries } from "../styleDefaults";
import {
  CAMERA_RAW_PRESETS_KEY,
  loadUserPresets,
  normalizePresetPatch,
  USER_PRESET_LIMIT,
  writeUserPresets,
} from "../cameraRawPresets";
import { CAMERA_RAW_PRESETS } from "../filters/cameraRaw";
import type { CameraRawPresetPatch } from "../filters/cameraRaw";

export const PRESET_LIBRARY_KEY = "label-number-generator:preset-library:v1";

/* ---------------------------------------------------------------------
 * Kinds
 * ------------------------------------------------------------------ */

export type PresetKind = "brush" | "gradient" | "layerStyle" | "stroke" | "cameraRaw";

/** A brush preset keeps the tip and its dynamics, not the colours in use. */
export type BrushPresetData = Omit<BrushSettings, "color" | "secondaryColor">;

export interface PresetDataMap {
  brush: BrushPresetData;
  gradient: Gradient;
  layerStyle: LayerStyle;
  stroke: StrokeStyle;
  cameraRaw: CameraRawPresetPatch;
}

export interface KindInfo {
  kind: PresetKind;
  /** "Brushes" */
  title: string;
  /** "brush" — for sentences: "a brush preset". */
  noun: string;
  /** Most presets of this kind the library keeps. */
  limit: number;
}

export const PRESET_KINDS: KindInfo[] = [
  { kind: "brush", title: "Brushes", noun: "brush", limit: 500 },
  { kind: "gradient", title: "Gradients", noun: "gradient", limit: 500 },
  { kind: "layerStyle", title: "Layer styles", noun: "layer style", limit: 500 },
  { kind: "stroke", title: "Strokes", noun: "stroke", limit: MAX_STROKE_PRESETS },
  { kind: "cameraRaw", title: "Camera Raw", noun: "Camera Raw", limit: USER_PRESET_LIMIT },
];

export const kindInfo = (kind: PresetKind): KindInfo => PRESET_KINDS.find((k) => k.kind === kind) ?? PRESET_KINDS[0];
export const isPresetKind = (v: unknown): v is PresetKind => PRESET_KINDS.some((k) => k.kind === v);

/** The kinds kept under the library's own key; the others have storage of their own. */
const OWN_KINDS: PresetKind[] = ["brush", "gradient", "layerStyle"];

export interface LibraryPreset<K extends PresetKind = PresetKind> {
  /** Unique across the library: the kind, then the preset's id in its own store. */
  id: string;
  kind: K;
  name: string;
  /** The group it is filed under; unset means ungrouped. */
  group?: string;
  /** When it was saved (ms since 1970); 0 when unknown. */
  created: number;
  data: PresetDataMap[K];
  /** Ships with the editor: shown for reference, never changed, exported or replaced. */
  builtIn?: true;
}

export interface LibraryState {
  presets: LibraryPreset[];
  /** Every group, including empty ones, in the order they were made. */
  groups: string[];
}

/* ---------------------------------------------------------------------
 * Names
 * ------------------------------------------------------------------ */

export const PRESET_NAME_MAX = 80;
export const GROUP_NAME_MAX = 40;
export const GROUP_LIMIT = 100;

const clean = (v: unknown, max: number): string =>
  // Control characters (a stray newline or NUL from a damaged file) never belong in a name.
  // eslint-disable-next-line no-control-regex
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max).trim() : "";

export const cleanPresetName = (v: unknown): string => clean(v, PRESET_NAME_MAX);
export const cleanGroupName = (v: unknown): string => clean(v, GROUP_NAME_MAX);

/** What two names are compared by: case and accents-as-typed don't make a different name. */
export const nameKey = (name: string): string => name.normalize("NFC").toLowerCase();

/** `base`, or "base (2)", "base (3)"… — the first that isn't in `taken` (a set of `nameKey`s). */
export const uniqueName = (base: string, taken: ReadonlySet<string>, max = PRESET_NAME_MAX): string => {
  const start = clean(base, max) || "Untitled";
  if (!taken.has(nameKey(start))) return start;
  const stem = start.replace(/\s*\(\d+\)$/, "") || start;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = `${stem.slice(0, max - suffix.length).trim()}${suffix}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
};

/* ---------------------------------------------------------------------
 * Validation, per kind
 * ------------------------------------------------------------------ */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

const NO_GRADIENT: Gradient = { stops: [] };
const STROKE_FIELDS = Object.keys(defaultStyle("stroke"));
const BRUSH_FIELDS = Object.keys(DEFAULT_BRUSH);

/**
 * A preset's settings made safe for its kind — wrong types and out-of-range
 * values fall back, unknown fields are dropped — or null when there is
 * nothing of that kind in `v` at all.
 */
export const normalizePresetData = <K extends PresetKind>(kind: K, v: unknown): PresetDataMap[K] | null => {
  const done = (data: PresetDataMap[PresetKind] | null | undefined) => (data ?? null) as PresetDataMap[K] | null;
  if (!isRec(v)) return null;
  switch (kind as PresetKind) {
    case "brush": {
      if (!BRUSH_FIELDS.some((f) => f in v)) return null;
      const { color: _c, secondaryColor: _s, ...rest } = normalizeBrush(v);
      void _c;
      void _s;
      return done(rest);
    }
    case "gradient": {
      const g = normalizeGradient(v, NO_GRADIENT);
      return done(g === NO_GRADIENT ? null : g);
    }
    case "layerStyle":
      return done(normalizeLayerStyle(v));
    case "stroke": {
      if (!STROKE_FIELDS.some((f) => f in v)) return null;
      const st = normalizeOne("stroke", v);
      return done(st ? { ...st, enabled: true } : null);
    }
    case "cameraRaw": {
      const patch = normalizePresetPatch(v);
      return done(Object.keys(patch).length ? patch : null);
    }
  }
  return null;
};

/** JSON with keys in a fixed order, so equal settings always give equal text. */
const stable = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isRec(v)) {
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
};

/** Whether two presets of a kind hold the same settings. */
export const sameData = (a: unknown, b: unknown): boolean => stable(a) === stable(b);

const CAMERA_RAW_PANELS: Record<string, string> = {
  profile: "Profile",
  treatment: "Treatment",
  basic: "Basic",
  curve: "Curve",
  mixer: "Colour mixer",
  grading: "Colour grading",
  detail: "Detail",
  optics: "Optics",
  effects: "Effects",
  calibration: "Calibration",
};

/** One line on what a preset holds, for the library list. */
export const describePreset = (p: LibraryPreset): string => {
  switch (p.kind) {
    case "brush": {
      const b = p.data as Partial<BrushPresetData>;
      const tip = BRUSH_TIPS.find((t) => t.value === b.tip)?.label ?? "Round";
      return [tip, b.size !== undefined ? `${Math.round(b.size)} px` : "", b.hardness !== undefined ? `hardness ${Math.round(b.hardness)}%` : ""]
        .filter(Boolean)
        .join(" · ");
    }
    case "gradient": {
      const g = p.data as Gradient;
      const clear = g.stops.some((s) => s.opacity !== undefined && s.opacity < 100);
      return `${g.stops.length} colour stops${clear ? " · with transparency" : ""}`;
    }
    case "layerStyle": {
      const on = enabledStyles(p.data as LayerStyle);
      return on.length ? on.map(styleLabel).join(", ") : "Blending options";
    }
    case "stroke": {
      const st = p.data as StrokeStyle;
      return `${st.size} mm ${st.position} · ${st.fill === "gradient" ? "gradient" : st.color}`;
    }
    case "cameraRaw": {
      const panels = Object.keys(p.data as Rec).map((k) => CAMERA_RAW_PANELS[k] ?? k);
      return panels.length ? panels.join(", ") : "No settings";
    }
  }
};

/* ---------------------------------------------------------------------
 * Built-in presets
 * ------------------------------------------------------------------ */

let builtIns: LibraryPreset[] | null = null;

/** The presets that ship with the editor, for browsing alongside the user's own. */
export const builtInPresets = (): LibraryPreset[] => {
  builtIns ??= [
    ...BRUSH_PRESETS.map(
      (p): LibraryPreset => ({ id: `builtin:brush:${p.key}`, kind: "brush", name: p.label, created: 0, data: p.settings as BrushPresetData, builtIn: true })
    ),
    ...GRADIENT_PRESETS.map(
      (p): LibraryPreset => ({ id: `builtin:gradient:${p.key}`, kind: "gradient", name: p.label, created: 0, data: p.gradient, builtIn: true })
    ),
    ...CAMERA_RAW_PRESETS.map(
      (p): LibraryPreset => ({ id: `builtin:cameraRaw:${p.id}`, kind: "cameraRaw", name: p.name, group: p.group, created: 0, data: p.patch, builtIn: true })
    ),
  ];
  return builtIns;
};

/* ---------------------------------------------------------------------
 * Reading
 * ------------------------------------------------------------------ */

const STORE_KEYS = [PRESET_LIBRARY_KEY, STROKE_PRESETS_KEY, CAMERA_RAW_PRESETS_KEY] as const;

const rawOf = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const fullId = (kind: PresetKind, id: string) => `${kind}:${id}`;
const storeId = (p: LibraryPreset) => p.id.slice(p.kind.length + 1);

let idCounter = 0;
const newId = () => `p${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** The library's own key, made safe: junk entries are skipped, ids made unique. */
const readOwn = (raw: string | null): LibraryState => {
  let parsed: unknown = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  if (!isRec(parsed)) return { presets: [], groups: [] };
  const groups: string[] = [];
  const groupKeys = new Set<string>();
  for (const g of Array.isArray(parsed.groups) ? parsed.groups : []) {
    const name = cleanGroupName(g);
    if (!name || groupKeys.has(nameKey(name)) || groups.length >= GROUP_LIMIT) continue;
    groupKeys.add(nameKey(name));
    groups.push(name);
  }
  const presets: LibraryPreset[] = [];
  const seen = new Set<string>();
  const counts = new Map<PresetKind, number>();
  for (const item of Array.isArray(parsed.presets) ? parsed.presets : []) {
    if (!isRec(item) || !isPresetKind(item.kind) || !OWN_KINDS.includes(item.kind)) continue;
    const kind = item.kind;
    const data = normalizePresetData(kind, item.data);
    const n = counts.get(kind) ?? 0;
    if (!data || n >= kindInfo(kind).limit) continue;
    let id = fullId(kind, typeof item.id === "string" && item.id ? item.id.slice(0, 64) : `p${presets.length}`);
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    counts.set(kind, n + 1);
    const group = cleanGroupName(item.group);
    presets.push({
      id,
      kind,
      name: cleanPresetName(item.name) || `Untitled ${kindInfo(kind).noun}`,
      ...(group ? { group } : {}),
      created: typeof item.created === "number" && Number.isFinite(item.created) ? item.created : 0,
      data,
    });
  }
  return { presets, groups };
};

const readAll = (raws: (string | null)[]): LibraryState => {
  const own = readOwn(raws[0]);
  const presets: LibraryPreset[] = [
    ...own.presets,
    ...loadStrokeEntries().map(
      (p): LibraryPreset => ({ id: fullId("stroke", p.id), kind: "stroke", name: p.name, ...(p.group ? { group: p.group } : {}), created: p.created, data: p.stroke })
    ),
    ...loadUserPresets().map(
      (p): LibraryPreset => ({ id: fullId("cameraRaw", p.id), kind: "cameraRaw", name: p.name, ...(p.group ? { group: p.group } : {}), created: p.created, data: p.patch })
    ),
  ];
  // A preset may name a group the list has lost (a hand-edited store): the group exists all the same.
  const groups = [...own.groups];
  const keys = new Map(groups.map((g) => [nameKey(g), g]));
  for (const p of presets) {
    if (!p.group) continue;
    const known = keys.get(nameKey(p.group));
    if (known) p.group = known;
    else {
      keys.set(nameKey(p.group), p.group);
      groups.push(p.group);
    }
  }
  return { presets, groups };
};

let cache: { raws: (string | null)[]; state: LibraryState } | null = null;
const listeners = new Set<() => void>();

/** The library as it is stored now. Cheap: re-read only when the stored text changes. */
export const getLibrary = (): LibraryState => {
  const raws = STORE_KEYS.map(rawOf);
  if (cache && cache.raws.every((r, i) => r === raws[i])) return cache.state;
  cache = { raws, state: readAll(raws) };
  return cache.state;
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || (STORE_KEYS as readonly string[]).includes(e.key)) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
};

/** The library, re-rendering when it changes (here or in another tab). */
export const useLibrary = (): LibraryState => useSyncExternalStore(subscribe, getLibrary, getLibrary);

/** The user's presets of one kind, in the order they were saved. */
export const presetsOf = <K extends PresetKind>(state: LibraryState, kind: K): LibraryPreset<K>[] =>
  state.presets.filter((p) => p.kind === kind) as unknown as LibraryPreset<K>[];

export const findByName = (state: LibraryState, kind: PresetKind, name: string, exceptId?: string): LibraryPreset | undefined => {
  const key = nameKey(name);
  return state.presets.find((p) => p.kind === kind && p.id !== exceptId && nameKey(p.name) === key);
};

/* ---------------------------------------------------------------------
 * Writing
 * ------------------------------------------------------------------ */

const serializeOwn = (state: LibraryState): string | null => {
  const presets = state.presets
    .filter((p) => OWN_KINDS.includes(p.kind))
    .map((p) => ({ id: storeId(p), kind: p.kind, name: p.name, ...(p.group ? { group: p.group } : {}), created: p.created, data: p.data }));
  return presets.length || state.groups.length ? JSON.stringify({ version: 1, groups: state.groups, presets }) : null;
};

/**
 * Store `next` as the whole library. All three stores change, or none: when
 * the browser refuses a write (storage full or blocked), the ones already
 * made are undone and false comes back.
 */
export const commitLibrary = (next: LibraryState): boolean => {
  const before = STORE_KEYS.map(rawOf);
  const strokes = presetsOf(next, "stroke").map((p) => ({ id: storeId(p), name: p.name, stroke: p.data, ...(p.group ? { group: p.group } : {}), created: p.created }));
  const raw = presetsOf(next, "cameraRaw").map((p) => ({ id: storeId(p), name: p.name, patch: p.data, created: p.created, ...(p.group ? { group: p.group } : {}) }));
  const sameAs = (a: LibraryPreset[], b: LibraryPreset[]) => a.length === b.length && a.every((p, i) => p === b[i]);
  const current = getLibrary();
  let ok = true;
  try {
    const own = serializeOwn(next);
    if (own === null) localStorage.removeItem(PRESET_LIBRARY_KEY);
    else if (own !== before[0]) localStorage.setItem(PRESET_LIBRARY_KEY, own);
    // The other two are only rewritten when their presets changed, so an untouched store keeps its exact text.
    if (!sameAs(presetsOf(next, "stroke"), presetsOf(current, "stroke"))) ok = writeStrokeEntries(strokes);
    if (ok && !sameAs(presetsOf(next, "cameraRaw"), presetsOf(current, "cameraRaw"))) ok = writeUserPresets(raw);
  } catch {
    ok = false;
  }
  if (!ok) {
    STORE_KEYS.forEach((key, i) => {
      try {
        if (rawOf(key) === before[i]) return;
        if (before[i] === null) localStorage.removeItem(key);
        else localStorage.setItem(key, before[i] as string);
      } catch {
        // Nothing more can be done; the next read shows what is really stored.
      }
    });
  }
  cache = null;
  listeners.forEach((l) => l());
  return ok;
};

export type LibraryResult<T = unknown> = ({ ok: true } & T) | { ok: false; reason: "name" | "exists" | "limit" | "invalid" | "missing" | "storage"; message: string };

const fail = (reason: Exclude<LibraryResult, { ok: true }>["reason"], message: string): { ok: false; reason: typeof reason; message: string } => ({
  ok: false,
  reason,
  message,
});

const STORAGE_MESSAGE = "The browser refused to save it (storage is full or blocked). Nothing was changed.";

const withGroup = (state: LibraryState, group: string): string[] =>
  state.groups.some((g) => nameKey(g) === nameKey(group)) ? state.groups : [...state.groups, group];

/** The stored spelling of a group, or the name as given for a new one. */
const groupNamed = (state: LibraryState, group: string): string => state.groups.find((g) => nameKey(g) === nameKey(group)) ?? group;

/**
 * Save a new preset. A name already in use for that kind is refused
 * ("exists") unless `replace` is set, when the old one's settings are swapped
 * for these and it keeps its place and group.
 */
export const addPreset = <K extends PresetKind>(
  kind: K,
  name: string,
  data: unknown,
  options: { group?: string; replace?: boolean } = {}
): LibraryResult<{ preset: LibraryPreset<K> }> => {
  const info = kindInfo(kind);
  const cleanName = cleanPresetName(name);
  if (!cleanName) return fail("name", "Give the preset a name first.");
  const safe = normalizePresetData(kind, data);
  if (!safe) return fail("invalid", `These aren't ${info.noun} settings.`);
  const state = getLibrary();
  const group = cleanGroupName(options.group);
  const existing = findByName(state, kind, cleanName);
  if (existing && !options.replace) return fail("exists", `There is already a ${info.noun} preset called “${existing.name}”.`);
  let preset: LibraryPreset;
  let presets: LibraryPreset[];
  if (existing) {
    preset = { ...existing, name: cleanName, data: safe, created: Date.now(), ...(group ? { group: groupNamed(state, group) } : {}) };
    presets = state.presets.map((p) => (p.id === existing.id ? preset : p));
  } else {
    if (presetsOf(state, kind).length >= info.limit) return fail("limit", `The library holds at most ${info.limit} ${info.noun} presets. Delete some first.`);
    preset = { id: fullId(kind, newId()), kind, name: cleanName, ...(group ? { group: groupNamed(state, group) } : {}), created: Date.now(), data: safe };
    presets = [...state.presets, preset];
  }
  const next = { presets, groups: group ? withGroup(state, group) : state.groups };
  return commitLibrary(next) ? { ok: true, preset: preset as unknown as LibraryPreset<K> } : fail("storage", STORAGE_MESSAGE);
};

export const renamePreset = (id: string, name: string): LibraryResult => {
  const state = getLibrary();
  const preset = state.presets.find((p) => p.id === id);
  if (!preset) return fail("missing", "That preset is no longer in the library.");
  const cleanName = cleanPresetName(name);
  if (!cleanName) return fail("name", "A preset needs a name.");
  if (cleanName === preset.name) return { ok: true };
  const clash = findByName(state, preset.kind, cleanName, id);
  if (clash) return fail("exists", `There is already a ${kindInfo(preset.kind).noun} preset called “${clash.name}”.`);
  const next = { ...state, presets: state.presets.map((p) => (p.id === id ? { ...p, name: cleanName } : p)) };
  return commitLibrary(next) ? { ok: true } : fail("storage", STORAGE_MESSAGE);
};

export const deletePresets = (ids: string[]): LibraryResult<{ count: number }> => {
  const state = getLibrary();
  const gone = new Set(ids);
  const presets = state.presets.filter((p) => !gone.has(p.id));
  const count = state.presets.length - presets.length;
  if (count === 0) return { ok: true, count };
  return commitLibrary({ ...state, presets }) ? { ok: true, count } : fail("storage", STORAGE_MESSAGE);
};

/** File presets under a group (made if it doesn't exist), or under none. */
export const movePresets = (ids: string[], group: string | null): LibraryResult => {
  const state = getLibrary();
  const target = group === null ? "" : cleanGroupName(group);
  if (group !== null && !target) return fail("name", "Give the group a name first.");
  const known = target ? groupNamed(state, target) : "";
  if (target && known === target && !state.groups.includes(target) && state.groups.length >= GROUP_LIMIT)
    return fail("limit", `The library holds at most ${GROUP_LIMIT} groups.`);
  const moving = new Set(ids);
  const presets = state.presets.map((p) => {
    if (!moving.has(p.id)) return p;
    const { group: _old, ...rest } = p;
    void _old;
    return known ? { ...rest, group: known } : rest;
  });
  return commitLibrary({ presets, groups: known ? withGroup(state, known) : state.groups }) ? { ok: true } : fail("storage", STORAGE_MESSAGE);
};

export const createGroup = (name: string): LibraryResult<{ group: string }> => {
  const state = getLibrary();
  const group = cleanGroupName(name);
  if (!group) return fail("name", "Give the group a name first.");
  if (state.groups.some((g) => nameKey(g) === nameKey(group))) return fail("exists", `There is already a group called “${groupNamed(state, group)}”.`);
  if (state.groups.length >= GROUP_LIMIT) return fail("limit", `The library holds at most ${GROUP_LIMIT} groups.`);
  return commitLibrary({ ...state, groups: [...state.groups, group] }) ? { ok: true, group } : fail("storage", STORAGE_MESSAGE);
};

export const renameGroup = (from: string, to: string): LibraryResult<{ group: string }> => {
  const state = getLibrary();
  const group = cleanGroupName(to);
  if (!group) return fail("name", "A group needs a name.");
  if (!state.groups.includes(from)) return fail("missing", "That group is no longer in the library.");
  if (group === from) return { ok: true, group };
  if (state.groups.some((g) => g !== from && nameKey(g) === nameKey(group))) return fail("exists", `There is already a group called “${groupNamed(state, group)}”.`);
  const next = {
    groups: state.groups.map((g) => (g === from ? group : g)),
    presets: state.presets.map((p) => (p.group === from ? { ...p, group } : p)),
  };
  return commitLibrary(next) ? { ok: true, group } : fail("storage", STORAGE_MESSAGE);
};

/** Remove a group. Its presets are kept, ungrouped. */
export const deleteGroup = (name: string): LibraryResult => {
  const state = getLibrary();
  const next = {
    groups: state.groups.filter((g) => g !== name),
    presets: state.presets.map((p) => {
      if (p.group !== name) return p;
      const { group: _old, ...rest } = p;
      void _old;
      return rest;
    }),
  };
  return commitLibrary(next) ? { ok: true } : fail("storage", STORAGE_MESSAGE);
};
