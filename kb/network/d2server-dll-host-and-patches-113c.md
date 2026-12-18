# `d2server.dll` Realm Host Library: Structure and Every Patch It Applies to the 1.13c Game DLLs

## Scope & Provenance

`d2server.dll` is the library the original game-server shell (`D2GS.exe`) links against to run
`D2Game.dll` as a closed-realm server. This document answers two questions for the build kept in
`samples/d2/d2gs/`: **how it drives the engine**, and **exactly which bytes of the stock 1.13c DLLs
it changes** — so that the host contract can be reproduced while its gameplay modifications are
kept out of a kernel whose target is unpatched 1.13c.

- **Binary**: `samples/d2/d2gs/d2server.dll`, ImageBase `0x68000000`,
  SHA-256 `1b74f7f2312e058707f791a16d3c03b282685aec49dcff4c8868d5e761bacb8f`.
  Two layers in one file:
  - sections `.text` / `.rdata` / `.data`: `D2GSLib 1.11.0.0 Build On Feb 16 2007`, which announces
    itself as built for `Diablo2 LOD v1.11b`;
  - section `marsgod` (`0x68021000`, `0x4000` bytes): `Version 1.13 patch build 03 by marsgod.
    2010-03-24`, which retargets the library to the 1.13c DLLs and adds its own features.
- **Ground truth for the patch list**: a before/after diff of the loaded images of the stock DLLs
  (`Fog`, `Storm`, `D2Lang`, `D2CMP`, `D2Common`, `D2Net`, `D2gfx`, `D2Win`, `D2sound`, `D2Game`),
  taken by `tools/oracle/realm-probe/` around the library's start-up. Read-only sections are diffed
  byte by byte; writable sections are reported only where a dword changed to a pointer into
  `d2server.dll` (start-up noise in `.data` is otherwise indistinguishable from patches).
- **Naming aid**: an assembly listing whose banner string and labels match the `marsgod` section
  ships in the PvPGN source tree (`src/d2server_patches/`). It was used only to name patches that
  the diff had already located; two table-pointer edits it describes are *not* visible to the diff
  (they point inside `D2Game.dll` itself) and are marked "listing only".
- VAs of the game DLLs are given at their preferred bases. At run time `D2Game.dll`, `D2Net.dll`
  and `D2Lang.dll` are relocated (Storm occupies `0x6FBF0000..0x6FC50000`); the library rebases
  every address it uses.

---

## 1. How the Library Is Put Together

### 1.1 Public interface

`QueryInterface()` (the only export, ordinal `10000`) returns a table at `0x6800D048`:

| Offset | Entry | VA | Forwards to |
|---|---|---|---|
| `+0x08` | `D2GSStart(pInfo)` (thread procedure) | `0x68001000` | pre-init → init → main loop |
| `+0x0C` | `D2GSSendDatabaseCharacter` | `0x680018D0` | `D2Game.#10035` |
| `+0x10` | `D2GSRemoveClientFromGame` | `0x68001910` | `D2Game.#10003` |
| `+0x14` | `D2GSNewEmptyGame` | `0x68001870` | `D2Game.#10044` |
| `+0x18` | `D2GSEndAllGames` | `0x68001930` | `D2Game.#10006` |
| `+0x1C` | `D2GSSendClientChatMessage` | `0x680033E0` | builds a packet, `0x6FCAA3E0` |
| `+0x20..+0x3C` | tick count, anti-cheat data, config load, "after end", world-event state, debug game info, tick check | `0x68001950..0x68001A50` | library-internal |

The engine side of these calls is documented in
[`d2game-realm-host-interface-113c.md`](./d2game-realm-host-interface-113c.md).

### 1.2 Why the shell must import it statically

The library's only game-DLL import is `STORM.dll #252`. That import exists to force `Storm.dll` to
be mapped at process start: when Storm is loaded later by `LoadLibrary`, its `DllMain` seeds the MPQ
crypt table with a poison value and every archive lookup fails (first symptom:
`Error opening file: data\local\font\LATIN\default.map`, then a null copy inside `D2Lang.dll`).
A host that loads the game DLLs dynamically has to undo that itself.

### 1.3 Function resolution

- **By ordinal** (table at `0x6800E518`, triples of `{&hModule, &pfn, ordinal}`): Fog, D2Common,
  D2Net, D2Lang, the graphics/sound stubs, and the `D2Game.dll` host exports
  `#10002, #10003, #10006, #10008, #10024, #10034, #10035, #10037, #10038, #10040, #10044,
  #10047, #10048`.
- **By address** (the patch table below, entries flagged `0x40`): twelve internal `D2Game.dll`
  functions are located by VA and stored in variables for direct calls.

