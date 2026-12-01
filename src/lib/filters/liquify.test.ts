import { describe, expect, it } from "vitest";
import type { LiquifySettings } from "../../types";
import type { Pixels } from "./noise";
import {
  MESH_MAX,
  defaultLiquify,
  emptyField,
  faceFromBox,
  liquifyActive,
  liquifyLabel,
  meshFile,
  meshSize,
  packFreeze,
  packInt16,
  packMesh,
  unpackFreeze,
  unpackInt16,
  unpackMesh,
} from "./liquify";
import type { Dab } from "./liquifyEngine";
import { applyDab, applyStroke, brushFalloff, combineFreeze, faceField, liquify, maskOnGrid, reconstructField, sampleField, warpPixels } from "./liquifyEngine";
import { normalizeLiquify, normalizeLiquifyMeshFile } from "../liquifyStorage";

/** A grey picture with one white dot, to see where things go. */
const dotImage = (w: number, h: number, dx: number, dy: number, r = 2): Pixels => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const on = Math.hypot(x - dx, y - dy) <= r;
      data.set(on ? [255, 255, 255, 255] : [40, 40, 40, 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
};

/** Where the bright dot is: the centre of everything brighter than mid-grey. */
const dotAt = (img: Pixels) => {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const v = img.data[(y * img.width + x) * 4];
      if (v > 128) {
        sx += x * v;
        sy += y * v;
        n += v;
      }
    }
  }
  return n ? { x: sx / n, y: sy / n } : null;
};

const dab = (patch: Partial<Dab>): Dab => ({ action: "forwardWarp", x: 0.5, y: 0.5, radius: 0.25, density: 0.5, strength: 1, ...patch });

describe("Liquify: packing the mesh", () => {
  it("packs runs of zeros as one number and gets every value back", () => {
    const values = new Int16Array(5000);
    values[10] = 7;
    values[11] = -300;
    values[13] = 32767;
    values[4999] = -32767;
    const text = packInt16(values);
    expect(text.length).toBeLessThan(80);
    expect(Array.from(unpackInt16(text, 5000) ?? [])).toEqual(Array.from(values));
  });

  it("refuses data that isn't exactly the grid it claims", () => {
    const text = packInt16(new Int16Array([1, 2, 3, 0, 0, 0, 4]));
    expect(unpackInt16(text, 7)).not.toBeNull();
    expect(unpackInt16(text, 6)).toBeNull();
    expect(unpackInt16(text, 8)).toBeNull();
    expect(unpackInt16("not base64!!", 7)).toBeNull();
    expect(unpackInt16("AAA=", 7)).toBeNull();
  });

  it("packs to nothing when nothing is warped, and round-trips a warp to within a step", () => {
    const f = emptyField(33, 17);
    expect(packMesh(f)).toBeNull();
    f.dx[40] = 0.0123;
    f.dy[41] = -0.25;
    const back = unpackMesh(packMesh(f));
    expect(back?.cols).toBe(33);
    expect(back?.dx[40]).toBeCloseTo(0.0123, 4);
    expect(back?.dy[41]).toBeCloseTo(-0.25, 4);
    expect(back?.dx[0]).toBe(0);
  });

  it("packs the freeze mask", () => {
    const m = new Float32Array(9 * 9);
    expect(packFreeze(m, 9, 9)).toBeNull();
    m[5] = 1;
    m[6] = 0.5;
    const back = unpackFreeze(packFreeze(m, 9, 9));
    expect(back?.[5]).toBe(1);
    expect(back?.[6]).toBeCloseTo(0.5, 2);
  });

  it("sizes the mesh to the layer's shape, square cells", () => {
    expect(meshSize(1)).toEqual({ cols: MESH_MAX, rows: MESH_MAX });
    expect(meshSize(2)).toEqual({ cols: MESH_MAX, rows: 129 });
    expect(meshSize(0.5)).toEqual({ cols: 129, rows: MESH_MAX });
    expect(meshSize(NaN)).toEqual({ cols: MESH_MAX, rows: MESH_MAX });
  });
});

