/**
 * Find and Replace: searching the words on every type layer of one design or
 * all of them, and replacing them — optionally switching the font and colour
 * of the layers the matches are on.
 *
 * Everything here is pure. A replace is worked out in two steps so nothing
 * odd happens silently:
 *
 *  1. `replaceIssues` looks at what a replace would do and lists the cases
 *     that need a decision — a font that isn't installed, a layer the replace
 *     would leave empty, a linked layer whose copies would change too… — each
 *     with the ways it can go.
 *  2. `applyReplace` carries the replace out with a decision for each issue.
 *     With one still undecided it changes nothing and says which.
 *
 * A type layer has one font and one colour, so a font or colour change is
 * always for the whole layer a match is on, never for the matched words alone.
 */
import type { CustomFont, LabelDesign, LabelElement, NumberElement, PrintSettings, TextElement, TextTransform } from "../types";
import { splitStack } from "./fontAvailability";
import { deleteItems, isEffectivelyVisible } from "./layers";
import type { LinkPrefs } from "./linkedLayers";
import { syncLinkedLayers } from "./linkedLayers";
import { MAX_FONTS } from "./storage";
import { newId } from "./units";

/* ---------------------------------------------------------------------
 * Finding
 * ------------------------------------------------------------------ */

/** Where on a layer the words are: a text layer's text, or a serial number's prefix or suffix. */
export type FindField = "text" | "prefix" | "suffix";

export interface FindQuery {
  text: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  /** Only layers set in this family (the first of their stack); null means any. */
  font: string | null;
  /** Only layers of this colour; null means any. */
  color: string | null;
}

export const EMPTY_QUERY: FindQuery = { text: "", caseSensitive: false, wholeWord: false, font: null, color: null };

type TypeLayer = TextElement | NumberElement;
const isTypeLayer = (e: LabelElement): e is TypeLayer => e.type === "text" || e.type === "number";

export interface FindMatch {
  key: string;
  designId: string;
  designName: string;
  elementId: string;
  elementName: string;
  elementType: "text" | "number";
  field: FindField;
  /** The match is `[start, end)` of that field. */
  start: number;
  end: number;
  /** No words were searched for: the layer itself is the match, found by its font or colour. */
  whole: boolean;
  /** The matched words, and a little of what is around them, for the list. */
  before: string;
  text: string;
  after: string;
  /** The matched words exactly as the layer has them (`text` is the same on one line). */
  raw: string;
  /** The layer (or a group it is in) is switched off. */
  hidden: boolean;
  /** How the layer shows its words, when not as typed (ALL CAPS…). */
  transform: TextTransform;
  /** The layer's first-choice font family. */
  font: string;
  color: string;
}

const WORD_CHAR = /[\p{L}\p{N}_]/u;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");

/** The last code point of `s`, or "". */
const lastChar = (s: string) => {
  const chars = Array.from(s.slice(-2));
  return chars[chars.length - 1] ?? "";
};
const firstChar = (s: string) => Array.from(s.slice(0, 2))[0] ?? "";

/** Every place `query.text` occurs in `text`, as `[start, end)` pairs that don't overlap. */
export const findInText = (text: string, query: Pick<FindQuery, "text" | "caseSensitive" | "wholeWord">): [number, number][] => {
  if (!query.text || !text) return [];
  let re: RegExp;
  try {
    re = new RegExp(escapeRegExp(query.text), query.caseSensitive ? "g" : "gi");
  } catch {
    return [];
  }
  // A side of the search that ends in a letter or digit must not run on into more of them.
  const guardStart = query.wholeWord && WORD_CHAR.test(firstChar(query.text));
  const guardEnd = query.wholeWord && WORD_CHAR.test(lastChar(query.text));
  const out: [number, number][] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index;
    const end = start + m[0].length;
    if (end === start) {
      re.lastIndex = start + 1;
      continue;
    }
    const joinsBefore = guardStart && WORD_CHAR.test(lastChar(text.slice(Math.max(0, start - 2), start)));
    const joinsAfter = guardEnd && WORD_CHAR.test(firstChar(text.slice(end, end + 2)));
    if (joinsBefore || joinsAfter) {
      re.lastIndex = start + Math.max(1, firstChar(text.slice(start)).length);
      continue;
    }
    out.push([start, end]);
  }
  return out;
};

