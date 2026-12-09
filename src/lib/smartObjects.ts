/**
 * Smart objects, as in Photoshop.
 *
 * A smart object layer shows a *source* — the original layers, untouched, on
 * their own small canvas — stretched over its box. The source lives on the
 * design (`design.smartObjects`) and every instance points at it by id, so
 * duplicating a smart object makes a linked instance: editing the contents
 * of one updates them all. "New Smart Object via Copy" makes an independent
 * one instead.
 *
 * Because the contents are never changed by what is done to the layer —
 * scaling, rotating, warping, layer styles, smart filters — every one of
 * those edits can be undone individually, and the original layers can be
 * taken back out at any time (Convert to Layers, Edit Contents).
 *
 * Pure data in, data out; no React.
 */
import type {
  LabelDesign,
  LabelElement,
  LayerGroup,
  SmartFilter,
  SmartObjectElement,
  SmartObjectSource,
} from "../types";
import type { LayerState } from "./layers";
import { ancestorChain, canonicalize, expandSelection, topLevelItems } from "./layers";
import type { Pt, Quad } from "./transform";
import { apply, boxToLabel, contentCorners, fitElement, hasDistort, hasWarp, outlineOf } from "./transform";
import { NO_BORDER } from "./defaults";

export interface SmartState extends LayerState {
  smartObjects: SmartObjectSource[];
}

export const isSmartObject = (el: LabelElement | null | undefined): el is SmartObjectElement => el?.type === "smart";

export const findSource = (sources: SmartObjectSource[] | undefined, id: string): SmartObjectSource | null =>
  sources?.find((s) => s.id === id) ?? null;

export const sourceOfElement = (design: Pick<LabelDesign, "smartObjects">, el: LabelElement | null | undefined) =>
  isSmartObject(el) ? findSource(design.smartObjects, el.sourceId) : null;

/** How many layers point at the same contents (linked instances), including nested ones. */
export const instanceCount = (design: Pick<LabelDesign, "elements" | "smartObjects">, sourceId: string): number => {
  let n = 0;
  const walk = (els: LabelElement[]) => {
    for (const e of els) if (isSmartObject(e) && e.sourceId === sourceId) n += 1;
  };
  walk(design.elements);
  for (const s of design.smartObjects ?? []) walk(s.elements);
  return n;
};

/** Smart filters are drawn: some are on, and the "Smart Filters" eye is open. */
export const hasActiveFilters = (el: SmartObjectElement): boolean =>
  el.filtersEnabled !== false && (el.filters ?? []).some((f) => f.enabled);

/* -------------------------------------------------------------------------
 * The contents as a design of their own
 * ---------------------------------------------------------------------- */

const contentCache = new WeakMap<SmartObjectSource, WeakMap<object, LabelDesign>>();
const NO_SOURCES: SmartObjectSource[] = [];

/**
 * A source as a design: transparent, borderless, sharing the parent's fonts,
 * global light and smart object sources (for nested smart objects). Cached
 * by identity, so rendering it twice gives the same object.
 */
export const contentDesign = (
  source: SmartObjectSource,
  parent: Pick<LabelDesign, "unit" | "fonts" | "globalLight" | "smartObjects">
): LabelDesign => {
  const sources = parent.smartObjects ?? NO_SOURCES;
  let bySources = contentCache.get(source);
  if (!bySources) {
    bySources = new WeakMap();
    contentCache.set(source, bySources);
  }
  const hit = bySources.get(sources);
  if (hit && hit.fonts === parent.fonts && hit.globalLight === parent.globalLight) return hit;
  const design: LabelDesign = {
    id: `smart-${source.id}`,
    name: source.name,
    width: source.width,
    height: source.height,
    unit: parent.unit,
    background: "transparent",
    border: { ...NO_BORDER },
    elements: source.elements,
    ...(source.groups?.length ? { groups: source.groups } : {}),
    fonts: parent.fonts,
    ...(parent.globalLight ? { globalLight: parent.globalLight } : {}),
    smartObjects: sources,
  };
  bySources.set(sources, design);
  return design;
};

