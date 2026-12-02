import { describe, expect, it } from "vitest";
import type { FilterKind, FilterSettings } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import { displace, encodeDisplaceMap, isDisplaceMapImage, pinch, polarCoordinates, ripple, rippleReach, shear, shearCurve, shearPoints, spherize, twirl, wave, zigzag } from "./distort";
import type { WaveOptions } from "./distort";
import { defaultSettings, FILTER_DEFS, FILTER_GROUPS, filterReach, settingsSummary } from "./index";
import { applyFilter } from "./stack";

type Rgba = [number, number, number, number];

const flat = (w: number, h: number, rgba: Rgba): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};

const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
const put = (img: Pixels, x: number, y: number, rgba: Rgba) => img.data.set(rgba, (y * img.width + x) * 4);

/** Red rises left to right, green top to bottom: every pixel says where it came from. */
const ramp = (w: number, h: number): Pixels => {
  const img = flat(w, h, [0, 0, 0, 255]);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) put(img, x, y, [Math.round((x * 255) / (w - 1)), Math.round((y * 255) / (h - 1)), 0, 255]);
  return img;
};

const random = (w: number, h: number, seed = 5): Pixels => {
  const r = prng(seed);
  const img = flat(w, h, [0, 0, 0, 255]);
  for (let i = 0; i < w * h * 4; i += 1) if (i % 4 !== 3) img.data[i] = Math.floor(r() * 256);
  return img;
};

const same = (a: Pixels, b: Pixels) => expect(Array.from(a.data)).toEqual(Array.from(b.data));
const differs = (a: Pixels, b: Pixels) => expect(Array.from(a.data)).not.toEqual(Array.from(b.data));

/** A picture with a transparent margin of `pad` px round it. */
const padded = (img: Pixels, pad: number): Pixels => {
  const out = flat(img.width + 2 * pad, img.height + 2 * pad, [0, 0, 0, 0]);
  for (let y = 0; y < img.height; y += 1) for (let x = 0; x < img.width; x += 1) put(out, x + pad, y + pad, px(img, x, y) as Rgba);
  return out;
};

const inner = (img: Pixels, pad: number): Pixels => {
  const out = flat(img.width - 2 * pad, img.height - 2 * pad, [0, 0, 0, 0]);
  for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) put(out, x, y, px(img, x + pad, y + pad) as Rgba);
  return out;
};

const DISTORT: FilterKind[] = ["displace", "pinch", "polarCoordinates", "ripple", "shear", "spherize", "twirl", "wave", "zigzag"];

describe("Pinch", () => {
  it("at zero changes nothing, and never changes its source", () => {
    const img = random(20, 16);
    const before = Array.from(img.data);
    same(pinch(img, 0), img);
    pinch(img, 80);
    expect(Array.from(img.data)).toEqual(before);
  });

  it("squeezes towards the centre, and pushes out below zero", () => {
    const img = ramp(41, 41);
    // Left of the centre, a squeeze shows what lay further out (less red); a push, what lay nearer.
    expect(pinch(img, 100).data[(20 * 41 + 12) * 4]).toBeLessThan(img.data[(20 * 41 + 12) * 4] - 8);
    expect(pinch(img, -100).data[(20 * 41 + 12) * 4]).toBeGreaterThan(img.data[(20 * 41 + 12) * 4] + 8);
  });

  it("leaves the corners, outside the ellipse, alone", () => {
    const img = random(30, 20);
    const out = pinch(img, 100);
    for (const [x, y] of [[0, 0], [29, 0], [0, 19], [29, 19], [1, 1]]) expect(px(out, x, y)).toEqual(px(img, x, y));
    differs(out, img);
  });
});

describe("Spherize", () => {
  it("magnifies the middle; below zero shrinks it", () => {
    const img = ramp(41, 41);
    const at = (out: Pixels) => out.data[(20 * 41 + 26) * 4];
    // Right of the centre a bulge shows what was nearer the centre (less red).
    expect(at(spherize(img, 100))).toBeLessThan(at(img) - 8);
    expect(at(spherize(img, -100))).toBeGreaterThan(at(img) + 8);
    same(spherize(img, 0), img);
  });

  it("Horizontal only bends across and never down", () => {
    const img = ramp(41, 31);
    const out = spherize(img, 100, "horizontal");
    // Green — the row — is untouched everywhere; red is not.
    for (let i = 0; i < img.data.length; i += 4) expect(out.data[i + 1]).toBe(img.data[i + 1]);
    differs(out, img);
    const down = spherize(img, 100, "vertical");
    for (let i = 0; i < img.data.length; i += 4) expect(down.data[i]).toBe(img.data[i]);
    differs(down, img);
  });
});

