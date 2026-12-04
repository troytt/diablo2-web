/**
 * @file tests/oracle/k5/quests-join-kernel.test.ts
 * `[K5 / #2031]` Phase 2B-1 quest-control join (`D2Game:0x6FC548A0` + `0x6FC55090` + `0x6FC54440`):
 * - Fresh `D2gsKernelBridge113c` worlds build `pGame->pQuestControl` and the client join sets
 *   `bInit = 1` through the real join routine.
 * - Whole-packet byte parity of the join's S2C `0x5E` / `0x28` / `0x29` against captured D2GS
 *   sessions (`tests/fixtures/netproto/*.d2cap`) for a fresh character and for a character with
 *   completed quests (restore path through `0x6FC54440` + node callbacks + `+0xF0` filters).
 * - Join packet order relative to `0x59 AssignPlayer` and `0x03 LoadAct`.
 * - Later-joiner `+0xD8` path, explicit assert/throw behavior and the static `.data` tables
 *   against the shipped DLLs.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { D2CommonAssertError } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C,
  QUESTS_MarkQuestInactive_6FC54440_113c,
  QUESTS_OnClientJoinGame_6FC55090_113c,
} from '../../../src/d2kern-113c/game/quests-join-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')

function capturedGameS2C(file: string): string[] {
  return readFileSync(resolve(REPO_ROOT, 'tests/fixtures/netproto', file), 'utf8')
    .split('\n')
    .slice(1)
    .filter((l) => l.length > 0)
    .map((l) => JSON.parse(l) as { conn: string; dir: string; hex: string })
    .filter((j) => j.conn === 'game' && j.dir === 's2c')
    .map((j) => j.hex)
}

function firstWithPrefix(hexes: readonly string[], prefix: string): string {
  const hit = hexes.find((h) => h.startsWith(prefix))
  if (hit === undefined) throw new Error(`no packet with prefix ${prefix}`)
  return hit
}

function joinFreshBridge(questRecord: Uint8Array): {
  bridge: D2gsKernelBridge113c
  s2c: string[]
  pPlayer: number
} {
  const bridge = new D2gsKernelBridge113c({
    areaId: 1,
    spawnX: 5560,
    spawnY: 5920,
    initialQuestData: questRecord,
  })
  const handle = bridge.registerHeadlessClient(1, { defaultCharName: 'QuestJoin', defaultCharClass: 1 })
  bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
  const s2c = bridge.drainUncompressedS2CPackets(1).map((p) => Buffer.from(p.bytes).toString('hex'))
  return { bridge, s2c, pPlayer: handle.getPlayerPtr() }
}

/** Reads `len` bytes at `va` from a PE image through its section table. */
function readPeVa(file: Uint8Array, imageBase: number, va: number, len: number): Uint8Array {
  const dv = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const pe = dv.getUint32(0x3c, true)
  const nSec = dv.getUint16(pe + 6, true)
  const optSize = dv.getUint16(pe + 20, true)
  for (let i = 0; i < nSec; i++) {
    const o = pe + 24 + optSize + i * 40
    const vSize = dv.getUint32(o + 8, true)
    const vAddr = imageBase + dv.getUint32(o + 12, true)
    const rawSize = dv.getUint32(o + 16, true)
    const rawOff = dv.getUint32(o + 20, true)
    if (va >= vAddr && va + len <= vAddr + Math.max(vSize, rawSize)) {
      return file.subarray(rawOff + (va - vAddr), rawOff + (va - vAddr) + len)
    }
  }
  throw new Error(`VA 0x${va.toString(16)} not in any section`)
}

const CAPTURES: ReadonlyArray<readonly [string, string]> = [
  ['01-bncs-mcp-lobby.d2cap', 'fresh character (no completed quests)'],
  ['11-d2gs-waypoint-teleport.d2cap', 'character with completed Act 1-3 quests (restore path)'],
]

