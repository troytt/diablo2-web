# K7 Act 1 Normal Bot-Recording Real-DLL Parity Pilot — Summary & Acts 2–5 Effort Estimate (`#2066`)

> **Milestone**: `#38` (`[K7] Act 1 Normal Bot-Recording Real-DLL Parity Pilot`, Issues `#2051`–`#2066`)
> **Commit Range**: Baseline `main` @ `62d02495` (Stage 2 pipeline complete @ `8853741a`) -> Pilot Complete `main` @ `b27f1c4c` (`41` K7 commits across `#2052`–`#2065`)
> **Ground Truth**: Diablo II: Lord of Destruction v1.13c binaries (`D2Game.dll`, `D2Common.dll`, `D2Client.dll`, `D2Net.dll`, `Fog.dll`) and 1.13c MPQs (`samples/d2/`), exercised via headless Wine (`tools/oracle/run-headless-oracle.sh` / `d2host-113c.exe`)
> **Live Reproducible Metrics**: `docs/oracle/coverage.md` §9–§10 (`npx tsx tools/oracle/report-parity-metrics.ts --check`)

---

## 1. Executive Summary & Confirmed Pilot Scope (`#2051`)

Milestone `#38` (`K7`) built an unattended, deterministic bot-recording-to-real-DLL frame-parity pipeline (`#2052`–`#2059`) and executed a complete Act 1 Normal progression sweep (`#2060`–`#2065`) across **all 38 Act 1 Normal levels (`L1..L38`)**, **all 6 full Act 1 quest chains (`19 / 19` milestones through reward hand-in and Act 2 travel)**, and **all 61 Act 1 hostile monster classes (`56` `Levels.txt` classes + `5` preset/SuperUnique bosses)**.

### Headline Outcomes

- **100.00% Recording & Frame-Level Real-DLL Lockstep**: All **`28 / 28`** bot recordings (**`47,241 / 47,241`** F3+ frames) and all **`13 / 13`** manual recordings (**`20,596 / 20,596`** F3+ frames) achieve **zero S2C packet divergence AND zero unit-state divergence** against real 1.13c `D2Game.dll` + `D2Common.dll` — **`41 / 41` recordings (`67,837 / 67,837` F3+ frames, `100.00%`)**, **`0` active clusters**, **`0` unfinished cells**, and **`0` documented exceptions**.
- **100.00% Act 1 Normal 4-Dimension Real-DLL Trace Coverage** (verified strictly from zero-divergence F3+ `.dll-trace.ndjson.gz` traces — never inferred from filenames or catalog metadata):
  - **Levels**: **`38 / 38` (`100.00%`)** Act 1 Normal (`L1..L38`), plus `L40` Lut Gholein on A1Q6 completion (**`39 / 136` = `28.68%`** global, up from `3 / 38`).
  - **Monsters**: **`56 / 56` (`100.00%`)** Act 1 `Levels.txt` non-NPC classes + **`5 / 5` (`100.00%`)** preset bosses = **`61 / 61` (`100.00%`)** hostile classes (**`77 / 644` = `11.96%`** global enabled non-NPC, up from `3 / 61` Act 1 / `16 / 644` global).
  - **Quests**: **`6 / 6` (`100.00%`)** full Act 1 quest chains / **`19 / 19` (`100.00%`)** milestones (**`6 / 27` = `22.22%`** global, up from `0 / 6`).
  - **Skills**: Retained manual 5-class builds + bot builds -> **`107 / 150` (`71.33%`)** classic selected / **`87 / 150` (`58.00%`)** classic cast (**`107 / 210` / `87 / 210`** LoD).
- **Real-DLL Function Coverage Floor Preserved**: **`3,516 / 4,810` (`73.10%`)** (`D2Common`: `1,322 / 1,479 = 89.38%`, `D2Game`: `2,194 / 3,331 = 65.87%`), matching the `>= 73.10%` K6 floor with `0` VA-trace AST violations (`4,804` bound symbols / `4,810` hits).
- **Sharp Root-Cause Fix-Rate Decay**: Across all 28 Act 1 cells, only **`13` root-cause kernel/harness clusters** (`10` S2C/state + `3` blocked) surfaced and were fixed via **`13` fix commits** backed by **`15` `kb/` 1.13c disassembly documents** (`13` newly created + `2` expanded across `#2054` and `#2060`–`#2065`). Discovery rate dropped sharply from **`2.00` clusters/cell** in G1 (shared live-DRLG engine/harness bugs) to **`0.28` clusters/cell** steady-state across G2–G6 (**`0.464` clusters/cell** overall), validating that the `src/d2kern-113c/` port scales cleanly to full multi-level, multi-quest live gameplay.

### Confirmed Pilot Scope Rules (`#2051`)

| Rule | Confirmed Decision (`#2051`) | Pilot Enforcement Result |
|---|---|---|
| **Q1 — Full Quest Chains** | Every Act 1 quest must execute end-to-end from activation/progression through reward hand-in (and Warriv Act 2 travel for A1Q6), evidenced in zero-divergence DLL traces. | **100% met**: all `6 / 6` chains (`19 / 19` milestones) verified via real-DLL `S2C 0x28`/`0x29`/`0x5D`/`0x50`/`0x52`/`0x61`/`0x89` + `S2C 0x03`/`t0[7]=40`. |
| **Q2 — Strict Zero-Divergence Default & Exceptions** | Zero S2C packet and zero unit-state divergence across F3..N is required; any exception requires `kb/` proof, `exceptionReason`, and a tracked Gitea issue. | **Exceeded**: `0` exceptions needed (`28 / 28` zero-divergence); `0` ungrounded comparison-rule relaxations. |
| **Q3 — Act 1 Normal Levels `1..38`** | Exact scope is `38` Act 1 Normal levels (`L1..L38`). `L39` (`Moo Moo Farm` / Secret Cow Level, `hellbovine`) is explicitly excluded from K7. | **100% met**: `38 / 38` verified; `L39` excluded and accounted in §4 & §5. |

### Milestone `#38` Delivery Summary (`#2051`–`#2066`)

