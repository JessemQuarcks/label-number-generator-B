import { useId, useState } from "react";
import type { StrokeFill, StrokePosition, StrokeStyle } from "../types";
import { defaultStyle, MAX_STROKES } from "../lib/layerStyle";
import { gradientPreviewCss } from "../lib/gradients";
import { deleteStrokePreset, loadStrokePresets, preferredStyle, saveStrokePreset, saveStyleDefault } from "../lib/styleDefaults";
import type { StrokePreset } from "../lib/styleDefaults";
import type { StrokeMove } from "../lib/strokes";
import { canMoveStrokes, clickSelection, deleteStrokes, dropStrokes, duplicateStrokes, moveStrokes, patchStrokes, strokeSummary } from "../lib/strokes";
import { PX_PER_MM } from "../lib/units";
import { GradientEditor } from "./GradientEditor";
import { Button, IconButton, inputClass } from "./controls";
import { Icon } from "./icons";
import { Amount, Check, Choice, Fieldset, ModeChoice, rowLabel } from "./styleControls";

const toPx = (mm: number) => Math.round(mm * PX_PER_MM);
const toMm = (px: number) => px / PX_PER_MM;

const POSITIONS: { label: string; value: StrokePosition }[] = [
  { label: "Outside", value: "outside" },
  { label: "Inside", value: "inside" },
  { label: "Center", value: "center" },
];
const FILLS: { label: string; value: StrokeFill }[] = [
  { label: "Color", value: "color" },
  { label: "Gradient", value: "gradient" },
];
const GRADIENT_STYLES: { label: string; value: StrokeStyle["style"] }[] = [
  { label: "Linear", value: "linear" },
  { label: "Radial", value: "radial" },
  { label: "Reflected", value: "reflected" },
];

/** The settings that make up a stroke's look — everything but whether it is on. */
const settingsOf = (st: StrokeStyle): Partial<StrokeStyle> => {
  const rest: Partial<StrokeStyle> = { ...st };
  delete rest.enabled;
  return rest;
};

export interface StrokePageProps {
  strokes: StrokeStyle[];
  /** Selected indices into `strokes`, ascending. */
  selected: number[];
  onChange: (strokes: StrokeStyle[], selected: number[]) => void;
  onSelect: (selected: number[]) => void;
}

/**
 * The Stroke page of the Layer Style dialog: a list of the layer's strokes
 * (top first, painted over the ones below) that can be reordered by drag or
 * by button, several at a time, and the settings of the selected strokes.
 */
