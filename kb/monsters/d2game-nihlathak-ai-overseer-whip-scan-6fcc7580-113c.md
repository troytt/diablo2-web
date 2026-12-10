# D2Game.dll `0x6FCC7580` (`MONAI_NihlathakThink`) — `Overseer Whip` Minion Scan Callback `0x6FC35C40` (v1.13c)

## Summary

`526:nihlathakboss` (`MonStats.txt`: `AI = Nihlathak`, `Skill2 = Overseer Whip` (`Skills.txt` id
`295`, `Sk2mode = A2`), `Skill5 = MinionSpawner`, `aip4 = 75`) whips his own Ice Spawn minions.
Its think function `0x6FCC7580` runs the generic unit scan `0x6FCD17B0` with scan index `1` and the
**immediate** callback `0x6FC35C40` — the same callback `AI_Think_Overlord` (`0x6FC37CB0`) uses to
find a whippable `baseId == 0x1C5` (`453:minion1` family) ally. When the scan returns a target in
`pScanCtx + 0x10`, Nihlathak casts `Skill2` on it in `Sk2mode` (monster mode `5` = `A2`,
`S2C 0x4C` with skill `0x0127`).

## Disassembly Proof (`samples/d2/D2Game.dll`)

`0x6FCC7580` (`ecx = pGame -> ebx`, `edx = pUnit -> esi`, `[esp+4] = pAiParam`, `ebp = pMonStatsTxt`,
`edi = &pUnit->pSeed`):

```asm
6fcc77e3: cmp    WORD PTR [ebp+0x172], 0x0     ; MonStatsTxt.wSkill[1] (Skill2) > 0 ?
6fcc77eb: jle    0x6fcc7974
6fcc77f1: ...                                  ; roll = SEED_Step(pUnit) % 100
6fcc781b: movzx  eax, BYTE PTR [ebx+0x6d]      ; pGame->nDifficulty
6fcc781f: movsx  ecx, WORD PTR [ebp+eax*2+0x68]; aip4[diff] (= 75)
6fcc7824: cmp    edx, ecx
6fcc7826: jge    0x6fcc7974                    ; roll >= aip4 -> fall through to Skill4 / walk
6fcc782c: movsx  edx, WORD PTR [ebp+0x172]
6fcc7833: mov    eax, esi
6fcc7835: call   0x6fcd0840                    ; MONAI_MonsterHasSkillIdInMonStats(pUnit, Skill2)
6fcc783a: test   eax, eax
6fcc783c: je     0x6fcc7974
6fcc7842: xor    edi, edi
6fcc7844: push   0x6fc35c40                    ; pfnOverrideCallback (immediate)
6fcc7849: push   esi                           ; pOriginUnit
6fcc784a: mov    eax, 0x1                      ; nScanIndex = 1
6fcc784f: lea    ecx, [esp+0x30]               ; pScanCtx (0x18 bytes)
6fcc7853: mov    edx, ebx                      ; pGame
6fcc7855: mov    DWORD PTR [esp+0x30], edi     ; ctx+0x00 = 0      (max sq-dist for injured slot)
6fcc7859: mov    DWORD PTR [esp+0x34], 0x271   ; ctx+0x04 = 625    (max sq-dist for whip slot)
6fcc7861: mov    DWORD PTR [esp+0x38], 0x32    ; ctx+0x08 = 50     (life % threshold)
6fcc7869: mov    DWORD PTR [esp+0x3c], edi     ; ctx+0x0C = 0      (injured minion out)
6fcc786d: mov    DWORD PTR [esp+0x40], edi     ; ctx+0x10 = 0      (whippable minion out)
6fcc7871: mov    DWORD PTR [esp+0x44], edi     ; ctx+0x14 = 0      (minion count out)
6fcc7875: call   0x6fcd17b0                    ; AITARGET_ScanUnitsByModeTable
6fcc787a: mov    eax, DWORD PTR [esp+0x38]     ; ctx+0x10 (two pushes popped)
6fcc787e: cmp    eax, edi
6fcc7880: je     0x6fcc78a4                    ; no whippable minion -> MinionSpawner / IdleWander
6fcc7882: movsx  edx, WORD PTR [ebp+0x172]     ; Skill2
6fcc7889: push   edi
6fcc788a: push   edi
6fcc788b: push   eax                           ; pTarget = whippable minion
6fcc788c: mov    al, BYTE PTR [ebp+0x181]      ; Sk2mode
6fcc7892: push   edx
6fcc7893: mov    ecx, esi
6fcc7895: call   0x6fd12380                    ; AI_CastSkillWithMode
```

