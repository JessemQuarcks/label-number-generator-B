import { describe, expect, it } from "vitest";
import type { PathPoint, ShapeElement, Subpath, VectorPath } from "../../types";
import {
  cubicAt,
  dist,
  flattenSubpath,
  hitAnchor,
  hitComponent,
  hitSegment,
  mapPath,
  parsePathD,
  pathBounds,
  pathD,
  segment,
} from "./bezier";
import { applyCurvature, fitCurve, simplifyPolyline } from "./fit";
import {
  anchorKey,
  appendPoint,
  bendSegment,
  closeSubpath,
  deleteAnchors,
  deletePoint,
  dragHandles,
  insertPoint,
  moveAnchors,
  moveHandle,
  popPoint,
  reverseSubpath,
  startSubpath,
  toggleAutoCorner,
} from "./edit";
import { pathToSelection, regionMarkup, selectionToPath } from "./region";
import { edgeMap, nearestRidge, snapToEdge, traceEdge } from "./edges";
import { readTarget, shapePatch } from "./targets";
import { normalizeDesignPaths, normalizeVectorPath } from "./normalize";
import { coverage, emptySelection } from "../selection/mask";
import { fillRect } from "../selection/shapes";
import { normalizeState } from "../storage";

const sq = (x: number, y: number, s: number, op: Subpath["op"] = "combine"): Subpath => ({
  points: [
    { x, y },
    { x: x + s, y },
    { x: x + s, y: y + s },
    { x, y: y + s },
  ],
  closed: true,
  op,
});

const curve: Subpath = {
  points: [
    { x: 0, y: 0, out: { x: 0, y: 10 } },
    { x: 10, y: 0, in: { x: 10, y: 10 } },
  ],
  closed: false,
  op: "combine",
};

describe("Bézier geometry", () => {
  it("draws straight sides as lines and curves as cubics, closing with Z", () => {
    expect(pathD({ subpaths: [sq(0, 0, 10)] })).toBe("M0 0 L10 0 L10 10 L0 10 L0 0 Z");
    expect(pathD({ subpaths: [curve] })).toBe("M0 0 C0 10 10 10 10 0");
  });

  it("measures the curve itself, not its handles", () => {
    const b = pathBounds({ subpaths: [curve] })!;
    // The handles reach y = 10, but the curve peaks at 7.5.
    expect(b.height).toBeCloseTo(7.5, 2);
    expect(b.width).toBeCloseTo(10, 5);
  });

  it("hit-tests anchors, segments and the inside of components", () => {
    const path: VectorPath = { subpaths: [sq(0, 0, 10), sq(20, 0, 10)] };
    expect(hitAnchor(path, { x: 10.2, y: 0.1 }, 0.5)).toMatchObject({ sub: 0, index: 1 });
    const seg = hitSegment(path, { x: 5, y: 10.3 }, 0.5)!;
    expect(seg).toMatchObject({ sub: 0, seg: 2 });
    expect(seg.t).toBeCloseTo(0.5, 2);
    expect(hitComponent(path, { x: 25, y: 5 }, 0.5)).toBe(1);
    expect(hitComponent(path, { x: 15, y: 5 }, 0.5)).toBeNull();
  });

  it("parses SVG path data, including arcs and relative commands", () => {
    const rect = parsePathD("M0 0 H10 V5 H0 Z");
    expect(rect.subpaths).toHaveLength(1);
    expect(rect.subpaths[0].closed).toBe(true);
    expect(rect.subpaths[0].points.map((p) => [p.x, p.y])).toEqual([
      [0, 0],
      [10, 0],
      [10, 5],
      [0, 5],
    ]);
    // A full circle from two arcs: every flattened point sits on the radius.
    const circle = parsePathD("M0 5 A5 5 0 1 0 10 5 A5 5 0 1 0 0 5 Z");
    for (const p of flattenSubpath(circle.subpaths[0], 0.01)) expect(dist(p, { x: 5, y: 5 })).toBeCloseTo(5, 1);
    const rel = parsePathD("m1 1 l2 0 l0 2 z");
    expect(rel.subpaths[0].points.map((p) => [p.x, p.y])).toEqual([
      [1, 1],
      [3, 1],
      [3, 3],
    ]);
  });
});

