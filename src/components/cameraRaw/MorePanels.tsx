/**
 * Camera Raw ▸ Edit: Detail, Optics, Geometry, Effects and Calibration.
 */
import { CAMERA_RAW_LIMITS } from "../../lib/filters/cameraRaw";
import { computeUpright } from "../../lib/filters/cameraRawRender";
import type { CameraRawUpright } from "../../types";
import { Button, Select } from "../controls";
import { EditPanel } from "./EditPanels";
import type { PanelProps } from "./EditPanels";
import { Check, CRSlider, DropperIcon, DualRange, Group, Hint, PickButton } from "./ui";
import { GREEN_HUES, GRAY_TRACK, hsl, PURPLE_HUES, TINT_TRACK } from "./util";
import type { S } from "./util";

const P = CAMERA_RAW_LIMITS.percent;
const SG = CAMERA_RAW_LIMITS.signed;

/* ---------- Detail ---------- */

export const DetailPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const d = s.detail;
  const set = <G extends keyof S["detail"]>(group: G, key: keyof S["detail"][G]) => (v: number) =>
    edit((c) => ({ ...c, detail: { ...c.detail, [group]: { ...c.detail[group], [key]: v } } }));
  return (
    <EditPanel {...props} panel="detail" title="Detail">
      <Group label="Sharpening" hideLabel>
        <CRSlider label="Sharpening" value={d.sharpening.amount} {...CAMERA_RAW_LIMITS.sharpenAmount} resetTo={0} onChange={set("sharpening", "amount")} />
        <CRSlider label="Radius" value={d.sharpening.radius} {...CAMERA_RAW_LIMITS.sharpenRadius} resetTo={1} onChange={set("sharpening", "radius")} />
        <CRSlider label="Detail" value={d.sharpening.detail} {...P} resetTo={25} onChange={set("sharpening", "detail")} />
        <CRSlider
          label="Masking"
          value={d.sharpening.masking}
          {...P}
          resetTo={0}
          onChange={set("sharpening", "masking")}
          onActive={(on) => ctx.setActiveSlider(on ? "masking" : null)}
        />
        <Hint>Hold Alt while dragging Masking to see where sharpening goes (white).</Hint>
      </Group>
      <Group label="Noise Reduction" hideLabel>
        <CRSlider label="Noise Reduction" value={d.noise.luminance} {...P} resetTo={0} onChange={set("noise", "luminance")} />
        <CRSlider label="Detail" value={d.noise.detail} {...P} resetTo={50} onChange={set("noise", "detail")} />
        <CRSlider label="Contrast" value={d.noise.contrast} {...P} resetTo={0} onChange={set("noise", "contrast")} />
      </Group>
      <Group label="Color Noise Reduction" hideLabel>
        <CRSlider label="Color Noise Reduction" value={d.color.amount} {...P} resetTo={0} onChange={set("color", "amount")} />
        <CRSlider label="Detail" value={d.color.detail} {...P} resetTo={50} onChange={set("color", "detail")} />
        <CRSlider label="Smoothness" value={d.color.smoothness} {...P} resetTo={50} onChange={set("color", "smoothness")} />
      </Group>
    </EditPanel>
  );
};

/* ---------- Optics ---------- */

const hueScaleTrack = ([a, b]: [number, number]) => `linear-gradient(to right, ${[0, 0.25, 0.5, 0.75, 1].map((t) => hsl(a + (b - a) * t, 80, 55)).join(", ")})`;

export const OpticsPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const o = s.optics;
  const df = o.defringe;
  const setDf = (patch: Partial<S["optics"]["defringe"]>, mode: "coalesce" | "step" = "coalesce") => edit((c) => ({ ...c, optics: { ...c.optics, defringe: { ...c.optics.defringe, ...patch } } }), mode);
  return (
    <EditPanel {...props} panel="optics" title="Optics">
      <Check label="Remove Chromatic Aberration" checked={o.removeChromaticAberration} onChange={(removeChromaticAberration) => edit((c) => ({ ...c, optics: { ...c.optics, removeChromaticAberration } }), "step")} />
      <CRSlider label="Distortion" value={o.distortion} {...SG} resetTo={0} signed onChange={(distortion) => edit((c) => ({ ...c, optics: { ...c.optics, distortion } }))} />
      <Group label="Vignette" hideLabel>
        <CRSlider label="Vignette" value={o.vignette.amount} {...SG} resetTo={0} signed onChange={(amount) => edit((c) => ({ ...c, optics: { ...c.optics, vignette: { ...c.optics.vignette, amount } } }))} />
        <CRSlider label="Midpoint" value={o.vignette.midpoint} {...P} resetTo={50} disabled={o.vignette.amount === 0} onChange={(midpoint) => edit((c) => ({ ...c, optics: { ...c.optics, vignette: { ...c.optics.vignette, midpoint } } }))} />
      </Group>
      <Group label="Defringe">
        <div className="flex items-center gap-2">
          <PickButton label="Fringe selector" pressed={ctx.picker?.kind === "fringe"} onClick={() => ctx.togglePicker({ kind: "fringe" })} title="Fringe selector: click a purple or green fringe to set the hue range">
            <DropperIcon />
          </PickButton>
          <Hint>Click a coloured fringe on an edge to set the range.</Hint>
        </div>
        <CRSlider label="Purple Amount" value={df.purpleAmount} {...CAMERA_RAW_LIMITS.defringeAmount} resetTo={0} onChange={(purpleAmount) => setDf({ purpleAmount })} />
        <DualRange label="Purple Hue" value={df.purpleHue} minGap={10} resetTo={[30, 70]} track={hueScaleTrack(PURPLE_HUES)} onChange={(purpleHue) => setDf({ purpleHue })} />
        <CRSlider label="Green Amount" value={df.greenAmount} {...CAMERA_RAW_LIMITS.defringeAmount} resetTo={0} onChange={(greenAmount) => setDf({ greenAmount })} />
        <DualRange label="Green Hue" value={df.greenHue} minGap={10} resetTo={[40, 60]} track={hueScaleTrack(GREEN_HUES)} onChange={(greenHue) => setDf({ greenHue })} />
      </Group>
    </EditPanel>
  );
};

