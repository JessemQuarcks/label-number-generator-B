import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { MemoryDisk } from "./lib/autosave/disks";
import { SESSIONS_KEY } from "./lib/autosave/session";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "./lib/defaults";
import { parseProject, serializeProject } from "./lib/project/format";
import { REVISION_KEY, STORAGE_KEY } from "./lib/storage";
import { WORKSPACE_KEY } from "./lib/workspace";
import type { AppState, TextElement } from "./types";

/** Autosave and recovery, in the editor: what is saved, when, and what a new start does with it. */

// Each test starts the whole editor and waits out a real one-second save delay at least once.
vi.setConfig({ testTimeout: 20_000 });

const product: TextElement = {
  id: "t-product",
  type: "text",
  name: "Product",
  text: "Lemon",
  x: 5,
  y: 5,
  width: 40,
  height: 8,
  rotation: 0,
  visible: true,
  typography: { ...DEFAULT_TYPOGRAPHY },
};
const project = (count: number, name = "Jar"): AppState => ({
  version: 1,
  designs: [{ id: "d1", name, width: 60, height: 30, unit: "mm", background: "#ffffff", border: { ...NO_BORDER }, elements: [product] }],
  activeId: "d1",
  print: { startNumber: 10, count, gap: 4 },
});
/** The editor's small copy in localStorage, as a session that saved at `revision` left it. */
const seedLocal = (state: AppState, revision?: number) => {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  if (revision) localStorage.setItem(REVISION_KEY, String(revision));
};
/** Start the editor again, as a reload would: same disk, same localStorage. */
const start = (disk: MemoryDisk | null) => render(<App autosaveDisk={disk} />);
const howMany = () => screen.getByLabelText("How many") as HTMLInputElement;
const setHowMany = async (n: number) => {
  await userEvent.clear(howMany());
  await userEvent.type(howMany(), String(n));
};
const versionKeys = (disk: MemoryDisk) => [...disk.records.keys()].filter((k) => k.startsWith("v-"));
/** Wait for the autosave that follows a change (it waits a second for changes to settle). */
const autosaved = (disk: MemoryDisk, more = 0) => {
  const before = disk.writes.length + more;
  return waitFor(() => expect(disk.writes.length).toBeGreaterThan(before), { timeout: 4000 });
};
const statusBar = () => screen.getByTestId("autosave-status");
const notice = () => screen.queryByRole("status", { name: "" })?.textContent ?? "";
const openDialog = async () => {
  await userEvent.click(statusBar());
  return screen.findByRole("dialog", { name: "Autosave & recovery" });
};

/** jsdom's files have no text(); browsers' do. */
const readText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
if (!Blob.prototype.text) {
  Blob.prototype.text = function (this: Blob) {
    return readText(this);
  };
}

beforeEach(() => {
  seedLocal(project(2));
});

describe("autosave", () => {
  it("is on by default and saves the project a moment after a change", async () => {
    const disk = new MemoryDisk();
    start(disk);
    // What the editor opened with goes in first: it was nowhere on the disk.
    await autosaved(disk);
    await waitFor(() => expect(statusBar()).toHaveTextContent(/^Saved \d/));
    await setHowMany(7);
    await waitFor(async () => {
      const text = disk.records.get(versionKeys(disk).at(-1) ?? "") ?? "";
      expect(text).toContain('"count":7');
    }, { timeout: 4000 });
    expect(statusBar()).toHaveTextContent(/^Saved \d/);
  });

  it("writes nothing when it is turned off, and says so", async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ autosave: { enabled: false } }));
    const disk = new MemoryDisk();
    start(disk);
    await waitFor(() => expect(statusBar()).toHaveTextContent("Autosave off"));
    await setHowMany(7);
    await new Promise((r) => setTimeout(r, 1300));
    expect(disk.writes).toEqual([]);

    // Turned on from the dialog, it starts saving.
    const dialog = await openDialog();
    expect(within(dialog).getByTestId("autosave-state")).toHaveTextContent("Off — nothing is being saved for you");
    await userEvent.click(within(dialog).getByRole("switch", { name: "Autosave the project after every change" }));
    await autosaved(disk);
    expect(versionKeys(disk)).toHaveLength(1);
  });

  it("has no indicator and saves nothing where there is nowhere to save", async () => {
    start(null);
    await setHowMany(7);
    expect(screen.queryByTestId("autosave-status")).toBeNull();
  });

  it("says once when saving fails, keeps the editor working, and recovers when the disk does", async () => {
    const disk = new MemoryDisk();
    start(disk);
    await autosaved(disk);
    disk.failing = "error";
    await setHowMany(7);
    await waitFor(() => expect(statusBar()).toHaveTextContent("Autosave failed"), { timeout: 4000 });
    expect(notice()).toMatch(/Autosave failed/);
    expect(howMany()).toHaveValue(7);
    disk.failing = null;
    await setHowMany(8);
    await waitFor(() => expect(statusBar()).toHaveTextContent(/^Saved \d/), { timeout: 4000 });
    expect(disk.records.get(versionKeys(disk).at(-1)!)).toContain('"count":8');
  });
});

