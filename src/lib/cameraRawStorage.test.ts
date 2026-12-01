import { describe, expect, it } from "vitest";
import type { CameraRawSettings } from "../types";
import { normalizeCameraRaw } from "./cameraRawStorage";
import { CAMERA_RAW_LIMITS, defaultCameraRaw, encodeRaster, newMask, newMaskComponent, rasterFromMask } from "./filters/cameraRaw";

const roundTrip = (s: unknown) => normalizeCameraRaw(JSON.parse(JSON.stringify(s)) as Record<string, unknown>);

describe("Loading Camera Raw settings", () => {
  it("keeps the defaults exactly", () => {
    const d = defaultCameraRaw(77);
    expect(roundTrip(d)).toEqual(d);
  });

  it("keeps a full set of edits through save and load", () => {
    const d = defaultCameraRaw(5);
    const radial = newMaskComponent("radial");
    const ai = { id: "ai", kind: "subject" as const, mode: "add" as const, invert: false, raster: rasterFromMask(new Uint8Array(40 * 20).fill(200), 40, 20) };
    const s: CameraRawSettings = {
      ...d,
      profile: { id: "vintage01", amount: 140 },
      treatment: "bw",
      basic: { ...d.basic, whiteBalance: "custom", temperature: 12, exposure: 1.35, clarity: -20, vibrance: 30 },
      curve: { ...d.curve, rgb: [{ x: 0, y: 20 }, { x: 128, y: 140 }, { x: 255, y: 250 }], parametric: { ...d.curve.parametric, darks: -15, splits: [20, 45, 80] } },
      mixer: { ...d.mixer, mode: "color", hue: { ...d.mixer.hue, aqua: 40 }, bw: { ...d.mixer.bw, blue: -60 } },
      grading: { ...d.grading, highlights: { hue: 40, saturation: 30, luminance: 10 }, balance: -20 },
      geometry: { ...d.geometry, upright: "level", uprightMatrix: [1, 0, 0.01, 0, 1, 0, 0, 0, 1], rotate: 2.5, constrainCrop: true },
      masks: [{ ...newMask(radial, 0), components: [radial, ai], amount: 150, adjust: { ...newMask(radial, 0).adjust, exposure: -0.75, color: { hue: 200, saturation: 40 } } }],
      healing: [{ id: "h", mode: "clone", points: [{ x: 0.2, y: 0.3 }], size: 0.05, feather: 10, opacity: 80, dx: 0.1, dy: -0.05 }],
      redEye: [{ id: "e", type: "pet", x: 0.4, y: 0.4, rx: 0.02, ry: 0.03, pupilSize: 60, darken: 70, catchlight: true }],
      lensBlur: { ...d.lensBlur, enabled: true, bokeh: "catEye", focalRange: [10, 30], focus: { x: 0.5, y: 0.6 } },
    };
    expect(roundTrip(s)).toEqual(s);
  });

  it("clamps, caps and repairs junk", () => {
    const g = roundTrip({
      kind: "cameraRaw",
      seed: 9,
      profile: { id: "no-such-profile", amount: 900 },
      treatment: "sepia",
      basic: { exposure: 12.3456, contrast: -400, whiteBalance: "tungsten" },
      curve: { rgb: [{ x: 300, y: 10 }, { x: 300, y: 50 }], parametric: { splits: [90, 10, 50] } },
      mixer: { hue: { red: 999 } },
      optics: { defringe: { purpleAmount: 99, purpleHue: [80, 20] } },
      geometry: { upright: "off", uprightMatrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], scale: 10, rotate: 45 },
      masks: [
        { components: [{ kind: "radial", feather: 300 }, { kind: "subject", raster: { width: 2, height: 2, data: "!!" } }, { kind: "nonsense" }] },
        { components: [] },
      ],
      healing: [{ points: [] }, { points: [{ x: 9, y: 9 }], mode: "smudge" }],
      redEye: Array.from({ length: 50 }, () => ({ x: 0.5, y: 0.5 })),
      pointColor: Array.from({ length: 50 }, () => ({ r: 999 })),
      lensBlur: { focalRange: [70, 30], depth: { width: 9999, height: 1, data: "" } },
    });
    expect(g.profile).toEqual({ id: "color", amount: 200 });
    expect(g.treatment).toBe("color");
    expect(g.basic).toMatchObject({ exposure: 5, contrast: -100, whiteBalance: "asShot" });
    // Two points at the same input collapse into one, which is too few: back to linear.
    expect(g.curve.rgb).toEqual([{ x: 0, y: 0 }, { x: 255, y: 255 }]);
    expect(g.curve.parametric.splits[0]).toBeLessThan(g.curve.parametric.splits[1]);
    expect(g.curve.parametric.splits[1]).toBeLessThan(g.curve.parametric.splits[2]);
    expect(g.mixer.hue.red).toBe(100);
    expect(g.optics.defringe).toMatchObject({ purpleAmount: 20, purpleHue: [20, 80] });
    // A matrix is only kept while Upright is on.
    expect(g.geometry).toMatchObject({ uprightMatrix: null, scale: 50, rotate: 10 });
    // The broken raster and the unknown kind are dropped; an empty mask goes altogether.
    expect(g.masks).toHaveLength(1);
    expect(g.masks[0].components.map((c) => c.kind)).toEqual(["radial"]);
    expect(g.masks[0].components[0]).toMatchObject({ feather: 100 });
    expect(g.healing).toHaveLength(1);
    expect(g.healing[0]).toMatchObject({ mode: "heal", points: [{ x: 2, y: 2 }] });
    expect(g.redEye).toHaveLength(CAMERA_RAW_LIMITS.eyes);
    expect(g.pointColor).toHaveLength(CAMERA_RAW_LIMITS.pointColors);
    expect(g.pointColor[0].r).toBe(255);
    expect(g.lensBlur.focalRange).toEqual([30, 70]);
    expect(g.lensBlur.depth).toBeNull();
    expect(g.seed).toBe(9);
    // Once loaded, it saves and loads the same.
    expect(roundTrip(g)).toEqual(g);
  });

  it("keeps a raster only when its data fits its size", () => {
    const ok = { width: 3, height: 2, data: encodeRaster(new Uint8Array([0, 50, 100, 150, 200, 250])) };
    const load = (raster: unknown) =>
      roundTrip({ kind: "cameraRaw", masks: [{ components: [{ kind: "sky", raster }] }] }).masks.length;
    expect(load(ok)).toBe(1);
    expect(load({ ...ok, width: 4 })).toBe(0);
    expect(load({ ...ok, width: CAMERA_RAW_LIMITS.raster + 1 })).toBe(0);
  });
});
