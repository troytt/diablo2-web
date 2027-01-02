# Oracle 覆盖率基线（Diablo II LoD 1.13c 服务端复刻）

> 统计日期：2026-11-05，M23 收尾（分支 `feat/oracle-closeout`，基于 `main` @ `cb807325`）。
> **历史档案说明**：§1–§8 保留 2026-11-05 M23（14 个 K0/P5 `.oracle.ndjson.gz` 场景）的历史档案记录；K7 试点分母定义见 §9，按真实 DLL trace（F3+）严格口径重算的试点前基线（13 份手动录制）及实时自动度量见 §10（`npx tsx tools/oracle/report-parity-metrics.ts --write-docs`）。
> 本文档是"服务端复刻完成度"的统一度量；每完成一个里程碑（M23 起）都要重新计数并更新本页。
> 所有数字都可以复现，计数方法见文末"计数方法"一节。

## 1. 总表

| 维度 | Oracle 已覆盖（逐帧差分） | 原版全量 | 覆盖率 |
|---|---|---|---|
| 关卡 | 2：`1` Rogue Encampment、`2` Blood Moor | 136（Act1 39 / Act2 35 / Act3 28 / Act4 6 / Act5 28） | 1.5% |
| 难度 | 普通（`difficulty = 0`） | 3 | 1/3 |
| 地图种子 | 1（`seed = 12345`，所有场景同一张图） | 任意 | — |
| 游戏模式 | 单人，玩家数 1 | 多人、组队、`/players N`、PvP | — |
| 怪物类（出现在 golden trace 中） | 14：`zombie1`、`fallen1`、`quillrat1`、6 个城镇 NPC、`rogue1`、`cow`、`roguehire`、`claygolem`、`valkyrie`、`necroskeleton` | `MonStats.txt` 734 行（`enabled = 1` 的 703 行） | 2.0% |
| MonAI | 已移植并逐帧验证 5 个：`Zombie`、`NecroPet`（近战与跟随；`PetMove` 状态 1/3/5、远程分支未移植）、`Hireable`、`Npc`、`Idle` | `MonAI.txt` 148 行；启用怪物实际用到 144 种 | 3.4% |
| 技能（实机场景里主动选用） | 21 个（见 §3） | 玩家技能 210 / `Skills.txt` 357 行 | 10% |
| 技能（公式层） | 210 个玩家技能 × 等级 1..60 全部一致（`P5-formula-sweep.md`） | 210 | 100% |
| 任务 | 0 | 27（6 / 6 / 6 / 3 / 6） | 0% |
| C2S 封包类型（场景输入） | 6 种：`0x01`、`0x03`、`0x06`、`0x0C`、`0x0D`、`0x3C` | 游戏内处理器 91 个（`0x01..0x66` 去掉 11 个空槽，`kb/network/d2gs-c2s-dispatch-and-sizes-113c.md`） | 6.6% |
| S2C 封包 | 未纳入 Oracle trace（trace 记录的是服务端状态，不是封包） | `0x00..0xAF` | 0% |
| 函数映射（`function-map.md`） | 48 行：38 diff-verified、7 diff-observed、2 unverified、1 驱动 | D2Game + D2Common 数千个函数 | — |
| 逆向规范（`kb/`） | 179 篇 | — | — |

## 2. Golden 场景逐帧对齐

14 个场景，共 23,050 帧，已对齐 18,731 帧（81.3%）。新增的 Act 1 场景 `a1c-bloodmoor-fallen` 让分母变大，见 [`act1-plan.md`](./act1-plan.md)。

| 场景 | 总帧 | 已对齐 | 状态 / 第一处分歧 |
|---|---:|---:|---|
| `a1-bloodmoor-melee` | 1800 | 1800 | 全长零分歧 |
| `a1-town-walk` | 750 | 750 | 全长零分歧 |
| `p52-dot-ticks` | 1200 | 1200 | 全长零分歧 |
| `p52-item-defense` | 1600 | 1600 | 全长零分歧 |
| `p52-paladin-auras` | 1700 | 1700 | 全长零分歧 |
| `p52-paladin-merc-aura` | 1700 | 1700 | 全长零分歧 |
| `p52-sorceress-elemental` | 1800 | 1800 | 全长零分歧 |
| `p52-sorceress-fire-dot` | 1800 | 1800 | 全长零分歧 |
| `p52-necromancer-curses` | 2000 | 1516 | F1517 骷髅 #14 最大生命 757.5 vs 757.0（骷髅初始化 `0x6FC6E960` 未移植） |
| `p52-amazon-defense` | 1800 | 1225 | F1226 僵尸 #10 模式；F1206 一次未命中挥击玩家种子多抽 3 次，来源未明 |
| `p52-barbarian-warcries` | 1600 | 1104 | F1105 玩家坐标 y 差 1 |
| `p52-amazon-valkyrie` | 1500 | 989 | F990 女武神 y 差 1；F988 宠物种子多抽 1 次（`PetMove` 状态 1 未移植） |
| `p52-necromancer-poison-golem` | 1800 | 859 | F860 剧毒新星导弹提前 1 帧命中僵尸 #10 |
| `a1c-bloodmoor-fallen` | 2000 | 688 | F689 房间刷怪：Fallen 群第 4 只（#15，队长 #12 旁 (-2,+3)）在复刻中没有放下，游戏种子随之分歧 |

## 3. 实机场景主动选用的技能（21 个）

`32` Valkyrie、`41` Inferno、`47` Fire Ball、`51` Fire Wall、`53` Chain Lightning、`55` Glacial Spike、
`64` Frozen Orb、`66` Amplify Damage、`70` Raise Skeleton、`72` Weaken、`75` Clay Golem、`87` Decrepify、
`91` Lower Resist、`92` Poison Nova、`103` Thorns、`113` Concentration、`122` Fanaticism、`138` Shout、
`149` Battle Orders、`154` War Cry、`155` Battle Command。

另有被动技能（亚马逊的 Critical Strike / Dodge / Avoid / Evade 等）和佣兵技能（Inner Sight、Cold Arrow）在场景中生效，
但没有单独选用。

## 4. 公式层与客户端显示

| 类别 | golden 行数 | 已知不一致 |
|---|---:|---:|
| anim | 27,084 | 0 |
| block | 24,630 | 0 |
| dmg | 4,726 | 0 |
| exp | 24,823 | 0 |
| frames | 20,853 | 0 |
| hit | 11,090 | 0 |
| primitives | 19,715 | 0 |
| resist | 16,314 | 0 |
| skilleval | 4,818 | 0 |
| skills | 6,791 | 0 |
| stats | 25,244 | 0 |
| steal | 19,942 | 0 |

