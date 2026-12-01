import { describe, expect, it } from "vitest";
import type { LabelDesign, LabelElement, SmartObjectElement, TextElement } from "../types";
import {
  cloneSource,
  contentDesign,
  convertLosses,
  convertToLayers,
  convertToSmartObject,
  findSource,
  hasActiveFilters,
  instanceCount,
  isSmartTransformed,
  openContentsDesign,
  propagateContentEdits,
  pruneSources,
  resetTransformPatch,
  usesNumber,
} from "./smartObjects";
import { duplicateItems } from "./layers";
import { MAX_SMART_FILTERS, normalizeDesign, normalizeState } from "./storage";
import { DEFAULT_TYPOGRAPHY } from "./defaults";
import { filterTarget } from "./filterOps";
import { renderSize, smartBleed, smartRenderKey } from "./smartRender";
import { defaultSettings, FILTER_DEFS } from "./filters";

const box = (id: string, x: number, y: number, extra: Partial<LabelElement> = {}): LabelElement =>
  ({
    id,
    type: "shape",
    name: id,
    x,
    y,
    width: 10,
    height: 5,
    rotation: 0,
    visible: true,
    fill: "#ff0000",
    border: { style: "solid", width: 0.4, color: "#000000", radius: 0 },
    ...extra,
  }) as LabelElement;

const text = (id: string, x: number, y: number): TextElement => ({
  id,
  type: "text",
  name: id,
  x,
  y,
  width: 20,
  height: 6,
  rotation: 0,
  visible: true,
  text: "Hello",
  typography: { ...DEFAULT_TYPOGRAPHY, fontSize: 10 },
});

let n = 0;
const makeId = () => `id${(n += 1)}`;

const state = (elements: LabelElement[], groups: LabelDesign["groups"] = []) => ({ elements, groups: groups ?? [], smartObjects: [] });

describe("Convert to Smart Object", () => {
  it("moves the layers, untouched, into a source and leaves one layer in their place", () => {
    const s = state([box("a", 0, 0), box("b", 10, 10), text("t", 30, 20), box("c", 50, 0)]);
    const out = convertToSmartObject(s, ["b", "t"], makeId)!;
    expect(out).not.toBeNull();
    // One layer where the topmost of them was: between a and c.
    expect(out.elements.map((e) => e.type)).toEqual(["shape", "smart", "shape"]);
    const smart = out.elements[1] as SmartObjectElement;
    // Its box covers them all.
    expect(smart).toMatchObject({ x: 10, y: 10, width: 40, height: 16, rotation: 0 });
    const src = findSource(out.smartObjects, smart.sourceId)!;
    expect(src).toMatchObject({ width: 40, height: 16 });
    // The originals, every setting kept, re-based on the contents' own canvas.
    expect(src.elements).toEqual([
      { ...box("b", 0, 0) },
      { ...text("t", 20, 10) },
    ]);
  });

  it("takes groups inside with their structure, and joins the parent of the topmost item", () => {
    const groups = [
      { id: "outer", name: "Outer", visible: true, collapsed: false },
      { id: "inner", name: "Inner", visible: true, collapsed: false, parentId: "outer" },
    ];
    const s = state([box("x", 0, 0, { groupId: "outer" }), box("y", 5, 5, { groupId: "inner" }), box("z", 20, 0, { groupId: "inner" })], groups);
    const out = convertToSmartObject(s, ["inner"], makeId)!;
    const smart = out.elements.find((e) => e.type === "smart") as SmartObjectElement;
    expect(smart.groupId).toBe("outer");
    expect(smart.name).toBe("Inner");
    const src = findSource(out.smartObjects, smart.sourceId)!;
    expect(src.groups).toEqual([{ id: "inner", name: "Inner", visible: true, collapsed: false }]);
    expect(src.elements.every((e) => e.groupId === "inner")).toBe(true);
    expect(out.groups.map((g) => g.id)).toEqual(["outer"]);
  });

  it("covers a rotated layer's whole outline and room for its drop shadow", () => {
    const rotated = box("r", 0, 0, { width: 10, height: 10, rotation: 45 });
    const out = convertToSmartObject(state([rotated]), ["r"], makeId)!;
    const smart = out.elements[0] as SmartObjectElement;
    expect(smart.width).toBeCloseTo(Math.SQRT2 * 10, 3);
    const shadowed = box("s", 0, 0, {
      layerStyle: {
        dropShadow: { enabled: true, color: "#000000", opacity: 75, blendMode: "multiply", angle: 120, distance: 1, spread: 0, size: 2, useGlobalLight: true, contour: "linear", antiAliased: false, noise: 0, layerKnocksOut: true },
      },
    });
    const out2 = convertToSmartObject(state([shadowed]), ["s"], makeId)!;
    expect((out2.elements[0] as SmartObjectElement).width).toBeCloseTo(10 + 2 * 4, 3);
  });
});

