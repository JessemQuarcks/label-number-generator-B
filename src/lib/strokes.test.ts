import { describe, expect, it } from "vitest";
import type { StrokeStyle } from "../types";
import { defaultStyle, enabledStyles, layerStyleFilter, tidyStyle } from "./layerStyle";
import { canMoveStrokes, clickSelection, deleteStrokes, dropStrokes, duplicateStrokes, moveStrokes, patchStrokes } from "./strokes";
import { normalizeLayerStyle } from "./styleStorage";
import { deleteStrokePreset, loadStrokePresets, saveStrokePreset, STROKE_PRESETS_KEY } from "./styleDefaults";

/** Five strokes told apart by colour: a b c d e, top first. */
const COLORS = ["#aaaaaa", "#bbbbbb", "#cccccc", "#dddddd", "#eeeeee"];
const list = (): StrokeStyle[] => COLORS.map((color) => ({ ...defaultStyle("stroke"), color }));
const names = (strokes: StrokeStyle[]) => strokes.map((s) => "abcde"[COLORS.indexOf(s.color)]).join("");

describe("moving strokes", () => {
  it("brings a selection forward one step, closing up at the top", () => {
    const r = moveStrokes(list(), [1, 3], "forward");
    expect(names(r.strokes)).toBe("badce");
    expect(r.selected).toEqual([0, 2]);
    // Already at the top: that one stays, the other still moves.
    const again = moveStrokes(r.strokes, [0, 2], "forward");
    expect(names(again.strokes)).toBe("bdace");
    expect(again.selected).toEqual([0, 1]);
  });

  it("sends a selection backward one step", () => {
    const r = moveStrokes(list(), [0, 2], "backward");
    expect(names(r.strokes)).toBe("badce");
    expect(r.selected).toEqual([1, 3]);
  });

  it("gathers a selection at the front or back, keeping its order", () => {
    expect(names(moveStrokes(list(), [3, 1], "front").strokes)).toBe("bdace");
    const back = moveStrokes(list(), [0, 2], "back");
    expect(names(back.strokes)).toBe("bdeac");
    expect(back.selected).toEqual([3, 4]);
  });

  it("knows when a move would do nothing", () => {
    expect(canMoveStrokes(list(), [0, 1], "forward")).toBe(false);
    expect(canMoveStrokes(list(), [0, 1], "front")).toBe(false);
    expect(canMoveStrokes(list(), [0, 1], "backward")).toBe(true);
    expect(canMoveStrokes(list(), [4], "back")).toBe(false);
    expect(canMoveStrokes(list(), [], "back")).toBe(false);
  });

  it("drops dragged strokes before a target, together", () => {
    // Drag b and d to before e.
    const r = dropStrokes(list(), [1, 3], 4);
    expect(names(r.strokes)).toBe("acbde");
    expect(r.selected).toEqual([2, 3]);
    // …to the very top, and to the very bottom.
    expect(names(dropStrokes(list(), [2, 4], 0).strokes)).toBe("ceabd");
    expect(names(dropStrokes(list(), [0], 5).strokes)).toBe("bcdea");
    // Dropping onto itself changes nothing.
    expect(names(dropStrokes(list(), [2], 2).strokes)).toBe("abcde");
  });

  it("duplicates above each original and deletes the selection", () => {
    const d = duplicateStrokes(list(), [1, 3]);
    expect(names(d.strokes)).toBe("abbcdde");
    expect(d.selected).toEqual([1, 4]);
    expect(d.strokes[1]).not.toBe(d.strokes[2]);
    const del = deleteStrokes(list(), [1, 2]);
    expect(names(del.strokes)).toBe("ade");
    expect(del.selected).toEqual([1]);
    expect(deleteStrokes(list().slice(0, 1), [0])).toEqual({ strokes: [], selected: [] });
  });

  it("patches only the selected strokes, and only the changed field", () => {
    const strokes = list().map((s, i) => ({ ...s, size: i + 1 }));
    const out = patchStrokes(strokes, [0, 4], { opacity: 40 });
    expect(out.map((s) => s.opacity)).toEqual([40, 100, 100, 100, 40]);
    expect(out.map((s) => s.size)).toEqual([1, 2, 3, 4, 5]);
  });

  it("selects by click, Ctrl-click and Shift-click", () => {
    expect(clickSelection([0], 0, 3, { toggle: false, range: false })).toEqual({ selected: [3], anchor: 3 });
    expect(clickSelection([3], 3, 1, { toggle: true, range: false })).toEqual({ selected: [1, 3], anchor: 1 });
    expect(clickSelection([1, 3], 1, 3, { toggle: true, range: false }).selected).toEqual([1]);
    expect(clickSelection([1], 1, 4, { toggle: false, range: true }).selected).toEqual([1, 2, 3, 4]);
    // Toggling the only selected stroke keeps it.
    expect(clickSelection([2], 2, 2, { toggle: true, range: false }).selected).toEqual([2]);
  });
});

