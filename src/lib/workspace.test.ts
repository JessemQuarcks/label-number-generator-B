import { describe, expect, it } from "vitest";
import {
  clampFloat,
  collapseDock,
  compactLayout,
  compactSides,
  defaultWorkspace,
  DOCK_MAX,
  DOCK_MIN,
  expandDock,
  MIN_CANVAS_WIDTH,
  normalizeWorkspace,
  panelDropAt,
  placePanel,
  snapFloat,
} from "./workspace";
import type { PanelGeometry } from "./workspace";

describe("workspace preferences", () => {
  it("falls back to defaults for anything missing or malformed", () => {
    expect(normalizeWorkspace(null)).toEqual(defaultWorkspace());
    expect(normalizeWorkspace("junk")).toEqual(defaultWorkspace());
  });

  it("keeps a closed panel closed and a moved panel where it was put", () => {
    const ws = normalizeWorkspace({
      panels: { layers: { visible: false, collapsed: false, dock: "right" } },
    });
    expect(ws.panels.layers).toMatchObject({ visible: false, collapsed: false, dock: "right", placement: "dock" });
    expect(ws.panels.properties).toEqual(defaultWorkspace().panels.properties);
  });

  it("clamps dock widths", () => {
    const ws = normalizeWorkspace({ dockWidth: { left: 5, right: 99999 } });
    expect(ws.dockWidth).toEqual({ left: DOCK_MIN, right: DOCK_MAX });
  });

  it("keeps every panel in the order list, even if the stored one is partial", () => {
    const ws = normalizeWorkspace({ panelOrder: ["print", "bogus"] });
    expect(ws.panelOrder[0]).toBe("print");
    expect([...ws.panelOrder].sort()).toEqual(["actions", "ai", "brush", "character", "fonts", "history", "layers", "navigator", "paths", "print", "properties"]);
  });

  it("rejects tool defaults that are not plain colours or sane sizes", () => {
    const ws = normalizeWorkspace({
      toolDefaults: { text: { color: "url(evil)", fontSize: -4 }, shape: { fill: "#123456" } },
    });
    expect(ws.toolDefaults.text.color).toBe("#000000");
    expect(ws.toolDefaults.text.fontSize).toBe(1);
    expect(ws.toolDefaults.shape.fill).toBe("#123456");
  });

  it("keeps AI settings sane: a plain URL, known capabilities, 1–4 results", () => {
    const ws = normalizeWorkspace({
      ai: {
        endpoint: "javascript:alert(1)",
        models: { inpaint: "sdxl-inpaint", bogus: "x", segment: 42 },
        count: 99,
        negativePrompt: "blurry",
      },
    });
    expect(ws.ai.endpoint).toBe("http://127.0.0.1:8765");
    expect(ws.ai.models).toEqual({ inpaint: "sdxl-inpaint" });
    expect(ws.ai.count).toBe(4);
    expect(ws.ai.negativePrompt).toBe("blurry");
    expect(normalizeWorkspace({ ai: { endpoint: "gpu-box.local:9000" } }).ai.endpoint).toBe("gpu-box.local:9000");
  });

  it("clamps selection tool options", () => {
    const ws = normalizeWorkspace({ toolDefaults: { select: { mode: "explode", tolerance: 900, feather: -2 } } });
    expect(ws.toolDefaults.select.mode).toBe("new");
    expect(ws.toolDefaults.select.tolerance).toBe(255);
    expect(ws.toolDefaults.select.feather).toBe(0);
  });
});

