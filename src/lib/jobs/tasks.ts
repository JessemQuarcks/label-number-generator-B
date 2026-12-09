/**
 * The pixel jobs themselves: what a pool worker runs. Pure — no document, no
 * React — so the worker imports it as it is, and so does the main thread
 * where there is no worker to give the job to (tests, very old engines).
 *
 * This file is what pulls in every filter engine: nothing on the editor's
 * start-up path may import it directly (see pool.ts, which loads it on demand).
 */
import type { StackEntry } from "../filters";
import type { Pixels } from "../filters/noise";
import { padGray, padPixels } from "../filters/blur";
import { applyFilterStackSteps, prepareFilterStack } from "../filters/stack";
import { contentAwareFill } from "../fill/contentAware";
import type { ContentAwareInput } from "../fill/contentAware";
import { cropRgba } from "../selection/pixels";
import { CODEC_UNAVAILABLE } from "./cancel";
import { decodeGray, decodeRgba, encodePng } from "./codec";
import { enterSpan, withProgress, withProgressAsync } from "./progress";

/** What a running job is given. */
export interface TaskContext {
  /** Tell the editor how far along the job is (0…1). */
  progress: (fraction: number) => void;
  /** Pause so a cancellation can arrive; throws `JobCancelled` if one has. */
  checkpoint: () => Promise<void>;
}

/**
 * Filter a picture from start to finish: open it, give it room, run the
 * stack through the mask, trim the room back, and compress the result.
 */
export interface RenderRequest {
  /** The picture, as pixels… */
  img?: Pixels;
  /** …or as a file to decode here (at `width` × `height`, or its natural size). */
  src?: string;
  width?: number;
  height?: number;
  /** Transparent pixels to add on every side before filtering, for blurs and warps to spread into. */
  grow?: number;
  stack: StackEntry[];
  /** Where the filters show (255) and don't (0): one byte per pixel of the picture before `grow`. */
  mask?: Uint8ClampedArray | null;
  /** …or the mask as a picture to decode here, stretched to the picture's size. */
  maskSrc?: string;
  /** Buffer pixels per document pixel. */
  pxScale: number;
  /** Transparent margin (px per side) the picture already carries. */
  pad?: number;
  /** After filtering, cut the room added by `grow` back to what was drawn on. */
  trim?: boolean;
  /** Answer with a PNG data URL rather than pixels, where this engine can make one. */
  encode?: boolean;
}

export interface RenderResult {
  /** The result as pixels — absent when it was encoded. */
  img?: Pixels;
  /** The result as a PNG data URL (`encode`). */
  url?: string;
  width: number;
  height: number;
  /** How much of the room added by `grow` is left on each side (all of it unless trimmed). */
  margins: { left: number; top: number; right: number; bottom: number };
}

/**
 * A picture that was given `pad` px of room on every side, cut back to the
 * layer's own box plus whatever of the room is drawn on.
 */
export const trimGrowth = (out: Pixels, pad: number) => {
  const { width: W, height: H, data } = out;
  let x0 = pad;
  let y0 = pad;
  let x1 = W - pad;
  let y1 = H - pad;
  for (let y = 0; y < H; y += 1) {
    const inside = y >= y0 && y < y1;
    for (let x = 0; x < W; x += 1) {
      // Inside the box found so far there is nothing to learn.
      if (inside && x === x0) x = x1;
      if (x >= W) break;
      if (data[(y * W + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y >= y1) y1 = y + 1;
    }
  }
  return {
    img: x0 === 0 && y0 === 0 && x1 === W && y1 === H ? out : cropRgba(out, x0, y0, x1, y1),
    left: pad - x0,
    top: pad - y0,
    right: x1 - (W - pad),
    bottom: y1 - (H - pad),
  };
};

/** Shares of a render's progress bar: opening the picture, the filters, compressing the result. */
const DECODE = 0.06;
const ENCODE = 0.12;

const render = async (req: RenderRequest, ctx: TaskContext): Promise<RenderResult> =>
  withProgressAsync(ctx.progress, async () => {
    const decodes = !!req.src || !!req.maskSrc;
    const filtersFrom = decodes ? DECODE : 0;
    const filtersTo = req.encode ? 1 - ENCODE : 1;

    let img = req.img ?? null;
    if (!img && req.src) {
      img = await decodeRgba(req.src, req.width, req.height);
      if (!img) throw new Error(CODEC_UNAVAILABLE);
    }
    if (!img) throw new Error("Nothing to filter.");
    let mask = req.mask ?? null;
    if (!mask && req.maskSrc) {
      mask = await decodeGray(req.maskSrc, img.width, img.height);
      if (!mask) throw new Error(CODEC_UNAVAILABLE);
    }
    await ctx.checkpoint();

    const grow = Math.max(0, Math.round(req.grow ?? 0));
    const pad = (req.pad ?? 0) + grow;
    const padded = padPixels(img, grow);
    const paddedMask = mask && grow ? padGray(mask, img.width, img.height, grow) : mask;

    // Pictures pasted into Vanishing Point are decoded first; everything else runs at once.
    await prepareFilterStack(req.stack);
    const leave = enterSpan(filtersFrom, filtersTo);
    let out: Pixels;
    try {
      out = await applyFilterStackSteps(padded, req.stack, paddedMask, req.pxScale, pad, ctx.checkpoint);
    } finally {
      leave();
    }
    await ctx.checkpoint();

    let margins = { left: grow, top: grow, right: grow, bottom: grow };
    if (req.trim && grow) {
      const t = trimGrowth(out, grow);
      out = t.img;
      margins = { left: t.left, top: t.top, right: t.right, bottom: t.bottom };
    }
    const size = { width: out.width, height: out.height, margins };
    if (req.encode) {
      const url = await encodePng(out);
      if (url) return { url, ...size };
    }
    // Never hand back the caller's own buffer where it would be transferred away from them.
    return { img: out, ...size };
  });

const contentAware = async (input: ContentAwareInput, ctx: TaskContext): Promise<Pixels> => withProgress(ctx.progress, () => contentAwareFill(input));

const decode = async (req: { src: string; width?: number; height?: number }): Promise<Pixels | null> => decodeRgba(req.src, req.width, req.height);

const encode = async (img: Pixels): Promise<string | null> => encodePng(img);

/** Every kind of job, with what goes in and what comes out. */
export interface Jobs {
  render: { in: RenderRequest; out: RenderResult };
  contentAware: { in: ContentAwareInput; out: Pixels };
  decode: { in: { src: string; width?: number; height?: number }; out: Pixels | null };
  encode: { in: Pixels; out: string | null };
}

export type JobKind = keyof Jobs;

export const tasks: { [K in JobKind]: (payload: Jobs[K]["in"], ctx: TaskContext) => Promise<Jobs[K]["out"]> } = {
  render,
  contentAware,
  decode,
  encode,
};

/** The buffers in a job's answer, to hand over rather than copy. */
export const buffersOf = (result: unknown): ArrayBuffer[] => {
  const out: ArrayBuffer[] = [];
  const add = (v: unknown) => {
    const buf = (v as { data?: { buffer?: unknown } } | null | undefined)?.data?.buffer;
    if (buf instanceof ArrayBuffer && !out.includes(buf)) out.push(buf);
  };
  add(result);
  add((result as { img?: unknown } | null | undefined)?.img);
  return out;
};
