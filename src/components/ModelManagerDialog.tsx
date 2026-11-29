import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { AiApi } from "../lib/ai/useAi";
import type { ModelManagerApi } from "../lib/ai/useModelManager";
import type { Capability, DownloadJob, ModelFit, ModelInfo, ProfileName } from "../lib/ai/types";
import { CAPABILITIES } from "../lib/ai/types";
import { formatBytes } from "../lib/memory";
import type { AiPrefs } from "../lib/workspace";
import { Modal } from "./Dialogs";
import { Button, SegmentedControl } from "./controls";
import { Icon } from "./icons";

const FIT_LABEL: Record<ModelFit, string> = {
  good: "Runs well",
  ok: "Runs OK",
  slow: "Slow here",
  too_heavy: "Too heavy",
};

const FIT_STYLE: Record<ModelFit, string> = {
  good: "border-transparent bg-[color-mix(in_srgb,var(--ok)_16%,transparent)] text-[var(--ok)]",
  ok: "border-[var(--border)] text-[var(--text-dim)]",
  slow: "border-transparent bg-[color-mix(in_srgb,#eab308_18%,transparent)] text-[#d97706]",
  too_heavy: "border-transparent bg-[var(--danger-soft)] text-[var(--danger)]",
};

const TIER_LABEL: Record<string, string> = { basic: "Basic", lite: "Lite", standard: "Standard", quality: "Quality" };

const PROFILE_HINT: Record<Exclude<ProfileName, "auto">, string> = {
  lite: "Small models that run on the CPU or a small graphics card.",
  standard: "Full-size models for a mid-range graphics card (8–16 GB).",
  quality: "The largest models, for 24 GB+ graphics cards.",
};

const H = ({ children }: { children: ReactNode }) => (
  <h3 className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{children}</h3>
);

const Chip = ({ children, className = "", title }: { children: ReactNode; className?: string; title?: string }) => (
  <span
    title={title}
    className={`inline-flex items-center whitespace-nowrap rounded-full border px-1.5 py-px text-[9.5px] font-semibold ${className}`}
  >
    {children}
  </span>
);

const Bar = ({ fraction, label }: { fraction: number | null; label: string }) => (
  <div
    role="progressbar"
    aria-label={label}
    aria-valuemin={0}
    aria-valuemax={100}
    aria-valuenow={fraction == null ? undefined : Math.round(fraction * 100)}
    className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]"
  >
    <div
      className="h-full bg-[var(--accent)] transition-[width]"
      style={{ width: `${Math.round((fraction ?? 0.04) * 100)}%` }}
    />
  </div>
);

const gb = (bytes: number | null | undefined) => (bytes ? formatBytes(bytes) : "—");

