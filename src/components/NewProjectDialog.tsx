import { useState } from "react";
import type { BorderStyle, LabelDesign, Unit } from "../types";
import type { Preset } from "../lib/defaults";
import type { PresetSettings, ProjectSettings, SavedPreset } from "../lib/home";
import { COMMON_PRESETS, DEFAULT_PROJECT, designFromSettings, sizeLabel } from "../lib/home";
import { MAX_SIZE_MM } from "../lib/storage";
import { fromMm, toMm } from "../lib/units";
import { Modal } from "./Dialogs";
import { Button, ColorInput, IconButton, NumberInput, SegmentedControl, Select, TextInput, Toggle } from "./controls";
import { Icon } from "./icons";

/** Which preset the form was filled from. Editing a field makes it "custom". */
export type PresetChoice =
  | { kind: "common"; key: string }
  | { kind: "saved"; id: string }
  | { kind: "template"; key: string }
  | { kind: "custom" };

interface NewProjectDialogProps {
  initial?: PresetChoice;
  saved: SavedPreset[];
  templates: Preset[];
  onSavePreset: (label: string, settings: PresetSettings) => SavedPreset;
  onDeletePreset: (id: string) => void;
  onCreate: (design: LabelDesign) => void;
  onClose: () => void;
}

const settingsFor = (choice: PresetChoice | undefined, saved: SavedPreset[]): PresetSettings | null => {
  if (!choice) return null;
  if (choice.kind === "common") return COMMON_PRESETS.find((p) => p.key === choice.key)?.settings ?? null;
  if (choice.kind === "saved") return saved.find((p) => p.id === choice.id)?.settings ?? null;
  return null;
};

const BORDERS: { label: string; value: BorderStyle }[] = [
  { label: "None", value: "none" },
  { label: "Solid", value: "solid" },
  { label: "Dashed", value: "dashed" },
  { label: "Dotted", value: "dotted" },
  { label: "Double", value: "double" },
];

/** A small proportional swatch of a preset's shape. */
const Swatch = ({ s }: { s: Pick<PresetSettings, "width" | "height" | "cornerRadius" | "background"> }) => {
  const k = 30 / Math.max(s.width, s.height);
  return (
    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center">
      <span
        className="block border border-[var(--border-strong)]"
        style={{
          width: Math.max(4, s.width * k),
          height: Math.max(4, s.height * k),
          borderRadius: Math.min(s.cornerRadius * k, (Math.min(s.width, s.height) * k) / 2),
          background: s.background,
        }}
      />
    </span>
  );
};

const PresetRow = ({
  label,
  detail,
  active,
  onSelect,
  swatch,
  action,
}: {
  label: string;
  detail: string;
  active: boolean;
  onSelect: () => void;
  swatch: React.ReactNode;
  action?: React.ReactNode;
}) => (
  <li className="flex items-center gap-1">
    <button
      type="button"
      aria-pressed={active}
      onClick={onSelect}
      className={`flex min-w-0 flex-1 items-center gap-2 rounded-[var(--radius)] px-2 py-1.5 text-left transition-colors ${
        active ? "bg-[var(--accent-soft)] text-[var(--text)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
      }`}
    >
      {swatch}
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-[11.5px] font-medium">{label}</span>
        <span className="truncate text-[10.5px] text-[var(--text-faint)]">{detail}</span>
      </span>
    </button>
    {action}
  </li>
);

/**
 * File ▸ New project: pick a common size, a saved preset or a template on the
 * left, adjust the settings on the right, then create. Any settings can be
 * kept as a preset for next time.
 */