describe("Curve fitting", () => {
  it("drops points that hardly stray from a line", () => {
    const pts = Array.from({ length: 11 }, (_, i) => ({ x: i, y: i % 2 ? 0.01 : 0 }));
    expect(simplifyPolyline(pts, 0.1)).toEqual([pts[0], pts[10]]);
  });

  it("fits a sampled arc with few anchors that stay within the error", () => {
    const arc = Array.from({ length: 60 }, (_, i) => {
      const a = (i / 59) * Math.PI;
      return { x: 10 - Math.cos(a) * 10, y: Math.sin(a) * 10 };
    });
    const points = fitCurve(arc, 0.1);
    expect(points.length).toBeLessThanOrEqual(4);
    const sp: Subpath = { points, closed: false, op: "combine" };
    const drawn = flattenSubpath(sp, 0.01);
    for (const p of arc) expect(Math.min(...drawn.map((q) => dist(p, q)))).toBeLessThan(0.2);
  });

  it("keeps sharp turns as corners", () => {
    const pts = [
      ...Array.from({ length: 10 }, (_, i) => ({ x: i, y: 0 })),
      ...Array.from({ length: 10 }, (_, i) => ({ x: 9, y: i + 1 })),
    ];
    const points = fitCurve(pts, 0.1);
    const corner = points.find((p) => dist(p, { x: 9, y: 0 }) < 0.01);
    expect(corner).toBeDefined();
    expect(corner!.smooth).toBeUndefined();
  });

  it("gives Curvature Pen points handles along their neighbours, and corners none", () => {
    const sp: Subpath = {
      points: [
        { x: 0, y: 0, auto: true, smooth: true },
        { x: 10, y: 10, auto: true, smooth: true },
        { x: 20, y: 0, auto: true, smooth: true },
      ],
      closed: false,
      op: "combine",
    };
    const mid = applyCurvature(sp).points[1];
    // Horizontal handles at the peak, a third of the way to each neighbour (in x).
    expect(mid.in!.y).toBeCloseTo(10);
    expect(mid.out!.y).toBeCloseTo(10);
    expect(mid.out!.x - 10).toBeCloseTo(10 / 3, 5);
    const corner = applyCurvature({ ...sp, points: sp.points.map((p, i) => (i === 1 ? { ...p, smooth: undefined } : p)) }).points[1];
    expect(corner.in).toBeUndefined();
    expect(corner.out).toBeUndefined();
  });
});

