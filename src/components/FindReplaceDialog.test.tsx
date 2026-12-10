import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import FindReplaceDialog from "./FindReplaceDialog";
import type { ReplaceOutcome } from "../lib/findReplace";
import { DEFAULT_PRINT, DEFAULT_TYPOGRAPHY } from "../lib/defaults";
import { defaultStyle } from "../lib/layerStyle";
import type { CustomFont, LabelDesign, LabelElement, PrintSettings, TextElement } from "../types";

/**
 * The Find and Replace window on its own, for the cases that need a machine
 * the tests don't have: a font that isn't installed, an uploaded font another
 * design doesn't carry, and the other things it asks about before replacing.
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
const design = (id: string, name: string, elements: LabelElement[], extra: Partial<LabelDesign> = {}): LabelDesign => ({
  id,
  name,
  width: 100,
  height: 50,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  elements,
  ...extra,
});

const brand: CustomFont = { id: "f1", family: "Brand Sans", src: "data:font/woff2;base64,AAAA", weight: "400", style: "normal" };
const project = (): LabelDesign[] => [
  design("a", "Orange", [text("a1", "Title", "Peels"), text("a2", "Tagline", "Zesty peels", { y: 30 })], { fonts: [brand] }),
  design("b", "Lemon", [text("b1", "Title", "Peels")]),
];

/** The window over a project it can change, as the editor would host it. */
const Host = ({ initial, print, installed, onApplied }: { initial: LabelDesign[]; print?: PrintSettings; installed: (f: string) => boolean; onApplied: (o: ReplaceOutcome) => void }) => {
  const [designs, setDesigns] = useState(initial);
  return (
    <FindReplaceDialog
      designs={designs}
      activeId="a"
      print={print ?? DEFAULT_PRINT}
      isAvailable={installed}
      onJump={() => {}}
      onHighlight={() => {}}
      onApply={(outcome) => {
        onApplied(outcome);
        setDesigns(outcome.designs);
        return true;
      }}
      onClose={() => {}}
    />
  );
};

const open = (opts: { designs?: LabelDesign[]; print?: PrintSettings; installed?: (f: string) => boolean } = {}) => {
  const applied = vi.fn<(o: ReplaceOutcome) => void>();
  render(<Host initial={opts.designs ?? project()} print={opts.print} installed={opts.installed ?? (() => true)} onApplied={applied} />);
  const dialog = within(screen.getByRole("dialog", { name: "Find and replace" }));
  return { dialog, applied, last: () => applied.mock.calls.at(-1)?.[0] as ReplaceOutcome };
};
const find = (dialog: ReturnType<typeof within>, value: string) => userEvent.type(dialog.getByRole("searchbox", { name: "Find" }), value);
const fontOf = (o: ReplaceOutcome, id: string) => (o.designs.flatMap((d) => d.elements).find((e) => e.id === id) as TextElement).typography.fontFamily;

const changeFontTo = async (dialog: ReturnType<typeof within>, option: string, other?: string) => {
  await userEvent.click(dialog.getByRole("checkbox", { name: "Replace the text" }));
  await userEvent.click(dialog.getByRole("button", { name: "Font and colour" }));
  await userEvent.click(dialog.getByRole("checkbox", { name: "Change the font" }));
  await userEvent.selectOptions(dialog.getByRole("combobox", { name: "New font" }), option);
  if (other !== undefined) await userEvent.type(dialog.getByRole("textbox", { name: "Font name" }), other);
};

