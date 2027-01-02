# Diablo II v1.13c `D2Game.dll` `MonUMod` Init, Resistances (`0x6FC41BE0`), and Event Tables

## 1. Binary Dispatch Tables (`D2Game.dll` `.data`)

### `fpInit[0..42]` (`0x6FD2E550`)
Invoked with `__fastcall (UnitAny* pMonster, int nUModId, BOOL bBoss)`:
- `1` (`rndname`): `0x6FC43020`
- `2` (`hpmultiply`): `0x6FC42FA0`
- `4` (`leveladd`): `0x6FC41E80`
- `5` (`strong`): `0x6FC42BC0`
- `6` (`fast`): `0x6FC42880`
- `8` (`resist`): `0x6FC41BE0` (`MONUMOD_ApplyResistances`)
- `9` (`fire`): `0x6FC42740` (`+66..100%` / `+33..50%` `firemindam`/`firemaxdam` -> tail-calls `0x6FC41BE0`)
- `16` (`champion`): `0x6FC42DA0`
- `17` (`lightning`): `0x6FC42600` (`+66..100%` / `+33..50%` `lightmindam`/`lightmaxdam` -> tail-calls `0x6FC41BE0`)
- `18` (`cold`): `0x6FC42490` (`+66..100%` / `+33..50%` `coldmindam`/`coldmaxdam` + `100 + 5 * mlvl` `coldlength` -> tail-calls `0x6FC41BE0`)
- `23` (`poisonhit`): `0x6FC42320` (`+66..100%` / `+33..50%` `poisonmindam`/`poisonmaxdam` + `(150 + 5 * mlvl) * 2` `poisonlength` -> tail-calls `0x6FC41BE0`)
- `25` (`manahit`): `0x6FC421D0` (`+66..100%` / `+33..50%` `<< 8` mana drain -> tail-calls `0x6FC41BE0`)
- `26` (`teleport`): `0x6FC441B0`
- `27` (`spectralhit`): `0x6FC41BE0` (`MONUMOD_ApplyResistances`)
- `28` (`stoneskin`): `0x6FC41BE0` (`MONUMOD_ApplyResistances`)
- `30` (`aura`): `0x6FC44CD0`
- `36` (`ghostly`): `0x6FC43850` (`STAT_DAMAGERESIST >= 80`, half velocity, `+20..30%` cold + `150` `coldlength`)
- `37` (`fanatic`): `0x6FC43810`
- `38` (`possessed`): `0x6FC437C0` (`nTypeFlags |= 0x20` curse immunity)
- `39` (`berserk`): `0x6FC42D00`
- `41` (`always_run_ai`): `0x6FC469F0`

