import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_SLIDER_MAX,
  clipToLabel,
  nextZoomStep,
  parseZoomPercent,
  sliderToZoom,
  visibleRect,
  zoomToSlider,
} from "./zoom";

describe("parseZoomPercent", () => {
  it("reads a percentage with or without the sign", () => {
    expect(parseZoomPercent("150")).toBe(1.5);
    expect(parseZoomPercent(" 62.5 % ")).toBe(0.625);
    expect(parseZoomPercent("12,5%")).toBe(0.125);
  });

  it("clamps to the zoom range", () => {
    expect(parseZoomPercent("5000")).toBe(MAX_ZOOM);
    expect(parseZoomPercent("1")).toBe(MIN_ZOOM);
  });

  it("rejects anything that isn't a positive number", () => {
    for (const raw of ["", "abc", "-50", "0", "1e3", "50%%", "fit"]) expect(parseZoomPercent(raw)).toBeNull();
  });
});

describe("nextZoomStep", () => {
  it("walks the steps from wherever the zoom is", () => {
    expect(nextZoomStep(1, 1)).toBe(1.25);
    expect(nextZoomStep(1, -1)).toBe(0.75);
    expect(nextZoomStep(1.1, 1)).toBe(1.25);
    expect(nextZoomStep(1.1, -1)).toBe(1);
  });

  it("stops at the ends", () => {
    expect(nextZoomStep(MAX_ZOOM, 1)).toBeNull();
    expect(nextZoomStep(MIN_ZOOM, -1)).toBeNull();
  });
});

describe("the zoom slider", () => {
  it("spans the whole range", () => {
    expect(zoomToSlider(MIN_ZOOM)).toBe(0);
    expect(zoomToSlider(MAX_ZOOM)).toBe(ZOOM_SLIDER_MAX);
    expect(sliderToZoom(0)).toBe(MIN_ZOOM);
    expect(sliderToZoom(ZOOM_SLIDER_MAX)).toBe(MAX_ZOOM);
  });

  it("is logarithmic: equal travel multiplies the zoom equally", () => {
    const a = zoomToSlider(0.5) - zoomToSlider(0.25);
    const b = zoomToSlider(4) - zoomToSlider(2);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
  });

  it("comes back to where it was set, to the percent", () => {
    for (const z of [0.1, 0.33, 1, 1.25, 2.5, 8]) expect(sliderToZoom(zoomToSlider(z))).toBeCloseTo(z, 1);
    expect(sliderToZoom(zoomToSlider(1))).toBe(1);
  });
});

describe("the Navigator's frame", () => {
  it("is the part of the label the work area shows, in mm", () => {
    // The label's corner is 200 px left of and 100 px above the work area, at 10 px per mm.
    const r = visibleRect({ left: -200, top: -100 }, { left: 0, top: 0, width: 400, height: 300 }, 10);
    expect(r).toEqual({ x: 20, y: 10, width: 40, height: 30 });
  });

  it("is cut down to the label when the margins are in view", () => {
    expect(clipToLabel({ x: -5, y: -5, width: 40, height: 30 }, 100, 50)).toEqual({ x: 0, y: 0, width: 35, height: 25 });
    expect(clipToLabel({ x: 80, y: 40, width: 40, height: 30 }, 100, 50)).toEqual({ x: 80, y: 40, width: 20, height: 10 });
    expect(clipToLabel({ x: -5, y: -5, width: 200, height: 200 }, 100, 50)).toEqual({ x: 0, y: 0, width: 100, height: 50 });
  });

  it("is nothing when the label is out of view", () => {
    expect(clipToLabel({ x: 120, y: 0, width: 40, height: 30 }, 100, 50)).toBeNull();
  });
});