const StrokePage = ({ strokes, selected, onChange, onSelect }: StrokePageProps) => {
  const [anchor, setAnchor] = useState<number | null>(selected[0] ?? null);
  const [dragging, setDragging] = useState<number[] | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [presets, setPresets] = useState<StrokePreset[]>(loadStrokePresets);
  const [presetName, setPresetName] = useState("");
  const [presetPick, setPresetPick] = useState("");
  const listId = useId();

  const sel = selected.filter((i) => i < strokes.length);
  const primary = sel.length ? strokes[sel[0]] : null;

  const change = (next: { strokes: StrokeStyle[]; selected: number[] }) => {
    setNote("");
    onChange(next.strokes, next.selected);
    setAnchor(next.selected[0] ?? null);
  };
  const patch = (p: Partial<StrokeStyle>) => {
    setNote("");
    onChange(patchStrokes(strokes, sel, p), sel);
  };
  const move = (m: StrokeMove) => change(moveStrokes(strokes, sel, m));
  const add = () => {
    if (strokes.length >= MAX_STROKES) return;
    // A new stroke goes on top, as in Photoshop.
    change({ strokes: [preferredStyle("stroke"), ...strokes], selected: [0] });
  };

  const pick = (index: number, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    const next = clickSelection(sel, anchor, index, { toggle: e.ctrlKey || e.metaKey, range: e.shiftKey });
    setAnchor(next.anchor);
    onSelect(next.selected);
  };

  const onListKey = (e: React.KeyboardEvent) => {
    if (!strokes.length || (e.target as HTMLElement).tagName === "INPUT") return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const up = e.key === "ArrowUp";
      if (mod) move(e.shiftKey ? (up ? "front" : "back") : up ? "forward" : "backward");
      else {
        const from = up ? (sel[0] ?? strokes.length) : (sel[sel.length - 1] ?? -1);
        const to = Math.min(Math.max(from + (up ? -1 : 1), 0), strokes.length - 1);
        pick(to, { ctrlKey: false, metaKey: false, shiftKey: e.shiftKey });
      }
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      change(deleteStrokes(strokes, sel));
    } else if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      onSelect(strokes.map((_, i) => i));
    }
  };

  /** Dragging a row: drags the selection when the row is in it, else that row alone. */
  const startDrag = (index: number, e: React.DragEvent) => {
    const group = sel.includes(index) ? sel : [index];
    if (!sel.includes(index)) {
      onSelect(group);
      setAnchor(index);
    }
    setDragging(group);
    e.dataTransfer?.setData("text/plain", `strokes:${group.join(",")}`);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
  };
  const overRow = (index: number, e: React.DragEvent) => {
    if (!dragging) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const below = box.height > 0 && e.clientY > box.top + box.height / 2;
    setDropAt(below ? index + 1 : index);
  };
  const endDrag = () => {
    setDragging(null);
    setDropAt(null);
  };
  const drop = (e: React.DragEvent) => {
    e.preventDefault();
    if (dragging && dropAt !== null) change(dropStrokes(strokes, dragging, dropAt));
    endDrag();
  };

  const can = (m: StrokeMove) => sel.length > 0 && canMoveStrokes(strokes, sel, m);
  const s = primary;

  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="Strokes">
        <div className="flex items-center gap-0.5" role="toolbar" aria-label="Stroke list" aria-controls={listId}>
          <IconButton title="Add a stroke" onClick={add} disabled={strokes.length >= MAX_STROKES}>
            <Icon name="plus" size={13} />
          </IconButton>
          <IconButton title="Duplicate selected strokes" onClick={() => change(duplicateStrokes(strokes, sel))} disabled={!sel.length || strokes.length + sel.length > MAX_STROKES}>
            <Icon name="copy" size={13} />
          </IconButton>
          <IconButton title="Delete selected strokes" danger onClick={() => change(deleteStrokes(strokes, sel))} disabled={!sel.length}>
            <Icon name="trash" size={13} />
          </IconButton>
          <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--border)]" />
          <IconButton title="Bring to front" onClick={() => move("front")} disabled={!can("front")}>
            <span className="text-[13px] leading-none">⤒</span>
          </IconButton>
          <IconButton title="Bring forward" onClick={() => move("forward")} disabled={!can("forward")}>
            <Icon name="up" size={13} />
          </IconButton>
          <IconButton title="Send backward" onClick={() => move("backward")} disabled={!can("backward")}>
            <Icon name="down" size={13} />
          </IconButton>
          <IconButton title="Send to back" onClick={() => move("back")} disabled={!can("back")}>
            <span className="text-[13px] leading-none">⤓</span>
          </IconButton>
          <span className="ml-auto text-[10.5px] text-[var(--text-faint)]">
            {strokes.length}/{MAX_STROKES}
          </span>
        </div>

        {strokes.length ? (
          <div
            id={listId}
            role="listbox"
            aria-label="Strokes"
            aria-multiselectable="true"
            tabIndex={0}
            onKeyDown={onListKey}
            onDragOver={(e) => dragging && e.preventDefault()}
            onDrop={drop}
            className="flex flex-col rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] py-0.5 outline-none focus-visible:border-[var(--accent)]"
          >
            {strokes.map((st, i) => {
              const on = sel.includes(i);
              return (
                <div
                  key={i}
                  role="option"
                  aria-selected={on}
                  aria-label={`Stroke ${i + 1}`}
                  draggable
                  onDragStart={(e) => startDrag(i, e)}
                  onDragOver={(e) => overRow(i, e)}
                  onDragEnd={endDrag}
                  onClick={(e) => pick(i, e)}
                  className={`relative flex cursor-grab select-none items-center gap-2 px-2 py-1.5 text-[11px] ${
                    on ? "bg-[var(--accent)] text-[var(--accent-text)]" : "text-[var(--text)] hover:bg-[var(--surface-3)]"
                  } ${dragging?.includes(i) ? "opacity-50" : ""}`}
                >
                  {dropAt === i && <span aria-hidden="true" className="absolute inset-x-1 -top-px h-0.5 rounded bg-[var(--accent)]" />}
                  {dropAt === strokes.length && i === strokes.length - 1 && (
                    <span aria-hidden="true" className="absolute inset-x-1 -bottom-px h-0.5 rounded bg-[var(--accent)]" />
                  )}
                  <span aria-hidden="true" className="shrink-0 opacity-60">
                    <Icon name="grip" size={11} />
                  </span>
                  <input
                    type="checkbox"
                    aria-label={`Stroke ${i + 1} on`}
                    checked={st.enabled}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => change({ strokes: patchStrokes(strokes, [i], { enabled: e.target.checked }), selected: sel })}
                  />
                  <span
                    aria-hidden="true"
                    className="h-3.5 w-5 shrink-0 rounded-[2px] border border-[var(--border-strong)]"
                    style={{ background: st.fill === "gradient" ? gradientPreviewCss(st.gradient) : st.color }}
                  />
                  <span className="font-medium">Stroke {i + 1}</span>
                  <span className={`min-w-0 truncate ${on ? "" : "text-[var(--text-faint)]"}`}>{strokeSummary(st, PX_PER_MM)}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-[var(--text-faint)]">No strokes yet. Add one with +.</p>
        )}
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          The top stroke is painted over the ones below. Drag strokes to reorder them; Ctrl-click (⌘-click) or Shift-click to select
          several and move them together. Ctrl+↑/↓ moves the selection, with Shift to the front or back.
        </p>
      </Fieldset>

      {s && (
        <>
          {sel.length > 1 && (
            <p role="note" className="text-[11px] text-[var(--text-dim)]">
              Showing Stroke {sel[0] + 1}. Changes apply to all {sel.length} selected strokes.
            </p>
          )}
          <Fieldset legend="Structure">
            <Amount label="Size" value={toPx(s.size)} min={1} max={250} suffix="px" onChange={(v) => patch({ size: toMm(v) })} />
            <Choice label="Position" value={s.position} options={POSITIONS} onChange={(position) => patch({ position })} />
            <ModeChoice value={s.blendMode} onChange={(blendMode) => patch({ blendMode })} />
            <Amount label="Opacity" value={s.opacity} min={0} max={100} suffix="%" onChange={(opacity) => patch({ opacity })} />
          </Fieldset>

          <Fieldset legend="Fill">
            <Choice label="Fill type" value={s.fill} options={FILLS} onChange={(fill) => patch({ fill })} />
            {s.fill === "color" ? (
              <div className="flex items-center gap-2">
                <span className={rowLabel}>Color</span>
                <input
                  type="color"
                  aria-label="Stroke colour"
                  value={s.color}
                  onChange={(e) => patch({ color: e.target.value })}
                  className="h-7 w-12 shrink-0 cursor-pointer rounded-[4px] border border-[var(--border-strong)] bg-transparent p-0.5"
                />
              </div>
            ) : (
              <>
                <GradientEditor gradient={s.gradient} onChange={(gradient) => patch({ gradient })} />
                <Choice label="Style" value={s.style} options={GRADIENT_STYLES} onChange={(style) => patch({ style })} />
                {s.style !== "radial" && (
                  <Amount label="Angle" value={s.angle} min={-180} max={180} suffix="°" onChange={(angle) => patch({ angle })} />
                )}
                <Amount label="Scale" value={s.scale} min={10} max={150} suffix="%" onChange={(scale) => patch({ scale })} />
                <div className="pl-[6rem]">
                  <Check label="Reverse" checked={s.reverse} onChange={(reverse) => patch({ reverse })} />
                </div>
              </>
            )}
          </Fieldset>

          <Fieldset legend="Presets">
            <div className="flex items-center gap-2">
              <label htmlFor={`${listId}-preset`} className={rowLabel}>
                Saved
              </label>
              <select
                id={`${listId}-preset`}
                aria-label="Stroke preset"
                value={presetPick}
                onChange={(e) => setPresetPick(e.target.value)}
                className={`${inputClass} min-w-0 flex-1 cursor-pointer py-1`}
              >
                <option value="">{presets.length ? "Choose a preset…" : "No presets saved"}</option>
                {presets.map((p) => (
                  <option key={p.name} value={p.name}>
                    {p.name}
                  </option>
                ))}
              </select>
              <Button
                disabled={!presetPick}
                title="Give the selected strokes this preset's settings"
                onClick={() => {
                  const p = presets.find((x) => x.name === presetPick);
                  if (!p) return;
                  patch(settingsOf(p.stroke));
                  setNote(`Applied "${p.name}".`);
                }}
              >
                Apply
              </Button>
              <IconButton
                title="Delete preset"
                danger
                disabled={!presetPick}
                onClick={() => {
                  setPresets(deleteStrokePreset(presetPick));
                  setNote(`Deleted "${presetPick}".`);
                  setPresetPick("");
                }}
              >
                <Icon name="trash" size={12} />
              </IconButton>
            </div>
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const next = saveStrokePreset(presetName, s);
                if (!next) {
                  setNote(presetName.trim() ? "Could not save the preset in this browser." : "Name the preset first.");
                  return;
                }
                setPresets(next);
                setPresetPick(presetName.trim().slice(0, 60));
                setNote(`Saved "${presetName.trim()}".`);
                setPresetName("");
              }}
            >
              <label htmlFor={`${listId}-name`} className={rowLabel}>
                New preset
              </label>
              <input
                id={`${listId}-name`}
                aria-label="Preset name"
                data-enter-local=""
                value={presetName}
                maxLength={60}
                placeholder={`Stroke ${sel[0] + 1}'s settings`}
                onChange={(e) => setPresetName(e.target.value)}
                className={`${inputClass} min-w-0 flex-1 py-1`}
              />
              <Button type="submit" title={`Save Stroke ${sel[0] + 1}'s settings under this name`}>
                Save Preset
              </Button>
            </form>
          </Fieldset>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              title={`Start every new stroke from Stroke ${sel[0] + 1}'s settings`}
              onClick={() => setNote(saveStyleDefault("stroke", s) ? "Saved as the default." : "Could not save the default in this browser.")}
            >
              Make Default
            </Button>
            <Button
              title="Put the selected strokes back to the default settings"
              onClick={() => {
                patch(settingsOf(preferredStyle("stroke")));
                setNote("Reset to the default.");
              }}
            >
              Reset to Default
            </Button>
            <button
              type="button"
              title="Forget your saved default and go back to the built-in settings"
              className="text-[11px] text-[var(--text-faint)] underline-offset-2 hover:text-[var(--text)] hover:underline"
              onClick={() => {
                saveStyleDefault("stroke", defaultStyle("stroke"));
                patch(settingsOf(defaultStyle("stroke")));
                setNote("Back to the built-in settings.");
              }}
            >
              Factory settings
            </button>
          </div>
        </>
      )}
      <span role="status" className="text-[11px] text-[var(--text-faint)]">
        {note}
      </span>
    </div>
  );
};

export default StrokePage;
