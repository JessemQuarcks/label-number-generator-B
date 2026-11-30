import type { Gradient, GradientStop, GradientStyle, PatternKind, PatternSpec } from "../types";
import { clamp, hex, hexToRgb, num } from "./filterGraph";

/* -------------------------------------------------------------------------
 * Gradients
 * ---------------------------------------------------------------------- */

export interface GradientPreset {
  key: string;
  label: string;
  gradient: Gradient;
}

const g = (...stops: [number, string, number?][]): Gradient => ({
  stops: stops.map(([offset, color, opacity]) => ({ offset, color, ...(opacity !== undefined ? { opacity } : {}) })),
});

export const GRADIENT_PRESETS: GradientPreset[] = [
  { key: "bw", label: "Black, white", gradient: g([0, "#000000"], [1, "#ffffff"]) },
  { key: "fade", label: "Black to transparent", gradient: g([0, "#000000"], [1, "#000000", 0]) },
  { key: "sepia", label: "Sepia tone", gradient: g([0, "#2b1a0e"], [0.5, "#9c7246"], [1, "#f7e8cf"]) },
  { key: "copper", label: "Copper", gradient: g([0, "#2c1408"], [0.4, "#b4632c"], [0.7, "#f2b179"], [1, "#fff1e3"]) },
  { key: "chrome", label: "Chrome", gradient: g([0, "#2d3640"], [0.45, "#f4f7fa"], [0.55, "#5b6671"], [1, "#e9eef2"]) },
  { key: "violetOrange", label: "Violet, orange", gradient: g([0, "#2f1b6b"], [1, "#ff8a1f"]) },
  { key: "blueRedYellow", label: "Blue, red, yellow", gradient: g([0, "#1238b4"], [0.5, "#e0262b"], [1, "#fde43b"]) },
  { key: "duotone", label: "Teal duotone", gradient: g([0, "#062a33"], [1, "#9ff5e1"]) },
  { key: "sunset", label: "Sunset", gradient: g([0, "#1d1446"], [0.35, "#a12a6b"], [0.7, "#f1693f"], [1, "#ffd28a"]) },
  {
    key: "spectrum",
    label: "Spectrum",
    gradient: g([0, "#ff0000"], [0.17, "#ffff00"], [0.33, "#00ff00"], [0.5, "#00ffff"], [0.67, "#0000ff"], [0.83, "#ff00ff"], [1, "#ff0000"]),
  },
];

export const gradientPreset = (key: string): Gradient =>
  structuredCloneGradient((GRADIENT_PRESETS.find((p) => p.key === key) ?? GRADIENT_PRESETS[0]).gradient);

const structuredCloneGradient = (gr: Gradient): Gradient => ({ stops: gr.stops.map((s) => ({ ...s })) });

/** Stops sorted by offset, with at least two. */
export const sortedStops = (gr: Gradient): GradientStop[] => {
  const stops = [...(gr.stops ?? [])].filter((s) => Number.isFinite(s.offset)).sort((a, b) => a.offset - b.offset);
  if (stops.length === 0) return [{ offset: 0, color: "#000000" }, { offset: 1, color: "#ffffff" }];
  if (stops.length === 1) return [{ ...stops[0], offset: 0 }, { ...stops[0], offset: 1 }];
  return stops;
};

export const reverseGradient = (gr: Gradient): Gradient => ({
  stops: sortedStops(gr)
    .map((s) => ({ ...s, offset: 1 - s.offset }))
    .reverse(),
});

/** The colour (0–1 rgb) and alpha at `t`. */
export const sampleGradient = (gr: Gradient, t: number): [number, number, number, number] => {
  const stops = sortedStops(gr);
  const x = clamp(t);
  let i = 0;
  while (i < stops.length - 2 && x > stops[i + 1].offset) i++;
  const a = stops[i];
  const b = stops[i + 1];
  const span = b.offset - a.offset;
  const f = span <= 0 ? (x < a.offset ? 0 : 1) : clamp((x - a.offset) / span);
  const ca = hexToRgb(a.color);
  const cb = hexToRgb(b.color);
  const oa = (a.opacity ?? 100) / 100;
  const ob = (b.opacity ?? 100) / 100;
  return [ca[0] + (cb[0] - ca[0]) * f, ca[1] + (cb[1] - ca[1]) * f, ca[2] + (cb[2] - ca[2]) * f, oa + (ob - oa) * f];
};

