import { describe, expect, it } from "vitest";
import type { CameraRawMask, CameraRawMaskComponent, CameraRawSettings } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import { defaultCameraRaw, defaultLocal, newEye, newHealSpot, newMask, newMaskComponent, rasterFromMask } from "./cameraRaw";
import { autoTone, autoWhiteBalance, cameraRaw, cameraRawHistogram, computeUpright, depthAt, estimateDepth, findHealSource, geometryOnly, maskCoverage, whiteBalanceFrom } from "./cameraRawRender";

/* ---------- helpers ---------- */

const make = (W: number, H: number, fn: (x: number, y: number) => [number, number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) data.set(fn(x, y), (y * W + x) * 4);
  return { width: W, height: H, data };
};
const solid = (W: number, H: number, c: [number, number, number, number]) => make(W, H, () => c);
const noisy = (W: number, H: number, seed = 7, alpha = false) => {
  const r = prng(seed);
  return make(W, H, () => {
    const v = Math.round(r() * 255);
    return [v, 255 - v, (v * 3) % 256, alpha ? Math.round(r() * 255) : 255];
  });
};
const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
const same = (a: Pixels, b: Pixels) => expect(Array.from(a.data)).toEqual(Array.from(b.data));
/** Spread (standard deviation) of a channel over a box. */
const spread = (img: Pixels, x0: number, y0: number, x1: number, y1: number, c = 0) => {
  const v: number[] = [];
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) v.push(img.data[(y * img.width + x) * 4 + c]);
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
};
const mean = (img: Pixels, c = 0) => {
  let s = 0;
  for (let i = c; i < img.data.length; i += 4) s += img.data[i];
  return s / (img.data.length / 4);
};
/** Settings: the defaults, changed by `fn`. */
const S = (fn: (s: CameraRawSettings) => void = () => undefined): CameraRawSettings => {
  const s = defaultCameraRaw(3);
  fn(s);
  return s;
};
const maskOf = (comp: CameraRawMaskComponent, patch: Partial<CameraRawMask["adjust"]> = {}): CameraRawMask => ({ ...newMask(comp, 0), adjust: { ...defaultLocal(), ...patch } });
/** The x (0–1 box fraction) of pixel column X in a box W wide. */
const fx = (X: number, W: number) => (X + 0.5) / W;

/** A test card: a soft gradient with patches of colour and texture. */
const card = (W = 48, H = 32) => {
  const r = prng(11);
  return make(W, H, (x, y) => {
    const n = (r() - 0.5) * 30;
    const base = 40 + (x / W) * 170 + n;
    if (y < H / 3) return [base + 30, base * 0.8, base * 0.5, 255];
    if (y < (2 * H) / 3) return [base * 0.5, base * 0.9, base + 20, 255];
    return [base, base, base, 255];
  });
};

/* ---------- identity, alpha, pad ---------- */

describe("Camera Raw — identity", () => {
  it("gives back the input byte for byte at the defaults", () => {
    for (const img of [noisy(23, 17), noisy(20, 20, 3, true), card()]) {
      same(cameraRaw(img, defaultCameraRaw()), img);
      same(cameraRaw(img, defaultCameraRaw(), 2, 3), img);
    }
  });

  it("skips sliders left at zero even when other panels are opened (profile Color at any amount, empty masks)", () => {
    const img = noisy(16, 16, 5, true);
    const s = S((s) => {
      s.profile.amount = 150;
      s.masks = [newMask(newMaskComponent("radial"), 0)];
      s.lensBlur.amount = 0;
      s.lensBlur.enabled = true;
      s.geometry.constrainCrop = true;
    });
    same(cameraRaw(img, s), img);
  });

  it("keeps alpha exactly when nothing moves pixels", () => {
    const img = noisy(24, 24, 9, true);
    const s = S((s) => {
      s.basic.exposure = 0.7;
      s.basic.clarity = 40;
      s.basic.shadows = 30;
      s.detail.sharpening.amount = 80;
      s.detail.noise.luminance = 30;
      s.effects.grain.amount = 50;
    });
    const out = cameraRaw(img, s);
    for (let i = 3; i < img.data.length; i += 4) expect(out.data[i]).toBe(img.data[i]);
  });

  it("places everything on the layer's box, not the padding round it", () => {
    const W = 30;
    const H = 20;
    const pad = 6;
    const inner = card(W, H);
    const padded = make(W + 2 * pad, H + 2 * pad, (x, y) => (x < pad || y < pad || x >= W + pad || y >= H + pad ? [0, 0, 0, 0] : (px(inner, x - pad, y - pad) as [number, number, number, number])));
    const comp = { ...newMaskComponent("radial"), x: 0.3, y: 0.4, rx: 0.2, ry: 0.15, feather: 50 } as CameraRawMaskComponent;
    const s = S((s) => {
      s.masks = [maskOf(comp, { exposure: 1.5 })];
      s.effects.vignette.amount = -60;
    });
    const a = cameraRaw(inner, s);
    const b = cameraRaw(padded, s, 1, pad);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) expect(px(b, x + pad, y + pad)).toEqual(px(a, x, y));
    // And the mask overlay agrees.
    const ca = maskCoverage(inner, s.masks[0]);
    const cb = maskCoverage(padded, s.masks[0], pad);
    expect(cb[(8 + pad) * (W + 2 * pad) + 9 + pad]).toBeCloseTo(ca[8 * W + 9], 5);
  });
});

/* ---------- Basic ---------- */