describe("Twirl", () => {
  it("turns the middle clockwise and leaves the rim", () => {
    const img = flat(41, 41, [0, 0, 0, 255]);
    // A white bar from the centre to the right.
    for (let x = 21; x < 40; x += 1) for (let y = 19; y <= 21; y += 1) put(img, x, y, [255, 255, 255, 255]);
    const out = twirl(img, 90);
    // A fifth of the way out it has turned most of the 90°: it points down and to the right.
    expect(px(out, 22, 23)[0]).toBeGreaterThan(128);
    expect(px(out, 22, 17)[0]).toBeLessThan(64);
    expect(px(out, 25, 20)[0]).toBeLessThan(64);
    // Near the rim it is where it was.
    expect(px(out, 38, 20)[0]).toBeGreaterThan(200);
    const back = twirl(img, -90);
    expect(px(back, 22, 17)[0]).toBeGreaterThan(128);
    expect(px(back, 22, 23)[0]).toBeLessThan(64);
    for (const [x, y] of [[0, 0], [40, 40], [40, 0]]) expect(px(out, x, y)).toEqual(px(img, x, y));
  });
});

describe("ZigZag", () => {
  it("does nothing without an amount or ridges", () => {
    const img = random(24, 24);
    same(zigzag(img, 0, 5), img);
    same(zigzag(img, 50, 0), img);
  });

  it("moves the picture three ways, inside the ellipse only", () => {
    const img = ramp(61, 61);
    const around = zigzag(img, 100, 4, "aroundCenter");
    const out = zigzag(img, 100, 4, "outFromCenter");
    const pond = zigzag(img, 100, 4, "pondRipples");
    differs(around, img);
    differs(out, around);
    differs(pond, out);
    for (const o of [around, out, pond]) for (const [x, y] of [[0, 0], [60, 60], [0, 60]]) expect(px(o, x, y)).toEqual(px(img, x, y));
    // Out From Center moves along the line through the centre: on the middle row, rows don't mix.
    for (let x = 0; x < 61; x += 1) expect(px(out, x, 30)[1]).toBe(px(img, x, 30)[1]);
    // Pond Ripples moves across and down by the same amount.
    const j = (20 * 61 + 30) * 4;
    expect(pond.data[j] - img.data[j]).toBe(pond.data[j + 1] - img.data[j + 1]);
  });
});

describe("Polar Coordinates", () => {
  it("wraps the top edge to the centre and the bottom edge to the rim", () => {
    const img = ramp(64, 64);
    const out = polarCoordinates(img, "rectangularToPolar");
    // Green is the row of the source: none at the centre, all of it in the corners.
    expect(px(out, 32, 32)[1]).toBeLessThan(12);
    expect(px(out, 0, 0)[1]).toBe(255);
    expect(px(out, 32, 2)[1]).toBeGreaterThan(230);
    // Left to right runs clockwise from straight up: a quarter of the way is due right.
    expect(Math.abs(px(out, 60, 32)[0] - 64)).toBeLessThan(10);
    expect(Math.abs(px(out, 32, 60)[0] - 128)).toBeLessThan(10);
    expect(Math.abs(px(out, 4, 32)[0] - 191)).toBeLessThan(10);
  });

  it("Polar to Rectangular undoes it", () => {
    const img = flat(96, 96, [0, 0, 0, 255]);
    // Something smooth, and the same at the left and right edges so the seam is no edge.
    for (let y = 0; y < 96; y += 1) for (let x = 0; x < 96; x += 1) put(img, x, y, [Math.round(128 + 100 * Math.sin((x / 96) * 2 * Math.PI)), Math.round((y * 255) / 95), 60, 255]);
    const back = polarCoordinates(polarCoordinates(img, "rectangularToPolar"), "polarToRectangular");
    let worst = 0;
    for (let y = 8; y < 88; y += 1) for (let x = 0; x < 96; x += 1) for (let c = 0; c < 3; c += 1) worst = Math.max(worst, Math.abs(px(back, x, y)[c] - px(img, x, y)[c]));
    expect(worst).toBeLessThan(16);
  });
});

