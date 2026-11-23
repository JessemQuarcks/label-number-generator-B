import { useRef, useState } from "react";
import type { Adjustment, ColorBalanceTone, HslShift, HueRange, CurvePoint, GradientStyle, LevelsChannel, MixerRow, SelectiveRange } from "../types";
import {
  adjustmentDef,
  BW_PRESETS,
  createAdjustment,
  curveFn,
  CURVE_IDENTITY,
  HUE_RANGES,
  HUE_SAT_PRESETS,
  LEVELS_IDENTITY,
  LOOKS,
  PHOTO_FILTERS,
  SELECTIVE_RANGES,
} from "../lib/adjustments";
import { Button, ColorInput, NumberInput, SegmentedControl, Select, Slider, Toggle } from "./controls";
import { GradientEditor, PatternEditor } from "./GradientEditor";
import type { AutoMethod, Histogram } from "../lib/histogram";
import { autoBrightnessContrast, autoCurves, autoLevels, equalizeLut } from "../lib/histogram";
import { fitCube, parseCube } from "../lib/lut";

type Channel = "rgb" | "red" | "green" | "blue";
const CHANNELS: { label: string; value: Channel }[] = [
  { label: "RGB", value: "rgb" },
  { label: "Red", value: "red" },
  { label: "Green", value: "green" },
  { label: "Blue", value: "blue" },
];
const CHANNEL_STROKE: Record<Channel, string> = { rgb: "var(--text)", red: "#e5484d", green: "#30a46c", blue: "#3e63dd" };

const CURVE_PRESETS: { label: string; points: CurvePoint[] }[] = [
  { label: "Linear", points: CURVE_IDENTITY },
  { label: "Medium contrast", points: [[0, 0], [64, 52], [192, 204], [255, 255]] },
  { label: "Strong contrast", points: [[0, 0], [64, 38], [192, 218], [255, 255]] },
  { label: "Lighter", points: [[0, 0], [128, 160], [255, 255]] },
  { label: "Darker", points: [[0, 0], [128, 96], [255, 255]] },
  { label: "Negative", points: [[0, 255], [255, 0]] },
  { label: "Cross process", points: [[0, 0], [64, 40], [192, 225], [255, 255]] },
  { label: "Faded", points: [[0, 30], [128, 132], [255, 230]] },
];

/**
 * An editable curve: drag points, click the line to add one, double-click
 * a point to remove it. 256×256 like Photoshop's, drawn at panel width.
 */
