# `D2Game.dll` Closed-Realm Host Interface (`bGameType = 0`): Exports, Callback Table, Join / Save / Leave Paths (Diablo II: LoD v1.13c)

## Scope & Provenance

How the unmodified 1.13c game engine is driven as a **closed Battle.net realm game server**: the
exports a host calls, the callback table the engine calls back through, and what differs from the
single-player (`bGameType = 3`) and open multiplayer (`bGameType = 2`) paths already covered by
[`d2game-d2net-multiclient-iat-113c.md`](./d2game-d2net-multiclient-iat-113c.md).

- **`samples/d2/D2Game.dll` v1.13c**: ImageBase `0x6FC20000`,
  SHA-256 `24b293b86f95bea0228826c502ea04737ba21b91ca9832e52aac4b11fef14f53`.
- **`samples/d2/d2gs/d2server.dll`**: the realm host library used as the reference *caller* of this
  interface (SHA-256 `1b74f7f2312e058707f791a16d3c03b282685aec49dcff4c8868d5e761bacb8f`); its own
  structure and patches are in [`d2server-dll-host-and-patches-113c.md`](./d2server-dll-host-and-patches-113c.md).
- **Method**: static disassembly of both binaries, cross-checked by running them. The dynamic
  evidence comes from `tools/oracle/realm-probe/` (a stand-in for the original shell that hosts the
  real DLLs under Wine, accepts raw D2GS clients on TCP 4000, and logs every engine callback with
  its registers, stack and return address). Statements marked **[dyn]** were observed in such runs;
  everything else is from disassembly.
- Not covered here: the realm ↔ game-server sockets (see
  [`pvpgn-d2gs-s2s-protocol.md`](./pvpgn-d2gs-s2s-protocol.md)).

---

## 1. Layering

```text
shell (sockets to realm / character DB)          <- to be written; original: D2GS.exe
  │  QueryInterface() table, 16 callbacks
host library (d2server.dll)                      <- thin: forwards to D2Game ordinals, adds SEH + patches
  │  D2Game.dll ordinal exports + callback table registered through #10048
D2Game.dll + D2Common.dll                        <- the ported kernel
```

The host library's public functions are thin forwards to `D2Game.dll` ordinals:

| Host library function | `D2Game.dll` export | VA |
|---|---|---|
| `D2GSNewEmptyGame` | `#10044` | `0x6FC4C570` |
| `D2GSSendDatabaseCharacter` | `#10035` | `0x6FC4D3B0` |
| `D2GSRemoveClientFromGame` | `#10003` | `0x6FC4CFD0` |
| `D2GSEndAllGames` | `#10006` | `0x6FC4D820` |

Host main loop (`d2server.dll` `0x680016A0`), run on one thread until the stop flag is set:

```text
loop:
    D2Game.#10040()                 ; 0x6FC4E460  drain inbound packet queues
    <host timers / world event>
    r = D2Game.#10008(0)            ; 0x6FC4E1E0  advance games (wall-clock driven)
    if r == 0: Sleep(idleSleep)
    else:      D2Game.#10024(0, 0)  ; 0x6FC4DF10  flush client updates, close empty games
               Sleep(busySleep)
on stop:
    D2Game.#10006(); D2Game.#10024(1, 0)
```

Host initialisation order (`d2server.dll` `0x680013F0`, after Fog / MPQ / language / data tables):
`D2Net.#10005` → `D2Game.#10048(pCallbackTable)` → `D2Game.#10037(pGameHashTable, &out)` →
`D2Game.#10038()`. The game hash table handed to `#10037` is the same `0x68`-byte
`TSHashTable<D2GameStrc>` object single player uses (`D2Client.dll` `0x6FBD2360`; the host library
loads `D2Client.dll` only to borrow it) **[dyn: `[0x6FD31C24] = 0x6FBD2360`]**.

---

## 2. Host-Facing Exports