describe("Ripple", () => {
  it("slides rows and columns by a wave, further with more Amount and a larger Size", () => {
    expect(rippleReach(100, "medium")).toBe(2);
    expect(rippleReach(-300, "large")).toBe(12);
    expect(rippleReach(100, "small")).toBeLessThan(rippleReach(100, "medium"));
    const img = ramp(64, 64);
    same(ripple(img, 0), img);
    const out = ripple(img, 400, "medium");
    // A quarter of a wavelength (16 px) down, rows have slid the full 8 px.
    const shift = (y: number) => ((px(out, 32, y)[0] - px(img, 32, y)[0]) * 63) / 255;
    expect(Math.abs(shift(4) - 8)).toBeLessThan(1);
    expect(Math.abs(shift(12) + 8)).toBeLessThan(1);
    // Half a wavelength down it passes through nothing, between rows 7 and 8.
    expect(shift(7)).toBeGreaterThan(0);
    expect(shift(8)).toBeLessThan(0);
    expect(Math.abs(shift(7)) + Math.abs(shift(8))).toBeLessThan(4);
  });

  it("covers the same distance on paper whatever the layer's resolution", () => {
    const img = ramp(64, 64);
    // At 2 buffer px per px the wave is twice as long and twice as high.
    const out = ripple(img, 200, "medium", 2);
    const shift = (y: number) => ((px(out, 32, y)[0] - px(img, 32, y)[0]) * 63) / 255;
    expect(Math.abs(shift(8) - 8)).toBeLessThan(1);
    expect(Math.abs(shift(16))).toBeLessThan(2);
  });

  it("ripples the layer's edge into the margin, and leaves dips behind", () => {
    const img = padded(flat(40, 40, [200, 50, 50, 255]), 8);
    const out = ripple(img, 400, "medium", 1, 8);
    let spilled = 0;
    let dipped = 0;
    for (let y = 8; y < 48; y += 1) {
      if (px(out, 5, y)[3] > 200) spilled += 1;
      if (px(out, 10, y)[3] < 50) dipped += 1;
    }
    expect(spilled).toBeGreaterThan(3);
    expect(dipped).toBeGreaterThan(3);
    // Colour doesn't darken where it meets nothing.
    for (let i = 0; i < out.data.length; i += 4) if (out.data[i + 3] > 0) expect(out.data[i]).toBe(200);
    expect(filterReach({ kind: "ripple", amount: 400, size: "medium" }, 1, 40, 40)).toBe(8);
    expect(filterReach({ kind: "ripple", amount: 400, size: "medium" }, 2, 40, 40)).toBe(16);
  });
});

describe("Shear", () => {
  it("puts a curve in order: sorted, within range, an end at the top and the bottom", () => {
    expect(shearPoints([])).toEqual([[0, 0], [0, 1]]);
    expect(shearPoints([[0.5, 0.6], [-3, 0.2]])).toEqual([[-1, 0], [-1, 0.2], [0.5, 0.6], [0.5, 1]]);
    expect(shearPoints([[0.2, 0], [0.3, 0.005], [0.4, 0.5], [0.9, 0.505], [0, 1]])).toEqual([[0.2, 0], [0.4, 0.5], [0, 1]]);
    expect(shearPoints(Array.from({ length: 60 }, (_, i): [number, number] => [0, i / 59])).length).toBe(18);
    expect(shearPoints([[Number.NaN, 0.5]])).toEqual([[0, 0], [0, 1]]);
  });

  it("draws a straight line through two points and a smooth curve through more", () => {
    const line = shearCurve([[-1, 0], [1, 1]], 4);
    expect(Array.from(line).map((v) => Math.round(v * 100) / 100)).toEqual([-0.75, -0.25, 0.25, 0.75]);
    const bow = shearCurve([[0, 0], [0.6, 0.5], [0, 1]], 101);
    expect(bow[50]).toBeCloseTo(0.6, 2);
    expect(bow[0]).toBeLessThan(0.05);
    expect(bow[25]).toBeGreaterThan(0.2);
    expect(bow[25]).toBeLessThan(0.6);
    expect(Math.max(...bow)).toBeLessThanOrEqual(1);
  });

  it("slides rows along it, wrapping round or repeating the edge", () => {
    const img = random(20, 10, 3);
    same(shear(img, [[0, 0], [0, 1]]), img);
    // Every row half the width to the right.
    const wrapped = shear(img, [[1, 0], [1, 1]], "wrap");
    for (let x = 0; x < 20; x += 1) expect(px(wrapped, x, 4)).toEqual(px(img, (x + 10) % 20, 4));
    const repeated = shear(img, [[1, 0], [1, 1]], "repeat");
    for (let x = 0; x < 10; x += 1) expect(px(repeated, x, 4)).toEqual(px(img, 0, 4));
    for (let x = 10; x < 20; x += 1) expect(px(repeated, x, 4)).toEqual(px(img, x - 10, 4));
    // A slant: the top goes left, the bottom right, the middle hardly at all.
    const slant = shear(ramp(41, 41), [[-0.5, 0], [0.5, 1]], "repeat");
    expect(px(slant, 20, 0)[0]).toBeGreaterThan(px(ramp(41, 41), 20, 0)[0] + 40);
    expect(px(slant, 20, 40)[0]).toBeLessThan(px(ramp(41, 41), 20, 40)[0] - 40);
    expect(Math.abs(px(slant, 20, 20)[0] - px(ramp(41, 41), 20, 20)[0])).toBeLessThan(3);
  });
});

