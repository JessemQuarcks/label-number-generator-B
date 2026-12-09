/**
 * Autosaved versions of the project, on an `AutosaveDisk`.
 *
 * Records:
 *   index        the list of versions, newest first
 *   v-<id>       one version: a project file with its big strings moved out
 *   b-<print>    one big string (a picture, a mask, a font), named by its
 *                fingerprint, shared by every version that holds it
 *
 * So saving after a small edit writes a few kilobytes, however many
 * megabytes of pictures the project holds, and ten versions of a project
 * cost little more than one.
 *
 * Nothing here trusts that a write finished. A version is written blobs
 * first, then the version, then the index, so at every instant what the index
 * lists is complete; a version whose index update never happened is found by
 * its key and adopted; a version or blob that does not match its checksum is
 * skipped for the next older one.
 */
import type { ProjectDoc, ProjectFile, ProjectMeta, OpenedProject } from "../project/format";
import { blobRefs, deflate, draftProject, inflate, isIntact, isProjectFile, openProject } from "../project/format";
import { fingerprint } from "../scratch/pager";
import { ScratchFullError } from "../scratch/store";
import { asNumber, asString, isRecord } from "../sanitize";
import type { AutosaveDisk } from "./disks";

const INDEX = "index";
const VERSION = "v-";
const BLOB = "b-";

/** Why a version is kept rather than replaced by the next save. */
export type Checkpoint = "interval" | "session" | "manual";

export interface VersionInfo {
  id: string;
  savedAt: number;
  revision: number;
  name: string;
  /** The editor session that wrote it. */
  session: string;
  /** Set on versions that are kept; the newest version is kept whether or not it is one. */
  checkpoint: Checkpoint | null;
  /** Why, in words, for a manual checkpoint ("Before opening Jar.labelproj"). */
  note?: string;
  designs: number;
  /** Characters in the version record itself. */
  chars: number;
  /** Its blobs: [id, characters]. */
  blobs: [string, number][];
}

export interface RetentionPolicy {
  /** Keep a version at least this far apart, ms. */
  intervalMs: number;
  /** Kept versions besides the newest. */
  keep: number;
}

export const DEFAULT_RETENTION: RetentionPolicy = { intervalMs: 5 * 60 * 1000, keep: 10 };

/**
 * Which versions stay once `head` has been written. `versions` is everything
 * there was before it, newest first.
 *
 * The version `head` replaces is kept if it is already a checkpoint, if
 * another session wrote it (it is how that session ended), or if the last
 * checkpoint is at least an interval older than it. Otherwise it goes: it
 * was a step on the way to `head`. Then the oldest checkpoints beyond `keep`
 * go — manual ones last.
 */
export const retain = (head: VersionInfo, versions: VersionInfo[], policy: RetentionPolicy): { keep: VersionInfo[]; drop: VersionInfo[] } => {
  const [previous, ...older] = versions;
  const kept: VersionInfo[] = [];
  const drop: VersionInfo[] = [];
  if (previous) {
    const lastCheckpoint = older.find((v) => v.checkpoint);
    if (previous.checkpoint) kept.push(previous);
    else if (previous.session !== head.session) kept.push({ ...previous, checkpoint: "session" });
    else if (!lastCheckpoint || previous.savedAt - lastCheckpoint.savedAt >= policy.intervalMs) kept.push({ ...previous, checkpoint: "interval" });
    else drop.push(previous);
  }
  for (const v of older) (v.checkpoint ? kept : drop).push(v);
  const limit = Math.max(1, Math.floor(policy.keep));
  while (kept.length > limit) {
    // Oldest first; a version someone asked for outlives the automatic ones.
    let at = -1;
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      if (kept[i].checkpoint !== "manual") {
        at = i;
        break;
      }
    }
    drop.push(...kept.splice(at < 0 ? kept.length - 1 : at, 1));
  }
  return { keep: [head, ...kept], drop };
};

/** Characters a set of versions holds on disk, shared blobs counted once. */
export const storedChars = (versions: VersionInfo[]): number => {
  let chars = 0;
  const seen = new Set<string>();
  for (const v of versions) {
    chars += v.chars;
    for (const [id, n] of v.blobs) {
      if (seen.has(id)) continue;
      seen.add(id);
      chars += n;
    }
  }
  return chars;
};

export class AutosaveError extends Error {
  constructor(
    message: string,
    readonly reason: "full" | "error"
  ) {
    super(message);
    this.name = "AutosaveError";
  }
}

const blobKey = (id: string) => `${BLOB}${id.replace(/[^A-Za-z0-9]/g, "-")}`;
const versionKey = (id: string) => `${VERSION}${id}`;

