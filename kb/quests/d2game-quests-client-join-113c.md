# D2Game 1.13c 任务控制初始化与玩家入局同步 (`0x6FC548A0` / `0x6FC55090` / `0x6FC54440`)

Ground truth: `D2Game.dll` 1.13c (image base `0x6FC20000`, `.text` `0x6FC21000..0x6FD179B4`,
`.data` VMA `0x6FD1F000` = file offset `0xFF000`), disassembled with `objdump -d -M intel`.

## 1. 静态任务描述表 (`.data`)

| VA | 内容 |
|---|---|
| `0x6FD2DBE8` | `u8 bRestoreCompletedQuests = 1` (`0x6FC550E7 mov al, ds:0x6fd2dbe8`) |
| `0x6FD2DBF0` | `37 × 0x18` 常规任务描述: `+0x00 pfnInit`, `+0x04 u8 bAct`, `+0x0C u8 bSkipRestore`, `+0x10 dwQuestId`, `+0x14 nQuestStateId` |
| `0x6FD2DF68` | `nQuests = 37` |
| `0x6FD2DF6C` | `4 × 8` 序章任务描述: `+0x00 pfnInit`, `+0x04 u8 bAct` |
| `0x6FD2DF8C` | `nIntroQuests = 4` |

`0x6FD2DBE8..0x6FD2DF8F` (`0x3A8` 字节) 原样取自 DLL 文件偏移 `0x10DBE8`。41 个 `pfnInit`
(`0x6FC82D90` … `0x6FC7A7C0`) 均由 `QUESTS_AllocAndInitGameQuests_6FC548A0_113c` 分派。

## 2. `QUESTS_AllocAndInitGameQuests` (`0x6FC548A0`, 已移植)

由 `GAME_CreateNewGame` 在 `NPCS_InitGameNpcControl (0x6FCAFBE0)` 之后调用 (`k2-w8b1` 中的
`0x6FC4xxxx` 路径)。为每条描述分配 `0xF8` 字节任务节点 (`+0xF4` 单链)，
调用 `pfnInit` 填写节点回调表 (`+0xA0 + cb*4`，其中 `+0xD4` = cb `0x0D`、`+0xD8` = cb `0x0E`、
`+0xEC` = NPC 提示检查、`+0xF0` = 序列过滤)。之后分配 `0x24` 字节 `pQuestControl`
(`+0x00` 节点链头、`+0x08 bInit = 0`、`+0x0C` 全局任务标志、`+0x18` 种子)，写入 `pGame+0x10F4`。

## 3. `QUESTS_MarkQuestInactive` (`0x6FC54440`, `eax = pGame`, `ecx = nQuestId`)

```
6fc54440  call 0x6fc53f30          ; QUESTS_GetQuestData(pGame, nQuestId)
          test eax,eax / je -> assert Quests.cpp line 0x5F3
          mov [eax+9],0 ; mov [eax+0xa],0 ; mov [eax+0xb],0
          ret
```

## 4. `QUESTS_OnClientJoinGame` (`0x6FC55090`, stdcall `(pGame, pPlayer, bSkipRestore)`, `ret 0xC`)

调用者 (证据):

| 调用点 | 所在函数 | `bSkipRestore` |
|---|---|---|
| `0x6FC76238` | `0x6FC761A0` (读档入局，`pGame->bGameType (+0x6A)` ∈ {1,2}) | `0` |
| `0x6FC7640E` | `0x6FC763C0` (读档入局，其它游戏类型且 `ds:0x6FD31C3C == 0`) | `0` |
| `0x6FC759F4` | `0x6FC75840` (无存档数据入局) | `1` |
| `0x6FD0D6F4` | `0x6FD0D540` | `1` |

`0x6FC76430` 按存档指针在三者之间分派 (`0x6FC7645A` / `0x6FC76475` `test eax,eax`)。

控制流:

1. `edi = pGame->pQuestControl (+0x10F4)`；若 `edi->bInit (+0x08) != 0` → 第 6 步 (后续玩家)。
2. `ebp = PlayerData(pPlayer)->pQuestFlags[pGame->nDifficulty (+0x6D)] (+0x10 + diff*4)`；
   清零 5 个 dword 局部区 `[esp+0x10..0x20]`；**`edi->bInit = 1` (`0x6FC550DA`)**。
   若 `bSkipRestore != 0` → 第 4 步。
3. 若 `ds:0x6FD2DBE8 != 0`：对每条常规描述 `i`：`bAct >= 5` → assert `0x637`；`bSkipRestore`
   字节 (`+0x0C`) 非零则跳过；若 `QUESTRECORD_GetQuestState(ebp, nState, 0)` 或 `(…, 15)` 置位
   (`D2Common 0x6FD7D0F0`)，则 `QUESTS_MarkQuestInactive(pGame, dwQuestId)`、
   `count[bAct]++` (写入同一局部区 `[esp+0x10 + bAct*4]`)、
   `QUESTRECORD_SetQuestState(pQuestControl->pGlobalFlags (+0x0C), nState, 15)` (`0x6FD7D0B0`)。
   然后遍历节点链：`+0xD4` 非空时 `IsBadCodePtr` (`ds:0x6FD18D14`) 失败 → assert `0x640`；
   否则以 `ecx = pQuest, edx = &args` 调用，`args = { +0 pGame, +4 0x0D, +8 count[2], +0x0C pPlayer, +0x10 count[4] }`。
4. 依次查找 `dwQuestId` = `1, 8, 0x12, 0x16, 0x1F` 的节点 (`0x6FC551C3..0x6FC55305`)，
   `IsBadCodePtr(pQuest->+0xF0)` 失败 → assert `0x64D / 0x650 / 0x653 / 0x656 / 0x65A`；
   以 `ecx = pQuest` 调用 `+0xF0`。
5. (`0x6FC5532D`) 组装 `38` 字节 S2C `0x5E`：`[0] = 0x5E`，`[1 + i]` = 第 `i` 条常规描述对应节点的
   `+0x09` 字节 (`dwQuestId < 0` → assert `0x77`；找不到节点 → assert `0x67C`)；
   发送给 `pPlayer` 的客户端 (`PlayerData+0x9C`，`pPlayer` 非玩家时为 `NULL`) (`0x6FCAA3E0`)；
   然后 `0x6FC54C00` (S2C `0x28`，103 字节玩家任务日志)、`0x6FC55030` (S2C `0x29`，97 字节全局任务状态)；
   若 `dwQuestId == 1` 的节点 `+0x09 != 0` 且 `+0x0C >= 4`，再发送 2 字节 `[0x89, 0x00]`。
6. 后续玩家 (`0x6FC55395`)：遍历节点链，`+0xD8` (cb `0x0E`) 同第 3 步的检查 (assert `0x666`)，
   `args = { pGame, 0x0E, <局部区未清零>, pPlayer, <未清零> }`，然后跳到第 5 步 (不调用 `+0xF0`)。

### 回调覆盖 (全部为已移植函数)

- `+0xD4` (cb `0x0D`，30 个): `0x6FC820E0`, `0x6FC81E30`, `0x6FC81A80`, `0x6FC81540`, `0x6FC80E00`,
  `0x6FC808B0`, `0x6FCE44E0`, `0x6FCE41D0`, `0x6FCE3A80`, `0x6FCE72C0`, `0x6FCE3320`, `0x6FCE2DC0`,
  `0x6FCE2900`, `0x6FD05450`, `0x6FD050C0`, `0x6FD049E0`, `0x6FD06000`, `0x6FD03B40`, `0x6FD03850`,
  `0x6FD03120`, `0x6FD03050`, `0x6FCD9320`, `0x6FCD8F20`, `0x6FCD9830`, `0x6FC79450`, `0x6FC781A0`,
  `0x6FC77E80`, `0x6FC7AE20`, `0x6FC77540`, `0x6FC78930`。
