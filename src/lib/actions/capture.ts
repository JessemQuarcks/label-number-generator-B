/**
 * Turning a recorded edit into steps an action can replay on another
 * document.
 *
 * An edit is known by the document before and after it. What changed is
 * written relative to the layers selected at the time, where it can be, so
 * the action works on whatever is selected when it plays:
 *
 *  - settings that changed are set (a group of settings — type, layer
 *    style — only in the parts that changed);
 *  - a move, resize or turn is kept as a scale and shift about the layer's
 *    centre, not as a place on this document;
 *  - edits to layers that weren't selected name those layers instead.
 *
 * What can't be replayed from the before and after alone — painting, a
 * pixel selection drawn by hand, dragging layers into a new order — is kept
 * as a step that says so and never plays. Commands (filters, fills,
 * selections from the menus…) are recorded where they run instead, and
 * replace this for their steps.
 */
import type { ElementType, Guide, LabelDesign, LabelElement } from "../../types";
import { expandSelection } from "../layers";
import { isPointText } from "../textLayout";
import type { DocPatch, LayerPatch, LayerTarget, LayerTransform, StepOp } from "./model";
import { DOC_FIELDS, sanitizeLayerPatch, sanitizeNewLayer } from "./model";

type Rec = Record<string, unknown>;
const isPlain = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
};

/** Settings that are the layer itself or its place in the document: never carried. */
const LOCAL = new Set(["id", "type", "groupId", "linkId", "sourceId"]);
const BOX = new Set(["x", "y", "width", "height", "rotation"]);
/** Settings any kind of layer has; a patch with others needs a layer of the same kind. */
export const COMMON_FIELDS = new Set(["name", "opacity", "visible", "layerStyle", "flipX", "flipY", "colorTag", "lockAspect", "distort", "warp", "mask", "vectorMask"]);

/** Whether an edit painted pixels — which only a command can replay. */
const pixelsChanged = (a: Rec, b: Rec): boolean => {
  if (a.src !== b.src) return true;
  const ma = a.mask as Rec | undefined;
  const mb = b.mask as Rec | undefined;
  if (ma && mb && ma.src !== mb.src) return true;
  if (!ma !== !mb) return true;
  const fa = a.filterMask as Rec | undefined;
  const fb = b.filterMask as Rec | undefined;
  return !!fa && !!fb && fa.src !== fb.src;
};

interface LayerChange {
  el: LabelElement;
  patch: LayerPatch | null;
  transform: LayerTransform | null;
}

const EPS = 1e-6;
const r4 = (n: number) => Math.round(n * 10000) / 10000;

/** A layer's move, resize and turn as a change about its centre. Null when its box didn't change. */
export const boxChange = (a: LabelElement, b: LabelElement): LayerTransform | null => {
  if (a.type === "adjustment") return null;
  const sx = a.width > 0 ? b.width / a.width : 1;
  const sy = a.height > 0 ? b.height / a.height : 1;
  const dx = b.x + b.width / 2 - (a.x + a.width / 2);
  const dy = b.y + b.height / 2 - (a.y + a.height / 2);
  const rotate = b.rotation - a.rotation;
  if (Math.abs(sx - 1) < EPS && Math.abs(sy - 1) < EPS && Math.abs(dx) < EPS && Math.abs(dy) < EPS && Math.abs(rotate) < EPS) return null;
  return { sx: r4(sx), sy: r4(sy), dx: r4(dx), dy: r4(dy), rotate: r4(rotate) };
};