/** One model: what it is, how it suits this computer, and download / use / delete. */
const ModelRow = ({
  model,
  capability,
  inUse,
  job,
  online,
  canDownload,
  onUse,
  onDownload,
  onCancel,
  onDelete,
}: {
  model: ModelInfo;
  capability: Capability;
  inUse: boolean;
  job: DownloadJob | undefined;
  online: boolean;
  /** Downloading needs huggingface_hub, which comes with the AI packages. */
  canDownload: boolean;
  onUse: () => void;
  onDownload: () => void;
  onCancel: () => void;
  onDelete: () => void;
}) => {
  const dl = model.download;
  const running = job && (job.state === "planning" || job.state === "downloading");
  const state = running ? "downloading" : dl?.state;
  const downloadable = state === "missing" || state === "partial";
  return (
    <li
      aria-label={`${model.name} (${capability})`}
      className="flex flex-col gap-1.5 border-b border-[var(--border)] py-2.5 last:border-b-0"
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] font-medium text-[var(--text)]">{model.name}</span>
            {model.recommended && (
              <Chip className="border-transparent bg-[var(--accent-soft)] text-[var(--accent)]" title="Best fit for this computer">
                ★ Recommended
              </Chip>
            )}
            {inUse && <Chip className="border-[var(--accent)] text-[var(--accent)]">In use</Chip>}
            {model.tier && <Chip className="border-[var(--border)] text-[var(--text-faint)]">{TIER_LABEL[model.tier] ?? model.tier}</Chip>}
            {model.fit && (
              <Chip className={FIT_STYLE[model.fit]} title={model.fitNote ?? undefined}>
                {FIT_LABEL[model.fit]}
              </Chip>
            )}
          </div>
          <p className="mt-0.5 text-[11px] leading-snug text-[var(--text-dim)]">{model.description}</p>
          <p className="mt-0.5 text-[10.5px] text-[var(--text-faint)]">
            {state === "builtin"
              ? "Built in, nothing to download"
              : state === "ready"
                ? `Downloaded · ${gb(dl?.diskBytes)} on disk`
                : state === "partial"
                  ? `Partly downloaded · ${model.size ?? "?"}`
                  : state === "on_first_use"
                    ? `Downloads on first use · ${model.size ?? "?"}`
                    : state === "downloading"
                      ? "Downloading…"
                      : `Not downloaded · ${model.size ?? "size unknown"}`}
            {" · "}
            {model.license.split(" (")[0]}
            {model.fitNote && model.fit !== "good" ? ` · ${model.fitNote}` : ""}
          </p>
          {!model.available && model.reason && (
            <p className="mt-0.5 text-[10.5px] text-[var(--danger)]" title={model.reason}>
              {/missing python package|requirements-models/i.test(model.reason)
                ? "Needs the AI packages (see Setup above)."
                : model.reason}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {downloadable && (
            <Button
              disabled={!online || !canDownload}
              onClick={onDownload}
              title={canDownload ? `Download ${model.size ?? ""}`.trim() : "Install the AI packages first (Setup above)"}
            >
              {state === "partial" ? "Resume" : "Download"}
            </Button>
          )}
          {state === "ready" && (
            <Button variant="ghost" disabled={!online} onClick={onDelete} title="Delete the downloaded files to free disk space">
              <Icon name="trash" size={12} />
              <span className="sr-only">Delete {model.name}</span>
            </Button>
          )}
          {inUse ? null : (
            <Button
              variant={model.recommended ? "primary" : "default"}
              disabled={!online || !model.available}
              onClick={onUse}
              title={model.available ? `Use ${model.name} for this tool` : (model.reason ?? "Not available")}
            >
              Use
            </Button>
          )}
        </div>
      </div>
      {running && job && (
        <div className="flex items-center gap-2">
          <Bar fraction={job.progress} label={`Downloading ${model.name}`} />
          <span className="w-28 shrink-0 text-right text-[10.5px] tabular-nums text-[var(--text-faint)]">
            {job.totalBytes ? `${gb(job.doneBytes)} / ${gb(job.totalBytes)}` : "Preparing…"}
          </span>
          <Button variant="danger" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      )}
      {job?.state === "error" && job.error && <p className="text-[10.5px] text-[var(--danger)]">{job.error.message}</p>}
    </li>
  );
};

export interface ModelManagerDialogProps {
  ai: AiApi;
  mgr: ModelManagerApi;
  prefs: AiPrefs;
  onPrefs: (patch: Partial<AiPrefs>) => void;
  onClose: () => void;
}

/**
 * AI models: what this computer can run, which models suit it, setup of the
 * AI packages, and downloading / switching / deleting models.
 */
const ModelManagerDialog = ({ ai, mgr, prefs, onPrefs, onClose }: ModelManagerDialogProps) => {
  const [filter, setFilter] = useState<Capability | "all">("all");
  const online = ai.status === "online";
  const rec = mgr.hardware?.recommendation;
  const hw = mgr.hardware?.hardware;
  const setup = mgr.setup;
  const install = setup?.install;
  const profileValue: ProfileName =
    ai.health?.profileMode === "auto" ? "auto" : ((ai.health?.profile as ProfileName | undefined) ?? "auto");

  /** Every model once, by id (a model can serve several tools). */
  const byId = useMemo(() => {
    const out = new Map<string, ModelInfo>();
    for (const entry of Object.values(ai.catalog)) for (const m of entry?.models ?? []) out.set(m.id, m);
    return out;
  }, [ai.catalog]);

  const toFetch = useMemo(
    () =>
      [...byId.values()].filter(
        (m) => m.recommended && (m.download?.state === "missing" || m.download?.state === "partial") && !mgr.downloads[m.id]?.state.match(/planning|downloading/)
      ),
    [byId, mgr.downloads]
  );
  const toFetchBytes = toFetch.reduce((n, m) => n + (m.sizeBytes ?? 0), 0);
  const canDownload = !setup?.missing.includes("huggingface_hub");

  const use = (cap: Capability, m: ModelInfo) => {
    onPrefs({ models: { ...prefs.models, [cap]: m.id } });
    if (canDownload && (m.download?.state === "missing" || m.download?.state === "partial")) void mgr.download(m.id);
  };

  const remove = async (m: ModelInfo) => {
    const shared = [...byId.values()].filter(
      (o) => o.id !== m.id && o.download?.repos.some((r) => m.download?.repos.includes(r))
    );
    const also = shared.length ? `\n\nThis also removes the files of: ${shared.map((o) => o.name).join(", ")}.` : "";
    if (!window.confirm(`Delete the downloaded files of ${m.name} (${gb(m.download?.diskBytes)})?${also}\n\nYou can download it again later.`)) return;
    const out = await mgr.deleteModel(m.id);
    if (out) {
      const picks = { ...prefs.models };
      for (const [cap, id] of Object.entries(picks)) if (out.affected.includes(id as string)) delete picks[cap as Capability];
      onPrefs({ models: picks });
    }
  };

  const caps = CAPABILITIES.filter((c) => filter === "all" || c.id === filter);
  const gpu = hw?.gpus.find((g) => g.vendor === "nvidia") ?? hw?.gpus[0];

  return (
    <Modal title="AI models" onClose={onClose} width="48rem">
      <div className="flex flex-col gap-5 text-[11.5px]">
        {!online && (
          <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-dim)]">
            The local AI server is not running. Start it (see the Generative AI panel) to manage models.
          </p>
        )}
        {online && !mgr.supported && (
          <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-dim)]">
            This AI server is too old to manage models. Update the ai-server folder and restart it.
          </p>
        )}
        {mgr.error && (
          <div role="alert" className="flex items-start gap-2 rounded-[var(--radius)] bg-[var(--danger-soft)] p-2.5 text-[var(--danger)]">
            <span className="flex-1">{mgr.error}</span>
            <button type="button" className="text-[10.5px] underline" onClick={mgr.clearError}>
              Dismiss
            </button>
          </div>
        )}

        {/* ---------- This computer ---------- */}
        {hw && rec && (
          <section aria-label="This computer" className="flex flex-col gap-2">
            <H>This computer</H>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[11.5px]">
              <dt className="text-[var(--text-faint)]">Processor</dt>
              <dd className="text-[var(--text)]">
                {hw.cpu.name ?? "Unknown"}
                {hw.cpu.cores ? ` · ${hw.cpu.cores} threads` : ""}
              </dd>
              <dt className="text-[var(--text-faint)]">Memory</dt>
              <dd className="text-[var(--text)]">{gb(hw.ramBytes)}</dd>
              <dt className="text-[var(--text-faint)]">Graphics</dt>
              <dd className="text-[var(--text)]">
                {gpu ? `${gpu.name}${gpu.vramBytes ? ` · ${gb(gpu.vramBytes)}` : ""}` : "No supported graphics card (NVIDIA or Apple Silicon)"}
              </dd>
              <dt className="text-[var(--text-faint)]">AI runs on</dt>
              <dd className="text-[var(--text)]">
                {rec.accelerator.kind === "cuda" ? "Graphics card (CUDA)" : rec.accelerator.kind === "mps" ? "Apple GPU (Metal)" : "Processor (CPU)"}
                {rec.accelerator.potential ? " — once the AI packages are installed" : ""}
              </dd>
              <dt className="text-[var(--text-faint)]">Free disk</dt>
              <dd className="text-[var(--text)]">{gb(hw.diskFreeBytes)}</dd>
            </dl>
            <div className="rounded-[var(--radius)] border border-[var(--accent)] bg-[var(--accent-soft)] p-2.5 leading-relaxed">
              <p className="font-medium text-[var(--text)]">{rec.summary}</p>
              {rec.notes.length > 0 && (
                <ul className="mt-1 list-disc pl-4 text-[11px] text-[var(--text-dim)]">
                  {rec.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        )}

        {/* ---------- Setup ---------- */}
        {setup && (!setup.ready || setup.buildMismatch || (install && install.state !== "idle")) && (
          <section aria-label="Setup" className="flex flex-col gap-2">
            <H>Setup</H>
            {install?.state === "running" ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="ai-spinner" />
                  <span className="font-medium text-[var(--text)]">
                    Step {install.step + 1} of {install.steps.length}: {install.steps[install.step]}…
                  </span>
                  <span className="ml-auto">
                    <Button variant="danger" onClick={() => void mgr.cancelInstall()}>
                      Cancel
                    </Button>
                  </span>
                </div>
                <Bar fraction={install.steps.length ? install.step / install.steps.length : null} label="Installing AI packages" />
                <pre aria-label="Install log" className="max-h-28 overflow-auto rounded bg-[var(--surface-3)] p-1.5 text-[10px] leading-snug text-[var(--text-dim)]">
                  {install.log.slice(-8).join("\n")}
                </pre>
              </div>
            ) : install?.state === "done" ? (
              <p className="text-[var(--ok)]">
                ✓ AI packages installed.
                {install.restartRequired ? " Restart the AI server to use the new PyTorch build." : " The AI models are ready to download."}
              </p>
            ) : (
              <>
                {install?.state === "error" && install.error && (
                  <div className="flex flex-col gap-1">
                    <p className="text-[var(--danger)]">{install.error.message}</p>
                    {install.log.length > 0 && (
                      <pre className="max-h-28 overflow-auto rounded bg-[var(--surface-3)] p-1.5 text-[10px] leading-snug text-[var(--text-dim)]">
                        {install.log.slice(-8).join("\n")}
                      </pre>
                    )}
                  </div>
                )}
                <p className="leading-relaxed text-[var(--text-dim)]">
                  {setup.buildMismatch
                    ? "PyTorch is installed, but not the build that suits this computer."
                    : "The AI packages (PyTorch and friends) are not installed yet, so only the basic built-in tools work."}{" "}
                  Pick how to install them; the recommended option matches your hardware.
                </p>
                {!setup.virtualenv && (
                  <p className="text-[10.5px] text-[var(--text-faint)]">
                    Tip: the server is not running in a virtual environment; packages go into this Python installation.
                  </p>
                )}
                {setup.canInstall ? (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {setup.plans.map((p) => (
                      <div
                        key={p.id}
                        className={`flex flex-col gap-1.5 rounded-[var(--radius)] border p-2.5 ${
                          p.recommended ? "border-[var(--accent)]" : "border-[var(--border)]"
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-[var(--text)]">{p.label}</span>
                          {p.recommended && (
                            <Chip className="border-transparent bg-[var(--accent-soft)] text-[var(--accent)]">★ Recommended</Chip>
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--text-dim)]">{p.description}</p>
                        <span>
                          <Button variant={p.recommended ? "primary" : "default"} onClick={() => void mgr.install(p.id)}>
                            Install {p.label.split(" (")[0]}
                          </Button>
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[var(--text-dim)]">
                    <p>{setup.reason}</p>
                    <pre className="mt-1.5 overflow-x-auto rounded bg-[var(--surface-3)] p-1.5 text-[10.5px] text-[var(--text)]">
                      {`cd ai-server\npip install -r requirements-models.txt`}
                    </pre>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {/* ---------- Profile ---------- */}
        {mgr.supported && (
          <section aria-label="Default models" className="flex flex-col gap-2">
            <H>Default models</H>
            <SegmentedControl<ProfileName>
              label="Profile"
              value={profileValue}
              onChange={(p) => void mgr.setProfile(p)}
              options={[
                { value: "auto", label: rec ? `Automatic (${rec.profile})` : "Automatic", title: "Pick the best models for this computer" },
                { value: "lite", label: "Lite", title: PROFILE_HINT.lite },
                { value: "standard", label: "Standard", title: PROFILE_HINT.standard },
                { value: "quality", label: "Quality", title: PROFILE_HINT.quality },
              ]}
            />
            <p className="text-[11px] text-[var(--text-dim)]">
              {profileValue === "auto"
                ? "Each tool uses the best model that runs well here. Pick a model below to override it for one tool."
                : PROFILE_HINT[profileValue]}{" "}
              {rec && profileValue !== "auto" && profileValue !== rec.profile && (
                <span className="text-[var(--danger)]">This computer suits “{rec.profile}” better.</span>
              )}
            </p>
            {toFetch.length > 0 && (
              <div className="flex items-center gap-2">
                <Button
                  variant="primary"
                  disabled={!online || !canDownload}
                  title={canDownload ? undefined : "Install the AI packages first (Setup above)"}
                  onClick={() => toFetch.forEach((m) => void mgr.download(m.id))}
                >
                  <Icon name="sparkle" size={12} /> Download recommended models
                </Button>
                <span className="text-[10.5px] text-[var(--text-faint)]">
                  {toFetch.length} model{toFetch.length === 1 ? "" : "s"}
                  {toFetchBytes ? `, about ${formatBytes(toFetchBytes)}` : ""}
                </span>
              </div>
            )}
          </section>
        )}

        {/* ---------- Models ---------- */}
        <section aria-label="Models" className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <H>Models</H>
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
              Show
              <select
                value={filter}
                onChange={(e) => setFilter(e.target.value as Capability | "all")}
                className="rounded-[5px] border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[11px] text-[var(--text)]"
              >
                <option value="all">All tools</option>
                {CAPABILITIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {caps.map((cap) => {
            const entry = ai.catalog[cap.id];
            if (!entry || entry.models.length === 0) return null;
            const current = ai.modelFor(cap.id);
            return (
              <div key={cap.id} className="flex flex-col">
                <h4 className="mt-1 text-[11.5px] font-semibold text-[var(--text)]" title={cap.hint}>
                  {cap.label}
                </h4>
                <ul className="flex flex-col">
                  {entry.models.map((m) => (
                    <ModelRow
                      key={m.id}
                      model={m}
                      capability={cap.id}
                      inUse={current === m.id}
                      job={mgr.downloads[m.id]}
                      online={online}
                      canDownload={canDownload}
                      onUse={() => use(cap.id, m)}
                      onDownload={() => void mgr.download(m.id)}
                      onCancel={() => void mgr.cancelDownload(m.id)}
                      onDelete={() => void remove(m)}
                    />
                  ))}
                </ul>
              </div>
            );
          })}
          {online && Object.keys(ai.catalog).length === 0 && <p className="text-[var(--text-faint)]">No models reported by the server.</p>}
        </section>
      </div>
    </Modal>
  );
};

export default ModelManagerDialog;
