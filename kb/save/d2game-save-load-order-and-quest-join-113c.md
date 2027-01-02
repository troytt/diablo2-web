# Diablo II v1.13c Save-Load Order and the Quest Join (`D2Game:0x6FC761A0`)

What the real `D2Game.dll` has finished loading from a `.d2s` by the time the quest join
`0x6FC55090` runs, which join callbacks depend on it, and how the TS kernel bridge orders the same
steps. Listings are `objdump -d -M intel` output of `samples/d2/D2Game.dll` (image base
`0x6FC20000`).

## 1. Caller: save load first, quest join second

```asm
6fc761a0: push ebx
...
6fc761d1: mov  eax,DWORD PTR [ebp+0x180]    ; pClient save size
6fc761d9: mov  ecx,DWORD PTR [ebp+0x17c]    ; pClient save buffer
6fc761df: jne  0x6fc761eb
6fc761e2: mov  eax,0xe                      ; no save data
...
6fc76201: call 0x6fc76140                   ; load the whole save, creates the player unit
6fc76206: test eax,eax
6fc76208: je   0x6fc76217
6fc7620d: mov  DWORD PTR [ebx],0x0          ; load failed: no unit, no join
6fc76214: ret  0x14
6fc76217: cmp  DWORD PTR [ebx],0x0
6fc7621a: je   0x6fc7623d
6fc7621c: mov  edi,DWORD PTR [esp+0x14]     ; pGame
6fc76220: mov  al,BYTE PTR [edi+0x6a]
6fc76223: cmp  al,0x1
6fc76225: je   0x6fc7622b
6fc76227: cmp  al,0x2
6fc76229: jne  0x6fc76232
6fc7622b: mov  esi,ebp
6fc7622d: call 0x6fc69630                   ; CLIENTS_FreeSaveDataBuffer
6fc76232: mov  ecx,DWORD PTR [ebx]
6fc76234: push 0x0                          ; bSkipRestore = 0
6fc76236: push ecx                          ; pPlayer
6fc76237: push edi                          ; pGame
6fc76238: call 0x6fc55090                   ; quest join
```

Between the save load and the quest join the only call is the conditional release of the client's
save buffer. The second save-load join site has the same shape (`0x6FC763FB` load, `0x6FC7640E`
join).

`0x6FC76140` validates the header and dispatches on the save version: `<= 0x5B` ->
`0x6FC75E10`, otherwise `0x6FD0DB50`.

## 2. Order inside the v96 loader `0x6FD0DB50`

Every step returns non-zero on failure and aborts the load (`0x6FD0DD13`).

| # | Call site | Callee | What it loads |
|---|---|---|---|
| 1 | `0x6FD0DB81` | `0x6FD0D250` | header, creates the player unit |
| 2 | `0x6FD0DBD3` | `0x6FD0B560` | `Woo!` quest words |
| 3 | `0x6FD0DBEA` | `0x6FD0B4E0` | `WS` waypoints |
| 4 | `0x6FD0DC00` | `0x6FD0B440` | `0x7701` NPC intro flags |
| 5 | `0x6FD0DC29` | `0x6FD0BDA0` | `gf` stats (`cmp cx,0x6667` at `0x6FD0BDEF`) |
| 6 | `0x6FD0DC60` | `0x6FD0CA60` | `if` skills (`0x6FD0CA77`) |
| 7 | `0x6FD0DC83` | `0x6FD0CB50` | player item list (`0x6FD0CBA5` -> `0x6FC74810`) |
| 8 | `0x6FD0DCA6` | `0x6FD0CF30` | corpse item list (`JM` check at `0x6FD0CFA7`) |
| 9 | `0x6FD0DCC0` | `0x6FD0D960` | mercenary unit |
| 10 | `0x6FD0DCDA` | `0x6FD0CBD0` | `jf` mercenary items (`0x6FD0CBF2`, items via `0x6FD0CC31` -> `0x6FD0CB50`) |
| 11 | `0x6FD0DCEF` | `0x6FC68950` | mercenary stat packets (only when a mercenary was created) |
| 12 | `0x6FD0DD06` | `0x6FD0D880` | `kf` iron golem (`0x6FD0D8A2`) |
| 13 | `0x6FD0DD9A` | `0x6FD0CC90` | final fix-ups, including the saved hand skill through `0x6FCC2100` (`0x6FD0CE96`) |

