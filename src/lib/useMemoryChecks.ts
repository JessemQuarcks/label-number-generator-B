import { useCallback, useRef, useState } from "react";
import type { LabelDesign } from "../types";
import type { MemoryReport } from "./memory";
import { measureAlternatives, measureDesigns, readHeap, savedBytes } from "./memory";
import type { HistoryMemory } from "./scratch/pager";
import type { ServerSystem } from "./scratch/store";

export interface MemorySources {
  designs: LabelDesign[];
  activeId: string | null;
  history: () => HistoryMemory & { undo: number; redo: number };
  variations: Parameters<typeof measureAlternatives>[0];
  saveFailed: boolean;
  scratchUsage: () => Record<string, number>;
  /** Ask the AI server for its figures; null when it is not running. */
  server: (() => Promise<ServerSystem>) | null;
}

/** One reading of everything, taken now. */
export const takeReading = async (src: MemorySources): Promise<MemoryReport> => {
  const at = Date.now();
  const local = {
    heap: readHeap(),
    designs: measureDesigns(src.designs, src.activeId),
    history: src.history(),
    alternatives: measureAlternatives(src.variations),
    saved: { bytes: savedBytes(), failed: src.saveFailed },
    scratch: { byDisk: src.scratchUsage() },
  };
  let server: ServerSystem | null = null;
  let serverError: string | null = null;
  if (src.server) {
    try {
      server = await src.server();
    } catch (e) {
      serverError = e instanceof Error ? e.message : "The AI server did not answer.";
    }
  } else {
    serverError = "The AI server is not running.";
  }
  return { at, ...local, server, serverError };
};

/**
 * Readings taken on request — the latest and the one before, so the dialog
 * can show what changed since the last check.
 */
export const useMemoryChecks = (sources: MemorySources) => {
  const latest = useRef(sources);
  latest.current = sources;
  const [checks, setChecks] = useState<{ current: MemoryReport | null; previous: MemoryReport | null }>({
    current: null,
    previous: null,
  });
  const [measuring, setMeasuring] = useState(false);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setMeasuring(true);
    try {
      const report = await takeReading(latest.current);
      setChecks((c) => ({ current: report, previous: c.current }));
    } finally {
      busy.current = false;
      setMeasuring(false);
    }
  }, []);

  return { ...checks, measuring, check };
};
