/**
 * Scratch disks: the places the editor may park data it does not need in
 * memory right now (old undo steps — see pager.ts).
 *
 * Two kinds:
 *  - "browser": this browser's own storage (IndexedDB). Always available,
 *    no setup, but it lives on whichever drive the browser keeps its profile.
 *  - a folder on any drive of this computer, through the local AI server
 *    (ai-server/), which can see real drives and their free space.
 *
 * Disks are used in the user's order. When one is full — its free space would
 * drop below the reserve — new data goes to the next one.
 */
import type { PageStore } from "./pager";
import { normalizeEndpoint } from "../ai/http";

export const BROWSER_DISK = "browser";

export class ScratchFullError extends Error {
  constructor(message = "The scratch disk is full.") {
    super(message);
    this.name = "ScratchFullError";
  }
}

/** One place scratch data can go. Keys are short [A-Za-z0-9_-] strings. */
export interface DiskBackend {
  readonly id: string;
  /** Throws ScratchFullError when the disk is full, anything else when it is unusable. */
  put(key: string, text: string): Promise<void>;
  get(key: string): Promise<string>;
  delete(key: string): Promise<void>;
}

export type DiskProblem = "full" | "error";

const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");

/* ------------------------------------------------------------------ browser */

const DB_NAME = "label-studio-scratch";
const BLOBS = "blobs";
const SESSIONS = "sessions";
/** A tab silent for this long is gone; its leftovers are deleted. */
const STALE_MS = 24 * 60 * 60 * 1000;
const BEAT_MS = 60 * 1000;

const request = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new DOMException("Aborted", "AbortError"));
  });

const isQuotaError = (e: unknown) =>
  e instanceof DOMException && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED");

/**
 * IndexedDB. Each tab is a session; a tab that stops beating for a day (it
 * crashed, or was closed without cleaning up) has its data removed by the
 * next tab that opens.
 */
export class BrowserDisk implements DiskBackend {
  readonly id = BROWSER_DISK;
  private db: Promise<IDBDatabase> | null = null;
  private timer: number | undefined;

  constructor(
    private readonly session: string,
    /** Bytes to keep free in the browser's quota. */
    private readonly reserve: () => number
  ) {}

