/**
 * Loading .cube colour lookup tables for Color Lookup.
 *
 * SVG filters cannot index a 3D table, so a LUT is reduced to the closest
 * thing they apply exactly: a 3×4 colour matrix (least squares over the
 * whole table) followed by one curve per channel (the residual, binned by
 * the matrix output). Grading looks — warm/cool shifts, contrast curves,
 * channel crosstalk — survive this well; hue-specific twists are smoothed.
 */
import type { CustomLook } from "../types";

export interface CubeTable {
  size: number;
  /** r fastest, then g, then b — as the .cube format orders them. */
  data: number[][];
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  title?: string;
  /** A 1D LUT (per-channel curves) rather than 3D. */
  oneD: boolean;
}

export const parseCube = (text: string): CubeTable => {
  let size = 0;
  let oneD = false;
  let title: string | undefined;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const data: number[][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const [key, ...rest] = line.split(/\s+/);
    if (key === "TITLE") title = line.slice(5).trim().replace(/^"|"$/g, "");
    else if (key === "LUT_3D_SIZE") size = Number(rest[0]);
    else if (key === "LUT_1D_SIZE") {
      size = Number(rest[0]);
      oneD = true;
    } else if (key === "DOMAIN_MIN") domainMin = rest.slice(0, 3).map(Number) as [number, number, number];
    else if (key === "DOMAIN_MAX") domainMax = rest.slice(0, 3).map(Number) as [number, number, number];
    else if (/^[-+.\d]/.test(key)) {
      const v = [key, ...rest].slice(0, 3).map(Number);
      if (v.length === 3 && v.every(Number.isFinite)) data.push(v);
    }
  }
  if (!Number.isInteger(size) || size < 2 || size > 256) throw new Error("Not a valid .cube file: missing or bad LUT size.");
  const expected = oneD ? size : size ** 3;
  if (data.length !== expected) throw new Error(`Not a valid .cube file: expected ${expected} entries, found ${data.length}.`);
  return { size, data, domainMin, domainMax, title, oneD };
};

/** Solve a small linear system (Gaussian elimination with pivoting). */
const solve = (A: number[][], b: number[]): number[] => {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c] || 1e-12;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / (M[i][i] || 1e-12));
};

const CURVE_SAMPLES = 33;

/** Fit a .cube table to a matrix + per-channel curves. */
export const fitCube = (cube: CubeTable, name?: string): CustomLook => {
  const norm = (v: number, c: number) => (v - cube.domainMin[c]) / ((cube.domainMax[c] - cube.domainMin[c]) || 1);
  if (cube.oneD) {
    // A 1D LUT is per-channel curves already.
    const curves = [0, 1, 2].map((c) =>
      Array.from({ length: CURVE_SAMPLES }, (_, i) => {
        const p = (i / (CURVE_SAMPLES - 1)) * (cube.size - 1);
        const j = Math.min(Math.floor(p), cube.size - 2);
        const a = cube.data[j][c];
        const b = cube.data[j + 1][c];
        return Math.min(Math.max(a + (b - a) * (p - j), 0), 1);
      })
    ) as [number[], number[], number[]];
    return { name: name ?? cube.title ?? "Custom look", matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], curves };
  }
  const n = cube.size;
  const inputs: number[][] = [];
  const outputs: number[][] = [];
  let i = 0;
  for (let b = 0; b < n; b++)
    for (let g = 0; g < n; g++)
      for (let r = 0; r < n; r++) {
        inputs.push([r / (n - 1), g / (n - 1), b / (n - 1), 1]);
        outputs.push(cube.data[i++].map((v, c) => norm(v, c)));
      }
  // Normal equations, shared across the three output channels.
  const AtA = [0, 1, 2, 3].map((p) => [0, 1, 2, 3].map((q) => inputs.reduce((s, x) => s + x[p] * x[q], 0)));
  const matrix: number[] = [];
  for (let c = 0; c < 3; c++) {
    const Atb = [0, 1, 2, 3].map((p) => inputs.reduce((s, x, k) => s + x[p] * outputs[k][c], 0));
    matrix.push(...solve(AtA, Atb));
  }
  // Residual curves: average target per bin of the matrix output.
  const curves = [0, 1, 2].map((c) => {
    const sum = new Array(CURVE_SAMPLES).fill(0);
    const cnt = new Array(CURVE_SAMPLES).fill(0);
    inputs.forEach((x, k) => {
      const m = Math.min(Math.max(matrix[c * 4] * x[0] + matrix[c * 4 + 1] * x[1] + matrix[c * 4 + 2] * x[2] + matrix[c * 4 + 3], 0), 1);
      const bin = Math.round(m * (CURVE_SAMPLES - 1));
      sum[bin] += outputs[k][c];
      cnt[bin]++;
    });
    // Empty bins: identity, then fill gaps by interpolating neighbours.
    const curve = sum.map((s, j) => (cnt[j] ? s / cnt[j] : NaN));
    for (let j = 0; j < CURVE_SAMPLES; j++) {
      if (!Number.isNaN(curve[j])) continue;
      let a = j - 1;
      while (a >= 0 && Number.isNaN(curve[a])) a--;
      let b = j + 1;
      while (b < CURVE_SAMPLES && Number.isNaN(curve[b])) b++;
      const va = a >= 0 ? curve[a] : 0;
      const vb = b < CURVE_SAMPLES ? curve[b] : 1;
      const xa = a >= 0 ? a : -0.0001;
      const xb = b < CURVE_SAMPLES ? b : CURVE_SAMPLES - 1;
      curve[j] = va + ((vb - va) * (j - xa)) / ((xb - xa) || 1);
    }
    return curve.map((v) => Math.min(Math.max(v, 0), 1));
  }) as [number[], number[], number[]];
  return { name: name ?? cube.title ?? "Custom look", matrix: matrix.map((v) => Math.round(v * 1e5) / 1e5), curves: curves.map((c) => c.map((v) => Math.round(v * 1e4) / 1e4)) as [number[], number[], number[]] };
};
