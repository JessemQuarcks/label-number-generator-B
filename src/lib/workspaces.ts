/**
 * Named workspaces: panel arrangements to switch between, as Photoshop's
 * Window ▸ Workspace does. A workspace remembers which panels are open, where
 * each one is (docked, as an icon, floating), which are stacked as tabs, how
 * wide the docks are and which bars show. It never touches tool settings,
 * preferences or designs.
 *
 * A few are built in (the presets); the user saves their own. The arrangement
 * on screen is always remembered between sessions, whether it was saved
 * under a name or not, so the editor reopens exactly as it was left.
 */
import { useCallback, useMemo } from "react";
import type { DockSide, PanelId, PanelLayout, PanelPrefs, SavedWorkspace, WorkspacePrefs } from "./workspace";
import {
  DEFAULT_WORKSPACE_ID,
  MAX_WORKSPACES,
  PANEL_IDS,
  WORKSPACE_NAME_MAX,
  defaultWorkspace,
  groupOf,
  activeTab,
  layoutOf,
  normalizeLayout,
  resolveGroups,
} from "./workspace";

export interface WorkspacePreset {
  id: string;
  name: string;
  /** What it is laid out for, for the menu's tooltip. */
  description: string;
  layout: () => PanelLayout;
}

/** A dock column's contents, top to bottom: a panel alone, or several stacked as tabs (the first in front). */
type Unit = PanelId | PanelId[];

interface PresetSpec {
  left?: Unit[];
  right?: Unit[];
  /** Panels tucked away as icons beside each dock. */
  icons?: Partial<Record<DockSide, PanelId[]>>;
  /** Panels shown folded to their title bars. */
  folded?: PanelId[];
  dockWidth?: Partial<Record<DockSide, number>>;
}

/**
 * A preset from a short description. Panels it doesn't name are closed —
 * they open in the right dock when asked for (Window menu, a tool that needs
 * one) — so each preset shows only what its kind of work uses.
 */
const fromSpec = (spec: PresetSpec): PanelLayout => {
  const base = layoutOf(defaultWorkspace());
  const panels = { ...base.panels };
  const order: PanelId[] = [];
  const activeTabs: Record<string, PanelId> = {};
  const put = (id: PanelId, patch: Partial<PanelPrefs>) => {
    panels[id] = { ...panels[id], visible: true, collapsed: !!spec.folded?.includes(id), group: null, ...patch };
    order.push(id);
  };
  for (const side of ["left", "right"] as const) {
    for (const unit of spec[side] ?? []) {
      const ids = Array.isArray(unit) ? unit : [unit];
      const group = ids.length > 1 ? `tabs-${ids[0]}` : null;
      // A tab group folds as one: by its front tab.
      const folded = !!spec.folded?.includes(ids[0]);
      for (const id of ids) put(id, { placement: "dock", dock: side, group, collapsed: folded });
      if (group) activeTabs[group] = ids[0];
    }
    for (const id of spec.icons?.[side] ?? []) put(id, { placement: "icon", dock: side });
  }
  for (const id of PANEL_IDS) {
    if (order.includes(id)) continue;
    panels[id] = { ...panels[id], visible: false, collapsed: false, placement: "dock", dock: "right", group: null };
    order.push(id);
  }
  return normalizeLayout(
    {
      ...base,
      panels,
      panelOrder: order,
      activeTabs,
      dockWidth: { ...base.dockWidth, ...spec.dockWidth },
    },
    base
  );
};

export const WORKSPACE_PRESETS: WorkspacePreset[] = [
  {
    id: DEFAULT_WORKSPACE_ID,
    name: "Essentials",
    description: "Every everyday panel: layers on the left, properties, navigator and the print run on the right.",
    layout: () => layoutOf(defaultWorkspace()),
  },
  {
    id: "retouching",
    name: "Retouching",
    description: "A wide canvas for brushes, healing and filters: one dock on the right with the navigator, layers and history, and the brush settings.",
    layout: () =>
      fromSpec({
        right: ["navigator", ["layers", "paths", "history"], ["brush", "properties"]],
        icons: { right: ["ai"] },
        dockWidth: { right: 320 },
      }),
  },
  {
    id: "layout",
    name: "Layout",
    description: "Arranging a label: layers and paths on the left; properties, type and the print run on the right.",
    layout: () =>
      fromSpec({
        left: [["layers", "paths"]],
        right: ["properties", ["character", "fonts"], "print"],
        icons: { right: ["navigator", "history"] },
      }),
  },
  {
    id: "typography",
    name: "Typography",
    description: "Setting type: the Character panel and fonts up front, with layers and properties.",
    layout: () =>
      fromSpec({
        left: ["layers"],
        right: [["character", "fonts"], "properties"],
        icons: { right: ["history", "navigator"] },
        dockWidth: { right: 320 },
      }),
  },
];

