import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addPreset,
  builtInPresets,
  createGroup,
  deleteGroup,
  deletePresets,
  getLibrary,
  movePresets,
  normalizePresetData,
  PRESET_LIBRARY_KEY,
  presetsOf,
  renameGroup,
  renamePreset,
  uniqueName,
} from "./library";
import type { ConflictDecisions } from "./exchange";
import { applyImport, decisionErrors, parsePresetFile, planImport, presetSetFileName, readPresetFiles, serializePresetSet } from "./exchange";
import { DEFAULT_BRUSH } from "../brush";
import { defaultStyle } from "../layerStyle";
import { CAMERA_RAW_PRESETS_KEY, loadUserPresets, saveUserPreset } from "../cameraRawPresets";
import { loadStrokePresets, saveStrokePreset, STROKE_PRESETS_KEY } from "../styleDefaults";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const gradient = (...colors: string[]) => ({ stops: colors.map((color, i) => ({ offset: i / (colors.length - 1), color })) });
const names = (kind: Parameters<typeof presetsOf>[1]) => presetsOf(getLibrary(), kind).map((p) => p.name);
const ok = <T extends { ok: boolean }>(r: T): T => {
  expect(r.ok).toBe(true);
  return r;
};

describe("the library", () => {
  it("keeps a brush without the colours in use, and a gradient, and a layer style", () => {
    ok(addPreset("brush", "Soft 40", { ...DEFAULT_BRUSH, size: 40, hardness: 0, color: "#ff0000" }));
    ok(addPreset("gradient", "Dusk", gradient("#110033", "#ff8800")));
    ok(addPreset("layerStyle", "Glow", { outerGlow: defaultStyle("outerGlow") }));
    const brush = presetsOf(getLibrary(), "brush")[0];
    expect(brush.data.size).toBe(40);
    expect(brush.data).not.toHaveProperty("color");
    expect(names("gradient")).toEqual(["Dusk"]);
    expect(names("layerStyle")).toEqual(["Glow"]);
    // Stored at once, under the library's own key.
    expect(JSON.parse(localStorage.getItem(PRESET_LIBRARY_KEY)!).presets).toHaveLength(3);
  });

  it("shows the stroke and Camera Raw presets saved in their own dialogs, and changes reach those dialogs", () => {
    saveStrokePreset("Thick red", { ...defaultStyle("stroke"), color: "#ff0000", size: 2 });
    saveUserPreset("Punchy", { basic: { contrast: 30 } } as never);
    expect(names("stroke")).toEqual(["Thick red"]);
    expect(names("cameraRaw")).toEqual(["Punchy"]);

    ok(renamePreset(presetsOf(getLibrary(), "stroke")[0].id, "Thick scarlet"));
    ok(renamePreset(presetsOf(getLibrary(), "cameraRaw")[0].id, "Punchier"));
    ok(movePresets([presetsOf(getLibrary(), "cameraRaw")[0].id], "Looks"));
    expect(loadStrokePresets().map((p) => p.name)).toEqual(["Thick scarlet"]);
    expect(loadUserPresets()[0]).toMatchObject({ name: "Punchier", group: "Looks" });
    // Saving over a stroke preset from the Layer Style dialog keeps its place in the library.
    ok(movePresets([presetsOf(getLibrary(), "stroke")[0].id], "Looks"));
    saveStrokePreset("thick SCARLET", { ...defaultStyle("stroke"), size: 5 });
    expect(presetsOf(getLibrary(), "stroke")[0]).toMatchObject({ name: "thick SCARLET", group: "Looks" });
  });

  it("refuses a second preset of the same kind and name unless told to replace it", () => {
    ok(addPreset("gradient", "Dusk", gradient("#000000", "#ffffff")));
    const again = addPreset("gradient", " dusk ", gradient("#ff0000", "#00ff00"));
    expect(again).toMatchObject({ ok: false, reason: "exists" });
    ok(addPreset("gradient", "dusk", gradient("#ff0000", "#00ff00"), { replace: true }));
    expect(presetsOf(getLibrary(), "gradient")).toHaveLength(1);
    expect(presetsOf(getLibrary(), "gradient")[0].data.stops[0].color).toBe("#ff0000");
    // The same name for another kind is no clash.
    ok(addPreset("brush", "Dusk", DEFAULT_BRUSH));
  });

  it("renames, refusing an empty name or one already used", () => {
    const a = ok(addPreset("gradient", "A", gradient("#000000", "#ffffff")));
    ok(addPreset("gradient", "B", gradient("#000000", "#ff0000")));
    const id = a.ok ? a.preset.id : "";
    expect(renamePreset(id, "  ")).toMatchObject({ ok: false, reason: "name" });
    expect(renamePreset(id, "b")).toMatchObject({ ok: false, reason: "exists" });
    ok(renamePreset(id, "  Alpha   one "));
    expect(names("gradient")).toEqual(["Alpha one", "B"]);
    expect(renamePreset("gradient:nope", "X")).toMatchObject({ ok: false, reason: "missing" });
  });

  it("groups: create, move, rename, delete (the presets are kept)", () => {
    const a = ok(addPreset("gradient", "A", gradient("#000000", "#ffffff")));
    const b = ok(addPreset("brush", "B", DEFAULT_BRUSH));
    const ids = [a.ok ? a.preset.id : "", b.ok ? b.preset.id : ""];
    ok(createGroup("Vintage"));
    expect(createGroup("vintage")).toMatchObject({ ok: false, reason: "exists" });
    ok(movePresets(ids, "Vintage"));
    expect(getLibrary().presets.map((p) => p.group)).toEqual(["Vintage", "Vintage"]);
    ok(renameGroup("Vintage", "Retro"));
    expect(getLibrary().groups).toEqual(["Retro"]);
    expect(getLibrary().presets.map((p) => p.group)).toEqual(["Retro", "Retro"]);
    ok(movePresets([ids[0]], null));
    ok(deleteGroup("Retro"));
    expect(getLibrary().groups).toEqual([]);
    expect(getLibrary().presets.map((p) => p.group)).toEqual([undefined, undefined]);
    ok(deletePresets(ids));
    expect(getLibrary().presets).toEqual([]);
    expect(localStorage.getItem(PRESET_LIBRARY_KEY)).toBeNull();
  });

  it("survives damaged storage: bad entries are dropped, the rest kept", () => {
    localStorage.setItem(PRESET_LIBRARY_KEY, "{not json");
    expect(getLibrary()).toEqual({ presets: [], groups: [] });
    localStorage.setItem(
      PRESET_LIBRARY_KEY,
      JSON.stringify({
        groups: ["Ok", 3, "ok", ""],
        presets: [
          { id: "a", kind: "gradient", name: "Good", group: "Lost group", data: gradient("#000000", "#ffffff") },
          { id: "a", kind: "gradient", name: "", data: gradient("#000000", "#ff0000") },
          { id: "b", kind: "gradient", name: "One stop", data: { stops: [{ offset: 0, color: "#000000" }] } },
          { id: "c", kind: "cameraRaw", name: "Wrong store", data: {} },
          { id: "d", kind: "wat", name: "?", data: {} },
          null,
        ],
      })
    );
    const state = getLibrary();
    expect(state.presets.map((p) => [p.id, p.name])).toEqual([
      ["gradient:a", "Good"],
      ["gradient:a_", "Untitled gradient"],
    ]);
    expect(state.groups).toEqual(["Ok", "Lost group"]);
  });

  it("changes nothing when the browser refuses to save, and says so", () => {
    ok(addPreset("gradient", "Kept", gradient("#000000", "#ffffff")));
    const before = localStorage.getItem(PRESET_LIBRARY_KEY);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(addPreset("gradient", "Lost", gradient("#000000", "#ff0000"))).toMatchObject({ ok: false, reason: "storage" });
    vi.restoreAllMocks();
    expect(localStorage.getItem(PRESET_LIBRARY_KEY)).toBe(before);
    expect(names("gradient")).toEqual(["Kept"]);
  });

  it("makes settings safe per kind, and says when there are none", () => {
    expect(normalizePresetData("brush", { size: 99999, tip: "laser", hardness: "x" })).toMatchObject({ size: 2000, tip: "round", hardness: 80 });
    expect(normalizePresetData("brush", { nothing: 1 })).toBeNull();
    expect(normalizePresetData("gradient", { stops: [{ offset: 5, color: "javascript:" }, { offset: 0.5, color: "#ABCDEF" }] })).toEqual({
      stops: [{ offset: 1, color: "#000000" }, { offset: 0.5, color: "#abcdef" }],
    });
    expect(normalizePresetData("gradient", "red")).toBeNull();
    expect(normalizePresetData("layerStyle", {})).toBeNull();
    expect(normalizePresetData("stroke", { size: 3, color: "#00ff00" })).toMatchObject({ size: 3, color: "#00ff00", enabled: true });
    expect(normalizePresetData("cameraRaw", { nonsense: true })).toBeNull();
  });

  it("finds a free name", () => {
    expect(uniqueName("Dusk", new Set())).toBe("Dusk");
    expect(uniqueName("Dusk", new Set(["dusk", "dusk (2)"]))).toBe("Dusk (3)");
    expect(uniqueName("Dusk (2)", new Set(["dusk (2)"]))).toBe("Dusk (3)");
    expect(uniqueName("x".repeat(80), new Set(["x".repeat(80)]))).toHaveLength(80);
  });

  it("lists the built-in presets for browsing", () => {
    const kinds = new Set(builtInPresets().map((p) => p.kind));
    expect([...kinds].sort()).toEqual(["brush", "cameraRaw", "gradient"]);
    expect(builtInPresets().every((p) => p.builtIn)).toBe(true);
  });
});

