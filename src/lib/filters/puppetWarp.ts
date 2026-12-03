/**
 * Edit ▸ Puppet Warp: its settings — the pins, the mode, the mesh's density
 * and expansion — and how the mesh is packed for saving. puppetWarpEngine.ts
 * builds the mesh and bends it; this is the part the editor loads at startup.
 *
 * The saved mesh holds every vertex twice: where it was on the layer and
 * where the pins have pulled it, both as fractions of the layer. Drawing the
 * warp is then only a matter of moving triangles — no solving — so the
 * result is exactly what the workspace showed, at any resolution.
 */
import type { PuppetDensity, PuppetMesh, PuppetMode, PuppetPin, PuppetWarpSettings } from "../../types";

export const PUPPET_LIMITS = {
  /** Document px. */
  expansion: { min: -20, max: 100 },
  pins: 200,
  vertices: 20000,
  triangles: 40000,
  /** Fractions of the layer: pins and vertices may leave it, but not for ever. */
  reach: { min: -8, max: 9 },
  depth: { min: -999, max: 999 },
} as const;

export const PUPPET_MODES: { value: PuppetMode; label: string; description: string }[] = [
  { value: "rigid", label: "Rigid", description: "Keeps every part its own size and shape: the mesh bends at the joints, like a paper puppet." },
  { value: "normal", label: "Normal", description: "A little give everywhere: parts stretch and squeeze a bit as they are pulled." },
  { value: "distort", label: "Distort", description: "Highly elastic: parts grow as pins pull apart and shrink as they close in, as if seen in perspective." },
];

/** Triangles along the layer's longer side. */
export const PUPPET_DENSITIES: { value: PuppetDensity; label: string; steps: number }[] = [
  { value: "fewer", label: "Fewer Points", steps: 14 },
  { value: "normal", label: "Normal", steps: 24 },
  { value: "more", label: "More Points", steps: 40 },
];

export const puppetSteps = (density: PuppetDensity) => (PUPPET_DENSITIES.find((d) => d.value === density) ?? PUPPET_DENSITIES[1]).steps;

export const defaultPuppetWarp = (): PuppetWarpSettings => ({
  kind: "puppetWarp",
  mode: "normal",
  density: "normal",
  expansion: 2,
  pins: [],
  mesh: null,
  showMesh: true,
});

let counter = 0;
export const puppetId = () => {
  counter = (counter + 1) % 0x7fffffff;
  return `pin${Date.now().toString(36)}${counter.toString(36)}`;
};

const moved = (p: PuppetPin) => Math.abs(p.tx - p.x) > 1e-6 || Math.abs(p.ty - p.y) > 1e-6 || (p.rotate === "fixed" && Math.abs(p.angle) > 1e-6);

/** Does it change the picture at all? */
export const puppetActive = (s: PuppetWarpSettings) => !!s.mesh && s.pins.some(moved);

/** "5 pins · Rigid" */
export const puppetLabel = (s: PuppetWarpSettings): string => {
  if (!s.pins.length) return "No pins";
  const mode = PUPPET_MODES.find((m) => m.value === s.mode)?.label ?? "Normal";
  return `${s.pins.length} pin${s.pins.length === 1 ? "" : "s"} · ${mode}`;
};

/* -------------------------------------------------------------------------
 * Packing: plain little-endian numbers, as base64.
 * ---------------------------------------------------------------------- */

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
};

const fromBase64 = (text: string): Uint8Array | null => {
  try {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};

export const packFloats = (values: ArrayLike<number>): string => {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i += 1) view.setFloat32(i * 4, values[i], true);
  return toBase64(bytes);
};

/** The `count` numbers packed in `data`, or null unless it holds exactly that many, all finite. */
export const unpackFloats = (data: string, count: number): Float32Array | null => {
  const bytes = fromBase64(data);
  if (!bytes || bytes.length !== count * 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    const v = view.getFloat32(i * 4, true);
    if (!Number.isFinite(v)) return null;
    out[i] = v;
  }
  return out;
};

export const packIndices = (values: ArrayLike<number>): string => {
  const bytes = new Uint8Array(values.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < values.length; i += 1) view.setUint16(i * 2, values[i], true);
  return toBase64(bytes);
};

/** The `count` vertex numbers packed in `data`, or null unless it holds exactly that many, all below `limit`. */
export const unpackIndices = (data: string, count: number, limit: number): Uint16Array | null => {
  const bytes = fromBase64(data);
  if (!bytes || bytes.length !== count * 2) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Uint16Array(count);
  for (let i = 0; i < count; i += 1) {
    const v = view.getUint16(i * 2, true);
    if (v >= limit) return null;
    out[i] = v;
  }
  return out;
};

/** A mesh while it is worked on or drawn. Positions are fractions of the layer: x0, y0, x1, y1… */
export interface PuppetGeometry {
  rest: Float32Array;
  pos: Float32Array;
  /** Three vertex numbers per triangle, in drawing order. */
  tris: Uint16Array;
}

export const packPuppetMesh = (g: PuppetGeometry): PuppetMesh => ({
  vertices: g.rest.length / 2,
  triangles: g.tris.length / 3,
  rest: packFloats(g.rest),
  pos: packFloats(g.pos),
  tris: packIndices(g.tris),
});

const unpacked = new WeakMap<PuppetMesh, PuppetGeometry | null>();

/** The mesh as numbers, or null if it isn't whole. (Kept per mesh object: a filter is drawn many times.) */
export const unpackPuppetMesh = (m: PuppetMesh | null | undefined): PuppetGeometry | null => {
  if (!m) return null;
  const hit = unpacked.get(m);
  if (hit !== undefined) return hit;
  let out: PuppetGeometry | null = null;
  const { vertices: n, triangles: t } = m;
  if (Number.isInteger(n) && Number.isInteger(t) && n >= 3 && t >= 1 && n <= PUPPET_LIMITS.vertices && t <= PUPPET_LIMITS.triangles && typeof m.rest === "string" && typeof m.pos === "string" && typeof m.tris === "string") {
    const rest = unpackFloats(m.rest, n * 2);
    const pos = unpackFloats(m.pos, n * 2);
    const tris = unpackIndices(m.tris, t * 3, n);
    const { min, max } = PUPPET_LIMITS.reach;
    const inReach = (a: Float32Array) => a.every((v) => v >= min && v <= max);
    if (rest && pos && tris && inReach(rest) && inReach(pos)) out = { rest, pos, tris };
  }
  unpacked.set(m, out);
  return out;
};

/**
 * How far the warped mesh reaches past the layer's own box, as fractions of
 * its width and height — what must be added around the layer for nothing
 * that was pulled outside to be cut off.
 */
export const puppetOutset = (s: PuppetWarpSettings): { x: number; y: number } => {
  const g = puppetActive(s) ? unpackPuppetMesh(s.mesh) : null;
  if (!g) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (let i = 0; i < g.pos.length; i += 2) {
    // Only vertices that moved count: the mesh's own margin around the layer holds nothing.
    if (Math.abs(g.pos[i] - g.rest[i]) < 1e-5 && Math.abs(g.pos[i + 1] - g.rest[i + 1]) < 1e-5) continue;
    x = Math.max(x, -g.pos[i], g.pos[i] - 1);
    y = Math.max(y, -g.pos[i + 1], g.pos[i + 1] - 1);
  }
  return { x, y };
};