export const presetById = (id: string) => WORKSPACE_PRESETS.find((w) => w.id === id) ?? null;

/** Every workspace to pick from: the presets, then the saved ones. */
export const allWorkspaces = (prefs: Pick<WorkspacePrefs, "workspaces">): { id: string; name: string; preset: boolean; description?: string }[] => [
  ...WORKSPACE_PRESETS.map((w) => ({ id: w.id, name: w.name, preset: true, description: w.description })),
  ...prefs.workspaces.map((w) => ({ id: w.id, name: w.name, preset: false })),
];

/** A workspace's arrangement, or null if there is no such workspace. */
export const workspaceLayout = (prefs: Pick<WorkspacePrefs, "workspaces">, id: string): PanelLayout | null => {
  const preset = presetById(id);
  if (preset) return preset.layout();
  const saved = prefs.workspaces.find((w) => w.id === id);
  return saved ? normalizeLayout(saved.layout) : null;
};

/** The name of the workspace in use (a deleted one falls back to Essentials). */
export const activeWorkspaceName = (prefs: Pick<WorkspacePrefs, "workspaces" | "activeWorkspace">): string =>
  allWorkspaces(prefs).find((w) => w.id === prefs.activeWorkspace)?.name ?? WORKSPACE_PRESETS[0].name;

/**
 * Show a workspace's arrangement. Everything else in the prefs stays; a
 * flown-out panel is put away and distraction-free mode is left, so what
 * was picked is what shows.
 */
export const applyLayout = (prefs: WorkspacePrefs, layout: PanelLayout): WorkspacePrefs => ({
  ...prefs,
  ...normalizeLayout(layout),
  flyout: null,
  focusMode: false,
});

/**
 * What two arrangements look like, so "changed since it was saved" ignores
 * what can't be seen: where closed panels would go, the made-up names of tab
 * groups, the order of panels in different columns.
 */
const appearance = (layout: PanelLayout): string => {
  const r = resolveGroups(normalizeLayout(layout));
  const open = r.panelOrder.filter((id) => r.panels[id].visible);
  const panels = open.map((id) => {
    const p = r.panels[id];
    const group = groupOf(r, id).filter((m) => r.panels[m].visible);
    return [
      id,
      p.placement,
      p.dock,
      p.placement === "icon" ? false : p.collapsed,
      p.placement === "float" ? [p.float.x, p.float.y, p.float.width, p.float.height] : null,
      // Tab groups by their members, and which tab is in front.
      group.length > 1 ? [group.join(","), activeTab(r, id)] : null,
    ];
  });
  return JSON.stringify([panels, r.dockWidth, r.showToolbar, r.showOptionsBar, r.showTabs, r.showStatusBar, r.toolbarSide]);
};

/** Do two arrangements look the same on screen? */
export const sameLayout = (a: PanelLayout, b: PanelLayout): boolean => appearance(a) === appearance(b);

/** Trimmed, and short enough to show in a menu. Empty when there is nothing usable. */
export const cleanWorkspaceName = (name: string): string => name.replace(/\s+/g, " ").trim().slice(0, WORKSPACE_NAME_MAX);

/** The saved workspace already called `name` (any case), if there is one. Presets can't be overwritten. */
export const findWorkspaceByName = (prefs: Pick<WorkspacePrefs, "workspaces">, name: string) => {
  const key = cleanWorkspaceName(name).toLowerCase();
  return {
    saved: prefs.workspaces.find((w) => w.name.toLowerCase() === key) ?? null,
    preset: WORKSPACE_PRESETS.find((w) => w.name.toLowerCase() === key) ?? null,
  };
};

let idCounter = 0;
const newWorkspaceId = (taken: SavedWorkspace[]): string => {
  let id: string;
  do {
    idCounter += 1;
    id = `user:${Date.now().toString(36)}${idCounter.toString(36)}`;
  } while (taken.some((w) => w.id === id));
  return id;
};

/**
 * Save the arrangement on screen under `name`: over the saved workspace of
 * that name if there is one, else as a new one. It becomes the workspace in
 * use. Unchanged when the name is empty, a preset's, or there is no room.
 */
