/**
 * Drawing smart objects that have smart filters.
 *
 * Without filters, a smart object's contents are drawn live, as HTML, at
 * any size. Filters such as Median or Reduce Noise need real pixels, so a
 * filtered smart object is rendered here instead: its contents are
 * rasterised at print resolution for the layer's current size, the filter
 * stack runs (in a Web Worker), and the result is cached as a PNG keyed on
 * everything that affects it. The contents themselves are never changed.
 *
 * Keys are built from object identity (designs are immutable), so working
 * out whether a cached picture is still right costs almost nothing per
 * render.
 */
import { useEffect, useReducer } from "react";
import type { LabelDesign, SmartObjectElement, SmartObjectSource } from "../types";
import type { Pixels } from "./filters";
import { activeFilters, stackBleed } from "./filters";
import { withActivity } from "./jobs/activity";
import { isCancelled } from "./jobs";
import { renderPixels } from "./jobs/render";
import { RASTER_DPI, RASTER_MAX_PX } from "./raster";
import { composeCanvas } from "./selection/compose";
import { context2d, makeCanvas } from "./selection/pixels";
import { contentDesign, findSource, hasActiveFilters, isSmartObject, usesNumber } from "./smartObjects";
import { isEffectivelyVisible } from "./layers";

/** Document pixels per mm: smart filter radii are measured in these. */
export const DOC_PX_PER_MM = RASTER_DPI / 25.4;

/* -------------------------------------------------------------------------
 * Rasterising a design
 * ---------------------------------------------------------------------- */

/** Draws a design to exactly `width` × `height` pixels (stretched), transparent where empty. */
export type DesignRasterizer = (design: LabelDesign, opts: { width: number; height: number; number: number }) => Promise<Pixels | null>;

let domRasterizer: DesignRasterizer | null = null;

/**
 * The faithful rasteriser — the label's own HTML drawn through an SVG
 * <foreignObject> — is registered by the Label component, which owns that
 * markup. Without it (or where the browser refuses it) the canvas
 * compositor the selection tools use stands in.
 */
export const registerDomRasterizer = (fn: DesignRasterizer | null) => {
  domRasterizer = fn;
};

const composeFallback: DesignRasterizer = async (design, { width, height, number }) => {
  const canvas = await composeCanvas(design, { pxPerMm: width / design.width, background: false, number });
  if (!canvas) return null;
  const out = makeCanvas(width, height);
  const ctx = context2d(out);
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, width, height);
  try {
    const data = ctx.getImageData(0, 0, width, height);
    return { width, height, data: data.data };
  } catch {
    return null;
  }
};

export const rasterizeDesign: DesignRasterizer = async (design, opts) => {
  if (domRasterizer) {
    try {
      const px = await domRasterizer(design, opts);
      if (px) return px;
    } catch {
      // Fall through to the compositor.
    }
  }
  return composeFallback(design, opts);
};

/* -------------------------------------------------------------------------
 * Keys
 * ---------------------------------------------------------------------- */

const ids = new WeakMap<object, number>();
let counter = 0;
const idOf = (o: object | undefined | null) => {
  if (!o) return 0;
  let v = ids.get(o);
  if (!v) {
    counter += 1;
    v = counter;
    ids.set(o, v);
  }
  return v;
};

/**
 * A filter's settings as a cache key. Most are a line of JSON; a Liquify
 * mesh or a picture pasted into Vanishing Point can be megabytes, so those
 * are keyed by a fingerprint — worked out once per settings object, which
 * never changes after it is made.
 */
const settingsKeys = new WeakMap<object, string>();
const settingsKey = (settings: object): string => {
  let key = settingsKeys.get(settings);
  if (key === undefined) {
    const json = JSON.stringify(settings);
    if (json.length <= 2048) key = json;
    else {
      // Two independent 32-bit hashes and the length: as good as the text itself.
      let a = 0x811c9dc5;
      let b = 0x9747b28c;
      for (let i = 0; i < json.length; i += 1) {
        const c = json.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193);
        b = Math.imul(b + c, 0x5bd1e995) ^ (b >>> 13);
      }
      key = `#${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}.${json.length}`;
    }
    settingsKeys.set(settings, key);
  }
  return key;
};

const filtersKey = (filters: { settings: object; enabled?: boolean; blendMode: string; opacity: number }[]): string =>
  filters.map((f) => `${f.enabled === false ? "-" : "+"}${f.blendMode}:${f.opacity}:${settingsKey(f.settings)}`).join("\u0001");