/** Whether the contents (at any depth) show a serial number, so each printed label differs. */
export const usesNumber = (source: SmartObjectSource, sources: SmartObjectSource[] | undefined, seen = new Set<string>()): boolean => {
  if (seen.has(source.id)) return false;
  seen.add(source.id);
  return source.elements.some((e) => {
    if (e.type === "number") return true;
    if (!isSmartObject(e)) return false;
    const inner = findSource(sources, e.sourceId);
    return !!inner && usesNumber(inner, sources, seen);
  });
};

/* -------------------------------------------------------------------------
 * Convert to Smart Object
 * ---------------------------------------------------------------------- */

/** How far a layer's styles reach outside its box (shadows, glows, strokes), mm. */
const styleReach = (el: LabelElement): number => {
  const s = el.layerStyle;
  if (!s) return 0;
  let reach = 0;
  if (s.dropShadow?.enabled) reach = Math.max(reach, s.dropShadow.distance + s.dropShadow.size * 1.5);
  if (s.outerGlow?.enabled) reach = Math.max(reach, s.outerGlow.size * 1.5);
  for (const st of s.strokes ?? []) {
    if (!st.enabled) continue;
    reach = Math.max(reach, st.position === "outside" ? st.size : st.position === "center" ? st.size / 2 : 0);
  }
  if (s.bevel?.enabled && s.bevel.style === "outer") reach = Math.max(reach, s.bevel.size);
  return reach;
};

/** The label-space box a set of layers covers, transforms and styles included. */
export const visualBounds = (els: LabelElement[]) => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const el of els) {
    const pad = styleReach(el);
    for (const p of outlineOf(el)) {
      x0 = Math.min(x0, p.x - pad);
      y0 = Math.min(y0, p.y - pad);
      x1 = Math.max(x1, p.x + pad);
      y1 = Math.max(y1, p.y + pad);
    }
  }
  if (!Number.isFinite(x0)) return null;
  const r = (v: number) => Math.round(v * 1e4) / 1e4;
  return { x: r(x0), y: r(y0), width: Math.max(0.1, r(x1 - x0)), height: Math.max(0.1, r(y1 - y0)) };
};

/** Layers a smart object can be made of. */
export const canConvert = (state: LayerState, ids: string[]): boolean => expandSelection(ids, state).length > 0;

/**
 * Layer ▸ Smart Objects ▸ Convert to Smart Object. The selected layers and
 * groups — exactly as they are — move into a new source; one smart object
 * layer takes their place in the stack, where the topmost of them was.
 */
export const convertToSmartObject = (
  state: SmartState,
  ids: string[],
  makeId: () => string,
  name?: string
): (SmartState & { id: string }) | null => {
  const top = topLevelItems(ids, state);
  const memberIds = new Set(expandSelection(top, state));
  const members = state.elements.filter((e) => memberIds.has(e.id));
  if (members.length === 0) return null;
  const box = visualBounds(members);
  if (!box) return null;

  // Groups that move inside: the selected ones and everything below them.
  const topSet = new Set(top);
  const inner = new Set(
    state.groups.filter((g) => [g.id, ...ancestorChain(g.parentId, state.groups)].some((id) => topSet.has(id))).map((g) => g.id)
  );
  const innerGroups: LayerGroup[] = state.groups
    .filter((g) => inner.has(g.id))
    .map((g) => {
      const { parentId, ...rest } = g;
      return parentId && inner.has(parentId) ? { ...rest, parentId } : rest;
    });
  const contents = members.map((e) => {
    const chain = ancestorChain(e.groupId, state.groups);
    const groupId = chain.find((id) => inner.has(id));
    const { groupId: _old, ...rest } = e;
    void _old;
    return { ...rest, ...(groupId ? { groupId } : {}), x: e.x - box.x, y: e.y - box.y } as LabelElement;
  });

  // The new layer sits where the topmost member was, in that member's parent.
  const lastIndex = Math.max(...state.elements.map((e, i) => (memberIds.has(e.id) ? i : -1)));
  const topmost = state.elements[lastIndex];
  const topItem = top.find((id) => id === topmost.id || ancestorChain(topmost.groupId, state.groups).includes(id)) ?? topmost.id;
  const parent = state.elements.find((e) => e.id === topItem)?.groupId ?? state.groups.find((g) => g.id === topItem)?.parentId;

  const sourceId = makeId();
  // Named after the topmost item, as Photoshop does: a group's name, or the top layer's.
  const label = name ?? state.groups.find((g) => g.id === topItem)?.name ?? topmost.name ?? "Smart Object";
  const source: SmartObjectSource = {
    id: sourceId,
    name: label,
    width: box.width,
    height: box.height,
    elements: contents,
    ...(innerGroups.length ? { groups: innerGroups } : {}),
  };
  const smart: SmartObjectElement = {
    id: makeId(),
    type: "smart",
    name: label,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    rotation: 0,
    visible: true,
    sourceId,
    ...(parent ? { groupId: parent } : {}),
  };
  const before = state.elements.slice(0, lastIndex).filter((e) => !memberIds.has(e.id));
  const after = state.elements.slice(lastIndex + 1).filter((e) => !memberIds.has(e.id));
  const next = canonicalize({
    elements: [...before, smart, ...after],
    groups: state.groups.filter((g) => !inner.has(g.id)),
  });
  return { ...next, smartObjects: [...state.smartObjects, source], id: smart.id };
};

