/**
 * The parts of playing an action that don't need the editor: which layers a
 * step is for, and what it does to each of them. Each returns an error in
 * words when the step can't apply to the document it is playing on, so
 * playback can stop and say why instead of doing something odd.
 */
import type { LabelDesign, LabelElement } from "../../types";
import { expandSelection } from "../layers";
import { COMMON_FIELDS } from "./capture";
import type { LayerPatch, LayerTarget, LayerTransform, StepOp } from "./model";
import { layerTypeName } from "./model";

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });
const fail = <T>(error: string): Outcome<T> => ({ ok: false, error });

/** Layers by name: each name must be there. With several of one name, the first (topmost in the list) is meant. */
export const layersNamed = (design: LabelDesign, names: string[]): Outcome<string[]> => {
  const ids: string[] = [];
  for (const name of names) {
    const el = design.elements.find((e) => e.name === name) ?? design.elements.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (!el) return fail(`there is no layer called “${name}” in “${design.name}”`);
    if (!ids.includes(el.id)) ids.push(el.id);
  }
  return ok(ids);
};

/** The layers a step works on: the selection (groups counted as their layers), or layers by name. */
export const resolveTarget = (design: LabelDesign, selectedIds: string[], target: LayerTarget): Outcome<string[]> => {
  if (target.kind === "named") return layersNamed(design, target.names);
  const ids = expandSelection(selectedIds, { elements: design.elements, groups: design.groups ?? [] }).filter((id) => design.elements.some((e) => e.id === id));
  return ids.length ? ok(ids) : fail("it needs a selected layer, and none is selected");
};

/** The ids of what a "select layers" step selects. */
export const selectionFor = (design: LabelDesign, op: Extract<StepOp, { op: "selectLayers" }>): Outcome<string[]> => {
  if (op.all) return ok(design.elements.map((e) => e.id));
  const out: string[] = [];
  for (const name of op.groups) {
    const g = (design.groups ?? []).find((x) => x.name === name) ?? (design.groups ?? []).find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!g) return fail(`there is no group called “${name}” in “${design.name}”`);
    out.push(g.id);
  }
  const layers = layersNamed(design, op.layers);
  if (!layers.ok) return layers;
  return ok([...out, ...layers.value]);
};

const round = (n: number) => Math.round(n * 1000) / 1000;
const MIN_MM = 0.1;

/** A layer's box after a transform about its centre. */
export const transformBox = (el: LabelElement, t: LayerTransform): Partial<LabelElement> => {
  const width = Math.max(MIN_MM, el.width * t.sx);
  const height = Math.max(MIN_MM, el.height * t.sy);
  const cx = el.x + el.width / 2 + t.dx;
  const cy = el.y + el.height / 2 + t.dy;
  let rotation = el.rotation + t.rotate;
  rotation = ((((rotation + 180) % 360) + 360) % 360) - 180;
  return { x: round(cx - width / 2), y: round(cy - height / 2), width: round(width), height: round(height), rotation: round(rotation) };
};

/** A patch applied to one layer: groups of settings merged into what the layer has. */
export const patchFor = (el: LabelElement, patch: LayerPatch): Partial<LabelElement> => {
  const cur = el as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = { ...patch.set };
  for (const [key, m] of Object.entries(patch.merge)) {
    const base = cur[key];
    const merged: Record<string, unknown> = { ...(typeof base === "object" && base !== null && !Array.isArray(base) ? (base as Record<string, unknown>) : {}), ...structuredClone(m.set) };
    for (const r of m.remove) delete merged[r];
    out[key] = merged;
  }
  for (const key of patch.remove) out[key] = undefined;
  return out as Partial<LabelElement>;
};

/**
 * What an "edit layers" step does to each layer it is for. A step that
 * changes settings only one kind of layer has (a text layer's type, an
 * adjustment's levels) refuses layers of another kind.
 */
export const editPatches = (
  design: LabelDesign,
  ids: string[],
  op: Extract<StepOp, { op: "editLayers" }>
): Outcome<Record<string, Partial<LabelElement>>> => {
  const keys = op.patch ? [...Object.keys(op.patch.set), ...Object.keys(op.patch.merge), ...op.patch.remove] : [];
  const specific = keys.filter((k) => !COMMON_FIELDS.has(k));
  const out: Record<string, Partial<LabelElement>> = {};
  for (const id of ids) {
    const el = design.elements.find((e) => e.id === id);
    if (!el) continue;
    if (specific.length && el.type !== op.layerType) {
      return fail(`it changes a ${layerTypeName(op.layerType)} layer’s settings, and “${el.name}” is a ${layerTypeName(el.type)} layer`);
    }
    const patch: Partial<LabelElement> = op.patch ? patchFor(el, op.patch) : {};
    if (op.transform && el.type !== "adjustment") Object.assign(patch, transformBox(el, op.transform));
    if (Object.keys(patch).length) out[id] = patch;
  }
  return Object.keys(out).length ? ok(out) : fail("there was nothing for it to change on the layers it is for");
};
