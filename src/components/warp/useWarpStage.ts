/**
 * The picture area Puppet Warp and Perspective Warp share: the layer drawn
 * with room around it (a warp may pull the picture past its own edge), the
 * design's other layers behind it, zoom, and panning with Space.
 *
 * The workspaces hand `paint` a function that draws the warped picture into
 * a buffer; everything they lay over the picture (pins, mesh, planes) they
 * place with `toScreen` and read back from the pointer with `toPoint`, both
 * in fractions of the layer.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FilterSettings } from "../../types";
import type { Pixels } from "../../lib/filters";
import { drawMesh } from "../../lib/filters/meshWarp";
import type { WarpMesh } from "../../lib/filters/meshWarp";
import { runFilters } from "../../lib/filters/runner";
import { context2d } from "../../lib/selection/pixels";
import type { StageSurface } from "./stageSurface";
import { createStageSurface, offscreenStageAvailable } from "./stageSurface";

export interface WarpBackdrop {
  /** The design's other layers, drawn over the layer's own box ("all"). */
  render: (use: string) => Promise<Pixels | null>;
}

export interface WarpWorkspaceProps<S> {
  settings: S;
  /** Where it applies, for the subtitle. */
  target: string;
  /** The whole layer, shrunk to a size the workspace can warp quickly. Null while loading or where pixels can't be read. */
  sample: Pixels | null;
  /** Sample pixels per document pixel. */
  sampleScale?: number;
  /** Filters beneath this one, applied to the picture first. */
  below?: FilterSettings[];
  backdrop?: WarpBackdrop;
  onChange: (settings: S) => void;
  onOk: (settings: S) => void;
  onCancel: () => void;
}

