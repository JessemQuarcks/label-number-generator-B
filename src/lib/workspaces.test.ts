import { describe, expect, it } from "vitest";
import type { PanelGeometry, PanelId, WorkspacePrefs } from "./workspace";
import {
  DEFAULT_WORKSPACE_ID,
  PANEL_IDS,
  activeTab,
  defaultWorkspace,
  groupOf,
  layoutOf,
  movePanelBy,
  normalizeWorkspace,
  panelDropAt,
  placeGroup,
  placePanel,
  resolveGroups,
  separateTab,
  tabPanel,
} from "./workspace";
import {
  WORKSPACE_PRESETS,
  deleteWorkspace,
  renameWorkspace,
  resetToWorkspace,
  sameLayout,
  saveWorkspaceAs,
  switchWorkspace,
  workspaceLayout,
  workspaceModified,
} from "./workspaces";

/** The open panels of a dock column (or icon strip), top to bottom, with tab groups as arrays. */
const column = (p: WorkspacePrefs, side: "left" | "right", placement: "dock" | "icon" = "dock") => {
  const r = resolveGroups(p);
  const out: (PanelId | PanelId[])[] = [];
  const seen = new Set<string>();
  for (const id of r.panelOrder) {
    const q = r.panels[id];
    if (!q.visible || q.placement !== placement || q.dock !== side) continue;
    const members = groupOf(r, id).filter((m) => r.panels[m].visible);
    const key = q.group ?? id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(members.length > 1 ? members : id);
  }
  return out;
};

describe("stacking panels as tabs", () => {
  it("puts a panel in another's place as a tab, in front", () => {
    const p = tabPanel(defaultWorkspace(), "properties", "layers");
    // Paths is closed by default, so the column is the new group and Fonts.
    expect(column(p, "left")).toEqual([["layers", "properties"], "fonts"]);
    expect(column(p, "right")).not.toContainEqual("properties");
    expect(activeTab(p, "layers")).toBe("properties");
    expect(p.panels.layers.group).toBe(p.panels.properties.group);
  });

  it("adds more tabs where they are dropped, and unfolds the group to show the new one", () => {
    let p = defaultWorkspace();
    p = { ...p, panels: { ...p.panels, layers: { ...p.panels.layers, collapsed: true } } };
    p = tabPanel(p, "properties", "layers");
    p = tabPanel(p, "navigator", "layers", "properties");
    expect(column(p, "left")[0]).toEqual(["layers", "navigator", "properties"]);
    expect(resolveGroups(p).panels.layers.collapsed).toBe(false);
    expect(activeTab(p, "properties")).toBe("navigator");
  });

  it("reorders a tab dropped on its own group", () => {
    let p = tabPanel(tabPanel(defaultWorkspace(), "properties", "layers"), "navigator", "layers");
    p = tabPanel(p, "navigator", "layers", "layers");
    expect(column(p, "left")[0]).toEqual(["navigator", "layers", "properties"]);
  });

  it("takes a dragged-out tab out of its group; a group of one is no group", () => {
    let p = tabPanel(defaultWorkspace(), "properties", "layers");
    p = placePanel(p, "properties", { kind: "float", x: 400, y: 200 });
    expect(p.panels.properties).toMatchObject({ placement: "float", group: null });
    expect(p.panels.layers.group).toBeNull();
    expect(p.activeTabs).toEqual({});
  });

  it("moves a whole group, tabs in order, and keeps closed tabs with it", () => {
    let p = tabPanel(tabPanel(defaultWorkspace(), "properties", "layers"), "navigator", "layers");
    p = { ...p, panels: { ...p.panels, navigator: { ...p.panels.navigator, visible: false } } };
    p = placeGroup(p, "layers", { kind: "dock", side: "right", before: "print" });
    const right = column(p, "right");
    expect(right[right.indexOf("print") - 1]).toEqual(["layers", "properties"]);
    expect(column(p, "left")).not.toContainEqual(expect.arrayContaining(["layers"]));
    // The closed tab moved too: reopened, it is back in the group, where the group is now.
    p = { ...p, panels: { ...p.panels, navigator: { ...p.panels.navigator, visible: true } } };
    expect(column(p, "right")).toContainEqual(["layers", "properties", "navigator"]);
  });

  it("floats a group as one window", () => {
    const p = placeGroup(tabPanel(defaultWorkspace(), "properties", "layers"), "layers", { kind: "float", x: 500, y: 120, width: 300 });
    const r = resolveGroups(p);
    expect(r.panels.layers.float).toEqual(r.panels.properties.float);
    expect(r.panels.properties).toMatchObject({ placement: "float", group: p.panels.layers.group });
  });

  it("merges a group dropped on another's tabs, keeping the tab that was in front", () => {
    let p = tabPanel(defaultWorkspace(), "properties", "layers"); // properties in front
    p = tabPanel(p, "history", "navigator");
    p = placeGroup(p, "layers", { kind: "tab", onto: "navigator" });
    const group = groupOf(p, "navigator");
    expect(group).toEqual(expect.arrayContaining(["navigator", "history", "layers", "properties"]));
    expect(activeTab(p, "navigator")).toBe("properties");
  });

  it("separates a tab to stand alone just below its group", () => {
    let p = tabPanel(defaultWorkspace(), "properties", "layers");
    p = separateTab(p, "properties");
    expect(column(p, "left").slice(0, 2)).toEqual(["layers", "properties"]);
    expect(p.panels.properties.group).toBeNull();
  });

  it("moves a group up and down as one, tabs together", () => {
    let p = tabPanel(defaultWorkspace(), "print", "properties");
    const before = column(p, "right");
    const at = before.findIndex((u) => Array.isArray(u) && u.includes("properties"));
    p = movePanelBy(p, "print", -1);
    const after = column(p, "right");
    expect(after[at - 1]).toEqual(["properties", "print"]);
    expect(after[at]).toEqual(before[at - 1]);
  });
});

