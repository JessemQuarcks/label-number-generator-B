/**
 * The editor's paths: which one is active (shown and edited on the canvas,
 * highlighted in the Paths panel), which of its anchors are selected, and
 * every command that creates, saves, renames or removes a path — or turns
 * one into a vector mask.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DesignPath, LabelDesign, LabelElement, ShapeElement, TextElement, VectorPath } from "../../types";
import { newId } from "../units";
import { clonePath, EMPTY_PATH, hitSegment, pathBounds } from "./bezier";
import { offsetAlong } from "../textLayout";
import type { AnchorKey } from "./edit";
import type { PathEntry, PathTarget } from "./targets";
import {
  designPaths,
  elementPatch,
  nextPathName,
  nextShapeName,
  pathEntries,
  readTarget,
  sameTarget,
  shapePatch,
  toMaskFractions,
  typePatch,
  WORK_PATH_NAME,
  withDesignPath,
} from "./targets";
import type { PenToolDefaults, ToolDefaults } from "../workspace";


interface Deps {
  design: LabelDesign;
  /** The one selected layer, if exactly one is selected. */
  selected: LabelElement | null;
  /** Change the design from its latest state; calls sharing `key` are one undo step. */
  updateDesign: (updater: (design: LabelDesign) => LabelDesign, key: string) => void;
  /** Add a layer; returns its id, or null at the layer limit. */
  addElement: (type: "shape", overrides: Partial<LabelElement>) => string | null;
  /** Select one layer. */
  selectLayer: (id: string) => void;
  shapeDefaults: ToolDefaults["shape"];
  pen: PenToolDefaults;
  notify: (tone: "info" | "error", message: string) => void;
}

export interface ActivePath {
  target: PathTarget;
  path: VectorPath;
}

const withPaths = (d: LabelDesign, paths: DesignPath[]): LabelDesign => {
  const { paths: _old, ...rest } = d;
  void _old;
  return paths.length ? { ...rest, paths } : rest;
};

