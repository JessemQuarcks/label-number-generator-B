import { describe, expect, it } from "vitest";
import type { AppState, ImageElement, LabelDesign, TextElement } from "../../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../defaults";
import type { ProjectDoc } from "../project/format";
import { MemoryDisk } from "./disks";
import type { VersionInfo } from "./store";
import { AutosaveError, AutosaveStore, retain, storedChars } from "./store";

const MIN = 60_000;
const base = { x: 2, y: 2, width: 40, height: 8, rotation: 0, visible: true };
const picture = (seed: string) => `data:image/png;base64,${seed.repeat(3000)}`;
const doc = (name: string, pictures: string[] = ["AAAA"]): ProjectDoc => {
  const text: TextElement = { ...base, id: "t1", type: "text", name: "Product", text: name, typography: { ...DEFAULT_TYPOGRAPHY } };
  const images = pictures.map((p, i) => ({ ...base, id: `i${i}`, type: "image", name: `Photo ${i}`, src: picture(p), fit: "contain" }) as ImageElement);
  const design: LabelDesign = { id: "d1", name, width: 60, height: 30, unit: "mm", background: "#ffffff", border: { ...NO_BORDER }, elements: [text, ...images] };
  const state: AppState = { version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 3, gap: 4 } };
  return { state, selections: {} };
};

/** A store whose clock the test moves. */
const setup = (disk = new MemoryDisk(), session = "s1") => {
  const clock = { now: 1_000_000 };
  const store = new AutosaveStore(disk, session, () => clock.now);
  return { disk, store, clock };
};
const names = (store: AutosaveStore) => store.versions().map((v) => `${v.name}${v.checkpoint ? `:${v.checkpoint}` : ""}`);
const blobKeys = (disk: MemoryDisk) => [...disk.records.keys()].filter((k) => k.startsWith("b-"));

describe("saving versions", () => {
  it("saves a version that reads back whole", async () => {
    const { store } = setup();
    const head = await store.save(doc("Jar"), { revision: 42 });
    expect(head).toMatchObject({ name: "Jar", revision: 42, designs: 1, checkpoint: null, session: "s1" });
    const back = await store.read(head.id);
    expect(back.intact).toBe(true);
    expect(back.meta.revision).toBe(42);
    expect((back.state.designs[0].elements[1] as ImageElement).src).toBe(picture("AAAA"));
  });

  it("writes a picture once, however many saves and versions hold it", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("One"), {});
    const firstWrites = disk.writes.length;
    expect(blobKeys(disk)).toHaveLength(1);
    clock.now += 1000;
    await store.save(doc("Two"), {});
    // The second save wrote its version and the index — not the picture again.
    expect(disk.writes.slice(firstWrites).filter((k) => k.startsWith("b-"))).toEqual([]);
    expect(blobKeys(disk)).toHaveLength(1);
    // And the version record is small: the picture is not in it.
    expect(store.versions()[0].chars).toBeLessThan(3000);
    expect(storedChars([...store.versions()])).toBeLessThan(picture("AAAA").length + 6000);
  });

  it("deletes a picture once no version holds it", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("One", ["AAAA", "BBBB"]), {});
    expect(blobKeys(disk)).toHaveLength(2);
    clock.now += 1000;
    await store.save(doc("Two", ["AAAA"]), {});
    // "One" was a step on the way to "Two" (same session, seconds apart)… but it is the first version, so it is kept.
    expect(names(store)).toEqual(["Two", "One:interval"]);
    expect(blobKeys(disk)).toHaveLength(2);
    clock.now += 1000;
    await store.save(doc("Three", ["AAAA"]), {});
    await store.remove(store.versions()[1].id);
    expect(names(store)).toEqual(["Three"]);
    expect(blobKeys(disk)).toHaveLength(1);
  });

  it("replaces the newest version as work goes on, keeping one per interval", async () => {
    const { store, clock } = setup();
    const policy = { intervalMs: 5 * MIN, keep: 10 };
    await store.save(doc("a"), {}, policy);
    for (const [at, name] of [[1, "b"], [2, "c"], [6, "d"], [7, "e"], [12, "f"], [13, "g"]] as const) {
      clock.now = 1_000_000 + at * MIN;
      await store.save(doc(name), {}, policy);
    }
    // a (the start), then one per five minutes: d (at 6) and f (at 12); g is the newest.
    expect(names(store)).toEqual(["g", "f:interval", "d:interval", "a:interval"]);
  });

  it("keeps how the last session ended", async () => {
    const disk = new MemoryDisk();
    const first = setup(disk, "s1");
    await first.store.save(doc("yesterday"), {});
    first.clock.now += 1000;
    await first.store.save(doc("yesterday, later"), {});
    const second = setup(disk, "s2");
    second.clock.now = first.clock.now + 2000;
    await second.store.open();
    await second.store.save(doc("today"), {});
    expect(names(second.store)).toEqual(["today", "yesterday, later:session", "yesterday:interval"]);
  });

  it("keeps a version made on purpose, with its note, longer than the automatic ones", async () => {
    const { store, clock } = setup();
    const policy = { intervalMs: MIN, keep: 2 };
    await store.save(doc("before open"), {}, policy, { note: "Before opening Jar.labelproj" });
    for (let i = 1; i <= 5; i += 1) {
      clock.now += 2 * MIN;
      await store.save(doc(`v${i}`), {}, policy);
    }
    expect(names(store)).toEqual(["v5", "v4:interval", "before open:manual"]);
    expect(store.versions()[2].note).toBe("Before opening Jar.labelproj");
  });
});