const NewProjectDialog = ({
  initial,
  saved,
  templates,
  onSavePreset,
  onDeletePreset,
  onCreate,
  onClose,
}: NewProjectDialogProps) => {
  const [choice, setChoice] = useState<PresetChoice>(initial ?? { kind: "common", key: COMMON_PRESETS[0].key });
  const [settings, setSettings] = useState<ProjectSettings>(() => ({
    ...DEFAULT_PROJECT,
    ...(settingsFor(initial, saved) ?? {}),
  }));
  const [presetName, setPresetName] = useState<string | null>(null);
  const template = choice.kind === "template" ? templates.find((t) => t.key === choice.key) ?? null : null;
  const templatePreview = template ? template.create() : null;

  const pick = (next: PresetChoice, s: PresetSettings | null) => {
    setChoice(next);
    if (s) setSettings((cur) => ({ ...cur, ...s }));
  };
  const patch = (p: Partial<ProjectSettings>) => {
    setSettings((cur) => ({ ...cur, ...p }));
    if (choice.kind !== "template" && !("name" in p && Object.keys(p).length === 1)) setChoice({ kind: "custom" });
  };
  const { name: _name, ...presetSettings } = settings;
  void _name;

  const create = () => {
    if (template && templatePreview) {
      onCreate({ ...templatePreview, name: settings.name.trim() || template.label });
    } else {
      onCreate(designFromSettings(settings));
    }
  };

  const unit = settings.unit;
  const maxInUnit = fromMm(MAX_SIZE_MM, unit);
  const groups = [...new Set(COMMON_PRESETS.map((p) => p.group))];

  return (
    <Modal title="New project" onClose={onClose} width="52rem">
      <form
        className="grid min-h-0 grid-cols-[17rem_1fr] gap-0"
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        {/* ---------- presets ---------- */}
        <nav aria-label="Presets" className="max-h-[70vh] overflow-y-auto border-r border-[var(--border)] p-2">
          {saved.length > 0 && (
            <section aria-label="Saved presets" className="mb-2">
              <h3 className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                Saved presets
              </h3>
              <ul className="flex flex-col">
                {saved.map((p) => (
                  <PresetRow
                    key={p.id}
                    label={p.label}
                    detail={sizeLabel(p.settings)}
                    active={choice.kind === "saved" && choice.id === p.id}
                    onSelect={() => pick({ kind: "saved", id: p.id }, p.settings)}
                    swatch={<Swatch s={p.settings} />}
                    action={
                      <IconButton title={`Delete preset ${p.label}`} danger onClick={() => onDeletePreset(p.id)}>
                        <Icon name="trash" size={12} />
                      </IconButton>
                    }
                  />
                ))}
              </ul>
            </section>
          )}
          {groups.map((group) => (
            <section key={group} aria-label={group} className="mb-2">
              <h3 className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
                {group}
              </h3>
              <ul className="flex flex-col">
                {COMMON_PRESETS.filter((p) => p.group === group).map((p) => (
                  <PresetRow
                    key={p.key}
                    label={p.label}
                    detail={sizeLabel(p.settings)}
                    active={choice.kind === "common" && choice.key === p.key}
                    onSelect={() => pick({ kind: "common", key: p.key }, p.settings)}
                    swatch={<Swatch s={p.settings} />}
                  />
                ))}
              </ul>
            </section>
          ))}
          <section aria-label="Templates">
            <h3 className="px-2 pb-1 pt-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-faint)]">
              Templates
            </h3>
            <ul className="flex flex-col">
              {templates.map((t) => (
                <PresetRow
                  key={t.key}
                  label={t.label}
                  detail={t.description}
                  active={choice.kind === "template" && choice.key === t.key}
                  onSelect={() => {
                    setChoice({ kind: "template", key: t.key });
                    setSettings((cur) => ({ ...cur, name: t.label }));
                  }}
                  swatch={
                    <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center text-[var(--text-faint)]">
                      <Icon name="layers" />
                    </span>
                  }
                />
              ))}
            </ul>
          </section>
        </nav>

        {/* ---------- settings ---------- */}
        <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto p-4">
          <TextInput label="Project name" value={settings.name} onChange={(name) => patch({ name })} />

          {template && templatePreview ? (
            <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[11.5px] leading-relaxed text-[var(--text-dim)]">
              <strong className="font-semibold text-[var(--text)]">{template.label}</strong> starts at{" "}
              {sizeLabel({ ...templatePreview, unit: templatePreview.unit })} with its artwork ready to edit. Resize it
              in the editor (Properties ▸ Label).
            </p>
          ) : (
            <>
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <NumberInput
                  label="Width"
                  suffix={unit}
                  value={Math.round(fromMm(settings.width, unit) * 1000) / 1000}
                  max={maxInUnit}
                  step={unit === "cm" ? 0.1 : 1}
                  onChange={(v) => patch({ width: toMm(v, unit) })}
                />
                <NumberInput
                  label="Height"
                  suffix={unit}
                  value={Math.round(fromMm(settings.height, unit) * 1000) / 1000}
                  max={maxInUnit}
                  step={unit === "cm" ? 0.1 : 1}
                  onChange={(v) => patch({ height: toMm(v, unit) })}
                />
                <Button
                  onClick={() => patch({ width: settings.height, height: settings.width })}
                  title="Swap width and height"
                >
                  {settings.width >= settings.height ? "Landscape" : "Portrait"} ⇄
                </Button>
              </div>
              <SegmentedControl<Unit>
                label="Units"
                value={unit}
                options={[
                  { label: "Millimetres", value: "mm" },
                  { label: "Centimetres", value: "cm" },
                ]}
                onChange={(next) => patch({ unit: next })}
              />
              <ColorInput label="Background" value={settings.background} onChange={(background) => patch({ background })} />
              <div className="grid grid-cols-3 items-end gap-2">
                <Select<BorderStyle>
                  label="Border"
                  value={settings.borderStyle}
                  options={BORDERS}
                  onChange={(borderStyle) =>
                    patch({ borderStyle, borderWidth: borderStyle !== "none" && settings.borderWidth <= 0 ? 0.5 : settings.borderWidth })
                  }
                />
                <NumberInput
                  label="Border width"
                  suffix="mm"
                  value={settings.borderWidth}
                  min={0}
                  allowMin
                  max={50}
                  step={0.1}
                  onChange={(borderWidth) => patch({ borderWidth })}
                />
                <NumberInput
                  label="Corner radius"
                  suffix="mm"
                  value={settings.cornerRadius}
                  min={0}
                  allowMin
                  max={MAX_SIZE_MM / 2}
                  step={0.5}
                  onChange={(cornerRadius) => patch({ cornerRadius })}
                />
              </div>
              {settings.borderStyle !== "none" && (
                <ColorInput label="Border colour" value={settings.borderColor} onChange={(borderColor) => patch({ borderColor })} />
              )}
              <Toggle
                label="Start with a serial number"
                checked={settings.serialNumber}
                onChange={(serialNumber) => patch({ serialNumber })}
              />

              <div className="rounded-[var(--radius)] border border-dashed border-[var(--border)] p-2.5">
                {presetName === null ? (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--text-faint)]">Use these settings again later.</span>
                    <Button onClick={() => setPresetName(sizeLabel(presetSettings))}>Save as preset…</Button>
                  </div>
                ) : (
                  <div className="flex items-end gap-2">
                    <div className="flex-1">
                      <TextInput label="Preset name" value={presetName} onChange={setPresetName} />
                    </div>
                    <Button onClick={() => setPresetName(null)}>Cancel</Button>
                    <Button
                      onClick={() => {
                        const preset = onSavePreset(presetName, presetSettings);
                        setChoice({ kind: "saved", id: preset.id });
                        setPresetName(null);
                      }}
                    >
                      Save preset
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}

          <div className="mt-auto flex items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
            <span className="mr-auto text-[11px] text-[var(--text-faint)]">
              {template && templatePreview ? "Template" : sizeLabel(presetSettings)}
            </span>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="primary" type="submit">
              Create project
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};

export default NewProjectDialog;
