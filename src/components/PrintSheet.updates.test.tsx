import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import PrintSheet from "./PrintSheet";
import Label from "./Label";
import { formatNumber } from "../lib/numbering";
import type { LabelDesign, NumberElement, PrintSettings, TextElement } from "../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../lib/defaults";

/**
 * How the print sheet and the label keep up with edits without redoing work:
 * these are the rules that keep editing smooth with a long print run, so
 * each is pinned down here. `formatNumber` runs once every time a number
 * layer is drawn, which makes it a faithful count of label renders.
 */
vi.mock("../lib/numbering", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/numbering")>();
  return { ...mod, formatNumber: vi.fn(mod.formatNumber) };
});
const draws = vi.mocked(formatNumber);

const number: NumberElement = {
  id: "num-1",
  type: "number",
  name: "Serial number",
  x: 100,
  y: 10,
  width: 18,
  height: 6,
  rotation: 0,
  visible: true,
  prefix: "GH",
  suffix: "",
  padTo: 0,
  typography: { ...DEFAULT_TYPOGRAPHY },
};

const title: TextElement = {
  id: "text-1",
  type: "text",
  name: "Title",
  x: 5,
  y: 5,
  width: 60,
  height: 10,
  rotation: 0,
  visible: true,
  text: "Lime Juice",
  typography: { ...DEFAULT_TYPOGRAPHY },
};

const design: LabelDesign = {
  id: "design-1",
  name: "Fixture",
  width: 120,
  height: 60,
  unit: "mm",
  background: "#ffffff",
  border: { ...NO_BORDER },
  elements: [title, number],
};

const print: PrintSettings = { startNumber: 1, count: 10, gap: 4 };

/** The design with its title moved — what one frame of a drag produces. */
const moved = (x: number): LabelDesign => ({
  ...design,
  elements: design.elements.map((e) => (e.id === title.id ? { ...e, x } : e)),
});

const sheet = () => document.querySelector(".print-sheet") as HTMLElement;
const labels = () => Array.from(sheet().children) as HTMLElement[];
const titleLeft = (label: HTMLElement) => (label.children[0] as HTMLElement).style.left;

afterEach(() => draws.mockClear());

describe("the print sheet does no work it doesn't have to", () => {
  it("draws each label once", () => {
    render(<PrintSheet design={design} print={print} />);
    expect(draws).toHaveBeenCalledTimes(10);
  });

  it("is left alone when the editor re-renders without changing the design or the run", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    const before = labels();
    draws.mockClear();
    // A tool switch, a hover, a menu opening: same design, same run.
    rerender(<PrintSheet design={design} print={print} />);
    rerender(<PrintSheet design={design} print={print} fontsReady />);
    expect(draws).not.toHaveBeenCalled();
    expect(labels()).toEqual(before);
  });

  it("redraws only the layer that changed, on every label", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    const numbersBefore = labels().map((l) => l.children[1]);
    draws.mockClear();
    rerender(<PrintSheet design={moved(20)} print={print} />);
    expect(labels().map(titleLeft)).toEqual(Array(10).fill("20mm"));
    // The serial number didn't change, so none of the ten was drawn again.
    expect(draws).not.toHaveBeenCalled();
    expect(labels().map((l) => l.children[1])).toEqual(numbersBefore);
  });

  it("keeps the labels it has when the run grows, and draws only the new ones", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    const before = labels();
    draws.mockClear();
    rerender(<PrintSheet design={design} print={{ ...print, count: 12 }} />);
    expect(labels()).toHaveLength(12);
    expect(labels().slice(0, 10)).toEqual(before);
    expect(draws).toHaveBeenCalledTimes(2);
    expect(labels().map((l) => l.textContent)).toEqual(Array.from({ length: 12 }, (_, i) => `Lime JuiceGH${i + 1}`));
  });

  it("renumbers every label when the start number changes", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    rerender(<PrintSheet design={design} print={{ ...print, startNumber: 500 }} />);
    expect(labels().map((l) => l.children[1].textContent)).toEqual(Array.from({ length: 10 }, (_, i) => `GH${500 + i}`));
  });

  it("follows a change to the gap", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    rerender(<PrintSheet design={design} print={{ ...print, gap: 7.5 }} />);
    expect(sheet().style.gap).toBe("7.5mm");
  });

  it("empties while fonts load, and fills again once they are ready", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    rerender(<PrintSheet design={design} print={print} fontsReady={false} />);
    expect(labels()).toHaveLength(0);
    rerender(<PrintSheet design={design} print={print} fontsReady />);
    expect(labels()).toHaveLength(10);
  });
});

