import { useMemo, useRef, useState } from "react";
import type { DragEvent } from "react";
import type { LabelDesign, PrintData, PrintSettings } from "../types";
import { Modal } from "./Dialogs";
import { Button, Select, Toggle } from "./controls";
import Label from "./Label";
import { readCsvFile } from "../lib/csv";
import {
  PAGE_MARGIN,
  PAPERS,
  applyRow,
  buildPrintData,
  dataLayers,
  guessMapping,
  sheetLayout,
  toTable,
} from "../lib/printData";
import { MAX_COUNT } from "../lib/storage";
import { PX_PER_MM } from "../lib/units";

/** The preview sheet is scaled to fit a box this size, in px. */
const PREVIEW_BOX = { width: 560, height: 520 };
const NONE = -1;

interface Source {
  fileName: string;
  /** Every row of the file, the first included. */
  raw: string[][];
  /** The file had more rows than a run can print. */
  truncated: boolean;
}

/** The rows a run already uses, as a file would give them (names in the first row). */
const sourceOf = (data: PrintData): Source => ({
  fileName: data.fileName,
  raw: [data.columns, ...data.rows],
  truncated: false,
});

/**
 * File ▸ Labels from CSV… — load a spreadsheet saved as CSV, point its
 * columns at text layers, and see the sheets it fills before anything is
 * kept. Nothing about the run changes until "Use these rows".
 *
 * Only the sheet on show is drawn, so the preview costs the same for thirty
 * rows as for three thousand.
 */
