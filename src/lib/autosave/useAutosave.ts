import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { AppState } from "../../types";
import type { Selection } from "../selection/mask";
import type { AutosavePrefs } from "../workspace";
import type { OpenedProject, ProjectDoc } from "../project/format";
import { projectName, serializeProject } from "../project/format";
import { loadRevision, STORAGE_KEY } from "../storage";
import type { AutosaveDisk } from "./disks";
import type { Session } from "./session";
import { openSession } from "./session";
import type { RetentionPolicy, VersionInfo } from "./store";
import { AutosaveError, AutosaveStore } from "./store";

/** Wait this long after the last change before saving: a drag is one save, not sixty. */
export const SAVE_DELAY_MS = 1000;
/** But never go longer than this without saving while changes keep coming. */
export const SAVE_MAX_WAIT_MS = 10_000;

export type AutosaveState =
  /** Nowhere to save (a browser with storage blocked). */
  | "unavailable"
  | "off"
  /** Reading what is on the disk; nothing is saved until that is known. */
  | "starting"
  | "saved"
  | "pending"
  | "saving"
  | "error";

export interface AutosaveStatus {
  state: AutosaveState;
  /** When the newest version was written. */
  savedAt: number | null;
  /** Why the last save failed. */
  error: string | null;
}

/** What start-up found, for the notice and the dialog. */
export interface Recovery {
  /** The autosave the editor's state was replaced with, or null when what it opened with was already the newest. */
  from: VersionInfo | null;
  /** The session before this one ended without closing. */
  crashed: boolean;
  /** Newer versions that were damaged and passed over. */
  skipped: number;
  /** A newer autosave exists but was not loaded: work had already begun, or recovery is off. */
  available: VersionInfo | null;
}

interface Deps {
  disk: AutosaveDisk | null;
  prefs: AutosavePrefs;
  state: AppState;
  selections: Record<string, Selection | null>;
  /** When `state` was last changed. */
  revision: number;
  /** Replace the editor's project; gives back the state object now showing. */
  loadProject: (
    doc: { state: AppState; selections: Record<string, Selection | null>; revision?: number },
    opts: { label: string; history: "reset" | "step" }
  ) => AppState;
  isUntouched: () => boolean;
  notify: (tone: "info" | "error", message: string) => void;
}

/**
 * One session per store, however often the start-up effect runs (React runs
 * effects twice in development): how the last session ended can only be
 * found out once, and the answer must reach the run that is kept.
 */
const sessions = new WeakMap<AutosaveStore, { session: Promise<Session>; closing?: number }>();

const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, "0")).join("");

/** "14:32", or "8 Dec, 14:32" when it was not today. With `seconds`, "14:32:07": versions can be seconds apart. */
export const formatWhen = (at: number, now = Date.now(), seconds = false): string => {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });
  return new Date(now).toDateString() === date.toDateString()
    ? time
    : `${date.toLocaleDateString([], { day: "numeric", month: "short" })}, ${time}`;
};

/**
 * Autosave and recovery.
 *
 * Saving: shortly after every change the project is written to the autosave
 * disk as the newest version (see store.ts for what a version costs and
 * which are kept).
 *
 * Recovery: at start-up the newest readable version is compared with what
 * the editor opened with (the small copy in localStorage, which stops at a
 * few megabytes and can therefore be behind, or missing). If the autosave is
 * ahead, it is loaded. Nothing is ever saved before that comparison is made,
 * so a start-up can never overwrite the version it should have recovered.
 */
