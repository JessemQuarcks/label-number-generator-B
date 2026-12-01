/**
 * Filter ▸ Liquify: its settings — the tools, the brush options, the faces
 * — and how the warp mesh is packed for saving. liquifyEngine.ts does the
 * warping; this is the part the editor loads at startup.
 *
 * The mesh is a grid of nodes over the layer. Each node says where the
 * picture shown there is fetched from, as an offset in fractions of the
 * layer's width and height — so one mesh fits the layer at any resolution,
 * the small preview and the full-size result alike.
 */
import type { LiquifyBrush, LiquifyFace, LiquifyFaceAdjust, LiquifyGrid, LiquifySettings, LiquifyTool } from "../../types";

/** Nodes along the layer's longer side. */
export const MESH_MAX = 257;

/** One step of a packed offset: 1/16384 of the layer — a quarter pixel at 4000 px, with ±2 layers of range. */
export const MESH_UNIT = 16384;

export const LIQUIFY_FACE_MAX = 12;

export const LIQUIFY_LIMITS = {
  size: { min: 1, max: 15000 },
  density: { min: 0, max: 100 },
  pressure: { min: 1, max: 100 },
  rate: { min: 0, max: 100 },
  adjust: { min: -100, max: 100 },
} as const;

export interface LiquifyToolDef {
  tool: LiquifyTool;
  label: string;
  key: string;
  description: string;
  /** Works with the brush (size, density, pressure…). */
  brush: boolean;
  /** Keeps working while the pointer is held still. */
  timed: boolean;
}

export const LIQUIFY_TOOLS: LiquifyToolDef[] = [
  { tool: "forwardWarp", label: "Forward Warp Tool", key: "W", brush: true, timed: false, description: "Pushes pixels forward as you drag. Shift-click draws a straight push from the last point." },
  { tool: "reconstruct", label: "Reconstruct Tool", key: "R", brush: true, timed: true, description: "Paints the distortion away, back towards the original." },
  { tool: "smooth", label: "Smooth Tool", key: "E", brush: true, timed: true, description: "Evens out a distortion so its bumps and kinks blend." },
  { tool: "twirl", label: "Twirl Clockwise Tool", key: "C", brush: true, timed: true, description: "Rotates pixels clockwise while you hold or drag. Hold Alt to twirl counter-clockwise." },
  { tool: "pucker", label: "Pucker Tool", key: "S", brush: true, timed: true, description: "Pulls pixels towards the centre of the brush. Hold Alt to bloat." },
  { tool: "bloat", label: "Bloat Tool", key: "B", brush: true, timed: true, description: "Pushes pixels away from the centre of the brush. Hold Alt to pucker." },
  { tool: "pushLeft", label: "Push Left Tool", key: "O", brush: true, timed: false, description: "Moves pixels to the left of the way you drag (drag up: left; down: right). Hold Alt to push the other way." },
  { tool: "freeze", label: "Freeze Mask Tool", key: "F", brush: true, timed: false, description: "Paints a mask over areas the other tools must leave alone. Hold Alt to thaw." },
  { tool: "thaw", label: "Thaw Mask Tool", key: "D", brush: true, timed: false, description: "Erases the freeze mask. Hold Alt to freeze." },
  { tool: "face", label: "Face Tool", key: "A", brush: false, timed: false, description: "Drag the handles on a face — eyes, nose, mouth, face shape — or the dots to put them on the features." },
  { tool: "hand", label: "Hand Tool", key: "H", brush: false, timed: false, description: "Drag to move around the picture. Hold Space with any tool." },
  { tool: "zoom", label: "Zoom Tool", key: "Z", brush: false, timed: false, description: "Click to zoom in, Alt-click to zoom out." },
];

export const liquifyToolDef = (tool: LiquifyTool) => LIQUIFY_TOOLS.find((t) => t.tool === tool) ?? LIQUIFY_TOOLS[0];

export const defaultLiquifyBrush = (): LiquifyBrush => ({ size: 100, density: 50, pressure: 100, rate: 80, stylusPressure: false, pinEdges: true });

/** Face-Aware Liquify's sliders, grouped as Photoshop's panel groups them. `pair`: one slider for each eye, with a link between them. */
export interface FaceControl {
  key: keyof LiquifyFaceAdjust;
  label: string;
  /** The other eye's slider. */
  pair?: keyof LiquifyFaceAdjust;
}

