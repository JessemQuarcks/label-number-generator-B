import type { ShapeKind } from "../types";
import type { ToolId } from "../lib/tools";
import { familyOf, TOOLS } from "../lib/tools";
import { SHAPE_ICONS, shapeDef } from "../lib/shapes";
import { Icon } from "./icons";
import { ariaShortcuts, shortcutLabel, toolActionId, toolShortcut, useKeymap } from "../lib/shortcuts";
import type { IconName } from "./icons";

const TOOL_ICONS: Record<ToolId, IconName> = {
  move: "move",
  hand: "hand",
  zoom: "zoom",
  text: "text",
  number: "number",
  shape: "shape",
  brush: "brush",
  eraser: "eraser",
  "clone-stamp": "cloneStamp",
  "spot-heal": "spotHeal",
  "paint-bucket": "paintBucket",
  crop: "crop",
  "marquee-rect": "marqueeRect",
  "marquee-ellipse": "marqueeEllipse",
  lasso: "lasso",
  "lasso-poly": "lassoPoly",
  "object-select": "objectSelect",
  "quick-select": "quickSelect",
  "magic-wand": "magicWand",
  remove: "remove",
  pen: "pen",
  "freeform-pen": "freeformPen",
  "content-aware-trace": "traceEdges",
  "curvature-pen": "curvaturePen",
  "add-anchor": "anchorAdd",
  "delete-anchor": "anchorDelete",
  "convert-point": "anchorConvert",
  "path-select": "pathSelect",
  "direct-select": "directSelect",
};

/**
 * Groups separated by a rule: navigate, select, create, paint, edit. A tool
 * family (marquees, lassos, selection tools) takes one slot, showing
 * whichever of its tools was used last.
 */
const GROUPS: ToolId[][] = [
  ["move", "hand", "zoom"],
  ["marquee-rect", "lasso", "object-select"],
  ["pen", "text", "number", "path-select", "shape"],
  ["brush", "eraser", "clone-stamp", "spot-heal", "paint-bucket"],
  ["crop"],
];

/**
 * The tool strip. Each tool's key is shown in its tooltip and as a small
 * badge, so the shortcut is learnt by using the button.
 */
