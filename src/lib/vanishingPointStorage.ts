/**
 * Loading Vanishing Point's settings from a saved document: planes whose
 * parent is missing are dropped, every number is clamped, every list is
 * capped, edits on planes that no longer exist are left out — so a
 * hand-edited or damaged file can never feed the engine something it can't
 * replay.
 */
import type {
  GalleryPoint,
  VanishingPointSettings,
  VpEdge,
  VpHeal,
  VpImage,
  VpMeasure,
  VpOp,
  VpPlane,
  VpQuad,
  VpRect,
} from "../types";
import { asBoolean, asEnum, asImageSrc, asNumber, asString, isRecord } from "./sanitize";
import { VP_LIMITS as L, defaultVanishingPoint, vpId } from "./filters/vanishingPoint";

const within = (v: unknown, fallback: number, lo: number, hi: number) => Math.min(Math.max(asNumber(v, fallback), lo), hi) + 0;
/** Anywhere on a surface: surfaces are a few thousand pixels at most. */
const coord = (v: unknown, fallback = 0) => within(v, fallback, -1e6, 1e6);
const records = (v: unknown, max: number) => (Array.isArray(v) ? v.filter(isRecord).slice(0, max) : []);
const pair = (v: unknown): [number, number] => (Array.isArray(v) ? [coord(v[0]), coord(v[1])] : [0, 0]);
const rect = (v: unknown): VpRect | null => {
  if (!Array.isArray(v) || v.length < 4) return null;
  const [a, b, c, d] = [coord(v[0]), coord(v[1]), coord(v[2]), coord(v[3])];
  const r: VpRect = [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
  return r[2] - r[0] > 1e-6 && r[3] - r[1] > 1e-6 ? r : null;
};
const HEX6 = /^#[0-9a-f]{6}$/i;
const HEAL: VpHeal[] = ["off", "luminance", "on"];

const ids = () => {
  const seen = new Set<string>();
  return (v: unknown, prefix: string) => {
    let id = asString(v, "", 40);
    if (!id || seen.has(id)) id = vpId(prefix);
    seen.add(id);
    return id;
  };
};

const planes = (v: unknown): VpPlane[] => {
  const idOf = ids();
  const out: VpPlane[] = [];
  for (const p of records(v, L.planes)) {
    const id = idOf(p.id, "plane");
    if (Array.isArray(p.quad) && p.quad.length === 4 && p.quad.every(isRecord)) {
      // Corners may sit off the layer (a wall that runs out of the picture), but not anywhere.
      const quad = p.quad.map((q: Record<string, unknown>): GalleryPoint => ({ x: within(q.x, 0.5, -4, 5), y: within(q.y, 0.5, -4, 5) })) as VpQuad;
      const extent = rect(p.extent);
      out.push({ id, quad, ...(extent ? { extent } : {}) });
    } else if (typeof p.parent === "string" && p.parent) {
      const edge = Math.round(within(p.edge, 1, 0, 3)) as VpEdge;
      const span = Array.isArray(p.span) && p.span.length === 2 ? pair(p.span) : null;
      out.push({
        id,
        parent: p.parent.slice(0, 40),
        edge,
        angle: within(p.angle, 90, L.angle.min, L.angle.max),
        length: within(p.length, 40, 1e-3, 1e6),
        ...(span && Math.abs(span[1] - span[0]) > 1e-6 ? { span: [Math.min(span[0], span[1]), Math.max(span[0], span[1])] as [number, number] } : {}),
      });
    }
  }
  // Only planes that hang, in the end, off a plane with four corners; one to an edge.
  const kept: VpPlane[] = out.filter((p) => "quad" in p);
  const have = new Set(kept.map((p) => p.id));
  const edges = new Set<string>();
  for (let pass = 0; pass < L.planes; pass += 1) {
    let added = false;
    for (const p of out) {
      if (!("parent" in p) || have.has(p.id) || !have.has(p.parent) || p.parent === p.id) continue;
      const key = `${p.parent}:${p.edge}`;
      if (edges.has(key)) continue;
      edges.add(key);
      kept.push(p);
      have.add(p.id);
      added = true;
    }
    if (!added) break;
  }
  return kept;
};

const points = (v: unknown): number[] => {
  if (!Array.isArray(v)) return [];
  const out: number[] = [];
  const n = Math.min(v.length - (v.length % 2), L.strokePoints * 2);
  for (let i = 0; i < n; i += 1) out.push(coord(v[i]));
  return out;
};

const ops = (v: unknown, roots: Set<string>, pictures: Set<string>): VpOp[] => {
  const idOf = ids();
  const out: VpOp[] = [];
  const group = (g: unknown, flatOk = false) => (typeof g === "string" && (roots.has(g) || (flatOk && g === "")) ? g : null);
  for (const o of records(v, L.ops)) {
    const heal = asEnum(o.heal, HEAL, "off");
    const opacity = within(o.opacity, 100, L.opacity.min, L.opacity.max);
    if (o.type === "stamp" || o.type === "brush") {
      const g = group(o.group);
      const pts = points(o.points);
      if (g === null || pts.length < 2) continue;
      const clip = rect(o.clip);
      const base = {
        id: idOf(o.id, "op"),
        group: g,
        points: pts,
        diameter: within(o.diameter, 100, 0.01, 1e5),
        hardness: within(o.hardness, 50, L.hardness.min, L.hardness.max),
        opacity,
        heal,
        ...(clip ? { clip } : {}),
      };
      if (o.type === "brush") out.push({ ...base, type: "brush", color: typeof o.color === "string" && HEX6.test(o.color) ? o.color.toLowerCase() : "#000000" });
      else {
        const src = group(o.srcGroup);
        if (src !== null) out.push({ ...base, type: "stamp", srcGroup: src, offset: pair(o.offset) });
      }
      continue;
    }
    if (o.type !== "float" && o.type !== "paste") continue;
    const g = group(o.group, o.type === "paste");
    if (g === null) continue;
    const place = {
      id: idOf(o.id, "op"),
      group: g,
      center: pair(o.center),
      scaleX: within(o.scaleX, 1, L.scale.min, L.scale.max),
      scaleY: within(o.scaleY, 1, L.scale.min, L.scale.max),
      rotation: within(o.rotation, 0, -360, 360),
      flip: asBoolean(o.flip, false),
      flop: asBoolean(o.flop, false),
      feather: within(o.feather, 0, 0, 1e4),
      opacity,
      heal,
    };
    if (o.type === "float") {
      const src = group(o.srcGroup);
      const srcRect = rect(o.srcRect);
      if (src !== null && srcRect) out.push({ ...place, type: "float", srcGroup: src, srcRect });
    } else if (typeof o.image === "string" && pictures.has(o.image)) {
      out.push({ ...place, type: "paste", image: o.image, width: within(o.width, 100, 1e-3, 1e6), height: within(o.height, 100, 1e-3, 1e6) });
    }
  }
  return out;
};

const images = (v: unknown): VpImage[] => {
  const idOf = ids();
  const out: VpImage[] = [];
  for (const im of records(v, L.images)) {
    const src = asImageSrc(im.src);
    if (!src.startsWith("data:image/")) continue;
    out.push({ id: idOf(im.id, "img"), src, width: Math.round(within(im.width, 1, 1, 16384)), height: Math.round(within(im.height, 1, 1, 16384)) });
  }
  return out;
};

const measures = (v: unknown, roots: Set<string>): VpMeasure[] => {
  const idOf = ids();
  return records(v, L.measures)
    .filter((m) => typeof m.group === "string" && roots.has(m.group))
    .map((m) => ({ id: idOf(m.id, "m"), group: m.group as string, a: pair(m.a), b: pair(m.b) }));
};

export const normalizeVanishingPoint = (value: Record<string, unknown>): VanishingPointSettings => {
  const d = defaultVanishingPoint();
  const ps = planes(value.planes);
  const roots = new Set(ps.filter((p) => "quad" in p).map((p) => p.id));
  const all = images(value.images);
  const edits = ops(value.ops, roots, new Set(all.map((i) => i.id)));
  const used = new Set(edits.flatMap((o) => (o.type === "paste" ? [o.image] : [])));
  return {
    kind: "vanishingPoint",
    refWidth: within(value.refWidth, 0, 0, 1e6),
    refHeight: within(value.refHeight, 0, 0, 1e6),
    planes: ps,
    ops: edits,
    images: all.filter((i) => used.has(i.id)),
    measures: measures(value.measures, roots),
    gridSize: within(value.gridSize, d.gridSize, L.gridSize.min, L.gridSize.max),
    measureScale: within(value.measureScale, 1, 1e-6, 1e6),
    renderGrids: asBoolean(value.renderGrids, false),
    renderMeasurements: asBoolean(value.renderMeasurements, false),
  };
};