describe("Taking the contents back out", () => {
  it("Convert to Layers gives back the original layers where they were", () => {
    const originals = [box("b", 10, 10), text("t", 30, 20)];
    const s = convertToSmartObject(state([box("a", 0, 0), ...originals]), ["b", "t"], makeId)!;
    const smartId = s.elements.find((e) => e.type === "smart")!.id;
    const back = convertToLayers(s, smartId, makeId)!;
    const group = back.groups.find((g) => g.id === back.groupId)!;
    // Named after the topmost layer that went in.
    expect(group.name).toBe("t");
    const restored = back.elements.filter((e) => e.groupId === back.groupId);
    const strip = (e: LabelElement) => {
      const copy: Partial<LabelElement> = { ...e };
      delete copy.id;
      delete copy.groupId;
      return copy;
    };
    expect(restored.map(strip)).toEqual(originals.map(strip));
  });

  it("applies the smart object's scale, rotation and flip to what comes out", () => {
    const s = convertToSmartObject(state([text("t", 0, 0)]), ["t"], makeId)!;
    const smart = s.elements[0] as SmartObjectElement;
    // Doubled in size, turned 90°.
    const scaled = { ...s, elements: [{ ...smart, width: 40, height: 12, rotation: 90 }] };
    const back = convertToLayers(scaled, smart.id, makeId)!;
    const t = back.elements[0] as TextElement;
    expect(t.width).toBeCloseTo(40, 3);
    expect(t.height).toBeCloseTo(12, 3);
    expect(t.rotation).toBeCloseTo(90, 3);
    // Centre unchanged, type scaled with the layer.
    expect(t.x + t.width / 2).toBeCloseTo(20, 3);
    expect(t.typography.fontSize).toBeCloseTo(20, 2);
  });

  it("Reset Transform returns to the original size, upright, centred where it is", () => {
    const s = convertToSmartObject(state([box("b", 0, 0)]), ["b"], makeId)!;
    const smart = s.elements[0] as SmartObjectElement;
    const src = findSource(s.smartObjects, smart.sourceId)!;
    const moved: SmartObjectElement = { ...smart, x: 50, y: 50, width: 30, height: 15, rotation: 30, flipX: true };
    expect(isSmartTransformed(moved, src)).toBe(true);
    const patch = resetTransformPatch(moved, src);
    expect(patch).toMatchObject({ width: 10, height: 5, rotation: 0, flipX: undefined });
    expect(patch.x! + 5).toBeCloseTo(65, 3);
    expect(isSmartTransformed({ ...moved, ...patch } as SmartObjectElement, src)).toBe(false);
  });

  it("warns about what Convert to Layers can't keep", () => {
    const el = { id: "s", type: "smart", sourceId: "x", filters: [{ id: "f", enabled: true, settings: { kind: "despeckle" }, blendMode: "normal", opacity: 100 }] } as unknown as SmartObjectElement;
    expect(convertLosses(el)).toEqual(["smart filters"]);
  });
});