  static available(): boolean {
    return typeof indexedDB !== "undefined";
  }

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          db.createObjectStore(BLOBS).createIndex("session", "session");
          db.createObjectStore(SESSIONS, { keyPath: "id" });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }).then(async (db) => {
        await this.beat(db);
        await this.sweep(db).catch(() => undefined);
        this.timer = window.setInterval(() => void this.beat(db).catch(() => undefined), BEAT_MS);
        return db;
      });
      this.db.catch(() => {
        this.db = null;
      });
    }
    return this.db;
  }

  private async beat(db: IDBDatabase) {
    const tx = db.transaction(SESSIONS, "readwrite");
    tx.objectStore(SESSIONS).put({ id: this.session, at: Date.now() });
    await done(tx);
  }

  private async sweep(db: IDBDatabase) {
    const sessions = await request(db.transaction(SESSIONS).objectStore(SESSIONS).getAll());
    const stale = (sessions as { id: string; at: number }[]).filter((s) => Date.now() - s.at > STALE_MS);
    for (const s of stale) await this.dropSession(db, s.id);
  }

  private async dropSession(db: IDBDatabase, session: string) {
    const tx = db.transaction([BLOBS, SESSIONS], "readwrite");
    const keys = await request(tx.objectStore(BLOBS).index("session").getAllKeys(session));
    for (const key of keys) tx.objectStore(BLOBS).delete(key);
    tx.objectStore(SESSIONS).delete(session);
    await done(tx);
  }

  /** Total and free bytes of the browser's storage quota, if it says. */
  static async space(): Promise<{ total: number; free: number } | null> {
    try {
      const est = await navigator.storage?.estimate?.();
      if (!est?.quota) return null;
      return { total: est.quota, free: Math.max(0, est.quota - (est.usage ?? 0)) };
    } catch {
      return null;
    }
  }

  async put(key: string, text: string) {
    const space = await BrowserDisk.space();
    // The browser quota is not a drive, so never hold back more than a tenth of it.
    if (space && space.free - text.length < Math.min(this.reserve(), space.total / 10)) throw new ScratchFullError();
    const db = await this.open();
    try {
      const tx = db.transaction(BLOBS, "readwrite");
      tx.objectStore(BLOBS).put({ session: this.session, text }, key);
      await done(tx);
    } catch (e) {
      throw isQuotaError(e) ? new ScratchFullError() : e;
    }
  }

  async get(key: string) {
    const db = await this.open();
    const row = (await request(db.transaction(BLOBS).objectStore(BLOBS).get(key))) as { text: string } | undefined;
    if (!row) throw new Error("That undo step is no longer in browser storage.");
    return row.text;
  }

  async delete(key: string) {
    const db = await this.open();
    const tx = db.transaction(BLOBS, "readwrite");
    tx.objectStore(BLOBS).delete(key);
    await done(tx);
  }

  /** Delete everything this tab wrote. */
  async close() {
    window.clearInterval(this.timer);
    if (!this.db) return;
    const db = await this.db.catch(() => null);
    if (db) await this.dropSession(db, this.session).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------- server */

export interface ServerDiskInfo {
  id: string;
  mount: string;
  path: string;
  fsType: string | null;
  custom: boolean;
  home: boolean;
  total: number | null;
  free: number | null;
  writable: boolean;
  enabled: boolean;
  order: number | null;
  used: number;
  full: boolean;
}

export interface ServerDisks {
  session: string;
  reserveBytes: number;
  disks: ServerDiskInfo[];
}

export interface ServerSystem {
  process: { rss: number | null };
  system: { total: number; available: number } | null;
  gpu: { device: string; allocated: number; reserved: number; free: number; total: number } | null;
  device: string;
  profile: string;
  maxLoaded: number;
  loadedModels: { id: string; name: string; size: string | null; heavy: boolean }[];
  scratchBytes: number;
}

const errorMessage = async (res: Response) => {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body.error?.message ?? `AI server error (${res.status}).`;
  } catch {
    return `AI server error (${res.status}).`;
  }
};

const OLD_SERVER =
  "This AI server has no memory or scratch-disk support. Update ai-server/ and restart it to use drives on this computer.";

/** The AI server's memory and scratch-disk endpoints. */
export class ServerScratchApi {
  readonly endpoint: string;
  constructor(endpoint: string, private readonly fetcher: typeof fetch = (...a) => fetch(...a)) {
    this.endpoint = normalizeEndpoint(endpoint);
  }

  async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetcher(`${this.endpoint}${path}`, init);
    if (res.status === 507) throw new ScratchFullError(await errorMessage(res));
    if (!res.ok) throw new Error(await errorMessage(res));
    return res;
  }

  private async json<T>(path: string, init: RequestInit = {}): Promise<T> {
    return (await (await this.call(path, init)).json()) as T;
  }

  /**
   * A memory/scratch endpoint, checked for shape: an AI server from before
   * these features answers 404 (or something else entirely).
   */
  private async feature<T>(path: string, valid: (body: T) => boolean, init: RequestInit = {}): Promise<T> {
    let body: T;
    try {
      body = await this.json<T>(path, init);
    } catch (e) {
      if (e instanceof Error && /not found/i.test(e.message)) throw new Error(OLD_SERVER);
      throw e;
    }
    if (!body || typeof body !== "object" || !valid(body)) throw new Error(OLD_SERVER);
    return body;
  }

  system = () => this.feature<ServerSystem>("/api/system", (b) => !!b.process && Array.isArray(b.loadedModels));
  disks = () => this.feature<ServerDisks>("/api/scratch", (b) => Array.isArray(b.disks));
  configure = (body: { enabled: string[]; custom: string[]; reserveBytes: number }) =>
    this.feature<ServerDisks>("/api/scratch/config", (b) => Array.isArray(b.disks), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  unloadModel = (id: string) => this.json<unknown>(`/api/models/${encodeURIComponent(id)}/unload`, { method: "POST" });
}

