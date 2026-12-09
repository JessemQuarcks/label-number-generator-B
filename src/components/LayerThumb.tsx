import { memo, useDeferredValue, useMemo } from "react";
import type { LabelDesign, LabelElement, LayerColorTag } from "../types";
import type { ThumbBackground } from "../lib/workspace";
import { colorTagHex, thumbBackdrop } from "../lib/layerPanel";
import { isAdjustmentLayer } from "../lib/adjustments";
import { PX_PER_MM } from "../lib/units";
import Label from "./Label";
import { Icon } from "./icons";
import type { IconName } from "./icons";

/**
 * The parts of a design a single layer needs in order to draw (smart object
 * contents, uploaded fonts, the global light…) with no layers of its own.
 * Built once per design rather than per edit, so thumbnails only redraw when
 * their own layer changes.
 */
export type ThumbBase = LabelDesign;

/** The box a rotated layer occupies, mm. */
const rotatedBox = (el: LabelElement) => {
  const a = ((el.rotation || 0) * Math.PI) / 180;
  const cos = Math.abs(Math.cos(a));
  const sin = Math.abs(Math.sin(a));
  return { width: el.width * cos + el.height * sin, height: el.width * sin + el.height * cos };
};

/**
 * One layer on its own, as the label would draw it — pixels, text, shape or
 * smart object contents — without its mask, opacity, blend mode or styles
 * (those have their own marks on the row), scaled to fit the thumbnail.
 */
const LayerThumb = memo(function LayerThumb({
  element: liveElement,
  base: liveBase,
  size,
  content,
  background,
  customColor,
  number,
  icon,
  tag,
}: {
  element: LabelElement;
  base: ThumbBase;
  /** Edge of the square thumbnail, px. */
  size: number;
  content: "layer" | "document";
  background: ThumbBackground;
  customColor: string;
  /** The serial number shown by number layers. */
  number: number;
  /** Shown instead of a picture for layers with nothing of their own to draw. */
  icon: IconName;
  tag?: LayerColorTag;
}) {
  // Thumbnails follow an edit a beat behind it, so dragging a layer or typing
  // in a field is never held up by redrawing them.
  const element = useDeferredValue(liveElement);
  const base = useDeferredValue(liveBase);
  // An adjustment only changes what is beneath it: alone, it draws nothing.
  const drawable = !isAdjustmentLayer(element);

  const design = useMemo<LabelDesign | null>(() => {
    if (!drawable) return null;
    const bare = { ...element, visible: true } as LabelElement;
    delete bare.groupId;
    delete bare.opacity;
    delete bare.mask;
    delete bare.layerStyle;
    if (content === "document") return { ...base, elements: [bare] };
    const box = rotatedBox(element);
    const width = Math.max(box.width, 0.01);
    const height = Math.max(box.height, 0.01);
    return {
      ...base,
      width,
      height,
      elements: [{ ...bare, x: (width - element.width) / 2, y: (height - element.height) / 2 } as LabelElement],
    };
  }, [element, base, content, drawable]);

  const backdrop = thumbBackdrop(background, customColor);
  const inner = size - 2;
  const scale = design ? Math.min(inner / (design.width * PX_PER_MM), inner / (design.height * PX_PER_MM)) : 1;
  const color = colorTagHex(tag);

  // Just the layer: the backdrop fills the thumbnail. The whole label: the
  // backdrop is the label's own area, so its edges show where the layer sits.
  const whole = content === "document";
  return (
    <span
      aria-hidden="true"
      data-layer-thumb={element.id}
      className={`pointer-events-none relative flex shrink-0 items-center justify-center overflow-hidden rounded-[3px] border ${
        color ? "" : "border-[var(--border-strong)]"
      } ${design && !whole ? backdrop.className : "bg-[var(--surface-3)] text-[var(--text-dim)]"}`}
      style={{ width: size, height: size, ...(design && !whole ? backdrop.style : {}), ...(color ? { borderColor: color } : {}) }}
    >
      {design ? (
        <span className={`block ${whole ? backdrop.className : ""}`} style={whole ? backdrop.style : undefined}>
          <Label design={design} number={number} scale={scale} />
        </span>
      ) : (
        <Icon name={icon} size={Math.min(18, size - 8)} />
      )}
      {element.type === "smart" && size >= 24 && (
        // Photoshop marks a smart object in the corner of its thumbnail.
        <span className="absolute bottom-0 right-0 flex h-[11px] w-[11px] items-center justify-center rounded-tl-[3px] bg-[var(--surface)] text-[var(--text)]">
          <Icon name="smart" size={9} />
        </span>
      )}
    </span>
  );
});

export default LayerThumb;
