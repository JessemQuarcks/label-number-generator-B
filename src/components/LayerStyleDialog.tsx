import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { BlendIfChannel, BlendMode, GlobalLight, Knockout, LabelDesign, LabelElement, LayerStyle, StrokeStyle } from "../types";
import {
  ALL_CHANNELS,
  BLEND_IF_CHANNELS,
  BLEND_MODE_GROUPS,
  blendIfRange,
  enabledStyles,
  KNOCKOUTS,
  MAX_STROKES,
  STYLE_DEFS,
  tidyStyle,
  withBlendIfRange,
} from "../lib/layerStyle";
import type { SingleStyleKey, StyleKey, StyleOf } from "../lib/layerStyle";
import { preferredStyle } from "../lib/styleDefaults";
import BevelEmbossPage from "./BevelEmbossPage";
import { DropShadowPage, InnerGlowPage, InnerShadowPage, OuterGlowPage } from "./InnerEffectPages";
import SatinPage from "./SatinPage";
import { ColorOverlayPage, GradientOverlayPage, PatternOverlayPage } from "./OverlayPages";
import BlendIfSlider from "./BlendIfSlider";
import StrokePage from "./StrokePage";
import { presetsOf, useLibrary } from "../lib/presets/library";
import SavePreset from "./SavePreset";
import Label from "./Label";
import { Button, Select, Slider } from "./controls";
import { Icon } from "./icons";

const LAYER_MODES = BLEND_MODE_GROUPS.flat().map((m) => ({ label: m.label, value: m.mode }));
const KNOCKOUT_OPTIONS = KNOCKOUTS.map((k) => ({ label: k.label, value: k.value }));
const BLEND_IF_OPTIONS = BLEND_IF_CHANNELS.map((c) => ({ label: c.label, value: c.channel }));
const CHANNEL_COLOR: Record<BlendIfChannel, string> = { gray: "#ffffff", red: "#ff0000", green: "#00ff00", blue: "#0000ff" };

/** What the dialog edits: the layer's opacity and its blending options. */
export interface LayerStyleDraft {
  /** percent */
  opacity: number;
  layerStyle: LayerStyle | undefined;
  /** The design's global light, which styles set to use it share. */
  globalLight: GlobalLight;
}

interface PageProps {
  draft: LayerStyleDraft;
  onChange: (draft: LayerStyleDraft) => void;
  /** False for adjustment layers, which have no pixels of their own. */
  advanced: boolean;
  /** Whether the layer sits in a group (where Shallow and Deep differ). */
  inGroup: boolean;
  /** The strokes selected on the Stroke page. */
  strokeSel: number[];
  onStrokeSel: (selected: number[]) => void;
}

const Fieldset = ({ legend, children }: { legend: string; children: ReactNode }) => (
  <fieldset className="flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] px-3 pb-3 pt-2">
    <legend className="px-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{legend}</legend>
    {children}
  </fieldset>
);

