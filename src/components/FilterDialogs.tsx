import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { BlendMode, FilterSettings, ReduceNoiseChannel } from "../types";
import { Modal } from "./Dialogs";
import { Button, NumberInput, SegmentedControl, Select, Slider } from "./controls";
import type { Pixels } from "../lib/filters";
import { applyFilterStack, defaultSettings, FILTER_LIMITS, filterDef } from "../lib/filters";
import { BLEND_MODE_GROUPS } from "../lib/layerStyle";
import { context2d } from "../lib/selection/pixels";

const Actions = ({ children }: { children: ReactNode }) => <div className="mt-4 flex justify-end gap-2">{children}</div>;

/* -------------------------------------------------------------------------
 * The preview square: the filter on a patch of the layer, at 100 %
 * ---------------------------------------------------------------------- */

export const PREVIEW_SIZE = 168;

const PreviewSquare = ({ sample, settings, below }: { sample: Pixels | null; settings: FilterSettings; below?: FilterSettings[] }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !sample) return;
    setBusy(true);
    const timer = window.setTimeout(() => {
      const ctx = context2d(canvas);
      if (!ctx) return setBusy(false);
      const stack = [...(below ?? []), settings].map((s) => ({ settings: s, blendMode: "normal" as BlendMode, opacity: 100 }));
      const out = applyFilterStack(sample, stack);
      const data = ctx.createImageData(out.width, out.height);
      data.data.set(out.data);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.putImageData(data, 0, 0);
      setBusy(false);
    }, 30);
    return () => window.clearTimeout(timer);
  }, [sample, settings, below]);
  return (
    <figure className="flex flex-col items-center gap-1">
      <div
        className="relative overflow-hidden rounded-[var(--radius)] border border-[var(--border)]"
        style={{
          width: PREVIEW_SIZE,
          height: PREVIEW_SIZE,
          // A checkerboard behind see-through pixels, as Photoshop shows them.
          backgroundImage:
            "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
          backgroundSize: "12px 12px",
          backgroundPosition: "0 0,0 6px,6px -6px,-6px 0",
          backgroundColor: "#fff",
        }}
      >
        {sample ? (
          <canvas
            ref={ref}
            width={sample.width}
            height={sample.height}
            aria-label="Filter preview at 100 %"
            role="img"
            style={{ width: sample.width, height: sample.height, imageRendering: "pixelated" }}
          />
        ) : (
          <span className="flex h-full items-center justify-center px-3 text-center text-[10.5px] text-[var(--text-faint)]">
            Preview unavailable here — the canvas shows the result.
          </span>
        )}
      </div>
      <figcaption className="text-[10px] text-[var(--text-faint)]">{busy ? "Rendering…" : "100 %"}</figcaption>
    </figure>
  );
};

/* -------------------------------------------------------------------------
 * The filter dialog
 * ---------------------------------------------------------------------- */

const PctSlider = ({ label, value, onChange, resetTo }: { label: string; value: number; onChange: (v: number) => void; resetTo?: number }) => (
  <Slider label={label} value={value} min={0} max={100} step={1} suffix=" %" onChange={(v) => onChange(Math.round(v))} resetTo={resetTo} />
);

const RadiusInput = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => (
  <div className="flex flex-col gap-2">
    <NumberInput
      label="Radius"
      suffix="px"
      value={value}
      min={FILTER_LIMITS.radius.min}
      allowMin
      max={FILTER_LIMITS.radius.max}
      step={1}
      integer
      onChange={(v) => onChange(Math.round(v))}
      hint="Document pixels: 1 px = 1/300 inch."
    />
    <Slider label="Radius" value={Math.min(value, 100)} min={1} max={100} step={1} suffix=" px" onChange={(v) => onChange(Math.round(v))} />
  </div>
);

