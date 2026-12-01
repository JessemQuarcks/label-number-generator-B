import { describe, expect, it } from "vitest";
import type { FilterSettings } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import {
  averageBlur,
  BLUR_SHAPES,
  blurLight,
  blurMore,
  boxBlur,
  fitPixels,
  gaussianBlur,
  gaussianPlane,
  irisInside,
  kernelCoverage,
  lensBlur,
  makeKernel,
  motionBlur,
  motionPlane,
  padGray,
  padPixels,
  radialBlur,
  shapeBlur,
  smartBlur,
  surfaceBlur,
  touchesEdge,
} from "./blur";
import { defaultSettings, FILTER_DEFS, filterReach, settingsSummary, stackBleed } from "./index";
import { applyFilter, applyFilterStack } from "./stack";

const flat = (w: number, h: number, rgba: [number, number, number, number]): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};

const set = (img: Pixels, x: number, y: number, rgba: [number, number, number, number]) => img.data.set(rgba, (y * img.width + x) * 4);
const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));

/** Opaque random greys. */
const noisy = (w: number, h: number, spread = 100, seed = 5): Pixels => {
  const r = prng(seed);
  const img = flat(w, h, [128, 128, 128, 255]);
  for (let i = 0; i < w * h; i += 1) {
    const v = 128 + (r() * 2 - 1) * spread;
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
  }
  return img;
};

/** A black image with one white pixel in the middle: blurring it shows the kernel. */
const impulse = (size: number): Pixels => {
  const img = flat(size, size, [0, 0, 0, 255]);
  set(img, size >> 1, size >> 1, [255, 255, 255, 255]);
  return img;
};

const mean = (img: Pixels, c = 0) => {
  let s = 0;
  for (let i = c; i < img.data.length; i += 4) s += img.data[i];
  return s / (img.width * img.height);
};

const stddev = (img: Pixels, c = 0) => {
  const m = mean(img, c);
  let v = 0;
  for (let i = c; i < img.data.length; i += 4) v += (img.data[i] - m) ** 2;
  return Math.sqrt(v / (img.width * img.height));
};

/** Left half one grey, right half another. */
const step = (w: number, h: number, a: number, b: number): Pixels => {
  const img = flat(w, h, [a, a, a, 255]);
  for (let y = 0; y < h; y += 1) for (let x = w >> 1; x < w; x += 1) set(img, x, y, [b, b, b, 255]);
  return img;
};

describe("Box Blur", () => {
  it("is the plain average of the square around each pixel", () => {
    const img = noisy(24, 20);
    const out = boxBlur(img, 2);
    for (const [x, y] of [
      [10, 10],
      [5, 7],
      [0, 0],
      [23, 19],
    ]) {
      let s = 0;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          // Edges repeat.
          s += px(img, Math.min(23, Math.max(0, x + dx)), Math.min(19, Math.max(0, y + dy)))[0];
        }
      }
      expect(Math.abs(out.data[(y * 24 + x) * 4] - s / 25)).toBeLessThanOrEqual(0.51);
    }
  });

  it("leaves a flat image flat and never changes its source", () => {
    const img = flat(16, 16, [40, 90, 200, 255]);
    const out = boxBlur(img, 6);
    expect(px(out, 0, 0)).toEqual([40, 90, 200, 255]);
    expect(px(out, 8, 8)).toEqual([40, 90, 200, 255]);
    expect(px(img, 8, 8)).toEqual([40, 90, 200, 255]);
  });
});

