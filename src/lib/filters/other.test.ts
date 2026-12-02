import { describe, expect, it } from "vitest";
import type { FilterSettings } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import { gaussianBlur } from "./blur";
import { convertToAlpha, customFilter, highPass, hsbHsl, hsbToRgb, hslToRgb, maximum, minimum, offsetFilter, rgbToHsb, rgbToHsl, windowRects } from "./other";
import { DEFAULT_KERNEL, defaultSettings, FILTER_DEFS, FILTER_GROUPS, filterReach, settingsSummary } from "./index";
import { applyFilter } from "./stack";

type Rgba = [number, number, number, number];

const flat = (w: number, h: number, rgba: Rgba): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) data.set(rgba, i * 4);
  return { width: w, height: h, data };
};

const px = (img: Pixels, x: number, y: number) => Array.from(img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
const put = (img: Pixels, x: number, y: number, rgba: Rgba) => img.data.set(rgba, (y * img.width + x) * 4);

const random = (w: number, h: number, seed = 5, alpha = false): Pixels => {
  const r = prng(seed);
  const img = flat(w, h, [0, 0, 0, 255]);
  for (let i = 0; i < w * h * 4; i += 1) if (i % 4 !== 3 || alpha) img.data[i] = Math.floor(r() * 256);
  return img;
};

/** Maximum or Minimum the slow, obvious way. */
const brute = (img: Pixels, inside: (dx: number, dy: number) => boolean, reach: number, max: boolean): Pixels => {
  const { width: W, height: H, data: d } = img;
  const out = flat(W, H, [0, 0, 0, 0]);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const best = max ? [0, 0, 0, 0] : [255, 255, 255, 255];
      for (let dy = -reach; dy <= reach; dy += 1) {
        for (let dx = -reach; dx <= reach; dx += 1) {
          const sx = x + dx;
          const sy = y + dy;
          if (!inside(dx, dy) || sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
          const j = (sy * W + sx) * 4;
          for (let c = 0; c < 4; c += 1) {
            if (c < 3 && d[j + 3] === 0) continue;
            best[c] = max ? Math.max(best[c], d[j + c]) : Math.min(best[c], d[j + c]);
          }
        }
      }
      put(out, x, y, best[3] === 0 ? [0, 0, 0, 0] : (best as Rgba));
    }
  }
  return out;
};

