/**
 * The character and paragraph controls for type, shared by the Character
 * panel and the Properties panel's Character and Paragraph categories, and
 * the controls for type on a path.
 */
import type { ReactNode } from "react";
import type { TextAlign, TextPath, Typography } from "../types";
import { FONT_WEIGHTS } from "../lib/fonts";
import { splitStack } from "../lib/fontAvailability";
import { TYPE_LIMITS } from "../lib/typography";
import { Button, ColorInput, NumberInput, SegmentedControl, Select, Slider, Toggle } from "./controls";
import { Icon } from "./icons";
import type { IconName } from "./icons";

/** How the type is set: in a box that wraps it, from a point, or along a path. */
export type TypeMode = "paragraph" | "point" | "path";

type Change = (patch: Partial<Typography>) => void;

const rowLabel = "text-[11px] font-medium text-[var(--text-dim)]";

/** One of a row of on/off buttons (styles, alignment). */
const RowButton = ({ label, pressed, onClick, children }: { label: string; pressed: boolean; onClick: () => void; children: ReactNode }) => (
  <button
    type="button"
    title={label}
    aria-label={label}
    aria-pressed={pressed}
    onClick={onClick}
    className={`flex h-7 flex-1 items-center justify-center rounded-[5px] text-[12px] transition-colors ${
      pressed
        ? "bg-[var(--accent)] text-[var(--accent-text)]"
        : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
    }`}
  >
    {children}
  </button>
);

const ButtonRow = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-col gap-1.5">
    <span className={rowLabel}>{label}</span>
    <div role="group" aria-label={label} className="flex gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-0.5">
      {children}
    </div>
  </div>
);

/** Bold is the weight, not a switch of its own: on is 700 and up. */
const BOLD_FROM = 600;

export const CharacterFields = ({
  typography: t,
  fontOptions,
  onChange,
}: {
  typography: Typography;
  fontOptions: { label: string; value: string }[];
  onChange: Change;
}) => (
  <>
    <Select
      label="Font"
      value={t.fontFamily}
      options={
        fontOptions.some((o) => o.value === t.fontFamily)
          ? fontOptions
          : [{ label: splitStack(t.fontFamily)[0] ?? "Custom", value: t.fontFamily }, ...fontOptions]
      }
      onChange={(fontFamily) => onChange({ fontFamily })}
    />
    <div className="grid grid-cols-2 gap-2">
      <Select label="Weight" value={t.fontWeight} options={FONT_WEIGHTS} onChange={(fontWeight) => onChange({ fontWeight })} />
      <NumberInput
        label="Size"
        suffix="pt"
        value={t.fontSize}
        min={0}
        max={TYPE_LIMITS.fontSize[1]}
        step={0.5}
        onChange={(fontSize) => onChange({ fontSize })}
      />
    </div>
    <div className="grid grid-cols-2 gap-2">
      <NumberInput
        label="Line height"
        suffix="×"
        value={t.lineHeight}
        min={0}
        max={TYPE_LIMITS.lineHeight[1]}
        step={0.05}
        onChange={(lineHeight) => onChange({ lineHeight })}
      />
      <NumberInput
        label="Tracking"
        suffix="pt"
        value={t.letterSpacing}
        min={TYPE_LIMITS.letterSpacing[0]}
        max={TYPE_LIMITS.letterSpacing[1]}
        step={0.1}
        allowMin
        onChange={(letterSpacing) => onChange({ letterSpacing })}
      />
    </div>
    <ButtonRow label="Style">
      <RowButton
        label="Bold"
        pressed={t.fontWeight >= BOLD_FROM}
        onClick={() => onChange({ fontWeight: t.fontWeight >= BOLD_FROM ? 400 : 700 })}
      >
        <span className="font-bold">B</span>
      </RowButton>
      <RowButton label="Italic" pressed={t.italic} onClick={() => onChange({ italic: !t.italic })}>
        <span className="font-serif italic">I</span>
      </RowButton>
      <RowButton label="Underline" pressed={t.underline} onClick={() => onChange({ underline: !t.underline })}>
        <span className="underline">U</span>
      </RowButton>
      <RowButton label="Strikethrough" pressed={!!t.strikethrough} onClick={() => onChange({ strikethrough: !t.strikethrough })}>
        <span className="line-through">S</span>
      </RowButton>
      <RowButton
        label="All caps"
        pressed={t.textTransform === "uppercase"}
        onClick={() => onChange({ textTransform: t.textTransform === "uppercase" ? "none" : "uppercase" })}
      >
        <span>TT</span>
      </RowButton>
      <RowButton label="Small caps" pressed={!!t.smallCaps} onClick={() => onChange({ smallCaps: !t.smallCaps })}>
        <span>
          T<span className="text-[9px]">T</span>
        </span>
      </RowButton>
    </ButtonRow>
    <ColorInput label="Text colour" value={t.color} onChange={(color) => onChange({ color })} />
    <div className="grid grid-cols-2 gap-2">
      <NumberInput
        label="Baseline shift"
        suffix="pt"
        value={t.baselineShift ?? 0}
        min={TYPE_LIMITS.baselineShift[0]}
        max={TYPE_LIMITS.baselineShift[1]}
        step={0.5}
        allowMin
        onChange={(baselineShift) => onChange({ baselineShift })}
      />
      <Select
        label="Capitalisation"
        value={t.textTransform}
        options={[
          { label: "As typed", value: "none" as const },
          { label: "UPPERCASE", value: "uppercase" as const },
          { label: "lowercase", value: "lowercase" as const },
          { label: "Capitalise", value: "capitalize" as const },
        ]}
        onChange={(textTransform) => onChange({ textTransform })}
      />
    </div>
  </>
);

