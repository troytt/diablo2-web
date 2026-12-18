/**
 * Authoritative v1.13c S2C packet uninitialized-padding normalizer and `0x3E` zero-tail framing
 * expander shared across:
 * - `tools/oracle/import-play-recording.ts` (`compareOracleWithRecording` / `normalizeLockstepPacket`)
 * - `tools/oracle/lib/trace-diff.ts` (`diffS2cFramePackets` / `diffTraces`)
 * - `tools/oracle/kern-replay/replay-113c.ts` (`diffFrame113c`)
 *
 * Purity invariant: this module MUST have zero imports from `src/server-host/` or `src/common/`
 * (verified by `tests/oracle/k1/replay-purity.test.ts` and `tests/arch/boundaries.test.ts`).
 *
 * Every mask below is backed by a standalone `samples/d2/D2Game.dll` + `samples/d2/D2Client.dll`
 * disassembly proof under `kb/network/`. No semantic byte is ever masked.
 */

const HEX_BYTE_RE = /^[0-9a-f]{2}$/

/**
 * Lowercases an S2C packet hex string and zeroes only disassembly-proven uninitialized stack
 * padding bytes across the 9 proven v1.13c S2C opcodes (`0x21`, `0x22`, `0x2605`/`0x2606`, `0x27`,
 * `0x2A`, `0x50`, `0x58`, `0x62`, `0x82`). Malformed lengths, non-hex count bytes, and unproven
 * subtypes are returned untouched (lowercased only) so defects are never masked.
 */