The legacy loader `0x6FC75E10` also finishes these before it returns: quests `0x6FC75EB7`,
waypoints `0x6FC75ED5`, NPC intro `0x6FC75EF3`, hand skills `0x6FC75FEA` / `0x6FC75FFE`, items
`0x6FC76038` (-> `0x6FC75050` -> `0x6FC74810`).

So when `0x6FC55090` runs, the player already has its quest words, waypoints, NPC intro flags,
stats, skills, inventory, corpse, mercenary, golem and hand skills.

## 3. Which join callbacks read the inventory

`0x6FC55090` calls every quest node's `+0xD4` callback for the first joiner (`0x6FC55165..0x6FC551AD`)
or `+0xD8` for later joiners (`0x6FC55395..0x6FC553E7`), then the `+0xF0` filters of quests
`1, 8, 0x12, 0x16, 0x1F`. The inventory is read through `ITEMS_FindQuestItemByBaseCode`
(`0x6FC2E660`). Direct call sites inside each callback:

| Slot | Callback | Quest | `0x6FC2E660` call sites |
|---|---|---|---|
| `+0xD4` | `0x6FC81540` | A1Q4 | `0x6FC81679`, `0x6FC8168D` |
| `+0xD4` | `0x6FC81A80` | A1Q5 | `0x6FC81A91` |
| `+0xD4` | `0x6FCE41D0` | A2Q1 | `0x6FCE421C` |
| `+0xD4` | `0x6FCE3A80` | A2Q2 | `0x6FCE3AAC`, `0x6FCE3ABD`, `0x6FCE3AD0`, `0x6FCE3AE3` |
| `+0xD4` | `0x6FCE3320` | A2Q4 | `0x6FCE3386` |
| `+0xD4` | `0x6FD03B40` | A3Q1 | `0x6FD03B93`, `0x6FD03BA6` |
| `+0xD4` | `0x6FD06000` | A3Q2 | `0x6FD06025` |
| `+0xD4` | `0x6FD050C0` | A3Q4 | `0x6FD05135` |
| `+0xD4` | `0x6FCD9830` | A4Q2 | `0x6FCD985D`, `0x6FCD98A1` |
| `+0xD4` | `0x6FC77E80` | A5Q3 | `0x6FC77E96` |
| `+0xD8` | `0x6FC818D0` | A1Q4 | `0x6FC818E3`, `0x6FC818F4` |
| `+0xD8` | `0x6FC81C00` | A1Q5 | `0x6FC81C0E` |
| `+0xD8` | `0x6FCE39B0` | A2Q2 | `0x6FCE39C5` |
| `+0xD8` | `0x6FD06A60` | A3Q1 | `0x6FD06A7B`, `0x6FD06A91` |
| `+0xD8` | `0x6FD041A0` | A3Q2 | `0x6FD041AF` |
| `+0xD8` | `0x6FD06F60` | A3Q4 | `0x6FD06F72` |
| `+0xD8` | `0x6FCD8CC0` | A4Q2 | `0x6FCD8CCF` |
| `+0xD8` | `0x6FC77DD0` | A5Q3 | `0x6FC77DE1` |

The other 20 `+0xD4` targets, the other 4 `+0xD8` targets and the 5 `+0xF0` targets
(`0x6FC806E0`, `0x6FCE24A0`, `0x6FD02B70`, `0x6FCD8A70`, `0x6FC76D10`) contain no direct call to
`0x6FC2E660`. The full target list is the `switch` in `dispatchQuestJoinNodeCallback113c`
(`src/d2kern-113c/game/quests-join-113c.ts`). `0x6FC79450` (A5Q4, `+0xD4`) reads an NPC intro flag
through `0x6FC89590`.

Example, A2Q1 (`0x6FCE41D0`), quest word `9`:

```asm
6fce41ec: push 0x0
6fce41ee: push 0x9
6fce41f0: push esi                          ; player quest record
6fce41f1: call 0x6fc2a568                   ; bit 0 set?
6fce41fd: jne  0x6fce4295
6fce4203: push 0x5
6fce4208: call 0x6fc2a568                   ; bit 5 set?
6fce420f: jne  0x6fce424c
6fce4217: push 0x20737361                   ; 'ass ' Book of Skill
6fce421c: call 0x6fc2e660
6fce4221: test eax,eax
6fce4223: jne  0x6fce424c                   ; found: keep the bits
6fce4225: push eax                          ; not found: clear bits 0, 1, 15, 5
6fce4229: call 0x6fc2a586
6fce4233: call 0x6fc2a586
6fce423d: call 0x6fc2a586
6fce4247: call 0x6fc2a586
```

## 4. Real-DLL observations

Headless real-DLL oracle, map seed `12345`, `C2S 0x40` on frame 5, reply on frame 6:

| Save | Quest item | Real DLL | TS with the join before the item load |
|---|---|---|---|
| `k4-act2-quest.d2s` (word `9` loads as `0x0021`) | `ass` | `0x28` word `9` = `0x0021` | word `9` = `0x0000` |
| `k4-act3-quest.d2s` | `j34` | `0x52` byte `21` = `0x02` | byte `21` = `0x00` |
| `k4-act4-quest.d2s` with word `9` patched to `0x2021` | none | `0x28` word `9` = `0x0000` | `0x0000` |

The third row is the same quest word without the item: the real DLL clears it, so the first row's
`0x0021` is the item lookup succeeding, not the callback being skipped.

## 5. Join-burst packet order on a real server

The item load queues the item-quantity packets `S2C 0x22` for tomes (`22 00 00 01 00 00 00 db 00 01 ..`,
`.. d9 ..`), so the load order is visible to the client: on a real 1.13c D2GS the `0x22` records come
before the quest join's `0x5E` / `0x28` / `0x29`. Game-connection S2C opcodes at the start of the
real-server captures in `tests/fixtures/netproto/`:

| Capture | Join burst (first records) |
|---|---|
| `02-d2gs-town-walk-chat.d2cap` | `af 01 00 02 59 aa 76 94 22 22 5e 28 29 0b 5f ...` |
| `03-d2gs-items-npc-skills.d2cap` | `af 01 00 02 59 aa 76 94 22 22 5e 28 29 0b 5f ...` |
| `04-d2gs-idle-60s.d2cap` | `af 01 00 02 59 aa 76 94 22 22 5e 28 29 0b 5f ...` |
| `05-d2gs-vendor-open.d2cap` | `af 01 00 02 59 aa 76 94 22 22 5e 28 29 0b 5f ...` |
| `06-d2gs-vendor-buy-sell.d2cap` | `af 01 00 02 59 aa 76 94 22 22 5e 28 29 0b 5f ...` |
| `07-d2gs-vendor-repair.d2cap` (no `0x22`) | `af 01 00 02 59 aa 76 94 5e 28 29 0b 5f ...` |

The headless real-DLL oracle traces do not contain these handshake-phase packets, so this order is
only observable in server captures.

Twelve of the sixteen `.d2cap` files under `tests/fixtures` that contain a `0x5E` have `0x22` records
in the join burst; in all twelve every `0x22` precedes `0x5E` and none sits between `0x5E` and
`0x03`. The other four have no `0x22`.

### 5.1 `S2C 0x21` from equipped items: disassembly only

Saves whose equipped items change skill-related stats also queue `S2C 0x21` (`0x6FCAD5F0`, opcode
written at `0x6FCAD63D`) during the item load. The emitter on that path is the player stat-change
callback `0x6FCF9470` (installed at `0x6FC5865F`; call to `0x6FCAD5F0` at `0x6FCF97D8`), which
fires while `0x6FC74810` places the loaded items (`0x6FC748D3` / `0x6FC74993` -> `0x6FC745D0`,
`0x6FC7466C` -> `0x6FCF60D0`, equip -> stat list update -> callback). The other load-path caller of
`0x6FCAD5F0` is `0x6FC9B0A0`, called from unit creation (`0x6FD0D3FD` inside `0x6FD0D250`). Both
run before `0x6FC55090`. The hand-skill routine `0x6FCC2100` has no call path to `0x6FCAD5F0`
within three call levels.