describe("Liquify: the tools", () => {
  const W = 120;
  const H = 120;
  const field = () => emptyField(121, 121);

  it("has a brush that is full in the middle and gone at the edge; Density widens the core", () => {
    expect(brushFalloff(0, 0.5)).toBe(1);
    expect(brushFalloff(1, 0.5)).toBe(0);
    expect(brushFalloff(0.6, 1)).toBe(1);
    expect(brushFalloff(0.6, 0)).toBeLessThan(0.5);
    for (let t = 0; t < 1; t += 0.05) expect(brushFalloff(t + 0.05, 0.5)).toBeLessThanOrEqual(brushFalloff(t, 0.5));
  });

  it("Forward Warp pushes pixels the way the brush moves", () => {
    const f = field();
    applyStroke(f, null, dab({}), { x: 0.5, y: 0.5 }, { x: 0.6, y: 0.5 }, 1);
    const out = warpPixels(dotImage(W, H, 60, 60), f);
    const at = dotAt(out);
    expect(at!.x).toBeGreaterThan(68);
    expect(at!.x).toBeLessThan(74);
    expect(at!.y).toBeCloseTo(60, 0);
  });

  it("builds strokes on each other and leaves the rest of the picture alone", () => {
    const f = field();
    applyStroke(f, null, dab({ radius: 0.1 }), { x: 0.5, y: 0.5 }, { x: 0.55, y: 0.5 }, 1);
    applyStroke(f, null, dab({ radius: 0.1 }), { x: 0.55, y: 0.5 }, { x: 0.55, y: 0.45 }, 1);
    const src = dotImage(W, H, 60, 60);
    const out = warpPixels(src, f);
    const at = dotAt(out);
    expect(at!.x).toBeGreaterThan(63);
    expect(at!.y).toBeLessThan(57);
    // Far from the brush: untouched, exactly.
    expect(Array.from(out.data.subarray(0, W * 4 * 10))).toEqual(Array.from(src.data.subarray(0, W * 4 * 10)));
  });

  it("Push Left moves pixels to the left of an upward drag, and right with Alt", () => {
    const left = field();
    applyStroke(left, null, dab({ action: "pushLeft" }), { x: 0.5, y: 0.55 }, { x: 0.5, y: 0.45 }, 1);
    expect(dotAt(warpPixels(dotImage(W, H, 60, 60), left))!.x).toBeLessThan(54);
    const right = field();
    applyStroke(right, null, dab({ action: "pushRight" }), { x: 0.5, y: 0.55 }, { x: 0.5, y: 0.45 }, 1);
    expect(dotAt(warpPixels(dotImage(W, H, 60, 60), right))!.x).toBeGreaterThan(66);
  });

  it("Twirl turns clockwise, and counter-clockwise with Alt", () => {
    const cw = field();
    for (let i = 0; i < 6; i += 1) applyDab(cw, null, dab({ action: "twirlCW", radius: 0.4 }), 1);
    // A dot to the right of the centre swings down (clockwise on screen).
    const a = dotAt(warpPixels(dotImage(W, H, 75, 60), cw))!;
    expect(a.y).toBeGreaterThan(64);
    const ccw = field();
    for (let i = 0; i < 6; i += 1) applyDab(ccw, null, dab({ action: "twirlCCW", radius: 0.4 }), 1);
    expect(dotAt(warpPixels(dotImage(W, H, 75, 60), ccw))!.y).toBeLessThan(56);
  });

  it("Pucker pulls towards the centre, Bloat pushes away", () => {
    const pucker = field();
    for (let i = 0; i < 5; i += 1) applyDab(pucker, null, dab({ action: "pucker", radius: 0.4 }), 1);
    expect(dotAt(warpPixels(dotImage(W, H, 80, 60), pucker))!.x).toBeLessThan(77);
    const bloat = field();
    for (let i = 0; i < 5; i += 1) applyDab(bloat, null, dab({ action: "bloat", radius: 0.4 }), 1);
    expect(dotAt(warpPixels(dotImage(W, H, 80, 60), bloat))!.x).toBeGreaterThan(83);
  });

  it("Reconstruct paints the distortion away; Smooth evens it out", () => {
    const f = field();
    applyStroke(f, null, dab({}), { x: 0.5, y: 0.5 }, { x: 0.6, y: 0.5 }, 1);
    const before = Math.max(...Array.from(f.dx).map(Math.abs));
    for (let i = 0; i < 30; i += 1) applyDab(f, null, dab({ action: "reconstruct", x: 0.55, radius: 0.5, density: 1 }), 1);
    expect(Math.max(...Array.from(f.dx).map(Math.abs))).toBeLessThan(before * 0.01);

    const g = field();
    g.dx[60 * 121 + 60] = 0.2;
    applyDab(g, null, dab({ action: "smooth", radius: 0.2 }), 1);
    expect(g.dx[60 * 121 + 60]).toBeLessThan(0.2);
    expect(g.dx[60 * 121 + 61]).toBeGreaterThan(0);
  });

  it("leaves frozen areas alone — and Thaw gives them back", () => {
    const f = field();
    const freeze = new Float32Array(121 * 121);
    applyDab(f, freeze, dab({ action: "freeze", radius: 0.3, density: 1 }), 1);
    expect(freeze[60 * 121 + 60]).toBe(1);
    applyStroke(f, freeze, dab({}), { x: 0.5, y: 0.5 }, { x: 0.6, y: 0.5 }, 1);
    expect(f.dx[60 * 121 + 60]).toBe(0);
    for (let i = 0; i < 3; i += 1) applyDab(f, freeze, dab({ action: "thaw", radius: 0.3, density: 1 }), 1);
    expect(freeze[60 * 121 + 60]).toBe(0);
    applyStroke(f, freeze, dab({}), { x: 0.5, y: 0.5 }, { x: 0.6, y: 0.5 }, 1);
    expect(f.dx[60 * 121 + 60]).not.toBe(0);
  });

  it("Pin Edges keeps the border where it is", () => {
    const pinned = field();
    applyStroke(pinned, null, dab({ pinEdges: true, radius: 0.3 }), { x: 0.02, y: 0.5 }, { x: 0.2, y: 0.5 }, 1);
    for (let j = 0; j < 121; j += 1) expect(pinned.dx[j * 121]).toBe(0);
    expect(pinned.dx[60 * 121 + 5]).not.toBe(0);
    const loose = field();
    applyStroke(loose, null, dab({ pinEdges: false, radius: 0.3 }), { x: 0.02, y: 0.5 }, { x: 0.2, y: 0.5 }, 1);
    expect(loose.dx[60 * 121]).not.toBe(0);
    // Pulled in from beyond the layer: transparent.
    const out = warpPixels(dotImage(W, H, 60, 60), loose);
    expect(out.data[(60 * W + 0) * 4 + 3]).toBeLessThan(255);
  });

  it("Reconstruct… takes a share of the distortion away everywhere but the frozen part", () => {
    const f = field();
    f.dx.fill(0.1);
    const freeze = new Float32Array(121 * 121);
    freeze[0] = 1;
    reconstructField(f, freeze, 0.75);
    expect(f.dx[5]).toBeCloseTo(0.025, 5);
    expect(f.dx[0]).toBeCloseTo(0.1, 5);
  });

  it("combines the freeze mask with a selection, transparency or layer mask", () => {
    const cur = Float32Array.from([1, 1, 0, 0]);
    const src = Float32Array.from([1, 0, 1, 0]);
    expect(Array.from(combineFreeze(cur, src, "replace"))).toEqual([1, 0, 1, 0]);
    expect(Array.from(combineFreeze(cur, src, "add"))).toEqual([1, 1, 1, 0]);
    expect(Array.from(combineFreeze(cur, src, "subtract"))).toEqual([0, 1, 0, 0]);
    expect(Array.from(combineFreeze(cur, src, "intersect"))).toEqual([1, 0, 0, 0]);
    expect(Array.from(combineFreeze(cur, src, "invert"))).toEqual([0, 1, 1, 0]);
    // A picture's alpha, read onto the mesh.
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i += 1) rgba[i * 4 + 3] = i % 4 < 2 ? 255 : 0;
    const grid = maskOnGrid(rgba, 4, 4, 3, 3, 4, 3);
    expect(grid[0]).toBe(1);
    expect(grid[2]).toBe(0);
  });

  it("reads the mesh between its nodes", () => {
    const f = emptyField(3, 3);
    f.dx[4] = 1;
    expect(sampleField(f, 0.5, 0.5)[0]).toBe(1);
    expect(sampleField(f, 0.25, 0.5)[0]).toBeCloseTo(0.5, 5);
    expect(sampleField(f, -3, 9)[0]).toBe(0);
  });
});

