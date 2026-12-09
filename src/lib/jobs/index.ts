/**
 * The editor's pixel jobs: heavy work on pictures, run in a pool of Web
 * Workers so the interface stays responsive (see pool.ts), with progress and
 * cancellation.
 *
 * Nothing here loads a filter engine: the workers have them, and the main
 * thread fetches them only where a job has to run on it after all.
 */
import { createPool } from "./pool";
import type { InlineContext, JobOptions, Pool, WorkerLike } from "./pool";
import type { JobKind, Jobs } from "./tasks";

export type { JobOptions, Priority } from "./pool";
export { JobCancelled, isCancelled } from "./cancel";

const spawn = (): WorkerLike | null => {
  if (typeof Worker === "undefined" || typeof window === "undefined" || /jsdom/i.test(navigator.userAgent)) return null;
  return new Worker(new URL("./pixelWorker.ts", import.meta.url), { type: "module" }) as unknown as WorkerLike;
};

const inline = async (kind: string, payload: unknown, ctx: InlineContext): Promise<unknown> => {
  // The engines are the workers' code; here they load only if a job can't run there.
  const { tasks } = await import("./tasks");
  const task = tasks[kind as JobKind] as ((payload: unknown, ctx: InlineContext) => Promise<unknown>) | undefined;
  if (!task) throw new Error(`Unknown job: ${kind}`);
  return task(payload, ctx);
};

/** One worker per core, less one for the interface; a few are plenty, and each holds whole pictures in memory. */
const poolSize = () => {
  const cores = typeof navigator !== "undefined" && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.max(1, Math.min(4, cores - 1));
};

let pool: Pool | undefined;
const getPool = (): Pool => (pool ??= createPool({ spawn, inline, size: poolSize() }));

/** Run a pixel job. Rejects with an AbortError (see `isCancelled`) if `opts.signal` aborts. */
export const runJob = <K extends JobKind>(kind: K, payload: Jobs[K]["in"], opts?: JobOptions): Promise<Jobs[K]["out"]> =>
  getPool().run(kind, payload, opts) as Promise<Jobs[K]["out"]>;

/** Do jobs leave the main thread here? (Assumed so until the first worker has failed to load.) */
export const jobsOffThread = (): boolean => getPool().mode() !== "inline" && typeof Worker !== "undefined" && !/jsdom/i.test(typeof navigator === "undefined" ? "" : navigator.userAgent);

/** Workers running and jobs waiting, for diagnostics. */
export const jobStats = () => getPool().stats();
