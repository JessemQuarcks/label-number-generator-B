import type { Selection } from "./mask";

/**
 * A selection as the undo history keeps it: run-length encoded. Selections
 * are mostly long runs of 0 and 255, so a few-megabyte mask packs to a few
 * kilobytes. Steps that aren't showing hold this, not the pixels.
 */
export interface PackedSelection {
  packed: true;
  width: number;
  height: number;
  pxPerMm: number;
  /** Pairs of (value, run length), run lengths up to 2^32 − 1. */
  runs: Uint32Array;
}

export type StoredSelection = Selection | PackedSelection;

export const isPacked = (s: StoredSelection | null | undefined): s is PackedSelection =>
  !!s && (s as PackedSelection).packed === true;

// Packing one selection twice gives the same object, so steps that share a
// selection share its packed copy. (No cache the other way: it would keep
// every unpacked mask alive for as long as its step exists.)
const packedOf = new WeakMap<Selection, PackedSelection>();

export const packSelection = (s: Selection): PackedSelection => {
  const cached = packedOf.get(s);
  if (cached) return cached;
  const { data } = s;
  let count = 0;
  for (let i = 0; i < data.length; ) {
    const v = data[i];
    let j = i + 1;
    while (j < data.length && data[j] === v) j++;
    count++;
    i = j;
  }
  const runs = new Uint32Array(count * 2);
  let k = 0;
  for (let i = 0; i < data.length; ) {
    const v = data[i];
    let j = i + 1;
    while (j < data.length && data[j] === v) j++;
    runs[k++] = v;
    runs[k++] = j - i;
    i = j;
  }
  const packed: PackedSelection = { packed: true, width: s.width, height: s.height, pxPerMm: s.pxPerMm, runs };
  packedOf.set(s, packed);
  return packed;
};

/** The packed copy of `s`, if it has been packed (without packing it). */
export const peekPacked = (s: Selection): PackedSelection | undefined => packedOf.get(s);

export const unpackSelection = (s: StoredSelection): Selection => {
  if (!isPacked(s)) return s;
  const data = new Uint8ClampedArray(s.width * s.height);
  let at = 0;
  for (let k = 0; k < s.runs.length; k += 2) {
    data.fill(s.runs[k], at, at + s.runs[k + 1]);
    at += s.runs[k + 1];
  }
  const sel: Selection = { width: s.width, height: s.height, pxPerMm: s.pxPerMm, data };
  packedOf.set(sel, s);
  return sel;
};

/** Bytes a stored selection takes. */
export const storedBytes = (s: StoredSelection | null | undefined): number =>
  !s ? 0 : isPacked(s) ? s.runs.byteLength : s.data.byteLength;
