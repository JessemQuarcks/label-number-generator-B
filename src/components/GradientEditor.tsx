import { useRef, useState } from "react";
import type { Gradient, PatternKind, PatternSpec } from "../types";
import { GRADIENT_PRESETS, gradientPreviewCss, PATTERNS, sampleGradient, sortedStops } from "../lib/gradients";
import { rgbToHex } from "../lib/filterGraph";
import { presetsOf, useLibrary } from "../lib/presets/library";
import SavePreset from "./SavePreset";
import { Button, ColorInput, Select, Slider, Toggle } from "./controls";

/**
 * Photoshop-style gradient editor: a preview bar with draggable colour
 * stops (click the bar to add one), plus presets and per-stop colour,
 * location and opacity.
 */
export const GradientEditor = ({
  gradient,
  onChange,
  label = "Gradient",
}: {
  gradient: Gradient;
  onChange: (g: Gradient) => void;
  label?: string;
}) => {
  const stops = gradient.stops;
  const saved = presetsOf(useLibrary(), "gradient");
  const [active, setActive] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  const current = stops[Math.min(active, stops.length - 1)];

  const setStop = (i: number, patch: Partial<Gradient["stops"][number]>) =>
    onChange({ stops: stops.map((s, j) => (j === i ? { ...s, ...patch } : s)) });

  const offsetAt = (clientX: number) => {
    const r = bar.current?.getBoundingClientRect();
    if (!r || r.width === 0) return 0;
    return Math.min(Math.max((clientX - r.left) / r.width, 0), 1);
  };

  const addAt = (offset: number) => {
    if (stops.length >= 16) return;
    const [r, g, b] = sampleGradient(gradient, offset);
    onChange({ stops: [...stops, { offset, color: rgbToHex(r, g, b) }] });
    setActive(stops.length);
  };

  const dragStop = (i: number, e: React.PointerEvent) => {
    e.stopPropagation();
    setActive(i);
    const move = (ev: PointerEvent) => setStop(i, { offset: Math.round(offsetAt(ev.clientX) * 1000) / 1000 });
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="flex flex-col gap-2">
      <Select
        label={`${label} preset`}
        value=""
        options={[
          { label: "Choose a preset…", value: "" },
          ...GRADIENT_PRESETS.map((p) => ({ label: p.label, value: p.key })),
          // The user's own, from the preset library.
          ...saved.map((p) => ({ label: `★ ${p.name}`, value: p.id })),
        ]}
        onChange={(key) => {
          const p = GRADIENT_PRESETS.find((x) => x.key === key)?.gradient ?? saved.find((x) => x.id === key)?.data;
          if (p) {
            onChange({ stops: p.stops.map((s) => ({ ...s })) });
            setActive(0);
          }
        }}
      />
      <SavePreset kind="gradient" data={gradient} label={`Save ${label.toLowerCase()} as preset…`} />
      <div className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-[var(--text-dim)]">{label}</span>
        <div
          ref={bar}
          role="presentation"
          title="Click to add a colour stop"
          className="relative h-5 cursor-copy rounded-[4px] border border-[var(--border)]"
          style={{
            backgroundImage: `${gradientPreviewCss(gradient)}, repeating-conic-gradient(#ccc 0 25%, #fff 0 50%)`,
            backgroundSize: "100% 100%, 8px 8px",
          }}
          onPointerDown={(e) => addAt(offsetAt(e.clientX))}
        />
        <div className="relative h-4">
          {stops.map((s, i) => (
            <button
              key={i}
              type="button"
              aria-label={`Colour stop ${i + 1} at ${Math.round(s.offset * 100)}%`}
              aria-pressed={i === active}
              onPointerDown={(e) => dragStop(i, e)}
              onClick={() => setActive(i)}
              className={`absolute top-0 h-3.5 w-2.5 -translate-x-1/2 rounded-[2px] border ${
                i === active ? "border-[var(--accent)] ring-2 ring-[var(--accent-soft)]" : "border-[var(--border-strong)]"
              }`}
              style={{ left: `${s.offset * 100}%`, backgroundColor: s.color }}
            />
          ))}
        </div>
      </div>
      {current && (
        <>
          <ColorInput label="Stop colour" value={current.color} onChange={(color) => setStop(active, { color })} />
          <div className="grid grid-cols-2 gap-2">
            <Slider
              label="Location"
              value={Math.round(current.offset * 100)}
              min={0}
              max={100}
              suffix="%"
              onChange={(v) => setStop(active, { offset: v / 100 })}
            />
            <Slider
              label="Opacity"
              value={current.opacity ?? 100}
              min={0}
              max={100}
              suffix="%"
              resetTo={100}
              onChange={(v) => setStop(active, { opacity: v === 100 ? undefined : v })}
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              onClick={() => {
                const sorted = sortedStops(gradient);
                onChange({ stops: sorted.map((s) => ({ ...s, offset: 1 - s.offset })).reverse() });
              }}
            >
              Reverse stops
            </Button>
            <Button
              disabled={stops.length <= 2}
              onClick={() => {
                onChange({ stops: stops.filter((_, j) => j !== active) });
                setActive(0);
              }}
            >
              Delete stop
            </Button>
          </div>
        </>
      )}
    </div>
  );
};

/** Pattern choice: tile, colours, scale and angle. */
export const PatternEditor = ({ pattern, onChange }: { pattern: PatternSpec; onChange: (p: PatternSpec) => void }) => (
  <div className="flex flex-col gap-2">
    <Select
      label="Pattern"
      value={pattern.kind}
      options={PATTERNS.map((p) => ({ label: p.label, value: p.kind }))}
      onChange={(kind) => onChange({ ...pattern, kind: kind as PatternKind })}
    />
    <ColorInput label="Pattern colour" value={pattern.foreground} onChange={(foreground) => onChange({ ...pattern, foreground })} />
    <Toggle
      label="Transparent ground"
      checked={pattern.background === "none"}
      onChange={(on) => onChange({ ...pattern, background: on ? "none" : "#ffffff" })}
    />
    {pattern.background !== "none" && (
      <ColorInput label="Ground colour" value={pattern.background} onChange={(background) => onChange({ ...pattern, background })} />
    )}
    <Slider label="Scale (tile size)" value={pattern.scale} min={0.5} max={30} step={0.1} suffix="mm" resetTo={4} onChange={(scale) => onChange({ ...pattern, scale })} />
    <Slider label="Angle" value={pattern.angle} min={-180} max={180} suffix="°" resetTo={0} onChange={(angle) => onChange({ ...pattern, angle })} />
  </div>
);
