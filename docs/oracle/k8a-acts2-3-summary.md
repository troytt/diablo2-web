# K8a Acts 2–3 Normal Bot-Recording Real-DLL Parity Milestone — Summary & Closure Ledger (`#2077`)

> **Milestone**: `[K8a]` Acts 2–3 Normal Bot-Recording Real-DLL Parity (Issues `#2067`–`#2077`, plus shared prerequisite/infrastructure fixes `#2087`, `#2088`, `#2089`, `#2093`)
> **Commit Range**: K7 Closeout (`1b9d05e2` / pre-K8a `b9ca2eb0`) -> K8a Closeout (`#2077`, Act 3 `A3G4` + `requireComplete: true`)
> **Ground Truth**: Diablo II: Lord of Destruction v1.13c binaries (`D2Game.dll`, `D2Common.dll`, `D2Client.dll`, `D2Net.dll`, `Fog.dll`) and 1.13c MPQs (`samples/d2/`), exercised via headless Wine (`tools/oracle/run-headless-oracle.sh` / `d2host-113c.exe`)
> **Live Reproducible Metrics**: `docs/oracle/coverage.md` §10 (`npx tsx tools/oracle/report-parity-metrics.ts --check`)

---

## 1. Executive Summary & Milestone Closure

Milestone **`[K8a]`** extended the unattended deterministic bot-recording-to-real-DLL lockstep parity framework (`K7`) across **all of Act 2 Normal (`L40..L74`) and Act 3 Normal (`L75..L102`)** — completing **100.00% of Acts 1–3 Normal** with **`requireComplete: true`** locked for Acts 1, 2, and 3 across `tools/oracle/report-parity-metrics.ts` and `tests/oracle/play/act-catalog.test.ts`.

### Headline Outcomes

- **100.00% Recording & Frame-Level Real-DLL Lockstep (`99 / 99`)**:
  - **Manual Suite**: `13 / 13` (`100.00%`) zero-divergence — `20,596 / 20,596` F3+ frames.
  - **Bot Suite (Acts 1–3)**: **`86 / 86` (`100.00%`)** zero-divergence (`28` Act 1 + `28` Act 2 + `30` Act 3) — **`209,593 / 209,593`** F3+ frames (`+58` new K8a cells, `+162,352` new verified F3+ lockstep frames).
  - **Combined Corpus**: **`99 / 99` (`100.00%`)** zero-divergence across **`230,189 / 230,189` (`100.00%`)** F3+ frames, **`0` active clusters**, **`0` unfinished cells**, and **`0` documented exceptions** (`cluster-play-divergences.ts --both --json`).
