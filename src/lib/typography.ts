/**
 * Reading a typography back from a save, an import or the workspace prefs:
 * every field is checked and clamped. The optional fields (strikethrough,
 * small caps, baseline shift, indents, paragraph spacing) are only kept when
 * they do something, so an untouched layer saves exactly as it always did.
 */
import type { Typography } from "../types";
import { DEFAULT_TYPOGRAPHY } from "./defaults";
import { asBoolean, asCssValue, asEnum, asNumber, asPositive, isRecord } from "./sanitize";

export const TEXT_ALIGNS = ["left", "center", "right", "justify"] as const;
export const VERTICAL_ALIGNS = ["top", "middle", "bottom"] as const;
export const TEXT_TRANSFORMS = ["none", "uppercase", "lowercase", "capitalize"] as const;

/** [min, max] of each numeric control, shared by the panel and the reader. */
export const TYPE_LIMITS = {
  fontSize: [1, 400],
  letterSpacing: [-50, 100],
  lineHeight: [0.5, 10],
  baselineShift: [-200, 200],
  indent: [-200, 500],
  space: [0, 500],
} as const;

const clamp = (n: number, [min, max]: readonly [number, number]) => Math.min(Math.max(n, min), max);

/** Snap an arbitrary number to the nearest CSS font weight step (100–900). */
export const normalizeWeight = (value: unknown): number => {
  const n = asNumber(value, DEFAULT_TYPOGRAPHY.fontWeight);
  const snapped = Math.round(n / 100) * 100;
  return Math.min(Math.max(snapped, 100), 900);
};

type Extras = Pick<
  Typography,
  "strikethrough" | "smallCaps" | "baselineShift" | "indentLeft" | "indentRight" | "indentFirst" | "spaceBefore" | "spaceAfter"
>;

/** The optional fields of `value` that are switched on, clamped. */
export const typographyExtras = (value: Record<string, unknown>): Extras => {
  const out: Extras = {};
  if (value.strikethrough === true) out.strikethrough = true;
  if (value.smallCaps === true) out.smallCaps = true;
  const amount = (key: keyof Extras, limits: readonly [number, number]) => {
    const n = clamp(asNumber(value[key], 0), limits);
    if (n !== 0) (out[key] as number) = n;
  };
  amount("baselineShift", TYPE_LIMITS.baselineShift);
  amount("indentLeft", TYPE_LIMITS.indent);
  amount("indentRight", TYPE_LIMITS.indent);
  amount("indentFirst", TYPE_LIMITS.indent);
  amount("spaceBefore", TYPE_LIMITS.space);
  amount("spaceAfter", TYPE_LIMITS.space);
  return out;
};

export const normalizeTypography = (value: unknown): Typography => {
  if (!isRecord(value)) return { ...DEFAULT_TYPOGRAPHY };
  return {
    fontFamily: asCssValue(value.fontFamily, DEFAULT_TYPOGRAPHY.fontFamily, 200),
    fontSize: Math.min(asPositive(value.fontSize, DEFAULT_TYPOGRAPHY.fontSize), 400),
    fontWeight: normalizeWeight(value.fontWeight),
    italic: asBoolean(value.italic, DEFAULT_TYPOGRAPHY.italic),
    underline: asBoolean(value.underline, DEFAULT_TYPOGRAPHY.underline),
    color: asCssValue(value.color, DEFAULT_TYPOGRAPHY.color),
    align: asEnum(value.align, TEXT_ALIGNS, DEFAULT_TYPOGRAPHY.align),
    verticalAlign: asEnum(value.verticalAlign, VERTICAL_ALIGNS, DEFAULT_TYPOGRAPHY.verticalAlign),
    letterSpacing: clamp(asNumber(value.letterSpacing, DEFAULT_TYPOGRAPHY.letterSpacing), TYPE_LIMITS.letterSpacing),
    lineHeight: Math.min(asPositive(value.lineHeight, DEFAULT_TYPOGRAPHY.lineHeight), 10),
    textTransform: asEnum(value.textTransform, TEXT_TRANSFORMS, DEFAULT_TYPOGRAPHY.textTransform),
    ...typographyExtras(value),
  };
};

/**
 * A change to a typography, with the optional fields dropped again when they
 * are switched back off — so "off" is always stored as unset.
 */
export const patchTypography = (t: Typography, patch: Partial<Typography>): Typography => {
  const next: Typography = { ...t, ...patch };
  for (const key of ["strikethrough", "smallCaps", "baselineShift", "indentLeft", "indentRight", "indentFirst", "spaceBefore", "spaceAfter"] as const) {
    if (!next[key]) delete next[key];
  }
  return next;
};
