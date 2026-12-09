import { useState } from "react";
import { Modal } from "./Dialogs";
import { Button, Select, Toggle } from "./controls";
import type { AutosaveApi } from "../lib/autosave/useAutosave";
import { formatWhen } from "../lib/autosave/useAutosave";
import type { VersionInfo } from "../lib/autosave/store";
import { storedChars } from "../lib/autosave/store";
import { projectFileName } from "../lib/project/format";
import type { AutosavePrefs } from "../lib/workspace";
import { AUTOSAVE_KEEP, AUTOSAVE_MINUTES } from "../lib/workspace";

const size = (chars: number): string =>
  chars < 1000 ? `${chars} B` : chars < 1_000_000 ? `${(chars / 1000).toFixed(chars < 10_000 ? 1 : 0)} KB` : `${(chars / 1_000_000).toFixed(1)} MB`;

/** Why a version is in the list. */
const kindOf = (version: VersionInfo, newest: boolean): string =>
  newest
    ? "Latest"
    : version.checkpoint === "manual"
      ? version.note ?? "Kept on purpose"
      : version.checkpoint === "session"
        ? "End of an earlier session"
        : "Earlier version";

/**
 * File ▸ Autosave & recovery… — the two switches, how often an earlier
 * version is kept, where it all is, and the versions themselves: go back to
 * one, save one as a project file, or delete it.
 */
const AutosaveDialog = ({
  autosave,
  prefs,
  onPrefs,
  onSaveFile,
  onClose,
}: {
  autosave: AutosaveApi;
  prefs: AutosavePrefs;
  onPrefs: (patch: Partial<AutosavePrefs>) => void;
  /** Hand a project file to the browser to save. */
  onSaveFile: (text: string, filename: string) => void;
  onClose: () => void;
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  const { versions, status, recovery } = autosave;
  const run = async (id: string, job: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await job();
    } finally {
      setBusy(null);
    }
  };

  const where = !autosave.available
    ? "This browser gives the editor nowhere to keep autosaves (its storage is blocked)."
    : autosave.kind === "file"
      ? `Files in ${autosave.location ?? "the app's data folder"}`
      : "This browser's storage for this site (IndexedDB). Clearing the site's data deletes it.";

  const state =
    status.state === "unavailable"
      ? "Not available"
      : status.state === "off"
        ? "Off — nothing is being saved for you"
        : status.state === "error"
          ? status.error ?? "The last autosave failed"
          : status.state === "starting"
            ? "Checking…"
            : status.state === "saving" || status.state === "pending"
              ? "Saving…"
              : status.savedAt
                ? `Saved at ${formatWhen(status.savedAt)}`
                : "Nothing to save yet";

  return (
    <Modal title="Autosave & recovery" onClose={onClose} width="44rem">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <Toggle label="Autosave the project after every change" checked={prefs.enabled} onChange={(enabled) => onPrefs({ enabled })} />
          <Toggle
            label="When the editor starts, bring back the newest autosave"
            checked={prefs.recover}
            onChange={(recover) => onPrefs({ recover })}
          />
          <p className="text-[11px] leading-snug text-[var(--text-faint)]">
            After a crash, a closed window or a reload, the editor opens with your work as it was last saved. With
            autosave off, only the small copy the browser keeps for the editor remains — it stops at a few megabytes,
            so a project with pictures may not come back. Save the project to a file (File ▸ Save project…) to keep it
            yourself.
          </p>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Keep an earlier version every"
              value={prefs.everyMinutes}
              options={AUTOSAVE_MINUTES.map((m) => ({ label: m === 1 ? "minute" : `${m} minutes`, value: m as number }))}
              onChange={(everyMinutes) => onPrefs({ everyMinutes })}
            />
            <Select
              label="Earlier versions kept"
              value={prefs.keep}
              options={AUTOSAVE_KEEP.map((n) => ({ label: String(n), value: n as number }))}
              onChange={(keep) => onPrefs({ keep })}
            />
          </div>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[11px]">
          <dt className="text-[var(--text-faint)]">Status</dt>
          <dd data-testid="autosave-state" className={status.state === "error" ? "font-medium text-[var(--danger)]" : "text-[var(--text)]"}>
            {state}
          </dd>
          <dt className="text-[var(--text-faint)]">Kept in</dt>
          <dd className="break-all text-[var(--text-dim)]" data-testid="autosave-where">
            {where}
          </dd>
          {autosave.available && (
            <>
              <dt className="text-[var(--text-faint)]">Space used</dt>
              <dd className="text-[var(--text-dim)]" data-testid="autosave-usage">
                {size(storedChars([...versions]))} for {versions.length} version{versions.length === 1 ? "" : "s"} — a picture
                is stored once, however many versions hold it
              </dd>
            </>
          )}
        </dl>

        {recovery?.available && (
          <p role="status" className="rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--accent-soft)] px-2.5 py-2 text-[11px] leading-snug text-[var(--text)]">
            The autosave of {formatWhen(recovery.available.savedAt)} is newer than what the editor opened with, and was
            not loaded. It is in the list below.
          </p>
        )}

        {autosave.available && (
          <div className="flex flex-col gap-2">
            <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Versions</h3>
            {versions.length === 0 ? (
              <p className="text-[11px] text-[var(--text-dim)]">No autosaves yet. The first is made a moment after your next change.</p>
            ) : (
              <ul aria-label="Autosaved versions" className="flex max-h-64 flex-col overflow-y-auto rounded-[var(--radius)] border border-[var(--border)]">
                {versions.map((version, i) => (
                  <li
                    key={version.id}
                    className="flex items-center gap-3 border-b border-[var(--border)] px-2.5 py-1.5 text-[11px] last:border-b-0"
                  >
                    <span className="w-28 shrink-0 tabular-nums text-[var(--text)]">{formatWhen(version.savedAt, Date.now(), true)}</span>
                    <span className="min-w-0 flex-1 truncate text-[var(--text-dim)]" title={`${version.name} · ${kindOf(version, i === 0)}`}>
                      <strong className="font-medium text-[var(--text)]">{version.name}</strong> · {kindOf(version, i === 0)} ·{" "}
                      {version.designs} design{version.designs === 1 ? "" : "s"}
                    </span>
                    <Button
                      disabled={!!busy}
                      title="Open this version in place of what is open now, which is kept as a version of its own first."
                      onClick={() => void run(version.id, async () => (await autosave.restore(version)) && onClose())}
                    >
                      {busy === version.id ? "Working…" : "Go back to this"}
                    </Button>
                    <Button
                      variant="ghost"
                      disabled={!!busy}
                      title="Save this version as a project file"
                      onClick={() =>
                        void run(version.id, async () => {
                          try {
                            onSaveFile(await autosave.exportVersion(version), projectFileName(version.name));
                          } catch {
                            // restore() reports unreadable versions; here the button simply does nothing more.
                          }
                        })
                      }
                    >
                      Save as file…
                    </Button>
                    <Button variant="danger" disabled={!!busy} title="Delete this version" onClick={() => void run(version.id, () => autosave.remove(version.id))}>
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="mt-4 flex items-center justify-between gap-2">
        <Button
          variant="danger"
          disabled={!autosave.available || versions.length === 0 || !!busy}
          onClick={() => {
            if (window.confirm("Delete every autosaved version? What is open in the editor stays open.")) void run("all", autosave.clear);
          }}
        >
          Delete all autosaves
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
};

export default AutosaveDialog;
