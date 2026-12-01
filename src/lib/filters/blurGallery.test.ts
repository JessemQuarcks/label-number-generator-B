import { describe, expect, it } from "vitest";
import type { BlurGallerySettings, FilterSettings } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import {
  blurGallery,
  blurGalleryWithMask,
  defaultBlurGallery,
  galleryFrame,
  galleryLabel,
  irisShape,
  lensLevels,
  newFieldPin,
  newIrisPin,
  newPath,
  newSpinPin,
  newTiltShiftPin,
  pathPolyline,
  tiltAmount,
  withNewPin,
} from "./blurGallery";
import { defaultSettings, filterReach, settingsSummary, stackBleed } from "./index";
import { applyFilter, applyFilterStack } from "./stack";
import { padPixels } from "./blur";

const make = (W: number, H: number, fn: (x: number, y: number) => [number, number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) data.set(fn(x, y), (y * W + x) * 4);
  return { width: W, height: H, data };
};
const noisy = (W: number, H: number, seed = 7) => {
  const r = prng(seed);
  return make(W, H, () => {
    const v = Math.round(r() * 255);
    return [v, 255 - v, (v * 3) % 256, 255];
  });
};
const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
/** Spread of the red channel over a box: blurring lowers it. */
const spread = (img: Pixels, x0: number, y0: number, x1: number, y1: number) => {
  const v: number[] = [];
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) v.push(img.data[(y * img.width + x) * 4]);
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};
const g = (patch: Partial<BlurGallerySettings>): BlurGallerySettings => ({ ...defaultBlurGallery(5), ...patch });

describe("Blur Gallery — Field Blur", () => {
  it("does nothing with no pins, or with every tool switched off", () => {
    const img = noisy(20, 20);
    expect(Array.from(blurGallery(img, defaultBlurGallery()).data)).toEqual(Array.from(img.data));
    const off = g({ field: [newFieldPin()], enabled: { field: false, iris: true, tiltShift: true, path: true, spin: true } });
    expect(Array.from(blurGallery(img, off).data)).toEqual(Array.from(img.data));
  });

  it("blurs evenly with one pin, and not at all at 0 px", () => {
    const img = noisy(40, 40);
    expect(Array.from(blurGallery(img, g({ field: [newFieldPin(undefined, 0)] })).data)).toEqual(Array.from(img.data));
    const out = blurGallery(img, g({ field: [newFieldPin(undefined, 4)] }));
    expect(spread(out, 5, 5, 35, 35)).toBeLessThan(spread(img, 5, 5, 35, 35) * 0.4);
    for (let i = 3; i < out.data.length; i += 4) expect(out.data[i]).toBe(255);
  });

  it("blends between pins: sharp at a 0 px pin, blurred at a strong one", () => {
    const img = noisy(80, 20);
    const s = g({ field: [newFieldPin({ x: 0.05, y: 0.5 }, 0), newFieldPin({ x: 0.95, y: 0.5 }, 6)] });
    const out = blurGallery(img, s);
    const left = spread(out, 0, 0, 10, 20) / spread(img, 0, 0, 10, 20);
    const right = spread(out, 70, 0, 80, 20) / spread(img, 70, 0, 80, 20);
    expect(left).toBeGreaterThan(0.7);
    expect(right).toBeLessThan(0.4);
  });

  it("measures blur in document pixels, positions on the layer", () => {
    const img = noisy(30, 30);
    const at = (blur: number) => g({ field: [newFieldPin(undefined, blur)] });
    expect(Array.from(applyFilter(img, at(3), 2).data)).toEqual(Array.from(blurGallery(img, at(6), 1).data));
  });
});