describe("exporting", () => {
  it("writes a set that reads back as the same presets", () => {
    ok(addPreset("gradient", "Dusk", gradient("#110033", "#ff8800"), { group: "Skies" }));
    ok(addPreset("brush", "Soft 40", { ...DEFAULT_BRUSH, size: 40 }));
    saveStrokePreset("Thick red", { ...defaultStyle("stroke"), color: "#ff0000" });
    const text = serializePresetSet("My set", [...getLibrary().presets, ...builtInPresets()]);
    expect(JSON.parse(text)).toMatchObject({ format: "label-number-generator/preset-set", version: 1, name: "My set" });
    const parsed = parsePresetFile(text, "my.json");
    expect(parsed.problems).toEqual([]);
    expect(parsed.presets.map((p) => [p.kind, p.name, p.group])).toEqual([
      ["gradient", "Dusk", "Skies"],
      ["brush", "Soft 40", undefined],
      ["stroke", "Thick red", undefined],
    ]);
    // Reading it into the same library changes nothing: all identical.
    const plan = planImport(getLibrary(), parsed.presets);
    expect([plan.fresh.length, plan.conflicts.length, plan.identical.length]).toEqual([0, 0, 3]);
  });

  it("names the file safely", () => {
    expect(presetSetFileName("Vintage pack")).toBe("Vintage pack.presets.json");
    expect(presetSetFileName('../a:b*c?"<>|')).toBe("-a-b-c-----.presets.json");
    expect(presetSetFileName("   ")).toBe("Presets.presets.json");
  });
});