describe("switching to a font that isn't installed", () => {
  it("says so in the window and waits for a choice instead of quietly falling back", async () => {
    const { dialog, applied, last } = open({ installed: (f) => f !== "Futura" });
    await find(dialog, "Peels");
    await userEvent.click(dialog.getByRole("button", { name: "Whole words only" }));
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    await changeFontTo(dialog, "Another font…", "Futura");
    const issue = within(dialog.getByRole("group", { name: "“Futura” isn’t installed on this computer" }));
    expect(dialog.getByRole("region", { name: "Before replacing" })).toHaveTextContent("2 layers would be set in a font that can’t be drawn here");
    const all = dialog.getByRole("button", { name: "Replace all (2)" });
    expect(all).toBeDisabled();
    expect(dialog.getByRole("button", { name: "Replace" })).toBeDisabled();
    expect(applied).not.toHaveBeenCalled();

    await userEvent.click(issue.getByRole("radio", { name: /^Use it anyway/ }));
    await userEvent.click(all);
    expect(last().fontChanged).toBe(2);
    expect(fontOf(last(), "a1")).toBe('"Futura", sans-serif');
    expect(dialog.getByRole("status", { name: "Result" })).toHaveTextContent("Changed 2 layers across 2 designs. Font changed on 2.");
  });

  it("can leave the font alone and still make the rest of the replace", async () => {
    const { dialog, last } = open({ installed: (f) => f !== "Futura" });
    await find(dialog, "Peels");
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "Replace with" }), "Zest");
    await userEvent.click(dialog.getByRole("button", { name: "Font and colour" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Change the font" }));
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "New font" }), "Another font…");
    await userEvent.type(dialog.getByRole("textbox", { name: "Font name" }), "Futura");
    await userEvent.click(within(dialog.getByRole("group", { name: /isn’t installed/ })).getByRole("radio", { name: "Leave the font of these layers as it is" }));
    await userEvent.click(dialog.getByRole("button", { name: "Replace all (2)" }));
    expect(last()).toMatchObject({ replaced: 2, fontChanged: 0 });
    expect(fontOf(last(), "a1")).toBe(DEFAULT_TYPOGRAPHY.fontFamily);
  });

  it("asks again when the font is changed, and nothing when the new one is installed", async () => {
    const { dialog } = open({ installed: (f) => !f.startsWith("Futura") });
    await find(dialog, "Peels");
    await userEvent.click(dialog.getByRole("button", { name: "Whole words only" }));
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    await changeFontTo(dialog, "Another font…", "Futura");
    await userEvent.click(within(dialog.getByRole("group", { name: /isn’t installed/ })).getByRole("radio", { name: /^Use it anyway/ }));
    expect(dialog.getByRole("button", { name: "Replace all (2)" })).toBeEnabled();
    // A different missing font is a different question.
    await userEvent.type(dialog.getByRole("textbox", { name: "Font name" }), " Bold");
    expect(dialog.getByRole("group", { name: "“Futura Bold” isn’t installed on this computer" })).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Replace all (2)" })).toBeDisabled();
    await userEvent.selectOptions(dialog.getByRole("combobox", { name: "New font" }), "Georgia (serif)");
    expect(dialog.queryByRole("region", { name: "Before replacing" })).toBeNull();
    expect(dialog.getByRole("button", { name: "Replace all (2)" })).toBeEnabled();
  });

  it("rejects a font name it couldn't store", async () => {
    const { dialog } = open();
    await find(dialog, "Peels");
    await changeFontTo(dialog, "Another font…", "x; display:none");
    expect(dialog.getByRole("alert")).toHaveTextContent("A font name can have letters, digits, spaces and hyphens.");
    expect(dialog.getByRole("button", { name: /^Replace all/ })).toBeDisabled();
  });
});