| Stage | Issue | Scope & Key Deliverables | Verified `main` Commits |
|---|---|---|---|
| **Scope** | `#2051` | Confirmed Q1/Q2/Q3 scope rules and pre-pilot baseline (`62d02495`, 13/13 manual zero-divergence). | Policy decision (pre-Wave A) |
| **Wave A** | `#2052` | Headless Wine concurrency benchmark (`N = 1, 2, 4, 8`) and throughput/cap report (`tools/oracle/bench-headless-oracle.ts`, `docs/oracle/k7-throughput-benchmark.md`). | `ea8b0bb1`, `2972f4c5` |
| **Wave A** | `#2053` | Parameterized bot-recording manifest, atomic persistence, dual null-safe divergence ratchets (`tools/oracle/play-recording-manifest.ts`, `import-play-recording.ts`, `rerecord-play-recordings.ts`, `tests/oracle/play/play-recordings-113c.test.ts`). | `71448691`, `1faa6876`, `a6a87301` |
| **Wave A** | `#2054` | Prerequisite `.d2s` save builder, `kb/save/d2s-quests-waypoints-layout-113c.md`, 7 original-game-written saves (`tests/fixtures/oracle/saves/k7/*.d2s`), and `exportD2s()` chaining evaluation (`docs/oracle/k7-prereq-saves-eval.md`). | `23a258b4`, `f09af043` |
| **Wave A** | `#2055` | Deterministic, read-only, C2S-only headless gameplay bot (`tools/oracle/bot/{kernel-observer,pathfinder,c2s-encoders,bot-driver,index}.ts`, `tests/oracle/bot/bot-driver.test.ts`). | `1764a09d`, `7390da8d` |
| **Wave A** | `#2056` | 1.13c MPQ extractor, strict Act 1 catalog schema, 28-cell catalog (`tools/oracle/extract-act1-catalog-data.ts`, `act1-catalog-schema.ts`, `act1-normal-catalog.json`, `docs/oracle/coverage.md` §9). | `c6960525` |
| **Wave B** | `#2057` | Resumable parallel batch pipeline with frozen-input replay (`tools/oracle/run-bot-parity-batch.ts`, `tools/oracle/bot/goals.ts`, `tests/oracle/play/run-bot-parity-batch.test.ts`). | `29930a33`, `8853741a` |
| **Wave B** | `#2058` | First-divergence & blocked-path clustering tool mapping S2C opcodes to `D2Game.dll` VAs via `kb/network/d2gs-s2c-reachable-opcodes-113c.md` (`tools/oracle/cluster-play-divergences.ts`). | `4ea86803`, `556d4ec5` |
| **Wave B** | `#2059` | Automated 3-tier real-DLL metrics reporter & `docs/oracle/coverage.md` §10 updater (`tools/oracle/report-parity-metrics.ts`). | `0a6ffaf5`, `bcbba7fb` |
| **Stage 3** | `#2060` | **Group G1**: `L1, L2, L8` + A1Q1 Den of Evil (`3` cells, `7,175` F3+ frames, `6` clusters fixed, `tests/oracle/k7/g1-kernel-parity-fixes.test.ts`). | `a241dd39`, `1c625275`, `b0104f2d`, `8f880726`, `084eecbe` |
| **Stage 3** | `#2061` | **Group G2**: `L3, L9, L13, L17, L18, L19` + A1Q2 Blood Raven (`5` cells, `6,991` F3+ frames, `2` clusters fixed, `tests/oracle/k7/g2-kernel-parity-fixes.test.ts`). | `9f67b805`, `36f07a0d`, `3f810250`, `83724233`, `f0cdce0f` |
| **Stage 3** | `#2062` | **Group G3**: `L4, L10, L14, L5, L38` + A1Q3 Search for Cain (`6` cells, `7,832` F3+ frames, `1` blocked cluster fixed, `tests/oracle/k7/g3-kernel-parity-fixes.test.ts`). | `9868ee9d`, `979aa566`, `89dd6d82`, `5ce94ded` |
| **Stage 3** | `#2063` | **Group G4**: `L6, L11, L15, L20..L25` + A1Q4 Forgotten Tower (`5` cells, `7,738` F3+ frames, `2` clusters fixed, `tests/oracle/k7/g4-kernel-parity-fixes.test.ts`). | `4b159d78`, `0c87ec1c`, `b3489eff`, `d9dd155e` |
| **Stage 3** | `#2064` | **Group G5**: `L7, L12, L16, L26..L31` + A1Q5 Tools of the Trade (`7` cells, `12,894` F3+ frames, `1` cluster fixed, `tests/oracle/k7/g5-kernel-parity-fixes.test.ts`). | `7dea89ba`, `62fcbe7e`, `b9566b20` |
| **Stage 3** | `#2065` | **Group G6**: `L32..L37` + A1Q6 Andariel -> Warriv Act 2 (`L40`) (`2` cells, `4,611` F3+ frames, `1` cluster fixed, `tests/oracle/k7/g6-kernel-parity-fixes.test.ts`). | `2389f54b`, `fdd187b4`, `6c0938ad`, `b27f1c4c` |
| **Closeout** | `#2066` | Act 1 pilot summary, complete 13-cluster & 28-cell audit ledger, and data-driven Acts 2–5 effort estimate (`docs/oracle/k7-act1-pilot-summary.md`). | This deliverable |

---

## 2. Before vs After Metrics (All 3 Tiers — Reproducible via CLI)

All post-pilot metrics below were captured directly from `main` @ `b27f1c4c` via `tools/oracle/report-parity-metrics.ts`, `tools/oracle/cluster-play-divergences.ts --both`, `tools/oracle/k6/audit-dll-coverage.py`, and `tools/oracle/callgraph/instrument-va-trace.py --check --json`. The pre-pilot baseline (`main` @ `62d02495` and pre-Stage-3 `8853741a`) had identical values across all three tiers (`13` manual recordings, `0` bot recordings).

### 2.1 Side-by-Side 3-Tier Comparison

| Tier & Metric | Pre-Pilot Baseline (`62d02495` / `8853741a`) | Post-Pilot (`b27f1c4c`) | Delta / Outcome |
|---|---:|---:|---|
| **Tier 1 — Manual Recordings (Zero-Div / Total)** | `13 / 13` (`100.00%`) | `13 / 13` (`100.00%`) | `0` regressions (`20,596 / 20,596` F3+ frames) |
| **Tier 1 — Bot Recordings (Zero-Div / Total)** | `0 / 0` (`28` unrun) | **`28 / 28` (`100.00%`)** | **`+28`** zero-div (`0` diverged, `0` blocked) |
| **Tier 1 — Bot F3+ Frames Matched / Compared** | `0 / 0` | **`47,241 / 47,241` (`100.00%`)** | **`+47,241`** verified lockstep frames |
| **Tier 1 — Combined Recordings (Manual + Bot)** | `13 / 13` (`100.00%`) | **`41 / 41` (`100.00%`)** | **`+28`** recordings (`0` active clusters) |
| **Tier 1 — Combined F3+ Frames Matched / Compared** | `20,596 / 20,596` (`100.00%`) | **`67,837 / 67,837` (`100.00%`)** | **`3.29×`** verified lockstep frame volume |
| **Tier 1 — Act 1 Normal Catalog Completion** | `0 / 28` (`0.00%`) | **`28 / 28` (`100.00%`)** | **`+100.00 pp`** (`0` unrun, `0` exceptions) |
| **Tier 2 — Act 1 Normal Levels (`L1..L38`, excl. L39)** | `3 / 38` (`7.89%`) | **`38 / 38` (`100.00%`)** | **`+35`** levels (`+92.11 pp`) |
| **Tier 2 — Global Levels (`L1..L136`)** | `3 / 136` (`2.21%`) | **`39 / 136` (`28.68%`)** | **`+36`** levels (includes `L40` Lut Gholein) |
| **Tier 2 — Act 1 `Levels.txt` Monsters (non-NPC)** | `3 / 56` (`5.36%`) | **`56 / 56` (`100.00%`)** | **`+53`** classes (`+94.64 pp`) |
| **Tier 2 — Act 1 Preset / SuperUnique Bosses** | `0 / 5` (`0.00%`) | **`5 / 5` (`100.00%`)** | **`+5`** (`156, 267, 276, 365, 402`) |
| **Tier 2 — Act 1 Combined Hostile Monsters (`56 + 5`)** | `3 / 61` (`4.92%`) | **`61 / 61` (`100.00%`)** | **`+58`** hostile classes (`+95.08 pp`) |
| **Tier 2 — Global Enabled Non-NPC Monsters** | `16 / 644` (`2.48%`) | **`77 / 644` (`11.96%`)** | **`+61`** classes (`13` town NPC classes excluded) |
| **Tier 2 — Act 1 Full Quest Chains (`A1Q1..A1Q6`)** | `0 / 6` (`0.00%`) | **`6 / 6` (`100.00%`)** | **`+6`** full chains (`+100.00 pp`) |
| **Tier 2 — Act 1 Quest Milestones (`0x28`/`0x29`/etc.)** | `0 / 19` (`0.00%`) | **`19 / 19` (`100.00%`)** | **`+19`** milestones (`+100.00 pp`) |
| **Tier 2 — Global Quests (`Acts 1..5`)** | `0 / 27` (`0.00%`) | **`6 / 27` (`22.22%`)** | **`+6`** quests (`+22.22 pp`) |
| **Tier 2 — Classic 5-Class Skills (Selected / Cast)** | `106 / 150` (`70.67%`) / `86 / 150` (`57.33%`) | **`107 / 150` (`71.33%`) / `87 / 150` (`58.00%`)** | **`+1`** selected & cast (`0` unattributed casts) |
| **Tier 2 — LoD 7-Class Skills (Selected / Cast)** | `106 / 210` (`50.48%`) / `86 / 210` (`40.95%`) | **`107 / 210` (`50.95%`) / `87 / 210` (`41.43%`)** | All `Skills.txt` incl. generic: `108` sel / `89` cast |
| **Tier 3 — `D2Common.dll` Real-DLL Scenario Funcs** | `1,322 / 1,479` (`89.38%`) | **`1,322 / 1,479` (`89.38%`)** | Intact (`157` registered unreached) |
| **Tier 3 — `D2Game.dll` Real-DLL Scenario Funcs** | `2,194 / 3,331` (`65.87%`) | **`2,194 / 3,331` (`65.87%`)** | Intact (`1,137` registered unreached) |
| **Tier 3 — Combined Real-DLL Function Coverage** | `3,516 / 4,810` (`73.10%`) | **`3,516 / 4,810` (`73.10%`)** | **PASS** (`>= 73.10%` floor; `0` VA-trace violations) |

