import { useEffect, useRef, useState } from "react";
import { formatZoomPercent, parseZoomPercent } from "../lib/zoom";

/**
 * The zoom as a percentage that can be typed over: click it, type "150" (the
 * % is optional) and press Enter. Esc puts the old value back; ↑ and ↓ step
 * through the usual zoom levels. Anything outside the zoom range is clamped,
 * and anything that isn't a number is dropped when the field is left.
 */
const ZoomField = ({
  scale,
  onZoom,
  onStep,
  label = "Zoom",
  className = "",
}: {
  scale: number;
  onZoom: (scale: number) => void;
  onStep: (direction: 1 | -1) => void;
  label?: string;
  className?: string;
}) => {
  const shown = formatZoomPercent(scale);
  const [draft, setDraft] = useState(shown);
  /** True while the field holds something typed and not yet applied. */
  const [dirty, setDirty] = useState(false);

  // Follow the zoom whenever it isn't being typed over.
  useEffect(() => {
    if (!dirty) setDraft(shown);
  }, [shown, dirty]);

  const invalid = dirty && draft.trim() !== "" && parseZoomPercent(draft) === null;

  /** Set by Esc and the arrow keys: what is in the field is not to be applied. */
  const discard = useRef(false);

  /** Leaving the field applies what was typed; anything that isn't a percentage is dropped. */
  const commit = () => {
    const apply = dirty && !discard.current;
    discard.current = false;
    setDirty(false);
    const next = apply ? parseZoomPercent(draft) : null;
    if (next !== null && formatZoomPercent(next) !== shown) onZoom(next);
    else setDraft(shown);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      autoComplete="off"
      spellCheck={false}
      aria-label={label}
      aria-invalid={invalid || undefined}
      title="Zoom: type a percentage and press Enter (↑ ↓ step)"
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        setDirty(true);
      }}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          discard.current = true;
          e.currentTarget.blur();
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          setDirty(false);
          setDraft(shown);
          onStep(e.key === "ArrowUp" ? 1 : -1);
        }
      }}
      className={`h-[18px] w-12 rounded-[4px] border border-transparent bg-transparent px-1 text-center text-[11px] tabular-nums text-[var(--text)] transition-colors hover:border-[var(--border-strong)] focus:border-[var(--accent)] focus:bg-[var(--surface-2)] focus:outline-none aria-[invalid=true]:border-[var(--danger)] ${className}`}
    />
  );
};

export default ZoomField;
