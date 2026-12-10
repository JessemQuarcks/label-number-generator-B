/**
 * Preset sets: exporting presets to a file and bringing a file back in.
 *
 * Importing is done in three steps, so nothing changes until the user has
 * seen what will happen:
 *
 *  1. `parsePresetFile` reads a file as leniently as it safely can. Whatever
 *     can't be used is listed with the reason, not thrown; one bad entry
 *     never costs the rest of the file.
 *  2. `planImport` compares what was read with the library: new presets,
 *     ones the library already has unchanged, and conflicts — same kind and
 *     name, different settings.
 *  3. `applyImport` carries the plan out with the user's decision for each
 *     conflict: replace, keep both (the incoming one under another name), or
 *     skip. It is one write: everything lands, or nothing does.
 */
import type { LibraryPreset, LibraryState, PresetKind } from "./library";
import {
  cleanGroupName,
  cleanPresetName,
  commitLibrary,
  getLibrary,
  GROUP_LIMIT,
  isPresetKind,
  kindInfo,
  nameKey,
  normalizePresetData,
  PRESET_KINDS,
  sameData,
  uniqueName,
} from "./library";

export const PRESET_SET_FORMAT = "label-number-generator/preset-set";
export const PRESET_SET_VERSION = 1;
/** Bigger than any real set; a file past this is something else. */
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;
export const IMPORT_MAX_PRESETS = 5000;

/* ---------------------------------------------------------------------
 * Export
 * ------------------------------------------------------------------ */

/** A set of presets as the text of a file. Built-in presets are left out. */
export const serializePresetSet = (name: string, presets: LibraryPreset[]): string =>
  JSON.stringify(
    {
      format: PRESET_SET_FORMAT,
      version: PRESET_SET_VERSION,
      name: cleanPresetName(name) || "Presets",
      exported: new Date().toISOString(),
      presets: presets
        .filter((p) => !p.builtIn)
        .map((p) => ({ kind: p.kind, name: p.name, ...(p.group ? { group: p.group } : {}), data: p.data })),
    },
    null,
    2
  );

/** A safe file name for a set: "Vintage pack.presets.json". */
export const presetSetFileName = (name: string): string => {
  const safe = (cleanPresetName(name) || "Presets")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/^\.+/, "")
    .trim();
  return `${safe || "Presets"}.presets.json`;
};

/* ---------------------------------------------------------------------
 * Reading a file
 * ------------------------------------------------------------------ */

export interface IncomingPreset {
  /** Unique within one import. */
  key: string;
  kind: PresetKind;
  name: string;
  group?: string;
  data: LibraryPreset["data"];
  /** The file it came from. */
  file: string;
}

export interface ImportProblem {
  file: string;
  /** The entry that couldn't be used; unset when the whole file couldn't. */
  item?: string;
  reason: string;
}

