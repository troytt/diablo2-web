/**
 * `#2089` (`[K8a]`) save-load order: the item list is loaded before the quest join
 * (`kb/save/d2game-save-load-order-and-quest-join-113c.md`).
 *
 * `D2Game:0x6FC761A0` runs the whole save load (`0x6FC76201`; v96 item list at `0x6FD0DC83` ->
 * `0x6FC74810`) and only then the quest join `0x6FC55090` (`0x6FC76238`). Quest-join node callbacks
 * look for quest items in the player's inventory through `0x6FC2E660`, so their result depends on
 * the items already being there.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { ITEMS_FindQuestItemByBaseCode_6FC2E660_113c } from '../../../src/d2kern-113c/game/k2-laneI-0x6fc3-w1-113c.ts'
import { encodeC2sRequestQuestData, writeD2sChecksum } from '../../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
} from '../../../src/server/index.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')

const S2C_28_HEADER = '28060000000000'
const ZERO_S2C_52 = '52' + '00'.repeat(41)

function s2c28(words: Readonly<Record<number, number>>): string {
  let hex = S2C_28_HEADER
  for (let w = 0; w < 48; w++) {
    const v = words[w] ?? 0
    hex += (v & 0xff).toString(16).padStart(2, '0') + ((v >>> 8) & 0xff).toString(16).padStart(2, '0')
  }
  return hex
}

function s2c52(bytes: Readonly<Record<number, number>>): string {
  let hex = '52'
  for (let i = 1; i < 42; i++) hex += (bytes[i] ?? 0).toString(16).padStart(2, '0')
  return hex
}

/**
 * `S2C 0x28` + `0x52` reply to `C2S 0x40` emitted by the real 1.13c `D2Game.dll` (headless oracle,
 * map seed `12345`, request on frame 5, reply on frame 6) for each fixture save.
 */
const REAL_DLL_QUEST_REPLY: ReadonlyArray<{
  readonly save: string
  readonly s2c28: string
  readonly s2c52: string
}> = [
  { save: 'k4-act1-quest.d2s', s2c28: s2c28({ 1: 0x8002 }), s2c52: ZERO_S2C_52 },
  // Carries `ass` (Book of Skill): A2Q1 keeps word 9 = 0x0021 only when the join sees the item.
  { save: 'k4-act2-quest.d2s', s2c28: s2c28({ 6: 0x0001, 7: 0x0001, 9: 0x0021 }), s2c52: ZERO_S2C_52 },
  // Carries `j34` (Jade Figurine): `0x52` byte 21 is 0x02 only when the join sees the item.
  {
    save: 'k4-act3-quest.d2s',
    s2c28: s2c28({ 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 20: 0x0004 }),
    s2c52: s2c52({ 21: 0x02 }),
  },
  {
    save: 'k4-act4-quest.d2s',
    s2c28: s2c28({ 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 22: 0x0001, 23: 0x0001, 25: 0x8002 }),
    s2c52: ZERO_S2C_52,
  },
  {
    save: 'k4-act5-quest.d2s',
    s2c28: s2c28({
      6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 22: 0x0001, 23: 0x0001, 26: 0x0001, 28: 0x0001,
      37: 0x8202,
    }),
    s2c52: ZERO_S2C_52,
  },
]

function readSave(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES_DIR, name)))
}

/** Joins with `d2s`, sends `C2S 0x40` after the join frames and returns the quest packets of the reply. */
function requestQuestData(d2s: Uint8Array): {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly join28: string[]
  readonly reply28: string[]
  readonly reply52: string[]
} {
  const adapter = new LocalKernelD2gsAdapter113c({ d2s, playRecorder: new PlayRecorder113c() })
  for (let i = 0; i < 3; i++) adapter.bridge.stepFrame()
  const requestFrame = adapter.tickCount
  adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeC2sRequestQuestData())
  for (let i = 0; i < 2; i++) adapter.bridge.stepFrame()

  const join28: string[] = []
  const reply28: string[] = []
  const reply52: string[] = []
  for (const line of exportPlayRecording113c(adapter, { name: 'join-order' }).d2cap.split('\n')) {
    if (line.trim().length === 0) continue
    const rec = JSON.parse(line) as { dir?: string; hex?: string; t?: number }
    if (rec.dir !== 's2c' || typeof rec.hex !== 'string' || typeof rec.t !== 'number') continue
    const hex = rec.hex.toLowerCase()
    const frame = (rec.t - 1000) / 40
    if (hex.startsWith('28') && hex.length === 206) (frame >= requestFrame ? reply28 : join28).push(hex)
    if (hex.startsWith('52') && hex.length === 84 && frame >= requestFrame) reply52.push(hex)
  }
  return { adapter, join28, reply28, reply52 }
}

