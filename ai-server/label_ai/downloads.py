"""Download, track and delete model weights so the editor can manage them.

Weights live in the normal Hugging Face cache (``~/.cache/huggingface/hub``, or ``HF_HOME`` /
``HF_HUB_CACHE``), so models downloaded here are the ones ``from_pretrained`` loads later,
and models that were fetched lazily on first use show up as downloaded too.

* :func:`select_files` picks only the files a model really loads: one weight format per
  folder (safetensors over bin, the configured ``variant`` such as fp16 first) and no
  single-file checkpoints next to a diffusers layout. FLUX.1-schnell, for example, ships a
  23 GB single-file copy beside its diffusers folders that a plain snapshot would download.
* Downloads run in a child process (``python -m label_ai.fetch``) so Cancel can stop them
  at once; the Hub resumes partial files next time.
* Progress is measured from the bytes arriving in the cache.

Checking what is on disk needs only the standard library; downloading needs
``huggingface_hub`` (part of requirements-models.txt).
"""

from __future__ import annotations

import json
import logging
import os
import posixpath
import re
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from .errors import ApiError, model_unavailable, not_found
from .system import home_scratch_dir

if TYPE_CHECKING:  # pragma: no cover
    from .registry import ModelEntry, Registry

log = logging.getLogger(__name__)

CONFIG_EXTS = (".json", ".txt", ".model", ".py", ".tiktoken", ".vocab", ".spm", ".bpe", ".yaml", ".yml", ".jinja")
PREFERRED_WEIGHT_EXTS = (".safetensors", ".bin")
FALLBACK_WEIGHT_EXTS = (".pt", ".pth")
ALL_WEIGHT_EXTS = PREFERRED_WEIGHT_EXTS + FALLBACK_WEIGHT_EXTS + (
    ".ckpt", ".onnx", ".onnx_data", ".msgpack", ".h5", ".gguf", ".tflite", ".ot")
KNOWN_VARIANTS = ("fp16", "bf16", "fp32", "non_ema", "ema", "flax", "onnx", "openvino")
_STANDARD_STEM = re.compile(r"^(model|diffusion_pytorch_model|pytorch_model)([.-]|$)")

PACKAGE_ROOT = Path(__file__).resolve().parent.parent


# --------------------------------------------------------------------------- file selection


def _ext(name: str) -> str:
    base = posixpath.basename(name)
    for ext in sorted(ALL_WEIGHT_EXTS + CONFIG_EXTS, key=len, reverse=True):
        if base.endswith(ext):
            return ext
    return posixpath.splitext(base)[1]


def _variant_of(name: str) -> str | None:
    base = posixpath.basename(name)
    for v in KNOWN_VARIANTS:
        if f".{v}." in base or f".{v}-" in base or f"-{v}." in base:
            return v
    return None


def pipeline_components(model_index: dict[str, Any]) -> set[str]:
    """Folders a diffusers pipeline loads, from its ``model_index.json`` (``"unet": ["diffusers", "..."]``)."""
    return {k for k, v in model_index.items()
            if not k.startswith("_") and isinstance(v, list) and len(v) == 2 and v[0] is not None}