/** The Blending Options page: general and advanced blending, and Blend If. */
const BlendingOptionsPage = ({ draft, onChange, advanced, inGroup }: PageProps) => {
  const s: LayerStyle = draft.layerStyle ?? {};
  const [channel, setChannel] = useState<BlendIfChannel>("gray");
  const set = (patch: Partial<LayerStyle>) => onChange({ ...draft, layerStyle: tidyStyle({ ...s, ...patch }) });
  const channels = s.channels ?? ALL_CHANNELS;
  const knockout = s.knockout ?? "none";

  return (
    <div className="flex flex-col gap-3">
      <Fieldset legend="General blending">
        <Select label="Blend mode" value={s.blendMode ?? "normal"} options={LAYER_MODES} onChange={(m) => set({ blendMode: m as BlendMode })} />
        <Slider label="Opacity" value={draft.opacity} min={0} max={100} suffix="%" resetTo={100} onChange={(opacity) => onChange({ ...draft, opacity })} />
      </Fieldset>

      {advanced ? (
        <>
          <Fieldset legend="Advanced blending">
            <Slider label="Fill opacity" value={s.fillOpacity ?? 100} min={0} max={100} suffix="%" resetTo={100} onChange={(fillOpacity) => set({ fillOpacity })} />
            <div className="flex items-center gap-4">
              <span id="ls-channels" className="text-[11px] font-medium text-[var(--text-dim)]">
                Channels
              </span>
              <div role="group" aria-labelledby="ls-channels" className="flex items-center gap-3">
                {(
                  [
                    ["r", "R", "Red"],
                    ["g", "G", "Green"],
                    ["b", "B", "Blue"],
                  ] as const
                ).map(([key, short, name]) => (
                  <label key={key} className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text)]" title={`${name} channel`}>
                    <input
                      type="checkbox"
                      aria-label={`${name} channel`}
                      checked={channels[key]}
                      onChange={(e) => set({ channels: { ...channels, [key]: e.target.checked } })}
                    />
                    {short}
                  </label>
                ))}
              </div>
            </div>
            <Select
              label="Knockout"
              value={knockout}
              options={KNOCKOUT_OPTIONS}
              onChange={(k) => set({ knockout: k as Knockout })}
              hint={
                knockout === "none"
                  ? undefined
                  : knockout === "shallow" && inGroup
                    ? "Punches through to the layers below this layer's group. Lower Fill opacity to see through."
                    : knockout === "shallow"
                      ? "Not in a group, so this punches through to the paper, like Deep. Lower Fill opacity to see through."
                      : "Punches through every layer beneath, down to the paper. Lower Fill opacity to see through."
              }
            />
          </Fieldset>

          <Fieldset legend="Blend If">
            <Select label="Channel" value={channel} options={BLEND_IF_OPTIONS} onChange={(c) => setChannel(c as BlendIfChannel)} />
            <BlendIfSlider
              label="This Layer"
              color={CHANNEL_COLOR[channel]}
              value={blendIfRange(s.blendIf, channel, "layer")}
              onChange={(range) => set({ blendIf: withBlendIfRange(s.blendIf, channel, "layer", range) })}
            />
            <BlendIfSlider
              label="Underlying Layer"
              color={CHANNEL_COLOR[channel]}
              value={blendIfRange(s.blendIf, channel, "underlying")}
              onChange={(range) => set({ blendIf: withBlendIfRange(s.blendIf, channel, "underlying", range) })}
            />
            <p className="text-[11px] leading-snug text-[var(--text-faint)]">
              The layer shows only where its own values, and the values beneath it, lie between the stops. Alt-drag (Option-drag) half
              of a stop to split it for a soft transition.
            </p>
          </Fieldset>
        </>
      ) : (
        <p className="text-[11px] leading-snug text-[var(--text-faint)]">
          Adjustment layers have no pixels of their own, so Fill opacity, Channels, Knockout and Blend If do not apply to them.
        </p>
      )}
    </div>
  );
};

export type LayerStylePage =
  | "blending"
  | "bevel"
  | "stroke"
  | "innerShadow"
  | "innerGlow"
  | "satin"
  | "colorOverlay"
  | "gradientOverlay"
  | "patternOverlay"
  | "outerGlow"
  | "dropShadow";

/** The single (non-stroke) styles: each has a page in the dialog. */
const isPagedStyle = (id: string): id is SingleStyleKey => id !== "stroke" && STYLE_DEFS.some((d) => d.key === id);

/** The draft with one style switched on or off, starting it from the default the first time. */
const toggleSingle = (draft: LayerStyleDraft, key: SingleStyleKey, enabled: boolean): LayerStyleDraft => ({
  ...draft,
  layerStyle: tidyStyle({ ...(draft.layerStyle ?? {}), [key]: { ...(draft.layerStyle?.[key] ?? preferredStyle(key)), enabled } }),
});

/** The draft with its strokes replaced. */
const withStrokes = (draft: LayerStyleDraft, strokes: StrokeStyle[]): LayerStyleDraft => ({
  ...draft,
  layerStyle: tidyStyle({ ...(draft.layerStyle ?? {}), strokes }),
});

/**
 * Switch Stroke on or off as a whole: off switches every stroke off; on
 * switches them all back on, or adds a first stroke from the default.
 */
const toggleStrokes = (draft: LayerStyleDraft, enabled: boolean): LayerStyleDraft => {
  const strokes = draft.layerStyle?.strokes ?? [];
  if (enabled && !strokes.length) return withStrokes(draft, [preferredStyle("stroke")]);
  return withStrokes(draft, strokes.map((st) => ({ ...st, enabled })));
};

/** A single style's settings in the draft (or its default), and a way to replace them. */
const single = <K extends SingleStyleKey>({ draft, onChange }: PageProps, key: K) => ({
  value: (draft.layerStyle?.[key] ?? preferredStyle(key)) as StyleOf<K>,
  set: (value: StyleOf<K>) => onChange({ ...draft, layerStyle: tidyStyle({ ...(draft.layerStyle ?? {}), [key]: value }) }),
  setLight: (globalLight: GlobalLight) => onChange({ ...draft, globalLight }),
});

