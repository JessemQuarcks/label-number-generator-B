import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal } from "./Dialogs";
import { Button, NumberInput, Select, Slider, Toggle } from "./controls";
import { PAGE_MARGIN, PAPERS } from "../lib/printData";
import type { ExportJob, ExportSettings } from "../lib/export/plan";
import {
  DPI_PRESETS,
  FORMATS,
  MAX_DPI,
  MIN_DPI,
  PRINT_DPI,
  dpiToScale,
  exportNames,
  exportSize,
  formatBytes,
  hasAlpha,
  isLossy,
  paperOf,
  sanitizeSettings,
  scaleToDpi,
  selectionKind,
  sheetLabels,
  sheetPlan,
  sizeProblem,
} from "../lib/export/plan";
import type { Estimate, ExportProgress } from "../lib/export/render";
import { ExportError, clearSamples, estimateExport, isAbort, runExport, saveBlob, supportsWebp } from "../lib/export/render";

export const EXPORT_SETTINGS_KEY = "label-number-generator:export:v1";

const loadSettings = (): ExportSettings => {
  try {
    return sanitizeSettings(JSON.parse(localStorage.getItem(EXPORT_SETTINGS_KEY) ?? "null"));
  } catch {
    return sanitizeSettings(null);
  }
};

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A grey checkerboard: what shows through is transparent in the file. */
const CHECKER = {
  backgroundColor: "#ffffff",
  backgroundImage: "repeating-conic-gradient(#d9dce1 0% 25%, transparent 0% 50%)",
  backgroundSize: "16px 16px",
};

