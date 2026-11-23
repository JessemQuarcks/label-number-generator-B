import { useState } from "react";
import type { BlendMode, LayerStyle } from "../types";
import type { StyleKey } from "../lib/layerStyle";
import { BLEND_MODE_GROUPS, DEFAULT_BLEND_IF, defaultStyle, EFFECT_BLEND_MODES, STYLE_DEFS, tidyStyle } from "../lib/layerStyle";
import { ColorInput, SegmentedControl, Select, Slider, Toggle } from "./controls";
import { Icon } from "./icons";
import { GradientEditor, PatternEditor } from "./GradientEditor";

const LAYER_MODES = BLEND_MODE_GROUPS.flat().map((m) => ({ label: m.label, value: m.mode }));
const FX_MODES = EFFECT_BLEND_MODES.map((m) => ({ label: m.label, value: m.mode }));

export interface BlendingEditorProps {
  style: LayerStyle | undefined;
  opacity: number;
  onOpacityChange: (opacity: number) => void;
  onChange: (style: LayerStyle | undefined) => void;
  /** Adjustment layers have no pixels of their own to style. */
  stylesAllowed: boolean;
}

/**
 * Blending options and layer styles: blend mode, opacity, fill opacity,
 * Blend If, and the ten Photoshop layer styles, each switchable and with
 * its full settings.
 */
