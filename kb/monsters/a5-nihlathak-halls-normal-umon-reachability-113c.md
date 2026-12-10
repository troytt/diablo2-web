# Act 5 Nihlathak's Halls (`L122..L124`) Normal: Which `umon` Classes Can Spawn (v1.13c)

## Summary

`Levels.txt` `umon1..25` has **two** consumers in Normal difficulty, both through
`MONSTER_ChooseMonsterClass` (`0x6FCFF4A0`) with its elite flag (`eax = 1`):

1. the per-room elite-pack roll `0x6FCFF080` inside the room-population routine `0x6FC67A20`,
   bounded by `MonUMin` / `MonUMax`;
2. the DS1 monster-preset spawner `0x6FC67CF0`, for `MonPlace` entries `place_unique_pack` (`2`)
   and `place_champion` (`3`), with **no** `MonUMin` / `MonUMax` gate.

For the three combat levels of Nihlathak's Temple this gives:

| Level | `mon` (Normal) | `umon` | Elite roll (consumer 1) | DS1 `place_*` preset (consumer 2) | `umon` reachable in Normal? |
| --- | --- | --- | --- | --- | --- |
| `122` Halls of Anguish | `438`, `507` | `437`, `507` | never (`MonUMin = MonUMax = 0`) | none | **no** — `437:reanimatedhorde2` cannot spawn here |
| `123` Halls of Pain | `439`, `530`, `546` | `438`, `530`, `545` | never (`0 / 0`) | none | **no** — `438` and `545:baaltaunt` cannot spawn here |
| `124` Halls of Vaught | `458`, `472`, `547` | `458`, `472`, `546` | never (blank = `0 / 0`) | **one `place_champion` in each of the four layouts** | **yes** — a champion pack of `458`, `472` or `546:putriddefiler1` |

Coverage consequences:
- `545:baaltaunt` and `437:reanimatedhorde2` cannot be observed on `L123` / `L122` in Normal by any
  seed or route. `437` is a `mon` class on `L115`; `545` is in no `mon` list of any level, but the
  Worldstone Keep `Act 5 - Baal Prev *` DS1s carry a direct `baaltaunt` monster preset (audit
  below), so it has a preset source outside these levels.
- `546` **can** appear on `L124` (it also is a `mon` class on `L123`).

An earlier revision of this document claimed that elite packs were the only `umon` consumer and
that `umon` was dead data on all three levels. That was wrong for `L124`; see Evidence 4–6.

## Evidence 1 — `Levels.txt` (`data\global\excel\Levels.txt` of the mounted 1.13c MPQ set)

| `Id` | `Name` | `MonDen` | `MonUMin` | `MonUMax` | `MonUMin(N)` | `MonUMax(N)` | `MonUMin(H)` | `MonUMax(H)` | `umon1..3` |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 122 | Act 5 - Temple 1 | 700 | 0 | 0 | 2 | 3 | 6 | 7 | `reanimatedhorde2`, `bloodlord2` |
| 123 | Act 5 - Temple 2 | 700 | 0 | 0 | 2 | 3 | 6 | 7 | `reanimatedhorde3`, `deathmauler2`, `baaltaunt` |
| 124 | Act 5 - Temple Boss | 700 | (blank) | (blank) | (blank) | (blank) | (blank) | (blank) | `minion6`, `succubus4`, `putriddefiler1` |

`baaltaunt` occurs in exactly one cell of the whole table (`L123` `umon3`). For comparison the
neighbouring Normal levels do have an elite budget (`L113`: `0..1`, `L117`: `2..3`, `L125..L127`:
`0..1`). `L128..L131` also have `0 / 0` in Normal, which by itself says nothing about their DS1
presets — each level needs its own preset audit.

## Evidence 2 — Elite Bounds Are Loaded Per Difficulty (`samples/d2/D2Game.dll`)

Monster-region init (`ebp = nDifficulty`, `eax = pLevelsTxt`, `esi = pMonsterRegion`):

```asm
6fceabd8: call   0x6fc2a74e                    ; DATATBLS_GetLevelsTxtRecord(levelId)
6fceabe2: mov    DWORD PTR [esi+0x2c0], ebx    ; pMonsterRegion->nLevelId
6fceabe8: mov    edx, DWORD PTR [eax+ebp*4+0x1c]
6fceabec: mov    DWORD PTR [esi+0x2b8], edx    ; MonDen[diff]
6fceabf2: mov    cl, BYTE PTR [eax+ebp*1+0x28]
6fceabf6: mov    BYTE PTR [esi+0x2bc], cl      ; nMonUMin = MonUMin[diff]
6fceabfc: mov    dl, BYTE PTR [eax+ebp*1+0x2b]
6fceac00: mov    BYTE PTR [esi+0x2bd], dl      ; nMonUMax = MonUMax[diff]
```

