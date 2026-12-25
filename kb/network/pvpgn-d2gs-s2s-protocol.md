# PvPGN `d2cs` / `d2dbs` ↔ D2GS Server-to-Server Protocol (Closed Realm)

## Scope & Provenance

Wire specification of the two **server-to-server (S2S)** links a Diablo II game server (D2GS) keeps
open towards a PvPGN realm: `d2cs` (realm / game list, TCP `6113`) and `d2dbs` (character database,
TCP `6114`). This is the contract a standalone D2GS daemon must speak to slot into an existing
PvPGN deployment in place of the original Windows `D2GS.exe`.

- **Why PvPGN source is the ground truth here**: these links are *not* part of the Diablo II v1.13c
  client/server binaries in `samples/d2/`. They are defined solely by the peer we interoperate with.
  PvPGN is therefore used strictly as the *protocol peer definition*; it is **not** a source for any
  game mechanic, formula, or D2GS client-facing packet (those stay bound to the 1.13c DLLs).
- **Pinned source**: `https://github.com/pvpgn/pvpgn-server` @ `2d6ff18d61bf60f716255bd1d075f3be22dee7bf`.
  Files read: `src/common/{d2cs_d2gs_protocol.h, d2dbs_d2gs_protocol.h, d2cs_d2gs_character.h,
  init_protocol.h, field_sizes.h, introtate.h, network.cpp, packet.cpp}`,
  `src/d2cs/{handle_init.cpp, handle_d2gs.cpp, handle_d2cs.cpp, d2gs.cpp, connection.cpp}`,
  `src/d2dbs/{handle_init.cpp, handle_d2gs.cpp, dbserver.cpp, connection.cpp}`, `conf/d2cs.conf.in`,
  `conf/d2dbs.conf.in`, and the reference game-server shell `src/d2gs/{handle_s2s.cpp, d2ge.cpp,
  callback.cpp, connection.h, d2gs.h, config.cpp}`.
- **Status**: derived from source reading only. Nothing in this document has been exercised against
  a live `d2cs` / `d2dbs` yet; the deployed PvPGN build may differ from the pinned commit
  (see §7 open items). Text is paraphrased; no PvPGN code is copied into this repository.

---

## 1. Topology & Connection Rules

```text
                      (client-facing, 1.13c wire)
 game client ──MCP──► d2cs :6113 ──────────────┐  CREATEGAMEREQ / JOINGAMEREQ
 game client ──D2GS─► D2GS :4000               │
                        │  ▲                   │
        outbound, 0x64  │  └───────────────────┘
                        ├──────────────► d2cs  :6113   (same listener as MCP; first byte selects class)
        outbound, 0x65  └──────────────► d2dbs :6114
```

| Property | `d2cs` link | `d2dbs` link |
|---|---|---|
| Direction | D2GS dials out | D2GS dials out |
| Default port | `6113` (`servaddrs` in `d2cs.conf`) | `6114` (`servaddrs` in `d2dbs.conf`) |
| First byte sent by D2GS | `0x64` (`CLIENT_INITCONN_CLASS_D2GS`) | `0x65` (`CLIENT_INITCONN_CLASS_D2GS_D2DBS`) |
| Peer authentication | Source IP must be listed in `gameservlist`, then `AUTHREQ`/`AUTHREPLY` | Source IP must be listed in `gameservlist` only (no handshake packet) |
| Keepalive | `d2cs` sends `0x13` every `s2s_keepalive_interval` (60 s); drops after `s2s_idletime` (300 s) of silence | `d2dbs` sends `0x34` every `keepalive_interval` (60 s); idle limit `idletime` (300 s) |

Consequences for daemon design:

1. **One game server per source IP.** `d2cs` identifies a game server by `d2gslist_find_gs_by_ip`.
   A second authenticated connection from the same IP deactivates the first one and destroys every
   game `d2cs` had registered on it. Several daemon processes on one host therefore cannot register
   independently; scale-out on one IP must happen *behind* a single S2S endpoint.
2. **The client is told IP only.** On a successful join `d2cs` returns the game server address
   (after `address_translation.conf`) and the token; the port is fixed to `4000` before translation.
