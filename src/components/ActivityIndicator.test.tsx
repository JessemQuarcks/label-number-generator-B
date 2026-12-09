import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import ActivityIndicator from "./ActivityIndicator";
import type { ActivityHandle } from "../lib/jobs/activity";
import { clearActivities, currentActivities, startActivity, withActivity } from "../lib/jobs/activity";

beforeEach(() => {
  vi.useFakeTimers();
  clearActivities();
});
afterEach(() => {
  act(() => clearActivities());
  vi.useRealTimers();
});

const later = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

describe("the progress indicator", () => {
  it("shows nothing when the editor is idle", () => {
    render(<ActivityIndicator />);
    expect(screen.queryByTestId("activity-indicator")).toBeNull();
  });

  it("stays out of the way of work that finishes quickly", () => {
    render(<ActivityIndicator />);
    let handle = { end: () => {} };
    act(() => {
      handle = startActivity("Gaussian Blur", { detail: "Photo" });
    });
    later(200);
    expect(screen.queryByTestId("activity-indicator")).toBeNull();
    act(() => handle.end());
    later(1000);
    expect(screen.queryByTestId("activity-indicator")).toBeNull();
  });

  it("appears for longer work, with what it is, how far along, and a bar", () => {
    render(<ActivityIndicator />);
    const handle: { current: ActivityHandle | null } = { current: null };
    act(() => {
      handle.current = startActivity("Camera Raw Filter", { detail: "Photo" });
    });
    later(500);
    const box = screen.getByTestId("activity-indicator");
    expect(box).toHaveTextContent("Camera Raw Filter");
    expect(box).toHaveTextContent("Photo");
    // Nothing measured yet.
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    act(() => handle.current?.progress(0.42));
    expect(box).toHaveTextContent("42 %");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    act(() => handle.current?.end());
    expect(screen.queryByTestId("activity-indicator")).toBeNull();
  });

  it("offers Cancel where the work can be stopped, and aborts it", async () => {
    render(<ActivityIndicator />);
    let aborted = false;
    let work: Promise<string> = Promise.resolve("");
    act(() => {
      work = withActivity(
        "Puppet Warp",
        "Layer 1",
        ({ signal }) =>
          new Promise<string>((_, reject) => {
            signal.addEventListener("abort", () => {
              aborted = true;
              reject(new Error("stopped"));
            });
          })
      );
    });
    later(500);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {
      await expect(work).rejects.toThrow("stopped");
    });
    expect(aborted).toBe(true);
    // Over, however it ended: off the list.
    expect(currentActivities()).toHaveLength(0);
    expect(screen.queryByTestId("activity-indicator")).toBeNull();
  });

  it("has no Cancel for work that can't be stopped, and counts what else is running", () => {
    render(<ActivityIndicator />);
    act(() => {
      startActivity("Rasterize", { detail: "Title" });
      startActivity("Smart filters", { detail: "Logo" });
    });
    later(500);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByTestId("activity-indicator")).toHaveTextContent("and 1 more: Smart filters");
  });
});
