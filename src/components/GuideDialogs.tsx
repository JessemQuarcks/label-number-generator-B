import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import type { Guide, Unit } from "../types";
import { Modal } from "./Dialogs";
import { Button, ColorInput, NumberInput, SegmentedControl, Select, Toggle } from "./controls";
import type { GuideLayout, GuideOrientation, GuidePrefs, GuideTrack } from "../lib/guides";
import {
  DEFAULT_GUIDE_LAYOUT,
  GUIDE_COLORS,
  GUIDE_LAYOUT_PRESETS,
  layoutGuides,
  makeGuide,
} from "../lib/guides";
import { fromMm, round, stepFor, toMm } from "../lib/units";

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="mt-4 flex justify-end gap-2">{children}</div>
);

const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{children}</h3>
);

/** A length field shown in the design's unit and reported in mm. */
const LengthInput = ({
  label,
  mm,
  unit,
  onChange,
  min = 0,
  allowMin = true,
}: {
  label: string;
  mm: number;
  unit: Unit;
  onChange: (mm: number) => void;
  min?: number;
  allowMin?: boolean;
}) => (
  <NumberInput
    label={label}
    suffix={unit}
    value={round(fromMm(mm, unit), 3)}
    min={min}
    allowMin={allowMin}
    max={10000}
    step={stepFor(unit)}
    onChange={(v) => onChange(toMm(v, unit))}
  />
);

const COLOR_OPTIONS = (fallbackLabel: string) => [
  { label: fallbackLabel, value: "" },
  ...GUIDE_COLORS,
  { label: "Custom…", value: "custom" },
];

/**
 * View ▸ Guides ▸ New Guide… — and, for an existing guide (double-click),
 * Edit Guide. Previews on the canvas as the values change.
 */
export const NewGuideDialog = ({
  unit,
  guide,
  onPreview,
  onApply,
  onClose,
}: {
  unit: Unit;
  /** The guide being edited, if any. */
  guide?: Guide;
  onPreview: (guides: Guide[] | null) => void;
  onApply: (guide: { orientation: GuideOrientation; position: number; color?: string }) => void;
  onClose: () => void;
}) => {
  const [orientation, setOrientation] = useState<GuideOrientation>(guide?.orientation ?? "vertical");
  const [position, setPosition] = useState(guide?.position ?? 0);
  const [color, setColor] = useState(guide?.color ?? "");
  const [custom, setCustom] = useState(!!guide?.color && !GUIDE_COLORS.some((c) => c.value === guide.color));

  useEffect(() => {
    onPreview([makeGuide(orientation, position, { color: color || undefined })]);
  }, [orientation, position, color, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  return (
    <Modal title={guide ? "Edit guide" : "New guide"} onClose={onClose} width="22rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onApply({ orientation, position, color: /^#[0-9a-f]{6}$/i.test(color) ? color : undefined });
          onClose();
        }}
      >
        <SegmentedControl
          label="Orientation"
          value={orientation}
          options={[
            { label: "Horizontal", value: "horizontal" },
            { label: "Vertical", value: "vertical" },
          ]}
          onChange={setOrientation}
        />
        <LengthInput
          label={orientation === "vertical" ? "Position (from left)" : "Position (from top)"}
          mm={position}
          unit={unit}
          min={-10000}
          onChange={setPosition}
        />
        <Select
          label="Color"
          value={custom ? "custom" : color}
          options={COLOR_OPTIONS("Default (Guide options)")}
          onChange={(v) => {
            if (v === "custom") {
              setCustom(true);
              if (!color) setColor("#00c8ff");
            } else {
              setCustom(false);
              setColor(v);
            }
          }}
        />
        {custom && <ColorInput label="Custom color" value={color} onChange={setColor} />}
        <Actions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            OK
          </Button>
        </Actions>
      </form>
    </Modal>
  );
};

const TrackFields = ({
  title,
  track,
  unit,
  sizeLabel,
  onChange,
}: {
  title: string;
  track: GuideTrack;
  unit: Unit;
  sizeLabel: string;
  onChange: (track: GuideTrack) => void;
}) => (
  <div className="flex flex-col gap-2">
    <Toggle label={title} checked={track.enabled} onChange={(enabled) => onChange({ ...track, enabled })} />
    {track.enabled && (
      <div className="grid grid-cols-3 gap-2">
        <NumberInput
          label="Number"
          value={track.count}
          integer
          min={1}
          allowMin
          max={100}
          step={1}
          onChange={(count) => onChange({ ...track, count })}
        />
        <LengthInput label={sizeLabel} mm={track.size} unit={unit} onChange={(size) => onChange({ ...track, size })} />
        <LengthInput label="Gutter" mm={track.gutter} unit={unit} onChange={(gutter) => onChange({ ...track, gutter })} />
      </div>
    )}
  </div>
);

/**
 * View ▸ Guides ▸ New Guide Layout… — columns, rows and margins, as in
 * Photoshop. Width/height 0 divides the space evenly.
 */
