import { describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { lazyComponent, preloadLazyComponents } from "./lazyComponent";

const Hello = ({ name }: { name: string }) => <p>Hello {name}</p>;

/** A loader whose download finishes only when the test says so. */
const controlled = () => {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const load = vi.fn(
    () =>
      new Promise<typeof Hello>((resolve, reject) => {
        finish = () => resolve(Hello);
        fail = reject;
      })
  );
  return { load, finish: () => finish(), fail: (e: Error) => fail(e) };
};

// First, while the only loaders registered are its own: the tests below
// leave some deliberately unfinished.
describe("preloading in the background", () => {
  it("preloads every lazy component, and one failure does not stop the rest", async () => {
    const broken = vi.fn(() => Promise.reject(new Error("offline")));
    const fine = vi.fn(() => Promise.resolve(Hello));
    lazyComponent(broken);
    const Fine = lazyComponent(fine);
    await expect(preloadLazyComponents()).resolves.toBeUndefined();
    expect(broken).toHaveBeenCalled();
    expect(fine).toHaveBeenCalledTimes(1);
    render(<Fine name="ready" />);
    expect(screen.getByText("Hello ready")).toBeInTheDocument();
  });
});

describe("components that load on demand", () => {
  it("does not fetch anything until it is rendered or preloaded", () => {
    const { load } = controlled();
    lazyComponent(load);
    expect(load).not.toHaveBeenCalled();
  });

  it("shows the fallback while its code loads, then the component with its props", async () => {
    const { load, finish } = controlled();
    const Lazy = lazyComponent(load, <p>Loading…</p>);
    render(<Lazy name="Ama" />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("Hello Ama")).not.toBeInTheDocument();

    await act(async () => finish());
    expect(await screen.findByText("Hello Ama")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("keeps what was typed into it when it is re-rendered after its code arrives", async () => {
    // A dialog opened before its code had loaded must not be rebuilt — and emptied — by the next render.
    let finish!: () => void;
    const Field = ({ label }: { label: string }) => <input aria-label={label} defaultValue="" />;
    const Lazy = lazyComponent(() => new Promise<typeof Field>((resolve) => (finish = () => resolve(Field))));
    const { rerender } = render(<Lazy label="Find" />);
    await act(async () => finish());
    const field = (await screen.findByLabelText("Find")) as HTMLInputElement;
    field.value = "farm";
    rerender(<Lazy label="Find" />);
    expect(screen.getByLabelText("Find")).toBe(field);
    expect((screen.getByLabelText("Find") as HTMLInputElement).value).toBe("farm");
  });

  it("renders nothing by default while loading", () => {
    const { load } = controlled();
    const Lazy = lazyComponent(load);
    const { container } = render(<Lazy name="Ama" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders in the very first pass once preloaded", async () => {
    const Lazy = lazyComponent(() => Promise.resolve(Hello));
    await Lazy.preload();
    render(<Lazy name="Kofi" />);
    // No waiting: a click that opens a preloaded dialog shows it at once.
    expect(screen.getByText("Hello Kofi")).toBeInTheDocument();
  });

  it("fetches its code once, however often it is rendered or preloaded", async () => {
    const load = vi.fn(() => Promise.resolve(Hello));
    const Lazy = lazyComponent(load);
    await Promise.all([Lazy.preload(), Lazy.preload()]);
    render(
      <>
        <Lazy name="one" />
        <Lazy name="two" />
      </>
    );
    await Lazy.preload();
    expect(load).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Hello one")).toBeInTheDocument();
    expect(screen.getByText("Hello two")).toBeInTheDocument();
  });

  it("tries again after a failed download", async () => {
    const load = vi
      .fn<() => Promise<typeof Hello>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Hello);
    const Lazy = lazyComponent(load);
    await expect(Lazy.preload()).rejects.toThrow("offline");
    await Lazy.preload();
    expect(load).toHaveBeenCalledTimes(2);
    render(<Lazy name="again" />);
    expect(screen.getByText("Hello again")).toBeInTheDocument();
  });
});

describe("the editor's own lazy dialogs", () => {
  it("each resolves to a real component", async () => {
    const dialogs = await import("../components/lazy");
    const names = Object.keys(dialogs);
    expect(names).toEqual(
      expect.arrayContaining(["BlurGallery", "CameraRaw", "FilterGallery", "FilterDialog", "LayerStyleDialog", "MemoryDialog", "AdjustmentEditor"])
    );
    for (const name of names) {
      const component = dialogs[name as keyof typeof dialogs];
      // A wrong export name in a loader would resolve to undefined and only fail when the dialog opens.
      await expect(component.preload(), name).resolves.toBeUndefined();
    }
  });
});