export interface ParsedImport {
  presets: IncomingPreset[];
  problems: ImportProblem[];
  /** Things that were put right on the way in, worth telling the user. */
  notes: string[];
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Other spellings of a kind that turn up in hand-made files. */
const KIND_ALIASES: Record<string, PresetKind> = {
  brush: "brush",
  brushes: "brush",
  gradient: "gradient",
  gradients: "gradient",
  layerstyle: "layerStyle",
  layerstyles: "layerStyle",
  style: "layerStyle",
  styles: "layerStyle",
  stroke: "stroke",
  strokes: "stroke",
  cameraraw: "cameraRaw",
  camerarawpreset: "cameraRaw",
  acr: "cameraRaw",
};

const kindFrom = (v: unknown): PresetKind | null => {
  if (isPresetKind(v)) return v;
  if (typeof v !== "string") return null;
  return KIND_ALIASES[v.toLowerCase().replace(/[^a-z]/g, "")] ?? null;
};

/** Where an entry keeps its settings: `data`, or the name the editor's older lists used. */
const dataOf = (entry: Rec, kind: PresetKind | null): unknown => {
  for (const field of ["data", "settings", "patch", "stroke", "gradient", "layerStyle", "style"]) {
    if (isRec(entry[field])) return entry[field];
  }
  // A bare gradient: { name, stops }.
  if ((kind === "gradient" || kind === null) && Array.isArray(entry.stops)) return { stops: entry.stops };
  return undefined;
};

/** The kind an entry without one most likely is, from the shape of its settings. */
const guessKind = (entry: Rec): PresetKind | null => {
  if (isRec(entry.patch)) return "cameraRaw";
  if (isRec(entry.stroke)) return "stroke";
  if (isRec(entry.gradient) || Array.isArray(entry.stops)) return "gradient";
  if (isRec(entry.layerStyle) || isRec(entry.style)) return "layerStyle";
  const data = entry.data ?? entry.settings;
  if (isRec(data)) {
    if (Array.isArray(data.stops)) return "gradient";
    if ("tip" in data || "hardness" in data || "spacing" in data) return "brush";
  }
  return null;
};

const fileProblem = (file: string, reason: string): ParsedImport => ({ presets: [], problems: [{ file, reason }], notes: [] });

/**
 * Read the text of a file as a preset set. Never throws: a file that can't
 * be used at all comes back as one problem, and entries that can't be used
 * are listed while the rest are kept.
 */
export const parsePresetFile = (text: string, file: string): ParsedImport => {
  // A byte-order mark or stray whitespace is not a reason to refuse a file.
  const body = text.replace(/^\uFEFF/, "").trim();
  if (!body) return fileProblem(file, "The file is empty.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return fileProblem(file, "This isn’t a preset file: it can’t be read as JSON (it may be damaged or cut short).");
  }
  let list: unknown;
  let version: unknown;
  if (Array.isArray(parsed)) list = parsed;
  else if (isRec(parsed)) {
    list = parsed.presets ?? parsed.items;
    version = parsed.version;
    if (!Array.isArray(list)) {
      if (Array.isArray(parsed.designs)) {
        return fileProblem(file, "This is a project or design file, not a preset set. Open it with File ▸ Open project… or File ▸ Import….");
      }
      if (isRec(parsed.overrides)) return fileProblem(file, "This is a keyboard shortcuts file, not a preset set.");
      return fileProblem(file, "This isn’t a preset set: it has no list of presets.");
    }
  } else return fileProblem(file, "This isn’t a preset set: it has no list of presets.");

  const out: ParsedImport = { presets: [], problems: [], notes: [] };
  const entries = list as unknown[];
  if (entries.length === 0) return fileProblem(file, "The set has no presets in it.");
  if (typeof version === "number" && version > PRESET_SET_VERSION) {
    out.notes.push(`“${file}” was made by a newer version of the editor; settings this version doesn’t know were left out.`);
  }
  if (entries.length > IMPORT_MAX_PRESETS) {
    out.notes.push(`“${file}” has ${entries.length} entries; only the first ${IMPORT_MAX_PRESETS} were read.`);
  }
  let unnamed = 0;
  entries.slice(0, IMPORT_MAX_PRESETS).forEach((entry, i) => {
    const label = isRec(entry) && cleanPresetName(entry.name) ? `“${cleanPresetName(entry.name)}”` : `Entry ${i + 1}`;
    if (!isRec(entry)) {
      out.problems.push({ file, item: label, reason: "It isn’t a preset." });
      return;
    }
    const kind = entry.kind === undefined || entry.kind === null ? guessKind(entry) : kindFrom(entry.kind);
    if (!kind) {
      out.problems.push({
        file,
        item: label,
        reason:
          entry.kind === undefined || entry.kind === null
            ? "It doesn’t say what kind of preset it is."
            : `“${String(entry.kind).slice(0, 40)}” is not a kind of preset this editor has (${PRESET_KINDS.map((k) => k.title.toLowerCase()).join(", ")}).`,
      });
      return;
    }
    const data = normalizePresetData(kind, dataOf(entry, kind));
    if (!data) {
      out.problems.push({ file, item: label, reason: `Its ${kindInfo(kind).noun} settings are missing or unreadable.` });
      return;
    }
    let name = cleanPresetName(entry.name);
    if (!name) {
      unnamed += 1;
      name = `Untitled ${kindInfo(kind).noun}`;
    }
    const group = cleanGroupName(entry.group);
    out.presets.push({ key: `${file}#${i}`, kind, name, ...(group ? { group } : {}), data, file });
  });
  if (unnamed) out.notes.push(`${unnamed} ${unnamed === 1 ? "preset" : "presets"} in “${file}” had no name and ${unnamed === 1 ? "was" : "were"} given one.`);
  if (out.presets.length === 0 && out.problems.length === 0) return fileProblem(file, "The set has no presets in it.");
  return out;
};

/** A file's text; through FileReader where the browser has no `File.text()`. */
const readText = (file: File): Promise<string> =>
  typeof file.text === "function"
    ? file.text()
    : new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
        reader.readAsText(file);
      });