describe("retention", () => {
  const v = (id: string, savedAt: number, checkpoint: VersionInfo["checkpoint"] = null, session = "s"): VersionInfo => ({
    id,
    savedAt,
    revision: savedAt,
    name: id,
    session,
    checkpoint,
    designs: 1,
    chars: 10,
    blobs: [],
  });
  const policy = { intervalMs: 5 * MIN, keep: 3 };

  it("drops the version the new one replaces when a checkpoint is recent", () => {
    const { keep, drop } = retain(v("new", 6 * MIN), [v("old", 5 * MIN), v("cp", 4 * MIN, "interval")], policy);
    expect(keep.map((x) => x.id)).toEqual(["new", "cp"]);
    expect(drop.map((x) => x.id)).toEqual(["old"]);
  });

  it("keeps it when the last checkpoint is an interval back, or there is none", () => {
    expect(retain(v("new", 11 * MIN), [v("old", 10 * MIN), v("cp", 4 * MIN, "interval")], policy).keep.map((x) => `${x.id}:${x.checkpoint}`)).toEqual([
      "new:null",
      "old:interval",
      "cp:interval",
    ]);
    expect(retain(v("new", 2), [v("old", 1)], policy).keep.map((x) => x.checkpoint)).toEqual([null, "interval"]);
  });

  it("never keeps more checkpoints than asked, oldest going first", () => {
    const older = [v("c4", 40, "interval"), v("c3", 30, "interval"), v("c2", 20, "session"), v("c1", 10, "interval")];
    const { keep, drop } = retain(v("new", 50), older, policy);
    expect(keep.map((x) => x.id)).toEqual(["new", "c4", "c3", "c2"]);
    expect(drop.map((x) => x.id)).toEqual(["c1"]);
  });

  it("counts shared pictures once", () => {
    const a = { ...v("a", 1), blobs: [["x", 1000], ["y", 500]] as [string, number][] };
    const b = { ...v("b", 2), blobs: [["x", 1000]] as [string, number][] };
    expect(storedChars([a, b])).toBe(10 + 10 + 1000 + 500);
  });
});