3. **`d2cs` loses all our games if the link drops** (`d2gs_deactive`), and `d2dbs` unlocks every
   character we held (`cl_unlock_all_char_by_gsid`). Reconnect logic must treat a dropped link as
   "realm has forgotten this server's state".

---

## 2. Common Framing

Both links use the same 8-byte little-endian header. `size` covers the whole packet including the
header. Strings are NUL-terminated and appended after the fixed part in the listed order.

| Offset | Type | Field | Notes |
|---:|---|---|---|
| `0x00` | `u16` | `size` | Total packet length. |
| `0x02` | `u16` | `type` | Opcode (direction-dependent meaning, see below). |
| `0x04` | `u32` | `seqno` | Set by the requester; replies to `0x20`, `0x21`, `0x30`, `0x31` must echo it. |

The very first byte on each connection (class byte, §1) is sent **without** a header.

Field limits used by the peers: character name 16, game name 16, game password 32,
game description 32, realm name 32 (all including the terminator).

---

## 3. `d2cs` Link (`0x10..0x23`)

### 3.1 Handshake sequence

```text
D2GS → d2cs : 0x64                         (class byte)
d2cs → D2GS : 0x10 AUTHREQ                 (sessionnum, realm name)
D2GS → d2cs : 0x11 AUTHREPLY               (version, checksum)
d2cs → D2GS : 0x16 SETCONFFILE             (only if the configured d2server.ini opens)
d2cs → D2GS : 0x15 SETINITINFO
d2cs → D2GS : 0x11 AUTHREPLY               (reply code; sent after the two packets above)
D2GS → d2cs : 0x12 SETGSINFO               (maxgame) ── d2cs echoes 0x12 and starts routing games here
```

### 3.2 Packets

Offsets are absolute (header included).

| Type | Direction | Fixed fields | Trailing strings / data |
|---|---|---|---|
| `0x10` `AUTHREQ` | cs → gs | `+08 u32 sessionnum`, `+0C u32 signlen` (always `0`) | realm name |
| `0x11` `AUTHREPLY` | gs → cs | `+08 u32 version`, `+0C u32 checksum`, `+10 u32 randnum`, `+14 u32 signlen`, `+18 u8[128] sign` (total `0x98`; `d2cs` rejects shorter) | — |
| `0x11` `AUTHREPLY` | cs → gs | `+08 u32 reply`: `0` ok, `1` bad version, `2` bad checksum | — |
| `0x12` `SETGSINFO` | gs → cs, echoed cs → gs | `+08 u32 maxgame`, `+0C u32 gameflag` (reference shell sends `0`) | — |
| `0x13` `ECHOREQ` / `ECHOREPLY` | cs → gs / gs → cs | header only | — |
| `0x14` `CONTROL` | cs → gs | `+08 u32 cmd` (`1` restart, `2` shutdown), `+0C u32 value` (delay seconds; `0` means the shell default of 300) | — |
| `0x15` `SETINITINFO` | cs → gs | `+08 u32 time`, `+0C u32 gs_id`, `+10 u32 ac_version` (`0`) | two placeholder strings |
| `0x16` `SETCONFFILE` | cs → gs | `+08 u32 size`, `+0C u32 reserved1` (unix time) | raw `d2server.ini` bytes |
| `0x20` `CREATEGAMEREQ` | cs → gs | `+08 u8 ladder`, `+09 u8 expansion`, `+0A u8 difficulty` (`0..2`), `+0B u8 hardcore` | game name, game password, game description, creator account, creator character, creator IP (dotted string) |
| `0x20` `CREATEGAMEREPLY` | gs → cs | `+08 u32 result` (`0` ok, `1` failed), `+0C u32 gameid` | — |
| `0x21` `JOINGAMEREQ` | cs → gs | `+08 u32 gameid`, `+0C u32 token` | character name, account name, client IP (dotted string) |
| `0x21` `JOINGAMEREPLY` | gs → cs | `+08 u32 result` (`0` ok, `1` failed, `2` game full), `+0C u32 gameid` | — |
| `0x22` `UPDATEGAMEINFO` | gs → cs | `+08 u32 flag` (`0` update, `1` enter, `2` leave), `+0C u32 gameid`, `+10 u32 charlevel`, `+14 u32 charclass` | character name |
| `0x23` `CLOSEGAME` | gs → cs | `+08 u32 gameid` | — |

