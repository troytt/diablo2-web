# 单机新开局与首次进房的种子/帧/单位初始化顺序（1.13c）

> 证据来源：真 1.13c `D2Game.dll` / `D2Common.dll` 在 `tools/oracle/headless/d2host-113c.c` 宿主下的逐帧轨迹
> （`gs` 全局种子、`t0`/`t1`/`t4` 单位行、`s2c` 包）与第 2 帧内存快照（`oracleSnapshot: [2]`）。
> 复现：`npx tsx tools/oracle/import-play-recording.ts <bundle> --oracle`。
> 回归：`tests/oracle/play/play-town-walk-lockstep.test.ts`。

## 1. 全局种子 `pGame->pGameSeed (+0xD0)` 的消耗顺序

种子流：`SEED_InitLowSeed(initSeed)` 后按 `lo * 0x6AC690C5 + hi` 逐次滚动，下面的"第 n 次"指第 n 次滚动的低 32 位。

| 第 n 次 | 去向 | 证据 |
|---|---|---|
| 1 | `MONREG_InitGameMonsterRegionsFromGameSeed` (`0x6FCEACC0`)，原值写入 `pGame+0xEC` | 快照 `pGame+0xEC` = 第 1 次 |
| 2 | `OBJRGN_AllocObjectControl` (`0x6FC2B9A0`) 的对象控制种子；`pGame+0x80` 为同一值 | 快照 `pObjectControl+0x00`、`pGame+0x80` = 第 2 次 |
| 3 | `NPCS_InitGameNpcControl` (`0x6FCAFBE0`)，`pNpcControl+0x08` | 快照该种子 = (第 3 次, `0x29A`) |
| 4 | `QUESTS_AllocAndInitGameQuests` (`0x6FC548A0`)，`pQuestControl+0x18` | 快照该种子 = (第 4 次, `0x29A`) |
| 5 | 玩家单位种子（`SUNIT_InitUnitSeed` `0x6FD00110`） | 轨迹 `t0` 行 `seedLo` = 第 5 次，`seedHi = 0x29A` |
| 6..5+2k | 存档里 k 件物品，每件 2 次（单位种子 + 物品种子） | 轨迹 `t4` 行 `itemSeedLo` = 第 7、9、11… 次 |
| 之后 | 出生房间激活后的预设单位（物件、NPC、怪物），按创建顺序各 1 次 | 城镇 11 个 NPC 的种子位置与创建顺序一致 |

建房后、玩家进房前的空帧不消耗种子（轨迹第 1 帧 `gs` 仍在第 4 次）。

## 2. 帧号

- 宿主顺序与 `Game.exe` 单机登录一致：建房 → 第 1 帧 → 发送 `0x6B EnterGame` → 第 2 帧…
- 轨迹第 1 帧无任何单位；第 2 帧行已包含玩家与出生房间单位，且新单位在该帧未被 AI 驱动
  （各 NPC 的单位种子自初始化起只滚动了创建时的固定次数）。
- 因此等价状态为：进房完成时 `dwGameFrame == 2`，进房后的第一次更新产生第 3 帧。
- 场景输入标注为 `F` 的 C2S，与"在内核帧 `F-1` 入队、在 `F-1 -> F` 这一步开头分发"等价。

## 3. 玩家单位初始状态（第 2 帧快照）

- `D2DynamicPathStrc` 由 `D2Common.#11003 PATH_AllocDynamicPath` (`0x6FD86030`) 建立：`dwPathType = 7`、
  `dwVelocity = 0x800`、`nDistMax = 0x49`、`nIDAStarInitFScore = 0x46`、`nSavedStepsCount = 1`、
  `wSavedSteps[0] = (x, y)`；占位印记由 `PATH_AddUnitCollisionFootprint` (`0x6FD859D0`) 写入。
- 玩家脚下碰撞值（size 2 图样）为 `0x1080`：`0x80` 为玩家占位，`0x1000` 也来自玩家自身印记。
- 城镇内站立的 `dwAnimMode = 5`（`PLRMODE_TNEUTRAL`）。
- 玩家 GUID 取自按类型计数器 `pGame+0x90`；物品计数器 `pGame+0xA0` 不受玩家影响
  （8 件初始物品后为 `8`，物品 GUID 为 `1..8`）。