/* ---------- Geometry ---------- */

const UPRIGHTS: { id: CameraRawUpright; label: string; title: string }[] = [
  { id: "off", label: "Off", title: "No Upright correction" },
  { id: "auto", label: "Auto", title: "Balanced level, aspect and perspective" },
  { id: "level", label: "Level", title: "Level the horizon only" },
  { id: "vertical", label: "Vertical", title: "Level, and make verticals upright" },
  { id: "full", label: "Full", title: "Level, verticals and horizontals" },
  { id: "guided", label: "Guided", title: "Draw up to four lines that should be straight" },
];

export const GeometryPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const g = s.geometry;
  const set = (key: "vertical" | "horizontal" | "rotate" | "aspect" | "scale" | "offsetX" | "offsetY") => (v: number) => edit((c) => ({ ...c, geometry: { ...c.geometry, [key]: v } }));
  const upright = (mode: CameraRawUpright) => {
    if (mode === "guided") {
      const img = ctx.analysis();
      edit((c) => ({ ...c, geometry: { ...c.geometry, upright: "guided", uprightMatrix: img && c.geometry.guides.length ? computeUpright(img, "guided", c.geometry.guides) : null } }), "step");
      if (ctx.picker?.kind !== "guided") ctx.togglePicker({ kind: "guided" });
      return;
    }
    if (ctx.picker?.kind === "guided") ctx.togglePicker({ kind: "guided" });
    const img = ctx.analysis();
    const matrix = mode === "off" || !img ? null : computeUpright(img, mode);
    edit((c) => ({ ...c, geometry: { ...c.geometry, upright: mode, uprightMatrix: matrix } }), "step");
    if (mode !== "off" && !matrix) ctx.notify("Upright found nothing to correct.");
  };
  return (
    <EditPanel {...props} panel="geometry" title="Geometry">
      <div role="group" aria-label="Upright" className="grid grid-cols-3 gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
        {UPRIGHTS.map((u) => (
          <button
            key={u.id}
            type="button"
            title={u.title}
            aria-pressed={g.upright === u.id}
            onClick={() => upright(u.id)}
            className={`rounded-[5px] px-1 py-1 text-[10.5px] font-medium ${g.upright === u.id ? "bg-[var(--accent)] text-[var(--accent-text)]" : "text-[var(--text-dim)] hover:text-[var(--text)]"}`}
          >
            {u.label}
          </button>
        ))}
      </div>
      {g.upright === "guided" && (
        <div className="flex items-center gap-2">
          <PickButton label="Guided Upright tool" pressed={ctx.picker?.kind === "guided"} onClick={() => ctx.togglePicker({ kind: "guided" })}>
            Draw guides
          </PickButton>
          <span className="text-[10.5px] text-[var(--text-faint)]">
            {g.guides.length} / {CAMERA_RAW_LIMITS.guides} guides
          </span>
          {g.guides.length > 0 && (
            <Button variant="ghost" onClick={() => edit((c) => ({ ...c, geometry: { ...c.geometry, guides: [], uprightMatrix: null } }), "step")}>
              Clear
            </Button>
          )}
        </div>
      )}
      {g.upright === "guided" && <Hint>Drag along lines in the picture that should be straight up or level; two or more give the best result.</Hint>}
      <Check label="Show grid" checked={ctx.showGrid} onChange={ctx.setShowGrid} />
      <Group label="Manual Transformations" hideLabel>
        <CRSlider label="Vertical" value={g.vertical} {...SG} resetTo={0} signed onChange={set("vertical")} />
        <CRSlider label="Horizontal" value={g.horizontal} {...SG} resetTo={0} signed onChange={set("horizontal")} />
        <CRSlider label="Rotate" value={g.rotate} {...CAMERA_RAW_LIMITS.rotate} resetTo={0} signed suffix="°" onChange={set("rotate")} />
        <CRSlider label="Aspect" value={g.aspect} {...SG} resetTo={0} signed onChange={set("aspect")} />
        <CRSlider label="Scale" value={g.scale} {...CAMERA_RAW_LIMITS.scale} resetTo={100} onChange={set("scale")} />
        <CRSlider label="Offset X" value={g.offsetX} {...SG} resetTo={0} signed onChange={set("offsetX")} />
        <CRSlider label="Offset Y" value={g.offsetY} {...SG} resetTo={0} signed onChange={set("offsetY")} />
      </Group>
      <Check label="Constrain Crop" checked={g.constrainCrop} onChange={(constrainCrop) => edit((c) => ({ ...c, geometry: { ...c.geometry, constrainCrop } }), "step")} title="Scale up so no empty edges show" />
    </EditPanel>
  );
};

