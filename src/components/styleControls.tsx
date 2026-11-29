/** Rows shared by the Layer Style dialog's pages. */
import { useId, useState } from "react";
import type { ReactNode } from "react";
import type { BlendMode } from "../types";
import { EFFECT_BLEND_MODES } from "../lib/layerStyle";
import { inputClass } from "./controls";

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