describe("Maximum and Minimum", () => {
  it("spread white, and black, into a square of the radius", () => {
    const dot = flat(9, 9, [0, 0, 0, 255]);
    put(dot, 4, 4, [255, 200, 100, 255]);
    const grown = maximum(dot, 2);
    expect(px(grown, 2, 2)).toEqual([255, 200, 100, 255]);
    expect(px(grown, 6, 6)).toEqual([255, 200, 100, 255]);
    expect(px(grown, 1, 4)).toEqual([0, 0, 0, 255]);
    const hole = flat(9, 9, [255, 255, 255, 255]);
    put(hole, 4, 4, [10, 20, 30, 255]);
    const shrunk = minimum(hole, 1);
    expect(px(shrunk, 3, 3)).toEqual([10, 20, 30, 255]);
    expect(px(shrunk, 2, 4)).toEqual([255, 255, 255, 255]);
  });

  it("match a brute-force search of the square, whatever the radius", () => {
    const img = random(23, 17, 11);
    for (const r of [1, 2, 5, 30]) {
      expect(Array.from(maximum(img, r).data)).toEqual(Array.from(brute(img, () => true, r, true).data));
      expect(Array.from(minimum(img, r).data)).toEqual(Array.from(brute(img, () => true, r, false).data));
    }
  });

  it("Roundness looks in a disc", () => {
    const img = random(31, 29, 3);
    for (const r of [0.5, 1, 2, 3.4, 7, 12]) {
      const rr = (r + 0.5) * (r + 0.5);
      const inside = (dx: number, dy: number) => dx * dx + dy * dy <= rr;
      const reach = Math.ceil(r + 0.5);
      expect(Array.from(maximum(img, r, "roundness").data)).toEqual(Array.from(brute(img, inside, reach, true).data));
      expect(Array.from(minimum(img, r, "roundness").data)).toEqual(Array.from(brute(img, inside, reach, false).data));
    }
    // A single point becomes a disc, not a square: the corners stay dark.
    const dot = flat(21, 21, [0, 0, 0, 255]);
    put(dot, 10, 10, [255, 255, 255, 255]);
    const disc = maximum(dot, 8, "roundness");
    expect(px(disc, 18, 10)[0]).toBe(255);
    expect(px(disc, 10, 2)[0]).toBe(255);
    expect(px(disc, 17, 17)[0]).toBe(0);
    expect(px(maximum(dot, 8, "squareness"), 17, 17)[0]).toBe(255);
  });

  it("stay round at radii too large to build exactly", () => {
    const rects = windowRects(300, "roundness");
    expect(rects.length).toBeLessThanOrEqual(24);
    // Every rectangle lies inside the circle and the widest and tallest reach it.
    for (const [rx, ry] of rects) expect(Math.hypot(rx, ry)).toBeLessThanOrEqual(300.5);
    expect(Math.max(...rects.map((r) => r[0]))).toBe(300);
    expect(Math.max(...rects.map((r) => r[1]))).toBe(300);
    const dot = flat(161, 161, [0, 0, 0, 255]);
    put(dot, 80, 80, [255, 255, 255, 255]);
    const disc = maximum(dot, 70, "roundness");
    let lit = 0;
    for (let i = 0; i < 161 * 161; i += 1) lit += disc.data[i * 4] === 255 ? 1 : 0;
    const area = Math.PI * 70.5 * 70.5;
    expect(lit).toBeGreaterThan(area * 0.95);
    expect(lit).toBeLessThanOrEqual(area * 1.01);
  });

  it("treat transparency as a channel and never take colour from what isn't drawn", () => {
    const img = flat(9, 9, [0, 0, 0, 0]);
    put(img, 4, 4, [200, 100, 50, 255]);
    const grown = maximum(img, 2);
    expect(px(grown, 2, 6)).toEqual([200, 100, 50, 255]);
    expect(px(grown, 1, 4)).toEqual([0, 0, 0, 0]);
    // Minimum chokes it: transparent black around it doesn't count as black, the shape just shrinks.
    const block = flat(9, 9, [0, 0, 0, 0]);
    for (let y = 2; y <= 6; y += 1) for (let x = 2; x <= 6; x += 1) put(block, x, y, [200, 100, 50, 255]);
    const shrunk = minimum(block, 1);
    expect(px(shrunk, 4, 4)).toEqual([200, 100, 50, 255]);
    expect(px(shrunk, 3, 3)).toEqual([200, 100, 50, 255]);
    expect(px(shrunk, 2, 2)).toEqual([0, 0, 0, 0]);
    const soft = random(13, 11, 9, true);
    expect(Array.from(maximum(soft, 2).data)).toEqual(Array.from(brute(soft, () => true, 2, true).data));
    expect(Array.from(minimum(soft, 2).data)).toEqual(Array.from(brute(soft, () => true, 2, false).data));
  });

  it("scale the radius to the layer's resolution and ask for room to spread", () => {
    const img = random(20, 20, 61);
    expect(Array.from(applyFilter(img, { kind: "maximum", radius: 2, preserve: "squareness" }, 2).data)).toEqual(Array.from(maximum(img, 4).data));
    expect(Array.from(applyFilter(img, { kind: "minimum", radius: 1.5, preserve: "roundness" }, 2).data)).toEqual(Array.from(minimum(img, 3, "roundness").data));
    expect(filterReach({ kind: "maximum", radius: 6, preserve: "roundness" }, 2, 100, 100)).toBe(12);
    expect(filterReach({ kind: "minimum", radius: 6, preserve: "roundness" }, 2, 100, 100)).toBe(0);
  });
});

describe("High Pass", () => {
  it("turns flat areas middle grey and keeps edges", () => {
    expect(px(highPass(flat(16, 16, [40, 90, 220, 255]), 4), 8, 8)).toEqual([128, 128, 128, 255]);
    const img = flat(40, 10, [50, 50, 50, 255]);
    for (let y = 0; y < 10; y += 1) for (let x = 20; x < 40; x += 1) put(img, x, y, [200, 200, 200, 255]);
    const out = highPass(img, 3);
    expect(px(out, 2, 5)[0]).toBe(128);
    expect(px(out, 37, 5)[0]).toBe(128);
    expect(px(out, 19, 5)[0]).toBeLessThan(100);
    expect(px(out, 20, 5)[0]).toBeGreaterThan(156);
  });

  it("is the picture less its Gaussian Blur, on grey", () => {
    const img = random(24, 24, 2);
    const low = gaussianBlur(img, 2.5);
    const out = highPass(img, 2.5);
    for (let i = 0; i < img.data.length; i += 1) {
      expect(out.data[i]).toBe(i % 4 === 3 ? 255 : Math.min(255, Math.max(0, img.data[i] - low.data[i] + 128)));
    }
  });

  it("leaves transparency alone", () => {
    const img = random(12, 12, 4, true);
    const out = highPass(img, 2);
    for (let i = 3; i < img.data.length; i += 4) expect(out.data[i]).toBe(img.data[i]);
  });
});