describe("the print sheet during a drag", () => {
  it("waits while the pointer is down, then shows where the drag ended", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    fireEvent.pointerDown(document.body);
    draws.mockClear();
    for (const x of [6, 7, 8, 9, 30]) rerender(<PrintSheet design={moved(x)} print={print} />);
    // Mid-drag: nothing on the sheet has been touched.
    expect(labels().map(titleLeft)).toEqual(Array(10).fill("5mm"));

    fireEvent.pointerUp(document.body);
    expect(labels().map(titleLeft)).toEqual(Array(10).fill("30mm"));
    expect(draws).not.toHaveBeenCalled();
  });

  it("catches up when the gesture is cancelled or the window loses focus", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    fireEvent.pointerDown(document.body);
    rerender(<PrintSheet design={moved(40)} print={print} />);
    fireEvent.pointerCancel(document.body);
    expect(labels().map(titleLeft)).toEqual(Array(10).fill("40mm"));

    fireEvent.pointerDown(document.body);
    rerender(<PrintSheet design={moved(50)} print={print} />);
    fireEvent.blur(window);
    expect(labels().map(titleLeft)).toEqual(Array(10).fill("50mm"));
  });

  it("follows edits made without the pointer (typing, arrow keys) straight away", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    rerender(<PrintSheet design={moved(11)} print={print} />);
    expect(labels().map(titleLeft)).toEqual(Array(10).fill("11mm"));
  });
});

describe("printing always gets the latest design", () => {
  it("brings the sheet up to date when the browser is about to print, even mid-drag", () => {
    const { rerender } = render(<PrintSheet design={design} print={print} />);
    fireEvent.pointerDown(document.body);
    rerender(<PrintSheet design={moved(33)} print={{ ...print, count: 3, startNumber: 70 }} />);
    expect(labels()).toHaveLength(10);

    // Ctrl+P, the browser menu, or the app's own Print button all fire this.
    act(() => {
      window.dispatchEvent(new Event("beforeprint"));
    });
    expect(labels().map(titleLeft)).toEqual(["33mm", "33mm", "33mm"]);
    expect(labels().map((l) => l.children[1].textContent)).toEqual(["GH70", "GH71", "GH72"]);

    act(() => {
      window.dispatchEvent(new Event("afterprint"));
    });
    fireEvent.pointerUp(document.body);
    expect(labels().map(titleLeft)).toEqual(["33mm", "33mm", "33mm"]);
  });

  it("stops listening once it is gone", () => {
    const { unmount } = render(<PrintSheet design={design} print={print} />);
    unmount();
    expect(() => {
      window.dispatchEvent(new Event("beforeprint"));
      fireEvent.pointerDown(document.body);
      fireEvent.pointerUp(document.body);
    }).not.toThrow();
  });
});

describe("a label redraws only what changed", () => {
  const first = (container: HTMLElement) => container.firstElementChild as HTMLElement;

  it("skips the render entirely for the same design and number", () => {
    const { rerender, container } = render(<Label design={design} number={7} />);
    draws.mockClear();
    rerender(<Label design={design} number={7} />);
    expect(draws).not.toHaveBeenCalled();
    expect(first(container).children[1].textContent).toBe("GH7");
  });

  it("leaves untouched layers alone when another layer moves", () => {
    const { rerender, container } = render(<Label design={design} number={7} />);
    const numberNode = first(container).children[1];
    draws.mockClear();
    rerender(<Label design={moved(42)} number={7} />);
    expect((first(container).children[0] as HTMLElement).style.left).toBe("42mm");
    expect(draws).not.toHaveBeenCalled();
    expect(first(container).children[1]).toBe(numberNode);
  });

  it("redraws a number layer when the serial number changes, and only then", () => {
    const { rerender, container } = render(<Label design={design} number={7} />);
    draws.mockClear();
    rerender(<Label design={design} number={8} />);
    expect(draws).toHaveBeenCalledTimes(1);
    expect(first(container).children[1].textContent).toBe("GH8");
    expect(first(container).children[0].textContent).toBe("Lime Juice");
  });

  it("redraws a layer whose own settings changed", () => {
    const { rerender, container } = render(<Label design={design} number={7} />);
    const renumbered: LabelDesign = {
      ...design,
      elements: design.elements.map((e) => (e.id === number.id ? { ...e, prefix: "QI", padTo: 4 } : e)),
    };
    rerender(<Label design={renumbered} number={7} />);
    expect(first(container).children[1].textContent).toBe("QI0007");
  });

  it("hides and shows a layer inside a group when the group's visibility changes", () => {
    const grouped: LabelDesign = {
      ...design,
      groups: [{ id: "g1", name: "Group", visible: true }] as LabelDesign["groups"],
      elements: design.elements.map((e) => ({ ...e, groupId: "g1" })),
    };
    const { rerender, container } = render(<Label design={grouped} number={7} />);
    expect(first(container).children).toHaveLength(2);
    // Same layer objects, only the group changed: they must still notice.
    rerender(<Label design={{ ...grouped, groups: [{ ...grouped.groups![0], visible: false }] }} number={7} />);
    expect(first(container).children).toHaveLength(0);
    rerender(<Label design={grouped} number={7} />);
    expect(first(container).children).toHaveLength(2);
  });

  it("picks up a layer style change through its filter", () => {
    const { rerender, container } = render(<Label design={design} number={7} />);
    expect(container.querySelector("filter")).toBeNull();
    const styled: LabelDesign = {
      ...design,
      elements: design.elements.map((e) =>
        e.id === title.id ? { ...e, layerStyle: { dropShadow: { enabled: true } } as TextElement["layerStyle"] } : e
      ),
    };
    rerender(<Label design={styled} number={7} />);
    expect(container.querySelector("filter")).not.toBeNull();
  });
});