describe('[K8a] save items are loaded before the quest join (D2Game:0x6FC761A0)', () => {
  it('reproduces the real-DLL 0x28 / 0x52 quest reply for every k4 Act save', () => {
    for (const expected of REAL_DLL_QUEST_REPLY) {
      const { join28, reply28, reply52 } = requestQuestData(readSave(expected.save))
      expect(reply28, expected.save).toEqual([expected.s2c28])
      expect(reply52, expected.save).toEqual([expected.s2c52])
      // The join burst's own 0x28 (sent by 0x6FC55090 itself) already carries the same words.
      expect(join28, expected.save).toEqual([expected.s2c28])
    }
  })

  it('has the quest item in the inventory and keeps the A2Q1 completion bits the join would otherwise clear', () => {
    const { adapter } = requestQuestData(readSave('k4-act2-quest.d2s'))
    const pPlayer = adapter.handle.getPlayerPtr()
    // 'ass ' (Book of Skill), the code tested at 0x6FCE4217.
    expect(
      ITEMS_FindQuestItemByBaseCode_6FC2E660_113c(adapter.bridge.m, pPlayer, adapter.bridge.pGame, 0x20737361),
    ).not.toBe(0)
    const q = adapter.bridge.getPlayerQuestDataBytes(adapter.handle.clientId, 0)
    expect(q[9 * 2]! | (q[9 * 2 + 1]! << 8)).toBe(0x0021)
  })

  it('still clears A2Q1 word 9 at 0x6FCE4225..0x6FCE4247 when the save holds no Book of Skill', () => {
    // Word 9 of the Act 2 fixture (0x2021) on the item-free Act 4 fixture. The real DLL reports
    // word 9 = 0 for this save (headless oracle, map seed 12345, frame 6).
    const d2s = readSave('k4-act4-quest.d2s')
    new DataView(d2s.buffer, d2s.byteOffset, d2s.byteLength).setUint16(0x159 + 9 * 2, 0x2021, true)
    writeD2sChecksum(d2s)
    const { adapter, reply28 } = requestQuestData(d2s)
    expect(
      ITEMS_FindQuestItemByBaseCode_6FC2E660_113c(
        adapter.bridge.m,
        adapter.handle.getPlayerPtr(),
        adapter.bridge.pGame,
        0x20737361,
      ),
    ).toBe(0)
    expect(reply28).toEqual([
      s2c28({ 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 22: 0x0001, 23: 0x0001, 25: 0x8002 }),
    ])
  })
})

/**
 * Item-load packets (`S2C 0x21` / `0x22`) versus the quest join's `0x5E` / `0x28` / `0x29` in the
 * join burst. Real 1.13c D2GS captures put every `0x22` ahead of `0x5E`
 * (`kb/save/d2game-save-load-order-and-quest-join-113c.md` section 5).
 */
