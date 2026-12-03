/**
 * Runs Content-Aware Fill off the main thread. Messages: { id, input } in,
 * { id, img } or { id, error } out; pixel buffers are transferred.
 */
import { contentAwareFill } from "./contentAware";
import type { ContentAwareInput } from "./contentAware";

const ctx = self as unknown as {
  onmessage: ((e: MessageEvent<{ id: number; input: ContentAwareInput }>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

ctx.onmessage = (e) => {
  const { id, input } = e.data;
  try {
    const img = contentAwareFill(input);
    ctx.postMessage({ id, img }, [img.data.buffer]);
  } catch (error) {
    ctx.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