const readInfo = (value: unknown): VersionInfo | null => {
  if (!isRecord(value)) return null;
  const id = asString(value.id, "", 60);
  if (!/^[A-Za-z0-9-]+$/.test(id)) return null;
  const checkpoint = value.checkpoint === "interval" || value.checkpoint === "session" || value.checkpoint === "manual" ? value.checkpoint : null;
  const blobs: [string, number][] = [];
  if (Array.isArray(value.blobs)) {
    for (const b of value.blobs) {
      if (Array.isArray(b) && typeof b[0] === "string" && typeof b[1] === "number") blobs.push([b[0], b[1]]);
    }
  }
  const note = asString(value.note, "", 200);
  return {
    id,
    savedAt: asNumber(value.savedAt, 0),
    revision: asNumber(value.revision, 0),
    name: asString(value.name, "", 200),
    session: asString(value.session, "", 60),
    checkpoint,
    ...(note ? { note } : {}),
    designs: asNumber(value.designs, 0),
    chars: asNumber(value.chars, 0),
    blobs,
  };
};

export interface RecoveredProject extends OpenedProject {
  version: VersionInfo;
  /** Newer versions that could not be read, and were passed over for this one. */
  skipped: VersionInfo[];
}

export class AutosaveStore {
  private list: VersionInfo[] = [];
  private opened: Promise<void> | null = null;
  /** One write at a time: each sees the index the last one left. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Fingerprints of the strings in the last save, so an unchanged picture is never hashed again. */
  private prints = new Map<string, string>();
  private seq = 0;
  private listeners = new Set<() => void>();

  constructor(
    readonly disk: AutosaveDisk,
    readonly session: string,
    private readonly now: () => number = Date.now
  ) {}

  /** Read what is on the disk. Safe to call again; later calls wait for the first. */
  open(): Promise<void> {
    if (!this.opened) {
      this.opened = this.enqueue(() => this.sync());
      this.opened.catch(() => {
        this.opened = null;
      });
    }
    return this.opened;
  }

  /** Every version, newest first. */
  versions(): readonly VersionInfo[] {
    return this.list;
  }