| Ordinal | VA | Signature (`stdcall` unless noted) | Role | In kernel manifest |
|---|---|---|---|---|
| `#10048` | `0x6FC4A330` | `(pCallbackTable)` | Stores the table in `[0x6FD31C3C]`, sets `[0x6FD31C40] = 1`, and forwards `table[+0x3C]` to `D2Common.#10352`. `NULL` clears both. | no |
| `#10037` | `0x6FC4A370` | `(pGameHashTable, pOut)` | Stores the game hash table in `[0x6FD31C24]`. | no |
| `#10038` | `0x6FC4D4B0` | `()` | Zeroes the `0x400`-entry game-id table `0x6FD30C08`, inits locks, registers the D2Net close callback. | no |
| `#10044` | `0x6FC4C570` | `(szName, szPass, szDesc, dwFlags, b1, b2, b3, pwGameId) → BOOL` | Creates an empty realm game (§3). | yes (`GAME_CreateMultiClientGame_6FC4C570`) |
| `#10035` | `0x6FC4D3B0` | `(dwClientId, pData, wChunkSize, wTotalSize, bReject, _, pPlayerInfo, dwPlayerData) → wTotalSize or 0/1` | Delivers (or refuses) a character save for a waiting client (§5.3). | no |
| `#10003` | `0x6FC4CFD0` | `(dwClientId)` | Kicks one client: broadcasts an `S2C 0x5A` event message for it, then `CLIENTS_RemoveClientFromGameAndFree(…, 1)`. | no |
| `#10034` | `0x6FC4DEC0` | `(dwClientId, dwReason)` | Notifies and disconnects one client (`0x6FC4D090`). | no |
| `#10006` | `0x6FC4D820` | `()` | For every game: saves each player, removes each client, closes the game. | no (pruned host routine) |
| `#10040` | `0x6FC4E460` | `()` | Inbound packet pump (queues 0, 1, 2). | no (outside closure) |
| `#10008` | `0x6FC4E1E0` | `(_)` | Wall-clock game update driver. | no (pruned host routine) |
| `#10024` | `0x6FC4DF10` | `(bFinal, _)` | Wall-clock client flush; also owns the empty-game close rule (§7.3). | no (pruned host routine) |
| `#10047` | `0x6FC4A9A0` | `()` | Teardown of the global locks. | no (pruned host routine) |

Internal (non-exported) engine functions the host library also calls directly, located by address:
`0x6FC4AB70` (lock the game of the current client), `0x6FC69FE0` (find client by id),
`0x6FC49BA0` (unlock game), `0x6FC4AAE0` (lock game by key), `0x6FC4A3B0` (game-id validity),
`0x6FCAA3E0` (queue a packet to a client), `0x6FC49820` (for-each in-game client),
`0x6FC6AD10` (client → player unit), `0x6FD003A0` (unit lookup), `0x6FC74320` (save one player).

---

## 3. Realm Game Creation (`#10044`) and `bGameType`

`#10044` allocates the game through the hash table (zero-filled object), takes the next free id from
`[0x6FD2E350]` (1..`0x400`, wraps), and fills:

| `D2GameStrc` field | Source |
|---|---|
| `+0x20` `dwGameData` | return value of callback `+0x34` (`0x6FC4C78F`), if a table is registered |
| `+0x28` `wGameId` | allocated id; also written to `*pwGameId` |
| `+0x2A` name (16) / `+0x3A` password (16) / `+0x4A` description (32) | string arguments |
| `+0x6B` / `+0x6C` / `+0x6E` | byte arguments `b1` / `b2` / `b3` (the original shell passes `0x11`, `0x22`, `0x33`) |
| `+0x6D` `nDifficulty` | `(dwFlags >> 12) & 7` |
| `+0x70` `bExpansion` | `dwFlags & 0x00100000` |
| `+0x74` `bLadder` | `(dwFlags >> 21) & 1` |
| `+0x78` (word) | `0x65` if expansion else `2` |

**`+0x6A` `bGameType` is never written by `#10044`, so a realm game has `bGameType = 0`.**
`0`: closed realm; `1`/`2`: open (client-held save); `3`: single player.
**[dyn: created with flags `0x00100004` → `+0x6A = 0`, `+0x6B/6C/6E = 11/22/33`, `+0x70 = 1`,
`+0x74 = 0`, `+0x78 = 0x65`, `+0x20` = the value returned by the callback.]**

The hardcore bit (`0x00000800`) is not copied to a game field here; it stays in the arena flags.

---

## 4. Callback Table

`[0x6FD31C3C]` points to a table of function pointers; `[0x6FD31C40]` is a "table registered" flag.
Every engine call site first checks the table pointer (and usually the slot) for `NULL`, so with no
table registered the engine behaves exactly as in single player / open multiplayer.

All callbacks are `__fastcall` (first two arguments in `ecx`, `edx`, the rest on the stack, callee
pops). The argument lists below are the **engine-level** ones — what `D2Game.dll` 1.13c actually
passes — which for two slots are longer than the lists the original shell sees, because the host
library adapts them.