describe("Gaussian Blur", () => {
  it("spreads a point into a true bell curve of the asked radius — small, large or huge, wherever the point is", () => {
    // Below 6 the kernel runs at full size; from 6 up, on a reduced plane.
    for (const [sigma, cx, cy] of [
      [1.5, 150, 150],
      [3, 150, 150],
      [6, 150, 150],
      [6, 147, 152],
      [7.3, 151, 150],
      [11.9, 152, 149],
      [13, 150, 150],
      [13, 151, 148],
      [22.3, 149, 153],
      [47, 150, 150],
      [47, 155, 147],
    ]) {
      const size = 301;
      let p = new Float32Array(size * size);
      p[cy * size + cx] = 1;
      p = gaussianPlane(p, size, size, sigma);
      let sum = 0;
      let mx = 0;
      let varX = 0;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          sum += p[y * size + x];
          mx += p[y * size + x] * x;
        }
      }
      mx /= sum;
      for (let y = 0; y < size; y += 1) for (let x = 0; x < size; x += 1) varX += p[y * size + x] * (x - mx) ** 2;
      expect(sum).toBeCloseTo(1, 2);
      // It stays where it was, and is as wide as asked.
      expect(Math.abs(mx - cx)).toBeLessThan(0.2);
      expect(Math.abs(Math.sqrt(varX / sum) / sigma - 1)).toBeLessThan(0.01);
      // Within 1 % of the true Gaussian's peak (1 / 2πσ²) everywhere along a line and a diagonal.
      const peak = 1 / (2 * Math.PI * sigma * sigma);
      let worst = 0;
      for (let d = -Math.round(3 * sigma); d <= Math.round(3 * sigma); d += 1) {
        if (cx + d < 0 || cx + d >= size || cy + d < 0 || cy + d >= size) continue;
        worst = Math.max(worst, Math.abs(p[cy * size + cx + d] - peak * Math.exp(-(d * d) / (2 * sigma * sigma))));
        worst = Math.max(worst, Math.abs(p[(cy + d) * size + cx + d] - peak * Math.exp(-(d * d) / (sigma * sigma))));
      }
      expect(worst / peak).toBeLessThan(0.01);
    }
  });

  it("blurs more with a larger radius", () => {
    const img = noisy(48, 48);
    const a = stddev(gaussianBlur(img, 1));
    const b = stddev(gaussianBlur(img, 4));
    const c = stddev(gaussianBlur(img, 12));
    expect(a).toBeLessThan(stddev(img));
    expect(b).toBeLessThan(a);
    expect(c).toBeLessThan(b);
    // Edges repeat, so the average barely moves.
    expect(Math.abs(mean(gaussianBlur(img, 12)) - mean(img))).toBeLessThan(4);
  });

  it("softens a shape's edge without darkening it", () => {
    // A red square on a see-through layer (stored as transparent black).
    const img = flat(40, 40, [0, 0, 0, 0]);
    for (let y = 12; y < 28; y += 1) for (let x = 12; x < 28; x += 1) set(img, x, y, [255, 0, 0, 255]);
    const out = gaussianBlur(img, 2);
    // Just outside the old edge: partly see-through, still pure red.
    const [r, g, b, a] = px(out, 10, 20);
    expect(a).toBeGreaterThan(20);
    expect(a).toBeLessThan(200);
    expect(r).toBeGreaterThanOrEqual(250);
    expect(g + b).toBe(0);
    // Far away nothing is drawn; the middle is still solid.
    expect(px(out, 0, 0)[3]).toBe(0);
    expect(px(out, 20, 20)).toEqual([255, 0, 0, 255]);
  });
});

describe("Blur and Blur More", () => {
  it("soften a little, Blur More about three times as much", () => {
    const img = impulse(15);
    const spread = (out: Pixels) => {
      let s = 0;
      let v = 0;
      for (let y = 0; y < 15; y += 1) {
        for (let x = 0; x < 15; x += 1) {
          s += out.data[(y * 15 + x) * 4];
          v += out.data[(y * 15 + x) * 4] * ((x - 7) ** 2 + (y - 7) ** 2);
        }
      }
      return v / s;
    };
    const a = spread(blurLight(img));
    const b = spread(blurMore(img));
    expect(a).toBeGreaterThan(0.5);
    expect(b / a).toBeGreaterThan(2.3);
    expect(b / a).toBeLessThan(4.2);
    // Blur reaches one pixel, Blur More two.
    expect(px(blurLight(img), 9, 7)[0]).toBe(0);
    expect(px(blurMore(img), 9, 7)[0]).toBeGreaterThan(0);
    expect(px(blurMore(img), 10, 7)[0]).toBe(0);
  });
});

describe("Average", () => {
  it("fills what is drawn with its average colour and keeps the shape", () => {
    const img = flat(4, 2, [0, 0, 0, 0]);
    set(img, 0, 0, [100, 0, 0, 255]);
    set(img, 1, 0, [200, 100, 0, 255]);
    const out = averageBlur(img);
    expect(px(out, 0, 0)).toEqual([150, 50, 0, 255]);
    expect(px(out, 1, 0)).toEqual([150, 50, 0, 255]);
    expect(px(out, 3, 1)).toEqual([0, 0, 0, 0]);
  });

  it("with a selection, averages only what is selected", () => {
    const img = step(8, 4, 0, 200);
    const mask = new Uint8ClampedArray(32);
    for (let y = 0; y < 4; y += 1) for (let x = 4; x < 8; x += 1) mask[y * 8 + x] = 255;
    const out = applyFilterStack(img, [{ settings: { kind: "average" }, blendMode: "normal", opacity: 100 }], mask);
    // The selected half averages to itself; the rest is untouched.
    expect(px(out, 6, 2)).toEqual([200, 200, 200, 255]);
    expect(px(out, 1, 2)).toEqual([0, 0, 0, 255]);
  });
});

