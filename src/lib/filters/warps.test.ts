import { describe, expect, it } from "vitest";
import type { PerspectiveWarpSettings, PuppetWarpSettings } from "../../types";
import type { Pixels } from "./noise";
import { drawMesh, triangleAt } from "./meshWarp";
import { defaultPuppetWarp, packPuppetMesh, puppetActive, puppetLabel, puppetOutset, unpackPuppetMesh } from "./puppetWarp";
import { PuppetSolver, buildPuppetMesh, meshPointAt, meshPointPosition, orderByDepth, puppetWarp, transferWarp } from "./puppetWarpEngine";
import {
  addPlane,
  applyLocks,
  defaultPerspectiveWarp,
  findJoin,
  joinPlanes,
  joinedPlanes,
  perspectiveActive,
  perspectiveLabel,
  perspectiveMap,
  perspectiveOutset,
  planesUsable,
  removePlane,
  straighten,
} from "./perspectiveWarp";
import { perspectiveWarp } from "./perspectiveWarpRender";
import { applyFilter } from "./stack";
import { filterReach } from "./index";
import { normalizePerspectiveWarp, normalizePuppetWarp } from "../warpStorage";

/** A picture whose red is its column and green its row; `shape` says where it is drawn at all. */
const picture = (w: number, h: number, shape: (x: number, y: number) => boolean = () => true): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (shape(x, y)) data.set([x * 2, y * 2, 90, 255], (y * w + x) * 4);
  return { width: w, height: h, data };
};
const at = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
const blank = (w: number, h: number): Pixels => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });

describe("drawing through a mesh", () => {
  const square = { rest: [0, 0, 40, 0, 40, 40, 0, 40], tris: [0, 1, 2, 0, 2, 3] };

  it("leaves the picture as it is when no vertex moved", () => {
    const img = picture(40, 40);
    const out = drawMesh(img, { ...square, pos: square.rest }, blank(40, 40));
    expect(Array.from(out.data)).toEqual(Array.from(img.data));
  });

  it("moves the picture with the mesh, and leaves what it left clear", () => {
    const img = picture(40, 40);
    const out = drawMesh(img, { ...square, pos: square.rest.map((v, i) => (i % 2 ? v : v + 10)) }, blank(40, 40));
    expect(at(out, 25, 7)).toEqual(at(img, 15, 7));
    expect(at(out, 4, 7)[3]).toBe(0);
  });

  it("draws each pixel of a see-through mesh once: no seams where triangles meet", () => {
    const img = picture(40, 40);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 128;
    const out = drawMesh(img, { ...square, pos: [3.3, 2.1, 37.2, 4.4, 35.9, 38.2, 1.7, 33.3] }, blank(40, 40));
    for (let y = 8; y < 30; y += 1) for (let x = 8; x < 30; x += 1) expect(at(out, x, y)[3]).toBe(128);
  });

  it("draws later triangles over earlier ones, and skips ones with nowhere to go", () => {
    const img = picture(40, 40);
    const twice = { rest: [...square.rest, ...square.rest], tris: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7] };
    const shifted = square.rest.map((v, i) => (i % 2 ? v : v + 10));
    const out = drawMesh(img, { ...twice, pos: [...square.rest, ...shifted] }, blank(40, 40));
    expect(at(out, 25, 7)).toEqual(at(img, 15, 7));
    expect(at(out, 4, 7)).toEqual(at(img, 4, 7));
    const lost = drawMesh(img, { ...square, pos: [NaN, 0, 40, 0, 40, 40, 0, 40] }, blank(40, 40));
    expect(lost.data.every((v) => v === 0)).toBe(true);
  });

  it("finds the triangle under a point, the topmost first", () => {
    expect(triangleAt(square.rest, square.tris, 30, 10)?.tri).toBe(0);
    expect(triangleAt(square.rest, square.tris, 10, 30)?.tri).toBe(1);
    expect(triangleAt(square.rest, square.tris, 50, 10)).toBeNull();
    const hit = triangleAt(square.rest, square.tris, 30, 10)!;
    expect(hit.b[0] + hit.b[1] + hit.b[2]).toBeCloseTo(1);
  });
});