The callback `0x6FC35C40` (`ecx = pGame`, `edx = pOriginUnit`, `[esp+4] = pCandidate`,
`[esp+8] = pScanCtx`, `ret 8`, always returns `0`) accepts a candidate monster only when its base
id is `0x1C5`, it is not dead (`0x6FC2A688`), not hostile to the origin (`0x6FD00A60`) and lacks
state `0x8D`; it then increments `ctx+0x14`, fills `ctx+0x0C` (sq-dist `<= ctx+0x00` and life % `<
ctx+0x08`) and `ctx+0x10` (sq-dist `<= ctx+0x04` and `0x6FC42A80(candidate, 8) == 0`).

`0x6FC35C40` is referenced as an immediate from exactly two think functions: `0x6FC37CB0`
(Overlord / Overseer) and `0x6FCC7580` (Nihlathak).

## Kernel Parity Bug (Fixed In `#2083`)

`AITARGET_ScanUnitsByModeTable113c` resolves a callback VA through a runtime registry
(`registerAiTargetModeCallback113c`) unless the caller passes the TypeScript callback directly;
`dispatchAiTargetCallback` returns `0` for a VA that is not registered. `0x6FC35C40` was only
registered lazily inside `AI_Think_Overlord_6FC37CB0_113c`, so in a game where no Overlord had run
its think yet (every `L124` Halls of Vaught visit) Nihlathak's scan saw zero candidates, never cast
`Overseer Whip` and fell through to `MinionSpawner` / `AI_IdleWander`.

Real-DLL evidence:
- Where the bug was found: an earlier, uncommitted run of the A5Q4 cell on map seed `22222`. At
  frame `2207` the DLL emitted `4c 01 83000000 2701 01 01 a1000000 0000` (unit `0x83` = Nihlathak
  casts skill `0x0127` on monster `0xA1`) and Nihlathak entered mode `5`; the kernel emitted a walk
  (`S2C 0x67`) and stayed in mode `2`, after which unit state differed on 1,468 frames. That
  recording was replaced (its inputs no longer complete the quest on the corrected kernel).
- Committed fixture `a5g3-a5q4-nihlathak-personalize` (map seed `99999`): the DLL trace has seven
  such casts by Nihlathak (unit `0x9B`), the first at frame `3867`
  (`4c 01 9b000000 2701 01 01 af000000 0000`); the kernel matches all of them.

Fix: `MONAI_NihlathakThink_6FCC7580_113c` (`src/d2kern-113c/game/k2-w7b3-113c.ts`) passes
`AI_ScanOverlordMinionTargetsCallback_6FC35C40_113c` as the scan's direct callback.

## Class-Of-Bug Sweep & Hardening (All 29 `0x6FCD17B0` Call Sites, `#2083` & `#2094`)

`D2Game.dll@0x6FD1B588` defines the 14-entry scan mode table `(mode, defaultCb)` used by
`AITARGET_ScanUnitsByModeTable` (`0x6FCD17B0`):

| Index | Mode | `defaultCb` | Kernel implementation |
| ---: | ---: | --- | --- |
| `0`, `1`, `13` | `0` (`0x6FCD0720` adjacent rooms) | `0` (override) | caller-supplied `overrideCb` |
| `2` | `1` (`0x6FCD11A0` room clients) | `0` (override) | `0x6FD11A90` built-in in `dispatchAiTargetCallback` |
| `3` | `0` | `0x6FCD14B0` | built-in `case 3` / `0x6FCD14B0` in `dispatchAiTargetCallback` (`#2094`) |
| `4` | `0` | `0x6FCD0E30` | built-in `case 4` / `0x6FCD0E30` in `dispatchAiTargetCallback` |
| `5` | `2` (`0x6FCD0CE0` non-town w/ players) | `0x6FCD1660` | top-level registration (`5` & `0x6FCD1660`) in `k2-real-s2c-combat-113c.ts` |
| `6` | `0` | `0x6FCD15E0` | top-level registration (`6` & `0x6FCD15E0`) in `k2-w5b3-113c.ts` |
| `7` | `0` | `0x6FCD1580` | top-level registration (`7` & `0x6FCD1580`) in `k2-w5b3-113c.ts` |
| `8` | `0` | `0x6FCD0DF0` | built-in in `dispatchAiTargetCallback` |
| `9` | `3` (`0x6FCD1320` pack members -> `0x6FCD06F0`) | `0x6FCD12B0` | built-in in `MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c` |
| `10` | `3` | `0` (override) | `MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c` |
| `11` | `2` | `0x6FCD1520` | built-in in `dispatchAiTargetCallback` |
| `12` | `0` | `0x6FCD0DB0` | built-in in `dispatchAiTargetCallback` |

