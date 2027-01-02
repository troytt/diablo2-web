# `D2Game:0x6FCFAC10` (`SUNITDMG_GetPvpOrPetDamageMultiplier`) — PvP, Pet, Hireling & Boss Multipliers (1.13c)

## Summary

In official Diablo II: Lord of Destruction v1.13c (`~/d2-data/D2Game.dll`, ImageBase `0x6FC20000`; `~/d2-data/D2Common.dll`, ImageBase `0x6FD50000`; `~/d2-data/Fog.dll`, ImageBase `0x6FF50000`), `SUNITDMG_GetPvpOrPetDamageMultiplier` (`D2Game:0x6FCFAC10`, 226 bytes) has a **single** caller in `D2Game.dll`: `SUNITDMG_ApplyResistancesAndAbsorb` (`D2Game:0x6FCFC0B0`, call site `0x6FCFC17F`, zero immediate-address references).

It returns a percentage multiplier (`100` = `1x`) applied in place to the 9 `scalePvP != 0` channels of `D2Game:0x6FD22AB0` with `cur > 0` (`+0x08`, `+0x10`, `+0x1C`, `+0x24`, `+0x20`, `+0x28`, `+0x38`, `+0x3C`, `+0x40`) **before** defender item event `0x0B` and per-channel resistance division (`0x6FCFBD00`), using divide-first `trunc(val / 100) * mult` when `cur > 0x100000`. Non-`scalePvP` rows (`+0x2C` `dwPoisLen`, `+0x30` `dwColdLen`, `+0x34` `dwFrzLen`) and burn fields (`+0x14` `dwBurnDamage`, `+0x18` `dwBurnLen`) are never scaled.

Crucially, the `400%` (non-hireling pet) and `200%` (hireling) multipliers on incoming monster attacks test **`MonStats.primeevil`** (`+0x0C` bit 7 = `0x80`, `D2Common.#10278` `0x6FD6A720`), **not** **`MonStats.boss`** (`+0x0C` bit 6 = `0x40`, `D2Common.#10064` `0x6FD6A550`). Only the outgoing hireling-vs-boss penalty tests `MonStats.boss` (`0x40`).

## Exact Branch Rules (`D2Game:0x6FCFAC10`, `eax = pCombat`, `ret 0`)

Stack context constructed by `SUNITDMG_ApplyResistancesAndAbsorb` (`0x6FCFC0B0`):
- `pCombat+0x00`: `pGame`
- `pCombat+0x04`: `pDifficultyLevels` (`D2Common.#10237`)
- `pCombat+0x08`: `pAttacker`
- `pCombat+0x0C`: `pDefender`

Evaluated in strict short-circuit order:

1. `pAttacker == NULL || pDefender == NULL || pAttacker == pDefender` -> `100` (`0x64`).
2. `pDefender->dwUnitType == 0` (`UNIT_PLAYER`):
   - `17` (`0x11`) if `pAttacker->dwUnitType == 0`, `D2Common.#11104(pAttacker) != 0`, or `(pAttacker->dwFlags (+0xC4) >>> 31) != 0` (the original binary repeats the `#11104(pAttacker)` call before returning `100`).
   - Otherwise `100` (normal monsters, bosses, and prime evils with bit 31 clear deal `100%` to players).
3. `D2Common.#11104(pDefender) != 0 && D2Common.#11104(pAttacker) != 0` -> `25` (`0x19`), checked before hireling-vs-boss and regardless of `dwFlags` bit 31.
4. `D2Common.#11104(pAttacker) != 0 && D2Common.#10064(NULL, pDefender) != 0` (hireling attacking any `MonStats.boss` unit):
   - If `pCombat->pDifficultyLevels (+0x04) == NULL` -> `100`.
   - Else -> `*(uint32_t*)(pDifficultyLevels + 0x38)` (`HireableBossDamagePercent`: Normal `50`, Nightmare `35`, Hell `25`).
5. `D2Common.#10278(pAttacker) != 0` (`MonStats.primeevil` attacker):
   - If `pDefender == NULL || (pDefender->dwFlags (+0xC4) >>> 31) == 0` -> `100`.
   - Else -> `D2Common.#11104(pDefender) != 0 ? 200 : 400` (`neg eax; sbb eax, eax; and eax, 0xffffff38; add eax, 0x190`).
6. Default -> `100` (`0x64`).