describe('[K5 / #2031] Phase 2B-1 quest-control join (D2Game 0x6FC548A0 / 0x6FC55090 / 0x6FC54440)', () => {
  for (const [file, label] of CAPTURES) {
    it(`reproduces captured S2C 0x5E / 0x28 / 0x29 byte-for-byte for a ${label} (${file})`, () => {
      const captured = capturedGameS2C(file)
      const cap5e = firstWithPrefix(captured, '5e')
      const cap28 = firstWithPrefix(captured, '2806')
      const cap29 = firstWithPrefix(captured, '29')
      expect(cap5e.length / 2).toBe(38)
      expect(cap28.length / 2).toBe(103)
      expect(cap29.length / 2).toBe(97)
      // The captured 0x28 (type 6) carries the joining player's 96-byte quest record at +7.
      const questRecord = Uint8Array.from(Buffer.from(cap28.slice(14), 'hex'))
      expect(questRecord.byteLength).toBe(96)

      const { bridge, s2c } = joinFreshBridge(questRecord)
      expect(firstWithPrefix(s2c, '5e')).toBe(cap5e)
      expect(firstWithPrefix(s2c, '2806')).toBe(cap28)
      expect(firstWithPrefix(s2c, '29')).toBe(cap29)

      // Captured order: 0x59 AssignPlayer ... 0x5E, 0x28, 0x29 ... 0x03 LoadAct
      const idx = (prefix: string): number => s2c.findIndex((h) => h.startsWith(prefix))
      expect(idx('59')).toBeGreaterThanOrEqual(0)
      expect(idx('5e')).toBeGreaterThan(idx('59'))
      expect(idx('2806')).toBe(idx('5e') + 1)
      expect(idx('29')).toBe(idx('5e') + 2)
      expect(idx('03')).toBeGreaterThan(idx('29'))
      expect(s2c.filter((h) => h.startsWith('5e')).length).toBe(1)

      // pQuestControl: 37 regular + 4 intro nodes, bInit set by the join
      const pQuestCtrl = bridge.m.u32((bridge.pGame + 0x10f4) >>> 0) >>> 0
      expect(pQuestCtrl).not.toBe(0)
      expect(bridge.m.u32((pQuestCtrl + 0x08) >>> 0)).toBe(1)
      let nNodes = 0
      for (let q = bridge.m.u32(pQuestCtrl) >>> 0; q !== 0; q = bridge.m.u32((q + 0xf4) >>> 0) >>> 0) nNodes++
      expect(nNodes).toBe(41)
    })
  }

  it('later joiner (bInit already 1) takes the +0xD8 path and re-sends identical 0x5E / 0x28 / 0x29', () => {
    const captured = capturedGameS2C('11-d2gs-waypoint-teleport.d2cap')
    const questRecord = Uint8Array.from(Buffer.from(firstWithPrefix(captured, '2806').slice(14), 'hex'))
    const { bridge, s2c, pPlayer } = joinFreshBridge(questRecord)
    expect(pPlayer).not.toBe(0)
    QUESTS_OnClientJoinGame_6FC55090_113c(bridge.m, bridge.pGame, pPlayer, 0)
    bridge.stepFrame() // flushes pClient's queued packets to the uncompressed outbox
    const again = bridge
      .drainUncompressedS2CPackets(1)
      .map((p) => Buffer.from(p.bytes).toString('hex'))
      .filter((h) => h.startsWith('5e') || h.startsWith('28') || h.startsWith('29'))
    expect(again.map((h) => h.slice(0, 2))).toEqual(['5e', '28', '29'])
    expect(again[0]).toBe(firstWithPrefix(s2c, '5e'))
    expect(again[1]).toBe(firstWithPrefix(s2c, '2806'))
    expect(again[2]).toBe(firstWithPrefix(s2c, '29'))
  })

  it('asserts on a bad +0xD4 code pointer (Quests.cpp 0x640) and throws on unported callbacks / missing quests', () => {
    const { bridge, pPlayer } = joinFreshBridge(new Uint8Array(96))
    const m = bridge.m
    const pGame = bridge.pGame
    const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
    // Find a node that installs +0xD4 (cb 0x0D) and replay the first-joiner path.
    let pNode = m.u32(pQuestCtrl) >>> 0
    while (pNode !== 0 && m.u32((pNode + 0xd4) >>> 0) === 0) pNode = m.u32((pNode + 0xf4) >>> 0) >>> 0
    expect(pNode).not.toBe(0)
    const original = m.u32((pNode + 0xd4) >>> 0) >>> 0

    m.setU32((pQuestCtrl + 0x08) >>> 0, 0)
    m.setU32((pNode + 0xd4) >>> 0, 0x00401000) // outside D2Game.dll .text -> IsBadCodePtr
    let thrown: unknown = null
    try {
      QUESTS_OnClientJoinGame_6FC55090_113c(m, pGame, pPlayer, 0)
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(D2CommonAssertError)
    expect((thrown as D2CommonAssertError).file).toBe('Quests.cpp')
    expect((thrown as D2CommonAssertError).line).toBe(0x640)

    m.setU32((pQuestCtrl + 0x08) >>> 0, 0)
    m.setU32((pNode + 0xd4) >>> 0, 0x6fc21000) // inside .text but not a ported node callback
    expect(() => QUESTS_OnClientJoinGame_6FC55090_113c(m, pGame, pPlayer, 0)).toThrow(
      /unported quest node callback 0x6fc21000/,
    )
    m.setU32((pNode + 0xd4) >>> 0, original)

    let markErr: unknown = null
    try {
      QUESTS_MarkQuestInactive_6FC54440_113c(m, pGame, 999)
    } catch (e) {
      markErr = e
    }
    expect(markErr).toBeInstanceOf(D2CommonAssertError)
    expect((markErr as D2CommonAssertError).line).toBe(0x5f3)
  })

  it('embedded .data tables equal the shipped D2Game.dll (quest descriptors) and D2Common.dll (WeapClass)', () => {
    const d2game = new Uint8Array(readFileSync(resolve(REPO_ROOT, 'samples/d2/D2Game.dll')))
    const d2common = new Uint8Array(readFileSync(resolve(REPO_ROOT, 'samples/d2/D2Common.dll')))
    const { bridge } = joinFreshBridge(new Uint8Array(96))
    const m = bridge.m
    const questLen = 0x6fd2df90 - D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C
    const dllQuest = readPeVa(d2game, 0x6fc20000, D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C, questLen)
    for (let i = 0; i < questLen; i++) {
      expect(m.u8((D2GAME_QUEST_DESCRIPTOR_DATA_VA_113C + i) >>> 0), `D2Game .data +${i}`).toBe(dllQuest[i])
    }
    const dllWeap = readPeVa(d2common, 0x6fd50000, 0x6fdef020, 0x48)
    for (let i = 0; i < 0x48; i++) {
      expect(m.u8((0x6fdef020 + i) >>> 0), `D2Common .data 0x6FDEF020+${i}`).toBe(dllWeap[i])
    }
  })

  it('executes full 5-Act recursive +0xF0 quest sequence chains on join with exact D2Game.dll node states', () => {
    const makeCompletedRecord = (stateIds: readonly number[]): Uint8Array => {
      const rec = new Uint8Array(96)
      for (const nState of stateIds) {
        rec[nState * 2] = (rec[nState * 2]! | 0x01) & 0xff
      }
      return rec
    }
    const findNode = (bridge: D2gsKernelBridge113c, questId: number): number => {
      const pQuestCtrl = bridge.m.u32((bridge.pGame + 0x10f4) >>> 0) >>> 0
      let pNode = bridge.m.u32(pQuestCtrl) >>> 0
      while (pNode !== 0) {
        if ((bridge.m.u32(pNode) | 0) === questId) return pNode
        pNode = bridge.m.u32((pNode + 0xf4) >>> 0) >>> 0
      }
      return 0
    }
    const joinTraced = (stateIds: readonly number[]): {
      bridge: D2gsKernelBridge113c
      vaHits: Set<string>
    } => {
      beginVaTrace113c()
      let vaHits: Set<string>
      let bridge: D2gsKernelBridge113c
      try {
        ;({ bridge } = joinFreshBridge(makeCompletedRecord(stateIds)))
      } finally {
        vaHits = endVaTrace113c()
      }
      return { bridge: bridge!, vaHits }
    }

    // Act 1: Q1..Q5 completed -> Q1(0x6FC806E0)->Q2(0x6FC84E10)->Q4(0x6FC846D0)->Q3(0x6FC84AA0)->Q6(0x6FC85410)
    // Q6 leaves bLastState === 0 and appends 20-tick 0x6FC83D20 timer at pQuestCtrl+0x10
    {
      const { bridge, vaHits } = joinTraced([1, 2, 3, 4, 5])
      const pQ6 = findNode(bridge, 6)
      expect(pQ6).not.toBe(0)
      expect(bridge.m.u8((pQ6 + 0x09) >>> 0)).toBe(1)
      expect(bridge.m.u8((pQ6 + 0x0c) >>> 0)).toBe(0)
      const pQuestCtrl = bridge.m.u32((bridge.pGame + 0x10f4) >>> 0) >>> 0
      const pTimerNode = bridge.m.u32((pQuestCtrl + 0x10) >>> 0) >>> 0
      expect(pTimerNode).not.toBe(0)
      expect(bridge.m.u32(pTimerNode) >>> 0).toBe(0x6fc83d20)
      expect(bridge.m.u32((pTimerNode + 0x04) >>> 0) >>> 0).toBe(pQ6)
      expect(bridge.m.u32((pTimerNode + 0x0c) >>> 0) >>> 0).toBe(0x14)
      for (const va of [
        'D2Game:0x6FC806E0',
        'D2Game:0x6FC84E10',
        'D2Game:0x6FC846D0',
        'D2Game:0x6FC84AA0',
        'D2Game:0x6FC85410',
      ]) {
        expect(vaHits.has(va), `Act 1 chain must execute ${va}`).toBe(true)
      }
    }

    // Act 2 (a): Q8 (state 9) completed -> Q8(0x6FCE24A0)->Q13(0x6FCE6390, bLastState=1)->Q10(0x6FCE21E0)
    {
      const { bridge, vaHits } = joinTraced([9])
      const pQ13 = findNode(bridge, 13)
      expect(pQ13).not.toBe(0)
      expect(bridge.m.u8((pQ13 + 0x0c) >>> 0)).toBe(1)
      for (const va of ['D2Game:0x6FCE24A0', 'D2Game:0x6FCE6390', 'D2Game:0x6FCE21E0']) {
        expect(vaHits.has(va), `Act 2 (a) chain must execute ${va}`).toBe(true)
      }
    }

    // Act 2 (b): Q8 (state 9) + Q10 (state 11) completed -> Q13(bLastState=1)->Q10->Q11(0x6FCE69D0, bLastState=1)->0x6FCE1FF0
    {
      const { bridge, vaHits } = joinTraced([9, 11])
      const pQ13 = findNode(bridge, 13)
      const pQ11 = findNode(bridge, 11)
      expect(bridge.m.u8((pQ13 + 0x0c) >>> 0)).toBe(1)
      expect(bridge.m.u8((pQ11 + 0x0c) >>> 0)).toBe(1)
      for (const va of [
        'D2Game:0x6FCE24A0',
        'D2Game:0x6FCE6390',
        'D2Game:0x6FCE21E0',
        'D2Game:0x6FCE69D0',
        'D2Game:0x6FCE1FF0',
      ]) {
        expect(vaHits.has(va), `Act 2 (b) chain must execute ${va}`).toBe(true)
      }
    }

    // Act 3: states 17..21 completed -> Q18(0x6FD02B70)->...->Q20(0x6FD07050): +0x0C = 1, +0xA8 = 0x6FD06910
    {
      const { bridge, vaHits } = joinTraced([17, 18, 19, 20, 21])
      const pQ20 = findNode(bridge, 20)
      expect(pQ20).not.toBe(0)
      expect(bridge.m.u8((pQ20 + 0x0c) >>> 0)).toBe(1)
      expect(bridge.m.u32((pQ20 + 0xa8) >>> 0) >>> 0).toBe(0x6fd06910)
      for (const va of [
        'D2Game:0x6FD02B70',
        'D2Game:0x6FD02E80',
        'D2Game:0x6FD02F00',
        'D2Game:0x6FD02A40',
        'D2Game:0x6FD07050',
      ]) {
        expect(vaHits.has(va), `Act 3 chain must execute ${va}`).toBe(true)
      }
    }

    // Act 4: states 25 (Q22) & 27 (Q24) completed -> Q22(0x6FCD8A70)->Q24(0x6FCDA270)->Q23(0x6FCDA4F0): +0x0C = 1
    {
      const { bridge, vaHits } = joinTraced([25, 27])
      const pQ23 = findNode(bridge, 23)
      expect(pQ23).not.toBe(0)
      expect(bridge.m.u8((pQ23 + 0x0c) >>> 0)).toBe(1)
      for (const va of ['D2Game:0x6FCD8A70', 'D2Game:0x6FCDA270', 'D2Game:0x6FCDA4F0']) {
        expect(vaHits.has(va), `Act 4 chain must execute ${va}`).toBe(true)
      }
    }

    // Act 5: states 35..39 (Q31..Q35) completed -> Q31..Q35->Q36(0x6FC79930): +0x0C=2, +0x0B=1, +0x14=0, pExt+0x90=1
    {
      const { bridge, vaHits } = joinTraced([35, 36, 37, 38, 39])
      const pQ36 = findNode(bridge, 36)
      expect(pQ36).not.toBe(0)
      const pExt = bridge.m.u32((pQ36 + 0x18) >>> 0) >>> 0
      expect(pExt).not.toBe(0)
      expect(bridge.m.u8((pQ36 + 0x0c) >>> 0)).toBe(2)
      expect(bridge.m.u8((pQ36 + 0x0b) >>> 0)).toBe(1)
      expect(bridge.m.u8((pQ36 + 0x14) >>> 0)).toBe(0)
      expect(bridge.m.u8((pExt + 0x90) >>> 0)).toBe(1)
      for (const va of [
        'D2Game:0x6FC76D10',
        'D2Game:0x6FC76BD0',
        'D2Game:0x6FC76B10',
        'D2Game:0x6FC7AFB0',
        'D2Game:0x6FC767A0',
        'D2Game:0x6FC79930',
      ]) {
        expect(vaHits.has(va), `Act 5 chain must execute ${va}`).toBe(true)
      }
    }
  })

  it('throws explicitly when a chained +0xF0 quest node carries an unknown non-zero VA', () => {
    const rec = new Uint8Array(96)
    rec[1 * 2] = 0x01 // complete Q1 so Q1 chains to Q2
    const { bridge, pPlayer } = joinFreshBridge(rec)
    const m = bridge.m
    const pQuestCtrl = m.u32((bridge.pGame + 0x10f4) >>> 0) >>> 0
    let pQ2 = m.u32(pQuestCtrl) >>> 0
    while (pQ2 !== 0 && (m.u32(pQ2) | 0) !== 2) pQ2 = m.u32((pQ2 + 0xf4) >>> 0) >>> 0
    expect(pQ2).not.toBe(0)
    m.setU32((pQ2 + 0xf0) >>> 0, 0x6fc21000)
    m.setU32((pQuestCtrl + 0x08) >>> 0, 0)
    expect(() => QUESTS_OnClientJoinGame_6FC55090_113c(m, bridge.pGame, pPlayer, 0)).toThrow(
      /unported \+0xF0 quest filter 0x6fc21000/,
    )
  })
})