describe("dropping on a title bar", () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  const geo: PanelGeometry = {
    area: box(0, 0, 1200, 800),
    docks: { left: { box: box(0, 0, 280, 800), panels: [{ id: "layers", box: box(0, 0, 280, 300) }] } },
    strips: {},
    headers: [
      {
        id: "layers",
        members: ["layers", "paths"],
        box: box(0, 0, 280, 32),
        tabs: [
          { id: "layers", box: box(20, 4, 90, 32) },
          { id: "paths", box: box(90, 4, 150, 32) },
        ],
      },
    ],
  };

  it("stacks a panel there as a tab, before the tab under the pointer", () => {
    expect(panelDropAt(40, 16, geo, "fonts")?.drop).toEqual({ kind: "tab", onto: "layers", before: "layers" });
    expect(panelDropAt(140, 16, geo, "fonts")?.drop).toEqual({ kind: "tab", onto: "layers", before: null });
    expect(panelDropAt(240, 16, geo, "fonts")?.drop).toEqual({ kind: "tab", onto: "layers", before: null });
  });

  it("lets a tab change places in its own group", () => {
    expect(panelDropAt(40, 16, geo, "paths")?.drop).toEqual({ kind: "tab", onto: "layers", before: "layers" });
  });

  it("doesn't stack a whole group on itself: it stays in its dock", () => {
    expect(panelDropAt(40, 16, geo, ["layers", "paths"])?.drop).toMatchObject({ kind: "dock", side: "left" });
  });

  it("joins the dock below the title bar as before", () => {
    expect(panelDropAt(40, 200, geo, "fonts")?.drop).toMatchObject({ kind: "dock", side: "left" });
  });
});

