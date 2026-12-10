import { afterEach, describe, expect, it } from "vitest";
import {
  actionsFor,
  allConflicts,
  defaultKeymap,
  eventToBinding,
  findConflicts,
  formatBinding,
  getKeymap,
  normalizeBinding,
  normalizeOverrides,
  reservedReason,
  resetAction,
  resetAllShortcuts,
  setBindings,
  SHORTCUT_ACTIONS,
  SHORTCUTS_KEY,
  toolActionId,
} from "./shortcuts";
import { TOOLS } from "./tools";

afterEach(() => localStorage.clear());

describe("reading key presses", () => {
  it("names letters by the key, whatever Shift or Caps Lock did to them", () => {
    expect(eventToBinding({ key: "z", ctrlKey: true })).toBe("Mod+Z");
    expect(eventToBinding({ key: "Z", code: "KeyZ", metaKey: true, shiftKey: true })).toBe("Mod+Shift+Z");
    expect(eventToBinding({ key: "W" })).toBe("W");
  });

  it("names punctuation and digits by the physical key, so Shift doesn't change it", () => {
    expect(eventToBinding({ key: "{", code: "BracketLeft", shiftKey: true })).toBe("Shift+[");
    expect(eventToBinding({ key: ":", code: "Semicolon", ctrlKey: true, shiftKey: true })).toBe("Mod+Shift+;");
    expect(eventToBinding({ key: "!", code: "Digit1", shiftKey: true })).toBe("Shift+1");
  });

  it("understands shifted characters from events without a code", () => {
    expect(eventToBinding({ key: "?" })).toBe("Shift+/");
    expect(eventToBinding({ key: "+" })).toBe("Shift+=");
    expect(eventToBinding({ key: "{", shiftKey: true })).toBe("Shift+[");
  });

  it("goes by the physical key when Alt makes a special character (macOS)", () => {
    expect(eventToBinding({ key: "ƒ", code: "KeyF", metaKey: true, altKey: true })).toBe("Mod+Alt+F");
    expect(eventToBinding({ key: "Dead", code: "KeyE", altKey: true })).toBe("Alt+E");
  });

  it("ignores a modifier pressed on its own", () => {
    expect(eventToBinding({ key: "Control", ctrlKey: true })).toBeNull();
    expect(eventToBinding({ key: "Shift", shiftKey: true })).toBeNull();
  });

  it("names special keys", () => {
    expect(eventToBinding({ key: "Backspace", altKey: true })).toBe("Alt+Backspace");
    expect(eventToBinding({ key: "F5", shiftKey: true })).toBe("Shift+F5");
    expect(eventToBinding({ key: " " })).toBe("Space");
  });
});

describe("bindings", () => {
  it("normalises stored text and rejects what isn't a binding", () => {
    expect(normalizeBinding("Shift+Mod+z")).toBe("Mod+Shift+Z");
    expect(normalizeBinding("Hyper+Z")).toBeNull();
    expect(normalizeBinding("Mod+Shift")).toBeNull();
    expect(normalizeBinding("Mod+Mod+Z")).toBeNull();
    expect(normalizeBinding(42)).toBeNull();
  });

  it("reads as the keys printed on the keyboard", () => {
    expect(formatBinding("Mod+Shift+Z")).toBe("Ctrl+Shift+Z");
    expect(formatBinding("Shift+/")).toBe("?");
    expect(formatBinding("Shift+=")).toBe("+");
    expect(formatBinding("-")).toBe("−");
  });

  it("keeps the keys the editor needs for itself", () => {
    expect(reservedReason("Escape")).toMatch(/cancel/);
    expect(reservedReason("Shift+ArrowLeft")).toMatch(/nudg/);
    expect(reservedReason("Mod+V")).toMatch(/paste/);
    expect(reservedReason("Enter")).toMatch(/crop/);
    expect(reservedReason("Mod+Enter")).toBeNull();
    expect(reservedReason("K")).toBeNull();
  });
});

