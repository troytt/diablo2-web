# `[K10]` Full Legacy Server Replacement & Pure 1.13c Kernel Promotion — Milestone `#42` Closure Summary (`#2121`)

> **Milestone**: `[K10]` Full Legacy Server Replacement & Pure 1.13c Kernel Promotion (Milestone `#42`, **10 / 10 issues**: `#2112`–`#2121`)
> **Rollback Tag**: `pre-k10-server-removal` @ `f29cd64bdc5bef79c2f4747e95d817a7d0f7f3b8`
> **Commit Range**: `pre-k10-server-removal` (`f29cd64b`) -> `403cee02` (`9` commits across `K10-01`–`K10-09`) + `HEAD` (`K10-10` / `#2121`, this closing summary)
> **Cumulative Code Delta (`f29cd64b..403cee02`)**: `1,753` files changed, `+22,515 / -337,096` lines (`-869` tracked files; `-314,006` `.ts` LOC across repository)
> **Ground Truth**: Diablo II: Lord of Destruction v1.13c binaries (`D2Game.dll` base `0x6FC20000`, `D2Common.dll` base `0x6FD50000`, `D2Client.dll`, `D2Net.dll`, `Fog.dll`) and v1.13c MPQ archives (`samples/d2/`)

---

## 1. Executive Summary

Milestone **`[K10]`** permanently retires the legacy hand-written TypeScript server (`src/server/`, `344` files / `163,880` LOC before K10), removes all dual-backend fallback paths and pure-legacy tests/tools, and atomically promotes the real-DLL-verified 1.13c kernel from `src/d2kern-113c/` into the canonical `src/server/` directory with zero functional kernel edits and zero parity regression.

### Final Repository Architecture

| Directory | Role | Contents | Sealing Guarantee |
|---|---|---|---|
| **`src/server/`** | Pure, sealed 1.13c kernel (promoted 1:1 from `src/d2kern-113c/`) | `160` `.ts` files (`349,285` LOC): `common/`, `game/`, `mem/`, `net/`, `tables/`, `index.ts`, `prng.ts`, `va-trace-113c.ts` | Standalone `tsconfig.server.json` (`160` repo files, `0` outside `src/server/`); zero Node built-ins; zero imports from `src/common`, `src/netproto`, `src/server-host`, or `src/client`; VA-trace AST gate (`0` violations) + Architecture Rules 11–12 |
| **`src/server-host/`** | Thin Single-Player loopback, transport & recording host shell | `8` `.ts` files (`11,937` LOC) + `README.md` (`30` LOC) | `tsconfig.server-host.json`; AST import-graph gate enforces zero retired legacy or `src/d2kern-113c/` imports; mounted by `play.html` at `/src/server-host/loopback-adapter.ts` |
| **`src/d2kern-113c/`** | **Retired / deleted** | Absent (`[ ! -e src/d2kern-113c ]`) | Guarded permanently by `tests/arch/boundaries.test.ts` (Rule 11) and oracle purity gates |

### Headline Sign-Off Verdict

- **Single-Player Backend Locked**: `SinglePlayerBackendMode = 'd2kern-113c'` strictly; `'legacy'`, `'ts'`, and any other value fail closed with an explicit error across config loaders, `LocalLobbyProvider`, `window.__d2Play.setSinglePlayerBackend()`, and CLI harnesses.
- **Zero Kernel Code Drift**: `160 / 160` kernel files renamed via `git mv` (`146` `R100` byte-identical + `14` `R099` comment-only path updates); `src/server/va-trace-113c.ts` SHA-256 unchanged (`aa602a9dd4920f2d4b46dc0f113f8cbaa8b44c862e1d125a9fe60c595a68698d`); production Vite kernel chunks `c2s-dispatch-113c-D9Uzf5mM.js` (`2,986,533 B`) and `sparse-memory-CxtB2Znr.js` (`821,730 B`) emit **identical Rollup content hashes** before and after K10.
- **Production Bundle Slimmed**: `-324` transformed modules (`-29.16%`), **`-1,878,773 B` (`-1.79 MiB`, `-9.25%`) total JS raw** / **`-483,333 B` (`-472.00 KiB`, `-10.16%`) gzip**; `play.html` entry chunk `assets/play-*.js` cut **`-62.86%` raw** (`2.71 MiB -> 1.01 MiB`) / **`-60.45%` gzip**; **`312` pure-legacy `src/server/` + `8` legacy-only `src/common/` sourcemap sources eliminated (`0` legacy sources remain)**.
- **Bare Typecheck Green Under Default V8 Heap**: All 8 `tsconfig*.json` configs in `npm run typecheck` pass with **exit 0 and no `NODE_OPTIONS`** (root `tsconfig.json` peak `3,841,981K` across `2,355` files / `1,751,634` TS LOC).
- **100% Parity & Gate Continuity**: `audit-va-trace-ast.mjs` (`4,804 / 4,810 / 0`), `sync-gates.py --check` (`4,810` diff-verified, `0` legacyRef), `report-parity-metrics.ts --check` (`230 / 230` zero-div, `457,634` F3+ frames, `4,129 / 4,810 = 85.84%` Tier 3 INT3), `npm run verify:all` (`6 / 6`), targeted core Vitest (`31 / 31` files, `267 / 267` tests), full post-K10-09 Vitest (`1,008 / 1,008` runnable files, `17,496` passed / `0` failed), and real headless Chrome E2E across `800×600`, `1068×600`, and `1280×720` (`0` errors, `0` 404s, `13` clean PNGs).

---

## 2. Complete 10-Issue Execution Table (`K10-01`–`K10-10`)

*(Note: Wave 1 issues `#2113`–`#2117` executed in parallel and landed on `main` in commit order `#2112 -> #2117 -> #2113 -> #2115 -> #2114 -> #2116 -> #2118 -> #2119 -> #2120 -> #2121`.)*

