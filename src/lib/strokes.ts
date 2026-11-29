/**
 * A layer's strokes as an ordered list, top first — the operations the
 * Stroke page's list offers: reorder one step or to an end, drag a selection
 * to a new place, duplicate and delete. Each works on a selection (indices
 * into the list) and returns the new list with where the selection ended up,
 * so the moved strokes stay selected.
 */
import type { StrokeStyle } from "../types";

export interface StrokeListState {
  strokes: StrokeStyle[];
  /** Selected indices, ascending. */
  selected: number[];
}

/** Forward = towards the top of the list (painted over the others). */
export type StrokeMove = "front" | "forward" | "backward" | "back";

const sorted = (selected: Iterable<number>, length: number): number[] =>
  [...new Set(selected)].filter((i) => Number.isInteger(i) && i >= 0 && i < length).sort((a, b) => a - b);

const result = (strokes: StrokeStyle[], picked: Set<StrokeStyle>): StrokeListState => ({
  strokes,
  selected: strokes.flatMap((st, i) => (picked.has(st) ? [i] : [])),
});

/**
 * Move the selected strokes. One step forward or back moves each selected
 * stroke past its unselected neighbour (a selection already at the end
 * stays put, the rest close up behind it); front and back gather the whole
 * selection at that end, keeping its order.
 */
export const moveStrokes = (strokes: StrokeStyle[], selected: Iterable<number>, move: StrokeMove): StrokeListState => {
  const sel = sorted(selected, strokes.length);
  const picked = new Set(sel.map((i) => strokes[i]));
  if (!sel.length) return { strokes, selected: [] };
  const rest = strokes.filter((st) => !picked.has(st));
  const group = sel.map((i) => strokes[i]);
  if (move === "front") return result([...group, ...rest], picked);
  if (move === "back") return result([...rest, ...group], picked);

  const out = [...strokes];
  const isPicked = (i: number) => picked.has(out[i]);
  if (move === "forward") {
    for (let i = 1; i < out.length; i++) {
      if (isPicked(i) && !isPicked(i - 1)) [out[i - 1], out[i]] = [out[i], out[i - 1]];
    }
  } else {
    for (let i = out.length - 2; i >= 0; i--) {
      if (isPicked(i) && !isPicked(i + 1)) [out[i], out[i + 1]] = [out[i + 1], out[i]];
    }
  }
  return result(out, picked);
};

/** Whether `move` would change anything for this selection. */
export const canMoveStrokes = (strokes: StrokeStyle[], selected: Iterable<number>, move: StrokeMove): boolean => {
  const next = moveStrokes(strokes, selected, move);
  return next.strokes.some((st, i) => st !== strokes[i]);
};

/**
 * Drop the selected strokes before the stroke at `target` (an index into
 * the list as it is now; `strokes.length` drops them at the bottom). They
 * keep their order and close up together, as when dragging layers.
 */
export const dropStrokes = (strokes: StrokeStyle[], selected: Iterable<number>, target: number): StrokeListState => {
  const sel = sorted(selected, strokes.length);
  if (!sel.length) return { strokes, selected: [] };
  const picked = new Set(sel.map((i) => strokes[i]));
  const at = Math.min(Math.max(Math.round(target), 0), strokes.length);
  const before = strokes.slice(0, at).filter((st) => !picked.has(st));
  const after = strokes.slice(at).filter((st) => !picked.has(st));
  return result([...before, ...sel.map((i) => strokes[i]), ...after], picked);
};

/** Copies of the selected strokes, each placed just above its original. */
export const duplicateStrokes = (strokes: StrokeStyle[], selected: Iterable<number>): StrokeListState => {
  const sel = new Set(sorted(selected, strokes.length));
  const out: StrokeStyle[] = [];
  const picked = new Set<StrokeStyle>();
  strokes.forEach((st, i) => {
    if (sel.has(i)) {
      const copy = { ...st, gradient: { stops: st.gradient.stops.map((s) => ({ ...s })) } };
      picked.add(copy);
      out.push(copy);
    }
    out.push(st);
  });
  return result(out, picked);
};

/** The list without the selected strokes; the stroke that took the top one's place is selected. */
export const deleteStrokes = (strokes: StrokeStyle[], selected: Iterable<number>): StrokeListState => {
  const sel = sorted(selected, strokes.length);
  if (!sel.length) return { strokes, selected: [] };
  const gone = new Set(sel);
  const out = strokes.filter((_, i) => !gone.has(i));
  return { strokes: out, selected: out.length ? [Math.min(sel[0], out.length - 1)] : [] };
};

/** Apply the same change to every selected stroke — the rest keep their own settings. */
export const patchStrokes = (strokes: StrokeStyle[], selected: Iterable<number>, patch: Partial<StrokeStyle>): StrokeStyle[] => {
  const sel = new Set(sorted(selected, strokes.length));
  return strokes.map((st, i) => (sel.has(i) ? { ...st, ...patch } : st));
};

/** The selection after a click: plain picks one, Ctrl/⌘ toggles one, Shift extends from the anchor. */
export const clickSelection = (
  selected: number[],
  anchor: number | null,
  index: number,
  mods: { toggle: boolean; range: boolean }
): { selected: number[]; anchor: number } => {
  if (mods.range && anchor !== null) {
    const [lo, hi] = anchor < index ? [anchor, index] : [index, anchor];
    const span = Array.from({ length: hi - lo + 1 }, (_, k) => lo + k);
    const base = mods.toggle ? selected : [];
    return { selected: [...new Set([...base, ...span])].sort((a, b) => a - b), anchor };
  }
  if (mods.toggle) {
    const has = selected.includes(index);
    const next = has ? selected.filter((i) => i !== index) : [...selected, index].sort((a, b) => a - b);
    // Never leave nothing selected by a toggle: the clicked stroke stays.
    return { selected: next.length ? next : [index], anchor: index };
  }
  return { selected: [index], anchor: index };
};

/** A short description of a stroke for its row in the list. */
export const strokeSummary = (st: StrokeStyle, pxPerMm: number): string => {
  const size = Math.round(st.size * pxPerMm);
  const where = st.position === "outside" ? "Outside" : st.position === "inside" ? "Inside" : "Center";
  return `${size} px · ${where} · ${st.fill === "gradient" ? "Gradient" : st.color}${st.opacity < 100 ? ` · ${st.opacity}%` : ""}`;
};