/** Identity of a source and of every source nested in it. */
const contentKey = (source: SmartObjectSource, sources: SmartObjectSource[] | undefined, seen = new Set<string>()): string => {
  if (seen.has(source.id)) return "∞";
  seen.add(source.id);
  let key = String(idOf(source));
  for (const e of source.elements) {
    if (!isSmartObject(e)) continue;
    const inner = findSource(sources, e.sourceId);
    key += `(${inner ? contentKey(inner, sources, seen) : "-"}:${e.filters ? `${e.filtersEnabled === false ? "off" : ""}${filtersKey(e.filters)}` : ""}:${idOf(e.filterMask)})`;
  }
  return key;
};

/** The pixel size a smart object's filters run at: print resolution for its box, capped. */
export const renderSize = (el: Pick<SmartObjectElement, "width" | "height">) => {
  const s = Math.min(DOC_PX_PER_MM, RASTER_MAX_PX / Math.max(el.width, el.height, 1e-6));
  return {
    width: Math.max(1, Math.round(el.width * s)),
    height: Math.max(1, Math.round(el.height * s)),
    /** Buffer pixels per document pixel (below 1 only when capped). */
    pxScale: s / DOC_PX_PER_MM,
  };
};

/**
 * Blurs spread what is drawn past the layer's box, as they do in Photoshop.
 * The filtered picture is therefore rendered with a transparent margin
 * around the box: `px` buffer pixels per side, which is `x` and `y` as
 * fractions of the box's width and height. Zero when no filter spreads.
 */
export const smartBleed = (el: SmartObjectElement) => {
  const { width, height, pxScale } = renderSize(el);
  const px = hasActiveFilters(el) ? stackBleed(activeFilters(el.filters, el.filtersEnabled !== false), pxScale, width, height) : 0;
  return { px, x: px / width, y: px / height };
};

export type Bleed = Pick<ReturnType<typeof smartBleed>, "x" | "y">;
const NO_BLEED: Bleed = { x: 0, y: 0 };

export const smartRenderKey = (el: SmartObjectElement, design: Pick<LabelDesign, "smartObjects">, number: number): string | null => {
  const source = findSource(design.smartObjects, el.sourceId);
  if (!source || !hasActiveFilters(el)) return null;
  const { width, height } = renderSize(el);
  const stack = activeFilters(el.filters, el.filtersEnabled !== false);
  const mask = el.filterMask?.enabled ? idOf(el.filterMask) : 0;
  const n = usesNumber(source, design.smartObjects) ? number : "";
  return `${contentKey(source, design.smartObjects)}|${width}x${height}|${n}|${mask}|${filtersKey(stack)}`;
};

/* -------------------------------------------------------------------------
 * Cache
 * ---------------------------------------------------------------------- */

const RESULT_LIMIT = 24;
const PIXEL_LIMIT = 6;
const results = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();
const contentPixels = new Map<string, Pixels>();
/** The last finished picture per layer (and serial number, if it shows one), shown while a newer one renders. */
const lastGood = new Map<string, { url: string; bleed: Bleed }>();
const goodKey = (el: SmartObjectElement, design: Pick<LabelDesign, "smartObjects">, number: number) => {
  const source = findSource(design.smartObjects, el.sourceId);
  // Never show one label's number on another while it renders.
  return source && usesNumber(source, design.smartObjects) ? `${el.id}|${number}` : el.id;
};

const remember = <V>(map: Map<string, V>, key: string, value: V, limit: number) => {
  map.delete(key);
  map.set(key, value);
  while (map.size > limit) map.delete(map.keys().next().value as string);
};

/** The render each layer's on-screen picture is waiting for, by layer id. */
const rendering = new Map<string, Promise<unknown>>();

/** The cached picture for this smart object as it is now, or undefined if it has not been rendered. */
export const peekSmartRender = (el: SmartObjectElement, design: Pick<LabelDesign, "smartObjects">, number: number): string | null | undefined => {
  const key = smartRenderKey(el, design, number);
  return key ? results.get(key) : undefined;
};

/** Forget everything (tests). */
export const clearSmartRenders = () => {
  results.clear();
  inflight.clear();
  contentPixels.clear();
  lastGood.clear();
  rendering.clear();
};

/** Render every filtered smart object in a design first — needed before the design itself is rasterised. */
export const ensureSmartRenders = async (design: LabelDesign, number: number, depth = 0): Promise<void> => {
  if (depth > 8) return;
  const jobs = design.elements
    .filter((e): e is SmartObjectElement => isSmartObject(e) && isEffectivelyVisible(e, design.groups) && hasActiveFilters(e))
    .map((e) => renderSmartObject(e, design, number, depth));
  await Promise.all(jobs);
};