| ID | Issue | Wave | Commit SHA | Diff Stat (`-M`) | Key Changes | Verification Highlights |
|---|---|---:|---|---|---|---|
| **K10-01** | `#2112` | 0 | `aa75fdaa` | `33` files, `+12,283 / -10,524` | Extracted 8 pure host files + `README.md` into `src/server-host/` (with temporary legacy re-export shims until K10-08); switched `play.html` entry to `/src/server-host/loopback-adapter.ts`; dropped dead `getGameInstance()` branches; added `tsconfig.server-host.json` & AST host-shell boundary rules | Host-shell AST import-graph gate (`0` legacy imports); `play.html` entry cutover; 8-config `typecheck` wired |
| **K10-02** | `#2113` | 1 | `fc1f11cc` | `35` files, `+583 / -267` | Migrated active oracle runners, bot drivers, K9 recorders, `showcase/k5/k5-browser-engine.ts`, `tools/test-characters.ts`, `tools/verify-combat.ts`, `tools/verify-items.ts`, and `tools/verify-play-recorder-browser.ts` from `src/server/` to `src/server-host/` | `verify:combat` (34), `verify:items` (120), `test-characters.test.ts` (10), `k5-showcase.test.ts` (3) green |
| **K10-03** | `#2114` | 1 | `9f4f727a` | `98` files, `+186 / -180` | Repointed 89 active `tests/oracle/` files (88 tests + `play-recording-suite-helper.ts`) to `src/server-host/` and `src/netproto/`; moved 4 pure host tests from `tests/server/` to `tests/server-host/`; updated `tests/act-spawn-location-10816.test.ts` & `tests/combat/ar-address-citation-1637.test.ts` | Preserved K1/K3 replay purity + added `src/server-host/` purity assertions & negative controls |
| **K10-04** | `#2115` | 1 | `494a82e8` | `9` files, `+455 / -187` | Migrated Client SP Batch A (6 tests: `issue-2025-shift-plus5`, `level-preload-1775`, `monster-death-fx`, `single-player-d2s-editor`, `single-player-d2s-transfer`, `single-player-session-lifecycle-1324`), Plugins (2: `item-forge`, `next-game`), and Netproto (`d2gs-0xa3-unit-skill-event`) to `src/server-host/` | All 9 migrated suites passing on real 1.13c kernel bridge |
| **K10-05** | `#2116` | 1 | `99945bef` | `8` files, `+1,007 / -389` | Migrated Client Integration Batch B (8 tests: `akara-respec-1408`, `icebreak-melt-1453`, `issue-1303-bow-quiver-equip`, `issue-1399-hand-swap-0x07`, `issue-2027-quest-item-difficulty-qol`, `npc-unloaded-unit-lifecycle-2009`, `remote-interpolation`, `worldstone-shake-1496`) off legacy `GameInstance` | All 8 suites green; surfaced 2 pre-existing client observations documented in §7 |
| **K10-06** | `#2117` | 1 | `c0774425` | `9` files, `+306 / -144` | Narrowed `SinglePlayerBackendMode` to `'d2kern-113c'` in `src/netproto/domain/lobby.ts`; updated baker/client `site-config.ts`, `src/client/main.ts`, `verify-browser-multires-e2e.ts`, and switch tests to fail closed on `'legacy'`/`'ts'` | Explicit rejection verified across unit tests (`singleplayer-kern113c-switch.test.ts`) and live browser CDP |
| **K10-07** | `#2118` | 2 | `7cc73bf1` | `551` files, `+44 / -164,314` | Deleted `535` pure-legacy files (`163,569` LOC, `3,720` `it`/`test` blocks) across `tests/`, `tools/oracle/`, and `src/baker/extract/gen-level-mon-region-113c.ts`; surgically preserved/decoupled 13 files; pruned 21 deleted-file entries from VA-trace allowlist (`181 -> 160`) | Exact harness count pinned (`1,137`); all surviving tests green |
| **K10-08** | `#2119` | 2 | `774ffcba` | `347` files, `+26 / -153,570` | Deleted retired legacy `src/server/` directory (`344` files / `153,510` post-shim LOC across 9 subdirs + root); pruned final 5 legacy allowlist entries (`160 -> 155`); tightened `tsconfig.server.json` & `tests/arch/boundaries.test.ts` | Zero legacy `src/server/` files left; `0` dangling imports |
| **K10-09** | `#2120` | 3 | `403cee02` | `806` files, `+19,323 / -19,219` | Atomically renamed `src/d2kern-113c/` -> `src/server/` (`146` `R100` + `14` `R099` comment-only renames = `160/160`), updated `646` consumer/config/manifest files, updated `audit-va-trace-ast.mjs` (`+19/-19` path constants only), refreshed `va-trace-harness-pins.json` (`8/8` harnesses, `412/412` symbols 1:1, `24/24` runners) | Full Vitest `1,008 / 1,008` runnable files (`17,496` passed, `0` failed); `va-trace-113c.ts` SHA-256 unchanged |
| **K10-10** | `#2121` | 4 | `HEAD` *(this commit)* | `1` file (`docs/oracle/k10-summary.md`) | Independent Gate 1/2 verification: directory/ref/history/PII audit, standalone sealing, bare 8-config `typecheck`, apples-to-apples Vite bundle diff, `verify:bundle-no-mpq`, `verify:all`, AST gate, `sync-gates.py`, `report-parity-metrics.ts --check`, targeted Vitest, and real headless Chrome multi-res + interactive SP E2E | All Gate 1/2 checks green (see §4–§6) |

---

## 3. Before vs After File & LOC Accounting (`f29cd64b` vs `403cee02`)

### 3.1 Top-Level Comparison

| Scope | Before (`f29cd64b`) | After (`403cee02`) | Delta |
|---|---:|---:|---:|
| `src/server/` (all files) | `344` files / `163,880` LOC | `160` files / `349,285` LOC | `-184` files / `+185,405` LOC *(replaced by pure kernel)* |
| `src/server/` (`.ts` only) | `343` files / `163,526` LOC | `160` files / `349,285` LOC | `-183` files / `+185,759` LOC |
| `src/d2kern-113c/` (`.ts`) | `160` files / `349,285` LOC | `0` files / `0` LOC *(deleted)* | `-160` files / `-349,285` LOC *(renamed to `src/server/`)* |
| `src/server-host/` (all files) | `0` files / `0` LOC | `9` files / `11,967` LOC | `+9` files / `+11,967` LOC |
| `src/server-host/` (`.ts` only) | `0` files / `0` LOC | `8` files / `11,937` LOC | `+8` files / `+11,937` LOC |
| **Combined server layer** (`server` + `d2kern-113c` + `server-host`, `.ts`) | **`503` files / `512,811` LOC** | **`168` files / `361,222` LOC** | **`-335` files / `-151,589` LOC** |
| `tests/` (all files) | `2,813` files / `1,088,355` LOC | `2,288` files / `929,001` LOC | `-525` files / `-159,354` LOC |
| `tests/` (`.test.ts` only) | `1,535` files / `573,769` LOC | `1,013` files / `418,048` LOC | `-522` files / `-155,721` LOC |
| `tests/` (`.ts` incl. helpers) | `1,558` files / `587,207` LOC | `1,033` files / `427,853` LOC | `-525` files / `-159,354` LOC |
| `tools/` (all files) | `617` files / `567,572` LOC | `608` files / `564,349` LOC | `-9` files / `-3,223` LOC |
| **All repository `.ts` files** | **`2,970` files / `2,063,464` LOC** | **`2,101` files / `1,749,458` LOC** | **`-869` files / `-314,006` LOC (`-15.22%`)** |
| **Total Git-tracked files** | **`5,118`** | **`4,249`** | **`-869` (`-16.98%`)** |