describe("Puppet Warp's mesh", () => {
  const disc = picture(120, 90, (x, y) => (x - 60) ** 2 + (y - 45) ** 2 < 30 ** 2);

  it("covers everything drawn, and nothing far from it", () => {
    const mesh = buildPuppetMesh(disc, 24, 2)!;
    expect(mesh.rest.length / 2).toBeGreaterThan(40);
    const px = Array.from(mesh.rest, (v, i) => v * (i % 2 ? 90 : 120));
    for (let y = 0; y < 90; y += 3) {
      for (let x = 0; x < 120; x += 3) {
        const drawn = disc.data[(y * 120 + x) * 4 + 3] > 0;
        if (drawn) expect(triangleAt(px, mesh.tris, x + 0.5, y + 0.5), `${x},${y}`).not.toBeNull();
      }
    }
    expect(triangleAt(px, mesh.tris, 5, 5)).toBeNull();
    expect(triangleAt(px, mesh.tris, 115, 85)).toBeNull();
  });

  it("is finer with More Points, reaches further with Expansion, and is nothing for a blank layer", () => {
    const few = buildPuppetMesh(disc, 14, 2)!;
    const many = buildPuppetMesh(disc, 40, 2)!;
    expect(many.tris.length).toBeGreaterThan(few.tris.length * 3);
    const extent = (m: { rest: Float32Array }) => Math.max(...Array.from(m.rest).filter((_, i) => i % 2 === 0)) * 120;
    expect(extent(buildPuppetMesh(disc, 40, 20)!)).toBeGreaterThan(extent(many) + 10);
    expect(buildPuppetMesh(blank(40, 40), 24, 2)).toBeNull();
  });

  it("reaches past the edge of a picture that fills its layer", () => {
    const mesh = buildPuppetMesh(picture(80, 60), 24, 2)!;
    const xs = Array.from(mesh.rest).filter((_, i) => i % 2 === 0);
    const ys = Array.from(mesh.rest).filter((_, i) => i % 2 === 1);
    expect(Math.min(...xs)).toBeLessThan(0);
    expect(Math.max(...xs)).toBeGreaterThan(1);
    expect(Math.min(...ys)).toBeLessThan(0);
    expect(Math.max(...ys)).toBeGreaterThan(1);
  });
});

