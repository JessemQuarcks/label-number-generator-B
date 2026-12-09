/**
 * What Puppet Warp's and Perspective Warp's workspaces show of their shared
 * picture area (see useWarpStage): the picture itself, and the small
 * controls of their title bars.
 */
import type { ReactNode } from "react";
import type { WarpStage } from "./useWarpStage";
import { ZOOM_STEPS } from "./useWarpStage";

const CHECKER: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
  backgroundColor: "#fff",
};

/** The picture, with whatever the workspace lays over it as children. */
export const WarpStageView = ({
  stage,
  label,
  cursor,
  status,
  children,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onContextMenu,
}: {
  stage: WarpStage;
  label: string;
  cursor: string;
  status: string;
  children?: ReactNode;
  onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerLeave?: () => void;
  onContextMenu?: (e: React.MouseEvent<HTMLDivElement>) => void;
}) => {
  const { layout, sample } = stage;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div ref={stage.stageRef} className="relative flex min-h-0 min-w-0 flex-1 overflow-auto" style={{ background: "var(--canvas-bg)" }}>
        <div className="m-auto">
          {sample && layout ? (
            <div
              ref={stage.frameRef}
              role="application"
              aria-label={label}
              data-box={[layout.x, layout.y, layout.width, layout.height].map((v) => Math.round(v * 1000) / 1000).join(",")}
              className="relative shrink-0 touch-none select-none"
              style={{ width: layout.frameWidth, height: layout.frameHeight, cursor: stage.spaceDown ? "grab" : cursor }}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onPointerLeave={onPointerLeave}
              onContextMenu={onContextMenu}
            >
              {/* The layer's own box: a checkerboard where nothing is drawn — or, with the backdrop on, the design behind it. */}
              <div aria-hidden="true" className="absolute shadow-xl" style={{ left: layout.x, top: layout.y, width: layout.width, height: layout.height, ...(stage.backdropShown ? {} : CHECKER) }} />
              {stage.hasBackdrop && (
                <canvas
                  ref={stage.backdropRef}
                  aria-hidden="true"
                  style={{ position: "absolute", left: layout.x, top: layout.y, width: layout.width, height: layout.height, display: stage.backdropShown ? "block" : "none", pointerEvents: "none" }}
                />
              )}
              <canvas
                key={stage.canvasKey}
                ref={stage.canvasRef}
                aria-hidden="true"
                style={{ position: "absolute", inset: 0, width: layout.frameWidth, height: layout.frameHeight, pointerEvents: "none", imageRendering: layout.scale > 1.5 ? "pixelated" : undefined }}
              />
              {children}
            </div>
          ) : (
            <p className="px-6 text-center text-[11px] text-[var(--text-faint)]">Loading the layer… (or its pixels can't be read in this browser)</p>
          )}
        </div>
      </div>
      <div role="status" className="shrink-0 truncate border-t border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[10.5px] text-[var(--text-faint)]">
        {sample && !stage.base ? "Preparing the layer…" : status}
      </div>
    </div>
  );
};

/** The zoom menu in a workspace's title bar. */
export const ZoomSelect = ({ stage }: { stage: WarpStage }) => (
  <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
    Zoom
    <select
      aria-label="Zoom"
      value={stage.zoom === "fit" ? "fit" : String(stage.zoom)}
      onChange={(e) => stage.setZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))}
      className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]"
    >
      <option value="fit">Fit in View</option>
      {ZOOM_STEPS.map((z) => (
        <option key={z} value={z}>
          {z * 100} %
        </option>
      ))}
    </select>
    <span className="tabular-nums text-[var(--text-faint)]">{stage.layout ? Math.round(stage.layout.scale * 100) : 100} %</span>
  </label>
);

export const BarCheck = ({ label, checked, onChange, title, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string; disabled?: boolean }) => (
  <label className={`flex items-center gap-1.5 whitespace-nowrap text-[11px] ${disabled ? "text-[var(--text-faint)]" : "text-[var(--text-dim)]"}`} title={title}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