def select_files(files: list[str], *, variant: str | None = None, skip_dirs: tuple[str, ...] | list[str] = (),
                 explicit: list[str] | None = None, components: set[str] | None = None) -> list[str]:
    """The files of a Hub repo that a model actually loads (see module docs).

    ``components`` (diffusers repos) limits sub-folders to the pipeline's components, which
    leaves out extras such as ONNX / OpenVINO exports or alternative VAEs.
    """
    if explicit:
        return list(explicit)
    skip = {d.strip("/") for d in skip_dirs}
    diffusers_layout = "model_index.json" in files

    def skipped(f: str) -> bool:
        if "/" not in f:
            return False
        top = f.split("/", 1)[0]
        return top in skip or (diffusers_layout and components is not None and top not in components)

    configs = [f for f in files if _ext(f) in CONFIG_EXTS and not skipped(f)]
    by_dir: dict[str, list[str]] = {}
    for f in files:
        if skipped(f) or _ext(f) not in PREFERRED_WEIGHT_EXTS + FALLBACK_WEIGHT_EXTS:
            continue
        if any(k in posixpath.basename(f) for k in ("openvino", "onnx", "flax")):
            continue
        d = posixpath.dirname(f)
        if diffusers_layout and d == "":
            continue  # single-file checkpoints beside the component folders
        by_dir.setdefault(d, []).append(f)

    chosen: list[str] = []
    for d, names in by_dir.items():
        standard = [n for n in names if _STANDARD_STEM.match(posixpath.basename(n))]
        names = standard or names
        preferred = [n for n in names if _ext(n) in PREFERRED_WEIGHT_EXTS]
        names = preferred or names  # .pt / .pth only when nothing better exists

        def group(ext: str | None, want_variant: str | None, any_variant: bool = False) -> list[str]:
            return [n for n in names if (ext is None or _ext(n) == ext)
                    and (any_variant or _variant_of(n) == want_variant)]

        order: list[list[str]] = []
        if variant:
            order += [group(".safetensors", variant), group(".bin", variant)]
        order += [group(".safetensors", None), group(".bin", None)]
        if preferred:  # only variant files in this folder: take the half-precision ones
            order += [group(".safetensors", "fp16"), group(".bin", "fp16")]
        else:
            order += [group(None, None), group(None, None, any_variant=True)]
        pick = next((g for g in order if g), [])
        chosen += pick
    return sorted(set(configs + chosen))


# --------------------------------------------------------------------------- cache layout


def hub_cache_dir() -> Path:
    """Where huggingface_hub keeps models (same rules as huggingface_hub.constants)."""
    for var in ("HF_HUB_CACHE", "HUGGINGFACE_HUB_CACHE"):
        if os.environ.get(var):
            return Path(os.environ[var]).expanduser()
    if os.environ.get("HF_HOME"):
        return Path(os.environ["HF_HOME"]).expanduser() / "hub"
    base = os.environ.get("XDG_CACHE_HOME") or str(Path.home() / ".cache")
    return Path(base).expanduser() / "huggingface" / "hub"


def repo_dir(repo: str, cache: Path | None = None) -> Path:
    return (cache or hub_cache_dir()) / ("models--" + repo.replace("/", "--"))


def manifest_dir() -> Path:
    return home_scratch_dir().parent / "downloads"


def _manifest_path(repo: str) -> Path:
    return manifest_dir() / (repo.replace("/", "--") + ".json")


def read_manifest(repo: str) -> dict[str, Any] | None:
    try:
        with open(_manifest_path(repo), encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def write_manifest(repo: str, data: dict[str, Any]) -> None:
    path = _manifest_path(repo)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data), encoding="utf-8")
    except OSError:  # pragma: no cover - only a hint, never fatal
        log.warning("could not write download manifest %s", path)


def blobs_bytes(repo: str, cache: Path | None = None) -> int:
    """Bytes on disk for a repo, including partial (``.incomplete``) downloads."""
    total = 0
    try:
        with os.scandir(repo_dir(repo, cache) / "blobs") as it:
            for e in it:
                try:
                    total += e.stat(follow_symlinks=False).st_size
                except OSError:
                    pass
    except OSError:
        pass
    return total


def _has_incomplete(repo: str, cache: Path | None = None) -> bool:
    try:
        with os.scandir(repo_dir(repo, cache) / "blobs") as it:
            return any(e.name.endswith(".incomplete") for e in it)
    except OSError:
        return False


def local_files(repo: str, cache: Path | None = None) -> set[str]:
    """Relative paths present in any snapshot of the repo."""
    root = repo_dir(repo, cache) / "snapshots"
    found: set[str] = set()
    try:
        snapshots = [p for p in root.iterdir() if p.is_dir()]
    except OSError:
        return found
    for snap in snapshots:
        for dirpath, _dirs, names in os.walk(snap):
            for n in names:
                full = Path(dirpath) / n
                if full.exists():  # dangling symlink = blob still missing
                    found.add(full.relative_to(snap).as_posix())
    return found