Behavioural notes:

- `d2cs` only accepts `0x11` in state *connected*, `0x12`/`0x20`/`0x21`/`0x22`/`0x23` in state
  *authed*, and `0x13` in any state. Unknown opcodes or short packets are rejected.
- `version`: checked only when `d2gs_version` in `d2cs.conf` is non-zero, comparing the top three
  bytes (`mask 0xFFFFFF00`). The reference shell reports `0x01133000`.
- `gameid` is 16-bit in practice: `d2cs` forwards it to the client as a `u16` in the MCP join reply.
- `token` is generated by `d2cs` per join request. The client later presents it to the game server
  in its D2GS logon; the server must match *(character name, token, gameid)* against the pending
  join recorded from `0x21` and reject anything else.
- `d2cs` never sends a "player left" or "destroy game" request; game lifetime is owned by the game
  server and reported upward with `0x22` / `0x23`.

### 3.3 `AUTHREPLY.checksum`

Checked only when `d2gs_checksum` in `d2cs.conf` is non-zero (default `0` = check disabled).

```text
checksum = d2gs_checksum                      // shared base value from config
for i, ch in bytes(realm_name):
    checksum ^= rotl32(sessionnum, i)
    checksum ^= rotl32(port, ch)
for i, ch in bytes(d2gs_password):
    checksum ^= rotl32(sessionnum, i)
    checksum ^= rotl32(port, ch)
checksum ^= addr
```

- `rotl32(x, n)` rotates by `n & 31`.
- `sessionnum` and `realm_name` come from `AUTHREQ`.
- `port` / `addr` are the **game server's own socket endpoint as `d2cs` sees it** (peer port and
  peer IPv4 in host order). Behind NAT the two sides compute different values, so the check only
  works on a directly routed link.

---

## 4. `d2dbs` Link (`0x30..0x34`)

There is no handshake after the class byte: an allow-listed source IP is immediately logged in.

| Type | Direction | Fixed fields | Trailing strings / data |
|---|---|---|---|
| `0x30` `SAVE_DATA_REQUEST` | gs → dbs | `+08 u16 datatype` (`1` character save, `2` portrait / charinfo), `+0A u16 datalen` | account, character, realm, then `datalen` bytes |
| `0x30` `SAVE_DATA_REPLY` | dbs → gs | `+08 u32 result` (`0` ok, `1` failed), `+0C u16 datatype` | character |
| `0x31` `GET_DATA_REQUEST` | gs → dbs | `+08 u16 datatype` | account, character, realm |
| `0x31` `GET_DATA_REPLY` | dbs → gs | `+08 u32 result` (`0` ok, `1` failed, `2` character locked), `+0C u32 charcreatetime`, `+10 u32 allowladder`, `+14 u16 datatype`, `+16 u16 datalen` | character, then `datalen` bytes |
| `0x32` `UPDATE_LADDER` | gs → dbs | `+08 u32 charlevel`, `+0C u32 charexplow`, `+10 u32 charexphigh`, `+14 u16 charclass`, `+16 u16 charstatus` | character, realm |
| `0x33` `CHAR_LOCK` | gs → dbs | `+08 u32 lockstatus` (`1` lock, `0` unlock) | account, character, realm |
| `0x34` `ECHOREQUEST` / `ECHOREPLY` | dbs → gs / gs → dbs | header only | — |

Behavioural notes:

- **Loading locks.** A successful `GET_DATA_REQUEST` for a character save locks that character to
  the requesting game server as a side effect. If it is already locked (by any server) the reply is
  `2` and no data is returned. The game server must send `CHAR_LOCK(0)` when the player leaves, and
  also when a load succeeded but the player never made it into the game.
- **Saving.** `d2dbs` writes the save, then rewrites the character's charinfo (level, status,
  portrait bytes) from the save itself. `SAVE_DATA_REPLY` echoes the request `seqno`.
