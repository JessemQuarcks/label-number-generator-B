/**
 * Camera Raw ▸ Presets ▸ Create Preset…: the user's own presets, kept in
 * localStorage. Everything read back is checked against the shape of the
 * settings, so a hand-edited or stale entry can't break the workspace —
 * unknown keys are dropped, wrong types fall back to the defaults.
 */
import { CAMERA_RAW_PROFILES, defaultCameraRaw } from "./filters/cameraRaw";
import type { CameraRawPresetPatch } from "./filters/cameraRaw";

export const CAMERA_RAW_PRESETS_KEY = "label-number-generator:camera-raw-presets:v1";

export interface CameraRawUserPreset {
  id: string;
  name: string;
  patch: CameraRawPresetPatch;
  /** When it was saved (ms since 1970). */
  created: number;
  /** The preset library group it is filed under, if any. */
  group?: string;
}

/** Most presets kept, and the longest name. */
export const USER_PRESET_LIMIT = 200;
export const PRESET_NAME_MAX = 80;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** The parts of the settings a preset may hold. */
const PATCH_KEYS = ["profile", "treatment", "basic", "curve", "mixer", "grading", "detail", "optics", "effects", "calibration"] as const;

/** Enumerated strings, by their path in the settings. */
const ENUMS: Record<string, readonly string[]> = {
  "profile.id": CAMERA_RAW_PROFILES.map((p) => p.id),
  treatment: ["color", "bw"],
  "basic.whiteBalance": ["asShot", "auto", "custom"],
  "mixer.mode": ["hsl", "color"],
  "effects.vignette.style": ["highlightPriority", "colorPriority", "paintOverlay"],
};

const NUM_LIMIT = 100000;

/**
 * `v` made to fit the shape of `template`: numbers stay finite numbers,
 * booleans booleans, enumerated strings one of their options; objects keep
 * only the template's keys (missing ones take the template's value); fixed
 * tuples keep their length; lists of points keep 2–32 valid points.
 */
const conform = (v: unknown, template: unknown, path: string): unknown => {
  if (typeof template === "number") return typeof v === "number" && Number.isFinite(v) ? Math.max(-NUM_LIMIT, Math.min(NUM_LIMIT, v)) : template;
  if (typeof template === "boolean") return typeof v === "boolean" ? v : template;
  if (typeof template === "string") {
    const options = ENUMS[path];
    if (typeof v !== "string") return template;
    return options && !options.includes(v) ? template : v.slice(0, 200);
  }
  if (Array.isArray(template)) {
    if (!Array.isArray(v)) return template;
    if (template.length && typeof template[0] === "number") {
      // A tuple ([lo, hi], splits): same length, all numbers.
      return v.length === template.length && v.every((x) => typeof x === "number" && Number.isFinite(x)) ? v.slice() : template;
    }
    if (template.length && isRec(template[0])) {
      // Curve points: 0–255, in order, at least the two ends.
      const pts = v
        .filter(isRec)
        .map((p) => ({ x: Number(p.x), y: Number(p.y) }))
        .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
        .map((p) => ({ x: Math.max(0, Math.min(255, Math.round(p.x))), y: Math.max(0, Math.min(255, Math.round(p.y))) }))
        .sort((a, b) => a.x - b.x)
        .filter((p, i, all) => i === 0 || p.x !== all[i - 1].x)
        .slice(0, 32);
      return pts.length >= 2 ? pts : template;
    }
    return template;
  }
  if (isRec(template)) {
    const src = isRec(v) ? v : {};
    const out: Rec = {};
    for (const [key, t] of Object.entries(template)) out[key] = conform(src[key], t, path ? `${path}.${key}` : key);
    return out;
  }
  return template;
};

/** A preset patch read from storage, made safe. Keys it doesn't have stay out (a preset may change only some panels). */
export const normalizePresetPatch = (v: unknown): CameraRawPresetPatch => {
  if (!isRec(v)) return {};
  const d = defaultCameraRaw() as unknown as Rec;
  const out: Rec = {};
  for (const key of PATCH_KEYS) if (key in v) out[key] = conform(v[key], d[key], key);
  return out as CameraRawPresetPatch;
};

const cleanName = (v: unknown, fallback: string) => {
  const name = typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, PRESET_NAME_MAX) : "";
  return name || fallback;
};

/** A stored list, made safe: junk entries are skipped, ids made unique. */
export const normalizeUserPresets = (v: unknown): CameraRawUserPreset[] => {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: CameraRawUserPreset[] = [];
  for (const item of v) {
    if (!isRec(item) || !isRec(item.patch)) continue;
    let id = typeof item.id === "string" && item.id ? item.id.slice(0, 64) : `u${out.length}`;
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    out.push({
      id,
      name: cleanName(item.name, `Preset ${out.length + 1}`),
      patch: normalizePresetPatch(item.patch),
      created: typeof item.created === "number" && Number.isFinite(item.created) ? item.created : 0,
      ...(cleanName(item.group, "").slice(0, 40) ? { group: cleanName(item.group, "").slice(0, 40) } : {}),
    });
    if (out.length >= USER_PRESET_LIMIT) break;
  }
  return out;
};

const storage = (): Storage | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

export const loadUserPresets = (): CameraRawUserPreset[] => {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(CAMERA_RAW_PRESETS_KEY);
    return raw ? normalizeUserPresets(JSON.parse(raw)) : [];
  } catch {
    return [];
  }
};

/** Write the list; false if storage is full or unavailable. */
export const writeUserPresets = (list: CameraRawUserPreset[]): boolean => write(list);
const write = (list: CameraRawUserPreset[]): boolean => {
  const store = storage();
  if (!store) return false;
  try {
    store.setItem(CAMERA_RAW_PRESETS_KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
};

let counter = 0;
const newId = () => `u${Date.now().toString(36)}${(counter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** Save a new preset (named, or "Preset N"). Returns the new list, or null if it couldn't be stored. */
export const saveUserPreset = (name: string, patch: CameraRawPresetPatch): CameraRawUserPreset[] | null => {
  const list = loadUserPresets();
  if (list.length >= USER_PRESET_LIMIT) return null;
  const preset: CameraRawUserPreset = { id: newId(), name: cleanName(name, `Preset ${list.length + 1}`), patch: normalizePresetPatch(patch), created: Date.now() };
  const next = [...list, preset];
  return write(next) ? next : null;
};

export const renameUserPreset = (id: string, name: string): CameraRawUserPreset[] => {
  const list = loadUserPresets();
  const next = list.map((p) => (p.id === id ? { ...p, name: cleanName(name, p.name) } : p));
  return write(next) ? next : list;
};

export const deleteUserPreset = (id: string): CameraRawUserPreset[] => {
  const list = loadUserPresets();
  const next = list.filter((p) => p.id !== id);
  return write(next) ? next : list;
};

