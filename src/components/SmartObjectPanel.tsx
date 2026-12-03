import type { BlurGalleryTool, FilterKind, LabelDesign, SmartObjectElement } from "../types";
import { Button } from "./controls";
import { Icon } from "./icons";
import { FILTER_DEFS, FILTER_GROUPS, filterDef, filterLabel, settingsSummary } from "../lib/filters";
import { BLUR_GALLERY_TOOLS } from "../lib/filters/blurGallery";
import { findSource, instanceCount, isSmartTransformed } from "../lib/smartObjects";
import { blendModeLabel } from "../lib/layerStyle";

export interface SmartPanelActions {
  onEditContents: () => void;
  onViaCopy: () => void;
  onReplaceContents: () => void;
  onExportContents: () => void;
  onResetTransform: () => void;
  onConvertToLayers: () => void;
  onRasterize: () => void;
  onAddFilter: (kind: FilterKind) => void;
  /** Filter ▸ Blur Gallery ▸ …: open the gallery with a pin of that blur. */
  onBlurGallery?: (tool: BlurGalleryTool) => void;
  /** Filter ▸ Filter Gallery…: open the gallery for a new smart filter. */
  onFilterGallery?: () => void;
  /** Why the Filter Gallery can't run in this design's mode, if it can't. */
  filterGalleryBlocked?: string;
  onEditFilter: (filterId: string) => void;
  onToggleFilter: (filterId: string | null) => void;
  onRemoveFilter: (filterId: string) => void;
}

const fmt = (mm: number, unit: LabelDesign["unit"]) => (unit === "cm" ? `${(mm / 10).toFixed(2)} cm` : `${mm.toFixed(1)} mm`);