const firstFamily = (stack: string) => splitStack(stack)[0] ?? "";
const sameFamily = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const sameColor = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A design's type layers in reading order: top to bottom, then left to right. */
export const typeLayers = (design: LabelDesign): TypeLayer[] =>
  design.elements.filter(isTypeLayer).sort((a, b) => a.y - b.y || a.x - b.x);

const fieldsOf = (el: TypeLayer): [FindField, string][] =>
  el.type === "text"
    ? [["text", el.text]]
    : [
        ["prefix", el.prefix],
        ["suffix", el.suffix],
      ];

const SNIPPET = 28;
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ↵ ");
const snipBefore = (s: string) => oneLine(s.length > SNIPPET ? `…${s.slice(-SNIPPET)}` : s);
const snipAfter = (s: string) => oneLine(s.length > SNIPPET ? `${s.slice(0, SNIPPET)}…` : s);

/** What a layer says, on one line, for a layer found by its font or colour. */
const layerWords = (el: TypeLayer) => {
  const words = el.type === "text" ? el.text : `${el.prefix}#${el.suffix}`;
  return snipAfter(words.trim()) || "(empty)";
};

/**
 * Every match in `designs`, in order: design by design, each design's layers
 * in reading order. With no words to look for, a font or colour filter finds
 * whole layers instead.
 */
export const findMatches = (designs: LabelDesign[], query: FindQuery): FindMatch[] => {
  const byLayer = !query.text && (!!query.font || !!query.color);
  if (!query.text && !byLayer) return [];
  const out: FindMatch[] = [];
  for (const design of designs) {
    for (const el of typeLayers(design)) {
      const font = firstFamily(el.typography.fontFamily);
      if (query.font && !sameFamily(font, query.font)) continue;
      if (query.color && !sameColor(el.typography.color, query.color)) continue;
      const base = {
        designId: design.id,
        designName: design.name,
        elementId: el.id,
        elementName: el.name,
        elementType: el.type,
        hidden: !isEffectivelyVisible(el, design.groups),
        transform: el.typography.textTransform,
        font,
        color: el.typography.color,
      };
      if (byLayer) {
        const field: FindField = el.type === "text" ? "text" : "prefix";
        out.push({ ...base, key: `${design.id}:${el.id}:layer`, field, start: 0, end: 0, whole: true, before: "", text: layerWords(el), after: "", raw: "" });
        continue;
      }
      for (const [field, value] of fieldsOf(el)) {
        for (const [start, end] of findInText(value, query)) {
          out.push({
            ...base,
            key: `${design.id}:${el.id}:${field}:${start}`,
            field,
            start,
            end,
            whole: false,
            before: snipBefore(value.slice(0, start)),
            text: oneLine(value.slice(start, end)),
            after: snipAfter(value.slice(end)),
            raw: value.slice(start, end),
          });
        }
      }
    }
  }
  return out;
};

/** The fonts and colours type layers are set in, most used first — for the "only layers using" filters. */
export const typeInUse = (designs: LabelDesign[]): { fonts: { family: string; layers: number }[]; colors: { color: string; layers: number }[] } => {
  const fonts = new Map<string, { family: string; layers: number }>();
  const colors = new Map<string, { color: string; layers: number }>();
  for (const design of designs) {
    for (const el of design.elements) {
      if (!isTypeLayer(el)) continue;
      const family = firstFamily(el.typography.fontFamily);
      if (family) {
        const f = fonts.get(family.toLowerCase()) ?? { family, layers: 0 };
        f.layers += 1;
        fonts.set(family.toLowerCase(), f);
      }
      const color = el.typography.color.trim().toLowerCase();
      const c = colors.get(color) ?? { color, layers: 0 };
      c.layers += 1;
      colors.set(color, c);
    }
  }
  const most = <T extends { layers: number }>(m: Map<string, T>) => [...m.values()].sort((a, b) => b.layers - a.layers);
  return { fonts: most(fonts), colors: most(colors) };
};

/* ---------------------------------------------------------------------
 * Stepping through the matches
 * ------------------------------------------------------------------ */

/** A place in the matches that survives the text changing under it. */
export interface FindCursor {
  designId: string;
  elementId: string;
  field: FindField;
  /** The first match at or after this offset of the field is the current one. */
  offset: number;
}

