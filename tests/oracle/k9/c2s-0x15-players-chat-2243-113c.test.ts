/**
 * Regression test for #2243 (parent #2230): `D2gsKernelBridge113c` must NOT intercept raw
 * `C2S 0x15` chat packets (`"players set to %d"`, `"/players N"`, `"players N"`) or fabricate
 * `S2C 0x26` (`type = 0x04`, sender = `"Server"`).
 *
 * Verified against `D2Game.dll` v1.13c (`kb/engine/d2game-playersx-10049-113c.md`):
 * - `0x6FD31C1C` (`gdwDifficultyPlayers`) has only two `.text` xrefs: `0x6FC5743B` (writer,
 *   `D2Game.#10049` = `0x6FC57430`) and `0x6FC579CF` (reader, `GAME_GetEffectivePlayerCount`).
 * - `D2Game:0x6FCEDBB0` (`PACKET_ProcessChatOrWhisperMessage`) contains zero `/players` checks
 *   and echoes `C2S 0x15` as ordinary `S2C 0x26` (`type = 0x01`, sender = charName).
 * - `D2Client:0x6FB20A4B..0x6FB20AA7` invokes `D2Game.#10049` (`setPlayersX()`) directly in-process
 *   and then sends `"players set to %d"` as ordinary `C2S 0x15` chat.
 */
import { describe, expect, it } from 'vitest'

import { decode0x26ChatMessage } from '../../../src/netproto/d2gs/s2c/chat.ts'
import { GAME_GetEffectivePlayerCount113c } from '../../../src/server/game/regpop-spawn-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'

function encodeC2sChat(text: string): Uint8Array {
  const pkt = new Uint8Array(3 + text.length + 3)
  pkt[0] = 0x15
  pkt[1] = 0x01
  pkt[2] = 0x00
  for (let i = 0; i < text.length; i++) {
    pkt[3 + i] = text.charCodeAt(i) & 0x7f
  }
  return pkt
}

describe('[#2243] C2S 0x15 /players chat parity in Single Player (D2Game:0x6FCEDBB0)', () => {
  it('echoes raw C2S 0x15 players lines as ordinary S2C 0x26 type=0x01 without mutating 0x6FD31C1C', () => {
    const adapter = new LocalKernelD2gsAdapter113c({
      charName: 'ManBarbChaos',
      classId: 4,
      gameType: 3,
      playersX: 1,
    })
    const { bridge } = adapter
    const rawS2c: Uint8Array[] = []
    const unsub = bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.clientId === adapter.handle.clientId) {
        rawS2c.push(pkt.bytes.slice())
      }
    })
    try {
      expect(bridge.m.u8((bridge.pGame + 0x6a) >>> 0)).toBe(3)
      expect(adapter.getPlayersX()).toBe(1)

      const variants = [
        'players set to 1',
        'players set to 8',
        '/players 8',
        'players 4',
        'players: 6',
        'players set 5',
      ]

      for (const line of variants) {
        bridge.feedC2SPacket(adapter.handle.clientId, encodeC2sChat(line))
        bridge.stepFrame()
      }

      // Paused queue-1 pump must also echo without intercepting.
      const pausedLine = 'players set to 7'
      bridge.feedC2SPacket(adapter.handle.clientId, encodeC2sChat(pausedLine))
      bridge.pumpSystemOnlyWhilePaused()

      const decodedChats: Array<{ rawType: number; from: string | undefined; text: string }> = []
      for (const pkt of rawS2c) {
        if (pkt[0] === 0x26) {
          const ev = decode0x26ChatMessage(pkt)
          if (ev.type === 'Chat') {
            decodedChats.push({ rawType: pkt[1]!, from: ev.from, text: ev.text })
          }
        }
      }

      // None of the raw C2S 0x15 lines may mutate playersX / 0x6FD31C1C.
      expect(adapter.getPlayersX()).toBe(1)
      expect(bridge.m.u32((bridge.pGame + 0x1d20) >>> 0)).toBe(1)
      expect(bridge.m.u32(0x6fd31c1c)).toBe(1)
      expect(GAME_GetEffectivePlayerCount113c(bridge.m, bridge.pGame)).toBe(1)

      // Zero fabricated S2C 0x26 type=0x04 ("Server") packets; every line echoes as type=0x01.
      expect(decodedChats.filter((c) => c.rawType === 0x04)).toHaveLength(0)
      for (const line of [...variants, pausedLine]) {
        expect(decodedChats).toContainEqual({
          rawType: 0x01,
          from: 'ManBarbChaos',
          text: line,
        })
      }

      // Direct in-process D2Game.#10049 equivalent (`setPlayersX`) still updates 0x6FD31C1C.
      expect(adapter.setPlayersX(8)).toBe(8)
      expect(bridge.m.u32(0x6fd31c1c)).toBe(8)
      expect(GAME_GetEffectivePlayerCount113c(bridge.m, bridge.pGame)).toBe(8)
    } finally {
      unsub()
      adapter.leave()
    }
  })
})
