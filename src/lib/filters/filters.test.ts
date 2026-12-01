import { describe, expect, it } from "vitest";
import type { Pixels } from "./noise";
import { addNoise, despeckle, dustAndScratches, medianFilter, noiseSpread, prng, reduceNoise } from "./noise";
import { blendPixels, maskMix } from "./blend";
import { defaultSettings, FILTER_DEFS, settingsSummary } from "./index";
import { applyFilter, applyFilterStack } from "./stack";

const flat = (w: number, h: number, rgba: [number, number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};

const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

/** Random grey noise around 128, opaque. */
const noisy = (w: number, h: number, spread: number, seed = 7): Pixels => {
  const r = prng(seed);
  const img = flat(w, h, [128, 128, 128, 255]);
  for (let i = 0; i < w * h; i += 1) {
    const v = 128 + (r() * 2 - 1) * spread;
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = 128 + (r() * 2 - 1) * spread;
    img.data[i * 4 + 2] = 128 + (r() * 2 - 1) * spread;
  }
  return img;
};

const stddev = (img: Pixels, channel = 0) => {
  const n = img.width * img.height;
  let sum = 0;
  for (let i = 0; i < n; i += 1) sum += img.data[i * 4 + channel];
  const mean = sum / n;
  let v = 0;
  for (let i = 0; i < n; i += 1) v += (img.data[i * 4 + channel] - mean) ** 2;
  return Math.sqrt(v / n);
};

/** Spread of luminance — what Strength works on. */
const lumaDev = (img: Pixels) => {
  const n = img.width * img.height;
  const l = Array.from({ length: n }, (_, i) => 0.299 * img.data[i * 4] + 0.587 * img.data[i * 4 + 1] + 0.114 * img.data[i * 4 + 2]);
  const mean = l.reduce((a, b) => a + b, 0) / n;
  return Math.sqrt(l.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
};

describe("Add Noise", () => {
  it("is repeatable for a seed, and differs between seeds", () => {
    const img = flat(16, 16, [128, 128, 128, 255]);
    const a = addNoise(img, { amount: 25, distribution: "uniform", monochromatic: false, seed: 1 });
    const b = addNoise(img, { amount: 25, distribution: "uniform", monochromatic: false, seed: 1 });
    const c = addNoise(img, { amount: 25, distribution: "uniform", monochromatic: false, seed: 2 });
    expect(Array.from(a.data)).toEqual(Array.from(b.data));
    expect(Array.from(a.data)).not.toEqual(Array.from(c.data));
    // The source is never changed.
    expect(px(img, 3, 3)).toEqual([128, 128, 128, 255]);
  });

  it("keeps Uniform noise within ±spread, and Gaussian spreads wider", () => {
    const img = flat(64, 64, [128, 128, 128, 255]);
    const amount = 20;
    const spread = noiseSpread(amount);
    const u = addNoise(img, { amount, distribution: "uniform", monochromatic: false, seed: 3 });
    for (let i = 0; i < u.data.length; i += 4) expect(Math.abs(u.data[i] - 128)).toBeLessThanOrEqual(Math.ceil(spread));
    const g = addNoise(img, { amount, distribution: "gaussian", monochromatic: false, seed: 3 });
    expect(stddev(g)).toBeGreaterThan(stddev(u) * 1.4);
  });

  it("Monochromatic adds the same offset to R, G and B, so colour never shifts", () => {
    const img = flat(16, 16, [100, 150, 200, 255]);
    const out = addNoise(img, { amount: 30, distribution: "gaussian", monochromatic: true, seed: 9 });
    for (let i = 0; i < out.data.length; i += 4) {
      const d = out.data[i] - 100;
      // Channels that didn't clip at 0 or 255 move together.
      if (100 + d <= 0 || 200 + d >= 255) continue;
      expect(out.data[i + 1] - 150).toBe(d);
      expect(out.data[i + 2] - 200).toBe(d);
    }
    const colour = addNoise(img, { amount: 30, distribution: "gaussian", monochromatic: false, seed: 9 });
    let differs = 0;
    for (let i = 0; i < colour.data.length; i += 4) if (colour.data[i] - 100 !== colour.data[i + 1] - 150) differs += 1;
    expect(differs).toBeGreaterThan(100);
  });

  it("only touches drawn pixels and never changes alpha", () => {
    const img = flat(8, 8, [0, 0, 0, 0]);
    img.data.set([50, 50, 50, 120], 0);
    const out = addNoise(img, { amount: 100, distribution: "uniform", monochromatic: false, seed: 4 });
    for (let i = 4; i < out.data.length; i += 1) expect(out.data[i]).toBe(0);
    expect(out.data[3]).toBe(120);
  });

  it("scales with the amount: 400 % is far noisier than 12.5 %", () => {
    const img = flat(48, 48, [128, 128, 128, 255]);
    const low = addNoise(img, { amount: 12.5, distribution: "uniform", monochromatic: false, seed: 5 });
    const high = addNoise(img, { amount: 400, distribution: "uniform", monochromatic: false, seed: 5 });
    expect(stddev(high)).toBeGreaterThan(stddev(low) * 5);
  });
});

describe("Median", () => {
  it("removes isolated specks and leaves flat areas alone", () => {
    const img = flat(9, 9, [100, 100, 100, 255]);
    img.data.set([255, 0, 255, 255], (4 * 9 + 4) * 4);
    const out = medianFilter(img, 1);
    expect(px(out, 4, 4)).toEqual([100, 100, 100, 255]);
    expect(px(out, 0, 0)).toEqual([100, 100, 100, 255]);
  });

  it("matches a brute-force round-window median", () => {
    const img = noisy(13, 11, 90, 11);
    const r = 2;
    const out = medianFilter(img, r);
    const rr = (r + 0.5) ** 2;
    for (const [x, y] of [
      [0, 0],
      [6, 5],
      [12, 10],
      [3, 8],
    ]) {
      const vals: number[] = [];
      for (let dy = -r; dy <= r; dy += 1)
        for (let dx = -r; dx <= r; dx += 1) {
          if (dx * dx + dy * dy > rr) continue;
          const xx = x + dx;
          const yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height) continue;
          vals.push(img.data[(yy * img.width + xx) * 4]);
        }
      vals.sort((a, b) => a - b);
      expect(out.data[(y * img.width + x) * 4]).toBe(vals[(vals.length - 1) >> 1]);
    }
  });

  it("ignores see-through pixels for colour, so edges don't darken", () => {
    const img = flat(5, 5, [0, 0, 0, 0]);
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 3; x += 1) img.data.set([200, 40, 40, 255], (y * 5 + x) * 4);
    const out = medianFilter(img, 2);
    // At the edge of the drawn area, colour comes only from drawn neighbours.
    expect(px(out, 2, 2).slice(0, 3)).toEqual([200, 40, 40]);
  });
});

