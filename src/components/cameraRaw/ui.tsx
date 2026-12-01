/**
 * Camera Raw workspace: the small controls its panels are built from — a
 * slider with a coloured track and a typed value, a two-thumb range, a
 * collapsible panel with its changed dot, reset and hold-to-hide eye.
 */
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { clamp, toStep } from "./util";

export const Hint = ({ children }: { children: ReactNode }) => <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">{children}</p>;

export const Check = ({ label, checked, onChange, title, disabled }: { label: string; checked: boolean; onChange: (on: boolean) => void; title?: string; disabled?: boolean }) => (
  <label className={`flex items-center gap-2 text-[11px] text-[var(--text-dim)] ${disabled ? "opacity-50" : ""}`} title={title}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

/** A titled group of controls (also a landmark for the sliders inside, so "Detail" under Sharpening and under Noise Reduction can be told apart). */
export const Group = ({ label, children, hideLabel = false }: { label: string; children: ReactNode; hideLabel?: boolean }) => (
  <div role="group" aria-label={label} className="flex flex-col gap-2.5">
    {!hideLabel && <h4 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-faint)]">{label}</h4>}
    {children}
  </div>
);

const fmt = (v: number, step: number) => {
  const d = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const s = v.toFixed(d);
  return v > 0 && !s.startsWith("+") ? s : s === "-0" || s === "-0.0" || s === "-0.00" ? (0).toFixed(d) : s;
};

export interface CRSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Double-click the label (or the ↺) to go back to this. */
  resetTo?: number;
  onChange: (v: number) => void;
  /** A CSS gradient drawn under the slider (Temperature, the colour bands…). */
  track?: string;
  suffix?: string;
  /** Show + for positive values (signed sliders). */
  signed?: boolean;
  /** Told when a drag on the slider starts and ends. */
  onActive?: (on: boolean) => void;
  disabled?: boolean;
}

/** A Camera Raw slider: label, typed value, and a range with an optional coloured track. */
export const CRSlider = ({ label, value, min, max, step = 1, resetTo, onChange, track, suffix, signed, onActive, disabled }: CRSliderProps) => {
  const id = useId();
  const changed = resetTo !== undefined && value !== resetTo;
  const shown = `${signed && value > 0 ? "+" : ""}${fmt(value, step)}`;
  const [text, setText] = useState<string | null>(null);
  const set = (v: number) => onChange(clamp(toStep(v, step), min, max));
  const commit = () => {
    if (text === null) return;
    const v = parseFloat(text.replace(/[^\d.+-]/g, ""));
    if (Number.isFinite(v)) set(v);
    setText(null);
  };
  return (
    <div className={`flex flex-col gap-0.5 ${disabled ? "opacity-50" : ""}`}>
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor={id}
          className={`select-none text-[11px] ${changed ? "text-[var(--text)]" : "text-[var(--text-dim)]"}`}
          title={resetTo !== undefined ? "Double-click to reset" : undefined}
          onDoubleClick={() => resetTo !== undefined && onChange(resetTo)}
        >
          {label}
        </label>
        <span className="flex items-center gap-0.5">
          {changed && (
            <button
              type="button"
              title={`Reset ${label}`}
              aria-label={`Reset ${label.toLowerCase()}`}
              onClick={() => onChange(resetTo as number)}
              className="rounded px-1 text-[10px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            >
              ↺
            </button>
          )}
          <input
            type="text"
            inputMode="decimal"
            aria-label={`${label} value`}
            disabled={disabled}
            value={text ?? `${shown}${suffix ?? ""}`}
            onFocus={(e) => {
              setText(shown);
              requestAnimationFrame(() => e.target.select());
            }}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                commit();
                (e.target as HTMLInputElement).blur();
              } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                const k = (e.shiftKey ? 10 : 1) * step * (e.key === "ArrowUp" ? 1 : -1);
                set(value + k);
                setText(null);
              }
            }}
            className="w-12 rounded border border-transparent bg-transparent px-1 text-right text-[11px] tabular-nums text-[var(--text-dim)] outline-none hover:border-[var(--border)] focus:border-[var(--accent)] focus:text-[var(--text)]"
          />
        </span>
      </div>
      <div className="relative">
        {track && <div aria-hidden="true" className="pointer-events-none absolute inset-x-[6px] top-[6.5px] h-[3px] rounded-full" style={{ background: track }} />}
        <input
          id={id}
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => set(Number(e.target.value))}
          onPointerDown={() => onActive?.(true)}
          onPointerUp={() => onActive?.(false)}
          onDoubleClick={() => resetTo !== undefined && onChange(resetTo)}
          className="range-input relative w-full"
          style={track ? { background: "transparent" } : undefined}
        />
      </div>
    </div>
  );
};

