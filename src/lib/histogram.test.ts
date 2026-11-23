import { describe, expect, it } from "vitest";
import { autoBrightnessContrast, autoCurves, autoLevels, clipRange, computeHistogram, equalizeLut } from "./histogram";
import { fitCube, parseCube } from "./lut";
import { compileAdjustment, createAdjustment } from "./adjustments";
import { FilterGraph } from "./filterGraph";
import { normalizeAdjustment } from "./styleStorage";

/** RGBA pixels from [r,g,b] triples. */
const px = (...colors: [number, number, number][]) => colors.flatMap(([r, g, b]) => [r, g, b, 255]);

describe("histograms and Auto", () => {
  it("counts opaque pixels only", () => {
    const h = computeHistogram([...px([10, 20, 30]), 0, 0, 0, 0]);
    expect(h.total).toBe(1);
    expect(h.r[10]).toBe(1);
  });

  it("finds the clipped range", () => {
    const bins = new Array(256).fill(0);
    bins[40] = 100;
    bins[200] = 100;
    expect(clipRange(bins)).toEqual([40, 200]);
  });

  it("Auto contrast stretches all channels together, Auto tone each on its own", () => {
    const h = computeHistogram(px([50, 60, 70], [180, 200, 210], [100, 120, 130]));
    const mono = autoLevels(h, "contrast");
    expect(mono.rgb.inBlack).toBe(50);
    expect(mono.rgb.inWhite).toBe(210);
    const per = autoLevels(h, "tone");
    expect([per.red.inBlack, per.green.inBlack, per.blue.inBlack]).toEqual([50, 60, 70]);
    expect(per.rgb.inBlack).toBe(0);
    const curves = autoCurves(h, "tone");
    expect(curves.red[0]).toEqual([50, 0]);
  });

  it("Auto color neutralises a colour cast in the midtones", () => {
    // A blue cast: blue reads brighter than red throughout.
    const h = computeHistogram(px([0, 0, 0], [60, 80, 140], [100, 120, 180], [255, 255, 255]));
    const c = autoLevels(h, "color");
    expect(c.blue.gamma).toBeLessThan(1);
    expect(c.red.gamma).toBeGreaterThan(1);
  });

  it("Auto brightness/contrast brightens a dark, flat image", () => {
    const h = computeHistogram(px(...Array.from({ length: 50 }, (_, i) => [40 + i, 40 + i, 40 + i] as [number, number, number])));
    const bc = autoBrightnessContrast(h);
    expect(bc.brightness).toBeGreaterThan(0);
    expect(bc.contrast).toBeGreaterThan(50);
  });

  it("Equalize spreads a narrow range over the full range", () => {
    const h = computeHistogram(px(...Array.from({ length: 64 }, (_, i) => [100 + i, 100 + i, 100 + i] as [number, number, number])));
    const lut = equalizeLut(h);
    expect(lut).toHaveLength(64);
    expect(lut[Math.round((100 / 255) * 63)]).toBeLessThan(20);
    expect(lut[Math.round((165 / 255) * 63)]).toBe(255);
  });
});

describe(".cube loading", () => {
  const cube = (fn: (r: number, g: number, b: number) => number[], n = 5) => {
    const lines = [`TITLE "Test"`, `LUT_3D_SIZE ${n}`];
    for (let b = 0; b < n; b++) for (let g = 0; g < n; g++) for (let r = 0; r < n; r++) lines.push(fn(r / (n - 1), g / (n - 1), b / (n - 1)).join(" "));
    return lines.join("\n");
  };

  it("fits an identity LUT to an identity matrix and straight curves", () => {
    const look = fitCube(parseCube(cube((r, g, b) => [r, g, b])));
    expect(look.name).toBe("Test");
    expect(look.matrix[0]).toBeCloseTo(1, 3);
    expect(look.matrix[1]).toBeCloseTo(0, 3);
    expect(look.curves[0][16]).toBeCloseTo(0.5, 2);
  });

  it("captures channel swaps and per-channel curves", () => {
    const look = fitCube(parseCube(cube((r, g, b) => [b, g, r * r])));
    // Red output comes from blue input.
    expect(look.matrix[2]).toBeGreaterThan(0.9);
    expect(Math.abs(look.matrix[0])).toBeLessThan(0.1);
    // Blue output curve bends like r².
    expect(look.curves[2][16]).toBeLessThan(0.45);
  });

  it("reads 1D LUTs as curves and rejects broken files", () => {
    const look = fitCube(parseCube("LUT_1D_SIZE 3\n0 0 0\n0.25 0.5 0.75\n1 1 1"));
    expect(look.curves[0][16]).toBeCloseTo(0.25, 2);
    expect(() => parseCube("LUT_3D_SIZE 4\n0 0 0")).toThrow(/expected 64/);
    expect(() => parseCube("hello")).toThrow();
  });
});

