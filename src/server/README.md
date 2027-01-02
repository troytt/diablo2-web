# `src/server` — 1.13c 纯密封服务端内核 / Hermetically Sealed v1.13c Server Kernel

**[简体中文](#简体中文) | [English](#english)**

---

<a id="简体中文"></a>

## 简体中文

`src/server` 是 **Diablo II: Lord of Destruction (v1.13c)** 权威服务端模拟内核的纯 TypeScript 移植实现，按原版二进制结构体字节偏移与函数虚拟地址（VA）1:1 对齐 **`D2Game.dll`（3,331 函数）**、**`D2Common.dll`（1,479 函数）** 及 **`D2Net.dll` 11-slot IAT 发送桥**，全部运行在确定性线性/稀疏小端内存（`SparseMemory113c`）之上。

本目录共 **161 个 `.ts` 文件 / 350,859 LOC**，在 `[K10]` 里程碑彻底清除旧手写 `GameInstance` 服务端（344 文件 / 153,510 LOC）后，由原内核目录原子 `git mv` 上位为 `src/server/`（完整保留全部 160 个原文件的 `git log --follow` 历史，详见 [`docs/oracle/k10-summary.md`](../../docs/oracle/k10-summary.md)）。传输桥接、`.d2s` 会话与浏览器单机回环统一抽离在独立的 8 文件薄壳模块 [`src/server-host/`](../server-host/README.md) 中。

---

### 1. 硬性架构与安全不变量

以下不变量全部由编译器配置与自动化门禁强制保障（**0 豁免**）：

| 不变量 | 强制门禁 |
| :--- | :--- |
| **100% 密封 DAG（`server → {server}`）** — 零导入 `src/common`、`src/netproto`、`src/server-host`、`src/client`、`src/baker` 或任何第三方包 | `tsconfig.server.json`（`--listFilesOnly` 仅含 `160` 仓库文件 / `0` 外部文件）、`tests/arch/boundaries.test.ts` Rule 2、`tools/oracle/callgraph/audit-va-trace-ast.mjs` (`FORBIDDEN_IMPORT`) |
| **严格同构** — 零 `node:*` 内置模块、零 DOM 全局变量、仅 `.ts` 源码（`ES2022` + `WebWorker`） | `tsconfig.server.json` (`types: []`)、`boundaries.test.ts` Rule 3、`audit-va-trace-ast.mjs` (`FORBIDDEN_SOURCE_FILE`) |
| **严格确定性** — 零 `Math.random()` / `Date.now()` / `performance.now()`，全部随机流走原版 64 位 `D2SeedStrc` 进位乘法 LCG（`0x6AC690C5`） | `boundaries.test.ts` Rule 4 |
| **零 `.sort()` / `.toSorted()`** — 杜绝 JS 引擎排序干扰，严格复刻原版双向链表与哈希桶遍历顺序 | `boundaries.test.ts` Rule 12（含正/负向自检） |
| **顶层白名单与遗留路径永久封禁** — 仅允许 `{README.md, common, game, index.ts, mem, net, prng.ts, tables, va-trace-113c.ts}`；永久禁止旧手写子目录（`ai/`、`combat/`、`engine/`、`items/`、`route2/`、`save/`、`scene/`、`skills/`、`world/`、`room-host.ts`、`engine.ts`、`loopback-adapter.ts` 等）回流 | `boundaries.test.ts` Rule 11、`tools/oracle/kern-replay/{import-graph,ast-import-graph}.ts` |
| **防篡改 VA 执行探针** — `va-trace-113c.ts` 内容由 SHA-256 锁定，全树 `4,804` 个已插桩内核符号 / `4,810` 个合法 VA 命中点由 AST 门禁校验，并配合 `8` 份 harness pin（`412` 符号）与 `24` 份核心 runner 文件 SHA-256 pin | `tools/oracle/callgraph/audit-va-trace-ast.mjs`、`tests/oracle/k6/va-trace*` |

---

### 2. 目录结构与核心模块

```text
src/server/                            # 161 .ts files · 350,859 LOC
├── index.ts                           # 218 LOC    纯内核公开 barrel 导出
├── prng.ts                            # 220 LOC    1.13c 64-bit LCG (D2SeedStrc)
├── va-trace-113c.ts                   # 402 LOC    SHA-256 锁定运行时 VA 执行探针（零宿主导入）
├── mem/                               # 4 files · 1,655 LOC
│   ├── sparse-memory.ts               # 113 LOC    稀疏 32 位小端虚拟地址内存镜像（SparseMemory113c）
│   ├── heap.ts                        # 117 LOC    单局确定性线性堆分配器
│   ├── layout.generated.ts            # 1,261 LOC  1.13c 原版结构体精确字节偏移表
│   └── event-wheel-113c.ts            # 164 LOC    原版事件时间轮原语
├── net/                               # 1 file · 1,432 LOC
│   └── packet-sink.ts                 # 1,432 LOC  D2Game.dll → D2Net.dll 11-slot IAT 发送桥 (0x6FD18B48..0x6FD18B70) 与二进制 S2C 收集器
├── tables/                            # 13 files · 10,412 LOC
│   └── *-datatbls-113c.ts / *-tbls*   #            sgptDataTables 静态二进制布局与偏移（Items/ItemStatCost/Levels/DRLG/Skills/Missiles/Monsters/Anim/Field）
├── common/                            # 33 files · 65,704 LOC — 对标 D2Common.dll (1,479 函数)
│   ├── drlg/                          # 12 files · 19,243 LOC — Preset / Maze / Outdoors / Jungle 三大 DRLG 拓扑与房间拼接
│   └── *.ts                           # 21 files · 46,461 LOC — statlist, unit, unit-finds, items, inventory, skills, path, collision,
│                                      #                            dungeon, monsters, missile, quest-record, waypoint, composit, int-math, fog-linker
└── game/                              # 107 files · 270,816 LOC — 对标 D2Game.dll (3,331 函数)
    ├── replay-kernel-113c.ts          #            GAME_UpdateGameFrame113c 主帧循环、快照水合与房间同步
    ├── c2s-packet-113c.ts             #            C2S 二进制报文表（D2NET_C2S_PACKET_SIZES_6FBFABD8_113C）
    ├── c2s-dispatch-113c.ts           #            C2S 指令总分发（无环叶聚合）
    ├── game-strc.ts / timer-wheel.ts  #            D2GameStrc 构造与 25Hz 事件队列/计时器轮
    ├── act-rooms-113c.ts / room-presets-113c.ts / objects-populate-113c.ts / regpop-spawn-113c.ts
    │                                  #            五幕房间激活、Preset 单位、ObjGroup 物件与区域怪物刷怪
    ├── k2-real-s2c-combat-113c.ts / combat-a1c-113c.ts / k2-real-itemdrop-113c.ts / monumod-init-dispatch-113c.ts
    │                                  #            SUNITDMG 伤害/抗性/吸收/经验/死亡管线、TC 掉落与词缀、暗金怪 MonUMod
    ├── playersave-load-113c.ts / quests-join-113c.ts / k4-quest-replay-113c.ts / pandemonium-world-event-113c.ts
    │                                  #            .d2s 角色加载、27 个五幕任务 + 奶牛关、地狱火炬（Uber）与地表暗黑（DClone）
    ├── town-npc-ai-113c.ts / k3-merc-hireable-replay-113c.ts / k3-summon-curse-replay-113c.ts
    │                                  #            城镇 NPC、佣兵、召唤物与诅咒
    ├── spell-icon-dispatch-113c.ts / triggered-skill-dispatch-113c.ts / tables-bootstrap-113c.ts
    │                                  #            技能图标/触发技分发与无 I/O 数据表自举
    └── k2-w*.ts (58) & lane/gap modules #          按 D2Game.dll 调用图闭合移植的完整 1.13c 子系统（技能/弹道/AI/物品/方块/交易/组队/S2C）
```

---

### 3. 与 `src/server-host/` 及客户端的边界

`src/server/` 不直接感知浏览器、DOM、WebSocket、`src/netproto` 或 `.d2s` 文件 I/O。所有外部调用均经由 [`src/server-host/`](../server-host/README.md)（或 `tools/oracle/` 离线重放器）单向接入：

```text
play.html (<script type="module" src="/src/server-host/loopback-adapter.ts">)
  └─► LocalLobbyProvider (.d2s v96 角色库, 唯一后端 'd2kern-113c')
        └─► LocalKernelD2gsAdapter113c (实现 src/netproto GameServerAdapter)
              ├─► D2gsAdapter + 压缩 ByteStream (真实 1.13c 二进制 C2S/S2C)
              ├─► PlayRecorder113c (可选逐帧单机实玩录制)
              └─► D2gsKernelBridge113c (支持 1–8 原生二进制 D2GS 客户端)
                    └─► src/server/** (100% 密封纯 1.13c 内核, SparseMemory113c)
```

- **客户端隔离**：`src/client/**` 对 `src/server/**` 与 `src/server-host/**` 均保持 **0 导入**，仅消费 `src/netproto/index.ts` 接口。
- **桥接纯净度**：`src/server-host/d2gs-kernel-bridge-113c.ts` 与 `local-kernel-d2gs-adapter-113c.ts` 仅依赖 `src/server/` 与 `src/netproto/index.ts`，对 `src/common/**`、`area-bootstrap.ts`、`loopback-adapter.ts` 及退役路径维持 `0/0/0` 导入（由 `tests/oracle/k5/bridge-import-gate.test.ts` 锁定）。

---

### 4. 原生 1.13c DLL 差分验证指标

项目通过 [`tools/oracle/`](../../tools/oracle) 在 Wine 下运行未修改的原版 1.13c `D2Common.dll` / `D2Game.dll` 进行逐函数、逐帧（含单位坐标/模式/血量/种子/完整 S2C 字节流）与 INT3 真实执行覆盖率校验（详见 [`docs/oracle/coverage.md`](../../docs/oracle/coverage.md)、[`docs/oracle/k9-summary.md`](../../docs/oracle/k9-summary.md) 与 [`docs/oracle/k10-summary.md`](../../docs/oracle/k10-summary.md)）：

| 验证层级 | 指标 | 实测结果 |
| :--- | :--- | :--- |
| **调用图闭合** | 可达 1.13c 内核函数（`D2Game 3,331` + `D2Common 1,479`） | **`4,810 / 4,810` `diff-verified`**（`0` ported / `0` unported / `0` legacyRef） |
| **DRLG 向量** | 跨难度确定性房间与瓦片向量 | **`20,400 / 20,400`** 零分歧（`20,807` 房间） |
| **Tier 1 逐帧零分歧录像** | 手工 `13/13` + Bot `322/322`（含 `19` 份多人 Golden 录像覆盖 `{2P,3P,4P,8P}` / 五幕 / `Normal & Hell`、`78` 份 `K9-T3` 长尾覆盖录像及 `14/14` 闭服 Realm 夹具；Normal `265` / NM `28` / Hell `42`，`/p [1,4,8]`） | **`335 / 335`（100.00%），`623,015 / 623,015` F3+ 帧**（0 例外）；Catalog `130/130`；OOF `336/336`（317 SP + 19 MP，含 `#2111` `s2cPre` 全序对齐） |
| **Tier 2 世界与内容覆盖** | 关卡（Act 1 `38/38` · Normal `132/132` · 全局） | **`136 / 136`（100.00%）** |
| | 非 NPC 怪物（Normal `244/244` · Boss `23/23` · A5 客串 `150/150` · Uber/DClone `31/31`；另列 `112` 类废弃/仅客户端/不可达不计入百分比） | **`532 / 532`（100.00%）**（原始 `532/644`；`#2122–#2124` 已闭环） |
| | `MonAI` 分发（非 NPC `128/128 = 100.00%` · 资料片 AI `11/11`；另列 `7` 个废弃/不可达 AI 不计入百分比） | **`137 / 137`（100.00%）**（原始 `137/144`；`#2125` 已闭环） |
| | 7 职业 LoD 技能（可选 / 主动可施放） | **`184 / 210` 可选、`164 / 210` 施放（有效集 100.00% / 100.00%）** |
| | 任务与里程碑（含奶牛关 `2/2`） | **`27 / 27` 任务、`84 / 84` 里程碑** |
| | 协议操作码（F3+ 有效 C2S / S2C） | **C2S `81 / 81`（100.00%，SP `79/79`，原始 `81/82`，排除 `0x22`）· S2C 含多人 `118 / 118`（100.00%，单人 `110 / 110 = 100.00%`，原始 `119/122 = 97.54%`，`0x10`/`0x5C`/`0x6A` 全部零分歧实测命中；排除 `0x16` 探针 + `0x06/0x7B/0xAF` 窗外）** |
| **Tier 3 真 DLL INT3 覆盖** | `D2Common 1,399/1,479 (94.59%)` + `D2Game 3,024/3,331 (90.78%)` | **`4,423 / 4,810`（91.95%）**（硬门禁 `>= 4,416 / 91.80%`；**`spReachableCount = 0`**，余 `387` 项全部反汇编证毕结构性不可达，`#2126` 已闭环） |
| **VA-Trace AST 门禁** | 全仓库静态审计 | **`0` 违规**（`4,804` 符号 / `4,810` 合法 VA / `155` allowlist / `0` dirty Pass-1） |

---

### 5. 常用验证命令

```bash
# 1. 验证纯内核独立密封编译（仅 160 个仓库文件，0 外部文件，0 错误）
npx tsc -p tsconfig.server.json --noEmit --listFilesOnly

# 2. 全仓 8 套 tsconfig 类型检查
npm run typecheck

# 3. 架构边界、桥接零遗留与重放纯净度门禁
npx vitest run tests/arch/boundaries.test.ts \
  tests/oracle/k5/bridge-import-gate.test.ts \
  tests/oracle/k1/replay-purity.test.ts

# 4. VA-trace AST 完整性与 pin 审计
node tools/oracle/callgraph/audit-va-trace-ast.mjs

# 5. Callgraph manifest 与 function-map 同步校验
python3 tools/oracle/callgraph/sync-gates.py --check

# 6. 全量 Tier 1/2/3 真 DLL 契约门禁校验
npx tsx tools/oracle/report-parity-metrics.ts --check

# 7. 内核战斗管线与单机回环快速冒烟
npx tsx tools/verify-combat.ts
```

---

### 6. 已知边界与延伸文档

- **已知边界**：
  - 本目录为纯内存同构模拟库，不含独立 Node.js 网络守护进程（`:6112` BNCS / `:6113` MCP / `:4000` D2GS）；浏览器单机模式当前在 UI 主线程以 25Hz 运行（尚未迁入独立 `WebWorker`）。
  - Tier-1 含进房 Frame-2 前突发包序对齐（`#2111` 已闭环）、Tier-2 单人与多人全协议维度（`C2S 81/81`、`S2C 118/118`）与 Tier-3 单人可达实机 INT3 覆盖（`4,423/4,810 = 91.95%`，`spReachableCount = 0`，余 `387` 项全为反汇编证毕结构性不可达，`#2126` 已闭环）均已达成 100.00%。
- **相关文档**：
  - 宿主与单机回环薄壳：[`src/server-host/README.md`](../server-host/README.md)
  - `[K10]` 替换与重命名验收报告：[`docs/oracle/k10-summary.md`](../../docs/oracle/k10-summary.md)
  - `[K9]` 覆盖率与零分歧总结：[`docs/oracle/k9-summary.md`](../../docs/oracle/k9-summary.md) · [`docs/oracle/coverage.md`](../../docs/oracle/coverage.md) · [`docs/oracle/function-map.md`](../../docs/oracle/function-map.md)
  - 1.13c 逆向知识库（271 篇）：[`kb/README.md`](../../kb/README.md)

---
---

<a id="english"></a>

## English

`src/server` is a hermetically sealed, deterministic TypeScript port of the authoritative **Diablo II: Lord of Destruction (v1.13c)** server simulation kernel. It reproduces **`D2Game.dll` (3,331 functions)**, **`D2Common.dll` (1,479 functions)**, and the **`D2Net.dll` 11-slot IAT packet sink** at original struct byte offsets and virtual addresses (VAs) over sparse little-endian memory (`SparseMemory113c`).

The module contains **161 `.ts` files (350,859 LOC)**. In milestone `[K10]`, after the legacy handwritten `GameInstance` server (344 files / 153,510 LOC) was retired and deleted, this kernel was atomically promoted to `src/server/` via `git mv` with full `git log --follow` history preserved across all 160 original files (see [`docs/oracle/k10-summary.md`](../../docs/oracle/k10-summary.md)). Transport bridging, `.d2s` session management, and browser Single-Player loopback live in the separate 8-file [`src/server-host/`](../server-host/README.md) shell.

---

### 1. Enforced Architectural & Security Invariants

Every invariant below is mechanically enforced with **zero exceptions**:

| Invariant | Enforcing Gate |
| :--- | :--- |
| **Sealed DAG (`server → {server}`)** — zero imports from `src/common`, `src/netproto`, `src/server-host`, `src/client`, `src/baker`, or npm packages | `tsconfig.server.json` (`--listFilesOnly`: `160` repo files, `0` external), `tests/arch/boundaries.test.ts` Rule 2, `tools/oracle/callgraph/audit-va-trace-ast.mjs` (`FORBIDDEN_IMPORT`) |
| **Strictly Isomorphic** — zero `node:*` built-ins, zero DOM globals, `.ts` sources only (`ES2022` + `WebWorker`) | `tsconfig.server.json` (`types: []`), `boundaries.test.ts` Rule 3, `audit-va-trace-ast.mjs` (`FORBIDDEN_SOURCE_FILE`) |
| **Strictly Deterministic** — zero `Math.random()`, `Date.now()`, or `performance.now()`; all randomness runs through 1.13c 64-bit `D2SeedStrc` LCG (`0x6AC690C5`) | `boundaries.test.ts` Rule 4 |
| **Zero `.sort()` / `.toSorted()`** — preserves authentic intrusive linked-list and hash-bucket iteration order across engines | `boundaries.test.ts` Rule 12 (with positive/negative detector self-checks) |
| **Top-Level Whitelist & Retired-Path Lock** — only `{README.md, common, game, index.ts, mem, net, prng.ts, tables, va-trace-113c.ts}` permitted; permanently blocks legacy subpaths (`ai/`, `combat/`, `engine/`, `items/`, `route2/`, `save/`, `scene/`, `skills/`, `world/`, `room-host.ts`, `engine.ts`, `loopback-adapter.ts`, etc.) | `boundaries.test.ts` Rule 11, `tools/oracle/kern-replay/{import-graph,ast-import-graph}.ts` |
| **Tamper-Resistant VA Execution Tracer** — `va-trace-113c.ts` is content-pinned by SHA-256; all `4,804` instrumented kernel symbols (`4,810` legitimate VA hits) are audited by AST alongside `8` harness pins (`412` symbols) and `24` runner SHA-256 pins | `tools/oracle/callgraph/audit-va-trace-ast.mjs`, `tests/oracle/k6/va-trace*` |

---

### 2. Directory Layout

```text
src/server/                            # 161 .ts files · 350,859 LOC
├── index.ts                           # 218 LOC    Public pure-kernel barrel
├── prng.ts                            # 220 LOC    1.13c 64-bit LCG (D2SeedStrc)
├── va-trace-113c.ts                   # 402 LOC    SHA-256 pinned VA execution tracer (zero host imports)
├── mem/                               # 4 files · 1,655 LOC
│   ├── sparse-memory.ts               # 113 LOC    Sparse 32-bit little-endian virtual memory (SparseMemory113c)
│   ├── heap.ts                        # 117 LOC    Deterministic per-game linear heap allocator
│   ├── layout.generated.ts            # 1,261 LOC  Exact v1.13c C-struct field byte offsets
│   └── event-wheel-113c.ts            # 164 LOC    Native event-wheel primitives
├── net/                               # 1 file · 1,432 LOC
│   └── packet-sink.ts                 # 1,432 LOC  D2Game.dll → D2Net.dll 11-slot IAT bridge (0x6FD18B48..0x6FD18B70) & binary S2C sink
├── tables/                            # 13 files · 10,412 LOC
│   └── *-datatbls-113c.ts / *-tbls*   #            sgptDataTables binary layouts (Items, ItemStatCost, Levels, DRLG, Skills, Missiles, Monsters, Anim, Field)
├── common/                            # 33 files · 65,704 LOC — D2Common.dll (1,479 functions)
│   ├── drlg/                          # 12 files · 19,243 LOC — Preset, Maze, Outdoors & Jungle DRLG topologies
│   └── *.ts                           # 21 files · 46,461 LOC — statlist, unit, unit-finds, items, inventory, skills, path, collision,
│                                      #                            dungeon, monsters, missile, quest-record, waypoint, composit, int-math, fog-linker
└── game/                              # 107 files · 270,816 LOC — D2Game.dll (3,331 functions)
    ├── replay-kernel-113c.ts          #            GAME_UpdateGameFrame113c tick loop, snapshot hydration & room sync
    ├── c2s-packet-113c.ts             #            C2S packet-size table (D2NET_C2S_PACKET_SIZES_6FBFABD8_113C)
    ├── c2s-dispatch-113c.ts           #            Acyclic C2S handler dispatcher
    ├── game-strc.ts / timer-wheel.ts  #            D2GameStrc layout & 25Hz event/timer wheel
    ├── act-rooms-113c.ts / room-presets-113c.ts / objects-populate-113c.ts / regpop-spawn-113c.ts
    │                                  #            5-Act room activation, preset units, ObjGroup population & region spawning
    ├── k2-real-s2c-combat-113c.ts / combat-a1c-113c.ts / k2-real-itemdrop-113c.ts / monumod-init-dispatch-113c.ts
    │                                  #            SUNITDMG combat/resist/absorb/XP/death pipeline, TC drops & affixes, MonUMod
    ├── playersave-load-113c.ts / quests-join-113c.ts / k4-quest-replay-113c.ts / pandemonium-world-event-113c.ts
    │                                  #            .d2s hydration, all 27 5-Act quests + Cow Level, Pandemonium (Ubers) & World Event (DClone)
    ├── town-npc-ai-113c.ts / k3-merc-hireable-replay-113c.ts / k3-summon-curse-replay-113c.ts
    │                                  #            Town NPCs, hireables, summons & curses
    ├── spell-icon-dispatch-113c.ts / triggered-skill-dispatch-113c.ts / tables-bootstrap-113c.ts
    │                                  #            Spell-icon & proc dispatch, zero-I/O table bootstrap
    └── k2-w*.ts (58) & lane/gap files #            Full D2Game.dll callgraph closure (skills, missiles, AI, items, Cube, trade, party, S2C)
```

---

### 3. Host Boundary (`src/server-host/`)

`src/server/` has no awareness of browsers, DOM, sockets, `src/netproto`, or `.d2s` storage. Callers enter strictly one-way via [`src/server-host/`](../server-host/README.md) (or offline Oracle runners in `tools/oracle/`):

```text
play.html (<script type="module" src="/src/server-host/loopback-adapter.ts">)
  └─► LocalLobbyProvider (.d2s v96 character store, sole backend 'd2kern-113c')
        └─► LocalKernelD2gsAdapter113c (implements src/netproto GameServerAdapter)
              ├─► D2gsAdapter + compressed ByteStream (authentic 1.13c binary C2S/S2C)
              ├─► PlayRecorder113c (optional passive frame-by-frame SP recording)
              └─► D2gsKernelBridge113c (supports 1–8 native binary D2GS clients)
                    └─► src/server/** (sealed pure 1.13c kernel, SparseMemory113c)
```

`src/client/**` maintains **zero imports** from both `src/server/**` and `src/server-host/**`. Inside `src/server-host/`, `d2gs-kernel-bridge-113c.ts` and `local-kernel-d2gs-adapter-113c.ts` are ratchet-locked at `0/0/0` imports from `src/common/**`, `area-bootstrap.ts`, `loopback-adapter.ts`, and all retired legacy subpaths (`tests/oracle/k5/bridge-import-gate.test.ts`).

---

### 4. Native 1.13c DLL Differential Verification

Verified under Wine against unmodified v1.13c `D2Common.dll` and `D2Game.dll` (full breakdowns in [`docs/oracle/coverage.md`](../../docs/oracle/coverage.md), [`docs/oracle/k9-summary.md`](../../docs/oracle/k9-summary.md), and [`docs/oracle/k10-summary.md`](../../docs/oracle/k10-summary.md)):

| Tier | Metric | Verified Result |
| :--- | :--- | :--- |
| **Callgraph Closure** | Reachable kernel functions (`D2Game 3,331` + `D2Common 1,479`) | **`4,810 / 4,810` `diff-verified`** (`0` ported / `0` unported / `0` legacyRef) |
| **DRLG Vectors** | Cross-difficulty deterministic level/room vectors | **`20,400 / 20,400`** zero-div (`20,807` rooms) |
| **Tier 1 Recordings** | Manual `13/13` + Bot `322/322` (incl. `19` MP Golden traces across `{2P,3P,4P,8P}` / Acts 1–5 / `Normal & Hell`, `78` `K9-T3` long-tail recordings, + `14/14` closed-realm fixtures; Normal `265` / NM `28` / Hell `42`, `/p [1,4,8]`) | **`335 / 335` (100.00%), `623,015 / 623,015` F3+ frames** (0 exceptions) · Catalog `130/130` · OOF `336/336` (317 SP + 19 MP, incl. `#2111` `s2cPre` alignment) |
| **Tier 2 Coverage** | Levels (Act 1 `38/38` · Normal `132/132` · Global) | **`136 / 136` (100.00%)** |
| | Non-NPC monsters (Normal `244/244` · Bosses `23/23` · A5 guests `150/150` · Uber/DClone `31/31`; `112` deprecated/client-only/unreachable listed separately) | **`532 / 532` (100.00%)** (raw `532/644`; `#2122–#2124` closed) |
| | `MonAI` (non-NPC `128/128 = 100.00%` · Expansion AI `11/11`; `7` deprecated/unreachable listed separately) | **`137 / 137` (100.00%)** (raw `137/144`; `#2125` closed) |
| | 7-Class LoD skills (selectable / active castable) | **`184 / 210` sel · `164 / 210` cast (100.00% / 100.00% of eligible set)** |
| | Quests & milestones (incl. Secret Cow Level `2/2`) | **`27 / 27` quests · `84 / 84` milestones** |
| | Wire opcodes (F3+ effective C2S / S2C) | **C2S `81 / 81` (100.00%, SP `79/79`, raw `81/82`, `0x22` excl.) · S2C All `118 / 118` (100.00%, SP `110 / 110 = 100.00%`, raw `119/122 = 97.54%`, with `0x10`, `0x5C` & `0x6A` all live-covered; probed `0x16` + OOW `0x06/0x7B/0xAF` excl.)** |
| **Tier 3 INT3 Coverage** | `D2Common 1,399/1,479 (94.59%)` + `D2Game 3,024/3,331 (90.78%)` | **`4,423 / 4,810` (91.95%)** (floor `>= 4,416 / 91.80%`; **`spReachableCount = 0`**, all `387` remaining VAs disassembly-proven structurally unreachable, `#2126` closed) |
| **VA-Trace AST Gate** | Whole-tree static audit | **`0` violations** (`4,804` symbols / `4,810` legit VAs / `155` allowlist / `0` dirty Pass-1) |

---

### 5. Verification Commands

```bash
# 1. Confirm standalone sealed compilation (160 repo files, 0 external, 0 errors)
npx tsc -p tsconfig.server.json --noEmit --listFilesOnly

# 2. Full-repo typecheck across all 8 tsconfig projects
npm run typecheck

# 3. Architectural boundaries, bridge zero-legacy & replay purity gates
npx vitest run tests/arch/boundaries.test.ts \
  tests/oracle/k5/bridge-import-gate.test.ts \
  tests/oracle/k1/replay-purity.test.ts

# 4. VA-trace AST integrity & pin check
node tools/oracle/callgraph/audit-va-trace-ast.mjs

# 5. Callgraph manifest & function-map sync check
python3 tools/oracle/callgraph/sync-gates.py --check

# 6. Full Tier 1/2/3 real-DLL parity gate
npx tsx tools/oracle/report-parity-metrics.ts --check

# 7. Fast kernel combat & loopback smoke check
npx tsx tools/verify-combat.ts
```

---

### 6. Known Boundaries & Further Reading

- **Known boundaries**: This is an in-memory isomorphic library (no standalone Node.js `:6112` BNCS / `:6113` MCP / `:4000` D2GS network daemon yet); browser Single-Player currently ticks on the main UI thread (not yet offloaded to a `WebWorker`). Tier-1 incl. pre-Frame-2 `s2cPre` join-burst equality (`#2111` closed), all single-player and multiplayer Tier-2 content/protocol dimensions (`C2S 81/81`, `S2C 118/118`), and Tier-3 SP real-DLL INT3 reachability (`4,423/4,810 = 91.95%`, `spReachableCount = 0`, `387` structurally unreachable, `#2126` closed) are all at 100.00%.
- **Related docs**: [`src/server-host/README.md`](../server-host/README.md) · [`docs/oracle/k10-summary.md`](../../docs/oracle/k10-summary.md) · [`docs/oracle/k9-summary.md`](../../docs/oracle/k9-summary.md) · [`docs/oracle/coverage.md`](../../docs/oracle/coverage.md) · [`docs/oracle/function-map.md`](../../docs/oracle/function-map.md) · [`kb/README.md`](../../kb/README.md) (271 specs)
