"""Scratch disks and memory read-outs."""

from __future__ import annotations

import json
import socket
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from label_ai import scratch as scratch_mod
from label_ai.errors import ApiError
from label_ai.scratch import ScratchStore
from label_ai.server import create_app
from label_ai.system import Volume, list_volumes, parse_mounts, process_rss, system_memory

WSL_MOUNTS = r"""none /usr/lib/modules/6.6 overlay rw 0 0
none /mnt/wsl tmpfs rw 0 0
drivers /usr/lib/wsl/drivers 9p ro 0 0
/dev/sdd / ext4 rw 0 0
/dev/sdd /mnt/wslg/distro ext4 ro 0 0
sysfs /sys sysfs rw 0 0
proc /proc proc rw 0 0
none /run tmpfs rw 0 0
tmpfs /tmp tmpfs rw 0 0
C:\134 /mnt/c 9p rw 0 0
/dev/sde /media/my\040drive exfat rw 0 0
/dev/loop3 /snap/core/1 squashfs ro 0 0
"""


def test_parse_mounts_keeps_real_disks_only():
    mounts = [m for _, m, _ in parse_mounts(WSL_MOUNTS)]
    # tmpfs (RAM) and system mounts are never offered as scratch disks
    assert mounts == ["/", "/mnt/c", "/media/my drive"]


def test_list_volumes_finds_this_machine():
    vols = list_volumes()
    assert vols, "at least the drive holding the home folder"
    assert len({v.path for v in vols}) == len(vols)


def test_memory_readouts_are_numbers_or_none():
    rss = process_rss()
    assert rss is None or rss > 1024**2
    mem = system_memory()
    assert mem is None or 0 < mem["available"] <= mem["total"]


# --------------------------------------------------------------------------- store