describe("Liquify: faces", () => {
  const face = (adjust: Partial<LiquifySettings["faces"][number]["adjust"]>) => {
    const f = faceFromBox({ x: 0.25, y: 0.2, width: 0.5, height: 0.6 });
    return { ...f, adjust: { ...f.adjust, ...adjust } };
  };
  const W = 200;
  const warp = (f: ReturnType<typeof face>, x: number, y: number) => {
    const field = faceField([f], 129, 129, 1);
    return dotAt(warpPixels(dotImage(W, W, x, y), field!))!;
  };

  it("puts the features where they sit on most faces", () => {
    const f = face({});
    expect(f.center).toEqual({ x: 0.5, y: 0.5 });
    expect(f.leftEye.x).toBeLessThan(f.rightEye.x);
    expect(f.nose.y).toBeGreaterThan(f.leftEye.y);
    expect(f.mouth.y).toBeGreaterThan(f.nose.y);
    expect(faceField([f], 65, 65, 1)).toBeNull();
  });

  it("Eye Size grows an eye about its centre, and only that eye", () => {
    const f = face({ eyeSizeL: 100 });
    const eye = { x: f.leftEye.x * W, y: f.leftEye.y * W };
    // A dot just right of the left eye's centre moves further right.
    expect(warp(f, eye.x + 8, eye.y).x).toBeGreaterThan(eye.x + 9);
    const other = { x: f.rightEye.x * W, y: f.rightEye.y * W };
    expect(warp(f, other.x + 8, other.y).x).toBeCloseTo(other.x + 8, 0);
    const smaller = face({ eyeSizeL: -100 });
    expect(warp(smaller, eye.x + 8, eye.y).x).toBeLessThan(eye.x + 7.5);
  });

  it("Eye Distance moves the eyes apart, Smile lifts the corners of the mouth", () => {
    const f = face({ eyeDistance: 100 });
    expect(warp(f, f.leftEye.x * W, f.leftEye.y * W).x).toBeLessThan(f.leftEye.x * W - 1.5);
    expect(warp(f, f.rightEye.x * W, f.rightEye.y * W).x).toBeGreaterThan(f.rightEye.x * W + 1.5);
    const s = face({ smile: 100 });
    const D = (s.rightEye.x - s.leftEye.x) * W;
    const corner = { x: s.mouth.x * W + 0.45 * D, y: s.mouth.y * W };
    expect(warp(s, corner.x, corner.y).y).toBeLessThan(corner.y - 1.5);
  });

  it("Nose Width, Jawline, Face Width, Forehead and Chin Height each move their own part", () => {
    const D = 0.2 * W;
    const n = face({ noseWidth: 100 });
    expect(warp(n, n.nose.x * W + 0.2 * D, n.nose.y * W - 0.1 * D).x).toBeGreaterThan(n.nose.x * W + 0.2 * D + 0.5);
    const j = face({ jawline: 100 });
    expect(warp(j, 100 + 0.72 * 50, 100 + 0.52 * 60).x).toBeGreaterThan(100 + 0.72 * 50 + 2);
    const w = face({ faceWidth: -100 });
    expect(warp(w, 100 + 0.92 * 50, 100).x).toBeLessThan(100 + 0.92 * 50 - 2);
    const fh = face({ forehead: 100 });
    expect(warp(fh, 100, 100 - 0.78 * 60).y).toBeLessThan(100 - 0.78 * 60 - 2);
    const c = face({ chinHeight: 100 });
    expect(warp(c, 100, 100 + 0.88 * 60).y).toBeLessThan(100 + 0.88 * 60 - 2);
  });

  it("follows a tilted head", () => {
    const f = { ...face({ forehead: 100 }), angle: 90 };
    // Turned a quarter clockwise, "up the face" points to the right of the picture.
    expect(warp(f, 100 + 0.78 * 60, 100).x).toBeGreaterThan(100 + 0.78 * 60 + 2);
  });
});