### `fpEvent[0..42][6]` (`0x6FD2F448`, stride `24` bytes = `6` `DWORD`s per `MonUMod`)
`43 * 6 = 258` `DWORD`s (`0x6FD2F448..0x6FD2F84F`), containing `36` non-zero entries across `32` unique VAs (`0x6FC41A90` is shared by 5 rows). Adjacent row `43` (`0x6FD2F850..0x6FD2F867`: `0, 0x6FC36970, 0x6FC39BB0, 0x6FC39BA0, 0x6FC39AD0, 0x6FC39A00`) is the separate `npcPathNodeActionTable`, not a `MonUMod` entry.
- `ev[0]` (pre-mode-change): `14` (`spcdamage`) -> `0x6FC418A0`, `19` (`hireable`) -> `0x6FC41B30`, `23` (`poisonhit`) -> `0x6FC45CC0`, `27` (`spectralhit`) -> `0x6FC42B60`
- `ev[1]` (post-mode-change): `9` (`fire`) -> `0x6FC41BB0`, `10` (`poisondead`) / `18` (`cold`) / `31` (`goboom`) / `32` (`firespike_explode`) / `42` (`lightningdeath`) -> `0x6FC41A90`, `15` (`partydead`) -> `0x6FC43BF0`, `17` (`lightning`) -> `0x6FC41AD0`, `20` (`scarab`) -> `0x6FC41B00`, `22` (`questcomplete`) -> `0x6FC45E60`, `33` (`suicideminion_explode`) -> `0x6FC43390`, `34` (`ai_after_death`) -> `0x6FC43570`, `35` (`shatter_on_death`) -> `0x6FC41A70`, `40` (`worms_on_death`) -> `0x6FC42B10`
- `ev[2]` (`EVENTTYPE_MONUMOD`, event `7`): `9` (`fire`) -> `0x6FC466B0`, `10` (`poisondead`) -> `0x6FC46230`, `17` (`lightning`) -> `0x6FC46320`, `18` (`cold`) -> `0x6FC462D0`, `20` (`scarab`) -> `0x6FC460D0`, `21` (`killself`) -> `0x6FC43440`, `31` (`goboom`) -> `0x6FC465E0`, `32` (`firespike_explode`) -> `0x6FC44300`, `33` (`suicideminion_explode`) -> `0x6FC457D0`, `34` (`ai_after_death`) -> `0x6FC43E20`, `41` (`always_run_ai`) -> `0x6FC43320`, `42` (`lightningdeath`) -> `0x6FC46520`
- `ev[3]` (melee hit dealt): `7` (`curse`) -> `0x6FC44250`, `24` (`thief`) -> `0x6FC44440`
- `ev[4]` (on-struck / damaged): `17` (`lightning`) -> `0x6FC468C0`
- `ev[5]` (missile created): `19` (`hireable`) -> `0x6FC43670`, `27` (`spectralhit`) -> `0x6FC43650`, `29` (`multishot`) -> `0x6FC45AD0`

## 2. `MONUMOD_ApplyResistances` (`0x6FC41BE0..0x6FC41E78`)

1. **Boss-Only Gate (`0x6FC41BFD..0x6FC41C03`)**:
   - `mov eax, [esp+0x14]; test eax, eax; je 0x6FC41E74`
   - Whenever `bBoss == 0` (`rank === 'minion'`), returns immediately without modifying armor or any resistance.
2. **`Stone Skin (#28)` Armor Doubling (`0x6FC41C09..0x6FC41C20`)**:
   - Executed *before* the 2-immunity count check: `STAT_ARMORCLASS (0x1f)` is shifted left by 1 (`2x`).
3. **6-Stat Immunity Count & `>= 2` Gate (`0x6FC41C28..0x6FC41CBF`)**:
   - Reads `STAT_FIRERESIST (0x27)`, `STAT_LIGHTRESIST (0x29)`, `STAT_COLDRESIST (0x2b)`, `STAT_POISONRESIST (0x2d)`, `STAT_DAMAGERESIST (0x24)`, and `STAT_MAGICRESIST (0x25)`.
   - Counts how many are `>= 100` (`0x64`) into `[esp+0x20]`.
   - `cmp [esp+0x20], 2; jge 0x6FC41E71` — once total immunities `>= 2`, skips all UMod resistance bonuses (`#8`, `#9`, `#17`, `#18`, `#23`, `#25`, `#27`, `#28`).
4. **Per-Modifier Resistance Additions (`0x6FC41CC9..0x6FC41E6C`)**:
   - `#8` (`resist`): sequentially checks `cold < 100` (`+40`), `immunities < 2`, `fire < 100` (`+40`), `immunities < 2`, `light < 100` (`+40`).
   - `#9` (`fire`): `fire += 75`.
   - `#18` (`cold`): `cold += 75`.
   - `#17` (`lightning`): `light += 75`.
   - `#23` (`poisonhit`): `poison += 75`.
   - `#25` (`manahit`): `magic += 20`.
   - `#27` (`spectralhit`): sequentially checks `cold < 75` (`+20`), `immunities < 2`, `fire < 75` (`+20`), `immunities < 2`, `light < 75` (`+20`).
   - `#28` (`stoneskin`): `damageresist += 50`.

## 3. `Spectral Hit (#27)` 1-of-5 Element Roll (`0x6FC42B60`, `0x6FC43650`, `0x6FC41FE0`, `.data` `0x6FD1CE00`)

