/**
 * Camera Raw: the panels of the tools other than Edit and Masking —
 * Remove / Heal, Red Eye, Lens Blur and Presets.
 */
import { useState } from "react";
import type { CameraRawBokeh, CameraRawEye, CameraRawHealSpot } from "../../types";
import { applyPreset, CAMERA_RAW_PRESETS, presetFromSettings } from "../../lib/filters/cameraRaw";
import type { CameraRawPreset, CameraRawPresetPatch } from "../../lib/filters/cameraRaw";
import { deleteUserPreset, loadUserPresets, renameUserPreset, saveUserPreset } from "../../lib/cameraRawPresets";
import type { CameraRawUserPreset } from "../../lib/cameraRawPresets";
import { Button, SegmentedControl } from "../controls";
import type { Edit, S } from "./util";
import { Check, CRSlider, DualRange, Hint, PickButton } from "./ui";

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-3 border-b border-[var(--border)] p-3">
    <h3 className="text-[11.5px] font-semibold">{title}</h3>
    {children}
  </section>
);

/* ---------- Remove / Heal ---------- */

export interface HealDefaults {
  mode: CameraRawHealSpot["mode"];
  /** Radius, fraction of the longer side. */
  size: number;
  feather: number;
  opacity: number;
}

export const HealPanel = ({
  s,
  edit,
  defaults,
  setDefaults,
  sel,
  setSel,
  visualize,
  setVisualize,
  showOverlay,
  setShowOverlay,
}: {
  s: S;
  edit: Edit;
  defaults: HealDefaults;
  setDefaults: (d: HealDefaults) => void;
  sel: string | null;
  setSel: (id: string | null) => void;
  visualize: boolean;
  setVisualize: (on: boolean) => void;
  showOverlay: boolean;
  setShowOverlay: (on: boolean) => void;
}) => {
  const spot = s.healing.find((h) => h.id === sel) ?? null;
  const shown = spot ? { mode: spot.mode, size: spot.size, feather: spot.feather, opacity: spot.opacity } : defaults;
  const set = (patch: Partial<HealDefaults>, mode: "coalesce" | "step" = "coalesce") => {
    setDefaults({ ...defaults, ...patch });
    if (spot) edit((c) => ({ ...c, healing: c.healing.map((h) => (h.id === spot.id ? { ...h, ...patch } : h)) }), mode);
  };
  return (
    <Section title="Remove">
      <SegmentedControl<HealDefaults["mode"]>
        label="Mode"
        value={shown.mode}
        onChange={(mode) => set({ mode }, "step")}
        options={[
          { label: "Remove", value: "remove", title: "Fills the spot from a place it picks itself" },
          { label: "Heal", value: "heal", title: "Matches the source's texture to the spot's surroundings" },
          { label: "Clone", value: "clone", title: "Copies the source as it is" },
        ]}
      />
      <Hint>Click a spot to remove it, or drag to brush over a longer blemish. Drag the source outline to choose where it takes its pixels from.</Hint>
      <CRSlider label="Size" value={Math.round(shown.size * 1000) / 10} min={0.3} max={20} step={0.1} suffix=" %" resetTo={3} onChange={(v) => set({ size: v / 100 })} />
      <CRSlider label="Feather" value={shown.feather} min={0} max={100} resetTo={50} onChange={(feather) => set({ feather })} />
      <CRSlider label="Opacity" value={shown.opacity} min={1} max={100} resetTo={100} onChange={(opacity) => set({ opacity })} />
      <Check label="Visualize spots" checked={visualize} onChange={setVisualize} title="Show the picture as an edge map, so dust and specks stand out" />
      <Check label="Show overlay" checked={showOverlay} onChange={setShowOverlay} title="Show the spot and source outlines" />
      <div className="flex items-center justify-between text-[10.5px] text-[var(--text-faint)]">
        <span>
          {s.healing.length} spot{s.healing.length === 1 ? "" : "s"}
        </span>
        <span className="flex gap-1">
          {spot && (
            <Button
              variant="ghost"
              onClick={() => {
                edit((c) => ({ ...c, healing: c.healing.filter((h) => h.id !== spot.id) }), "step");
                setSel(null);
              }}
            >
              Delete spot
            </Button>
          )}
          {s.healing.length > 0 && (
            <Button
              variant="ghost"
              onClick={() => {
                edit((c) => ({ ...c, healing: [] }), "step");
                setSel(null);
              }}
            >
              Clear all
            </Button>
          )}
        </span>
      </div>
    </Section>
  );
};

