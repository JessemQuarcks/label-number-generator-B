import { afterEach, describe, expect, it, vi } from "vitest";
import { createPool } from "./pool";
import type { WorkerLike } from "./pool";
import { isCancelled } from "./cancel";

/**
 * jsdom has no Web Worker, so the pool is driven here with stand-ins the
 * test controls: each records what it was sent and answers when told to.
 */
class FakeWorker implements WorkerLike {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  sent: { id?: number; kind?: string; payload?: unknown; cancel?: number }[] = [];
  terminated = false;
  postMessage(message: unknown) {
    this.sent.push(message as FakeWorker["sent"][number]);
  }
  terminate() {
    this.terminated = true;
  }
  say(data: unknown) {
    this.onmessage?.({ data });
  }
  ready() {
    this.say({ ready: true });
  }
  /** The jobs it was given, in order (not the cancel requests). */
  get jobs() {
    return this.sent.filter((m) => m.kind !== undefined);
  }
  get current() {
    return this.jobs[this.jobs.length - 1];
  }
}

const setup = (size = 2, opts: { spawn?: () => WorkerLike | null; graceMs?: number } = {}) => {
  const workers: FakeWorker[] = [];
  const inline = vi.fn(async (kind: string, payload: unknown) => ({ inline: kind, payload }));
  const pool = createPool({
    size,
    graceMs: opts.graceMs ?? 20,
    idleMs: 1000,
    inline,
    spawn:
      opts.spawn ??
      (() => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      }),
  });
  return { pool, workers, inline };
};

const settled = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

afterEach(() => vi.useRealTimers());

