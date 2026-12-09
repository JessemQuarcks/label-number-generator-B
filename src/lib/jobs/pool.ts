/**
 * A pool of Web Workers for pixel jobs.
 *
 * One worker in a queue is not enough for an editor: a slow smart-filter
 * render would hold up the preview of the dialog that is open, and a render
 * nobody wants any more (the slider moved on, the dialog closed) would still
 * run to the end. So:
 *
 *  - several workers, started as they are needed and let go when idle;
 *  - priorities — what the user is dragging right now goes first, and
 *    background work never takes the last free worker;
 *  - cancellation — a queued job is simply dropped; a running one is asked
 *    to stop at its next pause and, if it doesn't soon, its worker is
 *    terminated and replaced;
 *  - progress — a worker reports while it computes.
 *
 * Where workers can't run at all (tests, very old engines) jobs run on the
 * calling thread, one at a time after a yield, with the same pixels, the
 * same progress and the same cancellation between steps.
 *
 * The pool knows nothing about pixels: messages are `{ id, kind, payload }`
 * in and `{ id, progress }`, `{ id, result }`, `{ id, error }` or
 * `{ id, cancelled }` out; `{ cancel: id }` asks a job to stop. A worker
 * says `{ ready: true }` once its code has loaded.
 */
import { JobCancelled } from "./cancel";

/** What the user is waiting on, in the order it is served. */
export type Priority = "interactive" | "user" | "background";

export interface JobOptions {
  /** Abort to cancel the job; its promise then rejects with an AbortError. */
  signal?: AbortSignal;
  /** "interactive": a live preview. "user" (default): something just asked for. "background": upkeep, such as re-rendering smart filters. */
  priority?: Priority;
  /** Hears how far along the job is, 0…1. */
  onProgress?: (fraction: number) => void;
  /** Buffers in the payload to hand over rather than copy. The caller can't use them afterwards. */
  transfer?: Transferable[];
}

/** The part of a Worker the pool uses (tests supply their own). */
export interface WorkerLike {
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
  terminate: () => void;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
}

/** What a job run on the calling thread is given (see tasks.ts). */
export interface InlineContext {
  progress: (fraction: number) => void;
  checkpoint: () => Promise<void>;
}

export interface PoolConfig {
  /** Start a worker, or null where there are none. */
  spawn: () => WorkerLike | null;
  /** Run a job on the calling thread. */
  inline: (kind: string, payload: unknown, ctx: InlineContext) => Promise<unknown>;
  /** Most workers at once. */
  size: number;
  /** How long a cancelled job may keep its worker before the worker is terminated (ms). */
  graceMs?: number;
  /** How long a spare worker waits for more work before it is let go (ms). */
  idleMs?: number;
}

const RANK: Record<Priority, number> = { interactive: 0, user: 1, background: 2 };

interface Entry {
  id: number;
  kind: string;
  payload: unknown;
  opts: JobOptions;
  rank: number;
  state: "queued" | "running" | "cancelled" | "done";
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  unlisten: () => void;
}

