import { describe, expect, it } from "vitest";
import type { LabelDesign } from "../types";
import type { MemoryReport } from "./memory";
import { decodedBytes, editorBytes, formatBytes, formatDelta, imageSize, measureAlternatives, measureDesigns } from "./memory";
import { buildTips } from "./memoryTips";

const dataUrl = (mime: string, bytes: number[], pad = 0) => {
  const all = new Uint8Array(bytes.length + pad);
  all.set(bytes);
  let bin = "";
  for (const b of all) bin += String.fromCharCode(b);
  return `data:${mime};base64,${btoa(bin)}`;
};
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const be16 = (n: number) => [(n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const str = (s: string) => [...s].map((c) => c.charCodeAt(0));

const png = (w: number, h: number, pad = 0) =>
  dataUrl("image/png", [0x89, ...str("PNG"), 13, 10, 26, 10, 0, 0, 0, 13, ...str("IHDR"), ...be32(w), ...be32(h), 8, 6, 0, 0, 0], pad);

describe("formatting", () => {
  it("formats sizes and changes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(250 * 1024 ** 2)).toBe("250 MB");
    expect(formatBytes(null)).toBe("—");
    expect(formatDelta(3 * 1024 ** 2)).toBe("+3.0 MB");
    expect(formatDelta(-2048)).toBe("−2.0 KB");
    expect(formatDelta(100)).toBe("no change");
  });
});

describe("imageSize", () => {
  it("reads PNG, GIF, WebP and JPEG headers", () => {
    expect(imageSize(png(6000, 4000))).toEqual({ width: 6000, height: 4000 });
    expect(imageSize(dataUrl("image/gif", [...str("GIF89a"), ...le16(320), ...le16(200)], 30))).toEqual({ width: 320, height: 200 });
    const vp8x = [...str("RIFF"), 0, 0, 0, 0, ...str("WEBP"), ...str("VP8X"), 10, 0, 0, 0, 0, 0, 0, 0, ...le24(1999), ...le24(999), 0, 0];
    expect(imageSize(dataUrl("image/webp", vp8x))).toEqual({ width: 2000, height: 1000 });
    // SOI, an APP0 segment to skip, then a baseline frame header.
    const jpeg = [0xff, 0xd8, 0xff, 0xe0, ...be16(16), ...new Array(14).fill(0), 0xff, 0xc0, ...be16(17), 8, ...be16(3000), ...be16(4000), 3];
    expect(imageSize(dataUrl("image/jpeg", jpeg, 20))).toEqual({ width: 4000, height: 3000 });
  });

  it("gives up on anything else", () => {
    expect(imageSize("/public/label.jpg")).toBeNull();
    expect(imageSize("data:image/svg+xml;utf8,<svg/>")).toBeNull();
    expect(imageSize(dataUrl("image/png", [1, 2, 3], 40))).toBeNull();
  });
});

const design = (id: string, elements: LabelDesign["elements"]): LabelDesign => ({
  id,
  name: `Design ${id}`,
  width: 50,
  height: 30,
  unit: "mm",
  background: "#fff",
  border: { style: "none", width: 0, color: "#000", radius: 0 },
  elements,
});

const photo = png(6000, 4000, 40_000);
const image = (id: string, src: string) =>
  ({ id, name: `Photo ${id}`, type: "image", x: 0, y: 0, width: 50, height: 33, rotation: 0, visible: true, src, fit: "cover" }) as unknown as LabelDesign["elements"][number];

describe("measureDesigns", () => {
  it("counts every design, and decoded pixels only for the one being edited", () => {
    const m = measureDesigns([design("a", [image("p1", photo)]), design("b", [image("p2", png(100, 100))])], "a");
    expect(m.count).toBe(2);
    expect(m.pictures.map((p) => [p.layerId, p.width, p.height])).toEqual([
      ["p1", 6000, 4000],
      ["p2", 100, 100],
    ]);
    expect(m.activeDecoded).toBe(decodedBytes({ width: 6000, height: 4000 }));
    expect(m.perDesign[0].id).toBe("a");
    expect(m.chars).toBeGreaterThan(photo.length);
  });

  it("counts AI alternatives except the one in use", () => {
    expect(measureAlternatives({ l1: { images: ["aaaa", "bb", "c"], index: 1 } })).toEqual({ layers: 1, images: 2, chars: 5 });
    // The request (with its input picture) counts too.
    expect(measureAlternatives({ l1: { images: ["aaaa"], index: 0, request: { image: "x".repeat(100) } } }).chars).toBeGreaterThan(100);
  });
});

const report = (over: Partial<MemoryReport> = {}): MemoryReport => ({
  at: 0,
  heap: null,
  designs: measureDesigns([design("a", [])], "a"),
  history: { undo: 3, redo: 0, pagedSteps: 0, pagedChars: 0, inMemoryChars: 0 },
  alternatives: { layers: 0, images: 0, chars: 0 },
  saved: { bytes: 0, failed: false },
  scratch: { byDisk: {} },
  server: null,
  serverError: "offline",
  ...over,
});

const ctx = { scratchOn: true, scratchAllFull: false, keepRecent: 10 };

describe("editorBytes", () => {
  it("prefers the browser's heap reading", () => {
    expect(editorBytes(report({ heap: { used: 1000, total: 2000, limit: 4000 } }))).toEqual({ bytes: 1000, source: "heap" });
    expect(editorBytes(report()).source).toBe("estimate");
  });
});

describe("buildTips", () => {
  const ids = (r: MemoryReport, c = ctx) => buildTips(r, c).map((t) => t.id);

  it("always has general advice for the editor and the computer", () => {
    const tips = buildTips(report(), ctx);
    expect(tips.some((t) => t.scope === "app")).toBe(true);
    expect(tips.some((t) => t.scope === "computer")).toBe(true);
    expect(tips.every((t) => t.tone === "suggest")).toBe(true);
  });

  it("warns about a big undo history, with a one-click fix, ahead of general tips", () => {
    const tips = buildTips(report({ history: { undo: 40, redo: 0, pagedSteps: 0, pagedChars: 0, inMemoryChars: 200 * 1024 ** 2 } }), ctx);
    expect(tips[0]).toMatchObject({ id: "history-big", tone: "warn", action: { kind: "clearHistory" } });
    expect(tips.filter((t) => t.action?.kind === "clearHistory")).toHaveLength(1);
  });

  it("suggests a scratch disk when none is on, and says when all are full", () => {
    expect(ids(report(), { ...ctx, scratchOn: false })).toContain("scratch-off");
    expect(ids(report(), { ...ctx, scratchAllFull: true })).toContain("scratch-full");
  });

  it("points at pictures far bigger than they print", () => {
    const r = report({ designs: measureDesigns([design("a", [image("p1", photo)])], "a") });
    const tip = buildTips(r, ctx).find((t) => t.id === "big-picture-p1")!;
    expect(tip.title).toContain("6000 × 4000 px");
    expect(tip.detail).toContain("591 × 390 px"); // 50 × 33 mm at 300 dpi
  });

  it("offers to unload models and to clear AI results", () => {
    const server = {
      process: { rss: 3 * 1024 ** 3 },
      system: { total: 16 * 1024 ** 3, available: 1024 ** 3 },
      gpu: null,
      device: "cpu",
      profile: "standard",
      maxLoaded: 2,
      loadedModels: [{ id: "sd15", name: "SD 1.5", size: "2.1 GB", heavy: true }],
      scratchBytes: 0,
    };
    const tips = buildTips(report({ server, alternatives: { layers: 2, images: 4, chars: 40 * 1024 ** 2 } }), ctx);
    expect(tips.find((t) => t.id === "models-loaded")?.action?.kind).toBe("unloadModels");
    expect(tips.find((t) => t.id === "alternatives")?.action?.kind).toBe("clearAlternatives");
    expect(tips.find((t) => t.id === "ram-low")?.scope).toBe("computer");
    expect(tips.find((t) => t.id === "server-flags")?.detail).toContain("--max-loaded 1");
  });
});