describe("Blur Gallery — Iris Blur", () => {
  it("keeps the iris sharp and blurs outside it", () => {
    const img = noisy(60, 60);
    const pin = { ...newIrisPin(undefined, 6), rx: 0.15, ry: 0.15, feather: 20 };
    const out = blurGallery(img, g({ iris: [pin] }));
    expect(px(out, 30, 30)).toEqual(px(img, 30, 30));
    expect(spread(out, 26, 26, 34, 34)).toBeCloseTo(spread(img, 26, 26, 34, 34), 0);
    expect(spread(out, 0, 0, 12, 12)).toBeLessThan(spread(img, 0, 0, 12, 12) * 0.4);
  });

  it("Focus below 100 % softens the centre too", () => {
    const img = noisy(60, 60);
    const sharp = blurGallery(img, g({ iris: [{ ...newIrisPin(undefined, 6), focus: 100 }] }));
    const soft = blurGallery(img, g({ iris: [{ ...newIrisPin(undefined, 6), focus: 0 }] }));
    expect(spread(soft, 26, 26, 34, 34)).toBeLessThan(spread(sharp, 26, 26, 34, 34) * 0.5);
  });

  it("shapes: feather, roundness and rotation", () => {
    const f = galleryFrame(100, 100, 1);
    const pin = { ...newIrisPin(), rx: 0.3, ry: 0.1, feather: 50 };
    const amt = irisShape(pin, f);
    expect(amt(0, 0)).toBe(0);
    expect(amt(10, 0)).toBe(0); // inside the inner half
    expect(amt(25, 0)).toBeGreaterThan(0);
    expect(amt(25, 0)).toBeLessThan(1);
    expect(amt(31, 0)).toBe(1);
    expect(amt(0, 11)).toBe(1); // the short axis is short
    // Turned a quarter, the axes swap.
    expect(irisShape({ ...pin, rotation: 90 }, f)(0, 25)).toBeCloseTo(amt(25, 0), 5);
    // Round corners: a corner point outside the ellipse is inside the rounded rectangle.
    const corner = [0.27 * 100, 0.09 * 100] as const;
    expect(irisShape({ ...pin, feather: 0 }, f)(...corner)).toBe(1);
    expect(irisShape({ ...pin, feather: 0, roundness: 100 }, f)(...corner)).toBe(0);
  });

  it("keeps every subject sharp with several irises", () => {
    const img = noisy(80, 30);
    const a = { ...newIrisPin({ x: 0.2, y: 0.5 }, 8), rx: 0.08, ry: 0.08 };
    const b = { ...newIrisPin({ x: 0.8, y: 0.5 }, 8), rx: 0.08, ry: 0.08 };
    const out = blurGallery(img, g({ iris: [a, b] }));
    expect(px(out, 16, 15)).toEqual(px(img, 16, 15));
    expect(px(out, 64, 15)).toEqual(px(img, 64, 15));
    expect(spread(out, 36, 0, 44, 30)).toBeLessThan(spread(img, 36, 0, 44, 30) * 0.5);
  });
});

