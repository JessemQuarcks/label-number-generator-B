/**
 * The Clone Stamp and the Spot Healing Brush on the canvas.
 *
 * Both paint with the brush engine: a stroke is laid down as coverage with
 * the brush's tip, size, hardness, spacing, flow, smoothing and dynamics,
 * then the tool decides what fills that coverage and the result is laid
 * over the target at the brush's Opacity — on the selected pixel layer, or
 * on its mask when the mask is targeted. A layer's mask is never painted
 * over by accident: it keeps hiding what it hid, preview included.
 *
 * - Clone Stamp: Alt-click sets the source; painting copies it, through the
 *   Clone Source transform (scale, rotation, flips), with the tool's blend
 *   mode. Aligned keeps the source-to-brush offset from stroke to stroke.
 * - Spot Healing Brush: the brushed area is rebuilt from its surroundings
 *   when the stroke ends (see lib/retouch/heal.ts).
 *
 * Either stays inside the pixel selection when there is one.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { MutableRefObject, RefObject } from "react";
import type { LabelDesign, RasterElement } from "../types";
import type { ToolId } from "../lib/tools";
import type { BrushSettings } from "../lib/brush";
import { BrushStroke } from "../lib/brush";
import { PX_PER_MM } from "../lib/units";
import { decodeRaster, pxPerMm, RASTER_DPI } from "../lib/raster";
import { track } from "../lib/track";
import type { CloneSettings, HealSettings } from "../lib/retouch/settings";
import type { Affine, CloneSource, Pt } from "../lib/retouch/clone";
import { applyAffine, cloneMap, hoverMap, invertAffine, multiplyAffine, scaleAffine, strokeAnchor } from "../lib/retouch/clone";
import type { SourceImage } from "../lib/retouch/source";
import { cropGrey, cropRgba, pasteRgba, regionToLabel, regionTransform, sourceImage, sourceInGrid, targetCanvas } from "../lib/retouch/source";
import { healMargin, spotHeal } from "../lib/retouch/heal";
import { gridOf, coverageBounds } from "../lib/fill/engine";
import { compositeFill, greyRgba } from "../lib/fill/blend";
import { context2d, encodeRgbaPng, makeCanvas } from "../lib/selection/pixels";
import type { PaintSession, PaintTarget } from "./Canvas";

/** What the App gives the retouching tools. */
export interface CanvasRetouch {
  clone: CloneSettings;
  heal: HealSettings;
  /** The pixel selection in the target's pixels (0–255), or null when nothing is selected. */
  clip?: (target: PaintTarget) => Uint8ClampedArray | null;
  notify: (tone: "info" | "error", message: string) => void;
}

/** Sent with `onBeginPaint` so the App can pick (or make) the right target. */
export interface RetouchBegin {
  tool: "clone-stamp" | "spot-heal";
  /** The tool reads more than the target layer, so an empty new layer is a fine place to paint. */
  sampleAll: boolean;
}

interface Deps {
  tool: ToolId;
  design: LabelDesign;
  previewNumber: number;
  scale: number;
  brush: BrushSettings;
  retouch?: CanvasRetouch;
  /** The one selected pixel layer, if any: what the overlay shows when sampling the current layer. */
  selectedRaster: RasterElement | null;
  pointToMm: (clientX: number, clientY: number) => Pt;
  paintCanvasRef: RefObject<HTMLCanvasElement>;
  lastPaintPoint: MutableRefObject<{ id: string; x: number; y: number } | null>;
  onBeginPaint: (erase: boolean, retouch?: RetouchBegin) => PaintTarget | null;
  onCommitPaint: (target: PaintTarget, src: string, label?: string) => void;
  setPaint: (session: PaintSession | null) => void;
}

/** The brush, painting coverage only: the colour is the tool's business. */
const coverageBrush = (brush: BrushSettings, straight: boolean, color: string): BrushSettings => ({
  ...brush,
  color,
  secondaryColor: color,
  blendMode: "normal",
  protectTransparency: false,
  fgBgJitter: 0,
  hueJitter: 0,
  saturationJitter: 0,
  brightnessJitter: 0,
  ...(straight ? { smoothing: 0 } : {}),
});