describe("Editing paths", () => {
  it("draws with the pen: start, append, drag out handles, close", () => {
    const started = startSubpath({ subpaths: [] }, { x: 0, y: 0 }, "combine");
    const sub = started.sub;
    let path = started.path;
    path = appendPoint(path, sub, { x: 10, y: 0 });
    path = appendPoint(path, sub, dragHandles({ x: 10, y: 10 }, { x: 15, y: 10 }));
    const dragged = path.subpaths[0].points[2];
    expect(dragged.out).toEqual({ x: 15, y: 10 });
    expect(dragged.in).toEqual({ x: 5, y: 10 });
    expect(dragged.smooth).toBe(true);
    path = closeSubpath(path, sub);
    expect(path.subpaths[0].closed).toBe(true);
    // Alt-drag breaks the handles: only the out handle moves.
    const broken = dragHandles(dragged, { x: 10, y: 20 }, { breakIn: true });
    expect(broken.in).toEqual({ x: 5, y: 10 });
    expect(broken.smooth).toBeUndefined();
  });

  it("Backspace removes the last anchor, and the component with its only anchor", () => {
    const path: VectorPath = { subpaths: [{ points: [{ x: 0, y: 0 }, { x: 5, y: 0 }], closed: false, op: "combine" }] };
    const one = popPoint(path, 0);
    expect(one.subpaths[0].points).toHaveLength(1);
    expect(popPoint(one, 0).subpaths).toHaveLength(0);
  });

  it("reverses a component so drawing can continue from its start", () => {
    const r = reverseSubpath({ subpaths: [curve] }, 0).subpaths[0];
    expect(r.points[0]).toMatchObject({ x: 10, y: 0, out: { x: 10, y: 10 } });
    expect(r.points[1]).toMatchObject({ x: 0, y: 0, in: { x: 0, y: 10 } });
  });

  it("adds an anchor without changing the shape", () => {
    const before = segment(curve, 0);
    const { path, index } = insertPoint({ subpaths: [curve] }, 0, 0, 0.3);
    expect(index).toBe(1);
    const sp = path.subpaths[0];
    expect(sp.points).toHaveLength(3);
    expect(dist(sp.points[1], cubicAt(before, 0.3))).toBeLessThan(1e-9);
    // A point a little along the second half lies on the original curve.
    const after = segment(sp, 1);
    const probe = cubicAt(after, 0.5);
    const t = 0.3 + 0.7 * 0.5;
    expect(dist(probe, cubicAt(before, t))).toBeLessThan(1e-9);
  });

  it("deletes an anchor and refits the curve it sat on", () => {
    const { path } = insertPoint({ subpaths: [curve] }, 0, 0, 0.5);
    const back = deletePoint(path, 0, 1).subpaths[0];
    expect(back.points).toHaveLength(2);
    // The refitted segment passes close to the original peak.
    expect(cubicAt(segment(back, 0), 0.5).y).toBeCloseTo(7.5, 1);
  });

  it("deleting anchors with Direct Selection splits a closed component into open runs", () => {
    const path: VectorPath = { subpaths: [sq(0, 0, 10)] };
    const out = deleteAnchors(path, [anchorKey(0, 0)]);
    expect(out.subpaths).toHaveLength(1);
    expect(out.subpaths[0].closed).toBe(false);
    expect(out.subpaths[0].points.map((p) => [p.x, p.y])).toEqual([
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    // Two opposite corners gone leaves two lone anchors, which are dropped.
    expect(deleteAnchors(path, [anchorKey(0, 0), anchorKey(0, 2)]).subpaths).toHaveLength(0);
  });

  it("moves selected anchors with their handles", () => {
    const moved = moveAnchors({ subpaths: [curve] }, new Set([anchorKey(0, 0)]), 1, 2).subpaths[0].points[0];
    expect(moved).toMatchObject({ x: 1, y: 2, out: { x: 1, y: 12 } });
  });

  it("a smooth point's opposite handle swings to stay in line, unless broken", () => {
    const p: PathPoint = { x: 0, y: 0, in: { x: -5, y: 0 }, out: { x: 5, y: 0 }, smooth: true };
    const swung = moveHandle(p, "out", { x: 0, y: 3 });
    expect(swung.in!.x).toBeCloseTo(0);
    expect(swung.in!.y).toBeCloseTo(-5);
    const broken = moveHandle(p, "out", { x: 0, y: 3 }, true);
    expect(broken.in).toEqual({ x: -5, y: 0 });
    expect(broken.smooth).toBeUndefined();
  });

  it("bending a segment makes it pass through the dragged point", () => {
    const line: Subpath = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }], closed: false, op: "combine" };
    const bent = bendSegment({ subpaths: [line] }, 0, 0, 0.5, { x: 5, y: 4 }).subpaths[0];
    expect(dist(cubicAt(segment(bent, 0), 0.5), { x: 5, y: 4 })).toBeLessThan(1e-9);
  });

  it("toggles a Curvature Pen point between smooth and corner", () => {
    const sp: Subpath = {
      points: [
        { x: 0, y: 0, auto: true, smooth: true },
        { x: 10, y: 10, auto: true, smooth: true },
        { x: 20, y: 0, auto: true, smooth: true },
      ],
      closed: false,
      op: "combine",
    };
    const corner = toggleAutoCorner({ subpaths: [applyCurvature(sp)] }, 0, 1).subpaths[0].points[1];
    expect(corner.in).toBeUndefined();
    const smooth = toggleAutoCorner({ subpaths: [{ ...sp, points: sp.points.map((p, i) => (i === 1 ? corner : p)) }] }, 0, 1)
      .subpaths[0].points[1];
    expect(smooth.in).toBeDefined();
  });
});

