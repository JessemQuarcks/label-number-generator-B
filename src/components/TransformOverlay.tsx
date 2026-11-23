import type { LabelElement } from "../types";
import type { TransformSession } from "../lib/freeTransform";
import {
  distortFrame,
  edgeCorners,
  moveWarpPoint,
  perspectiveFrame,
  rotateFrame,
  safeFrame,
  scaleFrame,
  skewFrame,
  skewFromCorner,
  sweep,
} from "../lib/freeTransform";
import type { Pt, Quad } from "../lib/transform";
import { apply, FLAT_GRID, invert, layerPoint, localToLabel, quadCenter, sub } from "../lib/transform";
import { track } from "../lib/track";
import { rotatesOutside } from "../lib/transformGestures";

/**
 * The Free Transform frame on the canvas: its outline, eight handles, a
 * rotate handle and the centre point — or, in Warp mode, the warp mesh and
 * its sixteen control points. Pressing inside the frame (move) or outside it
 * (rotate) is handled by the canvas, through lib/transformGestures.
 */

type MmToPx = (mm: number) => number;
type PointToMm = (clientX: number, clientY: number) => Pt;

const HANDLES: { key: string; hx: -1 | 0 | 1; hy: -1 | 0 | 1 }[] = [
  { key: "nw", hx: -1, hy: -1 },
  { key: "n", hx: 0, hy: -1 },
  { key: "ne", hx: 1, hy: -1 },
  { key: "e", hx: 1, hy: 0 },
  { key: "se", hx: 1, hy: 1 },
  { key: "s", hx: 0, hy: 1 },
  { key: "sw", hx: -1, hy: 1 },
  { key: "w", hx: -1, hy: 0 },
];

const ROTATE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke-linecap="round" stroke-linejoin="round">' +
  '<g stroke="white" stroke-width="4"><path d="M18.5 12a6.5 6.5 0 1 1-1.9-4.6"/><path d="M18 3.5v4.5h-4.5"/></g>' +
  '<g stroke="black" stroke-width="1.6"><path d="M18.5 12a6.5 6.5 0 1 1-1.9-4.6"/><path d="M18 3.5v4.5h-4.5"/></g></svg>';

/** A curved-arrow cursor for "drag to rotate". */
export const ROTATE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(ROTATE_SVG)}") 12 12, crosshair`;

/** The resize cursor that points along a handle's direction from the centre. */
const resizeCursor = (dx: number, dy: number) => {
  const a = (((Math.atan2(dy, dx) * 180) / Math.PI) % 180 + 180) % 180;
  if (a < 22.5 || a >= 157.5) return "ew-resize";
  if (a < 67.5) return "nwse-resize";
  if (a < 112.5) return "ns-resize";
  return "nesw-resize";
};

const handlePoint = (frame: Quad, hx: number, hy: number): Pt => {
  if (hx && hy) {
    const i = hy < 0 ? (hx < 0 ? 0 : 1) : hx < 0 ? 3 : 2;
    return frame[i];
  }
  const [i, j] = edgeCorners(hx, hy);
  return { x: (frame[i].x + frame[j].x) / 2, y: (frame[i].y + frame[j].y) / 2 };
};

interface TransformOverlayProps {
  session: TransformSession;
  /** The single layer as previewed, for the warp mesh. */
  preview: LabelElement | null;
  px: MmToPx;
  pointToMm: PointToMm;
  onChange: (s: TransformSession) => void;
  /** False while another tool (say, Space for the Hand) has the pointer. */
  interactive?: boolean;
}

