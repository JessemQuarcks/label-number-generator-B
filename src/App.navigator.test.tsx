import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { WORKSPACE_KEY } from "./lib/workspace";
import { PX_PER_MM } from "./lib/units";
import { zoomToSlider } from "./lib/zoom";
import type { LabelDesign } from "./types";

/**
 * Getting around a label: the Navigator panel, the zoom controls in the
 * status bar and on the Zoom tool's options bar, and Fit on screen.
 */

vi.setConfig({ testTimeout: 30_000 });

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
    elements: [],
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );
};

const start = () => {
  seed();
  render(<App />);
};

const footer = () => document.querySelector("footer") as HTMLElement;
const statusZoom = () => within(footer()).getByRole("textbox", { name: "Zoom" }) as HTMLInputElement;
const navigator = () => screen.getByRole("region", { name: "Navigator panel" });
const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;
const thumb = () => document.querySelector("[data-navigator-thumb]") as HTMLElement;
const frame = () => document.querySelector("[data-navigator-frame]") as HTMLElement | null;

const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** The margin the canvas keeps around the label, px. */
const MARGIN = 48;

/**
 * jsdom lays nothing out, so give the work area a 400 × 300 px box and put
 * the label where scrolling would: its corner starts a margin in, and moves
 * as the work area scrolls.
 */
const layOut = () => {
  const vp = viewport();
  vi.spyOn(vp, "getBoundingClientRect").mockReturnValue(rect(0, 0, 400, 300));
  const surface = vp.querySelector("[data-label-surface]") as HTMLElement;
  vi.spyOn(surface, "getBoundingClientRect").mockImplementation(() => rect(MARGIN - vp.scrollLeft, MARGIN - vp.scrollTop, 0, 0));
};

afterEach(() => vi.restoreAllMocks());

describe("zoom in the status bar", () => {
  it("takes a typed percentage, with or without the sign", async () => {
    start();
    await userEvent.click(statusZoom());
    await userEvent.keyboard("150{Enter}");
    expect(statusZoom().value).toBe("150%");
    expect(statusZoom()).not.toHaveFocus();

    await userEvent.click(statusZoom());
    await userEvent.keyboard("62.5%{Enter}");
    expect(statusZoom().value).toBe("63%");
  });

  it("clamps to the zoom range, and drops what isn't a number", async () => {
    start();
    await userEvent.click(statusZoom());
    await userEvent.keyboard("99999{Enter}");
    expect(statusZoom().value).toBe("800%");

    await userEvent.click(statusZoom());
    await userEvent.keyboard("lots");
    expect(statusZoom()).toHaveAttribute("aria-invalid", "true");
    await userEvent.keyboard("{Enter}");
    expect(statusZoom().value).toBe("800%");
    expect(statusZoom()).not.toHaveAttribute("aria-invalid");
  });

  it("Esc leaves the zoom as it was, and typing a digit there never fits the label", async () => {
    start();
    await userEvent.click(statusZoom());
    await userEvent.keyboard("200{Enter}");
    await userEvent.click(statusZoom());
    await userEvent.keyboard("40{Escape}");
    expect(statusZoom().value).toBe("200%");
    expect(within(footer()).getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "false");
  });

  it("steps with the buttons and the arrow keys, and fits the label", async () => {
    start();
    await userEvent.click(statusZoom());
    await userEvent.keyboard("100{Enter}");
    await userEvent.click(within(footer()).getByRole("button", { name: "Zoom in" }));
    expect(statusZoom().value).toBe("125%");
    await userEvent.click(within(footer()).getByRole("button", { name: "Zoom out" }));
    await userEvent.click(within(footer()).getByRole("button", { name: "Zoom out" }));
    expect(statusZoom().value).toBe("75%");

    await userEvent.click(statusZoom());
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(statusZoom().value).toBe("125%");

    const fit = within(footer()).getByRole("button", { name: "Fit" });
    expect(fit).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(fit);
    expect(fit).toHaveAttribute("aria-pressed", "true");
  });
});

describe("Fit on screen", () => {
  const isFit = () => within(footer()).getByRole("button", { name: "Fit" }).getAttribute("aria-pressed") === "true";

  it("is where a label starts, and comes back with Ctrl+0 or 0", async () => {
    start();
    expect(isFit()).toBe(true);
    await userEvent.keyboard("{Control>}1{/Control}");
    expect(isFit()).toBe(false);
    await userEvent.keyboard("{Control>}0{/Control}");
    expect(isFit()).toBe(true);

    await userEvent.keyboard("{Control>}1{/Control}");
    await userEvent.keyboard("0");
    expect(isFit()).toBe(true);
  });

  it("is in the View menu, ticked while it holds, beside the zoom presets", async () => {
    start();
    await userEvent.keyboard("{Control>}1{/Control}");
    await userEvent.click(screen.getByRole("menuitem", { name: "View" }));
    const item = screen.getByRole("menuitemcheckbox", { name: /^Fit on screen/ });
    expect(item).toHaveAttribute("aria-checked", "false");
    await userEvent.click(item);
    expect(isFit()).toBe(true);

    await userEvent.click(screen.getByRole("menuitem", { name: "View" }));
    expect(screen.getByRole("menuitemcheckbox", { name: /^Fit on screen/ })).toHaveAttribute("aria-checked", "true");
    await userEvent.hover(screen.getByRole("menuitem", { name: "Zoom to" }));
    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: "200%" }));
    expect(statusZoom().value).toBe("200%");
    expect(isFit()).toBe(false);
  });
});

