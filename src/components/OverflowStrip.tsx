import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { OptionsBarOverflow } from "../lib/workspace";
import { Icon } from "./icons";

/** How far one press of ‹ or › moves the strip, as a share of its width. */
const PAGE = 0.8;

/**
 * A row of controls that never pushes any of them out of reach.
 *
 * - "wrap": the controls flow onto as many rows as they need.
 * - "scroll": one row. The mouse wheel scrolls it sideways (no Shift
 *   needed), and ‹ › buttons appear at whichever end has more, so it works
 *   with a mouse that has no sideways scroll and with no visible scrollbar.
 */
export const OverflowStrip = ({
  mode,
  children,
  className = "",
  label,
}: {
  mode: OptionsBarOverflow;
  children: ReactNode;
  className?: string;
  /** Names the scroll buttons ("Scroll {label} left"). */
  label: string;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState({ before: false, after: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el || mode !== "scroll") return setEnds((e) => (e.before || e.after ? { before: false, after: false } : e));
    const before = el.scrollLeft > 1;
    const after = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEnds((e) => (e.before === before && e.after === after ? e : { before, after }));
  }, [mode]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    // The row's contents change with every tool; its width with the window.
    const resize = new ResizeObserver(measure);
    resize.observe(el);
    const mutate = new MutationObserver(measure);
    mutate.observe(el, { childList: true, subtree: true });
    return () => {
      resize.disconnect();
      mutate.disconnect();
    };
  }, [measure]);

  // Wheel → sideways. A listener of its own: React's onWheel is passive, so it can't stop the page scrolling.
  useEffect(() => {
    const el = ref.current;
    if (!el || mode !== "scroll") return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      // A trackpad's own sideways swipe already scrolls; only turn the vertical part.
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? 0 : e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      if (!delta) return;
      // A focused number field steps its value on the wheel: leave that one alone.
      const field = e.target as HTMLElement;
      if (field instanceof HTMLInputElement && field.type === "number" && field === document.activeElement) return;
      e.preventDefault();
      el.scrollLeft += delta;
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [mode]);

  const page = (direction: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    const by = direction * Math.max(80, el.clientWidth * PAGE);
    if (typeof el.scrollBy === "function") el.scrollBy({ left: by, behavior: "smooth" });
    else el.scrollLeft += by;
  };

  // A control reached with Tab is brought into view, wherever the strip was scrolled.
  const onFocus = (e: React.FocusEvent) => {
    if (mode !== "scroll") return;
    (e.target as HTMLElement).scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  const arrow = (direction: -1 | 1) => (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`Scroll ${label} ${direction < 0 ? "left" : "right"}`}
      title={direction < 0 ? "More options to the left" : "More options to the right"}
      onClick={() => page(direction)}
      className={`absolute inset-y-0 z-10 flex w-6 items-center justify-center text-[var(--text-dim)] hover:text-[var(--text)] ${
        direction < 0
          ? "left-0 bg-gradient-to-r from-[var(--surface)] from-60% to-transparent"
          : "right-0 bg-gradient-to-l from-[var(--surface)] from-60% to-transparent"
      }`}
    >
      <span className={direction < 0 ? "rotate-180" : ""}>
        <Icon name="chevron" size={11} />
      </span>
    </button>
  );

  return (
    <div className="relative min-w-0 flex-1" data-overflow={mode}>
      <div
        ref={ref}
        onScroll={measure}
        onFocus={onFocus}
        className={`flex items-center ${
          mode === "wrap" ? "flex-wrap gap-x-2 gap-y-1" : "no-scrollbar gap-2 overflow-x-auto [&>*]:shrink-0"
        } ${className}`}
      >
        {children}
      </div>
      {ends.before && arrow(-1)}
      {ends.after && arrow(1)}
    </div>
  );
};
