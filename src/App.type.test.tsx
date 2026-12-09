import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { WORKSPACE_KEY } from "./lib/workspace";
import { PX_PER_MM } from "./lib/units";
import type { AppState, LabelDesign, LabelElement, TextElement, VectorPath } from "./types";

/**
 * The Character panel (character and paragraph settings) and type on a
 * path, driven through the real editor.
 */

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const savedDesign = () => saved()?.designs[0];
const savedText = (name: string) => savedDesign()?.elements.find((e) => e.name === name) as TextElement | undefined;

const TYPOGRAPHY = {
  fontFamily: "Arial, Helvetica, sans-serif",
  fontSize: 12,
  fontWeight: 400,
  italic: false,
  underline: false,
  color: "#000000",
  align: "left",
  verticalAlign: "top",
  letterSpacing: 0,
  lineHeight: 1.25,
  textTransform: "none",
} as const;

const textLayer = (name: string, y: number, extra: Partial<TextElement> = {}): LabelElement =>
  ({
    id: name.toLowerCase(),
    type: "text",
    name,
    x: 5,
    y,
    width: 40,
    height: 10,
    rotation: 0,
    visible: true,
    text: `${name} text`,
    typography: { ...TYPOGRAPHY },
    ...extra,
  }) as LabelElement;

const seed = (elements: LabelElement[] = [], extra: Partial<LabelDesign> = {}) => {
  const design: LabelDesign = {
    id: "d1",
    name: "Type",
    width: 100,
    height: 60,
    unit: "mm",
    background: "#ffffff",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    fonts: [],
    elements,
    ...extra,
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );
};

const setup = async (elements?: LabelElement[], extra?: Partial<LabelDesign>) => {
  seed(elements, extra);
  render(<App />);
  await userEvent.keyboard("{Control>}1{/Control}");
};

const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;
const at = (mm: number) => mm * PX_PER_MM;
const click = (x: number, y: number) => {
  fireEvent.pointerDown(viewport(), { button: 0, clientX: at(x), clientY: at(y) });
  fireEvent.pointerUp(window, { clientX: at(x), clientY: at(y) });
};
/** The Character panel, opened from its title bar in the dock. */
const openCharacterPanel = async () => {
  const section = screen.getByRole("region", { name: "Character panel" });
  if (!section.querySelector("[data-character-panel]")) {
    await userEvent.click(section.querySelector("button[aria-expanded]") as HTMLElement);
  }
  return within(document.querySelector("[data-character-panel]") as HTMLElement);
};

const setNumber = (input: HTMLElement, value: number) => {
  fireEvent.change(input, { target: { value: String(value) } });
  fireEvent.blur(input);
};

const guide: VectorPath = {
  subpaths: [{ points: [{ x: 10, y: 30 }, { x: 70, y: 30 }], closed: false, op: "combine" }],
};
const withPath = () => setup([], { paths: [{ id: "p1", name: "Guide", path: guide }] });

/** The path the label draws a type layer along. */
const drawnPath = () => document.querySelector(".canvas-viewport [data-type-on-path] defs path")?.getAttribute("d");

afterEach(() => vi.restoreAllMocks());