const CurveGraph = ({ points, channel, onChange }: { points: CurvePoint[]; channel: Channel; onChange: (pts: CurvePoint[]) => void }) => {
  const svg = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const toLocal = (e: { clientX: number; clientY: number }): CurvePoint => {
    const r = svg.current?.getBoundingClientRect();
    if (!r) return [0, 0];
    const x = Math.round(Math.min(Math.max(((e.clientX - r.left) / r.width) * 255, 0), 255));
    const y = Math.round(Math.min(Math.max((1 - (e.clientY - r.top) / r.height) * 255, 0), 255));
    return [x, y];
  };
  const fn = curveFn(points);
  const path = Array.from({ length: 65 }, (_, i) => {
    const x = i / 64;
    return `${i === 0 ? "M" : "L"}${(x * 255).toFixed(1)} ${(255 - fn(x) * 255).toFixed(1)}`;
  }).join("");

  const movePoint = (i: number, p: CurvePoint) => {
    const sorted = points.map((q, j) => (j === i ? p : q));
    // Keep points in order and apart, like Photoshop.
    const prev = i > 0 ? sorted[i - 1][0] + 1 : 0;
    const next = i < sorted.length - 1 ? sorted[i + 1][0] - 1 : 255;
    sorted[i] = [Math.min(Math.max(p[0], prev), next), p[1]];
    onChange(sorted);
  };

  return (
    <svg
      ref={svg}
      viewBox="-4 -4 263 263"
      role="img"
      aria-label={`${channel} curve`}
      className="aspect-square w-full cursor-crosshair rounded-[4px] border border-[var(--border)] bg-[var(--surface-2)] touch-none"
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget && (e.target as Element).tagName === "circle") return;
        if (points.length >= 14) return;
        const p = toLocal(e);
        const next = [...points, p].sort((a, b) => a[0] - b[0]);
        if (next.some((q, i) => i > 0 && q[0] === next[i - 1][0])) return;
        onChange(next);
        const idx = next.indexOf(p);
        setDrag(idx);
        (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      }}
      onPointerMove={(e) => drag !== null && movePoint(drag, toLocal(e))}
      onPointerUp={() => setDrag(null)}
    >
      {[64, 128, 192].map((v) => (
        <g key={v} stroke="var(--border)" strokeWidth="0.8">
          <line x1={v} y1={0} x2={v} y2={255} />
          <line x1={0} y1={v} x2={255} y2={v} />
        </g>
      ))}
      <line x1={0} y1={255} x2={255} y2={0} stroke="var(--border-strong)" strokeDasharray="3 3" strokeWidth="0.8" />
      <path d={path} fill="none" stroke={CHANNEL_STROKE[channel]} strokeWidth="2" />
      {points.map(([x, y], i) => (
        <circle
          key={i}
          cx={x}
          cy={255 - y}
          r={5}
          fill="var(--surface)"
          stroke={CHANNEL_STROKE[channel]}
          strokeWidth="2"
          style={{ cursor: "move" }}
          onPointerDown={(e) => {
            e.stopPropagation();
            setDrag(i);
            (svg.current as Element | null)?.setPointerCapture?.(e.pointerId);
          }}
          onDoubleClick={() => points.length > 2 && onChange(points.filter((_, j) => j !== i))}
        />
      ))}
    </svg>
  );
};

const LevelsFields = ({ value, onChange }: { value: LevelsChannel; onChange: (v: LevelsChannel) => void }) => (
  <>
    <div className="grid grid-cols-3 gap-2">
      <NumberInput label="Input black" value={value.inBlack} min={0} max={value.inWhite - 2} step={1} integer allowMin onChange={(inBlack) => onChange({ ...value, inBlack })} />
      <NumberInput label="Gamma" value={value.gamma} min={0.1} max={9.99} step={0.01} allowMin onChange={(gamma) => onChange({ ...value, gamma })} />
      <NumberInput label="Input white" value={value.inWhite} min={value.inBlack + 2} max={255} step={1} integer allowMin onChange={(inWhite) => onChange({ ...value, inWhite })} />
    </div>
    <Slider label="Shadows input" value={value.inBlack} min={0} max={253} resetTo={0} onChange={(inBlack) => onChange({ ...value, inBlack: Math.min(inBlack, value.inWhite - 2) })} />
    <Slider label="Midtones (gamma)" value={value.gamma} min={0.1} max={9.99} step={0.01} resetTo={1} onChange={(gamma) => onChange({ ...value, gamma })} />
    <Slider label="Highlights input" value={value.inWhite} min={2} max={255} resetTo={255} onChange={(inWhite) => onChange({ ...value, inWhite: Math.max(inWhite, value.inBlack + 2) })} />
    <div className="grid grid-cols-2 gap-2">
      <Slider label="Output black" value={value.outBlack} min={0} max={255} resetTo={0} onChange={(outBlack) => onChange({ ...value, outBlack })} />
      <Slider label="Output white" value={value.outWhite} min={0} max={255} resetTo={255} onChange={(outWhite) => onChange({ ...value, outWhite })} />
    </div>
  </>
);

const BalanceSliders = ({ value, onChange }: { value: ColorBalanceTone; onChange: (v: ColorBalanceTone) => void }) => {
  const names: [string, string][] = [
    ["Cyan", "Red"],
    ["Magenta", "Green"],
    ["Yellow", "Blue"],
  ];
  return (
    <>
      {names.map(([lo, hi], i) => (
        <Slider
          key={lo}
          label={`${lo} – ${hi}`}
          value={value[i]}
          min={-100}
          max={100}
          resetTo={0}
          onChange={(v) => onChange(value.map((x, j) => (j === i ? v : x)) as ColorBalanceTone)}
        />
      ))}
    </>
  );
};

