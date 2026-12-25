# K7 Act 1 Prerequisite `.d2s` Saves & `exportD2s()` Chaining Evaluation (`#2054`)

## 1. Pinned Act 1 Prerequisite Save Set (`tests/fixtures/oracle/saves/k7/`)

All 7 pinned saves are authored from `tests/fixtures/oracle/saves/sorceress-l40-elemental.d2s` (`charName = "Oracle"`, Level 40 Sorceress, Act 1 Normal, Expansion) via `npx tsx tools/oracle/build-prereq-save.ts --build-k7-all` using `tests/fixtures/oracle/saves/k7/k7-prereq-specs.json`. Every committed `.d2s` passes two mandatory verification stages:

1. **Original-Game Write-Back (`tools/oracle/author-save.py`)**: Loaded by original 1.13c `Game.exe` / `D2Game.dll` inside an isolated ephemeral `ORACLE_PREFIX` and written back via in-game `Save & Exit`, with full cleanup of both the work directory and ephemeral prefix.
2. **Headless Real-DLL F3+ Verification (`tools/oracle/run-headless-oracle.sh`)**: Verified on `d2host-113c.exe` (`D2Game.dll` + `D2Common.dll`, seed `12345`, 72 frames / 7 C2S inputs) with active F3+ `C2S 0x40` (`S2C 0x28` + `0x52`) and Rogue Encampment waypoint walk + `C2S 0x13` (`S2C 0x63`), asserting zero S2C packet divergence (`pktDiv = null`), zero unit-state divergence (`stateDiv = null`), valid checksum, zero `npcIntro` payload bytes, and item inventory presence (`t4`).

| Save File | Bytes | SHA-256 (12) | Unlocked WP Areas (`wpIdx`) | Normal `WS` (`0x283..0x284`) | `questWords` (Spec -> Game-Written `0x6FD7D140`) | Items | Headless DLL F3+ Parity | Target K7 Group |
|---|---:|---|---|---|---|---:|---|---|
| `k7-a1-fresh.d2s` | 965 | `8ff32dbb646d` | `[1]` (`0`) | `01 00` | `{}` -> `{}` | 7 | PASS (`F3..72`, `wp=[0]`, `pktDiv=null`, `stateDiv=null`) | G1 (Den of Evil, fresh A1) |
| `k7-a1-wp-coldplains.d2s` | 965 | `153ea554a250` | `[1, 3]` (`0..1`) | `03 00` | `{}` -> `{}` | 7 | PASS (`F3..72`, `wp=[0,1]`, `pktDiv=null`, `stateDiv=null`) | G2 (Cave, Burial Grounds, Crypt, Mausoleum, Blood Raven) |
| `k7-a1-wp-stony-darkwood.d2s` | 965 | `71241f6bc4a6` | `[1, 3, 4, 5]` (`0..3`) | `0f 00` | `{}` -> `{}` | 7 | PASS (`F3..72`, `wp=[0..3]`, `pktDiv=null`, `stateDiv=null`) | G3 (Underground Passage, Dark Wood, Inifuss -> Tristram -> Cain) |
| `k7-a1-wp-blackmarsh.d2s` | 965 | `471337e397b4` | `[1, 3, 4, 5, 6]` (`0..4`) | `1f 00` | `{}` -> `{}` | 7 | PASS (`F3..72`, `wp=[0..4]`, `pktDiv=null`, `stateDiv=null`) | G4 (Hole, Forgotten Tower & Cellar L1–5, Countess) |
| `k7-a1-wp-outercloister-jail.d2s` | 990 | `03285b0732c2` | `[1, 3, 4, 5, 6, 27, 29]` (`0..6`) | `7f 00` | `{}` -> `{}` | 8 (`+cap` q2 ilvl 12) | PASS (`F3..72`, `wp=[0..6]`, `pktDiv=null`, `stateDiv=null`) | G5 (Tamoe Highland, Pit, Monastery Gate, Outer Cloister, Barracks, Smith/Malus -> Charsi Imbue, Jail L1–3) |
| `k7-a1-wp-innercloister-cata2.d2s` | 965 | `49e420340b0b` | `[1, 3, 4, 5, 6, 27, 29, 32, 35]` (`0..8`) | `ff 01` | `{}` -> `{}` | 7 | PASS (`F3..72`, `wp=[0..8]`, `pktDiv=null`, `stateDiv=null`) | G6 (Inner Cloister, Cathedral / Bone Ash, Catacombs L1–4, Andariel -> Warriv East) |
| `k7-a1-q6-andariel-done.d2s` | 965 | `52cbb3b5d89d` | `[1, 3, 4, 5, 6, 27, 29, 32, 35]` (`0..8`) | `ff 01` | `{6: 0x2001}` -> `{6: 0x0001}` | 7 | PASS (`F3..72`, `wp=[0..8]`, `pktDiv=null`, `stateDiv=null`) | G6 standalone Warriv Act 2 travel checkpoint |

