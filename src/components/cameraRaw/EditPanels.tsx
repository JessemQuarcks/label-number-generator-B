/**
 * Camera Raw ▸ Edit: Profile, Basic, Curve, Color Mixer (B&W Mix), Point
 * Color and Color Grading. The rest of the panels are in MorePanels.tsx.
 */
import { useState } from "react";
import type { CameraRawBands, CameraRawCurvePoint, CameraRawGradeWheel, CameraRawHue, CameraRawPointColor } from "../../types";
import { CAMERA_RAW_HUES, CAMERA_RAW_LIMITS, CAMERA_RAW_PROFILE_GROUPS, CAMERA_RAW_PROFILES, cameraRawProfile, CURVE_LINEAR, panelChanged, resetPanel } from "../../lib/filters/cameraRaw";
import { autoTone, autoWhiteBalance } from "../../lib/filters/cameraRawRender";
import type { CameraRawPanel } from "../../lib/filters/cameraRaw";
import { Button, SegmentedControl, Select } from "../controls";
import type { PanelCtx } from "./context";
import { ColorWheel } from "./ColorWheel";
import { ParametricGraph, PointCurveEditor } from "./CurveEditor";
import { Check, CRSlider, DropperIcon, Group, Hint, Panel, PickButton, TatIcon } from "./ui";
import { GRAY_TRACK, hsl, hueTrack, lumTrack, parametricTable, RAINBOW, rgbCss, rgbToHsl, satTrack, TEMP_TRACK, TINT_TRACK } from "./util";
import type { S, TatTarget } from "./util";

export interface PanelProps {
  ctx: PanelCtx;
  open: boolean;
  onToggle: () => void;
}

/** A panel wired to its changed dot, reset and eye. */
export const EditPanel = ({ ctx, panel, title, open, onToggle, children, actions }: PanelProps & { panel: CameraRawPanel; title: string; children: React.ReactNode; actions?: React.ReactNode }) => (
  <Panel
    title={title}
    open={open}
    onToggle={onToggle}
    changed={panelChanged(ctx.s, panel)}
    onReset={() => ctx.edit((c) => resetPanel(c, panel), "step")}
    onHold={(held) => ctx.hold(held ? panel : null)}
    actions={actions}
  >
    {children}
  </Panel>
);

const BASIC = CAMERA_RAW_LIMITS.basic;

/* ---------- Profile ---------- */

