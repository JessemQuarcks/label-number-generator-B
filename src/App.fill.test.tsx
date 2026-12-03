import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { PX_PER_MM } from "./lib/units";
import { FILL_PATTERNS_KEY } from "./lib/fill/patterns";
import type { AppState, LabelDesign } from "./types";

/**
 * Fills end to end: Edit ▸ Fill…, the quick-fill keys, the Paint Bucket,
 * Content-Aware Fill and Define Pattern. jsdom has no 2D canvas, so the
 * label render is a stand-in (vertical stripes) and the pixels each fill
 * writes are caught on their way to PNG.
 */

const hoisted = vi.hoisted(() => ({ encoded: [] as { width: number; height: number; data: Uint8ClampedArray }[] }));

vi.mock("./lib/selection/pixels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/selection/pixels")>();
  return {
    ...actual,
    encodeRgbaPng: (img: { width: number; height: number; data: Uint8ClampedArray }) => {
      hoisted.encoded.push({ width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) });
      return actual.encodeRgbaPng(img);
    },
  };
});

vi.mock("./lib/selection/compose", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lib/selection/compose")>();
  return {
    ...actual,
    // The label as 4 px black-and-white stripes, whatever is asked for.
    composeRgba: async (design: LabelDesign, opts: { rect?: { width: number; height: number }; pxPerMm: number }) => {
      const r = opts.rect ?? { width: design.width, height: design.height };
      const w = Math.max(1, Math.round(r.width * opts.pxPerMm));
      const h = Math.max(1, Math.round(r.height * opts.pxPerMm));
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i += 1) {
        const v = Math.floor((i % w) / 4) % 2 ? 255 : 0;
        data.set([v, v, v, 255], i * 4);
      }
      return { width: w, height: h, data };
    },
  };
});

const PX_W = 40;
const PX_H = 20;

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const savedEl = (name: string) => saved()?.designs[0].elements.find((e) => e.name === name) as { src?: string } | undefined;
const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;
const ants = () => document.querySelector('[data-testid="marching-ants"]');
const toolButton = (label: string) => screen.getByRole("button", { name: `${label} tool` });
/** The last pixels written to the "Paint" layer (40 × 20 px). */
const lastFill = () => [...hoisted.encoded].reverse().find((img) => img.width === PX_W && img.height === PX_H);
const pixel = (x: number, y: number) => {
  const img = lastFill()!;
  return Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
};

const seed = () => {
  const design: LabelDesign = {
    id: "d1",
    name: "Seeded",
    width: 20,
    height: 10,
    unit: "mm",
    background: "#ffffff",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    fonts: [],
    elements: [
      { id: "paint", type: "raster", name: "Paint", x: 0, y: 0, width: 20, height: 10, rotation: 0, visible: true, src: "", pxWidth: PX_W, pxHeight: PX_H },
    ],
  };
  const state: AppState = { version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 2 } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
};

const at = (mm: number) => mm * PX_PER_MM;

const drag = (from: [number, number], to: [number, number]) => {
  fireEvent.pointerDown(viewport(), { button: 0, clientX: at(from[0]), clientY: at(from[1]) });
  fireEvent.pointerMove(window, { clientX: at((from[0] + to[0]) / 2), clientY: at((from[1] + to[1]) / 2) });
  fireEvent.pointerMove(window, { clientX: at(to[0]), clientY: at(to[1]) });
  fireEvent.pointerUp(window, { clientX: at(to[0]), clientY: at(to[1]) });
};

const openMenu = async (...path: (string | RegExp)[]) => {
  for (const name of path) await userEvent.click(await screen.findByRole("menuitem", { name }));
};

const setup = async () => {
  hoisted.encoded.length = 0;
  seed();
  render(<App />);
  await userEvent.keyboard("{Control>}1{/Control}");
  const layers = screen.getByRole("list", { name: "Layers" });
  await userEvent.click(within(layers).getByRole("button", { name: "Paint" }));
};

/** Select the left half of the label with the rectangular marquee. */
const selectLeftHalf = async () => {
  await userEvent.keyboard("m");
  drag([0, 0], [10, 10]);
  await waitFor(() => expect(ants()).not.toBeNull());
};

const dialog = () => screen.getByRole("dialog");

