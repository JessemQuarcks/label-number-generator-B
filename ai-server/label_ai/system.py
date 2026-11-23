"""Memory and disk read-outs for the editor's Memory dialog.

Standard library only. ``psutil`` is used when it happens to be installed (it is more
accurate on macOS and Windows) but it is never required. Every function returns ``None``
for a figure the platform will not give us rather than guessing.
"""

from __future__ import annotations

import ctypes
import os
import shutil
import string
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:  # optional
    import psutil  # type: ignore[import-not-found]
except Exception:  # pragma: no cover - depends on the environment
    psutil = None


# --------------------------------------------------------------------------- memory


def process_rss() -> int | None:
    """Resident memory of this server process, in bytes."""
    if psutil is not None:
        try:
            return int(psutil.Process().memory_info().rss)
        except Exception:  # pragma: no cover
            pass
    try:  # Linux
        with open("/proc/self/statm", "rb") as fh:
            pages = int(fh.read().split()[1])
        return pages * os.sysconf("SC_PAGE_SIZE")
    except (OSError, ValueError, IndexError, AttributeError):
        pass
    if sys.platform == "win32":  # pragma: no cover - Windows only
        return _win_process_rss()
    return None


def system_memory() -> dict[str, int] | None:
    """Total and available physical memory of the machine, in bytes."""
    if psutil is not None:
        try:
            vm = psutil.virtual_memory()
            return {"total": int(vm.total), "available": int(vm.available)}
        except Exception:  # pragma: no cover
            pass
    try:  # Linux
        info: dict[str, int] = {}
        with open("/proc/meminfo", encoding="ascii") as fh:
            for line in fh:
                key, _, rest = line.partition(":")
                parts = rest.split()
                if parts:
                    info[key] = int(parts[0]) * 1024
        if "MemTotal" in info:
            available = info.get("MemAvailable", info.get("MemFree", 0) + info.get("Cached", 0))
            return {"total": info["MemTotal"], "available": available}
    except (OSError, ValueError):
        pass
    if sys.platform == "win32":  # pragma: no cover - Windows only
        return _win_system_memory()
    return None


def gpu_memory() -> dict[str, Any] | None:
    """CUDA memory in use by this process, if torch is already loaded.

    Never imports torch itself: that alone costs hundreds of megabytes.
    """
    torch = sys.modules.get("torch")
    if torch is None:
        return None
    try:
        if not torch.cuda.is_available():
            return None
        free, total = torch.cuda.mem_get_info()
        return {
            "device": torch.cuda.get_device_name(torch.cuda.current_device()),
            "allocated": int(torch.cuda.memory_allocated()),
            "reserved": int(torch.cuda.memory_reserved()),
            "free": int(free),
            "total": int(total),
        }
    except Exception:
        return None


if sys.platform == "win32":  # pragma: no cover - Windows only

    class _MemoryStatusEx(ctypes.Structure):
        _fields_ = [
            ("dwLength", ctypes.c_ulong),
            ("dwMemoryLoad", ctypes.c_ulong),
            ("ullTotalPhys", ctypes.c_ulonglong),
            ("ullAvailPhys", ctypes.c_ulonglong),
            ("ullTotalPageFile", ctypes.c_ulonglong),
            ("ullAvailPageFile", ctypes.c_ulonglong),
            ("ullTotalVirtual", ctypes.c_ulonglong),
            ("ullAvailVirtual", ctypes.c_ulonglong),
            ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
        ]

    class _ProcessMemoryCounters(ctypes.Structure):
        _fields_ = [
            ("cb", ctypes.c_ulong),
            ("PageFaultCount", ctypes.c_ulong),
            ("PeakWorkingSetSize", ctypes.c_size_t),
            ("WorkingSetSize", ctypes.c_size_t),
            ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPagedPoolUsage", ctypes.c_size_t),
            ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
            ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
            ("PagefileUsage", ctypes.c_size_t),
            ("PeakPagefileUsage", ctypes.c_size_t),
        ]

    def _win_system_memory() -> dict[str, int] | None:
        stat = _MemoryStatusEx()
        stat.dwLength = ctypes.sizeof(stat)
        if not ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
            return None
        return {"total": int(stat.ullTotalPhys), "available": int(stat.ullAvailPhys)}

    def _win_process_rss() -> int | None:
        counters = _ProcessMemoryCounters()
        counters.cb = ctypes.sizeof(counters)
        handle = ctypes.windll.kernel32.GetCurrentProcess()
        if not ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(counters), counters.cb):
            return None
        return int(counters.WorkingSetSize)


# --------------------------------------------------------------------------- volumes

