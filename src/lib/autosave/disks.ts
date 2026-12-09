/**
 * Where autosaves are kept. The same small interface as a scratch disk (see
 * scratch/store.ts) — named records of text — plus a way to list them, since
 * unlike scratch data these outlive the session that wrote them.
 *
 *  - In a browser: IndexedDB. No size limit worth the name (unlike
 *    localStorage's few MB), and writes are transactions: a record is there
 *    whole or not at all.
 *  - In the Tauri desktop build: files in the app's data folder, each
 *    written to a temporary name and renamed into place, so a crash halfway
 *    through a write never leaves half a file under the real name.
 */
import type { DiskBackend } from "../scratch/store";
import { ScratchFullError } from "../scratch/store";

export interface AutosaveDisk extends DiskBackend {
  /** Every record's key. */
  keys(): Promise<string[]>;
  /** Where the records are, for showing: a folder path on desktop, null in a browser. */
  location(): Promise<string | null>;
  /**
   * Write a record with nothing awaited first, for when the page is closing
   * and anything that waits its turn never runs. False when that is not
   * possible right now; nothing reports whether the write got through.
   */
  putNow?(key: string, text: string): boolean;
}

/** Keys are short and safe as file names on every system. */
export const isKey = (key: string) => /^[A-Za-z0-9_-]{1,120}$/.test(key);
const checkKey = (key: string) => {
  if (!isKey(key)) throw new Error(`Bad autosave key: ${key}`);
};

/* ------------------------------------------------------------------ browser */

const DB_NAME = "label-studio-autosave";
const RECORDS = "records";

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

export class IndexedDbDisk implements AutosaveDisk {
  readonly id = "browser";
  private db: Promise<IDBDatabase> | null = null;
  /** The open database, once there is one: `putNow` cannot wait for a promise. */
  private handle: IDBDatabase | null = null;

  constructor(private readonly name = DB_NAME) {}

  static available(): boolean {
    return typeof indexedDB !== "undefined";
  }

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      this.db = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(this.name, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(RECORDS);
        req.onsuccess = () => {
          // Another tab upgrading or deleting the database must not be held up by this one.
          req.result.onversionchange = () => {
            req.result.close();
            this.db = null;
            this.handle = null;
          };
          this.handle = req.result;
          resolve(req.result);
        };
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error("Browser storage is busy in another tab."));
      });
      this.db.catch(() => {
        this.db = null;
      });
    }
    return this.db;
  }

  async put(key: string, text: string) {
    checkKey(key);
    const db = await this.open();
    try {
      const tx = db.transaction(RECORDS, "readwrite");
      tx.objectStore(RECORDS).put(text, key);
      await done(tx);
    } catch (e) {
      throw isQuotaError(e) ? new ScratchFullError("This browser's storage is full.") : e;
    }
  }

  putNow(key: string, text: string): boolean {
    if (!this.handle || !isKey(key)) return false;
    try {
      const tx = this.handle.transaction(RECORDS, "readwrite");
      tx.objectStore(RECORDS).put(text, key);
      // Committed without waiting to hear the put succeeded: by then the page may be gone.
      tx.commit?.();
      return true;
    } catch {
      return false;
    }
  }

  async get(key: string) {
    const db = await this.open();
    const text: unknown = await request(db.transaction(RECORDS).objectStore(RECORDS).get(key));
    if (typeof text !== "string") throw new Error(`Autosave record ${key} is missing.`);
    return text;
  }

  async delete(key: string) {
    const db = await this.open();
    const tx = db.transaction(RECORDS, "readwrite");
    tx.objectStore(RECORDS).delete(key);
    await done(tx);
  }

  async keys() {
    const db = await this.open();
    const keys = await request(db.transaction(RECORDS).objectStore(RECORDS).getAllKeys());
    return keys.filter((k): k is string => typeof k === "string");
  }

  async location() {
    return null;
  }
}

/* ------------------------------------------------------------------ desktop */

/** Whether this is the Tauri desktop build (Tauri 2 puts this on the window before any script runs). */
export const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The parts of Tauri's file-system plugin used here (`@tauri-apps/plugin-fs`). */
export interface TauriFs {
  mkdir(path: string, options: { baseDir: number; recursive: boolean }): Promise<void>;
  writeTextFile(path: string, data: string, options: { baseDir: number }): Promise<void>;
  readTextFile(path: string, options: { baseDir: number }): Promise<string>;
  rename(from: string, to: string, options: { oldPathBaseDir: number; newPathBaseDir: number }): Promise<void>;
  remove(path: string, options: { baseDir: number }): Promise<void>;
  readDir(path: string, options: { baseDir: number }): Promise<{ name: string; isFile: boolean }[]>;
  exists(path: string, options: { baseDir: number }): Promise<boolean>;
}