describe("reading a messy file", () => {
  it.each([
    ["", /empty/],
    ["   \n ", /empty/],
    ["{ \"presets\": [", /can’t be read as JSON/],
    ["<html>not json</html>", /can’t be read as JSON/],
    ["42", /no list of presets/],
    ["null", /no list of presets/],
    ['{"hello":"world"}', /no list of presets/],
    ['{"presets":"lots"}', /no list of presets/],
    ['{"presets":[]}', /no presets in it/],
    ['{"designs":[]}', /project or design file/],
    ['{"version":1,"overrides":{}}', /keyboard shortcuts file/],
  ])("refuses %j with a reason instead of throwing", (text, reason) => {
    const parsed = parsePresetFile(text, "f.json");
    expect(parsed.presets).toEqual([]);
    expect(parsed.problems).toHaveLength(1);
    expect(parsed.problems[0].reason).toMatch(reason);
  });

  it("keeps the good entries of a file and lists the bad ones with reasons", () => {
    const text =
      "﻿" +
      JSON.stringify({
        version: 99,
        presets: [
          { kind: "gradient", name: "  Good   one ", data: gradient("#000000", "#ffffff"), extra: { ignored: true } },
          { kind: "Gradients", name: "Alias kind", data: gradient("#000000", "#ff0000") },
          { name: "Guessed", stops: [{ offset: 0, color: "#000000" }, { offset: 1, color: "#00ff00" }] },
          { kind: "gradient", data: gradient("#000000", "#0000ff") },
          { kind: "gradient", name: "No data" },
          { kind: "gradient", name: "One stop", data: { stops: [{ offset: 0, color: "#000000" }] } },
          { kind: "hologram", name: "Unknown kind", data: {} },
          { name: "No kind", data: { mystery: 1 } },
          { kind: "brush", name: "Clamped", data: { size: 1e9, tip: "round", __proto__: { polluted: true } } },
          "just a string",
          null,
          42,
          { kind: "cameraRaw", name: "Old list entry", patch: { basic: { contrast: 20 } } },
          { kind: "stroke", name: "Stroke", stroke: { size: 2, color: "#123456" } },
        ],
      });
    const parsed = parsePresetFile(text, "messy.json");
    expect(parsed.presets.map((p) => [p.kind, p.name])).toEqual([
      ["gradient", "Good one"],
      ["gradient", "Alias kind"],
      ["gradient", "Guessed"],
      ["gradient", "Untitled gradient"],
      ["brush", "Clamped"],
      ["cameraRaw", "Old list entry"],
      ["stroke", "Stroke"],
    ]);
    expect(parsed.presets[4].data).toMatchObject({ size: 2000 });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(parsed.problems.map((p) => [p.item, p.reason])).toEqual([
      ["“No data”", "Its gradient settings are missing or unreadable."],
      ["“One stop”", "Its gradient settings are missing or unreadable."],
      ["“Unknown kind”", expect.stringMatching(/“hologram” is not a kind of preset/)],
      ["“No kind”", "It doesn’t say what kind of preset it is."],
      ["Entry 10", "It isn’t a preset."],
      ["Entry 11", "It isn’t a preset."],
      ["Entry 12", "It isn’t a preset."],
    ]);
    expect(parsed.notes.join(" ")).toMatch(/newer version/);
    expect(parsed.notes.join(" ")).toMatch(/1 preset in “messy.json” had no name/);
  });

  it("reads a bare list, and several files at once, one of them unreadable", async () => {
    const good = new File([JSON.stringify([{ kind: "gradient", name: "A", data: gradient("#000000", "#ffffff") }])], "a.json");
    const bad = new File(["not json at all"], "b.json");
    const boom = new File(["x"], "c.json");
    Object.defineProperty(boom, "text", { value: () => Promise.reject(new Error("gone")) });
    const huge = new File(["x"], "d.json");
    Object.defineProperty(huge, "size", { value: 500 * 1024 * 1024 });
    const parsed = await readPresetFiles([good, bad, boom, huge]);
    expect(parsed.presets.map((p) => p.name)).toEqual(["A"]);
    expect(parsed.problems.map((p) => [p.file, p.reason])).toEqual([
      ["b.json", expect.stringMatching(/JSON/)],
      ["c.json", "The file couldn’t be read."],
      ["d.json", expect.stringMatching(/too big/)],
    ]);
  });
});

