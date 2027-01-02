/**
 * `#2067` quest milestone evidence rules of `tools/oracle/report-parity-metrics.ts`.
 *
 * A milestone is credited only by evidence of the real event in a real-DLL trace:
 * - an item milestone needs the item to enter the world in the trace (never an item the
 *   prerequisite save seeded, never a mere cursor pickup);
 * - a "use" milestone needs an accepted `C2S 0x20` on that item plus its consumption;
 * - an encounter milestone needs the kill / object-mode change / quest-word bit, never a
 *   level visit or a monster sighting alone;
 * - a quest-word mask with no source is never used for credit.
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { decodeD2gsItemPacket, getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import {
  REQUIRED_QUEST_MILESTONE_IDS_BY_SCOPE,
  UNSOURCED_QUEST_MILESTONE_IDS,
  validateActCatalog,
  type ActCatalogCell,
} from '../../../tools/oracle/act-catalog-schema.ts'
import {
  ALL_ACT_SCOPES,
  extractActCatalogData,
} from '../../../tools/oracle/extract-act-catalog-data.ts'
import {
  QUEST_CHAIN_DEFINITIONS,
  QUEST_MILESTONE_MASK_SOURCES,
  evaluateMilestoneOnTrace,
  extractTraceEvidence,
  type TraceInitialState,
} from '../../../tools/oracle/report-parity-metrics.ts'
import {
  assertCellsUseOnlySourcedMilestoneMasks,
  inspectDllTraceCoverage,
} from '../../../tools/oracle/run-bot-parity-batch.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')

// ---------------------------------------------------------------------------
// Synthetic trace builders
// ---------------------------------------------------------------------------

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(text: string): Uint8Array {
  const out = new Uint8Array(text.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16)
  return out
}

function u16(buf: Uint8Array, off: number, v: number): void {
  buf[off] = v & 0xff
  buf[off + 1] = (v >>> 8) & 0xff
}

function u32(buf: Uint8Array, off: number, v: number): void {
  u16(buf, off, v & 0xffff)
  u16(buf, off + 2, (v >>> 16) & 0xffff)
}

/**
 * Real `S2C 0x9C` / `0x9D` packets of the Scroll of Inifuss (`bks`, item unit 32) taken from the
 * committed real-DLL trace `g3-a1q3-search-for-cain`: dropped on the ground (action 0x00), put
 * into the inventory (0x04) and removed from it (0x05).
 */
const REAL_BKS_PACKETS = {
  ground: '9c001610200000001020a000650c8d67c5426c6d0e04',
  container: '9c041410200000001000a00065001022b6360702',
  removed: '9d0519102000000000010000003000a00065001022b6360702',
} as const

type ItemPacketKind = keyof typeof REAL_BKS_PACKETS
const ITEM_ACTION_BY_KIND: Readonly<Record<ItemPacketKind, number>> = {
  ground: 0x00,
  container: 0x04,
  removed: 0x05,
}

function bitsOf(bytes: Uint8Array): number[] {
  const bits: number[] = []
  for (const b of bytes) for (let i = 0; i < 8; i++) bits.push((b >> i) & 1)
  return bits
}

/** Re-target a real `bks` item packet to another item code and item unit id. */
function itemPacket(kind: ItemPacketKind, code: string, itemUnitId: number): string {
  const src = fromHex(REAL_BKS_PACKETS[kind])
  const bits = bitsOf(src)
  const from = bitsOf(new TextEncoder().encode('bks '))
  const to = bitsOf(new TextEncoder().encode(`${code} `))
  let at = -1
  for (let o = 0; o + from.length <= bits.length && at < 0; o++) {
    if (from.every((bit, k) => bits[o + k] === bit)) at = o
  }
  if (at < 0) throw new Error('item code not found in template packet')
  for (let k = 0; k < to.length; k++) bits[at + k] = to[k]!
  const out = new Uint8Array(src.length)
  for (let i = 0; i < bits.length; i++) out[i >> 3]! |= bits[i]! << (i & 7)
  u32(out, 4, itemUnitId)
  return hex(out)
}

function s2c28(words: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(103)
  buf[0] = 0x28
  buf[1] = 0x06
  for (const [k, v] of Object.entries(words)) u16(buf, 7 + Number(k) * 2, v)
  return hex(buf)
}