const ALIGNS: { value: TextAlign; label: string; icon: IconName }[] = [
  { value: "left", label: "Align left", icon: "textLeft" },
  { value: "center", label: "Centre", icon: "textCenter" },
  { value: "right", label: "Align right", icon: "textRight" },
  { value: "justify", label: "Justify", icon: "textJustify" },
];

export const ParagraphFields = ({
  typography: t,
  mode = "paragraph",
  onChange,
}: {
  typography: Typography;
  mode?: TypeMode;
  onChange: Change;
}) => {
  const amount = (label: string, key: "indentLeft" | "indentRight" | "indentFirst" | "spaceBefore" | "spaceAfter") => {
    const [min, max] = key.startsWith("indent") ? TYPE_LIMITS.indent : TYPE_LIMITS.space;
    return (
      <NumberInput
        label={label}
        suffix="pt"
        value={t[key] ?? 0}
        min={min}
        max={max}
        step={0.5}
        allowMin
        onChange={(value) => onChange({ [key]: value })}
      />
    );
  };
  return (
    <>
      <ButtonRow label="Align">
        {/* Type on a path has nothing to justify against. */}
        {ALIGNS.filter((a) => mode !== "path" || a.value !== "justify").map((a) => (
          <RowButton key={a.value} label={a.label} pressed={t.align === a.value} onClick={() => onChange({ align: a.value })}>
            <Icon name={a.icon} />
          </RowButton>
        ))}
      </ButtonRow>
      {mode === "paragraph" && (
        <SegmentedControl
          label="Vertical align"
          value={t.verticalAlign}
          options={[
            { label: "Top", value: "top" as const },
            { label: "Middle", value: "middle" as const },
            { label: "Bottom", value: "bottom" as const },
          ]}
          onChange={(verticalAlign) => onChange({ verticalAlign })}
        />
      )}
      {mode === "path" ? (
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          Type on a path is one line, so indents and paragraph spacing don&rsquo;t apply. Align sets which way it
          grows from its position on the path.
        </p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2">
            {amount("Indent left", "indentLeft")}
            {amount("Indent right", "indentRight")}
          </div>
          {amount("First line indent", "indentFirst")}
          <div className="grid grid-cols-2 gap-2">
            {amount("Space before", "spaceBefore")}
            {amount("Space after", "spaceAfter")}
          </div>
        </>
      )}
    </>
  );
};

const DEFAULT_OFFSET: Record<TextAlign, number> = { left: 0, center: 50, right: 100, justify: 0 };

/** Where type sits on its path, which side it runs on, and the way back to ordinary text. */
export const PathTypeFields = ({
  textPath,
  align,
  onChange,
  onRelease,
}: {
  textPath: TextPath;
  align: TextAlign;
  onChange: (patch: Partial<TextPath>) => void;
  onRelease: () => void;
}) => (
  <>
    <Slider
      label="Position on path"
      suffix="%"
      min={0}
      max={100}
      step={0.5}
      value={textPath.offset ?? DEFAULT_OFFSET[align]}
      resetTo={DEFAULT_OFFSET[align]}
      onChange={(offset) => onChange({ offset: offset === DEFAULT_OFFSET[align] ? undefined : offset })}
    />
    <Toggle label="Flip to the other side" checked={!!textPath.flip} onChange={(flip) => onChange({ flip: flip || undefined })} />
    <p className="text-[11px] leading-snug text-[var(--text-faint)]">
      The path belongs to this layer. Reshape it with the Direct Selection or Pen tools and the type follows.
    </p>
    <Button onClick={onRelease} title="Take the type off its path: it becomes ordinary point text">
      Release from path
    </Button>
  </>
);