### Behavioral Spot-Check: Warriv Act 2 Travel (`k7-a1-q6-andariel-done.d2s`)

Booting `k7-a1-q6-andariel-done.d2s` (`word 6 = 0x0001` post-writeback) in `LocalKernelD2gsAdapter113c` (seed `12345`), walking to Warriv (`classId = 155`, `uid = 4`), and sending `C2S 0x13` -> `C2S 0x2F` -> `C2S 0x38` (`nMenuOption = 0, dwItemGuid = 0`) transitions the player cleanly from Area `1` (Rogue Encampment, Act 1) to Area `40` (Lut Gholein, Act 2), sets `word 7 = 0x2001`, and unlocks the Lut Gholein waypoint (`wpIdx = 9`).

---

## 2. Evaluation of `LocalKernelD2gsAdapter113c.exportD2s()` Chaining

### 2.1 Code & Disassembly Audit (Static Analysis)

Inspecting `src/server/net/local-kernel-d2gs-adapter-113c.ts` (`exportD2s`, lines 656–847) against `D2Game.dll` (`0x6FD0B440`, `0x6FD0B4E0`, `0x6FD0B560`, `0x6FD0B610`, `0x6FD0B700`, `0x6FD0B7B0`, `0x6FD0C470`) and `D2Common.dll` (`0x6FD7D140`):

1. **Live-Exported State (Parity Preserved)**:
   - `Woo!` quests (`0x14F`, 298B): live difficulty slice read via `bridge.getPlayerQuestDataBytes(clientId, difficulty)` and spliced into `questsRaw`.
   - `WS` waypoints (`0x279`, 80B): live difficulty slice read via `bridge.getPlayerWaypointDataBytes(clientId, difficulty)` and spliced into `waypointsRaw`.
   - Attributes (`gf`), skill levels (`if`), hotkeys, left/right/alt skills, active weapon set, active act (`0xA8..0xAA`), map seed (`0xAB`), and player-owned items (`JM`) are all extracted from live `SparseMemory113c`.
2. **Caveat 1 — `D2Common.#10795` (`0x6FD7D140`) Session Bit Normalization (CRITICAL for Chaining)**:
   - When real `D2Game.dll` loads `Woo!` (`0x6FD0B560` / `0x6FC730D0` with `bResetSessionBits = 1`), `D2Common:0x6FD7D140` clears quest bits `13` (`0x2000`) & `14` (`0x4000`) on words `0..41` and sets bit `15` (`0x8000`) whenever bit `1` (`0x0002` `QFLAG_REWARDPENDING`) is set.
   - `D2gsKernelBridge113c` (`d2gs-kernel-bridge-113c.ts:4615-4621`) copies `initialQuestBuffers` raw into `D2QuestRecordStrc` without running `0x6FD7D140`.
   - **Impact on chaining**: If cell `N` completes or progresses a quest (leaving bit `13 = 0x2000`, bit `14 = 0x4000`, or bit `1 = 0x0002` without bit `15 = 0x8000` in live RAM) and calls `exportD2s()`, feeding that raw un-normalized `.d2s` directly into cell `N+1` causes an immediate `S2C 0x28` divergence between `D2Game.dll` and the TS kernel on `C2S 0x40`.
   - **Resolution**: Passing every chained `exportD2s()` save through **mandatory `author-save.py` write-back** runs real `D2Common:0x6FD7D140` + `D2Game:0x6FD0B7B0`, normalizing every quest word to its exact load-time fixed point before cell `N+1` starts.
