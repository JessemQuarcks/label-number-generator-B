"""Turn the hardware report into model recommendations.

Every model in ``models.toml`` carries a few hints:

* ``tier``      basic | lite | standard | quality - its place on the quality ladder
* ``ram_gb``    memory it needs on the CPU (or when a diffusion model offloads to RAM)
* ``vram_gb``   graphics memory it needs to run fully on the GPU (defaults to ``min_vram_gb``)
* ``cpu_speed`` fast | ok | slow | impractical without a GPU

From those and the machine we rate each model (``fit``):

* ``good``      runs comfortably
* ``ok``        runs at a usable speed (CPU, or GPU with model offload)
* ``slow``      works but slowly (CPU diffusion, sequential offload)
* ``too_heavy`` not enough memory, or so slow it is pointless

and recommend, per capability, the highest-tier model that fits ``good``/``ok``; failing that
the best ``slow`` one. Everything here is a pure function so it is easy to test.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable

GiB = 1024**3

TIERS = ("basic", "lite", "standard", "quality")
FITS = ("too_heavy", "slow", "ok", "good")
CPU_SPEEDS = ("fast", "ok", "slow", "impractical")

# Leave room for the OS, the browser and the editor itself.
RAM_HEADROOM = 0.85
# Apple Silicon: the GPU may use roughly this share of the unified memory.
MPS_SHARE = 0.65

PROFILE_TEXT = {
    "lite": "Lite: small models that run on the CPU or a small graphics card",
    "standard": "Standard: full-size models for a mid-range graphics card (8-16 GB)",
    "quality": "Quality: the largest models, for a 24 GB+ graphics card",
}


@dataclass
class ModelMeta:
    id: str
    capabilities: list[str]
    tier: str = "lite"
    ram_gb: float | None = None
    vram_gb: float | None = None
    offload_vram_gb: float | None = None
    """Diffusion models can offload to system RAM; below this they offload layer by layer."""
    cpu_speed: str = "ok"
    builtin: bool = False
    """Classical models: no download, no torch, always fine."""
    extra: dict[str, Any] = field(default_factory=dict)


def _gb(n: float | None) -> str:
    if n is None:
        return "?"
    return f"{n:.0f}" if n >= 10 or abs(n - round(n)) < 0.05 else f"{n:.1f}"


# --------------------------------------------------------------------------- accelerator


def accelerator(hw: dict[str, Any], device: str | None = None, cuda_vram_gb: float | None = None) -> dict[str, Any]:
    """What the models will run on.

    ``device`` is the server's device when PyTorch is installed (``cuda`` / ``mps`` / ``cpu``);
    ``None`` means it is not installed yet, so we judge by what the hardware *could* do once
    the right packages are in (``potential``).
    """
    ram = hw.get("ramBytes")
    ram_gb = ram / GiB if ram else None
    nvidia = [g for g in hw.get("gpus") or [] if g.get("vendor") == "nvidia"]
    best = max(nvidia, key=lambda g: g.get("vramBytes") or 0) if nvidia else None
    potential = device is None

    if device == "cuda" or (potential and best is not None):
        vram = (best or {}).get("vramBytes")
        vram_gb = vram / GiB if vram else cuda_vram_gb
        return {"kind": "cuda", "name": (best or {}).get("name") or "NVIDIA GPU", "memoryGb": vram_gb or 0.0,
                "potential": potential}
    if device == "mps" or (potential and hw.get("appleSilicon")):
        return {"kind": "mps", "name": "Apple Silicon GPU", "memoryGb": (ram_gb or 0.0) * MPS_SHARE,
                "potential": potential}
    return {"kind": "cpu", "name": (hw.get("cpu") or {}).get("name") or "CPU", "memoryGb": 0.0,
            "potential": potential}


def pick_profile(acc: dict[str, Any], ram_gb: float | None) -> str:
    mem = acc.get("memoryGb") or 0.0
    if acc["kind"] == "cuda":
        if mem >= 22 and (ram_gb or 0) >= 30:
            return "quality"
        if mem >= 7.5:
            return "standard"
        return "lite"
    if acc["kind"] == "mps":
        return "standard" if mem >= 14 else "lite"
    return "lite"


# --------------------------------------------------------------------------- per model


def model_fit(m: ModelMeta, acc: dict[str, Any], ram_gb: float | None) -> tuple[str, str]:
    """``(fit, short human note)`` for one model on this machine."""
    if m.builtin:
        return "good", "Built in: no download, runs anywhere"
    usable_ram = ram_gb * RAM_HEADROOM if ram_gb else None
    ram_need = m.ram_gb or 0.0
    ram_ok = usable_ram is None or ram_need <= usable_ram

    if acc["kind"] == "cuda":
        vram = acc.get("memoryGb") or 0.0
        need = m.vram_gb if m.vram_gb is not None else ram_need
        if need <= vram:
            return "good", f"Runs fully on the graphics card ({_gb(need)} of {_gb(vram)} GB)"
        if m.offload_vram_gb is not None and ram_ok:
            if m.offload_vram_gb <= vram:
                return "ok", f"Needs {_gb(need)} GB on the graphics card; shares the work with system memory (slower)"
            return "slow", f"Needs {_gb(need)} GB on the graphics card; runs with heavy offloading (slow)"
        if not ram_ok:
            return "too_heavy", f"Needs about {_gb(max(need, ram_need))} GB of memory"
        return "too_heavy", f"Needs about {_gb(need)} GB of graphics memory; this card has {_gb(vram)} GB"

    if acc["kind"] == "mps":
        mem = acc.get("memoryGb") or 0.0
        need = m.vram_gb if m.vram_gb is not None else ram_need
        if need <= mem:
            return "good", "Runs on the Apple GPU"
        return "too_heavy", f"Needs about {_gb(need)} GB of GPU memory; this Mac can spare about {_gb(mem)} GB"

    # CPU only
    if not ram_ok:
        return "too_heavy", f"Needs about {_gb(ram_need)} GB of memory; this computer has {_gb(ram_gb)} GB"
    speed = m.cpu_speed if m.cpu_speed in CPU_SPEEDS else "ok"
    return {
        "fast": ("good", "Fast without a graphics card"),
        "ok": ("ok", "Fine without a graphics card"),
        "slow": ("slow", "Works, but slow without a graphics card"),
        "impractical": ("too_heavy", "Far too slow without a graphics card"),
    }[speed]


def _rank_key(m: ModelMeta, fit: str, index: int) -> tuple:
    usable = fit in ("good", "ok")
    tier = TIERS.index(m.tier) if m.tier in TIERS else 1
    # usable models first, best tier first; built-in classical ones are the usable fallback
    return (1 if usable else 0, tier if usable else 0, FITS.index(fit), -index)


# --------------------------------------------------------------------------- all together


def recommend(
    hw: dict[str, Any],
    models: Iterable[ModelMeta],
    capabilities: Iterable[str],
    *,
    device: str | None = None,
    cuda_vram_gb: float | None = None,
) -> dict[str, Any]:
    models = list(models)
    ram = hw.get("ramBytes")
    ram_gb = ram / GiB if ram else None
    acc = accelerator(hw, device, cuda_vram_gb)
    profile = pick_profile(acc, ram_gb)

    fits = {m.id: model_fit(m, acc, ram_gb) for m in models}
    ranking: dict[str, list[str]] = {}
    chosen: dict[str, str | None] = {}
    for cap in capabilities:
        serving = [(i, m) for i, m in enumerate(models) if cap in m.capabilities]
        serving.sort(key=lambda im: _rank_key(im[1], fits[im[1].id][0], im[0]), reverse=True)
        ranking[cap] = [m.id for _, m in serving]
        chosen[cap] = next((m.id for _, m in serving if fits[m.id][0] != "too_heavy"), None)
    recommended = {mid for mid in chosen.values() if mid}

    return {
        "profile": profile,
        "profileText": PROFILE_TEXT[profile],
        "accelerator": {"kind": acc["kind"], "name": acc["name"],
                        "memoryBytes": int(acc["memoryGb"] * GiB) if acc["memoryGb"] else None,
                        "potential": acc["potential"]},
        "summary": _summary(acc, ram_gb, profile),
        "notes": _notes(hw, acc, ram_gb, device),
        "models": {mid: {"fit": f, "note": note, "recommended": mid in recommended} for mid, (f, note) in fits.items()},
        "capabilities": chosen,
        "ranking": ranking,
    }


def _summary(acc: dict[str, Any], ram_gb: float | None, profile: str) -> str:
    ram = f"{_gb(ram_gb)} GB of memory" if ram_gb else "unknown memory"
    if acc["kind"] == "cuda":
        what = f"{acc['name']} with {_gb(acc['memoryGb'])} GB and {ram}"
    elif acc["kind"] == "mps":
        what = f"Apple Silicon with {ram} (shared with the GPU)"
    else:
        what = f"No supported graphics card, {ram}"
    advice = {
        "lite": "lightweight models are recommended",
        "standard": "full-size models run well",
        "quality": "the largest models run well",
    }[profile]
    return f"{what}: {advice}."


def _notes(hw: dict[str, Any], acc: dict[str, Any], ram_gb: float | None, device: str | None) -> list[str]:
    notes: list[str] = []
    torch = hw.get("torch") or {}
    nvidia = [g for g in hw.get("gpus") or [] if g.get("vendor") == "nvidia"]
    if not torch.get("installed"):
        notes.append("The AI packages are not installed yet, so only the basic built-in tools work. "
                     "Install them under Setup.")
    elif nvidia and acc["kind"] != "cuda":
        notes.append(f"Your {nvidia[0]['name']} is not being used: the installed PyTorch is the CPU-only build. "
                     "Reinstall with the NVIDIA option under Setup.")
    if acc["kind"] == "cpu":
        notes.append("Without a graphics card, image generation takes from seconds (fast models) to "
                     "minutes per picture. Selection and removal tools stay quick.")
    if ram_gb is not None and ram_gb < 7.5:
        notes.append(f"With {_gb(ram_gb)} GB of memory, keep to the smallest models and close other apps "
                     "before generating images.")
    free = hw.get("diskFreeBytes")
    if free is not None and free < 15 * GiB:
        notes.append(f"Only {_gb(free / GiB)} GB of disk space is free for model downloads.")
    return notes
