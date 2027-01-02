# D2Client v1.13c — cast-start weapon / ammunition gates, target coordinates, unit filter

Facts verified against the v1.13c `D2Client.dll` / `D2Common.dll` disassembly for Wave C3d cluster A (`#2193`).
TS ports: `src/common/items/active-weapon-113c.ts`, `src/client/world/skill-targeting-113c.ts`,
`cltStSucceeds113c` in `src/client/world/world-skill-missiles.ts`.

## Ammunition check `0x6FB50A30` (`eax = pUnit`)

Called by `SkillCltStFunc[11]` (`0x6FAC4F30`), `[13]` (`0x6FAC5500`), `[2]` (`0x6FB50E70`), `[1]` (`0x6FB50EA0`).

1. `pUnit == NULL` -> 0; unit type != player -> 1.
2. `w = D2Common.#10641(pUnit, 0)`; `NULL` -> 1.
3. `D2Common.#10543(w)` (`0x6FD74EB0`: `ItemTypes.txt` `Shoots` (+0x0C) of the item's own type row) non-zero:
   strict flag cleared; if the used skill id (`#10511` + `#10601`) is 0 and item stat `0x9D` (157
   `item_magicarrow`) on `w` is non-zero -> 1.
4. Scan body locations 4 then 5 (`#11139`): skip an empty slot; with the strict flag set skip any item that is not
   `w`; the first item with `#10048` (`0x6FD72E20`: `Items.txt +0x132` `stackable`) or `#10711` (`0x6FD74C30`:
   `ItemTypes.txt +0x10` `Throwable`, own type row only) or stat `0x7D` (125 `item_throwable`) returns
   `#10104(item)`. Nothing found -> 0. Consequences: an unequipped quiver never counts, a melee weapon fails, and
   the quiver type is not compared with the bow type.

`D2Common.#10104` (`0x6FD7A170`): `NULL` -> 0; stat 70 (`quantity`) > 0 -> 1; else stat 125 != 0 -> 1 (and stat 70
is written as 0); else `0x6FD760F0` (`Items.txt +0xE8` `maxstack` + stat 254, capped 511) `<= 0` -> 1; else 0.
A stackable base without a quantity stat therefore reads as empty.

- `CltSt[2]` (`0x6FB50E70`): `0x6FB50A30 != 0` and `#10641(pUnit, 0) != NULL`.
- `CltSt[1]` (`0x6FB50EA0`): `#10889` (`0x6FD94350`: weapon class 1 `bow` or 7 `xbw`) -> `0x6FB50A30 != 0`;
  else `#10641` weapon of item type `0x26` (`tpot`, `#10744`) -> 0; else 1.
- A failed `SkillCltStFunc` (`0x6FB52037..0x6FB52071`) clears the used skill and sets player / monster mode 1 for
  EVERY skill; `stsuccessonly` only additionally skips the start sound / overlay.

## Active weapon `D2Common.#10641` (`0x6FD81B90`, `(pUnit, bCheckSkill)`)

- No inventory (`[unit+0x60]`) -> `NULL`.
- Default `C` = item out-param of `0x6FD70700`: right-arm item if usable (`0x6FD73EF0`: item flags `0x100` and
  `0x4000` clear) and of type `weap` (`0x2D`), else the left-arm item under the same test, else `NULL`.
- `0x6FD80530` false (only Barbarian 4 / Assassin 6 players and monster classes 417 / 418 dual wield), or no used
  skill -> `C`.
- Otherwise `Skills.txt weapsel` (+0x168) of the used skill selects through `0x6FD70830(inv, hand)`:
  0 -> hand 5 if a weapon else hand 6; 1 -> hand 6; 2 -> hand 5 unless both hands hold weapons and skill flag
  `0x2000`; 3 -> hand 6 when `frame != 0 && (!bCheckSkill || (flag26 ? frame % 2 : frame > 5))`, else hand 5
  (`frame = [unit+0x38] >> 8`; `flag26` = unit flag2 `0x04000000`, written only by `D2Game`, never by the
  client); 4 -> `NULL` with no fallback. A pick that is not a usable weapon falls back to `C`.
- `0x6FD70830(inv, hand)`: items of weapon class 2 / 3 / 0xC (`1hs` / `1ht` / `ht1`, table `0x6FDEF028`): hand 5
  = the composit weapon (`0x6FD70320`), hand 6 = the one that is not; other items match when `Items.txt`
  `component` equals `hand` (5 for every non-bow weapon, 6 for bows; no armor row has 5 or 6).
- `0x6FD70320`: the arm item (left arm tested first) of type `weap` whose unit id equals the inventory weapon GUID
  (`pInventory+0x1C`, -1 = none). `0x6FD70620` (arm insert) gives the GUID to the inserted usable weapon when
  there is no composit weapon or the composit weapon is a `tpot`; `0x6FD6FC70` (arm removal) clears a matching
  GUID and hands it to the usable item left in the other arm. The first weapon put into either arm is thus the
  composit weapon.

`CltDo[2]` (`0x6FB52F60`, Throw / Left Hand Throw): ORs unit flag `0x40`; `#10641(unit, 0) == NULL` -> return 0;
missile = `#10321` (`Items.txt missiletype`); item type == `tpot` (`#11088`) -> lob `0x6FB69A80` at the
`0x6FB51340` coordinates, else `0x6FB515C0`; the skill level argument is the constant 1 in both.
`CltDo[42]` (`0x6FB771D0`, Double Throw): `#10641(unit, 1)`; return 0 when `NULL`, when the weapon is NOT
type-throwable yet carries stat 125, or when `missiletype` is `<= 0` / out of range; passes the caller's level.

## `GetSkillTargetCoordinates` `0x6FB51340`

Target unit position (`#10392` after the `0x6FADA0B0` sync, which only drops a target unit that no longer exists),
else the path target (`#10983` / `#10764`). If EITHER coordinate is 0 -> `0x6FB50B30`: unit position +
`dx = {0,-1,-2,-1,0,1,2,1}[dir >> 3]`, `dy = {2,1,0,-1,-2,-1,0,1}[dir >> 3]` (`dir = #10663`). Always returns 1; a
non-zero target equal to the caster position is kept.

## Target-room validators `CltSt[17]` (`0x6FB23C10`) / `CltSt[22]` (`0x6FB78510`)

`pRoom = #10331(caster)` (`NULL` -> 0); coordinates from `0x6FB51340`; `0x6FAB1400(pRoom, x, y)` returns `pRoom`
when it contains the point, else the first near room (`D2Common.#10383`) containing it, else `NULL` -> 0; unless
`Skills.txt InTown` is set a town room (`#10057`) -> 0. No collision test. `#10057(NULL)` is 0.

`CltSt[5]` (`0x6FAF09B0`): target unit required; caster room and target room each not town; target type 0 / 1;
`0x6FB562A0(target, caster) != 0`. There is no life test (`0x6FB562A0` only special-cases dead players).

## Unit filter `0x6FB51620` (`esi = target, ebx = filter, [esp+4] = owner`)

| bit | test |
| --- | --- |
| `0x0001` / `0x0002` | player / monster (jump table `0x6FB5184C`) |
| `0x0010` | object (unit type 2) |
| `0x0008` | missile (unit type 3) whose `Missiles.txt` flag bit 1 (`Explosion`) is clear |
| `0x0020` | item |
| `0x1000` | dead only: player mode 17 / monster mode 12; without it modes 17 / 12 and 0 are rejected |
| `0x0004` / `0x4000` / `0x40000` | monster: undead only (`#10239`) / not `MonStats.boss` (`#10064`) / not `primeevil` (`#10278`) |
| `0x0080` / `0x0400` | unit flag `0x04` / `0x08` set |
| `0x0100` | target room not town |
| `0x10000` | allied (`0x6FB50EE0`); an allied monster needs a `MonStats` row without `npc` |
| `0x8000` | `0x6FB562A0(target, owner)` |
| `0x20000` | `D2Common.#11138(owner, target, 0)` |
| `0x80000` | state 86 (`0x56`) absent |
| `0x0200` | both rooms present and `#11076` ray with mask 4 clear |

`0x6FB51860`: filter 0 -> `0x583`; with `0x2000` near rooms that are town rooms are skipped. The homing retarget
`0x6FB61270` calls it with filter `0xA283`, radius `Missiles.txt +0x3C` and callback `0x6FB509F0` (excluded id
-1), i.e. it takes the candidate with the smallest unit id, not the nearest.

## Item cast `0x6FB79030` with `ItemCltCheckStart` (`#74`, `#83`)

After the temporary state `0x76` removal it calls the regular start `0x6FB51CF0(unit, skillId, -1, level)`:
caster room in town without `InTown` -> fail; `SkillCltStFunc` 0 -> used skill cleared, mode 1, return 0 (state
`0x76` is NOT put back on this path); success -> `stsound` (+0xFC), state `0x76` restored, then `ItemCastSound`,
`ItemCastOverlay` and `ClientDo` `0x6FB52C90`, whose tail (`0x6FB52E4B..`) returns 0 before `dosound` when the Do
function returned 0 and otherwise plays `dosound`, then `tgtsound`, then `tgtoverlay`. `0x6FB51CF0` also switches
the unit to the skill's animation mode on this path (not modelled by the client port).
