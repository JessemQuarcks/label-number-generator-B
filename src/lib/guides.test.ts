import { describe, expect, it } from "vitest";
import {
  applyLayout,
  DEFAULT_GUIDE_LAYOUT,
  DEFAULT_GUIDE_PREFS,
  guidesFromBox,
  layoutGuides,
  makeGuide,
  mergeGuides,
  normalizeGuidePrefs,
  normalizeGuides,
  rulerSteps,
  snapShift,
  snapValue,
  ticksBetween,
} from "./guides";
import type { GuideLayout } from "./guides";
import { normalizeDesign } from "./storage";

const positions = (layout: GuideLayout, w = 100, h = 50) => {
  const g = layoutGuides(layout, w, h);
  return {
    v: g.filter((x) => x.orientation === "vertical").map((x) => x.position),
    h: g.filter((x) => x.orientation === "horizontal").map((x) => x.position),
  };
};

describe("layoutGuides", () => {
  it("splits the label into even columns, edges included", () => {
    expect(positions(DEFAULT_GUIDE_LAYOUT)).toEqual({ v: [0, 50, 100], h: [] });
  });

  it("leaves gutters between columns and rows", () => {
    const layout: GuideLayout = {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: true, count: 2, size: 0, gutter: 10 },
      rows: { enabled: true, count: 2, size: 0, gutter: 2 },
    };
    expect(positions(layout)).toEqual({ v: [0, 45, 55, 100], h: [0, 24, 26, 50] });
  });

  it("frames columns inside the margins, and centres fixed-width ones", () => {
    const layout: GuideLayout = {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: true, count: 2, size: 20, gutter: 10 },
      margin: { enabled: true, top: 5, left: 5, bottom: 5, right: 5 },
      center: true,
    };
    // 90mm between the margins; 50mm of columns sit 20mm in from each margin.
    expect(positions(layout)).toEqual({ v: [5, 25, 45, 55, 75, 95], h: [5, 45] });
    expect(positions({ ...layout, center: false }).v).toEqual([5, 25, 35, 55, 95]);
  });

  it("margins alone make a safe-area frame", () => {
    const layout: GuideLayout = {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { ...DEFAULT_GUIDE_LAYOUT.columns, enabled: false },
      margin: { enabled: true, top: 3, left: 3, bottom: 3, right: 3 },
    };
    expect(positions(layout)).toEqual({ v: [3, 97], h: [3, 47] });
  });

  it("keeps or clears the guides already there", () => {
    const existing = [makeGuide("vertical", 12), makeGuide("vertical", 50)];
    expect(applyLayout(existing, DEFAULT_GUIDE_LAYOUT, 100, 50).map((g) => g.position)).toEqual([12, 50, 0, 100]);
    expect(
      applyLayout(existing, { ...DEFAULT_GUIDE_LAYOUT, clearExisting: true }, 100, 50).map((g) => g.position)
    ).toEqual([0, 50, 100]);
  });
});

describe("guides from a shape, merging and snapping", () => {
  it("puts six guides on a box's edges and centre lines, tagged with the layer", () => {
    const g = guidesFromBox({ x: 10, y: 20, width: 30, height: 10 }, "box");
    expect(g.map((x) => [x.orientation[0], x.position])).toEqual([
      ["v", 10],
      ["v", 25],
      ["v", 40],
      ["h", 20],
      ["h", 25],
      ["h", 30],
    ]);
    expect(g.every((x) => x.layerId === "box")).toBe(true);
  });

  it("never stacks two guides on one line", () => {
    const a = [makeGuide("vertical", 10)];
    expect(mergeGuides(a, [makeGuide("vertical", 10), makeGuide("horizontal", 10)])).toHaveLength(2);
  });

  it("snaps the nearest edge within tolerance, and nothing beyond it", () => {
    expect(snapShift([9, 14, 19], [20], 1.5)).toBe(1);
    expect(snapShift([9, 14, 19], [30], 1.5)).toBeNull();
    expect(snapValue(49.4, [0, 50], 1)).toBe(50);
    expect(snapValue(47, [0, 50], 1)).toBe(47);
  });
});

describe("rulers", () => {
  it("spaces numbered ticks at least ~50px apart at any zoom", () => {
    expect(rulerSteps(3.78)).toEqual({ major: 20, minor: 2 });
    expect(rulerSteps(37.8).major).toBe(2);
    expect(rulerSteps(0.378).major).toBe(200);
    for (const ppm of [0.2, 1, 3.78, 10, 60]) {
      const { major, minor } = rulerSteps(ppm);
      expect(major * ppm).toBeGreaterThanOrEqual(50);
      if (minor) expect(minor * ppm).toBeGreaterThanOrEqual(4);
    }
  });

  it("lists ticks across a span, negatives included", () => {
    expect(ticksBetween(-12, 25, 10)).toEqual([-10, 0, 10, 20]);
    expect(ticksBetween(5, 1, 10)).toEqual([]);
  });
});

describe("saving", () => {
  it("reads stored guides defensively", () => {
    expect(
      normalizeGuides([
        { id: "a", orientation: "horizontal", position: 12.3456 },
        { id: "b", orientation: "sideways", position: 4, color: "red", layerId: "x" },
        { id: "c", position: "nope" },
        null,
      ])
    ).toEqual([
      { id: "a", orientation: "horizontal", position: 12.346 },
      { id: "b", orientation: "vertical", position: 4, layerId: "x" },
    ]);
    expect(normalizeGuides("nope")).toEqual([]);
  });

  it("round-trips with a design, and stays out of designs without guides", () => {
    const design = {
      id: "d",
      name: "D",
      width: 50,
      height: 30,
      unit: "mm",
      background: "#fff",
      elements: [],
      guides: [{ id: "g", orientation: "vertical", position: 25, color: "#ff0000" }],
    };
    expect(normalizeDesign(design)?.guides).toEqual(design.guides);
    expect(normalizeDesign({ ...design, guides: [] })).not.toHaveProperty("guides");
  });

  it("falls back to default prefs for anything broken", () => {
    expect(normalizeGuidePrefs({ showRulers: true, color: "javascript:", style: "wavy" })).toEqual({
      ...DEFAULT_GUIDE_PREFS,
      showRulers: true,
    });
  });
});
