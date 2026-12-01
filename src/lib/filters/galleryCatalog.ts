/**
 * Filter ▸ Filter Gallery: the catalogue. Photoshop's six folders and their
 * 47 filters, each with its controls — ranges and factory settings as in
 * Photoshop. The controls drive everything else: the settings panel shows
 * them, new effect layers start from their defaults, and saved files are
 * checked against them.
 */
import type { GalleryCategory, GalleryFilterId, GalleryParams } from "../../types";

export type GalleryControl =
  | { key: string; label: string; type: "range"; min: number; max: number; step?: number; default: number; suffix?: string; hint?: string }
  | { key: string; label: string; type: "select"; options: { value: string; label: string }[]; default: string; hint?: string }
  | { key: string; label: string; type: "checkbox"; default: boolean; hint?: string }
  | { key: string; label: string; type: "color"; default: string; hint?: string };

export interface GalleryFilterDef {
  id: GalleryFilterId;
  label: string;
  category: GalleryCategory;
  description: string;
  controls: GalleryControl[];
  /** Draws with the foreground and background colours (the Sketch filters, Neon Glow, …). */
  usesColors?: boolean;
}

export const GALLERY_CATEGORIES: { category: GalleryCategory; label: string }[] = [
  { category: "artistic", label: "Artistic" },
  { category: "brushStrokes", label: "Brush Strokes" },
  { category: "distort", label: "Distort" },
  { category: "sketch", label: "Sketch" },
  { category: "stylize", label: "Stylize" },
  { category: "texture", label: "Texture" },
];

/* -------------------------------------------------------------------------
 * Shared controls
 * ---------------------------------------------------------------------- */

const range = (key: string, label: string, min: number, max: number, def: number, extra: { step?: number; suffix?: string; hint?: string } = {}): GalleryControl => ({
  key,
  label,
  type: "range",
  min,
  max,
  default: def,
  ...extra,
});

export const LIGHT_DIRECTIONS = [
  { value: "bottom", label: "Bottom" },
  { value: "bottomLeft", label: "Bottom Left" },
  { value: "left", label: "Left" },
  { value: "topLeft", label: "Top Left" },
  { value: "top", label: "Top" },
  { value: "topRight", label: "Top Right" },
  { value: "right", label: "Right" },
  { value: "bottomRight", label: "Bottom Right" },
];

export const STROKE_DIRECTIONS = [
  { value: "rightDiagonal", label: "Right Diagonal" },
  { value: "horizontal", label: "Horizontal" },
  { value: "leftDiagonal", label: "Left Diagonal" },
  { value: "vertical", label: "Vertical" },
];

const light = (def: string): GalleryControl => ({ key: "light", label: "Light", type: "select", options: LIGHT_DIRECTIONS, default: def });

/** The Texturizer controls, which Rough Pastels, Underpainting and Conté Crayon share. */
const textureControls = (relief: number, lightDef = "top"): GalleryControl[] => [
  {
    key: "texture",
    label: "Texture",
    type: "select",
    options: [
      { value: "brick", label: "Brick" },
      { value: "burlap", label: "Burlap" },
      { value: "canvas", label: "Canvas" },
      { value: "sandstone", label: "Sandstone" },
    ],
    default: "canvas",
  },
  range("scaling", "Scaling", 50, 200, 100, { suffix: " %" }),
  range("relief", "Relief", 0, 50, relief),
  light(lightDef),
  { key: "invert", label: "Invert", type: "checkbox", default: false },
];

/* -------------------------------------------------------------------------
 * The filters
 * ---------------------------------------------------------------------- */

