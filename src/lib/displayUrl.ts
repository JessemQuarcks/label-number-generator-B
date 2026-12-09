/**
 * Showing big embedded pictures without choking the page.
 *
 * Layers keep their pixels as data: URLs — that is what makes a design one
 * self-contained document. But a data: URL is also the picture's whole file
 * as text, megabytes of it for a large layer, and every <img> that is given
 * one makes the browser copy and parse all of it again on the main thread:
 * once on the canvas, once per thumbnail, once per label on the print sheet.
 * On a big document that is seconds of frozen interface per edit.
 *
 * So for display, a large data: URL is swapped for a short blob: URL to the
 * same bytes, made once and shared by every <img> that shows the picture.
 * The design itself is untouched: it still holds the data: URL, and anything
 * that needs the file inline (rasterising through SVG, saving, exporting)
 * still gets it.
 */

/** Below this many characters a data: URL is cheap enough to hand to the DOM as it is. */
const MIN_LENGTH = 48 * 1024;
/** Pictures kept ready at once, and their total size as text. Past either, the least recently shown go. */
const MAX_ENTRIES = 240;
const MAX_CHARS = 400 * 1024 * 1024;

const cache = new Map<string, string>();
let chars = 0;

const canMakeUrls = () => typeof URL !== "undefined" && typeof URL.createObjectURL === "function" && typeof Blob !== "undefined" && typeof atob === "function";

const toBlob = (src: string): Blob | null => {
  const comma = src.indexOf(",");
  const head = src.slice(5, comma);
  if (comma < 0 || !/;base64$/i.test(head)) return null;
  try {
    const binary = atob(src.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: head.slice(0, head.indexOf(";")) || "image/png" });
  } catch {
    return null;
  }
};

/**
 * The URL to give an <img> for `src`: a blob: URL for a large embedded
 * picture, `src` itself for anything else (small pictures, remote ones, and
 * everywhere blob URLs can't be made).
 */
export const displayUrl = (src: string): string => {
  if (src.length < MIN_LENGTH || !src.startsWith("data:image/") || !canMakeUrls()) return src;
  const hit = cache.get(src);
  if (hit !== undefined) {
    // Shown again: back to the fresh end.
    cache.delete(src);
    cache.set(src, hit);
    return hit;
  }
  const blob = toBlob(src);
  if (!blob) return src;
  const url = URL.createObjectURL(blob);
  cache.set(src, url);
  chars += src.length;
  while (cache.size > MAX_ENTRIES || (chars > MAX_CHARS && cache.size > 1)) {
    const [oldSrc, oldUrl] = cache.entries().next().value as [string, string];
    cache.delete(oldSrc);
    chars -= oldSrc.length;
    // An <img> already showing it keeps its picture; one mounted later is given a new URL.
    URL.revokeObjectURL(oldUrl);
  }
  return url;
};

/** Forget every URL made (tests). */
export const clearDisplayUrls = () => {
  for (const url of cache.values()) URL.revokeObjectURL(url);
  cache.clear();
  chars = 0;
};