describe("Liquify: the filter", () => {
  const stroke = (): LiquifySettings => {
    const f = emptyField(...Object.values(meshSize(2)) as [number, number]);
    applyStroke(f, null, { action: "forwardWarp", radius: 0.3, density: 0.5, strength: 1 }, { x: 0.5, y: 0.5 }, { x: 0.6, y: 0.5 }, 2);
    return { ...defaultLiquify(), mesh: packMesh(f) };
  };

  it("does nothing until something is warped", () => {
    const img = dotImage(40, 20, 20, 10);
    expect(liquify(img, defaultLiquify())).toBe(img);
    expect(liquifyActive(defaultLiquify())).toBe(false);
    expect(liquifyLabel(defaultLiquify())).toBe("No distortion");
    const untouched = { ...defaultLiquify(), faces: [faceFromBox({ x: 0.2, y: 0.2, width: 0.5, height: 0.5 })] };
    expect(liquify(img, untouched)).toBe(img);
  });

  it("warps the same at any resolution: the mesh is in fractions of the layer", () => {
    const s = stroke();
    expect(liquifyActive(s)).toBe(true);
    expect(liquifyLabel(s)).toBe("Warp mesh");
    const small = dotAt(liquify(dotImage(200, 100, 100, 50, 3), s))!;
    const big = dotAt(liquify(dotImage(800, 400, 400, 200, 12), s))!;
    expect(small.x).toBeGreaterThan(112);
    expect(big.x / 4).toBeCloseTo(small.x, 0);
    expect(big.y / 4).toBeCloseTo(small.y, 0);
  });

  it("lies on the layer itself, not on a margin around it", () => {
    const s = stroke();
    const bare = liquify(dotImage(200, 100, 100, 50, 3), s);
    const pad = 10;
    const padded: Pixels = { width: 220, height: 120, data: new Uint8ClampedArray(220 * 120 * 4) };
    const src = dotImage(200, 100, 100, 50, 3);
    for (let y = 0; y < 100; y += 1) padded.data.set(src.data.subarray(y * 800, (y + 1) * 800), ((y + pad) * 220 + pad) * 4);
    const out = liquify(padded, s, pad);
    for (let y = 0; y < 100; y += 5) {
      for (let x = 0; x < 200; x += 5) expect(out.data[((y + pad) * 220 + x + pad) * 4]).toBe(bare.data[(y * 200 + x) * 4]);
    }
    expect(out.data[3]).toBe(0);
  });

  it("applies the brushes over the faces", () => {
    const face = faceFromBox({ x: 0.25, y: 0.2, width: 0.5, height: 0.6 });
    const s: LiquifySettings = { ...stroke(), faces: [{ ...face, adjust: { ...face.adjust, faceWidth: 100 } }] };
    expect(liquifyLabel(s)).toBe("Warp mesh + 1 face");
    // Something to see everywhere, not just at the dot.
    const img = dotImage(200, 100, 100, 50, 3);
    for (let i = 0; i < 200 * 100; i += 1) img.data[i * 4 + 1] = (i % 200) + ((i / 200) | 0);
    const both = liquify(img, s);
    expect(Array.from(both.data)).not.toEqual(Array.from(liquify(img, { ...s, faces: [] }).data));
    expect(Array.from(both.data)).not.toEqual(Array.from(liquify(img, { ...s, mesh: null }).data));
  });
});

