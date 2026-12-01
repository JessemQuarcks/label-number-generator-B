import { afterEach, describe, expect, it, vi } from "vitest";
import type { VanishingPointSettings, VpBrushOp, VpChildPlane, VpFloatOp, VpPasteOp, VpQuad, VpRootPlane, VpStampOp } from "../../types";
import type { Pixels } from "./noise";
import { defaultVanishingPoint, editsOnPlane, planeDescendants, planeRoot, removePlane, vanishingPointActive, vanishingPointLabel } from "./vanishingPoint";
import type { Pt } from "./vpGeometry";
import { buildScene, edgeMidpoints, edgeTaken, hitPlane, imageToSurface, measureOf, moveCorner, movePlane, planeCorners3, rectOnImage, stretchEdge, surfaceScale, surfaceToImage, tearOff } from "./vpGeometry";
import { applyVpOp, opBounds, placementCorners, prepareVanishingPoint, registerVpImage, vanishingPoint, vpImagePixels, vpTarget } from "./vanishingPointRender";
import { normalizeVanishingPoint } from "../vanishingPointStorage";

const W = 400;
const H = 300;

/** Project a point in space with a lens of focal length f centred on the picture. */
const cam = (f: number) => (p: [number, number, number]): Pt => [W / 2 + (f * p[0]) / p[2], H / 2 + (f * p[1]) / p[2]];

const quadOf = (pts: Pt[]): VpQuad => pts.map((p) => ({ x: p[0] / W, y: p[1] / H })) as VpQuad;

/** A box in space, seen corner-on: its front face and its right face, which stands at right angles to it. */
const box = (f = 500) => {
  const c = Math.cos(0.6);
  const s = Math.sin(0.6);
  // The front face's axes: x swings away to the left, y is tipped a little.
  const X: [number, number, number] = [c, 0, -s];
  const Y: [number, number, number] = [0.1 * s, Math.sqrt(1 - 0.01), 0.1 * c];
  const ny = Math.hypot(...Y);
  const Yn: [number, number, number] = [Y[0] / ny, Y[1] / ny, Y[2] / ny];
  // Gram-Schmidt so the face is a true rectangle.
  const d = X[0] * Yn[0] + X[1] * Yn[1] + X[2] * Yn[2];
  const Y2: [number, number, number] = [Yn[0] - d * X[0], Yn[1] - d * X[1], Yn[2] - d * X[2]];
  const l = Math.hypot(...Y2);
  const Yu: [number, number, number] = [Y2[0] / l, Y2[1] / l, Y2[2] / l];
  const N: [number, number, number] = [X[1] * Yu[2] - X[2] * Yu[1], X[2] * Yu[0] - X[0] * Yu[2], X[0] * Yu[1] - X[1] * Yu[0]];
  const O: [number, number, number] = [-60, -70, 700];
  const at = (x: number, y: number, n = 0): [number, number, number] => [O[0] + X[0] * x + Yu[0] * y + N[0] * n, O[1] + X[1] * x + Yu[1] * y + N[1] * n, O[2] + X[2] * x + Yu[2] * y + N[2] * n];
  const p = cam(f);
  const sign = N[2] > 0 ? 1 : -1;
  return {
    front: [p(at(0, 0)), p(at(160, 0)), p(at(160, 120)), p(at(0, 120))] as Pt[],
    // The right face: hinged on the front's right edge, going away from the camera.
    right: [p(at(160, 0)), p(at(160, 0, sign * 100)), p(at(160, 120, sign * 100)), p(at(160, 120))] as Pt[],
  };
};

const settings = (patch: Partial<VanishingPointSettings> = {}): VanishingPointSettings => ({ ...defaultVanishingPoint(), refWidth: W, refHeight: H, ...patch });

