import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { DEFAULT_TYPOGRAPHY } from "./lib/defaults";
import { STORAGE_KEY } from "./lib/storage";
import type { AppState, LabelDesign, LabelElement, TextElement } from "./types";

/**
 * Find and Replace and linked layers, end to end in the editor: searching
 * every design, going to a match on another design, replacing and undoing,
 * and linking the same layer across designs so an edit to one reaches all.
 */

vi.setConfig({ testTimeout: 30_000 });

const text = (id: string, name: string, words: string, extra: Partial<TextElement> = {}): TextElement => ({
  id,
  type: "text",
  name,
  x: 10,
  y: 10,
  width: 60,
  height: 10,
  rotation: 0,
  visible: true,
  text: words,
  typography: { ...DEFAULT_TYPOGRAPHY },
  ...extra,
});
const design = (id: string, name: string, elements: LabelElement[]): LabelDesign => ({
  id,
  name,
  width: 100,
  height: 50,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  fonts: [],
  elements,
});

/** Three labels of one range: the same tagline on each, and a title of their own. */
const seed = (link = false) =>
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      designs: [
        design("orange", "Orange", [text("o-title", "Title", "Dried Orange Peels", { y: 5 }), text("o-tag", "Tagline", "Fresh from the farm", { y: 25, ...(link ? { linkId: "L" } : {}) })]),
        design("lemon", "Lemon", [text("l-title", "Title", "Dried Lemon Peels", { y: 5 }), text("l-tag", "Tagline", "Fresh from the farm", { y: 25, ...(link ? { linkId: "L" } : {}) })]),
        design("lime", "Lime", [text("m-title", "Title", "Dried Lime Peels", { y: 5 }), text("m-tag", "Tagline", "Fresh from the Farmhouse", { y: 25, ...(link ? { linkId: "L" } : {}) })]),
      ],
      activeId: "orange",
      print: { startNumber: 1, count: 1, gap: 4 },
    })
  );

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const words = (id: string) => (saved()?.designs.flatMap((d) => d.elements).find((e) => e.id === id) as TextElement | undefined)?.text;
const layer = (id: string) => saved()?.designs.flatMap((d) => d.elements).find((e) => e.id === id) as TextElement | undefined;

const entry = async (name: string) => {
  const matches = () => Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).filter((e) => (e.textContent ?? "").startsWith(name));
  await waitFor(() => expect(matches().length).toBeGreaterThan(0));
  return matches().at(-1)!;
};
const menu = async (top: string, ...path: string[]) => {
  await userEvent.click(screen.getByRole("menuitem", { name: top }));
  for (const item of path) await userEvent.click(await entry(item));
};

const openFind = async () => {
  await menu("Edit", "Find and replace…");
  return screen.findByRole("dialog", { name: "Find and replace" });
};
const count = () => screen.getByRole("status", { name: "Matches found" }).textContent;
const rows = () => within(screen.getByRole("list", { name: "Matches" })).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"));
const activeTab = () => within(screen.getByRole("tablist", { name: "Open designs" })).getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true")?.textContent;
const marked = () => document.querySelector("[data-find-highlight]")?.getAttribute("data-find-highlight") ?? null;
const selectedLayer = (name: string) => screen.getByRole("button", { name: `Select ${name}` });