export const FACE_GROUPS: { group: "eyes" | "nose" | "mouth" | "shape"; label: string; controls: FaceControl[] }[] = [
  {
    group: "eyes",
    label: "Eyes",
    controls: [
      { key: "eyeSizeL", pair: "eyeSizeR", label: "Eye Size" },
      { key: "eyeHeightL", pair: "eyeHeightR", label: "Eye Height" },
      { key: "eyeWidthL", pair: "eyeWidthR", label: "Eye Width" },
      { key: "eyeTiltL", pair: "eyeTiltR", label: "Eye Tilt" },
      { key: "eyeDistance", label: "Eye Distance" },
    ],
  },
  {
    group: "nose",
    label: "Nose",
    controls: [
      { key: "noseHeight", label: "Nose Height" },
      { key: "noseWidth", label: "Nose Width" },
    ],
  },
  {
    group: "mouth",
    label: "Mouth",
    controls: [
      { key: "smile", label: "Smile" },
      { key: "upperLip", label: "Upper Lip" },
      { key: "lowerLip", label: "Lower Lip" },
      { key: "mouthWidth", label: "Mouth Width" },
      { key: "mouthHeight", label: "Mouth Height" },
    ],
  },
  {
    group: "shape",
    label: "Face Shape",
    controls: [
      { key: "forehead", label: "Forehead" },
      { key: "chinHeight", label: "Chin Height" },
      { key: "jawline", label: "Jawline" },
      { key: "faceWidth", label: "Face Width" },
    ],
  },
];

export const FACE_ADJUST_KEYS: (keyof LiquifyFaceAdjust)[] = FACE_GROUPS.flatMap((g) => g.controls.flatMap((c) => (c.pair ? [c.key, c.pair] : [c.key])));

export const defaultFaceAdjust = (): LiquifyFaceAdjust => {
  const out = {} as LiquifyFaceAdjust;
  for (const k of FACE_ADJUST_KEYS) out[k] = 0;
  return out;
};

export const faceAdjusted = (f: LiquifyFace) => FACE_ADJUST_KEYS.some((k) => f.adjust[k] !== 0);

let counter = 0;
export const liquifyId = (prefix = "face") => {
  counter = (counter + 1) % 0x7fffffff;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
};

/**
 * A face from its box (fractions of the layer): the features go where they
 * sit on most faces, to be dragged onto the real ones with the Face tool.
 * `eyes`, `nose`, `mouth` are used where a detector found them.
 */
export const faceFromBox = (
  box: { x: number; y: number; width: number; height: number },
  found: Partial<Pick<LiquifyFace, "leftEye" | "rightEye" | "nose" | "mouth">> = {}
): LiquifyFace => {
  const at = (fx: number, fy: number) => ({ x: box.x + fx * box.width, y: box.y + fy * box.height });
  return {
    id: liquifyId(),
    center: at(0.5, 0.5),
    width: box.width,
    height: box.height,
    angle: 0,
    leftEye: found.leftEye ?? at(0.3, 0.4),
    rightEye: found.rightEye ?? at(0.7, 0.4),
    nose: found.nose ?? at(0.5, 0.6),
    mouth: found.mouth ?? at(0.5, 0.78),
    adjust: defaultFaceAdjust(),
  };
};

export const defaultLiquify = (): LiquifySettings => ({ kind: "liquify", mesh: null, freeze: null, faces: [], brush: defaultLiquifyBrush() });

/** Does it change the picture at all? */
export const liquifyActive = (s: LiquifySettings) => !!s.mesh || s.faces.some(faceAdjusted);

/** "Warp mesh + 2 faces" */
export const liquifyLabel = (s: LiquifySettings): string => {
  const faces = s.faces.filter(faceAdjusted).length;
  const parts = [...(s.mesh ? ["Warp mesh"] : []), ...(faces ? [`${faces} face${faces === 1 ? "" : "s"}`] : []), ...(s.freeze ? ["Freeze mask"] : [])];
  return parts.length ? parts.join(" + ") : "No distortion";
};

/** The mesh for a layer `aspect` times as wide as it is tall: square cells, MESH_MAX nodes along the longer side. */
export const meshSize = (aspect: number): { cols: number; rows: number } => {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const long = MESH_MAX - 1;
  const short = (v: number) => Math.max(8, Math.min(long, Math.round(v))) + 1;
  return a >= 1 ? { cols: MESH_MAX, rows: short(long / a) } : { cols: short(long * a), rows: MESH_MAX };
};

/* -------------------------------------------------------------------------
 * Packing
 *
 * Most of a mesh is untouched, so runs of zeros are stored as one number:
 * a stream of 16-bit values in which n > 0 means "n values follow as they
 * are" and n < 0 means "−n zeros". The stream is saved as base64.
 * ---------------------------------------------------------------------- */

const RUN_MAX = 32767;

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
};