describe("Liquify: loading saved settings", () => {
  it("keeps good settings as they are", () => {
    const f = emptyField(17, 17);
    f.dx[100] = 0.1;
    const freeze = new Float32Array(17 * 17);
    freeze[3] = 1;
    const face = faceFromBox({ x: 0.2, y: 0.2, width: 0.4, height: 0.5 });
    const s: LiquifySettings = {
      kind: "liquify",
      mesh: packMesh(f),
      freeze: packFreeze(freeze, 17, 17),
      faces: [{ ...face, adjust: { ...face.adjust, smile: 40 } }],
      brush: { size: 250, density: 30, pressure: 60, rate: 10, stylusPressure: true, pinEdges: false },
    };
    expect(normalizeLiquify(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(normalizeLiquify(JSON.parse(JSON.stringify(defaultLiquify())))).toEqual(defaultLiquify());
  });

  it("drops a damaged mesh and clamps everything else", () => {
    const s = normalizeLiquify({
      mesh: { cols: 17, rows: 17, data: "AAAA" },
      freeze: { cols: 99999, rows: 2, data: "" },
      faces: [{ id: "a", center: { x: 99, y: "no" }, width: -1, adjust: { smile: 5000, eyeSizeL: "x" } }, { id: "a" }, 7],
      brush: { size: 1e9, density: -4, pressure: 0, rate: 101, pinEdges: "yes" },
    });
    expect(s.mesh).toBeNull();
    expect(s.freeze).toBeNull();
    expect(s.faces).toHaveLength(2);
    expect(s.faces[0].center).toEqual({ x: 2, y: 0.5 });
    expect(s.faces[0].width).toBe(0.005);
    expect(s.faces[0].adjust.smile).toBe(100);
    expect(s.faces[0].adjust.eyeSizeL).toBe(0);
    expect(s.faces[1].id).not.toBe("a");
    expect(s.brush).toEqual({ size: 15000, density: 0, pressure: 1, rate: 100, stylusPressure: false, pinEdges: true });
  });

  it("reads its own mesh files and nothing else", () => {
    const f = emptyField(17, 17);
    f.dy[9] = -0.05;
    const file = meshFile({ mesh: packMesh(f), freeze: null, faces: [] });
    expect(normalizeLiquifyMeshFile(JSON.parse(file))?.mesh).toEqual(packMesh(f));
    expect(normalizeLiquifyMeshFile({ mesh: packMesh(f) })).toBeNull();
    expect(normalizeLiquifyMeshFile("nope")).toBeNull();
  });
});