const BlendingEditor = ({ style, opacity, onOpacityChange, onChange, stylesAllowed }: BlendingEditorProps) => {
  const s: LayerStyle = style ?? {};
  const [open, setOpen] = useState<StyleKey | null>(null);
  const commit = (next: LayerStyle) => onChange(tidyStyle(next));
  const patch = <K extends StyleKey>(key: K, p: Partial<NonNullable<LayerStyle[K]>>) =>
    commit({ ...s, [key]: { ...(s[key] ?? defaultStyle(key)), ...p } });

  const blendIf = s.blendIf ?? DEFAULT_BLEND_IF;

  const editor = (key: StyleKey) => {
    const modeSelect = (value: BlendMode, onSet: (m: BlendMode) => void, label = "Blend mode") => (
      <Select label={label} value={value} options={FX_MODES} onChange={(m) => onSet(m as BlendMode)} />
    );
    const opacitySlider = (value: number, onSet: (v: number) => void, label = "Opacity") => (
      <Slider label={label} value={value} min={0} max={100} suffix="%" onChange={onSet} />
    );
    const mm = (label: string, value: number, onSet: (v: number) => void, max = 10) => (
      <Slider label={label} value={value} min={0} max={max} step={0.05} suffix="mm" onChange={onSet} />
    );
    const angle = (value: number, onSet: (v: number) => void) => (
      <Slider label="Angle" value={value} min={-180} max={180} suffix="°" onChange={onSet} />
    );
    switch (key) {
      case "dropShadow":
      case "innerShadow": {
        const v = s[key] ?? defaultStyle(key);
        return (
          <>
            {modeSelect(v.blendMode, (blendMode) => patch(key, { blendMode }))}
            <ColorInput label="Colour" value={v.color} onChange={(color) => patch(key, { color })} />
            {opacitySlider(v.opacity, (opacity) => patch(key, { opacity }))}
            {angle(v.angle, (a) => patch(key, { angle: a }))}
            {mm("Distance", v.distance, (distance) => patch(key, { distance }))}
            <Slider label={key === "dropShadow" ? "Spread" : "Choke"} value={v.spread} min={0} max={100} suffix="%" onChange={(spread) => patch(key, { spread })} />
            {mm("Size", v.size, (size) => patch(key, { size }))}
            {key === "dropShadow" && (
              <p className="text-[11px] leading-snug text-[var(--text-faint)]">The shadow is drawn beneath the layer in normal mode.</p>
            )}
          </>
        );
      }
      case "outerGlow":
      case "innerGlow": {
        const v = s[key] ?? defaultStyle(key);
        return (
          <>
            {key === "innerGlow" && modeSelect(v.blendMode, (blendMode) => patch(key, { blendMode }))}
            <ColorInput label="Colour" value={v.color} onChange={(color) => patch(key, { color })} />
            {opacitySlider(v.opacity, (opacity) => patch(key, { opacity }))}
            <Slider label={key === "outerGlow" ? "Spread" : "Choke"} value={v.spread} min={0} max={100} suffix="%" onChange={(spread) => patch(key, { spread })} />
            {mm("Size", v.size, (size) => patch(key, { size }))}
            {key === "innerGlow" && (
              <SegmentedControl
                label="Source"
                value={s.innerGlow?.source ?? "edge"}
                options={[
                  { label: "Edge", value: "edge" as const },
                  { label: "Center", value: "center" as const },
                ]}
                onChange={(source) => patch("innerGlow", { source })}
              />
            )}
          </>
        );
      }
      case "bevel": {
        const v = s.bevel ?? defaultStyle("bevel");
        return (
          <>
            <Select
              label="Style"
              value={v.style}
              options={[
                { label: "Inner Bevel", value: "inner" },
                { label: "Outer Bevel", value: "outer" },
                { label: "Emboss", value: "emboss" },
                { label: "Pillow Emboss", value: "pillow" },
              ]}
              onChange={(st) => patch("bevel", { style: st as typeof v.style })}
            />
            <Slider label="Depth" value={v.depth} min={1} max={1000} suffix="%" onChange={(depth) => patch("bevel", { depth })} />
            <SegmentedControl
              label="Direction"
              value={v.direction}
              options={[
                { label: "Up", value: "up" as const },
                { label: "Down", value: "down" as const },
              ]}
              onChange={(direction) => patch("bevel", { direction })}
            />
            {mm("Size", v.size, (size) => patch("bevel", { size }))}
            {mm("Soften", v.soften, (soften) => patch("bevel", { soften }), 5)}
            {angle(v.angle, (a) => patch("bevel", { angle: a }))}
            <Slider label="Altitude" value={v.altitude} min={0} max={90} suffix="°" onChange={(altitude) => patch("bevel", { altitude })} />
            {modeSelect(v.highlightMode, (highlightMode) => patch("bevel", { highlightMode }), "Highlight mode")}
            <ColorInput label="Highlight colour" value={v.highlightColor} onChange={(highlightColor) => patch("bevel", { highlightColor })} />
            {opacitySlider(v.highlightOpacity, (highlightOpacity) => patch("bevel", { highlightOpacity }), "Highlight opacity")}
            {modeSelect(v.shadowMode, (shadowMode) => patch("bevel", { shadowMode }), "Shadow mode")}
            <ColorInput label="Shadow colour" value={v.shadowColor} onChange={(shadowColor) => patch("bevel", { shadowColor })} />
            {opacitySlider(v.shadowOpacity, (shadowOpacity) => patch("bevel", { shadowOpacity }), "Shadow opacity")}
          </>
        );
      }
      case "satin": {
        const v = s.satin ?? defaultStyle("satin");
        return (
          <>
            {modeSelect(v.blendMode, (blendMode) => patch("satin", { blendMode }))}
            <ColorInput label="Colour" value={v.color} onChange={(color) => patch("satin", { color })} />
            {opacitySlider(v.opacity, (opacity) => patch("satin", { opacity }))}
            {angle(v.angle, (a) => patch("satin", { angle: a }))}
            {mm("Distance", v.distance, (distance) => patch("satin", { distance }))}
            {mm("Size", v.size, (size) => patch("satin", { size }))}
            <Toggle label="Invert" checked={v.invert} onChange={(invert) => patch("satin", { invert })} />
          </>
        );
      }
      case "colorOverlay": {
        const v = s.colorOverlay ?? defaultStyle("colorOverlay");
        return (
          <>
            {modeSelect(v.blendMode, (blendMode) => patch("colorOverlay", { blendMode }))}
            <ColorInput label="Colour" value={v.color} onChange={(color) => patch("colorOverlay", { color })} />
            {opacitySlider(v.opacity, (opacity) => patch("colorOverlay", { opacity }))}
          </>
        );
      }
      case "gradientOverlay": {
        const v = s.gradientOverlay ?? defaultStyle("gradientOverlay");
        return (
          <>
            {modeSelect(v.blendMode, (blendMode) => patch("gradientOverlay", { blendMode }))}
            {opacitySlider(v.opacity, (opacity) => patch("gradientOverlay", { opacity }))}
            <GradientEditor gradient={v.gradient} onChange={(gradient) => patch("gradientOverlay", { gradient })} />
            <Select
              label="Style"
              value={v.style}
              options={[
                { label: "Linear", value: "linear" },
                { label: "Radial", value: "radial" },
                { label: "Reflected", value: "reflected" },
              ]}
              onChange={(st) => patch("gradientOverlay", { style: st as typeof v.style })}
            />
            {v.style !== "radial" && angle(v.angle, (a) => patch("gradientOverlay", { angle: a }))}
            <Slider label="Scale" value={v.scale} min={10} max={150} suffix="%" onChange={(scale) => patch("gradientOverlay", { scale })} />
            <Toggle label="Reverse" checked={v.reverse} onChange={(reverse) => patch("gradientOverlay", { reverse })} />
          </>
        );
      }
      case "patternOverlay": {
        const v = s.patternOverlay ?? defaultStyle("patternOverlay");
        return (
          <>
            {modeSelect(v.blendMode, (blendMode) => patch("patternOverlay", { blendMode }))}
            {opacitySlider(v.opacity, (opacity) => patch("patternOverlay", { opacity }))}
            <PatternEditor pattern={v.pattern} onChange={(pattern) => patch("patternOverlay", { pattern })} />
          </>
        );
      }
      case "stroke": {
        const v = s.stroke ?? defaultStyle("stroke");
        return (
          <>
            {mm("Size", v.size, (size) => patch("stroke", { size }), 5)}
            <SegmentedControl
              label="Position"
              value={v.position}
              options={[
                { label: "Outside", value: "outside" as const },
                { label: "Inside", value: "inside" as const },
                { label: "Center", value: "center" as const },
              ]}
              onChange={(position) => patch("stroke", { position })}
            />
            {modeSelect(v.blendMode, (blendMode) => patch("stroke", { blendMode }))}
            {opacitySlider(v.opacity, (opacity) => patch("stroke", { opacity }))}
            <ColorInput label="Colour" value={v.color} onChange={(color) => patch("stroke", { color })} />
          </>
        );
      }
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <h4 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">General blending</h4>
      <Select
        label="Blend mode"
        value={s.blendMode ?? "normal"}
        options={LAYER_MODES}
        onChange={(m) => commit({ ...s, blendMode: m as BlendMode })}
      />
      <Slider label="Opacity" value={opacity} min={0} max={100} suffix="%" resetTo={100} onChange={onOpacityChange} />
      {stylesAllowed && (
        <>
          <Slider
            label="Fill opacity"
            value={s.fillOpacity ?? 100}
            min={0}
            max={100}
            suffix="%"
            resetTo={100}
            onChange={(fillOpacity) => commit({ ...s, fillOpacity })}
          />
          <p className="-mt-2 text-[11px] leading-snug text-[var(--text-faint)]">
            Fill opacity fades the layer's own pixels but keeps its styles.
          </p>

          <h4 className="mt-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Blend If (this layer)</h4>
          <p className="text-[11px] leading-snug text-[var(--text-faint)]">
            Hide this layer's darkest or lightest parts. A split range (two values apart) fades them softly.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <Slider label="Shadows from" value={blendIf.black[0]} min={0} max={255} resetTo={0}
              onChange={(v) => commit({ ...s, blendIf: { ...blendIf, black: [v, Math.max(v, blendIf.black[1])] } })} />
            <Slider label="Shadows to" value={blendIf.black[1]} min={0} max={255} resetTo={0}
              onChange={(v) => commit({ ...s, blendIf: { ...blendIf, black: [Math.min(v, blendIf.black[0]), v] } })} />
            <Slider label="Highlights from" value={blendIf.white[0]} min={0} max={255} resetTo={255}
              onChange={(v) => commit({ ...s, blendIf: { ...blendIf, white: [v, Math.max(v, blendIf.white[1])] } })} />
            <Slider label="Highlights to" value={blendIf.white[1]} min={0} max={255} resetTo={255}
              onChange={(v) => commit({ ...s, blendIf: { ...blendIf, white: [Math.min(v, blendIf.white[0]), v] } })} />
          </div>

          <h4 className="mt-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Layer styles</h4>
          <ul className="flex flex-col gap-1" aria-label="Layer styles">
            {STYLE_DEFS.map(({ key, label }) => {
              const on = !!s[key]?.enabled;
              const expanded = open === key;
              return (
                <li key={key} className="rounded-[var(--radius)] border border-[var(--border)]">
                  <div className="flex items-center gap-2 px-2 py-1.5">
                    <input
                      type="checkbox"
                      aria-label={`${label} on`}
                      checked={on}
                      onChange={(e) => {
                        const enabled = e.target.checked;
                        commit({ ...s, [key]: { ...(s[key] ?? defaultStyle(key)), enabled } });
                        if (enabled) setOpen(key);
                      }}
                    />
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() => setOpen(expanded ? null : key)}
                      className={`flex flex-1 items-center justify-between text-left text-[11px] font-medium ${
                        on ? "text-[var(--text)]" : "text-[var(--text-dim)]"
                      }`}
                    >
                      {label}
                      <span aria-hidden="true" className={`transition-transform ${expanded ? "rotate-90" : ""}`}>
                        <Icon name="chevron" size={11} />
                      </span>
                    </button>
                  </div>
                  {expanded && <div className="flex flex-col gap-3 border-t border-[var(--border)] p-2.5">{editor(key)}</div>}
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            className="self-start text-[11px] font-medium text-[var(--text-faint)] hover:text-[var(--danger)]"
            onClick={() => onChange(tidyStyle({ blendMode: s.blendMode }))}
          >
            Clear layer styles
          </button>
        </>
      )}
    </div>
  );
};

export default BlendingEditor;