describe("the added adjustments", () => {
  const compile = (adj: object) => {
    const fg = new FilterGraph();
    const out = compileAdjustment(fg, "SourceGraphic", adj as never);
    return { out, body: fg.body };
  };

  it("hue/saturation edits a colour range through a membership mask", () => {
    const { body } = compile({ ...createAdjustment("hueSaturation"), ranges: { reds: { hue: 90, saturation: 0, lightness: 0 } } });
    expect(body).toContain('type="matrix"');
    expect(body).toContain('mode="lighten"');
  });

  it("black & white uses the sorted-channel formula", () => {
    const { body } = compile(createAdjustment("blackWhite"));
    expect(body).toContain('mode="darken"');
    expect(body).not.toMatch(/NaN/);
  });

  it("shadows/highlights is local: it blurs luminance by the radius", () => {
    const { body } = compile({ ...createAdjustment("shadowsHighlights"), highlights: 30 });
    expect(body.match(/feGaussianBlur/g)!.length).toBe(2);
    const global = compile({ ...createAdjustment("shadowsHighlights"), shadowRadius: 0 });
    expect(global.body).not.toContain("feGaussianBlur");
  });

  it.each(["desaturate", "hdrToning", "equalize"] as const)("%s compiles", (kind) => {
    const { out, body } = compile(createAdjustment(kind));
    expect(out).not.toBe("SourceGraphic");
    expect(body).not.toMatch(/NaN|Infinity/);
  });

  it("replace color does nothing until a replacement is set", () => {
    expect(compile(createAdjustment("replaceColor")).out).toBe("SourceGraphic");
    expect(compile({ ...createAdjustment("replaceColor"), hue: 120 }).body).toContain('flood-color="#e11d48"');
  });

  it("a loaded look applies its matrix and curves", () => {
    const custom = { name: "x", matrix: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0], curves: [[0, 1], [0, 1], [0, 1]] };
    const { body } = compile({ ...createAdjustment("colorLookup"), look: "custom", custom });
    expect(body).toContain('values="0 0 1 0 0 0 1 0 0 0 1 0 0 0 0 0 0 0 1 0"');
  });

  it("storage keeps the new fields and kinds, validated", () => {
    expect(normalizeAdjustment({ kind: "hueSaturation", hue: 200, colorize: true, ranges: { reds: { hue: 999 }, bogus: {} } })).toMatchObject({
      hue: 200,
      ranges: { reds: { hue: 180, saturation: 0, lightness: 0 } },
    });
    expect(normalizeAdjustment({ kind: "equalize", lut: [0, 300, "x"] })).toEqual({ kind: "equalize", lut: [0, 255, 0] });
    expect(normalizeAdjustment({ kind: "colorLookup", look: "custom" })).toMatchObject({ look: "warm" });
    const sh = normalizeAdjustment({ kind: "shadowsHighlights", shadows: 50, highlights: 0, midtoneContrast: 0 });
    expect(sh).toMatchObject({ shadowRadius: 8, shadowTone: 50 });
  });
});

describe("hue rotation", () => {
  it("maps red to green to blue at 120° steps, like Photoshop's HSL hue", async () => {
    const { hueMatrix } = await import("./adjustments");
    const m = hueMatrix(120);
    const apply = (rgb: number[]) => [0, 1, 2].map((r) => m[r * 5] * rgb[0] + m[r * 5 + 1] * rgb[1] + m[r * 5 + 2] * rgb[2]);
    apply([1, 0, 0]).forEach((v, i) => expect(v).toBeCloseTo([0, 1, 0][i]));
    apply([0, 1, 0]).forEach((v, i) => expect(v).toBeCloseTo([0, 0, 1][i]));
    // Greys are untouched.
    apply([0.5, 0.5, 0.5]).forEach((v) => expect(v).toBeCloseTo(0.5));
  });
});