*Supplemental DLL-Trace Evidence Observations (Combined Zero-Divergence F3+)*:
- **Quest S2C Packets Observed**: `0x28` (`QuestInfo`) = `87`, `0x29` (`GameQuestLog`) = `16`, `0x5D` (`QuestStatus`) = `23`, `0x50` (`QuestItemState`) = `4`, `0x52` (`QuestHistory`) = `69`, `0x61` (`CanGoToAct`) = `1`, `0x89` (`SpecialQuestEvent`) = `2`, `0x03` (`LoadAct`, Act 2) = `1`.
- **Town NPC Exclusion Audit**: `13` distinct `npc = 1` classes (`146, 147, 148, 150, 152, 154, 155, 175, 195, 196, 201, 265, 266`) observed in F3+ traces and strictly excluded from all monster coverage counts (`59` total NPC rows excluded from `703` enabled `MonStats.txt` rows -> `644` global denominator).
- **VA-Trace Full-Tree Integrity**: `instrument-va-trace.py --check --json` reports `ok: true`, `2,824` audited files, `4,804` bound symbols, `4,810` legitimate hits, `0` violations.

### 2.2 Reproduction Commands

```bash
# Tier 1 + Tier 2 + Tier 3 live report and docs/oracle/coverage.md consistency gate
npx tsx tools/oracle/report-parity-metrics.ts
npx tsx tools/oracle/report-parity-metrics.ts --check

# Divergence & blocked-path clustering audit across all 41 recordings (expect 0 clusters)
npx tsx tools/oracle/cluster-play-divergences.ts --both

# Tier 3 real-DLL function coverage floor & VA-trace AST integrity gates
python3 -B tools/oracle/k6/audit-dll-coverage.py
python3 -B tools/oracle/callgraph/instrument-va-trace.py --check --json
```

---

## 3. Bot Recording Outcomes, Divergence/Blocked Clusters & Fix-Rate Decay

### 3.1 Per-Group Outcomes & Fix-Rate Decay (`G1`–`G6`)

| Group (Issue) | Bot Cells | New Act 1 Levels | Total F3+ Frames | C2S Inputs | Gzipped Traces | Zero-Div / Div / Blk | S2C/State Clusters | Blocked Clusters | Total Clusters | Fix Commits | Clusters / Cell |
|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| **G1** (`#2060`) | 3 | 3 (`L1, 2, 8`) | 7,175 | 1,418 | 289.3 KiB | `3 / 0 / 0` | 5 | 1 *(+S2C)* | **6** | 4 | **2.00** |
| **G2** (`#2061`) | 5 | 6 (`L3, 9, 13, 17–19`) | 6,991 | 1,450 | 404.8 KiB | `5 / 0 / 0` | 2 | 0 | **2** | 3 | **0.40** |
| **G3** (`#2062`) | 6 | 5 (`L4, 5, 10, 14, 38`) | 7,832 | 1,582 | 543.8 KiB | `6 / 0 / 0` | 0 | 1 | **1** | 2 | **0.17** |
| **G4** (`#2063`) | 5 | 9 (`L6, 11, 15, 20–25`) | 7,738 | 1,467 | 618.6 KiB | `5 / 0 / 0` | 1 | 1 | **2** | 1 | **0.40** |
| **G5** (`#2064`) | 7 | 9 (`L7, 12, 16, 26–31`) | 12,894 | 2,672 | 930.0 KiB | `7 / 0 / 0` | 1 | 0 | **1** | 1 | **0.14** |
| **G6** (`#2065`) | 2 | 6 (`L32–37`, +`L40`) | 4,611 | 868 | 298.9 KiB | `2 / 0 / 0` | 1 | 0 | **1** | 2 | **0.50** |
| **G2–G6 Subtotal** | **25** | **35** | **40,066** | **8,039** | **2,796.1 KiB** | **`25 / 0 / 0`** | **5** | **2** | **7** | **9** | **0.28** |
| **Act 1 Bot Total** | **28** | **38** | **47,241** | **9,457** | **3.01 MiB** | **`28 / 0 / 0`** | **10** | **3** | **13** | **13** | **0.464** |
| **Manual Suite** | **13** | *(subset `L1,2,8`)* | **20,596** | **1,480** | **1.00 MiB** | **`13 / 0 / 0`** | — | — | — | — | — |
| **Combined Total** | **41** | **38 (+`L40`)** | **67,837** | **10,937** | **4.01 MiB** | **`41 / 0 / 0`** | **10** | **3** | **13** | **13** | — |

*Fix-Rate Decay Observation*:
- **G1 absorbed `46.2%` (`6 / 13`) of all pilot clusters** (`2.00` clusters/cell) because it was the first time full-DRLG live gameplay (boot-from-L1 through quest completion and return-to-town TP) ran against real `D2Game.dll`. Those 6 fixes cleared shared engine defects (full-DRLG env/daylight & `pQuestCtrl` 20-frame timers, `pMonReg` kill counting, pack-leader `SetBoss`/`BossXfer` death flags, `.d2s` JM item GUID order, and skill param offsets) for all 5 Acts simultaneously.
- **G2–G6 stabilized at `0.28` clusters/cell (`7` clusters across `25` cells)** — averaging `1.4` clusters per group despite introducing `35` new levels, `51` new `Levels.txt` monsters, `5` unique preset bosses, `18` new MonAI families, and `5` multi-stage quest chains.
- Notably, **G3 (`6` cells, including the 5-milestone A1Q3 Search for Cain chain) hit `0` S2C/state divergences** on its first clean run after resolving the single `STATE_DEATH_DELAY = 0x5C` Foul Crow Nest blocked cluster (`#9`), and **Cluster `#13` in G6** (`UNIT_PLAYER` death path + snapshot `pArenaCtrl` `S2C 0x65`) was surfaced by lethal Catacombs L4 combat stress and simultaneously hardened K6 F2-snapshot replays (`k6s3-druid-full-30-skills`, `k6s2-act4-hell-chaos-shrines`).

### 3.2 Complete 13-Cluster Root-Cause & Fix Ledger

Every cluster below was diagnosed via 1.13c `D2Game.dll` / `D2Common.dll` disassembly, documented in `kb/`, swept across sibling call sites/classes, pinned by a dedicated regression test (`tests/oracle/k7/g{1..6}-kernel-parity-fixes.test.ts`), and validated against all existing manual and bot recordings (`rerecord-play-recordings.ts` + `--bot`) with zero regressions.

