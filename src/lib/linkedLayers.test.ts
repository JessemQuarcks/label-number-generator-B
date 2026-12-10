import { afterEach, describe, expect, it } from "vitest";
import type { LabelDesign, LabelElement, TextElement } from "../types";
import { DEFAULT_PRINT, DEFAULT_TYPOGRAPHY } from "./defaults";
import { duplicateItems } from "./layers";
import { exportState, parseImport } from "./storage";
import { getLinkPrefs, linkFamily, linkMatching, setLinkPrefs, stepLinked, syncLinkedLayers, unlinkLayers } from "./linkedLayers";

afterEach(() => localStorage.clear());

const text = (id: string, name: string, words: string, extra: Partial<TextElement> = {}): TextElement => ({
  id,
  type: "text",
  name,
  x: 10,
  y: 10,
  width: 40,
  height: 10,
  rotation: 0,
  visible: true,
  text: words,
  typography: { ...DEFAULT_TYPOGRAPHY },
  ...extra,
});

const design = (id: string, elements: LabelElement[], extra: Partial<LabelDesign> = {}): LabelDesign => ({
  id,
  name: `Design ${id.toUpperCase()}`,
  width: 100,
  height: 50,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  elements,
  ...extra,
});

/** Three designs with the same tagline, linked. */
const range = () => [
  design("a", [text("a1", "Tagline", "Fresh from the farm", { linkId: "L" }), text("a2", "Title", "Orange")]),
  design("b", [text("b1", "Tagline", "Fresh from the farm", { linkId: "L" }), text("b2", "Title", "Lemon")]),
  design("c", [text("c1", "Tagline", "Fresh from the farm", { linkId: "L" })]),
];

const edit = (designs: LabelDesign[], designId: string, elementId: string, patch: (e: TextElement) => Partial<TextElement>) =>
  designs.map((d) =>
    d.id !== designId ? d : { ...d, elements: d.elements.map((e) => (e.id === elementId ? ({ ...e, ...patch(e as TextElement) } as LabelElement) : e)) }
  );
const el = (designs: LabelDesign[], id: string) => designs.flatMap((d) => d.elements).find((e) => e.id === id) as TextElement;
const sync = (before: LabelDesign[], after: LabelDesign[], opts: Partial<Parameters<typeof syncLinkedLayers>[2]> = {}) =>
  syncLinkedLayers(before, after, { geometry: true, activeId: "a", ...opts });

