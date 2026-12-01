/**
 * Camera Raw's AI masks, served by the local AI server: Subject and
 * Background from the subject model, Sky and People from text
 * segmentation, Objects from the box-prompted segmenter. The workspace
 * sends the picture it shows and gets back coverage at the same size.
 */
import type { AiApi } from "./ai/useAi";
import type { CameraRawAi, CameraRawAiRequest } from "./filters/cameraRaw";
import type { Pixels } from "./filters";
import { decodeToGray, encodeRgbaPng } from "./selection/pixels";
import { SKY_PROMPT } from "./selection/useSelection";

const LABELS: Record<CameraRawAiRequest["kind"], string> = {
  subject: "Camera Raw: Select subject",
  background: "Camera Raw: Select background",
  sky: "Camera Raw: Select sky",
  people: "Camera Raw: Select people",
  objects: "Camera Raw: Select object",
};

const capabilityOf = (kind: CameraRawAiRequest["kind"]) =>
  kind === "subject" || kind === "background" ? "subject" : kind === "objects" ? "segment" : "segment_text";

/** Ask the AI server for a mask of `img`. Background is the subject, inverted. */
export const cameraRawMask = async (ai: AiApi, req: CameraRawAiRequest, img: Pixels): Promise<Uint8ClampedArray | null> => {
  // The models see the picture over white, as the selection tools send it, not over transparent black.
  const flat = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < flat.length; i += 4) {
    const a = img.data[i + 3] / 255;
    flat[i] = img.data[i] * a + 255 * (1 - a);
    flat[i + 1] = img.data[i + 1] * a + 255 * (1 - a);
    flat[i + 2] = img.data[i + 2] * a + 255 * (1 - a);
    flat[i + 3] = 255;
  }
  const image = encodeRgbaPng({ width: img.width, height: img.height, data: flat });
  const label = LABELS[req.kind];
  let out: { mask: string; found?: boolean };
  switch (req.kind) {
    case "subject":
    case "background":
      out = await ai.run("subject", { image }, label);
      break;
    case "sky":
    case "people":
      out = await ai.run("segment_text", { image, prompt: req.kind === "sky" ? SKY_PROMPT : "person" }, label);
      break;
    case "objects": {
      const [x0, y0, x1, y1] = req.box ?? [0, 0, 1, 1];
      out = await ai.run("segment", { image, boxes: [[x0 * img.width, y0 * img.height, x1 * img.width, y1 * img.height]] }, label);
      break;
    }
  }
  if (out.found === false) return null;
  const gray = await decodeToGray(out.mask, img.width, img.height);
  if (!gray) throw new Error("The AI server returned a mask this browser could not read.");
  if (req.kind === "background") for (let i = 0; i < gray.length; i += 1) gray[i] = 255 - gray[i];
  return gray;
};

/** Camera Raw's view of the AI server: whether masks can be made right now, and how. */
export const cameraRawAi = (ai: AiApi): CameraRawAi => ({
  available: ai.status === "online" && (["subject", "segment_text", "segment"] as const).some((c) => ai.can(c)),
  mask: (req, img) => {
    if (!ai.can(capabilityOf(req.kind))) return Promise.reject(new Error(`No AI model for ${LABELS[req.kind].replace("Camera Raw: ", "")} is installed — see the AI panel.`));
    return cameraRawMask(ai, req, img);
  },
});