/* ---------- Red Eye ---------- */

export const RedEyePanel = ({
  s,
  edit,
  type,
  setType,
  sel,
  setSel,
}: {
  s: S;
  edit: Edit;
  type: CameraRawEye["type"];
  setType: (t: CameraRawEye["type"]) => void;
  sel: string | null;
  setSel: (id: string | null) => void;
}) => {
  const eye = s.redEye.find((e) => e.id === sel) ?? null;
  const patch = (p: Partial<CameraRawEye>, mode: "coalesce" | "step" = "coalesce") => eye && edit((c) => ({ ...c, redEye: c.redEye.map((e) => (e.id === eye.id ? { ...e, ...p } : e)) }), mode);
  const shownType = eye?.type ?? type;
  return (
    <Section title="Red Eye">
      <SegmentedControl<CameraRawEye["type"]>
        label="Type"
        value={shownType}
        onChange={(t) => {
          setType(t);
          patch({ type: t }, "step");
        }}
        options={[
          { label: "Red Eye", value: "red" },
          { label: "Pet Eye", value: "pet" },
        ]}
      />
      <Hint>Drag a box round an eye, or click it. Drag the box to move it, its edges to size it.</Hint>
      {eye ? (
        <>
          <CRSlider label="Pupil Size" value={eye.pupilSize} min={0} max={100} resetTo={50} onChange={(pupilSize) => patch({ pupilSize })} />
          <CRSlider label="Darken" value={eye.darken} min={0} max={100} resetTo={50} onChange={(darken) => patch({ darken })} />
          {eye.type === "pet" && <Check label="Add Catchlight" checked={eye.catchlight} onChange={(catchlight) => patch({ catchlight }, "step")} />}
          <Button
            variant="ghost"
            onClick={() => {
              edit((c) => ({ ...c, redEye: c.redEye.filter((e) => e.id !== eye.id) }), "step");
              setSel(null);
            }}
          >
            Delete eye
          </Button>
        </>
      ) : (
        <Hint>{s.redEye.length ? "Click an eye's box to change it." : "No eyes yet."}</Hint>
      )}
    </Section>
  );
};

/* ---------- Lens Blur ---------- */

const BOKEH: { id: CameraRawBokeh; label: string }[] = [
  { id: "circle", label: "Circle" },
  { id: "bubble", label: "Bubble" },
  { id: "blade", label: "5-Blade" },
  { id: "ring", label: "Ring" },
  { id: "catEye", label: "Cat Eye" },
];