- Boss-only (`bBoss != 0` at `0x6FC42B60`).
- Rolls `rand % 5` into `.data` `0x6FD1CE00` (`5` entries of `3` `DWORD`s: `(minStatId, maxStatId, lenStatId)`):
  - `0`: `(48 firemindam, 49 firemaxdam, -1)`
  - `1`: `(50 lightmindam, 51 lightmaxdam, -1)`
  - `2`: `(52 magicmindam, 53 magicmaxdam, -1)`
  - `3`: `(54 coldmindam, 55 coldmaxdam, 56 coldlength)` (`+0x28` = `+40` frames)
  - `4`: `(57 poisonmindam, 58 poisonmaxdam, 59 poisonlength)` (`+0x28` = `+40` frames)
- Damage range uses `MonUMod.txt` constants `[28] = 66%` (`+0x380` at `0x6FC420DA`) to `[31] = 100%` (`+0x3E0` at `0x6FC4210D`) of `MonLvl.txt` `L-DM`.
- For projectiles (`[ebp+0x0] == 3` `UNIT_MISSILE` at `0x6FC41FEB..0x6FC42032`), pure elemental spell missiles do not inherit monster weapon/melee enchant stats.

## 4. Event Dispatcher (`0x6FC468E0`), `bIsUnique` ABI, and Event-7 Cross-Trigger

### Dispatcher & Callee ABI (`0x6FC468E0..0x6FC469AF`)
- Signature: `void __fastcall DispatchMonUModEvent(D2GameStrc* pGame /*ecx*/, D2UnitStrc* pUnit /*edx*/, void* pArg0 /*[esp+4]*/, int nSlot /*[esp+8]*/)` (`ret 8`).
- **`bIsUnique` computation (`0x6FC468E5..0x6FC4690D`)**: if `pUnit != NULL`, `pUnit->dwUnitType == 1` (`UNIT_MONSTER`), and `pMonsterData = *(pUnit + 0x14) != NULL`, computes `bIsUnique = (*(uint8_t*)(pMonsterData + 0x16) >> 3) & 1` (bit `3`, `0x08 = fBoss`); otherwise `0`.
- **Early exits (`0x6FC46911..0x6FC46939`)**: returns immediately if `pUnit == NULL`, `dwUnitType != 1`, `pMonsterData == NULL`, `pUMods` (`pMonsterData + 0x1C`) is `NULL`, or `nMonUMod[0] == 0`.
- **Loop & stack arguments (`0x6FC4693B..0x6FC469A4`)**: iterates `i = 0..8` over all 9 bytes of `nMonUMod[0..8]` (does not break on `0`; row `0` is all zeros).
  - For `nSlot != 5`: loads `*(uint32_t*)(0x6FD2F448 + (uModId * 6 + nSlot) * 4)` and passes `ecx = pGame`, `edx = pUnit`.
  - For `nSlot == 5`: loads `*(uint32_t*)(0x6FD2F45C + uModId * 24)` (`0x6FD2F45C = 0x6FD2F448 + 5 * 4`) and passes `ecx = pGame`, `edx = pArg0` (`pMissile`).
  - Both paths execute `push bIsUnique; push uModId; call esi`: every callback uses `__fastcall (D2GameStrc* pGame, D2UnitStrc* pUnitOrArg0, uint32_t uModId /*[esp+4]*/, uint32_t bIsUnique /*[esp+8]*/)` (`ret 8`).
  - `0x6FC468E0` **never** skips calling `esi` when `bIsUnique == 0`; each callback enforces its own entry check.
