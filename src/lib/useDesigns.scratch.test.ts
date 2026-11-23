import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDesigns } from "./useDesigns";
import type { DiskBackend } from "./scratch/store";
import { ScratchStore } from "./scratch/store";
import { STORAGE_KEY } from "./storage";
import type { ImageElement } from "../types";

/**
 * Undo history on a scratch disk, end to end through useDesigns: old steps
 * move their pictures out of memory, and undo/redo read them back.
 */

const pic = (c: string) => `data:image/png;base64,${c.repeat(50_000)}`;
const [A, B, C, D] = ["A", "B", "C", "D"].map(pic);

const memoryDisk = () => {
  const data = new Map<string, string>();
  const disk: DiskBackend & { data: Map<string, string>; reads: number } = {
    id: "disk",
    data,
    reads: 0,
    async put(key, text) {
      data.set(key, text);
    },
    async get(key) {
      disk.reads++;
      const t = data.get(key);
      if (t === undefined) throw new Error("gone");
      return t;
    },
    async delete(key) {
      data.delete(key);
    },
  };
  return disk;
};

/** Let edits settle (no coalescing), the pager run, and its writes finish. */
const settle = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
};

const setup = async (keepRecent = 1) => {
  const disk = memoryDisk();
  const store = new ScratchStore();
  store.configure(["disk"], [disk], keepRecent);
  const hook = renderHook(() => useDesigns(store));
  let id = "";
  act(() => {
    id = hook.result.current.addElement("image", { src: A } as Partial<ImageElement>)!;
  });
  await settle();
  for (const src of [B, C, D]) {
    act(() => hook.result.current.patchElement(id, { src } as Partial<ImageElement>));
    await settle();
  }
  const src = () => (hook.result.current.activeDesign.elements.find((e) => e.id === id) as ImageElement | undefined)?.src;
  return { hook, disk, store, src };
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("undo history on a scratch disk", () => {
  it("moves old steps' pictures out of memory, keeping the most recent in memory", async () => {
    const { hook, disk, src } = await setup(1);
    expect(src()).toBe(D);
    // Steps holding A and B are on the disk; the newest step (C) stays in memory.
    expect([...disk.data.values()].sort()).toEqual([A, B]);
    const mem = hook.result.current.historyMemory();
    expect(mem).toMatchObject({ undo: 4, redo: 0, pagedSteps: 2, inMemoryChars: C.length });
    expect(mem.pagedChars).toBe(A.length + B.length);
  });

  it("undoes and redoes through paged steps, reading pictures back", async () => {
    const { hook, disk, src } = await setup(1);
    const undo = async () => {
      act(() => hook.result.current.undo());
      await settle();
    };
    const redo = async () => {
      act(() => hook.result.current.redo());
      await settle();
    };

    await undo();
    expect(src()).toBe(C); // in memory: instant
    expect(disk.reads).toBe(0);
    await undo();
    expect(src()).toBe(B); // read back from the disk
    expect(disk.reads).toBeGreaterThan(0);
    await undo();
    expect(src()).toBe(A);
    await undo();
    expect(src()).toBeUndefined(); // before the image was added

    // Redo steps are paged too, and come back the same way.
    for (const want of [A, B, C, D]) {
      await redo();
      expect(src()).toBe(want);
    }
  });

  it("never saves scratch tokens with the designs", async () => {
    const { hook } = await setup(1);
    act(() => hook.result.current.undo());
    await settle();
    act(() => hook.result.current.undo());
    await settle();
    expect(localStorage.getItem(STORAGE_KEY)).not.toContain("\u0000scratch:");
  });

  it("clearing the history deletes its scratch files", async () => {
    const { hook, disk } = await setup(1);
    expect(disk.data.size).toBe(2);
    act(() => hook.result.current.clearHistory());
    await settle();
    expect(disk.data.size).toBe(0);
    expect(hook.result.current.canUndo).toBe(false);
    expect(hook.result.current.historyMemory()).toMatchObject({ undo: 0, pagedSteps: 0, inMemoryChars: 0 });
  });

  it("keeps everything in memory with no scratch disk switched on", async () => {
    const disk = memoryDisk();
    const store = new ScratchStore();
    store.configure([], [disk]);
    const hook = renderHook(() => useDesigns(store));
    let id = "";
    act(() => {
      id = hook.result.current.addElement("image", { src: A } as Partial<ImageElement>)!;
    });
    await settle();
    act(() => hook.result.current.patchElement(id, { src: B } as Partial<ImageElement>));
    await settle();
    expect(disk.data.size).toBe(0);
    expect(hook.result.current.historyMemory().inMemoryChars).toBe(A.length);
  });

  it("reports a step that can't be read back, and leaves it to try again", async () => {
    const { hook, disk, store, src } = await setup(1);
    const errors: string[] = [];
    store.onError((m) => errors.push(m));
    act(() => hook.result.current.undo());
    await settle();
    disk.data.clear(); // e.g. the AI server holding it restarted
    act(() => hook.result.current.undo());
    await settle();
    expect(src()).toBe(C);
    expect(errors[0]).toMatch(/Couldn't read that undo step back/);
    expect(hook.result.current.canUndo).toBe(true);
  });
});