/** Where a target sits on the label and how pointer events land in its pixels. */
const geometryOf = (target: PaintTarget) => {
  const isMask = target.kind === "mask";
  const el = target.element;
  const rect = isMask ? target.frame : { x: el.x, y: el.y, width: el.width, height: el.height };
  const pxWidth = isMask ? target.pxWidth : target.element.pxWidth;
  const pxHeight = isMask ? target.pxHeight : target.element.pxHeight;
  return { isMask, rect, pxWidth, pxHeight, strokeKey: isMask ? `${el.id}:mask` : el.id };
};

/** A 0–255 coverage as a canvas whose alpha is that coverage. */
const coverageCanvas = (cov: Uint8ClampedArray, w: number, h: number): HTMLCanvasElement | null => {
  const canvas = makeCanvas(w, h);
  const ctx = context2d(canvas);
  if (!ctx) return null;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < cov.length; i += 1) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = 255;
    img.data[i * 4 + 3] = cov[i];
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
};

const dataUrl = (canvas: HTMLCanvasElement | null): string => {
  if (!canvas) return "";
  try {
    // Not every environment returns a string here (jsdom gives null).
    const url: unknown = canvas.toDataURL("image/png");
    return typeof url === "string" ? url : "";
  } catch {
    return "";
  }
};