| Slot | Name | Engine-level arguments | Call site(s) | Containing function (manifest) |
|---|---|---|---|---|
| `+0x00` | CloseGame | `(wGameId, dwTag, dwTotalEnter, dwLifeSeconds)` — `dwTag` = `'D2DV'` `0x44324456`, or `'D2XP'` (`+0x13FA`) for expansion; `dwTotalEnter` = `[pGame+0x90]`; life = `[pGame+0xA8] / 25` | `0x6FC4CEB2` | `0x6FC4CE20` (no) |
| `+0x04` | LeaveGame | 20 arguments: `(&pClient[+0x68], wGameId, nClass, nLevel, dwExpLow, dwExpHigh, wStatus, szChar, pPortrait, bLocked = [pClient+0x178], 0, 0, szAccount, dwPlayerData, 0, 0, 0, 0, 0, &pClient[+0x190])` | `0x6FC6BB75` (player unit present), `0x6FC6BCB5` (no unit: class/level/exp/status all `0`) | `CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0` (yes) |
| `+0x08` | GetDatabaseCharacter | `(&pClient[+0x68], szChar, dwClientId, szAccount)` | `0x6FC4BC54` | `0x6FC4BB10` (no) |
| `+0x0C` | SaveDatabaseCharacter | `(&dwGameData, szChar, szAccount, pBuf, dwSize, dwPlayerData)` — `pBuf` = `u16` length prefix + `.d2s`; `dwSize` includes the prefix | `0x6FC742EE` | `PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000` (yes) |
| `+0x10` | ServerLogMessage | `__cdecl (dwLevel, szFormat, …)` | no reference in `D2Game.dll` | — |
| `+0x14` | EnterGame | `(wGameId, szChar, nClass, nLevel, wStatus)` | `0x6FC4DB95` | `GAME_StepClientJoinStatesAndTimeouts` `0x6FC4D9B0` (yes) |
| `+0x18` | FindPlayerToken | 9 arguments: `(szChar, dwToken, wGameId, szAccountOut, &dwPlayerDataOut, &o1, &o2, &o3, &o4) → BOOL` | `0x6FC4A820` | `0x6FC4A740` (no) |
| `+0x1C` | SaveDatabaseGuild | 3 arguments | no reference in `D2Game.dll` | — |
| `+0x20` | UnlockDatabaseCharacter | `(&pGame[+0x20], szChar, szAccount)` | `0x6FC4BBC8` (client allocation failed after a successful token check) | `0x6FC4BB10` (no) |
| `+0x24` | Reserved1 | 2 arguments | no reference in `D2Game.dll` | — |
| `+0x28` | UpdateCharacterLadder | `(szChar, nClass, nLevel, dwExp, 0, wStatus, &pClient[+0x190])` — only when `pGame->bLadder` | `0x6FC4C8F8`, `0x6FC4CA07` | `PLAYERSAVE_SaveAllClientCharactersInGame_6FC4C830`, `PLAYERSAVE_SaveClientAndAllOtherPlayers_6FC4C910` (yes) |
| `+0x2C` | UpdateGameInformation | `(wGameId, szChar, nClass, nLevel)` on level-up | in `PLAYER_LevelUp` after `0x6FD0B260` | `PLAYER_LevelUp` `0x6FD0B090` (yes) |
| `+0x30` | Reserved2 | 3 arguments | no reference in `D2Game.dll` | — |
| `+0x34` | SetGameData | `() → dwGameData` stored at `pGame+0x20` | `0x6FC4C44A`, `0x6FC4C78F`, `0x6FC69F9E` | `GAME_CreateSinglePlayerOrTcpIpGame_6FC4C2D0`, `GAME_CreateMultiClientGame_6FC4C570` (yes); `0x6FC69F80` (no) |
| `+0x38` | SaveUnchanged (shell name: RelockDatabaseCharacter) | `(&dwGameData, szChar, szAccount)` — fired *instead of* `+0x0C` when the regenerated save equals the stored one | `0x6FC74258` | `PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000` (yes) |
| `+0x3C` | LoadComplete | 3 arguments per the shell header `(wGameId, szChar, bExpansion)`; handed to `D2Common.#10352` by `#10048`, fetched through `0x6FC4A440` | not observed | — |
| `+0x54` | (ladder season start) | `(FILETIME *pOut)` in `ecx` — see §5.4 | `0x6FD0BB35` | `0x6FD0BAF0` (no) |

**[dyn]** Return addresses observed for the slots that fired, normalised to the preferred base:
SetGameData `0x6FC4C791`, FindPlayerToken `0x6FC4A823`, GetDatabaseCharacter `0x6FC4BC57`,
`+0x54` `0x6FD0BB38`, EnterGame `0x6FC4DB97`, SaveDatabaseCharacter `0x6FC742F1`,
SaveUnchanged `0x6FC7425A`, LeaveGame `0x6FC6BB77` / `0x6FC6BCB7`, CloseGame `0x6FC4CEB4`.
Slots with an engine call site that the runs did not exercise: `+0x20`, `+0x28`, `+0x2C`, `+0x3C`.

The table pointer is read by 40 instructions in `D2Game.dll` (and written by two, both in `#10048`);
the only slot offsets ever
dereferenced are `+0x00`, `+0x04`, `+0x08`, `+0x0C`, `+0x14`, `+0x18`, `+0x20`, `+0x28`, `+0x2C`,
`+0x34`, `+0x38`, `+0x3C` and `+0x54`. Slots `+0x10`, `+0x1C`, `+0x24` and `+0x30` are never called by
the 1.13c engine. The remaining readers only test the pointer for `NULL` to switch behaviour:

