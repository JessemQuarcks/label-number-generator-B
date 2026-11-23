"""Scratch disks: where the editor parks data it does not need in memory right now.

The editor moves old undo steps out of the browser's memory into small files here. The
user picks which drives may be used and in which order; the editor asks for a specific
drive on every write and moves on to the next one when this store answers ``disk_full``.

A drive counts as full once its free space would drop below ``reserve`` bytes, so the
operating system (which needs free space for its own swap file) is never starved.

Files live in ``<scratch folder>/session-<id>/`` and are deleted when the server stops.
Folders left behind by a server that crashed are removed the next time their drive is
enabled (only on the same machine, and only if that server process is gone).
"""

from __future__ import annotations

import errno
import json
import logging
import os
import re
import shutil
import socket
import threading
import uuid
from pathlib import Path
from typing import Any, Callable

from .errors import ApiError, bad_request, not_found
from .system import Volume, can_write, disk_usage, list_volumes

try:  # optional
    import psutil  # type: ignore[import-not-found]
except Exception:  # pragma: no cover
    psutil = None

log = logging.getLogger(__name__)

KEY_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
MAX_BLOB_BYTES = 512 * 1024**2
DEFAULT_RESERVE = 1024**3
MAX_CUSTOM = 16
OWNER_FILE = "owner.json"


def disk_full(message: str) -> ApiError:
    return ApiError(507, "disk_full", message)


