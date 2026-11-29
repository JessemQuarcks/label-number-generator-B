import { useEffect, useRef } from "react";
import type { BlendIfRange } from "../types";
import type { BlendIfHandle } from "../lib/layerStyle";
import { DEFAULT_BLEND_IF_RANGE, moveBlendIfStop } from "../lib/layerStyle";

type Stop = "black" | "white";

const HALF_W = 8;
const HALF_H = 12;

const sameRange = (a: BlendIfRange, b: BlendIfRange) =>
  a.black[0] === b.black[0] && a.black[1] === b.black[1] && a.white[0] === b.white[0] && a.white[1] === b.white[1];

export interface BlendIfSliderProps {
  /** "This Layer" or "Underlying Layer". */
  label: string;
  value: BlendIfRange;
  onChange: (value: BlendIfRange) => void;
  /** The track's right-hand colour: white for grey, or the channel's colour. */
  color?: string;
  disabled?: boolean;
}

/**
 * One Blend If slider, as in Photoshop: a shadows stop and a highlights
 * stop on a 0–255 ramp. Each stop is a triangle made of two halves. Dragging
 * moves the whole stop; Alt-dragging pulls one half away, splitting the stop
 * so the layer fades in (or out) across the gap instead of cutting off.
 * Once split, each half drags on its own; pushed back together they rejoin.
 */
const BlendIfSlider = ({ label, value, onChange, color = "#ffffff", disabled = false }: BlendIfSliderProps) => {
  const track = useRef<HTMLDivElement>(null);
  const latest = useRef(value);
  latest.current = value;
  const change = useRef(onChange);
  change.current = onChange;
  const endDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => endDrag.current?.(), []);

  const startDrag = (e: React.PointerEvent<HTMLButtonElement>, stop: Stop, half: 0 | 1) => {
    if (disabled || e.button > 0) return;
    e.preventDefault();
    e.currentTarget.focus();
    endDrag.current?.();
    const width = track.current?.getBoundingClientRect().width || 255;
    const startX = e.clientX;
    const startValue = value[stop][half];
    const joined = value[stop][0] === value[stop][1];
    // Alt on a whole stop splits it; which half comes away is decided by the
    // direction of the drag, so either side of the triangle can be grabbed.
    const split = !joined || e.altKey;
    let handle: BlendIfHandle | null = joined && e.altKey ? null : `${stop}${half}`;
    const move = (ev: PointerEvent) => {
      const v = Math.round(startValue + ((ev.clientX - startX) / width) * 255);
      if (!handle) {
        if (v === startValue) return;
        handle = `${stop}${v < startValue ? 0 : 1}`;
      }
      const next = moveBlendIfStop(latest.current, handle, v, split);
      if (!sameRange(next, latest.current)) {
        latest.current = next;
        change.current(next);
      }
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      endDrag.current = null;
    };
    endDrag.current = end;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const onKey = (e: React.KeyboardEvent, stop: Stop, half: 0 | 1) => {
    if (disabled) return;
    const dir = e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : 0;
    if (!dir) return;
    // Alt+arrow would otherwise navigate the browser's history.
    e.preventDefault();
    const joined = value[stop][0] === value[stop][1];
    const next = moveBlendIfStop(value, `${stop}${half}`, value[stop][half] + dir * (e.shiftKey ? 10 : 1), !joined || e.altKey);
    if (!sameRange(next, value)) onChange(next);
  };

  const halfButton = (stop: Stop, half: 0 | 1) => {
    const v = value[stop][half];
    const [lo, hi] =
      stop === "black" ? (half === 0 ? [0, value.black[1]] : [value.black[0], value.white[0]]) : half === 0 ? [value.black[1], value.white[1]] : [value.white[0], 255];
    const tone = stop === "black" ? "shadows" : "highlights";
    return (
      <button
        key={`${stop}${half}`}
        type="button"
        role="slider"
        disabled={disabled}
        aria-label={`${label} ${tone}, ${half === 0 ? "left" : "right"} half`}
        aria-orientation="horizontal"
        aria-valuemin={lo}
        aria-valuemax={hi}
        aria-valuenow={v}
        title="Drag to move · Alt-drag to split"
        onPointerDown={(e) => startDrag(e, stop, half)}
        onKeyDown={(e) => onKey(e, stop, half)}
        className="absolute top-0 touch-none bg-[var(--text)] outline-none hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)] disabled:bg-[var(--text-faint)]"
        style={{
          left: `calc(${(v / 255) * 100}% - ${half === 0 ? HALF_W : 0}px)`,
          width: HALF_W,
          height: HALF_H,
          // Two right-angled halves that meet point-up at the value.
          clipPath: half === 0 ? "polygon(100% 0, 100% 100%, 0 100%)" : "polygon(0 0, 100% 100%, 0 100%)",
          cursor: disabled ? "default" : "ew-resize",
        }}
      />
    );
  };

  const readout = ([a, b]: [number, number]) => (a === b ? String(a) : `${a} / ${b}`);
  const changed = !sameRange(value, DEFAULT_BLEND_IF_RANGE);

  return (
    <div role="group" aria-label={label} className={`flex flex-col gap-1 ${disabled ? "opacity-50" : ""}`}>
      <div className="flex items-center justify-between text-[11px]">
        <span className={`font-medium ${changed ? "text-[var(--text)]" : "text-[var(--text-dim)]"}`}>{label}:</span>
        <span className="flex items-center gap-3 tabular-nums text-[var(--text-dim)]">
          <span aria-label={`${label} shadows`}>{readout(value.black)}</span>
          <span aria-label={`${label} highlights`}>{readout(value.white)}</span>
          {changed && !disabled && (
            <button
              type="button"
              title={`Reset ${label.toLowerCase()}`}
              aria-label={`Reset ${label.toLowerCase()}`}
              onClick={() => onChange(DEFAULT_BLEND_IF_RANGE)}
              className="rounded px-1 text-[10px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            >
              ↺
            </button>
          )}
        </span>
      </div>
      {/* Inset by a half-handle so the stops at 0 and 255 stay inside. */}
      <div style={{ padding: `0 ${HALF_W}px` }}>
        <div
          ref={track}
          aria-hidden="true"
          className="h-3.5 rounded-[2px] border border-[var(--border-strong)]"
          style={{ backgroundImage: `linear-gradient(to right, #000000, ${color})` }}
        />
        <div className="relative" style={{ height: HALF_H }}>
          {halfButton("black", 0)}
          {halfButton("black", 1)}
          {halfButton("white", 0)}
          {halfButton("white", 1)}
        </div>
      </div>
    </div>
  );
};

export default BlendIfSlider;