Zero / empty / boundary behavior:
- `D2Common.#10064`, `#10278`, and `#11104` all return `0` for `NULL`, `dwUnitType != 1` (players, objects, etc.), and (for `#10064` / `#10278`) negative or `>= nMonStatsCount` class IDs.
- Defenders with `dwFlags (+0xC4)` bit 31 clear take `100%` even from `primeevil` attackers (for both non-hireling summons and hirelings).
- `SUNITDMG_ApplyDamage` (`0x6FCFE0C0`) executes hostility (`0x6FD00A60`), room/town, `MonStats.killable` (`0x0F`), and `SUNIT_IsDeadOrDying` (`0x6FCFFA90`) guards before invoking `0x6FCFC0B0` (when `bApplyResists != 0`). Early-rejected hits and `bApplyResists == 0` calls do not scale or mutate `pDamage` channels.

## Verbatim Disassembly (`objdump -d -M intel --no-show-raw-insn`)

### 1. `D2Game.dll:0x6FCFAC10..0x6FCFACF2` (`SUNITDMG_GetPvpOrPetDamageMultiplier`)

```asm
6fcfac10:	push   esi
6fcfac11:	mov    esi,eax
6fcfac13:	mov    ecx,DWORD PTR [esi+0x8]
6fcfac16:	test   ecx,ecx
6fcfac18:	je     0x6fcfaceb
6fcfac1e:	mov    eax,DWORD PTR [esi+0xc]
6fcfac21:	test   eax,eax
6fcfac23:	je     0x6fcfaceb
6fcfac29:	cmp    ecx,eax
6fcfac2b:	je     0x6fcfaceb
6fcfac31:	cmp    DWORD PTR [eax],0x0
6fcfac34:	jne    0x6fcfac6e
6fcfac36:	cmp    DWORD PTR [ecx],0x0
6fcfac39:	je     0x6fcfac67
6fcfac3b:	push   ecx
6fcfac3c:	call   0x6fc2a7f6
6fcfac41:	test   eax,eax
6fcfac43:	jne    0x6fcfac67
6fcfac45:	mov    esi,DWORD PTR [esi+0x8]
6fcfac48:	test   esi,esi
6fcfac4a:	je     0x6fcfac59
6fcfac4c:	mov    eax,DWORD PTR [esi+0xc4]
6fcfac52:	shr    eax,0x1f
6fcfac55:	test   eax,eax
6fcfac57:	jne    0x6fcfac67
6fcfac59:	push   esi
6fcfac5a:	call   0x6fc2a7f6
6fcfac5f:	test   eax,eax
6fcfac61:	je     0x6fcfaceb
6fcfac67:	mov    eax,0x11
6fcfac6c:	pop    esi
6fcfac6d:	ret
6fcfac6e:	push   eax
6fcfac6f:	call   0x6fc2a7f6
6fcfac74:	test   eax,eax
6fcfac76:	je     0x6fcfac8c
6fcfac78:	mov    eax,DWORD PTR [esi+0x8]
6fcfac7b:	push   eax
6fcfac7c:	call   0x6fc2a7f6
6fcfac81:	test   eax,eax
6fcfac83:	je     0x6fcfac8c
6fcfac85:	mov    eax,0x19
6fcfac8a:	pop    esi
6fcfac8b:	ret
6fcfac8c:	mov    ecx,DWORD PTR [esi+0x8]
6fcfac8f:	push   ecx
6fcfac90:	call   0x6fc2a7f6
6fcfac95:	test   eax,eax
6fcfac97:	je     0x6fcfacb4
6fcfac99:	mov    edx,DWORD PTR [esi+0xc]
6fcfac9c:	push   edx
6fcfac9d:	push   0x0
6fcfac9f:	call   0x6fc2a580
6fcfaca4:	test   eax,eax
6fcfaca6:	je     0x6fcfacb4
6fcfaca8:	mov    esi,DWORD PTR [esi+0x4]
6fcfacab:	test   esi,esi
6fcfacad:	je     0x6fcfaceb
6fcfacaf:	mov    eax,DWORD PTR [esi+0x38]
6fcfacb2:	pop    esi
6fcfacb3:	ret
6fcfacb4:	mov    eax,DWORD PTR [esi+0x8]
6fcfacb7:	push   eax
6fcfacb8:	call   0x6fc2a7ea
6fcfacbd:	test   eax,eax
6fcfacbf:	je     0x6fcfaceb
6fcfacc1:	mov    esi,DWORD PTR [esi+0xc]
6fcfacc4:	test   esi,esi
6fcfacc6:	je     0x6fcfaceb
6fcfacc8:	mov    eax,DWORD PTR [esi+0xc4]
6fcfacce:	shr    eax,0x1f
6fcfacd1:	test   eax,eax
6fcfacd3:	je     0x6fcfaceb
6fcfacd5:	push   esi
6fcfacd6:	call   0x6fc2a7f6
6fcfacdb:	neg    eax
6fcfacdd:	sbb    eax,eax
6fcfacdf:	and    eax,0xffffff38
6fcface4:	add    eax,0x190
6fcface9:	pop    esi
6fcfacea:	ret
6fcfaceb:	mov    eax,0x64
6fcfacf0:	pop    esi
6fcfacf1:	ret
```