describe("Dust & Scratches", () => {
  it("replaces only pixels further than the threshold from their median", () => {
    const img = flat(9, 9, [100, 100, 100, 255]);
    img.data.set([110, 110, 110, 255], (2 * 9 + 2) * 4); // texture: 10 levels off
    img.data.set([250, 250, 250, 255], (6 * 9 + 6) * 4); // dust: 150 levels off
    const out = dustAndScratches(img, 1, 20);
    expect(px(out, 2, 2)).toEqual([110, 110, 110, 255]);
    expect(px(out, 6, 6)).toEqual([100, 100, 100, 255]);
  });

  it("with threshold 0 is the same as Median", () => {
    const img = noisy(12, 12, 60, 21);
    expect(Array.from(dustAndScratches(img, 2, 0).data)).toEqual(Array.from(medianFilter(img, 2).data));
  });
});

describe("Despeckle", () => {
  it("smooths noise in flat areas but keeps a hard edge", () => {
    const img = noisy(24, 24, 12, 31);
    // A strong vertical edge down the middle.
    for (let y = 0; y < 24; y += 1) for (let x = 12; x < 24; x += 1) img.data.set([255, 255, 255, 255], (y * 24 + x) * 4);
    const out = despeckle(img);
    const left = (p: Pixels) => stddev({ width: 10, height: 24, data: new Uint8ClampedArray(24 * 10 * 4).map((_, i) => p.data[(Math.floor(i / 40) * 24 + Math.floor((i % 40) / 4)) * 4 + (i % 4)]) });
    expect(left(out)).toBeLessThan(left(img));
    expect(px(out, 20, 10)).toEqual([255, 255, 255, 255]);
    expect(out.data[(10 * 24 + 13) * 4]).toBeGreaterThan(230);
  });
});

