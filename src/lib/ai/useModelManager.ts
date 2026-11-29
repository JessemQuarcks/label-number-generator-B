import { useCallback, useEffect, useRef, useState } from "react";
import type { AiApi } from "./useAi";
import type { DownloadJob, HardwareReport, ModelManager, ProfileName, SetupStatus } from "./types";
import { isModelManager } from "./types";

export interface ModelManagerApi {
  /** The server can manage models (older servers can't). */
  supported: boolean;
  hardware: HardwareReport | null;
  setup: SetupStatus | null;
  /** Live download jobs by model id. */
  downloads: Record<string, DownloadJob>;
  /** Last failed action, for the dialog. */
  error: string | null;
  clearError: () => void;
  /** A download or an installation is running. */
  working: boolean;
  refresh: () => void;
  download: (model: string) => Promise<void>;
  cancelDownload: (model: string) => Promise<void>;
  deleteModel: (model: string) => Promise<{ affected: string[]; freedBytes: number } | null>;
  setProfile: (profile: ProfileName) => Promise<void>;
  install: (plan: string) => Promise<void>;
  cancelInstall: () => Promise<void>;
}

/** How often to poll while something downloads or installs. */
export const POLL_MS = 1000;

const activeJob = (j: DownloadJob) => j.state === "planning" || j.state === "downloading";
const message = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/**
 * The editor's side of model management: what this computer is, what the
 * server recommends, and downloads / package installs with live progress.
 * When a download or install finishes, the model list is re-read so the
 * pickers and the AI tools see the new models straight away.
 */
export const useModelManager = (ai: AiApi): ModelManagerApi => {
  const manager: ModelManager | null = isModelManager(ai.provider) ? ai.provider : null;
  const online = ai.status === "online";
  const [supported, setSupported] = useState(false);
  const [hardware, setHardware] = useState<HardwareReport | null>(null);
  const [setup, setSetup] = useState<SetupStatus | null>(null);
  const [downloads, setDownloads] = useState<Record<string, DownloadJob>>({});
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const { reload } = ai;

  // Hardware, setup and downloads whenever the server (re)connects.
  useEffect(() => {
    if (!manager || !online) {
      setSupported(false);
      setHardware(null);
      setSetup(null);
      setDownloads({});
      return;
    }
    const abort = new AbortController();
    void (async () => {
      try {
        const [hw, st, dl] = await Promise.all([
          manager.hardware(abort.signal),
          manager.setup(abort.signal),
          manager.downloads(abort.signal),
        ]);
        if (abort.signal.aborted) return;
        if (!hw?.recommendation || !hw.hardware || !st?.install || !Array.isArray(dl)) {
          setSupported(false); // not a server that speaks this API
          return;
        }
        setHardware(hw);
        setSetup(st);
        setDownloads(Object.fromEntries(dl.map((d) => [d.id, d])));
        setSupported(true);
      } catch {
        if (!abort.signal.aborted) setSupported(false); // an older server without these routes
      }
    })();
    return () => abort.abort();
  }, [manager, online, nonce]);

  const installing = setup?.install.state === "running";
  const downloading = Object.values(downloads).some(activeJob);
  const working = installing || downloading;

  // Poll while something runs; when it finishes, re-read what the server can do.
  const previous = useRef({ downloading: new Set<string>(), installing: false });
  useEffect(() => {
    if (!manager || !supported || !working) return;
    const timer = window.setInterval(async () => {
      try {
        const [dl, st] = await Promise.all([manager.downloads(), installing ? manager.setup() : Promise.resolve(null)]);
        setDownloads(Object.fromEntries(dl.map((d) => [d.id, d])));
        if (st) setSetup(st);
      } catch {
        // The connection check in useAi reports a lost server.
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [manager, supported, working, installing]);

  useEffect(() => {
    const now = new Set(Object.values(downloads).filter(activeJob).map((d) => d.id));
    const finished = [...previous.current.downloading].some((id) => !now.has(id));
    const installDone = previous.current.installing && !installing;
    previous.current = { downloading: now, installing };
    if (installDone) {
      setNonce((n) => n + 1); // hardware / setup change once PyTorch is in
      void reload();
    } else if (finished) {
      void reload();
    }
  }, [downloads, installing, reload]);

  const act = useCallback(async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(message(e));
      return null;
    }
  }, []);

  const download = useCallback(
    async (model: string) => {
      if (!manager) return;
      const job = await act(() => manager.download(model));
      if (job) setDownloads((d) => ({ ...d, [model]: job }));
    },
    [manager, act]
  );

  const cancelDownload = useCallback(
    async (model: string) => {
      if (!manager) return;
      const job = await act(() => manager.cancelDownload(model));
      if (job) setDownloads((d) => ({ ...d, [model]: job }));
    },
    [manager, act]
  );

  const deleteModel = useCallback(
    async (model: string) => {
      if (!manager) return null;
      const out = await act(() => manager.deleteModel(model));
      if (out) {
        setDownloads((d) => {
          const next = { ...d };
          for (const id of out.affected) delete next[id];
          return next;
        });
        await reload();
      }
      return out;
    },
    [manager, act, reload]
  );

  const setProfile = useCallback(
    async (profile: ProfileName) => {
      if (!manager) return;
      if (await act(() => manager.setProfile(profile))) {
        await reload();
        setNonce((n) => n + 1);
      }
    },
    [manager, act, reload]
  );

  const install = useCallback(
    async (plan: string) => {
      if (!manager) return;
      const status = await act(() => manager.install(plan));
      if (status) setSetup((s) => (s ? { ...s, install: status } : s));
    },
    [manager, act]
  );

  const cancelInstall = useCallback(async () => {
    if (!manager) return;
    const status = await act(() => manager.cancelInstall());
    if (status) setSetup((s) => (s ? { ...s, install: status } : s));
  }, [manager, act]);

  return {
    supported: supported && !!manager,
    hardware,
    setup,
    downloads,
    error,
    clearError: () => setError(null),
    working,
    refresh: () => setNonce((n) => n + 1),
    download,
    cancelDownload,
    deleteModel,
    setProfile,
    install,
    cancelInstall,
  };
};