describe("Character panel", () => {
  it("edits every character and paragraph setting of the selected text layer", async () => {
    await setup([textLayer("Title", 5)]);
    await userEvent.click(screen.getByRole("button", { name: "Select Title" }));
    const panel = await openCharacterPanel();
    expect(panel.getByRole("status")).toHaveTextContent("Editing Title.");

    setNumber(panel.getByLabelText(/^Tracking/), 2.5);
    setNumber(panel.getByLabelText(/^Line height/), 1.6);
    setNumber(panel.getByLabelText(/^Baseline shift/), -1);
    await userEvent.click(panel.getByRole("button", { name: "Bold" }));
    await userEvent.click(panel.getByRole("button", { name: "Strikethrough" }));
    await userEvent.click(panel.getByRole("button", { name: "Small caps" }));
    await userEvent.click(panel.getByRole("button", { name: "Centre" }));
    setNumber(panel.getByLabelText(/^Indent left/), 4);
    setNumber(panel.getByLabelText(/^Space after/), 3);

    await waitFor(() =>
      expect(savedText("Title")?.typography).toMatchObject({
        letterSpacing: 2.5,
        lineHeight: 1.6,
        baselineShift: -1,
        fontWeight: 700,
        strikethrough: true,
        smallCaps: true,
        align: "center",
        indentLeft: 4,
        spaceAfter: 3,
      })
    );
    expect(panel.getByRole("button", { name: "Strikethrough" })).toHaveAttribute("aria-pressed", "true");

    // Switched back off, a setting is stored as unset again.
    await userEvent.click(panel.getByRole("button", { name: "Strikethrough" }));
    await waitFor(() => expect(savedText("Title")?.typography).not.toHaveProperty("strikethrough"));
  });

  it("draws the settings on the label, and leaves an untouched layer's markup as it was", async () => {
    await setup([textLayer("Plain", 5), textLayer("Styled", 20, { text: "One\nTwo", typography: { ...TYPOGRAPHY, strikethrough: true, spaceAfter: 3, indentFirst: 5 } })]);
    const layers = [...document.querySelectorAll<HTMLElement>(".canvas-viewport div")].filter((d) => d.style.whiteSpace === "pre-wrap");
    const plain = layers.find((d) => d.textContent === "Plain text")!;
    expect(plain.children).toHaveLength(1);
    expect(plain.firstElementChild?.getAttribute("style")).toBeNull();
    expect(plain.style.textDecoration).toBe("none");

    const styled = layers.find((d) => d.textContent === "OneTwo")!;
    expect(styled.style.textDecoration).toBe("line-through");
    const paragraphs = [...styled.children] as HTMLElement[];
    expect(paragraphs.map((p) => p.textContent)).toEqual(["One", "Two"]);
    expect(paragraphs[0].style.marginBottom).toBe("3pt");
    expect(paragraphs[1].style.textIndent).toBe("5pt");
  });

  it("restyles every selected type layer at once, as one undo step", async () => {
    await setup([textLayer("First", 5), textLayer("Second", 20)]);
    await userEvent.click(screen.getByRole("button", { name: "Select First" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "Select Second" }), { button: 0, shiftKey: true });
    fireEvent.pointerUp(window);
    const panel = await openCharacterPanel();
    expect(panel.getByRole("status")).toHaveTextContent("2 type layers");

    await userEvent.click(panel.getByRole("button", { name: "Italic" }));
    await waitFor(() => expect(savedText("First")?.typography.italic).toBe(true));
    expect(savedText("Second")?.typography.italic).toBe(true);

    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(savedText("First")?.typography.italic).toBe(false));
    expect(savedText("Second")?.typography.italic).toBe(false);
  });

  it("with no type layer selected it styles the next text the Type tool places", async () => {
    await setup([]);
    const panel = await openCharacterPanel();
    expect(panel.getByRole("status")).toHaveTextContent("No type layer selected");
    setNumber(panel.getByLabelText(/^Tracking/), 3);
    await userEvent.click(panel.getByRole("button", { name: "Underline" }));
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "{}").toolDefaults.text).toMatchObject({ letterSpacing: 3, underline: true })
    );

    await userEvent.keyboard("t");
    click(20, 20);
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(1));
    expect((savedDesign()?.elements[0] as TextElement).typography).toMatchObject({ letterSpacing: 3, underline: true });
  });

  it("opens from the Type tool's options bar", async () => {
    await setup([]);
    expect(document.querySelector("[data-character-panel]")).toBeNull();
    await userEvent.keyboard("t");
    await userEvent.click(screen.getByRole("button", { name: "Character…" }));
    expect(document.querySelector("[data-character-panel]")).not.toBeNull();
  });
});