golden 文件里是抽样后的向量；harness 全量扫描（约 800 万个值）的一致率见 `P5-formula-sweep.md`。

客户端显示（P5.4）：9 组面板 golden，每组 90..111 个字段，`client-ui-known-mismatches.json` 为空。

## 5. 各幕范围（用于 M24..M28）

怪物类按 `Levels.txt` 的 `mon1..10` / `nmon1..10` / `umon1..10` 统计，不含预设 Boss 与 SuperUnique。

| 幕 | 关卡 | 怪物类 | 需要的 MonAI | 已移植 | 任务 |
|---|---:|---:|---:|---|---:|
| Act1 | 39 | 57 | 19 + 预设 5（`Andariel`、`BloodRaven`、`Griswold`、`Smith`、`NpcOutOfTown`） | `Zombie` | 6 |
| Act2 | 35 | 58 | 24 + 预设（`Duriel`、`Summoner`、`SandMaggotQueen` 等） | `Zombie` | 6 |
| Act3 | 28 | 57 | 29 + 预设（`Mephisto`、`HighPriest` 等） | `Zombie` | 6 |
| Act4 | 6 | 21 | 13 + 预设（`Izual`、`Diablo` 等） | 无 | 3 |
| Act5 | 28 | 174 | 54 + 预设（`BaalCrab`、`Nihlathak`、`Ancient` 等） | 无 | 6 |

Act1 需要新移植的 MonAI（括号内为使用该 AI 的怪物类数）：
`Fallen`(4)、`QuillRat`(4)、`CorruptRogue`(4)、`FallenShaman`(4)、`Skeleton`(4)、`Goatman`(4)、`CorruptArcher`(4)、
`SkeletonMage`(4)、`Bighead`(4)、`Brute`(3)、`CorruptLancer`(3)、`SkeletonBow`(3)、`FoulCrowNest`(2)、`BloodHawk`(2)、
`Wraith`(2)、`Fetish`(1)、`Arach`(1)、`Vampire`(1)，以及预设的 `Andariel`、`BloodRaven`、`Griswold`、`Smith`、`NpcOutOfTown`。

## 6. 代码规模

| 项 | 数值 |
|---|---:|
| `src/server` TS 文件 / 行数 | 333 / 152,917 |
| `src/common` TS 行数（含生成的数据表） | 550,827 |
| 文件名带 `113c` 的移植模块（不含生成表）/ 行数 | 70 / 50,987 |

"带 `113c` 的模块"只是移植代码的近似口径：有些 1:1 移植写在老文件里，也有一些 `113c` 文件只是部分移植。

## 7. 进度指标

后续统一用这两个比例汇报进度，不再用笼统的百分比：

1. **函数映射验证率** = diff-verified 行数 / function-map 登记行数（当前 38 / 48）。
2. **场景对齐率** = 已对齐帧数 / 计划场景总帧数（当前 18,731 / 23,050；每新增一个里程碑的场景，分母都会变大）。

## 8. 计数方法

- 关卡、怪物、MonAI、技能、SuperUnique：从 MPQ 读取 `Levels.txt`、`MonStats.txt`、`MonAI.txt`、`Skills.txt`、`SuperUniques.txt`
  （`src/baker/mpq-archive-source.ts` 的 `getSharedMountedArchives().readText(...)`），去掉 `Expansion` 分隔行和空行。
- 关卡与怪物类的"已覆盖"：遍历 `tests/fixtures/oracle/golden/*.oracle.ndjson.gz` 的每一帧，取 `t0`（玩家）和 `t1`（怪物）的
  `level` 字段（unit field 第 8 列）以及 `class` 字段。`a1-town-walk` 第 2 帧玩家的 level 字段是加载过程中的临时值 30，不计入。
- 技能与 C2S 类型：解析 `tests/fixtures/oracle/scenarios/*.json` 的 `inputs`；`0x3C` 的第 1..2 字节（小端）是技能 id。
- 场景对齐：`parity-baseline.json` 的值减 1（以总帧数为上限），与 `tools/oracle/parity-report.ts` 的输出一致。
- function-map：统计 `docs/oracle/function-map.md` 中以 `| D2` / `| Fog` 开头的表格行，按最后一列的状态分类。
- 代码行数：`git ls-files` 列出文件后逐个计行。

## 9. K7 第一幕普通难度试点分母定义（`#2056`）

> 以下分母由 1.13c 原始 MPQ 表自动抽取并由 `tests/oracle/play/act1-catalog.test.ts` 校验，为 K7 机器人录制真 DLL 对拍试点（Milestone #38）的统一口径。
> 复现命令：`npx tsx tools/oracle/extract-act1-catalog-data.ts`（JSON 输出：`npx tsx tools/oracle/extract-act1-catalog-data.ts --json`）。

| 维度 | K7 第一幕普通难度分母 | 全局 1.13c 分母 | 口径与来源 |
|---|---:|---:|---|
| 关卡（Levels） | **38**（`L1..L38`，明确排除 `L39` 秘密奶牛关 `Moo Moo Farm`） | 136 | `Levels.txt` (`Act = 0`, `Id = 1..38`)，按 `G1..G6` 无重叠划分为 `3 / 6 / 5 / 9 / 9 / 6` 关 |
| 怪物类（`Levels.txt` 常规 + 精英池） | **56**（`mon1..10` 54 类 ∪ `umon1..10` 54 类，排除 `npc = 1`） | **644**（`MonStats.txt` `enabled = 1 && npc != 1`；全表 734 行、启用 703 行、城镇 NPC 59 行） | `Levels.txt` + `MonStats.txt`；其中仅 `umon` 2 类（`15:foulcrow1`、`16:foulcrow2`）、仅 `mon` 2 类（`206:crownest1`、`207:crownest2`），不含 `391:hellbovine` |
| 怪物类（预设 / SuperUnique Boss） | **5**（`156:andariel`、`267:bloodraven`、`276:skmage_pois3` [Bone Ash]、`365:griswold`、`402:smith`） | — | `MonPreset.txt` (`Act = 1`) + `SuperUniques.txt` + `MonStats.txt`（不含 `The Cow King`） |
| 怪物类（第一幕敌对合计） | **61**（`56 + 5`，零城镇 NPC） | **644** | 城镇 NPC 排除表由 `MonStats.txt` (`npc = 1`, 59 类) 严格派生 |
| 任务（全任务链与里程碑） | **6 条全任务链 / 19 个关键里程碑** | 27 | `D2Game.dll` `0x6FD2DBF0` `Woo!` 字索引：`Word 1` A1Q1 (3)、`Word 2` A1Q2 (3)、`Word 3` A1Q5 马鲁斯 (3)、`Word 4` A1Q3 凯恩 (5)、`Word 5` A1Q4 高塔 (2)、`Word 6` A1Q6 安达利尔 (2) + `Word 7` 通行第二幕 (1)；另 `Word 41 (0x29)` 为阿卡拉洗点标记 |
| 技能（Skills） | 保留 13 份手动录制的法师元素 / 圣骑士光环流派技能构建 | **150**（经典 5 职业）/ **210**（LoD 7 职业）；`Skills.txt` 共 357 行 | 实机覆盖按真 DLL `in` 记录中 `rc = 0` 的 `C2S 0x3C` 及施法封包单独统计 |

