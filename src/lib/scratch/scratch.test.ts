import { describe, expect, it, vi } from "vitest";
import type { PageStore } from "./pager";
import { fingerprint, heavyStrings, HistoryPager, isToken, mapStrings, pageIn, tokenRefs } from "./pager";
import type { DiskBackend } from "./store";
import { ScratchFullError, ScratchStore, ServerDisk, ServerScratchApi } from "./store";

const big = (ch: string, n = 40_000) => `data:image/png;base64,${ch.repeat(n)}`;

/** An in-memory PageStore that counts what it holds. */
const memoryStore = (capacity = Infinity) => {
  const blobs = new Map<string, string>();
  let n = 0;
  const store: PageStore & { blobs: Map<string, string>; puts: number } = {
    blobs,
    puts: 0,
    async put(text) {
      if (blobs.size >= capacity) return null;
      store.puts++;
      const ref = `r${++n}`;
      blobs.set(ref, text);
      return ref;
    },
    async get(ref) {
      const t = blobs.get(ref);
      if (t === undefined) throw new Error(`missing ${ref}`);
      return t;
    },
    async delete(ref) {
      blobs.delete(ref);
    },
  };
  return store;
};

interface Snap {
  designs: { elements: { id: string; src: string }[] }[];
}
const snap = (...srcs: string[]): Snap => ({ designs: [{ elements: srcs.map((src, i) => ({ id: `e${i}`, src })) }] });

/** Undo/redo stacks plus a current state, as useDesigns keeps them. */
const history = (past: Snap[], live: Snap, future: Snap[] = []) => {
  const h = {
    past,
    future,
    live,
    stacks: {
      live: () => h.live.designs,
      stacks: () => [h.past, h.future],
      replace: (from: Snap, to: Snap) => {
        h.past = h.past.map((s) => (s === from ? to : s));
        h.future = h.future.map((s) => (s === from ? to : s));
      },
    },
  };
  return h;
};

describe("pager helpers", () => {
  it("finds only large strings, and maps them without copying untouched branches", () => {
    const a = big("A");
    const value = { keep: { small: "x" }, list: [a, "y"] };
    expect([...heavyStrings(value)]).toEqual([a]);
    const out = mapStrings(value, (s) => (s === a ? "T" : undefined));
    expect(out.list).toEqual(["T", "y"]);
    expect(out.keep).toBe(value.keep);
    expect(mapStrings(value, () => undefined)).toBe(value);
  });

  it("fingerprints by content", () => {
    expect(fingerprint(big("A"))).toBe(fingerprint(big("A")));
    expect(fingerprint(big("A"))).not.toBe(fingerprint(big("B")));
    expect(fingerprint("ab")).not.toBe(fingerprint("ba"));
  });
});

describe("HistoryPager", () => {
  it("pages out old steps, keeps recent ones and live data in memory, and reads them back", async () => {
    const [A, B, C, D] = ["A", "B", "C", "D"].map((c) => big(c));
    const h = history([snap(A), snap(B), snap(C)], snap(D));
    const store = memoryStore();
    const pager = new HistoryPager<Snap>();
    await pager.run(h.stacks, store, { keepRecent: 1, page: true });

    // The two oldest steps are on the scratch store; the newest stays as it was.
    expect(isToken(h.past[0].designs[0].elements[0].src)).toBe(true);
    expect(isToken(h.past[1].designs[0].elements[0].src)).toBe(true);
    expect(h.past[2].designs[0].elements[0].src).toBe(C);
    expect(store.blobs.size).toBe(2);
    expect(pager.memory(h.stacks)).toEqual({ pagedSteps: 2, pagedChars: A.length + B.length, inMemoryChars: C.length });

    expect((await pageIn(h.past[0], store)).designs[0].elements[0].src).toBe(A);
  });

  it("never pages data the current state still uses", async () => {
    const A = big("A");
    const h = history([snap(A), snap(A)], snap(A));
    const store = memoryStore();
    await new HistoryPager<Snap>().run(h.stacks, store, { keepRecent: 0, page: true });
    expect(store.puts).toBe(0);
  });

  it("writes the same picture once, even across passes", async () => {
    const [A, B] = [big("A"), big("B")];
    const h = history([snap(A), snap(A)], snap(B));
    const store = memoryStore();
    const pager = new HistoryPager<Snap>();
    await pager.run(h.stacks, store, { keepRecent: 1, page: true });
    expect(store.puts).toBe(1);
    // A new edit pushes the second step out of the recent window.
    h.past = [...h.past, snap(B)];
    await pager.run(h.stacks, store, { keepRecent: 1, page: true });
    expect(store.puts).toBe(1);
    expect(tokenRefs(h.past[0])).toEqual(tokenRefs(h.past[1]));
  });

  it("deletes scratch data once no step refers to it, even with every disk switched off", async () => {
    const [A, B] = [big("A"), big("B")];
    const h = history([snap(A), snap(B)], snap(big("C")));
    const store = memoryStore();
    const pager = new HistoryPager<Snap>();
    await pager.run(h.stacks, store, { keepRecent: 0, page: true });
    expect(store.blobs.size).toBe(2);
    h.past = h.past.slice(1); // trimmed past the history limit
    await pager.run(h.stacks, store, { keepRecent: 0, page: false });
    expect(store.blobs.size).toBe(1);
    expect(pager.pagedChars()).toBe(B.length);
    h.past = [];
    await pager.run(h.stacks, store, { keepRecent: 0, page: false });
    expect(store.blobs.size).toBe(0);
  });

  it("leaves steps in memory when every disk is full", async () => {
    const h = history([snap(big("A")), snap(big("B"))], snap(big("C")));
    const store = memoryStore(1);
    await new HistoryPager<Snap>().run(h.stacks, store, { keepRecent: 0, page: true });
    expect(isToken(h.past[0].designs[0].elements[0].src)).toBe(true);
    expect(isToken(h.past[1].designs[0].elements[0].src)).toBe(false);
  });

  it("drops the paged copy of a step undone while it was being written", async () => {
    const A = big("A");
    const h = history([snap(A)], snap(big("C")));
    const store = memoryStore();
    const put = store.put.bind(store);
    store.put = async (text) => {
      h.past = []; // the user undid this step meanwhile
      return put(text);
    };
    await new HistoryPager<Snap>().run(h.stacks, store, { keepRecent: 0, page: true });
    expect(h.past).toEqual([]);
    expect(store.blobs.size).toBe(0); // collected in the same pass
  });
});

