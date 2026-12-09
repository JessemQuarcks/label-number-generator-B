/**
 * The progress indicator: what the editor is working on in the background
 * (a filter over a big layer, a warp, smart filters re-rendering, a fill),
 * how far along it is, and Cancel where the work can be stopped.
 *
 * The work itself runs in Web Workers (lib/jobs), so the editor stays usable
 * while this is up. It sits in a corner of its container — the canvas area. Work that finishes quickly never shows: the indicator
 * waits a moment before it appears, so it doesn't flicker on every slider move.
 */
import { useEffect, useState } from "react";
import type { Activity } from "../lib/jobs/activity";
import { useActivities } from "../lib/jobs/activity";

/** Work shorter than this (ms) is not worth announcing. */
const SHOW_AFTER = 400;

const percent = (a: Activity) => (a.progress === null ? null : Math.round(a.progress * 100));

const ActivityIndicator = () => {
  const all = useActivities();
  const [now, setNow] = useState(() => Date.now());
  const shown = all.filter((a) => now - a.startedAt >= SHOW_AFTER);
  const waiting = all.length - shown.length;

  // Look again when the youngest hidden one comes of age.
  useEffect(() => {
    if (!waiting) return;
    const next = Math.min(...all.filter((a) => Date.now() - a.startedAt < SHOW_AFTER).map((a) => a.startedAt + SHOW_AFTER));
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(16, next - Date.now() + 5));
    return () => window.clearTimeout(timer);
  }, [all, waiting, now]);

  if (!shown.length) return null;
  const first = shown[0];
  const more = shown.length - 1;
  const pct = percent(first);
  const title = first.detail ? `${first.label} — ${first.detail}` : first.label;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="activity-indicator"
      className="absolute bottom-4 right-4 z-[45] flex w-64 flex-col gap-1.5 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[11px] text-[var(--text)] shadow-2xl"
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate" title={title}>
          <span className="font-medium">{first.label}</span>
          {first.detail && <span className="text-[var(--text-faint)]"> — {first.detail}</span>}
        </span>
        <span className="shrink-0 tabular-nums text-[var(--text-faint)]">{pct === null ? "…" : `${pct} %`}</span>
        {first.cancel && (
          <button
            type="button"
            onClick={first.cancel}
            className="shrink-0 rounded-[4px] px-1.5 py-0.5 text-[10.5px] text-[var(--text-faint)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            title={`Stop ${first.label}`}
          >
            Cancel
          </button>
        )}
      </div>
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct ?? undefined}
        className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-3)]"
      >
        <div
          className={`h-full rounded-full bg-[var(--accent)] ${pct === null ? "animate-pulse" : "transition-[width] duration-150"}`}
          style={{ width: pct === null ? "100%" : `${pct}%` }}
        />
      </div>
      {more > 0 && (
        <span className="text-[10px] text-[var(--text-faint)]">
          and {more} more: {shown
            .slice(1, 4)
            .map((a) => a.label)
            .join(", ")}
          {more > 3 ? "…" : ""}
        </span>
      )}
    </div>
  );
};

export default ActivityIndicator;