const MixerSliders = ({ row, onChange }: { row: MixerRow; onChange: (r: MixerRow) => void }) => (
  <>
    {(["Red", "Green", "Blue", "Constant"] as const).map((name, i) => (
      <Slider
        key={name}
        label={name}
        value={row[i]}
        min={-200}
        max={200}
        suffix="%"
        resetTo={0}
        onChange={(v) => onChange(row.map((x, j) => (j === i ? v : x)) as MixerRow)}
      />
    ))}
    <p className="text-[11px] text-[var(--text-faint)]">Total: {row[0] + row[1] + row[2]}%</p>
  </>
);

export interface AdjustmentEditorProps {
  adjustment: Adjustment;
  onChange: (adjustment: Adjustment) => void;
  clip: boolean;
  onClipChange: (clip: boolean) => void;
  /** The histogram of the visible layers beneath, for Auto and Equalize. */
  onSampleBelow?: () => Promise<Histogram | null>;
}

const HDR_PRESETS: { label: string; value: Partial<Extract<Adjustment, { kind: "hdrToning" }>> }[] = [
  { label: "Default", value: { detail: 30, radius: 4, exposure: 0, gamma: 1, shadow: 0, highlight: 0, vibrance: 0, saturation: 20 } },
  { label: "Photorealistic", value: { detail: 30, radius: 6, exposure: 0, gamma: 1, shadow: 20, highlight: 20, vibrance: 15, saturation: 10 } },
  { label: "Surrealistic", value: { detail: 90, radius: 3, exposure: 0, gamma: 0.8, shadow: 40, highlight: 40, vibrance: 40, saturation: 30 } },
  { label: "Monochromatic artistic", value: { detail: 70, radius: 4, exposure: 0, gamma: 1, shadow: 30, highlight: 30, vibrance: 0, saturation: -100 } },
  { label: "Flat", value: { detail: 10, radius: 8, exposure: 0, gamma: 1.2, shadow: 50, highlight: 50, vibrance: -20, saturation: -10 } },
];