describe("Wave", () => {
  const base: WaveOptions = {
    generators: 1,
    wavelengthMin: 16,
    wavelengthMax: 16,
    amplitudeMin: 4,
    amplitudeMax: 4,
    scaleH: 100,
    scaleV: 0,
    type: "square",
    undefinedAreas: "wrap",
    seed: 9,
  };

  it("is the same for a seed and another picture for another", () => {
    const img = random(48, 48);
    const o = { ...base, generators: 5, wavelengthMax: 60, amplitudeMax: 12, scaleV: 100, type: "sine" as const };
    same(wave(img, o), wave(img, o));
    differs(wave(img, o), wave(img, { ...o, seed: 10 }));
    differs(wave(img, o), img);
  });

  it("a square wave moves rows by exactly the amplitude, one way or the other", () => {
    const img = random(32, 32, 8);
    const out = wave(img, base);
    for (let y = 0; y < 32; y += 1) {
      const right = px(out, 10, y).join() === px(img, (10 + 4) % 32, y).join();
      const left = px(out, 10, y).join() === px(img, (10 - 4 + 32) % 32, y).join();
      expect(right || left).toBe(true);
    }
  });

  it("Scale turns a direction off; lengths follow the layer's resolution", () => {
    const img = ramp(48, 48);
    same(wave(img, { ...base, scaleH: 0, scaleV: 0 }), img);
    const across = wave(img, { ...base, type: "sine" });
    // Only across: green, the row, never changes.
    for (let i = 0; i < img.data.length; i += 4) expect(across.data[i + 1]).toBe(img.data[i + 1]);
    const down = wave(img, { ...base, type: "sine", scaleH: 0, scaleV: 100 });
    for (let i = 0; i < img.data.length; i += 4) expect(down.data[i]).toBe(img.data[i]);
    differs(down, img);
    const big = random(32, 32, 8);
    const out = wave(big, { ...base, scale: 2 });
    for (let y = 0; y < 32; y += 1) {
      const moved = [8, -8].some((d) => px(out, 10, y).join() === px(big, (10 + d + 32) % 32, y).join());
      expect(moved).toBe(true);
    }
  });

  it("Repeat Edge Pixels stretches the edge instead of wrapping", () => {
    const img = ramp(32, 32);
    const out = wave(img, { ...base, undefinedAreas: "repeat" });
    // Wherever a row went right, its left end is all edge.
    for (let y = 0; y < 32; y += 1) {
      const reds = [0, 1, 2, 3].map((x) => px(out, x, y)[0]);
      expect(reds.every((r) => r === 0) || reds[0] > 0).toBe(true);
    }
  });
});