| Site | Function | Effect when a table is registered |
|---|---|---|
| `0x6FCEAFC2` | queue-0 dispatcher, `C2S 0x68` | skip the open-mode gate (§5.1) |
| `0x6FC4A85E` | `0x6FC4A850`, `C2S 0x67` validation | reject a client-sent create-game packet whose game-type byte (`pkt+0x11`) is non-zero |
| `0x6FC49CB0` | queue-2 (admin) packet handler | handler is active (returns immediately otherwise) |
| `0x6FC76452`, `0x6FC763C0` | character load dispatch | use the buffer loader; the disk loader returns error `0x0E` (§5.4) |
| `0x6FC75359`, `0x6FC7538A`, `0x6FC757C1`, `0x6FC7580A` | `0x6FC75320` | four early exits that set an out flag to `1` (function not analysed) |
| `0x6FC74393` | `PLAYERSAVE_SavePlayerCharacter_6FC74320` | save through the realm commit path (§6) |
| `0x6FC4D6F9` | `GAME_CheckAndDisconnectTimedOutClients` | idle sweep enabled (§8) |
| `0x6FC997C1` | `PLAYER_HandleDeathCorpseAndSave_6FC99730` | after setting the "died" status bit (`0x08`), the immediate save is done only for hardcore characters (`status & 4`); without a table it is always done |

Per-client fields the callbacks reveal:

| `pClient` offset | Content |
|---|---|
| `+0x0A` (word) | character status flags (`0x20` expansion, `0x40` ladder, …) |
| `+0x0D` | character name |
| `+0x1D` | account name (written by FindPlayerToken) |
| `+0x60` | `dwPlayerData` (written by FindPlayerToken; must be echoed to `#10035`) |
| `+0x68` | per-client game data dword passed by reference to the host |
| `+0x6C` | portrait bytes handed to LeaveGame |
| `+0x17C` / `+0x180` | save buffer pointer / bytes received |
| `+0x178` | set to `1` when GetDatabaseCharacter has been raised, then to the "accept" flag of each `#10035` chunk; passed to LeaveGame as its "character is locked, unlock it" argument (observed `1`) |
| `+0x18C` | checksum of the last committed save |
| `+0x190` / `+0x194` | first two dwords of the `pPlayerInfo` given to `#10035` (compared as a `FILETIME` in §5.4) |

---

## 5. Join Sequence in a Realm Game

### 5.1 `C2S 0x68` gate

The queue-0 dispatcher (`0x6FCEAF30`, case `0x68` at `0x6FCEAFC2`) branches on the callback table:

- **No table** (open multiplayer): runs `0x6FCEAD60` first (game token must be `1`, version `0x0D`,
  fewer than 8 clients, no duplicate name).
- **Table registered** (realm): **skips `0x6FCEAD60` entirely** and goes straight to `0x6FC4A740`.

`0x6FC4A740` (shared by both modes) rejects when: the name has no terminator within 16 bytes,
locale `>= 0x0D`, the client id is already registered, the name is already in the name hash, the
game id does not exist (`0x6FC4A3B0`), class `>= 7`, or the name has invalid characters
(`0x6FC4A110`). Then, realm only, it calls **FindPlayerToken** with
`szChar = pkt+0x15`, `dwToken = *(u32*)(pkt+1)`, `wGameId = *(u16*)(pkt+5)`; a `FALSE` return
rejects the logon. The 8-player cap and the version check are therefore the host's responsibility
in realm mode.

### 5.2 Client attach (`0x6FC4BB10`)

Resolves the game from `0x6FD30C04[wGameId]`, binds the connection to it (`D2Net.#10021`), and
allocates the client (`CLIENTS_AllocAndLinkClient_6FC6A9B0`).

- Allocation failed: callback `+0x20` (Unlock), then `S2C 0xB0` and disconnect.
- Allocated: `0x6FC4AC60` sends `S2C 0x01` + `S2C 0x00` (client state 1); then
  - **realm**: callback `+0x08` **GetDatabaseCharacter**, then `[pClient+0x178] = 1` (waiting for
    the host). No `S2C 0x02` yet.
  - **open**: `S2C 0x02` is sent immediately and the client uploads its own save with `C2S 0x6C`.

### 5.3 Host answer (`#10035`)

