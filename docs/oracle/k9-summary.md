# `[K9]` Real-1.13c-DLL Full Parity, Gate Hardening & Complete Coverage — Milestone `#41` Closure Summary (`#2110`)

> **Milestone**: `[K9]` Real-1.13c-DLL Full Parity, Gate Hardening & Complete Coverage — 7 Classes, NM/Hell, Ubers & Multiplayer (Milestone `#41`, **20 / 20 issues**: `#2090`–`#2092`, `#2094`–`#2110`)
> **Commit Range**: Post-K8b Closeout (`3148e472` / `#2086`, 2026-12-09) -> `#2108` (`b939a87b`, 2026-12-12; `72` commits = `68` K9 commits across 19 issues + `4` non-K9 commits on `main`) + `#2110` (`HEAD`, this closing change)
> **Ground Truth**: Diablo II: Lord of Destruction v1.13c binaries (`D2Game.dll` base `0x6FC20000`, `D2Common.dll` base `0x6FD50000`, `D2Client.dll`, `D2Net.dll`, `Fog.dll`) and shipped v1.13c MPQs (`samples/d2/`), executed via rootless headless Wine (`tools/oracle/run-headless-oracle.sh` / `d2host-113c.exe` + `d2host-113c-oof.exe`)
> **Live Reproducible Metrics**: `docs/oracle/coverage.md` §10 (`npx tsx tools/oracle/report-parity-metrics.ts --check`) · Tier 3 INT3 Audit (`python3 -B tools/oracle/k6/audit-dll-coverage.py --check-floor`)

---

## 1. Executive Summary

Milestone **`[K9]`** completes all **20 issues** across **Phase 1 (12 P0 hardening, save-load, out-of-frame S2C, full 7-class skill, core economy, and quest-guard issues)** and **Phase 2 (8 P1/P2/P3 multi-difficulty, NM/Hell ruleset, Act 5 guest monster, Hell Pandemonium/DClone, multi-client 2+ player, Tier 3 INT3 DLL coverage + K6 replay, Classic/Hardcore long-tail, and oracle tooling scaling issues)**.

Over the 19-issue delta `3148e472..b939a87b` (`1,004` files changed, `+82,076 / -12,310` lines) plus `#2110` tooling and closure docs, the real-1.13c-DLL verification suite expanded from Normal-only 5-class Single-Player parity to **all 7 classes, all 3 difficulties (`Normal`/`Nightmare`/`Hell`), `/players 1/4/8`, Classic + Expansion, Softcore + Hardcore (incl. 2-client HC loot consent), 2-client Multiplayer, 100% of `Levels.txt` (`L1..L136`), zero-drop out-of-frame S2C capture, full-snapshot per-frame state verification, and `85.84%` real-DLL Tier 3 INT3 function coverage — with `0` divergences, `0` exceptions, and `0` VA-trace violations**.

### Headline Live-Verified Outcomes

- **Tier 1 — 100.00% Lockstep Across All `230 / 230` Manifest Recordings (`457,634` F3+ Frames)**:
  - **Manual Suite**: `13 / 13` (`100.00%`) zero-divergence — `20,596 / 20,596` F3+ frames (`1,480` C2S inputs).
  - **Bot Suite (33 Groups: 23 Normal + 10 K9)**: **`217 / 217` (`100.00%`)** zero-divergence — **`437,038 / 437,038`** F3+ frames (`76,929` C2S inputs; `130` Normal-catalog cells = `347,688` frames + `87` new K9 recordings = `+89,350` frames).
  - **Combined Manifest Corpus**: **`230 / 230` (`100.00%`)** zero-divergence, **`457,634 / 457,634` (`100.00%`)** F3+ frames, **`78,409`** C2S inputs, **`0` divergence clusters**, **`0` unrun catalog cells**, **`0` documented exceptions** (`cluster-play-divergences.ts --both --json`).
  - **Zero-Drop Out-of-Frame S2C Capture (`231 / 231` Pairs = `230` Manifest + `play-town-walk`)**:
    - `226` single-client pairs: **`31,558`** F3+ `s2cPost` packets (`0x95`: 22,539, `0x96`: 4,667, `0x1A`: 2,439, `0x1B`: 1,065, `0x18`: 814, `0x1C`: 14, `0x1E`: 9, `0x19`: 5, `0x1F`: 4, `0x1D`: 2) + **`514`** Frame-2 `0x6FCEC030` join-sync packets (`0x95`: 226, `0x1C`: 220, `0x1F`: 57, `0x1E`: 7, `0x19`: 2, `0x1B`: 2) + `1` F2 `s2cPost` — **`0` dropped packets**.
    - `5` multi-client (2-player) pairs (`4` `K9-MP` + `1` `K9-LONG` HC loot, `8,687` F3+ frames): **`592`** post-join `s2cPostByClient` packets (`0x95`: 283, `0x96`: 234, `0x1A`: 56, `0x18`: 15, `0x19`: 2, `0x1D`: 1, `0x1E`: 1) — **`0` dropped packets** on both clients.
    - *(Note: all 7 pre-Frame-2 `#2097`-domain `s2cPre` join-burst classes originally deferred under K9 Option B were subsequently **CLOSED in `#2111`** with strict packet-for-packet equality across all committed OOF pairs — see §7.1.)*
  - **Full-Snapshot State Probe (`#2095`)**: Every F3+ frame compares full `t0`/`t1` (`level` + `stat0..15`), `t3` missiles, `t4` items + stat triples, `gs` game RNG seed, `st` active states, `dot`, and `dmg` events (up from 7-column `t0`/`t1` in K8b).