export const ZOOM_STEPS = [0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
/** Room around the layer, as a part of its longer side. */
const MARGIN = 0.4;
/** Fit in View shows the layer with this much of the room around it: somewhere to drag a pin or a corner to. */
const FIT_ROOM = 1.36;

export interface StageLayout {
  /** The layer's box on screen, inside the frame (CSS px). */
  x: number;
  y: number;
  width: number;
  height: number;
  /** The frame: the box with its room around it. */
  frameWidth: number;
  frameHeight: number;
  /** Screen px per document px, and per sample px. */
  scale: number;
  perSample: number;
  fitScale: number;
}

export const useWarpStage = ({ sample, sampleScale = 1, below, backdrop, showBackdrop }: { sample: Pixels | null; sampleScale?: number; below?: FilterSettings[]; backdrop?: WarpBackdrop; showBackdrop: boolean }) => {
  // What the warp works on: the layer with the filters beneath this one.
  const [base, setBase] = useState<Pixels | null>(null);
  useEffect(() => {
    setBase(null);
    if (!sample) return;
    let live = true;
    const stack = (below ?? []).map((b) => ({ settings: b, blendMode: "normal" as const, opacity: 100 }));
    const stop = new AbortController();
    void runFilters({ img: sample, stack, mask: null, pxScale: sampleScale }, { priority: "interactive", signal: stop.signal }).then(
      (px) => live && setBase(px),
      () => live && setBase(sample)
    );
    return () => {
      live = false;
      stop.abort();
    };
  }, [sample, sampleScale, below]);

  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const backdropRef = useRef<HTMLCanvasElement>(null);
  const [stage, setStage] = useState({ w: 900, h: 600 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setStage({ w: r.width, h: r.height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [zoom, setZoom] = useState<number | "fit">("fit");
  const margin = sample ? Math.round(MARGIN * Math.max(sample.width, sample.height)) : 0;
  const layout = useMemo<StageLayout | null>(() => {
    if (!sample) return null;
    // Zoom is in document pixels: 100 % shows one document pixel per screen pixel.
    const docW = sample.width / sampleScale;
    const fit = Math.max(40, Math.min((stage.w - 32) / (sample.width * FIT_ROOM), (stage.h - 32) / (sample.height * FIT_ROOM), 4) * sample.width);
    const width = zoom === "fit" ? fit : Math.max(8, docW * zoom);
    const perSample = width / sample.width;
    return {
      x: margin * perSample,
      y: margin * perSample,
      width,
      height: sample.height * perSample,
      frameWidth: (sample.width + 2 * margin) * perSample,
      frameHeight: (sample.height + 2 * margin) * perSample,
      scale: width / docW,
      perSample,
      fitScale: fit / docW,
    };
  }, [sample, sampleScale, stage, zoom, margin]);

  // The layer sits in the middle of its room: start (and zoom) looking at it.
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !layout) return;
    el.scrollLeft = Math.max(0, (el.scrollWidth - el.clientWidth) / 2);
    el.scrollTop = Math.max(0, (el.scrollHeight - el.clientHeight) / 2);
  }, [layout?.frameWidth, layout?.frameHeight, stage.w, stage.h]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomBy = (dir: 1 | -1) => {
    const cur = zoom === "fit" ? layout?.fitScale ?? 1 : zoom;
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur * 1.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur * 0.99);
    if (next) setZoom(next);
  };

  /* ---------- the backdrop ---------- */

  const [backdropOk, setBackdropOk] = useState(true);
  useEffect(() => {
    if (!showBackdrop || !backdrop) return;
    let live = true;
    void backdrop.render("all").then(
      (px) => {
        if (!live) return;
        setBackdropOk(!!px);
        const canvas = backdropRef.current;
        const ctx = canvas && px ? context2d(canvas) : null;
        if (!canvas || !px || !ctx) return;
        canvas.width = px.width;
        canvas.height = px.height;
        const img = ctx.createImageData(px.width, px.height);
        img.data.set(px.data);
        ctx.putImageData(img, 0, 0);
      },
      () => live && setBackdropOk(false)
    );
    return () => {
      live = false;
    };
  }, [showBackdrop, backdrop]);

  /* ---------- the picture ---------- */

  const out = useRef<{ px: Pixels; image: ImageData } | null>(null);
  /**
   * Draw the picture on the main thread: `draw` fills a buffer the size of the layer plus
   * `margin` px of room on every side. Does nothing where there is no canvas to show it on.
   */
  const paint = useCallback(
    (draw: (out: Pixels, margin: number) => void) => {
      const canvas = canvasRef.current;
      const ctx = canvas ? context2d(canvas) : null;
      if (!canvas || !ctx || !sample) return;
      const w = sample.width + 2 * margin;
      const h = sample.height + 2 * margin;
      if (!out.current || out.current.px.width !== w || out.current.px.height !== h) {
        canvas.width = w;
        canvas.height = h;
        const image = ctx.createImageData(w, h);
        out.current = { px: { width: w, height: h, data: image.data }, image };
      }
      draw(out.current.px, margin);
      ctx.putImageData(out.current.image, 0, 0);
    },
    [sample, margin]
  );

  /* ---------- the picture, drawn off the main thread ---------- */

  // Where the browser can, the canvas is handed to a worker (OffscreenCanvas) and the mesh is drawn there:
  // a few megapixels per pointer move would otherwise hold up the pins being dragged.
  const surfaces = useRef(new Map<HTMLCanvasElement, { surface: StageSurface; base: Pixels | null; margin: number }>());
  /** Canvases that are drawn on here, for good (a canvas with a context can't be handed over, nor one handed over drawn on). */
  const local = useRef(new WeakSet<HTMLCanvasElement>());
  /** Bumped when a worker fails: a canvas it took is lost, so a fresh one is mounted in its place. */
  const [canvasKey, setCanvasKey] = useState(0);
  const lastMesh = useRef<{ mesh: WarpMesh | null } | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const all = surfaces.current;
    return () => {
      mounted.current = false;
      // Not at once: in development React unmounts and remounts effects, and the canvas (already handed over) lives on.
      window.setTimeout(() => {
        if (mounted.current) return;
        for (const s of all.values()) s.surface.dispose();
        all.clear();
      }, 500);
    };
  }, []);

  /**
   * Draw the picture through `mesh` — vertex positions in the canvas's own
   * pixels, the room around the layer (`margin`) included — or, for null, as
   * it is. Does nothing where there is no canvas to show it on.
   */
  const paintMesh = useCallback(
    (mesh: WarpMesh | null) => {
      lastMesh.current = { mesh };
      const canvas = canvasRef.current;
      const b = base;
      if (!canvas || !b) return;
      let entry = surfaces.current.get(canvas);
      if (!entry && !local.current.has(canvas)) {
        const surface = offscreenStageAvailable(canvas)
          ? createStageSurface(canvas, () => {
              surfaces.current.delete(canvas);
              setCanvasKey((k) => k + 1);
            })
          : null;
        if (surface) {
          // A canvas that has left the page took its worker's purpose with it.
          for (const [c, old] of surfaces.current) {
            if (c.isConnected) continue;
            old.surface.dispose();
            surfaces.current.delete(c);
          }
          entry = { surface, base: null, margin: -1 };
          surfaces.current.set(canvas, entry);
        } else local.current.add(canvas);
      }
      if (entry) {
        if (entry.base !== b || entry.margin !== margin) {
          entry.surface.setBase(b, margin);
          entry.base = b;
          entry.margin = margin;
        }
        entry.surface.draw(mesh);
        return;
      }
      paint((out, m) => {
        if (mesh) {
          drawMesh(b, mesh, out);
          return;
        }
        // Nothing warped: the picture as it is.
        out.data.fill(0);
        for (let y = 0; y < b.height; y += 1) out.data.set(b.data.subarray(y * b.width * 4, (y + 1) * b.width * 4), ((y + m) * out.width + m) * 4);
      });
    },
    [base, margin, paint]
  );
  // A fresh canvas after a worker failed: show what was last drawn.
  const paintMeshRef = useRef(paintMesh);
  paintMeshRef.current = paintMesh;
  useLayoutEffect(() => {
    if (canvasKey > 0 && lastMesh.current) {
      out.current = null;
      paintMeshRef.current(lastMesh.current.mesh);
    }
  }, [canvasKey]);

  /** A pointer position as fractions of the layer (0…1 across it, less or more in the room around). */
  const toPoint = useCallback(
    (clientX: number, clientY: number) => {
      if (!layout) return { x: 0, y: 0 };
      const r = frameRef.current?.getBoundingClientRect();
      const k = r && r.width > 0 ? layout.frameWidth / r.width : 1;
      return { x: ((clientX - (r?.left ?? 0)) * k - layout.x) / layout.width, y: ((clientY - (r?.top ?? 0)) * k - layout.y) / layout.height };
    },
    [layout]
  );
  /** Where a point of the layer is inside the frame, in CSS px. */
  const toScreen = useCallback((x: number, y: number) => (layout ? { x: layout.x + x * layout.width, y: layout.y + y * layout.height } : { x: 0, y: 0 }), [layout]);

  /* ---------- panning with Space ---------- */

  const [spaceDown, setSpaceDown] = useState(false);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  /** Start panning if Space is held (or the middle button is down). True if the press was taken. */
  const panStart = (e: React.PointerEvent): boolean => {
    const el = stageRef.current;
    if (!el || (!spaceDown && e.button !== 1)) return false;
    e.preventDefault();
    pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
    return true;
  };
  const panMove = (e: React.PointerEvent): boolean => {
    const el = stageRef.current;
    if (!pan.current || !el) return false;
    el.scrollLeft = pan.current.left - (e.clientX - pan.current.x);
    el.scrollTop = pan.current.top - (e.clientY - pan.current.y);
    return true;
  };
  const panEnd = (): boolean => {
    const was = !!pan.current;
    pan.current = null;
    return was;
  };

  return {
    base,
    sample,
    stageRef,
    frameRef,
    canvasRef,
    backdropRef,
    layout,
    margin,
    zoom,
    setZoom,
    zoomBy,
    backdropShown: showBackdrop && !!backdrop && backdropOk,
    hasBackdrop: !!backdrop,
    paintMesh,
    canvasKey,
    toPoint,
    toScreen,
    spaceDown,
    setSpaceDown,
    panStart,
    panMove,
    panEnd,
  };
};

export type WarpStage = ReturnType<typeof useWarpStage>;

/** Is the user typing in a field (so plain keys belong to it, not to the workspace)? */
export const isTyping = (e: KeyboardEvent): boolean => {
  const t = e.target instanceof Element ? e.target : null;
  const tag = t?.tagName;
  const kind = t?.getAttribute("type");
  return (tag === "INPUT" && kind !== "checkbox" && kind !== "range") || tag === "TEXTAREA" || tag === "SELECT";
};

/** Run `fn` before the next repaint — or soon, where there are no frames to wait for. */
export const nextFrame = (fn: () => void): number =>
  typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(fn) : window.setTimeout(fn, 16);
export const cancelFrame = (id: number) => (typeof window.cancelAnimationFrame === "function" ? window.cancelAnimationFrame(id) : window.clearTimeout(id));

/** View choices are the workspaces', not the filters': they carry over to the next warp. */
export const warpView = { showBackdrop: true };