### 2. Missile Call Chain (`0x6FC5AE10` -> `0x6FCFE0C0` -> `0x6FCFC0B0` -> `0x6FCFAC10`)

`MISSILE_ApplyDamageStrcToTarget` (`D2Game.dll:0x6FC5AFB9..0x6FC5AFE0`) delegates straight to `0x6FCFE0C0` with `bApplyResists = 1` and performs no pre-scaling:

```asm
6fc5afb9:	test   BYTE PTR [edi+0x4],0x1
6fc5afbd:	je     0x6fc5afcf
6fc5afbf:	mov    edx,DWORD PTR [esp+0x10]
6fc5afc3:	push   edi
6fc5afc4:	push   0x1
6fc5afc6:	push   ebx
6fc5afc7:	push   edx
6fc5afc8:	mov    eax,esi
6fc5afca:	call   0x6fcfe0c0
6fc5afcf:	mov    eax,DWORD PTR [esp+0x10]
6fc5afd3:	push   edi
6fc5afd4:	push   ebx
6fc5afd5:	push   eax
6fc5afd6:	mov    eax,esi
6fc5afd8:	call   0x6fcfcf20
6fc5afdd:	pop    ebx
6fc5afde:	pop    esi
6fc5afdf:	pop    ebp
6fc5afe0:	ret    0xc
```

`SUNITDMG_ApplyDamage` (`D2Game.dll:0x6FCFE18D..0x6FCFE1A5`), after hostility, room/town, `killable`, and dead/dying guards:

```asm
6fcfe18d:	push   edi
6fcfe18e:	push   esi
6fcfe18f:	call   0x6fc2a844
6fcfe194:	mov    eax,DWORD PTR [esp+0x20]
6fcfe198:	test   eax,eax
6fcfe19a:	je     0x6fcfe1a5
6fcfe19c:	push   ebp
6fcfe19d:	push   esi
6fcfe19e:	push   edi
6fcfe19f:	push   ebx
6fcfe1a0:	call   0x6fcfc0b0
```

`SUNITDMG_ApplyResistancesAndAbsorb` (`D2Game.dll:0x6FCFC177..0x6FCFC18F`, sole xref to `0x6FCFAC10`):

```asm
6fcfc177:	lea    eax,[esp+0x10]
6fcfc17b:	mov    DWORD PTR [esp+0x34],edx
6fcfc17f:	call   0x6fcfac10
6fcfc184:	mov    esi,eax
6fcfc186:	cmp    esi,0x64
6fcfc189:	je     0x6fcfc463
```

### 3. `D2Game.dll` IAT Thunks

```asm
6fc2a580:	jmp    DWORD PTR ds:0x6fd18394
6fc2a7ea:	jmp    DWORD PTR ds:0x6fd18530
6fc2a7f6:	jmp    DWORD PTR ds:0x6fd18538
```

- `0x6FD18394` = `0x80002750` -> `D2Common.#10064` (`0x6FD6A550`)
- `0x6FD18530` = `0x80002826` -> `D2Common.#10278` (`0x6FD6A720`)
- `0x6FD18538` = `0x80002B60` -> `D2Common.#11104` (`0x6FD6A2D0`)

### 4. `D2Common.dll` Ordinals & `Fog.dll` `gdwBitMasks`

`D2Common:0x6FDD90B0` imports `Fog.#10259` `gdwBitMasks` (`Fog.dll:0x6FF76798`):
`[0x1, 0x2, 0x4, 0x8, 0x10, 0x20, 0x40, 0x80, ...]` (`+0x18` = `0x40`, `+0x1C` = `0x80`).

`D2Common.#10064` (`0x6FD6A550..0x6FD6A5A0`, `stdcall(pMonStatsTxt, pUnit)` — tests `MonStats.boss` bit 6 = `0x40`):

