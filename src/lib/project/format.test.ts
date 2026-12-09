import { describe, expect, it } from "vitest";
import type { AppState, ImageElement, LabelDesign, TextElement } from "../../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../defaults";
import type { Selection } from "../selection/mask";
import { parseImport } from "../storage";
import {
  BLOB_PREFIX,
  PROJECT_FORMAT,
  PROJECT_VERSION,
  ProjectError,
  blobRefs,
  buildProject,
  deflate,
  inflate,
  isIntact,
  openProject,
  parseProject,
  projectFileName,
  projectName,
  serializeProject,
} from "./format";
import { fingerprint } from "../scratch/pager";

const base = { x: 2, y: 2, width: 40, height: 8, rotation: 0, visible: true };
const text: TextElement = { ...base, id: "t1", type: "text", name: "Product", text: "Dried lemon", typography: { ...DEFAULT_TYPOGRAPHY } };
const PICTURE = `data:image/png;base64,${"iVBORw0KGgo".repeat(2000)}`;
const picture: ImageElement = { ...base, id: "i1", type: "image", name: "Photo", src: PICTURE, fit: "contain" } as ImageElement;
const design = (id: string, name: string, elements = [text, picture] as LabelDesign["elements"]): LabelDesign => ({
  id,
  name,
  width: 60,
  height: 30,
  unit: "mm",
  background: "#ffffff",
  border: { ...NO_BORDER },
  elements,
});
const state: AppState = {
  version: 1,
  designs: [design("d1", "Jar"), design("d2", "Bottle")],
  activeId: "d2",
  print: { startNumber: 7, count: 30, gap: 4 },
};
const selection = (): Selection => {
  const data = new Uint8ClampedArray(60 * 30);
  for (let y = 5; y < 15; y += 1) for (let x = 10; x < 30; x += 1) data[y * 60 + x] = x === 10 ? 128 : 255;
  return { width: 60, height: 30, pxPerMm: 1, data };
};

describe("a project file", () => {
  it("round-trips the designs, the print run, the open design and the selections", () => {
    const sel = selection();
    const opened = parseProject(serializeProject({ state, selections: { d1: sel, d2: null } }, { savedAt: 1000, revision: 900 }));
    expect(opened.intact).toBe(true);
    expect(opened.meta).toEqual({ savedAt: 1000, revision: 900, name: "Bottle + 1 more" });
    expect(opened.state.designs.map((d) => d.name)).toEqual(["Jar", "Bottle"]);
    expect(opened.state.activeId).toBe("d2");
    expect(opened.state.print).toEqual(state.print);
    expect((opened.state.designs[0].elements[0] as TextElement).text).toBe("Dried lemon");
    expect((opened.state.designs[0].elements[1] as ImageElement).src).toBe(PICTURE);
    expect(Object.keys(opened.selections)).toEqual(["d1"]);
    expect(opened.selections.d1).toMatchObject({ width: 60, height: 30, pxPerMm: 1 });
    expect(Array.from(opened.selections.d1!.data)).toEqual(Array.from(sel.data));
  });

  it("is JSON with an envelope that names the format and its version", () => {
    const file = JSON.parse(serializeProject({ state, selections: {} })) as Record<string, unknown>;
    expect(file.format).toBe(PROJECT_FORMAT);
    expect(file.formatVersion).toBe(PROJECT_VERSION);
    expect(Object.keys(file)).toEqual(["format", "formatVersion", "savedAt", "revision", "name", "checksum", "body"]);
  });

  it("leaves out an open smart object's contents tab, and shows its parent instead", () => {
    const tab: LabelDesign = { ...design("tab", "Contents"), smartContentOf: { designId: "d1", sourceId: "s1" } };
    const opened = parseProject(serializeProject({ state: { ...state, designs: [...state.designs, tab], activeId: "tab" }, selections: {} }));
    expect(opened.state.designs.map((d) => d.id)).toEqual(["d1", "d2"]);
    expect(opened.state.activeId).toBe("d1");
  });

  it("names a project after its design, or its designs", () => {
    expect(projectName({ ...state, designs: [state.designs[0]] })).toBe("Jar");
    expect(projectName(state)).toBe("Bottle + 1 more");
    expect(projectFileName("Jar: 250 g / lot #4")).toBe("Jar 250 g  lot 4.labelproj");
    expect(projectFileName("///")).toBe("label-project.labelproj");
  });

  it("notices a file changed outside the editor, and still opens what it holds", () => {
    const file = buildProject({ state, selections: {} });
    file.body.project.designs[0] = { ...file.body.project.designs[0], name: "Edited by hand" };
    const opened = openProject(JSON.parse(JSON.stringify(file)));
    expect(opened.intact).toBe(false);
    expect(opened.state.designs[0].name).toBe("Edited by hand");
  });

  it("refuses a file cut short, a file that is not a project, and one from a newer editor", () => {
    const whole = serializeProject({ state, selections: {} });
    expect(() => parseProject(whole.slice(0, whole.length / 2))).toThrow(/damaged/);
    expect(() => parseProject(JSON.stringify({ version: 1, designs: state.designs }))).toThrow(/not a label project/);
    const newer = { ...buildProject({ state, selections: {} }), formatVersion: PROJECT_VERSION + 1 };
    const error = (() => {
      try {
        openProject(newer);
      } catch (e) {
        return e;
      }
    })();
    expect(error).toBeInstanceOf(ProjectError);
    expect((error as ProjectError).reason).toBe("newer");
    expect(() => openProject({ ...buildProject({ state, selections: {} }), body: { project: { designs: [] } } })).toThrow(/no designs/);
  });

  it("puts what it opens through the same checks as any import", () => {
    const file = buildProject({ state, selections: {} });
    const hostile = JSON.parse(JSON.stringify(file)) as typeof file;
    (hostile.body.project.designs[0] as unknown as Record<string, unknown>).width = 1e9;
    (hostile.body.project.designs[0].elements[1] as unknown as Record<string, unknown>).src = "javascript:alert(1)";
    (hostile.body.selections as Record<string, unknown>).d1 = { width: 60, height: 30, pxPerMm: 1, runs: [255, 5] };
    const opened = openProject(hostile);
    expect(opened.state.designs[0].width).toBeLessThanOrEqual(2000);
    expect((opened.state.designs[0].elements[1] as ImageElement).src).not.toContain("javascript:");
    // Runs that do not cover the grid are not a selection.
    expect(opened.selections.d1).toBeUndefined();
  });

  it("can be imported: its designs join the ones open", () => {
    const result = parseImport(serializeProject({ state, selections: {} }));
    expect(result.designs.map((d) => d.name)).toEqual(["Jar", "Bottle"]);
    expect(result.print).toEqual(state.print);
  });
});

