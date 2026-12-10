import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { ACCENTS } from "../lib/theme";
import type { ThemePrefs } from "../lib/theme";
import type { CanvasBackdrop, Corners, DockSide, OptionsBarOverflow, PanelId, WorkspacePrefs } from "../lib/workspace";
import { PANEL_TITLES } from "../lib/workspace";
import { allConflicts, useKeymap, useShortcutOverrides } from "../lib/shortcuts";
import { Button, SegmentedControl, Toggle } from "./controls";
import { Icon } from "./icons";

/** A centred modal. Esc or the backdrop closes it; focus moves inside. */
export const Modal = ({
  title,
  onClose,
  children,
  width = "32rem",
  escapeCloses = true,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  width?: string;
  /** False while the dialog wants Esc for itself (recording a shortcut, say). */
  escapeCloses?: boolean;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const escRef = useRef(escapeCloses);
  escRef.current = escapeCloses;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && escRef.current) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, [onClose]);

  return (
    // While the dialog keeps Esc for itself it is mid-task, so a stray click outside doesn't close it either.
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-6" onPointerDown={escapeCloses ? onClose : undefined}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onPointerDown={(e) => e.stopPropagation()}
        className="flex max-h-full flex-col overflow-hidden rounded-[calc(var(--radius)+4px)] border border-[var(--border)] bg-[var(--surface)] shadow-2xl outline-none"
        style={{ width }}
      >
        <header className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3">
          <h2 className="text-[13px] font-semibold">{title}</h2>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
          >
            <Icon name="close" size={12} />
          </button>
        </header>
        <div className="overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
};

/** The Keyboard shortcuts section of the settings: a summary, and the way into the full editor. */
export const ShortcutsSection = ({ onOpen }: { onOpen: () => void }) => {
  const overrides = useShortcutOverrides();
  const keymap = useKeymap();
  const customised = Object.keys(overrides).length;
  const conflicts = allConflicts(keymap).size;
  return (
    <Row label="Keyboard shortcuts">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[11px] leading-snug text-[var(--text-dim)]">
          {customised === 0
            ? "Using the default shortcuts."
            : `${customised} ${customised === 1 ? "action uses" : "actions use"} your own shortcuts.`}
          {conflicts > 0 && <span className="text-[var(--danger)]"> {conflicts} in conflict.</span>}
        </p>
        <Button onClick={onOpen}>Customise shortcuts…</Button>
      </div>
    </Row>
  );
};

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-2">
    <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{label}</h3>
    {children}
  </div>
);