export class ServerDisk implements DiskBackend {
  constructor(
    readonly id: string,
    private readonly api: ServerScratchApi
  ) {}

  async put(key: string, text: string) {
    await this.api.call(`/api/scratch/blobs/${key}?disk=${encodeURIComponent(this.id)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: text,
    });
  }

  async get(key: string) {
    return (await this.api.call(`/api/scratch/blobs/${key}`)).text();
  }

  async delete(key: string) {
    await this.api.call(`/api/scratch/blobs/${key}`, { method: "DELETE" });
  }
}

/* -------------------------------------------------------------------- store */

/**
 * Writes go to the first disk in order that takes them; reads go to whichever
 * disk holds the data, even one switched off since.
 */
export class ScratchStore implements PageStore {
  readonly session = randomId();
  /** Undo steps kept in memory before older ones are paged out. */
  keepRecent = 10;
  private order: string[] = [];
  private backends = new Map<string, DiskBackend>();
  /** Every backend ever used, so data on a disk switched off can still be read. */
  private readers = new Map<string, DiskBackend>();
  private where = new Map<string, { disk: string; chars: number }>();
  private problems = new Map<string, DiskProblem>();
  private seq = 0;
  private listeners = new Set<() => void>();
  private errorListeners = new Set<(message: string) => void>();

  /** Use these disks, in this order (unknown ids are skipped). */
  configure(order: string[], backends: DiskBackend[], keepRecent = this.keepRecent) {
    this.backends = new Map(backends.map((b) => [b.id, b]));
    for (const b of backends) this.readers.set(b.id, b);
    this.order = order.filter((id) => this.backends.has(id));
    this.keepRecent = keepRecent;
    // A fresh configuration is a fresh chance: the user may have freed space.
    this.problems.clear();
    this.emit();
  }

  /** Disks that will take writes, in order. */
  active(): string[] {
    return [...this.order];
  }

  canWrite(): boolean {
    return this.order.length > 0;
  }

  /** Why a disk was skipped on the last write, if it was. */
  problem(id: string): DiskProblem | undefined {
    return this.problems.get(id);
  }

  /** Characters stored per disk by this tab. */
  usage(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const { disk, chars } of this.where.values()) out[disk] = (out[disk] ?? 0) + chars;
    return out;
  }

  async put(text: string): Promise<string | null> {
    const ref = `${this.session}-${(++this.seq).toString(36)}`;
    for (const id of this.order) {
      const disk = this.backends.get(id);
      if (!disk || this.problems.get(id) === "full") continue;
      try {
        await disk.put(ref, text);
        this.where.set(ref, { disk: id, chars: text.length });
        if (this.problems.delete(id)) this.emit();
        return ref;
      } catch (e) {
        this.problems.set(id, e instanceof ScratchFullError ? "full" : "error");
        this.emit();
      }
    }
    return null;
  }

  async get(ref: string): Promise<string> {
    const at = this.where.get(ref);
    const disk = at && this.readers.get(at.disk);
    if (!at || !disk) throw new Error("That undo step is no longer on a scratch disk.");
    return disk.get(ref);
  }

  async delete(ref: string): Promise<void> {
    const at = this.where.get(ref);
    if (!at) return;
    this.where.delete(ref);
    this.emit();
    await this.readers.get(at.disk)?.delete(ref);
  }

  subscribe(fn: () => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  onError(fn: (message: string) => void) {
    this.errorListeners.add(fn);
    return () => void this.errorListeners.delete(fn);
  }

  reportError(message: string) {
    for (const fn of this.errorListeners) fn(message);
  }
}
