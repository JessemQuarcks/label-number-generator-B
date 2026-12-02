/**
 * The options bar for the Pen tools and the path selection tools: Shape or
 * Path mode, path operations, fill and stroke for shape layers, the Make
 * Selection / Mask / Shape buttons, and each tool's own settings.
 */
import type { BorderStyle, PathOp, ShapeElement } from "../types";
import type { ToolId } from "../lib/tools";
import { PATH_DRAWING_TOOLS } from "../lib/tools";
import type { PenToolDefaults, ToolDefaults } from "../lib/workspace";
import { BarDivider, Button, InlineColor, InlineNumber, InlineSelect, Toggle } from "./controls";
import { Icon } from "./icons";

const PATH_OP_OPTIONS: { label: string; value: PathOp }[] = [
  { label: "Combine shapes", value: "combine" },
  { label: "Subtract front shape", value: "subtract" },
  { label: "Intersect shape areas", value: "intersect" },
  { label: "Exclude overlapping", value: "exclude" },
];

export interface PathOptionsProps {
  tool: ToolId;
  pen: PenToolDefaults;
  onPen: (patch: Partial<PenToolDefaults>) => void;
  shapeDefaults: ToolDefaults["shape"];
  onShapeDefaults: (patch: Partial<ToolDefaults["shape"]>) => void;
  /** The shape layer whose path is active, if any: fill and stroke edit it directly. */
  shape: ShapeElement | null;
  onShapeChange: (patch: Partial<ShapeElement>) => void;
  hasActivePath: boolean;
  /** Selected anchors, and the operation shared by the components they belong to (null when mixed). */
  selectedAnchors: number;
  selectedOp: PathOp | null;
  onSetOp: (op: PathOp) => void;
  onArrange: (to: "front" | "back") => void;
  onConvert: (to: "corner" | "smooth") => void;
  onDeleteSelected: () => void;
  onMakeSelection: () => void;
  onMakeMask: () => void;
  onMakeShape: () => void;
  canMask: boolean;
}

