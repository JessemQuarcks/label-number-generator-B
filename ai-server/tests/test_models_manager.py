"""Hardware detection, recommendations, downloads and package setup."""

import os
import sys
import textwrap
import time

import pytest
from fastapi.testclient import TestClient

from label_ai import CAPABILITIES, downloads as D, installer as I
from label_ai.hardware import parse_cuda_version, parse_nvidia_query
from label_ai.recommend import ModelMeta, model_fit, recommend
from label_ai.registry import Registry, load_config, parse_size
from label_ai.server import create_app

from .conftest import FAKE_HW, GiB, fake_hardware, test_config

# --------------------------------------------------------------------------- hardware parsing


def test_parse_nvidia_smi():
    gpus = parse_nvidia_query("NVIDIA GeForce RTX 3060, 12288, 560.94\nNVIDIA A100, 81920, 550.1\n")
    assert gpus[0] == {"name": "NVIDIA GeForce RTX 3060", "vendor": "nvidia", "vramBytes": 12 * GiB,
                       "driver": "560.94"}
    assert gpus[1]["vramBytes"] == 80 * GiB
    assert parse_nvidia_query("") == []
    assert parse_cuda_version("| NVIDIA-SMI 560.94   Driver Version: 560.94   CUDA Version: 12.6  |") == "12.6"
    assert parse_cuda_version("nothing") is None


def test_parse_size():
    assert parse_size("690 MB + 375 MB") == 1_065_000_000
    assert parse_size("34 GB") == 34_000_000_000
    assert parse_size(None) is None and parse_size("–") is None


# --------------------------------------------------------------------------- recommendations


def _hw(ram_gb, gpu_gb=None, apple=False, torch=False, build=None):
    gpus = [{"vendor": "nvidia", "name": "Test GPU", "vramBytes": int(gpu_gb * GiB)}] if gpu_gb else []
    return {**FAKE_HW, "ramBytes": int(ram_gb * GiB), "gpus": gpus, "appleSilicon": apple,
            "torch": {"installed": torch, "build": build}}


def _real_metas():
    reg = Registry(load_config(), device="cpu", hardware=fake_hardware)
    return [e.meta() for e in reg.entries.values()]


@pytest.mark.parametrize("hw,device,profile,generate", [
    (_hw(8), None, "lite", "lcm-dreamshaper"),                  # laptop, packages not installed yet
    (_hw(32, 12), "cuda", "standard", "sdxl"),                   # mid-range GPU
    (_hw(16, 4), "cuda", "lite", "lcm-dreamshaper"),             # small GPU
    (_hw(128, 80), "cuda", "quality", "flux-schnell"),           # big GPU
    (_hw(16, apple=True), "mps", "lite", "lcm-dreamshaper"),     # Apple Silicon 16 GB
])
def test_recommend_profiles(hw, device, profile, generate):
    rec = recommend(hw, _real_metas(), CAPABILITIES, device=device)
    assert rec["profile"] == profile
    assert rec["capabilities"]["generate"] == generate
    assert rec["models"][generate]["recommended"]
    # never recommend something that does not fit
    for cap, model_id in rec["capabilities"].items():
        if model_id:
            assert rec["models"][model_id]["fit"] != "too_heavy", (cap, model_id)


def test_recommend_cpu_prefers_light_models():
    rec = recommend(_hw(8), _real_metas(), CAPABILITIES, device="cpu")
    assert rec["models"]["flux-schnell"]["fit"] == "too_heavy"
    assert rec["models"]["sdxl"]["fit"] == "too_heavy"
    assert rec["capabilities"]["subject"] == "birefnet-lite"
    assert rec["capabilities"]["segment_text"] == "clipseg"
    assert rec["accelerator"]["kind"] == "cpu"


def test_recommend_tiny_machine_has_no_generator():
    rec = recommend(_hw(4), _real_metas(), CAPABILITIES, device="cpu")
    assert rec["capabilities"]["generate"] is None
    assert any("4 GB" in n for n in rec["notes"])


def test_recommend_notes_cpu_torch_on_nvidia():
    rec = recommend(_hw(16, 12, torch=True, build="cpu"), _real_metas(), CAPABILITIES, device="cpu")
    assert rec["accelerator"]["kind"] == "cpu"
    assert any("CPU-only build" in n for n in rec["notes"])


