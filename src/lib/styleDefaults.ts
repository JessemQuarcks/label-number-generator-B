/**
 * The user's own defaults for layer styles — Photoshop's "Make Default" and
 * "Reset to Default". Kept in this browser, apart from any design, and
 * validated on the way back in like everything else that reaches a filter.
 */
import type { StrokeStyle } from "../types";
import type { StyleKey, StyleOf } from "./layerStyle";
import { defaultStyle } from "./layerStyle";
import { normalizeOne } from "./styleStorage";

export const STYLE_DEFAULTS_KEY = "label-number-generator:style-defaults";
export const STROKE_PRESETS_KEY = "label-number-generator:stroke-presets";

const read = (): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STYLE_DEFAULTS_KEY) ?? "null");
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The settings a style starts from: the user's saved default, else the built-in one. */
export const preferredStyle = <K extends StyleKey>(key: K): StyleOf<K> => {
  const saved = read()[key];
  const own = saved === undefined ? undefined : normalizeOne(key, saved);
  return { ...(own ?? defaultStyle(key)), enabled: true };
};

/** Make `style` the default for `key`. False when the browser refuses to store it. */
export const saveStyleDefault = <K extends StyleKey>(key: K, style: StyleOf<K>): boolean => {
  try {
    localStorage.setItem(STYLE_DEFAULTS_KEY, JSON.stringify({ ...read(), [key]: { ...style, enabled: true } }));
    return true;
  } catch {
    return false;
  }
};

/* -------------------------------------------------------------------------
 * Stroke presets — named stroke settings kept in this browser
 * ---------------------------------------------------------------------- */

export interface StrokePreset {
  name: string;
  stroke: StrokeStyle;
}

/** A stroke preset as it is stored: with what the preset library keeps about it. */
export interface StrokePresetEntry extends StrokePreset {
  id: string;
  /** The library group it is filed under, if any. */
  group?: string;
  /** When it was saved (ms since 1970); 0 for presets from before that was kept. */
  created: number;
}

export const MAX_STROKE_PRESETS = 200;
const NAME_MAX = 80;

const cleanText = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** The saved stroke presets with their ids and groups, validated; anything unreadable is skipped. */
export const loadStrokeEntries = (): StrokePresetEntry[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STROKE_PRESETS_KEY) ?? "null");
    if (!Array.isArray(v)) return [];
    const seen = new Set<string>();
    const out: StrokePresetEntry[] = [];
    for (const p of v) {
      if (typeof p !== "object" || p === null) continue;
      const { name, stroke, id, group, created } = p as Record<string, unknown>;
      const st = normalizeOne("stroke", stroke);
      const clean = cleanText(name, NAME_MAX);
      if (!clean || !st) continue;
      // Presets saved before ids were kept get one from their place in the list.
      let key = typeof id === "string" && id ? id.slice(0, 64) : `s${out.length}`;
      while (seen.has(key)) key = `${key}_`;
      seen.add(key);
      const g = cleanText(group, 40);
      out.push({
        id: key,
        name: clean,
        stroke: { ...st, enabled: true },
        ...(g ? { group: g } : {}),
        created: typeof created === "number" && Number.isFinite(created) ? created : 0,
      });
      if (out.length >= MAX_STROKE_PRESETS) break;
    }
    return out;
  } catch {
    return [];
  }
};

/** The saved stroke presets, validated; anything unreadable is skipped. */
export const loadStrokePresets = (): StrokePreset[] => loadStrokeEntries().map(({ name, stroke }) => ({ name, stroke }));

/** Write the whole list; false when the browser refuses. */
export const writeStrokeEntries = (presets: StrokePresetEntry[]): boolean => {
  try {
    localStorage.setItem(STROKE_PRESETS_KEY, JSON.stringify(presets.slice(0, MAX_STROKE_PRESETS)));
    return true;
  } catch {
    return false;
  }
};

let counter = 0;
const newId = () => `s${Date.now().toString(36)}${(counter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** Save `stroke` as a preset called `name`, replacing one of the same name. Null when it cannot be stored. */
export const saveStrokePreset = (name: string, stroke: StrokeStyle): StrokePreset[] | null => {
  const clean = cleanText(name, NAME_MAX);
  if (!clean) return null;
  const all = loadStrokeEntries();
  const old = all.find((p) => p.name.toLowerCase() === clean.toLowerCase());
  const others = all.filter((p) => p.name.toLowerCase() !== clean.toLowerCase());
  // A replaced preset keeps its place in the library (its id and group).
  const entry: StrokePresetEntry = {
    id: old?.id ?? newId(),
    name: clean,
    stroke: { ...stroke, enabled: true },
    ...(old?.group ? { group: old.group } : {}),
    created: Date.now(),
  };
  const next = [...others, entry];
  return writeStrokeEntries(next) ? next.map(({ name: n, stroke: st }) => ({ name: n, stroke: st })) : null;
};

/** Forget the preset called `name`. */
export const deleteStrokePreset = (name: string): StrokePreset[] => {
  const next = loadStrokeEntries().filter((p) => p.name !== name);
  writeStrokeEntries(next);
  return next.map(({ name: n, stroke }) => ({ name: n, stroke }));
};
