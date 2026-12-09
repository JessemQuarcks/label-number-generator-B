import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * What the editor downloads before it can start. The filter engines and the
 * big dialogs are most of the code and none of them is needed to open a
 * design, so they are loaded on demand — which only holds while nothing on
 * the startup path imports them directly. One stray `import` would quietly
 * put them all back; this walks the real import graph to catch it.
 */
const SRC = resolve(__dirname, "..");

const resolveImport = (from: string, spec: string): string | null => {
  if (!spec.startsWith(".")) return null;
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, resolve(base, "index.ts"), resolve(base, "index.tsx")]) {
    if (existsSync(candidate) && /\.tsx?$/.test(candidate)) return candidate;
  }
  return null;
};

/** Modules a file imports when it loads — not `import type`, and not `import()`. */
const staticImports = (file: string): string[] => {
  const source = readFileSync(file, "utf8");
  const out: string[] = [];
  const pattern = /^\s*(?:import|export)\s+(?!type\b)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;
  for (let m = pattern.exec(source); m; m = pattern.exec(source)) {
    const target = resolveImport(file, m[1]);
    if (target) out.push(target);
  }
  return out;
};

/** Every file loaded at startup, with the chain of imports that reaches it. */
const startupGraph = (entry: string): Map<string, string[]> => {
  const reached = new Map<string, string[]>([[entry, [entry]]]);
  const queue = [entry];
  while (queue.length) {
    const file = queue.shift() as string;
    for (const next of staticImports(file)) {
      if (reached.has(next)) continue;
      reached.set(next, [...(reached.get(file) as string[]), next]);
      queue.push(next);
    }
  }
  return reached;
};

const rel = (file: string) => file.slice(SRC.length + 1);
const graph = startupGraph(resolve(SRC, "main.tsx"));
const chainTo = (file: string) => (graph.get(resolve(SRC, file)) ?? []).map(rel).join(" → ");

describe("what loads at startup", () => {
  it("reaches the editor itself (the walk works)", () => {
    for (const file of ["App.tsx", "components/Canvas.tsx", "components/Label.tsx", "lib/filters/index.ts", "lib/filters/cameraRaw.ts", "lib/filters/filterGallery.ts", "lib/filters/liquify.ts", "lib/filters/vanishingPoint.ts", "lib/jobs/index.ts", "lib/jobs/render.ts", "lib/jobs/pool.ts"]) {
      expect(graph.has(resolve(SRC, file)), file).toBe(true);
    }
  });

  it.each([
    "lib/filters/cameraRawEngine.ts",
    "lib/filters/cameraRawRender.ts",
    "lib/filters/galleryEngine.ts",
    "lib/filters/filterGalleryRender.ts",
    "lib/filters/liquifyEngine.ts",
    "lib/filters/vanishingPointRender.ts",
    "lib/filters/vpGeometry.ts",
    "lib/filters/vpExport.ts",
    "lib/filters/meshWarp.ts",
    "lib/filters/puppetWarpEngine.ts",
    "lib/filters/perspectiveWarpRender.ts",
    "lib/filters/stack.ts",
    "lib/jobs/tasks.ts",
    "lib/fill/contentAware.ts",
  ])("leaves the filter engine %s for the worker and the dialogs", (file) => {
    expect(existsSync(resolve(SRC, file))).toBe(true);
    expect(chainTo(file)).toBe("");
  });

  it.each([
    "components/CameraRaw.tsx",
    "components/BlurGallery.tsx",
    "components/FilterGallery.tsx",
    "components/Liquify.tsx",
    "components/VanishingPoint.tsx",
    "components/PuppetWarp.tsx",
    "components/PerspectiveWarp.tsx",
    "components/FilterDialogs.tsx",
    "components/LayerStyleDialog.tsx",
    "components/MemoryDialog.tsx",
    "components/ModelManagerDialog.tsx",
    "components/NewProjectDialog.tsx",
    "components/HomeSettingsDialog.tsx",
    "components/AdjustmentEditor.tsx",
    "components/ExportDialog.tsx",
    "components/AutosaveDialog.tsx",
  ])("leaves the dialog %s to load on demand", (file) => {
    expect(existsSync(resolve(SRC, file))).toBe(true);
    expect(chainTo(file)).toBe("");
  });

  it("does not load the static HTML renderer, which only rasterising needs", () => {
    const label = readFileSync(resolve(SRC, "components/Label.tsx"), "utf8");
    expect(label).not.toMatch(/^\s*import[^;]*from\s+["']react-dom\/server["']/m);
    expect(label).toMatch(/import\(["']react-dom\/server["']\)/);
  });

  it("gives the pixel workers the engines directly", () => {
    const worker = startupGraph(resolve(SRC, "lib/jobs/pixelWorker.ts"));
    for (const file of ["lib/jobs/tasks.ts", "lib/fill/contentAware.ts", "lib/filters/stack.ts", "lib/filters/cameraRawEngine.ts", "lib/filters/galleryEngine.ts", "lib/filters/liquifyEngine.ts", "lib/filters/vanishingPointRender.ts", "lib/filters/blur.ts", "lib/filters/noise.ts"]) {
      expect(worker.has(resolve(SRC, file)), file).toBe(true);
    }
  });
});