### 3.2 `src/server/` Subdirectory Breakdown (Before vs After)

| Legacy `src/server/` (Before `f29cd64b`, retired in `774ffcba`) | Files | LOC | Pure Kernel `src/server/` (After `403cee02`, from `src/d2kern-113c/`) | Files | LOC |
|---|---:|---:|---|---:|---:|
| `(root)` (`README.md`, `engine.ts`, `index.ts`, `loopback-adapter.ts`, `room-host.ts`) | 5 | 2,677 | `(root)` (`index.ts`, `prng.ts`, `va-trace-113c.ts`) | 3 | 840 |
| `ai/` | 9 | 12,109 | `common/` (`D2Common.dll` + DRLG) | 33 | 65,497 |
| `combat/` | 1 | 405 | `game/` (`D2Game.dll` handlers/AI/skills/quests/S2C) | 106 | 269,646 |
| `engine/` | 48 | 92,967 | `mem/` (`SparseMemory113c`, structs) | 4 | 1,655 |
| `items/` | 9 | 4,273 | `net/` (`D2NetPacketSink113c`) | 1 | 1,259 |
| `net/` *(5 pure host files extracted in K10-01)* | 9 | 12,409 | `tables/` (1.13c Excel data tables) | 13 | 10,388 |
| `route2/` | 4 | 4 | — | — | — |
| `save/` | 3 | 410 | — | — | — |
| `skills/` | 247 | 33,480 | — | — | — |
| `world/` *(thinned `area-bootstrap.ts` extracted in K10-01)* | 9 | 5,146 | — | — | — |
| **Total** | **344** | **163,880** | **Total** | **160** | **349,285** |

*(In `K10-08` `774ffcba`, deleting the 344 legacy files removed `153,510` LOC because the extracted host files had already been thinned to temporary re-export shims in `K10-01` `aa75fdaa`.)*

### 3.3 `src/server-host/` 8-File Breakdown

| File | LOC | Role | Bundled in `play.html`? |
|---|---:|---|:---:|
| `d2gs-kernel-bridge-113c.ts` | 8,545 | Authoritative D2GS C2S/S2C bridge over pure `src/server/` kernel | Yes |
| `local-kernel-d2gs-adapter-113c.ts` | 1,033 | `GameServerAdapter` wrapper for in-process SP & tools | Yes |
| `loopback-adapter.ts` | 999 | `LocalLobbyProvider`, `.d2s` storage & `'d2kern-113c'`-only SP registration | Yes |
| `play-recorder-113c.ts` | 548 | Single-Player play recording capture (`recordPlay`) | Yes |
| `area-bootstrap.ts` | 479 | Thinned level/preset bootstrap (zero legacy `objgroup`/`pandemonium` imports) | Yes |
| `play-recording-replay-113c.ts` | 248 | Deterministic bundle parser & replay helper (oracle/tools) | Tree-shaken |
| `index.ts` | 79 | Barrel export (incl. direct `.d2s` re-exports from `src/netproto/`) | Tree-shaken |
| `pandemonium-world-event-113c.ts` | 6 | Shared Hell Pandemonium / DClone constant bridge | Tree-shaken |
| `README.md` | 30 | Module contract documentation | N/A |
| **Total** | **11,937 `.ts` (`11,967` incl. README)** | | **5 / 8 `.ts` in browser bundle** |

### 3.4 `K10-07` (`7cc73bf1`) Pure-Legacy Deletion Breakdown & Rescued Tests

| Deleted Bucket | Files | LOC Removed |
|---|---:|---:|
| `tests/skills/` (legacy TS skill unit tests) | 243 | 43,903 |
| `tests/server/` (legacy `src/server/` unit tests; `0` remain after moving 4 to `tests/server-host/`) | 171 | 60,085 |
| `tests/` (root pure-legacy test files) | 84 | 36,933 |
| `tests/oracle/` (retired pre-K0 legacy oracle tests) | 8 | 1,671 |
| `tests/e2e/monster-ai/` | 6 | 8,453 |
| `tests/e2e/server-reuse/` | 6 | 6,629 |
| `tests/engine/` | 4 | 1,201 |
| `tests/items/` | 2 | 1,217 |
| `tests/helpers/skill-test-harness.ts` | 1 | 107 |
| `tools/oracle/` (pre-K0 P4/P5 legacy scripts) | 9 | 3,220 |
| `src/baker/extract/gen-level-mon-region-113c.ts` (dead generator) | 1 | 150 |
| **Total Deleted in `K10-07`** | **535** | **163,569** |

- **Preserved / Surgically Rescued Pure Tests & Helpers** (not deleted):
  - `tests/skills/`: **`13`** pure `.test.ts` files preserved; `tests/items/`: **`3`** preserved; `tests/server-host/`: **`4`** migrated from `tests/server/` (`d2s-map-seed-1487`, `play-recorder-113c`, `preset-objects-1485`, `sp-area-presets`).
  - **`11` surgically decoupled root tests**: `act2-quests-audit`, `auto-tc`, `debug-toolbar-density-elite`, `full-spectrum-drop-parity`, `issue-905-throw-missile-parity`, `issue-1705-charged-skills`, `item-tooltip-audit-1598-1603`, `missile-size-footprint-1502`, `monster-art`, `monster-target-bar`, `stash`.
  - Plus decoupled `tools/oracle/lib/fn-golden.ts` and pure 1.13c kernel tests in `tests/oracle/formula-sweep.test.ts`.

---

## 4. Apples-to-Apples Production Bundle Comparison (`npx vite build`)

Both commits were built with the identical toolchain (`npx vite build --emptyOutDir`, `build.target: 'es2022'`, `build.sourcemap: true`, gzip level 9): `pre-k10-server-removal` (`f29cd64b`) in a clean detached read-only worktree, and `403cee02` in the clean K10-10 worktree (all temporary worktrees and `dist/` outputs removed afterward).

### 4.1 Overall Bundle & Closure Metrics