describe("Custom", () => {
  const identity = Array.from({ length: 25 }, (_, k) => (k === 12 ? 1 : 0));

  it("with only the centre weight changes nothing", () => {
    const img = random(10, 10, 8, true);
    expect(Array.from(customFilter(img, identity, 1, 0).data)).toEqual(Array.from(img.data));
  });

  it("weights the neighbours, divides by Scale and adds Offset", () => {
    const img = flat(7, 7, [10, 10, 10, 255]);
    put(img, 3, 3, [110, 60, 10, 255]);
    // The pixel to the left, alone: everything moves one to the right.
    const shift = identity.map((_, k) => (k === 11 ? 1 : 0));
    expect(px(customFilter(img, shift, 1, 0), 4, 3)).toEqual([110, 60, 10, 255]);
    expect(px(customFilter(img, shift, 1, 0), 3, 3)).toEqual([10, 10, 10, 255]);
    // A 3 × 3 box blur.
    const box = identity.map((_, k) => (Math.abs((k % 5) - 2) <= 1 && Math.abs(Math.floor(k / 5) - 2) <= 1 ? 1 : 0));
    expect(px(customFilter(img, box, 9, 0), 2, 2)).toEqual([Math.round(190 / 9), Math.round(140 / 9), 10, 255]);
    expect(px(customFilter(img, identity, 2, 30), 3, 3)).toEqual([85, 60, 35, 255]);
    // The far corners of the 5 × 5 count too.
    const corner = identity.map((_, k) => (k === 0 ? 1 : 0));
    expect(px(customFilter(img, corner, 1, 0), 5, 5)).toEqual([110, 60, 10, 255]);
  });

  it("keeps flat colour flat at the edges and beside transparency", () => {
    const img = flat(6, 6, [90, 120, 30, 255]);
    for (let y = 0; y < 6; y += 1) put(img, 5, y, [0, 0, 0, 0]);
    const out = customFilter(img, [...DEFAULT_KERNEL], 1, 0);
    expect(px(out, 0, 0)).toEqual([90, 120, 30, 255]);
    expect(px(out, 4, 3)).toEqual([90, 120, 30, 255]);
    expect(px(out, 5, 3)).toEqual([0, 0, 0, 0]);
    // An edge finder gives grey on flat colour.
    const edges = DEFAULT_KERNEL.map((w, k) => (k === 12 ? 4 : w));
    expect(px(customFilter(img, edges, 1, 128), 2, 2)).toEqual([128, 128, 128, 255]);
  });
});

describe("HSB/HSL", () => {
  it("writes hue, saturation and brightness into red, green and blue", () => {
    expect(px(hsbHsl(flat(1, 1, [255, 0, 0, 255]), "rgb", "hsb"), 0, 0)).toEqual([0, 255, 255, 255]);
    expect(px(hsbHsl(flat(1, 1, [0, 255, 0, 255]), "rgb", "hsb"), 0, 0)).toEqual([85, 255, 255, 255]);
    expect(px(hsbHsl(flat(1, 1, [0, 0, 128, 255]), "rgb", "hsb"), 0, 0)).toEqual([170, 255, 128, 255]);
    expect(px(hsbHsl(flat(1, 1, [128, 128, 128, 255]), "rgb", "hsb"), 0, 0)).toEqual([0, 0, 128, 255]);
    // Lightness is half way between the strongest and weakest channel.
    expect(px(hsbHsl(flat(1, 1, [255, 0, 0, 255]), "rgb", "hsl"), 0, 0)).toEqual([0, 255, 128, 255]);
    expect(px(hsbHsl(flat(1, 1, [255, 255, 255, 255]), "rgb", "hsl"), 0, 0)).toEqual([0, 0, 255, 255]);
  });

  it("reads them back", () => {
    expect(px(hsbHsl(flat(1, 1, [85, 255, 255, 255]), "hsb", "rgb"), 0, 0)).toEqual([0, 255, 0, 255]);
    expect(px(hsbHsl(flat(1, 1, [170, 255, 255, 77]), "hsb", "rgb"), 0, 0)).toEqual([0, 0, 255, 77]);
    expect(px(hsbHsl(flat(1, 1, [0, 255, 128, 255]), "hsl", "rgb"), 0, 0)).toEqual([255, 1, 1, 255]);
    const img = random(16, 16, 12);
    for (const model of ["hsb", "hsl"] as const) {
      const back = hsbHsl(hsbHsl(img, "rgb", model), model, "rgb");
      let worst = 0;
      for (let i = 0; i < img.data.length; i += 1) worst = Math.max(worst, Math.abs(back.data[i] - img.data[i]));
      // Three 8-bit channels can't hold every colour's hue exactly; they come back close.
      expect(worst).toBeLessThanOrEqual(model === "hsb" ? 6 : 8);
    }
    expect(Array.from(hsbHsl(img, "hsb", "hsb").data)).toEqual(Array.from(img.data));
  });

  it("converts exactly between the models", () => {
    const r = prng(21);
    for (let i = 0; i < 200; i += 1) {
      const c: [number, number, number] = [r(), r(), r()];
      const viaHsb = hsbToRgb(...rgbToHsb(...c));
      const viaHsl = hslToRgb(...rgbToHsl(...c));
      for (let k = 0; k < 3; k += 1) {
        expect(viaHsb[k]).toBeCloseTo(c[k], 9);
        expect(viaHsl[k]).toBeCloseTo(c[k], 9);
      }
    }
  });
});

