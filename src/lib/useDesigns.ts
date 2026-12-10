import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AppState,
  CustomFont,
  ElementType,
  LabelDesign,
  LabelElement,
  LayerEffect,
  LayerGroup,
  PrintSettings,
} from "../types";
import { unregisterCustomFont } from "./fontLoader";
import { createElement, DEFAULT_PRINT, PRESETS } from "./defaults";
import {
  exportState,
  loadRevision,
  loadState,
  MAX_DESIGNS,
  MAX_ELEMENTS,
  MAX_FONTS,
  parseImport,
  saveRevision,
  saveState,
} from "./storage";
import { newId } from "./units";
import { fitPointText } from "./textLayout";
import type { DropPosition, LayerState } from "./layers";
import {
  ancestorChain,
  ancestorsOfItem,
  arrangeItems,
  deleteItems,
  duplicateItems,
  expandSelection,
  groupItems,
  isGroupId,
  membersOf,
  moveItems,
  stepItem,
  ungroup,
} from "./layers";
import { breakGesture, currentGesture, installGestureTracking } from "./gesture";
import { labelForKey, Timeline } from "./history";
import type { Selection } from "./selection/mask";
import type { StoredSelection } from "./selection/pack";
import { isPacked, packSelection, peekPacked, unpackSelection } from "./selection/pack";
import type { HistoryMemory, HistoryStacks } from "./scratch/pager";
import { hasTokens, HistoryPager, pageIn } from "./scratch/pager";
import type { ScratchStore } from "./scratch/store";
import {
  cloneSource,
  convertToLayers,
  convertToSmartObject,
  findSource,
  isSmartObject,
  openContentsDesign,
  propagateContentEdits,
  pruneSources,
} from "./smartObjects";
import type { Guide, SmartObjectSource } from "../types";
import { getLinkPrefs, syncLinkedLayers } from "./linkedLayers";
import { Recorder } from "./actions/recorder";
import type { RecItem } from "./actions/recorder";
import type { ActionCommand } from "./actions/model";

const initialState = (): AppState => {
  const restored = loadState();
  if (restored) return restored;
  const first = PRESETS[0].create();
  return {
    version: 1,
    designs: [first],
    activeId: first.id,
    print: { ...DEFAULT_PRINT },
  };
};

/** The pixel selection of each open design (by design id). */
export type Selections = Record<string, Selection | null>;

/**
 * What one history step holds: every design, and every design's pixel
 * selection. Print settings are a run parameter, not the design, and which
 * tab is showing is a view, not an edit.
 */
export interface HistoryDoc {
  designs: LabelDesign[];
  selections: Record<string, StoredSelection | null>;
}

/** Wait for edits to settle before moving old undo steps to a scratch disk. */
const PAGE_DELAY_MS = 800;

/** What adding each kind of layer is called in the History panel. */
const ADD_LABELS: Partial<Record<ElementType, string>> = {
  text: "Type Tool",
  number: "New Number Layer",
  shape: "Shape Tool",
  image: "Place",
  raster: "New Layer",
  adjustment: "New Adjustment Layer",
};

export type SelectMode = "replace" | "toggle" | "add";
export type ArrangeTo = "front" | "back";

/** A patch that changes nothing (every value already set) leaves the object as it is. */
const patched = <T extends object>(obj: T, patch: Partial<T>): T => {
  for (const k of Object.keys(patch) as (keyof T)[]) if (obj[k] !== patch[k]) return { ...obj, ...patch };
  return obj;
};

/** What an edit changed on linked layers, carried to the rest of each link — when syncing is switched on. */
const carryLinked = (before: LabelDesign[], after: LabelDesign[], activeId: string | null | undefined, exclude?: ReadonlySet<string>) => {
  const prefs = getLinkPrefs();
  return prefs.sync ? syncLinkedLayers(before, after, { geometry: prefs.geometry, activeId, exclude }) : after;
};

/** Same fields, same values — arrays count as the same when every item is. */
const sameDesign = (a: LabelDesign, b: LabelDesign): boolean => {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof LabelDesign>;
  for (const k of keys) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (Array.isArray(x) && Array.isArray(y) && x.length === y.length && x.every((v, i) => v === y[i])) continue;
    return false;
  }
  return true;
};

/**
 * Smart object contents tabs are a view, not an edit: going back through
 * history keeps the tabs that are open now (rebuilt from the restored
 * document if they didn't exist then) and doesn't reopen ones closed since.
 */
const reconcileTabs = (restored: LabelDesign[], live: LabelDesign[]): LabelDesign[] => {
  const liveIds = new Set(live.map((d) => d.id));
  const out = restored.filter((d) => !d.smartContentOf || liveIds.has(d.id));
  for (const tab of live) {
    if (!tab.smartContentOf || out.some((d) => d.id === tab.id)) continue;
    const parent = out.find((d) => d.id === tab.smartContentOf?.designId);
    const source = parent && findSource(parent.smartObjects, tab.smartContentOf.sourceId);
    if (parent && source) out.push(openContentsDesign(parent, source, tab.id));
  }
  // A tab whose document is gone goes too.
  return out.filter((d) => !d.smartContentOf || out.some((p) => p.id === d.smartContentOf?.designId));
};

/** Selections as a history step keeps them; the live ones stay unpacked until the step is in the past. */
const packAll = (selections: Record<string, StoredSelection | null>): Record<string, StoredSelection | null> => {
  let changed = false;
  const out: Record<string, StoredSelection | null> = {};
  for (const [id, s] of Object.entries(selections)) {
    out[id] = s && !isPacked(s) ? packSelection(s) : s;
    if (out[id] !== s) changed = true;
  }
  return changed ? out : selections;
};

/**
 * Owns all design state and persists it to localStorage, debounced so that
 * dragging an element does not write on every pointer move.
 *
 * Every edit goes through `commit`, which applies it synchronously (so two
 * edits in one tick each see the other) and records the result in the undo
 * timeline (lib/history.ts). Undo, redo and the History panel move along that
 * timeline.
 *
 * With a scratch store, undo steps older than `scratch.keepRecent` have their
 * images moved out of memory onto the scratch disks (see scratch/pager.ts).
 */
