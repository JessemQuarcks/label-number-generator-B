import { useId, useState } from "react";
import type { ReactNode } from "react";
import type {
  BorderStyle,
  LabelElement,
  NumberElement,
  ShapeElement,
  ShapeKind,
  TextAlign,
  TextElement,
  Typography,
} from "../types";
import type { ToolId } from "../lib/tools";
import { toolById } from "../lib/tools";
import { toolShortcut, useKeymap } from "../lib/shortcuts";
import { presetsOf, useLibrary } from "../lib/presets/library";
import type { MoveToolPrefs, OptionsBarOverflow, SelectToolDefaults, ToolDefaults } from "../lib/workspace";
import { OverflowStrip } from "./OverflowStrip";
import ZoomField from "./ZoomField";
import { ZOOM_PRESETS } from "../lib/zoom";
import TransformOptions from "./TransformOptions";
import type { TransformOptionsProps } from "./TransformOptions";
import type { SelectionMode } from "../lib/selection/mask";
import type { CategoryId } from "../lib/properties";
import { FONT_WEIGHTS } from "../lib/fonts";
import { CROP_RATIOS, isCropped } from "../lib/imageEdit";
import {
  BarDivider,
  Button,
  InlineColor,
  InlineNumber,
  InlineSelect,
  Toggle,
  ToolButton,
} from "./controls";
import AlignControls from "./AlignControls";
import type { AlignControlsProps } from "./AlignControls";
import { Icon } from "./icons";
import { linkedSize } from "../lib/geometry";
import { MAX_SIZE_MM } from "../lib/storage";
import type { CropSession } from "./Canvas";
import { SHAPE_ICONS, SHAPES, shapeDef } from "../lib/shapes";
import type { BrushSettings } from "../lib/brush";
import { BLEND_MODES, BRUSH_MAX, BRUSH_MIN, BRUSH_PRESETS } from "../lib/brush";
import { MenuList } from "./Menu";
import PathOptions from "./PathOptions";
import { CloneOptions, HealOptions } from "./RetouchOptions";
import type { PathOptionsProps } from "./PathOptions";
import type { FillSettings } from "../lib/fill/settings";
import { FILL_BLEND_MODES, PATTERN_SCRIPTS } from "../lib/fill/settings";
import type { CustomPattern } from "../lib/fill/patterns";
import { PATTERNS } from "../lib/gradients";


export interface OptionsBarProps {
  tool: ToolId;
  selected: LabelElement | null;
  selectedCount: number;
  fontOptions: { label: string; value: string }[];
  toolDefaults: ToolDefaults;
  onToolDefaults: <K extends keyof ToolDefaults>(tool: K, patch: Partial<ToolDefaults[K]>) => void;
  onElementChange: (id: string, patch: Partial<LabelElement>) => void;
  onOpenProperties: (category: CategoryId) => void;
  align: Omit<AlignControlsProps, "count" | "layout">;
  zoom: {
    scale: number;
    isFit: boolean;
    zoomOut: boolean;
    onZoomOutChange: (out: boolean) => void;
    onFit: () => void;
    onActual: () => void;
    onStep: (direction: 1 | -1) => void;
    /** Zoom to an exact scale (1 = 100%). */
    onZoom: (scale: number) => void;
  };
  crop: {
    session: CropSession | null;
    ratioKey: string;
    onRatio: (key: string) => void;
    onApply: () => void;
    onCancel: () => void;
    onReset: () => void;
    onClear: () => void;
  };
  /** Move tool options. */
  moveTool: MoveToolPrefs;
  onMoveTool: (patch: Partial<MoveToolPrefs>) => void;
  /** Start Free Transform on the selection (Ctrl+T). */
  onFreeTransform: () => void;
  /** While Free Transform runs, the bar shows its options instead. */
  transform: TransformOptionsProps | null;
  onShowBrushPanel: () => void;
  /** Open the Character panel (character and paragraph settings). */
  onShowCharacterPanel: () => void;
  select: {
    hasSelection: boolean;
    busy: string | null;
    /** AI selection is available (server up with a model). */
    canSubject: boolean;
    canSegment: boolean;
    onSelectSubject: () => void;
    onSelectAndMask: () => void;
    onDeselect: () => void;
  };
  view: {
    grid: boolean;
    snap: boolean;
    onGrid: (on: boolean) => void;
    onSnap: (on: boolean) => void;
  };
  /** The Pen tools' and path selection tools' options (everything but the tool itself). */
  paths?: Omit<PathOptionsProps, "tool">;
  /** The Paint Bucket: patterns defined so far, Edit ▸ Fill…, and whether a fill is running. */
  fill?: { patterns: CustomPattern[]; busy: string | null; onOpenDialog: () => void };
  /** When the options don't fit one row: wrap (the default) or scroll sideways. */
  overflow?: OptionsBarOverflow;
  /** Right-click on the bar's background. */
  onBarMenu?: (event: React.MouseEvent) => void;
}

