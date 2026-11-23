/**
 * The Home screen: which projects it previews and in what order, the
 * settings a new project starts from, and the presets a user saves for them.
 *
 * Home preferences and saved presets each live under their own storage key,
 * apart from the workspace, so "Reset workspace" never throws away presets.
 */
import { useCallback, useEffect, useState } from "react";
import type { BorderStyle, LabelDesign, NumberElement, Unit } from "../types";
import { createBlankDesign } from "./defaults";
import { asBoolean, asCssValue, asEnum, asNumber, asString, isRecord } from "./sanitize";
import { MAX_SIZE_MM, MIN_SIZE_MM } from "./storage";
import { newId, round } from "./units";

export const HOME_KEY = "label-number-generator:home:v1";
export const PRESETS_KEY = "label-number-generator:presets:v1";

/* ---------------------------------------------------------------------
 * New-project settings and presets
 * ------------------------------------------------------------------ */

/** Everything chosen before a new project starts. Sizes in mm. */
export interface ProjectSettings {
  name: string;
  width: number;
  height: number;
  unit: Unit;
  background: string;
  borderStyle: BorderStyle;
  /** mm */
  borderWidth: number;
  borderColor: string;
  /** mm */
  cornerRadius: number;
  /** Start with a serial number layer in the bottom-right corner. */
  serialNumber: boolean;
}

export type PresetSettings = Omit<ProjectSettings, "name">;

export interface CommonPreset {
  key: string;
  label: string;
  group: "Labels" | "Paper & cards";
  settings: PresetSettings;
}

export interface SavedPreset {
  id: string;
  label: string;
  settings: PresetSettings;
}

const base: PresetSettings = {
  width: 120,
  height: 90,
  unit: "mm",
  background: "#ffffff",
  borderStyle: "solid",
  borderWidth: 0.5,
  borderColor: "#000000",
  cornerRadius: 0,
  serialNumber: true,
};

const size = (width: number, height: number, extra: Partial<PresetSettings> = {}): PresetSettings => ({
  ...base,
  width,
  height,
  ...extra,
});

/** Sizes people reach for most when printing labels. */
export const COMMON_PRESETS: CommonPreset[] = [
  { key: "product-120x90", label: "Product label", group: "Labels", settings: size(120, 90) },
  { key: "jar-100x50", label: "Jar label", group: "Labels", settings: size(100, 50, { cornerRadius: 3 }) },
  { key: "bottle-90x120", label: "Bottle label", group: "Labels", settings: size(90, 120) },
  { key: "shipping-4x6", label: "Shipping label 4 × 6 in", group: "Labels", settings: size(101.6, 152.4, { borderStyle: "none", borderWidth: 0 }) },
  { key: "address-89x36", label: "Address label", group: "Labels", settings: size(89, 36, { borderStyle: "none", borderWidth: 0, cornerRadius: 2 }) },
  { key: "avery-l7163", label: "Avery L7163 (14 per sheet)", group: "Labels", settings: size(99.1, 38.1, { borderStyle: "none", borderWidth: 0, cornerRadius: 2.5 }) },
  { key: "avery-l7160", label: "Avery L7160 (21 per sheet)", group: "Labels", settings: size(63.5, 38.1, { borderStyle: "none", borderWidth: 0, cornerRadius: 2.5 }) },
  { key: "square-50", label: "Square sticker", group: "Labels", settings: size(50, 50, { cornerRadius: 4 }) },
  { key: "round-50", label: "Round sticker", group: "Labels", settings: size(50, 50, { cornerRadius: 25 }) },
  { key: "card-85x55", label: "Business card", group: "Paper & cards", settings: size(85, 55, { borderStyle: "none", borderWidth: 0 }) },
  { key: "a6", label: "A6", group: "Paper & cards", settings: size(105, 148, { borderStyle: "none", borderWidth: 0 }) },
  { key: "a5", label: "A5", group: "Paper & cards", settings: size(148, 210, { borderStyle: "none", borderWidth: 0 }) },
  { key: "a4", label: "A4", group: "Paper & cards", settings: size(210, 297, { borderStyle: "none", borderWidth: 0 }) },
];

export const DEFAULT_PROJECT: ProjectSettings = { name: "Untitled label", ...COMMON_PRESETS[0].settings };

/** "120 × 90 mm", in the settings' own unit. */
export const sizeLabel = (s: Pick<PresetSettings, "width" | "height" | "unit">) => {
  const f = s.unit === "cm" ? 0.1 : 1;
  return `${round(s.width * f, 2)} × ${round(s.height * f, 2)} ${s.unit}`;
};

