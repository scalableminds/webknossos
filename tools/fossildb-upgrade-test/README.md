# FossilDB upgrade test playbook

Checks a FossilDB upgrade on a copy of a real database before it goes to production:

1. **Correctness:** the new version reads the existing database exactly like the old one, before and after `CompactAllData`, and webknossos works with it. A rollback to the old version still works.
2. **Performance:** the new version is faster on webknossos-like requests, and its disk and memory use are acceptable.

`fossiltest.py` does the FossilDB side. It runs instances side by side on copies of the same database and needs only `java` and [`uv`](https://docs.astral.sh/uv/), which installs the Python dependencies on first run. All state lives in a work directory: `--work`, `$FOSSILTEST_WORK`, or by default `webknossos/fossildb/upgrade-test` (gitignored).

| instance | default version | port | purpose |
|---|---|---|---|
| `source` | old | 7250 | pristine copy of the database; seed data into it only for local dry runs |
| `a` | old | 7251 | baseline |
| `b` | new | 7252 | upgrade candidate |

`a` and `b` are recreated from `source` with `clone`, so any phase can be repeated from a clean state. `--version old|new|<x.y.z>` and `--port` override the defaults, for example for the rollback check or the e2e tests.

The examples upgrade 0.1.37 → 0.1.47; change `--old`/`--new` for other upgrades. Read the [FossilDB changelog](https://github.com/scalableminds/fossildb/blob/master/Changelog.md) between the two versions first and adapt the checks if needed.

```bash
cd webknossos
T=tools/fossildb-upgrade-test/fossiltest.py   # run `$T --help` or `$T <command> --help` for all options
```

## Phase 0: Get a copy of the database

Use a server that resembles production (Linux, similar disks, enough free space for about three copies plus a compaction). Benchmarks on a laptop only show relative differences.

- **From a backup (preferred for production):** copy the FossilDB backup directory, which is in RocksDB BackupEngine format. Production keeps running. `prepare --source-backup` restores it with the old version. FossilDB versions before 0.1.42 don't exit after a restore; `stop` detects this and kills the process once RocksDB is closed.
- **From a data directory:** the FossilDB using it must be stopped. `prepare` refuses a directory that is locked by a running FossilDB.
- Use exactly the `-c` collection list that production uses (`--collections`), and `--options-file` if production starts FossilDB with `-r`. **The new compression and block-cache settings do not apply with an options file.**
- For realistic memory numbers, pass the production JVM settings with `--java-args="-Xmx…"` (with `=`: argparse rejects a separate value that starts with `-`).

```bash
$T prepare --source-backup /path/to/fossildb/backup --old 0.1.37 --new 0.1.47
# or: $T prepare --source /path/to/stopped/fossildb/data
$T clone            # source -> a, b
```

**Local dry run only:** a dev database is usually empty. Fill the source with data written by the *old* version first, then clone:

```bash
$T prepare --source fossildb/data      # the dev FossilDB must be stopped
$T start source --port 7156          # 7156 = the port the webknossos e2e tests use
# optional: run the e2e suite now (see phase 3) to get real webknossos-written data
$T seed source --preset medium        # synthetic volume buckets, update groups, skeletons
$T stop source && $T clone
# optional, to test the backup path: $T start source && $T backup source && $T stop source,
# then: $T --work /tmp/fossiltest-backup prepare --source-backup fossildb/upgrade-test/instances/source/backup
```

## Phase 1: Data integrity (old vs. new)

```bash
$T start a b
$T compare --label initial            # key lists, all versions and values, GetMultipleKeys prefix scans
```

- `compare` must print `IDENTICAL`. It exits with 1 and lists the first differences otherwise.
- For large databases, compare a sample: `--sample-rate 0.01`. Key lists are always compared completely; the rate applies to values and prefix scans.
- Check `logs/b.log`: startup without errors, and all collections opened.

## Phase 2: Compaction and rollback

0.1.47 writes new SST files with lz4/zstd instead of snappy. `CompactAllData` rewrites all existing files.

```bash
$T stats a b                          # SST files by compression; b: snappy, plus LZ4 for files written since it started
$T compact b                          # timing and size before/after go to results/compact-*.json
$T stats b                            # now LZ4/ZSTD
$T compare --label after-compaction   # still IDENTICAL
```

Rollback check: the old version must read the compacted, zstd-compressed database.

```bash
$T stop b && $T start b --version old
$T compare --label rollback           # a (old) vs. b (old, on compacted data)
$T stop b && $T start b               # back to the new version
```

## Phase 3: webknossos against the new version

Run the webknossos e2e suite against instance `b`. The suite **truncates the Postgres database from `POSTGRES_URL`**, which defaults to your dev database. Always point it at a separate one:

```bash
export POSTGRES_URL=jdbc:postgresql://localhost/webknossos_fossiltest
node tools/postgres/dbtool.js prepare-test-db       # creates the schema in that database
$T stop b && $T start b --port 7156                # the e2e tests expect FossilDB on 7156
mkdir -p binaryData/Organization_X
sbt "testOnly e2e.* -- -Dtracingstore.fossildb.address=localhost -Dtracingstore.redis.address=localhost -Ddatastore.redis.address=localhost -Ddatastore.watchFileSystem.enabled=false"
$T stop b && $T start b                            # back to its default port
```

If it fails, run the same suite against `a` (`--port 7156` again) to tell upgrade problems from unrelated failures.

Then check by hand that old annotations still open. Start webknossos (`yarn start`) with a matching Postgres and `tracingstore.fossildb.port=7252` in `conf/application.local.conf`. For a production copy, this needs a Postgres dump from the same time as the FossilDB backup. Check:

- skeleton, volume and proofreading (editable mapping) annotations, both old and recent
- version history: list it, open old versions, restore one
- downloading a volume annotation, duplicating an annotation, editing and reloading

## Phase 4: Performance

Benchmark one instance at a time with nothing else running, in three states:

| label | instance | state |
|---|---|---|
| `old` | a | baseline |
| `new` | b, re-cloned | new version on unchanged (snappy) data, which is what production gets right after the upgrade |
| `new-compacted` | b after `compact` | new version after `CompactAllData` |

```bash
$T stop && $T clone b                                   # fresh, uncompacted b
$T start a && $T bench a --label old --restart --drop-caches --ops 10000 --rounds 5 && $T stop a
$T start b && $T bench b --label new --restart --drop-caches --ops 10000 --rounds 5
$T compact b && $T bench b --label new-compacted --restart --drop-caches --ops 10000 --rounds 5 && $T stop b
$T report --labels old,new,new-compacted               # writes results/report.md
```

- `--restart` restarts the instance before round 1, so FossilDB's caches are cold. `--drop-caches` also drops the OS page cache: on Linux it needs passwordless `sudo`, on macOS `sudo purge`. Rounds 2 and later are warm. Use `--rounds 5` for more stable numbers.
- The first `bench` samples keys into `bench-keys.json`. Every later run uses the same requests. Move that file away to sample again.
- Workloads (all of them resemble webknossos tracingstore requests):
  - `get_bucket`: `Get` of single volume buckets
  - `get_bucket_list`: `GetMultipleKeysByList` with 64 buckets
  - `get_skeleton`: `Get` of whole skeletons
  - `get_update_range`: `GetMultipleVersions` over the latest 100 update groups of an annotation
  - `get_update_history`: all update groups of an annotation
  - `scan_volume`: pages through all buckets of one volume tracing with `GetMultipleKeys` (64 per page), like `VersionedFossilDbIterator` does for downloads and duplicates. It always includes the biggest tracing.
  - `put_buckets`: `PutMultipleKeysWithMultipleVersions` with 64 buckets. It writes under the `__fossiltest__/` prefix and deletes those keys afterwards.
- Compare the instances' `RSS MB`: 0.1.47 adds a shared block cache of up to 512 MB (`--blockCacheSizeMB`). RSS is only comparable with a fixed heap: set `--java-args="-Xmx…"` in `prepare` (or `java_args` in `config.json`) to the production value. Without it, the JVM grows to ¼ of the RAM. Try other cache sizes with `$T start b --fossildb-arg=--blockCacheSizeMB=2048`.
- `stats` shows SST files that have no properties block yet as `unfinished`. A flush or compaction is still writing them.
- In zsh, don't keep the flags in a variable like `B="--ops 10000 --rounds 5"`: zsh passes `$B` as one argument.
- Latencies include Python gRPC client overhead, about 0.1–0.3 ms per call. Compare ratios, not absolute values.

## What to record

- `results/compare-*.json`: must be `"ok": true` for `initial`, `after-compaction` and `rollback`
- `results/compact-*.json`: compaction duration and size before/after. The duration estimates how long production runs with heavy I/O.
- `results/report.md`: latencies, throughput, data size and RSS for `old`, `new` and `new-compacted`
- the e2e result and the manual checks
- The work dir can be reused. `$T clone` resets `a` and `b`, and `$T stop` stops everything.