| Metric | Before (`f29cd64b`) | After (`403cee02`) | Delta | % Change |
|---|---:|---:|---:|---:|
| Rollup modules transformed | `1,111` | `787` | **`-324`** | **`-29.16%`** |
| Vite build duration | `41.68s` *(2nd run `40.94s`)* | `42.15s` | `+0.47s` | — |
| Emitted `dist/assets/*.js` chunks | `29` *(+ `sw.js`, `2` CSS)* | `29` *(+ `sw.js`, `2` CSS)* | `0` | `0.00%` |
| **Total `dist/assets/*.js` raw** | `20,312,788 B` (`19,836.71 KiB`) | `18,434,015 B` (`18,001.97 KiB`) | **`-1,878,773 B` (`-1,834.74 KiB`)** | **`-9.25%`** |
| **Total `dist/assets/*.js` gzip** | `4,756,505 B` (`4,645.02 KiB`) | `4,273,172 B` (`4,173.02 KiB`) | **`-483,333 B` (`-472.00 KiB`)** | **`-10.16%`** |
| **`play.html` entry (`assets/play-*.js`) raw** | `2,839,811 B` (`2,773.25 KiB`) | `1,054,585 B` (`1,029.87 KiB`) | **`-1,785,226 B` (`-1,743.38 KiB`)** | **`-62.86%`** |
| **`play.html` entry (`assets/play-*.js`) gzip** | `750,186 B` (`732.60 KiB`) | `296,699 B` (`289.75 KiB`) | **`-453,487 B` (`-442.86 KiB`)** | **`-60.45%`** |
| **`play.html` full JS closure (`15` chunks) raw** | `19,951,451 B` (`19,483.84 KiB`) | `18,072,780 B` (`17,649.20 KiB`) | **`-1,878,671 B` (`-1,834.64 KiB`)** | **`-9.42%`** |
| **`play.html` full JS closure (`15` chunks) gzip** | `4,643,396 B` (`4,534.57 KiB`) | `4,160,075 B` (`4,062.57 KiB`) | **`-483,321 B` (`-471.99 KiB`)** | **`-10.41%`** |
| `dist/sw.js` raw / gzip | `5,904 B` / `2,286 B` | `5,904 B` / `2,286 B` | `0 B` / `0 B` | `0.00%` |

*(Footnote: An older, untracked pre-K10 `dist/` directory in the root checkout dated `2026-10-17` contains only `7` JS files / `10,565,406 B` raw from before the full kernel and showcase entries were wired; it is **not** comparable to current builds and was excluded in favor of the fresh detached `pre-k10-server-removal` build above.)*

### 4.2 Key `play.html` Chunk-Level Diff (Byte-Identical Kernel Proof)

| Chunk | Before (`f29cd64b`) | After (`403cee02`) | Raw Delta | Gzip Delta | Notes |
|---|---|---|---:|---:|---|
| `play-*.js` | `play-DWjHaKGa.js` (`2,839,811 B`) | `play-DR4fs0x3.js` (`1,054,585 B`) | **`-1,785,226 B`** | **`-453,487 B`** | Legacy `src/server/*` completely excised (`-62.86%`) |
| `speech-streamer-*.js` | `speech-streamer-B5CCzUQK.js` (`12,082,170 B`) | `speech-streamer-DmDXdCk3.js` (`11,999,831 B`) | `-82,339 B` | `-26,072 B` | 8 legacy-only `src/common/` modules dropped |
| `calc-ast-*.js` | `calc-ast-Dy-PoPAo.js` (`12,010 B`) | `calc-ast-BHJfpr2x.js` (`1,349 B`) | `-10,661 B` | `-3,351 B` | Legacy server skill-calc tree-shaken |
| `online-session-*.js` | `online-session-DmetO3uI.js` (`735,523 B`) | `online-session-mm3KwmQS.js` (`735,241 B`) | `-282 B` | `-363 B` | Dead `getGameInstance` / legacy backend branches removed |
| `adapter-*.js` | `adapter-B2yfyc6g.js` (`126,526 B`) | `adapter-D8nXksdU.js` (`126,365 B`) | `-161 B` | `-46 B` | Narrowed `SinglePlayerBackendMode` |
| **`c2s-dispatch-113c-*.js`** | `c2s-dispatch-113c-D9Uzf5mM.js` (`2,986,533 B`) | **`c2s-dispatch-113c-D9Uzf5mM.js`** (`2,986,533 B`) | **`0 B`** | **`0 B`** | **Identical content hash `D9Uzf5mM`** |
| **`sparse-memory-*.js`** | `sparse-memory-CxtB2Znr.js` (`821,730 B`) | **`sparse-memory-CxtB2Znr.js`** (`821,730 B`) | **`0 B`** | **`0 B`** | **Identical content hash `CxtB2Znr`** |
| **`d2gs-kernel-bridge-113c-*.js`** | `d2gs-kernel-bridge-113c-BvsVvejd.js` (`241,420 B`) | `d2gs-kernel-bridge-113c-D86jf26C.js` (`241,420 B`) | **`0 B`** | `-2 B` | Identical raw size (hash shifted only by imported chunk name) |

### 4.3 Exact `.js.map` Sourcemap Source Audit

| Source Root | Before (`f29cd64b`) All / `play.html` | After (`403cee02`) All / `play.html` | Delta |
|---|---:|---:|---:|
| Retired legacy `src/server/*` *(excl. 5 extracted host files)* | `312` / `312` *(total `src/server/` was `317`: root `1`, `ai` `9`, `combat` `1`, `engine` `43`, `items` `6`, `net` `5`, `save` `1`, `skills` `243`, `world` `8`)* | **`0` / `0`** | **`-312`** |
| `src/d2kern-113c/` | `155` / `155` *(root `2`, `common` `33`, `game` `103`, `mem` `3`, `net` `1`, `tables` `13`)* | **`0` / `0`** | `-155` *(moved to `src/server/`)* |
| Pure kernel `src/server/` | `0` / `0` | **`155` / `155`** *(root `2`, `common` `33`, `game` `103`, `mem` `3`, `net` `1`, `tables` `13`)* | `+155` *(exact 1:1)* |
| `src/server-host/` | `0` / `0` *(5 files were inside `src/server/`)* | **`5` / `5`** | `+5` *(exact 1:1)* |
| `src/common/` | `211` / `211` | `203` / `203` | **`-8`** |
| `src/client/` | `223` / `223` | `223` / `223` | `0` |
| `src/netproto/` | `66` / `66` | `66` / `66` | `0` |
| `plugins/` | `47` / `41` | `47` / `41` | `0` |
| `showcase/` | `25` / `0` | `25` / `0` | `0` |
| Other (`modulepreload-polyfill`) | `1` / `1` | `1` / `1` | `0` |
| **Total unique sourcemap sources** | **`1,045` / `1,014`** | **`725` / `694`** | **`-320` (`-312` legacy server + `-8` common)** |

