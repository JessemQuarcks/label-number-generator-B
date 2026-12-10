import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PresetLibraryDialog from "./PresetLibraryDialog";
import { addPreset, getLibrary, presetsOf } from "../lib/presets/library";
import { DEFAULT_BRUSH } from "../lib/brush";
import { defaultStyle } from "../lib/layerStyle";
import { saveStrokePreset } from "../lib/styleDefaults";
import { saveUserPreset } from "../lib/cameraRawPresets";

/**
 * The preset library dialog: browsing and searching every kind in one list,
 * renaming, deleting, grouping, exporting a set, and importing one — with
 * each name clash shown and decided before anything changes.
 */

// The dialog lists every preset, so walking it with userEvent takes a while in jsdom.
vi.setConfig({ testTimeout: 30_000 });

const gradient = (...colors: string[]) => ({ stops: colors.map((color, i) => ({ offset: i / (colors.length - 1), color })) });

const seed = () => {
  addPreset("brush", "Soft forty", { ...DEFAULT_BRUSH, size: 40, hardness: 0 });
  addPreset("gradient", "Dusk", gradient("#110033", "#ff8800"));
  addPreset("gradient", "Dawn", gradient("#ffeecc", "#88aaff"));
  addPreset("layerStyle", "Soft glow", { outerGlow: defaultStyle("outerGlow") });
  saveStrokePreset("Thick red", { ...defaultStyle("stroke"), color: "#ff0000", size: 2 });
  saveUserPreset("Punchy", { basic: { contrast: 30 } } as never);
};

const open = () => {
  const onSaveFile = vi.fn();
  const onClose = vi.fn();
  render(<PresetLibraryDialog onClose={onClose} onSaveFile={onSaveFile} />);
  return { onSaveFile, onClose, dialog: screen.getByRole("dialog", { name: "Preset library" }) };
};

/** The names of the user's presets on screen, in order (built-ins are in their own list). */
const listed = () =>
  screen
    .getAllByRole("listitem")
    .filter((li) => !li.closest('[aria-label="Built-in presets"]'))
    .map((li) => li.getAttribute("aria-label"));
const item = (name: string) => screen.getByRole("listitem", { name });
const gradientNames = () => presetsOf(getLibrary(), "gradient").map((p) => p.name);

const setFile = (presets: unknown, name = "set.presets.json") => new File([typeof presets === "string" ? presets : JSON.stringify({ presets })], name, { type: "application/json" });
const importFiles = async (...files: File[]) => {
  fireEvent.change(screen.getByLabelText("Preset set files"), { target: { files } });
  return screen.findByRole("region", { name: "Import presets" });
};