describe("syncing an edit to linked layers", () => {
  it("carries a text edit to the same layer on the other designs, and nothing else", () => {
    const before = range();
    const after = sync(before, edit(before, "a", "a1", () => ({ text: "Straight from the grove" })));
    expect(["a1", "b1", "c1"].map((id) => el(after, id).text)).toEqual(Array(3).fill("Straight from the grove"));
    // Unlinked layers, and the designs' other fields, are the same objects as before.
    expect(el(after, "b2")).toBe(el(before, "b2"));
    expect(after[1].updatedAt).toBeTypeOf("number");
  });

  it("returns the same designs when no linked layer changed", () => {
    const before = range();
    const after = edit(before, "a", "a2", () => ({ text: "Blood orange" }));
    expect(sync(before, after)).toBe(after);
    expect(sync(before, before)).toBe(before);
  });

  it("carries only what changed, so a copy that was made different on purpose stays different", () => {
    let before = range();
    // B's tagline was recoloured on its own (with syncing off, say).
    before = edit(before, "b", "b1", (e) => ({ typography: { ...e.typography, color: "#cc0000", fontSize: 9 } }));
    const after = sync(before, edit(before, "a", "a1", (e) => ({ typography: { ...e.typography, fontFamily: "Georgia, serif" }, opacity: 60 })));
    expect(el(after, "b1").typography).toMatchObject({ fontFamily: "Georgia, serif", color: "#cc0000", fontSize: 9 });
    expect(el(after, "c1").typography).toMatchObject({ fontFamily: "Georgia, serif", color: DEFAULT_TYPOGRAPHY.color });
    expect(el(after, "b1").opacity).toBe(60);
    expect(el(after, "b1").text).toBe("Fresh from the farm");
  });

  it("moves copies by the same amount rather than to the same place", () => {
    let before = range();
    before = edit(before, "b", "b1", () => ({ x: 25, y: 30 }));
    const after = sync(before, edit(before, "a", "a1", (e) => ({ x: e.x + 5, y: e.y - 2, width: e.width + 10, rotation: 15 })));
    expect(el(after, "b1")).toMatchObject({ x: 30, y: 28, width: 50, rotation: 15 });
    expect(el(after, "c1")).toMatchObject({ x: 15, y: 8, width: 50, rotation: 15 });
  });

  it("leaves position and size alone when that is switched off", () => {
    const before = range();
    const after = sync(before, edit(before, "a", "a1", (e) => ({ x: e.x + 5, text: "Moved and reworded" })), { geometry: false });
    expect(el(after, "b1")).toMatchObject({ x: 10, text: "Moved and reworded" });
  });

  it("never carries visibility, the group, or the link itself", () => {
    const before = range();
    const after = edit(before, "a", "a1", () => ({ visible: false, groupId: "g1" }));
    expect(sync(before, after)).toBe(after);
    // Unlinking a layer is not an edit to carry either.
    const unlinked = unlinkLayers(before, "a", ["a1"]);
    expect(sync(before, unlinked)).toBe(unlinked);
  });

  it("removes a setting from the copies when it is removed from one", () => {
    let before = range();
    before = before.map((d) => ({ ...d, elements: d.elements.map((e) => (e.linkId ? ({ ...e, opacity: 50 } as LabelElement) : e)) }));
    const after = sync(
      before,
      before.map((d) =>
        d.id !== "a"
          ? d
          : {
              ...d,
              elements: d.elements.map((e) => {
                if (e.id !== "a1") return e;
                const { opacity: _gone, ...rest } = e;
                void _gone;
                return rest as LabelElement;
              }),
            }
      )
    );
    expect(el(after, "b1")).not.toHaveProperty("opacity");
  });

  it("lets a copy keep its own change when it was edited in the same step", () => {
    const before = range();
    let after = edit(before, "a", "a1", () => ({ text: "From A" }));
    after = edit(after, "b", "b1", () => ({ text: "From B" }));
    const synced = sync(before, after);
    expect(el(synced, "a1").text).toBe("From A");
    expect(el(synced, "b1").text).toBe("From B");
    // The untouched copy follows the design being edited.
    expect(el(synced, "c1").text).toBe("From A");
    expect(el(sync(before, after, { activeId: "b" }), "c1").text).toBe("From B");
  });

  it("keeps an edit local when asked", () => {
    const before = range();
    const after = edit(before, "a", "a1", () => ({ text: "Only here" }));
    expect(sync(before, after, { exclude: new Set(["a1"]) })).toBe(after);
  });

  it("ignores layers of another kind that somehow share a link, and smart object contents tabs", () => {
    const before = [
      ...range(),
      design("tab", [text("t1", "Tagline", "Fresh from the farm", { linkId: "L" })], { smartContentOf: { designId: "a", sourceId: "s" } }),
    ];
    before[2] = { ...before[2], elements: [{ ...before[2].elements[0], type: "number", prefix: "", suffix: "", padTo: 0 } as unknown as LabelElement] };
    const after = sync(before, edit(before, "a", "a1", () => ({ text: "Changed" })));
    expect(el(after, "b1").text).toBe("Changed");
    expect(after[2]).toBe(before[2]);
    expect(after[3]).toBe(before[3]);
  });
});

