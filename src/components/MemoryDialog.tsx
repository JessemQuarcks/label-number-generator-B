import { useState } from "react";
import type { ReactNode } from "react";
import type { MemoryReport, MemoryTab } from "../lib/memory";
import { editorBytes, formatBytes, formatDelta, serverBytes } from "../lib/memory";
import type { Tip, TipAction } from "../lib/memoryTips";
import type { DiskView, ScratchApi } from "../lib/scratch/useScratch";
import type { ScratchPrefs } from "../lib/workspace";
import { MAX_SCRATCH_DISKS } from "../lib/workspace";
import { Modal } from "./Dialogs";
import { Button, IconButton, NumberInput, SegmentedControl, TextInput } from "./controls";
import { Icon } from "./icons";

const time = (at: number) => new Date(at).toLocaleTimeString();

/* -------------------------------------------------------------------- usage */

interface Line {
  label: string;
  value: number | null;
  previous?: number | null;
  /** Shown instead of a number when there is none. */
  missing?: string;
  note?: string;
  estimate?: boolean;
}

/** The change since the last check: red when it is worse — more used, or (`moreIsBetter`) less free. */
const Delta = ({
  now,
  before,
  moreIsBetter = false,
}: {
  now: number | null;
  before: number | null | undefined;
  moreIsBetter?: boolean;
}) => {
  if (now == null || before == null) return <span className="text-[var(--text-faint)]">—</span>;
  const d = now - before;
  const text = formatDelta(d);
  const worse = moreIsBetter ? d < 0 : d > 0;
  const tone = Math.abs(d) < 1024 ? "text-[var(--text-faint)]" : worse ? "text-[var(--danger)]" : "text-[var(--ok)]";
  return <span className={tone}>{text}</span>;
};

