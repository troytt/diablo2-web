/**
 * `#2088` (`[K8a]`) `.d2s` load-time normalisation of quest words and waypoints
 * (`kb/save/d2s-load-time-normalisation-113c.md`).
 *
 * - `QUESTRECORD_CopyBufferToRecord113c` = `D2Common:0x6FD7D140` (ordinal `10795`), called by the
 *   `Woo!` loaders `D2Game:0x6FD0B560` / `0x6FC730D0` with `wSize = 0x60`, `bResetSessionBits = 1`.
 * - `WAYPOINT_LoadWaypointData113c` = `D2Common:0x6FDB7D60` (ordinal `10979`), called by the `WS`
 *   loaders `D2Game:0x6FD0B4E0` / `0x6FC73040`.
 * - The kernel bridge applies both to every difficulty when a save is loaded.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { D2CommonAssertError } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  QUESTRECORD_AllocRecord113c,
  QUESTRECORD_CopyBufferToRecord113c,
  QUESTRECORD_LOAD_NORMALIZED_WORD_COUNT_113C,
} from '../../../src/d2kern-113c/common/quest-record.ts'
import {
  GW_WAYPOINT_TABLE_BASE_VA_113C,
  WAYPOINT_LoadWaypointData113c,
} from '../../../src/d2kern-113c/common/waypoint.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { writeD2sChecksum } from '../../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/index.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')

const WOO_OFF = 0x14f
const WOO_WORDS_OFF = WOO_OFF + 0x0a
const WS_OFF = 0x279
const WS_SLOTS_OFF = WS_OFF + 0x08

/**
 * Non-zero Normal quest words of `S2C 0x28` at frame 6 emitted by the real 1.13c `D2Game.dll`
 * (headless oracle, map seed `12345`, `C2S 0x40` on frame 5) for each fixture save.
 */
const REAL_DLL_F6_QUEST_WORDS: ReadonlyArray<{
  readonly save: string
  readonly words: Readonly<Record<number, number>>
}> = [
  { save: 'k4-act1-quest.d2s', words: { 1: 0x8002 } },
  { save: 'k4-act2-quest.d2s', words: { 6: 0x0001, 7: 0x0001, 9: 0x0021 } },
  { save: 'k4-act3-quest.d2s', words: { 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 20: 0x0004 } },
  {
    save: 'k4-act4-quest.d2s',
    words: { 6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 22: 0x0001, 23: 0x0001, 25: 0x8002 },
  },
  {
    save: 'k4-act5-quest.d2s',
    words: {
      6: 0x0001, 7: 0x0001, 14: 0x0001, 15: 0x0001, 22: 0x0001, 23: 0x0001, 26: 0x0001, 28: 0x0001,
      37: 0x8202,
    },
  },
]

function readSave(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES_DIR, name)))
}

function wordsToBytes(words: readonly number[]): Uint8Array {
  const out = new Uint8Array(0x60)
  for (let w = 0; w < 48; w++) {
    out[w * 2] = (words[w] ?? 0) & 0xff
    out[w * 2 + 1] = ((words[w] ?? 0) >>> 8) & 0xff
  }
  return out
}

function bytesToWords(bytes: Uint8Array): number[] {
  const out: number[] = []
  for (let w = 0; w < 48; w++) out.push(bytes[w * 2]! | (bytes[w * 2 + 1]! << 8))
  return out
}

function sparseWords(words: readonly number[]): Record<number, number> {
  const out: Record<number, number> = {}
  for (let w = 0; w < words.length; w++) if (words[w] !== 0) out[w] = words[w]!
  return out
}

/** Runs `0x6FD7D140` on a fresh record with a separate source buffer; returns record and source after the call. */
function loadQuestWords(
  words: readonly number[],
  bResetSessionBits: number,
): { readonly record: number[]; readonly source: number[] } {
  const m = new SparseMemory113c()
  const pRec = QUESTRECORD_AllocRecord113c(m, 0)
  const pSrc = m.alloc(0x60)
  const srcBytes = wordsToBytes(words)
  for (let i = 0; i < 0x60; i++) m.setU8(pSrc + i, srcBytes[i]!)
  QUESTRECORD_CopyBufferToRecord113c(m, pRec, pSrc, 0x60, bResetSessionBits)
  return {
    record: bytesToWords(m.readBytes(m.u32(pRec), 0x60)),
    source: bytesToWords(m.readBytes(pSrc, 0x60)),
  }
}

