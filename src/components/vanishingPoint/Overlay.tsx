/**
 * Vanishing Point's drawing over the picture: the planes with their grids
 * and handles, the marquee, the floating selection's transform box, the
 * measurements, the plane being created and the brush's outline — all laid
 * out through the planes' perspective.
 */
import type { VanishingPointSettings, VpFloatOp, VpMeasure, VpPasteOp, VpRect } from "../../types";
import type { Plane3, Pt, VpScene } from "../../lib/filters/vpGeometry";
import { edgeMidpoints, measureOf, project, rectOnImage, surfacePoint } from "../../lib/filters/vpGeometry";
import { placementCorners } from "../../lib/filters/vanishingPointRender";

const COLORS = { ok: "#2f8fff", approx: "#ffd60a", invalid: "#ff453a" } as const;

export interface OverlayProps {
  scene: VpScene;
  settings: VanishingPointSettings;
  /** Screen pixels per reference pixel. */
  scale: number;
  width: number;
  height: number;
  showEdges: boolean;
  showMeasurements: boolean;
  selectedPlane: string | null;
  /** Handles on the selected plane (Edit Plane and Create Plane). */
  editing: boolean;
  /** Corners clicked so far for a new plane, and the pointer. */
  creating: Pt[];
  pointer: Pt | null;
  marquee: { group: string; rect: VpRect } | null;
  floating: VpFloatOp | VpPasteOp | null;
  /** Show the floating selection's handles. */
  transforming: boolean;
  selectedMeasure: string | null;
  liveMeasure: Pick<VpMeasure, "group" | "a" | "b"> | null;
  stampSource: { group: string; x: number; y: number } | null;
  /** The brush's outline on the picture. */
  brush: Pt[] | null;
}

const poly = (pts: Pt[], k: number) => pts.map((p) => `${p[0] * k},${p[1] * k}`).join(" ");

const gridLines = (p: Plane3, step: number): [Pt, Pt][] => {
  const out: [Pt, Pt][] = [];
  const [x0, y0, x1, y1] = p.rect;
  // Never a thicket: widen the grid until a plane has at most 60 lines each way.
  let s = Math.max(1, step);
  while ((x1 - x0) / s > 60 || (y1 - y0) / s > 60) s *= 2;
  const seg = (ax: number, ay: number, bx: number, by: number) => {
    const a = project(p.H, ax, ay);
    const b = project(p.H, bx, by);
    if (a && b) out.push([a, b]);
  };
  for (let x = Math.ceil(x0 / s) * s; x < x1; x += s) if (x > x0) seg(x, y0, x, y1);
  for (let y = Math.ceil(y0 / s) * s; y < y1; y += s) if (y > y0) seg(x0, y, x1, y);
  return out;
};