describe("Puppet Warp's solver", () => {
  const bar = picture(200, 40);
  const mesh = buildPuppetMesh(bar, 24, 2)!;
  const rest = Float64Array.from(mesh.rest, (v, i) => v * (i % 2 ? 40 : 200));
  const pin = (x: number, y: number, tx = x, ty = y, angle: number | null = null) => ({ ...meshPointAt(rest, mesh.tris, x, y)!, tx, ty, angle });
  const where = (solver: PuppetSolver, x: number, y: number) => meshPointPosition(solver.pos, meshPointAt(rest, mesh.tris, x, y)!);

  it("leaves the mesh alone with no pins, and with pins that haven't moved", () => {
    const solver = new PuppetSolver(rest, mesh.tris);
    solver.settle("normal");
    expect(Array.from(solver.pos)).toEqual(Array.from(rest));
    solver.setPins([pin(20, 20), pin(180, 20)]);
    solver.settle("normal");
    for (let i = 0; i < rest.length; i += 1) expect(solver.pos[i]).toBeCloseTo(rest[i], 2);
  });

  it("carries the whole piece along with a single pin", () => {
    const solver = new PuppetSolver(rest, mesh.tris);
    solver.setPins([pin(100, 20, 130, 50)]);
    solver.settle("rigid");
    for (let i = 0; i < rest.length; i += 2) {
      expect(solver.pos[i] - rest[i]).toBeCloseTo(30, 1);
      expect(solver.pos[i + 1] - rest[i + 1]).toBeCloseTo(30, 1);
    }
  });

  it("holds every pin where it is put, and bends the mesh between them without stretching it (Rigid)", () => {
    const solver = new PuppetSolver(rest, mesh.tris);
    // The left of the bar is held by two pins; its right end is swung down like an arm.
    solver.setPins([pin(20, 20), pin(60, 20), pin(180, 20, 150, 110)]);
    solver.settle("rigid");
    expect(where(solver, 20, 20).x).toBeCloseTo(20, 0);
    expect(where(solver, 60, 20).y).toBeCloseTo(20, 0);
    const hand = where(solver, 180, 20);
    expect(hand.x).toBeCloseTo(150, 0);
    expect(hand.y).toBeCloseTo(110, 0);
    // Triangles keep their size: the bar's area is what it was.
    const area = (p: ArrayLike<number>) => {
      let sum = 0;
      for (let t = 0; t < mesh.tris.length; t += 3) {
        const [a, b, c] = [mesh.tris[t], mesh.tris[t + 1], mesh.tris[t + 2]];
        sum += Math.abs((p[b * 2] - p[a * 2]) * (p[c * 2 + 1] - p[a * 2 + 1]) - (p[b * 2 + 1] - p[a * 2 + 1]) * (p[c * 2] - p[a * 2]));
      }
      return sum;
    };
    expect(area(solver.pos) / area(rest)).toBeGreaterThan(0.93);
    expect(area(solver.pos) / area(rest)).toBeLessThan(1.07);
    // The far end has turned with the swing.
    expect(solver.angleAt(meshPointAt(rest, mesh.tris, 170, 20)!)).toBeGreaterThan(0.5);
  });

  it("lets the mesh grow as pins pull apart in Distort, and not in Rigid", () => {
    const widthAt = (mode: "rigid" | "distort") => {
      const solver = new PuppetSolver(rest, mesh.tris);
      solver.setPins([pin(20, 20), pin(180, 20, 260, 20)]);
      solver.settle(mode);
      return where(solver, 100, 34).y - where(solver, 100, 6).y;
    };
    expect(widthAt("distort")).toBeGreaterThan(widthAt("rigid") * 1.2);
  });

  it("turns the mesh about a pin held at an angle", () => {
    const solver = new PuppetSolver(rest, mesh.tris);
    solver.setPins([pin(100, 20, 100, 20, Math.PI / 2)]);
    solver.settle("rigid");
    // A quarter turn clockwise on screen: what was to the right of the pin is now below it.
    const tip = where(solver, 160, 20);
    expect(tip.x).toBeCloseTo(100, 0);
    expect(tip.y).toBeCloseTo(80, 0);
    expect(solver.angleAt(meshPointAt(rest, mesh.tris, 140, 20)!)).toBeCloseTo(Math.PI / 2, 1);
  });

  it("moves only the piece a pin is on", () => {
    const two = picture(200, 40, (x) => x < 60 || x >= 140);
    const m = buildPuppetMesh(two, 30, 1)!;
    const r = Float64Array.from(m.rest, (v, i) => v * (i % 2 ? 40 : 200));
    const solver = new PuppetSolver(r, m.tris);
    solver.setPins([{ ...meshPointAt(r, m.tris, 30, 20)!, tx: 30, ty: 60, angle: null }]);
    solver.settle("normal");
    const far = meshPointAt(r, m.tris, 170, 20)!;
    expect(meshPointPosition(solver.pos, far).y).toBeCloseTo(20, 5);
    expect(meshPointPosition(solver.pos, meshPointAt(r, m.tris, 40, 20)!).y).toBeCloseTo(60, 0);
  });

  it("draws the part by the higher pin on top, and carries a warp over to a new mesh", () => {
    const pins = [
      { x: 20, y: 20, depth: 0 },
      { x: 180, y: 20, depth: 5 },
    ];
    const order = orderByDepth(rest, mesh.tris, pins);
    const midX = (t: number) => (rest[order[t * 3] * 2] + rest[order[t * 3 + 1] * 2] + rest[order[t * 3 + 2] * 2]) / 3;
    expect(midX(0)).toBeLessThan(60);
    expect(midX(order.length / 3 - 1)).toBeGreaterThan(140);
    expect(orderByDepth(rest, mesh.tris, pins.map((p) => ({ ...p, depth: 1 })))).toBe(mesh.tris);

    const solver = new PuppetSolver(rest, mesh.tris);
    solver.setPins([pin(20, 20), pin(60, 20), pin(180, 20, 150, 110)]);
    solver.settle("rigid");
    const finer = buildPuppetMesh(bar, 40, 2)!;
    const fineRest = Float64Array.from(finer.rest, (v, i) => v * (i % 2 ? 40 : 200));
    const carried = transferWarp({ rest, pos: solver.pos, tris: mesh.tris }, fineRest);
    const hand = meshPointPosition(carried, meshPointAt(fineRest, finer.tris, 180, 20)!);
    expect(hand.x).toBeCloseTo(150, 0);
    expect(hand.y).toBeCloseTo(110, 0);
  });
});

