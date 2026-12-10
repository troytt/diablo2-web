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
| 手动录制（`recordings/`，试点前基线） | 13 / 13 | 100.00% | 0 | 0 | 20,596 / 20,596 | 100.00% |
| 机器人录制（`bot-recordings/`） | 139 / 139 | 100.00% | 0 | 0 | 362,254 / 362,254 | 100.00% |
| **合计（Manual + Bot）** | **152 / 152** | **100.00%** | 0 | 0 | **382,850 / 382,850** | **100.00%** |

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

| 维度 | 2026-11-05 历史档案（K0/P5） | 手动录制（13 份，试点前基线） | 机器人录制（Bot） | **当前合并（Manual ∪ Bot）** | 分母与口径 |
|---|---|---|---|---|---|
| 关卡 — 第一幕普通（`L1..L38`） | 2 / 39（含 L39 口径） | 3 / 38 (7.89%) | 38 / 38 (100.00%) | **38 / 38 (100.00%)** | 38（`t0[7]`，排除 L39 奶牛关） |
| 关卡 — 全局普通可玩（`L1..L132`） | 2 / 132 (1.52%) | 3 / 132 (2.27%) | 132 / 132 (100.00%) | **132 / 132 (100.00%)** | 132（全五幕 + L39；排除地狱专属 L133..L136） |
| 关卡 — 全局（`1..136`） | 2 / 136 (1.47%) | 3 / 136 (2.21%) | 132 / 136 (97.06%) | **132 / 136 (97.06%)** | 136（全五幕 `Levels.txt`） |
| 怪物类 — 第一幕 `Levels.txt`（非 NPC） | 3 / 57（旧口径含奶牛） | 3 / 56 (5.36%) | 56 / 56 (100.00%) | **56 / 56 (100.00%)** | 56（`t1[1]` 排除 `npc=1`） |
| 怪物类 — 第一幕预设 Boss（非 NPC） | 0 / 5 (0.00%) | 0 / 5 (0.00%) | 5 / 5 (100.00%) | **5 / 5 (100.00%)** | 5（血鸟/铁匠/格里斯沃德/骨灰/安达利尔） |
| 怪物类 — 全局普通 `Levels.txt` 并集（非 NPC） | 3 / 244 (1.23%) | 3 / 244 (1.23%) | 241 / 244 (98.77%) | **241 / 244 (98.77%)** | 244（`L1..L132` `mon ∪ umon` 非 NPC） |
| 怪物类 — 分幕预设/脚本 Boss 槽位 | 0 / 23 (0.00%) | 0 / 23 (0.00%) | 23 / 23 (100.00%) | **23 / 23 (100.00%)** | 23（Act 1:5 / Act 2:4 / Act 3:4 / Act 4:3 / Act 5:7） |
| 怪物类 — 全局启用非 NPC | 14 / 703（旧口径含 6 NPC） | 16 / 644 (2.48%) | 355 / 644 (55.12%) | **364 / 644 (56.52%)** | 644（`MonStats.txt` 703 启用 − 59 NPC） |
| 怪物 AI — `MonAI.txt`（`MonStats.AI`） | — | 8 / 144 (5.56%) | 124 / 144 (86.11%) | **126 / 144 (87.50%)** | 144（启用怪物引用；非 NPC 118 / 134 (88.06%)；资料片召唤/陷阱 AI 11 / 11 (100.00%)） |
| 技能 — 经典 5 职业（`0x3C` 选用 / 实发施法） | 21 / 150 (14.00%) | 106 / 150 (70.67%) / 86 / 150 (57.33%) | 37 / 150 (24.67%) / 34 / 150 (22.67%) | **127 / 150 (84.67%)** / **107 / 150 (71.33%)** | 150（可选 127 / 127 (100.00%)；可施放主动 107 / 107 (100.00%)） |
| 技能 — LoD 7 职业（`0x3C` 选用 / 实发施法） | 21 / 210 (10.00%) | 106 / 210 (50.48%) / 86 / 210 (40.95%) | 94 / 210 (44.76%) / 91 / 210 (43.33%) | **184 / 210 (87.62%)** / **164 / 210 (78.10%)** | 210（可选 184 / 184 (100.00%)；可施放主动 164 / 164 (100.00%)；全表选用 185 / 施法 166） |
| 任务 — 第一幕全任务链（含奖励/切幕） | 0 / 6 (0.00%) | 0 / 6 (0.00%) | 6 / 6 (100.00%) | **6 / 6 (100.00%)** | 6（第一幕全里程碑通过） |
| 任务 — 全局五幕全任务链（`A1..A5`） | 0 / 27 (0.00%) | 0 / 27 (0.00%) | 27 / 27 (100.00%) | **27 / 27 (100.00%)** | 27（+ 奶牛传送门 PASS） |
| 任务 — 全局关键里程碑（含奶牛传送门） | 0 / 84 (0.00%) | 0 / 84 (0.00%) | 84 / 84 (100.00%) | **84 / 84 (100.00%)** | 84（第一幕 19 + 2–5 幕 63 + 奶牛 2） |

