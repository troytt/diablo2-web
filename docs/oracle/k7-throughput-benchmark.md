# K7 Headless Wine Concurrency & Throughput Benchmark (`#2052`)

Empirical throughput, concurrency scaling, and byte-level determinism benchmark of the headless Diablo II v1.13c real-DLL oracle (`tools/oracle/run-headless-oracle.sh` / `d2host-113c.exe`) and the TypeScript 1.13c kernel replay (`replayPlayRecording113c`) across all **13 manual play recordings** (`tests/fixtures/oracle/play/recordings/manifest.json`, **20,622 total frames** / **20,596 compared frames** from F3..N).

Measured by `tools/oracle/bench-headless-oracle.ts` on an uncontended host to establish concrete defaults for `#2056` (Act 1 catalog frame budgets) and `#2057` (parallel batch parity pipeline concurrency).

---

## 1. Host Environment & Methodology

### Hardware & Toolchain Specifications

| Component | Measured Value |
|---|---|
| CPU | AMD EPYC 7B13 (32 physical cores / 64 logical threads, 1 socket, x86_64) |
| RAM | 117.9 GiB |
| Operating System | Linux x86_64 |
| Node.js | v24.22.1 |
| Wine | `wine-10.0 (debian 10.0~repack-12)` |
| Ephemeral Wine Prefix Template | ~1.2 GiB (`drive_c/D2/*.mpq` symlinked; DLLs and Wine system files copied via `cp -a`) |
| Dataset | All 13 manual play recordings (`20,622` total frames, `1,480` C2S inputs, `77.00 MiB` raw DLL traces / `1.00 MiB` gzipped) |

### Reproduction Command & Protocol

```bash
npx tsx tools/oracle/bench-headless-oracle.ts --concurrency 1,2,4,8
```

1. **Build Warmup**: `tools/oracle/hook/build.sh` and `tools/oracle/headless/build.sh` are run once before timed loops (`5,031.2 ms` cold rebuild in a fresh worktree; cached no-op thereafter) so concurrent Wine invocations never race on MingW compilation or skew `N = 1` timings.
2. **TS Kernel Replay**: Loads the packed DRLG bundle once (`65.3 ms`) via `loadMapServiceFromDir('public/act-packs/tiles')` and replays all 13 bundles serially with `replayPlayRecording113c`, verifying `firstMismatch === null` on every recording.
3. **Headless Wine Concurrency Sweep (`N = 1, 2, 4, 8`)**:
   - Each worker invokes `tools/oracle/run-headless-oracle.sh` with an isolated `TMPDIR` and cleared `ORACLE_PREFIX` so every invocation gets its own ephemeral `mktemp -d` `WINEPREFIX` and isolated `wineserver`.
   - Parses `[d2host-113c] done: frames=... init_ms=... sim_ms=... total_ms=... effective_fps=...` from stdout AND records end-to-end wrapper wall time (`wrapperWallMs`).
   - Immediately computes the raw SHA-256 digest of `trace.ndjson` and deletes both the raw `.ndjson` file and the `$OUT.d` work directory before releasing the worker slot.
   - Verifies 0 leaked `d2host-pfx.*` directories after each concurrency level.
4. **Determinism & Parity Verification**:
   - Asserts **100% raw byte-for-byte SHA-256 identity** of `trace.ndjson` at `N = 2`, `N = 4`, and `N = 8` against the `N = 1` serial baseline (and cross-checks against the committed gunzipped `*.dll-trace.ndjson.gz` fixtures).
   - Post-batch (outside the Wine timer), runs `compareOracleWithRecording` and `createUnitStateProbe` against the freshly captured `N = 1` traces to confirm **0 S2C packet divergences** and **0 unit-state divergences** across all 13 recordings (`20,596 / 20,596` frames).

---

## 2. Per-Recording Throughput Table (TS Replay & Wine `N = 1`)

All 13 recordings passed TS replay (`0` S2C mismatches), real-DLL S2C lockstep (`20,596 / 20,596` frames identical), unit-state parity (`0` divergences), and matched the committed `*.dll-trace.ndjson.gz` traces byte-for-byte (`13 / 13`).

