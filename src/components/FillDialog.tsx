/**
 * Edit ▸ Fill… (Shift+F5), as in Photoshop: one dialog for every kind of
 * fill — foreground, background, any colour, black, 50% grey, white,
 * patterns with scripted layouts, and Content-Aware — with the blending
 * settings beside them. Also serves Fill Path (with feather and anti-alias).
 *
 * The dialog edits a copy of the shared fill settings; OK applies and
 * remembers them, so the Paint Bucket and the next fill start from here.
 */
import { useId, useMemo, useState } from "react";
import type { PatternKind, PatternSpec } from "../types";
import { Modal } from "./Dialogs";
import { Button, NumberInput } from "./controls";
import { Amount, Check, Choice, Fieldset, rowLabel, Swatch } from "./styleControls";
import { DEFAULT_PATTERN, PATTERNS } from "../lib/gradients";
import type { ContentAwareSettings, FillBlendMode, FillContents, FillPatternSettings, FillSettings, PatternScript } from "../lib/fill/settings";
import { FILL_BLEND_MODES, FILL_CONTENTS, PATTERN_SCRIPTS, ROTATION_ADAPTATIONS, solidColorOf } from "../lib/fill/settings";
import type { CustomPattern } from "../lib/fill/patterns";
import { presetTile, renderPattern } from "../lib/fill/patterns";
import { encodeRgbaPng } from "../lib/selection/pixels";

export interface PathFillExtras {
  /** mm */
  featherMm: number;
  antiAlias: boolean;
}

export interface FillDialogProps {
  title?: string;
  initial: FillSettings;
  colors: { foreground: string; background: string };
  patterns: CustomPattern[];
  /** What the fill lands on, in words ("the selection on “Layer 1”"). */
  targetLabel: string;
  /** The fill paints a layer mask (in greys). */
  maskTarget?: boolean;
  hasSelection: boolean;
  canAi: boolean;
  /** Fill Path: offer feather and anti-alias. */
  path?: boolean;
  onDefinePattern: (name: string) => Promise<CustomPattern | null>;
  onDeletePattern: (id: string) => void;
  onApply: (settings: FillSettings, extras: PathFillExtras) => void;
  onClose: () => void;
}

/** A small live picture of the pattern, laid out by its script. */
const PatternPreview = ({ settings }: { settings: FillPatternSettings }) => {
  const url = useMemo(() => {
    const ref = settings.pattern;
    if (ref.type !== "preset") return null;
    const W = 168;
    const H = 84;
    const mm = Math.max(0.2, ref.spec.scale) * (settings.scale / 100);
    // About four tiles across, whatever their size.
    const perMm = W / (mm * 4);
    const tile = presetTile(ref.spec, Math.max(8, Math.min(256, mm * perMm)));
    const img = renderPattern({
      width: W,
      height: H,
      toLabel: { a: 1 / perMm, b: 0, c: 0, d: 1 / perMm, e: 0, f: 0 },
      tile: { img: tile, widthMm: ref.spec.scale, heightMm: ref.spec.scale },
      settings,
      bounds: { x0: 0, y0: 0, x1: W, y1: H },
    });
    return encodeRgbaPng(img);
  }, [settings]);
  if (!url) return null;
  return (
    <img
      src={url}
      alt="Pattern preview"
      width={168}
      height={84}
      className="checker-bg rounded-[4px] border border-[var(--border)]"
      style={{ imageRendering: "auto" }}
    />
  );
};

const thumbOf = (spec: PatternSpec, kind: PatternKind) =>
  encodeRgbaPng(presetTile({ ...spec, kind, background: spec.background === "none" ? "#ffffff" : spec.background }, 24));