describe("Camera Raw — Basic", () => {
  const grey = solid(12, 12, [120, 120, 120, 255]);

  it("Exposure brightens and darkens in stops", () => {
    const up = cameraRaw(grey, S((s) => (s.basic.exposure = 1)));
    const down = cameraRaw(grey, S((s) => (s.basic.exposure = -1)));
    expect(up.data[0]).toBeGreaterThan(150);
    expect(down.data[0]).toBeLessThan(95);
    // A stop in linear light: 120 → 0.188 linear → 0.376 → about 164.
    expect(Math.abs(up.data[0] - 164)).toBeLessThan(6);
  });

  it("Saturation −100 greys, + saturates", () => {
    const col = solid(8, 8, [200, 120, 60, 255]);
    const g = cameraRaw(col, S((s) => (s.basic.saturation = -100)));
    expect(Math.abs(g.data[0] - g.data[1])).toBeLessThanOrEqual(1);
    expect(Math.abs(g.data[1] - g.data[2])).toBeLessThanOrEqual(1);
    const v = cameraRaw(col, S((s) => (s.basic.saturation = 50)));
    expect(v.data[0] - v.data[2]).toBeGreaterThan(140);
  });

  it("Temperature + warms, − cools; Tint + goes magenta", () => {
    const warm = cameraRaw(grey, S((s) => (s.basic.temperature = 50)));
    expect(warm.data[0]).toBeGreaterThan(warm.data[2] + 20);
    const cool = cameraRaw(grey, S((s) => (s.basic.temperature = -50)));
    expect(cool.data[2]).toBeGreaterThan(cool.data[0] + 20);
    const mag = cameraRaw(grey, S((s) => (s.basic.tint = 50)));
    expect(mag.data[1]).toBeLessThan(mag.data[0] - 10);
    expect(mag.data[1]).toBeLessThan(mag.data[2] - 10);
  });

  it("Contrast pushes darks down and lights up", () => {
    const img = make(20, 4, (x) => [x < 10 ? 60 : 190, x < 10 ? 60 : 190, x < 10 ? 60 : 190, 255]);
    const out = cameraRaw(img, S((s) => (s.basic.contrast = 60)));
    expect(px(out, 2, 2)[0]).toBeLessThan(60);
    expect(px(out, 17, 2)[0]).toBeGreaterThan(190);
    const flat = cameraRaw(img, S((s) => (s.basic.contrast = -60)));
    expect(px(flat, 2, 2)[0]).toBeGreaterThan(60);
    expect(px(flat, 17, 2)[0]).toBeLessThan(190);
  });

  it("Highlights − darkens bright areas, Shadows + lifts dark ones, each leaving the other end alone", () => {
    const img = make(40, 20, (x) => (x < 20 ? [30, 30, 30, 255] : [235, 235, 235, 255]));
    const hl = cameraRaw(img, S((s) => (s.basic.highlights = -100)));
    expect(px(hl, 35, 10)[0]).toBeLessThan(220);
    expect(Math.abs(px(hl, 3, 10)[0] - 30)).toBeLessThanOrEqual(2);
    const sh = cameraRaw(img, S((s) => (s.basic.shadows = 100)));
    expect(px(sh, 3, 10)[0]).toBeGreaterThan(45);
    expect(Math.abs(px(sh, 35, 10)[0] - 235)).toBeLessThanOrEqual(2);
  });

  it("Shadows keeps local contrast (it is local, not a flat curve)", () => {
    const r = prng(4);
    const img = make(40, 40, () => {
      const v = 25 + Math.round(r() * 20);
      return [v, v, v, 255];
    });
    const out = cameraRaw(img, S((s) => (s.basic.shadows = 100)));
    expect(mean(out)).toBeGreaterThan(mean(img) * 1.3);
    expect(spread(out, 0, 0, 40, 40)).toBeGreaterThan(spread(img, 0, 0, 40, 40));
  });

  it("Whites + brightens the brightest, Blacks − deepens the darkest", () => {
    const img = make(20, 4, (x) => (x < 10 ? [20, 20, 20, 255] : [220, 220, 220, 255]));
    const w = cameraRaw(img, S((s) => (s.basic.whites = 60)));
    expect(px(w, 15, 1)[0]).toBeGreaterThan(230);
    const b = cameraRaw(img, S((s) => (s.basic.blacks = -60)));
    expect(px(b, 2, 1)[0]).toBeLessThan(12);
  });

  it("Vibrance boosts muted colours more than saturated ones", () => {
    const img = make(20, 4, (x) => (x < 10 ? [100, 125, 140, 255] : [40, 40, 230, 255]));
    const out = cameraRaw(img, S((s) => (s.basic.vibrance = 80)));
    const before = (c: number[]) => c[2] - c[0];
    const muted = before(px(out, 2, 1)) / before(px(img, 2, 1));
    const vivid = before(px(out, 15, 1)) / before(px(img, 15, 1));
    expect(muted).toBeGreaterThan(1.2);
    expect(muted).toBeGreaterThan(vivid);
  });

  it("Clarity and Texture add local contrast; negative smooths", () => {
    const r = prng(12);
    const tex = make(40, 40, () => {
      const v = 100 + Math.round(r() * 60);
      return [v, v, v, 255];
    });
    const sd = spread(tex, 4, 4, 36, 36);
    expect(spread(cameraRaw(tex, S((s) => (s.basic.texture = 80))), 4, 4, 36, 36)).toBeGreaterThan(sd * 1.1);
    expect(spread(cameraRaw(tex, S((s) => (s.basic.texture = -100))), 4, 4, 36, 36)).toBeLessThan(sd * 0.7);
    const blocks = make(60, 60, (x, y) => {
      const v = ((x >> 3) + (y >> 3)) % 2 ? 150 : 100;
      return [v, v, v, 255];
    });
    expect(spread(cameraRaw(blocks, S((s) => (s.basic.clarity = 80))), 0, 0, 60, 60)).toBeGreaterThan(spread(blocks, 0, 0, 60, 60) * 1.1);
  });

  it("Dehaze + clears haze (deeper darks), − adds it", () => {
    const hazy = make(48, 48, (x, y) => {
      const v = ((x >> 2) + (y >> 2)) % 2 ? 210 : 150;
      return [v, v, v + 5, 255];
    });
    const clear = cameraRaw(hazy, S((s) => (s.basic.dehaze = 80)));
    expect(spread(clear, 0, 0, 48, 48)).toBeGreaterThan(spread(hazy, 0, 0, 48, 48) * 1.3);
    const more = cameraRaw(hazy, S((s) => (s.basic.dehaze = -80)));
    expect(spread(more, 0, 0, 48, 48)).toBeLessThan(spread(hazy, 0, 0, 48, 48));
  });

  it("Auto tone brightens a dark picture, and its values look like slider values", () => {
    const r = prng(2);
    const dark = make(32, 32, () => {
      const v = 10 + Math.round(r() * 50);
      return [v, v * 0.9, v * 0.8, 255];
    });
    const t = autoTone(dark);
    expect(t.exposure).toBeGreaterThan(0.5);
    expect(Number.isInteger(Math.round((t.exposure ?? 0) * 20))).toBe(true);
    for (const k of ["contrast", "highlights", "shadows", "whites", "blacks", "vibrance", "saturation"] as const) expect(Number.isInteger(t[k])).toBe(true);
    const out = cameraRaw(dark, S((s) => Object.assign(s.basic, t)));
    expect(mean(out)).toBeGreaterThan(mean(dark) * 1.8);
  });
});

