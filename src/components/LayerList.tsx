import { useEffect, useMemo, useRef, useState } from "react";
import type { BlendMode, ElementType, LabelDesign, LabelElement, LayerEffect, LayerGroup, SmartObjectElement } from "../types";
import { filterLabel, settingsSummary } from "../lib/filters";
import type { DropPosition, DropTarget, PanelRow } from "../lib/layers";
import { isEffectivelyVisible, panelRows, resolveDrop, rowRange } from "../lib/layers";
import type { LayersPanelPrefs } from "../lib/workspace";
import { DEFAULT_LAYERS_PANEL, THUMB_PX } from "../lib/workspace";
import { colorTagHex } from "../lib/layerPanel";
import LayerThumb from "./LayerThumb";
import LayersPanelOptions from "./LayersPanelOptions";
import { effectDef } from "../lib/effects";
import { isCropped } from "../lib/imageEdit";
import { SHAPE_ICONS } from "../lib/shapes";
import { Icon } from "./icons";
import { BLEND_MODE_GROUPS, blendModeLabel, enabledStyles, styleLabel } from "../lib/layerStyle";
import type { IconName } from "./icons";

const TYPE_ICON: Record<ElementType, IconName> = {
  text: "text",
  number: "number",
  image: "image",
  shape: "shape",
  raster: "pixels",
  adjustment: "adjust",
  smart: "smart",
};

/** Kind filters. Icons only — the name shows on hover. */
const FILTERS: { type: ElementType; label: string; icon: IconName }[] = [
  { type: "text", label: "Text layers", icon: "text" },
  { type: "number", label: "Serial numbers", icon: "number" },
  { type: "shape", label: "Shapes", icon: "shape" },
  { type: "image", label: "Images", icon: "image" },
  { type: "raster", label: "Pixel (brush) layers", icon: "pixels" },
  { type: "adjustment", label: "Fill & adjustment layers", icon: "adjust" },
  { type: "smart", label: "Smart objects", icon: "smart" },
];

const iconFor = (el: LabelElement): IconName =>
  el.type === "shape" ? SHAPE_ICONS[el.shape ?? "rectangle"] : TYPE_ICON[el.type];

const effectsOf = (el: LabelElement): LayerEffect[] | null =>
  el.type === "image" || el.type === "raster" ? el.effects ?? [] : null;

/** The eye column, and how far each level of nesting steps in, px. */
const EYE_W = 28;
const INDENT = 16;

export interface LayerListProps {
  elements: LabelElement[];
  groups: LayerGroup[];
  /** The design the layers belong to: thumbnails draw from it. Without it rows show an icon. */
  design?: LabelDesign;
  /** The serial number thumbnails of number layers show. */
  previewNumber?: number;
  /** Thumbnail size, contents and backdrop; blending controls on rows. */
  options?: LayersPanelPrefs;
  onOptions?: (patch: Partial<LayersPanelPrefs>) => void;
  /** Set a layer's opacity (percent) from its row. */
  onOpacity?: (id: string, opacity: number) => void;
  /** Set a layer's blend mode from its row. */
  onBlendMode?: (id: string, mode: BlendMode) => void;
  selectedIds: string[];
  onSelectIds: (ids: string[]) => void;
  onToggleVisible: (id: string) => void;
  /** Show or hide rows; calls sharing `key` (one drag down the eyes) are one undo step. */
  onSetVisible?: (ids: string[], visible: boolean, key: string) => void;
  /** Alt-click an eye: show only that layer or group; again to restore. */
  onSoloVisible?: (id: string) => void;
  onToggleCollapse: (groupId: string) => void;
  onRename: (id: string, name: string) => void;
  onMove: (ids: string[], targetId: string, position: DropPosition) => void;
  onContextMenu: (event: React.MouseEvent, id: string) => void;
  onGroup: () => void;
  onNewPixelLayer: () => void;
  /** Open the "new fill or adjustment layer" menu at the button. */
  onNewAdjustment?: (event: React.MouseEvent) => void;
  onDelete: () => void;
  onEffectToggle: (elementId: string, effectId: string | null) => void;
  onEffectDuplicate: (elementId: string, effectId: string) => void;
  onEffectDelete: (elementId: string, effectId: string) => void;
  onEffectOpen: (elementId: string) => void;
  onEffectContextMenu: (event: React.MouseEvent, elementId: string, effectId: string) => void;
  /** The layer whose mask (rather than pixels) the brush paints on. */
  maskTarget: string | null;
  /** Click a mask thumbnail: target it. Shift toggles it, Ctrl/⌘ loads it as a selection. */
  onMaskClick: (elementId: string, event: React.MouseEvent) => void;
  onMaskContextMenu: (event: React.MouseEvent, elementId: string) => void;
  /** Add a mask to the selected layer (from the selection, if there is one). */
  onAddMask: () => void;
  /** Open the Layer Style dialog for the selected layer. */
  onBlendingOptions?: () => void;
  /** Smart objects: double-click the thumbnail to edit the contents. */
  onEditContents?: (elementId: string) => void;
  /** Turn one smart filter (or, with null, all of them) on or off. */
  onSmartFilterToggle?: (elementId: string, filterId: string | null) => void;
  /** Re-open a smart filter's dialog. */
  onSmartFilterEdit?: (elementId: string, filterId: string) => void;
  /** A smart filter's blending options (mode and opacity). */
  onSmartFilterBlending?: (elementId: string, filterId: string) => void;
  /** Right-click a smart filter, or the "Smart Filters" row (filterId null). */
  onSmartFilterContextMenu?: (event: React.MouseEvent, elementId: string, filterId: string | null) => void;
  /** Drag a smart filter to a new place in the stack (index from the bottom). */
  onSmartFilterMove?: (elementId: string, filterId: string, toIndex: number) => void;
  /** Click the filter mask: Shift disables it, Ctrl/⌘ loads it as a selection. */
  onFilterMaskClick?: (elementId: string, event: React.MouseEvent) => void;
  /** Linked layers: how many layers share each link id, so linked rows can say so. */
  linkSizes?: ReadonlyMap<string, number>;
  /** Click a row's link badge: go to the same layer on the next design. */
  onStepLinked?: (elementId: string) => void;
}