- **100.00% Acts 1–3 Normal 4-Dimension Real-DLL Trace Coverage** (strictly derived from zero-divergence F3+ `.dll-trace.ndjson.gz` evidence — never inferred from filenames or catalog metadata):
  - **Levels**:
    - Act 1 (`L1..L38`): **`38 / 38` (`100.00%`)**
    - Act 2 (`L40..L74`): **`35 / 35` (`100.00%`)**
    - Act 3 (`L75..L102`): **`28 / 28` (`100.00%`)**
    - Combined Acts 1–3: **`101 / 101` (`100.00%`)**, plus **`L103` Pandemonium Fortress** reached via `Obj 342` Hell Gate (`S2C 0x61 0x04` + `S2C 0x03`) -> **`102 / 132` (`77.27%`)** Normal playable levels (**`102 / 136` = `75.00%`** global `Levels.txt`).
  - **Monsters (Zero Town NPCs — `38` observed `npc=1` classes excluded)**:
    - Act 1 `Levels.txt` (`mon ∪ umon`): **`56 / 56` (`100.00%`)** + **`5 / 5`** preset bosses (`156, 267, 276, 365, 402`).
    - Act 2 `Levels.txt` (`mon ∪ umon`): **`58 / 58` (`100.00%`)** + **`4 / 4`** preset bosses (`211:duriel`, `229:radament`, `250:summoner`, `284:maggotqueen1`).
    - Act 3 `Levels.txt` (`mon ∪ umon`): **`57 / 57` (`100.00%`)** + **`4 / 4`** preset bosses (`242:mephisto`, `345:councilmember1`, `346:councilmember2`, `347:councilmember3`).
    - Combined Normal `Levels.txt` Union: **`170 / 244` (`69.67%`)** (`100.00%` of Acts 1–3 union), **`13 / 23` (`56.52%`)** preset/scripted bosses, and **`222 / 644` (`34.47%`)** global enabled non-NPC `MonStats.txt` classes.
  - **Quests (End-to-End Chains & Milestones)**:
    - Act 1 (`A1Q1..A1Q6`): **`6 / 6` (`100.00%`)**, **`19 / 19`** milestones PASS (incl. Warriv -> `L40`).
    - Act 2 (`A2Q1..A2Q6`): **`6 / 6` (`100.00%`)**, **`20 / 20`** milestones PASS (incl. Cube transmute, Horadric Staff -> Orifice, Duriel -> Tyrael -> Jerhyn -> Meshif `S2C 0x61 0x03` -> `L75`).
    - Act 3 (`A3Q1..A3Q6`): **`6 / 6` (`100.00%`)**, **`18 / 18`** milestones PASS (incl. Jade Figurine -> Potion of Life, Gidbinn -> Ormus Ring + Asheara Merc, Khalim's Will transmute -> Compelling Orb smash, Lam Esen's Tome, Travincal Council, Mephisto -> Bone Bridge `Obj 341` -> Hell Gate `Obj 342` `S2C 0x61 0x04` -> `L103`).
    - Global Combined: **`18 / 27` (`66.67%`)** full chains PASS, **`57 / 84` (`67.86%`)** milestones PASS.
  - **Skills**: **`107 / 150` (`71.33%`)** Classic selected / **`87 / 150` (`58.00%`)** Classic cast (**`107 / 210` / `87 / 210`** LoD; all `Skills.txt` incl. generic: `108` selected / `89` cast).
- **Tier 3 Real-DLL Function Coverage & VA-Trace Integrity Preserved**:
  - `audit-dll-coverage.py`: **`3,516 / 4,810` (`73.10%`)** (`D2Common`: `1,322 / 1,479 = 89.38%`, `D2Game`: `2,194 / 3,331 = 65.87%`) — **PASS** (`>= 73.10%` floor).
  - `instrument-va-trace.py --check --json`: **`ok: true`**, `2,862` audited files, `4,804` bound symbols / `4,810` hits, **`0` violations**.

---

## 2. Before vs After Metrics (K7 Closeout vs K8a Closeout)

| Tier & Metric | Post-K7 (`1b9d05e2` / `b27f1c4c`) | Post-K8a (`#2077`) | Delta |
|---|---:|---:|---|
| **Tier 1 — Combined Zero-Div Recordings** | `41 / 41` (`100.00%`) | **`99 / 99` (`100.00%`)** | **`+58`** bot recordings (`0` diverged, `0` blocked, `0` exceptions) |
| **Tier 1 — Combined F3+ Matched Frames** | `67,837 / 67,837` (`100.00%`) | **`230,189 / 230,189` (`100.00%`)** | **`+162,352`** frames (**`3.39×`**) |
| **Tier 1 — `requireComplete: true` Catalogs** | Act 1 (`28` cells) | **Acts 1, 2, 3 (`86` cells)** | **`+2`** complete Acts (`+58` cells) |
| **Tier 2 — Normal Playable Levels (`L1..L132`)** | `39 / 132` (`29.55%`) | **`102 / 132` (`77.27%`)** | **`+63`** levels (`101/101` Acts 1–3 + `L103` Act 4 arrival) |
| **Tier 2 — Global Levels (`L1..L136`)** | `39 / 136` (`28.68%`) | **`102 / 136` (`75.00%`)** | **`+63`** levels (`+46.32 pp`) |
| **Tier 2 — Normal `Levels.txt` Monsters Union** | `56 / 244` (`22.95%`) | **`170 / 244` (`69.67%`)** | **`+114`** classes (`100%` of Acts 1–3) |
| **Tier 2 — Preset / Scripted Bosses** | `5 / 23` (`21.74%`) | **`13 / 23` (`56.52%`)** | **`+8`** bosses (`+4` Act 2, `+4` Act 3) |
| **Tier 2 — Global Enabled Non-NPC Monsters** | `77 / 644` (`11.96%`) | **`222 / 644` (`34.47%`)** | **`+145`** classes (`+22.51 pp`) |
| **Tier 2 — Global Full Quest Chains (`A1..A5`)** | `6 / 27` (`22.22%`) | **`18 / 27` (`66.67%`)** | **`+12`** full quest chains (`+44.45 pp`) |
| **Tier 2 — Global Quest Milestones (incl. Cow)** | `19 / 84` (`22.62%`) | **`57 / 84` (`67.86%`)** | **`+38`** verified milestones (`+45.24 pp`) |
| **Tier 3 — Real-DLL Function Coverage Floor** | `3,516 / 4,810` (`73.10%`) | **`3,516 / 4,810` (`73.10%`)** | **PASS** (`0` VA-trace violations) |