export const GALLERY_FILTERS: GalleryFilterDef[] = [
  // ---------------- Artistic ----------------
  {
    id: "coloredPencil",
    label: "Colored Pencil",
    category: "artistic",
    description: "Redraws the picture with coloured pencils hatched over paper; strong edges stay, the paper shows through flat areas.",
    controls: [range("pencilWidth", "Pencil Width", 1, 24, 4), range("strokePressure", "Stroke Pressure", 0, 15, 8), range("paperBrightness", "Paper Brightness", 0, 50, 25)],
  },
  {
    id: "cutout",
    label: "Cutout",
    category: "artistic",
    description: "Builds the picture from a few layers of roughly cut, flat-coloured paper.",
    controls: [range("levels", "Number of Levels", 2, 8, 4), range("simplicity", "Edge Simplicity", 0, 10, 4), range("fidelity", "Edge Fidelity", 1, 3, 2)],
  },
  {
    id: "dryBrush",
    label: "Dry Brush",
    category: "artistic",
    description: "Paints with a dry brush: colours simplify into ranges of common colour, between oil and watercolour.",
    controls: [range("brushSize", "Brush Size", 0, 10, 2), range("brushDetail", "Brush Detail", 0, 10, 8), range("texture", "Texture", 1, 3, 1)],
  },
  {
    id: "filmGrain",
    label: "Film Grain",
    category: "artistic",
    description: "Even grain in shadows and midtones, a smoother, brighter grain in the highlights.",
    controls: [range("grain", "Grain", 0, 20, 4), range("highlightArea", "Highlight Area", 0, 20, 0), range("intensity", "Intensity", 0, 10, 10)],
  },
  {
    id: "fresco",
    label: "Fresco",
    category: "artistic",
    description: "Coarse, quick, rounded daubs of paint, with darker edges — like old plaster murals.",
    controls: [range("brushSize", "Brush Size", 0, 10, 2), range("brushDetail", "Brush Detail", 0, 10, 8), range("texture", "Texture", 1, 3, 1)],
  },
  {
    id: "neonGlow",
    label: "Neon Glow",
    category: "artistic",
    description: "Softens the picture into the foreground and background colours and makes its shapes glow. A negative size puts the glow in the shadows.",
    usesColors: true,
    controls: [
      range("glowSize", "Glow Size", -24, 24, 5),
      range("glowBrightness", "Glow Brightness", 0, 50, 15),
      { key: "glowColor", label: "Glow Color", type: "color", default: "#2f6bff" },
    ],
  },
  {
    id: "paintDaubs",
    label: "Paint Daubs",
    category: "artistic",
    description: "Painterly dabs in a choice of brush, from small and simple to wide, rough or sparkling.",
    controls: [
      range("brushSize", "Brush Size", 1, 50, 8),
      range("sharpness", "Sharpness", 0, 40, 7),
      {
        key: "brushType",
        label: "Brush Type",
        type: "select",
        options: [
          { value: "simple", label: "Simple" },
          { value: "lightRough", label: "Light Rough" },
          { value: "darkRough", label: "Dark Rough" },
          { value: "wideSharp", label: "Wide Sharp" },
          { value: "wideBlurry", label: "Wide Blurry" },
          { value: "sparkle", label: "Sparkle" },
        ],
        default: "simple",
      },
    ],
  },
  {
    id: "paletteKnife",
    label: "Palette Knife",
    category: "artistic",
    description: "Lays paint on thinly with a knife: detail drops away and the canvas texture shows through.",
    controls: [range("strokeSize", "Stroke Size", 1, 50, 25), range("strokeDetail", "Stroke Detail", 1, 3, 3), range("softness", "Softness", 0, 10, 0)],
  },
  {
    id: "plasticWrap",
    label: "Plastic Wrap",
    category: "artistic",
    description: "Wraps the picture in shiny plastic, with highlights that follow its surface.",
    controls: [range("highlightStrength", "Highlight Strength", 0, 20, 15), range("detail", "Detail", 1, 15, 9), range("smoothness", "Smoothness", 1, 15, 7)],
  },
  {
    id: "posterEdges",
    label: "Poster Edges",
    category: "artistic",
    description: "Posterises the colours and draws black lines along the edges.",
    controls: [range("edgeThickness", "Edge Thickness", 0, 10, 2), range("edgeIntensity", "Edge Intensity", 0, 10, 1), range("posterization", "Posterization", 0, 6, 2)],
  },
  {
    id: "roughPastels",
    label: "Rough Pastels",
    category: "artistic",
    description: "Chalky pastel strokes on a textured ground: heavy where it is bright, thinner in the dark so the texture shows.",
    controls: [range("strokeLength", "Stroke Length", 0, 40, 6), range("strokeDetail", "Stroke Detail", 1, 20, 4), ...textureControls(20, "bottom")],
  },
  {
    id: "smudgeStick",
    label: "Smudge Stick",
    category: "artistic",
    description: "Short diagonal strokes smudge the darker areas; light areas brighten and lose detail.",
    controls: [range("strokeLength", "Stroke Length", 0, 10, 2), range("highlightArea", "Highlight Area", 0, 20, 0), range("intensity", "Intensity", 0, 10, 0)],
  },
  {
    id: "sponge",
    label: "Sponge",
    category: "artistic",
    description: "Dabbed on with a sponge: highly textured areas of contrasting colour.",
    controls: [range("brushSize", "Brush Size", 0, 10, 2), range("definition", "Definition", 0, 25, 12), range("smoothness", "Smoothness", 1, 15, 5)],
  },
  {
    id: "underpainting",
    label: "Underpainting",
    category: "artistic",
    description: "Paints the picture onto a textured ground first, then the final picture over it.",
    controls: [range("brushSize", "Brush Size", 0, 40, 6), range("textureCoverage", "Texture Coverage", 0, 40, 16), ...textureControls(4)],
  },
  {
    id: "watercolor",
    label: "Watercolor",
    category: "artistic",
    description: "Watercolour: simplified detail, saturated washes, and pigment pooling darker where tones change.",
    controls: [range("brushDetail", "Brush Detail", 1, 14, 9), range("shadowIntensity", "Shadow Intensity", 0, 10, 1), range("texture", "Texture", 1, 3, 1)],
  },

  // ---------------- Brush Strokes ----------------
  {
    id: "accentedEdges",
    label: "Accented Edges",
    category: "brushStrokes",
    description: "Accents the edges: with high brightness they look like white chalk, with low like black ink.",
    controls: [range("edgeWidth", "Edge Width", 1, 14, 2), range("edgeBrightness", "Edge Brightness", 0, 50, 38), range("smoothness", "Smoothness", 1, 15, 5)],
  },
  {
    id: "angledStrokes",
    label: "Angled Strokes",
    category: "brushStrokes",
    description: "Repaints with diagonal strokes: light areas one way, dark areas the other.",
    controls: [range("directionBalance", "Direction Balance", 0, 100, 50), range("strokeLength", "Stroke Length", 3, 50, 15), range("sharpness", "Sharpness", 0, 10, 3)],
  },
  {
    id: "crosshatch",
    label: "Crosshatch",
    category: "brushStrokes",
    description: "Keeps the detail and colours but adds pencil-like crosshatching that roughens the edges.",
    controls: [range("strokeLength", "Stroke Length", 3, 50, 9), range("sharpness", "Sharpness", 0, 20, 6), range("strength", "Strength", 1, 3, 1)],
  },
  {
    id: "darkStrokes",
    label: "Dark Strokes",
    category: "brushStrokes",
    description: "Dark areas get short, tight dark strokes; light areas long white ones.",
    controls: [range("balance", "Balance", 0, 10, 5), range("blackIntensity", "Black Intensity", 0, 10, 6), range("whiteIntensity", "White Intensity", 0, 10, 2)],
  },
  {
    id: "inkOutlines",
    label: "Ink Outlines",
    category: "brushStrokes",
    description: "Redraws with fine, narrow lines over the original detail, in pen-and-ink style.",
    controls: [range("strokeLength", "Stroke Length", 1, 50, 4), range("darkIntensity", "Dark Intensity", 0, 50, 20), range("lightIntensity", "Light Intensity", 0, 50, 10)],
  },
  {
    id: "spatter",
    label: "Spatter",
    category: "brushStrokes",
    description: "The effect of a spatter airbrush: pixels sprayed within a radius.",
    controls: [range("sprayRadius", "Spray Radius", 0, 25, 10), range("smoothness", "Smoothness", 1, 15, 5)],
  },
  {
    id: "sprayedStrokes",
    label: "Sprayed Strokes",
    category: "brushStrokes",
    description: "Repaints with the picture's dominant colours, in angled, sprayed strokes.",
    controls: [
      range("strokeLength", "Stroke Length", 0, 20, 12),
      range("sprayRadius", "Spray Radius", 0, 25, 7),
      { key: "direction", label: "Stroke Direction", type: "select", options: STROKE_DIRECTIONS, default: "rightDiagonal" },
    ],
  },
  {
    id: "sumiE",
    label: "Sumi-e",
    category: "brushStrokes",
    description: "Japanese ink painting: a wet brush full of black ink on rice paper — soft, blurred edges and rich blacks.",
    controls: [range("strokeWidth", "Stroke Width", 3, 15, 10), range("strokePressure", "Stroke Pressure", 0, 15, 2), range("contrast", "Contrast", 0, 40, 16)],
  },

  // ---------------- Distort ----------------
  {
    id: "diffuseGlow",
    label: "Diffuse Glow",
    category: "distort",
    description: "Looks through a soft diffusion filter: grain, and a glow in the background colour fading out from the highlights.",
    usesColors: true,
    controls: [range("graininess", "Graininess", 0, 10, 6), range("glowAmount", "Glow Amount", 0, 20, 10), range("clearAmount", "Clear Amount", 0, 20, 15)],
  },
  {
    id: "glass",
    label: "Glass",
    category: "distort",
    description: "Seen through glass of a chosen texture.",
    controls: [
      range("distortion", "Distortion", 0, 20, 5),
      range("smoothness", "Smoothness", 1, 15, 3),
      {
        key: "texture",
        label: "Texture",
        type: "select",
        options: [
          { value: "blocks", label: "Blocks" },
          { value: "canvas", label: "Canvas" },
          { value: "frosted", label: "Frosted" },
          { value: "tinyLens", label: "Tiny Lens" },
        ],
        default: "frosted",
      },
      range("scaling", "Scaling", 50, 200, 100, { suffix: " %" }),
      { key: "invert", label: "Invert", type: "checkbox", default: false },
    ],
  },
  {
    id: "oceanRipple",
    label: "Ocean Ripple",
    category: "distort",
    description: "Randomly spaced ripples, as if the picture were under water.",
    controls: [range("rippleSize", "Ripple Size", 1, 15, 9), range("rippleMagnitude", "Ripple Magnitude", 0, 20, 9)],
  },

  // ---------------- Sketch ----------------
  {
    id: "basRelief",
    label: "Bas Relief",
    category: "sketch",
    description: "Carves the picture in low relief, lit across its surface: dark areas in the foreground colour, light in the background.",
    usesColors: true,
    controls: [range("detail", "Detail", 1, 15, 13), range("smoothness", "Smoothness", 1, 15, 3), light("bottom")],
  },
  {
    id: "chalkCharcoal",
    label: "Chalk & Charcoal",
    category: "sketch",
    description: "Highlights and midtones in coarse chalk (background colour) on a mid-grey ground; shadows in diagonal charcoal lines (foreground colour).",
    usesColors: true,
    controls: [range("charcoalArea", "Charcoal Area", 0, 20, 6), range("chalkArea", "Chalk Area", 0, 20, 6), range("strokePressure", "Stroke Pressure", 0, 5, 1)],
  },
  {
    id: "charcoal",
    label: "Charcoal",
    category: "sketch",
    description: "A smudged, posterised charcoal drawing: bold edges, midtones in diagonal strokes — charcoal in the foreground colour, paper in the background.",
    usesColors: true,
    controls: [range("thickness", "Charcoal Thickness", 1, 7, 1), range("detail", "Detail", 0, 5, 5), range("balance", "Light/Dark Balance", 0, 100, 50)],
  },
  {
    id: "chrome",
    label: "Chrome",
    category: "sketch",
    description: "As if the surface were polished chrome: highlights stand out, shadows sink.",
    controls: [range("detail", "Detail", 0, 10, 4), range("smoothness", "Smoothness", 0, 10, 7)],
  },
  {
    id: "conteCrayon",
    label: "Conté Crayon",
    category: "sketch",
    description: "Dense dark and pure white conté crayon: dark areas in the foreground colour, light in the background, on a textured paper.",
    usesColors: true,
    controls: [range("foregroundLevel", "Foreground Level", 1, 15, 11), range("backgroundLevel", "Background Level", 1, 15, 7), ...textureControls(4)],
  },
  {
    id: "graphicPen",
    label: "Graphic Pen",
    category: "sketch",
    description: "Fine, straight ink strokes capture the detail: ink in the foreground colour, paper in the background.",
    usesColors: true,
    controls: [
      range("strokeLength", "Stroke Length", 1, 15, 15),
      range("balance", "Light/Dark Balance", 0, 100, 50),
      { key: "direction", label: "Stroke Direction", type: "select", options: STROKE_DIRECTIONS, default: "rightDiagonal" },
    ],
  },
  {
    id: "halftonePattern",
    label: "Halftone Pattern",
    category: "sketch",
    description: "A halftone screen of dots, lines or circles, in the foreground and background colours, keeping the continuous range of tones.",
    usesColors: true,
    controls: [
      range("size", "Size", 1, 12, 1),
      range("contrast", "Contrast", 0, 50, 5),
      {
        key: "pattern",
        label: "Pattern Type",
        type: "select",
        options: [
          { value: "circle", label: "Circle" },
          { value: "dot", label: "Dot" },
          { value: "line", label: "Line" },
        ],
        default: "dot",
      },
    ],
  },
  {
    id: "notePaper",
    label: "Note Paper",
    category: "sketch",
    description: "As if made of handmade paper: dark areas punched through, the rest embossed with the paper's grain.",
    usesColors: true,
    controls: [range("imageBalance", "Image Balance", 0, 50, 25), range("graininess", "Graininess", 0, 20, 10), range("relief", "Relief", 0, 25, 11)],
  },
  {
    id: "photocopy",
    label: "Photocopy",
    category: "sketch",
    description: "A photocopy: large dark areas copy only at their edges, midtones fall away to solid dark or light.",
    usesColors: true,
    controls: [range("detail", "Detail", 1, 24, 7), range("darkness", "Darkness", 1, 50, 8)],
  },
  {
    id: "plaster",
    label: "Plaster",
    category: "sketch",
    description: "Moulded from plaster: dark areas raised, light ones sunk, in the foreground and background colours.",
    usesColors: true,
    controls: [range("imageBalance", "Image Balance", 0, 50, 20), range("smoothness", "Smoothness", 1, 15, 2), light("top")],
  },
  {
    id: "reticulation",
    label: "Reticulation",
    category: "sketch",
    description: "The controlled shrinking and distorting of film emulsion: clumped in the shadows, lightly grained in the highlights.",
    usesColors: true,
    controls: [range("density", "Density", 0, 50, 12), range("foregroundLevel", "Foreground Level", 0, 50, 40), range("backgroundLevel", "Background Level", 0, 50, 5)],
  },
  {
    id: "stamp",
    label: "Stamp",
    category: "sketch",
    description: "As if made with a rubber or wooden stamp: solid shapes in the foreground colour. Best on black and white pictures.",
    usesColors: true,
    controls: [range("balance", "Light/Dark Balance", 0, 50, 25), range("smoothness", "Smoothness", 1, 50, 5)],
  },
  {
    id: "tornEdges",
    label: "Torn Edges",
    category: "sketch",
    description: "Ragged, torn pieces of paper in the foreground and background colours. Good on text or high-contrast pictures.",
    usesColors: true,
    controls: [range("imageBalance", "Image Balance", 0, 50, 25), range("smoothness", "Smoothness", 1, 15, 11), range("contrast", "Contrast", 1, 25, 17)],
  },
  {
    id: "waterPaper",
    label: "Water Paper",
    category: "sketch",
    description: "Blotchy daubs that seem painted onto fibrous, damp paper, the colours flowing and blending.",
    controls: [range("fiberLength", "Fiber Length", 3, 50, 15), range("brightness", "Brightness", 0, 100, 60), range("contrast", "Contrast", 0, 100, 80)],
  },

  // ---------------- Stylize ----------------
  {
    id: "glowingEdges",
    label: "Glowing Edges",
    category: "stylize",
    description: "Finds the edges in their own colours and makes them glow, like neon, on black.",
    controls: [range("edgeWidth", "Edge Width", 1, 14, 2), range("edgeBrightness", "Edge Brightness", 0, 20, 6), range("smoothness", "Smoothness", 1, 15, 5)],
  },

  // ---------------- Texture ----------------
  {
    id: "craquelure",
    label: "Craquelure",
    category: "texture",
    description: "Paints the picture onto a high-relief plaster surface, with a fine network of cracks following its contours.",
    controls: [range("crackSpacing", "Crack Spacing", 2, 100, 15), range("crackDepth", "Crack Depth", 0, 10, 6), range("crackBrightness", "Crack Brightness", 0, 10, 9)],
  },
  {
    id: "grain",
    label: "Grain",
    category: "texture",
    description: "Ten kinds of grain, from regular and soft to clumped, stippled and streaked.",
    usesColors: true,
    controls: [
      range("intensity", "Intensity", 0, 100, 40),
      range("contrast", "Contrast", 0, 100, 50),
      {
        key: "grainType",
        label: "Grain Type",
        type: "select",
        options: [
          { value: "regular", label: "Regular" },
          { value: "soft", label: "Soft" },
          { value: "sprinkles", label: "Sprinkles" },
          { value: "clumped", label: "Clumped" },
          { value: "contrasty", label: "Contrasty" },
          { value: "enlarged", label: "Enlarged" },
          { value: "stippled", label: "Stippled" },
          { value: "horizontal", label: "Horizontal" },
          { value: "vertical", label: "Vertical" },
          { value: "speckle", label: "Speckle" },
        ],
        default: "regular",
      },
    ],
  },
  {
    id: "mosaicTiles",
    label: "Mosaic Tiles",
    category: "texture",
    description: "Small chips or tiles with grout between them.",
    controls: [range("tileSize", "Tile Size", 2, 100, 12), range("groutWidth", "Grout Width", 1, 15, 3), range("lightenGrout", "Lighten Grout", 0, 10, 9)],
  },
  {
    id: "patchwork",
    label: "Patchwork",
    category: "texture",
    description: "Squares filled with the picture's colour there, raised and sunk at random like quilted patches.",
    controls: [range("squareSize", "Square Size", 0, 10, 4), range("relief", "Relief", 0, 25, 8)],
  },
  {
    id: "stainedGlass",
    label: "Stained Glass",
    category: "texture",
    description: "Single-coloured cells of glass, leaded in the foreground colour, lit from behind.",
    usesColors: true,
    controls: [range("cellSize", "Cell Size", 2, 50, 10), range("borderThickness", "Border Thickness", 1, 20, 4), range("lightIntensity", "Light Intensity", 0, 10, 3)],
  },
  {
    id: "texturizer",
    label: "Texturizer",
    category: "texture",
    description: "Applies a texture — brick, burlap, canvas or sandstone — lit from a chosen side.",
    controls: textureControls(4),
  },
];