### 1.4 Callback adaptation

The library registers its own 16-slot table (`0x68013560`) with `D2Game.#10048`; each slot is a
small wrapper that forwards to the shell's table in the same slot order. Two wrappers change the
argument list, because the engine's signatures grew after the shell ABI was frozen:

| Slot | Engine passes | Shell receives |
|---|---|---|
| `+0x04` LeaveGame | 20 arguments | 15 (the `marsgod` shim at `0x68021038` moves the 20th, `&pClient[+0x190]`, into the last shell slot) |
| `+0x18` FindPlayerToken | 9 arguments | 7 (the last two out-pointers are dropped) |

Slot `+0x10` (log message) is the shell's function unwrapped; slots `+0x40..+0x64` are zeroed
except `+0x54`, which is set to a bare `ret`.

---

## 2. Patch Table of the Base Library (41 entries)

Table at `0x6800D9C8`, `0x2C` bytes per entry:
`{szModule, va, srcLen, pSrc, dstLen, pDst, kind, mask, pSaveVar, szPattern, 0}`.

| `kind` | Meaning |
|---|---|
| `0x00` | overwrite `srcLen` bytes with the bytes at `pDst` |
| `0x01` / `0x03` | overwrite a 4-byte absolute address operand (`0x03`: with the value stored at `pDst`) |
| `0x20` | redirect a `call rel32`: the original target is saved to `pSaveVar`, the new target is `*pDst` |
| `0x40` | no write: store the function's address in `pSaveVar` |

The start-up log line `39 of 39 Patches Successfully Applied` counts 39 of the 41 entries: the two
entries with mask `0x40000002` (`Fog 0x6FF54F21`, `Fog 0x6FF6C895`) are not applied in this
configuration, which the image diff confirms (no change at either address).

Reconciliation with the diff: 17 changed runs in `Fog.dll .text`, 8 in `D2Game.dll .text`
(two adjacent entries merge into one run), and 13 address-only entries with no write =
39 entries; nothing else in any read-only section of the ten DLLs changes at this stage.

### 2.1 `Fog.dll` (19 entries, 17 applied) — memory pools and diagnostics

| VA | Change | Purpose |
|---|---|---|
| `0x6FF6AA75`, `0x6FF6AEEB`, `0x6FF6AF36`, `0x6FF6B0CB`, `0x6FF6B56C`, `0x6FF6B79B`, `0x6FF6B7EA`, `0x6FF6B848`, `0x6FF6B96D`, `0x6FF6B9B0`, `0x6FF6BCBD`, `0x6FF6BDEA` | address operand `0x6FF9AF94` → a heap block allocated by the library | Fog's memory-pool manager (`Fog.#10142..#10148`) is pointed at a pool array sized for `maxGames + 2` (log: `PatchFogPool: Pre-Allocate N Pools`) |
| `0x6FF6AEDF`, `0x6FF6B98A` | address operand `0x6FFA6DF8` → `0x6FF9AF94` | same pool rework |
| `0x6FF6AEF9` | `7C` → `EB` | the `cmp eax, 8` bound in the pool code always takes its in-range branch |
| `0x6FF5DD10` | function entry → `pop ecx; pop eax; push ecx; xor eax, eax; ret` | stubs one Fog function to "return 0" |
| `0x6FF60F78` | immediate `1` → `0` | disables a flag set inside `Fog.#10028` |
| `0x6FF54F21`, `0x6FF6C895` | (not applied) | — |

### 2.2 `D2Game.dll` call redirections (7 entries) — fault isolation and the world event

| Call site | Original target | New target | What the wrapper does |
|---|---|---|---|
| `0x6FCEAF15` | `0x6FCEC550` `C2S_Dispatch` | `0x68002890` | validates the packet length against a size table, runs the handler inside an exception frame |
| `0x6FC4E47E` | `0x6FCEAF30` queue-0 dispatcher | `0x680037C0` | validates system packet type / length, per-client bookkeeping, exception frame |
| `0x6FC7403E` | `0x6FD0C7F0` `PLAYERSAVE_WriteSaveFileBuffer` | `0x68005C90` | exception frame, save-size limit |
| `0x6FC4E2DB` | `0x6FC4E050` `GAME_UpdateGameFrame` | `0x68005BA0` | exception frame per game; a fault is logged and handled by the library instead of taking the process down |
| `0x6FC4D999` | `0x6FC4D500` `CLIENTS_FlushPositionsSaveAndPacketQueue` | `0x68005790` | exception frame |
| `0x6FCDFB28` | `D2Common.#10202` (in the vendor sell path) | `0x68005670` | **world event**: if enabled and the sold item matches the configured key item, records the sale and returns without calling the original; otherwise calls the original |
| `0x6FC4527F` | `0x6FC44950` `MONUMOD_SpawnMinionOrUniqueMonster` | `0x680056F0` | **world event**: when the game is flagged for it, substitutes monster `0x14D` for the spawn |