## Evidence 3 — Consumer 1: The Elite Roll Needs `spawned < MonUMin` Or `spawned < MonUMax`

`0x6FCFF080` (`eax = pMonsterRegion`, `[esp+4] = pRoom`); returns `0` for "elite pack":

```asm
6fcff081: mov    cl, BYTE PTR [eax+0x2bd]      ; nMonUMax
6fcff087: mov    dl, BYTE PTR [eax+0x2bc]      ; nMonUMin
6fcff096: mov    cl, BYTE PTR [eax+0x2c8]      ; unique packs spawned so far
6fcff09c: cmp    cl, dl
6fcff0a4: jae    0x6fcff0fc                    ; spawned >= MonUMin -> skip catch-up roll
...                                            ; catch-up roll -> xor eax,eax / ret (elite)
6fcff0fc: cmp    cl, BYTE PTR [esp+0xf]        ; spawned vs nMonUMax
6fcff100: jae    0x6fcff132                    ; spawned >= MonUMax -> normal pack
...                                            ; rand % 100 <= 5 -> elite
6fcff132: ...                                  ; normal pack (non-zero return)
```

With `nMonUMin = nMonUMax = 0` and an unsigned `spawned >= 0`, both `jae` branches are always
taken: the function can only return "normal pack". Its only caller is the room-population routine
(`0x6FC67A20 .. 0x6FC67CE4: ret 0x8`), which reaches its elite class pick only on a `0` return:

```asm
6fc67b8e: call   0x6fcff080
6fc67b9d: sub    eax, 0x0
6fc67ba0: je     0x6fc67c79                    ; elite pack
...
6fc67c81: mov    eax, 0x1                      ; bChampionOrUnique = 1
6fc67c8a: call   0x6fcff4a0                    ; -> umon[rand % nNumUMon] in Normal
```

`0x6FCFF4A0` reads `umon` only when `eax != 0` **and** `pGame->nDifficulty == 0`
(`0x6FCFF4B7..0x6FCFF4D9`). It has four call sites. Two are in the room-population routine:
`0x6FC67B78` (`xor eax,eax`, normal pick) and `0x6FC67C8A` (elite, gated as above). The other two
are **not** in that routine — see Evidence 4.

## Evidence 4 — Consumer 2: DS1 Preset Spawner `0x6FC67CF0` (No `MonUMin` / `MonUMax` Gate)

`0x6FC67CF0` starts right after the room-population routine's `ret 0x8` / `int3` padding
(`0x6FC67CE4..0x6FC67CEF`), returns with `ret 0x10`, and has five callers (`0x6FC56856`,
`0x6FC5BCF4`, `0x6FC5BD83`, `0x6FC7CFD4`, `0x6FD01392`). It switches on the `MonPlace` code:

```asm
6fc67e6d: lea    eax, [edi-0x2]                ; MonPlace code - 2
6fc67e70: cmp    eax, 0x1e
6fc67e73: ja     0x6fc68210
6fc67e79: movzx  edx, BYTE PTR [eax+0x6fc68240]; index bytes: 00 01 02 03 08 08 04 08 05 05 08 ...
6fc67e80: jmp    DWORD PTR [edx*4+0x6fc6821c]  ; table: 6fc67f5b, 6fc67fa9, 6fc6801d, 6fc67f0e, ...
```

`MonPlace.txt` row `2` is `place_unique_pack` (-> slot `0` = `0x6FC67F5B`) and row `3` is
`place_champion` (-> slot `1` = `0x6FC67FA9`). Both load the elite flag unconditionally:

```asm
6fc67f5b: push   esi
6fc67f5c: call   0x6fc2b204
6fc67f65: mov    edx, DWORD PTR [edi+eax*4+0xf0] ; pGame->pMonsterRegion[levelId]
6fc67f74: mov    eax, 0x1                        ; bChampionOrUnique = 1
6fc67f7b: call   0x6fcff4a0
...
6fc67f9a: call   0x6fc44c70                      ; spawn unique pack
...
6fc67fa9: push   esi
6fc67faa: call   0x6fc2b204
6fc67fb3: mov    edx, DWORD PTR [edi+eax*4+0xf0]
6fc67fc2: mov    eax, 0x1                        ; bChampionOrUnique = 1
6fc67fc9: call   0x6fcff4a0
```

