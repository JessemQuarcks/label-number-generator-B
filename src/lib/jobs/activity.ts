/**
 * What the editor is busy with, for the progress indicator.
 *
 * Long work — a filter over a big layer, a warp, smart filters re-rendering,
 * Content-Aware Fill — announces itself here; the ActivityIndicator shows
 * the list with a progress bar and, where the work can be stopped, Cancel.
 * A plain store rather than React state, because the work is started from
 * library code (smartRender, filterOps) as well as from components.
 */
import { useSyncExternalStore } from "react";

export interface Activity {
  id: number;
  /** What is happening: "Gaussian Blur". */
  label: string;
  /** On what: the layer's name. */
  detail?: string;
  /** 0…1, or null while there is nothing to measure yet. */
  progress: number | null;
  /** Stop the work, where it can be stopped. */
  cancel?: () => void;
  startedAt: number;
}

export interface ActivityHandle {
  /** How far along it is, 0…1. */
  progress: (fraction: number) => void;
  /** It is over (finished, failed or cancelled): take it off the list. */
  end: () => void;
}

let list: Activity[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

const emit = () => {
  for (const l of [...listeners]) l();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const snapshot = () => list;

/** Announce long work. Always `end()` it — in a `finally`. */
export const startActivity = (label: string, opts: { detail?: string; cancel?: () => void } = {}): ActivityHandle => {
  const id = nextId++;
  list = [...list, { id, label, detail: opts.detail, progress: null, cancel: opts.cancel, startedAt: Date.now() }];
  emit();
  let last = -1;
  return {
    progress: (fraction) => {
      const f = Math.max(0, Math.min(1, fraction));
      // A bar moves in whole percents: don't re-render for less.
      if (Math.round(f * 100) === Math.round(last * 100)) return;
      last = f;
      if (!list.some((a) => a.id === id)) return;
      list = list.map((a) => (a.id === id ? { ...a, progress: f } : a));
      emit();
    },
    end: () => {
      if (!list.some((a) => a.id === id)) return;
      list = list.filter((a) => a.id !== id);
      emit();
    },
  };
};

/**
 * Run `work` as an activity: it is given a signal that aborts when the user
 * presses Cancel, and a function to report progress with.
 */
export const withActivity = async <T>(
  label: string,
  detail: string | undefined,
  work: (io: { signal: AbortSignal; onProgress: (fraction: number) => void }) => Promise<T>
): Promise<T> => {
  const controller = new AbortController();
  const handle = startActivity(label, { detail, cancel: () => controller.abort() });
  try {
    return await work({ signal: controller.signal, onProgress: handle.progress });
  } finally {
    handle.end();
  }
};

/** Everything under way now, oldest first. */
export const currentActivities = (): Activity[] => list;

/** For components: the list, re-rendering as it changes. */
export const useActivities = (): Activity[] => useSyncExternalStore(subscribe, snapshot, snapshot);

/** Forget everything (tests). */
export const clearActivities = () => {
  list = [];
  emit();
};