const Table = ({ title, lines, showDelta }: { title: string; lines: Line[]; showDelta: boolean }) => (
  <section aria-label={title} className="flex flex-col gap-1">
    <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{title}</h3>
    <table className="w-full text-[11.5px]">
      <tbody>
        {lines.map((l) => (
          <tr key={l.label} className="border-b border-[var(--border)] last:border-b-0">
            <th scope="row" className="py-1.5 pr-2 text-left font-normal text-[var(--text-dim)]">
              {l.label}
              {l.note && <span className="block text-[10px] text-[var(--text-faint)]">{l.note}</span>}
            </th>
            <td className="whitespace-nowrap py-1.5 text-right tabular-nums text-[var(--text)]">
              {l.value == null ? (
                <span className="text-[var(--text-faint)]">{l.missing ?? "—"}</span>
              ) : (
                `${l.estimate ? "≈ " : ""}${formatBytes(l.value)}`
              )}
            </td>
            {showDelta && (
              <td className="w-24 whitespace-nowrap py-1.5 pl-3 text-right text-[10.5px] tabular-nums">
                {l.value == null ? null : <Delta now={l.value} before={l.previous} />}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);

const Big = ({
  label,
  value,
  before,
  note,
  moreIsBetter,
}: {
  label: string;
  value: number | null;
  before: number | null | undefined;
  note: string;
  moreIsBetter?: boolean;
}) => (
  <div className="flex flex-1 flex-col gap-0.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
    <span className="text-[10.5px] text-[var(--text-faint)]">{label}</span>
    <span className="text-[17px] font-semibold tabular-nums text-[var(--text)]">{value == null ? "—" : formatBytes(value)}</span>
    <span className="text-[10px] text-[var(--text-faint)]">
      {before !== undefined && value != null ? <Delta now={value} before={before} moreIsBetter={moreIsBetter} /> : note}
    </span>
  </div>
);

const Usage = ({ report, previous }: { report: MemoryReport; previous: MemoryReport | null }) => {
  const p = previous;
  const editor = editorBytes(report);
  const server = serverBytes(report);
  const h = report.history;
  const sys = report.server?.system ?? null;
  const gpu = report.server?.gpu ?? null;
  const models = report.server?.loadedModels ?? [];
  const showDelta = !!p;

  const editorLines: Line[] = [
    {
      label: "Browser memory for this page",
      value: report.heap?.used ?? null,
      previous: p?.heap?.used,
      missing: "not reported",
      note: report.heap
        ? `JavaScript heap, approximate; this browser allows up to ${formatBytes(report.heap.limit)}`
        : "Only Chrome, Edge and other Chromium browsers report this",
    },
    {
      label: "Pictures on screen",
      value: report.designs.activeDecoded,
      previous: p?.designs.activeDecoded,
      estimate: true,
      note: "Decoded pixels of the design you are editing",
    },
    {
      label: `All projects (${report.designs.count})`,
      value: report.designs.chars,
      previous: p?.designs.chars,
      note: "Every project is in memory, open in a tab or not",
    },
    {
      label: "Undo history in memory",
      value: h.inMemoryChars,
      previous: p?.history.inMemoryChars,
      note: `${h.undo} undo / ${h.redo} redo steps — images only the history still uses`,
    },
    {
      label: "Undo history on scratch disks",
      value: h.pagedChars,
      previous: p?.history.pagedChars,
      note: `${h.pagedSteps} step${h.pagedSteps === 1 ? "" : "s"} moved out of memory`,
    },
    {
      label: "Unused AI results",
      value: report.alternatives.chars,
      previous: p?.alternatives.chars,
      note: `${report.alternatives.images} alternative${report.alternatives.images === 1 ? "" : "s"} kept for flipping`,
    },
    {
      label: "Saved in browser storage",
      value: report.saved.bytes,
      previous: p?.saved.bytes,
      note: report.saved.failed ? "⚠ Storage is full — the last save failed" : "Projects, presets and workspace",
    },
  ];

  const serverLines: Line[] = report.server
    ? [
        { label: "AI server process", value: server, previous: p ? serverBytes(p) : undefined, missing: "not reported", note: `Running on ${report.server.device}` },
        {
          label: `Models loaded (${models.length})`,
          value: null,
          missing: models.length ? models.map((m) => m.name).join(", ") : "none",
          note: models.length ? "Kept in memory until unloaded or replaced" : undefined,
        },
        ...(gpu
          ? [{ label: "Graphics memory in use", value: gpu.reserved, previous: p?.server?.gpu?.reserved, note: `${gpu.device}: ${formatBytes(gpu.free)} free of ${formatBytes(gpu.total)}` }]
          : []),
      ]
    : [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <Big
          label="Label Studio (this tab)"
          value={editor.bytes}
          before={p ? editorBytes(p).bytes : undefined}
          note={editor.source === "heap" ? "Browser heap + pictures on screen" : "Estimated from your projects"}
        />
        <Big
          label="AI server"
          value={server}
          before={p ? serverBytes(p) : undefined}
          note={report.server ? "Server process" : "Not running"}
        />
        <Big
          label="Free on this computer"
          value={sys?.available ?? null}
          before={p ? p.server?.system?.available ?? null : undefined}
          note={sys ? `of ${formatBytes(sys.total)}` : "Reported by the AI server"}
          moreIsBetter
        />
      </div>
      <Table title="In the editor" lines={editorLines} showDelta={showDelta} />
      {report.server ? (
        <Table title="AI server" lines={serverLines} showDelta={showDelta} />
      ) : (
        <p className="text-[11px] text-[var(--text-faint)]">
          The AI server is not running, so there are no figures for it or for this computer's memory. Start it with{" "}
          <code>python -m label_ai</code> (see the Generative AI panel).
        </p>
      )}
    </div>
  );
};

/* ------------------------------------------------------------------ scratch */

const Bar = ({ total, free }: { total: number | null; free: number | null }) => {
  if (!total || free == null) return null;
  const used = Math.min(1, Math.max(0, (total - free) / total));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]" aria-hidden="true">
      <div
        className={`h-full ${used > 0.9 ? "bg-[var(--danger)]" : "bg-[var(--accent)]"}`}
        style={{ width: `${Math.round(used * 100)}%` }}
      />
    </div>
  );
};

const DiskRow = ({
  disk,
  first,
  last,
  onToggle,
  onMove,
  onRemove,
}: {
  disk: DiskView;
  first: boolean;
  last: boolean;
  onToggle: () => void;
  onMove: (by: -1 | 1) => void;
  onRemove: (() => void) | null;
}) => {
  const canToggle = disk.enabled || disk.available;
  return (
    <li className="flex items-start gap-2 border-b border-[var(--border)] px-2.5 py-2 last:border-b-0">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={disk.enabled}
        disabled={!canToggle}
        onChange={onToggle}
        aria-label={`Use ${disk.label} as a scratch disk`}
      />
      <span className="w-4 pt-px text-right text-[10.5px] tabular-nums text-[var(--text-faint)]">
        {disk.order != null ? disk.order + 1 : ""}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-[11.5px] text-[var(--text)]" title={disk.path ?? undefined}>
            {disk.label}
          </span>
          {disk.full && (
            <span className="rounded-[4px] bg-[var(--danger-soft)] px-1 text-[9.5px] font-semibold uppercase text-[var(--danger)]">
              Full
            </span>
          )}
        </span>
        {disk.path && disk.path !== disk.label && (
          <span className="truncate text-[10px] text-[var(--text-faint)]" title={disk.path}>
            {disk.path}
          </span>
        )}
        <Bar total={disk.total} free={disk.free} />
        <span className="text-[10px] text-[var(--text-faint)]">
          {disk.reason ??
            [
              disk.free != null && disk.total != null ? `${formatBytes(disk.free)} free of ${formatBytes(disk.total)}` : "Free space unknown",
              disk.used ? `undo history here: ${formatBytes(disk.used)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
        </span>
      </span>
      {disk.enabled && (
        <>
          <IconButton title={`Fill ${disk.label} earlier`} disabled={first} onClick={() => onMove(-1)}>
            <Icon name="up" size={12} />
          </IconButton>
          <IconButton title={`Fill ${disk.label} later`} disabled={last} onClick={() => onMove(1)}>
            <Icon name="down" size={12} />
          </IconButton>
        </>
      )}
      {onRemove && (
        <IconButton title={`Remove ${disk.label} from the list`} danger onClick={onRemove}>
          <Icon name="trash" size={12} />
        </IconButton>
      )}
    </li>
  );
};

const Scratch = ({
  scratch,
  prefs,
  onPrefs,
  aiOnline,
}: {
  scratch: ScratchApi;
  prefs: ScratchPrefs;
  onPrefs: (next: ScratchPrefs) => void;
  aiOnline: boolean;
}) => {
  const [folder, setFolder] = useState("");
  const [folderError, setFolderError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const enabled = prefs.disks;

  const toggle = (id: string) =>
    onPrefs({ ...prefs, disks: enabled.includes(id) ? enabled.filter((d) => d !== id) : [...enabled, id] });
  const move = (id: string, by: -1 | 1) => {
    const i = enabled.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= enabled.length) return;
    const next = [...enabled];
    [next[i], next[j]] = [next[j], next[i]];
    onPrefs({ ...prefs, disks: next });
  };
  const removeCustom = (id: string) =>
    onPrefs({ ...prefs, disks: enabled.filter((d) => d !== id), custom: prefs.custom.filter((c) => c !== id) });

  const addFolder = async () => {
    const path = folder.trim();
    if (!path) return;
    if (prefs.custom.includes(path) || scratch.views.some((v) => v.path === path)) {
      setFolderError("That folder is already in the list.");
      return;
    }
    setAdding(true);
    const problem = await scratch.checkFolder(path);
    setAdding(false);
    if (problem) {
      setFolderError(problem);
      return;
    }
    setFolder("");
    setFolderError(null);
    onPrefs({ ...prefs, custom: [...prefs.custom, path], disks: [...enabled, path] });
  };

  const onDisks = scratch.views.filter((v) => v.enabled);
  const allFull = onDisks.length > 0 && onDisks.every((v) => v.full);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[11px] leading-relaxed text-[var(--text-dim)]">
        Apart from {prefs.keepRecent === 1 ? "the most recent undo step" : `the ${prefs.keepRecent} most recent undo steps`},
        the undo history moves its images out of memory onto the scratch disks you switch on, and reads them back when
        you undo that far. Disks fill up in the order shown; when one is full, the
        next one takes over. Switch a full disk off, or reorder, at any time — what is already on it stays readable.
      </p>
      {scratch.syncError && (
        <p role="alert" className="rounded-[var(--radius)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
          {scratch.syncError}
        </p>
      )}
      {enabled.length === 0 && (
        <p className="rounded-[var(--radius)] bg-[var(--surface-2)] px-2.5 py-1.5 text-[11px] text-[var(--text-dim)]">
          No scratch disk is on: the whole undo history stays in memory.
        </p>
      )}
      {allFull && (
        <p role="alert" className="rounded-[var(--radius)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
          Every scratch disk that is on is full. Switch on another one, or free up space and press Refresh.
        </p>
      )}
      <ul aria-label="Scratch disks" className="flex flex-col rounded-[var(--radius)] border border-[var(--border)]">
        {scratch.views.map((disk) => (
          <DiskRow
            key={disk.id}
            disk={disk}
            first={disk.order === 0}
            last={disk.order === enabled.length - 1}
            onToggle={() => toggle(disk.id)}
            onMove={(by) => move(disk.id, by)}
            onRemove={disk.custom ? () => removeCustom(disk.id) : null}
          />
        ))}
      </ul>
      {!aiOnline && (
        <p className="text-[10.5px] text-[var(--text-faint)]">
          Only browser storage is available right now. Start the AI server (<code>python -m label_ai</code>) to see and
          use every drive on this computer.
        </p>
      )}
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <TextInput
            label="Add a folder"
            value={folder}
            placeholder={aiOnline ? "Full path, e.g. /mnt/d/scratch or D:\\scratch" : "Needs the AI server"}
            onChange={(v) => {
              setFolder(v);
              setFolderError(null);
            }}
          />
        </div>
        <Button
          onClick={() => void addFolder()}
          disabled={!aiOnline || !folder.trim() || adding || prefs.custom.length >= MAX_SCRATCH_DISKS}
        >
          {adding ? "Checking…" : "Add"}
        </Button>
      </div>
      {folderError && (
        <p role="alert" className="text-[10.5px] text-[var(--danger)]">
          {folderError}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <NumberInput
          label="Keep free on each disk"
          suffix="GB"
          value={prefs.reserveGb}
          min={0}
          allowMin
          max={1000}
          step={0.5}
          noScrub
          hint="A disk with less free space than this counts as full."
          onChange={(reserveGb) => onPrefs({ ...prefs, reserveGb })}
        />
        <NumberInput
          label="Undo steps kept in memory"
          value={prefs.keepRecent}
          min={1}
          allowMin
          max={100}
          step={1}
          integer
          noScrub
          hint="The most recent steps undo instantly."
          onChange={(keepRecent) => onPrefs({ ...prefs, keepRecent })}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] text-[var(--text-faint)]">
          Scratch files are deleted when you close the editor (browser storage) or stop the AI server (other drives).
        </span>
        <Button onClick={scratch.refresh} disabled={scratch.busy} title="Re-read free space on every disk">
          Refresh
        </Button>
      </div>
    </div>
  );
};

/* --------------------------------------------------------------------- tips */

const TipList = ({ title, tips, onAction }: { title: string; tips: Tip[]; onAction: (kind: TipAction) => void }) => (
  <section aria-label={title} className="flex flex-col gap-1.5">
    <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{title}</h3>
    <ul className="flex flex-col gap-1.5">
      {tips.map((tip) => (
        <li
          key={tip.id}
          className={`flex flex-col gap-1 rounded-[var(--radius)] border px-3 py-2 ${
            tip.tone === "warn" ? "border-[var(--danger)] bg-[var(--danger-soft)]" : "border-[var(--border)] bg-[var(--surface-2)]"
          }`}
        >
          <span className="text-[11.5px] font-medium text-[var(--text)]">{tip.title}</span>
          <span className="text-[11px] leading-relaxed text-[var(--text-dim)]">{tip.detail}</span>
          {tip.action && (
            <span>
              <Button onClick={() => onAction(tip.action!.kind)}>{tip.action.label}</Button>
            </span>
          )}
        </li>
      ))}
    </ul>
  </section>
);

/* ------------------------------------------------------------------- dialog */

/**
 * Memory & scratch disks: what the editor and the AI server use right now
 * (measured on opening and on Refresh, with the change since the check
 * before), where old undo steps go, and how to use less.
 */
const MemoryDialog = ({
  tab,
  onTab,
  report,
  previous,
  measuring,
  onRefresh,
  scratch,
  prefs,
  onPrefs,
  aiOnline,
  tips,
  onAction,
  onClose,
}: {
  tab: MemoryTab;
  onTab: (tab: MemoryTab) => void;
  report: MemoryReport | null;
  previous: MemoryReport | null;
  measuring: boolean;
  onRefresh: () => void;
  scratch: ScratchApi;
  prefs: ScratchPrefs;
  onPrefs: (next: ScratchPrefs) => void;
  aiOnline: boolean;
  tips: Tip[];
  onAction: (kind: TipAction) => void;
  onClose: () => void;
}) => {
  let body: ReactNode;
  if (tab === "scratch") {
    body = <Scratch scratch={scratch} prefs={prefs} onPrefs={onPrefs} aiOnline={aiOnline} />;
  } else if (!report) {
    body = <p className="py-6 text-center text-[11px] text-[var(--text-faint)]">Measuring…</p>;
  } else if (tab === "usage") {
    body = <Usage report={report} previous={previous} />;
  } else {
    body = (
      <div className="flex flex-col gap-4">
        <TipList title="In Label Studio" tips={tips.filter((t) => t.scope === "app")} onAction={onAction} />
        <TipList title="On your computer" tips={tips.filter((t) => t.scope === "computer")} onAction={onAction} />
      </div>
    );
  }

  return (
    <Modal title="Memory & scratch disks" onClose={onClose} width="40rem">
      <div className="flex max-h-[75vh] flex-col gap-3">
        <div className="flex items-end justify-between gap-3">
          <div className="w-72">
            <SegmentedControl<MemoryTab>
              label="Show"
              value={tab}
              options={[
                { label: "Usage", value: "usage" },
                { label: "Scratch disks", value: "scratch" },
                { label: "Tips", value: "tips", title: "Recommended ways to use less memory" },
              ]}
              onChange={onTab}
            />
          </div>
          {tab !== "scratch" && (
            <div className="flex items-center gap-2">
              <span className="text-right text-[10px] leading-tight text-[var(--text-faint)]" aria-live="polite">
                {report ? `Checked at ${time(report.at)}` : ""}
                {previous && (
                  <>
                    <br />
                    changes since {time(previous.at)}
                  </>
                )}
              </span>
              <Button onClick={onRefresh} disabled={measuring} title="Measure again now">
                {measuring ? "Measuring…" : "Refresh"}
              </Button>
            </div>
          )}
        </div>
        <div className="min-h-0 overflow-y-auto">{body}</div>
      </div>
    </Modal>
  );
};

export default MemoryDialog;