describe("pictures kept beside the document", () => {
  const file = buildProject({ state, selections: {} });

  it("moves each big string out once, however many layers hold it", () => {
    const { file: small, blobs } = deflate(file, fingerprint);
    expect(blobs.size).toBe(1);
    const [id] = [...blobs.keys()];
    expect(blobs.get(id)).toBe(PICTURE);
    expect(blobRefs(small)).toEqual([id]);
    expect(small.external).toBe(true);
    expect((small.body.project.designs[1].elements[1] as ImageElement).src).toBe(`${BLOB_PREFIX}${id}`);
    expect(JSON.stringify(small).length).toBeLessThan(5000);
    expect(isIntact(small)).toBe(true);
    // The original is untouched, and layers without pictures are the same objects.
    expect((file.body.project.designs[0].elements[1] as ImageElement).src).toBe(PICTURE);
    expect(small.body.project.designs[0].elements[0]).toBe(file.body.project.designs[0].elements[0]);
  });

  it("puts them back to give the same project", async () => {
    const { file: small, blobs } = deflate(file, fingerprint);
    const whole = await inflate(JSON.parse(JSON.stringify(small)), async (id) => blobs.get(id)!);
    expect(whole.external).toBeUndefined();
    expect(whole.checksum).toBe(file.checksum);
    expect(openProject(whole).intact).toBe(true);
    expect(whole.body).toEqual(file.body);
  });

  it("fails when a picture is gone, and cannot be opened without them", async () => {
    const { file: small } = deflate(file, fingerprint);
    await expect(inflate(small, async () => Promise.reject(new Error("gone")))).rejects.toThrow("gone");
    expect(() => openProject(small)).toThrow(/part of an autosave/);
  });

  it("knows when the document itself was changed", () => {
    const { file: small } = deflate(file, fingerprint);
    const changed = JSON.parse(JSON.stringify(small)) as typeof small;
    changed.body.project.designs[0].name = "x";
    expect(isIntact(changed)).toBe(false);
  });
});
