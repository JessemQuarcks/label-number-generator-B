/**
 * Pictures in and out of the job pool, from the main thread's side.
 *
 * Where the browser's workers have OffscreenCanvas, a layer is decoded, given
 * room, filtered, trimmed and compressed to a PNG without the main thread
 * touching a pixel. Where they don't (older Safari, tests), the decoding and
 * encoding fall back to a <canvas> here, and only the filters themselves
 * leave the thread. Either way the pixels are the same.
 */
import type { Pixels } from "../filters/noise";
import { decodeToGray, decodeToRgba, encodeRgbaPng } from "../selection/pixels";
import { CODEC_UNAVAILABLE } from "./cancel";
import { decodableOffThread, hasOffscreenCodec } from "./codec";
import { jobsOffThread, runJob } from "./index";
import type { JobOptions } from "./pool";
import type { RenderRequest, RenderResult } from "./tasks";

export type { RenderRequest, RenderResult } from "./tasks";

/** Is it worth asking a worker to read or write pictures? (It may still decline: see the fallbacks below.) */
const codecLikely = () => jobsOffThread() && hasOffscreenCodec();

const isCodecError = (error: unknown) => error instanceof Error && error.message === CODEC_UNAVAILABLE;

/** Decode a picture to RGBA at its natural size (or at `width` × `height`) — in a worker where that works. */
export const decodePixels = async (src: string, width?: number, height?: number, opts?: JobOptions): Promise<Pixels | null> => {
  if (src && codecLikely() && decodableOffThread(src)) {
    try {
      const px = await runJob("decode", { src, width, height }, opts);
      if (px) return px;
    } catch (error) {
      if (opts?.signal?.aborted) throw error;
      // Fall through to the document's own decoder.
    }
  }
  return decodeToRgba(src, width, height);
};

/** RGBA pixels as a PNG data URL — compressed in a worker where that works. The pixels are copied, not taken. */
export const encodePng = async (img: Pixels, opts?: JobOptions): Promise<string> => {
  if (codecLikely()) {
    try {
      const url = await runJob("encode", img, opts);
      if (url) return url;
    } catch (error) {
      if (opts?.signal?.aborted) throw error;
    }
  }
  return encodeRgbaPng(img);
};

export interface RenderOptions extends JobOptions {
  /** The caller no longer needs `req.img`: hand its buffer to the worker instead of copying it. */
  give?: boolean;
}

export interface Rendered extends Omit<RenderResult, "img" | "url"> {
  /** The result as a PNG data URL — when `encode` was asked for. */
  url?: string;
  /** The result as pixels — when it wasn't. */
  img?: Pixels;
}

/**
 * Run a render (see RenderRequest). With `encode`, the answer always has a
 * `url`; without, always an `img`.
 */
export const renderPixels = async (req: RenderRequest, opts: RenderOptions = {}): Promise<Rendered> => {
  const { give, ...job } = opts;
  let request = req;
  const viaWorker = codecLikely();
  // Pictures the worker can't open are opened here.
  const openHere = async (r: RenderRequest): Promise<RenderRequest> => {
    let next = r;
    if (!next.img && next.src) {
      const img = await decodeToRgba(next.src, next.width, next.height);
      if (!img) throw new Error("Couldn't read the picture.");
      next = { ...next, img, src: undefined };
    }
    if (!next.mask && next.maskSrc && next.img) {
      const mask = await decodeToGray(next.maskSrc, next.img.width, next.img.height);
      next = { ...next, mask, maskSrc: undefined };
    }
    return next;
  };
  if (!viaWorker || (request.src && !decodableOffThread(request.src)) || (request.maskSrc && !decodableOffThread(request.maskSrc))) {
    request = await openHere(request);
  }
  if (!viaWorker) request = { ...request, encode: false };

  // A buffer that was handed over can't be sent twice: only give it where nothing can ask for a second go.
  const transfer = give && request.img && !request.maskSrc && request.img.data.buffer instanceof ArrayBuffer ? [request.img.data.buffer] : undefined;
  let result: RenderResult;
  try {
    result = await runJob("render", request, { ...job, transfer });
  } catch (error) {
    if (!isCodecError(error) || transfer) throw error;
    result = await runJob("render", { ...(await openHere(request)), encode: false }, job);
  }
  if (!req.encode) return result;
  if (result.url) return result;
  // The worker couldn't compress it: do that here.
  return { ...result, img: undefined, url: result.img ? encodeRgbaPng(result.img) : undefined };
};
