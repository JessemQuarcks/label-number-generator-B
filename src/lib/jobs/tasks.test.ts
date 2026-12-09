import { describe, expect, it } from "vitest";
import type { Pixels, StackEntry } from "../filters";
import { padGray, padPixels } from "../filters/blur";
import { applyFilterStack } from "../filters/stack";
import { JobCancelled, isCancelled } from "./cancel";
import { progressSpan, reportProgress, withProgress } from "./progress";
import { renderPixels } from "./render";
import { runJob } from "./index";
import { tasks, trimGrowth } from "./tasks";
import type { TaskContext } from "./tasks";

const image = (w = 14, h = 10): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    data[i * 4] = (i * 37) % 256;
    data[i * 4 + 1] = (i * 91) % 256;
    data[i * 4 + 2] = (i * 13) % 256;
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
};

const entry = (settings: StackEntry["settings"], blendMode: StackEntry["blendMode"] = "normal", opacity = 100): StackEntry => ({ settings, blendMode, opacity });

const quiet: TaskContext = { progress: () => {}, checkpoint: async () => {} };

describe("the render job", () => {
  it("gives the stack's own pixels", async () => {
    const img = image();
    const stack = [entry({ kind: "gaussianBlur", radius: 1.5 }), entry({ kind: "median", radius: 1 }, "multiply", 60)];
    const out = await tasks.render({ img, stack, pxScale: 1 }, quiet);
    expect(Array.from(out.img?.data ?? [])).toEqual(Array.from(applyFilterStack(img, stack, null, 1, 0).data));
    expect(out.margins).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it("adds the room itself, carrying the mask's edge outwards — as the editor used to before sending", async () => {
    const img = image();
    const mask = new Uint8ClampedArray(img.width * img.height).map((_, i) => (i % 3 === 0 ? 255 : 40));
    const stack = [entry({ kind: "gaussianBlur", radius: 2 })];
    const out = await tasks.render({ img, grow: 3, stack, mask, pxScale: 1 }, quiet);
    const expected = applyFilterStack(padPixels(img, 3), stack, padGray(mask, img.width, img.height, 3), 1, 3);
    expect(out.width).toBe(img.width + 6);
    expect(out.height).toBe(img.height + 6);
    expect(Array.from(out.img?.data ?? [])).toEqual(Array.from(expected.data));
    expect(out.margins).toEqual({ left: 3, top: 3, right: 3, bottom: 3 });
  });

  it("trims room nothing was drawn on, and says how much is left on each side", async () => {
    const img = image(8, 6);
    // Offset moves nothing into the margin: all of it can go.
    const out = await tasks.render({ img, grow: 4, stack: [entry({ kind: "custom", kernel: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], scale: 1, offset: 0 })], pxScale: 1, trim: true }, quiet);
    expect(out.width).toBe(8);
    expect(out.height).toBe(6);
    expect(out.margins).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
  });

  it("keeps the part of the room that was drawn on", () => {
    const grown = padPixels(image(4, 4), 3);
    // One pixel in the margin, up and to the left of the box.
    grown.data[(1 * grown.width + 2) * 4 + 3] = 255;
    const t = trimGrowth(grown, 3);
    expect({ left: t.left, top: t.top, right: t.right, bottom: t.bottom }).toEqual({ left: 1, top: 2, right: 0, bottom: 0 });
    expect(t.img.width).toBe(5);
    expect(t.img.height).toBe(6);
  });

  it("reports progress that only goes forwards and ends near the end", async () => {
    const img = image(160, 120);
    const seen: number[] = [];
    const stack = [entry({ kind: "median", radius: 3 }), entry({ kind: "surfaceBlur", radius: 4, threshold: 20 }), entry({ kind: "twirl", angle: 90 })];
    await tasks.render({ img, stack, pxScale: 1 }, { progress: (f) => seen.push(f), checkpoint: async () => {} });
    expect(seen.length).toBeGreaterThan(0);
    for (let i = 1; i < seen.length; i += 1) expect(seen[i]).toBeGreaterThan(seen[i - 1]);
    expect(seen[0]).toBeGreaterThanOrEqual(0);
    expect(seen[seen.length - 1]).toBeLessThanOrEqual(1);
  });

  it("stops between filters when it is cancelled", async () => {
    const img = image();
    let checks = 0;
    const ctx: TaskContext = {
      progress: () => {},
      checkpoint: async () => {
        checks += 1;
        // Before the stack, then before the second filter.
        if (checks === 2) throw new JobCancelled();
      },
    };
    const run = tasks.render({ img, stack: [entry({ kind: "gaussianBlur", radius: 1 }), entry({ kind: "gaussianBlur", radius: 1 })], pxScale: 1 }, ctx);
    await expect(run).rejects.toSatisfy(isCancelled);
    expect(checks).toBe(2);
  });

  it("answers with pixels where this engine can't write a PNG, and the editor encodes them", async () => {
    const img = image();
    const stack = [entry({ kind: "gaussianBlur", radius: 1 })];
    const raw = await tasks.render({ img, stack, pxScale: 1, encode: true }, quiet);
    expect(raw.url).toBeUndefined();
    expect(raw.img).toBeDefined();
    const out = await renderPixels({ img, stack, pxScale: 1, encode: true });
    expect(out.url).toMatch(/^data:image\/png;base64,/);
    expect(out.img).toBeUndefined();
    expect(out.width).toBe(img.width);
  });

  it("runs through the pool with progress and cancellation (on this thread, where there are no workers)", async () => {
    const img = image(120, 90);
    const seen: number[] = [];
    const out = await runJob("render", { img, stack: [entry({ kind: "median", radius: 2 })], pxScale: 1 }, { onProgress: (f) => seen.push(f) });
    expect(out.img?.width).toBe(120);
    const stop = new AbortController();
    const cancelled = runJob("render", { img, stack: [entry({ kind: "median", radius: 2 })], pxScale: 1 }, { signal: stop.signal });
    stop.abort();
    await expect(cancelled).rejects.toSatisfy(isCancelled);
    // The caller's pixels are never touched.
    expect(Array.from(img.data.subarray(0, 8))).toEqual(Array.from(image(120, 90).data.subarray(0, 8)));
  });
});

describe("progress reporting", () => {
  it("costs nothing and does nothing when nobody listens", () => {
    expect(() => reportProgress(0.5)).not.toThrow();
    expect(progressSpan(0, 1, () => 7)).toBe(7);
  });

  it("places nested steps inside their share of the whole", async () => {
    const seen: number[] = [];
    const wait = () => new Promise((r) => setTimeout(r, 60));
    await withProgress(
      (f) => seen.push(Math.round(f * 100) / 100),
      async () => {
        // The reports are spaced out: nearer ones are dropped (a row loop calls thousands of times a second).
        progressSpan(0, 0.5, () => reportProgress(0.5));
        await wait();
      }
    );
    expect(seen).toEqual([0.25]);
    const again: number[] = [];
    withProgress(
      (f) => again.push(f),
      () => {
        progressSpan(0.5, 1, () => {
          reportProgress(0.5);
          reportProgress(0.6); // too soon after the last: dropped
        });
      }
    );
    expect(again).toEqual([0.75]);
  });

  it("restores the listener that was there before", () => {
    const outer: number[] = [];
    withProgress(
      (f) => outer.push(f),
      () => {
        withProgress(null, () => reportProgress(0.3));
        withProgress(
          () => {},
          () => reportProgress(0.9)
        );
      }
    );
    // The inner run with no listener reported to the outer one; the one with its own did not.
    expect(outer).toEqual([0.3]);
  });
});