### G1–G6 分组与 `numMon = 3` 多种子规则

- **G1–G6 38 关完整划分**（见 `tools/oracle/act1-normal-catalog.json`，共 28 个单元）：
  - **G1**（3 关）：`1, 2, 8` + A1Q1 邪恶洞窟（含法师 + 圣骑士两套基线单元）
  - **G2**（6 关）：`3, 9, 13, 17, 18, 19` + A1Q2 埋骨之地（血鸟 `267` → 卡夏佣兵）
  - **G3**（5 关）：`4, 10, 14, 5, 38` + A1Q3 拯救凯恩（格里斯沃德 `365` → 阿卡拉戒指 + 凯恩）
  - **G4**（9 关）：`6, 11, 15, 20, 21, 22, 23, 24, 25` + A1Q4 遗忘之塔（女伯爵 `45` + 宝箱爆金）
  - **G5**（9 关）：`7, 12, 16, 26, 27, 28, 29, 30, 31` + A1Q5 贸易工具（铁匠 `402` → 恰西注魔）
  - **G6**（6 关）：`32, 33, 34, 35, 36, 37` + A1Q6 杀戮姐妹（骨灰 `276`、安达利尔 `156` → 瓦瑞夫东行至 L40 鲁·高因）
- **`numMon = 3` 多种子覆盖**：`Levels.txt` 中所有第一幕普通战斗关卡均设定 `NumMon = 3`，单一种子最多仅抽取 3 种候选怪物。目录为 7 个独占单关且候选池超过 3 类的关卡（`L3`、`L4`、`L5`、`L6`、`L7`、`L26`、`L27`）配置了确定性副种子单元，确保全部 56 类 `Levels.txt` 怪物 + 5 个预设 Boss（61 类）均可完整触发。
- **相关校验文件**：`tools/oracle/extract-act1-catalog-data.ts`、`tools/oracle/act1-catalog-schema.ts`、`tools/oracle/act1-normal-catalog.json`、`tests/oracle/play/act1-catalog.test.ts`。

<!-- K7-METRICS:START -->
## 10. K7/K8 自动化真 DLL 对拍度量（`#2059` / `#2067`）

> 本节由 `npx tsx tools/oracle/report-parity-metrics.ts --write-docs` 从真实 1.13c DLL trace（`*.dll-trace.ndjson.gz`，F3+ 锁步窗口）自动计算生成；一致性校验命令：`npx tsx tools/oracle/report-parity-metrics.ts --check`。
> **历史档案区分**：上文 §1–§8 为 **2026-11-05 历史档案基线**（M23 收尾 `cb807325`，14 个 K0/P5 `.oracle.ndjson.gz` 场景，当时尚无 13 份 `#2037` 手动录制）。下表按 K7/K8 严格 DLL trace 口径重算了 **K7 试点前基线（`main` @ `62d02495` 13 份手动录制：13/13 零分歧、20,596/20,596 帧、关卡 3/38、第一幕怪物 3/56 + 0/5、全局非 NPC 16/644、经典技能 106/150 选用 / 86/150 施法、任务 0/6 [0/19]、真 DLL 函数覆盖 3,516/4,810 = 73.10%）**，并与当前机器人录制及全五幕 + 奶牛关普通难度进度并列展示。
> **任务证据采集决策（Option A — 零 Hook 风险）**：全 27 条主线任务（82 个里程碑）+ 秘密奶牛关传送门（2 个里程碑，共 84 个里程碑）直接解析真实 DLL 在 `s2c[]` 中发出的原版任务与物品封包（`0x28` 玩家任务字、`0x29` 局内任务字、`0x5D` 状态、`0x50` 任务物品状态、`0x52` 任务历史、`0x61` 切幕/通关、`0x89` 特殊事件、`0x03` 切幕加载、`0x9C/0x9D` 任务物品、`0x51/0x0E` 任务机关状态，及 `t0[7]`/`t1[1]` 关卡与 Boss 状态），配合合法 `C2S 0x40` 检查点，不修改 `d2oracle.c` 钩子格式。

### 10.1 Tier 1 — 录制级与帧级真 DLL 对拍率

| 录制集 | 零分歧 / 总录制 | 录制零分歧率 | 分歧 | 阻塞 | 帧级完全一致 / 对比帧（F3+） | 帧级一致率 |
|---|---:|---:|---:|---:|---:|---:|
| 手动录制（`recordings/`，试点前基线） | 19 / 19 | 100.00% | 0 | 0 | 233,946 / 233,946 | 100.00% |
| 机器人录制（`bot-recordings/`） | 371 / 371 | 100.00% | 0 | 0 | 1,056,630 / 1,056,630 | 100.00% |
| **合计（Manual + Bot）** | **390 / 390** | **100.00%** | 0 | 0 | **1,290,576 / 1,290,576** | **100.00%** |

**已加载普通难度目录执行进度（130 / 130 = 100.00%，已加载范围：Act 1, Act 2, Act 3, Act 4, Act 5, Cow）**：零分歧 130、分歧 0、阻塞 0、未运行 0；其中已登记例外（exception，不计入覆盖）0。

