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
  loadState,
  MAX_DESIGNS,
  MAX_ELEMENTS,
  MAX_FONTS,
  parseImport,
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

/** What undo restores. Print settings are a run parameter, not the design. */
interface Snapshot {
  designs: LabelDesign[];
  activeId: string | null;
}

const HISTORY_LIMIT = 100;
/** Wait for edits to settle before moving old undo steps to a scratch disk. */
const PAGE_DELAY_MS = 800;
/**
 * Edits with the same key arriving closer together than this collapse into
 * one undo step, so a drag or a burst of typing undoes in one go.
 */
const COALESCE_MS = 700;

export type SelectMode = "replace" | "toggle" | "add";
export type ArrangeTo = "front" | "back";

/**
 * Owns all design state and persists it to localStorage, debounced so that
 * dragging an element does not write on every pointer move.
 *
 * With a scratch store, undo steps older than `scratch.keepRecent` have their
 * images moved out of memory onto the scratch disks (see scratch/pager.ts).
 */
export const useDesigns = (scratch?: ScratchStore) => {
  const [state, setState] = useState<AppState>(initialState);
  /** Ordered: the last id is the primary selection the properties show. */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const saveTimer = useRef<number | undefined>(undefined);

  // ---- history -----------------------------------------------------------
  const stateRef = useRef(state);
  stateRef.current = state;
  const past = useRef<Snapshot[]>([]);
  const future = useRef<Snapshot[]>([]);
  const lastRecord = useRef<{ key: string; at: number } | null>(null);
  const [historyTick, setHistoryTick] = useState(0);

  /**
   * Remember the current designs before a change. Called outside the state
   * updater so React's double-invoked updaters never record twice.
   */
  const record = useCallback((key: string) => {
    const now = Date.now();
    const last = lastRecord.current;
    lastRecord.current = { key, at: now };
    if (last && last.key === key && now - last.at < COALESCE_MS) return;
    const { designs, activeId } = stateRef.current;
    past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), { designs, activeId }];
    future.current = [];
    setHistoryTick((t) => t + 1);
  }, []);

  const scratchRef = useRef(scratch);
  scratchRef.current = scratch;
  const pager = useRef(new HistoryPager<Snapshot>());
  /** An undo/redo is reading its step back from a scratch disk. */
  const restoring = useRef(false);

  const restore = useCallback((from: React.MutableRefObject<Snapshot[]>, to: React.MutableRefObject<Snapshot[]>) => {
    if (restoring.current) return;
    const snapshot = from.current.at(-1);
    if (!snapshot) return;
    const apply = (designsToRestore: LabelDesign[]) => {
      from.current = from.current.slice(0, -1);
      const { designs, activeId } = stateRef.current;
      to.current = [...to.current, { designs, activeId }];
      lastRecord.current = null;
      setState((prev) => ({ ...prev, designs: designsToRestore, activeId: snapshot.activeId }));
      const active = designsToRestore.find((d) => d.id === snapshot.activeId);
      setSelectedIds((ids) => ids.filter((id) => active?.elements.some((e) => e.id === id)));
      setHistoryTick((t) => t + 1);
    };
    const store = scratchRef.current;
    if (!store || !hasTokens(snapshot.designs)) return apply(snapshot.designs);
    // This step's images are on a scratch disk: read them back first. Edits
    // made meanwhile win — the step stays on the stack for another try.
    restoring.current = true;
    const before = stateRef.current;
    pageIn(snapshot.designs, store).then(
      (designs) => {
        restoring.current = false;
        if (from.current.at(-1) === snapshot && stateRef.current === before) apply(designs);
      },
      (error: unknown) => {
        restoring.current = false;
        store.reportError(
          `Couldn't read that undo step back from the scratch disk${error instanceof Error ? ` (${error.message})` : ""}. ` +
            "Steps before it can't be reached; Edit ▸ Clear undo history lets you carry on."
        );
      }
    );
  }, []);

  const undo = useCallback(() => restore(past, future), [restore]);
  const redo = useCallback(() => restore(future, past), [restore]);
  const canUndo = historyTick >= 0 && past.current.length > 0;
  const canRedo = historyTick >= 0 && future.current.length > 0;

  const stacks = useMemo<HistoryStacks<Snapshot>>(
    () => ({
      live: () => stateRef.current.designs,
      stacks: () => [past.current, future.current],
      replace: (from, to) => {
        past.current = past.current.map((s) => (s === from ? to : s));
        future.current = future.current.map((s) => (s === from ? to : s));
      },
    }),
    []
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
    if (!scratch) return;
    const t = window.setTimeout(
      () => void pager.current.run(stacks, scratch, { keepRecent: scratch.keepRecent, page: scratch.canWrite() }),
      PAGE_DELAY_MS
    );
    return () => window.clearTimeout(t);
  }, [historyTick, scratchConfig, scratch, stacks]);

  /** What the undo history holds, in memory and on scratch disks. */
  const historyMemory = useCallback(
    (): HistoryMemory & { undo: number; redo: number } => ({
      ...pager.current.memory(stacks),
      undo: past.current.length,
      redo: future.current.length,
    }),
    [stacks]
  );

  /** Forget every undo and redo step (Photoshop's Purge ▸ Histories); their scratch files follow. */
  const clearHistory = useCallback(() => {
    past.current = [];
    future.current = [];
    lastRecord.current = null;
    setHistoryTick((t) => t + 1);
  }, []);

  /** The last save was refused by the browser (storage full). */
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => setSaveFailed(!saveState(state)), 300);
    return () => window.clearTimeout(saveTimer.current);
  }, [state]);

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

  const setSelectedId = useCallback(
    (id: string | null) => setSelectedIds(id ? [id] : []),
    []
  );

  const selectElement = useCallback((id: string, mode: SelectMode = "replace") => {
    setSelectedIds((ids) => {
      if (mode === "replace") return [id];
      if (ids.includes(id)) {
        // Re-clicking with a modifier makes a layer primary (add) or drops it (toggle).
        const without = ids.filter((x) => x !== id);
        return mode === "toggle" ? without : [...without, id];
      }
      return [...ids, id];
    });
  }, []);

  const setSelection = useCallback((ids: string[]) => setSelectedIds(ids), []);

  const selectAll = useCallback(
    () => setSelectedIds(activeDesign?.elements.map((e) => e.id) ?? []),
    [activeDesign]
  );

  /** Apply `updater` to the active design only. */
  const updateActive = useCallback(
    (updater: (design: LabelDesign) => LabelDesign, key: string) => {
      record(key);
      const at = Date.now();
      setState((prev) => {
        // Stamped on every change, for "last edited" on the Home screen.
        const designs = prev.designs.map((d) =>
          d.id === prev.activeId ? { ...fitPointText(d, updater(d)), updatedAt: at } : d
        );
        const active = designs.find((d) => d.id === prev.activeId);
        // Editing a smart object's contents: the change reaches the document
        // (and every instance) at once, in the same undo step.
        return { ...prev, designs: active?.smartContentOf ? propagateContentEdits(designs, active.id) : designs };
      });
    },
    [record]
  );

  const patchDesign = useCallback(
    (patch: Partial<LabelDesign>) =>
      updateActive((d) => ({ ...d, ...patch }), `design:${Object.keys(patch).sort().join()}`),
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
    (op: (layers: LayerState) => LayerState, key: string) =>
      updateActive((design) => {
        const next = op({ elements: design.elements, groups: design.groups ?? [] });
        const { groups: _old, ...rest } = design;
        void _old;
        // Contents nothing points at any more (a deleted smart object) go too.
        return pruneSources({ ...rest, elements: next.elements, ...(next.groups.length ? { groups: next.groups } : {}) });
      }, key),
    [updateActive]
  );

  const patchElement = useCallback(
    (id: string, patch: Partial<LabelElement>) =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((element) =>
            element.id === id ? ({ ...element, ...patch } as LabelElement) : element
          ),
        }),
        `patch:${id}:${Object.keys(patch).sort().join()}`
      ),
    [updateActive]
  );

  /**
   * Patch several layers as one undo step. `key` groups a stream of calls —
   * every pointer move of one drag, say — into that single step.
   */
  const patchElements = useCallback(
    (patches: Record<string, Partial<LabelElement>>, key = "patch-many") =>
      updateActive(
        (design) => ({
          ...design,
          elements: design.elements.map((element) =>
            patches[element.id]
              ? ({ ...element, ...patches[element.id] } as LabelElement)
              : element
          ),
        }),
        `${key}:${Object.keys(patches).sort().join()}`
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
      if ((activeDesign?.elements.length ?? 0) >= MAX_ELEMENTS) return null;
      const element = { ...createElement(type, activeDesign), ...overrides } as LabelElement;
      element.id = newId();
      delete element.groupId;
      const anchor = primaryId;
      updateLayers((layers) => {
        const appended = { ...layers, elements: [...layers.elements, element] };
        if (!anchor) return appended;
        const into = isGroupId(anchor, layers.groups);
        return moveItems(appended, [element.id], anchor, into ? "inside" : "above");
      }, `add:${element.id}`);
      setSelectedIds([element.id]);
      return element.id;
    },
    [activeDesign, updateLayers, primaryId]
  );

  /** Delete layers and groups (a group goes with everything in it). */
  const deleteElements = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      updateLayers((layers) => deleteItems(layers, ids), `delete:${ids.join()}:${Date.now()}`);
      setSelectedIds((current) => current.filter((id) => !ids.includes(id)));
    },
    [updateLayers]
  );

  const deleteElement = useCallback((id: string) => deleteElements([id]), [deleteElements]);

  /** Duplicate layers and groups; the copies become the selection. */
  const duplicateElements = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const room = MAX_ELEMENTS - (activeDesign?.elements.length ?? 0);
      if (expandSelection(ids, layerState).length > room) return;
      // Ids are generated outside the updater so a double-invoked updater
      // still produces the same copies.
      const pool: string[] = Array.from({ length: 200 }, () => newId());
      let used = 0;
      const makeId = () => pool[used++] ?? newId();
      const preview = duplicateItems(layerState, ids, makeId);
      updateLayers(() => ({ elements: preview.elements, groups: preview.groups }), `duplicate:${Date.now()}`);
      setSelectedIds(preview.copies);
    },
    [updateLayers, activeDesign, layerState]
  );

  const duplicateElement = useCallback(
    (id: string) => duplicateElements([id]),
    [duplicateElements]
  );

  /** Put the selection in a new group (Ctrl+G). Returns the group id. */
  const groupSelection = useCallback(
    (ids: string[]): string | null => {
      if (ids.length === 0) return null;
      const n = (groups.length || 0) + 1;
      const group: LayerGroup = { id: newId(), name: `Group ${n}`, visible: true, collapsed: false };
      updateLayers((layers) => groupItems(layers, ids, group), `group:${group.id}`);
      setSelectedIds([group.id]);
      return group.id;
    },
    [updateLayers, groups.length]
  );

  /** Dissolve groups (Ctrl+Shift+G); their contents stay selected. */
  const ungroupSelection = useCallback(
    (ids: string[]) => {
      const targets = ids.filter((id) => isGroupId(id, groups));
      if (targets.length === 0) return;
      const children = layerState.elements
        .filter((e) => e.groupId && targets.includes(e.groupId))
        .map((e) => e.id)
        .concat(groups.filter((g) => g.parentId && targets.includes(g.parentId)).map((g) => g.id));
      updateLayers(
        (layers) => targets.reduce((acc, id) => ungroup(acc, id), layers),
        `ungroup:${targets.join()}`
      );
      setSelectedIds(children);
    },
    [updateLayers, groups, layerState]
  );

  const patchGroup = useCallback(
    (id: string, patch: Partial<LayerGroup>) =>
      updateActive(
        (design) => ({
          ...design,
          groups: (design.groups ?? []).map((g) => (g.id === id ? { ...g, ...patch } : g)),
        }),
        `group-patch:${id}:${Object.keys(patch).sort().join()}`
      ),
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
    (id: string, fn: (effects: LayerEffect[]) => LayerEffect[]) =>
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
        `effects:${id}`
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
      const design = activeDesign;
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
    [activeDesign, updateActive]
  );

  /**
   * Layer ▸ Smart Objects ▸ New Smart Object via Copy: a copy with contents
   * of its own, not linked to the original.
   */
  const smartObjectViaCopy = useCallback(
    (id: string): string | null => {
      const design = activeDesign;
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
    [activeDesign, updateActive]
  );

  /** Layer ▸ Smart Objects ▸ Convert to Layers. Returns the group the layers come back in. */
  const smartObjectToLayers = useCallback(
    (id: string): string | null => {
      const design = activeDesign;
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
    [activeDesign, updateActive]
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
    (id: string, fn: (el: LabelElement) => Partial<LabelElement> | null, key: string) =>
      updateActive(
        (d) => ({
          ...d,
          elements: d.elements.map((e) => {
            if (e.id !== id) return e;
            const patch = fn(e);
            return patch ? ({ ...e, ...patch } as LabelElement) : e;
          }),
        }),
        `${key}:${id}`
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
      const design = activeDesign;
      const el = design?.elements.find((e) => e.id === id);
      if (!design || !isSmartObject(el)) return null;
      const source = findSource(design.smartObjects, el.sourceId);
      if (!source) return null;
      const open = stateRef.current.designs.find(
        (d) => d.smartContentOf?.designId === design.id && d.smartContentOf.sourceId === source.id
      );
      if (open) {
        setState((prev) => ({ ...prev, activeId: open.id }));
        setSelectedIds([]);
        return open.id;
      }
      if (stateRef.current.designs.length >= MAX_DESIGNS) return null;
      const contents = openContentsDesign(design, source, newId());
      // Opening contents isn't an edit: nothing to undo.
      setState((prev) => ({ ...prev, designs: [...prev.designs, contents], activeId: contents.id }));
      setSelectedIds([]);
      return contents.id;
    },
    [activeDesign]
  );

  /** Close a contents tab. Its edits are already on the document; this just drops the tab. */
  const closeSmartContents = useCallback((id: string) => {
    setState((prev) => {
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
  }, []);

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
      const d = activeDesign;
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
    [activeDesign, updateActive]
  );

  const selectDesign = useCallback((id: string) => {
    setState((prev) => ({ ...prev, activeId: id }));
    setSelectedIds([]);
  }, []);

  const addDesign = useCallback(
    (design: LabelDesign) => {
      record(`add-design:${design.id}`);
      setState((prev) =>
        prev.designs.length >= MAX_DESIGNS
          ? prev
          : { ...prev, designs: [...prev.designs, { ...design, updatedAt: design.updatedAt ?? Date.now() }], activeId: design.id }
      );
      setSelectedIds([]);
    },
    [record]
  );

  const duplicateDesign = useCallback(() => {
    const copy: LabelDesign = {
      ...activeDesign,
      id: newId(),
      name: `${activeDesign.name} copy`,
      // Element ids change; group ids can stay, they are scoped to the design.
      elements: activeDesign.elements.map((e) => ({ ...e, id: newId() })),
    };
    addDesign(copy);
  }, [activeDesign, addDesign]);

  const deleteDesign = useCallback(
    (id: string) => {
      record(`delete-design:${id}:${Date.now()}`);
      setState((prev) => {
        // Never leave the app with nothing to edit.
        if (prev.designs.length <= 1) return prev;
        // Contents opened from this design close with it.
        const designs = prev.designs.filter((d) => d.id !== id && d.smartContentOf?.designId !== id);
        return {
          ...prev,
          designs,
          activeId: prev.activeId === id ? designs[0].id : prev.activeId,
        };
      });
      setSelectedIds([]);
    },
    [record]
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
      setState((prev) => ({ ...prev, print: { ...prev.print, ...patch } })),
    []
  );

  /** Merge imported designs alongside the existing ones, never replacing them. */
  const importJson = useCallback(
    (text: string): number => {
      const { designs: imported, print } = parseImport(text);
      const room = Math.max(0, MAX_DESIGNS - stateRef.current.designs.length);
      const existingIds = new Set(stateRef.current.designs.map((d) => d.id));
      const fresh = imported
        .slice(0, room)
        .map((design) => (existingIds.has(design.id) ? { ...design, id: newId() } : design));
      if (!fresh.length) return 0;
      record(`import:${Date.now()}`);
      setState((prev) => ({
        ...prev,
        designs: [...prev.designs, ...fresh],
        activeId: fresh[0].id,
        print: print ?? prev.print,
      }));
      setSelectedIds([]);
      return fresh.length;
    },
    [record]
  );

  const exportJson = useCallback(
    (scope: "active" | "all" = "all") =>
      exportState(scope === "all" ? state.designs : [activeDesign], state.print),
    [state.designs, state.print, activeDesign]
  );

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
    saveFailed,
    historyMemory,
    clearHistory,
  };
};