/* ---------- Effects ---------- */

export const EffectsPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const gr = s.effects.grain;
  const v = s.effects.vignette;
  const setG = (key: keyof S["effects"]["grain"]) => (val: number) => edit((c) => ({ ...c, effects: { ...c.effects, grain: { ...c.effects.grain, [key]: val } } }));
  const setV = (key: Exclude<keyof S["effects"]["vignette"], "style">) => (val: number) => edit((c) => ({ ...c, effects: { ...c.effects, vignette: { ...c.effects.vignette, [key]: val } } }));
  return (
    <EditPanel {...props} panel="effects" title="Effects">
      <Group label="Grain" hideLabel>
        <CRSlider label="Grain" value={gr.amount} {...P} resetTo={0} onChange={setG("amount")} />
        <CRSlider label="Size" value={gr.size} {...P} resetTo={25} disabled={gr.amount === 0} onChange={setG("size")} />
        <CRSlider label="Roughness" value={gr.roughness} {...P} resetTo={50} disabled={gr.amount === 0} onChange={setG("roughness")} />
      </Group>
      <Group label="Vignetting" hideLabel>
        <Select<S["effects"]["vignette"]["style"]>
          label="Style"
          value={v.style}
          onChange={(style) => edit((c) => ({ ...c, effects: { ...c.effects, vignette: { ...c.effects.vignette, style } } }), "step")}
          options={[
            { label: "Highlight Priority", value: "highlightPriority" },
            { label: "Color Priority", value: "colorPriority" },
            { label: "Paint Overlay", value: "paintOverlay" },
          ]}
        />
        <CRSlider label="Vignetting" value={v.amount} {...SG} resetTo={0} signed track={GRAY_TRACK} onChange={setV("amount")} />
        <CRSlider label="Midpoint" value={v.midpoint} {...P} resetTo={50} onChange={setV("midpoint")} />
        <CRSlider label="Roundness" value={v.roundness} {...SG} resetTo={0} signed onChange={setV("roundness")} />
        <CRSlider label="Feather" value={v.feather} {...P} resetTo={50} onChange={setV("feather")} />
        <CRSlider label="Highlights" value={v.highlights} {...P} resetTo={0} disabled={v.style === "paintOverlay"} onChange={setV("highlights")} />
      </Group>
    </EditPanel>
  );
};

/* ---------- Calibration ---------- */

const PRIMARY: { key: "red" | "green" | "blue"; label: string; hue: number }[] = [
  { key: "red", label: "Red Primary", hue: 0 },
  { key: "green", label: "Green Primary", hue: 120 },
  { key: "blue", label: "Blue Primary", hue: 230 },
];

export const CalibrationPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const cal = s.calibration;
  return (
    <EditPanel {...props} panel="calibration" title="Calibration">
      <Group label="Shadows">
        <CRSlider label="Tint" value={cal.shadowsTint} {...SG} resetTo={0} signed track={TINT_TRACK} onChange={(shadowsTint) => edit((c) => ({ ...c, calibration: { ...c.calibration, shadowsTint } }))} />
      </Group>
      {PRIMARY.map((p) => (
        <Group key={p.key} label={p.label}>
          <CRSlider
            label="Hue"
            value={cal[p.key].hue}
            {...SG}
            resetTo={0}
            signed
            track={`linear-gradient(to right, ${hsl(p.hue - 40, 80, 50)}, ${hsl(p.hue, 80, 50)}, ${hsl(p.hue + 40, 80, 50)})`}
            onChange={(hue) => edit((c) => ({ ...c, calibration: { ...c.calibration, [p.key]: { ...c.calibration[p.key], hue } } }))}
          />
          <CRSlider
            label="Saturation"
            value={cal[p.key].saturation}
            {...SG}
            resetTo={0}
            signed
            track={`linear-gradient(to right, #888, ${hsl(p.hue, 90, 50)})`}
            onChange={(saturation) => edit((c) => ({ ...c, calibration: { ...c.calibration, [p.key]: { ...c.calibration[p.key], saturation } } }))}
          />
        </Group>
      ))}
    </EditPanel>
  );
};
