/**
 * Liquify's Face tool on the picture: each face's outline with handles to
 * drag — the features themselves (eye size, nose width, smile, jawline…),
 * or, in "Place features" mode, the outline and the dots that say where the
 * eyes, nose and mouth are.
 */
import { useRef } from "react";
import type { LiquifyFace, LiquifyFaceAdjust } from "../../types";
import type { FaceFrame } from "../../lib/filters/liquifyEngine";
import { faceFrame } from "../../lib/filters/liquifyEngine";

type Key = keyof LiquifyFaceAdjust;

/** A handle that changes sliders: dragging along `ax, ay` raises `keys`; along the second axis, `keys2`. */
interface AdjustHandle {
  id: string;
  title: string;
  x: number;
  y: number;
  ax: number;
  ay: number;
  keys: Key[];
  /** Slider units per unit of distance (the layer's height = 1). */
  gain: number;
  bx?: number;
  by?: number;
  keys2?: Key[];
  gain2?: number;
}

const adjustHandles = (fr: FaceFrame, linked: boolean): AdjustHandle[] => {
  const D = fr.eyes;
  const at = (p: [number, number], across: number, down: number): [number, number] => [p[0] + fr.rx * across + fr.dx * down, p[1] + fr.ry * across + fr.dy * down];
  const out: AdjustHandle[] = [];
  const add = (id: string, title: string, p: [number, number], across: number, down: number, keys: Key[], reach: number, second?: { across: number; down: number; keys: Key[]; reach: number }) => {
    const n = Math.hypot(across, down) || 1;
    const h: AdjustHandle = { id, title, x: p[0], y: p[1], ax: (fr.rx * across + fr.dx * down) / n, ay: (fr.ry * across + fr.dy * down) / n, keys, gain: 100 / reach };
    if (second) {
      const m = Math.hypot(second.across, second.down) || 1;
      h.bx = (fr.rx * second.across + fr.dx * second.down) / m;
      h.by = (fr.ry * second.across + fr.dy * second.down) / m;
      h.keys2 = second.keys;
      h.gain2 = 100 / second.reach;
    }
    out.push(h);
  };
  for (const side of ["L", "R"] as const) {
    const eye = side === "L" ? fr.leftEye : fr.rightEye;
    const o = side === "L" ? -1 : 1;
    const both = (base: "eyeSize" | "eyeHeight" | "eyeWidth"): Key[] => (linked ? [`${base}L`, `${base}R`] : [`${base}${side}`]);
    add(`eyeSize${side}`, "Eye Size", at(eye, o * 0.3 * D, -0.26 * D), o, -1, both("eyeSize"), 0.4 * D);
    add(`eyeHeight${side}`, "Eye Height", at(eye, 0, 0.26 * D), 0, 1, both("eyeHeight"), 0.3 * D);
    add(`eyeWidth${side}`, "Eye Width", at(eye, o * 0.42 * D, 0.04 * D), o, 0, both("eyeWidth"), 0.3 * D);
  }
  add("noseWidthL", "Nose Width", at(fr.nose, -0.3 * D, 0), -1, 0, ["noseWidth"], 0.25 * D);
  add("noseWidthR", "Nose Width", at(fr.nose, 0.3 * D, 0), 1, 0, ["noseWidth"], 0.25 * D);
  add("noseHeight", "Nose Height", at(fr.nose, 0, 0.17 * D), 0, -1, ["noseHeight"], 0.25 * D);
  for (const o of [-1, 1]) {
    add(o < 0 ? "mouthL" : "mouthR", "Mouth Width (across) · Smile (up)", at(fr.mouth, o * 0.52 * D, 0), o, 0, ["mouthWidth"], 0.3 * D, { across: 0, down: -1, keys: ["smile"], reach: 0.25 * D });
  }
  add("upperLip", "Upper Lip", at(fr.mouth, 0, -0.17 * D), 0, -1, ["upperLip"], 0.15 * D);
  add("lowerLip", "Lower Lip", at(fr.mouth, 0, 0.22 * D), 0, 1, ["lowerLip"], 0.15 * D);
  const c: [number, number] = [fr.cx, fr.cy];
  add("forehead", "Forehead", at(c, 0, -fr.hh), 0, -1, ["forehead"], 0.3 * fr.hh);
  add("chin", "Chin Height", at(c, 0, fr.hh), 0, -1, ["chinHeight"], 0.3 * fr.hh);
  for (const o of [-1, 1]) {
    add(o < 0 ? "jawL" : "jawR", "Jawline", at(c, o * 0.74 * fr.hw, 0.62 * fr.hh), o, 0, ["jawline"], 0.3 * fr.hw);
    add(o < 0 ? "widthL" : "widthR", "Face Width", at(c, o * fr.hw, 0), o, 0, ["faceWidth"], 0.3 * fr.hw);
  }
  return out;
};

