/**
 * Camera Raw ▸ Masking: create masks of every kind, the Masks list (with
 * each mask's components, its eye, rename, invert, duplicate, delete, and
 * Add / Subtract / Intersect), the selected component's own settings and
 * the selected mask's local sliders.
 */
import { useState } from "react";
import type { CameraRawLocal, CameraRawMask, CameraRawMaskComponent, CameraRawMaskKind, CameraRawMaskMode } from "../../types";
import { CAMERA_RAW_LIMITS, CAMERA_RAW_MASK_KINDS, crId, defaultLocal, LOCAL_SLIDERS, maskKindLabel } from "../../lib/filters/cameraRaw";
import { Button } from "../controls";
import type { Edit, S } from "./util";
import { hsl, rgbCss } from "./util";
import { Check, CRSlider, DualRange, EyeIcon, Group, Hint, HueSatPicker } from "./ui";

export interface BrushSettings {
  /** Radius, as a fraction of the longer side. */
  size: number;
  feather: number;
  flow: number;
  density: number;
  erase: boolean;
}

export interface MaskOverlaySettings {
  show: boolean;
  color: string;
  opacity: number;
}

export interface MaskingPanelProps {
  s: S;
  edit: Edit;
  selMask: string | null;
  selComp: string | null;
  select: (mask: string | null, comp?: string | null) => void;
  /** Add / Subtract / Intersect: the next kind picked joins the selected mask in this mode. */
  adding: CameraRawMaskMode | null;
  setAdding: (mode: CameraRawMaskMode | null) => void;
  onCreate: (kind: CameraRawMaskKind) => void;
  aiAvailable: boolean;
  aiBusy: boolean;
  brush: BrushSettings;
  setBrush: (b: BrushSettings) => void;
  overlay: MaskOverlaySettings;
  setOverlay: (o: MaskOverlaySettings) => void;
  lumMap: boolean;
  setLumMap: (on: boolean) => void;
  /** Objects: waiting for a box to be dragged. */
  objectsPending: boolean;
}

const MODE_SIGN: Record<CameraRawMaskMode, string> = { add: "+", subtract: "−", intersect: "∩" };
const MODE_LABEL: Record<CameraRawMaskMode, string> = { add: "Add", subtract: "Subtract", intersect: "Intersect" };
const GROUPS: { id: (typeof LOCAL_SLIDERS)[number]["group"]; label: string }[] = [
  { id: "color", label: "Color" },
  { id: "light", label: "Light" },
  { id: "presence", label: "Presence" },
  { id: "curve", label: "Curve" },
  { id: "detail", label: "Detail" },
];