/* ---------- White balance ---------- */

describe("Camera Raw — white balance", () => {
  it("whiteBalanceFrom turns that colour grey (round trip through the render)", () => {
    for (const c of [
      [200, 170, 120],
      [120, 140, 190],
      [150, 120, 150],
      [90, 110, 80],
    ] as [number, number, number][]) {
      const wb = whiteBalanceFrom(...c);
      const out = cameraRaw(solid(4, 4, [...c, 255]), S((s) => Object.assign(s.basic, wb)));
      const [r, g, b] = px(out, 1, 1);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(3);
    }
  });

  it("Auto white balance neutralises a colour cast", () => {
    const r = prng(5);
    const cast = make(30, 30, () => {
      const v = 60 + Math.round(r() * 150);
      return [Math.min(255, v * 1.15), v, v * 0.75, 255];
    });
    const wb = autoWhiteBalance(cast);
    expect(wb.temperature).toBeLessThan(0);
    const out = cameraRaw(cast, S((s) => Object.assign(s.basic, wb)));
    expect(Math.abs(mean(out, 0) - mean(out, 2))).toBeLessThan(Math.abs(mean(cast, 0) - mean(cast, 2)) * 0.3);
  });
});

/* ---------- Colour ---------- */

describe("Camera Raw — colour", () => {
  const swatches = make(40, 4, (x) => {
    if (x < 10) return [220, 30, 30, 255];
    if (x < 20) return [30, 60, 220, 255];
    if (x < 30) return [40, 190, 60, 255];
    return [128, 128, 128, 255];
  });

  it("Black & White gives R = G = B, and B&W Mix lightens a band", () => {
    const bw = cameraRaw(swatches, S((s) => (s.treatment = "bw")));
    for (let x = 0; x < 40; x += 3) {
      const [r, g, b] = px(bw, x, 1);
      expect(r).toBe(g);
      expect(g).toBe(b);
    }
    const lighter = cameraRaw(
      swatches,
      S((s) => {
        s.treatment = "bw";
        s.mixer.bw.red = 80;
      })
    );
    expect(px(lighter, 3, 1)[0]).toBeGreaterThan(px(bw, 3, 1)[0] + 20);
    expect(px(lighter, 13, 1)[0]).toBe(px(bw, 13, 1)[0]);
    // A monochrome profile is black and white too.
    const mono = cameraRaw(swatches, S((s) => (s.profile = { id: "bw02", amount: 100 })));
    const [r, g, b] = px(mono, 3, 1);
    expect(r === g && g === b).toBe(true);
  });

  it("Color Mixer bands touch only their own hues", () => {
    const out = cameraRaw(swatches, S((s) => (s.mixer.saturation.red = -100)));
    const [r, g, b] = px(out, 3, 1);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(10);
    for (const x of [13, 23, 33]) expect(px(out, x, 1)).toEqual(px(swatches, x, 1));
    const shifted = cameraRaw(swatches, S((s) => (s.mixer.hue.red = 100)));
    expect(px(shifted, 3, 1)[1]).toBeGreaterThan(70);
    expect(px(shifted, 13, 1)).toEqual(px(swatches, 13, 1));
    const dark = cameraRaw(swatches, S((s) => (s.mixer.luminance.blue = -100)));
    expect(px(dark, 13, 1)[2]).toBeLessThan(180);
    expect(px(dark, 3, 1)).toEqual(px(swatches, 3, 1));
  });

  it("Point Color shifts colours near the sample only", () => {
    const out = cameraRaw(
      swatches,
      S((s) => {
        s.pointColor = [{ id: "p", r: 40, g: 190, b: 60, hueShift: 0, satShift: -100, lumShift: 0, variance: 0, hueRange: 30, satRange: 30, lumRange: 30 }];
      })
    );
    const [r, g, b] = px(out, 23, 1);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(40);
    expect(px(out, 3, 1)).toEqual(px(swatches, 3, 1));
  });

  it("the point curve bends tone and keeps its end points", () => {
    const ramp = make(256, 1, (x) => [x, x, x, 255]);
    const out = cameraRaw(
      ramp,
      S((s) => {
        s.curve.rgb = [
          { x: 0, y: 0 },
          { x: 128, y: 180 },
          { x: 255, y: 255 },
        ];
      })
    );
    expect(px(out, 128, 0)[0]).toBeGreaterThanOrEqual(178);
    expect(px(out, 0, 0)[0]).toBe(0);
    expect(px(out, 255, 0)[0]).toBe(255);
    for (let x = 1; x < 256; x += 1) expect(out.data[x * 4]).toBeGreaterThanOrEqual(out.data[(x - 1) * 4]);
    const red = cameraRaw(
      ramp,
      S((s) => {
        s.curve.red = [
          { x: 0, y: 0 },
          { x: 128, y: 80 },
          { x: 255, y: 255 },
        ];
      })
    );
    expect(px(red, 128, 0)[0]).toBeLessThan(90);
    expect(px(red, 128, 0)[1]).toBe(128);
  });

  it("the parametric curve lifts its own region", () => {
    const ramp = make(256, 1, (x) => [x, x, x, 255]);
    const out = cameraRaw(ramp, S((s) => (s.curve.parametric.lights = 100)));
    expect(px(out, 160, 0)[0]).toBeGreaterThan(170);
    expect(px(out, 10, 0)[0]).toBe(10);
  });

  it("Color Grading tints shadows and highlights separately", () => {
    const img = make(20, 2, (x) => (x < 10 ? [40, 40, 40, 255] : [215, 215, 215, 255]));
    const out = cameraRaw(img, S((s) => (s.grading.shadows = { hue: 220, saturation: 80, luminance: 0 })));
    const d = px(out, 3, 0);
    const l = px(out, 15, 0);
    expect(d[2] - d[0]).toBeGreaterThan(10);
    expect(d[2] - d[0]).toBeGreaterThan(l[2] - l[0] + 8);
    const hi = cameraRaw(img, S((s) => (s.grading.highlights = { hue: 40, saturation: 80, luminance: 0 })));
    expect(px(hi, 15, 0)[0] - px(hi, 15, 0)[2]).toBeGreaterThan(px(hi, 3, 0)[0] - px(hi, 3, 0)[2] + 8);
  });

  it("Calibration turns a primary's hue and keeps white white", () => {
    const img = make(20, 2, (x) => (x < 10 ? [220, 30, 30, 255] : [255, 255, 255, 255]));
    const out = cameraRaw(img, S((s) => (s.calibration.red.hue = 100)));
    expect(px(out, 3, 0)[1]).toBeGreaterThan(45);
    expect(px(out, 15, 0)).toEqual([255, 255, 255, 255]);
  });

  it("profiles change the look and scale with Amount", () => {
    const img = card();
    const vivid = cameraRaw(img, S((s) => (s.profile = { id: "vivid", amount: 100 })));
    const half = cameraRaw(img, S((s) => (s.profile = { id: "vivid", amount: 50 })));
    const sat = (p: Pixels) => mean(p, 0) - mean(p, 2);
    expect(sat(vivid)).toBeGreaterThan(sat(half));
    expect(sat(half)).toBeGreaterThan(sat(img));
  });
});