# File systems that live on a real disk (or a network share). tmpfs and friends are
# deliberately absent: they are backed by RAM, so scratch files there would not save any.
DISK_FS = {
    "ext2", "ext3", "ext4", "xfs", "btrfs", "zfs", "f2fs", "jfs", "reiserfs", "bcachefs",
    "ntfs", "ntfs3", "fuseblk", "vfat", "exfat", "msdos", "hfs", "hfsplus", "apfs",
    "9p", "drvfs", "virtiofs", "nfs", "nfs4", "cifs", "smb3", "fuse.sshfs",
}
# Mount points that are never somewhere a user would put scratch files.
SKIP_PREFIXES = ("/proc", "/sys", "/dev", "/run", "/snap", "/boot", "/usr/lib/wsl", "/mnt/wslg", "/var/lib/docker")

SCRATCH_DIR_NAME = "label-ai-scratch"


@dataclass
class Volume:
    """A drive the server could keep scratch files on."""

    mount: str
    """Where the drive is mounted (``/``, ``/mnt/d``, ``D:\\``)."""
    path: str
    """The folder scratch files would go in."""
    fs_type: str | None = None


def _unescape_mount(field: str) -> str:
    # /proc/mounts escapes space, tab, newline and backslash as octal (\040 …).
    out, i = [], 0
    while i < len(field):
        if field[i] == "\\" and i + 4 <= len(field) and field[i + 1 : i + 4].isdigit():
            out.append(chr(int(field[i + 1 : i + 4], 8)))
            i += 4
        else:
            out.append(field[i])
            i += 1
    return "".join(out)


def parse_mounts(text: str) -> list[tuple[str, str, str]]:
    """``(device, mount point, fs type)`` for the disk-backed entries of a /proc/mounts file."""
    found = []
    for line in text.splitlines():
        parts = line.split()
        if len(parts) < 3:
            continue
        device, mount, fs_type = parts[0], _unescape_mount(parts[1]), parts[2]
        if fs_type not in DISK_FS and not (device.startswith("/dev/") and fs_type not in ("tmpfs", "devtmpfs", "squashfs", "overlay")):
            continue
        if any(mount == p or mount.startswith(p + "/") for p in SKIP_PREFIXES):
            continue
        found.append((device, mount, fs_type))
    return found


def home_scratch_dir() -> Path:
    """The scratch folder on the drive holding the user's home folder."""
    if sys.platform == "win32":  # pragma: no cover - Windows only
        base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
        return Path(base) / "label_ai" / "scratch"
    return Path.home() / ".cache" / "label_ai" / "scratch"


def _device_of(path: str | Path) -> int | None:
    try:
        return os.stat(path).st_dev
    except OSError:
        return None


def _nearest_existing(path: Path) -> Path:
    while not path.exists() and path.parent != path:
        path = path.parent
    return path


def list_volumes() -> list[Volume]:
    """Every disk-backed drive on this machine, one entry per physical file system.

    The drive holding the home folder uses a folder under it (always writable); other
    drives use ``<drive>/label-ai-scratch``.
    """
    home_dir = home_scratch_dir()
    home_dev = _device_of(_nearest_existing(home_dir))
    candidates: list[tuple[str, str | None]] = []
    if sys.platform == "win32":  # pragma: no cover - Windows only
        candidates = [(f"{letter}:\\", None) for letter in string.ascii_uppercase if os.path.exists(f"{letter}:\\")]
    elif sys.platform == "darwin":  # pragma: no cover - macOS only
        candidates = [("/", "apfs")]
        volumes = Path("/Volumes")
        if volumes.is_dir():
            candidates += [(str(p), None) for p in sorted(volumes.iterdir()) if p.is_dir()]
    else:
        try:
            with open("/proc/mounts", encoding="utf-8", errors="replace") as fh:
                candidates = [(mount, fs) for _, mount, fs in parse_mounts(fh.read())]
        except OSError:
            candidates = [("/", None)]

    seen: set[int] = set()
    out: list[Volume] = []
    # Shorter mount points first, so a drive mounted twice is listed by its main name.
    for mount, fs_type in sorted(candidates, key=lambda c: (len(c[0]), c[0])):
        dev = _device_of(mount)
        if dev is None or dev in seen:
            continue
        try:
            shutil.disk_usage(mount)
        except OSError:
            continue
        seen.add(dev)
        path = home_dir if dev == home_dev else Path(mount) / SCRATCH_DIR_NAME
        out.append(Volume(mount=mount, path=str(path), fs_type=fs_type))
    if home_dev is not None and home_dev not in seen:
        out.insert(0, Volume(mount=str(_nearest_existing(home_dir)), path=str(home_dir)))
    return out


def disk_usage(path: str | Path) -> dict[str, int] | None:
    """Total and free bytes of the drive holding ``path`` (or its nearest existing parent)."""
    try:
        usage = shutil.disk_usage(_nearest_existing(Path(path)))
    except OSError:
        return None
    return {"total": int(usage.total), "free": int(usage.free)}


def can_write(path: str | Path) -> bool:
    """Whether a scratch folder could be created at ``path`` (without creating it)."""
    return os.access(_nearest_existing(Path(path)), os.W_OK)