| # | Group (Issue) | Type | Cluster Key / Symptom | Earliest Frame | Authoritative 1.13c DLL VA(s) | `kb/` Disassembly Doc | Verified `main` Fix Commit(s) | Cells / Scenarios Resolved |
|---|---|---|---|---|---|---|---|---|
| **1** | G1 (`#2060`) | `S2C/state` | `s2c:0x4C:extra-ts:0x6FCAD210` — Paladin skill param slot mismatch (`SKILLS_SrvDo062`/`063` wrote wrong param offset) | F734 | `D2Game:0x6FC6DC9F`, `0x6FC6DEE3` -> `D2Common.#10748` (`SKILLS_SetParam3` `+0x20`) | `kb/skills/d2game-srvdo62-63-skill-param3-113c.md` | `a241dd39` | `g1-blood-moor-paladin` |
| **2** | G1 (`#2060`) | `blocked` *(+S2C)* | `s2c:0x65:missing-ts:0x6FCD2760` + `S2C 0x50` Den count / A1Q1 clear blocked (`NOEXP` skipped arena kill score; `pMonReg[lvlId]->dwKills` un-incremented) | F1435 | `D2Game:0x6FCFEF81..0x6FCFEF8A`, `0x6FC962AC..0x6FC962EE` | `kb/combat/d2game-sunitdmg-kill-arena-monreg-113c.md` | `1c625275` | `g1-a1q1-den-of-evil` |
| **3** | G1 (`#2060`) | `S2C/state` | `s2c:0x6D:opcode-mismatch:0x6FCABFC0` — Fallen Shaman death promoted minion to leader when `BossXfer == 0` instead of dissolving leader refs | F2821 | `D2Game:0x6FC9539C..0x6FC953B8`, `0x6FC41460`, `0x6FC41040` | `kb/monsters/d2game-pack-leader-death-flags-6fc953a0-113c.md` | `1c625275` | `g1-a1q1-den-of-evil` |
| **4** | G1 (`#2060`) | `S2C/state` | `s2c:0x53`/`0x47`/`0x48` missing @ F2177/F4353 + `s2c:0x5D:missing-ts:0x6FC54AA0` @ F4860 (full-DRLG env/daylight & 20-frame `pQuestCtrl` timers + SP Frame-1/2 logon tick) | F2177, F4860 | `D2Game:0x6FC4E050` (`0x6FC4E0C4`, `0x6FC4E0C9`, `0x6FC4E0EE..0x6FC4E101`, `0x6FCBD610`) | `kb/engine/d2game-update-progress-env-quest-timers-113c.md` | `1c625275`, `b0104f2d` | `g1-a1q1-den-of-evil` *(+ all 19 Act 1–5 quest timers)* |
| **5** | G1 (`#2060`) | `S2C/state` | `C2S 0x20` TP scroll item GUID mismatch (`tsc=5, isc=6, sst=7`) due to JM list reordering on `.d2s` deserialization | F4630 | `D2Game:0x6FC74810` (`ITEMS_DeserializeAndPlaceItemListFromJMStream`) | `kb/save/d2game-items-jm-deserialize-6fc74810-113c.md` | `b0104f2d` | `g1-a1q1-den-of-evil` *(+ `nec-curse` authentic JM order)* |
| **6** | G1 (`#2060`) | `S2C/state` | `s2c:0x82:payload-mismatch:0x6FCAD040` — uninitialized stack bytes after NUL in `szName[16]` from `Storm.#501 SStrCopy` | F4632, F4638 | `D2Game:0x6FCAD040` (`sub esp, 0x20` + `Storm.#501 SStrCopy`) | `kb/network/d2game-s2c-82-portal-owner-padding-6fcad040-113c.md` | `8f880726` | `g1-a1q1-den-of-evil` *(+ all TP casts)* |
| **7** | G2 (`#2061`) | `S2C/state` | `s2c:0xA9:extra-ts:0x6FC9A5E0` — premature cold/freeze/poison state removal under Cold Mastery (unscaled lengths & missing `0x6FCFBD90` freeze expiry) | F690, F2402 | `D2Game:0x6FCFC0B0` (`0x6FD22AB0` Rows 5–7), `0x6FCFDAC0`, `0x6FCFBD90` | `kb/combat/d2game-cold-freeze-duration-113c.md` | `9f67b805` | `g2-cave-l1-l2`, `g2-crypt-and-mausoleum` |
| **8** | G2 (`#2061`) | `S2C/state` | `s2c:0x27:missing-ts:0x6FC54B80` — unpopulated `0x6FDF0080` Hireling subtype LUT at boot + `S2C 0x27` uninitialized MSVC stack padding | F1527 | `D2Common:0x6FDA971D`, `0x6FDA32C0`; `D2Game:0x6FC68CC9`, `0x6FC54BA2`; `D2Client:0x6FB5D680` | `kb/tables/d2common-hireling-subtype-lut-6fda971d-113c.md`, `kb/network/d2game-s2c-27-npc-info-padding-113c.md` | `36f07a0d`, `3f810250` | `g2-a1q2-blood-raven` |
| **9** | G3 (`#2062`) | `blocked` | Foul Crow Nest `STATE_DEATH_DELAY = 0x5C` remained un-killed (`0x6FD02240` deferred kill hook missing across callers; `0x6FCFCF20`/`0x6FCFEEE0` null-killer guard) | N/A *(blocked)* | `D2Game:0x6FD02240` (`MONSTER_RefreshAiEvent113c`), `0x6FCFEEE0` (`0x6FCFEFAF..0x6FCFF05E`) | `kb/combat/d2game-death-delay-state-5c-6fd02240-113c.md` | `9868ee9d`, `5ce94ded` | `g3-stony-field`, `g3-dark-wood`, `g3-a1q3-search-for-cain` |
| **10** | G4 (`#2063`) | `blocked` | `SparseMemory113c: read of unloaded byte 0x4000f0` — hardcoded low-memory scratch in `MonUMod #30` Aura Enchanted (+ sibling sweep in Telekinesis) | F260, F1117 | `D2Game:0x6FC44CD0` (`MONSTER_AssignAuraEnchantedSkill`), `0x6FC631C0` (`SKILLS_SrvDo_Telekinesis`) | `kb/monsters/d2game-monumod-aura-enchanted-6fc44cd0-113c.md` | `4b159d78` | `g4-hole-l1-l2`, `g4-a1q4-forgotten-tower` |
| **11** | G4 (`#2063`) | `S2C/state` | `s2c:0x69:extra-ts:0x6FCAC100` — spurious `WALK->NEUTRAL` collision footprint restamp outside `MONSTER_StartMode` | F349 | `D2Game:0x6FC96BF0` (`MONSTER_EndToAiOrNeutral`), `0x6FC95E10` (`MONSTER_StartMode`) | `kb/monsters/d2game-monster-footprint-mode-transition-6fc96bf0-113c.md` | `4b159d78` | `g4-hole-l1-l2` |
| **12** | G5 (`#2064`) | `S2C/state` | `s2c:0xA9:extra-ts:0x6FC9A5E0` — `STATE_AMPLIFYDAMAGE (0x09)` expired at `200` vs `350` frames under `MonUMod #7` Cursed (`skillLvl` omitted) | F853, F1653 | `D2Game:0x6FC44250` (`MONUMOD_OnHitApplyCursedAmplifyDamage`) -> `0x6FCC06F0` -> `0x6FC44030` | `kb/monsters/d2game-monumod-cursed-amplify-damage-6fc44250-113c.md` | `7dea89ba` | `g5-a1q5-tools-of-the-trade`, `g5-jail-l1-l2-l3` |
| **13** | G6 (`#2065`) | `S2C/state` | `s2c:0x5A:missing-ts:0x6FCEC370` + `state:t0:mode` + `S2C 0x65` (`6501000000ffff`) — `UNIT_PLAYER` death bypassed `0x6FC98430`->`0x6FC99E40` & F2 snapshot `pArenaCtrl` null | F2064 *(L4 lethal)*, F1017/F1177 *(K6)* | `D2Game:0x6FCFCF20` (`0x6FCFD1CE..0x6FCFD3A3`) -> `0x6FC98430` -> `0x6FC99E40` -> `0x6FCD2940` -> `0x6FCD2D90` -> `0x6FCD2760` | `kb/combat/d2game-sunitdmg-player-death-6fcfd346-113c.md` | `2389f54b`, `b27f1c4c` | `g6-a1q6-andariel-and-act2` *(lethal stress)*, `k6s3-druid-full-30-skills`, `k6s2-act4-hell-chaos-shrines` |