describe("Blur Gallery — Tilt-Shift", () => {
  it("is sharp in the band and blurs away from it", () => {
    const img = noisy(40, 80);
    const out = blurGallery(img, g({ tiltShift: [{ ...newTiltShiftPin(undefined, 6), focus: 0.06, feather: 0.1 }] }));
    expect(spread(out, 0, 38, 40, 42)).toBeCloseTo(spread(img, 0, 38, 40, 42), 0);
    expect(spread(out, 0, 0, 40, 10)).toBeLessThan(spread(img, 0, 0, 40, 10) * 0.4);
    expect(spread(out, 0, 70, 40, 80)).toBeLessThan(spread(img, 0, 70, 40, 80) * 0.4);
  });

  it("turns with its angle", () => {
    const f = galleryFrame(100, 100, 1);
    const pin = { ...newTiltShiftPin(), focus: 0.1, feather: 0.1 };
    expect(tiltAmount(pin, f, 5)).toBe(0);
    expect(tiltAmount(pin, f, 15)).toBeCloseTo(0.5, 5);
    expect(tiltAmount(pin, f, 25)).toBe(1);
    // A vertical band (90°) keeps a column sharp instead.
    const img = noisy(80, 40);
    const out = blurGallery(img, g({ tiltShift: [{ ...pin, angle: 90, blur: 6, focus: 0.05 }] }));
    expect(spread(out, 38, 0, 42, 40)).toBeCloseTo(spread(img, 38, 0, 42, 40), 0);
    expect(spread(out, 0, 0, 10, 40)).toBeLessThan(spread(img, 0, 0, 10, 40) * 0.4);
  });

  it("distorts below the band only, unless symmetric", () => {
    const img = noisy(60, 60);
    const base = { ...newTiltShiftPin(undefined, 5), focus: 0.05, feather: 0.1 };
    const plain = blurGallery(img, g({ tiltShift: [base] }));
    const one = blurGallery(img, g({ tiltShift: [{ ...base, distortion: 80 }] }));
    const both = blurGallery(img, g({ tiltShift: [{ ...base, distortion: 80, symmetric: true }] }));
    const region = (p: Pixels, y0: number, y1: number) => Array.from(p.data.subarray(y0 * 60 * 4, y1 * 60 * 4));
    expect(region(one, 0, 15)).toEqual(region(plain, 0, 15));
    expect(region(one, 50, 60)).not.toEqual(region(plain, 50, 60));
    expect(region(both, 0, 15)).not.toEqual(region(plain, 0, 15));
  });
});