export function normalizeS2cPacket113c(hex: string): string {
  const lower = hex.toLowerCase()

  // 1. S2C 0x2A (`NpcTransaction`, 15B = 30 hex chars): `D2Game:0x6FCAAC90` (29 callers) and all
  //    11 inline `0x2A` builders leave bytes `+3..+6` uninitialized on the stack; `D2Client:0x6FB5F9B0`
  //    never reads `+3..+6` (`kb/network/d2game-s2c-2a-npc-transaction-padding-6fcaac90-113c.md`).
  if (lower.length === 30 && lower.startsWith('2a')) {
    return `${lower.slice(0, 6)}00000000${lower.slice(14)}`
  }

  // 2. S2C 0x22 (`UpdateSkillStatus`, 12B = 24 hex chars): `D2Game:0x6FCAD570` (sole builder, 10
  //    callers) leaves bytes `+2` and `+0xA` uninitialized on its `sub esp, 0xc` stack frame;
  //    `D2Client:0x6FB5C800` reads `+3..+9` and `+0xB` only
  //    (`kb/network/d2game-s2c-22-update-skill-status-padding-6fcad570-113c.md`).
  if (lower.length === 24 && lower.startsWith('22')) {
    return `${lower.slice(0, 4)}00${lower.slice(6, 20)}00${lower.slice(22)}`
  }

  // 3. S2C 0x21 (`UpdateSkill`, 12B = 24 hex chars): `D2Game:0x6FCAD5F0` (sole builder, 7 callers)
  //    writes `+0..+0xA` only on its `sub esp, 0xc` stack frame, leaving byte `+0xB` uninitialized;
  //    `D2Client:0x6FB5C910` reads `+1..+9` only
  //    (`kb/network/d2game-s2c-21-update-skill-padding-6fcad5f0-113c.md`).
  if (lower.length === 24 && lower.startsWith('21')) {
    return `${lower.slice(0, 22)}00`
  }

  // 4. S2C 0x26 type 0x05 (`OverheadChat`, >= 12B = even length >= 24 hex chars): `D2Game:0x6FC9ACB0`
  //    -> `0x6FCAB470` (sole `nChatType=0x05` builder, 4 callers) leaves bytes `+8..+9` uninitialized
  //    and emits `12 + strlen(szMessage)` bytes (`+10` empty `szNick` NUL + `+11..` `szMessage` NUL);
  //    `D2Client:0x6FB5F9F0 -> 0x6FB2F780` ignores `+8..+9` on `nChatType == 5`
  //    (`kb/network/d2game-s2c-26-overhead-chat-padding-6fc9acb0-113c.md`).
  if (lower.length >= 24 && (lower.length & 1) === 0 && lower.startsWith('2605')) {
    return `${lower.slice(0, 16)}0000${lower.slice(20)}`
  }

  // 4b. S2C 0x26 type 0x06 (`WhisperEcho`, >= 12B = even length >= 24 hex chars): `D2Game:0x6FCEDE9B`
  //     -> `0x6FCAB470` builds the whisper-echo `D2GSPacketSrv26` on stack at `[esp+0x288]` without
  //     zeroing it and never writes byte `+9` (`[esp+0x291]`), leaking raw stack residue;
  //     `D2Client:0x6FB5F9F0 -> 0x6FB2F780` never reads `[ebp+0x09]` on `nChatType == 6`
  //     (`kb/network/d2game-multiclient-parity-fixes-113c.md`).
  if (lower.length >= 24 && (lower.length & 1) === 0 && lower.startsWith('2606')) {
    return `${lower.slice(0, 18)}00${lower.slice(20)}`
  }

  // 5. S2C 0x27 (`NPCInfo`, 40B = 80 hex chars): `D2Game:0x6FC68BA0` / `0x6FC54B80` leave alignment
  //    byte `+7`, per-slot alignment bytes `+9 + 4*i` (`i < count`), and unused slots
  //    `+(8 + 4*count)..+39` uninitialized; `D2Client:0x6FB5D680 -> D2Common.#10619/#10485` clamps
  //    `count = min(pkt[6], 8)` while semantic byte `+6` (`rawCount`) itself stays unmasked
  //    (`kb/network/d2game-s2c-27-npc-info-padding-113c.md`).
  if (lower.length === 80 && lower.startsWith('27')) {
    const countHex = lower.slice(12, 14)
    if (!HEX_BYTE_RE.test(countHex)) return lower
    const rawCount = Number.parseInt(countHex, 16)
    if (!Number.isFinite(rawCount)) return lower
    const count = Math.min(rawCount, 8)
    let out = `${lower.slice(0, 14)}00`
    for (let i = 0; i < 8; i++) {
      const off = 16 + i * 8
      if (i < count) {
        out += `${lower.slice(off, off + 2)}00${lower.slice(off + 4, off + 8)}`
      } else {
        out += '00000000'
      }
    }
    return out
  }

  // 6. S2C 0x82 (`PortalOwnership`, 29B = 58 hex chars): `D2Game:0x6FCAD040` copies `szName` into
  //    bytes `+5..+20` via `Storm.#501 SStrCopy`, leaving bytes strictly after the first NUL byte
  //    within `[+5..+20]` uninitialized (`kb/network/d2game-s2c-82-portal-owner-padding-6fcad040-113c.md`).
  if (lower.length === 58 && lower.startsWith('82')) {
    for (let i = 0; i < 16; i++) {
      const pos = 10 + i * 2
      if (lower.slice(pos, pos + 2) === '00') {
        const padBytes = 15 - i
        if (padBytes > 0) {
          return `${lower.slice(0, pos + 2)}${'00'.repeat(padBytes)}${lower.slice(42)}`
        }
        break
      }
    }
    return lower
  }

  // 7. S2C 0x50 (`QuestItemState`, 15B = 30 hex chars): five `D2Game.dll` builders leave trailing
  //    stack bytes uninitialized (`0x0002` @ `0x6FCE1030`, `0x000D` @ `0x6FCE4B10`, `0x0024` @
  //    `0x6FC78A40` leave `+5..+14`; `0x0004` @ `0x6FC847B0` leaves `+13..+14`; `0x0017` @
  //    `0x6FCDBD20` leaves `+3..+14`); `0x0001` writes all 15 bytes and stays strictly unmasked
  //    (`kb/network/d2game-s2c-50-quest-item-state-padding-113c.md`).
  if (lower.length === 30 && lower.startsWith('50')) {
    const qType = lower.slice(2, 6)
    if (qType === '0200' || qType === '0d00' || qType === '2400') {
      return `${lower.slice(0, 10)}${'00'.repeat(10)}`
    }
    if (qType === '0400') {
      return `${lower.slice(0, 26)}0000`
    }
    if (qType === '1700') {
      return `${lower.slice(0, 6)}${'00'.repeat(12)}`
    }
  }

  // S2C 0x16 (`D2Game:0x6FCAA2A0`, `9 * nCount + 13` bytes) is deliberately NOT masked: its 9
  // trailing bytes are never written by the builder, but the packet is built in place inside a
  // client packet chunk that `0x6FCAA3E0` zero-fills (`0x6FCAA442..0x6FCAA44B`, `rep stos` over all
  // `0x208` bytes) on both acquisition paths (free-list pop `0x6FCAA41A` and fresh allocation
  // `0x6FCAA43B`), so the tail is deterministically zero and compared strictly
  // (`kb/network/d2game-out-of-frame-s2c-sendupdates-113c.md` section 2).

  // 8. S2C 0x58 (`OpenUiBox`, 7B = 14 hex chars): `D2Game:0x6FCAAB20` callers for `uiType`
  //    `0x00`, `0x01`, `0x04`, `0x06`, `0x07` never write byte `+6` (`0x6FC8A8CE`, `0x6FCE6373`,
  //    `0x6FC8E8CE`, `0x6FC8E7B1`, `0x6FCE043F`, `0x6FCE0955`, etc.), and `D2Client:0x6FB50250`
  //    never reads `[esi+6]` on those subtypes. `uiType == 0x05` (`0x6FC8E820` / `0x6FB5029E`)
  //    writes and reads byte `+6` and stays strictly unmasked
  //    (`kb/network/d2game-s2c-58-open-ui-padding-6fcaab20-113c.md`).
  if (lower.length === 14 && lower.startsWith('58')) {
    const uiType = lower.slice(10, 12)
    if (
      uiType === '00' ||
      uiType === '01' ||
      uiType === '04' ||
      uiType === '06' ||
      uiType === '07'
    ) {
      return `${lower.slice(0, 12)}00`
    }
  }

  // 9. S2C 0x62 (`EndNpcInteract`, 7B = 14 hex chars): all 3 `D2Game.dll` emitters
  //    (`0x6FC68414..0x6FC6848C`, `0x6FCAAD10..0x6FCAAD29` via `0x6FC58930`, and
  //    `0x6FC58A6F..0x6FC58A88`) write only bytes `+0..+5` (`0x62`, `bUnitType`, `dwUnitId`) and
  //    push length `7`, leaving byte `+6` as uninitialized stack residue (e.g. `0x22` on F418 of
  //    `k9-t2-s2c-0x62-npc-close`); `D2Client:0x6FB5DFD0` (`0x6FB8E2F8`) reads only `+1` and `+2..+5`
  //    (`kb/network/d2game-s2c-62-end-npc-interact-padding-113c.md`).
  if (lower.length === 14 && lower.startsWith('62')) {
    return `${lower.slice(0, 12)}00`
  }

  return lower
}