/* -------------------------------------------------------------------- store */

const disk = (id: string, opts: { full?: boolean; fail?: boolean } = {}) => {
  const data = new Map<string, string>();
  const backend: DiskBackend & { data: Map<string, string>; full: boolean } = {
    id,
    data,
    full: !!opts.full,
    async put(key, text) {
      if (backend.full) throw new ScratchFullError();
      if (opts.fail) throw new Error("offline");
      data.set(key, text);
    },
    async get(key) {
      return data.get(key)!;
    },
    async delete(key) {
      data.delete(key);
    },
  };
  return backend;
};

describe("ScratchStore", () => {
  it("fills disks in order and moves on when one is full", async () => {
    const a = disk("a", { full: true });
    const b = disk("b");
    const store = new ScratchStore();
    store.configure(["a", "b"], [a, b]);
    const ref = await store.put("hello");
    expect(ref).not.toBeNull();
    expect(b.data.size).toBe(1);
    expect(store.problem("a")).toBe("full");
    expect(store.usage()).toEqual({ b: 5 });
    expect(await store.get(ref!)).toBe("hello");
  });

  it("skips a full disk until it is reconfigured, then tries it again", async () => {
    const a = disk("a", { full: true });
    const b = disk("b");
    const store = new ScratchStore();
    store.configure(["a", "b"], [a, b]);
    await store.put("one");
    a.full = false;
    await store.put("two");
    expect(a.data.size).toBe(0);
    store.configure(["a", "b"], [a, b]); // Refresh
    await store.put("three");
    expect(a.data.size).toBe(1);
  });

  it("returns null when no disk takes the data", async () => {
    const store = new ScratchStore();
    store.configure(["a", "b"], [disk("a", { full: true }), disk("b", { fail: true })]);
    expect(await store.put("x")).toBeNull();
    expect(store.problem("b")).toBe("error");
  });

  it("can still read and delete from a disk that was switched off", async () => {
    const a = disk("a");
    const store = new ScratchStore();
    store.configure(["a"], [a]);
    const ref = (await store.put("kept"))!;
    store.configure([], []);
    expect(store.canWrite()).toBe(false);
    expect(await store.get(ref)).toBe("kept");
    await store.delete(ref);
    expect(a.data.size).toBe(0);
  });

  it("ignores disks it has no backend for", () => {
    const store = new ScratchStore();
    store.configure(["gone", "a"], [disk("a")]);
    expect(store.active()).toEqual(["a"]);
  });
});

describe("server scratch API", () => {
  const response = (status: number, body: unknown) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

  it("puts to the chosen disk and maps 507 to ScratchFullError", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(200, { key: "k", disk: "/d", size: 1 }))
      .mockResolvedValueOnce(response(507, { error: { code: "disk_full", message: "scratch disk /d is full" } }));
    const api = new ServerScratchApi("127.0.0.1:8765", fetcher as unknown as typeof fetch);
    const d = new ServerDisk("/mnt/d/scratch dir", api);
    await d.put("k", "x");
    expect(fetcher.mock.calls[0][0]).toBe("http://127.0.0.1:8765/api/scratch/blobs/k?disk=%2Fmnt%2Fd%2Fscratch%20dir");
    expect(fetcher.mock.calls[0][1].method).toBe("PUT");
    await expect(d.put("k", "x")).rejects.toBeInstanceOf(ScratchFullError);
  });

  it("explains when the AI server predates scratch disks", async () => {
    const old = vi.fn().mockResolvedValue(response(404, { error: { code: "not_found", message: "Not Found" } }));
    await expect(new ServerScratchApi("localhost:8765", old as unknown as typeof fetch).disks()).rejects.toThrow(/no memory or scratch-disk support/);
    const odd = vi.fn().mockResolvedValue(response(200, {}));
    await expect(new ServerScratchApi("localhost:8765", odd as unknown as typeof fetch).system()).rejects.toThrow(/Update ai-server/);
  });

  it("surfaces the server's error message", async () => {
    const fetcher = vi.fn().mockResolvedValue(response(400, { error: { code: "bad_request", message: "can't write scratch files to /x" } }));
    const api = new ServerScratchApi("http://localhost:8765", fetcher as unknown as typeof fetch);
    await expect(api.configure({ enabled: ["/x"], custom: [], reserveBytes: 0 })).rejects.toThrow("can't write scratch files to /x");
  });
});