*Totals*: **`13` clusters** (`10` pure S2C/state + `3` blocked [1 quest-clear blocked with S2C `0x65`/`0x50`, 1 combat-progression blocked, 1 runtime-exception blocked]) resolved by **`13` fix commits** (`11` kernel/bridge fixes in `src/d2kern-113c/` & `src/server/net/d2gs-kernel-bridge-113c.ts`, plus `2` `kb/`-disassembly-proven uninitialized stack-padding normalizers in `tools/oracle/import-play-recording.ts`), backed by **`14` Stage 3 `kb/` docs** (`12` newly authored + `2` expanded, plus `1` `#2054` `kb/` doc = **`15` total `kb/` docs** in Milestone `#38`).

### 3.3 Comparison-Rule Integrity Audit (`R4`)

Zero ungrounded comparison-rule relaxations were introduced during K7. `ORACLE_INVISIBLE_S2C_OPCODES` was never widened. The only two packet-comparison normalizations added to `tools/oracle/import-play-recording.ts` mask **non-deterministic x86 stack garbage** inside real 1.13c `D2Game.dll` packet buffers, each backed by exact disassembly in `kb/network/`:
1. **`S2C 0x82` (`8f880726`)**: `D2Game:0x6FCAD040` reserves a 32-byte stack buffer (`sub esp, 0x20`) and copies the owner name via `Storm.#501 SStrCopy` without zeroing bytes past the NUL terminator (`kb/network/d2game-s2c-82-portal-owner-padding-6fcad040-113c.md`). Bytes after the first `0x00` inside `szName[16]` are ignored by `D2Client.dll` and normalized to `0x00`.
2. **`S2C 0x27` (`3f810250`)**: `D2Game:0x6FC54BA2` writes a 40-byte stack packet whose unused trailing bytes after the active fields contain uninitialized MSVC 6.0 stack memory unread by `D2Client:0x6FB5D680` (`kb/network/d2game-s2c-27-npc-info-padding-113c.md`).

### 3.4 Empirical Throughput & Pipeline Cost Accounting (`#2052`, `#2054`)

- **Per-Cell Real-DLL Cost (`docs/oracle/k7-throughput-benchmark.md`)**: Fixed `~4,613 ms` per cell (`4,202.9 ms` ephemeral `WINEPREFIX` clone/teardown + `409.7 ms` `d2host-113c.exe` init) + `0.187 ms / frame` simulation (`5,336.5 fps`). At the actual Act 1 bot average of `1,687.2` F3+ frames/cell (`1,689.2` total frames), serial Wine takes `~4.93 s / cell`, amortized to **`~1.35 s / cell` at `N = 4` (`DEFAULT_CONCURRENCY`)** and **`~0.83 s / cell` at `N = 8`**.
- **Full 28-Cell Act 1 Corpus Compute**:
  - Full 28-cell Wine sweep: **`~38 s`** at `N = 4` (**`~23 s`** at `N = 8`), `0` Wine crashes/retries, `100%` raw SHA-256 byte-identity across concurrency levels.
  - Full 28-cell TS kernel replay (`replayPlayRecording113c` @ `1.16 ms/frame` benchmark rate): **`~55 s`** serial (~`79 s` for all `41` manual + bot recordings).
  - Fixture disk footprint for 28 bot cells: **`3.01 MiB`** gzipped `.dll-trace.ndjson.gz` (`~110 KiB / cell`, `~67 B / frame`) + **`5.18 MiB`** `.d2play.json`.
- **Prerequisite Save Pipeline (`docs/oracle/k7-prereq-saves-eval.md`)**: `7` pinned `.d2s` saves (`tests/fixtures/oracle/saves/k7/*.d2s`) sufficed for all 28 cells (plus existing `paladin-l40-auras.d2s` for `g1-blood-moor-paladin`). Mandatory `author-save.py` write-back normalized `D2Common:0x6FD7D140` session quest bits cleanly with zero F3+ divergence.

---

## 4. Unfinished / Excluded Cells & Documented Exceptions

- **Unfinished Act 1 Normal Catalog Cells**: **`0 / 28`** (every cell in `tools/oracle/act1-normal-catalog.json` reached `zero-divergence` on both S2C packets and unit state).
- **Q2 Documented Exceptions**: **`0`** (`exceptionReason` is unused across all `41` manifest entries).
- **Intentional `#2051` Scope Exclusions** (by design, not pilot gaps):
  1. **`L39` Moo Moo Farm (Secret Cow Level)**: `1` level, `1` monster class (`391:hellbovine`, AI `Skeleton` already verified in Act 1; `The Cow King` SuperUnique). Deferred to post-pilot expansion (§5).
  2. **Nightmare & Hell Difficulties**: Including `Levels.txt` `nmon1..10` guest-monster pools (notably Act 5 Nightmare/Hell guest monsters) and Hell-only Pandemonium Event levels (`L133..L136`).
  3. **Multiplayer, Party, Trade & PvP**: Single-player (`difficulty = 0`, 1 client) only.
  4. **Additional Skill Trees Beyond Retained Manual Builds**: Assassin (`0 / 30`) and Druid (`0 / 30`) remain covered by K6 F2-snapshot scenarios (`k6s3-assassin-full-30-skills`, `k6s3-druid-full-30-skills`) rather than K7 live-DRLG bot recordings; classic 5-class builds (`107 / 150` selected, `87 / 150` cast) were retained from the 13 manual recordings plus Sorceress/Paladin bot cells.

---

## 5. Data-Driven Acts 2–5 Normal Effort Estimate & Next Milestone Proposal

### 5.1 Authoritative 1.13c MPQ Ground-Truth Inventory (All `136 / 136` Levels)

Extracted directly from `samples/d2/` (`Levels.txt`, `MonStats.txt`, `MonPreset.txt`, `SuperUniques.txt`) using the exact `#2056` Normal-difficulty contract (`mon1..10 ∪ umon1..10`, `npc !== 1`):

| Scope / Act | Level IDs | Levels (Combat) | WPs | Excl. Multi-Seed Levels (`pool > numMon`) | `Levels.txt` Monsters (Normal) | Extra Preset / Scripted Bosses | Net-New `Levels.txt` vs Act 1 (Cumul.) | Distinct MonAIs (Net-New Cumul.) | Quests (~Milestones) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Act 1 Normal** *(K7 Done)* | `L1..L38` | **38** (36) | 9 | 7 | **56** | **5** *(Andariel, Blood Raven, Bone Ash, Griswold, Smith)* | — (56) | 23 (**23**) | **6** (19) |
| **`L39` Cow Level** *(Optional)* | `L39` | **1** (1) | 0 | 0 | **1** *(hellbovine)* | **0** *(Cow King = 391)* | +1 (+1) | 1 (**0**) | **0** *(Cube portal)* |
| **Act 2 Normal** | `L40..L74` | **35** (33) | 9 | 9 | **58** | **4** *(Duriel, Radament, Summoner, Coldworm)* | +58 (+58)* | 27 (**+17**) | **6** (~21) |
| **Act 3 Normal** | `L75..L102` | **28** (27) | 9 | 6 | **57** | **4** *(Mephisto, Council 1–3)* | +57 (+56)* | 31 (**+10**) | **6** (~21) |
| **Act 4 Normal** | `L103..L108` | **6** (5) | 3 | 4 | **21** | **3** *(Diablo, Izual, Hephasto)* | +21 (+21) | 16 (**+9**) | **3** (~10) |
| **Act 5 Normal** *(Std)* | `L109..L132` | **24** (21) | 9 | 10 | **52** | **7** *(3 preset + 4 scripted)*† | +52 (+52) | 23 (**+19**) | **6** (~22) |
| **Acts 2–5 Normal Subtotal** | `L40..L132` | **93** (86) | **30** | **29** | **188** *(187 unique)* | **18** | **+187** *(+188 w/ Cow)* | **+55** *(78 total)* | **21** (~74) |
| **Act 5 Pandemonium** *(Hell-Only)* | `L133..L136` | **4** (3) | 0 | 3 | **13** *(Uber-only)* | *(Uber bosses)* | *Excluded (Hell-only)* | *(0 new AIs)* | *Hell Event* |
| **Global 1.13c Total** | `L1..L136` | **136** (126) | **39** | **39** | **256** *(Normal excl. L39)* | — | — | **78** *(Normal A1–A5)* | **27** (~93) |

