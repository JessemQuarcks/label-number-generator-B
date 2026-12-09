import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { PX_PER_MM } from "./lib/units";
import type { AppState, LabelDesign } from "./types";

/**
 * Undo, redo and the History panel in the editor: steps named after what
 * they did, separate gestures as separate steps, and a click on any step
 * going straight back (or forward) to it.
 */

const saved = () => {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as AppState) : null;
};
const savedElement = (name: string) => saved()?.designs[0].elements.find((e) => e.name === name);

const seed = () => {
  const design: LabelDesign = {
    id: "d1",
    name: "Seeded",
    width: 100,
    height: 50,
    unit: "mm",
    background: "#ffffff",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    fonts: [],
    elements: [
      {
        id: "t1",
        type: "text",
        name: "Title",
        x: 30,
        y: 10,
        width: 40,
        height: 10,
        rotation: 0,
        visible: true,
        text: "Hello",
        typography: {
          fontFamily: "Arial, Helvetica, sans-serif",
          fontSize: 10,
          fontWeight: 400,
          italic: false,
          underline: false,
          color: "#000000",
          align: "left",
          verticalAlign: "top",
          letterSpacing: 0,
          lineHeight: 1.25,
          textTransform: "none",
        },
      },
    ],
  };
  const state: AppState = { version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 2, gap: 4 } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
};

const drag = (el: HTMLElement, dxMm: number) => {
  fireEvent.pointerDown(el, { button: 0, clientX: 0, clientY: 0 });
  for (let i = 1; i <= 4; i += 1) fireEvent.pointerMove(window, { clientX: (i * dxMm * PX_PER_MM) / 4, clientY: 0 });
  fireEvent.pointerUp(window);
};

const openHistory = async () => {
  await userEvent.click(screen.getByRole("button", { name: "Expand History panel" }));
  return screen.getByRole("list", { name: "History" });
};
const steps = (list: HTMLElement) => within(list).getAllByRole("button").map((b) => b.textContent);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("history", () => {
  it("lists each step by name, and a click goes back to it and forward again", async () => {
    seed();
    render(<App />);
    await userEvent.keyboard("{Control>}1{/Control}");
    const list = await openHistory();
    expect(steps(list)).toEqual(["Open"]);

    drag(screen.getByRole("button", { name: "Select Title" }), 10);
    await waitFor(() => expect(savedElement("Title")?.x).toBeCloseTo(40));
    drag(screen.getByRole("button", { name: "Select Title" }), 10);
    await waitFor(() => expect(savedElement("Title")?.x).toBeCloseTo(50));
    // Two drags, even back to back, are two steps.
    expect(steps(list)).toEqual(["Open", "Move", "Move"]);

    await userEvent.click(within(list).getByRole("button", { name: "Open" }));
    await waitFor(() => expect(savedElement("Title")?.x).toBe(30));
    expect(within(list).getByRole("button", { name: "Open" })).toHaveAttribute("aria-current", "step");

    // The undone steps stay listed until a new edit; clicking the last redoes both.
    const rows = within(list).getAllByRole("button");
    await userEvent.click(rows[2]);
    await waitFor(() => expect(savedElement("Title")?.x).toBeCloseTo(50));
  }, 20_000);

  it("names the step in Edit ▸ Undo, and undo/redo mix layer operations with drags", async () => {
    seed();
    render(<App />);
    await userEvent.keyboard("{Control>}1{/Control}");
    drag(screen.getByRole("button", { name: "Select Title" }), 10);
    await waitFor(() => expect(savedElement("Title")?.x).toBeCloseTo(40));

    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "New layer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /^Shape/ }));
    expect(screen.getByRole("button", { name: "Select Shape" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    expect(screen.getByRole("menuitem", { name: /^Undo Shape Tool/ })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");

    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(screen.queryByRole("button", { name: "Select Shape" })).toBeNull();
    expect(savedElement("Title")?.x).toBeCloseTo(40);
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(savedElement("Title")?.x).toBe(30));

    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await waitFor(() => expect(savedElement("Title")?.x).toBeCloseTo(40));
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(screen.getByRole("button", { name: "Select Shape" })).toBeInTheDocument();
  }, 20_000);
});