describe("browsing", () => {
  it("lists every kind in one place, with the built-in ones for reference", async () => {
    seed();
    open();
    expect(listed()).toEqual(["Soft forty", "Dusk", "Dawn", "Soft glow", "Thick red", "Punchy"]);
    expect(screen.getByRole("button", { name: "All (6)" })).toHaveAttribute("aria-pressed", "true");
    expect(within(item("Soft forty")).getByText(/Brushes · Round · 40 px · hardness 0%/)).toBeInTheDocument();
    expect(within(item("Soft glow")).getByText(/Layer styles · Outer Glow/)).toBeInTheDocument();
    // Built-in presets are there to browse, but can't be changed.
    const builtIn = screen.getByRole("list", { name: "Built-in presets" });
    expect(within(builtIn).getByRole("listitem", { name: "Hard round" })).toBeInTheDocument();
    expect(within(builtIn).queryByRole("button")).toBeNull();
    expect(within(builtIn).queryByRole("checkbox")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Gradients (2)" }));
    expect(listed()).toEqual(["Dusk", "Dawn"]);
  });

  it("filters by name as you type", async () => {
    seed();
    open();
    const search = screen.getByRole("searchbox", { name: "Search presets" });
    await userEvent.type(search, "d");
    expect(listed()).toEqual(["Dusk", "Dawn", "Thick red"]);
    await userEvent.type(search, "u");
    expect(listed()).toEqual(["Dusk"]);
    expect(screen.getByText(/Showing 1 of 6 presets of your own/)).toBeInTheDocument();
    await userEvent.type(search, "zzz");
    expect(screen.getByText("None of your presets match.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(listed()).toHaveLength(6);
  });

  it("says where presets come from when there are none yet", () => {
    open();
    expect(screen.getByText(/You haven’t saved any presets yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export all" })).toBeDisabled();
  });
});

describe("managing", () => {
  it("renames, refusing a name another preset of that kind has", async () => {
    seed();
    open();
    await userEvent.click(screen.getByRole("button", { name: "Rename Dusk" }));
    const field = screen.getByRole("textbox", { name: "New name for Dusk" });
    await userEvent.clear(field);
    await userEvent.type(field, "dawn{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("There is already a gradient preset called “Dawn”.");
    expect(gradientNames()).toEqual(["Dusk", "Dawn"]);
    await userEvent.clear(screen.getByRole("textbox", { name: "New name for Dusk" }));
    await userEvent.type(screen.getByRole("textbox", { name: "New name for Dusk" }), "Twilight{Enter}");
    expect(gradientNames()).toEqual(["Twilight", "Dawn"]);
    expect(item("Twilight")).toBeInTheDocument();
  });

  it("deletes one or several, after asking", async () => {
    seed();
    open();
    await userEvent.click(screen.getByRole("button", { name: "Delete Dusk" }));
    const confirm = screen.getByRole("alertdialog");
    expect(confirm).toHaveTextContent("Delete “Dusk”? This can’t be undone.");
    await userEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(gradientNames()).toEqual(["Dusk", "Dawn"]);

    await userEvent.click(screen.getByRole("checkbox", { name: "Select Dusk" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Punchy" }));
    await userEvent.click(screen.getByRole("button", { name: "Delete selected" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Delete 2 presets?");
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    expect(listed()).toEqual(["Soft forty", "Dawn", "Soft glow", "Thick red"]);
    expect(screen.getByRole("status")).toHaveTextContent("Deleted 2 presets.");
  });

  it("files presets of any kind into groups, and renames and removes groups", async () => {
    seed();
    open();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Dusk" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Soft forty" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Move selected to group" }), "New group…");
    await userEvent.type(screen.getByRole("textbox", { name: "New group name" }), "Vintage{Enter}");
    const vintage = () => screen.getByRole("region", { name: "Vintage" });
    expect(within(vintage()).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Soft forty", "Dusk"]);
    expect(getLibrary().groups).toEqual(["Vintage"]);

    // Another one moved in from the list of groups.
    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Punchy" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Move selected to group" }), "Vintage");
    expect(within(vintage()).getAllByRole("listitem")).toHaveLength(3);

    await userEvent.click(screen.getByRole("button", { name: "Rename group Vintage" }));
    const field = screen.getByRole("textbox", { name: "New name for group Vintage" });
    await userEvent.clear(field);
    await userEvent.type(field, "Retro{Enter}");
    expect(within(screen.getByRole("region", { name: "Retro" })).getAllByRole("listitem")).toHaveLength(3);

    await userEvent.click(screen.getByRole("button", { name: "Delete group Retro" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Its presets are kept, ungrouped.");
    await userEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete group" }));
    expect(getLibrary().groups).toEqual([]);
    expect(listed()).toHaveLength(6);
  });
});

describe("exporting", () => {
  it("saves the selected presets as a named set", async () => {
    seed();
    const { onSaveFile } = open();
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Dusk" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Thick red" }));
    await userEvent.click(screen.getByRole("button", { name: "Export selected" }));
    const name = screen.getByRole("textbox", { name: "Set name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Evening pack");
    await userEvent.click(screen.getByRole("button", { name: "Save file" }));
    expect(onSaveFile).toHaveBeenCalledTimes(1);
    const [text, filename] = onSaveFile.mock.calls[0];
    expect(filename).toBe("Evening pack.presets.json");
    const set = JSON.parse(text);
    expect(set).toMatchObject({ format: "label-number-generator/preset-set", name: "Evening pack" });
    expect(set.presets.map((p: { kind: string; name: string }) => [p.kind, p.name])).toEqual([
      ["gradient", "Dusk"],
      ["stroke", "Thick red"],
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Exported 2 presets to “Evening pack.presets.json”.");
  });

  it("exports everything, or just what the search shows", async () => {
    seed();
    const { onSaveFile } = open();
    await userEvent.click(screen.getByRole("button", { name: "Export all" }));
    await userEvent.click(screen.getByRole("button", { name: "Save file" }));
    expect(JSON.parse(onSaveFile.mock.calls[0][0]).presets).toHaveLength(6);
    await userEvent.type(screen.getByRole("searchbox", { name: "Search presets" }), "da");
    await userEvent.click(screen.getByRole("button", { name: "Export shown (1)" }));
    await userEvent.click(screen.getByRole("button", { name: "Save file" }));
    expect(JSON.parse(onSaveFile.mock.calls[1][0]).presets.map((p: { name: string }) => p.name)).toEqual(["Dawn"]);
  });
});

describe("importing", () => {
  it("adds new presets after showing what will happen", async () => {
    seed();
    open();
    const review = await importFiles(setFile([{ kind: "gradient", name: "Noon", group: "Skies", data: gradient("#ffffff", "#ffee00") }]));
    expect(within(review).getAllByRole("status")[0]).toHaveTextContent("1 new");
    // Nothing has changed yet.
    expect(gradientNames()).toEqual(["Dusk", "Dawn"]);
    await userEvent.click(within(review).getByRole("button", { name: "Import" }));
    expect(gradientNames()).toEqual(["Dusk", "Dawn", "Noon"]);
    expect(screen.getByRole("status")).toHaveTextContent("Import finished: 1 added.");
    expect(within(screen.getByRole("region", { name: "Skies" })).getByRole("listitem", { name: "Noon" })).toBeInTheDocument();
  });

  it("shows each clash and waits for a choice: replace, keep both under another name, or skip", async () => {
    seed();
    open();
    const review = await importFiles(
      setFile([
        { kind: "gradient", name: "Dusk", data: gradient("#ff0000", "#00ff00") },
        { kind: "gradient", name: "Dawn", data: gradient("#ff0000", "#0000ff") },
        { kind: "brush", name: "Soft forty", data: { ...DEFAULT_BRUSH, size: 99 } },
        { kind: "gradient", name: "Noon", data: gradient("#ffffff", "#ffee00") },
      ])
    );
    expect(within(review).getAllByRole("status")[0]).toHaveTextContent("1 new · 3 conflicts to decide");
    const conflicts = within(review).getByRole("region", { name: "Conflicts" });
    expect(conflicts).toHaveTextContent("3 incoming presets have the same name as one of yours, with different settings.");
    const brush = within(conflicts).getByRole("listitem", { name: "Soft forty (brush)" });
    expect(brush).toHaveTextContent("Yours: Round · 40 px · hardness 0%");
    expect(brush).toHaveTextContent("Incoming: Round · 99 px · hardness 80%");

    // It won't go ahead on its own.
    const go = within(review).getByRole("button", { name: "Import" });
    expect(go).toBeDisabled();
    expect(review).toHaveTextContent("3 conflicts still need a choice.");

    await userEvent.click(within(within(conflicts).getByRole("listitem", { name: "Dusk (gradient)" })).getByRole("radio", { name: "Replace" }));
    await userEvent.click(within(within(conflicts).getByRole("listitem", { name: "Dawn (gradient)" })).getByRole("radio", { name: "Keep both" }));
    await userEvent.click(within(brush).getByRole("radio", { name: "Skip" }));
    expect(review).toHaveTextContent("Ready: 2 to add, 1 to replace.");

    // Keeping both gives the incoming one a free name, which can be changed — but not to one that's taken.
    const rename = within(conflicts).getByRole("textbox", { name: "New name for the incoming Dawn (gradient)" });
    expect(rename).toHaveValue("Dawn (2)");
    await userEvent.clear(rename);
    await userEvent.type(rename, "noon");
    expect(within(conflicts).getByRole("alert")).toHaveTextContent("“noon” is already taken by another gradient preset.");
    expect(go).toBeDisabled();
    await userEvent.clear(rename);
    await userEvent.type(rename, "Dawn from the pack");
    expect(go).toBeEnabled();
    expect(gradientNames()).toEqual(["Dusk", "Dawn"]);

    await userEvent.click(go);
    expect(gradientNames()).toEqual(["Dusk", "Dawn", "Noon", "Dawn from the pack"]);
    const lib = presetsOf(getLibrary(), "gradient");
    expect(lib[0].data.stops[0].color).toBe("#ff0000"); // replaced
    expect(lib[1].data.stops[0].color).toBe("#ffeecc"); // kept
    expect(presetsOf(getLibrary(), "brush")[0].data.size).toBe(40); // skipped
    expect(screen.getByRole("status")).toHaveTextContent("Import finished: 2 added, 1 replaced, 1 skipped.");
  });

  it("decides fifty conflicts at once with apply to all, and one can still be changed after", async () => {
    for (let i = 0; i < 50; i++) addPreset("gradient", `G${i}`, gradient("#000000", "#ffffff"));
    open();
    const review = await importFiles(setFile(Array.from({ length: 50 }, (_, i) => ({ kind: "gradient", name: `G${i}`, data: gradient("#ff0000", "#00ff00") }))));
    const all = within(review).getByRole("group", { name: "Apply to all conflicts" });
    await userEvent.click(within(all).getByRole("button", { name: "Keep both all" }));
    expect(review).toHaveTextContent("Ready: 50 to add, 0 to replace.");
    await userEvent.click(within(all).getByRole("button", { name: "Replace all" }));
    expect(review).toHaveTextContent("Ready: 0 to add, 50 to replace.");
    await userEvent.click(within(within(review).getByRole("listitem", { name: "G7 (gradient)" })).getByRole("radio", { name: "Skip" }));
    await userEvent.click(within(review).getByRole("button", { name: "Import" }));
    const lib = presetsOf(getLibrary(), "gradient");
    expect(lib).toHaveLength(50);
    expect(lib.filter((p) => p.data.stops[0].color === "#ff0000")).toHaveLength(49);
    expect(lib[7].data.stops[0].color).toBe("#000000");
    expect(screen.getByRole("status")).toHaveTextContent("Import finished: 49 replaced, 1 skipped.");
  });

  it("cancelling an import changes nothing", async () => {
    seed();
    open();
    const review = await importFiles(setFile([{ kind: "gradient", name: "Dusk", data: gradient("#ff0000", "#00ff00") }]));
    await userEvent.click(within(review).getByRole("button", { name: "Replace all" }));
    await userEvent.click(within(review).getByRole("button", { name: "Cancel import" }));
    expect(presetsOf(getLibrary(), "gradient")[0].data.stops[0].color).toBe("#110033");
    expect(listed()).toHaveLength(6);
  });

  it("takes what it can from a messy import and lists the rest, instead of falling over", async () => {
    seed();
    open();
    const review = await importFiles(
      setFile("<html>this is not a preset file</html>", "page.json"),
      setFile("", "empty.json"),
      setFile(
        [
          { kind: "gradient", name: "Good", data: gradient("#000000", "#ffffff") },
          { kind: "gradient", name: "Dusk", data: gradient("#110033", "#ff8800") },
          { kind: "hologram", name: "Strange", data: {} },
          { kind: "gradient", name: "Broken", data: { stops: "none" } },
          null,
          { kind: "brush", data: { size: -5, tip: "round" } },
        ],
        "mixed.json"
      )
    );
    expect(within(review).getAllByRole("status")[0]).toHaveTextContent("2 new · 1 already in your library, unchanged · 5 entries couldn’t be read");
    const problems = within(review).getByRole("list", { name: "Unreadable entries" });
    expect(within(problems).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "page.json: This isn’t a preset file: it can’t be read as JSON (it may be damaged or cut short).",
      "empty.json: The file is empty.",
      expect.stringMatching(/^“Strange” in mixed.json: “hologram” is not a kind of preset/),
      "“Broken” in mixed.json: Its gradient settings are missing or unreadable.",
      "Entry 5 in mixed.json: It isn’t a preset.",
    ]);
    expect(within(review).getByRole("list", { name: "Import notes" })).toHaveTextContent("1 preset in “mixed.json” had no name and was given one.");
    await userEvent.click(within(review).getByRole("button", { name: "Import" }));
    expect(gradientNames()).toEqual(["Dusk", "Dawn", "Good"]);
    expect(presetsOf(getLibrary(), "brush").map((p) => [p.name, p.data.size])).toEqual([
      ["Soft forty", 40],
      ["Untitled brush", 1],
    ]);
    expect(screen.getByRole("status")).toHaveTextContent("Import finished: 2 added, 1 already in your library, unchanged. 5 entries couldn’t be read.");
  });

  it("says so when nothing in a file can be used, and goes back", async () => {
    seed();
    open();
    const review = await importFiles(setFile('{"designs":[]}', "project.json"));
    expect(within(review).getAllByRole("status")[0]).toHaveTextContent("Nothing in what you chose can be imported.");
    expect(review).toHaveTextContent("This is a project or design file, not a preset set.");
    expect(within(review).queryByRole("button", { name: "Import" })).toBeNull();
    await userEvent.click(within(review).getByRole("button", { name: "Back" }));
    await waitFor(() => expect(listed()).toHaveLength(6));
  });
});