export const usePaths = ({ design, selected, updateDesign, addElement, selectLayer, shapeDefaults, pen, notify }: Deps) => {
  const [activeByDesign, setActiveByDesign] = useState<Record<string, PathTarget | null>>({});
  const [anchors, setAnchorsState] = useState<AnchorKey[]>([]);
  const stored = activeByDesign[design.id] ?? null;

  // A target whose path is gone (deleted, undone) is simply no longer active.
  const activePath = useMemo(() => (stored ? readTarget(design, stored) : null), [stored, design]);
  const active: ActivePath | null = stored && activePath ? { target: stored, path: activePath } : null;

  const latest = useRef({ design, active, selected, shapeDefaults, pen });
  latest.current = { design, active, selected, shapeDefaults, pen };

  const setActive = useCallback((target: PathTarget | null) => {
    const id = latest.current.design.id;
    setActiveByDesign((m) => (sameTarget(m[id] ?? null, target) || (!m[id] && !target) ? m : { ...m, [id]: target }));
    setAnchorsState([]);
  }, []);

  const setAnchors = useCallback((keys: AnchorKey[]) => setAnchorsState(keys), []);

  // A layer's own paths follow the layer selection, as in Photoshop: picking
  // a shape layer shows its outline; picking another layer puts it away.
  // Paths panel paths stay active whatever is selected.
  const selectedId = selected?.id ?? null;
  // The path a layer owns: a shape's outline, or the path its type runs along.
  const ownKind: "shape" | "type" | null =
    selected?.type === "shape" ? "shape" : selected?.type === "text" && selected.textPath ? "type" : null;
  useEffect(() => {
    const cur = latest.current.active?.target ?? stored;
    const own: PathTarget | null = selectedId && ownKind ? { kind: ownKind, id: selectedId } : null;
    if (cur && cur.kind !== "design" && (cur.id !== selectedId || (cur.kind !== "vmask" && cur.kind !== ownKind))) {
      setActive(own);
    } else if (!cur && own) {
      setActive(own);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the selected layer changes
  }, [selectedId, ownKind, design.id]);

  /* ---------- writing ---------- */

  /** Write `path` (label mm) to `target`. Calls sharing `key` are one undo step. */
  const write = useCallback(
    (target: PathTarget, path: VectorPath, key: string) => {
      updateDesign((d) => {
        if (target.kind === "design") {
          const existing = designPaths(d).find((p) => p.id === target.id);
          if (!existing) return d;
          return withPaths(d, withDesignPath(designPaths(d), { ...existing, path }));
        }
        return {
          ...d,
          elements: d.elements.map((el) => {
            if (el.id !== target.id) return el;
            const patch = elementPatch(el, target, path);
            return patch ? ({ ...el, ...patch } as LabelElement) : el;
          }),
        };
      }, `path:${key}`);
    },
    [updateDesign]
  );

  /**
   * Start a new path holding `path` (label mm), for a drawing tool that has
   * nothing active to add to: a new shape layer in Shape mode, else the Work
   * Path — which, as in Photoshop, replaces an unsaved Work Path.
   */
  const create = useCallback(
    (path: VectorPath, key: string, mode: "shape" | "path" = latest.current.pen.mode): PathTarget | null => {
      if (mode === "shape") {
        const sd = latest.current.shapeDefaults;
        const b = pathBounds(path) ?? { x: 0, y: 0, width: 0, height: 0 };
        const base = {
          id: "new",
          type: "shape",
          name: "",
          x: b.x,
          y: b.y,
          width: Math.max(b.width, 0.05),
          height: Math.max(b.height, 0.05),
          rotation: 0,
          visible: true,
          fill: sd.fill,
          border: { ...sd.border, radius: 0 },
        } as ShapeElement;
        const name = nextShapeName(latest.current.design);
        const id = addElement("shape", { ...base, ...shapePatch(base, path), name, id: undefined } as Partial<LabelElement>);
        if (!id) {
          notify("error", "This design has reached its layer limit.");
          return null;
        }
        const target: PathTarget = { kind: "shape", id };
        setActiveByDesign((m) => ({ ...m, [latest.current.design.id]: target }));
        setAnchorsState([]);
        return target;
      }
      const old = designPaths(latest.current.design).find((p) => p.work);
      const id = old?.id ?? newId();
      updateDesign(
        (d) => withPaths(d, withDesignPath(designPaths(d), { id, name: WORK_PATH_NAME, work: true, path })),
        `path:${key}`
      );
      const target: PathTarget = { kind: "design", id };
      setActiveByDesign((m) => ({ ...m, [latest.current.design.id]: target }));
      setAnchorsState([]);
      return target;
    },
    [addElement, notify, updateDesign]
  );

  /* ---------- Paths panel commands ---------- */

  const entries: PathEntry[] = useMemo(() => pathEntries(design, selected), [design, selected]);

  /** A new, empty saved path, made active so the pen draws into it. */
  const newPath = useCallback(() => {
    const id = newId();
    const name = nextPathName(latest.current.design);
    updateDesign((d) => withPaths(d, [...designPaths(d), { id, name, path: clonePath(EMPTY_PATH) }]), `path:new:${id}`);
    setActive({ kind: "design", id });
  }, [setActive, updateDesign]);

  /** Save the Work Path under a name (it stops being the Work Path). */
  const saveWorkPath = useCallback(
    (name?: string) => {
      const work = designPaths(latest.current.design).find((p) => p.work);
      if (!work) return;
      const final = name?.trim() || nextPathName(latest.current.design);
      updateDesign(
        (d) => withPaths(d, designPaths(d).map((p) => (p.id === work.id ? { id: p.id, name: final, path: p.path } : p))),
        `path:save:${work.id}`
      );
    },
    [updateDesign]
  );

  const rename = useCallback(
    (id: string, name: string) => {
      const n = name.trim();
      if (!n) return;
      updateDesign(
        // Renaming the Work Path saves it, as in Photoshop.
        (d) => withPaths(d, designPaths(d).map((p) => (p.id === id ? { id: p.id, name: n, path: p.path } : p))),
        `path:rename:${id}`
      );
    },
    [updateDesign]
  );

  /** Duplicate any path as a new saved path. */
  const duplicate = useCallback(
    (target: PathTarget) => {
      const d = latest.current.design;
      const path = readTarget(d, target);
      if (!path) return;
      const entry = pathEntries(d, latest.current.selected).find((e) => sameTarget(e.target, target));
      const id = newId();
      const base = entry && entry.kind === "saved" ? `${entry.name} copy` : nextPathName(d);
      updateDesign((dd) => withPaths(dd, [...designPaths(dd), { id, name: base, path: clonePath(path) }]), `path:dup:${id}`);
      setActive({ kind: "design", id });
    },
    [setActive, updateDesign]
  );

  /** Delete a path: a Paths panel path, a vector mask, or (for a shape path) the shape layer's outline is kept — delete the layer instead. */
  const remove = useCallback(
    (target: PathTarget) => {
      if (target.kind === "shape") {
        notify("info", "A shape layer's path is its outline — delete the layer in the Layers panel to remove it.");
        return;
      }
      if (target.kind === "type") {
        // Deleting the path a type layer runs along sets the type free of it.
        updateDesign(
          (d) => ({ ...d, elements: d.elements.map((e) => (e.id === target.id ? releaseFromPath(e) : e)) }),
          `path:type-release:${target.id}`
        );
      } else if (target.kind === "vmask") {
        updateDesign(
          (d) => ({ ...d, elements: d.elements.map((e) => (e.id === target.id ? withoutVectorMask(e) : e)) }),
          `path:vmask-delete:${target.id}`
        );
      } else {
        updateDesign((d) => withPaths(d, designPaths(d).filter((p) => p.id !== target.id)), `path:delete:${target.id}`);
      }
      if (sameTarget(latest.current.active?.target ?? null, target)) setActive(null);
    },
    [notify, setActive, updateDesign]
  );

  /* ---------- vector masks ---------- */

  /**
   * Layer ▸ Vector Mask: "reveal" (everything shows; a frame-sized path you
   * can cut into), "hide" (nothing shows until a path reveals it) or
   * "path" (the active path's area shows).
   */
  const addVectorMask = useCallback(
    (kind: "reveal" | "hide" | "path", elementId?: string) => {
      const d = latest.current.design;
      const el = d.elements.find((e) => e.id === (elementId ?? latest.current.selected?.id));
      if (!el) {
        notify("info", "Select one layer to add a vector mask to.");
        return;
      }
      let path: VectorPath;
      if (kind === "path") {
        const act = latest.current.active;
        if (!act || act.path.subpaths.length === 0) {
          notify("info", "Draw or choose a path first, then make it the vector mask.");
          return;
        }
        if (act.target.kind === "vmask" && act.target.id === el.id) return;
        path = toMaskFractions(el, act.path);
      } else if (kind === "reveal") {
        path = {
          subpaths: [
            {
              points: [
                { x: 0, y: 0 },
                { x: 1, y: 0 },
                { x: 1, y: 1 },
                { x: 0, y: 1 },
              ],
              closed: true,
              op: "combine",
            },
          ],
        };
      } else {
        path = { subpaths: [] };
      }
      updateDesign(
        (dd) => ({ ...dd, elements: dd.elements.map((e) => (e.id === el.id ? ({ ...e, vectorMask: { path, enabled: true } } as LabelElement) : e)) }),
        `path:vmask:${el.id}:${Date.now()}`
      );
      selectLayer(el.id);
      setActiveByDesign((m) => ({ ...m, [d.id]: { kind: "vmask", id: el.id } }));
      setAnchorsState([]);
    },
    [notify, selectLayer, updateDesign]
  );

  const toggleVectorMask = useCallback(
    (elementId?: string) => {
      const id = elementId ?? latest.current.selected?.id;
      updateDesign(
        (d) => ({
          ...d,
          elements: d.elements.map((e) =>
            e.id === id && e.vectorMask ? ({ ...e, vectorMask: { ...e.vectorMask, enabled: !e.vectorMask.enabled } } as LabelElement) : e
          ),
        }),
        `path:vmask-toggle:${id}:${Date.now()}`
      );
    },
    [updateDesign]
  );

  /** The active path as a new shape layer (Make: Shape). */
  const toShapeLayer = useCallback(() => {
    const act = latest.current.active;
    if (!act || act.path.subpaths.length === 0) {
      notify("info", "Draw or choose a path first.");
      return;
    }
    const target = create(clonePath(act.path), `to-shape:${Date.now()}`, "shape");
    if (target) selectLayer(target.id);
  }, [create, notify, selectLayer]);

  return {
    active,
    setActive,
    anchors,
    setAnchors,
    write,
    create,
    entries,
    newPath,
    saveWorkPath,
    rename,
    duplicate,
    remove,
    addVectorMask,
    toggleVectorMask,
    toShapeLayer,
  };
};

const withoutVectorMask = (e: LabelElement): LabelElement => {
  const { vectorMask: _v, ...rest } = e;
  void _v;
  return rest as LabelElement;
};

export type PathsApi = ReturnType<typeof usePaths>;

/**
 * A type layer taken off its path: it becomes point text again, starting
 * where its path did.
 */
export const releaseFromPath = (e: LabelElement): LabelElement => {
  if (e.type !== "text" || !e.textPath) return e;
  const { textPath: _p, ...rest } = e;
  void _p;
  return { ...rest, textMode: "point", typography: { ...e.typography, verticalAlign: "top" } };
};

/** The component of `path` (label mm) under `at`, and how far along it, for the Type tool. */
export const typePathAt = (path: VectorPath, at: { x: number; y: number }, tolerance: number): { path: VectorPath; offset: number } | null => {
  const hit = hitSegment(path, at, tolerance);
  if (!hit) return null;
  const sp = path.subpaths[hit.sub];
  return { path: clonePath({ subpaths: [{ ...sp, op: "combine" }] }), offset: offsetAlong(sp, hit.seg, hit.t) };
};

/** A text layer's overrides for running along `path` (label mm). */
export const typeOnPathPatch = (base: TextElement, path: VectorPath, offset?: number): Partial<TextElement> => {
  const { textMode: _m, ...plain } = base;
  void _m;
  const patch = typePatch({ ...plain, rotation: 0 } as TextElement, path);
  return { ...patch, rotation: 0, textPath: { path: patch.textPath!.path, ...(offset === undefined ? {} : { offset }) } };
};
