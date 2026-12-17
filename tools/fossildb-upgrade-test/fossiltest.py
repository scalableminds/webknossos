#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["grpcio>=1.66", "grpcio-tools>=1.66", "lz4>=4.3"]
# ///
"""
Test harness for FossilDB upgrades: runs an old and a new FossilDB version side by side on copies
of the same database, compares their contents byte by byte and benchmarks webknossos-like workloads.

See README.md next to this file for the playbook. Quick overview:

  fossiltest.py prepare --source <data dir>       # copy a stopped DB (or --source-backup <backup dir>)
  fossiltest.py seed --preset medium              # optional: add synthetic data (written by the old version)
  fossiltest.py clone                             # source -> instances a (old) and b (new)
  fossiltest.py start a b && fossiltest.py compare
  fossiltest.py compact b && fossiltest.py compare
  fossiltest.py bench a --label old ...           # see README for the full sequence
  fossiltest.py report

All state lives in the work directory (--work, $FOSSILTEST_WORK, default: webknossos/fossildb/upgrade-test).
"""

from __future__ import annotations

import argparse
import concurrent.futures
import fcntl
import hashlib
import importlib
import itertools
import json
import os
import random
import re
import shutil
import signal
import statistics
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
import zlib
from dataclasses import dataclass, field
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
WK_ROOT = SCRIPT_DIR.parent.parent
PROTO_FILE = WK_ROOT / "webknossos-datastore" / "proto" / "fossildbapi.proto"
DEFAULT_WORK = WK_ROOT / "fossildb" / "upgrade-test"
DEFAULT_COLLECTIONS = (
    "skeletons,skeletonTreeBodies,volumes,volumeData,volumeSegmentIndex,editableMappingsInfo,"
    "editableMappingsAgglomerateToGraph,editableMappingsSegmentToAgglomerate,annotations,annotationUpdates"
)
INSTANCES = {"source": 7250, "a": 7251, "b": 7252}
DEFAULT_INSTANCE_VERSION = {"source": "old", "a": "old", "b": "new"}
BENCH_PREFIX = "__fossiltest__"
GRPC_OPTIONS = [("grpc.max_receive_message_length", 2**31 - 1), ("grpc.max_send_message_length", 2**31 - 1)]

pb = None  # generated fossildbapi_pb2
pb_grpc = None  # generated fossildbapi_pb2_grpc
grpc = None


# --------------------------------------------------------------------------------------------------------------------
# Work dir, config, processes
# --------------------------------------------------------------------------------------------------------------------


@dataclass
class Work:
    root: Path

    @property
    def config_file(self) -> Path:
        return self.root / "config.json"

    def config(self) -> dict:
        if not self.config_file.exists():
            die(f"No config in {self.root}. Run `prepare` first.")
        return json.loads(self.config_file.read_text())

    def save_config(self, config: dict) -> None:
        self.root.mkdir(parents=True, exist_ok=True)
        self.config_file.write_text(json.dumps(config, indent=2) + "\n")

    def instance_dir(self, name: str) -> Path:
        return self.root / "instances" / name

    def data_dir(self, name: str) -> Path:
        return self.instance_dir(name) / "data"

    def backup_dir(self, name: str) -> Path:
        return self.instance_dir(name) / "backup"

    def pid_file(self, name: str) -> Path:
        return self.instance_dir(name) / "fossildb.pid"

    def log_file(self, name: str) -> Path:
        return self.root / "logs" / f"{name}.log"

    def jar(self, version: str) -> Path:
        return self.root / "jars" / f"fossildb-{version}.jar"

    @property
    def results_dir(self) -> Path:
        d = self.root / "results"
        d.mkdir(parents=True, exist_ok=True)
        return d


def die(msg: str) -> None:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def log(msg: str) -> None:
    print(f"[{time.strftime('%H:%M:%S')}] {msg}", flush=True)


def resolve_version(config: dict, version: str) -> str:
    return {"old": config["old_version"], "new": config["new_version"]}.get(version, version)


def ensure_jar(work: Work, version: str) -> Path:
    jar = work.jar(version)
    if not jar.exists():
        jar.parent.mkdir(parents=True, exist_ok=True)
        url = f"https://github.com/scalableminds/fossildb/releases/download/{version}/fossildb.jar"
        log(f"Downloading {url}")
        tmp = jar.with_suffix(".part")
        urllib.request.urlretrieve(url, tmp)
        tmp.rename(jar)
    reported = subprocess.run(["java", "-jar", str(jar), "--version"], capture_output=True, text=True).stdout.strip()
    if reported != version:
        die(f"{jar} reports version {reported!r}, expected {version!r}")
    return jar


def remove_dir(path: Path) -> None:
    """Removes a directory inside the work dir. Uses `trash` when available so that nothing is lost by accident."""
    if not path.exists():
        return
    if shutil.which("trash"):
        subprocess.run(["trash", str(path)], check=True)
    else:
        shutil.rmtree(path)


