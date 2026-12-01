import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { LabelDesign, PrintSettings } from "../types";
import Label from "./Label";
import { numberSeries } from "../lib/numbering";

interface PrintSheetProps {
  design: LabelDesign;
  print: PrintSettings;
  /**
   * False while uploaded fonts are still decoding. The sheet stays empty until
   * then, so a print triggered outside the app's own button — the browser menu
   * or the OS shortcut — cannot put fallback text on paper.
   */
  fontsReady?: boolean;
}

/**
 * The print output: `count` labels numbered from `startNumber`, laid out at
 * true physical size. Hidden on screen; only `@media print` reveals it.
 *
 * Nothing here is visible while editing, so it never holds an edit up: the
 * sheet follows the design at low priority (the canvas re-renders first, and
 * these labels when the browser has time), waits out a drag altogether, and
 * is skipped outright when neither the design nor the run changed. Printing
 * — from the app, the browser menu or the OS shortcut — brings it up to date
 * before paper.
 */
const PrintSheet = memo(function PrintSheet({ design, print, fontsReady = true }: PrintSheetProps) {
  const latest = useMemo(() => ({ design, print }), [design, print]);
  const [printing, setPrinting] = useState(false);
  /** A pointer is down: a drag, a slider being scrubbed, a brush stroke. */
  const [held, setHeld] = useState(false);
  /** What the sheet showed when the pointer went down. */
  const settled = useRef(latest);
  useEffect(() => {
    if (!held) settled.current = latest;
  }, [held, latest]);
  // In the middle of a gesture the design changes every frame, and every one
  // of those frames but the last is thrown away: wait for the pointer to lift.
  const deferred = useDeferredValue(held ? settled.current : latest);

  useEffect(() => {
    // `beforeprint` runs before the browser lays the page out: catch up now.
    const before = () => flushSync(() => setPrinting(true));
    const after = () => setPrinting(false);
    const down = () => setHeld(true);
    const up = () => setHeld(false);
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("blur", up);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("blur", up);
    };
  }, []);

  const shown = printing ? latest : deferred;
  return (
    <div className="print-sheet" style={{ gap: `${shown.print.gap}mm` }}>
      {fontsReady
        ? numberSeries(shown.print).map((value) => (
            <Label key={value} design={shown.design} number={value} hidePlaceholders />
          ))
        : null}
    </div>
  );
});

export default PrintSheet;
