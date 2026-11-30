/** Rows shared by the Layer Style dialog's pages. */
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { BlendMode, ContourKind } from "../types";
import type { StyleKey, StyleOf } from "../lib/layerStyle";
import { CONTOURS, contourValue, defaultStyle, EFFECT_BLEND_MODES } from "../lib/layerStyle";
import { preferredStyle, saveStyleDefault } from "../lib/styleDefaults";
import { PX_PER_MM } from "../lib/units";
import { Button, inputClass } from "./controls";


export const Fieldset = ({ legend, children }: { legend: string; children: ReactNode }) => (
  <fieldset className="flex flex-col gap-2.5 rounded-[var(--radius)] border border-[var(--border)] px-3 pb-3 pt-2">
    <legend className="px-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{legend}</legend>
    {children}
  </fieldset>
);

export const rowLabel = "w-[5.5rem] shrink-0 text-[11px] font-medium text-[var(--text-dim)]";

/** A labelled row: a slider with an exact number box beside it. */
export const Amount = ({
  label,
  shown = label,
  value,
  min,
  max,
  suffix,
  onChange,
}: {
  /** The accessible name. */
  label: string;
  /** The text on screen, when shorter than the name. */
  shown?: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  onChange: (value: number) => void;
}) => {
  const id = useId();
  const [text, setText] = useState<string | null>(null);
  const set = (raw: number) => Number.isFinite(raw) && onChange(Math.round(Math.min(Math.max(raw, min), max)));
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className={rowLabel}>
        {shown}
      </label>
      <input
        id={id}
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(e) => set(Number(e.target.value))}
        className="h-4 min-w-0 flex-1 basis-0 accent-[var(--accent)]"
      />
      <input
        type="number"
        aria-label={`${label} value`}
        min={min}
        max={max}
        step={1}
        // While typing, show what was typed; otherwise the real value.
        value={text ?? String(value)}
        onChange={(e) => {
          setText(e.target.value);
          if (e.target.value.trim() !== "") set(Number(e.target.value));
        }}
        onBlur={() => setText(null)}
        className="w-14 shrink-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-right text-[11.5px] tabular-nums text-[var(--text)] outline-none focus:border-[var(--accent)]"
      />
      <span className="w-5 text-[11px] text-[var(--text-faint)]">{suffix}</span>
    </div>
  );
};

/** An Amount for a size stored in mm and edited in pixels (96 to the inch). */
export const PxAmount = ({ mm, onChange, ...rest }: { label: string; shown?: string; mm: number; min: number; max: number; onChange: (mm: number) => void }) => (
  <Amount {...rest} value={Math.round(mm * PX_PER_MM)} suffix="px" onChange={(px) => onChange(px / PX_PER_MM)} />
);

export const Check = ({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (checked: boolean) => void; title?: string }) => (
  <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text)]" title={title}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

const FX_MODES = EFFECT_BLEND_MODES.map((m) => ({ label: m.label, value: m.mode }));

/** A labelled select row. */
export const Choice = <T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { label: string; value: T }[];
  onChange: (value: T) => void;
}) => {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className={rowLabel}>
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as T)} className={`${inputClass} min-w-0 flex-1 cursor-pointer py-1`}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
};

/** A blend mode row, with the modes an effect can use. */
export const ModeChoice = ({ label = "Blend mode", value, onChange }: { label?: string; value: BlendMode; onChange: (mode: BlendMode) => void }) => (
  <Choice label={label} value={value} options={FX_MODES} onChange={onChange} />
);

/** A colour swatch that opens the picker. */
export const Swatch = ({ label, value, onChange }: { label: string; value: string; onChange: (color: string) => void }) => (
  <input
    type="color"
    aria-label={label}
    title={label}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className="h-7 w-9 shrink-0 cursor-pointer rounded-[4px] border border-[var(--border-strong)] bg-transparent p-0.5"
  />
);

/** Blend mode, with the effect's colour beside it, as in Photoshop. */
export const ModeAndColor = ({
  mode,
  color,
  colorLabel,
  onMode,
  onColor,
}: {
  mode: BlendMode;
  color: string;
  colorLabel: string;
  onMode: (mode: BlendMode) => void;
  onColor: (color: string) => void;
}) => {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className={rowLabel}>
        Blend mode
      </label>
      <select id={id} value={mode} onChange={(e) => onMode(e.target.value as BlendMode)} className={`${inputClass} min-w-0 flex-1 cursor-pointer py-1`}>
        {FX_MODES.map((m) => (
          <option key={m.value} value={m.value}>
            {m.label}
          </option>
        ))}
      </select>
      <Swatch label={colorLabel} value={color} onChange={onColor} />
    </div>
  );
};

