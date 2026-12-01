/**
 * Loading Liquify's settings from a saved document or a mesh file: a mesh
 * that doesn't unpack to exactly its grid is dropped, every slider is
 * clamped, faces are capped — so a hand-edited or damaged file can never
 * feed the engine something it can't warp.
 */
import type { GalleryPoint, LiquifyBrush, LiquifyFace, LiquifyGrid, LiquifySettings } from "../types";
import { asBoolean, asNumber, asString, isRecord } from "./sanitize";
import {
  FACE_ADJUST_KEYS,
  LIQUIFY_FACE_MAX,
  LIQUIFY_LIMITS as L,
  MESH_FILE_TYPE,
  MESH_MAX,
  defaultFaceAdjust,
  defaultLiquifyBrush,
  liquifyId,
  unpackInt16,
} from "./filters/liquify";

const within = (v: unknown, fallback: number, lo: number, hi: number) => Math.min(Math.max(asNumber(v, fallback), lo), hi);
const whole = (v: unknown, fallback: number, lo: number, hi: number) => Math.round(within(v, fallback, lo, hi)) + 0;
/** Faces and their features may sit a little off the layer, but not anywhere. */
const point = (v: unknown, fx: number, fy: number): GalleryPoint => {
  const r = isRecord(v) ? v : {};
  return { x: within(r.x, fx, -1, 2), y: within(r.y, fy, -1, 2) };
};

/** A packed grid, if it holds exactly `perNode` numbers for each of its nodes. */
const grid = (v: unknown, perNode: number): LiquifyGrid | null => {
  if (!isRecord(v) || typeof v.data !== "string") return null;
  const cols = asNumber(v.cols, 0);
  const rows = asNumber(v.rows, 0);
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 2 || rows < 2 || cols > MESH_MAX || rows > MESH_MAX) return null;
  // The packed text can't be longer than every number written out in full.
  if (v.data.length > cols * rows * perNode * 4 + 64) return null;
  return unpackInt16(v.data, cols * rows * perNode) ? { cols, rows, data: v.data } : null;
};

const brush = (v: unknown): LiquifyBrush => {
  const r = isRecord(v) ? v : {};
  const d = defaultLiquifyBrush();
  return {
    size: whole(r.size, d.size, L.size.min, L.size.max),
    density: whole(r.density, d.density, L.density.min, L.density.max),
    pressure: whole(r.pressure, d.pressure, L.pressure.min, L.pressure.max),
    rate: whole(r.rate, d.rate, L.rate.min, L.rate.max),
    stylusPressure: asBoolean(r.stylusPressure, d.stylusPressure),
    pinEdges: asBoolean(r.pinEdges, d.pinEdges),
  };
};

const faces = (v: unknown): LiquifyFace[] => {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : [])
    .filter(isRecord)
    .slice(0, LIQUIFY_FACE_MAX)
    .map((f): LiquifyFace => {
      let id = asString(f.id, "", 40);
      if (!id || seen.has(id)) id = liquifyId();
      seen.add(id);
      const a = isRecord(f.adjust) ? f.adjust : {};
      const adjust = defaultFaceAdjust();
      for (const k of FACE_ADJUST_KEYS) adjust[k] = whole(a[k], 0, L.adjust.min, L.adjust.max);
      const center = point(f.center, 0.5, 0.5);
      const width = within(f.width, 0.3, 0.005, 4);
      const height = within(f.height, 0.4, 0.005, 4);
      const at = (fx: number, fy: number): [number, number] => [center.x + (fx - 0.5) * width, center.y + (fy - 0.5) * height];
      return {
        id,
        center,
        width,
        height,
        angle: Math.round(within(f.angle, 0, -360, 360) * 10) / 10 + 0,
        leftEye: point(f.leftEye, ...at(0.3, 0.4)),
        rightEye: point(f.rightEye, ...at(0.7, 0.4)),
        nose: point(f.nose, ...at(0.5, 0.6)),
        mouth: point(f.mouth, ...at(0.5, 0.78)),
        adjust,
      };
    });
};

export const normalizeLiquify = (value: Record<string, unknown>): LiquifySettings => {
  const mesh = grid(value.mesh, 2);
  const freeze = grid(value.freeze, 1);
  return { kind: "liquify", mesh, freeze, faces: faces(value.faces), brush: brush(value.brush) };
};

/** A file from Save Mesh…: its mesh, freeze mask and faces — or null if it isn't one. */
export const normalizeLiquifyMeshFile = (value: unknown): Pick<LiquifySettings, "mesh" | "freeze" | "faces"> | null => {
  if (!isRecord(value) || value.type !== MESH_FILE_TYPE) return null;
  const s = normalizeLiquify(value);
  return { mesh: s.mesh, freeze: s.freeze, faces: s.faces };
};
