/**
 * Camera Raw on pixels: rendering, and what the workspace measures from a
 * picture (auto tone, upright, masks, depth, histogram). The settings, their
 * defaults and labels are in cameraRaw.ts, which the editor loads at
 * startup; this is the door to the engine, loaded with the Camera Raw
 * workspace and in the filter worker.
 */
import type { CameraRawHealSpot, CameraRawMask, CameraRawSettings, CameraRawUpright, GalleryPoint } from "../../types";
import type { Pixels } from "./noise";
import * as engine from "./cameraRawEngine";

/**
 * Run Camera Raw. `pxScale` is buffer pixels per document pixel (radii in
 * the Detail panel are document pixels); `pad` is the transparent margin
 * already added round the layer — the layer box is the buffer less `pad`
 * on each side, and it is what every 0–1 coordinate refers to.
 */
export const cameraRaw = (img: Pixels, s: CameraRawSettings, pxScale = 1, pad = 0): Pixels => engine.renderCameraRaw(img, s, pxScale, pad);

/** Basic ▸ Auto: the tone (and vibrance/saturation) Photoshop's Auto would set for this picture. */
export const autoTone = (img: Pixels): Partial<CameraRawSettings["basic"]> => engine.autoTone(img);

/** White Balance ▸ Auto: temperature and tint that neutralise the picture's cast. */
export const autoWhiteBalance = (img: Pixels): { temperature: number; tint: number } => engine.autoWhiteBalance(img);

/** The White Balance tool: temperature and tint that make this colour (0–255) neutral grey. */
export const whiteBalanceFrom = (r: number, g: number, b: number): { temperature: number; tint: number } => engine.whiteBalanceFrom(r, g, b);

/**
 * Upright: the perspective (3×3, row-major, output box 0–1 → source box 0–1)
 * that levels and straightens this picture, or null if it finds nothing to
 * correct. Guided uses `guides` instead of looking for lines.
 */
export const computeUpright = (img: Pixels, mode: CameraRawUpright, guides: CameraRawSettings["geometry"]["guides"] = []): number[] | null =>
  engine.computeUpright(img, mode, guides);

/** How much of each pixel (0–1) a mask covers, on the picture as the masks see it (after Geometry). W × H of `img`, box less `pad`. */
export const maskCoverage = (img: Pixels, mask: CameraRawMask, pad = 0): Float32Array => engine.maskCoverage(img, mask, pad);

/** Remove: the best place to take a spot's pixels from (dx, dy in box fractions). */
export const findHealSource = (img: Pixels, spot: CameraRawHealSpot, pad = 0): { dx: number; dy: number } => engine.findHealSource(img, spot, pad);

/** Lens Blur's depth, estimated from the picture (0 = near, 255 = far), as a stored raster. Pass an AI subject mask to keep the subject near. */
export const estimateDepth = (img: Pixels, subject?: { width: number; height: number; data: Uint8Array } | null) => engine.estimateDepth(img, subject ?? null);

/** Depth (0–100) at a point, for picking the focus. */
export const depthAt = (depth: CameraRawSettings["lensBlur"]["depth"], at: GalleryPoint): number => engine.depthAt(depth, at);

/** The picture with Geometry (upright, manual transform, lens distortion) only — what pins are placed on. */
export const geometryOnly = (img: Pixels, s: CameraRawSettings, pad = 0): Pixels => engine.applyGeometry(img, s, pad);

/** Red/green/blue/luminance histograms (256 bins each) and the share of clipped pixels. */
export const cameraRawHistogram = (img: Pixels) => engine.histogram(img);

export type { CameraRawHistogram } from "./cameraRawEngine";

/** Guided Upright: where a point on the corrected picture lies on the uncorrected one (box 0–1; W × H gives the box's shape). */
export const sourcePoint = (s: CameraRawSettings, W: number, H: number, at: GalleryPoint): GalleryPoint => engine.sourcePoint(s, W, H, at);

/** The inverse of sourcePoint: where a point of the uncorrected picture shows on the corrected one. */
export const outputPoint = (s: CameraRawSettings, W: number, H: number, at: GalleryPoint): GalleryPoint => engine.outputPoint(s, W, H, at);

/** Defringe's 0–100 hue sliders span these arcs of the colour wheel, in degrees. */
export const DEFRINGE_ARCS = engine.DEFRINGE_ARCS;