```asm
6fd6a550:	mov    ecx,DWORD PTR [esp+0x8]
6fd6a554:	test   ecx,ecx
6fd6a556:	je     0x6fd6a59c
6fd6a558:	cmp    DWORD PTR [ecx],0x1
6fd6a55b:	jne    0x6fd6a59c
6fd6a55d:	mov    eax,DWORD PTR [esp+0x4]
6fd6a561:	test   eax,eax
6fd6a563:	jne    0x6fd6a58c
6fd6a565:	mov    eax,DWORD PTR [ecx+0x4]
6fd6a568:	test   eax,eax
6fd6a56a:	jl     0x6fd6a59c
6fd6a56c:	mov    ecx,DWORD PTR ds:0x6fde9e1c
6fd6a572:	cmp    eax,DWORD PTR [ecx+0xa80]
6fd6a578:	jge    0x6fd6a59c
6fd6a57a:	mov    edx,DWORD PTR [ecx+0xa78]
6fd6a580:	imul   eax,eax,0x1a8
6fd6a586:	add    eax,edx
6fd6a588:	test   eax,eax
6fd6a58a:	je     0x6fd6a59c
6fd6a58c:	movzx  eax,BYTE PTR [eax+0xc]
6fd6a590:	mov    ecx,DWORD PTR ds:0x6fdd90b0
6fd6a596:	and    eax,DWORD PTR [ecx+0x18]
6fd6a599:	ret    0x8
6fd6a59c:	xor    eax,eax
6fd6a59e:	ret    0x8
```

`D2Common.#10278` (`0x6FD6A720..0x6FD6A768`, `stdcall(pUnit)` — tests `MonStats.primeevil` bit 7 = `0x80`):

```asm
6fd6a720:	mov    eax,DWORD PTR [esp+0x4]
6fd6a724:	test   eax,eax
6fd6a726:	je     0x6fd6a754
6fd6a728:	cmp    DWORD PTR [eax],0x1
6fd6a72b:	jne    0x6fd6a754
6fd6a72d:	mov    eax,DWORD PTR [eax+0x4]
6fd6a730:	test   eax,eax
6fd6a732:	jl     0x6fd6a754
6fd6a734:	mov    ecx,DWORD PTR ds:0x6fde9e1c
6fd6a73a:	cmp    eax,DWORD PTR [ecx+0xa80]
6fd6a740:	jge    0x6fd6a754
6fd6a742:	mov    edx,DWORD PTR [ecx+0xa78]
6fd6a748:	imul   eax,eax,0x1a8
6fd6a74e:	add    eax,edx
6fd6a750:	test   eax,eax
6fd6a752:	jne    0x6fd6a759
6fd6a754:	xor    eax,eax
6fd6a756:	ret    0x4
6fd6a759:	movzx  eax,BYTE PTR [eax+0xc]
6fd6a75d:	mov    ecx,DWORD PTR ds:0x6fdd90b0
6fd6a763:	and    eax,DWORD PTR [ecx+0x1c]
6fd6a766:	ret    0x4
```

`D2Common.#11104` (`0x6FD6A2D0..0x6FD6A329`, `stdcall(pUnit)` — maps `271 -> 1`, `338 -> 2`, `359 -> 3`, `560..561 -> 4`, else `0`):

```asm
6fd6a2d0:	mov    eax,DWORD PTR [esp+0x4]
6fd6a2d4:	test   eax,eax
6fd6a2d6:	je     0x6fd6a325
6fd6a2d8:	mov    ecx,DWORD PTR [eax]
6fd6a2da:	cmp    ecx,0x1
6fd6a2dd:	jne    0x6fd6a325
6fd6a2df:	mov    eax,DWORD PTR [eax+0x4]
6fd6a2e2:	cmp    eax,0x167
6fd6a2e7:	ja     0x6fd6a30f
6fd6a2e9:	je     0x6fd6a307
6fd6a2eb:	sub    eax,0x10f
6fd6a2f0:	je     0x6fd6a2ff
6fd6a2f2:	sub    eax,0x43
6fd6a2f5:	jne    0x6fd6a325
6fd6a2f7:	mov    eax,0x2
6fd6a2fc:	ret    0x4
6fd6a2ff:	mov    eax,0x1
6fd6a304:	ret    0x4
6fd6a307:	mov    eax,0x3
6fd6a30c:	ret    0x4
6fd6a30f:	cmp    eax,0x230
6fd6a314:	jb     0x6fd6a325
6fd6a316:	cmp    eax,0x231
6fd6a31b:	ja     0x6fd6a325
6fd6a31d:	mov    eax,0x4
6fd6a322:	ret    0x4
6fd6a325:	xor    eax,eax
6fd6a327:	ret    0x4
```