const SourceOption = ({
  title,
  detail,
  checked,
  disabled,
  onSelect,
}: {
  title: string;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) => (
  <button
    type="button"
    role="radio"
    aria-checked={checked}
    aria-label={title}
    disabled={disabled}
    onClick={onSelect}
    className={`flex flex-col gap-0.5 rounded-[var(--radius)] border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
      checked
        ? "border-[var(--accent)] bg-[var(--accent-soft)]"
        : "border-[var(--border)] bg-[var(--surface-2)] enabled:hover:border-[var(--border-strong)]"
    }`}
  >
    <span className="text-[11px] font-semibold text-[var(--text)]">{title}</span>
    <span className="text-[11px] leading-snug text-[var(--text-dim)]">{detail}</span>
  </button>
);

type EstimateState =
  | { status: "working" }
  | { status: "done"; estimate: Estimate }
  | { status: "failed"; message: string };

/**
 * File ▸ Export image or PDF… — the flattened label, the selection or the
 * whole print sheet, as PNG, JPEG, WebP or PDF, at a resolution given as DPI
 * or as a scale (two ways of saying one number: 100 % is 96 DPI).
 *
 * The size shown is measured, not looked up: the export is drawn small and
 * encoded with these very settings, and the preview is that picture.
 */
const ExportDialog = ({
  job,
  onClose,
  notify,
}: {
  job: ExportJob;
  onClose: () => void;
  notify: (tone: "info" | "error", message: string) => void;
}) => {
  const selected = selectionKind(job);
  const [settings, setSettings] = useState<ExportSettings>(() => {
    const stored = loadSettings();
    const format = stored.format === "webp" && !supportsWebp() ? "png" : stored.format;
    return { ...stored, format, source: stored.source === "selection" && !selected ? "composite" : stored.source };
  });
  const patch = (next: Partial<ExportSettings>) => setSettings((prev) => ({ ...prev, ...next }));
  useEffect(() => {
    try {
      localStorage.setItem(EXPORT_SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Remembering the settings is a convenience only.
    }
  }, [settings]);

  const { format, source, dpi, quality, transparent } = settings;
  const paper = paperOf(settings);
  const run = useMemo(() => sheetLabels(job.design, job.print), [job.design, job.print]);
  const plan = sheetPlan(job.design, job.print.gap, paper, run.length);
  // Nothing selected any more (the dialog was opened on "Selection"): the size is simply unknown.
  const size = useMemo(() => exportSize(job, settings), [job, settings]);
  const problem = size ? sizeProblem(job, settings, size) : null;
  const names = exportNames(job.design.name, settings, size?.pages ?? 1);

  /* ---------- the estimate ---------- */

  const [estimate, setEstimate] = useState<EstimateState>({ status: "working" });
  const [exporting, setExporting] = useState<ExportProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previewUrl = useRef<string | null>(null);
  const showPreview = useCallback((url: string | null) => {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = url;
  }, []);

  const blocked = !size || !!problem;
  useEffect(() => {
    if (blocked) return;
    setEstimate({ status: "working" });
    const abort = new AbortController();
    // A slider being dragged asks many times; only where it comes to rest is measured.
    const timer = window.setTimeout(() => {
      estimateExport(job, settings, abort.signal).then(
        (result) => {
          if (abort.signal.aborted) {
            if (result?.preview) URL.revokeObjectURL(result.preview);
            return;
          }
          if (!result) return setEstimate({ status: "failed", message: "Nothing is selected." });
          showPreview(result.preview);
          setEstimate({ status: "done", estimate: result });
        },
        (e) => {
          if (abort.signal.aborted || isAbort(e)) return;
          showPreview(null);
          setEstimate({ status: "failed", message: e instanceof ExportError ? e.message : "The size could not be worked out." });
        }
      );
    }, 250);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, [job, settings, blocked, showPreview]);

  const exportAbort = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      exportAbort.current?.abort();
      showPreview(null);
      clearSamples();
    },
    [showPreview]
  );

  /* ---------- export ---------- */

  const start = async () => {
    if (blocked || exporting) return;
    const abort = new AbortController();
    exportAbort.current = abort;
    setError(null);
    setExporting({ done: 0, total: 1 });
    try {
      const result = await runExport(job, settings, { signal: abort.signal, onProgress: setExporting });
      if (abort.signal.aborted) return;
      saveBlob(result.blob, result.filename);
      notify("info", `Exported ${result.filename} (${formatBytes(result.blob.size)}).`);
      onClose();
    } catch (e) {
      if (abort.signal.aborted || isAbort(e)) return;
      setError(e instanceof ExportError ? e.message : "The export failed. Try a lower resolution.");
      setExporting(null);
    }
  };

  // Esc, the backdrop and Cancel: stop an export that is running, otherwise close.
  // Kept the same function throughout, so the modal never re-takes the focus mid-typing.
  const live = useRef({ onClose, exporting: !!exporting });
  live.current = { onClose, exporting: !!exporting };
  const cancel = useCallback(() => {
    if (!live.current.exporting) return live.current.onClose();
    exportAbort.current?.abort();
    setExporting(null);
  }, []);

  /* ---------- what is shown ---------- */

  const done = estimate.status === "done" && !blocked ? estimate.estimate : null;
  const pixelWidth = done?.width ?? size?.width ?? 0;
  const pixelHeight = done?.height ?? size?.height ?? 0;
  const mmPerPx = 25.4 / dpi;
  const sheet = source === "sheet";
  const formats = FORMATS.filter((f) => f.value !== "webp" || supportsWebp());

  const selectionDetail =
    selected === "pixels"
      ? "The selected area, cut out along the selection's edge."
      : selected === "layers"
        ? `The ${plural(job.layerIds.length, "selected layer")} on ${job.layerIds.length === 1 ? "its" : "their"} own, trimmed to what ${job.layerIds.length === 1 ? "it draws" : "they draw"}.`
        : "Select an area or some layers first.";

  const sizeText = !size
    ? "Nothing is selected"
    : `${size.upTo && !done ? "up to " : ""}${pixelWidth} × ${pixelHeight} px`;
  const physicalText = size
    ? sheet
      ? `${round(size.widthMm, 1)} × ${round(size.heightMm, 1)} mm (${paper.label}) at ${round(dpi, 2)} DPI`
      : `${round(pixelWidth * mmPerPx, 1)} × ${round(pixelHeight * mmPerPx, 1)} mm at ${round(dpi, 2)} DPI`
    : "";
  const fileText =
    size && size.pages > 1
      ? format === "pdf"
        ? `One PDF of ${size.pages} pages`
        : `${size.pages} ${formats.find((f) => f.value === format)?.label ?? ""} files in one zip`
      : null;
  const estimateText = blocked
    ? "—"
    : estimate.status === "working"
      ? "Working it out…"
      : estimate.status === "failed"
        ? "—"
        : `${estimate.estimate.measured ? "≈" : "roughly"} ${formatBytes(estimate.estimate.bytes)}`;

  return (
    <Modal title="Export" onClose={cancel} width="52rem">
      <div className="flex gap-5">
        {/* ---------- Settings ---------- */}
        <fieldset disabled={!!exporting} className="flex w-[21rem] shrink-0 flex-col gap-4 border-0 p-0">
          <div role="radiogroup" aria-label="What to export" className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--text-dim)]">What to export</span>
            <SourceOption
              title="Flattened composite"
              detail="The whole label as it looks, every visible layer merged."
              checked={source === "composite"}
              onSelect={() => patch({ source: "composite" })}
            />
            <SourceOption
              title="Selection"
              detail={selectionDetail}
              checked={source === "selection"}
              disabled={!selected}
              onSelect={() => patch({ source: "selection" })}
            />
            <SourceOption
              title="Print sheet"
              detail={`The run of ${plural(run.length, "label")} laid out on paper, as it prints.`}
              checked={source === "sheet"}
              onSelect={() => patch({ source: "sheet" })}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Format"
              value={format}
              options={formats.map((f) => ({ label: f.label, value: f.value }))}
              onChange={(next) => patch({ format: next })}
            />
            {sheet && (
              <Select
                label="Paper"
                value={paper.id}
                options={PAPERS.map((p) => ({ label: p.label, value: p.id }))}
                onChange={(paperId) => patch({ paperId })}
              />
            )}
          </div>

          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-3">
              <NumberInput
                label="Resolution"
                suffix="DPI"
                value={round(dpi, 3)}
                min={MIN_DPI}
                max={MAX_DPI}
                allowMin
                step={1}
                onChange={(next) => patch({ dpi: next })}
              />
              <NumberInput
                label="Scale"
                suffix="%"
                value={round(dpiToScale(dpi), 3)}
                min={round(dpiToScale(MIN_DPI), 3)}
                max={dpiToScale(MAX_DPI)}
                allowMin
                step={5}
                onChange={(next) => patch({ dpi: round(scaleToDpi(next), 4) })}
              />
            </div>
            <div className="flex items-center gap-1.5" role="group" aria-label="Common resolutions">
              {DPI_PRESETS.map((preset) => (
                <Button
                  key={preset}
                  variant={dpi === preset ? "primary" : "default"}
                  title={preset === 96 ? "Screen size: 100 %" : preset === PRINT_DPI ? "Print resolution" : undefined}
                  onClick={() => patch({ dpi: preset })}
                >
                  {preset} DPI
                </Button>
              ))}
            </div>
            <p className="text-[11px] leading-snug text-[var(--text-faint)]">
              Resolution and scale are the same setting: 100 % is the label at screen size, 96 DPI.
              {sheet && dpi < 150 && (
                <strong className="font-medium text-[var(--danger)]"> Under 150 DPI a printed sheet looks soft; 300 is usual.</strong>
              )}
            </p>
          </div>

          {isLossy(format) && (
            <div className="flex flex-col gap-1">
              <Slider label="Quality" value={quality} min={1} max={100} step={1} resetTo={90} onChange={(next) => patch({ quality: next })} />
              {format === "pdf" && (
                <p className="text-[11px] leading-snug text-[var(--text-faint)]">Each page of the PDF is stored as a JPEG of this quality.</p>
              )}
            </div>
          )}
          {hasAlpha(format) ? (
            <Toggle label="Keep transparency" checked={transparent} onChange={(next) => patch({ transparent: next })} />
          ) : (
            <p className="text-[11px] leading-snug text-[var(--text-faint)]">
              {format === "pdf" ? "PDF pages have" : "JPEG has"} no transparency: transparent areas come out white.
            </p>
          )}
        </fieldset>

        {/* ---------- Preview and size ---------- */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div
            className="flex h-[19rem] items-center justify-center overflow-hidden rounded-[var(--radius)] border border-[var(--border)] p-3"
            style={CHECKER}
          >
            {done?.preview ? (
              <img
                src={done.preview}
                alt="Preview of the export"
                className="max-h-full max-w-full object-contain shadow-md"
                style={{ opacity: estimate.status === "working" ? 0.6 : 1 }}
              />
            ) : (
              <span className="rounded bg-white/80 px-2 py-1 text-[11px] text-neutral-600">
                {blocked ? "Nothing to preview" : estimate.status === "working" ? "Drawing the preview…" : "No preview"}
              </span>
            )}
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[11px]">
            <dt className="text-[var(--text-faint)]">Size</dt>
            <dd className="text-[var(--text)]">
              <span data-testid="export-pixels" className="font-semibold tabular-nums">
                {sizeText}
              </span>
              {physicalText && <span className="text-[var(--text-dim)]"> · {physicalText}</span>}
            </dd>
            {sheet && (
              <>
                <dt className="text-[var(--text-faint)]">Sheet</dt>
                <dd className="text-[var(--text-dim)]" data-testid="export-sheet">
                  {plural(run.length, "label")} · {plan.columns} × {plan.rows} per page with the {PAGE_MARGIN} mm print
                  margin · {plural(plan.pages, "page")}
                </dd>
              </>
            )}
            <dt className="text-[var(--text-faint)]">File</dt>
            <dd className="text-[var(--text-dim)]" data-testid="export-file">
              {names.file}
              {fileText && ` · ${fileText}`}
            </dd>
            <dt className="text-[var(--text-faint)]">Estimated size</dt>
            <dd className="font-semibold tabular-nums text-[var(--text)]" data-testid="export-estimate" aria-live="polite">
              {estimateText}
            </dd>
          </dl>

          {(problem || error || (!blocked && estimate.status === "failed")) && (
            <p role="alert" className="text-[11px] font-medium leading-snug text-[var(--danger)]">
              {problem ?? error ?? (estimate.status === "failed" ? estimate.message : "")}
            </p>
          )}
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        {exporting && (
          <span className="mr-auto text-[11px] text-[var(--text-dim)]" role="status">
            {exporting.total > 1 ? `Drawing label ${Math.min(exporting.done + 1, exporting.total)} of ${exporting.total}…` : "Drawing…"}
          </span>
        )}
        <Button onClick={cancel}>Cancel</Button>
        <Button variant="primary" disabled={blocked || !!exporting || (estimate.status === "failed" && !problem)} onClick={() => void start()}>
          {exporting ? "Exporting…" : "Export"}
        </Button>
      </div>
    </Modal>
  );
};

export default ExportDialog;