const rgba = (s: GradientStop): string => {
  const [r, gg, b] = hexToRgb(s.color);
  const a = clamp((s.opacity ?? 100) / 100);
  return `rgba(${Math.round(r * 255)}, ${Math.round(gg * 255)}, ${Math.round(b * 255)}, ${num(a, 3)})`;
};

/** A CSS gradient preview of the stops, left to right. */
export const gradientPreviewCss = (gr: Gradient): string =>
  `linear-gradient(90deg, ${sortedStops(gr)
    .map((s) => `${rgba(s)} ${num(s.offset * 100, 2)}%`)
    .join(", ")})`;

/**
 * A gradient fill layer as CSS backgrounds. Angles follow Photoshop:
 * 0° points right, 90° points up.
 */
export const gradientFillCss = (
  gradient: Gradient,
  style: GradientStyle,
  angle: number,
  scale: number,
  reverse: boolean
): { backgroundImage: string; backgroundSize?: string; backgroundPosition?: string; backgroundRepeat?: string } => {
  const gr = reverse ? reverseGradient(gradient) : gradient;
  const stops = sortedStops(gr);
  const k = clamp(scale / 100, 0.1, 1.5);
  const css = (map: (o: number) => number) => stops.map((s) => `${rgba(s)} ${num(map(s.offset) * 100, 3)}%`).join(", ");
  const cssDeg = 90 - angle;
  switch (style) {
    case "linear":
      return { backgroundImage: `linear-gradient(${num(cssDeg, 2)}deg, ${css((o) => 0.5 + (o - 0.5) * k)})` };
    case "reflected": {
      // Mirror the stops about the centre line.
      const half = stops.map((s) => ({ ...s, offset: 0.5 - (s.offset * k) / 2 })).reverse();
      const rest = stops.map((s) => ({ ...s, offset: 0.5 + (s.offset * k) / 2 }));
      const all = [...half, ...rest].map((s) => `${rgba(s)} ${num(s.offset * 100, 3)}%`).join(", ");
      return { backgroundImage: `linear-gradient(${num(cssDeg, 2)}deg, ${all})` };
    }
    case "radial":
      return { backgroundImage: `radial-gradient(circle farthest-side at 50% 50%, ${css((o) => o * k)})` };
    case "angle":
      // Photoshop sweeps counter-clockwise; CSS conic sweeps clockwise.
      return {
        backgroundImage: `conic-gradient(from ${num(90 - angle, 2)}deg at 50% 50%, ${stops
          .map((s) => `${rgba(s)} ${num((1 - s.offset) * 100, 3)}%`)
          .reverse()
          .join(", ")})`,
      };
    case "diamond": {
      // CSS has no diamond gradient, so draw nested diamonds as SVG — 96
      // bands, finer than print can resolve.
      const bands: string[] = [];
      const steps = 96;
      for (let i = steps; i >= 1; i--) {
        const k2 = i / steps;
        const [r, gg, b, a] = sampleGradient(gr, Math.min(k2 / k, 1));
        const h = k2 * 0.5;
        bands.push(
          `<path d="M${num(0.5 - h)} 0.5L0.5 ${num(0.5 - h)}L${num(0.5 + h)} 0.5L0.5 ${num(0.5 + h)}z" fill="rgb(${Math.round(r * 255)},${Math.round(gg * 255)},${Math.round(b * 255)})" fill-opacity="${num(a, 3)}"/>`
        );
      }
      const [r, gg, b, a] = sampleGradient(gr, 1);
      const outer = `<rect width="1" height="1" fill="rgb(${Math.round(r * 255)},${Math.round(gg * 255)},${Math.round(b * 255)})" fill-opacity="${num(a, 3)}"/>`;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" preserveAspectRatio="none">${outer}${bands.join("")}</svg>`;
      return { backgroundImage: `url("${svgDataUrl(svg)}")`, backgroundSize: "100% 100%", backgroundRepeat: "no-repeat" };
    }
  }
};