```text
#10035(dwClientId, pData, wChunkSize, wTotalSize, bReject, _, pPlayerInfo, dwPlayerData)
  if wTotalSize != 0:
      done = CLIENTS_AppendSaveDataChunk(0x6FC6A190)(dwClientId, pData, wChunkSize, wTotalSize, !bReject)
      if !done: return 1                      ; more chunks expected
  if bReject:          drop client (line 0x3EC); return 0
  if wTotalSize == 0:  drop client (line 0x3F9); return 0
  pClient = find client; if none: return 0
  if [pClient+0x60] != dwPlayerData:          ; must echo the value FindPlayerToken stored
      drop client, add to hack list (line 0x451); return 0
  [pClient+0x190] = pPlayerInfo[0]; [pClient+0x194] = pPlayerInfo[1]
  send S2C 0x02 (0x6FCAC490, al = 2)
  return wTotalSize
```

- The save goes into the **same per-client buffer** (`+0x17C` / `+0x180`) and through the **same
  function** (`0x6FC6A190`) as an open-multiplayer `C2S 0x6C` upload. Sizes are 16-bit here.
- It may be delivered in one call or in chunks; it must be called from a thread other than the one
  inside the GetDatabaseCharacter callback (the original shell answers from its network thread).
- **[dyn]** With a mismatching `dwPlayerData` the engine logged
  `[HACKLIST] … QSHackList() from FILE:..\Source\D2Game\GAME\Game.cpp LINE:1105` and dropped the
  client; with the echoed value the call returned the total size and the client received `S2C 0x02`.

### 5.4 `C2S 0x6B` and save validation

`C2S 0x6B` → `0x6FC4E360` → `0x6FC6BCC0` → `0x6FC76430`, whose dispatch is:

```asm
6fc76442: mov  al, [edi+0x6a]          ; bGameType
6fc76445: cmp  al, 1 ; je  buffer
6fc76449: cmp  al, 2 ; je  buffer
6fc7644d: mov  eax, [0x6fd31c3c]       ; callback table
6fc76454: jne  buffer                  ; realm: also the buffer loader
          ... 0x6FC763C0               ; single player: load from disk
buffer:   ... 0x6FC761A0               ; CLIENTS_LoadFromSaveBuffer
```

**A realm game loads the character through the same `0x6FC761A0` buffer loader as open
multiplayer.** The loader's header check (`0x6FD0D250`, reached from `0x6FD0DB50`) calls
`0x6FD0BAF0` to validate the character status word (`save+0x24`) against the game:

| Internal code | Condition |
|---|---|
| `8` | expansion character (`0x20`) in a classic game |
| `9` | classic character in an expansion game |
| `0x19` | ladder character (`0x40`) in a non-ladder game |
| `0x1A` | non-ladder character in a ladder game |
| `0x0A`, `0x0B`, `0x0C`, `0x0E` | hardcore / dead / difficulty-progression checks (not analysed further) |

The ladder branch is realm-specific: when `[0x6FD31C40]` is set the engine first calls slot
`+0x54` with `ecx = &FILETIME` and then, for a ladder character, requires
`CompareFileTime(&pClient[+0x190], &ft) > 0`; otherwise the character is treated as non-ladder.
In other words slot `+0x54` supplies the **ladder season start time** and `pClient+0x190` (the
first eight bytes of `pPlayerInfo`) is compared against it. The reference host registers a no-op for
`+0x54` and additionally patches the comparison out (see the patches document), so that deployment
never demotes a ladder character.

Internal codes are translated before they reach the wire (`0x6FD0DD59`,
`wire = table_0x6FD19F68[code]`, out-of-range → index 1), and the join handler sends
`S2C 0xB4 <u32 wire code>` followed by a drop:

```text
internal: 00 01 02 03 04 05 06 07 08 09 0a 0b 0c 0d 0e 0f 10 11 12 13 14 15 16 17 18 19 1a
wire:     00 0e 09 0e 09 0e 0e 01 18 17 15 14 13 11 12 02 03 0b 04 05 07 08 0a 0a 0e 1a 19
```

**[dyn]** non-ladder character into a ladder game → `S2C 0xB4 19 00 00 00`; ladder character into
a non-ladder game → `S2C 0xB4 1A 00 00 00`; ladder character into a ladder game → accepted.
(Wire `0x19` ⇐ internal `0x1A`, wire `0x1A` ⇐ internal `0x19`, matching the table.)

### 5.5 Entering

On the first frame after the load, `GAME_StepClientJoinStatesAndTimeouts` (`0x6FC4D9B0`) moves the
client from state 3 to 4 exactly as in open multiplayer and, realm only, calls **EnterGame** right
before the "joined our world" broadcast.

### 5.6 Observed wire sequence **[dyn]**

Level-25 sorceress joining an empty realm game on the real engine, then leaving with `C2S 0x69`:

```text
S→C  AF 01
C→S  68 <token u32> <gameId u16> <class> 0D 00 00 00 <8 bytes> 00 <name[16]>
S→C  01 (00 | 04 00 10 00 | 01 | 00)   00            ; sent at attach, before the save is known
     … host delivers the save through #10035 …
S→C  02
C→S  6B
S→C  59 AA 76 94 22×3 23 5E 28 29 0B 5F 1D×5 1E×3 1D 9C×11 9D 23×2 1D×5 1E×3 1D 95 1E 1C
     03 53 07×10 15 7E   <room / NPC stream>   48 04 48 5B 65 8D 5A …
C→S  69
S→C  B0 05 06
```