export const cursorAt = (m: FindMatch): FindCursor => ({ designId: m.designId, elementId: m.elementId, field: m.field, offset: m.start });
/** Just past what replaced `m`, so a replacement that contains the search isn't found again straight away. */
export const cursorAfter = (m: FindMatch, replacementLength: number): FindCursor => ({
  designId: m.designId,
  elementId: m.elementId,
  field: m.field,
  offset: m.whole ? 1 : m.start + replacementLength,
});

const FIELD_ORDER: Record<FindField, number> = { text: 0, prefix: 0, suffix: 1 };

/**
 * The index of the current match for `cursor`: the first match at or after
 * it, wrapping to the first when it is past the last. -1 with no matches.
 */
export const currentIndex = (designs: LabelDesign[], matches: FindMatch[], cursor: FindCursor | null): number => {
  if (matches.length === 0) return -1;
  if (!cursor) return 0;
  const order = new Map<string, number>();
  let n = 0;
  for (const d of designs) for (const el of typeLayers(d)) order.set(`${d.id}:${el.id}`, n++);
  const at = order.get(`${cursor.designId}:${cursor.elementId}`);
  // The layer is gone: nothing to be "after", so start again from the top.
  if (at === undefined) return 0;
  const found = matches.findIndex((m) => {
    const o = order.get(`${m.designId}:${m.elementId}`) ?? -1;
    if (o !== at) return o > at;
    const f = FIELD_ORDER[m.field] - FIELD_ORDER[cursor.field];
    return f > 0 || (f === 0 && m.start >= cursor.offset);
  });
  return found < 0 ? 0 : found;
};

/* ---------------------------------------------------------------------
 * Replacing
 * ------------------------------------------------------------------ */

export interface ReplaceSpec {
  /** What the matched words become; null leaves the words alone. */
  text: string | null;
  /** The font stack matched layers switch to; null leaves the font alone. */
  font: string | null;
  /** The colour matched layers take; null leaves the colour alone. */
  color: string | null;
}

export interface ReplaceContext {
  /** Every design of the project, for fonts uploaded elsewhere and for linked layers. */
  designs: LabelDesign[];
  /** The print run: a layer fed by a spreadsheet column prints that column, not its own words. */
  print?: PrintSettings;
  /** Whether this machine can draw a family. */
  isAvailable: (family: string) => boolean;
  link: LinkPrefs;
  activeId?: string | null;
}

export type IssueKind = "fontMissing" | "fontNotCarried" | "partial" | "empties" | "dataBound" | "overlay" | "linked";

export interface IssueLayer {
  designId: string;
  designName: string;
  elementId: string;
  elementName: string;
}

export interface ReplaceIssue {
  kind: IssueKind;
  title: string;
  detail: string;
  layers: IssueLayer[];
  options: { value: string; label: string }[];
}

export type Resolutions = Partial<Record<IssueKind, string>>;

export interface ReplaceOutcome {
  /** The project after the replace — the same array when nothing was done. */
  designs: LabelDesign[];
  /** Layers whose change stays put instead of reaching their linked layers. */
  localIds: Set<string>;
  /** Issues that still need a decision; with any, nothing was changed. */
  pending: IssueKind[];
  /** Occurrences whose words changed. */
  replaced: number;
  /** Layers changed in any way. */
  layers: number;
  /** Designs those layers are on. */
  designCount: number;
  fontChanged: number;
  colorChanged: number;
  /** Layers deleted because the replace emptied them. */
  deleted: number;
  /** Layers left alone by a decision. */
  skipped: number;
  /** Designs an uploaded font was copied into. */
  fontsCopied: number;
  /** Linked layers on other designs that will follow. */
  linkedFollow: number;
}

/** The choice that goes ahead with everything: what the issues are measured against. */
const INCLUSIVE: Record<IssueKind, string> = {
  fontMissing: "use",
  fontNotCarried: "use",
  partial: "whole",
  empties: "keep",
  dataBound: "replace",
  overlay: "text",
  linked: "sync",
};

const GENERIC_FAMILY = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[\w-]+|math|emoji)$/i;

const layerRef = (design: LabelDesign, el: LabelElement): IssueLayer => ({
  designId: design.id,
  designName: design.name,
  elementId: el.id,
  elementName: el.name,
});