const fromBase64 = (text: string): Uint8Array | null => {
  try {
    const binary = atob(text);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};

export const packInt16 = (values: Int16Array): string => {
  const out: number[] = [];
  const n = values.length;
  let i = 0;
  while (i < n) {
    if (values[i] === 0) {
      let j = i;
      while (j < n && values[j] === 0 && j - i < RUN_MAX) j += 1;
      out.push(-(j - i));
      i = j;
      continue;
    }
    // Literals run until two zeros in a row (a lone zero costs less kept than cut out).
    let j = i;
    while (j < n && j - i < RUN_MAX && !(values[j] === 0 && (j + 1 >= n || values[j + 1] === 0))) j += 1;
    out.push(j - i);
    for (let k = i; k < j; k += 1) out.push(values[k]);
    i = j;
  }
  const bytes = new Uint8Array(out.length * 2);
  const view = new DataView(bytes.buffer);
  for (let k = 0; k < out.length; k += 1) view.setInt16(k * 2, out[k], true);
  return toBase64(bytes);
};

/** The `count` values packed in `data`, or null if it doesn't hold exactly that many. */
export const unpackInt16 = (data: string, count: number): Int16Array | null => {
  const bytes = fromBase64(data);
  if (!bytes || bytes.length % 2 !== 0) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out = new Int16Array(count);
  let at = 0;
  let i = 0;
  const words = bytes.length / 2;
  while (i < words) {
    const n = view.getInt16(i * 2, true);
    i += 1;
    if (n === 0) return null;
    if (n < 0) {
      at -= n;
      if (at > count) return null;
      continue;
    }
    if (at + n > count || i + n > words) return null;
    for (let k = 0; k < n; k += 1) out[at + k] = view.getInt16((i + k) * 2, true);
    at += n;
    i += n;
  }
  return at === count ? out : null;
};

const gridOk = (g: { cols: number; rows: number }) =>
  Number.isInteger(g.cols) && Number.isInteger(g.rows) && g.cols >= 2 && g.rows >= 2 && g.cols <= MESH_MAX && g.rows <= MESH_MAX;

/** The warp while it is worked on: per node, where the picture there is fetched from, as offsets in fractions of the layer. */
export interface LiquifyField {
  cols: number;
  rows: number;
  dx: Float32Array;
  dy: Float32Array;
}

export const emptyField = (cols: number, rows: number): LiquifyField => ({ cols, rows, dx: new Float32Array(cols * rows), dy: new Float32Array(cols * rows) });

export const cloneField = (f: LiquifyField): LiquifyField => ({ cols: f.cols, rows: f.rows, dx: new Float32Array(f.dx), dy: new Float32Array(f.dy) });

const quantize = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v * MESH_UNIT)));

/** Pack a mesh for saving; null when nothing is warped. */
export const packMesh = (f: LiquifyField): LiquifyGrid | null => {
  const n = f.cols * f.rows;
  const values = new Int16Array(n * 2);
  let any = false;
  for (let i = 0; i < n; i += 1) {
    const x = quantize(f.dx[i]);
    const y = quantize(f.dy[i]);
    values[i * 2] = x;
    values[i * 2 + 1] = y;
    if (x !== 0 || y !== 0) any = true;
  }
  return any ? { cols: f.cols, rows: f.rows, data: packInt16(values) } : null;
};

/** The mesh as it was packed; null if it is damaged. */
export const unpackMesh = (g: LiquifyGrid | null | undefined): LiquifyField | null => {
  if (!g || !gridOk(g) || typeof g.data !== "string") return null;
  const n = g.cols * g.rows;
  const values = unpackInt16(g.data, n * 2);
  if (!values) return null;
  const f = emptyField(g.cols, g.rows);
  for (let i = 0; i < n; i += 1) {
    f.dx[i] = values[i * 2] / MESH_UNIT;
    f.dy[i] = values[i * 2 + 1] / MESH_UNIT;
  }
  return f;
};

/** Pack a freeze mask (0–1 per node); null when nothing is frozen. */
export const packFreeze = (mask: Float32Array, cols: number, rows: number): LiquifyGrid | null => {
  const values = new Int16Array(cols * rows);
  let any = false;
  for (let i = 0; i < values.length; i += 1) {
    values[i] = Math.max(0, Math.min(255, Math.round(mask[i] * 255)));
    if (values[i]) any = true;
  }
  return any ? { cols, rows, data: packInt16(values) } : null;
};

export const unpackFreeze = (g: LiquifyGrid | null | undefined): Float32Array | null => {
  if (!g || !gridOk(g) || typeof g.data !== "string") return null;
  const values = unpackInt16(g.data, g.cols * g.rows);
  if (!values) return null;
  const out = new Float32Array(values.length);
  for (let i = 0; i < values.length; i += 1) out[i] = Math.max(0, Math.min(255, values[i])) / 255;
  return out;
};

/* ---------- mesh files (Save Mesh… / Load Mesh…) ---------- */

export const MESH_FILE_TYPE = "label-studio-liquify-mesh";

export const meshFile = (s: Pick<LiquifySettings, "mesh" | "freeze" | "faces">): string =>
  JSON.stringify({ type: MESH_FILE_TYPE, version: 1, mesh: s.mesh, freeze: s.freeze, faces: s.faces });