The `S2C 0x01` payload carries difficulty, the creation flags, the expansion flag and the ladder
flag (`… 30 00 | 01 | 01` for a ladder expansion game).

---

## 6. Save Path

`PLAYERSAVE_SavePlayerCharacter_6FC74320` dispatches by mode: `bGameType` 1 / 2 → serialise to the
client; else, table registered → `PLAYERSAVE_WriteAndCommitRealmCharSave_6FC74000`; else → disk.

`0x6FC74000`:

1. Serialises the character into a stack buffer with `PLAYERSAVE_WriteSaveFileBuffer_6FD0C7F0`
   (cap `0x2000` bytes) and prefixes it with a `u16` equal to `size + 2`.
2. Computes the header checksum and compares it with `[pClient+0x18C]`.
3. If the checksums match **and** the buffer length equals the stored one, zeroes the volatile
   header fields in both copies (`+0x0C` checksum, `+0x30`, `+0x34`, `+0xAB`; versions `> 0x5B`)
   and compares byte by byte.
   - Identical → callback `+0x38` (**SaveUnchanged**); nothing is transferred.
   - Otherwise → callback `+0x0C` (**SaveDatabaseCharacter**) with the prefixed buffer, then the
     buffer is stored on the client as the new reference.

**[dyn]** Leaving without having changed anything fired `+0x38` (twice) and no `+0x0C`. After
dropping gold and spending a stat point, leaving fired `+0x0C` with `dwSize = 1050` for a 1048-byte
save: bytes `1A 04` (`0x041A = 1050`) followed by the `.d2s` (`55 AA 55 AA …`). The original shell
strips those two bytes before sending the save to the character database.

Callers of the save entry in realm mode: client removal (§7), the idle-timeout sweep (§8), the
"save all clients" passes (`0x6FC4C830`, `0x6FC4C910`, which also raise UpdateCharacterLadder in
ladder games), `#10006`, and death handling for hardcore characters
(`PLAYER_HandleDeathCorpseAndSave_6FC99730`). The
periodic cadence was not measured.

---

## 7. Leaving, Kicking, Closing

### 7.1 Client removal

`CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0` saves the player, then calls **LeaveGame** with the
20-argument list of §4. When the client never got a player unit (rejected during load) the
class / level / experience / status arguments are all zero. **[dyn: both forms observed.]**

`#10003` (host kick) and `C2S 0x69` / socket loss all end in this function. On a voluntary leave the
client receives `S2C 0xB0`, `0x05`, `0x06`.

### 7.2 Game close

`0x6FC4CE20` looks the game up, calls **CloseGame**, then frees it. Callers: `#10006`
(`0x6FC4D92B`), `#10024` (`0x6FC4DFDA`), and the realm task runner (`0x6FC72815`).
**[dyn: `D2GSEndAllGames` → CloseGame(`wGameId = 1`, `dwTag = 0x44325850` `'D2XP'`,
`dwTotalEnter = 0`, `dwLifeSeconds = 23`), after which the id slot was zero.]**

### 7.3 Empty-game lifetime (`#10024`, `0x6FC4DF92..0x6FC4DFE1`)

For each game with `nClients (+0x8C) == 0`:

```text
if [pGame+0x1DC0] == 0: [pGame+0x1DC0] = now            ; tick ms when it became empty
if now - [pGame+0x1DC0] > 300000:        close           ; empty for more than 5 minutes
elif 1500 < [pGame+0xA8] < 7500:         close           ; game age between 60 s and 5 min (frames)
```

A non-empty game resets `[pGame+0x1DC0]` to `0`. So a game that empties while its age is between
one and five minutes closes at once; a younger or older game lingers for up to five minutes.

---

## 8. Realm-Only Liveness Rule

`GAME_CheckAndDisconnectTimedOutClients` (`0x6FC4D670`) only acts when a callback table is
registered (and the global enable `[0x6FD2E34C]` is non-zero). For each client, with `idle = now - [pClient+0x3D8]`:

- `idle > 45000` ms, or
- hardcore flag (`[pClient+0x0A] & 4`) and `idle > 10000` ms and `[pClient+0x500] > 10`, or
- `[pClient+0x504]` set,

→ save the player and disconnect the client. A realm client must therefore keep sending packets
(the stock client pings with `C2S 0x6D`).

---

## 9. `bGameType` Branch Inventory

All 45 instructions in `D2Game.dll` that read or write `pGame+0x6A`, grouped by what they test.
Realm games take the `== 0` side everywhere; none of these sides is exercised by the existing
single-player / open-multiplayer oracle recordings.

