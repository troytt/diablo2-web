# D2Client.dll v1.13c — Roster, Unit Effective Type/Class & Save Parity (Cluster D, `#2199`)

Ground-truth disassembly notes from `D2Client.dll`, `D2Common.dll`, and retail `Patch_D2.mpq`
(`states.bin` 185 rows × 60 B, `PetType.txt`, `MonStats.txt`, `MonStats2.txt`) covering the 9
Cluster D findings of issue `#2199`.

## 1. Effective Unit Type & Class (`0x6FAB1A80`, `0x6FAB1B50`, `D2Common.#10350`)

- `D2Client:0x6FAB1A80` (`GetEffectiveUnitType(esi=pUnit)`): returns `6` (`UNIT_COUNT`) when
  `pUnit == NULL`; tests `([pUnit+0xC8] >> 3) & 1` (`eUnitFlagsEx` bit 3) and returns
  `[pUnit]` (`dwUnitType`) when clear; when set, invokes `D2Common.#10175` (`0x6FD7F1B0`) +
  `D2Common.#10350` (`0x6FDA01E0`) and returns `*pType`.
- `D2Client:0x6FAB1B50` (`GetEffectiveClassId(esi=pUnit)`): returns `-1` when `pUnit == NULL`;
  returns `[pUnit+0x04]` (`dwTxtFileNo`) when `eUnitFlagsEx` bit 3 is clear; otherwise invokes
  `#10175` + `#10350` and returns `*pClass`.
- `D2Common.#10350` (`0x6FDA01E0`):
  - Only transforms `dwUnitType` in `{0 (player), 1 (monster), 3 (missile)}` (`0x6FDA0240..0x6FDA024F`);
    `object (2)`, `item (4)`, and `tile (5)` pass through unchanged.
  - Scans the 7 non-zero `gfxtype` rows of `Patch_D2.mpq` `states.bin` (`+0x2D gfxtype`, `+0x2E gfxclass`)
    in ascending state ID order (first match wins):
    - `63` `dopplezon`: `gfxtype=2` (player), `gfxclass=0` (`am`)
    - `93` `valkyrie`: `gfxtype=2` (player), `gfxclass=0` (`am`)
    - `119` `shadowwarrior`: `gfxtype=2` (player), `gfxclass=6` (`ai`)
    - `139` `wolf`: `gfxtype=1` (monster), `gfxclass=430` (`40`)
    - `140` `bear`: `gfxtype=1` (monster), `gfxclass=431` (`tg`)
    - `176` `monsterset`: `gfxtype=1` (monster), `gfxclass=135` (`va`, `vampire5`)
    - `177` `delerium`: `gfxtype=1` (monster), `gfxclass=212` (`fk`, `bonefetish1`)
  - `gfxtype == 1` remaps `PlrMode -> MonMode` via `0x6FD9F780` only when original `dwUnitType == 0`.
  - `gfxtype == 2` remaps `MonMode -> PlrMode` via `0x6FDE30D8` (with Assassin `gfxclass == 6`
    `MONMODE_ATTACK1 (4) -> PLRMODE_KICK (12)`) only when original `dwUnitType == 1`.
- `D2Client:0x6FAD2490` (`sGetSndUnitClassId`): calls `#10350` when `dwUnitType == 0` (`0x6FAD24C0`),
  so state `176` (`monsterset`) resolves to `135` (`vampire5`), not `131` (`vampire1`).
- Implementation: `resolveEffectiveUnitGfx113c`, `getEffectiveUnitType113c`, and
  `getEffectiveClassId113c` in `src/common/units/unit-transform-mode-113c.ts`, shared by
  `cof-boxes-113c.ts`, `client-unit.ts`, `unit-drawables.ts`, `world-renderer.ts`,
  `client-world.ts`, `world-skill-missiles.ts`, and `footstep-113c.ts`. Monster-to-player
  disguises (`356/357` -> `am`, `417/418` -> `ai`) are driven strictly by active states
  `63/93/119`; when cleared (e.g. dead/corpse), they fall back to `MonStats.Code` (`VK` / `K9`).

## 2. Roster Pet Lifecycle (`0x6FAD1840`, `0x6FAD18C0`)

- `D2Client:0x6FAD1840` (`RemoveRosterPet`, sole caller `0x6FB5C743` S2C `0x7A action == 0`):
  retains the node with `[+0x20] = 1` (`isDead = true`, preserving `[+0x1C] lifePct`) when
  `petType == 7` (`PetType.txt` row 7 = `hireable`) and `ownerId == (gpPlayer ? gpPlayer->dwUnitId : 0xFFFFFFFF)`;
  unlinks all other pets and remote hirelings.
- `D2Client:0x6FB5E1E0 -> 0x6FAFA350` (S2C `0x9B MercReviveCost`): writes dead-merc globals
  `word [0x6FBA23E8]` (`nameId`) and `dword [0x6FBCC334]` (`cost`) only; never deletes nodes
  from `g_pPetList` (`[0x6FBCC4D4]`).