| 分组 | 目录单元数 | 零分歧 | 分歧 | 阻塞 | 未运行 | 其中已登记例外 |
|---|---:|---:|---:|---:|---:|---:|
| G1 | 3 | 3 | 0 | 0 | 0 | 0 |
| G2 | 5 | 5 | 0 | 0 | 0 | 0 |
| G3 | 6 | 6 | 0 | 0 | 0 | 0 |
| G4 | 5 | 5 | 0 | 0 | 0 | 0 |
| G5 | 7 | 7 | 0 | 0 | 0 | 0 |
| G6 | 2 | 2 | 0 | 0 | 0 | 0 |
| A2G1 | 5 | 5 | 0 | 0 | 0 | 0 |
| A2G2 | 7 | 7 | 0 | 0 | 0 | 0 |
| A2G3 | 8 | 8 | 0 | 0 | 0 | 0 |
| A2G4 | 4 | 4 | 0 | 0 | 0 | 0 |
| A2G5 | 4 | 4 | 0 | 0 | 0 | 0 |
| A3G1 | 7 | 7 | 0 | 0 | 0 | 0 |
| A3G2 | 9 | 9 | 0 | 0 | 0 | 0 |
| A3G3 | 11 | 11 | 0 | 0 | 0 | 0 |
| A3G4 | 3 | 3 | 0 | 0 | 0 | 0 |
| A4G1 | 11 | 11 | 0 | 0 | 0 | 0 |
| A4G2 | 1 | 1 | 0 | 0 | 0 | 0 |
| A5G1 | 6 | 6 | 0 | 0 | 0 | 0 |
| A5G2 | 7 | 7 | 0 | 0 | 0 | 0 |
| A5G3 | 5 | 5 | 0 | 0 | 0 | 0 |
| A5G4 | 5 | 5 | 0 | 0 | 0 | 0 |
| A5G5 | 6 | 6 | 0 | 0 | 0 | 0 |
| COW | 3 | 3 | 0 | 0 | 0 | 0 |

**已登记例外（documented exceptions）：0**。例外单元属于分歧或阻塞，**不计入任何覆盖率**，也不同于未说明的普通分歧；每条必须同时具备 `exceptionReason`、磁盘上存在的 `kb/` 反汇编证明（`exceptionKbProof`）与 Gitea issue。

### 10.2 Tier 2 — 四维内容覆盖率（仅计入零分歧真 DLL Trace F3+ 证据）

> 严格校验门禁：仅当 `outcome !== "blocked" && dllFirstDivergence === null && dllFirstStateDivergence === null` 时才计入已验证覆盖率；绝不以录制文件名或目录预期字段推断覆盖。

| 维度 | 2026-11-05 历史档案（K0/P5） | 手动录制（19 份，试点前基线） | 机器人录制（Bot） | **当前合并（Manual ∪ Bot）** | 分母与口径 |
|---|---|---|---|---|---|
| 关卡 — 第一幕普通（`L1..L38`） | 2 / 39（含 L39 口径） | 15 / 38 (39.47%) | 38 / 38 (100.00%) | **38 / 38 (100.00%)** | 38（`t0[7]`，排除 L39 奶牛关） |
| 关卡 — 全局普通可玩（`L1..L132`） | 2 / 132 (1.52%) | 50 / 132 (37.88%) | 132 / 132 (100.00%) | **132 / 132 (100.00%)** | 132（全五幕 + L39；排除地狱专属 L133..L136） |
| 关卡 — 全局（`1..136`） | 2 / 136 (1.47%) | 50 / 136 (36.76%) | 136 / 136 (100.00%) | **136 / 136 (100.00%)** | 136（全五幕 `Levels.txt`） |
| 怪物类 — 第一幕 `Levels.txt`（非 NPC） | 3 / 57（旧口径含奶牛） | 26 / 56 (46.43%) | 56 / 56 (100.00%) | **56 / 56 (100.00%)** | 56（`t1[1]` 排除 `npc=1`） |
| 怪物类 — 第一幕预设 Boss（非 NPC） | 0 / 5 (0.00%) | 2 / 5 (40.00%) | 5 / 5 (100.00%) | **5 / 5 (100.00%)** | 5（血鸟/铁匠/格里斯沃德/骨灰/安达利尔） |
| 怪物类 — 全局普通 `Levels.txt` 并集（非 NPC） | 3 / 244 (1.23%) | 89 / 244 (36.48%) | 244 / 244 (100.00%) | **244 / 244 (100.00%)** | 244（`L1..L132` `mon ∪ umon` 非 NPC） |
| 怪物类 — 分幕预设/脚本 Boss 槽位 | 0 / 23 (0.00%) | 13 / 23 (56.52%) | 23 / 23 (100.00%) | **23 / 23 (100.00%)** | 23（Act 1:5 / Act 2:4 / Act 3:4 / Act 4:3 / Act 5:7） |
| 怪物类 — 全局有效非 NPC（不含废弃） | 14 / 703（旧口径含 6 NPC） | 204 / 532 (38.35%) | 526 / 532 (98.87%) | **532 / 532 (100.00%)** | 532（`MonStats.txt` 644 启用非 NPC − 112 废弃/仅客户端/不可达；排除类见下表另列，不计入百分比；活跃未覆盖 0（#2122/#2123/#2124 全部闭环）） |
| 怪物类 — Act 5 NM/Hell Guest Monsters（`K9-A5NMH`） | — | 53 / 150 (35.33%) | 150 / 150 (100.00%) | **150 / 150 (100.00%)** | 150（`L110..L131` `nmon` 143/143 含 `L110 [575,580,605]` 3/3 & `617:cr_lancer8`、排除 `540..542` + 7 客座随从 7/7；20 关 20/20；仅计 `d∈{1,2}` 零分歧 F3+） |
| 地狱红门 & 地表暗黑（`K9-UBERS`，`#2106`） | — | 0 / 31 (0.00%) | 31 / 31 (100.00%) | **31 / 31 (100.00%)** | 31 类（`{333, 704..733}` 含 `723:cr_lancer8`；关卡 `L133..L136` 4/4；7 Boss 实杀 7/7；11 召唤物 11/11；`MonAI[144..147]` 4/4；仅计 `d=2` 零分歧 F3+） |
| 怪物 AI — `MonAI.txt`（`MonStats.AI`，不含废弃） | — | 97 / 137 (70.80%) | 137 / 137 (100.00%) | **137 / 137 (100.00%)** | 137（144 启用引用 − 7 废弃/不可达，排除类另列不计入百分比；非 NPC 128 / 128 (100.00%)；资料片召唤/陷阱 AI 11 / 11 (100.00%)；活跃未覆盖 0；#2125 已清零） |
| 技能 — 经典 5 职业（`0x3C` 选用 / 实发施法） | 21 / 150 (14.00%) | 113 / 150 (75.33%) / 93 / 150 (62.00%) | 76 / 150 (50.67%) / 66 / 150 (44.00%) | **127 / 150 (84.67%)** / **107 / 150 (71.33%)** | 150（可选 127 / 127 (100.00%)；可施放主动 107 / 107 (100.00%)） |
| 技能 — LoD 7 职业（`0x3C` 选用 / 实发施法） | 21 / 210 (10.00%) | 132 / 210 (62.86%) / 109 / 210 (51.90%) | 133 / 210 (63.33%) / 123 / 210 (58.57%) | **184 / 210 (87.62%)** / **164 / 210 (78.10%)** | 210（可选 184 / 184 (100.00%)；可施放主动 164 / 164 (100.00%)；全表选用 189 / 施法 169） |
| 任务 — 第一幕全任务链（含奖励/切幕） | 0 / 6 (0.00%) | 3 / 6 (50.00%) | 6 / 6 (100.00%) | **6 / 6 (100.00%)** | 6（第一幕全里程碑通过） |
| 任务 — 全局五幕全任务链（`A1..A5`） | 0 / 27 (0.00%) | 6 / 27 (22.22%) | 27 / 27 (100.00%) | **27 / 27 (100.00%)** | 27（+ 奶牛传送门 PASS） |
| 任务 — 全局关键里程碑（含奶牛传送门） | 0 / 84 (0.00%) | 22 / 84 (26.19%) | 84 / 84 (100.00%) | **84 / 84 (100.00%)** | 84（第一幕 19 + 2–5 幕 63 + 奶牛 2） |
| 协议 — 功能 C2S 封包（`rc = 0`，F3+，不含恒错桩） | 6 / 82 (7.32%) | 57 / 81 (70.37%) | 76 / 81 (93.83%) | **81 / 81 (100.00%)** | 81（`D2Game:0x6FD1A078` 原始 81 / 82 (98.78%) − 1 排除 `0x22`；单人有效 79 / 79 (100.00%)，原始 79 / 80 (98.75%)） |
| 协议 — 可观测 F3+ S2C 封包（`s2cPre ∪ s2c ∪ s2cPost`，单人有效） | — | 91 / 110 (82.73%) | 110 / 110 (100.00%) | **110 / 110 (100.00%)** | 110（单人原始 111 / 114 (97.37%) − 4 排除；**含多人有效 118 / 118 (100.00%)**，原始 119 / 122 (97.54%)，`kb/network/d2gs-s2c-reachable-opcodes-113c.md`；未覆盖有效项：无） |