describe("Edit ▸ Fill…", () => {
  it("lists every kind of contents and fills the selection with black", async () => {
    await setup();
    await selectLeftHalf();
    await openMenu("Edit", /^Fill…/);
    const contents = within(dialog()).getByLabelText("Contents") as HTMLSelectElement;
    expect(Array.from(contents.options).map((o) => o.textContent)).toEqual([
      "Foreground colour",
      "Background colour",
      "Colour…",
      "Content-Aware",
      "Pattern",
      "Black",
      "50% Grey",
      "White",
    ]);
    expect(within(dialog()).getByText(/Fills the selection on “Paint”/)).toBeInTheDocument();
    await userEvent.selectOptions(contents, "black");
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(savedEl("Paint")?.src).toMatch(/^data:image\/png/));
    expect(pixel(5, 5)).toEqual([0, 0, 0, 255]);
    expect(pixel(35, 5)[3]).toBe(0);
  });

  it("opens with Shift+F5 and Shift+Backspace, and fills a chosen colour at an opacity", async () => {
    await setup();
    await userEvent.keyboard("{Shift>}{F5}{/Shift}");
    expect(within(dialog()).getByText(/Fills all of “Paint”/)).toBeInTheDocument();
    await userEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Shift>}{Backspace}{/Shift}");
    await userEvent.selectOptions(within(dialog()).getByLabelText("Contents"), "color");
    fireEvent.input(within(dialog()).getByLabelText("Fill colour"), { target: { value: "#ff0000" } });
    fireEvent.change(within(dialog()).getByLabelText("Opacity value"), { target: { value: "50" } });
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(lastFill()).toBeDefined());
    expect(pixel(30, 10)).toEqual([255, 0, 0, 128]);
  });

  it("remembers its settings: the next fill starts from them", async () => {
    await setup();
    await openMenu("Edit", /^Fill…/);
    await userEvent.selectOptions(within(dialog()).getByLabelText("Contents"), "pattern");
    await userEvent.selectOptions(within(dialog()).getByLabelText("Script"), "brick");
    await userEvent.selectOptions(within(dialog()).getByLabelText("Mode"), "multiply");
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(lastFill()).toBeDefined());
    await userEvent.keyboard("{Shift>}{F5}{/Shift}");
    expect(within(dialog()).getByLabelText("Contents")).toHaveValue("pattern");
    expect(within(dialog()).getByLabelText("Script")).toHaveValue("brick");
    expect(within(dialog()).getByLabelText("Mode")).toHaveValue("multiply");
    expect(within(dialog()).getByAltText("Pattern preview")).toBeInTheDocument();
  });

  it("fills with a pattern: tiles in two colours over the area", async () => {
    await setup();
    await openMenu("Edit", /^Fill…/);
    await userEvent.selectOptions(within(dialog()).getByLabelText("Contents"), "pattern");
    await userEvent.click(within(dialog()).getByRole("radio", { name: "Stripes" }));
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(lastFill()).toBeDefined());
    const reds = new Set<number>();
    for (let x = 0; x < PX_W; x += 1) reds.add(pixel(x, 10)[0]);
    // Both the pattern colour and the ground show.
    expect(Math.min(...reds)).toBeLessThan(60);
    expect(Math.max(...reds)).toBe(255);
  });

  it("puts the fill on a new layer when asked", async () => {
    await setup();
    await openMenu("Edit", /^Fill…/);
    await userEvent.click(within(dialog()).getByLabelText("Fill on a new layer"));
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(saved()?.designs[0].elements.length).toBe(2));
    expect(savedEl("Paint")?.src).toBe("");
  });
});

describe("quick fills", () => {
  // (jsdom can't decode a PNG back, so each fill starts from a fresh, empty layer.)
  it("Alt+Backspace fills with the foreground", async () => {
    await setup();
    await userEvent.keyboard("{Alt>}{Backspace}{/Alt}");
    await waitFor(() => expect(lastFill()).toBeDefined());
    expect(pixel(0, 0)).toEqual([0, 0, 0, 255]);
  });

  it("Ctrl+Backspace fills with the background", async () => {
    await setup();
    await userEvent.keyboard("{Control>}{Backspace}{/Control}");
    await waitFor(() => expect(lastFill()).toBeDefined());
    expect(pixel(39, 19)).toEqual([255, 255, 255, 255]);
  });

  it("are in the Edit menu", async () => {
    await setup();
    await openMenu("Edit", /^Fill with foreground colour/);
    await waitFor(() => expect(lastFill()).toBeDefined());
    expect(pixel(10, 10)).toEqual([0, 0, 0, 255]);
  });
});