describe("Blur Gallery — Spin Blur", () => {
  it("turns only what is inside the ellipse", () => {
    // Spokes: a spin smears them round.
    const img = make(60, 60, (x, y) => {
      const a = Math.atan2(y - 29.5, x - 29.5);
      const v = Math.sin(a * 8) > 0 ? 255 : 0;
      return [v, v, v, 255];
    });
    const pin = { ...newSpinPin(), rx: 0.3, ry: 0.3, angle: 45, feather: 10 };
    const out = blurGallery(img, g({ spin: [pin] }));
    // Outside the ellipse: untouched.
    expect(px(out, 1, 1)).toEqual(px(img, 1, 1));
    expect(px(out, 58, 58)).toEqual(px(img, 58, 58));
    // Inside: the spokes are smeared towards grey.
    const ring = [];
    for (let k = 0; k < 16; k += 1) ring.push(px(out, Math.round(29.5 + 10 * Math.cos(k)), Math.round(29.5 + 10 * Math.sin(k)))[0]);
    for (const v of ring) expect(v).toBeGreaterThan(40);
    for (const v of ring) expect(v).toBeLessThan(215);
    expect(Array.from(blurGallery(img, g({ spin: [{ ...pin, angle: 0 }] })).data)).toEqual(Array.from(img.data));
  });

  it("strobe leaves separate ghosts, not an even smear", () => {
    const img = make(60, 60, (x, y) => (Math.abs(x - 45) < 2 && Math.abs(y - 30) < 2 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const pin = { ...newSpinPin(), rx: 0.45, ry: 0.45, angle: 120, feather: 0 };
    const even = blurGallery(img, g({ spin: [pin] }));
    const strobe = blurGallery(img, g({ spin: [pin], motion: { strobeStrength: 100, strobeFlashes: 3, strobeDuration: 5 } }));
    expect(Array.from(strobe.data)).not.toEqual(Array.from(even.data));
    const peak = (p: Pixels) => Math.max(...Array.from(p.data.filter((_, i) => i % 4 === 0)));
    // Flashes concentrate the light: brighter ghosts than the even smear.
    expect(peak(strobe)).toBeGreaterThan(peak(even));
  });
});

describe("Blur Gallery — Path Blur", () => {
  const stripes = (vertical: boolean) => make(60, 40, (x, y) => ((vertical ? x : y) % 6 < 3 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
  const across = newPath([
    { x: 0.1, y: 0.5 },
    { x: 0.9, y: 0.5 },
  ]);

  it("smears along the path's direction, not across it", () => {
    const s = g({ paths: [{ ...across, startSpeed: 20, endSpeed: 20 }], path: { speed: 100, taper: 0, centered: true, flash: "basic" } });
    const v = stripes(true);
    const outV = blurGallery(v, s);
    expect(spread(outV, 10, 10, 50, 30)).toBeLessThan(spread(v, 10, 10, 50, 30) * 0.35);
    const h = stripes(false);
    const outH = blurGallery(h, s);
    expect(spread(outH, 10, 10, 50, 30)).toBeGreaterThan(spread(h, 10, 10, 50, 30) * 0.9);
  });

  it("speed 0 and points beyond the curve do nothing; End Point Speed varies along it", () => {
    const v = stripes(true);
    const still = g({ paths: [across], path: { speed: 0, taper: 0, centered: true, flash: "basic" } });
    expect(Array.from(blurGallery(v, still).data)).toEqual(Array.from(v.data));
    const ramp = g({ paths: [{ ...across, startSpeed: 0, endSpeed: 40 }], path: { speed: 100, taper: 0, centered: true, flash: "basic" } });
    const out = blurGallery(v, ramp);
    expect(spread(out, 6, 10, 12, 30)).toBeGreaterThan(spread(out, 48, 10, 54, 30) * 2);
  });

  it("Rear Sync Flash, Taper and Centered each change the trail", () => {
    const dot = make(60, 20, (x, y) => (x >= 28 && x <= 31 && y >= 8 && y <= 11 ? [255, 255, 255, 255] : [0, 0, 0, 255]));
    const base = g({ paths: [{ ...across, startSpeed: 30, endSpeed: 30 }], path: { speed: 100, taper: 0, centered: false, flash: "basic" } });
    const plain = Array.from(blurGallery(dot, base).data);
    for (const path of [
      { ...base.path, flash: "rearSync" as const },
      { ...base.path, taper: 80 },
      { ...base.path, centered: true },
    ]) {
      expect(Array.from(blurGallery(dot, { ...base, path }).data)).not.toEqual(plain);
    }
  });

  it("draws a smooth curve through the points", () => {
    const poly = pathPolyline([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ]);
    expect(poly[0]).toMatchObject({ x: 0, y: 0, s: 0 });
    expect(poly.at(-1)).toMatchObject({ x: 20, y: 0, s: 1 });
    expect(poly.some((p) => p.x === 10 && p.y === 10)).toBe(true);
  });
});

describe("Blur Gallery — Effects and Noise", () => {
  it("Light Bokeh turns highlights into bright discs", () => {
    const img = make(40, 40, (x, y) => (x === 20 && y === 20 ? [255, 255, 255, 255] : [20, 20, 20, 255]));
    const pins = { field: [newFieldPin(undefined, 4)] };
    const flat = blurGallery(img, g(pins));
    const bokeh = blurGallery(img, g({ ...pins, effects: { bokeh: 100, bokehColor: 0, lightLow: 191, lightHigh: 255 } }));
    expect(px(bokeh, 20, 20)[0]).toBeGreaterThan(px(flat, 20, 20)[0] * 1.4);
    // Out of the Light Range: no change.
    const dim = blurGallery(img, g({ ...pins, effects: { bokeh: 100, bokehColor: 0, lightLow: 230, lightHigh: 240 } }));
    expect(px(dim, 20, 20)[0]).toBeLessThanOrEqual(px(flat, 20, 20)[0] + 1);
  });

  it("Bokeh Color keeps highlights' colour", () => {
    const img = make(40, 40, (x, y) => (Math.abs(x - 20) < 2 && Math.abs(y - 20) < 2 ? [255, 210, 120, 255] : [10, 10, 10, 255]));
    const s = g({ field: [newFieldPin(undefined, 3)], effects: { bokeh: 60, bokehColor: 0, lightLow: 150, lightHigh: 255 } });
    const plain = px(blurGallery(img, s), 20, 20);
    const color = px(blurGallery(img, { ...s, effects: { ...s.effects, bokehColor: 100 } }), 20, 20);
    expect(color[0] - color[2]).toBeGreaterThan(plain[0] - plain[2]);
  });

  it("adds grain only where it blurred, the same grain every time", () => {
    const img = make(60, 60, () => [128, 128, 128, 255]);
    const pin = { ...newIrisPin(undefined, 6), rx: 0.15, ry: 0.15 };
    const s = g({ iris: [pin], noise: { type: "gaussian", amount: 60, size: 0, roughness: 50, color: 0, highlights: 100 } });
    const { img: out, mask } = blurGalleryWithMask(img, s);
    expect(px(out, 30, 30)).toEqual([128, 128, 128, 255]);
    expect(mask[30 * 60 + 30]).toBe(0);
    expect(mask[2 * 60 + 2]).toBe(255);
    expect(spread(out, 0, 0, 12, 12)).toBeGreaterThan(5);
    expect(Array.from(blurGallery(img, s).data)).toEqual(Array.from(out.data));
    expect(Array.from(blurGallery(img, { ...s, seed: 99 }).data)).not.toEqual(Array.from(out.data));
    // Monochromatic unless Color is raised.
    const [r, gg, b] = px(out, 3, 3);
    expect(r).toBe(gg);
    expect(gg).toBe(b);
    const coloured = px(blurGallery(img, { ...s, noise: { ...s.noise, color: 100 } }), 3, 3);
    expect(new Set(coloured.slice(0, 3)).size).toBeGreaterThan(1);
  });

  it("keeps see-through pixels from darkening the edge", () => {
    const img = make(40, 40, (x) => (x < 20 ? [255, 0, 0, 255] : [0, 0, 0, 0]));
    const out = blurGallery(img, g({ field: [newFieldPin(undefined, 4)] }));
    const edge = px(out, 21, 20);
    expect(edge[3]).toBeGreaterThan(0);
    expect(edge[3]).toBeLessThan(255);
    expect(edge[0]).toBeGreaterThan(240);
  });
});

describe("Blur Gallery as a filter", () => {
  it("is in the catalogue with defaults, a summary and a reach", () => {
    const d = defaultSettings("blurGallery") as BlurGallerySettings;
    expect(d.kind).toBe("blurGallery");
    expect(galleryLabel(d)).toBe("No blurs");
    const s = withNewPin(withNewPin(withNewPin(d, "iris"), "iris"), "spin");
    expect(settingsSummary(s)).toBe("Iris ×2 · Spin");
    expect(settingsSummary({ ...s, effects: { ...s.effects, bokeh: 30 } })).toBe("Iris ×2 · Spin · Bokeh 30 %");
    expect(filterReach(s, 2, 100, 100)).toBe(30);
    const withPath = withNewPin(d, "path");
    // Centred: half the motion each way, 60 px × 50 %.
    expect(filterReach(withPath, 1, 100, 100)).toBe(15);
    expect(stackBleed([{ settings: s }], 1, 100, 100)).toBe(15);
  });

  it("places pins on the layer, not on the margin around it", () => {
    const img = noisy(40, 40);
    const s = g({ iris: [{ ...newIrisPin({ x: 0.25, y: 0.25 }, 5), rx: 0.1, ry: 0.1 }] });
    const pad = 10;
    const out = applyFilterStack(padPixels(img, pad), [{ settings: s as FilterSettings, blendMode: "normal", opacity: 100 }], null, 1, pad);
    expect(px(out, pad + 10, pad + 10)).toEqual(px(img, 10, 10));
  });

  it("climbs a ladder of radii", () => {
    expect(lensLevels(0.2, false)).toEqual([0]);
    const l = lensLevels(40, false);
    expect(l[0]).toBe(0);
    expect(l[1]).toBe(1);
    expect(l.at(-1)).toBe(40);
    expect(lensLevels(40, true).length).toBeGreaterThan(l.length);
  });
});