describe("stored tab groups and workspaces", () => {
  it("keeps tab groups and the tab in front across a reload", () => {
    const p = tabPanel(defaultWorkspace(), "properties", "layers");
    const back = normalizeWorkspace(JSON.parse(JSON.stringify(p)));
    expect(back.panels.layers.group).toBe(p.panels.layers.group);
    expect(activeTab(back, "layers")).toBe("properties");
  });

  it("drops broken groups: bad names, groups of one, tabs of groups that are gone", () => {
    const raw = JSON.parse(JSON.stringify(defaultWorkspace()));
    raw.panels.layers.group = "<script>";
    raw.panels.fonts.group = "solo";
    raw.activeTabs = { solo: "fonts", gone: "layers", "bad key!": "paths" };
    const back = normalizeWorkspace(raw);
    expect(back.panels.layers.group).toBeNull();
    expect(back.panels.fonts.group).toBeNull();
    expect(back.activeTabs).toEqual({});
  });

  it("keeps saved workspaces sane: only well-formed ones, named, at most 30", () => {
    const raw = JSON.parse(JSON.stringify(defaultWorkspace()));
    raw.workspaces = [
      { id: "user:a", name: "  Proofing  ", layout: layoutOf(defaultWorkspace()) },
      { id: "user:a", name: "Duplicate", layout: {} },
      { id: "not-user", name: "Wrong id", layout: {} },
      { id: "user:b", name: "", layout: {} },
      { id: "user:c", name: "x".repeat(200), layout: "garbage" },
      ...Array.from({ length: 40 }, (_, i) => ({ id: `user:n${i}`, name: `N${i}`, layout: {} })),
    ];
    raw.activeWorkspace = "javascript:alert(1)";
    const back = normalizeWorkspace(raw);
    expect(back.workspaces[0]).toMatchObject({ id: "user:a", name: "Proofing" });
    expect(back.workspaces.map((w) => w.id)).not.toContain("not-user");
    expect(back.workspaces.find((w) => w.id === "user:c")?.name).toHaveLength(40);
    expect(back.workspaces).toHaveLength(30);
    expect(back.activeWorkspace).toBe(DEFAULT_WORKSPACE_ID);
  });
});

describe("workspace presets", () => {
  it.each(WORKSPACE_PRESETS.map((w) => [w.name, w] as const))("%s is a complete, valid arrangement", (_, preset) => {
    const layout = preset.layout();
    expect(Object.keys(layout.panels).sort()).toEqual([...PANEL_IDS].sort());
    expect([...layout.panelOrder].sort()).toEqual([...PANEL_IDS].sort());
    // Reading it back changes nothing.
    expect(normalizeWorkspace({ ...defaultWorkspace(), ...layout }).panels).toEqual(layout.panels);
    expect(PANEL_IDS.some((id) => layout.panels[id].visible)).toBe(true);
  });

  it("Essentials is the editor's own default", () => {
    expect(sameLayout(workspaceLayout(defaultWorkspace(), DEFAULT_WORKSPACE_ID)!, layoutOf(defaultWorkspace()))).toBe(true);
    expect(workspaceModified(defaultWorkspace())).toBe(false);
  });

  it("Retouching gives the canvas the whole left side and stacks layers, paths and history", () => {
    const p = switchWorkspace(defaultWorkspace(), "retouching");
    expect(column(p, "left")).toEqual([]);
    expect(column(p, "right")).toEqual(["navigator", ["layers", "paths", "history"], ["brush", "properties"]]);
    expect(column(p, "right", "icon")).toEqual(["ai"]);
    expect(p.panels.print.visible).toBe(false);
    expect(activeTab(p, "paths")).toBe("layers");
  });

  it("Layout stacks the type panels together", () => {
    const p = switchWorkspace(defaultWorkspace(), "layout");
    expect(column(p, "left")).toEqual([["layers", "paths"]]);
    expect(column(p, "right")).toEqual(["properties", ["character", "fonts"], "print"]);
  });
});

