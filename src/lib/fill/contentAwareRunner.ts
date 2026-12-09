/**
 * Content-Aware Fill in a Web Worker where the browser has one (the pixel
 * job pool, see lib/jobs), else on the main thread after a yield (tests, old
 * engines). Same pixels either way.
 */
import type { Rgba } from "./blend";
import type { ContentAwareInput } from "./contentAware";
import { runJob } from "../jobs";
import type { JobOptions } from "../jobs";

export const runContentAware = (input: ContentAwareInput, opts?: JobOptions): Promise<Rgba> => runJob("contentAware", input, opts);