interface Slot {
  worker: WorkerLike;
  ready: boolean;
  job: Entry | null;
  killTimer?: ReturnType<typeof setTimeout>;
  idleTimer?: ReturnType<typeof setTimeout>;
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

export const createPool = (config: PoolConfig) => {
  const graceMs = config.graceMs ?? 300;
  const idleMs = config.idleMs ?? 30000;
  let size = Math.max(1, Math.floor(config.size));
  /** "unknown" until the first worker has loaded — or failed to, which settles it on "inline" for good. */
  let mode: "unknown" | "workers" | "inline" = "unknown";
  let nextId = 1;
  const slots: Slot[] = [];
  const queue: Entry[] = [];
  let inlineChain: Promise<void> = Promise.resolve();

  const settle = (entry: Entry) => {
    entry.unlisten();
    entry.state = "done";
  };

  /* ---------- on the calling thread ---------- */

  const runInline = (entry: Entry) => {
    entry.state = "running";
    inlineChain = inlineChain.then(async () => {
      // Yield first, so the UI paints before a long job starts.
      await tick();
      if (entry.state !== "running") return;
      const ctx: InlineContext = {
        progress: (f) => {
          if (entry.state === "running") entry.opts.onProgress?.(f);
        },
        checkpoint: async () => {
          await tick();
          if (entry.state !== "running") throw new JobCancelled();
        },
      };
      try {
        const result = await config.inline(entry.kind, entry.payload, ctx);
        if (entry.state !== "running") return;
        settle(entry);
        entry.resolve(result);
      } catch (error) {
        if (entry.state !== "running") return;
        settle(entry);
        entry.reject(asError(error));
      }
    });
  };

  const goInline = () => {
    mode = "inline";
    for (const entry of queue.splice(0)) runInline(entry);
  };

  /* ---------- workers ---------- */

  const drop = (slot: Slot) => {
    clearTimeout(slot.killTimer);
    clearTimeout(slot.idleTimer);
    const i = slots.indexOf(slot);
    if (i >= 0) slots.splice(i, 1);
    slot.worker.onmessage = null;
    slot.worker.onerror = null;
    try {
      slot.worker.terminate();
    } catch {
      // Already gone.
    }
  };

  const rest = (slot: Slot) => {
    clearTimeout(slot.idleTimer);
    // Keep one worker warm (its code is loaded and compiled); let the spares go.
    slot.idleTimer = setTimeout(() => {
      if (!slot.job && slots.length > 1) drop(slot);
    }, idleMs);
  };

  const finish = (slot: Slot, outcome: { result?: unknown; error?: string; cancelled?: boolean }) => {
    const entry = slot.job;
    slot.job = null;
    clearTimeout(slot.killTimer);
    slot.killTimer = undefined;
    if (entry && entry.state === "running") {
      settle(entry);
      if (outcome.cancelled) entry.reject(new JobCancelled());
      else if (outcome.error !== undefined) entry.reject(new Error(outcome.error || "The job failed."));
      else entry.resolve(outcome.result);
    }
    rest(slot);
    pump();
  };

  const onMessage = (slot: Slot, data: unknown) => {
    const m = data as { ready?: boolean; id?: number; progress?: number; result?: unknown; error?: string; cancelled?: boolean } | null;
    if (!m) return;
    if (m.ready) {
      slot.ready = true;
      mode = "workers";
      rest(slot);
      pump();
      return;
    }
    const entry = slot.job;
    if (!entry || entry.id !== m.id) return;
    if (typeof m.progress === "number") {
      if (entry.state === "running") entry.opts.onProgress?.(m.progress);
      return;
    }
    finish(slot, m);
  };

  const onError = (slot: Slot, error: unknown) => {
    const entry = slot.job;
    const wasReady = slot.ready;
    slot.job = null;
    drop(slot);
    if (!wasReady) {
      // The worker's code never loaded. The first time, that means workers don't work here at all.
      if (mode === "unknown") return goInline();
      size = Math.max(1, slots.length);
      return pump();
    }
    if (entry && entry.state === "running") {
      settle(entry);
      const detail = (error as { message?: string } | null)?.message;
      entry.reject(new Error(detail ? `The render stopped: ${detail}` : "The render stopped unexpectedly — the picture may be too large for the memory available."));
    }
    pump();
  };

  const start = (): Slot | null => {
    let worker: WorkerLike | null = null;
    try {
      worker = config.spawn();
    } catch {
      worker = null;
    }
    if (!worker) return null;
    const slot: Slot = { worker, ready: false, job: null };
    worker.onmessage = (e) => onMessage(slot, e.data);
    worker.onerror = (e) => onError(slot, e);
    slots.push(slot);
    return slot;
  };

  /** Background work never takes the last worker: a preview can always start at once. */
  const backgroundRoom = () => {
    const running = slots.filter((s) => s.job && s.job.state === "running" && s.job.rank === RANK.background).length;
    return running < Math.max(1, size - 1);
  };

  const takeNext = (): Entry | null => {
    let best = -1;
    for (let i = 0; i < queue.length; i += 1) {
      const e = queue[i];
      if (e.rank === RANK.background && !backgroundRoom()) continue;
      // The queue is in arrival order: the first of the best rank is the oldest of it.
      if (best < 0 || e.rank < queue[best].rank) best = i;
    }
    return best < 0 ? null : queue.splice(best, 1)[0];
  };

  const assign = (slot: Slot, entry: Entry) => {
    clearTimeout(slot.idleTimer);
    slot.job = entry;
    entry.state = "running";
    try {
      slot.worker.postMessage({ id: entry.id, kind: entry.kind, payload: entry.payload }, entry.opts.transfer ?? []);
    } catch (error) {
      // The payload can't be sent (something in it can't be cloned).
      slot.job = null;
      settle(entry);
      entry.reject(asError(error));
      rest(slot);
    }
  };

  function pump() {
    if (mode === "inline") {
      for (const entry of queue.splice(0)) runInline(entry);
      return;
    }
    for (const slot of slots) {
      if (!queue.length) return;
      if (!slot.ready || slot.job) continue;
      const entry = takeNext();
      if (!entry) break;
      assign(slot, entry);
    }
    if (!queue.length) return;
    // Work is waiting. Start another worker — one at a time, and only once the first has proved they load here.
    const starting = slots.some((s) => !s.ready);
    if (starting || slots.length >= size) return;
    if (mode === "unknown" && slots.length > 0) return;
    // Don't start one for work that isn't allowed a worker yet.
    if (queue.every((e) => e.rank === RANK.background) && !backgroundRoom() && slots.length > 0) return;
    if (!start() && slots.length === 0) goInline();
  }

  const cancel = (entry: Entry) => {
    if (entry.state === "queued") {
      const i = queue.indexOf(entry);
      if (i >= 0) queue.splice(i, 1);
    } else if (entry.state === "running") {
      const slot = slots.find((s) => s.job === entry);
      if (slot) {
        try {
          slot.worker.postMessage({ cancel: entry.id });
        } catch {
          // It will be terminated below.
        }
        // Still at it after the grace period: stop it the hard way, and start afresh when next needed.
        slot.killTimer = setTimeout(() => {
          if (slot.job !== entry) return;
          slot.job = null;
          drop(slot);
          pump();
        }, graceMs);
      }
    } else return;
    entry.unlisten();
    entry.state = "cancelled";
    entry.reject(new JobCancelled());
  };

  const run = (kind: string, payload: unknown, opts: JobOptions = {}): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (opts.signal?.aborted) return reject(new JobCancelled());
      const entry: Entry = { id: nextId++, kind, payload, opts, rank: RANK[opts.priority ?? "user"], state: "queued", resolve, reject, unlisten: () => {} };
      if (opts.signal) {
        const onAbort = () => cancel(entry);
        opts.signal.addEventListener("abort", onAbort, { once: true });
        entry.unlisten = () => opts.signal?.removeEventListener("abort", onAbort);
      }
      queue.push(entry);
      pump();
    });

  return {
    run,
    /** Are jobs leaving the calling thread? ("unknown" until the first worker has loaded.) */
    mode: () => mode,
    /** For the Memory dialog and tests. */
    stats: () => ({ workers: slots.length, running: slots.filter((s) => s.job).length, queued: queue.length, mode }),
    /** Stop every worker; whatever was running or waiting is cancelled. */
    dispose: () => {
      const running = slots.map((s) => s.job).filter((e): e is Entry => !!e && e.state === "running");
      for (const slot of [...slots]) drop(slot);
      for (const entry of [...running, ...queue.splice(0)]) {
        entry.unlisten();
        entry.state = "cancelled";
        entry.reject(new JobCancelled());
      }
    },
  };
};

export type Pool = ReturnType<typeof createPool>;
