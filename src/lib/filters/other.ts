/**
 * Photoshop's Filter ▸ Other filters — Custom, High Pass, HSB/HSL, Maximum,
 * Minimum and Offset — and Convert to Alpha, on plain RGBA pixels.
 *
 * Pure functions of their input — no DOM, no canvas — so they run in a Web
 * Worker and are unit tested directly. Lengths are in pixels of the buffer.
 *
 * Transparency: see-through pixels have no colour, so they never count as
 * black. Maximum and Minimum treat the layer's transparency as a channel of
 * its own (Maximum spreads what is drawn, Minimum chokes it); the others
 * leave it as it is, except Offset, which moves it, and Convert to Alpha,
 * which makes it.
 */
import type { ColorTriple, MorphShape, OffsetEdge } from "../../types";
import { gaussianBlur } from "./blur";
import type { Pixels } from "./noise";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/* -------------------------------------------------------------------------
 * Maximum and Minimum
 * ---------------------------------------------------------------------- */

/**
 * The running maximum (or minimum) of a strip of `count` lines, each `len`
 * long, over a window of ±r along `step` — clipped at the ends: van Herk /
 * Gil–Werman, about three comparisons a pixel whatever the radius (through
 * Math.max and Math.min, which don't stumble on noise as a branch does).
 *
 * Across (lines are rows) the strip is one row; down (lines are columns) it
 * is the whole plane, worked a row at a time so memory is read in order.
 * `pad`, `fore` and `back` are scratch of at least (len + 2r) × count.
 */
const runExtreme = (
  src: Uint8Array,
  srcAt: number,
  dst: Uint8Array,
  dstAt: number,
  len: number,
  count: number,
  radius: number,
  max: boolean,
  pad: Uint8Array,
  fore: Uint8Array,
  back: Uint8Array
) => {
  // A window that covers the whole line gains nothing by being wider.
  const r = Math.min(radius, len - 1);
  if (r <= 0) {
    dst.set(src.subarray(srcAt, srcAt + len * count), dstAt);
    return;
  }
  const w = 2 * r + 1;
  const m = len + 2 * r;
  // Past the ends lies nothing: the value that never wins.
  pad.fill(max ? 0 : 255, 0, m * count);
  pad.set(src.subarray(srcAt, srcAt + len * count), r * count);
  for (let b = 0; b < m; b += w) {
    const end = Math.min(b + w, m);
    // Forwards from the start of each block of w, backwards from its end.
    fore.set(pad.subarray(b * count, (b + 1) * count), b * count);
    for (let j = b + 1; j < end; j += 1) {
      const at = j * count;
      if (max) for (let i = at; i < at + count; i += 1) fore[i] = Math.max(pad[i], fore[i - count]);
      else for (let i = at; i < at + count; i += 1) fore[i] = Math.min(pad[i], fore[i - count]);
    }
    back.set(pad.subarray((end - 1) * count, end * count), (end - 1) * count);
    for (let j = end - 2; j >= b; j -= 1) {
      const at = j * count;
      if (max) for (let i = at; i < at + count; i += 1) back[i] = Math.max(pad[i], back[i + count]);
      else for (let i = at; i < at + count; i += 1) back[i] = Math.min(pad[i], back[i + count]);
    }
  }
  const far = 2 * r * count;
  const n = len * count;
  if (max) for (let i = 0; i < n; i += 1) dst[dstAt + i] = Math.max(back[i], fore[i + far]);
  else for (let i = 0; i < n; i += 1) dst[dstAt + i] = Math.min(back[i], fore[i + far]);
};

/** The most rectangles a round window is built from; up to here it is the exact disc. */
const DISC_RECTS = 24;

/**
 * The window as centred rectangles [half-width, half-height] whose union it
 * is. A square is one. A disc is the staircase of its rows — exactly, while
 * that takes no more than DISC_RECTS steps (radii up to about 40 px); past
 * that, the same number of steps evenly round the circle, which is within
 * 3 % of the radius of it.
 */
export const windowRects = (radius: number, shape: MorphShape): [number, number][] => {
  if (shape === "squareness") {
    const r = Math.max(1, Math.round(radius));
    return [[r, r]];
  }
  const r = Math.max(0.5, radius);
  const rr = (r + 0.5) * (r + 0.5);
  const top = Math.floor(r + 0.5);
  const all: [number, number][] = [];
  for (let dy = 0; dy <= top; dy += 1) {
    const ext = Math.floor(Math.sqrt(Math.max(0, rr - dy * dy)));
    const next = dy < top ? Math.floor(Math.sqrt(Math.max(0, rr - (dy + 1) * (dy + 1)))) : -1;
    // Only the tallest rectangle of each width matters.
    if (next < ext) all.push([ext, dy]);
  }
  if (all.length <= DISC_RECTS) return all;
  const picked: [number, number][] = [];
  for (let i = 0; i < DISC_RECTS; i += 1) picked.push(all[Math.round((i * (all.length - 1)) / (DISC_RECTS - 1))]);
  return picked;
};

