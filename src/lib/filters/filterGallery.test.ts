import { describe, expect, it } from "vitest";
import type { FilterGallerySettings, GalleryFilterId } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import { padPixels } from "./blur";
import { GALLERY_CATEGORIES, GALLERY_FILTERS, controlValue, defaultParams, galleryFilterDef, normalizeParams } from "./galleryCatalog";
import { hasGalleryFilter, runGalleryFilter } from "./galleryEngine";
import { defaultFilterGallery, filterGalleryLabel, newGalleryEffect } from "./filterGallery";
import { applyGalleryEffect, filterGallery } from "./filterGalleryRender";
import { defaultSettings, filterDef, settingsSummary } from "./index";
import { applyFilter, applyFilterStack } from "./stack";

const make = (W: number, H: number, fn: (x: number, y: number) => [number, number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) data.set(fn(x, y), (y * W + x) * 4);
  return { width: W, height: H, data };
};
/** A picture with flat areas, edges, a gradient and some texture — something for every filter to act on. */
const scene = (W = 48, H = 36, alpha = 255) => {
  const r = prng(3);
  return make(W, H, (x, y) => {
    const n = r() * 20;
    if (Math.hypot(x - W * 0.3, y - H * 0.5) < H * 0.25) return [200 + n, 40, 40, alpha];
    if (x > W * 0.6) return [40, 140 + n, 60, alpha];
    return [Math.round((x / W) * 255), Math.round((y / H) * 255), 180, alpha];
  });
};
const env = { k: 1, pad: 0, seed: 9, fg: [0, 0, 0] as [number, number, number], bg: [255, 255, 255] as [number, number, number] };
const diff = (a: Pixels, b: Pixels) => {
  let d = 0;
  for (let i = 0; i < a.data.length; i += 4) for (let c = 0; c < 3; c += 1) d += Math.abs(a.data[i + c] - b.data[i + c]);
  return d / (a.width * a.height * 3);
};
const MOVERS = new Set<GalleryFilterId>(["glass", "oceanRipple", "spatter", "sprayedStrokes", "waterPaper"]);

describe("Filter Gallery catalogue", () => {
  it("has Photoshop's six folders and all 47 filters, each with an implementation", () => {
    expect(GALLERY_CATEGORIES.map((c) => c.label)).toEqual(["Artistic", "Brush Strokes", "Distort", "Sketch", "Stylize", "Texture"]);
    const count = (c: string) => GALLERY_FILTERS.filter((f) => f.category === c).length;
    expect([count("artistic"), count("brushStrokes"), count("distort"), count("sketch"), count("stylize"), count("texture")]).toEqual([15, 8, 3, 14, 1, 6]);
    expect(GALLERY_FILTERS).toHaveLength(47);
    expect(new Set(GALLERY_FILTERS.map((f) => f.id)).size).toBe(47);
    for (const f of GALLERY_FILTERS) expect(hasGalleryFilter(f.id)).toBe(true);
  });

  it("gives every control a valid factory setting, as Photoshop's", () => {
    for (const f of GALLERY_FILTERS) {
      expect(f.controls.length).toBeGreaterThan(0);
      for (const c of f.controls) expect(controlValue(c, c.default)).toEqual(c.default);
    }
    expect(defaultParams("watercolor")).toEqual({ brushDetail: 9, shadowIntensity: 1, texture: 1 });
    expect(defaultParams("texturizer")).toEqual({ texture: "canvas", scaling: 100, relief: 4, light: "top", invert: false });
  });

  it("checks settings against the controls: in range, one of the options, a colour", () => {
    expect(normalizeParams("glass", { distortion: 99, smoothness: "7", texture: "lava", scaling: 10, invert: "yes", stray: 1 })).toEqual({
      distortion: 20,
      smoothness: 7,
      texture: "frosted",
      scaling: 50,
      invert: false,
    });
    expect(normalizeParams("neonGlow", { glowColor: "#FF0000", glowSize: -30 })).toMatchObject({ glowColor: "#ff0000", glowSize: -24 });
    expect(normalizeParams("neonGlow", { glowColor: "red" }).glowColor).toBe(galleryFilterDef("neonGlow").controls[2].default);
  });
});

