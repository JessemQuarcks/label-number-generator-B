import { describe, expect, it } from "vitest";
import type { LabelDesign, LabelElement, TextElement, Typography, VectorPath } from "../types";
import { DEFAULT_TYPOGRAPHY } from "./defaults";
import { normalizeDesign } from "./storage";
import {
  fitPointText,
  isPathText,
  isPointText,
  MM_PER_PT,
  normalizeTextPath,
  offsetAlong,
  pathTextContent,
  pathTextLayout,
  textBlocks,
  typographyToCss,
} from "./textLayout";
import { normalizeTypography, patchTypography } from "./typography";
import { elementPatch, readTarget } from "./paths/targets";
import { releaseFromPath, typeOnPathPatch, typePathAt } from "./paths/usePaths";

const type = (patch: Partial<Typography> = {}): Typography => ({ ...DEFAULT_TYPOGRAPHY, ...patch });

const line = (x0: number, y0: number, x1: number, y1: number): VectorPath => ({
  subpaths: [{ points: [{ x: x0, y: y0 }, { x: x1, y: y1 }], closed: false, op: "combine" }],
});

const text = (patch: Partial<TextElement> = {}): TextElement => ({
  id: "t",
  type: "text",
  name: "Title",
  x: 0,
  y: 0,
  width: 40,
  height: 10,
  rotation: 0,
  visible: true,
  text: "Hello",
  typography: type(),
  ...patch,
});

const design = (elements: LabelElement[]): LabelDesign => ({
  id: "d",
  name: "D",
  width: 100,
  height: 60,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  fonts: [],
  elements,
});

describe("typography", () => {
  it("a typography from before the new settings reads back exactly as it was", () => {
    const old = type({ fontSize: 12, letterSpacing: 1.5, lineHeight: 1.4, align: "center" });
    expect(normalizeTypography(old)).toEqual(old);
    expect(Object.keys(normalizeTypography(old))).toEqual(Object.keys(old));
    // And draws with the same CSS.
    expect(typographyToCss(old)).toMatchObject({ textDecoration: "none", letterSpacing: "1.5pt", lineHeight: 1.4, textAlign: "center" });
    expect(typographyToCss(old)).not.toHaveProperty("fontVariantCaps");
    expect(textBlocks("One\nTwo", old)).toEqual([{ text: "One\nTwo", style: undefined }]);
  });

  it("keeps the new settings, clamped, and drops the ones that are off", () => {
    const t = normalizeTypography({
      ...type(),
      strikethrough: true,
      smallCaps: false,
      baselineShift: 9999,
      indentLeft: 6,
      indentFirst: -4,
      spaceAfter: -3,
      spaceBefore: "2",
    });
    expect(t).toMatchObject({ strikethrough: true, baselineShift: 200, indentLeft: 6, indentFirst: -4 });
    for (const key of ["smallCaps", "spaceAfter", "spaceBefore", "indentRight"]) expect(t).not.toHaveProperty(key);
  });

  it("switching a setting back off stores it as unset", () => {
    const on = patchTypography(type(), { strikethrough: true, spaceAfter: 4 });
    expect(on).toMatchObject({ strikethrough: true, spaceAfter: 4 });
    expect(patchTypography(on, { strikethrough: false, spaceAfter: 0 })).toEqual(type());
  });

  it("underline and strikethrough draw together; small caps are a font variant", () => {
    const css = typographyToCss(type({ underline: true, strikethrough: true, smallCaps: true }));
    expect(css.textDecoration).toBe("underline line-through");
    expect(css.fontVariantCaps).toBe("small-caps");
    // The app's root style switches font synthesis off; small caps need it back.
    expect(css.fontSynthesisSmallCaps).toBe("auto");
  });

  it("paragraph settings make each line break a paragraph of its own", () => {
    const blocks = textBlocks("One\n\nThree", type({ indentLeft: 4, indentFirst: 6, spaceAfter: 3, baselineShift: 2 }));
    expect(blocks.map((b) => b.text)).toEqual(["One", "​", "Three"]);
    expect(blocks[0].style).toEqual({
      display: "block",
      position: "relative",
      top: "-2pt",
      marginLeft: "4pt",
      textIndent: "6pt",
      marginBottom: "3pt",
    });
  });
});

