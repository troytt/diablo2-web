# D2Game v1.13c Item `pSpell` Table, Healing/Mana Potions (`0x6FCCEDC0`), & Player `fpStatChanged` (`0x6FCF9470`)

> **Ground Truth**: `D2Game.dll` v1.13c (`ImageBase = 0x6FC20000`), `D2Common.dll` v1.13c (`ImageBase = 0x6FD50000`).
> **Cross-References**:
> - `kb/network/d2gs-item-c2s-handlers-113c.md` (`C2S 0x20`, `0x26`, `0x27`)
> - `kb/items/belt-scrolls-town-portal-identify-113c.md` (`0x6FCCD0F0`, `0x6FCCCFD0`, `0x6FCCDAC0`, `0x6FCCF450`)

---

## 1. `gItemSpellTable` (`D2Game.dll:0x6FD27238`, 31 Entries) & `ITEMS_UseSpell` (`0x6FCCD0F0`)

`D2Game.dll` stores a 31-entry item spell dispatch table at `.data 0x6FD27238..0x6FD27333` (`252 B`, stride `8 B`: `{ pfnPreCheck, pfnExec }`, followed by `uint32_t nCount = 0x1F` at `0x6FD27330`).

| `pSpell` | Offset | `pfnPreCheck` (`+0`) | `pfnExec` (`+4`) | Role |
|---|---|---|---|---|
| `0` | `0x6FD27238` | `0` | `0` | Unused / none |
| `1` | `0x6FD27240` | `0x6FCCCFD0` | `0x6FCCDAC0` | Identify scroll/tome (`pre`: `S2C 0x3F`, `exec`: identify target) |
| `2` | `0x6FD27248` | `0` | `0x6FCCF450` | Town Portal scroll/tome |
| `3` | `0x6FD27250` | `0` | `0x6FCCEDC0` | Healing & Mana potions (`hp1..hp5`, `mp1..mp5`) |
| `4` | `0x6FD27258` | `0` | `0x6FCCEA40` | Flat-stat potion handler (unused in vanilla 1.13c `Misc.txt`) |
| `5` | `0x6FD27260` | `0` | `0x6FCCE6D0` | Percentage / Rejuvenation potions (`rvs`, `rvl`) |
| `6` | `0x6FD27268` | `0` | `0x6FCCF370` | Antidote / Thawing cure + resistance buff (`yps`, `wms`) |
| `7` | `0x6FD27270` | `0` | `0x6FCCD9C0` | Horadric Cube open (`box `, `S2C 0x77 0x15`; closes Stash `0x10B` with `S2C 0x77 0x11` if open) |
| `8` | `0x6FD27278` | `0` | `0x6FCCCA20` | Elixir (`elx `) stat transfer (quest items `ass `, `xyz `, `tr2 `, `toa ` have `nSpellIcon=0` and run inline in `0x6FCF9BF0`; `g34 ` Golden Bird is not usable via `C2S 0x20`) |
| `9` | `0x6FD27280` | `0` | `0x6FCCE4D0` | Timed state buff potions (`vps ` Stamina & `hrb `) |
| `10` | `0x6FD27288` | `0` | `0x6FCCDF20` | Target/path Fire Ball skill (`0x2F`) |
| `11` | `0x6FD27290` | `0` | `0x6FCCDEE0` | Coord-targeted Fire Ball skill (`0x2F`) |

### `ITEMS_UseSpell` (`0x6FCCD0F0`, `ret 0x10`) Dispatch Flow
1. **Resolve `pSpell` and `nSpellParam`**:
   - If `pItem` is type `0x12` (Book) or `0x16` (Scroll), looks up `wMagicSuffix[0]` in `Books.bin` via `D2Common.#11065` (`0x6FDC14D0`, `0x6FDEFDA0`/`0x6FDEFDA4`, stride `0x20`), reading `pSpell = [pBook + 0x04]` and `nSpellParam = [pBook + 0x0C]`.
   - Otherwise reads `pSpell = ItemsTxt.nSpellIcon (+0x94)`.
   - Validates `0 < pSpell < *(int32_t*)0x6FD27330` (`31`).