describe("Linked instances and copies", () => {
  const setup = () => {
    const s = convertToSmartObject(state([box("b", 0, 0)]), ["b"], makeId)!;
    const design: LabelDesign = {
      id: "doc",
      name: "Doc",
      width: 100,
      height: 50,
      unit: "mm",
      background: "#ffffff",
      border: { style: "none", width: 0, color: "#000000", radius: 0 },
      elements: s.elements,
      smartObjects: s.smartObjects,
    };
    return design;
  };

  it("duplicating a smart object links the copy to the same contents", () => {
    const d = setup();
    const dup = duplicateItems({ elements: d.elements, groups: [] }, [d.elements[0].id], makeId);
    const [a, b] = dup.elements as SmartObjectElement[];
    expect(a.sourceId).toBe(b.sourceId);
    expect(instanceCount({ ...d, elements: dup.elements }, a.sourceId)).toBe(2);
  });

  it("New Smart Object via Copy makes independent contents, nested ones too", () => {
    const d = setup();
    const inner = d.smartObjects![0];
    // A smart object nested inside another.
    const outer = { id: "outer", name: "Outer", width: 20, height: 20, elements: [{ ...d.elements[0], id: "nested", x: 0, y: 0 }] };
    const sources = [inner, outer];
    const clone = cloneSource(sources, "outer", makeId)!;
    expect(clone.added).toHaveLength(2);
    const top = clone.added.find((s) => s.id === clone.id)!;
    expect(top.name).toBe("Outer copy");
    expect((top.elements[0] as SmartObjectElement).sourceId).not.toBe(inner.id);
  });

  it("drops contents nothing uses any more", () => {
    const d = setup();
    const orphaned = { ...d, smartObjects: [...d.smartObjects!, { id: "gone", name: "Gone", width: 1, height: 1, elements: [] }] };
    expect(pruneSources(orphaned).smartObjects!.map((s) => s.id)).toEqual([d.smartObjects![0].id]);
    expect(pruneSources({ ...d, elements: [] }).smartObjects).toBeUndefined();
  });

  it("Edit Contents: changes in the contents tab reach the document", () => {
    const d = setup();
    const src = d.smartObjects![0];
    const tab = openContentsDesign(d, src, "tab");
    expect(tab.smartContentOf).toEqual({ designId: "doc", sourceId: src.id });
    expect(tab.background).toBe("transparent");
    const edited = { ...tab, elements: [...tab.elements, box("new", 2, 2)] };
    const [doc] = propagateContentEdits([d, edited], "tab");
    expect(findSource(doc.smartObjects, src.id)!.elements.map((e) => e.id)).toEqual(["b", "new"]);
    // The layer itself is unchanged: it just shows the new contents.
    expect(doc.elements).toBe(d.elements);
  });

  it("contents designs are cached by identity, and know when they show a serial number", () => {
    const d = setup();
    const src = d.smartObjects![0];
    expect(contentDesign(src, d)).toBe(contentDesign(src, d));
    expect(usesNumber(src, d.smartObjects)).toBe(false);
    const numbered = { ...src, elements: [{ ...text("n", 0, 0), type: "number", prefix: "", suffix: "", padTo: 3 } as LabelElement] };
    expect(usesNumber(numbered, [numbered])).toBe(true);
  });
});