/* ---------- Masks ---------- */

describe("Camera Raw — masks", () => {
  const W = 40;
  const H = 30;
  const img = solid(W, H, [128, 128, 128, 255]);
  const mask = (c: Partial<CameraRawMaskComponent> & { kind: CameraRawMaskComponent["kind"] }, extra: Partial<CameraRawMask> = {}): CameraRawMask => ({
    ...maskOf({ ...newMaskComponent(c.kind as "linear"), ...c } as CameraRawMaskComponent),
    ...extra,
  });

  it("Linear: full at the start line, none at the end, smooth between", () => {
    const m = maskCoverage(img, mask({ kind: "linear", x0: fx(5, W), y0: 0.5, x1: fx(25, W), y1: 0.5 }));
    expect(m[10 * W + 2]).toBeCloseTo(1, 5);
    expect(m[10 * W + 5]).toBeCloseTo(1, 5);
    expect(m[10 * W + 15]).toBeCloseTo(0.5, 2);
    expect(m[10 * W + 25]).toBeCloseTo(0, 5);
    expect(m[10 * W + 35]).toBe(0);
    for (let x = 1; x < W; x += 1) expect(m[10 * W + x]).toBeLessThanOrEqual(m[10 * W + x - 1] + 1e-6);
    // Perpendicular to the drag: the same down a column.
    expect(m[2 * W + 12]).toBeCloseTo(m[25 * W + 12], 6);
  });

  it("Radial: inside, fading at the edge; invert puts it outside", () => {
    const c = { kind: "radial" as const, x: fx(20, W), y: fx(15, H), rx: 10 / W, ry: 6 / W, rotation: 0, feather: 40 };
    const m = maskCoverage(img, mask(c));
    expect(m[15 * W + 20]).toBe(1);
    expect(m[15 * W + 27]).toBeGreaterThan(0.05);
    expect(m[15 * W + 27]).toBeLessThan(0.95);
    expect(m[15 * W + 31]).toBe(0);
    expect(m[5 * W + 20]).toBe(0);
    const inv = maskCoverage(img, mask({ ...c, invert: true }));
    expect(inv[15 * W + 20]).toBe(0);
    expect(inv[2 * W + 2]).toBe(1);
    const whole = maskCoverage(img, mask(c, { invert: true }));
    expect(whole[2 * W + 2]).toBe(1);
    // Rotated 90°, the long axis runs up and down.
    const rot = maskCoverage(img, mask({ ...c, rotation: 90, feather: 0 }));
    expect(rot[15 * W + 28]).toBe(0);
    expect(rot[(15 - 8) * W + 20]).toBe(1);
  });

  it("combines components: subtract and intersect", () => {
    const left = { ...newMaskComponent("linear"), x0: fx(10, W), y0: 0.5, x1: fx(11, W), y1: 0.5 } as CameraRawMaskComponent;
    const top = { ...newMaskComponent("linear", "subtract"), x0: 0.5, y0: fx(10, H), x1: 0.5, y1: fx(11, H) } as CameraRawMaskComponent;
    const m: CameraRawMask = { ...maskOf(left), components: [left, top] };
    const sub = maskCoverage(img, m);
    expect(sub[20 * W + 5]).toBe(1);
    expect(sub[5 * W + 5]).toBe(0);
    expect(sub[20 * W + 30]).toBe(0);
    const inter = maskCoverage(img, { ...m, components: [left, { ...top, mode: "intersect" } as CameraRawMaskComponent] });
    expect(inter[5 * W + 5]).toBe(1);
    expect(inter[20 * W + 5]).toBe(0);
    const add = maskCoverage(img, { ...m, components: [left, { ...top, mode: "add" } as CameraRawMaskComponent] });
    expect(add[5 * W + 30]).toBe(1);
    expect(add[20 * W + 30]).toBe(0);
  });

  it("Brush: strokes paint, the eraser takes away", () => {
    const stroke = { points: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], size: 4 / W, feather: 0, flow: 100, density: 100, erase: false };
    const erase = { ...stroke, points: [{ x: 0.5, y: 0.1 }, { x: 0.5, y: 0.9 }], size: 2 / W, erase: true };
    const m = maskCoverage(img, mask({ kind: "brush", strokes: [stroke, erase] } as CameraRawMaskComponent));
    expect(m[15 * W + 12]).toBeCloseTo(1, 3);
    expect(m[2 * W + 12]).toBe(0);
    expect(m[15 * W + 20]).toBeLessThan(0.05);
  });

  it("Luminance range picks a band of brightness", () => {
    const ramp = make(101, 2, (x) => {
      const v = Math.round((x / 100) * 255);
      return [v, v, v, 255];
    });
    const m = maskCoverage(ramp, mask({ kind: "luminance", low: 40, high: 70, lowFeather: 0, highFeather: 0 } as CameraRawMaskComponent));
    expect(m[10]).toBe(0);
    expect(m[60]).toBe(1);
    expect(m[95]).toBe(0);
    const soft = maskCoverage(ramp, mask({ kind: "luminance", low: 40, high: 70, lowFeather: 20, highFeather: 0 } as CameraRawMaskComponent));
    const l35 = soft.findIndex((v) => v > 0.2 && v < 0.8);
    expect(l35).toBeGreaterThan(0);
  });

  it("Color range picks colours near a sample, wider with Refine", () => {
    const sw = make(30, 2, (x) => (x < 10 ? [200, 40, 40, 255] : x < 20 ? [210, 70, 50, 255] : [40, 60, 200, 255]));
    const tight = maskCoverage(sw, mask({ kind: "color", samples: [{ r: 200, g: 40, b: 40 }], refine: 0 } as CameraRawMaskComponent));
    expect(tight[3]).toBe(1);
    expect(tight[25]).toBe(0);
    const wide = maskCoverage(sw, mask({ kind: "color", samples: [{ r: 200, g: 40, b: 40 }], refine: 100 } as CameraRawMaskComponent));
    expect(wide[13]).toBeGreaterThan(tight[13]);
    expect(wide[25]).toBe(0);
  });

  it("AI masks: a raster from rasterFromMask comes back over the box", () => {
    const bytes = new Uint8Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) bytes[y * W + x] = x < W / 2 ? 255 : 0;
    const raster = rasterFromMask(bytes, W, H);
    const m = maskCoverage(img, { ...maskOf({ id: "s", kind: "subject", mode: "add", invert: false, raster }) });
    expect(m[10 * W + 5]).toBeCloseTo(1, 3);
    expect(m[10 * W + 35]).toBeCloseTo(0, 3);
  });

  it("applies its sliders by coverage × Amount", () => {
    const lin = { ...newMaskComponent("linear"), x0: fx(10, W), y0: 0.5, x1: fx(11, W), y1: 0.5 } as CameraRawMaskComponent;
    const out = cameraRaw(img, S((s) => (s.masks = [maskOf(lin, { exposure: 1 })])));
    expect(px(out, 3, 10)[0]).toBeGreaterThan(160);
    expect(px(out, 30, 10)).toEqual([128, 128, 128, 255]);
    const half = cameraRaw(img, S((s) => (s.masks = [{ ...maskOf(lin, { exposure: 1 }), amount: 50 }])));
    expect(px(half, 3, 10)[0]).toBeGreaterThan(135);
    expect(px(half, 3, 10)[0]).toBeLessThan(px(out, 3, 10)[0]);
    const hidden = cameraRaw(img, S((s) => (s.masks = [{ ...maskOf(lin, { exposure: 1 }), visible: false }])));
    same(hidden, img);
    // Local colour: tint and saturation.
    const tinted = cameraRaw(img, S((s) => (s.masks = [maskOf(lin, { color: { hue: 220, saturation: 80 } })])));
    expect(px(tinted, 3, 10)[2]).toBeGreaterThan(px(tinted, 3, 10)[0] + 10);
    const blurred = cameraRaw(noisy(W, H), S((s) => (s.masks = [maskOf(lin, { sharpness: -100 })])));
    expect(spread(blurred, 0, 0, 8, H)).toBeLessThan(spread(noisy(W, H), 0, 0, 8, H) * 0.8);
  });
});