describe("importing", () => {
  const incoming = (list: { kind?: string; name: string; data?: unknown; group?: string }[]) =>
    parsePresetFile(JSON.stringify({ presets: list.map((p) => ({ kind: "gradient", data: gradient("#ff0000", "#00ff00"), ...p })) }), "set.json").presets;

  const seed = () => {
    ok(addPreset("gradient", "Dusk", gradient("#110033", "#ff8800"), { group: "Skies" }));
    ok(addPreset("gradient", "Dawn", gradient("#ffeecc", "#88aaff")));
  };

  it("sorts what is read into new, identical and conflicting — and changes nothing yet", () => {
    seed();
    const before = localStorage.getItem(PRESET_LIBRARY_KEY);
    const plan = planImport(
      getLibrary(),
      incoming([
        { name: "Noon" },
        { name: "DUSK" },
        { name: "Dawn", data: gradient("#ffeecc", "#88aaff") },
        // The same name as a preset of another kind is not a conflict.
        { kind: "brush", name: "Dusk", data: DEFAULT_BRUSH },
      ])
    );
    expect(plan.fresh.map((p) => p.name)).toEqual(["Noon", "Dusk"]);
    expect(plan.identical.map((p) => p.name)).toEqual(["Dawn"]);
    expect(plan.conflicts.map((c) => [c.incoming.name, c.existing.name, c.suggestedName])).toEqual([["DUSK", "Dusk", "DUSK (2)"]]);
    expect(localStorage.getItem(PRESET_LIBRARY_KEY)).toBe(before);
  });

  it("replace, keep both and skip each do what they say", () => {
    seed();
    ok(addPreset("gradient", "Night", gradient("#000000", "#111133")));
    const plan = planImport(getLibrary(), incoming([{ name: "Dusk", group: "Imported" }, { name: "Dawn" }, { name: "Night" }, { name: "Noon" }]));
    const [dusk, dawn, night] = plan.conflicts;
    const decisions: ConflictDecisions = {
      [dusk.key]: { action: "replace" },
      [dawn.key]: { action: "keepBoth", name: "Dawn (imported)" },
      [night.key]: { action: "skip" },
    };
    expect(decisionErrors(getLibrary(), plan, decisions)).toEqual({});
    const duskId = dusk.existing.id;
    const result = applyImport(plan, decisions);
    expect(result).toMatchObject({ ok: true, added: 2, replaced: 1, skipped: 1, identical: 0 });
    const lib = presetsOf(getLibrary(), "gradient");
    expect(lib.map((p) => p.name)).toEqual(["Dusk", "Dawn", "Night", "Noon", "Dawn (imported)"]);
    // Replaced in place: same preset, new settings, and the group the file names.
    expect(lib[0]).toMatchObject({ id: duskId, group: "Imported" });
    expect(lib[0].data.stops[0].color).toBe("#ff0000");
    // Kept and skipped ones are untouched.
    expect(lib[1].data.stops[0].color).toBe("#ffeecc");
    expect(lib[2].data.stops[0].color).toBe("#000000");
    expect(getLibrary().groups).toEqual(["Skies", "Imported"]);
  });

  it("will not go ahead until every conflict has a decision and every new name is free", () => {
    seed();
    const plan = planImport(getLibrary(), incoming([{ name: "Dusk" }, { name: "Dawn" }, { name: "Noon" }]));
    const [dusk, dawn] = plan.conflicts;
    expect(decisionErrors(getLibrary(), plan, {})).toEqual({ [dusk.key]: "Choose what to do with this one.", [dawn.key]: "Choose what to do with this one." });
    const clash = (name: string) => decisionErrors(getLibrary(), plan, { [dusk.key]: { action: "keepBoth", name }, [dawn.key]: { action: "skip" } })[dusk.key];
    expect(clash("")).toMatch(/Give the incoming preset a name/);
    expect(clash("dusk")).toMatch(/already taken/); // the one in the library
    expect(clash("Dawn")).toMatch(/already taken/); // another one in the library
    expect(clash("Noon")).toMatch(/already taken/); // one coming in with this import
    expect(clash("Dusk II")).toBeUndefined();
    // Two incoming presets can't be kept under the same new name.
    const both = decisionErrors(getLibrary(), plan, { [dusk.key]: { action: "keepBoth", name: "Same" }, [dawn.key]: { action: "keepBoth", name: "same" } });
    expect(Object.keys(both)).toHaveLength(2);
    // Left alone, "keep both" uses names that are free.
    expect(decisionErrors(getLibrary(), plan, { [dusk.key]: { action: "keepBoth" }, [dawn.key]: { action: "keepBoth" } })).toEqual({});
  });

  it("skips undecided conflicts rather than overwrite anything", () => {
    seed();
    const plan = planImport(getLibrary(), incoming([{ name: "Dusk" }]));
    expect(applyImport(plan, {})).toMatchObject({ ok: true, added: 0, replaced: 0, skipped: 1 });
    expect(presetsOf(getLibrary(), "gradient")[0].data.stops[0].color).toBe("#110033");
  });

  it("handles the same name twice within the import", () => {
    seed();
    const plan = planImport(
      getLibrary(),
      incoming([{ name: "Noon" }, { name: "noon" }, { name: "Noon", data: gradient("#ffffff", "#000000") }, { name: "Dusk" }, { name: "Dusk", data: gradient("#ffffff", "#000000") }])
    );
    // Exact copies are dropped; different settings under one name come in numbered.
    expect(plan.fresh.map((p) => p.name)).toEqual(["Noon", "Noon (2)", "Dusk (2)"]);
    expect(plan.conflicts.map((c) => [c.incoming.name, c.suggestedName])).toEqual([["Dusk", "Dusk (3)"]]);
    expect(plan.notes.join(" ")).toMatch(/1 preset was in the import twice/);
    expect(plan.notes.join(" ")).toMatch(/comes in as “Noon \(2\)”/);
  });

  it("imports fifty conflicts in one go, into every store, or not at all", () => {
    for (let i = 0; i < 50; i++) ok(addPreset("gradient", `G${i}`, gradient("#000000", "#ffffff")));
    saveStrokePreset("Edge", { ...defaultStyle("stroke"), size: 1 });
    saveUserPreset("Look", { basic: { contrast: 10 } } as never);
    const list = [
      ...Array.from({ length: 50 }, (_, i) => ({ name: `G${i}` })),
      { kind: "stroke", name: "Edge", data: { ...defaultStyle("stroke"), size: 4 } },
      { kind: "cameraRaw", name: "Look", data: { basic: { contrast: 55 } } },
    ];
    const plan = planImport(getLibrary(), incoming(list));
    expect(plan.conflicts).toHaveLength(52);
    const all = Object.fromEntries(plan.conflicts.map((c) => [c.key, { action: "replace" as const }]));

    // A refused write part-way leaves every store exactly as it was.
    const before = [PRESET_LIBRARY_KEY, STROKE_PRESETS_KEY, CAMERA_RAW_PRESETS_KEY].map((k) => localStorage.getItem(k));
    const real = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === CAMERA_RAW_PRESETS_KEY) throw new DOMException("full", "QuotaExceededError");
      real.call(this, key, value);
    });
    expect(applyImport(plan, all)).toMatchObject({ ok: false, added: 0, replaced: 0 });
    vi.restoreAllMocks();
    expect([PRESET_LIBRARY_KEY, STROKE_PRESETS_KEY, CAMERA_RAW_PRESETS_KEY].map((k) => localStorage.getItem(k))).toEqual(before);

    expect(applyImport(plan, all)).toMatchObject({ ok: true, added: 0, replaced: 52, skipped: 0 });
    expect(presetsOf(getLibrary(), "gradient").every((p) => p.data.stops[0].color === "#ff0000")).toBe(true);
    expect(loadStrokePresets()[0].stroke.size).toBe(4);
    expect(loadUserPresets()[0].patch.basic?.contrast).toBe(55);
  });

  it("leaves out what doesn't fit when a kind is full, and says which", () => {
    localStorage.setItem(
      STROKE_PRESETS_KEY,
      JSON.stringify(Array.from({ length: 199 }, (_, i) => ({ name: `S${i}`, stroke: defaultStyle("stroke") })))
    );
    const plan = planImport(getLibrary(), incoming([1, 2, 3].map((n) => ({ kind: "stroke", name: `New ${n}`, data: { ...defaultStyle("stroke"), size: n } }))));
    const result = applyImport(plan, {});
    expect(result).toMatchObject({ ok: true, added: 1 });
    expect(result.overLimit.map((p) => p.name)).toEqual(["New 2", "New 3"]);
    expect(presetsOf(getLibrary(), "stroke")).toHaveLength(200);
  });
});