/** Read files chosen by the user. A file that can't be read is a problem, not an exception. */
export const readPresetFiles = async (files: File[]): Promise<ParsedImport> => {
  const out: ParsedImport = { presets: [], problems: [], notes: [] };
  const seen = new Map<string, number>();
  for (const file of files) {
    // Two files of the same name are told apart in the report.
    const n = (seen.get(file.name) ?? 0) + 1;
    seen.set(file.name, n);
    const label = n > 1 ? `${file.name} (${n})` : file.name;
    let part: ParsedImport;
    if (file.size > IMPORT_MAX_BYTES) part = fileProblem(label, `The file is too big to be a preset set (over ${Math.round(IMPORT_MAX_BYTES / 1024 / 1024)} MB).`);
    else {
      try {
        part = parsePresetFile(await readText(file), label);
      } catch {
        part = fileProblem(label, "The file couldn’t be read.");
      }
    }
    out.presets.push(...part.presets);
    out.problems.push(...part.problems);
    out.notes.push(...part.notes);
  }
  return out;
};

/* ---------------------------------------------------------------------
 * Planning
 * ------------------------------------------------------------------ */

export interface ImportConflict {
  /** The incoming preset's key. */
  key: string;
  incoming: IncomingPreset;
  /** The preset in the library with the same kind and name. */
  existing: LibraryPreset;
  /** A free name for the incoming preset, should the user keep both. */
  suggestedName: string;
}

export interface ImportPlan {
  /** Presets with a name the library doesn't have. */
  fresh: IncomingPreset[];
  /** Presets the library already has, name and settings alike: nothing to do. */
  identical: IncomingPreset[];
  /** Same kind and name as a preset in the library, different settings. */
  conflicts: ImportConflict[];
  notes: string[];
}

const namesOf = (state: LibraryState, kind: PresetKind): Set<string> =>
  new Set(state.presets.filter((p) => p.kind === kind).map((p) => nameKey(p.name)));

/** Sort what was read against the library. Changes nothing. */
export const planImport = (state: LibraryState, incoming: IncomingPreset[]): ImportPlan => {
  const plan: ImportPlan = { fresh: [], identical: [], conflicts: [], notes: [] };
  // Names spoken for, per kind: the library's, then each incoming preset's as it is placed.
  const taken = new Map<PresetKind, Set<string>>(PRESET_KINDS.map((k) => [k.kind, namesOf(state, k.kind)]));
  const placed = new Map<string, IncomingPreset>();
  let repeats = 0;

  for (const original of incoming) {
    let item = original;
    const slot = `${item.kind}|${nameKey(item.name)}`;
    const earlier = placed.get(slot);
    if (earlier) {
      // The same name twice in what is being imported.
      if (sameData(earlier.data, item.data)) {
        repeats += 1;
        continue;
      }
      const name = uniqueName(item.name, taken.get(item.kind) as Set<string>);
      plan.notes.push(`“${item.name}” (${kindInfo(item.kind).noun}) is in the import more than once with different settings; the later one comes in as “${name}”.`);
      item = { ...item, name };
    }
    placed.set(`${item.kind}|${nameKey(item.name)}`, item);
    const existing = state.presets.find((p) => p.kind === item.kind && nameKey(p.name) === nameKey(item.name));
    if (!existing) {
      (taken.get(item.kind) as Set<string>).add(nameKey(item.name));
      plan.fresh.push(item);
    } else if (sameData(existing.data, item.data)) plan.identical.push(item);
    else plan.conflicts.push({ key: item.key, incoming: item, existing, suggestedName: "" });
  }
  // Suggested names come last, so they avoid every name in the import as well as the library.
  for (const conflict of plan.conflicts) {
    const names = taken.get(conflict.incoming.kind) as Set<string>;
    conflict.suggestedName = uniqueName(conflict.incoming.name, names);
    names.add(nameKey(conflict.suggestedName));
  }
  if (repeats) plan.notes.push(`${repeats} ${repeats === 1 ? "preset was" : "presets were"} in the import twice; the copies were left out.`);
  return plan;
};

/* ---------------------------------------------------------------------
 * Deciding and applying
 * ------------------------------------------------------------------ */

export type ConflictAction = "replace" | "keepBoth" | "skip";

export interface ConflictDecision {
  action: ConflictAction;
  /** The incoming preset's new name, for "keepBoth"; unset means the suggested one. */
  name?: string;
}

export type ConflictDecisions = Record<string, ConflictDecision | undefined>;

/** The name an incoming preset would be kept under. */
export const keepBothName = (conflict: ImportConflict, decision: ConflictDecision | undefined): string =>
  decision?.name !== undefined ? cleanPresetName(decision.name) : conflict.suggestedName;

/**
 * What still stops the import: conflicts without a decision, and "keep both"
 * names that are empty or would clash in turn. Keyed by conflict; empty
 * means the import can go ahead.
 */