/** Where a gradient (or pattern) image is drawn, and the box it is fitted to. */
export interface GradientFrame {
  /** The image's size, in px. */
  width: number;
  height: number;
  /** The box the gradient spans, in the coordinates `transform` maps from. */
  box: { x: number; y: number; width: number; height: number };
  /** SVG transform from the box's coordinates into the image's (none = the same). */
  transform?: string;
}

const rgbFill = ([r, gg, b, a]: [number, number, number, number]): string =>
  `fill="rgb(${Math.round(r * 255)},${Math.round(gg * 255)},${Math.round(b * 255)})"${a < 1 ? ` fill-opacity="${num(a, 3)}"` : ""}`;

/** How many bands an angle or diamond gradient is drawn in — finer than 8-bit colour can show. */
const BANDS = 192;

/**
 * Bands of a gradient sampled at their middles, with neighbours of the same
 * colour merged, as [from, to, fill] in 0–1.
 */
const bands = (gr: Gradient, count: number, at: (i: number) => number = (i) => (i + 0.5) / count): [number, number, string][] => {
  const out: [number, number, string][] = [];
  for (let i = 0; i < count; i++) {
    const fill = rgbFill(sampleGradient(gr, at(i)));
    const last = out[out.length - 1];
    if (last && last[2] === fill) last[1] = (i + 1) / count;
    else out.push([i / count, (i + 1) / count, fill]);
  }
  return out;
};

/**
 * A gradient as a standalone SVG image, for layer-style overlays and
 * strokes (filters can only take in images, not CSS backgrounds).
 *
 * Fitted as Photoshop fits a gradient to a layer: the angle is a true angle
 * whatever the box's shape (0° points right, 90° up), and a linear gradient
 * runs exactly across the box in that direction, so its two ends just touch
 * the box's farthest corners. Radial, angle and diamond gradients reach the
 * box's corners. `offset` moves the centre, as a fraction of the box.
 */