#### 分幕与全局普通难度覆盖汇总（Manual ∪ Bot，零分歧 F3+）

| 幕次范围 | 关卡（Normal） | `Levels.txt` 怪物（非 NPC） | 预设/脚本 Boss | 全任务链 | 里程碑 |
|---|---:|---:|---:|---:|---:|
| Act 1 (L1..L38) | 38 / 38 (100.00%) | 56 / 56 (100.00%) | 5 / 5 (100.00%) | 6 / 6 (100.00%) | 19 / 19 (100.00%) |
| Act 2 (L40..L74) | 35 / 35 (100.00%) | 58 / 58 (100.00%) | 4 / 4 (100.00%) | 6 / 6 (100.00%) | 20 / 20 (100.00%) |
| Act 3 (L75..L102) | 28 / 28 (100.00%) | 57 / 57 (100.00%) | 4 / 4 (100.00%) | 6 / 6 (100.00%) | 18 / 18 (100.00%) |
| Act 4 (L103..L108) | 6 / 6 (100.00%) | 21 / 21 (100.00%) | 3 / 3 (100.00%) | 3 / 3 (100.00%) | 10 / 10 (100.00%) |
| Act 5 (L109..L132) | 24 / 24 (100.00%) | 52 / 52 (100.00%) | 7 / 7 (100.00%) | 6 / 6 (100.00%) | 15 / 15 (100.00%) |
| Cow (L39) | 1 / 1 (100.00%) | 1 / 1 (100.00%) | — | PASS (Portal) | 2 / 2 (100.00%) |
| **全局普通合计（`L1..L132` / `136`）** | **132 / 132 (100.00%)** | **244 / 244 (100.00%)** | **23 / 23 (100.00%)** | **27 / 27 (100.00%)** | **84 / 84 (100.00%)** |

#### 难度与 `/players` 覆盖矩阵（Manual ∪ Bot，零分歧 F3+）

| 难度 | 零分歧录制数 | F3+ 帧数 | 观测关卡数 | 观测非 NPC 怪物类 | 已覆盖 `playersX` |
|---|---:|---:|---:|---:|---|
| Normal (d=0) | 267 | 639,867 | 132 | 377 | `1`, `4`, `8` |
| Nightmare (d=1) | 53 | 250,380 | 132 | 344 | `1`, `4`, `8` |
| Hell (d=2) | 70 | 400,329 | 136 | 407 | `1`, `4`, `8` |
| **合计（跨难度）** | **390** | **1,290,576** | **136** | **532** | `/players 1` (381)、`/players 4` (3)、`/players 8` (6) |

#### 按难度深度覆盖审计（关卡 / 职业 / 多人 / 长局，Manual ∪ Bot，零分歧 F3+）

| 难度 | 普通可玩关卡（`L1..L132`） | 职业录制数（`Ama/Sor/Nec/Pal/Bar/Dru/Ass`，F3+ `t0[1]`） | `>= 2` 职业数 | 多人录制数（权威 Trace） | 单局最大 F3+ 帧数 | 长局录制数（`>= 45,000f`） |
|---|---:|---|---:|---:|---:|---:|
| Normal (d=0) | 132 / 132 (100.00%) | `9 / 223 / 13 / 23 / 10 / 6 / 5` | 7 / 7 | 18 | 45,058 | 1 |
| Nightmare (d=1) | 132 / 132 (100.00%) | `2 / 33 / 3 / 4 / 4 / 4 / 4` | 7 / 7 | 1 | 45,058 | 1 |
| Hell (d=2) | 132 / 132 (100.00%) | `4 / 43 / 6 / 14 / 8 / 4 / 3` | 7 / 7 | 4 | 56,658 | 2 |