const ReduceNoiseControls = ({
  s,
  set,
}: {
  s: Extract<FilterSettings, { kind: "reduceNoise" }>;
  set: (patch: Partial<Extract<FilterSettings, { kind: "reduceNoise" }>>) => void;
}) => {
  const [mode, setMode] = useState<"basic" | "advanced">(s.perChannel ? "advanced" : "basic");
  const [tab, setTab] = useState<"overall" | "perChannel">("overall");
  const [channel, setChannel] = useState<"red" | "green" | "blue">("blue");
  const zero: ReduceNoiseChannel = { strength: 0, preserveDetails: 0 };
  const pc = s.perChannel ?? { red: zero, green: zero, blue: zero };
  const setChannelValue = (patch: Partial<ReduceNoiseChannel>) => {
    const next = { ...pc, [channel]: { ...pc[channel], ...patch } };
    const any = [next.red, next.green, next.blue].some((c) => c.strength > 0);
    set({ perChannel: any ? next : undefined });
  };
  const defaults = defaultSettings("reduceNoise") as typeof s;
  const overall = (
    <>
      <Slider label="Strength" value={s.strength} min={0} max={10} step={1} onChange={(v) => set({ strength: Math.round(v) })} resetTo={defaults.strength} />
      <PctSlider label="Preserve Details" value={s.preserveDetails} onChange={(v) => set({ preserveDetails: v })} resetTo={defaults.preserveDetails} />
      <PctSlider label="Reduce Color Noise" value={s.reduceColorNoise} onChange={(v) => set({ reduceColorNoise: v })} resetTo={defaults.reduceColorNoise} />
      <PctSlider label="Sharpen Details" value={s.sharpenDetails} onChange={(v) => set({ sharpenDetails: v })} resetTo={defaults.sharpenDetails} />
      <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
        <input type="checkbox" checked={s.removeJpegArtifact} onChange={(e) => set({ removeJpegArtifact: e.target.checked })} />
        Remove JPEG Artifact
      </label>
    </>
  );
  return (
    <div className="flex flex-col gap-3">
      <SegmentedControl
        label="Mode"
        value={mode}
        onChange={(m) => {
          setMode(m);
          if (m === "basic") setTab("overall");
        }}
        options={[
          { label: "Basic", value: "basic" },
          { label: "Advanced", value: "advanced" },
        ]}
      />
      {mode === "advanced" && (
        <SegmentedControl
          label="Settings for"
          value={tab}
          onChange={setTab}
          options={[
            { label: "Overall", value: "overall" },
            { label: "Per Channel", value: "perChannel" },
          ]}
        />
      )}
      {tab === "overall" ? (
        overall
      ) : (
        <>
          <Select
            label="Channel"
            value={channel}
            onChange={setChannel}
            options={[
              { label: "Red", value: "red" },
              { label: "Green", value: "green" },
              { label: "Blue", value: "blue" },
            ]}
          />
          <Slider label="Strength" value={pc[channel].strength} min={0} max={10} step={1} onChange={(v) => setChannelValue({ strength: Math.round(v) })} resetTo={0} />
          <PctSlider label="Preserve Details" value={pc[channel].preserveDetails} onChange={(v) => setChannelValue({ preserveDetails: v })} resetTo={0} />
          <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            Noise often sits in one channel — usually blue. Smoothing just that channel keeps detail in the others.
          </p>
        </>
      )}
    </div>
  );
};

export interface FilterDialogProps {
  settings: FilterSettings;
  /** Where it applies, for the subtitle: "Smart filter on “Logo”". */
  target: string;
  /** A patch of the layer at 100 %, for the preview square (null while loading or where pixels can't be read). */
  sample: Pixels | null;
  /** Filters beneath this one, already applied to what the preview shows. */
  below?: FilterSettings[];
  preview: boolean;
  onPreviewChange: (on: boolean) => void;
  /** Every change, for the canvas preview. */
  onChange: (settings: FilterSettings) => void;
  onOk: (settings: FilterSettings) => void;
  onCancel: () => void;
}