def repo_state(repo: str, files: list[str] | None = None, cache: Path | None = None) -> str:
    """``missing`` | ``partial`` | ``ready`` for one repo."""
    if not repo_dir(repo, cache).exists():
        return "missing"
    present = local_files(repo, cache)
    if files is None:
        manifest = read_manifest(repo)
        files = manifest.get("files") if manifest else None
    if files:
        return "ready" if all(f in present for f in files) else "partial"
    # Fetched lazily by from_pretrained before the manager existed: trust a finished weight file.
    has_weights = any(_ext(f) in ALL_WEIGHT_EXTS for f in present)
    return "ready" if has_weights and not _has_incomplete(repo, cache) else "partial"


def targets_for(entry: "ModelEntry") -> list[dict[str, Any]]:
    if entry.adapter_cls is None:
        return []
    try:
        return [t for t in entry.adapter_cls.download_targets(entry.options) if t.get("repo")]
    except Exception:  # pragma: no cover - a broken adapter must not break the model list
        log.exception("download_targets failed for %s", entry.id)
        return []


def local_status(entry: "ModelEntry", cache: Path | None = None) -> dict[str, Any]:
    """What is on disk for a model: ``{"state", "diskBytes", "repos"}``.

    ``state``: ``builtin`` (classical, nothing to download), ``on_first_use`` (weights are
    fetched when first run, e.g. from a URL), ``missing``, ``partial`` or ``ready``.
    """
    targets = targets_for(entry)
    if not targets:
        return {"state": "on_first_use" if entry.heavy else "builtin", "diskBytes": 0, "repos": []}
    states = [repo_state(t["repo"], t.get("files"), cache) for t in targets]
    repos = list(dict.fromkeys(t["repo"] for t in targets))
    if all(s == "ready" for s in states):
        state = "ready"
    elif all(s == "missing" for s in states):
        state = "missing"
    else:
        state = "partial"
    return {"state": state, "diskBytes": sum(blobs_bytes(r, cache) for r in repos), "repos": repos}


# --------------------------------------------------------------------------- download manager


@dataclass
class Download:
    id: str
    state: str = "planning"  # planning | downloading | done | error | cancelled
    done_bytes: int = 0
    total_bytes: int | None = None
    message: str | None = "Preparing…"
    error: dict[str, str] | None = None
    started: float = field(default_factory=time.time)
    finished: float | None = None
    cancel: threading.Event = field(default_factory=threading.Event)
    proc: subprocess.Popen | None = None

    def to_dict(self) -> dict[str, Any]:
        progress = None
        if self.state == "done":
            progress = 1.0
        elif self.total_bytes:
            progress = round(min(1.0, self.done_bytes / self.total_bytes), 4)
        elif self.total_bytes == 0:
            progress = 1.0
        return {"id": self.id, "state": self.state, "progress": progress, "doneBytes": self.done_bytes,
                "totalBytes": self.total_bytes, "message": self.message, "error": self.error}


