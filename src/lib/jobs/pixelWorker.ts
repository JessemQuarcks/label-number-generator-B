/**
 * A pool worker: runs pixel jobs (filter stacks, warps, Content-Aware Fill,
 * decoding and PNG encoding with OffscreenCanvas) off the main thread, one at
 * a time. See pool.ts for the messages. Pixel buffers in an answer are
 * transferred, not copied.
 */
import { JobCancelled, isCancelled } from "./cancel";
import { buffersOf, tasks } from "./tasks";
import type { JobKind, TaskContext } from "./tasks";

type Incoming = { id: number; kind: JobKind; payload: unknown } | { cancel: number };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Incoming>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

let current = -1;
let cancelled = false;

scope.onmessage = (e) => {
  const m = e.data;
  if ("cancel" in m) {
    if (m.cancel === current) cancelled = true;
    return;
  }
  const { id, kind, payload } = m;
  current = id;
  cancelled = false;
  const ctx: TaskContext = {
    progress: (fraction) => scope.postMessage({ id, progress: fraction }),
    // A message can only arrive between tasks: step out for a moment, then look.
    checkpoint: () =>
      new Promise<void>((resolve, reject) => {
        setTimeout(() => (cancelled && current === id ? reject(new JobCancelled()) : resolve()), 0);
      }),
  };
  const task = tasks[kind] as ((payload: unknown, ctx: TaskContext) => Promise<unknown>) | undefined;
  void (task ? task(payload, ctx) : Promise.reject(new Error(`Unknown job: ${String(kind)}`)))
    .then(
      (result) => scope.postMessage({ id, result }, buffersOf(result)),
      (error: unknown) => scope.postMessage(isCancelled(error) ? { id, cancelled: true } : { id, error: error instanceof Error ? error.message : String(error) })
    )
    .finally(() => {
      if (current === id) current = -1;
    });
};

scope.postMessage({ ready: true });
