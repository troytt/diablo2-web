# D2Game.dll Monster Pack Leader Death Flags (`0x6FC9539C` & `0x6FC41460`): Boss Transfer vs Pack Dissolution (v1.13c)

## Summary

When a monster that owns a pack dies (`MONSTER_SetDeathPathAndAnim`, `0x6FC95350`) or is removed (`AIGENERAL_OnOwnerDeathOrRemove`, `0x6FC41460`), `D2Game.dll` inspects `pAiGeneral->wFlags` (`+0x08`) bits `0x01` (`SetBoss`) and `0x02` (`BossXfer`) initialized from `MonStats.txt` (`+0x0C` bits `0x10` and `0x20` via `AIGENERAL_InitBossGroup`, `0x6FC40D90`):

- **`(wFlags & 0x01) == 0`**: Not a pack leader — no pack reassignment or dissolution.
- **`(wFlags & 0x03) == 0x03`** (`SetBoss=1, BossXfer=1`, e.g. regular `fallen1..5` packs): calls `AIGENERAL_ReassignPackOnBossDeath` (`0x6FC410D0`), promoting the first still-existing minion in `pMinionList (+0x34)` to new pack boss (`wFlags |= 3`, `dwLeaderId = newBossGuid`).
- **`(wFlags & 0x03) == 0x01`** (`SetBoss=1, BossXfer=0`, e.g. `fallenshaman1..5`, Fetish Shamans, Unravelers, Unique/SuperUnique bosses): calls `AIGENERAL_DissolveMinionPackLeaderRefs` (`0x6FC41040`), clearing every minion's `dwLeaderId` to `0xFFFFFFFF` — **NO minion is promoted to pack boss**.

## Disassembly Proof (`samples/d2/D2Game.dll`)

### `MONSTER_SetDeathPathAndAnim` (`0x6FC95389..0x6FC953B8`)
```asm
6fc95389: cmp    DWORD PTR [esi], 0x1       ; UNIT_MONSTER
6fc9538c: jne    0x6fc9539a
6fc9538e: mov    eax, DWORD PTR [esi+0x14]  ; pMonsterData
6fc95391: test   eax, eax
6fc95393: je     0x6fc9539a
6fc95395: mov    eax, DWORD PTR [eax+0x28]  ; pAiGeneral
6fc95398: eb 02  jmp 0x6fc9539c
6fc9539a: xor    eax, eax
6fc9539c: mov    cx, WORD PTR [eax+0x8]     ; pAiGeneral->wFlags
6fc953a0: test   cl, 0x1                    ; SetBoss?
6fc953a3: je     0x6fc953b8
6fc953a5: test   cl, 0x2                    ; BossXfer?
6fc953a8: je     0x6fc953b3                 ; if clear -> dissolve!
6fc953aa: mov    ecx, esi
6fc953ac: call   0x6fc410d0                 ; AIGENERAL_ReassignPackOnBossDeath
6fc953b1: jmp    0x6fc953b8
6fc953b3: call   0x6fc41040                 ; AIGENERAL_DissolveMinionPackLeaderRefs
```

### `AIGENERAL_OnOwnerDeathOrRemove` (`0x6FC41460..0x6FC4148F`)
Identical dispatch (`0x6FC41477..0x6FC4148F`): tests `wFlags & 0x01`, branches on `wFlags & 0x02` to `jmp 0x6FC410D0` vs `jmp 0x6FC41040`.

## Observable Symptom When Violated

When Fallen Shaman (`hcIdx=58`, `SetBoss=1, BossXfer=0`) died in `g1-a1q1-den-of-evil`, wrongly promoting surviving Fallen minion `#80` to pack leader caused `AiFallen` (`0x6FCA3130`) at `0x6FCA3365` (`AIGENERAL_GetPackLeaderUnit == pMonster`) to consume an extra `aip1` war-cry RNG roll on Frame `2821`, shifting its subsequent `dist > aip2` roll from `56 >= 30` (`AI_Stall(10)` -> `S2C 0x6D NPCStop`) to `16 < 30` (`AI_IdleWander(3)` -> `S2C 0x67 NPCMove`).

## Class-of-Bug Sweep

Fixed both missing-flag paths in `src/d2kern-113c/game/k2-real-s2c-combat-113c.ts`:
1. `promotePackLeaderOnDeath113c`: now checks `wFlags & 0x01` and `wFlags & 0x02`, calling `AIGENERAL_DissolveMinionPackLeaderRefs_6FC41040_113c` and clearing `minionIdsByLeaderId` / minion `dwLeaderId = 0xFFFFFFFF` whenever `(wFlags & 0x03) === 0x01`.
2. Non-`dllAbi` branch of `MONSTER_SetDeathPathAndAnim113c`: added the `(wFlags & 0x03) === 0x01` `AIGENERAL_DissolveMinionPackLeaderRefs_6FC41040_113c` branch to match the `dllAbi` branch and `D2Game.dll@0x6FC9539C..0x6FC953B8`.