describe("switching and saving workspaces", () => {
  it("switches the panels and nothing else", () => {
    const start = { ...defaultWorkspace(), canvasBackdrop: "dark" as const, flyout: null };
    start.toolDefaults = { ...start.toolDefaults, select: { ...start.toolDefaults.select, tolerance: 99 } };
    const p = switchWorkspace(start, "retouching");
    expect(p.activeWorkspace).toBe("retouching");
    expect(p.canvasBackdrop).toBe("dark");
    expect(p.toolDefaults.select.tolerance).toBe(99);
    expect(switchWorkspace(p, "no-such-workspace")).toBe(p);
  });

  it("knows when the panels have moved since, ignoring what can't be seen", () => {
    let p = switchWorkspace(defaultWorkspace(), "retouching");
    expect(workspaceModified(p)).toBe(false);
    // A closed panel's remembered place isn't on screen.
    p = { ...p, panels: { ...p.panels, print: { ...p.panels.print, dock: "left", float: { x: 9, y: 9, width: 300, height: 0 } } } };
    expect(workspaceModified(p)).toBe(false);
    p = placePanel(p, "navigator", { kind: "float", x: 300, y: 300 });
    expect(workspaceModified(p)).toBe(true);
    p = resetToWorkspace(p);
    expect(workspaceModified(p)).toBe(false);
    expect(column(p, "right")[0]).toBe("navigator");
  });

  it("saves the panels under a new name and makes it the one in use", () => {
    let p = tabPanel(defaultWorkspace(), "fonts", "layers");
    p = saveWorkspaceAs(p, "  Packaging   proofs ");
    expect(p.workspaces).toHaveLength(1);
    const saved = p.workspaces[0];
    expect(saved.name).toBe("Packaging proofs");
    expect(p.activeWorkspace).toBe(saved.id);
    expect(workspaceModified(p)).toBe(false);
    // Elsewhere and back: the arrangement returns, tabs and all.
    p = switchWorkspace(switchWorkspace(p, "retouching"), saved.id);
    expect(column(p, "left")[0]).toEqual(["layers", "fonts"]);
  });

  it("saving under a saved workspace's name (any case) replaces it; a preset's name is refused", () => {
    let p = saveWorkspaceAs(defaultWorkspace(), "Mine");
    p = placePanel(p, "layers", { kind: "dock", side: "right" });
    p = saveWorkspaceAs(p, "mine");
    expect(p.workspaces).toHaveLength(1);
    expect(p.workspaces[0].name).toBe("mine");
    expect(p.workspaces[0].layout.panels.layers.dock).toBe("right");
    expect(saveWorkspaceAs(p, "retouching")).toBe(p);
    expect(saveWorkspaceAs(p, "   ")).toBe(p);
  });

  it("stops at 30 saved workspaces", () => {
    let p = defaultWorkspace();
    for (let i = 0; i < 32; i += 1) p = saveWorkspaceAs(p, `W${i}`);
    expect(p.workspaces).toHaveLength(30);
  });

  it("renames, refusing a name in use; deleting the one in use leaves the panels as they are", () => {
    let p = saveWorkspaceAs(saveWorkspaceAs(defaultWorkspace(), "A"), "B");
    const [a, b] = p.workspaces;
    expect(renameWorkspace(p, a.id, "b")).toBe(p);
    expect(renameWorkspace(p, a.id, "Essentials")).toBe(p);
    p = renameWorkspace(p, a.id, "Alpha");
    expect(p.workspaces[0].name).toBe("Alpha");
    p = placePanel(p, "layers", { kind: "float", x: 100, y: 100 });
    const panels = p.panels;
    p = deleteWorkspace(p, b.id);
    expect(p.workspaces.map((w) => w.name)).toEqual(["Alpha"]);
    expect(p.activeWorkspace).toBe(DEFAULT_WORKSPACE_ID);
    expect(p.panels).toBe(panels);
  });
});