- **主客户端职业录制数（`Ama/Sor/Nec/Pal/Bar/Dru/Ass`，F3+ `t0[uid=1]`）**：Normal (d=0) `6 / 223 / 10 / 11 / 9 / 4 / 4` (7/7)、Nightmare (d=1) `2 / 33 / 3 / 3 / 4 / 4 / 4` (7/7)、Hell (d=2) `2 / 41 / 3 / 12 / 7 / 3 / 2` (7/7)。

- **已验证关卡 ID（第一幕普通）**：L1, L2, L3, L4, L5, L6, L7, L8, L9, L10, L11, L12, L13, L14, L15, L16, L17, L18, L19, L20, L21, L22, L23, L24, L25, L26, L27, L28, L29, L30, L31, L32, L33, L34, L35, L36, L37, L38（尚缺 0 关）。
- **已排除城镇 NPC 观测审计**：F3+ trace 共观测到 51 类 `npc=1` 城镇 NPC（146, 147, 148, 150, 152, 154, 155, 175, 176, 177, 178, 195, 196, 198, 199, 200, 201, 202, 203, 204, 205, 210, 244, 245, 246, 251, 252, 253, 254, 255, 257, 264, 265, 266, 270, 294, 296, 297, 331, 367, 405, 406, 408, 511, 512, 513, 514, 515, 520, 521, 527），已全部从怪物覆盖率排除。
- **已验证技能分职业统计（选用 / 施法）**：ama 24/24、sor 26/26、nec 27/27、pal 30/10（含被动光环）、bar 20/20、dru 29/29、ass 28/28、generic 5/5（未归属施法封包：0）。
- **资料片召唤/陷阱与 `MonAI` 覆盖**：已验证有效 `MonAI` 137 / 137 (100.00%)（非 NPC 128 / 128 (100.00%)；全表 148 行 = 137 有效 + 7 废弃/不可达另列 + 4 未被启用怪物引用；活跃未覆盖 0；#2125 已清零）；资料片可达召唤/陷阱类 18 / 18 (100.00%)、资料片可达 `MonAI` 11 / 11 (100.00%)（AssassinSentry, BladeCreeper, DeathSentry, ShadowWarrior, ShadowMaster, Raven, DruidWolf, Totem, Vines, CycleOfLife, DruidBear）。

#### 已排除废弃 / 不可达类审计（另列，不计入总百分比）

> 全部排除项均经 1.13c MPQ 全表、全量 `2,077` 份 DS1 解码（`LvlPrest` + `LvlSub`）与原生 DLL 反汇编逐行证实：`D1..G`（93 类）为 0 MPQ 引用 / 0 DS1 摆放 / 0 `D2Game.dll` 直接常量刷怪；`C`（14 类小动物，`#2124`）的 `Levels.bin cmon1..4` 仅由 `D2Client:0x6FAC8370` 读取（`D2Game.dll` 全部 16 处 `#10014` 零访问），且 `D2Game:0x6FC66FC0` 拒绝 `MonStats2 bit 0x0D`（拦下 `149:chicken` 全部 22 处 DS1 摆放）；`H`（4 类动态派生变体，`#2122`）均无 `Levels.txt` / DS1 摆放——`566:baaltentacle5` 受 `D2Common.#10751` arg6 `nDiff∈{0,1,2}` 封顶于 `565`，`467:suicideminion7` 唯一变形点 `0x6FC2D850` 需 `459:minion7`（仅 `L129` `MonLvl1Ex=40`）与鞭挞者共存且被 `0x6FC38079`（`align==2` 禁放 Skill #295）与 `D2Common.#10666` (`0x6FDD4D30`) 封堵跨阵营/复活，`551:painworm1`（仅由 `Skills[300].summon` / `0x6FC42B34 push 0x227` 作为基类传入 `D2Common.#10581`）与 `553:painworm3` 因 `#10581` 无视难度按 `Levels.bin[+0x16]=MonLvl1Ex+1` 查表（136 关中无 `35`，Defiler 关卡 `L123/124/128/130` 恒产 `552/554/555`，且 `#11085`、`0x6FC2C15A` 与死亡态 `0x68 corpse_nodraw` 封堵跨关）永不生成；`I`（1 类 `574:worldstoneeffect`，`#2123`）唯一 DS1 摆放 `wstone01.ds1 (137,135)` 写死 `dwFlags=1`，经 `D2Common:0x6FD5B9FF -> 0x6FD59F00` 透传且零清位，被 `D2Game:0x6FD0147C/0x6FD0153C` 恒跳过。每组均对应独立 `kb/monsters/` 证明文档（见下表）。门禁采用 fail-closed：若任意排除 ID 在真实 DLL trace 中出现，`--check` 立即失败。