| Recording | Frames | Inputs | TS Replay (ms) | TS FPS | Wine `init_ms` | Wine `sim_ms` | Wine `total_ms` | Wine `effective_fps` | Wrapper Wall (ms) | Wrapper Overhead (ms) | Raw Trace (KiB) | Raw SHA-256 (12 hex) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `ama-bow` | 1,000 | 59 | 1,894.4 | 526.8 | 444.5 | 201.9 | 646.4 | 4,952.8 | 4,900.6 | 4,254.2 | 3,781.7 | `1583fe093f62` |
| `ama-jav` | 1,905 | 120 | 1,779.7 | 1,069.3 | 439.5 | 352.8 | 792.4 | 5,399.0 | 4,871.8 | 4,079.4 | 7,308.2 | `9d22fc292504` |
| `bar-combat-1` | 1,201 | 101 | 1,705.5 | 703.0 | 413.5 | 349.4 | 762.9 | 3,437.0 | 4,904.7 | 4,141.7 | 9,060.1 | `a3b51f641e5b` |
| `bar-combat-2` | 1,927 | 152 | 2,426.7 | 793.2 | 375.6 | 454.6 | 830.2 | 4,238.7 | 4,894.3 | 4,064.1 | 8,497.7 | `332331b328fe` |
| `bar-warcry` | 1,771 | 98 | 2,815.5 | 628.3 | 376.5 | 391.5 | 768.0 | 4,524.0 | 4,783.6 | 4,015.6 | 8,027.0 | `5432f0ff17f0` |
| `nec-curse` | 1,745 | 68 | 1,736.5 | 1,003.7 | 425.0 | 248.7 | 673.7 | 7,017.3 | 4,779.3 | 4,105.6 | 5,315.1 | `1448e277a058` |
| `nec-pb` | 2,155 | 179 | 2,448.9 | 879.2 | 420.4 | 426.9 | 847.4 | 5,047.5 | 5,523.1 | 4,675.7 | 7,704.7 | `ba101d15893c` |
| `nec-sommon` | 1,339 | 109 | 1,384.7 | 965.6 | 409.9 | 233.2 | 643.2 | 5,740.5 | 5,293.3 | 4,650.1 | 4,907.4 | `47631d05b103` |
| `pal-deffensive` | 1,236 | 68 | 1,219.8 | 1,011.6 | 436.5 | 162.8 | 599.2 | 7,594.3 | 4,713.3 | 4,114.1 | 2,535.1 | `401748bebf38` |
| `pal-offensive` | 1,833 | 146 | 1,196.7 | 1,530.1 | 363.8 | 228.9 | 592.6 | 8,009.2 | 4,593.7 | 4,001.1 | 4,345.8 | `f878e4c0d2b7` |
| `sor-fire` | 1,388 | 127 | 2,557.3 | 542.0 | 410.4 | 336.3 | 746.8 | 4,126.9 | 4,900.0 | 4,153.2 | 7,026.8 | `dc033b14bdb6` |
| `sor-ice` | 1,919 | 161 | 1,484.0 | 1,291.8 | 385.7 | 284.0 | 669.7 | 6,757.3 | 4,731.6 | 4,061.9 | 6,383.1 | `1ae8dfe0a2df` |
| `sor-light` | 1,203 | 92 | 1,166.1 | 1,029.9 | 424.9 | 193.3 | 618.2 | 6,223.5 | 4,938.8 | 4,320.6 | 3,958.9 | `6d49dfd652af` |
| **Total / Weighted** | **20,622** | **1,480** | **23,815.9** | **864.8** | **5,326.3** | **3,864.4** | **9,190.7** | **5,336.5** | **63,828.0** | **54,637.3** | **78,851.6 (77.00 MiB)** | **13/13 committed match** |
| **Mean per Recording** | **1,586.3** | **113.8** | **1,832.0** | — | **409.7** | **297.3** | **707.0** | — | **4,909.8** | **4,202.9** | **6,065.5 (5.92 MiB)** | — |

*Notes*:
- TS replay steps `frames - 2` frames (`20,596` total stepped frames, since single-player join occurs at frame 2); `TS FPS = framesStepped * 1000 / wallMs`. One-time DRLG bundle load (`65.3 ms`) is excluded from per-recording TS replay wall times.
- `Wrapper Overhead = Wrapper Wall - Wine total_ms`. On `N = 1`, wrapper overhead averages **`4,202.9 ms` (85.6%)** of each `4,909.8 ms` invocation, `d2host-113c.exe` initialization averages **`409.7 ms` (8.3%)**, and actual 1.13c DLL simulation averages just **`297.3 ms` (6.1%)**.

---

## 3. Concurrency Scaling & Determinism (`N = 1, 2, 4, 8`)