function s2c52(statusByWord: Readonly<Record<number, number>>): string {
  const buf = new Uint8Array(42)
  buf[0] = 0x52
  for (const [k, v] of Object.entries(statusByWord)) buf[1 + Number(k)] = v & 0xff
  return hex(buf)
}

function s2c5d(questId: number, status: number): string {
  return hex(new Uint8Array([0x5d, questId, 0, status, 0, 0]))
}

function s2cStat(statId: number, value: number): string {
  return hex(new Uint8Array([0x1d, statId, value]))
}

function s2cObjectAssign(unitId: number, classId: number, mode: number): string {
  const buf = new Uint8Array(14)
  buf[0] = 0x51
  buf[1] = 2
  u32(buf, 2, unitId)
  u16(buf, 6, classId)
  buf[12] = mode
  return hex(buf)
}

function s2cObjectState(unitId: number, mode: number): string {
  const buf = new Uint8Array(12)
  buf[0] = 0x0e
  buf[1] = 2
  u32(buf, 2, unitId)
  buf[7] = mode
  return hex(buf)
}

function c2sUseItem(itemUnitId: number): string {
  const buf = new Uint8Array(13)
  buf[0] = 0x20
  u32(buf, 1, itemUnitId)
  return hex(buf)
}

function c2sPickToCursor(itemUnitId: number): string {
  const buf = new Uint8Array(5)
  buf[0] = 0x19
  u32(buf, 1, itemUnitId)
  return hex(buf)
}

function c2sQuestScroll(scrollId: number): string {
  const buf = new Uint8Array(9)
  buf[0] = 0x31
  u32(buf, 1, 0xffffffff)
  u32(buf, 5, scrollId)
  return hex(buf)
}

function c2sTransmute(): string {
  const buf = new Uint8Array(7)
  buf[0] = 0x4f
  u16(buf, 1, 0x18)
  return hex(buf)
}

const MODE_ALIVE = 1
const MODE_DEAD = 12

interface Frame {
  readonly frame: number
  readonly area?: number
  /** `[unitId, classId, mode]` monster rows. */
  readonly monsters?: readonly (readonly [number, number, number])[]
  readonly s2c?: readonly string[]
  /** `[rc, c2sHex]` inputs. */
  readonly inputs?: readonly (readonly [number, string])[]
}