/** Two thumbs on one track (Defringe hue ranges, Lens Blur's focal range, Luminance Range). Arrow keys move the focused thumb. */
export const DualRange = ({
  label,
  value,
  min = 0,
  max = 100,
  minGap = 0,
  onChange,
  track,
  resetTo,
}: {
  label: string;
  value: [number, number];
  min?: number;
  max?: number;
  minGap?: number;
  onChange: (v: [number, number]) => void;
  track?: string;
  resetTo?: [number, number];
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<0 | 1 | null>(null);
  const [lo, hi] = value;
  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  const setThumb = (i: 0 | 1, v: number) => {
    const r = Math.round(clamp(v, min, max));
    onChange(i === 0 ? [Math.min(r, hi - minGap), hi] : [lo, Math.max(r, lo + minGap)]);
  };
  const fromPointer = (e: React.PointerEvent) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return null;
    return min + ((e.clientX - box.left) / box.width) * (max - min);
  };
  const key = (i: 0 | 1) => (e: React.KeyboardEvent) => {
    const v = i === 0 ? lo : hi;
    const big = (max - min) / 10;
    const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : e.key === "PageUp" ? big : e.key === "PageDown" ? -big : null;
    if (e.key === "Home") setThumb(i, min);
    else if (e.key === "End") setThumb(i, max);
    else if (step !== null) setThumb(i, v + step * (e.shiftKey ? 10 : 1));
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const thumb = (i: 0 | 1) => (
    <div
      role="slider"
      tabIndex={0}
      aria-label={`${label} ${i === 0 ? "low" : "high"}`}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={i === 0 ? lo : hi}
      data-own-keys=""
      onKeyDown={key(i)}
      onPointerDown={(e) => {
        e.stopPropagation();
        drag.current = i;
        (e.currentTarget.parentElement as HTMLElement | null)?.setPointerCapture?.(e.pointerId);
      }}
      className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border-2 border-[var(--surface)] bg-[var(--accent)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-soft)]"
      style={{ left: `${pct(i === 0 ? lo : hi)}%` }}
    />
  );
  return (
    <div className="flex flex-col gap-1" role="group" aria-label={label}>
      <div className="flex items-center justify-between">
        <span className="select-none text-[11px] text-[var(--text-dim)]" onDoubleClick={() => resetTo && onChange(resetTo)} title={resetTo ? "Double-click to reset" : undefined}>
          {label}
        </span>
        <span className="text-[11px] tabular-nums text-[var(--text-dim)]">
          {lo} / {hi}
        </span>
      </div>
      <div
        ref={ref}
        className="relative h-4 touch-none"
        onPointerDown={(e) => {
          const v = fromPointer(e);
          if (v === null) return;
          drag.current = Math.abs(v - lo) <= Math.abs(v - hi) ? 0 : 1;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setThumb(drag.current, v);
        }}
        onPointerMove={(e) => {
          if (drag.current === null) return;
          const v = fromPointer(e);
          if (v !== null) setThumb(drag.current, v);
        }}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <div className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full" style={{ background: track ?? "var(--surface-3)" }} />
        <div className="absolute top-1/2 h-[3px] -translate-y-1/2 bg-[var(--accent)] opacity-70" style={{ left: `${pct(lo)}%`, width: `${pct(hi) - pct(lo)}%` }} />
        {thumb(0)}
        {thumb(1)}
      </div>
    </div>
  );
};

/**
 * An Edit panel: a header that folds it, a dot when it has been changed, an
 * eye to see the picture without it while held, and a reset.
 */
