/**
 * How much memory the editor is using, measured when asked (Edit ▸ Memory &
 * scratch disks…). Pure functions over the app's data plus the few numbers
 * browsers report; the Memory dialog puts them together.
 *
 * Sizes of in-memory data are character counts: images are base64 data URLs,
 * which browsers store at one byte per character, so characters ≈ bytes.
 */
import type { LabelDesign } from "../types";
import type { HistoryMemory } from "./scratch/pager";
import type { ServerSystem } from "./scratch/store";

/** The Memory dialog's pages. */
export type MemoryTab = "usage" | "scratch" | "tips";

/* ---------------------------------------------------------------- formatting */

const UNITS = ["B", "KB", "MB", "GB", "TB"];

export const formatBytes = (n: number | null | undefined): string => {
  if (n == null || !Number.isFinite(n)) return "—";
  let v = Math.abs(n);
  let u = 0;
  while (v >= 1024 && u < UNITS.length - 1) {
    v /= 1024;
    u++;
  }
  const digits = u === 0 || v >= 100 ? 0 : 1;
  return `${n < 0 ? "−" : ""}${v.toFixed(digits)} ${UNITS[u]}`;
};

/** "+1.2 MB", "−300 KB", or "no change" for differences under 1 KB. */
export const formatDelta = (d: number): string =>
  Math.abs(d) < 1024 ? "no change" : `${d > 0 ? "+" : "−"}${formatBytes(Math.abs(d))}`;

/* ------------------------------------------------------------- image sizes */

const BASE64_HEAD = 1 << 18; // enough for JPEG EXIF before the frame header

const headBytes = (src: string): Uint8Array | null => {
  const comma = src.indexOf(",");
  if (!src.startsWith("data:") || comma < 0 || !src.slice(0, comma).includes(";base64")) return null;
  let b64 = src.slice(comma + 1, comma + 1 + BASE64_HEAD);
  b64 = b64.slice(0, b64.length - (b64.length % 4));
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};

/** Pixel size of a PNG, JPEG, GIF or WebP data URL, from its header alone. */
export const imageSize = (src: string): { width: number; height: number } | null => {
  const b = headBytes(src);
  if (!b || b.length < 10) return null;
  const be16 = (i: number) => (b[i] << 8) | b[i + 1];
  const be32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const ascii = (i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

  if (b[0] === 0x89 && ascii(1, 3) === "PNG") return b.length >= 24 ? { width: be32(16), height: be32(20) } : null;
  if (ascii(0, 4) === "GIF8") return { width: le16(6), height: le16(8) };
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    if (b.length < 30) return null;
    const chunk = ascii(12, 4);
    if (chunk === "VP8X") return { width: le24(24) + 1, height: le24(27) + 1 };
    if (chunk === "VP8L") {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 ") return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      // SOF0–SOF15 carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) do not.
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { width: be16(i + 7), height: be16(i + 5) };
      }
      i += 2 + be16(i + 2);
    }
  }
  return null;
};

/** Memory a picture takes once the browser decodes it to show it: 4 bytes a pixel. */
export const decodedBytes = (size: { width: number; height: number }) => size.width * size.height * 4;

/* ---------------------------------------------------------------- designs */

/** Rough size of plain data: strings by length, a little for everything else. */
export const approxChars = (value: unknown): number => {
  if (typeof value === "string") return value.length;
  if (typeof value === "number" || typeof value === "boolean") return 8;
  if (Array.isArray(value)) return value.reduce<number>((n, v) => n + approxChars(v), 16);
  if (value && typeof value === "object") {
    let n = 32;
    for (const [k, v] of Object.entries(value)) n += k.length + approxChars(v);
    return n;
  }
  return 0;
};

export type PictureKind = "image" | "pixels" | "mask";

export interface Picture {
  designId: string;
  designName: string;
  layerId: string;
  layerName: string;
  kind: PictureKind;
  chars: number;
  width: number;
  height: number;
  /** Size on the label, mm. */
  widthMm: number;
  heightMm: number;
}