describe("linking layers across designs", () => {
  const unlinked = () => [
    design("a", [text("a1", "Tagline", "x"), text("a2", "Text", "one"), text("a3", "Text", "two"), text("a4", "Only here", "y")]),
    design("b", [text("b1", " tagline ", "different words"), text("b2", "Text", "uno"), text("b3", "Text", "dos")]),
    design("c", [text("c1", "Tagline", "x"), text("c2", "Text", "eins")]),
  ];
  let n = 0;
  const ids = () => `link${++n}`;

  it("links the layer of the same kind and name on every other design, keeping what each says", () => {
    const out = linkMatching(unlinked(), "a", ["a1"], ids);
    expect(out).toMatchObject({ linked: 2, matched: 1, unmatched: [], searched: 2 });
    const family = linkFamily(out.designs, el(out.designs, "a1").linkId);
    expect(family.map((m) => m.elementId)).toEqual(["a1", "b1", "c1"]);
    expect(el(out.designs, "b1").text).toBe("different words");
  });

  it("pairs layers that share a name in order, and says which found nothing", () => {
    const out = linkMatching(unlinked(), "a", null, ids);
    const link = (id: string) => el(out.designs, id).linkId;
    expect(link("a2")).toBe(link("b2"));
    expect(link("a2")).toBe(link("c2"));
    expect(link("a3")).toBe(link("b3"));
    expect(link("a3")).not.toBe(link("a2"));
    expect(out.unmatched).toEqual(["Only here"]);
    expect(link("a4")).toBeUndefined();
    expect(out.linked).toBe(5);
    // Linking again changes nothing.
    const again = linkMatching(out.designs, "a", null, ids);
    expect(again.linked).toBe(0);
    expect(again.designs).toBe(out.designs);
  });

  it("unlinks, and a link left with one layer is cleared", () => {
    const linked = linkMatching(unlinked(), "a", ["a1"], ids).designs;
    const one = unlinkLayers(linked, "b", ["b1"]);
    expect(el(one, "b1").linkId).toBeUndefined();
    expect(linkFamily(one, el(one, "a1").linkId).map((m) => m.elementId)).toEqual(["a1", "c1"]);
    const two = unlinkLayers(one, "c", ["c1"]);
    expect(el(two, "a1").linkId).toBeUndefined();
    expect(unlinkLayers(two, "a", ["a1"])).toBe(two);
  });

  it("steps through a link's layers, design to design, wrapping round", () => {
    const designs = range();
    expect(stepLinked(designs, "a", "a1", 1)).toMatchObject({ member: { designId: "b", elementId: "b1" }, index: 1, total: 3 });
    expect(stepLinked(designs, "c", "c1", 1)?.member.designId).toBe("a");
    expect(stepLinked(designs, "a", "a1", -1)?.member.designId).toBe("c");
    expect(stepLinked(designs, "a", "a2", 1)).toBeNull();
  });
});

describe("links and copies", () => {
  it("a duplicated layer stands alone; a layer read back from a save keeps its link", () => {
    const [a] = range();
    const copy = duplicateItems({ elements: a.elements, groups: [] }, ["a1"], () => "copy");
    expect(copy.elements.find((e) => e.id === "copy")).not.toHaveProperty("linkId");
    expect(copy.elements.find((e) => e.id === "a1")?.linkId).toBe("L");

    const restored = parseImport(exportState(range(), DEFAULT_PRINT)).designs;
    expect(restored.map((d) => d.elements[0].linkId)).toEqual(["L", "L", "L"]);
    expect(restored[0].elements[1]).not.toHaveProperty("linkId");
  });
});

describe("the syncing preferences", () => {
  it("default to on, and are remembered", () => {
    expect(getLinkPrefs()).toEqual({ sync: true, geometry: true });
    setLinkPrefs({ sync: false });
    expect(getLinkPrefs()).toEqual({ sync: false, geometry: true });
    localStorage.setItem("label-number-generator:linked-layers:v1", "{broken");
    expect(getLinkPrefs()).toEqual({ sync: true, geometry: true });
  });
});
