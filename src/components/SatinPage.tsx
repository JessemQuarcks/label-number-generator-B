/** The Satin page of the Layer Style dialog. */
import { useState } from "react";
import type { SatinStyle } from "../types";
import { Amount, AngleDial, Check, ContourPicker, Fieldset, ModeAndColor, PxAmount, StyleDefaults } from "./styleControls";

export interface SatinPageProps {
  satin: SatinStyle;
  onChange: (satin: SatinStyle) => void;
}

const SatinPage = ({ satin, onChange }: SatinPageProps) => {
  const [note, setNote] = useState("");
  const set = (patch: Partial<SatinStyle>) => {
    setNote("");
    onChange({ ...satin, ...patch });
  };
  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Structure">
        <ModeAndColor
          mode={satin.blendMode}
          color={satin.color}
          colorLabel="Satin colour"
          onMode={(blendMode) => set({ blendMode })}
          onColor={(color) => set({ color })}
        />
        <Amount label="Opacity" value={satin.opacity} min={0} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Amount label="Angle" value={satin.angle} min={-180} max={180} suffix="°" onChange={(angle) => set({ angle })} />
          </div>
          <AngleDial angle={satin.angle} onChange={(angle) => set({ angle })} label="Satin direction" />
        </div>
        <PxAmount label="Distance" mm={satin.distance} min={1} max={250} onChange={(distance) => set({ distance })} />
        <PxAmount label="Size" mm={satin.size} min={0} max={250} onChange={(size) => set({ size })} />
        <ContourPicker
          label="Contour"
          value={satin.contour}
          onChange={(contour) => set({ contour })}
          antiAliased={satin.antiAliased}
          onAntiAliased={(antiAliased) => set({ antiAliased })}
        />
        <div className="pl-[6rem]">
          <Check label="Invert" checked={satin.invert} onChange={(invert) => set({ invert })} />
        </div>
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          Satin shades the inside of the layer from its own outline, so it shows most on shapes and text with curves and corners. Distance moves
          the sheen; Size softens it.
        </p>
      </Fieldset>

      <StyleDefaults styleKey="satin" name="Satin" value={satin} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};

export default SatinPage;