/** Properties ▸ Smart Object: what it holds, its smart filters, and the Layer ▸ Smart Objects commands. */
const SmartObjectPanel = ({ design, element, actions }: { design: LabelDesign; element: SmartObjectElement; actions: SmartPanelActions }) => {
  const source = findSource(design.smartObjects, element.sourceId);
  const linked = instanceCount(design, element.sourceId);
  const filters = element.filters ?? [];
  const allOn = element.filtersEnabled !== false;
  if (!source) {
    return <p className="text-[11px] text-[var(--danger)]">This smart object's contents are missing.</p>;
  }
  const sx = (element.width / source.width) * 100;
  const sy = (element.height / source.height) * 100;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-[11px] text-[var(--text-dim)]">
        <div className="flex items-center gap-2 font-medium text-[var(--text)]">
          <Icon name="smart" size={13} /> Embedded smart object
        </div>
        <div>
          Contents: <span className="text-[var(--text)]">{source.name}</span> · {source.elements.length} layer{source.elements.length === 1 ? "" : "s"}
        </div>
        <div>
          Original size: {fmt(source.width, design.unit)} × {fmt(source.height, design.unit)}
        </div>
        <div>
          Shown at {sx.toFixed(1)} % × {sy.toFixed(1)} %{element.rotation ? `, rotated ${element.rotation}°` : ""}
        </div>
        {linked > 1 && (
          <div title="Editing the contents of one linked instance changes them all. New Smart Object via Copy makes an independent one.">
            Linked: {linked} instances share these contents
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        <Button onClick={actions.onEditContents} title="Open the original layers in their own tab; changes update this layer">
          Edit Contents
        </Button>
        <Button onClick={actions.onConvertToLayers} title="Take the original layers back out, with this layer's transform applied">
          Convert to Layers
        </Button>
        <Button
          onClick={actions.onResetTransform}
          disabled={!isSmartTransformed(element, source)}
          title="Back to the original size, upright and unmirrored"
        >
          Reset Transform
        </Button>
        <Button onClick={actions.onViaCopy} title="A copy with contents of its own, not linked">
          New via Copy
        </Button>
        <Button onClick={actions.onReplaceContents}>Replace Contents…</Button>
        <Button onClick={actions.onExportContents}>Export Contents…</Button>
        <Button onClick={actions.onRasterize} title="Turn into a pixel layer (smart filters baked in)">
          Rasterize
        </Button>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <h4 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Smart filters</h4>
          {filters.length > 0 && (
            <button
              type="button"
              onClick={() => actions.onToggleFilter(null)}
              aria-pressed={allOn}
              className="flex items-center gap-1 rounded px-1 text-[10.5px] text-[var(--text-faint)] hover:text-[var(--text)]"
            >
              <Icon name={allOn ? "eye" : "eyeOff"} size={11} /> {allOn ? "All on" : "All off"}
            </button>
          )}
        </div>
        {filters.length === 0 ? (
          <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
            None yet. Filters added to a smart object never change its contents — each can be switched off, re-edited or deleted at any time.
          </p>
        ) : (
          <ul className="flex flex-col gap-px">
            {[...filters].reverse().map((f) => (
              <li key={f.id} className="flex items-center gap-1 rounded-[5px] pr-1 hover:bg-[var(--surface-3)]">
                <button
                  type="button"
                  aria-label={f.enabled ? `Turn off ${filterLabel(f.settings)}` : `Turn on ${filterLabel(f.settings)}`}
                  aria-pressed={f.enabled}
                  onClick={() => actions.onToggleFilter(f.id)}
                  className="flex h-6 w-6 items-center justify-center text-[var(--text-faint)] hover:text-[var(--text)]"
                >
                  <Icon name={f.enabled ? "eye" : "eyeOff"} size={12} />
                </button>
                <button
                  type="button"
                  onClick={() => actions.onEditFilter(f.id)}
                  title="Edit settings"
                  className={`min-w-0 flex-1 truncate py-1 text-left text-[11px] ${f.enabled && allOn ? "text-[var(--text)]" : "line-through opacity-50"}`}
                >
                  {filterLabel(f.settings)}
                  <span className="ml-1.5 text-[10px] text-[var(--text-faint)]">
                    {settingsSummary(f.settings)}
                    {f.blendMode !== "normal" || f.opacity !== 100 ? ` · ${blendModeLabel(f.blendMode)} ${f.opacity} %` : ""}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Delete ${filterLabel(f.settings)}`}
                  onClick={() => actions.onRemoveFilter(f.id)}
                  className="flex h-6 w-6 items-center justify-center text-[var(--text-faint)] hover:text-[var(--danger)]"
                >
                  <Icon name="trash" size={11} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div role="group" aria-label="Add a Camera Raw filter" className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-faint)]">Camera Raw</span>
          <div className="flex flex-wrap gap-1">
            <Button variant="ghost" onClick={() => actions.onAddFilter("cameraRaw")} title={filterDef("cameraRaw").description}>
              <Icon name="plus" size={10} /> Camera Raw Filter
            </Button>
          </div>
        </div>
        <div role="group" aria-label="Add a Liquify or Vanishing Point filter" className="flex flex-col gap-1">
          <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-faint)]">Reshape</span>
          <div className="flex flex-wrap gap-1">
            <Button variant="ghost" onClick={() => actions.onAddFilter("liquify")} title={filterDef("liquify").description}>
              <Icon name="plus" size={10} /> Liquify…
            </Button>
            <Button variant="ghost" onClick={() => actions.onAddFilter("vanishingPoint")} title={filterDef("vanishingPoint").description}>
              <Icon name="plus" size={10} /> Vanishing Point…
            </Button>
            <Button variant="ghost" onClick={() => actions.onAddFilter("puppetWarp")} title={filterDef("puppetWarp").description}>
              <Icon name="plus" size={10} /> Puppet Warp
            </Button>
            <Button variant="ghost" onClick={() => actions.onAddFilter("perspectiveWarp")} title={filterDef("perspectiveWarp").description}>
              <Icon name="plus" size={10} /> Perspective Warp
            </Button>
          </div>
        </div>
        {actions.onFilterGallery && (
          <div role="group" aria-label="Add a Filter Gallery filter" className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-faint)]">Filter Gallery</span>
            <div className="flex flex-wrap gap-1">
              <Button variant="ghost" onClick={actions.onFilterGallery} title={actions.filterGalleryBlocked ?? filterDef("filterGallery").description}>
                <Icon name="plus" size={10} /> Filter Gallery…
              </Button>
            </div>
            {actions.filterGalleryBlocked && <span className="text-[10px] leading-snug text-[var(--text-faint)]">{actions.filterGalleryBlocked}</span>}
          </div>
        )}
        {FILTER_GROUPS.map(({ group, label }) => (
          <div key={group} role="group" aria-label={`Add a ${label} filter`} className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-faint)]">{label}</span>
            <div className="flex flex-wrap gap-1">
              {FILTER_DEFS.filter((d) => d.group === group).map((d) => (
                <Button key={d.kind} variant="ghost" onClick={() => actions.onAddFilter(d.kind)}>
                  <Icon name="plus" size={10} /> {d.label}
                </Button>
              ))}
            </div>
          </div>
        ))}
        {actions.onBlurGallery && (
          <div role="group" aria-label="Add a Blur Gallery filter" className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wide text-[var(--text-faint)]">Blur Gallery</span>
            <div className="flex flex-wrap gap-1">
              {BLUR_GALLERY_TOOLS.map((t) => (
                <Button key={t.tool} variant="ghost" onClick={() => actions.onBlurGallery?.(t.tool)} title={t.description}>
                  <Icon name="plus" size={10} /> {t.label}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SmartObjectPanel;