/** One plane's extreme over the union of the rectangles. */
const planeExtreme = (plane: Uint8Array, W: number, H: number, rects: [number, number][], max: boolean): Uint8Array => {
  const deep = rects.reduce((a, [, ry]) => Math.max(a, Math.min(ry, H - 1)), 0);
  const wide = rects.reduce((a, [rx]) => Math.max(a, Math.min(rx, W - 1)), 0);
  const scratch = Math.max((H + 2 * deep) * W, W + 2 * wide);
  const pad = new Uint8Array(scratch);
  const fore = new Uint8Array(scratch);
  const back = new Uint8Array(scratch);
  const out = new Uint8Array(W * H);
  const across = new Uint8Array(W * H);
  const both = rects.length > 1 ? new Uint8Array(W * H) : out;
  rects.forEach(([rx, ry], k) => {
    for (let y = 0; y < H; y += 1) runExtreme(plane, y * W, across, y * W, W, 1, rx, max, pad, fore, back);
    runExtreme(across, 0, both, 0, H, W, ry, max, pad, fore, back);
    if (both === out) return;
    if (k === 0) out.set(both);
    else if (max) for (let i = 0; i < out.length; i += 1) out[i] = Math.max(both[i], out[i]);
    else for (let i = 0; i < out.length; i += 1) out[i] = Math.min(both[i], out[i]);
  });
  return out;
};

const extreme = (img: Pixels, radius: number, shape: MorphShape, max: boolean): Pixels => {
  const { width: W, height: H, data: d } = img;
  const n = W * H;
  const out = new Uint8ClampedArray(d.length);
  if (!n) return { width: W, height: H, data: out };
  const rects = windowRects(radius, shape);
  let opaque = true;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const idle = max ? 0 : 255;
  const plane = new Uint8Array(n);
  for (let c = 0; c < 3; c += 1) {
    // What isn't drawn has no colour to spread.
    for (let i = 0; i < n; i += 1) plane[i] = d[i * 4 + 3] === 0 ? idle : d[i * 4 + c];
    const res = planeExtreme(plane, W, H, rects, max);
    for (let i = 0; i < n; i += 1) out[i * 4 + c] = res[i];
  }
  if (opaque) {
    for (let i = 3; i < out.length; i += 4) out[i] = 255;
    return { width: W, height: H, data: out };
  }
  for (let i = 0; i < n; i += 1) plane[i] = d[i * 4 + 3];
  const alpha = planeExtreme(plane, W, H, rects, max);
  for (let i = 0; i < n; i += 1) {
    out[i * 4 + 3] = alpha[i];
    if (alpha[i] === 0) out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = 0;
  }
  return { width: W, height: H, data: out };
};

/**
 * Filter ▸ Other ▸ Maximum: each pixel takes the brightest value within the
 * radius, channel by channel — white spreads, black is choked. Preserve
 * Squareness looks in a square, Roundness in a disc.
 */
export const maximum = (img: Pixels, radius: number, shape: MorphShape = "squareness"): Pixels => extreme(img, radius, shape, true);

/** Filter ▸ Other ▸ Minimum: the darkest value within the radius — black spreads, white is choked. */
export const minimum = (img: Pixels, radius: number, shape: MorphShape = "squareness"): Pixels => extreme(img, radius, shape, false);

/* -------------------------------------------------------------------------
 * High Pass
 * ---------------------------------------------------------------------- */

/**
 * Filter ▸ Other ▸ High Pass: what a Gaussian Blur of the same radius takes
 * away, on middle grey — edges and fine detail stay, everything that changes
 * slowly goes flat. Transparency is untouched.
 */
export const highPass = (img: Pixels, radius: number): Pixels => {
  const d = img.data;
  const low = gaussianBlur(img, Math.max(0.1, radius)).data;
  const out = new Uint8ClampedArray(d);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    out[i] = d[i] - low[i] + 128;
    out[i + 1] = d[i + 1] - low[i + 1] + 128;
    out[i + 2] = d[i + 2] - low[i + 2] + 128;
  }
  return { width: img.width, height: img.height, data: out };
};

/* -------------------------------------------------------------------------
 * Custom
 * ---------------------------------------------------------------------- */

/** The side of Custom's grid of weights. */
export const KERNEL_SIZE = 5;

/**
 * Filter ▸ Other ▸ Custom: a convolution of your own. Each pixel becomes the
 * sum of the 5 × 5 pixels around it times their weights (the centre box is
 * the pixel itself), divided by Scale, plus Offset. Past the edge — and where
 * nothing is drawn — the pixel itself stands in, so borders neither darken
 * nor glow. Transparency is untouched.
 */