- `+0xD8` (cb `0x0E`，12 个): `0x6FC81C00`, `0x6FC818D0`, `0x6FCE39B0`, `0x6FCE29C0`, `0x6FD06F60`,
  `0x6FD041A0`, `0x6FD06A60`, `0x6FCD8FE0`, `0x6FCD8CC0`, `0x6FC78240`, `0x6FC77DD0`, `0x6FC76EB0`。
- `+0xF0` 递归序列过滤链 (经 `dispatchQuestSeqFilterF0_113c` 及各幕局部调度器递归分派，覆盖全 5 幕全部 27 个端口 VA，未知非零 VA 显式抛错):
  - **Act 1**: `Q1 (1, 0x6FC806E0)` → `Q2 (2, 0x6FC84E10)` → `Q4 (4, 0x6FC846D0)` → `Q3 (3, 0x6FC84AA0)` → `Q6 (6, 0x6FC85410)` (在 `pQuestCtrl+0x10` 挂入 20-tick `0x6FC83D20` 定时器，`+0x0C` 保持 `0`)；另 `Q5 (5, 0x6FC801B0)` → `Q3 (3)`。
  - **Act 2**: `Q8 (8, 0x6FCE24A0)` → `Q13 (13, 0x6FCE6390)` (`Q13.+0x0C = 1`，链至 `Q10`) → `Q10 (10, 0x6FCE21E0)` → `Q11 (11, 0x6FCE69D0)` (`Q11.+0x0C = 1`，经 `0x6FCE1FF0` 回链至 `Q13`)。
  - **Act 3**: `Q18 (18, 0x6FD02B70)` → `Q16 (16, 0x6FD02E80)` / `Q17 (17, 0x6FD02D40)` → `Q15 (15, 0x6FD02F00)` → `Q19 (19, 0x6FD02A40)` → `Q20 (20, 0x6FD07050)` (`Q20.+0x0C = 1`, `+0xA8 = 0x6FD06910`)。
  - **Act 4**: `Q22 (22, 0x6FCD8A70)` → `Q24 (24, 0x6FCDA270)` → `Q23 (23, 0x6FCDA4F0)` (`Q23.+0x0C = 1`)。
  - **Act 5**: `Q31 (31, 0x6FC76D10)` → `Q32 (32, 0x6FC76BD0)` → `Q33 (33, 0x6FC76B10)` → `Q34 (34, 0x6FC7AFB0)` → `Q35 (35, 0x6FC767A0)` → `Q36 (36, 0x6FC79930)` (`pExt+0x90 = 1`, `Q36.+0x0C = 2`, `+0x14 = 0`, `+0x0B = 1`)。

在 `IsBadCodePtr` 处，TS 移植把「不在 `D2Game.dll` `.text` 内」视为坏指针并按原 assert 行号抛错；
`.text` 内但没有移植分派的地址显式抛错 (不静默跳过)。

- **TS implementation**: `src/d2kern-113c/game/quests-join-113c.ts`
  (`QUESTS_MarkQuestInactive_6FC54440_113c`, `QUESTS_OnClientJoinGame_6FC55090_113c`,
  `hydrateD2GameQuestDescriptorData113c`)。`D2gsKernelBridge113c` 在全新世界中调用
  `QUESTS_AllocAndInitGameQuests_6FC548A0_113c`，在玩家数据创建时调用 `PLAYER_InitPlayerUnitSubsystems`
  (`0x6FC58620`) 的子步骤 `0x6FC576F0` (分配 `PlayerData+0x60..0x68` NPC 介绍位缓冲，节点回调会读取)，
  并在客户端入局时 (`0x59`/`0x75` 之后、`0x03 LoadAct` 之前) 调用 `0x6FC55090` (`bSkipRestore = 0`)。