describe("Filter Gallery filters", () => {
  it.each(GALLERY_FILTERS.map((f) => [f.label, f.id] as const))("%s changes the picture, the same way every time", (_label, id) => {
    const img = scene();
    const out = runGalleryFilter(img, id, defaultParams(id), env);
    expect(out.width).toBe(img.width);
    expect(out.height).toBe(img.height);
    expect(diff(img, out)).toBeGreaterThan(0.5);
    expect(runGalleryFilter(img, id, defaultParams(id), env).data).toEqual(out.data);
    // Never changes what it was given.
    expect(img.data).toEqual(scene().data);
  });

  it("keeps transparency, except where a filter moves pixels (and alpha with them)", () => {
    const img = scene(40, 30, 128);
    for (const f of GALLERY_FILTERS) {
      const out = runGalleryFilter(img, f.id, defaultParams(f.id), env);
      let changed = 0;
      for (let i = 3; i < out.data.length; i += 4) if (out.data[i] !== 128) changed += 1;
      if (!MOVERS.has(f.id)) expect(changed, f.label).toBe(0);
    }
  });

  it("settings do what they say", () => {
    const img = scene();
    const run = (id: GalleryFilterId, p: Record<string, unknown>) => runGalleryFilter(img, id, normalizeParams(id, { ...defaultParams(id), ...p }), env);
    // Stamp: the balance moves the threshold, so more of the picture turns to ink.
    const ink = (px: Pixels) => px.data.filter((_, i) => i % 4 === 0 && px.data[i] < 128).length;
    expect(ink(run("stamp", { balance: 45 }))).toBeGreaterThan(ink(run("stamp", { balance: 5 })));
    // Ocean Ripple: no magnitude, no ripple.
    expect(diff(img, run("oceanRipple", { rippleMagnitude: 0 }))).toBeLessThan(0.01);
    // Sketch filters draw in the foreground and background colours.
    const red = runGalleryFilter(img, "stamp", defaultParams("stamp"), { ...env, fg: [255, 0, 0], bg: [0, 0, 255] });
    for (let i = 0; i < red.data.length; i += 4) expect(red.data[i + 1]).toBeLessThan(2);
    // Cutout: no more colours than levels asked for (plus one).
    const cut = run("cutout", { levels: 3 });
    const colours = new Set<string>();
    for (let i = 0; i < cut.data.length; i += 4) colours.add(`${cut.data[i]},${cut.data[i + 1]},${cut.data[i + 2]}`);
    expect(colours.size).toBeLessThanOrEqual(4);
  });

  it("lays patterns out on the layer: a margin around it doesn't move them", () => {
    const img = scene(40, 30);
    for (const id of ["texturizer", "halftonePattern", "mosaicTiles", "craquelure"] as GalleryFilterId[]) {
      const plain = runGalleryFilter(img, id, defaultParams(id), env);
      const pad = 6;
      const padded = runGalleryFilter(padPixels(img, pad), id, defaultParams(id), { ...env, pad });
      // Compare the middle, away from where the transparent margin is blurred in.
      let d = 0;
      let n = 0;
      for (let y = 8; y < 22; y += 1)
        for (let x = 8; x < 32; x += 1)
          for (let c = 0; c < 3; c += 1) {
            d += Math.abs(plain.data[(y * 40 + x) * 4 + c] - padded.data[((y + pad) * (40 + 2 * pad) + x + pad) * 4 + c]);
            n += 1;
          }
      expect(d / n, id).toBeLessThan(3);
    }
  });

  it("sizes are document pixels: a half-size buffer at half scale looks like the full one shrunk", () => {
    const big = scene(96, 72);
    const small = scene(48, 36);
    const mean = (px: Pixels) => {
      let s = 0;
      for (let i = 0; i < px.data.length; i += 4) s += px.data[i] + px.data[i + 1] + px.data[i + 2];
      return s / (px.width * px.height * 3);
    };
    for (const id of ["stainedGlass", "halftonePattern", "craquelure", "graphicPen"] as GalleryFilterId[]) {
      const full = runGalleryFilter(big, id, defaultParams(id), env);
      const half = runGalleryFilter(small, id, defaultParams(id), { ...env, k: 0.5 });
      expect(Math.abs(mean(full) - mean(half)), id).toBeLessThan(14);
    }
  });
});