| 维度 / 分组 | 数量 | 实测观测 | ID 清单 | 证据文档 |
|---|---:|---:|---|---|
| 非 NPC 怪物 — D1. 未摆放次级实体（`#2109` 全量 2,077 DS1 = 0） | 14 | 0 | `321, 354, 358, 484, 485, 486, 487, 488, 489, 490, 491, 523, 535, 536` | `kb/monsters/d2game-secondary-entities-reachability-113c.md` |
| 非 NPC 怪物 — D2. 不可生成资料片召唤行 | 4 | 0 | `414, 429, 430, 431` | `kb/monsters/d2game-expansion-summons-414-429-431-113c.md` |
| 非 NPC 怪物 — E. 零引用废弃特殊怪物族（Gorgon/MaggotQueen2..5/QuillBear/Turret/Catapult4 等） | 23 | 0 | `34, 35, 36, 37, 285, 286, 287, 288, 313, 314, 315, 316, 317, 332, 348, 349, 350, 355, 500, 519, 560, 572, 573` | `kb/monsters/d2game-deprecated-unreachable-monsters-113c.md` |
| 非 NPC 怪物 — F. 未入 `Levels.txt` 刷怪池的经典 / LoD 备用色板变体 | 37 | 0 | `33, 49, 67, 73, 76, 89, 116, 119, 121, 123, 130, 145, 168, 169, 209, 212, 213, 241, 274, 275, 278, 282, 375, 379, 380, 396, 400, 444, 445, 448, 460, 468, 474, 477, 504, 505, 550` | `kb/monsters/d2game-deprecated-unreachable-monsters-113c.md` |
| 非 NPC 怪物 — G. 未入 `Levels.txt` `nmon` 的 Act 5 客串怪备用变体 | 15 | 0 | `577, 581, 582, 583, 584, 585, 591, 592, 593, 599, 601, 604, 627, 657, 663` | `kb/monsters/d2game-deprecated-unreachable-monsters-113c.md` |
| 非 NPC 怪物 — C. 客户端环境小动物 / 零引用小动物（`#2124`；`cmon` 仅 `D2Client` 读取，`bit0D` 服务端拒绝） | 14 | 0 | `149, 151, 157, 158, 159, 227, 268, 269, 283, 318, 319, 320, 339, 556` | `kb/monsters/d2game-client-only-critters-113c.md` |
| 非 NPC 怪物 — H. 不可达动态派生变体（`#2122`；`nDiff` 上界 / `align==2` 禁鞭 / `MonLvl1Ex+1` 断档） | 4 | 0 | `467, 551, 553, 566` | `kb/monsters/d2game-unreachable-dynamic-monsters-467-551-553-566-113c.md` |
| 非 NPC 怪物 — I. DS1 `dwFlags=1` 永久禁用预设（`#2123`；`0x6FD5B9FF -> 0x6FD0153C` 跳过） | 1 | 0 | `574` | `kb/monsters/d2game-unreachable-presets-537-539-574-113c.md` |
| **非 NPC 怪物排除合计** | **112** | **0** | 原始 644 启用非 NPC − 112 排除 = **532 有效分母**（活跃未覆盖 0（#2122/#2123/#2124 全部闭环）） | 见各分组 `kb/monsters/` 证明文档 |
| 废弃 / 不可达 NPC 行（`npc=1`） | 7 | 0 | `185, 272, 377, 378, 537, 538, 539`（`185, 272, 377, 378` 为 0 DS1，其中 `272` 对应 `MonAI 62`；`270:rogue2` / `MonAI 60` 已证由 Act 1 环境刷怪链 `0x6FC4CBE0→0x6FC67820→0x6FC67660` 可达并由 `k9-t2-rogue2-monai60-l32` 实测覆盖；`537..539` 仅 `MtnTop.ds1` 3 处摆放，被 `D2Common:0x6FD5B947` 解析期无条件重映射为 `UNIT_OBJECT 476..474`，对应 `MonAI 132`） | `kb/monsters/d2game-deprecated-unreachable-monsters-113c.md`, `kb/monsters/d2game-unreachable-presets-537-539-574-113c.md` |
| **废弃 / 不可达 `MonAI`（启用怪物全已排除）** | **7** | **0** | `62:TownRogue`, `75:QuillMother`, `82:InvisoSpawner`, `87:Trap-Melee`, `88:7TIllusion`, `103:InvisoPet`, `132:AncientStatue`（非 NPC 另移出仅剩城镇 NPC 引用的 `32:Npc`，有效分母 137 / 非 NPC 128；另 4 行未被启用怪物引用：`0:None`, `46:ElementalBeast`, `83:MosquitoNest`, `143:ShadowMasterNoInit`） | `kb/monsters/d2game-deprecated-unreachable-monsters-113c.md`, `kb/monsters/d2game-unreachable-presets-537-539-574-113c.md` |

- **未覆盖有效非 NPC 怪物（0 类，#2122/#2123/#2124 全部闭环）**：无；Tier 3 单人可达未覆盖函数（`0`）追踪见 #2126。
- **任务 S2C 封包观测计数（零分歧 F3+）**：`0x28`=1,004、`0x29`=435、`0x5D`=388、`0x50`=110、`0x52`=491、`0x61`=14、`0x89`=73、`0x03`=156。
- **协议封包覆盖明细（零分歧 F3+）**：功能 C2S 有效 **81 / 81 (100.00%)**（单人有效 79 / 79 (100.00%)；原始 81 / 82 (98.78%)，排除恒错桩 0x22，活跃未覆盖：无）；可观测 F3+ S2C（含 `#2098` `s2cPre`/`s2cPost` 帧外封包，`0x6A` 已实测覆盖）单人有效 **110 / 110 (100.00%)**（原始 111 / 114 (97.37%)，单人活跃未覆盖：无）、含多人有效 **118 / 118 (100.00%)**（原始 119 / 122 (97.54%)，排除 0x06, 0x16, 0x7B, 0xAF，剩余仅多人专属：无）。

#### 已排除 / 分类协议操作码审计（另列，不计入有效百分比）

> 原始分母（C2S `82` / SP `80`、S2C `122` / SP `114`）保持不变；有效分子严格按 `observed ∩ (BASE \ EXCLUDED)` 计算（永不虚高 >100%）。`S2C 0x6A`（`NPCAction`）已通过 `D2Common.#11129` + Phase-1 弓箭格挡 + Phase-2 野蛮人嘲讽在 `k9-t2-s2c-0x6a-block-target` 零分歧实测命中，不属排除项。`MULTIPLAYER_ONLY_S2C_OPCODES_113C` 全部 8 项（含 `0x10` 与 `0x5C`）均保持在单人范围外并计入含多人有效分母 `118` 内。门禁采用 fail-closed：若 `C2S 0x22`（`rc=0`）或 `S2C 0x16`（`strictly_unreachable`/`special_config`）在默认配置 F3+ 真实 DLL trace 中出现，`--check` 立即失败。

| 方向 / 分组 | 类别 | 数量 | 默认 F3+ 实测 | 操作码 | 证据文档 / 探针 |
|---|---|---:|---:|---|---|
| C2S — 恒返回错误码桩处理器（`0x6FCED4F0` 恒返 `3`/非零，不可能 `rc===0`） | `constant_error_stub` | 1 | 0 | `0x22` | `kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md` |
| S2C — 非默认注册表开关（`PlayerPos=1`，已由真实 DLL 探针验证） | `special_config` | 1 | 0 | `0x16` | `kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md`（探针：`tests/fixtures/oracle/play/probes/playerpos-town-walk.dll-trace.ndjson.gz`） |
| S2C — 单人 F3+ 锁步窗外（`0xAF` D2Net 握手前、`0x7B` F2 加入突发、`0x06` 断连销毁） | `out_of_window` | 3 | 1 | `0x06, 0x7B, 0xAF` | `kb/network/d2game-unreachable-and-oow-protocol-opcodes-113c.md` |
| S2C — 多人专属未覆盖（不在单人分母 `110`，保留于含多人 `118`） | `mp_only_open` | 0 | 0 | `无` | `kb/network/d2gs-s2c-reachable-opcodes-113c.md`（`MULTIPLAYER_ONLY_S2C_OPCODES_113C`，共 8 项） |
| **协议排除合计** | — | **5** | **1** | C2S: 82 − 1 = **81**（SP **79**）；S2C: 122 − 4 = **118**（SP **110**） | fail-closed 观测：C2S=0，S2C 不可达/特配=0 |