/* ---------- Healing, red eye ---------- */

describe("Camera Raw — healing and red eye", () => {
  const W = 60;
  const H = 30;
  // Stripes on the left, flat on the right.
  const img = make(W, H, (x, y) => (x < 30 ? (y % 4 < 2 ? [200, 60, 60, 255] : [60, 60, 200, 255]) : [120, 120, 120, 255]));

  it("Clone copies the source as it is", () => {
    const spot = { ...newHealSpot({ x: fx(45, W), y: fx(15, H) }, "clone", 5 / W), dx: -30 / W, dy: 0, feather: 0 };
    const out = cameraRaw(img, S((s) => (s.healing = [spot])));
    expect(px(out, 45, 15)).toEqual(px(img, 15, 15));
    expect(px(out, 45, 14)).toEqual(px(img, 15, 14));
    expect(px(out, 56, 15)).toEqual(px(img, 56, 15));
  });

  it("Heal takes texture from the source but light from round the spot", () => {
    const flat = make(W, H, (x, y) => (x < 30 ? [80 + (y % 2) * 40, 80 + (y % 2) * 40, 80 + (y % 2) * 40, 255] : [180, 180, 180, 255]));
    // A dark blemish in the bright half.
    const blem = make(W, H, (x, y) => ((x - 45) ** 2 + (y - 15) ** 2 < 9 ? [20, 20, 20, 255] : (px(flat, x, y) as [number, number, number, number])));
    const spot = { ...newHealSpot({ x: fx(45, W), y: fx(15, H) }, "heal", 5 / W), dx: -30 / W, dy: 0, feather: 30 };
    const out = cameraRaw(blem, S((s) => (s.healing = [spot])));
    // The blemish is gone and the patch matches the bright surroundings, not the darker source.
    const c = px(out, 45, 15)[0];
    expect(Math.abs(c - 180)).toBeLessThan(30);
    expect(spread(out, 43, 13, 48, 18)).toBeGreaterThan(5);
  });

  it("Remove finds a source that matches the spot's surroundings", () => {
    const spot = newHealSpot({ x: fx(48, W), y: fx(15, H) }, "remove", 3 / W);
    const { dx } = findHealSource(img, spot);
    const srcX = 48 + dx * W;
    expect(srcX).toBeGreaterThan(33);
  });

  it("Red Eye darkens red pupils inside the ellipse only", () => {
    const face = make(40, 20, (x, y) => ((x - 10) ** 2 + (y - 10) ** 2 < 16 || (x - 30) ** 2 + (y - 10) ** 2 < 16 ? [220, 30, 40, 255] : [210, 160, 140, 255]));
    const eye = { ...newEye({ x: fx(10, 40), y: fx(10, 20) }, "red", 6 / 40, 6 / 40), pupilSize: 100, darken: 60 };
    const out = cameraRaw(face, S((s) => (s.redEye = [eye])));
    const [r, g, b] = px(out, 10, 10);
    expect(r).toBeLessThan(80);
    expect(Math.abs(r - (g + b) / 2)).toBeLessThan(15);
    expect(px(out, 30, 10)).toEqual(px(face, 30, 10));
    // Skin inside the ellipse is left alone.
    expect(px(out, 10, 5)[0]).toBeGreaterThan(195);
  });

  it("Pet Eye darkens a bright glow and can add a catchlight", () => {
    const pet = make(30, 30, (x, y) => ((x - 15) ** 2 + (y - 15) ** 2 < 36 ? [200, 230, 120, 255] : [90, 70, 50, 255]));
    const eye = { ...newEye({ x: 0.5, y: 0.5 }, "pet", 8 / 30, 8 / 30), pupilSize: 100, darken: 80, catchlight: true };
    const out = cameraRaw(pet, S((s) => (s.redEye = [eye])));
    expect(px(out, 17, 17)[1]).toBeLessThan(80);
    // The catchlight, up and to the left of centre.
    expect(px(out, 12, 12)[0]).toBeGreaterThan(150);
  });
});

