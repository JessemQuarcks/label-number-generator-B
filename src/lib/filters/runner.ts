/**
 * Run a filter stack — in a Web Worker where the browser has one, else right
 * here (tests, very old engines). Either way the result is the same pixels.
 */
import type { Pixels, StackEntry } from "./index";

export interface FilterJob {
  img: Pixels;
  stack: StackEntry[];
  mask: Uint8ClampedArray | null;
  pxScale: number;
  /** Transparent margin (px per side) already added around the layer. */
  pad?: number;
}

type Pending = { resolve: (p: Pixels) => void; reject: (e: Error) => void; job: FilterJob };

let worker: Worker | null | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

const inline = (job: FilterJob): Promise<Pixels> =>
  new Promise((resolve, reject) => {
    // Yield first, so the UI paints before a long filter starts.
    setTimeout(() => {
      // The engines are the worker's code; here they load only if it can't run.
      import("./stack")
        .then(async ({ applyFilterStack, prepareFilterStack }) => {
          await prepareFilterStack(job.stack);
          resolve(applyFilterStack(job.img, job.stack, job.mask, job.pxScale, job.pad ?? 0));
        })
        .catch((error: unknown) => reject(error instanceof Error ? error : new Error(String(error))));
    }, 0);
  });

const getWorker = (): Worker | null => {
  if (worker !== undefined) return worker;
  worker = null;
  if (typeof Worker === "undefined" || typeof window === "undefined" || /jsdom/i.test(navigator.userAgent)) return null;
  try {
    const w = new Worker(new URL("./filterWorker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; img?: Pixels; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.img) p.resolve(e.data.img);
      else p.reject(new Error(e.data.error ?? "The filter failed."));
    };
    w.onerror = () => {
      // The worker can't run here: finish what was queued on the main thread.
      worker = null;
      const queued = [...pending.values()];
      pending.clear();
      for (const p of queued) inline(p.job).then(p.resolve, p.reject);
    };
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
};

export const runFilters = (job: FilterJob): Promise<Pixels> => {
  if (job.stack.length === 0 && !job.mask) return Promise.resolve(job.img);
  const w = getWorker();
  if (!w) return inline(job);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, job });
    // Copy the pixels: the caller may still need its own (the cache keeps them).
    const img = { width: job.img.width, height: job.img.height, data: new Uint8ClampedArray(job.img.data) };
    w.postMessage({ id, ...job, img }, [img.data.buffer]);
  });
};
