/**
 * The Paths panel: the Work Path, saved paths, and the selected layer's
 * shape path and vector mask — with Photoshop's footer actions to fill,
 * stroke, select, make a work path from the selection, mask, add and delete.
 */
import { useState } from "react";
import type { VectorPath } from "../types";
import type { PathEntry, PathTarget } from "../lib/paths/targets";
import { sameTarget } from "../lib/paths/targets";
import { pathBounds, pathD } from "../lib/paths/bezier";
import { Icon } from "./icons";
import type { IconName } from "./icons";

export interface PathsPanelProps {
  entries: PathEntry[];
  active: PathTarget | null;
  /** Label size, mm: thumbnails show paths in place on the label. */
  labelSize: { width: number; height: number };
  hasPixelSelection: boolean;
  /** One layer is selected, so a vector mask can be added. */
  canMask: boolean;
  onActivate: (target: PathTarget | null) => void;
  onRename: (id: string, name: string) => void;
  onFill: (target: PathTarget) => void;
  onStroke: (target: PathTarget) => void;
  /** Load as a selection; Ctrl/⌘-click on a thumbnail does the same, with Shift / Alt to add / subtract. */
  onLoadSelection: (target: PathTarget, mode?: "new" | "add" | "subtract" | "intersect") => void;
  onMakeWorkPath: () => void;
  onAddMask: () => void;
  onNew: () => void;
  onDelete: (target: PathTarget) => void;
  onContextMenu: (event: React.MouseEvent, target: PathTarget | null) => void;
}

const FooterButton = ({ label, icon, onClick, disabled }: { label: string; icon: IconName; onClick: () => void; disabled?: boolean }) => (
  <button
    type="button"
    aria-label={label}
    data-tip={label}
    disabled={disabled}
    onClick={onClick}
    className="tip flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-dim)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-30"
  >
    <Icon name={icon} size={13} />
  </button>
);

const Thumb = ({ path, label }: { path: VectorPath; label: { width: number; height: number } }) => {
  // Show the label area, or the path's own bounds if it reaches outside.
  const b = pathBounds(path);
  const x0 = Math.min(0, b?.x ?? 0);
  const y0 = Math.min(0, b?.y ?? 0);
  const x1 = Math.max(label.width, b ? b.x + b.width : 0);
  const y1 = Math.max(label.height, b ? b.y + b.height : 0);
  const w = Math.max(x1 - x0, 1e-3);
  const h = Math.max(y1 - y0, 1e-3);
  return (
    <svg
      aria-hidden="true"
      viewBox={`${x0} ${y0} ${w} ${h}`}
      preserveAspectRatio="xMidYMid meet"
      className="h-[22px] w-8 shrink-0 rounded-[3px] border border-[var(--border-strong)] bg-white"
    >
      <path
        d={pathD({ subpaths: path.subpaths.map((sp) => ({ ...sp, closed: true })) })}
        fill="#6b7280"
        fillOpacity={0.5}
        fillRule="evenodd"
      />
      <path d={pathD(path)} fill="none" stroke="#111827" strokeWidth={Math.max(w, h) / 40} vectorEffect="non-scaling-stroke" />
    </svg>
  );
};

const KIND_LABEL: Record<PathEntry["kind"], string> = {
  work: "Work path (temporary: double-click to save)",
  saved: "Saved path",
  shape: "The selected shape layer's outline",
  vmask: "The selected layer's vector mask",
  type: "The path the selected type layer runs along: edit it and the type reflows",
};

