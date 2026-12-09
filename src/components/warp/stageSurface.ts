/**
 * The main thread's side of the warp workspaces' off-thread canvas (see
 * stageWorker.ts): hands a <canvas> to a worker and sends it meshes to draw.
 *
 * Only the newest mesh matters. While the worker is drawing one, later ones
 * replace each other here and the last is sent when the worker reports back —
 * so the picture is never more than one draw behind the pointer, however
 * slow a draw is.
 */
import type { Pixels } from "../../lib/filters";
import type { WarpMesh } from "../../lib/filters/meshWarp";

export interface StageSurface {
  /** The picture the meshes bend, and the room around it (px). Copied to the worker. */
  setBase: (img: Pixels, margin: number) => void;
  /** Draw the picture through `mesh` — or as it is, for null. */
  draw: (mesh: WarpMesh | null) => void;
  /** Let the worker go. */
  dispose: () => void;
}

/** Set when a surface failed after taking its canvas: from then on the workspaces draw on the main thread. */
let broken = false;

export const offscreenStageAvailable = (canvas: HTMLCanvasElement): boolean =>
  !broken && typeof Worker !== "undefined" && typeof (canvas as { transferControlToOffscreen?: unknown }).transferControlToOffscreen === "function" && !/jsdom/i.test(navigator.userAgent);

/**
 * Hand `canvas` to a worker. Null where that can't be done (the canvas
 * already has a context, or workers don't start here). `onFail` is called if
 * the worker stops working later: the canvas is lost to the page then, and
 * the caller must put a fresh one in its place and draw on it itself.
 */
export const createStageSurface = (canvas: HTMLCanvasElement, onFail: () => void): StageSurface | null => {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./stageWorker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
  let offscreen: OffscreenCanvas;
  try {
    offscreen = canvas.transferControlToOffscreen();
  } catch {
    worker.terminate();
    return null;
  }
  let dead = false;
  let busy = false;
  let waiting: { mesh: WarpMesh | null } | null = null;
  let seq = 0;
  const fail = () => {
    if (dead) return;
    dead = true;
    broken = true;
    worker.terminate();
    onFail();
  };
  const send = (mesh: WarpMesh | null) => {
    busy = true;
    seq += 1;
    try {
      worker.postMessage({ type: "draw", seq, mesh });
    } catch {
      fail();
    }
  };
  worker.onmessage = (e: MessageEvent<{ type: "drawn" | "failed"; seq?: number }>) => {
    if (dead) return;
    if (e.data.type === "failed") return fail();
    if (e.data.seq !== seq) return;
    busy = false;
    const next = waiting;
    waiting = null;
    if (next) send(next.mesh);
  };
  worker.onerror = fail;
  worker.postMessage({ type: "init", canvas: offscreen }, [offscreen]);
  return {
    setBase: (img, margin) => {
      if (!dead) worker.postMessage({ type: "base", img, margin });
    },
    draw: (mesh) => {
      if (dead) return;
      if (busy) waiting = { mesh };
      else send(mesh);
    },
    dispose: () => {
      dead = true;
      worker.terminate();
    },
  };
};
