import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { DockSide, PanelId, PanelPrefs } from "../lib/workspace";
import { DOCK_MAX, DOCK_MIN, FLOAT_MAX_WIDTH, FLOAT_MIN_HEIGHT, FLOAT_MIN_WIDTH, PANEL_TITLES, clampFloat } from "../lib/workspace";
import { Icon } from "./icons";
import { MenuList } from "./Menu";
import type { MenuEntry } from "./Menu";

/**
 * Panels, the way Photoshop arranges them: each one sits in a dock column
 * beside the canvas, floats free over the editor, or is tucked away as an
 * icon in a narrow strip that flies it out on a click — alone, or stacked
 * with others as tabs. Drag a panel by its title bar to move it between
 * them; closed panels come back from the Window menu. The pieces are here;
 * `usePanelLayout` puts them together.
 */

export interface PanelChrome {
  id: PanelId;
  collapsed: boolean;
  /** Extra header controls, shown only while expanded. */
  actions?: ReactNode;
  /** Optional header subtitle, e.g. the selected layer's name. */
  subtitle?: string;
  content: ReactNode;
}

/** A tab in a title bar: one of the panels stacked in a tab group. */
export interface PanelTab {
  id: PanelId;
  active: boolean;
}

const headerButton =
  "flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-faint)] opacity-60 transition hover:bg-[var(--surface-3)] hover:text-[var(--text)] hover:opacity-100 group-hover:opacity-100";

/**
 * A panel's title bar: drag it to move the panel, click the title to fold it.
 * With `tabs` it is a tab group's: each tab shows its panel when clicked and
 * moves just that panel when dragged; dragging the bar elsewhere moves them all.
 * Another panel dropped on it joins it as a tab.
 */
