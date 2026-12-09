/**
 * Run a filter stack — in a pool of Web Workers where the browser has them,
 * else right here (tests, very old engines). Either way the result is the
 * same pixels.
 *
 * `opts` says how urgent the run is (a live preview goes ahead of smart
 * filters re-rendering in the background), lets it be cancelled, and hears
 * its progress. See lib/jobs.
 */
import type { Pixels, StackEntry } from "./index";
import { runJob } from "../jobs";
import type { JobOptions } from "../jobs";

export interface FilterJob {
  img: Pixels;
  stack: StackEntry[];
  mask: Uint8ClampedArray | null;
  pxScale: number;
  /** Transparent margin (px per side) already added around the layer. */
  pad?: number;
}

export type { JobOptions } from "../jobs";

/** The caller keeps its pixels: the worker is sent a copy. */
export const runFilters = async (job: FilterJob, opts?: JobOptions): Promise<Pixels> => {
  if (job.stack.length === 0 && !job.mask) return job.img;
  const out = await runJob("render", { img: job.img, stack: job.stack, mask: job.mask, pxScale: job.pxScale, pad: job.pad ?? 0 }, opts);
  return out.img as Pixels;
};