def copy_dir(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    if sys.platform == "darwin":
        # -c clones on APFS (instant, no extra space), falls back to a normal copy otherwise
        if subprocess.run(["cp", "-Rpc", str(src), str(dst)]).returncode == 0:
            return
        if dst.exists():
            remove_dir(dst)
        subprocess.run(["cp", "-Rp", str(src), str(dst)], check=True)
    else:
        subprocess.run(["cp", "-a", "--reflink=auto", str(src), str(dst)], check=True)


def db_is_locked(data_dir: Path) -> bool:
    """RocksDB holds an fcntl lock on data/LOCK while the DB is open."""
    lock_file = data_dir / "LOCK"
    if not lock_file.exists():
        return False
    with open(lock_file, "r+") as f:
        try:
            fcntl.lockf(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            fcntl.lockf(f, fcntl.LOCK_UN)
            return False
        except OSError:
            return True


def dir_size(path: Path) -> int:
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def running_pid(work: Work, name: str) -> int | None:
    pid_file = work.pid_file(name)
    if not pid_file.exists():
        return None
    pid = int(pid_file.read_text().strip())
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return None
    cmd = subprocess.run(["ps", "-o", "command=", "-p", str(pid)], capture_output=True, text=True).stdout
    return pid if "fossildb" in cmd else None


def rss_mb(pid: int | None) -> float | None:
    if pid is None:
        return None
    out = subprocess.run(["ps", "-o", "rss=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return round(int(out) / 1024, 1) if out else None


def instance_port(work: Work, name: str) -> int:
    port_file = work.instance_dir(name) / "port"
    return int(port_file.read_text()) if port_file.exists() else INSTANCES[name]


def instance_version(work: Work, name: str) -> str | None:
    version_file = work.instance_dir(name) / "running_version"
    return version_file.read_text().strip() if version_file.exists() else None


def start_instance(work: Work, name: str, version: str | None, port: int | None, extra_args: list[str]) -> None:
    config = work.config()
    if running_pid(work, name):
        log(f"{name} is already running (version {instance_version(work, name)}, port {instance_port(work, name)})")
        return
    data_dir = work.data_dir(name)
    if not data_dir.exists():
        die(f"{data_dir} does not exist. Run `clone` (or `prepare`) first.")
    if db_is_locked(data_dir):
        die(f"{data_dir} is locked by another process")
    version = resolve_version(config, version or DEFAULT_INSTANCE_VERSION[name])
    port = port or INSTANCES[name]
    jar = ensure_jar(work, version)
    args = ["java", *config.get("java_args", []), "-jar", str(jar),
            "-p", str(port), "-c", config["collections"],
            "-d", str(data_dir), "-b", str(work.backup_dir(name)),
            *config.get("fossildb_args", []), *extra_args]
    work.log_file(name).parent.mkdir(parents=True, exist_ok=True)
    with open(work.log_file(name), "a") as logf:
        logf.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} starting {' '.join(args)}\n")
        logf.flush()
        proc = subprocess.Popen(args, stdout=logf, stderr=subprocess.STDOUT, start_new_session=True)
    work.pid_file(name).write_text(str(proc.pid))
    (work.instance_dir(name) / "port").write_text(str(port))
    (work.instance_dir(name) / "running_version").write_text(version)
    deadline = time.time() + 300
    while time.time() < deadline:
        if proc.poll() is not None:
            die(f"{name} exited with code {proc.returncode}, see {work.log_file(name)}")
        try:
            reply = stub_for(work, name).Health(pb.HealthRequest(), timeout=2)
            if reply.success:
                log(f"{name} is up: FossilDB {version} on port {port} (pid {proc.pid}, data {data_dir})")
                return
        except grpc.RpcError:
            pass
        time.sleep(0.5)
    die(f"{name} did not become healthy within 300s, see {work.log_file(name)}")


def stop_instance(work: Work, name: str) -> None:
    pid = running_pid(work, name)
    if pid is None:
        return
    log_file = work.log_file(name)
    log_offset = log_file.stat().st_size if log_file.exists() else 0
    os.kill(pid, signal.SIGTERM)
    deadline = time.time() + 120
    shut_down_at = None
    while time.time() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            break
        if shut_down_at is None and log_file.exists():
            with open(log_file, "rb") as f:
                f.seek(log_offset)
                if b"Server shut down" in f.read():
                    shut_down_at = time.time()
        if shut_down_at and time.time() - shut_down_at > 10:
            # FossilDB < 0.1.42 leaks native handles (e.g. after RestoreFromBackup), so the JVM can hang after
            # the shutdown hook already closed RocksDB. Killing it then is safe.
            log(f"{name} closed RocksDB but the JVM did not exit, killing it")
            os.kill(pid, signal.SIGKILL)
            break
        time.sleep(0.3)
    else:
        log(f"{name} did not stop within 120s, killing it")
        os.kill(pid, signal.SIGKILL)
    work.pid_file(name).unlink(missing_ok=True)
    log(f"{name} stopped")


# --------------------------------------------------------------------------------------------------------------------
# gRPC
# --------------------------------------------------------------------------------------------------------------------


def load_grpc(work: Work) -> None:
    global pb, pb_grpc, grpc
    import grpc as _grpc
    from grpc_tools import protoc

    gen_dir = work.root / "gen"
    gen_dir.mkdir(parents=True, exist_ok=True)
    proto_hash = hashlib.sha256(PROTO_FILE.read_bytes()).hexdigest()
    stamp = gen_dir / "proto.sha256"
    if not stamp.exists() or stamp.read_text() != proto_hash:
        import grpc_tools

        include = Path(grpc_tools.__file__).parent / "_proto"
        code = protoc.main(["protoc", f"-I{PROTO_FILE.parent}", f"-I{include}", f"--python_out={gen_dir}",
                            f"--grpc_python_out={gen_dir}", str(PROTO_FILE)])
        if code != 0:
            die("protoc failed")
        stamp.write_text(proto_hash)
    sys.path.insert(0, str(gen_dir))
    grpc = _grpc
    pb = importlib.import_module("fossildbapi_pb2")
    pb_grpc = importlib.import_module("fossildbapi_pb2_grpc")


_stubs: dict = {}
_stubs_lock = threading.Lock()


def stub_for(work: Work, name: str):
    address = f"localhost:{instance_port(work, name)}"
    with _stubs_lock:
        if address not in _stubs:
            channel = grpc.insecure_channel(address, options=GRPC_OPTIONS)
            _stubs[address] = pb_grpc.FossilDBStub(channel)
        return _stubs[address]


def check(reply, what: str):
    if not reply.success:
        raise RuntimeError(f"{what} failed: {reply.errorMessage}")
    return reply


def iter_keys(stub, collection: str, page: int = 1000, prefix: str | None = None):
    after = None
    while True:
        request = pb.ListKeysRequest(collection=collection, limit=page)
        if after is not None:
            request.startAfterKey = after
        if prefix is not None:
            request.prefix = prefix
        keys = list(check(stub.ListKeys(request), f"ListKeys {collection}").keys)
        yield from keys
        if len(keys) < page:
            return
        after = keys[-1]


def get_all_versions(stub, collection: str, key: str):
    reply = check(stub.GetMultipleVersions(pb.GetMultipleVersionsRequest(collection=collection, key=key)),
                  f"GetMultipleVersions {collection}/{key}")
    return list(reply.versions), list(reply.values)


VERSION_CHUNK_BYTES = 64 * 1024 * 1024


def list_versions(stub, collection: str, key: str) -> list[int]:
    reply = check(stub.ListVersions(pb.ListVersionsRequest(collection=collection, key=key)),
                  f"ListVersions {collection}/{key}")
    return sorted(reply.versions, reverse=True)


def version_chunks(stub, collection: str, key: str, versions: list[int]) -> list[list[int]]:
    """Splits a key's versions (newest first) into chunks of about VERSION_CHUNK_BYTES, estimated from the newest
    value. A key's whole history can exceed gRPC's 2 GB message limit (e.g. a big skeleton with hundreds of
    versions), so it has to be fetched in version ranges."""
    if len(versions) <= 1:
        return [versions] if versions else []
    latest = len(check(stub.Get(pb.GetRequest(collection=collection, key=key, version=versions[0], mayBeEmpty=True)),
                       f"Get {collection}/{key}").value)
    per_chunk = max(1, VERSION_CHUNK_BYTES // max(latest, 1))
    return [versions[i:i + per_chunk] for i in range(0, len(versions), per_chunk)]


def get_version_chunk(stub, collection: str, key: str, chunk: list[int]):
    reply = check(stub.GetMultipleVersions(pb.GetMultipleVersionsRequest(
        collection=collection, key=key, newestVersion=chunk[0], oldestVersion=chunk[-1])),
        f"GetMultipleVersions {collection}/{key}@{chunk[-1]}..{chunk[0]}")
    return list(reply.versions), list(reply.values)


def scan_prefix(stub, collection: str, prefix: str, version: int | None = None, batch: int = 64):
    """Like webknossos' VersionedFossilDbIterator: pages through all keys with a prefix via GetMultipleKeys."""
    after = None
    while True:
        request = pb.GetMultipleKeysRequest(collection=collection, prefix=prefix, limit=batch)
        if after is not None:
            request.startAfterKey = after
        if version is not None:
            request.version = version
        reply = check(stub.GetMultipleKeys(request), f"GetMultipleKeys {collection} {prefix}")
        if not reply.keys:
            return
        yield from zip(reply.keys, reply.actualVersions, reply.values)
        after = reply.keys[-1]


def key_group(key: str) -> str | None:
    """The prefix webknossos scans with (e.g. the volume tracing id of a bucket key), or None for flat keys."""
    return key.split("/", 1)[0] + "/" if "/" in key else None


def sampled(key: str, rate: float) -> bool:
    return rate >= 1.0 or (zlib.crc32(key.encode()) % 1_000_000) < rate * 1_000_000


# --------------------------------------------------------------------------------------------------------------------
# Commands
# --------------------------------------------------------------------------------------------------------------------


def cmd_prepare(work: Work, args) -> None:
    if args.source and args.source_backup:
        die("Pass either --source or --source-backup")
    if not args.source and not args.source_backup:
        die("Pass --source <data dir> or --source-backup <backup dir>")
    config = {
        "old_version": args.old,
        "new_version": args.new,
        "collections": args.collections,
        "fossildb_args": ["-r", str(Path(args.options_file).resolve())] if args.options_file else [],
        "java_args": args.java_args.split() if args.java_args else [],
        "source": str(Path(args.source or args.source_backup).resolve()),
        "source_kind": "data" if args.source else "backup",
        "prepared_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    source_dir = work.instance_dir("source")
    if source_dir.exists():
        if not args.force:
            die(f"{source_dir} exists. Pass --force to replace it (it is moved to the trash).")
        stop_instance(work, "source")
        remove_dir(source_dir)
    work.save_config(config)
    ensure_jar(work, args.old)
    ensure_jar(work, args.new)
    if args.source:
        src = Path(args.source).resolve()
        if not (src / "CURRENT").exists():
            die(f"{src} does not look like a RocksDB data dir (no CURRENT file)")
        if db_is_locked(src):
            die(f"{src} is in use by a running FossilDB. Stop it, or use a backup (--source-backup).")
        log(f"Copying {src} -> {work.data_dir('source')}")
        copy_dir(src, work.data_dir("source"))
    else:
        src = Path(args.source_backup).resolve()
        log(f"Copying backup {src} -> {work.backup_dir('source')}")
        copy_dir(src, work.backup_dir("source"))
        work.data_dir("source").mkdir(parents=True)
        start_instance(work, "source", "old", None, [])
        log("Restoring from backup")
        check(stub_for(work, "source").RestoreFromBackup(pb.RestoreFromBackupRequest()), "RestoreFromBackup")
        stop_instance(work, "source")
    log(f"Prepared {work.root}: source {dir_size(work.data_dir('source')) / 1e6:.1f} MB, "
        f"old={args.old}, new={args.new}")


def cmd_clone(work: Work, args) -> None:
    if running_pid(work, "source"):
        die("Stop the source instance first (`stop source`)")
    for name in args.instances:
        if name == "source":
            die("Cannot clone onto source")
        if running_pid(work, name):
            die(f"Stop {name} first")
        if work.instance_dir(name).exists():
            log(f"Moving old {work.instance_dir(name)} to the trash")
            remove_dir(work.instance_dir(name))
        copy_dir(work.data_dir("source"), work.data_dir(name))
        log(f"Cloned source -> {name}")


def cmd_start(work: Work, args) -> None:
    for name in args.instances:
        start_instance(work, name, args.version, args.port, args.fossildb_arg or [])


def cmd_stop(work: Work, args) -> None:
    for name in args.instances or list(INSTANCES):
        stop_instance(work, name)


def cmd_status(work: Work, args) -> None:
    config = work.config()
    print(json.dumps({k: v for k, v in config.items()}, indent=2))
    for name in INSTANCES:
        if not work.instance_dir(name).exists():
            continue
        pid = running_pid(work, name)
        state = f"running {instance_version(work, name)} on :{instance_port(work, name)}, pid {pid}, " \
                f"RSS {rss_mb(pid)} MB" if pid else "stopped"
        print(f"{name:7s} {state}; {sst_stats(work.data_dir(name))}")


# The properties block stores "rocksdb.compression" (prefix-compressed, so only its tail is reliable) followed by the value
SST_COMPRESSION_RE = re.compile(rb"ression(Snappy|LZ4HC|LZ4|ZSTDNotFinal|ZSTD|NoCompression|Zlib|BZip2)")


def sst_stats(data_dir: Path) -> dict:
    """Data dir size and per-compression counts of SST files (read from each file's properties block)."""
    files = sorted(data_dir.glob("*.sst"))
    by_compression: dict[str, dict] = {}
    for f in files:
        with open(f, "rb") as fh:
            fh.seek(max(0, f.stat().st_size - 256 * 1024))
            tail = fh.read()
        match = SST_COMPRESSION_RE.search(tail)
        # No properties block yet: the file is still being written by a flush or compaction
        kind = match.group(1).decode() if match else "unfinished"
        entry = by_compression.setdefault(kind, {"files": 0, "mb": 0.0})
        entry["files"] += 1
        entry["mb"] = round(entry["mb"] + f.stat().st_size / 1e6, 1)
    return {"total_mb": round(dir_size(data_dir) / 1e6, 1), "sst_files": len(files), "sst_by_compression": by_compression}


def cmd_stats(work: Work, args) -> None:
    for name in args.instances:
        pid = running_pid(work, name)
        print(name, json.dumps({**sst_stats(work.data_dir(name)), "rss_mb": rss_mb(pid),
                                "version": instance_version(work, name) if pid else None}))


@dataclass
class CollectionDiff:
    keys_a: int = 0
    keys_b: int = 0
    keys_compared: int = 0
    versions_compared: int = 0
    bytes_compared: int = 0
    prefixes_scanned: int = 0
    scan_entries_compared: int = 0
    mismatches: list = field(default_factory=list)

    def mismatch(self, what: str) -> None:
        if len(self.mismatches) < 20:
            self.mismatches.append(what)
        elif len(self.mismatches) == 20:
            self.mismatches.append("... (more mismatches omitted)")


def cmd_compare(work: Work, args) -> None:
    a, b = args.instances
    stub_a, stub_b = stub_for(work, a), stub_for(work, b)
    for name in (a, b):
        if not running_pid(work, name):
            die(f"{name} is not running")
    collections = work.config()["collections"].split(",")
    result = {"a": a, "b": b, "version_a": instance_version(work, a), "version_b": instance_version(work, b),
              "sample_rate": args.sample_rate, "collections": {}}
    started = time.time()
    total_mismatches = 0
    with concurrent.futures.ThreadPoolExecutor(args.threads) as pool:
        for collection in collections:
            diff = CollectionDiff()
            keys_to_compare, groups = [], set()
            keys_a, keys_b = iter_keys(stub_a, collection), iter_keys(stub_b, collection)
            while True:
                key_a, key_b = next(keys_a, None), next(keys_b, None)
                if key_a is None and key_b is None:
                    break
                diff.keys_a += key_a is not None
                diff.keys_b += key_b is not None
                if key_a != key_b:
                    diff.mismatch(f"key list differs: {a}={key_a!r} {b}={key_b!r}")
                    break
                if sampled(key_a, args.sample_rate):
                    keys_to_compare.append(key_a)
                group = key_group(key_a)
                if group and sampled(group, args.sample_rate):
                    groups.add(group)

            def compare_key(key):
                versions_a, versions_b = list_versions(stub_a, collection, key), list_versions(stub_b, collection, key)
                if versions_a != versions_b:
                    return len(versions_a), 0, [f"{key}: versions differ ({len(versions_a)} vs {len(versions_b)})"]
                problems, n_bytes = [], 0
                # Fetches the same version ranges from both instances, so only one chunk per instance is in memory
                for chunk in version_chunks(stub_a, collection, key, versions_a):
                    chunk_a, values_a = get_version_chunk(stub_a, collection, key, chunk)
                    chunk_b, values_b = get_version_chunk(stub_b, collection, key, chunk)
                    if chunk_a != chunk_b:
                        problems.append(f"{key}: GetMultipleVersions {chunk_a[-1:]}..{chunk_a[:1]} returned different "
                                        f"versions ({len(chunk_a)} vs {len(chunk_b)})")
                    for version, value_a, value_b in zip(chunk_a, values_a, values_b):
                        if value_a != value_b:
                            problems.append(f"{key}@{version}: value differs ({len(value_a)} vs {len(value_b)} bytes)")
                    n_bytes += sum(map(len, values_a))
                return len(versions_a), n_bytes, problems

            for n_versions, n_bytes, problems in pool.map(compare_key, keys_to_compare):
                diff.keys_compared += 1
                diff.versions_compared += n_versions
                diff.bytes_compared += n_bytes
                for problem in problems:
                    diff.mismatch(problem)

            if not args.no_scan:
                def compare_scan(group):
                    # Streams both scans in lockstep, so huge volume tracings don't need to fit into memory
                    count = 0
                    for entry_a, entry_b in itertools.zip_longest(scan_prefix(stub_a, collection, group),
                                                                  scan_prefix(stub_b, collection, group)):
                        if entry_a != entry_b:
                            where = (entry_a or entry_b)[0]
                            return count, [f"GetMultipleKeys scan of {group} differs at entry {count} ({where})"]
                        count += 1
                    return count, []

                for n_entries, problems in pool.map(compare_scan, sorted(groups)):
                    diff.prefixes_scanned += 1
                    diff.scan_entries_compared += n_entries
                    for problem in problems:
                        diff.mismatch(problem)

            total_mismatches += len(diff.mismatches)
            result["collections"][collection] = diff.__dict__
            status = "OK" if not diff.mismatches else f"{len(diff.mismatches)} MISMATCHES"
            log(f"{collection:38s} keys {diff.keys_a:>8} / {diff.keys_b:<8} compared {diff.keys_compared:>8} keys, "
                f"{diff.versions_compared:>9} versions, {diff.bytes_compared / 1e6:>9.1f} MB, "
                f"{diff.prefixes_scanned:>5} prefix scans  {status}")
            for problem in diff.mismatches:
                log(f"    {problem}")
    result["seconds"] = round(time.time() - started, 1)
    result["ok"] = total_mismatches == 0
    out = work.results_dir / f"compare-{args.label or f'{a}-vs-{b}'}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    out.write_text(json.dumps(result, indent=2))
    log(f"{'IDENTICAL' if result['ok'] else 'DIFFERENT'} ({result['seconds']}s). Written to {out}")
    if not result["ok"]:
        sys.exit(1)


def cmd_backup(work: Work, args) -> None:
    name = args.instance
    if not running_pid(work, name):
        die(f"{name} is not running")
    reply = check(stub_for(work, name).Backup(pb.BackupRequest(), timeout=None), "Backup")
    log(f"Backup {reply.id} of {name} ({reply.size / 1e6:.1f} MB) written to {work.backup_dir(name)}")


def cmd_compact(work: Work, args) -> None:
    for name in args.instances:
        if not running_pid(work, name):
            die(f"{name} is not running")
        before = sst_stats(work.data_dir(name))
        log(f"Compacting {name} ({instance_version(work, name)}), before: {before}")
        started = time.time()
        check(stub_for(work, name).CompactAllData(pb.CompactAllDataRequest(), timeout=None), "CompactAllData")
        seconds = round(time.time() - started, 1)
        after = sst_stats(work.data_dir(name))
        log(f"Compacted {name} in {seconds}s, after: {after}")
        out = work.results_dir / f"compact-{name}-{time.strftime('%Y%m%d-%H%M%S')}.json"
        out.write_text(json.dumps({"instance": name, "version": instance_version(work, name), "seconds": seconds,
                                   "before": before, "after": after}, indent=2))


# --------------------------------------------------------------------------------------------------------------------
# Synthetic data
# --------------------------------------------------------------------------------------------------------------------

SEED_PRESETS = {
    # volume tracings x buckets, one big tracing, annotations x update groups, skeletons
    "tiny": dict(volumes=3, buckets=200, big_buckets=2_000, annotations=10, updates=100, skeletons=10),
    "small": dict(volumes=10, buckets=1_000, big_buckets=20_000, annotations=50, updates=300, skeletons=30),
    "medium": dict(volumes=20, buckets=2_000, big_buckets=100_000, annotations=100, updates=1_000, skeletons=50),
}


def make_bucket_payloads(rng: random.Random, count: int) -> list[bytes]:
    """LZ4-compressed uint32 32^3 segmentation buckets, like webknossos stores them in volumeData."""
    import lz4.block

    payloads = []
    for _ in range(count):
        segments = [rng.randrange(1, 2**31) for _ in range(rng.randint(1, 6))]
        if rng.random() < 0.15:
            segments = [0]
        cx, cy, cz = rng.randrange(32), rng.randrange(32), rng.randrange(32)
        radius = rng.randint(4, 40)
        noise = rng.random() * 0.02
        out = bytearray()
        for z in range(32):
            for y in range(32):
                row = bytearray()
                for x in range(32):
                    d = (x - cx) ** 2 + (y - cy) ** 2 + (z - cz) ** 2
                    seg = segments[min(len(segments) - 1, d // max(1, radius * radius // len(segments)))]
                    if noise and rng.random() < noise:
                        seg = rng.choice(segments)
                    row += seg.to_bytes(4, "little")
                out += row
        payloads.append(lz4.block.compress(bytes(out), store_size=False))
    return payloads


def make_update_group(rng: random.Random, tracing_id: str, version: int) -> bytes:
    actions = []
    for _ in range(rng.randint(1, 30)):
        kind = rng.choice(["createNode", "createEdge", "updateBucket", "updateTracing", "updateSegment"])
        value = {"actionTracingId": tracing_id, "actionTimestamp": 1700000000000 + version * 1000}
        if kind == "createNode":
            value.update(id=rng.randrange(10**6), treeId=rng.randrange(500),
                         position=[rng.randrange(10**4) for _ in range(3)], radius=rng.random() * 10,
                         rotation=[0, 0, 0], viewport=1, mag=1, bitDepth=8, interpolation=True)
        elif kind == "createEdge":
            value.update(treeId=rng.randrange(500), source=rng.randrange(10**6), target=rng.randrange(10**6))
        elif kind == "updateBucket":
            value.update(position=[rng.randrange(10**4) for _ in range(3)], mag=[1, 1, 1],
                         base64Data="".join(rng.choices("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123456789+/", k=rng.randint(200, 6000))))
        elif kind == "updateTracing":
            value.update(editPosition=[rng.randrange(10**4) for _ in range(3)], editRotation=[0, 0, 0], zoomLevel=rng.random() * 3)
        else:
            value.update(id=rng.randrange(10**6), name=f"Segment {rng.randrange(1000)}", color=None, groupId=None)
        actions.append({"name": kind, "value": value})
    return json.dumps(actions).encode()


def make_skeleton(rng: random.Random) -> bytes:
    import struct

    nodes = rng.randint(100, 20_000)
    parts = [struct.pack("<iiiif", rng.randrange(10**6), rng.randrange(10**4), rng.randrange(10**4),
                         rng.randrange(10**4), 1.0) for _ in range(nodes)]
    return b"".join(parts)


def cmd_seed(work: Work, args) -> None:
    name = args.instance
    if not running_pid(work, name):
        die(f"{name} is not running (`start {name}` first; seed the source with the old version)")
    preset = SEED_PRESETS[args.preset]
    rng = random.Random(args.random_seed)
    stub = stub_for(work, name)
    log(f"Generating bucket payloads")
    payloads = make_bucket_payloads(rng, 300)
    log(f"Seeding {name} ({instance_version(work, name)}) with preset {args.preset}: {preset}")
    written = {"entries": 0, "bytes": 0}

    def put(collection: str, entries: list[tuple[str, int, bytes]]):
        for i in range(0, len(entries), 500):
            chunk = entries[i:i + 500]
            pairs = [pb.VersionedKeyValuePairProto(key=k, version=v, value=val) for k, v, val in chunk]
            check(stub.PutMultipleKeysWithMultipleVersions(
                pb.PutMultipleKeysWithMultipleVersionsRequest(collection=collection, versionedKeyValuePairs=pairs)),
                "PutMultipleKeysWithMultipleVersions")
            written["entries"] += len(chunk)
            written["bytes"] += sum(len(val) for _, _, val in chunk)

    def volume(n_buckets: int):
        tracing_id = str(uuid.UUID(int=rng.getrandbits(128)))
        put("volumes", [(tracing_id, v, os.urandom(64) + b"\x00" * 400) for v in range(3)])
        entries = []
        side = max(1, round((n_buckets / 1.3) ** (1 / 3)))
        coords = [(x, y, z) for x in range(side) for y in range(side) for z in range(side)]
        for i, (x, y, z) in enumerate(coords[:n_buckets]):
            mags = ["1"] + (["2-2-1"] if i % 4 == 0 else []) + (["4-4-2"] if i % 16 == 0 else [])
            for mag in mags:
                key = f"{tracing_id}/{mag}/[{x},{y},{z}]"
                n_versions = 1 + (rng.random() < 0.3) + (rng.random() < 0.1)
                for version in sorted(rng.sample(range(1, 50), n_versions)):
                    entries.append((key, version, rng.choice(payloads)))
            if len(entries) > 5000:
                put("volumeData", entries)
                entries = []
        put("volumeData", entries)

    for i in range(preset["volumes"]):
        volume(preset["buckets"])
    log(f"Seeding one big volume tracing with {preset['big_buckets']} buckets")
    volume(preset["big_buckets"])
    log("Seeding annotations, update groups and skeletons")
    for _ in range(preset["annotations"]):
        annotation_id = "%024x" % rng.getrandbits(96)
        tracing_id = str(uuid.UUID(int=rng.getrandbits(128)))
        put("annotationUpdates", [(annotation_id, v, make_update_group(rng, tracing_id, v))
                                  for v in range(1, preset["updates"] + 1)])
        put("annotations", [(annotation_id, v, os.urandom(32) + tracing_id.encode() * 8)
                            for v in range(0, preset["updates"] + 1, 50)])
    for _ in range(preset["skeletons"]):
        tracing_id = str(uuid.UUID(int=rng.getrandbits(128)))
        put("skeletons", [(tracing_id, v, make_skeleton(rng)) for v in range(3)])
    log(f"Seeded {written['entries']} entries, {written['bytes'] / 1e6:.1f} MB")


# --------------------------------------------------------------------------------------------------------------------
# Benchmark
# --------------------------------------------------------------------------------------------------------------------


def build_bench_keys(work: Work, name: str, per_collection: int) -> dict:
    """Samples keys once (from whatever instance is running) so that every benchmark run uses the same requests."""
    path = work.root / "bench-keys.json"
    if path.exists():
        return json.loads(path.read_text())
    stub = stub_for(work, name)
    rng = random.Random(42)
    keys: dict = {}
    log(f"Sampling benchmark keys from {name}")
    for collection in ("volumeData", "skeletons", "annotationUpdates", "annotations", "volumes"):
        reservoir, groups = [], {}
        for i, key in enumerate(iter_keys(stub, collection)):
            if key.startswith(BENCH_PREFIX):
                continue
            if len(reservoir) < per_collection:
                reservoir.append(key)
            elif (j := rng.randrange(i + 1)) < per_collection:
                reservoir[j] = key
            group = key_group(key)
            if group:
                groups[group] = groups.get(group, 0) + 1
        keys[collection] = sorted(reservoir)
        if groups:
            keys[f"{collection}:prefixes"] = groups
    newest = {}
    for key in keys.get("annotationUpdates", []):
        reply = check(stub.ListVersions(pb.ListVersionsRequest(collection="annotationUpdates", key=key, limit=1)), "ListVersions")
        if reply.versions:
            newest[key] = reply.versions[0]
    keys["annotationUpdates:newest"] = newest
    path.write_text(json.dumps(keys))
    log(f"Benchmark keys written to {path}")
    return keys


def percentile(sorted_values: list[float], p: float) -> float:
    if not sorted_values:
        return float("nan")
    k = (len(sorted_values) - 1) * p
    lo, hi = int(k), min(int(k) + 1, len(sorted_values) - 1)
    return sorted_values[lo] + (sorted_values[hi] - sorted_values[lo]) * (k - lo)


def run_workload(ops: list, concurrency: int) -> dict:
    latencies: list[float] = []
    lock = threading.Lock()
    items = 0

    def run(op):
        nonlocal items
        started = time.perf_counter()
        n = op()
        elapsed = time.perf_counter() - started
        with lock:
            latencies.append(elapsed)
            items += n or 0

    started = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(concurrency) as pool:
        list(pool.map(run, ops))
    wall = time.perf_counter() - started
    latencies.sort()
    ms = lambda s: round(s * 1000, 3)
    return {"ops": len(latencies), "items": items, "wall_s": round(wall, 3),
            "ops_per_s": round(len(latencies) / wall, 1) if wall else None,
            "p50_ms": ms(percentile(latencies, 0.5)), "p90_ms": ms(percentile(latencies, 0.9)),
            "p99_ms": ms(percentile(latencies, 0.99)), "max_ms": ms(latencies[-1]) if latencies else None,
            "mean_ms": ms(statistics.fmean(latencies)) if latencies else None}


def bench_workloads(work: Work, name: str, keys: dict, args) -> dict:
    stub = stub_for(work, name)
    rng = random.Random(args.random_seed)
    n = args.ops
    workloads = {}
    selected = set(args.workloads.split(",")) if args.workloads else None
    want = lambda w: selected is None or w in selected

    def pick(collection: str, count: int) -> list[str]:
        pool = keys.get(collection) or []
        return [rng.choice(pool) for _ in range(count)] if pool else []

    if want("get_bucket") and (ks := pick("volumeData", n)):
        workloads["get_bucket"] = ([lambda k=k: len(stub.Get(pb.GetRequest(collection="volumeData", key=k, mayBeEmpty=True)).value) and 1
                                    for k in ks], args.concurrency)
    if want("get_bucket_list") and keys.get("volumeData"):
        batches = [pick("volumeData", 64) for _ in range(max(1, n // 32))]
        workloads["get_bucket_list"] = ([lambda b=b: len(check(stub.GetMultipleKeysByList(
            pb.GetMultipleKeysByListRequest(collection="volumeData", keys=b)), "GetMultipleKeysByList").versionValueBoxes)
                                         for b in batches], args.concurrency)
    if want("get_skeleton") and (ks := pick("skeletons", max(1, n // 10))):
        workloads["get_skeleton"] = ([lambda k=k: check(stub.Get(pb.GetRequest(collection="skeletons", key=k)), "Get") and 1
                                      for k in ks], args.concurrency)
    newest = keys.get("annotationUpdates:newest") or {}
    if want("get_update_range") and newest:
        ks = [rng.choice(sorted(newest)) for _ in range(max(1, n // 4))]
        workloads["get_update_range"] = ([lambda k=k: len(check(stub.GetMultipleVersions(pb.GetMultipleVersionsRequest(
            collection="annotationUpdates", key=k, newestVersion=newest[k], oldestVersion=max(0, newest[k] - 100))),
            "GetMultipleVersions").versions) for k in ks], args.concurrency)
    if want("get_update_history") and newest:
        ks = [rng.choice(sorted(newest)) for _ in range(max(1, n // 40))]
        workloads["get_update_history"] = ([lambda k=k: len(get_all_versions(stub, "annotationUpdates", k)[0]) for k in ks],
                                           args.concurrency)
    prefixes = keys.get("volumeData:prefixes") or {}
    if want("scan_volume") and prefixes:
        # Every op pages through all buckets of one volume tracing, like a volume download or duplicate does.
        ordered = sorted(prefixes, key=lambda p: (prefixes[p], p))
        chosen = [rng.choice(ordered) for _ in range(args.scans)] + [ordered[-1]]  # always include the biggest
        workloads["scan_volume"] = ([lambda p=p: sum(1 for _ in scan_prefix(stub, "volumeData", p)) for p in chosen], 1)
    if want("put_buckets") and keys.get("volumeData"):
        sample_values = [v for v in (stub.Get(pb.GetRequest(collection="volumeData", key=k, mayBeEmpty=True)).value
                                     for k in pick("volumeData", 64)) if v] or [os.urandom(4096)]
        run_id = uuid.uuid4().hex[:8]
        counter = iter(range(10**9))

        def put_batch():
            base = next(counter)
            pairs = [pb.VersionedKeyValuePairProto(key=f"{BENCH_PREFIX}/{run_id}/1/[{base},{i},0]", version=1,
                                                   value=sample_values[i % len(sample_values)]) for i in range(64)]
            check(stub.PutMultipleKeysWithMultipleVersions(pb.PutMultipleKeysWithMultipleVersionsRequest(
                collection="volumeData", versionedKeyValuePairs=pairs)), "PutMultipleKeysWithMultipleVersions")
            return 64

        workloads["put_buckets"] = ([put_batch for _ in range(max(1, n // 32))], args.concurrency)

    results = {}
    for workload, (ops, concurrency) in workloads.items():
        results[workload] = run_workload(ops, concurrency)
        r = results[workload]
        log(f"  {workload:20s} {r['ops']:>6} ops  {r['ops_per_s']:>9} ops/s  p50 {r['p50_ms']:>9} ms  "
            f"p99 {r['p99_ms']:>9} ms  max {r['max_ms']:>9} ms")
    if "put_buckets" in workloads:
        check(stub.DeleteAllByPrefix(pb.DeleteAllByPrefixRequest(collection="volumeData", prefix=f"{BENCH_PREFIX}/")),
              "DeleteAllByPrefix")
    return results


def drop_caches() -> None:
    command = ["sudo", "-n", "purge"] if sys.platform == "darwin" else \
        ["sudo", "-n", "sh", "-c", "sync; echo 3 > /proc/sys/vm/drop_caches"]
    if subprocess.run(command, capture_output=True).returncode != 0:
        log("WARNING: could not drop the OS page cache (needs passwordless sudo). 'Cold' runs only have cold FossilDB caches.")
    else:
        log("Dropped OS page cache")


def cmd_bench(work: Work, args) -> None:
    name = args.instance
    if args.restart:
        version = instance_version(work, name)
        stop_instance(work, name)
        if args.drop_caches:
            drop_caches()
        start_instance(work, name, version, None, [])
    if not running_pid(work, name):
        die(f"{name} is not running")
    keys = build_bench_keys(work, name, args.keys_per_collection)
    version = instance_version(work, name)
    result = {"label": args.label, "instance": name, "version": version, "args": vars(args) | {"func": None},
              "started_at": time.strftime("%Y-%m-%d %H:%M:%S"), "host": os.uname().nodename,
              "before": {**sst_stats(work.data_dir(name)), "rss_mb": rss_mb(running_pid(work, name))}, "rounds": []}
    for round_no in range(1, args.rounds + 1):
        log(f"Benchmark {args.label}: {name} ({version}) round {round_no}/{args.rounds}"
            f"{' (cold: right after restart)' if args.restart and round_no == 1 else ''}")
        result["rounds"].append(bench_workloads(work, name, keys, args))
    result["after"] = {**sst_stats(work.data_dir(name)), "rss_mb": rss_mb(running_pid(work, name))}
    out = work.results_dir / f"bench-{args.label}-{time.strftime('%Y%m%d-%H%M%S')}.json"
    out.write_text(json.dumps(result, indent=2))
    log(f"Written to {out}")


def cmd_report(work: Work, args) -> None:
    files = sorted(work.results_dir.glob("bench-*.json"))
    runs = [json.loads(f.read_text()) for f in files]
    if args.labels:
        wanted = args.labels.split(",")
        latest = {r["label"]: r for r in runs if r["label"] in wanted}
        runs = [latest[label] for label in wanted if label in latest]
    else:
        latest = {}
        for r in runs:
            latest[r["label"]] = r
        runs = list(latest.values())
    if not runs:
        die("No benchmark results")
    lines = [f"# FossilDB benchmark report ({time.strftime('%Y-%m-%d %H:%M')}, host {runs[0]['host']})", ""]
    lines += ["| run | version | data MB | SST by compression | RSS MB after |", "|---|---|---|---|---|"]
    for r in runs:
        comp = ", ".join(f"{k}: {v['files']} files / {v['mb']} MB" for k, v in r["after"]["sst_by_compression"].items())
        lines.append(f"| {r['label']} | {r['version']} | {r['after']['total_mb']} | {comp} | {r['after']['rss_mb']} |")
    baseline = runs[0]
    for round_name, round_index in (("first round (cold if --restart)", 0), ("last round (warm)", -1)):
        lines += ["", f"## {round_name}: p50 / p99 latency in ms, throughput in ops/s (ratio vs. {baseline['label']})", ""]
        lines += ["| workload | " + " | ".join(r["label"] for r in runs) + " |", "|---" * (len(runs) + 1) + "|"]
        workloads = list(baseline["rounds"][round_index].keys())
        for workload in workloads:
            cells = []
            base = baseline["rounds"][round_index].get(workload)
            for r in runs:
                cur = r["rounds"][round_index].get(workload)
                if not cur:
                    cells.append("–")
                    continue
                ratio = f" ({base['p50_ms'] / cur['p50_ms']:.2f}x)" if r is not baseline and cur["p50_ms"] else ""
                cells.append(f"{cur['p50_ms']} / {cur['p99_ms']}, {cur['ops_per_s']}/s{ratio}")
            lines.append(f"| {workload} | " + " | ".join(cells) + " |")
    lines += ["", "Ratio > 1 means faster than the baseline (by p50 latency)."]
    report = "\n".join(lines)
    print(report)
    out = work.results_dir / "report.md"
    out.write_text(report + "\n")
    log(f"Written to {out}")


# --------------------------------------------------------------------------------------------------------------------


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--work", default=os.environ.get("FOSSILTEST_WORK", str(DEFAULT_WORK)),
                        help=f"work directory (default: $FOSSILTEST_WORK or {DEFAULT_WORK})")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("prepare", help="copy the source DB into the work dir and download both jars")
    p.add_argument("--source", help="FossilDB data dir (the DB must be stopped)")
    p.add_argument("--source-backup", help="FossilDB backup dir (BackupEngine format), restored with the old version")
    p.add_argument("--old", default="0.1.37")
    p.add_argument("--new", default="0.1.47")
    p.add_argument("--collections", default=DEFAULT_COLLECTIONS, help="the -c list the source DB runs with")
    p.add_argument("--options-file", help="RocksDB options file, if production starts FossilDB with -r")
    p.add_argument("--java-args", help='JVM args for all instances, e.g. --java-args=-Xmx4g (the = is required)')
    p.add_argument("--force", action="store_true", help="replace an existing source copy")
    p.set_defaults(func=cmd_prepare)

    p = sub.add_parser("clone", help="copy the source DB to fresh instances (default: a and b)")
    p.add_argument("instances", nargs="*", default=["a", "b"])
    p.set_defaults(func=cmd_clone)

    p = sub.add_parser("start", help="start instances (a: old version, b: new version, source: old version)")
    p.add_argument("instances", nargs="+", choices=list(INSTANCES))
    p.add_argument("--version", help="override: old, new or an explicit version like 0.1.40")
    p.add_argument("--port", type=int, help="override the port (e.g. 7156 for the webknossos e2e tests)")
    p.add_argument("--fossildb-arg", action="append", help="extra FossilDB argument, e.g. --fossildb-arg=--blockCacheSizeMB=2048")
    p.set_defaults(func=cmd_start)

    p = sub.add_parser("stop", help="stop instances (default: all)")
    p.add_argument("instances", nargs="*", choices=list(INSTANCES))
    p.set_defaults(func=cmd_stop)

    p = sub.add_parser("status", help="show config and instance state")
    p.set_defaults(func=cmd_status)

    p = sub.add_parser("stats", help="data size, SST compression, RSS")
    p.add_argument("instances", nargs="+", choices=list(INSTANCES))
    p.set_defaults(func=cmd_stats)

    p = sub.add_parser("compare", help="compare two running instances byte by byte")
    p.add_argument("instances", nargs="*", default=["a", "b"])
    p.add_argument("--sample-rate", type=float, default=1.0,
                   help="fraction of keys (and key prefixes) whose versions/values are compared; key lists are always compared fully")
    p.add_argument("--no-scan", action="store_true", help="skip the GetMultipleKeys prefix scans")
    p.add_argument("--threads", type=int, default=8)
    p.add_argument("--label")
    p.set_defaults(func=cmd_compare)

    p = sub.add_parser("backup", help="create a FossilDB backup of a running instance (in its backup dir)")
    p.add_argument("instance", choices=list(INSTANCES))
    p.set_defaults(func=cmd_backup)

    p = sub.add_parser("compact", help="run CompactAllData on running instances")
    p.add_argument("instances", nargs="+", choices=list(INSTANCES))
    p.set_defaults(func=cmd_compact)

    p = sub.add_parser("seed", help="write synthetic webknossos-like data into a running instance")
    p.add_argument("instance", nargs="?", default="source", choices=list(INSTANCES))
    p.add_argument("--preset", default="small", choices=list(SEED_PRESETS))
    p.add_argument("--random-seed", type=int, default=1)
    p.set_defaults(func=cmd_seed)

    p = sub.add_parser("bench", help="benchmark a running instance")
    p.add_argument("instance", choices=list(INSTANCES))
    p.add_argument("--label", required=True, help="name of this run in the report, e.g. old, new, new-compacted")
    p.add_argument("--ops", type=int, default=2000, help="base number of operations per workload")
    p.add_argument("--scans", type=int, default=10, help="number of volume prefix scans (plus the biggest volume)")
    p.add_argument("--rounds", type=int, default=3)
    p.add_argument("--concurrency", type=int, default=8)
    p.add_argument("--restart", action="store_true", help="restart the instance first, so round 1 runs with cold FossilDB caches")
    p.add_argument("--drop-caches", action="store_true", help="with --restart: also drop the OS page cache (passwordless sudo)")
    p.add_argument("--workloads", help="comma-separated subset of: get_bucket,get_bucket_list,get_skeleton,"
                                       "get_update_range,get_update_history,scan_volume,put_buckets")
    p.add_argument("--keys-per-collection", type=int, default=5000)
    p.add_argument("--random-seed", type=int, default=7)
    p.set_defaults(func=cmd_bench)

    p = sub.add_parser("report", help="compare benchmark results (latest run per label)")
    p.add_argument("--labels", help="comma-separated labels in report order, the first is the baseline")
    p.set_defaults(func=cmd_report)

    args = parser.parse_args()
    work = Work(Path(args.work).resolve())
    work.root.mkdir(parents=True, exist_ok=True)
    load_grpc(work)
    args.func(work, args)


if __name__ == "__main__":
    main()