export const PanelHeader = ({
  panel,
  expanded,
  toggleLabel,
  onToggle,
  menu,
  menuAlign,
  onClose,
  onGrab,
  rounded,
  extra,
  tabs,
  onTab,
  onTabGrab,
  dropTarget = true,
}: {
  panel: PanelChrome;
  expanded: boolean;
  toggleLabel: string;
  onToggle: () => void;
  menu: MenuEntry[];
  menuAlign: "left" | "right";
  onClose: () => void;
  onGrab: (event: React.PointerEvent, panelEl: HTMLElement | null) => void;
  rounded?: boolean;
  extra?: ReactNode;
  /** The panels stacked here, two or more; absent for a panel on its own. */
  tabs?: PanelTab[];
  onTab?: (id: PanelId) => void;
  onTabGrab?: (id: PanelId, event: React.PointerEvent, panelEl: HTMLElement | null) => void;
  /** Can another panel be dropped here to join it as a tab? (Not a flown-out icon's.) */
  dropTarget?: boolean;
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const title = PANEL_TITLES[panel.id];
  const tabbed = !!tabs && tabs.length > 1;
  const members = tabbed ? tabs.map((t) => t.id) : [panel.id];
  return (
    <header
      className={`panel-grab group flex h-8 shrink-0 items-center gap-1 bg-[var(--surface-2)] pl-1.5 pr-1 ${rounded ? "rounded-t-[var(--radius)]" : ""}`}
      title={
        tabbed
          ? "Drag here to move these tabs together · drag a tab to move just that panel"
          : "Drag to move this panel: float it, dock it at a side, drop it on the icon strip or on another panel's title bar to stack them as tabs"
      }
      data-panel-header={dropTarget ? members[0] : undefined}
      data-panel-members={dropTarget ? members.join(",") : undefined}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("[data-no-grab]")) return;
        onGrab(e, (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-panel]"));
      }}
    >
      {tabbed ? (
        <>
          {/* Tabs can fill the whole bar: this always moves the group, whatever is left to grab. */}
          <span
            data-group-grip
            aria-hidden="true"
            title="Drag to move these tabs together"
            className="flex h-6 w-3 shrink-0 items-center justify-center text-[var(--text-faint)] opacity-70 hover:text-[var(--text)] hover:opacity-100"
          >
            <Icon name="grip" size={12} />
          </span>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={toggleLabel}
            className="flex h-6 w-4 shrink-0 cursor-[inherit] items-center justify-center text-[var(--text-faint)]"
          >
            <span aria-hidden="true" className={`transition-transform ${expanded ? "rotate-90" : ""}`}>
              <Icon name="chevron" size={11} />
            </span>
          </button>
          <div role="tablist" aria-label="Stacked panels" className="flex min-w-0 flex-1 items-end gap-0.5 self-stretch overflow-hidden pt-1">
            {tabs.map((t) => {
              const name = PANEL_TITLES[t.id];
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  data-no-grab
                  data-tab={t.id}
                  aria-selected={t.active}
                  title={`${name} · click to show${t.active ? " or fold" : ""} · drag to move just this panel`}
                  onPointerDown={(e) => onTabGrab?.(t.id, e, (e.currentTarget as HTMLElement).closest<HTMLElement>("[data-panel]"))}
                  onClick={() => (t.active ? onToggle() : onTab?.(t.id))}
                  // The tab in front keeps its whole name; the others give up room first.
                  className={`panel-grab truncate rounded-t-[5px] px-2 pb-1 pt-0.5 text-[10.5px] font-semibold uppercase tracking-[0.07em] ${
                    t.active ? "shrink-0" : "min-w-[2.75rem] shrink"
                  } ${
                    t.active && expanded
                      ? "bg-[var(--surface)] text-[var(--text)]"
                      : "text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text-dim)]"
                  }`}
                >
                  {name}
                </button>
              );
            })}
          </div>
        </>
      ) : (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-label={toggleLabel}
          className="flex min-w-0 flex-1 cursor-[inherit] items-center gap-1.5 text-left"
        >
          <span aria-hidden="true" className={`text-[var(--text-faint)] transition-transform ${expanded ? "rotate-90" : ""}`}>
            <Icon name="chevron" size={11} />
          </span>
          <span className="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-[var(--text-dim)]">{title}</span>
          {panel.subtitle && <span className="truncate text-[11px] text-[var(--text-faint)]">· {panel.subtitle}</span>}
        </button>
      )}
      {expanded && panel.actions && <span data-no-grab>{panel.actions}</span>}
      <div className="relative" data-no-grab>
        <button
          type="button"
          aria-label={`Options for ${title} panel`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title="Panel options"
          onClick={() => setMenuOpen((o) => !o)}
          className={headerButton}
        >
          <Icon name="more" size={14} />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setMenuOpen(false)} />
            <div className={`absolute top-full z-50 mt-1 ${menuAlign === "right" ? "right-0" : "left-0"}`}>
              <MenuList label={`${title} panel options`} onClose={() => setMenuOpen(false)} items={menu} />
            </div>
          </>
        )}
      </div>
      {extra}
      <button
        type="button"
        data-no-grab
        aria-label={`Close ${title} panel`}
        title="Close panel (reopen from Window)"
        onClick={onClose}
        className={headerButton}
      >
        <Icon name="close" size={12} />
      </button>
    </header>
  );
};

