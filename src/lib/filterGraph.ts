/**
 * A tiny builder for SVG filter graphs.
 *
 * Adjustment layers and layer styles both compile to SVG `<filter>` markup,
 * which the label applies through CSS `filter: url(#id)`. Every value that
 * reaches the markup goes through `num`, `hex` or `attr`, so the string is
 * safe to inject even when it comes from an imported design file.
 */

/** A finite number, rounded so the markup stays short. */
export const num = (v: number, digits = 4): string => {
  if (!Number.isFinite(v)) return "0";
  const r = Math.round(v * 10 ** digits) / 10 ** digits;
  return String(Object.is(r, -0) ? 0 : r);
};

const HEX = /^#[0-9a-f]{6}$/i;
/** A #rrggbb colour, or black when it is anything else. */
export const hex = (c: string | undefined, fallback = "#000000"): string =>
  c && HEX.test(c) ? c.toLowerCase() : fallback;

export const hexToRgb = (c: string): [number, number, number] => {
  const n = Number.parseInt(hex(c).slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export const rgbToHex = (r: number, g: number, b: number): string =>
  "#" +
  [r, g, b]
    .map((v) => Math.round(Math.min(Math.max(v, 0), 1) * 255).toString(16).padStart(2, "0"))
    .join("");

/** Escape a string for use inside a double-quoted attribute. */
export const attr = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const clamp = (v: number, lo = 0, hi = 1): number => Math.min(Math.max(v, lo), hi);

/** Luminance weights Photoshop uses for greyscale conversions. */
export const LUMA: [number, number, number] = [0.299, 0.587, 0.114];

/** A 4×5 colour matrix, row-major, as feColorMatrix wants it. */
export type Matrix = number[];

export const IDENTITY: Matrix = [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0];

/** a·b, both 4×5 with an implied [0 0 0 0 1] fifth row. */
export const multiplyMatrix = (a: Matrix, b: Matrix): Matrix => {
  const out: number[] = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 5; c++) {
      let v = c === 4 ? a[r * 5 + 4] : 0;
      for (let k = 0; k < 4; k++) v += a[r * 5 + k] * b[k * 5 + c];
      out.push(v);
    }
  }
  return out;
};

/** Sample a 0–1 → 0–1 tone curve as feComponentTransfer tableValues. */
export const sampleCurve = (fn: (x: number) => number, n = 64): string => {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(num(clamp(fn(i / (n - 1)))));
  return out.join(" ");
};

export type FuncSpec = { type: "table" | "discrete"; values: string } | { type: "linear"; slope: number; intercept: number } | null;

export class FilterGraph {
  private prims: string[] = [];
  private n = 0;

  private name(): string {
    this.n += 1;
    return `r${this.n}`;
  }

  /** Add a raw primitive; returns its result name. */
  raw(tag: string, attrs: Record<string, string | number>, inner = ""): string {
    const result = this.name();
    const a = Object.entries(attrs)
      .map(([k, v]) => `${k}="${typeof v === "number" ? num(v) : attr(v)}"`)
      .join(" ");
    this.prims.push(inner ? `<${tag} ${a} result="${result}">${inner}</${tag}>` : `<${tag} ${a} result="${result}"/>`);
    return result;
  }

  matrix(input: string, m: Matrix): string {
    return this.raw("feColorMatrix", { in: input, type: "matrix", values: m.map((v) => num(v)).join(" ") });
  }

  saturate(input: string, amount: number): string {
    return this.raw("feColorMatrix", { in: input, type: "saturate", values: num(Math.max(0, amount)) });
  }

  hueRotate(input: string, deg: number): string {
    return this.raw("feColorMatrix", { in: input, type: "hueRotate", values: num(deg) });
  }

  transfer(input: string, f: { r?: FuncSpec; g?: FuncSpec; b?: FuncSpec; a?: FuncSpec }): string {
    const fn = (tag: string, spec: FuncSpec | undefined) => {
      if (!spec) return "";
      if (spec.type === "linear") return `<${tag} type="linear" slope="${num(spec.slope)}" intercept="${num(spec.intercept)}"/>`;
      return `<${tag} type="${spec.type}" tableValues="${attr(spec.values)}"/>`;
    };
    return this.raw(
      "feComponentTransfer",
      { in: input },
      fn("feFuncR", f.r) + fn("feFuncG", f.g) + fn("feFuncB", f.b) + fn("feFuncA", f.a)
    );
  }

  /** The same tone curve on R, G and B. */
  tone(input: string, fn: (x: number) => number): string {
    const values = sampleCurve(fn);
    const spec: FuncSpec = { type: "table", values };
    return this.transfer(input, { r: spec, g: spec, b: spec });
  }

  /** Separate curves per channel. */
  tones(input: string, r: (x: number) => number, g: (x: number) => number, b: (x: number) => number): string {
    return this.transfer(input, {
      r: { type: "table", values: sampleCurve(r) },
      g: { type: "table", values: sampleCurve(g) },
      b: { type: "table", values: sampleCurve(b) },
    });
  }

  /** Grey from luminance, alpha kept. */
  grey(input: string, w: [number, number, number] = LUMA): string {
    const [r, g, b] = w;
    return this.matrix(input, [r, g, b, 0, 0, r, g, b, 0, 0, r, g, b, 0, 0, 0, 0, 0, 1, 0]);
  }