const TransformOverlay = ({ session, preview, px, pointToMm, onChange, interactive = true }: TransformOverlayProps) => {
  const live = interactive ? "pointer-events-auto" : "pointer-events-none";
  const { frame, mode } = session;
  const center = quadCenter(frame);
  const toPx = (p: Pt) => ({ x: px(p.x), y: px(p.y) });
  const points = (pts: Pt[]) => pts.map((p) => `${px(p.x)},${px(p.y)}`).join(" ");

  const startHandle = (event: React.PointerEvent, hx: -1 | 0 | 1, hy: -1 | 0 | 1) => {
    event.stopPropagation();
    event.preventDefault();
    const s0 = session;
    const p0 = pointToMm(event.clientX, event.clientY);
    const pivot = quadCenter(s0.frame);
    const corner = !!(hx && hy);
    track(
      (e) => {
        const p = pointToMm(e.clientX, e.clientY);
        const d = sub(p, p0);
        const ctrl = e.ctrlKey || e.metaKey;
        let next: Quad;
        if (s0.mode === "rotate") {
          next = rotateFrame(s0.frame, sweep(pivot, p0, p, e.shiftKey), pivot);
        } else if (s0.mode === "skew" || (s0.mode === "free" && ctrl && !corner)) {
          next = corner ? skewFromCorner(s0.frame, hx, hy, d, e.altKey) : skewFrame(s0.frame, hx, hy, d, e.altKey);
        } else if (s0.mode === "perspective" || (s0.mode === "free" && ctrl && e.altKey && e.shiftKey)) {
          next = safeFrame(s0.frame, perspectiveFrame(s0.frame, hx, hy, d));
        } else if (s0.mode === "distort" || (s0.mode === "free" && ctrl)) {
          next = safeFrame(s0.frame, distortFrame(s0.frame, hx, hy, d));
        } else {
          // Scale: corners keep proportions unless Shift; Alt scales about the centre.
          next = scaleFrame(s0.frame, hx, hy, d, { keepAspect: corner ? !e.shiftKey : e.shiftKey, fromCenter: e.altKey });
        }
        onChange({ ...s0, frame: next });
      },
      () => {}
    );
  };

  const startRotate = (event: React.PointerEvent) => {
    event.stopPropagation();
    event.preventDefault();
    const s0 = session;
    const p0 = pointToMm(event.clientX, event.clientY);
    const pivot = quadCenter(s0.frame);
    track(
      (e) => onChange({ ...s0, frame: rotateFrame(s0.frame, sweep(pivot, p0, pointToMm(e.clientX, e.clientY), e.shiftKey), pivot) }),
      () => {}
    );
  };

  /* ---------- warp ---------- */

  const warpEl = mode === "warp" && preview ? preview : null;
  const warpMatrix = warpEl ? localToLabel(warpEl) : null;
  const grid = session.warp?.grid ?? FLAT_GRID;
  const controlPoint = (k: number): Pt =>
    warpEl && warpMatrix
      ? apply(warpMatrix, { x: grid[k * 2] * warpEl.width, y: grid[k * 2 + 1] * warpEl.height })
      : { x: 0, y: 0 };

  const startWarpPoint = (event: React.PointerEvent, k: number) => {
    event.stopPropagation();
    event.preventDefault();
    if (!warpEl || !warpMatrix) return;
    const inv = invert(warpMatrix);
    if (!inv) return;
    const s0 = session;
    const g0 = s0.warp?.grid ?? FLAT_GRID;
    const toFraction = (p: Pt) => {
      const local = apply(inv, p);
      return { x: local.x / warpEl.width, y: local.y / warpEl.height };
    };
    const f0 = toFraction(pointToMm(event.clientX, event.clientY));
    track(
      (e) => {
        const f = toFraction(pointToMm(e.clientX, e.clientY));
        onChange(moveWarpPoint(s0, k, g0[k * 2] + f.x - f0.x, g0[k * 2 + 1] + f.y - f0.y));
      },
      () => {}
    );
  };

  const meshLines: Pt[][] = [];
  if (warpEl) {
    const steps = 24;
    for (let k = 0; k <= 3; k += 1) {
      const t = k / 3;
      meshLines.push(Array.from({ length: steps + 1 }, (_, i) => layerPoint(warpEl, i / steps, t, warpMatrix!)));
      meshLines.push(Array.from({ length: steps + 1 }, (_, i) => layerPoint(warpEl, t, i / steps, warpMatrix!)));
    }
  }

  // The rotate handle sits just outside the top edge's middle.
  const top = toPx(handlePoint(frame, 0, -1));
  const c = toPx(center);
  const away = { x: top.x - c.x, y: top.y - c.y };
  const awayLen = Math.hypot(away.x, away.y) || 1;
  const rotateAt = { x: top.x + (away.x / awayLen) * 22, y: top.y + (away.y / awayLen) * 22 };

  return (
    <div role="group" aria-label="Free transform" data-transform-mode={mode} className="pointer-events-none absolute inset-0">
      <svg aria-hidden="true" className="absolute left-0 top-0 overflow-visible" width="1" height="1">
        {warpEl ? (
          <>
            {meshLines.map((line, i) => (
              <polyline key={i} points={points(line)} fill="none" stroke="#fff" strokeWidth={2.5} strokeOpacity={0.8} />
            ))}
            {meshLines.map((line, i) => (
              <polyline key={`a${i}`} points={points(line)} fill="none" style={{ stroke: "var(--accent)" }} strokeWidth={1} />
            ))}
            {/* The control polygon: how each handle pulls the mesh. */}
            {[0, 1, 2, 3].map((j) => (
              <polyline
                key={`r${j}`}
                points={points([0, 1, 2, 3].map((i) => controlPoint(j * 4 + i)))}
                fill="none"
                style={{ stroke: "var(--accent)" }}
                strokeWidth={1}
                strokeDasharray="3 3"
                strokeOpacity={0.6}
              />
            ))}
            {[0, 1, 2, 3].map((i) => (
              <polyline
                key={`c${i}`}
                points={points([0, 1, 2, 3].map((j) => controlPoint(j * 4 + i)))}
                fill="none"
                style={{ stroke: "var(--accent)" }}
                strokeWidth={1}
                strokeDasharray="3 3"
                strokeOpacity={0.6}
              />
            ))}
          </>
        ) : (
          <>
            <polygon points={points(frame)} fill="none" stroke="#fff" strokeWidth={3} strokeOpacity={0.85} />
            <polygon points={points(frame)} fill="none" style={{ stroke: "var(--accent)" }} strokeWidth={1.25} />
            {rotatesOutside(session) && (
              <line x1={top.x} y1={top.y} x2={rotateAt.x} y2={rotateAt.y} style={{ stroke: "var(--accent)" }} strokeWidth={1} />
            )}
            {/* The reference point everything rotates and flips about. */}
            <circle cx={c.x} cy={c.y} r={4.5} fill="none" stroke="#fff" strokeWidth={3} />
            <circle cx={c.x} cy={c.y} r={4.5} fill="none" style={{ stroke: "var(--accent)" }} strokeWidth={1.25} />
            <line x1={c.x - 7} y1={c.y} x2={c.x + 7} y2={c.y} style={{ stroke: "var(--accent)" }} strokeWidth={1} />
            <line x1={c.x} y1={c.y - 7} x2={c.x} y2={c.y + 7} style={{ stroke: "var(--accent)" }} strokeWidth={1} />
          </>
        )}
      </svg>

      {warpEl
        ? Array.from({ length: 16 }, (_, k) => {
            const p = toPx(controlPoint(k));
            const onCorner = k === 0 || k === 3 || k === 12 || k === 15;
            return (
              <div
                key={k}
                role="button"
                tabIndex={-1}
                aria-label={`Warp point ${k + 1}`}
                onPointerDown={(e) => startWarpPoint(e, k)}
                className={`warp-handle ${live} absolute ${onCorner ? "warp-handle-corner" : ""}`}
                style={{ left: p.x, top: p.y, cursor: "move" }}
              />
            );
          })
        : HANDLES.map((h) => {
            const p = toPx(handlePoint(frame, h.hx, h.hy));
            return (
              <div
                key={h.key}
                role="button"
                tabIndex={-1}
                aria-label={`Transform handle (${h.key})`}
                data-handle={h.key}
                onPointerDown={(e) => startHandle(e, h.hx, h.hy)}
                className={`transform-handle ${live} absolute`}
                style={{
                  left: p.x,
                  top: p.y,
                  cursor: mode === "rotate" ? ROTATE_CURSOR : resizeCursor(p.x - c.x, p.y - c.y),
                }}
              />
            );
          })}

      {!warpEl && rotatesOutside(session) && (
        <div
          role="button"
          tabIndex={-1}
          aria-label="Rotate"
          onPointerDown={startRotate}
          className={`transform-rotate-handle ${live} absolute`}
          style={{ left: rotateAt.x, top: rotateAt.y, cursor: ROTATE_CURSOR }}
        />
      )}
    </div>
  );
};

export default TransformOverlay;