describe("Motion Blur", () => {
  it("streaks a point along the angle, the asked distance long", () => {
    const img = impulse(41);
    const flatOut = motionBlur(img, 0, 9);
    // Horizontal: nine pixels share the light, nothing above or below.
    for (let dx = -4; dx <= 4; dx += 1) expect(px(flatOut, 20 + dx, 20)[0]).toBeCloseTo(255 / 9, 0);
    expect(px(flatOut, 26, 20)[0]).toBe(0);
    expect(px(flatOut, 20, 19)[0]).toBe(0);
    // Vertical.
    const up = motionBlur(img, 90, 9);
    for (let dy = -4; dy <= 4; dy += 1) expect(px(up, 20, 20 + dy)[0]).toBeCloseTo(255 / 9, 0);
    expect(px(up, 21, 20)[0]).toBe(0);
    // 45°: up and to the right (angles run anticlockwise).
    const diag = motionBlur(img, 45, 11);
    expect(px(diag, 23, 17)[0]).toBeGreaterThan(10);
    expect(px(diag, 17, 23)[0]).toBeGreaterThan(10);
    expect(px(diag, 23, 23)[0]).toBe(0);
    expect(px(diag, 17, 17)[0]).toBe(0);
  });

  it("keeps the total light, and a long blur (sheared rows) matches a direct sum", () => {
    const W = 70;
    const H = 50;
    const r = prng(11);
    const p = new Float32Array(W * H);
    for (let i = 0; i < p.length; i += 1) p[i] = r() * 255;
    const angle = 25;
    const length = 40;
    const out = motionPlane(p.slice(), W, H, angle, length);
    // Direct: average along the line, one step across at a time.
    const t = (angle * Math.PI) / 180;
    const slope = -Math.sin(t) / Math.cos(t);
    const steps = length * Math.cos(t);
    const half = (steps - 1) / 2;
    const m = Math.floor(half);
    const frac = half - m;
    const at = (x: number, y: number) => {
      const xx = Math.min(W - 1, Math.max(0, x));
      const yy = Math.min(H - 1, Math.max(0, y));
      const y0 = Math.floor(yy);
      const y1 = Math.min(H - 1, y0 + 1);
      return p[y0 * W + xx] * (1 - (yy - y0)) + p[y1 * W + xx] * (yy - y0);
    };
    let worst = 0;
    // Away from the left and right edges, where the two treat the repeated edge differently.
    for (let y = 2; y < H - 2; y += 3) {
      for (let x = m + 2; x < W - m - 2; x += 3) {
        let s = 0;
        for (let k = -m - 1; k <= m + 1; k += 1) s += at(x + k, y + slope * k) * (Math.abs(k) > m ? frac : 1);
        worst = Math.max(worst, Math.abs(out[y * W + x] - s / (2 * half + 1)));
      }
    }
    // Shearing interpolates twice, so it is very slightly softer — within a few levels on pure noise.
    expect(worst).toBeLessThan(12);
    expect(worst).toBeGreaterThan(0);
    const sum = (a: Float32Array) => a.reduce((x, y) => x + y, 0);
    expect(sum(out) / sum(p)).toBeCloseTo(1, 1);
  });

  it("smooths along its direction only", () => {
    // Vertical stripes: a vertical blur leaves them, a horizontal one mixes them.
    const img = flat(40, 40, [0, 0, 0, 255]);
    for (let y = 0; y < 40; y += 1) for (let x = 0; x < 40; x += 1) if ((x >> 2) % 2) set(img, x, y, [255, 255, 255, 255]);
    expect(Array.from(motionBlur(img, 90, 30).data)).toEqual(Array.from(img.data));
    // Eight pixels is one whole stripe period: away from the edges it comes out an even grey.
    const across = motionBlur(img, 0, 8);
    for (let x = 6; x < 34; x += 1) expect(Math.abs(px(across, x, 20)[0] - 127.5)).toBeLessThanOrEqual(1);
  });
});