describe("Reduce Noise", () => {
  it("lowers noise, more with more strength", () => {
    const img = noisy(32, 32, 30, 41);
    const base = { preserveDetails: 0, reduceColorNoise: 0, sharpenDetails: 0, removeJpegArtifact: false };
    const soft = reduceNoise(img, { ...base, strength: 3 });
    const strong = reduceNoise(img, { ...base, strength: 10 });
    expect(lumaDev(soft)).toBeLessThan(lumaDev(img));
    expect(lumaDev(strong)).toBeLessThan(lumaDev(soft));
  });

  it("Preserve Details keeps more of the detail", () => {
    const img = noisy(32, 32, 30, 43);
    const base = { strength: 8, reduceColorNoise: 0, sharpenDetails: 0, removeJpegArtifact: false };
    expect(lumaDev(reduceNoise(img, { ...base, preserveDetails: 100 }))).toBeGreaterThan(lumaDev(reduceNoise(img, { ...base, preserveDetails: 0 })));
  });

  it("Reduce Color Noise evens out colour without flattening brightness", () => {
    const img = noisy(32, 32, 40, 47);
    const base = { strength: 0, preserveDetails: 60, sharpenDetails: 0, removeJpegArtifact: false };
    const out = reduceNoise(img, { ...base, reduceColorNoise: 100 });
    const chroma = (p: Pixels) => {
      let s = 0;
      for (let i = 0; i < p.width * p.height; i += 1) s += Math.abs(p.data[i * 4] - p.data[i * 4 + 2]);
      return s;
    };
    expect(chroma(out)).toBeLessThan(chroma(img) * 0.6);
  });

  it("Per Channel smooths just that channel", () => {
    const img = noisy(32, 32, 30, 53);
    const zero = { strength: 0, preserveDetails: 0 };
    const out = reduceNoise(img, {
      strength: 0,
      preserveDetails: 0,
      reduceColorNoise: 0,
      sharpenDetails: 0,
      removeJpegArtifact: false,
      perChannel: { red: zero, green: zero, blue: { strength: 10, preserveDetails: 0 } },
    });
    expect(stddev(out, 2)).toBeLessThan(stddev(img, 2) * 0.7);
    // Red goes through YCbCr and back, so allow rounding.
    expect(Math.abs(stddev(out, 0) - stddev(img, 0))).toBeLessThan(stddev(img, 0) * 0.35);
  });

  it("Sharpen Details raises edge contrast", () => {
    const img = flat(16, 16, [80, 80, 80, 255]);
    for (let y = 0; y < 16; y += 1) for (let x = 8; x < 16; x += 1) img.data.set([170, 170, 170, 255], (y * 16 + x) * 4);
    const out = reduceNoise(img, { strength: 0, preserveDetails: 60, reduceColorNoise: 0, sharpenDetails: 100, removeJpegArtifact: false });
    expect(px(out, 7, 8)[0]).toBeLessThan(80);
    expect(px(out, 8, 8)[0]).toBeGreaterThan(170);
  });

  it("Remove JPEG Artifact softens 8 × 8 block steps", () => {
    const img = flat(16, 8, [100, 100, 100, 255]);
    for (let y = 0; y < 8; y += 1) for (let x = 8; x < 16; x += 1) img.data.set([112, 112, 112, 255], (y * 16 + x) * 4);
    const out = reduceNoise(img, { strength: 0, preserveDetails: 60, reduceColorNoise: 0, sharpenDetails: 0, removeJpegArtifact: true });
    expect(px(out, 8, 4)[0] - px(out, 7, 4)[0]).toBeLessThan(12);
  });
});

