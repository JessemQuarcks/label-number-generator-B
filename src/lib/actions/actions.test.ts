import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabelDesign, LabelElement, ShapeElement, TextElement } from "../../types";
import { DEFAULT_TYPOGRAPHY } from "../defaults";
import { defaultStyle } from "../layerStyle";
import { createAdjustment } from "../adjustments";
import { captureOps } from "./capture";
import { editPatches, resolveTarget, selectionFor, transformBox } from "./apply";
import type { ActionStep, StepOp } from "./model";
import { BUILT_IN_ACTIONS, describeStep, normalizeAction, normalizeCommand, normalizeOp, playable } from "./model";
import { Recorder, toSteps } from "./recorder";
import {
  ACTIONS_KEY,
  appendSteps,
  createAction,
  deleteAction,
  deleteStep,
  getActions,
  importActions,
  moveAction,
  moveStep,
  parseActionsFile,
  renameAction,
  saveActions,
  serializeActions,
  toggleStep,
} from "./store";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const shape = (id: string, name: string, extra: Partial<ShapeElement> = {}): ShapeElement =>
  ({
    id,
    type: "shape",
    name,
    x: 10,
    y: 10,
    width: 20,
    height: 10,
    rotation: 0,
    visible: true,
    fill: "#ff0000",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    ...extra,
  }) as ShapeElement;
const text = (id: string, name: string, words: string, extra: Partial<TextElement> = {}): TextElement => ({
  id,
  type: "text",
  name,
  x: 5,
  y: 5,
  width: 40,
  height: 8,
  rotation: 0,
  visible: true,
  text: words,
  typography: { ...DEFAULT_TYPOGRAPHY },
  ...extra,
});
const design = (elements: LabelElement[], extra: Partial<LabelDesign> = {}): LabelDesign => ({
  id: "d",
  name: "Doc",
  width: 100,
  height: 50,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  elements,
  ...extra,
});
const edit = (d: LabelDesign, id: string, patch: Partial<LabelElement>): LabelDesign => ({
  ...d,
  elements: d.elements.map((e) => (e.id === id ? ({ ...e, ...patch } as LabelElement) : e)),
});
const capture = (before: LabelDesign, after: LabelDesign, selectedIds: string[] = [], pixelSelectionChanged = false) =>
  captureOps({ before, after, selectedIds, pixelSelectionChanged, label: "Edit" });