describe("find and replace", () => {
  it("searches every design as you type, with a running count and a list", async () => {
    seed();
    render(<App />);
    const dialog = await openFind();
    expect(count()).toBe("Type what to find.");
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "f");
    // "Fresh from the farm": three on each tagline.
    expect(count()).toMatch(/^9 matches on 3 layers in 3 designs/);
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "arm");
    expect(count()).toBe("3 matches on 3 layers in 3 designs · 1 of 3");
    expect(rows()).toEqual(["Tagline: Fresh from the farm", "Tagline: Fresh from the farm", "Tagline: Fresh from the Farmhouse"]);

    // Whole words leaves "Farmhouse" out; match case leaves nothing for "FARM".
    await userEvent.click(within(dialog).getByRole("button", { name: "Whole words only" }));
    expect(count()).toMatch(/^2 matches on 2 layers in 2 designs/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Whole words only" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Match case" }));
    expect(count()).toMatch(/^2 matches/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Match case" }));

    // Just this design.
    await userEvent.click(within(dialog).getByRole("button", { name: "This design" }));
    expect(count()).toBe("1 match on 1 layer · 1 of 1");
  });

  it("goes to a match: opens its design, selects the layer and marks it on the canvas", async () => {
    seed();
    render(<App />);
    const dialog = await openFind();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "farm");
    // The current match is marked before anything is selected.
    expect(marked()).toBe("o-tag");
    expect(selectedLayer("Tagline")).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(selectedLayer("Tagline")).toHaveAttribute("aria-pressed", "true");
    expect(activeTab()).toMatch(/Orange/);

    // The next one is on another design: the tab switches and the layer there is selected.
    await userEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(activeTab()).toMatch(/Lemon/);
    expect(marked()).toBe("l-tag");
    expect(selectedLayer("Tagline")).toHaveAttribute("aria-pressed", "true");
    expect(count()).toMatch(/2 of 3$/);

    // Clicking a row goes straight there; Previous wraps round.
    await userEvent.click(within(within(dialog).getAllByRole("listitem")[2]).getByRole("button"));
    expect(activeTab()).toMatch(/Lime/);
    expect(marked()).toBe("m-tag");
    await userEvent.click(within(dialog).getByRole("button", { name: "Previous" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Previous" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Previous" }));
    expect(activeTab()).toMatch(/Lime/);

    // Closing takes the mark off the canvas.
    await userEvent.click(within(dialog).getByRole("button", { name: "Close find and replace" }));
    expect(marked()).toBeNull();
  });

  it("replaces one match and moves on, then the rest, and one undo each puts them back", async () => {
    seed();
    render(<App />);
    const dialog = await openFind();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "farm");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Replace with" }), "farmyard");
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(words("o-tag")).toBe("Fresh from the farmyard"));
    expect(words("l-tag")).toBe("Fresh from the farm");
    // "farmyard" still contains the search, but the next match — on the next design — is the current one.
    expect(count()).toBe("3 matches on 3 layers in 3 designs · 2 of 3");
    expect(activeTab()).toMatch(/Lemon/);
    expect(within(dialog).getByRole("status", { name: "Result" })).toHaveTextContent("Replaced 1 match on 1 layer.");

    await userEvent.click(within(dialog).getByRole("button", { name: "Replace all (3)" }));
    await waitFor(() => expect(words("l-tag")).toBe("Fresh from the farmyard"));
    expect(words("o-tag")).toBe("Fresh from the farmyardyard");
    expect(words("m-tag")).toBe("Fresh from the farmyardhouse");
    expect(within(dialog).getByRole("status", { name: "Result" })).toHaveTextContent("Replaced 3 matches on 3 layers across 3 designs.");

    // Ctrl+Z from inside the window still reaches the editor: one step for Replace all, one for Replace.
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Next" }), { key: "z", code: "KeyZ", ctrlKey: true });
    await waitFor(() => expect(words("m-tag")).toBe("Fresh from the Farmhouse"));
    expect(words("o-tag")).toBe("Fresh from the farmyard");
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Next" }), { key: "z", code: "KeyZ", ctrlKey: true });
    await waitFor(() => expect(words("o-tag")).toBe("Fresh from the farm"));
  });

  it("keeps plain keys pressed in the window away from the editor", async () => {
    seed();
    render(<App />);
    const dialog = await openFind();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "farm");
    await userEvent.click(within(dialog).getByRole("button", { name: "Next" }));
    // Delete, an arrow or a tool key with a button in the window focused must not act on the selected layer.
    const next = within(dialog).getByRole("button", { name: "Next" });
    fireEvent.keyDown(next, { key: "Delete" });
    fireEvent.keyDown(next, { key: "ArrowRight" });
    fireEvent.keyDown(next, { key: "b" });
    expect(screen.getByRole("button", { name: "Move tool" })).toHaveAttribute("aria-pressed", "true");
    await new Promise((r) => setTimeout(r, 400));
    expect(layer("o-tag")).toMatchObject({ x: 10, text: "Fresh from the farm" });
    // Esc closes it.
    fireEvent.keyDown(next, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Find and replace" })).toBeNull();
  });

  it("asks before a replace that would leave a layer empty, and does what is chosen", async () => {
    seed();
    render(<App />);
    const dialog = await openFind();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "Fresh from the farm");
    await userEvent.click(within(dialog).getByRole("button", { name: "Whole words only" }));
    expect(count()).toMatch(/^2 matches/);
    // Replacing with nothing would empty both taglines: nothing happens until it is decided.
    const issues = within(dialog).getByRole("region", { name: "Before replacing" });
    const issue = within(issues).getByRole("group", { name: "2 layers would be left with no text" });
    expect(within(dialog).getByRole("button", { name: "Replace all (2)" })).toBeDisabled();
    expect(dialog).toHaveTextContent("Decide 1 point above to replace.");
    await userEvent.click(within(issue).getByRole("radio", { name: "Delete those layers" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace all (2)" }));
    await waitFor(() => expect(layer("o-tag")).toBeUndefined());
    expect(layer("l-tag")).toBeUndefined();
    expect(words("m-tag")).toBe("Fresh from the Farmhouse");
    expect(within(dialog).getByRole("status", { name: "Result" })).toHaveTextContent("2 empty layers deleted.");
  });

  it("swaps a colour across the layers a search finds, and one font for another everywhere", async () => {
    seed();
    render(<App />);
    const dialog = await openFind();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "peels");
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Replace the text" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Font and colour" }));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Change the colour" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New colour" }), { target: { value: "#cc3300" } });
    // The match is only part of each title, and a layer has one colour: that is put to the user.
    const issue = within(dialog).getByRole("group", { name: "3 layers have other text besides the match" });
    expect(within(dialog).getByRole("button", { name: "Replace all (3)" })).toBeDisabled();
    await userEvent.click(within(issue).getByRole("radio", { name: "Change the colour of the whole layer" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace all (3)" }));
    await waitFor(() => expect(layer("l-title")?.typography.color).toBe("#cc3300"));
    expect(words("l-title")).toBe("Dried Lemon Peels");
    expect(layer("l-tag")?.typography.color).toBe(DEFAULT_TYPOGRAPHY.color);

    // With nothing to find, a font filter finds whole layers: every Arial layer becomes Georgia.
    await userEvent.clear(within(dialog).getByRole("searchbox", { name: "Find" }));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Change the colour" }));
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Only layers in this font" }), "Arial (6)");
    expect(count()).toMatch(/^6 matches on 6 layers in 3 designs/);
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Change the font" }));
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "New font" }), "Georgia (serif)");
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace all (6)" }));
    await waitFor(() => expect(layer("m-tag")?.typography.fontFamily).toBe("Georgia, 'Times New Roman', serif"));
    expect(count()).toBe("No matches.");
    expect(within(dialog).getByRole("status", { name: "Result" })).toHaveTextContent("Changed 6 layers across 3 designs. Font changed on 6.");
  });

  it("opens with its shortcut, which can be changed like the others", async () => {
    seed();
    render(<App />);
    fireEvent.keyDown(document.body, { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole("dialog", { name: "Find and replace" })).toBeInTheDocument();
  });
});