### 2.3 `D2Game.dll` byte patches (2 entries)

| VA | Change | Context |
|---|---|---|
| `0x6FC4E2E0` | `8B 76 18` → `EB 0C 90` | skips 12 bytes after the redirected `GAME_UpdateGameFrame` call in the update driver |
| `0x6FC72743` | `74 09` → `EB 09` | inside the host task-queue routine `0x6FC726F0` |

### 2.4 Address-only entries (13)

`D2Client 0x6FB7DC21` (reads the address of the game hash table `0x6FBD2360`), and `D2Game`
`0x6FC4AB70`, `0x6FC69FE0`, `0x6FC49BA0`, `0x6FCAA3E0`, `0x6FCFF6A0`, `0x6FD003A0`, `0x6FC74320`,
`0x6FC6AD10`, `0x6FC49820`, `0x6FC4A3B0`, `0x6FC4AAE0`, `0x6FC307E0`.

### 2.5 Other start-up changes (not table entries)

| Location | Change | Purpose |
|---|---|---|
| `Fog.dll` IAT `0x6FF7523C` (`USER32.MessageBoxA`) | → `0x68006FD8` | modal error boxes become log lines |
| `Fog.dll` IAT `0x6FF75258` (`WSOCK32 #116`) | → `0x68007018` (`xor eax, eax; ret`) | no-op |
| `Fog.dll` `.data` `0x6FFA6E6C` | → `0x68005620` | Fog's unhandled-error callback → library error handler |
| `D2Game.dll` `.data` `0x6FD31C3C` / `0x6FD31C40` | → `0x68013560` / `1` | callback table registration (`#10048`) |

**Classification**: everything in §2 is host infrastructure (memory, diagnostics, fault isolation,
malformed-packet rejection) **except the two world-event redirections in §2.2**, which change game
results but act only while the world event is enabled in the configuration.

---

## 3. Patches Added by the `marsgod` Layer

Applied when the shell loads the configuration file (`D2GSLoadConfig`). Without a configuration file
none of them is present — the image diff then shows only §2. With a configuration enabling every
feature, the diff shows the additional runs below.

### 3.1 Unconditional

| VA | Change | Purpose | Class |
|---|---|---|---|
| `D2Game 0x6FD0BB55` | `7E 14` → `90 90` | removes the `CompareFileTime` branch in the ladder-character check (`0x6FD0BAF0`): a ladder character is never demoted for being older than the season start | realm rule |
| `D2Game 0x6FD1A3A8` (`.rdata`) | handler pointer → `0x6802332E` | `C2S 0x66` handler replaced (anti-cheat channel) | host |
| `D2Game 0x6FD003D3`, `0x6FD003D8` | jump displacements `1A`→`31`, `15`→`2C` | unit lookup with an out-of-range unit type returns instead of crashing | crash fix |
| `D2Game 0x6FCBD247` | `74` → `EB` | avoids a crash in one assassin skill path | crash fix |
| `D2Game 0x6FCC23C9` | call target → library | town-portal placement when the spot is fully blocked no longer crashes | crash fix |
| `D2Game 0x6FCCDB9D` | call target → library | removes a leftover aura when its item is unequipped ("dual aura") | **gameplay** |
| `D2Game 0x6FD1A5F0`, `0x6FD1A5F4` (`.rdata`) | function pointers → library | Pandemonium portal opening (two cube outputs) | **gameplay** |
| `D2Game 0x6FC4CCAB` | call target → library | Pandemonium boss spawning | **gameplay** |
| `D2Game 0x6FD2F0AC`, `0x6FD2F0B0`, `0x6FD2F0BC`, `0x6FD2F0C0` (`.data`) | AI table entries → library | AI for two Pandemonium bosses | **gameplay** |
| `D2Game 0x6FD2F0A0` (`.data`) | AI table entry → `0x6FCD8610` | AI for the third Pandemonium boss | **gameplay** (listing only) |
| `D2Game 0x6FD2D9A0` (`.data`) | missile function pointer → `0x6FC5F540` | replaces one missile "do" function | **gameplay** (listing only) |

### 3.2 Gated by `[NewFeatures]` keys