- `0x6FC55090` / `0x6FC54440` 不在 K0 房间帧/封包调用图闭包内 (`tools/oracle/callgraph/manifest-113c.json`
  中不存在)，因此 `instrument-va-trace.py` 不为它们插桩 `hitD2GameVa113c`；纳入闭包登记属于后续阶段。
- 验证: `tests/oracle/k5/quests-join-kernel.test.ts` 将入局 `0x5E`/`0x28`/`0x29` 与抓包
  `tests/fixtures/netproto/01-bncs-mcp-lobby.d2cap` (新角色) 及 `11-d2gs-waypoint-teleport.d2cap`
  (已完成任务的角色，走恢复路径) 逐字节比对。

## 5. 入局时 `pPlayer->pDynamicPath->pRoom == NULL` 时序约束 (`0x6FD0D3DC` / `0x6FC6BCC0` / `0x6FC6B500`)

实测 Nightmare/Hell Act 5 存档 (`k9-nm-a5-guests.d2s`, `act=4` Harrogath, `A5Q1..A5Q5=0x0001`,
`A5Q6=0x0000`) 触发全 5 幕任务入局时序核查。反汇编确认 `D2Game.dll` 全部三条入局路径
(`0x6FC4E3B7` / `0x6FC6C01A` / `0x6FC6C125`) 均严格满足以下先后顺序：

1. `CLIENTS_JoinPlayerToGame` (`0x6FC6BCC0`) 调用 `0x6FC76430` → `0x6FC761A0` → `PLAYERSAVE_ReadPlayerSaveData` (`0x6FD0DB50`) → `0x6FD0D250`：
   - `0x6FD0D3DC` 调用 `SUNIT_AllocUnit(0, charClass, 0, 0, pGame, pRoom = 0, 0, 0, 0)` (`0x6FD01D90`)：
     新入局玩家 `pPlayer` 此时**尚未放入任何房间** (`UNITS_GetRoom(pPlayer) == 0`)。
2. `0x6FC76238` / `0x6FC7640E` 调用 `QUESTS_OnClientJoinGame` (`0x6FC55090`)，期间入局玩家的 `pDynamicPath->pRoom` 仍为 `0`：
   - 当 `A5Q1..A5Q5` 全部完成且 `A5Q6` 未完成时，`+0xF0` 链沿 `0x6FC76D10` → `0x6FC76BD0` → `0x6FC76B10` → `0x6FC7AFB0` → `0x6FC767A0` → `0x6FC79930` (`ACT5Q6_PromoteQuest24ToState1AndSync`) 将 `pQ24->bLastState` 设为 `2`、再经 `0x6FCFFCC0` 调用 `0x6FC78D40` (`0x6FC554F0` S2C `0x5D`) 与 `0x6FC77320` (`ACT5Q6_SyncBaalQuestStateCallback`)。
   - `0x6FC554F0` (`0x6FC55537..0x6FC5553E`) 与 `0x6FC77320` (`0x6FC77354..0x6FC7735B`) 均先查 `UNITS_GetRoom(pPlayer)`，对 `pRoom == 0` 直接返回：因此**不会**在入局 `0x28` 中误写 `word 40 |= 0x0004`，也**不会**在全 5 幕任务入局回调 (`ACT3Q1/Q2/Q4`, `ACT5Q4/Q6`) 中发送伪造 `0x5D`。
3. 直至 `0x6FC6BCC0` 返回之后，调用者才执行 `0x6FC6B500` (`0x6FC4E43E` / `0x6FC6C035` / `0x6FC6C140`) 将玩家放置到城镇房间并发送 `0x03 LoadAct` / `0x07` / `0x15`。

`D2gsKernelBridge113c.enterGameAndSyncWorld()` 在调用 `QUESTS_OnClientJoinGame_6FC55090_113c` 期间临时清零新入局玩家的 `pDynamicPath->pRoom` 并在 `finally` 中恢复，使全部 5 幕任务入局回调与原版 `D2Game.dll` 时序完全一致。
