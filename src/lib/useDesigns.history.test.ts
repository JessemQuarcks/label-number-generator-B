import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDesigns } from "./useDesigns";
import type { Selection } from "./selection/mask";
import type { ImageElement, LabelElement, RasterElement } from "../types";

/**
 * The undo history end to end through useDesigns: every kind of edit is one
 * step, undo and redo always land on exactly the states the edits left, and
 * the History panel can jump anywhere.
 */

type Hook = ReturnType<typeof renderHook<ReturnType<typeof useDesigns>, unknown>>;

/** A pointer press and release: one gesture, as a click or a drag. */
const press = () => {
  window.dispatchEvent(new Event("pointerdown"));
  window.dispatchEvent(new Event("pointerup"));
};
const down = () => window.dispatchEvent(new Event("pointerdown"));
const up = () => window.dispatchEvent(new Event("pointerup"));

const sel = (fill: number): Selection => ({ width: 4, height: 4, pxPerMm: 1, data: new Uint8ClampedArray(16).fill(fill) });

const setup = () => {
  const hook = renderHook(() => useDesigns()) as Hook;
  const api = () => hook.result.current;
  /** What a step should restore: layers, groups, paths, guides and the selection. */
  const view = () => {
    const d = api().activeDesign;
    const s = api().selections[d.id];
    return JSON.stringify({
      els: d.elements,
      groups: d.groups ?? [],
      guides: d.guides ?? [],
      paths: d.paths ?? [],
      sel: s ? Array.from(s.data).join("") : null,
    });
  };
  const labels = () => api().history.items.map((i) => i.label);
  return { hook, api, view, labels };
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("undo history", () => {
  it("two edits in the same tick are two steps, and each undoes on its own", () => {
    const { api, view } = setup();
    const before = view();
    let id = "";
    act(() => {
      // A new layer and a change to it at once, with no render between.
      id = api().addElement("raster", { name: "L" } as Partial<LabelElement>)!;
      api().patchElement(id, { opacity: 50 });
    });
    const after = view();
    expect(api().history.items).toHaveLength(3);
    act(() => api().undo());
    expect(api().activeDesign.elements.find((e) => e.id === id)?.opacity).toBeUndefined();
    expect(api().activeDesign.elements.some((e) => e.id === id)).toBe(true);
    act(() => api().undo());
    expect(view()).toBe(before);
    act(() => api().redo());
    act(() => api().redo());
    expect(view()).toBe(after);
  });

  it("two brush strokes in quick succession are two steps", () => {
    const { api, labels } = setup();
    let id = "";
    act(() => {
      press();
      id = api().addElement("raster", {} as Partial<LabelElement>)!;
    });
    act(() => {
      press();
      api().batch("Brush Tool", () => api().patchElement(id, { src: "data:image/png;base64,AAA" } as Partial<RasterElement>));
    });
    act(() => {
      press();
      api().batch("Brush Tool", () => api().patchElement(id, { src: "data:image/png;base64,BBB" } as Partial<RasterElement>));
    });
    expect(labels()).toEqual(["Open", "New Layer", "Brush Tool", "Brush Tool"]);
    act(() => api().undo());
    expect((api().activeDesign.elements.find((e) => e.id === id) as RasterElement).src).toBe("data:image/png;base64,AAA");
  });

  it("a drag is one step however long it pauses, and the next drag is another", () => {
    vi.useFakeTimers();
    const { api, labels } = setup();
    let id = "";
    act(() => {
      press();
      id = api().addElement("shape", {} as Partial<LabelElement>)!;
    });
    act(() => down());
    for (let i = 1; i <= 5; i++) {
      act(() => api().patchElements({ [id]: { x: i, y: i } }, "drag:1"));
      act(() => void vi.advanceTimersByTime(2000)); // a long pause, button still down
    }
    act(() => up());
    act(() => down());
    act(() => api().patchElements({ [id]: { x: 20, y: 20 } }, "drag:1"));
    act(() => up());
    expect(labels()).toEqual(["Open", "Shape Tool", "Move", "Move"]);
    act(() => api().undo());
    expect(api().activeDesign.elements.find((e) => e.id === id)?.x).toBe(5);
  });

  it("an edit that changes nothing makes no step", () => {
    const { api } = setup();
    let id = "";
    act(() => {
      id = api().addElement("shape", { opacity: 40 } as Partial<LabelElement>)!;
    });
    const steps = api().history.items.length;
    act(() => {
      press();
      api().patchElement(id, { opacity: 40 });
      api().patchElements({ [id]: { opacity: 40 } });
      api().updateDesign((d) => d, "noop");
    });
    expect(api().history.items).toHaveLength(steps);
  });

  it("the selection is part of history, and a batch undoes a layer edit and the selection together", () => {
    const { api, labels } = setup();
    let id = "";
    act(() => {
      press();
      id = api().addElement("shape", {} as Partial<LabelElement>)!;
    });
    const designId = api().activeDesign.id;
    act(() => {
      press();
      api().setSelectionOf(designId, sel(255), "Rectangular Marquee");
    });
    act(() => {
      press();
      api().batch("Add Layer Mask", () => {
        api().patchElement(id, { opacity: 10 });
        api().setSelectionOf(designId, null, "Deselect");
      });
    });
    expect(labels()).toEqual(["Open", "Shape Tool", "Rectangular Marquee", "Add Layer Mask"]);
    act(() => api().undo());
    expect(api().selections[designId]?.data[0]).toBe(255);
    expect(api().activeDesign.elements.find((e) => e.id === id)?.opacity).toBeUndefined();
    act(() => api().undo());
    expect(api().selections[designId] ?? null).toBeNull();
  });

  it("the History panel jumps straight to any step, back and forward", () => {
    const { api, view } = setup();
    const views: string[] = [view()];
    let id = "";
    act(() => {
      press();
      id = api().addElement("shape", {} as Partial<LabelElement>)!;
    });
    views.push(view());
    for (const x of [3, 6, 9]) {
      act(() => {
        press();
        api().patchElements({ [id]: { x } }, `drag:${x}`);
      });
      views.push(view());
    }
    const items = api().history.items;
    act(() => api().jumpTo(items[1].id));
    expect(view()).toBe(views[1]);
    expect(api().history.cursor).toBe(1);
    act(() => api().jumpTo(items[4].id));
    expect(view()).toBe(views[4]);
    act(() => api().jumpTo(items[0].id));
    expect(view()).toBe(views[0]);
    // An edit from an earlier state drops the steps after it.
    act(() => api().jumpTo(items[2].id));
    act(() => {
      press();
      api().patchElement(id, { opacity: 1 });
    });
    expect(api().history.items.map((i) => i.id).slice(0, 3)).toEqual(items.slice(0, 3).map((i) => i.id));
    expect(api().history.items).toHaveLength(4);
    expect(api().canRedo).toBe(false);
  });

  it("undo shows the document the step was made in", () => {
    const { api } = setup();
    const first = api().activeDesign;
    act(() => {
      press();
      api().addElement("shape", {} as Partial<LabelElement>);
    });
    act(() => {
      press();
      api().addDesign({ ...first, id: "second", name: "Second", elements: [] });
    });
    act(() => {
      press();
      api().addElement("text", {} as Partial<LabelElement>);
    });
    act(() => api().selectDesign(first.id));
    // Undoing the text layer added in "Second" shows "Second".
    act(() => api().undo());
    expect(api().activeDesign.id).toBe("second");
    expect(api().activeDesign.elements).toHaveLength(0);
  });

  it("selecting a tab is not an undo step", () => {
    const { api } = setup();
    const first = api().activeDesign;
    act(() => {
      press();
      api().addDesign({ ...first, id: "second", name: "Second", elements: [] });
    });
    const steps = api().history.items.length;
    act(() => api().selectDesign(first.id));
    act(() => api().selectDesign("second"));
    expect(api().history.items).toHaveLength(steps);
  });

  it("folding a group open or shut is not an undo step", () => {
    const { api } = setup();
    let a = "";
    let g: string | null = null;
    act(() => {
      press();
      a = api().addElement("shape", {} as Partial<LabelElement>)!;
    });
    act(() => {
      press();
      g = api().groupSelection([a]);
    });
    const steps = api().history.items.length;
    act(() => {
      press();
      api().patchGroup(g!, { collapsed: true });
    });
    expect(api().history.items).toHaveLength(steps);
    expect(api().groups.find((x) => x.id === g)?.collapsed).toBe(true);
  });

  it("mixed edits of every kind undo and redo through exactly the states they left", () => {
    vi.useFakeTimers();
    const { api, view } = setup();
    // A small deterministic generator, so a failure is repeatable.
    let seed = 12345;
    const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const pick = <T,>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
    const ids = () => api().activeDesign.elements.map((e) => e.id);
    const designId = api().activeDesign.id;

    const ops: (() => void)[] = [
      () => void api().addElement(pick(["raster", "shape", "text", "image"] as const), { name: "x" } as Partial<LabelElement>),
      () => ids().length && api().patchElement(pick(ids()), { opacity: Math.floor(rand() * 100) }),
      () => ids().length && api().patchElements({ [pick(ids())]: { x: Math.floor(rand() * 50), y: 2 } }, `drag:${rand()}`),
      () => ids().length && api().patchElement(pick(ids()), { src: `data:image/png;base64,${Math.floor(rand() * 1e6)}` } as Partial<ImageElement>),
      () => ids().length > 1 && api().deleteElements([pick(ids())]),
      () => ids().length > 1 && api().reorderElement(pick(ids()), rand() < 0.5 ? -1 : 1),
      () => ids().length && api().duplicateElements([pick(ids())]),
      () => ids().length > 1 && api().groupSelection([pick(ids())]),
      () => api().setSelectionOf(designId, rand() < 0.3 ? null : sel(Math.floor(rand() * 255) + 1), "Selection"),
      () => api().setGuides([{ id: `g${rand()}`, orientation: "vertical", position: Math.floor(rand() * 20) } as never], `guide:${rand()}`),
      () => ids().length && api().toggleVisible(pick(ids())),
      // Two edits in one step, and two edits in one tick without a batch.
      () =>
        ids().length &&
        api().batch("Combined", () => {
          api().patchElement(pick(ids()), { rotation: Math.floor(rand() * 90) });
          api().setSelectionOf(designId, sel(7), "Selection");
        }),
      () => {
        const id = api().addElement("raster", {} as Partial<LabelElement>);
        if (id) api().patchElement(id, { opacity: 33 });
      },
    ];

    const states = new Map<number, string>([[0, view()]]);
    for (let i = 0; i < 85; i++) {
      act(() => {
        press();
        pick(ops)();
      });
      states.set(api().history.cursor, view());
      // Now and then let the history pack old selections, as it does when idle.
      if (i % 17 === 0) act(() => void vi.advanceTimersByTime(1000));
    }
    const top = api().history.cursor;
    expect(top).toBeGreaterThan(50);
    expect(states.size).toBeGreaterThan(top * 0.8);
    for (let c = top - 1; c >= 0; c--) {
      act(() => api().undo());
      expect(api().history.cursor).toBe(c);
      // (Two edits in one tick leave a state between them the test never saw.)
      if (states.has(c)) expect(view()).toBe(states.get(c));
    }
    expect(api().canUndo).toBe(false);
    act(() => void vi.advanceTimersByTime(1000));
    for (let c = 1; c <= top; c++) {
      act(() => api().redo());
      if (states.has(c)) expect(view()).toBe(states.get(c));
    }
    expect(api().canRedo).toBe(false);
    // And jumping about, the same.
    for (let k = 0; k < 20; k++) {
      const c = Math.floor(rand() * (top + 1));
      act(() => api().jumpTo(api().history.items[c].id));
      expect(api().history.cursor).toBe(c);
      if (states.has(c)) expect(view()).toBe(states.get(c));
    }
  });
});