describe("surviving what goes wrong", () => {
  it("finds a version whose index update never happened (a crash between the two writes)", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("indexed"), {});
    const index = disk.records.get("index")!;
    clock.now += 1000;
    await store.save(doc("written, then crashed"), {});
    disk.records.set("index", index); // as if the crash came before the index was rewritten

    const next = setup(disk, "s2");
    const latest = await next.store.latest();
    expect(latest?.state.designs[0].name).toBe("written, then crashed");
    expect(names(next.store)).toEqual(["written, then crashed:session", "indexed"]);
  });

  it("rebuilds the list when the index is lost or cut short", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("one"), {});
    clock.now += 10 * MIN;
    await store.save(doc("two"), {});
    disk.records.set("index", '{"v":1,"versions":[{"id":"1b');
    const next = setup(disk, "s2");
    expect((await next.store.latest())?.state.designs[0].name).toBe("two");
    expect(next.store.versions().map((v) => v.name)).toEqual(["two", "one"]);
    disk.records.delete("index");
    const third = setup(disk, "s3");
    await third.store.open();
    expect(third.store.versions().map((v) => v.name)).toEqual(["two", "one"]);
  });

  it("falls back to the next older version when the newest is damaged", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("good"), {});
    clock.now += 10 * MIN;
    const head = await store.save(doc("bad"), {});
    const record = disk.records.get(`v-${head.id}`)!;
    disk.records.set(`v-${head.id}`, record.split('"bad"').join('"BAD"'));
    const latest = await store.latest();
    expect(latest?.state.designs[0].name).toBe("good");
    expect(latest?.skipped.map((v) => v.name)).toEqual(["bad"]);
    // A version cut short is not a version at all.
    disk.records.set(`v-${head.id}`, record.slice(0, 80));
    expect((await setup(disk, "s2").store.latest())?.state.designs[0].name).toBe("good");
  });

  it("does not hand back a version with a damaged or missing picture", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("old", ["AAAA"]), {});
    clock.now += 10 * MIN;
    const head = await store.save(doc("new", ["BBBB"]), {});
    const [blob] = head.blobs[0];
    const key = blobKeys(disk).find((k) => disk.records.get(k) === picture("BBBB"))!;
    disk.records.set(key, picture("BBBB").slice(0, 500));
    await expect(store.read(head.id)).rejects.toThrow(/damaged/);
    expect((await store.latest())?.state.designs[0].name).toBe("old");
    disk.records.delete(key);
    await expect(store.read(head.id)).rejects.toThrow(/missing/);
    expect(blob).toBeTruthy();
  });

  it("leaves no half-saved version when a write fails, and saves again when it can", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("saved"), {});
    disk.failing = "error";
    clock.now += 1000;
    await expect(store.save(doc("lost"), {})).rejects.toBeInstanceOf(AutosaveError);
    expect(names(store)).toEqual(["saved"]);
    disk.failing = null;
    clock.now += 1000;
    await store.save(doc("saved again"), {});
    expect(store.versions()[0].name).toBe("saved again");
    expect((await store.latest())?.state.designs[0].name).toBe("saved again");
  });

  it("makes room on a full disk by giving up old automatic versions", async () => {
    const { store, disk, clock } = setup();
    const policy = { intervalMs: MIN, keep: 10 };
    for (let i = 0; i < 4; i += 1) {
      await store.save(doc(`v${i}`, [`P${i}xx`]), {}, policy);
      clock.now += 2 * MIN;
    }
    expect(blobKeys(disk)).toHaveLength(4);
    // Full until something is deleted.
    const put = disk.put.bind(disk);
    let room = false;
    disk.put = async (key, text) => {
      if (!room && key.startsWith("b-")) {
        disk.failing = "full";
        try {
          return await put(key, text);
        } finally {
          disk.failing = null;
        }
      }
      return put(key, text);
    };
    const del = disk.delete.bind(disk);
    disk.delete = async (key) => {
      room = true;
      return del(key);
    };
    await store.save(doc("new", ["NEWx"]), {}, policy);
    expect(names(store)).toEqual(["new", "v3:interval"]);
    expect((await store.latest())?.state.designs[0].name).toBe("new");
  });

  it("says the disk is full when nothing can be given up", async () => {
    const { store, disk } = setup();
    disk.failing = "full";
    const error = await store.save(doc("x"), {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AutosaveError);
    expect((error as AutosaveError).reason).toBe("full");
  });

  it("saves at the last moment with one write, which the next start adopts as the newest version", async () => {
    const { store, disk, clock } = setup();
    await store.save(doc("before"), {});
    const writes = disk.writes.length;
    clock.now += 500;
    expect(store.saveLast(doc("at the last moment"), { revision: 77 })).toBe(true);
    await Promise.resolve();
    // One record: the version. No picture, no index.
    expect(disk.writes.slice(writes).map((k) => k.slice(0, 2))).toEqual(["v-"]);

    const next = setup(disk, "s2");
    const latest = await next.store.latest();
    expect(latest?.state.designs[0].name).toBe("at the last moment");
    expect(latest?.meta.revision).toBe(77);
    // The next session's saves keep it as how the last one ended, and drop the step before it.
    next.clock.now = clock.now + 5000;
    await next.store.save(doc("next day"), {});
    expect(names(next.store)).toEqual(["next day", "at the last moment:session"]);
  });

  it("does not try a last-moment save when a picture is not on the disk yet", async () => {
    const { store, disk } = setup();
    await store.save(doc("before", ["AAAA"]), {});
    const writes = disk.writes.length;
    expect(store.saveLast(doc("new picture", ["AAAA", "ZZZZ"]), {})).toBe(false);
    expect(disk.writes.length).toBe(writes);
  });

  it("clears everything", async () => {
    const { store, disk } = setup();
    await store.save(doc("x"), {});
    await store.clear();
    expect(store.versions()).toEqual([]);
    expect([...disk.records.keys()]).toEqual(["index"]);
    expect(await store.latest()).toBeNull();
  });

  it("runs saves one after another, never interleaved", async () => {
    const { store, clock } = setup();
    const saves = ["a", "b", "c"].map((name, i) => {
      clock.now += i;
      return store.save(doc(name), {});
    });
    await Promise.all(saves);
    expect(store.versions()[0].name).toBe("c");
    expect((await store.latest())?.state.designs[0].name).toBe("c");
  });
});