/**
 * Expands `D2Game:0x6FCAB010` fixed-34-byte (`0x22`) `S2C 0x3E` buffers whose declared length byte
 * `+1` (`bLen`, `2 <= bLen < 34`) is followed exclusively by `34 - bLen` zero bytes (`0x00`) into
 * `[packet[0..bLen-1], ...Array(34 - bLen).fill('00')]` to match client stream framing.
 *
 * No other opcode, length, or non-zero tail is ever split or merged across packet boundaries.
 */
export function expandOracle0x3eZeroTailPackets113c(packets: readonly string[]): string[] {
  const out: string[] = []
  for (const hex of packets) {
    const lower = hex.toLowerCase()
    if (lower.length === 68 && lower.startsWith('3e')) {
      const lenHex = lower.slice(2, 4)
      if (HEX_BYTE_RE.test(lenHex)) {
        const bLen = Number.parseInt(lenHex, 16)
        if (bLen >= 2 && bLen < 34) {
          const tailBytes = 34 - bLen
          if (lower.slice(bLen * 2) === '00'.repeat(tailBytes)) {
            out.push(lower.slice(0, bLen * 2))
            for (let i = 0; i < tailBytes; i++) out.push('00')
            continue
          }
        }
      }
    }
    out.push(hex)
  }
  return out
}
