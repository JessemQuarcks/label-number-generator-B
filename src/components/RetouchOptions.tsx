/**
 * Options bar sections of the Clone Stamp and Spot Healing Brush: the
 * tool's own settings. The brush tip (size, hardness, opacity, flow…) sits
 * around them in the bar and is shared with the Brush tool; the Clone
 * Stamp's Mode is in the bar itself, before Opacity, as in Photoshop.
 */
import { useState } from "react";
import type { CloneSettings, HealSettings } from "../lib/retouch/settings";
import {
  DEFAULT_CLONE,
  DIFFUSION_MAX,
  DIFFUSION_MIN,
  HEAL_MODES,
  HEAL_TYPES,
  RETOUCH_SAMPLES,
  SCALE_MAX,
  SCALE_MIN,
} from "../lib/retouch/settings";
import { BarDivider, Button, InlineNumber, InlineSelect, Toggle, ToolButton } from "./controls";
import { Icon } from "./icons";

export const CloneOptions = ({ clone, onChange }: { clone: CloneSettings; onChange: (patch: Partial<CloneSettings>) => void }) => {
  const [open, setOpen] = useState(false);
  const transformed = clone.scaleX !== 100 || clone.scaleY !== 100 || clone.angle !== 0 || clone.flipX || clone.flipY;
  const setScale = (axis: "scaleX" | "scaleY", v: number) =>
    onChange(clone.linkScale ? { scaleX: v, scaleY: v } : { [axis]: v });
  return (
    <>
      <Toggle label="Aligned" checked={clone.aligned} onChange={(aligned) => onChange({ aligned })} />
      <InlineSelect label="Sample" width="8rem" value={clone.sample} options={RETOUCH_SAMPLES} onChange={(sample) => onChange({ sample })} />
      {clone.sample !== "current" && (
        <ToolButton
          size="sm"
          title="Ignore adjustment layers when cloning"
          pressed={clone.ignoreAdjustments}
          onClick={() => onChange({ ignoreAdjustments: !clone.ignoreAdjustments })}
        >
          <Icon name="adjust" size={13} />
        </ToolButton>
      )}
      <BarDivider />
      <span className="relative">
        <Button onClick={() => setOpen((o) => !o)} title="Clone source: offset scale, rotation, flips and the overlay">
          Clone source{transformed ? " •" : ""} ▾
        </Button>
        {open && (
          <>
            <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setOpen(false)} />
            <div
              role="dialog"
              aria-label="Clone source"
              className="absolute left-0 top-full z-50 mt-1 flex w-64 flex-col gap-2 rounded-md border border-[var(--border)] bg-[var(--surface)] p-3 shadow-lg"
            >
              <span className="text-[11px] font-semibold text-[var(--text)]">Transform</span>
              <div className="flex items-center gap-1">
                <InlineNumber label="W" suffix="%" value={clone.scaleX} min={SCALE_MIN} max={SCALE_MAX} width="3.5rem" onChange={(v) => setScale("scaleX", v)} />
                <ToolButton
                  size="sm"
                  title={clone.linkScale ? "Width and height are linked. Click to unlink" : "Link width and height"}
                  pressed={clone.linkScale}
                  onClick={() => onChange({ linkScale: !clone.linkScale, ...(!clone.linkScale ? { scaleY: clone.scaleX } : {}) })}
                >
                  <Icon name="link" size={12} />
                </ToolButton>
                <InlineNumber label="H" suffix="%" value={clone.scaleY} min={SCALE_MIN} max={SCALE_MAX} width="3.5rem" onChange={(v) => setScale("scaleY", v)} />
              </div>
              <div className="flex items-center gap-1">
                <InlineNumber label="Angle" suffix="°" value={clone.angle} min={-180} max={180} width="3.5rem" onChange={(angle) => onChange({ angle })} />
                <ToolButton size="sm" title="Flip horizontal" pressed={clone.flipX} onClick={() => onChange({ flipX: !clone.flipX })}>
                  <Icon name="flipH" size={12} />
                </ToolButton>
                <ToolButton size="sm" title="Flip vertical" pressed={clone.flipY} onClick={() => onChange({ flipY: !clone.flipY })}>
                  <Icon name="flipV" size={12} />
                </ToolButton>
                <Button
                  variant="ghost"
                  title="Reset the clone transform"
                  disabled={!transformed}
                  onClick={() => onChange({ scaleX: 100, scaleY: 100, angle: 0, flipX: false, flipY: false })}
                >
                  <Icon name="undo" size={12} />
                </Button>
              </div>
              <span className="mt-1 text-[11px] font-semibold text-[var(--text)]">Overlay</span>
              <Toggle label="Show overlay" checked={clone.showOverlay} onChange={(showOverlay) => onChange({ showOverlay })} />
              <InlineNumber
                label="Opacity"
                suffix="%"
                value={clone.overlayOpacity}
                min={1}
                max={100}
                integer
                onChange={(overlayOpacity) => onChange({ overlayOpacity })}
              />
              <Toggle label="Clipped to the brush" checked={clone.overlayClipped} onChange={(overlayClipped) => onChange({ overlayClipped })} />
              <Toggle label="Auto hide while painting" checked={clone.overlayAutoHide} onChange={(overlayAutoHide) => onChange({ overlayAutoHide })} />
              <Toggle label="Invert" checked={clone.overlayInvert} onChange={(overlayInvert) => onChange({ overlayInvert })} />
              <Button variant="ghost" onClick={() => onChange({ ...DEFAULT_CLONE, mode: clone.mode, aligned: clone.aligned, sample: clone.sample, ignoreAdjustments: clone.ignoreAdjustments })}>
                Reset clone source options
              </Button>
            </div>
          </>
        )}
      </span>
    </>
  );
};

export const HealOptions = ({ heal, onChange }: { heal: HealSettings; onChange: (patch: Partial<HealSettings>) => void }) => (
  <>
    <InlineSelect label="Mode" width="7rem" value={heal.mode} options={HEAL_MODES} onChange={(mode) => onChange({ mode })} />
    <BarDivider />
    <span className="flex items-center gap-0.5" role="radiogroup" aria-label="Type">
      <span className="mr-1 text-[11px] text-[var(--text-faint)]">Type</span>
      {HEAL_TYPES.map((t) => (
        <button
          key={t.value}
          type="button"
          role="radio"
          aria-checked={heal.type === t.value}
          title={t.hint}
          onClick={() => onChange({ type: t.value })}
          className={`rounded px-1.5 py-0.5 text-[11px] transition-colors ${
            heal.type === t.value
              ? "bg-[var(--accent)] text-[var(--accent-text)]"
              : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
          }`}
        >
          {t.label}
        </button>
      ))}
    </span>
    <BarDivider />
    <Toggle label="Sample all layers" checked={heal.sampleAll} onChange={(sampleAll) => onChange({ sampleAll })} />
    <InlineNumber
      label="Diffusion"
      value={heal.diffusion}
      min={DIFFUSION_MIN}
      max={DIFFUSION_MAX}
      integer
      width="2.5rem"
      onChange={(diffusion) => onChange({ diffusion })}
    />
  </>
);