#### 全五幕 27 条主线任务链 + 奶牛关传送门验证明细（84 里程碑）

| 任务 | 全任务链验证 | 已验证里程碑 | 里程碑状态 |
|---|---|---:|---|
| A1Q1 | **PASS** | 3 / 3 | PASS `a1q1-enter-den`；PASS `a1q1-clear-den`；PASS `a1q1-akara-reward` |
| A1Q2 | **PASS** | 3 / 3 | PASS `a1q2-enter-burial-grounds`；PASS `a1q2-kill-blood-raven`；PASS `a1q2-kashya-reward` |
| A1Q3 | **PASS** | 5 / 5 | PASS `a1q3-inifuss-scroll`；PASS `a1q3-akara-decode-scroll`；PASS `a1q3-cairn-stones-portal`；PASS `a1q3-rescue-cain-gibbet`；PASS `a1q3-akara-ring-and-cain-town` |
| A1Q4 | **PASS** | 2 / 2 | PASS `a1q4-activate-tower`；PASS `a1q4-kill-countess-chest` |
| A1Q5 | **PASS** | 3 / 3 | PASS `a1q5-pickup-malus`；PASS `a1q5-charsi-malus-turnin`；PASS `a1q5-charsi-imbue-reward` |
| A1Q6 | **PASS** | 3 / 3 | PASS `a1q6-kill-andariel`；PASS `a1q6-warriv-talk-complete`；PASS `a1q6-warriv-travel-act2` |
| A2Q1 | **PASS** | 3 / 3 | PASS `a2q1-kill-radament`；PASS `a2q1-use-book`；PASS `a2q1-atma-reward` |
| A2Q2 | **PASS** | 5 / 5 | PASS `a2q2-acquire-cube`；PASS `a2q2-acquire-staff`；PASS `a2q2-acquire-amulet`；PASS `a2q2-transmute-staff`；PASS `a2q2-open-orifice` |
| A2Q3 | **PASS** | 3 / 3 | PASS `a2q3-enter-eclipse`；PASS `a2q3-smash-altar`；PASS `a2q3-drognan-complete` |
| A2Q4 | **PASS** | 3 / 3 | PASS `a2q4-drognan-jerhyn`；PASS `a2q4-enter-arcane`；PASS `a2q4-horazons-journal` |
| A2Q5 | **PASS** | 2 / 2 | PASS `a2q5-kill-summoner`；PASS `a2q5-town-complete` |
| A2Q6 | **PASS** | 4 / 4 | PASS `a2q6-kill-duriel`；PASS `a2q6-talk-tyrael`；PASS `a2q6-talk-jerhyn`；PASS `a2q6-meshif-talk-and-sail` |
| A3Q1 | **PASS** | 4 / 4 | PASS `a3q1-jade-figurine`；PASS `a3q1-meshif-bird`；PASS `a3q1-alkor-potion`；PASS `a3q1-drink-potion` |
| A3Q2 | **PASS** | 3 / 3 | PASS `a3q2-gidbinn-drop`；PASS `a3q2-ormus-ring`；PASS `a3q2-asheara-merc` |
| A3Q3 | **PASS** | 5 / 5 | PASS `a3q3-eye`；PASS `a3q3-brain`；PASS `a3q3-heart`；PASS `a3q3-flail-and-transmute`；PASS `a3q3-smash-orb` |
| A3Q4 | **PASS** | 2 / 2 | PASS `a3q4-acquire-tome`；PASS `a3q4-alkor-reward` |
| A3Q5 | **PASS** | 2 / 2 | PASS `a3q5-kill-council`；PASS `a3q5-cain-complete` |
| A3Q6 | **PASS** | 2 / 2 | PASS `a3q6-kill-mephisto`；PASS `a3q6-enter-act4-portal` |
| A4Q1 | **PASS** | 3 / 3 | PASS `a4q1-kill-izual`；PASS `a4q1-talk-ghost`；PASS `a4q1-tyrael-reward` |
| A4Q2 | **PASS** | 4 / 4 | PASS `a4q2-kill-hephasto`；PASS `a4q2-place-soulstone`；PASS `a4q2-smash-forge`；PASS `a4q2-cain-complete` |
| A4Q3 | **PASS** | 3 / 3 | PASS `a4q3-open-seals-bosses`；PASS `a4q3-kill-diablo`；PASS `a4q3-enter-act5` |
| A5Q1 | **PASS** | 2 / 2 | PASS `a5q1-kill-shenk`；PASS `a5q1-larzuk-socket` |
| A5Q2 | **PASS** | 2 / 2 | PASS `a5q2-free-barbarians`；PASS `a5q2-qualkehk-runes` |
| A5Q3 | **PASS** | 4 / 4 | PASS `a5q3-find-anya`；PASS `a5q3-malah-potion`；PASS `a5q3-thaw-anya`；PASS `a5q3-malah-scroll-and-anya-rare` |
| A5Q4 | **PASS** | 2 / 2 | PASS `a5q4-kill-nihlathak`；PASS `a5q4-anya-personalize` |
| A5Q5 | **PASS** | 2 / 2 | PASS `a5q5-wake-ancients`；PASS `a5q5-defeat-ancients` |
| A5Q6 | **PASS** | 3 / 3 | PASS `a5q6-clear-throne-waves`；PASS `a5q6-kill-baal`；PASS `a5q6-destruction-end-portal` |
| COW | **PASS** | 2 / 2 | PASS `cow-transmute-portal`；PASS `cow-enter-and-clear` |

### 10.3 Tier 3 — 真 DLL 函数覆盖率底线（`tools/oracle/k6/audit-dll-coverage.py`）

| 模块 | 真实 DLL 场景执行函数 | Manifest 总计 | 覆盖率 | 已登记未达 | 底线要求 |
|---|---:|---:|---:|---:|---|
| `D2Common.dll` | 1,399 | 1,479 | 94.59% | 80 | — |
| `D2Game.dll` | 3,026 | 3,331 | 90.84% | 305 | — |
| **合计（D2Common + D2Game）** | **4,425** | **4,810** | **92.00%** | 385 | **>= 4,416 (91.80%) — PASS** |
<!-- K7-METRICS:END -->