describe("type on a path", () => {
  it("a click on a path gives the layer its own copy, in fractions of a box fitted to it", () => {
    const path: VectorPath = { subpaths: [...line(0, 0, 5, 5).subpaths, ...line(10, 20, 50, 40).subpaths] };
    const hit = typePathAt(path, { x: 30, y: 30.2 }, 0.5);
    // Only the component that was clicked, and how far along it the click was.
    expect(hit?.path.subpaths).toHaveLength(1);
    expect(hit?.offset).toBeCloseTo(50, 0);
    expect(typePathAt(path, { x: 30, y: 45 }, 0.5)).toBeNull();

    const el = { ...text({ textMode: "point" }), ...typeOnPathPatch(text({ textMode: "point" }), hit!.path, hit!.offset) } as TextElement;
    expect(el).toMatchObject({ x: 10, y: 20, width: 40, height: 20 });
    expect(el.textPath?.path.subpaths[0].points).toEqual([{ x: 0, y: 0 }, { x: 1, y: 1 }]);
    expect(isPathText(el)).toBe(true);
    // The source path is untouched.
    expect(path.subpaths[1].points[0]).toEqual({ x: 10, y: 20 });
  });

  it("lays the type out in millimetres along the path", () => {
    const el = text({
      x: 10,
      y: 20,
      width: 40,
      height: 20,
      text: "Fresh\npressed",
      typography: type({ fontSize: 12, letterSpacing: 2, align: "center", textTransform: "uppercase", baselineShift: 3, underline: true }),
      textPath: { path: line(0, 0, 1, 1) },
    });
    const layout = pathTextLayout(el as TextElement & { textPath: NonNullable<TextElement["textPath"]> });
    expect(layout).toMatchObject({ d: "M0 0 L40 20", text: "FRESH PRESSED", anchor: "middle", startOffset: 50 });
    expect(layout?.dy).toBeCloseTo(-3 * MM_PER_PT);
    expect(layout?.style).toMatchObject({ fontSize: `${12 * MM_PER_PT}px`, letterSpacing: `${2 * MM_PER_PT}px`, textDecoration: "underline" });
  });

  it("a chosen position stays put when the type is flipped to the other side", () => {
    const base = text({ width: 40, height: 20, textPath: { path: line(0, 0, 1, 1), offset: 25 } });
    const flipped = { ...base, textPath: { ...base.textPath!, flip: true } };
    const as = (el: TextElement) => pathTextLayout(el as TextElement & { textPath: NonNullable<TextElement["textPath"]> });
    expect(as(base)).toMatchObject({ d: "M0 0 L40 20", startOffset: 25 });
    expect(as(flipped)).toMatchObject({ d: "M40 20 L0 0", startOffset: 75 });
    // With no chosen position the type starts at whichever end is now the start.
    expect(as({ ...flipped, textPath: { path: line(0, 0, 1, 1), flip: true } })?.startOffset).toBe(0);
  });

  it("capitalises without CSS, and reads line breaks as spaces", () => {
    expect(pathTextContent("fresh  lime\njuice (cold-pressed)", type({ textTransform: "capitalize" }))).toBe("Fresh  Lime Juice (Cold-Pressed)");
    expect(pathTextContent("Keep FROZEN", type({ textTransform: "lowercase" }))).toBe("keep frozen");
  });

  it("measures how far along a path a point is", () => {
    const sp = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 30 }], closed: false, op: "combine" as const };
    expect(offsetAlong(sp, 0, 0.5)).toBeCloseTo(12.5, 1);
    expect(offsetAlong(sp, 1, 0.5)).toBeCloseTo(62.5, 1);
  });

  it("editing the path through the path tools refits the box and keeps the type its size", () => {
    const el = { ...text(), ...typeOnPathPatch(text(), line(10, 20, 50, 40), 30) } as TextElement;
    const d = design([el]);
    const target = { kind: "type" as const, id: "t" };
    expect(readTarget(d, target)?.subpaths[0].points).toEqual([{ x: 10, y: 20 }, { x: 50, y: 40 }]);

    // Nudge the end anchor.
    const patch = elementPatch(el, target, line(10, 20, 70, 50));
    const next = { ...el, ...patch } as TextElement;
    expect(next).toMatchObject({ x: 10, y: 20, width: 60, height: 30 });
    expect(next.textPath).toMatchObject({ offset: 30 });
    expect(pathTextLayout(next as TextElement & { textPath: NonNullable<TextElement["textPath"]> })?.d).toBe("M0 0 L60 30");
    // The edit moved the box, but it was the path that changed: the type is not rescaled.
    expect((fitPointText(d, design([next])).elements[0] as TextElement).typography.fontSize).toBe(el.typography.fontSize);
  });

  it("resizing the layer's box scales the type with its path", () => {
    const el = { ...text({ typography: type({ fontSize: 10 }) }), ...typeOnPathPatch(text(), line(10, 20, 50, 40)) } as TextElement;
    const resized = { ...el, width: 80, height: 40 };
    const out = fitPointText(design([el]), design([resized])).elements[0] as TextElement;
    expect(out.typography.fontSize).toBe(20);
    // Moving it does nothing.
    const moved = design([{ ...el, x: 30 }]);
    expect(fitPointText(design([el]), moved)).toBe(moved);
  });

  it("released from its path the layer is point text again", () => {
    const el = { ...text(), ...typeOnPathPatch(text(), line(10, 20, 50, 40)) } as TextElement;
    const free = releaseFromPath(el) as TextElement;
    expect(free.textPath).toBeUndefined();
    expect(isPointText(free)).toBe(true);
    expect(free.text).toBe("Hello");
  });

  it("survives a save and reload, and a broken path falls back to ordinary text", () => {
    const el = { ...text(), ...typeOnPathPatch(text(), line(10, 20, 50, 40), 30), textPath: { path: line(0, 0, 1, 1), offset: 30, flip: true } } as TextElement;
    const back = normalizeDesign(JSON.parse(JSON.stringify(design([el]))))!.elements[0] as TextElement;
    expect(back.textPath).toEqual({ path: line(0, 0, 1, 1), offset: 30, flip: true });
    expect(back.textMode).toBeUndefined();

    expect(normalizeTextPath({ path: "nope" })).toBeUndefined();
    expect(normalizeTextPath({ path: line(0, 0, 1, 1), offset: 400 })?.offset).toBe(100);
    const plain = normalizeDesign(JSON.parse(JSON.stringify(design([{ ...text({ textMode: "point" }), textPath: 3 } as unknown as LabelElement]))))!.elements[0] as TextElement;
    expect(plain.textPath).toBeUndefined();
    expect(plain.textMode).toBe("point");
  });
});