### 4.4 `npx tsx tools/verify-bundle-no-mpq.ts dist`

- **Scanned**: `14,208` files, `30` emitted `.js` files (`29` `assets/*.js` + `sw.js`), `22` HTML entries (`play.html` -> `16` reachable assets = `15` JS chunks + `1` CSS).
- **Assertion 1 — `CAPABILITY_NOT_REACHABLE` (primary)**: **PASS** — `0` MPQ capability fingerprints appear in any emitted asset (matches pre-K10 baseline: `0`).
- **Assertion 2 — `NO_ARCHIVE_LITERALS` (secondary, pre-existing non-K10 baseline)**: `exit=1`, `697` occurrence groups in `dist/` (all non-fetch provenance metadata, UI titles, error citations, and config constants — **`0` hits in `play-*.js` and `0` hits in `d2gs-kernel-bridge-113c-*.js`**):
  - **Emitted `.js` files**: **`9` groups** (**improved from `10` groups pre-K10** — retiring legacy server eliminated the literal group in `assets/play-DWjHaKGa.js`!): `c2s-dispatch-113c-*.js` (`<any>.dll` ×4, `Fog.dll` error strings), `compression-*.js` (`<any>.dll` ×1, `D2Net.dll` error string), `showcase-k0/k1/k2/k3/k6-*.js` (`<any>.dll` ×46, UI headings), `speech-streamer-*.js` (`<any>.mpq` ×44 `SGD2FreeRes.mpq` config metadata + `<any>.dll` ×2 `D2Client.dll` error strings).
  - **HTML prose/comments**: `2` groups (`index.html` CSS comment citing `D2Win.dll` ×1, `musicbox.html` track subtitle `D2xMusic.mpq` ×55).
  - **Baked public JSON provenance metadata**: `686` groups (`packs/**/manifest.json` `sourceArchive` ×680, `backdrop/backdrop.json` ×3, `weather/*.json` ×3).
  - **Source maps (exempt INFO)**: `33` groups. **Informational fragment scan**: `2` (`assets/index-BN3ykReP.js` bare `'.mpq'` ×1, `musicbox.html` bare `'.mpq'` ×1).

---

## 5. Full Gate 1 / Gate 2 Verification Evidence

### 5.1 TypeScript Typecheck (8 Configs) & Standalone Kernel Sealing