describe("Radial Blur", () => {
  const dot = (): Pixels => {
    const img = flat(61, 61, [0, 0, 0, 255]);
    // A dot straight to the right of the centre.
    for (let y = 29; y <= 31; y += 1) for (let x = 49; x <= 51; x += 1) set(img, x, y, [255, 255, 255, 255]);
    return img;
  };

  it("Spin smears along the circle, Zoom along the radius", () => {
    const img = dot();
    const spin = radialBlur(img, { amount: 40, method: "spin", quality: "good", cx: 30, cy: 30 });
    // 15° round the circle of radius 20 from the dot: lit by Spin.
    const a = (15 * Math.PI) / 180;
    const sx = Math.round(30 + 20 * Math.cos(a));
    const sy = Math.round(30 + 20 * Math.sin(a));
    expect(px(spin, sx, sy)[0]).toBeGreaterThan(15);
    // Further out along the radius: Spin leaves it dark.
    expect(px(spin, 56, 30)[0]).toBe(0);

    const zoom = radialBlur(img, { amount: 40, method: "zoom", quality: "good", cx: 30, cy: 30 });
    expect(px(zoom, 54, 30)[0]).toBeGreaterThan(15);
    expect(px(zoom, 46, 30)[0]).toBeGreaterThan(15);
    expect(px(zoom, sx, sy + 2)[0]).toBe(0);
  });

  it("leaves the centre sharp and follows the centre it is given", () => {
    const img = noisy(40, 40);
    const out = radialBlur(img, { amount: 30, method: "zoom", quality: "best", cx: 10, cy: 12 });
    expect(px(out, 10, 12)).toEqual(px(img, 10, 12));
    expect(px(out, 35, 35)).not.toEqual(px(img, 35, 35));
    // The catalogue places the centre from 0–1 fractions.
    const viaStack = applyFilter(img, { kind: "radialBlur", amount: 30, method: "zoom", quality: "best", centerX: 10.5 / 40, centerY: 12.5 / 40 });
    expect(Array.from(viaStack.data)).toEqual(Array.from(out.data));
  });

  it("every quality blurs; none changes a flat image", () => {
    const img = noisy(32, 32);
    for (const quality of ["draft", "good", "best"] as const) {
      expect(stddev(radialBlur(img, { amount: 60, method: "spin", quality, cx: 16, cy: 16 }))).toBeLessThan(stddev(img) * 0.8);
      const same = radialBlur(flat(16, 16, [9, 99, 199, 255]), { amount: 100, method: "zoom", quality, cx: 3, cy: 4 });
      expect(px(same, 12, 12)).toEqual([9, 99, 199, 255]);
    }
  });
});

describe("Shape Blur", () => {
  it("offers twelve shapes, each a real kernel", () => {
    expect(BLUR_SHAPES).toHaveLength(12);
    for (const s of BLUR_SHAPES) {
      const K = makeKernel(12, s.inside);
      expect(K.sum).toBeGreaterThan(20);
      expect(K.r).toBe(12);
    }
    // The square is the whole window: the same as a box blur.
    const img = noisy(30, 30);
    const a = shapeBlur(img, 3, "square");
    const b = boxBlur(img, 3);
    for (let i = 0; i < a.data.length; i += 1) expect(Math.abs(a.data[i] - b.data[i])).toBeLessThanOrEqual(1);
  });

  it("spreads a point of light into the shape", () => {
    const img = impulse(41);
    const ring = shapeBlur(img, 10, "ring");
    // A ring: lit on the circle, dark in the middle and outside.
    expect(px(ring, 20 + 8, 20)[0]).toBeGreaterThan(0);
    expect(px(ring, 20, 20 - 8)[0]).toBeGreaterThan(0);
    expect(px(ring, 20, 20)[0]).toBe(0);
    expect(px(ring, 20 + 13, 20)[0]).toBe(0);
    // Not mirrored: a heart's notch is at the top, its point at the bottom.
    const heart = shapeBlur(img, 10, "heart");
    expect(px(heart, 20, 20 - 8)[0]).toBe(0);
    expect(px(heart, 20, 20 + 6)[0]).toBeGreaterThan(0);
    const cross = shapeBlur(img, 10, "cross");
    expect(px(cross, 20 + 9, 20)[0]).toBeGreaterThan(0);
    expect(px(cross, 20 + 8, 20 + 8)[0]).toBe(0);
  });

  it("matches a brute-force convolution with the same coverage", () => {
    const W = 26;
    const H = 22;
    const img = noisy(W, H, 120, 3);
    const star = BLUR_SHAPES.find((s) => s.shape === "star")!;
    const out = shapeBlur(img, 5, "star");
    const { r, cov } = kernelCoverage(5, star.inside);
    const size = 2 * r + 1;
    const total = cov.reduce((a, b) => a + b, 0);
    for (const [x, y] of [
      [13, 11],
      [2, 3],
      [24, 20],
      [0, 10],
    ]) {
      let s = 0;
      for (let j = 0; j < size; j += 1) {
        for (let i = 0; i < size; i += 1) {
          // A convolution: the kernel is mirrored about the pixel.
          s += cov[j * size + i] * px(img, Math.min(W - 1, Math.max(0, x - (i - r))), Math.min(H - 1, Math.max(0, y - (j - r))))[0];
        }
      }
      expect(Math.abs(px(out, x, y)[0] - s / total)).toBeLessThanOrEqual(0.6);
    }
  });

  it("costs no more for a huge radius, and still blurs to the mean", () => {
    const img = noisy(120, 90);
    const started = Date.now();
    const out = shapeBlur(img, 400, "circle");
    expect(Date.now() - started).toBeLessThan(2000);
    expect(stddev(out)).toBeLessThan(6);
    expect(mean(out)).toBeCloseTo(mean(img), -1);
  });
});