/** A panel floating over the editor: drag the title bar to move it, the corner to resize. */
export const FloatingPanel = ({
  panel,
  prefs,
  z,
  dragging,
  header,
  onFront,
  onResize,
}: {
  panel: PanelChrome;
  prefs: PanelPrefs;
  z: number;
  dragging: boolean;
  header: ReactNode;
  onFront: () => void;
  onResize: (width: number, height: number) => void;
}) => {
  const [viewport, setViewport] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const onResizeWindow = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResizeWindow);
    return () => window.removeEventListener("resize", onResizeWindow);
  }, []);

  // While it is being dragged it follows the pointer exactly; at rest it is kept on screen.
  const rect = dragging ? prefs.float : clampFloat(prefs.float, viewport);
  const width = size?.width ?? rect.width;
  const height = size?.height ?? rect.height;
  const title = PANEL_TITLES[panel.id];

  const startResize = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const box = ref.current?.getBoundingClientRect();
    const from = { x: event.clientX, y: event.clientY, width: box?.width ?? width, height: box?.height ?? FLOAT_MIN_HEIGHT };
    let next = { width: from.width, height: from.height };
    const move = (e: PointerEvent) => {
      next = {
        width: Math.round(Math.min(Math.max(from.width + e.clientX - from.x, FLOAT_MIN_WIDTH), FLOAT_MAX_WIDTH)),
        height: Math.round(Math.min(Math.max(from.height + e.clientY - from.y, FLOAT_MIN_HEIGHT), window.innerHeight - rect.y - 8)),
      };
      setSize(next);
    };
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      document.body.style.cursor = "";
      setSize(null);
      onResize(next.width, next.height);
    };
    document.body.style.cursor = "nwse-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  return (
    <section
      ref={ref}
      aria-label={`${title} panel`}
      data-panel={panel.id}
      data-floating-panel={panel.id}
      onPointerDownCapture={onFront}
      className={`screen-only fixed flex flex-col rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl ${
        dragging ? "opacity-90" : ""
      }`}
      style={{
        left: rect.x,
        top: rect.y,
        width,
        zIndex: z,
        ...(panel.collapsed ? {} : height ? { height } : {}),
        maxHeight: `calc(100vh - ${rect.y}px - 8px)`,
      }}
    >
      {header}
      {!panel.collapsed && (
        <>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-b-[var(--radius)]">{panel.content}</div>
          <div
            role="separator"
            aria-label={`Resize ${title} panel`}
            title="Drag to resize · double-click to fit the contents"
            onPointerDown={startResize}
            onDoubleClick={() => onResize(width, 0)}
            className="absolute bottom-0 right-0 z-10 flex h-3.5 w-3.5 cursor-nwse-resize items-end justify-end text-[var(--text-faint)] hover:text-[var(--accent)]"
          >
            <Icon name="resize" size={12} />
          </div>
        </>
      )}
    </section>
  );
};

/**
 * A column of panels beside the canvas. Drag its inner edge to resize; it
 * disappears entirely when every panel in it is closed.
 */
export const Dock = ({
  side,
  width,
  onResize,
  onCollapse,
  children,
}: {
  side: DockSide;
  width: number;
  onResize: (width: number) => void;
  /** Tuck every panel here away as an icon. */
  onCollapse?: () => void;
  children: ReactNode;
}) => {
  const start = useRef<{ x: number; width: number } | null>(null);

  const onPointerDown = (event: React.PointerEvent) => {
    event.preventDefault();
    start.current = { x: event.clientX, width };
    const move = (e: PointerEvent) => {
      if (!start.current) return;
      const delta = (e.clientX - start.current.x) * (side === "left" ? 1 : -1);
      onResize(Math.min(Math.max(start.current.width + delta, DOCK_MIN), DOCK_MAX));
    };
    const end = () => {
      start.current = null;
      document.body.style.cursor = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
    };
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
  };

  return (
    <div className="relative flex shrink-0" style={{ width }}>
      <aside
        aria-label={`${side === "left" ? "Left" : "Right"} dock`}
        data-dock={side}
        className={`flex min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--surface)] ${
          side === "left" ? "border-r" : "border-l"
        } border-[var(--border)]`}
      >
        {onCollapse && (
          <div className={`flex h-4 shrink-0 items-center bg-[var(--surface-2)] px-0.5 ${side === "left" ? "justify-end" : "justify-start"}`}>
            <button
              type="button"
              aria-label={`Collapse ${side} dock to icons`}
              title="Collapse to icons"
              onClick={onCollapse}
              className="flex h-4 w-5 items-center justify-center rounded-[3px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            >
              <span className={side === "left" ? "rotate-180" : ""}>
                <Icon name="chevrons" size={10} />
              </span>
            </button>
          </div>
        )}
        {children}
      </aside>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${side} dock`}
        aria-valuenow={width}
        aria-valuemin={DOCK_MIN}
        aria-valuemax={DOCK_MAX}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          const grow = (e.key === "ArrowRight") === (side === "left") ? 16 : -16;
          onResize(Math.min(Math.max(width + grow, DOCK_MIN), DOCK_MAX));
        }}
        title="Drag to resize"
        className={`absolute inset-y-0 z-20 w-1.5 cursor-col-resize transition-colors hover:bg-[var(--accent)] focus-visible:bg-[var(--accent)] ${
          side === "left" ? "-right-[3px]" : "-left-[3px]"
        }`}
      />
    </div>
  );
};