- `D2Client:0x6FAD18C0` (`AddRosterPet`, called by `0x6FB5C73B` S2C `0x7A action != 0` and
  `0x6FAD1D95` S2C `0x81 AssignMerc`): accepts any `petUnitId` including `0`; on miss allocates
  a zeroed `0x34` B node with `hpPct = 0x64` (`100`); on hit updates `classId`, `ownerId`,
  `petType`, clears `isDead = 0`, and preserves `hpPct` and `arg0..arg2`. Wire S2C `0x81` with
  `petType === 7` and `mercId === 0` now registers the `unitId = 0` node without clearing merc
  equipment or `world.merc`, and preserves `nextPetLifePct` / `nextPetLifeScale` (`100` or
  `prevPet.lifePct`) on `world.merc` instead of resetting to `128`.

## 3. Roster Pet Hostility Palette (`0x6FAD1BF0`, `0x6FAD1CC0`)

- `D2Client:0x6FAD1BF0` (`RosterPets_RefreshOwnerSkeletonPalette`, called by S2C `0x8C` at
  `0x6FB5D7F5` when `otherId == gpPlayer->dwUnitId`): for `ownerId`'s pets with `classId` in
  `{363 necroskeleton, 364 necromage}`, calls `0x6FAD1B10` (`owner -> local` relation bit `0x08`),
  computes `newIdx = hostile ? 0 : 1`, writes `[pGfx+0x38] = newIdx` (`paletteIndex`) only when
  `oldActive == [pGfx+0x34]` (`basePaletteIndex`), then writes `[pGfx+0x34] = newIdx`.
  (`basePaletteIndex` / `paletteIndex` tracking was introduced in `697f16ce`; compatibility
  `petDrawFriendly` now follows the same `oldActive === oldBase` guard and `changeclass` `#142`
  clears `basePaletteIndex` alongside `paletteIndex`.)
- `D2Client:0x6FAD1CC0` (`RosterPets_RefreshPetType4Palette`, sole caller `0x6FB4E3B4` S2C `0x75`):
  for all pets with `petType == 4` (`PetType.txt` row 4 = `skeleton`), calls `0x6FAD1B90 -> 0x6FB4DC60`
  and **unconditionally** writes both `[pGfx+0x34] = newIdx` (`basePaletteIndex`) and
  `[pGfx+0x38] = newIdx` (`paletteIndex`) (`0x6FAD1D17`, `0x6FAD1D21`).

## 4. Roster Display Name & Sort (`0x6FB4D850`, `0x6FB4DA70`)

- `D2Client:0x6FB4D850` (`Roster_GetPlayerDisplayName`): looks up `pUnit->dwUnitId` via
  `0x6FB4D630` (active roster `unitId` or corpse GUID in `roster+0x38`, rejecting only `0xFFFFFFFF`),
  returns `pRoster+0x66` (`"%s {%s}"` when clan tag non-empty at `0x6FB4D37C`, else `szName`),
  falling back to `D2Common.#10920` (`pPlayerData->szName`). Party panel row builder `0x6FB271CE`
  likewise copies `[ebp+0x66]`. Wired via `ClientWorld.getPlayerDisplayName` into S2C `0x5A`,
  `hud-world-sync.ts` (self header + member rows, allowing `pid === 0`), `party-trade-panel.ts`,
  and `session-render-builder.ts` (self, remote players, and player corpses).
- `D2Client:0x6FB4DA70` (`Roster_SortList`): buckets `g_pRoster` by `u16 partyId` (`0x6FB4D910`),
  sorts each bucket by signed i32 `killCount` desc (`0x6FB4D160`) when `(arenaFlags & 0x02) !== 0`
  else unsigned bytewise `strcmp(szName)` asc (`0x6FB4D1C0`), sorts buckets by unsigned `u16 partyId`
  asc (`0x6FB4D040`, `0xFFFF` last), promotes local party bucket + self when `localPartyId != 0xFFFF`
  (`0x6FB4CFC0`), flattens (`0x6FB4CF60`), and promotes self to head when `localPartyId == 0xFFFF`
  (`0x6FB4CF10`). S2C `0x65 PlayerKillCount` (`0x6FB5D890`) is hoisted above `if (id !== 0)` using
  `0x6FB4D630`, sign-extends the 16-bit count, and invokes `0x6FB4DA70` (`0x6FB5D8B5`/`0x6FB5D8C6`).
  `ClientWorld.party` rebuilds Map order in-place via `sortRosterMap0x6FB4DA70`, and
  `getOrderedPartyRosterImpl` applies the same bucket and in-bucket ordering.

## 5. SaveCharacterD2S (`0x6FB5C530`)

- Called by S2C `0xB3 SaveChunk` at `0x6FB5CDF4` when `offset === totalSize`.
- Validates `size >= 8`, magic `u32[0] == 0xAA55AA55`, and minimum length (`version <= 0x5B ? 0x82 : 0x14F`).
- Extracts the `u16` character flags/progression word (`+0x18` for `version <= 0x5B`, `+0x24` for
  `version > 0x5B`) into `WORD [pGameInfo + 0x1EB]` (`QuestLogState.classicEndgameTitleBits` and
  `OnlineSession` cached `CharSummary` entry) and writes `"%s%s.d2s"` (`"wb"`).
- `session-event-processor.ts` consumes `world.lastCompletedSave` when a header-valid save finishes
  and dispatches `host.onCompletedSaveD2s(bytes, flagsWord)` to `OnlineSession` (and the optional
  `onSaveCharacterD2s` persistence sink, wired in `main.ts` for single-player sessions only so
  realm sessions cannot overwrite local saves).