*Supplemental DLL-Trace Quest Packet Totals (Zero-Divergence F3+)*: `S2C 0x28`=265, `0x29`=43, `0x5D`=95, `0x50`=8, `0x52`=213, `0x61`=3 (Acts 1->2, 2->3, 3->4), `0x89`=10, `0x03`=3 (`L40`, `L75`, `L103`).

---

## 3. Milestone `[K8a]` Delivery & Per-Group Execution Ledger (`K8a-1..K8a-11`)

### 3.1 Task Delivery Matrix

| Milestone | Issue | Scope & Key Deliverables | Verified Commits |
|---|---|---|---|
| **Infra Fixes** | `#2087`, `#2088`, `#2089`, `#2093` | Loaded-Vitest showcase fix; `.d2s` load-time quest/WP normalization; save-item-before-quest-join order (`0x6FC761A0`); real `0x788` `LvlTypes.txt` stride unlocking Acts 2–5 DT1 collision. | `9f38fc73`, `70178383`, `9da19ae9`, `8aa4edbc`, `29ccaf13` |
| **K8a-1** | `#2067` | Multi-Act catalog extractor/schema (`act-catalog-schema.ts`, `extract-act-catalog-data.ts`), multi-Act metrics reporter (`report-parity-metrics.ts`), sharded per-Act Vitest replay suites, bot C2S primitives (`primitives.ts`). | `ed3c8b99` |
| **K8a-2** | `#2068` | 8 real-DLL-verified Acts 2–3 prerequisite saves (`tests/fixtures/oracle/saves/k8/k8a-*.d2s`) + `tests/oracle/k8a/k8a-prereq-saves.test.ts`. | `125730bd` |
| **K8a-3** | `#2069` | **Act 2 `A2G1`**: `L40, 41, 47, 48, 49, 55, 59` + `A2Q1` Radament (`5` cells, `13,087` F3+ frames, `1` kernel fix). | `97c648af`, `c42408eb` |
| **K8a-4** | `#2070` | **Act 2 `A2G2`**: `L42, 43, 56, 57, 60, 62, 63, 64` + `A2Q2` Cube & Shaft (`7` cells, `15,734` F3+ frames, `1` kernel fix commit). | `485d7d99`, `9e8e55b8` |
| **K8a-5** | `#2071` | **Act 2 `A2G3`**: `L44, 45, 50, 51, 52, 53, 54, 58, 61, 65` + `A2Q3` Tainted Sun & `A2Q4` Palace/Harem (`8` cells, `22,825` F3+ frames, `1` kernel fix). | `6e664d8f`, `597c4da1` |
| **K8a-6** | `#2072` | **Act 2 `A2G4`**: `L74, 46` + `A2Q4` Journal & `A2Q5` The Summoner (`4` cells, `7,034` F3+ frames, **`0` kernel divergences**). | `2637c30b` |
| **K8a-7** | `#2073` | **Act 2 `A2G5` + Act 2 Closure**: `L66..L73` + `A2Q2` Transmute/Orifice + `A2Q6` Duriel -> Act 3 (`L75`), Act 2 `requireComplete: true` (`4` cells, `13,998` F3+ frames, `1` kernel fix commit). | `0de2ed25`, `a5b5eb31` |
| **K8a-8** | `#2074` | **Act 3 `A3G1`**: `L75, 76, 84, 85` + `A3Q3` Khalim's Eye (`7` cells, `20,204` F3+ frames, `1` kernel fix commit). | `bd068d12`, `dc5b2496` |
| **K8a-9** | `#2075` | **Act 3 `A3G2`**: `L77, 78, 86, 87, 88, 89, 90, 91` + `A3Q1` Golden Bird, `A3Q2` Gidbinn, `A3Q3` Brain (`9` cells, `32,070` F3+ frames, `5` kernel fixes). | `6daf0031`, `a7a8e4b5`, `96d98804` |
| **K8a-10** | `#2076` | **Act 3 `A3G3`**: `L79..L83, L92..L99` + `A3Q3` Heart/Flail/Orb, `A3Q4` Lam Esen's Tome, `A3Q5` Travincal Council (`11` cells, `30,045` F3+ frames, `2` kernel fixes). | `c077d1ed`, `edbfd129` |
| **K8a-11** | `#2077` | **Act 3 `A3G4` + Act 3 & `[K8a]` 100% Closure**: `L100..L102` + `A3Q6` Mephisto -> Bone Bridge `Obj 341` -> Hell Gate `Obj 342` -> Act 4 `L103`, Act 3 `requireComplete: true`, & this summary (`3` cells, `7,355` F3+ frames, `1` kernel fix). | `167021e7`, `#2077` |

