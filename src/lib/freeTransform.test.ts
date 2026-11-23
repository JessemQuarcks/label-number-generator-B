import { describe, expect, it } from "vitest";
import type { AdjustmentElement, LabelElement, ShapeElement } from "../types";
import type { TransformSession } from "./freeTransform";
import {
  beginTransform,
  distortFrame,
  flipSession,
  frameFromValues,
  isChanged,
  moveWarpPoint,
  perspectiveFrame,
  previewElements,
  resetSession,
  rotateSession,
  safeFrame,
  scaleFrame,
  setWarpStyle,
  skewFrame,
  transformPatches,
  transformValues,
} from "./freeTransform";
import { boxCorners, contentCorners, quadCenter } from "./transform";
import { createAdjustment } from "./adjustments";

const shape = (id: string, overrides: Partial<ShapeElement> = {}): ShapeElement => ({
  id,
  type: "shape",
  name: id,
  x: 10,
  y: 10,
  width: 40,
  height: 20,
  rotation: 0,
  visible: true,
  fill: "#000000",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  ...overrides,
});

const opts = { designId: "d", selectionKey: "k" };
const begin = (elements: LabelElement[], ids = elements.map((e) => e.id), mode?: TransformSession["mode"]) =>
  beginTransform(elements, ids, { ...opts, mode })!;
const apply = (s: TransformSession) => previewElements(s.originals, s);

describe("starting a transform", () => {
  it("frames one layer by its own box", () => {
    const el = shape("a", { rotation: 30 });
    const s = begin([el]);
    expect(s.start).toEqual(boxCorners(el));
    expect(isChanged(s)).toBe(false);
    expect(transformPatches(s).a.rotation).toBeCloseTo(30);
  });

  it("frames several layers by the box around them", () => {
    const s = begin([shape("a"), shape("b", { x: 60, y: 40, width: 10, height: 10 })]);
    expect(s.start[0]).toEqual({ x: 10, y: 10 });
    expect(s.start[2]).toEqual({ x: 70, y: 50 });
  });

  it("skips adjustment layers, which have no box of their own", () => {
    const adj = { ...shape("adj"), type: "adjustment", adjustment: createAdjustment("invert") } as AdjustmentElement;
    expect(beginTransform([adj], ["adj"], opts)).toBeNull();
  });

  it("cannot warp several layers at once", () => {
    const s = begin([shape("a"), shape("b")], undefined, "warp");
    expect(s.mode).toBe("free");
  });
});

describe("gestures", () => {
  it("scales from a side handle along the layer's own axis", () => {
    const s = begin([shape("a")]);
    const frame = scaleFrame(s.frame, 1, 0, { x: 10, y: 3 }, { keepAspect: false, fromCenter: false });
    const [el] = apply({ ...s, frame });
    expect(el.x).toBeCloseTo(10);
    expect(el.width).toBeCloseTo(50);
    expect(el.height).toBeCloseTo(20);
  });

  it("scales a rotated layer along its sides, not the screen axes", () => {
    const s = begin([shape("a", { rotation: 90 })]);
    // The layer's "east" side now faces down the screen.
    const frame = scaleFrame(s.frame, 1, 0, { x: 0, y: 10 }, { keepAspect: false, fromCenter: false });
    const [el] = apply({ ...s, frame });
    expect(el.width).toBeCloseTo(50);
    expect(el.height).toBeCloseTo(20);
    expect(el.rotation).toBeCloseTo(90);
  });

  it("keeps proportions from a corner, and scales about the centre with Alt", () => {
    const s = begin([shape("a")]);
    const frame = scaleFrame(s.frame, 1, 1, { x: 40, y: 0 }, { keepAspect: true, fromCenter: true });
    const [el] = apply({ ...s, frame });
    // Alt doubles the pull (both sides move); 40 mm wider each side → 3×.
    expect(el.width).toBeCloseTo(120);
    expect(el.height).toBeCloseTo(60);
    expect(quadCenter(boxCorners(el)).x).toBeCloseTo(30);
  });

  it("skews by sliding one side along itself", () => {
    const s = begin([shape("a")]);
    const frame = skewFrame(s.frame, 0, -1, { x: 8, y: 5 });
    const [el] = apply({ ...s, frame });
    expect(el.distort).toHaveLength(8);
    const c = contentCorners(el);
    expect(c[0].x).toBeCloseTo(18);
    expect(c[0].y).toBeCloseTo(10);
    expect(c[3].x).toBeCloseTo(10);
  });

  it("distorts one corner freely", () => {
    const s = begin([shape("a")]);
    const frame = distortFrame(s.frame, 1, 1, { x: 5, y: 7 });
    const c = contentCorners(apply({ ...s, frame })[0]);
    expect(c[2].x).toBeCloseTo(55);
    expect(c[2].y).toBeCloseTo(37);
    expect(c[1].x).toBeCloseTo(50);
  });

  it("puts a layer in perspective by moving a corner and its neighbour in mirror", () => {
    const s = begin([shape("a")]);
    const frame = perspectiveFrame(s.frame, 1, -1, { x: -6, y: 0 });
    const c = contentCorners(apply({ ...s, frame })[0]);
    expect(c[1].x).toBeCloseTo(44);
    expect(c[0].x).toBeCloseTo(16);
    expect(c[2].x).toBeCloseTo(50);
  });

  it("refuses a corner pulled across the frame", () => {
    const s = begin([shape("a")]);
    const folded = distortFrame(s.frame, 1, 1, { x: -60, y: -30 });
    expect(safeFrame(s.frame, folded)).toBe(s.frame);
  });
});