/** What changed on one layer, as a patch and a box change. */
export const layerChange = (a: LabelElement, b: LabelElement): LayerChange => {
  const x = a as unknown as Rec;
  const y = b as unknown as Rec;
  const raw: LayerPatch = { set: {}, merge: {}, remove: [] };
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
    if (LOCAL.has(key) || BOX.has(key) || x[key] === y[key] || same(x[key], y[key])) continue;
    if (y[key] === undefined) {
      raw.remove.push(key);
    } else if (isPlain(x[key]) && isPlain(y[key])) {
      const g1 = x[key] as Rec;
      const g2 = y[key] as Rec;
      const set: Rec = {};
      const remove: string[] = [];
      for (const k of new Set([...Object.keys(g1), ...Object.keys(g2)])) {
        if (same(g1[k], g2[k])) continue;
        if (g2[k] === undefined) remove.push(k);
        else set[k] = g2[k];
      }
      raw.merge[key] = { set, remove };
    } else raw.set[key] = y[key];
  }
  let transform = boxChange(a, b);
  // Point text sizes its own box to its words: after a change of words or type, the new box is a result, not an edit.
  if (isPointText(b) && (raw.set.text !== undefined || raw.merge.typography || raw.set.typography !== undefined || raw.set.textMode !== undefined)) {
    transform = transform && Math.abs(transform.rotate) > EPS ? { sx: 1, sy: 1, dx: 0, dy: 0, rotate: transform.rotate } : null;
  }
  const hasPatch = Object.keys(raw.set).length || Object.keys(raw.merge).length || raw.remove.length;
  return { el: b, patch: hasPatch ? sanitizeLayerPatch(b.type, raw) : null, transform };
};

const nameOf = (design: LabelDesign, id: string) => design.elements.find((e) => e.id === id)?.name ?? design.groups?.find((g) => g.id === id)?.name ?? "";

const docPatch = (a: LabelDesign, b: LabelDesign): DocPatch | null => {
  const out: Rec = {};
  for (const key of DOC_FIELDS) {
    if (same(a[key], b[key])) continue;
    out[key] = key === "globalLight" ? b.globalLight ?? { angle: 120, altitude: 30 } : b[key];
  }
  return Object.keys(out).length ? (out as DocPatch) : null;
};

const guideKey = (g: Guide) => `${g.orientation}|${g.position}|${g.color ?? ""}|${g.layerId ?? ""}`;

/** The order of the layers both designs have: changed, it was a drag in the Layers panel. */
const orderChanged = (a: LabelElement[], b: LabelElement[]): boolean => {
  const ids = new Set(a.map((e) => e.id));
  const kept = b.filter((e) => ids.has(e.id)).map((e) => e.id);
  const was = a.filter((e) => kept.includes(e.id)).map((e) => e.id);
  return kept.some((id, i) => id !== was[i]);
};

const groupsChanged = (a: LabelDesign, b: LabelDesign): boolean => {
  const strip = (d: LabelDesign) => (d.groups ?? []).map(({ collapsed: _c, ...g }) => (void _c, g));
  return !same(strip(a), strip(b));
};

export interface CaptureInput {
  before: LabelDesign;
  after: LabelDesign;
  /** Layers and groups selected just before the edit. */
  selectedIds: string[];
  /** The pixel selection changed in this edit. */
  pixelSelectionChanged: boolean;
  /** What the edit was called ("Brush Tool"), for saying what couldn't be recorded. */
  label: string;
}

/**
 * The ops that replay an edit, or a single unsupported op saying why it
 * can't be. An edit that changed nothing gives none.
 */
