import { describe, expect, it } from "vitest";
import type { LabelElement, ShapeElement } from "../types";
import type { Pt, Quad } from "./transform";
import {
  apply,
  boxCorners,
  containsPoint,
  contentCorners,
  FLAT_GRID,
  fitElement,
  frameTransformCss,
  invert,
  isConvex,
  localToLabel,
  presetGrid,
  quadToQuad,
  warpPoint,
} from "./transform";
import { displacementMap } from "./warpRender";
import { layersAt } from "./hitTest";
import { normalizeDesign } from "./storage";
import { createBlankDesign } from "./defaults";
import { defaultWorkspace, normalizeWorkspace } from "./workspace";

const shape = (overrides: Partial<ShapeElement> = {}): ShapeElement => ({
  id: "s",
  type: "shape",
  name: "Box",
  x: 10,
  y: 20,
  width: 40,
  height: 20,
  rotation: 0,
  visible: true,
  fill: "#000000",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  ...overrides,
});

const close = (a: Pt, b: Pt, digits = 6) => {
  expect(a.x).toBeCloseTo(b.x, digits);
  expect(a.y).toBeCloseTo(b.y, digits);
};

describe("projective maps", () => {
  it("maps one quad's corners onto another's", () => {
    const from: Quad = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
      { x: 0, y: 5 },
    ];
    const to: Quad = [
      { x: 2, y: 1 },
      { x: 14, y: 3 },
      { x: 11, y: 9 },
      { x: 1, y: 7 },
    ];
    const m = quadToQuad(from, to)!;
    from.forEach((p, i) => close(apply(m, p), to[i]));
    const inv = invert(m)!;
    to.forEach((p, i) => close(apply(inv, p), from[i]));
  });

  it("tells convex quads from folded ones", () => {
    expect(isConvex([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }])).toBe(true);
    expect(isConvex([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }])).toBe(false);
  });
});

describe("layer geometry", () => {
  it("rotates about the box centre, as CSS does", () => {
    const el = shape({ rotation: 90 });
    const [tl] = boxCorners(el);
    // Centre (30, 30); the top-left corner (-20, -10) from it turns to (10, -20).
    close(tl, { x: 40, y: 10 });
  });

  it("mirrors the content but not the box when flipped", () => {
    const el = shape({ flipX: true });
    close(boxCorners(el)[0], { x: 10, y: 20 });
    // The content's top-left now sits at the box's top-right.
    close(contentCorners(el)[0], { x: 50, y: 20 });
    close(apply(localToLabel(el), { x: 0, y: 0 }), { x: 50, y: 20 });
  });

  it("puts a distorted box's corners where `distort` says", () => {
    const el = shape({ distort: [0.1, 0, 0.9, 0, 1, 1, 0, 1] });
    const c = boxCorners(el);
    close(c[0], { x: 14, y: 20 });
    close(c[1], { x: 46, y: 20 });
    close(c[2], { x: 50, y: 40 });
  });

  it("hit-tests the rotated shape, not the upright box", () => {
    const el = shape({ rotation: 90 });
    expect(containsPoint(el, { x: 30, y: 45 })).toBe(true); // inside only once rotated
    expect(containsPoint(el, { x: 12, y: 22 })).toBe(false); // inside only the upright box
  });
});

describe("fitting a transformed quad back onto a layer", () => {
  it.each([
    ["plain", {}],
    ["rotated", { rotation: 30 }],
    ["flipped", { flipX: true, rotation: -45 }],
    ["distorted", { distort: [0.1, 0, 0.9, 0.05, 1, 1, 0, 0.95], rotation: 10 }],
  ])("round-trips a %s layer", (_, overrides) => {
    const el = shape(overrides as Partial<ShapeElement>);
    const fitted = { ...el, ...fitElement(el, contentCorners(el)) } as LabelElement;
    contentCorners(fitted).forEach((p, i) => close(p, contentCorners(el)[i], 3));
    expect(!!fitted.flipX).toBe(!!el.flipX);
  });

  it("turns a mirrored result into a flip", () => {
    const el = shape();
    const c = contentCorners(el);
    const mirrored: Quad = [c[1], c[0], c[3], c[2]];
    const patch = fitElement(el, mirrored);
    expect(patch.flipX).toBe(true);
    expect(patch.rotation).toBe(0);
    expect(patch.distort).toBeUndefined();
    expect(patch.x).toBeCloseTo(10);
    expect(patch.width).toBeCloseTo(40);
  });

  it("keeps the layout width for a skew, so text keeps its line breaks", () => {
    const el = shape();
    const c = contentCorners(el);
    const skewed: Quad = [
      { x: c[0].x + 5, y: c[0].y },
      { x: c[1].x + 5, y: c[1].y },
      c[2],
      c[3],
    ];
    const patch = fitElement(el, skewed);
    expect(patch.width).toBeCloseTo(40);
    expect(patch.distort).toHaveLength(8);
    const fitted = { ...el, ...patch } as LabelElement;
    contentCorners(fitted).forEach((p, i) => close(p, skewed[i], 3));
  });
});