  /** One channel spread to grey, opaque. */
  channel(input: string, c: 0 | 1 | 2): string {
    const row = [0, 0, 0, 0, 0];
    row[c] = 1;
    return this.matrix(input, [...row, ...row, ...row, 0, 0, 0, 0, 1]);
  }

  blend(input: string, input2: string, mode: string): string {
    return this.raw("feBlend", { in: input, in2: input2, mode });
  }

  composite(input: string, input2: string, operator: "over" | "in" | "out" | "atop" | "xor"): string {
    return this.raw("feComposite", { in: input, in2: input2, operator });
  }

  arithmetic(input: string, input2: string, k1: number, k2: number, k3: number, k4: number): string {
    return this.raw("feComposite", { in: input, in2: input2, operator: "arithmetic", k1, k2, k3, k4 });
  }

  /** Invert RGB, keep alpha. */
  invert(input: string): string {
    const spec: FuncSpec = { type: "table", values: "1 0" };
    return this.transfer(input, { r: spec, g: spec, b: spec });
  }

  /** a + b, per channel, clamped (alpha clamps to opaque for opaque inputs). */
  add(a: string, b: string): string {
    return this.arithmetic(a, b, 0, 1, 1, 0);
  }

  /**
   * a − b, clamped at 0, for opaque images. Arithmetic subtraction would
   * also zero the alpha, so it is done as 1 − ((1 − a) + b).
   */
  sub(a: string, b: string): string {
    return this.invert(this.add(this.invert(a), b));
  }

  /** Per-pixel mix: a where `mask` alpha is 1, b where it is 0. */
  mix(a: string, b: string, mask: string): string {
    const am = this.composite(a, mask, "in");
    const inv = this.transfer(mask, { a: { type: "table", values: "1 0" } });
    const bm = this.composite(b, inv, "in");
    return this.add(am, bm);
  }

  /** Mix with a constant amount (0 = all b, 1 = all a). */
  mixConst(a: string, b: string, t: number): string {
    return this.arithmetic(a, b, 0, clamp(t), 1 - clamp(t), 0);
  }

  /** Grey luminance of `input`, opaque. */
  luma(input: string): string {
    const [r, g, b] = LUMA;
    return this.matrix(input, [r, g, b, 0, 0, r, g, b, 0, 0, r, g, b, 0, 0, 0, 0, 0, 0, 1]);
  }

  /**
   * Replace `adjusted`'s luminance with `original`'s, keeping its colour —
   * Photoshop's "Preserve Luminosity".
   */
  preserveLuminosity(original: string, adjusted: string): string {
    const lo = this.luma(original);
    const la = this.luma(adjusted);
    const up = this.sub(lo, la);
    const down = this.sub(la, lo);
    return this.sub(this.add(adjusted, up), down);
  }

  flood(color: string, opacity: number): string {
    return this.raw("feFlood", { "flood-color": hex(color), "flood-opacity": clamp(opacity) });
  }

  blur(input: string, std: number, edgeMode?: "duplicate" | "none"): string {
    return this.raw("feGaussianBlur", { in: input, stdDeviation: Math.max(0, std), ...(edgeMode ? { edgeMode } : {}) });
  }

  /** Scale RGB by a constant (clamped), alpha kept. */
  scale(input: string, k: number): string {
    return this.matrix(input, [k, 0, 0, 0, 0, 0, k, 0, 0, 0, 0, 0, k, 0, 0, 0, 0, 0, 1, 0]);
  }

  /** Put a grey image's value into alpha, then shape it with `fn` (0–1 → 0–1). */
  greyToAlpha(grey: string, fn: (x: number) => number): string {
    const a = this.matrix(grey, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
    return this.transfer(a, { a: { type: "table", values: sampleCurve(fn) } });
  }

  offset(input: string, dx: number, dy: number): string {
    return this.raw("feOffset", { in: input, dx, dy });
  }

  morph(input: string, operator: "dilate" | "erode", radius: number): string {
    return this.raw("feMorphology", { in: input, operator, radius: Math.max(0, radius) });
  }

  image(href: string, x: number, y: number, width: number, height: number): string {
    return this.raw("feImage", { href, x, y, width, height, preserveAspectRatio: "none" });
  }

  merge(inputs: string[]): string {
    return this.raw("feMerge", {}, inputs.map((i) => `<feMergeNode in="${attr(i)}"/>`).join(""));
  }

  get body(): string {
    return this.prims.join("");
  }

  get count(): number {
    return this.prims.length;
  }
}

/** Wrap a graph in a `<filter>`, user-space region in CSS px. */
export const filterMarkup = (
  id: string,
  graph: FilterGraph,
  region: { x: number; y: number; width: number; height: number }
): string =>
  `<filter id="${attr(id)}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" ` +
  `x="${num(region.x, 2)}" y="${num(region.y, 2)}" width="${num(region.width, 2)}" height="${num(region.height, 2)}" ` +
  `color-interpolation-filters="sRGB">${graph.body}</filter>`;

/** An id safe for both `id=""` and CSS `url(#…)`. */
export const safeId = (s: string): string => s.replace(/[^a-zA-Z0-9_-]/g, "_");