export const captureOps = ({ before, after, selectedIds, pixelSelectionChanged, label }: CaptureInput): StepOp[] => {
  const ops: StepOp[] = [];
  const cannot: string[] = [];

  const doc = docPatch(before, after);
  if (doc) ops.push({ op: "setDocument", patch: doc });

  // Guides: added ones, or all cleared, can be replayed; moving one by hand can't.
  if (!same(before.guides ?? [], after.guides ?? [])) {
    const was = new Set((before.guides ?? []).map((g) => g.id));
    const now = after.guides ?? [];
    const kept = now.filter((g) => was.has(g.id));
    const added = now.filter((g) => !was.has(g.id) && !g.layerId);
    const keptSame = kept.length === (before.guides ?? []).length && kept.every((g) => (before.guides ?? []).some((h) => h.id === g.id && guideKey(h) === guideKey(g)));
    if (now.length === 0) ops.push({ op: "clearGuides" });
    else if (keptSame && added.length === now.length - kept.length) ops.push({ op: "addGuides", guides: added.map((g) => ({ orientation: g.orientation, position: g.position, ...(g.color ? { color: g.color } : {}) })) });
    else cannot.push("moving, deleting or making guides from layers");
  }
  if (!same(before.paths ?? [], after.paths ?? [])) cannot.push("editing paths");
  if (!same(before.fonts ?? [], after.fonts ?? [])) cannot.push("uploading or removing fonts");
  if (before.colorMode !== after.colorMode && !same(before.colorMode, after.colorMode)) cannot.push("changing the colour mode (use Image ▸ Mode while recording)");

  const beforeById = new Map(before.elements.map((e) => [e.id, e]));
  const afterById = new Map(after.elements.map((e) => [e.id, e]));
  const removed = before.elements.filter((e) => !afterById.has(e.id));
  const added = after.elements.filter((e) => !beforeById.has(e.id));
  const changed = after.elements.filter((e) => {
    const was = beforeById.get(e.id);
    return was && was !== e && !same(was, e);
  });

  if (groupsChanged(before, after) || changed.some((e) => beforeById.get(e.id)?.groupId !== e.groupId)) {
    cannot.push("changing layer groups (use Layer ▸ Group layers or Ungroup while recording)");
  } else if (orderChanged(before.elements, after.elements)) {
    cannot.push("dragging layers into a new order (use Layer ▸ Arrange while recording)");
  }

  const selected = new Set(expandSelection(selectedIds, { elements: before.elements, groups: before.groups ?? [] }));
  const target = (ids: string[], design: LabelDesign): LayerTarget =>
    ids.length > 0 && ids.every((id) => selected.has(id)) && ids.length === [...selected].filter((id) => design.elements.some((e) => e.id === id)).length
      ? { kind: "selected" }
      : { kind: "named", names: ids.map((id) => nameOf(design, id)) };

  if (removed.length) ops.push({ op: "deleteLayers", target: target(removed.map((e) => e.id), before) });

  for (const el of added) {
    if (el.type === "smart") {
      cannot.push("making a smart object this way (use Layer ▸ Smart Objects ▸ Convert while recording)");
      continue;
    }
    if (el.type === "raster" && el.src) {
      cannot.push("adding a layer of painted or pasted pixels");
      continue;
    }
    const element = sanitizeNewLayer(el);
    if (element) ops.push({ op: "addLayer", element });
  }

  const changes: LayerChange[] = [];
  for (const el of changed) {
    const was = beforeById.get(el.id) as LabelElement;
    if (pixelsChanged(was as unknown as Rec, el as unknown as Rec)) {
      cannot.push(`changing pixels by hand (${label})`);
      continue;
    }
    const c = layerChange(was, el);
    if (c.patch || c.transform) changes.push(c);
  }
  if (changes.length) {
    const ids = changes.map((c) => c.el.id);
    const first = changes[0];
    const kinds = new Set(changes.map((c) => c.el.type));
    const typeSpecific = Object.keys({ ...first.patch?.set, ...first.patch?.merge }).some((k) => !COMMON_FIELDS.has(k)) || (first.patch?.remove ?? []).some((k) => !COMMON_FIELDS.has(k));
    const alike = changes.every((c) => same(c.patch, first.patch) && same(c.transform, first.transform)) && (kinds.size === 1 || !typeSpecific);
    const t = target(ids, before);
    if (t.kind === "selected" && alike) {
      ops.push({
        op: "editLayers",
        target: t,
        layerType: first.el.type,
        ...(first.patch ? { patch: first.patch } : {}),
        ...(first.transform ? { transform: first.transform } : {}),
      });
    } else {
      // Different changes to different layers (an align, say): each by its name.
      for (const c of changes) {
        ops.push({
          op: "editLayers",
          target: { kind: "named", names: [c.el.name] },
          layerType: c.el.type as ElementType,
          ...(c.patch ? { patch: c.patch } : {}),
          ...(c.transform ? { transform: c.transform } : {}),
        });
      }
    }
  }

  if (pixelSelectionChanged) cannot.push(`this kind of pixel selection (${label})`);

  if (cannot.length) {
    const reasons = [...new Set(cannot)];
    return [{ op: "unsupported", reason: `Can’t be played back: ${reasons.join("; ")}.` }];
  }
  return ops;
};
