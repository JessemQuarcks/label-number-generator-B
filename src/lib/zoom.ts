/**
 * Canvas zoom: the limits, the steps + / − walk through, what a typed
 * percentage means, and the geometry the Navigator panel draws.
 */

export const ZOOM_STEPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8];
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

/** The round percentages offered as one-click presets. */
export const ZOOM_PRESETS = [25, 50, 100, 200, 400];

export const clampZoom = (z: number) => Math.min(Math.max(z, MIN_ZOOM), MAX_ZOOM);

/** The next step up or down from `current`, or null at the end of the range. */
export const nextZoomStep = (current: number, direction: 1 | -1): number | null =>
  (direction === 1
    ? ZOOM_STEPS.find((z) => z > current + 0.001)
    : [...ZOOM_STEPS].reverse().find((z) => z < current - 0.001)) ?? null;

/**
 * What someone typed into a zoom field ("150", "150%", " 62.5 % ", "12,5")
 * as a scale, clamped to the zoom range. Null when it isn't a percentage.
 */
export const parseZoomPercent = (raw: string): number | null => {
  const text = raw.trim().replace(/\s*%$/, "").replace(",", ".");
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(text)) return null;
  const pct = Number(text);
  if (!Number.isFinite(pct) || pct <= 0) return null;
  return clampZoom(pct / 100);
};

export const formatZoomPercent = (scale: number) => `${Math.round(scale * 100)}%`;

/*
 * The zoom slider is logarithmic, so each bit of travel multiplies the zoom
 * by the same amount: 10 → 100 % takes as much of the track as 100 → 800 %
 * would on a linear one takes a sliver.
 */
export const ZOOM_SLIDER_MAX = 1000;
const LOG_MIN = Math.log(MIN_ZOOM);
const LOG_RANGE = Math.log(MAX_ZOOM) - LOG_MIN;

export const zoomToSlider = (scale: number) =>
  Math.round(((Math.log(clampZoom(scale)) - LOG_MIN) / LOG_RANGE) * ZOOM_SLIDER_MAX);

export const sliderToZoom = (position: number) => {
  const t = Math.min(Math.max(position / ZOOM_SLIDER_MAX, 0), 1);
  const scale = Math.exp(LOG_MIN + t * LOG_RANGE);
  // Whole percentages, so the read-out and the zoom agree.
  return clampZoom(Math.round(scale * 100) / 100);
};

export interface MmRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The part of the label the work area shows, in mm from the label's corner.
 * `surface` is the label's corner on screen and `view` the work area's box,
 * both in client px. The result may run past the label when its margins are
 * in view.
 */
export const visibleRect = (
  surface: { left: number; top: number },
  view: { left: number; top: number; width: number; height: number },
  pxPerMm: number
): MmRect => ({
  x: (view.left - surface.left) / pxPerMm,
  y: (view.top - surface.top) / pxPerMm,
  width: view.width / pxPerMm,
  height: view.height / pxPerMm,
});

/** `rect` cut down to the label, or null when none of the label is in view. */
export const clipToLabel = (rect: MmRect, width: number, height: number): MmRect | null => {
  const x0 = Math.max(rect.x, 0);
  const y0 = Math.max(rect.y, 0);
  const x1 = Math.min(rect.x + rect.width, width);
  const y1 = Math.min(rect.y + rect.height, height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
};