describe("rendering strokes", () => {
  const el = (strokes: StrokeStyle[]) => ({ width: 20, height: 10, layerStyle: { strokes } });

  it("paints every enabled stroke, bottom first", () => {
    const strokes = [
      { ...defaultStyle("stroke"), color: "#ff0000" },
      { ...defaultStyle("stroke"), color: "#00ff00", enabled: false },
      { ...defaultStyle("stroke"), color: "#0000ff", size: 2 },
    ];
    const f = layerStyleFilter("f", el(strokes))!;
    expect(f).not.toContain("#00ff00");
    // The bottom stroke (blue) is flooded before the top one (red).
    expect(f.indexOf("#0000ff")).toBeGreaterThan(-1);
    expect(f.indexOf("#0000ff")).toBeLessThan(f.indexOf("#ff0000"));
    // The region grows to fit the widest outside stroke.
    expect(Number(/ x="(-[\d.]+)"/.exec(f)![1])).toBeLessThanOrEqual(-(2 * 96) / 25.4);
  });

  it("fills a gradient stroke over the stroke's own bounds", () => {
    const st: StrokeStyle = { ...defaultStyle("stroke"), fill: "gradient", size: 1, position: "outside" };
    const f = layerStyleFilter("f", el([st]))!;
    const img = /<feImage[^>]*>/.exec(f)![0];
    const r = 96 / 25.4;
    expect(Number(/ x="([-\d.]+)"/.exec(img)![1])).toBeCloseTo(-r, 1);
    expect(img).toContain("linearGradient");
    // An inside stroke needs no room outside the box.
    const inside = layerStyleFilter("f", el([{ ...st, position: "inside" }]))!;
    expect(Number(/ x="([-\d.]+)"/.exec(/<feImage[^>]*>/.exec(inside)![0])![1])).toBe(0);
  });

  it("counts as a style while any stroke is on, and tidies an empty list away", () => {
    expect(enabledStyles({ strokes: [{ ...defaultStyle("stroke"), enabled: false }] })).toEqual([]);
    expect(enabledStyles({ strokes: [{ ...defaultStyle("stroke"), enabled: false }, defaultStyle("stroke")] })).toEqual(["stroke"]);
    expect(tidyStyle({ strokes: [] })).toBeUndefined();
  });
});

describe("saved strokes", () => {
  it("reads old single-stroke saves and validates every stroke", () => {
    const old = normalizeLayerStyle({ stroke: { enabled: true, size: 1, position: "inside", color: "#123456", opacity: 50, blendMode: "multiply" } })!;
    expect(old.strokes).toHaveLength(1);
    expect(old.strokes![0]).toMatchObject({ size: 1, position: "inside", color: "#123456", opacity: 50, blendMode: "multiply", fill: "color" });
    const bad = normalizeLayerStyle({
      strokes: [{ fill: "pattern", style: "diamond", color: "red;}", gradient: { stops: [] }, scale: 9999 }, "junk", null],
    })!;
    expect(bad.strokes).toHaveLength(1);
    expect(bad.strokes![0]).toMatchObject({ fill: "color", style: "linear", color: "#000000", scale: 150 });
    expect(bad.strokes![0].gradient).toEqual(defaultStyle("stroke").gradient);
    // No more than ten.
    expect(normalizeLayerStyle({ strokes: Array.from({ length: 14 }, () => defaultStyle("stroke")) })!.strokes).toHaveLength(10);
  });

  it("keeps named presets, replacing one of the same name", () => {
    localStorage.removeItem(STROKE_PRESETS_KEY);
    saveStrokePreset("Thick red", { ...defaultStyle("stroke"), color: "#ff0000", size: 2 });
    saveStrokePreset("Fade", { ...defaultStyle("stroke"), fill: "gradient" });
    saveStrokePreset(" thick RED ", { ...defaultStyle("stroke"), color: "#00ff00", enabled: false });
    const presets = loadStrokePresets();
    expect(presets.map((p) => p.name)).toEqual(["Fade", "thick RED"]);
    expect(presets[1].stroke).toMatchObject({ color: "#00ff00", enabled: true });
    expect(saveStrokePreset("   ", defaultStyle("stroke"))).toBeNull();
    expect(deleteStrokePreset("Fade").map((p) => p.name)).toEqual(["thick RED"]);
    localStorage.setItem(STROKE_PRESETS_KEY, JSON.stringify([{ name: "x", stroke: { color: "javascript:" } }, { stroke: {} }, 3]));
    expect(loadStrokePresets()).toEqual([{ name: "x", stroke: { ...defaultStyle("stroke"), enabled: true } }]);
  });
});