describe("the default keymap", () => {
  it("has unique ids and valid, unreserved defaults", () => {
    const ids = SHORTCUT_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const a of SHORTCUT_ACTIONS)
      for (const b of a.defaults) {
        expect(normalizeBinding(b), `${a.id}: ${b}`).toBe(b);
        expect(reservedReason(b), `${a.id}: ${b}`).toBeNull();
      }
  });

  it("ships without conflicts", () => {
    expect([...allConflicts(defaultKeymap()).entries()]).toEqual([]);
  });

  it("has a key for every tool", () => {
    const keymap = defaultKeymap();
    for (const t of TOOLS) expect(keymap[toolActionId(t.id)], t.id).toContain(t.shortcut);
  });

  it("lets a selection tool's Ctrl+A win over selecting layers, without calling it a conflict", () => {
    const keymap = defaultKeymap();
    expect(actionsFor(keymap, "Mod+A", { selectionTool: true }).map((a) => a.id)).toEqual(["select.all", "edit.selectAllLayers"]);
    expect(actionsFor(keymap, "Mod+A", { selectionTool: false }).map((a) => a.id)).toEqual(["edit.selectAllLayers"]);
    const found = findConflicts(keymap, "select.all", "Mod+A");
    expect(found.conflicts).toEqual([]);
    expect(found.shared.map((a) => a.id)).toEqual(["edit.selectAllLayers"]);
  });

  it("offers only Home's actions on the Home screen", () => {
    expect(actionsFor(defaultKeymap(), "Mod+O", { selectionTool: false, home: true }).map((a) => a.id)).toEqual(["file.import"]);
    expect(actionsFor(defaultKeymap(), "Mod+Z", { selectionTool: false, home: true })).toEqual([]);
  });
});

describe("saving changes", () => {
  it("saves only what changed, straight away", () => {
    setBindings("edit.undo", ["Mod+Alt+Z"]);
    expect(JSON.parse(localStorage.getItem(SHORTCUTS_KEY)!)).toEqual({ version: 1, overrides: { "edit.undo": ["Mod+Alt+Z"] } });
    expect(getKeymap()["edit.undo"]).toEqual(["Mod+Alt+Z"]);
    expect(getKeymap()["edit.redo"]).toEqual(["Mod+Shift+Z", "Mod+Y"]);
  });

  it("takes a reassigned key off the action that had it", () => {
    setBindings("tool.brush", ["V"], ["tool.move"]);
    expect(getKeymap()["tool.brush"]).toEqual(["V"]);
    expect(getKeymap()["tool.move"]).toEqual([]);
  });

  it("forgets an override once it matches the default again", () => {
    setBindings("edit.undo", ["Mod+Alt+Z"]);
    setBindings("edit.undo", ["Mod+Z"]);
    expect(localStorage.getItem(SHORTCUTS_KEY)).toBeNull();
  });

  it("resets one action, or all of them", () => {
    setBindings("edit.undo", ["Mod+Alt+Z"]);
    setBindings("view.grid", ["Mod+K"]);
    resetAction("edit.undo");
    expect(getKeymap()["edit.undo"]).toEqual(["Mod+Z"]);
    expect(getKeymap()["view.grid"]).toEqual(["Mod+K"]);
    resetAllShortcuts();
    expect(getKeymap()).toEqual(defaultKeymap());
  });

  it("reads changes another tab saved", () => {
    localStorage.setItem(SHORTCUTS_KEY, JSON.stringify({ version: 1, overrides: { "view.grid": ["Mod+K"] } }));
    expect(getKeymap()["view.grid"]).toEqual(["Mod+K"]);
  });

  it("survives damaged storage: bad entries are dropped, the rest kept", () => {
    localStorage.setItem(SHORTCUTS_KEY, "{not json");
    expect(getKeymap()).toEqual(defaultKeymap());
    expect(
      normalizeOverrides({
        overrides: { "edit.undo": ["Mod+Alt+Z", "Bogus+Q", "Escape", "Mod+Alt+Z"], "no.such": ["K"], "view.grid": "Mod+K" },
      })
    ).toEqual({ "edit.undo": ["Mod+Alt+Z"] });
  });
});