/** Presets and defined patterns as a grid of tiles, as Photoshop's picker shows them. */
const PatternPicker = ({
  settings,
  patterns,
  onChange,
  onDelete,
}: {
  settings: FillPatternSettings;
  patterns: CustomPattern[];
  onChange: (p: FillPatternSettings["pattern"]) => void;
  onDelete: (id: string) => void;
}) => {
  const id = useId();
  const ref = settings.pattern;
  const spec: PatternSpec = ref.type === "preset" ? ref.spec : DEFAULT_PATTERN;
  const thumbs = useMemo(() => PATTERNS.map((p) => ({ ...p, url: thumbOf(spec, p.kind) })), [spec.foreground, spec.background]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosenCustom = ref.type === "custom" ? patterns.find((p) => p.id === ref.id) : undefined;
  return (
    <div className="flex items-start gap-2">
      <span id={id} className={`${rowLabel} pt-1.5`}>
        Pattern
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div role="radiogroup" aria-labelledby={id} className="grid grid-cols-8 gap-1">
          {thumbs.map((p) => {
            const on = ref.type === "preset" && ref.spec.kind === p.kind;
            return (
              <button
                key={p.kind}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={p.label}
                title={p.label}
                onClick={() => onChange({ type: "preset", spec: { ...spec, kind: p.kind } })}
                className={`aspect-square rounded-[4px] border-2 ${on ? "border-[var(--accent)]" : "border-[var(--border)] hover:border-[var(--border-strong)]"}`}
                style={{ backgroundImage: `url("${p.url}")`, backgroundSize: "cover" }}
              />
            );
          })}
          {patterns.map((p) => {
            const on = ref.type === "custom" && ref.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                aria-label={`Defined pattern: ${p.name}`}
                title={`${p.name} · ${p.widthMm.toFixed(1)} × ${p.heightMm.toFixed(1)} mm`}
                onClick={() => onChange({ type: "custom", id: p.id })}
                className={`aspect-square rounded-[4px] border-2 ${on ? "border-[var(--accent)]" : "border-[var(--border)] hover:border-[var(--border-strong)]"}`}
                style={{ backgroundImage: `url("${p.src}")`, backgroundSize: "contain", backgroundRepeat: "no-repeat", backgroundPosition: "center", backgroundColor: "#ffffff" }}
              />
            );
          })}
        </div>
        {chosenCustom && (
          <div className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
            <span className="truncate">
              {chosenCustom.name} · {chosenCustom.widthMm.toFixed(1)} × {chosenCustom.heightMm.toFixed(1)} mm
            </span>
            <button type="button" className="text-[var(--danger,#dc2626)] hover:underline" onClick={() => onDelete(chosenCustom.id)}>
              Delete pattern
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

const FillDialog = ({
  title = "Fill",
  initial,
  colors,
  patterns,
  targetLabel,
  maskTarget = false,
  hasSelection,
  canAi,
  path = false,
  onDefinePattern,
  onDeletePattern,
  onApply,
  onClose,
}: FillDialogProps) => {
  const [s, setS] = useState<FillSettings>(initial);
  const [extras, setExtras] = useState<PathFillExtras>({ featherMm: 0, antiAlias: true });
  const [patternName, setPatternName] = useState("");
  const [defining, setDefining] = useState(false);
  const set = (patch: Partial<FillSettings>) => setS((v) => ({ ...v, ...patch }));
  const setPattern = (patch: Partial<FillPatternSettings>) => setS((v) => ({ ...v, pattern: { ...v.pattern, ...patch } }));
  const setCa = (patch: Partial<ContentAwareSettings>) => setS((v) => ({ ...v, contentAware: { ...v.contentAware, ...patch } }));
  const ref = s.pattern.pattern;
  const spec = ref.type === "preset" ? ref.spec : null;
  const setSpec = (patch: Partial<PatternSpec>) => spec && setPattern({ pattern: { type: "preset", spec: { ...spec, ...patch } } });
  const solid = solidColorOf(s.contents, { ...colors, color: s.color });
  const contentAware = s.contents === "content-aware";
  const aiEngine = contentAware && s.contentAware.engine === "ai";
  const scattered = s.pattern.script === "random" || s.pattern.script === "spiral";
  const blocked = contentAware && !path && !hasSelection ? "Content-Aware replaces a selection — select what to replace first." : aiEngine && path ? "The AI engine fills selections, not paths." : null;

  return (
    <Modal title={title} onClose={onClose} width="30rem">
      <form
        className="flex max-h-[78vh] flex-col gap-3 overflow-y-auto pr-1"
        onSubmit={(e) => {
          e.preventDefault();
          if (blocked) return;
          onApply(s, extras);
          onClose();
        }}
      >
        <p className="text-[11px] text-[var(--text-faint)]">
          Fills {targetLabel}
          {maskTarget ? " — in greys: white reveals, black hides." : "."}
        </p>

        <Fieldset legend="Contents">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <Choice<FillContents> label="Contents" value={s.contents} options={FILL_CONTENTS} onChange={(contents) => set({ contents })} />
            </div>
            {solid && (
              <span
                aria-label={`Fill colour ${solid}`}
                role="img"
                className="h-7 w-9 shrink-0 rounded-[4px] border border-[var(--border-strong)]"
                style={{ background: solid }}
              />
            )}
          </div>
          {s.contents === "color" && (
            <div className="flex items-center gap-2">
              <span className={rowLabel}>Colour</span>
              <Swatch label="Fill colour" value={s.color} onChange={(color) => set({ color })} />
              <span className="text-[11px] tabular-nums text-[var(--text-faint)]">{s.color}</span>
            </div>
          )}
          {(s.contents === "foreground" || s.contents === "background") && (
            <p className="pl-[6rem] text-[10.5px] text-[var(--text-faint)]">
              The toolbar's {s.contents} colour. Alt+Backspace fills with the foreground, Ctrl+Backspace with the background.
            </p>
          )}
        </Fieldset>

        {s.contents === "pattern" && (
          <Fieldset legend="Pattern options">
            <PatternPicker
              settings={s.pattern}
              patterns={patterns}
              onChange={(pattern) => setPattern({ pattern })}
              onDelete={(id) => {
                onDeletePattern(id);
                if (ref.type === "custom" && ref.id === id) setPattern({ pattern: { type: "preset", spec: { ...DEFAULT_PATTERN } } });
              }}
            />
            {spec && (
              <>
                <div className="flex items-center gap-2">
                  <span className={rowLabel}>Colours</span>
                  <Swatch label="Pattern colour" value={spec.foreground} onChange={(foreground) => setSpec({ foreground })} />
                  {spec.background !== "none" && <Swatch label="Ground colour" value={spec.background} onChange={(background) => setSpec({ background })} />}
                  <Check label="Transparent ground" checked={spec.background === "none"} onChange={(on) => setSpec({ background: on ? "none" : "#ffffff" })} />
                </div>
                <div className="pl-[6rem]">
                  <NumberInput label="Tile size" suffix="mm" value={spec.scale} min={0.2} max={100} step={0.1} onChange={(scale) => setSpec({ scale })} />
                </div>
              </>
            )}
            <Choice<PatternScript> label="Script" value={s.pattern.script} options={PATTERN_SCRIPTS} onChange={(script) => setPattern({ script })} />
            <p className="pl-[6rem] text-[10.5px] text-[var(--text-faint)]">{PATTERN_SCRIPTS.find((x) => x.value === s.pattern.script)?.hint}</p>
            <Amount label="Pattern scale" shown="Scale" value={s.pattern.scale} min={10} max={1000} suffix="%" onChange={(scale) => setPattern({ scale })} />
            <Amount label="Pattern angle" shown="Angle" value={s.pattern.angle} min={-180} max={180} suffix="°" onChange={(angle) => setPattern({ angle })} />
            {scattered && (
              <>
                <Amount label={s.pattern.script === "spiral" ? "Spacing" : "Density"} value={s.pattern.density} min={1} max={200} suffix="%" onChange={(density) => setPattern({ density })} />
                <Amount label="Variation" value={s.pattern.variation} min={0} max={100} suffix="%" onChange={(variation) => setPattern({ variation })} />
                <div className="pl-[6rem]">
                  <Button onClick={() => setPattern({ seed: (s.pattern.seed * 48271 + 11) % 2147483647 })} title="Lay the tiles out differently">
                    Shuffle layout
                  </Button>
                </div>
              </>
            )}
            <div className="flex items-start gap-2">
              <span className={rowLabel}>Preview</span>
              {spec ? (
                <PatternPreview settings={s.pattern} />
              ) : (
                <span className="text-[10.5px] text-[var(--text-faint)]">Defined patterns are previewed in their tile above.</span>
              )}
            </div>
            <div className="flex items-center gap-2 border-t border-[var(--border)] pt-2">
              <span className={rowLabel}>New pattern</span>
              <input
                aria-label="New pattern name"
                placeholder={hasSelection ? "Name (from the selection)" : "Name (from the whole label)"}
                value={patternName}
                onChange={(e) => setPatternName(e.target.value)}
                className="min-w-0 flex-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-[11.5px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
              />
              <Button
                disabled={defining}
                title="Edit ▸ Define Pattern: what is visible in the selection becomes a tile"
                onClick={async () => {
                  setDefining(true);
                  const made = await onDefinePattern(patternName);
                  setDefining(false);
                  if (made) {
                    setPatternName("");
                    setPattern({ pattern: { type: "custom", id: made.id } });
                  }
                }}
              >
                Define
              </Button>
            </div>
          </Fieldset>
        )}

        {contentAware && (
          <Fieldset legend="Content-Aware options">
            <Choice<ContentAwareSettings["engine"]>
              label="Engine"
              value={s.contentAware.engine}
              options={[
                { label: "Built-in (patch synthesis)", value: "builtin" },
                { label: canAi ? "AI model (local server)" : "AI model — server not running", value: "ai" },
              ]}
              onChange={(engine) => setCa({ engine })}
            />
            {aiEngine ? (
              <p className="pl-[6rem] text-[10.5px] text-[var(--text-faint)]">
                {canAi
                  ? "The removal model rebuilds the selection; the result lands on a new layer you can hide or delete."
                  : "Start the local AI server (Generative AI panel), or use the built-in engine."}
              </p>
            ) : (
              <>
                <Check
                  label="Colour adaptation"
                  title="Let patches shift in brightness and colour to blend in with their surroundings"
                  checked={s.contentAware.colorAdaptation}
                  onChange={(colorAdaptation) => setCa({ colorAdaptation })}
                />
                <Choice
                  label="Rotation adaptation"
                  value={s.contentAware.rotationAdaptation}
                  options={ROTATION_ADAPTATIONS.map((r) => ({ label: r.degrees ? `${r.label} (±${r.degrees}°)` : r.label, value: r.value }))}
                  onChange={(rotationAdaptation) => setCa({ rotationAdaptation })}
                />
                <div className="flex flex-wrap gap-x-4 gap-y-1 pl-[6rem]">
                  <Check label="Scale" title="Let patches be resized to match patterns of other sizes" checked={s.contentAware.scale} onChange={(scale) => setCa({ scale })} />
                  <Check label="Mirror" title="Let patches be flipped, for symmetrical subjects" checked={s.contentAware.mirror} onChange={(mirror) => setCa({ mirror })} />
                  <Check
                    label="Sample all layers"
                    title="Learn from everything visible; off, only from the target layer's own pixels"
                    checked={s.contentAware.sampleAll}
                    onChange={(sampleAll) => setCa({ sampleAll })}
                  />
                </div>
                <Choice
                  label="Sampling area"
                  value={s.contentAware.sampling}
                  options={[
                    { label: "Around the selection", value: "auto" },
                    { label: "Whole label", value: "whole" },
                  ]}
                  onChange={(sampling) => setCa({ sampling })}
                />
                {s.contentAware.sampling === "auto" && (
                  <Amount label="Sampling margin" shown="Margin" value={s.contentAware.samplingMargin} min={1} max={200} suffix="mm" onChange={(samplingMargin) => setCa({ samplingMargin })} />
                )}
                <Choice
                  label="Quality"
                  value={s.contentAware.quality}
                  options={[
                    { label: "Fast", value: "fast" },
                    { label: "Normal", value: "normal" },
                    { label: "Best (slower)", value: "best" },
                  ]}
                  onChange={(quality) => setCa({ quality })}
                />
              </>
            )}
          </Fieldset>
        )}

        {!aiEngine && (
          <Fieldset legend="Blending">
            <Choice<FillBlendMode> label="Mode" value={s.blendMode} options={FILL_BLEND_MODES} onChange={(blendMode) => set({ blendMode })} />
            <Amount label="Opacity" value={s.opacity} min={1} max={100} suffix="%" onChange={(opacity) => set({ opacity })} />
            <div className="flex flex-wrap gap-x-4 gap-y-1 pl-[6rem]">
              <Check
                label="Preserve transparency"
                title={maskTarget ? "Masks have no transparency" : "Only change pixels that already have paint"}
                checked={!maskTarget && s.preserveTransparency}
                onChange={(preserveTransparency) => set({ preserveTransparency })}
              />
              {!maskTarget && (
                <Check label="Fill on a new layer" title="Keep the fill separate, on a new pixel layer" checked={s.newLayer} onChange={(newLayer) => set({ newLayer })} />
              )}
            </div>
          </Fieldset>
        )}

        {path && !aiEngine && (
          <Fieldset legend="Rendering">
            <div className="pl-[6rem]">
              <NumberInput label="Feather radius" suffix="mm" value={extras.featherMm} min={0} max={50} step={0.1} allowMin onChange={(featherMm) => setExtras((x) => ({ ...x, featherMm }))} />
            </div>
            <div className="pl-[6rem]">
              <Check label="Anti-aliased" checked={extras.antiAlias} onChange={(antiAlias) => setExtras((x) => ({ ...x, antiAlias }))} />
            </div>
          </Fieldset>
        )}

        {blocked && (
          <p role="alert" className="text-[11px] text-[var(--danger,#dc2626)]">
            {blocked}
          </p>
        )}
        <div className="mt-1 flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={!!blocked}>
            OK
          </Button>
        </div>
      </form>
    </Modal>
  );
};

export default FillDialog;

/** Edit ▸ Define Pattern…: name the tile made from the selection (or the whole label). */
export const DefinePatternDialog = ({
  hasSelection,
  count,
  onDefine,
  onClose,
}: {
  hasSelection: boolean;
  /** Patterns defined so far, for the suggested name. */
  count: number;
  onDefine: (name: string) => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState(`Pattern ${count + 1}`);
  return (
    <Modal title="Define Pattern" onClose={onClose} width="24rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onDefine(name);
          onClose();
        }}
      >
        <p className="text-[11px] text-[var(--text-faint)]">
          {hasSelection
            ? "What is visible inside the selection becomes a pattern tile; outside its shape the tile is transparent."
            : "Nothing is selected, so the whole label becomes the tile. Select an area first for a smaller tile."}
        </p>
        <label className="flex flex-col gap-1 text-[11px] font-medium text-[var(--text-dim)]">
          Name
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[12px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
          />
        </label>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            OK
          </Button>
        </div>
      </form>
    </Modal>
  );
};