describe("frame CSS", () => {
  it("keeps plain rotations readable", () => {
    expect(frameTransformCss(shape({ rotation: -12 }), 1)).toEqual({
      transform: "rotate(-12deg)",
      transformOrigin: "center center",
    });
    expect(frameTransformCss(shape({ flipY: true }), 1).transform).toBe("scale(1, -1)");
    // Images flip the picture inside, never the frame.
    const image = { ...shape(), type: "image", src: "a.png", fit: "fill", flipX: true } as LabelElement;
    expect(frameTransformCss(image, 1).transform).toBeUndefined();
  });

  it("draws a distorted box with a matrix3d that lands on its corners", () => {
    const el = shape({ distort: [0.1, 0, 0.9, 0, 1, 1, 0, 1] });
    const k = 3;
    const css = frameTransformCss(el, k);
    expect(css.transformOrigin).toBe("0 0");
    const v = css.transform!.replace(/^matrix3d\(|\)$/g, "").split(",").map(Number);
    // Column-major 4×4; apply it to the top-right corner in px.
    const [x, y] = [el.width * k, 0];
    const w = v[3] * x + v[7] * y + v[15];
    expect((v[0] * x + v[4] * y + v[12]) / w).toBeCloseTo(0.9 * el.width * k);
    expect((v[1] * x + v[5] * y + v[13]) / w).toBeCloseTo(0);
  });
});

describe("warp", () => {
  it("leaves a flat grid untouched", () => {
    close(warpPoint(FLAT_GRID, 0.3, 0.7), { x: 0.3, y: 0.7 });
    expect(presetGrid("arch", 0)).toEqual(FLAT_GRID.map((v) => Math.round(v * 1e5) / 1e5));
  });

  it("passes a preset exactly through its sample points", () => {
    const grid = presetGrid("arch", 100);
    // Arch lifts the middle of the top edge by 0.35 of the height.
    close(warpPoint(grid, 0, 0), { x: 0, y: 0 }, 4);
    close(warpPoint(grid, 1 / 3, 0), { x: 1 / 3, y: -0.35 * (1 - (2 / 3 - 1) ** 2) }, 4);
  });

  it("builds a displacement map that pulls each pixel from its source", () => {
    const flat = displacementMap(FLAT_GRID, 40, 20);
    const mid = ((flat.height >> 1) * flat.width + (flat.width >> 1)) * 4;
    expect(flat.data[mid + 3]).toBe(255);
    expect(Math.abs(flat.data[mid] - 127.5)).toBeLessThan(2);

    const arched = displacementMap(presetGrid("arch", 100), 40, 20);
    // The arch rises above the box, so the map reaches above it too.
    expect(arched.region.y).toBeLessThan(-4);
    expect(arched.scale).toBeGreaterThan(4);
  });
});

describe("layers under a point", () => {
  it("lists visible layers topmost first and skips hidden ones", () => {
    const design = {
      ...createBlankDesign("Hits"),
      elements: [
        shape({ id: "a", name: "A", x: 0, y: 0, width: 50, height: 50 }),
        shape({ id: "b", name: "B", x: 10, y: 10, width: 20, height: 20 }),
        shape({ id: "c", name: "C", x: 10, y: 10, width: 20, height: 20, visible: false }),
      ],
    };
    expect(layersAt(design, { x: 15, y: 15 }).map((e) => e.id)).toEqual(["b", "a"]);
    expect(layersAt(design, { x: 45, y: 45 }).map((e) => e.id)).toEqual(["a"]);
  });
});

describe("saving transforms", () => {
  it("keeps flips, distortion and warp on any layer type", () => {
    const warp = { style: "arch" as const, bend: 40, grid: presetGrid("arch", 40) };
    const design = normalizeDesign({
      ...createBlankDesign("Saved"),
      elements: [shape({ flipX: true, distort: [0.1, 0, 0.9, 0, 1, 1, 0, 1], warp })],
    })!;
    const el = design.elements[0];
    expect(el.flipX).toBe(true);
    expect(el.distort).toEqual([0.1, 0, 0.9, 0, 1, 1, 0, 1]);
    expect(el.warp).toEqual(warp);
  });

  it("drops malformed or no-op transform fields", () => {
    const design = normalizeDesign({
      ...createBlankDesign("Junk"),
      elements: [
        { ...shape(), distort: [0, 0, 1, 0, 1, 1, 0, 1], warp: { style: "arch", bend: 1, grid: FLAT_GRID } },
        { ...shape({ id: "t" }), distort: [1, 2, "x"], warp: { grid: [Infinity] }, flipY: "yes" },
      ],
    })!;
    for (const el of design.elements) {
      expect(el.distort).toBeUndefined();
      expect(el.warp).toBeUndefined();
      expect(el.flipY).toBeUndefined();
    }
  });
});

describe("move tool preferences", () => {
  it("default to auto-select on, by layer, with transform controls shown", () => {
    expect(defaultWorkspace().moveTool).toEqual({ autoSelect: true, autoSelectTarget: "layer", showTransformControls: true });
  });

  it("read stored values and fall back on junk", () => {
    const ws = normalizeWorkspace({ moveTool: { autoSelect: false, autoSelectTarget: "nope", showTransformControls: false } });
    expect(ws.moveTool).toEqual({ autoSelect: false, autoSelectTarget: "layer", showTransformControls: false });
  });
});
