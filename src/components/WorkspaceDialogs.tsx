/**
 * Window ▸ Workspace's dialogs and the menu bar's workspace switcher.
 *
 * New workspace… saves the panels as they are now under a name; Manage
 * workspaces… renames and deletes saved ones. The switcher shows the
 * workspace in use (marked when it has been changed since it was picked) and
 * opens the same menu as Window ▸ Workspace.
 */
import { useState } from "react";
import type { WorkspacePrefs } from "../lib/workspace";
import { WORKSPACE_NAME_MAX } from "../lib/workspace";
import { activeWorkspaceName, cleanWorkspaceName, findWorkspaceByName, workspaceModified } from "../lib/workspaces";
import { Button } from "./controls";
import { Icon } from "./icons";
import { MenuList } from "./Menu";
import type { MenuEntry } from "./Menu";
import { Modal } from "./Dialogs";

const inputClass =
  "h-8 w-full rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 text-[12px] text-[var(--text)] outline-none focus:border-[var(--accent)]";

/** Why a name can't be used, or null. `self` is the saved workspace being renamed, which may keep its name. */
const nameProblem = (prefs: Pick<WorkspacePrefs, "workspaces">, name: string, self?: string): string | null => {
  const clean = cleanWorkspaceName(name);
  if (!clean) return "Give the workspace a name.";
  const { preset, saved } = findWorkspaceByName(prefs, clean);
  if (preset) return `“${preset.name}” is a built-in workspace — pick another name.`;
  if (saved && self && saved.id !== self) return `There is already a workspace called “${saved.name}”.`;
  return null;
};

export const SaveWorkspaceDialog = ({
  prefs,
  onSave,
  onClose,
}: {
  prefs: WorkspacePrefs;
  onSave: (name: string) => void;
  onClose: () => void;
}) => {
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const problem = nameProblem(prefs, name);
  const replaces = !problem ? findWorkspaceByName(prefs, name).saved : null;
  const full = !replaces && prefs.workspaces.length >= 30;
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (problem || full) return;
    onSave(cleanWorkspaceName(name));
    onClose();
  };
  return (
    <Modal title="New workspace" onClose={onClose} width="26rem">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-[11.5px] leading-relaxed text-[var(--text-dim)]">
          Saves where every panel is right now — docked, floating, as icons or stacked as tabs — with the dock widths and which bars show. Tool
          settings and designs aren't part of it.
        </p>
        <label className="flex flex-col gap-1.5 text-[11px] font-medium text-[var(--text-dim)]">
          Name
          <input
            autoFocus
            className={inputClass}
            value={name}
            maxLength={WORKSPACE_NAME_MAX}
            placeholder="e.g. Packaging proofs"
            aria-invalid={tried && !!problem}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {tried && problem ? (
          <p role="alert" className="text-[11px] font-medium text-[var(--danger)]">
            {problem}
          </p>
        ) : full ? (
          <p role="alert" className="text-[11px] font-medium text-[var(--danger)]">
            That's 30 saved workspaces, the most there can be. Delete one in Manage workspaces… first.
          </p>
        ) : replaces ? (
          <p className="text-[11px] text-[var(--text-faint)]">This replaces the saved workspace “{replaces.name}”.</p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit">
            {replaces ? "Replace" : "Save"}
          </Button>
        </div>
      </form>
    </Modal>
  );
};

export const ManageWorkspacesDialog = ({
  prefs,
  onRename,
  onDelete,
  onClose,
}: {
  prefs: WorkspacePrefs;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) => {
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const problem = editing ? nameProblem(prefs, editing.name, editing.id) : null;
  const finish = () => {
    if (!editing || problem) return;
    onRename(editing.id, editing.name);
    setEditing(null);
  };
  return (
    <Modal title="Manage workspaces" onClose={onClose} width="28rem">
      <div className="flex flex-col gap-3">
        {prefs.workspaces.length === 0 ? (
          <p className="text-[11.5px] text-[var(--text-dim)]">No saved workspaces yet. Arrange the panels, then use Window ▸ Workspace ▸ New workspace….</p>
        ) : (
          <ul aria-label="Saved workspaces" className="flex flex-col divide-y divide-[var(--border)] rounded-[var(--radius)] border border-[var(--border)]">
            {prefs.workspaces.map((w) => (
              <li key={w.id} className="flex items-center gap-2 px-2.5 py-1.5">
                {editing?.id === w.id ? (
                  <form
                    className="flex min-w-0 flex-1 flex-col gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      finish();
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        autoFocus
                        aria-label={`New name for ${w.name}`}
                        className={inputClass}
                        value={editing.name}
                        maxLength={WORKSPACE_NAME_MAX}
                        onChange={(e) => setEditing({ id: w.id, name: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key !== "Escape") return;
                          // Esc leaves the field, not the dialog.
                          e.stopPropagation();
                          e.nativeEvent.stopImmediatePropagation();
                          setEditing(null);
                        }}
                      />
                      <Button variant="primary" type="submit" disabled={!!problem}>
                        Rename
                      </Button>
                    </div>
                    {problem && (
                      <span role="alert" className="text-[11px] font-medium text-[var(--danger)]">
                        {problem}
                      </span>
                    )}
                  </form>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate text-[12px]">
                      {w.name}
                      {w.id === prefs.activeWorkspace && <span className="ml-1.5 text-[10.5px] text-[var(--text-faint)]">· in use</span>}
                    </span>
                    <Button variant="ghost" onClick={() => setEditing({ id: w.id, name: w.name })} title={`Rename ${w.name}`}>
                      Rename
                    </Button>
                    <Button
                      variant="ghost"
                      title={`Delete ${w.name}`}
                      onClick={() => {
                        if (window.confirm(`Delete the workspace “${w.name}”? The panels on screen stay as they are.`)) onDelete(w.id);
                      }}
                    >
                      Delete
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-[10.5px] text-[var(--text-faint)]">The built-in workspaces (Essentials, Retouching, Layout, Typography) can't be renamed or deleted.</p>
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
};

/** The menu bar's workspace button: the workspace in use, and the Window ▸ Workspace menu. */
export const WorkspaceSwitcher = ({ prefs, items }: { prefs: WorkspacePrefs; items: MenuEntry[] }) => {
  const [open, setOpen] = useState(false);
  const name = activeWorkspaceName(prefs);
  const changed = workspaceModified(prefs);
  return (
    <div className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Workspace: ${name}${changed ? " (changed)" : ""}`}
        title={changed ? `Workspace: ${name} — the panels have been moved since it was picked. Reset it, or save the changes, from this menu.` : `Workspace: ${name}`}
        onClick={() => setOpen((o) => !o)}
        className="flex h-7 max-w-[11rem] items-center gap-1.5 rounded-[5px] px-2 text-[11.5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
      >
        <Icon name="workspace" size={13} />
        <span className="truncate">{name}</span>
        {changed && (
          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]" />
        )}
        <span aria-hidden="true" className="rotate-90 text-[var(--text-faint)]">
          <Icon name="chevron" size={10} />
        </span>
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" aria-hidden="true" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full z-50 mt-1">
            <MenuList label="Workspace" onClose={() => setOpen(false)} items={items} />
          </div>
        </>
      )}
    </div>
  );
};
