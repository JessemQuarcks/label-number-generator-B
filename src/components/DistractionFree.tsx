import { useEffect, useState } from "react";

/** How long the "press F" reminder stays up after entering, ms. */
export const REMINDER_MS = 2500;

/**
 * Distraction-free mode's only chrome: a reminder of how to leave, shown
 * when the mode starts and then faded out, and a way back for a mouse —
 * touch the window's top edge and it comes back with an Exit button. Only
 * that edge and the reminder itself take the pointer; the canvas keeps the rest.
 */
export const DistractionFreeExit = ({ onExit }: { onExit: () => void }) => {
  const [reminding, setReminding] = useState(true);
  const [hover, setHover] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setReminding(false), REMINDER_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const shown = reminding || hover;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-40 flex justify-center" data-distraction-free>
      <div aria-hidden="true" className="pointer-events-auto absolute inset-x-0 top-0 h-1.5" onPointerEnter={() => setHover(true)} />
      <div
        role="status"
        onPointerEnter={() => setHover(true)}
        onPointerLeave={() => setHover(false)}
        onFocus={() => setHover(true)}
        onBlur={() => setHover(false)}
        className={`mt-2 flex h-7 items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] pl-3 pr-1 text-[11px] text-[var(--text-dim)] shadow-lg transition-opacity duration-300 ${
          shown ? "pointer-events-auto opacity-100" : "opacity-0"
        }`}
      >
        <span>
          Distraction-free · press{" "}
          <kbd className="rounded-[3px] border border-[var(--border)] px-1 font-sans text-[10px] font-medium">F</kbd> to bring
          everything back
        </span>
        <button
          type="button"
          onClick={onExit}
          className="rounded-full bg-[var(--surface-3)] px-2.5 py-0.5 font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--accent-text)]"
        >
          Exit
        </button>
      </div>
    </div>
  );
};