describe("Type on a path", () => {
  const activatePath = async () => {
    await userEvent.keyboard("p");
    await userEvent.click(within(screen.getByRole("listbox", { name: "Paths" })).getByRole("option", { name: "Guide" }));
  };
  const leaveContentField = () => (document.activeElement as HTMLElement | null)?.blur();

  it("a click on the path with the Type tool sets type along it; a click elsewhere is point text", async () => {
    await withPath();
    await activatePath();
    await userEvent.keyboard("t");
    await userEvent.click(screen.getByRole("button", { name: "Align text left" }));
    click(40, 30.5);
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(1));
    const el = savedDesign()?.elements[0] as TextElement;
    expect(el.textMode).toBeUndefined();
    // Anchored where the click landed, half way along.
    expect(el.textPath?.offset).toBeCloseTo(50, 0);
    expect(el).toMatchObject({ x: 10, width: 60 });
    // The layer has its own copy: the Paths panel's path is as it was.
    expect(savedDesign()?.paths?.[0].path).toEqual(guide);

    const drawn = document.querySelector(".canvas-viewport [data-type-on-path] textPath");
    expect(drawn?.textContent).toBe("New text");
    expect(drawn?.getAttribute("startOffset")).toBe(`${el.textPath?.offset}%`);
    expect(drawn?.parentElement?.getAttribute("text-anchor")).toBe("start");
    // A flat path still has a sliver of a box; the path runs through its middle.
    expect(drawnPath()).toBe("M0 0.025 L60 0.025");

    leaveContentField();
    click(40, 50);
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(2));
    expect((savedDesign()?.elements[1] as TextElement).textMode).toBe("point");
  });

  it("nudging the layer's path with Direct Selection reflows the type as it moves", async () => {
    await withPath();
    await activatePath();
    await userEvent.keyboard("t");
    click(40, 30);
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(1));
    leaveContentField();

    // The layer's own path is the active one, listed in the Paths panel.
    expect(within(screen.getByRole("listbox", { name: "Paths" })).getByRole("option", { name: "Text Type Path" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Shift>}A{/Shift}");
    expect(screen.getByRole("button", { name: "Direct selection tool" })).toHaveAttribute("aria-pressed", "true");

    // Mid-drag the label already draws the type along the moved path.
    fireEvent.pointerDown(viewport(), { button: 0, clientX: at(70), clientY: at(30) });
    fireEvent.pointerMove(window, { clientX: at(70), clientY: at(40) });
    await waitFor(() => expect(drawnPath()).toBe("M0 0 L60 10"));
    fireEvent.pointerMove(window, { clientX: at(70), clientY: at(50) });
    fireEvent.pointerUp(window, { clientX: at(70), clientY: at(50) });
    await waitFor(() => expect(drawnPath()).toBe("M0 0 L60 20"));

    const before = (savedDesign()?.elements[0] as TextElement).typography.fontSize;
    await waitFor(() => expect(savedDesign()?.elements[0]).toMatchObject({ x: 10, y: 30, width: 60, height: 20 }));
    const el = savedDesign()?.elements[0] as TextElement;
    // The type keeps its size. Centred (the Type tool's default), it sits on the middle of the path.
    expect(el.typography.fontSize).toBe(before);
    expect(el.textPath?.offset).toBeUndefined();
    expect(document.querySelector(".canvas-viewport [data-type-on-path] textPath")?.getAttribute("startOffset")).toBe("50%");
    expect(savedDesign()?.paths?.[0].path).toEqual(guide);
  });

  it("position, flip and release are in the Properties panel", async () => {
    const onPath = textLayer("Arc", 30, {
      x: 10,
      width: 60,
      height: 0.05,
      textPath: { path: { subpaths: [{ points: [{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }], closed: false, op: "combine" }] }, offset: 20 },
    });
    await setup([onPath]);
    await userEvent.click(screen.getByRole("button", { name: "Select Arc" }));
    await userEvent.click(screen.getByRole("tab", { name: "Text" }));
    expect(screen.queryByRole("group", { name: "Text box" })).toBeNull();

    fireEvent.change(screen.getByLabelText("Position on path"), { target: { value: "60" } });
    await waitFor(() => expect(savedText("Arc")?.textPath?.offset).toBe(60));
    await userEvent.click(screen.getByRole("switch", { name: "Flip to the other side" }));
    await waitFor(() => expect(savedText("Arc")?.textPath?.flip).toBe(true));
    expect(document.querySelector(".canvas-viewport [data-type-on-path] textPath")?.getAttribute("startOffset")).toBe("40%");

    await userEvent.click(screen.getByRole("button", { name: "Release from path" }));
    await waitFor(() => expect(savedText("Arc")?.textPath).toBeUndefined());
    expect(savedText("Arc")?.textMode).toBe("point");
    expect(savedText("Arc")?.text).toBe("Arc text");
    expect(document.querySelector(".canvas-viewport [data-type-on-path]")).toBeNull();
  });

  it("Set Type on Path in the Paths panel's menu does the same without a click on the canvas", async () => {
    await withPath();
    await activatePath();
    fireEvent.contextMenu(within(screen.getByRole("listbox", { name: "Paths" })).getByRole("option", { name: "Guide" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Set Type on Path" }));
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(1));
    const el = savedDesign()?.elements[0] as TextElement;
    expect(el.textPath?.path.subpaths[0].points).toHaveLength(2);
    expect(el.textPath?.offset).toBeUndefined();
  });
});