export const AppearanceDialog = ({
  theme,
  onMode,
  onAccent,
  onCustomAccent,
  workspace,
  onWorkspace,
  onTogglePanel,
  onReset,
  onShortcuts,
  onClose,
}: {
  theme: ThemePrefs;
  onMode: (mode: "dark" | "light") => void;
  onAccent: (key: string) => void;
  onCustomAccent: (hex: string) => void;
  workspace: WorkspacePrefs;
  onWorkspace: (patch: Partial<WorkspacePrefs>) => void;
  onTogglePanel: (id: PanelId) => void;
  onReset: () => void;
  onShortcuts: () => void;
  onClose: () => void;
}) => (
  <Modal title="Appearance & workspace" onClose={onClose}>
    <div className="flex flex-col gap-5">
      <Row label="Theme">
        <SegmentedControl
          label="Mode"
          value={theme.mode}
          options={[
            { label: "Dark", value: "dark" as const },
            { label: "Light", value: "light" as const },
          ]}
          onChange={onMode}
        />
        <div className="flex flex-col gap-1.5">
          <span className="text-[11px] font-medium text-[var(--text-dim)]">Accent colour</span>
          <div role="group" aria-label="Accent colour" className="flex flex-wrap items-center gap-2">
            {ACCENTS.map((accent) => (
              <button
                key={accent.key}
                type="button"
                title={accent.label}
                aria-label={`${accent.label} accent`}
                aria-pressed={theme.accent === accent.key}
                onClick={() => onAccent(accent.key)}
                className={`h-6 w-6 rounded-full transition-transform hover:scale-110 ${
                  theme.accent === accent.key
                    ? "ring-2 ring-[var(--text)] ring-offset-2 ring-offset-[var(--surface)]"
                    : ""
                }`}
                style={{ background: accent.value }}
              />
            ))}
            <label
              className={`flex h-6 items-center gap-1.5 rounded-full border border-[var(--border)] pl-1 pr-2 text-[11px] text-[var(--text-dim)] ${
                theme.accent === "custom" ? "ring-2 ring-[var(--text)] ring-offset-2 ring-offset-[var(--surface)]" : ""
              }`}
            >
              <input
                type="color"
                aria-label="Custom accent colour"
                className="h-4 w-4"
                value={theme.customAccent ?? "#4f8ef7"}
                onChange={(e) => onCustomAccent(e.target.value)}
              />
              Custom
            </label>
          </div>
        </div>
        <SegmentedControl<Corners>
          label="Corners"
          value={workspace.corners}
          options={[
            { label: "Sharp", value: "sharp" },
            { label: "Default", value: "default" },
            { label: "Round", value: "round" },
          ]}
          onChange={(corners) => onWorkspace({ corners })}
        />
      </Row>

      <Row label="Canvas">
        <SegmentedControl<CanvasBackdrop>
          label="Backdrop behind the label"
          value={workspace.canvasBackdrop}
          options={[
            { label: "Theme", value: "default" },
            { label: "Light", value: "light" },
            { label: "Dark", value: "dark" },
            { label: "Checker", value: "checker" },
          ]}
          onChange={(canvasBackdrop) => onWorkspace({ canvasBackdrop })}
        />
      </Row>

      <Row label="Layout">
        <div className="grid grid-cols-2 gap-x-4 gap-y-3">
          <SegmentedControl<DockSide>
            label="Tools"
            value={workspace.toolbarSide}
            options={[
              { label: "Left", value: "left" },
              { label: "Right", value: "right" },
            ]}
            onChange={(toolbarSide) => onWorkspace({ toolbarSide })}
          />
          <SegmentedControl<OptionsBarOverflow>
            label="Tool options that don't fit"
            value={workspace.optionsBarOverflow}
            options={[
              { label: "Wrap", value: "wrap", title: "Flow onto more rows" },
              { label: "Scroll", value: "scroll", title: "One row: the wheel or the ‹ › buttons scroll it" },
            ]}
            onChange={(optionsBarOverflow) => onWorkspace({ optionsBarOverflow })}
          />
        </div>
        <Toggle
          label="Fold docks to icons when the window is narrow"
          checked={workspace.autoCompact}
          onChange={(autoCompact) => onWorkspace({ autoCompact })}
        />
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          Folding keeps the canvas usable on a small screen: the docks show as icons until the window is wide enough
          again, and your layout is not changed. Press F for distraction-free mode — only the canvas — and F again to
          bring everything back.
        </p>
      </Row>

      <Row label="Panels & bars">
        <div className="grid grid-cols-2 gap-x-4 gap-y-2.5">
          {(Object.keys(PANEL_TITLES) as PanelId[]).map((id) => (
            <Toggle
              key={id}
              label={PANEL_TITLES[id]}
              checked={workspace.panels[id].visible}
              onChange={() => onTogglePanel(id)}
            />
          ))}
          <Toggle label="Tools" checked={workspace.showToolbar} onChange={(showToolbar) => onWorkspace({ showToolbar })} />
          <Toggle
            label="Tool options bar"
            checked={workspace.showOptionsBar}
            onChange={(showOptionsBar) => onWorkspace({ showOptionsBar })}
          />
          <Toggle label="Document tabs" checked={workspace.showTabs} onChange={(showTabs) => onWorkspace({ showTabs })} />
          <Toggle
            label="Status bar"
            checked={workspace.showStatusBar}
            onChange={(showStatusBar) => onWorkspace({ showStatusBar })}
          />
        </div>
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          Panels can also be closed from their title bar, moved between docks from their ⋯ menu,
          and resized by dragging the dock edge.
        </p>
      </Row>

      <ShortcutsSection onOpen={onShortcuts} />

      <div className="flex justify-between border-t border-[var(--border)] pt-4">
        <Button variant="ghost" onClick={onReset}>
          Reset workspace
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </div>
  </Modal>
);

