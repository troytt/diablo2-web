# Diablo II v1.13c `D2Game.dll` `MONSTER_AssignAuraEnchantedSkill` (`0x6FC44CD0`) & Stack-Local Scratch Discipline

## 1. Authoritative Binary Disassembly (`D2Game.dll` v1.13c, Image Base `0x6FC20000`)

`MONUMOD_InitBossAndMinionPackUMods` (`0x6FC448A0`) dispatches `MonUMod #30` (`aura` / Aura Enchanted) via `fpInit[30]` (`0x6FD2E550 + 30 * 4`) to `0x6FC44CD0` (`__fastcall (D2UnitStrc* pMonster, int nUModId, BOOL bBoss)`):

```asm
; D2Game.dll:0x6FC44CD0..0x6FC44DA0
6fc44cd0: sub  esp, 0x8                   ; allocate 8-byte stack-local D2SeedStrc
6fc44cd3: push esi
6fc44cd4: mov  esi, ecx                   ; esi = pMonster
6fc44cd6: test esi, esi
6fc44cd8: je   0x6fc44e66
6fc44cde: cmp  dword ptr [esi], 0x1       ; must be UNIT_MONSTER (1)
6fc44ce3: jne  0x6fc44e66
6fc44ce9: mov  eax, dword ptr [esp+0x10]  ; bBoss != 0 gate (boss only)
6fc44ced: test eax, eax
6fc44cef: je   0x6fc44e66
6fc44cf5: push ebp
6fc44cf6: push 0x0
6fc44cf8: push 0xc                        ; STAT_LEVEL (12)
6fc44cfa: push esi
6fc44cfb: call 0x6fc2a42a                 ; D2Common.#10519 STATLIST_GetUnitStat
...
6fc44d0b..6fc44d63:                       ; count eligible rows in 0x6FD2E4A0 where minLvl <= mlvl (clamped >= 1) into edi
...
6fc44d64..6fc44d78:                       ; bx = pMonsterData->wNameSeed (+0x14) or 0x1506 fallback
6fc44d7c: lea  ecx, [esp+0x10]            ; &stackSeed (8-byte local on C stack)
6fc44d80: call 0x6fc2a616                 ; D2Common.#10912 SEED_InitSeed(&stackSeed)
6fc44d85: movzx edx, bx
6fc44d88: lea  ecx, [esp+0x10]
6fc44d8c: call 0x6fc2a628                 ; D2Common.#10916 SEED_InitLowSeed(&stackSeed, bx)
6fc44d91: mov  eax, edi                   ; limit = eligible aura count
6fc44d93: lea  ecx, [esp+0x10]
6fc44d97: call 0x6fc21180                 ; SEED_RollLimitedRandomNumber(&stackSeed, edi)
```

### Verified `.data` Aura Table (`0x6FD2E4A0..0x6FD2E53F`, 8 Entries × 20 Bytes)

| Index | VA | `nMinLvl` (`+0x00`) | `nAdd` (`+0x04`) | `nMul` (`+0x08`) | `nDiv` (`+0x0C`) | `nSkillId` (`+0x10`) | Skill Name |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 0 | `0x6FD2E4A0` | `0` | `0` | `1` | `6` | `98` | Might |
| 1 | `0x6FD2E4B4` | `0` | `0` | `1` | `6` | `102` | Holy Fire |
| 2 | `0x6FD2E4C8` | `0` | `0` | `1` | `5` | `108` | Blessed Aim |
| 3 | `0x6FD2E4DC` | `0` | `0` | `1` | `7` | `114` | Holy Freeze |
| 4 | `0x6FD2E4F0` | `0` | `0` | `1` | `8` | `123` | Conviction |
| 5 | `0x6FD2E504` | `0` | `0` | `1` | `8` | `122` | Fanaticism |
| 6 | `0x6FD2E518` | `20` | `0` | `1` | `8` | `118` | Holy Shock |
| 7 | `0x6FD2E52C` | `999` | `0` | `0` | `1` | `103` | Thorns (unreachable cap) |

- Special overrides (`0x6FC44D9C..0x6FC44E0F`):
  - SuperUnique `wUniqueNo == 0x25` (`+0x26` in `D2MonsterDataStrc`): forces index `5` (Fanaticism).
  - Uber Mephisto (`dwClassId == 0x2C0`): forces skill `0x7B` (Conviction) at level `20` (`0x14`).
- Otherwise (`0x6FC44E12..0x6FC44E6A`): computes `nLvl = clamp(((nAdd + mlvl) * nMul) / nDiv, 1, 99)`, adds the skill via `0x6FCBF9A0`, and assigns/syncs the right-hand aura via `0x6FCC2100`.

## 2. Kernel Defect & Class-of-Bug Sweep (`#2063`)

- **Root Cause**: `MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c` (`src/d2kern-113c/game/k2-w10b1-113c.ts`) previously emulated the stack-local `D2SeedStrc` using a hardcoded low virtual address `pTempSeed = 0x004000f0` and attempted to save/restore its prior contents via `m.u32(0x004000f0)` *before* writing anything to that address.
- In K4/K6 snapshot harnesses, callers had masked the bug with manual `m.fill(0x004000f0, 8, 0)` pre-fills (`k4-quest-replay-113c.ts:1312`, `k6-p*` vector tests). In live full-DRLG gameplay (Act 1 G4 `g4-hole-l1-l2` and `g4-a1q4-forgotten-tower`), spawning an Aura Enchanted unique boss in an un-prefilled `SparseMemory113c` immediately threw `Error: SparseMemory113c: read of unloaded byte 0x4000f0`.
- **Full Sweep Across `src/d2kern-113c/`**:
  - Audited every hardcoded non-DLL scratch address across all `src/d2kern-113c/**/*.ts` modules for read-before-write or non-re-entrant low-memory (`0x004000xx`) scratch usage.
  - `MONSTER_AssignAuraEnchantedSkill_6FC44CD0_113c` (`0x6FC44CD0`) was the sole read-before-write unloaded-page site.
  - Its 3 sibling hardcoded `0x004000xx` scratch slots in the same module (`SKILLS_SrvDo_Telekinesis_6FC631C0_113c`: `pDmg = 0x00400100`, `pOutErr = 0x004000f8`, `pOutFlag = 0x004000fc`) were migrated to `withW10B1Stack(...)` (`w10B1StackPtr`, zero-initialized and re-entrant) alongside `0x6FC44CD0`.
