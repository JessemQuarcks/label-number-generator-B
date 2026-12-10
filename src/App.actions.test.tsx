import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { DEFAULT_TYPOGRAPHY } from "./lib/defaults";
import { STORAGE_KEY } from "./lib/storage";
import { ACTIONS_KEY } from "./lib/actions/store";
import type { AppState, LabelDesign, LabelElement, SmartObjectElement } from "./types";

/**
 * Actions, end to end: record what is done to one document, see it as a
 * list of steps, play it on another document as one undo step, and edit,
 * rename, reorder, export and import actions.
 */

vi.setConfig({ testTimeout: 40_000 });

const shape = (id: string, name: string): LabelElement =>
  ({
    id,
    type: "shape",
    name,
    x: 10,
    y: 10,
    width: 30,
    height: 20,
    rotation: 0,
    visible: true,
    fill: "#336699",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
  }) as LabelElement;
const text = (id: string, name: string): LabelElement =>
  ({ id, type: "text", name, x: 50, y: 5, width: 40, height: 10, rotation: 0, visible: true, text: "Hello", typography: { ...DEFAULT_TYPOGRAPHY } }) as LabelElement;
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

/** Two documents with different layers: what is recorded on one is played on the other. */
const seed = () =>
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      version: 1,
      designs: [design("orange", "Orange", [shape("box", "Box"), text("t1", "Title")]), design("lemon", "Lemon", [shape("panel", "Panel"), text("t2", "Title")])],
      activeId: "orange",
      print: { startNumber: 1, count: 1, gap: 4 },
    })
  );

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const doc = (id: string) => saved()?.designs.find((d) => d.id === id);
const layer = (docId: string, name: string) => doc(docId)?.elements.find((e) => e.name === name);
const storedActions = () => JSON.parse(localStorage.getItem(ACTIONS_KEY) ?? "null")?.actions as { name: string; steps: { label: string; enabled: boolean }[] }[] | undefined;

/** A menu entry of any kind (plain, or a checkable one like Window ▸ Actions): the one named exactly, else the one starting so. */
const entry = async (name: string) => {
  const all = () => Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
  const matches = () => {
    const exact = all().filter((e) => (e.textContent ?? "").trim() === name);
    return exact.length ? exact : all().filter((e) => (e.textContent ?? "").startsWith(name));
  };
  await waitFor(() => expect(matches().length).toBeGreaterThan(0));
  return matches().at(-1)!;
};
const menu = async (top: string, ...path: string[]) => {
  await userEvent.click(screen.getByRole("menuitem", { name: top }));
  for (const label of path) await userEvent.click(await entry(label));
};
const layerRow = (name: string) => within(screen.getByRole("list", { name: "Layers" })).getByRole("button", { name });
const panel = () => screen.getByRole("region", { name: "Actions" });
const action = (name: string) => within(panel()).getByRole("listitem", { name });
const stepNames = (name: string) =>
  within(within(panel()).getByRole("list", { name: `Steps of ${name}` }))
    .getAllByRole("listitem")
    .map((li) => li.getAttribute("aria-label"));
const tab = (name: string) => within(screen.getByRole("tablist", { name: "Open designs" })).getByRole("tab", { name: new RegExp(name) });

const openPanel = async () => {
  await menu("Window", "Actions");
  return panel();
};

/** Record "Prep" on Orange: choose Box, make it a smart object, blur it, fade it, add a Black & White adjustment. */
const recordPrep = async () => {
  await openPanel();
  await userEvent.click(within(panel()).getByRole("button", { name: "New action" }));
  const name = within(panel()).getByRole("textbox", { name: "Name of the new action" });
  await userEvent.clear(name);
  await userEvent.type(name, "Prep");
  await userEvent.click(within(panel()).getByRole("button", { name: "Record" }));
  expect(screen.getByRole("status", { name: "Recording an action" })).toHaveTextContent("Recording “Prep” · 0 steps");

  await userEvent.click(layerRow("Box"));
  await menu("Layer", "Smart Objects", "Convert to Smart Object");
  await waitFor(() => expect(layer("orange", "Box")?.type).toBe("smart"));

  await menu("Filter", "Blur", "Gaussian Blur…");
  const dialog = await screen.findByRole("dialog", { name: "Gaussian Blur" });
  const radius = within(dialog).getByRole("spinbutton", { name: /Radius/ });
  fireEvent.change(radius, { target: { value: "7.5" } });
  fireEvent.blur(radius);
  await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
  await waitFor(() => expect((layer("orange", "Box") as SmartObjectElement).filters).toHaveLength(1));

  const opacity = screen.getByRole("spinbutton", { name: "Opacity of Box" });
  fireEvent.change(opacity, { target: { value: "60" } });
  fireEvent.blur(opacity);
  await waitFor(() => expect(layer("orange", "Box")?.opacity).toBe(60));

  await menu("Layer", "New adjustment layer", "Black & White…");
  await waitFor(() => expect(doc("orange")?.elements.some((e) => e.type === "adjustment")).toBe(true));

  await waitFor(() => expect(screen.getByRole("status", { name: "Recording an action" })).toHaveTextContent("· 5 steps"));
  await userEvent.click(within(panel()).getByRole("button", { name: "Stop and save" }));
};