/** Every blend mode, in Photoshop's groups. Built once: each row's menu shares it. */
const BLEND_OPTIONS = BLEND_MODE_GROUPS.map((group, i) => [
  i > 0 && (
    <option key={`sep-${i}`} disabled>
      ──────
    </option>
  ),
  ...group.map((m) => (
    <option key={m.mode} value={m.mode}>
      {m.label}
    </option>
  )),
]);

/** Smart filter rows: the top half drops above, the bottom half below. */
const halfFor = (event: React.DragEvent): "above" | "below" => {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  return rect.height > 0 && (event.clientY - rect.top) / rect.height >= 0.5 ? "below" : "above";
};

/** A small mark on a row: an icon (and a count) saying the layer has something on it. */
const Badge = ({ icon, title, label, accent, count }: { icon: IconName; title: string; label: string; accent?: boolean; count?: number }) => (
  <span
    title={title}
    className={`flex h-[18px] shrink-0 items-center gap-0.5 rounded-[4px] px-1 text-[10px] font-medium leading-none ${
      accent ? "bg-[var(--accent-soft)] text-[var(--accent)]" : "bg-[var(--surface-3)] text-[var(--text-dim)]"
    }`}
  >
    <Icon name={icon} size={11} />
    {count !== undefined && count > 1 && <span aria-hidden="true">{count}</span>}
    <span className="sr-only">{label}</span>
  </span>
);

/** Opacity on a row: commits whole percentages, snaps back from anything else. */
const RowOpacity = ({ name, value, onChange }: { name: string; value: number; onChange: (value: number) => void }) => {
  const [draft, setDraft] = useState(String(value));
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(String(value));
  }, [value, editing]);
  return (
    <span className="relative flex shrink-0 items-center" title="Opacity">
      <input
        type="number"
        min={0}
        max={100}
        step={1}
        aria-label={`Opacity of ${name}`}
        value={draft}
        onFocus={() => setEditing(true)}
        onBlur={() => setEditing(false)}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(n) && n >= 0 && n <= 100) onChange(Math.round(n));
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") (e.target as HTMLInputElement).blur();
          e.stopPropagation();
        }}
        className="layer-row-field h-[22px] w-[46px] rounded-[4px] border border-[var(--border)] bg-[var(--surface-2)] pl-1.5 pr-4 text-[11px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
      />
      <span aria-hidden="true" className="pointer-events-none absolute right-1.5 text-[10px] text-[var(--text-faint)]">
        %
      </span>
    </span>
  );
};

/** A footer or filter button: icon only, label in a hover tooltip. */
const IconTip = ({
  label,
  icon,
  onClick,
  pressed,
  disabled,
  danger,
  end,
}: {
  label: string;
  icon: IconName;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  danger?: boolean;
  /** At the panel's right edge: the tooltip hangs leftwards. */
  end?: boolean;
}) => (
  <button
    type="button"
    aria-label={label}
    aria-pressed={pressed}
    data-tip={label}
    disabled={disabled}
    onClick={onClick}
    className={`tip ${end ? "tip-end" : ""} flex h-6 w-6 items-center justify-center rounded-[5px] transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
      pressed
        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
        : danger
          ? "text-[var(--text-dim)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
          : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
    }`}
  >
    <Icon name={icon} size={13} />
  </button>
);