/* -------------------------------------------------------------------------
 * Copies
 * ---------------------------------------------------------------------- */

/**
 * A copy of a source with fresh ids — and of every source nested inside it,
 * so the copy shares nothing with the original. Returns the new top source
 * id and the sources to add.
 */
export const cloneSource = (
  sources: SmartObjectSource[],
  sourceId: string,
  makeId: () => string,
  nameSuffix = " copy"
): { id: string; added: SmartObjectSource[] } | null => {
  const map = new Map<string, string>();
  const added: SmartObjectSource[] = [];
  const visit = (id: string, top: boolean): string | null => {
    const mapped = map.get(id);
    if (mapped) return mapped;
    const src = findSource(sources, id);
    if (!src) return null;
    const fresh = makeId();
    map.set(id, fresh);
    const elements = src.elements.map((e) => {
      if (!isSmartObject(e)) return e;
      const inner = visit(e.sourceId, false);
      return inner ? { ...e, sourceId: inner } : e;
    });
    added.push({ ...src, id: fresh, name: top ? `${src.name}${nameSuffix}` : src.name, elements });
    return fresh;
  };
  const id = visit(sourceId, true);
  return id ? { id, added } : null;
};

/** Drop sources no layer points at any more (looking through nested contents too). */
export const pruneSources = <T extends Pick<LabelDesign, "elements" | "smartObjects">>(design: T): T => {
  const sources = design.smartObjects;
  if (!sources?.length) return design;
  const used = new Set<string>();
  const walk = (els: LabelElement[]) => {
    for (const e of els) {
      if (!isSmartObject(e) || used.has(e.sourceId)) continue;
      used.add(e.sourceId);
      const src = findSource(sources, e.sourceId);
      if (src) walk(src.elements);
    }
  };
  walk(design.elements);
  if (used.size === sources.length && sources.every((s) => used.has(s.id))) return design;
  const kept = sources.filter((s) => used.has(s.id));
  const { smartObjects: _old, ...rest } = design;
  void _old;
  return (kept.length ? { ...rest, smartObjects: kept } : rest) as T;
};

/* -------------------------------------------------------------------------
 * Taking the contents back out
 * ---------------------------------------------------------------------- */

/** Content mm → label mm, through the smart object's box and transform. */
export const contentToLabel = (el: SmartObjectElement, source: SmartObjectSource) => {
  const sx = el.width / Math.max(source.width, 1e-6);
  const sy = el.height / Math.max(source.height, 1e-6);
  const m = boxToLabel(el);
  return (p: Pt): Pt => apply(m, { x: el.x + p.x * sx, y: el.y + p.y * sy });
};

const scaleOf = (el: SmartObjectElement, source: SmartObjectSource) =>
  Math.sqrt((el.width / Math.max(source.width, 1e-6)) * (el.height / Math.max(source.height, 1e-6)));