| Key | VA | Change | Class |
|---|---|---|---|
| `EnableExpGlitchFix` | `D2Game 0x6FCFE941`, `0x6FCFE99E` (47 bytes), `0x6FCFE9EA` | rewrites part of the shared-experience computation | **gameplay** |
| `EnableMeleeHireableAI` | `D2Game 0x6FC3C8F9` | `mov edi, 0x62` → call into the library | **gameplay** |
| `EnableNeroPetAI` | `D2Game 0x6FC3E87C` | `mov eax, 0x64` → call into the library | **gameplay** |
| `EnableUnicodeCharName` | `D2Game 0x6FC4A7B5`; `D2Common 0x6FD75EF5`, `0x6FD77B21`, `0x6FD77B78` | replaces the character-name validator called from the join gate; three sign-extending byte loads become zero-extending | name rule |
| `EnablePreCalculateTCNoDropTbl` | `D2Game 0x6FC3252E` | treasure-class no-drop computation replaced by a precomputed table | **gameplay** |
| `EnableEthSocketBugFix` | `D2Game 0x6FC92560` | call target → library | **gameplay** |
| `DisableBugMF` | `D2Game 0x6FC95881` | call target → library | **gameplay** |
| `DisableUberUp`, `DisableDCSpawnInSomeArea`, `EnableWarden` | — | flags read by the library's own code; no further image change observed | **gameplay** / host |

`D2Common.dll` is touched only by `EnableUnicodeCharName`. `Storm`, `D2Lang`, `D2CMP`, `D2Net`,
`D2gfx`, `D2Win` and `D2sound` are never patched in their read-only sections.

---

## 4. Consequences for a Stock-1.13c-Compatible Host

1. **The host contract needs none of these patches.** Creating a realm game, the token check,
   delivering a save, and the save / leave / close callbacks all work through unpatched exports and
   the callback table (verified by driving the engine through them).
2. **Reproduce the intent of §2, not the bytes**: per-game fault isolation, packet length
   validation before dispatch, a save-size limit, and no modal dialogs are properties a new host
   should have natively.
3. **Keep §3 out of the kernel.** A realm running this library with its configuration is *not*
   behaviourally identical to unpatched 1.13c: experience sharing, hireling AI, aura handling,
   magic-find and socket fixes, the Pandemonium event and the world event all differ. Any recording
   taken from such a deployment for comparison purposes must be made with those features disabled,
   i.e. without a configuration file (§3 absent) and with the world event off.
4. **One realm rule is a decision, not a patch**: stock 1.13c demotes a ladder character whose
   timestamp (`pClient+0x190`) is not later than the season start returned by callback `+0x54`; this
   library disables that comparison. A new host must pick one behaviour explicitly.

---

## 5. Reproducing

```bash
# base library only (section 2)
tools/oracle/realm-probe/run-realm-probe.sh patch
# with a configuration enabling the marsgod features (section 3)
REALM_PROBE_INI=<path to d2server.ini> tools/oracle/realm-probe/run-realm-probe.sh patch
grep -E 'PATCH|PTR|SECTION' <printed probe.log>
```

Each `PATCH` line gives module, section, preferred-base VA, length, old bytes and new bytes; each
`PTR` line is a writable-section dword that now points into `d2server.dll`.

---

## Host-Library Packet Rate Limiter (not part of the game engine)

The host library keeps a per-client packet counter of its own, in its base code section
(`0x680069B3..0x68006A04`), independent of `D2Game.dll`:

```text
now = GetTickCount()
if now - [client+0x14] > 1000:  [client+0x18] = 0; [client+0x14] = now     ; one-second window
[client+0x18] += 1
limit = [[0x68010EF0] + 0x34]                                              ; host configuration
if limit != 0 and [client+0x18] >= limit:
    send "You have been kicked for flooding server"; log "client kicked for flooding server"
```

The same routine also carries two silence limits (`0x7530` = 30 s when `[cfg+0x3C]` is set, and
`0xAFC8` = 45 s when `[0x680131D4]` is set) and a "kicked for cheating" path
(`[client+0x10] >= 1000`). The value of the limit in a default configuration was not read out.

**[dyn]** A test client that pinged (`C2S 0x6D`) every 200-350 ms was removed about 5.4 s after
entering (SaveDatabaseCharacter, then LeaveGame, without any `C2S 0x69`); the same client pinging
every 5 s, as the stock client does, stayed for its full 13 s and left normally. The engine's own
idle sweep (`D2Game:0x6FC4D670`) cannot explain the removal: its conditions were not met, and the
only writer of `pClient+0x504` is the queue-0 handler of `C2S 0x70` (`0x6FCEB141`).

Consequences:

- This is host policy, not 1.13c game behaviour. A new host is free to choose its own limits.
- `C2S 0x6D` is **13 bytes** (`D2Net.dll` size table `0x6FBFABD8`). A 9-byte ping makes the server
  swallow the first four bytes of whatever follows; an earlier version of the probe client did
  exactly that, which is what looked like "pings break later packets".
