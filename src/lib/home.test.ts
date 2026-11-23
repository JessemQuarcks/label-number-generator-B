import { describe, expect, it } from "vitest";
import type { LabelDesign } from "../types";
import { createBlankDesign } from "./defaults";
import type { HomePrefs } from "./home";
import {
  COMMON_PRESETS,
  DEFAULT_HOME,
  DEFAULT_PROJECT,
  designFromSettings,
  editedAgo,
  hideProject,
  homeProjects,
  moveProject,
  normalizeHomePrefs,
  normalizeSavedPresets,
  orderedProjects,
  showProject,
  sizeLabel,
} from "./home";
import { normalizeDesign } from "./storage";

const design = (id: string, name: string, updatedAt?: number): LabelDesign => ({
  ...createBlankDesign(name),
  id,
  ...(updatedAt ? { updatedAt } : {}),
});

const designs = [design("a", "Alpha", 100), design("b", "Bravo", 300), design("c", "Charlie", 200), design("d", "delta")];
const prefs = (p: Partial<HomePrefs> = {}): HomePrefs => ({ ...DEFAULT_HOME, ...p });
const ids = (list: LabelDesign[]) => list.map((d) => d.id);

describe("Home order", () => {
  it("shows the most recently edited first", () => {
    expect(ids(orderedProjects(designs, prefs()))).toEqual(["b", "c", "a", "d"]);
  });

  it("can sort by name", () => {
    expect(ids(orderedProjects(designs, prefs({ sort: "name" })))).toEqual(["a", "b", "c", "d"]);
  });

  it("limits how many previews are shown", () => {
    expect(ids(homeProjects(designs, prefs({ maxPreviews: 2 })))).toEqual(["b", "c"]);
  });

  it("leaves out projects removed from Home, and brings them back", () => {
    const hidden = hideProject(prefs(), "b");
    expect(ids(orderedProjects(designs, hidden))).toEqual(["c", "a", "d"]);
    expect(ids(orderedProjects(designs, showProject(hidden, "b")))).toEqual(["b", "c", "a", "d"]);
  });

  it("moves a project and keeps the user's order", () => {
    const moved = moveProject(designs, prefs(), "d", 0);
    expect(moved.sort).toBe("custom");
    expect(ids(orderedProjects(designs, moved))).toEqual(["d", "b", "c", "a"]);
    // A project added later leads, without disturbing the rest.
    const more = [...designs, design("e", "Echo", 50)];
    expect(ids(orderedProjects(more, moved))).toEqual(["e", "d", "b", "c", "a"]);
  });

  it("keeps a moved project in range", () => {
    expect(ids(orderedProjects(designs, moveProject(designs, prefs(), "b", 99)))).toEqual(["c", "a", "d", "b"]);
  });
});

describe("Home settings storage", () => {
  it("falls back to defaults on junk and clamps the preview limit", () => {
    expect(normalizeHomePrefs("junk")).toEqual(DEFAULT_HOME);
    const p = normalizeHomePrefs({ maxPreviews: 999, sort: "sideways", hidden: ["a", 3, "a"], showOnStartup: false });
    expect(p).toMatchObject({ maxPreviews: 60, sort: "recent", hidden: ["a"], showOnStartup: false });
  });

  it("keeps valid saved presets and drops broken ones", () => {
    const list = normalizeSavedPresets([
      { id: "p1", label: "Jam jar", settings: { ...COMMON_PRESETS[1].settings } },
      { id: "p2", label: "Broken", settings: { width: -1, height: 10 } },
      "nope",
    ]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: "p1", label: "Jam jar", settings: { width: 100, height: 50 } });
  });
});

describe("new projects", () => {
  it("builds a design from the chosen settings", () => {
    const d = designFromSettings({
      ...DEFAULT_PROJECT,
      name: "Honey",
      width: 63.5,
      height: 38.1,
      unit: "cm",
      background: "#fff8e1",
      borderStyle: "dashed",
      borderWidth: 0.3,
      cornerRadius: 50,
    });
    expect(d).toMatchObject({ name: "Honey", width: 63.5, height: 38.1, unit: "cm", background: "#fff8e1" });
    expect(d.border).toMatchObject({ style: "dashed", width: 0.3, radius: 19.05 });
    // The serial number fits inside even a small label.
    const [serial] = d.elements;
    expect(serial.type).toBe("number");
    expect(serial.x + serial.width).toBeLessThanOrEqual(63.5);
    expect(serial.y + serial.height).toBeLessThanOrEqual(38.1);
  });

  it("can start without a serial number or a border", () => {
    const d = designFromSettings({ ...DEFAULT_PROJECT, serialNumber: false, borderStyle: "none" });
    expect(d.elements).toEqual([]);
    expect(d.border.style).toBe("none");
  });

  it("labels sizes in the project's unit", () => {
    expect(sizeLabel({ width: 120, height: 90, unit: "mm" })).toBe("120 × 90 mm");
    expect(sizeLabel({ width: 120, height: 90, unit: "cm" })).toBe("12 × 9 cm");
  });
});

describe("last edited", () => {
  it("is saved with the design", () => {
    expect(normalizeDesign({ ...createBlankDesign(), updatedAt: 1700000000000 })?.updatedAt).toBe(1700000000000);
    expect(normalizeDesign({ ...createBlankDesign(), updatedAt: "yesterday" })?.updatedAt).toBeUndefined();
  });

  it("reads naturally", () => {
    const now = 1_700_000_000_000;
    expect(editedAgo(now - 20_000, now)).toBe("edited just now");
    expect(editedAgo(now - 5 * 60_000, now)).toBe("edited 5 min ago");
    expect(editedAgo(now - 3 * 3_600_000, now)).toBe("edited 3 h ago");
    expect(editedAgo(undefined, now)).toBe("");
  });
});
