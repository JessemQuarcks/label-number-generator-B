import { useState } from "react";
import type { BlendMode, LayerStyle } from "../types";
import type { SingleStyleKey, StyleKey, StyleOf } from "../lib/layerStyle";
import { BLEND_MODE_GROUPS, defaultStyle, EFFECT_BLEND_MODES, STYLE_DEFS, styleEnabled, tidyStyle } from "../lib/layerStyle";
import { strokeSummary } from "../lib/strokes";
import { PX_PER_MM } from "../lib/units";
import { Button, ColorInput, SegmentedControl, Select, Slider, Toggle } from "./controls";
import { Icon } from "./icons";
import type { LayerStylePage } from "./LayerStyleDialog";
import { preferredStyle } from "../lib/styleDefaults";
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
  /** Open the Layer Style dialog (channels, knockout, Blend If). */
  onBlendingOptions?: (page?: LayerStylePage) => void;
}

/**
 * Blending options and layer styles: blend mode, opacity, fill opacity,
 * Blend If, and the ten Photoshop layer styles, each switchable and with
 * its full settings.
 */
const BlendingEditor = ({ style, opacity, onOpacityChange, onChange, stylesAllowed, onBlendingOptions }: BlendingEditorProps) => {
  const s: LayerStyle = style ?? {};
  const [open, setOpen] = useState<StyleKey | null>(null);
  const commit = (next: LayerStyle) => onChange(tidyStyle(next));
  const patch = <K extends SingleStyleKey>(key: K, p: Partial<StyleOf<K>>) =>
    commit({ ...s, [key]: { ...(s[key] ?? defaultStyle(key)), ...p } });
  /** Switch a style on or off; for Stroke, all of the layer's strokes at once. */
  const toggle = (key: StyleKey, enabled: boolean) => {
    if (key !== "stroke") {
      commit({ ...s, [key]: { ...(s[key] ?? preferredStyle(key)), enabled } });
      return;
    }
    const strokes = s.strokes ?? [];
    commit({ ...s, strokes: enabled && !strokes.length ? [preferredStyle("stroke")] : strokes.map((st) => ({ ...st, enabled })) });
  };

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
      case "bevel":
        // Bevel & Emboss is edited in the Layer Style dialog, with its preview.
        return (
          <Button onClick={() => onBlendingOptions?.("bevel")} disabled={!onBlendingOptions}>
            Bevel &amp; Emboss settings…
          </Button>
        );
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
        // Strokes — several, reorderable, colour or gradient — are edited in the Layer Style dialog.
        const strokes = s.strokes ?? [];
        return (
          <>
            {strokes.length > 0 && (
              <ul className="flex flex-col gap-1 text-[11px]" aria-label="Strokes">
                {strokes.map((st, i) => (
                  <li key={i} className={st.enabled ? "text-[var(--text)]" : "text-[var(--text-faint)] line-through"}>
                    Stroke {i + 1}: {strokeSummary(st, PX_PER_MM)}
                  </li>
                ))}
              </ul>
            )}
            <Button onClick={() => onBlendingOptions?.("stroke")} disabled={!onBlendingOptions}>
              Stroke settings…
            </Button>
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

          {onBlendingOptions && (
            <div className="flex flex-col gap-1.5">
              <Button onClick={() => onBlendingOptions()} title="Channels, Knockout and Blend If, in the Layer Style dialog">
                Blending Options…
              </Button>
              {(s.channels || s.knockout || s.blendIf) && (
                <p className="text-[11px] leading-snug text-[var(--text-faint)]">
                  Advanced blending is on:{" "}
                  {[s.channels && "Channels", s.knockout && "Knockout", s.blendIf && "Blend If"].filter(Boolean).join(", ")}.
                </p>
              )}
            </div>
          )}

          <h4 className="mt-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Layer styles</h4>
          <ul className="flex flex-col gap-1" aria-label="Layer styles">
            {STYLE_DEFS.map(({ key, label }) => {
              const on = styleEnabled(s, key);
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
                        toggle(key, enabled);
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
            onClick={() => {
              // The styles go; the blending options stay.
              const kept: LayerStyle = { ...s };
              for (const { key } of STYLE_DEFS) if (key !== "stroke") delete kept[key];
              delete kept.strokes;
              onChange(tidyStyle(kept));
            }}
          >
            Clear layer styles
          </button>
        </>
      )}
    </div>
  );
};

export default BlendingEditor;