describe("Lens Blur", () => {
  const base = { ...(defaultSettings("lensBlur") as Extract<FilterSettings, { kind: "lensBlur" }>), seed: 4 };

  it("spreads a point into the iris: a polygon, rounder with Blade Curvature, turned by Rotation", () => {
    const tri = irisInside(3, 0, 0);
    // A triangle pointing up: its tip is in, the same height at the bottom is out.
    expect(tri(0, -0.9)).toBe(true);
    expect(tri(0, 0.9)).toBe(false);
    // Turned half a turn it points down; fully curved it is a circle.
    expect(irisInside(3, 0, 180)(0, 0.9)).toBe(true);
    expect(irisInside(3, 1, 0)(0, 0.9)).toBe(true);

    const img = impulse(41);
    const out = lensBlur(img, { ...base, blades: 3, radius: 10 });
    expect(px(out, 20, 20 - 8)[0]).toBeGreaterThan(0);
    expect(px(out, 20, 20 + 8)[0]).toBe(0);
  });

  it("Specular Highlights keep bright points bright", () => {
    const img = flat(41, 41, [60, 60, 60, 255]);
    for (let y = 19; y <= 21; y += 1) for (let x = 19; x <= 21; x += 1) set(img, x, y, [255, 255, 255, 255]);
    const plain = lensBlur(img, { ...base, radius: 8 });
    const bright = lensBlur(img, { ...base, radius: 8, brightness: 80, threshold: 200 });
    expect(px(bright, 20, 20)[0]).toBeGreaterThan(px(plain, 20, 20)[0] + 20);
    // Away from the highlight nothing is brighter; at Threshold 255 there are no highlights at all.
    expect(px(bright, 2, 2)).toEqual(px(plain, 2, 2));
    expect(Array.from(lensBlur(img, { ...base, radius: 8, brightness: 100, threshold: 255 }).data)).toEqual(Array.from(plain.data));
  });

  it("with a depth map, blurs by distance from the focal plane", () => {
    // Left half solid (depth 255), right half half-transparent (depth 128); the picture is noise.
    const img = noisy(60, 30, 100, 8);
    for (let y = 0; y < 30; y += 1) for (let x = 30; x < 60; x += 1) img.data[(y * 60 + x) * 4 + 3] = 128;
    const half = (out: Pixels, x0: number) => {
      const part = flat(20, 20, [0, 0, 0, 255]);
      for (let y = 0; y < 20; y += 1) for (let x = 0; x < 20; x += 1) set(part, x, y, px(out, x0 + x, 5 + y) as [number, number, number, number]);
      return stddev(part);
    };
    const focusLeft = lensBlur(img, { ...base, radius: 6, depthSource: "transparency", focalDistance: 255 });
    expect(half(focusLeft, 5)).toBeGreaterThan(half(focusLeft, 35) * 2);
    const focusRight = lensBlur(img, { ...base, radius: 6, depthSource: "transparency", focalDistance: 128 });
    expect(half(focusRight, 35)).toBeGreaterThan(half(focusRight, 5) * 2);
    // Invert swaps near and far.
    const inverted = lensBlur(img, { ...base, radius: 6, depthSource: "transparency", focalDistance: 0, invertDepth: true });
    expect(half(inverted, 5)).toBeGreaterThan(half(inverted, 35) * 2);
  });

  it("adds its noise after the blur, the same every time", () => {
    const img = flat(24, 24, [120, 120, 120, 255]);
    const a = lensBlur(img, { ...base, radius: 4, noiseAmount: 20 });
    const b = lensBlur(img, { ...base, radius: 4, noiseAmount: 20 });
    expect(stddev(a)).toBeGreaterThan(5);
    expect(Array.from(a.data)).toEqual(Array.from(b.data));
    expect(stddev(lensBlur(img, { ...base, radius: 4 }))).toBe(0);
  });
});