const InlineText = ({
  label,
  value,
  onChange,
  width = "4rem",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  width?: string;
}) => {
  const id = useId();
  return (
    <span className="flex items-center gap-1.5">
      <label htmlFor={id} className="text-[11px] text-[var(--text-faint)]">
        {label}
      </label>
      <input
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-6 rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 text-[11px] text-[var(--text)] hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:outline-none"
        style={{ width }}
      />
    </span>
  );
};

const ALIGN_BUTTONS: { value: TextAlign; icon: "alignLeft" | "alignHCenter" | "alignRight"; label: string }[] = [
  { value: "left", icon: "alignLeft", label: "Align text left" },
  { value: "center", icon: "alignHCenter", label: "Centre text" },
  { value: "right", icon: "alignRight", label: "Align text right" },
];

/** Who the options bar is editing: the selected layer, or the tool's defaults. */
const Target = ({ name }: { name: string | null }) => (
  <span
    className="max-w-[10rem] truncate rounded-[4px] bg-[var(--surface-2)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-faint)]"
    title={name ? `Editing ${name}` : "Settings for new layers"}
  >
    {name ? `Editing: ${name}` : "New layers"}
  </span>
);

const MoreButton = ({
  onClick,
  label = "More…",
  title = "Open every setting in the Properties panel",
}: {
  onClick: () => void;
  label?: string;
  title?: string;
}) => (
  <Button variant="ghost" onClick={onClick} title={title}>
    <Icon name="sliders" size={12} /> {label}
  </Button>
);

/**
 * The tool options bar. It only ever shows what the active tool needs; the
 * rest lives in Properties (via "More…") or the right-click menu.
 */