## 4. 聊天回显 `0x26`

`0x15` 普通聊天的回显为 `26 01 00 02 00000000 00 01 <name>\0 <text>\0`：`+0x03 = 2`、`+0x09 = 1`
（真 DLL 轨迹与实机 D2GS 抓包 `tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap` 一致）。

## 5. `d2oracle` 的 S2C 观测范围（`#2098` 已全量扩展至帧外 `s2cPre` / `s2cPost`）

- 早期 `d2oracle` 仅在 `on_pre_frame .. on_frame` 之间启用 `CLIENTS_QueuePacket`（`0x6FCAA3E0`）钩子；默认构建（`d2oracle.dll` + `d2host-113c.exe`）与 `#2098` 之前预处理字节完全一致，保障全部 K1–K6 黄金轨迹零扰动。
- `#2098` 通过显式场景开关 `"oracleS2cOutOfFrame": true` 启用帧外采集变体（`d2oracle-oof.dll` + `d2host-113c-oof.exe`，头标记 `"s2cOutOfFrame": true`，详见 `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md`）：
  - `"s2cPre"`：捕获 `D2Game.#10040`（`0x6FC4E460` -> `0x6FCEAF30`）Queue-0 阶段封包（含第 2 帧前的 Step 11 `C2S 0x6B` 完整进房包流，以及由 `q0 <frame> <hex>` 触发并在 `"q0"` 中留痕的 `C2S 0x6D -> S2C 0x8F`）；
  - `"s2c"`：保持帧内 `p_UpdateGames(1)` 封包完全不变；
  - `"s2cPost"`：捕获 `D2Game.#10024`（`SendUpdates` -> `0x6FC4D500`）帧后刷新阶段经 `0x6FC4BE20 -> 0x6FCEC030` 发出的 `0x95`、`0x96`、`0x18..0x1C`、帧外金币 `0x1D..0x1F`，以及直接写入 `[pClient+0x1B8]` 的 `0x6FCAA2A0`（`S2C 0x16`）。
- 全部 158 份提交录像的 F3+ 对拍均已实现**零丢包严格逐包比较**（已彻底移除 F3+ 不可见包过滤导出；无 `"s2cOutOfFrame": true` 的旧轨迹默认报错拒收；第 2 帧 `D2gsSession` 自动握手 `0x8F` 严格限定为“恰好 1 个且位于第 2 帧末尾”，F3+ 永不隐藏 `0x8F`）。第 2 帧 `s2cPre` 中 `0x6FC6BEF2 -> 0x6FCEC030` 同步组（319 包）已 158/158 字节严格对齐，其余 7 类属于 `#2097` 进房包流范围的分歧在 `kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md` §9 明确记为 **OPEN** 并由测试钉死计数。

## 6. 进房帧（第 2 帧）对齐记录（`#2097`）

- 进房帧（第 2 帧）包序列已按真实 `D2Game.dll`（详见 `kb/engine/d2game-frame2-join-burst-113c.md`）完整对齐：
  - `C2S 0x6B` 阶段按 `0x6FC6BCC0` → `0x6FC6B500` 顺序先发 `0x94` / 物品 `0x9C` / `0x9D`（`0x6FCBBB10`，并置 `dwFlags2 |= 0x00200000`）/ `0x7B` / `0x23`，再发 `0x03` / `0x53` / `0x07` / `0x15`，与实机抓包 `tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap` 一致。
  - 第 2 帧由 `GAME_StepClientJoinStatesAndTimeouts`（`0x6FC4D9B0`，状态 `3 -> 4`）统一完成：`CLIENTS_UpdatePlayerRoom`（`0x6FC6B400`，含自身 `0xA8`/`0xA7` + `0x6FC988B0` 的 `1D/1E`（stat `0x0C/0x00/0x02`）+ `0x6FC6B463` 的 copy-list `1D/1E/1F` + 首次 `0x6FCF51A0(..., 1)` 的 `0x21`/`0x48`）→ `0x04 LoadDone` → 二次 `0x6FCF51A0(..., 1)` 的 `0x21`/`0x48` → `0x5B` → `0x65` → `0x8D` → `0x5A`，随后由 `GAME_ClearAllActRoomUpdateLists`（`0x6FCBD850` → `0x6FD00860`）复位帧末标志。
  - `tools/oracle/import-play-recording.ts` 与 `tests/oracle/play/play-recording-suite-helper.ts` 已对第 2 帧启用严格门禁（缺失包数为 `0` 且真 DLL 可观测子序列顺序完全一致）。