- **Tier 2 — Live Content & Protocol Coverage (Zero-Divergence F3+ Traces Only)**:
  - **Levels**: Normal `132 / 132` (`100.00%`) · **Global `136 / 136` (`100.00%`)** (including Hell Pandemonium `L133` Matron's Den, `L134` Forgotten Sands, `L135` Furnace of Pain, `L136` Uber Tristram!).
  - **Monsters (Zero Town NPCs — `59` NPC rows excluded from `703` enabled; `48` observed town NPCs excluded)**:
    - Normal `Levels.txt` Union: **`244 / 244` (`100.00%`)** *(the 3 Normal-unspawnable `L110` classes `575, 580, 605` are now also captured in NM/Hell guest pools!)*.
    - Preset / Scripted Bosses: **`23 / 23` (`100.00%`)**.
    - **Act 5 NM/Hell Guests (`#2105`)**: **`150 / 150` (`100.00%`)** (`nmon` `143/143` incl. `L110 [575, 580, 605]` `3/3`, guest minions `7/7` `[642..644, 671, 672, 699, 700]`, active levels `20/20`).
    - **Pandemonium / DClone (`#2106`)**: **`31 / 31` (`100.00%`)** classes, **`4 / 4`** Hell levels (`L133..L136`), **`7 / 7`** bosses seen & killed (`333, 704..709`), **`11 / 11`** summons (`710, 711, 725..733`), **`4 / 4`** `MonAI[144..147]`.
    - **Global Enabled Non-NPC (`MonStats.txt`)**: **`522 / 644` (`81.06%`)** (`+176` classes / `+27.33 pp` vs K8b!).
    - **`MonAI.txt`**: **`135 / 144` (`93.75%`)** used rows (`127 / 134 = 94.78%` non-NPC; Expansion AI `11 / 11 = 100.00%`; Expansion summon/trap classes `18 / 18 = 100.00%`).
  - **Skills (`7 / 7` Classes — `100.00%` of Every Selectable & Active Skill, `0` Unattributed Casts)**:
    - Classic 5-Class (`/150`): **`127 / 150` (`84.67%`)** selected (**`127 / 127 = 100.00%`** selectable) · **`107 / 150` (`71.33%`)** cast (**`107 / 107 = 100.00%`** active).
    - LoD 7-Class (`/210`): **`184 / 210` (`87.62%`)** selected (**`184 / 184 = 100.00%`** selectable) · **`164 / 210` (`78.10%`)** cast (**`164 / 164 = 100.00%`** active; remaining `26` are non-selectable passives, `20` are Paladin right-hand auras). All `Skills.txt` incl. generic: `185` selected / `166` cast (`3,121` select / `11,231` cast packets).
  - **Quests**: **`27 / 27` (`100.00%`)** full chains + Cow Portal PASS (**`84 / 84 = 100.00%`** milestones; all `18` previously unsourced milestones audited across 391 `QUESTRECORD` sites in `#2102` -> `2` migrated to sourced `kb/` bitmasks, `16` proven no-direct-bit; `+5` quest edge-guard recordings).
  - **Protocol Opcodes (Zero-Divergence F3+ incl. OOF)**:
    - Functional **C2S**: **`81 / 82` (`98.78%`)** (SP `79 / 80 = 98.75%`; sole uncovered: `0x22`).
    - Observable F3+ **S2C**: **`110 / 122` (`90.16%`)** (SP `104 / 114 = 91.23%`; `0x16` & `0x8F` additionally verified by dedicated `#2098` OOF probes).
- **Tier 3 — Real-DLL INT3 Coverage (`85.84%`, `+12.74 pp`) & Full `34 / 34` K6 Lockstep Replay (`#2108`)**:
  - **K6 Replay Coverage**: **`34 / 34`** golden scenarios replayed (`23 -> 34`, adding all 3 `k6-s2c` + 8 `k6-s4` scenarios; **`37,930`** total strict horizon frames / `37,862` stepped F3+ frames, **`0`** F3+ runtime gaps). Pre-boot F1..F2 exemptions pruned **`1,498 -> 1,008`** entries (**`304 -> 194`** unique VAs, `0` unused).
  - **Tier 3 Scenario-Only INT3 Function Coverage**: `3,516 / 4,810` (`73.10%`) -> **`4,129 / 4,810` (`85.84%`)** (**`+613`** net-new real-DLL functions from `230` zero-divergence `k9-coverage/` traces; `D2Common`: **`1,370 / 1,479 = 92.63%`** [`+48`], `D2Game`: **`2,759 / 3,331 = 82.83%`** [`+565`]). Regression floor locked at **`>= 4,089 / 4,810 (85.00%)`**.
  - **VA-Trace Integrity**: **`ok: true`**, `2,969` audited files (`159` `d2kern`, `103` `tools-oracle`, `1,660` `harness`), `4,804 / 4,804` bound symbols, **`4,810 / 4,810`** unique legitimate VAs, **`0` violations**, `24` pinned runner files, `271` `bridge-driver.ts` kernel symbols.
- **Tooling Scaling & Direct-Git Storage (`#2110`)**:
  - **Wine Prefix Pooling (`--pool-wine-prefixes`)**: Unified `stop_wineserver()` (`-k` + bounded `timeout 10 -w` -> `-k9` + `timeout 2 -w`) and symlink-safe pre-/post-run `scrub_prefix_state()` in `run-headless-oracle.sh`, shared `tools/oracle/wine-prefix-pool.ts`, wired into `run-bot-parity-batch.ts` (composing cleanly with `#2108` `--cover`) and `bench-headless-oracle.ts`. Fresh post-`#2106+#2108` benchmark confirms **`52 / 52` (`13/13` × 4 modes) raw SHA-256 byte-for-byte identity**, **`0` leaked prefix dirs**, **`1.28×` incl. seed / `1.60×` excl. seed** speedup at `c=4` (`-44.1%` per-recording overhead; **`3.56×` incl. / `4.42×` excl. vs ephemeral `c=1`**), and **`100%` raw byte-identical `cover.ndjson`** with `0` cross-recording bleed on live sequential pooled `--cover` runs.
  - **Composable `rerecord-play-recordings.ts` Filters**: `--group <G1[,G2,...]>` (strict `ALL_BOT_RECORDING_GROUP_IDS`), `--difficulty <0|1|2>`, and `--class <0..6>` (`.d2s` `+0x28`, incl. multi-client Client 1).
  - **Direct-Git Storage Decision (R2)**: Keep **100% of fixtures directly in Git — NO Git LFS, NO external mirror** (`play/` = `88.79 MiB` raw / `35.13 MiB` Git disk decompressing to `2.21 GiB`, `59.18×` gzip ratio; `k9-coverage/` = `1.21 MiB` for 230 files; entire K9 19-issue Git delta = `54.83 MiB` compressed).

---

## 2. Full Cross-Milestone Trajectory (`Post-K7` -> `Post-K8a` -> `Post-K8b` -> `Post-K9`)

*(K7 / K8a / K8b columns grounded in `docs/oracle/k8b-acts4-5-cow-summary.md` & `docs/oracle/k8a-acts2-3-summary.md`; Post-K9 column pulled directly from live `report-parity-metrics.ts --json`, `audit-dll-coverage.py --json --check-floor`, `cluster-play-divergences.ts --both --json`, `collect-play-coverage.ts --check --json`, and `instrument-va-trace.py --check --json`.)*

### 2.1 Master Progression Table

| Tier & Metric | Post-K7 (`1b9d05e2`) | Post-K8a (`0f2f9ae7` / `#2077`) | Post-K8b (`3148e472` / `#2086`) | **Post-K9 (`b939a87b` + `#2110`)** | K9 Delta vs K8b |
|---|---:|---:|---:|---:|---|
| **T1 — Manifest Zero-Div Recordings** | `41 / 41` | `99 / 99` | `143 / 143` | **`230 / 230` (`100.00%`)** | **`+87`** bot recs (`13` manual + `217` bot; `0` div/blk/exc) |
| **T1 — Combined F3+ Matched Frames** | `67,837` | `230,189` | `368,284` | **`457,634 / 457,634` (`100.00%`)** | **`+89,350`** (`6.75×` vs K7) |
| **T1 — OOF S2C Capture Pairs / Dropped** | in-frame only | in-frame only | in-frame only | **`231 / 231` · `0` dropped** | **`+32,150`** post-join OOF pkts (`31,558` SP + `592` MP) + `514` F2 sync |
| **T1 — State Probe Depth (F3+)** | 7-col `t0/t1` | 7-col `t0/t1` | 7-col `t0/t1` | **Full snapshot (`t0/t1/stat0..15/t3/t4/gs/st/dot/dmg`)** | Closed unchecked state blind spot (`#2095`) |
| **T1 — Multi-Client (2-Player) Recordings** | `0` | `0` | `0` | **`5` (`8,687` F3+ frames, `0` div)** | **`+5`** (`4` `K9-MP` + `1` `K9-LONG` HC loot) |
| **T2 — Normal Playable Levels (`L1..L132`)** | `39 / 132` (`29.55%`) | `102 / 132` (`77.27%`) | `132 / 132` (`100.00%`) | **`132 / 132` (`100.00%`)** | Preserved (`6/6` scopes `requireComplete: true`) |
| **T2 — Global Levels (`L1..L136`)** | `39 / 136` (`28.68%`) | `102 / 136` (`75.00%`) | `132 / 136` (`97.06%`) | **`136 / 136` (`100.00%`)** | **`+4`** (`L133..L136` Hell Pandemonium!) |
| **T2 — Normal `Levels.txt` Monsters Union** | `56 / 244` (`22.95%`) | `170 / 244` (`69.67%`) | `241 / 244` (`98.77%`) | **`244 / 244` (`100.00%`)** | **`+3`** (`L110` `[575,580,605]` via NM/Hell guests) |
| **T2 — Preset / Scripted Bosses** | `5 / 23` (`21.74%`) | `13 / 23` (`56.52%`) | `23 / 23` (`100.00%`) | **`23 / 23` (`100.00%`)** | Preserved (`+7/7` Uber/DClone kills below) |
| **T2 — Act 5 NM/Hell Guest Monsters** | — | — | `0` NM/Hell recs | **`150 / 150` (`100.00%`)** | **`+150`** (`143` `nmon` + `7` minions, `20/20` lvls) |
| **T2 — Pandemonium / DClone (Hell)** | — | — | `0` | **`31 / 31` cls · `7/7` kills · `11/11` sum · `4/4` AI** | Full `L133..L136` + DClone `333` (`#2106`) |
| **T2 — Global Enabled Non-NPC Monsters** | `77 / 644` (`11.96%`) | `222 / 644` (`34.47%`) | `346 / 644` (`53.73%`) | **`522 / 644` (`81.06%`)** | **`+176` (`+27.33 pp`)** (`48` town NPCs excl.) |
| **T2 — `MonAI.txt` (Used / Non-NPC)** | — | — | — *(not tracked)* | **`135 / 144` (`93.75%`) · `127 / 134` (`94.78%`)** | Exp AI `11/11`, Exp summons `18/18`, Uber AI `4/4` |
| **T2 — Classic Skills (Sel / Cast of 150)** | `107 / 87` | `107 / 87` | `107 / 87` | **`127 / 107` (`100%` sel / `100%` active)** | **`+20` sel / `+20` cast** (`#2099`) |
| **T2 — LoD 7-Class Skills (Sel / Cast of 210)** | `107 / 87` (`5` cls) | `107 / 87` (`5` cls) | `107 / 87` (`5` cls) | **`184 / 164` (`100%` sel / `100%` active, `7/7` cls)** | **`+77` sel / `+77` cast** (`#2099`+`#2100`) |
| **T2 — Quests / Milestones (incl. Cow)** | `6/27` (`19/84`) | `18/27` (`57/84`) | `27/27` (`84/84`) | **`27/27` (`84/84`) + `5` edge guards** | `18` unsourced audited (`2` -> `kb/` masks, `16` proven) |
| **T2 — Functional C2S Opcodes (`/82`)** | — | — | — *(added in `#2101`)* | **`81 / 82` (`98.78%`)** *(SP `79/80`)* | Only `0x22` uncovered |
| **T2 — Observable F3+ S2C Opcodes (`/122`)** | — | — | — *(added in `#2101`)* | **`110 / 122` (`90.16%`)** *(SP `104/114`)* | `0x16` & `0x8F` also verified via OOF probes |
| **T2 — Difficulties / `/players` / Modes** | Normal `/p1` | Normal `/p1` | Normal `/p1` | **N/NM/H · `/p1,4,8` · Classic · HC · 2P MP** | Full ruleset matrix (`#2103,#2104,#2107,#2109`) |
| **T3 — K6 Lockstep Replay Scenarios** | `23 / 34` | `23 / 34` | `23 / 34` | **`34 / 34` (`37,930` horizon frames, `0` F3+ gap)** | **`+11`** (`3` `k6-s2c` + `8` `k6-s4`); preboot `1,498->1,008` |
| **T3 — Real-DLL INT3 Coverage (`/4,810`)** | `3,516` (`73.10%`) | `3,516` (`73.10%`) | `3,516` (`73.10%`) | **`4,129 / 4,810` (`85.84%`)** | **`+613` (`+12.74 pp`)**; floor `>= 4,089 (85.00%)` |
| **T3 — VA-Trace Integrity / Violations** | `4,810` / `0` | `4,810` / `0` | `4,810` / `0` | **`4,810 / 4,810` · `0` violations** | `2,969` files, `24` pinned runners, `271` bridge syms |

*Supplemental Quest S2C Packet Totals (Zero-Divergence F3+)*: `0x28`=`489`, `0x29`=`91`, `0x5D`=`176`, `0x50`=`31`, `0x52`=`377`, `0x61`=`5`, `0x89`=`26`, `0x03`=`13`.

### 2.2 Per-Class Skill Coverage (`7 / 7` Classes — `100.00%` Selectable & Active)

| Class (`+0x28` ID) | Total Rows | Passive (Non-Selectable) | Selectable / Verified | Active Castable / Verified | Notes |
|---|---:|---:|---:|---:|---|
| Amazon (`0`) | 30 | 6 | **`24 / 24`** | **`24 / 24`** | `+10` Bow skills added in `#2099` (`k9-ama-bow-skills`) |
| Sorceress (`1`) | 30 | 4 | **`26 / 26`** | **`26 / 26`** | Complete (`3` manual + bot suites) |
| Necromancer (`2`) | 30 | 3 | **`27 / 27`** | **`27 / 27`** | Complete incl. Iron Golem `kf` save-load (`#2091`) |
| Paladin (`3`) | 30 | 0 | **`30 / 30`** | **`10 / 10`** | `20` right-hand auras selected (non-cast); `+9` Combat added in `#2099` |
| Barbarian (`4`) | 30 | 10 | **`20 / 20`** | **`20 / 20`** | `+1` Double Throw added in `#2099` (`k9-bar-double-throw`) |
| Druid (`5`) | 30 | 1 | **`29 / 29`** | **`29 / 29`** | All 3 trees + summons (`#2100`, 3 recordings) |
| Assassin (`6`) | 30 | 2 | **`28 / 28`** | **`28 / 28`** | All 3 trees + traps/shadows (`#2100`, 3 recordings) |
| **LoD 7-Class Total** | **210** | **26** | **`184 / 184` (`87.62%` raw)** | **`164 / 164` (`78.10%` raw)** | Plus generic `1` selected / `2` cast -> `185 / 166` of `357` `Skills.txt`; `0` unattributed |

### 2.3 Difficulty, `/players` & Ruleset Matrix (Manual ∪ Bot, Zero-Divergence F3+)

| Difficulty (`difficulty`) | Zero-Div Recordings | F3+ Frames | Distinct Levels | Distinct Non-NPC Monsters | Covered `playersX` | Special Modes Verified |
|---|---:|---:|---:|---:|---|---|
| Normal (`0`) | 176 | 423,988 | 132 | 373 | `1`, `4`, `8` | Classic Act 4 (`k9-long-classic-a4-diablo`), HC Death (`k9-long-hardcore-death`), 2P HC Loot (`k9-long-hardcore-party-loot`), 4× 2P MP (`K9-MP`), Lv1 natural curve `/players 8`, Bone Prisons & Traps |
| Nightmare (`1`) | 24 | 13,241 | 28 | 141 | `1` | `-40` resist penalty, immunities/caps/death XP/boss affixes (`K9-RULES`), Act 5 NM guests (`K9-A5NMH`) |
| Hell (`2`) | 30 | 20,405 | 34 | 174 | `1` | `-100` resist penalty, immune breaking/Static 50%/leech 1/3/Chill/Hellforge (`K9-RULES`), Act 5 Hell guests (`K9-A5NMH`), Pandemonium `L133..L136` + DClone `333` (`K9-UBERS`) |
| **Combined Union** | **230** | **457,634** | **136 / 136** | **522 / 644** | `/p1` (227), `/p4` (1), `/p8` (2) | **All `230/230` zero-divergence** |

### 2.4 Tier 3 Real-DLL INT3 Coverage Breakdown (`audit-dll-coverage.py --check-floor`)

#### Source Breakdown (INT3 Entry Hits; Zero-Divergence Coupled)

| Source | Files | `D2Common` (`/1,479`) | `D2Game` (`/3,331`) | Combined (`/4,810`) | Pct |
|---|---:|---:|---:|---:|---:|
| `k1..k4` baseline | 19 | 838 | 887 | 1,725 | `35.86%` |
| `k6*` (`k6`, `k6-s2`, `k6-s2c`, `k6-s3`, `k6-s4`) | 34 | 1,322 | 2,174 | 3,496 | `72.68%` |
| `k1..k6` combined (Pre-K9 baseline) | 53 | 1,322 | 2,194 | 3,516 | `73.10%` |
| `k9-coverage` (230 zero-div play recordings) | 230 | 1,368 | 2,709 | 4,077 | `84.76%` |
| **Combined (`k1..k6 ∪ k9-coverage`)** | **283** | **1,370 (`92.63%`)** | **2,759 (`82.83%`)** | **4,129** | **`85.84%`** |
| *Net-new from `k9-coverage` over `k1..k6`* | *+230* | *+48* | *+565* | *+613* | *+12.74 pp* |

*Regression Floor*: **`>= 4,089 / 4,810 (85.00%)`** — **PASS** (`+40` functions / `+0.84 pp` headroom). Emitter-combined verification remains `4,810 / 4,810` (`1,479` `D2Common` + `3,331` `D2Game`, `0` unhit).

#### `D2Game.dll` 9-Subsystem Scenario-Only INT3 Coverage (`Pre-#2108` vs `Post-K9`)

| Subsystem | Total | Pre-`#2108` (`k1..k6`) | Post-K9 Executed | Delta | Uncovered | Pct |
|---|---:|---:|---:|---:|---:|---:|
| `C2S` | 80 | 77 | **79** | `+2` | 1 | `98.8%` |
| `Combat/SUnitDmg` | 336 | 282 | **310** | `+28` | 26 | `92.3%` |
| `MonAI` | 343 | 242 | **313** | `+71` | 30 | `91.3%` |
| `Skills` | 472 | 353 | **416** | `+63` | 56 | `88.1%` |
| `Items/Cube/Trade` | 310 | 217 | **257** | `+40` | 53 | `82.9%` |
| `Party/Player/Client` | 416 | 252 | **337** | `+85` | 79 | `81.0%` |
| `Quests` | 887 | 477 | **693** | `+216` | 194 | `78.1%` |
| `Missiles` | 148 | 77 | **113** | `+36` | 35 | `76.4%` |
| `DRLG/Room/SUnit` | 339 | 217 | **241** | `+24` | 98 | `71.1%` |
| **`D2Game.dll` Total** | **3,331** | **2,194** | **2,759** | **`+565`** | **572** | **`82.83%`** |
| **`D2Common.dll` Total** | **1,479** | **1,322** | **1,370** | **`+48`** | **109** | **`92.63%`** |
| **Grand Total** | **4,810** | **3,516** | **4,129** | **`+613`** | **681** | **`85.84%`** |

#### K6 Golden Replay Horizons (`34 / 34` Scenarios — `0` F3+ Runtime Gaps)

| Suite | Scenarios | Sum `strict` Horizon | Sum Stepped (F3..strict) | Pre-Boot F1..F2 Entries | Notes |
|---|---:|---:|---:|---:|---|
| `k6` | 7 | 2,275 | 2,261 | 198 *(was 489)* | Existing |
| `k6-s2` | 8 | 6,985 | 6,969 | 384 *(was 641)* | Existing |
| `k6-s3` | 8 | 22,193 | 22,177 | 189 *(was 368)* | Existing |
| `k6-s2c` *(new in `#2108`)* | 3 | 1,370 | 1,364 | 27 | `act1-repair-merc-intro` (660), `act5-evilhut` (270), `nm-merc-expword` (440) |
| `k6-s4` *(new in `#2108`)* | 8 | 5,107 | 5,091 | 210 | `act1-forgotten-tower-crawl` (1,040), `act3-ruined-temple-crawl` (556), `act5-frigid-highlands-combat` (463), `barb-corpses-throw-procs` (550), `combat-procs-necro-events` (860), `death-corpse-c2s-tomes-craft` (710), `world-act12-drlg-eclipse` (447), `world-act35-drlg-quests` (481) |
| **Total** | **34** | **37,930** | **37,862** | **1,008** (`591` D2Common + `417` D2Game; `194` unique VAs) | Down from `1,498` entries / `304` unique VAs across 23 scenarios; `0` unused; frozen in `K6_PREBOOT_EXEMPTIONS_FREEZE_113C` |

### 2.5 Active Automated Parity Gates

1. **`report-parity-metrics.ts --check`** (5 integrated checks + Tier 3 floor):
   - `docs/oracle/coverage.md` live metrics sync (`--check PASS`)
   - **K7 Baseline Floor**: `41` baseline recordings zero-div, Act 1 `38/38` lvls, `6/6` quests (`19/19` milestones), `56/56` monsters + `5/5` preset bosses, skills `>= 107` sel / `>= 87` cast; plus all 6 Normal scopes locked `{ requireComplete: true }` (`130/130` cells)
   - **Act 5 NM/Hell Guest Gate**: `150/150` required guests (`143/143` `nmon`, `L110 [575,580,605] 3/3`, `7/7` minions), `20/20` levels (`NM=24, Hell=30`)
   - **Pandemonium / DClone Gate**: `4/4` levels (`L133..L136`), `31/31` classes, `7/7` boss kills, `11/11` summons, `4/4` `MonAI[144..147]` (`Hell=30`)
   - **VA-Trace Integrity**: `ok: true`, `0` violations
   - **Tier 3 DLL Coverage Floor (`assertDllCoverageFloor`)**: `>= 4,089 / 4,810 (85.00%)`
2. **`audit-dll-coverage.py --check-floor`**: validates `k1..k6 ∪ k9-coverage` INT3 coverage `>= 4,089 (85.00%)` and exact `681` `scenario-unreached.json` registration (`0` unregistered).
3. **`collect-play-coverage.ts --check --json`**: enforces deterministic gzip headers (`flg=0x00, mtime=0`), `otherThreadHits === 0`, 1-to-1 sync with the `230` zero-divergence manifest recordings, and `0` orphan files.
4. **`cluster-play-divergences.ts --both --json`**: verifies `0` active clusters, `0` diverged/blocked, `0` exceptions across all `230` recordings.
5. **`instrument-va-trace.py --check --json` & `audit-va-trace-ast.mjs --mode check`**: audits all `2,969` files, `4,804` bound symbols / `4,810` unique VAs, `24` SHA-256-pinned runner files, and `8` driver transitive-symbol pins (`bridge-driver.ts`: `271` symbols).
6. **Out-of-Frame S2C & Multi-Client Lockstep Census**: `tests/oracle/k9/out-of-frame-s2c-parity-113c.test.ts` pins exact packet-count conservation on all `226` SP + `5` MP = `231` OOF pairs (`0` dropped) and all 7 open Frame-2 `s2cPre` classes.
7. **Dedicated K9 Suites**: `42` test files under `tests/oracle/k9/` (`40` pre-`#2110` + `2` `#2110` tooling-scaling Challenger suites, including `22` permanent independent Gate 2 Challenger / finding / adversarial suites) + `10` sharded K9 bot replay suites under `tests/oracle/play/play-bot-k9-*.test.ts`.

---

## 3. Complete 20-Issue Delivery Matrix (Milestone `#41`, `20 / 20`)

Every commit SHA below is verified against `git log --reverse 3148e472..b939a87b` (`68` K9 commits across `#2090`–`#2092` and `#2094`–`#2109`, plus `#2110` at `HEAD`).

### 3.1 Phase 1 — Hardening, Save-Load, Full Probe, OOF Capture & Core Coverage (12 P0 Issues, 34 Commits)

| # | Tag | Issue | Date | Commits (Count) | Verified SHA / Range | Key Deliverables |
|---:|---|---:|---|---:|---|---|
| 1 | `[K9-2]` | `#2096` | 2026-12-10 | 1 | `0311301a` | Unified `tools/oracle/lib/s2c-normalizer.ts`, narrowed `0x3E`/gold checks, added standalone `kb/network/` proofs for `0x22`, `0x26:05`, `0x2A`, `0x58` uninitialized stack padding. |
| 2 | `[K8b-fu]` | `#2094` | 2026-12-10 | 1 | `aac2837a` | Hardened `dispatchAiTargetCallback` & unified all 20 statlist `fpRemove` callbacks (eliminating silent allow-lists & `0x6FCBF7A0` double-fire) + behavioural tests for `0x6FC8A900`, `0x6FC8A930`, `0x6FCEB1A0`, `0x6FC83D20`. |
| 3 | `[K8a-fu]` | `#2090` | 2026-12-10 | 1 | `18df5e6a` | Ported `.d2s 0x7701` NPC intro flags load (`D2Game:0x6FD0B440`) before quest join + live `exportD2s()` round-trip (`0x6FD0B610`). |
| 4 | `[K8a-fu]` | `#2092` | 2026-12-10 | 2 | `fea39463..be38c2ed` | Moved saved left/right hand-skill assignment (`0x6FD0CC90 -> 0x6FCC2100`) before quest join (`0x6FC55090`); dropped forced F2 aura pulse & unlearned `baseLvl=0` skill synthesis. |
| 5 | `[K9-1]` | `#2095` | 2026-12-10 | 3 | `df504ab8..95ec89eb` | Expanded `createUnitStateProbe` to full snapshot fields (`level`, `stat0..15`, `t3`, `t4`, `gs`, `st`, `dot`, `dmg`) on all F3+ frames, fixed exposed kernel divergences, updated `singleplayer-fresh-join-order-113c.md` §11. |
| 6 | `[K9-5]` | `#2099` | 2026-12-10 | 1 | `70dd0f07` | K9 shard scaffold + `K9-SKILLS` (`3` recordings, `4,395` F3+ frames): `+20` Classic active skills (Ama Bow 10, Pal Combat 9, Bar Double Throw 1) -> **`127/127` selectable, `107/107` active Classic**. |
| 7 | `[K8a-fu]` | `#2091` | 2026-12-10 | 2 | `55b51f2d..299fb76a` | Loaded `.d2s` corpse (`0x6FD0CF30`), merc (`0x6FD0D960`, 3-field presence gate), `jf` merc items (`0x6FD0CBD0`), merc stat packets (`0x6FC68950`), and `kf` Iron Golem (`0x6FD0D880`) + live `exportD2s()` round-trip. |
| 8 | `[K9-6]` | `#2100` | 2026-12-10 | 2 | `e4054e99..ac2c746e` | `K9-EXP` (`6` recordings, `10,171` F3+ frames): Druid `29/29` + Assassin `28/28` -> **`184/184` selectable LoD (`7/7` classes)**, **`18/18` reachable Expansion summons/traps**, **`11/11` Exp MonAI** (`414, 429..431` proven unspawnable). |
| 9 | `[K9-3]` | `#2097` | 2026-12-10 | 4 | `7a0d63a2..91024670` | Aligned Frame-2 join-burst S2C suffix (`0x9C`/`0x9D` order, player init fields `+0x48`/`+0x4A`), tightened strict F2 gate to exact contiguous suffix equality, objdump-verified `kb/engine/d2game-frame2-join-burst-113c.md`. |
| 10 | `[K9-8]` | `#2102` | 2026-12-11 | 4 | `2ec6130d..9d045e3f` | Exhaustive 391-site `QUESTRECORD` audit of all `18` unsourced quest milestones (`2` migrated to `kb/` masks: `a2q2-transmute-staff` `0x0800`, `a2q4-drognan-jerhyn` `0x000C`; `16` proven no-direct-bit) + `K9-QUESTS` (`5` edge-guard recordings, `2,774` F3+ frames: Akara respec, Ancients lv15/TP-reset, Cow King lockout, Skip-Cain 100g ID). |
| 11 | `[K9-4]` | `#2098` | 2026-12-11 | 6 | `8e1b1eb5..79611ea1` | Dual-build OOF hook (`d2oracle-oof.dll` + `d2host-113c-oof.exe`, default snapshots byte-identical: `42` at `#2098`, `53` post-`#2108`), capturing `s2cPre`/`s2cPost` + Queue-0 `0x8F` + `PlayerPos` `0x16` probes; zero-drop cutover eliminating dropped F3+ `0x95/0x96/0x18..0x1F`; F2 `0x6FCEC030` Item A closed + Items B–H census-pinned. |
| 12 | `[K9-7]` | `#2101` | 2026-12-11 | 7 | `479401d8..7bc6fae0` | Pure C2S encoders + `K9-CORE` (`7` recordings, `10,205` F3+ frames: death/corpse, economy/belt/gold, merc A1–A5 hire/aura/level-up/reload, socket/runeword/cube, stats/walk/misc), live C2S/S2C protocol reporter, fixed merc-kill XP double-fire, level-up LIFO, zero-durability fall-through. |

### 3.2 Phase 2 — Multi-Difficulty, Guests, Ubers, Multi-Client, Tier 3 INT3, Long-Tail & Tooling (8 P1–P3 Issues, 34 Commits + `#2110`)

| # | Tag | Issue | Date | Commits (Count) | Verified SHA / Range | Key Deliverables |
|---:|---|---:|---|---:|---|---|
| 13 | `[K9-9]` | `#2103` | 2026-12-11 | 9 | `42318f3c..a3a2e572` | Headless `--players 1..8` (`D2Game.#10049`), live `exportD2s()` progression/statusFlags/Classic flag scrub, Classic/HC/NM/Hell save authoring (`8` NM/Hell saves), 6 Phase-2 group registrations, Difficulty/`playersX` matrix, `K9-DIFF` (`4` recordings, `4,160` F3+ frames: NM/Hell boot + `/p4` + `/p8`). |
| 14 | `[K9-10]` | `#2104` | 2026-12-12 | 4 | `dcad7f4a..77f7681b` | `K9-RULES` (`10` NM/Hell recordings, `10,887` F3+ frames): `-40`/`-100` resist penalties, immunities & breaking (`0x6FD22AB0`), Static Field/leech/chill caps, boss affixes, death XP penalty, NM/Hell Hellforge; fixed `0x6FCFE1B1`, `0x6FCFC0B0`, stamina vel, Hell immune hits. |
| 15 | `[K9-13]` | `#2107` | 2026-12-12 | 5 | `200b04d6..828f5a10` | Virtual `D2Net.dll` IAT router (`gameType=2`, `2..8` clients, `C2S 0x68->0x6C->0x6B`), per-client `s2c*ByClient` capture + `multi-client-replay.ts`, `K9-MP` (`4` 2-client recordings, `6,869` F3+ frames: party/XP/loot/TP, trade window, hostile/PvP/ear, chat/whisper/quest-share), C2S `0x6C`/`0x6B` `0x0E` cleanup & shell eval-exit fix. |
| 16 | `[K9-11]` | `#2105` | 2026-12-12 | 3 | `28381e0d..95a2b7a7` | `K9-A5NMH` (`37` NM/Hell recordings, `15,596` F3+ frames): **`150/150` Act 5 guest monsters** (`143/143` `nmon` incl. `L110 [575,580,605]`, `7/7` minions, `20/20` lvls), dedicated guest gate in `report-parity-metrics.ts`, RC1–RC4 combat/DRLG fixes (`0x6FCFE2D7`/`0x6FCFE23D`). |
| 17 | `[K9-15]` | `#2109` | 2026-12-12 | 5 | `7ed41174..f1b8a3da` | `K9-LONG` (`6` recordings, `18,903` F3+ frames): Classic Act 4 Diablo, HC permadeath (`C2S 0x41`), 2-client HC party loot consent (`C2S 0x5D` + `0x6FCBBEB0`/`0x6FC4D980`), Lv1 natural curve `/p8`, Diablo Bone Prisons `340..343` & traps `329, 330, 369` (`2,077`-DS1 audit proving `14/21` unplaced/cut); post-`0x6FC6B7F0` guards. |
| 18 | `[K9-12]` | `#2106` | 2026-12-12 | 3 | `14d0d116..49edea86` | `K9-UBERS` (`5` Hell recordings, `5,390` F3+ frames): **`L133..L136` -> `136/136` global levels**, DClone `333` (Annihilus) + 6 Uber bosses (`704..709`, Hellfire Torch), `31/31` classes, `11/11` summons, `4/4` `MonAI[144..147]`, `oracleSpawnPortal`/`oracleSpawnMonster` OOF directives, opt-in `enableBattleNetEvents` (default `false`). |
| 19 | `[K9-14]` | `#2108` | 2026-12-12 | 5 | `16654b88..b939a87b` | Tier 3 INT3 pipeline (`collect-play-coverage.ts`, `--cover`/`--cover-dir`, `230` `.coverage.ndjson.gz` -> **`4,129/4,810 = 85.84%`**, floor **`>= 85.00%`**); TS replay tests + F2 snapshots + `horizons.json` for all **11** `k6-s2c`/`k6-s4` scenarios (`34/34`); pruned `preboot-f1-f2-exemptions.json` (`1,498->1,008`) & `scenario-unreached.json` (`1,294->681`). |
| 20 | `[K9-16]` | `#2110` | 2026-12-12 | *(branch)* | `HEAD` *(this closing change)* | `run-headless-oracle.sh` bounded `wineserver -w`/`-k9`, interruptible `wine`/`cp -a` `SIGTERM`/`SIGINT` teardown, base-template & symlink-safe `ORACLE_PREFIX` validation + `scrub_prefix_state()`, shared `wine-prefix-pool.ts`, `--pool-wine-prefixes` in `run-bot-parity-batch.ts` (composed with `--cover`) & `bench-headless-oracle.ts`, `rerecord-play-recordings.ts` `--group/--difficulty/--class` (`.d2s` `0xAA55AA55` magic validated), live 13/13 SHA-256 benchmark, R2 direct-Git accounting, and this closure summary. |

**Commit Count Reconciliation (`3148e472..b939a87b`)**: `34` (Phase 1) + `34` (Phase 2 `#2103..#2108`) + **`4` non-K9 commits on `main`** (`e34085c8` daily home update 2026-12-10, `f74f45ee` daily home update 2026-12-11, `8c22503a` hide mobile Touch HUD config on desktop, `8ab6c9c5` draggable mobile toolbar toggle pill) = **`72` total commits** prior to `#2110`.

---

## 4. Complete `[K9]` `kb/` Disassembly Knowledge-Base Ledger (`33` Files: `25` Added, `8` Modified)

Derived directly from `git diff --name-status 3148e472..b939a87b -- kb/` (`7,794` total lines across `33` files; every doc grounded in `objdump -d -M intel` of shipped v1.13c DLLs):

| Op | Lines | Path | Documented Ground Truth / Key DLL Functions |
|---|---:|---|---|
| `A` | 51 | `kb/combat/d2game-filldamagevalues-monster-hydrated-6fcfd450-113c.md` | Unified player & monster `SUNITDMG_FillDamageValues` (`0x6FCFD450`) & radial skill damage |
| `A` | 51 | `kb/combat/d2game-monster-block-mode6-target-6fcfd0d4-113c.md` | Monster Block (`MONMODE_BLOCK=6`) leaves `D2ModeChangeStrc.pTargetUnit=0` (`0x6FCFD0D4`) |
| `A` | 595 | `kb/combat/d2game-nm-hell-rulesets-parity-113c.md` | NM/Hell resist penalties, immunity breaking, leech/chill/Static caps, boss affixes, death XP (`#2104`) |
| `A` | 46 | `kb/combat/d2game-sunitdmg-resistance-table-6fd22ab0-and-burn-flags-113c.md` | `SUNITDMG_ApplyResistancesAndAbsorb` table (`0x6FD22AB0`), `dwBurnDamage`, `dwPoisLen` |
| `A` | 118 | `kb/engine/d2game-frame2-join-burst-113c.md` | Frame-2 join burst, pre-`0x03` item/skill stream order & player init fields (`#2097`) |
| `A` | 236 | `kb/engine/d2game-k6s2c-k6s4-replay-parity-113c.md` | Kernel replay parity fixes for the 11 `k6-s2c` & `k6-s4` scenarios (`#2108`) |
| `A` | 204 | `kb/engine/d2game-playersx-10049-113c.md` | `/players 1..8` scaling (`D2Game.#10049`, `0x6FC57430`) & `NoDrop` exponent (`#2103`) |
| `A` | 107 | `kb/engine/k9-core-gameplay-kernel-parity-fixes-113c.md` | Corpse recovery, merc-kill XP, level-up LIFO, durability & hover/chat fixes (`#2101`) |
| `M` | 166 | `kb/engine/singleplayer-fresh-join-order-113c.md` | Updated §11 to reflect full-snapshot `createUnitStateProbe` enforcement (`#2095`) |
| `A` | 184 | `kb/monsters/d2game-a5-guest-combat-and-drlg-113c.md` | Act 5 NM/Hell guest pool proof (`150/150`) & RC1–RC4 combat/DRLG fixes (`#2105`) |
| `A` | 100 | `kb/monsters/d2game-expansion-summons-414-429-431-113c.md` | Expansion summon/trap reachability (`hcIdx 410..431`, `MonAI 101..112`; `414, 429..431` unspawnable) |
| `M` | 137 | `kb/monsters/d2game-nihlathak-ai-overseer-whip-scan-6fcc7580-113c.md` | AI target scan callback call-site sweep (`0x6FCD17B0` / `0x6FC35C40`, `#2094`) |
| `A` | 210 | `kb/monsters/d2game-secondary-entities-reachability-113c.md` | `2,077`-DS1 + DLL audit of 21 secondary entities (`7` reachable, `14` unplaced/cut, `#2109`) |
| `A` | 37 | `kb/monsters/d2game-summon-aifindtarget-6fcd1c90-113c.md` | Druid summon AI target acquisition & melee-range check (`0x6FCD1C90` / `0x6FCCAC30`) |
| `A` | 615 | `kb/network/d2game-c2s-5d-hardcore-loot-113c.md` | Classic Act 4, HC permadeath (`C2S 0x41`), weapon swap (`0x60`), HC loot consent (`0x5D`, `#2109`) |
| `A` | 222 | `kb/network/d2game-d2net-multiclient-iat-113c.md` | Multi-client `D2Net.dll` IAT router & `gameType=2` `0x68->0x6C->0x6B` join (`#2107`) |
| `A` | 133 | `kb/network/d2game-multiclient-parity-fixes-113c.md` | Multi-client parity fixes (`#2107`: party, trade, hostile, whisper `0x2606`, client unlink) |
| `A` | 577 | `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md` | Out-of-frame S2C capture (`0x6FCAA3E0`, `0x6FC4D500`, `0x6FCEC030`, `0x16`, `0x8F`, 231-pair & §9 F2 census) |
| `A` | 128 | `kb/network/d2game-s2c-22-update-skill-status-padding-6fcad570-113c.md` | `S2C 0x22` (`0x6FCAD570`) uninitialized stack bytes `+2` & `+0xA` (`#2096`) |
| `A` | 184 | `kb/network/d2game-s2c-26-overhead-chat-padding-6fc9acb0-113c.md` | `S2C 0x26` type `0x05` (`0x6FC9ACB0`) uninitialized bytes (`#2096`) |
| `A` | 153 | `kb/network/d2game-s2c-2a-npc-transaction-padding-6fcaac90-113c.md` | `S2C 0x2A` (`0x6FCAAC90`) uninitialized padding bytes `+3..+6` (`#2096`) |
| `A` | 106 | `kb/network/d2game-s2c-58-open-ui-padding-6fcaab20-113c.md` | `S2C 0x58` (`0x6FCAAB20`) uninitialized stack padding byte `+6` (`#2096`) |
| `M` | 253 | `kb/network/d2gs-s2c-reachable-opcodes-113c.md` | Updated reachable S2C opcode inventory (`D2Game.dll` + `D2Net.dll`) |
| `A` | 1,358 | `kb/quests/d2game-pandemonium-and-world-event-113c.md` | Hell Pandemonium (`L133..L136`, Ubers `704..709`, Torch) & World Event (DClone `333`, Annihilus) (`#2106`) |
| `A` | 295 | `kb/quests/d2game-quest-edge-guards-113c.md` | Quest edge-branch & failure-guard disassembly (`#2102`) |
| `M` | 118 | `kb/quests/d2game-quests-client-join-113c.md` | Quest control init & join sync (`0x6FC548A0` / `0x6FC55090` / `0x6FC54440`) |
| `A` | 259 | `kb/quests/d2game-unsourced-quest-milestones-audit-113c.md` | 391-site `QUESTRECORD` audit of all `18` unsourced milestones (`2` grounded, `16` no-direct-bit, `#2102`) |
| `A` | 186 | `kb/save/d2game-save-load-corpse-merc-golem-113c.md` | Save-load of corpse `0x6FD0CF30`, merc `0x6FD0D960`, `jf` `0x6FD0CBD0`, `kf` `0x6FD0D880` (`#2091`) |
| `M` | 172 | `kb/save/d2game-save-load-nextexp-fixup-6fd0cc90-113c.md` | Updated `0x6FD0CC90` final fix-ups incl. hand-skill assignment (`#2092`) |
| `M` | 246 | `kb/save/d2game-save-load-order-and-quest-join-113c.md` | Updated §6 save-load checklist (`0x7701`, corpse/merc/golem, hand skills pre-join) |
| `M` | 313 | `kb/save/d2s-load-time-normalisation-113c.md` | Updated §5/§6 `.d2s` load-time normalisation (`0x7701` verbatim) |
| `A` | 68 | `kb/skills/d2game-event05-state-srvactivefunc-6fcbe8e0-113c.md` | Event 5 `States.txt` `srvactivefunc` (`0x6FCBE8E0`) & Hurricane/Armageddon coexistence (`#2100`) |
| `M` | 166 | `kb/stats/d2game-statlist-fpremove-callbacks-113c.md` | Unified 20-VA statlist `fpRemove` dispatch map (`#2094`) |

---

## 5. Oracle Recording Tooling Scaling (`#2110`)

### 5.1 Architecture & Safety Contracts

1. **Bounded `wineserver` Teardown & Symlink-Safe Prefix Scrub (`tools/oracle/run-headless-oracle.sh`)**:
   - Fixes the three prior pooling hazards: (a) missing `wineserver` stop on early exit/error, (b) asynchronous `wineserver -k` without `wineserver -w`, and (c) incomplete pre-/post-run scrub omitting `scenario.txt`, Fog/Bnet logs, dumped `*.bin`, and Wine temp files.
   - `stop_wineserver()` runs `WINEPREFIX="$PFX" "$W/wineserver" -k` followed by a **bounded** `timeout 10 "$W/wineserver" -w` (escalating to `-k9` + `timeout 2 -w` on timeout — preventing indefinite CI hangs while guaranteeing all FDs/sockets flush before copying `oracle/out/*` or reusing the prefix).
   - `scrub_prefix_state()` runs both **pre-run** and **post-run** (in `trap cleanup EXIT`, after outputs are copied to `$OUT` and `$OUT.d`), removing `oracle/out/*` (`trace.ndjson`, `oracle.ndjson`, `cover.ndjson`, `snap_*.ndjson`, `snap-*.ndjson`, `coll_*.bin`, `fnrec.ndjson`, `anim.txt`, `log.txt`, `done`), `oracle/scenario.txt`, `oracle/menu.txt`, `D2/Save/*` (all single- and multi-client `.d2s`), `D2/D2*.txt`, `D2/BnetLog.txt`, `D2/*.bin`, and `users/*/Temp/*` + `users/*/AppData/Local/Temp/*` without traversing symlinks.
   - Explicit `ORACLE_PREFIX` fails closed unless it is an existing non-symlink directory containing a non-symlink `drive_c/D2`. Ephemeral mode (`ORACLE_PREFIX` unset) marks `CLEAN_PREFIX=1` before `cp -a` so even an interrupted copy leaves `0` leaked `d2host-pfx.*` dirs. Original exit codes (including non-zero Wine codes and `INT`=130 / `TERM`=143) are preserved verbatim.
   - Preserves 100% of `#2106` (`oracleSpawnPortal`/`oracleSpawnMonster`) and `#2107` (multi-client `clients[]` + fail-closed `FLATTENED=$(python3 ...)`).
2. **Worker-Exclusive Wine Prefix Pool (`tools/oracle/wine-prefix-pool.ts`)**:
   - Imported cleanly by both `run-bot-parity-batch.ts` (`--pool-wine-prefixes`, default `false`) and `bench-headless-oracle.ts` (`--pool-wine-prefixes`, `--verify-determinism`).
   - Seeds `size = Math.min(concurrency, taskCount)` `d2oracle-pool-*` prefixes once via parallel `cp -a` from `$D2_ORACLE_ROOT/wine/prefix` (default `~/.local/opt/d2oracle/wine/prefix`), enforces strict runtime 1-slot-per-worker exclusivity via `withWorkerPrefix(workerIdx, ...)`, rejects conflicting non-empty `ORACLE_PREFIX`, strips `ORACLE_DISPLAY` while preserving `ORACLE_BUILD`/`D2_ORACLE_ROOT`, rolls back partial allocations on mid-seed failure, and unconditionally stops `wineserver` + removes every prefix dir on `dispose()` / `finally` / `SIGINT` / `SIGTERM`.
   - Composes cleanly with `#2108`'s `--cover` / `--cover-dir` (`needsAnyWine` includes `isValidCachedPlayCoverage` backfill checks, `invokeWineForWorker` forwards both `oraclePrefix` and `collectCover`, `runHeadlessWineForBundle` reads `cover.ndjson` from `$OUT.d` independently of prefix scrubbing, diverged/blocked outcomes unlink stale coverage, and pool teardown always runs in `finally`).
3. **Composable `rerecord-play-recordings.ts` Filters**:
   - `--group <G1[,G2,...]>` (repeatable/CSV; trims & rejects empty tokens; validates strictly against `ALL_BOT_RECORDING_GROUP_IDS` — all 23 Normal + 10 K9 groups; requires `--bot` or `--dir` and rejects manual manifests).
   - `--difficulty <0|1|2>` (repeatable/CSV; strict `/^[012]$/`; matches `bundle.scenario.difficulty ?? 0`).
   - `--class <0..6>` (repeatable/CSV; strict `/^[0-6]$/`; decodes `.d2s` byte `+0x28` via `extractRecordingD2sClassId()`, supporting multi-client Client 1 fallback and failing closed on short/corrupt saves or class `> 6`).
   - Filters compose by **intersection** with `--bot`, `--check`, `--allow-regression`, `--tiles`, and positional recording names; blocked entries lacking bundles are skipped cleanly under bundle filters; 0-match queries exit fast without loading packed DRLG tiles.
   - Live `[ran]` verification on committed `manifest.json`: `--bot --group K9-UBERS --difficulty 2 --class 3 --check` (`5/5`, `5,390/5,390` F3+ frames, `0` div), `--bot --group K9-LONG --difficulty 0 --check` (`6/6` incl. 2-client HC loot, `18,903/18,903` frames, `0` div), `--bot --group K9-MP --check` (`4/4` 2-client, `6,869/6,869` frames, `0` div).

### 5.2 Fresh `13 / 13` Manual-Recording Pooled Determinism Benchmark (Post-`#2106+#2108` Build)

Measured freshly on the final `b939a87b` + `#2110` Commit 1 dual-variant `ORACLE_BUILD` (`d2oracle-oof.dll`, `469,966 B`):
- **Host**: AMD EPYC 7B13 (`64` logical CPUs, `117.9 GiB` RAM, `linux/x64`, Node `v24.22.1`, `wine-10.0 (debian 10.0~repack-12)`) · host load average at start: `4.67, 4.91, 5.71` (while sibling CI work ran on the host)
- **Base Prefix Template**: `1.2 GiB` (`drive_c/D2/*.mpq` symlinked; seeded via parallel `cp -a`)
- **Dataset**: All `13` manual play recordings (`20,622` total frames, `20,596` F3+ compared frames, `1,480` C2S inputs, `80,817,425` raw trace bytes = `77.07 MiB` per sweep)
- **Build Warmup**: `113.7 ms` · **TS Kernel Replay**: `22.57 s` (map load `62.4 ms`, `912.4 fps`, `0` mismatches) · **Fresh N=1 Baseline Parity**: `13/13` checked, **`0` S2C divergences, `0` unit-state divergences**

#### Mode Summary Table

| Mode | `c` | Total Wall (incl. seed+dispose) | Pool Seed | Exec Wall (excl. seed) | Mean Wrap (ms) | Mean Host (ms) | Mean Ovh (ms) | Agg FPS (incl.) | Speedup vs Eph `c=1` (incl. / excl.) | Speedup vs Same-`c` Eph (incl. / excl.) | Raw SHA-256 vs Eph | Fail / Retry | Leaked Prefixes |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `ephemeral` | 1 | `48.34 s` (`48,335.3 ms`) | `0.00 s` | `48.34 s` | 3,699.9 | 668.0 | 3,031.8 | 426.6 | `1.00×` / `1.00×` | baseline | `13 / 13` | `0 / 0` | `0` |
| `pooled` | 1 | `36.77 s` (`36,772.0 ms`) | `1.12 s` | `35.34 s` | 2,702.7 | 732.8 | 1,970.0 | 560.8 | `1.31×` / `1.37×` | **`1.31×` / `1.37×`** | **`13 / 13`** | `0 / 0` | **`0`** |
| `ephemeral` | 4 | `17.44 s` (`17,435.9 ms`) | `0.00 s` | `17.44 s` | 4,455.9 | 766.8 | 3,689.1 | 1,182.7 | `2.77×` / `2.77×` | baseline | `13 / 13` | `0 / 0` | `0` |
| `pooled` | 4 | `13.57 s` (`13,571.3 ms`) | `1.37 s` | `10.93 s` | 2,827.0 | 764.6 | 2,062.4 | 1,519.5 | **`3.56×` / `4.42×`** | **`1.28×` / `1.60×`** | **`13 / 13`** | `0 / 0` | **`0`** |

- **Per-recording wrapper overhead cut**: `-1,061.8 ms` (`-35.0%`) at `c=1` and **`-1,626.7 ms` (`-44.1%`)** at `c=4`. On a full 230-recording batch, the one-time `1.37 s` parallel 4-slot seed + `~1.27 s` teardown amortizes to `~11.5 ms/recording`, realizing the steady-state **`~1.60×`** speedup over ephemeral `c=4` (remaining `~2.0 s/recording` is fresh `wineserver` boot + Wine launch + clean bounded `wineserver -k/-w` teardown ensuring strict cross-recording isolation).
- **Exact Note on `matchesCommittedTrace` & Within-Build Determinism (`0/13` vs `#2098`-recorded `.gz`, `52/52` within-build)**: Direct line-by-line diff of fresh `ama-bow` vs committed `tests/fixtures/oracle/play/recordings/ama-bow.dll-trace.ndjson.gz` confirms **identical NDJSON line count (`1,001 == 1,001`, 1 header + 1,000 frames) and identical byte length (`3,876,321 == 3,876,321`)**; only **2 lines / 3 bytes** differ across all 1,000 frames:
  - `F2 s2cPre[4]` & `[5]`: `S2C 0x22` byte `+0xA` (`0x94 -> 0xD3`, uninitialized stack residue proven in `kb/network/d2game-s2c-22-update-skill-status-padding-6fcad570-113c.md`).
  - `F628 s2c[3]`: `S2C 0x26` type `0x05` byte `+9` (`0x8A -> 0x30`, uninitialized stack residue proven in `kb/network/d2game-s2c-26-overhead-chat-padding-6fc9acb0-113c.md`).
  Each independent `d2oracle-oof.dll` rebuild or environment shifts those uninitialized stack-padding bytes deterministically, so the 13 raw SHA-256 digests below are **within-build/env-instance deterministic digests** (an independent private rebuild produces its own 100%-identical `52/52` digest set across `ephemeral/pooled × c=1,4`, while normalized parity is `0` S2C / `0` unit-state divergences across all `20,596` F3+ frames).

#### Per-Recording 64-Hex Raw SHA-256 Identity Table (`52 / 52` Within-Build Identical)

| Recording | Frames | Inputs | Raw Bytes | Host `c=1` (ms) | Eph `c=1` Wrap (ms) | Pool `c=1` Wrap (ms) | Eph `c=4` Wrap (ms) | Pool `c=4` Wrap (ms) | Full Raw SHA-256 (`Eph c=1 == Pool c=1 == Eph c=4 == Pool c=4`) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| `ama-bow` | 1,000 | 59 | 3,876,321 | 614.5 | 3,731.2 | 2,568.2 | 4,296.5 | 2,850.9 | `0bb7c1310b38ad8ef64f72c9248add256492e6cf318b27ed2f394dc92c30a9ce` |
| `ama-jav` | 1,905 | 120 | 7,488,414 | 693.2 | 3,611.9 | 2,813.2 | 4,457.2 | 2,861.6 | `176309128c431ed49faef09403d7d6d83f6a5a5e2ed90fc8f53edb210f5bbee4` |
| `bar-combat-1` | 1,201 | 101 | 9,283,808 | 713.1 | 3,603.4 | 2,789.3 | 4,523.6 | 2,792.2 | `c74630d4f263cfd0f9e80aa680eb87c54be5025dd8778676bd1b7f2dd9ca42b3` |
| `bar-combat-2` | 1,927 | 152 | 8,709,253 | 788.7 | 3,759.9 | 2,809.9 | 4,478.4 | 2,948.8 | `2282434cd2beced6c6a0a9cafd83d50588f7d3c9f88c30f62c45a73a47129a47` |
| `bar-warcry` | 1,771 | 98 | 8,225,292 | 754.7 | 3,803.1 | 2,861.3 | 4,674.8 | 2,950.6 | `9efb8d5776a540f3898ae36bd2f8b15f058af4d8ce2d4975af31aa453140dc94` |
| `nec-curse` | 1,745 | 68 | 5,448,915 | 606.1 | 3,604.5 | 2,587.7 | 4,463.4 | 2,849.2 | `52447e8547e3fe0b8aa427595ab119d94108804b4c2bf2c43dbaf7b4d993b0c4` |
| `nec-pb` | 2,155 | 179 | 7,897,578 | 732.6 | 3,691.6 | 2,758.6 | 4,596.4 | 2,748.4 | `499776e2a9c5cc58f053a751147587666c15e3799af3bc2f5ef1774fcaaf81ad` |
| `nec-sommon` | 1,339 | 109 | 5,033,124 | 644.2 | 3,650.7 | 2,665.8 | 4,479.4 | 2,823.8 | `67e4deaf9a094ad161f2992f78829917754a66a685405301605036616615870b` |
| `pal-deffensive` | 1,236 | 68 | 2,599,727 | 563.8 | 3,846.5 | 2,434.8 | 4,447.4 | 2,695.1 | `58f1144b5ec4c3e832160c29ccbea9add5a6553efd35195a83b126e562b7cef5` |
| `pal-offensive` | 1,833 | 146 | 4,454,821 | 556.6 | 3,730.8 | 2,661.0 | 4,444.1 | 2,825.1 | `6ce9a3f90c2b20e44c1c0deccb7a7b23408a172458386008e2f11e2e9948cd3b` |
| `sor-fire` | 1,388 | 127 | 7,200,004 | 701.3 | 3,722.6 | 2,780.4 | 4,482.2 | 2,908.5 | `5dc43f367aeb155ed303ce3d91146945a618299a45f29e43414d6e79c6d84e87` |
| `sor-ice` | 1,919 | 161 | 6,542,173 | 745.9 | 3,753.3 | 2,756.6 | 4,577.6 | 2,935.4 | `4cb8de792aad307a0d9eeb607865fec4dc5b49e88b57ec95a61834ca506b4ee4` |
| `sor-light` | 1,203 | 92 | 4,057,995 | 569.7 | 3,588.9 | 2,648.5 | 4,006.0 | 2,561.3 | `7eb1636f677d551aa6a0000a92ed25057cf04d4111c17176b0a898ad63443223` |

### 5.3 Live `--pool-wine-prefixes` × `--cover` Cross-Recording Isolation Proof (`c = 1`)

Running `runBotParityBatch({ concurrency: 1, poolWinePrefixes: true, cover: true })` vs `poolWinePrefixes: false` sequentially across two distinct classes sharing **the exact same Wine prefix slot 0** (`70` VAs unique to cell 1; `166` VAs unique to cell 2) proves **zero cross-recording `cover.ndjson` bleed**:

| Cell | Outcome (Pool / Eph) | INT3 Hits (Pool / Eph / Committed) | `otherThreadHits` | Raw `cover.ndjson` Identical | VA Set vs Committed | Raw `cover.ndjson` SHA-256 (`Pool == Eph`) |
|---|---|---:|---:|---|---|---|
| `g1-town-and-blood-moor` | `zero-divergence` / `zero-divergence` | `1,012 / 1,012 / 1,012` | `0 / 0` | **YES** (det. gzip valid) | **100% exact** | `4e6fcabe60be9500510343c56924808ed1639a88376814aeb8696adf116e02f1` |
| `g1-blood-moor-paladin` | `zero-divergence` / `zero-divergence` | `1,108 / 1,108 / 1,108` | `0 / 0` | **YES** (det. gzip valid) | **100% exact** | `e0fa13a77d4ffbfa7e6c873f87cee82d190b3e96faf34c4b172a6c56149f9264` |

Leaked prefix directories: `0` (pooled) / `0` (ephemeral).

---

## 6. Direct-Git Artifact Storage Accounting & R2 Decision (Keep ALL in Git — NO LFS)

### 6.1 Explicit R2 Architecture Decision: **Keep All Artifacts Directly in Git**

Per the approved K9 storage mandate (**R2**), **100% of play recordings (`.d2play.json` + `.dll-trace.ndjson.gz`), Tier 3 INT3 coverage files (`k9-coverage/*.coverage.ndjson.gz`), prerequisite saves, and K6 snapshots remain directly tracked in Git — with NO Git LFS and NO external artifact mirror**.

**Quantitative Rationale**:
1. **Compact on-wire / pack size**: Although working-tree `tests/fixtures/oracle/play/` is `88.79 MiB` (`93,101,483 B`, `du -sh = 90M`), `.d2play.json` bundles compress strongly under Git zlib packing so the entire `play/` tree occupies only **`35.13 MiB`** in Git object storage — while encoding **`2.21 GiB`** (`2,375,864,061 B`) of decompressed real-DLL NDJSON traces (**`59.18×`** gzip compression ratio!).
2. **Negligible Tier 3 coverage overhead**: All `230` `k9-coverage/*.coverage.ndjson.gz` files (`304,503` INT3 hit rows, `0` `otherThreadHits`) add only **`1.21 MiB`** (`1,269,085 B` gzipped / `12.11 MiB` decompressed, `10.01×` ratio).
3. **Entire K9 delta (`3148e472..b939a87b`)**: `2,364` Git objects (`1,497` blobs) totaling `173.64 MiB` uncompressed / **`54.83 MiB` compressed on disk** (repo `.git/objects` total `250M` before GC: `143.22 MiB` packed across 4 packs + `103.82 MiB` loose; all `1,223` files of `HEAD:tests/fixtures/oracle/` = `409.28 MiB` raw / **`63.62 MiB` Git disk**).
4. **Offline determinism & zero LFS infrastructure drift**: Every developer, worktree, and offline CI runner can replay all `230` recordings and verify `85.84%` Tier 3 INT3 coverage immediately from `git checkout` with zero LFS pointer failures, zero external CDN dependencies, and deterministic gzip headers (`flg=0x00, mtime=0`) preventing spurious repack churn. For large pushes over reverse-proxied HTTP/1.1 remotes, standard incremental commit-range pre-push handles transfers cleanly without LFS.

### 6.2 `tests/fixtures/oracle/` Top-Level Footprint Summary

| Directory / Category | Files | Raw Working-Tree Bytes | Raw MiB | `du -sh` | `.gz` Files | `.gz` Compressed Bytes | `.gz` Decompressed Bytes | Gzip Ratio | Git Tree Disk (`b939a87b`) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `play/recordings/` (13 manual + `manifest.json`) | 27 | 2,444,734 | 2.33 | 2.4M | 13 | 1,087,170 | 80,817,425 | 74.3× | *(in `play/`)* |
| `play/bot-recordings/` (217 bot + `manifest.json`) | 435 | 90,571,197 | 86.38 | 88M | 217 | 39,020,389 | 2,291,551,345 | 58.7× | *(in `play/`)* |
| `play/play-town-walk.{d2play.json,dll-trace.ndjson.gz}` | 2 | 36,212 | 0.03 | — | 1 | 12,216 | 1,164,285 | 95.3× | *(in `play/`)* |
| `play/probes/` (`#2098` `q0-ping` + `playerpos`) | 3 | 49,340 | 0.05 | — | 2 | 24,682 | 2,331,006 | 94.4× | *(in `play/`)* |
| **`play/` Subtotal** | **467** | **93,101,483** | **88.79** | **90M** | **233** | **40,144,457** | **2,375,864,061** | **59.2×** | **35.13 MiB** |
| **`k9-coverage/` (230 INT3 files, 304,503 hit rows)** | **230** | **1,269,085** | **1.21** | **1.8M** | **230** | **1,269,085** | **12,702,484** | **10.0×** | **1.21 MiB** |
| `saves/k9/` (`46` `.d2s` + `9` `.json`) | 55 | 134,613 | 0.13 | 284K | 0 | 0 | 0 | — | *(in `saves/`)* |
| `saves/` (all: `k7` 8, `k8` 22, `k9` 55, `specs` 9 + 23 base) | 117 | 198,288 | 0.19 | 552K | 0 | 0 | 0 | — | *(in total)* |
| `k6-s2c/` + `k6-s4/` *(incl. 13 `#2108` files = `311,232 B`)* | 45 | 936,425 | 0.89 | 1.0M | 33 | 925,726 | 38,249,050 | 41.3× | *(in `k6*`)* |
| `k6*` combined (all 42 K6 subdirs) | 179 | 9,765,804 | 9.31 | ~10.4M | 141 | 9,736,064 | 441,413,931 | 45.3× | *(in total)* |
| `k1/` (pre-K7 K1 snapshots & replay fixtures) | 110 | 299,208,879 | 285.35 | 286M | 18 | 1,247,002 | 16,789,051 | 13.5× | *(in total)* |
| Other (`formulas`, `vectors`, `route2`, `golden`, `k2..k4`, `scenarios`) | 120 | 25,616,360 | 24.43 | ~26.2M | 67 | 4,219,018 | 52,977,063 | 12.6× | *(in total)* |
| **Full `tests/fixtures/oracle/` Total** | **1,223** | **429,159,899** | **409.28** | **413M** | **689** | **56,615,626** | **2,899,746,590** | **51.2×** | **63.62 MiB** |

*(Reconciliation: `play/` = `2,444,734 + 90,571,197 + 36,212 + 49,340 = 93,101,483 B`; `play/recordings/` = `1,354,393` bundles + `1,087,170` traces + `3,171` `manifest.json` = `2,444,734 B`; `play/bot-recordings/` = `51,465,342` bundles + `39,020,389` traces + `85,466` `manifest.json` = `90,571,197 B`; `k9-coverage/` = `69,716` manual13 + `771,150` normal130 + `428,219` k9_87 = `1,269,085 B`; `#2108` added 11 `.snap-f002.ndjson.gz` + 2 `horizons.json` = `311,232 B`.)*

### 6.3 Full 33-Group Bot Recording & `k9-coverage` Breakdown (`217` Bot + `13` Manual = `230`)

| Group | Recs | F3+ Frames | Inputs | `.d2play.json` (B) | `.dll-trace.ndjson.gz` (B) | Decomp Trace (B) | Ratio | `k9-coverage` `.gz` (B) | Pair Total (B) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `G1` | 3 | 7,175 | 1,418 | 459,606 | 308,695 | 20,573,395 | 66.6× | 15,148 | 768,301 |
| `G2` | 5 | 6,991 | 1,450 | 757,623 | 426,909 | 23,025,242 | 53.9× | 27,349 | 1,184,532 |
| `G3` | 6 | 7,832 | 1,582 | 977,171 | 572,608 | 36,558,041 | 63.8× | 32,596 | 1,549,779 |
| `G4` | 5 | 7,738 | 1,467 | 953,631 | 651,268 | 44,356,100 | 68.1× | 28,055 | 1,604,899 |
| `G5` | 7 | 12,894 | 2,672 | 1,759,855 | 980,637 | 59,476,083 | 60.7× | 40,096 | 2,740,492 |
| `G6` | 2 | 4,611 | 868 | 525,085 | 314,522 | 23,395,126 | 74.4× | 12,526 | 839,607 |
| `A2G1` | 5 | 13,087 | 2,643 | 1,123,616 | 839,965 | 53,041,979 | 63.1× | 28,678 | 1,963,581 |
| `A2G2` | 7 | 15,734 | 2,925 | 1,459,728 | 1,043,394 | 67,766,995 | 64.9× | 41,531 | 2,503,122 |
| `A2G3` | 8 | 22,825 | 4,553 | 2,160,870 | 1,408,902 | 95,752,024 | 68.0× | 48,776 | 3,569,772 |
| `A2G4` | 4 | 7,034 | 1,196 | 642,683 | 668,699 | 41,566,885 | 62.2× | 23,197 | 1,311,382 |
| `A2G5` | 4 | 13,998 | 2,680 | 1,608,732 | 1,083,433 | 65,637,326 | 60.6× | 27,231 | 2,692,165 |
| `A3G1` | 7 | 20,204 | 4,028 | 1,815,458 | 1,223,685 | 69,641,779 | 56.9× | 41,546 | 3,039,143 |
| `A3G2` | 9 | 32,070 | 5,596 | 3,049,659 | 2,524,851 | 142,911,425 | 56.6× | 58,412 | 5,574,510 |
| `A3G3` | 11 | 30,045 | 5,771 | 3,166,350 | 1,914,579 | 118,152,692 | 61.7× | 69,319 | 5,080,929 |
| `A3G4` | 3 | 7,355 | 1,390 | 805,696 | 659,432 | 34,809,454 | 52.8× | 18,271 | 1,465,128 |
| `A4G1` | 11 | 23,059 | 4,431 | 3,189,944 | 2,698,925 | 112,107,279 | 41.5× | 61,757 | 5,888,869 |
| `A4G2` | 1 | 12,173 | 2,420 | 1,436,916 | 1,788,877 | 81,884,485 | 45.8× | 8,065 | 3,225,793 |
| `A5G1` | 6 | 13,565 | 2,623 | 2,499,504 | 2,111,061 | 94,345,817 | 44.7× | 37,987 | 4,610,565 |
| `A5G2` | 7 | 11,967 | 2,234 | 1,549,466 | 1,073,987 | 56,340,624 | 52.5× | 38,699 | 2,623,453 |
| `A5G3` | 5 | 13,154 | 2,473 | 1,480,035 | 1,270,180 | 56,853,597 | 44.8× | 29,663 | 2,750,215 |
| `A5G4` | 5 | 29,010 | 2,920 | 1,595,630 | 2,704,217 | 199,091,275 | 73.6× | 29,113 | 4,299,847 |
| `A5G5` | 6 | 32,388 | 5,741 | 3,291,046 | 3,906,416 | 224,604,994 | 57.5× | 36,823 | 7,197,462 |
| `COW` | 3 | 2,779 | 532 | 513,522 | 394,972 | 22,758,780 | 57.6× | 16,312 | 908,494 |
| *Normal Subtotal (23)* | *130* | *347,688* | *63,613* | *36,821,826* | *30,570,214* | *1,744,651,397* | *57.1×* | *771,150* | *67,392,040* |
| `K9-SKILLS` | 3 | 4,395 | 699 | 300,683 | 168,073 | 12,149,714 | 72.3× | 14,420 | 468,756 |
| `K9-EXP` | 6 | 10,171 | 1,476 | 551,277 | 433,167 | 31,537,788 | 72.8× | 30,842 | 984,444 |
| `K9-CORE` | 7 | 10,205 | 1,455 | 982,827 | 706,057 | 57,573,859 | 81.5× | 31,567 | 1,688,884 |
| `K9-QUESTS` | 5 | 2,774 | 506 | 255,224 | 159,676 | 12,020,980 | 75.3× | 17,346 | 414,900 |
| `K9-DIFF` | 4 | 4,160 | 648 | 234,375 | 269,562 | 14,513,037 | 53.8× | 17,679 | 503,937 |
| `K9-RULES` | 10 | 10,887 | 1,775 | 1,949,125 | 1,455,221 | 71,614,856 | 49.2× | 56,914 | 3,404,346 |
| `K9-A5NMH` | 37 | 15,596 | 2,945 | 5,112,376 | 2,158,265 | 129,655,909 | 60.1× | 179,533 | 7,270,641 |
| `K9-UBERS` | 5 | 5,390 | 635 | 504,792 | 624,880 | 29,391,692 | 47.0× | 25,035 | 1,129,672 |
| `K9-MP` | 4 | 6,869 | 1,315 | 931,577 | 381,636 | 31,810,544 | 83.4× | 17,024 | 1,313,213 |
| `K9-LONG` | 6 | 18,903 | 1,862 | 3,821,260 | 2,093,638 | 156,631,569 | 74.8× | 37,859 | 5,914,898 |
| *K9 Subtotal (10)* | *87* | *89,350* | *13,316* | *14,643,516* | *8,450,175* | *546,899,948* | *64.7×* | *428,219* | *23,093,691* |
| **Bot Total (33)** | **217** | **437,038** | **76,929** | **51,465,342** | **39,020,389** | **2,291,551,345** | **58.7×** | **1,199,369** | **90,485,731** |
| **Manual (`recordings/`)** | **13** | **20,596** | **1,480** | **1,354,393** | **1,087,170** | **80,817,425** | **74.3×** | **69,716** | **2,441,563** |
| **Manifest Grand Total** | **230** | **457,634** | **78,409** | **52,819,735** | **40,107,559** | **2,372,368,770** | **59.2×** | **1,269,085** | **92,927,294** |

*(Adding `bot-recordings/manifest.json` `85,466 B` -> `90,571,197 B`; adding `recordings/manifest.json` `3,171 B` -> `2,444,734 B`; all `230/230` rows are `zero-divergence`.)*

---

## 7. Honest Known Open Items & Explicit Out-of-Scope Boundaries

### 7.1 CLOSED in `#2111`: All 7 Frame-2 `s2cPre` Join-Burst Divergence Classes (`#2097`-Domain, Option B)

While `#2098` closed **Item A** (`0x6FC6BEF2 -> 0x6FCEC030`, `514/514` join-sync packets byte-identical) and eliminated all dropped F3+ out-of-frame packets (`32,150/32,150` matched), Step-11 `C2S 0x6B` capture originally surfaced **7 pre-Frame-2 join-burst divergence classes (Items B–H)** belonging to `#2097`'s domain (left OPEN under K9 Option B). All 7 items are now **CLOSED in `#2111`** via unified full-DRLG Step-11 join burst alignment (`0x6FC6BCC0 -> 0x6FC4BF90 -> 0x6FC6B500`), deferred `0x6FC6B5E4` placement (`0x6FD00F40`), canonical `0x6FC9B0A0` before `'if'` skill load (`0x6FD0CA60`), Act 5 Q3 Anya resistance scroll (`0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000`), and strict packet-by-packet `s2cPre` / `s2cPreByClient` lockstep enforcement across all committed OOF pairs (`tests/oracle/k9/out-of-frame-s2c-parity-113c.test.ts` and `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md` §9):

| Item | Status | Real-DLL Site (`D2Game.dll`) | `#2111` Closure Proof & Resolution |
|---|---|---|---|
| **B** | **CLOSED** | `0x6FC6BE15..1C` & `0x6FC6BEE0..E7` (`D2Common.#10984` copy-list stat syncs) | Both copy-list stat sync passes enabled on all full-DRLG joins (`0` missing `0x1D`/`0x1E`/`0x1F`) |
| **C** | **CLOSED** | `0x6FD0CA60` (`0x94` before items); `0x6FC6BE00 -> 0x6FC6AB70` (`0x0B` after `0x29`) | Exact Step-11 order unified (`0x94` before items, `0x0B` after `0x29`) |
| **D** | **CLOSED** | `0x6FD0D654 -> 0x6FC9B0A0` (`0x59(0,0)` / `0xAA` / `0x76`; `0x6FCAD819..47` suppresses `0x75`; `0x6FD0DA00 -> 0x6FCE1250 -> 0x6FC68FC0 -> 0x6FCB7E20 -> 0x6FCFFC10` skips unhashed self for `0x81`; `0x6FCC19FC..7E` gates room check to non-`InTown` only) | Canonical `UNIT_SendFullUnitSyncToClient113c` before `'if'` skill load and deferred `0x6FC6B5E4` placement (`0x59(0,0)`, alignment-only `0xAA`, `0x76`, `0` extra `0x75`, `0` premature merc `0x81`, immediate right-hand & `stat 151` auras preserved) |
| **E** | **CLOSED** | `0x6FC6BE05..10 -> 0x6FCAC380` (`D2Common.#10187`) | `0x5F` emitted immediately after `0x0B` on all full-DRLG joins |
| **F** | **CLOSED** | `0x6FD0CE61..7C` & `0x6FD0CE96 -> 0x6FCC2100` (`0x6FD0CC90` saved hand-skill `0x23`) | Early saved hand-skill `0x23` enabled on all full-DRLG joins |
| **G** | **CLOSED** | `0x6FC6B59B..B6 -> 0x6FCABF50` (pre-placement spawn-room `0x07`) | Leading spawn-room `0x07` emitted strictly before `CLIENTS_SetPlayerCurrentRoom113c` |
| **H** | **CLOSED** | `0x6FC6B611..1F` (5B `0x7E` after `0x15`) | 5-byte `0x7E 00 00 00 00` emitted immediately after `0x15` |

*(Reference items: Item I `0x22` normalized byte `+0xA` equal across all pairs; Item J Client 1 Step-9 logon `[0xAF, 0x01, 0x00, 0x02]` emitted in `S2C_PHASE_OFF` on `d2host-113c-oof.exe` is stripped only as a matched 4-packet prefix on `cid === 1`, while `cid >= 2` enforces 0-strip exact sequence equality; Anya `0x6FC6BF0D -> 0x6FC7B0B0 -> 0x6FC7A000` wired for Expansion joins; `SKILLS_ExecuteSkillDoFunc` `0x6FCC19FC..0x6FCC1A7E` room-check placement aligned so immediate right-hand & `stat 151` auras activate during deferred-placement Step-11 save load.)*

### 7.2 Remaining `681` Unreached Tier 3 Manifest VAs (`docs/oracle/k6-coverage/scenario-unreached.json`)

Reduced from `1,294` (`364` structural + `930` SP-reachable) to **`681`** (`572` `D2Game` + `109` `D2Common`): **`245` structural** (`239` `D2Game`, `6` `D2Common`) + **`436` SP-reachable** (`333` `D2Game`, `103` `D2Common`):

| Bucket | Count | Category (`scenario-unreached.json`) |
|---|---:|---|
| Structural | 118 | `pre_frame1_game_create_init` |
| Structural | 54 | `multiplayer_party_hostility_trade_chat` |
| Structural | 28 | `noop_or_const_return_stub` |
| Structural | 22 | `post_frame_disconnect_save_teardown` |
| Structural | 19 | `outside_game_update_frame_cover_window` |
| Structural | 4 | `debug_logging_or_realm_event` |
| **Structural Subtotal** | **245** | *Not hit within normal stepped F3+ scenario window* |
| SP-Reachable | 134 | `sp_unreached_object_or_item_or_npc` |
| SP-Reachable | 95 | `sp_unreached_skill_or_missile` |
| SP-Reachable | 56 | `sp_unreached_quest_or_act_event` |
| SP-Reachable | 48 | `sp_unreached_monster_ai_or_umod` |
| SP-Reachable | 47 | `sp_unreached_d2common_items_or_inventory` |
| SP-Reachable | 28 | `sp_unreached_drlg_collision_or_path` |
| SP-Reachable | 26 | `sp_unreached_d2common_units_skills_or_chat` |
| SP-Reachable | 2 | `sp_unreached_d2common_datatables` |
| **SP-Reachable Subtotal** | **436** | *Potential future incremental coverage* |
| **Total Registered Unreached** | **681** | *`0` unregistered* |

### 7.3 Remaining Tier 2 Gaps & Explicit Boundaries

- **Functional C2S (`1 / 82` uncovered)**: `0x22` (`C2S_ValidatePacket5ByteItem_6FCED4F0`, `D2Game:0x6FCED4F0`, 51B — also the sole uncovered VA in Tier 3 `C2S` `79/80`).
- **Observable F3+ S2C (`12 / 122` uncovered in manifest F3+ corpus)**: `0x06` (`GameLogoutSuccess`, disconnect), `0x10` (`PlayerMoveToTarget`, mp-only), `0x16` (`MultipleUnitAssign`, registry-gated — proven via `probes/playerpos-town-walk.dll-trace.ndjson.gz`), `0x5C` (`PlayerLeftGame`, mp-only disconnect), `0x62` (`CanUseTownPortal`), `0x6A` (`NPCAction`), `0x7B` (`AssignSkillHotkey`), `0x8F` (`Pong`, Queue-0 — proven via `probes/q0-ping-town-walk.*` + F2 logon handshake), `0x91` (`SetNPCTalk`), `0x9A` (`SkillTriggeredOnLocation`, covered in K6 `[G]`), `0xA2` (`MercExpWord`, covered in `k6s2c-nm-merc-expword` `[G+T]`), `0xAF` (`CompressionInfo`, pre-F3 D2Net logon transport).
- **Global Enabled Non-NPC Monsters (`122 / 644` uncovered)** & **`MonAI` (`9 / 144` uncovered: `7` non-NPC + `2` NPC)**: Includes **`14 / 21` structurally unplaced / cut secondary entities** proven across all `2,077` unique DS1 files (`321:evilhole1`, `354:trap-melee`, `358:act2guard3`, `484..491:minionspawner1..8`, `523:act5barb2`, `535..536:act5barb3..4`; `kb/monsters/d2game-secondary-entities-reachability-113c.md`), **`4` unspawnable expansion summon/trap rows** (`414:invisopet`, `429..431`; `kb/monsters/d2game-expansion-summons-414-429-431-113c.md`), and remaining unused/rare variant rows.
- **LoD Class Skills (`26 / 210` non-selectable)**: All `26` are pure passive skills (`6` Ama, `4` Sor, `3` Nec, `10` Bar, `1` Dru, `2` Ass); `100.00%` of selectable (`184/184`) and active castable (`164/164`) LoD skills are verified.
- **Battle.net Event Trigger Layer (`#2106` Layer 3)**: `enableBattleNetEvents` (SOJ World Event counter & Uber key/organ cube recipes in Single-Player bridge) defaults to **`false`** so stock v1.13c SP behavior stays authentic unless explicitly opted in.
- **S2C Stack-Padding Masks (`#2096`)**: All padding normalizations live in a single unified module (`tools/oracle/lib/s2c-normalizer.ts`), every masked byte backed by a standalone `kb/network/` disassembly proof (zero ungrounded masks; `ORACLE_INVISIBLE_S2C_OPCODES` retired for OOF traces).
- **Verification Scope Note (`#2110`)**: Pre-merge `#2110` self-checks ran the full 7-config `npm run typecheck`, all live CLI parity/coverage/VA-trace gates, the live `13/13` pooled determinism benchmark, the live pooled×`--cover` isolation check, and `11` targeted Vitest suites (`11/11` files, `116/116` tests — including `#2106`/`#2107`/`#2108` Challenger suites, `headless-host.test.ts`, `parity-gate-invariants.test.ts`, and `boundaries.test.ts`); full-repository `npx vitest run` is executed separately by the final pre-merge Gate 1 run. No headless-browser screenshot checks were performed (R3).

---

## 8. Reproducible Verification Commands

```bash
# 1. Typecheck across all 7 TypeScript project configs (0 errors)
NODE_OPTIONS="--max-old-space-size=8192" npm run typecheck

# 2. Full Vitest suite (or targeted oracle/boundary suites with --maxWorkers=4)
npx vitest run

# 3. Zero-divergence cluster audit across all 230 manifest recordings (0 clusters, 0 exceptions)
npx tsx tools/oracle/cluster-play-divergences.ts --both --json

# 4. Live Tier 1/2/3 parity metrics, all 5 gates & docs/oracle/coverage.md sync check
npx tsx tools/oracle/report-parity-metrics.ts --check

# 5. Tier 3 real-DLL INT3 coverage floor (>= 4,089 / 4,810 = 85.00%) & deterministic k9-coverage check
python3 -B tools/oracle/k6/audit-dll-coverage.py --check-floor
npx tsx tools/oracle/k6/collect-play-coverage.ts --check --json

# 6. VA-trace AST & harness-pin audit (4,810 / 4,810 unique VAs, 0 violations)
python3 -B tools/oracle/callgraph/instrument-va-trace.py --check --json
node tools/oracle/callgraph/audit-va-trace-ast.mjs --mode check --json

# 7. Wine prefix pooling 13/13 manual-recording raw SHA-256 determinism benchmark (private ORACLE_BUILD)
OB=$(mktemp -d)
bash tools/oracle/hook/build.sh "$OB" && bash tools/oracle/headless/build.sh "$OB"
env -u ORACLE_PREFIX -u ORACLE_DISPLAY ORACLE_BUILD="$OB" \
  npx tsx tools/oracle/bench-headless-oracle.ts --pool-wine-prefixes --concurrency 1,4
rm -rf "$OB"

# 8. Composable play-recording filter checks (example: Hell Paladin Ubers, Normal Long-Tail, Multi-Client)
npx tsx tools/oracle/rerecord-play-recordings.ts --bot --group K9-UBERS --difficulty 2 --class 3 --check
npx tsx tools/oracle/rerecord-play-recordings.ts --bot --group K9-LONG --difficulty 0 --check
npx tsx tools/oracle/rerecord-play-recordings.ts --bot --group K9-MP --check

# 9. Batch pipeline with opt-in worker-exclusive Wine prefix pooling + Tier 3 INT3 coverage
#    (unset ORACLE_PREFIX; use a private ORACLE_BUILD for parallel worktrees)
OB=$(mktemp -d)
bash tools/oracle/hook/build.sh "$OB" && bash tools/oracle/headless/build.sh "$OB"
env -u ORACLE_PREFIX -u ORACLE_DISPLAY ORACLE_BUILD="$OB" \
  npx tsx tools/oracle/run-bot-parity-batch.ts --act 1 --concurrency 4 --pool-wine-prefixes --cover
rm -rf "$OB"
```
