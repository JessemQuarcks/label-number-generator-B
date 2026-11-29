import { describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ModelManagerDialog from "./ModelManagerDialog";
import type { AiApi } from "../lib/ai/useAi";
import { useModelManager } from "../lib/ai/useModelManager";
import type { ModelManagerApi } from "../lib/ai/useModelManager";
import { HttpProvider, DEFAULT_ENDPOINT } from "../lib/ai/http";
import type { HardwareReport, ModelCatalog, ModelInfo, SetupStatus } from "../lib/ai/types";
import { DEFAULT_AI } from "../lib/workspace";

const GB = 1024 ** 3;

const model = (id: string, patch: Partial<ModelInfo> = {}): ModelInfo => ({
  id,
  name: id,
  capabilities: ["generate"],
  description: `${id} description`,
  license: "MIT",
  available: true,
  loaded: false,
  reason: null,
  size: "2 GB",
  sizeBytes: 2e9,
  tier: "lite",
  fit: "ok",
  fitNote: "Fine without a graphics card",
  recommended: false,
  download: { state: "missing", diskBytes: 0, repos: [`org/${id}`], job: null },
  ...patch,
});

const catalog: ModelCatalog = {
  generate: {
    default: "lcm",
    recommended: "lcm",
    models: [
      model("lcm", { name: "LCM Dreamshaper", recommended: true }),
      model("sdxl", { name: "SDXL", tier: "standard", fit: "too_heavy", fitNote: "Far too slow without a graphics card" }),
      model("sd15", {
        name: "SD 1.5",
        fit: "slow",
        download: { state: "ready", diskBytes: 2.7e9, repos: ["org/sd15"], job: null },
      }),
    ],
  },
  segment: {
    default: "grabcut",
    models: [model("grabcut", { name: "GrabCut", capabilities: ["segment"], tier: "basic", fit: "good", download: { state: "builtin", diskBytes: 0, repos: [], job: null } })],
  },
};

const hardware: HardwareReport = {
  hardware: {
    os: "Linux",
    arch: "x86_64",
    cpu: { name: "Test CPU", cores: 8 },
    ramBytes: 8 * GB,
    gpus: [],
    cudaDriver: null,
    appleSilicon: false,
    torch: { installed: false, version: null, build: null },
    diskFreeBytes: 100 * GB,
  },
  recommendation: {
    profile: "lite",
    profileText: "Lite",
    accelerator: { kind: "cpu", name: "Test CPU", memoryBytes: null, potential: true },
    summary: "No supported graphics card, 8 GB of memory: lightweight models are recommended.",
    notes: ["The AI packages are not installed yet."],
    models: {},
    capabilities: { generate: "lcm" },
  },
  profile: "lite",
  profileMode: "auto",
  device: "cpu",
};

const setup: SetupStatus = {
  ready: false,
  missing: ["torch"],
  torch: { installed: false, version: null, build: null },
  buildMismatch: false,
  canInstall: true,
  reason: null,
  virtualenv: true,
  plans: [{ id: "cpu", label: "CPU only (smallest)", description: "Any computer.", build: "cpu", approxBytes: 7e8, recommended: true }],
  recommendedPlan: "cpu",
  install: { state: "idle", plan: null, step: 0, steps: [], error: null, restartRequired: false, log: [] },
};

const fakeAi = (patch: Partial<AiApi> = {}): AiApi =>
  ({
    provider: {} as AiApi["provider"],
    status: "online",
    health: { status: "ok", version: "1.0.0", device: "cpu", profile: "lite", profileMode: "auto" },
    catalog,
    error: null,
    refresh: vi.fn(),
    reload: vi.fn(async () => undefined),
    can: () => true,
    modelFor: (cap) => catalog[cap]?.default ?? null,
    job: null,
    run: vi.fn(),
    cancel: vi.fn(),
    ...patch,
  }) as AiApi;

const fakeMgr = (patch: Partial<ModelManagerApi> = {}): ModelManagerApi => ({
  supported: true,
  hardware,
  setup,
  downloads: {},
  error: null,
  clearError: vi.fn(),
  working: false,
  refresh: vi.fn(),
  download: vi.fn(async () => undefined),
  cancelDownload: vi.fn(async () => undefined),
  deleteModel: vi.fn(async () => ({ affected: ["sd15"], freedBytes: 2.7e9 })),
  setProfile: vi.fn(async () => undefined),
  install: vi.fn(async () => undefined),
  cancelInstall: vi.fn(async () => undefined),
  ...patch,
});

const row = (name: RegExp) => screen.getByRole("listitem", { name });

describe("AI models dialog", () => {
  it("explains the computer and the recommendation", () => {
    render(<ModelManagerDialog ai={fakeAi()} mgr={fakeMgr()} prefs={DEFAULT_AI} onPrefs={vi.fn()} onClose={vi.fn()} />);
    const computer = screen.getByRole("region", { name: "This computer" });
    expect(within(computer).getByText(/Test CPU · 8 threads/)).toBeInTheDocument();
    expect(within(computer).getByText(/lightweight models are recommended/)).toBeInTheDocument();
    expect(within(computer).getByText(/once the AI packages are installed/)).toBeInTheDocument();
    expect(within(row(/LCM Dreamshaper/)).getByText("★ Recommended")).toBeInTheDocument();
    expect(within(row(/LCM Dreamshaper/)).getByText("In use")).toBeInTheDocument();
    expect(within(row(/SDXL/)).getByText("Too heavy")).toBeInTheDocument();
    expect(within(row(/SD 1.5/)).getByText(/Downloaded · 2.5 GB on disk/)).toBeInTheDocument();
    expect(within(row(/GrabCut/)).getByText(/Built in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Automatic (lite)" })).toHaveAttribute("aria-pressed", "true");
  });

  it("downloads, switches and deletes models", async () => {
    const mgr = fakeMgr();
    const onPrefs = vi.fn();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<ModelManagerDialog ai={fakeAi()} mgr={mgr} prefs={DEFAULT_AI} onPrefs={onPrefs} onClose={vi.fn()} />);

    await userEvent.click(within(row(/LCM Dreamshaper/)).getByRole("button", { name: "Download" }));
    expect(mgr.download).toHaveBeenCalledWith("lcm");

    // "Use" on a model that is not downloaded yet picks it and fetches it
    await userEvent.click(within(row(/SDXL/)).getByRole("button", { name: "Use" }));
    expect(onPrefs).toHaveBeenCalledWith({ models: { generate: "sdxl" } });
    expect(mgr.download).toHaveBeenCalledWith("sdxl");

    await userEvent.click(within(row(/SD 1.5/)).getByRole("button", { name: /Delete SD 1.5/ }));
    expect(window.confirm).toHaveBeenCalled();
    expect(mgr.deleteModel).toHaveBeenCalledWith("sd15");

    await userEvent.click(screen.getByRole("button", { name: /Download recommended models/ }));
    expect(mgr.download).toHaveBeenLastCalledWith("lcm");
  });

  it("shows download progress with a cancel button", async () => {
    const mgr = fakeMgr({
      downloads: {
        lcm: { id: "lcm", state: "downloading", progress: 0.5, doneBytes: 1 * GB, totalBytes: 2 * GB, message: null, error: null },
      },
    });
    render(<ModelManagerDialog ai={fakeAi()} mgr={mgr} prefs={DEFAULT_AI} onPrefs={vi.fn()} onClose={vi.fn()} />);
    const lcm = row(/LCM Dreamshaper/);
    expect(within(lcm).getByRole("progressbar", { name: /Downloading LCM/ })).toHaveAttribute("aria-valuenow", "50");
    expect(within(lcm).getByText("1.0 GB / 2.0 GB")).toBeInTheDocument();
    await userEvent.click(within(lcm).getByRole("button", { name: "Cancel" }));
    expect(mgr.cancelDownload).toHaveBeenCalledWith("lcm");
  });

  it("installs the AI packages and switches profiles", async () => {
    const mgr = fakeMgr();
    render(<ModelManagerDialog ai={fakeAi()} mgr={mgr} prefs={DEFAULT_AI} onPrefs={vi.fn()} onClose={vi.fn()} />);
    const setupRegion = screen.getByRole("region", { name: "Setup" });
    expect(within(setupRegion).getByText("★ Recommended")).toBeInTheDocument();
    await userEvent.click(within(setupRegion).getByRole("button", { name: "Install CPU only" }));
    expect(mgr.install).toHaveBeenCalledWith("cpu");

    await userEvent.click(screen.getByRole("button", { name: "Standard" }));
    expect(mgr.setProfile).toHaveBeenCalledWith("standard");
  });

  it("asks for the AI packages before downloading", () => {
    const mgr = fakeMgr({ setup: { ...setup, missing: ["torch", "huggingface_hub"] } });
    render(<ModelManagerDialog ai={fakeAi()} mgr={mgr} prefs={DEFAULT_AI} onPrefs={vi.fn()} onClose={vi.fn()} />);
    expect(within(row(/LCM Dreamshaper/)).getByRole("button", { name: "Download" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Download recommended models/ })).toBeDisabled();
  });

  it("shows a running install with its log", () => {
    const running = fakeMgr({
      setup: {
        ...setup,
        install: { ...setup.install, state: "running", step: 1, steps: ["Installing PyTorch", "Installing the model libraries"], log: ["Collecting diffusers"] },
      },
    });
    render(<ModelManagerDialog ai={fakeAi()} mgr={running} prefs={DEFAULT_AI} onPrefs={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByText(/Step 2 of 2: Installing the model libraries/)).toBeInTheDocument();
    expect(screen.getByLabelText("Install log")).toHaveTextContent("Collecting diffusers");
  });
});

describe("model manager hook", () => {
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));

  it("calls the management routes", async () => {
    const calls: string[] = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${url.replace(DEFAULT_ENDPOINT, "")}`);
      return json({});
    });
    const p = new HttpProvider(DEFAULT_ENDPOINT, fetcher as unknown as typeof fetch);
    await p.download("sd15");
    await p.cancelDownload("sd15");
    await p.deleteModel("sd15");
    await p.setProfile("lite");
    await p.install("cpu");
    await p.cancelInstall();
    expect(calls).toEqual([
      "POST /api/models/sd15/download",
      "DELETE /api/models/sd15/download",
      "DELETE /api/models/sd15/files",
      "POST /api/profile",
      "POST /api/setup/install",
      "DELETE /api/setup/install",
    ]);
    expect(JSON.parse(String(fetcher.mock.calls[3][1]?.body))).toEqual({ profile: "lite" });
  });

  it("loads hardware and re-reads the models when a download finishes", async () => {
    let dlState = "downloading";
    const fetcher = vi.fn((url: string) => {
      if (url.endsWith("/api/hardware")) return json(hardware);
      if (url.endsWith("/api/setup")) return json(setup);
      if (url.endsWith("/api/downloads"))
        return json({ downloads: [{ id: "lcm", state: dlState, progress: 0.3, doneBytes: 1, totalBytes: 3, message: null, error: null }] });
      return json({ error: { code: "not_found", message: "nope" } }, 404);
    });
    const provider = new HttpProvider(DEFAULT_ENDPOINT, fetcher as unknown as typeof fetch);
    const ai = fakeAi({ provider });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { result } = renderHook(() => useModelManager(ai));
    await waitFor(() => expect(result.current.supported).toBe(true));
    expect(result.current.hardware?.recommendation.profile).toBe("lite");
    expect(result.current.downloads.lcm.state).toBe("downloading");
    expect(result.current.working).toBe(true);

    dlState = "done";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    await waitFor(() => expect(result.current.downloads.lcm.state).toBe("done"));
    await waitFor(() => expect(ai.reload).toHaveBeenCalled());
    vi.useRealTimers();
  });

  it("stays quiet with an older server", async () => {
    const fetcher = vi.fn(() => json({ error: { code: "not_found", message: "nope" } }, 404));
    const ai = fakeAi({ provider: new HttpProvider(DEFAULT_ENDPOINT, fetcher as unknown as typeof fetch) });
    const { result } = renderHook(() => useModelManager(ai));
    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    expect(result.current.supported).toBe(false);
    expect(result.current.error).toBeNull();
  });
});