export const Overlay = ({ scene, settings, scale: k, width, height, showEdges, showMeasurements, selectedPlane, editing, creating, pointer, marquee, floating, transforming, selectedMeasure, liveMeasure, stampSource, brush }: OverlayProps) => {
  const at = (group: string, x: number, y: number) => surfacePoint(scene, group, x, y);
  const measures: (Pick<VpMeasure, "group" | "a" | "b"> & { id?: string })[] = [...(showMeasurements ? settings.measures : []), ...(liveMeasure ? [liveMeasure] : [])];
  const floatCorners = floating ? placementCorners(floating).map((c) => at(floating.group, c[0], c[1])) : null;
  return (
    <svg aria-label="Planes" width={width} height={height} className="absolute inset-0" style={{ pointerEvents: "none", overflow: "visible" }}>
      {showEdges &&
        scene.planes.map((p) => {
          const color = COLORS[p.status];
          const on = p.id === selectedPlane;
          return (
            <g key={p.id} aria-label={`Plane ${p.id}`} data-status={p.status}>
              {p.status !== "invalid" &&
                gridLines(p, settings.gridSize).map(([a, b], i) => <line key={i} x1={a[0] * k} y1={a[1] * k} x2={b[0] * k} y2={b[1] * k} stroke={color} strokeWidth={0.6} opacity={0.55} />)}
              <polygon points={poly(p.quad, k)} fill={on ? "rgba(47,143,255,.06)" : "none"} stroke={color} strokeWidth={on ? 2 : 1.25} />
              {on && editing && (
                <>
                  {/* Corners reshape a plane drawn by hand; a torn-off plane keeps the shape its hinge gives it. */}
                  {!p.parent && p.quad.map((c, i) => <rect key={`c${i}`} x={c[0] * k - 4.5} y={c[1] * k - 4.5} width={9} height={9} fill="#fff" stroke="#111" />)}
                  {edgeMidpoints(p).map((c, i) => (p.parent && i === ((p.edge ?? 0) + 2) % 4 ? null : <rect key={`e${i}`} x={c[0] * k - 3.5} y={c[1] * k - 3.5} width={7} height={7} fill={color} stroke="#111" />))}
                </>
              )}
            </g>
          );
        })}
      {creating.length > 0 && (
        <g aria-label="New plane">
          <polyline points={poly(pointer ? [...creating, pointer] : creating, k)} fill="none" stroke={COLORS.ok} strokeWidth={1.5} />
          {creating.length >= 2 && pointer && <line x1={pointer[0] * k} y1={pointer[1] * k} x2={creating[0][0] * k} y2={creating[0][1] * k} stroke={COLORS.ok} strokeWidth={1} strokeDasharray="4 3" />}
          {creating.map((c, i) => (
            <rect key={i} x={c[0] * k - 4} y={c[1] * k - 4} width={8} height={8} fill="#fff" stroke="#111" />
          ))}
        </g>
      )}
      {marquee && !floating &&
        rectOnImage(scene, marquee.group, marquee.rect).map((pts, i) => (
          <g key={i} aria-label="Selection">
            <polygon points={poly(pts, k)} fill="none" stroke="#000" strokeWidth={1} />
            <polygon points={poly(pts, k)} fill="none" stroke="#fff" strokeWidth={1} strokeDasharray="5 5" />
          </g>
        ))}
      {floating && floatCorners && floatCorners.every(Boolean) && (
        <g aria-label="Floating selection">
          <polygon points={poly(floatCorners as Pt[], k)} fill="none" stroke="#000" strokeWidth={1} />
          <polygon points={poly(floatCorners as Pt[], k)} fill="none" stroke="#fff" strokeWidth={1} strokeDasharray="5 5" />
          {transforming && (
            <>
              {(floatCorners as Pt[]).map((c, i) => {
                const n = (floatCorners as Pt[])[(i + 1) % 4];
                return (
                  <g key={i}>
                    <rect x={c[0] * k - 4} y={c[1] * k - 4} width={8} height={8} fill="#fff" stroke="#111" />
                    <rect x={((c[0] + n[0]) / 2) * k - 3} y={((c[1] + n[1]) / 2) * k - 3} width={6} height={6} fill="#fff" stroke="#111" />
                  </g>
                );
              })}
            </>
          )}
        </g>
      )}
      {measures.map((m, i) => {
        const a = at(m.group, m.a[0], m.a[1]);
        const b = at(m.group, m.b[0], m.b[1]);
        if (!a || !b) return null;
        const v = measureOf(m, settings.measureScale);
        const on = !!m.id && m.id === selectedMeasure;
        return (
          <g key={m.id ?? `live${i}`} aria-label="Measurement">
            <line x1={a[0] * k} y1={a[1] * k} x2={b[0] * k} y2={b[1] * k} stroke="#000" strokeWidth={3} />
            <line x1={a[0] * k} y1={a[1] * k} x2={b[0] * k} y2={b[1] * k} stroke="#ffd60a" strokeWidth={1.5} />
            {[a, b].map((c, j) => (
              <circle key={j} cx={c[0] * k} cy={c[1] * k} r={on ? 4.5 : 3} fill={on ? "#fff" : "#ffd60a"} stroke="#111" />
            ))}
            <text x={((a[0] + b[0]) / 2) * k + 8} y={((a[1] + b[1]) / 2) * k - 6} fontSize={11} fill="#ffd60a" stroke="#000" strokeWidth={3} paintOrder="stroke">
              {v.length.toFixed(1)} · {v.angle.toFixed(1)}°
            </text>
          </g>
        );
      })}
      {stampSource &&
        (() => {
          const p = at(stampSource.group, stampSource.x, stampSource.y);
          if (!p) return null;
          const x = p[0] * k;
          const y = p[1] * k;
          return (
            <g aria-label="Stamp source" stroke="#fff" strokeWidth={1.25}>
              <path d={`M${x - 8} ${y}H${x + 8}M${x} ${y - 8}V${y + 8}`} stroke="#000" strokeWidth={3} />
              <path d={`M${x - 8} ${y}H${x + 8}M${x} ${y - 8}V${y + 8}`} />
            </g>
          );
        })()}
      {brush && brush.length > 2 && (
        <g aria-hidden="true">
          <polygon points={poly(brush, k)} fill="none" stroke="#000" strokeWidth={2.5} opacity={0.6} />
          <polygon points={poly(brush, k)} fill="none" stroke="#fff" strokeWidth={1} />
        </g>
      )}
    </svg>
  );
};