/**
 * The smart object's contents, unfiltered, as pixels the size of
 * `renderSize(el)` — what its first smart filter works on.
 */
export const smartContentPixels = async (
  el: SmartObjectElement,
  design: LabelDesign,
  number: number,
  depth = 0
): Promise<Pixels | null> => {
  const source = findSource(design.smartObjects, el.sourceId);
  if (!source) return null;
  const { width, height } = renderSize(el);
  const numbered = usesNumber(source, design.smartObjects);
  const pxKey = `${contentKey(source, design.smartObjects)}|${width}x${height}|${numbered ? number : ""}`;
  const hit = contentPixels.get(pxKey);
  if (hit) return hit;
  const content = contentDesign(source, design);
  const n = numbered ? number : 1;
  await ensureSmartRenders(content, n, depth + 1);
  const px = await rasterizeDesign(content, { width, height, number: n });
  if (px) remember(contentPixels, pxKey, px, PIXEL_LIMIT);
  return px;
};

/**
 * The smart object with its smart filters applied, as a PNG data URL the
 * size of `renderSize(el)` plus `smartBleed(el).px` on every side. Null when it can't be drawn here (no canvas).
 */
export const renderSmartObject = (el: SmartObjectElement, design: LabelDesign, number: number, depth = 0): Promise<string | null> => {
  const key = smartRenderKey(el, design, number);
  const source = findSource(design.smartObjects, el.sourceId);
  if (!key || !source) return Promise.resolve(null);
  if (results.has(key)) return Promise.resolve(results.get(key) ?? null);
  const running = inflight.get(key);
  if (running) return running;
  const job = (async (): Promise<string | null> => {
    const { pxScale } = renderSize(el);
    const px = await smartContentPixels(el, design, number, depth);
    if (!px) return null;
    // Room around the box for blurs to spread into; the mask's edge carries on outwards.
    const pad = smartBleed(el).px;
    const stack = activeFilters(el.filters, el.filtersEnabled !== false);
    // Everything from here happens in a worker: the room, the mask, the filters and the PNG. It waits its
    // turn behind whatever the user is doing right now, and shows in the progress indicator while it runs.
    const out = await withActivity("Smart filters", el.name, ({ signal, onProgress }) =>
      renderPixels(
        {
          // The contents stay in the cache: the worker gets a copy.
          img: px,
          grow: pad,
          stack,
          maskSrc: el.filterMask?.enabled ? el.filterMask.src : undefined,
          pxScale,
          encode: true,
        },
        { priority: "background", signal, onProgress }
      )
    );
    return out.url ?? null;
  })().then(
    (url) => {
      inflight.delete(key);
      remember(results, key, url, RESULT_LIMIT);
      if (url) {
        const { x, y } = smartBleed(el);
        lastGood.set(goodKey(el, design, number), { url, bleed: { x, y } });
      }
      return url;
    },
    (error: unknown) => {
      inflight.delete(key);
      // Cancelled from the progress indicator: not a failure to remember — it renders again when next asked for.
      if (!isCancelled(error)) remember(results, key, null, RESULT_LIMIT);
      return null;
    }
  );
  inflight.set(key, job);
  return job;
};

/**
 * For the Label component: the filtered picture to show, re-rendering once
 * it is ready. While a new one renders the previous picture stays up, so
 * dragging a slider doesn't flash the unfiltered contents.
 */
export const useSmartRender = (el: SmartObjectElement, design: LabelDesign, number: number) => {
  const key = smartRenderKey(el, design, number);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!key || results.has(key)) return;
    let live = true;
    // A short pause lets a burst of changes (a slider drag) settle first. And
    // one render per layer at a time: while one runs, only the newest request
    // waits for it — the ones in between are never started, so a slow filter
    // can't fall further and further behind the slider.
    const start = () => {
      if (!live) return;
      const job = renderSmartObject(el, design, number);
      rendering.set(el.id, job);
      void job.then(() => {
        if (rendering.get(el.id) === job) rendering.delete(el.id);
        if (live) bump();
      });
    };
    const timer = window.setTimeout(() => {
      const running = rendering.get(el.id);
      if (running) void running.then(start, start);
      else start();
    }, 40);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
    // The key captures everything about el and design that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!key) return { url: null, pending: false, bleed: NO_BLEED };
  const done = results.get(key);
  if (done) return { url: done, pending: false, bleed: smartBleed(el) as Bleed };
  // The previous picture, laid out with the margin it was rendered with.
  const prev = lastGood.get(goodKey(el, design, number));
  return { url: prev?.url ?? null, pending: done === undefined, bleed: prev?.bleed ?? NO_BLEED };
};