- **Ladder.** `0x32` has no reply. The reference shell only sends it for characters whose
  `GET_DATA_REPLY.allowladder` was non-zero.
- **Name safety.** Account and character names become file names on the `d2dbs` host and are
  rejected if they could escape the save directories.
- **Disconnect.** When the link closes, `d2dbs` releases every lock held by that server.
- **Size ceiling.** `size` and `datalen` are 16-bit, so one packet cannot carry a save of 64 KiB or
  more. See §7 for the much lower ceiling in the pinned commit.

---

## 5. End-to-End Flows

### 5.1 Create game

1. Client asks `d2cs` (MCP) to create a game.
2. `d2cs → gs 0x20` with the game parameters. Reply `0x20` echoing `seqno`, with our `gameid`.
3. `d2cs` then treats the creator like any joiner (§5.2).

### 5.2 Join game

1. `d2cs → gs 0x21` (`gameid`, `token`, character, account, client IP).
2. Game server records a *pending join* keyed by character name and replies `0x21`
   (`1` if the game is unknown / closing / over its lifetime, `2` if it already holds 8 characters).
3. `d2cs` hands the client our address and the token.
4. Client connects to the game server and logs on with *(character, token, gameid)*.
5. Game server validates against the pending join, then `gs → dbs 0x31` (character save).
6. `dbs → gs 0x31`: on `0` hand the save to the game kernel; on `1`/`2` refuse the client.
7. When the kernel reports the player entered: `gs → cs 0x22` with `flag = 1`.

### 5.3 In game

- Level / class changes: `gs → cs 0x22` with `flag = 0`.
- Periodic and event-driven saves: `gs → dbs 0x30` (`datatype = 1`).
- Ladder characters: `gs → dbs 0x32`.

### 5.4 Leave / close

1. Final save `gs → dbs 0x30`, optional charinfo save (`datatype = 2`).
2. `gs → dbs 0x33` with `lockstatus = 0`.
3. `gs → cs 0x22` with `flag = 2` (only if the player had actually entered).
4. When the game ends: `gs → cs 0x23`.

---

## 6. What the Original Game Server Was Made Of

The reference shell shows that the original D2GS is three layers, only the last of which is covered
by this repository's 1.13c kernel port:

| Layer | Role | Present in `samples/d2/`? |
|---|---|---|
| `D2GS.exe` shell | Sockets to `d2cs` / `d2dbs`, pending-join and game lists, admin console | n/a (to be written) |
| `D2Server.dll` | Closed-realm host around the game engine: exposes `D2GSStart`, `D2GSNewEmptyGame`, `D2GSSendDatabaseCharacter`, `D2GSRemoveClientFromGame`, `D2GSEndAllGames`, `D2GSSendClientChatMessage`, `D2GSSetTickCount`, `D2GSInitConfig`, `D2GSCheckTickCount`, and calls back into the shell | Yes, under `samples/d2/d2gs/` (see below) |
| `D2Game.dll` + `D2Common.dll` | Game simulation | Yes (ported 1:1) |

Reference binaries taken from a running 1.13c realm (`samples/d2/d2gs/`):

| File | Identity | SHA-256 |
|---|---|---|
| `d2server.dll` | `D2GSLib 1.11.0.0` (2007) carrying the community "D2Server 1.13 patch build 03" (2010) | `1b74f7f2312e058707f791a16d3c03b282685aec49dcff4c8868d5e761bacb8f` |
| `D2GS.exe` | Original shell `1.10.3.6` (2004) | `0f86acdc0dd654ae7e8619292cca7fad7522df5682240895055995568c0c4cf1` |
| `d2warden.dll` | Anti-cheat add-on (disabled in that deployment) | `ae107ca816c32fedc20ce128507241c3b38e44abfd2cf0f721f597e92159daed` |

On that realm `D2Game.dll`, `D2Common.dll`, `D2Net.dll`, `Fog.dll`, and `Storm.dll` are byte-identical
to `samples/d2/`. Two caveats bound how far this host layer may be used as ground truth:

- At start-up `d2server.dll` applies **39 in-memory patches** to the game DLLs (host infrastructure
  plus two world-event hooks) and, once its configuration is loaded, a further set of gameplay
  patches (hireling AI, experience fix, Pandemonium event, and others). A realm running it with a
  configuration therefore does **not** behave exactly like the unpatched 1.13c DLLs.
- The project target is unpatched 1.13c. `d2server.dll` is authoritative only for the *host
  contract* (how a realm game is created, how a save is injected, when callbacks fire); every
  gameplay patch it carries must be identified and kept out of the kernel.

Callback table the shell hands to `D2Server.dll`, and the S2S traffic each callback produces:

| Callback | Meaning | S2S effect |
|---|---|---|
| `FindPlayerToken(char, token, gameId) → bool, account` | Validate a client logon against a pending join | none (local lookup) |
| `GetDatabaseCharacter(char, clientId, account)` | Engine wants the save | `gs → dbs 0x31`; the answer is delivered back through `D2GSSendDatabaseCharacter` |
| `SaveDatabaseCharacter(char, account, data, size)` | Engine produced a save | `gs → dbs 0x30` (the shell drops the first 2 bytes of the engine buffer) |
| `EnterGame(gameId, char, class, level)` | Player is in | `gs → cs 0x22` enter |
| `LeaveGame(gameId, class, level, exp, status, char, portrait, unlock, account, …)` | Player left | charinfo save, `gs → dbs 0x33` unlock, `gs → cs 0x22` leave |
| `CloseGame(gameId)` | Game destroyed | `gs → cs 0x23` |
| `UpdateGameInformation(gameId, char, class, level)` | Level / class changed | `gs → cs 0x22` update |
| `UpdateCharacterLadder(char, class, level, expLow, expHigh, status)` | Ladder tick | `gs → dbs 0x32` |
| `UnlockDatabaseCharacter` | Engine could not allocate the client after a successful token check | none in the reference shell (log only) |
| `RelockDatabaseCharacter` | Engine regenerated the save and found it identical to the stored one, so no `SaveDatabaseCharacter` follows | none in the reference shell (log only) |
| `LoadComplete(gameId, char, expansion)` | Player finished loading | none (MOTD) |

Game creation flags the shell passes to `D2GSNewEmptyGame`: base `0x00000004`,
`| 0x00100000` expansion, `| 0x00200000` ladder, `| 0x00000800` hardcore, `| (difficulty << 12)`.
These match the arena-flag layout already documented for `C2S 0x67` in
[`d2game-d2net-multiclient-iat-113c.md`](./d2game-d2net-multiclient-iat-113c.md).

---

## 7. Open Items (not yet verified)

1. **Closed-realm engine path: reverse-engineered, not yet ported.** The engine side of §5 and §6
   (realm games use `bGameType = 0`; token check; host-injected save; callback argument lists and
   call sites) is documented in
   [`d2game-realm-host-interface-113c.md`](./d2game-realm-host-interface-113c.md), and the host
   library with its patches in
   [`d2server-dll-host-and-patches-113c.md`](./d2server-dll-host-and-patches-113c.md). The kernel
   pieces that are still missing are listed in §10 of the first document.
2. **Deployed PvPGN version.** The reference realm runs a self-built `1.99.7.2.1-PRO` whose tree
   has the same layout and the same `3072` packet constant as the pinned commit; a line-by-line
   comparison of the S2S handlers has not been done.
3. **Save size ceiling.** The pinned commit's shared packet layer caps a packet at `3072` bytes and
   appears to treat a larger declared `size` as corrupt; on the reply side it sends the `0x31`
   header followed by unframed raw chunks when the save does not fit. However, the reference realm
   holds saves of up to `3413` bytes (5 of 3085 above 3000) that were stored through `0x30` by the
   original shell, so the inbound cap evidently does not apply as read. The exact inbound limit and
   the raw-chunk reply path still need a packet capture before the save path is designed.
4. **Charinfo / portrait payload (`datatype = 2`).** Layout is the 192-byte charinfo file
   (`magic 0x12345678`, `version 0x00010000`, timestamps, names, 34-byte portrait, summary); the
   producer side is not specified here.
5. **`SETCONFFILE` contents.** `d2server.ini` semantics are not covered.