const PathOptions = (props: PathOptionsProps) => {
  const { tool, pen, onPen, shape } = props;
  const drawingTool = PATH_DRAWING_TOOLS.includes(tool);
  const fill = shape ? shape.fill : props.shapeDefaults.fill;
  const border = shape ? shape.border : props.shapeDefaults.border;
  const setFill = (v: string) => (shape ? props.onShapeChange({ fill: v }) : props.onShapeDefaults({ fill: v }));
  const setBorder = (patch: Partial<ShapeElement["border"]>) =>
    shape
      ? props.onShapeChange({ border: { ...shape.border, ...patch } })
      : props.onShapeDefaults({ border: { ...props.shapeDefaults.border, ...patch } });
  const showShapeStyle = (drawingTool && pen.mode === "shape") || !!shape;

  return (
    <>
      {drawingTool && (
        <InlineSelect<PenToolDefaults["mode"]>
          label="Mode"
          width="5rem"
          value={pen.mode}
          options={[
            { label: "Shape", value: "shape" },
            { label: "Path", value: "path" },
          ]}
          onChange={(mode) => onPen({ mode })}
        />
      )}
      {showShapeStyle && (
        <>
          <BarDivider />
          <Toggle label="No fill" checked={fill === "none"} onChange={(on) => setFill(on ? "none" : "#e5e7eb")} />
          {fill !== "none" && <InlineColor label="Fill" value={fill} onChange={setFill} />}
          <InlineSelect<BorderStyle>
            label="Stroke"
            width="5.5rem"
            value={border.style}
            options={[
              { label: "None", value: "none" },
              { label: "Solid", value: "solid" },
              { label: "Dashed", value: "dashed" },
              { label: "Dotted", value: "dotted" },
            ]}
            onChange={(style) => setBorder({ style, width: style !== "none" && border.width <= 0 ? 0.3 : border.width })}
          />
          {border.style !== "none" && (
            <>
              <InlineNumber label="Width" suffix="mm" value={border.width} min={0} max={100} step={0.1} onChange={(width) => setBorder({ width })} />
              <InlineColor label="Stroke colour" value={border.color} onChange={(color) => setBorder({ color })} />
            </>
          )}
        </>
      )}
      {(drawingTool || tool === "path-select") && (
        <>
          <BarDivider />
          {tool === "path-select" ? (
            <InlineSelect<PathOp>
              label="Path operation"
              width="9.5rem"
              value={props.selectedOp ?? "combine"}
              options={PATH_OP_OPTIONS}
              onChange={(op) => props.onSetOp(op)}
            />
          ) : (
            <InlineSelect<PathOp | "new">
              label="Path operation"
              width="9.5rem"
              // In Path mode, New Layer has no meaning: it combines.
              value={pen.mode === "path" && pen.op === "new" ? "combine" : pen.op}
              options={pen.mode === "shape" ? [{ label: "New layer", value: "new" }, ...PATH_OP_OPTIONS] : PATH_OP_OPTIONS}
              onChange={(op) => onPen({ op })}
            />
          )}
        </>
      )}
      {(pen.mode === "path" || !drawingTool) && (
        <>
          <BarDivider />
          <span className="text-[11px] text-[var(--text-faint)]">Make:</span>
          <Button onClick={props.onMakeSelection} disabled={!props.hasActivePath} title="Load the path as a selection (Ctrl+Enter)">
            Selection…
          </Button>
          <Button onClick={props.onMakeMask} disabled={!props.hasActivePath || !props.canMask} title="Add the path as a vector mask on the selected layer">
            Mask
          </Button>
          <Button onClick={props.onMakeShape} disabled={!props.hasActivePath} title="Make a shape layer from the path">
            Shape
          </Button>
        </>
      )}
      {tool === "pen" && (
        <>
          <BarDivider />
          <Toggle label="Rubber band" checked={pen.rubberBand} onChange={(rubberBand) => onPen({ rubberBand })} />
          <Toggle label="Auto add/delete" checked={pen.autoAddDelete} onChange={(autoAddDelete) => onPen({ autoAddDelete })} />
        </>
      )}
      {tool === "freeform-pen" && (
        <>
          <BarDivider />
          <InlineNumber label="Curve fit" suffix="px" value={pen.curveFit} min={0.5} max={10} step={0.5} onChange={(curveFit) => onPen({ curveFit })} />
          <Toggle label="Magnetic" checked={pen.magnetic} onChange={(magnetic) => onPen({ magnetic })} />
          {pen.magnetic && (
            <>
              <InlineNumber label="Width" suffix="px" value={pen.width} min={1} max={256} integer onChange={(width) => onPen({ width })} />
              <InlineNumber label="Contrast" suffix="%" value={pen.contrast} min={1} max={100} integer onChange={(contrast) => onPen({ contrast })} />
              <InlineNumber label="Frequency" value={pen.frequency} min={0} max={100} integer onChange={(frequency) => onPen({ frequency })} />
            </>
          )}
        </>
      )}
      {tool === "content-aware-trace" && (
        <>
          <BarDivider />
          <InlineSelect<PenToolDefaults["traceMode"]>
            label="Trace"
            width="6.5rem"
            value={pen.traceMode}
            options={[
              { label: "Detailed", value: "detailed" },
              { label: "Normal", value: "normal" },
              { label: "Simplified", value: "simplified" },
            ]}
            onChange={(traceMode) => onPen({ traceMode })}
          />
          <InlineNumber label="Detail" suffix="%" value={pen.detail} min={0} max={100} integer onChange={(detail) => onPen({ detail })} />
        </>
      )}
      {tool === "path-select" && props.selectedAnchors > 0 && (
        <>
          <BarDivider />
          <Button onClick={() => props.onArrange("front")} title="Bring the selected components to the front">
            Bring to front
          </Button>
          <Button onClick={() => props.onArrange("back")} title="Send the selected components to the back">
            Send to back
          </Button>
          <Button onClick={props.onDeleteSelected} title="Delete the selected components (Delete)">
            <Icon name="trash" size={12} /> Delete
          </Button>
        </>
      )}
      {(tool === "direct-select" || tool === "convert-point" || tool === "add-anchor" || tool === "delete-anchor") && (
        <>
          <BarDivider />
          <span className="text-[11px] text-[var(--text-dim)]">
            {props.selectedAnchors === 0
              ? props.hasActivePath
                ? "No anchors selected"
                : "Click a path or shape to edit it"
              : `${props.selectedAnchors} anchor${props.selectedAnchors === 1 ? "" : "s"} selected`}
          </span>
          {props.selectedAnchors > 0 && (
            <>
              <Button onClick={() => props.onConvert("corner")} title="Make the selected anchors corners, with no handles">
                Corner
              </Button>
              <Button onClick={() => props.onConvert("smooth")} title="Make the selected anchors smooth, with handles in line">
                Smooth
              </Button>
              <Button onClick={props.onDeleteSelected} title="Delete the selected anchors (Delete)">
                <Icon name="trash" size={12} /> Delete
              </Button>
            </>
          )}
        </>
      )}
    </>
  );
};

export default PathOptions;
