import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { LabelDesign, PrintSettings } from "../types";
import Label from "./Label";
import { numberSeries } from "../lib/numbering";
import { activeData, applyRow } from "../lib/printData";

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
 * The print output, laid out at true physical size: `count` labels numbered
 * from `startNumber` — or, with a CSV attached to this design, one label per
 * row with its mapped layers filled in (serial numbers keep counting from
 * `startNumber`). Hidden on screen; only `@media print` reveals it.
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
  const data = activeData(shown.print, shown.design);
  // One design per row, built once per change to the design or the data: a
  // change to the gap or the start number then redraws no label's layers.
  const rowDesigns = useMemo(
    () => (data ? data.rows.map((row) => applyRow(shown.design, data.mapping, row)) : null),
    [data, shown.design]
  );
  const numbers = useMemo(
    () => numberSeries(rowDesigns ? { ...shown.print, count: rowDesigns.length } : shown.print),
    [shown.print, rowDesigns]
  );
  return (
    <div className="print-sheet" style={{ gap: `${shown.print.gap}mm` }}>
      {fontsReady
        ? numbers.map((value, index) => (
            <Label key={value} design={rowDesigns?.[index] ?? shown.design} number={value} hidePlaceholders />
          ))
        : null}
    </div>
  );
});

export default PrintSheet;
