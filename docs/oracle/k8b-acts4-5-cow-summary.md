# K8b Acts 4–5 & Secret Cow Level (`L39`) — Normal-Difficulty Real-DLL Parity Milestone Summary & Closure Ledger (`#2086`)

> **Milestone**: `[K8b]` Acts 4–5 Normal & Secret Cow Level (`L39`) Bot-Recording Real-DLL Parity (Milestone `#40`, Issues `#2078`–`#2086`; closes the full Normal-difficulty program across `K7` + `[K8a]` + `[K8b]`, Acts 1–5 + `L39` Moo Moo Farm)
> **Commit Range**: K8a Closeout (`0f2f9ae7` / `#2077`) -> K8b & Complete Normal Closeout (`#2086`, Cow Level `COW` + `requireComplete: true` across all 6 Normal scopes)
> **Ground Truth**: Diablo II: Lord of Destruction v1.13c binaries (`D2Game.dll`, `D2Common.dll`, `D2Client.dll`, `D2Net.dll`, `Fog.dll`) and 1.13c MPQs (`samples/d2/`), exercised via headless Wine (`tools/oracle/run-headless-oracle.sh` / `d2host-113c.exe`)
> **Live Reproducible Metrics**: `docs/oracle/coverage.md` §10 (`npx tsx tools/oracle/report-parity-metrics.ts --check`)

---

## 1. Executive Summary & Full Normal-Difficulty Closure

Milestone **`[K8b]`** completed the deterministic real-1.13c-DLL frame-parity bot-recording sweep across **Act 4 Normal (`L103..L108`)**, **Act 5 Normal (`L109..L132`)**, and **The Secret Cow Level (`L39` Moo Moo Farm)** — locking **all 6 Normal scopes (`Acts 1, 2, 3, 4, 5, Cow`) under `{ requireComplete: true }`** in `tools/oracle/report-parity-metrics.ts` and `tests/oracle/play/act-catalog.test.ts`, and bringing the complete **`K7` + `[K8a]` + `[K8b]` Normal-difficulty real-DLL parity program** to **`100.00%` closure**.

### Headline Outcomes (Complete Normal Difficulty — Acts 1–5 + `L39`)

- **100.00% Recording & Frame-Level Real-DLL Lockstep (`143 / 143`)**:
  - **Manual Suite**: `13 / 13` (`100.00%`) zero-divergence — `20,596 / 20,596` F3+ frames.
  - **Bot Suite (Acts 1–5 + Cow)**: **`130 / 130` (`100.00%`)** zero-divergence (`28` Act 1 + `28` Act 2 + `30` Act 3 + `12` Act 4 + `29` Act 5 + `3` Cow) — **`347,688 / 347,688`** F3+ frames (`+44` new K8b cells, `+138,095` new verified F3+ lockstep frames; `+102` cells and `+300,447` frames across K8a+K8b combined).
  - **Combined Corpus**: **`143 / 143` (`100.00%`)** zero-divergence across **`368,284 / 368,284` (`100.00%`)** F3+ frames, **`0` active clusters**, **`0` unrun cells**, and **`0` documented exceptions** (`cluster-play-divergences.ts --both --json`).
