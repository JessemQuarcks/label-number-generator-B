"""Install the AI (PyTorch etc.) packages from the editor, with the right PyTorch build.

The server starts fine with only the core requirements; the neural models need
requirements-models.txt. The hard part for most people is PyTorch: its default wheel on
Linux bundles CUDA (several GB) even on machines without an NVIDIA card. The plans here
pick the build for this machine:

* ``cpu``  - CPU-only wheels from download.pytorch.org (a few hundred MB). Any computer.
* ``cuda`` - CUDA wheels matching what the NVIDIA driver supports.
* ``mac``  - PyPI's default wheels, which include Apple's Metal (MPS) backend.

Each plan runs ``python -m pip install`` with *this* interpreter, so packages land in the
server's own environment (ideally a virtualenv). Package names and URLs are fixed here;
nothing from the request reaches the command line except the choice of plan.
"""

from __future__ import annotations

import collections
import importlib.util
import logging
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any, Callable

from .errors import ApiError, bad_request

log = logging.getLogger(__name__)

REQUIREMENTS = Path(__file__).resolve().parent.parent / "requirements-models.txt"
TORCH_INDEX = "https://download.pytorch.org/whl/{tag}"

# Import names the neural adapters need (requirements-models.txt).
ML_MODULES = ("torch", "torchvision", "transformers", "diffusers", "accelerate", "huggingface_hub",
              "safetensors", "sentencepiece", "google.protobuf", "timm", "einops", "kornia")


def _version(v: str | None) -> tuple[int, ...]:
    out = []
    for part in (v or "").split("."):
        if not part.isdigit():
            break
        out.append(int(part))
    return tuple(out)


def cuda_tag(driver_cuda: str | None) -> str | None:
    """The newest PyTorch CUDA wheel tag the driver can run (CUDA 12.x drivers run any 12.y wheel)."""
    v = _version(driver_cuda)
    if not v:
        return None
    if v >= (12, 8):
        return "cu128"
    if v >= (12, 6):
        return "cu126"
    if v >= (12, 0):
        return "cu124"
    if v >= (11, 8):
        return "cu118"
    return None


def missing_modules() -> list[str]:
    importlib.invalidate_caches()
    out = []
    for m in ML_MODULES:
        try:
            if importlib.util.find_spec(m) is None:
                out.append(m)
        except (ImportError, ValueError):
            out.append(m)
    return out


def in_virtualenv() -> bool:
    return sys.prefix != getattr(sys, "base_prefix", sys.prefix)


def plans(hw: dict[str, Any], platform: str = sys.platform) -> list[dict[str, Any]]:
    """The install options for this machine, recommended one first."""
    nvidia = [g for g in hw.get("gpus") or [] if g.get("vendor") == "nvidia"]
    out: list[dict[str, Any]] = []
    if platform == "darwin":
        out.append({"id": "mac", "label": "Apple (Metal)", "torchIndex": None, "build": "mps",
                    "approxBytes": 1_000_000_000,
                    "description": "PyTorch with Apple's Metal GPU backend. About 1 GB."})
    else:
        tag = cuda_tag(hw.get("cudaDriver")) if nvidia else None
        if tag:
            out.append({"id": "cuda", "label": f"NVIDIA GPU (CUDA {tag[2:4]}.{tag[4:]})", "build": "cuda",
                        "torchIndex": TORCH_INDEX.format(tag=tag), "approxBytes": 3_500_000_000,
                        "description": f"Uses your {nvidia[0]['name']}. Much faster, but a bigger download "
                                       "(about 3-4 GB)."})
        out.append({"id": "cpu", "label": "CPU only (smallest)", "build": "cpu",
                    "torchIndex": TORCH_INDEX.format(tag="cpu"), "approxBytes": 700_000_000,
                    "description": "Works on any computer without a graphics card. About 0.7 GB."})
    for i, p in enumerate(out):
        p["recommended"] = i == 0
    return out


def commands(plan: dict[str, Any], hw: dict[str, Any], python: str = sys.executable,
             requirements: Path = REQUIREMENTS) -> list[tuple[str, list[str]]]:
    """``(label, argv)`` steps for a plan."""
    pip = [python, "-m", "pip"]
    flags = ["--disable-pip-version-check", "--no-input", "--progress-bar", "off"]
    steps: list[tuple[str, list[str]]] = []
    torch = hw.get("torch") or {}
    if torch.get("installed") and torch.get("build") not in (None, plan["build"]):
        # pip treats 2.x+cpu as satisfying "torch", so switching builds needs an uninstall first
        steps.append(("Removing the other PyTorch build", pip + ["uninstall", "-y", "torch", "torchvision"]))
    torch_cmd = pip + ["install", *flags, "torch", "torchvision"]
    if plan.get("torchIndex"):
        torch_cmd += ["--index-url", plan["torchIndex"]]
    steps.append((f"Installing PyTorch ({plan['label']})", torch_cmd))
    steps.append(("Installing the model libraries", pip + ["install", *flags, "-r", str(requirements)]))
    return steps