- 玩家单位字段已按 `D2Game:0x6FD01D90` / `0x6FD00860` 与 `D2Common:0x6FD835F0`（`UNITS_UpdateAnimFrame` 查 `AnimData.d2`）完整对齐：
  - `dwFrameCountPrecise (+0x48)` 与 `wAnimSpeed (+0x4C)` 按职业、武器类别与 `stat 0x45 = 100` 动态计算（例如圣骑士 `play-town-walk` 为 `0x1000` / `0x80`）。
  - `dwFlags2 (+0xC8)` 在第 2 帧末精确为资料片 `0x06000002`、经典版 `0x04000002`。

## 7. 出城战斗对拍得到的三处结论

- **阵营只来自状态 `0x69` 子表**：`D2Common 0x6FD891F0`（`UNIT_GetAlignment`）只读状态 `0x69` 子表的 stat `0xAC`，
  不检查状态 17。状态 17 是 `innersight`；若把它当作“友方”，被内视的怪物换房间时 `pRoom->nAlliedCount (+0x28)`
  会失衡并触发 `Units.cpp:636` 断言。
- **帧末单位复位必须执行**：`D2Game 0x6FD00860` 在每帧末清理各房间的更新链表与单位逐帧标志
  （`dwFlagsEx & 1`、statlist 标志 `0x100`）。跳过它会让同步时每帧多发 `0x47`/`0x48`/`0x11`。
- **怪物击杀不计入主人**：`0x6FCFEF86` 处把击杀者原样交给 `ARENA_ProcessKillScoreUpdate`；击杀者是怪物（宠物）时
  不替换成主人，因此不会多发 `0x65`。主人归属解析（`0x6FCFB5E0`）只出现在 `0x6FCFEA48`。

仍未对齐（女武神相关）：女武神击杀后多一条 `0x11`；女武神 `0x7F` 的下发帧比真 DLL 晚；怪物说话 `0x26` 的两个字节
（真 DLL `30 8a`，移植 `00 00`）。

## 8. 实战录像对拍（`tests/fixtures/oracle/play/recordings/`）得到的结论

每个录像 = 存档 + C2S 输入 + 真 1.13c DLL 轨迹；`manifest.json` 记录首个分歧帧与一致帧数，
`tools/oracle/rerecord-play-recordings.ts` 在内核行为变化后重录 TS 侧包流。

- **`0x5F` 位置上报**：只由 `C2S_Packet5F_UpdatePlayerPos`（`D2Game 0x6FCF0790`）处理。技能进行中、濒死、偏差 `< 5`
  时直接忽略；`0x15` 只在 `15 <= dist <= 45` 且不可达 / 传送被拒时发出。不存在“偏差大于 5 就回 `0x15`”的规则。
- **任务回调必须分发**：NPC 交互（`0x13` → `0x6FC55910`）靠各任务的 `pfnCallback[0]` 往文本链表里加消息，
  `0x27` 的消息数与消息号来自这里；回调不分发时 `0x27` 的消息区全 0。
- **存档右键光环**：进房时右键技能经 `0x6FCC2100` 指派，光环立即激活；真 DLL 在进房帧的状态同步里就带该光环的
  `0xA8`，之后切换右键技能会同帧发 `0xA9` 移除旧光环状态。