  /** Characters stored, shared blobs counted once. */
  usage(): number {
    return storedChars(this.list);
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /* ---------- reading the disk ---------- */

  private async readIndex(): Promise<VersionInfo[]> {
    try {
      const parsed: unknown = JSON.parse(await this.disk.get(INDEX));
      const versions = isRecord(parsed) && Array.isArray(parsed.versions) ? parsed.versions : [];
      return versions.map(readInfo).filter((v): v is VersionInfo => v !== null);
    } catch {
      return []; // missing or cut short: rebuilt from the versions themselves
    }
  }

  private async readManifest(id: string): Promise<{ file: ProjectFile; chars: number }> {
    const text = await this.disk.get(versionKey(id));
    const parsed: unknown = JSON.parse(text);
    if (!isProjectFile(parsed) || !isRecord(parsed.body)) throw new Error("Not an autosave version.");
    const file = parsed as unknown as ProjectFile;
    if (!isIntact(file)) throw new Error("The autosave version is damaged.");
    return { file, chars: text.length };
  }

  /**
   * Bring the list in line with the disk: versions another tab wrote (or
   * this one wrote just before a crash, index not yet updated) are adopted,
   * listed versions whose record is gone are dropped.
   */
  private async sync(): Promise<void> {
    const [index, keys] = await Promise.all([this.readIndex(), this.disk.keys()]);
    const onDisk = new Set(keys.filter((k) => k.startsWith(VERSION)).map((k) => k.slice(VERSION.length)));
    const list = index.filter((v) => onDisk.has(v.id));
    const known = new Set(list.map((v) => v.id));
    for (const id of onDisk) {
      if (known.has(id)) continue;
      try {
        const { file, chars } = await this.readManifest(id);
        const sizes = await Promise.all(
          blobRefs(file).map(async (ref): Promise<[string, number]> => [ref, (await this.disk.get(blobKey(ref))).length])
        );
        list.push({
          id,
          savedAt: file.savedAt,
          revision: file.revision,
          name: file.name,
          session: "",
          // Not in the index, so nothing says it may go: keep it.
          checkpoint: "session",
          designs: file.body.project.designs.length,
          chars,
          blobs: sizes,
        });
      } catch {
        // Half-written or unreadable: not a version. Removed with the next sweep.
      }
    }
    list.sort((a, b) => b.savedAt - a.savedAt);
    this.list = list;
    this.emit();
  }

  private async writeIndex() {
    await this.disk.put(INDEX, JSON.stringify({ v: 1, versions: this.list }));
  }

  /** Delete records no listed version needs. */
  private async sweep() {
    const keys = await this.disk.keys();
    const versions = new Set(this.list.map((v) => versionKey(v.id)));
    const blobs = new Set(this.list.flatMap((v) => v.blobs.map(([id]) => blobKey(id))));
    const dead = keys.filter((k) => (k.startsWith(VERSION) && !versions.has(k)) || (k.startsWith(BLOB) && !blobs.has(k)));
    await Promise.all(dead.map((k) => this.disk.delete(k).catch(() => undefined)));
  }

  /* ---------- writing ---------- */

  private idOf = (text: string, next: Map<string, string>): string => {
    const print = this.prints.get(text) ?? fingerprint(text);
    next.set(text, print);
    return print;
  };

  /**
   * Save the project as the newest version. `checkpoint` keeps it (with
   * `note` saying why); otherwise the next save of this session replaces it,
   * unless it has become the version to keep for its interval.
   */
  save(
    doc: ProjectDoc,
    meta: Partial<ProjectMeta>,
    policy: RetentionPolicy = DEFAULT_RETENTION,
    checkpoint?: { note: string }
  ): Promise<VersionInfo> {
    return this.enqueue(async () => {
      await this.sync();
      const savedAt = this.now();
      const prints = new Map<string, string>();
      const { file, blobs } = deflate(draftProject(doc, { ...meta, savedAt }), (text) => this.idOf(text, prints));
      const text = JSON.stringify(file);
      const head: VersionInfo = {
        id: `${savedAt.toString(36)}-${this.session}-${(this.seq += 1).toString(36)}`,
        savedAt,
        revision: file.revision,
        name: file.name,
        session: this.session,
        checkpoint: checkpoint ? "manual" : null,
        ...(checkpoint ? { note: checkpoint.note } : {}),
        designs: file.body.project.designs.length,
        chars: text.length,
        blobs: [...blobs].map(([id, blob]): [string, number] => [id, blob.length]),
      };

      const write = async () => {
        const have = new Set(await this.disk.keys());
        for (const [id, blob] of blobs) if (!have.has(blobKey(id))) await this.disk.put(blobKey(id), blob);
        await this.disk.put(versionKey(head.id), text);
      };
      try {
        await write();
      } catch (e) {
        if (!(e instanceof ScratchFullError)) throw new AutosaveError(e instanceof Error ? e.message : "The autosave could not be written.", "error");
        // Full: give up the automatic checkpoints for room, and try once more.
        const spare = this.list.slice(1).filter((v) => v.checkpoint !== "manual");
        if (spare.length === 0) throw new AutosaveError(e.message, "full");
        this.list = this.list.filter((v) => !spare.includes(v));
        await this.writeIndex().catch(() => undefined);
        await this.sweep();
        try {
          await write();
        } catch (again) {
          throw new AutosaveError(again instanceof Error ? again.message : "The autosave could not be written.", again instanceof ScratchFullError ? "full" : "error");
        }
      }

      const { keep } = retain(head, this.list, policy);
      this.list = keep;
      this.prints = prints;
      try {
        await this.writeIndex();
      } catch (e) {
        // The version itself is on the disk and will be adopted; say so only if nothing else is wrong.
        if (e instanceof ScratchFullError) throw new AutosaveError(e.message, "full");
      }
      await this.sweep();
      this.emit();
      return head;
    });
  }

  /**
   * A save for the last moment — the page is closing — when there is no time
   * for more than one write: just the version record, started at once. It is
   * found and adopted at the next start, like any version whose index update
   * never happened. Only possible when every picture is already on the disk;
   * false when one is not (the caller then saves the long way, for what that
   * is worth).
   */
  saveLast(doc: ProjectDoc, meta: Partial<ProjectMeta>): boolean {
    const stored = new Set(this.list.flatMap((v) => v.blobs.map(([id]) => id)));
    const savedAt = this.now();
    const { file, blobs } = deflate(draftProject(doc, { ...meta, savedAt }), (text) => this.prints.get(text) ?? fingerprint(text));
    for (const id of blobs.keys()) if (!stored.has(id)) return false;
    const id = `${savedAt.toString(36)}-${this.session}-${(this.seq += 1).toString(36)}`;
    const text = JSON.stringify(file);
    if (!this.disk.putNow?.(versionKey(id), text)) void this.disk.put(versionKey(id), text).catch(() => undefined);
    return true;
  }

  /* ---------- reading versions ---------- */

  /** A version, whole. Throws when it or one of its pictures is missing or damaged. */
  async read(id: string): Promise<OpenedProject> {
    const { file } = await this.readManifest(id);
    const whole = await inflate(file, async (ref) => {
      const text = await this.disk.get(blobKey(ref));
      if (fingerprint(text) !== ref) throw new Error("A picture in the autosave is damaged.");
      return text;
    });
    return openProject(whole);
  }

  /** The newest version that can be read, or null when there is none. */
  async latest(): Promise<RecoveredProject | null> {
    await this.open();
    const skipped: VersionInfo[] = [];
    for (const version of this.list) {
      try {
        return { ...(await this.read(version.id)), version, skipped };
      } catch {
        skipped.push(version);
      }
    }
    return null;
  }

  /** Delete one version. */
  remove(id: string): Promise<void> {
    return this.enqueue(async () => {
      await this.sync();
      this.list = this.list.filter((v) => v.id !== id);
      await this.writeIndex();
      await this.sweep();
      this.emit();
    });
  }

  /** Delete every version. */
  clear(): Promise<void> {
    return this.enqueue(async () => {
      this.list = [];
      this.prints = new Map();
      await this.writeIndex();
      await this.sweep();
      this.emit();
    });
  }
}
