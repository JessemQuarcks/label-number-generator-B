/**
 * Draws the warp workspaces' picture off the main thread.
 *
 * Puppet Warp and Perspective Warp redraw the whole layer through a triangle
 * mesh on every pointer move — a few megapixels each time. Here that happens
 * in a worker, straight onto the workspace's own canvas (handed over with
 * transferControlToOffscreen), so dragging a pin never waits for the picture
 * and the picture never holds up the pins.
 *
 * Messages in: { type: "init", canvas }, { type: "base", img, margin },
 * { type: "draw", seq, mesh | null }. Out: { type: "drawn", seq } after each
 * draw, or { type: "failed" } where this engine can't draw on the canvas.
 */
import type { Pixels } from "../../lib/filters/noise";
import { drawMesh } from "../../lib/filters/meshWarp";
import type { WarpMesh } from "../../lib/filters/meshWarp";

type Incoming =
  | { type: "init"; canvas: OffscreenCanvas }
  | { type: "base"; img: Pixels; margin: number }
  | { type: "draw"; seq: number; mesh: WarpMesh | null };

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<Incoming>) => void) | null;
  postMessage: (message: unknown) => void;
};

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let base: Pixels | null = null;
let margin = 0;
let image: ImageData | null = null;

scope.onmessage = (e) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      canvas = m.canvas;
      ctx = canvas.getContext("2d");
      if (!ctx) scope.postMessage({ type: "failed" });
      return;
    }
    if (!canvas || !ctx) return;
    if (m.type === "base") {
      base = m.img;
      margin = m.margin;
      const w = base.width + 2 * margin;
      const h = base.height + 2 * margin;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      image = new ImageData(w, h);
      return;
    }
    if (base && image) {
      const out: Pixels = { width: image.width, height: image.height, data: image.data };
      if (m.mesh) drawMesh(base, m.mesh, out);
      else {
        // Nothing warped: the picture as it is, in the middle of its room.
        out.data.fill(0);
        for (let y = 0; y < base.height; y += 1) out.data.set(base.data.subarray(y * base.width * 4, (y + 1) * base.width * 4), ((y + margin) * out.width + margin) * 4);
      }
      ctx.putImageData(image, 0, 0);
    }
    scope.postMessage({ type: "drawn", seq: m.seq });
  } catch {
    scope.postMessage({ type: "failed" });
  }
};