const clampSize = (v: number) => Math.min(Math.max(v, MIN_SIZE_MM), MAX_SIZE_MM);

/** A new design built from the chosen settings. */
export const designFromSettings = (s: ProjectSettings): LabelDesign => {
  const blank = createBlankDesign(s.name.trim() || "Untitled label");
  const width = clampSize(s.width);
  const height = clampSize(s.height);
  const serial = blank.elements[0] as NumberElement;
  // The serial number sits in the bottom-right corner and shrinks to fit small labels.
  const w = round(Math.min(18, width * 0.4), 2);
  const h = round(Math.min(6, height * 0.3), 2);
  const margin = round(Math.min(6, width * 0.05, height * 0.08), 2);
  const fontSize = round(Math.max(4, Math.min(9, h * 1.5)), 1);
  const bordered = s.borderStyle !== "none" && s.borderWidth > 0;
  return {
    ...blank,
    width,
    height,
    unit: s.unit,
    background: s.background,
    border: {
      style: bordered ? s.borderStyle : "none",
      width: bordered ? s.borderWidth : 0,
      color: s.borderColor,
      radius: Math.min(Math.max(s.cornerRadius, 0), Math.min(width, height) / 2),
    },
    elements: s.serialNumber
      ? [
          {
            ...serial,
            x: round(width - w - margin, 2),
            y: round(height - h - margin, 2),
            width: w,
            height: h,
            typography: { ...serial.typography, fontSize },
          },
        ]
      : [],
  };
};

const BORDER_STYLES: BorderStyle[] = ["none", "solid", "dashed", "dotted", "double", "groove", "ridge"];

export const normalizePresetSettings = (value: unknown): PresetSettings | null => {
  if (!isRecord(value)) return null;
  const width = asNumber(value.width, NaN);
  const height = asNumber(value.height, NaN);
  if (!(width > 0) || !(height > 0)) return null;
  return {
    width: clampSize(width),
    height: clampSize(height),
    unit: asEnum(value.unit, ["mm", "cm"] as const, "mm"),
    background: asCssValue(value.background, "#ffffff"),
    borderStyle: asEnum(value.borderStyle, BORDER_STYLES, "none"),
    borderWidth: Math.min(Math.max(asNumber(value.borderWidth, 0), 0), 50),
    borderColor: asCssValue(value.borderColor, "#000000"),
    cornerRadius: Math.min(Math.max(asNumber(value.cornerRadius, 0), 0), MAX_SIZE_MM / 2),
    serialNumber: asBoolean(value.serialNumber, true),
  };
};

export const MAX_SAVED_PRESETS = 50;

export const normalizeSavedPresets = (value: unknown): SavedPreset[] => {
  if (!Array.isArray(value)) return [];
  const out: SavedPreset[] = [];
  for (const item of value.slice(0, MAX_SAVED_PRESETS)) {
    if (!isRecord(item)) continue;
    const settings = normalizePresetSettings(item.settings);
    if (!settings) continue;
    out.push({
      id: asString(item.id, "", 100) || newId(),
      label: asString(item.label, "", 80) || sizeLabel(settings),
      settings,
    });
  }
  return out;
};

/* ---------------------------------------------------------------------
 * Home screen preferences
 * ------------------------------------------------------------------ */

export type HomeSort = "recent" | "name" | "custom";

export interface HomePrefs {
  /** Open on the Home screen rather than straight into the editor. */
  showOnStartup: boolean;
  /** How many project previews the Home screen shows. */
  maxPreviews: number;
  sort: HomeSort;
  /** Design ids in the user's own order (for sort "custom"). */
  order: string[];
  /** Design ids removed from the Home screen (the projects themselves are kept). */
  hidden: string[];
}

export const MAX_PREVIEWS_LIMIT = 60;

export const DEFAULT_HOME: HomePrefs = {
  showOnStartup: true,
  maxPreviews: 12,
  sort: "recent",
  order: [],
  hidden: [],
};

const idList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 100))].slice(0, 500)
    : [];

export const normalizeHomePrefs = (value: unknown): HomePrefs => {
  if (!isRecord(value)) return { ...DEFAULT_HOME, order: [], hidden: [] };
  return {
    showOnStartup: asBoolean(value.showOnStartup, DEFAULT_HOME.showOnStartup),
    maxPreviews: Math.min(Math.max(Math.round(asNumber(value.maxPreviews, DEFAULT_HOME.maxPreviews)), 1), MAX_PREVIEWS_LIMIT),
    sort: asEnum(value.sort, ["recent", "name", "custom"] as const, DEFAULT_HOME.sort),
    order: idList(value.order),
    hidden: idList(value.hidden),
  };
};