The step from the equip to the callback goes through `D2Common` stat-list code and was followed
in the TS ports (same call stack: `0x6FC74810` -> `0x6FC745D0` -> `0x6FCF60D0` -> stat list ->
`0x6FCF9470` -> `0x6FCAD5F0`), not instruction by instruction in `D2Common.dll`. No capture in the
repository contains a `0x21` in a join burst, so the position of `0x21` ahead of `0x5E` rests on
this disassembly and has no direct server observation. Three committed recordings have such
records (`nec-curse`, `nec-pb`, `nec-sommon`).

With the quest join ahead of the item load the TS kernel produced `59 75 5e 28 29 22 22 03`; with
the DLL order it produces `59 75 22 22 5e 28 29 03`.

## 6. TS kernel bridge

`enterGameAndSyncWorld` (`src/server/net/d2gs-kernel-bridge-113c.ts`) now calls
`loadInitialItemsIntoKernelInventory` before `QUESTS_OnClientJoinGame_6FC55090_113c`. Before, the
join ran first and every lookup in section 3 saw an empty inventory.

Position of the other loader steps in the bridge relative to the quest join:

| DLL step | Bridge | Before the join? |
|---|---|---|
| quest words, waypoints | `spawnPlayerUnitForClient` | yes |
| stats, skills | `spawnPlayerUnitForClient` (`initialPlayerStats`, `initialSkillLevels`) | yes |
| player items | `loadInitialItemsIntoKernelInventory` | yes (this change) |
| saved hand skills (`0x6FD0CC90` -> `0x6FCC2100`) | `enterGameAndSyncWorld` right alongside `PLAYERSAVE_ApplyLoadedStatFixups_6FD0CC90_113c` (skipped on `adoptedSnapshot`; `S2C 0x23` intentionally suppressed via `{ queuePacket: () => {} }` until `#2097` aligns the full F2 join burst; delegates directly to `0x6FCC2100 -> 0x6FCC1D10 -> 0x6FCBF3B0` without forcing `0x6FCC1E80`) | yes (`#2092`) |
| NPC intro flags (`0x6FD0B440`) | `spawnPlayerUnitForClient` (`initialNpcIntroData` via `PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c`, right after `0x6FC576F0`; live export via `PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c`) | yes (`#2090`) |
| corpse (`0x6FD0CF30`), mercenary (`0x6FD0D960`), `jf` mercenary items (`0x6FD0CBD0`), merc stats (`0x6FC68950`), `kf` iron golem (`0x6FD0D880`) | `enterGameAndSyncWorld` (`loadInitialCompanionsFromSave`, strictly after `loadInitialItemsIntoKernelInventory` and before `0x6FD0CC90` / `0x6FC55090`; skipped on `adoptedSnapshot`; town-entry placement `0x6FC6B624..0x6FC6B7DE` runs before `GAME_UpdateActRooms113c`; live `.d2s` export projections via `getPlayerCorpseExportState`, `getPlayerMercExportState`, `getPlayerIronGolemExportItem`) | yes (`#2091`) |

Verified `D2Game.dll` hand-skill and aura activation behavior before `QUESTS_OnClientJoinGame`
(`0x6FC55090` at `0x6FC76238` / `0x6FC7640E`):
- `'if'` skill loader `0x6FD0CA60` (`0x6FD0CAEA..0x6FD0CAEC`) skips `baseLvl == 0` entries and never
  synthesizes a `D2SkillStrc` node for unlearned class skills; hotkey loading
  (`0x6FD0D411..0x6FD0D453` -> `0x6FC694E0`) writes only `pClient+0x3DC` slots. Thus `+All Skills`
  / `+Class Skills` gear (`D2Common:0x6FDA05C0`) never activates an unlearned class skill saved in
  `leftSkill`, `rightSkill`, or `hotkeys` (only innate `CharStats` start skills, `baseLvl > 0`
  skills, and item-granted `+Specific Skill` `107` / `oskill` `97` / charged `204` skills added via
  `0x6FCF9470` during `0x6FC74810` exist in `pPlayer->pSkills`).