### 3.2 Per-Group Audit Table (`A2G1..A2G5` & `A3G1..A3G4`)

| Group (Issue) | Cells | Target Levels Covered | F3+ Matched Frames | C2S Inputs | Gzipped Traces | Zero-Div / Div / Blk | Real-DLL Kernel Fixes |
|---|---:|---:|---:|---:|---:|---|---:|
| **A2G1** (`#2069`) | 5 | 7 (`L40, 41, 47–49, 55, 59`) | 13,087 | 2,643 | 797.3 KiB | `5 / 0 / 0` | 1 |
| **A2G2** (`#2070`) | 7 | 8 (`L42, 43, 56, 57, 60, 62–64`) | 15,734 | 2,925 | 992.0 KiB | `7 / 0 / 0` | 2 |
| **A2G3** (`#2071`) | 8 | 10 (`L44, 45, 50–54, 58, 61, 65`) | 22,825 | 4,553 | 1,342.2 KiB | `8 / 0 / 0` | 1 |
| **A2G4** (`#2072`) | 4 | 2 (`L74, 46`) | 7,034 | 1,196 | 638.8 KiB | `4 / 0 / 0` | 0 |
| **A2G5** (`#2073`) | 4 | 8 (`L66–73`, +`L75` arrival) | 13,998 | 2,680 | 1,034.5 KiB | `4 / 0 / 0` | 3 |
| **Act 2 Subtotal** | **28** | **35 / 35 (`100.00%`)** | **72,678** | **13,997** | **4.69 MiB** | **`28 / 0 / 0`** | **7** |
| **A3G1** (`#2074`) | 7 | 4 (`L75, 76, 84, 85`) | 20,204 | 4,028 | 1,163.9 KiB | `7 / 0 / 0` | 3 |
| **A3G2** (`#2075`) | 9 | 8 (`L77, 78, 86–91`) | 32,070 | 5,596 | 2,408.9 KiB | `9 / 0 / 0` | 5 |
| **A3G3** (`#2076`) | 11 | 13 (`L79–83, L92–99`) | 30,045 | 5,771 | 1,814.6 KiB | `11 / 0 / 0` | 2 |
| **A3G4** (`#2077`) | 3 | 3 (`L100–102`, +`L103` arrival) | 7,355 | 1,390 | 630.6 KiB | `3 / 0 / 0` | 1 |
| **Act 3 Subtotal** | **30** | **28 / 28 (`100.00%`)** | **89,674** | **16,785** | **5.88 MiB** | **`30 / 0 / 0`** | **11** |
| **K8a Total (Acts 2–3)** | **58** | **63 / 63 (`100.00%`)** | **162,352** | **30,782** | **10.57 MiB** | **`58 / 0 / 0`** | **18** *(+3 infra = 21)* |
| **Acts 1–3 Bot Total** | **86** | **101 / 101 (+`L103`)** | **209,593** | **40,239** | **13.58 MiB** | **`86 / 0 / 0`** | **34** |