describe("Surface Blur", () => {
  it("smooths tone within the threshold and keeps a hard edge exact", () => {
    // A step of 100 levels with ±6 of noise on each side.
    const img = step(40, 24, 60, 160);
    const r = prng(2);
    for (let i = 0; i < 40 * 24; i += 1) {
      const n = Math.round((r() * 2 - 1) * 6);
      img.data[i * 4] += n;
      img.data[i * 4 + 1] += n;
      img.data[i * 4 + 2] += n;
    }
    const out = surfaceBlur(img, 5, 15);
    // Each side is flatter…
    const side = (im: Pixels, x0: number) => {
      const part = flat(12, 16, [0, 0, 0, 255]);
      for (let y = 0; y < 16; y += 1) for (let x = 0; x < 12; x += 1) set(part, x, y, px(im, x0 + x, 4 + y) as [number, number, number, number]);
      return stddev(part);
    };
    expect(side(out, 3)).toBeLessThan(side(img, 3) * 0.5);
    expect(side(out, 25)).toBeLessThan(side(img, 25) * 0.5);
    // …and the edge has not moved or softened: neighbours across it still differ by about 100.
    expect(px(out, 20, 12)[0] - px(out, 19, 12)[0]).toBeGreaterThan(90);
  });

  it("matches the definition: weights fall to zero at 2.5 × threshold", () => {
    const img = noisy(20, 16, 60, 9);
    const radius = 3;
    const threshold = 12;
    const out = surfaceBlur(img, radius, threshold);
    for (const [x, y] of [
      [10, 8],
      [0, 0],
      [19, 15],
      [4, 13],
    ]) {
      const v0 = px(img, x, y)[0];
      let sv = 0;
      let sw = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          if (x + dx < 0 || x + dx >= 20 || y + dy < 0 || y + dy >= 16) continue;
          const v = px(img, x + dx, y + dy)[0];
          const w = Math.max(0, 1 - Math.abs(v - v0) / (2.5 * threshold));
          sv += w * v;
          sw += w;
        }
      }
      expect(Math.abs(px(out, x, y)[0] - sv / sw)).toBeLessThanOrEqual(0.6);
    }
  });

  it("a high threshold blurs everything; see-through pixels are ignored and stay see-through", () => {
    const img = noisy(24, 24, 40);
    expect(stddev(surfaceBlur(img, 6, 255))).toBeLessThan(stddev(img) * 0.35);
    const holed = flat(8, 8, [200, 200, 200, 255]);
    set(holed, 4, 4, [0, 0, 0, 0]);
    const out = surfaceBlur(holed, 2, 255);
    expect(px(out, 4, 4)).toEqual([0, 0, 0, 0]);
    expect(px(out, 3, 4)).toEqual([200, 200, 200, 255]);
  });
});