export interface FaceOverlayProps {
  faces: LiquifyFace[];
  selectedId: string | null;
  /** The picture on screen, in CSS pixels. */
  width: number;
  height: number;
  /** The layer's width / height. */
  aspect: number;
  /** The Face tool is active: the handles can be dragged. */
  active: boolean;
  /** Dragging places the outline and the feature dots instead of changing the sliders. */
  placing: boolean;
  /** The two eyes change together. */
  linked: boolean;
  onSelect: (id: string) => void;
  /** A drag starts (one undo step). */
  onBegin: () => void;
  onChange: (face: LiquifyFace) => void;
  onEnd: () => void;
  /** Screen position → fractions of the picture. */
  toPoint: (clientX: number, clientY: number) => { x: number; y: number };
}

const clamp = (v: number) => Math.round(Math.min(100, Math.max(-100, v)));

export const FaceOverlay = ({ faces, selectedId, width, height, aspect, active, placing, linked, onSelect, onBegin, onChange, onEnd, toPoint }: FaceOverlayProps) => {
  const drag = useRef<{ start: { x: number; y: number }; face: LiquifyFace; move: (p: { x: number; y: number }, start: { x: number; y: number }, face: LiquifyFace) => LiquifyFace } | null>(null);
  // Positions here: layer `aspect` wide, 1 tall → screen.
  const sx = (x: number) => (x / aspect) * width;
  const sy = (y: number) => y * height;

  const begin = (e: React.PointerEvent, face: LiquifyFace, move: (p: { x: number; y: number }, start: { x: number; y: number }, face: LiquifyFace) => LiquifyFace) => {
    if (!active) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    onSelect(face.id);
    onBegin();
    drag.current = { start: toPoint(e.clientX, e.clientY), face, move };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    onChange(d.move(toPoint(e.clientX, e.clientY), d.start, d.face));
  };
  const end = (e: React.PointerEvent) => {
    if (!drag.current) return;
    e.stopPropagation();
    drag.current = null;
    onEnd();
  };
  const handleProps = (face: LiquifyFace, move: (p: { x: number; y: number }, start: { x: number; y: number }, face: LiquifyFace) => LiquifyFace) => ({
    onPointerDown: (e: React.PointerEvent) => begin(e, face, move),
    onPointerMove: onMove,
    onPointerUp: end,
    onPointerCancel: end,
    style: { cursor: active ? "pointer" : "default", pointerEvents: active ? ("auto" as const) : ("none" as const) },
  });

  return (
    <svg aria-label="Faces" width={width} height={height} className="absolute inset-0" style={{ pointerEvents: "none", overflow: "visible" }}>
      {faces.map((face, index) => {
        const fr = faceFrame(face, aspect);
        const on = face.id === selectedId;
        const stroke = on ? "#ffffff" : "rgba(255,255,255,.55)";
        const rot = `rotate(${face.angle} ${sx(fr.cx)} ${sy(fr.cy)})`;
        const moveBy = (key: "leftEye" | "rightEye" | "nose" | "mouth") => (p: { x: number; y: number }, start: { x: number; y: number }, f: LiquifyFace) => ({
          ...f,
          [key]: { x: f[key].x + p.x - start.x, y: f[key].y + p.y - start.y },
        });
        return (
          <g key={face.id} aria-label={`Face ${index + 1}`}>
            <ellipse
              cx={sx(fr.cx)}
              cy={sy(fr.cy)}
              rx={(fr.hw / aspect) * width}
              ry={fr.hh * height}
              transform={rot}
              fill="none"
              stroke="rgba(0,0,0,.55)"
              strokeWidth={3}
            />
            <ellipse
              cx={sx(fr.cx)}
              cy={sy(fr.cy)}
              rx={(fr.hw / aspect) * width}
              ry={fr.hh * height}
              transform={rot}
              fill="rgba(255,255,255,0.001)"
              stroke={stroke}
              strokeWidth={1.25}
              strokeDasharray={on ? undefined : "5 4"}
              style={{ pointerEvents: active && !on ? "auto" : "none", cursor: "pointer" }}
              onPointerDown={(e) => {
                e.stopPropagation();
                onSelect(face.id);
              }}
            />
            {on && active && placing && (
              <>
                {/* Move, size and turn the outline. */}
                <rect
                  role="button"
                  aria-label="Move face"
                  x={sx(fr.cx) - 6}
                  y={sy(fr.cy) - 6}
                  width={12}
                  height={12}
                  fill="#fff"
                  stroke="#111"
                  {...handleProps(face, (p, s, f) => {
                    const dx = p.x - s.x;
                    const dy = p.y - s.y;
                    const sh = (q: { x: number; y: number }) => ({ x: q.x + dx, y: q.y + dy });
                    return { ...f, center: sh(f.center), leftEye: sh(f.leftEye), rightEye: sh(f.rightEye), nose: sh(f.nose), mouth: sh(f.mouth) };
                  })}
                />
                {(
                  [
                    ["Face outline width", fr.cx + fr.rx * fr.hw, fr.cy + fr.ry * fr.hw, "w"],
                    ["Face outline height", fr.cx + fr.dx * fr.hh, fr.cy + fr.dy * fr.hh, "h"],
                    ["Turn face", fr.cx - fr.dx * (fr.hh + 0.03), fr.cy - fr.dy * (fr.hh + 0.03), "r"],
                  ] as const
                ).map(([label, x, y, kind]) => (
                  <circle
                    key={kind}
                    role="button"
                    aria-label={label}
                    cx={sx(x)}
                    cy={sy(y)}
                    r={5.5}
                    fill={kind === "r" ? "#ffd166" : "#fff"}
                    stroke="#111"
                    {...handleProps(face, (p, _s, f) => {
                      const X = (p.x - f.center.x) * aspect;
                      const Y = p.y - f.center.y;
                      if (kind === "r") return { ...f, angle: Math.round(((Math.atan2(Y, X) * 180) / Math.PI + 90) * 10) / 10 };
                      const a = (f.angle * Math.PI) / 180;
                      if (kind === "w") return { ...f, width: Math.max(0.02, (2 * Math.abs(X * Math.cos(a) + Y * Math.sin(a))) / aspect) };
                      return { ...f, height: Math.max(0.02, 2 * Math.abs(-X * Math.sin(a) + Y * Math.cos(a))) };
                    })}
                  />
                ))}
                {(
                  [
                    ["leftEye", "Left eye", fr.leftEye],
                    ["rightEye", "Right eye", fr.rightEye],
                    ["nose", "Nose", fr.nose],
                    ["mouth", "Mouth", fr.mouth],
                  ] as const
                ).map(([key, label, p]) => (
                  <g key={key}>
                    <circle role="button" aria-label={`${label} position`} cx={sx(p[0])} cy={sy(p[1])} r={6} fill="#4cc9f0" stroke="#111" {...handleProps(face, moveBy(key))} />
                    <text x={sx(p[0]) + 9} y={sy(p[1]) + 3} fontSize={10} fill="#fff" stroke="#000" strokeWidth={2.5} paintOrder="stroke" style={{ pointerEvents: "none" }}>
                      {label}
                    </text>
                  </g>
                ))}
              </>
            )}
            {on && active && !placing &&
              adjustHandles(fr, linked).map((h) => (
                <circle
                  key={h.id}
                  role="button"
                  aria-label={h.title}
                  cx={sx(h.x)}
                  cy={sy(h.y)}
                  r={5}
                  fill="#fff"
                  stroke="#111"
                  {...handleProps(face, (p, s, f) => {
                    const X = (p.x - s.x) * aspect;
                    const Y = p.y - s.y;
                    const adjust = { ...f.adjust };
                    for (const k of h.keys) adjust[k] = clamp(f.adjust[k] + (X * h.ax + Y * h.ay) * h.gain);
                    if (h.keys2) for (const k of h.keys2) adjust[k] = clamp(f.adjust[k] + (X * (h.bx ?? 0) + Y * (h.by ?? 0)) * (h.gain2 ?? 0));
                    return { ...f, adjust };
                  })}
                >
                  <title>{h.title}</title>
                </circle>
              ))}
            {!on && (
              <text x={sx(fr.cx)} y={sy(fr.cy - fr.hh) - 6} fontSize={11} textAnchor="middle" fill="#fff" stroke="#000" strokeWidth={2.5} paintOrder="stroke">
                Face {index + 1}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
};