/** Most recently edited first; never-stamped designs keep their list order, newest added first. */
const byRecent = (designs: LabelDesign[]) =>
  designs
    .map((d, i) => ({ d, i }))
    .sort((a, b) => (b.d.updatedAt ?? 0) - (a.d.updatedAt ?? 0) || b.i - a.i)
    .map(({ d }) => d);

/** Every project not removed from Home, in Home order (before the preview limit). */
export const orderedProjects = (designs: LabelDesign[], prefs: HomePrefs): LabelDesign[] => {
  const visible = designs.filter((d) => !prefs.hidden.includes(d.id));
  if (prefs.sort === "name") {
    return [...visible].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
  }
  if (prefs.sort === "custom") {
    // Projects the user has not placed yet (new ones) lead, most recent first.
    const placed = prefs.order
      .map((id) => visible.find((d) => d.id === id))
      .filter((d): d is LabelDesign => !!d);
    return [...byRecent(visible.filter((d) => !prefs.order.includes(d.id))), ...placed];
  }
  return byRecent(visible);
};

/** The previews the Home screen shows. */
export const homeProjects = (designs: LabelDesign[], prefs: HomePrefs): LabelDesign[] =>
  orderedProjects(designs, prefs).slice(0, prefs.maxPreviews);

/** Move a project to position `to` (in Home order); this switches to the custom order. */
export const moveProject = (designs: LabelDesign[], prefs: HomePrefs, id: string, to: number): HomePrefs => {
  const ids = orderedProjects(designs, prefs).map((d) => d.id);
  const from = ids.indexOf(id);
  if (from < 0) return prefs;
  const target = Math.min(Math.max(to, 0), ids.length - 1);
  ids.splice(from, 1);
  ids.splice(target, 0, id);
  return { ...prefs, sort: "custom", order: ids };
};

export const hideProject = (prefs: HomePrefs, id: string): HomePrefs =>
  prefs.hidden.includes(id) ? prefs : { ...prefs, hidden: [...prefs.hidden, id] };

export const showProject = (prefs: HomePrefs, id: string): HomePrefs => ({
  ...prefs,
  hidden: prefs.hidden.filter((h) => h !== id),
});

/** "just now", "5 min ago", "3 h ago", "yesterday", or a date. */
export const editedAgo = (at: number | undefined, now = Date.now()): string => {
  if (!at) return "";
  const s = Math.max(0, (now - at) / 1000);
  if (s < 60) return "edited just now";
  if (s < 3600) return `edited ${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `edited ${Math.floor(s / 3600)} h ago`;
  if (s < 172800) return "edited yesterday";
  return `edited ${new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
};

/* ---------------------------------------------------------------------
 * Hooks
 * ------------------------------------------------------------------ */

const read = <T>(key: string, normalize: (v: unknown) => T): T => {
  try {
    const raw = localStorage.getItem(key);
    return normalize(raw ? JSON.parse(raw) : null);
  } catch {
    return normalize(null);
  }
};

const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the setting simply does not persist.
  }
};

export const useHomePrefs = () => {
  const [prefs, setPrefs] = useState<HomePrefs>(() => read(HOME_KEY, normalizeHomePrefs));
  useEffect(() => write(HOME_KEY, prefs), [prefs]);
  const update = useCallback(
    (next: Partial<HomePrefs> | ((p: HomePrefs) => HomePrefs)) =>
      setPrefs((p) => normalizeHomePrefs(typeof next === "function" ? next(p) : { ...p, ...next })),
    []
  );
  return { prefs, update };
};

export const useSavedPresets = () => {
  const [presets, setPresets] = useState<SavedPreset[]>(() => read(PRESETS_KEY, normalizeSavedPresets));
  useEffect(() => write(PRESETS_KEY, presets), [presets]);
  const save = useCallback((label: string, settings: PresetSettings): SavedPreset => {
    const preset: SavedPreset = { id: newId(), label: label.trim() || sizeLabel(settings), settings };
    setPresets((list) => [preset, ...list].slice(0, MAX_SAVED_PRESETS));
    return preset;
  }, []);
  const remove = useCallback((id: string) => setPresets((list) => list.filter((p) => p.id !== id)), []);
  return { presets, save, remove };
};