describe("Blending and the filter stack", () => {
  const base = flat(2, 1, [200, 100, 50, 255]);
  const top = flat(2, 1, [100, 100, 100, 255]);

  it("blends in the filter's mode at its opacity", () => {
    expect(px(blendPixels(base, top, "normal", 50), 0, 0)).toEqual([150, 100, 75, 255]);
    expect(px(blendPixels(base, top, "multiply", 100), 0, 0)).toEqual([78, 39, 20, 255]);
    expect(px(blendPixels(base, top, "screen", 100), 0, 0)[0]).toBe(Math.round((200 / 255 + 100 / 255 - (200 / 255) * (100 / 255)) * 255));
    expect(px(blendPixels(base, top, "difference", 100), 0, 0)).toEqual([100, 0, 50, 255]);
  });

  it("Dissolve picks whole pixels, never a mix", () => {
    const b = flat(40, 40, [0, 0, 0, 255]);
    const t = flat(40, 40, [255, 255, 255, 255]);
    const out = blendPixels(b, t, "dissolve", 50);
    let white = 0;
    for (let i = 0; i < out.data.length; i += 4) {
      expect([0, 255]).toContain(out.data[i]);
      if (out.data[i] === 255) white += 1;
    }
    expect(white).toBeGreaterThan(600);
    expect(white).toBeLessThan(1000);
  });

  it("the filter mask shows the filtered result only where it is white", () => {
    const original = flat(2, 1, [0, 0, 0, 255]);
    const filtered = flat(2, 1, [200, 200, 200, 255]);
    const out = maskMix(original, filtered, new Uint8ClampedArray([255, 0]));
    expect(px(out, 0, 0)).toEqual([200, 200, 200, 255]);
    expect(px(out, 1, 0)).toEqual([0, 0, 0, 255]);
  });

  it("runs filters bottom to top, each blended onto the one before", () => {
    const img = flat(4, 4, [128, 128, 128, 255]);
    const noise = { settings: { kind: "addNoise" as const, amount: 50, distribution: "uniform" as const, monochromatic: true, seed: 2 }, blendMode: "normal" as const, opacity: 100 };
    const median = { settings: { kind: "median" as const, radius: 1 }, blendMode: "normal" as const, opacity: 100 };
    const both = applyFilterStack(img, [noise, median]);
    expect(Array.from(both.data)).toEqual(Array.from(medianFilter(addNoise(img, noise.settings), 1).data));
    // At 0 % opacity a filter does nothing.
    expect(Array.from(applyFilterStack(img, [{ ...noise, opacity: 0 }]).data)).toEqual(Array.from(img.data));
  });

  it("scales radii to the layer's resolution", () => {
    const img = noisy(20, 20, 80, 61);
    expect(Array.from(applyFilter(img, { kind: "median", radius: 2 }, 2).data)).toEqual(Array.from(medianFilter(img, 4).data));
  });
});

describe("The catalogue", () => {
  it("lists every Photoshop Noise filter with its factory settings", () => {
    expect(FILTER_DEFS.filter((d) => d.group === "noise").map((d) => d.label)).toEqual(["Add Noise", "Despeckle", "Dust & Scratches", "Median", "Reduce Noise"]);
    expect(defaultSettings("addNoise")).toMatchObject({ amount: 12.5, distribution: "uniform", monochromatic: false });
    expect(defaultSettings("dustScratches")).toEqual({ kind: "dustScratches", radius: 1, threshold: 0 });
    expect(defaultSettings("median")).toEqual({ kind: "median", radius: 1 });
    expect(defaultSettings("reduceNoise")).toEqual({
      kind: "reduceNoise",
      strength: 6,
      preserveDetails: 60,
      reduceColorNoise: 45,
      sharpenDetails: 25,
      removeJpegArtifact: false,
    });
    expect(settingsSummary({ kind: "addNoise", amount: 10, distribution: "gaussian", monochromatic: true, seed: 1 })).toBe("10 % · Gaussian · Monochromatic");
  });
});
