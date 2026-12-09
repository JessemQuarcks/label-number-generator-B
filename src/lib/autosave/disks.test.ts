import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { ScratchFullError } from "../scratch/store";
import type { TauriFs, TauriHost } from "./disks";
import { IndexedDbDisk, TauriFileDisk, isKey, isTauri } from "./disks";

let n = 0;
const freshDb = () => new IndexedDbDisk(`autosave-test-${(n += 1)}`);

describe("IndexedDbDisk", () => {
  it("keeps records, lists them, and deletes them", async () => {
    const disk = freshDb();
    expect(IndexedDbDisk.available()).toBe(true);
    await disk.put("index", "{}");
    await disk.put("v-1", "one");
    await disk.put("v-1", "one, again");
    expect(await disk.get("v-1")).toBe("one, again");
    expect((await disk.keys()).sort()).toEqual(["index", "v-1"]);
    await disk.delete("v-1");
    await disk.delete("never-there");
    expect(await disk.keys()).toEqual(["index"]);
    await expect(disk.get("v-1")).rejects.toThrow(/missing/);
    expect(await disk.location()).toBeNull();
  });

  it("is still there for the next session", async () => {
    const name = `autosave-test-${(n += 1)}`;
    await new IndexedDbDisk(name).put("v-1", "kept");
    expect(await new IndexedDbDisk(name).get("v-1")).toBe("kept");
  });

  it("holds a large record whole", async () => {
    const disk = freshDb();
    const big = "x".repeat(6 * 1024 * 1024); // more than localStorage takes
    await disk.put("b-1", big);
    expect((await disk.get("b-1")).length).toBe(big.length);
  });

  it("writes at once, without waiting, once the database is open", async () => {
    const disk = freshDb();
    // Not open yet: there is nothing to write to without waiting.
    expect(disk.putNow("v-1", "x")).toBe(false);
    await disk.keys();
    expect(disk.putNow("v-1", "at the last moment")).toBe(true);
    expect(disk.putNow("../x", "no")).toBe(false);
    expect(await disk.get("v-1")).toBe("at the last moment");
  });

  it("refuses keys that are not safe names", async () => {
    await expect(freshDb().put("../etc/passwd", "x")).rejects.toThrow(/Bad autosave key/);
    expect(isKey("v-1b2c-s1-1")).toBe(true);
    expect(isKey("a/b")).toBe(false);
    expect(isKey("")).toBe(false);
  });
});

/** Tauri's fs plugin, as files in memory. Every call is recorded. */
const fakeTauri = () => {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const calls: string[] = [];
  let failWrites: string | null = null;
  const fs: TauriFs = {
    async mkdir(path, options) {
      calls.push(`mkdir ${path} ${options.baseDir} ${options.recursive}`);
      dirs.add(path);
    },
    async writeTextFile(path, data, options) {
      calls.push(`write ${path} ${options.baseDir}`);
      if (failWrites) throw new Error(failWrites);
      files.set(path, data);
    },
    async readTextFile(path) {
      const text = files.get(path);
      if (text === undefined) throw new Error(`No such file: ${path}`);
      return text;
    },
    async rename(from, to, options) {
      calls.push(`rename ${from} ${to} ${options.oldPathBaseDir} ${options.newPathBaseDir}`);
      const text = files.get(from);
      if (text === undefined) throw new Error(`No such file: ${from}`);
      files.delete(from);
      files.set(to, text);
    },
    async remove(path) {
      calls.push(`remove ${path}`);
      if (!files.delete(path)) throw new Error(`No such file: ${path}`);
    },
    async readDir(path) {
      return [...files.keys()]
        .filter((f) => f.startsWith(`${path}/`))
        .map((f) => ({ name: f.slice(path.length + 1), isFile: true }))
        .concat([{ name: "a-folder", isFile: false }]);
    },
    async exists(path) {
      return files.has(path);
    },
  };
  const host: TauriHost = { fs, baseDir: 14, appDataDir: async () => "/home/me/.local/share/com.label.studio/" };
  return { host, files, dirs, calls, fail: (message: string | null) => (failWrites = message) };
};

describe("TauriFileDisk", () => {
  it("writes each record as a file in the app's autosave folder, by way of a temporary name", async () => {
    const t = fakeTauri();
    const disk = new TauriFileDisk(async () => t.host);
    await disk.put("v-1", "one");
    expect(t.calls).toEqual([
      "mkdir autosave 14 true",
      "write autosave/v-1.json.tmp 14",
      "rename autosave/v-1.json.tmp autosave/v-1.json 14 14",
    ]);
    expect([...t.files]).toEqual([["autosave/v-1.json", "one"]]);
    expect(await disk.get("v-1")).toBe("one");
    expect(await disk.location()).toBe("/home/me/.local/share/com.label.studio/autosave");
  });

  it("lists records only: no folders, no temporary files, no strangers", async () => {
    const t = fakeTauri();
    t.files.set("autosave/index.json", "{}");
    t.files.set("autosave/b-abc.json", "blob");
    t.files.set("autosave/notes.txt", "mine");
    const disk = new TauriFileDisk(async () => t.host);
    expect((await disk.keys()).sort()).toEqual(["b-abc", "index"]);
  });

  it("clears away files a crash left half-written, and never lists them", async () => {
    const t = fakeTauri();
    t.files.set("autosave/v-9.json.tmp", '{"format":"label-st');
    t.files.set("autosave/v-8.json", "whole");
    const disk = new TauriFileDisk(async () => t.host);
    expect(await disk.keys()).toEqual(["v-8"]);
    expect(t.files.has("autosave/v-9.json.tmp")).toBe(false);
  });

  it("keeps the old file when a write fails, and leaves no temporary file behind", async () => {
    const t = fakeTauri();
    const disk = new TauriFileDisk(async () => t.host);
    await disk.put("v-1", "old");
    t.fail("Access denied");
    await expect(disk.put("v-1", "new")).rejects.toThrow("Access denied");
    expect([...t.files]).toEqual([["autosave/v-1.json", "old"]]);
  });

  it("reports a full disk as full", async () => {
    const t = fakeTauri();
    const disk = new TauriFileDisk(async () => t.host);
    t.fail("No space left on device (os error 28)");
    await expect(disk.put("v-1", "x")).rejects.toBeInstanceOf(ScratchFullError);
    t.fail("There is not enough space on the disk. (os error 112)");
    await expect(disk.put("v-1", "x")).rejects.toBeInstanceOf(ScratchFullError);
  });

  it("deletes a record, and is quiet about one that is not there", async () => {
    const t = fakeTauri();
    const disk = new TauriFileDisk(async () => t.host);
    await disk.put("v-1", "x");
    await disk.delete("v-1");
    await disk.delete("v-1");
    expect(t.files.size).toBe(0);
  });

  it("gives a Windows folder with Windows separators", async () => {
    const t = fakeTauri();
    t.host.appDataDir = async () => "C:\\Users\\me\\AppData\\Roaming\\com.label.studio";
    expect(await new TauriFileDisk(async () => t.host).location()).toBe("C:\\Users\\me\\AppData\\Roaming\\com.label.studio\\autosave");
  });

  it("is only chosen inside the desktop build", () => {
    expect(isTauri()).toBe(false);
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    expect(isTauri()).toBe(true);
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });
});
