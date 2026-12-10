import { describe, expect, it } from "vitest";
import type { CustomFont, LabelDesign, LabelElement, NumberElement, PrintSettings, TextElement } from "../types";
import { DEFAULT_PRINT, DEFAULT_TYPOGRAPHY } from "./defaults";
import type { FindMatch, FindQuery, ReplaceContext, ReplaceSpec } from "./findReplace";
import { applyReplace, currentIndex, cursorAfter, cursorAt, EMPTY_QUERY, findInText, findMatches, replaceIssues, typeInUse } from "./findReplace";
import { defaultStyle } from "./layerStyle";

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
const serial = (id: string, prefix: string, suffix: string, extra: Partial<NumberElement> = {}): NumberElement => ({
  id,
  type: "number",
  name: "Serial",
  x: 10,
  y: 40,
  width: 30,
  height: 6,
  rotation: 0,
  visible: true,
  prefix,
  suffix,
  padTo: 4,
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

const q = (textQuery: string, extra: Partial<FindQuery> = {}): FindQuery => ({ ...EMPTY_QUERY, text: textQuery, ...extra });
const spec = (s: Partial<ReplaceSpec>): ReplaceSpec => ({ text: null, font: null, color: null, ...s });
const ctx = (designs: LabelDesign[], extra: Partial<ReplaceContext> = {}): ReplaceContext => ({
  designs,
  isAvailable: () => true,
  link: { sync: true, geometry: true },
  activeId: designs[0]?.id,
  ...extra,
});
const el = <T extends LabelElement = TextElement>(designs: LabelDesign[], id: string) => designs.flatMap((d) => d.elements).find((e) => e.id === id) as T;
const kinds = (matches: FindMatch[], s: ReplaceSpec, c: ReplaceContext) => replaceIssues(matches, s, c).map((i) => i.kind);

const project = () => [
  design("a", [
    text("a1", "Title", "Dried Orange Peels", { y: 5 }),
    text("a2", "Tagline", "Fresh from the farm.\nFarm to table", { y: 20 }),
    serial("a3", "Farm No. ", " / farm"),
    text("a4", "Hidden", "farmhouse", { y: 30, visible: false }),
  ]),
  design("b", [text("b1", "Title", "Dried Lemon Peels", { y: 5 }), text("b2", "Tagline", "Fresh from the FARM", { y: 20, typography: { ...DEFAULT_TYPOGRAPHY, textTransform: "uppercase" } })]),
];

describe("finding text", () => {
  it("finds every occurrence, ignoring case unless asked", () => {
    expect(findInText("Farm to farm to FARM", q("farm"))).toEqual([
      [0, 4],
      [8, 12],
      [16, 20],
    ]);
    expect(findInText("Farm to farm to FARM", q("farm", { caseSensitive: true }))).toEqual([[8, 12]]);
    expect(findInText("aaaa", q("aa"))).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(findInText("anything", q(""))).toEqual([]);
  });

  it("treats the search as plain text, not a pattern", () => {
    expect(findInText("Price (ea.) $4.00 [new]", q("(ea.)"))).toEqual([[6, 11]]);
    expect(findInText("a.b axb", q("a.b"))).toEqual([[0, 3]]);
    expect(findInText("50% off \\ 100%", q("\\"))).toEqual([[8, 9]]);
    expect(findInText("C++ and c+", q("c++"))).toEqual([[0, 3]]);
  });

  it("matches whole words only when asked, in any script", () => {
    expect(findInText("farm farmhouse prefarm farm.", q("farm", { wholeWord: true }))).toEqual([
      [0, 4],
      [23, 27],
    ]);
    expect(findInText("café cafés", q("café", { wholeWord: true }))).toEqual([[0, 4]]);
    expect(findInText("No.1 No.12", q("No.1", { wholeWord: true }))).toEqual([[0, 4]]);
    // A side of the search that isn't a letter or digit has no word to run into.
    expect(findInText("(c)opy x(c)", q("(c)", { wholeWord: true }))).toEqual([
      [0, 3],
      [8, 11],
    ]);
  });

  it("searches every type layer of every design, in reading order, with context for the list", () => {
    const matches = findMatches(project(), q("farm"));
    expect(matches.map((m) => [m.designId, m.elementId, m.field, m.start])).toEqual([
      ["a", "a2", "text", 15],
      ["a", "a2", "text", 21],
      ["a", "a4", "text", 0],
      ["a", "a3", "prefix", 0],
      ["a", "a3", "suffix", 3],
      ["b", "b2", "text", 15],
    ]);
    expect(matches[0]).toMatchObject({ before: "Fresh from the ", text: "farm", after: ". ↵ Farm to table", raw: "farm", hidden: false });
    expect(matches[1]).toMatchObject({ text: "Farm", raw: "Farm" });
    expect(matches[2].hidden).toBe(true);
    expect(matches[5]).toMatchObject({ designName: "Design B", transform: "uppercase" });
    expect(new Set(matches.map((m) => m.key)).size).toBe(matches.length);
  });

  it("finds whole layers by font or colour when there are no words to look for", () => {
    const designs = project();
    designs[1].elements[0] = text("b1", "Title", "Dried Lemon Peels", { typography: { ...DEFAULT_TYPOGRAPHY, fontFamily: "Georgia, serif", color: "#AA0000" } });
    expect(findMatches(designs, EMPTY_QUERY)).toEqual([]);
    const byFont = findMatches(designs, q("", { font: "georgia" }));
    expect(byFont).toHaveLength(1);
    expect(byFont[0]).toMatchObject({ elementId: "b1", whole: true, text: "Dried Lemon Peels", font: "Georgia" });
    expect(findMatches(designs, q("", { color: "#aa0000" })).map((m) => m.elementId)).toEqual(["b1"]);
    // A filter narrows a text search too.
    expect(findMatches(designs, q("peels", { font: "Georgia" })).map((m) => m.elementId)).toEqual(["b1"]);
    expect(typeInUse(designs).fonts).toEqual([
      { family: "Arial", layers: 5 },
      { family: "Georgia", layers: 1 },
    ]);
  });

  it("keeps its place as the text changes under it", () => {
    const designs = project();
    const matches = findMatches(designs, q("farm"));
    expect(currentIndex(designs, matches, null)).toBe(0);
    expect(currentIndex(designs, matches, cursorAt(matches[3]))).toBe(3);
    // After replacing the second match with something longer that contains the search, the next one is current.
    expect(currentIndex(designs, matches, cursorAfter(matches[1], "farmyard".length))).toBe(2);
    // Past the last match it wraps to the first.
    expect(currentIndex(designs, matches, cursorAfter(matches[5], 4))).toBe(0);
    // A layer that has gone starts again from the top.
    expect(currentIndex(designs, matches, { designId: "a", elementId: "nope", field: "text", offset: 0 })).toBe(0);
    expect(currentIndex(designs, [], null)).toBe(-1);
  });
});

describe("replacing text", () => {
  it("replaces one match, leaving the others", () => {
    const designs = project();
    const matches = findMatches(designs, q("farm"));
    const out = applyReplace([matches[1]], spec({ text: "Field" }), ctx(designs));
    expect(out).toMatchObject({ pending: [], replaced: 1, layers: 1, designCount: 1 });
    expect(el(out.designs, "a2").text).toBe("Fresh from the farm.\nField to table");
    expect(out.designs[1]).toBe(designs[1]);
  });

  it("replaces all, across designs and in serial number prefixes, as plain text", () => {
    const designs = project();
    const matches = findMatches(designs, q("farm"));
    const out = applyReplace(matches, spec({ text: "$& grove" }), ctx(designs));
    expect(out).toMatchObject({ replaced: 6, layers: 4, designCount: 2 });
    expect(el(out.designs, "a2").text).toBe("Fresh from the $& grove.\n$& grove to table");
    expect(el<NumberElement>(out.designs, "a3")).toMatchObject({ prefix: "$& grove No. ", suffix: " / $& grove" });
    expect(el(out.designs, "b2").text).toBe("Fresh from the $& grove");
  });

  it("changes nothing, and makes no step, when the replacement is what is already there", () => {
    const designs = project();
    const out = applyReplace(findMatches(designs, q("farm", { caseSensitive: true })), spec({ text: "farm" }), ctx(designs));
    expect(out).toMatchObject({ replaced: 0, layers: 0 });
    expect(out.designs).toBe(designs);
  });

  it("leaves a match alone when its layer was edited since it was found", () => {
    const designs = project();
    const stale = findMatches(designs, q("farm"));
    const edited = designs.map((d) => (d.id === "a" ? { ...d, elements: d.elements.map((e) => (e.id === "a2" ? ({ ...e, text: "Completely new words" } as LabelElement) : e)) } : d));
    const out = applyReplace(stale.filter((m) => m.elementId === "a2"), spec({ text: "X" }), ctx(edited));
    expect(out.layers).toBe(0);
    expect(el(out.designs, "a2").text).toBe("Completely new words");
  });
});

describe("awkward cases are raised, not decided silently", () => {
  it("a font that isn't installed: use it anyway, or leave the font", () => {
    const designs = project();
    const matches = findMatches(designs, q("Peels"));
    const s = spec({ font: '"Futura", sans-serif' });
    const c = ctx(designs, { isAvailable: (f) => f !== "Futura" });
    const [issue] = replaceIssues(matches, s, c);
    expect(issue).toMatchObject({ kind: "fontMissing", title: "“Futura” isn’t installed on this computer" });
    expect(issue.layers.map((l) => l.elementId)).toEqual(["a1", "b1"]);
    expect(issue.detail).toMatch(/fallback \(sans-serif\)/);

    // Undecided: nothing happens.
    const undecided = applyReplace(matches, s, c, { partial: "whole" });
    expect(undecided.pending).toEqual(["fontMissing"]);
    expect(undecided.designs).toBe(designs);

    const used = applyReplace(matches, s, c, { partial: "whole", fontMissing: "use" });
    expect(used.fontChanged).toBe(2);
    expect(el(used.designs, "a1").typography.fontFamily).toBe('"Futura", sans-serif');
    const left = applyReplace(matches, { ...s, text: "Zest" }, c, { partial: "whole", fontMissing: "skip" });
    expect(left).toMatchObject({ fontChanged: 0, replaced: 2 });
    expect(el(left.designs, "a1")).toMatchObject({ text: "Dried Orange Zest", typography: { fontFamily: DEFAULT_TYPOGRAPHY.fontFamily } });
    // An installed font raises nothing.
    expect(kinds(matches, spec({ font: "Georgia, serif" }), ctx(designs))).toEqual(["partial"]);
  });

  it("an uploaded font another design doesn't carry: copy it, use it, or leave the font", () => {
    const brand: CustomFont = { id: "f1", family: "Brand Sans", src: "data:font/woff2;base64,AAAA", weight: "400", style: "normal" };
    const designs = project();
    designs[0] = { ...designs[0], fonts: [brand] };
    const matches = findMatches(designs, q("", { font: "Arial" })).filter((m) => m.elementName === "Title");
    const s = spec({ font: '"Brand Sans", sans-serif' });
    // It measures as available here only because design A registered it this session.
    const c = ctx(designs);
    const [issue] = replaceIssues(matches, s, c);
    expect(issue.kind).toBe("fontNotCarried");
    expect(issue.layers.map((l) => l.designName)).toEqual(["Design B"]);
    expect(issue.detail).toMatch(/uploaded to “Design A”\. “Design B” doesn’t carry it/);

    const copied = applyReplace(matches, s, c, { fontNotCarried: "copy" });
    expect(copied).toMatchObject({ fontChanged: 2, fontsCopied: 1 });
    expect(copied.designs[1].fonts).toEqual([{ ...brand, id: expect.not.stringMatching(/^f1$/) }]);
    const skipped = applyReplace(matches, s, c, { fontNotCarried: "skip" });
    expect(skipped.fontChanged).toBe(1);
    expect(el(skipped.designs, "b1").typography.fontFamily).toBe(DEFAULT_TYPOGRAPHY.fontFamily);
    expect(skipped.designs[1].fonts).toBeUndefined();
  });

  it("a font or colour is the whole layer's: asks when the match is only part of the text", () => {
    const designs = project();
    const matches = findMatches(designs, q("Dried Orange Peels")).concat(findMatches(designs, q("Lemon")));
    const s = spec({ color: "#ff0000" });
    const [issue] = replaceIssues(matches, s, ctx(designs));
    expect(issue.kind).toBe("partial");
    expect(issue.layers.map((l) => l.elementId)).toEqual(["b1"]);
    const whole = applyReplace(matches, s, ctx(designs), { partial: "whole" });
    expect(whole.colorChanged).toBe(2);
    const exact = applyReplace(matches, s, ctx(designs), { partial: "skip" });
    expect(exact.colorChanged).toBe(1);
    expect(el(exact.designs, "a1").typography.color).toBe("#ff0000");
    expect(el(exact.designs, "b1").typography.color).toBe(DEFAULT_TYPOGRAPHY.color);
  });

  it("a replace that would leave a layer empty: keep, delete or skip", () => {
    const designs = [design("a", [text("a1", "Badge", " NEW "), text("a2", "Line", "NEW in store")], { groups: [] })];
    const matches = findMatches(designs, q("new"));
    const s = spec({ text: "" });
    const c = ctx(designs);
    const [issue] = replaceIssues(matches, s, c);
    expect(issue).toMatchObject({ kind: "empties", title: "1 layer would be left with no text" });
    expect(issue.layers.map((l) => l.elementName)).toEqual(["Badge"]);
    expect(applyReplace(matches, s, c).pending).toEqual(["empties"]);

    const kept = applyReplace(matches, s, c, { empties: "keep" });
    expect(el(kept.designs, "a1").text).toBe("  ");
    const deleted = applyReplace(matches, s, c, { empties: "delete" });
    expect(deleted).toMatchObject({ deleted: 1, replaced: 2 });
    expect(deleted.designs[0].elements.map((e) => e.id)).toEqual(["a2"]);
    expect(el(deleted.designs, "a2").text).toBe(" in store");
    const skipped = applyReplace(matches, s, c, { empties: "skip" });
    expect(skipped).toMatchObject({ skipped: 1, replaced: 1 });
    expect(el(skipped.designs, "a1").text).toBe(" NEW ");
  });

  it("a layer filled from a spreadsheet when printing: replace the placeholder, or skip", () => {
    const designs = project();
    const print: PrintSettings = {
      ...DEFAULT_PRINT,
      data: { fileName: "batches.csv", designId: "a", columns: ["Tagline"], rows: [["Row one"]], mapping: { a2: 0 } },
    };
    const matches = findMatches(designs, q("fresh"));
    const s = spec({ text: "Picked" });
    const c = ctx(designs, { print });
    const [issue] = replaceIssues(matches, s, c);
    expect(issue.kind).toBe("dataBound");
    expect(issue.detail).toMatch(/“batches.csv” supplies what these layers say/);
    expect(issue.layers.map((l) => l.elementId)).toEqual(["a2"]);
    const skipped = applyReplace(matches, s, c, { dataBound: "skip" });
    expect(el(skipped.designs, "a2").text).toMatch(/^Fresh/);
    expect(el(skipped.designs, "b2").text).toMatch(/^Picked/);
  });

  it("a colour hidden under an overlay style: change it anyway, recolour the overlay, or skip", () => {
    const overlay = { colorOverlay: { ...defaultStyle("colorOverlay"), color: "#00ff00" } };
    const designs = [design("a", [text("a1", "Title", "Sale", { layerStyle: overlay }), text("a2", "Other", "Sale", { y: 20 })])];
    const matches = findMatches(designs, q("sale"));
    const s = spec({ color: "#123456" });
    const c = ctx(designs);
    const [issue] = replaceIssues(matches, s, c);
    expect(issue.kind).toBe("overlay");
    expect(issue.options.map((o) => o.value)).toEqual(["text", "overlay", "skip"]);
    const both = applyReplace(matches, s, c, { overlay: "overlay" });
    expect(el(both.designs, "a1")).toMatchObject({ typography: { color: "#123456" }, layerStyle: { colorOverlay: { color: "#123456" } } });
    const skipped = applyReplace(matches, s, c, { overlay: "skip" });
    expect(skipped.colorChanged).toBe(1);
    expect(el(skipped.designs, "a1").typography.color).toBe(DEFAULT_TYPOGRAPHY.color);
  });

  it("linked layers whose copies would change too: sync them, keep it local, or skip", () => {
    const designs = [
      design("a", [text("a1", "Tagline", "Fresh from the farm", { linkId: "L" })]),
      design("b", [text("b1", "Tagline", "Fresh from the orchard", { linkId: "L" })]),
    ];
    // Searching design A only: B's copy isn't a match, but syncing would rewrite it.
    const matches = findMatches([designs[0]], q("farm"));
    const s = spec({ text: "grove" });
    const c = ctx(designs);
    const [issue] = replaceIssues(matches, s, c);
    expect(issue).toMatchObject({ kind: "linked", title: "1 linked layer on 1 other design would change too" });
    expect(issue.layers.map((l) => l.elementId)).toEqual(["b1"]);

    const synced = applyReplace(matches, s, c, { linked: "sync" });
    expect(synced).toMatchObject({ layers: 1, linkedFollow: 1 });
    expect(synced.localIds.size).toBe(0);
    const local = applyReplace(matches, s, c, { linked: "local" });
    expect([...local.localIds]).toEqual(["a1"]);
    expect(local.linkedFollow).toBe(0);
    expect(el(local.designs, "a1").text).toBe("Fresh from the grove");
    const skipped = applyReplace(matches, s, c, { linked: "skip" });
    expect(skipped).toMatchObject({ layers: 0, skipped: 1 });
    expect(skipped.designs).toBe(designs);

    // No issue when every copy is a match itself, or when syncing is off.
    const same = [designs[0], design("b", [text("b1", "Tagline", "Fresh from the farm", { linkId: "L" })])];
    expect(kinds(findMatches(same, q("farm")), s, ctx(same))).toEqual([]);
    expect(kinds(matches, s, ctx(designs, { link: { sync: false, geometry: true } }))).toEqual([]);
  });

  it("raises nothing for a plain replace", () => {
    const designs = project();
    expect(kinds(findMatches(designs, q("farm")), spec({ text: "grove" }), ctx(designs))).toEqual([]);
  });
});