function waypointMemory(): SparseMemory113c {
  const m = new SparseMemory113c()
  // `D2Common.dll` `.data` `0x6FDE9C58`: waypoint table entry 0 = `01 00 01 00`.
  m.setU16(GW_WAYPOINT_TABLE_BASE_VA_113C, 1)
  m.setU16(GW_WAYPOINT_TABLE_BASE_VA_113C + 2, 1)
  return m
}

function loadWaypointSlot(slotHex: string): { readonly dst: string; readonly src: string } {
  const m = waypointMemory()
  const pSrc = m.alloc(0x10)
  const pDst = m.alloc(0x10)
  const bytes = Buffer.from(slotHex, 'hex')
  expect(bytes.length).toBe(0x10)
  for (let i = 0; i < 0x10; i++) {
    m.setU8(pSrc + i, bytes[i]!)
    m.setU8(pDst + i, 0xee)
  }
  WAYPOINT_LoadWaypointData113c(m, pDst, pSrc)
  return {
    dst: Buffer.from(m.readBytes(pDst, 0x10)).toString('hex'),
    src: Buffer.from(m.readBytes(pSrc, 0x10)).toString('hex'),
  }
}

describe('[K8a] D2Common:0x6FD7D140 quest-word load normalisation', () => {
  it('turns the raw Normal words of every k4 Act save into the words the real DLL reports', () => {
    for (const { save, words } of REAL_DLL_F6_QUEST_WORDS) {
      const d2s = readSave(save)
      const raw = bytesToWords(d2s.subarray(WOO_WORDS_OFF, WOO_WORDS_OFF + 0x60))
      expect(sparseWords(loadQuestWords(raw, 1).record), save).toEqual(words)
    }
  })

  it('rewrites only bits 13, 14 and 15 of words 0..41, for every combination of bits 1, 13, 14, 15', () => {
    expect(QUESTRECORD_LOAD_NORMALIZED_WORD_COUNT_113C).toBe(42)
    // Bits 0 and 2..12 set or clear as background; they must never change.
    for (const background of [0x0000, 0x1ffd]) {
      for (let combo = 0; combo < 16; combo++) {
        const bit1 = (combo & 1) !== 0
        const bit13 = (combo & 2) !== 0
        const bit14 = (combo & 4) !== 0
        const bit15 = (combo & 8) !== 0
        const word =
          background | (bit1 ? 0x0002 : 0) | (bit13 ? 0x2000 : 0) | (bit14 ? 0x4000 : 0) | (bit15 ? 0x8000 : 0)
        const normalised = background | (bit1 ? 0x0002 : 0) | (bit1 || bit15 ? 0x8000 : 0)
        for (let q = 0; q < 48; q++) {
          const words = new Array<number>(48).fill(0)
          words[q] = word
          const expected = new Array<number>(48).fill(0)
          expected[q] = q < 42 ? normalised : word
          const { record, source } = loadQuestWords(words, 1)
          expect(record, `word ${q} = 0x${word.toString(16)}`).toEqual(expected)
          expect(source, `source of word ${q}`).toEqual(words)
        }
      }
    }
  })

  it('leaves zero words, already-normalised words and words 42..47 untouched', () => {
    expect(loadQuestWords(new Array<number>(48).fill(0), 1).record).toEqual(new Array<number>(48).fill(0))

    const fixedPoint = Array.from({ length: 48 }, (_, q) => (q % 2 === 0 ? 0x9ffd : 0x8003 + q))
    expect(loadQuestWords(fixedPoint, 1).record).toEqual(fixedPoint)

    const all = new Array<number>(48).fill(0xffff)
    const once = loadQuestWords(all, 1).record
    expect(once.slice(0, 42)).toEqual(new Array<number>(42).fill(0x9fff))
    expect(once.slice(42)).toEqual(new Array<number>(6).fill(0xffff))
    expect(loadQuestWords(once, 1).record).toEqual(once)
  })

  it('copies verbatim when bResetSessionBits is 0', () => {
    const words = Array.from({ length: 48 }, (_, q) => (0x6002 + q * 0x0111) & 0xffff)
    expect(loadQuestWords(words, 0).record).toEqual(words)
  })

  it('normalises in place when the source is the record buffer itself', () => {
    const m = new SparseMemory113c()
    const pRec = QUESTRECORD_AllocRecord113c(m, 0)
    const pBuf = m.u32(pRec)
    m.setU16(pBuf + 6 * 2, 0x2001)
    m.setU16(pBuf + 25 * 2, 0x0002)
    m.setU16(pBuf + 45 * 2, 0x6002)
    QUESTRECORD_CopyBufferToRecord113c(m, pRec, pBuf, 0x60, 1)
    expect(sparseWords(bytesToWords(m.readBytes(pBuf, 0x60)))).toEqual({ 6: 0x0001, 25: 0x8002, 45: 0x6002 })
  })

  it('asserts QuestRecord.cpp line 0x6E before writing when wSize is not 0x60', () => {
    const m = new SparseMemory113c()
    const pRec = QUESTRECORD_AllocRecord113c(m, 0)
    const pSrc = m.alloc(0x60)
    for (let i = 0; i < 0x60; i++) m.setU8(pSrc + i, 0xff)
    for (const wSize of [0, 0x5f, 0x61, 0x12a]) {
      let thrown: unknown
      try {
        QUESTRECORD_CopyBufferToRecord113c(m, pRec, pSrc, wSize, 1)
      } catch (err) {
        thrown = err
      }
      expect(thrown, `wSize 0x${wSize.toString(16)}`).toBeInstanceOf(D2CommonAssertError)
      expect((thrown as D2CommonAssertError).line).toBe(0x6e)
    }
    expect(m.readBytes(m.u32(pRec), 0x60)).toEqual(new Uint8Array(0x60))
    // Only the low word of the argument is compared (`cmp WORD PTR [esp+0xc], 0x60`).
    QUESTRECORD_CopyBufferToRecord113c(m, pRec, pSrc, 0x10060, 0)
    expect(m.readBytes(m.u32(pRec), 0x60)).toEqual(new Uint8Array(0x60).fill(0xff))
  })
})