- **物品 GUID 顺序**：真 DLL 按存档 `JM` 列表顺序创建物品单位（已装备在前，其后背包 / 腰带按文件顺序），
  GUID `1..n` 与之一致；按“装备 → 背包 → 腰带”重排会让同一 GUID 指向不同物品。
- **角色基础技能**：真 DLL 在玩家初始化（`0x6FC5864D` 之后）调用 `D2Common.#10506`（`0x6FDA29E0`），
  按 `CharStats.txt` 的 `StartSkill` / `Skill 1..10` 加入 Attack 以外的基础技能（如 Throw、Kick）。

- **`0x94` 基础技能包**：按技能表顺序列出所有有基础等级的节点，含 Attack；真实 D2GS 进房抓包
  （`tests/fixtures/netproto/02-d2gs-town-walk-chat.d2cap`）为 `(0,1) (2,1) (1,1) (217,1) (218,1) (219,1) (220,1) (5,1) (3,1)`。
- **玩家周期事件**：玩家落位（`0x6FC57E20`）安排事件 `3`（下一帧）与事件 `0x0B`（`+250` 帧）；`0x0B`
  （`0x6FC99A60`）每 30 帧重排自身，并通过 `0x6FCBC620` / `0x6FCB8250` 向客户端通告尚未通告的宠物（`0x7F`）。
  真 DLL 的触发帧为 `251 + 30k`。

尚未对齐：进房帧光环 `0xA8` 晚一帧；点击洞口（`0x13` 类型 5）切图晚约 29 帧；NPC 卖出应答 `0x2A` 的字节与多出的
`0x1E`；怪物死亡时掉落物 `0x9C` 与 `0xA9` 状态移除；闪避触发的 `0x4C` 技能等级字节；物品 `+技能`（stat 107）对
CharStats 基础技能有效等级的影响未经真 DLL 验证。

## 9. 致命一击的元素效果与对拍比较规则

- **致命一击照样施加冰冷 / 中毒**：伤害结算 `0x6FCFE27B..0x6FCFE2C2` 依次调用眩晕 `0x6FCFCC20`、冰冷 `0x6FCFC780`、
  冻结 `0x6FCFDAC0`、中毒 `0x6FCFCAB0`、燃烧 `0x6FCFC940`，之后才在 `0x6FCFE2CE` 判断血量是否归零。
  因此致命一击也会挂上状态 11 / 2，死亡清理再移除它们并各发一条 `0xA9`；少挂状态还会连带改变后续掉落。
- **未初始化的包字节**：`tools/oracle/lib/s2c-normalizer.ts` 统一归零 8 个有 `D2Game.dll` + `D2Client.dll` 反汇编证明的未写栈残余字节（`0x21` `+0xB`、`0x22` `+2/+0xA`、`0x26` 类型 5 `+8..+9`、`0x27` 对齐与未使用槽、`0x2A` `+3..+6`、`0x50` 五个短构造器尾部、`0x58` `uiType ∈ {0,1,4,6,7}` `+6`、`0x82` NUL 后残余）；`0x16` 尾 9 字节因 `0x6FCAA44B` 分配/复取缓冲块时 `rep stos` 全零填充而确定为 `0x00`，不设掩码、全字节严格比对；其余全部语义字节严格逐字节比对。
- **帧外金币与同步节拍（`#2098` 已纳入零丢包对拍）**：`0x6FCABE10`（金币 `0x19` / stat `0x0E` 的 `0x1D..0x1F`）与 `0x95`/`0x96`/`0x18`/`0x1A..0x1C` 由 `0x6FC4D500 -> 0x6FC4BE20 -> 0x6FCEC030` 发出，现由 `s2cPost` 完整捕获并零丢包逐帧校验。Step 11 的 `0x6FC6BEF2` 在 `0x6FC6B5E4` 落位之前（`pUnit+0x2C == NULL` -> `(0, 0)`）与第 2 帧 `EVENT 3` 之前调用已移植的 `PLAYER_SyncClientLifeManaStaminaGoldAndCoords_6FCEC030_113c(..., bForce=1)`，同时发出进房 `0x95`/`0x1C`/`0x19`/金币 `0x1E` 并用真实状态初始化 `pClient+0x48C` 影子；第 2 帧末执行 `0x6FC4BE20`；每帧 `0x6FC4D53F` 在 `GAME_UpdateGameFrame` 之后检查 `dwClientState == 4`（包含切幕 `5 -> 4` 帧）。

