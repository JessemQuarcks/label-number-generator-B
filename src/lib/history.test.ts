import { describe, expect, it } from "vitest";
import type { EditMeta } from "./history";
import { COALESCE_MS, labelForKey, Timeline } from "./history";

const meta = (over: Partial<EditMeta> = {}): EditMeta => ({
  key: "k",
  label: "Edit",
  gesture: 1,
  held: false,
  at: 1000,
  designId: "d1",
  ...over,
});

describe("Timeline", () => {
  it("records steps, undoes and redoes them in order", () => {
    const t = new Timeline("s0");
    t.record("s1", meta({ key: "a", gesture: 1 }));
    t.record("s2", meta({ key: "b", gesture: 2 }));
    expect(t.current).toBe("s2");
    expect(t.undoCount).toBe(2);
    expect(t.moveTo(t.cursor - 1)?.state).toBe("s1");
    expect(t.moveTo(t.cursor - 1)?.state).toBe("s0");
    expect(t.canUndo).toBe(false);
    expect(t.moveTo(t.cursor + 1)?.state).toBe("s1");
    expect(t.moveTo(t.cursor + 1)?.state).toBe("s2");
    expect(t.canRedo).toBe(false);
  });

  it("merges a continuous edit: same key and gesture, while held or arriving quickly", () => {
    const t = new Timeline("s0");
    t.record("a", meta({ at: 0 }));
    t.record("b", meta({ at: 100 }));
    // A drag held still for longer than the window is still the same drag.
    t.record("c", meta({ at: 100 + COALESCE_MS * 5, held: true }));
    expect(t.undoCount).toBe(1);
    expect(t.current).toBe("c");
  });

  it("never merges two gestures, even with the same key in quick succession (two brush strokes)", () => {
    const t = new Timeline("s0");
    t.record("stroke1", meta({ key: "patch:L:src", gesture: 1, at: 0 }));
    t.record("stroke2", meta({ key: "patch:L:src", gesture: 2, at: 50 }));
    expect(t.undoCount).toBe(2);
  });

  it("splits keyboard edits with the same key once they stop arriving", () => {
    const t = new Timeline("s0");
    t.record("a", meta({ at: 0 }));
    t.record("b", meta({ at: COALESCE_MS + 1 }));
    expect(t.undoCount).toBe(2);
  });

  it("doesn't merge into a step that was undone to or redone to", () => {
    const t = new Timeline("s0");
    t.record("a", meta({ at: 0 }));
    t.record("b", meta({ key: "other", at: 10 }));
    t.moveTo(1);
    t.record("c", meta({ at: 20 }));
    expect(t.entries.map((e) => e.state)).toEqual(["s0", "a", "c"]);
  });

  it("drops the undone steps when a new edit is made", () => {
    const t = new Timeline("s0");
    t.record("a", meta({ key: "a", gesture: 1 }));
    t.record("b", meta({ key: "b", gesture: 2 }));
    t.record("c", meta({ key: "c", gesture: 3 }));
    t.moveTo(1);
    t.record("x", meta({ key: "x", gesture: 4 }));
    expect(t.entries.map((e) => e.state)).toEqual(["s0", "a", "x"]);
    expect(t.canRedo).toBe(false);
  });

  it("batches everything inside into one step with the batch's label", () => {
    const t = new Timeline("s0");
    t.batch("Add Layer Mask", () => {
      t.record("a", meta({ key: "patch:L:mask", label: "Layer Mask" }));
      t.record("b", meta({ key: "selection:Deselect", label: "Deselect" }));
    });
    expect(t.undoCount).toBe(1);
    expect(t.entries[1]).toMatchObject({ label: "Add Layer Mask", state: "b" });
    // The batch is closed: the next edit with the same key is a step of its own.
    t.record("c", meta({ key: "selection:Deselect" }));
    expect(t.undoCount).toBe(2);
  });

  it("nested batches join the outer one; an empty batch adds nothing", () => {
    const t = new Timeline("s0");
    t.batch("Outer", () => {
      t.record("a", meta({ key: "x" }));
      t.batch("Inner", () => t.record("b", meta({ key: "y" })));
    });
    t.batch("Nothing", () => undefined);
    expect(t.items().map((i) => i.label)).toEqual(["Open", "Outer"]);
  });

  it("an open group spans waits: everything until it closes is one step, and inner batches and extends join it", async () => {
    const t = new Timeline("s0");
    t.record("before", meta({ key: "a", gesture: 1 }));
    const close = t.open("Action: Tidy");
    t.record("1", meta({ key: "filter", label: "Gaussian Blur", gesture: 2 }));
    await Promise.resolve();
    t.batch("Fill", () => t.record("2", meta({ key: "fill", gesture: 3 })));
    const mark = t.mark();
    t.extend(mark, "Layer", () => t.record("3", meta({ key: "layer", gesture: 4 })));
    close();
    close();
    expect(t.items().map((i) => i.label)).toEqual(["Open", "Edit", "Action: Tidy"]);
    expect(t.current).toBe("3");
    // Closed: the next edit is a step of its own, and undo takes the whole group back.
    t.record("4", meta({ key: "a", gesture: 1 }));
    expect(t.undoCount).toBe(3);
    expect(t.moveTo(1)?.state).toBe("before");
    // A group with nothing in it adds nothing.
    const empty = t.open("Action: Nothing");
    empty();
    expect(t.items()).toHaveLength(4);
  });

  it("extends a marked step when nothing happened since, and starts a new one when something did", () => {
    const t = new Timeline("s0");
    t.record("layer", meta({ key: "add:L", label: "New Layer", gesture: 1 }));
    const mark = t.mark();
    t.extend(mark, "Fill", () => t.record("filled", meta({ key: "patch:L:src", gesture: 1 })));
    expect(t.items().map((i) => i.label)).toEqual(["Open", "Fill"]);
    expect(t.current).toBe("filled");

    t.record("layer2", meta({ key: "add:M", label: "New Layer", gesture: 2 }));
    const mark2 = t.mark();
    t.record("moved", meta({ key: "move", label: "Move", gesture: 3 }));
    t.extend(mark2, "Fill", () => t.record("filled2", meta({ key: "patch:M:src", gesture: 3 })));
    expect(t.items().map((i) => i.label)).toEqual(["Open", "Fill", "New Layer", "Move", "Fill"]);
  });

  it("keeps at most `limit` steps, the oldest kept becoming the base", () => {
    const t = new Timeline(0, 3);
    for (let i = 1; i <= 5; i++) t.record(i, meta({ key: `k${i}`, gesture: i }));
    expect(t.entries.map((e) => e.state)).toEqual([2, 3, 4, 5]);
    expect(t.undoCount).toBe(3);
  });

  it("amend changes the step showing without adding one", () => {
    const t = new Timeline("s0");
    t.record("a", meta());
    t.amend("a+tab");
    expect(t.undoCount).toBe(1);
    t.moveTo(0);
    expect(t.moveTo(1)?.state).toBe("a+tab");
  });

  it("knows which document each move should show: the one the step undone or redone was made in", () => {
    const t = new Timeline("s0");
    t.record("a", meta({ key: "a", gesture: 1, designId: "A" }));
    t.record("b", meta({ key: "b", gesture: 2, designId: "B" }));
    expect(t.designFor(1)).toBe("B"); // undoing step 2 shows where it was made
    t.moveTo(0);
    expect(t.designFor(1)).toBe("A"); // redoing step 1
    expect(t.designFor(2)).toBe("B");
  });

  it("lists stacks for the pager without the state showing", () => {
    const t = new Timeline("s0");
    t.record("a", meta({ key: "a", gesture: 1 }));
    t.record("b", meta({ key: "b", gesture: 2 }));
    t.record("c", meta({ key: "c", gesture: 3 }));
    t.moveTo(1);
    expect(t.stacks()).toEqual([["s0"], ["c", "b"]]);
    t.replaceState("c", "c'");
    expect(t.entries[3].state).toBe("c'");
  });

  it("reset forgets everything", () => {
    const t = new Timeline("s0");
    t.record("a", meta());
    t.reset("now");
    expect(t.entries).toHaveLength(1);
    expect(t.current).toBe("now");
    expect(t.canUndo || t.canRedo).toBe(false);
  });
});

describe("labelForKey", () => {
  it.each([
    ["drag:123:a,b", "Move"],
    ["nudge:a", "Move"],
    ["resize:1:a", "Resize"],
    ["add:x", "New Layer"],
    ["delete:a:1", "Delete Layer"],
    ["drop:1", "Reorder Layers"],
    ["patch:a:src", "Edit Pixels"],
    ["patch:a:mask", "Layer Mask"],
    ["patch:a:opacity", "Opacity"],
    ["patch:a:name", "Rename Layer"],
    ["design:width,height", "Canvas Size"],
    ["path:pen:1", "Pen"],
    ["path:new:1", "New Path"],
    ["path:vmask-delete:a", "Delete Vector Mask"],
    ["smart-filter-toggle:1:a", "Show/Hide Smart Filter"],
    ["guide-new", "New Guide"],
    ["guide-move:1", "Move Guide"],
    ["liquify:1", "Liquify"],
  ])("%s → %s", (key, label) => {
    expect(labelForKey(key)).toBe(label);
  });
});