describe("Smart filters", () => {
  const smart = (patch: Partial<SmartObjectElement> = {}): SmartObjectElement => ({
    id: "s",
    type: "smart",
    name: "S",
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    visible: true,
    sourceId: "src",
    ...patch,
  });
  const noise = { id: "f1", enabled: true, settings: { kind: "addNoise" as const, amount: 20, distribution: "gaussian" as const, monochromatic: true, seed: 5 }, blendMode: "normal" as const, opacity: 100 };

  it("are drawn only when one is on and the Smart Filters eye is open", () => {
    expect(hasActiveFilters(smart())).toBe(false);
    expect(hasActiveFilters(smart({ filters: [noise] }))).toBe(true);
    expect(hasActiveFilters(smart({ filters: [{ ...noise, enabled: false }] }))).toBe(false);
    expect(hasActiveFilters(smart({ filters: [noise], filtersEnabled: false }))).toBe(false);
  });

  it("re-render only when something that shows changes", () => {
    const source = { id: "src", name: "S", width: 10, height: 10, elements: [box("b", 0, 0)] };
    const d = { smartObjects: [source] };
    const k = smartRenderKey(smart({ filters: [noise] }), d, 1);
    expect(k).toBe(smartRenderKey(smart({ filters: [noise], x: 40, rotation: 30 }), d, 1));
    expect(k).not.toBe(smartRenderKey(smart({ filters: [{ ...noise, settings: { ...noise.settings, amount: 30 } }] }), d, 1));
    expect(k).not.toBe(smartRenderKey(smart({ filters: [noise], width: 20 }), d, 1));
    expect(k).not.toBe(smartRenderKey(smart({ filters: [noise] }), { smartObjects: [{ ...source }] }, 1));
    // No serial number inside: every printed label shares one picture.
    expect(k).toBe(smartRenderKey(smart({ filters: [noise] }), d, 2));
  });

  it("leave room around the box for blurs to spread into, and none for filters that don't", () => {
    const blur = (radius: number) => ({ id: "b", enabled: true, settings: { kind: "gaussianBlur" as const, radius }, blendMode: "normal" as const, opacity: 100 });
    expect(smartBleed(smart())).toEqual({ px: 0, x: 0, y: 0 });
    expect(smartBleed(smart({ filters: [noise] })).px).toBe(0);
    // 10 mm at 300 dpi is 118 px; a 4 px Gaussian reaches 12 px.
    const el = smart({ filters: [noise, blur(4)], height: 20 });
    const size = renderSize(el);
    expect(smartBleed(el)).toEqual({ px: 12, x: 12 / size.width, y: 12 / size.height });
    // Off, it needs none; a different radius is a different picture.
    expect(smartBleed(smart({ filters: [{ ...blur(4), enabled: false }] })).px).toBe(0);
    expect(smartBleed(smart({ filters: [blur(4)], filtersEnabled: false })).px).toBe(0);
    const source = { id: "src", name: "S", width: 10, height: 10, elements: [box("b", 0, 0)] };
    expect(smartRenderKey(smart({ filters: [blur(4)] }), { smartObjects: [source] }, 1)).not.toBe(
      smartRenderKey(smart({ filters: [blur(5)] }), { smartObjects: [source] }, 1)
    );
  });

  it("go on smart objects; pixel layers change in place; type asks first", () => {
    expect(filterTarget(smart())).toBe("smart");
    expect(filterTarget(text("t", 0, 0))).toBe("needsConversion");
    expect(filterTarget(box("b", 0, 0))).toBe("needsConversion");
    expect(filterTarget({ ...box("r", 0, 0), type: "raster", src: "data:image/png;base64,AA", pxWidth: 1, pxHeight: 1 } as LabelElement)).toBe("pixels");
    expect(filterTarget(null)).toBe("none");
  });
});