def test_model_fit_offload_levels():
    m = ModelMeta("x", ["generate"], tier="standard", ram_gb=14, vram_gb=12, offload_vram_gb=6)
    gpu = lambda gb: {"kind": "cuda", "name": "g", "memoryGb": gb}  # noqa: E731
    assert model_fit(m, gpu(16), 32)[0] == "good"
    assert model_fit(m, gpu(8), 32)[0] == "ok"
    assert model_fit(m, gpu(4), 32)[0] == "slow"
    assert model_fit(m, gpu(4), 8)[0] == "too_heavy"
    assert model_fit(ModelMeta("c", ["segment"], builtin=True), gpu(0), 1)[0] == "good"


def test_auto_profile_defaults():
    reg = Registry(load_config(), device="cpu", hardware=lambda: _hw(32, 12))
    assert reg.profile_mode == "auto" and reg.profile == "standard"
    reg.set_profile("quality")
    assert reg.profile_mode == "manual" and reg.profile == "quality"
    reg.set_profile("auto")
    assert reg.profile == "standard"


# --------------------------------------------------------------------------- file selection


def test_select_files_diffusers_layout():
    files = [
        "model_index.json", "unet/config.json", "unet/diffusion_pytorch_model.safetensors",
        "unet/diffusion_pytorch_model.fp16.safetensors", "unet/diffusion_pytorch_model.non_ema.bin",
        "v1-5-pruned.ckpt", "v1-5-pruned.safetensors", "safety_checker/model.safetensors",
        "vae_decoder/openvino_model.bin", "extra_vae/diffusion_pytorch_model.safetensors",
        "text_encoder/model.fp16-00001-of-00002.safetensors", "text_encoder/model.fp16-00002-of-00002.safetensors",
        "README.md", "sample.png",
    ]
    got = D.select_files(files, variant="fp16", skip_dirs=["safety_checker"],
                         components={"unet", "text_encoder", "safety_checker"})
    assert got == sorted([
        "model_index.json", "unet/config.json", "unet/diffusion_pytorch_model.fp16.safetensors",
        "text_encoder/model.fp16-00001-of-00002.safetensors", "text_encoder/model.fp16-00002-of-00002.safetensors",
    ])


def test_select_files_transformers_layout():
    files = ["config.json", "model.safetensors", "pytorch_model.bin", "tf_model.h5", "flax_model.msgpack"]
    assert D.select_files(files) == ["config.json", "model.safetensors"]
    assert D.select_files(["config.json", "weights.pt"]) == ["config.json", "weights.pt"]
    assert D.select_files(files, explicit=["big-lama.pt"]) == ["big-lama.pt"]
    assert D.pipeline_components({"_class_name": "X", "unet": ["diffusers", "U"], "safety_checker": [None, None]}) \
        == {"unet"}


# --------------------------------------------------------------------------- downloads


HUB_STUB = textwrap.dedent('''
    """A fake Hugging Face Hub: repo org/m with a safetensors and a bin copy of the weights."""
    import os
    from pathlib import Path
    from types import SimpleNamespace

    FILES = {"org/m": {"config.json": 10, "model.safetensors": 3000, "pytorch_model.bin": 3000},
             "org/gated": {"config.json": 10}}

    class HfApi:
        def model_info(self, repo, revision=None, files_metadata=False):
            return SimpleNamespace(sha="sha1", siblings=[SimpleNamespace(rfilename=k, size=v)
                                                         for k, v in FILES[repo].items()])

    def hf_hub_download(repo, filename, revision=None, cache_dir=None):
        if repo == "org/gated":
            raise RuntimeError("401 Client Error: Cannot access gated repo")
        root = Path(cache_dir or os.environ["HF_HUB_CACHE"]) / ("models--" + repo.replace("/", "--"))
        (root / "blobs").mkdir(parents=True, exist_ok=True)
        blob = root / "blobs" / filename
        blob.write_bytes(b"x" * FILES[repo][filename])
        snap = root / "snapshots" / (revision or "sha1") / filename
        snap.parent.mkdir(parents=True, exist_ok=True)
        snap.write_bytes(blob.read_bytes())
        return str(snap)
''')