describe("capturing an edit", () => {
  const base = design([shape("a", "Box"), shape("b", "Badge", { x: 50 }), text("t", "Title", "Hello")]);

  it("writes a change to the selected layer as a change to whatever is selected", () => {
    const ops = capture(base, edit(base, "a", { opacity: 60, fill: "#00ff00" }), ["a"]);
    expect(ops).toEqual([{ op: "editLayers", target: { kind: "selected" }, layerType: "shape", patch: { set: { opacity: 60, fill: "#00ff00" }, merge: {}, remove: [] } }]);
    expect(describeStep({ id: "s", label: "x", enabled: true, ops })).toBe("The selected layer: fill colour, opacity 60%");
  });

  it("names the layer when the edit was to one that wasn't selected", () => {
    const ops = capture(base, edit(base, "b", { visible: false }), ["a"]);
    expect(ops).toEqual([{ op: "editLayers", target: { kind: "named", names: ["Badge"] }, layerType: "shape", patch: { set: { visible: false }, merge: {}, remove: [] } }]);
  });

  it("keeps only the parts of type or a layer style that changed", () => {
    const after = edit(base, "t", { typography: { ...DEFAULT_TYPOGRAPHY, color: "#123456", fontSize: 20 } });
    const [op] = capture(base, after, ["t"]);
    expect(op).toMatchObject({ op: "editLayers", patch: { merge: { typography: { set: { color: "#123456", fontSize: 20 }, remove: [] } } } });
  });

  it("writes a move and resize about the layer's centre, so it fits a layer of another size", () => {
    // Scaled up 150% from the top-left corner, and turned.
    const [op] = capture(base, edit(base, "a", { width: 30, height: 15, rotation: 15 }), ["a"]);
    expect(op).toEqual({ op: "editLayers", target: { kind: "selected" }, layerType: "shape", transform: { sx: 1.5, sy: 1.5, dx: 5, dy: 2.5, rotate: 15 } });
    const other = shape("z", "Other", { x: 0, y: 0, width: 10, height: 10 });
    expect(transformBox(other, (op as Extract<StepOp, { op: "editLayers" }>).transform!)).toEqual({ x: 2.5, y: 0, width: 15, height: 15, rotation: 15 });
  });

  it("leaves out the box a point-text layer gave itself after its words changed", () => {
    const point = design([text("t", "Title", "Hi", { textMode: "point" })]);
    const [op] = capture(point, edit(point, "t", { text: "Hello there", width: 60, x: 2 }), ["t"]);
    expect(op).toEqual({ op: "editLayers", target: { kind: "selected" }, layerType: "text", patch: { set: { text: "Hello there" }, merge: {}, remove: [] } });
  });

  it("records an added layer without its id, and an adjustment layer without a box", () => {
    const adj = { id: "n", type: "adjustment", name: "Levels", x: 0, y: 0, width: 100, height: 50, rotation: 0, visible: true, adjustment: createAdjustment("levels") } as LabelElement;
    const [op] = capture(base, { ...base, elements: [...base.elements, adj] });
    expect(op.op).toBe("addLayer");
    const el = (op as Extract<StepOp, { op: "addLayer" }>).element as Record<string, unknown>;
    expect(el).toMatchObject({ type: "adjustment", name: "Levels", adjustment: { kind: "levels" } });
    expect(el).not.toHaveProperty("id");
    expect(el).not.toHaveProperty("width");
  });

  it("deletes the selected layers, or the named ones", () => {
    expect(capture(base, { ...base, elements: base.elements.slice(1) }, ["a"])).toEqual([{ op: "deleteLayers", target: { kind: "selected" } }]);
    expect(capture(base, { ...base, elements: base.elements.slice(1) }, [])).toEqual([{ op: "deleteLayers", target: { kind: "named", names: ["Box"] } }]);
  });

  it("records the document's size and background", () => {
    expect(capture(base, { ...base, width: 120, background: "#eeeeee" })).toEqual([{ op: "setDocument", patch: { width: 120, background: "#eeeeee" } }]);
  });

  it("says what it can't replay instead of recording something wrong", () => {
    const painted = design([{ id: "r", type: "raster", name: "Paint", x: 0, y: 0, width: 10, height: 10, rotation: 0, visible: true, src: "data:image/png;base64,AAAA", pxWidth: 10, pxHeight: 10 } as LabelElement]);
    const stroke = capture(painted, edit(painted, "r", { src: "data:image/png;base64,BBBB" } as Partial<LabelElement>), ["r"]);
    expect(stroke).toEqual([{ op: "unsupported", reason: "Can’t be played back: changing pixels by hand (Edit)." }]);
    const dragged = capture(base, { ...base, elements: [base.elements[1], base.elements[0], base.elements[2]] });
    expect(dragged[0]).toMatchObject({ op: "unsupported", reason: expect.stringMatching(/dragging layers into a new order \(use Layer ▸ Arrange/) });
    expect(capture(base, base, [], true)[0]).toMatchObject({ op: "unsupported" });
    expect(capture(base, base)).toEqual([]);
  });

  it("names each layer when the selected layers changed in different ways (an align)", () => {
    const after = { ...base, elements: [shape("a", "Box", { x: 0 }), shape("b", "Badge", { x: 0 }), base.elements[2]] };
    const ops = capture(base, after, ["a", "b"]);
    expect(ops.map((o) => (o.op === "editLayers" ? o.target : null))).toEqual([
      { kind: "named", names: ["Box"] },
      { kind: "named", names: ["Badge"] },
    ]);
  });
});

describe("playing a step on another document", () => {
  const doc = design([shape("x", "Photo", { width: 40, height: 20 }), text("y", "Caption", "Hi")]);

  it("finds the selected layers, or layers by name — and says when it can't", () => {
    expect(resolveTarget(doc, ["x"], { kind: "selected" })).toEqual({ ok: true, value: ["x"] });
    expect(resolveTarget(doc, [], { kind: "selected" })).toEqual({ ok: false, error: "it needs a selected layer, and none is selected" });
    expect(resolveTarget(doc, [], { kind: "named", names: ["caption"] })).toEqual({ ok: true, value: ["y"] });
    expect(resolveTarget(doc, [], { kind: "named", names: ["Logo"] })).toEqual({ ok: false, error: "there is no layer called “Logo” in “Doc”" });
    expect(selectionFor(doc, { op: "selectLayers", layers: ["Photo"], groups: [] })).toEqual({ ok: true, value: ["x"] });
    expect(selectionFor(doc, { op: "selectLayers", all: true, layers: [], groups: [] })).toEqual({ ok: true, value: ["x", "y"] });
  });

  it("merges a partial change into what the layer has", () => {
    const op: Extract<StepOp, { op: "editLayers" }> = {
      op: "editLayers",
      target: { kind: "selected" },
      layerType: "shape",
      patch: { set: { opacity: 50 }, merge: { layerStyle: { set: { dropShadow: defaultStyle("dropShadow") }, remove: [] } }, remove: [] },
    };
    const withStyle = edit(doc, "x", { layerStyle: { colorOverlay: defaultStyle("colorOverlay") } });
    const r = editPatches(withStyle, ["x"], op);
    expect(r.ok && r.value.x).toMatchObject({ opacity: 50, layerStyle: { colorOverlay: expect.anything(), dropShadow: expect.anything() } });
  });

  it("refuses to give one kind of layer another kind's settings", () => {
    const op: StepOp = { op: "editLayers", target: { kind: "selected" }, layerType: "text", patch: { set: { text: "New" }, merge: {}, remove: [] } };
    expect(editPatches(doc, ["x"], op)).toEqual({ ok: false, error: "it changes a text layer’s settings, and “Photo” is a shape layer" });
    // Settings every layer has go anywhere.
    expect(editPatches(doc, ["x"], { ...op, patch: { set: { opacity: 30 }, merge: {}, remove: [] } }).ok).toBe(true);
  });
});

describe("the recorder", () => {
  const before = design([shape("a", "Box")]);
  const after = edit(before, "a", { opacity: 40 });
  const doc = (d: LabelDesign) => ({ designs: [d], selections: {} });

  it("keeps an item per undo step, merges a continuous edit, and turns commands into their steps", () => {
    const r = new Recorder();
    r.onRecord(1, doc(before), doc(after), "Opacity", "d", ["a"]);
    r.start();
    r.onRecord(2, doc(before), doc(edit(before, "a", { opacity: 50 })), "Opacity", "d", ["a"]);
    r.onRecord(2, doc(before), doc(after), "Opacity", "d", ["a"]);
    r.asCommand({ type: "selectAll" }, () => r.onRecord(3, doc(after), doc(after), "Select All", "d", ["a"]));
    // A command that changed nothing makes no step.
    r.asCommand({ type: "deselect" }, () => undefined);
    // A command inside another is part of it.
    r.asCommand({ type: "addMask", mask: "reveal-all" }, () => r.asCommand({ type: "deselect" }, () => r.onRecord(4, doc(after), doc(after), "Add Layer Mask", "d", ["a"])));
    const steps = toSteps(r.stop());
    expect(steps.map((s) => s.label)).toEqual(["Opacity", "Select All", "Add Layer Mask"]);
    expect(steps[0].ops).toEqual([{ op: "editLayers", target: { kind: "selected" }, layerType: "shape", patch: { set: { opacity: 40 }, merge: {}, remove: [] } }]);
    expect(steps[2].ops).toEqual([{ op: "command", command: { type: "addMask", mask: "reveal-all" } }]);
    expect(r.active).toBe(false);
  });

  it("drops what is undone, brings it back on redo, and forgets it after a new edit", () => {
    const r = new Recorder();
    r.start();
    r.onRecord(1, doc(before), doc(after), "One", "d", ["a"]);
    r.onRecord(2, doc(after), doc(edit(after, "a", { opacity: 20 })), "Two", "d", ["a"]);
    r.onRestore(1);
    expect(r.items.map((i) => (i.kind === "edit" ? i.label : "select"))).toEqual(["One"]);
    r.onRestore(2);
    expect(r.items).toHaveLength(2);
    r.onRestore(1);
    r.onRecord(3, doc(after), doc(edit(after, "a", { visible: false })), "Three", "d", ["a"]);
    r.onRestore(3);
    expect(toSteps(r.stop()).map((s) => s.label)).toEqual(["One", "Three"]);
  });

  it("keeps the last of several layer choices in a row, and leaves out one nothing came after", () => {
    const r = new Recorder();
    r.start();
    r.onSelect({ kind: "select", designId: "d", all: false, layers: ["Logo"], groups: [] });
    r.onSelect({ kind: "select", designId: "d", all: false, layers: ["Box"], groups: [] });
    r.onRecord(1, doc(before), doc(after), "Opacity", "d", ["a"]);
    r.onSelect({ kind: "select", designId: "d", all: false, layers: [], groups: [] });
    const steps = toSteps(r.stop());
    expect(steps.map((s) => s.ops[0])).toEqual([
      { op: "selectLayers", layers: ["Box"], groups: [] },
      { op: "editLayers", target: { kind: "selected" }, layerType: "shape", patch: { set: { opacity: 40 }, merge: {}, remove: [] } },
    ]);
  });

  it("marks a step it can't replay, and switches it off", () => {
    const r = new Recorder();
    r.start();
    r.onRecord(1, { designs: [before], selections: {} }, { designs: [before], selections: { d: {} as never } }, "Quick Selection", "d", []);
    const [step] = toSteps(r.stop());
    expect(step).toMatchObject({ label: "Quick Selection", enabled: false });
    expect(playable(step)).toBe(false);
  });
});

describe("reading actions back", () => {
  it("checks commands strictly", () => {
    expect(normalizeCommand({ type: "filter", settings: { kind: "gaussianBlur", radius: 99999 } })).toEqual({ type: "filter", settings: { kind: "gaussianBlur", radius: expect.any(Number) } });
    expect(normalizeCommand({ type: "filter", settings: { kind: "nope" } })).toBeNull();
    expect(normalizeCommand({ type: "launchMissiles" })).toBeNull();
    expect(normalizeCommand({ type: "selectShape", shape: "rect", rect: { x: 1, y: 2, width: 3, height: "big" }, mode: "weird" })).toEqual({
      type: "selectShape",
      shape: "rect",
      rect: { x: 1, y: 2, width: 3, height: 1 },
      mode: "new",
    });
  });

  it("makes layer data safe, and keeps a step it can't read as one that says so", () => {
    const op = normalizeOp({ op: "editLayers", target: { kind: "selected" }, layerType: "shape", patch: { set: { opacity: 500, fill: "url(javascript:x)", id: "evil", x: 4 }, merge: {}, remove: [] } });
    expect(op).toEqual({ op: "editLayers", target: { kind: "selected" }, layerType: "shape", patch: { set: { opacity: 100, fill: "#e5e7eb" }, merge: {}, remove: [] } });
    expect(normalizeOp({ op: "command", command: { type: "teleport" } })).toEqual({ op: "unsupported", reason: expect.stringMatching(/doesn’t have/) });
    expect(normalizeOp({ op: "addLayer", element: { type: "smart", sourceId: "s" } })).toMatchObject({ op: "unsupported" });
    expect(normalizeOp(null)).toEqual({ op: "unsupported", reason: "This step couldn’t be read." });
  });

  it("reads an action, switching off steps it can't play", () => {
    const a = normalizeAction({ name: "  Tidy   up ", steps: [{ label: "Blur", ops: [{ op: "command", command: { type: "filter", settings: { kind: "gaussianBlur", radius: 3 } } }] }, { label: "Odd", ops: [{ op: "wat" }] }, "junk", { ops: [] }] });
    expect(a?.name).toBe("Tidy up");
    expect(a?.steps.map((s) => [s.label, s.enabled])).toEqual([
      ["Blur", true],
      ["Odd", false],
    ]);
    expect(normalizeAction({ steps: [] })).toBeNull();
  });

  it("every built-in action reads back as it is", () => {
    for (const a of BUILT_IN_ACTIONS) {
      const read = normalizeAction(a)!;
      expect(read.steps.every(playable), a.name).toBe(true);
      expect(read.steps.map((s) => s.ops.map((o) => o.op))).toEqual(a.steps.map((s) => s.ops.map((o) => o.op)));
    }
  });
});

describe("keeping actions", () => {
  const blur: ActionStep = { id: "s1", label: "Gaussian Blur", enabled: true, ops: [{ op: "command", command: { type: "filter", settings: { kind: "gaussianBlur", radius: 2 } as never } }] };
  const opacity: ActionStep = { id: "s2", label: "Opacity", enabled: true, ops: [{ op: "editLayers", target: { kind: "selected" }, layerType: "shape", patch: { set: { opacity: 50 }, merge: {}, remove: [] } }] };

  it("saves at once, renames, reorders, and edits steps", () => {
    const a = createAction("Soften", [blur, opacity]);
    const b = createAction("Soften", []);
    expect(getActions().map((x) => x.name)).toEqual(["Soften", "Soften (2)"]);
    expect(JSON.parse(localStorage.getItem(ACTIONS_KEY)!).actions).toHaveLength(2);
    const id = a.ok ? a.id : "";
    expect(renameAction(id, "soften (2)")).toEqual({ ok: false, message: "There is already an action called “Soften (2)”." });
    // Built-in names are taken too.
    expect(renameAction(id, "centre on the label")).toMatchObject({ ok: false });
    expect(renameAction(id, "Dreamy").ok).toBe(true);
    moveAction(id, 1);
    expect(getActions().map((x) => x.name)).toEqual(["Soften (2)", "Dreamy"]);
    toggleStep(id, "s1");
    moveStep(id, "s2", -1);
    expect(getActions()[1].steps.map((s) => [s.id, s.enabled])).toEqual([
      ["s2", true],
      ["s1", false],
    ]);
    deleteStep(id, "s1");
    appendSteps(id, [blur]);
    expect(getActions()[1].steps.map((s) => s.id)).toEqual(["s2", "s1"]);
    deleteAction(b.ok ? b.id : "");
    expect(getActions().map((x) => x.name)).toEqual(["Dreamy"]);
  });

  it("says so when the browser won't save", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(createAction("Big", [blur])).toEqual({ ok: false, message: expect.stringMatching(/refused to save/) });
    // It lasts for the session…
    expect(getActions().map((a) => a.name)).toEqual(["Big"]);
    vi.restoreAllMocks();
    // …and the next save that works stores it all.
    createAction("Small", [blur]);
    expect(JSON.parse(localStorage.getItem(ACTIONS_KEY)!).actions.map((a: { name: string }) => a.name)).toEqual(["Big", "Small"]);
    saveActions([]);
  });

  it("exports and imports, giving a taken name a number instead of overwriting", () => {
    createAction("Soften", [blur]);
    const file = serializeActions([...getActions(), ...BUILT_IN_ACTIONS]);
    expect(JSON.parse(file)).toMatchObject({ format: "label-number-generator/actions", actions: [{ name: "Soften" }] });
    const result = importActions(parseActionsFile(file, "mine.actions.json"));
    expect(result.added).toEqual([{ name: "Soften", renamed: "Soften (2)" }]);
    expect(getActions().map((a) => a.name)).toEqual(["Soften", "Soften (2)"]);
    expect(getActions()[1].steps[0].ops).toEqual(blur.ops);
  });

  it.each([
    ["", /empty/],
    ["{oops", /can’t be read as JSON/],
    ['{"actions":[]}', /no actions in it/],
    ['{"presets":[]}', /preset set/],
    ['{"designs":[]}', /project or design file/],
    ["42", /no list of actions/],
  ])("explains a file it can't use: %j", (text, why) => {
    const parsed = parseActionsFile(text, "x.json");
    expect(parsed.actions).toEqual([]);
    expect(parsed.problems[0]).toMatch(why);
  });

  it("takes what it can from a messy file and lists the rest", () => {
    const parsed = parseActionsFile(
      JSON.stringify({ actions: [{ name: "Good", steps: [blur] }, { name: "Half", steps: [blur, { label: "Future", ops: [{ op: "command", command: { type: "hologram" } }] }] }, { steps: [blur] }, { name: "Empty", steps: [] }] }),
      "mixed.json"
    );
    expect(parsed.actions.map((a) => a.name)).toEqual(["Good", "Half"]);
    expect(parsed.unplayable).toEqual([{ name: "Half", steps: 1 }]);
    expect(parsed.problems).toEqual(["mixed.json: action 3 couldn’t be read (it has no name).", "mixed.json: “Empty” has no steps that could be read."]);
  });
});
