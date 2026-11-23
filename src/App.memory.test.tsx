import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { WORKSPACE_KEY } from "./lib/workspace";

/**
 * Edit ▸ Memory & scratch disks…: a reading taken on opening and on Refresh
 * (with the change since the last one), the scratch-disk list, and tips.
 * The AI server is not running in tests, so only browser figures appear.
 */

const openFromMenu = async (menu: string, item: string) => {
  await userEvent.click(screen.getByRole("menuitem", { name: menu }));
  await userEvent.click(screen.getByRole("menuitem", { name: item }));
};
const dialog = () => screen.getByRole("dialog", { name: "Memory & scratch disks" });
const workspace = () => JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "{}");

describe("Memory & scratch disks", () => {
  it("measures on opening, and Refresh shows the change since the last check", async () => {
    render(<App />);
    await openFromMenu("Edit", "Memory & scratch disks…");
    const d = dialog();
    expect(await within(d).findByText(/Checked at/)).toBeInTheDocument();
    expect(within(d).getByRole("rowheader", { name: /All projects \(1\)/ })).toBeInTheDocument();
    expect(within(d).getByRole("rowheader", { name: /Undo history in memory/ })).toBeInTheDocument();
    expect(within(d).getByText(/AI server is not running/)).toBeInTheDocument();
    expect(within(d).queryByText(/changes since/)).toBeNull();

    await userEvent.click(within(d).getByRole("button", { name: "Refresh" }));
    expect(await within(d).findByText(/changes since/)).toBeInTheDocument();
    expect(within(d).getAllByText("no change").length).toBeGreaterThan(0);
  });

  it("opens from the status bar, which then shows the last reading", async () => {
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /^Memory/ }));
    expect(await within(dialog()).findByText(/Checked at/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    expect(screen.getByRole("button", { name: /^Memory \d/ })).toBeInTheDocument();
  });

  it("lists tips for the editor and the computer, from Help ▸ Reduce memory use…", async () => {
    render(<App />);
    await openFromMenu("Help", "Reduce memory use…");
    const d = dialog();
    expect(await within(d).findByRole("region", { name: "In Label Studio" })).toBeInTheDocument();
    expect(within(d).getByRole("region", { name: "On your computer" })).toBeInTheDocument();
    expect(within(d).getByText("Resize photos before placing them")).toBeInTheDocument();
    expect(within(d).getByText("Close other browser tabs and heavy programs")).toBeInTheDocument();
  });

  it("clears the undo history from a tip", async () => {
    render(<App />);
    await openFromMenu("Layer", "New layer");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Text/ }));
    await openFromMenu("Help", "Reduce memory use…");
    await userEvent.click(await within(dialog()).findByRole("button", { name: "Clear undo history" }));
    expect(await screen.findByText("Undo history cleared.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Close dialog" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    expect(screen.getByRole("menuitem", { name: /^Undo/ })).toHaveAttribute("aria-disabled", "true");
  });

  it("switches scratch disks on and off, and saves the choice", async () => {
    render(<App />);
    await openFromMenu("Edit", "Memory & scratch disks…");
    await userEvent.click(within(dialog()).getByRole("button", { name: "Scratch disks" }));
    const list = within(dialog()).getByRole("list", { name: "Scratch disks" });
    // On by default; jsdom has no IndexedDB, which the row explains.
    const browser = within(list).getByRole("checkbox", { name: "Use Browser storage as a scratch disk" });
    expect(browser).toBeChecked();
    expect(within(list).getByText(/does not offer storage/)).toBeInTheDocument();
    expect(within(dialog()).getByText(/Start the AI server/)).toBeInTheDocument();

    await userEvent.click(browser);
    expect(browser).not.toBeChecked();
    expect(within(dialog()).getByText(/No scratch disk is on/)).toBeInTheDocument();
    expect(workspace().scratch.disks).toEqual([]);
    // Without IndexedDB it can't be switched back on.
    expect(browser).toBeDisabled();
  });
});