export const useRetouch = (deps: Deps) => {
  const latest = useRef(deps);
  latest.current = deps;
  const { tool, design, retouch, scale } = deps;

  /** Where the Clone Stamp copies from. Kept for the session, per document. */
  const [source, setSourceState] = useState<CloneSource | null>(null);
  const sourceRef = useRef<CloneSource | null>(null);
  const setSource = (next: CloneSource | null) => {
    sourceRef.current = next;
    setSourceState(next);
  };
  const activeSource = source && source.designId === design.id ? source : null;

  /** Alt is down with the Clone Stamp: the next click sets the source. */
  const [altHeld, setAltHeld] = useState(false);
  /** A Spot Healing stroke is being worked out. */
  const [busy, setBusy] = useState(false);
  /** A stroke is in progress (the overlay may hide meanwhile). */
  const [painting, setPainting] = useState(false);
  /** The source map of the stroke in progress, for the crosshair and overlay. */
  const strokeMap = useRef<Affine | null>(null);
  const markerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const lastPointer = useRef<Pt | null>(null);

  useEffect(() => {
    if (tool !== "clone-stamp") {
      setAltHeld(false);
      return;
    }
    const down = (e: KeyboardEvent) => e.key === "Alt" && setAltHeld(true);
    const up = (e: KeyboardEvent) => e.key === "Alt" && setAltHeld(false);
    const blur = () => setAltHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [tool]);

  /* ---------- what is sampled ---------- */

  /** The last source rendered, reused while nothing it depends on has changed. */
  const cache = useRef<{ key: string; elements: unknown; background: string; image: Promise<SourceImage | null> } | null>(null);

  const sourceFor = useCallback((target: PaintTarget, sample: CloneSettings["sample"], ignoreAdjustments: boolean) => {
    const { design: d, previewNumber } = latest.current;
    const key = `${target.kind}:${target.element.id}:${sample}:${ignoreAdjustments}:${previewNumber}:${target.kind === "mask" ? target.src.length : ""}`;
    const hit = cache.current;
    if (hit && hit.key === key && hit.elements === d.elements && hit.background === d.background) return hit.image;
    const image = sourceImage(d, target, { sample, ignoreAdjustments, number: previewNumber });
    cache.current = { key, elements: d.elements, background: d.background, image };
    return image;
  }, []);

  /* ---------- the crosshair and overlay ---------- */

  const brushCss = () => {
    const { brush, selectedRaster, scale: z } = latest.current;
    const perMm = selectedRaster ? pxPerMm(selectedRaster).x : RASTER_DPI / 25.4;
    return Math.max(3, (brush.size / perMm) * PX_PER_MM * z);
  };

  const overlaySource = useRef<SourceImage | null>(null);
  const overlayFrame = useRef(0);

  const drawOverlay = useCallback(() => {
    overlayFrame.current = 0;
    const canvas = overlayRef.current;
    const at = lastPointer.current;
    const src = sourceRef.current;
    const { retouch: r, scale: z, brush } = latest.current;
    if (!canvas || !r) return;
    const ctx = context2d(canvas);
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const image = overlaySource.current;
    if (!image || !at || !src) return;
    const map = strokeMap.current ?? hoverMap(src, at, r.clone);
    const cssW = canvas.clientWidth || canvas.width;
    const k = PX_PER_MM * z * (canvas.width / cssW);
    ctx.save();
    if (r.clone.overlayClipped) {
      const d = brushCss() * (canvas.width / cssW);
      ctx.beginPath();
      ctx.ellipse(at.x * k, at.y * k, d / 2, (d / 2) * (brush.roundness / 100), (brush.angle * Math.PI) / 180, 0, Math.PI * 2);
      ctx.clip();
    }
    // Source px → label mm → back through the clone map → screen.
    const m = multiplyAffine(scaleAffine(k), multiplyAffine(invertAffine(map), image.toLabel));
    ctx.setTransform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.drawImage(image.canvas, 0, 0);
    ctx.restore();
  }, []);

  const scheduleOverlay = useCallback(() => {
    if (!overlayFrame.current && typeof requestAnimationFrame !== "undefined") overlayFrame.current = requestAnimationFrame(drawOverlay);
  }, [drawOverlay]);

  useEffect(() => () => cancelAnimationFrame(overlayFrame.current), []);

  /** Put the crosshair where the brush is sampling. */
  const placeMarker = useCallback((at: Pt | null) => {
    const node = markerRef.current;
    const src = sourceRef.current;
    const { retouch: r, scale: z } = latest.current;
    if (!node || !src || !r) return;
    const p = at ? applyAffine(strokeMap.current ?? hoverMap(src, at, r.clone), at.x, at.y) : src.point;
    node.style.left = `${p.x * PX_PER_MM * z}px`;
    node.style.top = `${p.y * PX_PER_MM * z}px`;
  }, []);

  const wantsOverlay = tool === "clone-stamp" && !!retouch?.clone.showOverlay && !!activeSource;
  const overlayTarget: PaintTarget | null = deps.selectedRaster ? { kind: "layer", element: deps.selectedRaster } : null;
  const overlayKey = wantsOverlay
    ? `${retouch?.clone.sample}:${retouch?.clone.ignoreAdjustments}:${overlayTarget?.element.id ?? ""}:${overlayTarget?.element.src.length ?? 0}`
    : "";

  // Load what the overlay shows whenever it could change.
  useEffect(() => {
    if (!wantsOverlay || !retouch) {
      overlaySource.current = null;
      return;
    }
    const target = overlayTarget;
    if (!target && retouch.clone.sample === "current") {
      overlaySource.current = null;
      return;
    }
    let live = true;
    // With nothing selected, a composite sample still shows: read it as if for a new layer on top.
    const t: PaintTarget =
      target ?? { kind: "layer", element: { id: "", type: "raster", name: "", x: 0, y: 0, width: design.width, height: design.height, rotation: 0, visible: true, src: "", pxWidth: Math.round((design.width / 25.4) * RASTER_DPI), pxHeight: Math.round((design.height / 25.4) * RASTER_DPI) } as RasterElement };
    void sourceFor(t, retouch.clone.sample, retouch.clone.ignoreAdjustments).then((img) => {
      if (!live) return;
      overlaySource.current = img;
      scheduleOverlay();
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- overlayKey sums up what the source depends on
  }, [overlayKey, design.elements, wantsOverlay]);

  // Size and resolution of the overlay follow the zoom.
  useEffect(() => {
    if (wantsOverlay) scheduleOverlay();
  }, [wantsOverlay, scale, scheduleOverlay, retouch?.clone]);

  /* ---------- pointer ---------- */

  const onPointerMove = (e: React.PointerEvent) => {
    if (tool !== "clone-stamp") return;
    if (e.altKey !== altHeld) setAltHeld(e.altKey);
    const at = deps.pointToMm(e.clientX, e.clientY);
    lastPointer.current = at;
    placeMarker(at);
    if (wantsOverlay) scheduleOverlay();
  };

  const onPointerLeave = () => {
    lastPointer.current = null;
    placeMarker(null);
    if (wantsOverlay) scheduleOverlay();
  };

  /** Alt-click: the clone source. */
  const setSourceAt = (at: Pt) => {
    setSource({ designId: latest.current.design.id, point: at, anchor: null });
    strokeMap.current = null;
    lastPointer.current = at;
    // The crosshair is rendered on the next pass; place it then.
    requestAnimationFrame?.(() => placeMarker(at));
  };

  const startClone = (event: React.PointerEvent) => {
    event.preventDefault();
    const d = latest.current;
    const r = d.retouch;
    if (!r) return;
    const at0 = d.pointToMm(event.clientX, event.clientY);
    if (event.altKey) {
      setSourceAt(at0);
      return;
    }
    const src = sourceRef.current;
    if (!src || src.designId !== d.design.id) {
      r.notify("info", "Alt-click to set where the Clone Stamp copies from, then paint.");
      return;
    }
    const s = r.clone;
    const target = d.onBeginPaint(false, { tool: "clone-stamp", sampleAll: s.sample !== "current" });
    if (!target) return;
    const g = geometryOf(target);
    const { dest, next } = strokeAnchor(src, at0, s.aligned);
    setSource(next);
    const map = cloneMap(src.point, dest, s);
    strokeMap.current = map;

    const toPx = (e: { clientX: number; clientY: number; pressure?: number; pointerType?: string }) => {
      const p = d.pointToMm(e.clientX, e.clientY);
      const pressure = e.pointerType === "pen" && e.pressure ? e.pressure : 1;
      return { x: ((p.x - g.rect.x) * g.pxWidth) / g.rect.width, y: ((p.y - g.rect.y) * g.pxHeight) / g.rect.height, pressure };
    };
    const settings = coverageBrush(d.brush, event.shiftKey, "#ffffff");
    const stroke = new BrushStroke(g.pxWidth, g.pxHeight, settings, false);
    const last = d.lastPaintPoint.current;
    if (event.shiftKey && last && last.id === g.strokeKey) stroke.addPoint({ x: last.x, y: last.y, pressure: 1 });
    const first = toPx(event);
    stroke.addPoint(first);
    let latestPoint = first;
    d.setPaint({ id: target.element.id, rect: g.rect, pxWidth: g.pxWidth, pxHeight: g.pxHeight, mask: g.isMask });
    setPainting(true);

    // Everything the stroke needs, made once.
    const ready = (async () => {
      const grid = gridOf(target);
      const [base, image] = await Promise.all([targetCanvas(target), sourceFor(target, s.sample, s.ignoreAdjustments)]);
      if (!image) return null;
      const cloned = makeCanvas(g.pxWidth, g.pxHeight);
      const cctx = context2d(cloned);
      if (!cctx) return null;
      cctx.setTransform(regionTransform(image, grid, null, map));
      cctx.imageSmoothingQuality = "high";
      cctx.drawImage(image.canvas, 0, 0);
      cctx.setTransform(1, 0, 0, 1, 0, 0);
      if (g.isMask && s.sample !== "current") {
        // A mask takes greys.
        const data = cctx.getImageData(0, 0, g.pxWidth, g.pxHeight);
        const grey = greyRgba({ width: g.pxWidth, height: g.pxHeight, data: data.data });
        data.data.set(grey.data);
        cctx.putImageData(data, 0, 0);
      }
      const cov = r.clip?.(target) ?? null;
      const clip = cov ? coverageCanvas(cov, g.pxWidth, g.pxHeight) : null;
      return { base, cloned, clip, scratch: makeCanvas(g.pxWidth, g.pxHeight) };
    })();
    let parts: Awaited<typeof ready> = null;

    let frame = 0;
    const draw = () => {
      frame = 0;
      const display = d.paintCanvasRef.current;
      const ctx = display ? context2d(display) : null;
      if (!display || !ctx || !parts) return;
      const t = context2d(parts.scratch);
      if (!t) return;
      t.globalCompositeOperation = "source-over";
      t.clearRect(0, 0, parts.scratch.width, parts.scratch.height);
      t.drawImage(parts.cloned, 0, 0);
      t.globalCompositeOperation = "destination-in";
      t.drawImage(stroke.stroke, 0, 0);
      if (parts.clip) t.drawImage(parts.clip, 0, 0);
      t.globalCompositeOperation = "source-over";
      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, display.width, display.height);
      if (parts.base) ctx.drawImage(parts.base, 0, 0, display.width, display.height);
      ctx.globalAlpha = d.brush.opacity / 100;
      ctx.globalCompositeOperation = s.mode === "normal" ? "source-over" : s.mode;
      ctx.drawImage(parts.scratch, 0, 0);
      ctx.restore();
      stroke.dirty = false;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    void ready.then((p) => {
      parts = p;
      stroke.dirty = true;
      schedule();
    });
    const airbrush = settings.airbrush ? window.setInterval(() => (stroke.tick(), schedule()), 40) : 0;

    track(
      (e) => {
        latestPoint = toPx(e);
        stroke.addPoint(latestPoint);
        schedule();
      },
      () => {
        window.clearInterval(airbrush);
        d.lastPaintPoint.current = { id: g.strokeKey, x: latestPoint.x, y: latestPoint.y };
        void ready.then((p) => {
          if (frame) cancelAnimationFrame(frame);
          parts = p;
          draw();
          strokeMap.current = null;
          setPainting(false);
          const out = p ? dataUrl(d.paintCanvasRef.current) : "";
          if (!p) r.notify("error", "Couldn't read the clone source in this browser.");
          if (out.startsWith("data:image/png")) {
            d.onCommitPaint(target, out, "Clone Stamp");
            void decodeRaster(out).then(() => d.setPaint(null));
          } else {
            d.setPaint(null);
          }
        });
      }
    );
  };

  const startHeal = (event: React.PointerEvent) => {
    event.preventDefault();
    const d = latest.current;
    const r = d.retouch;
    if (!r) return;
    const s = r.heal;
    const target = d.onBeginPaint(false, { tool: "spot-heal", sampleAll: s.sampleAll });
    if (!target) return;
    const g = geometryOf(target);
    const toPx = (e: { clientX: number; clientY: number; pressure?: number; pointerType?: string }) => {
      const p = d.pointToMm(e.clientX, e.clientY);
      const pressure = e.pointerType === "pen" && e.pressure ? e.pressure : 1;
      return { x: ((p.x - g.rect.x) * g.pxWidth) / g.rect.width, y: ((p.y - g.rect.y) * g.pxHeight) / g.rect.height, pressure };
    };
    // The stroke shows as a dark wash until it is healed, as in Photoshop.
    const settings = coverageBrush(d.brush, event.shiftKey, "#202020");
    const stroke = new BrushStroke(g.pxWidth, g.pxHeight, settings, false);
    const last = d.lastPaintPoint.current;
    if (event.shiftKey && last && last.id === g.strokeKey) stroke.addPoint({ x: last.x, y: last.y, pressure: 1 });
    const first = toPx(event);
    stroke.addPoint(first);
    let latestPoint = first;
    d.setPaint({ id: target.element.id, rect: g.rect, pxWidth: g.pxWidth, pxHeight: g.pxHeight, mask: g.isMask });
    setPainting(true);
    const basePromise = targetCanvas(target);
    let base: HTMLCanvasElement | null = null;

    let frame = 0;
    const draw = () => {
      frame = 0;
      const display = d.paintCanvasRef.current;
      const ctx = display ? context2d(display) : null;
      if (!display || !ctx) return;
      ctx.save();
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, display.width, display.height);
      if (base) ctx.drawImage(base, 0, 0, display.width, display.height);
      ctx.globalAlpha = 0.5;
      ctx.drawImage(stroke.stroke, 0, 0);
      ctx.restore();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    void basePromise.then((b) => {
      base = b;
      schedule();
    });
    schedule();
    const airbrush = settings.airbrush ? window.setInterval(() => (stroke.tick(), schedule()), 40) : 0;

    const finish = async (): Promise<string> => {
      const b = await basePromise;
      const sctx = context2d(stroke.stroke);
      const bctx = b ? context2d(b) : null;
      if (!b || !sctx || !bctx) return "";
      const W = g.pxWidth;
      const H = g.pxHeight;
      let strokeData: Uint8ClampedArray;
      let baseData: Uint8ClampedArray;
      try {
        strokeData = sctx.getImageData(0, 0, W, H).data;
        baseData = bctx.getImageData(0, 0, W, H).data;
      } catch {
        return "";
      }
      const cov = new Uint8ClampedArray(W * H);
      for (let i = 0; i < cov.length; i += 1) cov[i] = strokeData[i * 4 + 3];
      const clip = r.clip?.(target);
      if (clip) for (let i = 0; i < cov.length; i += 1) cov[i] = Math.round((cov[i] * clip[i]) / 255);
      const spot = coverageBounds(cov, W, H);
      if (!spot) return "";
      const m = healMargin(spot);
      const region = { x0: Math.max(0, spot.x0 - m), y0: Math.max(0, spot.y0 - m), x1: Math.min(W, spot.x1 + m), y1: Math.min(H, spot.y1 + m) };
      const full = { width: W, height: H, data: baseData };
      if (g.isMask) for (let i = 3; i < baseData.length; i += 4) baseData[i] = 255;
      let img = cropRgba(full, region);
      if (s.sampleAll) {
        const grid = gridOf(target);
        const image = await sourceImage(d.design, target, { sample: "all", ignoreAdjustments: false, number: d.previewNumber, rect: regionToLabel(grid, region, 0.5) });
        const sampled = image ? sourceInGrid(image, grid, region, null, g.isMask) : null;
        if (!sampled) return "";
        img = sampled;
      }
      const covRegion = cropGrey(cov, W, region);
      const healed = await spotHeal({
        img,
        cov: covRegion,
        type: s.type,
        diffusion: s.diffusion,
        keepDetail: s.mode === "replace",
        seed: (Date.now() & 0xffff) + 1,
      });
      const laid = compositeFill(cropRgba(full, region), g.isMask ? greyRgba(healed) : healed, covRegion, {
        mode: s.mode === "replace" ? "normal" : s.mode,
        opacity: d.brush.opacity,
        preserveTransparency: false,
      });
      pasteRgba(full, laid, region);
      // Show the result straight away while it is encoded and decoded.
      const display = d.paintCanvasRef.current;
      const dctx = display ? context2d(display) : null;
      if (display && dctx) {
        const out = dctx.createImageData(W, H);
        out.data.set(full.data);
        dctx.putImageData(out, 0, 0);
      }
      return encodeRgbaPng(full);
    };

    track(
      (e) => {
        latestPoint = toPx(e);
        stroke.addPoint(latestPoint);
        schedule();
      },
      () => {
        window.clearInterval(airbrush);
        d.lastPaintPoint.current = { id: g.strokeKey, x: latestPoint.x, y: latestPoint.y };
        setBusy(true);
        // Let the last of the stroke show before the work starts.
        window.setTimeout(() => {
          finish()
            .catch(() => "")
            .then((out) => {
              if (frame) cancelAnimationFrame(frame);
              setBusy(false);
              setPainting(false);
              if (out.startsWith("data:image/png")) {
                d.onCommitPaint(target, out, "Spot Healing Brush");
                void decodeRaster(out).then(() => d.setPaint(null));
              } else {
                d.setPaint(null);
              }
            });
        }, 0);
      }
    );
  };

  /** Handle a press on the canvas; false when the tool isn't a retouching one. */
  const onPointerDown = (event: React.PointerEvent): boolean => {
    if (tool === "clone-stamp") {
      startClone(event);
      return true;
    }
    if (tool === "spot-heal") {
      if (busy) return true;
      startHeal(event);
      return true;
    }
    return false;
  };

  const showOverlay = wantsOverlay && !(painting && retouch?.clone.overlayAutoHide) && !altHeld;

  const overlay = (px: (mm: number) => number) => {
    if (tool !== "clone-stamp" || !retouch) return null;
    const w = px(design.width);
    const h = px(design.height);
    const res = Math.min(1, 4096 / Math.max(w, h, 1));
    return (
      <>
        {showOverlay && (
          <canvas
            ref={overlayRef}
            aria-hidden="true"
            data-clone-overlay=""
            width={Math.max(1, Math.round(w * res))}
            height={Math.max(1, Math.round(h * res))}
            className="pointer-events-none absolute left-0 top-0"
            style={{
              width: w,
              height: h,
              opacity: retouch.clone.overlayOpacity / 100,
              filter: retouch.clone.overlayInvert ? "invert(1)" : undefined,
            }}
          />
        )}
        {activeSource && (
          <div
            ref={markerRef}
            aria-hidden="true"
            data-clone-source=""
            className="clone-source-marker pointer-events-none absolute"
            style={{ left: px(activeSource.point.x), top: px(activeSource.point.y) }}
          />
        )}
      </>
    );
  };

  /** Alt with the Clone Stamp shows a target; healing shows it is busy. */
  const cursor = tool === "clone-stamp" && altHeld ? "crosshair" : tool === "spot-heal" && busy ? "progress" : null;

  return { onPointerDown, onPointerMove, onPointerLeave, overlay, cursor, altHeld, busy, source: activeSource, clearSource: () => setSource(null) };
};