/** The faces of an uploaded family, from whichever designs carry it. */
const uploadedFaces = (designs: LabelDesign[], family: string): CustomFont[] => {
  const faces: CustomFont[] = [];
  for (const d of designs) {
    for (const f of d.fonts ?? []) {
      if (!sameFamily(f.family, family)) continue;
      if (!faces.some((x) => x.weight === f.weight && x.style === f.style)) faces.push(f);
    }
  }
  return faces;
};
const carries = (design: LabelDesign, family: string) => (design.fonts ?? []).some((f) => sameFamily(f.family, family));

/** Whether the matches on a field leave nothing but spaces around them. */
const coversAll = (value: string, ranges: [number, number][]) => {
  let rest = "";
  let at = 0;
  for (const [s, e] of ranges) {
    rest += value.slice(at, s);
    at = e;
  }
  return (rest + value.slice(at)).trim() === "";
};

interface Built {
  designs: LabelDesign[];
  flagged: Record<Exclude<IssueKind, "linked">, IssueLayer[]>;
  /** Layers changed, by id. */
  changed: Set<string>;
  stats: Pick<ReplaceOutcome, "replaced" | "layers" | "designCount" | "fontChanged" | "colorChanged" | "deleted" | "skipped" | "fontsCopied">;
}

/**
 * The replace itself, with `choice(kind)` deciding each awkward case. Layers
 * a case applies to are noted whatever the choice, so the issues can be
 * listed from one pass.
 */
