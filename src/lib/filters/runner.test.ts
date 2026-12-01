import { describe, expect, it } from "vitest";
import type { Pixels, StackEntry } from "./index";
import { applyFilterStack } from "./stack";
import { runFilters } from "./runner";

/**
 * jsdom has no Web Worker, so the runner takes its fallback path: the
 * engines load on demand and run right here. The pixels must be exactly
 * what running the stack directly gives.
 */
const image = (w = 12, h = 10): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    data[i * 4] = (i * 37) % 256;
    data[i * 4 + 1] = (i * 91) % 256;
    data[i * 4 + 2] = (i * 13) % 256;
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
};

const entry = (settings: StackEntry["settings"], blendMode: StackEntry["blendMode"] = "normal", opacity = 100): StackEntry => ({
  settings,
  blendMode,
  opacity,
});

describe("running a filter stack", () => {
  it("returns the picture itself when there is nothing to run", async () => {
    const img = image();
    expect(await runFilters({ img, stack: [], mask: null, pxScale: 1 })).toBe(img);
  });

  it("gives the same pixels as the engine run directly", async () => {
    const img = image();
    const stack = [entry({ kind: "gaussianBlur", radius: 1.5 }), entry({ kind: "median", radius: 1 }, "multiply", 60)];
    const out = await runFilters({ img, stack, mask: null, pxScale: 1 });
    expect(out.width).toBe(img.width);
    expect(out.height).toBe(img.height);
    expect(Array.from(out.data)).toEqual(Array.from(applyFilterStack(img, stack, null, 1, 0).data));
    // …and it did something.
    expect(Array.from(out.data)).not.toEqual(Array.from(img.data));
  });

  it("passes the mask, scale and margin through", async () => {
    const img = image();
    const mask = new Uint8ClampedArray(img.width * img.height).map((_, i) => (i % 3 === 0 ? 255 : 0));
    const stack = [entry({ kind: "boxBlur", radius: 1 })];
    const out = await runFilters({ img, stack, mask, pxScale: 2, pad: 2 });
    expect(Array.from(out.data)).toEqual(Array.from(applyFilterStack(img, stack, mask, 2, 2).data));
  });

  it("runs with only a mask and no filters", async () => {
    const img = image();
    const mask = new Uint8ClampedArray(img.width * img.height).fill(128);
    const out = await runFilters({ img, stack: [], mask, pxScale: 1 });
    expect(Array.from(out.data)).toEqual(Array.from(applyFilterStack(img, [], mask, 1, 0).data));
  });

  it("leaves the caller's pixels untouched", async () => {
    const img = image();
    const copy = Array.from(img.data);
    await runFilters({ img, stack: [entry({ kind: "gaussianBlur", radius: 2 })], mask: null, pxScale: 1 });
    expect(Array.from(img.data)).toEqual(copy);
  });

  it("rejects, rather than hangs, when a filter throws", async () => {
    const broken = { width: 4, height: 4, data: null } as unknown as Pixels;
    await expect(runFilters({ img: broken, stack: [entry({ kind: "gaussianBlur", radius: 2 })], mask: null, pxScale: 1 })).rejects.toBeInstanceOf(Error);
  });

  it("runs Camera Raw and the Filter Gallery through their engines", async () => {
    const { defaultCameraRaw } = await import("./cameraRaw");
    const { defaultFilterGallery } = await import("./filterGallery");
    const img = image(16, 16);
    const d = defaultCameraRaw(3);
    const raw = entry({ ...d, basic: { ...d.basic, exposure: 1 } });
    const gallery = entry(defaultFilterGallery(3));
    for (const stack of [[raw], [gallery]]) {
      const out = await runFilters({ img, stack, mask: null, pxScale: 1 });
      expect(Array.from(out.data)).toEqual(Array.from(applyFilterStack(img, stack, null, 1, 0).data));
      expect(Array.from(out.data)).not.toEqual(Array.from(img.data));
    }
  });
});