describe("the pixel job pool", () => {
  it("waits for the first worker to load, then sends it the job and returns its answer", async () => {
    const { pool, workers } = setup();
    const job = pool.run("render", { n: 1 });
    expect(workers).toHaveLength(1);
    expect(workers[0].jobs).toHaveLength(0);
    workers[0].ready();
    expect(workers[0].current).toMatchObject({ kind: "render", payload: { n: 1 } });
    workers[0].say({ id: workers[0].current.id, result: "pixels" });
    await expect(job).resolves.toBe("pixels");
    pool.dispose();
  });

  it("starts a second worker for a second job rather than queueing behind the first", async () => {
    const { pool, workers } = setup(2);
    const a = pool.run("render", "a");
    workers[0].ready();
    const b = pool.run("render", "b");
    expect(workers).toHaveLength(2);
    workers[1].ready();
    expect(workers[1].current.payload).toBe("b");
    workers[1].say({ id: workers[1].current.id, result: "B" });
    workers[0].say({ id: workers[0].current.id, result: "A" });
    await expect(Promise.all([a, b])).resolves.toEqual(["A", "B"]);
    expect(pool.stats().workers).toBe(2);
    pool.dispose();
  });

  it("never starts more workers than its size, and serves a live preview before anything else waiting", async () => {
    const { pool, workers } = setup(1);
    const first = pool.run("render", "first");
    workers[0].ready();
    const background = pool.run("render", "background", { priority: "background" });
    const user = pool.run("render", "user");
    const preview = pool.run("render", "preview", { priority: "interactive" });
    expect(workers).toHaveLength(1);
    const order: unknown[] = [];
    for (let i = 0; i < 4; i += 1) {
      const cur = workers[0].current;
      order.push(cur.payload);
      workers[0].say({ id: cur.id, result: cur.payload });
    }
    expect(order).toEqual(["first", "preview", "user", "background"]);
    await Promise.all([first, background, user, preview]);
    pool.dispose();
  });

  it("keeps a worker free of background work, so a preview can always start at once", async () => {
    const { pool, workers } = setup(2);
    void pool.run("render", "bg1", { priority: "background" }).catch(() => {});
    workers[0].ready();
    void pool.run("render", "bg2", { priority: "background" }).catch(() => {});
    // The second background job waits for the first: no second worker for it.
    expect(workers).toHaveLength(1);
    const preview = pool.run("render", "preview", { priority: "interactive" });
    expect(workers).toHaveLength(2);
    workers[1].ready();
    expect(workers[1].current.payload).toBe("preview");
    workers[1].say({ id: workers[1].current.id, result: "ok" });
    await expect(preview).resolves.toBe("ok");
    // Still only one background job running.
    expect(workers[1].jobs).toHaveLength(1);
    pool.dispose();
  });

  it("reports progress while a job runs", async () => {
    const { pool, workers } = setup();
    const seen: number[] = [];
    const job = pool.run("render", null, { onProgress: (f) => seen.push(f) });
    workers[0].ready();
    const id = workers[0].current.id;
    workers[0].say({ id, progress: 0.25 });
    workers[0].say({ id, progress: 0.75 });
    workers[0].say({ id, result: 1 });
    await job;
    expect(seen).toEqual([0.25, 0.75]);
    pool.dispose();
  });

  it("drops a queued job that is cancelled, without ever starting it", async () => {
    const { pool, workers } = setup(1);
    const first = pool.run("render", "first");
    workers[0].ready();
    const stop = new AbortController();
    const second = pool.run("render", "second", { signal: stop.signal });
    stop.abort();
    await expect(second).rejects.toSatisfy(isCancelled);
    workers[0].say({ id: workers[0].current.id, result: "done" });
    await first;
    expect(workers[0].jobs.map((j) => j.payload)).toEqual(["first"]);
    pool.dispose();
  });

  it("rejects at once when the signal is already aborted", async () => {
    const { pool, workers } = setup();
    const stop = new AbortController();
    stop.abort();
    await expect(pool.run("render", null, { signal: stop.signal })).rejects.toSatisfy(isCancelled);
    expect(workers).toHaveLength(0);
    pool.dispose();
  });

  it("asks a running job to stop, and keeps the worker when it does", async () => {
    const { pool, workers } = setup(1, { graceMs: 1000 });
    const stop = new AbortController();
    const seen: number[] = [];
    const job = pool.run("render", "slow", { signal: stop.signal, onProgress: (f) => seen.push(f) });
    workers[0].ready();
    const id = workers[0].current.id;
    stop.abort();
    await expect(job).rejects.toSatisfy(isCancelled);
    expect(workers[0].sent).toContainEqual({ cancel: id });
    // Nothing more is heard from a cancelled job.
    workers[0].say({ id, progress: 0.9 });
    expect(seen).toEqual([]);
    // The worker is busy until it answers; then it takes the next job.
    const next = pool.run("render", "next");
    expect(workers[0].jobs).toHaveLength(1);
    workers[0].say({ id, cancelled: true });
    expect(workers[0].current.payload).toBe("next");
    expect(workers[0].terminated).toBe(false);
    workers[0].say({ id: workers[0].current.id, result: "ok" });
    await expect(next).resolves.toBe("ok");
    pool.dispose();
  });

  it("terminates a worker whose cancelled job doesn't stop, and starts another for the next job", async () => {
    const { pool, workers } = setup(1, { graceMs: 10 });
    const stop = new AbortController();
    const job = pool.run("render", "stuck", { signal: stop.signal });
    workers[0].ready();
    stop.abort();
    await expect(job).rejects.toSatisfy(isCancelled);
    const next = pool.run("render", "next");
    await new Promise((r) => setTimeout(r, 40));
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    workers[1].ready();
    expect(workers[1].current.payload).toBe("next");
    workers[1].say({ id: workers[1].current.id, result: "ok" });
    await expect(next).resolves.toBe("ok");
    pool.dispose();
  });

  it("passes a job's failure on as an error", async () => {
    const { pool, workers } = setup();
    const job = pool.run("render", null);
    workers[0].ready();
    workers[0].say({ id: workers[0].current.id, error: "bad pixels" });
    await expect(job).rejects.toThrow("bad pixels");
    pool.dispose();
  });

  it("rejects the job of a worker that crashes, and carries on with a new one", async () => {
    const { pool, workers } = setup(1);
    const job = pool.run("render", "big");
    workers[0].ready();
    workers[0].onerror?.({ message: "out of memory" });
    await expect(job).rejects.toThrow(/out of memory/);
    const next = pool.run("render", "next");
    expect(workers).toHaveLength(2);
    workers[1].ready();
    workers[1].say({ id: workers[1].current.id, result: "ok" });
    await expect(next).resolves.toBe("ok");
    pool.dispose();
  });

  it("runs everything on the calling thread where no worker can start", async () => {
    const { pool, inline } = setup(2, { spawn: () => null });
    await expect(pool.run("render", { n: 1 })).resolves.toEqual({ inline: "render", payload: { n: 1 } });
    expect(inline).toHaveBeenCalledTimes(1);
    expect(pool.mode()).toBe("inline");
  });

  it("falls back to the calling thread, losing nothing, when the first worker fails to load", async () => {
    const { pool, workers, inline } = setup(2);
    const a = pool.run("render", "a");
    const b = pool.run("render", "b");
    workers[0].onerror?.({ message: "blocked" });
    await expect(Promise.all([a, b])).resolves.toEqual([
      { inline: "render", payload: "a" },
      { inline: "render", payload: "b" },
    ]);
    expect(inline).toHaveBeenCalledTimes(2);
    expect(workers[0].terminated).toBe(true);
    // And from then on.
    await pool.run("render", "c");
    expect(workers).toHaveLength(1);
  });

  it("on the calling thread: one job at a time, with progress, and cancellation between steps", async () => {
    const steps: string[] = [];
    const pool = createPool({
      size: 1,
      spawn: () => null,
      inline: async (kind, _payload, ctx) => {
        steps.push(`${kind} start`);
        ctx.progress(0.5);
        await ctx.checkpoint();
        steps.push(`${kind} end`);
        return kind;
      },
    });
    const seen: number[] = [];
    const stop = new AbortController();
    const a = pool.run("a", null, { onProgress: (f) => seen.push(f) });
    const b = pool.run("b", null, { signal: stop.signal });
    const c = pool.run("c", null);
    stop.abort();
    await expect(b).rejects.toSatisfy(isCancelled);
    await expect(a).resolves.toBe("a");
    await expect(c).resolves.toBe("c");
    await settled();
    // b never started; a finished before c began.
    expect(steps).toEqual(["a start", "a end", "c start", "c end"]);
    expect(seen).toEqual([0.5]);
  });

  it("lets spare workers go when they have been idle, and keeps one", async () => {
    vi.useFakeTimers();
    const { pool, workers } = setup(2);
    const a = pool.run("render", "a");
    workers[0].ready();
    const b = pool.run("render", "b");
    workers[1].ready();
    workers[0].say({ id: workers[0].current.id, result: 1 });
    workers[1].say({ id: workers[1].current.id, result: 2 });
    await Promise.all([a, b]);
    vi.advanceTimersByTime(1500);
    expect(workers.filter((w) => w.terminated)).toHaveLength(1);
    expect(pool.stats().workers).toBe(1);
    pool.dispose();
  });
});
