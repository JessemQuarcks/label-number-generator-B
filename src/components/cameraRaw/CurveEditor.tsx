/**
 * Camera Raw ▸ Curve: the point-curve editor (click to add a point, drag
 * to move it, drag it off the graph or press Delete to remove it) and the
 * parametric graph with its three draggable region splits.
 */
import { useRef, useState } from "react";
import type { CameraRawCurvePoint } from "../../types";
import type { CameraRawHistogram } from "../../lib/filters/cameraRawRender";
import { HistogramPaths } from "./Histogram";
import { clamp, curveTable } from "./util";

const SIZE = 220;
const toPx = (v: number) => (v / 255) * SIZE;
const linePath = (table: number[]) => table.map((y, x) => `${x ? "L" : "M"}${toPx(x).toFixed(1)},${(SIZE - toPx(y)).toFixed(1)}`).join("");

const Grid = () => (
  <g pointerEvents="none">
    {[1, 2, 3].map((i) => (
      <g key={i} stroke="rgba(255,255,255,.12)">
        <line x1={(i * SIZE) / 4} y1={0} x2={(i * SIZE) / 4} y2={SIZE} />
        <line x1={0} y1={(i * SIZE) / 4} x2={SIZE} y2={(i * SIZE) / 4} />
      </g>
    ))}
    <line x1={0} y1={SIZE} x2={SIZE} y2={0} stroke="rgba(255,255,255,.18)" strokeDasharray="3 3" />
  </g>
);

/** Where a pointer is, in curve units (0–255, y up). Falls back to the drawn size where layout is unknown (tests). */
const curvePoint = (svg: SVGSVGElement | null, e: { clientX: number; clientY: number }) => {
  const box = svg?.getBoundingClientRect();
  const w = box && box.width > 0 ? box.width : SIZE;
  const h = box && box.height > 0 ? box.height : SIZE;
  const left = box && box.width > 0 ? box.left : 0;
  const top = box && box.height > 0 ? box.top : 0;
  return { x: ((e.clientX - left) / w) * 255, y: 255 - ((e.clientY - top) / h) * 255 };
};

export const PointCurveEditor = ({
  points,
  color,
  hist,
  onChange,
  label,
}: {
  points: CameraRawCurvePoint[];
  color: string;
  hist: CameraRawHistogram | null;
  /** "step" starts an undo step (a click, the start of a drag); "live" continues it. */
  onChange: (points: CameraRawCurvePoint[], mode: "step" | "live") => void;
  label: string;
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const [sel, setSel] = useState<number | null>(null);
  const drag = useRef<{ index: number } | null>(null);
  const pts = [...points].sort((a, b) => a.x - b.x);

  const place = (list: CameraRawCurvePoint[], i: number, x: number, y: number) => {
    const lo = i > 0 ? list[i - 1].x + 1 : 0;
    const hi = i < list.length - 1 ? list[i + 1].x - 1 : 255;
    const next = list.slice();
    next[i] = { x: Math.round(clamp(x, lo, hi)), y: Math.round(clamp(y, 0, 255)) };
    return next;
  };

  const remove = (i: number) => {
    if (i <= 0 || i >= pts.length - 1) return;
    onChange(pts.filter((_, k) => k !== i), "step");
    setSel(null);
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const p = curvePoint(svgRef.current, e);
    svgRef.current?.setPointerCapture?.(e.pointerId);
    // Near an existing point: take hold of it; else add one.
    const near = pts.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) < 10);
    if (near >= 0) {
      drag.current = { index: near };
      setSel(near);
      onChange(pts, "step");
      return;
    }
    if (pts.length >= 16) return;
    const x = Math.round(clamp(p.x, 1, 254));
    if (pts.some((q) => q.x === x)) return;
    const next = [...pts, { x, y: Math.round(clamp(p.y, 0, 255)) }].sort((a, b) => a.x - b.x);
    const index = next.findIndex((q) => q.x === x);
    drag.current = { index };
    setSel(index);
    onChange(next, "step");
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    if (!d) return;
    const p = curvePoint(svgRef.current, e);
    const inner = d.index > 0 && d.index < pts.length - 1;
    // Dragged well off the graph: the point goes.
    if (inner && (p.x < -24 || p.x > 279 || p.y < -24 || p.y > 279)) {
      drag.current = null;
      setSel(null);
      onChange(pts.filter((_, k) => k !== d.index), "live");
      return;
    }
    onChange(place(pts, d.index, p.x, p.y), "live");
  };

  const table = curveTable(pts);
  return (
    <div data-own-keys="" className="flex flex-col gap-1">
      <svg
        ref={svgRef}
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="application"
        aria-label={label}
        className="touch-none self-center rounded bg-[#151515]"
        style={{ cursor: "crosshair", overflow: "visible" }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      >
        <HistogramPaths hist={hist} width={SIZE} height={SIZE} lumOnly />
        <Grid />
        <path d={linePath(table)} fill="none" stroke={color} strokeWidth={1.6} pointerEvents="none" />
        {pts.map((q, i) => (
          <rect
            key={`${q.x}-${i}`}
            x={toPx(q.x) - 4}
            y={SIZE - toPx(q.y) - 4}
            width={8}
            height={8}
            fill={sel === i ? color : "#151515"}
            stroke={color}
            strokeWidth={1.4}
            tabIndex={0}
            role="slider"
            aria-label={`${label} point ${i + 1}`}
            aria-valuetext={`input ${q.x}, output ${q.y}`}
            aria-valuenow={q.y}
            aria-valuemin={0}
            aria-valuemax={255}
            onFocus={() => setSel(i)}
            onKeyDown={(e) => {
              const k = e.shiftKey ? 10 : 1;
              const moves: Record<string, [number, number]> = { ArrowUp: [0, k], ArrowDown: [0, -k], ArrowLeft: [-k, 0], ArrowRight: [k, 0] };
              if (e.key === "Delete" || e.key === "Backspace") {
                e.preventDefault();
                remove(i);
              } else if (moves[e.key]) {
                e.preventDefault();
                onChange(place(pts, i, q.x + moves[e.key][0], q.y + moves[e.key][1]), "step");
              }
            }}
          />
        ))}
      </svg>
      <div className="flex justify-between text-[10px] tabular-nums text-[var(--text-faint)]">
        <span>{sel !== null && pts[sel] ? `Input ${pts[sel].x} · Output ${pts[sel].y}` : "Click to add a point; drag one off to remove it"}</span>
        {sel !== null && sel > 0 && sel < pts.length - 1 && (
          <button type="button" className="text-[var(--text-dim)] hover:text-[var(--text)]" onClick={() => remove(sel)}>
            Delete point
          </button>
        )}
      </div>
    </div>
  );
};

