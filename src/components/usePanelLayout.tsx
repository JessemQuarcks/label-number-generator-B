import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Box, DockSide, PanelDrop, PanelGeometry, PanelId, PanelPrefs, WorkspacePrefs } from "../lib/workspace";
import { FLOAT_MAX_WIDTH, FLOAT_MIN_WIDTH, PANEL_TITLES, collapseDock, compactLayout, compactSides, expandDock, panelDropAt, placePanel, snapFloat } from "../lib/workspace";
import { Dock, FloatingPanel, PanelHeader } from "./Dock";
import type { PanelChrome } from "./Dock";
import { Icon } from "./icons";
import type { IconName } from "./icons";
import type { MenuEntry } from "./Menu";

const PANEL_ICONS: Record<PanelId, IconName> = {
  layers: "layers",
  properties: "sliders",
  brush: "brush",
  fonts: "text",
  print: "printer",
  ai: "sparkle",
  paths: "paths",
  history: "history",
};

const boxOf = (el: Element): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
};

/** The docks, strips and canvas as they are on screen right now. */
const measure = (): PanelGeometry => {
  const main = document.querySelector("[data-panel-area]");
  const area = main ? boxOf(main) : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  const geo: PanelGeometry = { area, docks: {}, strips: {} };
  for (const side of ["left", "right"] as const) {
    for (const [kind, attr, item] of [
      ["docks", "data-dock", "data-dock-panel"],
      ["strips", "data-icon-strip", "data-strip-panel"],
    ] as const) {
      const el = document.querySelector(`[${attr}="${side}"]`);
      if (!el) continue;
      const box = boxOf(el);
      geo[kind][side] = {
        box,
        panels: Array.from(el.querySelectorAll(`[${item}]`)).map((p) => ({ id: p.getAttribute(item) as PanelId, box: boxOf(p) })),
      };
      area.left = Math.min(area.left, box.left);
      area.right = Math.max(area.right, box.right);
    }
  }
  return geo;
};

interface PanelDrag {
  id: PanelId;
  x: number;
  y: number;
  width: number;
  drop: PanelDrop | null;
  line: Box | null;
}

/**
 * Dragging a panel by its title bar. Nothing moves until the pointer has
 * travelled a few px, so a plain click on the title still folds the panel.
 */
