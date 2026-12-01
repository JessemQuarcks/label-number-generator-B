/**
 * Camera Raw: what is drawn over the picture — mask pins and gradient
 * handles, healing spots and their sources, red-eye boxes, Upright guides,
 * colour samplers, the lens-blur focus point, the grid and the brush.
 * Handles start drags through `grab`; the workspace owns the pointer.
 */
import type { ReactNode } from "react";
import type { CameraRawMask, CameraRawMaskComponent, GalleryPoint } from "../../types";
import { maskKindLabel } from "../../lib/filters/cameraRaw";
import { outputPoint, sourcePoint } from "../../lib/filters/cameraRawRender";
import type { Edit, S, Tool, View } from "./util";
import { angleOf, clamp, componentCentre, local, norm180, toBox, toScreen, unlocal } from "./util";

export interface Pt {
  x: number;
  y: number;
}

/** Start a drag from a handle: `move` gets the pointer (overlay px) until it is let go. */
export type Grab = (e: React.PointerEvent, move: (p: Pt, start: Pt, mods: { shift: boolean; alt: boolean }) => void, end?: () => void) => void;

const Dot = ({ x, y, r = 4.5, label, square = false, color = "#fff", onDown, cursor = "pointer" }: { x: number; y: number; r?: number; label: string; square?: boolean; color?: string; onDown: (e: React.PointerEvent) => void; cursor?: string }) =>
  square ? (
    <rect x={x - r} y={y - r} width={2 * r} height={2 * r} fill={color} stroke="#000" strokeWidth={1} role="button" aria-label={label} onPointerDown={onDown} style={{ cursor }} />
  ) : (
    <circle cx={x} cy={y} r={r} fill={color} stroke="#000" strokeWidth={1} role="button" aria-label={label} onPointerDown={onDown} style={{ cursor }} />
  );

const Pin = ({ x, y, selected, label, onDown }: { x: number; y: number; selected: boolean; label: string; onDown: (e: React.PointerEvent) => void }) => (
  <g>
    <circle cx={x} cy={y} r={selected ? 7 : 6} fill={selected ? "var(--accent, #3b82f6)" : "rgba(255,255,255,.9)"} stroke="#000" strokeWidth={1.5} role="button" aria-label={label} aria-pressed={selected} onPointerDown={onDown} style={{ cursor: "move" }} />
    <circle cx={x} cy={y} r={2} fill={selected ? "#fff" : "#000"} pointerEvents="none" />
  </g>
);

const ellipsePath = (c: Pt, a: number, b: number, rotation: number) => {
  const pts: string[] = [];
  for (let i = 0; i <= 64; i += 1) {
    const t = (i / 64) * 2 * Math.PI;
    const p = local(c, rotation, Math.cos(t) * a, Math.sin(t) * b);
    pts.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
  }
  return `M${pts.join("L")}Z`;
};

/** Two strokes, black under white, so lines show on any picture. */
const Line = ({ x1, y1, x2, y2, dash, width = 1 }: { x1: number; y1: number; x2: number; y2: number; dash?: string; width?: number }) => (
  <g pointerEvents="none">
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#000" strokeOpacity={0.5} strokeWidth={width + 2} />
    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#fff" strokeWidth={width} strokeDasharray={dash} />
  </g>
);

export interface OverlayProps {
  view: View;
  s: S;
  tool: Tool;
  edit: Edit;
  grab: Grab;
  selMask: string | null;
  selComp: string | null;
  selectMask: (mask: string, comp: string) => void;
  selSpot: string | null;
  setSelSpot: (id: string) => void;
  showSpots: boolean;
  selEye: string | null;
  setSelEye: (id: string) => void;
  guided: boolean;
  /** Guided Upright: the correction for these guides (null if none). */
  uprightFor: (guides: S["geometry"]["guides"]) => number[] | null;
  samplers: GalleryPoint[];
  setSamplers: (list: GalleryPoint[]) => void;
  showGrid: boolean;
  /** Brush cursor: where, and its radius in overlay px (null = none). */
  brush: { at: Pt; r: number; feather: number; erase: boolean } | null;
  /** A box being dragged out (Objects, Red Eye). */
  box: { x0: number; y0: number; x1: number; y1: number } | null;
  /** A guide being drawn. */
  line: { x0: number; y0: number; x1: number; y1: number } | null;
}