/** The parametric graph: the curve as it bends, and the three splits under it. */
export const ParametricGraph = ({
  table,
  splits,
  hist,
  onSplits,
}: {
  table: number[];
  splits: [number, number, number];
  hist: CameraRawHistogram | null;
  onSplits: (splits: [number, number, number], mode: "step" | "live") => void;
}) => {
  const barRef = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const setSplit = (i: number, v: number, mode: "step" | "live") => {
    const next = splits.slice() as [number, number, number];
    const lo = i > 0 ? next[i - 1] + 5 : 5;
    const hi = i < 2 ? next[i + 1] - 5 : 95;
    next[i] = Math.round(clamp(v, lo, hi));
    onSplits(next, mode);
  };
  const fromPointer = (e: React.PointerEvent) => {
    const box = barRef.current?.getBoundingClientRect();
    const w = box && box.width > 0 ? box.width : SIZE;
    return ((e.clientX - (box && box.width > 0 ? box.left : 0)) / w) * 100;
  };
  return (
    <div className="flex flex-col gap-1 self-center" style={{ width: SIZE }}>
      <svg width={SIZE} height={SIZE * 0.7} viewBox={`0 ${SIZE * 0.3} ${SIZE} ${SIZE * 0.7}`} className="rounded bg-[#151515]" aria-label="Parametric curve" role="img">
        <HistogramPaths hist={hist} width={SIZE} height={SIZE} lumOnly />
        <Grid />
        {splits.map((v, i) => (
          <line key={i} x1={(v / 100) * SIZE} x2={(v / 100) * SIZE} y1={0} y2={SIZE} stroke="rgba(255,255,255,.2)" />
        ))}
        <path d={linePath(table)} fill="none" stroke="#ddd" strokeWidth={1.6} />
      </svg>
      <div
        ref={barRef}
        className="relative h-4 touch-none rounded"
        style={{ background: "linear-gradient(to right, #111, #eee)" }}
        onPointerMove={(e) => drag.current !== null && setSplit(drag.current, fromPointer(e), "live")}
        onPointerUp={() => (drag.current = null)}
      >
        {splits.map((v, i) => (
          <div
            key={i}
            role="slider"
            tabIndex={0}
            data-own-keys=""
            aria-label={["Shadows split", "Midtones split", "Highlights split"][i]}
            aria-valuenow={v}
            aria-valuemin={5}
            aria-valuemax={95}
            className="absolute top-0 h-4 w-2.5 -translate-x-1/2 cursor-ew-resize"
            style={{ left: `${v}%` }}
            onPointerDown={(e) => {
              e.stopPropagation();
              drag.current = i;
              barRef.current?.setPointerCapture?.(e.pointerId);
              onSplits(splits, "step");
            }}
            onKeyDown={(e) => {
              const k = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
              if (!k) return;
              e.preventDefault();
              setSplit(i, v + k * (e.shiftKey ? 5 : 1), "step");
            }}
          >
            <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden="true">
              <path d="M5 2 L9 9 L9 14 L1 14 L1 9 Z" fill="#ccc" stroke="#000" strokeWidth={1} />
            </svg>
          </div>
        ))}
      </div>
    </div>
  );
};
