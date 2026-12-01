/**
 * Runs filter stacks off the main thread, so a large blur, Median or Reduce Noise
 * never freezes the editor. Messages: { id, img, stack, mask, pxScale, pad } in,
 * { id, img } or { id, error } out; pixel buffers are transferred, not copied.
 */
import { applyFilterStack, prepareFilterStack } from "./stack";
import type { FilterJob } from "./runner";

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<FilterJob & { id: number }>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

ctx.onmessage = (e) => {
  const { id, img, stack, mask, pxScale, pad } = e.data;
  // Pictures pasted into Vanishing Point are decoded first; everything else runs at once.
  void prepareFilterStack(stack)
    .then(() => {
      const out = applyFilterStack(img, stack, mask, pxScale, pad ?? 0);
      ctx.postMessage({ id, img: out }, [out.data.buffer]);
    })
    .catch((error: unknown) => {
      ctx.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
    });
};