const build = (
  matches: FindMatch[],
  spec: ReplaceSpec,
  ctx: ReplaceContext,
  choice: (kind: IssueKind) => string,
  skipLayers: ReadonlySet<string> = new Set()
): Built => {
  const flagged: Built["flagged"] = { fontMissing: [], fontNotCarried: [], partial: [], empties: [], dataBound: [], overlay: [] };
  const stats: Built["stats"] = { replaced: 0, layers: 0, designCount: 0, fontChanged: 0, colorChanged: 0, deleted: 0, skipped: 0, fontsCopied: 0 };
  const changed = new Set<string>();
  const byLayer = new Map<string, FindMatch[]>();
  for (const m of matches) byLayer.set(`${m.designId}:${m.elementId}`, [...(byLayer.get(`${m.designId}:${m.elementId}`) ?? []), m]);

  const family = spec.font ? firstFamily(spec.font) : "";
  const fontIsGeneric = !family || GENERIC_FAMILY.test(family);
  const faces = family ? uploadedFaces(ctx.designs, family) : [];
  const data = ctx.print?.data && ctx.print.data.rows.length > 0 ? ctx.print.data : null;

  const designs = ctx.designs.map((design) => {
    if (!design.elements.some((e) => byLayer.has(`${design.id}:${e.id}`))) return design;
    // Where the new font stands on this design: carried with it, installed here, or neither.
    const fontState: "ok" | "notCarried" | "missing" =
      !spec.font || fontIsGeneric || carries(design, family) ? "ok" : faces.length > 0 ? "notCarried" : ctx.isAvailable(family) ? "ok" : "missing";
    let copyFont = false;
    const remove: string[] = [];
    let touched = false;

    const elements = design.elements.map((el): LabelElement => {
      const found = byLayer.get(`${design.id}:${el.id}`);
      if (!found || !isTypeLayer(el)) return el;
      if (skipLayers.has(el.id)) {
        stats.skipped += 1;
        return el;
      }
      const ref = layerRef(design, el);
      let next: TypeLayer = el;
      let skipped = false;

      // ---- the words ----
      // Matches that no longer line up with the layer (it was edited since) are left alone.
      const words = Object.fromEntries(fieldsOf(el)) as Partial<Record<FindField, string>>;
      const live = found.filter((m) => !m.whole && words[m.field]?.slice(m.start, m.end) === m.raw);
      const wordsChange = spec.text !== null && live.length > 0;
      let occurrences = 0;
      if (wordsChange) {
        const values: Partial<Record<FindField, string>> = {};
        for (const [field, value] of fieldsOf(el)) {
          const ranges = live
            .filter((m) => m.field === field && m.end <= value.length)
            .map((m): [number, number] => [m.start, m.end])
            .sort((a, b) => a[0] - b[0]);
          if (ranges.length === 0) continue;
          let result = "";
          let at = 0;
          for (const [s, e] of ranges) {
            if (s < at) continue;
            result += value.slice(at, s) + spec.text;
            if (value.slice(s, e) !== spec.text) occurrences += 1;
            at = e;
          }
          result += value.slice(at);
          if (result !== value) values[field] = result;
        }
        if (Object.keys(values).length > 0) {
          const bound = !!data && data.designId === design.id && (data.mapping[el.id] ?? -1) >= 0;
          const empties = el.type === "text" && (values.text ?? el.text).trim() === "";
          if (bound) flagged.dataBound.push(ref);
          if (empties) flagged.empties.push(ref);
          if (bound && choice("dataBound") === "skip") skipped = true;
          else if (empties && choice("empties") === "skip") skipped = true;
          else if (empties && choice("empties") === "delete") {
            remove.push(el.id);
            stats.replaced += occurrences;
            stats.deleted += 1;
            changed.add(el.id);
            touched = true;
            return el;
          } else {
            next = { ...next, ...values } as TypeLayer;
            stats.replaced += occurrences;
          }
        }
      }

      // ---- the font and the colour: the whole layer's ----
      const restyle = !skipped && (spec.font !== null || spec.color !== null);
      if (restyle) {
        const whole =
          found.some((m) => m.whole) ||
          (el.type === "text" &&
            coversAll(
              el.text,
              found.filter((m) => m.field === "text").map((m): [number, number] => [m.start, m.end]).sort((a, b) => a[0] - b[0])
            ));
        const wouldFont = spec.font !== null && next.typography.fontFamily !== spec.font;
        const wouldColor = spec.color !== null && !sameColor(next.typography.color, spec.color);
        if (!whole && (wouldFont || wouldColor)) flagged.partial.push(ref);
        if (whole || choice("partial") === "whole") {
          if (wouldFont && spec.font !== null) {
            if (fontState === "missing") flagged.fontMissing.push(ref);
            if (fontState === "notCarried") flagged.fontNotCarried.push(ref);
            const leave = (fontState === "missing" && choice("fontMissing") === "skip") || (fontState === "notCarried" && choice("fontNotCarried") === "skip");
            if (!leave) {
              if (fontState === "notCarried" && choice("fontNotCarried") === "copy") copyFont = true;
              next = { ...next, typography: { ...next.typography, fontFamily: spec.font } } as TypeLayer;
              stats.fontChanged += 1;
            }
          }
          if (wouldColor && spec.color !== null) {
            const colorOverlay = !!el.layerStyle?.colorOverlay?.enabled;
            const hidden = colorOverlay || !!el.layerStyle?.gradientOverlay?.enabled;
            if (hidden) flagged.overlay.push(ref);
            if (!(hidden && choice("overlay") === "skip")) {
              next = { ...next, typography: { ...next.typography, color: spec.color } } as TypeLayer;
              if (colorOverlay && choice("overlay") === "overlay" && el.layerStyle?.colorOverlay) {
                next = { ...next, layerStyle: { ...el.layerStyle, colorOverlay: { ...el.layerStyle.colorOverlay, color: spec.color } } } as TypeLayer;
              }
              stats.colorChanged += 1;
            }
          }
        }
      }

      if (skipped) stats.skipped += 1;
      if (next === el) return el;
      changed.add(el.id);
      touched = true;
      return next;
    });

    if (!touched) return design;
    let out: LabelDesign = { ...design, elements };
    if (remove.length) {
      const layers = deleteItems({ elements, groups: design.groups ?? [] }, remove);
      const { groups: _old, ...rest } = out;
      void _old;
      out = { ...rest, elements: layers.elements, ...(layers.groups.length ? { groups: layers.groups } : {}) };
    }
    if (copyFont) {
      const room = Math.max(0, MAX_FONTS - (design.fonts ?? []).length);
      const copies = faces.slice(0, room).map((f) => ({ ...f, id: newId() }));
      if (copies.length) {
        out = { ...out, fonts: [...(design.fonts ?? []), ...copies] };
        stats.fontsCopied += 1;
      }
    }
    stats.designCount += 1;
    return out;
  });

  stats.layers = changed.size;
  return { designs: stats.layers > 0 ? designs : ctx.designs, flagged, changed, stats };
};