| Concurrency (`N`) | Batch Wall Time | Speedup vs `N = 1` | Parallel Efficiency (`Speedup / N`) | Aggregate Effective FPS (`20,622 / wall`) | Mean Wrapper Wall / Rec | Mean Host `total_ms` / Rec | Mean Wrapper Overhead / Rec | Failures / Retries | Leaked Prefix Dirs | Raw `trace.ndjson` SHA-256 Identity | Peak Ephemeral Scratch |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---:|
| **1** (serial) | **64.04 s** | 1.00× | 100.0% | 322.0 fps | 4,909.8 ms | 707.0 ms | 4,202.9 ms | 0 / 0 | 0 | **13 / 13 baseline** (`100%` committed match) | ~1.2 GiB |
| **2** | **34.18 s** | **1.87×** | 93.7% | 603.4 fps | 4,902.7 ms | 724.1 ms | 4,178.6 ms | 0 / 0 | 0 | **13 / 13 PASS (100% byte-identical)** | ~2.4 GiB |
| **4** | **19.91 s** | **3.22×** | 80.4% | 1,035.6 fps | 5,113.3 ms | 730.8 ms | 4,382.6 ms | 0 / 0 | 0 | **13 / 13 PASS (100% byte-identical)** | ~4.8 GiB |
| **8** | **12.06 s** | **5.31×** | 66.4% | 1,710.1 fps | 6,078.7 ms | 772.5 ms | 5,306.2 ms | 0 / 0 | 0 | **13 / 13 PASS (100% byte-identical)** | ~9.6 GiB |

### Scaling Analysis

1. **100% Determinism & Reliability Across All Levels**: Zero Wine crashes, zero startup flakes, zero retries, zero leaked ephemeral prefixes, and **52 / 52 total executions (`13 × 4` concurrency levels) produced raw byte-for-byte identical `trace.ndjson` files**. Ephemeral `WINEPREFIX` + isolated `wineserver` completely eliminates cross-worker contamination.
2. **Why `N = 1..4` Scales Nearly Linearly (Wave Quantization Dominates `N = 4`)**:
   - With `13` jobs, wave-tail quantization alone caps ideal speedup at `13 / ceil(13/2) = 1.86×` for `N = 2`, `13 / ceil(13/4) = 3.25×` for `N = 4`, and `13 / ceil(13/8) = 6.50×` for `N = 8`.
   - At **`N = 4`**, per-recording wrapper wall time rises by only **+4.1%** (`4,909.8 ms -> 5,113.3 ms`), achieving **`3.22× / 3.25× = 99.1%` of wave-quantized ideal** (**96.0% steady-state parallel efficiency** on large batches).
3. **I/O Contention Onset at `N = 8`**:
   - At **`N = 8`**, all 8 workers concurrently execute `cp -a` on the ~1.2 GiB Wine prefix template (~9.6 GiB simultaneous copy + teardown). Per-recording wrapper wall rises **+23.8%** overall (`4,909.8 ms -> 6,078.7 ms`), and during the saturated 8-worker Wave 1 specifically, wrapper wall averages **`6,633 ms`** (+35.1% vs serial), while `d2host-113c.exe` simulation (`sim_ms`) increases by only **+6.1%** (`297.3 ms -> 315.4 ms`).
   - Even with that I/O contention, `N = 8` remains completely reliable (`0` failures) and cuts 13-recording wall time to **`12.06 s`** (**`5.31×`** speedup, **`1,710.1` aggregate fps**).

---

## 4. Concrete Recommendations for K7 (`#2056` & `#2057`)

### 4.1 Default Batch Concurrency (`DEFAULT_CONCURRENCY` for `#2057`)

| Setting | Value | Rationale |
|---|---:|---|
| **`DEFAULT_CONCURRENCY`** (`run-bot-parity-batch.ts`) | **`4`** | Sweet spot for portable default: **96% steady-state efficiency** (only +4.1% I/O contention), `< 5 GiB` peak ephemeral scratch disk, `0` failures, `100%` raw SHA-256 byte identity, safe on both 64-thread workstations and smaller 8–16 core dev machines. |
| **Verified High-Throughput Override** (`--concurrency 8`) | **`8`** | Recommended CLI override on 32+ core / ≥15 GiB free-scratch hosts during large K7 re-runs: **100% byte-identical (`13/13`), `0` failures**, cuts 100-cell Wine time from ~2.2 min down to ~1.4 min. |

### 4.2 Single-Cell Frame Cap Recommendation (`#2052` Task 4)

The measured cost structure has an important consequence for cell sizing in `#2056`:

- **Fixed per-cell Wine cost**: `4,202.9 ms` wrapper overhead + `409.7 ms` `d2host-113c.exe` init = **`~4,613 ms` fixed overhead per cell**.
- **Marginal Wine frame cost**: `3,864.4 ms / 20,622 frames` = **`0.187 ms / frame`** (`5,336.5 fps`). Adding `+1,000` frames to a cell adds only **`~0.19 s`** (< 4% of fixed overhead).
- **Marginal TS kernel cost**: `23,815.9 ms / 20,596 frames` = **`1.16 ms / frame`** (`864.8 fps`; heavy combat worst case `1.90 ms / frame` at `526.8 fps`).
- **Fixture storage cost**: `~3.8 KiB / frame` raw (`3.82 KiB/frame`, deleted immediately after hashing/gzipping) -> **`~51 bytes / frame` gzipped** (`1.00 MiB` total for `20,622` frames).
- **Gameplay timing constraint**: Waypoint teleport (`C2S 0x49`) enforces a 10,000 ms (**`250`-frame**) cooldown between consecutive waypoint jumps, and deep Act 1 levels reached via waypoints + multi-room combat / quest timers (Den clear, Cairn Stones + Tristram, Forgotten Tower L1–L5, Barracks + Malus + Charsi Imbue, Catacombs L2–L4 + Andariel death sequence + Warriv Act 2 transition) realistically require `1,200–3,500` frames.