/** Filter ▸ Noise ▸ Add Noise… / Dust & Scratches… / Median… / Reduce Noise… */
export const FilterDialog = ({ settings: initial, target, sample, below, preview, onPreviewChange, onChange, onOk, onCancel }: FilterDialogProps) => {
  const [s, setS] = useState<FilterSettings>(initial);
  const def = filterDef(initial.kind);
  const update = (next: FilterSettings) => {
    setS(next);
    onChange(next);
  };
  const set = <K extends FilterSettings["kind"]>(patch: Partial<Extract<FilterSettings, { kind: K }>>) => update({ ...s, ...patch } as FilterSettings);

  let controls: ReactNode = null;
  switch (s.kind) {
    case "addNoise":
      controls = (
        <div className="flex flex-col gap-3">
          <NumberInput
            label="Amount"
            suffix="%"
            value={s.amount}
            min={FILTER_LIMITS.amount.min}
            allowMin
            max={FILTER_LIMITS.amount.max}
            step={0.1}
            onChange={(v) => set<"addNoise">({ amount: Math.round(v * 10) / 10 })}
          />
          <Slider label="Amount" value={s.amount} min={0.1} max={400} step={0.1} suffix=" %" onChange={(v) => set<"addNoise">({ amount: Math.round(v * 10) / 10 })} resetTo={12.5} />
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-[11px] font-medium text-[var(--text-dim)]">Distribution</legend>
            {(["uniform", "gaussian"] as const).map((d) => (
              <label key={d} className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
                <input type="radio" name="noise-distribution" checked={s.distribution === d} onChange={() => set<"addNoise">({ distribution: d })} />
                {d === "uniform" ? "Uniform" : "Gaussian"}
              </label>
            ))}
          </fieldset>
          <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
            <input type="checkbox" checked={s.monochromatic} onChange={(e) => set<"addNoise">({ monochromatic: e.target.checked })} />
            Monochromatic
          </label>
        </div>
      );
      break;
    case "dustScratches":
      controls = (
        <div className="flex flex-col gap-3">
          <RadiusInput value={s.radius} onChange={(radius) => set<"dustScratches">({ radius })} />
          <NumberInput
            label="Threshold"
            suffix="levels"
            value={s.threshold}
            min={0}
            allowMin
            max={255}
            step={1}
            integer
            onChange={(v) => set<"dustScratches">({ threshold: Math.round(v) })}
          />
          <Slider label="Threshold" value={s.threshold} min={0} max={255} step={1} onChange={(v) => set<"dustScratches">({ threshold: Math.round(v) })} resetTo={0} />
        </div>
      );
      break;
    case "median":
      controls = <RadiusInput value={s.radius} onChange={(radius) => set<"median">({ radius })} />;
      break;
    case "reduceNoise":
      controls = <ReduceNoiseControls s={s} set={(patch) => set<"reduceNoise">(patch)} />;
      break;
    case "despeckle":
      controls = <p className="text-[11px] text-[var(--text-dim)]">Despeckle has no settings.</p>;
      break;
  }

  return (
    <Modal title={def.label} onClose={onCancel} width={s.kind === "reduceNoise" ? "34rem" : "30rem"}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onOk(s);
        }}
      >
        <p className="mb-3 text-[10.5px] leading-relaxed text-[var(--text-faint)]">
          {target}. {def.description}
        </p>
        <div className="flex gap-4">
          <PreviewSquare sample={sample} settings={s} below={below} />
          <div className="min-w-0 flex-1">{controls}</div>
        </div>
        <div className="mt-4 flex items-center justify-between gap-2">
          <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
            <input type="checkbox" checked={preview} onChange={(e) => onPreviewChange(e.target.checked)} />
            Preview
          </label>
          <div className="flex gap-2">
            <Button
              onClick={() => {
                const fresh = defaultSettings(s.kind);
                // Keep the grain: "Reset" restores settings, not the random pattern.
                update(s.kind === "addNoise" && fresh.kind === "addNoise" ? { ...fresh, seed: s.seed } : fresh);
              }}
              title="Back to Photoshop's default settings"
            >
              Reset
            </Button>
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="submit" variant="primary">
              OK
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};