export const GuideLayoutDialog = ({
  unit,
  width,
  height,
  onPreview,
  onApply,
  onClose,
}: {
  unit: Unit;
  /** Label size, mm. */
  width: number;
  height: number;
  onPreview: (guides: Guide[] | null) => void;
  onApply: (layout: GuideLayout) => void;
  onClose: () => void;
}) => {
  const [layout, setLayout] = useState<GuideLayout>(DEFAULT_GUIDE_LAYOUT);
  const [preset, setPreset] = useState("Default");
  const [showPreview, setShowPreview] = useState(true);
  const patch = (p: Partial<GuideLayout>) => {
    setPreset("Custom");
    setLayout((l) => ({ ...l, ...p }));
  };
  const count = layoutGuides(layout, width, height).length;

  useEffect(() => {
    onPreview(showPreview ? layoutGuides(layout, width, height) : null);
  }, [layout, width, height, showPreview, onPreview]);
  useEffect(() => () => onPreview(null), [onPreview]);

  const m = layout.margin;
  return (
    <Modal title="New guide layout" onClose={onClose} width="28rem">
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          onApply(layout);
          onClose();
        }}
      >
        <Select
          label="Preset"
          value={preset}
          options={[
            ...GUIDE_LAYOUT_PRESETS.map((p) => ({ label: p.label, value: p.label })),
            ...(preset === "Custom" ? [{ label: "Custom", value: "Custom" }] : []),
          ]}
          onChange={(v) => {
            const found = GUIDE_LAYOUT_PRESETS.find((p) => p.label === v);
            if (!found) return;
            setPreset(v);
            setLayout({ ...found.layout, clearExisting: layout.clearExisting });
          }}
        />
        <TrackFields
          title="Columns"
          track={layout.columns}
          unit={unit}
          sizeLabel="Width"
          onChange={(columns) => patch({ columns })}
        />
        <TrackFields title="Rows" track={layout.rows} unit={unit} sizeLabel="Height" onChange={(rows) => patch({ rows })} />
        <div className="flex flex-col gap-2">
          <Toggle label="Margin" checked={m.enabled} onChange={(enabled) => patch({ margin: { ...m, enabled } })} />
          {m.enabled && (
            <div className="grid grid-cols-4 gap-2">
              {(["top", "left", "bottom", "right"] as const).map((side) => (
                <LengthInput
                  key={side}
                  label={side[0].toUpperCase() + side.slice(1)}
                  mm={m[side]}
                  unit={unit}
                  onChange={(v) => patch({ margin: { ...m, [side]: v } })}
                />
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <Heading>Options</Heading>
          <Toggle label="Center columns" checked={layout.center} onChange={(center) => patch({ center })} />
          <Toggle
            label="Clear existing guides"
            checked={layout.clearExisting}
            onChange={(clearExisting) => setLayout((l) => ({ ...l, clearExisting }))}
          />
          <Toggle label="Preview" checked={showPreview} onChange={setShowPreview} />
        </div>
        <p className="text-[11px] text-[var(--text-faint)]">
          {count === 0 ? "This layout makes no guides." : `Makes ${count} guide${count === 1 ? "" : "s"}.`} A width or height
          of 0 shares the space evenly.
        </p>
        <Actions>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={count === 0}>
            OK
          </Button>
        </Actions>
      </form>
    </Modal>
  );
};

/** View ▸ Guides ▸ Guide Options… — colour, line style, snapping and lock. */
export const GuideOptionsDialog = ({
  prefs,
  unit,
  onChange,
  onUnit,
  onClose,
}: {
  prefs: GuidePrefs;
  unit: Unit;
  onChange: (patch: Partial<GuidePrefs>) => void;
  onUnit: (unit: Unit) => void;
  onClose: () => void;
}) => {
  const named = GUIDE_COLORS.some((c) => c.value === prefs.color);
  const [custom, setCustom] = useState(!named);
  return (
    <Modal title="Guide options" onClose={onClose} width="24rem">
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-3">
          <Heading>Guides</Heading>
          <Select
            label="Color"
            value={custom ? "custom" : prefs.color}
            options={[...GUIDE_COLORS, { label: "Custom…", value: "custom" }]}
            onChange={(v) => {
              if (v === "custom") return setCustom(true);
              setCustom(false);
              onChange({ color: v });
            }}
          />
          {custom && (
            <ColorInput
              label="Custom color"
              value={prefs.color}
              onChange={(color) => /^#[0-9a-f]{6}$/i.test(color) && onChange({ color })}
            />
          )}
          <SegmentedControl
            label="Style"
            value={prefs.style}
            options={[
              { label: "Lines", value: "lines" },
              { label: "Dashed lines", value: "dashed" },
            ]}
            onChange={(style) => onChange({ style })}
          />
          <Toggle label="Show guides" checked={prefs.showGuides} onChange={(showGuides) => onChange({ showGuides })} />
          <Toggle label="Lock guides" checked={prefs.locked} onChange={(locked) => onChange({ locked })} />
          <Toggle label="Snap to guides" checked={prefs.snap} onChange={(snap) => onChange({ snap })} />
        </div>
        <div className="flex flex-col gap-3">
          <Heading>Rulers</Heading>
          <Toggle label="Show rulers" checked={prefs.showRulers} onChange={(showRulers) => onChange({ showRulers })} />
          <SegmentedControl
            label="Units (this design)"
            value={unit}
            options={[
              { label: "Millimetres", value: "mm" },
              { label: "Centimetres", value: "cm" },
            ]}
            onChange={onUnit}
          />
        </div>
        <Actions>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </Actions>
      </div>
    </Modal>
  );
};