describe("commands", () => {
  it("rotates 90° about the centre", () => {
    const s = rotateSession(begin([shape("a")]), 90);
    const [el] = apply(s);
    expect(el.rotation).toBeCloseTo(90);
    expect(el.x).toBeCloseTo(10);
    expect(el.width).toBeCloseTo(40);
  });

  it("keeps rotation within what a saved design can hold", () => {
    let el: LabelElement = shape("a");
    for (let i = 0; i < 6; i += 1) el = apply(rotateSession(begin([el]), 90))[0];
    expect(Math.abs(el.rotation)).toBeLessThanOrEqual(360);
    expect(((el.rotation % 360) + 360) % 360).toBeCloseTo(180);
  });

  it("flips horizontally and vertically in place", () => {
    const h = apply(flipSession(begin([shape("a")]), "x"))[0];
    expect(h.flipX).toBe(true);
    expect(h.x).toBeCloseTo(10);
    expect(h.rotation).toBeCloseTo(0);
    const v = apply(flipSession(begin([shape("a")]), "y"))[0];
    expect(v.flipY).toBe(true);
    expect(v.flipX).toBeUndefined();
    expect(v.rotation).toBeCloseTo(0);
  });

  it("flips a group of layers across their shared centre", () => {
    const s = flipSession(begin([shape("a", { x: 0, width: 10 }), shape("b", { x: 90, width: 10 })]), "x");
    const [a, b] = apply(s);
    expect(a.x).toBeCloseTo(90);
    expect(b.x).toBeCloseTo(0);
    expect(a.flipX).toBe(true);
  });

  it("resets to where it started", () => {
    const s = resetSession(rotateSession(begin([shape("a")]), 45));
    expect(isChanged(s)).toBe(false);
  });

  it("warps with a preset or by dragging a point", () => {
    let s = setWarpStyle(begin([shape("a")], undefined, "warp"), "arch", 60);
    expect(s.warp?.style).toBe("arch");
    expect(isChanged(s)).toBe(true);
    expect(transformPatches(s).a.warp?.grid).toHaveLength(32);
    s = moveWarpPoint(s, 5, 0.4, 0.2);
    expect(s.warp?.style).toBe("custom");
    expect(s.warp?.grid[10]).toBeCloseTo(0.4);
  });
});

describe("numeric values", () => {
  it("reads 100% and 0° for an untouched frame", () => {
    const v = transformValues(begin([shape("a")]))!;
    expect(v.width).toBeCloseTo(100);
    expect(v.height).toBeCloseTo(100);
    expect(v.angle).toBeCloseTo(0);
    expect(v.skew).toBeCloseTo(0);
    expect(v.x).toBeCloseTo(30);
  });

  it("round-trips scale, rotation and skew, even on a rotated layer", () => {
    const s = begin([shape("a", { rotation: 25 })]);
    const want = { x: 40, y: 15, width: 150, height: 80, angle: 30, skew: 12 };
    const v = transformValues({ ...s, frame: frameFromValues(s, want) })!;
    for (const k of Object.keys(want) as (keyof typeof want)[]) expect(v[k]).toBeCloseTo(want[k], 6);
  });

  it("has no numbers for a distorted frame", () => {
    const s = begin([shape("a")]);
    expect(transformValues({ ...s, frame: distortFrame(s.frame, 1, 1, { x: 5, y: 7 }) })).toBeNull();
  });
});