Neither path calls `0x6FCFF080` or reads `pMonsterRegion + 0x2BC / 0x2BD`. The kernel ports this in
`src/d2kern-113c/game/room-presets-113c.ts` (`MONSTER_ChooseMonsterClass113c(m, 1, ...)` for the
two place codes).

## Evidence 5 — DS1 Monster-Preset Audit (`LvlPrest.txt` + `MonPreset.txt` Act 5 + The DS1 Files)

Type-`1` (monster) objects of every `Act 5 - Temple *` layout, resolved through the Act 5 rows of
`MonPreset.txt` (index `18 = place_deadbarb`, `23 = place_reanimateddead`, `29 = baaltaunt`,
`39 = Pindleskin`, `49 = place_champion`; Act 5 has no `place_unique_pack` row):

| `LvlPrest` row (`Def`) | Level | DS1 file: monster presets |
| --- | --- | --- |
| `Act 5 - Temple Entrance` (1088) | `L121` | `tempEnter.ds1`: `Pindleskin` ×1, `place_reanimateddead` ×33 |
| `Act 5 - Temple NE` (1042) | `L122` / `L123` maze | `tempNE01.ds1`: `place_deadbarb` ×1; `tempNE02.ds1`: none |
| `Act 5 - Temple NW` (1043), `SE up` (1044), `SW` (1045) | maze | `tempNW01/02`, `tempSE01/02`, `tempSW01/02`: none |
| `Act 5 - Temple NE Down` (1046) | maze | `tempNEdown.ds1`: `place_deadbarb` ×1 |
| `NW Down` (1047), `SW Down` (1048) | maze | none |
| `NE / NW / SE / SW Waypoint` (1049..1052) | maze | none |
| `Act 5 - Temple Final Room` (864, `LevelId = 124`) | `L124` | `NihlE.ds1`, `NihlN.ds1`, `NihlS.ds1`, `NihlW.ds1`: **`place_champion` ×1 each** |

So no `L122` / `L123` layout contains a `place_champion`, a unique-pack place or a `baaltaunt`
preset, while every `L124` layout contains exactly one `place_champion`.

Side audit for class `545`: all eight `Act 5 - Baal Prev NEW / NSE / NSW / SEW` layouts
(`Def 1074..1077`, `baal*up01/02.ds1`) carry one direct `baaltaunt` preset each.

## Evidence 6 — Real-DLL And Kernel Observations

- Real DLL, A5Q4 cell re-run on map seed `1` (scratch probe, not a committed fixture): zero
  divergence over 4779 frames; the DLL trace has three class-`546` units on level `124`
  (unit ids `142..144`, first seen at frame `1964`) in addition to the `546` units on level `123`.
- The five committed A5G3 real-DLL traces show `546` on level `123` only.
- Kernel room data on six seeds: `L122` and `L123` rooms use `LvlPrest` `Def` `1042..1052` only
  (the `Temple NE/NW/SE/SW*` rows audited above).
- Monster-region contents for 28 map seeds: `L122 = {438, 507}`, `L123 = {439, 530, 546}`,
  `L124 = {458, 472, 547}` on every seed.
- 30 seeds × the `L121/L122` sweep and 30 seeds × the `L123` sweep on the bot: no `437` on `L122`
  and no `438` / `545` on `L123` in any run. (`438` does appear on `L121`: the 33
  `place_reanimateddead` presets of `tempEnter.ds1`.)

## Evidence 7 — Evil Urns Use The `mon` Table

The Evil Urn (`Obj 466`, operate fn `68` -> `0x6FC8EDB0`) ambush picks its class from the level's
monster region (`mon`), not from `umon`:

```asm
6fc8ee71: mov    eax, DWORD PTR [edx+eax*4+0xf0] ; pGame->pMonsterRegion[levelId]
6fc8ee78: movzx  ecx, BYTE PTR [eax+0x10]        ; entry count
6fc8ee88: add    eax, 0x14                       ; first entry (stride 0x34)
6fc8ee94: movsx  edi, WORD PTR [ecx]             ; entry class id
...
6fc8eedb: call   0x6fc44950                      ; spawn that class, then roll unique UMods
```

## Tests

`tests/oracle/k8b/a5-l124-place-champion-umon-113c.test.ts` pins the table and DS1 facts of
Evidence 1 and 5 (no Normal elite budget on `L122..L124`, `MonPlace[3] = place_champion`, one such
preset per `Temple Final Room` DS1, none in the `Temple NE/NW/SE/SW*` layouts).

## Related

- `kb/monsters/d2game-room-monster-density-113c.md` (§4–§5: elite roll and `umon` selection).
- `kb/monsters/a5-l110-normal-monden0-113c.md` (the analogous `L110` Normal finding, with its own
  DS1 preset audit).