const BokehIcon = ({ shape }: { shape: CameraRawBokeh }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    {shape === "circle" && <circle cx="8" cy="8" r="6" fill="currentColor" />}
    {shape === "bubble" && <circle cx="8" cy="8" r="6" fill="currentColor" fillOpacity={0.35} stroke="currentColor" strokeWidth={1.6} />}
    {shape === "blade" && <path d="M8 2 13.7 6.1 11.5 12.9H4.5L2.3 6.1Z" fill="currentColor" />}
    {shape === "ring" && <circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" strokeWidth={2} />}
    {shape === "catEye" && <path d="M2 8c2-4 10-4 12 0-2 4-10 4-12 0Z" fill="currentColor" />}
  </svg>
);

export const LensBlurPanel = ({
  s,
  edit,
  focusPicking,
  toggleFocus,
  aiAvailable,
  busy,
  onEstimate,
  onSubjectFocus,
  visualize,
  setVisualize,
}: {
  s: S;
  edit: Edit;
  focusPicking: boolean;
  toggleFocus: () => void;
  aiAvailable: boolean;
  busy: boolean;
  onEstimate: () => void;
  onSubjectFocus: () => void;
  visualize: boolean;
  setVisualize: (on: boolean) => void;
}) => {
  const lb = s.lensBlur;
  const set = (patch: Partial<S["lensBlur"]>, mode: "coalesce" | "step" = "coalesce") => edit((c) => ({ ...c, lensBlur: { ...c.lensBlur, ...patch } }), mode);
  return (
    <Section title="Lens Blur">
      <Check
        label="Apply"
        checked={lb.enabled}
        onChange={(enabled) => {
          set({ enabled }, "step");
          if (enabled && !lb.depth) onEstimate();
        }}
      />
      <div className={`flex flex-col gap-3 ${lb.enabled ? "" : "opacity-50"}`}>
        <CRSlider label="Blur Amount" value={lb.amount} min={0} max={100} resetTo={50} onChange={(amount) => set({ amount })} />
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[var(--text-dim)]">Bokeh</span>
          <div role="group" aria-label="Bokeh" className="flex gap-1">
            {BOKEH.map((b) => (
              <button
                key={b.id}
                type="button"
                aria-label={b.label}
                aria-pressed={lb.bokeh === b.id}
                title={b.label}
                onClick={() => set({ bokeh: b.id }, "step")}
                className={`flex h-7 flex-1 items-center justify-center rounded border ${lb.bokeh === b.id ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]" : "border-[var(--border)] text-[var(--text-dim)]"}`}
              >
                <BokehIcon shape={b.id} />
              </button>
            ))}
          </div>
        </div>
        <CRSlider label="Boost" value={lb.boost} min={0} max={100} resetTo={50} onChange={(boost) => set({ boost })} />
        <DualRange label="Focal Range" value={lb.focalRange} track="linear-gradient(to right, #f0a040, #303060)" resetTo={[0, 20]} onChange={(focalRange) => set({ focalRange })} />
        <div className="flex flex-wrap items-center gap-1.5">
          <PickButton label="Focus point" pressed={focusPicking} onClick={toggleFocus} title="Click the picture where it should be sharp">
            Pick focus
          </PickButton>
          <PickButton label="Subject focus" pressed={false} disabled={!aiAvailable || busy} onClick={onSubjectFocus} title={aiAvailable ? "Keep the subject (found by the AI server) in focus" : "Needs the AI server"}>
            Subject focus
          </PickButton>
          <Button variant="ghost" onClick={onEstimate} disabled={busy}>
            Estimate depth
          </Button>
        </div>
        <Hint>{lb.depth ? `Depth map ${lb.depth.width} × ${lb.depth.height}${lb.focus ? `, focus at ${Math.round(lb.focus.x * 100)} %, ${Math.round(lb.focus.y * 100)} %` : ""}.` : "No depth map yet: estimate one, or pick a focus point."}</Hint>
        <Check label="Visualize depth" checked={visualize} onChange={setVisualize} title="Show the depth map: warm is near, cool is far, white is in focus" />
      </div>
    </Section>
  );
};

/* ---------- Presets ---------- */

export interface AppliedPreset {
  name: string;
  patch: CameraRawPresetPatch;
  /** The settings it was applied on, and the result (the Amount slider shows while nothing else has changed). */
  before: S;
  after: S;
  amount: number;
}

export const PresetsPanel = ({
  s,
  edit,
  setHover,
  applied,
  setApplied,
  notify,
}: {
  s: S;
  edit: Edit;
  setHover: (patch: CameraRawPresetPatch | null) => void;
  applied: AppliedPreset | null;
  setApplied: (a: AppliedPreset | null) => void;
  notify: (text: string) => void;
}) => {
  const [user, setUser] = useState<CameraRawUserPreset[]>(loadUserPresets);
  const [creating, setCreating] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const groups = [...new Set(CAMERA_RAW_PRESETS.map((p) => p.group))];

  const apply = (name: string, patch: CameraRawPresetPatch) => {
    setHover(null);
    let before: S | null = null;
    let after: S | null = null;
    edit((c) => {
      before = c;
      after = applyPreset(c, patch, 100);
      return after;
    }, "step");
    if (before && after) setApplied({ name, patch, before, after, amount: 100 });
  };

  const row = (key: string, name: string, patch: CameraRawPresetPatch, extra?: React.ReactNode, title?: string) => (
    <li key={key} className="flex items-center gap-1">
      <button
        type="button"
        onClick={() => apply(name, patch)}
        onMouseEnter={() => setHover(patch)}
        onMouseLeave={() => setHover(null)}
        onFocus={() => setHover(patch)}
        onBlur={() => setHover(null)}
        title={title ?? "Hover to preview, click to apply"}
        className={`flex-1 truncate rounded px-2 py-1 text-left text-[11px] hover:bg-[var(--surface-3)] ${applied?.name === name && applied.after === s ? "text-[var(--accent)]" : "text-[var(--text)]"}`}
      >
        {name}
      </button>
      {extra}
    </li>
  );

  return (
    <div className="flex flex-col">
      {applied && applied.after === s && (
        <Section title={`Amount — ${applied.name}`}>
          <CRSlider
            label="Preset Amount"
            value={applied.amount}
            min={0}
            max={200}
            suffix=" %"
            resetTo={100}
            onChange={(amount) => {
              const next = applyPreset(applied.before, applied.patch, amount);
              edit(() => next);
              setApplied({ ...applied, amount, after: next });
            }}
          />
        </Section>
      )}
      <section aria-label="User Presets" className="flex flex-col gap-2 border-b border-[var(--border)] p-3">
        <div className="flex items-center justify-between">
          <h3 className="text-[11.5px] font-semibold">User Presets</h3>
          <Button variant="ghost" onClick={() => setCreating(creating === null ? `Preset ${user.length + 1}` : null)}>
            Create Preset…
          </Button>
        </div>
        {creating !== null && (
          <form
            className="flex items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              const next = saveUserPreset(creating, presetFromSettings(s));
              if (next) {
                setUser(next);
                notify(`Saved preset “${next[next.length - 1].name}”.`);
              } else notify("The preset couldn't be saved (storage is full or unavailable).");
              setCreating(null);
            }}
          >
            <input
              autoFocus
              aria-label="Preset name"
              value={creating}
              onChange={(e) => setCreating(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setCreating(null)}
              className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]"
            />
            <Button type="submit" variant="primary">
              Save
            </Button>
          </form>
        )}
        {user.length === 0 && creating === null && <Hint>Save the current Edit settings (not masks or retouching) as a preset of your own.</Hint>}
        <ul className="flex flex-col">
          {user.map((u) =>
            renaming?.id === u.id ? (
              <li key={u.id}>
                <input
                  autoFocus
                  aria-label="New preset name"
                  value={renaming.name}
                  onChange={(e) => setRenaming({ id: u.id, name: e.target.value })}
                  onBlur={() => {
                    setUser(renameUserPreset(u.id, renaming.name));
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                  className="w-full rounded border border-[var(--accent)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]"
                />
              </li>
            ) : (
              row(
                u.id,
                u.name,
                u.patch,
                <>
                  <button type="button" aria-label={`Rename ${u.name}`} title="Rename" onClick={() => setRenaming({ id: u.id, name: u.name })} className="px-1 text-[11px] text-[var(--text-faint)] hover:text-[var(--text)]">
                    ✎
                  </button>
                  <button type="button" aria-label={`Delete ${u.name}`} title="Delete" onClick={() => setUser(deleteUserPreset(u.id))} className="px-1 text-[11px] text-[var(--text-faint)] hover:text-[var(--danger)]">
                    ×
                  </button>
                </>
              )
            )
          )}
        </ul>
      </section>
      {groups.map((g) => (
        <section key={g} aria-label={`${g} presets`} className="border-b border-[var(--border)] p-3">
          <h3 className="mb-1 text-[11.5px] font-semibold">{g}</h3>
          <ul className="flex flex-col">{CAMERA_RAW_PRESETS.filter((p: CameraRawPreset) => p.group === g).map((p) => row(p.id, p.name, p.patch))}</ul>
        </section>
      ))}
    </div>
  );
};
