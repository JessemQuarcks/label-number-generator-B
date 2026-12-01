import { describe, expect, it } from "vitest";
import type { LabelDesign, SmartObjectElement } from "../types";
import { colorModeTag, convertColorMode, enabledGalleryFilters, filterGalleryAvailability, grayHex } from "./colorMode";
import { defaultFilterGallery } from "./filters/filterGallery";
import { normalizeDesign } from "./storage";
import { newSmartFilter } from "./filterOps";
import { defaultSettings } from "./filters";

const smart = (id: string, kinds: ("filterGallery" | "gaussianBlur")[]): SmartObjectElement => ({
  id,
  type: "smart",
  name: id,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  rotation: 0,
  visible: true,
  sourceId: "src",
  filters: kinds.map((k) => newSmartFilter(k === "filterGallery" ? defaultFilterGallery(3) : defaultSettings(k))),
} as SmartObjectElement);

const design = (): LabelDesign => ({
  id: "d",
  name: "D",
  width: 50,
  height: 30,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  elements: [smart("a", ["filterGallery", "gaussianBlur"])],
  smartObjects: [{ id: "src", name: "S", width: 10, height: 10, elements: [smart("inner", ["filterGallery"])] }],
} as LabelDesign);

describe("Image ▸ Mode", () => {
  it("runs the Filter Gallery in 8-bit RGB and Grayscale only, as Photoshop does", () => {
    expect(filterGalleryAvailability({ model: "rgb", depth: 8 }).ok).toBe(true);
    expect(filterGalleryAvailability({ model: "grayscale", depth: 8 }).ok).toBe(true);
    for (const mode of [
      { model: "cmyk", depth: 8 },
      { model: "lab", depth: 8 },
      { model: "rgb", depth: 16 },
    ] as const) {
      const a = filterGalleryAvailability(mode);
      expect(a.ok).toBe(false);
      expect(!a.ok && a.reason).toMatch(/Image ▸ Mode/);
    }
    expect(colorModeTag({ model: "cmyk", depth: 16 })).toBe("CMYK/16");
  });

  it("switches Filter Gallery smart filters off in a mode that can't run them — in smart object contents too", () => {
    const d = design();
    expect(enabledGalleryFilters(d)).toBe(2);
    const patch = convertColorMode(d, { model: "cmyk", depth: 8 });
    expect(patch.colorMode).toEqual({ model: "cmyk", depth: 8 });
    const next = { ...d, ...patch };
    expect(enabledGalleryFilters(next)).toBe(0);
    // Other filters stay on.
    const a = next.elements[0] as SmartObjectElement;
    expect(a.filters!.map((f) => [f.settings.kind, f.enabled])).toEqual([
      ["filterGallery", false],
      ["gaussianBlur", true],
    ]);
    // Grayscale keeps them, and RGB/8 is stored as no mode at all.
    expect(convertColorMode(d, { model: "grayscale", depth: 8 })).toEqual({ colorMode: { model: "grayscale", depth: 8 } });
    expect(convertColorMode(next, { model: "rgb", depth: 8 })).toEqual({ colorMode: undefined });
  });

  it("shows a colour as its grey", () => {
    expect(grayHex("#ff0000")).toBe("#4c4c4c");
    expect(grayHex("#ffffff")).toBe("#ffffff");
    expect(grayHex("nope")).toBe("nope");
  });

  it("saves and loads the mode and Filter Gallery settings, repairing bad values", () => {
    const d = design();
    const fx = (d.elements[0] as SmartObjectElement).filters![0];
    const raw = JSON.parse(JSON.stringify({ ...d, colorMode: { model: "lab", depth: 16 } }));
    raw.elements[0].filters[0].settings = {
      ...fx.settings,
      foreground: "red",
      effects: [
        { id: "x", filter: "watercolor", params: { brushDetail: 99 }, visible: true, opacity: 150, blendMode: "nope" },
        { id: "x", filter: "lava", params: {} },
        { filter: "glass", params: { texture: "tinyLens" }, visible: false, opacity: 40, blendMode: "screen" },
      ],
    };
    const out = normalizeDesign(raw)!;
    expect(out.colorMode).toEqual({ model: "lab", depth: 16 });
    const s = (out.elements[0] as SmartObjectElement).filters![0].settings;
    expect(s.kind).toBe("filterGallery");
    if (s.kind !== "filterGallery") return;
    expect(s.foreground).toBe("#000000");
    expect(s.effects).toHaveLength(2);
    expect(s.effects[0]).toMatchObject({ id: "x", filter: "watercolor", params: { brushDetail: 14, shadowIntensity: 1, texture: 1 }, opacity: 100, blendMode: "normal" });
    expect(s.effects[1]).toMatchObject({ filter: "glass", visible: false, opacity: 40, blendMode: "screen", params: { texture: "tinyLens", distortion: 5 } });
    expect(s.effects[1].id).toBeTruthy();
    // RGB/8 isn't written at all, so older saves round-trip unchanged.
    expect(normalizeDesign({ ...d, colorMode: { model: "rgb", depth: 8 } })!.colorMode).toBeUndefined();
    expect("colorMode" in normalizeDesign(d)!).toBe(false);
  });
});