| Pattern | Sites | Meaning |
|---|---|---|
| `bGameType == 0 && bLadder == 0` vs everything else | `0x6FC2F4B0`, `0x6FC2F582` (`ITEMS_SelectAndApplyUniqueItemMods`), `0x6FC42054`, `0x6FC4220F`, `0x6FC42369`, `0x6FC424D9`, `0x6FC4263F`, `0x6FC4277F`, `0x6FC438BE` (`MONUMOD_Apply…`), `0x6FC45822`, `0x6FC46755` (monster death explosions), `0x6FC6E33B`, `0x6FC6F584`, `0x6FC713F2` (skills), `0x6FC93059` (`CUBE_TransmuteHoradricCubeItems`), `0x6FC94ED3` (`MONSTER_StartNeutral`), `0x6FC972B7`, `0x6FCCFFFB` (`MONSTER_InitStats`), `0x6FCFBE41` | **Non-ladder realm rules (all 19 audited, real-DLL recorded & TS-replayed in Phase 2 — see `docs/oracle/realm-bgametype-audit.md`):** (1) Unique items (`0x6FC2F4B0`/`0x6FC2F582`) exclude `flags & 0x08` ladder uniques (`0` rows exist with `version < 100`, many with `version >= 100`); (2) Horadric Cube (`0x6FC93059`) skips `ladder (+0x01) != 0` recipes (e.g. `3× Dol + Chipped Emerald -> Hel`, recipe `104`); (3) Monster AI neutral delay (`0x6FC94ED3`, `0x6FCFBE41`) reads `MonStats.aidel[0]` instead of `aidel[diff]`; (4) The remaining 14 sites select base `MonLvl` columns (`AC/TH/HP/DM/XP`) instead of `L-*` columns (in stock 1.13c `MonLvl.bin`, `AC` differs on 109 NM/Hell rows and `HP` on 109 Hell rows, while `TH/DM/XP` match across all 111 rows; note `0x6FC43850` decrements `mlvl` by 1 via `0x6FC42DA0` before indexing `MonLvl`, and `0x6FC972B7` strictly tests `bGameType != 0 \|\| bLadder != 0`, never `bExpansion`). Note also two `bLadder` (`+0x74`)-only sites with no `bGameType` check: `0x6FC9649A` (Bone Fetish `baseId=0xD4` death explosion) and `0x6FCF4C76` (inside `0x6FCF4A70`, ladder-only Runewords). |
| `bGameType == 0` alone | `0x6FCEFE75` (`PLAYER_TeleportToCoordsWithRateLimitDelay`), `0x6FC4DCE8` (`CLIENTS_DisconnectAndSaveClientById`), `0x6FC579BC` (`GAME_GetEffectivePlayerCount`: type `0` ignores the `/players` override) | Realm-only behaviour (all 3 verified: `0x6FC4DCE8` in Phase 1; `0x6FCEFE75` rolls `0x6FD1B170` `[50%->1500, 25%->3000, 25%->4500]` frame delay after 5 actions within `0x8CA` frames vs `125` in SP, and `0x6FC579BC` returns living player count ignoring `[0x6FD31C1C]` — both recorded in `tests/fixtures/oracle/realm/nonladder-branches.json`). |
| `bGameType == 1 or 2` | `0x6FC4D559`, `0x6FC4D62F`, `0x6FC4D790`, `0x6FC4DE07`, `0x6FC4DE33`, `0x6FC7437A`, `0x6FC76220`, `0x6FC76442`, `0x6FC4C47D` | Client-held save transport (`S2C 0xB3` chunks); not taken by realm games. |
| `bGameType == 3` | `0x6FC55F09`, `0x6FC5822E`, `0x6FC75621`, `0x6FC7A168`, `0x6FC7F9A5`, `0x6FC7F9B7`, `0x6FCB0566`, `0x6FCE19D4`, `0x6FD03DDE`, `0x6FD04644`, `0x6FD0680A`, `0x6FD06F0D`, `0x6FD0D3AC` | Single-player-only rules (quest status filters, death gold, vendor slots); realm games take the multiplayer side, as open games already do. |
| write | `0x6FC4C3BD` | Set from `C2S 0x67` in `GAME_CreateSinglePlayerOrTcpIpGame`. |

---

## 10. What the Kernel Already Has, and What Is Missing