describe("Puppet Warp, the filter", () => {
  const img = picture(100, 60);
  const warped = (): PuppetWarpSettings => {
    const mesh = buildPuppetMesh(img, 24, 2)!;
    const pos = Float32Array.from(mesh.rest, (v, i) => (i % 2 ? v : v + 0.2));
    return {
      ...defaultPuppetWarp(),
      pins: [{ id: "a", x: 0.5, y: 0.5, tx: 0.7, ty: 0.5, rotate: "auto", angle: 0, depth: 0 }],
      mesh: packPuppetMesh({ rest: mesh.rest, pos, tris: mesh.tris }),
    };
  };

  it("does nothing until a pin has moved", () => {
    expect(puppetWarp(img, defaultPuppetWarp())).toBe(img);
    const s = warped();
    const still = { ...s, pins: s.pins.map((p) => ({ ...p, tx: p.x })) };
    expect(puppetActive(still)).toBe(false);
    expect(applyFilter(img, still)).toBe(img);
    expect(puppetLabel(defaultPuppetWarp())).toBe("No pins");
    expect(puppetLabel(s)).toBe("1 pin · Normal");
  });

  it("draws the saved mesh at any resolution, and into the margin it is given", () => {
    const s = warped();
    const out = applyFilter(img, s);
    expect(at(out, 60, 30)).toEqual(at(img, 40, 30));
    expect(at(out, 10, 30)[3]).toBe(0);
    // Twice the size: the same warp, twice as far.
    const big = picture(200, 120);
    expect(at(applyFilter(big, s), 120, 60)).toEqual(at(big, 80, 60));
    // A fifth of the layer went past its right edge: that much room is asked for, and used.
    expect(puppetOutset(s).x).toBeGreaterThan(0.19);
    expect(filterReach(s, 1, 100, 60)).toBeGreaterThan(19);
    const padded = blank(140, 100);
    for (let y = 0; y < 60; y += 1) padded.data.set(img.data.subarray(y * 400, y * 400 + 400), ((y + 20) * 140 + 20) * 4);
    const wide = puppetWarp(padded, s, 20);
    expect(at(wide, 20 + 115, 20 + 30)).toEqual(at(img, 95, 30));
  });

  it("packs the mesh for saving, and refuses one that isn't whole", () => {
    const s = warped();
    const g = unpackPuppetMesh(s.mesh)!;
    expect(g.rest.length).toBe(s.mesh!.vertices * 2);
    expect(g.tris.length).toBe(s.mesh!.triangles * 3);
    const again = normalizePuppetWarp(JSON.parse(JSON.stringify(s)));
    expect(again).toEqual(s);
    const broken = normalizePuppetWarp({ ...JSON.parse(JSON.stringify(s)), mesh: { ...s.mesh, pos: "nonsense" } });
    expect(broken.mesh).toBeNull();
    expect(broken.pins[0].tx).toBe(broken.pins[0].x);
    expect(normalizePuppetWarp({ kind: "puppetWarp", mode: "wild", expansion: 5000, pins: "x" })).toEqual({ ...defaultPuppetWarp(), expansion: 100 });
  });
});