const PathsPanel = ({
  entries,
  active,
  labelSize,
  hasPixelSelection,
  canMask,
  onActivate,
  onRename,
  onFill,
  onStroke,
  onLoadSelection,
  onMakeWorkPath,
  onAddMask,
  onNew,
  onDelete,
  onContextMenu,
}: PathsPanelProps) => {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const current = entries.find((e) => sameTarget(e.target, active)) ?? null;

  const finishRename = (id: string) => {
    if (draft.trim()) onRename(id, draft.trim());
    setEditing(null);
  };

  return (
    <div className="flex flex-col">
      <ul
        role="listbox"
        aria-label="Paths"
        className="flex min-h-[3.5rem] flex-col gap-px p-1.5"
        onClick={(e) => {
          // A click on empty panel space puts the path away, as in Photoshop.
          if (e.target === e.currentTarget) onActivate(null);
        }}
        onContextMenu={(e) => {
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          onContextMenu(e, null);
        }}
      >
        {entries.length === 0 && (
          <li className="px-2 py-3 text-center text-[11px] leading-snug text-[var(--text-faint)]">
            No paths yet. Draw with the Pen tool (P) in Path mode, or make one from a selection.
          </li>
        )}
        {entries.map((entry) => {
          const isActive = sameTarget(entry.target, active);
          const id = entry.target.id;
          const renamable = entry.target.kind === "design";
          return (
            <li
              key={`${entry.target.kind}:${id}`}
              role="option"
              aria-selected={isActive}
              aria-label={entry.name}
              title={KIND_LABEL[entry.kind]}
              tabIndex={0}
              onClick={() => onActivate(entry.target)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onActivate(entry.target);
                }
              }}
              onDoubleClick={() => {
                if (!renamable) return;
                setEditing(id);
                setDraft(entry.kind === "work" ? "Path" : entry.name);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                onActivate(entry.target);
                onContextMenu(e, entry.target);
              }}
              className={`flex cursor-default items-center gap-2 rounded-[5px] px-1.5 py-1 ${
                isActive ? "bg-[var(--accent-soft)] text-[var(--text)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-3)]"
              }`}
            >
              <span
                role="presentation"
                onClick={(e) => {
                  // Ctrl/⌘-click the thumbnail: load as a selection.
                  if (!(e.ctrlKey || e.metaKey)) return;
                  e.stopPropagation();
                  onLoadSelection(entry.target, e.shiftKey && e.altKey ? "intersect" : e.shiftKey ? "add" : e.altKey ? "subtract" : "new");
                }}
              >
                <Thumb path={entry.path} label={labelSize} />
              </span>
              {editing === id ? (
                <input
                  autoFocus
                  aria-label="Path name"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={() => finishRename(id)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") finishRename(id);
                    if (e.key === "Escape") setEditing(null);
                  }}
                  className="h-5 min-w-0 flex-1 rounded-[4px] border border-[var(--accent)] bg-[var(--surface-2)] px-1 text-[11.5px] text-[var(--text)] outline-none"
                />
              ) : (
                <span className={`min-w-0 flex-1 truncate text-[11.5px] ${entry.kind === "work" || entry.kind !== "saved" ? "italic" : ""}`}>
                  {entry.name}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center justify-end gap-0.5 border-t border-[var(--border)] px-1.5 py-1">
        <FooterButton label="Fill path with foreground colour" icon="fillPath" disabled={!current} onClick={() => current && onFill(current.target)} />
        <FooterButton label="Stroke path with brush" icon="strokePath" disabled={!current} onClick={() => current && onStroke(current.target)} />
        <FooterButton label="Load path as a selection" icon="pathToSelection" disabled={!current} onClick={() => current && onLoadSelection(current.target)} />
        <FooterButton label="Make work path from selection" icon="selectionToPath" disabled={!hasPixelSelection} onClick={onMakeWorkPath} />
        <FooterButton label="Add a vector mask from the path" icon="vectorMask" disabled={!current || !canMask} onClick={onAddMask} />
        <FooterButton label="Create new path" icon="plus" onClick={onNew} />
        <FooterButton
          label="Delete path"
          icon="trash"
          disabled={!current || current.kind === "shape"}
          onClick={() => current && onDelete(current.target)}
        />
      </div>
    </div>
  );
};

export default PathsPanel;