/** One content layer placed in the parent with the smart object's transform applied. */
const placeContent = (c: LabelElement, el: SmartObjectElement, source: SmartObjectSource): LabelElement => {
  const map = contentToLabel(el, source);
  const quad = contentCorners(c).map(map) as Quad;
  const patch = fitElement(c, quad);
  const k = scaleOf(el, source);
  const placed = { ...c, ...patch } as LabelElement;
  for (const key of ["flipX", "flipY", "distort"] as const) if (placed[key] === undefined) delete placed[key];
  // Type and strokes scale with the layer, as Photoshop applies the transform.
  if ((placed.type === "text" || placed.type === "number") && Math.abs(k - 1) > 1e-6) {
    const scaled = (n: number) => Math.round(n * k * 100) / 100;
    placed.typography = {
      ...placed.typography,
      fontSize: scaled(placed.typography.fontSize),
      letterSpacing: scaled(placed.typography.letterSpacing),
    };
    // The optional measures scale too, where the layer sets them.
    for (const key of ["baselineShift", "indentLeft", "indentRight", "indentFirst", "spaceBefore", "spaceAfter"] as const) {
      const value = placed.typography[key];
      if (value) placed.typography[key] = scaled(value);
    }
  }
  if (placed.type === "shape" && Math.abs(k - 1) > 1e-6) {
    placed.border = { ...placed.border, width: placed.border.width * k, radius: placed.border.radius * k };
  }
  if (el.opacity !== undefined && el.opacity !== 100) {
    placed.opacity = Math.round(((placed.opacity ?? 100) * el.opacity) / 100);
  }
  return placed;
};

/** What Convert to Layers can't carry over, to warn about first. */
export const convertLosses = (el: SmartObjectElement): string[] => {
  const out: string[] = [];
  if (el.filters?.length) out.push("smart filters");
  if (el.layerStyle) out.push("layer style");
  if (el.mask) out.push("layer mask");
  if (hasWarp(el)) out.push("warp");
  return out;
};

/**
 * Layer ▸ Smart Objects ▸ Convert to Layers: the original layers come back
 * into the document, in a group named after the smart object, with the
 * smart object's position, scale, rotation and flips applied to them.
 */
export const convertToLayers = (
  state: SmartState,
  id: string,
  makeId: () => string
): (SmartState & { groupId: string }) | null => {
  const at = state.elements.findIndex((e) => e.id === id);
  const el = state.elements[at];
  if (!isSmartObject(el)) return null;
  const source = findSource(state.smartObjects, el.sourceId);
  if (!source) return null;
  const groupId = makeId();
  const ids = new Map<string, string>();
  for (const g of source.groups ?? []) ids.set(g.id, makeId());
  const groups: LayerGroup[] = [
    { id: groupId, name: el.name, visible: el.visible, collapsed: false, ...(el.groupId ? { parentId: el.groupId } : {}) },
    ...(source.groups ?? []).map((g) => ({
      ...g,
      id: ids.get(g.id) as string,
      parentId: g.parentId && ids.has(g.parentId) ? ids.get(g.parentId) : groupId,
    })),
  ];
  const elements = source.elements.map((c) => {
    const placed = placeContent(c, el, source);
    return { ...placed, id: makeId(), groupId: c.groupId && ids.has(c.groupId) ? (ids.get(c.groupId) as string) : groupId } as LabelElement;
  });
  const next = canonicalize({
    elements: [...state.elements.slice(0, at), ...elements, ...state.elements.slice(at + 1)],
    groups: [...state.groups, ...groups],
  });
  return { ...next, smartObjects: state.smartObjects, groupId };
};

/**
 * Layer ▸ Smart Objects ▸ Reset Transform: back to the contents' own size,
 * upright and unmirrored, centred where the layer is now.
 */
export const resetTransformPatch = (el: SmartObjectElement, source: SmartObjectSource): Partial<SmartObjectElement> => {
  const c = outlineOf(el);
  const cx = c.reduce((n, p) => n + p.x, 0) / c.length;
  const cy = c.reduce((n, p) => n + p.y, 0) / c.length;
  return {
    x: Math.round((cx - source.width / 2) * 1e4) / 1e4,
    y: Math.round((cy - source.height / 2) * 1e4) / 1e4,
    width: source.width,
    height: source.height,
    rotation: 0,
    flipX: undefined,
    flipY: undefined,
    distort: undefined,
    warp: undefined,
  };
};