const Toolbar = ({
  tool,
  shapeKind,
  familyTools,
  colors,
  onSelect,
  onContextMenu,
  side = "left",
  onStripMenu,
}: {
  tool: ToolId;
  /** The tool each family slot currently shows, by family id. */
  familyTools: Record<string, ToolId>;
  /** The shape the Shape tool draws; its icon and name follow it. */
  shapeKind: ShapeKind;
  colors: {
    foreground: string;
    background: string;
    onForeground: (hex: string) => void;
    onBackground: (hex: string) => void;
    onSwap: () => void;
    onReset: () => void;
  };
  onSelect: (tool: ToolId) => void;
  onContextMenu: (event: React.MouseEvent, tool: ToolId) => void;
  /** The window edge it sits on. */
  side?: "left" | "right";
  /** Right-click on the strip's background (not on a tool): where it docks. */
  onStripMenu?: (event: React.MouseEvent) => void;
}) => {
  // Tooltips and key badges follow the user's shortcuts.
  const keymap = useKeymap();
  return (
  <nav
    aria-label="Tools"
    data-toolbar-side={side}
    onContextMenu={(e) => {
      if ((e.target as HTMLElement).closest("button, label, input") || !onStripMenu) return;
      e.preventDefault();
      onStripMenu(e);
    }}
    // A short window scrolls the strip (wheel or drag), so the colours at its foot stay reachable.
    className={`no-scrollbar flex w-11 shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-[var(--border)] bg-[var(--surface)] py-2 ${
      side === "left" ? "border-r" : "border-l"
    }`}
  >
    {GROUPS.map((group, i) => (
      <div key={i} className="flex shrink-0 flex-col items-center gap-0.5">
        {i > 0 && <span aria-hidden="true" className="my-1 h-px w-6 bg-[var(--border)]" />}
        {group.map((slot) => {
          const family = familyOf(slot);
          // A family slot shows its active member, or the one used last.
          const id: ToolId = family ? (family.tools.includes(tool) ? tool : familyTools[family.id] ?? slot) : slot;
          const def = TOOLS.find((t) => t.id === id);
          if (!def) return null;
          const active = tool === id;
          const isShape = id === "shape";
          const label = isShape ? shapeDef(shapeKind).label : def.label;
          const hasMore = isShape || !!family;
          return (
            <button
              key={slot}
              type="button"
              title={(() => {
                const key = toolShortcut(id, keymap);
                const own = key ? ` (${key})` : "";
                if (isShape) {
                  const next = shortcutLabel("tool.nextShape", keymap);
                  return `${label} tool${own} · right-click${next ? ` or ${next}` : ""} for more shapes`;
                }
                if (family) {
                  const cycle = shortcutLabel(`toolCycle.${family.id}`, keymap);
                  return `${def.label} tool${own} · right-click${cycle ? ` or ${cycle}` : ""} for the other ${family.label.toLowerCase()}`;
                }
                return `${def.label} tool${own}`;
              })()}
              aria-label={isShape ? "Shape tool" : `${def.label} tool`}
              aria-keyshortcuts={ariaShortcuts(toolActionId(id), keymap)}
              aria-pressed={active}
              onClick={() => onSelect(id)}
              onContextMenu={(e) => {
                e.preventDefault();
                onContextMenu(e, id);
              }}
              className={`relative flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors ${
                active
                  ? "bg-[var(--accent)] text-[var(--accent-text)]"
                  : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
              }`}
            >
              <Icon name={isShape ? SHAPE_ICONS[shapeKind] : TOOL_ICONS[id]} />
              {hasMore && (
                // The small corner triangle marks a tool with more options.
                <span
                  aria-hidden="true"
                  className="absolute bottom-[2px] left-[2px] h-0 w-0 border-l-[4px] border-t-[4px] border-l-transparent border-t-current opacity-60"
                  style={{ transform: "rotate(180deg)" }}
                />
              )}
              <span
                aria-hidden="true"
                className={`absolute bottom-[1px] right-[2px] text-[8px] font-semibold leading-none ${
                  active ? "text-[var(--accent-text)] opacity-80" : "text-[var(--text-faint)]"
                }`}
              >
                {toolShortcut(id, keymap)}
              </span>
            </button>
          );
        })}
      </div>
    ))}

    {/* Foreground / background colours, as in Photoshop: X swaps, D resets. */}
    <div className="mt-auto flex shrink-0 flex-col items-center gap-1 pb-1 pt-3">
      <div className="relative h-9 w-9">
        <label
          title="Background colour"
          className="absolute bottom-0 right-0 h-5 w-5 cursor-pointer rounded-[3px] border border-[var(--border-strong)] shadow"
          style={{ background: colors.background }}
        >
          <input
            type="color"
            aria-label="Background colour"
            className="sr-only"
            value={colors.background}
            onChange={(e) => colors.onBackground(e.target.value)}
          />
        </label>
        <label
          title="Foreground (brush) colour"
          className="absolute left-0 top-0 h-5 w-5 cursor-pointer rounded-[3px] border border-[var(--border-strong)] shadow"
          style={{ background: colors.foreground }}
        >
          <input
            type="color"
            aria-label="Foreground colour"
            className="sr-only"
            value={colors.foreground}
            onChange={(e) => colors.onForeground(e.target.value)}
          />
        </label>
      </div>
      <div className="flex gap-0.5">
        <button
          type="button"
          title="Swap colours (X)"
          aria-label="Swap colours"
          onClick={colors.onSwap}
          className="flex h-4 w-4 items-center justify-center rounded text-[var(--text-faint)] hover:text-[var(--text)]"
        >
          <Icon name="swap" size={11} />
        </button>
        <button
          type="button"
          title="Default colours (D)"
          aria-label="Default colours"
          onClick={colors.onReset}
          className="flex h-4 w-4 items-center justify-center rounded text-[9px] font-bold text-[var(--text-faint)] hover:text-[var(--text)]"
        >
          ◩
        </button>
      </div>
    </div>
  </nav>
  );
};

export default Toolbar;