const DataMergeDialog = ({
  design,
  print,
  onApply,
  onClose,
}: {
  design: LabelDesign;
  print: PrintSettings;
  onApply: (data: PrintData) => void;
  onClose: () => void;
}) => {
  const layers = useMemo(() => dataLayers(design), [design]);
  const current = print.data?.designId === design.id ? print.data : undefined;

  const [source, setSource] = useState<Source | null>(() => (current ? sourceOf(current) : null));
  const [hasHeader, setHasHeader] = useState(true);
  const [mapping, setMapping] = useState<Record<string, number>>(() => current?.mapping ?? {});
  const [paperId, setPaperId] = useState(PAPERS[0].id);
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  /** The newest file asked for: a slower, older read never overwrites it. */
  const request = useRef(0);

  const table = useMemo(() => (source ? toTable(source.raw, hasHeader) : null), [source, hasHeader]);
  const rowCount = table?.rows.length ?? 0;
  const width = table?.columns.length ?? 0;
  /** The columns some layer shows. */
  const usedColumns = useMemo(
    () => [...new Set(layers.map((l) => mapping[l.id] ?? NONE).filter((c) => c >= 0 && c < width))],
    [layers, mapping, width]
  );
  const mappedCount = layers.filter((l) => usedColumns.includes(mapping[l.id] ?? NONE)).length;

  const load = async (file: File | undefined) => {
    if (!file) return;
    const id = (request.current += 1);
    setReading(true);
    setError(null);
    try {
      // One more than fits, so a longer file is noticed (the first row may be names).
      const raw = await readCsvFile(file, MAX_COUNT + 2);
      if (id !== request.current) return;
      const truncated = raw.length > MAX_COUNT + 1;
      const next: Source = { fileName: file.name, raw: truncated ? raw.slice(0, MAX_COUNT + 1) : raw, truncated };
      setSource(next);
      setHasHeader(true);
      setMapping(guessMapping(layers, toTable(next.raw, true).columns));
      setPage(0);
    } catch (e) {
      if (id === request.current) setError(e instanceof Error ? e.message : "That file could not be read.");
    } finally {
      if (id === request.current) setReading(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void load(e.dataTransfer.files[0]);
  };

  const paper = PAPERS.find((p) => p.id === paperId) ?? PAPERS[0];
  const layout = sheetLayout(design, print.gap, paper);
  const pages = Math.max(1, Math.ceil(rowCount / layout.perPage));
  const shownPage = Math.min(page, pages - 1);
  const first = shownPage * layout.perPage;
  const scale = Math.min(
    PREVIEW_BOX.width / (paper.width * PX_PER_MM),
    PREVIEW_BOX.height / (paper.height * PX_PER_MM)
  );

  // Only this sheet's labels: the rest are never built.
  const pageLabels = useMemo(
    () =>
      (table?.rows.slice(first, first + layout.perPage) ?? []).map((row, i) => ({
        index: first + i,
        design: applyRow(design, mapping, row),
      })),
    [table, first, layout.perPage, design, mapping]
  );

  const emptyCells = useMemo(() => {
    let n = 0;
    for (const row of table?.rows ?? []) for (const c of usedColumns) if (!row[c]) n += 1;
    return n;
  }, [table, usedColumns]);

  const columnOptions = [
    { label: "— Keep the layer's own text —", value: NONE },
    ...(table?.columns ?? []).map((name, i) => ({ label: name, value: i })),
  ];

  const canApply = !!table && rowCount > 0 && mappedCount > 0;
  const apply = () => {
    if (!table || !source || !canApply) return;
    onApply(buildPrintData(design, source.fileName, table, mapping));
    onClose();
  };

  return (
    <Modal title="Labels from CSV" onClose={onClose} width="62rem">
      <div
        className="flex gap-5"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {/* ---------- File and columns ---------- */}
        <div className="flex w-[19rem] shrink-0 flex-col gap-4">
          <div
            className={`flex flex-col items-center gap-2 rounded-[var(--radius)] border border-dashed px-3 py-4 text-center ${
              dragging ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border-strong)] bg-[var(--surface-2)]"
            }`}
          >
            {source ? (
              <p className="text-[12px] font-medium text-[var(--text)]" data-testid="csv-summary">
                {source.fileName} · {rowCount} row{rowCount === 1 ? "" : "s"}
              </p>
            ) : (
              <p className="text-[11px] leading-snug text-[var(--text-dim)]">
                Drop a CSV file here — a spreadsheet saved as CSV, one row per label.
              </p>
            )}
            <Button onClick={() => fileInput.current?.click()} disabled={reading}>
              {reading ? "Reading…" : source ? "Choose another file…" : "Choose a CSV file…"}
            </Button>
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
              aria-label="CSV file"
              className="hidden"
              onChange={(e) => {
                void load(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
          {error && (
            <p role="alert" className="text-[11px] font-medium leading-snug text-[var(--danger)]">
              {error}
            </p>
          )}
          {source?.truncated && (
            <p className="text-[11px] leading-snug text-[var(--text-dim)]">
              That file has more rows than one run prints: only the first {MAX_COUNT} are used.
            </p>
          )}

          {table && (
            <>
              <Toggle
                label="First row is column names"
                checked={hasHeader}
                onChange={(next) => {
                  setHasHeader(next);
                  setPage(0);
                }}
              />
              <div className="flex flex-col gap-3">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">
                  Layers filled from the file
                </h3>
                {layers.length === 0 ? (
                  <p className="text-[11px] leading-snug text-[var(--text-dim)]">
                    This design has no text layers. Add one for each column you want on the label, then come back.
                  </p>
                ) : (
                  layers.map((layer) => (
                    <Select
                      key={layer.id}
                      label={layer.type === "number" ? `${layer.name} (serial number)` : layer.name}
                      value={Math.min(mapping[layer.id] ?? NONE, table.columns.length - 1)}
                      options={columnOptions}
                      onChange={(column) => setMapping((prev) => ({ ...prev, [layer.id]: column }))}
                    />
                  ))
                )}
                {layers.some((l) => l.type === "number") && (
                  <p className="text-[11px] leading-snug text-[var(--text-faint)]">
                    A serial number with no column keeps counting, one per row, from “Start at”.
                  </p>
                )}
              </div>
            </>
          )}
        </div>

        {/* ---------- The filled sheet ---------- */}
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="flex items-end justify-between gap-3">
            <div className="w-44">
              <Select
                label="Preview on"
                value={paperId}
                options={PAPERS.map((p) => ({ label: p.label, value: p.id }))}
                onChange={(id) => {
                  setPaperId(id);
                  setPage(0);
                }}
              />
            </div>
            <div className="flex items-center gap-2">
              <Button disabled={shownPage === 0} onClick={() => setPage(shownPage - 1)}>
                ‹ Previous
              </Button>
              <span className="min-w-[9rem] text-center text-[11px] text-[var(--text-dim)]" aria-live="polite">
                {rowCount > 0
                  ? `Sheet ${shownPage + 1} of ${pages} · rows ${first + 1}–${Math.min(first + layout.perPage, rowCount)}`
                  : "No rows yet"}
              </span>
              <Button disabled={shownPage >= pages - 1} onClick={() => setPage(shownPage + 1)}>
                Next ›
              </Button>
            </div>
          </div>

          <div
            className="flex items-center justify-center rounded-[var(--radius)] bg-[var(--surface-3)] p-4"
            style={{ minHeight: PREVIEW_BOX.height + 32 }}
          >
            {/* The page at its real size, shrunk to fit: labels flow exactly as the print sheet lays them out. */}
            <div
              className="relative shrink-0 overflow-hidden bg-white shadow-lg"
              style={{ width: paper.width * PX_PER_MM * scale, height: paper.height * PX_PER_MM * scale }}
            >
              <div
                data-testid="sheet-preview"
                style={{
                  width: `${paper.width}mm`,
                  height: `${paper.height}mm`,
                  padding: `${PAGE_MARGIN}mm`,
                  boxSizing: "border-box",
                  display: "flex",
                  flexWrap: "wrap",
                  alignItems: "flex-start",
                  alignContent: "flex-start",
                  gap: `${print.gap}mm`,
                  transform: `scale(${scale})`,
                  transformOrigin: "top left",
                }}
              >
                {pageLabels.map(({ index, design: filled }) => (
                  <Label key={index} design={filled} number={print.startNumber + index} hidePlaceholders />
                ))}
              </div>
            </div>
          </div>

          <p className="text-[11px] leading-snug text-[var(--text-faint)]">
            {layout.columns} × {layout.rows} labels per {paper.label} sheet with the {PAGE_MARGIN} mm print margin. The
            paper itself is chosen in the browser's print dialog.
            {emptyCells > 0 && (
              <strong className="font-medium text-[var(--text-dim)]">
                {" "}
                {emptyCells} cell{emptyCells === 1 ? " is" : "s are"} empty in the columns in use — those labels print
                that layer blank.
              </strong>
            )}
          </p>
        </div>
      </div>

      <div className="mt-4 flex items-center justify-end gap-2">
        {table && layers.length > 0 && mappedCount === 0 && (
          <span className="mr-auto text-[11px] text-[var(--text-dim)]">Point at least one column at a layer.</span>
        )}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!canApply} onClick={apply}>
          {canApply ? `Use these ${rowCount} row${rowCount === 1 ? "" : "s"}` : "Use these rows"}
        </Button>
      </div>
    </Modal>
  );
};

export default DataMergeDialog;