describe("Smart Blur", () => {
  const scene = () => {
    const img = step(40, 24, 70, 170);
    const r = prng(6);
    for (let i = 0; i < 40 * 24; i += 1) {
      const n = Math.round((r() * 2 - 1) * 8);
      img.data[i * 4] += n;
      img.data[i * 4 + 1] += n;
      img.data[i * 4 + 2] += n;
    }
    return img;
  };

  it("flattens similar tone and leaves the edge; higher quality is smoother", () => {
    const img = scene();
    const low = smartBlur(img, { radius: 4, threshold: 25, quality: "low", mode: "normal" });
    const high = smartBlur(img, { radius: 4, threshold: 25, quality: "high", mode: "normal" });
    const left = (im: Pixels) => {
      const part = flat(14, 16, [0, 0, 0, 255]);
      for (let y = 0; y < 16; y += 1) for (let x = 0; x < 14; x += 1) set(part, x, y, px(im, 2 + x, 4 + y) as [number, number, number, number]);
      return stddev(part);
    };
    expect(left(low)).toBeLessThan(left(img) * 0.5);
    expect(left(high)).toBeLessThan(left(low));
    expect(px(low, 20, 12)[0] - px(low, 19, 12)[0]).toBeGreaterThan(85);
    // A threshold below the noise leaves it alone.
    const none = smartBlur(img, { radius: 4, threshold: 0.1, quality: "low", mode: "normal" });
    expect(Array.from(none.data)).toEqual(Array.from(img.data));
  });

  it("Edge Only draws the edges white on black; Overlay Edge draws them over the result", () => {
    const img = scene();
    const edges = smartBlur(img, { radius: 4, threshold: 25, quality: "medium", mode: "edgeOnly" });
    expect(px(edges, 20, 12)).toEqual([255, 255, 255, 255]);
    expect(px(edges, 5, 12)).toEqual([0, 0, 0, 255]);
    expect(px(edges, 34, 12)).toEqual([0, 0, 0, 255]);
    const overlay = smartBlur(img, { radius: 4, threshold: 25, quality: "medium", mode: "overlayEdge" });
    expect(px(overlay, 20, 12)).toEqual([255, 255, 255, 255]);
    expect(px(overlay, 5, 12)[0]).toBeGreaterThan(55);
    expect(px(overlay, 5, 12)[0]).toBeLessThan(85);
  });
});

