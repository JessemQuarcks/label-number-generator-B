/**
 * Finding faces for Liquify with the local AI server: "face", asked of the
 * text segmenter, comes back as a mask; each separate patch of it is a
 * face's box. The features inside are then placed where they sit on most
 * faces, to be nudged with the Face tool. (Where the browser has a face
 * detector of its own, Liquify uses that first — see Liquify.tsx.)
 */
import type { AiApi } from "./ai/useAi";
import type { Pixels } from "./filters";
import { decodeToGray, encodeRgbaPng } from "./selection/pixels";

export interface FaceBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The boxes of the separate patches of a mask (0–255), as fractions of it, biggest first. Specks are left out. */
export const maskBoxes = (mask: ArrayLike<number>, width: number, height: number, max = 12): FaceBox[] => {
  // Patches are found on a grid of at most 160 cells a side: plenty for faces, quick on any picture.
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 160));
  const gw = Math.ceil(width / step);
  const gh = Math.ceil(height / step);
  const on = new Uint8Array(gw * gh);
  for (let y = 0; y < gh; y += 1) {
    for (let x = 0; x < gw; x += 1) {
      const px = Math.min(width - 1, x * step + (step >> 1));
      const py = Math.min(height - 1, y * step + (step >> 1));
      on[y * gw + x] = mask[py * width + px] >= 128 ? 1 : 0;
    }
  }
  const boxes: (FaceBox & { area: number })[] = [];
  const stack: number[] = [];
  for (let start = 0; start < on.length; start += 1) {
    if (on[start] !== 1) continue;
    let x0 = gw;
    let y0 = gh;
    let x1 = -1;
    let y1 = -1;
    let area = 0;
    on[start] = 2;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop() as number;
      const x = i % gw;
      const y = (i - x) / gw;
      area += 1;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const j = ny * gw + nx;
        if (on[j] === 1) {
          on[j] = 2;
          stack.push(j);
        }
      }
    }
    // A face is more than a few cells.
    if (area >= 12 && x1 - x0 >= 2 && y1 - y0 >= 2) boxes.push({ x: x0 / gw, y: y0 / gh, width: (x1 - x0 + 1) / gw, height: (y1 - y0 + 1) / gh, area });
  }
  return boxes
    .sort((a, b) => b.area - a.area)
    .slice(0, max)
    .map(({ x, y, width: w, height: h }) => ({ x, y, width: w, height: h }));
};

/** Liquify's face finder, when the AI server can segment by description; otherwise undefined. */
export const liquifyFaceFinder = (ai: AiApi): ((img: Pixels) => Promise<FaceBox[]>) | undefined => {
  if (ai.status !== "online" || !ai.can("segment_text")) return undefined;
  return async (img) => {
    // The models see the picture over white, as the selection tools send it.
    const flat = new Uint8ClampedArray(img.data.length);
    for (let i = 0; i < flat.length; i += 4) {
      const a = img.data[i + 3] / 255;
      flat[i] = img.data[i] * a + 255 * (1 - a);
      flat[i + 1] = img.data[i + 1] * a + 255 * (1 - a);
      flat[i + 2] = img.data[i + 2] * a + 255 * (1 - a);
      flat[i + 3] = 255;
    }
    const out = await ai.run("segment_text", { image: encodeRgbaPng({ width: img.width, height: img.height, data: flat }), prompt: "face" }, "Liquify: Detect faces");
    if (out.found === false) return [];
    const gray = await decodeToGray(out.mask, img.width, img.height);
    if (!gray) throw new Error("The AI server returned a mask this browser could not read.");
    return maskBoxes(gray, img.width, img.height);
  };
};