export const decisionErrors = (state: LibraryState, plan: ImportPlan, decisions: ConflictDecisions): Record<string, string> => {
  const errors: Record<string, string> = {};
  const used = new Map<PresetKind, Map<string, number>>();
  const count = (kind: PresetKind, name: string) => {
    const names = used.get(kind) ?? new Map<string, number>();
    used.set(kind, names);
    names.set(nameKey(name), (names.get(nameKey(name)) ?? 0) + 1);
  };
  for (const p of state.presets) count(p.kind, p.name);
  for (const p of plan.fresh) count(p.kind, p.name);
  const kept = plan.conflicts.filter((c) => decisions[c.key]?.action === "keepBoth");
  for (const c of kept) count(c.incoming.kind, keepBothName(c, decisions[c.key]));
  for (const c of plan.conflicts) {
    const decision = decisions[c.key];
    if (!decision) {
      errors[c.key] = "Choose what to do with this one.";
      continue;
    }
    if (decision.action !== "keepBoth") continue;
    const name = keepBothName(c, decision);
    if (!name) errors[c.key] = "Give the incoming preset a name.";
    else if ((used.get(c.incoming.kind)?.get(nameKey(name)) ?? 0) > 1) {
      errors[c.key] = `“${name}” is already taken by another ${kindInfo(c.incoming.kind).noun} preset. Pick a different name.`;
    }
  }
  return errors;
};

export interface ImportResult {
  ok: boolean;
  added: number;
  replaced: number;
  skipped: number;
  /** Already in the library, unchanged. */
  identical: number;
  /** Left out because the library is full for their kind. */
  overLimit: IncomingPreset[];
  /** Set when nothing could be saved. */
  error?: string;
}

let idCounter = 0;
const newId = () => `p${Date.now().toString(36)}i${(idCounter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/**
 * Carry out an import. Conflicts without a decision are skipped — the
 * library is never changed by default. One write: all of it, or none.
 */
export const applyImport = (plan: ImportPlan, decisions: ConflictDecisions): ImportResult => {
  const state = getLibrary();
  const result: ImportResult = { ok: true, added: 0, replaced: 0, skipped: 0, identical: plan.identical.length, overLimit: [] };
  let presets = [...state.presets];
  const groups = [...state.groups];
  const counts = new Map<PresetKind, number>(PRESET_KINDS.map((k) => [k.kind, presets.filter((p) => p.kind === k.kind).length]));

  /** The library's spelling of a group, adding it if it is new and there is room. */
  const groupFor = (name: string | undefined): string | undefined => {
    if (!name) return undefined;
    const known = groups.find((g) => nameKey(g) === nameKey(name));
    if (known) return known;
    if (groups.length >= GROUP_LIMIT) return undefined;
    groups.push(name);
    return name;
  };
  const add = (item: IncomingPreset, name: string) => {
    const n = counts.get(item.kind) ?? 0;
    if (n >= kindInfo(item.kind).limit) {
      result.overLimit.push(item);
      return;
    }
    counts.set(item.kind, n + 1);
    const group = groupFor(item.group);
    presets.push({ id: `${item.kind}:${newId()}`, kind: item.kind, name, ...(group ? { group } : {}), created: Date.now(), data: item.data });
    result.added += 1;
  };

  for (const item of plan.fresh) add(item, item.name);
  for (const conflict of plan.conflicts) {
    const decision = decisions[conflict.key];
    if (!decision || decision.action === "skip") {
      result.skipped += 1;
      continue;
    }
    if (decision.action === "keepBoth") {
      add(conflict.incoming, keepBothName(conflict, decision) || conflict.suggestedName);
      continue;
    }
    // Replace: the preset keeps its place; it moves group only if the file names one.
    const at = presets.findIndex((p) => p.id === conflict.existing.id);
    if (at < 0) {
      // Deleted since the plan was made (in another tab): there is nothing to replace, so it is simply added.
      add(conflict.incoming, conflict.incoming.name);
      continue;
    }
    const group = groupFor(conflict.incoming.group) ?? presets[at].group;
    const { group: _old, ...rest } = presets[at];
    void _old;
    presets = presets.map((p, i) => (i === at ? { ...rest, ...(group ? { group } : {}), data: conflict.incoming.data, created: Date.now() } : p));
    result.replaced += 1;
  }

  if (result.added === 0 && result.replaced === 0) return result;
  if (!commitLibrary({ presets, groups })) {
    return { ...result, ok: false, added: 0, replaced: 0, error: "The browser refused to save the import (storage is full or blocked). Nothing was changed." };
  }
  return result;
};