const LayerList = ({
  elements,
  groups,
  design,
  previewNumber = 1,
  options = DEFAULT_LAYERS_PANEL,
  onOptions,
  onOpacity,
  onBlendMode,
  selectedIds,
  onSelectIds,
  onToggleVisible,
  onSetVisible,
  onSoloVisible,
  onToggleCollapse,
  onRename,
  onMove,
  onContextMenu,
  onGroup,
  onNewPixelLayer,
  onNewAdjustment,
  onDelete,
  onEffectToggle,
  onEffectDuplicate,
  onEffectDelete,
  onEffectOpen,
  onEffectContextMenu,
  maskTarget,
  onMaskClick,
  onMaskContextMenu,
  onAddMask,
  onBlendingOptions,
  onEditContents,
  onSmartFilterToggle,
  onSmartFilterEdit,
  onSmartFilterBlending,
  onSmartFilterContextMenu,
  onSmartFilterMove,
  onFilterMaskClick,
  linkSizes,
  onStepLinked,
}: LayerListProps) => {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [filters, setFilters] = useState<ElementType[]>([]);
  const [foldedEffects, setFoldedEffects] = useState<string[]>([]);
  /** The row the pointer is over while dragging, the edge the line sits on, and where the drop goes. */
  const [drop, setDrop] = useState<{ id: string; position: DropPosition; depth: number; target?: DropTarget } | null>(null);
  const [draggedIds, setDraggedIds] = useState<string[]>([]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const dragging = useRef<string[] | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  /** The last press began on a field or menu in the row: it must not start a drag. */
  const noDrag = useRef(false);
  /** A closed group hovered while dragging opens after a moment. */
  const springOpen = useRef<{ id: string; timer: number } | null>(null);
  const draggingFilter = useRef<{ elementId: string; filterId: string } | null>(null);
  const anchor = useRef<string | null>(null);
  /** A press on an eye that may be dragged down the column: the state it paints, and the undo key. */
  const eyePaint = useRef<{ visible: boolean; key: string } | null>(null);

  const filtering = filters.length > 0;
  const rows: PanelRow[] = useMemo(() => {
    if (!filtering) return panelRows({ elements, groups });
    // A filtered view is flat: only matching layers, top of the stack first.
    return [...elements]
      .reverse()
      .filter((e) => filters.includes(e.type))
      .map((e) => ({ kind: "element" as const, id: e.id, depth: 0 }));
  }, [elements, groups, filters, filtering]);

  const byId = useMemo(() => new Map(elements.map((e) => [e.id, e])), [elements]);
  const groupById = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);

  /** Click: select. Shift: select the range from the last click. Ctrl/⌘: toggle. */
  const select = (id: string, e: React.MouseEvent) => {
    if (e.shiftKey && (anchor.current || selectedIds.length)) {
      const from = anchor.current ?? selectedIds.at(-1) ?? id;
      const range = rowRange(rows, from, id).filter((x) => x !== id);
      onSelectIds([...range, id]);
      return;
    }
    anchor.current = id;
    if (e.ctrlKey || e.metaKey) {
      onSelectIds(selectedIds.includes(id) ? selectedIds.filter((x) => x !== id) : [...selectedIds, id]);
      return;
    }
    onSelectIds([id]);
  };

  const thumb = THUMB_PX[options.thumbSize];
  /**
   * What a thumbnail needs from the design besides its own layer. Rebuilt
   * only when those parts change, so an edit redraws one thumbnail, not all.
   */
  const wholeLabel = options.thumbContent === "document";
  const thumbBase = useMemo<LabelDesign | null>(
    () =>
      design
        ? {
            ...design,
            // Only thumbnails of the whole label depend on its size.
            ...(wholeLabel ? {} : { width: 1, height: 1 }),
            name: "",
            elements: [],
            groups: undefined,
            guides: undefined,
            background: "transparent",
            border: { style: "none", width: 0, color: "#000000", radius: 0 },
          }
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [design?.id, wholeLabel && design?.width, wholeLabel && design?.height, design?.smartObjects, design?.fonts, design?.globalLight, design?.colorMode]
  );

  const cancelSpring = () => {
    if (springOpen.current) window.clearTimeout(springOpen.current.timer);
    springOpen.current = null;
  };
  const endDrag = () => {
    dragging.current = null;
    cancelSpring();
    setDrop(null);
    setDraggedIds([]);
  };
  useEffect(() => cancelSpring, []);

  /** Where a drag over this row would land. */
  const dropAt = (e: React.DragEvent, id: string) => {
    if (!dragging.current) return null;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const t = rect.height > 0 ? (e.clientY - rect.top) / rect.height : 0;
    // Left of a row's own indent, the drop steps out of its group, a level per indent.
    const depth = rect.width > 0 ? Math.floor((e.clientX - rect.left - EYE_W - 12) / INDENT) : Infinity;
    return resolveDrop({ elements, groups }, rows, dragging.current, id, t, depth);
  };

  const showDrop = (id: string, target: DropTarget | null) => {
    if (!target) {
      if (drop) setDrop(null);
      cancelSpring();
      return;
    }
    // The line sits on the hovered row even when the drop steps out to an enclosing group.
    const position = target.targetId === id ? target.position : "below";
    if (drop?.id !== id || drop.position !== position || drop.depth !== target.depth) {
      setDrop({ id, position, depth: target.depth, target });
    }
    const closed = position === "inside" && groupById.get(id)?.collapsed;
    if (!closed) cancelSpring();
    else if (springOpen.current?.id !== id) {
      cancelSpring();
      springOpen.current = {
        id,
        timer: window.setTimeout(() => {
          springOpen.current = null;
          onToggleCollapse(id);
        }, 700),
      };
    }
  };

  const dragProps = (id: string) =>
    filtering
      ? {}
      : {
          draggable: renaming !== id,
          onPointerDownCapture: (e: React.PointerEvent) => {
            noDrag.current = !!(e.target as HTMLElement).closest("input, select");
          },
          onDragStart: (e: React.DragEvent) => {
            // A drag that began on an eye paints visibility, and one in a field selects text; neither moves the row.
            if (eyePaint.current || noDrag.current) {
              e.preventDefault();
              return;
            }
            // Dragging a selected row carries the whole selection along.
            dragging.current = selectedIds.includes(id) ? selectedIds : [id];
            if (!selectedIds.includes(id)) onSelectIds([id]);
            setDraggedIds(dragging.current);
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("application/x-label-layers", dragging.current.join(","));
          },
          onDragOver: (e: React.DragEvent) => {
            if (!dragging.current) return;
            const target = dropAt(e, id);
            showDrop(id, target);
            if (!target) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
          },
          onDragLeave: (e: React.DragEvent) => {
            // Leaving for the gap between rows keeps the line; leaving the list clears it.
            if (!listRef.current?.contains(e.relatedTarget as Node)) {
              setDrop((d) => (d?.id === id ? null : d));
              if (springOpen.current?.id === id) cancelSpring();
            }
          },
          onDrop: (e: React.DragEvent) => {
            e.preventDefault();
            const ids = dragging.current;
            const target = dropAt(e, id);
            endDrag();
            if (ids && target) onMove(ids, target.targetId, target.position);
          },
          onDragEnd: endDrag,
        };

  /** The space under the last row: drops go to the very bottom of the stack. */
  const tailProps = () => {
    const last = rows.at(-1);
    if (filtering || !last) return {};
    const target = () => (dragging.current ? resolveDrop({ elements, groups }, rows, dragging.current, last.id, 1, 0) : null);
    return {
      onDragOver: (e: React.DragEvent) => {
        const t = target();
        showDrop(last.id, t);
        if (!t) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        const ids = dragging.current;
        const t = target();
        endDrag();
        if (ids && t) onMove(ids, t.targetId, t.position);
      },
    };
  };

  const nameEditor = (id: string, name: string) => (
    <input
      autoFocus
      aria-label={`Rename ${name}`}
      defaultValue={name}
      className="layer-row-field min-w-0 flex-1 rounded-[4px] border border-[var(--accent)] bg-[var(--surface-2)] px-1.5 py-1 text-[12px] text-[var(--text)] outline-none"
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => {
        const next = e.target.value.trim();
        if (next) onRename(id, next.slice(0, 120));
        setRenaming(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setRenaming(null);
      }}
    />
  );

  const rowClass = (id: string) => {
    const isSelected = selectedIds.includes(id);
    const isPrimary = selectedIds.at(-1) === id;
    const inside = drop?.id === id && drop.position === "inside";
    return `layer-row group relative flex items-stretch rounded-[6px] pr-1.5 transition-colors ${
      isSelected
        ? `bg-[var(--accent-soft)] text-[var(--text)] ${isPrimary ? "ring-1 ring-inset ring-[var(--accent)]" : ""}`
        : "text-[var(--text-dim)] hover:bg-[var(--surface-3)]"
    } ${inside ? "bg-[var(--accent-soft)] outline outline-2 -outline-offset-2 outline-[var(--accent)]" : ""} ${
      draggedIds.includes(id) ? "opacity-40" : ""
    }`;
  };

  /** The insertion line, stepped in to the depth the dragged rows will land at. */
  const dropLine = (id: string) =>
    drop?.id === id && drop.position !== "inside" ? (
      <span
        aria-hidden="true"
        className={`drop-line ${drop.position === "above" ? "drop-line-above" : "drop-line-below"}`}
        style={{ left: EYE_W + drop.depth * INDENT }}
      />
    ) : null;

  /** Clicking anywhere on a row that is not a control of its own selects it. */
  const rowClick = (id: string) => (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("button, input, select")) return;
    select(id, e);
  };

  const ROW_TIP = "Click to select · Shift-click for a range · Ctrl-click to toggle · double-click to rename · drag to reorder";

  const eye = (id: string, name: string, visible: boolean, dim: boolean, tag?: string) => (
    <button
      type="button"
      style={{ width: EYE_W, ...(tag ? { backgroundColor: `${tag}40`, boxShadow: `inset 3px 0 0 ${tag}` } : {}) }}
      title={`${visible ? `Hide ${name}` : `Show ${name}`} · drag across eyes to switch several · Alt-click to show only this`}
      aria-label={visible ? `Hide ${name}` : `Show ${name}`}
      draggable={false}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        if (e.altKey && onSoloVisible) {
          onSoloVisible(id);
          return;
        }
        if (!onSetVisible) {
          onToggleVisible(id);
          return;
        }
        // Like Photoshop: the press flips this eye, and dragging on over
        // other eyes gives them the same state.
        const paint = { visible: !visible, key: `visible:paint:${Date.now()}` };
        eyePaint.current = paint;
        onSetVisible([id], paint.visible, paint.key);
        const end = () => {
          window.removeEventListener("pointerup", end);
          window.removeEventListener("pointercancel", end);
          // After this tick, so a dragstart the same release might raise is still refused.
          window.setTimeout(() => {
            if (eyePaint.current === paint) eyePaint.current = null;
          }, 0);
        };
        window.addEventListener("pointerup", end);
        window.addEventListener("pointercancel", end);
      }}
      onPointerEnter={(e) => {
        const paint = eyePaint.current;
        if (!paint) return;
        // The button was let go somewhere that never told us.
        if (!(e.buttons & 1)) {
          eyePaint.current = null;
          return;
        }
        if (visible !== paint.visible) onSetVisible?.([id], paint.visible, paint.key);
      }}
      onClick={(e) => {
        e.stopPropagation();
        // The pointer press already acted; only keyboard and assistive clicks land here.
        if (e.detail !== 0) return;
        if (e.altKey && onSoloVisible) onSoloVisible(id);
        else onToggleVisible(id);
      }}
      className="flex shrink-0 items-center justify-center self-stretch rounded-l-[6px] text-[var(--text-faint)] transition-colors hover:text-[var(--text)]"
    >
      <span className={dim ? "opacity-40" : ""}>
        <Icon name={visible ? "eye" : "eyeOff"} size={14} />
      </span>
    </button>
  );

  const renderEffects = (el: LabelElement, depth: number) => {
    const effects = effectsOf(el);
    if (!effects?.length || foldedEffects.includes(el.id)) return null;
    const allOn = effects.some((x) => x.enabled);
    const indent = { paddingLeft: EYE_W + depth * INDENT + 4 };
    return (
      <ul aria-label={`Effects on ${el.name}`} className="flex flex-col gap-px pb-1">
        <li>
          <div className="flex items-center gap-1 rounded-[5px] pr-1 text-[var(--text-faint)] hover:bg-[var(--surface-3)]" style={indent}>
            <button
              type="button"
              aria-label={allOn ? `Turn off all effects on ${el.name}` : `Turn on effects on ${el.name}`}
              title={allOn ? "Turn all effects off" : "Turn all effects on"}
              onClick={() => onEffectToggle(el.id, null)}
              className="flex h-6 w-6 items-center justify-center rounded-[5px] hover:text-[var(--text)]"
            >
              <Icon name={allOn ? "eye" : "eyeOff"} size={12} />
            </button>
            <button
              type="button"
              onClick={() => onEffectOpen(el.id)}
              className="flex flex-1 items-center gap-1.5 py-1 text-left text-[11px] italic"
            >
              <Icon name="fx" size={12} /> Effects
            </button>
          </div>
        </li>
        {[...effects].reverse().map((fx) => {
          const label = effectDef(fx.kind).label;
          return (
            <li key={fx.id}>
              <div
                className="group flex items-center gap-1 rounded-[5px] pr-1 text-[var(--text-dim)] hover:bg-[var(--surface-3)]"
                style={{ paddingLeft: EYE_W + depth * INDENT + 18 }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onEffectContextMenu(e, el.id, fx.id);
                }}
              >
                <button
                  type="button"
                  aria-label={fx.enabled ? `Turn off ${label}` : `Turn on ${label}`}
                  aria-pressed={fx.enabled}
                  title={fx.enabled ? "Turn effect off" : "Turn effect on"}
                  onClick={() => onEffectToggle(el.id, fx.id)}
                  className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:text-[var(--text)]"
                >
                  <Icon name={fx.enabled ? "eye" : "eyeOff"} size={12} />
                </button>
                <button
                  type="button"
                  onDoubleClick={() => onEffectOpen(el.id)}
                  onClick={() => onEffectOpen(el.id)}
                  className={`min-w-0 flex-1 truncate py-1 text-left text-[11px] ${fx.enabled ? "" : "line-through opacity-50"}`}
                >
                  {label}
                </button>
                <span className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                  <button
                    type="button"
                    aria-label={`Duplicate ${label}`}
                    title="Duplicate effect"
                    onClick={() => onEffectDuplicate(el.id, fx.id)}
                    className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
                  >
                    <Icon name="copy" size={11} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${label}`}
                    title="Delete effect"
                    onClick={() => onEffectDelete(el.id, fx.id)}
                    className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                  >
                    <Icon name="trash" size={11} />
                  </button>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  /** The "Smart Filters" row and its filters, top (last applied) first, as Photoshop lists them. */
  const renderSmartFilters = (el: SmartObjectElement, depth: number) => {
    const filters = el.filters ?? [];
    if (!filters.length || foldedEffects.includes(el.id)) return null;
    const allOn = el.filtersEnabled !== false;
    const mask = el.filterMask;
    const btn = "flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:text-[var(--text)]";
    return (
      <ul aria-label={`Smart filters on ${el.name}`} className="flex flex-col gap-px pb-1">
        <li>
          <div
            className="flex items-center gap-1 rounded-[5px] pr-1 text-[var(--text-faint)] hover:bg-[var(--surface-3)]"
            style={{ paddingLeft: EYE_W + depth * INDENT + 4 }}
            onContextMenu={(e) => {
              e.preventDefault();
              onSmartFilterContextMenu?.(e, el.id, null);
            }}
          >
            <button
              type="button"
              aria-label={allOn ? `Turn off all smart filters on ${el.name}` : `Turn on smart filters on ${el.name}`}
              aria-pressed={allOn}
              title={allOn ? "Hide all smart filters" : "Show smart filters"}
              onClick={() => onSmartFilterToggle?.(el.id, null)}
              className={btn}
            >
              <Icon name={allOn ? "eye" : "eyeOff"} size={12} />
            </button>
            {mask && (
              <button
                type="button"
                aria-label={`Filter mask of ${el.name}${mask.enabled ? "" : " (disabled)"}`}
                title="Filter mask · where the smart filters show (white) · Shift-click to disable · Ctrl-click to load as a selection · right-click for more"
                onClick={(e) => {
                  e.stopPropagation();
                  onFilterMaskClick?.(el.id, e);
                }}
                className="relative h-[16px] w-[22px] shrink-0 overflow-hidden rounded-[3px] border border-[var(--border-strong)] bg-black"
              >
                <img src={mask.src} alt="" draggable={false} className="h-full w-full" style={{ objectFit: "fill" }} />
                {!mask.enabled && (
                  <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center text-[12px] font-bold leading-none text-[var(--danger)]">
                    ✕
                  </span>
                )}
              </button>
            )}
            <span className={`flex flex-1 items-center gap-1.5 py-1 text-[11px] italic ${allOn ? "" : "opacity-50"}`}>
              <Icon name="filter" size={11} /> Smart Filters
            </span>
          </div>
        </li>
        {[...filters].reverse().map((f) => {
          const label = filterLabel(f.settings);
          const index = filters.indexOf(f);
          const blended = f.blendMode !== "normal" || f.opacity !== 100;
          return (
            <li key={f.id}>
              <div
                className={`group relative flex items-center gap-1 rounded-[5px] pr-1 text-[var(--text-dim)] hover:bg-[var(--surface-3)] ${
                  drop?.id === f.id ? (drop.position === "above" ? "drop-above" : "drop-below") : ""
                }`}
                style={{ paddingLeft: EYE_W + depth * INDENT + 18 }}
                draggable
                onDragStart={(e) => {
                  e.stopPropagation();
                  draggingFilter.current = { elementId: el.id, filterId: f.id };
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("application/x-smart-filter", f.id);
                }}
                onDragOver={(e) => {
                  const d = draggingFilter.current;
                  if (!d || d.elementId !== el.id) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const position = halfFor(e);
                  if (drop?.id !== f.id || drop.position !== position) setDrop({ id: f.id, position, depth: 0 });
                }}
                onDrop={(e) => {
                  const d = draggingFilter.current;
                  draggingFilter.current = null;
                  setDrop(null);
                  if (!d || d.elementId !== el.id || d.filterId === f.id) return;
                  e.preventDefault();
                  e.stopPropagation();
                  // Rows run top (last applied) to bottom: "above" means later in the stack.
                  const from = filters.findIndex((x) => x.id === d.filterId);
                  let to = halfFor(e) === "above" ? index + 1 : index;
                  if (from < to) to -= 1;
                  onSmartFilterMove?.(el.id, d.filterId, to);
                }}
                onDragEnd={() => {
                  draggingFilter.current = null;
                  setDrop(null);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onSmartFilterContextMenu?.(e, el.id, f.id);
                }}
              >
                <button
                  type="button"
                  aria-label={f.enabled ? `Turn off ${label}` : `Turn on ${label}`}
                  aria-pressed={f.enabled}
                  title={f.enabled ? "Turn smart filter off" : "Turn smart filter on"}
                  onClick={() => onSmartFilterToggle?.(el.id, f.id)}
                  className={btn}
                >
                  <Icon name={f.enabled ? "eye" : "eyeOff"} size={12} />
                </button>
                <button
                  type="button"
                  title={`${settingsSummary(f.settings)} · double-click to edit · drag to reorder`}
                  onDoubleClick={() => onSmartFilterEdit?.(el.id, f.id)}
                  className={`min-w-0 flex-1 truncate py-1 text-left text-[11px] ${f.enabled && allOn ? "" : "line-through opacity-50"}`}
                >
                  {label}
                  {blended && (
                    <span className="ml-1 text-[10px] text-[var(--text-faint)]">
                      {blendModeLabel(f.blendMode)} {f.opacity}%
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`Blending options for ${label}`}
                  title="Smart filter blending options (mode and opacity)"
                  onClick={() => onSmartFilterBlending?.(el.id, f.id)}
                  className="flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-faint)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
                >
                  <Icon name="sliders" size={11} />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    );
  };

  const selectedLayer = selectedIds.length === 1 && elements.some((e) => e.id === selectedIds[0]);
  const rowMin = Math.max(thumb + 12, 34);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="group"
        aria-label="Filter layers by kind"
        className="flex shrink-0 items-center gap-0.5 border-b border-[var(--border)] px-2 py-1.5"
      >
        {FILTERS.map((f) => (
          <IconTip
            key={f.type}
            label={f.label}
            icon={f.icon}
            pressed={filters.includes(f.type)}
            onClick={() =>
              setFilters((cur) => (cur.includes(f.type) ? cur.filter((t) => t !== f.type) : [...cur, f.type]))
            }
          />
        ))}
        <span className="ml-auto flex items-center gap-0.5">
          {filtering && (
            <button
              type="button"
              onClick={() => setFilters([])}
              className="rounded-[4px] px-1.5 text-[10.5px] text-[var(--text-faint)] hover:text-[var(--accent)]"
            >
              Clear
            </button>
          )}
          {onOptions && (
            <IconTip end label="Layers panel options" icon="gear" pressed={optionsOpen} onClick={() => setOptionsOpen(true)} />
          )}
        </span>
      </div>

      {rows.length === 0 ? (
        <p className="m-3 rounded-[var(--radius)] border border-dashed border-[var(--border)] px-3 py-4 text-center text-[11px] leading-relaxed text-[var(--text-faint)]">
          {filtering
            ? "No layers of that kind."
            : "No layers yet. Pick a tool on the left or drop an image on the canvas."}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto" {...tailProps()}>
          <ul
            ref={listRef}
            // While rows are dragged their fields let the pointer through, so every part of a row is a drop target.
            className={`flex flex-col gap-0.5 p-2 ${draggedIds.length ? "layers-dragging" : ""}`}
            aria-label="Layers"
            // Between rows (and over a layer's effects) the last row's drop still stands.
            onDragOver={(e) => {
              e.stopPropagation();
              if (dragging.current && drop?.target) e.preventDefault();
            }}
            onDrop={(e) => {
              e.stopPropagation();
              const ids = dragging.current;
              const target = drop?.target;
              if (!ids || !target) return;
              e.preventDefault();
              endDrag();
              onMove(ids, target.targetId, target.position);
            }}
          >
            {rows.map((row) => {
              const indent = <span aria-hidden="true" className="shrink-0" style={{ width: row.depth * INDENT }} />;
              if (row.kind === "group") {
                const g = groupById.get(row.id);
                if (!g) return null;
                const hiddenByParent = g.parentId ? !isGroupVisible(g.parentId, groupById) : false;
                return (
                  <li key={g.id}>
                    <div
                      data-row-id={g.id}
                      className={rowClass(g.id)}
                      style={{ minHeight: 34 }}
                      onClick={rowClick(g.id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        onContextMenu(e, g.id);
                      }}
                      {...dragProps(g.id)}
                    >
                      {dropLine(g.id)}
                      {eye(g.id, g.name, g.visible, hiddenByParent, colorTagHex(g.colorTag))}
                      {indent}
                      <button
                        type="button"
                        aria-label={g.collapsed ? `Expand ${g.name}` : `Collapse ${g.name}`}
                        aria-expanded={!g.collapsed}
                        onClick={() => onToggleCollapse(g.id)}
                        className="flex w-6 shrink-0 items-center justify-center self-stretch text-[var(--text-faint)] hover:text-[var(--text)]"
                      >
                        <span className={`transition-transform ${g.collapsed ? "" : "rotate-90"}`}>
                          <Icon name="chevron" size={12} />
                        </span>
                      </button>
                      <span aria-hidden="true" className="mr-2 flex shrink-0 items-center text-[var(--text-faint)]">
                        <Icon name={g.collapsed ? "folder" : "folderOpen"} size={thumb >= 38 ? 18 : 15} />
                      </span>
                      <div className="flex min-w-0 flex-1 items-center py-1.5">
                        {renaming === g.id ? (
                          nameEditor(g.id, g.name)
                        ) : (
                          <button
                            type="button"
                            title={ROW_TIP}
                            className={`min-w-0 flex-1 truncate text-left text-[12px] font-medium ${g.visible ? "" : "opacity-50"}`}
                            onClick={(e) => select(g.id, e)}
                            onDoubleClick={() => setRenaming(g.id)}
                          >
                            {g.name}
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                );
              }

              const el = byId.get(row.id);
              if (!el) return null;
              const shown = isEffectivelyVisible(el, groups);
              const fx = effectsOf(el) ?? (el.type === "smart" ? el.filters ?? [] : null);
              const folded = foldedEffects.includes(el.id);
              const styles = enabledStyles(el.layerStyle);
              const blendMode = el.layerStyle?.blendMode ?? "normal";
              const opacity = el.opacity ?? 100;
              const maskSize = thumb || 22;
              const tag = colorTagHex(el.colorTag);
              return (
                <li key={el.id}>
                  <div
                    data-row-id={el.id}
                    className={rowClass(el.id)}
                    style={{ minHeight: rowMin }}
                    onClick={rowClick(el.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      onContextMenu(e, el.id);
                    }}
                    {...dragProps(el.id)}
                  >
                    {dropLine(el.id)}
                    {eye(el.id, el.name, el.visible, el.visible && !shown, tag)}
                    {indent}
                    <span
                      className="ml-1 mr-2 flex shrink-0 items-center gap-1"
                      title={
                        el.type === "smart"
                          ? "Smart object · double-click to edit its contents"
                          : onBlendingOptions
                            ? "Double-click for blending options and layer styles"
                            : undefined
                      }
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (el.type === "smart") onEditContents?.(el.id);
                        else onBlendingOptions?.();
                      }}
                    >
                      {el.type === "adjustment" && el.clip && (
                        <span className="shrink-0 text-[var(--text-faint)]" title="Clipped to the layer below">
                          ↓<span className="sr-only">clipped to the layer below</span>
                        </span>
                      )}
                      {thumb > 0 && thumbBase ? (
                        <LayerThumb
                          element={el}
                          base={thumbBase}
                          size={thumb}
                          content={options.thumbContent}
                          background={options.thumbBackground}
                          customColor={options.thumbColor}
                          // Only a serial number draws the number; the rest never redraw for it.
                          number={el.type === "number" ? previewNumber : 0}
                          icon={iconFor(el)}
                          tag={el.colorTag}
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={`flex h-5 w-5 shrink-0 items-center justify-center ${selectedIds.includes(el.id) ? "text-[var(--accent)]" : "text-[var(--text-faint)]"}`}
                        >
                          <Icon name={iconFor(el)} size={14} />
                        </span>
                      )}
                    </span>
                    {el.mask && (
                      <span className="mr-2 flex shrink-0 items-center gap-1">
                        {thumb >= 56 && (
                          <span aria-hidden="true" className="text-[var(--text-faint)]" title="The mask moves with the layer">
                            <Icon name="link" size={10} />
                          </span>
                        )}
                        <button
                          type="button"
                          aria-label={`Mask of ${el.name}${el.mask.enabled ? "" : " (disabled)"}`}
                          aria-pressed={maskTarget === el.id}
                          title="Layer mask · click to paint on it (white reveals, black hides) · Shift-click to disable · Ctrl-click to load as a selection · right-click for more"
                          onClick={(e) => {
                            e.stopPropagation();
                            onMaskClick(el.id, e);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onMaskContextMenu(e, el.id);
                          }}
                          className={`relative shrink-0 overflow-hidden rounded-[3px] border bg-black ${
                            maskTarget === el.id
                              ? "border-[var(--accent)] ring-2 ring-[var(--accent)]"
                              : "border-[var(--border-strong)] hover:border-[var(--text-dim)]"
                          }`}
                          style={{ width: maskSize, height: maskSize }}
                        >
                          <img src={el.mask.src} alt="" draggable={false} className="h-full w-full" style={{ objectFit: "fill" }} />
                          {!el.mask.enabled && (
                            <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center bg-black/30 text-[13px] font-bold leading-none text-[var(--danger)]">
                              ✕
                            </span>
                          )}
                          <span aria-hidden="true" className="absolute bottom-0 right-0 flex h-[11px] w-[11px] items-center justify-center rounded-tl-[3px] bg-[var(--surface)] text-[var(--text)]">
                            <Icon name="mask" size={9} />
                          </span>
                        </button>
                      </span>
                    )}
                    <div className="flex min-w-0 flex-1 flex-col justify-center gap-1 py-1.5">
                      <div className="flex min-w-0 items-center gap-1">
                        {renaming === el.id ? (
                          nameEditor(el.id, el.name)
                        ) : (
                          <button
                            type="button"
                            title={ROW_TIP}
                            className={`min-w-0 flex-1 truncate text-left text-[12px] ${shown ? "" : "line-through opacity-50"}`}
                            onClick={(e) => select(el.id, e)}
                            onDoubleClick={() => setRenaming(el.id)}
                          >
                            {el.name}
                          </button>
                        )}
                        {el.linkId && (linkSizes?.get(el.linkId) ?? 0) > 1 && (
                          <button
                            type="button"
                            aria-label={`${el.name} is linked to ${(linkSizes?.get(el.linkId) ?? 0) - 1} more — go to the next`}
                            title={`Linked: the same layer on ${(linkSizes?.get(el.linkId) ?? 0) - 1} more ${(linkSizes?.get(el.linkId) ?? 0) === 2 ? "design" : "designs"} · click to go to the next`}
                            onClick={(e) => {
                              e.stopPropagation();
                              onStepLinked?.(el.id);
                            }}
                            className="flex h-[18px] shrink-0 items-center gap-0.5 rounded-[4px] bg-[var(--accent-soft)] px-1 text-[10px] font-medium leading-none text-[var(--accent)] hover:brightness-125"
                          >
                            <Icon name="link" size={10} />
                            <span aria-hidden="true">{linkSizes?.get(el.linkId)}</span>
                          </button>
                        )}
                        {el.vectorMask && <Badge icon="vectorMask" title="Has a vector mask" label="has a vector mask" />}
                        {styles.length > 0 && (
                          <Badge
                            icon="fx"
                            accent
                            count={styles.length}
                            title={`Layer styles: ${styles.map(styleLabel).join(", ")}`}
                            label="has layer styles"
                          />
                        )}
                        {el.type === "image" && el.generative && (
                          <Badge icon="sparkle" accent title={`Generated (${el.generative.kind})`} label="generated" />
                        )}
                        {el.type === "image" && isCropped(el.crop) && <Badge icon="crop" title="Cropped" label="cropped" />}
                        {fx && fx.length > 0 && (
                          <button
                            type="button"
                            aria-label={
                              el.type === "smart"
                                ? folded
                                  ? `Show smart filters on ${el.name}`
                                  : `Hide smart filters list on ${el.name}`
                                : folded
                                  ? `Show effects on ${el.name}`
                                  : `Hide effects list on ${el.name}`
                            }
                            aria-expanded={!folded}
                            title={
                              el.type === "smart"
                                ? `${fx.length} smart filter${fx.length === 1 ? "" : "s"} · click to ${folded ? "show" : "fold"} the list`
                                : `${fx.length} effect${fx.length === 1 ? "" : "s"} · click to ${folded ? "show" : "fold"} the list`
                            }
                            onClick={() =>
                              setFoldedEffects((cur) => (cur.includes(el.id) ? cur.filter((x) => x !== el.id) : [...cur, el.id]))
                            }
                            className="flex h-[18px] shrink-0 items-center gap-0.5 rounded-[4px] bg-[var(--accent-soft)] pl-1 pr-0.5 text-[10px] font-medium leading-none text-[var(--accent)] hover:brightness-125"
                          >
                            <Icon name={el.type === "smart" ? "filter" : "fx"} size={11} />
                            <span aria-hidden="true">{fx.length}</span>
                            <span className={`transition-transform ${folded ? "" : "rotate-90"}`}>
                              <Icon name="chevron" size={9} />
                            </span>
                          </button>
                        )}
                      </div>
                      {options.showBlending && onBlendMode && onOpacity ? (
                        <div className="flex min-w-0 items-center gap-1.5">
                          <select
                            aria-label={`Blend mode of ${el.name}`}
                            title="Blend mode"
                            value={blendMode}
                            onChange={(e) => onBlendMode(el.id, e.target.value as BlendMode)}
                            className="layer-row-field h-[22px] min-w-0 flex-1 cursor-pointer rounded-[4px] border border-[var(--border)] bg-[var(--surface-2)] px-1 text-[11px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                          >
                            {BLEND_OPTIONS}
                          </select>
                          <RowOpacity name={el.name} value={opacity} onChange={(v) => onOpacity(el.id, v)} />
                        </div>
                      ) : (
                        (blendMode !== "normal" || opacity !== 100) && (
                          <span className="truncate text-[10.5px] text-[var(--text-faint)]">
                            {blendModeLabel(blendMode)} · {opacity}%
                          </span>
                        )
                      )}
                    </div>
                  </div>
                  {el.type === "smart" ? renderSmartFilters(el, row.depth) : renderEffects(el, row.depth)}
                </li>
              );
            })}
          </ul>
          {/* Room under the last row: a drop here goes to the bottom of the stack. */}
          <div aria-hidden="true" className="min-h-[14px] flex-1" />
        </div>
      )}

      <div className="flex shrink-0 items-center gap-0.5 border-t border-[var(--border)] px-2 py-1.5">
        <span className="mr-auto pl-1 text-[10.5px] text-[var(--text-faint)]">
          {elements.length} layer{elements.length === 1 ? "" : "s"}
          {filtering ? " · filtered" : ""}
        </span>
        <IconTip end label="Group selected layers (Ctrl+G)" icon="folderPlus" onClick={onGroup} disabled={selectedIds.length === 0} />
        {onBlendingOptions && (
          <IconTip end label="Blending options (layer style)" icon="fx" onClick={onBlendingOptions} disabled={!selectedLayer} />
        )}
        <IconTip end label="Add layer mask (from the selection, if any)" icon="mask" onClick={onAddMask} disabled={!selectedLayer} />
        {onNewAdjustment && (
          <button
            type="button"
            aria-label="New fill or adjustment layer"
            data-tip="New fill or adjustment layer"
            aria-haspopup="menu"
            onClick={(e) => onNewAdjustment(e)}
            className="tip tip-end flex h-6 w-6 items-center justify-center rounded-[5px] text-[var(--text-dim)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
          >
            <Icon name="adjust" size={13} />
          </button>
        )}
        <IconTip end label="New pixel layer" icon="newLayer" onClick={onNewPixelLayer} />
        <IconTip end label="Delete selected layers" icon="trash" onClick={onDelete} disabled={selectedIds.length === 0} danger />
      </div>

      {optionsOpen && onOptions && (
        <LayersPanelOptions options={options} onChange={onOptions} onClose={() => setOptionsOpen(false)} />
      )}
    </div>
  );
};

const isGroupVisible = (id: string, byId: Map<string, LayerGroup>): boolean => {
  let g = byId.get(id);
  const seen = new Set<string>();
  while (g && !seen.has(g.id)) {
    if (!g.visible) return false;
    seen.add(g.id);
    g = g.parentId ? byId.get(g.parentId) : undefined;
  }
  return true;
};

export default LayerList;