class DownloadManager:
    """Runs model downloads in the background (several may run at once)."""

    def __init__(self, registry: "Registry", *, cache: Path | None = None, python: str = sys.executable,
                 keep_finished: float = 600.0):
        self.registry = registry
        self.cache = cache
        self.python = python
        self.keep_finished = keep_finished
        self._items: dict[str, Download] = {}
        self._lock = threading.Lock()

    # ---- queries -------------------------------------------------------------

    def _prune(self) -> None:
        now = time.time()
        for key in [k for k, d in self._items.items() if d.finished and now - d.finished > self.keep_finished]:
            del self._items[key]

    def list(self) -> list[dict[str, Any]]:
        with self._lock:
            self._prune()
            return [d.to_dict() for d in self._items.values()]

    def get(self, model_id: str) -> dict[str, Any] | None:
        with self._lock:
            d = self._items.get(model_id)
            return d.to_dict() if d else None

    def active(self, model_id: str) -> bool:
        with self._lock:
            d = self._items.get(model_id)
            return bool(d and d.finished is None)

    def status_for(self, entry: "ModelEntry") -> dict[str, Any]:
        status = local_status(entry, self.cache)
        job = self.get(entry.id)
        if job and job["state"] in ("planning", "downloading"):
            status["state"] = "downloading"
        status["job"] = job
        return status

    # ---- actions -------------------------------------------------------------

    def _entry(self, model_id: str) -> "ModelEntry":
        entry = self.registry.entries.get(model_id)
        if entry is None:
            raise not_found(f"unknown model {model_id!r}")
        return entry

    def start(self, model_id: str) -> dict[str, Any]:
        entry = self._entry(model_id)
        targets = targets_for(entry)
        if not targets:
            raise model_unavailable(f"model {model_id!r} has nothing to download")
        from .registry import module_available

        if not module_available("huggingface_hub"):
            raise model_unavailable("downloading models needs the AI packages: install them under Setup "
                                    "(or pip install -r requirements-models.txt)")
        with self._lock:
            current = self._items.get(model_id)
            if current and current.finished is None:
                return current.to_dict()
            job = Download(id=model_id)
            self._items[model_id] = job
        threading.Thread(target=self._run, args=(job, targets), name=f"download-{model_id}", daemon=True).start()
        return job.to_dict()

    def cancel(self, model_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._items.get(model_id)
        if job is None:
            raise not_found(f"no download for {model_id!r}")
        job.cancel.set()
        if job.proc and job.proc.poll() is None:
            job.proc.terminate()
        return job.to_dict()

    def stop(self) -> None:
        with self._lock:
            jobs = list(self._items.values())
        for job in jobs:
            job.cancel.set()
            if job.proc and job.proc.poll() is None:
                job.proc.terminate()

    def sharing(self, model_id: str) -> list[str]:
        """Other models that use any of this model's repos (deleting removes theirs too)."""
        repos = {t["repo"] for t in targets_for(self._entry(model_id))}
        return [e.id for e in self.registry.entries.values()
                if e.id != model_id and repos & {t["repo"] for t in targets_for(e)}]

    def delete(self, model_id: str) -> dict[str, Any]:
        """Remove the model's weights from the cache. Callers unload affected models first."""
        entry = self._entry(model_id)
        affected = [model_id] + self.sharing(model_id)
        if any(self.active(m) for m in affected):
            raise ApiError(409, "conflict", "a download of this model is running; cancel it first")
        repos = list(dict.fromkeys(t["repo"] for t in targets_for(entry)))
        freed = 0
        for repo in repos:
            freed += blobs_bytes(repo, self.cache)
            path = repo_dir(repo, self.cache)
            if path.exists():
                shutil.rmtree(path, ignore_errors=True)
            try:
                _manifest_path(repo).unlink()
            except OSError:
                pass
        with self._lock:
            for m in affected:
                self._items.pop(m, None)
        return {"id": model_id, "repos": repos, "affected": affected, "freedBytes": freed}

    # ---- worker --------------------------------------------------------------

    def _plan(self, target: dict[str, Any]) -> tuple[str, list[str], int]:
        """``(revision sha, files still needed, their total bytes)`` for one target."""
        from huggingface_hub import HfApi, hf_hub_download

        info = HfApi().model_info(target["repo"], revision=target.get("revision"), files_metadata=True)
        sizes = {s.rfilename: int(getattr(s, "size", 0) or 0) for s in info.siblings or []}
        components = None
        if "model_index.json" in sizes and not target.get("files"):
            index_path = hf_hub_download(target["repo"], "model_index.json", revision=info.sha,
                                         cache_dir=self.cache)
            with open(index_path, encoding="utf-8") as fh:
                components = pipeline_components(json.load(fh))
        files = select_files(list(sizes), variant=target.get("variant"), skip_dirs=target.get("skip_dirs", ()),
                             explicit=target.get("files"), components=components)
        missing = [f for f in files if f not in sizes]
        if missing:
            raise FileNotFoundError(f"{target['repo']} has no {', '.join(missing)}")
        write_manifest(target["repo"], {"repo": target["repo"], "revision": info.sha, "files": files})
        snapshot = repo_dir(target["repo"], self.cache) / "snapshots" / str(info.sha)
        needed = [f for f in files if not (snapshot / f).exists()]
        return str(info.sha), needed, sum(sizes[f] for f in needed)

    def _run(self, job: Download, targets: list[dict[str, Any]]) -> None:
        try:
            plans = []
            for t in targets:
                if job.cancel.is_set():
                    raise _Cancelled()
                job.message = f"Checking {t['repo']}…"
                plans.append((t["repo"], *self._plan(t)))
            job.total_bytes = sum(p[3] for p in plans)
            job.state = "downloading"
            base = 0
            for repo, sha, needed, total in plans:
                if needed:
                    self._fetch(job, repo, sha, needed, total, base)
                base += total
                job.done_bytes = base
            job.state, job.message = "done", None
            log.info("downloaded %s", job.id)
        except _Cancelled:
            job.state, job.message = "cancelled", "Cancelled"
            job.error = {"code": "cancelled", "message": "Download cancelled"}
        except _FetchError as exc:
            job.state, job.message, job.error = "error", None, {"code": exc.code, "message": exc.message}
        except Exception as exc:
            log.exception("download of %s failed", job.id)
            code, message = classify_error(exc, targets[0]["repo"])
            job.state, job.message, job.error = "error", None, {"code": code, "message": message}
        finally:
            job.finished = time.time()
            job.proc = None

    def _fetch(self, job: Download, repo: str, sha: str, files: list[str], total: int, base: int) -> None:
        start_bytes = blobs_bytes(repo, self.cache)
        env = dict(os.environ)
        env["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
        env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(PACKAGE_ROOT), env.get("PYTHONPATH")]))
        if self.cache is not None:
            env["HF_HUB_CACHE"] = str(self.cache)
        cmd = [self.python, "-m", "label_ai.fetch", repo, "--revision", sha, *files]
        job.message = f"Downloading {repo}…"
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env,
                                cwd=str(PACKAGE_ROOT))
        job.proc = proc
        done_files: list[str] = []
        error: dict[str, str] | None = None
        tail: list[str] = []

        def read() -> None:
            nonlocal error
            assert proc.stdout is not None
            for line in proc.stdout:
                line = line.strip()
                if not line.startswith("{"):
                    if line:
                        tail[:] = (tail + [line])[-5:]
                    continue
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if "done" in msg:
                    done_files.append(msg["done"])
                elif "error" in msg:
                    error = msg["error"]

        reader = threading.Thread(target=read, daemon=True)
        reader.start()
        while proc.poll() is None:
            if job.cancel.wait(0.5):
                proc.terminate()
                try:
                    proc.wait(5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                raise _Cancelled()
            arrived = max(0, blobs_bytes(repo, self.cache) - start_bytes)
            job.done_bytes = base + min(total, arrived)
            job.message = f"Downloading {repo} ({len(done_files)}/{len(files)} files)…"
        reader.join(2)
        if job.cancel.is_set():
            raise _Cancelled()
        if proc.returncode != 0:
            if error:
                raise _FetchError(error.get("code", "internal"), error.get("message", "download failed"))
            raise _FetchError("internal", "download failed: " + (" ".join(tail) or f"exit code {proc.returncode}"))


class _Cancelled(Exception):
    pass


class _FetchError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def classify_error(exc: BaseException, repo: str | None = None) -> tuple[str, str]:
    """A short code and a message a person can act on."""
    name = type(exc).__name__
    text = f"{name} {exc}"
    low = text.lower()
    if "gated" in low or "401" in low or "403" in low or "access to model" in low:
        where = f"https://huggingface.co/{repo}" if repo else "its Hugging Face page"
        return "gated", (f"{repo or 'This model'} needs you to accept its (free) license first: open {where}, "
                         "accept the terms, then log in once with `hf auth login` (or set HF_TOKEN) and retry.")
    if "repositorynotfound" in low or "entrynotfound" in low or "404" in low or isinstance(exc, FileNotFoundError):
        return "not_found", f"The model files were not found on Hugging Face ({exc})."
    if isinstance(exc, OSError) and getattr(exc, "errno", None) == 28:
        return "disk_full", "The disk is full. Free some space (or delete unused models) and retry."
    if any(k in low for k in ("connection", "timed out", "timeout", "name resolution", "offline", "network")):
        return "offline", "Can't reach huggingface.co. Check the internet connection and retry."
    return "internal", f"{name}: {exc}"
