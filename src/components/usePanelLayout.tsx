import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Box, DockSide, PanelDrop, PanelGeometry, PanelId, PanelPrefs, WorkspacePrefs } from "../lib/workspace";
import {
  FLOAT_MAX_WIDTH,
  FLOAT_MIN_WIDTH,
  PANEL_TITLES,
  activeTab,
  collapseDock,
  compactLayout,
  compactSides,
  expandDock,
  groupKey,
  groupOf,
  panelDropAt,
  patchGroup,
  placeGroup,
  placePanel,
  resolveGroups,
  separateTab,
  snapFloat,
} from "../lib/workspace";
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
  character: "character",
  navigator: "navigator",
  actions: "actions",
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
  // Title bars another panel can be dropped on, to stack with it as a tab.
  geo.headers = Array.from(document.querySelectorAll("[data-panel-header]")).map((el) => ({
    id: el.getAttribute("data-panel-header") as PanelId,
    members: (el.getAttribute("data-panel-members") ?? "").split(",").filter(Boolean) as PanelId[],
    box: boxOf(el),
    tabs: Array.from(el.querySelectorAll("[data-tab]")).map((t) => ({ id: t.getAttribute("data-tab") as PanelId, box: boxOf(t) })),
  }));
  return geo;
};

interface PanelDrag {
  id: PanelId;
  /** The whole tab group is moving (dragged by its title bar), not just this panel (dragged by its tab). */
  group: boolean;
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
const usePanelDrag = (ws: WorkspacePrefs, commit: (id: PanelId, drop: PanelDrop, group: boolean) => void) => {
  const [drag, setDrag] = useState<PanelDrag | null>(null);
  const latest = useRef<PanelDrag | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  const begin = useCallback(
    (id: PanelId, event: React.PointerEvent, from?: HTMLElement | null, group = false) => {
      if (event.button !== 0) return;
      const moving = group ? groupOf(ws, id) : [id];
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
        const hit = panelDropAt(e.clientX, e.clientY, geo, moving);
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
        latest.current = { id, group, x, y, width, drop: hit?.drop ?? null, line: hit?.line ?? null };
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
        if (apply && d) commit(id, d.drop ?? { kind: "float", x: d.x, y: d.y, width: d.width }, group);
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
    [ws, commit]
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
  /** Move a panel's whole tab group. */
  dropGroup: (id: PanelId, drop: PanelDrop) => void;
}

/** Panels drawn as one: a tab group (or a panel alone), with the tab in front. */
interface Unit {
  key: string;
  members: PanelId[];
  active: PanelId;
}

/**
 * Lays the panels out: the two dock columns with their icon strips (to go
 * either side of the canvas) and the floating panels (to go over everything).
 */
export const usePanelLayout = (
  stored: WorkspacePrefs,
  body: (id: PanelId) => PanelChrome,
  { update, patchPanel, movePanel, dropPanel, dropGroup }: PanelLayoutActions
): { left: ReactNode; right: ReactNode; floating: ReactNode; compact: DockSide[] } => {
  const commit = useCallback(
    (id: PanelId, drop: PanelDrop, group: boolean) => (group ? dropGroup(id, drop) : dropPanel(id, drop)),
    [dropGroup, dropPanel]
  );
  const { drag, begin } = usePanelDrag(stored, commit);
  /** Floating panels (by tab group), back to front. */
  const [stack, setStack] = useState<string[]>([]);
  const windowWidth = useWindowWidth();

  // While a panel (or a tab group) is dragged it is drawn floating under the pointer.
  const lifted = drag ? (drag.group ? placeGroup : placePanel)(stored, drag.id, { kind: "float", x: drag.x, y: drag.y, width: drag.width }) : stored;
  // Tab groups sit where their first open member does.
  const placed = resolveGroups(lifted);
  // A window too narrow for its docks shows them as icons; the stored layout is untouched.
  const compact = compactSides(placed, windowWidth);
  const ws = compactLayout(placed, compact);

  // A panel flown out of a folded dock is docked again once there is room: forget the flyout.
  const flown = stored.flyout ? resolveGroups(stored).panels[stored.flyout] : null;
  const staleFlyout = !!flown && flown.placement !== "icon" && !compact.includes(flown.dock);
  useEffect(() => {
    if (staleFlyout) update(() => ({ flyout: null }));
  }, [staleFlyout, update]);

  if (ws.focusMode) return { left: null, right: null, floating: null, compact };

  const shown = (placement: PanelPrefs["placement"], side?: DockSide) =>
    ws.panelOrder.filter((id) => {
      const p = ws.panels[id];
      return p.visible && p.placement === placement && (!side || p.dock === side);
    });

  /** Panels in tab groups, in the order the groups first appear. */
  const unitsOf = (ids: PanelId[]): Unit[] => {
    const out: Unit[] = [];
    for (const id of ids) {
      const key = groupKey(ws, id);
      const unit = out.find((u) => u.key === key);
      if (unit) unit.members.push(id);
      else out.push({ key, members: [id], active: id });
    }
    for (const u of out) u.active = u.members.length > 1 ? activeTab(ws, u.members[0]) : u.members[0];
    return out;
  };

  // Folding, closing a whole group and the like change every tab at once.
  const groupPatch = (id: PanelId, patch: Partial<PanelPrefs>) => update((p) => patchGroup(p, id, patch));
  const showTab = (id: PanelId) =>
    update((p) => {
      const next = patchGroup(p, id, { collapsed: false });
      return { panels: next.panels, activeTabs: { ...p.activeTabs, [groupKey(p, id)]: id } };
    });

  const menuFor = (unit: Unit, where: "dock" | "float" | "flyout", siblings: Unit[]): MenuEntry[] => {
    const id = unit.active;
    const p = ws.panels[id];
    const tabbed = unit.members.length > 1;
    const at = siblings.findIndex((u) => u.key === unit.key);
    // Moves from the menu take the whole tab group along, as a drag of its title bar does.
    const dockOn = (side: DockSide): MenuEntry => ({
      label: `Dock on the ${side}`,
      onSelect: () => dropGroup(id, { kind: "dock", side }),
    });
    return [
      ...(where === "flyout" ? [] : [{ label: p.collapsed ? "Expand" : "Collapse", onSelect: () => groupPatch(id, { collapsed: !p.collapsed }) }]),
      ...(where === "dock"
        ? [
            { label: "Move up", onSelect: () => movePanel(id, -1), disabled: at <= 0 },
            { label: "Move down", onSelect: () => movePanel(id, 1), disabled: at === siblings.length - 1 },
            dockOn(p.dock === "left" ? "right" : "left"),
          ]
        : [dockOn("left"), dockOn("right")]),
      ...(where === "float" ? [] : [{ label: "Float", onSelect: () => dropGroup(id, { kind: "float", x: p.float.x, y: p.float.y }) }]),
      ...(where === "flyout" ? [] : [{ label: "Collapse to icon", onSelect: () => dropGroup(id, { kind: "icon", side: p.dock }) }]),
      ...(tabbed ? [{ label: `Separate ${PANEL_TITLES[id]} from tabs`, onSelect: () => update((q) => separateTab(q, id)) }] : []),
      { kind: "separator" },
      { label: tabbed ? `Close ${PANEL_TITLES[id]}` : "Close panel", onSelect: () => patchPanel(id, { visible: false }) },
      ...(tabbed ? [{ label: "Close tab group", onSelect: () => groupPatch(id, { visible: false }) }] : []),
    ];
  };

  /** A tab group's (or a lone panel's) title bar. */
  const headerFor = (unit: Unit, panel: PanelChrome, where: "dock" | "float", siblings: Unit[], menuAlign: "left" | "right") => {
    const title = PANEL_TITLES[unit.active];
    return (
      <PanelHeader
        panel={panel}
        expanded={!panel.collapsed}
        rounded={where === "float"}
        toggleLabel={`${panel.collapsed ? "Expand" : "Collapse"} ${title} panel`}
        onToggle={() => groupPatch(unit.active, { collapsed: !panel.collapsed })}
        menu={menuFor(unit, where, siblings)}
        menuAlign={menuAlign}
        onClose={() => (unit.members.length > 1 ? groupPatch(unit.active, { visible: false }) : patchPanel(unit.active, { visible: false }))}
        onGrab={(e, el) => begin(unit.active, e, el, true)}
        tabs={unit.members.length > 1 ? unit.members.map((m) => ({ id: m, active: m === unit.active })) : undefined}
        onTab={showTab}
        onTabGrab={(m, e, el) => begin(m, e, el, false)}
      />
    );
  };

  /** The panel in front, folded as its group is. */
  const chromeOf = (unit: Unit): PanelChrome => ({ ...body(unit.active), collapsed: ws.panels[unit.active].collapsed });

  const renderSide = (side: DockSide): ReactNode => {
    const docked = unitsOf(shown("dock", side));
    const icons = shown("icon", side);
    const flyout = ws.flyout && icons.includes(ws.flyout) ? ws.flyout : null;

    const dock = docked.length > 0 && (
      <Dock
        key="dock"
        side={side}
        width={ws.dockWidth[side]}
        onResize={(width) => update((p) => ({ dockWidth: { ...p.dockWidth, [side]: width } }))}
        onCollapse={() => update((p) => collapseDock(resolveGroups(p), side))}
      >
        {docked.map((unit) => {
          const panel = chromeOf(unit);
          const title = PANEL_TITLES[unit.active];
          return (
            <section
              key={unit.key}
              aria-label={`${title} panel`}
              data-panel={unit.active}
              // The group's place in the column is its first member's.
              data-dock-panel={unit.members[0]}
              data-tab-group={unit.members.length > 1 ? unit.members.join(",") : undefined}
              // shrink-0: panels keep their natural height and the dock scrolls,
              // rather than squashing one panel on top of the next.
              className="flex shrink-0 flex-col border-b border-[var(--border)]"
            >
              {headerFor(unit, panel, "dock", docked, side)}
              {!panel.collapsed && (
                <div className="flex flex-col" role={unit.members.length > 1 ? "tabpanel" : undefined} aria-label={unit.members.length > 1 ? title : undefined}>
                  {panel.content}
                </div>
              )}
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
              onClick={() => update((p) => expandDock(resolveGroups(p), side))}
              className="flex h-4 w-7 items-center justify-center rounded-[3px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            >
              <span className={side === "left" ? "" : "rotate-180"}>
                <Icon name="chevrons" size={10} />
              </span>
            </button>
          )}
          {icons.map((id, i) => {
            const open = flyout === id;
            // Tabs of one group sit together; a gap marks where the next group starts.
            const newGroup = i > 0 && groupKey(ws, icons[i - 1]) !== groupKey(ws, id);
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
                className={`flex h-7 w-7 items-center justify-center rounded-[5px] transition-colors ${newGroup ? "mt-1.5" : ""} ${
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
            const unit: Unit = { key: flyout, members: [flyout], active: flyout };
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
                  dropTarget={false}
                  toggleLabel={`Hide ${title} panel`}
                  onToggle={() => update(() => ({ flyout: null }))}
                  menu={menuFor(unit, "flyout", [])}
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

  const floats = unitsOf(shown("float"));
  const ordered = [...floats].sort((a, b) => stack.indexOf(a.key) - stack.indexOf(b.key));
  const floating = (
    <>
      {floats.map((unit) => {
        const panel = chromeOf(unit);
        const p = ws.panels[unit.active];
        return (
          <FloatingPanel
            key={unit.key}
            panel={panel}
            prefs={p}
            z={30 + ordered.indexOf(unit)}
            dragging={!!drag && (drag.group ? unit.members.includes(drag.id) : unit.members.length === 1 && drag.id === unit.active)}
            onFront={() => setStack((s) => (s.at(-1) === unit.key ? s : [...s.filter((x) => x !== unit.key), unit.key]))}
            onResize={(width, height) => groupPatch(unit.active, { float: { ...p.float, width, height } })}
            header={headerFor(unit, panel, "float", floats, p.float.x + p.float.width / 2 > window.innerWidth / 2 ? "right" : "left")}
          />
        );
      })}
      {drag?.line && (
        <div
          aria-hidden="true"
          className={`panel-drop-line ${drag.drop?.kind === "tab" ? "panel-drop-tab" : ""}`}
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
