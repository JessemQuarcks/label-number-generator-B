import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { OverflowStrip } from "./OverflowStrip";

/** jsdom lays nothing out: give the strip a width and its row of controls a length. */
const sized = (el: HTMLElement, client: number, scroll: number) => {
  Object.defineProperty(el, "clientWidth", { configurable: true, value: client });
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scroll });
};

const strip = (mode: "wrap" | "scroll") =>
  render(
    <OverflowStrip mode={mode} label="tool options">
      <button type="button">First</button>
      <input aria-label="Amount" type="number" defaultValue={3} />
      <button type="button">Apply</button>
    </OverflowStrip>
  );

const row = () => screen.getByRole("button", { name: "First" }).parentElement!;

describe("OverflowStrip", () => {
  it("wraps its controls onto more rows, with nothing to scroll", () => {
    strip("wrap");
    expect(row().className).toContain("flex-wrap");
    expect(row().className).not.toContain("overflow-x-auto");
    expect(screen.queryByRole("button", { name: /Scroll tool options/ })).toBeNull();
  });

  it("in one row, offers › while there is more to the right and ‹ once scrolled", () => {
    strip("scroll");
    expect(row().className).toContain("overflow-x-auto");
    sized(row(), 200, 600);
    fireEvent.scroll(row());
    expect(screen.getByRole("button", { name: "Scroll tool options right" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Scroll tool options left" })).toBeNull();

    // scrollBy isn't in jsdom: the strip moves itself.
    fireEvent.click(screen.getByRole("button", { name: "Scroll tool options right" }));
    expect(row().scrollLeft).toBe(160);
    fireEvent.scroll(row());
    expect(screen.getByRole("button", { name: "Scroll tool options left" })).toBeInTheDocument();

    row().scrollLeft = 400;
    fireEvent.scroll(row());
    expect(screen.queryByRole("button", { name: "Scroll tool options right" })).toBeNull();
  });

  it("turns the plain mouse wheel into sideways scrolling", () => {
    strip("scroll");
    sized(row(), 200, 600);
    const wheel = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    act(() => {
      screen.getByRole("button", { name: "First" }).dispatchEvent(wheel);
    });
    expect(row().scrollLeft).toBe(100);
    expect(wheel.defaultPrevented).toBe(true);

    // Ctrl+wheel is zoom, and a sideways swipe scrolls by itself: neither is touched.
    const zoom = new WheelEvent("wheel", { deltaY: 100, ctrlKey: true, bubbles: true, cancelable: true });
    const swipe = new WheelEvent("wheel", { deltaX: 80, deltaY: 5, bubbles: true, cancelable: true });
    act(() => {
      row().dispatchEvent(zoom);
      row().dispatchEvent(swipe);
    });
    expect(row().scrollLeft).toBe(100);
    expect(zoom.defaultPrevented || swipe.defaultPrevented).toBe(false);
  });

  it("leaves the wheel to a number field that has focus", () => {
    strip("scroll");
    sized(row(), 200, 600);
    const field = screen.getByRole("spinbutton", { name: "Amount" });
    field.focus();
    act(() => {
      field.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
    });
    expect(row().scrollLeft).toBe(0);
  });

  it("does nothing with the wheel when everything fits", () => {
    strip("scroll");
    sized(row(), 600, 600);
    const wheel = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    act(() => {
      row().dispatchEvent(wheel);
    });
    expect(wheel.defaultPrevented).toBe(false);
  });
});