describe("the Zoom tool's options bar", () => {
  it("has Fit screen, round percentages and a field to type in", async () => {
    start();
    await userEvent.keyboard("z");
    const bar = screen.getByRole("toolbar", { name: /options/i });
    await userEvent.click(within(bar).getByRole("button", { name: "200%" }));
    expect(statusZoom().value).toBe("200%");
    await userEvent.click(within(bar).getByRole("button", { name: "50%" }));
    expect(statusZoom().value).toBe("50%");

    const field = within(bar).getByRole("textbox", { name: "Zoom percentage" }) as HTMLInputElement;
    expect(field.value).toBe("50%");
    await userEvent.click(field);
    await userEvent.keyboard("320{Enter}");
    expect(statusZoom().value).toBe("320%");

    await userEvent.click(within(bar).getByRole("button", { name: "Fit screen" }));
    expect(within(footer()).getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "true");
  });
});

describe("the Navigator panel", () => {
  it("is open by default, and closes and reopens from the View and Window menus", async () => {
    start();
    expect(navigator()).toBeInTheDocument();
    expect(thumb()).toBeInTheDocument();

    await userEvent.click(screen.getByRole("menuitem", { name: "View" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Navigator" }));
    expect(screen.queryByRole("region", { name: "Navigator panel" })).toBeNull();
    await waitFor(() => expect(JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "{}").panels.navigator.visible).toBe(false));

    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Navigator" }));
    expect(navigator()).toBeInTheDocument();
  });

  it("zooms with its slider, its field and its Fit button", async () => {
    start();
    const slider = within(navigator()).getByRole("slider", { name: "Zoom slider" });
    fireEvent.change(slider, { target: { value: String(zoomToSlider(3)) } });
    expect(statusZoom().value).toBe("300%");
    expect((within(navigator()).getByRole("textbox", { name: "Navigator zoom" }) as HTMLInputElement).value).toBe("300%");

    fireEvent.change(slider, { target: { value: "0" } });
    expect(statusZoom().value).toBe("10%");
    expect(within(navigator()).getByRole("button", { name: "Zoom out" })).toBeDisabled();

    await userEvent.click(within(navigator()).getByRole("button", { name: "Fit" }));
    expect(within(navigator()).getByRole("button", { name: "Fit" })).toHaveAttribute("aria-pressed", "true");
  });

  it("frames the part of the label in view, and follows scrolling", async () => {
    start();
    await userEvent.keyboard("{Control>}1{/Control}");
    layOut();
    const vp = viewport();
    // 20 mm across and 10 mm down the label.
    vp.scrollLeft = MARGIN + 20 * PX_PER_MM;
    vp.scrollTop = MARGIN + 10 * PX_PER_MM;
    fireEvent.scroll(vp);

    // The thumbnail is 240 px wide for a 100 mm label.
    const k = 240 / 100;
    const f = frame()!;
    expect(Number.parseFloat(f.style.left)).toBeCloseTo(20 * k, 1);
    expect(Number.parseFloat(f.style.top)).toBeCloseTo(10 * k, 1);
    // The work area reaches past what is left of the label: the frame stops at its edges.
    expect(Number.parseFloat(f.style.width)).toBeCloseTo(80 * k, 1);
    expect(Number.parseFloat(f.style.height)).toBeCloseTo(40 * k, 1);

    // Zoomed in, the frame is as large as the view: 400 × 300 px at 400%.
    await userEvent.click(statusZoom());
    await userEvent.keyboard("400{Enter}");
    const zoomed = frame()!;
    expect(Number.parseFloat(zoomed.style.width)).toBeCloseTo((400 / (PX_PER_MM * 4)) * k, 1);
    expect(Number.parseFloat(zoomed.style.height)).toBeCloseTo((300 / (PX_PER_MM * 4)) * k, 1);
  });

  it("pans when the frame is dragged, and jumps to a click outside it", async () => {
    start();
    await userEvent.click(statusZoom());
    await userEvent.keyboard("400{Enter}");
    layOut();
    const vp = viewport();
    vp.scrollLeft = MARGIN;
    vp.scrollTop = MARGIN;
    fireEvent.scroll(vp);
    vi.spyOn(thumb(), "getBoundingClientRect").mockReturnValue(rect(0, 0, 240, 120));

    const k = 240 / 100; // thumbnail px per mm
    const screenPx = PX_PER_MM * 4; // canvas px per mm at 400%
    // The view is 400 / screenPx ≈ 26.5 mm wide: press inside it and drag 30 mm right, 10 mm down.
    fireEvent.pointerDown(thumb(), { button: 0, clientX: 5 * k, clientY: 5 * k });
    fireEvent.pointerMove(window, { clientX: 35 * k, clientY: 15 * k });
    expect(vp.scrollLeft).toBeCloseTo(MARGIN + 30 * screenPx, 0);
    expect(vp.scrollTop).toBeCloseTo(MARGIN + 10 * screenPx, 0);
    fireEvent.pointerUp(window);
    expect(Number.parseFloat(frame()!.style.left)).toBeCloseTo(30 * k, 0);

    // A press outside the frame centres the view there.
    fireEvent.pointerDown(thumb(), { button: 0, clientX: 80 * k, clientY: 30 * k });
    fireEvent.pointerUp(window);
    const viewW = 400 / screenPx;
    const viewH = 300 / screenPx;
    expect(vp.scrollLeft).toBeCloseTo(MARGIN + (80 - viewW / 2) * screenPx, 0);
    expect(vp.scrollTop).toBeCloseTo(MARGIN + (30 - viewH / 2) * screenPx, 0);
  });
});