- **Callers / thunks (only references to `0x6FD2F448` / `0x6FD2F45C` are inside `0x6FC468E0` at `0x6FC46954` and `0x6FC4698A`)**:
  - `slot 0`: `0x6FC469E0` thunk (`push 0; push 0`), `0x6FC95F2A` (`MONSTER_StartMode` pre-transition).
  - `slot 1`: `0x6FC469D0` thunk (`push 1; push 0`), `0x6FC95FBF` (`MONSTER_StartMode` post-transition; e.g., `dwAnimMode == 0` death or `3` gethit).
  - `slot 2`: `0x6FC469B0` (`monsterEventFunctionsTable[7]` at `0x6FD1BC30`; writes `[esp+8] = 2`, `[esp+4] = 0`, `jmp 0x6FC468E0`).
  - `slot 3`: `0x6FC41830` thunk (`push 3; push 0`), `0x6FCFE232`.
  - `slot 4`: `0x6FC41820` thunk (`push 4; push 0`), `0x6FCFD139`, `0x6FCFD178`.
  - `slot 5`: `0x6FC41880` (`0x6FC41894`: `push 5; push pMissile`).

### `bTypeFlags` (`pMonsterData + 0x16`)
| Bit | Mask | Flag | Notes |
|---:|---:|---|---|
| 0 | `0x01` | `fOther` | Non-normal / named (`0x6FC44B2B`, `0x6FC44B97`, `0x6FC44C31`) |
| 1 | `0x02` | `fSuperUnique` | SuperUnique (`0x6FC44FC5`, `0x6FC452D3`) |
| 2 | `0x04` | `fChamp` | Champion (`0x6FC43D5E`, `0x6FC44C31`, `0x6FC44ECF`) |
| 3 | `0x08` | `fBoss` | Set only via `0x6FC43260` (`0x6FC432A4`); read by `bIsUnique = (flags >> 3) & 1` |
| 4 | `0x10` | `fMinion` | Pack minion (`0x6FC446BA`, `0x6FC44825`) |
| 5 | `0x20` | `fPoss` | `possessed` (`38`, `0x6FC437E5`) |
| 6 | `0x40` | `fGhostly` | `ghostly` (`36`, `0x6FC43890`) |
| 7 | `0x80` | — | `multishot` re-entrancy guard (`0x6FC45C3E` / `0x6FC45CAB` in `0x6FC45AD0`) |

- Normal monster (`0x00`) and pack minion (`0x10`, `0x6FC43260` not called): `bIsUnique = 0`.
- Unique boss (`0x09` = `fOther | fBoss`), SuperUnique boss (`0x02 | 0x08`), and champion pack members (`bTypeFlags = 0x0d` = `fOther | fChamp | fBoss` = `0x01 | 0x04 | 0x08`): `bIsUnique = 1`.

### `MonUMod.bin` & Event-7 Minion Cross-Trigger
- `Patch_D2.mpq` `data\global\excel\MonUMod.bin` is `1380` bytes (`4 + 43 * 32`, rows `0..42`): `+0x00` `uint32 id`, `+0x04` `uint16 version`, `+0x06` `uint8 enabled`, `+0x07` `uint8 xfer`, `+0x08` `uint8 champion`, `+0x09` `uint8 fPick`, `+0x0A` `int16 exclude1` (signed; `<= 0` ignored via `test ax, ax; jle` + `movsx` in `0x6FC43100`, row `17` `lightning` has `22` `sandleaper`), `+0x0C` `int16 exclude2` (signed; `<= 0` ignored). See `kb/monsters/d2game-monumod-selection-113c.md` for full record fields.
- `fire` (`9`), `lightning` (`17`), and `cold` (`18`) all have `xfer = 1`, so `0x6FC43060` copies them into each minion's `nMonUMod[0..8]`. `scarab` (`20`), `killself` (`21`), and `poisonhit` (`23`) have `xfer = 0`.
- Although the `ev[1]` schedulers for `fire` (`0x6FC41BB0`), `lightning` (`0x6FC41AD0`), and `cold` (`0x6FC41A90` when `uModId == 0x12`) suppress scheduling event `7` when `bIsUnique == 0`, any other `MonUMod` can still schedule event `7` on the minion — e.g., innate `scarab` (`20`) via `0x6FC41B00` on `dwAnimMode == 3` or `0` (at `dwGameFrame + 2`), or boss-death `killself` (`21`). When event `7` fires, `0x6FC469B0` calls `0x6FC468E0(..., slot = 2)` across **all** 9 `nMonUMod` bytes, entering inherited `0x6FC46320` and `0x6FC462D0` with `bIsUnique = 0`.