describe("Perspective Warp's planes", () => {
  const one = (): PerspectiveWarpSettings => addPlane(defaultPerspectiveWarp(), { x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 });
  const move = (s: PerspectiveWarpSettings, i: number, wx: number, wy: number): PerspectiveWarpSettings => ({ ...s, points: s.points.map((p, k) => (k === i ? { ...p, wx, wy } : p)) });

  it("changes nothing until a corner has moved", () => {
    const s = one();
    expect(perspectiveActive(s)).toBe(false);
    expect(perspectiveMap(s)(0.3, 0.9)).toEqual([0.3, 0.9]);
    expect(perspectiveLabel(defaultPerspectiveWarp())).toBe("No planes");
    expect(perspectiveLabel(s)).toBe("1 plane · not warped");
    const img = picture(40, 40);
    expect(perspectiveWarp(img, s)).toBe(img);
  });

  it("carries a plane's corners to where they were dragged, and keeps its lines straight", () => {
    const s = move(move(one(), 0, 0.3, 0.1), 2, 0.9, 0.7);
    const map = perspectiveMap(s);
    s.points.forEach((p) => {
      const [x, y] = map(p.x, p.y)!;
      expect(x).toBeCloseTo(p.wx, 6);
      expect(y).toBeCloseTo(p.wy, 6);
    });
    // Three points on a line of the plane are still on a line — also outside the plane, which follows it.
    for (const line of [
      [0.25, 0.3, 0.5, 0.5, 0.75, 0.7],
      [0.05, 0.1, 0.5, 0.4, 0.95, 0.7],
    ]) {
      const [a, b, c] = [map(line[0], line[1])!, map(line[2], line[3])!, map(line[4], line[5])!];
      expect((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).toBeCloseTo(0, 6);
    }
  });

  it("joins planes edge to edge, and never tears the picture along the join", () => {
    let s = addPlane(one(), { x: 0.82, y: 0.22 }, { x: 0.98, y: 0.78 });
    expect(findJoin(s, [1], 0.01)).toBeNull();
    const join = findJoin(s, [1], 0.05)!;
    expect(join).toEqual({ from: [7, 4], to: [2, 1] });
    s = joinPlanes(s, join)!;
    expect(s.points).toHaveLength(6);
    expect(s.quads).toEqual([
      [0, 1, 2, 3],
      [1, 4, 5, 2],
    ]);
    expect(joinedPlanes(s.quads, 0)).toEqual([0, 1]);
    // Fold the two faces like the corner of a building.
    s = move(move(move(s, 0, 0.25, 0.3), 3, 0.25, 0.7), 4, 0.95, 0.3);
    s = move(s, 5, 0.95, 0.66);
    expect(planesUsable(s, true)).toBe(true);
    const map = perspectiveMap(s);
    for (let v = 0.05; v < 1; v += 0.1) {
      const y = 0.2 + v * 0.6;
      const left = map(0.8 - 1e-7, y)!;
      const right = map(0.8 + 1e-7, y)!;
      expect(left[0]).toBeCloseTo(right[0], 4);
      expect(left[1]).toBeCloseTo(right[1], 4);
      // Past the planes' ends too.
      const above = [map(0.8 - 1e-7, 0.1)!, map(0.8 + 1e-7, 0.1)!];
      expect(above[0][0]).toBeCloseTo(above[1][0], 3);
      expect(above[0][1]).toBeCloseTo(above[1][1], 3);
    }
    // The shared edge itself ends where its corners were dragged.
    expect(map(0.8, 0.2)![0]).toBeCloseTo(0.8, 6);
    expect(removePlane(s, 0).points).toHaveLength(4);
    expect(removePlane(s, 0).quads).toEqual([[0, 2, 3, 1]]);
  });

  it("stands near-upright edges upright and lays near-level edges level", () => {
    // A face leaning back: its top is narrower than its bottom.
    const s = move(move(one(), 0, 0.3, 0.22), 1, 0.7, 0.18);
    const upright = straighten(s, "v")!;
    expect(upright[0].wx).toBeCloseTo(upright[3].wx);
    expect(upright[1].wx).toBeCloseTo(upright[2].wx);
    expect(upright[0].wy).toBeCloseTo(0.22);
    const level = straighten(s, "h")!;
    expect(level[0].wy).toBeCloseTo(level[1].wy);
    expect(level[0].wx).toBeCloseTo(0.3);
    const both = straighten(s, "both")!;
    expect(both[0].wx).toBeCloseTo(both[3].wx);
    expect(both[0].wy).toBeCloseTo(both[1].wy);
  });

  it("keeps a straightened edge straight as its corners are dragged", () => {
    const s = { ...one(), locks: [{ a: 0, b: 3, axis: "v" as const }] };
    const dragged = applyLocks(move(s, 0, 0.35, 0.25).points, s.locks, 0);
    expect(dragged[3].wx).toBeCloseTo(0.35);
    expect(dragged[3].wy).toBeCloseTo(0.8);
    expect(dragged[0].wy).toBeCloseTo(0.25);
  });

  it("draws the warp, and asks for room where it pushes the picture past its edge", () => {
    const img = picture(80, 80);
    // The whole plane a quarter of the layer to the right.
    const base = one();
    const s = { ...base, points: base.points.map((p) => ({ ...p, wx: p.x + 0.25 })) };
    const out = applyFilter(img, s);
    expect(at(out, 50, 30)).toEqual(at(img, 30, 30));
    expect(at(out, 5, 30)[3]).toBe(0);
    expect(perspectiveOutset(s).x).toBeCloseTo(0.25, 5);
    expect(filterReach(s, 1, 80, 80)).toBeCloseTo(20, 3);
    expect(filterReach(base, 1, 80, 80)).toBe(0);
  });

  it("drops planes it can't carry when loading, and keeps the rest", () => {
    const good = move(one(), 0, 0.3, 0.1);
    expect(normalizePerspectiveWarp(JSON.parse(JSON.stringify(good)))).toEqual(good);
    const folded = move(one(), 0, 0.9, 0.9);
    expect(normalizePerspectiveWarp(JSON.parse(JSON.stringify(folded))).quads).toEqual([]);
    expect(normalizePerspectiveWarp({ kind: "perspectiveWarp", points: "x", quads: [[0, 1, 2, 9]], locks: [{ a: 0, b: 1 }] })).toEqual(defaultPerspectiveWarp());
  });
});