/** The linked layers on other designs a replace would change too, and the matched layers that would change them. */
const linkedEffect = (ctx: ReplaceContext, built: Built) => {
  const followers: IssueLayer[] = [];
  const sources = new Set<string>();
  if (!ctx.link.sync || built.designs === ctx.designs) return { followers, sources };
  const synced = syncLinkedLayers(ctx.designs, built.designs, { geometry: ctx.link.geometry, activeId: ctx.activeId });
  if (synced === built.designs) return { followers, sources };
  const links = new Set<string>();
  synced.forEach((d, i) => {
    const before = built.designs[i];
    if (d === before) return;
    const was = new Map(before.elements.map((e) => [e.id, e]));
    for (const el of d.elements) {
      if (el.linkId && was.get(el.id) !== el && !built.changed.has(el.id)) {
        followers.push(layerRef(d, el));
        links.add(el.linkId);
      }
    }
  });
  for (const d of built.designs) for (const el of d.elements) if (el.linkId && links.has(el.linkId) && built.changed.has(el.id)) sources.add(el.id);
  return { followers, sources };
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const designsOf = (layers: IssueLayer[]) => [...new Set(layers.map((l) => l.designName))];
const listNames = (names: string[], max = 3) =>
  names.length <= max ? names.map((n) => `“${n}”`).join(", ") : `${names.slice(0, max).map((n) => `“${n}”`).join(", ")} and ${names.length - max} more`;

/**
 * What needs deciding before `matches` can be replaced. Each issue lists the
 * layers it is about and the ways it can go; none of them has a default.
 */
export const replaceIssues = (matches: FindMatch[], spec: ReplaceSpec, ctx: ReplaceContext): ReplaceIssue[] => {
  const built = build(matches, spec, ctx, (kind) => INCLUSIVE[kind]);
  const { flagged } = built;
  const issues: ReplaceIssue[] = [];
  const family = spec.font ? firstFamily(spec.font) : "";

  if (flagged.fontMissing.length) {
    const fallback = spec.font ? splitStack(spec.font).slice(1).find((f) => GENERIC_FAMILY.test(f) || ctx.isAvailable(f)) : undefined;
    issues.push({
      kind: "fontMissing",
      title: `“${family}” isn’t installed on this computer`,
      detail:
        `${plural(flagged.fontMissing.length, "layer")} would be set in a font that can’t be drawn here, so the text would show in ` +
        `${fallback ? `the fallback (${fallback})` : "a default font"} with different widths. Pick another font above, or choose:`,
      layers: flagged.fontMissing,
      options: [
        { value: "use", label: "Use it anyway — it shows properly once the font is installed or uploaded" },
        { value: "skip", label: "Leave the font of these layers as it is" },
      ],
    });
  }
  if (flagged.fontNotCarried.length) {
    const owners = ctx.designs.filter((d) => carries(d, family)).map((d) => d.name);
    const lacking = designsOf(flagged.fontNotCarried);
    issues.push({
      kind: "fontNotCarried",
      title: `“${family}” is an uploaded font that ${lacking.length === 1 ? "one design doesn’t" : `${lacking.length} designs don’t`} have`,
      detail:
        `It was uploaded to ${listNames(owners)}. ${listNames(lacking)} ${lacking.length === 1 ? "doesn’t" : "don’t"} carry it, so there the text ` +
        "falls back to another font whenever the file isn’t loaded — after a reload, in an export, on another computer.",
      layers: flagged.fontNotCarried,
      options: [
        { value: "copy", label: `Copy the font into ${lacking.length === 1 ? "that design" : "those designs"}, so it travels with ${lacking.length === 1 ? "it" : "them"}` },
        { value: "use", label: "Use it without copying" },
        { value: "skip", label: `Leave the font as it is on ${lacking.length === 1 ? "that design" : "those designs"}` },
      ],
    });
  }
  if (flagged.partial.length) {
    const what = spec.font !== null && spec.color !== null ? "font and colour" : spec.font !== null ? "font" : "colour";
    issues.push({
      kind: "partial",
      title: `${plural(flagged.partial.length, "layer has", "layers have")} other text besides the match`,
      detail: `A layer has one font and one colour, so the new ${what} would apply to the whole layer, not only the matched words.`,
      layers: flagged.partial,
      options: [
        { value: "whole", label: `Change the ${what} of the whole layer` },
        { value: "skip", label: `Only change the ${what} where the match is all the layer says` },
      ],
    });
  }
  if (flagged.empties.length) {
    issues.push({
      kind: "empties",
      title: `${plural(flagged.empties.length, "layer")} would be left with no text`,
      detail: "The replacement removes everything these layers say.",
      layers: flagged.empties,
      options: [
        { value: "keep", label: "Keep them as empty text layers" },
        { value: "delete", label: `Delete ${flagged.empties.length === 1 ? "the layer" : "those layers"}` },
        { value: "skip", label: "Skip them — leave their text as it is" },
      ],
    });
  }
  if (flagged.dataBound.length) {
    issues.push({
      kind: "dataBound",
      title: `${plural(flagged.dataBound.length, "layer is", "layers are")} filled from a spreadsheet when printing`,
      detail:
        `${ctx.print?.data?.fileName ? `“${ctx.print.data.fileName}”` : "The print data"} supplies what these layers say on each printed label. ` +
        "Replacing changes the placeholder shown in the editor, not what prints.",
      layers: flagged.dataBound,
      options: [
        { value: "replace", label: "Replace the placeholder text anyway" },
        { value: "skip", label: "Skip these layers" },
      ],
    });
  }
  if (flagged.overlay.length) {
    const recolourable = ctx.designs.some((d) =>
      d.elements.some((e) => flagged.overlay.some((l) => l.designId === d.id && l.elementId === e.id) && e.layerStyle?.colorOverlay?.enabled)
    );
    issues.push({
      kind: "overlay",
      title: `${plural(flagged.overlay.length, "layer has", "layers have")} an overlay style covering the text colour`,
      detail: "A Color Overlay or Gradient Overlay paints over the type, so a new text colour wouldn’t show while the overlay is on.",
      layers: flagged.overlay,
      options: [
        { value: "text", label: "Change the text colour anyway (it shows if the overlay is switched off)" },
        ...(recolourable ? [{ value: "overlay", label: "Change the text colour and set the Color Overlay to the new colour too" }] : []),
        { value: "skip", label: "Leave the colour of these layers as it is" },
      ],
    });
  }
  const { followers } = linkedEffect(ctx, built);
  if (followers.length) {
    issues.push({
      kind: "linked",
      title: `${plural(followers.length, "linked layer")} on ${plural(designsOf(followers).length, "other design")} would change too`,
      detail:
        "Some matches are on linked layers and syncing is on, so the same change would be made to their copies, which aren’t among the matches being replaced.",
      layers: followers,
      options: [
        { value: "sync", label: "Change the linked copies too" },
        { value: "local", label: "Change only the matched layers; leave their copies as they are" },
        { value: "skip", label: "Skip the linked layers" },
      ],
    });
  }
  return issues;
};

/**
 * Replace `matches`. Every issue `replaceIssues` lists needs a decision in
 * `resolutions`; with one missing, nothing changes and `pending` names it.
 */
export const applyReplace = (matches: FindMatch[], spec: ReplaceSpec, ctx: ReplaceContext, resolutions: Resolutions = {}): ReplaceOutcome => {
  const nothing: ReplaceOutcome = {
    designs: ctx.designs,
    localIds: new Set(),
    pending: [],
    replaced: 0,
    layers: 0,
    designCount: 0,
    fontChanged: 0,
    colorChanged: 0,
    deleted: 0,
    skipped: 0,
    fontsCopied: 0,
    linkedFollow: 0,
  };
  const issues = replaceIssues(matches, spec, ctx);
  const pending = issues.filter((i) => !i.options.some((o) => o.value === resolutions[i.kind])).map((i) => i.kind);
  if (pending.length) return { ...nothing, pending };
  const choice = (kind: IssueKind) => resolutions[kind] ?? INCLUSIVE[kind];
  let built = build(matches, spec, ctx, choice);
  let effect = linkedEffect(ctx, built);
  const localIds = new Set<string>();
  if (effect.followers.length && choice("linked") === "skip") {
    built = build(matches, spec, ctx, choice, effect.sources);
    effect = linkedEffect(ctx, built);
  } else if (effect.followers.length && choice("linked") === "local") {
    for (const id of effect.sources) localIds.add(id);
    effect = { followers: [], sources: new Set() };
  }
  return { ...nothing, ...built.stats, designs: built.designs, localIds, linkedFollow: effect.followers.length };
};