describe("Filter Gallery stack", () => {
  const gallery = (...effects: FilterGallerySettings["effects"]): FilterGallerySettings => ({ ...defaultFilterGallery(5), effects });

  it("applies the effect layers bottom to top, skipping hidden ones", () => {
    const img = scene();
    const a = newGalleryEffect("glowingEdges");
    const b = newGalleryEffect("stamp");
    const ab = filterGallery(img, gallery(a, b));
    const ba = filterGallery(img, gallery(b, a));
    expect(diff(ab, ba)).toBeGreaterThan(1);
    expect(filterGallery(img, gallery({ ...a, visible: false }, b)).data).toEqual(filterGallery(img, gallery(b)).data);
    expect(filterGallery(img, gallery({ ...a, visible: false })).data).toEqual(img.data);
  });

  it("blends each layer with its own opacity and blend mode", () => {
    const img = scene();
    const fx = newGalleryEffect("stamp");
    const full = filterGallery(img, gallery(fx));
    const half = filterGallery(img, gallery({ ...fx, opacity: 50 }));
    expect(filterGallery(img, gallery({ ...fx, opacity: 0 })).data).toEqual(img.data);
    const d1 = diff(img, half);
    expect(d1).toBeGreaterThan(diff(img, full) * 0.35);
    expect(d1).toBeLessThan(diff(img, full) * 0.65);
    // Multiply never lightens.
    const mult = filterGallery(img, gallery({ ...fx, blendMode: "multiply" }));
    for (let i = 0; i < img.data.length; i += 4) expect(mult.data[i]).toBeLessThanOrEqual(img.data[i] + 1);
  });

  it("each layer's grain is its own, so reordering layers doesn't reseed it", () => {
    const img = scene();
    const grain = newGalleryEffect("grain");
    const off = { ...newGalleryEffect("stamp"), visible: false };
    expect(filterGallery(img, gallery(grain, off)).data).toEqual(filterGallery(img, gallery(off, grain)).data);
    expect(diff(filterGallery(img, gallery(grain)), filterGallery(img, { ...gallery(grain), seed: 6 }))).toBeGreaterThan(1);
  });

  it("is a filter like any other: dialog, summary, smart filter stack", () => {
    expect(filterDef("filterGallery")).toMatchObject({ label: "Filter Gallery", hasDialog: true });
    const s = defaultSettings("filterGallery") as FilterGallerySettings;
    expect(s.effects.map((e) => e.filter)).toEqual(["coloredPencil"]);
    const two = gallery(newGalleryEffect("watercolor"), { ...newGalleryEffect("grain"), opacity: 40 }, { ...newGalleryEffect("stamp"), visible: false });
    expect(settingsSummary(two)).toBe("Watercolor + Grain 40 %");
    expect(filterGalleryLabel(gallery())).toBe("No visible effect layers");
    const img = scene();
    expect(applyFilter(img, two).data).toEqual(filterGallery(img, two).data);
    expect(applyFilterStack(img, [{ settings: two, blendMode: "normal", opacity: 100 }]).data).toEqual(filterGallery(img, two).data);
    expect(applyGalleryEffect(img, "stamp", defaultParams("stamp"), two).width).toBe(img.width);
  });
});