describe("Path areas and path operations", () => {
  const size = { width: 40, height: 20, pxPerMm: 1 };
  const area = (path: VectorPath) => Math.round(coverage(pathToSelection(path, size)) * 800);

  it("combines, subtracts, intersects and excludes in order", () => {
    const a = sq(0, 0, 10);
    expect(area({ subpaths: [a] })).toBe(100);
    expect(area({ subpaths: [a, sq(5, 0, 10, "combine")] })).toBe(150);
    expect(area({ subpaths: [a, sq(5, 0, 10, "subtract")] })).toBe(50);
    expect(area({ subpaths: [a, sq(5, 0, 10, "intersect")] })).toBe(50);
    expect(area({ subpaths: [a, sq(5, 0, 10, "exclude")] })).toBe(100);
    // Nothing to cut from: a lone subtract leaves nothing.
    expect(area({ subpaths: [sq(0, 0, 10, "subtract")] })).toBe(0);
  });

  it("fills open components as though closed", () => {
    const open = { ...sq(0, 0, 10), closed: false };
    expect(area({ subpaths: [open] })).toBe(100);
  });

  it("builds SVG mask markup for each operation, with unique ids", () => {
    const { defs, body } = regionMarkup(
      { subpaths: [sq(0, 0, 10), sq(5, 0, 10, "subtract"), sq(0, 0, 4, "intersect"), sq(2, 2, 4, "exclude")] },
      "my id",
      { x: -1, y: -1, width: 30, height: 30 }
    );
    // The subtracted square is folded into the area the exclude keeps in defs.
    expect(defs).toContain('fill="#000"');
    expect(defs).toContain('id="my_id-2-m"');
    expect(defs).toContain('id="my_id-3-g"');
    expect(body).toContain("url(#my_id-3-ns)");
  });

  it("traces a selection back into a path: islands combine, holes subtract", () => {
    const sel = emptySelection({ width: 60, height: 60, pxPerMm: 2 });
    const outer = fillRect(sel, { x: 10, y: 10, width: 40, height: 40 }, false);
    const hole = fillRect(sel, { x: 20, y: 20, width: 20, height: 20 }, false);
    const ring = { ...outer, data: Uint8ClampedArray.from(outer.data, (v, i) => (hole.data[i] ? 0 : v)) };
    const path = selectionToPath(ring, 1);
    expect(path.subpaths.map((s) => s.op)).toEqual(["combine", "subtract"]);
    // In mm (2 px per mm): the outer square spans 5–25 mm.
    const b = pathBounds({ subpaths: [path.subpaths[0]] })!;
    expect(b.x).toBeCloseTo(5, 0);
    expect(b.width).toBeCloseTo(20, 0);
    // And back to a selection: the same pixels.
    const again = pathToSelection(path, ring, { antiAlias: false });
    let diff = 0;
    for (let i = 0; i < ring.data.length; i += 1) if ((ring.data[i] > 127) !== (again.data[i] > 127)) diff += 1;
    expect(diff).toBeLessThan(ring.data.length * 0.01);
  });
});