- v96 loader `0x6FD0DB50` calls `0x6FD0CC90` at `0x6FD0DD9A`:
  - `0x6FD0CDF1..0x6FD0CE85`: left skill `[pPlayerData+0x74]` (skips `0` and `5`), validates via
    `SKILLS_GetSkillById` (`0x6FC2A3D0`), sets via `SKILLS_SetLeftSkill` (`0x6FC2ADF0`), and queues
    `S2C 0x23` (`bLeft=1`) via `0x6FCAA3E0` (`0x6FD0CE7C`).
  - `0x6FD0CE85..0x6FD0CE96`: right skill `[pPlayerData+0x70]` (skips `0`; `0x6FCC2100` skips `5`),
    calls `SKILLS_AssignHandSkillAndSyncAura` (`0x6FCC2100` at `0x6FD0CE96`, `bLeft=0`) ->
    `SKILLS_ActivateAuraSkillOnUnit` (`0x6FCC1D10`) -> `SKILLS_SetSkillDelayTimer` (`0x6FCBF3B0`):
    - For the 10 `immediate` auras (`pSkillsTxt+0x05 & 0x80 !== 0`: `98, 100, 104, 105, 108, 110,
      113, 115, 122, 125`), `0x6FCC1D10` (`0x6FCC1DAA..0x6FCC1DD0`) calls
      `SKILLS_ExecuteSkillDoFunc` (`0x6FCC19A0`) once and schedules `EVENT_AURAPULSE` (`ev8`) at
      `floor((curFrame + 50 - 1) / 50) * 50 + 1 = 51`.
    - For the 10 non-`immediate` auras (`99, 102, 103, 109, 114, 118, 119, 120, 123, 124`),
      `0x6FCC1D10` (`0x6FCC1DD3..0x6FCC1E77`) toggles gfx state `auraState`, creates `pStatList`
      holding only `[stat 350 (0x15e) = skillId, stat 351 (0x15f) = effLvl]`, and schedules
      `ev8(51)` without running `SKILLS_ExecuteSkillDoFunc` or `SKILLS_Event08_AuraPulseTick`
      (`0x6FCC1E80` has 0 direct `E8` callers in `D2Game.dll` — only event-wheel tables
      `0x6FD1BB94` / `0x6FD1BC34`). Thus non-`immediate` auras produce zero F2 mana drain, zero F2
      heal, and zero F2 pulse-added stats; their first pulse runs on Frame 51.
- Legacy loader `0x6FC75E10` calls `0x6FCC2100` for left (`bLeft=1` at `0x6FC75FEA`) and right
  (`bLeft=0` at `0x6FC75FFE`) before returning to `0x6FC761A0` -> `0x6FC55090`.

Regression tests: `tests/oracle/k8a/save-load-quest-join-order-113c.test.ts` (quest state and
join-burst order against the server captures), `tests/oracle/k9/save-load-npc-intro-113c.test.ts`
(NPC intro `0x7701` load before `0x6FC55090`, live `exportD2s()` round-trip, `0x6FC79450` join
callback observation, and real-DLL parity), and `tests/oracle/k9/save-load-hand-skills-order-113c.test.ts`
(saved hand skills and right-hand aura active inside quest-join callbacks before `0x6FC55090`
returns, all 20 Paladin auras `immediate` vs non-`immediate` F2 statlist / zero F2 Prayer &
Sanctuary HP/Mana delta / `ev8(51)` schedule, real 1.13c DLL lockstep for `Prayer (99)` +
`Holy Fire (102)` + `pal-offensive` + `pal-deffensive` + F3 `S2C 0xA9` switch, unlearned class skill
with `+5` Paladin skills gear rejected, and `adoptedSnapshot` preservation), and
`tests/oracle/k9/save-load-corpse-merc-golem-113c.test.ts` (corpse `0x6FD0CF30`, alive & dead
mercenary `0x6FD0D960`, `jf` merc items `0x6FD0CBD0`, `0x6FC68950`, `kf` Iron Golem `0x6FD0D880`,
town-entry placement `0x6FC6B624..0x6FC6B7DE`, live `exportD2s()` round-trips, `adoptedSnapshot`
guard, and real 1.13c DLL lockstep — detailed in `kb/save/d2game-save-load-corpse-merc-golem-113c.md`).
