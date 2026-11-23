import type { WarpStyle } from "../types";
import type { TransformMode, TransformSession, TransformValues } from "../lib/freeTransform";
import { canWarp, frameFromValues, transformValues } from "../lib/freeTransform";
import { WARP_STYLES } from "../lib/transform";
import { BarDivider, Button, InlineNumber, InlineSelect, ToolButton } from "./controls";
import { Icon } from "./icons";

export interface TransformOptionsProps {
  session: TransformSession;
  onChange: (session: TransformSession) => void;
  onMode: (mode: TransformMode) => void;
  onWarpStyle: (style: WarpStyle, bend?: number) => void;
  onRotate: (deg: number) => void;
  onFlip: (axis: "x" | "y") => void;
  onReset: () => void;
  onApply: () => void;
  onCancel: () => void;
}

const MODES: { value: TransformMode; label: string; title: string }[] = [
  { value: "free", label: "Free", title: "Free transform: drag handles to scale, outside to rotate" },
  { value: "skew", label: "Skew", title: "Skew: slide a side along itself" },
  { value: "distort", label: "Distort", title: "Distort: drag each corner anywhere" },
  { value: "perspective", label: "Perspective", title: "Perspective: corners move in mirrored pairs" },
  { value: "warp", label: "Warp", title: "Warp: bend the layer with a mesh or a preset" },
];

const r2 = (v: number) => Math.round(v * 100) / 100;

/** The options bar while Free Transform is running (Photoshop's transform options). */
const TransformOptions = ({
  session,
  onChange,
  onMode,
  onWarpStyle,
  onRotate,
  onFlip,
  onReset,
  onApply,
  onCancel,
}: TransformOptionsProps) => {
  const values = transformValues(session);
  const setValue = (key: keyof TransformValues, v: number) => {
    if (!values) return;
    onChange({ ...session, frame: frameFromValues(session, { ...values, [key]: v }) });
  };
  const warping = session.mode === "warp";
  const warp = session.warp;
  const count = session.originals.length;

  return (
    <>
      <span className="text-[11px] font-medium text-[var(--text)]">
        Transform{count > 1 ? ` · ${count} layers` : ""}
      </span>
      <span
        role="group"
        aria-label="Transform mode"
        className="flex h-6 gap-0.5 rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] p-0.5"
      >
        {MODES.map((m) => {
          const disabled = m.value === "warp" && !canWarp(session);
          const pressed = session.mode === m.value || (m.value === "free" && (session.mode === "scale" || session.mode === "rotate"));
          return (
            <button
              key={m.value}
              type="button"
              aria-pressed={pressed}
              disabled={disabled}
              title={disabled ? "Warp works on one layer at a time" : m.title}
              onClick={() => onMode(m.value)}
              className={`rounded-[4px] px-1.5 text-[10.5px] font-medium disabled:cursor-not-allowed disabled:opacity-40 ${
                pressed ? "bg-[var(--accent)] text-[var(--accent-text)]" : "text-[var(--text-dim)] hover:text-[var(--text)]"
              }`}
            >
              {m.label}
            </button>
          );
        })}
      </span>
      <BarDivider />

      {warping ? (
        <>
          <InlineSelect<WarpStyle>
            label="Warp"
            value={warp?.style ?? "custom"}
            options={WARP_STYLES}
            onChange={(style) => onWarpStyle(style)}
            width="6.5rem"
          />
          {warp && warp.style !== "custom" && (
            <InlineNumber
              label="Bend"
              suffix="%"
              value={warp.bend}
              min={-100}
              max={100}
              integer
              onChange={(bend) => onWarpStyle(warp.style, bend)}
            />
          )}
        </>
      ) : values ? (
        <>
          <InlineNumber label="X" suffix="mm" value={r2(values.x)} min={-10000} max={10000} step={0.5} width="4.5rem" onChange={(v) => setValue("x", v)} />
          <InlineNumber label="Y" suffix="mm" value={r2(values.y)} min={-10000} max={10000} step={0.5} width="4.5rem" onChange={(v) => setValue("y", v)} />
          <InlineNumber label="W" suffix="%" value={r2(values.width)} min={-10000} max={10000} step={1} width="4.25rem" onChange={(v) => v !== 0 && setValue("width", v)} />
          <InlineNumber label="H" suffix="%" value={r2(values.height)} min={-10000} max={10000} step={1} width="4.25rem" onChange={(v) => v !== 0 && setValue("height", v)} />
          <InlineNumber label="Angle" suffix="°" value={r2(values.angle)} min={-360} max={360} step={1} width="4rem" onChange={(v) => setValue("angle", v)} />
          <InlineNumber label="Skew" suffix="°" value={r2(values.skew)} min={-89} max={89} step={1} width="4rem" onChange={(v) => setValue("skew", v)} />
        </>
      ) : (
        <span className="text-[11px] text-[var(--text-faint)]">Distorted — drag the corners</span>
      )}
      <BarDivider />

      <ToolButton size="sm" title="Rotate 90° counter-clockwise" onClick={() => onRotate(-90)}>
        <span aria-hidden="true" className="text-[12px] leading-none">⟲</span>
      </ToolButton>
      <ToolButton size="sm" title="Rotate 90° clockwise" onClick={() => onRotate(90)}>
        <span aria-hidden="true" className="text-[12px] leading-none">⟳</span>
      </ToolButton>
      <ToolButton size="sm" title="Flip horizontal" onClick={() => onFlip("x")}>
        <Icon name="flipH" />
      </ToolButton>
      <ToolButton size="sm" title="Flip vertical" onClick={() => onFlip("y")}>
        <Icon name="flipV" />
      </ToolButton>
      <BarDivider />

      <Button variant="ghost" onClick={onReset} title="Undo every change made in this transform">
        Reset
      </Button>
      <Button variant="ghost" onClick={onCancel} title="Cancel the transform (Esc)">
        <Icon name="close" size={12} /> Cancel
      </Button>
      <Button variant="primary" onClick={onApply} title="Apply the transform (Enter)">
        <Icon name="check" size={12} /> Apply
      </Button>
    </>
  );
};

export default TransformOptions;