describe("Paint Bucket", () => {
  it("is G, fills what it is clicked on, and shares blending with the Fill dialog", async () => {
    await setup();
    await userEvent.keyboard("g");
    expect(toolButton("Paint bucket")).toHaveAttribute("aria-pressed", "true");
    // Options bar: the same opacity the Fill dialog uses.
    fireEvent.change(screen.getByLabelText("Opacity"), { target: { value: "40" } });
    fireEvent.blur(screen.getByLabelText("Opacity"));
    await waitFor(() => expect(saved()).not.toBeNull());
    fireEvent.pointerDown(viewport(), { button: 0, clientX: at(5), clientY: at(5) });
    await waitFor(() => expect(lastFill()).toBeDefined());
    // An empty layer is one colour (transparent): it all fills, at 40%.
    expect(pixel(39, 19)).toEqual([0, 0, 0, 102]);
    await userEvent.keyboard("{Shift>}{F5}{/Shift}");
    expect(within(dialog()).getByLabelText("Opacity value")).toHaveValue(40);
  });

  it("stays inside the selection", async () => {
    await setup();
    await selectLeftHalf();
    await userEvent.keyboard("g");
    fireEvent.pointerDown(viewport(), { button: 0, clientX: at(5), clientY: at(5) });
    await waitFor(() => expect(lastFill()).toBeDefined());
    expect(pixel(5, 5)[3]).toBe(255);
    expect(pixel(35, 5)[3]).toBe(0);
  });

  it("reads every layer with All layers on: a stripe of the label fills alone", async () => {
    await setup();
    await userEvent.keyboard("g");
    await userEvent.click(screen.getByRole("switch", { name: "All layers" }));
    await userEvent.click(screen.getByRole("switch", { name: "Anti-alias" }));
    fireEvent.pointerDown(viewport(), { button: 0, clientX: at(0.1), clientY: at(5) });
    await waitFor(() => expect(lastFill()).toBeDefined());
    // The first stripe (4 render px at selection resolution) fills, the next one doesn't.
    expect(pixel(0, 10)[3]).toBe(255);
    expect(pixel(20, 10)[3]).toBe(0);
  });
});

describe("Content-Aware Fill", () => {
  it("needs a selection", async () => {
    await setup();
    await openMenu("Edit", /^Fill…/);
    await userEvent.selectOptions(within(dialog()).getByLabelText("Contents"), "content-aware");
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(/select what to replace/i);
    expect(within(dialog()).getByRole("button", { name: "OK" })).toBeDisabled();
  });

  it("rebuilds the selection from what is around it, with its own options", async () => {
    await setup();
    await userEvent.keyboard("m");
    drag([8, 2], [12, 8]);
    await waitFor(() => expect(ants()).not.toBeNull());
    await openMenu("Edit", "Content-Aware Fill…");
    expect(within(dialog()).getByLabelText("Contents")).toHaveValue("content-aware");
    for (const name of ["Colour adaptation", "Scale", "Mirror", "Sample all layers"]) {
      expect(within(dialog()).getByLabelText(name)).toBeInTheDocument();
    }
    expect(within(dialog()).getByLabelText("Rotation adaptation")).toBeInTheDocument();
    await userEvent.selectOptions(within(dialog()).getByLabelText("Quality"), "fast");
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(lastFill()).toBeDefined(), { timeout: 8000 });
    // Inside the hole: stripes again, black and white, not a grey smear.
    const values = new Set<number>();
    for (let x = 17; x < 23; x += 1) values.add(pixel(x, 10)[0]);
    expect([...values].some((v) => v < 64)).toBe(true);
    expect([...values].some((v) => v > 192)).toBe(true);
    // Outside the selection nothing was painted.
    expect(pixel(2, 10)[3]).toBe(0);
  }, 15000);
});

describe("Define Pattern", () => {
  it("makes a pattern from the selection that the Fill dialog and the bucket offer", async () => {
    localStorage.removeItem(FILL_PATTERNS_KEY);
    await setup();
    await selectLeftHalf();
    await openMenu("Edit", "Define Pattern…");
    const name = within(dialog()).getByLabelText("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Stripy");
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem(FILL_PATTERNS_KEY) ?? "[]")).toHaveLength(1));
    await userEvent.keyboard("{Shift>}{F5}{/Shift}");
    await userEvent.selectOptions(within(dialog()).getByLabelText("Contents"), "pattern");
    expect(within(dialog()).getByRole("radio", { name: "Defined pattern: Stripy" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("g");
    await userEvent.selectOptions(screen.getByLabelText("Fill"), "pattern");
    expect((screen.getByLabelText("Pattern") as HTMLSelectElement).value).toMatch(/^custom:/);
  });
});

describe("Fill Path", () => {
  it("uses the same dialog, with feather and anti-alias", async () => {
    await setup();
    await selectLeftHalf();
    await openMenu("Select", "Make work path from selection…");
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await userEvent.click(await screen.findByRole("button", { name: "Fill path with foreground colour" }));
    expect(within(dialog()).getByRole("heading", { name: "Fill Path" })).toBeInTheDocument();
    expect(within(dialog()).getByLabelText(/Feather radius/)).toBeInTheDocument();
    await userEvent.selectOptions(within(dialog()).getByLabelText("Contents"), "black");
    await userEvent.click(within(dialog()).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(lastFill()).toBeDefined());
    expect(pixel(5, 5)).toEqual([0, 0, 0, 255]);
    expect(pixel(35, 5)[3]).toBe(0);
  });
});

describe("shortcuts", () => {
  it("moves View ▸ Grid to Ctrl+' now that G is the Paint Bucket", async () => {
    await setup();
    await userEvent.click(screen.getByRole("menuitem", { name: "View" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: /Grid/ })).toHaveTextContent("'");
  });
});