describe("Displace", () => {
  /** A map of one colour, as loaded from a file. */
  const mapOf = (rgba: Rgba, w = 8, h = 8) => encodeDisplaceMap(flat(w, h, rgba), "map.png");
  const base = { horizontalScale: 100, verticalScale: 100, mapMode: "stretch" as const, undefinedAreas: "wrap" as const, map: "image" as const };

  it("keeps a loaded map small, red and green only", () => {
    const big = encodeDisplaceMap(flat(400, 200, [10, 250, 99, 255]), "big.png");
    expect(big).toMatchObject({ name: "big.png", width: 400, height: 200, cols: 128, rows: 64 });
    expect(atob(big.data).length).toBe(128 * 64 * 2);
    expect(atob(big.data).charCodeAt(0)).toBe(10);
    expect(atob(big.data).charCodeAt(1)).toBe(250);
    expect(isDisplaceMapImage(big)).toBe(true);
    expect(isDisplaceMapImage({ ...big, cols: 100 })).toBe(false);
    expect(isDisplaceMapImage({ ...big, data: "not base64!" })).toBe(false);
    // See-through counts as middle grey.
    expect(atob(mapOf([255, 0, 0, 0]).data).charCodeAt(0)).toBe(128);
  });

  it("middle grey moves nothing; lighter pulls up and left, darker down and right", () => {
    const img = random(32, 32, 4);
    same(displace(img, { ...base, image: mapOf([128, 128, 128, 255]) }), img);
    // 132 is 4 lighter: at 100 % the picture comes from 4 px right and 4 px down — it moves up and left.
    const lighter = displace(img, { ...base, image: mapOf([132, 132, 0, 255]) });
    expect(px(lighter, 5, 6)).toEqual(px(img, 9, 10));
    const darker = displace(img, { ...base, image: mapOf([125, 128, 0, 255]) });
    expect(px(darker, 9, 6)).toEqual(px(img, 6, 6));
    // Red is across, green is down, and each has its own scale.
    const across = displace(img, { ...base, verticalScale: 0, image: mapOf([132, 255, 0, 255]) });
    expect(px(across, 5, 6)).toEqual(px(img, 9, 6));
    const half = displace(img, { ...base, horizontalScale: 50, verticalScale: -50, image: mapOf([132, 132, 0, 255]) });
    expect(px(half, 5, 6)).toEqual(px(img, 7, 4));
    same(displace(img, { ...base, horizontalScale: 0, verticalScale: 0, image: mapOf([255, 0, 0, 255]) }), img);
  });

  it("wraps round or repeats the edge, and follows the layer's resolution", () => {
    const img = random(16, 16, 6);
    const image = mapOf([132, 128, 0, 255]);
    expect(px(displace(img, { ...base, image }), 14, 3)).toEqual(px(img, 2, 3));
    expect(px(displace(img, { ...base, image, undefinedAreas: "repeat" }), 14, 3)).toEqual(px(img, 15, 3));
    expect(px(displace(img, { ...base, image, scale: 2 }), 4, 3)).toEqual(px(img, 12, 3));
  });

  it("stretches the map over the layer or tiles it at its own size", () => {
    // Left half moves, right half doesn't.
    const two = flat(8, 8, [128, 128, 0, 255]);
    for (let y = 0; y < 8; y += 1) for (let x = 0; x < 4; x += 1) put(two, x, y, [136, 128, 0, 255]);
    const image = encodeDisplaceMap(two, "two.png");
    const img = ramp(64, 64);
    const moved = (out: Pixels, x: number) => px(out, x, 20)[0] !== px(img, x, 20)[0];
    const stretched = displace(img, { ...base, image });
    expect([8, 24, 40, 56].map((x) => moved(stretched, x))).toEqual([true, true, false, false]);
    // Tiled, the 8 px map repeats: 2 moved, 2 not, across the layer.
    const tiled = displace(img, { ...base, image, mapMode: "tile" });
    expect([2, 6, 10, 14, 34, 38].map((x) => moved(tiled, x))).toEqual([true, false, true, false, true, false]);
  });

  it("has built-in maps, each its own picture, the same every time", () => {
    const img = ramp(64, 64);
    const o = { ...base, horizontalScale: 20, verticalScale: 20 };
    const clouds = displace(img, { ...o, map: "clouds" });
    differs(clouds, img);
    same(clouds, displace(img, { ...o, map: "clouds" }));
    differs(clouds, displace(img, { ...o, map: "blocks" }));
    // Streaks slide rows sideways only.
    const streaks = displace(img, { ...o, map: "streaks" });
    differs(streaks, img);
    for (let i = 0; i < img.data.length; i += 4) expect(streaks.data[i + 1]).toBe(img.data[i + 1]);
    // A map that is missing falls back to one that is there.
    same(displace(img, { ...o, map: "image" }), clouds);
  });
});