*Ground-Truth MPQ Notes*:
- **\*Exact Cross-Act Overlaps**: Act 2 has `0` overlap with Act 1's `56` `Levels.txt` classes and exactly `1` overlap (`276:skmage_pois3`, Bone Ash) with Act 1's `5` preset bosses (`61` net-new hostile classes vs Act 1's `61`). Act 3 has `0` overlap with Act 1 and exactly `1` overlap (`mummy4`) with Act 2 (`56` net-new cumulative `Levels.txt` classes). Acts 4 and 5 Normal have `0` overlap with Acts 1–3.
- **†Act 5 Standard Normal (`L109..L132`) vs Hell-Only Pandemonium (`L133..L136`)**: Separating `L109..L132` (`24` Normal-accessible levels, `52` `Levels.txt` monsters) from `L133..L136` (`4` Hell-only Pandemonium Event levels: Matron's Den, Forgotten Sands, Furnace of Pain, Uber Tristram; `13` exclusive Uber monster rows `712..724`) avoids counting unreachable Hell levels in Normal milestones. Note also why `docs/oracle/coverage.md` §5 listed `174` Act 5 monster classes: that legacy count unioned `nmon1..10`, which adds Nightmare/Hell guest monsters from Acts 1–4. In Act 5 Normal `L109..L132`, `540..542` (`ancientbarb1..3`) are already inside `L120`'s `Levels.txt` pool; the `7` extra boss/scripted classes are `3` `MonPreset.txt` classes (`443:siegebeast3` Thresh Socket, `494:imp3` Dac Farren, `544:baalcrab` Baal) + `4` scripted quest/Throne classes (`526:nihlathakboss`, `543:baalthrone`, `562:baaltentacle1`, `571:baalminion1` [plus wave minions]).
- **Act 5 `L110` `NumMon = 2` Pressure**: Every Act 2–4 combat level uses `NumMon = 3`, whereas `L110` (Bloody Foothills) sets `NumMon = 2` across a `7`-class pool (`6` exclusive classes), requiring `4` seeds (`1` primary + `3` alt-seed cells) by itself. Similarly, Act 4's `L104..L107` pack `7..8` classes per level under `NumMon = 3`, driving `~8` alt-seed cells across just `4` levels.

### 5.2 Kernel Porting Readiness Baseline for Acts 2–5

Acts 2–5 start from a dramatically stronger foundation than an unported engine:
- **100% Manifest Functions Already Ported & `diff-verified`**: `tools/oracle/callgraph/manifest-113c.json` reports **`4,810 / 4,810` `diff-verified`**, including Act-specific quest/event functions (`ACT2: 183`, `ACT3: 162`, `ACT4: 86`, `ACT5: 185`) and **`159` registered MonAI think handlers** in `K2_ALL_MONSTER_AI_THINK_HANDLERS_113C`.
- **K6 F2-Snapshot Coverage Already Exercised Acts 2–5**: `audit-dll-coverage.py` confirms existing K6 scenarios (`k6s3-act2-bosses-staff-duriel`, `k6s3-act3-council-mephisto-quests`, `k6s3-act4-izual-hellforge-diablo`, `k6s3-act5-shenk-anya-ancients-baal`) already cover `70.6%` (`242/343`) of `MonAI`, `83.9%` (`282/336`) of `Combat/SUnitDmg`, `70.0%` (`217/310`) of `Items/Cube/Trade`, `64.0%` (`217/339`) of `DRLG/Room/SUnit`, and `53.8%` (`477/887`) of `Quests`.
- **Implication for Effort Estimation**: Acts 2–5 will **NOT** repeat Act 1 G1's `2.00` clusters/cell shared-engine burst (already fixed in K7). Remaining defects will concentrate in live-DRLG multi-level traversal, Act-specific quest state machines, Horadric Cube transmutation (`C2S 0x4F`), and the **`55` net-new MonAIs** running unscripted multi-room combat.

### 5.3 Per-Act Effort, Cluster & Compute Projection

Anchored on empirical Act 1 pilot rates:
- **Cell Sizing Formula**: `~0.55–0.65` base traversal/quest cells per level (accounting for multi-floor dungeons, 7 Tal Rasha Tombs, 6 Kurast Temples, 3 Act 5 Red Portal caves) + `~1.1–2.0` alt-seed cells per exclusive multi-seed level (`pool / numMon`).
- **Cluster Model**: Steady-state G2–G6 base rate (`0.28` clusters/cell) adjusted upward for net-new MonAIs (`17 / 10 / 9 / 19`) and bespoke quest/DRLG mechanics, reported as **Low / Expected / High**.
- **Wine Replay Compute**: `1.35 s / cell` amortized at `N = 4` (`0.83 s / cell` at `N = 8`) for `1` full sweep; `~4–5×` cumulative sweeps per Act during iterative fix loops.

| Target Scope | Levels (WPs) | Est. Bot Cells (Range) | Prereq `.d2s` Saves | Est. Kernel Clusters (Low / Exp / High) | 1 Full Wine Sweep (`N=4` / `N=8`) | Key New Bot & Kernel Mechanics / Risk Hotspots | Est. Effort (Groups / Eng-Days) |
|---|---:|---:|---:|---|---:|---|---|
| **Act 2 Normal** (`L40..L74`) | 35 (9) | **34** (32–36) | 8–9 | **8 / 12 / 18** | `~46 s` / `~28 s` | Horadric Cube transmute (`C2S 0x4F`), 7 Tal Rasha Tombs (`L66..L72`) + true-tomb Orifice -> `L73` Duriel's Lair, narrow 1-tile Maggot Lair + `SandMaggotQueen` eggs, Tainted Sun eclipse timer, Arcane Sanctuary teleport pads, Jerhyn -> Meshif Act 3 sail (`L75`). | 5 groups / **1.5–2.5 d** |
| **Act 3 Normal** (`L75..L102`) | 28 (9) | **28** (26–30) | 7–8 | **7 / 11 / 16** | `~38 s` / `~23 s` | Procedural Jungle river/bridge branching (`L76..L78`), Jade Figurine drop -> Alkor `+20` life, Gidbinn Brazier spawn, 4-part Khalim's Will Cube transmute + melee-smash Compelling Orb -> Durance L1 stairs, 6 Kurast temples (`L94..L99`), High Council Hydras, Durance L3 moat bridge + Mephisto -> red portal to `L103`. | 4–5 groups / **1.5–2.0 d** |
| **Act 4 Normal** (`L103..L108`) | 6 (3) | **13** (11–14) | 3–4 | **5 / 8 / 12** | `~18 s` / `~11 s` | High `pool/numMon` alt-seed sweep (`L104..L107`), Izual + Tyrael `+2` skills, Hephasto + Hellforge Hammer equip & Soulstone smash burst, 5 Chaos Sanctuary seals + 3 Seal Bosses + monster-wipe -> Diablo earthquake/spawn/kill -> Tyrael red portal to `L109`, `OblivionKnight` curses & `VileMother` spawners. | 2 groups / **0.8–1.2 d** |
| **Act 5 Normal** (`L109..L132`) | 24 (9) | **33** (30–36) | 8–9 | **11 / 16 / 24** | `~45 s` / `~27 s` | Shenk catapult/meteor shower + Larzuk socket (`C2S 0x38`), Frigid Highlands 3 captive-barbarian prison doors, Frozen Anya thaw + red portal (`L121`), Pindleskin + Nihlathak Corpse Explosion + personalization, `L120` Arreat Summit Altar + 3 Ancients (no-TP reset), `L131` Throne 5 sequential Baal waves -> `L132` Baal clone/tentacles + Tyrael Normal completion, destructible barricades/towers, `L110` `numMon=2` (4 seeds). | 5–6 groups / **2.5–3.5 d** |
| **`L39` Cow Level** *(Add-on)* | 1 (0) | **1** (1) | 1 | **0 / 1 / 1** | `~5 s` / `~5 s` | Wirt's Leg (`leg `) + Tome of TP (`tbk `) Horadric Cube transmute in Rogue Encampment (requires Normal-complete save), red portal to `L39`, `hellbovine` + The Cow King. | 1 cell / **0.2 d** |
| **Total Acts 2–5 + Cow** | **94** (30) | **109** (100–117) | **27–31** | **31 / 48 / 71** | **`~2.5 min`** / **`~1.5 min`** | **Reaches `132 / 136` (`97.06%`) global levels** (`100%` of Normal-accessible levels), **`27 / 27` (`100%`) global quests**, **`78` verified MonAIs**. | **16–19 groups / ~6.5–9.5 d** |

### 5.4 Scaling & Tooling Prerequisites Before Full 150-Cell Corpus

At full Normal completion (`13` manual + `28` Act 1 + `~109` Acts 2–5/Cow = **`~150` recordings**, **`~255,000` F3+ frames**, **`~15 MiB`** gzipped traces):
1. **Wine Compute Is Not the Bottleneck — TS Vitest & Bot Authoring Are**: Even at `109` new cells, a full Wine sweep takes just `~1.5–2.5 min` (`~15–20 min` cumulative across all iterative fix cycles). However, serial Vitest TS replay of `150` recordings would take `~4.8 min` (`~295 s` @ `1.16 ms/frame`). Shard `play-recordings-113c.test.ts` per Act/group across Vitest workers (or introduce a fast-smoke vs full-Act matrix) before passing `~75` bot recordings.
2. **Persistent Per-Worker `ORACLE_PREFIX` Pooling** *(optional K8 optimization)*: Pooling one persistent `WINEPREFIX` per worker slot (wiping only `C:\oracle` and `C:\D2\Save` between jobs, as noted in `docs/oracle/k7-throughput-benchmark.md` §5) cuts Wine per-cell overhead from `~4.9 s` to `~1.2 s` (~`4×` faster re-record cycles).
3. **Reusable Bot Primitives Needed for K8**: Extend `tools/oracle/bot/` with 4 clean C2S-only primitives before Act 2/3 cells begin:
   - `transmuteInCube(itemCodes)` (`C2S 0x19` -> `0x2A` into Cube -> `C2S 0x4F` Cube transmute -> retrieve result) — reused across Act 2 (Horadric Staff), Act 3 (Khalim's Will), and `L39` Cow Level.
   - `equipAndAttackObject(itemCode, objectClassId)` — reused for Act 3 Compelling Orb (`Khalim's Will`) and Act 4 Hellforge (`Hellforge Hammer`).
   - `useArcaneOrRedPortal(portalPred)` & `stepMultiWaveTrigger(waves)` — reused across Act 2 Arcane Sanctuary, Act 4 Chaos Seals, and Act 5 Throne 5-wave Baal gauntlet.
   - Generalized `extract-act-catalog-data.ts` & multi-Act `report-parity-metrics.ts` (`--act 1..5`) so Acts 2–5 share the exact `#2056`/`#2059` strict-evidence schema and `coverage.md` auto-updater.

### 5.5 Recommended Next Milestone Proposal (`[K8]` Phased Delivery)

Split Acts 2–5 Normal into **two clean, independently shippable milestones** rather than one monolithic milestone, preserving K7's continuous-merge and zero-regression discipline:

1. **Milestone `[K8a]` — Acts 2 & 3 Normal Real-DLL Parity (`~3.0–4.5` eng-days)**:
   - **Scope**: `63` levels (`L40..L102`), `12` full quest chains (`~42` milestones), `114` net-new `Levels.txt` monsters + `8` preset bosses (`27` net-new MonAIs), `~62` bot cells, `~16` prereq `.d2s` saves.
   - **Proposed Issues**:
     - `K8a-1`: Generalized multi-Act MPQ extractor, `report-parity-metrics.ts` Acts 1–5 support, Vitest per-Act test sharding, and bot Cube/Equip/Portal primitives (`transmuteInCube`, `equipAndAttackObject`).
     - `K8a-2`: Act 2 & Act 3 prerequisite `.d2s` save set (verified via `author-save.py` write-back + F3+ DLL check) + Act 2–3 Normal content catalogs.
     - `K8a-3`..`K8a-7`: Act 2 Groups (`A2G1` Sewers/Radament & Dry Hills; `A2G2` Halls of the Dead/Cube & Far Oasis/Maggot Lair; `A2G3` Lost City/Claw Viper Temple & Ancient Tunnels; `A2G4` Harem/Palace/Arcane Sanctuary/Summoner; `A2G5` Canyon, 7 Tal Rasha Tombs, Orifice/Duriel -> Meshif Act 3).
     - `K8a-8`..`K8a-11`: Act 3 Groups (`A3G1` Spider Forest/Great Marsh/Spider Cavern & Q1/Q2; `A3G2` Flayer Jungle/Swampy Pit/Flayer Dungeon; `A3G3` Lower/Bazaar/Upper Kurast, Sewers & 6 Temples/Q4; `A3G4` Travincal Council, Khalim's Will/Orb, Durance L1–3 & Mephisto -> Act 4).
   - **Exit Gate**: `101 / 136` global levels (`100%` Acts 1–3 Normal), `18 / 27` quests, `0` regressions on all `41` K7 recordings, `>= 73.10%` Tier 3 floor.

2. **Milestone `[K8b]` — Acts 4 & 5 Normal + `L39` Cow Level Real-DLL Parity (`~3.5–5.0` eng-days)**:
   - **Scope**: `31` levels (`L103..L132` + `L39` Cow Level), `9` full quest chains (`~32` milestones) + Cow Level portal, `74` net-new `Levels.txt` monsters + `10` preset/scripted bosses (`28` net-new MonAIs), `~47` bot cells, `~12` prereq `.d2s` saves.
   - **Proposed Issues**:
     - `K8b-1`: Act 4, Act 5 Normal (`L109..L132`), and `L39` Cow Level catalogs + prereq `.d2s` saves + multi-wave/barricade bot primitives.
     - `K8b-2`..`K8b-3`: Act 4 Groups (`A4G1` Outer Steppes/Plains/City/Izual + alt seeds; `A4G2` River of Flame/Hephasto/Hellforge + Chaos Sanctuary 5-Seals/Diablo -> Act 5).
     - `K8b-4`..`K8b-8`: Act 5 Groups (`A5G1` Bloody Foothills/Shenk/Larzuk + `numMon=2` seeds; `A5G2` Frigid/Arreat/3 Hell Portals + Q2 Captives; `A5G3` Crystalline/Frozen River/Glacial/Drifter + Q3 Anya; `A5G4` Nihlathak's Temple/Halls/Pindleskin/Nihlathak + Q4; `A5G5` Arreat Summit Ancients, WSK L1–3, Throne 5 Waves & Baal -> Normal Complete) + `K8b-9` `L39` Cow Level & Normal-difficulty closeout summary.
   - **Exit Gate**: **`132 / 136` (`97.06%`) global levels (`100%` of Normal-accessible Diablo II LoD)**, **`27 / 27` (`100%`) global quests**, `0` regressions across all `~150` manual + bot recordings, `>= 73.10%` Tier 3 floor. *(Defer Nightmare/Hell `nmon` guest pools, `L133..L136` Hell Pandemonium Event, and Druid/Assassin full-play recordings to a dedicated `[K9]` Hell & LoD-Class Expansion milestone.)*

---

## Appendix A: Complete 28-Cell Bot Recording Audit Table

All values below are extracted directly from `tests/fixtures/oracle/play/bot-recordings/manifest.json`, `tools/oracle/act1-normal-catalog.json`, and the committed F3+ `*.dll-trace.ndjson.gz` real-DLL traces at `main` @ `b27f1c4c`.

| # | Group | Cell ID | Seed | Prereq Save | F3+ Frames (Matched) | C2S Inputs | Trace `.gz` | Outcome | F3+ Levels Observed (`t0[7]`) | Non-NPC Hostiles (`t1[1]`) |
|---:|---|---|---:|---|---:|---:|---:|---|---|---:|
| 1 | G1 | `g1-town-and-blood-moor` | `12345` | `k7-a1-fresh.d2s` | `1,051 / 1,051` | 214 | 29.6 KiB | `zero-divergence` | `L1, L2` | 3 |
| 2 | G1 | `g1-blood-moor-paladin` | `12345` | `paladin-l40-auras.d2s` | `1,255 / 1,255` | 257 | 38.2 KiB | `zero-divergence` | `L1, L2` | 3 |
| 3 | G1 | `g1-a1q1-den-of-evil` | `12345` | `k7-a1-fresh.d2s` | `4,869 / 4,869` | 947 | 221.6 KiB | `zero-divergence` | `L1, L2, L8` | 6 |
| 4 | G2 | `g2-cold-plains` | `12345` | `k7-a1-wp-coldplains.d2s` | `360 / 360` | 79 | 16.4 KiB | `zero-divergence` | `L1, L3` | 5 |
| 5 | G2 | `g2-cold-plains-alt-seed` | `23457` | `k7-a1-wp-coldplains.d2s` | `503 / 503` | 106 | 30.8 KiB | `zero-divergence` | `L1, L3` | 6 |
| 6 | G2 | `g2-cave-l1-l2` | `12345` | `k7-a1-wp-coldplains.d2s` | `2,589 / 2,589` | 533 | 213.7 KiB | `zero-divergence` | `L1, L3, L9, L13` | 7 |
| 7 | G2 | `g2-a1q2-blood-raven` | `12345` | `k7-a1-wp-coldplains.d2s` | `1,530 / 1,530` | 316 | 58.2 KiB | `zero-divergence` | `L1, L3, L17` | 9 |
| 8 | G2 | `g2-crypt-and-mausoleum` | `12345` | `k7-a1-wp-coldplains.d2s` | `2,009 / 2,009` | 416 | 85.7 KiB | `zero-divergence` | `L1, L3, L17, L18, L19` | 7 |
| 9 | G3 | `g3-stony-field` | `12345` | `k7-a1-wp-stony-darkwood.d2s` | `763 / 763` | 156 | 32.2 KiB | `zero-divergence` | `L1, L4` | 8 |
| 10 | G3 | `g3-stony-field-alt-seed` | `34567` | `k7-a1-wp-stony-darkwood.d2s` | `687 / 687` | 143 | 62.8 KiB | `zero-divergence` | `L1, L4` | 8 |
| 11 | G3 | `g3-underground-passage-l1-l2` | `12345` | `k7-a1-wp-stony-darkwood.d2s` | `2,506 / 2,506` | 515 | 150.9 KiB | `zero-divergence` | `L1, L4, L10, L14` | 11 |
| 12 | G3 | `g3-dark-wood` | `12345` | `k7-a1-wp-stony-darkwood.d2s` | `369 / 369` | 81 | 17.1 KiB | `zero-divergence` | `L1, L5` | 2 |
| 13 | G3 | `g3-dark-wood-alt-seed` | `45684` | `k7-a1-wp-stony-darkwood.d2s` | `609 / 609` | 131 | 35.2 KiB | `zero-divergence` | `L1, L5` | 6 |
| 14 | G3 | `g3-a1q3-search-for-cain` | `12345` | `k7-a1-wp-stony-darkwood.d2s` | `2,898 / 2,898` | 556 | 245.6 KiB | `zero-divergence` | `L1, L4, L5, L38` | 13 |
| 15 | G4 | `g4-black-marsh` | `12345` | `k7-a1-wp-blackmarsh.d2s` | `808 / 808` | 164 | 68.1 KiB | `zero-divergence` | `L1, L6` | 5 |
| 16 | G4 | `g4-black-marsh-alt-seed-1` | `56789` | `k7-a1-wp-blackmarsh.d2s` | `687 / 687` | 145 | 38.0 KiB | `zero-divergence` | `L1, L6` | 5 |
| 17 | G4 | `g4-black-marsh-alt-seed-2` | `67894` | `k7-a1-wp-blackmarsh.d2s` | `772 / 772` | 156 | 62.8 KiB | `zero-divergence` | `L1, L6` | 7 |
| 18 | G4 | `g4-hole-l1-l2` | `12345` | `k7-a1-wp-blackmarsh.d2s` | `2,461 / 2,461` | 495 | 209.4 KiB | `zero-divergence` | `L1, L6, L11, L15` | 7 |
| 19 | G4 | `g4-a1q4-forgotten-tower` | `12345` | `k7-a1-wp-blackmarsh.d2s` | `3,010 / 3,010` | 507 | 240.3 KiB | `zero-divergence` | `L1, L6, L20–L25` | 8 |
| 20 | G5 | `g5-tamoe-highland` | `12345` | `k7-a1-wp-outercloister-jail.d2s` | `1,769 / 1,769` | 368 | 93.0 KiB | `zero-divergence` | `L1, L7, L26, L27` | 8 |
| 21 | G5 | `g5-tamoe-highland-alt-seed` | `78901` | `k7-a1-wp-outercloister-jail.d2s` | `1,411 / 1,411` | 296 | 90.6 KiB | `zero-divergence` | `L1, L7, L26, L27` | 11 |
| 22 | G5 | `g5-pit-l1-l2` | `12346` | `k7-a1-wp-outercloister-jail.d2s` | `2,936 / 2,936` | 602 | 290.9 KiB | `zero-divergence` | `L1, L7, L12, L16, L26, L27` | 12 |
| 23 | G5 | `g5-monastery-and-outer-cloister` | `12345` | `k7-a1-wp-outercloister-jail.d2s` | `1,477 / 1,477` | 306 | 75.4 KiB | `zero-divergence` | `L1, L26, L27` | 6 |
| 24 | G5 | `g5-monastery-and-outer-cloister-alt-seed` | `89012` | `k7-a1-wp-outercloister-jail.d2s` | `1,111 / 1,111` | 234 | 96.0 KiB | `zero-divergence` | `L1, L7, L26, L27` | 8 |
| 25 | G5 | `g5-a1q5-tools-of-the-trade` | `12345` | `k7-a1-wp-outercloister-jail.d2s` | `1,965 / 1,965` | 401 | 120.8 KiB | `zero-divergence` | `L1, L27, L28` | 8 |
| 26 | G5 | `g5-jail-l1-l2-l3` | `12354` | `k7-a1-wp-outercloister-jail.d2s` | `2,225 / 2,225` | 465 | 163.3 KiB | `zero-divergence` | `L1, L29, L30, L31` | 7 |
| 27 | G6 | `g6-inner-cloister-cathedral-cata1` | `12355` | `k7-a1-wp-innercloister-cata2.d2s` | `2,158 / 2,158` | 446 | 147.7 KiB | `zero-divergence` | `L1, L32, L33, L34` | 10 |
| 28 | G6 | `g6-a1q6-andariel-and-act2` | `12345` | `k7-a1-wp-innercloister-cata2.d2s` | `2,453 / 2,453` | 422 | 151.2 KiB | `zero-divergence` | `L1, L35, L36, L37, L40` | 9 |
| **Sum** | **G1–G6** | **28 cells** | — | **8 saves** *(7 K7 + 1 Pal)* | **`47,241 / 47,241`** | **9,457** | **3.01 MiB** | **`28 / 28` zero-div** | **`38 / 38` Act 1 (+`L40`)** | **`61 / 61` union** |
