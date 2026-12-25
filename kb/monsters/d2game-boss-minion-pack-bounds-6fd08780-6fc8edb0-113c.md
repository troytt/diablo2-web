# `D2Game.dll` v1.13c Boss Minion Pack Count Bounds (`0x6FD08780` & `0x6FC8EDB0`)

## Summary

`MONUMOD_InitBossAndMinionPackUMods` (`D2Game.dll:0x6FC448A0`) delegates minion spawning to
`MONUMOD_SpawnBossMinionPack` (`D2Game.dll:0x6FC445A0`) using its explicit `(nMinCount, nMaxCount)`
stack arguments. In `D2Game.dll` v1.13c, **two** callers push explicit `(nMinCount = 3, nMaxCount = 6)`
bounds before calling `0x6FC448A0`:

1. **`ACT3Q2_SpawnGidbinnBossPack` (`0x6FD08780`)** — spawns the Gidbinn ambush boss (`classId = 0x197`,
   `fetish11`) after the 7-tick altar timer expires (`Obj 252` Gidbinn Altar in Act 3 Flayer Jungle `L78`).
2. **`OBJ_OperateFn_SparklyChestOrTrapSpawner` (`0x6FC8EDB0`)** — spawns the ambush unique boss pack
   from trapped/sparkly chests across Acts 1–5.

Omitting `(0, 3, 6)` caused `MONUMOD_SpawnBossMinionPack_6FC445A0_113c` to fall back to reading
`MonStats + 0x22/+0x24` (`nMinGrp`/`nMaxGrp` misaligned fields, which are NOT read by `0x6FC445A0` in
real `D2Game.dll`), spawning 45 minions instead of 3–6 on Gidbinn altar activation.

## Real 1.13c Disassembly Evidence

### 1. `0x6FD08780` (`ACT3Q2_SpawnGidbinnBossPack`)

```asm
6fd0879e: call 0x6fc44950          ; MONUMOD_SpawnMinionOrUniqueMonster(0x197, ...)
6fd087a3: mov  edi, eax
6fd087a5: test edi, edi
6fd087a7: je   0x6fd087d2
6fd087a9: push 0x1
6fd087ab: push edi
6fd087ac: push esi
6fd087ad: call 0x6fc43ca0          ; MONUMOD_RollChampionOrUniqueUMods(pGame, pBoss, 1)
6fd087b2: push 0x6                 ; nMaxCount = 6
6fd087b4: push 0x3                 ; nMinCount = 3
6fd087b6: push ebx                 ; pRoom
6fd087b7: mov  eax, 0x1            ; bUseMinionRange = 1
6fd087bc: xor  ecx, ecx            ; pCoordNode = 0
6fd087be: mov  edx, esi            ; pGame
6fd087c0: call 0x6fc448a0          ; MONUMOD_InitBossAndMinionPackUMods
```

### 2. `0x6FC8EDB0` (`OBJ_OperateFn_SparklyChestOrTrapSpawner`)

```asm
6fc8eedb: call 0x6fc44950          ; MONUMOD_SpawnMinionOrUniqueMonster(nMonId, ...)
6fc8eee0: mov  edi, eax
6fc8eee2: test edi, edi
6fc8eee4: je   0x6fc8ef02
6fc8eee6: push 0x1
6fc8eee8: push edi
6fc8eee9: push esi
6fc8eeea: call 0x6fc43ca0          ; MONUMOD_RollChampionOrUniqueUMods(pGame, pMonster, 1)
6fc8eeef: push 0x6                 ; nMaxCount = 6
6fc8eef1: push 0x3                 ; nMinCount = 3
6fc8eef3: push ebx                 ; pRoom
6fc8eef4: mov  eax, 0x1            ; bUseMinionRange = 1
6fc8eef9: xor  ecx, ecx            ; pCoordNode = 0
6fc8eefb: mov  edx, esi            ; pGame
6fc8eefd: call 0x6fc448a0          ; MONUMOD_InitBossAndMinionPackUMods
```

## Class-of-Bug Sweep (All 8 Callers of `0x6FC448A0` in `D2Game.dll`)

| Caller VA | Parent Function | Purpose | Real DLL `(bSpawnMinions, pCoordNode, nMin, nMax)` | TS Kernel Status |
|---|---|---|---|---|
| `0x6FC44BBB` | `0x6FC44B40` | Champion pack member UMod init | `(0, 0, 0, 0)` (no minions) | Matches (`k2-w4b4-113c.ts:430`) |
| `0x6FC44C5C` | `0x6FC44BF0` | Convert monster to champion/unique | `(1, 0, 0, 0)` (no minions) | Matches (`k2-w4b3-113c.ts:1253`) |
| `0x6FC44CB6` | `0x6FC44C70` | `MONUMOD_SpawnUniquePack` | `(1, pCoordNode, 3, 6)` | Matches (`k2-w12b1-113c.ts:1089`) |
| `0x6FC44F84` | `0x6FC44E70` | Restore inactive unique/SU pack | `(0, 0, 0, 0)` (no minions) | Matches (`k2-w12b1-113c.ts:1164`) |
| `0x6FC453B1` | `0x6FC451F0` | `MONUMOD_SpawnSuperUniqueMonsterPack` | `(1, 0, nMinGrp, nMaxGrp)` from `SuperUniques.bin` | Matches (`k2-w12b1-113c.ts:1336`) |
| `0x6FC679F3` | `0x6FC679B0` | `REGPOP_SpawnUniquePack` | `(1, pCoordNode, 3, 6)` | Matches (`k2-w12b1-113c.ts:1498`) |
| `0x6FC8EEFD` | `0x6FC8EDB0` | Sparkly/trapped chest ambush boss | `(1, 0, 3, 6)` | **Fixed** (`k2-w12b1-113c.ts:2298`) |
| `0x6FD087C0` | `0x6FD08780` | A3Q2 Gidbinn ambush boss (`0x197`) | `(1, 0, 3, 6)` | **Fixed** (`k2-w12b1-113c.ts:4222`) |