## 10. 近战结算事件方向与怪物吸血来源

- **近战结算后的两个事件**（`0x6FCFEE40..0x6FCFEE66`，命中与未命中都会执行；`ebp` = 攻击方，`[esp+0x8c]` = 防守方，
  单位经 `ebx` 传给 `0x6FC57030`）：先对**攻击方**派发事件 `7`（目标 = 防守方），再对**防守方**派发事件 `3`
  （目标 = 攻击方）。碎冰甲 / 寒冰装甲挂在防守方的事件 `3` 节点（`0x6FC62B40`）由此对攻击者反伤。
- **吸血属性来源**（`0x6FCFD6D7..0x6FCFD6EF`）：玩家与雇佣兵（`D2Common.#11104 != 0`）把 stat 60/62/64 直接写入伤害；
  其余怪物（女武神、石魔等，无论是否带装备）按 `min..max`（61/63/65）掷骰，没有最大值属性时为 0。
- **未初始化包字节补充**：头顶文字 `0x26` 类型 5（`0x6FC9ACB0`）不写 `+8..+9`，比较时置零。
- **闪避 / 躲避启动**：模式 13 的启动处理 `0x6FC987C0` 只清 `dwFlags & 0x40`，不置更新位 `0x01`（否则会在 `0x4C` 旁多发一条
  `0x0D`）；`0x4C` 中的等级字节是技能的有效等级（含 +技能）。
- **怪物群首领继任**（`0x6FC410D0`）：取首领 `pMinionList (+0x34)` 中第一个“单位仍在怪物哈希表里”的 GUID，没有死亡判断；
  真 DLL 内存快照中可见死后两帧的尸体（模式 12）被置为首领（`nAiFlags |= 3`）。早已死亡的尸体不会当选，是因为它们已被
  `0x6FC416A0` 从名单摘除（调用方 `0x6FC373D0`、`0x6FC43730`、`0x6FCC5C80`），而不是继任函数跳过了它们。
  移植在实际对局中摘除尸体的时机是否与真 DLL 一致，尚未验证。

## 11. 单位状态对拍、目标桶与召唤 / 近战的三处结论

- **单位状态对拍**：封包相同不代表内部状态相同。`tools/oracle/import-play-recording.ts` 的 `createUnitStateProbe`
  （通过与 `tools/oracle/kern-replay/replay-113c.ts` 共用的 `tools/oracle/lib/kernel-frame-sampler.ts`）在每帧
  （`F3+`）结束后对真 DLL 轨迹里的全部快照字段逐项严格对拍：`t0` 玩家（全部 22 列：8 项单位字段含 `level` +
  `statIds` 14 项核心属性）、`t1` 怪物（全部 22 列）、`t3` 飞行物（全部 8 列）、`t4` 物品（全部 30 项标量字段 +
  尾部 `[statId, param, value]` 三元组）、`gs`（游戏双字种子）、`st`（玩家与怪物经 `D2Common.#10871`
  `0x6FD88520` `STATLIST_GetStatListFromUnitAndState` 在 `0..182` 范围内的全部激活状态表）、`dot`（`0x6FC9684A` /
  `0x6FC97D12` 帧内 `stat 6` 变化事件）与 `dmg`（`0x6FCFC0B0` 伤害抗性结算后的 `att/def/hp/ret/raw[0..17]`），
  第一处不同记入 `manifest.json` 的 `dllFirstStateDivergence`。全部 143 份录像（13 份手工 + 130 份自动化脚本）
  在全字段状态对拍与逐帧封包对拍下均已实现 0 差异。