describe('[K8a] join-burst order: item-load packets precede the quest join packets', () => {
  const CAPTURES_DIR = resolve(REPO_ROOT, 'tests/fixtures/netproto')
  const CAPTURES_WITH_TOMES = [
    '02-d2gs-town-walk-chat.d2cap',
    '03-d2gs-items-npc-skills.d2cap',
    '04-d2gs-idle-60s.d2cap',
    '05-d2gs-vendor-open.d2cap',
    '06-d2gs-vendor-buy-sell.d2cap',
  ]
  const CAPTURE_WITHOUT_TOMES = '07-d2gs-vendor-repair.d2cap'

  /** Game-connection S2C opcodes from the start of the stream up to (excluding) the first `0x03 LoadAct`. */
  function joinBurstOpcodes(d2capText: string): string[] {
    const out: string[] = []
    for (const line of d2capText.split('\n')) {
      if (!line.startsWith('{')) continue
      const rec = JSON.parse(line) as { dir?: string; conn?: string; hex?: string }
      if (rec.dir !== 's2c' || typeof rec.hex !== 'string') continue
      if (rec.conn !== undefined && rec.conn !== 'game') continue
      const opcode = rec.hex.slice(0, 2).toLowerCase()
      if (opcode === '03') return out
      out.push(opcode)
    }
    throw new Error('no S2C 0x03 LoadAct in stream')
  }

  /** Asserts `5e 28 29` is contiguous and that every `0x21` / `0x22` of the burst comes before it. */
  function expectItemPacketsBeforeQuestJoin(burst: readonly string[], label: string): number {
    const i5e = burst.indexOf('5e')
    expect(i5e, label).toBeGreaterThan(0)
    expect(burst.slice(i5e, i5e + 3), label).toEqual(['5e', '28', '29'])
    expect(burst.indexOf('59'), label).toBeGreaterThanOrEqual(0)
    expect(burst.indexOf('59'), label).toBeLessThan(i5e)
    const after = burst.slice(i5e + 3)
    expect(after.filter((op) => op === '21' || op === '22'), label).toEqual([])
    return burst.slice(0, i5e).filter((op) => op === '21' || op === '22').length
  }

  it('holds in the real D2GS captures', () => {
    for (const name of CAPTURES_WITH_TOMES) {
      const burst = joinBurstOpcodes(readFileSync(resolve(CAPTURES_DIR, name), 'utf8'))
      expect(expectItemPacketsBeforeQuestJoin(burst, name), name).toBe(2)
      const i5e = burst.indexOf('5e')
      expect(burst.slice(i5e - 2, i5e), name).toEqual(['22', '22'])
    }
    const bare = joinBurstOpcodes(readFileSync(resolve(CAPTURES_DIR, CAPTURE_WITHOUT_TOMES), 'utf8'))
    expect(expectItemPacketsBeforeQuestJoin(bare, CAPTURE_WITHOUT_TOMES)).toBe(0)
  })

  it('holds in the kernel join burst, for 0x22-only saves and for a save whose equipment queues 0x21', () => {
    const cases: ReadonlyArray<{ readonly label: string; readonly d2s: Uint8Array; readonly op21: boolean }> = [
      { label: 'k4-act1-quest.d2s', d2s: readSave('k4-act1-quest.d2s'), op21: false },
      { label: 'sorceress-l40-elemental.d2s', d2s: readSave('sorceress-l40-elemental.d2s'), op21: false },
      {
        label: 'nec-curse recording save',
        d2s: new Uint8Array(
          Buffer.from(
            (
              JSON.parse(
                readFileSync(resolve(REPO_ROOT, 'tests/fixtures/oracle/play/recordings/nec-curse.d2play.json'), 'utf8'),
              ) as { d2sBase64: string }
            ).d2sBase64,
            'base64',
          ),
        ),
        op21: true,
      },
    ]
    for (const { label, d2s, op21 } of cases) {
      const adapter = new LocalKernelD2gsAdapter113c({ d2s, playRecorder: new PlayRecorder113c() })
      adapter.bridge.stepFrame()
      const burst = joinBurstOpcodes(exportPlayRecording113c(adapter, { name: 'join-burst' }).d2cap)
      const itemPackets = expectItemPacketsBeforeQuestJoin(burst, label)
      expect(itemPackets, label).toBeGreaterThan(0)
      const before = burst.slice(0, burst.indexOf('5e'))
      expect(before.includes('22'), label).toBe(true)
      expect(before.includes('21'), label).toBe(op21)
    }
  })
})