/* -------------------------------------------------------------------------
 * Smart filter blending options
 * ---------------------------------------------------------------------- */

/** Double-click the blending icon on a smart filter: its mode and opacity. */
export const SmartFilterBlendingDialog = ({
  name,
  mode: initialMode,
  opacity: initialOpacity,
  preview,
  onPreviewChange,
  onChange,
  onOk,
  onCancel,
}: {
  name: string;
  mode: BlendMode;
  opacity: number;
  preview: boolean;
  onPreviewChange: (on: boolean) => void;
  onChange: (mode: BlendMode, opacity: number) => void;
  onOk: (mode: BlendMode, opacity: number) => void;
  onCancel: () => void;
}) => {
  const [mode, setMode] = useState(initialMode);
  const [opacity, setOpacity] = useState(initialOpacity);
  return (
    <Modal title={`Blending Options (${name})`} onClose={onCancel} width="22rem">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onOk(mode, opacity);
        }}
        className="flex flex-col gap-3"
      >
        <Select
          label="Mode"
          value={mode}
          onChange={(m) => {
            setMode(m);
            onChange(m, opacity);
          }}
          options={BLEND_MODE_GROUPS.flat().map((m) => ({ label: m.label, value: m.mode }))}
        />
        <NumberInput
          label="Opacity"
          suffix="%"
          value={opacity}
          min={0}
          allowMin
          max={100}
          step={1}
          integer
          onChange={(v) => {
            setOpacity(Math.round(v));
            onChange(mode, Math.round(v));
          }}
        />
        <Slider
          label="Opacity"
          value={opacity}
          min={0}
          max={100}
          step={1}
          suffix=" %"
          onChange={(v) => {
            setOpacity(Math.round(v));
            onChange(mode, Math.round(v));
          }}
          resetTo={100}
        />
        <div className="mt-1 flex items-center justify-between">
          <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
            <input type="checkbox" checked={preview} onChange={(e) => onPreviewChange(e.target.checked)} />
            Preview
          </label>
          <div className="flex gap-2">
            <Button onClick={onCancel}>Cancel</Button>
            <Button type="submit" variant="primary">
              OK
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};

/* -------------------------------------------------------------------------
 * "This layer must be rasterized or converted to a smart object"
 * ---------------------------------------------------------------------- */

export const ConvertForFilterDialog = ({
  layerKind,
  onSmart,
  onRasterize,
  onCancel,
}: {
  layerKind: "type" | "shape" | "fill";
  onSmart: () => void;
  onRasterize: () => void;
  onCancel: () => void;
}) => (
  <Modal title="Smart object or rasterize?" onClose={onCancel} width="26rem">
    <p className="text-[11.5px] leading-relaxed text-[var(--text-dim)]">
      This {layerKind} layer must be converted to a smart object or rasterized before a filter can run on it.
    </p>
    <ul className="mt-2 list-disc pl-5 text-[11px] leading-relaxed text-[var(--text-faint)]">
      <li>
        <strong className="text-[var(--text-dim)]">Convert to Smart Object</strong> keeps the layer editable; the filter is added as a smart filter you
        can change or remove later.
      </li>
      <li>
        <strong className="text-[var(--text-dim)]">Rasterize</strong> turns it into pixels for good
        {layerKind === "type" ? " — the text will no longer be editable" : ""}.
      </li>
    </ul>
    <Actions>
      <Button onClick={onCancel}>Cancel</Button>
      <Button onClick={onRasterize}>Rasterize</Button>
      <Button variant="primary" onClick={onSmart}>
        Convert to Smart Object
      </Button>
    </Actions>
  </Modal>
);

