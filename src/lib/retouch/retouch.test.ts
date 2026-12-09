import { describe, expect, it } from "vitest";
import type { Rgba } from "../fill/blend";
import { contentAwareFill } from "../fill/contentAware";
import { applyAffine, cloneMap, hoverMap, sourceTransform, strokeAnchor } from "./clone";
import type { CloneSource } from "./clone";
import { DEFAULT_CLONE, DEFAULT_HEAL, normalizeClone, normalizeHeal } from "./settings";
import { detailKept, dilate, healIn, maskBounds, membrane, proximityOffset, spotHeal } from "./heal";
import { cropGrey, cropRgba, pasteRgba } from "./source";

const T0 = { scaleX: 100, scaleY: 100, angle: 0, flipX: false, flipY: false };
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

/* ---------- pictures to heal ---------- */

const rgba = (w: number, h: number, f: (x: number, y: number) => [number, number, number]): Rgba => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const [r, g, b] = f(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
};

/** A disc of coverage, 255 inside. */
const disc = (w: number, h: number, cx: number, cy: number, r: number) => {
  const cov = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= r) cov[y * w + x] = 255;
  return cov;
};

/** Deterministic noise in [-1, 1]. */
const noise = (x: number, y: number) => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
  return (s - Math.floor(s)) * 2 - 1;
};

/** Largest difference of the red channel from `ref` over the covered pixels. */
const worst = (img: Rgba, cov: Uint8ClampedArray, ref: (x: number, y: number) => number) => {
  let m = 0;
  for (let i = 0; i < cov.length; i += 1) {
    if (!cov[i]) continue;
    const x = i % img.width;
    const y = (i - x) / img.width;
    m = Math.max(m, Math.abs(img.data[i * 4] - ref(x, y)));
  }
  return m;
};

const stdDev = (img: Rgba, cov: Uint8ClampedArray) => {
  const v: number[] = [];
  for (let i = 0; i < cov.length; i += 1) if (cov[i]) v.push(img.data[i * 4]);
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
};

/** A smooth left-to-right gradient with a dark blemish in the middle. */
const blemished = () => {
  const W = 64;
  const H = 48;
  const tone = (x: number) => 80 + x * 2;
  const cov = disc(W, H, 32, 24, 5);
  const img = rgba(W, H, (x, y) => (Math.hypot(x + 0.5 - 32, y + 0.5 - 24) <= 4 ? [10, 10, 10] : [tone(x), tone(x) - 20, tone(x) - 40]));
  return { W, H, img, cov, tone };
};

/* ---------- the clone map ---------- */

describe("Clone Stamp geometry", () => {
  it("copies from the source point, offset by how far the brush has moved from where the stroke began", () => {
    const map = cloneMap({ x: 10, y: 20 }, { x: 50, y: 50 }, T0);
    close(applyAffine(map, 50, 50), { x: 10, y: 20 });
    close(applyAffine(map, 53, 46), { x: 13, y: 16 });
  });

  it("lays the sample down scaled, rotated and flipped by the Clone Source transform", () => {
    // 200%: the sample is drawn twice as big, so moving 2 mm reads 1 mm of source.
    const big = cloneMap({ x: 0, y: 0 }, { x: 0, y: 0 }, { ...T0, scaleX: 200, scaleY: 200 });
    close(applyAffine(big, 2, 4), { x: 1, y: 2 });
    // Rotated 90°: what lies to the right of the source shows below the brush.
    const turned = cloneMap({ x: 0, y: 0 }, { x: 0, y: 0 }, { ...T0, angle: 90 });
    close(applyAffine(turned, 0, 1), { x: 1, y: 0 });
    // Flipped: left and right swap.
    const flipped = cloneMap({ x: 5, y: 5 }, { x: 0, y: 0 }, { ...T0, flipX: true });
    close(applyAffine(flipped, 1, 1), { x: 4, y: 6 });
    // And the transform round-trips.
    const t = sourceTransform({ ...T0, scaleX: 150, scaleY: 80, angle: 30, flipY: true });
    const m = cloneMap({ x: 0, y: 0 }, { x: 0, y: 0 }, { ...T0, scaleX: 150, scaleY: 80, angle: 30, flipY: true });
    const p = applyAffine(t, 3, -2);
    close(applyAffine(m, p.x, p.y), { x: 3, y: -2 });
  });

  it("Aligned keeps the offset from stroke to stroke; unaligned starts each stroke at the source again", () => {
    const src: CloneSource = { designId: "d", point: { x: 10, y: 10 }, anchor: null };
    const first = strokeAnchor(src, { x: 40, y: 40 }, true);
    expect(first.dest).toEqual({ x: 40, y: 40 });
    expect(first.next.anchor).toEqual({ x: 40, y: 40 });
    // The next stroke, elsewhere, still reads 30 mm up and left.
    const second = strokeAnchor(first.next, { x: 60, y: 45 }, true);
    expect(second.dest).toEqual({ x: 40, y: 40 });
    close(applyAffine(cloneMap(src.point, second.dest, T0), 60, 45), { x: 30, y: 15 });

    const loose = strokeAnchor(first.next, { x: 60, y: 45 }, false);
    expect(loose.dest).toEqual({ x: 60, y: 45 });
    expect(loose.next.anchor).toBeNull();
    close(applyAffine(cloneMap(src.point, loose.dest, T0), 60, 45), { x: 10, y: 10 });
  });

  it("before a stroke, the source sits under the brush; once aligned, it keeps its offset", () => {
    const s = { ...DEFAULT_CLONE, aligned: true };
    const fresh: CloneSource = { designId: "d", point: { x: 10, y: 10 }, anchor: null };
    close(applyAffine(hoverMap(fresh, { x: 70, y: 5 }, s), 70, 5), { x: 10, y: 10 });
    const anchored: CloneSource = { ...fresh, anchor: { x: 40, y: 40 } };
    close(applyAffine(hoverMap(anchored, { x: 70, y: 5 }, s), 70, 5), { x: 40, y: -25 });
  });
});