describe("where panels live", () => {
  it("keeps a floating panel floating across a reload, within sane bounds", () => {
    const ws = normalizeWorkspace({
      panels: { layers: { visible: true, collapsed: false, dock: "left", placement: "float", float: { x: 412.6, y: -90, width: 9000, height: 30 } } },
    });
    expect(ws.panels.layers.placement).toBe("float");
    expect(ws.panels.layers.float).toEqual({ x: 413, y: 0, width: 720, height: 120 });
    expect(normalizeWorkspace({ panels: { layers: { placement: "orbit" } } }).panels.layers.placement).toBe("dock");
  });

  it("only remembers a fly-out for a panel that is an icon", () => {
    expect(normalizeWorkspace({ flyout: "layers" }).flyout).toBeNull();
    const ws = normalizeWorkspace({ flyout: "layers", panels: { layers: { visible: true, placement: "icon" } } });
    expect(ws.flyout).toBe("layers");
  });

  it("falls back on unknown Layers panel options", () => {
    const ws = normalizeWorkspace({ layersPanel: { thumbSize: "huge", thumbContent: "document", thumbColor: "red", showBlending: false } });
    expect(ws.layersPanel).toEqual({ thumbSize: "medium", thumbContent: "document", thumbBackground: "checker", thumbColor: "#7f8a99", showBlending: false });
  });

  it("floats a panel where it is dropped and shows it", () => {
    const start = defaultWorkspace();
    start.panels.brush.visible = false;
    const ws = placePanel(start, "brush", { kind: "float", x: 300.4, y: -20, width: 250 });
    expect(ws.panels.brush).toMatchObject({ visible: true, placement: "float", float: { x: 300, y: 0, width: 250 } });
  });

  it("docks a panel on the other side, above the panel it was dropped on", () => {
    const ws = placePanel(defaultWorkspace(), "layers", { kind: "dock", side: "right", before: "print" });
    expect(ws.panels.layers).toMatchObject({ dock: "right", placement: "dock" });
    const right = ws.panelOrder.filter((id) => ws.panels[id].dock === "right");
    expect(right.indexOf("layers")).toBe(right.indexOf("print") - 1);
  });

  it("docks at the bottom of a column when dropped under its last panel", () => {
    const ws = placePanel(defaultWorkspace(), "layers", { kind: "dock", side: "right" });
    const right = ws.panelOrder.filter((id) => ws.panels[id].dock === "right" && ws.panels[id].placement === "dock");
    expect(right.at(-1)).toBe("layers");
  });

  it("collapses a dock to icons and opens it back out", () => {
    const icons = collapseDock(defaultWorkspace(), "right");
    expect(icons.panels.properties.placement).toBe("icon");
    expect(icons.panels.print.placement).toBe("icon");
    expect(icons.panels.layers.placement).toBe("dock");
    const back = expandDock({ ...icons, flyout: "properties" }, "right");
    expect(back.panels.properties.placement).toBe("dock");
    expect(back.flyout).toBeNull();
  });

  it("closes the fly-out of a panel that leaves the icon strip", () => {
    const icons = { ...collapseDock(defaultWorkspace(), "right"), flyout: "properties" as const };
    expect(placePanel(icons, "properties", { kind: "float", x: 10, y: 10 }).flyout).toBeNull();
  });
});

describe("dragging a panel", () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  const geo: PanelGeometry = {
    area: box(40, 70, 1400, 880),
    docks: {
      left: {
        box: box(40, 70, 300, 880),
        panels: [
          { id: "layers", box: box(40, 70, 300, 470) },
          { id: "fonts", box: box(40, 470, 300, 502) },
        ],
      },
    },
    strips: { right: { box: box(1364, 70, 1400, 880), panels: [{ id: "properties", box: box(1368, 90, 1396, 118) }] } },
  };

  it("stays floating over the canvas", () => {
    expect(panelDropAt(700, 400, geo, "print")).toBeNull();
  });

  it("joins a dock above the panel under the pointer, or at the bottom", () => {
    expect(panelDropAt(150, 100, geo, "print")?.drop).toEqual({ kind: "dock", side: "left", before: "layers" });
    expect(panelDropAt(150, 400, geo, "print")?.drop).toEqual({ kind: "dock", side: "left", before: "fonts" });
    expect(panelDropAt(150, 700, geo, "print")?.drop).toEqual({ kind: "dock", side: "left", before: null });
  });

  it("ignores the dragged panel's own slot when reordering inside a dock", () => {
    expect(panelDropAt(150, 100, geo, "layers")?.drop).toEqual({ kind: "dock", side: "left", before: "fonts" });
  });

  it("becomes an icon when dropped on the icon strip", () => {
    expect(panelDropAt(1380, 300, geo, "layers")?.drop).toEqual({ kind: "icon", side: "right", before: null });
    expect(panelDropAt(1380, 95, geo, "layers")?.drop).toEqual({ kind: "icon", side: "right", before: "properties" });
  });

  it("starts a dock at a bare edge of the editor", () => {
    const bare: PanelGeometry = { area: box(40, 70, 1400, 880), docks: {}, strips: {} };
    expect(panelDropAt(52, 300, bare, "layers")?.drop).toEqual({ kind: "dock", side: "left", before: null });
    expect(panelDropAt(1390, 300, bare, "layers")?.drop).toEqual({ kind: "dock", side: "right", before: null });
    expect(panelDropAt(120, 300, bare, "layers")).toBeNull();
    expect(panelDropAt(52, 20, bare, "layers")).toBeNull();
  });

  it("snaps a floating panel to the editor's edges and to other floating panels", () => {
    const bounds = box(40, 70, 1400, 880);
    expect(snapFloat(box(46, 300, 326, 600), [], bounds)).toEqual({ x: 40, y: 300 });
    expect(snapFloat(box(500, 76, 780, 400), [], bounds)).toEqual({ x: 500, y: 70 });
    // Its left edge meets the right edge of a panel beside it.
    expect(snapFloat(box(807, 300, 1087, 600), [box(500, 250, 800, 700)], bounds)).toEqual({ x: 800, y: 300 });
    // A panel far above or below does not pull it.
    expect(snapFloat(box(807, 720, 1087, 800), [box(500, 100, 800, 300)], bounds)).toEqual({ x: 807, y: 720 });
    expect(snapFloat(box(600, 300, 880, 600), [], bounds)).toEqual({ x: 600, y: 300 });
  });

  it("keeps a floating panel's title bar on screen", () => {
    const f = clampFloat({ x: 5000, y: 5000, width: 280, height: 0 }, { width: 1200, height: 800 });
    expect(f).toMatchObject({ x: 1120, y: 760 });
    expect(clampFloat({ x: -900, y: 10, width: 280, height: 0 }, { width: 1200, height: 800 }).x).toBe(-200);
  });
});