@pytest.fixture
def hub(tmp_path, monkeypatch):
    """Point the cache and the manifests at tmp_path and install the fake Hub (also for the child process)."""
    stub = tmp_path / "stub" / "huggingface_hub"
    stub.mkdir(parents=True)
    (stub / "__init__.py").write_text(HUB_STUB)
    monkeypatch.syspath_prepend(str(tmp_path / "stub"))
    monkeypatch.delitem(sys.modules, "huggingface_hub", raising=False)
    monkeypatch.setenv("PYTHONPATH", os.pathsep.join([str(tmp_path / "stub"), os.environ.get("PYTHONPATH", "")]))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    monkeypatch.setattr("label_ai.registry._spec_cache", {"huggingface_hub": True})
    return tmp_path / "hub"


def _hub_client(cache):
    cfg = test_config()
    cfg["models"]["hubbed"] = {"adapter": "fake_slow", "license": "MIT", "capabilities": ["generate"],
                               "repo": "org/m", "ram_gb": 1}
    cfg["models"]["gated"] = {"adapter": "fake_slow", "license": "MIT", "capabilities": ["generate"],
                              "repo": "org/gated", "ram_gb": 1}
    reg = Registry(cfg, device="cpu", hardware=fake_hardware)
    app = create_app(reg, downloads=D.DownloadManager(reg, cache=cache))
    return TestClient(app, base_url="http://localhost")