function ndjson(frames: readonly Frame[]): string {
  const lines = [JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', s2c: true })]
  for (const fr of frames) {
    const row: Record<string, unknown> = {
      frame: fr.frame,
      t0: fr.area !== undefined ? [[1, 1, 5, 5000, 4500, 111, 222, fr.area]] : [],
      t1: (fr.monsters ?? []).map(([id, cls, mode]) => [id, cls, mode, 5010, 4510, 3, 4]),
      s2c: fr.s2c ?? [],
    }
    if (fr.inputs !== undefined) row.in = fr.inputs
    lines.push(JSON.stringify(row))
  }
  return `${lines.join('\n')}\n`
}

function words(overrides: Readonly<Record<number, number>> = {}): number[] {
  const w = new Array<number>(48).fill(0)
  for (const [k, v] of Object.entries(overrides)) w[Number(k)] = v
  return w
}

const MILESTONES = new Map(
  QUEST_CHAIN_DEFINITIONS.flatMap((c) => c.milestones.map((m) => [m.milestoneId, m] as const)),
)

function evaluate(
  milestoneId: string,
  frames: readonly Frame[],
  initial: TraceInitialState = { initialQuestWords: words(), initialItemCodes: [] },
): string | null {
  const ms = MILESTONES.get(milestoneId)
  if (ms === undefined) throw new Error(`unknown milestone ${milestoneId}`)
  return evaluateMilestoneOnTrace(extractTraceEvidence(ndjson(frames), 'synthetic', initial), ms)
}

// ---------------------------------------------------------------------------

describe('[#2067] synthetic item packets decode as intended', () => {
  it('re-targets the real bks packets to every tracked quest item code, id and action', () => {
    const tables = getDefault113cItemDataTables()
    for (const code of ['ass', 'box', 'msf', 'vip', 'hst', 'qey', 'qf1', 'qf2', 'g34', 'ice', 'leg', 'tbk']) {
      for (const kind of ['ground', 'container', 'removed'] as const) {
        const item = decodeD2gsItemPacket(fromHex(itemPacket(kind, code, 777)), tables)
        expect(item.code.trim()).toBe(code)
        expect(item.id).toBe(777)
        expect(item.action).toBe(ITEM_ACTION_BY_KIND[kind])
      }
    }
  })
})

describe('[#2067] M1: item evidence needs the real acquisition or use', () => {
  it('credits a world acquisition only for a ground-origin item picked up in the SPEC level', () => {
    const realAcquisition: Frame[] = [
      { frame: 3, area: 60 },
      { frame: 10, area: 60, s2c: [itemPacket('ground', 'box', 50)] },
      { frame: 20, area: 60, s2c: [itemPacket('container', 'box', 50)] },
    ]
    expect(evaluate('a2q2-acquire-cube', realAcquisition)).toBe('item-evidence')

    // Same packets in the wrong level: the cube comes from Obj 354 in L60.
    expect(
      evaluate(
        'a2q2-acquire-cube',
        realAcquisition.map((f) => ({ ...f, area: 40 })),
      ),
    ).toBeNull()

    // Dropped but never picked up.
    expect(evaluate('a2q2-acquire-cube', realAcquisition.slice(0, 2))).toBeNull()
  })

  it('never credits an item the prerequisite save seeded, however it is moved around', () => {
    // Pre-seeded cube / relics moved to the cursor and back into a container (what a transmute
    // cell does with `C2S 0x19` -> `0x2A`): removal first, then put-in-container.
    const movedAround = (code: string, area: number): Frame[] => [
      { frame: 3, area },
      { frame: 10, area, s2c: [itemPacket('removed', code, 60)] },
      { frame: 12, area, s2c: [itemPacket('container', code, 60)] },
    ]
    const seeded: TraceInitialState = {
      initialQuestWords: words(),
      initialItemCodes: ['box', 'msf', 'vip', 'qey', 'qbr'],
    }
    const cases: readonly (readonly [string, string, number])[] = [
      ['a2q2-acquire-cube', 'box', 60],
      ['a2q2-acquire-staff', 'msf', 64],
      ['a2q2-acquire-amulet', 'vip', 61],
      ['a3q3-eye', 'qey', 85],
      ['a3q3-brain', 'qbr', 91],
    ]
    for (const [milestoneId, code, area] of cases) {
      expect(evaluate(milestoneId, movedAround(code, area), seeded), milestoneId).toBeNull()
      // Even without the save's item list, a removal-first history is not an acquisition.
      expect(evaluate(milestoneId, movedAround(code, area)), milestoneId).toBeNull()
      // And a seeded code is refused even if the packets looked like a fresh ground pickup.
      expect(
        evaluate(
          milestoneId,
          [
            { frame: 3, area },
            { frame: 10, area, s2c: [itemPacket('ground', code, 61)] },
            { frame: 12, area, s2c: [itemPacket('container', code, 61)] },
          ],
          seeded,
        ),
        milestoneId,
      ).toBeNull()
    }
  })

  it('does not credit an acquisition from the Cain speech bits that used to stand in for it', () => {
    // w10 bits 4/5/6/10 and w18 bits 3/4/5/7 are set by Cain speeches, not by taking the item.
    const speechOnly = (word: number, mask: number): Frame[] => [
      { frame: 3, area: 40, s2c: [s2c28({ [word]: 0 })] },
      { frame: 30, area: 40, s2c: [s2c28({ [word]: mask })] },
    ]
    expect(evaluate('a2q2-acquire-cube', speechOnly(10, 0x0010))).toBeNull()
    expect(evaluate('a2q2-acquire-staff', speechOnly(10, 0x0020))).toBeNull()
    expect(evaluate('a2q2-acquire-amulet', speechOnly(10, 0x0040))).toBeNull()
    // w10 bit 10 (0x0400) is Cain speech 0x153 (must stay rejected); grounded transmute bit is w10 bit 11 (0x0800).
    expect(evaluate('a2q2-transmute-staff', speechOnly(10, 0x0400))).toBeNull()
    expect(evaluate('a2q2-transmute-staff', speechOnly(10, 0x0800))).toBe('word-bitmask')
    expect(evaluate('a3q3-eye', speechOnly(18, 0x0008))).toBeNull()
    expect(evaluate('a3q3-brain', speechOnly(18, 0x0010))).toBeNull()
    expect(evaluate('a3q3-heart', speechOnly(18, 0x0020))).toBeNull()
    expect(evaluate('a3q3-flail-and-transmute', speechOnly(18, 0x0080))).toBeNull()
    expect(evaluate('a3q1-meshif-bird', speechOnly(20, 0x0010))).toBeNull()
  })

  it('credits a use milestone only for an accepted C2S 0x20 that consumes the item', () => {
    // Lifting the book to the cursor (C2S 0x19 -> action 0x05) plus an unrelated stat-5 update.
    const cursorPickup: Frame[] = [
      { frame: 3, area: 40 },
      {
        frame: 10,
        area: 40,
        inputs: [[0, c2sPickToCursor(70)]],
        s2c: [itemPacket('removed', 'ass', 70), s2cStat(5, 1)],
      },
    ]
    expect(evaluate('a2q1-use-book', cursorPickup)).toBeNull()

    const realUse: Frame[] = [
      { frame: 3, area: 40 },
      {
        frame: 10,
        area: 40,
        inputs: [[0, c2sUseItem(70)]],
        s2c: [s2cStat(5, 1), itemPacket('removed', 'ass', 70)],
      },
    ]
    expect(evaluate('a2q1-use-book', realUse)).toBe('item-evidence')

    // A rejected use (rc != 0), a use of another item unit, or a book that is put back.
    expect(
      evaluate('a2q1-use-book', [realUse[0]!, { ...realUse[1]!, inputs: [[1, c2sUseItem(70)]] }]),
    ).toBeNull()
    expect(
      evaluate('a2q1-use-book', [realUse[0]!, { ...realUse[1]!, inputs: [[0, c2sUseItem(71)]] }]),
    ).toBeNull()
    expect(
      evaluate('a2q1-use-book', [
        ...realUse,
        { frame: 12, area: 40, s2c: [itemPacket('container', 'ass', 70)] },
      ]),
    ).toBeNull()

    // Potion of Life: same rule with stat 7.
    expect(
      evaluate('a3q1-drink-potion', [
        { frame: 3, area: 75 },
        {
          frame: 9,
          area: 75,
          inputs: [[0, c2sPickToCursor(80)]],
          s2c: [itemPacket('removed', 'xyz', 80), s2cStat(7, 20)],
        },
      ]),
    ).toBeNull()
    expect(
      evaluate('a3q1-drink-potion', [
        { frame: 3, area: 75 },
        {
          frame: 9,
          area: 75,
          inputs: [[0, c2sUseItem(80)]],
          s2c: [itemPacket('removed', 'xyz', 80), s2cStat(7, 20)],
        },
      ]),
    ).toBe('item-evidence')
  })

  it('credits a cube transmute only with an accepted transmute, consumed ingredients and a new output', () => {
    const transmute: Frame[] = [
      { frame: 3, area: 40 },
      { frame: 10, area: 40, s2c: [itemPacket('removed', 'msf', 90), itemPacket('removed', 'vip', 91)] },
      { frame: 12, area: 40, inputs: [[0, c2sTransmute()]], s2c: [itemPacket('container', 'hst', 92)] },
    ]
    const seededIngredients: TraceInitialState = {
      initialQuestWords: words(),
      initialItemCodes: ['box', 'msf', 'vip'],
    }
    expect(evaluate('a2q2-transmute-staff', transmute, seededIngredients)).toBe('item-evidence')
    // The same trace credits neither acquisition: the ingredients came from the save.
    expect(evaluate('a2q2-acquire-staff', transmute, seededIngredients)).toBeNull()
    expect(evaluate('a2q2-acquire-amulet', transmute, seededIngredients)).toBeNull()

    // No accepted transmute input.
    expect(
      evaluate('a2q2-transmute-staff', [transmute[0]!, transmute[1]!, { ...transmute[2]!, inputs: [] }]),
    ).toBeNull()
    // Output already in the save.
    expect(
      evaluate('a2q2-transmute-staff', transmute, {
        initialQuestWords: words(),
        initialItemCodes: ['hst'],
      }),
    ).toBeNull()
    // An ingredient was never consumed.
    expect(
      evaluate('a2q2-transmute-staff', [
        transmute[0]!,
        { frame: 10, area: 40, s2c: [itemPacket('removed', 'msf', 90)] },
        transmute[2]!,
      ]),
    ).toBeNull()
  })

  it('credits the Meshif trade and the Malah potion only for an item that is new in the trace', () => {
    const trade: Frame[] = [
      { frame: 3, area: 75 },
      { frame: 10, area: 75, s2c: [itemPacket('removed', 'j34', 30), itemPacket('container', 'g34', 31)] },
    ]
    expect(evaluate('a3q1-meshif-bird', trade)).toBe('item-evidence')
    expect(
      evaluate('a3q1-meshif-bird', trade, { initialQuestWords: words(), initialItemCodes: ['g34'] }),
    ).toBeNull()

    const potion: Frame[] = [
      { frame: 3, area: 109 },
      { frame: 10, area: 109, s2c: [itemPacket('container', 'ice', 40)] },
    ]
    expect(evaluate('a5q3-malah-potion', potion)).toBe('item-evidence')
    expect(
      evaluate('a5q3-malah-potion', potion, { initialQuestWords: words(), initialItemCodes: ['ice'] }),
    ).toBeNull()

    // A quest log that already shows status 4 at the start proves nothing; an advance does.
    expect(evaluate('a5q3-malah-potion', [{ frame: 3, area: 109, s2c: [s2c52({ 37: 4 })] }])).toBeNull()
    expect(
      evaluate('a5q3-malah-potion', [
        { frame: 3, area: 109, s2c: [s2c52({ 37: 3 })] },
        { frame: 30, area: 109, s2c: [s2c52({ 37: 4 })] },
      ]),
    ).toBe('status-evidence')
    expect(evaluate('a5q3-malah-potion', [{ frame: 9, area: 109, s2c: [s2c5d(0x21, 4)] }])).toBe(
      'status-evidence',
    )

    // A5Q3 find-anya sets no quest-word bit in 1.13c D2Game.dll (w37 stays 0x0008 from L113/L114
    // entry, and bit 0x0010 is never written); only S2C 0x5D status 3 (or S2C 0x52 advance to 3) proves it.
    expect(
      evaluate('a5q3-find-anya', [
        { frame: 3, area: 113, s2c: [s2c28({ 37: 0 })] },
        { frame: 30, area: 114, s2c: [s2c28({ 37: 0x0018 })] },
      ]),
    ).toBeNull()
    expect(evaluate('a5q3-find-anya', [{ frame: 3, area: 114, s2c: [s2c52({ 37: 3 })] }])).toBeNull()
    expect(evaluate('a5q3-find-anya', [{ frame: 9, area: 114, s2c: [s2c5d(0x21, 3)] }])).toBe(
      'status-evidence',
    )
  })

  it('requires the Hephasto kill for the hammer milestone', () => {
    const hammer: Frame[] = [
      { frame: 3, area: 107, monsters: [[5, 409, MODE_ALIVE]] },
      { frame: 10, area: 107, monsters: [[5, 409, MODE_DEAD]], s2c: [itemPacket('ground', 'hfh', 20)] },
      { frame: 14, area: 107, s2c: [itemPacket('container', 'hfh', 20)] },
    ]
    expect(evaluate('a4q2-kill-hephasto', hammer)).toBe('item-evidence')
    // Same item packets, but Hephasto is never seen dying.
    expect(
      evaluate('a4q2-kill-hephasto', [
        hammer[0]!,
        { ...hammer[1]!, monsters: [[5, 409, MODE_ALIVE]] },
        hammer[2]!,
      ]),
    ).toBeNull()
  })
})

describe('[#2067] M2: encounter evidence needs the kill / object change / quest word', () => {
  it('does not credit the Cow chain from entering L39 and seeing a Hell Bovine', () => {
    const sighting: Frame[] = [
      { frame: 3, area: 1 },
      { frame: 20, area: 39, monsters: [[9, 391, MODE_ALIVE]] },
    ]
    expect(evaluate('cow-enter-and-clear', sighting)).toBeNull()
    expect(evaluate('cow-transmute-portal', sighting)).toBeNull()

    // Killing ordinary cows does not set the Cow King bit either.
    expect(
      evaluate('cow-enter-and-clear', [
        ...sighting,
        { frame: 30, area: 39, monsters: [[9, 391, MODE_DEAD]] },
      ]),
    ).toBeNull()

    // The Cow King kill sets the player's w4 & 0x0400.
    expect(
      evaluate('cow-enter-and-clear', [
        { frame: 3, area: 1, s2c: [s2c28({ 4: 0 })] },
        { frame: 40, area: 39, s2c: [s2c28({ 4: 0x0400 })] },
      ]),
    ).toBe('word-bitmask')

    // The portal without its bit: an accepted transmute that consumed leg + tome, then L39.
    expect(
      evaluate('cow-transmute-portal', [
        { frame: 3, area: 1 },
        {
          frame: 10,
          area: 1,
          inputs: [[0, c2sTransmute()]],
          s2c: [itemPacket('removed', 'leg', 11), itemPacket('removed', 'tbk', 12)],
        },
        { frame: 20, area: 39 },
      ]),
    ).toBe('item-evidence')
  })

  it('does not credit the Throne waves from wave 5 spawning', () => {
    expect(
      evaluate('a5q6-clear-throne-waves', [{ frame: 3, area: 131, monsters: [[7, 571, MODE_ALIVE]] }]),
    ).toBeNull()

    const waveClasses = [62, 105, 557, 558, 571]
    const alive: Frame = {
      frame: 3,
      area: 131,
      monsters: waveClasses.map((cls, i) => [20 + i, cls, MODE_ALIVE] as const),
    }
    const dead: Frame = {
      frame: 50,
      area: 131,
      monsters: waveClasses.map((cls, i) => [20 + i, cls, MODE_DEAD] as const),
    }
    // All five waves killed, but no sign that Baal left through Obj 563.
    expect(evaluate('a5q6-clear-throne-waves', [alive, dead])).toBeNull()
    // Only four of the five wave classes killed.
    expect(
      evaluate('a5q6-clear-throne-waves', [
        alive,
        { ...dead, monsters: dead.monsters!.slice(0, 4) },
        { frame: 60, area: 132 },
      ]),
    ).toBeNull()
    // All five killed and the Worldstone Chamber reached.
    expect(evaluate('a5q6-clear-throne-waves', [alive, dead, { frame: 60, area: 132 }])).toBe(
      'encounter-evidence',
    )
    // All five killed and Obj 563 changes mode.
    expect(
      evaluate('a5q6-clear-throne-waves', [
        { ...alive, s2c: [s2cObjectAssign(900, 563, 0)] },
        { ...dead, s2c: [s2cObjectState(900, 1)] },
      ]),
    ).toBe('encounter-evidence')
  })

  it('does not credit the Drognan / Jerhyn talks from visiting L40 and L50', () => {
    expect(
      evaluate('a2q4-drognan-jerhyn', [
        { frame: 3, area: 40 },
        { frame: 30, area: 50 },
      ]),
    ).toBeNull()
    // Only Drognan bit 2 (0x0004) without Jerhyn bit 3 (0x0008) is not sufficient; grounded mask is 0x000C.
    expect(
      evaluate('a2q4-drognan-jerhyn', [
        { frame: 3, area: 40, s2c: [s2c28({ 12: 0 })] },
        { frame: 30, area: 50, s2c: [s2c28({ 12: 0x0004 })] },
      ]),
    ).toBeNull()
    expect(
      evaluate('a2q4-drognan-jerhyn', [
        { frame: 3, area: 40, s2c: [s2c28({ 12: 0 })] },
        { frame: 30, area: 50, s2c: [s2c28({ 12: 0x000c })] },
      ]),
    ).toBe('word-bitmask')
    const talks: Frame[] = [
      { frame: 3, area: 40, inputs: [[0, c2sQuestScroll(0x175)]] },
      { frame: 9, area: 40, inputs: [[0, c2sQuestScroll(0x179)]] },
      { frame: 30, area: 50 },
    ]
    expect(evaluate('a2q4-drognan-jerhyn', talks)).toBe('npc-scroll-evidence')
    // One scroll rejected by the DLL, or the Harem never entered.
    expect(
      evaluate('a2q4-drognan-jerhyn', [
        talks[0]!,
        { ...talks[1]!, inputs: [[1, c2sQuestScroll(0x179)]] },
        talks[2]!,
      ]),
    ).toBeNull()
    expect(evaluate('a2q4-drognan-jerhyn', talks.slice(0, 2))).toBeNull()
    // A save that already completed the quest (w12 bit 0) or already completed both talks
    // (w12 = 0x000C) is not credited again, even via the scroll fallback.
    expect(
      evaluate('a2q4-drognan-jerhyn', talks, {
        initialQuestWords: words({ 12: 0x0001 }),
        initialItemCodes: [],
      }),
    ).toBeNull()
    expect(
      evaluate('a2q4-drognan-jerhyn', talks, {
        initialQuestWords: words({ 12: 0x000c }),
        initialItemCodes: [],
      }),
    ).toBeNull()
    // Enforces full grounded mask 0x000C even if a synthetic caller passes a weaker requiredBitsMask.
    const weakenedMs = { ...MILESTONES.get('a2q4-drognan-jerhyn')!, requiredBitsMask: 0x0004 }
    const bit2OnlyTrace = extractTraceEvidence(
      ndjson([
        { frame: 3, area: 40, s2c: [s2c28({ 12: 0 })] },
        { frame: 30, area: 50, s2c: [s2c28({ 12: 0x0004 })] },
      ]),
      'synthetic',
      { initialQuestWords: words(), initialItemCodes: [] },
    )
    expect(evaluateMilestoneOnTrace(bit2OnlyTrace, weakenedMs)).toBeNull()
  })

  it('needs the seal-boss kills, not only Diablo standing in L108', () => {
    expect(
      evaluate('a4q3-open-seals-bosses', [{ frame: 3, area: 108, monsters: [[1, 243, MODE_ALIVE]] }]),
    ).toBeNull()
    expect(
      evaluate('a4q3-open-seals-bosses', [
        {
          frame: 3,
          area: 108,
          monsters: [
            [2, 306, MODE_ALIVE],
            [3, 312, MODE_ALIVE],
            [4, 362, MODE_ALIVE],
          ],
        },
        {
          frame: 40,
          area: 108,
          monsters: [
            [2, 306, MODE_DEAD],
            [3, 312, MODE_DEAD],
            [4, 362, MODE_DEAD],
            [1, 243, MODE_ALIVE],
          ],
        },
      ]),
    ).toBe('encounter-evidence')
  })

  it('needs a Hellforge mode change seen in the trace, not a forge merely assigned in mode 2', () => {
    expect(
      evaluate('a4q2-place-soulstone', [{ frame: 3, area: 107, s2c: [s2cObjectAssign(500, 376, 2)] }]),
    ).toBeNull()
    expect(
      evaluate('a4q2-place-soulstone', [
        { frame: 3, area: 107, s2c: [s2cObjectAssign(500, 376, 0)] },
        { frame: 9, area: 107, s2c: [s2cObjectState(500, 1)] },
      ]),
    ).toBe('encounter-evidence')
  })

  it('credits entering the eclipse only while the quest is known to be open', () => {
    const enter: Frame[] = [{ frame: 3, area: 44 }]
    expect(evaluate('a2q3-enter-eclipse', enter)).toBe('encounter-evidence')
    expect(
      evaluate('a2q3-enter-eclipse', enter, {
        initialQuestWords: words({ 11: 0x0001 }),
        initialItemCodes: [],
      }),
    ).toBeNull()
    // Unknown start state (no bundle, no quest snapshot) is not "open".
    expect(evaluate('a2q3-enter-eclipse', enter, {})).toBeNull()
  })

  it('a monster only counts as killed after it was seen alive', () => {
    const ev = extractTraceEvidence(
      ndjson([
        { frame: 3, area: 2, monsters: [[1, 19, MODE_DEAD]] },
        { frame: 4, area: 2, monsters: [[2, 5, MODE_ALIVE]] },
        { frame: 5, area: 2, monsters: [[2, 5, 0]] },
      ]),
      'kills',
    )
    expect(ev.quest.killedMonsterClassIds).toEqual([5])
  })
})

describe('[#2067] m5: every quest-word mask has a stated source', () => {
  it('lists a source for all 84 milestones and keeps the catalog id list in sync', () => {
    const ids = QUEST_CHAIN_DEFINITIONS.flatMap((c) => c.milestones.map((m) => m.milestoneId))
    expect(ids).toHaveLength(84)
    expect(Object.keys(QUEST_MILESTONE_MASK_SOURCES).sort()).toEqual([...ids].sort())
    for (const scope of ALL_ACT_SCOPES) {
      expect(REQUIRED_QUEST_MILESTONE_IDS_BY_SCOPE[scope]).toEqual(
        QUEST_CHAIN_DEFINITIONS.filter((c) => c.actScope === scope).flatMap((c) =>
          c.milestones.map((m) => m.milestoneId),
        ),
      )
    }
  })

  it('points every kernel / kb / k7 source at a file (and function) that exists', () => {
    for (const [milestoneId, src] of Object.entries(QUEST_MILESTONE_MASK_SOURCES)) {
      expect(src.note.length, milestoneId).toBeGreaterThan(0)
      if (src.source === 'none') {
        expect(src.ref, milestoneId).toBeUndefined()
        continue
      }
      expect(src.ref, milestoneId).toBeDefined()
      if (src.source === 'spec') continue
      const abs = resolve(REPO_ROOT, src.ref!)
      expect(existsSync(abs), `${milestoneId}: ${src.ref!}`).toBe(true)
      if (src.source === 'kernel') {
        expect(src.symbol, milestoneId).toBeDefined()
        expect(readFileSync(abs, 'utf8'), milestoneId).toContain(`function ${src.symbol!}(`)
      }
    }
  })

  it('never credits a milestone from a mask that has no source', () => {
    const unsourced = Object.entries(QUEST_MILESTONE_MASK_SOURCES).filter(
      ([, src]) => src.source === 'none',
    )
    expect(unsourced.length).toBeGreaterThan(0)
    for (const [milestoneId] of unsourced) {
      const ms = MILESTONES.get(milestoneId)!
      const bitOnly: Frame[] = [
        { frame: 3, area: 1, s2c: [s2c28({ [ms.questWordIndex]: 0 })] },
        { frame: 30, area: 1, s2c: [s2c28({ [ms.questWordIndex]: ms.requiredBitsMask })] },
      ]
      expect(evaluate(milestoneId, bitOnly), milestoneId).toBeNull()
    }
  })

  it('marks the unsourced masks with a field and keeps the three views of the list identical', () => {
    const flagged = QUEST_CHAIN_DEFINITIONS.flatMap((c) =>
      c.milestones.filter((m) => m.maskUnsourced === true).map((m) => m.milestoneId),
    ).sort()
    const bySource = Object.entries(QUEST_MILESTONE_MASK_SOURCES)
      .filter(([, src]) => src.source === 'none')
      .map(([id]) => id)
      .sort()
    expect(flagged).toEqual([...UNSOURCED_QUEST_MILESTONE_IDS].sort())
    expect(bySource).toEqual(flagged)
    expect(flagged).toHaveLength(16)
    // No Act 1 (K7) milestone is unsourced.
    expect(flagged.filter((id) => id.startsWith('a1'))).toEqual([])
  })

  it('makes every catalog consumer refuse a cell that references an unsourced milestone', () => {
    const cell = (milestoneId: string, questWordIndex: number, mask: number): ActCatalogCell =>
      ({
        cellId: 'a2g2-probe-cell',
        group: 'A2G2',
        title: 'probe',
        prereqSave: 'tests/fixtures/oracle/saves/k8/k8a-a2-fresh.d2s',
        seed: 12345,
        difficulty: 0,
        maxFrames: 4500,
        goal: 'quest-a2q2-horadric-staff',
        targetLevels: [60],
        expectedMonsters: [],
        expectedSkills: [47],
        expectedQuestMilestones: [{ questWordIndex, requiredBitsMask: mask, milestoneId, description: 'd' }],
        params: { primarySkillId: 47 },
      }) as ActCatalogCell
    const doc = (c: ActCatalogCell): unknown => ({
      schemaVersion: 1,
      act: 2,
      difficulty: 0,
      excludedLevels: [133, 134, 135, 136],
      cells: [c],
    })
    const act2Data = extractActCatalogData(2)
    const unsourced = cell('a2q2-acquire-cube', 10, 0x0010)
    const sourced = cell('a2q2-open-orifice', 10, 0x2001)

    // Catalog schema (every loader goes through it).
    expect(() => validateActCatalog(doc(unsourced), 2, act2Data)).toThrow(
      /quest milestone "a2q2-acquire-cube" has no sourced quest-word mask/,
    )
    expect(validateActCatalog(doc(sourced), 2, act2Data).cells).toHaveLength(1)

    // Batch runner: before running, and again at its raw-mask check.
    expect(() => assertCellsUseOnlySourcedMilestoneMasks([sourced, unsourced])).toThrow(
      /Cell "a2g2-probe-cell": quest milestone "a2q2-acquire-cube" has no sourced quest-word mask/,
    )
    expect(() => assertCellsUseOnlySourcedMilestoneMasks([sourced])).not.toThrow()
    const trace = ndjson([{ frame: 3, area: 60, s2c: [s2c28({ 10: 0x0010 })] }])
    expect(() => inspectDllTraceCoverage(trace, unsourced)).toThrow(/no sourced quest-word mask/)
    expect(inspectDllTraceCoverage(trace, sourced).missingQuestMilestones).toEqual([
      'a2q2-open-orifice',
    ])
  })
})