/* ---------- Geometry ---------- */

describe("Camera Raw — geometry", () => {
  const W = 40;
  const H = 30;
  const img = card(W, H);
  const geo = (patch: Partial<CameraRawSettings["geometry"]>, d = 0) =>
    S((s) => {
      Object.assign(s.geometry, patch);
      s.optics.distortion = d;
    });

  it("Rotate turns about the centre, leaving empty corners unless Constrain Crop is on", () => {
    const out = cameraRaw(img, geo({ rotate: 10 }));
    expect(px(out, 0, 0)[3]).toBeLessThan(255);
    expect(px(out, W - 1, H - 1)[3]).toBeLessThan(255);
    const ctr = px(out, 20, 15);
    expect(ctr[3]).toBe(255);
    const crop = cameraRaw(img, geo({ rotate: 10, constrainCrop: true }));
    for (let i = 3; i < crop.data.length; i += 4) expect(crop.data[i]).toBe(255);
  });

  it("Scale shrinks about the centre; Constrain Crop fills the box again", () => {
    const out = cameraRaw(img, geo({ scale: 50 }));
    expect(px(out, 2, 2)[3]).toBe(0);
    expect(px(out, 20, 15)[3]).toBe(255);
    const crop = cameraRaw(img, geo({ scale: 50, constrainCrop: true }));
    for (let i = 3; i < crop.data.length; i += 4) expect(crop.data[i]).toBe(255);
    // Zoomed back exactly to the original.
    expect(Math.abs(px(crop, 5, 5)[0] - px(img, 5, 5)[0])).toBeLessThanOrEqual(2);
  });

  it("Offset moves the picture", () => {
    const ramp = make(W, H, (x) => [x * 6, 0, 0, 255]);
    const out = cameraRaw(ramp, geo({ offsetX: 20 }));
    // + moves right: what was at x now sits at x + 0.1·W.
    expect(px(out, 24, 10)[0]).toBe(px(ramp, 20, 10)[0]);
    expect(px(out, 1, 10)[3]).toBe(0);
  });

  it("Distortion + pulls the edges in from nearer the centre (barrel fix); − leaves empty edges", () => {
    const ramp = make(W, H, (x) => [x * 6, 100, 100, 255]);
    const barrel = cameraRaw(ramp, geo({}, 100));
    expect(px(barrel, 38, 15)[0]).toBeLessThan(px(ramp, 38, 15)[0] - 5);
    expect(px(barrel, 20, 15)[0]).toBeGreaterThanOrEqual(px(ramp, 20, 15)[0] - 1);
    for (let i = 3; i < barrel.data.length; i += 4) expect(barrel.data[i]).toBe(255);
    const pin = cameraRaw(ramp, geo({}, -100));
    expect(px(pin, 0, 0)[3]).toBeLessThan(255);
    const fixed = cameraRaw(ramp, geo({ constrainCrop: true }, -100));
    for (let i = 3; i < fixed.data.length; i += 4) expect(fixed.data[i]).toBe(255);
  });

  it("Vertical perspective widens the top for − and geometryOnly matches the render", () => {
    const out = cameraRaw(img, geo({ vertical: -60 }));
    const g = geometryOnly(img, geo({ vertical: -60 }));
    same(out, g);
    // The bottom corners go see-through (the bottom got narrower), the top corners don't.
    expect(px(out, 0, H - 1)[3]).toBeLessThan(255);
    expect(px(out, 0, 0)[3]).toBe(255);
  });

  /** A grid of dark lines turned by `deg` degrees clockwise. */
  const grid = (deg: number, W2 = 160, H2 = 120) => {
    const t = (deg * Math.PI) / 180;
    return make(W2, H2, (x, y) => {
      const u = (x - W2 / 2) * Math.cos(t) + (y - H2 / 2) * Math.sin(t);
      const v = -(x - W2 / 2) * Math.sin(t) + (y - H2 / 2) * Math.cos(t);
      const onLine = Math.abs(((u % 20) + 20) % 20) < 2 || Math.abs(((v % 20) + 20) % 20) < 2;
      return onLine ? [30, 30, 30, 255] : [220, 220, 220, 255];
    });
  };

  it("Upright Level finds a small rotation and corrects it", () => {
    const W2 = 160;
    const H2 = 120;
    const pic = grid(3, W2, H2);
    const M = computeUpright(pic, "level", []);
    expect(M).not.toBeNull();
    const m = M as number[];
    const map = (x: number, y: number) => {
      const w = m[6] * x + m[7] * y + m[8];
      return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) * (1 / w)];
    };
    // A plumb line in the output comes from a line turned 3° in the source.
    const [ax, ay] = map(0.5, 0.2);
    const [bx2, by2] = map(0.5, 0.8);
    const ang = (Math.atan2((bx2 - ax) * W2, (by2 - ay) * H2) * 180) / Math.PI;
    // The grid's "vertical" lines run along (−sin t, cos t) in y-down pixels.
    expect(Math.abs(Math.abs(ang) - 3)).toBeLessThan(0.4);
    // A straight picture needs nothing.
    expect(computeUpright(grid(0, W2, H2), "level", [])).toBeNull();
    // Rendering with it straightens the grid: the vertical lines are plumb again.
    const fixedS = S((s) => {
      s.geometry.upright = "level";
      s.geometry.uprightMatrix = m;
    });
    expect(computeUpright(cameraRaw(pic, fixedS), "level", [])).toBeNull();
  });

  it("Upright Guided straightens a keystone from two guides", () => {
    const guides = [
      { x0: 0.3, y0: 0.1, x1: 0.22, y1: 0.9 },
      { x0: 0.7, y0: 0.1, x1: 0.78, y1: 0.9 },
    ];
    const pic = solid(100, 80, [128, 128, 128, 255]);
    const M = computeUpright(pic, "guided", guides) as number[];
    expect(M).not.toBeNull();
    // Invert (output → source) to send the guides to the output; each should be plumb there.
    const [a, b, c, d, e, f, g, h, i] = M;
    const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    const inv = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det, (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
    const fwd = (x: number, y: number) => {
      const w = inv[6] * x + inv[7] * y + inv[8];
      return [(inv[0] * x + inv[1] * y + inv[2]) / w, (inv[3] * x + inv[4] * y + inv[5]) / w];
    };
    for (const gd of guides) {
      const p = fwd(gd.x0, gd.y0);
      const q = fwd(gd.x1, gd.y1);
      expect(Math.abs((p[0] - q[0]) * 100)).toBeLessThan(0.5);
    }
  });

  it("Upright Vertical straightens converging verticals in a picture", () => {
    // Two strong dark lines leaning towards each other at the top, like a building shot looking up.
    const W2 = 160;
    const H2 = 120;
    const pic = make(W2, H2, (x, y) => {
      const t = y / (H2 - 1);
      const l = 40 + 10 * (1 - t);
      const r = 120 - 10 * (1 - t);
      const m = W2 / 2;
      return Math.abs(x - l) < 2 || Math.abs(x - r) < 2 || Math.abs(x - m) < 2 ? [20, 20, 20, 255] : [230, 230, 230, 255];
    });
    const M = computeUpright(pic, "vertical", []) as number[];
    expect(M).not.toBeNull();
    const map = (x: number, y: number) => {
      const w = M[6] * x + M[7] * y + M[8];
      return [(M[0] * x + M[1] * y + M[2]) / w, (M[3] * x + M[4] * y + M[5]) / w];
    };
    // The top was too narrow, so it is widened: the output's top corners come from nearer the middle than its bottom corners.
    expect(map(0, 0)[0]).toBeGreaterThan(map(0, 1)[0] + 0.02);
    expect(map(1, 0)[0]).toBeLessThan(map(1, 1)[0] - 0.02);
    // And the lines it straightened come out plumb: the left line's ends share an x.
    const [a, b, c, d, e, f, g, h, i] = M;
    const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    const inv = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det, (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
    const fwd = (x: number, y: number) => (inv[0] * x + inv[1] * y + inv[2]) / (inv[6] * x + inv[7] * y + inv[8]);
    expect(Math.abs(fwd(50.5 / W2, 0.5 / H2) - fwd(40.5 / W2, 119.5 / H2)) * W2).toBeLessThan(1.5);
  });
});

