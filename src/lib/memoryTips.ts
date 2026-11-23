/**
 * Recommended practices for using less memory, in the editor and on the
 * computer. Tips that match what the latest measurement found come first,
 * with the numbers; the general ones follow. Some carry a one-click action.
 */
import type { MemoryReport, Picture } from "./memory";
import { decodedBytes, formatBytes, printPixels } from "./memory";

export type TipAction = "clearHistory" | "clearAlternatives" | "unloadModels" | "scratchSettings";

export interface Tip {
  id: string;
  /** In the editor, or on the computer around it. */
  scope: "app" | "computer";
  /** "warn": something specific is using a lot right now. */
  tone: "warn" | "suggest";
  title: string;
  detail: string;
  action?: { kind: TipAction; label: string };
}

export interface TipContext {
  /** Some scratch disk is switched on. */
  scratchOn: boolean;
  /** Every scratch disk that is switched on reported itself full. */
  scratchAllFull: boolean;
  keepRecent: number;
}

const MB = 1024 * 1024;
/** Thresholds for "this is a lot". */
const BIG_HISTORY = 50 * MB;
const BIG_ALTERNATIVES = 20 * MB;
const BIG_PICTURE = 24 * MB;
const BIG_DESIGNS = 100 * MB;

/** A picture far bigger than its printed size needs. */
const oversized = (p: Picture) => {
  if (!p.width || !p.height || p.kind === "mask") return null;
  const needW = printPixels(p.widthMm);
  const needH = printPixels(p.heightMm);
  if (decodedBytes(p) < BIG_PICTURE || p.width < needW * 2 || p.height < needH * 2) return null;
  return { needW, needH };
};