describe("other things it asks about", () => {
  it("an uploaded font that another design doesn't carry can be copied into it", async () => {
    const { dialog, last } = open();
    await find(dialog, "Peels");
    await userEvent.click(dialog.getByRole("button", { name: "Whole words only" }));
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    await changeFontTo(dialog, "Brand Sans (uploaded)");
    const issue = within(dialog.getByRole("group", { name: "“Brand Sans” is an uploaded font that one design doesn’t have" }));
    expect(dialog.getByRole("region", { name: "Before replacing" })).toHaveTextContent("It was uploaded to “Orange”. “Lemon” doesn’t carry it");
    await userEvent.click(issue.getByRole("radio", { name: "Copy the font into that design, so it travels with it" }));
    await userEvent.click(dialog.getByRole("button", { name: "Replace all (2)" }));
    expect(last().designs[1].fonts?.map((f) => f.family)).toEqual(["Brand Sans"]);
    expect(dialog.getByRole("status", { name: "Result" })).toHaveTextContent("Font copied into 1 design.");
  });

  it("a colour that an overlay style would hide", async () => {
    const designs = project();
    designs[0].elements[0] = text("a1", "Title", "Peels", { layerStyle: { colorOverlay: { ...defaultStyle("colorOverlay"), color: "#00ff00" } } });
    const { dialog, last } = open({ designs });
    await find(dialog, "Peels");
    await userEvent.click(dialog.getByRole("button", { name: "Whole words only" }));
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Replace the text" }));
    await userEvent.click(dialog.getByRole("button", { name: "Font and colour" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Change the colour" }));
    fireEvent.change(dialog.getByRole("textbox", { name: "New colour" }), { target: { value: "#112233" } });
    const issue = within(dialog.getByRole("group", { name: "1 layer has an overlay style covering the text colour" }));
    await userEvent.click(issue.getByRole("radio", { name: "Change the text colour and set the Color Overlay to the new colour too" }));
    await userEvent.click(dialog.getByRole("button", { name: "Replace all (2)" }));
    expect(last().designs[0].elements[0]).toMatchObject({ typography: { color: "#112233" }, layerStyle: { colorOverlay: { color: "#112233" } } });
  });

  it("a layer that prints from a spreadsheet column", async () => {
    const print: PrintSettings = { ...DEFAULT_PRINT, data: { fileName: "batches.csv", designId: "a", columns: ["Title"], rows: [["Row"]], mapping: { a1: 0 } } };
    const { dialog, last } = open({ print });
    await find(dialog, "Peels");
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    await userEvent.type(dialog.getByRole("textbox", { name: "Replace with" }), "Zest");
    const issue = within(dialog.getByRole("group", { name: "1 layer is filled from a spreadsheet when printing" }));
    await userEvent.click(issue.getByRole("radio", { name: "Skip these layers" }));
    await userEvent.click(dialog.getByRole("button", { name: "Replace all (2)" }));
    expect(last()).toMatchObject({ replaced: 1, skipped: 1 });
    expect(dialog.getByRole("status", { name: "Result" })).toHaveTextContent("Replaced 1 match on 1 layer. 1 layer skipped.");
  });

  it("replacing one linked match on its own, when replacing them all would raise nothing", async () => {
    const designs = [
      design("a", "Orange", [text("a1", "Tagline", "From the farm", { linkId: "L" })]),
      design("b", "Lemon", [text("b1", "Tagline", "From the farm", { linkId: "L" })]),
    ];
    const { dialog, last } = open({ designs });
    await find(dialog, "farm");
    await userEvent.type(dialog.getByRole("textbox", { name: "Replace with" }), "grove");
    // Every copy is a match, so Replace all needs no decision — but Replace on one would change the other through the link.
    expect(dialog.getByRole("button", { name: "Replace all (2)" })).toBeEnabled();
    expect(dialog.getByRole("button", { name: "Replace" })).toBeDisabled();
    const issue = within(dialog.getByRole("group", { name: /1 linked layer on 1 other design would change too/ }));
    expect(dialog.getByRole("region", { name: "Before replacing" })).toHaveTextContent("when replacing this match alone");
    await userEvent.click(issue.getByRole("radio", { name: "Change only the matched layers; leave their copies as they are" }));
    await userEvent.click(dialog.getByRole("button", { name: "Replace" }));
    expect([...last().localIds]).toEqual(["a1"]);
  });
});

describe("when nothing is found", () => {
  it("points to matches on other designs, and explains match case against text shown in capitals", async () => {
    const designs = [
      design("a", "Orange", [text("a1", "Title", "Orange", { typography: { ...DEFAULT_TYPOGRAPHY, textTransform: "uppercase" } })]),
      design("b", "Lemon", [text("b1", "Title", "Lemon zest")]),
    ];
    const { dialog } = open({ designs });
    await userEvent.click(dialog.getByRole("button", { name: "This design" }));
    await find(dialog, "zest");
    expect(dialog.getByRole("status", { name: "Matches found" })).toHaveTextContent("No matches.");
    await userEvent.click(dialog.getByRole("button", { name: "Search all designs" }));
    expect(dialog.getByRole("status", { name: "Matches found" })).toHaveTextContent("1 match on 1 layer in 1 design");

    await userEvent.clear(dialog.getByRole("searchbox", { name: "Find" }));
    await find(dialog, "ORANGE");
    await userEvent.click(dialog.getByRole("button", { name: "Match case" }));
    expect(dialog.getByRole("status", { name: "Matches found" })).toHaveTextContent("No matches.");
    expect(screen.getByText(/Match case compares the text as it was typed\. 1 layer is set to show in capitals/)).toBeInTheDocument();
  });
});