const usePanelDrag = (ws: WorkspacePrefs, commit: (id: PanelId, drop: PanelDrop) => void) => {
  const [drag, setDrag] = useState<PanelDrag | null>(null);
  const latest = useRef<PanelDrag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const begin = useCallback(
    (id: PanelId, event: React.PointerEvent, from?: HTMLElement | null) => {
      if (event.button !== 0) return;
      stop.current?.();
      const prefs = ws.panels[id];
      const rect = from?.getBoundingClientRect();
      // A docked panel lifts off at the width it had; an icon opens at its floating width.
      const width = Math.min(Math.max(rect && rect.width >= FLOAT_MIN_WIDTH ? rect.width : prefs.float.width, FLOAT_MIN_WIDTH), FLOAT_MAX_WIDTH);
      const offX = Math.min(Math.max(rect && rect.width >= FLOAT_MIN_WIDTH ? event.clientX - rect.left : width / 2, 12), width - 12);
      const offY = rect && rect.width >= FLOAT_MIN_WIDTH ? Math.min(Math.max(event.clientY - rect.top, 4), 28) : 16;
      const start = { x: event.clientX, y: event.clientY };
      let active = false;

      const move = (e: PointerEvent) => {
        if (!active) {
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return;
          active = true;
          document.body.classList.add("panel-dragging");
        }
        let x = e.clientX - offX;
        let y = Math.max(0, e.clientY - offY);
        const geo = measure();
        const hit = panelDropAt(e.clientX, e.clientY, geo, id);
        if (!hit) {
          // Floating: cling to the editor's edges and to other floating panels.
          const self = document.querySelector(`[data-floating-panel="${id}"]`);
          const height = self ? self.getBoundingClientRect().height : 32;
          const others = Array.from(document.querySelectorAll("[data-floating-panel]"))
            .filter((el) => el !== self)
            .map(boxOf);
          const snapped = snapFloat({ left: x, top: y, right: x + width, bottom: y + height }, others, geo.area);
          x = snapped.x;
          y = Math.max(0, snapped.y);
        }
        latest.current = { id, x, y, width, drop: hit?.drop ?? null, line: hit?.line ?? null };
        setDrag(latest.current);
      };
      const finish = (apply: boolean) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
        document.body.classList.remove("panel-dragging");
        stop.current = null;
        const d = latest.current;
        latest.current = null;
        setDrag(null);
        if (!active) return;
        // The release that ends a drag must not also fold the panel it landed on.
        const swallow = (e: MouseEvent) => {
          e.stopPropagation();
          e.preventDefault();
        };
        window.addEventListener("click", swallow, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", swallow, true), 0);
        if (apply && d) commit(id, d.drop ?? { kind: "float", x: d.x, y: d.y, width: d.width });
      };
      const up = () => finish(true);
      const cancel = () => finish(false);
      const key = (e: KeyboardEvent) => {
        if (e.key !== "Escape" || !active) return;
        e.stopPropagation();
        finish(false);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
      stop.current = () => finish(false);
    },
    [ws.panels, commit]
  );

  return { drag, begin };
};

/** The window's width, kept up to date. */
export const useWindowWidth = (): number => {
  const [width, setWidth] = useState(() => (typeof window === "undefined" ? 1440 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
};

export interface PanelLayoutActions {
  /** Replace the workspace prefs (layout changes that touch several panels at once). */
  update: (patch: (p: WorkspacePrefs) => Partial<WorkspacePrefs>) => void;
  patchPanel: (id: PanelId, patch: Partial<PanelPrefs>) => void;
  movePanel: (id: PanelId, direction: -1 | 1) => void;
  dropPanel: (id: PanelId, drop: PanelDrop) => void;
}

/**
 * Lays the panels out: the two dock columns with their icon strips (to go
 * either side of the canvas) and the floating panels (to go over everything).
 */
export const usePanelLayout = (
  stored: WorkspacePrefs,
  body: (id: PanelId) => PanelChrome,
  { update, patchPanel, movePanel, dropPanel }: PanelLayoutActions
): { left: ReactNode; right: ReactNode; floating: ReactNode; compact: DockSide[] } => {
  const { drag, begin } = usePanelDrag(stored, dropPanel);
  /** Floating panels, back to front. */
  const [stack, setStack] = useState<PanelId[]>([]);
  const windowWidth = useWindowWidth();

  // While a panel is dragged it is drawn floating under the pointer.
  const placed = drag ? placePanel(stored, drag.id, { kind: "float", x: drag.x, y: drag.y, width: drag.width }) : stored;
  // A window too narrow for its docks shows them as icons; the stored layout is untouched.
  const compact = compactSides(placed, windowWidth);
  const ws = compactLayout(placed, compact);

  // A panel flown out of a folded dock is docked again once there is room: forget the flyout.
  const staleFlyout = !!stored.flyout && stored.panels[stored.flyout].placement !== "icon" && !compact.includes(stored.panels[stored.flyout].dock);
  useEffect(() => {
    if (staleFlyout) update(() => ({ flyout: null }));
  }, [staleFlyout, update]);

  if (ws.focusMode) return { left: null, right: null, floating: null, compact };

  const shown = (placement: PanelPrefs["placement"], side?: DockSide) =>
    ws.panelOrder.filter((id) => {
      const p = ws.panels[id];
      return p.visible && p.placement === placement && (!side || p.dock === side);
    });

  const menuFor = (id: PanelId, where: "dock" | "float" | "flyout", siblings: PanelId[]): MenuEntry[] => {
    const p = ws.panels[id];
    const at = siblings.indexOf(id);
    const dockOn = (side: DockSide): MenuEntry => ({
      label: `Dock on the ${side}`,
      onSelect: () => dropPanel(id, { kind: "dock", side }),
    });
    return [
      ...(where === "flyout" ? [] : [{ label: p.collapsed ? "Expand" : "Collapse", onSelect: () => patchPanel(id, { collapsed: !p.collapsed }) }]),
      ...(where === "dock"
        ? [
            { label: "Move up", onSelect: () => movePanel(id, -1), disabled: at <= 0 },
            { label: "Move down", onSelect: () => movePanel(id, 1), disabled: at === siblings.length - 1 },
            dockOn(p.dock === "left" ? "right" : "left"),
          ]
        : [dockOn("left"), dockOn("right")]),
      ...(where === "float" ? [] : [{ label: "Float", onSelect: () => dropPanel(id, { kind: "float", x: p.float.x, y: p.float.y }) }]),
      ...(where === "flyout" ? [] : [{ label: "Collapse to icon", onSelect: () => dropPanel(id, { kind: "icon", side: p.dock }) }]),
      { kind: "separator" },
      { label: "Close panel", onSelect: () => patchPanel(id, { visible: false }) },
    ];
  };

  const renderSide = (side: DockSide): ReactNode => {
    const docked = shown("dock", side);
    const icons = shown("icon", side);
    const flyout = ws.flyout && icons.includes(ws.flyout) ? ws.flyout : null;

    const dock = docked.length > 0 && (
      <Dock
        key="dock"
        side={side}
        width={ws.dockWidth[side]}
        onResize={(width) => update((p) => ({ dockWidth: { ...p.dockWidth, [side]: width } }))}
        onCollapse={() => update((p) => collapseDock(p, side))}
      >
        {docked.map((id) => {
          const panel = body(id);
          const title = PANEL_TITLES[id];
          return (
            <section
              key={id}
              aria-label={`${title} panel`}
              data-panel={id}
              data-dock-panel={id}
              // shrink-0: panels keep their natural height and the dock scrolls,
              // rather than squashing one panel on top of the next.
              className="flex shrink-0 flex-col border-b border-[var(--border)]"
            >
              <PanelHeader
                panel={panel}
                expanded={!panel.collapsed}
                toggleLabel={`${panel.collapsed ? "Expand" : "Collapse"} ${title} panel`}
                onToggle={() => patchPanel(id, { collapsed: !panel.collapsed })}
                menu={menuFor(id, "dock", docked)}
                menuAlign={side}
                onClose={() => patchPanel(id, { visible: false })}
                onGrab={(e, el) => begin(id, e, el)}
              />
              {!panel.collapsed && <div className="flex flex-col">{panel.content}</div>}
            </section>
          );
        })}
      </Dock>
    );

    const strip = icons.length > 0 && (
      <div key="strip" className="relative flex shrink-0">
        <div
          role="toolbar"
          aria-label={`${side === "left" ? "Left" : "Right"} panel icons`}
          aria-orientation="vertical"
          data-icon-strip={side}
          className={`flex w-9 flex-col items-center gap-1 bg-[var(--surface)] py-1 ${side === "left" ? "border-r" : "border-l"} border-[var(--border)]`}
        >
          {compact.includes(side) ? (
            <span
              data-compact-dock={side}
              title="The window is too narrow for this dock, so its panels open from these icons. Widen the window and the dock is back. (Turn this off in Appearance & workspace.)"
              className="flex h-4 w-7 items-center justify-center text-[var(--text-faint)]"
            >
              <Icon name="chevrons" size={10} />
              <span className="sr-only">Folded to fit the window</span>
            </span>
          ) : (
            <button
              type="button"
              aria-label={`Expand ${side} panel icons into a dock`}
              title="Expand panels"
              onClick={() => update((p) => expandDock(p, side))}
              className="flex h-4 w-7 items-center justify-center rounded-[3px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            >
              <span className={side === "left" ? "" : "rotate-180"}>
                <Icon name="chevrons" size={10} />
              </span>
            </button>
          )}
          {icons.map((id) => {
            const open = flyout === id;
            return (
              <button
                key={id}
                type="button"
                data-strip-panel={id}
                aria-label={`${open ? "Hide" : "Show"} ${PANEL_TITLES[id]} panel`}
                aria-pressed={open}
                title={`${PANEL_TITLES[id]} · click to ${open ? "hide" : "show"} · drag out to float or dock`}
                onClick={() => update(() => ({ flyout: open ? null : id }))}
                onPointerDown={(e) => begin(id, e, null)}
                className={`flex h-7 w-7 items-center justify-center rounded-[5px] transition-colors ${
                  open
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
                }`}
              >
                <Icon name={PANEL_ICONS[id]} size={15} />
              </button>
            );
          })}
        </div>
        {flyout &&
          (() => {
            const panel = { ...body(flyout), collapsed: false };
            const title = PANEL_TITLES[flyout];
            return (
              <section
                aria-label={`${title} panel`}
                data-panel={flyout}
                className={`absolute top-1 z-30 flex max-h-[calc(100%-8px)] flex-col rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl ${
                  side === "left" ? "left-full ml-1" : "right-full mr-1"
                }`}
                style={{ width: ws.dockWidth[side] }}
              >
                <PanelHeader
                  panel={panel}
                  expanded
                  rounded
                  toggleLabel={`Hide ${title} panel`}
                  onToggle={() => update(() => ({ flyout: null }))}
                  menu={menuFor(flyout, "flyout", icons)}
                  menuAlign={side}
                  onClose={() => patchPanel(flyout, { visible: false })}
                  onGrab={(e, el) => begin(flyout, e, el)}
                />
                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto rounded-b-[var(--radius)]">{panel.content}</div>
              </section>
            );
          })()}
      </div>
    );

    // Icons sit between their dock and the canvas, as Photoshop's do.
    return side === "left" ? [dock, strip] : [strip, dock];
  };

  const floats = shown("float");
  const ordered = [...floats].sort((a, b) => stack.indexOf(a) - stack.indexOf(b));
  const floating = (
    <>
      {floats.map((id) => {
        const panel = body(id);
        const p = ws.panels[id];
        const title = PANEL_TITLES[id];
        return (
          <FloatingPanel
            key={id}
            panel={panel}
            prefs={p}
            z={30 + ordered.indexOf(id)}
            dragging={drag?.id === id}
            onFront={() => setStack((s) => (s.at(-1) === id ? s : [...s.filter((x) => x !== id), id]))}
            onResize={(width, height) => patchPanel(id, { float: { ...p.float, width, height } })}
            header={
              <PanelHeader
                panel={panel}
                expanded={!panel.collapsed}
                rounded
                toggleLabel={`${panel.collapsed ? "Expand" : "Collapse"} ${title} panel`}
                onToggle={() => patchPanel(id, { collapsed: !panel.collapsed })}
                menu={menuFor(id, "float", floats)}
                menuAlign={p.float.x + p.float.width / 2 > window.innerWidth / 2 ? "right" : "left"}
                onClose={() => patchPanel(id, { visible: false })}
                onGrab={(e, el) => begin(id, e, el)}
              />
            }
          />
        );
      })}
      {drag?.line && (
        <div
          aria-hidden="true"
          className="panel-drop-line"
          style={{
            left: drag.line.left,
            top: drag.line.top,
            width: Math.max(drag.line.right - drag.line.left, 2),
            height: Math.max(drag.line.bottom - drag.line.top, 2),
          }}
        />
      )}
    </>
  );

  return { left: renderSide("left"), right: renderSide("right"), floating, compact };
};
