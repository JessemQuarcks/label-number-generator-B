import { useEffect, useMemo, useRef, useState } from "react";
import type { ShortcutAction } from "../lib/shortcuts";
import {
  actionById,
  allConflicts,
  browserWarning,
  eventToBinding,
  findConflicts,
  FIXED_SHORTCUTS,
  formatBinding,
  resetAction,
  resetAllShortcuts,
  reservedReason,
  setBindings,
  SHORTCUT_ACTIONS,
  SHORTCUT_CATEGORIES,
  useKeymap,
  useShortcutOverrides,
} from "../lib/shortcuts";
import { Modal } from "./Dialogs";
import { Button, inputClass, SegmentedControl } from "./controls";
import { Icon } from "./icons";

type Filter = "all" | "customised" | "conflicts";

/** What the next key press is for: a new or replacement binding on an action, or a search by key. */
type Recording = { kind: "bind"; id: string; replace?: string } | { kind: "search" };

interface Pending {
  id: string;
  binding: string;
  next: string[];
  conflicts: ShortcutAction[];
}

interface Notice {
  id: string;
  tone: "info" | "error";
  text: string;
}

const kbd =
  "inline-flex h-6 min-w-[1.75rem] items-center justify-center rounded-[4px] border px-1.5 font-sans text-[11px] leading-none";

const squash = (s: string) => s.toLowerCase().replace(/[\s+]/g, "");

/**
 * Keyboard shortcuts: every action the keyboard can run, searchable, with
 * its keys. Click a key to change it, + to add another, × to remove one, and
 * Reset to go back to the default. A key already in use asks before it's
 * moved, and says which action loses it. Changes are saved as they're made.
 */