Because splitting a natural quest or dungeon traversal into tiny 500-frame slices multiplies the `4.61 s` fixed Wine cost without meaningfully reducing simulation time—whereas overly long cells (`> 5,000` frames) slow down Vitest TS replay (`> 6 s`/test) and deepen divergence cascades—the recommended **`maxFrames` policy for `#2056`** is:

| Cell Category | Recommended `maxFrames` | Simulated Game Time (25 fps) | Est. TS Replay Wall | Est. Wine `sim_ms` (+ `4.61 s` fixed) | Est. Gzipped Trace Size |
|---|---:|---:|---:|---:|---:|
| **Standard Level / Wilderness / 1–2 Floor Dungeon Cell** | **`2,500`** | 100 s | ~2.9 s | ~0.47 s (`~5.1 s` total) | ~125 KiB |
| **Multi-Floor Dungeon / Full Quest Chain Cell** (e.g., A1Q3 Cain, A1Q4 Tower L1–L5, A1Q5 Malus+Imbue, A1Q6 Cata L2–L4+Andariel+Warriv) | **`4,000`** | 160 s | ~4.6 s | ~0.75 s (`~5.4 s` total) | ~200 KiB |
| **Hard Watchdog Upper Cap** (split cell via prereq save if exceeded) | **`5,000`** | 200 s | ~5.8 s | ~0.94 s (`~5.6 s` total) | ~250 KiB |

---

## 5. Projected Wall Time per 100 Cells

Assuming an average cell length comparable to the benchmark dataset (`~1,586` frames; for `2,500`-frame cells add only `+0.17 s/cell` Wine sim time = `+4.3 s` per 100 cells at `N = 4`):

| Concurrency (`N`) | Wine-Only Projected / 100 Cells (Steady-State `100 × mean_wrap / N`) | Wine-Only Saturated-Wave Estimate (`100 × wave1_wrap / N`) | Wine-Only Raw 13-Cell Linear Scale (`100/13 × batchWall`) | Wine + TS Pipeline Estimate / 100 Cells (`~1,586` frames avg) | Estimated K7 Act 1 Full Catalog (~35 cells, Wine-Only) |
|---:|---:|---:|---:|---:|---:|
| **1** | 491.0 s (**8.2 min**) | 490.1 s (**8.2 min**) | 492.6 s (8.2 min) | ~8.2–11.2 min | ~2.9 min |
| **2** | 245.1 s (**4.1 min**) | 257.5 s (**4.3 min**) | 262.9 s (4.4 min) | ~4.3–5.0 min | ~1.5 min |
| **4** *(default)* | **127.8 s (2.1 min)** | **134.7 s (2.2 min)** | 153.2 s (2.6 min) | **~3.1–3.5 min** | **~47 s** |
| **8** *(high-throughput)* | **76.0 s (1.3 min)** | **82.9 s (1.4 min)** | 92.8 s (1.5 min) | **~3.1 min** *(TS-bound on single event loop)* | **~29 s** |

*Pipeline Overlap Note*: Because `run-headless-oracle.sh` executes in child OS processes while Node.js runs TS bot recording / replay (`~1.83 s/cell` at ~1,586 frames, or `~2.9 s/cell` at 2,500 frames), `#2057` overlaps Wine execution with TS bot/replay work. At `N = 4` (`~1.35 s` Wine wall amortized per cell) and `N = 8` (`~0.83 s` amortized per cell), Wine is **faster than serial TS replay**, meaning a 100-cell end-to-end batch completes in **`~3.1–3.5 minutes`** (or **`~1.1 minutes`** for a ~35-cell Act 1 catalog)!

### Future Optimization Opportunity (Out of Scope for K7)

Because **85.6%** (`~4.20 s`) of every `run-headless-oracle.sh` call is spent copying and tearing down the ~1.2 GiB ephemeral `WINEPREFIX`, a future K8 (Acts 2–5, hundreds of cells) optimization could pool one persistent `ORACLE_PREFIX` per worker slot (cleaning only `C:\oracle` and `C:\D2\Save` between jobs) or use CoW reflinks (`cp --reflink=auto`), potentially cutting per-cell Wine wall time from `~4.9 s` to `~1.0–1.5 s`. For K7 (~30–40 Act 1 cells, `< 50 s` total at `N = 4`), keeping strict per-run ephemeral prefixes guarantees zero cross-run state leakage with negligible wall-time cost.