export interface TauriHost {
  fs: TauriFs;
  /** `BaseDirectory.AppData`. */
  baseDir: number;
  /** The full path of the app's data folder. */
  appDataDir: () => Promise<string>;
}

/** The real plugin, loaded only inside the desktop build: a browser never downloads it. */
const loadTauri = async (): Promise<TauriHost> => {
  const [fs, path] = await Promise.all([import("@tauri-apps/plugin-fs"), import("@tauri-apps/api/path")]);
  return { fs, baseDir: fs.BaseDirectory.AppData, appDataDir: path.appDataDir };
};

const FOLDER = "autosave";
const EXT = ".json";
const TMP = ".tmp";

/**
 * Files in `<app data>/autosave/`: one per record, `<key>.json`. Needs the
 * fs plugin registered in the Tauri app, with permission for `$APPDATA/**`.
 */
export class TauriFileDisk implements AutosaveDisk {
  readonly id = "file";
  private host: Promise<TauriHost> | null = null;

  constructor(private readonly load: () => Promise<TauriHost> = loadTauri) {}

  /** The plugin, with the folder made (and files left half-written by a crash removed) on first use. */
  private ready(): Promise<TauriHost> {
    if (!this.host) {
      this.host = this.load().then(async (host) => {
        await host.fs.mkdir(FOLDER, { baseDir: host.baseDir, recursive: true });
        const entries = await host.fs.readDir(FOLDER, { baseDir: host.baseDir });
        for (const e of entries) {
          if (e.isFile && e.name.endsWith(TMP)) await host.fs.remove(`${FOLDER}/${e.name}`, { baseDir: host.baseDir }).catch(() => undefined);
        }
        return host;
      });
      this.host.catch(() => {
        this.host = null;
      });
    }
    return this.host;
  }

  async put(key: string, text: string) {
    checkKey(key);
    const { fs, baseDir } = await this.ready();
    const file = `${FOLDER}/${key}${EXT}`;
    try {
      // Written beside the real file, then renamed over it: the name never points at half a file.
      await fs.writeTextFile(`${file}${TMP}`, text, { baseDir });
      await fs.rename(`${file}${TMP}`, file, { oldPathBaseDir: baseDir, newPathBaseDir: baseDir });
    } catch (e) {
      await fs.remove(`${file}${TMP}`, { baseDir }).catch(() => undefined);
      // "No space left on device" (Unix, os error 28) / "not enough space on the disk" (Windows, 112).
      throw /no space|not enough space|os error (28|112)\b/i.test(String(e)) ? new ScratchFullError("The disk is full.") : e;
    }
  }

  async get(key: string) {
    checkKey(key);
    const { fs, baseDir } = await this.ready();
    return fs.readTextFile(`${FOLDER}/${key}${EXT}`, { baseDir });
  }

  async delete(key: string) {
    checkKey(key);
    const { fs, baseDir } = await this.ready();
    const file = `${FOLDER}/${key}${EXT}`;
    if (await fs.exists(file, { baseDir })) await fs.remove(file, { baseDir });
  }

  async keys() {
    const { fs, baseDir } = await this.ready();
    const entries = await fs.readDir(FOLDER, { baseDir });
    return entries
      .filter((e) => e.isFile && e.name.endsWith(EXT))
      .map((e) => e.name.slice(0, -EXT.length))
      .filter(isKey);
  }

  async location() {
    const { appDataDir } = await this.ready();
    const dir = await appDataDir();
    const sep = dir.includes("\\") ? "\\" : "/";
    return `${dir.replace(/[\\/]+$/, "")}${sep}${FOLDER}`;
  }
}

/* ------------------------------------------------------------------- memory */

/** Records in memory: for tests, and for trying the editor where nothing else is available. */
export class MemoryDisk implements AutosaveDisk {
  readonly id = "memory";
  readonly records = new Map<string, string>();
  /** Set to make the next writes fail: "full" as a full disk does, "error" any other way. */
  failing: "full" | "error" | null = null;
  /** Every put, in order (tests check what was and was not rewritten). */
  readonly writes: string[] = [];

  async put(key: string, text: string) {
    checkKey(key);
    if (this.failing === "full") throw new ScratchFullError();
    if (this.failing === "error") throw new Error("The disk is not there.");
    this.writes.push(key);
    this.records.set(key, text);
  }

  async get(key: string) {
    const text = this.records.get(key);
    if (text === undefined) throw new Error(`Autosave record ${key} is missing.`);
    return text;
  }

  async delete(key: string) {
    this.records.delete(key);
  }

  async keys() {
    return [...this.records.keys()];
  }

  async location() {
    return null;
  }
}

/** The disk this build autosaves to, or null when there is nowhere (a browser with storage blocked). */
export const defaultAutosaveDisk = (): AutosaveDisk | null =>
  isTauri() ? new TauriFileDisk() : IndexedDbDisk.available() ? new IndexedDbDisk() : null;
