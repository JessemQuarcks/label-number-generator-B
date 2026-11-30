/** The Color Overlay, Gradient Overlay and Pattern Overlay pages of the Layer Style dialog. */
import { useId, useState } from "react";
import type { ColorOverlayStyle, GradientOverlayStyle, GradientStyle, PatternOverlayStyle, PatternSpec } from "../types";
import { PATTERNS, patternSvg } from "../lib/gradients";
import { GradientEditor } from "./GradientEditor";
import { Button } from "./controls";
import { Amount, AngleDial, Check, Choice, Fieldset, ModeAndColor, ModeChoice, PxAmount, rowLabel, StyleDefaults, Swatch } from "./styleControls";

/** Clears the page's note whenever a setting changes. */
const usePatch = <T extends object>(value: T, onChange: (value: T) => void) => {
  const [note, setNote] = useState("");
  const set = (patch: Partial<T>) => {
    setNote("");
    onChange({ ...value, ...patch });
  };
  return { note, setNote, set };
};

/** Angle as a number and on a dial, side by side. */
const AngleRow = ({ label = "Angle", angle, onChange }: { label?: string; angle: number; onChange: (angle: number) => void }) => (
  <div className="flex items-center gap-2">
    <div className="min-w-0 flex-1">
      <Amount label={label} value={angle} min={-180} max={180} suffix="°" onChange={onChange} />
    </div>
    <AngleDial angle={angle} onChange={onChange} label={`${label} dial`} />
  </div>
);

/* -------------------------------------------------------------------------
 * Color Overlay
 * ---------------------------------------------------------------------- */

export const ColorOverlayPage = ({ overlay, onChange }: { overlay: ColorOverlayStyle; onChange: (o: ColorOverlayStyle) => void }) => {
  const { note, setNote, set } = usePatch(overlay, onChange);
  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Color">
        <ModeAndColor
          mode={overlay.blendMode}
          color={overlay.color}
          colorLabel="Overlay colour"
          onMode={(blendMode) => set({ blendMode })}
          onColor={(color) => set({ color })}
        />
        <Amount label="Opacity" value={overlay.opacity} min={0} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
      </Fieldset>
      <StyleDefaults styleKey="colorOverlay" name="Color Overlay" value={overlay} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};

/* -------------------------------------------------------------------------
 * Gradient Overlay
 * ---------------------------------------------------------------------- */

const GRADIENT_STYLES: { label: string; value: GradientStyle }[] = [
  { label: "Linear", value: "linear" },
  { label: "Radial", value: "radial" },
  { label: "Angle", value: "angle" },
  { label: "Reflected", value: "reflected" },
  { label: "Diamond", value: "diamond" },
];

export const GradientOverlayPage = ({ overlay, onChange }: { overlay: GradientOverlayStyle; onChange: (o: GradientOverlayStyle) => void }) => {
  const { note, setNote, set } = usePatch(overlay, onChange);
  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Gradient">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <ModeChoice value={overlay.blendMode} onChange={(blendMode) => set({ blendMode })} />
          </div>
          <Check label="Dither" title="Adds a trace of noise to hide banding in smooth gradients" checked={overlay.dither} onChange={(dither) => set({ dither })} />
        </div>
        <Amount label="Opacity" value={overlay.opacity} min={0} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
        <GradientEditor gradient={overlay.gradient} onChange={(gradient) => set({ gradient })} />
        <div className="pl-[6rem]">
          <Check label="Reverse" checked={overlay.reverse} onChange={(reverse) => set({ reverse })} />
        </div>
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <Choice label="Style" value={overlay.style} options={GRADIENT_STYLES} onChange={(style) => set({ style })} />
          </div>
          <Check
            label="Align with Layer"
            title="Fit the gradient to this layer's box; off, it spans the whole label, so several layers share one gradient"
            checked={overlay.alignWithLayer}
            onChange={(alignWithLayer) => set({ alignWithLayer })}
          />
        </div>
        {overlay.style !== "radial" && <AngleRow angle={overlay.angle} onChange={(angle) => set({ angle })} />}
        {overlay.style !== "angle" && (
          <Amount label="Scale" value={overlay.scale} min={10} max={150} suffix="%" onChange={(scale) => set({ scale })} />
        )}
        <Amount label="Horizontal offset" shown="Offset X" value={overlay.offsetX} min={-150} max={150} suffix="%" onChange={(offsetX) => set({ offsetX })} />
        <Amount label="Vertical offset" shown="Offset Y" value={overlay.offsetY} min={-150} max={150} suffix="%" onChange={(offsetY) => set({ offsetY })} />
        <div className="flex items-center gap-2 pl-[6rem]">
          <Button
            title="Centre the gradient again"
            disabled={!overlay.offsetX && !overlay.offsetY}
            onClick={() => set({ offsetX: 0, offsetY: 0 })}
          >
            Reset Alignment
          </Button>
        </div>
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          {overlay.alignWithLayer
            ? "The gradient is fitted to this layer's box and moves with it. Offsets are a share of the box."
            : "The gradient spans the whole label and stays put as the layer moves. Offsets are a share of the label."}
        </p>
      </Fieldset>
      <StyleDefaults styleKey="gradientOverlay" name="Gradient Overlay" value={overlay} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};