### 5. `MonStatsTxt+0x0C` & `DifficultyLevelsTxt+0x38` Field Definitions (`D2Common.dll`)

Inside `DATATBLS_CompileMonStatsTxt` (`D2Common.dll:0x6FDAAA40`), `eax = 0` (`0x6FDAAA4B`), `edx = 4` (`0x6FDAAA71`), `edi = 0x1A` (`TXTFIELD_BIT`, `0x6FDAAA84`), `ecx = 3` (`0x6FDAAC79`), and `ebx = 0x0C` (`0x6FDAAC7E`):

| Bit | Mask | Field Name (`D2Common.dll` VA) | Entry VA |
|---|---|---|---|
| `0` | `0x01` | `isSpawn` (`0x6FDE2F7C`) | `0x6FDAAF6A` |
| `1` | `0x02` | `isMelee` (`0x6FDE2F74`) | `0x6FDAAF91` |
| `2` | `0x04` | `noRatio` (`0x6FDE2F6C`) | `0x6FDAAFBC` |
| `3` | `0x08` | `opendoors` (`0x6FDE2F38`) | `0x6FDAB08F` |
| `4` | `0x10` | `SetBoss` (`0x6FDE2F64`) | `0x6FDAAFE7` |
| `5` | `0x20` | `BossXfer` (`0x6FDE2F58`) | `0x6FDAB00E` |
| `6` | `0x40` | `boss` (`0x6FDE2F50`) | `0x6FDAB039` |
| `7` | `0x80` | `primeevil` (`0x6FDE2F44`) | `0x6FDAB064` |

```asm
6fdab039:	mov    DWORD PTR [esp+0x2e0],0x6fde2f50
6fdab044:	mov    DWORD PTR [esp+0x2e4],edi
6fdab04b:	mov    DWORD PTR [esp+0x2e8],0x6
6fdab056:	mov    DWORD PTR [esp+0x2ec],ebx
6fdab05d:	mov    DWORD PTR [esp+0x2f0],eax
6fdab064:	mov    DWORD PTR [esp+0x2f4],0x6fde2f44
6fdab06f:	mov    DWORD PTR [esp+0x2f8],edi
6fdab076:	mov    DWORD PTR [esp+0x2fc],0x7
6fdab081:	mov    DWORD PTR [esp+0x300],ebx
6fdab088:	mov    DWORD PTR [esp+0x304],eax
```

Inside `DifficultyLevels.txt` compilation (`D2Common.dll:0x6FDB05F2..0x6FDB061C`), `"HireableBossDamagePercent"` (`0x6FDE0588`) is written at record offset `+0x38`:

```asm
6fdb05f2:	mov    DWORD PTR [esp+0x118],0x6fde0588
6fdb05fd:	mov    DWORD PTR [esp+0x11c],ecx
6fdb0604:	mov    DWORD PTR [esp+0x120],eax
6fdb060b:	mov    DWORD PTR [esp+0x124],0x38
6fdb0616:	mov    DWORD PTR [esp+0x128],eax
```

## Official 1.13c MPQ Data (`~/d2-data/Patch_D2.mpq` & `~/d2-data/excel/MonStats.txt`)

### `difficultylevels.bin` (`+0x38`, stride `0x58`, 3 rows)

| Difficulty | Index | `HireableBossDamagePercent` (`+0x38`) |
|---|---|---|
| Normal | `0` | `50` |
| Nightmare | `1` | `35` |
| Hell | `2` | `25` |

### `monstats.bin` (734 rows, stride `0x1A8`) — All 25 `boss=1` Rows

- **`boss=1` and `primeevil=1` (12 rows — `0xC0` set; deal `400%` to bit-31 pets / `200%` to bit-31 hirelings; take `50/35/25%` from hirelings)**:
  - `156` `andariel` (`+0x0C = 0xC8`)
  - `211` `duriel` (`+0x0C = 0xC2`)
  - `242` `mephisto` (`+0x0C = 0xC8`)
  - `243` `diablo` (`+0x0C = 0xC8`)
  - `333` `diabloclone` (`+0x0C = 0xC8`)
  - `544` `baalcrab` (`+0x0C = 0xC8`)
  - `570` `baalclone` (`+0x0C = 0xC8`)
  - `704` `ubermephisto` (`+0x0C = 0xC8`)
  - `705` `uberdiablo` (`+0x0C = 0xC8`)
  - `707` `uberandariel` (`+0x0C = 0xC8`)
  - `708` `uberduriel` (`+0x0C = 0xC2`)
  - `709` `uberbaal` (`+0x0C = 0xC8`)
