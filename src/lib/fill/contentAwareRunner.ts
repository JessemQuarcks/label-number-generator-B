/**
 * Content-Aware Fill in a Web Worker where the browser has one, else on the
 * main thread after a yield (tests, old engines). Same pixels either way.
 */
import type { Rgba } from "./blend";
import type { ContentAwareInput } from "./contentAware";

type Pending = { resolve: (img: Rgba) => void; reject: (e: Error) => void; input: ContentAwareInput };

let worker: Worker | null | undefined;
let nextId = 1;
const pending = new Map<number, Pending>();

const inline = (input: ContentAwareInput): Promise<Rgba> =>
  new Promise((resolve, reject) => {
    setTimeout(() => {
      import("./contentAware")
        .then(({ contentAwareFill }) => resolve(contentAwareFill(input)))
        .catch((error: unknown) => reject(error instanceof Error ? error : new Error(String(error))));
    }, 0);
  });

const getWorker = (): Worker | null => {
  if (worker !== undefined) return worker;
  worker = null;
  if (typeof Worker === "undefined" || typeof window === "undefined" || /jsdom/i.test(navigator.userAgent)) return null;
  try {
    const w = new Worker(new URL("./contentAwareWorker.ts", import.meta.url), { type: "module" });
    w.onmessage = (e: MessageEvent<{ id: number; img?: Rgba; error?: string }>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      if (e.data.img) p.resolve(e.data.img);
      else p.reject(new Error(e.data.error ?? "Content-Aware Fill failed."));
    };
    w.onerror = () => {
      worker = null;
      const queued = [...pending.values()];
      pending.clear();
      for (const p of queued) inline(p.input).then(p.resolve, p.reject);
    };
    worker = w;
  } catch {
    worker = null;
  }
  return worker;
};

export const runContentAware = (input: ContentAwareInput): Promise<Rgba> => {
  const w = getWorker();
  if (!w) return inline(input);
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, input });
    w.postMessage({ id, input });
  });
};