describe("recording an action", () => {
  it("lists what was done as steps, saved as soon as it stops", async () => {
    seed();
    render(<App />);
    await recordPrep();
    expect(screen.queryByRole("status", { name: "Recording an action" })).toBeNull();
    expect(storedActions()?.map((a) => a.name)).toEqual(["Prep"]);
    expect(action("Prep")).toHaveTextContent("5 steps");

    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Show the steps of Prep" }));
    expect(stepNames("Prep")).toEqual([
      "Step 1: Select Layers",
      "Step 2: Convert to Smart Object",
      "Step 3: Gaussian Blur",
      "Step 4: Opacity",
      "Step 5: New Adjustment Layer",
    ]);
    const steps = within(panel()).getByRole("list", { name: "Steps of Prep" });
    expect(steps).toHaveTextContent("Select “Box”");
    expect(steps).toHaveTextContent("Gaussian Blur (radius 7.5) on the selected layer");
    expect(steps).toHaveTextContent("The selected layer: opacity 60%");
    expect(steps).toHaveTextContent("Add a Black & White adjustment layer");
  });

  it("drops a step that was undone while recording, and saves nothing when cancelled", async () => {
    seed();
    render(<App />);
    await openPanel();
    await userEvent.click(within(panel()).getByRole("button", { name: "New action" }));
    await userEvent.click(within(panel()).getByRole("button", { name: "Record" }));
    await userEvent.click(layerRow("Box"));
    const opacity = screen.getByRole("spinbutton", { name: "Opacity of Box" });
    fireEvent.change(opacity, { target: { value: "40" } });
    fireEvent.blur(opacity);
    await waitFor(() => expect(screen.getByRole("status", { name: "Recording an action" })).toHaveTextContent("· 2 steps"));
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(layer("orange", "Box")?.opacity).toBeUndefined());
    // The choice of layer stays; the undone edit is gone — and a choice with nothing after it isn't a step.
    expect(screen.getByRole("status", { name: "Recording an action" })).toHaveTextContent("· 0 steps");
    await userEvent.click(within(panel()).getByRole("button", { name: "Cancel" }));
    expect(storedActions()).toBeUndefined();
  });
});

describe("playing an action", () => {
  it("plays on another document as one undo step — and stops, changing nothing, at a step that can't apply there", async () => {
    seed();
    render(<App />);
    await recordPrep();

    await userEvent.click(tab("Lemon"));
    await userEvent.click(layerRow("Panel"));
    const before = doc("lemon");
    // Step 1 chooses "Box", which Lemon doesn't have.
    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Play Prep" }));
    expect(await screen.findByText(/“Prep” stopped at step 1, “Select Layers”: there is no layer called “Box” in “Lemon”\. Nothing was changed\./)).toBeInTheDocument();
    expect(doc("lemon")).toEqual(before);

    // Switch that step off: now it works on whatever is selected.
    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Show the steps of Prep" }));
    await userEvent.click(within(panel()).getByRole("checkbox", { name: "Play step 1, Select Layers" }));
    expect(storedActions()![0].steps[0].enabled).toBe(false);
    expect(action("Prep")).toHaveTextContent("5 steps · 4 on");

    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Play Prep" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Playing an action" })).toBeNull(), { timeout: 10_000 });
    expect(await screen.findByText(/Played “Prep” \(4 steps\)\. Undo takes it all back in one step\./)).toBeInTheDocument();
    // Saved a moment later, as every edit is.
    await waitFor(() => expect(layer("lemon", "Panel")?.type).toBe("smart"));
    const panelLayer = layer("lemon", "Panel") as SmartObjectElement;
    expect(panelLayer.filters?.map((f) => f.settings)).toEqual([{ kind: "gaussianBlur", radius: 7.5 }]);
    expect(panelLayer.opacity).toBe(60);
    expect(doc("lemon")?.elements.map((e) => e.type)).toEqual(["smart", "adjustment", "text"]);
    // Orange is as it was left.
    expect(doc("orange")?.elements.filter((e) => e.type === "adjustment")).toHaveLength(1);

    // One step in the history, and one undo takes it all back.
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    expect(await entry("Undo")).toHaveTextContent("Undo Action: Prep");
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(layer("lemon", "Panel")?.type).toBe("shape"));
    expect(doc("lemon")?.elements.map((e) => e.name)).toEqual(["Panel", "Title"]);
  });

  it("plays a built-in action, and says so when it needs a layer and none is selected", async () => {
    seed();
    render(<App />);
    await openPanel();
    await userEvent.click(within(action("Soft drop shadow")).getByRole("button", { name: "Play Soft drop shadow" }));
    expect(await screen.findByText(/stopped at step 1, “Layer Style”: it needs a selected layer, and none is selected/)).toBeInTheDocument();
    await userEvent.click(layerRow("Title"));
    await userEvent.click(within(action("Soft drop shadow")).getByRole("button", { name: "Play Soft drop shadow" }));
    await waitFor(() => expect(layer("orange", "Title")?.layerStyle?.dropShadow?.enabled).toBe(true));
    // Built-in actions don't open up.
    expect(within(action("Soft drop shadow")).queryByRole("button", { name: /Show the steps/ })).toBeNull();
  });
});

