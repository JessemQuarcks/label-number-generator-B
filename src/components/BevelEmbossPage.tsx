import { useId, useState } from "react";
import type { BevelKind, BevelStyle, BlendMode, GlobalLight } from "../types";
import { EFFECT_BLEND_MODES } from "../lib/layerStyle";
import { inputClass } from "./controls";
import { Amount, AngleDial, Check, ContourPicker, Fieldset, PxAmount, rowLabel, StyleDefaults, Swatch } from "./styleControls";

const STYLES: { label: string; value: BevelKind }[] = [
  { label: "Inner Bevel", value: "inner" },
  { label: "Outer Bevel", value: "outer" },
  { label: "Emboss", value: "emboss" },
  { label: "Pillow Emboss", value: "pillow" },
];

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
        <Swatch label={`${name} colour`} value={color} onChange={onColor} />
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
        <PxAmount label="Size" mm={bevel.size} min={0} max={250} onChange={(size) => set({ size })} />
        <PxAmount label="Soften" mm={bevel.soften} min={0} max={16} onChange={(soften) => set({ soften })} />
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

        <ContourPicker
          label="Gloss contour"
          value={bevel.glossContour}
          onChange={(glossContour) => set({ glossContour })}
          antiAliased={bevel.antiAliased}
          onAntiAliased={(antiAliased) => set({ antiAliased })}
        />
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

      <StyleDefaults styleKey="bevel" name="Bevel & Emboss" value={bevel} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};

export default BevelEmbossPage;