---

## 4. Complete `[K8a]` Real-DLL Kernel Parity Fixes & `kb/` Disassembly Ledger

Every real-DLL divergence uncovered across `K8a` was resolved via 1.13c `D2Game.dll` / `D2Common.dll` disassembly, documented under `kb/`, swept across sibling call sites/classes, pinned by permanent regression tests under `tests/oracle/k8a/`, and verified with zero regressions across the entire corpus.

| # | Group / Issue | Root Cause & Authoritative 1.13c DLL VA(s) | `kb/` Disassembly Doc | Fix Commit | Regression Test (`tests/oracle/k8a/`) |
|---|---|---|---|---|---|
| **1** | Infra (`#2088`) | `.d2s` load-time quest-word and waypoint normalization on character load. | `kb/save/d2s-load-time-normalisation-113c.md` | `9da19ae9` | `save-load-normalisation-113c.test.ts` |
| **2** | Infra (`#2089`) | Load save items BEFORE quest-join callbacks in authentic `D2Game:0x6FC761A0` order. | `kb/save/d2game-save-load-order-and-quest-join-113c.md` | `8aa4edbc` | `save-load-quest-join-order-113c.test.ts` |
| **3** | Infra (`#2093`) | Real `0x788` `LvlTypes.txt` record stride in `drlg-datatbls-113c.ts`, unlocking Acts 2–5 DT1 collision loading. | `kb/world/d2common-lvltypes-stride-and-dt1-loading-113c.md` | `29ccaf13` | `lvltypes-dt1-collision-113c.test.ts` |
| **4** | A2G1 (`#2069`) | Preserve `pUsedSkill` in `MONSTER_StartMode` for resurrect mode 14 (`Greater Mummy` / `Radament`) & siege minion skills. | `kb/monsters/d2game-resurrector-ai-113c.md` | `97c648af` | `resurrect-skill-usedskill-113c.test.ts` |
| **5** | A2G2 (`#2070`) | `D2Game:0x6FC97790` melee swing / flee timing & `0x6FD2E550` `MonUMod` init table dispatch (`monumod-init-dispatch-113c.ts`). | `kb/monsters/d2game-a2g2-melee-swing-flee-monumod-init-113c.md` | `485d7d99` | `a2g2-melee-flee-monumod-init-113c.test.ts` |
| **6** | A2G3 (`#2071`) | `D2Game:0x6FC4CA20` per-Act `S2C 0x53` Tainted Sun eclipse broadcast using `pAct[nAct]` and `pClient+0x1AC`. | `kb/quests/d2game-a2q3-tainted-sun-eclipse-env-0x53-113c.md` | `6e664d8f` | `a2g3-env-cycle-eclipse-0x53-113c.test.ts` |
| **7** | A2G5 (`#2073`) | Stationary `mWL` idle gate, `D2Game:0x6FC410D0` pack-leader transfer, and `0x03000000` saved-unit flags across room re-activation. | `kb/monsters/d2game-a2g5-stationary-mwl-pack-leader-saved-unit-flags-113c.md` | `0de2ed25` | `a2g5-stationary-mwl-pack-leader-saved-unit-flags-113c.test.ts` |
| **8** | A3G1 (`#2074`) | `D2Game:0x6FCFD8CB` `SUNITDMG` stun/cold/burn length fill, `0x6FCA0450` BatDemon flee AI, and `0x6FD11B10` `AI_IdleWander`. | `kb/combat/d2game-sunitdmg-fill-stun-cold-burn-len-6fcfd8cb-113c.md`, `kb/monsters/d2game-batdemon-ai-flee-6fca0450-113c.md`, `kb/monsters/d2game-ai-idlewander-6fd11b10-113c.md` | `bd068d12` | `a3g1-parity-fixes-113c.test.ts` |
| **9** | A3G2 (`#2075`) | 5 parity fixes: `0x6FD08780`/`0x6FC8EDB0` boss/minion pack bounds, `0x6FC96040` `MONSTER_EndDeath` `splEndDeath` morph (Fetish Shaman), `0x6FC3F80D`/`0x6FD03B00` A3Q1 Golden Bird boss deactivate, `0x6FC97950` player mana regen/potion tick, and `S2C 0x50` uninitialized padding normalizer. | `kb/monsters/d2game-boss-minion-pack-bounds-6fd08780-6fc8edb0-113c.md`, `kb/monsters/d2game-monster-enddeath-splenddeath-morph-6fc96040-113c.md`, `kb/quests/d2game-act3q1-golden-bird-boss-deactivate-6fc3f80d-6fd03b00-113c.md`, `kb/stats/d2game-player-mana-regen-manapot-6fc97950-113c.md`, `kb/network/d2game-s2c-50-quest-item-state-padding-113c.md` | `6daf0031`, `96d98804` | `a3g2-parity-fixes-113c.test.ts` |
| **10** | A3G3 (`#2076`) | `D2Game:0x6FCFE269` `SUNITDMG` unconditional mana/stamina drain order & `< 0x100` clamp + `0x6FC97010` `MONSTER_StepWalk` trail missiles (`STATE_SPIDERLAY`, `STATE_BLAZE`). | `kb/combat/d2game-sunitdmg-mana-stamina-drain-6fcfe269-113c.md`, `kb/monsters/d2game-monster-stepwalk-trail-missiles-6fc97010-113c.md` | `c077d1ed` | `a3g3-parity-fixes-113c.test.ts` |
| **11** | A3G4 (`#2077`) | `D2Game:0x6FD071D0` (`ACT3Q4_Callback03_LevelChanged113c`, A3Q6 entering `L100` Durance L1): `0x6FD072A5 xor ecx,ecx` + `0x6FD07317 cmp al,cl` checks `bLastState === 2 || bLastState === 0` (not `1`), emitting `S2C 0x5D (5d1400030000)` and setting `w22 |= 0x0100`; all 27 Act 1–5 `Callback03_LevelChanged` functions swept. | `kb/quests/a3q6-guardian-durance1-level-change-6fd071d0-113c.md` | `167021e7` | `a3g4-parity-fixes-113c.test.ts` |