export const customFilter = (img: Pixels, kernel: readonly number[], scale: number, offset: number): Pixels => {
  const { width: W, height: H, data: d } = img;
  const out = new Uint8ClampedArray(d);
  const half = (KERNEL_SIZE - 1) / 2;
  const taps: { dx: number; dy: number; w: number }[] = [];
  for (let k = 0; k < KERNEL_SIZE * KERNEL_SIZE; k += 1) {
    const w = Number(kernel[k]) || 0;
    if (w) taps.push({ dx: (k % KERNEL_SIZE) - half, dy: Math.floor(k / KERNEL_SIZE) - half, w });
  }
  const div = 1 / (Math.abs(scale) >= 1 ? scale : 1);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      if (d[i + 3] === 0) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let t = 0; t < taps.length; t += 1) {
        const tap = taps[t];
        const sx = clamp(x + tap.dx, 0, W - 1);
        const sy = clamp(y + tap.dy, 0, H - 1);
        let j = (sy * W + sx) * 4;
        if (d[j + 3] === 0) j = i;
        r += d[j] * tap.w;
        g += d[j + 1] * tap.w;
        b += d[j + 2] * tap.w;
      }
      out[i] = r * div + offset;
      out[i + 1] = g * div + offset;
      out[i + 2] = b * div + offset;
    }
  }
  return { width: W, height: H, data: out };
};

/* -------------------------------------------------------------------------
 * HSB/HSL
 * ---------------------------------------------------------------------- */

type Triple = [number, number, number];

const hueOf = (r: number, g: number, b: number, max: number, delta: number) => {
  if (delta <= 0) return 0;
  const h = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return (h < 0 ? h + 6 : h) / 6;
};

/** Hue, saturation and brightness (0–1 each) of an RGB colour (0–1 each). */
export const rgbToHsb = (r: number, g: number, b: number): Triple => {
  const max = Math.max(r, g, b);
  const delta = max - Math.min(r, g, b);
  return [hueOf(r, g, b, max, delta), max <= 0 ? 0 : delta / max, max];
};

/** Hue, saturation and lightness. */
export const rgbToHsl = (r: number, g: number, b: number): Triple => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  const l = (max + min) / 2;
  return [hueOf(r, g, b, max, delta), delta <= 0 ? 0 : delta / (1 - Math.abs(2 * l - 1)), l];
};

/** Chroma `c` on a base of `m`, round the hue circle. */
const fromHue = (h: number, c: number, m: number): Triple => {
  const h6 = (h - Math.floor(h)) * 6;
  const x = c * (1 - Math.abs((h6 % 2) - 1));
  const [r, g, b] = h6 < 1 ? [c, x, 0] : h6 < 2 ? [x, c, 0] : h6 < 3 ? [0, c, x] : h6 < 4 ? [0, x, c] : h6 < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
};

export const hsbToRgb = (h: number, s: number, v: number): Triple => fromHue(h, v * s, v - v * s);

export const hslToRgb = (h: number, s: number, l: number): Triple => {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  return fromHue(h, c, l - c / 2);
};

/**
 * Filter ▸ Other ▸ HSB/HSL: rewrites the three channels in another colour
 * model. From RGB to HSB, the red channel then holds hue, green saturation
 * and blue brightness, each 0–255 — so Levels, Curves or a blur can work on
 * saturation or hue alone; running it the other way brings the colours back.
 */
export const hsbHsl = (img: Pixels, input: ColorTriple, output: ColorTriple): Pixels => {
  const d = img.data;
  const out = new Uint8ClampedArray(d);
  if (input === output) return { width: img.width, height: img.height, data: out };
  // Pictures have far fewer colours than pixels: remember the last one.
  let last = -1;
  let c0 = 0;
  let c1 = 0;
  let c2 = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const key = (d[i] << 16) | (d[i + 1] << 8) | d[i + 2];
    if (key !== last) {
      last = key;
      const a = d[i] / 255;
      const b = d[i + 1] / 255;
      const c = d[i + 2] / 255;
      const rgb: Triple = input === "rgb" ? [a, b, c] : input === "hsb" ? hsbToRgb(a, b, c) : hslToRgb(a, b, c);
      const res = output === "rgb" ? rgb : output === "hsb" ? rgbToHsb(rgb[0], rgb[1], rgb[2]) : rgbToHsl(rgb[0], rgb[1], rgb[2]);
      c0 = Math.round(clamp(res[0], 0, 1) * 255);
      c1 = Math.round(clamp(res[1], 0, 1) * 255);
      c2 = Math.round(clamp(res[2], 0, 1) * 255);
    }
    out[i] = c0;
    out[i + 1] = c1;
    out[i + 2] = c2;
  }
  return { width: img.width, height: img.height, data: out };
};

