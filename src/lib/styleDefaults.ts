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

const MAX_PRESETS = 50;

/** The saved stroke presets, validated; anything unreadable is skipped. */
export const loadStrokePresets = (): StrokePreset[] => {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(STROKE_PRESETS_KEY) ?? "null");
    if (!Array.isArray(v)) return [];
    return v.slice(0, MAX_PRESETS).flatMap((p): StrokePreset[] => {
      if (typeof p !== "object" || p === null) return [];
      const { name, stroke } = p as Record<string, unknown>;
      const st = normalizeOne("stroke", stroke);
      return typeof name === "string" && name.trim() && st ? [{ name: name.trim().slice(0, 60), stroke: { ...st, enabled: true } }] : [];
    });
  } catch {
    return [];
  }
};

const writePresets = (presets: StrokePreset[]): boolean => {
  try {
    localStorage.setItem(STROKE_PRESETS_KEY, JSON.stringify(presets.slice(0, MAX_PRESETS)));
    return true;
  } catch {
    return false;
  }
};

/** Save `stroke` as a preset called `name`, replacing one of the same name. Null when it cannot be stored. */
export const saveStrokePreset = (name: string, stroke: StrokeStyle): StrokePreset[] | null => {
  const clean = name.trim().slice(0, 60);
  if (!clean) return null;
  const others = loadStrokePresets().filter((p) => p.name.toLowerCase() !== clean.toLowerCase());
  const next = [...others, { name: clean, stroke: { ...stroke, enabled: true } }];
  return writePresets(next) ? next : null;
};

/** Forget the preset called `name`. */
export const deleteStrokePreset = (name: string): StrokePreset[] => {
  const next = loadStrokePresets().filter((p) => p.name !== name);
  writePresets(next);
  return next;
};