export const useAutosave = ({ disk, prefs, state, selections, revision, loadProject, isUntouched, notify }: Deps) => {
  const store = useMemo(() => (disk ? new AutosaveStore(disk, randomId()) : null), [disk]);
  const [ready, setReady] = useState(false);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [status, setStatus] = useState<AutosaveStatus>({ state: store ? "starting" : "unavailable", savedAt: null, error: null });
  const [location, setLocation] = useState<string | null>(null);
  // Re-render when the list of versions changes.
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => store?.subscribe(bump), [store]);

  const latest = useRef({ state, selections, revision, prefs, loadProject, isUntouched, notify });
  latest.current = { state, selections, revision, prefs, loadProject, isUntouched, notify };
  /** What the editor opened with, read before anything could have rewritten it. */
  const boot = useRef<{ hadLocal: boolean; revision: number } | null>(null);
  if (!boot.current) {
    let hadLocal = false;
    try {
      hadLocal = localStorage.getItem(STORAGE_KEY) !== null;
    } catch {
      hadLocal = false;
    }
    boot.current = { hadLocal, revision: loadRevision() ?? 0 };
  }
  /** The document last written (or found already on the disk): the same objects mean nothing to save. */
  const saved = useRef<ProjectDoc | null>(null);
  const session = useRef<Session | null>(null);

  const policy = useCallback(
    (): RetentionPolicy => ({ intervalMs: latest.current.prefs.everyMinutes * 60_000, keep: latest.current.prefs.keep }),
    []
  );

  /* ---------- start-up: how did the last session end, and is there something to recover ---------- */

  useEffect(() => {
    if (!store) return;
    let cancelled = false;
    let started = sessions.get(store);
    if (started) window.clearTimeout(started.closing);
    else sessions.set(store, (started = { session: openSession(randomId()) }));
    void (async () => {
      let crashed = false;
      try {
        const opened = await started.session;
        if (cancelled) return;
        session.current = opened;
        crashed = opened.crashed;
      } catch {
        // Not knowing how the last session ended changes only the wording below.
      }
      let found: Awaited<ReturnType<AutosaveStore["latest"]>> = null;
      try {
        found = await store.latest();
        void store.disk.location().then((where) => !cancelled && setLocation(where), () => undefined);
      } catch (e) {
        if (cancelled) return;
        setStatus({ state: "error", savedAt: null, error: e instanceof Error ? e.message : "The autosave could not be read." });
        setReady(true);
        return;
      }
      if (cancelled) return;
      const now = latest.current;
      const local = boot.current as { hadLocal: boolean; revision: number };
      const ahead = !!found && (!local.hadLocal || found.meta.revision > local.revision);
      const same = !!found && local.hadLocal && found.meta.revision === local.revision;
      const result: Recovery = { from: null, crashed, skipped: found?.skipped.length ?? 0, available: null };
      /** What is showing once this is done, when it is also what the disk already holds. */
      let onDisk: ProjectDoc | null = null;
      if (found && ahead) {
        if (now.prefs.recover && now.isUntouched()) {
          const app = now.loadProject({ state: found.state, selections: found.selections, revision: found.meta.revision }, { label: "Recovered", history: "reset" });
          onDisk = { state: app, selections: found.selections };
          result.from = found.version;
          // After a reload this is simply how a project too big for the browser's small copy opens.
          now.notify(
            "info",
            (crashed
              ? `The editor did not close normally last time. Recovered your work from the autosave of ${formatWhen(found.version.savedAt)}.`
              : `Opened your project from the autosave of ${formatWhen(found.version.savedAt)}.`) +
              (result.skipped ? " The newest autosave was damaged, so the one before it was used." : "")
          );
        } else {
          result.available = found.version;
          now.notify(
            "info",
            `An autosave from ${formatWhen(found.version.savedAt)} is newer than what opened. It is in File ▸ Autosave & recovery.`
          );
        }
      } else if (found && same && now.isUntouched()) {
        // The same project: only the selections are missing from what opened.
        onDisk = { state: now.state, selections: now.selections };
        if (now.prefs.recover && Object.values(found.selections).some(Boolean)) {
          const app = now.loadProject({ state: now.state, selections: found.selections, revision: found.meta.revision }, { label: "Open", history: "reset" });
          onDisk = { state: app, selections: found.selections };
        }
        if (crashed) now.notify("info", `The editor did not close normally last time. Your work is here as of ${formatWhen(found.meta.revision)}.`);
      } else if (crashed && local.hadLocal) {
        now.notify("info", "The editor did not close normally last time. Your work is here as it was last saved.");
      }
      // What is on the disk already matches what is showing: nothing to save until something changes.
      if (onDisk) saved.current = onDisk;
      // A brand-new editor with nothing done in it is not worth a version.
      else if (!found && !local.hadLocal && now.isUntouched()) saved.current = { state: now.state, selections: now.selections };
      setRecovery(result);
      setStatus({ state: "saved", savedAt: found?.version.savedAt ?? null, error: null });
      setReady(true);
    })();
    return () => {
      cancelled = true;
      session.current = null;
      // Closed a moment later, unless the effect is simply being run again.
      const entry = started;
      entry.closing = window.setTimeout(() => {
        sessions.delete(store);
        void entry.session.then((s) => s.close(), () => undefined);
      }, 0);
    };
  }, [store]);

  // The page is closing or reloading: this session ended properly.
  useEffect(() => {
    const end = (e: PageTransitionEvent) => {
      if (!e.persisted) session.current?.close();
    };
    window.addEventListener("pagehide", end);
    return () => window.removeEventListener("pagehide", end);
  }, []);

  /* ---------- saving ---------- */

  const failing = useRef(false);
  const write = useCallback(
    async (checkpoint?: { note: string }): Promise<VersionInfo | null> => {
      if (!store) return null;
      const doc: ProjectDoc = { state: latest.current.state, selections: latest.current.selections };
      setStatus((s) => ({ ...s, state: "saving" }));
      try {
        const head = await store.save(doc, { revision: latest.current.revision, name: projectName(doc.state) }, policy(), checkpoint);
        saved.current = doc;
        failing.current = false;
        // A change made while this was being written is still waiting its turn.
        const current = latest.current;
        setStatus({ state: current.state === doc.state && current.selections === doc.selections ? "saved" : "pending", savedAt: head.savedAt, error: null });
        return head;
      } catch (e) {
        const message =
          e instanceof AutosaveError && e.reason === "full"
            ? "There is no room left for autosaves. Delete earlier versions in File ▸ Autosave & recovery, or save the project to a file."
            : `Autosave failed${e instanceof Error && e.message ? `: ${e.message}` : "."}`;
        setStatus((s) => ({ ...s, state: "error", error: message }));
        // Said once per run of failures, not after every edit.
        if (!failing.current) latest.current.notify("error", message);
        failing.current = true;
        return null;
      }
    },
    [store, policy]
  );

  const firstPending = useRef<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const active = !!store && ready && prefs.enabled;
  useEffect(() => {
    if (!active) return;
    if (saved.current && saved.current.state === state && saved.current.selections === selections) return;
    const now = Date.now();
    firstPending.current ??= now;
    setStatus((s) => (s.state === "saving" || s.state === "error" || s.state === "pending" ? s : { ...s, state: "pending" }));
    const wait = Math.max(0, Math.min(SAVE_DELAY_MS, firstPending.current + SAVE_MAX_WAIT_MS - now));
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      firstPending.current = null;
      void write();
    }, wait);
    return () => window.clearTimeout(timer.current);
  }, [active, state, selections, write]);

  // Going to the background or away: save what is waiting now, while there is still time.
  useEffect(() => {
    if (!active) return;
    const flush = () => {
      if (timer.current === undefined) return;
      window.clearTimeout(timer.current);
      timer.current = undefined;
      firstPending.current = null;
      void write();
    };
    const hidden = () => document.visibilityState === "hidden" && flush();
    // Closing or reloading: there is time for one write, not a whole save.
    const leaving = () => {
      const doc: ProjectDoc = { state: latest.current.state, selections: latest.current.selections };
      if (saved.current && saved.current.state === doc.state && saved.current.selections === doc.selections) return;
      if (timer.current !== undefined) window.clearTimeout(timer.current);
      timer.current = undefined;
      firstPending.current = null;
      if (store?.saveLast(doc, { revision: latest.current.revision, name: projectName(doc.state) })) saved.current = doc;
      else void write();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leaving);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leaving);
    };
  }, [active, write, store]);

  useEffect(() => {
    if (!store || !ready) return;
    setStatus((s) => (prefs.enabled ? (s.state === "off" ? { ...s, state: "saved" } : s) : { ...s, state: "off", error: null }));
  }, [store, ready, prefs.enabled]);

  /* ---------- versions ---------- */

  /** Keep the project as it is now, as a version that stays (before something that replaces it). */
  const checkpoint = useCallback(
    async (note: string): Promise<boolean> => (active ? !!(await write({ note })) : false),
    [active, write]
  );

  const read = useCallback(
    async (id: string): Promise<OpenedProject> => {
      if (!store) throw new Error("There is no autosave here.");
      return store.read(id);
    },
    [store]
  );

  /**
   * Put a version back as the project. What is open now is kept as a version
   * first; the change is also an undo step, which brings back the designs
   * (the undo history has never held the print run).
   */
  const restore = useCallback(
    async (version: VersionInfo): Promise<boolean> => {
      try {
        const project = await read(version.id);
        await checkpoint(`Before going back to ${formatWhen(version.savedAt)}`);
        latest.current.loadProject({ state: project.state, selections: project.selections }, { label: "Restore Autosave", history: "step" });
        setRecovery((r) => (r ? { ...r, available: null } : r));
        latest.current.notify("info", `Went back to the autosave of ${formatWhen(version.savedAt)}. Undo returns to the designs that were open.`);
        return true;
      } catch (e) {
        latest.current.notify("error", `That version could not be read${e instanceof Error ? `: ${e.message}` : "."}`);
        return false;
      }
    },
    [read, checkpoint]
  );

  /** A version as the text of a project file. */
  const exportVersion = useCallback(
    async (version: VersionInfo): Promise<string> => {
      const project = await read(version.id);
      return serializeProject(project, project.meta);
    },
    [read]
  );

  const remove = useCallback((id: string) => store?.remove(id).catch(() => undefined) ?? Promise.resolve(), [store]);
  const clear = useCallback(async () => {
    await store?.clear().catch(() => undefined);
    saved.current = null;
    setStatus((s) => ({ ...s, savedAt: null }));
  }, [store]);

  return {
    available: !!store,
    /** "browser" or "file". */
    kind: disk?.id ?? null,
    location,
    status,
    recovery,
    /** The work is safe without the localStorage copy: autosave is on and its last save went through. */
    protecting: active && status.state !== "error",
    versions: store?.versions() ?? [],
    usage: store?.usage() ?? 0,
    saveNow: () => write(),
    checkpoint,
    restore,
    exportVersion,
    remove,
    clear,
  };
};

export type AutosaveApi = ReturnType<typeof useAutosave>;
