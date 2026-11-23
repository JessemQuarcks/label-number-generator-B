/**
 * Free Transform presses that land on the canvas rather than on a handle:
 * inside the frame moves it, outside rotates it (in Free and Rotate modes).
 */
import type { TransformSession } from "./freeTransform";
import { moveFrame, rotateFrame, sweep } from "./freeTransform";
import type { Pt } from "./transform";
import { pointInPolygon, quadCenter } from "./transform";
import { track } from "./track";

type PointToMm = (clientX: number, clientY: number) => Pt;

/** Whether a label point is inside the transform frame. */
export const insideFrame = (s: TransformSession, p: Pt) => pointInPolygon(p, s.frame);

/** Free and Rotate modes rotate when you drag outside the frame. */
export const rotatesOutside = (s: TransformSession) => s.mode === "free" || s.mode === "rotate";

/** A press on the frame's body (move) or outside it (rotate). Returns false if it does nothing. */
export const startBodyGesture = (
  event: { clientX: number; clientY: number; preventDefault: () => void },
  session: TransformSession,
  pointToMm: PointToMm,
  onChange: (s: TransformSession) => void
): boolean => {
  if (session.mode === "warp") return false;
  const p0 = pointToMm(event.clientX, event.clientY);
  const inside = insideFrame(session, p0);
  if (!inside && !rotatesOutside(session)) return false;
  event.preventDefault();
  const center = quadCenter(session.frame);
  track(
    (e) => {
      const p = pointToMm(e.clientX, e.clientY);
      if (inside) {
        let dx = p.x - p0.x;
        let dy = p.y - p0.y;
        // Shift keeps the move horizontal or vertical.
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        onChange({ ...session, frame: moveFrame(session.frame, dx, dy) });
      } else {
        onChange({ ...session, frame: rotateFrame(session.frame, sweep(center, p0, p, e.shiftKey), center) });
      }
    },
    () => {}
  );
  return true;
};