export const useDesigns = (scratch?: ScratchStore) => {
  const [state, setState] = useState<AppState>(initialState);
  const [selections, setSelections] = useState<Selections>({});
  /**
   * When each state was last changed. The state the editor opened with keeps
   * the stamp it was saved under; a project loaded from a file or an autosave
   * keeps its own; everything else is stamped when it first appears.
   */
  const revisions = useRef<WeakMap<AppState, number> | null>(null);
  if (!revisions.current) revisions.current = new WeakMap([[state, loadRevision() ?? 0]]);
  const lastRevision = useRef(0);
  const revision = useMemo(() => {
    const stamps = revisions.current as WeakMap<AppState, number>;
    let at = stamps.get(state);
    if (at === undefined) {
      at = Math.max(Date.now(), lastRevision.current + 1);
      stamps.set(state, at);
    }
    lastRevision.current = Math.max(lastRevision.current, at);
    return at;
  }, [state]);
  /** The state the editor opened with: while it is still showing, nothing has been done. */
  const opened = useRef(state);
  /** Ordered: the last id is the primary selection the properties show. */
  const [selectedIds, setSelectedIdsState] = useState<string[]>([]);
  /** The layer selection as it is now, ahead of the render: what a recorded step started from. */
  const selRef = useRef<string[]>([]);
  const setSelectedIds = useCallback((next: string[] | ((ids: string[]) => string[])) => {
    const value = typeof next === "function" ? next(selRef.current) : next;
    selRef.current = value;
    setSelectedIdsState(value);
  }, []);

  // ---- recording actions ---------------------------------------------------
  const recorderRef = useRef<Recorder | null>(null);
  if (!recorderRef.current) recorderRef.current = new Recorder();
  const recorder = recorderRef.current;
  const [recordVersion, setRecordVersion] = useState(0);
  const recordChanged = useCallback(() => setRecordVersion(recorder.version), [recorder]);
  const saveTimer = useRef<number | undefined>(undefined);

  useEffect(installGestureTracking, []);

  // ---- history -----------------------------------------------------------
  /** The newest state, ahead of React's render: what the next edit builds on. */
  const live = useRef({ app: state, selections });
  const timelineRef = useRef<Timeline<HistoryDoc> | null>(null);
  if (!timelineRef.current) timelineRef.current = new Timeline<HistoryDoc>({ designs: state.designs, selections: {} });
  const timeline = timelineRef.current;
  const [historyTick, setHistoryTick] = useState(0);
  const bump = useCallback(() => setHistoryTick((t) => t + 1), []);

  /**
   * Apply a change now. With `edit` it becomes (or joins) an undo step;
   * without, it's a change that isn't an edit (switching tabs, opening a
   * contents tab) and the current step just takes it in.
   */
  const commit = useCallback(
    (app: AppState, sel: Selections, edit?: { key: string; label?: string }) => {
      const prev = live.current;
      if (app === prev.app && sel === prev.selections) return;
      live.current = { app, selections: sel };
      if (app !== prev.app) setState(app);
      if (sel !== prev.selections) setSelections(sel);
      if (app.designs === prev.app.designs && sel === prev.selections) return; // print settings, active tab
      const doc: HistoryDoc = { designs: app.designs, selections: sel };
      if (!edit) {
        timeline.amend(doc);
        return;
      }
      const label = edit.label ?? labelForKey(edit.key);
      timeline.record(doc, {
        key: edit.key,
        label,
        ...currentGesture(),
        at: Date.now(),
        designId: app.activeId,
      });
      if (recorder.active) {
        // The label the step ends up with: a batch names its step itself.
        const entry = timeline.entries[timeline.cursor];
        recorder.onRecord(entry.id, { designs: prev.app.designs, selections: prev.selections }, doc, entry.label || label, app.activeId, selRef.current);
        recordChanged();
      }
      bump();
    },
    [timeline, bump, recorder, recordChanged]
  );

  /** Change the app state (not as an undo step: callers that are edits use `edit`). */
  const setApp = useCallback(
    (fn: (prev: AppState) => AppState, edit?: { key: string; label?: string }) =>
      commit(fn(live.current.app), live.current.selections, edit),
    [commit]
  );

  /**
   * Run `fn` as one undo step called `label`: every edit it makes (layers,
   * masks, the selection…) undoes together.
   */
  const batch = useCallback(
    <T,>(label: string, fn: () => T): T => {
      try {
        return timeline.batch(label, fn);
      } finally {
        bump();
      }
    },
    [timeline, bump]
  );

  /**
   * Group everything until the returned function is called into one undo
   * step called `label` — an action playing, whose steps wait for filters to
   * render in between.
   */
  const beginGroup = useCallback(
    (label: string) => {
      const close = timeline.open(label);
      return () => {
        close();
        bump();
      };
    },
    [timeline, bump]
  );

  /** Start recording an action: from now on, edits and layer choices are kept. */
  const startRecording = useCallback(() => {
    recorder.start();
    recordChanged();
  }, [recorder, recordChanged]);

  /** Stop recording, and hand over what was recorded. */
  const stopRecording = useCallback((): RecItem[] => {
    const items = recorder.stop();
    recordChanged();
    return items;
  }, [recorder, recordChanged]);

  /** Run `fn`, an edit that is the command `cmd`: while recording, its step replays as that command. */
  const asCommand = useCallback(<T,>(cmd: ActionCommand, fn: () => T): T => {
    const out = recorder.asCommand(cmd, fn);
    if (recorder.active) recordChanged();
    return out;
  }, [recorder, recordChanged]);

  /** The newest step, to `extend` later (see Timeline.extend). */
  const mark = useCallback(() => timeline.mark(), [timeline]);
  /** Run `fn` as part of step `entry` (from `mark`) if nothing happened since; else as its own step. */
  const extend = useCallback(
    <T,>(entry: number | null, label: string, fn: () => T): T => {
      try {
        return timeline.extend(entry, label, fn);
      } finally {
        bump();
      }
    },
    [timeline, bump]
  );

  const scratchRef = useRef(scratch);
  scratchRef.current = scratch;
  const pager = useRef(new HistoryPager<HistoryDoc>());
  /** An undo/redo is reading its step back from a scratch disk. */
  const restoring = useRef(false);

  /** Show history entry `index`: undo, redo and the History panel all come here. */
  const restoreTo = useCallback(
    (index: number) => {
      if (restoring.current) return;
      const entry = timeline.entries[index];
      if (!entry || index === timeline.cursor) return;
      const viewId = timeline.designFor(index);
      const snapshot = entry.state;
      const apply = (restoredDesigns: LabelDesign[]) => {
        timeline.moveTo(index);
        if (recorder.active) {
          recorder.onRestore(entry.id);
          recordChanged();
        }
        const now = live.current;
        const designs = reconcileTabs(restoredDesigns, now.app.designs);
        const has = (id: string | null | undefined) => !!id && designs.some((d) => d.id === id);
        const fromTab = now.app.designs.find((d) => d.id === now.app.activeId)?.smartContentOf?.designId;
        const activeId = has(viewId)
          ? viewId
          : has(now.app.activeId)
            ? now.app.activeId
            : has(fromTab)
              ? fromTab!
              : designs[0]?.id ?? null;
        const sel: Selections = {};
        for (const [id, s] of Object.entries(snapshot.selections)) {
          const current = now.selections[id];
          sel[id] = !s ? null : !isPacked(s) ? s : current && peekPacked(current) === s ? current : unpackSelection(s);
        }
        const app = { ...now.app, designs, activeId };
        live.current = { app, selections: sel };
        // The step showing now holds what is live: in memory, with today's tabs.
        timeline.amend({ designs, selections: snapshot.selections });
        setState(app);
        setSelections(sel);
        breakGesture();
        const active = designs.find((d) => d.id === activeId);
        setSelectedIds((ids) =>
          ids.filter((id) => active?.elements.some((e) => e.id === id) || active?.groups?.some((g) => g.id === id))
        );
        bump();
      };
      const store = scratchRef.current;
      if (!store || !hasTokens(snapshot.designs)) return apply(snapshot.designs);
      // This step's images are on a scratch disk: read them back first. Edits
      // made meanwhile win — the step stays where it is for another try.
      restoring.current = true;
      const before = live.current;
      pageIn(snapshot.designs, store).then(
        (designs) => {
          restoring.current = false;
          if (timeline.entries[index]?.id === entry.id && live.current === before) apply(designs);
        },
        (error: unknown) => {
          restoring.current = false;
          store.reportError(
            `Couldn't read that undo step back from the scratch disk${error instanceof Error ? ` (${error.message})` : ""}. ` +
              "Steps before it can't be reached; Edit ▸ Clear undo history lets you carry on."
          );
        }
      );
    },
    [timeline, bump, recorder, recordChanged, setSelectedIds]
  );

  const undo = useCallback(() => restoreTo(timeline.cursor - 1), [restoreTo, timeline]);
  const redo = useCallback(() => restoreTo(timeline.cursor + 1), [restoreTo, timeline]);
  /** History panel: go to the state after entry `id`. */
  const jumpTo = useCallback((id: number) => restoreTo(timeline.indexOf(id)), [restoreTo, timeline]);
  const canUndo = historyTick >= 0 && timeline.canUndo;
  const canRedo = historyTick >= 0 && timeline.canRedo;
  /** The History panel's list, and which entry is showing. Changes identity with the history. */
  const history = useMemo(
    () => ({ items: timeline.items(), cursor: timeline.cursor }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [historyTick, timeline]
  );

  const stacks = useMemo<HistoryStacks<HistoryDoc>>(
    () => ({
      live: () => live.current.app.designs,
      stacks: () => timeline.stacks(),
      replace: (from, to) => timeline.replaceState(from, to),
    }),
    [timeline]
  );

  // Re-run paging when the history moves, or the scratch disks or how many
  // steps stay in memory change.
  const [scratchConfig, setScratchConfig] = useState("");
  useEffect(() => {
    if (!scratch) return;
    const read = () => setScratchConfig(`${scratch.active().join("\n")}|${scratch.keepRecent}`);
    read();
    return scratch.subscribe(read);
  }, [scratch]);
  useEffect(() => {
    const t = window.setTimeout(() => {
      // Steps in the past keep their selections packed (a few KB, not MB).
      timeline.mapInactive((doc) => {
        const packedSel = packAll(doc.selections);
        return packedSel === doc.selections ? doc : { ...doc, selections: packedSel };
      });
      if (scratch) void pager.current.run(stacks, scratch, { keepRecent: scratch.keepRecent, page: scratch.canWrite() });
    }, PAGE_DELAY_MS);
    return () => window.clearTimeout(t);
  }, [historyTick, scratchConfig, scratch, stacks, timeline]);

  /** What the undo history holds, in memory and on scratch disks. */
  const historyMemory = useCallback(
    (): HistoryMemory & { undo: number; redo: number } => ({
      ...pager.current.memory(stacks),
      undo: timeline.undoCount,
      redo: timeline.redoCount,
    }),
    [stacks, timeline]
  );

  /** Forget every undo and redo step (Photoshop's Purge ▸ Histories); their scratch files follow. */
  const clearHistory = useCallback(() => {
    timeline.reset({ designs: live.current.app.designs, selections: live.current.selections });
    bump();
  }, [timeline, bump]);

  /**
   * Replace everything with another project: one opened from a file, or an
   * autosaved version. `history: "reset"` starts the undo history over with
   * it (recovery at start-up: there is nothing sensible to undo to);
   * `"step"` makes it an undo step, so Undo brings back what was open.
   */
  const loadProject = useCallback(
    (doc: { state: AppState; selections: Selections; revision?: number }, opts: { label: string; history: "reset" | "step" }): AppState => {
      // A fresh object even when given the same one twice, so the load always registers.
      const app: AppState = { ...doc.state };
      if (doc.revision !== undefined) revisions.current?.set(app, doc.revision);
      if (opts.history === "step") {
        commit(app, doc.selections, { key: `load-project:${Date.now()}`, label: opts.label });
      } else {
        live.current = { app, selections: doc.selections };
        timeline.reset({ designs: app.designs, selections: doc.selections }, opts.label);
        opened.current = app;
        setState(app);
        setSelections(doc.selections);
        bump();
      }
      breakGesture();
      setSelectedIds([]);
      return app;
    },
    [commit, timeline, bump, setSelectedIds]
  );

  /** Nothing has been changed since the editor opened (or since a project was loaded over it at start-up). */
  const isUntouched = useCallback(() => live.current.app === opened.current && !timeline.canUndo && !timeline.canRedo, [timeline]);

  /** Replace one design's pixel selection, as an undo step called `label`. */
  const setSelectionOf = useCallback(
    (designId: string, value: Selection | null, label: string) => {
      const sel = live.current.selections;
      if ((sel[designId] ?? null) === value) return;
      commit(live.current.app, { ...sel, [designId]: value }, { key: `selection:${label}`, label });
    },
    [commit]
  );

  /**
   * The active design as the next edit will see it — ahead of the render, so
   * an operation right after another (in the same tick) builds on it.
   */
  const liveActive = useCallback((): LabelDesign | undefined => {
    const { designs, activeId } = live.current.app;
    return designs.find((d) => d.id === activeId) ?? designs[0];
  }, []);
  /** A layer of the active design as it is now (after edits not yet rendered). */
  const liveElement = useCallback((id: string) => liveActive()?.elements.find((e) => e.id === id), [liveActive]);
  const liveLayers = useCallback((): LayerState => {
    const d = liveActive();
    return { elements: d?.elements ?? [], groups: d?.groups ?? [] };
  }, [liveActive]);

  /** The last save was refused by the browser (storage full). */
  const [saveFailed, setSaveFailed] = useState(false);
  /** A save waiting for edits to settle; run early when the page is going away. */
  const pendingSave = useRef<(() => void) | null>(null);
  useEffect(() => {
    const save = () => {
      pendingSave.current = null;
      const ok = saveState(state);
      // Stamped only when the state went in: a refused save leaves the old stamp with the old state.
      if (ok) saveRevision(revision);
      setSaveFailed(!ok);
    };
    pendingSave.current = save;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(save, 300);
    return () => window.clearTimeout(saveTimer.current);
  }, [state, revision]);
  useEffect(() => {
    // A reload or a closed tab in the 300 ms after an edit must not lose that edit.
    const flush = () => pendingSave.current?.();
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  const activeDesign = useMemo(
    () => state.designs.find((d) => d.id === state.activeId) ?? state.designs[0],
    [state.designs, state.activeId]
  );

  const groups = useMemo(() => activeDesign?.groups ?? [], [activeDesign]);
  const layerState = useMemo<LayerState>(
    () => ({ elements: activeDesign?.elements ?? [], groups }),
    [activeDesign, groups]
  );

  // Drop selections that no longer exist (deleted, or a different design).
  // A selection holds element ids and group ids.
  const liveSelectedIds = useMemo(
    () =>
      selectedIds.filter(
        (id) => activeDesign?.elements.some((e) => e.id === id) || groups.some((g) => g.id === id)
      ),
    [selectedIds, activeDesign, groups]
  );
  const primaryId = liveSelectedIds.at(-1) ?? null;
  const selectedId = primaryId && !isGroupId(primaryId, groups) ? primaryId : null;

  const selected = useMemo(
    () => activeDesign?.elements.find((e) => e.id === selectedId) ?? null,
    [activeDesign, selectedId]
  );

  const selectedGroup = useMemo(
    () => (primaryId ? groups.find((g) => g.id === primaryId) ?? null : null),
    [groups, primaryId]
  );

  /** Every element the selection covers — a selected group counts as its members. */
  const selectedElements = useMemo(() => {
    const ids = new Set(expandSelection(liveSelectedIds, layerState));
    return activeDesign?.elements.filter((e) => ids.has(e.id)) ?? [];
  }, [activeDesign, liveSelectedIds, layerState]);

  /**
   * A selection the user made (a click, a marquee, Select All layers). While
   * recording it is a step: what an action works on depends on it.
   */
  const userSelect = useCallback(
    (next: string[] | ((ids: string[]) => string[]), all = false) => {
      const before = selRef.current;
      setSelectedIds(next);
      const after = selRef.current;
      if (!recorder.active || (after.length === before.length && after.every((id, i) => id === before[i]))) return;
      const { designs, activeId } = live.current.app;
      const design = designs.find((d) => d.id === activeId) ?? designs[0];
      if (!design) return;
      const layers = after.map((id) => design.elements.find((e) => e.id === id)?.name).filter((n): n is string => n !== undefined);
      const groupNames = after.map((id) => design.groups?.find((g) => g.id === id)?.name).filter((n): n is string => n !== undefined);
      recorder.onSelect({ kind: "select", designId: design.id, all, layers: all ? [] : layers, groups: all ? [] : groupNames });
      recordChanged();
    },
    [setSelectedIds, recorder, recordChanged]
  );

  const setSelectedId = useCallback(
    (id: string | null) => userSelect(id ? [id] : []),
    [userSelect]
  );

  const selectElement = useCallback((id: string, mode: SelectMode = "replace") => {
    userSelect((ids) => {
      if (mode === "replace") return [id];
      if (ids.includes(id)) {
        // Re-clicking with a modifier makes a layer primary (add) or drops it (toggle).
        const without = ids.filter((x) => x !== id);
        return mode === "toggle" ? without : [...without, id];
      }
      return [...ids, id];
    });
  }, [userSelect]);

  const setSelection = useCallback((ids: string[]) => userSelect(ids), [userSelect]);

  const selectAll = useCallback(
    () => userSelect(activeDesign?.elements.map((e) => e.id) ?? [], true),
    [activeDesign, userSelect]
  );

  /**
   * Apply `updater` to the active design, as an undo step: calls sharing `key`
   * within one gesture form one step (see lib/history.ts). `label` names it
   * in the History panel (it defaults to one read from the key). An updater
   * that changes nothing makes no step; a null key is a view change that
   * isn't an undo step at all.
   */
  const updateActive = useCallback(
    (updater: (design: LabelDesign) => LabelDesign, key: string | null, label?: string) => {
      const prev = live.current.app;
      // The design on screen: activeDesign falls back to the first one too.
      const targetId = prev.designs.some((d) => d.id === prev.activeId) ? prev.activeId : prev.designs[0]?.id;
      const at = Date.now();
      let changed = false;
      const designs = prev.designs.map((d) => {
        if (d.id !== targetId) return d;
        const next = updater(d);
        if (sameDesign(d, next)) return d;
        changed = true;
        // Stamped on every change, for "last edited" on the Home screen.
        return { ...fitPointText(d, next), updatedAt: at };
      });
      if (!changed) return;
      const active = designs.find((d) => d.id === targetId);
      // Editing a smart object's contents: the change reaches the document
      // (and every instance) at once, in the same undo step.
      const edited = active?.smartContentOf ? propagateContentEdits(designs, active.id) : designs;
      // An edit to a linked layer reaches the same layer on the other designs, in the same undo step.
      const next = { ...prev, designs: key === null ? edited : carryLinked(prev.designs, edited, targetId) };
      // A null key: a change that isn't an edit (a group folded open), so no undo step.
      commit(next, live.current.selections, key === null ? undefined : { key, label });
    },
    [commit]
  );

  /**
   * Apply `updater` to every design at once, as one undo step — Find and
   * Replace across designs, linking layers. It returns a design unchanged
   * where it has nothing to do. `localIds` are layers whose changes stay
   * where they are instead of reaching their linked layers; `sync: false`
   * carries nothing at all. False when nothing changed.
   */
  const editDesigns = useCallback(
    (
      updater: (design: LabelDesign) => LabelDesign,
      key: string,
      label?: string,
      opts: { localIds?: ReadonlySet<string>; sync?: boolean } = {}
    ): boolean => {
      const prev = live.current.app;
      const at = Date.now();
      const touched: string[] = [];
      let designs = prev.designs.map((d) => {
        const next = updater(d);
        if (next === d || sameDesign(d, next)) return d;
        touched.push(d.id);
        return { ...fitPointText(d, next), updatedAt: at };
      });
      if (touched.length === 0) return false;
      // Smart object contents open in a tab flow back into their document, as any edit there does.
      for (const id of touched) {
        if (designs.find((d) => d.id === id)?.smartContentOf) designs = propagateContentEdits(designs, id);
      }
      if (opts.sync !== false) designs = carryLinked(prev.designs, designs, prev.activeId, opts.localIds);
      commit({ ...prev, designs }, live.current.selections, { key, label });
      return true;
    },
    [commit]
  );

  const patchDesign = useCallback(
    (patch: Partial<LabelDesign>) =>
      updateActive((d) => patched(d, patch), `design:${Object.keys(patch).sort().join()}`),
    [updateActive]
  );

  /** Replace the active design's guides. Calls sharing `key` in quick succession form one undo step. */
  const setGuides = useCallback(
    (guides: Guide[], key: string) =>
      updateActive((d) => {
        const { guides: _old, ...rest } = d;
        void _old;
        return guides.length ? { ...rest, guides } : rest;
      }, key),
    [updateActive]
  );

  /** Apply a structural layer operation (groups and order) to the active design. */
  const updateLayers = useCallback(
    (op: (layers: LayerState) => LayerState, key: string, label?: string) =>
      updateActive(
        (design) => {
          const next = op({ elements: design.elements, groups: design.groups ?? [] });
          const { groups: _old, ...rest } = design;
          void _old;
          // Contents nothing points at any more (a deleted smart object) go too.
          return pruneSources({ ...rest, elements: next.elements, ...(next.groups.length ? { groups: next.groups } : {}) });
        },
        key,
        label
      ),
    [updateActive]
  );

  const patchElement = useCallback(
    (id: string, patch: Partial<LabelElement>, label?: string) =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((element) =>
            element.id === id ? patched(element, patch as Partial<typeof element>) : element
          ),
        }),
        `patch:${id}:${Object.keys(patch).sort().join()}`,
        label
      ),
    [updateActive]
  );

  /**
   * Patch several layers as one undo step. `key` groups a stream of calls —
   * every pointer move of one drag, say — into that single step.
   */
  const patchElements = useCallback(
    (patches: Record<string, Partial<LabelElement>>, key = "patch-many", label?: string) =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((element) =>
            patches[element.id] ? patched(element, patches[element.id] as Partial<typeof element>) : element
          ),
        }),
        `${key}:${Object.keys(patches).sort().join()}`,
        label
      ),
    [updateActive]
  );

  /**
   * Patch one layer and the design together, as a single undo step — the
   * Layer Style dialog's OK, which may also move the design's global light.
   */
  const patchElementAndDesign = useCallback(
    (id: string, patch: Partial<LabelElement>, designPatch: Partial<LabelDesign>) =>
      updateActive(
        (design) => ({
          ...design,
          ...designPatch,
          elements: design.elements.map((element) => (element.id === id ? ({ ...element, ...patch } as LabelElement) : element)),
        }),
        `patch+design:${id}:${Date.now()}`
      ),
    [updateActive]
  );

  const moveElement = useCallback(
    (id: string, x: number, y: number) => patchElements({ [id]: { x, y } }, "move"),
    [patchElements]
  );

  /**
   * Add a layer. `overrides` place it (a drawn box) or style it (tool
   * defaults). Like Photoshop, it lands just above the selected layer — inside
   * the selected group, if a group is selected.
   */
  const addElement = useCallback(
    (type: ElementType, overrides: Partial<LabelElement> = {}): string | null => {
      const design = liveActive();
      if (!design || design.elements.length >= MAX_ELEMENTS) return null;
      const element = { ...createElement(type, design), ...overrides } as LabelElement;
      element.id = newId();
      delete element.groupId;
      const anchor = primaryId;
      updateLayers((layers) => {
        const appended = { ...layers, elements: [...layers.elements, element] };
        if (!anchor) return appended;
        const into = isGroupId(anchor, layers.groups);
        return moveItems(appended, [element.id], anchor, into ? "inside" : "above");
      }, `add:${element.id}`, ADD_LABELS[type] ?? "New Layer");
      setSelectedIds([element.id]);
      return element.id;
    },
    [liveActive, updateLayers, primaryId, setSelectedIds]
  );

  /** Delete layers and groups (a group goes with everything in it). */
  const deleteElements = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      updateLayers((layers) => deleteItems(layers, ids), `delete:${ids.join()}:${Date.now()}`);
      setSelectedIds((current) => current.filter((id) => !ids.includes(id)));
    },
    [updateLayers, setSelectedIds]
  );

  const deleteElement = useCallback((id: string) => deleteElements([id]), [deleteElements]);

  /** Duplicate layers and groups; the copies become the selection. */
  const duplicateElements = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const layers = liveLayers();
      const room = MAX_ELEMENTS - layers.elements.length;
      if (expandSelection(ids, layers).length > room) return;
      // Ids are generated outside the updater so a double-invoked updater
      // still produces the same copies.
      const pool: string[] = Array.from({ length: 200 }, () => newId());
      let used = 0;
      const makeId = () => pool[used++] ?? newId();
      const preview = duplicateItems(layers, ids, makeId);
      updateLayers(() => ({ elements: preview.elements, groups: preview.groups }), `duplicate:${Date.now()}`);
      setSelectedIds(preview.copies);
    },
    [updateLayers, liveLayers, setSelectedIds]
  );

  const duplicateElement = useCallback(
    (id: string) => duplicateElements([id]),
    [duplicateElements]
  );

  /** Put the selection in a new group (Ctrl+G). Returns the group id. */
  const groupSelection = useCallback(
    (ids: string[]): string | null => {
      if (ids.length === 0) return null;
      const n = liveLayers().groups.length + 1;
      const group: LayerGroup = { id: newId(), name: `Group ${n}`, visible: true, collapsed: false };
      updateLayers((layers) => groupItems(layers, ids, group), `group:${group.id}`);
      setSelectedIds([group.id]);
      return group.id;
    },
    [updateLayers, liveLayers, setSelectedIds]
  );

  /** Dissolve groups (Ctrl+Shift+G); their contents stay selected. */
  const ungroupSelection = useCallback(
    (ids: string[]) => {
      const layers = liveLayers();
      const targets = ids.filter((id) => isGroupId(id, layers.groups));
      if (targets.length === 0) return;
      const children = layers.elements
        .filter((e) => e.groupId && targets.includes(e.groupId))
        .map((e) => e.id)
        .concat(layers.groups.filter((g) => g.parentId && targets.includes(g.parentId)).map((g) => g.id));
      updateLayers(
        (layers) => targets.reduce((acc, id) => ungroup(acc, id), layers),
        `ungroup:${targets.join()}`
      );
      setSelectedIds(children);
    },
    [updateLayers, liveLayers, setSelectedIds]
  );

  const patchGroup = useCallback(
    (id: string, patch: Partial<LayerGroup>) => {
      const keys = Object.keys(patch).sort().join();
      updateActive(
        (design) => ({
          ...design,
          groups: (design.groups ?? []).map((g) => (g.id === id ? patched(g, patch) : g)),
        }),
        // Folding a group open or shut is how the Layers panel looks, not an edit.
        keys === "collapsed" ? null : `group-patch:${id}:${keys}`
      );
    },
    [updateActive]
  );

  /** Drag-and-drop in the Layers panel. */
  const moveLayers = useCallback(
    (ids: string[], targetId: string, position: DropPosition) =>
      updateLayers((layers) => moveItems(layers, ids, targetId, position), `drop:${Date.now()}`),
    [updateLayers]
  );

  /** Edit one layer's effect stack. */
  const updateEffects = useCallback(
    (id: string, fn: (effects: LayerEffect[]) => LayerEffect[], label = "Effects") =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((e) => {
            if (e.id !== id || (e.type !== "image" && e.type !== "raster")) return e;
            const effects = fn(e.effects ?? []);
            const { effects: _old, ...rest } = e;
            void _old;
            return (effects.length ? { ...rest, effects } : rest) as LabelElement;
          }),
        }),
        `effects:${id}`,
        label
      ),
    [updateActive]
  );

  /* ---- smart objects ------------------------------------------------------ */

  /** A pool of ids made outside an updater, so a double-invoked updater makes the same ones. */
  const idPool = () => {
    const pool: string[] = Array.from({ length: 400 }, () => newId());
    let used = 0;
    return () => pool[used++] ?? newId();
  };

  /** Layer ▸ Smart Objects ▸ Convert to Smart Object. Returns the new layer's id. */
  const convertSelectionToSmartObject = useCallback(
    (ids: string[], name?: string): string | null => {
      const design = liveActive();
      if (!design) return null;
      const makeId = idPool();
      const preview = convertToSmartObject(
        { elements: design.elements, groups: design.groups ?? [], smartObjects: design.smartObjects ?? [] },
        ids,
        makeId,
        name
      );
      if (!preview) return null;
      updateActive((d) => {
        const { groups: _g, ...rest } = d;
        void _g;
        return {
          ...rest,
          elements: preview.elements,
          ...(preview.groups.length ? { groups: preview.groups } : {}),
          smartObjects: preview.smartObjects,
        };
      }, `smart-convert:${preview.id}`);
      setSelectedIds([preview.id]);
      return preview.id;
    },
    [liveActive, updateActive, setSelectedIds]
  );

  /**
   * Layer ▸ Smart Objects ▸ New Smart Object via Copy: a copy with contents
   * of its own, not linked to the original.
   */
  const smartObjectViaCopy = useCallback(
    (id: string): string | null => {
      const design = liveActive();
      const el = design?.elements.find((e) => e.id === id);
      if (!design || !isSmartObject(el)) return null;
      if (design.elements.length >= MAX_ELEMENTS) return null;
      const makeId = idPool();
      const clone = cloneSource(design.smartObjects ?? [], el.sourceId, makeId);
      if (!clone) return null;
      const copyId = makeId();
      updateActive((d) => {
        const at = d.elements.findIndex((e) => e.id === id);
        const copy = { ...el, id: copyId, name: `${el.name} copy`, sourceId: clone.id };
        return {
          ...d,
          elements: [...d.elements.slice(0, at + 1), copy, ...d.elements.slice(at + 1)],
          smartObjects: [...(d.smartObjects ?? []), ...clone.added],
        };
      }, `smart-copy:${copyId}`);
      setSelectedIds([copyId]);
      return copyId;
    },
    [liveActive, updateActive, setSelectedIds]
  );

  /** Layer ▸ Smart Objects ▸ Convert to Layers. Returns the group the layers come back in. */
  const smartObjectToLayers = useCallback(
    (id: string): string | null => {
      const design = liveActive();
      if (!design) return null;
      const makeId = idPool();
      const next = convertToLayers(
        { elements: design.elements, groups: design.groups ?? [], smartObjects: design.smartObjects ?? [] },
        id,
        makeId
      );
      if (!next) return null;
      if (next.elements.length > MAX_ELEMENTS) return null;
      updateActive((d) => {
        const { groups: _g, ...rest } = d;
        void _g;
        return pruneSources({
          ...rest,
          elements: next.elements,
          ...(next.groups.length ? { groups: next.groups } : {}),
          smartObjects: next.smartObjects,
        });
      }, `smart-unpack:${id}`);
      setSelectedIds([next.groupId]);
      return next.groupId;
    },
    [liveActive, updateActive, setSelectedIds]
  );

  /**
   * Replace a source's contents (Replace Contents…): every linked instance
   * changes. If the size changes, each instance keeps its scale, so its box
   * grows or shrinks with the new contents.
   */
  const replaceSmartSource = useCallback(
    (sourceId: string, patch: Partial<Omit<SmartObjectSource, "id">>) =>
      updateActive((d) => {
        const old = (d.smartObjects ?? []).find((s) => s.id === sourceId);
        if (!old) return d;
        const next = { ...old, ...patch };
        const kx = next.width / old.width;
        const ky = next.height / old.height;
        const resize = (els: LabelElement[]) =>
          els.map((e) =>
            isSmartObject(e) && e.sourceId === sourceId && (kx !== 1 || ky !== 1)
              ? { ...e, x: e.x + (e.width - e.width * kx) / 2, y: e.y + (e.height - e.height * ky) / 2, width: e.width * kx, height: e.height * ky }
              : e
          );
        return {
          ...d,
          elements: resize(d.elements),
          smartObjects: (d.smartObjects ?? []).map((s) => (s.id === sourceId ? next : { ...s, elements: resize(s.elements) })),
        };
      }, `smart-replace:${sourceId}:${Date.now()}`),
    [updateActive]
  );

  /**
   * Patch a layer from its current state — safe to call right after another
   * change in the same tick (a smart object that was just created).
   */
  const updateElement = useCallback(
    (id: string, fn: (el: LabelElement) => Partial<LabelElement> | null, key: string, label?: string) =>
      updateActive(
        (d) => ({
          ...d,
          elements: d.elements.map((e) => {
            if (e.id !== id) return e;
            const patch = fn(e);
            return patch ? patched(e, patch as Partial<typeof e>) : e;
          }),
        }),
        `${key}:${id}`,
        label
      ),
    [updateActive]
  );

  /** Swap a layer for another one in place (Rasterize), keeping its id and place. */
  const replaceElement = useCallback(
    (id: string, element: LabelElement, key = "replace") =>
      updateActive(
        (d) => pruneSources({ ...d, elements: d.elements.map((e) => (e.id === id ? ({ ...element, id } as LabelElement) : e)) }),
        `${key}:${id}:${Date.now()}`
      ),
    [updateActive]
  );

  /**
   * Edit Contents: open the smart object's contents in a tab of their own.
   * Returns the tab's design id. An already open one is reused.
   */
  const openSmartContents = useCallback(
    (id: string): string | null => {
      const design = liveActive();
      const el = design?.elements.find((e) => e.id === id);
      if (!design || !isSmartObject(el)) return null;
      const source = findSource(design.smartObjects, el.sourceId);
      if (!source) return null;
      const open = live.current.app.designs.find(
        (d) => d.smartContentOf?.designId === design.id && d.smartContentOf.sourceId === source.id
      );
      if (open) {
        setApp((prev) => ({ ...prev, activeId: open.id }));
        setSelectedIds([]);
        return open.id;
      }
      if (live.current.app.designs.length >= MAX_DESIGNS) return null;
      const contents = openContentsDesign(design, source, newId());
      // Opening contents isn't an edit: nothing to undo.
      setApp((prev) => ({ ...prev, designs: [...prev.designs, contents], activeId: contents.id }));
      setSelectedIds([]);
      return contents.id;
    },
    [liveActive, setApp, setSelectedIds]
  );

  /** Close a contents tab. Its edits are already on the document; this just drops the tab. */
  const closeSmartContents = useCallback((id: string) => {
    setApp((prev) => {
      const tab = prev.designs.find((d) => d.id === id);
      if (!tab?.smartContentOf) return prev;
      // Contents opened from inside these contents close with them.
      const gone = new Set([id]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const d of prev.designs) {
          if (d.smartContentOf && gone.has(d.smartContentOf.designId) && !gone.has(d.id)) {
            gone.add(d.id);
            grew = true;
          }
        }
      }
      const designs = prev.designs.filter((d) => !gone.has(d.id));
      const parent = designs.find((d) => d.id === tab.smartContentOf?.designId);
      return {
        ...prev,
        designs,
        activeId: gone.has(prev.activeId ?? "") ? parent?.id ?? designs[0]?.id ?? null : prev.activeId,
      };
    });
    setSelectedIds([]);
  }, [setApp, setSelectedIds]);

  /** Move a layer or group one step through the stacking order, within its group. */
  const reorderElement = useCallback(
    (id: string, direction: -1 | 1) =>
      updateLayers((layers) => stepItem(layers, id, direction), `reorder:${id}:${Date.now()}`),
    [updateLayers]
  );

  /** Bring to front / send to back, within each item's own group. */
  const arrangeElements = useCallback(
    (ids: string[], to: ArrangeTo) =>
      updateLayers((layers) => arrangeItems(layers, ids, to), `arrange:${Date.now()}`),
    [updateLayers]
  );

  /** Show or hide a layer or a whole group. */
  const toggleVisible = useCallback(
    (id: string) =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((e) => (e.id === id ? { ...e, visible: !e.visible } : e)),
          ...(design.groups
            ? { groups: design.groups.map((g) => (g.id === id ? { ...g, visible: !g.visible } : g)) }
            : {}),
        }),
        `visible:${id}:${Date.now()}`
      ),
    [updateActive]
  );

  /** Show or hide several layers or groups at once; calls sharing `key` are one undo step. */
  const setVisibility = useCallback(
    (ids: string[], visible: boolean, key = `visible:${Date.now()}`) =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((e) => (ids.includes(e.id) && e.visible !== visible ? { ...e, visible } : e)),
          ...(design.groups
            ? { groups: design.groups.map((g) => (ids.includes(g.id) && g.visible !== visible ? { ...g, visible } : g)) }
            : {}),
        }),
        key
      ),
    [updateActive]
  );

  /** What was showing before the last solo, so soloing again puts it back. */
  const soloMemo = useRef<{ designId: string; id: string; shown: Record<string, boolean> } | null>(null);

  /**
   * Alt-click an eye: show only that layer (or group), hiding everything
   * else. Doing it again restores what was showing before.
   */
  const soloVisible = useCallback(
    (id: string) => {
      const d = liveActive();
      if (!d) return;
      const groups = d.groups ?? [];
      const layers: LayerState = { elements: d.elements, groups };
      const group = isGroupId(id, groups);
      if (!group && !d.elements.some((e) => e.id === id)) return;
      // A soloed group keeps its contents as they were; a soloed layer shows.
      const inside = new Set(group ? membersOf(id, layers) : []);
      const insideGroups = new Set(groups.filter((g) => ancestorChain(g.parentId, groups).includes(id)).map((g) => g.id));
      const open = new Set([id, ...ancestorsOfItem(id, layers)]);
      const target: Record<string, boolean> = {};
      for (const e of d.elements) target[e.id] = e.id === id ? true : inside.has(e.id) ? e.visible : false;
      for (const g of groups) target[g.id] = open.has(g.id) ? true : insideGroups.has(g.id) ? g.visible : false;
      const current: Record<string, boolean> = {};
      for (const item of [...d.elements, ...groups]) current[item.id] = item.visible;

      const soloed = Object.keys(target).every((k) => target[k] === current[k]);
      const memo = soloMemo.current;
      let shown = target;
      if (soloed) {
        // Already alone: bring back what the solo hid (or, with nothing remembered, everything).
        const saved = memo && memo.designId === d.id && memo.id === id ? memo.shown : {};
        shown = Object.fromEntries(Object.keys(current).map((k) => [k, saved[k] ?? true]));
        soloMemo.current = null;
      } else {
        soloMemo.current = { designId: d.id, id, shown: current };
      }
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((e) =>
            shown[e.id] !== undefined && shown[e.id] !== e.visible ? { ...e, visible: shown[e.id] } : e
          ),
          ...(design.groups
            ? {
                groups: design.groups.map((g) =>
                  shown[g.id] !== undefined && shown[g.id] !== g.visible ? { ...g, visible: shown[g.id] } : g
                ),
              }
            : {}),
        }),
        `solo:${id}:${Date.now()}`
      );
    },
    [liveActive, updateActive]
  );

  const selectDesign = useCallback(
    (id: string) => {
      setApp((prev) => (prev.activeId === id ? prev : { ...prev, activeId: id }));
      setSelectedIds([]);
    },
    [setApp, setSelectedIds]
  );

  const addDesign = useCallback(
    (design: LabelDesign) => {
      setApp(
        (prev) =>
          prev.designs.length >= MAX_DESIGNS
            ? prev
            : { ...prev, designs: [...prev.designs, { ...design, updatedAt: design.updatedAt ?? Date.now() }], activeId: design.id },
        { key: `add-design:${design.id}`, label: "New Document" }
      );
      setSelectedIds([]);
    },
    [setApp, setSelectedIds]
  );

  const duplicateDesign = useCallback(() => {
    const d = liveActive();
    if (!d) return;
    const copy: LabelDesign = {
      ...d,
      id: newId(),
      name: `${d.name} copy`,
      // Element ids change; group ids can stay, they are scoped to the design.
      elements: d.elements.map((e) => ({ ...e, id: newId() })),
    };
    addDesign(copy);
  }, [liveActive, addDesign]);

  const deleteDesign = useCallback(
    (id: string) => {
      setApp((prev) => {
        // Never leave the app with nothing to edit.
        if (prev.designs.length <= 1) return prev;
        // Contents opened from this design close with it.
        const designs = prev.designs.filter((d) => d.id !== id && d.smartContentOf?.designId !== id);
        return {
          ...prev,
          designs,
          activeId: prev.activeId === id ? designs[0].id : prev.activeId,
        };
      }, { key: `delete-design:${id}:${Date.now()}`, label: "Close Document" });
      setSelectedIds([]);
    },
    [setApp, setSelectedIds]
  );

  const addFont = useCallback(
    (font: CustomFont) =>
      updateActive((design) => {
        const fonts = design.fonts ?? [];
        if (fonts.length >= MAX_FONTS) return design;
        // Re-uploading the same family and weight replaces it rather than
        // stacking a second face the browser would have to choose between.
        const without = fonts.filter(
          (f) => !(f.family === font.family && f.weight === font.weight && f.style === font.style)
        );
        return { ...design, fonts: [...without, font] };
      }, `font:${font.id}`),
    [updateActive]
  );

  const removeFont = useCallback(
    (id: string) => {
      unregisterCustomFont(id);
      updateActive(
        (design) => ({
          ...design,
          fonts: (design.fonts ?? []).filter((f) => f.id !== id),
        }),
        `remove-font:${id}`
      );
    },
    [updateActive]
  );

  const setPrint = useCallback(
    (patch: Partial<PrintSettings>) =>
      setApp((prev) => ({ ...prev, print: { ...prev.print, ...patch } })),
    [setApp]
  );

  /** Merge imported designs alongside the existing ones, never replacing them. */
  const importJson = useCallback(
    (text: string): number => {
      const { designs: imported, print } = parseImport(text);
      const room = Math.max(0, MAX_DESIGNS - live.current.app.designs.length);
      const existingIds = new Set(live.current.app.designs.map((d) => d.id));
      const fresh = imported
        .slice(0, room)
        .map((design) => (existingIds.has(design.id) ? { ...design, id: newId() } : design));
      if (!fresh.length) return 0;
      setApp(
        (prev) => ({
          ...prev,
          designs: [...prev.designs, ...fresh],
          activeId: fresh[0].id,
          print: print ?? prev.print,
        }),
        { key: `import:${Date.now()}`, label: "Import" }
      );
      setSelectedIds([]);
      return fresh.length;
    },
    [setApp, setSelectedIds]
  );

  const exportJson = useCallback(
    (scope: "active" | "all" = "all") =>
      exportState(scope === "all" ? state.designs : [activeDesign], state.print),
    [state.designs, state.print, activeDesign]
  );

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const recorded = useMemo(() => [...recorder.items], [recordVersion, recorder]);

  return {
    state,
    activeDesign,
    selected,
    selectedId,
    selectedIds: liveSelectedIds,
    selectedElements,
    selectedGroup,
    groups,
    layerState,
    groupSelection,
    ungroupSelection,
    patchGroup,
    moveLayers,
    updateEffects,
    convertSelectionToSmartObject,
    smartObjectViaCopy,
    smartObjectToLayers,
    replaceSmartSource,
    updateElement,
    replaceElement,
    openSmartContents,
    closeSmartContents,
    setSelectedId,
    selectElement,
    setSelection,
    selectAll,
    patchDesign,
    /** Change the active design with a function of its latest state; calls sharing `key` form one undo step. */
    updateDesign: updateActive,
    editDesigns,
    beginGroup,
    startRecording,
    stopRecording,
    asCommand,
    /** Recording an action right now. */
    recording: recordVersion >= 0 && recorder.active,
    /** What has been recorded so far; changes identity as it grows. */
    recorded,
    setGuides,
    patchElement,
    patchElements,
    patchElementAndDesign,
    moveElement,
    addElement,
    deleteElement,
    deleteElements,
    duplicateElement,
    duplicateElements,
    reorderElement,
    arrangeElements,
    toggleVisible,
    setVisibility,
    soloVisible,
    selectDesign,
    addDesign,
    duplicateDesign,
    deleteDesign,
    setPrint,
    addFont,
    removeFont,
    importJson,
    exportJson,
    undo,
    redo,
    canUndo,
    canRedo,
    /** The History panel's entries and which one is showing. */
    history,
    /** Show the state after history entry `id` (History panel click). */
    jumpTo,
    /** Run `fn` as one undo step called `label`. */
    batch,
    mark,
    extend,
    liveElement,
    /** Every design's pixel selection; useSelection reads and writes it here so it's part of history. */
    selections,
    setSelectionOf,
    saveFailed,
    historyMemory,
    clearHistory,
    /** When the designs and print run were last changed (ms since 1970). */
    revision,
    loadProject,
    isUntouched,
  };
};
