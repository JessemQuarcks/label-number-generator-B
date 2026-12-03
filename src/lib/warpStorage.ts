/**
 * Loading Puppet Warp's and Perspective Warp's settings from a saved
 * document: a mesh that doesn't unpack whole is dropped (and the pins go
 * back to where they were put), planes that a perspective map can't carry
 * are left out, every number is clamped and every list capped — so a
 * hand-edited or damaged file can never feed the engines something they
 * can't draw.
 */
import type { PerspectiveLock, PerspectivePoint, PerspectiveWarpSettings, PuppetPin, PuppetWarpSettings } from "../types";
import { asBoolean, asEnum, asNumber, asString, isRecord } from "./sanitize";
import { PUPPET_LIMITS as P, defaultPuppetWarp, puppetId, unpackPuppetMesh } from "./filters/puppetWarp";
import { PERSPECTIVE_LIMITS as V, defaultPerspectiveWarp, planeEdges, quadCorners, quadUsable, tidy } from "./filters/perspectiveWarp";

const within = (v: unknown, fallback: number, lo: number, hi: number) => Math.min(Math.max(asNumber(v, fallback), lo), hi) + 0;

export const normalizePuppetWarp = (value: Record<string, unknown>): PuppetWarpSettings => {
  const d = defaultPuppetWarp();
  const raw = isRecord(value.mesh) ? value.mesh : null;
  const candidate = raw
    ? { vertices: asNumber(raw.vertices, 0), triangles: asNumber(raw.triangles, 0), rest: asString(raw.rest, "", 4_000_000), pos: asString(raw.pos, "", 4_000_000), tris: asString(raw.tris, "", 4_000_000) }
    : null;
  const mesh = candidate && unpackPuppetMesh(candidate) ? candidate : null;
  const seen = new Set<string>();
  const pins = (Array.isArray(value.pins) ? value.pins : [])
    .filter(isRecord)
    .slice(0, P.pins)
    .map((p): PuppetPin => {
      let id = asString(p.id, "", 40);
      if (!id || seen.has(id)) id = puppetId();
      seen.add(id);
      const x = within(p.x, 0.5, P.reach.min, P.reach.max);
      const y = within(p.y, 0.5, P.reach.min, P.reach.max);
      return {
        id,
        x,
        y,
        // Without its mesh a warp can't be drawn: the pins are back where they were put.
        tx: mesh ? within(p.tx, x, P.reach.min, P.reach.max) : x,
        ty: mesh ? within(p.ty, y, P.reach.min, P.reach.max) : y,
        rotate: mesh ? asEnum(p.rotate, ["auto", "fixed"] as const, "auto") : "auto",
        angle: mesh ? Math.round(within(p.angle, 0, -180, 180) * 10) / 10 + 0 : 0,
        depth: Math.round(within(p.depth, 0, P.depth.min, P.depth.max)) + 0,
      };
    });
  return {
    kind: "puppetWarp",
    mode: asEnum(value.mode, ["rigid", "normal", "distort"] as const, d.mode),
    density: asEnum(value.density, ["fewer", "normal", "more"] as const, d.density),
    expansion: Math.round(within(value.expansion, d.expansion, P.expansion.min, P.expansion.max)) + 0,
    pins,
    mesh: pins.length ? mesh : null,
    showMesh: asBoolean(value.showMesh, d.showMesh),
  };
};

export const normalizePerspectiveWarp = (value: Record<string, unknown>): PerspectiveWarpSettings => {
  const d = defaultPerspectiveWarp();
  const coord = (v: unknown, fallback: number) => within(v, fallback, V.reach.min, V.reach.max);
  const points = (Array.isArray(value.points) ? value.points : [])
    .filter(isRecord)
    .slice(0, V.points)
    .map((p): PerspectivePoint => {
      const x = coord(p.x, 0);
      const y = coord(p.y, 0);
      return { x, y, wx: coord(p.wx, x), wy: coord(p.wy, y) };
    });
  const corner = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < points.length ? v : -1);
  const quads = (Array.isArray(value.quads) ? value.quads : [])
    .filter((q): q is unknown[] => Array.isArray(q) && q.length === 4)
    .map((q) => q.map(corner) as [number, number, number, number])
    .filter((q) => q.every((i) => i >= 0) && new Set(q).size === 4)
    // A plane must be one a perspective map can carry, before and after.
    .filter((q) => quadUsable(quadCorners(points, q, false)) && quadUsable(quadCorners(points, q, true)))
    .slice(0, V.quads);
  const edges = new Set(planeEdges(quads).map(([a, b]) => `${a}:${b}`));
  const locks = (Array.isArray(value.locks) ? value.locks : [])
    .filter(isRecord)
    .map((l): PerspectiveLock => ({ a: corner(l.a), b: corner(l.b), axis: asEnum(l.axis, ["h", "v"] as const, "v") }))
    .filter((l) => l.a >= 0 && l.b >= 0 && edges.has(`${Math.min(l.a, l.b)}:${Math.max(l.a, l.b)}`))
    .slice(0, V.points * 2);
  return tidy({ kind: "perspectiveWarp", points, quads, locks, showGrid: asBoolean(value.showGrid, d.showGrid) });
};