export const ProfilePanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const [browse, setBrowse] = useState(false);
  const profile = cameraRawProfile(s.profile.id);
  const pick = (id: string) => {
    const p = cameraRawProfile(id);
    edit((c) => ({ ...c, profile: { id: p.id, amount: c.profile.id === p.id ? c.profile.amount : 100 }, treatment: p.mono ? "bw" : "color" }), "step");
  };
  const treat = (t: S["treatment"]) =>
    edit((c) => {
      const mono = !!cameraRawProfile(c.profile.id).mono;
      // Black & White on a colour profile switches to Monochrome, and back, as Camera Raw does.
      if (t === "bw" && !mono) return { ...c, treatment: "bw", profile: { id: "monochrome", amount: 100 } };
      if (t === "color" && mono) return { ...c, treatment: "color", profile: { id: "color", amount: 100 } };
      return { ...c, treatment: t };
    }, "step");
  return (
    <EditPanel {...props} panel="profile" title="Profile">
      <SegmentedControl<S["treatment"]>
        label="Treatment"
        value={s.treatment}
        onChange={treat}
        options={[
          { label: "Color", value: "color" },
          { label: "Black & White", value: "bw" },
        ]}
      />
      <label className="flex flex-col gap-1 text-[11px] text-[var(--text-dim)]">
        Profile
        <select
          aria-label="Profile"
          value={profile.id}
          onChange={(e) => pick(e.target.value)}
          className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[11px] text-[var(--text)]"
        >
          {CAMERA_RAW_PROFILE_GROUPS.map((g) => (
            <optgroup key={g.group} label={g.label}>
              {CAMERA_RAW_PROFILES.filter((p) => p.group === g.group).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <Hint>{profile.description}</Hint>
      <Button variant="ghost" onClick={() => setBrowse((b) => !b)}>
        {browse ? "Close profile browser" : "Browse profiles"}
      </Button>
      {browse && (
        <div className="flex flex-col gap-2" aria-label="Profile browser" role="group">
          {CAMERA_RAW_PROFILE_GROUPS.map((g) => (
            <div key={g.group} className="flex flex-col gap-1">
              <h4 className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-faint)]">{g.label}</h4>
              <div className="grid grid-cols-2 gap-1">
                {CAMERA_RAW_PROFILES.filter((p) => p.group === g.group).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={p.id === profile.id}
                    title={p.description}
                    onClick={() => pick(p.id)}
                    className={`rounded border px-1.5 py-1 text-left text-[10.5px] ${
                      p.id === profile.id ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-dim)] hover:text-[var(--text)]"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {profile.group !== "basic" && (
        <CRSlider
          label="Amount"
          value={s.profile.amount}
          {...CAMERA_RAW_LIMITS.profileAmount}
          resetTo={100}
          onChange={(amount) => edit((c) => ({ ...c, profile: { ...c.profile, amount } }))}
          onActive={(on) => ctx.setActiveSlider(on ? "profileAmount" : null)}
        />
      )}
    </EditPanel>
  );
};

/* ---------- Basic ---------- */

export const BasicPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const b = s.basic;
  const set = (key: keyof S["basic"]) => (v: number) =>
    edit((c) => ({ ...c, basic: { ...c.basic, [key]: v, ...(key === "temperature" || key === "tint" ? { whiteBalance: "custom" as const } : {}) } }));
  const slider = (key: Exclude<keyof S["basic"], "whiteBalance">, label: string, track?: string) => (
    <CRSlider
      key={key}
      label={label}
      value={b[key]}
      {...(key === "exposure" ? CAMERA_RAW_LIMITS.exposure : key === "temperature" ? CAMERA_RAW_LIMITS.temperature : key === "tint" ? CAMERA_RAW_LIMITS.tint : BASIC)}
      resetTo={0}
      signed
      track={track}
      onChange={set(key)}
      onActive={(on) => ctx.setActiveSlider(on ? key : null)}
    />
  );
  const auto = () => {
    const img = ctx.analysis();
    if (!img) return ctx.notify("The picture is still loading.");
    const found = autoTone(img) ?? {};
    edit((c) => ({ ...c, basic: { ...c.basic, ...found } }), "step");
    ctx.notify(Object.keys(found).length ? "Auto tone applied." : "Auto found nothing to change.");
  };
  const wb = (mode: S["basic"]["whiteBalance"]) => {
    if (mode === "auto") {
      const img = ctx.analysis();
      const found = img ? autoWhiteBalance(img) : { temperature: 0, tint: 0 };
      edit((c) => ({ ...c, basic: { ...c.basic, whiteBalance: "auto", ...found } }), "step");
    } else if (mode === "asShot") edit((c) => ({ ...c, basic: { ...c.basic, whiteBalance: "asShot", temperature: 0, tint: 0 } }), "step");
    else edit((c) => ({ ...c, basic: { ...c.basic, whiteBalance: "custom" } }), "step");
  };
  return (
    <EditPanel {...props} panel="basic" title="Basic">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Select<S["basic"]["whiteBalance"]>
            label="White Balance"
            value={b.whiteBalance}
            onChange={wb}
            options={[
              { label: "As Shot", value: "asShot" },
              { label: "Auto", value: "auto" },
              { label: "Custom", value: "custom" },
            ]}
          />
        </div>
        <PickButton label="White Balance tool (I)" pressed={ctx.picker?.kind === "wb"} onClick={() => ctx.togglePicker({ kind: "wb" })} title="White Balance tool (I): click something that should be neutral grey">
          <DropperIcon />
        </PickButton>
      </div>
      {slider("temperature", "Temperature", TEMP_TRACK)}
      {slider("tint", "Tint", TINT_TRACK)}
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-faint)]">Tone</span>
        <Button variant="ghost" onClick={auto} title="Set exposure, contrast and tones for this picture">
          Auto
        </Button>
      </div>
      {slider("exposure", "Exposure", GRAY_TRACK)}
      {slider("contrast", "Contrast")}
      {slider("highlights", "Highlights")}
      {slider("shadows", "Shadows")}
      {slider("whites", "Whites")}
      {slider("blacks", "Blacks")}
      <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-faint)]">Presence</span>
      {slider("texture", "Texture")}
      {slider("clarity", "Clarity")}
      {slider("dehaze", "Dehaze")}
      {slider("vibrance", "Vibrance", "linear-gradient(to right, #888, #e0a030)")}
      {slider("saturation", "Saturation", "linear-gradient(to right, #888, #e04040)")}
    </EditPanel>
  );
};

/* ---------- Curve ---------- */

type CurveView = "parametric" | "rgb" | "red" | "green" | "blue";
const CURVE_VIEWS: { id: CurveView; label: string; color: string }[] = [
  { id: "parametric", label: "Parametric", color: "#ddd" },
  { id: "rgb", label: "RGB", color: "#eee" },
  { id: "red", label: "Red", color: "#ff5050" },
  { id: "green", label: "Green", color: "#50d050" },
  { id: "blue", label: "Blue", color: "#5080ff" },
];

const TatButton = ({ ctx, target, label = "Targeted Adjustment tool (T)" }: { ctx: PanelCtx; target: TatTarget; label?: string }) => (
  <PickButton
    label={label}
    pressed={ctx.picker?.kind === "tat" && ctx.picker.target === target}
    onClick={() => ctx.togglePicker({ kind: "tat", target })}
    title={`${label}: drag up or down on the picture to change the ${target === "parametric" ? "tone region" : "colour"} under the pointer`}
  >
    <TatIcon />
  </PickButton>
);

export const CurvePanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const [view, setView] = useState<CurveView>("parametric");
  const c = s.curve;
  const p = c.parametric;
  const setP = (key: "highlights" | "lights" | "darks" | "shadows") => (v: number) => edit((cur) => ({ ...cur, curve: { ...cur.curve, parametric: { ...cur.curve.parametric, [key]: v } } }));
  const setPoints = (ch: Exclude<CurveView, "parametric">) => (points: CameraRawCurvePoint[], mode: "step" | "live") =>
    edit((cur) => ({ ...cur, curve: { ...cur.curve, [ch]: points } }), mode);
  const info = CURVE_VIEWS.find((v) => v.id === view)!;
  return (
    <EditPanel {...props} panel="curve" title="Curve">
      <div role="group" aria-label="Curve channel" className="flex gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
        {CURVE_VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={view === v.id}
            onClick={() => setView(v.id)}
            className={`flex-1 rounded-[5px] px-1 py-1 text-[10.5px] font-medium ${view === v.id ? "bg-[var(--accent)] text-[var(--accent-text)]" : "text-[var(--text-dim)] hover:text-[var(--text)]"}`}
          >
            {v.label}
          </button>
        ))}
      </div>
      {view === "parametric" ? (
        <>
          <div className="flex items-center justify-between">
            <Hint>Drag the triangles to move where the regions meet.</Hint>
            <TatButton ctx={ctx} target="parametric" />
          </div>
          <ParametricGraph
            table={parametricTable(p)}
            splits={p.splits}
            hist={ctx.hist}
            onSplits={(splits, mode) => edit((cur) => ({ ...cur, curve: { ...cur.curve, parametric: { ...cur.curve.parametric, splits } } }), mode)}
          />
          <CRSlider label="Highlights" value={p.highlights} {...BASIC} resetTo={0} signed onChange={setP("highlights")} />
          <CRSlider label="Lights" value={p.lights} {...BASIC} resetTo={0} signed onChange={setP("lights")} />
          <CRSlider label="Darks" value={p.darks} {...BASIC} resetTo={0} signed onChange={setP("darks")} />
          <CRSlider label="Shadows" value={p.shadows} {...BASIC} resetTo={0} signed onChange={setP("shadows")} />
        </>
      ) : (
        <>
          <PointCurveEditor label={`${info.label} curve`} points={c[view]} color={info.color} hist={ctx.hist} onChange={setPoints(view)} />
          <Button variant="ghost" onClick={() => edit((cur) => ({ ...cur, curve: { ...cur.curve, [view]: CURVE_LINEAR } }), "step")}>
            Reset {info.label} curve
          </Button>
        </>
      )}
      <CRSlider
        label="Refine Saturation"
        value={c.refineSaturation}
        {...CAMERA_RAW_LIMITS.refineSaturation}
        resetTo={100}
        onChange={(refineSaturation) => edit((cur) => ({ ...cur, curve: { ...cur.curve, refineSaturation } }))}
      />
    </EditPanel>
  );
};

/* ---------- Color Mixer / B&W Mix ---------- */

type MixKey = "hue" | "saturation" | "luminance";
const MIX_TABS: { id: MixKey | "all"; label: string }[] = [
  { id: "hue", label: "Hue" },
  { id: "saturation", label: "Saturation" },
  { id: "luminance", label: "Luminance" },
  { id: "all", label: "All" },
];
const trackFor = (key: MixKey | "bw", hue: number) => (key === "hue" ? hueTrack(hue) : key === "saturation" ? satTrack(hue) : lumTrack(hue));

export const MixerPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const [tab, setTab] = useState<MixKey | "all">("hue");
  const [color, setColor] = useState<CameraRawHue>("red");
  const m = s.mixer;
  const bw = s.treatment === "bw";
  const setBand = (key: MixKey | "bw", band: CameraRawHue) => (v: number) => edit((c) => ({ ...c, mixer: { ...c.mixer, [key]: { ...c.mixer[key], [band]: v } as CameraRawBands } }));
  const bands = (key: MixKey | "bw", labelPrefix = "") =>
    CAMERA_RAW_HUES.map((h) => (
      <CRSlider key={h.key} label={`${labelPrefix}${h.label}`} value={m[key][h.key]} {...CAMERA_RAW_LIMITS.band} resetTo={0} signed track={trackFor(key, h.hue)} onChange={setBand(key, h.key)} />
    ));
  if (bw)
    return (
      <EditPanel {...props} panel="mixer" title="B&W Mix">
        <div className="flex items-center justify-between">
          <Hint>How light each colour turns in black and white.</Hint>
          <TatButton ctx={ctx} target="bw" />
        </div>
        {bands("bw")}
      </EditPanel>
    );
  const tatTarget: TatTarget = tab === "all" ? "hue" : tab;
  const hueDef = CAMERA_RAW_HUES.find((h) => h.key === color)!;
  return (
    <EditPanel {...props} panel="mixer" title="Color Mixer">
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <SegmentedControl<S["mixer"]["mode"]>
            label="Adjust"
            value={m.mode}
            onChange={(mode) => edit((c) => ({ ...c, mixer: { ...c.mixer, mode } }), "step")}
            options={[
              { label: "HSL", value: "hsl" },
              { label: "Color", value: "color" },
            ]}
          />
        </div>
        <TatButton ctx={ctx} target={m.mode === "hsl" ? tatTarget : "hue"} />
      </div>
      {m.mode === "hsl" ? (
        <>
          <div role="tablist" aria-label="Color Mixer" className="flex gap-0.5 border-b border-[var(--border)]">
            {MIX_TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={`-mb-px border-b-2 px-2 py-1 text-[11px] ${tab === t.id ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--text-dim)] hover:text-[var(--text)]"}`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {tab === "all" ? (
            (["hue", "saturation", "luminance"] as MixKey[]).map((k) => (
              <Group key={k} label={MIX_TABS.find((t) => t.id === k)!.label}>
                {bands(k)}
              </Group>
            ))
          ) : (
            <Group label={MIX_TABS.find((t) => t.id === tab)!.label} hideLabel>
              {bands(tab)}
            </Group>
          )}
        </>
      ) : (
        <>
          <div role="group" aria-label="Color" className="flex justify-between">
            {CAMERA_RAW_HUES.map((h) => (
              <button
                key={h.key}
                type="button"
                aria-label={h.label}
                aria-pressed={color === h.key}
                title={h.label}
                onClick={() => setColor(h.key)}
                className={`h-5 w-5 rounded-full border-2 ${color === h.key ? "border-white" : "border-transparent"}`}
                style={{ background: h.swatch }}
              />
            ))}
          </div>
          <CRSlider label="Hue" value={m.hue[color]} {...CAMERA_RAW_LIMITS.band} resetTo={0} signed track={hueTrack(hueDef.hue)} onChange={setBand("hue", color)} />
          <CRSlider label="Saturation" value={m.saturation[color]} {...CAMERA_RAW_LIMITS.band} resetTo={0} signed track={satTrack(hueDef.hue)} onChange={setBand("saturation", color)} />
          <CRSlider label="Luminance" value={m.luminance[color]} {...CAMERA_RAW_LIMITS.band} resetTo={0} signed track={lumTrack(hueDef.hue)} onChange={setBand("luminance", color)} />
        </>
      )}
    </EditPanel>
  );
};

/* ---------- Point Color ---------- */

export const PointColorPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const list = s.pointColor;
  const sel = list.find((p) => p.id === ctx.pointSel) ?? list[list.length - 1] ?? null;
  const set = (key: keyof Omit<CameraRawPointColor, "id" | "r" | "g" | "b">) => (v: number) =>
    edit((c) => ({ ...c, pointColor: c.pointColor.map((p) => (p.id === sel?.id ? { ...p, [key]: v } : p)) }));
  const h = sel ? rgbToHsl(sel.r, sel.g, sel.b).h : 0;
  return (
    <EditPanel {...props} panel="pointColor" title="Point Color">
      <div className="flex items-center gap-2">
        <PickButton
          label="Sample a color"
          pressed={ctx.picker?.kind === "pointColor"}
          disabled={list.length >= CAMERA_RAW_LIMITS.pointColors && ctx.picker?.kind !== "pointColor"}
          onClick={() => ctx.togglePicker({ kind: "pointColor" })}
          title="Click the picture to sample a colour to change"
        >
          <DropperIcon />
        </PickButton>
        <div role="group" aria-label="Swatches" className="flex flex-wrap gap-1">
          {list.map((p, i) => (
            <button
              key={p.id}
              type="button"
              aria-label={`Swatch ${i + 1}`}
              aria-pressed={sel?.id === p.id}
              onClick={() => ctx.setPointSel(p.id)}
              className={`h-5 w-5 rounded border-2 ${sel?.id === p.id ? "border-white" : "border-transparent"}`}
              style={{ background: rgbCss(p) }}
            />
          ))}
        </div>
      </div>
      {!sel ? (
        <Hint>Pick the eyedropper and click a colour in the picture; then shift its hue, saturation and luminance. Up to {CAMERA_RAW_LIMITS.pointColors} colours.</Hint>
      ) : (
        <>
          <CRSlider label="Hue Shift" value={sel.hueShift} {...CAMERA_RAW_LIMITS.signed} resetTo={0} signed track={hueTrack(h)} onChange={set("hueShift")} />
          <CRSlider label="Sat Shift" value={sel.satShift} {...CAMERA_RAW_LIMITS.signed} resetTo={0} signed track={satTrack(h)} onChange={set("satShift")} />
          <CRSlider label="Lum Shift" value={sel.lumShift} {...CAMERA_RAW_LIMITS.signed} resetTo={0} signed track={lumTrack(h)} onChange={set("lumShift")} />
          <CRSlider label="Variance" value={sel.variance} {...CAMERA_RAW_LIMITS.signed} resetTo={0} signed onChange={set("variance")} />
          <Group label="Range">
            <CRSlider label="Hue Range" value={sel.hueRange} {...CAMERA_RAW_LIMITS.percent} resetTo={50} onChange={set("hueRange")} />
            <CRSlider label="Sat Range" value={sel.satRange} {...CAMERA_RAW_LIMITS.percent} resetTo={50} onChange={set("satRange")} />
            <CRSlider label="Lum Range" value={sel.lumRange} {...CAMERA_RAW_LIMITS.percent} resetTo={50} onChange={set("lumRange")} />
          </Group>
          <Check label="Visualize range" checked={ctx.visualizeRange} onChange={ctx.setVisualizeRange} title="Grey out the colours this swatch doesn't reach" />
          <Button
            variant="ghost"
            onClick={() => {
              edit((c) => ({ ...c, pointColor: c.pointColor.filter((p) => p.id !== sel.id) }), "step");
              ctx.setPointSel(null);
            }}
          >
            Delete swatch
          </Button>
        </>
      )}
    </EditPanel>
  );
};

/* ---------- Color Grading ---------- */

type GradeView = "threeWay" | "shadows" | "midtones" | "highlights" | "global";
type WheelKey = Exclude<GradeView, "threeWay">;
const WHEEL_LABEL: Record<WheelKey, string> = { shadows: "Shadows", midtones: "Midtones", highlights: "Highlights", global: "Global" };

export const GradingPanel = (props: PanelProps) => {
  const { ctx } = props;
  const { s, edit } = ctx;
  const [view, setView] = useState<GradeView>("threeWay");
  const g = s.grading;
  const setWheel = (key: WheelKey, patch: Partial<CameraRawGradeWheel>, mode: "coalesce" | "step" | "live" = "coalesce") =>
    edit((c) => ({ ...c, grading: { ...c.grading, [key]: { ...c.grading[key], ...patch } } }), mode);
  const wheel = (key: WheelKey, size: number) => (
    <ColorWheel label={WHEEL_LABEL[key]} hue={g[key].hue} saturation={g[key].saturation} size={size} onChange={(hue, saturation, mode) => setWheel(key, { hue, saturation }, mode)} />
  );
  const lum = (key: WheelKey, label: string) => (
    <CRSlider label={label} value={g[key].luminance} {...CAMERA_RAW_LIMITS.signed} resetTo={0} signed track={GRAY_TRACK} onChange={(luminance) => setWheel(key, { luminance })} />
  );
  return (
    <EditPanel {...props} panel="grading" title="Color Grading">
      <div role="group" aria-label="Color Grading view" className="flex gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
        {(["threeWay", "shadows", "midtones", "highlights", "global"] as GradeView[]).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={view === v}
            onClick={() => setView(v)}
            className={`flex-1 rounded-[5px] px-0.5 py-1 text-[10px] font-medium ${view === v ? "bg-[var(--accent)] text-[var(--accent-text)]" : "text-[var(--text-dim)] hover:text-[var(--text)]"}`}
          >
            {v === "threeWay" ? "3-Way" : WHEEL_LABEL[v]}
          </button>
        ))}
      </div>
      {view === "threeWay" ? (
        <>
          <div className="flex flex-col items-center gap-1">
            <span className="text-[10.5px] text-[var(--text-dim)]">Midtones</span>
            {wheel("midtones", 120)}
          </div>
          {lum("midtones", "Midtones Luminance")}
          <div className="grid grid-cols-2 gap-2">
            {(["shadows", "highlights"] as WheelKey[]).map((k) => (
              <div key={k} className="flex flex-col items-center gap-1">
                <span className="text-[10.5px] text-[var(--text-dim)]">{WHEEL_LABEL[k]}</span>
                {wheel(k, 96)}
              </div>
            ))}
          </div>
          {lum("shadows", "Shadows Luminance")}
          {lum("highlights", "Highlights Luminance")}
        </>
      ) : (
        <>
          {wheel(view, 160)}
          <Hint>Drag the centre dot out to add colour; hold Shift to keep its hue.</Hint>
          <CRSlider label="Hue" value={g[view].hue} {...CAMERA_RAW_LIMITS.hue360} resetTo={0} track={RAINBOW} onChange={(hue) => setWheel(view, { hue })} />
          <CRSlider label="Saturation" value={g[view].saturation} {...CAMERA_RAW_LIMITS.percent} resetTo={0} track={`linear-gradient(to right, #888, ${hsl(g[view].hue, 90, 50)})`} onChange={(saturation) => setWheel(view, { saturation })} />
          {lum(view, "Luminance")}
        </>
      )}
      <CRSlider label="Blending" value={g.blending} {...CAMERA_RAW_LIMITS.percent} resetTo={50} onChange={(blending) => edit((c) => ({ ...c, grading: { ...c.grading, blending } }))} />
      <CRSlider label="Balance" value={g.balance} {...CAMERA_RAW_LIMITS.signed} resetTo={0} signed onChange={(balance) => edit((c) => ({ ...c, grading: { ...c.grading, balance } }))} />
    </EditPanel>
  );
};