describe("linked layers across designs", () => {
  const typeInContent = async (value: string) => {
    const field = screen.getByLabelText("Content");
    await userEvent.clear(field);
    await userEvent.type(field, value);
  };

  it("links the same layer on every design, then an edit to one changes them all — in one undo step", async () => {
    seed();
    render(<App />);
    await userEvent.click(selectedLayer("Tagline"));
    await menu("Layer", "Linked layers", "Link with the same layer on other designs");
    expect(await screen.findByText(/Linked 1 layer with 2 on other designs\./)).toBeInTheDocument();
    await waitFor(() => expect(layer("o-tag")?.linkId).toBeTruthy());
    expect(layer("l-tag")?.linkId).toBe(layer("o-tag")?.linkId);
    // Linking keeps what each one says today.
    expect(words("m-tag")).toBe("Fresh from the Farmhouse");
    // The row says it is linked, and a bar over the canvas shows where it is in the link.
    expect(screen.getByRole("button", { name: /Tagline is linked to 2 more/ })).toBeInTheDocument();
    expect(screen.getByRole("toolbar", { name: "Linked layer" })).toHaveTextContent("Linked · 1 of 3");

    await typeInContent("Sun-dried");
    await waitFor(() => expect(words("o-tag")).toBe("Sun-dried"));
    expect(words("l-tag")).toBe("Sun-dried");
    expect(words("m-tag")).toBe("Sun-dried");
    // The titles aren't linked.
    expect(words("l-title")).toBe("Dried Lemon Peels");

    await userEvent.click(screen.getByRole("button", { name: "Select Title" }));
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(words("o-tag")).not.toBe("Sun-dried"));
    expect(words("l-tag")).toBe(words("o-tag"));
  });

  it("is optional: with syncing off an edit stays on its own layer, and the links are still there to step through", async () => {
    seed(true);
    render(<App />);
    await userEvent.click(selectedLayer("Tagline"));
    const bar = screen.getByRole("toolbar", { name: "Linked layer" });
    await userEvent.click(within(bar).getByRole("checkbox", { name: "Sync edits" }));
    await typeInContent("Only on Orange");
    await waitFor(() => expect(words("o-tag")).toBe("Only on Orange"));
    expect(words("l-tag")).toBe("Fresh from the farm");

    // Step to the same layer on the next design and change that one alone.
    await userEvent.click(within(bar).getByRole("button", { name: "Next linked layer" }));
    expect(activeTab()).toMatch(/Lemon/);
    expect(selectedLayer("Tagline")).toHaveAttribute("aria-pressed", "true");
    expect(marked()).toBe("l-tag");
    expect(screen.getByRole("toolbar", { name: "Linked layer" })).toHaveTextContent("Linked · 2 of 3");
    await typeInContent("Only on Lemon");
    await waitFor(() => expect(words("l-tag")).toBe("Only on Lemon"));
    expect(words("o-tag")).toBe("Only on Orange");
    expect(words("m-tag")).toBe("Fresh from the Farmhouse");

    // The shortcut steps on, and wraps back to the first.
    fireEvent.keyDown(document.body, { key: "]", code: "BracketRight", altKey: true });
    expect(activeTab()).toMatch(/Lime/);
    fireEvent.keyDown(document.body, { key: "]", code: "BracketRight", altKey: true });
    expect(activeTab()).toMatch(/Orange/);
    fireEvent.keyDown(document.body, { key: "[", code: "BracketLeft", altKey: true });
    expect(activeTab()).toMatch(/Lime/);

    // Back on: only what is edited from now on is carried; the three stay worded differently until then.
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Linked layer" })).getByRole("checkbox", { name: "Sync edits" }));
    expect(words("o-tag")).toBe("Only on Orange");
  });

  it("unlinks a layer, leaving the others linked", async () => {
    seed(true);
    render(<App />);
    await userEvent.click(selectedLayer("Tagline"));
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Linked layer" })).getByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(layer("o-tag")?.linkId).toBeUndefined());
    expect(layer("l-tag")?.linkId).toBe("L");
    expect(screen.queryByRole("toolbar", { name: "Linked layer" })).toBeNull();
    await typeInContent("On its own");
    await waitFor(() => expect(words("o-tag")).toBe("On its own"));
    expect(words("l-tag")).toBe("Fresh from the farm");
  });

  it("Find and Replace on one design asks before it changes linked layers on the others", async () => {
    seed(true);
    render(<App />);
    const dialog = await openFind();
    await userEvent.click(within(dialog).getByRole("button", { name: "This design" }));
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Find" }), "farm");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Replace with" }), "grove");
    const issue = within(dialog).getByRole("group", { name: "2 linked layers on 2 other designs would change too" });
    expect(within(dialog).getByRole("button", { name: "Replace all (1)" })).toBeDisabled();
    await userEvent.click(within(issue).getByRole("radio", { name: "Change only the matched layers; leave their copies as they are" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Replace all (1)" }));
    await waitFor(() => expect(words("o-tag")).toBe("Fresh from the grove"));
    expect(words("l-tag")).toBe("Fresh from the farm");
    expect(words("m-tag")).toBe("Fresh from the Farmhouse");
  });
});