describe("Saving and loading", () => {
  const raw = () => ({
    id: "d",
    name: "Saved",
    width: 100,
    height: 50,
    unit: "mm",
    background: "#fff",
    border: { style: "none", width: 0, color: "#000", radius: 0 },
    elements: [
      {
        id: "s",
        type: "smart",
        name: "Smart",
        x: 1,
        y: 2,
        width: 30,
        height: 10,
        rotation: 0,
        visible: true,
        sourceId: "src",
        filtersEnabled: false,
        filters: [
          { id: "f1", enabled: true, settings: { kind: "addNoise", amount: 999, distribution: "gaussian", monochromatic: true, seed: 42 }, blendMode: "screen", opacity: 70 },
          { id: "f2", enabled: false, settings: { kind: "median", radius: 3 }, blendMode: "nope", opacity: 100 },
          { id: "bad", enabled: true, settings: { kind: "rm -rf" } },
          {
            id: "f3",
            enabled: true,
            settings: { kind: "reduceNoise", strength: 6, preserveDetails: 60, reduceColorNoise: 45, sharpenDetails: 25, removeJpegArtifact: true, perChannel: { red: { strength: 0, preserveDetails: 0 }, green: { strength: 0, preserveDetails: 0 }, blue: { strength: 4, preserveDetails: 20 } } },
            blendMode: "normal",
            opacity: 100,
          },
        ],
      },
      { id: "orphan", type: "smart", name: "Orphan", x: 0, y: 0, width: 1, height: 1, rotation: 0, visible: true, sourceId: "missing" },
    ],
    smartObjects: [
      { id: "src", name: "Contents", width: 30, height: 10, elements: [{ id: "b", type: "shape", name: "Box", x: 0, y: 0, width: 30, height: 10, rotation: 0, visible: true, fill: "#00f", border: { style: "none", width: 0, color: "#000", radius: 0 } }] },
      { id: "unused", name: "Unused", width: 5, height: 5, elements: [] },
    ],
  });

  it("keeps smart objects, their contents and smart filters — within limits", () => {
    const d = normalizeDesign(raw())!;
    expect(d.elements.map((e) => e.id)).toEqual(["s"]);
    const s = d.elements[0] as SmartObjectElement;
    expect(s.filtersEnabled).toBe(false);
    expect(s.filters!.map((f) => f.id)).toEqual(["f1", "f2", "f3"]);
    expect(s.filters![0]).toMatchObject({ blendMode: "screen", opacity: 70, settings: { amount: 400, distribution: "gaussian", monochromatic: true, seed: 42 } });
    expect(s.filters![1].blendMode).toBe("normal");
    expect(s.filters![2].settings).toMatchObject({ removeJpegArtifact: true, perChannel: { blue: { strength: 4, preserveDetails: 20 } } });
    expect(d.smartObjects!.map((x) => x.id)).toEqual(["src"]);
    expect(d.smartObjects![0].elements[0]).toMatchObject({ type: "shape", fill: "#00f" });
  });

  it("keeps every blur's settings, clamped to its dialog's limits", () => {
    const doc = raw();
    const wild: Record<string, unknown>[] = [
      { kind: "average" },
      { kind: "blur" },
      { kind: "blurMore" },
      { kind: "boxBlur", radius: 99999 },
      { kind: "gaussianBlur", radius: 0.04 },
      { kind: "gaussianBlur", radius: 12.34 },
      { kind: "lensBlur", depthSource: "transparency", focalDistance: 300, invertDepth: true, blades: 12, radius: 250, bladeCurvature: 40, rotation: 400, brightness: 50, threshold: 200, noiseAmount: 500, noiseDistribution: "gaussian", noiseMonochromatic: true, seed: 77 },
      { kind: "lensBlur" },
      { kind: "motionBlur", angle: -45, distance: 0 },
      { kind: "radialBlur", amount: 500, method: "zoom", quality: "ultra", centerX: 2, centerY: -1 },
      { kind: "shapeBlur", radius: 1, shape: "banana" },
      { kind: "shapeBlur", radius: 40, shape: "heart" },
      { kind: "smartBlur", radius: 500, threshold: 0, quality: "high", mode: "edgeOnly" },
      { kind: "surfaceBlur", radius: 0, threshold: 0 },
    ];
    doc.elements[0].filters = wild.map((settings, i) => ({ id: `b${i}`, enabled: true, settings, blendMode: "normal", opacity: 100 })) as never;
    const s = normalizeDesign(doc)!.elements[0] as SmartObjectElement;
    expect(s.filters!.map((f) => f.settings)).toEqual([
      { kind: "average" },
      { kind: "blur" },
      { kind: "blurMore" },
      { kind: "boxBlur", radius: 2000 },
      { kind: "gaussianBlur", radius: 0.1 },
      { kind: "gaussianBlur", radius: 12.3 },
      { kind: "lensBlur", depthSource: "transparency", focalDistance: 255, invertDepth: true, blades: 8, radius: 100, bladeCurvature: 40, rotation: 360, brightness: 50, threshold: 200, noiseAmount: 100, noiseDistribution: "gaussian", noiseMonochromatic: true, seed: 77 },
      { ...defaultSettings("lensBlur"), seed: 1 },
      { kind: "motionBlur", angle: -45, distance: 1 },
      { kind: "radialBlur", amount: 100, method: "zoom", quality: "good", centerX: 1, centerY: 0 },
      { kind: "shapeBlur", radius: 5, shape: "circle" },
      { kind: "shapeBlur", radius: 40, shape: "heart" },
      { kind: "smartBlur", radius: 100, threshold: 0.1, quality: "high", mode: "edgeOnly" },
      { kind: "surfaceBlur", radius: 1, threshold: 2 },
    ]);
    // Every filter in the catalogue survives a save with its factory settings.
    // (A layer holds up to MAX_SMART_FILTERS of them, so the catalogue goes on a batch at a time.)
    for (let from = 0; from < FILTER_DEFS.length; from += MAX_SMART_FILTERS) {
      const batch = FILTER_DEFS.slice(from, from + MAX_SMART_FILTERS).map((d, i) => ({ id: `d${from + i}`, enabled: true, settings: defaultSettings(d.kind), blendMode: "normal", opacity: 100 }));
      doc.elements[0].filters = batch as never;
      const again = normalizeDesign(doc)!.elements[0] as SmartObjectElement;
      expect(again.filters!.map((f) => f.settings)).toEqual(batch.map((f) => f.settings));
    }
  });

  it("keeps a Blur Gallery's pins and settings, clamped and capped", () => {
    const doc = raw();
    const many = Array.from({ length: 50 }, (_, i) => ({ id: `f${i}`, x: 0.5, y: 0.5, blur: 10 }));
    const wild = {
      kind: "blurGallery",
      enabled: { field: false, iris: "yes" },
      field: [{ id: "a", x: 9, y: -9, blur: 9999 }, "junk", ...many],
      iris: [{ id: "i", x: 0.3, y: 0.4, blur: 20, rx: -1, ry: 0.2, rotation: 999, roundness: 150, feather: -5, focus: 50 }],
      tiltShift: [{ x: 0.5, y: 0.5, blur: 5, angle: 30, focus: 0.1, feather: 0.2, distortion: 500, symmetric: 1 }],
      paths: [
        { id: "p", points: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }], startSpeed: 5000, endSpeed: 20 },
        { id: "lonely", points: [{ x: 0.5, y: 0.5 }] },
      ],
      spin: [{ id: "s", x: 0.5, y: 0.5, rx: 0.2, ry: 0.2, rotation: 0, angle: 720, feather: 10 }],
      path: { speed: 900, taper: 50, centered: false, flash: "rearSync" },
      effects: { bokeh: 30, bokehColor: 200, lightLow: -4, lightHigh: 400 },
      motion: { strobeStrength: 60, strobeFlashes: 0, strobeDuration: 999 },
      noise: { type: "film", amount: 20, size: 10, roughness: 10, color: 10, highlights: 10 },
      highQuality: true,
      seed: 31,
    };
    doc.elements[0].filters = [{ id: "g", enabled: true, settings: wild, blendMode: "normal", opacity: 100 }] as never;
    const first = normalizeDesign(doc)!;
    const g = (first.elements[0] as SmartObjectElement).filters![0].settings;
    if (g.kind !== "blurGallery") throw new Error("not a gallery");
    expect(g.enabled).toEqual({ field: false, iris: true, tiltShift: true, path: true, spin: true });
    expect(g.field).toHaveLength(32);
    expect(g.field[0]).toEqual({ id: "a", x: 2, y: -1, blur: 500 });
    expect(g.iris[0]).toMatchObject({ rx: 0.001, ry: 0.2, rotation: 360, roundness: 100, feather: 0, focus: 50 });
    expect(g.tiltShift[0]).toMatchObject({ distortion: 100, symmetric: false });
    expect(g.tiltShift[0].id).toBeTruthy();
    // A path needs two points.
    expect(g.paths.map((p) => p.id)).toEqual(["p"]);
    expect(g.paths[0]).toMatchObject({ startSpeed: 1000, endSpeed: 20 });
    expect(g.spin[0].angle).toBe(360);
    expect(g.path).toEqual({ speed: 500, taper: 50, centered: false, flash: "rearSync" });
    expect(g.effects).toEqual({ bokeh: 30, bokehColor: 100, lightLow: 0, lightHigh: 255 });
    expect(g.motion).toEqual({ strobeStrength: 60, strobeFlashes: 1, strobeDuration: 360 });
    expect(g.noise.type).toBe("gaussian");
    expect([g.highQuality, g.seed]).toEqual([true, 31]);
    // A pin saved without an id gets one; from then on it saves and loads the same.
    const again = normalizeDesign(JSON.parse(JSON.stringify(first)))!;
    expect((again.elements[0] as SmartObjectElement).filters![0].settings).toEqual(g);
  });

  it("round-trips through JSON unchanged", () => {
    const d = normalizeDesign(raw())!;
    expect(normalizeDesign(JSON.parse(JSON.stringify(d)))).toEqual(d);
  });

  it("never brings back an open contents tab after a reload", () => {
    const doc = raw();
    const tab = { ...raw(), id: "tab", smartContentOf: { designId: "d", sourceId: "src" } };
    const st = normalizeState({ version: 1, designs: [doc, tab], activeId: "tab", print: { startNumber: 1, count: 1, gap: 2 } })!;
    expect(st.designs.map((x) => x.id)).toEqual(["d"]);
    expect(st.activeId).toBe("d");
  });
});