/** Each style's page. */
const STYLE_PAGES: Record<StyleKey, (props: PageProps) => ReactNode> = {
  bevel: (props) => {
    const { value, set, setLight } = single(props, "bevel");
    return <BevelEmbossPage bevel={value} onChange={set} globalLight={props.draft.globalLight} onGlobalLight={setLight} />;
  },
  stroke: ({ draft, onChange, strokeSel, onStrokeSel }) => (
    <StrokePage
      strokes={draft.layerStyle?.strokes ?? []}
      selected={strokeSel}
      onSelect={onStrokeSel}
      onChange={(strokes, selected) => {
        onChange(withStrokes(draft, strokes));
        onStrokeSel(selected);
      }}
    />
  ),
  innerShadow: (props) => {
    const { value, set, setLight } = single(props, "innerShadow");
    return <InnerShadowPage shadow={value} onChange={set} globalLight={props.draft.globalLight} onGlobalLight={setLight} />;
  },
  innerGlow: (props) => {
    const { value, set } = single(props, "innerGlow");
    return <InnerGlowPage glow={value} onChange={set} />;
  },
  satin: (props) => {
    const { value, set } = single(props, "satin");
    return <SatinPage satin={value} onChange={set} />;
  },
  outerGlow: (props) => {
    const { value, set } = single(props, "outerGlow");
    return <OuterGlowPage glow={value} onChange={set} />;
  },
  dropShadow: (props) => {
    const { value, set, setLight } = single(props, "dropShadow");
    return <DropShadowPage shadow={value} onChange={set} globalLight={props.draft.globalLight} onGlobalLight={setLight} />;
  },
  colorOverlay: (props) => {
    const { value, set } = single(props, "colorOverlay");
    return <ColorOverlayPage overlay={value} onChange={set} />;
  },
  gradientOverlay: (props) => {
    const { value, set } = single(props, "gradientOverlay");
    return <GradientOverlayPage overlay={value} onChange={set} />;
  },
  patternOverlay: (props) => {
    const { value, set } = single(props, "patternOverlay");
    return <PatternOverlayPage overlay={value} onChange={set} />;
  },
};

/** The dialog's pages, in the sidebar's order. */
const PAGES: { id: string; label: string; render?: (props: PageProps) => ReactNode }[] = [
  { id: "blending", label: "Blending Options", render: (props) => <BlendingOptionsPage {...props} /> },
  ...STYLE_DEFS.map(({ key, label }) => ({ id: key as string, label, render: STYLE_PAGES[key] })),
];

const NO_BORDER = { style: "none" as const, width: 0, color: "#000000", radius: 0 };

/** A sample square wearing the layer's styles, as in Photoshop's dialog. */
const StyleSwatch = ({ draft }: { draft: LayerStyleDraft }) => {
  const { fillOpacity } = draft.layerStyle ?? {};
  const styles: LayerStyle = { ...(fillOpacity !== undefined ? { fillOpacity } : {}) };
  for (const { key } of STYLE_DEFS) {
    if (key === "stroke") {
      if (draft.layerStyle?.strokes) styles.strokes = draft.layerStyle.strokes;
    } else if (draft.layerStyle?.[key]) Object.assign(styles, { [key]: draft.layerStyle[key] });
  }
  const sample: LabelElement = {
    id: "sample",
    type: "shape",
    name: "Sample",
    x: 6.5,
    y: 6.5,
    width: 14,
    height: 14,
    rotation: 0,
    visible: true,
    fill: "#5f7fb5",
    border: { ...NO_BORDER, radius: 1.5 },
    layerStyle: styles,
  };
  const design: LabelDesign = {
    id: "layer-style-swatch",
    name: "Preview",
    width: 27,
    height: 27,
    unit: "mm",
    background: "#9aa3ae",
    border: { ...NO_BORDER, radius: 1 },
    elements: [sample],
    globalLight: draft.globalLight,
  };
  return (
    <div role="img" aria-label="Style preview" className="mt-1 self-center overflow-hidden rounded-[var(--radius)] border border-[var(--border-strong)]">
      <Label design={design} number={1} />
    </div>
  );
};

export interface LayerStyleDialogProps {
  layerName: string;
  initial: LayerStyleDraft;
  advanced: boolean;
  inGroup: boolean;
  /** The page to open on. */
  initialPage?: LayerStylePage;
  /** Show these settings on the canvas while the dialog is open (null = the saved ones). */
  onPreview: (draft: LayerStyleDraft | null) => void;
  /** OK: keep the settings, as one undo step. */
  onApply: (draft: LayerStyleDraft) => void;
  onClose: () => void;
}