/** A flat plane facing the camera: the surface is the picture itself, moved. */
const flatPlane = (id = "p", x0 = 50, y0 = 50, x1 = 350, y1 = 250): VpRootPlane => ({ id, quad: quadOf([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) });

const image = (fill: (x: number, y: number) => [number, number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) data.set(fill(x, y), (y * W + x) * 4);
  return { width: W, height: H, data };
};
const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

const stroke = { id: "s", group: "p", diameter: 20, hardness: 100, opacity: 100, heal: "off" as const };

describe("Vanishing Point: the planes", () => {
  it("finds the lens and the true proportions of a rectangle from its four corners", () => {
    for (const f of [350, 500, 900]) {
      const scene = buildScene([{ id: "p", quad: quadOf(box(f).front) }], W, H);
      const p = scene.byId.get("p")!;
      expect(p.status).toBe("ok");
      expect(p.focal).toBeCloseTo(f, -1);
      // 160 × 120 in space.
      expect((p.rect[2] - p.rect[0]) / (p.rect[3] - p.rect[1])).toBeCloseTo(160 / 120, 2);
    }
  });

  it("maps its surface onto the picture and back", () => {
    const b = box();
    const scene = buildScene([{ id: "p", quad: quadOf(b.front) }], W, H);
    const p = scene.byId.get("p")!;
    p.quad.forEach((c, i) => {
      expect(c[0]).toBeCloseTo(b.front[i][0], 4);
      expect(c[1]).toBeCloseTo(b.front[i][1], 4);
    });
    const mid = surfaceToImage(scene, "p", p.rect[2] / 2, p.rect[3] / 2)!;
    const hit = hitPlane(scene, mid[0], mid[1])!;
    expect(hit.plane.id).toBe("p");
    expect(hit.x).toBeCloseTo(p.rect[2] / 2, 4);
    expect(hit.y).toBeCloseTo(p.rect[3] / 2, 4);
    expect(hitPlane(scene, 2, 2)).toBeNull();
    // Off the plane, a point still lands on its surface, carried on past the edge.
    expect(imageToSurface(scene, "p", b.front[0][0] - 5, b.front[0][1])![0]).toBeLessThan(0);
    // Nearer the camera, a surface pixel covers more of the picture.
    expect(surfaceScale(p, p.rect[2], 10)).toBeGreaterThan(surfaceScale(p, 0, 10));
  });

  it("tears a plane off at right angles that lands where the box's side really is", () => {
    const b = box();
    const root: VpRootPlane = { id: "p", quad: quadOf(b.front) };
    const base = buildScene([root], W, H).byId.get("p")!;
    // The side is 100 deep where the front is 160 wide.
    const length = (100 / 160) * (base.rect[2] - base.rect[0]);
    const torn = tearOff(settings({ planes: [root] }), "p", 1, "side", length)!;
    const scene = buildScene(torn.settings.planes, W, H);
    const side = scene.byId.get("side")!;
    expect(side.status).toBe("ok");
    expect(side.group).toBe("p");
    side.quad.forEach((c, i) => {
      expect(c[0]).toBeCloseTo(b.right[i][0], 0);
      expect(c[1]).toBeCloseTo(b.right[i][1], 0);
    });
    // One surface for both: the side carries on from the front's right edge.
    expect(side.rect[0]).toBeCloseTo(base.rect[2], 6);
    expect(side.rect[1]).toBe(base.rect[1]);
    // At 180° it lies flat, carrying straight on.
    const flat = buildScene([root, { ...(torn.settings.planes[1] as VpChildPlane), angle: 180 }], W, H).byId.get("side")!;
    const on = surfaceToImage(buildScene([{ ...root, extent: [0, 0, base.rect[2] + length, base.rect[3]] }], W, H), "p", base.rect[2] + length, 0)!;
    expect(flat.quad[1][0]).toBeCloseTo(on[0], 3);
    expect(flat.quad[1][1]).toBeCloseTo(on[1], 3);
  });

  it("allows one plane to an edge, and none off the hinge", () => {
    const root = flatPlane();
    const a = tearOff(settings({ planes: [root] }), "p", 1, "a")!;
    expect(tearOff(a.settings, "p", 1, "b")).toBeNull();
    expect(edgeTaken(a.settings.planes, "a", 3)).toBe(true);
    expect(edgeTaken(a.settings.planes, "a", 1)).toBe(false);
    const b = tearOff(a.settings, "a", 1, "b")!;
    expect(planeRoot(b.settings.planes, "b")).toBe("p");
    expect(planeDescendants(b.settings.planes, "p")).toEqual(["a", "b"]);
    expect(buildScene(b.settings.planes, W, H).groups.get("p")).toHaveLength(3);
  });

  it("marks planes that can't be", () => {
    // Crossed over.
    expect(buildScene([{ id: "x", quad: quadOf([[50, 50], [300, 200], [300, 50], [50, 200]]) }], W, H).byId.get("x")!.status).toBe("invalid");
    // A shape no rectangle seen through a lens makes: usable, but flagged.
    expect(buildScene([{ id: "y", quad: quadOf([[100, 60], [300, 100], [260, 240], [60, 130]]) }], W, H).byId.get("y")!.status).toBe("approx");
    expect(buildScene([flatPlane()], W, H).byId.get("p")!.status).toBe("ok");
    // A child whose parent is gone is left out.
    expect(buildScene([{ id: "c", parent: "nobody", edge: 1, angle: 90, length: 10 }], W, H).planes).toHaveLength(0);
  });

  it("stretches an edge along the plane without changing its perspective", () => {
    const b = box();
    const s = settings({ planes: [{ id: "p", quad: quadOf(b.front) }] });
    const scene = buildScene(s.planes, W, H);
    const p = scene.byId.get("p")!;
    // The right edge's handle sits in the middle of that edge.
    const mid = edgeMidpoints(p)[1];
    expect(mid[0]).toBeCloseTo((p.quad[1][0] + p.quad[2][0]) / 2, 6);
    const far = surfaceToImage(buildScene([{ id: "p", quad: quadOf(b.front), extent: [0, 0, p.rect[2] * 1.5, p.rect[3]] }], W, H), "p", p.rect[2] * 1.5, p.rect[3] / 2)!;
    const next = stretchEdge(s, scene, "p", 1, far);
    const after = buildScene(next.planes, W, H).byId.get("p")!;
    expect(after.rect[2]).toBeCloseTo(p.rect[2] * 1.5, 3);
    expect(after.focal).toBe(p.focal);
    // The left corners haven't moved.
    expect(after.quad[0][0]).toBeCloseTo(p.quad[0][0], 6);
    expect(after.quad[3][1]).toBeCloseTo(p.quad[3][1], 6);
  });

  it("keeps edits where they were on the plane when a corner is dragged", () => {
    const op: VpBrushOp = { ...stroke, type: "brush", color: "#ff0000", points: [150, 100, 150, 100] };
    const s = settings({ planes: [flatPlane()], ops: [op], measures: [{ id: "m", group: "p", a: [0, 0], b: [300, 200] }] });
    const scene = buildScene(s.planes, W, H);
    const next = moveCorner(s, scene, "p", 2, [330, 260]);
    const after = buildScene(next.planes, W, H).byId.get("p")!;
    const o = next.ops[0] as VpBrushOp;
    // Half-way across, half-way down — as before.
    expect(o.points[0] / after.rect[2]).toBeCloseTo(0.5, 6);
    expect(o.points[1] / after.rect[3]).toBeCloseTo(0.5, 6);
    expect(next.measures[0].b[0]).toBeCloseTo(after.rect[2], 6);
    expect(after.quad[2][0]).toBeCloseTo(330, 4);
    // Dragging the whole plane takes its edits along the same way.
    const slid = movePlane(s, scene, "p", 20, -10);
    const there = buildScene(slid.planes, W, H).byId.get("p")!;
    expect(there.quad[0][0]).toBeCloseTo(70, 4);
    expect(there.quad[0][1]).toBeCloseTo(40, 4);
    expect((slid.ops[0] as VpBrushOp).points[0] / there.rect[2]).toBeCloseTo(0.5, 6);
  });

  it("draws a surface rectangle on the picture, a piece for each plane it crosses", () => {
    const a = tearOff(settings({ planes: [flatPlane()] }), "p", 1, "a", 80)!;
    const scene = buildScene(a.settings.planes, W, H);
    expect(rectOnImage(scene, "p", [250, 20, 340, 60])).toHaveLength(2);
    expect(rectOnImage(scene, "p", [20, 20, 100, 60])).toHaveLength(1);
    expect(rectOnImage(scene, "", [1, 2, 3, 4])).toEqual([[[1, 2], [3, 2], [3, 4], [1, 4]]]);
  });

  it("knows where its planes are in space: a box's side is at right angles to its front", () => {
    const b = box();
    const root: VpRootPlane = { id: "p", quad: quadOf(b.front) };
    const torn = tearOff(settings({ planes: [root] }), "p", 1, "side", 50)!;
    const scene = buildScene(torn.settings.planes, W, H);
    const f = planeCorners3(scene.byId.get("p")!);
    const sd = planeCorners3(scene.byId.get("side")!);
    const v = (a: number[], c: number[]) => [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const dot = (a: number[], c: number[]) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    // The front's top edge against the side's top edge.
    expect(dot(v(f[0], f[1]), v(sd[0], sd[1]))).toBeCloseTo(0, 3);
    // They share the hinge.
    expect(sd[0][0]).toBeCloseTo(f[1][0], 6);
    expect(sd[3][2]).toBeCloseTo(f[2][2], 6);
  });

  it("measures on the surface", () => {
    const m = measureOf({ a: [0, 0], b: [30, -40] }, 2);
    expect(m.length).toBeCloseTo(100, 6);
    expect(m.angle).toBeCloseTo(53.13, 1);
  });
});

describe("Vanishing Point: the edits", () => {
  const stripes = () => image((x) => (x < 200 ? [200, 30, 30, 255] : [30, 30, 200, 255]));

  it("does nothing until something is done", () => {
    const img = stripes();
    expect(vanishingPoint(img, settings({ planes: [flatPlane()] }))).toBe(img);
    expect(vanishingPointActive(settings({ planes: [flatPlane()] }))).toBe(false);
    expect(vanishingPointLabel(defaultVanishingPoint())).toBe("No planes");
  });

  it("paints with the Brush, on its plane only", () => {
    // The plane starts at (50, 50): surface (100, 100) is the picture's (150, 150).
    const op: VpBrushOp = { ...stroke, type: "brush", color: "#00ff00", points: [100, 100, 140, 100] };
    const s = settings({ planes: [flatPlane()], ops: [op] });
    const img = stripes();
    const out = vanishingPoint(img, s);
    expect(px(out, 150, 150)).toEqual([0, 255, 0, 255]);
    expect(px(out, 190, 150)).toEqual([0, 255, 0, 255]);
    expect(px(out, 150, 165)).toEqual([200, 30, 30, 255]);
    expect(px(img, 150, 150)).toEqual([200, 30, 30, 255]);
    expect(vanishingPointLabel(s)).toBe("1 plane · 1 brush stroke");
    // A stroke that runs off the plane stops at its edge.
    const off = vanishingPoint(stripes(), settings({ planes: [flatPlane()], ops: [{ ...op, points: [-20, 100, 20, 100] }] }));
    expect(px(off, 60, 150)).toEqual([0, 255, 0, 255]);
    expect(px(off, 44, 150)).toEqual([200, 30, 30, 255]);
  });

  it("softens with Hardness and thins with Opacity", () => {
    const op: VpBrushOp = { ...stroke, type: "brush", color: "#ffffff", points: [100, 100], diameter: 40, hardness: 0 };
    const soft = vanishingPoint(image(() => [0, 0, 0, 255]), settings({ planes: [flatPlane()], ops: [op] }));
    expect(px(soft, 150, 150)[0]).toBeGreaterThan(250);
    const mid = px(soft, 160, 150)[0];
    expect(mid).toBeGreaterThan(60);
    expect(mid).toBeLessThan(200);
    const thin = vanishingPoint(image(() => [0, 0, 0, 255]), settings({ planes: [flatPlane()], ops: [{ ...op, hardness: 100, opacity: 50 }] }));
    expect(px(thin, 150, 150)[0]).toBeGreaterThan(120);
    expect(px(thin, 150, 150)[0]).toBeLessThan(135);
  });

  it("clones with the Stamp from where it was told to", () => {
    // Paint at surface x 100…140 (red side) with what lies 150 to the right (blue side).
    const op: VpStampOp = { ...stroke, type: "stamp", srcGroup: "p", offset: [150, 0], points: [100, 100, 140, 100] };
    const out = vanishingPoint(stripes(), settings({ planes: [flatPlane()], ops: [op] }));
    expect(px(out, 150, 150)).toEqual([30, 30, 200, 255]);
    expect(px(out, 150, 170)).toEqual([200, 30, 30, 255]);
    // Where the source runs off the plane there is nothing to clone.
    const none = vanishingPoint(stripes(), settings({ planes: [flatPlane()], ops: [{ ...op, offset: [900, 0] }] }));
    expect(px(none, 150, 150)).toEqual([200, 30, 30, 255]);
  });

  it("clones in perspective: a stroke narrows as its plane recedes", () => {
    const b = box();
    const scene = buildScene([{ id: "p", quad: quadOf(b.front) }], W, H);
    const p = scene.byId.get("p")!;
    const y = p.rect[3] / 2;
    const near: VpBrushOp = { ...stroke, type: "brush", color: "#00ff00", diameter: 24, points: [p.rect[2] * 0.9, y] };
    const far: VpBrushOp = { ...near, id: "t", points: [p.rect[2] * 0.1, y] };
    const out = vanishingPoint(image(() => [0, 0, 0, 255]), settings({ planes: [{ id: "p", quad: quadOf(b.front) }], ops: [near, far] }));
    const count = (cx: number) => {
      let n = 0;
      for (let yy = 0; yy < H; yy += 1) for (let xx = Math.max(0, cx - 40); xx < Math.min(W, cx + 40); xx += 1) if (out.data[(yy * W + xx) * 4 + 1] > 128) n += 1;
      return n;
    };
    const nearAt = surfaceToImage(scene, "p", p.rect[2] * 0.9, y)!;
    const farAt = surfaceToImage(scene, "p", p.rect[2] * 0.1, y)!;
    // The box's right side is nearer the camera.
    expect(count(Math.round(nearAt[0]))).toBeGreaterThan(count(Math.round(farAt[0])) * 1.15);
    expect(count(Math.round(farAt[0]))).toBeGreaterThan(50);
  });

  it("carries a stroke around a corner onto the plane torn off", () => {
    const torn = tearOff(settings({ planes: [flatPlane("p", 50, 50, 250, 250)] }), "p", 1, "side", 150)!;
    const scene = buildScene(torn.settings.planes, W, H);
    const side = scene.byId.get("side")!;
    expect(side.status).toBe("ok");
    // From the middle of the front to the middle of the side, straight across the surface.
    const op: VpBrushOp = { ...stroke, type: "brush", color: "#00ff00", diameter: 16, points: [100, 100, 275, 100] };
    const out = vanishingPoint(image(() => [0, 0, 0, 255]), { ...torn.settings, ops: [op] });
    const onSide = surfaceToImage(scene, "p", 270, 100)!;
    expect(px(out, 150, 150)).toEqual([0, 255, 0, 255]);
    expect(px(out, Math.round(onSide[0]), Math.round(onSide[1]))[1]).toBeGreaterThan(200);
  });

  it("copies a marquee somewhere else, scaled, turned and mirrored", () => {
    const img = image((x, y) => (x >= 60 && x < 100 && y >= 60 && y < 80 ? (x < 80 ? [255, 0, 0, 255] : [0, 0, 255, 255]) : [0, 0, 0, 255]));
    // The 40 × 20 patch at surface (10, 10), copied to be centred at surface (150, 100).
    const op: VpFloatOp = { id: "f", type: "float", group: "p", srcGroup: "p", srcRect: [10, 10, 50, 30], center: [150, 100], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 0, opacity: 100, heal: "off" };
    const s = settings({ planes: [flatPlane()] });
    const plain = vanishingPoint(img, { ...s, ops: [op] });
    expect(px(plain, 190, 150)).toEqual([255, 0, 0, 255]);
    expect(px(plain, 210, 150)).toEqual([0, 0, 255, 255]);
    expect(px(plain, 225, 150)).toEqual([0, 0, 0, 255]);
    // The original stays where it was.
    expect(px(plain, 70, 70)).toEqual([255, 0, 0, 255]);
    const flipped = vanishingPoint(img, { ...s, ops: [{ ...op, flip: true }] });
    expect(px(flipped, 190, 150)).toEqual([0, 0, 255, 255]);
    const big = vanishingPoint(img, { ...s, ops: [{ ...op, scaleX: 2, scaleY: 2 }] });
    expect(px(big, 165, 150)).toEqual([255, 0, 0, 255]);
    expect(px(big, 200, 165)[0] + px(big, 200, 165)[2]).toBeGreaterThan(200);
    const turned = vanishingPoint(img, { ...s, ops: [{ ...op, rotation: 90 }] });
    // A quarter turn clockwise: red, which was on the left, is now on top.
    expect(px(turned, 200, 138)).toEqual([255, 0, 0, 255]);
    expect(px(turned, 200, 162)).toEqual([0, 0, 255, 255]);
    expect(placementCorners({ ...op, rotation: 90 })[0][0]).toBeCloseTo(160, 6);
    expect(opBounds({ ...op, feather: 5 })).toEqual([125, 85, 175, 115]);
  });

  it("feathers a selection's edge", () => {
    const img = image((x) => (x < 200 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const op: VpFloatOp = { id: "f", type: "float", group: "p", srcGroup: "p", srcRect: [10, 10, 70, 70], center: [250, 100], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 12, opacity: 100, heal: "off" };
    const out = vanishingPoint(img, settings({ planes: [flatPlane()], ops: [op] }));
    expect(px(out, 300, 150)[0]).toBe(255);
    const edge = px(out, 270, 150)[0];
    expect(edge).toBeGreaterThan(40);
    expect(edge).toBeLessThan(215);
    expect(px(out, 255, 150)[0]).toBe(0);
  });

  it("heals: a clone takes on the light of where it lands", () => {
    // A texture — fine stripes — on a dark left half and a light right half.
    const img = image((x) => {
      const t = x % 4 < 2 ? 20 : -20;
      const base = x < 200 ? 80 : 180;
      return [base + t, base + t, base + t, 255];
    });
    const op: VpStampOp = { ...stroke, type: "stamp", srcGroup: "p", offset: [-180, 0], points: [240, 100, 260, 100], diameter: 30 };
    const s = settings({ planes: [flatPlane()] });
    const off = vanishingPoint(img, { ...s, ops: [op] });
    // Off: the dark texture, as it is.
    expect(px(off, 300, 150)[0]).toBeLessThan(110);
    for (const heal of ["on", "luminance"] as const) {
      const out = vanishingPoint(img, { ...s, ops: [{ ...op, heal }] });
      const a = px(out, 300, 150)[0];
      const b = px(out, 302, 150)[0];
      // The light of the right half…
      expect((a + b) / 2).toBeGreaterThan(165);
      expect((a + b) / 2).toBeLessThan(195);
      // …with the texture still there.
      expect(Math.abs(a - b)).toBeGreaterThan(30);
    }
  });

  it("lays a pasted picture on a plane, and flat before it is on one", () => {
    const pic: Pixels = { width: 2, height: 2, data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]) };
    registerVpImage("data:image/png;base64,TEST", pic);
    const op: VpPasteOp = { id: "pa", type: "paste", group: "", image: "i", width: 40, height: 40, center: [100, 100], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 0, opacity: 100, heal: "off" };
    const s = settings({ images: [{ id: "i", src: "data:image/png;base64,TEST", width: 2, height: 2 }] });
    const flat = vanishingPoint(image(() => [9, 9, 9, 255]), { ...s, ops: [op] });
    expect(px(flat, 85, 85)).toEqual([255, 0, 0, 255]);
    expect(px(flat, 115, 85)).toEqual([0, 255, 0, 255]);
    expect(px(flat, 115, 115)).toEqual([255, 255, 0, 255]);
    expect(px(flat, 125, 100)).toEqual([9, 9, 9, 255]);
    const onPlane = vanishingPoint(image(() => [9, 9, 9, 255]), { ...s, planes: [flatPlane()], ops: [{ ...op, group: "p" }] });
    expect(px(onPlane, 135, 135)).toEqual([255, 0, 0, 255]);
    // A picture that was never decoded is simply not drawn.
    const img = image(() => [9, 9, 9, 255]);
    const missing = vanishingPoint(img, { ...s, images: [{ id: "i", src: "data:image/png;base64,GONE", width: 2, height: 2 }], ops: [op] });
    expect(Array.from(missing.data)).toEqual(Array.from(img.data));
  });

  describe("decoding a pasted picture ahead of the replay", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("decodes it where the filters run, at the picture's own size", async () => {
      // A bitmap, as a browser's worker gives one: once closed it reports no size.
      const bitmap = { width: 3, height: 2, close() { this.width = 0; this.height = 0; } };
      const drawn: unknown[] = [];
      vi.stubGlobal("fetch", async () => ({ blob: async () => new Blob(["x"]) }));
      vi.stubGlobal("createImageBitmap", async () => bitmap);
      vi.stubGlobal(
        "OffscreenCanvas",
        class {
          constructor(public width: number, public height: number) {}
          getContext() {
            const { width, height } = this;
            return { drawImage: (b: unknown) => drawn.push(b), getImageData: () => ({ data: new Uint8ClampedArray(width * height * 4).fill(200) }) };
          }
        }
      );
      const src = "data:image/png;base64,DECODEME";
      const op: VpPasteOp = { id: "pa", type: "paste", group: "", image: "i", width: 40, height: 40, center: [100, 100], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 0, opacity: 100, heal: "off" };
      const s = settings({ images: [{ id: "i", src, width: 3, height: 2 }, { id: "unused", src: "data:image/png;base64,UNUSED", width: 1, height: 1 }], ops: [op] });
      await prepareVanishingPoint(s);
      const got = vpImagePixels(src)!;
      expect([got.width, got.height, got.data.length]).toEqual([3, 2, 24]);
      expect(drawn).toEqual([bitmap]);
      // A picture nothing pastes is not decoded.
      expect(vpImagePixels("data:image/png;base64,UNUSED")).toBeNull();
      // …and it draws — over the picture, which shows through as far as the pasted one is see-through
      // (this one is 200 of 255 opaque): never a hole.
      expect(px(vanishingPoint(image(() => [9, 9, 9, 255]), s), 100, 100)).toEqual([159, 159, 159, 255]);
    });

    it("leaves out a picture that can't be decoded, rather than failing the filter", async () => {
      vi.stubGlobal("fetch", async () => {
        throw new Error("no");
      });
      vi.stubGlobal("createImageBitmap", async () => ({ width: 1, height: 1 }));
      vi.stubGlobal("OffscreenCanvas", class {});
      const src = "data:image/png;base64,BROKEN";
      await expect(prepareVanishingPoint({ images: [{ id: "i", src, width: 1, height: 1 }], ops: [{ id: "pa", type: "paste", group: "", image: "i", width: 4, height: 4, center: [5, 5], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 0, opacity: 100, heal: "off" }] })).resolves.toBeUndefined();
      expect(vpImagePixels(src)).toBeNull();
    });
  });

  it("cloning a transparent patch leaves the picture as it is", () => {
    // Clear on the left, red on the right; clone the clear part over the red.
    const img = image((x) => (x < 200 ? [0, 0, 0, 0] : [200, 30, 30, 255]));
    const op: VpStampOp = { ...stroke, type: "stamp", srcGroup: "p", offset: [-150, 0], points: [200, 100, 240, 100] };
    const out = vanishingPoint(img, settings({ planes: [flatPlane()], ops: [op] }));
    expect(px(out, 270, 150)).toEqual([200, 30, 30, 255]);
    // …and the other way, the red goes onto the clear part.
    const back = vanishingPoint(img, settings({ planes: [flatPlane()], ops: [{ ...op, offset: [150, 0], points: [50, 100, 90, 100] }] }));
    expect(px(back, 120, 150)).toEqual([200, 30, 30, 255]);
  });

  it("keeps a stroke inside the marquee it was painted in", () => {
    const op: VpBrushOp = { ...stroke, type: "brush", color: "#00ff00", points: [100, 100, 140, 100], clip: [90, 90, 120, 110] };
    const out = vanishingPoint(stripes(), settings({ planes: [flatPlane()], ops: [op] }));
    expect(px(out, 160, 150)).toEqual([0, 255, 0, 255]);
    expect(px(out, 180, 150)).toEqual([200, 30, 30, 255]);
  });

  it("replays the same at any resolution, and on the layer rather than a margin around it", () => {
    const op: VpBrushOp = { ...stroke, type: "brush", color: "#00ff00", points: [100, 100, 140, 100] };
    const s = settings({ planes: [flatPlane()], ops: [op] });
    const small: Pixels = { width: 200, height: 150, data: new Uint8ClampedArray(200 * 150 * 4).fill(255) };
    const out = vanishingPoint(small, s, 0.5);
    expect(px(out, 75, 75)).toEqual([0, 255, 0, 255]);
    expect(px(out, 75, 84)).toEqual([255, 255, 255, 255]);
    const padded: Pixels = { width: 420, height: 320, data: new Uint8ClampedArray(420 * 320 * 4).fill(255) };
    const p = vanishingPoint(padded, s, 1, 10);
    expect(px(p, 160, 160)).toEqual([0, 255, 0, 255]);
    expect(px(p, 150, 172)).toEqual([255, 255, 255, 255]);
  });

  it("draws grids and measurements into the result when asked", () => {
    const base = settings({ planes: [flatPlane()], gridSize: 50, measures: [{ id: "m", group: "p", a: [20, 20], b: [220, 20] }] });
    const img = image(() => [0, 0, 0, 255]);
    expect(vanishingPoint(img, base)).toBe(img);
    const grids = vanishingPoint(img, { ...base, renderGrids: true });
    // A grid line every 50 on the surface: at the picture's x = 100; and the outline at 50.
    expect(px(grids, 100, 120)[2]).toBeGreaterThan(60);
    expect(px(grids, 50, 120)[2]).toBeGreaterThan(150);
    expect(px(grids, 125, 120)).toEqual([0, 0, 0, 255]);
    const measured = vanishingPoint(img, { ...base, renderMeasurements: true });
    expect(px(measured, 170, 70)[0]).toBeGreaterThan(200);
    expect(vanishingPointActive({ ...base, renderMeasurements: true })).toBe(true);
  });

  it("reports what an edit changed, for the workspace to redraw", () => {
    const img = stripes();
    const s = settings({ planes: [flatPlane()] });
    const t = vpTarget(img, s);
    const rect = applyVpOp(t, { ...stroke, type: "brush", color: "#00ff00", points: [100, 100] }, [])!;
    expect(rect[0]).toBeGreaterThanOrEqual(138);
    expect(rect[2]).toBeLessThanOrEqual(162);
    expect(applyVpOp(t, { ...stroke, group: "gone", type: "brush", color: "#00ff00", points: [100, 100] }, [])).toBeNull();
  });
});

describe("Vanishing Point: deleting planes, loading saved settings", () => {
  const full = (): VanishingPointSettings => {
    const torn = tearOff(settings({ planes: [flatPlane(), flatPlane("q", 10, 10, 40, 40)] }), "p", 1, "side", 60)!;
    return {
      ...torn.settings,
      ops: [
        { ...stroke, type: "brush", color: "#00ff00", points: [100, 100, 140, 100], clip: [0, 0, 200, 200] },
        { ...stroke, id: "s2", type: "stamp", group: "q", srcGroup: "p", offset: [5, -5], points: [3, 3] },
        { id: "f", type: "float", group: "p", srcGroup: "p", srcRect: [10, 10, 50, 30], center: [150, 100], scaleX: 2, scaleY: 0.5, rotation: 30, flip: true, flop: false, feather: 3, opacity: 80, heal: "luminance" },
        { id: "pa", type: "paste", group: "", image: "i", width: 40, height: 30, center: [100, 100], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: true, feather: 0, opacity: 100, heal: "on" },
      ],
      images: [{ id: "i", src: "data:image/png;base64,AAAA", width: 2, height: 2 }],
      measures: [{ id: "m", group: "p", a: [0, 0], b: [10, 10] }],
      gridSize: 32,
      measureScale: 2.5,
      renderGrids: true,
      renderMeasurements: true,
    };
  };

  it("keeps good settings as they are", () => {
    const s = full();
    expect(normalizeVanishingPoint(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(normalizeVanishingPoint(JSON.parse(JSON.stringify(defaultVanishingPoint())))).toEqual(defaultVanishingPoint());
  });

  it("drops what it can't replay and clamps the rest", () => {
    const s = normalizeVanishingPoint({
      refWidth: -5,
      planes: [
        { id: "p", quad: [{ x: 0, y: 0 }, { x: 99, y: 0 }, { x: 1, y: "z" }, { x: 0, y: 1 }], extent: [5, 5, 5, 9] },
        { id: "c", parent: "p", edge: 9, angle: 1000, length: -3 },
        { id: "d", parent: "p", edge: 1, angle: 90, length: 10 },
        { id: "orphan", parent: "nobody", edge: 1, angle: 90, length: 10 },
        { id: "loop", parent: "loop", edge: 1, angle: 90, length: 10 },
        { id: "junk" },
      ],
      ops: [
        { type: "brush", group: "p", points: [1, 2, 3], color: "red", diameter: -1, opacity: 500, heal: "maybe" },
        { type: "brush", group: "nobody", points: [1, 2] },
        { type: "stamp", group: "p", srcGroup: "nobody", points: [1, 2] },
        { type: "float", group: "p", srcGroup: "p", srcRect: [1, 1, 1, 1] },
        { type: "paste", group: "", image: "nope", width: 1, height: 1 },
        { type: "explode" },
      ],
      images: [{ id: "i", src: "javascript:alert(1)" }, { id: "j", src: "data:image/png;base64,AAAA" }],
      measures: [{ group: "nobody", a: [0, 0], b: [1, 1] }],
      gridSize: 0,
      renderGrids: "yes",
    });
    expect(s.refWidth).toBe(0);
    expect(s.planes.map((p) => p.id)).toEqual(["p", "c", "d"]);
    expect(s.planes[0]).toEqual({ id: "p", quad: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 1, y: 0.5 }, { x: 0, y: 1 }] });
    expect(s.planes[1]).toMatchObject({ edge: 3, angle: 359 });
    expect(s.planes[2]).toMatchObject({ edge: 1, length: 10 });
    expect(s.ops).toHaveLength(1);
    expect(s.ops[0]).toMatchObject({ type: "brush", points: [1, 2], color: "#000000", diameter: 0.01, opacity: 100, heal: "off" });
    // A picture nothing pastes isn't kept.
    expect(s.images).toEqual([]);
    expect(s.measures).toEqual([]);
    expect(s.gridSize).toBe(1);
    expect(s.renderGrids).toBe(false);
  });

  it("deleting a root plane takes the planes torn off it and the edits on its surface", () => {
    const s = full();
    expect(editsOnPlane(s, "p")).toBe(3);
    const noSide = removePlane(s, "side");
    expect(noSide.planes.map((p) => p.id)).toEqual(["p", "q"]);
    expect(noSide.ops).toHaveLength(4);
    const noP = removePlane(s, "p");
    expect(noP.planes.map((p) => p.id)).toEqual(["q"]);
    // The stamp on q copied from p: it goes too. The flat paste stays.
    expect(noP.ops.map((o) => o.type)).toEqual(["paste"]);
    expect(noP.measures).toEqual([]);
    expect(removePlane(s, "nobody")).toBe(s);
  });
});