const OptionsBar = ({
  tool,
  selected,
  selectedCount,
  fontOptions,
  toolDefaults,
  onToolDefaults,
  onElementChange,
  onOpenProperties,
  align,
  zoom,
  crop,
  view,
  moveTool,
  onMoveTool,
  onFreeTransform,
  transform,
  onShowBrushPanel,
  onShowCharacterPanel,
  select,
  paths,
  fill,
  overflow = "wrap",
  onBarMenu,
}: OptionsBarProps) => {
  const def = toolById(tool);
  const toolKey = toolShortcut(tool, useKeymap());
  const savedBrushes = presetsOf(useLibrary(), "brush");
  const [shapeMenu, setShapeMenu] = useState(false);
  const [presetMenu, setPresetMenu] = useState(false);
  const brush = toolDefaults.brush;
  const setBrush = (patch: Partial<BrushSettings>) => onToolDefaults("brush", patch);
  const fillSettings = toolDefaults.fill;
  const setFill = (patch: Partial<FillSettings>) => onToolDefaults("fill", patch);
  const setBucket = (patch: Partial<FillSettings["bucket"]>) => setFill({ bucket: { ...fillSettings.bucket, ...patch } });
  const sel = toolDefaults.select;
  const setSel = (patch: Partial<SelectToolDefaults>) => onToolDefaults("select", patch);

  /** New / Add / Subtract / Intersect, with Photoshop's modifier keys in the tooltips. */
  const modeButtons = (
    <span role="group" aria-label="Selection mode" className="flex items-center gap-0.5">
      {(
        [
          ["new", "▢", "New selection"],
          ["add", "+", "Add to selection (hold Shift)"],
          ["subtract", "−", "Subtract from selection (hold Alt)"],
          ["intersect", "∩", "Intersect with selection (hold Shift+Alt)"],
        ] as [SelectionMode, string, string][]
      ).map(([mode, glyph, title]) => (
        <ToolButton key={mode} size="sm" title={title} pressed={sel.mode === mode} onClick={() => setSel({ mode })}>
          <span aria-hidden="true" className="text-[13px] font-semibold leading-none">
            {glyph}
          </span>
        </ToolButton>
      ))}
    </span>
  );

  const sampleAll = (
    <Toggle label="Sample all layers" checked={sel.sampleAll} onChange={(sampleAll) => setSel({ sampleAll })} />
  );

  /** Select subject + Select and Mask, at the end of every selection tool's bar. */
  const selectionActions = (
    <>
      <BarDivider />
      <Button
        onClick={select.onSelectSubject}
        disabled={!select.canSubject || !!select.busy}
        title={select.canSubject ? "AI: select the main subject (Select ▸ Subject)" : "Needs the local AI server — see the Generative AI panel"}
      >
        <Icon name="subject" size={12} /> Select subject
      </Button>
      <Button onClick={select.onSelectAndMask} disabled={!select.hasSelection} title="Refine edges, hair and feathering (Ctrl+Alt+R)">
        <Icon name="refine" size={12} /> Select and Mask…
      </Button>
      {select.busy && (
        <span role="status" className="flex items-center gap-1 text-[11px] text-[var(--text-dim)]">
          <span aria-hidden="true" className="ai-spinner" /> {select.busy}…
        </span>
      )}
    </>
  );

  const content = (): ReactNode => {
    switch (tool) {
      case "move":
        return (
          <>
            <span title="On: clicking the canvas selects the layer under the pointer. Off: the selected layers stay selected and drag from anywhere — Ctrl-click or right-click to pick a layer.">
              <Toggle label="Auto-select" checked={moveTool.autoSelect} onChange={(autoSelect) => onMoveTool({ autoSelect })} />
            </span>
            <span
              role="group"
              aria-label="Auto-select target"
              className={`flex h-6 gap-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] p-0.5 ${
                moveTool.autoSelect ? "" : "opacity-40"
              }`}
            >
              {(["layer", "group"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={moveTool.autoSelectTarget === m}
                  disabled={!moveTool.autoSelect}
                  title={m === "layer" ? "Clicks select the layer itself" : "Clicks select the layer's whole group"}
                  onClick={() => onMoveTool({ autoSelectTarget: m })}
                  className={`rounded-[4px] px-1.5 text-[10.5px] font-medium capitalize disabled:cursor-not-allowed ${
                    moveTool.autoSelectTarget === m
                      ? "bg-[var(--accent)] text-[var(--accent-text)]"
                      : "text-[var(--text-dim)] hover:text-[var(--text)]"
                  }`}
                >
                  {m}
                </button>
              ))}
            </span>
            <BarDivider />
            <span title="Outline and handles around the selected layers. Free Transform (Ctrl+T) always shows its own.">
              <Toggle
                label="Show transform controls"
                checked={moveTool.showTransformControls}
                onChange={(showTransformControls) => onMoveTool({ showTransformControls })}
              />
            </span>
            <Button
              variant="ghost"
              onClick={onFreeTransform}
              disabled={selectedCount === 0}
              title="Scale, rotate, skew, distort, perspective and warp the selection (Ctrl+T, or Ctrl+Alt+T in browsers that keep Ctrl+T)"
            >
              Free transform
            </Button>
            <BarDivider />
            <AlignControls {...align} count={selectedCount} />
            {selected && selectedCount === 1 && (
              <>
                <BarDivider />
                <MoreButton
                  label="Properties…"
                  onClick={() => onOpenProperties(selected.type === "text" ? "text" : "layer")}
                />
              </>
            )}
          </>
        );

      case "hand":
      case "zoom": {
        return (
          <>
            {tool === "zoom" && (
              <>
                <ToolButton size="sm" title="Zoom in (click)" pressed={!zoom.zoomOut} onClick={() => zoom.onZoomOutChange(false)}>
                  <Icon name="zoom" />
                </ToolButton>
                <ToolButton size="sm" title="Zoom out (Alt-click)" pressed={zoom.zoomOut} onClick={() => zoom.onZoomOutChange(true)}>
                  <Icon name="zoomOut" />
                </ToolButton>
                <BarDivider />
              </>
            )}
            <ToolButton size="sm" title="Zoom out (−)" onClick={() => zoom.onStep(-1)}>
              <Icon name="zoomOut" />
            </ToolButton>
            <ZoomField
              scale={zoom.scale}
              onZoom={zoom.onZoom}
              onStep={zoom.onStep}
              label="Zoom percentage"
              className="!h-6 border-[var(--border)] bg-[var(--surface-2)]"
            />
            <ToolButton size="sm" title="Zoom in (+)" onClick={() => zoom.onStep(1)}>
              <Icon name="zoom" />
            </ToolButton>
            <BarDivider />
            <Button variant={zoom.isFit ? "primary" : "default"} onClick={zoom.onFit} title="Fit on screen (Ctrl+0)">
              Fit screen
            </Button>
            {ZOOM_PRESETS.map((pct) => {
              const on = !zoom.isFit && Math.round(zoom.scale * 100) === pct;
              return (
                <Button
                  key={pct}
                  variant={on ? "primary" : "default"}
                  onClick={pct === 100 ? zoom.onActual : () => zoom.onZoom(pct / 100)}
                  title={pct === 100 ? "Actual size (Ctrl+1)" : `Zoom to ${pct}%`}
                >
                  {pct}%
                </Button>
              );
            })}
          </>
        );
      }

      case "text": {
        const el = selected?.type === "text" ? (selected as TextElement) : null;
        const t = el ? el.typography : toolDefaults.text;
        const set = (patch: Partial<Typography>) =>
          el
            ? onElementChange(el.id, { typography: { ...el.typography, ...patch } } as Partial<LabelElement>)
            : onToolDefaults("text", patch as Partial<ToolDefaults["text"]>);
        // Tool defaults may leave the less-used settings unset.
        return (
          <>
            <Target name={el?.name ?? null} />
            <InlineSelect
              label="Font"
              hideLabel
              width="9.5rem"
              value={t.fontFamily}
              options={
                fontOptions.some((o) => o.value === t.fontFamily)
                  ? fontOptions
                  : [{ label: "Custom font", value: t.fontFamily }, ...fontOptions]
              }
              onChange={(fontFamily) => set({ fontFamily })}
            />
            <InlineSelect
              label="Weight"
              hideLabel
              width="6.5rem"
              value={t.fontWeight}
              options={FONT_WEIGHTS}
              onChange={(fontWeight) => set({ fontWeight })}
            />
            <InlineNumber
              label="Size"
              suffix="pt"
              value={t.fontSize}
              min={0.5}
              max={400}
              step={0.5}
              onChange={(fontSize) => set({ fontSize })}
            />
            <InlineColor label="Colour" value={t.color} onChange={(color) => set({ color })} />
            <BarDivider />
            {ALIGN_BUTTONS.map((b) => (
              <ToolButton
                key={b.value}
                size="sm"
                title={b.label}
                pressed={t.align === b.value}
                onClick={() => set({ align: b.value })}
              >
                <Icon name={b.icon} />
              </ToolButton>
            ))}
            <BarDivider />
            <MoreButton
              label="Character…"
              title="Open the Character panel: spacing, styles, colour and paragraph settings"
              onClick={onShowCharacterPanel}
            />
          </>
        );
      }

      case "number": {
        const el = selected?.type === "number" ? (selected as NumberElement) : null;
        const d = toolDefaults.number;
        const prefix = el ? el.prefix : d.prefix;
        const padTo = el ? el.padTo : d.padTo;
        const fontSize = el ? el.typography.fontSize : d.fontSize;
        const color = el ? el.typography.color : d.color;
        return (
          <>
            <Target name={el?.name ?? null} />
            <InlineText
              label="Prefix"
              value={prefix}
              onChange={(v) =>
                el ? onElementChange(el.id, { prefix: v.slice(0, 40) }) : onToolDefaults("number", { prefix: v.slice(0, 40) })
              }
            />
            <InlineNumber
              label="Digits"
              value={padTo}
              min={0}
              max={12}
              integer
              onChange={(v) => (el ? onElementChange(el.id, { padTo: v }) : onToolDefaults("number", { padTo: v }))}
            />
            <InlineNumber
              label="Size"
              suffix="pt"
              value={fontSize}
              min={0.5}
              max={400}
              step={0.5}
              onChange={(v) =>
                el
                  ? onElementChange(el.id, { typography: { ...el.typography, fontSize: v } } as Partial<LabelElement>)
                  : onToolDefaults("number", { fontSize: v })
              }
            />
            <InlineColor
              label="Colour"
              value={color}
              onChange={(v) =>
                el
                  ? onElementChange(el.id, { typography: { ...el.typography, color: v } } as Partial<LabelElement>)
                  : onToolDefaults("number", { color: v })
              }
            />
            {el && (
              <>
                <BarDivider />
                <MoreButton onClick={() => onOpenProperties("numbering")} />
              </>
            )}
          </>
        );
      }

      case "shape": {
        const el = selected?.type === "shape" ? (selected as ShapeElement) : null;
        const fill = el ? el.fill : toolDefaults.shape.fill;
        const border = el ? el.border : toolDefaults.shape.border;
        const setBorder = (patch: Partial<ShapeElement["border"]>) =>
          el
            ? onElementChange(el.id, { border: { ...el.border, ...patch } } as Partial<LabelElement>)
            : onToolDefaults("shape", { border: { ...toolDefaults.shape.border, ...patch } });
        const kind: ShapeKind = el ? el.shape ?? "rectangle" : toolDefaults.shape.kind;
        const setKind = (k: ShapeKind) =>
          el ? onElementChange(el.id, { shape: k } as Partial<LabelElement>) : onToolDefaults("shape", { kind: k });
        const sides = el ? el.sides ?? (kind === "star" ? 5 : 6) : toolDefaults.shape.sides;
        const setFill = (v: string) => (el ? onElementChange(el.id, { fill: v }) : onToolDefaults("shape", { fill: v }));
        return (
          <>
            <Target name={el?.name ?? null} />
            <span className="relative">
              <Button onClick={() => setShapeMenu((m) => !m)} title="Choose a shape (Shift+U cycles)">
                <Icon name={SHAPE_ICONS[kind]} size={13} /> {shapeDef(kind).label} ▾
              </Button>
              {shapeMenu && (
                <>
                  <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setShapeMenu(false)} />
                  <div className="absolute left-0 top-full z-50 mt-1">
                    <MenuList
                      label="Shapes"
                      onClose={() => setShapeMenu(false)}
                      items={SHAPES.map((sh) => ({
                        label: sh.label,
                        checked: sh.kind === kind,
                        onSelect: () => setKind(sh.kind),
                      }))}
                    />
                  </div>
                </>
              )}
            </span>
            {(kind === "polygon" || kind === "star") && (
              <InlineNumber
                label={kind === "star" ? "Points" : "Sides"}
                value={sides}
                min={3}
                max={64}
                integer
                onChange={(v) =>
                  el ? onElementChange(el.id, { sides: v } as Partial<LabelElement>) : onToolDefaults("shape", { sides: v })
                }
              />
            )}
            <BarDivider />
            <Toggle label="No fill" checked={fill === "none"} onChange={(on) => setFill(on ? "none" : "#e5e7eb")} />
            {fill !== "none" && <InlineColor label="Fill" value={fill} onChange={setFill} />}
            <BarDivider />
            <InlineSelect<BorderStyle>
              label="Stroke"
              width="5.5rem"
              value={border.style}
              options={[
                { label: "None", value: "none" },
                { label: "Solid", value: "solid" },
                { label: "Dashed", value: "dashed" },
                { label: "Dotted", value: "dotted" },
                { label: "Double", value: "double" },
              ]}
              onChange={(style) => setBorder({ style, width: style !== "none" && border.width <= 0 ? 0.3 : border.width })}
            />
            {border.style !== "none" && (
              <>
                <InlineNumber
                  label="Width"
                  suffix="mm"
                  value={border.width}
                  min={0}
                  max={100}
                  step={0.1}
                  onChange={(width) => setBorder({ width })}
                />
                <InlineColor label="Stroke colour" value={border.color} onChange={(color) => setBorder({ color })} />
              </>
            )}
            <InlineNumber
              label="Corners"
              suffix="mm"
              value={border.radius}
              min={0}
              max={500}
              step={0.5}
              onChange={(radius) => setBorder({ radius })}
            />
            {el && (
              <>
                <BarDivider />
                <InlineNumber
                  label="W"
                  suffix="mm"
                  value={Math.round(el.width * 100) / 100}
                  min={0.1}
                  max={MAX_SIZE_MM}
                  step={0.5}
                  onChange={(width) => onElementChange(el.id, linkedSize(el, { width }, MAX_SIZE_MM))}
                />
                <ToolButton
                  size="sm"
                  title={
                    el.lockAspect
                      ? "Width and height are linked: they scale together. Click to unlink"
                      : "Link width and height so they scale together"
                  }
                  pressed={!!el.lockAspect}
                  onClick={() => onElementChange(el.id, { lockAspect: el.lockAspect ? undefined : true })}
                >
                  <Icon name="link" size={13} />
                </ToolButton>
                <InlineNumber
                  label="H"
                  suffix="mm"
                  value={Math.round(el.height * 100) / 100}
                  min={0.1}
                  max={MAX_SIZE_MM}
                  step={0.5}
                  onChange={(height) => onElementChange(el.id, linkedSize(el, { height }, MAX_SIZE_MM))}
                />
                <BarDivider />
                <MoreButton onClick={() => onOpenProperties("fill")} />
              </>
            )}
          </>
        );
      }

      case "brush":
      case "eraser":
      case "clone-stamp":
      case "spot-heal": {
        const retouching = tool === "clone-stamp" || tool === "spot-heal";
        return (
          <>
            <span className="relative">
              <Button onClick={() => setPresetMenu((m) => !m)} title="Brush presets">
                <span
                  aria-hidden="true"
                  className="inline-block rounded-full border border-[var(--border-strong)]"
                  style={{
                    width: 12,
                    height: 12 * (brush.roundness / 100),
                    background: `radial-gradient(circle, ${tool === "brush" ? brush.color : "#888"} ${brush.hardness * 0.7}%, transparent 72%)`,
                  }}
                />
                Presets ▾
              </Button>
              {presetMenu && (
                <>
                  <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setPresetMenu(false)} />
                  <div className="absolute left-0 top-full z-50 mt-1">
                    <MenuList
                      label="Brush presets"
                      onClose={() => setPresetMenu(false)}
                      items={[
                        ...BRUSH_PRESETS.map((p) => ({ label: p.label, onSelect: () => setBrush(p.settings) })),
                        // The user's own, from the preset library.
                        ...(savedBrushes.length ? [{ kind: "separator" as const }] : []),
                        ...savedBrushes.map((p) => ({ label: p.name, onSelect: () => setBrush(p.data) })),
                      ]}
                    />
                  </div>
                </>
              )}
            </span>
            <InlineNumber label="Size" suffix="px" value={brush.size} min={BRUSH_MIN} max={BRUSH_MAX} integer onChange={(size) => setBrush({ size })} />
            <InlineNumber label="Hardness" suffix="%" value={brush.hardness} min={0} max={100} integer onChange={(hardness) => setBrush({ hardness })} />
            <BarDivider />
            {tool === "brush" && (
              <InlineSelect
                label="Mode"
                width="7rem"
                value={brush.blendMode}
                options={BLEND_MODES}
                onChange={(blendMode) => setBrush({ blendMode })}
              />
            )}
            {tool === "spot-heal" && <HealOptions heal={toolDefaults.heal} onChange={(patch) => onToolDefaults("heal", patch)} />}
            {tool === "clone-stamp" && (
              <InlineSelect
                label="Mode"
                width="7rem"
                value={toolDefaults.clone.mode}
                options={BLEND_MODES}
                onChange={(mode) => onToolDefaults("clone", { mode })}
              />
            )}
            {tool === "spot-heal" && <BarDivider />}
            <InlineNumber label="Opacity" suffix="%" value={brush.opacity} min={1} max={100} integer onChange={(opacity) => setBrush({ opacity })} />
            <InlineNumber label="Flow" suffix="%" value={brush.flow} min={1} max={100} integer onChange={(flow) => setBrush({ flow })} />
            <ToolButton size="sm" title="Airbrush build-up" pressed={brush.airbrush} onClick={() => setBrush({ airbrush: !brush.airbrush })}>
              <Icon name="drop" size={13} />
            </ToolButton>
            <InlineNumber label="Smoothing" suffix="%" value={brush.smoothing} min={0} max={100} integer onChange={(smoothing) => setBrush({ smoothing })} />
            <ToolButton
              size="sm"
              title="Pressure controls size (pen tablets)"
              pressed={brush.sizeControl === "pressure"}
              onClick={() => setBrush({ sizeControl: brush.sizeControl === "pressure" ? "off" : "pressure" })}
            >
              <Icon name="brush" size={13} />
            </ToolButton>
            {tool === "brush" && <InlineColor label="Colour" value={brush.color} onChange={(color) => setBrush({ color })} />}
            {tool === "clone-stamp" && (
              <>
                <BarDivider />
                <CloneOptions clone={toolDefaults.clone} onChange={(patch) => onToolDefaults("clone", patch)} />
              </>
            )}
            <BarDivider />
            <MoreButton label={retouching ? "Brush tip…" : "Brush settings…"} onClick={onShowBrushPanel} />
          </>
        );
      }

      case "paint-bucket": {
        const b = fillSettings.bucket;
        const ref = fillSettings.pattern.pattern;
        const patternValue = ref.type === "preset" ? `preset:${ref.spec.kind}` : `custom:${ref.id}`;
        const patternOptions = [
          ...PATTERNS.map((p) => ({ label: p.label, value: `preset:${p.kind}` })),
          ...(fill?.patterns ?? []).map((p) => ({ label: `★ ${p.name}`, value: `custom:${p.id}` })),
        ];
        return (
          <>
            <InlineSelect<"foreground" | "pattern">
              label="Fill"
              width="7.5rem"
              value={b.source}
              options={[
                { label: "Foreground", value: "foreground" },
                { label: "Pattern", value: "pattern" },
              ]}
              onChange={(source) => setBucket({ source })}
            />
            {b.source === "foreground" ? (
              <InlineColor label="Colour" value={brush.color} onChange={(color) => setBrush({ color })} />
            ) : (
              <>
                <InlineSelect<string>
                  label="Pattern"
                  hideLabel
                  width="8.5rem"
                  value={patternValue}
                  options={patternOptions}
                  onChange={(v) => {
                    const [type, id] = v.split(/:(.*)/s);
                    if (type === "custom") setFill({ pattern: { ...fillSettings.pattern, pattern: { type: "custom", id } } });
                    else {
                      const spec = ref.type === "preset" ? ref.spec : { kind: "checker" as const, foreground: brush.color, background: brush.secondaryColor, scale: 4, angle: 0 };
                      setFill({ pattern: { ...fillSettings.pattern, pattern: { type: "preset", spec: { ...spec, kind: id as typeof spec.kind } } } });
                    }
                  }}
                />
                <InlineSelect
                  label="Script"
                  hideLabel
                  width="7rem"
                  value={fillSettings.pattern.script}
                  options={PATTERN_SCRIPTS.map((x) => ({ label: x.label, value: x.value }))}
                  onChange={(script) => setFill({ pattern: { ...fillSettings.pattern, script } })}
                />
              </>
            )}
            <BarDivider />
            <InlineSelect label="Mode" width="7rem" value={fillSettings.blendMode} options={FILL_BLEND_MODES} onChange={(blendMode) => setFill({ blendMode })} />
            <InlineNumber label="Opacity" suffix="%" value={fillSettings.opacity} min={1} max={100} integer onChange={(opacity) => setFill({ opacity })} />
            <InlineNumber label="Tolerance" value={b.tolerance} min={0} max={255} integer onChange={(tolerance) => setBucket({ tolerance })} />
            <Toggle label="Anti-alias" checked={b.antiAlias} onChange={(antiAlias) => setBucket({ antiAlias })} />
            <Toggle label="Contiguous" checked={b.contiguous} onChange={(contiguous) => setBucket({ contiguous })} />
            <Toggle label="All layers" checked={b.sampleAll} onChange={(sampleAll) => setBucket({ sampleAll })} />
            <ToolButton
              size="sm"
              title="Preserve transparency: only recolour pixels that already have paint"
              pressed={fillSettings.preserveTransparency}
              onClick={() => setFill({ preserveTransparency: !fillSettings.preserveTransparency })}
            >
              <Icon name="pixels" size={13} />
            </ToolButton>
            <BarDivider />
            {fill && (
              <Button variant="ghost" onClick={fill.onOpenDialog} title="Edit ▸ Fill… (Shift+F5): every fill, with the same settings">
                <Icon name="sliders" size={12} /> Fill…
              </Button>
            )}
            {fill?.busy && (
              <span role="status" className="flex items-center gap-1 text-[11px] text-[var(--text-dim)]">
                <span aria-hidden="true" className="ai-spinner" /> {fill.busy}…
              </span>
            )}
          </>
        );
      }

      case "marquee-rect":
      case "marquee-ellipse":
      case "lasso":
      case "lasso-poly":
        return (
          <>
            {modeButtons}
            <BarDivider />
            <InlineNumber label="Feather" suffix="mm" value={sel.feather} min={0} max={50} step={0.1} onChange={(feather) => setSel({ feather })} />
            <Toggle label="Anti-alias" checked={sel.antiAlias} onChange={(antiAlias) => setSel({ antiAlias })} />
            {selectionActions}
          </>
        );

      case "magic-wand":
        return (
          <>
            {modeButtons}
            <BarDivider />
            <InlineNumber label="Tolerance" value={sel.tolerance} min={0} max={255} integer onChange={(tolerance) => setSel({ tolerance })} />
            <Toggle label="Anti-alias" checked={sel.antiAlias} onChange={(antiAlias) => setSel({ antiAlias })} />
            <Toggle label="Contiguous" checked={sel.contiguous} onChange={(contiguous) => setSel({ contiguous })} />
            {sampleAll}
            {selectionActions}
          </>
        );

      case "quick-select":
        return (
          <>
            {modeButtons}
            <BarDivider />
            <InlineNumber label="Size" suffix="mm" value={sel.size} min={0.2} max={100} step={0.5} onChange={(size) => setSel({ size })} />
            <Toggle label="AI assist" checked={sel.aiAssist} onChange={(aiAssist) => setSel({ aiAssist })} />
            {(!sel.aiAssist || !select.canSegment) && (
              <InlineNumber label="Tolerance" value={sel.tolerance} min={0} max={255} integer onChange={(tolerance) => setSel({ tolerance })} />
            )}
            {sampleAll}
            {selectionActions}
          </>
        );

      case "object-select":
        return (
          <>
            {modeButtons}
            <BarDivider />
            <span className="text-[11px] text-[var(--text-dim)]">
              {select.canSegment ? "Click an object, or drag a box around it" : "Needs the local AI server (Generative AI panel)"}
            </span>
            {sampleAll}
            {selectionActions}
          </>
        );

      case "remove":
        return (
          <>
            <InlineNumber
              label="Size"
              suffix="mm"
              value={sel.removeSize}
              min={0.2}
              max={100}
              step={0.5}
              onChange={(removeSize) => setSel({ removeSize })}
            />
            <span className="text-[11px] text-[var(--text-dim)]">
              Paint over what to remove — each stroke becomes its own layer you can hide or delete.
            </span>
          </>
        );

      case "pen":
      case "freeform-pen":
      case "content-aware-trace":
      case "curvature-pen":
      case "add-anchor":
      case "delete-anchor":
      case "convert-point":
      case "path-select":
      case "direct-select":
        return paths ? <PathOptions tool={tool} {...paths} /> : null;

      case "crop": {
        if (!crop.session) {
          const image = selected?.type === "image" ? selected : null;
          return (
            <>
              <span className="text-[11px] text-[var(--text-dim)]">
                {image ? "Image selected." : "Click an image on the label to crop it."}
              </span>
              {image && isCropped(image.crop) && (
                <Button onClick={crop.onClear}>Clear crop</Button>
              )}
            </>
          );
        }
        return (
          <>
            <InlineSelect
              label="Ratio"
              width="6rem"
              value={crop.ratioKey}
              options={CROP_RATIOS}
              onChange={crop.onRatio}
            />
            <Button onClick={crop.onReset} title="Show the whole image again">
              Reset
            </Button>
            <BarDivider />
            <Button onClick={crop.onCancel} title="Discard this crop (Esc)">
              <Icon name="close" size={12} /> Cancel
            </Button>
            <Button variant="primary" onClick={crop.onApply} title="Apply the crop (Enter)">
              <Icon name="check" size={12} /> Apply
            </Button>
          </>
        );
      }
    }
  };

  return (
    <div
      role="toolbar"
      aria-label={`${def.label} tool options`}
      data-overflow={overflow}
      onContextMenu={(e) => {
        // Right-click on the bar itself (not on one of its controls): how it lays out.
        if ((e.target as HTMLElement).closest("button, input, select, label, [role=switch]") || !onBarMenu) return;
        e.preventDefault();
        onBarMenu(e);
      }}
      className={`flex shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 ${
        overflow === "wrap" ? "min-h-9 py-1" : "h-9"
      }`}
    >
      {/* Every control stays reachable however narrow the window: the row wraps, or scrolls. */}
      <OverflowStrip mode={overflow} label="tool options">
        <span className="flex shrink-0 items-center gap-1.5 pr-1 text-[11px] font-semibold text-[var(--text)]">
          {def.label}
          {toolKey && (
            <kbd className="rounded-[3px] border border-[var(--border)] px-1 font-sans text-[9.5px] font-medium text-[var(--text-faint)]">
              {toolKey}
            </kbd>
          )}
        </span>
        <BarDivider />
        {transform ? <TransformOptions {...transform} /> : content()}
      </OverflowStrip>
      {/* Kept beside the first row, never wrapped away from it. */}
      <div className={`flex h-7 shrink-0 items-center gap-3 pl-1 ${overflow === "wrap" ? "self-start" : ""}`}>
        <Toggle label="Grid" checked={view.grid} onChange={view.onGrid} />
        <Toggle label="Snap" checked={view.snap} onChange={view.onSnap} />
      </div>
    </div>
  );
};

export default OptionsBar;