- **逐帧比较规则**：一帧内两侧封包拼接后的字节流相同即视为一致（真 DLL 轨迹按单包切分，录像按发送批次切分）。
- **玩家初始属性**：stat `0x45` 在真 DLL 第 2 帧快照里为 100；缺少它时玩家动作模式无法按时结束。
- **C2S 目标解析**：`0x6FD003A0` 按 `(类型, GUID)` 查游戏单位哈希表，传送点（类型 5）也在其中。
- **右手 / 左手技能**：存档里的手部技能在进房同步之前赋值。
- **冻结而死的尸体**（`0x6FC95350`）：死亡时带状态掩码 `0xD4`（冰冻等）的怪物，尸体清 `dwFlags & 0x02`，之后不可被选中。
- **房间停用时的地面物品**：停用房间用 `0x6FC403D0` 把物品存入节点并释放单位，重新激活时 `0x6FC3FB40` 还原。
- **物品触发技能**（`0x6FD114F0`）：最终按 `Skills.txt` 的 `srvdofunc` 走真 DLL 的函数表 `0x6FD274A8[idx]`；只认识
  1 / 20 / 65 三个下标时，其余触发技能会静默失效。
- **玩家目标桶**（`pGame + 0x10F8`，10 个桶）：存档载入玩家的尾段 `0x6FD0D613..0x6FD0D642`（`0x6FC75913..0x6FC75942` 相同）
  先写 `pUnit + 0xD0 = 0x0B`，再调 `0x6FD0FED0` 给玩家占一个 `0..7` 号桶的头节点；召唤物由 `0x6FD0FE40` 挂在主人桶头之后，
  8 / 9 号桶（`+0x1118` / `+0x111C`）由 `0x6FD0FDB0` 维护。怪物搜敌 `0x6FCD1C90` 只遍历这些桶：
  每个玩家桶先看桶头玩家（同一幕、非城镇、距离 `< 0x37`），再看其后的召唤物，距离上限取 MonStats `+0x52 + 难度`（0 时为 `0x23`）。
  没有桶头时搜敌永远找不到玩家，怪物只会原地停顿，直到别的东西（例如骨墙）进入名单。
- **召唤宠物的登记顺序**（`0x6FCC3610`）：函数内部先调 `0x6FCC3090` 登记宠物（同类型超额的旧宠物在这里被杀），
  之后才给新宠物排第一个 AI 事件（当前帧 `+0x19`）。真 DLL 时间轮同一槽里因此是“旧宠物死亡结束”在前、“新宠物 AI”在后；
  顺序反了会让两个单位进入房间更新名单的先后颠倒，同帧 `0x68` / `0x69` 的发送顺序随之颠倒。
- **怪物近战挥击**（`0x6FC97790`）：校验路径目标（`0x6FD007A0`）后，只要目标存在且不是自己，就无条件调用命中 / 格挡掷骰
  `0x6FCFE5A0` 和伤害结算 `0x6FCFDDE0`，不判断目标是否已死。对着刚死的目标挥空同样消耗攻击方 4 次单位种子。
- **快照帧号**：`oracleSnapshot: [N]` 得到的内存快照对应移植桥接层的第 `N + 1` 帧（`pGame + 0xA8` 两侧读数相同时，
  真 DLL 一侧已经执行完该帧的事件）。

### 13 份录像的内核覆盖面

13 份录像（5 个职业、普通难度、第一幕营地到鲜血荒地一带）合计执行到清单 4,810 个函数中的 2,254 个（46.9%）：
D2Common 1,104 / 1,479（74.6%），D2Game 1,150 / 3,331（34.5%）。D2Game 中伤害结算（`SUNITDMG` 57/65）、怪物通用
（`MONSTER` 101/146）、宠物（`PETS` 19/29）覆盖较高；怪物 AI（`AI` 44/211、`MONAI` 15/81）、精英词缀（`MONUMOD` 4/70）、
任务（各 `ACTxQy` 普遍 2%–30%）、物件（`OBJECTS` 19/79、`OBJ` 10/72）、组队 / 交易（`PARTY` 6/44、`PLRTRADE` 2/23）、
存档写出（`PLAYERSAVE` 0/23）基本没有被实战录像触及。执行到不等于对齐：这里只说明哪些函数经过了真 DLL 逐帧对拍。
