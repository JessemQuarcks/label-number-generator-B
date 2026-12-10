import { Icon } from "./icons";

const button =
  "inline-flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[6px] px-2 text-[11px] font-medium text-[var(--text-dim)] transition-colors hover:bg-[var(--surface-3)] hover:text-[var(--text)]";
const check = "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[6px] px-2 text-[11px] text-[var(--text)] hover:bg-[var(--surface-3)]";

/**
 * Shown over the canvas while a linked layer is selected: which of the
 * link's layers this is, stepping to the same layer on the next or previous
 * design, and whether an edit here reaches the others.
 */
const LinkedLayerBar = ({
  index,
  total,
  designName,
  sync,
  geometry,
  onStep,
  onSync,
  onGeometry,
  onUnlink,
}: {
  /** This layer's place among the link's layers, from 0. */
  index: number;
  total: number;
  /** The design this layer is on. */
  designName: string;
  sync: boolean;
  geometry: boolean;
  onStep: (direction: 1 | -1) => void;
  onSync: (on: boolean) => void;
  onGeometry: (on: boolean) => void;
  onUnlink: () => void;
}) => (
  <div
    role="toolbar"
    aria-label="Linked layer"
    className="pointer-events-auto absolute left-1/2 top-3 z-30 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-[10px] border border-[var(--border)] bg-[var(--surface)] p-1 shadow-2xl"
  >
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-[11px] font-medium text-[var(--text)]" title={`On “${designName}”`}>
      <span className="text-[var(--accent)]">
        <Icon name="link" size={12} />
      </span>
      Linked · {index + 1} of {total}
    </span>
    <button type="button" className={button} aria-label="Previous linked layer" title="The same layer on the previous design" onClick={() => onStep(-1)}>
      <span className="rotate-180">
        <Icon name="chevron" size={11} />
      </span>
    </button>
    <button type="button" className={button} aria-label="Next linked layer" title="The same layer on the next design" onClick={() => onStep(1)}>
      <Icon name="chevron" size={11} />
    </button>
    <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border)]" />
    <label className={check} title={sync ? "An edit to this layer is made to its linked layers too. Untick to change this one on its own." : "Edits stay on this layer. Tick to carry them to its linked layers."}>
      <input type="checkbox" checked={sync} onChange={(e) => onSync(e.target.checked)} />
      Sync edits
    </label>
    <label className={`${check} ${sync ? "" : "opacity-50"}`} title="Whether moving, resizing and rotating are carried too. They move by the same amount, not to the same place.">
      <input type="checkbox" checked={geometry} disabled={!sync} onChange={(e) => onGeometry(e.target.checked)} />
      Position &amp; size
    </label>
    <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[var(--border)]" />
    <button type="button" className={button} title="Take this layer out of the link; the others stay linked" onClick={onUnlink}>
      Unlink
    </button>
  </div>
);

export default LinkedLayerBar;
