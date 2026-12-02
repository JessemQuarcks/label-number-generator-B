/**
 * The Paths panel's dialogs, as in Photoshop: Make Selection, Fill Path,
 * Stroke Path, Make Work Path and Save Path.
 */
import { useState } from "react";
import type { ReactNode } from "react";
import { Modal } from "./Dialogs";
import { Button, ColorInput, NumberInput, Select, TextInput, Toggle } from "./controls";
import type { SelectionMode } from "../lib/selection/mask";
import type { BlendMode } from "../lib/brush";
import { BLEND_MODES } from "../lib/brush";

const Actions = ({ children }: { children: ReactNode }) => <div className="mt-4 flex justify-end gap-2">{children}</div>;

const OkCancel = ({ onClose, ok = "OK" }: { onClose: () => void; ok?: string }) => (
  <Actions>
    <Button onClick={onClose}>Cancel</Button>
    <Button type="submit" variant="primary">
      {ok}
    </Button>
  </Actions>
);

export interface MakeSelectionOptions {
  /** mm */
  feather: number;
  antiAlias: boolean;
  mode: SelectionMode;
}

/** Paths ▸ Make Selection… */
export const MakeSelectionDialog = ({
  hasSelection,
  onApply,
  onClose,
}: {
  hasSelection: boolean;
  onApply: (options: MakeSelectionOptions) => void;
  onClose: () => void;
}) => {
  const [feather, setFeather] = useState(0);
  const [antiAlias, setAntiAlias] = useState(true);
  const [mode, setMode] = useState<SelectionMode>("new");
  return (
    <Modal title="Make Selection" onClose={onClose} width="22rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onApply({ feather, antiAlias, mode: hasSelection ? mode : "new" });
          onClose();
        }}
      >
        <NumberInput label="Feather radius" suffix="mm" value={feather} min={0} max={50} step={0.1} allowMin onChange={setFeather} />
        <Toggle label="Anti-aliased" checked={antiAlias} onChange={setAntiAlias} />
        {hasSelection && (
          <Select<SelectionMode>
            label="Operation"
            value={mode}
            options={[
              { label: "New selection", value: "new" },
              { label: "Add to selection", value: "add" },
              { label: "Subtract from selection", value: "subtract" },
              { label: "Intersect with selection", value: "intersect" },
            ]}
            onChange={setMode}
          />
        )}
        <OkCancel onClose={onClose} />
      </form>
    </Modal>
  );
};

export type FillContents = "foreground" | "background" | "color" | "white" | "black";

export interface FillPathOptions {
  contents: FillContents;
  color: string;
  /** 0–100 */
  opacity: number;
  blendMode: BlendMode;
  /** mm */
  feather: number;
  antiAlias: boolean;
}

/** Paths ▸ Fill Path… */
export const FillPathDialog = ({
  foreground,
  onApply,
  onClose,
}: {
  foreground: string;
  onApply: (options: FillPathOptions) => void;
  onClose: () => void;
}) => {
  const [o, setO] = useState<FillPathOptions>({
    contents: "foreground",
    color: foreground,
    opacity: 100,
    blendMode: "normal",
    feather: 0,
    antiAlias: true,
  });
  const set = (patch: Partial<FillPathOptions>) => setO((v) => ({ ...v, ...patch }));
  return (
    <Modal title="Fill Path" onClose={onClose} width="22rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onApply(o);
          onClose();
        }}
      >
        <Select<FillContents>
          label="Contents"
          value={o.contents}
          options={[
            { label: "Foreground colour", value: "foreground" },
            { label: "Background colour", value: "background" },
            { label: "Colour…", value: "color" },
            { label: "White", value: "white" },
            { label: "Black", value: "black" },
          ]}
          onChange={(contents) => set({ contents })}
        />
        {o.contents === "color" && <ColorInput label="Colour" value={o.color} onChange={(color) => set({ color })} />}
        <Select<BlendMode> label="Mode" value={o.blendMode} options={BLEND_MODES} onChange={(blendMode) => set({ blendMode })} />
        <NumberInput label="Opacity" suffix="%" value={o.opacity} min={1} max={100} step={1} integer onChange={(opacity) => set({ opacity })} />
        <NumberInput label="Feather radius" suffix="mm" value={o.feather} min={0} max={50} step={0.1} allowMin onChange={(feather) => set({ feather })} />
        <Toggle label="Anti-aliased" checked={o.antiAlias} onChange={(antiAlias) => set({ antiAlias })} />
        <OkCancel onClose={onClose} />
      </form>
    </Modal>
  );
};

export interface StrokePathOptions {
  tool: "brush" | "eraser";
  simulatePressure: boolean;
}

/** Paths ▸ Stroke Path… — strokes with the Brush (or Eraser) and its current settings. */
export const StrokePathDialog = ({
  onApply,
  onClose,
}: {
  onApply: (options: StrokePathOptions) => void;
  onClose: () => void;
}) => {
  const [o, setO] = useState<StrokePathOptions>({ tool: "brush", simulatePressure: false });
  return (
    <Modal title="Stroke Path" onClose={onClose} width="22rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onApply(o);
          onClose();
        }}
      >
        <Select<StrokePathOptions["tool"]>
          label="Tool"
          value={o.tool}
          options={[
            { label: "Brush", value: "brush" },
            { label: "Eraser", value: "eraser" },
          ]}
          onChange={(tool) => setO((v) => ({ ...v, tool }))}
        />
        <Toggle
          label="Simulate pressure (taper both ends)"
          checked={o.simulatePressure}
          onChange={(simulatePressure) => setO((v) => ({ ...v, simulatePressure }))}
        />
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          Uses the brush size, tip, colour and dynamics from the Brush tool options.
        </p>
        <OkCancel onClose={onClose} />
      </form>
    </Modal>
  );
};

/** Paths ▸ Make Work Path… from the selection. Tolerance in selection pixels. */
export const MakeWorkPathDialog = ({ onApply, onClose }: { onApply: (tolerance: number) => void; onClose: () => void }) => {
  const [tolerance, setTolerance] = useState(2);
  return (
    <Modal title="Make Work Path" onClose={onClose} width="20rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          onApply(tolerance);
          onClose();
        }}
      >
        <NumberInput
          label="Tolerance"
          suffix="px"
          value={tolerance}
          min={0.5}
          max={10}
          step={0.5}
          onChange={setTolerance}
          hint="Lower follows the selection more closely, with more anchors."
        />
        <OkCancel onClose={onClose} />
      </form>
    </Modal>
  );
};

/** Save Path… (or Rename Path…). */
export const PathNameDialog = ({
  title,
  initial,
  onApply,
  onClose,
}: {
  title: string;
  initial: string;
  onApply: (name: string) => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose} width="20rem">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onApply(name.trim());
          onClose();
        }}
      >
        <TextInput label="Name" value={name} onChange={setName} />
        <OkCancel onClose={onClose} />
      </form>
    </Modal>
  );
};