export const saveWorkspaceAs = (prefs: WorkspacePrefs, name: string): WorkspacePrefs => {
  const clean = cleanWorkspaceName(name);
  const { saved, preset } = findWorkspaceByName(prefs, clean);
  if (!clean || preset) return prefs;
  const layout = layoutOf(prefs);
  if (saved) {
    return { ...prefs, activeWorkspace: saved.id, workspaces: prefs.workspaces.map((w) => (w.id === saved.id ? { ...w, name: clean, layout } : w)) };
  }
  if (prefs.workspaces.length >= MAX_WORKSPACES) return prefs;
  const id = newWorkspaceId(prefs.workspaces);
  return { ...prefs, activeWorkspace: id, workspaces: [...prefs.workspaces, { id, name: clean, layout }] };
};

export const renameWorkspace = (prefs: WorkspacePrefs, id: string, name: string): WorkspacePrefs => {
  const clean = cleanWorkspaceName(name);
  const { saved, preset } = findWorkspaceByName(prefs, clean);
  if (!clean || preset || (saved && saved.id !== id)) return prefs;
  return { ...prefs, workspaces: prefs.workspaces.map((w) => (w.id === id ? { ...w, name: clean } : w)) };
};

/** Forget a saved workspace. The arrangement on screen stays as it is; if it was the one in use, Essentials is. */
export const deleteWorkspace = (prefs: WorkspacePrefs, id: string): WorkspacePrefs => ({
  ...prefs,
  workspaces: prefs.workspaces.filter((w) => w.id !== id),
  activeWorkspace: prefs.activeWorkspace === id ? DEFAULT_WORKSPACE_ID : prefs.activeWorkspace,
});

/** Switch to a workspace: its arrangement shows, and it is the one in use. */
export const switchWorkspace = (prefs: WorkspacePrefs, id: string): WorkspacePrefs => {
  const layout = workspaceLayout(prefs, id);
  return layout ? { ...applyLayout(prefs, layout), activeWorkspace: id } : prefs;
};

/** Put the workspace in use back as it was saved. */
export const resetToWorkspace = (prefs: WorkspacePrefs): WorkspacePrefs =>
  switchWorkspace(prefs, workspaceLayout(prefs, prefs.activeWorkspace) ? prefs.activeWorkspace : DEFAULT_WORKSPACE_ID);

/** Has the arrangement on screen been changed since the workspace in use was picked or saved? */
export const workspaceModified = (prefs: WorkspacePrefs): boolean => {
  const saved = workspaceLayout(prefs, prefs.activeWorkspace);
  return !!saved && !sameLayout(layoutOf(prefs), saved);
};

/** The workspace commands, for the menu bar's switcher and Window ▸ Workspace. */
export const useSavedWorkspaces = (prefs: WorkspacePrefs, update: (fn: (p: WorkspacePrefs) => Partial<WorkspacePrefs>) => void) => {
  const modified = useMemo(() => workspaceModified(prefs), [prefs]);
  const active = prefs.workspaces.find((w) => w.id === prefs.activeWorkspace) ?? presetById(prefs.activeWorkspace);
  const run = useCallback((fn: (p: WorkspacePrefs) => WorkspacePrefs) => update((p) => fn(p)), [update]);
  return {
    list: allWorkspaces(prefs),
    activeId: active ? prefs.activeWorkspace : DEFAULT_WORKSPACE_ID,
    activeName: activeWorkspaceName(prefs),
    /** The workspace in use is a saved one (so its changes can be saved over it). */
    activeIsSaved: prefs.workspaces.some((w) => w.id === prefs.activeWorkspace),
    modified,
    switchTo: (id: string) => run((p) => switchWorkspace(p, id)),
    saveAs: (name: string) => run((p) => saveWorkspaceAs(p, name)),
    /** Save the arrangement on screen over the saved workspace in use. */
    saveChanges: () =>
      run((p) => {
        const w = p.workspaces.find((x) => x.id === p.activeWorkspace);
        return w ? saveWorkspaceAs(p, w.name) : p;
      }),
    reset: () => run(resetToWorkspace),
    rename: (id: string, name: string) => run((p) => renameWorkspace(p, id, name)),
    remove: (id: string) => run((p) => deleteWorkspace(p, id)),
  };
};

export type SavedWorkspaces = ReturnType<typeof useSavedWorkspaces>;