/* ---------- Optics, detail ---------- */

describe("Camera Raw — optics and detail", () => {
  it("lens Vignette + brightens corners and leaves the centre", () => {
    const img = solid(40, 30, [100, 100, 100, 255]);
    const out = cameraRaw(img, S((s) => (s.optics.vignette.amount = 80)));
    expect(px(out, 0, 0)[0]).toBeGreaterThan(120);
    expect(px(out, 20, 15)).toEqual([100, 100, 100, 255]);
  });

  it("Defringe takes the colour out of purple fringes at edges, not purple areas", () => {
    const img = make(40, 20, (x) => (x < 18 ? [20, 20, 20, 255] : x < 21 ? [150, 60, 190, 255] : x < 30 ? [240, 240, 240, 255] : [150, 60, 190, 255]));
    const out = cameraRaw(img, S((s) => (s.optics.defringe.purpleAmount = 20)));
    const f = px(out, 19, 10);
    expect(Math.max(...f.slice(0, 3)) - Math.min(...f.slice(0, 3))).toBeLessThan(60);
    expect(px(out, 37, 10)).toEqual(px(img, 37, 10));
  });

  it("Remove Chromatic Aberration lines red and blue up with green", () => {
    // Red scaled 0.6 % larger than green and blue about the centre: a red fringe on every edge.
    const W = 80;
    const H = 60;
    const val = (x: number, y: number) => 130 + 90 * Math.sin((2 * Math.PI * x) / 12) * Math.sin((2 * Math.PI * y) / 12);
    const img = make(W, H, (x, y) => {
      const cx = (W - 1) / 2;
      const cy = (H - 1) / 2;
      return [val(cx + (x - cx) / 1.006, cy + (y - cy) / 1.006), val(x, y), val(x, y), 255];
    });
    const diff = (p: Pixels) => {
      let s = 0;
      for (let i = 0; i < p.data.length; i += 4) s += Math.abs(p.data[i] - p.data[i + 1]);
      return s;
    };
    const out = cameraRaw(img, S((s) => (s.optics.removeChromaticAberration = true)));
    expect(diff(out)).toBeLessThan(diff(img) * 0.6);
  });

  it("Sharpening adds edge contrast; Masking keeps it off flat areas", () => {
    const r = prng(8);
    const img = make(40, 40, (x) => {
      const v = (x < 20 ? 80 : 170) + Math.round((r() - 0.5) * 6);
      return [v, v, v, 255];
    });
    const out = cameraRaw(img, S((s) => (s.detail.sharpening = { amount: 120, radius: 1, detail: 50, masking: 0 })));
    expect(px(out, 20, 20)[0]).toBeGreaterThan(px(img, 20, 20)[0] + 5);
    expect(px(out, 19, 20)[0]).toBeLessThan(px(img, 19, 20)[0] - 5);
    const masked = cameraRaw(img, S((s) => (s.detail.sharpening = { amount: 120, radius: 1, detail: 50, masking: 100 })));
    expect(spread(masked, 2, 2, 14, 38)).toBeLessThan(spread(out, 2, 2, 14, 38));
  });

  it("noise reduction smooths luminance and colour noise", () => {
    const r = prng(6);
    const img = make(40, 40, () => {
      const v = 120 + Math.round((r() - 0.5) * 40);
      const c = Math.round((r() - 0.5) * 40);
      return [v + c, v, v - c, 255];
    });
    const lum = cameraRaw(img, S((s) => (s.detail.noise.luminance = 80)));
    expect(spread(lum, 4, 4, 36, 36, 1)).toBeLessThan(spread(img, 4, 4, 36, 36, 1) * 0.7);
    const col = cameraRaw(img, S((s) => (s.detail.color.amount = 80)));
    const chroma = (p: Pixels) => {
      let s = 0;
      for (let i = 0; i < p.data.length; i += 4) s += Math.abs(p.data[i] - p.data[i + 2]);
      return s;
    };
    expect(chroma(col)).toBeLessThan(chroma(img) * 0.6);
  });
});

/* ---------- Lens blur, effects ---------- */