describe("layout preferences", () => {
  it("keeps the tool strip's side, the options bar's overflow and folding; drops anything else", () => {
    expect(normalizeWorkspace({ toolbarSide: "right", optionsBarOverflow: "scroll", autoCompact: false })).toMatchObject({
      toolbarSide: "right",
      optionsBarOverflow: "scroll",
      autoCompact: false,
    });
    expect(normalizeWorkspace({ toolbarSide: "top", optionsBarOverflow: "hide", autoCompact: "yes" })).toMatchObject({
      toolbarSide: "left",
      optionsBarOverflow: "wrap",
      autoCompact: true,
    });
  });

  it("never opens in distraction-free mode, so a reload always shows the menus", () => {
    expect(normalizeWorkspace({ focusMode: true }).focusMode).toBe(false);
  });
});

describe("folding docks in a narrow window", () => {
  // Defaults: tool strip 44, left dock 272, right dock 304 → 620 px beside the canvas.
  const ws = defaultWorkspace();

  it("folds nothing while the canvas keeps its minimum", () => {
    expect(compactSides(ws, 620 + MIN_CANVAS_WIDTH)).toEqual([]);
    expect(compactSides(ws, 1440)).toEqual([]);
  });

  it("folds the wider dock first, then the other", () => {
    expect(compactSides(ws, 620 + MIN_CANVAS_WIDTH - 1)).toEqual(["right"]);
    // Right folded: 44 + 272 + 36 = 352 beside the canvas.
    expect(compactSides(ws, 352 + MIN_CANVAS_WIDTH)).toEqual(["right"]);
    expect(compactSides(ws, 352 + MIN_CANVAS_WIDTH - 1)).toEqual(["right", "left"]);
    const wideLeft = { ...ws, dockWidth: { left: 400, right: 250 } };
    expect(compactSides(wideLeft, 900)).toEqual(["left"]);
  });

  it("counts only what is on screen", () => {
    const noToolbar = { ...ws, showToolbar: false };
    expect(compactSides(noToolbar, 620 + MIN_CANVAS_WIDTH - 1)).toEqual([]);
    // Nothing docked on the right: there is nothing there to fold.
    const rightIcons = collapseDock(ws, "right");
    expect(compactSides(rightIcons, 700)).toEqual(["left"]);
    expect(compactSides({ ...ws, autoCompact: false }, 400)).toEqual([]);
    expect(compactSides({ ...ws, focusMode: true }, 400)).toEqual([]);
  });

  it("draws the folded docks as icons without changing anything else", () => {
    const folded = compactLayout(ws, ["right"]);
    expect(folded.panels.properties.placement).toBe("icon");
    expect(folded.panels.layers.placement).toBe("dock");
    // Panels that were closed stay closed; the stored layout itself is untouched.
    expect(folded.panels.brush.visible).toBe(false);
    expect(ws.panels.properties.placement).toBe("dock");
    expect(compactLayout(ws, [])).toBe(ws);
  });
});