| Piece | State |
|---|---|
| Callback sites inside ported functions (LeaveGame, EnterGame, Save / SaveUnchanged, ladder update, level-up, SetGameData) | Ported 1:1 and wired via per-`(Memory113c, pGame)` `WeakMap` registry `src/server/game/realm-callbacks-113c.ts` (zero signature changes, multi-instance isolated). Verified against real 1.13c DLLs with a registered callback table. |
| `#10044` empty realm game creation | Ported (`GAME_CreateMultiClientGame_6FC4C570`) and exposed via `D2gsKernelBridge113c.createEmptyRealmGame(...)` (zero local player). |
| Character load from the per-client buffer | Same loader as open multiplayer; oracle-verified in realm mode (`tests/oracle/realm/realm-oracle-parity-113c.test.ts`). |
| `C2S 0x68` realm gate + FindPlayerToken (`0x6FC4A740` realm branch), attach + GetDatabaseCharacter (`0x6FC4BB10`), `#10035` | Implemented in `src/server-host/realm-join-113c.ts` & `d2gs-kernel-bridge-113c.ts`, including `validateRealmCharName_6FC4A110_113c` and `UnlockDatabaseCharacter (+0x20)` on failed client allocation. |
| Status validation and wire-code translation (`0x6FD0BAF0`, table `0x6FD19F68`) | Implemented in `src/server-host/realm-join-113c.ts` and oracle-verified on `C2S 0x6B` across all 3 ladder rejection cases (`B4 1A`, `B4 19`, expired season). |
| EnterGame / LeaveGame / SaveDatabaseCharacter / SaveUnchanged / UpdateCharacterLadder / UpdateGameInformation | Wired through the kernel's own call sites via `registerRealmKernelCallbacks113c` (plus `0x6FC4C830` via `saveAllPlayers()`). Note: in `D2Game:0x6FD0C260` (corpse `.d2s` writer), `[esp+0x24]` is never initialized before `0x6FD0C413: mov edx, [esp+0x24]; mov [edi], edx`, leaking 4 bytes of stack residue into corpse header `+0..+3` (`0x6FD0CF30` skips them; TS writes `0`). |
| Join & lifecycle packet stream of a realm game vs. the real engine | **Oracle-verified 12/12 scenarios byte-for-byte** (`tests/oracle/realm/realm-oracle-parity-113c.test.ts`, using canonical `normalizeS2cPacket113c` for proven uninitialized stack padding): empty-game first join, second-player join, modified/unchanged leave, kick, end-all-games (non-ladder & ladder), 3 ladder rejections, hardcore death immediate save, and softcore death control. |
| Kick / end-all / close (`#10003`, `#10006`, `0x6FC4CE20`), empty-game rule in `#10024` | Implemented in `D2gsKernelBridge113c` (`kickClient`, `endGame`, `checkEmptyGameLifetime`, `shouldCloseEmptyRealmGame_10024_113c`) and `sendSystemChatMessage` (`D2GSSendClientChatMessage` `S2C 0x26`). |
| Idle-timeout sweep `0x6FC4D670` | Ported and active when callback table is registered. |
| Non-ladder realm gameplay branches (§9, first row) | **Oracle-verified 19/19 non-ladder + 3/3 realm-only + 45/45 `bGameType` ledger + `D2GSSendClientChatMessage` `S2C 0x26`** (`tests/oracle/realm/nonladder-branches.test.ts`, `tests/oracle/realm/broadcast-0x26.test.ts`, `docs/oracle/realm-bgametype-audit.md`). Fixed TS kernel bugs: removed bogus `\|\| dwExpansion`/`bExpansion` ORs in `MONSTER_ApplyElementalDamageAndResistStats113c` (`0x6FC972B7`) and `k2-real-s2c-combat-113c.ts` (incl. `MONSTER_EndToAiOrNeutral113c` `aidel` & `rollMonsterDeathDropSeedOnlyK2` `bExpansion`), direct `nDifficulty` in `combat-a1c-113c.ts::getEffectiveDiff113c`, `pGame+0x74` copy in `replay-kernel-113c.ts`, and removed spurious `&& pRoom !== 0` in `MONSTER_InitStats113c` (`0x6FCCFEE4..0x6FCCFF0B`). |

The realm-probe makes all of the above observable on the real DLLs, so each missing piece can be
ported against recorded ground truth in the same way as the single-player and open-multiplayer work.

---

## 11. Reproducing the Dynamic Evidence

```bash
# 1. image diff + realm game creation dump
tools/oracle/realm-probe/run-realm-probe.sh patch

# 2. serve for 20 s, non-ladder expansion game, then end all games
REALM_PROBE_SAVES=<dir with CharName.d2s> \
  tools/oracle/realm-probe/run-realm-probe.sh serve 20 0x00100004 endall &
python3 tools/oracle/realm-probe/gsclient.py <CharName> <class> 1 0x1234 5 /tmp/c.s2c.bin leave noping,gold
npx tsx tools/oracle/realm-probe/decode-s2c.ts /tmp/c.s2c.bin
```

`probe.log` then contains one `ENG <slot>` line per engine callback (registers, return address,
first 20 stack dwords) and one `CB <slot>` line with the shell-level arguments.