describe('[K8a] D2Common:0x6FDB7D60 waypoint load normalisation', () => {
  it('is a no-op for a 0x0102 slot that already has the Act 1 town waypoint', () => {
    const slot = '0201ff7f030000000000000000000000'
    expect(loadWaypointSlot(slot)).toEqual({ dst: slot, src: slot })
    const townOnly = '02010100000000000000000000000000'
    expect(loadWaypointSlot(townOnly)).toEqual({ dst: townOnly, src: townOnly })
  })

  it('ORs the Act 1 town waypoint into a 0x0102 slot and keeps every other bit', () => {
    expect(loadWaypointSlot('0201fe7f0300000000000000000000aa')).toEqual({
      dst: '0201ff7f0300000000000000000000aa',
      src: '0201fe7f0300000000000000000000aa',
    })
    expect(loadWaypointSlot('02010000000000000000000000000000').dst).toBe('02010100000000000000000000000000')
  })

  it('drops every saved bit and the header for 0x0000 and 0x0101 slots, then sets the Act 1 town waypoint', () => {
    const cleared = '00000100000000000000000000000000'
    for (const slot of [
      '0000fe7f0300000000000000000000aa',
      '0101fe7f0300000000000000000000aa',
      '0101ffffffffffffffffffffffffffff',
      '00000000000000000000000000000000',
      '01010100000000000000000000000000',
    ]) {
      expect(loadWaypointSlot(slot), slot).toEqual({ dst: cleared, src: slot })
    }
  })

  it('asserts Waypoint.cpp line 0x113 for any other header', () => {
    for (const slot of [
      '03010100000000000000000000000000',
      '02020100000000000000000000000000',
      'ffff0100000000000000000000000000',
    ]) {
      let thrown: unknown
      try {
        loadWaypointSlot(slot)
      } catch (err) {
        thrown = err
      }
      expect(thrown, slot).toBeInstanceOf(D2CommonAssertError)
      expect((thrown as D2CommonAssertError).line).toBe(0x113)
    }
  })
})

