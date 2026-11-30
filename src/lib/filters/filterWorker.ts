/**
 * Runs filter stacks off the main thread, so a large Median or Reduce Noise
 * never freezes the editor. Messages: { id, img, stack, mask, pxScale } in,
 * { id, img } or { id, error } out; pixel buffers are transferred, not copied.
 */
import { applyFilterStack } from "./index";
import type { FilterJob } from "./runner";

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<FilterJob & { id: number }>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

ctx.onmessage = (e) => {
  const { id, img, stack, mask, pxScale } = e.data;
  try {
    const out = applyFilterStack(img, stack, mask, pxScale);
    ctx.postMessage({ id, img: out }, [out.data.buffer]);
  } catch (error) {
    ctx.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