### Comparison-Rule Integrity Audit

`ORACLE_INVISIBLE_S2C_OPCODES` was never widened during `[K8a]`. Only one new `kb/`-disassembly-proven padding normalizer was added (`S2C 0x50` trailing uninitialized MSVC 6.0 stack bytes documented in `kb/network/d2game-s2c-50-quest-item-state-padding-113c.md`). Zero ungrounded comparison relaxations and zero documented exceptions exist across all `99` recordings.

---

## 5. Reproduction & Handoff to `[K8b]` (Acts 4–5 + Cow Level)

```bash
# 1. Verify Acts 1–3 catalog completeness (requireComplete: true), metrics, and docs/oracle/coverage.md
npx tsx tools/oracle/report-parity-metrics.ts --check

# 2. Verify zero divergences across all 99 manual + bot recordings
npx tsx tools/oracle/cluster-play-divergences.ts --both --json

# 3. Verify Tier 3 real-DLL coverage floor (>= 73.10%) and VA-trace AST integrity (0 violations)
python3 -B tools/oracle/k6/audit-dll-coverage.py
python3 -B tools/oracle/callgraph/instrument-va-trace.py --check --json
```

With Acts 1–3 Normal 100% locked at `99 / 99` zero-divergence (`230,189` F3+ frames, `102 / 132` Normal playable levels including Act 4 `L103`, `18 / 27` quests / `57 / 84` milestones, `170 / 244` Normal `Levels.txt` monsters + `13 / 23` preset bosses) and the 8 `[K8b]` Acts 4–5 + Cow prerequisite saves already authored and real-DLL verified (`e508d93d` / `#2078`), the codebase is ready for **`[K8b]` (`L103..L132` + `L39` Moo Moo Farm)** to close the remaining `30` Normal levels, `9` quests + Cow portal (`27` milestones), `74` Normal `Levels.txt` monsters, and `10` preset bosses.