2. **Handler Call ABI (`0x6FCCD22C..0x6FCCD243`)**:
   - `ecx = pGame`, `edx = pOwnerUnit` (already resolved to `pMerc` by `0x6FCF8BA0` when `C2S 0x26` has `bShiftMerc != 0`), stack `[esp+4]=pItem, [esp+8]=pTargetUnit, [esp+0xC]=nX, [esp+0x10]=nY, [esp+0x14]=nSpellParam` (`ret 0x14`).
3. **Two-Phase Execution**:
   - **Phase 1**: If `pfnPreCheck != 0` and `(ITEMS_CheckCommandFlags(pItem, 4) == 0)`, invokes `pfnPreCheck`. On `0` failure, calls `0x6FCCCF10` and queues `S2C 0x7C` via `0x6FCAC3B0`; returns `0` so the caller preserves the scroll/tome until `C2S 0x27`.
   - **Phase 2**: Sets command flag `4` via `D2Common.#10977(pItem, 4, 1)` and invokes `pfnExec`. On `0` failure, calls `0x6FCCCF10` and queues `S2C 0x7C`.

---

## 2. Healing & Mana Potion Execution (`0x6FCCEDC0`, `PSPELL_03`)

`0x6FCCEDC0..0x6FCCF1A4` (`ret 0x14`) evaluates up to 3 stat/calc slots from `ItemsTxt` (`wStat[0..2]` at `+0x9E`, `dwCalc[0..2]` at `+0xA4`, `dwLen` at `+0xB0`, `wState` at `+0x98`):

1. **Duration & Existing State Query**:
   - Evaluates `lenFrames = D2Common.#10428` (`0x6FD73CE0`, `ITEMS_EvalItemCalc(pOwnerUnit, pItem, ItemsTxt.dwLen)`).
   - If `lenFrames > 0`, queries existing state `D2StatList` (`stateId = ItemsTxt.wState`) via `D2Common.#10871` (`0x6FD88520`, `STATLIST_GetStatListFromUnitAndState`) and computes remaining frames `remFrames = max(0, expireFrame - pGame->dwGameFrame)`.
2. **5-Way Stat Scaling Switch (`0x6FCCF1A8` jump table + `0x6FCCF1BC` byte index LUT for `0 <= (statId - 6) <= 0x44`)**:
   - **`stat 6` (`STAT_HITPOINTS`)** (`0x6FCCEEEC`): passes raw calc value to `D2Common.#10540` (`ITEMS_ApplyClassLifePotionScale`), then rolls Vitality double-heal chance (`vit = GetUnitStat(3)`; `halfRoll = rand(vit) >> 1`; if `rand(100) < halfRoll`, `raw *= 2`).
   - **`stat 74` (`0x4A`, `STAT_HPREGEN`)** (`0x6FCCEEE9`): `raw <<= 8`, then applies `#10540` + Vitality 2× roll.
   - **`stat 8` (`STAT_MANA`)** (`0x6FCCEEFC`): applies `D2Common.#10393` (`ITEMS_ApplyClassManaPotionScale`), then rolls Energy double-recovery chance (`ene = GetUnitStat(1)`; `halfRoll = rand(ene) >> 1`; if `rand(100) < halfRoll`, `raw *= 2`).
   - **`stat 26` (`0x1A`, `STAT_MANARECOVERY`)** (`0x6FCCEEF9`): `raw <<= 8`, then applies `#10393` + Energy 2× roll.
   - **Default** (`0x6FCCEF3D`): `amount = raw << ItemStatCost.valShift (+0x18)`.
3. **Blood Golem Share (`0x6FC6EA30`)**:
   - For players (`dwUnitType == 0`) with `stat 6` or `0x4A`, invokes `SKILLS_HealBloodGolemFromPlayerHeal` (`0x6FC6EA30`).