describe("editing actions", () => {
  it("renames, reorders, deletes steps and actions", async () => {
    seed();
    render(<App />);
    await recordPrep();
    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Show the steps of Prep" }));
    await userEvent.click(within(panel()).getByRole("button", { name: "Move step 5 up" }));
    await userEvent.click(within(panel()).getByRole("button", { name: "Delete step 1" }));
    expect(stepNames("Prep")).toEqual(["Step 1: Convert to Smart Object", "Step 2: Gaussian Blur", "Step 3: New Adjustment Layer", "Step 4: Opacity"]);

    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Rename" }));
    const field = within(panel()).getByRole("textbox", { name: "New name for Prep" });
    await userEvent.clear(field);
    await userEvent.type(field, "Centre on the label{Enter}");
    expect(within(panel()).getByRole("alert")).toHaveTextContent("There is already an action called “Centre on the label”.");
    await userEvent.clear(field);
    await userEvent.type(field, "Soft focus{Enter}");
    expect(storedActions()?.map((a) => a.name)).toEqual(["Soft focus"]);

    // A second action, moved above the first, then the first deleted.
    await userEvent.click(within(panel()).getByRole("button", { name: "New action" }));
    await userEvent.click(within(panel()).getByRole("button", { name: "Record" }));
    await userEvent.click(layerRow("Title"));
    await menu("Select", "All");
    await userEvent.click(within(panel()).getByRole("button", { name: "Stop and save" }));
    expect(storedActions()?.map((a) => a.name)).toEqual(["Soft focus", "Action 2"]);
    await userEvent.click(within(action("Action 2")).getByRole("button", { name: "Move Action 2 up" }));
    expect(storedActions()?.map((a) => a.name)).toEqual(["Action 2", "Soft focus"]);
    await userEvent.click(within(action("Soft focus")).getByRole("button", { name: "Delete" }));
    await userEvent.click(within(screen.getByRole("alertdialog", { name: "Delete Soft focus?" })).getByRole("button", { name: "Delete" }));
    expect(storedActions()?.map((a) => a.name)).toEqual(["Action 2"]);
  });

  it("exports an action and imports one, keeping both when the name is taken", async () => {
    seed();
    const saveBlob = vi.fn();
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        saveBlob(blob);
        return "blob:x";
      },
      revokeObjectURL: () => {},
    });
    render(<App />);
    await recordPrep();
    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Show the steps of Prep" }));
    await userEvent.click(within(action("Prep")).getByRole("button", { name: "Export" }));
    expect(within(panel()).getByRole("status", { name: "Actions message" })).toHaveTextContent("Exported 1 action to “Prep.actions.json”.");
    const exported = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(saveBlob.mock.calls[0][0] as Blob);
    });
    expect(JSON.parse(exported)).toMatchObject({ format: "label-number-generator/actions", actions: [{ name: "Prep" }] });

    const messy = JSON.stringify({ actions: [JSON.parse(exported).actions[0], { name: "From a friend", steps: [{ label: "Hologram", ops: [{ op: "command", command: { type: "hologram" } }] }, { label: "Hide", ops: [{ op: "editLayers", target: { kind: "selected" }, layerType: "text", patch: { set: { visible: false }, merge: {}, remove: [] } }] }] }, { steps: [] }] });
    fireEvent.change(within(panel()).getByLabelText("Actions files"), { target: { files: [new File([messy], "shared.actions.json")] } });
    const message = await within(panel()).findByRole("alert", { name: "Actions message" });
    expect(message).toHaveTextContent("Imported 2 actions.");
    expect(message).toHaveTextContent("“Prep” was already taken, so it came in as “Prep (2)”.");
    expect(message).toHaveTextContent("“From a friend”: 1 step can’t be played back here");
    expect(message).toHaveTextContent("shared.actions.json: action 3 couldn’t be read (it has no name).");
    expect(storedActions()?.map((a) => a.name)).toEqual(["Prep", "Prep (2)", "From a friend"]);
    expect(storedActions()![2].steps.map((s) => s.enabled)).toEqual([false, true]);
  });
});
