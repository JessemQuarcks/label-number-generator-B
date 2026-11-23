/** Follow a pointer until release, on window so fast drags never escape. */
export const track = (onMove: (e: PointerEvent) => void, onEnd: (e: PointerEvent) => void) => {
  const up = (e: PointerEvent) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    onEnd(e);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
};