def _wait_download(client, model_id, timeout=20.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        items = {d["id"]: d for d in client.get("/api/downloads").json()["downloads"]}
        if items.get(model_id, {}).get("state") in ("done", "error", "cancelled"):
            return items[model_id]
        time.sleep(0.05)
    raise AssertionError(f"download of {model_id} did not finish")


def _model(client, model_id):
    caps = client.get("/api/models").json()["capabilities"]
    return next(m for c in caps.values() for m in c["models"] if m["id"] == model_id)


def test_download_and_delete_model(hub):
    with _hub_client(hub) as c:
        assert _model(c, "hubbed")["download"]["state"] == "missing"
        r = c.post("/api/models/hubbed/download")
        assert r.status_code == 202
        done = _wait_download(c, "hubbed")
        assert done["state"] == "done" and done["progress"] == 1.0 and done["totalBytes"] == 3010
        info = _model(c, "hubbed")["download"]
        assert info["state"] == "ready" and info["diskBytes"] == 3010  # the .bin copy was skipped
        r = c.delete("/api/models/hubbed/files")
        assert r.status_code == 200 and r.json()["freedBytes"] == 3010
        assert _model(c, "hubbed")["download"]["state"] == "missing"


def test_download_gated_repo_explains(hub):
    with _hub_client(hub) as c:
        c.post("/api/models/gated/download")
        out = _wait_download(c, "gated")
        assert out["state"] == "error" and out["error"]["code"] == "gated"
        assert "hf auth login" in out["error"]["message"]


def test_download_errors(client):
    r = client.post("/api/models/grabcut/download")  # classical: nothing to download
    assert r.status_code == 409
    assert client.delete("/api/models/nope/files").status_code == 404
    assert client.delete("/api/models/grabcut/download").status_code == 404
    assert client.get("/api/downloads").json() == {"downloads": []}


# --------------------------------------------------------------------------- hardware / profile API


def test_hardware_endpoint(client):
    body = client.get("/api/hardware").json()
    assert body["hardware"]["ramBytes"] == 16 * GiB
    rec = body["recommendation"]
    assert rec["profile"] == "lite" and rec["accelerator"]["kind"] == "cpu"
    assert set(rec["capabilities"]) == set(CAPABILITIES)
    assert body["profileMode"] == "manual"


def test_profile_endpoint(client):
    r = client.post("/api/profile", json={"profile": "lite"})
    assert r.json() == {"profile": "lite", "profileMode": "manual"}
    assert client.get("/api/health").json()["profile"] == "lite"
    r = client.post("/api/profile", json={"profile": "auto"})
    assert r.json() == {"profile": "lite", "profileMode": "auto"}
    assert client.post("/api/profile", json={"profile": "turbo"}).status_code == 400
    assert client.post("/api/profile", json={}).status_code == 400


def test_cross_site_writes_refused(client):
    r = client.post("/api/profile", json={"profile": "lite"}, headers={"Origin": "https://evil.example.com"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden"
    r = client.post("/api/profile", json={"profile": "lite"}, headers={"Origin": "http://localhost:5173"})
    assert r.status_code == 200
    r = client.post("/api/profile", json={"profile": "lite"}, headers={"Origin": "https://labels.example.com"})
    assert r.status_code == 200
    # reads stay open (CORS already keeps foreign pages from reading the answer)
    assert client.get("/api/health", headers={"Origin": "https://evil.example.com"}).status_code == 200


# --------------------------------------------------------------------------- setup


def test_install_plans_and_commands():
    assert I.cuda_tag("12.8") == "cu128" and I.cuda_tag("13.0") == "cu128" and I.cuda_tag("12.4") == "cu124"
    assert I.cuda_tag("11.8") == "cu118" and I.cuda_tag("11.2") is None and I.cuda_tag(None) is None
    plans = I.plans({"gpus": [{"vendor": "nvidia", "name": "RTX"}], "cudaDriver": "12.6"}, platform="linux")
    assert [p["id"] for p in plans] == ["cuda", "cpu"] and plans[0]["recommended"]
    assert plans[0]["torchIndex"].endswith("/cu126") and plans[1]["torchIndex"].endswith("/cpu")
    assert [p["id"] for p in I.plans({"gpus": []}, platform="linux")] == ["cpu"]
    assert [p["id"] for p in I.plans({"gpus": []}, platform="darwin")] == ["mac"]
    # switching from the CPU build to CUDA uninstalls first (pip would think torch is satisfied)
    steps = I.commands(plans[0], {"torch": {"installed": True, "build": "cpu"}}, python="py")
    assert steps[0][1][:4] == ["py", "-m", "pip", "uninstall"]
    assert "--index-url" in steps[1][1] and steps[2][1][-2] == "-r"
    assert len(I.commands(plans[1], {"torch": {"installed": False}}, python="py")) == 2


def test_setup_endpoint_shape(client):
    body = client.get("/api/setup").json()
    assert {"ready", "missing", "torch", "buildMismatch", "canInstall", "reason", "virtualenv", "plans",
            "recommendedPlan", "install"} <= set(body)
    assert body["recommendedPlan"] == body["plans"][0]["id"]
    assert body["install"]["state"] == "idle"
    assert client.post("/api/setup/install", json={}).status_code == 400


def test_installer_runs_steps_and_refreshes(monkeypatch):
    refreshed = []
    inst = I.Installer(fake_hardware, on_done=lambda: refreshed.append(True))
    monkeypatch.setattr(inst, "can_install", lambda: (True, None))
    monkeypatch.setattr(I, "commands", lambda plan, hw, python, requirements: [
        ("Say hello", [sys.executable, "-c", "print('hello from pip')"])])
    status = inst.start(I.plans(fake_hardware())[0]["id"])
    assert status["state"] == "running" and status["steps"] == ["Say hello"]
    deadline = time.monotonic() + 10
    while inst.status()["state"] == "running" and time.monotonic() < deadline:
        time.sleep(0.05)
    out = inst.status()
    assert out["state"] == "done" and refreshed == [True]
    assert any("hello from pip" in line for line in out["log"])
    with pytest.raises(Exception):
        inst.start("no-such-plan")


def test_installer_reports_failure(monkeypatch):
    inst = I.Installer(fake_hardware)
    monkeypatch.setattr(inst, "can_install", lambda: (True, None))
    monkeypatch.setattr(I, "commands", lambda plan, hw, python, requirements: [
        ("Fail", [sys.executable, "-c", "import sys; print('error: externally-managed-environment'); sys.exit(1)"])])
    inst.start(I.plans(fake_hardware())[0]["id"])
    deadline = time.monotonic() + 10
    while inst.status()["state"] == "running" and time.monotonic() < deadline:
        time.sleep(0.05)
    out = inst.status()
    assert out["state"] == "error" and "virtual environment" in out["error"]["message"]
