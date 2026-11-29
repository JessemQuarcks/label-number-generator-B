"""What this computer can run: CPU, memory, graphics card and the PyTorch build.

Standard library only, and torch is never imported here (importing it alone costs hundreds
of megabytes and seconds). NVIDIA cards are found with ``nvidia-smi``, which ships with the
driver on Linux, Windows and WSL. Apple Silicon shares its memory with the GPU, so the
"graphics memory" there is a share of the system memory.

The result feeds :mod:`label_ai.recommend`, which turns it into model recommendations.
"""

from __future__ import annotations

import importlib.metadata
import importlib.util
import logging
import os
import platform
import re
import shutil
import subprocess
import sys
import threading
from typing import Any

from .system import disk_usage, system_memory

log = logging.getLogger(__name__)

GiB = 1024**3

# nvidia-smi is not always on PATH (WSL keeps it here; Windows in System32).
_NVIDIA_SMI_FALLBACKS = (
    "/usr/lib/wsl/lib/nvidia-smi",
    r"C:\Windows\System32\nvidia-smi.exe",
    r"C:\Program Files\NVIDIA Corporation\NVSMI\nvidia-smi.exe",
)

_cache: dict[str, Any] | None = None
_cache_lock = threading.Lock()


def _run(cmd: list[str], timeout: float = 5.0) -> str | None:
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
    except (OSError, subprocess.SubprocessError):
        return None
    return out.stdout if out.returncode == 0 else None


# --------------------------------------------------------------------------- CPU / memory


def cpu_info() -> dict[str, Any]:
    name: str | None = None
    if sys.platform.startswith("linux"):
        try:
            with open("/proc/cpuinfo", encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    if line.lower().startswith("model name"):
                        name = line.split(":", 1)[1].strip()
                        break
        except OSError:
            pass
    elif sys.platform == "darwin":  # pragma: no cover - macOS only
        name = (_run(["sysctl", "-n", "machdep.cpu.brand_string"]) or "").strip() or None
    if not name:
        name = platform.processor() or None
    return {"name": name, "cores": os.cpu_count()}


def ram_bytes() -> int | None:
    mem = system_memory()
    if mem:
        return mem["total"]
    if sys.platform == "darwin":  # pragma: no cover - macOS without psutil
        out = _run(["sysctl", "-n", "hw.memsize"])
        if out and out.strip().isdigit():
            return int(out.strip())
    return None


def is_apple_silicon() -> bool:
    return sys.platform == "darwin" and platform.machine().lower() in ("arm64", "aarch64")


# --------------------------------------------------------------------------- GPUs


def _nvidia_smi() -> str | None:
    found = shutil.which("nvidia-smi")
    if found:
        return found
    return next((p for p in _NVIDIA_SMI_FALLBACKS if os.path.exists(p)), None)


def parse_nvidia_query(text: str) -> list[dict[str, Any]]:
    """Parse ``nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits``."""
    gpus = []
    for line in text.splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) < 2 or not parts[0]:
            continue
        try:
            vram = int(float(parts[1]) * 1024 * 1024)  # MiB
        except ValueError:
            vram = None
        gpus.append({"name": parts[0], "vendor": "nvidia", "vramBytes": vram,
                     "driver": parts[2] if len(parts) > 2 and parts[2] else None})
    return gpus


def parse_cuda_version(text: str) -> str | None:
    """The newest CUDA version the driver supports, from plain ``nvidia-smi`` output."""
    m = re.search(r"CUDA Version:\s*([\d.]+)", text)
    return m.group(1) if m else None


def nvidia_gpus() -> tuple[list[dict[str, Any]], str | None]:
    exe = _nvidia_smi()
    if not exe:
        return [], None
    query = _run([exe, "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"])
    gpus = parse_nvidia_query(query) if query else []
    cuda = parse_cuda_version(_run([exe]) or "") if gpus else None
    return gpus, cuda


def torch_info() -> dict[str, Any]:
    """Whether PyTorch is installed and which build, without importing it (unless already loaded).

    Pip wheels carry the build in the version: ``2.5.1+cpu``, ``2.5.1+cu124``, ``2.5.1+rocm6.2``.
    """
    installed = importlib.util.find_spec("torch") is not None
    info: dict[str, Any] = {"installed": installed, "version": None, "build": None, "loaded": "torch" in sys.modules}
    if not installed:
        return info
    try:
        version = importlib.metadata.version("torch")
    except importlib.metadata.PackageNotFoundError:
        version = None
    info["version"] = version
    local = version.split("+", 1)[1] if version and "+" in version else ""
    if local.startswith("cu"):
        info["build"] = "cuda"
    elif local.startswith("rocm"):
        info["build"] = "rocm"
    elif local == "cpu":
        info["build"] = "cpu"
    torch = sys.modules.get("torch")
    if torch is not None:  # already imported by the server: ask it directly
        try:
            if torch.cuda.is_available():
                info["build"] = "cuda"
            elif getattr(torch.version, "cuda", None) is None and info["build"] is None and sys.platform != "darwin":
                info["build"] = "cpu"
        except Exception:  # pragma: no cover - defensive
            pass
    if info["build"] is None:
        # PyPI's Linux x86-64 wheels (no suffix) are CUDA builds; macOS / Windows / ARM ones are not.
        linux_x86 = sys.platform.startswith("linux") and platform.machine().lower() in ("x86_64", "amd64")
        info["build"] = "mps" if sys.platform == "darwin" else ("cuda" if linux_x86 else "cpu")
    return info


# --------------------------------------------------------------------------- all together


def detect(refresh: bool = False) -> dict[str, Any]:
    """Everything above as one JSON-able dict. Cached: the hardware does not change."""
    global _cache
    with _cache_lock:
        if _cache is not None and not refresh:
            # torch can be installed while the server runs; that part is cheap to redo
            return {**_cache, "torch": torch_info(), "diskFreeBytes": _disk_free()}
        gpus, cuda = nvidia_gpus()
        ram = ram_bytes()
        apple = is_apple_silicon()
        if apple and ram:
            gpus.append({"name": "Apple Silicon GPU (shared memory)", "vendor": "apple", "vramBytes": None,
                         "driver": None})
        _cache = {
            "os": platform.system() or sys.platform,
            "arch": platform.machine() or None,
            "cpu": cpu_info(),
            "ramBytes": ram,
            "gpus": gpus,
            "cudaDriver": cuda,
            "appleSilicon": apple,
        }
        log.info("hardware: %s, %s RAM, GPUs: %s", _cache["cpu"].get("name"),
                 f"{ram / GiB:.1f} GiB" if ram else "unknown", [g["name"] for g in gpus] or "none")
        return {**_cache, "torch": torch_info(), "diskFreeBytes": _disk_free()}


def _disk_free() -> int | None:
    from .downloads import hub_cache_dir

    usage = disk_usage(hub_cache_dir())
    return usage["free"] if usage else None