export const MaskingPanel = (p: MaskingPanelProps) => {
  const { s, edit } = p;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const mask = s.masks.find((m) => m.id === p.selMask) ?? null;
  const comp = mask?.components.find((c) => c.id === p.selComp) ?? null;

  const patchMask = (id: string, fn: (m: CameraRawMask) => CameraRawMask, mode: "coalesce" | "step" = "step") =>
    edit((c) => ({ ...c, masks: c.masks.map((m) => (m.id === id ? fn(m) : m)) }), mode);
  const patchComp = (patch: Partial<CameraRawMaskComponent>, mode: "coalesce" | "step" = "coalesce") =>
    mask && comp && patchMask(mask.id, (m) => ({ ...m, components: m.components.map((c) => (c.id === comp.id ? ({ ...c, ...patch } as CameraRawMaskComponent) : c)) }), mode);
  const setLocal = (key: keyof CameraRawLocal, v: CameraRawLocal[keyof CameraRawLocal]) => mask && patchMask(mask.id, (m) => ({ ...m, adjust: { ...m.adjust, [key]: v } }), "coalesce");

  const commitRename = () => {
    if (renaming) patchMask(renaming, (m) => ({ ...m, name: name.trim().slice(0, 60) || m.name }));
    setRenaming(null);
  };

  const duplicate = (m: CameraRawMask) => {
    if (s.masks.length >= CAMERA_RAW_LIMITS.masks) return;
    const copy: CameraRawMask = { ...structuredCloneish(m), id: crId("k"), name: `${m.name} copy`, components: m.components.map((c) => ({ ...structuredCloneish(c), id: crId("m") })) };
    edit((c) => {
      const i = c.masks.findIndex((x) => x.id === m.id);
      const masks = c.masks.slice();
      masks.splice(i + 1, 0, copy);
      return { ...c, masks };
    }, "step");
    p.select(copy.id, copy.components[0]?.id ?? null);
  };

  const remove = (m: CameraRawMask) => {
    edit((c) => ({ ...c, masks: c.masks.filter((x) => x.id !== m.id) }), "step");
    if (p.selMask === m.id) p.select(null);
  };

  const removeComp = (c: CameraRawMaskComponent) => {
    if (!mask) return;
    if (mask.components.length <= 1) return remove(mask);
    patchMask(mask.id, (m) => ({ ...m, components: m.components.filter((x) => x.id !== c.id) }));
    p.select(mask.id, mask.components.find((x) => x.id !== c.id)?.id ?? null);
  };

  const full = s.masks.length >= CAMERA_RAW_LIMITS.masks;
  const compFull = !!mask && mask.components.length >= CAMERA_RAW_LIMITS.components;

  return (
    <div className="flex flex-col">
      <section aria-label="Create new mask" className="border-b border-[var(--border)] p-3">
        <h3 className="mb-2 text-[11.5px] font-semibold">{p.adding && mask ? `${MODE_LABEL[p.adding]} to ${mask.name}` : "Create new mask"}</h3>
        <div className="grid grid-cols-2 gap-1">
          {CAMERA_RAW_MASK_KINDS.map((k) => {
            const disabled = (k.ai && !p.aiAvailable) || p.aiBusy || (p.adding ? compFull : full);
            return (
              <button
                key={k.kind}
                type="button"
                disabled={disabled}
                title={k.ai && !p.aiAvailable ? `${k.description} The AI server isn't running, so AI masks are unavailable.` : k.description}
                onClick={() => p.onCreate(k.kind)}
                aria-pressed={k.kind === "objects" && p.objectsPending}
                className="flex items-center gap-1.5 rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-left text-[10.5px] text-[var(--text)] hover:border-[var(--border-strong)] disabled:cursor-not-allowed disabled:opacity-40 aria-pressed:border-[var(--accent)]"
              >
                {k.ai && <span className="text-[9px] font-semibold text-[var(--accent)]">AI</span>}
                {k.label}
              </button>
            );
          })}
        </div>
        {!p.aiAvailable && <p className="mt-2 text-[10.5px] text-[var(--text-faint)]">Subject, Sky, Background, Objects and People need the local AI server. Start it to use them.</p>}
        {p.aiBusy && <p className="mt-2 text-[10.5px] text-[var(--text-dim)]">Finding the mask…</p>}
        {p.objectsPending && <p className="mt-2 text-[10.5px] text-[var(--text-dim)]">Drag a box round the object in the picture (Esc to cancel).</p>}
        {p.adding && (
          <Button variant="ghost" onClick={() => p.setAdding(null)}>
            Cancel {MODE_LABEL[p.adding].toLowerCase()}
          </Button>
        )}
      </section>

      <section aria-label="Masks" className="border-b border-[var(--border)] p-3">
        <h3 className="mb-2 text-[11.5px] font-semibold">Masks</h3>
        {s.masks.length === 0 && <Hint>No masks yet. Make one above: it gets its own sliders, applied only where the mask covers.</Hint>}
        <ul className="flex flex-col gap-1">
          {s.masks.map((m) => {
            const selected = m.id === p.selMask;
            return (
              <li key={m.id} className={`rounded border ${selected ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)]"}`}>
                <div className="flex items-center gap-1 px-1.5 py-1">
                  <button
                    type="button"
                    aria-label={m.visible ? `Hide ${m.name}` : `Show ${m.name}`}
                    aria-pressed={!m.visible}
                    title={m.visible ? "Hide this mask's effect" : "Show this mask's effect"}
                    onClick={() => patchMask(m.id, (x) => ({ ...x, visible: !x.visible }))}
                    className="rounded px-0.5 text-[var(--text-dim)] hover:text-[var(--text)]"
                  >
                    <EyeIcon off={!m.visible} />
                  </button>
                  {renaming === m.id ? (
                    <input
                      autoFocus
                      aria-label="Mask name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitRename();
                        if (e.key === "Escape") setRenaming(null);
                      }}
                      className="min-w-0 flex-1 rounded border border-[var(--accent)] bg-[var(--surface-2)] px-1 text-[11px]"
                    />
                  ) : (
                    <button
                      type="button"
                      aria-pressed={selected}
                      onClick={() => p.select(m.id, m.components[0]?.id ?? null)}
                      onDoubleClick={() => {
                        setRenaming(m.id);
                        setName(m.name);
                      }}
                      className="min-w-0 flex-1 truncate text-left text-[11px] text-[var(--text)]"
                      title="Double-click to rename"
                    >
                      {m.name}
                    </button>
                  )}
                  <span className="text-[10px] text-[var(--text-faint)]">{m.invert ? "inverted" : ""}</span>
                </div>
                {selected && (
                  <div className="flex flex-col gap-1 border-t border-[var(--border)] px-1.5 py-1.5">
                    <ul aria-label={`${m.name} components`} className="flex flex-col gap-0.5">
                      {m.components.map((c, i) => (
                        <li key={c.id} className={`flex items-center gap-1 rounded px-1 ${c.id === p.selComp ? "bg-[var(--surface-3)]" : ""}`}>
                          <span className="w-3 text-center text-[11px] text-[var(--text-faint)]" title={MODE_LABEL[c.mode]}>
                            {i === 0 ? "" : MODE_SIGN[c.mode]}
                          </span>
                          <button type="button" aria-pressed={c.id === p.selComp} onClick={() => p.select(m.id, c.id)} className="flex-1 truncate text-left text-[10.5px] text-[var(--text-dim)]">
                            {maskKindLabel(c.kind)} {i + 1}
                          </button>
                          <label className="flex items-center gap-1 text-[10px] text-[var(--text-faint)]" title="Invert this component">
                            <input
                              type="checkbox"
                              aria-label={`Invert ${maskKindLabel(c.kind)} ${i + 1}`}
                              checked={c.invert}
                              onChange={(e) => patchMask(m.id, (x) => ({ ...x, components: x.components.map((y) => (y.id === c.id ? ({ ...y, invert: e.target.checked } as CameraRawMaskComponent) : y)) }))}
                            />
                            Inv
                          </label>
                          <button type="button" aria-label={`Delete ${maskKindLabel(c.kind)} ${i + 1}`} title="Delete this component" onClick={() => removeComp(c)} className="px-1 text-[11px] text-[var(--text-faint)] hover:text-[var(--danger)]">
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                    <div className="flex flex-wrap gap-1">
                      {(["add", "subtract", "intersect"] as CameraRawMaskMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          aria-pressed={p.adding === mode}
                          disabled={compFull}
                          onClick={() => p.setAdding(p.adding === mode ? null : mode)}
                          className={`rounded border px-1.5 py-0.5 text-[10.5px] disabled:opacity-40 ${p.adding === mode ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-dim)]"}`}
                        >
                          {MODE_LABEL[mode]}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <Check label="Invert" checked={m.invert} onChange={(invert) => patchMask(m.id, (x) => ({ ...x, invert }))} />
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setRenaming(m.id);
                          setName(m.name);
                        }}
                      >
                        Rename
                      </Button>
                      <Button variant="ghost" onClick={() => duplicate(m)} disabled={full}>
                        Duplicate
                      </Button>
                      <Button variant="danger" onClick={() => remove(m)}>
                        Delete mask
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <div className="mt-2 flex flex-col gap-2">
          <Check label="Show overlay" checked={p.overlay.show} onChange={(show) => p.setOverlay({ ...p.overlay, show })} title="Tint the area the selected mask covers" />
          {p.overlay.show && (
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-[10.5px] text-[var(--text-dim)]">
                <input type="color" aria-label="Overlay color" value={p.overlay.color} onChange={(e) => p.setOverlay({ ...p.overlay, color: e.target.value })} className="h-5 w-7" />
                Color
              </label>
              <div className="flex-1">
                <CRSlider label="Overlay opacity" value={p.overlay.opacity} min={0} max={100} suffix=" %" resetTo={50} onChange={(opacity) => p.setOverlay({ ...p.overlay, opacity })} />
              </div>
            </div>
          )}
        </div>
      </section>

      {mask && comp && <ComponentSettings comp={comp} patch={patchComp} brush={p.brush} setBrush={p.setBrush} lumMap={p.lumMap} setLumMap={p.setLumMap} />}

      {mask && (
        <section aria-label={`${mask.name} adjustments`} className="flex flex-col gap-3 p-3">
          <div className="flex items-center justify-between">
            <h3 className="text-[11.5px] font-semibold">{mask.name}</h3>
            <Button variant="ghost" onClick={() => patchMask(mask.id, (m) => ({ ...m, adjust: defaultLocal(), amount: 100 }))} title="Set every slider of this mask back to 0">
              Reset sliders
            </Button>
          </div>
          <CRSlider label="Amount" value={mask.amount} {...CAMERA_RAW_LIMITS.maskAmount} resetTo={100} suffix=" %" onChange={(amount) => patchMask(mask.id, (m) => ({ ...m, amount }), "coalesce")} />
          {GROUPS.map((g) => {
            const sliders = LOCAL_SLIDERS.filter((l) => l.group === g.id);
            if (!sliders.length) return null;
            return (
              <Group key={g.id} label={g.label}>
                {sliders.map((l) => (
                  <CRSlider key={l.key} label={l.label} value={mask.adjust[l.key]} min={l.min} max={l.max} step={l.step} resetTo={0} signed onChange={(v) => setLocal(l.key, v)} />
                ))}
                {g.id === "color" && <ColorSwatch value={mask.adjust.color} onChange={(color) => setLocal("color", color)} />}
              </Group>
            );
          })}
        </section>
      )}
    </div>
  );
};

/** The Color swatch of a mask: a tint, picked by hue and saturation. */
const ColorSwatch = ({ value, onChange }: { value: CameraRawLocal["color"]; onChange: (v: CameraRawLocal["color"]) => void }) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] text-[var(--text-dim)]">Color</span>
        <button
          type="button"
          aria-label="Color swatch"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="relative h-5 w-9 rounded border border-[var(--border)]"
          style={{ background: value.saturation ? hsl(value.hue, value.saturation, 50) : "repeating-linear-gradient(45deg, #777 0 3px, #555 3px 6px)" }}
          title={value.saturation ? `Hue ${value.hue}°, saturation ${value.saturation}` : "No tint"}
        />
      </div>
      {open && (
        <div className="flex flex-col gap-2 rounded border border-[var(--border)] p-2">
          <HueSatPicker label="Color picker" hue={value.hue} saturation={value.saturation} onChange={(hue, saturation) => onChange({ hue, saturation })} />
          <CRSlider label="Color Hue" value={value.hue} min={0} max={359} resetTo={0} onChange={(hue) => onChange({ ...value, hue })} />
          <CRSlider label="Color Saturation" value={value.saturation} min={0} max={100} resetTo={0} onChange={(saturation) => onChange({ ...value, saturation })} />
        </div>
      )}
    </div>
  );
};

/** The selected component's own settings. */
const ComponentSettings = ({
  comp,
  patch,
  brush,
  setBrush,
  lumMap,
  setLumMap,
}: {
  comp: CameraRawMaskComponent;
  patch: (p: Partial<CameraRawMaskComponent>, mode?: "coalesce" | "step") => void;
  brush: BrushSettings;
  setBrush: (b: BrushSettings) => void;
  lumMap: boolean;
  setLumMap: (on: boolean) => void;
}) => (
  <section aria-label={`${maskKindLabel(comp.kind)} settings`} className="flex flex-col gap-3 border-b border-[var(--border)] p-3">
    <h3 className="text-[11.5px] font-semibold">{maskKindLabel(comp.kind)}</h3>
    {comp.kind === "brush" && (
      <>
        <Hint>Paint on the picture. Hold Alt (or tick Erase) to take away; [ and ] change the size.</Hint>
        <CRSlider label="Size" value={Math.round(brush.size * 1000) / 10} min={0.5} max={40} step={0.5} suffix=" %" resetTo={5} onChange={(v) => setBrush({ ...brush, size: v / 100 })} />
        <CRSlider label="Feather" value={brush.feather} min={0} max={100} resetTo={50} onChange={(feather) => setBrush({ ...brush, feather })} />
        <CRSlider label="Flow" value={brush.flow} min={0} max={100} resetTo={100} onChange={(flow) => setBrush({ ...brush, flow })} />
        <CRSlider label="Density" value={brush.density} min={0} max={100} resetTo={100} onChange={(density) => setBrush({ ...brush, density })} />
        <Check label="Erase" checked={brush.erase} onChange={(erase) => setBrush({ ...brush, erase })} />
        <div className="flex items-center justify-between text-[10.5px] text-[var(--text-faint)]">
          <span>
            {comp.strokes.length} stroke{comp.strokes.length === 1 ? "" : "s"}
          </span>
          {comp.strokes.length > 0 && (
            <Button variant="ghost" onClick={() => patch({ strokes: [] } as Partial<CameraRawMaskComponent>, "step")}>
              Clear strokes
            </Button>
          )}
        </div>
      </>
    )}
    {comp.kind === "linear" && <Hint>Drag the picture to redraw it. Drag the outer lines to move each end, the centre pin to move it, the round handle to turn it.</Hint>}
    {comp.kind === "radial" && (
      <>
        <Hint>Drag the picture to redraw it. Drag the edge handles to size it, the square one to turn it, the inner dot to feather it.</Hint>
        <CRSlider label="Feather" value={comp.feather} min={0} max={100} resetTo={50} onChange={(feather) => patch({ feather } as Partial<CameraRawMaskComponent>)} />
      </>
    )}
    {comp.kind === "color" && (
      <>
        <Hint>Click the picture to pick a colour; Shift-click to add more (up to {CAMERA_RAW_LIMITS.colorSamples}).</Hint>
        <div className="flex items-center gap-1" aria-label="Sampled colors" role="group">
          {comp.samples.map((c, i) => (
            <span key={i} className="h-4 w-4 rounded border border-[var(--border)]" style={{ background: rgbCss(c) }} title={`R ${c.r} G ${c.g} B ${c.b}`} />
          ))}
          {comp.samples.length === 0 && <span className="text-[10.5px] text-[var(--text-faint)]">No colours yet</span>}
          {comp.samples.length > 0 && (
            <Button variant="ghost" onClick={() => patch({ samples: [] } as Partial<CameraRawMaskComponent>, "step")}>
              Clear
            </Button>
          )}
        </div>
        <CRSlider label="Refine" value={comp.refine} min={0} max={100} resetTo={50} onChange={(refine) => patch({ refine } as Partial<CameraRawMaskComponent>)} />
      </>
    )}
    {comp.kind === "luminance" && (
      <>
        <DualRange
          label="Luminance Range"
          value={[comp.low, comp.high]}
          track="linear-gradient(to right, #000, #fff)"
          onChange={([low, high]) => patch({ low, high } as Partial<CameraRawMaskComponent>)}
          resetTo={[50, 100]}
        />
        <CRSlider label="Low Falloff" value={comp.lowFeather} min={0} max={100} resetTo={20} onChange={(lowFeather) => patch({ lowFeather } as Partial<CameraRawMaskComponent>)} />
        <CRSlider label="High Falloff" value={comp.highFeather} min={0} max={100} resetTo={0} onChange={(highFeather) => patch({ highFeather } as Partial<CameraRawMaskComponent>)} />
        <Check label="Show luminance map" checked={lumMap} onChange={setLumMap} />
      </>
    )}
    {(comp.kind === "subject" || comp.kind === "sky" || comp.kind === "background" || comp.kind === "people" || comp.kind === "objects") && (
      <Hint>
        Found by the AI server ({comp.raster.width} × {comp.raster.height} mask).
      </Hint>
    )}
  </section>
);

/** A deep copy of plain data. */
const structuredCloneish = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