export const Panel = ({
  title,
  open,
  onToggle,
  changed,
  onReset,
  onHold,
  children,
  actions,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  changed?: boolean;
  onReset?: () => void;
  onHold?: (held: boolean) => void;
  children: ReactNode;
  actions?: ReactNode;
}) => (
  <section aria-label={title} className="border-b border-[var(--border)]">
    <header className="flex items-center gap-1 px-3 py-1.5">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex flex-1 items-center gap-1.5 py-0.5 text-left text-[11.5px] font-semibold text-[var(--text)]">
        <span aria-hidden="true" className={`inline-block text-[var(--text-faint)] transition-transform ${open ? "rotate-90" : ""}`}>
          ›
        </span>
        {title}
        {changed && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" title="Changed" aria-hidden="true" />}
      </button>
      {actions}
      {onHold && (
        <button
          type="button"
          title={`Hold to see the picture without ${title}`}
          aria-label={`Hold to hide ${title}`}
          onPointerDown={(e) => {
            e.preventDefault();
            onHold(true);
            const off = () => {
              onHold(false);
              window.removeEventListener("pointerup", off);
              window.removeEventListener("pointercancel", off);
            };
            window.addEventListener("pointerup", off);
            window.addEventListener("pointercancel", off);
          }}
          onKeyDown={(e) => (e.key === " " || e.key === "Enter") && onHold(true)}
          onKeyUp={() => onHold(false)}
          onBlur={() => onHold(false)}
          className={`rounded px-1 text-[12px] leading-none hover:bg-[var(--surface-3)] ${changed ? "text-[var(--text-dim)]" : "text-[var(--text-faint)] opacity-50"}`}
        >
          <EyeIcon />
        </button>
      )}
      {onReset && (
        <button
          type="button"
          title={`Reset ${title} to its defaults`}
          aria-label={`Reset ${title}`}
          disabled={!changed}
          onClick={onReset}
          className="rounded px-1 text-[11px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:opacity-30"
        >
          ↺
        </button>
      )}
    </header>
    {open && <div className="flex flex-col gap-3 px-3 pb-3 pt-1">{children}</div>}
  </section>
);

export const EyeIcon = ({ off = false }: { off?: boolean }) => (
  <svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true">
    <path d="M1 5c1.6-2.6 3.6-4 6-4s4.4 1.4 6 4c-1.6 2.6-3.6 4-6 4S2.6 7.6 1 5Z" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <circle cx="7" cy="5" r="1.8" fill="currentColor" />
    {off && <path d="M2 9 12 1" stroke="currentColor" strokeWidth="1.3" />}
  </svg>
);

/** A small toggle button (eyedroppers, Targeted Adjustment, the tools in panels). */
export const PickButton = ({ label, pressed, onClick, children, disabled, title }: { label: string; pressed: boolean; onClick: () => void; children?: ReactNode; disabled?: boolean; title?: string }) => (
  <button
    type="button"
    aria-pressed={pressed}
    aria-label={label}
    title={title ?? label}
    disabled={disabled}
    onClick={onClick}
    className={`inline-flex h-7 min-w-7 items-center justify-center gap-1 rounded-[5px] border px-1.5 text-[11px] transition-colors disabled:opacity-35 ${
      pressed ? "border-transparent bg-[var(--accent)] text-[var(--accent-text)]" : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-dim)] hover:text-[var(--text)]"
    }`}
  >
    {children ?? label}
  </button>
);

export const DropperIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M11 1.5 14.5 5l-2 2-1-1L5 12.5 2 14l1.5-3L10 4.5l-1-1 2-2Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
);

export const TatIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
    <circle cx="8" cy="8" r="3" fill="none" stroke="currentColor" strokeWidth="1.3" />
    <path d="M8 1v3M8 12v3M1 8h3M12 8h3" stroke="currentColor" strokeWidth="1.3" />
  </svg>
);

/** Hue × saturation picker (a mask's Color swatch). */
export const HueSatPicker = ({ label, hue, saturation, onChange }: { label: string; hue: number; saturation: number; onChange: (hue: number, saturation: number) => void }) => {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const at = (e: React.PointerEvent) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) return;
    onChange(Math.round(clamp(((e.clientX - box.left) / box.width) * 359, 0, 359)), Math.round(clamp((1 - (e.clientY - box.top) / box.height) * 100, 0, 100)));
  };
  return (
    <div
      ref={ref}
      role="application"
      aria-label={label}
      className="relative h-16 w-full cursor-crosshair touch-none rounded border border-[var(--border)]"
      style={{ background: "linear-gradient(to top, #808080, transparent), linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
      onPointerDown={(e) => {
        dragging.current = true;
        e.currentTarget.setPointerCapture?.(e.pointerId);
        at(e);
      }}
      onPointerMove={(e) => dragging.current && at(e)}
      onPointerUp={() => (dragging.current = false)}
    >
      <span
        className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
        style={{ left: `${(hue / 359) * 100}%`, top: `${100 - saturation}%` }}
      />
    </div>
  );
};