/* ---------- settings ---------- */

describe("retouch settings", () => {
  it("fall back field by field and keep values in range", () => {
    expect(normalizeClone(undefined)).toEqual(DEFAULT_CLONE);
    expect(normalizeClone({ mode: "bogus", sample: "all", scaleX: 9000, angle: -400, aligned: false, overlayOpacity: 0 })).toMatchObject({
      mode: "normal",
      sample: "all",
      scaleX: 400,
      angle: -180,
      aligned: false,
      overlayOpacity: 1,
    });
    expect(normalizeHeal(null)).toEqual(DEFAULT_HEAL);
    expect(normalizeHeal({ type: "proximity", mode: "replace", diffusion: 9.6, sampleAll: true })).toEqual({
      type: "proximity",
      mode: "replace",
      diffusion: 7,
      sampleAll: true,
    });
    expect(normalizeHeal({ type: "nope", diffusion: -1 })).toMatchObject({ type: DEFAULT_HEAL.type, diffusion: 1 });
  });
});

/* ---------- healing ---------- */

describe("the healing membrane", () => {
  it("is flat inside a flat edge, and a ramp inside a ramp", () => {
    const W = 40;
    const H = 30;
    const hole = new Uint8Array(W * H);
    for (let y = 8; y < 22; y += 1) for (let x = 10; x < 30; x += 1) hole[y * W + x] = 1;
    const flat = new Float32Array(W * H * 4).fill(25);
    const u = membrane(flat, hole, W, H);
    for (let i = 0; i < W * H; i += 1) if (hole[i]) expect(u[i * 4]).toBeCloseTo(25, 1);

    // A linear ramp is harmonic, so the membrane reproduces it.
    const ramp = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i += 1) ramp[i * 4] = hole[i] ? 0 : (i % W) * 3;
    const v = membrane(ramp, hole, W, H);
    for (let i = 0; i < W * H; i += 1) if (hole[i]) expect(Math.abs(v[i * 4] - (i % W) * 3)).toBeLessThan(1);
  });

  it("solves large spots too (coarse to fine)", () => {
    const W = 120;
    const H = 100;
    const hole = new Uint8Array(W * H);
    for (let y = 10; y < 90; y += 1) for (let x = 10; x < 110; x += 1) hole[y * W + x] = 1;
    const ramp = new Float32Array(W * H * 4);
    for (let i = 0; i < W * H; i += 1) ramp[i * 4 + 1] = hole[i] ? 0 : Math.floor(i / W) * 2;
    const v = membrane(ramp, hole, W, H);
    let err = 0;
    for (let i = 0; i < W * H; i += 1) if (hole[i]) err = Math.max(err, Math.abs(v[i * 4 + 1] - Math.floor(i / W) * 2));
    expect(err).toBeLessThan(3);
  });

  it("matches a copied patch's tone to where it lands", () => {
    // The candidate is the right texture but 40 levels too bright: healing takes the brightness away.
    const W = 30;
    const H = 30;
    const img = rgba(W, H, () => [100, 100, 100]);
    const hole = new Uint8Array(W * H);
    for (let y = 10; y < 20; y += 1) for (let x = 10; x < 20; x += 1) hole[y * W + x] = 1;
    const px = new Float32Array(W * H * 4).fill(140);
    const out = healIn(img, { px, defined: new Uint8Array(W * H).fill(1) }, hole, 1);
    for (let i = 0; i < W * H; i += 1) if (hole[i]) expect(Math.abs(out.data[i * 4] - 100)).toBeLessThanOrEqual(1);
  });
});

