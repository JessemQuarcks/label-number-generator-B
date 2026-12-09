import "@testing-library/jest-dom/vitest";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import { preloadLazyComponents } from "../lib/lazyComponent";

/**
 * jsdom implements neither of these. Both are layout APIs the editor uses for
 * presentation only — zoom-to-fit and drag capture — so a no-op stand-in lets
 * the behaviour under test run without changing it.
 */
if (!("ResizeObserver" in globalThis)) {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver =
    ResizeObserverStub as unknown as typeof globalThis.ResizeObserver;
}

if (!Element.prototype.setPointerCapture) {
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.hasPointerCapture = () => false;
}

/**
 * jsdom ships no PointerEvent, so testing-library falls back to a bare Event
 * and drops clientX/clientY/button. A MouseEvent subclass keeps them, which
 * the canvas's pointer maths needs.
 */
if (!("PointerEvent" in globalThis)) {
  class PointerEventStub extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "mouse";
    }
  }
  globalThis.PointerEvent = PointerEventStub as unknown as typeof globalThis.PointerEvent;
}

/**
 * jsdom's window is 1024 px wide, which is narrow enough for the editor to
 * fold its docks to icons (see `compactSides`). Tests describe the editor on
 * a desktop screen; the ones about narrow windows set the width themselves.
 */
const DESKTOP_WIDTH = 1440;
beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: DESKTOP_WIDTH });
});

/**
 * The big dialogs load on demand. The app fetches them in the background
 * just after it starts; tests begin from that settled state, so a dialog
 * opens in the same render as the click that asked for it. (Loading itself
 * is covered by lazyComponent's own tests.)
 */
beforeAll(() => preloadLazyComponents());

/**
 * The editor looks for the local AI server on start-up. Tests must never
 * reach the network, so by default the server is simply "not running";
 * tests of the AI features install their own fake with `vi.stubGlobal`.
 */
beforeEach(() => {
  // The app opens on its Home screen. Editor tests start in the editor, as a
  // user who switched Home off at start-up would; Home's own tests turn it on.
  localStorage.setItem("label-number-generator:home:v1", JSON.stringify({ showOnStartup: false }));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("No network in tests")))
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});