export const buildTips = (r: MemoryReport, ctx: TipContext): Tip[] => {
  const tips: Tip[] = [];
  const add = (tip: Tip) => tips.push(tip);

  /* ---------- what this measurement found ---------- */

  if (r.saved.failed) {
    add({
      id: "save-failed",
      scope: "app",
      tone: "warn",
      title: "Browser storage is full — recent changes are not being saved",
      detail:
        "Export your work now (File ▸ Export all designs…), then delete projects you no longer need or replace large images with smaller copies.",
    });
  }

  const historyMem = r.history.inMemoryChars;
  if (historyMem >= BIG_HISTORY) {
    add({
      id: "history-big",
      scope: "app",
      tone: "warn",
      title: `Undo history is holding ${formatBytes(historyMem)} of images`,
      detail: ctx.scratchOn
        ? `These are the ${ctx.keepRecent} most recent steps (kept in memory for fast undo) or steps waiting for a scratch disk with room. Clearing the history frees it all, but you can no longer undo past this point.`
        : "Images you replaced or deleted stay in memory so you can undo. Turn on a scratch disk to move old steps out of memory, or clear the history (you can't undo past this point afterwards).",
      action: { kind: "clearHistory", label: "Clear undo history" },
    });
  }

  if (ctx.scratchOn && ctx.scratchAllFull) {
    add({
      id: "scratch-full",
      scope: "app",
      tone: "warn",
      title: "Every scratch disk is full",
      detail: "Old undo steps are staying in memory. Switch on another drive, free up space, or lower “Keep free on each disk”.",
      action: { kind: "scratchSettings", label: "Scratch disks…" },
    });
  } else if (!ctx.scratchOn) {
    add({
      id: "scratch-off",
      scope: "app",
      tone: historyMem >= BIG_HISTORY ? "warn" : "suggest",
      title: "Use a scratch disk for undo history",
      detail:
        "With a scratch disk on, all but the most recent undo steps move their images out of memory and are read back only when you undo that far.",
      action: { kind: "scratchSettings", label: "Scratch disks…" },
    });
  }

  for (const p of r.designs.pictures) {
    const over = oversized(p);
    if (!over) continue;
    add({
      id: `big-picture-${p.layerId}`,
      scope: "app",
      tone: "warn",
      title: `“${p.layerName}” in “${p.designName}” is ${p.width} × ${p.height} px (${formatBytes(decodedBytes(p))} on screen)`,
      detail: `It prints ${Math.round(p.widthMm)} × ${Math.round(p.heightMm)} mm, so ${over.needW} × ${over.needH} px is plenty at 300 dpi. Resize it in a photo app and use Image ▸ Replace image… to swap in the smaller copy.`,
    });
    if (tips.filter((t) => t.id.startsWith("big-picture-")).length >= 3) break;
  }

  if (r.alternatives.chars >= BIG_ALTERNATIVES) {
    add({
      id: "alternatives",
      scope: "app",
      tone: "warn",
      title: `${r.alternatives.images} unused AI result${r.alternatives.images === 1 ? "" : "s"} kept for flipping (${formatBytes(r.alternatives.chars)})`,
      detail:
        "The results you picked stay on their layers. “Generate more” still works afterwards — it rebuilds the request from the layers underneath.",
      action: { kind: "clearAlternatives", label: "Clear unused results" },
    });
  }

  if (r.designs.chars >= BIG_DESIGNS && r.designs.count > 1) {
    const top = r.designs.perDesign
      .slice(0, 3)
      .map((d) => `“${d.name}” (${formatBytes(d.chars)})`)
      .join(", ");
    add({
      id: "designs-big",
      scope: "app",
      tone: "warn",
      title: `Your ${r.designs.count} projects take ${formatBytes(r.designs.chars)}`,
      detail: `Every project stays in memory, even with its tab closed. The largest: ${top}. Export the ones you are done with (File ▸ Export this design…) and delete them; you can import them again later.`,
    });
  }

  const models = r.server?.loadedModels ?? [];
  if (models.length > 0) {
    add({
      id: "models-loaded",
      scope: "app",
      tone: "warn",
      title: `${models.length} AI model${models.length === 1 ? " is" : "s are"} loaded on the AI server`,
      detail: `${models.map((m) => (m.size ? `${m.name} (${m.size})` : m.name)).join(", ")}. They stay in memory between requests so the next one starts fast; unload them when you are done with AI tools. They load again on next use.`,
      action: { kind: "unloadModels", label: "Unload models" },
    });
  }

  const sys = r.server?.system;
  if (sys && sys.available / sys.total < 0.15) {
    add({
      id: "ram-low",
      scope: "computer",
      tone: "warn",
      title: `Only ${formatBytes(sys.available)} of ${formatBytes(sys.total)} memory is free on this computer`,
      detail: "Close programs you are not using. When memory runs out the computer starts swapping to disk and everything slows down.",
    });
  }

  /* ---------- general practice: in the editor ---------- */

  if (historyMem < BIG_HISTORY && r.history.undo > 0) {
    add({
      id: "history",
      scope: "app",
      tone: "suggest",
      title: "Clear the undo history after heavy image work",
      detail: "Every replaced or erased image stays in the undo history. Once you are happy with a result, clearing it frees that memory.",
      action: { kind: "clearHistory", label: "Clear undo history" },
    });
  }
  add({
    id: "resize-before-placing",
    scope: "app",
    tone: "suggest",
    title: "Resize photos before placing them",
    detail:
      "A label rarely needs more than 300 pixels per inch of print: about 1200 px across for a 10 cm label. A phone photo is often 4000 px or more and takes 50–100 MB on screen.",
  });
  if (!tips.some((t) => t.id === "designs-big")) {
    add({
      id: "delete-projects",
      scope: "app",
      tone: "suggest",
      title: "Keep only the projects you are working on",
      detail: "All projects are loaded at start-up, open in a tab or not. Export finished ones and delete them from the editor.",
    });
  }
  if (r.server) {
    add({
      id: "server-flags",
      scope: "app",
      tone: "suggest",
      title: "Start the AI server with smaller settings",
      detail: `Run it with --max-loaded 1 to keep only one large model in memory (now ${r.server.maxLoaded}), and --profile lite on computers without a big graphics card${r.server.profile === "lite" ? "" : ` (now “${r.server.profile}”)`}. Generation models range from about 2 GB (SD 1.5) to 34 GB (FLUX) and more.`,
    });
  }

  /* ---------- general practice: on the computer ---------- */

  add({
    id: "close-tabs",
    scope: "computer",
    tone: "suggest",
    title: "Close other browser tabs and heavy programs",
    detail:
      "Every tab has its own memory, and so do other image editors, games and virtual machines. Turning on your browser's tab-sleeping feature (Chrome: Settings ▸ Performance ▸ Memory Saver; Edge: Sleeping tabs) helps too.",
  });
  add({
    id: "restart-browser",
    scope: "computer",
    tone: "suggest",
    title: "Restart the browser after long sessions",
    detail: "Browsers do not always give memory back. Your work is saved as you go, so a restart is safe and often frees hundreds of megabytes.",
  });
  add({
    id: "disk-space",
    scope: "computer",
    tone: "suggest",
    title: "Keep free space on your drives, and put scratch on the fastest one",
    detail:
      "The operating system swaps to disk when memory runs low and needs free space to do it. Put your fastest drive (an SSD) first in the scratch-disk list and a roomy one after it.",
  });
  add({
    id: "stop-server",
    scope: "computer",
    tone: "suggest",
    title: "Stop the AI server when you are not using AI tools",
    detail: "Press Ctrl+C in its terminal. It frees everything the models were using, including graphics-card memory. Note: undo steps kept on its drives are lost when it stops.",
  });
  if (r.server?.gpu) {
    add({
      id: "gpu",
      scope: "computer",
      tone: "suggest",
      title: "Close other programs that use the graphics card",
      detail: `Games, video editors and other AI tools share the ${formatBytes(r.server.gpu.total)} on ${r.server.gpu.device}. When it runs short, large models fall back to slower offloading.`,
    });
  }

  const rank = (t: Tip) => (t.tone === "warn" ? 0 : 1);
  return tips.map((t, i) => [t, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([t]) => t);
};