describe("closing or reloading the page", () => {
  it("saves a change still waiting its turn, in one write, and the next start opens with it", async () => {
    const disk = new MemoryDisk();
    const first = start(disk);
    await autosaved(disk);
    await setHowMany(64);
    const writes = disk.writes.length;
    // The page goes away before the one-second wait is up.
    window.dispatchEvent(new Event("pagehide"));
    await waitFor(() => expect(disk.writes.length).toBe(writes + 1));
    expect(disk.writes.at(-1)).toMatch(/^v-/);
    first.unmount();

    // Next start: the browser's small copy never got that change (as when it is full).
    seedLocal(project(2), 100);
    start(disk);
    await waitFor(() => expect(howMany()).toHaveValue(64));
  });

  it("flushes the browser's own small copy too", async () => {
    start(null);
    await setHowMany(31);
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).print.count).toBe(31);
    expect(Number(localStorage.getItem(REVISION_KEY))).toBeGreaterThan(0);
  });

  it("warns before leaving only when nothing holds the latest changes", async () => {
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const disk = new MemoryDisk();
    start(disk);
    await autosaved(disk);
    // The browser's copy is refused (full), but autosave has the work: no warning.
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string) {
      if (key === STORAGE_KEY) throw new DOMException("full", "QuotaExceededError");
    });
    await setHowMany(5);
    await autosaved(disk);
    expect(leave()).toBe(false);
    expect(notice()).not.toMatch(/storage is full/);
    // Autosave failing as well: now leaving would lose work.
    disk.failing = "error";
    await setHowMany(6);
    await waitFor(() => expect(statusBar()).toHaveTextContent("Autosave failed"), { timeout: 4000 });
    await waitFor(() => expect(leave()).toBe(true));
    setItem.mockRestore();
  });
});

describe("recovery at start-up", () => {
  /** A disk holding an autosave of `state`, made by an earlier session. */
  const diskWith = async (state: AppState, revision: number) => {
    const disk = new MemoryDisk();
    const { AutosaveStore } = await import("./lib/autosave/store");
    await new AutosaveStore(disk, "earlier").save({ state, selections: {} }, { revision });
    return disk;
  };

  it("brings back the autosave when the browser's own copy is behind it", async () => {
    // localStorage stopped taking saves (it was full) at revision 100; autosave went on to 200.
    seedLocal(project(2), 100);
    const disk = await diskWith(project(42), 200);
    start(disk);
    await waitFor(() => expect(howMany()).toHaveValue(42));
    expect(notice()).toMatch(/^Opened your project from the autosave of \d/);
    // It is where the history starts: there is nothing older to undo to.
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();
    // And the browser's copy is brought up to date with it.
    await waitFor(() => expect(localStorage.getItem(REVISION_KEY)).toBe("200"));
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!).print.count).toBe(42);
  });

  it("brings it back when the browser's copy is gone altogether", async () => {
    localStorage.removeItem(STORAGE_KEY);
    const disk = await diskWith(project(42, "Honey"), 200);
    start(disk);
    await waitFor(() => expect(howMany()).toHaveValue(42));
    expect(screen.getByLabelText("Design name")).toHaveValue("Honey");
  });

  it("leaves things alone when the browser's copy is the same or newer", async () => {
    seedLocal(project(5), 300);
    const disk = await diskWith(project(42), 200);
    start(disk);
    await autosaved(disk); // the newer state it opened with is saved over the older autosave
    expect(howMany()).toHaveValue(5);
    expect(notice()).toBe("");
    expect(disk.records.get(versionKeys(disk).at(-1)!)).toContain('"count":5');
  });

  it("says so when the last session never closed", async () => {
    seedLocal(project(2), 100);
    localStorage.setItem(SESSIONS_KEY, JSON.stringify({ dead: Date.now() - 10 * 60_000 }));
    const disk = await diskWith(project(42), 200);
    start(disk);
    await waitFor(() => expect(howMany()).toHaveValue(42));
    expect(notice()).toMatch(/^The editor did not close normally last time\. Recovered your work from the autosave of/);
  });

  it("does not load it when recovery is off, but says it is there and can go back to it", async () => {
    localStorage.setItem(WORKSPACE_KEY, JSON.stringify({ autosave: { recover: false } }));
    seedLocal(project(2), 100);
    const disk = await diskWith(project(42, "Honey"), 200);
    start(disk);
    await waitFor(() => expect(notice()).toMatch(/An autosave from .* is newer than what opened/));
    expect(howMany()).toHaveValue(2);

    const dialog = await openDialog();
    expect(within(dialog).getByRole("status")).toHaveTextContent(/is newer than what the editor opened with/);
    // What opened is saved as the newest version; the one from the earlier session is kept beneath it.
    const list = within(dialog).getByRole("list", { name: "Autosaved versions" });
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2), { timeout: 4000 });
    const earlier = within(list).getAllByRole("listitem")[1];
    expect(earlier).toHaveTextContent("Honey · End of an earlier session · 1 design");
    await userEvent.click(within(earlier).getByRole("button", { name: "Go back to this" }));
    await waitFor(() => expect(howMany()).toHaveValue(42));
    expect(screen.getByLabelText("Design name")).toHaveValue("Honey");
    // What was open before going back is a version too.
    const index = JSON.parse(disk.records.get("index")!) as { versions: { note?: string }[] };
    expect(index.versions.some((v) => v.note?.startsWith("Before going back to"))).toBe(true);
    // And going back is an edit: Undo returns the designs.
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByLabelText("Design name")).toHaveValue("Jar");
  });

  it("does not replace work already begun before the autosave was read", async () => {
    seedLocal(project(2), 100);
    const disk = await diskWith(project(42), 200);
    // The disk is slow to answer; the user is not.
    const keys = disk.keys.bind(disk);
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    disk.keys = async () => {
      await gate;
      return keys();
    };
    start(disk);
    await setHowMany(3);
    release();
    await waitFor(() => expect(notice()).toMatch(/is newer than what opened/));
    expect(howMany()).toHaveValue(3);
  });

  it("uses the version before when the newest is damaged", async () => {
    seedLocal(project(2), 100);
    const disk = await diskWith(project(41), 150);
    const { AutosaveStore } = await import("./lib/autosave/store");
    const later = await new AutosaveStore(disk, "later", () => Date.now() + 60_000).save({ state: project(42), selections: {} }, { revision: 200 });
    disk.records.set(`v-${later.id}`, disk.records.get(`v-${later.id}`)!.slice(0, 200));
    start(disk);
    await waitFor(() => expect(howMany()).toHaveValue(41));
  });
});

