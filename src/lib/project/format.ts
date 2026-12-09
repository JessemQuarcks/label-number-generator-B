/**
 * The project file: everything the editor needs to carry on where it was —
 * every design (layers, pictures, fonts, smart objects, guides, paths), the
 * print run with its spreadsheet rows, which design is showing, and each
 * design's pixel selection.
 *
 * It is JSON with an envelope around it:
 *
 *   { format, formatVersion, savedAt, revision, name, checksum, body }
 *
 * `checksum` is a fingerprint of `body`, so a file cut short by a crash or a
 * full disk is recognised instead of half-opened. `formatVersion` only goes
 * up when an older editor could not read the file; a newer file is refused
 * with a message rather than opened wrong.
 *
 * Autosave keeps the same document with its big strings (pictures, masks,
 * fonts) moved out into shared blobs — see `deflate` / `inflate`.
 *
 * Not in the file: the undo history (as in Photoshop, it belongs to the
 * session) and the workspace layout (it belongs to the person, not the
 * project).
 */
import type { AppState, LabelDesign } from "../../types";
import type { Selection } from "../selection/mask";
import { packSelection, unpackSelection } from "../selection/pack";
import { fingerprint, heavyStrings, mapStrings } from "../scratch/pager";
import { asNumber, asString, isRecord } from "../sanitize";
import { normalizeState, PROJECT_FORMAT } from "../storage";

export { PROJECT_FORMAT };
export const PROJECT_VERSION = 1;
export const PROJECT_EXTENSION = "labelproj";
export const PROJECT_MIME = "application/json";

/** A pixel selection as the file holds it: run-length pairs of (value, length). */
export interface SavedSelection {
  width: number;
  height: number;
  pxPerMm: number;
  runs: number[];
}

export interface ProjectBody {
  project: AppState;
  selections: Record<string, SavedSelection>;
}

export interface ProjectMeta {
  /** When it was written, ms since 1970. */
  savedAt: number;
  /** When the state it holds was last changed: tells two copies of one project apart. */
  revision: number;
  name: string;
}

export interface ProjectFile extends ProjectMeta {
  format: typeof PROJECT_FORMAT;
  formatVersion: number;
  checksum: string;
  /** Set when the big strings of `body` live in blobs beside it (autosave). */
  external?: true;
  body: ProjectBody;
}

/** What the editor holds, as the project file sees it. */
export interface ProjectDoc {
  state: AppState;
  selections: Record<string, Selection | null>;
}

export interface OpenedProject extends ProjectDoc {
  meta: ProjectMeta;
  /** False when the checksum did not match: the file was changed outside the editor, or is damaged. */
  intact: boolean;
}

/** A file that cannot be opened, with a message for the person who chose it. */
export class ProjectError extends Error {
  constructor(
    message: string,
    readonly reason: "not-a-project" | "newer" | "empty" | "damaged"
  ) {
    super(message);
    this.name = "ProjectError";
  }
}

const checksumOf = (body: unknown): string => fingerprint(JSON.stringify(body));

/** What a project is called when nothing better is known: its design, or how many it has. */
export const projectName = (state: AppState): string => {
  const designs = state.designs.filter((d) => !d.smartContentOf);
  if (designs.length === 1) return designs[0].name;
  const active = designs.find((d) => d.id === state.activeId) ?? designs[0];
  return active ? `${active.name} + ${designs.length - 1} more` : "Label project";
};

/** The parts of the editor's state a project keeps: no contents tabs (their edits already live on the parent). */
const projectState = (state: AppState): AppState => {
  const designs = state.designs.filter((d) => !d.smartContentOf);
  const active = state.designs.find((d) => d.id === state.activeId);
  const activeId = active?.smartContentOf?.designId ?? state.activeId;
  return {
    version: 1,
    designs,
    activeId: designs.some((d) => d.id === activeId) ? activeId : designs[0]?.id ?? null,
    print: state.print,
  };
};

const saveSelections = (doc: ProjectDoc, designs: LabelDesign[]): Record<string, SavedSelection> => {
  const out: Record<string, SavedSelection> = {};
  for (const design of designs) {
    const sel = doc.selections[design.id];
    if (!sel) continue;
    const packed = packSelection(sel);
    out[design.id] = { width: packed.width, height: packed.height, pxPerMm: packed.pxPerMm, runs: Array.from(packed.runs) };
  }
  return out;
};

/**
 * The project as a file object, not yet checksummed. Autosave uses this: it
 * moves the pictures out first (`deflate`), and fingerprints what is left —
 * never the megabytes of pictures, which would cost every save.
 */
export const draftProject = (doc: ProjectDoc, meta: Partial<ProjectMeta> = {}): ProjectFile => {
  const project = projectState(doc.state);
  const body: ProjectBody = { project, selections: saveSelections(doc, project.designs) };
  const savedAt = meta.savedAt ?? Date.now();
  return {
    format: PROJECT_FORMAT,
    formatVersion: PROJECT_VERSION,
    savedAt,
    revision: meta.revision ?? savedAt,
    name: meta.name ?? projectName(project),
    checksum: "",
    body,
  };
};

/** The project as a file object. `revision` and `name` default to now and the designs' names. */
export const buildProject = (doc: ProjectDoc, meta: Partial<ProjectMeta> = {}): ProjectFile => {
  const file = draftProject(doc, meta);
  return { ...file, checksum: checksumOf(file.body) };
};

/** The text of a project file, self-contained. */
export const serializeProject = (doc: ProjectDoc, meta: Partial<ProjectMeta> = {}): string =>
  JSON.stringify(buildProject(doc, meta));

