/**
 * Recording an action: following the undo history while the user works.
 *
 * Every undo step made while recording becomes an item, with the document
 * before and after it and the layers selected when it began. Undoing while
 * recording takes the undone steps out (redoing puts them back), so the
 * action ends up with what the document ended up with. Commands — a filter,
 * a fill, Select All… — say what they are as they run (`asCommand`), and
 * replace what their step would otherwise be worked out from. Choosing
 * layers is recorded too, by name, since what an action works on depends on
 * it.
 *
 * Nothing here touches React: useDesigns feeds it, and `toSteps` turns what
 * it holds into an action's steps.
 */
import type { LabelDesign } from "../../types";
import type { StoredSelection } from "../selection/pack";
import { captureOps } from "./capture";
import type { ActionCommand, ActionStep, StepOp } from "./model";
import { describeCommand, isUnsupported, newActionId } from "./model";

export interface RecordedDoc {
  designs: LabelDesign[];
  selections: Record<string, StoredSelection | null>;
}

export type RecItem =
  | {
      kind: "edit";
      entryId: number;
      label: string;
      designId: string | null;
      before: RecordedDoc;
      after: RecordedDoc;
      /** Layers and groups selected when the step began. */
      selectedIds: string[];
      commands: ActionCommand[];
    }
  | { kind: "select"; designId: string; all: boolean; layers: string[]; groups: string[] };

export class Recorder {
  private live = false;
  private list: RecItem[] = [];
  /** Items taken out by undo, for redo to put back. */
  private undone: RecItem[] = [];
  private depth = 0;
  private recordSeq = 0;
  private lastEntryId: number | null = null;
  /** Changes whenever what is recorded does, for whoever shows it. */
  version = 0;

  get active() {
    return this.live;
  }
  get items(): readonly RecItem[] {
    return this.list;
  }

  start() {
    this.live = true;
    this.list = [];
    this.undone = [];
    this.depth = 0;
    this.version++;
  }

  /** Stop, and hand over what was recorded. */
  stop(): RecItem[] {
    const out = this.list;
    this.live = false;
    this.list = [];
    this.undone = [];
    this.version++;
    return out;
  }

  /** An edit made the undo step `entryId`, or joined it. */
  onRecord(entryId: number, before: RecordedDoc, after: RecordedDoc, label: string, designId: string | null, selectedIds: string[]) {
    if (!this.live) return;
    this.recordSeq++;
    this.lastEntryId = entryId;
    const existing = this.list.find((i): i is Extract<RecItem, { kind: "edit" }> => i.kind === "edit" && i.entryId === entryId);
    if (existing) {
      existing.after = after;
      existing.label = label;
    } else {
      // A new step after an undo: what was undone is gone for good.
      this.undone = [];
      this.list.push({ kind: "edit", entryId, label, designId, before, after, selectedIds: [...selectedIds], commands: [] });
    }
    this.version++;
  }

  /** Undo or redo moved the history to the step `entryId`. */
  onRestore(entryId: number) {
    if (!this.live) return;
    const cut = this.list.findIndex((i) => i.kind === "edit" && i.entryId > entryId);
    if (cut >= 0) {
      this.undone = [...this.list.slice(cut), ...this.undone];
      this.list = this.list.slice(0, cut);
    } else {
      // Redo: put back what is in the history again, in order.
      while (this.undone.length) {
        const next = this.undone[0];
        if (next.kind === "edit" && next.entryId > entryId) break;
        this.list.push(next);
        this.undone.shift();
      }
    }
    this.version++;
  }

  /** The user chose layers. Choices in a row are one step: the last one counts. */
  onSelect(item: Extract<RecItem, { kind: "select" }>) {
    if (!this.live) return;
    const last = this.list.at(-1);
    if (last?.kind === "select") this.list[this.list.length - 1] = item;
    else this.list.push(item);
    this.undone = [];
    this.version++;
  }

  /**
   * Run `fn`, an edit that is the command `cmd`. If it made (or joined) an
   * undo step, that step replays as the command. Commands run by another
   * command are part of it and aren't recorded again.
   */
  asCommand<T>(cmd: ActionCommand, fn: () => T): T {
    if (!this.live) return fn();
    const seq = this.recordSeq;
    this.depth++;
    try {
      return fn();
    } finally {
      this.depth--;
      if (this.depth === 0 && this.recordSeq !== seq && this.lastEntryId !== null) {
        const item = this.list.find((i): i is Extract<RecItem, { kind: "edit" }> => i.kind === "edit" && i.entryId === this.lastEntryId);
        if (item) {
          item.commands.push(cmd);
          this.version++;
        }
      }
    }
  }
}

const sameSelection = (a: StoredSelection | null | undefined, b: StoredSelection | null | undefined) => (a ?? null) === (b ?? null);

/** One recorded item as a step, or null when it did nothing that can be replayed or reported. */
export const itemToStep = (item: RecItem): ActionStep | null => {
  if (item.kind === "select") {
    const op: StepOp = { op: "selectLayers", ...(item.all ? { all: true } : {}), layers: item.layers, groups: item.groups };
    return { id: newActionId("s"), label: item.all ? "Select All Layers" : item.layers.length || item.groups.length ? "Select Layers" : "Deselect Layers", enabled: true, ops: [op] };
  }
  if (item.commands.length) {
    const ops = item.commands.map((command): StepOp => ({ op: "command", command }));
    return { id: newActionId("s"), label: item.commands.length === 1 ? item.label || describeCommand(item.commands[0]) : item.label, enabled: true, ops };
  }
  const before = item.before.designs.find((d) => d.id === item.designId);
  const after = item.after.designs.find((d) => d.id === item.designId);
  if (!before || !after) return null;
  const ops = captureOps({
    before,
    after,
    selectedIds: item.selectedIds,
    pixelSelectionChanged: !!item.designId && !sameSelection(item.before.selections[item.designId], item.after.selections[item.designId]),
    label: item.label,
  });
  if (ops.length === 0) return null;
  const step: ActionStep = { id: newActionId("s"), label: item.label, enabled: true, ops };
  if (isUnsupported(step)) step.enabled = false;
  return step;
};

/** What was recorded, as an action's steps. A choice of layers nothing came after is left out. */
export const toSteps = (items: readonly RecItem[]): ActionStep[] => {
  const steps: ActionStep[] = [];
  items.forEach((item, i) => {
    if (item.kind === "select" && !items.slice(i + 1).some((x) => x.kind === "edit")) return;
    const step = itemToStep(item);
    if (step) steps.push(step);
  });
  // Two layer choices with nothing between them (an edit that changed nothing): the last one counts.
  return steps.filter((s, i) => !(s.ops[0]?.op === "selectLayers" && steps[i + 1]?.ops[0]?.op === "selectLayers"));
};
