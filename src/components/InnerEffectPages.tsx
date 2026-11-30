/** The Inner Shadow and Inner Glow pages of the Layer Style dialog. */
import { useId, useState } from "react";
import type { BlendMode, GlobalLight, GlowTechnique, InnerGlowStyle, InnerShadowStyle } from "../types";
import { EFFECT_BLEND_MODES } from "../lib/layerStyle";
import { inputClass } from "./controls";
import { Amount, AngleDial, Check, Choice, ContourPicker, Fieldset, PxAmount, rowLabel, StyleDefaults, Swatch } from "./styleControls";

const FX_MODES = EFFECT_BLEND_MODES.map((m) => ({ label: m.label, value: m.mode }));

const TECHNIQUES: { label: string; value: GlowTechnique }[] = [
  { label: "Softer", value: "softer" },
  { label: "Precise", value: "precise" },
];

/** Blend mode, with the effect's colour beside it, as in Photoshop. */
const ModeAndColor = ({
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

export interface InnerShadowPageProps {
  shadow: InnerShadowStyle;
  onChange: (shadow: InnerShadowStyle) => void;
  globalLight: GlobalLight;
  onGlobalLight: (light: GlobalLight) => void;
}

export const InnerShadowPage = ({ shadow, onChange, globalLight, onGlobalLight }: InnerShadowPageProps) => {
  const [note, setNote] = useState("");
  const set = (patch: Partial<InnerShadowStyle>) => {
    setNote("");
    onChange({ ...shadow, ...patch });
  };
  // With global light on, the angle shown (and edited) is the design's.
  const angle = shadow.useGlobalLight ? globalLight.angle : shadow.angle;
  const setAngle = (a: number) => {
    setNote("");
    if (shadow.useGlobalLight) onGlobalLight({ ...globalLight, angle: a });
    else onChange({ ...shadow, angle: a });
  };

  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Structure">
        <ModeAndColor
          mode={shadow.blendMode}
          color={shadow.color}
          colorLabel="Shadow colour"
          onMode={(blendMode) => set({ blendMode })}
          onColor={(color) => set({ color })}
        />
        <Amount label="Opacity" value={shadow.opacity} min={0} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Amount label="Angle" value={angle} min={-180} max={180} suffix="°" onChange={setAngle} />
          </div>
          <AngleDial angle={angle} onChange={setAngle} />
        </div>
        <div className="flex flex-col gap-1 pl-[6rem]">
          <Check
            label="Use Global Light"
            checked={shadow.useGlobalLight}
            // Switching it off keeps the angle where it was, now as this layer's own.
            onChange={(useGlobalLight) => set(useGlobalLight ? { useGlobalLight } : { useGlobalLight, angle: globalLight.angle })}
          />
          {shadow.useGlobalLight && (
            <span className="text-[11px] leading-snug text-[var(--text-faint)]">
              This angle is shared by every layer in the design that uses global light.
            </span>
          )}
        </div>
        <PxAmount label="Distance" mm={shadow.distance} min={0} max={250} onChange={(distance) => set({ distance })} />
        <Amount label="Choke" value={shadow.spread} min={0} max={100} suffix="%" onChange={(spread) => set({ spread })} />
        <PxAmount label="Size" mm={shadow.size} min={0} max={250} onChange={(size) => set({ size })} />
      </Fieldset>

      <Fieldset legend="Quality">
        <ContourPicker
          label="Contour"
          value={shadow.contour}
          onChange={(contour) => set({ contour })}
          antiAliased={shadow.antiAliased}
          onAntiAliased={(antiAliased) => set({ antiAliased })}
        />
        <Amount label="Noise" value={shadow.noise} min={0} max={100} suffix="%" onChange={(noise) => set({ noise })} />
      </Fieldset>

      <StyleDefaults styleKey="innerShadow" name="Inner Shadow" value={shadow} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};

export interface InnerGlowPageProps {
  glow: InnerGlowStyle;
  onChange: (glow: InnerGlowStyle) => void;
}

export const InnerGlowPage = ({ glow, onChange }: InnerGlowPageProps) => {
  const [note, setNote] = useState("");
  const sourceId = useId();
  const set = (patch: Partial<InnerGlowStyle>) => {
    setNote("");
    onChange({ ...glow, ...patch });
  };

  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Structure">
        <ModeAndColor
          mode={glow.blendMode}
          color={glow.color}
          colorLabel="Glow colour"
          onMode={(blendMode) => set({ blendMode })}
          onColor={(color) => set({ color })}
        />
        <Amount label="Opacity" value={glow.opacity} min={0} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
        <Amount label="Noise" value={glow.noise} min={0} max={100} suffix="%" onChange={(noise) => set({ noise })} />
      </Fieldset>

      <Fieldset legend="Elements">
        <Choice label="Technique" value={glow.technique} options={TECHNIQUES} onChange={(technique) => set({ technique })} />
        <p className="-mt-1 pl-[6rem] text-[11px] leading-snug text-[var(--text-faint)]">
          {glow.technique === "precise"
            ? "Measures the true distance from the edge, keeping sharp corners."
            : "Blurs the edge for a smooth glow that rounds off corners."}
        </p>
        <div className="flex items-center gap-2">
          <span id={sourceId} className={rowLabel}>
            Source
          </span>
          <div role="radiogroup" aria-labelledby={sourceId} className="flex items-center gap-4">
            {(["center", "edge"] as const).map((src) => (
              <label key={src} className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text)]">
                <input type="radio" name={sourceId} checked={glow.source === src} onChange={() => set({ source: src })} />
                {src === "center" ? "Center" : "Edge"}
              </label>
            ))}
          </div>
        </div>
        <Amount label="Choke" value={glow.spread} min={0} max={100} suffix="%" onChange={(spread) => set({ spread })} />
        <PxAmount label="Size" mm={glow.size} min={0} max={250} onChange={(size) => set({ size })} />
      </Fieldset>

      <Fieldset legend="Quality">
        <ContourPicker
          label="Contour"
          value={glow.contour}
          onChange={(contour) => set({ contour })}
          antiAliased={glow.antiAliased}
          onAntiAliased={(antiAliased) => set({ antiAliased })}
        />
      </Fieldset>

      <StyleDefaults styleKey="innerGlow" name="Inner Glow" value={glow} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};