/* -------------------------------------------------------------------------
 * Pattern Overlay
 * ---------------------------------------------------------------------- */

/** The patterns as a grid of tiles in the overlay's colours, as Photoshop's picker shows them. */
const PatternPicker = ({ pattern, onChange }: { pattern: PatternSpec; onChange: (kind: PatternSpec["kind"]) => void }) => {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <span id={id} className={`${rowLabel} pt-1.5`}>
        Pattern
      </span>
      <div role="radiogroup" aria-labelledby={id} className="grid min-w-0 flex-1 grid-cols-8 gap-1">
        {PATTERNS.map((p) => {
          const on = pattern.kind === p.kind;
          const thumb = patternSvg({ ...pattern, kind: p.kind, angle: 0, background: pattern.background === "none" ? "#ffffff" : pattern.background }, 24, 24, 12);
          return (
            <button
              key={p.kind}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={p.label}
              title={p.label}
              onClick={() => onChange(p.kind)}
              className={`aspect-square rounded-[4px] border-2 ${on ? "border-[var(--accent)]" : "border-[var(--border)] hover:border-[var(--border-strong)]"}`}
              style={{ backgroundImage: `url("${thumb}")`, backgroundSize: "cover" }}
            />
          );
        })}
      </div>
    </div>
  );
};

export const PatternOverlayPage = ({ overlay, onChange }: { overlay: PatternOverlayStyle; onChange: (o: PatternOverlayStyle) => void }) => {
  const { note, setNote, set } = usePatch(overlay, onChange);
  const pattern = overlay.pattern;
  const setPattern = (patch: Partial<PatternSpec>) => set({ pattern: { ...pattern, ...patch } });
  const transparent = pattern.background === "none";
  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Pattern">
        <ModeChoice value={overlay.blendMode} onChange={(blendMode) => set({ blendMode })} />
        <Amount label="Opacity" value={overlay.opacity} min={0} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
        <PatternPicker pattern={pattern} onChange={(kind) => setPattern({ kind })} />
        <div className="flex items-center gap-2">
          <span className={rowLabel}>Colours</span>
          <Swatch label="Pattern colour" value={pattern.foreground} onChange={(foreground) => setPattern({ foreground })} />
          {!transparent && <Swatch label="Ground colour" value={pattern.background} onChange={(background) => setPattern({ background })} />}
          <Check label="Transparent ground" checked={transparent} onChange={(on) => setPattern({ background: on ? "none" : "#ffffff" })} />
        </div>
        <AngleRow angle={pattern.angle} onChange={(angle) => setPattern({ angle })} />
        <Amount label="Scale" value={overlay.scale} min={1} max={1000} suffix="%" onChange={(scale) => set({ scale })} />
        <div className="pl-[6rem]">
          <Check
            label="Link with Layer"
            title="Move the pattern with the layer; off, it stays anchored to the label as the layer moves"
            checked={overlay.linkWithLayer}
            onChange={(linkWithLayer) => set({ linkWithLayer })}
          />
        </div>
        <PxAmount label="Horizontal offset" shown="Offset X" mm={overlay.offsetX} min={-500} max={500} onChange={(offsetX) => set({ offsetX })} />
        <PxAmount label="Vertical offset" shown="Offset Y" mm={overlay.offsetY} min={-500} max={500} onChange={(offsetY) => set({ offsetY })} />
        <div className="pl-[6rem]">
          <Button
            title={overlay.linkWithLayer ? "Start the pattern at the layer's top-left corner" : "Start the pattern at the label's top-left corner"}
            disabled={!overlay.offsetX && !overlay.offsetY}
            onClick={() => set({ offsetX: 0, offsetY: 0 })}
          >
            Snap to Origin
          </Button>
        </div>
      </Fieldset>
      <StyleDefaults styleKey="patternOverlay" name="Pattern Overlay" value={overlay} onChange={onChange} note={note} onNote={setNote} />
    </div>
  );
};