export const CanvasOverlay = (p: OverlayProps) => {
  const { view, s, edit, grab } = p;
  const L = view.L;
  const nodes: ReactNode[] = [];

  /* ---------- grid ---------- */
  if (p.showGrid) {
    const n = 8;
    for (let i = 1; i < n; i += 1) {
      nodes.push(<line key={`gx${i}`} x1={(i * view.dw) / n} y1={0} x2={(i * view.dw) / n} y2={view.dh} stroke="rgba(255,255,255,.35)" strokeWidth={0.75} pointerEvents="none" />);
      nodes.push(<line key={`gy${i}`} x1={0} y1={(i * view.dh) / n} x2={view.dw} y2={(i * view.dh) / n} stroke="rgba(255,255,255,.35)" strokeWidth={0.75} pointerEvents="none" />);
    }
  }

  /* ---------- masks ---------- */
  const patchComp = (maskId: string, compId: string, fn: (c: CameraRawMaskComponent) => CameraRawMaskComponent) =>
    edit((cur) => ({ ...cur, masks: cur.masks.map((m) => (m.id === maskId ? { ...m, components: m.components.map((c) => (c.id === compId ? fn(c) : c)) } : m)) }), "live");

  if (p.tool === "masking") {
    s.masks.forEach((m: CameraRawMask) => {
      m.components.forEach((c, ci) => {
        const selected = m.id === p.selMask && c.id === p.selComp;
        const inMask = m.id === p.selMask;
        const label = `${m.name} ${maskKindLabel(c.kind)}${m.components.length > 1 ? ` ${ci + 1}` : ""}`;
        const centre = componentCentre(c);
        if (c.kind === "linear" && inMask) {
          const A = toScreen(view, { x: c.x0, y: c.y0 });
          const B = toScreen(view, { x: c.x1, y: c.y1 });
          const len = Math.max(1e-6, Math.hypot(B.x - A.x, B.y - A.y));
          const n = { x: -(B.y - A.y) / len, y: (B.x - A.x) / len };
          const far = Math.hypot(view.dw, view.dh);
          const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
          const rot = { x: mid.x + n.x * 40, y: mid.y + n.y * 40 };
          nodes.push(
            <g key={`lin-${c.id}`} opacity={selected ? 1 : 0.55}>
              <Line x1={A.x - n.x * far} y1={A.y - n.y * far} x2={A.x + n.x * far} y2={A.y + n.y * far} />
              <Line x1={mid.x - n.x * far} y1={mid.y - n.y * far} x2={mid.x + n.x * far} y2={mid.y + n.y * far} dash="4 4" />
              <Line x1={B.x - n.x * far} y1={B.y - n.y * far} x2={B.x + n.x * far} y2={B.y + n.y * far} />
              {selected && (
                <>
                  <Dot
                    x={A.x}
                    y={A.y}
                    label={`${label} start`}
                    onDown={(e) =>
                      grab(e, (q) => {
                        const b = toBox(view, q.x, q.y);
                        patchComp(m.id, c.id, (x) => ({ ...x, x0: b.x, y0: b.y }) as CameraRawMaskComponent);
                      })
                    }
                  />
                  <Dot
                    x={B.x}
                    y={B.y}
                    label={`${label} end`}
                    onDown={(e) =>
                      grab(e, (q) => {
                        const b = toBox(view, q.x, q.y);
                        patchComp(m.id, c.id, (x) => ({ ...x, x1: b.x, y1: b.y }) as CameraRawMaskComponent);
                      })
                    }
                  />
                  <Line x1={mid.x} y1={mid.y} x2={rot.x} y2={rot.y} />
                  <Dot
                    x={rot.x}
                    y={rot.y}
                    r={4}
                    label={`${label} rotation`}
                    cursor="grab"
                    onDown={(e) => {
                      const a0 = Math.atan2(n.y, n.x);
                      const start = { A, B, mid };
                      grab(e, (q) => {
                        const d = Math.atan2(q.y - start.mid.y, q.x - start.mid.x) - a0;
                        const turn = (P: Pt) => {
                          const dx = P.x - start.mid.x;
                          const dy = P.y - start.mid.y;
                          return toBox(view, start.mid.x + dx * Math.cos(d) - dy * Math.sin(d), start.mid.y + dx * Math.sin(d) + dy * Math.cos(d));
                        };
                        const a = turn(start.A);
                        const b = turn(start.B);
                        patchComp(m.id, c.id, (x) => ({ ...x, x0: a.x, y0: a.y, x1: b.x, y1: b.y }) as CameraRawMaskComponent);
                      });
                    }}
                  />
                </>
              )}
            </g>
          );
        }
        if (c.kind === "radial" && inMask) {
          const ctr = toScreen(view, c);
          const a = c.rx * L;
          const b = c.ry * L;
          const inner = 1 - c.feather / 100;
          nodes.push(
            <g key={`rad-${c.id}`} opacity={selected ? 1 : 0.55}>
              <path d={ellipsePath(ctr, a, b, c.rotation)} fill="none" stroke="#000" strokeOpacity={0.5} strokeWidth={3} pointerEvents="none" />
              <path d={ellipsePath(ctr, a, b, c.rotation)} fill="none" stroke="#fff" strokeWidth={1.25} pointerEvents="none" />
              {selected && (
                <>
                  <path d={ellipsePath(ctr, a * inner, b * inner, c.rotation)} fill="none" stroke="#fff" strokeDasharray="3 4" pointerEvents="none" />
                  {(
                    [
                      [1, 0, "width"],
                      [-1, 0, "width (left)"],
                      [0, 1, "height"],
                      [0, -1, "height (top)"],
                    ] as const
                  ).map(([su, sw, name]) => (
                    <Dot
                      key={name}
                      {...local(ctr, c.rotation, su * a, sw * b)}
                      label={`${label} ${name}`}
                      onDown={(e) =>
                        grab(e, (q) => {
                          const l = unlocal(ctr, c.rotation, q.x, q.y);
                          patchComp(m.id, c.id, (x) => ({ ...x, ...(su ? { rx: clamp(Math.abs(l.u) / L, 0.005, 2) } : { ry: clamp(Math.abs(l.w) / L, 0.005, 2) }) }) as CameraRawMaskComponent);
                        })
                      }
                    />
                  ))}
                  <Dot
                    {...local(ctr, c.rotation, 0, -b - 18)}
                    square
                    r={4}
                    label={`${label} rotation`}
                    cursor="grab"
                    onDown={(e) => grab(e, (q) => patchComp(m.id, c.id, (x) => ({ ...x, rotation: norm180(angleOf(q.x - ctr.x, q.y - ctr.y) - 90) }) as CameraRawMaskComponent))}
                  />
                  <Dot
                    {...local(ctr, c.rotation, a * inner, 0)}
                    r={3.5}
                    label={`${label} feather`}
                    onDown={(e) =>
                      grab(e, (q) => {
                        const l = unlocal(ctr, c.rotation, q.x, q.y);
                        patchComp(m.id, c.id, (x) => ({ ...x, feather: Math.round(clamp((1 - Math.abs(l.u) / Math.max(1, a)) * 100, 0, 100)) }) as CameraRawMaskComponent);
                      })
                    }
                  />
                </>
              )}
            </g>
          );
        }
        // A pin for every mask (its first component), so masks can be picked on the picture.
        if (centre && (ci === 0 || inMask)) {
          const at = toScreen(view, centre);
          nodes.push(
            <Pin
              key={`pin-${c.id}`}
              x={at.x}
              y={at.y}
              selected={selected}
              label={`${label} pin`}
              onDown={(e) => {
                p.selectMask(m.id, c.id);
                if (c.kind === "radial") {
                  grab(e, (q, from) => {
                    const b = toBox(view, at.x + q.x - from.x, at.y + q.y - from.y);
                    patchComp(m.id, c.id, (x) => ({ ...x, x: b.x, y: b.y }) as CameraRawMaskComponent);
                  });
                } else if (c.kind === "linear") {
                  const start = { x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1 };
                  grab(e, (q, from) => {
                    const dx = (q.x - from.x) / view.dw;
                    const dy = (q.y - from.y) / view.dh;
                    patchComp(m.id, c.id, (x) => ({ ...x, x0: start.x0 + dx, y0: start.y0 + dy, x1: start.x1 + dx, y1: start.y1 + dy }) as CameraRawMaskComponent);
                  });
                } else e.stopPropagation();
              }}
            />
          );
        }
      });
    });
  }

  /* ---------- healing ---------- */
  if (p.tool === "heal" && p.showSpots) {
    s.healing.forEach((h, i) => {
      const selected = h.id === p.selSpot;
      const r = h.size * L;
      const pts = h.points.map((q) => toScreen(view, q));
      const off = { x: h.dx * view.dw, y: h.dy * view.dh };
      const shape = (o: Pt, color: string, label: string, onDown: (e: React.PointerEvent) => void, dash?: string) =>
        pts.length === 1 ? (
          <circle cx={pts[0].x + o.x} cy={pts[0].y + o.y} r={r} fill="rgba(255,255,255,.01)" stroke={color} strokeWidth={selected ? 2 : 1.25} strokeDasharray={dash} role="button" aria-label={label} aria-pressed={selected} onPointerDown={onDown} style={{ cursor: "move" }} />
        ) : (
          <path
            d={`M${pts.map((q) => `${(q.x + o.x).toFixed(1)},${(q.y + o.y).toFixed(1)}`).join("L")}`}
            fill="none"
            stroke={color}
            strokeOpacity={0.45}
            strokeWidth={2 * r}
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={dash}
            role="button"
            aria-label={label}
            aria-pressed={selected}
            onPointerDown={onDown}
            style={{ cursor: "move" }}
          />
        );
      const moveSpot = (e: React.PointerEvent) => {
        p.setSelSpot(h.id);
        const start = h.points;
        grab(e, (q, first) => {
          const dx = (q.x - first.x) / view.dw;
          const dy = (q.y - first.y) / view.dh;
          edit((cur) => ({ ...cur, healing: cur.healing.map((x) => (x.id === h.id ? { ...x, points: start.map((pt) => ({ x: pt.x + dx, y: pt.y + dy })) } : x)) }), "live");
        });
      };
      const moveSource = (e: React.PointerEvent) => {
        p.setSelSpot(h.id);
        const start = { dx: h.dx, dy: h.dy };
        grab(e, (q, first) => {
          const dx = start.dx + (q.x - first.x) / view.dw;
          const dy = start.dy + (q.y - first.y) / view.dh;
          edit((cur) => ({ ...cur, healing: cur.healing.map((x) => (x.id === h.id ? { ...x, dx, dy } : x)) }), "live");
        });
      };
      nodes.push(
        <g key={`heal-${h.id}`}>
          {(selected || h.mode !== "remove") && (
            <>
              <Line x1={pts[0].x} y1={pts[0].y} x2={pts[0].x + off.x} y2={pts[0].y + off.y} dash="3 3" />
              {shape(off, h.mode === "clone" ? "#7fd0ff" : "#7fff9f", `Spot ${i + 1} source`, moveSource, "4 3")}
            </>
          )}
          {shape({ x: 0, y: 0 }, selected ? "#fff" : "rgba(255,255,255,.8)", `Spot ${i + 1}`, moveSpot)}
        </g>
      );
    });
  }

  /* ---------- red eye ---------- */
  if (p.tool === "redEye") {
    s.redEye.forEach((eye, i) => {
      const selected = eye.id === p.selEye;
      const c = toScreen(view, eye);
      const a = eye.rx * L;
      const b = eye.ry * L;
      const label = `Eye ${i + 1}`;
      const resize = (axis: "rx" | "ry") => (e: React.PointerEvent) => {
        p.setSelEye(eye.id);
        grab(e, (q) => {
          const v = clamp(Math.abs(axis === "rx" ? q.x - c.x : q.y - c.y) / L, 0.003, 0.5);
          edit((cur) => ({ ...cur, redEye: cur.redEye.map((x) => (x.id === eye.id ? { ...x, [axis]: v } : x)) }), "live");
        });
      };
      nodes.push(
        <g key={`eye-${eye.id}`}>
          <ellipse cx={c.x} cy={c.y} rx={a} ry={b} fill="rgba(255,255,255,.01)" stroke={selected ? "#fff" : "rgba(255,255,255,.75)"} strokeWidth={selected ? 2 : 1.25} role="button" aria-label={label} aria-pressed={selected}
            style={{ cursor: "move" }}
            onPointerDown={(e) => {
              p.setSelEye(eye.id);
              grab(e, (q, first) => {
                const at = toBox(view, c.x + q.x - first.x, c.y + q.y - first.y);
                edit((cur) => ({ ...cur, redEye: cur.redEye.map((x) => (x.id === eye.id ? { ...x, x: at.x, y: at.y } : x)) }), "live");
              });
            }}
          />
          <rect x={c.x - a} y={c.y - b} width={2 * a} height={2 * b} fill="none" stroke="#fff" strokeOpacity={0.5} strokeDasharray="2 3" pointerEvents="none" />
          {selected && (
            <>
              <Dot x={c.x + a} y={c.y} r={3.5} square label={`${label} width`} onDown={resize("rx")} cursor="ew-resize" />
              <Dot x={c.x - a} y={c.y} r={3.5} square label={`${label} width (left)`} onDown={resize("rx")} cursor="ew-resize" />
              <Dot x={c.x} y={c.y + b} r={3.5} square label={`${label} height`} onDown={resize("ry")} cursor="ns-resize" />
              <Dot x={c.x} y={c.y - b} r={3.5} square label={`${label} height (top)`} onDown={resize("ry")} cursor="ns-resize" />
            </>
          )}
        </g>
      );
    });
  }

  /* ---------- Upright guides ---------- */
  if (p.guided) {
    // Guides describe lines of the picture as taken; they are shown, and dragged, on the corrected one.
    s.geometry.guides.forEach((g, i) => {
      const A = toScreen(view, outputPoint(s, view.dw, view.dh, { x: g.x0, y: g.y0 }));
      const B = toScreen(view, outputPoint(s, view.dw, view.dh, { x: g.x1, y: g.y1 }));
      const end = (which: "start" | "end") => (e: React.PointerEvent) =>
        grab(
          e,
          (q) => {
            edit((cur) => {
              const b = sourcePoint(cur, view.dw, view.dh, toBox(view, q.x, q.y));
              return { ...cur, geometry: { ...cur.geometry, guides: cur.geometry.guides.map((x, k) => (k === i ? (which === "start" ? { ...x, x0: b.x, y0: b.y } : { ...x, x1: b.x, y1: b.y }) : x)) } };
            }, "live");
          },
          // Straighten again once the guide is let go (not on every move: the picture would slide under the pointer).
          () => edit((cur) => ({ ...cur, geometry: { ...cur.geometry, uprightMatrix: p.uprightFor(cur.geometry.guides) } }), "live")
        );
      nodes.push(
        <g key={`guide-${i}`}>
          <line x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke="#ffd23f" strokeWidth={1.5} pointerEvents="none" />
          <Dot x={A.x} y={A.y} r={4} color="#ffd23f" label={`Guide ${i + 1} start`} onDown={end("start")} />
          <Dot x={B.x} y={B.y} r={4} color="#ffd23f" label={`Guide ${i + 1} end`} onDown={end("end")} />
        </g>
      );
    });
  }
  if (p.line) nodes.push(<line key="draft-line" x1={p.line.x0} y1={p.line.y0} x2={p.line.x1} y2={p.line.y1} stroke="#ffd23f" strokeWidth={1.5} strokeDasharray="4 3" pointerEvents="none" />);

  /* ---------- lens blur focus ---------- */
  if (p.tool === "lensBlur" && s.lensBlur.focus) {
    const f = toScreen(view, s.lensBlur.focus);
    nodes.push(
      <g key="focus" pointerEvents="none">
        <circle cx={f.x} cy={f.y} r={10} fill="none" stroke="#fff" strokeWidth={1.5} />
        <path d={`M${f.x - 16},${f.y}h8M${f.x + 8},${f.y}h8M${f.x},${f.y - 16}v8M${f.x},${f.y + 8}v8`} stroke="#fff" strokeWidth={1.5} />
      </g>
    );
  }

  /* ---------- colour samplers ---------- */
  p.samplers.forEach((q, i) => {
    const at = toScreen(view, q);
    nodes.push(
      <g key={`sampler-${i}`}>
        <circle
          cx={at.x}
          cy={at.y}
          r={6}
          fill="rgba(0,0,0,.01)"
          stroke="#fff"
          strokeWidth={1.5}
          role="button"
          aria-label={`Color sampler ${i + 1}`}
          style={{ cursor: "move" }}
          onPointerDown={(e) =>
            grab(e, (pt) => {
              const list = p.samplers.slice();
              list[i] = toBox(view, clamp(pt.x, 0, view.dw), clamp(pt.y, 0, view.dh));
              p.setSamplers(list);
            })
          }
        />
        <text x={at.x + 8} y={at.y - 7} fontSize={10} fill="#fff" stroke="#000" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
          {i + 1}
        </text>
      </g>
    );
  });

  /* ---------- drafts and cursors ---------- */
  if (p.box) {
    const { x0, y0, x1, y1 } = p.box;
    nodes.push(<rect key="box" x={Math.min(x0, x1)} y={Math.min(y0, y1)} width={Math.abs(x1 - x0)} height={Math.abs(y1 - y0)} fill="rgba(79,142,247,.12)" stroke="#fff" strokeDasharray="4 3" pointerEvents="none" />);
  }
  if (p.brush) {
    const { at, r, feather, erase } = p.brush;
    nodes.push(
      <g key="brush" pointerEvents="none">
        <circle cx={at.x} cy={at.y} r={r} fill="none" stroke="#000" strokeOpacity={0.5} strokeWidth={2.5} />
        <circle cx={at.x} cy={at.y} r={r} fill="none" stroke="#fff" strokeWidth={1} />
        {feather > 0 && <circle cx={at.x} cy={at.y} r={r * (1 - feather / 100)} fill="none" stroke="#fff" strokeDasharray="2 3" strokeWidth={1} />}
        <path d={erase ? `M${at.x - 4},${at.y}h8` : `M${at.x - 4},${at.y}h8M${at.x},${at.y - 4}v8`} stroke="#fff" strokeWidth={1.5} />
      </g>
    );
  }
  return <>{nodes}</>;
};