def _pid_alive(pid: int) -> bool:
    if psutil is not None:
        return bool(psutil.pid_exists(pid))
    if os.name != "posix":  # pragma: no cover - no portable check: assume it is running
        return True
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class ScratchStore:
    def __init__(self, volumes: Callable[[], list[Volume]] = list_volumes, session: str | None = None):
        self._volumes = volumes
        self.session = session or uuid.uuid4().hex[:12]
        self.enabled: list[str] = []
        self.custom: list[str] = []
        self.reserve = DEFAULT_RESERVE
        # key -> (disk id, file, size)
        self._blobs: dict[str, tuple[str, Path, int]] = {}
        # Every drive this session made a folder on, enabled or not, for close().
        self._prepared: set[str] = set()
        self._lock = threading.RLock()

    # ---- disks -----------------------------------------------------------------

    def _known(self) -> dict[str, dict[str, Any]]:
        out: dict[str, dict[str, Any]] = {}
        home = str(Path.home())
        for v in self._volumes():
            out[v.path] = {"id": v.path, "mount": v.mount, "path": v.path, "fsType": v.fs_type,
                           "custom": False, "home": v.path.startswith(home)}
        for path in self.custom:
            out.setdefault(path, {"id": path, "mount": path, "path": path, "fsType": None, "custom": True, "home": False})
        return out

    def _session_dir(self, disk: str) -> Path:
        return Path(disk) / f"session-{self.session}"

    def used_by_disk(self) -> dict[str, int]:
        with self._lock:
            used: dict[str, int] = {}
            for disk, _, size in self._blobs.values():
                used[disk] = used.get(disk, 0) + size
            return used

    def total_used(self) -> int:
        with self._lock:
            return sum(size for _, _, size in self._blobs.values())

    def disks(self) -> dict[str, Any]:
        used = self.used_by_disk()
        disks = []
        for disk in self._known().values():
            usage = disk_usage(disk["path"])
            free = usage["free"] if usage else None
            disks.append({
                **disk,
                "total": usage["total"] if usage else None,
                "free": free,
                "writable": can_write(disk["path"]),
                "enabled": disk["id"] in self.enabled,
                "order": self.enabled.index(disk["id"]) if disk["id"] in self.enabled else None,
                "used": used.get(disk["id"], 0),
                "full": free is not None and free < self.reserve,
            })
        return {"session": self.session, "reserveBytes": self.reserve, "disks": disks}

    def configure(self, enabled: Any, custom: Any = None, reserve: Any = None) -> dict[str, Any]:
        """Set the drives the editor may write to, in order, and the free space to keep."""
        if reserve is not None:
            if not isinstance(reserve, (int, float)) or isinstance(reserve, bool) or reserve < 0:
                raise bad_request("'reserveBytes' must be a non-negative number")
            reserve = int(reserve)
        if custom is not None:
            if not isinstance(custom, list) or not all(isinstance(p, str) for p in custom):
                raise bad_request("'custom' must be a list of folder paths")
            cleaned: list[str] = []
            for raw in custom:
                if not raw.strip():
                    continue
                if not os.path.isabs(raw):
                    raise bad_request(f"{raw!r} is not a full path; use something like /mnt/d/scratch or D:\\scratch")
                path = os.path.abspath(os.path.expanduser(raw))
                if path not in cleaned:
                    cleaned.append(path)
            if len(cleaned) > MAX_CUSTOM:
                raise bad_request(f"at most {MAX_CUSTOM} custom scratch folders")
        if not isinstance(enabled, list) or not all(isinstance(d, str) for d in enabled):
            raise bad_request("'enabled' must be a list of disk ids")

        with self._lock:
            if custom is not None:
                self.custom = cleaned
            if reserve is not None:
                self.reserve = reserve
            known = self._known()
            order: list[str] = []
            for disk in enabled:
                if disk in order:
                    continue
                if disk not in known:
                    raise bad_request(f"unknown scratch disk {disk!r}")
                if disk not in self.enabled:
                    self._prepare(disk)
                order.append(disk)
            self.enabled = order
        return self.disks()

    def _prepare(self, disk: str) -> None:
        """Create this session's folder on a drive (proving it is writable) and tidy up crashed sessions."""
        folder = self._session_dir(disk)
        try:
            folder.mkdir(parents=True, exist_ok=True)
            (folder / OWNER_FILE).write_text(json.dumps({"pid": os.getpid(), "host": socket.gethostname()}))
        except OSError as exc:
            raise bad_request(f"can't write scratch files to {disk}: {exc.strerror or exc}") from None
        self._prepared.add(disk)
        self._sweep(Path(disk))

    def _sweep(self, root: Path) -> None:
        host = socket.gethostname()
        try:
            children = list(root.glob("session-*"))
        except OSError:
            return
        for child in children:
            if child.name == f"session-{self.session}" or not child.is_dir():
                continue
            try:
                owner = json.loads((child / OWNER_FILE).read_text())
                pid, owner_host = int(owner["pid"]), owner.get("host")
            except (OSError, ValueError, KeyError, TypeError):
                continue  # not ours, or unreadable: leave it alone
            if owner_host == host and not _pid_alive(pid):
                log.info("removing scratch files left by a stopped server: %s", child)
                shutil.rmtree(child, ignore_errors=True)

    # ---- blobs -----------------------------------------------------------------

    @staticmethod
    def _check_key(key: str) -> None:
        if not KEY_RE.match(key):
            raise bad_request("scratch keys are 1-80 letters, digits, '-' or '_'")

    def put(self, key: str, data: bytes, disk: str) -> dict[str, Any]:
        self._check_key(key)
        if len(data) > MAX_BLOB_BYTES:
            raise bad_request(f"scratch blobs are limited to {MAX_BLOB_BYTES // 1024**2} MB")
        with self._lock:
            if disk not in self.enabled:
                raise bad_request(f"{disk!r} is not an active scratch disk")
            usage = disk_usage(disk)
            if usage is not None and usage["free"] - len(data) < self.reserve:
                raise disk_full(f"scratch disk {disk} is full (keeping {self.reserve // 1024**2} MB free)")
            folder = self._session_dir(disk)
            target = folder / f"{key}.bin"
            tmp = folder / f".{key}.tmp"
            try:
                folder.mkdir(parents=True, exist_ok=True)
                tmp.write_bytes(data)
                os.replace(tmp, target)
            except OSError as exc:
                tmp.unlink(missing_ok=True)
                if exc.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1)):
                    raise disk_full(f"scratch disk {disk} is full") from None
                raise ApiError(500, "scratch_io", f"can't write to scratch disk {disk}: {exc.strerror or exc}") from None
            previous = self._blobs.get(key)
            self._blobs[key] = (disk, target, len(data))
            if previous and previous[1] != target:
                previous[1].unlink(missing_ok=True)
        return {"key": key, "disk": disk, "size": len(data)}

    def get(self, key: str) -> bytes:
        self._check_key(key)
        with self._lock:
            entry = self._blobs.get(key)
        if entry is None:
            raise not_found(f"no scratch data {key!r} (the server may have restarted)")
        try:
            return entry[1].read_bytes()
        except OSError as exc:
            raise ApiError(500, "scratch_io", f"can't read scratch data from {entry[0]}: {exc.strerror or exc}") from None

    def delete(self, key: str) -> bool:
        self._check_key(key)
        with self._lock:
            entry = self._blobs.pop(key, None)
        if entry is None:
            return False
        entry[1].unlink(missing_ok=True)
        return True

    def clear(self) -> int:
        with self._lock:
            entries = list(self._blobs.values())
            self._blobs.clear()
        for _, path, _ in entries:
            path.unlink(missing_ok=True)
        return len(entries)

    def close(self) -> None:
        """Delete everything this session wrote, including its folders."""
        self.clear()
        with self._lock:
            disks = set(self._prepared)
            self._prepared.clear()
        for disk in disks:
            shutil.rmtree(self._session_dir(disk), ignore_errors=True)