export const gradientImage = (
  gradient: Gradient,
  style: GradientStyle,
  angle: number,
  scale: number,
  reverse: boolean,
  frame: GradientFrame,
  offset: [number, number] = [0, 0]
): string => {
  const gr = reverse ? reverseGradient(gradient) : gradient;
  const stops = sortedStops(gr);
  const k = clamp(scale / 100, 0.1, 1.5);
  const { x, y, width: bw, height: bh } = frame.box;
  const cx = x + bw / 2 + offset[0] * bw;
  const cy = y + bh / 2 + offset[1] * bh;
  const rad = (angle * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = -Math.sin(rad);
  // Far enough from the centre to cover the image, wherever the box puts it.
  const cover = 4 * Math.hypot(bw, bh) + 2 * Math.hypot(frame.width, frame.height) + 1;
  const coverRect = `<rect x="${num(cx - cover)}" y="${num(cy - cover)}" width="${num(cover * 2)}" height="${num(cover * 2)}"`;
  const stopTags = (list: GradientStop[]) =>
    list.map((s) => `<stop offset="${num(clamp(s.offset))}" stop-color="${hex(s.color)}" stop-opacity="${num(clamp((s.opacity ?? 100) / 100))}"/>`).join("");
  const radius = Math.max((k * Math.hypot(bw, bh)) / 2, 0.01);
  const pt = (r: number, dx: number, dy: number) => `${num(cx + dx * r)} ${num(cy + dy * r)}`;

  let body: string;
  if (style === "linear" || style === "reflected") {
    // The box's extent along the gradient's direction.
    const half = Math.max(((Math.abs(bw * ux) + Math.abs(bh * uy)) * k) / 2, 0.01);
    const list =
      style === "linear"
        ? stops
        : // Mirrored about the centre: the first stop in the middle, the last at both ends.
          [...stops.map((s) => ({ ...s, offset: 0.5 - s.offset / 2 })).reverse(), ...stops.map((s) => ({ ...s, offset: 0.5 + s.offset / 2 }))];
    body =
      `<defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${num(cx - ux * half)}" y1="${num(cy - uy * half)}" x2="${num(cx + ux * half)}" y2="${num(cy + uy * half)}">${stopTags(list)}</linearGradient></defs>` +
      `${coverRect} fill="url(#g)"/>`;
  } else if (style === "radial") {
    body =
      `<defs><radialGradient id="g" gradientUnits="userSpaceOnUse" cx="${num(cx)}" cy="${num(cy)}" r="${num(radius)}">${stopTags(stops)}</radialGradient></defs>` +
      `${coverRect} fill="url(#g)"/>`;
  } else if (style === "angle") {
    // Wedges sweeping counter-clockwise from the angle, as Photoshop's do.
    // Crisp edges, so neighbouring wedges meet without a hairline between.
    const dir = (t: number): [number, number] => [Math.cos(rad + t * 2 * Math.PI), -Math.sin(rad + t * 2 * Math.PI)];
    body = bands(gr, BANDS * 2)
      .map(([from, to, fill]) => {
        // Wide wedges are split so each piece's straight edge still covers its arc.
        const steps = Math.max(1, Math.ceil((to - from) * 8));
        const pts = [`M${num(cx)} ${num(cy)}`];
        for (let j = 0; j <= steps; j++) pts.push(`L${pt(cover * 2, ...dir(from + ((to - from) * j) / steps))}`);
        return `<path d="${pts.join("")}Z" ${fill}/>`;
      })
      .join("");
  } else {
    // Diamond: nested squares turned to the angle, drawn as rings so a
    // translucent gradient is not painted over itself.
    const [vx, vy] = [-uy, ux];
    const diamond = (r: number) => `M${pt(r, ux, uy)}L${pt(r, vx, vy)}L${pt(r, -ux, -uy)}L${pt(r, -vx, -vy)}Z`;
    body =
      bands(gr, BANDS)
        .map(([from, to, fill]) => `<path d="${diamond(radius * to)}${from > 0 ? diamond(radius * from) : ""}" fill-rule="evenodd" ${fill}/>`)
        .join("") + `<path d="${diamond(cover * 2)}${diamond(radius)}" fill-rule="evenodd" ${rgbFill(sampleGradient(gr, 1))}/>`;
  }
  const crisp = style === "angle" || style === "diamond" ? ` shape-rendering="crispEdges"` : "";
  const content = frame.transform ? `<g transform="${frame.transform}"${crisp}>${body}</g>` : crisp ? `<g${crisp}>${body}</g>` : body;
  const w = num(frame.width, 3);
  const h = num(frame.height, 3);
  return svgDataUrl(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${content}</svg>`);
};

/**
 * A gradient fill layer as an SVG image of `w`×`h` px, stretched to the box
 * like `gradientFillCss`, for code that samples a fill layer's pixels.
 */
export const gradientSvg = (
  gradient: Gradient,
  style: "linear" | "radial" | "reflected",
  angle: number,
  scale: number,
  reverse: boolean,
  w: number,
  h: number
): string => {
  const gr = reverse ? reverseGradient(gradient) : gradient;
  const stops = sortedStops(gr)
    .map((s) => `<stop offset="${num(s.offset)}" stop-color="${hex(s.color)}" stop-opacity="${num(clamp((s.opacity ?? 100) / 100))}"/>`)
    .join("");
  const k = clamp(scale / 100, 0.1, 1.5);
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad) * 0.5 * k;
  const dy = -Math.sin(rad) * 0.5 * k;
  let def: string;
  if (style === "radial") {
    def = `<radialGradient id="g" cx="0.5" cy="0.5" r="${num(0.5 * k * Math.SQRT2)}">${stops}</radialGradient>`;
  } else if (style === "reflected") {
    def = `<linearGradient id="g" x1="0.5" y1="0.5" x2="${num(0.5 + dx)}" y2="${num(0.5 + dy)}" spreadMethod="reflect">${stops}</linearGradient>`;
  } else {
    def = `<linearGradient id="g" x1="${num(0.5 - dx)}" y1="${num(0.5 - dy)}" x2="${num(0.5 + dx)}" y2="${num(0.5 + dy)}">${stops}</linearGradient>`;
  }
  return svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w, 2)}" height="${num(h, 2)}" viewBox="0 0 1 1" preserveAspectRatio="none"><defs>${def}</defs><rect width="1" height="1" fill="url(#g)"/></svg>`
  );
};

export const svgDataUrl = (svg: string): string => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/* -------------------------------------------------------------------------
 * Patterns
 * ---------------------------------------------------------------------- */

export const PATTERNS: { kind: PatternKind; label: string }[] = [
  { kind: "checker", label: "Checkerboard" },
  { kind: "stripes", label: "Stripes" },
  { kind: "diagonal", label: "Diagonal lines" },
  { kind: "dots", label: "Dots" },
  { kind: "grid", label: "Grid" },
  { kind: "crosshatch", label: "Crosshatch" },
  { kind: "waves", label: "Waves" },
  { kind: "triangles", label: "Triangles" },
];

/** One tile in a 0–1 unit square, drawn in `fg`. */
const tileShapes = (kind: PatternKind, fg: string): string => {
  const f = hex(fg);
  switch (kind) {
    case "checker":
      return `<rect width="0.5" height="0.5" fill="${f}"/><rect x="0.5" y="0.5" width="0.5" height="0.5" fill="${f}"/>`;
    case "stripes":
      return `<rect width="0.5" height="1" fill="${f}"/>`;
    case "diagonal":
      return `<path d="M-0.25 0.25L0.25 -0.25M-0.25 1.25L1.25 -0.25M0.75 1.25L1.25 0.75" stroke="${f}" stroke-width="0.25"/>`;
    case "dots":
      return `<circle cx="0.5" cy="0.5" r="0.25" fill="${f}"/>`;
    case "grid":
      return `<path d="M0 0H1M0 0V1" stroke="${f}" stroke-width="0.16" fill="none"/>`;
    case "crosshatch":
      return `<path d="M0 0L1 1M1 0L0 1" stroke="${f}" stroke-width="0.1" fill="none"/>`;
    case "waves":
      return `<path d="M0 0.5C0.25 0.2 0.25 0.2 0.5 0.5S0.75 0.8 1 0.5" stroke="${f}" stroke-width="0.14" fill="none"/>`;
    case "triangles":
      return `<path d="M0 1L0.5 0L1 1z" fill="${f}"/>`;
  }
};

/**
 * A pattern covering a `w`×`h` box, as an SVG data URL. Sizes are in the
 * caller's unit (mm for fill layers, px for overlays) — only the ratio of
 * tile size to box matters.
 */
export const patternSvg = (
  p: PatternSpec,
  w: number,
  h: number,
  tile: number,
  place: {
    /** Where the pattern's origin sits, in the coordinates `transform` maps from. */
    offset?: [number, number];
    /** SVG transform into the image's coordinates — to anchor the pattern elsewhere. */
    transform?: string;
    /** The area to cover, in the same coordinates (default: the image). */
    cover?: { x: number; y: number; width: number; height: number };
  } = {}
): string => {
  const size = Math.max(tile, Math.max(w, h) / 400, 0.01);
  const bg = p.background === "none" ? "" : `<rect width="1" height="1" fill="${hex(p.background, "#ffffff")}"/>`;
  const [ox, oy] = place.offset ?? [0, 0];
  const at = ox || oy ? `translate(${num(ox)} ${num(oy)}) ` : "";
  const c = place.cover;
  const rect = c
    ? `<rect x="${num(c.x)}" y="${num(c.y)}" width="${num(c.width)}" height="${num(c.height)}" fill="url(#p)"/>`
    : `<rect width="100%" height="100%" fill="url(#p)"/>`;
  return svgDataUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${num(w, 3)}" height="${num(h, 3)}" viewBox="0 0 ${num(w, 3)} ${num(h, 3)}" preserveAspectRatio="none">` +
      `<defs><pattern id="p" patternUnits="userSpaceOnUse" width="${num(size)}" height="${num(size)}" patternTransform="${at}rotate(${num(p.angle, 2)})">` +
      `<g transform="scale(${num(size)})">${bg}${tileShapes(p.kind, p.foreground)}</g></pattern></defs>` +
      (place.transform ? `<g transform="${place.transform}">${rect}</g>` : rect) +
      `</svg>`
  );
};

export const DEFAULT_PATTERN: PatternSpec = {
  kind: "checker",
  foreground: "#1f2937",
  background: "#ffffff",
  scale: 4,
  angle: 0,
};