- **`boss=1` and `primeevil=0` (13 rows — `0x40` set, `0x80` clear; deal `100%` to pets and hirelings; take `50/35/25%` from hirelings)**:
  - `229` `radament` (`+0x0C = 0x49`)
  - `250` `summoner` (`+0x0C = 0x40`)
  - `256` `izual` (`+0x0C = 0x42`)
  - `267` `bloodraven` (`+0x0C = 0x40`)
  - `365` `griswold` (`+0x0C = 0x4A`)
  - `526` `nihlathakboss` (`+0x0C = 0x42`)
  - `546..550` `putriddefiler1..5` (`+0x0C = 0x4B`)
  - `559` `baalcrabstairs` (`+0x0C = 0x48`)
  - `706` `uberizual` (`+0x0C = 0x42`)
- **`boss=0` and `primeevil=1`**: `0` rows.

Note on `MonStatsTxt+0x18`: offset `+0x18` is `wMonStatsEx` (the `u16` index into `MonStats2`), not a hireling flag. None of the 5 hireling rows (`271 roguehire = 0x0F`, `338 act2hire = 0x52`, `359 act3hire = 0x67`, `560 act5hire1 = 0x30`, `561 act5hire2 = 0x31`) has bit 7 set, whereas non-hirelings such as `156 andariel` (`0x9C`), `417 shadowwarrior` (`0xA1`), and `418 shadowmaster` (`0xA2`) do.

## Issue `#2228` Root Cause & Kernel Fix

1. **Obsolete pre-scaling shim (`src/server/game/k2-gap-melee-dot-113c.ts`)**: `applyDamage0x6FCFE0C0` called a legacy `applyMissingPetOrBossDamageMult0x6FCFAC10` helper whenever `bApplyResists !== 0` (the missile path from `MISSILE_ApplyDamageStrcToTarget113c`). It checked `MonStats+0x0C & 0x40` (`boss`) instead of `0x80` (`primeevil`), inflating missile damage from all 13 `boss=1, primeevil=0` monsters — including Blood Raven (`267`) hitting Clay Golem (`289`) in `L17` Burial Grounds (`5,145` vs `20,585` at Hell `F8826`, with the `+5` difference coming from per-channel integer truncation when `4x` runs prior to resistance division). It also ran before `0x6FCFE0C0`'s hostility, room/town, `killable`, and alive guards (mutating `pDamage` in place on rejected hits) and bypassed `0x6FCFAC10` / `D2Common.#10278` VA tracing.
2. **Paired skip guard (`src/server/game/k2-real-s2c-combat-113c.ts`)**: `SUNITDMG_ApplyDamage113c` computed `bSkipMeleeDotPreScaled` and `SUNITDMG_ApplyResistancesAndAbsorb113c` replicated the same `& 0x40` check in `alreadyPreScaledByMeleeDot`, skipping the canonical hydrated `SUNITDMG_GetPvpOrPetDamageMultiplier113c` call and keeping the `4x` inflation active. Removed the shim, private scaling helpers (`scaleDmgValue0x6FCFC1BA`, `PVP_PET_SCALED_DMG_OFFSETS_6FD22AB0`), unused `MONSTATS_GetRecordPtr113c` import, and `alreadyPreScaledByMeleeDot` skip logic; retained the optional 7th parameter `bSkipMeleeDotPreScaled = false` as an ignored `@deprecated` compatibility parameter.
3. **Non-hydrated fallback (`src/server/game/k2-real-s2c-combat-113c.ts`)**: `SUNITDMG_GetPvpOrPetDamageMultiplier113c`'s non-hydrated branch previously checked `+0x0C & 0x40` (`boss`) for attacker scaling, misread `+0x18 & 0x80` (`wMonStatsEx`) as a hireling flag, omitted hireling-vs-hireling (`250`) and primeevil-vs-pet (`4000`), omitted the `dwFlags` bit 31 gate on primeevil-vs-hireling (`2000`), and checked `pAiGeneral` instead of `D2Common.#11104` / `dwFlags` bit 31 for player defenders. Aligned it 1:1 with `D2Game:0x6FCFAC10`, reading `DifficultyLevels[diff]+0x38` when mapped (while preserving an explicitly mapped table across lazy `MonStats` hydration).