/** A direction on a dial: drag, or use the arrow keys. */
export const AngleDial = ({ angle, onChange, label = "Light direction" }: { angle: number; onChange: (angle: number) => void; label?: string }) => {
  const ref = useRef<HTMLDivElement>(null);
  const pick = (clientX: number, clientY: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const dx = clientX - (box.left + box.width / 2);
    // Up is positive, as Photoshop measures the angle. (Not -dy: a -0 would turn 180° into -180°.)
    const up = box.top + box.height / 2 - clientY;
    if (dx || up) onChange(Math.round((Math.atan2(up, dx) * 180) / Math.PI));
  };
  const start = (e: React.PointerEvent) => {
    if (e.button > 0) return;
    e.preventDefault();
    ref.current?.focus();
    pick(e.clientX, e.clientY);
    const move = (ev: PointerEvent) => pick(ev.clientX, ev.clientY);
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  const rad = (angle * Math.PI) / 180;
  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={-180}
      aria-valuemax={180}
      aria-valuenow={angle}
      aria-valuetext={`${angle}°`}
      title="Drag to point the light"
      onPointerDown={start}
      onKeyDown={(e) => {
        const step = e.key === "ArrowLeft" || e.key === "ArrowUp" ? 1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = angle + step * (e.shiftKey ? 10 : 1);
        onChange(next > 180 ? next - 360 : next < -180 ? next + 360 : next);
      }}
      className="relative h-11 w-11 shrink-0 cursor-crosshair touch-none rounded-full border border-[var(--border-strong)] bg-[var(--surface-2)] outline-none focus-visible:border-[var(--accent)]"
    >
      <svg viewBox="-22 -22 44 44" className="absolute inset-0" aria-hidden="true">
        <line x1="0" y1="0" x2={Math.cos(rad) * 17} y2={-Math.sin(rad) * 17} stroke="var(--text)" strokeWidth="1.5" strokeLinecap="round" />
        <circle cx={Math.cos(rad) * 17} cy={-Math.sin(rad) * 17} r="2.5" fill="var(--accent)" />
      </svg>
    </div>
  );
};

/** A contour drawn as its curve. */
const ContourThumb = ({ kind }: { kind: ContourKind }) => {
  const pts: string[] = [];
  for (let i = 0; i <= 48; i++) pts.push(`${(i / 48) * 24},${24 - contourValue(kind, i / 48) * 24}`);
  return (
    <svg viewBox="-1 -1 26 26" width="26" height="26" aria-hidden="true">
      <polygon points={`0,24 ${pts.join(" ")} 24,24`} fill="currentColor" opacity="0.35" />
      <polyline points={pts.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
};

/** The twelve preset contours as a grid of curves, with Anti-aliased beneath. */
export const ContourPicker = ({
  label,
  value,
  onChange,
  antiAliased,
  onAntiAliased,
}: {
  label: string;
  value: ContourKind;
  onChange: (kind: ContourKind) => void;
  antiAliased: boolean;
  onAntiAliased: (antiAliased: boolean) => void;
}) => {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <span id={id} className={`${rowLabel} pt-1.5`}>
        {label}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div role="radiogroup" aria-labelledby={id} className="grid grid-cols-6 gap-1">
          {CONTOURS.map((c) => {
            const on = value === c.kind;
            return (
              <button
                key={c.kind}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={c.label}
                title={c.label}
                onClick={() => onChange(c.kind)}
                className={`flex items-center justify-center rounded-[4px] border py-0.5 ${
                  on
                    ? "border-[var(--accent)] bg-[var(--surface-3)] text-[var(--accent)]"
                    : "border-[var(--border)] text-[var(--text-dim)] hover:border-[var(--border-strong)] hover:text-[var(--text)]"
                }`}
              >
                <ContourThumb kind={c.kind} />
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[11px] text-[var(--text-faint)]">{CONTOURS.find((c) => c.kind === value)?.label}</span>
          <Check label="Anti-aliased" title="Smooths the hard edges a stepped contour makes" checked={antiAliased} onChange={onAntiAliased} />
        </div>
      </div>
    </div>
  );
};

/**
 * Make Default, Reset to Default and Factory settings for one style, with a
 * line saying what happened. `note` is owned by the page so that editing a
 * setting can clear it.
 */
export const StyleDefaults = <K extends Exclude<StyleKey, "stroke">>({
  styleKey,
  name,
  value,
  onChange,
  note,
  onNote,
}: {
  styleKey: K;
  /** The style's name, for the tooltips. */
  name: string;
  value: StyleOf<K>;
  onChange: (value: StyleOf<K>) => void;
  note: string;
  onNote: (note: string) => void;
}) => (
  <div className="flex flex-wrap items-center gap-2">
    <Button
      title={`Start every new ${name} from these settings`}
      onClick={() => onNote(saveStyleDefault(styleKey, value) ? "Saved as the default." : "Could not save the default in this browser.")}
    >
      Make Default
    </Button>
    <Button
      title="Put these settings back to the default"
      onClick={() => {
        onChange({ ...preferredStyle(styleKey), enabled: value.enabled });
        onNote("Reset to the default.");
      }}
    >
      Reset to Default
    </Button>
    <button
      type="button"
      title="Forget your saved default and go back to the built-in settings"
      className="text-[11px] text-[var(--text-faint)] underline-offset-2 hover:text-[var(--text)] hover:underline"
      onClick={() => {
        saveStyleDefault(styleKey, defaultStyle(styleKey));
        onChange({ ...defaultStyle(styleKey), enabled: value.enabled });
        onNote("Back to the built-in settings.");
      }}
    >
      Factory settings
    </button>
    <span role="status" className="text-[11px] text-[var(--text-faint)]">
      {note}
    </span>
  </div>
);