describe("Offset", () => {
  const ramp = (): Pixels => {
    const img = flat(5, 4, [0, 0, 0, 255]);
    for (let y = 0; y < 4; y += 1) for (let x = 0; x < 5; x += 1) put(img, x, y, [x * 10, y * 10, 7, 255]);
    return img;
  };

  it("Wrap Around brings in what went off the far side", () => {
    const out = offsetFilter(ramp(), 2, 1, "wrap");
    expect(px(out, 2, 1)).toEqual([0, 0, 7, 255]);
    expect(px(out, 0, 0)).toEqual([30, 30, 7, 255]);
    expect(px(out, 4, 3)).toEqual([20, 20, 7, 255]);
    // A whole turn, or two moves that cancel, is where it started.
    expect(Array.from(offsetFilter(ramp(), 5, -8, "wrap").data)).toEqual(Array.from(ramp().data));
    expect(Array.from(offsetFilter(offsetFilter(ramp(), -3, 2, "wrap"), 3, -2, "wrap").data)).toEqual(Array.from(ramp().data));
  });

  it("Set to Transparent leaves the gap empty", () => {
    const out = offsetFilter(ramp(), 2, -1, "transparent");
    expect(px(out, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(px(out, 1, 2)).toEqual([0, 0, 0, 0]);
    expect(px(out, 2, 0)).toEqual([0, 10, 7, 255]);
    expect(px(out, 4, 3)).toEqual([0, 0, 0, 0]);
    expect(px(out, 4, 2)).toEqual([20, 30, 7, 255]);
  });

  it("Repeat Edge Pixels stretches the edge into it", () => {
    const out = offsetFilter(ramp(), 2, 1, "repeat");
    expect(px(out, 0, 0)).toEqual([0, 0, 7, 255]);
    expect(px(out, 1, 3)).toEqual([0, 20, 7, 255]);
    expect(px(out, 4, 0)).toEqual([20, 0, 7, 255]);
  });

  it("moves the layer inside its own box, not the margin around it", () => {
    const img = flat(9, 8, [0, 0, 0, 0]);
    const inner = ramp();
    for (let y = 0; y < 4; y += 1) for (let x = 0; x < 5; x += 1) put(img, x + 2, y + 2, px(inner, x, y) as Rgba);
    const out = offsetFilter(img, 2, 1, "wrap", 2);
    const want = offsetFilter(inner, 2, 1, "wrap");
    for (let y = 0; y < 8; y += 1) {
      for (let x = 0; x < 9; x += 1) {
        const within = x >= 2 && x < 7 && y >= 2 && y < 6;
        expect(px(out, x, y)).toEqual(within ? px(want, x - 2, y - 2) : [0, 0, 0, 0]);
      }
    }
  });

  it("is set in document pixels", () => {
    const img = random(12, 12, 6);
    const s: FilterSettings = { kind: "offset", horizontal: 2, vertical: -1, undefinedAreas: "wrap" };
    expect(Array.from(applyFilter(img, s, 2).data)).toEqual(Array.from(offsetFilter(img, 4, -2, "wrap").data));
  });
});

describe("Convert to Alpha", () => {
  const white = { color: "#ffffff", transparencyThreshold: 0, opacityThreshold: 100 };
  const over = (p: number[], bg: number[]) => p.slice(0, 3).map((v, c) => Math.round((v * p[3] + bg[c] * (255 - p[3])) / 255));

  it("makes the colour itself transparent and keeps its opposite", () => {
    expect(px(convertToAlpha(flat(1, 1, [255, 255, 255, 255]), white), 0, 0)[3]).toBe(0);
    expect(px(convertToAlpha(flat(1, 1, [0, 0, 0, 255]), white), 0, 0)).toEqual([0, 0, 0, 255]);
    // Mid grey on white is black ink at half strength.
    expect(px(convertToAlpha(flat(1, 1, [128, 128, 128, 255]), white), 0, 0)).toEqual([0, 0, 0, 127]);
    expect(px(convertToAlpha(flat(1, 1, [255, 128, 128, 255]), white), 0, 0)).toEqual([255, 0, 0, 127]);
  });

  it("gives back the same picture when laid over the colour again", () => {
    const img = random(20, 20, 31);
    for (const [color, bg] of [
      ["#ffffff", [255, 255, 255]],
      ["#000000", [0, 0, 0]],
      ["#3c8cc8", [60, 140, 200]],
    ] as const) {
      const out = convertToAlpha(img, { ...white, color });
      for (let i = 0; i < 400; i += 1) {
        const got = over(Array.from(out.data.subarray(i * 4, i * 4 + 4)), [...bg]);
        for (let c = 0; c < 3; c += 1) expect(Math.abs(got[c] - img.data[i * 4 + c])).toBeLessThanOrEqual(2);
      }
    }
  });

  it("the thresholds widen what goes and what stays", () => {
    const nearWhite = flat(1, 1, [245, 245, 245, 255]);
    expect(px(convertToAlpha(nearWhite, white), 0, 0)[3]).toBeGreaterThan(0);
    expect(px(convertToAlpha(nearWhite, { ...white, transparencyThreshold: 5 }), 0, 0)[3]).toBe(0);
    const grey = flat(1, 1, [128, 128, 128, 255]);
    expect(px(convertToAlpha(grey, { ...white, opacityThreshold: 40 }), 0, 0)).toEqual([128, 128, 128, 255]);
  });

  it("multiplies into the transparency already there", () => {
    expect(px(convertToAlpha(flat(1, 1, [128, 128, 128, 100]), white), 0, 0)[3]).toBe(50);
    expect(px(convertToAlpha(flat(1, 1, [9, 9, 9, 0]), white), 0, 0)).toEqual([9, 9, 9, 0]);
  });
});

describe("The catalogue", () => {
  it("lists Filter ▸ Other with Photoshop's factory settings", () => {
    expect(FILTER_GROUPS.map((g) => g.label)).toEqual(["Blur", "Distort", "Noise", "Other"]);
    const other = FILTER_DEFS.filter((d) => d.group === "other");
    expect(other.map((d) => d.label)).toEqual(["Convert to Alpha", "Custom", "High Pass", "HSB/HSL", "Maximum", "Minimum", "Offset"]);
    expect(other.every((d) => d.hasDialog)).toBe(true);
    expect(defaultSettings("highPass")).toEqual({ kind: "highPass", radius: 10 });
    expect(defaultSettings("maximum")).toEqual({ kind: "maximum", radius: 1, preserve: "squareness" });
    expect(defaultSettings("minimum")).toEqual({ kind: "minimum", radius: 1, preserve: "squareness" });
    expect(defaultSettings("hsbHsl")).toEqual({ kind: "hsbHsl", input: "rgb", output: "hsb" });
    expect(defaultSettings("custom")).toEqual({ kind: "custom", kernel: [...DEFAULT_KERNEL], scale: 1, offset: 0 });
    expect(defaultSettings("custom")).not.toBe(defaultSettings("custom"));
    expect(settingsSummary({ kind: "offset", horizontal: 40, vertical: -12, undefinedAreas: "wrap" })).toBe("40 px right · -12 px down · Wrap Around");
    expect(settingsSummary({ kind: "hsbHsl", input: "rgb", output: "hsl" })).toBe("RGB → HSL");
    for (const d of other) expect(() => applyFilter(random(8, 8, 1, true), defaultSettings(d.kind), 1)).not.toThrow();
  });
});