4. **Instant vs. Timed Regeneration**:
   - **Instant (`lenFrames <= 0`)**: clamps against `ItemStatCost.maxStat (+0x32)` and adds via `D2Common.#10551`.
   - **Timed (`lenFrames > 0`)**:
     - Allocates or extends the state `D2StatList` (`dwFlags = 2`), sets `stateId`, toggles GFX state flag, sets removal callback **`fpRemove = 0x6FCBF7A0`**, and merges onto `pOwnerUnit`.
     - Computes weighted average rate across overlapping potions: `newRate = trunc((prevRate * remFrames + amount) / (remFrames + lenFrames))`, extends `expireFrame = dwGameFrame + remFrames + lenFrames`, and schedules **`EVENT 0x0C`** (`EVENT_STATEREMOVE`) at `expireFrame`.
     - **Critical Player Spawn Invariant (`0x6FCCF035..0x6FCCF085`)**: `0x6FCCEDC0` only schedules **`EVENT 3`** (`EVENT_REGEN`, `dwGameFrame + 1`) when `dwUnitType != 0` (e.g., mercenaries). Players rely on their recurring `EVENT 3` (`PLAYER_Event3_RegenTick`, `0x6FC99B10`) scheduled once at player unit spawn.
5. **Party Life Sync (`0xAB`)**:
   - When `stat 6` changes by `|delta| > 4` on a player, queues `S2C 0xAB` (`0x6FC9A260`) and caches the compressed 7-bit life byte in `stat 0x160`.

### Related Potion Handlers
- **`0x6FCCEA40` (`PSPELL_04`)**: Flat-stat potion handler (unused in vanilla 1.13c `Misc.txt`) — skips class scaling and VIT/ENE 2× rolls; shifts `0x1A`/`0x4A` by `8 + valShift` and uses identical timed `0x6FCBF7A0` expiry.
- **`0x6FCCE6D0` (`PSPELL_05`)**: Percentage potions (`Rejuvenation` 35%, `Full Rejuvenation` 100%) — scales each slot by `mulDiv(calcPct, maxStatVal, 100)`, applying instant HP/Mana recovery and unconditional `0xAB` sync.
- **`0x6FCCF370` (`PSPELL_06`)**: Clears active Poison (`STATE_POISON`) or Freeze/Chill states before applying timed resistance buff via `0x6FCCE4D0` (`PSPELL_09`, which also handles `'vps '` Stamina and `'hrb '`).

---

## 3. Player `D2StatListEx` Creation & `fpStatChanged = 0x6FCF9470`

At player unit initialization (`D2Game.dll:0x6FC5865E..0x6FC58667`), `D2Game` calls `D2Common.#11166` (`0x6FD8AF00`, `STATLIST_CreateEx`):

```asm
6fc5865e: push ebx            ; pGame
6fc5865f: push 0x6fcf9470     ; fpStatChanged = D2GAME_ITEMSTAT_OnStatChangedCallback
6fc58664: push 0x0            ; dwFlags
6fc58666: push esi            ; pPlayer
6fc58667: call 0x6fc2adae     ; -> D2Common.#11166 (0x6FD8AF00)
```

`STATLIST_CreateEx` stores `0x6FCF9470` at `D2StatListEx+0x5C` and `pGame` at `D2StatListEx+0x60`. Whenever item equip/unequip/weapon-swap (`0x1A`–`0x1E`, `0x60`) or buffs modify player stats, `D2Common` invokes `0x6FCF9470`, which:
- Rescales current HP/Mana/Stamina proportionally when max vital stats change.
- Validates class ownership for `stat 107` (`ITEM_SINGLESKILL`: `Skills.txt[param]+0x0C == pPlayer->dwClassId`).
- Adds/updates/removes item-granted `D2SkillStrc` nodes for `stat 97` (`ITEM_NONCLASSSKILL` / oskill) and `stat 107`, emitting `S2C 0x21` / `0x23` skill updates automatically.