const BY_ID = new Map(GALLERY_FILTERS.map((f) => [f.id, f]));

export const GALLERY_FILTER_IDS = GALLERY_FILTERS.map((f) => f.id);

export const galleryFilterDef = (id: GalleryFilterId): GalleryFilterDef => BY_ID.get(id) ?? GALLERY_FILTERS[0];

export const isGalleryFilterId = (v: unknown): v is GalleryFilterId => typeof v === "string" && BY_ID.has(v as GalleryFilterId);

export const galleryCategoryLabel = (c: GalleryCategory) => GALLERY_CATEGORIES.find((x) => x.category === c)?.label ?? "";

/** A filter's factory settings. */
export const defaultParams = (id: GalleryFilterId): GalleryParams => {
  const out: GalleryParams = {};
  for (const c of galleryFilterDef(id).controls) out[c.key] = c.default;
  return out;
};

const HEX = /^#[0-9a-f]{6}$/i;

/** One control's value, checked: within range, one of the options, a colour. Anything else gets the default. */
export const controlValue = (c: GalleryControl, v: unknown): number | string | boolean => {
  switch (c.type) {
    case "range": {
      const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
      if (!Number.isFinite(n)) return c.default;
      const step = c.step ?? 1;
      const clamped = Math.min(c.max, Math.max(c.min, n));
      return step >= 1 ? Math.round(clamped) : Math.round(clamped / step) * step;
    }
    case "select":
      return typeof v === "string" && c.options.some((o) => o.value === v) ? v : c.default;
    case "checkbox":
      return typeof v === "boolean" ? v : c.default;
    case "color":
      return typeof v === "string" && HEX.test(v) ? v.toLowerCase() : c.default;
  }
};

/** A filter's settings with every control present and valid. */
export const normalizeParams = (id: GalleryFilterId, value: unknown): GalleryParams => {
  const src = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const out: GalleryParams = {};
  for (const c of galleryFilterDef(id).controls) out[c.key] = controlValue(c, src[c.key]);
  return out;
};

/** Typed reads of a filter's settings, for the engine. */
export const num = (p: GalleryParams, key: string, fallback = 0): number => (typeof p[key] === "number" ? (p[key] as number) : fallback);
export const str = (p: GalleryParams, key: string, fallback = ""): string => (typeof p[key] === "string" ? (p[key] as string) : fallback);
export const bool = (p: GalleryParams, key: string): boolean => p[key] === true;