- **Standalone kernel closure** (`npx tsc -p tsconfig.server.json --noEmit --listFilesOnly`): **EXIT 0** — `218` listed files (`58` lib/builtin `.d.ts` + **`160` repository files**, **`0` files outside `src/server/`**).
- **Bare 8-config `npm run typecheck`** *(no `NODE_OPTIONS`)*: **EXIT 0** across all 8 configs (`tsconfig.common.json`, `tsconfig.netproto.json`, `tsconfig.server-host.json`, `tsconfig.server.json`, `tsconfig.client.json`, `tsconfig.sw.json`, `tsconfig.baker.json`, `tsconfig.json`).
- **Root `tsconfig.json --noEmit --extendedDiagnostics`**:
  - `Files`: `2,355` · `Lines of TypeScript`: `1,751,634` (`+50,712` lib, `+89,292` defs, `+565` JSON)
  - `Identifiers`: `2,784,627` · `Symbols`: `4,090,839` · `Types`: `817,633` · `Instantiations`: `975,450`
  - `Memory used`: **`3,841,981K`** (~`3.66 GiB`, now fits under Node's default 4 GiB V8 heap) · `Total time`: **`79.70s`** (parse `7.41s`, bind `4.27s`, check `67.16s`).

### 5.2 Vitest Suite Accounting

| Run | Scope | Result | Attribution |
|---|---|---|---|
| **Pre-K10 baseline** | `1,535` `.test.ts` files | `22,416` passed, `0` failed | Prior `main` baseline (`f29cd64b`) |
| **Post-K10-09 full suite (`403cee02`)** | `1,013` `.test.ts` files (`1,008` runnable; `5` skipped/env-gated) | **`1,008 / 1,008` runnable files passed** (`1,006` in K10-09 worktree + `2/2` symlink-only files on `main`): **`17,496 passed \| 0 failed \| 26 skipped (17,522)`** | Verified `K10-09` closeout run on `403cee02` *(delta `-4,920` tests exclusively from K10-07 pure-legacy test removal)* |
| **K10-10 independent core gate run (`403cee02`)** | `boundaries`, `bridge-import-gate`, `replay-purity`, `callgraph`, `callgraph-regen`, `milestone-scope-gates`, `k2-showcase`, `k5-showcase`, `tests/server-host/` (4), `tests/plugins/` (16), `test-characters`, `single-player-session-lifecycle-1324`, `d2gs-0xa3-unit-skill-event` | **`31 / 31` files passed · `267 / 267` tests passed · `0` failed** (`110.23s`, `--minWorkers=1 --maxWorkers=4`) | Direct K10-10 observation |

### 5.3 VA-Trace AST Gate, Callgraph & Trust-Chain Integrity

| Check | Command | Observed Result |
|---|---|---|
| **VA-Trace AST Gate** | `node tools/oracle/callgraph/audit-va-trace-ast.mjs` (+ `--json`) | **PASS (`exit=0`, `ok: true`)** — `4,804 / 4,804` instrumented kernel symbols, **`4,810 / 4,810`** unique legitimate VA hits, **`0` unauthorized hits / `0` violations**, `0` dirty Pass-1 files. Audited tree: **`2,102` files** (`159` `d2kern` + `1` `va-trace-def` = `160` pure kernel, `1,137` `harness`, `95` `tools-oracle`, `710` `other`; down from `2,969` post-K9) |
| **`audit-va-trace-ast.mjs` diff** | `git diff pre-k10-server-removal..HEAD -- tools/oracle/callgraph/audit-va-trace-ast.mjs` | Strictly **`+19 / -19`** path constants, diagnostic messages & comment strings (`src/d2kern-113c` -> `src/server`), **`0` rule changes** |
| **`va-trace-113c.ts` SHA-256** | `sha256sum src/server/va-trace-113c.ts` vs `pre-k10:src/d2kern-113c/va-trace-113c.ts` | **Exact match**: `aa602a9dd4920f2d4b46dc0f113f8cbaa8b44c862e1d125a9fe60c595a68698d` |
| **Gate Allowlist** | `tools/oracle/callgraph/va-trace-gate-allowlist.json` | **`181 -> 160` (K10-07, `-21`) `-> 155` (K10-08, `-5`) `-> 155` (K10-09, `0` added)** |
| **Harness Symbol Pins** | `tools/oracle/callgraph/va-trace-harness-pins.json` | **`8 / 8` harnesses, `412 / 412` `kernelSymbols` verified exact 1:1** after `src/d2kern-113c/ -> src/server/` path mapping (`bridge-driver`: 271, `showcase-common`: 24, `k6/k6-s2/k6-s3/k3/replay-113c`: 21×5, `k2/combat-browser-engine`: 12) |
| **Pinned Runner Files** | `pinnedRunnerFiles` in `va-trace-harness-pins.json` | **`24 / 24`** (identical key set before and after K10) |
| **Callgraph & Manifest Sync** | `python3 tools/oracle/callgraph/sync-gates.py --check` | **CHECK OK (`exit=0`)** — `1,141` verified seed roots, **`4,810` reachable kernel fns** (`3,331` `D2Game` + `1,479` `D2Common`; `4,285` SCCs, max topo depth `36`), **`diff-verified=4,810`, `ported=0`, `unported=0`, `ready=0`, `legacyRef=0`, `pruned=49`**; `manifest-113c.json` & `function-map.md` up to date |
| **Oracle Fixtures & KB** | `git diff pre-k10-server-removal..HEAD -- tests/fixtures kb` | **Empty (`0` bytes changed)** |

### 5.4 Real-DLL Parity Metrics (`npx tsx tools/oracle/report-parity-metrics.ts --check`)

**EXIT 0 — All 5 sub-gates PASS** (`coverage.md` sync, `K7_BASELINE_FLOORS`, Act 5 NM/Hell guest gate, Pandemonium/DClone gate, VA-trace integrity):

- **Tier 1 (Zero-Divergence Recordings & F3+ Frames)**:
  - Manual: **`13 / 13`** (`100.00%`) | `20,596 / 20,596` frames (`diverged=0 blocked=0`)
  - Bot: **`217 / 217`** (`100.00%`) | `437,038 / 437,038` frames (`diverged=0 blocked=0`)
  - Combined: **`230 / 230` (`100.00%`)** | **`457,634 / 457,634` (`100.00%`)** F3+ frames | Catalog: **`130 / 130`** (`unrun=0 documented-exceptions=0`, scopes `[1,2,3,4,5,cow]`)
  - Difficulties & `/players`: Normal `d=0` (`176` recs, `423,988` frames, `132` lvls, `373` mons, `/p [1,4,8]`) · Nightmare `d=1` (`24` recs, `13,241` frames, `28` lvls, `141` mons, `/p [1]`) · Hell `d=2` (`30` recs, `20,405` frames, `34` lvls, `174` mons, `/p [1]`)
  - *(From unchanged `tests/fixtures/` & `docs/oracle/k9-summary.md`)*: OOF S2C capture `231 / 231` pairs, `0` dropped; K6 golden lockstep replay `34 / 34` scenarios (`37,930` strict horizon frames, `0` F3+ runtime gaps).
- **Tier 2 (Content & Protocol Coverage — Zero-Divergence F3+ Only)**:
  - Levels: Act 1 **`38 / 38`** · Normal playable **`132 / 132`** · **Global `L1..L136`: `136 / 136` (`100.00%`)**
  - Monsters: Act 1 **`56 / 56`** · Normal union **`244 / 244`** · Preset/scripted bosses **`23 / 23`** · **Global non-NPC: `522 / 644` (`81.06%`)** *(48 observed town NPCs excluded; 59 NPC rows excluded from 703 enabled)* · Act 5 NM/Hell guests **`150 / 150`** (`nmon 143/143` incl. `L110 [575,580,605]`, `minions 7/7`, `20/20` lvls) · Pandemonium/DClone **`31 / 31`** classes (`L133..L136 4/4`, bosses killed `7/7`, summons `11/11`, `MonAI[144..147] 4/4`)
  - `MonAI`: **`135 / 144` (`93.75%`)** (`127 / 134 = 94.78%` non-NPC; Expansion AI `11 / 11`, Expansion summons `18 / 18`)
  - Skills: Classic 5-class selected **`127 / 150` (`100%` selectable)** / cast **`107 / 150` (`100%` active)** · LoD 7-class selected **`184 / 210` (`100%` selectable)** / cast **`164 / 210` (`100%` active)** (`all Skills.txt: selected=185 cast=166`)
  - Quests: Act 1 **`6 / 6`** · Global **`27 / 27` (`100.00%`)** · Milestones **`84 / 84` (`100.00%`, incl. Cow `2/2`)**
  - Protocol: Functional C2S **`81 / 82` (`98.78%`, SP `79 / 80`)** · Observable F3+ S2C **`110 / 122` (`90.16%`, SP `104 / 114`)**
- **Tier 3 (Real-DLL INT3 Function Coverage Floor)**:
  - `D2Common.dll`: **`1,370 / 1,479` (`92.63%`)** (`109` registered unreached)
  - `D2Game.dll`: **`2,759 / 3,331` (`82.83%`)** (`572` registered unreached)
  - **Combined**: **`4,129 / 4,810` (`85.84%`)** vs floor **`>= 4,089 (85.00%)`** -> **PASS** (`+40` headroom)
- **K7 Baseline Gate (`K7_BASELINE_FLOORS`)**: **PASS** (`41` baseline recs zero-div, Act 1 `38/38` lvls, `6/6` quests / `19/19` milestones, `56/56` monsters + `5/5` preset bosses, skills `>= 107` selected / `>= 87` cast).

### 5.5 `npm run verify:all` (`6 / 6` PASS, `exit=0`)

| Script | Result | Exact Count |
|---|---|---|
| `tools/verify-combat.ts` | PASS | `34` checks, `0` problems (`combat behaviours hold`) |
| `tools/verify-items.ts` | PASS | `120` checks, `0` problems (`ALL 1.13c REAL MPQ INVARIANTS HOLD`) |
| `tools/verify-collision-orientation.ts` | PASS | `7 / 7` checks passed |
| `tools/verify-tbl.ts` | PASS | Roundtrip `0` problems (`10` indices / `7` used, `761 B`, CJK/latin1/astral/300-char) + fixture `1,062` active keys |
| `tools/verify-audio.ts` | PASS | `10 / 10` sections passed, `0` errors (**`50,683` total checks** across tables `18,954`, sfx-core `5,123`, music `433`, ambient `1,303`, levels `742`, weather `14`, skills `2,848`, monsters `12,696`, speech `6,806`, manifest `1,764`) |
| `tools/verify-formats.ts` | PASS | `4 / 4` malformed-input guards passed (DC6 Truncated, DS1 Truncated, DS1 Absurd Geometry, DT1 Truncated) |

### 5.6 Independent Reference, Rename, History, Identity & PII Audit

Scoped `git grep` across `src/`, `plugins/`, `showcase/`, `tools/`, `tests/` (excl. `tests/fixtures/`), `play.html`, `tsconfig*.json`, `package.json`:

| Pattern | Live Imports / Code Usages | Total Hits | Breakdown of Non-Live Hits |
|---|---:|---:|---|
| `src/d2kern-113c` | **`0`** | `17` | 100% deliberate negative-guard assertions/constants across 7 files (`boundaries.test.ts` 4, `laneG-a1c-monsters.test.ts` 1, `replay-purity.test.ts` 2, `replay-k3-p52-suite.test.ts` 2, `bridge-import-gate.test.ts` 5, `ast-import-graph.ts` 2, `import-graph.ts` 1) |
| `d2kern-113c/` | **`0`** | `30` | `15` negative-guard literals in the 7 files above + `15` closing regex delimiters (`/...d2kern-113c/`) in `singleplayer-kern113c-switch.test.ts` |
| Retired `src/server/{ai,combat,engine,items,route2,save,scene,skills,world}/` | **`0`** | `43` | 100% negative-guard prefix lists & synthetic negative-control test fixtures (`boundaries.test.ts` 1, `bridge-import-gate.test.ts` 23, `ast-import-graph.ts` 10, `import-graph.ts` 9) |
| `LocalLoopbackAdapter` | **`0`** | `11` | Comments/README prose only (`src/client/README.md` 4, `src/client/session/online-session.ts` 3 JSDoc, `src/netproto/domain/game-server-adapter.ts` 4 JSDoc) |
| `MultiClientRoomHost` | **`0`** | `4` | README prose only (`src/netproto/README.md` 4) |
| `getGameInstance` | **`0`** | `0` | Completely eliminated |
| `SinglePlayerBackendMode` | Strictly `'d2kern-113c'` | `20` | Single definition `export type SinglePlayerBackendMode = 'd2kern-113c'` (`src/netproto/domain/lobby.ts:336`) |

- **`git mv` History & Rename Continuity (`403cee02`)**: **`160 / 160` renames detected** (`146` `R100` byte-identical + `14` `R099` comment-only `@file`/docblock path updates + `646` `M` caller/config updates = `806` files).
  - `git log --follow -n 3 --oneline src/server/va-trace-113c.ts`: `403cee02 -> 50e50867 -> af91691b`
  - `git log --follow -n 3 --oneline src/server/game/c2s-dispatch-113c.ts`: `403cee02 -> c3b1c557 -> df31e161`
  - `git log --follow -n 3 --oneline src/server/common/statlist.ts`: `403cee02 -> 16654b88 -> aac2837a`
- **Commit Identity & Zero-PII Check (`pre-k10-server-removal..HEAD`)**: All `9 / 9` commits strictly authored and committed as `troytt <troytt@users.noreply.github.com>`; **`0` PII / forbidden-identifier hits** in commit messages and across all added lines in `git diff -M pre-k10-server-removal..HEAD`.

---

## 6. Real Headless Chrome Multi-Resolution E2E & Interactive SP Audit

### 6.1 `verify-browser-multires-e2e.ts --force-local-server --backend d2kern-113c`

- **Result**: **PASS (`exit=0`)** — `bootProgressPercent: 100`, `singlePlayerEnabled: true`, `singlePlayerBackend: 'd2kern-113c'`, `hasFullDrlg: true`, `heroName: 'K5Hero'`, `areaId: 1` (Act 1 Rogue Encampment), `consoleErrors: []`, `pageExceptions: []`, `protocolErrors: 0`, `listenerErrors: 0`.
- **13 PNG Artifacts**: All `13 / 13` PNGs (`01-main-menu-800x600.png` + `02-sp-town`, `03-sp-panels`, `04-sp-walk`, `05-sp-bloodmoor` × 3 viewports) verified strictly critical-chunks-only (`IHDR`, `IDAT`, `IEND`; **`0` ancillary/EXIF/C2PA/text chunks**).

| Viewport | Canvas (`view` & `hud`) | HUD Offsets (`barX/Y`, `panelY`) | Town WebGL Non-Black | HUD Bar / Panel Opaque px | Panels Toggled | Walk Dist (subtiles) | Missing Art | Revealed Rooms / Town NPCs | Vendor Open/Items/Close | Blood Moor (`areaId` / non-black / combat) | Town Return |
|---|---|---|---:|---:|---|---:|---:|---|---|---|---|
| **`800×600`** | `800×600` | `0 / 0`, `0` | `0.8871` | `41,725` / `435,200` | 6/6 (`inv,char,skill,quest,party,esc`) | `4.243` (`(5653,5918)->(5656,5915)`) | `0` | `9` / `4` | `true` / `44` / `true` | `2` / `0.9004` / **`true`** | `1` / `portal` |
| **`1068×600`** | `1068×600` | `134 / 0`, `0` | `0.9384` | `41,725` / `438,174` | 6/6 (`inv,char,skill,quest,party,esc`) | `4.243` (`(5673,5953)->(5676,5950)`) | `0` | `9` / `5` | `true` / `42` / `true` | `2` / `0.8937` / **`true`** | `1` / `portal` |
| **`1280×720`** | `1280×720` | `240 / 120`, `60` | `0.9396` | `41,725` / `456,882` | 6/6 (`inv,char,skill,quest,party,esc`) | `4.243` (`(5673,5953)->(5676,5950)`) | `0` | `9` / `5` | `true` / `44` / `true` | `2` / `0.8940` / **`true`** | `1` / `portal` |

- **Visual Inspection Verdict** (screenshots inspected across all 3 resolutions: `01-main-menu-800x600.png`, `02-sp-town-{800x600,1068x600,1280x720}.png`, `03-sp-panels-{800x600,1068x600,1280x720}.png`, `04-sp-walk-800x600.png`, `05-sp-bloodmoor-{800x600,1068x600,1280x720}.png`): Clean v1.13c LoD main menu; sharp WebGL2 Rogue Encampment terrain, NPCs, stash, campfire, torches, minimap, glowing town portal, and Blood Moor palisade gate with `ENTERING THE BLOOD MOOR` banner and rain; centered HUD bar with life/mana globes & belt at all 3 aspect ratios; Character Sheet + Inventory panels accurately reflecting live kernel state (`K5HERO` Lv1 Sorceress, `10/25/10/35` base stats, `0 -> 21` XP (`4.2%`) after Blood Moor kill, TP scroll consumed, `36/40` life after combat); zero broken sprites or layout regressions.

### 6.2 Supplementary Live Network & Interactive SP CDP Audit (`play.html`)

Executed against a fresh Vite dev server on `.worktrees/k10-10` with `/site-config.json` returning `{ "singlePlayerEnabled": true }` (omitting `singlePlayerBackend` to verify the fail-closed default):

- **HTTP Network Audit (`2,556` responses across initial load + reload)**:
  - `/src/server-host/loopback-adapter.ts`: **HTTP `200`** (both loads: `[200, 200]`).
  - `src/server-host/`: **`5`** modules served HTTP `200` (`area-bootstrap.ts`, `d2gs-kernel-bridge-113c.ts`, `local-kernel-d2gs-adapter-113c.ts`, `loopback-adapter.ts`, `play-recorder-113c.ts`).
  - `src/server/`: **`156`** pure 1.13c kernel modules served HTTP `200`.
  - Requests to `/src/server/loopback-adapter.ts`: **`0`** · `/src/d2kern-113c/`: **`0`** · retired legacy `src/server/{ai,combat,engine,items,route2,save,scene,skills,world}/`: **`0`**.
  - HTTP `4xx`/`5xx` responses (incl. `404`): **`0`** · failed requests: **`0`** · `consoleErrors: []` · `pageExceptions: []`.
- **Interactive Single-Player Flows**:
  - **Backend lock**: `getSinglePlayerBackend() === 'd2kern-113c'`; `setSinglePlayerBackend('legacy')` and `setSinglePlayerBackend('ts')` both throw `Unsupported singlePlayerBackend "<x>": legacy server has been retired; only "d2kern-113c" is supported`; `setSinglePlayerBackend('d2kern-113c')` succeeds.
  - **Character creation & town entry**: Created `K10Sign` (Sorceress, Expansion, Softcore) -> Rogue Encampment (`areaId=1`, `selfId=1`, `adapterKind='d2kern-113c'`, `hasFullDrlg=true`).
  - **`/players` scaling**: Initial `1` -> `setPlayersX(5)` -> `5` -> live `sendChat('/players 7')` (C2S `0x15`) -> `7`.
  - **`item-forge` (`spawnSinglePlayerGroundItem`)**: Spawned Jah rune (`r31`, quality `2` -> `id=8` at `(4315, 5711)`) and Unique ring (`rin`, quality `7` -> `id=9` at `(4314, 5711)`).
  - **`recordPlay` flag (`PlayRecorder113c`)**: `recordSinglePlayer` defaults to off (`false`); enabling it initializes `gameAdapter.playRecorder` (capturing live inputs) and renders `#d2-toolbar-play-recording-export-btn` on both initial creation and reload re-entry.
  - **Save & Exit -> Reload `.d2s` persistence**: `leaveGame()` returned cleanly to `char_select`; persisted `K10Sign` in `localStorage['d2_sp_saves_v1']` (`958` bytes, valid `.d2s` magic `0xAA55AA55`); after full `Page.reload`, `K10Sign` (`so`, Lv1) reappeared in the roster and re-entered Rogue Encampment (`areaId=1`, session-scoped `playersX` cleanly reset to `1`).

---

## 7. Explicit Boundaries, Known Observations & Rollback

### 7.1 Related Issue Disposition

- **Closed as Obsolete**: **`#2036`** (legacy `src/server/engine/` Paladin Charge — retired in `K10-08` `774ffcba`, replaced by the real-DLL-verified 1.13c kernel in `K10-09` `403cee02`).
- **Independent Open Issues (Out of K10 Scope)**:
  - **`#2111`**: Pre-Frame-2 `s2cPre` join-burst parity (7 census-pinned classes from K9).
  - **`#2037`**: Single-Player play recording export (`PlayRecorder113c` & `play-recording-replay-113c.ts` are cleanly preserved in `src/server-host/` and verified active in live CDP E2E).

### 7.2 Retained Out-of-Scope Modules

- **`src/common/`** (`266` files / `260` `.ts` / `554,463` LOC): Retained — still consumed by `src/client/`, `src/baker/`, and `src/server-host/` (not imported by `src/server/`).
- **`src/netproto/ts/`** (`3` `.ts` / `184` LOC): Retained — JSON framer/transport adapter inside `src/netproto/` (not imported by `src/server/`).

### 7.3 Pre-Existing Non-Blocking Observations (Surfaced During Wave 1 Migrations)

1. **`src/server-host/d2gs-kernel-bridge-113c.ts:6118`**: `UNIT_FlushEventNotifyQueueToClient113c(m, entry.pClient, pUnit)` omits `callees.onNotifyOpcode` (compare `src/server/game/replay-kernel-113c.ts:5547-5570`, which dispatches `0xA5`/`0xA3` notify opcodes).
2. **`src/client/session/session-event-processor.ts:1182-1198`**: Raw `S2C 0x0F` remote runner velocity fallback resolves via `resolvePlayerAnimSpeed(unit.mode, evUnitId).velocityPercent` without adding the `+50` run-mode bonus.
3. **`src/client/world/world-event-applier.ts:5553`**: Same-frame lethal Ice Blast (`0x69(mode=0)` followed by `0xA7(state=1)`) shatters properly under authentic `deferUnitPackets113c = true`, but misses shatter when `deferUnitPackets113c = false` because `triggerMonsterDeathFx(unit)` fires before the state packet attaches.

### 7.4 Minor Harmless Legacy Comments & Pre-Existing Literal Notes

- `tools/oracle/run-client-ui.sh:11` (`make-p54-scenarios.py` usage comment) and `tools/oracle/extract-inputs.py:4` (`replica` prose).
- Comment/README-only references to `LocalLoopbackAdapter` (`src/client/README.md`, `src/client/session/online-session.ts`, `src/netproto/domain/game-server-adapter.ts`) and `MultiClientRoomHost` (`src/netproto/README.md`) — zero code usages.
- `tools/verify-bundle-no-mpq.ts` Assertion 2 pre-existing metadata/error-string literals (`686` baked JSON `sourceArchive` fields, `2` HTML comments/subtitles, `9` JS error strings/showcase titles/config; down from `10` JS groups pre-K10; Assertion 1 primary capability gate PASS).

### 7.5 Rollback Procedure

The entire pre-K10 repository state (legacy `src/server/`, `src/d2kern-113c/`, and all retired tests/tools) is preserved verbatim at tag **`pre-k10-server-removal`** (`f29cd64bdc5bef79c2f4747e95d817a7d0f7f3b8`). Inspect any retired file via `git show pre-k10-server-removal:<path>`, or roll back via `git revert --no-commit pre-k10-server-removal..HEAD` / checking out `pre-k10-server-removal` in a dedicated branch.
