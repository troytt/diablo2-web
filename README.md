# Diablo II: Lord of Destruction (v1.13c) — Web Port

**[简体中文](#简体中文) | [English](#english)**

---

<a id="简体中文"></a>

## 简体中文

> [!NOTE]
> **服务端开发状态说明（Server-Side Status Notice）**：
> - **线上联机模式（Single-Client Mode，已生产就绪）**：浏览器运行纯 Web 客户端（[`src/client`](./src/client) + [`src/netproto`](./src/netproto)），通过轻量 TCP-to-WebSocket 桥直接连入原版 C++ **PvPGN (`bnetd` / `d2cs` / `d2dbs`) + D2GS (v1.13c)** 战网服务器。
> - **内置纯 1.13c 服务端内核（[`src/server`](./src/server) + [`src/server-host`](./src/server-host)，`[K10]` 已全面替换旧手写服务端）**：按原版 `D2Common.dll` + `D2Game.dll` 字节偏移与 VA 1:1 移植的密封确定性内核（**161 文件 / 350,859 LOC**，**`4,810/4,810` `diff-verified`**），已实现 **`335/335` 录制零分歧逐帧锁步（623,015 帧，含 `19` 份多人 Golden 录像覆盖 `2P/3P/4P/8P`、五幕与 `Normal/Hell`，以及 `78` 份 `K9-T3` 长尾覆盖录像）**、**`14/14` 闭服 Realm 实测夹具**、**全 `136/136` 关卡**、**`532/532` 有效非 NPC 怪物（100.00%，`112` 类排除另列，原始 `532/644`）**、**`MonAI 137/137`（100.00%，非 NPC `128/128`）**、**全协议 100.00%（C2S `81/81` 有效、S2C 含多人 `118/118` 有效 / 单人 `110/110` 有效，`0x10` 与 `0x5C` 已实测命中）**、**Tier-3 真 DLL INT3 覆盖 `4,423/4,810 (91.95%)`，单人可达未命中已归零（`spReachableCount = 0`，余 `387` 项全量反汇编证毕结构性不可达，`#2126` 闭环）**；经 8 文件薄壳 `src/server-host`（`D2gsKernelBridge113c` + `LocalKernelD2gsAdapter113c`，支持 1–8 原生二进制 D2GS 客户端）驱动浏览器单机模式（单机开关默认开启，可用 `site-config.json` 或 `VITE_ENABLE_SINGLE_PLAYER=false` 关闭）。目前**尚无独立 Node.js `BNCS/MCP/D2GS` 网络守护进程**（详见下方 **2.1 节**、[`src/server/README.md`](./src/server/README.md) 与 [`src/server-host/README.md`](./src/server-host/README.md)）。

### 1. 项目概述

本项目是 **《暗黑破坏神 II：毁灭之王》(Diablo II: Lord of Destruction v1.13c)** 的高精度 Web 移植实现。项目严格遵循原版 1.13c 反编译二进制汇编（`D2Common.dll`、`D2Client.dll`、`D2Game.dll`、`D2Net.dll`、`Bnclient.dll`、`D2MCPClient.dll`、`Fog.dll`、`D2Gfx.dll`、`D2Win.dll`、`D2Lang.dll`）与官方 MPQ 数据表（`Levels.txt`、`LvlTypes.txt`、`SuperUniques.txt`、`Skills.txt`、`Missiles.txt`、`Objects.txt`、`TreasureClassEx.txt` 等）作为唯一事实基准（Ground Truth）：

- **1:1 原生网络协议兼容**：完整实现 BNCS（战网登录/注册/聊天，端口 `6112`）、MCP（Realm 角色管理/建房加房，端口 `6113`）与 D2GS（Huffman 压缩帧、167 个 S2C 操作码、C2S 指令及 `0x9C/0x9D` 物品比特流，端口 `4000`），浏览器客户端可通过轻量 TCP-to-WebSocket 桥直接连入原版 C++ **PvPGN + D2GS (1.13c)** 战网服务器。
- **种子驱动的确定性 DRLG 地图重建与动态寻路**：1:1 复刻 `D2Common.dll` 64 位进位乘法随机数 (`0x6FDAA9E0`)、三大 DRLG 拓扑算法（Preset 预设、Maze 地牢迷宫、Outdoors 野外生成）与 `D2Common` 动态路径/步进碰撞引擎 (`src/common/path`)，客户端仅凭 D2GS 下发的 32 位 `mapSeed` 即可在浏览器端还原与 C++ 服务端逐格一致的瓦片地图与碰撞网格。
- **WebGL2 高性能等距渲染与离线资产管线**：通过 Node.js 离线烘焙管线 (`src/baker`) 将原版 MPQ 中的 DT1/DS1 瓦片、7 职业 16 部件纸娃娃 DCC/COF 动画、怪物/NPC 精灵、Missiles/Overlays 特效、PL2 调色板染色矩阵与 TBL 字符串表预编译为静态图集与二进制包，配合 Service Worker (`tsconfig.sw.json`) 增量缓存、25Hz `LogicClock` 帧同步与 WebGL2 合批渲染（含 1.13c 斜向透视地面阴影与加法混合发光特效）实现 60fps 流畅体验。
- **严格的模块化架构与可拔插扩展隔离**：全仓按原版 DLL 职责划分为**六大核心代码模块**（`common`、`netproto`、`server`【100% 密封纯内核】、`server-host`【8 文件宿主/D2GS 桥】、`client`、`baker`）、顶层可拔插扩展目录（`plugins/`，内置击杀统计、掉落统计、交易大厅、物品工坊、角色皮肤、小地图全图透视（含光照预设与天气模式）、扩展分辨率、界面增强显示、地面光柱、快捷施法、快速下一房及 15 项 QoL 增强共 **26 款插件**）与独立工具集，由 **8 套独立 `tsconfig*.json`**、架构边界测试（`tests/arch/boundaries.test.ts`）与 VA-trace AST 门禁强制保障零跨层污染。

---

### 2. 模块概述与 README 链接

项目源码按职责边界严格拆分为以下模块，点击各模块的 `README.md` 可查看中英双语的详细子目录结构、核心算法与验证命令：

| 模块路径 | 对标原版组件 | 状态 | 运行环境与边界约束 | 核心职责简述 | 详细文档 |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [`src/common`](./src/common) | `D2Common.dll` `Storm.dll` `D2Lang.dll` | ✅ 已就绪 | 纯 TypeScript (`ES2022`)，零 DOM / 零 Node.js 依赖 | MPQ 与原生二进制格式解析器 (DC6/DCC/DT1/DS1/COF/PL2/TBL)、`D2DataRegistry` 数据表中心、1.13c DRLG 随机地图生成算法、`D2Common` 动态寻路引擎 (`path/`)、64 位 `D2Rng` 与烘焙校验契约 (`pack-contract`) | [src/common/README.md](./src/common/README.md) |
| [`src/netproto`](./src/netproto) | `D2Net.dll` `Bnclient.dll` `D2MCPClient.dll` `Fog.dll` | ✅ 已就绪 | 纯协议栈模块，零外部模块依赖，唯一入口 `src/netproto/index.ts` | BNCS (`6112`) / MCP (`6113`) / D2GS (`4000`) 双向二进制协议编解码、XSHA-1 与 CheckRevision 认证、Fog.dll Huffman 编解码、167 个 S2C 操作码解析与 44 种 `ServerEvent` S2C 精确编码、物品比特流、单机大厅钩子注册与 WebSocket/TCP 传输层抽象 | [src/netproto/README.md](./src/netproto/README.md) |
| [`src/client`](./src/client) | `D2Client.dll` `D2Gfx.dll` `D2Win.dll` `D2Launch.dll` `D2Sound.dll` | ✅ 已就绪 | 纯浏览器客户端 (`DOM` + `WebGL2`)，零 Node / 零 `server` / 零 `server-host` / 零 `baker` / 零 `plugins` 依赖 | 主门户 `index.html` 与游戏主入口 `play.html`、战网登录/选人/大厅前端界面、`OnlineSession` 与 `ClientWorld` 状态镜像、25Hz `LogicClock`、WebAudio 1.13c 音频引擎 (`audio/`)、4 档画质预设、移动端紧凑触控 HUD (`ui/touch-controls.ts`)、单页多开容器 (`multibox/`)、任务路线向导 (`guide/`)、非侵入式插件宿主 (`plugin-host/`)、种子驱动的实时 DRLG 地图重建、WebGL2 渲染器与全套经典 HUD 面板 | [src/client/README.md](./src/client/README.md) |
| [`plugins/`](./plugins) | 客户端外挂扩展生态 | ✅ 已就绪 | 浏览器扩展层 (`DOM`)，仅依赖 `src/common`、`src/netproto/index.ts` 与 `src/client/plugin-host/api.ts`，插件间严格物理隔离 | 独立于核心客户端的 26 款可拔插非 1.13c 辅助扩展（`kill-stats`、`drop-tracker`、`trade-hall`、`item-forge`、`character-skins`、`automap-reveal` [含光照预设/天气切换]、`extended-viewports`、`hud-enhancements`、`ground-item-beam`、`quick-cast`、`next-game`，以及 15 项 QoL 扩展），支持通过顶部工具栏 **Plugins** 菜单热插拔启停与 1.13c 原版回退 | [plugins/README.md](./plugins/README.md) |
| [`src/server`](./src/server) | `D2Game.dll` `D2Common.dll` `D2Net.dll` (IAT) | ✅ **纯内核已替换 (`[K10]`)** | **100% 密封**（`server → {server}` 零外向导入，`ES2022` + `WebWorker`），禁 DOM / 禁 Node / 禁非确定性 / 禁 `.sort()` | **161 `.ts` / 350,859 LOC**（按原版字节偏移与 VA 移植于 `SparseMemory113c`）：**`4,810/4,810` `diff-verified`**（`D2Game 3,331` + `D2Common 1,479`）、`335/335` 零分歧逐帧录像（`623,015` 帧，含 `19` 份多人录像与 `78` 份 `K9-T3` 长尾录像）、全 `136/136` 关卡、五幕 27 任务 + 奶牛关 + Uber/DClone、1.13c 原生 DRLG/AI/战斗/掉落/方块与 11-slot `D2Net` 发送桥 | [src/server/README.md](./src/server/README.md) |
| [`src/server-host`](./src/server-host) | D2GS 桥接与单机宿主薄壳 | ✅ 已就绪 | 纯确定性同构层 (`ES2022` + `WebWorker`)，禁 DOM / 禁 Node；`bridge`/`adapter` 对 `src/common` 保持 `0/0/0` 导入 | **8 `.ts` / 11,954 LOC**：`D2gsKernelBridge113c`（1–8 原生二进制 D2GS 客户端）、`LocalKernelD2gsAdapter113c`、`LocalLobbyProvider`（唯一单机后端 `'d2kern-113c'`，fail-closed 拒绝 `'legacy'`，由 `play.html` 加载）、`PlayRecorder113c` 逐帧录制、精简 `area-bootstrap.ts` 与 `.d2s` v96 barrel 导出 | [src/server-host/README.md](./src/server-host/README.md) |
| [`src/baker`](./src/baker) | 离线资源构建管线 | ✅ 已就绪 | 纯 Node.js CLI 环境 (`types: ["node"]`)，禁 DOM / 禁 `client` / 禁 `server` / 禁 `server-host` | 从原版 1.13c MPQ 归档中提取并烘焙 Excel 数据表 (`excel`)、瓦片图集 (`tiles`)、角色/怪物/NPC 实体 (`entities`)、投射物 (`missiles`)、覆盖层 (`overlays`)、HUD/前端 UI、全谱系音频包 (`sfx`/`music`/`ambient-sounds`/`monster-sounds`/`speech`/`skill-sounds`)、动画表 (`animdata`)、部署站点开关中间件 (`site-config.ts`) 与 SHA-256 资产清单 (`asset-manifest.json`) | [src/baker/README.md](./src/baker/README.md) |
| [`tools/`](./tools) | 开发者、Oracle 与 QA 工具集 | ✅ 已就绪 | Node.js / Wine / 无头浏览器 CLI | Wine 原生 1.13c DLL 差分 Oracle 套件 (`tools/oracle/`、VA-trace AST 门禁、Tier 1/2/3 覆盖率报告、K0–K6 Showcase)、无头协议测试机器人 (`d2-bot.ts`)、`.d2cap` 抓包离线重放器 (`netproto-replay.ts`)、`.d2s` 存档工具与端到端浏览器/DRLG/音频/渲染验证工具 | [tools/README.md](./tools/README.md) |
| [`kb/`](./kb) | 1.13c 逆向工程知识库 | ✅ 持续沉淀 (293 篇) | Markdown 规范文档 | 基于原版 1.13c DLL 反汇编与 MPQ 数据表整理的 293 篇权威逆向规范（涵盖引擎/Oracle 钩子、战斗、210+ 技能与弹道、怪物 AI、掉落/方块、网络协议、五幕任务、UI 与音频） | [kb/README.md](./kb/README.md) |

#### 模块依赖拓扑图

```text
  src/common ──┬───────────────────────────────────────► src/baker (Node CLI)
               ├───────────────────────────────────────► src/client (Browser WebGL2) ◄── plugins/ (26)
               │                                                ▲
               │  src/netproto ─────────────────────────────────┤
               │       │                                        │ (registers via
               ▼       ▼                                        │  netproto lobby hooks)
          src/server-host (9-file Host / D2GS Bridge) ──────────┘  ← play.html 加载
               ▲                                                     /src/server-host/loopback-adapter.ts
               │
          src/server (100% 密封纯 1.13c 内核 · 161 .ts · 0 外向导入)

   *(注：src/server/** 严格零外向导入；src/server-host/ 的 bridge 与 adapter 仅依赖 src/server + src/netproto [0 src/common]；
     src/client/** 对 src/server/**、src/server-host/** 与 plugins/** 保持零导入；plugins/ 仅依赖 common / netproto / plugin-host/api.ts)*
```

#### 2.1 内置服务端内核（`src/server` + `src/server-host`）验证状态与已知边界

项目在 `[K0]`–`[K10]` 里程碑中完成了从旧手写 `GameInstance` 到**原版字节偏移级纯 1.13c 内核**的整体重构与替换，并通过 [`tools/oracle/`](./tools/oracle) 在 Wine 下对未修改的 `D2Common.dll` / `D2Game.dll` 执行逐帧与 INT3 真实执行差分校验（详见 [`docs/oracle/k10-summary.md`](./docs/oracle/k10-summary.md)、[`docs/oracle/k9-summary.md`](./docs/oracle/k9-summary.md)、[`docs/oracle/coverage.md`](./docs/oracle/coverage.md) 与 [`src/server/README.md`](./src/server/README.md)）：

- **已完成并经门禁锁定的能力**：
  1. **100% 调用图闭合（`4,810 / 4,810` `diff-verified`）**：`D2Game.dll`（3,331 函数）+ `D2Common.dll`（1,479 函数）全量移植至 `SparseMemory113c`，`0` ported / `0` unported / `0` legacyRef；`tsconfig.server.json` 独立密封编译 161 文件 / 0 外部依赖；`audit-va-trace-ast.mjs` 防篡改探针全树 **0 违规**（`4,804` 符号 / `4,810` 合法 VA）。
  2. **Tier 1 逐帧零分歧锁步（`335 / 335` 录像，0 例外）**：手工 `13/13` + Bot `322/322`（含 **`19` 份多人 Golden 录像**覆盖 `{2P, 3P, 4P, 8P}`、全 5 幕与 `Normal/Hell`，**`78` 份 `K9-T3` 长尾覆盖录像**，以及 **`14/14` 闭服 Realm 实测夹具**；Normal `265` / NM `28` / Hell `42`，`/players 1/4/8`）共 **`623,015 / 623,015` F3+ 帧** 与原生 DLL 零分歧（Catalog `130/130`，OOF `336/336` [317 SP + 19 MP] 含 Step-11 `s2cPre` 全序对齐 `#2111` 闭环，DRLG `20,400/20,400` 向量零分歧）。
  3. **Tier 2 全游戏内容与全协议覆盖（100.00%）& Tier 3 真 DLL INT3 覆盖（SP 可达 100.00%）**：**`136/136` 全局关卡（100.00%）**、**`532/532` 有效非 NPC 怪物（100.00%，`112` 类已证废弃/仅客户端/不可达另列，原始 `532/644`，`#2122–#2124` 已闭环；Normal `244/244` · Boss `23/23` · Act 5 NM/Hell 客串 `150/150` · Pandemonium/DClone `31/31`）**、`MonAI` **`137/137`（100.00%；非 NPC `128/128 = 100.00%`，`7` 个废弃/不可达另列，`#2125` 已闭环）**、7 职业 LoD 技能 **`184/210` 可选 / `164/210` 施放（有效集 100.00%）**、**`27/27` 任务（`84/84` 里程碑含奶牛关）**、功能 C2S 有效 **`81/81`（100.00%；SP `79/79`，原始 `81/82 = 98.78%`，排除恒返错误桩 `0x22`）**、可观测 F3+ S2C 含多人有效 **`118/118`（100.00%；单人 `110/110 = 100.00%`，原始 `119/122 = 97.54%`，`0x10`/`0x5C`/`0x6A` 全部零分歧实测命中，排除 `0x16` 探针与 `0x06/0x7B/0xAF` 窗外）**；Tier-3 真 DLL INT3 执行覆盖 **`4,423 / 4,810`（91.95%**，`D2Common 1,399/1,479 = 94.59%` · `D2Game 3,024/3,331 = 90.78%`，硬下限 `>= 4,416 / 91.80%`，单人可达未命中 **`spReachableCount = 0`**，剩余 `387` 项全为反汇编证毕的结构性不可达函数，`#2126` 已闭环）。
  4. **浏览器单机回环与 1–8 人二进制 D2GS 桥接**：`play.html` 外部加载 `/src/server-host/loopback-adapter.ts`，通过 `LocalLobbyProvider` + `LocalKernelD2gsAdapter113c` + `D2gsKernelBridge113c`（唯一后端 `'d2kern-113c'`，旧 `'legacy'` 已彻底移除并 fail-closed 拒绝）运行真实压缩二进制 D2GS 帧、`.d2s` v96 存档持久化、`/players 1–8`、`item-forge` 与 `PlayRecorder113c` 逐帧录制；单机开关默认开启；如需关闭可在本地 `public/site-config.json` 中设置 `{ "singlePlayerEnabled": false }` 或 `VITE_ENABLE_SINGLE_PLAYER=false npm run dev`。
- **当前已知边界（线上公开联机仍默认采用单客户端连接原生 D2GS）**：
  1. **尚无独立战网网络守护进程**：`src/server` 与 `src/server-host` 为纯内存同构库（零 Node.js Socket/磁盘 I/O）；`D2gsKernelBridge113c` 已支持 1–8 客户端二进制 D2GS 会话，但独立监听 `:6112` (BNCS)、`:6113` (MCP/Realm 角色库) 与 `:4000` (多房间并发 D2GS) 的 Node.js 守护进程尚未构建。
  2. **主线程运行**：浏览器单机回环当前在 UI 主线程以 25Hz 步进（尚未迁入独立 `WebWorker`）。
  3. **全维度真机覆盖已闭环**：Tier-1 含 Step-11 `s2cPre` 全序对齐（`#2111` 闭环）、Tier-2 单人与多人全协议维度（`C2S 81/81`、`S2C 118/118`、`#2122–#2125` 闭环）及 Tier-3 单人可达实机 INT3 覆盖（`4,423/4,810 = 91.95%`，`spReachableCount = 0`，余 `387` 项结构性不可达，`#2126` 闭环）均已达成 100.00%。

---

### 3. 单客户端模式使用方法（Single-Client Mode Guide）

线上生产部署推荐在**单客户端模式**下运行：Web 前端作为纯粹的 1.13c 在线客户端运行（[`play.html`](./play.html)），所有战网账号认证、角色存档、房间管理与游戏权威战斗逻辑均由远端原版 **PvPGN (`bnetd` + `d2cs` + `d2dbs`) + D2GS (v1.13c)** 服务器承载。

完整跑通单客户端模式包含以下三个核心步骤：

#### 3.1 第一步：在 D2GS / PvPGN 机器上设置 TCP-to-WebSocket 桥

由于浏览器只支持 WebSocket (`ws://` / `wss://`) 而不支持直接建立原始 TCP Socket，需要在运行 PvPGN 与 D2GS 的服务器（或同内网网关机）上部署 **`websockify` + Nginx** 反向代理，将浏览器的三路 WebSocket 子路径桥接到对应的原生 TCP 端口：

```text
浏览器 Web 客户端 (src/netproto WsStream)
  │
  ├─ wss://<host>/d2net/bnet   ──► Nginx :443 ──► websockify 127.0.0.1:7001 ──► PvPGN bnetd (TCP :6112)
  ├─ wss://<host>/d2net/realm  ──► Nginx :443 ──► websockify 127.0.0.1:7002 ──► PvPGN d2cs  (TCP :6113)
  └─ wss://<host>/d2net/game   ──► Nginx :443 ──► websockify 127.0.0.1:7003 ──► D2GS 1.13c  (TCP :4000)
```

##### 1) 安装 `websockify`
在 Linux 网关/宿主机（例如 Ubuntu/Debian）上安装 `websockify`：
```bash
sudo apt-get update && sudo apt-get install -y websockify nginx
```

##### 2) 配置 `systemd` 守护服务管理 3 个桥接端口
创建环境变量配置目录 `/etc/d2ws` 及三个端点的配置文件（若 D2GS 运行在另一台内网 Windows 机器上，将 `TARGET` 中的 `127.0.0.1` 替换为对应的内网 IP 即可）：

```bash
sudo mkdir -p /etc/d2ws

# 1. BNCS (bnetd, TCP 6112)
sudo tee /etc/d2ws/bnet.env >/dev/null <<'EOF'
LISTEN=127.0.0.1:7001
TARGET=127.0.0.1:6112
EOF

# 2. MCP Realm (d2cs, TCP 6113)
sudo tee /etc/d2ws/realm.env >/dev/null <<'EOF'
LISTEN=127.0.0.1:7002
TARGET=127.0.0.1:6113
EOF

# 3. D2GS Game Server (D2GS.exe 1.13c, TCP 4000)
sudo tee /etc/d2ws/game.env >/dev/null <<'EOF'
LISTEN=127.0.0.1:7003
TARGET=127.0.0.1:4000
EOF
```

创建模板单元文件 `/etc/systemd/system/d2ws@.service` 并启动服务：

```bash
sudo tee /etc/systemd/system/d2ws@.service >/dev/null <<'EOF'
[Unit]
Description=Diablo II WebSocket-to-TCP Bridge (%i)
After=network.target

[Service]
Type=simple
EnvironmentFile=/etc/d2ws/%i.env
ExecStart=/usr/bin/websockify --heartbeat=30 ${LISTEN} ${TARGET}
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now d2ws@bnet d2ws@realm d2ws@game
```

##### 3) 配置 Nginx `/d2net/*` WebSocket 反向代理
在 Nginx 站点配置（如 `/etc/nginx/sites-enabled/default`）的 `server` 块中加入 `/d2net/` 路由规则：

```nginx
# BNCS (端口 6112)
location = /d2net/bnet {
    proxy_pass http://127.0.0.1:7001;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}

# MCP Realm (端口 6113)
location = /d2net/realm {
    proxy_pass http://127.0.0.1:7002;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}

# D2GS Game Server (端口 4000)
location = /d2net/game {
    proxy_pass http://127.0.0.1:7003;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
```

重载 Nginx 配置并验证服务状态：
```bash
sudo nginx -t && sudo systemctl reload nginx
systemctl is-active d2ws@bnet d2ws@realm d2ws@game
```

> **提示**：客户端的 `createWsBridgeResolver`（位于 [`src/netproto/transport/endpoint.ts`](./src/netproto/transport/endpoint.ts)）会自动根据协议握手阶段返回的端口（`6112`、`6113`、`4000`）将连接重写至 `<wsBridgeUrl>/bnet`、`/realm` 与 `/game`，因此无需修改 D2GS 内部下发的 IP，只需确保 PvPGN 的 `realm.conf` / `address_translation.conf` 中配置的端口保持标准 `6113` 与 `4000` 即可。

---

#### 3.2 第二步：如何烘焙离线美术资源（Offline Asset Baking）

由于原版美术与音频资产存在版权限制且生成的 PNG/二进制图集体积较大，仓库已将 `public/` 下所有离线烘焙产物（`public/act-packs/`、`public/anim/`、`public/chars/`、`public/entities/`、`public/missiles/`、`public/music/`、`public/overlays/`、`public/packs/`、`public/sfx/`、`public/skills/`、`public/ui/`、`public/weather/` 与 `public/asset-manifest.json`）加入 `.gitignore` 并移出 Git 版本控制。**首次克隆仓库后，必须先执行离线资产烘焙，才能启动开发服务器、构建生产包或运行依赖美术资源的测试。**

##### 1) 安装项目依赖与系统转码工具（`ffmpeg` 与 `webp`）
```bash
npm install

# 音效 (pack:sfx) 与背景音乐 (pack:music) 烘焙依赖包含 libopus 编码器的 ffmpeg（推荐 ffmpeg >= 7.0，例如 Debian/Ubuntu apt 安装的 7.x / 8.x）；
# 静态图像旁路无损压缩 (pack:compress) 依赖 cwebp 工具（Debian/Ubuntu 包名为 webp）：
# sudo apt-get update && sudo apt-get install -y ffmpeg webp
/usr/bin/ffmpeg -version
cwebp -version
```

> **关于 `ffmpeg` 路径与版本要求**：
> - **可执行文件路径**：默认调用 `/usr/bin/ffmpeg`。若系统 `ffmpeg` 位于其他路径（如 Homebrew `/opt/homebrew/bin/ffmpeg` 或自定义静态编译版），可通过环境变量 `FFMPEG_PATH=/path/to/ffmpeg` 或 CLI 参数 `npm run bake -- all --ffmpeg /path/to/ffmpeg`（亦支持 `npm run pack:sfx -- --ffmpeg /path/to/ffmpeg`）显式指定。
> - **版本敏感度（推荐 `ffmpeg >= 7.0`）**：`npm run bake:verify` / `npm run verify:audio` 的 `sfx-core` 审计严格校验 Opus 解码时长与原版 22.05 kHz WAV 时长误差 `<= 2.00ms`。过旧的 `ffmpeg` 构建（如 2018 年 N-47683 等早期重采样实现）在 `22.05kHz -> 48kHz` 重采样尾帧会多填充约 158 个采样点（系统性偏移约 `+3.3ms`），导致 `sfx-core` 出现 627/653 项时长校验失败。若遇到该报错，请升级至 `ffmpeg >= 7.0`（如 `7.0.2` 或 `8.1.2`）后重新执行 `npm run pack:sfx && npm run pack:manifest`。

##### 2) 放置原版 1.13c MPQ 文件
将原版 **Diablo II: Lord of Destruction v1.13c** 的 MPQ 文件放入（或软链接至）仓库根目录下的 `samples/d2/` 目录（也可通过环境变量 `D2_DATA_DIR=/path/to/mpq` 指定路径，推荐使用 `samples/d2/` 软链接以兼容所有独立脚本）：

```bash
mkdir -p samples/d2
# 例如软链接本机已有的 MPQ 目录：
# ln -s /path/to/your/d2-mpqs/*.mpq samples/d2/

# 确保以下 MPQ 存在（全量烘焙、bake:verify 与 verify:audio 同时读取 4 个数据 MPQ 与音频 MPQ）：
ls -lh samples/d2/
# 数据 (4 个): d2data.mpq   d2char.mpq   d2exp.mpq   Patch_D2.mpq
# 音频 (5 个): d2sfx.mpq   d2music.mpq   D2xMusic.mpq   d2speech.mpq   d2xtalk.mpq
```

##### 3) 执行全量烘焙与契约校验
```bash
# 1. 一键烘焙全部核心离线资源到 public/ 并自动生成 public/asset-manifest.json
#    按序执行 24 个子目标: animdata -> excel -> tiles -> characters -> char-layers -> entities ->
#    overlay-rows -> cursor -> missiles -> overlays -> ui -> frontend-ui -> skills ->
#    drop-data -> tbl -> weather -> sound-tables -> sfx -> music -> ambient-sounds ->
#    monster-sounds -> speech -> skill-sounds -> manifest
npm run bake -- all

# 2. （可选）如需烘焙 5 幕预烘焙场景包与世界拓扑图 (public/packs/act1..act5, index.json, world-graph.json)
npm run pack:acts && npm run pack:manifest

# 3. 烘焙完成后执行严格 Fail-Fast 契约校验
#    验证项: 233+3 个 DT1 瓦片图集 (0 缺失文件 + InvisWal 地板契约)、全 136 关通用 DT1 覆盖、
#           1.13c 掉落表对齐 (734 怪物 / 66 超级暗金 / 3 难度)、Schema 2 实体包完整性与
#           1.13c 音频审计 (与 npm run verify:audio 同一模块：tables / sfx-core / music 等全部已注册 section)
npm run bake:verify
```

> **提示（跨里程碑重烘与清理孤儿产物）**：`npm run pack:manifest` 会递归扫描 `public/` 下所有文件并写入 `public/asset-manifest.json`。当拉取更新后遇到烘焙目标新增、重命名或移除（例如早期版本遗留的 `public/sound/weather/*.wav`），建议在重新执行 `npm run bake -- all` 前先清理旧的 `public/` 烘焙目录，以免已废弃的孤儿文件残留在 `asset-manifest.json` 中。

##### 4) 分项烘焙命令与产物路径速查
如果修改了某个打包器或只需单独重烘某一部分资源，可使用以下细粒度命令（重烘后建议运行 `npm run pack:manifest` 刷新 SHA-256 清单）：

| 命令 (`npm run ...`) | 等价 Baker CLI 目标 | 输出路径 | 烘焙内容说明 |
| :--- | :--- | :--- | :--- |
| `npm run pack:tiles` | `npm run bake -- tiles` | `public/act-packs/tiles/` | 全部 5 幕 233 个关卡 DT1 + 3 个通用 DT1 (`Blank.dt1`, `InvisWal.dt1`, `Warp.dt1`) 图集及 `drlg-bundle.{json,bin}` |
| `npm run pack:acts` | `npm run bake -- acts` | `public/packs/` | 5 幕预烘焙关卡场景 (`act1..act5/`)、场景物件图集、`index.json` 与 `world-graph.json` |
| `npm run pack:animdata` | `npm run bake -- animdata` | `public/anim/` | 提取 `AnimData.d2` 全量 COF 动画帧数、帧率与关键帧事件表 |
| *(无快捷别名)* | `npm run bake -- excel` | `src/common/**/generated/` | 从数据 MPQ 解析 1.13c `data\global\excel\*.txt` 表格并生成强类型运行时数据模块 |
| *(无快捷别名)* | `npm run bake -- characters` | `public/entities/` | 7 大职业基础躯干图集 (`char-*.r8` / `char-*.json`) 与 `character-manifest.json` |
| `npm run pack:char-so` | `npm run bake -- char-layers` | `public/chars/` | 7 大职业 16 部件纸娃娃（Paperdoll）武器/防具外观分层 DCC/COF 图集 |
| `npm run pack:entities` | `npm run bake -- entities` | `public/entities/` | 全部怪物、SuperUniques（自动捆绑随从 Minions）、NPC 与交互 Object 的 DCC/DC6/COF 图集 |
| `npm run pack:missiles` | `npm run bake -- missiles` | `public/missiles/` | `Missiles.txt` 全部投射物 32-bit RGBA 图集（含 `Trans: 1` 零黑边过滤与混合模式元数据） |
| `npm run pack:overlays` | `npm run bake -- overlays` | `public/overlays/` | `Overlays.txt` 光环、诅咒、Buff、命中特效、神殿图标与升级光柱 DCC 图集 |
| `npm run pack:ui` | `npm run bake -- ui` | `public/ui/` | 游戏内 HUD 面板、小地图图集 (`public/ui/automap/`)、地面/背包物品图集、技能图标与鼠标指针 |
| `npm run pack:level-entry-titles` | *(独立脚本)* | `public/ui/level-entry-titles.*` | 烘焙 136 关区域进入标题 (`Entering xxx` DC6 图集) 与 `src/common/world/level-entry-titles-113c.ts` |
| `npm run pack:frontend` | `npm run bake -- frontend-ui` | `public/ui/frontend/` | 战网登录、角色选择营火、7 职业创建动画、中英文字体图集与大厅前置界面资源 |
| *(无快捷别名)* | `npm run bake -- cursor` / `pd2-hd-cursor` | `public/ui/cursor.png` | 原版鼠标指针精灵图集与 `src/client/render/cursor-meta.ts`（及可选高清指针图集） |
| *(无快捷别名)* | `npm run bake -- skills` | `public/skills/` | 7 职业与通用技能图标 (`Skillicon.DC6` 等) 及 `manifest.json` |
| `npm run pack:weather` | `npm run bake -- weather` | `public/weather/weather.json` | 1.13c 天气系统 (`LoadWeather` `0x6fb31750`) 5 幕 `pal.dat` 调色板与 `Rain3`/`Rain4`/`bubble3` 溅射/气泡帧 |
| `npm run pack:sound-tables` | `npm run bake -- sound-tables` | `src/common/audio/` | 从数据 MPQ 提取 1.13c `Sounds.txt` (4,699 行)、`SoundEnviron.txt` (50 行) 与 `Levels.txt` `SoundEnv` (136 关)，生成 `sounds-113c.ts` 与 `sound-environ-113c.ts` |
| `npm run pack:sfx` | `npm run bake -- sfx` | `public/sound/packs/sfx-core{,-2,-3}.bin` | 使用 `ffmpeg` (`libopus` 32 kbps CBR Ogg Opus) 将 653 条核心常驻音效从 `d2sfx.mpq` / `d2exp.mpq` 等打包为 `core.bin` 与 `core.json` |
| `npm run pack:ambient-sounds` / `pack:monster-sounds` / `pack:speech` / `pack:skill-sounds` | `npm run bake -- ambient-sounds` / `monster-sounds` / `speech` / `skill-sounds` | `public/sound/packs/` | 使用 `ffmpeg` (`libopus`) 将环境音效、怪物音效、NPC 语音 (`d2speech.mpq`/`d2xtalk.mpq`) 与技能音效分包转码输出 |
| `npm run pack:music` | `npm run bake -- music` | `public/music/` | 使用 `ffmpeg` (`libopus` 64 kbps CBR WebM Opus) 将 34 首背景音乐与过场曲从 `d2music.mpq` / `D2xMusic.mpq` 等转码输出至 `public/music/` |
| *(无快捷别名)* | `npm run bake -- <table-target>` | `src/common/{data,i18n}/` | 权威数据表提取：`overlay-rows`、`drop-data`、`tbl`、`input-tables`、`monstats2-flags`、`monster-path` |
| `npm run pack:manifest` | `npm run bake -- manifest` | `public/asset-manifest.json` | 递归扫描 `public/` 计算文件大小与 16 位 SHA-256 哈希，供客户端 Service Worker 增量缓存失效使用 |
| `npm run pack:compress` | *(独立脚本)* | `public/**/*.{webp,gz,br}` | 原地预生成 `.png.webp`（无损）、`.jpg.webp`（`q=82`）及 `.r8`/`.bin`/`.json` 的 `.gz`/`.br` 静态压缩旁路，大幅降低下载带宽 |

此外还提供专项离线校验脚本：`npm run verify:entities`（校验 `public/entities/`）、`npm run verify:tiles` / `npm run verify:alignment`（校验瓦片像素与等距对齐）、`npm run verify:packs`（将 `public/packs/` 场景包与 MPQ 实时解码逐字节比对）、`npm run verify:audio`（1.13c 音频管线审计：`tables` 音效表逐字节重烘比对、`sfx-core` 653 条 Opus 样本与原版 WAV 时长/相关性校验、`music` 34 首曲目完整性校验）。

##### 5) 静态资源带宽优化（WebP / Gzip / Brotli 旁路预压缩）
由于 `public/` 下的烘焙美术与旁路压缩文件（`*.webp`、`*.gz`、`*.br`）体积较大且已被 `.gitignore` 忽略，**在另外的服务器上拉取最新代码（`git pull`）或首次完成烘焙后，需在目标服务器上执行一次 `npm run pack:compress` 以启用全量带宽优化**：

```bash
# 1. 确保目标服务器已安装 cwebp（若未安装：sudo apt-get update && sudo apt-get install -y webp；也可用 CWEBP_PATH 或 --cwebp 指定路径。若未安装 cwebp，脚本会显式告警并仅生成 .gz/.br 旁路）
# 2. 在目标服务器原地生成 .webp 与 .gz / .br 旁路文件（支持增量跳过，已生成过的文件会按 mtime 秒级跳过；仅保留体积 < 原文件 95% 的有效旁路）
npm run pack:compress
```

- **压缩收益**：
  - **图像旁路（`.png.webp` / `.jpg.webp`）**：`ui/`、`missiles/`、`overlays/`、`skills/` 等 RGBA 图集采用 `cwebp -quiet -lossless -z 3`（像素与 Alpha 100% 无损），首页背景 `.jpg`/`.jpeg` 采用 `cwebp -quiet -q 82`，整体图像传输体积减少约 **52.8%**。
  - **二进制与元数据旁路（`.gz` / `.br`）**：针对 `.r8` 调色板索引像素流、`drlg-bundle.bin`、`palette.bin`、`meta.bin` 与 `.json` 预生成静态压缩包，体积减少约 **88.9%**（其中 `drlg-bundle.bin` 从 20.68 MB 降至 **1.08 MB**，减少 **94.8%**）。
- **服务端协商方式**：
  1. **使用 Vite（`npm run dev` 或 `npm run preview`）直接提供服务**：[`vite.config.ts`](./vite.config.ts) 已内置 [`createSidecarAssetHttpMiddleware`](./src/baker/io/sidecar-compression.ts)，跑完 `npm run pack:compress` 后自动根据请求头 `Accept: image/webp` 与 `Accept-Encoding: br, gzip` 透明返回旁路文件（响应头带 `X-Asset-Sidecar: webp|br|gzip`），**无需修改任何前端 URL 或服务器配置**。
  2. **使用 Nginx 直接托管静态目录（`dist/` 或 `public/`）**：在执行 `npm run build` 前先运行 `npm run pack:compress`（Vite 构建会自动将 `public/` 下的 `.webp`/`.gz`/`.br` 一并复制到 `dist/`），并在 Nginx 配置中加入以下旁路协商规则：

```nginx
# 1) 在 http {} 块中根据 Accept 请求头映射 .webp 后缀
map $http_accept $webp_suffix {
    default   "";
    "~*webp"  ".webp";
}

server {
    # ... 其余站点配置 ...

    # 2) 开启 .gz 静态预压缩直出（针对 .r8 / .bin / .json / .js / .css）
    gzip_static on;
    # brotli_static on; # 若 Nginx 编译了 ngx_brotli 模块可一并开启

    # 3) 针对 .png / .jpg 请求优先回退同名 .webp 旁路文件（前端 URL 保持 .png / .jpg 不变）
    location ~* \.(png|jpe?g)$ {
        add_header Vary Accept;
        try_files $uri$webp_suffix $uri =404;
    }
}
```

---

#### 3.3 第三步：如何启动服务与连接游戏

##### 方式 A：本地开发模式启动（Vite Dev Server）

```bash
npm run dev
```

- 启动后浏览器访问 **`http://127.0.0.1:5173/play.html`**（访问根路径 `/` 也会自动重写到 `/play.html`）。
- **默认代理配置**：[`vite.config.ts`](./vite.config.ts) 已内置 `/d2net` WebSocket 代理（默认转发至远端测试服 `wss://www.laiseek.xyz/d2net/*`），因此本地启动后可直接登录进入游戏。
- **自定义切换 D2GS 服务器地址**：
  1. **URL 参数方式**：访问 `http://127.0.0.1:5173/play.html?wsBridge=wss://your-d2gs-domain.com/d2net`（或本地桥 `ws://127.0.0.1:8080/d2net`）。
  2. **UI 设置面板方式**：点击画面顶部 32px 工具栏右侧的 **⚙ Settings** 按钮，修改 **WS Bridge URL** 并保存刷新。

##### 方式 B：生产环境构建与静态部署

```bash
# 1. 全仓类型检查（校验 common / netproto / server [密封纯内核] / server-host / client / sw / baker / root 共 8 套 tsconfig）
npm run typecheck

# 2. 运行全量单元、Oracle 契约与架构边界测试（含 npm run verify:all 与 VA-trace AST 门禁）
npm test
npm run verify:all
node tools/oracle/callgraph/audit-va-trace-ast.mjs
npx tsx tools/oracle/report-parity-metrics.ts --check

# 3. 构建生产静态产物（输出至 dist/，若需部署在 /diablo2/ 子路径下可执行 npm run build:game 输出至 dist-game/）
npm run build

# 4. 本地预览生产构建包
npm run preview
```

在生产环境 Nginx 中，只需将构建生成的 `dist/` 目录挂载为静态站点根目录（或子路径 `/diablo2/`），并与 **3.1 节** 中的 `/d2net/{bnet,realm,game}` WebSocket 反向代理配置在同一个域名下，即可通过浏览器直接访问完整的在线暗黑 II 体验。

##### 方式 C：使用命令行无头 Bot 快速验证服务连通性

无需打开浏览器，可在终端使用 [`tools/d2-bot.ts`](./tools/d2-bot.ts) 直接测试 TCP 桥与 D2GS 建房/进图流程：

```bash
npm run bot -- --bridge wss://your-d2gs-domain.com/d2net --user <账号> --pass <密码> --char <角色名>
```

### 4. 许可证与素材授权

- **代码**：本项目自身编写的源代码以 **MIT License** 授权，全文见 [`LICENSE`](./LICENSE)。你可以自由使用、修改、分发、商用与再许可，唯一义务是保留原版权声明与许可声明（`Copyright (c) 2026 troytt`）。
- **文档**：本仓库中的文档与说明文字（`README.md`、`docs/`、`kb/`）同样以 MIT 授权，欢迎转载，建议注明出处。
- **第三方代码**：移植或参考的第三方实现（如 StormLib）遵循其各自协议，详见 [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md)。
- **游戏素材不在授权范围内**：由《暗黑破坏神 II》原版 MPQ 提取或衍生的美术、音频、数据表、字符串表等资产，其版权归 Blizzard Entertainment 所有，本仓库不予授权、也不随产物分发（见上方"离线资产烘焙"说明，`public/` 下烘焙产物已从 Git 移出）。使用本项目时，你必须自行合法持有游戏本体与对应 MPQ，并自行承担相应责任。
- **无商标授权**：MIT 不授予本项目名称或作者名义的商标与背书权，请勿以"官方"或其他误导性名义发布衍生作品。

---
---

<a id="english"></a>

## English

> [!NOTE]
> **Server-Side Development Status Notice**:
> - **Production Online Mode (Single-Client Mode, Ready)**: The browser runs the pure Web client ([`src/client`](./src/client) + [`src/netproto`](./src/netproto)) and connects directly to an external native C++ **PvPGN (`bnetd` / `d2cs` / `d2dbs`) + D2GS (v1.13c)** Battle.net server stack via a lightweight TCP-to-WebSocket bridge.
> - **Built-in Pure 1.13c Server Kernel ([`src/server`](./src/server) + [`src/server-host`](./src/server-host), Legacy Replaced in `[K10]`)**: A hermetically sealed, byte-offset-exact TypeScript port of `D2Common.dll` + `D2Game.dll` (**161 files / 350,859 LOC**, **`4,810/4,810` `diff-verified`**) achieving **`335/335` zero-divergence native-DLL recordings (623,015 F3+ frames, incl. `19` MP golden traces across `{2P, 3P, 4P, 8P}`, Acts 1–5 & `Normal/Hell`, plus `78` `K9-T3` long-tail recordings)**, **`14/14` closed-realm probe fixtures**, **`136/136` global levels**, **`532/532` active non-NPC monsters (100.00%, `112` excluded listed separately, raw `532/644`)**, **`MonAI 137/137` (100.00%, non-NPC `128/128`)**, **100.00% full wire-protocol coverage (C2S `81/81` effective, S2C `118/118` effective incl. MP `0x10` & `0x5C` / SP `110/110`)**, and **Tier-3 real-DLL INT3 coverage of `4,423/4,810` (91.95%, `spReachableCount = 0` — all remaining `387` VAs disassembly-proven structurally unreachable, `#2126` closed)**. Hosted via the 8-file `src/server-host` shell (`D2gsKernelBridge113c` + `LocalKernelD2gsAdapter113c`, supporting 1–8 native binary D2GS clients) for in-browser Single-Player (enabled by default; disable with `VITE_ENABLE_SINGLE_PLAYER=false` or `{ "singlePlayerEnabled": false }` in `public/site-config.json`). **Standalone Node.js `BNCS/MCP/D2GS` network daemons are not yet implemented** (see **Section 2.1**, [`src/server/README.md`](./src/server/README.md), and [`src/server-host/README.md`](./src/server-host/README.md)).

### 1. Project Overview

This repository is a high-fidelity Web port of **Diablo II: Lord of Destruction (v1.13c)**. Every subsystem is engineered strictly against decompiled v1.13c binary assembly (`D2Common.dll`, `D2Client.dll`, `D2Game.dll`, `D2Net.dll`, `Bnclient.dll`, `D2MCPClient.dll`, `Fog.dll`, `D2Gfx.dll`, `D2Win.dll`, `D2Lang.dll`) and official MPQ data tables (`Levels.txt`, `LvlTypes.txt`, `SuperUniques.txt`, `Skills.txt`, `Missiles.txt`, `Objects.txt`, `TreasureClassEx.txt`, etc.) as the single source of ground truth:

- **1:1 Native Wire Protocol Compatibility**: Full implementation of BNCS (Battle.net authentication, account registration & chat on port `6112`), MCP (Realm character management, game creation & join on port `6113`), and D2GS (Huffman-compressed framing, 167 S2C opcodes, C2S commands, and `0x9C/0x9D` item bitstreams on port `4000`). The browser client connects directly to unmodified C++ **PvPGN + D2GS (1.13c)** servers through a lightweight TCP-to-WebSocket proxy.
- **Seed-Driven Deterministic DRLG Map Reconstruction & Pathfinding**: Bit-exact port of `D2Common.dll`'s 64-bit carry-multiply PRNG (`0x6FDAA9E0`), all three DRLG topology generators (Preset, Maze, and Outdoors), and the `D2Common` dynamic path/step/collision footprint engine (`src/common/path`). From the 32-bit `mapSeed` sent by D2GS alone, the browser reconstructs the exact tile map and sub-tile collision grid matching the C++ server.
- **WebGL2 Isometric Rendering & Offline Asset Pipeline**: A Node.js offline baking pipeline (`src/baker`) pre-compiles DT1/DS1 tiles, 7-class 16-component paperdoll DCC/COF animations, monster/NPC sprites, Missiles/Overlays VFX, PL2 palette transforms, and TBL string tables from original MPQ archives into static atlases and binary bundles. Paired with incremental Service Worker caching (`tsconfig.sw.json`), a 25Hz `LogicClock` tick accumulator, and batched WebGL2 rendering (including authentic 1.13c sheared perspective ground shadows and additive spell blending), the client delivers smooth 60fps gameplay.
- **Strict Modular Architecture & Pluggable Extension Isolation**: The codebase is partitioned into **six core modules** mirroring original DLL boundaries (`common`, `netproto`, `server` [sealed pure kernel], `server-host` [8-file host/D2GS bridge], `client`, `baker`), an isolated top-level `plugins/` directory (shipping **26 built-in plugins**: `kill-stats`, `drop-tracker`, `trade-hall`, `item-forge`, `character-skins`, `automap-reveal` [with lighting presets & weather overrides], `extended-viewports`, `hud-enhancements`, `ground-item-beam`, `quick-cast`, `next-game`, and 15 QoL plugins), and standalone developer tools (`tools/`). **Eight independent `tsconfig*.json` configs**, automated architectural boundary tests (`tests/arch/boundaries.test.ts`), and the VA-trace AST gate enforce zero cross-layer leakage.

---

### 2. Module Overview & README Links

The source tree is strictly partitioned by responsibility. Click each module's `README.md` for bilingual documentation covering directory layout, core algorithms, and verification commands:

| Module Path | Original DLL Counterpart | Status | Runtime & Boundary Constraints | Core Responsibilities | Documentation |
| :--- | :--- | :---: | :--- | :--- | :--- |
| [`src/common`](./src/common) | `D2Common.dll` `Storm.dll` `D2Lang.dll` | ✅ Ready | Pure TypeScript (`ES2022`), zero DOM / zero Node.js dependencies | MPQ & binary format parsers (DC6/DCC/DT1/DS1/COF/PL2/TBL), `D2DataRegistry` tables, 1.13c DRLG level generators, `D2Common` dynamic pathfinding (`path/`), 64-bit `D2Rng`, and offline asset contracts (`pack-contract`) | [src/common/README.md](./src/common/README.md) |
| [`src/netproto`](./src/netproto) | `D2Net.dll` `Bnclient.dll` `D2MCPClient.dll` `Fog.dll` | ✅ Ready | Pure protocol stack, zero external module dependencies, sole entry `src/netproto/index.ts` | BNCS (`6112`) / MCP (`6113`) / D2GS (`4000`) bidirectional binary framing & codecs, XSHA-1 & CheckRevision auth, `Fog.dll` Huffman compression/decompression, 167 S2C opcode decoders & 44-variant `ServerEvent` S2C encoder, item bitstream parser, local lobby registration hooks, and WebSocket/TCP stream abstraction | [src/netproto/README.md](./src/netproto/README.md) |
| [`src/client`](./src/client) | `D2Client.dll` `D2Gfx.dll` `D2Win.dll` `D2Launch.dll` `D2Sound.dll` | ✅ Ready | Pure browser client (`DOM` + `WebGL2`), zero Node / zero `server` / zero `server-host` / zero `baker` / zero `plugins` dependencies | Portal `index.html` & game entry `play.html`, Battle.net login/char-select/lobby frontend, `OnlineSession` & `ClientWorld` state mirror, 25Hz `LogicClock`, WebAudio 1.13c engine (`audio/`), 4-tier graphics quality presets, mobile compact touch HUD (`ui/touch-controls.ts`), single-tab multiboxing (`multibox/`), quest guide & autopilot (`guide/`), non-intrusive `plugin-host/`, seed-driven DRLG map service, WebGL2 renderer, and classic HUD panels | [src/client/README.md](./src/client/README.md) |
| [`plugins/`](./plugins) | Client Extension Ecosystem | ✅ Ready | Browser extension layer (`DOM`), imports only `src/common`, `src/netproto/index.ts`, and `src/client/plugin-host/api.ts`; strict inter-plugin isolation | 26 pluggable quality-of-life extensions outside core (`kill-stats`, `drop-tracker`, `trade-hall`, `item-forge`, `character-skins`, `automap-reveal` with lighting presets & weather overrides, `extended-viewports`, `hud-enhancements`, `ground-item-beam`, `quick-cast`, `next-game`, plus 15 QoL extensions), hot-swappable via the top toolbar **Plugins** menu with automatic 1.13c vanilla fallback | [plugins/README.md](./plugins/README.md) |
| [`src/server`](./src/server) | `D2Game.dll` `D2Common.dll` `D2Net.dll` (IAT) | ✅ **Pure Kernel (`[K10]`)** | **100% sealed** (`server → {server}` zero external imports, `ES2022` + `WebWorker`), no DOM / Node / nondeterminism / `.sort()` | **161 `.ts` / 350,859 LOC** (byte-offset-exact port on `SparseMemory113c`): **`4,810/4,810` `diff-verified`** (`D2Game 3,331` + `D2Common 1,479`), `335/335` zero-divergence recordings (`623,015` F3+ frames, incl. `19` MP golden traces & `78` `K9-T3` long-tail traces), `136/136` levels, 27 quests + Cow Level + Ubers/DClone, native DRLG/AI/combat/drops/Cube & 11-slot `D2Net` packet sink | [src/server/README.md](./src/server/README.md) |
| [`src/server-host`](./src/server-host) | D2GS Bridge & Local Host Shell | ✅ Ready | Pure deterministic isomorphic layer (`ES2022` + `WebWorker`), no DOM / Node; `bridge` & `adapter` hold `0/0/0` imports from `src/common` | **8 `.ts` / 11,954 LOC**: `D2gsKernelBridge113c` (1–8 native binary D2GS clients), `LocalKernelD2gsAdapter113c`, `LocalLobbyProvider` (sole backend `'d2kern-113c'`, fail-closed rejection of `'legacy'`, loaded by `play.html`), `PlayRecorder113c` frame recorder, thinned `area-bootstrap.ts`, and `.d2s` v96 barrel re-exports | [src/server-host/README.md](./src/server-host/README.md) |
| [`src/baker`](./src/baker) | Offline Asset Baking Pipeline | ✅ Ready | Pure Node.js CLI (`types: ["node"]`), no DOM / no `client` / no `server` / no `server-host` | Extracts and bakes Excel data tables (`excel`), tile atlases (`tiles`), character/monster/NPC entities (`entities`), projectiles (`missiles`), overlays (`overlays`), HUD/frontend UI, audio packs (`sfx`/`music`/`ambient-sounds`/`monster-sounds`/`speech`/`skill-sounds`), `AnimData.d2` tables (`animdata`), `site-config.ts` middleware, and SHA-256 `asset-manifest.json` from 1.13c MPQs | [src/baker/README.md](./src/baker/README.md) |
| [`tools/`](./tools) | Developer, Oracle & QA Tooling | ✅ Ready | Node.js / Wine / Headless Browser CLIs | Wine native 1.13c DLL differential Oracle suite (`tools/oracle/`, VA-trace AST gate, Tier 1/2/3 parity reporter, K0–K6 showcases), headless protocol test bot (`d2-bot.ts`), `.d2cap` packet capture replayer (`netproto-replay.ts`), `.d2s` save utilities, and E2E browser/DRLG/audio/render verification tools | [tools/README.md](./tools/README.md) |
| [`kb/`](./kb) | 1.13c Reverse-Engineering KB | ✅ Active (293 specs) | Markdown Reference Specs | 293 reverse-engineering specifications grounded in 1.13c DLL disassembly and MPQ tables (covering engine/Oracle hooks, combat, 210+ skills & missiles, monster AI, drops/Cube, wire protocols, 5-Act quests, UI, and audio) | [kb/README.md](./kb/README.md) |

#### Module Dependency Topology

```text
  src/common ──┬───────────────────────────────────────► src/baker (Node CLI)
               ├───────────────────────────────────────► src/client (Browser WebGL2) ◄── plugins/ (26)
               │                                                ▲
               │  src/netproto ─────────────────────────────────┤
               │       │                                        │ (registers via
               ▼       ▼                                        │  netproto lobby hooks)
          src/server-host (9-file Host / D2GS Bridge) ──────────┘  ← loaded by play.html:
               ▲                                                     /src/server-host/loopback-adapter.ts
               │
          src/server (Sealed Pure 1.13c Kernel · 161 .ts · 0 outer imports)

   *(Note: src/server/** has zero external imports; src/server-host/'s bridge & adapter depend strictly on src/server + src/netproto [0 src/common];
     src/client/** has zero imports from src/server/**, src/server-host/**, or plugins/**; plugins/ imports only common / netproto / plugin-host/api.ts)*
```

#### 2.1 Built-in Server Kernel (`src/server` + `src/server-host`) Verification Status & Boundaries

Across milestones `[K0]`–`[K10]`, the legacy handwritten `GameInstance` server was retired and replaced with a **byte-offset-exact, pure v1.13c kernel**, differentially verified under Wine against unmodified `D2Common.dll` and `D2Game.dll` (full reports in [`docs/oracle/k10-summary.md`](./docs/oracle/k10-summary.md), [`docs/oracle/k9-summary.md`](./docs/oracle/k9-summary.md), [`docs/oracle/coverage.md`](./docs/oracle/coverage.md), and [`src/server/README.md`](./src/server/README.md)):

- **What Is Working & Gate-Locked**:
  1. **100% Callgraph Closure (`4,810 / 4,810` `diff-verified`)**: Every reachable function across `D2Game.dll` (3,331) and `D2Common.dll` (1,479) is ported onto `SparseMemory113c` (`0` ported / `0` unported / `0` legacyRef); `tsconfig.server.json` compiles all 161 kernel files with 0 external files; `audit-va-trace-ast.mjs` reports **0 violations** (`4,804` instrumented symbols / `4,810` legitimate VA hits).
  2. **Tier 1 Frame-Exact Zero-Divergence Lockstep (`335 / 335` Recordings, 0 exceptions)**: Manual `13/13` + Bot `322/322` (incl. **`19` MP Golden traces** spanning `{2P, 3P, 4P, 8P}`, Acts 1–5 & `Normal/Hell`, **`78` `K9-T3` long-tail recordings**, plus **`14/14` closed-realm probe fixtures**; Normal `265` / NM `28` / Hell `42`, `/players 1/4/8`) match native DLLs across **`623,015 / 623,015` F3+ frames** with **0 divergences** (Catalog `130/130`, OOF `336/336` [317 SP + 19 MP] with full-sequence Step-11 `s2cPre` alignment closed in `#2111`, DRLG `20,400/20,400` vectors).
  3. **Tier 2 Content & Full Protocol Coverage (100.00%) & Tier 3 Real-DLL INT3 Coverage (100.00% SP-Reachable)**: **`136/136` global levels (100.00%)**, **`532/532` active non-NPC monsters (100.00%, `112` deprecated/client-only/unreachable listed separately, raw `532/644`, `#2122–#2124` closed; Normal `244/244`, Bosses `23/23`, Act 5 NM/Hell guests `150/150`, Pandemonium/DClone `31/31`)**, `MonAI` **`137/137` (100.00%; non-NPC `128/128 = 100.00%`, `7` deprecated/unreachable listed separately, `#2125` closed)**, 7-class LoD skills **`184/210` selectable / `164/210` castable (100.00% of eligible set)**, **`27/27` quests (`84/84` milestones incl. Cow Level)**, functional C2S **`81/81` (100.00% effective; SP `79/79`, raw `81/82 = 98.78%`, constant-error stub `0x22` excluded)**, observable F3+ S2C combined incl. MP **`118/118` (100.00% effective; SP `110/110 = 100.00%`, raw `119/122 = 97.54%`, with `0x10`, `0x5C` & `0x6A` all live-covered; probed `0x16` + OOW `0x06/0x7B/0xAF` excluded)**; Tier-3 INT3 execution coverage **`4,423 / 4,810` (91.95%** — `D2Common 1,399/1,479 = 94.59%`, `D2Game 3,024/3,331 = 90.78%`, floor `>= 4,416 / 91.80%`, **`spReachableCount = 0`** with all `387` remaining VAs disassembly-proven structurally unreachable, `#2126` closed).
  4. **In-Browser Single-Player & 1–8 Client Binary D2GS Bridge**: `play.html` loads `/src/server-host/loopback-adapter.ts`, wiring `LocalLobbyProvider` + `LocalKernelD2gsAdapter113c` + `D2gsKernelBridge113c` (sole backend `'d2kern-113c'`; legacy mode retired with fail-closed rejection) over authentic compressed binary D2GS framing with `.d2s` v96 persistence, `/players 1–8`, `item-forge`, and `PlayRecorder113c`; the Single-Player switch is enabled by default; disable it via `VITE_ENABLE_SINGLE_PLAYER=false` or `{ "singlePlayerEnabled": false }` in local `public/site-config.json`.
- **Remaining Boundaries (Why Public Online Deployments Still Default to Single-Client Mode)**:
  1. **No Standalone Battle.net Network Daemon**: `src/server` and `src/server-host` are in-memory isomorphic libraries (zero Node.js socket/disk I/O). While `D2gsKernelBridge113c` supports 1–8 native binary D2GS clients in-memory, standalone Node.js daemons listening on `:6112` (BNCS), `:6113` (MCP/Realm DB), and `:4000` (multi-room D2GS) are not yet built.
  2. **Main-Thread Execution**: Browser Single-Player currently ticks at 25Hz on the main UI thread (not yet offloaded to a `WebWorker`).
  3. **All Native-DLL Verification Tiers Closed**: Tier-1 incl. Step-11 `s2cPre` join-burst equality (`#2111` closed), all single-player and multiplayer Tier-2 content & wire-protocol dimensions (`C2S 81/81`, `S2C 118/118`, `#2122–#2125` closed), and Tier-3 single-player real-DLL INT3 reachability (`4,423/4,810 = 91.95%`, `spReachableCount = 0`, `387` structurally unreachable, `#2126` closed) are all at 100.00%.

---

### 3. Single-Client Mode Guide

For production online play, run the project in **Single-Client Mode**: the web frontend runs as a pure 1.13c online client ([`play.html`](./play.html)), while account authentication, character persistence, room management, and authoritative combat simulation are handled by a remote native **PvPGN (`bnetd` + `d2cs` + `d2dbs`) + D2GS (v1.13c)** server.

Setting up Single-Client Mode end-to-end involves three steps:

#### 3.1 Step 1: Set Up the TCP-to-WebSocket Bridge on the D2GS / PvPGN Host

Browsers only support WebSocket (`ws://` / `wss://`) and cannot open raw TCP sockets directly. Deploy **`websockify` + Nginx** on the PvPGN/D2GS host (or a gateway machine on the same LAN) to bridge the three WebSocket sub-paths to their corresponding native TCP ports:

```text
Browser Web Client (src/netproto WsStream)
  │
  ├─ wss://<host>/d2net/bnet   ──► Nginx :443 ──► websockify 127.0.0.1:7001 ──► PvPGN bnetd (TCP :6112)
  ├─ wss://<host>/d2net/realm  ──► Nginx :443 ──► websockify 127.0.0.1:7002 ──► PvPGN d2cs  (TCP :6113)
  └─ wss://<host>/d2net/game   ──► Nginx :443 ──► websockify 127.0.0.1:7003 ──► D2GS 1.13c  (TCP :4000)
```

##### 1) Install `websockify`
On your Linux gateway/host (e.g., Ubuntu/Debian):
```bash
sudo apt-get update && sudo apt-get install -y websockify nginx
```

##### 2) Configure `systemd` Services for the 3 Bridge Ports
Create `/etc/d2ws` and the three endpoint environment files (if `D2GS.exe` runs on a separate LAN Windows machine, replace `127.0.0.1` in `TARGET` with that machine's LAN IP):

```bash
sudo mkdir -p /etc/d2ws

# 1. BNCS (bnetd, TCP 6112)
sudo tee /etc/d2ws/bnet.env >/dev/null <<'EOF'
LISTEN=127.0.0.1:7001
TARGET=127.0.0.1:6112
EOF

# 2. MCP Realm (d2cs, TCP 6113)
sudo tee /etc/d2ws/realm.env >/dev/null <<'EOF'
LISTEN=127.0.0.1:7002
TARGET=127.0.0.1:6113
EOF

# 3. D2GS Game Server (D2GS.exe 1.13c, TCP 4000)
sudo tee /etc/d2ws/game.env >/dev/null <<'EOF'
LISTEN=127.0.0.1:7003
TARGET=127.0.0.1:4000
EOF
```

Create the systemd template unit `/etc/systemd/system/d2ws@.service` and enable all three instances:

```bash
sudo tee /etc/systemd/system/d2ws@.service >/dev/null <<'EOF'
[Unit]
Description=Diablo II WebSocket-to-TCP Bridge (%i)
After=network.target

[Service]
Type=simple
EnvironmentFile=/etc/d2ws/%i.env
ExecStart=/usr/bin/websockify --heartbeat=30 ${LISTEN} ${TARGET}
Restart=always
RestartSec=2

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now d2ws@bnet d2ws@realm d2ws@game
```

##### 3) Configure Nginx `/d2net/*` WebSocket Reverse Proxy
Add the `/d2net/` locations inside your Nginx `server` block (e.g., `/etc/nginx/sites-enabled/default`):

```nginx
# BNCS (Port 6112)
location = /d2net/bnet {
    proxy_pass http://127.0.0.1:7001;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}

# MCP Realm (Port 6113)
location = /d2net/realm {
    proxy_pass http://127.0.0.1:7002;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}

# D2GS Game Server (Port 4000)
location = /d2net/game {
    proxy_pass http://127.0.0.1:7003;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
    proxy_buffering off;
}
```

Reload Nginx and verify that all bridge services are active:
```bash
sudo nginx -t && sudo systemctl reload nginx
systemctl is-active d2ws@bnet d2ws@realm d2ws@game
```

> **Tip**: The client's `createWsBridgeResolver` ([`src/netproto/transport/endpoint.ts`](./src/netproto/transport/endpoint.ts)) automatically rewrites connections based on the target port returned during protocol handshakes (`6112` $\rightarrow$ `/bnet`, `6113` $\rightarrow$ `/realm`, `4000` $\rightarrow$ `/game`). You do not need to alter the internal IP advertised by D2GS—just keep the standard ports `6113` and `4000` in PvPGN's `realm.conf` / `address_translation.conf`.

---

#### 3.2 Step 2: Offline Asset Baking

Because original game art and audio are copyrighted and the generated PNG/binary atlases are large, all baked artifacts under `public/` (`public/act-packs/`, `public/anim/`, `public/chars/`, `public/entities/`, `public/missiles/`, `public/music/`, `public/overlays/`, `public/packs/`, `public/sfx/`, `public/skills/`, `public/ui/`, `public/weather/`, and `public/asset-manifest.json`) are excluded from Git via `.gitignore`. **On a fresh clone, you must run the offline baking pipeline before starting `npm run dev`, running `npm run build`, or executing asset-dependent tests.**

##### 1) Install Dependencies & System Transcoders (`ffmpeg` & `webp`)
```bash
npm install

# Baking sound effects (pack:sfx) and music (pack:music) requires ffmpeg compiled with libopus (ffmpeg >= 7.0 recommended, e.g. 7.0.2 or 8.1.2);
# Static lossless WebP sidecar generation (pack:compress) requires cwebp (installed via the webp package on Debian/Ubuntu):
# sudo apt-get update && sudo apt-get install -y ffmpeg webp
/usr/bin/ffmpeg -version
cwebp -version
```

> **Note on `ffmpeg` Path & Version Sensitivity**:
> - **Executable Path**: Defaults to `/usr/bin/ffmpeg`. If your `ffmpeg` binary lives elsewhere (e.g. Homebrew `/opt/homebrew/bin/ffmpeg` or a custom build), pass `FFMPEG_PATH=/path/to/ffmpeg` or the CLI flag `npm run bake -- all --ffmpeg /path/to/ffmpeg` (also supported on `npm run pack:sfx -- --ffmpeg /path/to/ffmpeg`).
> - **Version Requirement (`ffmpeg >= 7.0` recommended)**: The `sfx-core` audit in `npm run bake:verify` / `npm run verify:audio` enforces `|decodedOpusSec - wavSec| <= 2.00ms`. Legacy `ffmpeg` builds (such as 2018 `N-47683` builds) append `~158` trailing samples (`~+3.3ms` systematic drift) when resampling `22.05kHz -> 48kHz`, causing 627/653 rows in `sfx-core` to fail duration verification. If you encounter this failure, upgrade to `ffmpeg >= 7.0` and re-run `npm run pack:sfx && npm run pack:manifest`.

##### 2) Provide Original 1.13c MPQ Archives
Copy or symlink your original **Diablo II: Lord of Destruction v1.13c** MPQ files into `samples/d2/` at the repository root (you can also set `D2_DATA_DIR=/path/to/mpq`, though symlinking `samples/d2/` is recommended for compatibility across all standalone scripts):

```bash
mkdir -p samples/d2
# Example: symlink from an existing local MPQ folder
# ln -s /path/to/your/d2-mpqs/*.mpq samples/d2/

# Ensure these MPQs are present (the full bake, bake:verify, and verify:audio read both the 4 data MPQs and the audio MPQs):
ls -lh samples/d2/
# Data (4): d2data.mpq   d2char.mpq   d2exp.mpq   Patch_D2.mpq
# Audio (5): d2sfx.mpq   d2music.mpq   D2xMusic.mpq   d2speech.mpq   d2xtalk.mpq
```

##### 3) Run Full Bake & Contract Verification
```bash
# 1. Bake all core offline assets into public/ and generate public/asset-manifest.json
#    Sequentially runs 24 targets: animdata -> excel -> tiles -> characters -> char-layers -> entities ->
#    overlay-rows -> cursor -> missiles -> overlays -> ui -> frontend-ui -> skills ->
#    drop-data -> tbl -> weather -> sound-tables -> sfx -> music -> ambient-sounds ->
#    monster-sounds -> speech -> skill-sounds -> manifest
npm run bake -- all

# 2. (Optional) Bake 5-act prebaked map scenes & world graph (public/packs/act1..act5, index.json, world-graph.json)
npm run pack:acts && npm run pack:manifest

# 3. Run fail-fast integrity & contract verification
#    Audits: 233+3 DT1 tile atlases (0 missing files + InvisWal floor contract), 136-level universal DT1
#            resolution, 1.13c drop table parity (734 MonsterKinds / 66 SuperUniques / 3 DifficultyLevels),
#            Schema 2 entity packs, and the 1.13c audio audit (the npm run verify:audio module: tables / sfx-core / music, etc.)
npm run bake:verify
```

> **Tip (Re-baking Across Milestones & Cleaning Orphan Artifacts)**: `npm run pack:manifest` recursively indexes every file present under `public/` into `public/asset-manifest.json`. When bake targets are added, renamed, or removed across milestones (for example, legacy `public/sound/weather/*.wav` files), clean your existing `public/` directory before running `npm run bake -- all` so stale orphan files are not left in `asset-manifest.json`.

##### 4) Granular Bake Commands & Canonical Output Paths
When iterating on a specific packer or refreshing a single asset category, use the granular commands below (run `npm run pack:manifest` afterward to refresh SHA-256 hashes):

| Command (`npm run ...`) | Equivalent Baker CLI Target | Output Path | Description |
| :--- | :--- | :--- | :--- |
| `npm run pack:tiles` | `npm run bake -- tiles` | `public/act-packs/tiles/` | Bakes all 5-act 233 level DT1s + 3 universal DT1s (`Blank.dt1`, `InvisWal.dt1`, `Warp.dt1`) and `drlg-bundle.{json,bin}` |
| `npm run pack:acts` | `npm run bake -- acts` | `public/packs/` | Bakes 5-act prebaked level scenes (`act1..act5/`), object pages, `index.json`, and `world-graph.json` |
| `npm run pack:animdata` | `npm run bake -- animdata` | `public/anim/` | Extracts `AnimData.d2` COF frame count, animation speed, and keyframe trigger tables |
| *(no shortcut)* | `npm run bake -- excel` | `src/common/**/generated/` | Parses 1.13c `data\global\excel\*.txt` tables from the data MPQs into generated TypeScript modules |
| *(no shortcut)* | `npm run bake -- characters` | `public/entities/` | Bakes 7-class base torso atlases (`char-*.r8` / `char-*.json`) and `character-manifest.json` |
| `npm run pack:char-so` | `npm run bake -- char-layers` | `public/chars/` | Bakes 7-class 16-component paperdoll weapon/armor layer DCC/COF atlases |
| `npm run pack:entities` | `npm run bake -- entities` | `public/entities/` | Bakes all monsters, SuperUniques (auto-bundling Minions), NPCs, and interactive Objects DCC/DC6/COF atlases |
| `npm run pack:missiles` | `npm run bake -- missiles` | `public/missiles/` | Bakes all `Missiles.txt` projectile 32-bit RGBA atlases (with `Trans: 1` zero-black-fringe filtering & blend metadata) |
| `npm run pack:overlays` | `npm run bake -- overlays` | `public/overlays/` | Bakes all `Overlays.txt` auras, curses, buffs, hit VFX, shrine icons, and level-up DCC atlases |
| `npm run pack:ui` | `npm run bake -- ui` | `public/ui/` | Bakes in-game HUD panels, automap atlases (`public/ui/automap/`), ground/inventory item atlases, skill icons, and cursors |
| `npm run pack:level-entry-titles` | *(standalone script)* | `public/ui/level-entry-titles.*` | Bakes 136-level area entry banners (`Entering xxx` DC6 atlas) and `src/common/world/level-entry-titles-113c.ts` |
| `npm run pack:frontend` | `npm run bake -- frontend-ui` | `public/ui/frontend/` | Bakes Battle.net login, character select campfire, 7-class creation animations, EN/ZH font atlases, and lobby UI assets |
| *(no shortcut)* | `npm run bake -- cursor` / `pd2-hd-cursor` | `public/ui/cursor.png` | Bakes 1.13c cursor sprite sheet and generates `src/client/render/cursor-meta.ts` (plus optional HD cursor atlas) |
| *(no shortcut)* | `npm run bake -- skills` | `public/skills/` | Extracts 7-class and generic skill icon sprites (`Skillicon.DC6`, etc.) and `manifest.json` |
| `npm run pack:weather` | `npm run bake -- weather` | `public/weather/weather.json` | Extracts 1.13c weather (`LoadWeather` `0x6fb31750`) 5-act `pal.dat` palettes and `Rain3`/`Rain4`/`bubble3` frames |
| `npm run pack:sound-tables` | `npm run bake -- sound-tables` | `src/common/audio/` | Extracts the 1.13c `Sounds.txt` (4,699 rows), `SoundEnviron.txt` (50 rows) and `Levels.txt` `SoundEnv` (136 levels) from the data MPQs into `sounds-113c.ts` and `sound-environ-113c.ts` |
| `npm run pack:sfx` | `npm run bake -- sfx` | `public/sound/packs/sfx-core{,-2,-3}.bin` | Transcodes the 653 core resident SFX from `d2sfx.mpq` / `d2exp.mpq` into 32 kbps CBR Ogg Opus (`core.bin` + `core.json`) via `ffmpeg` (`libopus`) |
| `npm run pack:ambient-sounds` / `pack:monster-sounds` / `pack:speech` / `pack:skill-sounds` | `npm run bake -- ambient-sounds` / `monster-sounds` / `speech` / `skill-sounds` | `public/sound/packs/` | Transcodes ambient soundscapes, monster SFX, NPC speech (`d2speech.mpq`/`d2xtalk.mpq`), and skill SFX into Opus packs via `ffmpeg` (`libopus`) |
| `npm run pack:music` | `npm run bake -- music` | `public/music/` | Transcodes the 34 BGM & cutscene tracks from `d2music.mpq` / `D2xMusic.mpq` into 64 kbps CBR WebM Opus under `public/music/` via `ffmpeg` (`libopus`) |
| *(no shortcut)* | `npm run bake -- <table-target>` | `src/common/{data,i18n}/` | Extracts canonical 1.13c tables: `overlay-rows`, `drop-data`, `tbl`, `input-tables`, `monstats2-flags`, `monster-path` |
| `npm run pack:manifest` | `npm run bake -- manifest` | `public/asset-manifest.json` | Recursively scans `public/` to compute byte sizes and 16-hex SHA-256 hashes for incremental Service Worker cache invalidation |
| `npm run pack:compress` | *(standalone script)* | `public/**/*.{webp,gz,br}` | Pre-generates in-place `.png.webp` (lossless), `.jpg.webp` (`q=82`), and `.gz`/`.br` sidecars for `.r8`/`.bin`/`.json` assets to cut download bandwidth |

Additional standalone audit scripts are also available: `npm run verify:entities` (audits `public/entities/`), `npm run verify:tiles` / `npm run verify:alignment` (audits tile pixels and isometric alignment), `npm run verify:packs` (compares `public/packs/` scene JSONs byte-for-byte against live MPQ decoding), and `npm run verify:audio` (1.13c audio pipeline audit: `tables` byte-identical MPQ re-bake, `sfx-core` 653 Opus sample duration/correlation vs. 1.13c WAV, and `music` 34-track verification).

##### 5) Static Asset Bandwidth Optimization (WebP / Gzip / Brotli Sidecars)
Because baked `public/` assets and sidecar files (`*.webp`, `*.gz`, `*.br`) are excluded from Git via `.gitignore`, **after pulling the latest code (`git pull`) or baking on another server, run `npm run pack:compress` once on that server to enable full bandwidth savings**:

```bash
# 1. Ensure cwebp is installed on the target server (Debian/Ubuntu: sudo apt-get update && sudo apt-get install -y webp, or set CWEBP_PATH / pass --cwebp <path>; if cwebp is missing, an explicit warning is emitted and .webp sidecars are skipped)
# 2. Generate in-place .webp and .gz / .br sidecars (incremental: already up-to-date files are skipped by mtime; only sidecars < 95% of source bytes are kept)
npm run pack:compress
```

- **Bandwidth Savings**:
  - **Image Sidecars (`.png.webp` / `.jpg.webp`)**: `ui/`, `missiles/`, `overlays/`, and `skills/` RGBA atlases are encoded with `cwebp -quiet -lossless -z 3` (100% pixel & alpha identical), while home background `.jpg`/`.jpeg` images use `cwebp -quiet -q 82`, reducing image payload size by **~52.8%**.
  - **Binary & JSON Sidecars (`.gz` / `.br`)**: Pre-compresses `.r8` indexed sprite sheets, `drlg-bundle.bin`, `palette.bin`, `meta.bin`, and `.json` metadata, cutting transfer size by **~88.9%** (e.g. `drlg-bundle.bin` drops from 20.68 MB to **1.08 MB**, **-94.8%**).
- **Server Content Negotiation**:
  1. **Serving via Vite (`npm run dev` or `npm run preview`)**: [`vite.config.ts`](./vite.config.ts) registers [`createSidecarAssetHttpMiddleware`](./src/baker/io/sidecar-compression.ts), which automatically negotiates `Accept: image/webp` and `Accept-Encoding: br, gzip` (adding `X-Asset-Sidecar: webp|br|gzip`) with **zero client URL changes or extra server config**.
  2. **Serving `dist/` or `public/` Directly via Nginx**: Run `npm run pack:compress` before `npm run build` (Vite copies all `.webp`/`.gz`/`.br` sidecars from `public/` into `dist/`), and add the following rules to your Nginx configuration:

```nginx
# 1) Inside http {}: map Accept: image/webp to the .webp sidecar suffix
map $http_accept $webp_suffix {
    default   "";
    "~*webp"  ".webp";
}

server {
    # ... existing site configuration ...

    # 2) Enable static pre-compressed .gz serving for .r8 / .bin / .json / .js / .css
    gzip_static on;
    # brotli_static on; # Enable if ngx_brotli is installed

    # 3) Transparently serve .png.webp / .jpg.webp when present while keeping client URLs unchanged
    location ~* \.(png|jpe?g)$ {
        add_header Vary Accept;
        try_files $uri$webp_suffix $uri =404;
    }
}
```

---

#### 3.3 Step 3: Start the Server & Connect to the Game

##### Option A: Local Development Server (Vite Dev Server)

```bash
npm run dev
```

- Open **`http://127.0.0.1:5173/play.html`** in your browser (visiting `/` automatically redirects to `/play.html`).
- **Default Proxy**: [`vite.config.ts`](./vite.config.ts) includes a built-in `/d2net` WebSocket proxy (forwarding to `wss://www.laiseek.xyz/d2net/*` by default), so you can log in and play immediately after starting `npm run dev`.
- **Custom D2GS Server Endpoint**:
  1. **Via URL Query Parameter**: Open `http://127.0.0.1:5173/play.html?wsBridge=wss://your-d2gs-domain.com/d2net` (or local bridge `ws://127.0.0.1:8080/d2net`).
  2. **Via In-Game Toolbar Settings**: Click the **⚙ Settings** button on the right side of the top 32px toolbar, update **WS Bridge URL**, and save.

##### Option B: Production Build & Static Deployment

```bash
# 1. Full-repo typecheck across all 8 tsconfig projects (common / netproto / server [sealed] / server-host / client / sw / baker / root)
npm run typecheck

# 2. Run unit, Oracle parity, and architectural boundary suites (plus verify:all & VA-trace AST gate)
npm test
npm run verify:all
node tools/oracle/callgraph/audit-va-trace-ast.mjs
npx tsx tools/oracle/report-parity-metrics.ts --check

# 3. Build production static bundle into dist/ (or run npm run build:game for /diablo2/ subpath output in dist-game/)
npm run build

# 4. Preview the production bundle locally
npm run preview
```

In production Nginx, serve the generated `dist/` directory as your static root (or under `/diablo2/`) alongside the `/d2net/{bnet,realm,game}` WebSocket reverse proxy from **Section 3.1** on the same domain.

##### Option C: Headless CLI Bot Connectivity Check

Verify your WebSocket bridge and D2GS room creation/entry directly from the terminal without opening a browser using [`tools/d2-bot.ts`](./tools/d2-bot.ts):

```bash
npm run bot -- --bridge wss://your-d2gs-domain.com/d2net --user <account> --pass <password> --char <character>
```

## License

- **Code**: all source code authored for this project is released under the **MIT License** — see [`LICENSE`](./LICENSE). You may use, modify, distribute, commercialize and sublicense it freely; the only obligation is to retain the copyright and permission notice (`Copyright (c) 2026 troytt`).
- **Documentation**: the docs in this repository (`README.md`, `docs/`, `kb/`) are likewise MIT-licensed; attribution is appreciated.
- **Third-party code**: ported or referenced third-party implementations (e.g. StormLib) remain under their own licenses — see [`THIRD_PARTY_NOTICES.md`](./THIRD_PARTY_NOTICES.md).
- **Game assets are NOT licensed here**: art, audio, data tables, string tables and any other assets extracted from or derived from Blizzard's original *Diablo II* MPQs remain the property of Blizzard Entertainment. They are neither licensed by this repository nor distributed with it (see the asset-baking note above; baked `public/` output is excluded from Git). You must legally own the game and its MPQs, and you are responsible for your own compliance.
- **No trademark grant**: MIT grants no rights to the project's name or the author's identity for endorsement purposes. Do not publish derivatives in a way that implies official status.