3. **Caveat 2 — `npcIntro` (`0x2C9`, 52B, `local-kernel-d2gs-adapter-113c.ts:802`)**:
   - `exportD2s()` preserves `base.npcIntro` rather than reading `PlayerData+0x60..+0x68` (`D2Game:0x6FD0B610`).
   - `D2gsKernelBridge113c` initializes `PlayerData+0x60..+0x68` to zero on join (does not hydrate `base.npcIntro`).
   - **Impact on Act 1 Normal chaining**: All K7 base saves have all-zero `npcIntro` payload bytes (`01 77 34 00` + 48 zero bytes), `exportD2s()` preserves those zeros, and `author-save.py` writes back zero `npcIntro` (no NPC interactions occur during Save & Exit). Both `D2Game.dll` and `D2gsKernelBridge113c` therefore boot cell `N+1` with identical zero `npcIntro` buffers (zero divergence). Future multi-act chaining that wants cross-session NPC intro persistence should wire both `D2gsKernelBridge113c` join hydration (`0x6FD0B440`) and `exportD2s()` serialization (`0x6FD0B610`) together.
4. **Caveat 3 — `progression` (`0x25`, `local-kernel-d2gs-adapter-113c.ts:774`)**:
   - `exportD2s()` preserves `base.progression` instead of extracting `(u16 [pClient + 0x0A] >>> 8) & 0xFF` (`D2Game:0x6FD0C53A`).
   - **Impact on Act 1 Normal chaining**: `progression` gates Nightmare (`>= 5` Expansion) and Hell (`>= 10` Expansion) difficulty selection and title prefix display; it does **not** affect Act 1 Normal gameplay or Warriv Act 2 travel (which tests `Woo!` Word `6` bit `0` in `k2-w16b1-113c.ts:2643`).

### 2.2 Empirical Verification Results (Real Wine + Headless `D2Game.dll`)

Three controlled chaining experiments were executed against real 1.13c `Game.exe` (`tools/oracle/author-save.py`) and headless `d2host-113c.exe` (`tools/oracle/run-headless-oracle.sh`, F3+ `C2S 0x40` + Rogue Encampment WP `C2S 0x13`):

1. **Experiment A — Live Gameplay (`C2S 0x40`, `C2S 0x3C`, `C2S 0x03`) -> `exportD2s()` -> `author-save.py` -> Headless DLL**:
   - Input save: `k7-a1-wp-outercloister-jail.d2s` (990B, 8 items including white imbueable `cap`, 7 WPs).
   - Exported raw `.d2s`: **990B**, 8 items preserved, `wp = [0..6]`.
   - After `author-save.py` write-back: **990B**, 8 items preserved, `wp = [0..6]`.
   - Headless DLL F3+ parity: **PASS** on both raw and write-back saves (`frames = 72`, `inputs = 7`, `s2c52Seen = true`, `wp = [0,1,2,3,4,5,6]`, `dllFirstPacketDivergence = null`, `dllFirstStateDivergence = null`).
2. **Experiment B — In-Session Quest Completion (`word 6 = 0x2001`, bit 13 `0x2000` set) -> `exportD2s()` WITHOUT vs WITH `author-save.py`**:
   - Input save: `k7-a1-wp-innercloister-cata2.d2s`, mutated live Normal quest word `6` to `0x2001` (matching in-session Andariel completion where bit 13 is set in RAM), exported via `exportD2s()` (965B, `word 6 = 0x2001`).
   - **WITHOUT `author-save.py` write-back**: **FAILED at Frame 6 with exact predicted `S2C 0x28` divergence** — `D2Game.dll` emitted word `6 = 0x0001` (`...0100...`, stripped by `D2Common:0x6FD7D140`), whereas `D2gsKernelBridge113c` emitted word `6 = 0x2001` (`...0120...`).
   - **WITH mandatory `author-save.py` write-back**: `author-save.py` normalized word `6` (`0x2001` -> `0x0001`, 965B), and headless DLL F3+ verification **PASSED** (`frames = 72`, `inputs = 7`, `s2c52Seen = true`, `wp = [0..8]`, `word6Dll = 0x0001`, `dllFirstPacketDivergence = null`, `dllFirstStateDivergence = null`).
3. **Verdict for K7 Chaining**:
   - `LocalKernelD2gsAdapter113c.exportD2s()` is **safe and zero-divergence for Act 1 Normal save chaining** *if and only if* every chained `.d2s` is passed through **mandatory `tools/oracle/author-save.py` write-back** before use in cell `N+1`. No changes to `exportD2s()` or `D2gsKernelBridge113c` are needed for Act 1 Normal K7.