Every one of the 29 `call 0x6fcd17b0` sites in `D2Game.dll` is now directly or statically wired
without relying on lazy `installK4QuestReplay113c()` registration (`#2094`):

| Call site | Override / Default VA | Direct / Static Wiring (`#2094`) |
| --- | --- | --- |
| `k2-w7b3-113c.ts` Nihlathak (`0x6FCC7580`) | `0x6FC35C40` | direct `overrideCb` (`#2083`) |
| `k2-w7b1-113c.ts` Overlord (`0x6FC37CB0`) | `0x6FC35C40` | direct `overrideCb` (lazy register removed, `#2094`) |
| `k2-w7b3-113c.ts` Worldstone (`0x6FCC7410`) | `0x6FCC39E0` | direct `overrideCb` (`#2094`) |
| `ai-fallen-113c.ts` Shaman (`0x6FCA91E0`) | `0x6FC9BD50` / mode `9` (`0x6FCD12B0`) | direct `overrideCb` + static `dispatchAiTargetCallback` case (`#2094`) |
| `k2-w5b6-113c.ts` Baal Throne (`0x6FCC84A6`) | mode `3` (`0x6FCD14B0`) | static `case 3` / `0x6FCD14B0` in `dispatchAiTargetCallback` (`#2094`) |
| `k2-w5b6-113c.ts` `scanAdjacentRoomUnitsWithCb` (`0x6FC9BB00`, `0x6FC9BC70`) | caller-supplied | direct `overrideCb`; duplicate manual loop & `pRoom + 0x30` bug removed (`#2094`) |
| `k2-w6b3-113c.ts` `scanUnitsByModeWithCb113c` (`0x6FC35660`, `0x6FCBCA00`, `0x6FC9B9F0`, `0x6FC9BA40`, `0x6FC9BB90`) | caller-supplied | direct `overrideCb`; duplicate manual loop removed (`#2094`) |
| `town-npc-ai-113c.ts` (`0x6FD130F6`) | `0x6FD11A90` | built-in `dispatchAiTargetCallback` case |
| `k2-w3b1`, `k2-w4b1`, `k2-w4b4` (×2), `k2-w4b7`, `k2-w5b1`, `k2-w9b1`, `k2-w12b1`, `k2-w13b1` | various | direct `overrideCb` |

Hardened dispatchers (`#2094`):
- `dispatchAiTargetCallback` (`src/d2kern-113c/game/town-runtime-gap-113c.ts`) throws loudly on any
  unregistered non-zero callback VA instead of returning `0`.
- `MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c` (`src/d2kern-113c/game/k2-w2b5-113c.ts`)
  and `MONAI_ForEachUnitInAdjacentRooms_6FCD0720_113c` /
  `MONAI_ForEachUnitInNonTownAdjacentRoomsWithPlayer_6FCD0CE0_113c` (`k2-w4b7-113c.ts`) throw
  loudly on any unregistered non-zero filter/callback VA while preserving `0` no-op semantics.

## Regression Test

`tests/oracle/k8b/a5g3-kernel-parity-113c.test.ts` replays the real `a5g3-a5q4-nihlathak-personalize`
inputs and requires the kernel to emit every real-DLL `S2C 0x4C` skill-`0x0127` cast by unit class
`526` on the DLL's frame, in a game that contains no Overlord, and verifies live execution throwing
on unregistered non-zero AI callbacks in both `dispatchAiTargetCallback` and
`MONAI_InvokeUnitFindFilterIfUnmatched_6FCD06F0_113c`.