describe("masks", () => {
  it("dilates by a square neighbourhood and finds bounds", () => {
    const m = new Uint8Array(25);
    m[12] = 1;
    const d = dilate(m, 5, 5, 1);
    expect([...d].filter(Boolean).length).toBe(9);
    expect(maskBounds(d, 5, 5)).toEqual({ x0: 1, y0: 1, x1: 4, y1: 4 });
    expect(maskBounds(new Uint8Array(4), 2, 2)).toBeNull();
  });
});

describe("Spot Healing types", () => {
  it("Proximity Match picks a nearby patch with matching surroundings", () => {
    const { W, H, img, cov } = blemished();
    const hole = dilate(Uint8Array.from(cov, (v) => (v ? 1 : 0)), W, H, 1);
    const off = proximityOffset(img, hole);
    expect(off).not.toBeNull();
    // On a left-to-right gradient, the best match is straight up or down.
    expect(Math.abs(off!.dx)).toBeLessThanOrEqual(Math.abs(off!.dy));
  });

  it.each(["proximity", "texture", "content-aware"] as const)("%s removes a blemish from a gradient", async (type) => {
    const { img, cov, tone } = blemished();
    const out = await spotHeal({
      img,
      cov,
      type,
      diffusion: 4,
      seed: 7,
      runContentAware: async (input) => contentAwareFill(input),
    });
    // The black spot is gone: what is there now follows the gradient.
    expect(worst(out, cov, (x) => tone(x))).toBeLessThan(type === "proximity" ? 8 : 20);
    // Pixels away from the spot are untouched.
    expect(out.data[0]).toBe(img.data[0]);
  });

  it("Diffusion trades kept grain for smoothness; Replace keeps the grain", async () => {
    // A grainy picture with a spot: low diffusion keeps more of the grain than high.
    const W = 64;
    const H = 48;
    const cov = disc(W, H, 32, 24, 7);
    const img = rgba(W, H, (x, y) => {
      if (cov[y * W + x]) return [0, 0, 0];
      const v = 128 + noise(x, y) * 40;
      return [v, v, v];
    });
    const heal = (diffusion: number, keepDetail = false) => spotHeal({ img, cov, type: "proximity", diffusion, keepDetail });
    const low = stdDev(await heal(1), cov);
    const high = stdDev(await heal(7), cov);
    const replace = stdDev(await heal(7, true), cov);
    expect(low).toBeGreaterThan(high * 1.3);
    expect(replace).toBeCloseTo(low, 0);
    expect(detailKept(1)).toBe(1);
    expect(detailKept(7)).toBeLessThan(detailKept(4));
  });

  it("falls back to a smooth fill when there is nothing around the spot to copy", async () => {
    const W = 12;
    const H = 12;
    const img = rgba(W, H, () => [60, 60, 60]);
    const cov = new Uint8ClampedArray(W * H);
    for (let y = 3; y < 9; y += 1) for (let x = 3; x < 9; x += 1) cov[y * W + x] = 255;
    img.data.set([255, 0, 0, 255], (5 * W + 5) * 4);
    const out = await spotHeal({ img, cov, type: "texture", diffusion: 5 });
    expect(worst(out, cov, () => 60)).toBeLessThanOrEqual(2);
    // And a spot as big as the picture is left alone rather than blacked out.
    const all = await spotHeal({ img, cov: new Uint8ClampedArray(W * H).fill(255), type: "proximity", diffusion: 5 });
    expect([...all.data]).toEqual([...img.data]);
  });
});

describe("region helpers", () => {
  it("crop and paste round-trip", () => {
    const img = rgba(6, 5, (x, y) => [x * 10, y * 10, 0]);
    const r = { x0: 2, y0: 1, x1: 5, y1: 4 };
    const part = cropRgba(img, r);
    expect(part.width).toBe(3);
    expect([...part.data.subarray(0, 4)]).toEqual([20, 10, 0, 255]);
    part.data.fill(7);
    pasteRgba(img, part, r);
    expect(img.data[(1 * 6 + 2) * 4]).toBe(7);
    expect(img.data[(1 * 6 + 1) * 4]).toBe(10);
    const grey = Uint8ClampedArray.from({ length: 30 }, (_, i) => i);
    expect([...cropGrey(grey, 6, r)]).toEqual([8, 9, 10, 14, 15, 16, 20, 21, 22]);
  });
});
