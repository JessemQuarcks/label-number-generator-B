/**
 * How far along a long pixel job is.
 *
 * The filter engines are plain synchronous functions, so they can't be handed
 * a callback without changing every signature between the job and the loop
 * that knows how far it has got. Instead whoever runs a job installs a sink
 * here (`withProgress`), and the engines call `reportProgress` from their
 * outer loops — a no-op, costing one comparison, when nobody is listening
 * (tests, the dialogs' own direct calls).
 *
 * Pure: the Web Worker imports it as it is. A worker can post a message in
 * the middle of a computation, so the editor hears about progress while the
 * filter is still running.
 */

type Sink = (fraction: number) => void;

let sink: Sink | null = null;
/** The slice of the whole job the code running now accounts for. */
let from = 0;
let to = 1;
let lastSent = -1;
let lastAt = 0;

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** At most this often (ms): a row loop may call thousands of times a second. */
const INTERVAL = 50;

/**
 * Report how much of the current step is done (0…1). Call it from a filter's
 * outer loop; nested `progressSpan`s place it within the whole job.
 */
export const reportProgress = (fraction: number): void => {
  if (!sink) return;
  const t = now();
  if (t - lastAt < INTERVAL) return;
  const f = fraction > 0 ? (fraction < 1 ? fraction : 1) : 0;
  const whole = from + (to - from) * f;
  // Never backwards: a filter that loops twice over the picture must not rewind the bar.
  if (whole <= lastSent) return;
  lastAt = t;
  lastSent = whole;
  sink(whole);
};

/**
 * Run `fn` as the part of the current step from `start` to `end` (0…1 of
 * it): whatever it reports lands inside that slice. Ends by reporting `end`.
 */
export const progressSpan = <T>(start: number, end: number, fn: () => T): T => {
  if (!sink) return fn();
  const f0 = from;
  const t0 = to;
  from = f0 + (t0 - f0) * start;
  to = f0 + (t0 - f0) * end;
  try {
    return fn();
  } finally {
    from = f0;
    to = t0;
    reportProgress(end);
  }
};

/** Run `fn` with `report` hearing its progress, as a fraction of the whole (0…1). */
export const withProgress = <T>(report: Sink | null | undefined, fn: () => T): T => {
  if (!report) return fn();
  const prev = { sink, from, to, lastSent, lastAt };
  sink = report;
  from = 0;
  to = 1;
  lastSent = -1;
  lastAt = 0;
  try {
    return fn();
  } finally {
    ({ sink, from, to, lastSent, lastAt } = prev);
  }
};

/**
 * The same for work that waits in the middle (decoding a picture): the sink
 * stays installed across the awaits. Only one such job may run at a time —
 * which is how a worker runs them.
 */
export const withProgressAsync = async <T>(report: Sink | null | undefined, fn: () => Promise<T>): Promise<T> => {
  if (!report) return fn();
  const prev = { sink, from, to, lastSent, lastAt };
  sink = report;
  from = 0;
  to = 1;
  lastSent = -1;
  lastAt = 0;
  try {
    return await fn();
  } finally {
    ({ sink, from, to, lastSent, lastAt } = prev);
  }
};

/** Set the slice by hand, for async code that can't wrap a step in a function. Returns a function that restores it. */
export const enterSpan = (start: number, end: number): (() => void) => {
  if (!sink) return () => {};
  const f0 = from;
  const t0 = to;
  from = f0 + (t0 - f0) * start;
  to = f0 + (t0 - f0) * end;
  return () => {
    from = f0;
    to = t0;
    reportProgress(end);
  };
};
