/**
 * Camera Raw ▸ the histogram over the panels: red, green, blue and
 * luminance of the current preview, the two clipping-warning triangles
 * (U and O) and the RGB of the pixel under the pointer.
 */
import type { CameraRawHistogram } from "../../lib/filters/cameraRawRender";

const W = 256;
const H = 72;

const pathOf = (bins: Uint32Array, peak: number) => {
  if (!peak) return `M0,${H}L${W},${H}Z`;
  let d = `M0,${H}`;
  for (let i = 0; i < 256; i += 1) d += `L${i},${(H - (Math.sqrt(bins[i] / peak) * (H - 2))).toFixed(1)}`;
  return `${d}L${W},${H}Z`;
};

/** The histogram as an SVG picture (also drawn behind the point-curve editor). */
export const HistogramPaths = ({ hist, width = W, height = H, lumOnly = false }: { hist: CameraRawHistogram | null; width?: number; height?: number; lumOnly?: boolean }) => {
  if (!hist) return null;
  // Scale to the tallest bin, ignoring the end bins (clipped pixels would flatten the rest).
  let peak = 0;
  for (const ch of [hist.r, hist.g, hist.b, hist.l]) for (let i = 1; i < 255; i += 1) peak = Math.max(peak, ch[i]);
  return (
    <g transform={`scale(${width / W} ${height / H})`} style={{ mixBlendMode: "screen" }}>
      {lumOnly ? (
        <path d={pathOf(hist.l, peak)} fill="rgba(200,200,200,.25)" />
      ) : (
        <>
          <path d={pathOf(hist.r, peak)} fill="rgba(255,60,60,.6)" />
          <path d={pathOf(hist.g, peak)} fill="rgba(60,220,60,.6)" />
          <path d={pathOf(hist.b, peak)} fill="rgba(70,110,255,.6)" />
          <path d={pathOf(hist.l, peak)} fill="none" stroke="rgba(255,255,255,.7)" strokeWidth={1} />
        </>
      )}
    </g>
  );
};

const Triangle = ({ side, on, clipped, onToggle }: { side: "shadow" | "highlight"; on: boolean; clipped: boolean; onToggle: () => void }) => {
  const color = side === "shadow" ? "#3a6bff" : "#ff3030";
  const label = side === "shadow" ? "Shadow clipping warning (U)" : "Highlight clipping warning (O)";
  return (
    <button type="button" aria-pressed={on} aria-label={label} title={label} onClick={onToggle} className="absolute top-1 rounded p-0.5 hover:bg-black/30" style={side === "shadow" ? { left: 2 } : { right: 2 }}>
      <svg width="12" height="10" viewBox="0 0 12 10" aria-hidden="true">
        <path d={side === "shadow" ? "M1 9 L1 1 L11 9 Z" : "M11 9 L11 1 L1 9 Z"} fill={clipped ? color : "#666"} stroke={on ? "#fff" : "none"} strokeWidth={1.2} />
      </svg>
    </button>
  );
};

export const Histogram = ({
  hist,
  shadows,
  highlights,
  onShadows,
  onHighlights,
  readout,
}: {
  hist: CameraRawHistogram | null;
  shadows: boolean;
  highlights: boolean;
  onShadows: () => void;
  onHighlights: () => void;
  readout: { r: number; g: number; b: number } | null;
}) => (
  <div className="border-b border-[var(--border)] p-2" aria-label="Histogram" role="figure">
    <div className="relative overflow-hidden rounded bg-[#111]">
      <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <HistogramPaths hist={hist} />
      </svg>
      <Triangle side="shadow" on={shadows} clipped={!!hist && hist.shadowClip > 0} onToggle={onShadows} />
      <Triangle side="highlight" on={highlights} clipped={!!hist && hist.highlightClip > 0} onToggle={onHighlights} />
    </div>
    <div className="mt-1 flex justify-between text-[10px] tabular-nums text-[var(--text-faint)]" aria-live="off">
      {readout ? (
        <span aria-label="Color under pointer">
          R {readout.r} &nbsp;G {readout.g} &nbsp;B {readout.b}
        </span>
      ) : (
        <span>R – &nbsp;G – &nbsp;B –</span>
      )}
      {hist && hist.count > 0 && (
        <span>
          {(hist.shadowClip * 100).toFixed(1)} % · {(hist.highlightClip * 100).toFixed(1)} % clipped
        </span>
      )}
    </div>
  </div>
);