const MAX_SELECTION_PX = 64_000_000;

const openSelection = (value: unknown): Selection | null => {
  if (!isRecord(value) || !Array.isArray(value.runs)) return null;
  const width = Math.round(asNumber(value.width, 0));
  const height = Math.round(asNumber(value.height, 0));
  const pxPerMm = asNumber(value.pxPerMm, 0);
  if (width < 1 || height < 1 || width * height > MAX_SELECTION_PX || !(pxPerMm > 0)) return null;
  const runs = value.runs;
  if (runs.length % 2 !== 0) return null;
  // The runs must cover the grid exactly, or the selection is not what was saved.
  let total = 0;
  for (let i = 0; i < runs.length; i += 2) {
    const v = runs[i];
    const n = runs[i + 1];
    if (!Number.isInteger(v) || v < 0 || v > 255 || !Number.isInteger(n) || n < 1) return null;
    total += n;
  }
  if (total !== width * height) return null;
  return unpackSelection({ packed: true, width, height, pxPerMm, runs: Uint32Array.from(runs as number[]) });
};

/** Whether this parsed JSON is a project file (of any version). */
export const isProjectFile = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && value.format === PROJECT_FORMAT;

/**
 * Read a project file object. Everything in it goes through the same checks
 * as any imported design, so a hand-edited or hostile file cannot put
 * anything in the editor that the editor could not have made.
 */
export const openProject = (file: unknown): OpenedProject => {
  if (!isProjectFile(file)) throw new ProjectError("That is not a label project file.", "not-a-project");
  const version = asNumber(file.formatVersion, 0);
  if (version > PROJECT_VERSION) {
    throw new ProjectError("That project was saved by a newer version of the editor. Update the editor to open it.", "newer");
  }
  if (file.external) throw new ProjectError("That file is part of an autosave and cannot be opened on its own.", "not-a-project");
  const body = isRecord(file.body) ? file.body : null;
  const state = body ? normalizeState(body.project) : null;
  if (!body || !state) throw new ProjectError("That project file has no designs in it that can be opened.", "empty");
  const selections: Record<string, Selection | null> = {};
  if (isRecord(body.selections)) {
    for (const design of state.designs) {
      const sel = openSelection(body.selections[design.id]);
      if (sel) selections[design.id] = sel;
    }
  }
  const savedAt = asNumber(file.savedAt, 0);
  return {
    state,
    selections,
    meta: { savedAt, revision: asNumber(file.revision, savedAt), name: asString(file.name, "", 200) || projectName(state) },
    intact: typeof file.checksum === "string" && file.checksum === checksumOf(body),
  };
};

/** Read the text of a project file. */
export const parseProject = (text: string): OpenedProject => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ProjectError("That file is damaged: it ends early or is not a project file.", "damaged");
  }
  return openProject(parsed);
};

/** A file name for a project: its name, made safe, with the project extension. */
export const projectFileName = (name: string): string =>
  `${name.replace(/[^\w\- +]+/g, "").trim().slice(0, 80) || "label-project"}.${PROJECT_EXTENSION}`;

/* -------------------------------------------------------------------------
 * Big strings kept beside the document (autosave)
 * ---------------------------------------------------------------------- */

/** Marks a string kept in a blob. Starts with NUL, so it can never come from user input. */
export const BLOB_PREFIX = "\u0000blob:";
/** Strings shorter than this stay in the document. */
export const MIN_BLOB_CHARS = 8 * 1024;

const isBlobToken = (s: string) => s.startsWith(BLOB_PREFIX);

/** The blob ids a deflated document refers to. */
export const blobRefs = (file: ProjectFile): string[] => {
  const refs = new Set<string>();
  // min 0: tokens are short.
  for (const s of heavyStrings(file.body, BLOB_PREFIX.length + 1)) if (isBlobToken(s)) refs.add(s.slice(BLOB_PREFIX.length));
  return [...refs];
};

/**
 * Move the document's big strings out: each becomes a token naming a blob,
 * and `blobs` maps the ids to their text. `idOf` names a string — a
 * fingerprint, so equal pictures share one blob across versions.
 */
export const deflate = (file: ProjectFile, idOf: (text: string) => string): { file: ProjectFile; blobs: Map<string, string> } => {
  const blobs = new Map<string, string>();
  const tokens = new Map<string, string>();
  for (const s of heavyStrings(file.body, MIN_BLOB_CHARS)) {
    if (isBlobToken(s)) continue;
    const id = idOf(s);
    blobs.set(id, s);
    tokens.set(s, `${BLOB_PREFIX}${id}`);
  }
  const body = mapStrings(file.body, (s) => tokens.get(s));
  return { file: { ...file, external: true, body, checksum: checksumOf(body) }, blobs };
};

/** Put the big strings back. `read` gets a blob's text by id (and throws if it is gone). */
export const inflate = async (file: ProjectFile, read: (id: string) => Promise<string>): Promise<ProjectFile> => {
  const refs = blobRefs(file);
  const texts = await Promise.all(refs.map(read));
  const byToken = new Map(refs.map((id, i) => [`${BLOB_PREFIX}${id}`, texts[i]]));
  const body = mapStrings(file.body, (s) => byToken.get(s));
  const whole: ProjectFile = { ...file, body, checksum: checksumOf(body) };
  delete whole.external;
  return whole;
};

/** Whether a deflated document is as it was written. */
export const isIntact = (file: ProjectFile): boolean => file.checksum === checksumOf(file.body);
