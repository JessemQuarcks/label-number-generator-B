/**
 * Reading paths from saved or imported designs defensively: anything
 * malformed is dropped or clamped, never trusted.
 */
import type { DesignPath, PathOp, PathPoint, Subpath, VectorMask, VectorPath } from "../../types";
import { asString, isRecord } from "../sanitize";
import { newId } from "../units";

export const PATH_OPS: PathOp[] = ["combine", "subtract", "intersect", "exclude"];
export const MAX_SUBPATHS = 500;
export const MAX_POINTS = 5000;
export const MAX_DESIGN_PATHS = 100;
/** Coordinates beyond this are nonsense (mm, or box fractions). */
const LIMIT = 1e5;

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(LIMIT, Math.max(-LIMIT, v)) : null;

const handle = (v: unknown) => {
  if (!isRecord(v)) return undefined;
  const x = num(v.x);
  const y = num(v.y);
  return x === null || y === null ? undefined : { x, y };
};

const point = (v: unknown): PathPoint | null => {
  if (!isRecord(v)) return null;
  const x = num(v.x);
  const y = num(v.y);
  if (x === null || y === null) return null;
  const p: PathPoint = { x, y };
  const hin = handle(v.in);
  const hout = handle(v.out);
  if (hin) p.in = hin;
  if (hout) p.out = hout;
  if (v.smooth === true) p.smooth = true;
  if (v.auto === true) p.auto = true;
  return p;
};

const subpath = (v: unknown): Subpath | null => {
  if (!isRecord(v) || !Array.isArray(v.points)) return null;
  const points = v.points
    .slice(0, MAX_POINTS)
    .map(point)
    .filter((p): p is PathPoint => p !== null);
  if (points.length === 0) return null;
  const op = PATH_OPS.includes(v.op as PathOp) ? (v.op as PathOp) : "combine";
  return { points, closed: v.closed === true && points.length > 1, op };
};

export const normalizeVectorPath = (v: unknown): VectorPath | null => {
  if (!isRecord(v) || !Array.isArray(v.subpaths)) return null;
  return {
    subpaths: v.subpaths
      .slice(0, MAX_SUBPATHS)
      .map(subpath)
      .filter((s): s is Subpath => s !== null),
  };
};

export const normalizeVectorMask = (v: unknown): VectorMask | undefined => {
  if (!isRecord(v)) return undefined;
  const path = normalizeVectorPath(v.path);
  return path ? { path, enabled: v.enabled !== false } : undefined;
};

/** The Paths panel list: ids unique, at most one Work Path. */
export const normalizeDesignPaths = (v: unknown): DesignPath[] => {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  let work = false;
  const out: DesignPath[] = [];
  for (const item of v.slice(0, MAX_DESIGN_PATHS)) {
    if (!isRecord(item)) continue;
    const path = normalizeVectorPath(item.path);
    if (!path) continue;
    let id = asString(item.id, "", 100) || newId();
    if (seen.has(id)) id = newId();
    seen.add(id);
    const isWork = item.work === true && !work;
    if (isWork) work = true;
    out.push({ id, name: asString(item.name, "Path", 120) || "Path", ...(isWork ? { work: true } : {}), path });
  }
  return out;
};