@pytest.fixture
def two_disks(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    a.mkdir()
    b.mkdir()
    return [Volume(mount=str(a), path=str(a)), Volume(mount=str(b), path=str(b))]


@pytest.fixture
def store(two_disks):
    s = ScratchStore(volumes=lambda: two_disks, session="test")
    yield s
    s.close()


def test_round_trip_and_delete(store, two_disks):
    a = two_disks[0].path
    store.configure([a], reserve=0)
    assert store.put("k1", b"hello", a) == {"key": "k1", "disk": a, "size": 5}
    assert store.get("k1") == b"hello"
    assert store.used_by_disk() == {a: 5}
    assert store.delete("k1") is True
    assert store.delete("k1") is False
    with pytest.raises(ApiError) as e:
        store.get("k1")
    assert e.value.status == 404


def test_disk_counts_as_full_below_the_reserve(store, two_disks):
    a, b = (v.path for v in two_disks)
    store.configure([a, b], reserve=10**18)  # more than any disk has
    with pytest.raises(ApiError) as e:
        store.put("k", b"x", a)
    assert e.value.status == 507 and e.value.code == "disk_full"
    payload = store.disks()
    assert all(d["full"] for d in payload["disks"])


def test_only_enabled_disks_take_writes(store, two_disks):
    a, b = (v.path for v in two_disks)
    store.configure([b], reserve=0)
    with pytest.raises(ApiError) as e:
        store.put("k", b"x", a)
    assert e.value.status == 400
    with pytest.raises(ApiError):
        store.configure(["/not/a/known/disk"])


def test_order_and_custom_folders(store, two_disks, tmp_path):
    a, b = (v.path for v in two_disks)
    custom = tmp_path / "custom"
    payload = store.configure([b, str(custom), a], custom=[str(custom)], reserve=0)
    by_id = {d["id"]: d for d in payload["disks"]}
    assert [by_id[b]["order"], by_id[str(custom)]["order"], by_id[a]["order"]] == [0, 1, 2]
    assert by_id[str(custom)]["custom"] is True
    assert custom.is_dir()  # created on enable
    with pytest.raises(ApiError):
        store.configure([], custom=["relative/path"])


def test_bad_keys_rejected(store, two_disks):
    store.configure([two_disks[0].path], reserve=0)
    for key in ("../escape", "a/b", "", "x" * 81):
        with pytest.raises(ApiError):
            store.put(key, b"x", two_disks[0].path)


def test_replacing_a_key_on_another_disk_removes_the_old_file(store, two_disks):
    a, b = (v.path for v in two_disks)
    store.configure([a, b], reserve=0)
    store.put("k", b"one", a)
    store.put("k", b"two", b)
    assert store.get("k") == b"two"
    assert not list((Path(a) / "session-test").glob("*.bin"))


def test_close_removes_session_folders_even_for_disabled_disks(two_disks):
    a, b = (v.path for v in two_disks)
    s = ScratchStore(volumes=lambda: two_disks, session="bye")
    s.configure([a, b], reserve=0)
    s.put("k", b"x", a)
    s.configure([b])  # a disabled after use
    s.close()
    assert not (Path(a) / "session-bye").exists()
    assert not (Path(b) / "session-bye").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX pid check")
def test_sweeps_folders_left_by_a_crashed_server(two_disks):
    root = Path(two_disks[0].path)
    proc = subprocess.Popen([sys.executable, "-c", "pass"])
    proc.wait()  # its pid is now free
    stale = root / "session-crashed"
    stale.mkdir()
    (stale / "owner.json").write_text(json.dumps({"pid": proc.pid, "host": socket.gethostname()}))
    (stale / "k.bin").write_bytes(b"old")
    other_host = root / "session-elsewhere"
    other_host.mkdir()
    (other_host / "owner.json").write_text(json.dumps({"pid": proc.pid, "host": "another-machine"}))
    not_ours = root / "session-unknown"
    not_ours.mkdir()

    s = ScratchStore(volumes=lambda: two_disks, session="fresh")
    s.configure([str(root)], reserve=0)
    assert not stale.exists()
    assert other_host.exists() and not_ours.exists()
    s.close()


# --------------------------------------------------------------------------- HTTP


@pytest.fixture
def scratch_client(registry, two_disks):
    store = ScratchStore(volumes=lambda: two_disks, session="http")
    app = create_app(registry, scratch=store)
    with TestClient(app, base_url="http://localhost") as c:
        yield c, store
    assert not any((Path(v.path) / "session-http").exists() for v in two_disks), \
        "shutdown removes scratch files"


def test_system_endpoint(scratch_client):
    client, _ = scratch_client
    body = client.get("/api/system").json()
    assert set(body) >= {"process", "system", "gpu", "loadedModels", "scratchBytes", "device", "maxLoaded"}
    assert body["loadedModels"] == [] and body["scratchBytes"] == 0


def test_scratch_http_round_trip(scratch_client, two_disks):
    client, store = scratch_client
    a, b = (v.path for v in two_disks)
    r = client.post("/api/scratch/config", json={"enabled": [b, a], "reserveBytes": 0})
    assert r.status_code == 200
    assert [d["order"] for d in r.json()["disks"]] == [1, 0]

    payload = "data:image/png;base64," + "A" * 5000
    r = client.put("/api/scratch/blobs/h1", params={"disk": b}, content=payload.encode())
    assert r.status_code == 200 and r.json()["size"] == len(payload)
    assert client.get("/api/scratch/blobs/h1").content.decode() == payload
    assert client.get("/api/system").json()["scratchBytes"] == len(payload)
    used = {d["id"]: d["used"] for d in client.get("/api/scratch").json()["disks"]}
    assert used == {a: 0, b: len(payload)}

    assert client.delete("/api/scratch/blobs/h1").json()["deleted"] is True
    assert client.get("/api/scratch/blobs/h1").status_code == 404
    client.put("/api/scratch/blobs/h2", params={"disk": a}, content=b"x")
    assert client.delete("/api/scratch/blobs").json() == {"deleted": 1}


def test_scratch_full_is_507(scratch_client, two_disks):
    client, _ = scratch_client
    a = two_disks[0].path
    client.post("/api/scratch/config", json={"enabled": [a], "reserveBytes": 10**18})
    r = client.put("/api/scratch/blobs/k", params={"disk": a}, content=b"x")
    assert r.status_code == 507 and r.json()["error"]["code"] == "disk_full"


def test_scratch_blob_size_limit(scratch_client, two_disks, monkeypatch):
    client, _ = scratch_client
    monkeypatch.setattr(scratch_mod, "MAX_BLOB_BYTES", 4)
    a = two_disks[0].path
    client.post("/api/scratch/config", json={"enabled": [a], "reserveBytes": 0})
    r = client.put("/api/scratch/blobs/k", params={"disk": a}, content=b"12345")
    assert r.status_code == 400


def test_cors_allows_put_from_the_editor(scratch_client):
    client, _ = scratch_client
    pre = client.options("/api/scratch/blobs/k", headers={
        "Origin": "http://localhost:5173", "Access-Control-Request-Method": "PUT"})
    assert pre.status_code == 200
    assert "PUT" in pre.headers["access-control-allow-methods"]