describe("Camera Raw — lens blur and effects", () => {
  it("Lens Blur blurs what is far and keeps the focal range sharp", () => {
    const W = 40;
    const H = 40;
    const img = noisy(W, H);
    const bytes = new Uint8Array(W * H);
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) bytes[y * W + x] = y < H / 2 ? 255 : 0;
    const depth = rasterFromMask(bytes, W, H);
    for (const bokeh of ["circle", "bubble", "blade", "ring", "catEye"] as const) {
      const out = cameraRaw(
        img,
        S((s) => {
          s.lensBlur = { enabled: true, amount: 100, bokeh, boost: 30, focalRange: [0, 20], focus: null, depth };
        })
      );
      expect(spread(out, 2, 2, 38, 14)).toBeLessThan(spread(img, 2, 2, 38, 14) * 0.6);
      for (let y = 30; y < 40; y += 1) for (let x = 0; x < W; x += 3) expect(px(out, x, y)).toEqual(px(img, x, y));
    }
    // With no depth map it estimates one and still runs.
    const est = cameraRaw(img, S((s) => (s.lensBlur = { ...s.lensBlur, enabled: true, amount: 100 })));
    expect(est.width).toBe(W);
  });

  it("estimates depth: lower in the frame is nearer, an AI subject nearest", () => {
    const img = solid(64, 48, [120, 130, 140, 255]);
    const d = estimateDepth(img);
    expect(Math.max(d.width, d.height)).toBeLessThanOrEqual(256);
    expect(depthAt(d, { x: 0.5, y: 0.05 })).toBeGreaterThan(depthAt(d, { x: 0.5, y: 0.95 }) + 40);
    const subject = new Uint8Array(64 * 48);
    for (let y = 0; y < 20; y += 1) for (let x = 20; x < 44; x += 1) subject[y * 64 + x] = 255;
    const ds = estimateDepth(img, { width: 64, height: 48, data: subject });
    expect(depthAt(ds, { x: 0.5, y: 0.2 })).toBeLessThan(depthAt(ds, { x: 0.1, y: 0.2 }));
    expect(depthAt(null, { x: 0.5, y: 0.5 })).toBe(0);
  });

  it("post-crop vignette darkens the corners, not the centre, in every style", () => {
    const img = solid(40, 30, [150, 150, 150, 255]);
    for (const style of ["highlightPriority", "colorPriority", "paintOverlay"] as const) {
      const out = cameraRaw(img, S((s) => (s.effects.vignette = { ...s.effects.vignette, style, amount: -80 })));
      expect(px(out, 0, 0)[0]).toBeLessThan(110);
      expect(px(out, 20, 15)).toEqual([150, 150, 150, 255]);
    }
    const white = cameraRaw(img, S((s) => (s.effects.vignette.amount = 80)));
    expect(px(white, 0, 0)[0]).toBeGreaterThan(190);
  });

  it("grain is fixed by its seed, and sized in document pixels", () => {
    const img = solid(64, 64, [128, 128, 128, 255]);
    const g = (seed: number, pxScale = 1) => cameraRaw(img, { ...S((s) => (s.effects.grain = { amount: 60, size: 40, roughness: 30 })), seed }, pxScale);
    same(g(4), g(4));
    expect(Array.from(g(4).data)).not.toEqual(Array.from(g(5).data));
    expect(spread(g(4), 0, 0, 64, 64)).toBeGreaterThan(2);
    // Neighbouring pixels agree more when grains span more pixels.
    const corr = (p: Pixels) => {
      let s = 0;
      let q = 0;
      const m = mean(p);
      for (let y = 0; y < 64; y += 1)
        for (let x = 0; x < 63; x += 1) {
          const a = p.data[(y * 64 + x) * 4] - m;
          const b = p.data[(y * 64 + x + 1) * 4] - m;
          s += a * b;
          q += a * a;
        }
      return s / q;
    };
    const fine = (pxScale: number) => cameraRaw(img, { ...S((s) => (s.effects.grain = { amount: 60, size: 0, roughness: 0 })), seed: 4 }, pxScale);
    expect(corr(fine(3))).toBeGreaterThan(corr(fine(1)) + 0.3);
    // Below a pixel, grains average out: fainter at a reduced preview, as the full-size grain looks when shrunk.
    expect(spread(fine(0.25), 0, 0, 64, 64)).toBeLessThan(spread(fine(1), 0, 0, 64, 64) * 0.7);
    // Grain is monochrome.
    const p = px(g(4), 10, 10);
    expect(p[0]).toBe(p[1]);
  });
});

/* ---------- Histogram ---------- */

describe("Camera Raw — histogram", () => {
  it("counts drawn pixels and clipping", () => {
    const img = make(10, 1, (x) => (x < 3 ? [0, 0, 0, 255] : x < 5 ? [255, 255, 255, 255] : x < 8 ? [100, 100, 100, 255] : [50, 50, 50, 0]));
    const h = cameraRawHistogram(img);
    expect(h.count).toBe(8);
    expect(h.r[100]).toBe(3);
    expect(h.l[255]).toBe(2);
    expect(h.shadowClip).toBeCloseTo(3 / 8);
    expect(h.highlightClip).toBeCloseTo(2 / 8);
  });
});

describe("Guided Upright coordinates", () => {
  it("maps between the corrected and uncorrected picture, both ways", async () => {
    const { sourcePoint, outputPoint } = await import("./cameraRawRender");
    const d = defaultCameraRaw();
    const s: CameraRawSettings = {
      ...d,
      optics: { ...d.optics, distortion: 40 },
      geometry: { ...d.geometry, vertical: 30, rotate: 4, scale: 110, offsetX: 10, constrainCrop: true, upright: "guided", uprightMatrix: [1, 0.02, 0, -0.01, 1, 0, 0.05, 0.03, 1] },
    };
    for (const at of [{ x: 0.5, y: 0.5 }, { x: 0.1, y: 0.2 }, { x: 0.85, y: 0.9 }]) {
      const back = outputPoint(s, 400, 300, sourcePoint(s, 400, 300, at));
      expect(back.x).toBeCloseTo(at.x, 4);
      expect(back.y).toBeCloseTo(at.y, 4);
    }
    // With no geometry, both are the identity.
    expect(sourcePoint(d, 400, 300, { x: 0.3, y: 0.7 })).toEqual({ x: 0.3, y: 0.7 });
  });
});