describe("the Distort filters in the catalogue", () => {
  it("are a group of nine, in Photoshop's order", () => {
    expect(FILTER_GROUPS.map((g) => g.label)).toEqual(["Blur", "Distort", "Noise", "Other"]);
    expect(FILTER_DEFS.filter((d) => d.group === "distort").map((d) => d.label)).toEqual([
      "Displace",
      "Pinch",
      "Polar Coordinates",
      "Ripple",
      "Shear",
      "Spherize",
      "Twirl",
      "Wave",
      "ZigZag",
    ]);
    expect(FILTER_DEFS.filter((d) => d.group === "distort").map((d) => d.kind)).toEqual(DISTORT);
  });

  it("start from Photoshop's settings, and say what they are set to", () => {
    expect(defaultSettings("pinch")).toEqual({ kind: "pinch", amount: 50 });
    expect(defaultSettings("twirl")).toEqual({ kind: "twirl", angle: 50 });
    expect(defaultSettings("zigzag")).toEqual({ kind: "zigzag", amount: 10, ridges: 5, style: "pondRipples" });
    expect(defaultSettings("wave")).toMatchObject({ generators: 5, wavelengthMin: 10, wavelengthMax: 120, amplitudeMin: 5, amplitudeMax: 35, type: "sine" });
    expect(settingsSummary(defaultSettings("pinch"))).toBe("Amount 50 %");
    expect(settingsSummary(defaultSettings("polarCoordinates"))).toBe("Rectangular to Polar");
    expect(settingsSummary(defaultSettings("ripple"))).toBe("Amount 100 % · Medium");
    expect(settingsSummary(defaultSettings("shear"))).toBe("2 points · Wrap Around");
    expect(settingsSummary({ kind: "spherize", amount: -40, mode: "vertical" })).toBe("Amount -40 % · Vertical only");
    expect(settingsSummary(defaultSettings("twirl"))).toBe("Angle 50°");
    expect(settingsSummary(defaultSettings("zigzag"))).toBe("Amount 10 · Ridges 5 · Pond Ripples");
    expect(settingsSummary(defaultSettings("displace"))).toBe("10 % across · 10 % down · Clouds · Stretch To Fit");
    expect(settingsSummary(defaultSettings("wave"))).toContain("5 generators · Sine");
  });

  it("run from the stack, and bend the layer itself, not the margin round it", () => {
    const img = random(40, 30, 12);
    const settings: FilterSettings[] = [
      { kind: "displace", horizontalScale: 30, verticalScale: 30, mapMode: "tile", undefinedAreas: "wrap", map: "clouds" },
      { kind: "pinch", amount: 60 },
      { kind: "polarCoordinates", mode: "rectangularToPolar" },
      { kind: "polarCoordinates", mode: "polarToRectangular" },
      { kind: "shear", points: [[-0.4, 0], [0.3, 0.5], [-0.2, 1]], undefinedAreas: "wrap" },
      { kind: "spherize", amount: 80, mode: "normal" },
      { kind: "twirl", angle: 120 },
      { kind: "wave", generators: 3, wavelengthMin: 8, wavelengthMax: 30, amplitudeMin: 2, amplitudeMax: 6, scaleH: 100, scaleV: 100, type: "triangle", undefinedAreas: "repeat", seed: 4 },
      { kind: "zigzag", amount: 60, ridges: 3, style: "aroundCenter" },
    ];
    for (const s of settings) {
      const plain = applyFilter(img, s);
      differs(plain, img);
      expect(plain.width).toBe(40);
      expect(plain.height).toBe(30);
      // With a margin, the layer comes out the same and the margin stays empty.
      const wide = applyFilter(padded(img, 6), s, 1, { pad: 6 });
      same(inner(wide, 6), plain);
      expect(px(wide, 2, 2)).toEqual([0, 0, 0, 0]);
      expect(px(wide, 49, 39)).toEqual([0, 0, 0, 0]);
      expect(filterReach(s, 1, 40, 30)).toBe(0);
    }
  });
});