export interface DesignsMemory {
  count: number;
  /** Everything in every design (all of them are in memory, open in a tab or not). */
  chars: number;
  perDesign: { id: string; name: string; chars: number }[];
  pictures: Picture[];
  fontChars: number;
  /** Decoded pixels of the pictures on the design being edited. */
  activeDecoded: number;
}

export const measureDesigns = (designs: LabelDesign[], activeId: string | null): DesignsMemory => {
  const pictures: Picture[] = [];
  let fontChars = 0;
  const perDesign = designs.map((d) => {
    for (const f of d.fonts ?? []) fontChars += f.src.length;
    for (const el of d.elements) {
      const add = (kind: PictureKind, src: string | undefined) => {
        if (!src?.startsWith("data:")) return;
        const size = imageSize(src);
        pictures.push({
          designId: d.id,
          designName: d.name,
          layerId: el.id,
          layerName: el.name,
          kind,
          chars: src.length,
          width: size?.width ?? 0,
          height: size?.height ?? 0,
          widthMm: el.width,
          heightMm: el.height,
        });
      };
      if (el.type === "image") add("image", el.src);
      if (el.type === "raster") add("pixels", el.src);
      add("mask", el.mask?.src);
    }
    return { id: d.id, name: d.name, chars: approxChars(d) };
  });
  const activeDecoded = pictures
    .filter((p) => p.designId === activeId)
    .reduce((n, p) => n + decodedBytes(p), 0);
  return {
    count: designs.length,
    chars: perDesign.reduce((n, d) => n + d.chars, 0),
    perDesign: perDesign.sort((a, b) => b.chars - a.chars),
    pictures: pictures.sort((a, b) => decodedBytes(b) - decodedBytes(a)),
    fontChars,
    activeDecoded,
  };
};

/** Pixels needed to print `mm` sharply at 300 dpi. */
export const printPixels = (mm: number, dpi = 300) => Math.ceil((mm / 25.4) * dpi);

/* ------------------------------------------------------- AI alternatives */

interface VariationsLike {
  images: string[];
  index: number;
  request?: unknown;
}

/** Results kept for flipping between them, minus the one on its layer, plus the requests. */
export const measureAlternatives = (variations: Record<string, VariationsLike>) => {
  let chars = 0;
  let images = 0;
  for (const v of Object.values(variations)) {
    v.images.forEach((img, i) => {
      if (i === v.index) return;
      chars += img.length;
      images++;
    });
    chars += approxChars(v.request);
  }
  return { layers: Object.keys(variations).length, images, chars };
};

/* ---------------------------------------------------------------- browser */

export interface HeapReading {
  used: number;
  total: number;
  limit: number;
}

/** The page's JavaScript heap — Chromium-based browsers only (Chrome, Edge, Opera, Brave). */
export const readHeap = (): HeapReading | null => {
  const m = (performance as Performance & {
    memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number };
  }).memory;
  if (!m || !m.usedJSHeapSize) return null;
  return { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit };
};

const APP_PREFIX = "label-number-generator:";

/** What the editor keeps in localStorage (saved projects, workspace, presets), in UTF-16 bytes. */
export const savedBytes = (): number => {
  let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(APP_PREFIX)) n += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2;
    }
  } catch {
    return 0;
  }
  return n;
};

/* ----------------------------------------------------------------- report */

export interface MemoryReport {
  at: number;
  heap: HeapReading | null;
  designs: DesignsMemory;
  history: HistoryMemory & { undo: number; redo: number };
  alternatives: { layers: number; images: number; chars: number };
  saved: { bytes: number; failed: boolean };
  scratch: { byDisk: Record<string, number> };
  server: ServerSystem | null;
  serverError: string | null;
}

/**
 * The editor's footprint: the browser's heap reading plus decoded pictures
 * (which live outside the heap), or — in browsers that report no heap — an
 * estimate from the app's own data.
 */
export const editorBytes = (r: MemoryReport): { bytes: number; source: "heap" | "estimate" } =>
  r.heap
    ? { bytes: r.heap.used + r.designs.activeDecoded, source: "heap" }
    : {
        bytes: r.designs.chars + r.history.inMemoryChars + r.alternatives.chars + r.designs.activeDecoded,
        source: "estimate",
      };

export const serverBytes = (r: MemoryReport): number | null => r.server?.process.rss ?? null;