### `bIsUnique` Gating Across All `32` Unique `fpEvent` Callbacks
- **Checks stack arg `bIsUnique` (`[esp+8]`, 12 VAs)**:
  - `0x6FC41A90` (`10/18/31/32/42`, `ev[1]`): returns early only when `bIsUnique == 0 && uModId == 0x12`; else schedules event `7` at `dwGameFrame + 4` when `dwAnimMode == 0`. (Only `fpEvent` callback that also inspects `uModId`.)
  - `0x6FC41AD0` (`17`, `ev[1]`): returns if `bIsUnique == 0`; else schedules event `7` at `dwGameFrame + 2` when `dwAnimMode == 3`.
  - `0x6FC41BB0` (`9`, `ev[1]`): returns if `bIsUnique == 0`; else schedules event `7` at `dwGameFrame + 4` when `dwAnimMode == 0`.
  - `0x6FC42B60` (`27`, `ev[0]`), `0x6FC43650` (`27`, `ev[5]`, tail-calls `0x6FC42B60`), `0x6FC44250` (`7`, `ev[3]`), `0x6FC44440` (`24`, `ev[3]`), `0x6FC45AD0` (`29`, `ev[5]`).
  - `0x6FC462D0` (`18`, `ev[2]`, Cold Enchanted): returns immediately (`ret 8`) if `bIsUnique == 0`; else spawns 64-direction `0xC2` (`194` `coldunique`) nova (`slvl = max(1, stat(12) / 2)`).
  - `0x6FC46320` (`17`, `ev[2]`, Lightning Enchanted): returns immediately (`ret 8`) if `bIsUnique == 0` **before** reading/writing `pMonsterData + 0x18` (`dwLastFrame`) or updating `pMonsterData + 0x17` bit `0`; else enforces the 10-frame cooldown (`|dwGameFrame (+0xA8) - dwLastFrame| < 0x0A` clears bit `0` and returns; otherwise records `dwGameFrame` and sets bit `0`) and spawns `8` × `0xC3` (`195` `lightunique`) bolts (`slvl = max(1, stat(12) / 2)`).
  - `0x6FC46520` (`42`, `ev[2]`): returns if `bIsUnique == 0`; else spawns `64` × `0x5A` (`90` `nova`).
  - `0x6FC468C0` (`17`, `ev[4]`, LE on-struck wrapper): returns immediately (`ret 8`) if `bIsUnique == 0` **without** entering `0x6FC46320`; also skips `dwAnimMode == 3` (`MONMODE_GETHIT`, handled via `ev[1]` -> event `7`); otherwise tail-jumps to `0x6FC46320`.
- **Checks `bTypeFlags` directly instead of `[esp+8]` (1 VA)**:
  - `0x6FC43E20` (`34`, `ev[2]`, `ai_after_death`): tests `bTypeFlags & 0x08` at `0x6FC43ECE` and skips bosses.
- **Unconditional / ignores `bIsUnique` (19 VAs)**:
  - Includes `0x6FC41B00` (`20`, `ev[1]`), `0x6FC460D0` (`20`, `ev[2]`, `scarab` — spawns `8` × `0xE1` / `225` `buglightning`), `0x6FC45CC0` (`23`, `ev[0]`, `poisonhit` — spawns `8` × `0x141` / `321` `queenpoisoncloud`), and `0x6FC466B0` (`9`, `ev[2]`, `fire` — spawns `0x75` / `117` `monstercorpseexplode`, gated only by its `ev[1]` scheduler `0x6FC41BB0`), plus `0x6FC418A0`, `0x6FC41A70`, `0x6FC41B30`, `0x6FC42B10`, `0x6FC43320`, `0x6FC43390`, `0x6FC43440`, `0x6FC43570`, `0x6FC43670`, `0x6FC43BF0`, `0x6FC44300`, `0x6FC457D0`, `0x6FC45E60`, `0x6FC46230`, and `0x6FC465E0`.
