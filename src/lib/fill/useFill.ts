/**
 * Fill commands for the editor: Edit ▸ Fill…, the quick-fill keys, Fill
 * Path, the Paint Bucket and Define Pattern. One place decides what a fill
 * paints on, which area it covers and what it is made of, so all of them
 * behave alike and share their settings.
 */
import type { ActionCommand } from "../actions/model";
import { useCallback, useEffect, useRef, useState } from "react";
import type { LabelDesign, RasterElement, VectorPath } from "../../types";
import { DEFAULT_PATTERN } from "../gradients";
import type { PaintTarget } from "../../components/Canvas";
import type { SelectionApi } from "../selection/useSelection";
import { selectionBounds, boundsToMm } from "../selection/mask";
import { composeRgba } from "../selection/compose";
import { decodeToRgba, encodeRgbaPng } from "../selection/pixels";
import type { Pt } from "../paths/bezier";
import type { Rgba } from "./blend";
import type { FillSettings } from "./settings";
import { solidColorOf } from "./settings";
import type { CustomPattern, PatternTile } from "./patterns";
import { applyAffine, CUSTOM_TILE_MAX_PX, loadCustomPatterns, MAX_CUSTOM_PATTERNS, presetTile, saveCustomPatterns } from "./patterns";
import {
  applyFill,
  bucketCoverage,
  bucketCoverageFromLabel,
  contentAwareToFill,
  coverageBounds,
  fullCoverage,
  gridOf,
  intersectCoverage,
  pathCoverage,
  patternFill,
  planContentAware,
  pxPerMmOf,
  selectionCoverage,
  solidFill,
  targetPixels,
} from "./engine";
import type { Bounds, Grid } from "./engine";
import { runContentAware } from "./contentAwareRunner";
import { isCancelled } from "../jobs";
import { withActivity } from "../jobs/activity";

export interface FillDeps {
  design: LabelDesign;
  previewNumber: number;
  sel: SelectionApi;
  settings: FillSettings;
  setSettings: (patch: Partial<FillSettings>) => void;
  colors: { foreground: string; background: string };
  /** What a fill paints on (the selected pixel layer, its mask, or a new layer); null cancels. */
  beginPaint: () => PaintTarget | null;
  /** Write the fill's pixels as one undo step called `label`. */
  commitPaint: (target: PaintTarget, src: string, label?: string) => void;
  newPixelLayer: () => RasterElement | null;
  notify: (tone: "info" | "error", message: string) => void;
  /** The AI server's prompt-free removal of the selection; null when it isn't available. */
  aiRemove: (() => void) | null;
  /** Run an edit that is a recordable command (see lib/actions). Optional: without it, nothing is recorded. */
  asCommand?: <T>(cmd: ActionCommand, fn: () => T) => T;
}

/** Where a fill goes: the whole target or selection, or a path's area. */
export type FillArea = { kind: "selection" } | { kind: "path"; path: VectorPath; featherMm: number; antiAlias: boolean };

const blank = (w: number, h: number): Rgba => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });

export const useFill = (deps: FillDeps) => {
  const latest = useRef(deps);
  latest.current = deps;
  const [busy, setBusy] = useState<string | null>(null);
  const [patterns, setPatterns] = useState<CustomPattern[]>(() => loadCustomPatterns());

  // Another tab may define patterns too.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key.includes("fill-patterns")) setPatterns(loadCustomPatterns());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const patternsRef = useRef(patterns);
  patternsRef.current = patterns;

  /** The label as RGBA over `rect` (mm), every visible layer and the background. */
  const renderLabel = useCallback(async (rect: { x: number; y: number; width: number; height: number }, pxPerMm: number) => {
    const { design, previewNumber } = latest.current;
    return composeRgba(design, { rect, pxPerMm, background: true, number: previewNumber });
  }, []);

  /** The tile for the chosen pattern, at a resolution that suits the target. */
  const resolveTile = useCallback(async (s: FillSettings, grid: Grid): Promise<PatternTile | null> => {
    const ref = s.pattern.pattern;
    const scale = s.pattern.scale / 100;
    const perMm = pxPerMmOf(grid);
    if (ref.type === "preset") {
      const mm = Math.max(0.2, ref.spec.scale);
      return { img: presetTile(ref.spec, Math.min(1024, Math.max(8, mm * scale * perMm))), widthMm: mm, heightMm: mm };
    }
    const custom = patternsRef.current.find((p) => p.id === ref.id);
    if (!custom) return null;
    const img = await decodeToRgba(custom.src);
    return img ? { img, widthMm: custom.widthMm, heightMm: custom.heightMm } : null;
  }, []);

  /** Where a fill goes, in the target's pixels. */
  const areaOf = (target: PaintTarget, area: FillArea, grid: Grid): Uint8ClampedArray => {
    const { sel } = latest.current;
    if (area.kind === "path") return pathCoverage(target, area.path, area.antiAlias, area.featherMm);
    if (sel.hasSelection && sel.selection) return selectionCoverage(target, sel.selection);
    return fullCoverage(grid.width, grid.height);
  };

  /** The content-aware fill pixels over the target's grid. */
  const contentAware = async (
    s: FillSettings,
    base: Rgba,
    grid: Grid,
    cov: Uint8ClampedArray,
    ownPixels: boolean
  ): Promise<Rgba | null> => {
    const ca = s.contentAware;
    const b = coverageBounds(cov, grid.width, grid.height);
    if (!b) return null;
    const perMm = pxPerMmOf(grid);
    const margin = ca.samplingMargin * perMm;
    let plan;
    if (ca.sampleAll || !ownPixels) {
      // Learn from the label as it looks: render the area (plus margin) at the target's resolution.
      const { design } = latest.current;
      const corners = [
        applyAffine(grid.toLabel, b.x0, b.y0),
        applyAffine(grid.toLabel, b.x1, b.y0),
        applyAffine(grid.toLabel, b.x0, b.y1),
        applyAffine(grid.toLabel, b.x1, b.y1),
      ];
      const mm = ca.samplingMargin;
      let x0 = Math.min(...corners.map((p) => p.x)) - mm;
      let y0 = Math.min(...corners.map((p) => p.y)) - mm;
      let x1 = Math.max(...corners.map((p) => p.x)) + mm;
      let y1 = Math.max(...corners.map((p) => p.y)) + mm;
      if (ca.sampling === "whole") {
        x0 = 0;
        y0 = 0;
        x1 = design.width;
        y1 = design.height;
      }
      x0 = Math.max(0, x0);
      y0 = Math.max(0, y0);
      x1 = Math.min(design.width, x1);
      y1 = Math.min(design.height, y1);
      if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
      // No finer than the target, and no finer than needed (synthesis scales it down anyway).
      const renderPerMm = Math.min(perMm, Math.sqrt(1_600_000 / ((x1 - x0) * (y1 - y0))));
      const label = await renderLabel({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, renderPerMm);
      if (!label) return null;
      const kx = (x1 - x0) / label.width;
      const ky = (y1 - y0) / label.height;
      // Label-render px → label mm → target px.
      const t = grid.toPx;
      const sourceToTarget = {
        a: t.a * kx,
        b: t.b * kx,
        c: t.c * ky,
        d: t.d * ky,
        e: t.a * x0 + t.c * y0 + t.e,
        f: t.b * x0 + t.d * y0 + t.f,
      };
      plan = planContentAware(label, sourceToTarget, { x0: 0, y0: 0, x1: label.width, y1: label.height }, grid, cov, ca, Date.now() & 0xffff);
    } else {
      const region: Bounds =
        ca.sampling === "whole"
          ? { x0: 0, y0: 0, x1: grid.width, y1: grid.height }
          : {
              x0: Math.max(0, Math.floor(b.x0 - margin)),
              y0: Math.max(0, Math.floor(b.y0 - margin)),
              x1: Math.min(grid.width, Math.ceil(b.x1 + margin)),
              y1: Math.min(grid.height, Math.ceil(b.y1 + margin)),
            };
      plan = planContentAware(base, { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, region, grid, cov, ca, Date.now() & 0xffff);
    }
    if (!plan) return null;
    // In a worker, with its progress — and Cancel — in the indicator.
    const result = await withActivity("Content-Aware Fill", undefined, (io) => runContentAware(plan.input, io));
    return contentAwareToFill(result, plan, grid, cov);
  };

  /** Run one fill. Resolves true when something was painted. */
  const run = useCallback(
    async (s: FillSettings, area: FillArea = { kind: "selection" }, label = "Fill"): Promise<boolean> => {
      const d = latest.current;
      if (s.contents === "content-aware" && s.contentAware.engine === "ai") {
        if (area.kind === "path") {
          d.notify("info", "The AI engine fills selections — load the path as a selection first (Ctrl+Enter).");
          return false;
        }
        if (!d.sel.hasSelection) {
          d.notify("info", "Select the area to fill first.");
          return false;
        }
        if (!d.aiRemove) {
          d.notify("error", "The AI engine needs the local AI server — see the Generative AI panel, or use the built-in engine.");
          return false;
        }
        d.aiRemove();
        return true;
      }
      if (s.contents === "content-aware" && area.kind === "selection" && !d.sel.hasSelection) {
        d.notify("info", "Content-Aware fills a selection: select what to replace first.");
        return false;
      }

      let target: PaintTarget | null;
      if (s.newLayer) {
        const created = d.newPixelLayer();
        target = created ? { kind: "layer", element: created } : null;
      } else {
        target = d.beginPaint();
      }
      if (!target) return false;
      if (s.contents === "content-aware" && target.kind === "mask") {
        d.notify("info", "Content-Aware works on pixels, not masks. Click the layer thumbnail to paint pixels.");
        return false;
      }

      setBusy(s.contents === "content-aware" ? "Content-Aware Fill" : label);
      try {
        const grid = gridOf(target);
        const base = s.newLayer ? blank(grid.width, grid.height) : await targetPixels(target);
        if (!base) {
          d.notify("error", "Couldn't read this layer's pixels in this browser.");
          return false;
        }
        const cov = areaOf(target, area, grid);
        if (!coverageBounds(cov, grid.width, grid.height)) {
          d.notify("info", "The area to fill doesn't touch this layer.");
          return false;
        }
        let fill: Rgba | null = null;
        const solid = solidColorOf(s.contents, { ...d.colors, color: s.color });
        if (solid) fill = solidFill(grid, solid);
        else if (s.contents === "pattern") {
          const tile = await resolveTile(s, grid);
          if (!tile) {
            d.notify("error", "That pattern is no longer available — pick another.");
            return false;
          }
          fill = patternFill(grid, cov, tile, s.pattern);
        } else {
          const ownPixels = !s.newLayer && target.kind === "layer" && !!target.element.src;
          fill = await contentAware(s, base, grid, cov, ownPixels);
          if (!fill) {
            d.notify("error", "Content-Aware Fill found nothing to sample here — try a wider sampling area.");
            return false;
          }
        }
        if (!fill) return false;
        const src = applyFill({ target, base, cov, fill, settings: s });
        const commit = () => d.commitPaint(target, src, s.contents === "content-aware" ? "Content-Aware Fill" : label);
        // Recorded with the colour it used, so an action fills the same colour whatever the toolbar's are then.
        const recorded: FillSettings = solid && (s.contents === "foreground" || s.contents === "background") ? { ...s, contents: "color", color: solid } : s;
        if (d.asCommand && area.kind === "selection") d.asCommand({ type: "fill", settings: recorded }, commit);
        else commit();
        return true;
      } catch (e) {
        if (isCancelled(e)) d.notify("info", "Content-Aware Fill cancelled.");
        else d.notify("error", e instanceof Error ? e.message : "The fill failed.");
        return false;
      } finally {
        setBusy(null);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolveTile, renderLabel]
  );

  /** Edit ▸ Fill… with the dialog's settings, which are also remembered. */
  const fill = useCallback(
    (s: FillSettings, area?: FillArea) => {
      latest.current.setSettings(s);
      return run(s, area);
    },
    [run]
  );

  /** Alt+Backspace / Ctrl+Backspace: foreground or background, Normal at 100%, Shift keeps transparency. */
  const quickFill = useCallback(
    (contents: "foreground" | "background", preserveTransparency: boolean) =>
      run(
        { ...latest.current.settings, contents, blendMode: "normal", opacity: 100, preserveTransparency, newLayer: false },
        { kind: "selection" },
        contents === "foreground" ? "Fill with foreground" : "Fill with background"
      ),
    [run]
  );

  /** A Paint Bucket click at `at` (label mm). */
  const bucket = useCallback(
    async (at: Pt) => {
      const d = latest.current;
      const s = d.settings;
      const b = s.bucket;
      const target = d.beginPaint();
      if (!target) return false;
      setBusy("Paint Bucket");
      try {
        const grid = gridOf(target);
        const base = await targetPixels(target);
        if (!base) {
          d.notify("error", "Couldn't read this layer's pixels in this browser.");
          return false;
        }
        const opts = { tolerance: b.tolerance, contiguous: b.contiguous, antiAlias: b.antiAlias };
        let cov: Uint8ClampedArray;
        if (b.sampleAll) {
          const size = d.sel.size;
          const label = await renderLabel({ x: 0, y: 0, width: d.design.width, height: d.design.height }, size.pxPerMm);
          if (!label) {
            d.notify("error", "This browser can't read the label's pixels (a remote image may block it).");
            return false;
          }
          cov = bucketCoverageFromLabel(target, label, label.width / d.design.width, at, opts);
        } else {
          const px = applyAffine(grid.toPx, at.x, at.y);
          if (px.x < 0 || px.y < 0 || px.x >= grid.width || px.y >= grid.height) {
            d.notify("info", "Click inside the layer to fill — or turn on All layers.");
            return false;
          }
          cov = bucketCoverage(base, px, opts);
        }
        if (d.sel.hasSelection && d.sel.selection) cov = intersectCoverage(cov, selectionCoverage(target, d.sel.selection));
        if (!coverageBounds(cov, grid.width, grid.height)) return false;
        let fill: Rgba | null;
        if (b.source === "pattern") {
          const tile = await resolveTile(s, grid);
          if (!tile) {
            d.notify("error", "That pattern is no longer available — pick another.");
            return false;
          }
          fill = patternFill(grid, cov, tile, s.pattern);
        } else {
          fill = solidFill(grid, d.colors.foreground);
        }
        if (!fill) return false;
        d.commitPaint(target, applyFill({ target, base, cov, fill, settings: s }), "Paint Bucket");
        return true;
      } catch (e) {
        d.notify("error", e instanceof Error ? e.message : "The Paint Bucket failed.");
        return false;
      } finally {
        setBusy(null);
      }
    },
    [renderLabel, resolveTile]
  );

  /* ---------- patterns from the picture ---------- */

  const storePatterns = useCallback((next: CustomPattern[]) => {
    if (!saveCustomPatterns(next)) {
      latest.current.notify("error", "Browser storage is full — delete some patterns first.");
      return false;
    }
    setPatterns(next);
    return true;
  }, []);

  /**
   * Edit ▸ Define Pattern…: what is visible inside the selection (or the
   * whole label) becomes a tile, its shape kept as transparency.
   */
  const definePattern = useCallback(
    async (name: string): Promise<CustomPattern | null> => {
      const d = latest.current;
      const sel = d.sel.hasSelection ? d.sel.selection : null;
      const b = sel ? selectionBounds(sel, 4) : null;
      const rect = sel && b ? boundsToMm(sel, b) : { x: 0, y: 0, width: d.design.width, height: d.design.height };
      if (rect.width <= 0 || rect.height <= 0) return null;
      const perMm = Math.min(300 / 25.4, CUSTOM_TILE_MAX_PX / Math.max(rect.width, rect.height));
      const rgba = await renderLabel(rect, perMm);
      if (!rgba) {
        d.notify("error", "This browser can't read the label's pixels (a remote image may block it).");
        return null;
      }
      if (sel) {
        // Keep the selection's shape: outside it the tile is transparent.
        for (let y = 0; y < rgba.height; y += 1) {
          for (let x = 0; x < rgba.width; x += 1) {
            const mx = rect.x + ((x + 0.5) / rgba.width) * rect.width;
            const my = rect.y + ((y + 0.5) / rgba.height) * rect.height;
            const sx = Math.min(sel.width - 1, Math.max(0, Math.floor(mx * sel.pxPerMm)));
            const sy = Math.min(sel.height - 1, Math.max(0, Math.floor(my * sel.pxPerMm)));
            const i = (y * rgba.width + x) * 4 + 3;
            rgba.data[i] = Math.round((rgba.data[i] * sel.data[sy * sel.width + sx]) / 255);
          }
        }
      }
      const pattern: CustomPattern = {
        id: `pattern-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: name.trim() || `Pattern ${patternsRef.current.length + 1}`,
        src: encodeRgbaPng(rgba),
        widthMm: rect.width,
        heightMm: rect.height,
      };
      const next = [pattern, ...patternsRef.current].slice(0, MAX_CUSTOM_PATTERNS);
      if (!storePatterns(next)) return null;
      // The new pattern is ready to use.
      d.setSettings({ pattern: { ...d.settings.pattern, pattern: { type: "custom", id: pattern.id } } });
      d.notify("info", `Pattern "${pattern.name}" defined — pick Pattern in Edit ▸ Fill or the Paint Bucket.`);
      return pattern;
    },
    [renderLabel, storePatterns]
  );

  const deletePattern = useCallback(
    (id: string) => {
      const d = latest.current;
      storePatterns(patternsRef.current.filter((p) => p.id !== id));
      const ref = d.settings.pattern.pattern;
      if (ref.type === "custom" && ref.id === id) {
        d.setSettings({ pattern: { ...d.settings.pattern, pattern: { type: "preset", spec: { ...DEFAULT_PATTERN } } } });
      }
    },
    [storePatterns]
  );

  const renamePattern = useCallback(
    (id: string, name: string) => storePatterns(patternsRef.current.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p))),
    [storePatterns]
  );

  return { busy, patterns, run, fill, quickFill, bucket, definePattern, deletePattern, renamePattern };
};

export type FillApi = ReturnType<typeof useFill>;