/** Whether Reset Transform would change anything. */
export const isSmartTransformed = (el: SmartObjectElement, source: SmartObjectSource | null): boolean =>
  !!source &&
  (Math.abs(el.width - source.width) > 1e-3 ||
    Math.abs(el.height - source.height) > 1e-3 ||
    !!el.rotation ||
    !!el.flipX ||
    !!el.flipY ||
    hasDistort(el) ||
    hasWarp(el));

/* -------------------------------------------------------------------------
 * Edit Contents: the contents in a tab of their own
 * ---------------------------------------------------------------------- */

/** A design to edit a source in. Changes flow back through `applyContentEdit`. */
export const openContentsDesign = (parent: LabelDesign, source: SmartObjectSource, id: string): LabelDesign => ({
  ...contentDesign(source, parent),
  id,
  name: `${source.name} (contents)`,
  smartContentOf: { designId: parent.id, sourceId: source.id },
  // The contents open in the document's mode (Image ▸ Mode), as their smart filters run in it.
  ...(parent.colorMode ? { colorMode: parent.colorMode } : {}),
});

/**
 * Write a contents design back into its parent: the source takes its
 * layers, groups and size; nested sources it changed (or added) come along.
 */
export const applyContentEdit = (parent: LabelDesign, contents: LabelDesign): LabelDesign => {
  const link = contents.smartContentOf;
  if (!link || link.designId !== parent.id) return parent;
  const old = findSource(parent.smartObjects, link.sourceId);
  const updated: SmartObjectSource = {
    id: link.sourceId,
    name: old?.name ?? contents.name.replace(/ \(contents\)$/, ""),
    width: contents.width,
    height: contents.height,
    elements: contents.elements,
    ...(contents.groups?.length ? { groups: contents.groups } : {}),
  };
  const byId = new Map<string, SmartObjectSource>((parent.smartObjects ?? []).map((s) => [s.id, s]));
  for (const s of contents.smartObjects ?? []) if (s.id !== link.sourceId) byId.set(s.id, s);
  byId.set(updated.id, updated);
  // Fonts uploaded while editing the contents belong to the document too.
  const fonts = [...(parent.fonts ?? [])];
  for (const f of contents.fonts ?? []) if (!fonts.some((x) => x.id === f.id)) fonts.push(f);
  return { ...parent, smartObjects: [...byId.values()], fonts };
};

/**
 * After `changedId` changed, carry the change up through every contents tab
 * it belongs to (contents of contents, …) to the real document.
 */
export const propagateContentEdits = (designs: LabelDesign[], changedId: string): LabelDesign[] => {
  let out = designs;
  let id: string | undefined = changedId;
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const child: LabelDesign | undefined = out.find((d) => d.id === id);
    const link: LabelDesign["smartContentOf"] = child?.smartContentOf;
    if (!child || !link) break;
    const parentAt = out.findIndex((d) => d.id === link.designId);
    if (parentAt === -1) break;
    const next = applyContentEdit(out[parentAt], child);
    out = out.map((d, i) => (i === parentAt ? { ...next, updatedAt: child.updatedAt ?? next.updatedAt } : d));
    id = link.designId;
  }
  return out;
};

/** Designs that are really documents, not open smart object contents. */
export const isContentsDesign = (d: LabelDesign) => !!d.smartContentOf;

/* -------------------------------------------------------------------------
 * Smart filters on the layer
 * ---------------------------------------------------------------------- */

export const withFilters = (filters: SmartFilter[]): Partial<SmartObjectElement> =>
  filters.length ? { filters } : { filters: undefined, filterMask: undefined, filtersEnabled: undefined };

export const moveFilter = (filters: SmartFilter[], id: string, to: number): SmartFilter[] => {
  const from = filters.findIndex((f) => f.id === id);
  if (from === -1) return filters;
  const next = filters.slice();
  const [f] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, f);
  return next;
};