const ShortcutsDialog = ({ onClose }: { onClose: () => void }) => {
  const keymap = useKeymap();
  const overrides = useShortcutOverrides();
  const [query, setQuery] = useState("");
  const [keyFilter, setKeyFilter] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [recording, setRecording] = useState<Recording | null>(null);
  const [held, setHeld] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const conflicts = useMemo(() => allConflicts(keymap), [keymap]);
  const customisedCount = Object.keys(overrides).length;

  const saved = (ok: boolean) => {
    if (!ok) setSaveFailed(true);
    return ok;
  };

  const commit = (id: string, next: string[], binding: string | null, takeFrom: ShortcutAction[] = []) => {
    const action = actionById(id);
    if (!action) return;
    const ok = saved(setBindings(id, next, takeFrom.map((a) => a.id)));
    if (!binding) return;
    const parts = [`“${action.label}” is now ${formatBinding(binding)}.`];
    for (const other of takeFrom) {
      const left = (keymap[other.id] ?? []).filter((b) => b !== binding);
      parts.push(
        left.length
          ? `Removed it from “${other.label}”, which keeps ${left.map(formatBinding).join(", ")}.`
          : `Removed it from “${other.label}”, which now has no shortcut.`
      );
    }
    const { shared } = findConflicts(keymap, id, binding);
    for (const other of shared) {
      parts.push(
        action.scope === "selectionTool"
          ? `“${other.label}” keeps it too; with a selection tool active this one wins.`
          : `“${other.label}” also uses it while a selection tool is active, and wins there.`
      );
    }
    const warning = browserWarning(binding);
    if (warning) parts.push(warning);
    if (!ok) parts.push("It couldn’t be saved, so it lasts until the editor is reloaded.");
    setNotice({ id, tone: ok ? "info" : "error", text: parts.join(" ") });
  };

  // While recording, the next key press is the shortcut: nothing else sees it.
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const binding = eventToBinding(e);
      if (!binding) {
        setHeld(formatBinding(`${[e.ctrlKey || e.metaKey ? "Mod" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean).join("+")}+…`));
        return;
      }
      setHeld("");
      if (binding === "Escape") {
        setRecording(null);
        return;
      }
      if (recording.kind === "search") {
        setRecording(null);
        setQuery("");
        setKeyFilter(binding);
        return;
      }
      const { id, replace } = recording;
      const reason = reservedReason(binding);
      if (reason) {
        setNotice({ id, tone: "error", text: `${reason} Try another key, or press Esc to cancel.` });
        return;
      }
      setRecording(null);
      const current = keymap[id] ?? [];
      if (current.includes(binding) && binding !== replace) {
        setNotice({ id, tone: "info", text: `${formatBinding(binding)} is already one of its shortcuts.` });
        return;
      }
      const next = replace ? current.map((b) => (b === replace ? binding : b)) : [...current, binding];
      const found = findConflicts(keymap, id, binding).conflicts;
      if (found.length) {
        setNotice(null);
        setPending({ id, binding, next, conflicts: found });
        return;
      }
      commit(id, next, binding);
    };
    const onUp = () => setHeld("");
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onUp, true);
    };
    // commit reads the latest keymap through this effect's re-run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, keymap]);

  // Esc backs out of a pending reassignment before it closes the dialog.
  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setPending(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending]);

  const startRecording = (r: Recording) => {
    setPending(null);
    setNotice(null);
    setHeld("");
    setRecording(r);
  };

  const q = squash(query);
  const visible = SHORTCUT_ACTIONS.filter((a) => {
    if (filter === "customised" && !(a.id in overrides)) return false;
    if (filter === "conflicts" && !conflicts.has(a.id)) return false;
    const keys = keymap[a.id] ?? [];
    if (keyFilter) return keys.includes(keyFilter);
    if (!q) return true;
    const text = squash(`${a.label} ${a.category} ${a.keywords ?? ""}`);
    return text.includes(q) || keys.some((b) => squash(formatBinding(b)).includes(q) || squash(b).includes(q));
  });

  const row = (a: ShortcutAction) => {
    const keys = keymap[a.id] ?? [];
    const customised = a.id in overrides;
    const clash = conflicts.get(a.id);
    const isRecording = recording?.kind === "bind" && recording.id === a.id;
    const rowNotice = notice?.id === a.id ? notice : null;
    const rowPending = pending?.id === a.id ? pending : null;
    const defaults = a.defaults.length ? a.defaults.map(formatBinding).join(", ") : "none";
    return (
      <li key={a.id} aria-label={a.label} className="flex flex-col gap-1.5 border-b border-[var(--border)] px-3 py-2 last:border-b-0">
        <div className="flex items-center gap-3">
          <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11.5px] text-[var(--text)]">
            <span className="truncate">{a.label}</span>
            {customised && (
              <span
                title={`Changed from the default (${defaults})`}
                className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-px text-[9.5px] font-medium text-[var(--accent)]"
              >
                Customised
              </span>
            )}
            {clash && (
              <span
                role="img"
                aria-label={`Conflict: ${clash.map(formatBinding).join(", ")} is used by another action too`}
                title={`${clash.map(formatBinding).join(", ")} is used by another action too — only one of them will run`}
                className="shrink-0 text-[var(--danger)]"
              >
                <Icon name="warning" size={12} />
              </span>
            )}
          </span>
          <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
            {keys.map((b) =>
              isRecording && recording.kind === "bind" && recording.replace === b ? null : (
                <span key={b} className="group inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => startRecording({ kind: "bind", id: a.id, replace: b })}
                    aria-label={`Change ${formatBinding(b)} for ${a.label}`}
                    title="Click, then press the new keys"
                    className={`${kbd} rounded-r-none border-r-0 ${
                      clash?.includes(b)
                        ? "border-[var(--danger)] bg-[var(--danger-soft)] text-[var(--danger)]"
                        : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    {formatBinding(b)}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNotice(null);
                      commit(a.id, keys.filter((k) => k !== b), null);
                    }}
                    aria-label={`Remove ${formatBinding(b)} from ${a.label}`}
                    title="Remove this shortcut"
                    className={`${kbd} min-w-0 rounded-l-none border-[var(--border)] bg-[var(--surface-2)] px-1 text-[var(--text-faint)] hover:text-[var(--danger)]`}
                  >
                    <Icon name="close" size={9} />
                  </button>
                </span>
              )
            )}
            {isRecording ? (
              <span
                role="status"
                className={`${kbd} border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]`}
              >
                {held || "Press keys…"}
              </span>
            ) : (
              keys.length === 0 && <span className="text-[10.5px] text-[var(--text-faint)]">No shortcut</span>
            )}
            {isRecording ? (
              <Button variant="ghost" onClick={() => setRecording(null)}>
                Cancel
              </Button>
            ) : (
              <button
                type="button"
                onClick={() => startRecording({ kind: "bind", id: a.id })}
                aria-label={`Add a shortcut for ${a.label}`}
                title="Add a shortcut"
                className={`${kbd} border-dashed border-[var(--border)] text-[var(--text-faint)] hover:border-[var(--border-strong)] hover:text-[var(--text)]`}
              >
                <Icon name="plus" size={10} />
              </button>
            )}
            <button
              type="button"
              disabled={!customised}
              onClick={() => {
                setNotice(null);
                setPending(null);
                saved(resetAction(a.id));
              }}
              aria-label={`Reset ${a.label} to its default (${defaults})`}
              title={customised ? `Back to the default: ${defaults}` : "Already the default"}
              className={`${kbd} border-transparent text-[var(--text-faint)] enabled:hover:bg-[var(--surface-3)] enabled:hover:text-[var(--text)] disabled:opacity-30`}
            >
              <Icon name="undo" size={11} />
            </button>
          </span>
        </div>
        {rowPending && (
          <div role="alert" className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--danger-soft)] p-2 text-[11px] text-[var(--text)]">
            <span>
              <strong>{formatBinding(rowPending.binding)}</strong> is already used by{" "}
              {rowPending.conflicts.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ", "}“{c.label}” ({c.category})
                </span>
              ))}
              . Only one action can have it.
              {rowPending.conflicts
                .filter((c) => (keymap[c.id] ?? []).every((b) => b === rowPending.binding))
                .map((c) => (
                  <span key={c.id}> “{c.label}” would be left without a shortcut.</span>
                ))}
            </span>
            <span className="flex gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  setPending(null);
                  commit(rowPending.id, rowPending.next, rowPending.binding, rowPending.conflicts);
                }}
              >
                Reassign to “{a.label}”
              </Button>
              <Button variant="ghost" onClick={() => setPending(null)}>
                Keep the current one
              </Button>
            </span>
          </div>
        )}
        {rowNotice && (
          <p
            role={rowNotice.tone === "error" ? "alert" : "status"}
            className={`text-[10.5px] leading-snug ${rowNotice.tone === "error" ? "text-[var(--danger)]" : "text-[var(--text-dim)]"}`}
          >
            {rowNotice.text}
          </p>
        )}
      </li>
    );
  };

  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width="46rem" escapeCloses={!recording && !pending}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <input
              ref={searchRef}
              type="search"
              aria-label="Search shortcuts"
              placeholder="Search actions or keys (“undo”, “ctrl+z”)"
              className={inputClass}
              value={keyFilter ? formatBinding(keyFilter) : query}
              readOnly={!!keyFilter}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (keyFilter && (e.key === "Backspace" || e.key === "Delete")) setKeyFilter(null);
              }}
            />
          </div>
          {keyFilter || query ? (
            <Button
              variant="ghost"
              onClick={() => {
                setKeyFilter(null);
                setQuery("");
                searchRef.current?.focus();
              }}
            >
              Clear
            </Button>
          ) : null}
          <Button
            variant={recording?.kind === "search" ? "primary" : "default"}
            onClick={() => (recording?.kind === "search" ? setRecording(null) : startRecording({ kind: "search" }))}
            title="Press keys to see which action uses them"
          >
            {recording?.kind === "search" ? held || "Press keys…" : "Find by key"}
          </Button>
        </div>
        <div className="flex items-center justify-between gap-3">
          <SegmentedControl<Filter>
            label="Show"
            value={filter}
            options={[
              { label: "All", value: "all" },
              { label: `Customised (${customisedCount})`, value: "customised" },
              { label: `Conflicts (${conflicts.size})`, value: "conflicts" },
            ]}
            onChange={setFilter}
          />
          <p className="max-w-[18rem] text-right text-[10.5px] leading-snug text-[var(--text-faint)]">
            Click a key to change it. Changes are saved as you make them and work everywhere in the editor.
          </p>
        </div>

        {saveFailed && (
          <p role="alert" className="rounded-[var(--radius)] border border-[var(--danger)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[11px] text-[var(--danger)]">
            The browser refused to save your shortcuts (storage full or blocked). They work until the editor is
            reloaded; free some space in Help ▸ Memory and change one again to save them.
          </p>
        )}

        {visible.length === 0 ? (
          <p className="py-6 text-center text-[11.5px] text-[var(--text-faint)]">
            {keyFilter ? `Nothing uses ${formatBinding(keyFilter)} — it’s free.` : "No actions match."}
          </p>
        ) : (
          SHORTCUT_CATEGORIES.map((category) => {
            const items = visible.filter((a) => a.category === category);
            if (!items.length) return null;
            return (
              <section key={category} aria-label={category} className="flex flex-col gap-1">
                <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{category}</h3>
                <ul className="flex flex-col rounded-[var(--radius)] border border-[var(--border)]">{items.map(row)}</ul>
              </section>
            );
          })
        )}

        <details className="text-[11.5px]">
          <summary className="cursor-pointer select-none text-[11px] font-medium text-[var(--text-dim)]">Fixed keys and mouse gestures</summary>
          <div className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1.5">
            {FIXED_SHORTCUTS.map(([keys, action]) => (
              <div key={keys} className="flex items-center justify-between gap-3">
                <span className="text-[var(--text-dim)]">{action}</span>
                <kbd className="shrink-0 rounded-[4px] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 font-sans text-[10.5px]">
                  {keys}
                </kbd>
              </div>
            ))}
          </div>
        </details>

        <div className="flex items-center justify-between border-t border-[var(--border)] pt-3">
          {confirmReset ? (
            <span className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
              Reset all {customisedCount} customised {customisedCount === 1 ? "action" : "actions"}?
              <Button
                variant="danger"
                onClick={() => {
                  setConfirmReset(false);
                  setNotice(null);
                  setPending(null);
                  saved(resetAllShortcuts());
                }}
              >
                Reset all
              </Button>
              <Button variant="ghost" onClick={() => setConfirmReset(false)}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button variant="ghost" disabled={customisedCount === 0} onClick={() => setConfirmReset(true)}>
              Reset all to defaults
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
};

export default ShortcutsDialog;