#### 分幕与全局普通难度覆盖汇总（Manual ∪ Bot，零分歧 F3+）

| 幕次范围 | 关卡（Normal） | `Levels.txt` 怪物（非 NPC） | 预设/脚本 Boss | 全任务链 | 里程碑 |
|---|---:|---:|---:|---:|---:|
| Act 1 (L1..L38) | 38 / 38 (100.00%) | 56 / 56 (100.00%) | 5 / 5 (100.00%) | 6 / 6 (100.00%) | 19 / 19 (100.00%) |
| Act 2 (L40..L74) | 35 / 35 (100.00%) | 58 / 58 (100.00%) | 4 / 4 (100.00%) | 6 / 6 (100.00%) | 20 / 20 (100.00%) |
| Act 3 (L75..L102) | 28 / 28 (100.00%) | 57 / 57 (100.00%) | 4 / 4 (100.00%) | 6 / 6 (100.00%) | 18 / 18 (100.00%) |
| Act 4 (L103..L108) | 6 / 6 (100.00%) | 21 / 21 (100.00%) | 3 / 3 (100.00%) | 3 / 3 (100.00%) | 10 / 10 (100.00%) |
| Act 5 (L109..L132) | 24 / 24 (100.00%) | 49 / 52 (94.23%) | 7 / 7 (100.00%) | 6 / 6 (100.00%) | 15 / 15 (100.00%) |
| Cow (L39) | 1 / 1 (100.00%) | 1 / 1 (100.00%) | — | PASS (Portal) | 2 / 2 (100.00%) |
| **全局普通合计（`L1..L132` / `136`）** | **132 / 132 (100.00%)** | **241 / 244 (98.77%)** | **23 / 23 (100.00%)** | **27 / 27 (100.00%)** | **84 / 84 (100.00%)** |

- **已验证关卡 ID（第一幕普通）**：L1, L2, L3, L4, L5, L6, L7, L8, L9, L10, L11, L12, L13, L14, L15, L16, L17, L18, L19, L20, L21, L22, L23, L24, L25, L26, L27, L28, L29, L30, L31, L32, L33, L34, L35, L36, L37, L38（尚缺 0 关）。
- **已排除城镇 NPC 观测审计**：F3+ trace 共观测到 48 类 `npc=1` 城镇 NPC（146, 147, 148, 150, 152, 154, 155, 175, 176, 177, 178, 195, 196, 198, 199, 200, 201, 202, 203, 205, 210, 244, 245, 246, 251, 252, 253, 254, 255, 257, 264, 265, 266, 294, 296, 331, 367, 405, 406, 408, 511, 512, 513, 514, 515, 520, 521, 527），已全部从怪物覆盖率排除。
- **已验证技能分职业统计（选用 / 施法）**：ama 24/24、sor 26/26、nec 27/27、pal 30/10（含被动光环）、bar 20/20、dru 29/29、ass 28/28、generic 1/2（未归属施法封包：0）。
- **资料片召唤/陷阱与 `MonAI` 覆盖**：已验证 `MonAI` 126 / 144 (87.50%)（全表 148 行，其中 144 行被启用怪物引用）；资料片可达召唤/陷阱类 18 / 18 (100.00%)、资料片可达 `MonAI` 11 / 11 (100.00%)（AssassinSentry, BladeCreeper, DeathSentry, ShadowWarrior, ShadowMaster, Raven, DruidWolf, Totem, Vines, CycleOfLife, DruidBear；`414:invisopet` / `MonAI 103` 及 `429..431` 为原版不可生成行，见 `kb/monsters/d2game-expansion-summons-414-429-431-113c.md`）。
- **任务 S2C 封包观测计数（零分歧 F3+）**：`0x28`=430、`0x29`=69、`0x5D`=144、`0x50`=28、`0x52`=343、`0x61`=5、`0x89`=19、`0x03`=4。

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
| `D2Common.dll` | 1,322 | 1,479 | 89.38% | 157 | — |
| `D2Game.dll` | 2,194 | 3,331 | 65.87% | 1,137 | — |
| **合计（D2Common + D2Game）** | **3,516** | **4,810** | **73.10%** | 1,294 | **>= 3,516 (73.10%) — PASS** |
<!-- K7-METRICS:END -->
