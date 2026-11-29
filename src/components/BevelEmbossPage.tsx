import { useId, useRef, useState } from "react";
import type { BevelKind, BevelStyle, BlendMode, ContourKind, GlobalLight } from "../types";
import { CONTOURS, contourValue, defaultStyle, EFFECT_BLEND_MODES } from "../lib/layerStyle";
import { preferredStyle, saveStyleDefault } from "../lib/styleDefaults";
import { PX_PER_MM } from "../lib/units";
import { Button, inputClass } from "./controls";
import { Amount, Check, Fieldset, rowLabel } from "./styleControls";

const STYLES: { label: string; value: BevelKind }[] = [
  { label: "Inner Bevel", value: "inner" },
  { label: "Outer Bevel", value: "outer" },
  { label: "Emboss", value: "emboss" },
  { label: "Pillow Emboss", value: "pillow" },
];

/** Sizes are stored in mm and edited in pixels (96 to the inch). */
const toPx = (mm: number) => Math.round(mm * PX_PER_MM);
const toMm = (px: number) => px / PX_PER_MM;

/** The light's direction on a dial: drag, or use the arrow keys. */
const AngleDial = ({ angle, onChange }: { angle: number; onChange: (angle: number) => void }) => {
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
      aria-label="Light direction"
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

const FX_MODES = EFFECT_BLEND_MODES.map((m) => ({ label: m.label, value: m.mode }));

/** Mode, colour and opacity for the highlight or the shadow. */
const Tone = ({
  name,
  mode,
  color,
  opacity,
  onMode,
  onColor,
  onOpacity,
}: {
  name: "Highlight" | "Shadow";
  mode: BlendMode;
  color: string;
  opacity: number;
  onMode: (mode: BlendMode) => void;
  onColor: (color: string) => void;
  onOpacity: (opacity: number) => void;
}) => {
  const id = useId();
  return (
    <>
      <div className="flex items-center gap-2">
        <label htmlFor={id} className={rowLabel}>
          {name} mode
        </label>
        <select id={id} value={mode} onChange={(e) => onMode(e.target.value as BlendMode)} className={`${inputClass} min-w-0 flex-1 cursor-pointer py-1`}>
          {FX_MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </select>
        <input
          type="color"
          aria-label={`${name} colour`}
          title={`${name} colour`}
          value={color}
          onChange={(e) => onColor(e.target.value)}
          className="h-7 w-9 shrink-0 cursor-pointer rounded-[4px] border border-[var(--border-strong)] bg-transparent p-0.5"
        />
      </div>
      <Amount label={`${name} opacity`} shown="Opacity" value={opacity} min={0} max={100} suffix="%" onChange={onOpacity} />
    </>
  );
};

export interface BevelEmbossPageProps {
  bevel: BevelStyle;
  onChange: (bevel: BevelStyle) => void;
  globalLight: GlobalLight;
  onGlobalLight: (light: GlobalLight) => void;
}

/** The Bevel & Emboss page of the Layer Style dialog. */
const BevelEmbossPage = ({ bevel, onChange, globalLight, onGlobalLight }: BevelEmbossPageProps) => {
  const [note, setNote] = useState("");
  const styleId = useId();
  const set = (patch: Partial<BevelStyle>) => {
    setNote("");
    onChange({ ...bevel, ...patch });
  };
  // With global light on, the angle and altitude shown (and edited) are the design's.
  const light = bevel.useGlobalLight ? globalLight : { angle: bevel.angle, altitude: bevel.altitude };
  const setLight = (patch: Partial<GlobalLight>) => {
    setNote("");
    if (bevel.useGlobalLight) onGlobalLight({ ...globalLight, ...patch });
    else onChange({ ...bevel, ...patch });
  };

  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Structure">
        <div className="flex items-center gap-2">
          <label htmlFor={styleId} className={rowLabel}>
            Style
          </label>
          <select id={styleId} value={bevel.style} onChange={(e) => set({ style: e.target.value as BevelKind })} className={`${inputClass} min-w-0 flex-1 cursor-pointer py-1`}>
            {STYLES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
        <Amount label="Depth" value={bevel.depth} min={1} max={1000} suffix="%" onChange={(depth) => set({ depth })} />
        <div className="flex items-center gap-2">
          <span id={`${styleId}-dir`} className={rowLabel}>
            Direction
          </span>
          <div role="radiogroup" aria-labelledby={`${styleId}-dir`} className="flex items-center gap-4">
            {(["up", "down"] as const).map((d) => (
              <label key={d} className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text)]">
                <input type="radio" name={`${styleId}-dir`} checked={bevel.direction === d} onChange={() => set({ direction: d })} />
                {d === "up" ? "Up" : "Down"}
              </label>
            ))}
          </div>
        </div>
        <Amount label="Size" value={toPx(bevel.size)} min={0} max={250} suffix="px" onChange={(v) => set({ size: toMm(v) })} />
        <Amount label="Soften" value={toPx(bevel.soften)} min={0} max={16} suffix="px" onChange={(v) => set({ soften: toMm(v) })} />
      </Fieldset>

      <Fieldset legend="Shading">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-2.5">
            <Amount label="Angle" value={light.angle} min={-180} max={180} suffix="°" onChange={(angle) => setLight({ angle })} />
            <Amount label="Altitude" value={light.altitude} min={0} max={90} suffix="°" onChange={(altitude) => setLight({ altitude })} />
          </div>
          <AngleDial angle={light.angle} onChange={(angle) => setLight({ angle })} />
        </div>
        <div className="flex flex-col gap-1 pl-[6rem]">
          <Check
            label="Use Global Light"
            checked={bevel.useGlobalLight}
            // Switching it off keeps the light where it was, now as this layer's own.
            onChange={(useGlobalLight) => set(useGlobalLight ? { useGlobalLight } : { useGlobalLight, angle: globalLight.angle, altitude: globalLight.altitude })}
          />
          {bevel.useGlobalLight && (
            <span className="text-[11px] leading-snug text-[var(--text-faint)]">
              This angle and altitude are shared by every layer in the design that uses global light.
            </span>
          )}
        </div>

        <div className="flex items-start gap-2">
          <span id={`${styleId}-contour`} className={`${rowLabel} pt-1.5`}>
            Gloss contour
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div role="radiogroup" aria-labelledby={`${styleId}-contour`} className="grid grid-cols-6 gap-1">
              {CONTOURS.map((c) => {
                const on = bevel.glossContour === c.kind;
                return (
                  <button
                    key={c.kind}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    aria-label={c.label}
                    title={c.label}
                    onClick={() => set({ glossContour: c.kind })}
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
              <span className="truncate text-[11px] text-[var(--text-faint)]">{CONTOURS.find((c) => c.kind === bevel.glossContour)?.label}</span>
              <Check
                label="Anti-aliased"
                title="Smooths the hard edges a stepped contour makes"
                checked={bevel.antiAliased}
                onChange={(antiAliased) => set({ antiAliased })}
              />
            </div>
          </div>
        </div>
        <Amount label="Range" value={bevel.range} min={1} max={100} suffix="%" onChange={(range) => set({ range })} />

        <Tone
          name="Highlight"
          mode={bevel.highlightMode}
          color={bevel.highlightColor}
          opacity={bevel.highlightOpacity}
          onMode={(highlightMode) => set({ highlightMode })}
          onColor={(highlightColor) => set({ highlightColor })}
          onOpacity={(highlightOpacity) => set({ highlightOpacity })}
        />
        <Tone
          name="Shadow"
          mode={bevel.shadowMode}
          color={bevel.shadowColor}
          opacity={bevel.shadowOpacity}
          onMode={(shadowMode) => set({ shadowMode })}
          onColor={(shadowColor) => set({ shadowColor })}
          onOpacity={(shadowOpacity) => set({ shadowOpacity })}
        />
      </Fieldset>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          title="Start every new Bevel & Emboss from these settings"
          onClick={() => setNote(saveStyleDefault("bevel", bevel) ? "Saved as the default." : "Could not save the default in this browser.")}
        >
          Make Default
        </Button>
        <Button
          title="Put these settings back to the default"
          onClick={() => {
            onChange({ ...preferredStyle("bevel"), enabled: bevel.enabled });
            setNote("Reset to the default.");
          }}
        >
          Reset to Default
        </Button>
        <button
          type="button"
          title="Forget your saved default and go back to the built-in settings"
          className="text-[11px] text-[var(--text-faint)] underline-offset-2 hover:text-[var(--text)] hover:underline"
          onClick={() => {
            saveStyleDefault("bevel", defaultStyle("bevel"));
            onChange({ ...defaultStyle("bevel"), enabled: bevel.enabled });
            setNote("Back to the built-in settings.");
          }}
        >
          Factory settings
        </button>
        <span role="status" className="text-[11px] text-[var(--text-faint)]">
          {note}
        </span>
      </div>
    </div>
  );
};

export default BevelEmbossPage;