/** The Properties panel for a fill or adjustment layer. */
const AdjustmentEditor = ({ adjustment: a, onChange, clip, onClipChange, onSampleBelow }: AdjustmentEditorProps) => {
  const [hueRange, setHueRange] = useState<"master" | HueRange>("master");
  const [autoMethod, setAutoMethod] = useState<AutoMethod>("tone");
  const [status, setStatus] = useState<string | null>(null);
  const cubeInput = useRef<HTMLInputElement>(null);

  /** Run an Auto correction from the layers beneath. */
  const auto = async (apply: (h: Histogram) => void) => {
    if (!onSampleBelow) return;
    setStatus("Reading the layers beneath…");
    const h = await onSampleBelow();
    if (!h || h.total === 0) {
      setStatus("Nothing visible beneath this layer to analyse.");
      return;
    }
    apply(h);
    setStatus(null);
  };
  const autoButton = (apply: (h: Histogram) => void, label = "Auto") =>
    onSampleBelow ? (
      <Button onClick={() => void auto(apply)} title="Analyse the visible layers beneath and correct them">
        {label}
      </Button>
    ) : null;
  const autoOptions = (
    <Select
      label="Auto method"
      value={autoMethod}
      options={[
        { label: "Enhance monochromatic contrast", value: "contrast" },
        { label: "Enhance per channel contrast", value: "tone" },
        { label: "Find dark & light colors", value: "color" },
      ]}
      onChange={(m) => setAutoMethod(m as AutoMethod)}
    />
  );
  const [channel, setChannel] = useState<Channel>("rgb");
  const [tone, setTone] = useState<"shadows" | "midtones" | "highlights">("midtones");
  const [mixOut, setMixOut] = useState<"red" | "green" | "blue">("red");
  const [range, setRange] = useState<SelectiveRange>("reds");
  const def = adjustmentDef(a.kind);
  const set = (patch: Partial<Adjustment>) => onChange({ ...a, ...patch } as Adjustment);

  const body = () => {
    switch (a.kind) {
      case "solidColor":
        return <ColorInput label="Colour" value={a.color} onChange={(color) => set({ color })} />;
      case "gradientFill":
        return (
          <>
            <GradientEditor gradient={a.gradient} onChange={(gradient) => set({ gradient })} />
            <Select
              label="Style"
              value={a.style}
              options={[
                { label: "Linear", value: "linear" },
                { label: "Radial", value: "radial" },
                { label: "Angle", value: "angle" },
                { label: "Reflected", value: "reflected" },
                { label: "Diamond", value: "diamond" },
              ]}
              onChange={(style) => set({ style: style as GradientStyle })}
            />
            {a.style !== "radial" && (
              <Slider label="Angle" value={a.angle} min={-180} max={180} suffix="°" resetTo={90} onChange={(angle) => set({ angle })} />
            )}
            <Slider label="Scale" value={a.scale} min={10} max={150} suffix="%" resetTo={100} onChange={(scale) => set({ scale })} />
            <Toggle label="Reverse" checked={a.reverse} onChange={(reverse) => set({ reverse })} />
          </>
        );
      case "patternFill":
        return <PatternEditor pattern={a.pattern} onChange={(pattern) => set({ pattern })} />;
      case "brightnessContrast":
        return (
          <>
            <Slider label="Brightness" value={a.brightness} min={a.legacy ? -100 : -150} max={a.legacy ? 100 : 150} resetTo={0} onChange={(brightness) => set({ brightness })} />
            <Slider label="Contrast" value={a.contrast} min={a.legacy ? -100 : -50} max={100} resetTo={0} onChange={(contrast) => set({ contrast })} />
            <Toggle label="Use legacy" checked={a.legacy} onChange={(legacy) => set({ legacy })} />
            {autoButton((h) => set({ ...autoBrightnessContrast(h), legacy: false }))}
          </>
        );
      case "levels":
        return (
          <>
            <Select
              label="Preset"
              value=""
              options={[
                { label: "Choose…", value: "" },
                { label: "Default", value: "default" },
                { label: "Darker", value: "darker" },
                { label: "Lighter", value: "lighter" },
                { label: "Increase contrast", value: "contrast" },
                { label: "Midtones brighter", value: "midBright" },
                { label: "Midtones darker", value: "midDark" },
              ]}
              onChange={(key) => {
                const presets: Record<string, Partial<LevelsChannel>> = {
                  default: {},
                  darker: { gamma: 0.75 },
                  lighter: { gamma: 1.35 },
                  contrast: { inBlack: 20, inWhite: 235 },
                  midBright: { gamma: 1.25 },
                  midDark: { gamma: 0.8 },
                };
                if (key in presets) set({ rgb: { ...LEVELS_IDENTITY, ...presets[key] }, red: { ...LEVELS_IDENTITY }, green: { ...LEVELS_IDENTITY }, blue: { ...LEVELS_IDENTITY } });
              }}
            />
            <SegmentedControl label="Channel" value={channel} options={CHANNELS} onChange={setChannel} />
            <LevelsFields value={a[channel]} onChange={(v) => set({ [channel]: v } as Partial<Adjustment>)} />
            <Button onClick={() => set({ [channel]: { ...LEVELS_IDENTITY } } as Partial<Adjustment>)}>Reset {channel === "rgb" ? "RGB" : channel}</Button>
            {onSampleBelow && autoOptions}
            {autoButton((h) => set(autoLevels(h, autoMethod)))}
          </>
        );
      case "curves":
        return (
          <>
            <Select
              label="Preset"
              value=""
              options={[{ label: "Choose…", value: "" }, ...CURVE_PRESETS.map((p) => ({ label: p.label, value: p.label }))]}
              onChange={(label) => {
                const p = CURVE_PRESETS.find((x) => x.label === label);
                if (p) set({ [channel]: p.points.map((q) => [...q] as CurvePoint) } as Partial<Adjustment>);
              }}
            />
            <SegmentedControl label="Channel" value={channel} options={CHANNELS} onChange={setChannel} />
            <CurveGraph points={a[channel]} channel={channel} onChange={(pts) => set({ [channel]: pts } as Partial<Adjustment>)} />
            <p className="text-[11px] leading-snug text-[var(--text-faint)]">
              Click the graph to add a point, drag to shape the curve, double-click a point to remove it.
            </p>
            <Button onClick={() => set({ [channel]: CURVE_IDENTITY.map((q) => [...q] as CurvePoint) } as Partial<Adjustment>)}>
              Reset {channel === "rgb" ? "RGB" : channel}
            </Button>
            {onSampleBelow && autoOptions}
            {autoButton((h) => set(autoCurves(h, autoMethod)))}
          </>
        );
      case "exposure":
        return (
          <>
            <Slider label="Exposure" value={a.exposure} min={-5} max={5} step={0.01} resetTo={0} onChange={(exposure) => set({ exposure })} />
            <Slider label="Offset" value={a.offset} min={-0.5} max={0.5} step={0.001} resetTo={0} onChange={(offset) => set({ offset })} />
            <Slider label="Gamma correction" value={a.gamma} min={0.01} max={9.99} step={0.01} resetTo={1} onChange={(gamma) => set({ gamma })} />
          </>
        );
      case "vibrance":
        return (
          <>
            <Slider label="Vibrance" value={a.vibrance} min={-100} max={100} resetTo={0} onChange={(vibrance) => set({ vibrance })} />
            <Slider label="Saturation" value={a.saturation} min={-100} max={100} resetTo={0} onChange={(saturation) => set({ saturation })} />
          </>
        );
      case "hueSaturation": {
        const editing = a.colorize || hueRange === "master" ? null : hueRange;
        const v: HslShift = editing ? a.ranges?.[editing] ?? { hue: 0, saturation: 0, lightness: 0 } : a;
        const setV = (patch: Partial<HslShift>) =>
          editing
            ? set({ ranges: { ...a.ranges, [editing]: { ...v, ...patch } } })
            : set(patch);
        return (
          <>
            <Select
              label="Preset"
              value=""
              options={[{ label: "Choose…", value: "" }, ...HUE_SAT_PRESETS.map((p) => ({ label: p.label, value: p.label }))]}
              onChange={(label) => {
                const p = HUE_SAT_PRESETS.find((x) => x.label === label);
                if (p) set(p.value);
              }}
            />
            {!a.colorize && (
              <Select
                label="Range"
                value={hueRange}
                options={[{ label: "Master", value: "master" }, ...HUE_RANGES.map((r) => ({ label: r.label, value: r.key }))]}
                onChange={(r) => setHueRange(r as "master" | HueRange)}
              />
            )}
            <Slider label="Hue" value={v.hue} min={a.colorize ? 0 : -180} max={a.colorize ? 360 : 180} suffix="°" resetTo={0} onChange={(hue) => setV({ hue })} />
            <Slider label="Saturation" value={v.saturation} min={a.colorize ? 0 : -100} max={100} resetTo={a.colorize ? 25 : 0} onChange={(saturation) => setV({ saturation })} />
            <Slider label="Lightness" value={v.lightness} min={-100} max={100} resetTo={0} onChange={(lightness) => setV({ lightness })} />
            {editing && (
              <p className="text-[11px] leading-snug text-[var(--text-faint)]">
                Only {HUE_RANGES.find((r) => r.key === editing)?.label.toLowerCase()} change; neighbouring hues blend in gradually.
              </p>
            )}
            <Toggle
              label="Colorize"
              checked={a.colorize}
              onChange={(colorize) => set(colorize ? { colorize, saturation: 25, hue: a.hue < 0 ? a.hue + 360 : a.hue } : { colorize, hue: a.hue > 180 ? a.hue - 360 : a.hue })}
            />
          </>
        );
      }
      case "colorBalance":
        return (
          <>
            <SegmentedControl
              label="Tone"
              value={tone}
              options={[
                { label: "Shadows", value: "shadows" as const },
                { label: "Midtones", value: "midtones" as const },
                { label: "Highlights", value: "highlights" as const },
              ]}
              onChange={setTone}
            />
            <BalanceSliders value={a[tone]} onChange={(v) => set({ [tone]: v } as Partial<Adjustment>)} />
            <Toggle label="Preserve luminosity" checked={a.preserveLuminosity} onChange={(preserveLuminosity) => set({ preserveLuminosity })} />
          </>
        );
      case "blackWhite": {
        const sliders: [keyof typeof a & string, string][] = [
          ["reds", "Reds"],
          ["yellows", "Yellows"],
          ["greens", "Greens"],
          ["cyans", "Cyans"],
          ["blues", "Blues"],
          ["magentas", "Magentas"],
        ];
        return (
          <>
            <Select
              label="Preset"
              value=""
              options={[{ label: "Choose…", value: "" }, ...BW_PRESETS.map((p) => ({ label: p.label, value: p.label }))]}
              onChange={(label) => {
                const p = BW_PRESETS.find((x) => x.label === label);
                if (!p) return;
                const [reds, yellows, greens, cyans, blues, magentas] = p.values;
                set({ reds, yellows, greens, cyans, blues, magentas });
              }}
            />
            {sliders.map(([key, label]) => (
              <Slider
                key={key}
                label={label}
                value={a[key] as number}
                min={-200}
                max={300}
                suffix="%"
                resetTo={BW_PRESETS[0].values[sliders.findIndex(([k]) => k === key)]}
                onChange={(v) => set({ [key]: v } as Partial<Adjustment>)}
              />
            ))}
            <Toggle label="Tint" checked={a.tint} onChange={(tint) => set({ tint })} />
            {a.tint && <ColorInput label="Tint colour" value={a.tintColor} onChange={(tintColor) => set({ tintColor })} />}
          </>
        );
      }
      case "photoFilter":
        return (
          <>
            <Select
              label="Filter"
              value={PHOTO_FILTERS.find((f) => f.color === a.color)?.color ?? ""}
              options={[{ label: "Custom colour", value: "" }, ...PHOTO_FILTERS.map((f) => ({ label: f.label, value: f.color }))]}
              onChange={(color) => color && set({ color })}
            />
            <ColorInput label="Colour" value={a.color} onChange={(color) => set({ color })} />
            <Slider label="Density" value={a.density} min={0} max={100} suffix="%" resetTo={25} onChange={(density) => set({ density })} />
            <Toggle label="Preserve luminosity" checked={a.preserveLuminosity} onChange={(preserveLuminosity) => set({ preserveLuminosity })} />
          </>
        );
      case "channelMixer":
        return (
          <>
            <Toggle label="Monochrome" checked={a.monochrome} onChange={(monochrome) => set(monochrome ? { monochrome, red: [40, 40, 20, 0] } : { monochrome })} />
            {!a.monochrome && (
              <SegmentedControl
                label="Output channel"
                value={mixOut}
                options={[
                  { label: "Red", value: "red" as const },
                  { label: "Green", value: "green" as const },
                  { label: "Blue", value: "blue" as const },
                ]}
                onChange={setMixOut}
              />
            )}
            <MixerSliders
              row={a[a.monochrome ? "red" : mixOut]}
              onChange={(row) => set({ [a.monochrome ? "red" : mixOut]: row } as Partial<Adjustment>)}
            />
          </>
        );
      case "colorLookup":
        return (
          <>
            <Select
              label="Look"
              value={a.look}
              options={[
                ...LOOKS.map((l) => ({ label: l.label, value: l.key })),
                ...(a.custom ? [{ label: `${a.custom.name} (loaded)`, value: "custom" }] : []),
              ]}
              onChange={(look) => set({ look })}
            />
            <Slider label="Strength" value={a.strength} min={0} max={100} suffix="%" resetTo={100} onChange={(strength) => set({ strength })} />
            <input
              ref={cubeInput}
              type="file"
              accept=".cube"
              className="hidden"
              aria-label="3D LUT file"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                try {
                  const custom = fitCube(parseCube(await file.text()), file.name.replace(/\.cube$/i, ""));
                  set({ look: "custom", custom });
                  setStatus(null);
                } catch (err) {
                  setStatus(err instanceof Error ? err.message : "Could not read that file.");
                }
              }}
            />
            <Button onClick={() => cubeInput.current?.click()}>Load 3D LUT (.cube)…</Button>
          </>
        );
      case "invert":
        return <p className="text-[11px] text-[var(--text-dim)]">Inverts every colour beneath this layer. No settings.</p>;
      case "posterize":
        return <Slider label="Levels" value={a.levels} min={2} max={255} resetTo={4} onChange={(levels) => set({ levels })} />;
      case "threshold":
        return <Slider label="Threshold level" value={a.level} min={1} max={255} resetTo={128} onChange={(level) => set({ level })} />;
      case "gradientMap":
        return (
          <>
            <GradientEditor gradient={a.gradient} onChange={(gradient) => set({ gradient })} label="Gradient used for mapping" />
            <Toggle label="Reverse" checked={a.reverse} onChange={(reverse) => set({ reverse })} />
            <p className="text-[11px] leading-snug text-[var(--text-faint)]">
              Shadows take the left end of the gradient, highlights the right.
            </p>
          </>
        );
      case "selectiveColor": {
        const values = a.ranges[range];
        return (
          <>
            <Select label="Colours" value={range} options={SELECTIVE_RANGES.map((r) => ({ label: r.label, value: r.key }))} onChange={(r) => setRange(r as SelectiveRange)} />
            {(["Cyan", "Magenta", "Yellow", "Black"] as const).map((name, i) => (
              <Slider
                key={name}
                label={name}
                value={values[i]}
                min={-100}
                max={100}
                suffix="%"
                resetTo={0}
                onChange={(v) =>
                  set({ ranges: { ...a.ranges, [range]: values.map((x, j) => (j === i ? v : x)) as [number, number, number, number] } })
                }
              />
            ))}
            <SegmentedControl
              label="Method"
              value={a.relative ? "relative" : "absolute"}
              options={[
                { label: "Relative", value: "relative" },
                { label: "Absolute", value: "absolute" },
              ]}
              onChange={(m) => set({ relative: m === "relative" })}
            />
          </>
        );
      }
      case "shadowsHighlights":
        return (
          <>
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Shadows</h5>
            <Slider label="Shadows amount" value={a.shadows} min={0} max={100} suffix="%" resetTo={35} onChange={(shadows) => set({ shadows })} />
            <Slider label="Shadows tone" value={a.shadowTone ?? 50} min={1} max={100} suffix="%" resetTo={50} onChange={(shadowTone) => set({ shadowTone })} />
            <Slider label="Shadows radius" value={a.shadowRadius ?? 8} min={0} max={50} step={0.5} suffix="mm" resetTo={8} onChange={(shadowRadius) => set({ shadowRadius })} />
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Highlights</h5>
            <Slider label="Highlights amount" value={a.highlights} min={0} max={100} suffix="%" resetTo={0} onChange={(highlights) => set({ highlights })} />
            <Slider label="Highlights tone" value={a.highlightTone ?? 50} min={1} max={100} suffix="%" resetTo={50} onChange={(highlightTone) => set({ highlightTone })} />
            <Slider label="Highlights radius" value={a.highlightRadius ?? 8} min={0} max={50} step={0.5} suffix="mm" resetTo={8} onChange={(highlightRadius) => set({ highlightRadius })} />
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Adjustments</h5>
            <Slider label="Color correction" value={a.colorCorrection ?? 20} min={-100} max={100} resetTo={20} onChange={(colorCorrection) => set({ colorCorrection })} />
            <Slider label="Midtone contrast" value={a.midtoneContrast} min={-100} max={100} resetTo={0} onChange={(midtoneContrast) => set({ midtoneContrast })} />
          </>
        );
      case "desaturate":
        return <p className="text-[11px] text-[var(--text-dim)]">Turns everything beneath to greys of equal luminance. No settings.</p>;
      case "replaceColor":
        return (
          <>
            <ColorInput label="Colour to replace" value={a.color} onChange={(color) => set({ color })} />
            <Slider label="Fuzziness" value={a.fuzziness} min={0} max={200} resetTo={40} onChange={(fuzziness) => set({ fuzziness })} />
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Replacement</h5>
            <Slider label="Hue" value={a.hue} min={-180} max={180} suffix="°" resetTo={0} onChange={(hue) => set({ hue })} />
            <Slider label="Saturation" value={a.saturation} min={-100} max={100} resetTo={0} onChange={(saturation) => set({ saturation })} />
            <Slider label="Lightness" value={a.lightness} min={-100} max={100} resetTo={0} onChange={(lightness) => set({ lightness })} />
          </>
        );
      case "equalize":
        return (
          <>
            <p className="text-[11px] leading-snug text-[var(--text-dim)]">
              Spreads the brightness of the layers beneath evenly across the range. Recalculate after changing them.
            </p>
            {autoButton((h) => set({ lut: equalizeLut(h) }), "Recalculate from layers beneath")}
          </>
        );
      case "hdrToning":
        return (
          <>
            <Select
              label="Preset"
              value=""
              options={[{ label: "Choose…", value: "" }, ...HDR_PRESETS.map((p) => ({ label: p.label, value: p.label }))]}
              onChange={(label) => {
                const p = HDR_PRESETS.find((x) => x.label === label);
                if (p) set(p.value);
              }}
            />
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Edge glow</h5>
            <Slider label="Radius" value={a.radius} min={0} max={30} step={0.5} suffix="mm" resetTo={4} onChange={(radius) => set({ radius })} />
            <Slider label="Strength (detail)" value={a.detail} min={0} max={100} suffix="%" resetTo={30} onChange={(detail) => set({ detail })} />
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Tone and detail</h5>
            <Slider label="Gamma" value={a.gamma} min={0.1} max={2} step={0.01} resetTo={1} onChange={(gamma) => set({ gamma })} />
            <Slider label="Exposure" value={a.exposure} min={-5} max={5} step={0.05} resetTo={0} onChange={(exposure) => set({ exposure })} />
            <Slider label="Shadow" value={a.shadow} min={-100} max={100} suffix="%" resetTo={0} onChange={(shadow) => set({ shadow })} />
            <Slider label="Highlight" value={a.highlight} min={-100} max={100} suffix="%" resetTo={0} onChange={(highlight) => set({ highlight })} />
            <h5 className="text-[11px] font-semibold text-[var(--text-dim)]">Advanced</h5>
            <Slider label="Vibrance" value={a.vibrance} min={-100} max={100} resetTo={0} onChange={(vibrance) => set({ vibrance })} />
            <Slider label="Saturation" value={a.saturation} min={-100} max={100} resetTo={20} onChange={(saturation) => set({ saturation })} />
          </>
        );
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <h4 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{def.label}</h4>
      {body()}
      {status && (
        <p role="status" className="text-[11px] leading-snug text-[var(--text-dim)]">
          {status}
        </p>
      )}
      <div className="flex flex-col gap-2 border-t border-[var(--border)] pt-3">
        {!def.fill && (
          <Toggle label="Clip to layer below (affect only that layer)" checked={clip} onChange={onClipChange} />
        )}
        <Button onClick={() => onChange(createAdjustment(a.kind))}>Reset to defaults</Button>
      </div>
    </div>
  );
};

export default AdjustmentEditor;
