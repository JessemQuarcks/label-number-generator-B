/**
 * Camera Raw ▸ Color Grading: a colour wheel. Drag the puck — its angle is
 * the hue, its distance from the centre the saturation. Hold Shift to keep
 * the hue and change only the saturation. Arrow keys nudge it.
 */
import { useRef } from "react";
import { clamp, DEG, hsl, RAD } from "./util";

export const ColorWheel = ({
  label,
  hue,
  saturation,
  size = 150,
  onChange,
}: {
  label: string;
  hue: number;
  saturation: number;
  size?: number;
  /** "step" starts an undo step; "live" continues it. */
  onChange: (hue: number, saturation: number, mode: "step" | "live") => void;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ hue: number } | null>(null);
  const R = size / 2;
  const at = (e: React.PointerEvent, mode: "step" | "live") => {
    const box = ref.current?.getBoundingClientRect();
    const w = box && box.width > 0 ? box.width : size;
    const left = box && box.width > 0 ? box.left : 0;
    const top = box && box.width > 0 ? box.top : 0;
    const dx = e.clientX - left - w / 2;
    const dy = e.clientY - top - w / 2;
    const s = Math.round(clamp((Math.hypot(dx, dy) / (w / 2)) * 100, 0, 100));
    let h = Math.round(((Math.atan2(-dy, dx) * DEG) % 360 + 360) % 360) % 360;
    if (e.shiftKey && drag.current) h = drag.current.hue;
    onChange(h, s, mode);
  };
  // Hue 0° (red) to the right, anticlockwise, as Camera Raw draws it.
  const px = R + Math.cos(hue * RAD) * (saturation / 100) * R;
  const py = R - Math.sin(hue * RAD) * (saturation / 100) * R;
  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      data-own-keys=""
      aria-label={`${label} color wheel`}
      aria-valuenow={saturation}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={`Hue ${hue}°, saturation ${saturation}`}
      className="relative shrink-0 cursor-crosshair touch-none self-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
      style={{
        width: size,
        height: size,
        background: "radial-gradient(circle closest-side, #8a8a8a, rgba(138,138,138,0) 100%), conic-gradient(from 90deg, #f00, #f0f, #00f, #0ff, #0f0, #ff0, #f00)",
      }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture?.(e.pointerId);
        drag.current = { hue };
        at(e, "step");
      }}
      onPointerMove={(e) => drag.current && at(e, "live")}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => onChange(0, 0, "step")}
      onKeyDown={(e) => {
        const k = e.shiftKey ? 10 : 1;
        if (e.key === "ArrowLeft") onChange((hue + k) % 360, saturation, "step");
        else if (e.key === "ArrowRight") onChange((hue - k + 360) % 360, saturation, "step");
        else if (e.key === "ArrowUp") onChange(hue, clamp(saturation + k, 0, 100), "step");
        else if (e.key === "ArrowDown") onChange(hue, clamp(saturation - k, 0, 100), "step");
        else return;
        e.preventDefault();
      }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,.6)]"
        style={{ left: px, top: py, background: hsl(hue, saturation, 50) }}
      />
    </div>
  );
};