describe('[K8a] kernel bridge save load applies both routines to all three difficulties', () => {
  function bridgeQuestWords(adapter: LocalKernelD2gsAdapter113c, difficulty: 0 | 1 | 2): number[] {
    return bytesToWords(adapter.bridge.getPlayerQuestDataBytes(adapter.handle.clientId, difficulty))
  }

  function bridgeWaypointMemoryHex(adapter: LocalKernelD2gsAdapter113c, difficulty: 0 | 1 | 2): string {
    const pWp = adapter.bridge.getPlayerWaypointDataPtr(adapter.handle.clientId, difficulty)
    expect(pWp).not.toBe(0)
    return Buffer.from(adapter.bridge.m.readBytes(pWp, 0x10)).toString('hex')
  }

  it('holds the real-DLL Normal quest words after joining with the item-free k4 saves', () => {
    for (const { save, words } of REAL_DLL_F6_QUEST_WORDS) {
      // The Act 2 / Act 3 saves carry a quest item that their quest-join callbacks act on; they are
      // covered by `save-load-quest-join-order-113c.test.ts`.
      if (save === 'k4-act2-quest.d2s' || save === 'k4-act3-quest.d2s') continue
      const adapter = new LocalKernelD2gsAdapter113c({ d2s: readSave(save) })
      expect(sparseWords(bridgeQuestWords(adapter, 0)), save).toEqual(words)
    }
  })

  it('normalises inactive-difficulty quest words and waypoint slots too', () => {
    const d2s = readSave('k4-act1-quest.d2s')
    const dv = new DataView(d2s.buffer, d2s.byteOffset, d2s.byteLength)

    // Nightmare / Hell quest words (inactive difficulties: untouched by the Normal quest join).
    const raw: Record<number, number> = { 0: 0x2001, 3: 0x4000, 12: 0x6002, 20: 0x0004, 41: 0x2002, 42: 0x6002, 47: 0x2001 }
    const loaded: Record<number, number> = { 0: 0x0001, 12: 0x8002, 20: 0x0004, 41: 0x8002, 42: 0x6002, 47: 0x2001 }
    for (const d of [1, 2]) {
      for (const [w, v] of Object.entries(raw)) dv.setUint16(WOO_WORDS_OFF + d * 0x60 + Number(w) * 2, v, true)
    }
    // Nightmare slot: current header without the Act 1 town bit. Hell slot: legacy header with bits.
    d2s.set(Buffer.from('0201fe7f030000000000000000000000', 'hex'), WS_SLOTS_OFF + 0x18)
    d2s.set(Buffer.from('0101fe7f030000000000000000000000', 'hex'), WS_SLOTS_OFF + 0x30)
    writeD2sChecksum(d2s)

    const adapter = new LocalKernelD2gsAdapter113c({ d2s })
    expect(sparseWords(bridgeQuestWords(adapter, 0))).toEqual({ 1: 0x8002 })
    expect(sparseWords(bridgeQuestWords(adapter, 1))).toEqual(loaded)
    expect(sparseWords(bridgeQuestWords(adapter, 2))).toEqual(loaded)

    expect(bridgeWaypointMemoryHex(adapter, 0)).toBe('02010100000000000000000000000000')
    expect(bridgeWaypointMemoryHex(adapter, 1)).toBe('0201ff7f030000000000000000000000')
    expect(bridgeWaypointMemoryHex(adapter, 2)).toBe('00000100000000000000000000000000')
  })
})