/* -------------------------------------------------------------------------
 * Offset
 * ---------------------------------------------------------------------- */

/**
 * Filter ▸ Other ▸ Offset: moves the picture `dx` px right and `dy` px down
 * inside its own box. What that leaves empty is transparent, takes the
 * colour of the edge beside it, or is filled with what went off the far side
 * (Wrap Around — the way to bring a tile's seams to the middle). `pad` is a
 * margin around the layer that isn't part of it and stays as it is.
 */
export const offsetFilter = (img: Pixels, dx: number, dy: number, edge: OffsetEdge, pad = 0): Pixels => {
  const { width: W, height: H, data: d } = img;
  const out = new Uint8ClampedArray(d);
  const p = pad > 0 && W > 2 * pad && H > 2 * pad ? Math.round(pad) : 0;
  const w = W - 2 * p;
  const h = H - 2 * p;
  const ox = Math.round(dx);
  const oy = Math.round(dy);
  if (w <= 0 || h <= 0 || (!ox && !oy)) return { width: W, height: H, data: out };
  const src = new Uint32Array(d.buffer, d.byteOffset, W * H);
  const dst = new Uint32Array(out.buffer, 0, W * H);
  const mod = (v: number, n: number) => ((v % n) + n) % n;
  // Where each column comes from: −1 for nowhere.
  const from = new Int32Array(w);
  for (let x = 0; x < w; x += 1) {
    const sx = x - ox;
    from[x] = edge === "wrap" ? mod(sx, w) : edge === "repeat" ? clamp(sx, 0, w - 1) : sx >= 0 && sx < w ? sx : -1;
  }
  for (let y = 0; y < h; y += 1) {
    const sy0 = y - oy;
    const sy = edge === "wrap" ? mod(sy0, h) : edge === "repeat" ? clamp(sy0, 0, h - 1) : sy0 >= 0 && sy0 < h ? sy0 : -1;
    const row = (y + p) * W + p;
    if (sy < 0) {
      dst.fill(0, row, row + w);
      continue;
    }
    const srow = (sy + p) * W + p;
    for (let x = 0; x < w; x += 1) dst[row + x] = from[x] < 0 ? 0 : src[srow + from[x]];
  }
  return { width: W, height: H, data: out };
};

/* -------------------------------------------------------------------------
 * Convert to Alpha
 * ---------------------------------------------------------------------- */

const hexChannels = (hex: string): Triple => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const v = m ? parseInt(m[1], 16) : 0xffffff;
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
};

export interface ConvertToAlphaOptions {
  /** The colour that becomes transparent, "#rrggbb". */
  color: string;
  /** 0–100 %: colours no further than this from it become fully transparent. */
  transparencyThreshold: number;
  /** 0–100 %: colours at least this far from it stay fully opaque. */
  opacityThreshold: number;
}

/**
 * Convert to Alpha: takes a colour out of the picture. Each pixel becomes
 * as transparent as it can be and still, laid back over that colour, look
 * exactly as it did — white paper falls away from a scan and leaves the
 * ink, soft edges and all. The two thresholds widen what counts as the
 * colour itself and what is left alone.
 */
export const convertToAlpha = (img: Pixels, o: ConvertToAlphaOptions): Pixels => {
  const d = img.data;
  const out = new Uint8ClampedArray(d);
  const key = hexChannels(o.color);
  const tt = clamp(o.transparencyThreshold, 0, 100) / 100;
  const ot = Math.max(tt, clamp(o.opacityThreshold, 0, 100) / 100);
  const EPS = 1e-5;
  const px: Triple = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    px[0] = d[i] / 255;
    px[1] = d[i + 1] / 255;
    px[2] = d[i + 2] / 255;
    let alpha = 0;
    let dist = 0;
    for (let c = 0; c < 3; c += 1) {
      const diff = Math.abs(px[c] - key[c]);
      let a: number;
      if (diff < tt + EPS) a = 0;
      else if (diff > ot - EPS) a = 1;
      // How far this channel can go from the colour sets how much of it shows.
      else a = (diff - tt) / (Math.min(ot, px[c] < key[c] ? key[c] : 1 - key[c]) - tt);
      if (a > alpha) {
        alpha = a;
        dist = diff;
      }
    }
    if (alpha > EPS) {
      const ratio = dist > 0 ? tt / dist : 0;
      for (let c = 0; c < 3; c += 1) {
        const base = key[c] + (px[c] - key[c]) * ratio;
        out[i + c] = Math.round(clamp(base + (px[c] - base) / alpha, 0, 1) * 255);
      }
    }
    out[i + 3] = Math.round(d[i + 3] * Math.min(1, alpha));
  }
  return { width: img.width, height: img.height, data: out };
};