describe("Room for a blur to spread", () => {
  it("pads pixels with transparency and masks with their edge", () => {
    const img = flat(2, 2, [10, 20, 30, 255]);
    const padded = padPixels(img, 3);
    expect([padded.width, padded.height]).toEqual([8, 8]);
    expect(px(padded, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(px(padded, 3, 3)).toEqual([10, 20, 30, 255]);
    expect(px(padded, 4, 4)).toEqual([10, 20, 30, 255]);
    expect(px(padded, 5, 4)).toEqual([0, 0, 0, 0]);
    expect(padPixels(img, 0)).toBe(img);
    const mask = padGray(new Uint8ClampedArray([255, 0, 255, 0]), 2, 2, 1);
    expect(Array.from(mask)).toEqual([255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 255, 255, 0, 0]);
  });

  it("knows which filters spread, and how far", () => {
    const reach = (s: FilterSettings, scale = 1) => filterReach(s, scale, 200, 100);
    expect(reach({ kind: "gaussianBlur", radius: 4 })).toBe(12);
    expect(reach({ kind: "gaussianBlur", radius: 4 }, 2)).toBe(24);
    expect(reach({ kind: "boxBlur", radius: 7 })).toBe(7);
    expect(reach({ kind: "motionBlur", angle: 30, distance: 40 })).toBe(20);
    expect(reach({ kind: "radialBlur", amount: 50, method: "zoom", quality: "good", centerX: 0.5, centerY: 0.5 })).toBe(25);
    for (const kind of ["average", "surfaceBlur", "smartBlur", "median", "addNoise", "despeckle"] as const) expect(reach(defaultSettings(kind))).toBe(0);
    const stack = [{ settings: { kind: "gaussianBlur", radius: 4 } as FilterSettings }, { settings: { kind: "boxBlur", radius: 7 } as FilterSettings }];
    expect(stackBleed(stack, 1, 200, 100)).toBe(19);
    expect(stackBleed([{ settings: { kind: "boxBlur", radius: 2000 } }], 1, 200, 100)).toBe(512);
    expect(stackBleed([{ settings: { kind: "median", radius: 9 } }], 1, 200, 100)).toBe(0);
  });

  it("a padded blur spreads outwards instead of piling up at the edge", () => {
    const img = flat(10, 10, [255, 0, 0, 255]);
    const pad = stackBleed([{ settings: { kind: "gaussianBlur", radius: 2 } }], 1, 10, 10);
    const out = applyFilterStack(padPixels(img, pad), [{ settings: { kind: "gaussianBlur", radius: 2 }, blendMode: "normal", opacity: 100 }], null, 1, pad);
    expect(out.width).toBe(10 + 2 * pad);
    // Outside the old box: a red haze. On the old edge: about half there.
    expect(px(out, pad - 2, pad + 5)[3]).toBeGreaterThan(10);
    expect(px(out, pad - 2, pad + 5)[0]).toBeGreaterThan(250);
    expect(px(out, pad, pad + 5)[3]).toBeGreaterThan(110);
    expect(px(out, pad, pad + 5)[3]).toBeLessThan(180);
    expect(px(out, 0, 0)[3]).toBe(0);
  });

  it("tells whether anything is drawn near the edge", () => {
    const img = flat(20, 20, [0, 0, 0, 0]);
    set(img, 10, 10, [1, 2, 3, 255]);
    expect(touchesEdge(img, 5)).toBe(false);
    expect(touchesEdge(img, 12)).toBe(true);
    set(img, 19, 3, [1, 2, 3, 40]);
    expect(touchesEdge(img, 1)).toBe(true);
  });

  it("shrinks the whole layer for the dialog preview", () => {
    const img = step(400, 100, 0, 200);
    const { img: small, scale } = fitPixels(img, 168);
    expect(scale).toBeCloseTo(1 / 3);
    expect([small.width, small.height]).toEqual([134, 34]);
    expect(px(small, 10, 10)).toEqual([0, 0, 0, 255]);
    expect(px(small, 120, 10)).toEqual([200, 200, 200, 255]);
    expect(fitPixels(flat(50, 50, [1, 1, 1, 255]), 168).scale).toBe(1);
  });
});

describe("The blur catalogue", () => {
  const BLURS = ["average", "blur", "blurMore", "boxBlur", "gaussianBlur", "lensBlur", "motionBlur", "radialBlur", "shapeBlur", "smartBlur", "surfaceBlur"];

  it("lists every Photoshop Blur filter, in menu order, each with defaults that run", () => {
    expect(FILTER_DEFS.filter((d) => d.group === "blur").map((d) => d.kind)).toEqual(BLURS);
    const img = noisy(24, 24);
    for (const def of FILTER_DEFS.filter((d) => d.group === "blur")) {
      const s = defaultSettings(def.kind);
      expect(s.kind).toBe(def.kind);
      expect(settingsSummary(s).length).toBeGreaterThan(0);
      const out = applyFilter(img, s);
      expect([out.width, out.height, out.data.length]).toEqual([24, 24, img.data.length]);
      // Opaque in, opaque out.
      for (let i = 3; i < out.data.length; i += 4) expect(out.data[i]).toBe(255);
    }
    expect(FILTER_DEFS.filter((d) => d.group === "blur" && !d.hasDialog).map((d) => d.kind)).toEqual(["average", "blur", "blurMore"]);
  });

  it("scales lengths to the layer's resolution, not thresholds", () => {
    const img = noisy(40, 40);
    const twice = applyFilter(img, { kind: "gaussianBlur", radius: 2 }, 2);
    expect(Array.from(twice.data)).toEqual(Array.from(gaussianBlur(img, 4).data));
    const motion = applyFilter(img, { kind: "motionBlur", angle: 0, distance: 5 }, 3);
    expect(Array.from(motion.data)).toEqual(Array.from(motionBlur(img, 0, 15).data));
    const surface = applyFilter(img, { kind: "surfaceBlur", radius: 2, threshold: 20 }, 2);
    expect(Array.from(surface.data)).toEqual(Array.from(surfaceBlur(img, 4, 20).data));
  });

  it("works as a smart filter: blended, masked, stacked with noise", () => {
    const img = step(20, 10, 0, 255);
    const blur = { settings: { kind: "gaussianBlur", radius: 3 } as FilterSettings, blendMode: "normal" as const, opacity: 50 };
    const half = applyFilterStack(img, [blur]);
    const full = applyFilterStack(img, [{ ...blur, opacity: 100 }]);
    // Half opacity sits halfway between the original and the blurred.
    expect(px(half, 9, 5)[0]).toBeCloseTo((px(img, 9, 5)[0] + px(full, 9, 5)[0]) / 2, -0.5);
    const mask = new Uint8ClampedArray(200);
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 20; x += 1) mask[y * 20 + x] = 255;
    const masked = applyFilterStack(img, [{ ...blur, opacity: 100 }], mask);
    expect(px(masked, 9, 2)).toEqual(px(full, 9, 2));
    expect(px(masked, 9, 8)).toEqual(px(img, 9, 8));
    const stacked = applyFilterStack(img, [
      { ...blur, opacity: 100 },
      { settings: { kind: "addNoise", amount: 10, distribution: "uniform", monochromatic: true, seed: 3 }, blendMode: "normal", opacity: 100 },
    ]);
    expect(Array.from(stacked.data)).not.toEqual(Array.from(full.data));
  });
});