describe("Edges", () => {
  // A dark square on white: its outline is the only edge.
  const img = (() => {
    const w = 40;
    const h = 40;
    const data = new Uint8ClampedArray(w * h * 4).fill(255);
    for (let y = 10; y < 30; y += 1)
      for (let x = 10; x < 30; x += 1) {
        const i = (y * w + x) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    return { width: w, height: h, data };
  })();
  const map = edgeMap(img);

  it("snaps to the nearest strong edge, or not at all when none is near", () => {
    const snapped = snapToEdge(map, 6, 20, 6, 0.3)!;
    expect(Math.abs(snapped.x - 9.5)).toBeLessThanOrEqual(1);
    expect(snapToEdge(map, 20, 20, 3, 0.3)).toBeNull();
  });

  it("traces a whole edge from one click, round to a closed loop", () => {
    const seed = nearestRidge(map, 10, 20, 3, 0.2)!;
    expect(seed).not.toBeNull();
    const chain = traceEdge(map, seed, 0.2);
    expect(chain.points.length).toBeGreaterThan(60);
    expect(chain.closed).toBe(true);
  });
});

describe("Shape layers and vector masks", () => {
  const shape = (extra: Partial<ShapeElement> = {}): ShapeElement => ({
    id: "s",
    type: "shape",
    name: "Shape",
    x: 10,
    y: 10,
    width: 20,
    height: 10,
    rotation: 0,
    visible: true,
    fill: "#f00",
    border: { style: "none", width: 0, color: "#000", radius: 0 },
    ...extra,
  });
  const design = (el: ShapeElement) => ({
    id: "d",
    name: "D",
    width: 100,
    height: 50,
    unit: "mm" as const,
    background: "#fff",
    border: { style: "none" as const, width: 0, color: "#000", radius: 0 },
    elements: [el],
  });

  it("reads a built-in shape as an editable path where it is drawn", () => {
    const path = readTarget(design(shape()), { kind: "shape", id: "s" })!;
    const b = pathBounds(path)!;
    expect(b).toMatchObject({ x: 10, y: 10, width: 20, height: 10 });
  });

  it("refits the box to an edited outline, keeping a rotated shape exactly in place", () => {
    const el = shape({ rotation: 30 });
    const path = readTarget(design(el), { kind: "shape", id: "s" })!;
    // Drag one corner far out.
    const keys = new Set([anchorKey(0, 2)]);
    const edited = moveAnchors(path, keys, 8, 6);
    const patch = shapePatch(el, edited);
    expect(patch.width).toBeGreaterThan(20);
    const next = { ...el, ...patch } as ShapeElement;
    const back = readTarget(design(next), { kind: "shape", id: "s" })!;
    const want = edited.subpaths[0].points;
    back.subpaths[0].points.forEach((p, i) => expect(dist(p, want[i])).toBeLessThan(1e-3));
  });

  it("stores the outline in box fractions, so resizing the layer scales it", () => {
    const el = shape();
    const path = mapPath(readTarget(design(el), { kind: "shape", id: "s" })!, (p) => p);
    const next = { ...el, ...shapePatch(el, path), width: 40 } as ShapeElement;
    expect(pathBounds(readTarget(design(next), { kind: "shape", id: "s" })!)!.width).toBeCloseTo(40, 5);
  });
});

describe("Saving paths", () => {
  it("drops malformed points and components, and keeps one Work Path", () => {
    expect(normalizeVectorPath({ subpaths: [{ points: [{ x: 1, y: "no" }], closed: true }, { points: [{ x: 1, y: 2 }], op: "bogus" }] })).toEqual({
      subpaths: [{ points: [{ x: 1, y: 2 }], closed: false, op: "combine" }],
    });
    const list = normalizeDesignPaths([
      { id: "a", name: "Work Path", work: true, path: { subpaths: [] } },
      { id: "a", name: "Another", work: true, path: { subpaths: [] } },
      { id: "c", name: "Bad" },
    ]);
    expect(list).toHaveLength(2);
    expect(list[0].work).toBe(true);
    expect(list[1].work).toBeUndefined();
    expect(list[1].id).not.toBe("a");
  });

  it("round-trips paths, path shapes and vector masks through the store", () => {
    const path = { subpaths: [sq(0, 0, 1)] };
    const state = normalizeState({
      version: 1,
      activeId: "d",
      print: { startNumber: 1, count: 1, gap: 4 },
      designs: [
        {
          id: "d",
          name: "D",
          width: 50,
          height: 50,
          unit: "mm",
          background: "#fff",
          border: { style: "none", width: 0, color: "#000", radius: 0 },
          paths: [{ id: "p1", name: "Path 1", path }],
          elements: [
            { id: "s", type: "shape", shape: "path", path, name: "S", x: 0, y: 0, width: 5, height: 5, rotation: 0, visible: true, fill: "#000", border: { style: "none", width: 0, color: "#000", radius: 0 } },
            { id: "t", type: "shape", shape: "path", name: "No outline", x: 0, y: 0, width: 5, height: 5, rotation: 0, visible: true, fill: "#000", border: { style: "none", width: 0, color: "#000", radius: 0 }, vectorMask: { path, enabled: false } },
          ],
        },
      ],
    });
    const d = state!.designs[0];
    expect(d.paths).toEqual([{ id: "p1", name: "Path 1", path }]);
    expect(d.elements[0]).toMatchObject({ shape: "path", path });
    // A path shape with no outline falls back to a rectangle; its vector mask survives.
    expect(d.elements[1]).not.toHaveProperty("shape");
    expect(d.elements[1].vectorMask).toEqual({ path, enabled: false });
  });
});