/**
 * Photoshop's Layer Style dialog. Changes preview live on the canvas and are
 * only written to the layer on OK; Cancel (or Esc) leaves it untouched. The
 * dialog does not dim the canvas, and drags by its title bar, so the layer
 * being edited stays in view.
 */
const LayerStyleDialog = ({ layerName, initial, advanced, inGroup, initialPage = "blending", onPreview, onApply, onClose }: LayerStyleDialogProps) => {
  const [draft, setDraft] = useState<LayerStyleDraft>(() => {
    // Opened straight onto a style's page: the style is switched on, as when its row is clicked.
    if (!advanced) return initial;
    if (initialPage === "stroke") return initial.layerStyle?.strokes?.some((st) => st.enabled) ? initial : toggleStrokes(initial, true);
    if (!isPagedStyle(initialPage) || initial.layerStyle?.[initialPage]?.enabled) return initial;
    return toggleSingle(initial, initialPage, true);
  });
  const [preview, setPreview] = useState(true);
  const savedStyles = presetsOf(useLibrary(), "layerStyle");
  const [strokeSel, setStrokeSel] = useState<number[]>([0]);
  // Adjustment layers have no pixels to style, so only Blending Options applies.
  const [pageId, setPageId] = useState<string>(advanced ? initialPage : "blending");
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const ref = useRef<HTMLDivElement>(null);

  const previewRef = useRef(onPreview);
  previewRef.current = onPreview;
  useEffect(() => {
    previewRef.current(preview ? draft : null);
  }, [draft, preview]);
  useEffect(() => () => previewRef.current(null), []);

  const ok = () => {
    onApply(draft);
    onClose();
  };
  const keys = useRef({ ok, onClose });
  keys.current = { ok, onClose };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        keys.current.onClose();
      } else if (
        e.key === "Enter" &&
        !/^(BUTTON|SELECT|TEXTAREA)$/.test((e.target as HTMLElement | null)?.tagName ?? "") &&
        // Fields that use Enter themselves, such as a preset's name.
        !(e.target as HTMLElement | null)?.closest?.("[data-enter-local]")
      ) {
        e.stopPropagation();
        keys.current.ok();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, []);

  /** Drag the dialog by its title bar. */
  const startMove = (e: React.PointerEvent) => {
    if (e.button > 0 || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    const start = { x: e.clientX - offset.x, y: e.clientY - offset.y };
    const move = (ev: PointerEvent) => setOffset({ x: ev.clientX - start.x, y: ev.clientY - start.y });
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };

  const page = PAGES.find((p) => p.id === pageId) ?? PAGES[0];
  const stylesOn = enabledStyles(draft.layerStyle) as string[];
  /** Switch a style on or off, starting it from the default the first time. */
  const toggleStyle = (id: string, enabled: boolean) => {
    if (id === "stroke") {
      setDraft(toggleStrokes(draft, enabled));
      return;
    }
    if (isPagedStyle(id)) setDraft(toggleSingle(draft, id, enabled));
  };

  return (
    // Blocks the editor behind it without dimming it: the canvas is the preview.
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-6">
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Layer Style"
        tabIndex={-1}
        className="flex max-h-full flex-col overflow-hidden rounded-[calc(var(--radius)+4px)] border border-[var(--border-strong)] bg-[var(--surface)] shadow-2xl outline-none"
        style={{ width: "46rem", maxWidth: "100%", transform: `translate(${offset.x}px, ${offset.y}px)` }}
      >
        <header
          className="flex cursor-move select-none items-center justify-between border-b border-[var(--border)] px-4 py-3"
          onPointerDown={startMove}
        >
          <h2 className="min-w-0 truncate text-[13px] font-semibold">
            Layer Style <span className="font-normal text-[var(--text-faint)]">— {layerName}</span>
          </h2>
          <button
            type="button"
            aria-label="Close dialog"
            onClick={onClose}
            className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
          >
            <Icon name="close" size={12} />
          </button>
        </header>

        <div className="flex min-h-0 flex-1">
          <nav aria-label="Styles" className="w-44 shrink-0 overflow-y-auto border-r border-[var(--border)] bg-[var(--surface-2)] py-2">
            <h3 className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Styles</h3>
            <ul className="flex flex-col">
              {PAGES.map((p) => {
                const current = p.id === page.id;
                const usable = !!p.render && (advanced || p.id === "blending");
                return (
                  <li
                    key={p.id}
                    className={`flex items-center ${
                      current ? "bg-[var(--accent)] text-[var(--accent-text)]" : usable ? "text-[var(--text)] hover:bg-[var(--surface-3)]" : "text-[var(--text-faint)]"
                    }`}
                  >
                    {p.id !== "blending" &&
                      (usable ? (
                        <input
                          type="checkbox"
                          aria-label={`${p.label} on`}
                          className="ml-3 shrink-0"
                          checked={stylesOn.includes(p.id)}
                          onChange={(e) => toggleStyle(p.id, e.target.checked)}
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className="ml-3 flex h-3 w-3 shrink-0 items-center justify-center rounded-[2px] border border-[var(--border-strong)] text-[9px] leading-none"
                        >
                          {stylesOn.includes(p.id) ? "✓" : ""}
                        </span>
                      ))}
                    <button
                      type="button"
                      disabled={!usable}
                      aria-current={current ? "page" : undefined}
                      title={!usable ? "Adjustment layers have no pixels to style" : undefined}
                      onClick={() => {
                        setPageId(p.id);
                        // Opening a style's page switches the style on, as in Photoshop.
                        if (p.id !== "blending" && !stylesOn.includes(p.id)) toggleStyle(p.id, true);
                      }}
                      className={`min-w-0 flex-1 truncate py-1.5 pr-3 text-left text-[11.5px] ${p.id === "blending" ? "pl-3" : "pl-2"} ${
                        current ? "font-medium" : usable ? "" : "cursor-default"
                      }`}
                    >
                      {p.label}
                      {p.id === "stroke" && (draft.layerStyle?.strokes?.length ?? 0) > 1 && (
                        <span aria-hidden="true" className="ml-1 opacity-70">({draft.layerStyle?.strokes?.length})</span>
                      )}
                    </button>
                    {p.id === "stroke" && usable && (
                      <button
                        type="button"
                        aria-label="Add stroke"
                        title="Add another stroke"
                        disabled={(draft.layerStyle?.strokes?.length ?? 0) >= MAX_STROKES}
                        onClick={() => {
                          setDraft(withStrokes(draft, [preferredStyle("stroke"), ...(draft.layerStyle?.strokes ?? [])]));
                          setStrokeSel([0]);
                          setPageId("stroke");
                        }}
                        className="mr-2 flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] hover:bg-[var(--surface-3)] disabled:opacity-30"
                      >
                        <Icon name="plus" size={11} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </nav>

          <section aria-label={page.label} className="min-w-0 flex-1 overflow-y-auto p-4">
            <h3 className="mb-3 text-[12px] font-semibold">{page.label}</h3>
            {page.render?.({ draft, onChange: setDraft, advanced, inGroup, strokeSel, onStrokeSel: setStrokeSel })}
          </section>

          <div className="flex w-32 shrink-0 flex-col gap-2 border-l border-[var(--border)] p-3">
            <Button variant="primary" full onClick={ok}>
              OK
            </Button>
            <Button full onClick={onClose}>
              Cancel
            </Button>
            <Button full variant="ghost" onClick={() => {
                setDraft(initial);
                setStrokeSel([0]);
              }} title="Put every setting back to how it was when the dialog opened">
              Reset
            </Button>
            <label className="mt-2 flex cursor-pointer items-center gap-2 text-[11px] text-[var(--text)]">
              <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
              Preview
            </label>
            <StyleSwatch draft={draft} />
            {advanced && (
              <div className="mt-1 flex flex-col gap-1.5 border-t border-[var(--border)] pt-2">
                <select
                  aria-label="Saved styles"
                  title="Give the layer a style saved in the preset library"
                  className="w-full cursor-pointer rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px] text-[var(--text)] disabled:opacity-50"
                  value=""
                  disabled={savedStyles.length === 0}
                  onChange={(e) => {
                    const p = savedStyles.find((x) => x.id === e.target.value);
                    // The layer's own opacity stays; the preset brings the blending options and effects.
                    if (p) setDraft({ ...draft, layerStyle: structuredClone(p.data) });
                  }}
                >
                  <option value="">{savedStyles.length ? "Apply a saved style…" : "No saved styles"}</option>
                  {savedStyles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <SavePreset
                  kind="layerStyle"
                  data={draft.layerStyle}
                  label="Save style…"
                  disabled={!draft.layerStyle}
                  disabledTitle="Switch on a style or change a blending option first"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default LayerStyleDialog;
