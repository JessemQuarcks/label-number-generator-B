/**
 * Cancelling a pixel job. Kept apart from the jobs themselves (tasks.ts,
 * which pulls in every filter engine) so the editor can tell a cancellation
 * from a failure without loading them.
 */

/** Thrown when a job is cancelled. Named like the DOM's own abort error, so one check covers both. */
export class JobCancelled extends Error {
  constructor(message = "Cancelled") {
    super(message);
    this.name = "AbortError";
  }
}

/** Was this a cancellation (ours, or an AbortSignal's) rather than a failure? */
export const isCancelled = (error: unknown): boolean => error instanceof Error && error.name === "AbortError";

/** The worker could not read or write a picture: the caller does it with a <canvas> instead. */
export const CODEC_UNAVAILABLE = "codec-unavailable";