describe("the project file", () => {
  it("saves everything open as one file with Ctrl+S", async () => {
    const saved: { text: string; name: string }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ text: "", name: this.download });
    });
    const blobs: Blob[] = [];
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (b: Blob) => (blobs.push(b), "blob:x"), revokeObjectURL: () => {} }));
    start(null);
    await setHowMany(9);
    fireEvent.keyDown(document.body, { key: "s", code: "KeyS", ctrlKey: true });
    expect(saved.map((s) => s.name)).toEqual(["Jar.labelproj"]);
    const opened = parseProject(await readText(blobs[0]));
    expect(opened.intact).toBe(true);
    expect(opened.state.print.count).toBe(9);
    expect(notice()).toBe("Saved the project as Jar.labelproj.");
    click.mockRestore();
  });

  it("opens a project in place of what is open, after asking, and Undo brings that back", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const disk = new MemoryDisk();
    start(disk);
    await autosaved(disk);
    const file = new File([serializeProject({ state: project(77, "Honey"), selections: {} })], "honey.labelproj", { type: "application/json" });
    await userEvent.upload(screen.getByLabelText("Open a project file"), file);
    await waitFor(() => expect(howMany()).toHaveValue(77));
    expect(confirm.mock.calls[0][0]).toMatch(/^Open "Honey"\? It replaces the 1 design open now\./);
    expect(screen.getByLabelText("Design name")).toHaveValue("Honey");
    expect(notice()).toBe('Opened "Honey".');
    // What was open was kept as a version first.
    const index = JSON.parse(disk.records.get("index")!) as { versions: { note?: string }[] };
    expect(index.versions.some((v) => v.note === "Before opening honey.labelproj")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByLabelText("Design name")).toHaveValue("Jar");
    confirm.mockRestore();
  });

  it("leaves everything as it was when the answer is no, or the file is not a project", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    start(null);
    const input = screen.getByLabelText("Open a project file");
    await userEvent.upload(input, new File([serializeProject({ state: project(77), selections: {} })], "p.labelproj"));
    await waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(howMany()).toHaveValue(2);
    await userEvent.upload(input, new File(['{"hello":1}'], "other.json", { type: "application/json" }));
    await waitFor(() => expect(notice()).toBe("That is not a label project file."));
    const whole = serializeProject({ state: project(77), selections: {} });
    await userEvent.upload(input, new File([whole.slice(0, whole.length - 40)], "cut.labelproj"));
    await waitFor(() => expect(notice()).toMatch(/damaged/));
    expect(howMany()).toHaveValue(2);
    confirm.mockRestore();
  });
});
