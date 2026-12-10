import { useState } from "react";
import type { PresetKind } from "../lib/presets/library";
import { addPreset, kindInfo } from "../lib/presets/library";
import { Button, inputClass } from "./controls";

/**
 * "Save as preset…": names the current settings and files them in the preset
 * library. A name already used for that kind is not overwritten silently —
 * it offers to replace the old one, or another name can be typed.
 */
export const SavePreset = ({
  kind,
  data,
  label = "Save as preset…",
  disabled,
  disabledTitle,
  onSaved,
}: {
  kind: PresetKind;
  /** The settings to save, read when Save is pressed. */
  data: unknown;
  label?: string;
  disabled?: boolean;
  disabledTitle?: string;
  onSaved?: (name: string) => void;
}) => {
  const [name, setName] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ message: string; canReplace: boolean } | null>(null);
  const [saved, setSaved] = useState("");

  const save = (replace: boolean) => {
    if (name === null) return;
    const result = addPreset(kind, name, data, { replace });
    if (!result.ok) {
      setProblem({ message: result.message, canReplace: result.reason === "exists" });
      return;
    }
    setSaved(`Saved “${result.preset.name}” to the preset library.`);
    setName(null);
    setProblem(null);
    onSaved?.(result.preset.name);
  };

  if (name === null) {
    return (
      <div className="flex flex-col gap-1">
        <span>
          <Button
            variant="ghost"
            disabled={disabled}
            title={disabled ? disabledTitle : `Save these settings as a ${kindInfo(kind).noun} preset`}
            onClick={() => {
              setSaved("");
              setName("");
            }}
          >
            {label}
          </Button>
        </span>
        {saved && (
          <p role="status" className="text-[10.5px] text-[var(--text-dim)]">
            {saved}
          </p>
        )}
      </div>
    );
  }
  return (
    // Enter saves the preset; it must not reach a dialog's OK.
    <div data-enter-local className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <input
          autoFocus
          aria-label="Preset name"
          aria-invalid={!!problem}
          placeholder="Preset name"
          className={`${inputClass} min-w-0 flex-1 !py-1`}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
              save(false);
            } else if (e.key === "Escape") {
              e.stopPropagation();
              setName(null);
              setProblem(null);
            }
          }}
        />
        <Button variant="primary" onClick={() => save(false)}>
          Save
        </Button>
        <Button variant="ghost" onClick={() => (setName(null), setProblem(null))}>
          Cancel
        </Button>
      </div>
      {problem && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-[10.5px] text-[var(--danger)]">
          {problem.message}
          {problem.canReplace && (
            <Button variant="danger" onClick={() => save(true)}>
              Replace it
            </Button>
          )}
        </p>
      )}
    </div>
  );
};

export default SavePreset;