- **100.00% Normal-Difficulty 4-Dimension Real-DLL Trace Coverage** (computed strictly from zero-divergence F3+ `.dll-trace.ndjson.gz` traces — never inferred from filenames or catalog metadata):
  - **Levels — `132 / 132` (`100.00%`) Normal Playable (`132 / 136 = 97.06%` Global `Levels.txt`)**:
    - Act 1 (`L1..L38`): **`38 / 38` (`100.00%`)**
    - Act 2 (`L40..L74`): **`35 / 35` (`100.00%`)**
    - Act 3 (`L75..L102`): **`28 / 28` (`100.00%`)**
    - Act 4 (`L103..L108`): **`6 / 6` (`100.00%`)**
    - Act 5 (`L109..L132`): **`24 / 24` (`100.00%`)**
    - Cow (`L39` Moo Moo Farm): **`1 / 1` (`100.00%`)**
    - Out of Normal scope: Hell-only Pandemonium Uber levels `L133..L136` (see §5.3).
  - **Quests & Milestones — `27 / 27` (`100.00%`) Global Quests + Cow Portal PASS (`84 / 84 = 100.00%` Milestones)**:
    - Acts 1–3 (`A1Q1..A3Q6`): **`18 / 18`** full chains, **`57 / 57`** milestones PASS (incl. Act 1->2, Act 2->3, Act 3->4 transitions).
    - Act 4 (`A4Q1..A4Q3`): **`3 / 3`** full chains, **`10 / 10`** milestones PASS (Izual + Spirit + Tyrael `+2` skills; Hephasto + Soulstone + 3× Hellforge Smash `S2C 0x89 0x0E` + Cain; 5 Chaos Seals + 3 Seal Bosses + Diablo `w26 & 0x2001` + Tyrael `0x4E20` -> `Obj 566` Harrogath Portal -> `L109` `w28 & 0x2001` + `S2C 0x61 0x05`).
    - Act 5 (`A5Q1..A5Q6`): **`6 / 6`** full chains, **`15 / 15`** milestones PASS (Shenk + Larzuk Socket `C2S 0x38`; 3× `434:prisondoor` + Qual-Kehk Ral/Ort/Tal; Frozen Anya `Obj 558` + Malah `ice ` + Thaw + `tr2 ` Scroll of Resistance + Anya rare `0x4EA8`; Pindleskin + Nihlathak + Anya Personalize `C2S 0x38`; Ancients Altar `Obj 546` + `0x4E22` no-TP -> defeat `540..542` -> unlock `Obj 547`; 5 sequential Baal Throne waves `SU#61..65` -> `Obj 563` -> Baal `544` + `562:baaltentacle1` -> `521:tyrael3` -> `Obj 565` Destruction's End `S2C 0x61 0x07` + `w40 = 0x2401`).
    - Secret Cow Level (`COW`): **`2 / 2`** milestones PASS (`cow-transmute-portal`: Cube `leg ` + `tbk ` in `L1` -> `Obj 60` + global `w4 & 0x0800` in `S2C 0x29`; `cow-enter-and-clear`: enter `L39` Moo Moo Farm, fight `391:hellbovine`, kill Cow King `SU#39` -> player `w4 & 0x0400` in `S2C 0x28` + 8 Stamina Potion `vps ` drops).
  - **Monsters (Zero Town NPCs — `48` observed `npc=1` classes excluded)**:
    - **Normal `Levels.txt` Union**: **`241 / 244` raw (`98.77%`) = `241 / 241` (`100.00%`) Normal-spawnable classes** (Act 1 `56/56`, Act 2 `58/58`, Act 3 `57/57`, Act 4 `21/21`, Act 5 `49/49` Normal-spawnable [`49/52` raw], Cow `1/1`; the 3 raw MPQ classes `575`, `580`, `605` in `L110` are binary-proven unspawnable in Normal — see §5.1).
    - **Preset / Scripted Bosses**: **`23 / 23` (`100.00%`)** across all 5 Acts (`5` Act 1 + `4` Act 2 + `4` Act 3 + `3` Act 4 [`243:diablo`, `256:izual`, `409:hephasto`] + `7` Act 5 [`443:siegebeast3`, `494:imp3`, `526:nihlathakboss`, `543:baalthrone`, `544:baalcrab`, `562:baaltentacle1`, `571:baalminion1`]), plus all 5 Baal Throne wave classes (`62, 105, 557, 558, 571`), Ancients (`540, 541, 542`), Pindleskin (`440`), Cow King (`SU#39` / `391`), and Act 5 destructibles (`432, 434, 435`).
    - **Global Enabled Non-NPC `MonStats.txt`**: **`346 / 644` (`53.73%`)**.
  - **Skills (Zero Regression)**: **`107 / 150` (`71.33%`)** Classic selected / **`87 / 150` (`58.00%`)** Classic cast (**`107 / 210` / `87 / 210`** LoD; all `Skills.txt` incl. generic: `108` selected / `89` cast; `0` unattributed cast packets).
- **Tier 3 Real-DLL Function Coverage & VA-Trace Integrity Preserved**:
  - `audit-dll-coverage.py`: **`3,516 / 4,810` (`73.10%`)** (`D2Common`: `1,322 / 1,479 = 89.38%`, `D2Game`: `2,194 / 3,331 = 65.87%`) — **PASS** (`>= 73.10%` floor).
  - `instrument-va-trace.py --check --json`: **`ok: true`**, `2,889` audited files, `4,804` bound symbols / `4,810` hits, **`0` violations**.

---

## 2. Full Normal-Difficulty Trajectory & Coverage Tables

### 2.1 Milestone Progression (`Post-K7` -> `Post-K8a` -> `Post-K8b / Complete Normal`)

| Tier & Metric | Post-K7 (`1b9d05e2` / `b27f1c4c`) | Post-K8a (`0f2f9ae7` / `#2077`) | **Post-K8b / Complete Normal (`#2086`)** | K8b Delta (Total K8a+K8b Delta) |
|---|---:|---:|---:|---|
| **Tier 1 — Combined Zero-Div Recordings** | `41 / 41` (`100.00%`) | `99 / 99` (`100.00%`) | **`143 / 143` (`100.00%`)** | **`+44`** (`+102` bot recordings; `0` div/blk/exc) |
| **Tier 1 — Combined F3+ Matched Frames** | `67,837 / 67,837` (`100.00%`) | `230,189 / 230,189` (`100.00%`) | **`368,284 / 368,284` (`100.00%`)** | **`+138,095`** (`+300,447`; **`5.43×`** vs K7) |
| **Tier 1 — `requireComplete: true` Scopes** | Act 1 (`28` cells) | Acts 1–3 (`86` cells) | **Acts 1–5 + Cow (`130` cells)** | **`+3`** scopes (`+44` cells; all 6 scopes locked) |
| **Tier 2 — Normal Playable Levels (`L1..L132`)** | `39 / 132` (`29.55%`) | `102 / 132` (`77.27%`) | **`132 / 132` (`100.00%`)** | **`+30`** (`+93`; `100.00%` of Normal-playable LoD) |
| **Tier 2 — Global Levels (`L1..L136`)** | `39 / 136` (`28.68%`) | `102 / 136` (`75.00%`) | **`132 / 136` (`97.06%`)** | **`+30`** (`+93`; excludes Hell-only `L133..L136`) |
| **Tier 2 — Normal `Levels.txt` Monsters Union** | `56 / 244` (`22.95%`) | `170 / 244` (`69.67%`) | **`241 / 244` (`98.77%`)** *(**`241 / 241 = 100%`** spawnable)* | **`+71`** (`+185`; `3` unspawnable in `L110` §5.1) |
| **Tier 2 — Preset / Scripted Bosses** | `5 / 23` (`21.74%`) | `13 / 23` (`56.52%`) | **`23 / 23` (`100.00%`)** | **`+10`** (`+18`; `+3` Act 4, `+7` Act 5) |
| **Tier 2 — Global Enabled Non-NPC Monsters** | `77 / 644` (`11.96%`) | `222 / 644` (`34.47%`) | **`346 / 644` (`53.73%`)** | **`+124`** (`+269`; `48` town NPCs excluded) |
| **Tier 2 — Global Full Quest Chains (`A1..A5`)** | `6 / 27` (`22.22%`) | `18 / 27` (`66.67%`) | **`27 / 27` (`100.00%`) + Cow PASS** | **`+9`** + Cow (`+21` + Cow) |
| **Tier 2 — Global Quest Milestones (incl. Cow)** | `19 / 84` (`22.62%`) | `57 / 84` (`67.86%`) | **`84 / 84` (`100.00%`)** | **`+27`** (`+65`; `10` A4 + `15` A5 + `2` Cow) |
| **Tier 2 — Classic Skills (Selected / Cast)** | `107 / 150` / `87 / 150` | `107 / 150` / `87 / 150` | **`107 / 150` (`71.33%`) / `87 / 150` (`58.00%`)** | **Preserved** (`0` regression; all `Skills.txt` `108/89`) |
| **Tier 3 — Real-DLL Function Coverage Floor** | `3,516 / 4,810` (`73.10%`) | `3,516 / 4,810` (`73.10%`) | **`3,516 / 4,810` (`73.10%`)** | **PASS** (`0` VA-trace violations) |

*Supplemental DLL-Trace Quest Packet Totals (Zero-Divergence F3+)*: `S2C 0x28`=430, `0x29`=69, `0x5D`=144, `0x50`=28, `0x52`=343, `0x61`=5 (`0x02` Act 2, `0x03` Act 3, `0x04` Act 4, `0x05` Act 5, `0x07` Normal Completion / Destruction's End), `0x89`=19, `0x03`=4 (`L40`, `L75`, `L103`, `L109`).

### 2.2 Complete Normal-Difficulty Per-Act Breakdown (Manual ∪ Bot, Zero-Divergence F3+)

| Scope | Catalog Lock | Levels (Normal) | `Levels.txt` Monsters (Non-NPC) | Preset / Scripted Bosses | Full Quest Chains | Milestones |
|---|---|---:|---:|---:|---:|---:|
| **Act 1 (`L1..L38`)** | `requireComplete: true` (`28` cells) | `38 / 38` (`100.00%`) | `56 / 56` (`100.00%`) | `5 / 5` (`100.00%`) | `6 / 6` (`100.00%`) | `19 / 19` (`100.00%`) |
| **Act 2 (`L40..L74`)** | `requireComplete: true` (`28` cells) | `35 / 35` (`100.00%`) | `58 / 58` (`100.00%`) | `4 / 4` (`100.00%`) | `6 / 6` (`100.00%`) | `20 / 20` (`100.00%`) |
| **Act 3 (`L75..L102`)** | `requireComplete: true` (`30` cells) | `28 / 28` (`100.00%`) | `57 / 57` (`100.00%`) | `4 / 4` (`100.00%`) | `6 / 6` (`100.00%`) | `18 / 18` (`100.00%`) |
| **Act 4 (`L103..L108`)** | `requireComplete: true` (`12` cells) | `6 / 6` (`100.00%`) | `21 / 21` (`100.00%`) | `3 / 3` (`100.00%`) | `3 / 3` (`100.00%`) | `10 / 10` (`100.00%`) |
| **Act 5 (`L109..L132`)** | `requireComplete: true` (`29` cells) | `24 / 24` (`100.00%`) | `49 / 52` (`94.23%`) *(**`49 / 49 = 100%`** spawnable)* | `7 / 7` (`100.00%`) | `6 / 6` (`100.00%`) | `15 / 15` (`100.00%`) |
| **Cow (`L39`)** | `requireComplete: true` (`3` cells) | `1 / 1` (`100.00%`) | `1 / 1` (`100.00%`) | — *(Cow King `SU#39` = `391`)* | **PASS** (Portal) | `2 / 2` (`100.00%`) |
| **Global Normal Total** | **All `6` Scopes (`130` cells)** | **`132 / 132` (`100.00%`)** | **`241 / 244` (`98.77%`)** *(**`241 / 241 = 100%`** spawnable)* | **`23 / 23` (`100.00%`)** | **`27 / 27` (`100.00%`) + Cow** | **`84 / 84` (`100.00%`)** |

---

## 3. Milestone `[K8b]` Delivery & Per-Group Execution Ledger (`K8b-1..K8b-9`)

### 3.1 Task Delivery Matrix (`K8b-1..K8b-9`, Milestone `#40`)

| Milestone | Issue | Scope & Key Deliverables | Verified Commits |
|---|---|---|---|
| **K8b-1** | `#2078` | 8 real-game-authored & real-DLL-verified Acts 4–5 + Cow prerequisite saves (`tests/fixtures/oracle/saves/k8/k8b-*.d2s`, `k8b-prereq-specs.json`) + `tests/oracle/k8b/k8b-prereq-saves.test.ts`. | `e508d93d` |
| **K8b-2** | `#2079` | **Act 4 `A4G1`**: `L103..L107`, `19/19` A4G1 monsters (incl. `umon`-only `360:megademon1`) + `256:izual`, `409:hephasto`; `A4Q1` (3/3) & `A4Q2` Hellforge (4/4); `2` kernel fixes (`0x6FC96A50`/`0x6FC96B20` TrappedSoul `pfnEnd` + `0x6FCC5580` `bPathType`). (`11` cells, `23,059` F3+ frames.) | `618e077d`, `5a6c8d22` |
| **K8b-3** | `#2080` | **Act 4 `A4G2` + Act 4 Closure**: `L108` Chaos Sanctuary (5 seals `Obj 392..396`, 3 seal bosses `306/312/362`, Diablo `243` `A4Q3` 3/3 -> Tyrael `0x4E20` -> `Obj 566` -> `L109` `S2C 0x61 0x05`); `3` kernel fixes (`nSuperUniqueIds[66]`, `0x6FDF13A0` BSS, LifeTap `0x6FCFE211`); Act 4 `requireComplete: true`. (`1` cell, `12,173` F3+ frames.) | `55e3ee48`, `c3f2ba7f` |
| **K8b-4** | `#2081` | **Act 5 `A5G1`**: `L109..L112, L125, L126` + `A5Q1` Shenk/Larzuk Socket + `A5Q2` 3× `434:prisondoor`/Qual-Kehk + `443:siegebeast3`, `494:imp3`, `509` `umon`; `5` kernel fixes (`0x6FC69A50` room sync, Imp mount/dismount register order, monster events `5/6/9`, `0x6FCFAB00` barricade door open, `0x6FD01610` teleport room sync) + `L110` `MonDen[Normal]=0` proof. (`6` cells, `13,565` F3+ frames.) | `4d92a25d`, `a305cb9a` |
| **K8b-5** | `#2082` | **Act 5 `A5G2`**: `L113..L117, L127` + full 4-milestone `A5Q3` Prison of Ice (Frozen Anya `Obj 558` -> Malah `ice ` -> Thaw -> `tr2 ` + Anya rare `0x4EA8`); `a5q3-find-anya` mask ground-truth correction (`S2C 0x5D` Option A, no `w37` bit 4) + `S2C 0x21` sibling-builder sweep. (`7` cells, `11,967` F3+ frames, **`0` new kernel bugs**.) | `b8e591ef` |
| **K8b-6** | `#2083` | **Act 5 `A5G3`**: `L121..L124` Pindleskin (`440`) + `A5Q4` Nihlathak (`526`) + Anya Personalize `C2S 0x38`; `3` kernel fixes (`MONAI_NihlathakThink` `0x6FC35C40` whip scan, all 21 quest-timer callbacks incl. `0x6FC79CD0`/`0x6FC83D20`, `fpRemove` callbacks `0x6FC2C000`/`0x6FC8A900`/`0x6FC8A930`/`0x6FCEB1A0`) + `S2C 0x21` `+0xB` padding normalizer + `L122..L124` `umon` DS1 audit. (`5` cells, `13,154` F3+ frames.) | `582d1ea0`, `09cb65c2` |
| **K8b-7** | `#2084` | **Act 5 `A5G4`**: `L118` Ancients' Way (incl. `umon`-only `469:succubus1`), `L119` Icy Cellar (incl. `umon`-only `533:deathmauler5`), `L120` Arreat Summit + `A5Q5` Rite of Passage (`Obj 546` + `0x4E22` no-TP -> defeat `540..542` -> unlock `Obj 547`) + `k8b-a5-ancients-rite.d2s`; `1` kernel fix (`0x6FD0CC90` `nextexp` stat `0x1e` fixup on non-adopted join). (`5` cells, `29,010` F3+ frames.) | `498b0028` |
| **K8b-8** | `#2085` | **Act 5 `A5G5` + Act 5 Closure**: `L128..L132` Worldstone Keep L1–3 + `545:baaltaunt` (DS1 `Def 1074..1077`) + Throne 5 Baal waves (`SU#61..65`: `62, 105, 557, 558, 571`) + `Obj 563` -> Baal (`544`, `562:baaltentacle1`) -> `521:tyrael3` -> `Obj 565` Destruction's End (`S2C 0x61 0x07` + `w40 = 0x2401`) + `k8b-a5-baal-ready.d2s`; Act 5 `requireComplete: true` lock + `NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE`. (`6` cells, `32,388` F3+ frames, **`0` kernel divergences**.) | `97ec8814` |
| **K8b-9** | `#2086` | **Cow Level `COW` + Full Normal & `[K8b]` Closure**: `L39` Moo Moo Farm (`cow-normal-catalog.json`, `goals-cow.ts`, `3` multi-seed cells: Cube `leg `+`tbk ` -> `Obj 60` + `S2C 0x29` `w4 & 0x0800`, `391:hellbovine` + Cow King `SU#39` -> `S2C 0x28` `w4 & 0x0400` + 8 `vps ` drops), Cow `requireComplete: true` lock, & this closeout summary. (`3` cells, `2,779` F3+ frames, **`0` kernel divergences**.) | `#2086` |

*(Note: maintenance commit `b98c2c12` also restored VA-trace harness compliance cleanly after an unrelated external plugin merge during the `[K8b]` window.)*

### 3.2 Per-Group Audit Table (`A4G1..A4G2`, `A5G1..A5G5`, `COW` & Full Normal Corpus)

| Group (Issue) | Cells | Target Levels Covered | F3+ Matched Frames | C2S Inputs | Gzipped Traces | Zero-Div / Div / Blk | Real-DLL Kernel Fixes |
|---|---:|---:|---:|---:|---:|---|---:|
| **A4G1** (`#2079`) | 11 | 5 (`L103..107`) | 23,059 | 4,431 | 2.53 MiB | `11 / 0 / 0` | 2 |
| **A4G2** (`#2080`) | 1 | 1 (`L108`, +`L109` arrival) | 12,173 | 2,420 | 1.68 MiB | `1 / 0 / 0` | 3 |
| **Act 4 Subtotal** | **12** | **6 / 6 (`100.00%`)** | **35,232** | **6,851** | **4.20 MiB** | **`12 / 0 / 0`** | **5** |
| **A5G1** (`#2081`) | 6 | 6 (`L109..112, L125, L126`) | 13,565 | 2,623 | 1.98 MiB | `6 / 0 / 0` | 5 |
| **A5G2** (`#2082`) | 7 | 6 (`L113..117, L127`) | 11,967 | 2,234 | 1.00 MiB | `7 / 0 / 0` | 0 |
| **A5G3** (`#2083`) | 5 | 4 (`L121..124`) | 13,154 | 2,473 | 1.18 MiB | `5 / 0 / 0` | 3 |
| **A5G4** (`#2084`) | 5 | 3 (`L118..120`, +`L128` unlock) | 29,010 | 2,920 | 2.52 MiB | `5 / 0 / 0` | 1 |
| **A5G5** (`#2085`) | 6 | 5 (`L128..132`) | 32,388 | 5,741 | 3.65 MiB | `6 / 0 / 0` | 0 |
| **Act 5 Subtotal** | **29** | **24 / 24 (`100.00%`)** | **100,084** | **15,991** | **10.34 MiB** | **`29 / 0 / 0`** | **9** |
| **COW** (`#2086`) | **3** | **1 / 1 (`L39`)** | **2,779** | **532** | **378.7 KiB** | **`3 / 0 / 0`** | **0** |
| **K8b Total (Acts 4–5 + Cow)** | **44** | **31 / 31 (`100.00%`)** | **138,095** | **23,374** | **14.92 MiB** | **`44 / 0 / 0`** | **14** |
| **Acts 1–5 + Cow Bot Total (`G1..COW`)** | **130** | **132 / 132 (`100.00%`)** | **347,688** | **63,613** | **28.50 MiB** | **`130 / 0 / 0`** | **48** |
| **Combined Corpus (Manual + Bot)** | **143** | **132 / 132 (`100.00%`)** | **368,284** | — | — | **`143 / 0 / 0`** | **48** |

---

## 4. Complete `[K8b]` Real-DLL Kernel Parity Fixes & `kb/` Disassembly Ledger

Every real-DLL divergence uncovered during `[K8b]` was diagnosed from authentic 1.13c `D2Game.dll` / `D2Common.dll` disassembly, documented under `kb/`, swept across sibling handlers/tables, pinned by permanent regression tests under `tests/oracle/k8b/`, and verified with zero regressions across the full recording corpus. Notably, the final two groups (**`A5G5` Baal Endgame** across `32,388` F3+ frames and **`COW` Secret Cow Level** across `2,779` F3+ frames) achieved **`100.00%` zero-divergence on the very first run with zero kernel patches required**.

| # | Group / Issue | Root Cause & Authoritative 1.13c DLL VA(s) | `kb/` Disassembly Doc | Fix Commit | Regression Test (`tests/oracle/k8b/`) |
|---|---|---|---|---|---|
| **1** | A4G1 (`#2079`) | `D2Game:0x6FC949A0` / `0x6FD1A508..0x6FD1A5D8`: dispatch TrappedSoul special `pfnEnd` handlers `0x6FC96A50` (`MONSTER_StartMode8CastA`) and `0x6FC96B20` (`MONSTER_StartMode8CastB`) in `replay-kernel-113c.ts`. | `kb/monsters/d2game-monster-events-113c.md` §3.3 | `618e077d`, `5a6c8d22` | `a4g1-trappedsoul-mode8-end-113c.test.ts` |
| **2** | A4G1 (`#2079`) | `D2Game:0x6FCC5580` (`AI_TickEmergeQuadrantAttackAndSubmerge`, `0x6FCC5665`/`0x6FCC57BC`): forward computed `bAnimSpeed`/`bPathType` (`0x64`/`0x65`) and `bForce=1` to `MONSTER_StartMode113c`. | `kb/monsters/d2game-monster-events-113c.md` §3.3 | `618e077d`, `5a6c8d22` | `a4g1-trappedsoul-mode8-end-113c.test.ts` |
| **3** | A4G2 (`#2080`) | `D2Common:0x6FDA9BD0` (`DATATBLS_LoadSuperUniquesTxt`): hydrate `sgptDataTables->nSuperUniqueIds[66]` (`+0xAE0..+0xB63` = `0x6FDF09B8..0x6FDF0A3B`) for Chaos Sanctuary seal bosses (`+0xB28=36`, `+0xB2A=37`, `+0xB2C=38`) and Act 5 quest SuperUniques. | `kb/quests/a4q3-chaos-sanctuary-parity-113c.md` | `55e3ee48` | `a4g2-parity-fixes-113c.test.ts` |
| **4** | A4G2 (`#2080`) | `D2Common:0x6FD6E920` (`INVENTORY_InitItemGfxCodeTable`): zero-initialize `D2Common` `.bss` sentinel `0x6FDF13A0` (`ITEM_GFX_CACHE_COUNT_VA_113C`) preventing unloaded-read faults during `PLAYERSAVE_SaveSinglePlayerCharFileToDisk` (`0x6FC73F10`). | `kb/quests/a4q3-chaos-sanctuary-parity-113c.md` | `55e3ee48` | `a4g2-parity-fixes-113c.test.ts` |
| **5** | A4G2 (`#2080`) | `D2Game:0x6FCFE0C0` (`SUNITDMG_ApplyDamage` at `0x6FCFE211`): remove spurious inline `STATE_LIFETAP` (`58`) leech & `0x97` skill-icon packet on hydrated `dllAbi` path (authentic 1.13c dispatches Life Tap exclusively through unit-event callbacks `0x6FC57030 -> 0x6FC6E760`). | `kb/quests/a4q3-chaos-sanctuary-parity-113c.md` | `55e3ee48` | `a4g2-parity-fixes-113c.test.ts` |
| **6** | A5G1 (`#2081`) | `D2Game:0x6FD13664 -> 0x6FC69A50` (`UNITROOM_IsClientInUnitRoom`): remove permissive `nNumClients === 0` fallback in `checkMonsterTargetValid` so monsters targeting offscreen units emit `S2C 0x67` instead of `0x68`. | `kb/network/d2game-room-sync-monster-target-client-check-113c.md` | `4d92a25d` | `a5g1-kernel-parity-113c.test.ts` |
| **7** | A5G1 (`#2081`) | `D2Game:0x6FC2DBD0 -> 0x6FC2D040 / 0x6FC2DB00` (Imp mount/dismount): align `(pImpUnit, pMountUnit)` argument order to DLL registers (`esi=0x1EC`, `ecx/eax=0x1B3|0x1B9`) so Imp mount sets states `0x8F`/`0x62` and schedules persistent event `5`. | `kb/monsters/d2game-imp-mount-dismount-and-event5-113c.md` | `4d92a25d` | `a5g1-kernel-parity-113c.test.ts` |
| **8** | A5G1 (`#2081`) | `D2Game:0x6FC969A0` (`0x6FD1BC14[0..14]` monster event dispatch): wire missing monster events `5` (`0x6FCBE8E0 -> 0x6FC2C170 SyncOwnerPos`), `6` (`0x6FC96570 HoverMsgTimeout`), and `9` (`0x6FCC37D0 PeriodicItemAura`). | `kb/monsters/d2game-imp-mount-dismount-and-event5-113c.md` | `4d92a25d` | `a5g1-kernel-parity-113c.test.ts` |
| **9** | A5G1 (`#2081`) | `D2Game:0x6FCFEEE0 (0x6FCFF01E..0x6FCFF05D) -> 0x6FCFAB00`: invoke `SUNITDMG_OpenMatchingObjectAtUnitPos_6FCFAB00_113c` on `432`/`433` barricade door death (`Obj 571`/`572` -> `OBJMODE_OPENED` + collision clear + `S2C 0x0E`). | `kb/monsters/d2game-barricade-door-death-object-open-113c.md` | `4d92a25d` | `a5g1-kernel-parity-113c.test.ts` |
| **10** | A5G1 (`#2081`) | `D2Game:0x6FD01610 -> 0x6FC9B0A0` (`SUNIT_UpdateUnitPositionAndRoom`): remove missile-only (`dwUnitType === 3`) guard on `unitEnterClientRoomSyncHook113c` so teleporting monsters entering client rooms emit full `0xAC + 0xAA + 0x4D` sync. | `kb/network/d2game-unit-room-transition-client-sync-113c.md` | `4d92a25d` | `a5g1-kernel-parity-113c.test.ts` |
| **11** | A5G3 (`#2083`) | `D2Game:0x6FCC7580` (`MONAI_NihlathakThink`): pass Overseer Whip minion-scan callback `0x6FC35C40` directly instead of relying on prior Overlord AI registration. | `kb/monsters/d2game-nihlathak-ai-overseer-whip-scan-6fcc7580-113c.md` | `582d1ea0`, `09cb65c2` | `a5g3-kernel-parity-113c.test.ts` |
| **12** | A5G3 (`#2083`) | `D2Game:0x6FC53BE5` (`QUESTS_AppendQuestTimer` dispatcher): sweep all 21 quest-timer callbacks (adding `0x6FC79CD0` A5Q4 state 4 and `0x6FC83D20` A1Q3) and throw loudly on unknown callbacks rather than silently re-arming. | `kb/quests/d2game-quest-timer-callbacks-113c.md` | `582d1ea0`, `09cb65c2` | `a5g3-kernel-parity-113c.test.ts` |
| **13** | A5G3 (`#2083`) | Stat-list `fpRemove` hook sweep: dispatch `0x6FC2C000` (Impregnate -> Pain Worm), `0x6FC8A900`, `0x6FC8A930`, and `0x6FCEB1A0`. | `kb/stats/d2game-statlist-fpremove-callbacks-113c.md` | `582d1ea0`, `09cb65c2` | `a5g3-kernel-parity-113c.test.ts` |
| **14** | A5G4 (`#2084`) | `D2Game:0x6FD0CC90` (`PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c`): port the 4 save-load stat fix-up writes (gold/stash-gold cap reset, stamina refill, and `nextexp` stat `0x1e = D2Common.#10399(class, baseLevel)`) and invoke on non-adopted player join in `D2gsKernelBridge113c` so Ancients XP reward (`0x6FC7BF70`) triggers authentic L40->L41 level-up. | `kb/save/d2game-save-load-nextexp-fixup-6fd0cc90-113c.md` | `498b0028` | `a5g4-kernel-parity-113c.test.ts` |

*(Plus `K8b-5` `#2082` `b8e591ef`: corrected `a5q3-find-anya` milestone ground truth in `kb/quests/d2game-quest-item-grant-pickup-113c.md` — `Obj 558` `OperateFn 67` `0x6FC7CD50` + scroll `0x4EA3` `0x6FC7FAC5` advances per-game `fState=4` and sends `S2C 0x5D 21 00 03` without writing `w37` bit 4 — moving `a5q3-find-anya` to Option A `S2C 0x5D` evidence with regression tests in `tests/oracle/k8b/a5g2-parity-113c.test.ts`.)*

---

## 5. Evidence-Backed Scope Boundaries & Normal-Difficulty Accounting

### 5.1 Three Normal-Unspawnable `Levels.txt` Classes (`575`, `580`, `605` in `L110`)

`Levels.txt` / `Levels.bin` lists `244` distinct non-NPC monster classes across `L1..L132` (`mon1..10 ∪ umon1..10`), of which **`241 / 241` (`100.00%`) Normal-spawnable classes** are observed in zero-divergence F3+ real-DLL traces (`241 / 244 = 98.77%` raw MPQ denominator). The sole 3 unobserved rows are in `L110` Bloody Foothills:

- **`575:sk_archer6`** (Burning Dead Archer — `L110` `mon5`/`nmon5`, `L111` `nmon5` only)
- **`580:bighead6`** (Slayer — `L110` `mon7`, `L116` `nmon4`, `L118` `nmon10` only)
- **`605:quillrat6`** (Quill Bear — `L110` `mon6`/`nmon6` only)

**Binary, MPQ, DS1, & Empirical Proof (`kb/monsters/a5-l110-normal-monden0-113c.md`)**:
1. `Levels.bin` record `110` sets **`dwMonDen[Normal] = 0`** (`dwMonDen[NM] = 650`, `dwMonDen[Hell] = 650`) and **`bNumUMon = 0`** (`umon1..10` empty).
2. `D2Game:0x6FC66D0E` (`REGPOP_CanPopulateRoom`) returns `0` immediately when `pMonReg->dwMonDen == 0`, skipping random room population (`0x6FC67A20`) for every room in Normal `L110`.
3. Exhaustive audit of all 15 `L110` DS1 files (`LvlPrest 865..879`) confirms zero `place_unique_pack`, `place_champion`, or `place_group*` entries; `0x6FC67CF0` hardcodes only `529:deathmauler1` (`place_impgroup`) and `453:minion1` (`place_miniongroup`), alongside fixed presets Shenk (`479`), Dac Farren (`494`), catapults (`499`), spotters (`518`), and Barbarians (`522`).
4. `tools/oracle/act-catalog-schema.ts` encodes this via `NORMAL_UNSPAWNABLE_LEVELS_TXT_MONSTER_IDS_BY_SCOPE` (`5: new Set([575, 580, 605])`), keeping the raw `52` / `244` MPQ denominators transparent while rejecting any catalog cell that falsely claims `575`, `580`, or `605` in Normal (`tests/oracle/k8b/a5g5-kernel-parity-113c.test.ts` and `tests/oracle/play/act-catalog.test.ts`).

### 5.2 Nihlathak's Halls (`L122..L124`) `umon` Reachability & `545:baaltaunt` DS1 Resolution

- **Disassembly & DS1 Audit (`kb/monsters/a5-nihlathak-halls-normal-umon-reachability-113c.md`, pinned in `tests/oracle/k8b/a5-l124-place-champion-umon-113c.test.ts`)**: `Levels.txt` `umon` has two Normal consumers via `MONSTER_ChooseMonsterClass` (`0x6FCFF4A0`): (1) per-room elite roll `0x6FCFF080` gated by `MonUMin`/`MonUMax`, and (2) DS1 preset spawner `0x6FC67CF0` for `place_unique_pack` / `place_champion` with no `MonUMin`/`MonUMax` gate. Because `L122`/`L123` have `MonUMin = MonUMax = 0` in Normal AND zero `place_champion`/`place_unique_pack` DS1 presets, `545:baaltaunt` cannot spawn via `L123` `umon3` (whereas `L124`'s `NihlE/N/S/W.ds1` each carry one `place_champion` rolling `[458, 472, 546]`).
- **Authentic Normal Reachability of `545:baaltaunt` (`kb/quests/a5g5-worldstone-baal-taunt-113c.md`)**: All 8 `Act 5 - Baal Prev NEW/NSE/NSW/SEW` DS1 variants (`LvlPrest Def 1074..1077`, `baal*up01/02.ds1`, used as `Warp 81` entrance rooms in `L128`, `L129`, and `L130`) carry an unconditional direct `MonPreset` index `29` (`545:baaltaunt`, `killable = 0`) preset. `545:baaltaunt` is registered in `PRESET_BOSS_HOME_LEVELS_BY_SCOPE[5]` for `[128, 129, 130]` and verified directly in zero-divergence F3+ `a5g5-*` real-DLL traces (`97ec8814` / `#2085`).

### 5.3 Out-of-Scope Hell-Only Levels & Nightmare/Hell Monster Pools

- **Hell-Only Pandemonium Event (`L133..L136`)**: `L133` Matron's Den, `L134` Forgotten Sands, `L135` Furnace of Pain, and `L136` Uber Tristram are Hell-difficulty-only (`EXCLUDED_HELL_ONLY_LEVEL_IDS = [133, 134, 135, 136]`), accounting for the `4`-level difference between `132 / 132` (`100.00%`) Normal playable levels and `132 / 136` (`97.06%`) global `Levels.txt`.
- **Nightmare/Hell Guest Pools (`nmon1..10`)**: Excluded from Normal-difficulty scope (`difficulty: 0`).

### 5.4 Comparison-Rule Integrity Audit & Deferred Follow-Ups

- **`ORACLE_INVISIBLE_S2C_OPCODES`**: Never widened during `[K8b]` (unchanged since K7).
- **Single New Padding Normalizer (`kb/network/d2game-s2c-21-update-skill-padding-6fcad5f0-113c.md`)**: `S2C 0x21` (`UpdateSkill`, 12B, `D2Game:0x6FCAD5F0`) allocates `sub esp, 0xc` and writes bytes `+0..+0xA` only; byte `+0xB` is uninitialized MSVC 6.0 stack residue unread by `D2Client:0x6FB5C910` (all 7 call sites swept) and is masked symmetrically on both sides in `normalizeLockstepPacket` (`tools/oracle/import-play-recording.ts`), pinned by `tests/oracle/k8b/a5g2-parity-113c.test.ts` and `tests/oracle/k8b/a5g3-kernel-parity-113c.test.ts`.
- **Documented Exceptions**: **`0`** across all `143` recordings.
- **Deferred Hardening Tracked**: Gitea `#2094` (non-blocking review follow-up from `K8b-6` `#2083` covering additional `fpRemove` callback test depth and minor cleanup).

---

## 6. Reproducible Final Verification Commands

```bash
# 1. Typecheck across all 7 TypeScript project configs (0 errors)
npm run typecheck

# 2. Architectural boundaries & all sharded Normal play-recording suites (Acts 1-5 + Cow + Manual)
npx vitest run tests/arch/boundaries.test.ts tests/oracle/play/

# 3. Full Vitest suite
npx vitest run

# 4. Zero-divergence cluster check across all 143 manual + bot recordings (0 clusters, 0 exceptions)
npx tsx tools/oracle/cluster-play-divergences.ts --both --json

# 5. Live 4-dimension Normal coverage, K7 baseline, VA-trace, and docs/oracle/coverage.md sync check
npx tsx tools/oracle/report-parity-metrics.ts --check

# 6. Tier 3 real-DLL function coverage floor (>= 3,516 / 4,810 = 73.10%) and VA-trace AST audit (0 violations)
python3 -B tools/oracle/k6/audit-dll-coverage.py
python3 -B tools/oracle/callgraph/instrument-va-trace.py --check --json
```
