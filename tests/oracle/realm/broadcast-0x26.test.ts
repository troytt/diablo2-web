/**
 * Real-DLL Oracle Parity for `D2GSSendClientChatMessage` -> `S2C 0x26` system broadcasts
 * (`tests/fixtures/oracle/realm/broadcast-0x26.json`).
 *
 * Verifies that `D2gsKernelBridge113c.sendSystemChatMessage(...)` emits the exact byte-for-byte
 * wire payload produced by unmodified 1.13c `d2server.dll` + `D2Game.dll` (no `d2server.ini`).
 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { D2gsKernelBridge113c, type D2gsRealmHost113c } from '../../../src/server-host/index.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const FIXTURE_PATH = resolve(HERE, '../../fixtures/oracle/realm/broadcast-0x26.json')
const SAVE_PATH = resolve(HERE, '../../fixtures/oracle/realm/saves/RealmHero.d2s')
const PINNED_SHA256 = 'a13f55d3408ea0bc8907345226f1419e181c682484496d191cc342513b584493'

interface BroadcastCase {
  readonly chatType: number
  readonly color: number
  readonly senderName: string
  readonly message: string
  readonly apiReturnLen: number
  readonly queue: number
  readonly wireLen: number
  readonly wireHex: string
}

interface BroadcastFixture {
  readonly schemaVersion: number
  readonly stock113c: boolean
  readonly d2serverIni: boolean
  readonly cases: readonly BroadcastCase[]
}

function buildC2s68(token: number, gameId: number, classId: number, charName: string): Uint8Array {
  const buf = new Uint8Array(37)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x68
  dv.setUint32(1, token >>> 0, true)
  dv.setUint16(5, gameId & 0xffff, true)
  buf[7] = classId & 0xff
  dv.setUint32(8, 0x0d, true)
  buf[12] = 0x01
  buf[16] = 0x10
  for (let i = 0; i < charName.length && i < 15; i++) {
    buf[21 + i] = charName.charCodeAt(i) & 0x7f
  }
  return buf
}

describe('Closed-realm D2GSSendClientChatMessage S2C 0x26 oracle parity', () => {
  it('matches unmodified 1.13c d2server.dll wire bytes for all recorded chat types & colors', async () => {
    const raw = readFileSync(FIXTURE_PATH)
    expect(createHash('sha256').update(raw).digest('hex')).toBe(PINNED_SHA256)

    const fixture = JSON.parse(raw.toString('utf8')) as BroadcastFixture
    expect(fixture.stock113c).toBe(true)
    expect(fixture.d2serverIni).toBe(false)
    expect(fixture.cases.length).toBeGreaterThanOrEqual(3)

    const resolver = await getSharedBootstrapResolver()
    const resolved = resolver({ act: 0, areaId: 1, difficulty: 0, mapSeed: 0x12345678 })
    const drlgBundleData = resolved?.drlgBundleData
    expect(drlgBundleData).toBeDefined()
    const saveBytes = new Uint8Array(readFileSync(SAVE_PATH))
    const charClass = (saveBytes[0x28] ?? 1) as 0 | 1 | 2 | 3 | 4 | 5 | 6
    expect(charClass).toBeGreaterThanOrEqual(0)
    expect(charClass).toBeLessThanOrEqual(6)
    const host: D2gsRealmHost113c = {
      setGameData: () => 0x1001,
      findPlayerToken: () => ({ accountName: 'TestAcct', playerData: 0x50524f42 }),
      getDatabaseCharacter: () => {},
    }

    const bridge = D2gsKernelBridge113c.createEmptyRealmGame({
      gameId: 1,
      difficulty: 0,
      expansion: true,
      hardcore: false,
      ladder: false,
      initSeed: 0x12345678,
      objectSeed: 0x12345678,
      drlgBundleData,
      realmHost: host,
    })

    const received: Uint8Array[] = []
    bridge.onUncompressedS2CPacket((pkt) => {
      if (pkt.clientId === 1) {
        received.push(pkt.bytes.slice())
      }
    })

    try {
      bridge.registerHeadlessClient(1, {
        defaultCharName: 'RealmHero',
        defaultCharClass: charClass,
        wireFormat: 'uncompressed',
        logonComplete: true,
      })
      bridge.feedC2SPacket(1, buildC2s68(0x11223344, 1, charClass, 'RealmHero'))
      bridge.stepFrame()
      expect(
        bridge.deliverRealmCharacter(1, {
          save: saveBytes,
          playerData: 0x50524f42,
          playerInfo: { hi: 0x01d00000, lo: 0x4d41524b },
        }),
      ).toBe(saveBytes.byteLength)
      bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
      bridge.stepFrame()

      for (const tc of fixture.cases) {
        received.length = 0
        const sent = bridge.sendSystemChatMessage(1, tc.message, {
          chatType: tc.chatType,
          color: tc.color,
          senderName: tc.senderName,
        })
        expect(sent).toBe(1)
        const chatPkts = received.filter((p) => p[0] === 0x26)
        expect(chatPkts).toHaveLength(1)
        const actual = chatPkts[0]!
        // D2Net.#10002 may coalesce subsequent same-tick queue-1 S2C packets (e.g. case 0
        // appends 0x8A + 0x67 NPC ticks after the 40-byte S2C 0x26 message); apiReturnLen
        // is the exact byte count returned by D2GSSendClientChatMessage.
        expect(tc.wireLen).toBeGreaterThanOrEqual(tc.apiReturnLen)
        expect(actual.byteLength).toBe(tc.apiReturnLen)
        expect(Buffer.from(actual).toString('hex')).toBe(tc.wireHex.slice(0, tc.apiReturnLen * 2))
      }
    } finally {
      bridge.endGame()
    }
  })
})