class Installer:
    """Runs one install at a time in the background and keeps its log for the editor."""

    def __init__(self, hardware: Callable[[], dict[str, Any]], on_done: Callable[[], None] | None = None,
                 python: str = sys.executable, requirements: Path = REQUIREMENTS):
        self.hardware = hardware
        self.on_done = on_done
        self.python = python
        self.requirements = requirements
        self._lock = threading.Lock()
        self._cancel = threading.Event()
        self._proc: subprocess.Popen | None = None
        self._log: collections.deque[str] = collections.deque(maxlen=200)
        self._state: dict[str, Any] = {"state": "idle", "plan": None, "step": 0, "steps": [], "error": None,
                                       "restartRequired": False, "started": None, "finished": None}

    def can_install(self) -> tuple[bool, str | None]:
        if importlib.util.find_spec("pip") is None:
            return False, (f"pip is not available for {self.python}. Install the packages by hand: "
                           "pip install -r requirements-models.txt (see ai-server/README.md).")
        return True, None

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {**self._state, "steps": list(self._state["steps"]), "log": list(self._log)[-40:]}

    def start(self, plan_id: str) -> dict[str, Any]:
        ok, reason = self.can_install()
        if not ok:
            raise ApiError(409, "conflict", reason or "cannot install packages")
        hw = self.hardware()
        plan = next((p for p in plans(hw) if p["id"] == plan_id), None)
        if plan is None:
            raise bad_request(f"unknown install plan {plan_id!r}")
        with self._lock:
            if self._state["state"] == "running":
                raise ApiError(409, "conflict", "an installation is already running")
            steps = commands(plan, hw, self.python, self.requirements)
            self._cancel.clear()
            self._log.clear()
            self._state.update(state="running", plan=plan_id, step=0, steps=[label for label, _ in steps],
                               error=None, restartRequired="torch" in sys.modules, started=time.time(),
                               finished=None)
        threading.Thread(target=self._run, args=(steps,), name="label-ai-install", daemon=True).start()
        return self.status()

    def cancel(self) -> dict[str, Any]:
        self._cancel.set()
        proc = self._proc
        if proc and proc.poll() is None:
            proc.terminate()
        return self.status()

    def _run(self, steps: list[tuple[str, list[str]]]) -> None:
        try:
            for i, (label, argv) in enumerate(steps):
                with self._lock:
                    self._state["step"] = i
                self._log.append(f"$ {' '.join(argv[1:])}")
                code = self._exec(argv)
                if self._cancel.is_set():
                    self._finish("cancelled", {"code": "cancelled", "message": "Installation cancelled"})
                    return
                if code != 0:
                    self._finish("error", {"code": "install_failed", "message": self._explain(label, code)})
                    return
            self._finish("done", None)
            if self.on_done:
                try:
                    self.on_done()
                except Exception:  # pragma: no cover - defensive
                    log.exception("refreshing after install failed")
        except Exception as exc:  # pragma: no cover - defensive
            log.exception("install failed")
            self._finish("error", {"code": "internal", "message": f"{type(exc).__name__}: {exc}"})

    def _exec(self, argv: list[str]) -> int:
        try:
            proc = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        except OSError as exc:
            self._log.append(str(exc))
            return 1
        self._proc = proc
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip()
            if line:
                self._log.append(line)
        proc.wait()
        self._proc = None
        return proc.returncode

    def _explain(self, label: str, code: int) -> str:
        text = "\n".join(self._log).lower()
        if "externally-managed-environment" in text:
            return ("This Python is managed by the operating system, so packages can't be added to it. "
                    "Create a virtual environment for the AI server (see ai-server/README.md), start the "
                    "server from it, and install again.")
        if "no space left" in text:
            return "The disk is full. Free some space and try again."
        if any(k in text for k in ("connection", "timed out", "temporary failure in name resolution")):
            return "Couldn't download the packages. Check the internet connection and try again."
        return f"{label} failed (exit code {code}). See the log for details."

    def _finish(self, state: str, error: dict[str, str] | None) -> None:
        with self._lock:
            self._state.update(state=state, error=error, finished=time.time())
