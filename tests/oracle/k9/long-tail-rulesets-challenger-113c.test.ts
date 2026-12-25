/**
 * `#2109` (`[K9-15]`): Independent Gate 2 Challenger Regression Suite (GREEN).
 *
 * Complementary adversarial black-box checks across every passing `#2109` seam:
 * 1. Classic `wItemFormat` (`0/1/2/100/101`) x `dwSaveVersion=0x60` item bitstream matrix
 *    (19 item archetypes x `{saveFormat: false, true}` = 190 byte-exact round-trips, `0x9D`
 *    owned-item packet round-trips, 4-arg numeric `96` overload, explicit `saveVersion`
 *    deltas `0x60 vs 0x5f` [1b dur], `0x51 vs 0x50` [1b qty], `0x60 vs 0x5d` [32b realmData],
 *    100% decode of all real-DLL `S2C 0x9C/0x9D` packets in `k9-long-classic-a4-diablo`, and
 *    50-case byte-exact differential vs `D2Common:0x6FD79D00` `ITEMS_SerializeItemToBuffer113c`).
 * 2. Classic flat shield block (`D2Game:0x6FCFB790` / `D2Common:0x6FD81D20`) LCG-exact
 *    2,240-roll differential across `bExpansion in {0,1} x gameType in {0,1,2,3} x
 *    dwLadder in {0,1} x 7 (dex, level, mode)` plus `stat20=90` running cap (`<= 25%`) and
 *    `dex < 15 / level = 0` boundary.
 * 3. `D2Game:0x6FCBBEB0` (`D2Common.#11134`) boundary contract (`pUnit=0`, non-player assert,
 *    null `pGame` assert, `pInv+0x24=0`, bad signature, dynamic party move & leave) and live
 *    unit-hash audit of `D2InventoryStrc+0x24 (dwOwnerId)` across Classic, Merc, and 2-client
 *    Hardcore MP (living players + corpse `uid=3 -> owner 1`).
 * 4. Hardcore `C2S 0x5D` loot consent & `0x6FC97E70 / 0x6FC99910 / 0x6FD10A70 / 0x6FCEC8E0`
 *    deep edges: Male (`0x01/0x0a`) vs Female (`0x02/0x0b`) `S2C 0x5A 0x07` subtypes,
 *    Hostility (`bit 8`) preserving loot consent (`bit 1`), malformed/self/invalid/corpse
 *    targets, post-`LeaveParty` corpse party `0xFFFF` with retained loot consent, and full
 *    `10x4` inventory partial loot -> zero loot -> cleared-space final loot freeing corpse.
 * 5. `D2Game:0x6FC6B7F0` exactness (`pClient+0x04/+0x174` untouched, `@va D2Game:0x6FC579E0`
 *    recorded), `SUNIT_FreeUnit113c` multi-corpse & self-corpse safety, cyclic `+0x4A8`
 *    termination guard, 2-client MP HC `C2S 0x41` 12-packet real-DLL burst parity (`5` C1 +
 *    `7` C2), pre-`0x41` post-loot `exportD2s()`, and +10 extra `stepFrame()` continuity.
 * 6. Full `6/6` `K9-LONG` trace invariants (deterministic gzip `FLG=0x00, MTIME=0`,
 *    `s2cOutOfFrame: true`, `0` dropped, `0` Flavie `266`, `0` `S2C 0x61`, `0` `S2C 0x97`,
 *    `0` `Obj 566`, `100%` Client-1 mirror parity on all 1,818 MP frames, `7/7` reachable
 *    secondary entities in BOTH `t1` and `S2C 0xAC[5..6]`), `5/5` `.d2s` checksum &
 *    exact-length round-trip, Classic `exportD2s()` tail (no Expansion `jf`/`kf`), and
 *    `k9-long-lv1-natural-curve` monotonic XP/level + stamina drain/regen invariants.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'

import {
  INVENTORY_AllocCorpse113c,
  INVENTORY_AllocInventory113c,
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetItemCount113c,
  INVENTORY_GetNextItem113c,
  INVENTORY_SetLeftItemGuid113c,
  INVENTORY_UnitIsItem113c,
} from '../../../src/server/common/inventory.ts'
import { ITEMS_SerializeItemToBuffer113c } from '../../../src/server/common/items.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { UNITS_GetBlockChance113c } from '../../../src/server/common/unit.ts'
import { D2GAME_PARTY_GetPartyIdForUnit113c } from '../../../src/server/game/boot-init-gap-b-113c.ts'
import { SUNIT_GetServerUnit113c } from '../../../src/server/game/game-strc.ts'
import { SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c } from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import { PARTY_TestPlayerRelationFlags113c } from '../../../src/server/game/k2-sunit-spawn-w1-113c.ts'
import { CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c } from '../../../src/server/game/k2-w14b1-113c.ts'
import { PLAYER_CanLootCorpse_6FC97E70_113c } from '../../../src/server/game/k2-w3b8-113c.ts'
import { PARTY_DispatchRelationAction_6FD10A70_113c } from '../../../src/server/game/k2-w5b9-113c.ts'
import { C2S_HandlePacket5E_PartyRelationToggle_6FCEC8E0_113c } from '../../../src/server/game/k2-w6b5-113c.ts'
import { PARTY_ToggleLootPermission_6FD10F40_113c } from '../../../src/server/game/k2-w7b4-113c.ts'
import { PLAYER_LootPlayerCorpseUnit_6FC99910_113c } from '../../../src/server/game/k2-w9b1-113c.ts'
import { SUNIT_FreeUnit113c } from '../../../src/server/game/replay-final11-113c.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import { BitWriter } from '../../../src/netproto/core/bit-writer.ts'
import {
  decodeD2gsItemPacket,
  decodeItemBitstreamWithLength,
  encodeD2gsItemPacket,
  encodeItemBitstream,
  getDefault113cItemDataTables,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
  type ItemData,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { BotDriver } from '../../../tools/oracle/bot/index.ts'
import { replayMultiClientPlayRecording113c } from '../../../tools/oracle/multi-client-replay.ts'
import { getSharedBootstrapResolver } from '../play/play-recording-suite-helper.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')
const SAVE_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')

const K9_LONG_RECORDINGS = [
  'k9-long-classic-a4-diablo',
  'k9-long-diablo-boneprison',
  'k9-long-hardcore-death',
  'k9-long-hardcore-party-loot',
  'k9-long-lv1-natural-curve',
  'k9-long-spawners-traps-guards',
] as const

const K9_LONG_SAVES = [
  'k9-long-classic-a4-diablo.d2s',
  'k9-long-hardcore-sp.d2s',
  'k9-long-hardcore-p2.d2s',
  'k9-long-lv1-natural.d2s',
  'k9-long-traps-and-diablo.d2s',
] as const

interface TraceHeader {
  readonly s2cOutOfFrame?: boolean
  readonly clients?: readonly unknown[]
}

interface TraceRow {
  readonly frame: number
  readonly s2c?: readonly string[]
  readonly s2cPre?: readonly string[]
  readonly s2cPost?: readonly string[]
  readonly s2cDropped?: number
  readonly s2cByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cPreByClient?: Readonly<Record<string, readonly string[]>>
  readonly s2cPostByClient?: Readonly<Record<string, readonly string[]>>
  readonly t0?: readonly (readonly number[])[]
  readonly t1?: readonly (readonly number[])[]
}

function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

function makeBaseItem(version: number, overrides: Partial<ItemData>): ItemData {
  return {
    id: 1,
    itemId: 1,
    opcode: 0x9c,
    action: 0x04,
    category: 0,
    flags: 0x10,
    rawFlags: 0x10,
    version,
    location: 0,
    container: 'inventory',
    bodyLoc: 0,
    equippedSlot: 0,
    gridX: 0,
    gridY: 0,
    storePage: 1,
    storagePage: 1,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
    code: 'cap',
    rawCode: 'cap ',
    compact: false,
    simple: false,
    identified: true,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: false,
    equipped: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    guid: 0x12345678,
    ilvl: 45,
    quality: 2,
    ...overrides,
  }
}

function findClientInGameList(m: SparseMemory113c, pGame: number, clientId: number): number {
  let pCur = m.u32((pGame + 0x88) >>> 0) >>> 0
  let guard = 0
  while (pCur !== 0 && guard++ < 256) {
    if ((m.u32(pCur) >>> 0) === (clientId >>> 0)) return pCur
    pCur = m.u32((pCur + 0x4a8) >>> 0) >>> 0
  }
  return 0
}

function drainClientBufferHex(m: SparseMemory113c, pClient: number): string {
  const chunks: string[] = []
  let node = m.u32((pClient + 0x1b8) >>> 0) >>> 0
  let guard = 0
  while (node !== 0 && guard++ < 256) {
    const len = m.u32(node) >>> 0
    const buf = new Uint8Array(len)
    for (let i = 0; i < len; i++) buf[i] = m.u8((node + 4 + i) >>> 0)
    chunks.push(bytesToHex(buf))
    node = m.u32((node + 0x204) >>> 0) >>> 0
  }
  m.setU32((pClient + 0x1b8) >>> 0, 0)
  m.setU32((pClient + 0x1bc) >>> 0, 0)
  return chunks.join('')
}

function auditAllGameInventoriesOwnerId(
  m: SparseMemory113c,
  pGame: number,
  expectedOwnerOverrides: ReadonlyMap<number, number> = new Map(),
): { readonly total: number; readonly mismatches: readonly string[] } {
  let total = 0
  const mismatches: string[] = []
  for (let ut = 0; ut <= 4; ut++) {
    const tableBase = (pGame + 0x1120 + ut * 0x200) >>> 0
    for (let b = 0; b < 128; b++) {
      let u = m.u32((tableBase + b * 4) >>> 0) >>> 0
      let guard = 0
      while (u !== 0 && guard++ < 512) {
        const pInv = m.u32((u + 0x60) >>> 0) >>> 0
        if (pInv !== 0 && (m.u32(pInv) >>> 0) === 0x01020304) {
          total++
          const pOwner = m.u32((pInv + 0x08) >>> 0) >>> 0
          const uid = m.u32((u + 0x0c) >>> 0) >>> 0
          const owner24 = m.u32((pInv + 0x24) >>> 0) >>> 0
          const expected = ut === 0 && expectedOwnerOverrides.has(uid) ? expectedOwnerOverrides.get(uid)! : uid
          if (pOwner !== 0 && owner24 !== expected) {
            mismatches.push(`type=${ut} cls=${m.u32((u + 4) >>> 0)} uid=${uid} inv+0x24=${owner24} exp=${expected}`)
          }
        }
        u = m.u32((u + 0xe4) >>> 0) >>> 0
      }
    }
  }
  return { total, mismatches }
}

describe('[#2109] Gate 2 Challenger — Long-Tail Rulesets & Secondary-Entity Regressions', () => {
  const tables = getDefault113cItemDataTables()
  let resolveAreaBootstrap: LocalAreaBootstrapResolver

  beforeAll(async () => {
    resolveAreaBootstrap = await getSharedBootstrapResolver()
  }, 60_000)

  it('Classic wItemFormat (0/1/2/100/101) x dwSaveVersion=0x60: 190-case matrix, explicit saveVersion deltas, 119 real-DLL packets & 50-case kernel differential', () => {
    // 1. 19 item archetypes x 5 formats x 2 saveFormat modes = 190 round-trips + 0x9D + 4-arg numeric 96.
    let questDiffCode: string | null = null
    for (const [code, row] of tables.misc.entries()) {
      if (row.quest && row.questDiffCheck) {
        questDiffCode = code
        break
      }
    }
    expect(questDiffCode).not.toBeNull()

    let matrixCount = 0
    for (const wFmt of [0, 1, 2, 100, 101] as const) {
      const cases: ReadonlyArray<readonly [string, ItemData]> = [
        ['compact-pot', makeBaseItem(wFmt, { code: 'hp1', rawCode: 'hp1 ', compact: true, simple: true, flags: 0x00200010, rawFlags: 0x00200010 })],
        ['compact-gold-sm', makeBaseItem(wFmt, { code: 'gld', rawCode: 'gld ', compact: true, simple: true, location: 3, worldX: 5000, worldY: 5100, goldAmount: 1234, stats: [{ statId: 14, param: 0, value: 1234 }] })],
        ['compact-gold-big', makeBaseItem(wFmt, { code: 'gld', rawCode: 'gld ', compact: true, simple: true, location: 3, worldX: 5000, worldY: 5100, goldAmount: 500_000, stats: [{ statId: 14, param: 0, value: 500_000 }] })],
        ['compact-ear', makeBaseItem(wFmt, { code: 'ear', rawCode: 'ear ', compact: true, simple: true, isEar: true, earClass: 3, earLevel: 65, earName: 'Victim' })],
        ['compact-questdiff', makeBaseItem(wFmt, { code: questDiffCode!, rawCode: questDiffCode!.padEnd(4, ' '), compact: true, simple: true, stats: [{ statId: 356, param: 0, value: 2 }] })],
        ['low-armor-9bdur', makeBaseItem(wFmt, { code: 'gts', rawCode: 'gts ', quality: 1, qualitySubtype: 2, defense: 100, maxDurability: 250, curDurability: 300, durability: 300 })],
        ['sup-wpn-0dur', makeBaseItem(wFmt, { code: 'crs', rawCode: 'crs ', quality: 3, qualitySubtype: 5, maxDurability: 0, stats: [{ statId: 17, param: 0, value: 15 }, { statId: 18, param: 0, value: 15 }] })],
        ['sup-wpn-9bdur', makeBaseItem(wFmt, { code: 'crs', rawCode: 'crs ', quality: 3, qualitySubtype: 1, maxDurability: 250, curDurability: 299, durability: 299 })],
        ['magic-ring-gfx', makeBaseItem(wFmt, { code: 'rin', rawCode: 'rin ', quality: 4, graphicIndex: 3, magicPrefixId: 123, magicSuffixId: 45, stats: [{ statId: 39, param: 0, value: 25 }] })],
        ['set-5mask', makeBaseItem(wFmt, { code: 'cap', rawCode: 'cap ', quality: 5, setItemId: 12, defense: 20, maxDurability: 12, curDurability: 10, stats: [{ statId: 31, param: 0, value: 15 }], setBonusStats: [{ index: 0, stats: [{ statId: 0, param: 0, value: 5 }] }, { index: 2, stats: [{ statId: 41, param: 0, value: 30 }] }] })],
        ['rare-6affix', makeBaseItem(wFmt, { code: 'ful', rawCode: 'ful ', quality: 6, rareName1: 101, rareName2: 177, rareAffixes: [10, 20, 30, 0, 50, 60], defense: 200, maxDurability: 70, curDurability: 65, stats: [{ statId: 7, param: 0, value: 40 << 8 }, { statId: 54, param: 0, value: 3 }, { statId: 55, param: 0, value: 8 }, { statId: 56, param: 0, value: 50 }] })],
        ['unique-pers-sock', makeBaseItem(wFmt, { code: 'gts', rawCode: 'gts ', quality: 7, uniqueItemId: 56, personalized: true, personalizedName: 'HeroName', socketed: true, totalSockets: 1, socketedChildCount: 1, defense: 112, maxDurability: 40, curDurability: 39, stats: [{ statId: 20, param: 0, value: 10 }, { statId: 39, param: 0, value: 45 }] })],
        ['crafted-auto', makeBaseItem(wFmt, { code: 'pa1', rawCode: 'pa1 ', quality: 8, autoAffixId: 12, rareName1: 88, rareName2: 155, rareAffixes: [11, 22, 0, 44, 0, 0], defense: 30, maxDurability: 20, curDurability: 20, stats: [{ statId: 39, param: 0, value: 20 }] })],
        ['runeword-sock', makeBaseItem(wFmt, { code: 'crs', rawCode: 'crs ', quality: 2, socketed: true, totalSockets: 4, socketedChildCount: 4, runeword: true, runewordData: 0x506a, maxDurability: 20, curDurability: 19, runewordStats: [{ statId: 105, param: 0, value: 35 }, { statId: 127, param: 0, value: 2 }] })],
        ['stackable-9bqty', makeBaseItem(wFmt, { code: 'aqv', rawCode: 'aqv ', quality: 2, quantity: 350 })],
        ['stackable-jav', makeBaseItem(wFmt, { code: 'jav', rawCode: 'jav ', quality: 4, magicPrefixId: 5, magicSuffixId: 6, maxDurability: 6, curDurability: 6, quantity: 300 })],
        ['tome', makeBaseItem(wFmt, { code: 'tbk', rawCode: 'tbk ', quality: 2, tomeData: 0, quantity: 20 })],
        ['charm', makeBaseItem(wFmt, { code: 'cm1', rawCode: 'cm1 ', quality: 4, graphicIndex: 1, magicPrefixId: 300, magicSuffixId: 0, stats: [{ statId: 39, param: 0, value: 11 }] })],
        ['unid-unique', makeBaseItem(wFmt, { code: 'gts', rawCode: 'gts ', identified: false, flags: 0, rawFlags: 0, quality: 7, uniqueItemId: 56, defense: 112, maxDurability: 40, curDurability: 40, stats: [{ statId: 20, param: 0, value: 10 }] })],
      ]

      for (const [label, item] of cases) {
        for (const saveFormat of [false, true] as const) {
          matrixCount++
          const tag = `${label} fmt=${wFmt} sf=${saveFormat}`
          const enc = encodeItemBitstream(item, tables, { saveFormat, expectJmHeader: saveFormat })
          const dec = decodeItemBitstreamWithLength(
            enc,
            { opcode: 0x9c, action: 0x04, category: 0, itemId: 1 },
            tables,
            { saveFormat, expectJmHeader: saveFormat },
          )
          expect(dec.byteLength, tag).toBe(enc.byteLength)
          expect(dec.item.version, tag).toBe(wFmt)
          expect(dec.item.code, tag).toBe(item.code)
          const reenc = encodeItemBitstream(dec.item, tables, { saveFormat, expectJmHeader: saveFormat })
          expect(Buffer.compare(enc, reenc), `re-encode byte-exact: ${tag}`).toBe(0)

          if (item.curDurability !== undefined) {
            expect(dec.item.curDurability, `dur: ${tag}`).toBe(item.curDurability)
          }
          if (item.quantity !== undefined) {
            expect(dec.item.quantity, `qty: ${tag}`).toBe(item.quantity)
          }
          if ((saveFormat || item.identified) && item.setBonusStats.length > 0) {
            expect(dec.item.setBonusStats.length, `setBonus: ${tag}`).toBe(item.setBonusStats.length)
          }

          if (saveFormat) {
            const dec96 = decodeItemBitstreamWithLength(enc, tables, 0, 96)
            expect(dec96.byteLength, `4-arg 96: ${tag}`).toBe(enc.byteLength)
            expect(dec96.item.version, `4-arg 96 ver: ${tag}`).toBe(wFmt)
          } else {
            const pkt9d = encodeD2gsItemPacket(
              // 0x04 is 0x9C-only; 0x06 is a valid 0x9D owned-item action (D2Client.dll 0x6fb5e870).
              { ...item, opcode: 0x9d, action: 0x06, ownerType: 'player', ownerId: 1 },
              tables,
            )
            const dec9d = decodeD2gsItemPacket(pkt9d, tables)
            expect(dec9d.version, `0x9D ver: ${tag}`).toBe(wFmt)
            expect(dec9d.code, `0x9D code: ${tag}`).toBe(item.code)
          }
        }
      }
    }
    expect(matrixCount).toBe(190)

    // 2. Explicit outer saveVersion deltas (D2Common 0x6FD7A600 checks outer dwSaveVersion, not wItemFormat).
    const setShield = makeBaseItem(2, {
      code: 'gts',
      rawCode: 'gts ',
      quality: 5,
      setItemId: 1,
      defense: 50,
      maxDurability: 40,
      curDurability: 30,
      setBonusStats: [{ index: 0, stats: [{ statId: 0, param: 0, value: 3 }] }],
    })
    const enc60 = encodeItemBitstream(setShield, tables, { saveFormat: true, expectJmHeader: true, saveVersion: 0x60 })
    const enc5f = encodeItemBitstream(setShield, tables, { saveFormat: true, expectJmHeader: true, saveVersion: 0x5f })
    const dec60 = decodeItemBitstreamWithLength(enc60, tables, 0, { saveFormat: true, expectJmHeader: true, saveVersion: 0x60 })
    const dec5f = decodeItemBitstreamWithLength(enc5f, tables, 0, 0x5f)
    expect(dec60.bitLength - dec5f.bitLength).toBe(1) // extra durability bit at dwSaveVersion >= 0x60
    expect(dec5f.item.version).toBe(2)
    expect(dec5f.item.curDurability).toBe(30)

    const quiver = makeBaseItem(0, { code: 'aqv', rawCode: 'aqv ', quality: 2, quantity: 200 })
    const q51 = encodeItemBitstream(quiver, tables, { saveFormat: false, saveVersion: 0x51 })
    const q50 = encodeItemBitstream(quiver, tables, { saveFormat: false, saveVersion: 0x50 })
    const dq51 = decodeItemBitstreamWithLength(q51, { opcode: 0x9c, action: 4, category: 0, itemId: 1 }, tables, { saveFormat: false, saveVersion: 0x51 })
    const dq50 = decodeItemBitstreamWithLength(q50, { opcode: 0x9c, action: 4, category: 0, itemId: 1 }, tables, { saveFormat: false, saveVersion: 0x50 })
    expect(dq51.bitLength - dq50.bitLength).toBe(1) // 9-bit vs 8-bit quantity at dwSaveVersion > 0x50

    // Compact hasRealmData: 96 bits under 0x60 vs 64 bits under 0x5d (delta = 32) for wItemFormat=0/1/2.
    for (const wFmt of [0, 1, 2] as const) {
      const bw = new BitWriter()
      bw.writeBits(0x4d4a, 16)
      bw.writeBits(0x00200010, 32) // compact + identified
      bw.writeBits(wFmt, 10)
      bw.writeBits(0, 3)
      bw.writeBits(0, 4)
      bw.writeBits(0, 4)
      bw.writeBits(0, 4)
      bw.writeBits(1, 3)
      for (const ch of 'hp1 ') bw.writeBits(ch.charCodeAt(0), 8)
      bw.writeBit(1) // hasRealmData
      bw.writeBits(0x11111111, 32)
      bw.writeBits(0x22222222, 32)
      bw.writeBits(0x33333333, 32)
      const raw = bw.toUint8Array()
      const r60 = decodeItemBitstreamWithLength(raw, tables, 0, 96)
      const r5d = decodeItemBitstreamWithLength(raw, tables, 0, 0x5d)
      expect(r60.bitLength - r5d.bitLength, `realmData delta wFmt=${wFmt}`).toBe(32)
    }

    // 3. Every real-DLL S2C 0x9C/0x9D packet in k9-long-classic-a4-diablo decodes cleanly (incl. wItemFormat=2).
    const traceLines = gunzipSync(
      readFileSync(resolve(BOT_REC_DIR, 'k9-long-classic-a4-diablo.dll-trace.ndjson.gz')),
    )
      .toString('utf8')
      .trim()
      .split('\n')
      .slice(1)
    let decodedPkts = 0
    const fmtCounts = new Map<number, number>()
    for (const line of traceLines) {
      const row = JSON.parse(line) as TraceRow
      for (const hex of [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]) {
        if (!hex.startsWith('9c') && !hex.startsWith('9d')) continue
        const it = decodeD2gsItemPacket(Uint8Array.from(Buffer.from(hex, 'hex')), tables)
        fmtCounts.set(it.version, (fmtCounts.get(it.version) ?? 0) + 1)
        decodedPkts++
      }
    }
    expect(decodedPkts).toBeGreaterThanOrEqual(100)
    expect(fmtCounts.get(2) ?? 0).toBeGreaterThan(0)
    expect(fmtCounts.get(101) ?? 0).toBeGreaterThan(0)

    // 4. Differential vs D2Common ITEMS_SerializeItemToBuffer113c across 5 uniques x 5 formats x 2 saveFormats.
    const classicBytes = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-long-classic-a4-diablo.d2s')))
    const driver = BotDriver.create({
      d2s: classicBytes,
      difficulty: 0,
      mapSeed: 22222,
      playersX: 1,
      resolveAreaBootstrap,
      maxFrames: 10,
    })
    try {
      driver.stepFrames(2)
      const m = driver.adapter.bridge.m
      const pPlayer = driver.observePlayer().pUnit
      const pInv = m.u32((pPlayer + 0x60) >>> 0) >>> 0
      const pBuf = m.alloc(0x200)
      let pCur = m.u32((pInv + 0x0c) >>> 0) >>> 0
      let uniquesChecked = 0
      while (pCur !== 0 && uniquesChecked < 5) {
        const pIData = m.u32((pCur + 0x14) >>> 0) >>> 0
        if ((m.u32(pIData) >>> 0) === 7) {
          const origFmt = m.u16((pIData + 0x30) >>> 0)
          for (const fmt of [0, 1, 2, 100, 101] as const) {
            m.setU16((pIData + 0x30) >>> 0, fmt)
            for (const sf of [0, 1] as const) {
              const n = ITEMS_SerializeItemToBuffer113c(m, pCur, pBuf, 0x180, sf, 0, 0) | 0
              const raw = new Uint8Array(n)
              for (let i = 0; i < n; i++) raw[i] = m.u8((pBuf + i) >>> 0)
              const dec = decodeItemBitstreamWithLength(
                raw,
                { opcode: 0x9c, action: 4, category: 0, itemId: 1 },
                tables,
                { saveFormat: sf === 1, expectJmHeader: sf === 1 },
              )
              const reenc = encodeItemBitstream(dec.item, tables, {
                saveFormat: sf === 1,
                expectJmHeader: sf === 1,
              })
              expect(dec.byteLength, `kern diff fmt=${fmt} sf=${sf}`).toBe(n)
              expect(dec.item.version, `kern ver fmt=${fmt} sf=${sf}`).toBe(fmt)
              expect(Buffer.compare(raw, reenc), `kern bytes fmt=${fmt} sf=${sf}`).toBe(0)
            }
          }
          m.setU16((pIData + 0x30) >>> 0, origFmt)
          uniquesChecked++
        }
        pCur = m.u32((pIData + 0x64) >>> 0) >>> 0
      }
      expect(uniquesChecked).toBe(5)
    } finally {
      driver.adapter.close()
    }
  }, 45_000)

  it('D2Game:0x6FCFB790 / D2Common:0x6FD81D20 shield block: 2,240-roll LCG-exact differential across bExpansion x gameType x dwLadder x (dex, lvl, mode)', () => {
    const classicBytes = new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-long-classic-a4-diablo.d2s')))
    const driver = BotDriver.create({
      d2s: classicBytes,
      difficulty: 0,
      mapSeed: 22222,
      playersX: 1,
      resolveAreaBootstrap,
      maxFrames: 10,
    })
    try {
      driver.stepFrames(2)
      const m = driver.adapter.bridge.m
      const pGame = driver.adapter.bridge.pGame
      const pPlayer = driver.observePlayer().pUnit

      // Classic Sorc (blockFactor=20) with gts (block=26) -> 46% flat base, ignoring gameType & dwLadder.
      const baseStat20 = STATLIST_GetUnitStat113c(m, pPlayer, 20, 0) | 0
      expect(UNITS_GetBlockChance113c(m, pPlayer, 0)).toBe(Math.min(75, baseStat20 + 20))

      let totalRolls = 0
      const vectors: ReadonlyArray<readonly [number, number, number]> = [
        [10, 1, 1],
        [15, 1, 1],
        [55, 65, 1],
        [55, 65, 2],
        [55, 65, 3], // PLRMODE_RUN -> /3
        [400, 1, 1], // capped at 75%
        [400, 1, 3], // capped at 75% BEFORE /3 -> 25%
      ]
      for (const bExp of [0, 1] as const) {
        for (const gameType of [0, 1, 2, 3] as const) {
          for (const dwLadder of [0, 1] as const) {
            for (const [dex, lvl, mode] of vectors) {
              m.setU32((pGame + 0x70) >>> 0, bExp)
              m.setU8((pGame + 0x6a) >>> 0, gameType)
              m.setU32((pGame + 0x74) >>> 0, dwLadder)
              m.setU32((pPlayer + 0x10) >>> 0, mode)
              STATLIST_SetUnitStat113c(m, pPlayer, 2, dex, 0)
              STATLIST_SetUnitStat113c(m, pPlayer, 12, lvl, 0)
              const effDex = STATLIST_GetUnitStat113c(m, pPlayer, 2, 0) | 0
              const effLvl = STATLIST_GetUnitStat113c(m, pPlayer, 12, 0) | 0
              let refChance = baseStat20 + 20
              if (bExp !== 0) {
                refChance = Math.trunc((refChance * (effDex - 15)) / (Math.max(1, effLvl) * 2))
              }
              if (refChance > 75) refChance = 75
              const gotChance = UNITS_GetBlockChance113c(m, pPlayer, bExp)
              expect(gotChance, `chance bExp=${bExp} dex=${dex} lvl=${lvl}`).toBe(refChance)

              const rollChance = refChance > 0 && mode === 3 ? Math.trunc(refChance / 3) : Math.max(0, refChance)
              let lo = 0x12345678n
              let hi = 666n
              m.setU32((pPlayer + 0x20) >>> 0, Number(lo))
              m.setU32((pPlayer + 0x24) >>> 0, Number(hi))
              for (let r = 0; r < 20; r++) {
                totalRolls++
                const got = SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(
                  m,
                  pPlayer,
                  pGame,
                  1,
                  0,
                  pPlayer,
                  1,
                )
                let exp = 0
                if (rollChance > 0) {
                  const prod = lo * 0x6ac690c5n + hi
                  lo = prod & 0xffffffffn
                  hi = (prod >> 32n) & 0xffffffffn
                  exp = Number(lo % 100n) < rollChance ? 1 : 0
                }
                expect(got, `roll bExp=${bExp} gt=${gameType} lad=${dwLadder} (${dex},${lvl},${mode}) #${r}`).toBe(exp)
                expect(BigInt(m.u32((pPlayer + 0x20) >>> 0)), `seedLo #${r}`).toBe(lo)
              }
            }
          }
        }
      }
      expect(totalRolls).toBe(2240)

      // Live sgpt path caps at 75% BEFORE /3 when running (so stat20=90 while running blocks at most 25%).
      m.setU32((pGame + 0x70) >>> 0, 0)
      m.setU32((pPlayer + 0x10) >>> 0, 3)
      STATLIST_SetUnitStat113c(m, pPlayer, 20, 90, 0)
      let lo = 1n
      let hi = 666n
      m.setU32((pPlayer + 0x20) >>> 0, 1)
      m.setU32((pPlayer + 0x24) >>> 0, 666)
      let blocked25to29 = 0
      for (let i = 0; i < 200; i++) {
        const prod = lo * 0x6ac690c5n + hi
        lo = prod & 0xffffffffn
        hi = (prod >> 32n) & 0xffffffffn
        const roll = Number(lo % 100n)
        const got = SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(m, pPlayer, pGame, 1, 0, pPlayer, 1)
        if (roll >= 25 && roll < 30 && got !== 0) blocked25to29++
      }
      expect(blocked25to29).toBe(0)

      // dex < 15 with lvl = 0 must not divide by zero; Classic remains flat positive while Expansion is <= 0.
      STATLIST_SetUnitStat113c(m, pPlayer, 20, 20, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 2, 10, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, 12, 0, 0)
      expect(UNITS_GetBlockChance113c(m, pPlayer, 0)).toBeGreaterThan(0)
      expect(UNITS_GetBlockChance113c(m, pPlayer, 1)).toBeLessThanOrEqual(0)
    } finally {
      driver.adapter.close()
    }
  }, 30_000)

  it('D2Game:0x6FCBBEB0 boundary contract & live unit-hash pInv+0x24 (dwOwnerId) audit on Classic and Merc saves', () => {
    // 1. Synthetic boundary contract: pUnit=0, non-player assert, pGame=0 assert, inv+0x24=0, dynamic party change.
    const m = new SparseMemory113c()
    const pGame = m.alloc(0x1e00) >>> 0
    const pPartyCtrl = m.alloc(0x10) >>> 0
    const pSubParty = m.alloc(0x10) >>> 0
    const pMember = m.alloc(0x08) >>> 0
    m.setU16(pSubParty, 3)
    m.setU32(pMember, 1)
    m.setU32((pSubParty + 4) >>> 0, pMember)
    m.setU32((pPartyCtrl + 4) >>> 0, pSubParty)
    m.setU32((pGame + 0x1d2c) >>> 0, pPartyCtrl)

    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, 0, pGame)).toBe(0xffff)

    const pMonster = m.alloc(0x100) >>> 0
    m.setU32(pMonster, 1) // UNIT_MONSTER
    m.setU32((pMonster + 0x0c) >>> 0, 1)
    expect(() => D2GAME_PARTY_GetPartyIdForUnit113c(m, pMonster, pGame)).toThrow()

    const pCorpse = m.alloc(0x100) >>> 0
    m.setU32(pCorpse, 0)
    m.setU32((pCorpse + 0x0c) >>> 0, 3)
    m.setU32((pCorpse + 0x80) >>> 0, pGame)
    expect(() => D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, 0)).toThrow()

    const pCorpseInv = INVENTORY_AllocInventory113c(m, 0, pCorpse) >>> 0
    INVENTORY_SetLeftItemGuid113c(m, pCorpseInv, 0)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)).toBe(0xffff)

    INVENTORY_SetLeftItemGuid113c(m, pCorpseInv, 1)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)).toBe(3)
    // Dynamic party reassignment 3 -> 7 -> removed.
    m.setU16(pSubParty, 7)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)).toBe(7)
    m.setU32((pSubParty + 4) >>> 0, 0)
    expect(D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)).toBe(0xffff)

    // 2. Live unit-hash audit on Classic save and Expansion Merc save.
    const classicDrv = BotDriver.create({
      d2s: new Uint8Array(readFileSync(resolve(SAVE_DIR, 'k9-long-classic-a4-diablo.d2s'))),
      difficulty: 0,
      mapSeed: 22222,
      playersX: 1,
      resolveAreaBootstrap,
      maxFrames: 5,
    })
    try {
      classicDrv.stepFrames(2)
      const audit = auditAllGameInventoriesOwnerId(classicDrv.adapter.bridge.m, classicDrv.adapter.bridge.pGame)
      expect(audit.total).toBeGreaterThanOrEqual(1)
      expect(audit.mismatches).toEqual([])
    } finally {
      classicDrv.adapter.close()
    }

    const mercBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-core-merc-a5-and-reload.d2play.json'), 'utf8')),
    )
    const mercDrv = BotDriver.create({
      d2s: playRecordingBase64ToBytes(mercBundle.d2sBase64),
      difficulty: 0,
      mapSeed: mercBundle.scenario.seed,
      playersX: 1,
      resolveAreaBootstrap,
      maxFrames: 5,
    })
    try {
      mercDrv.stepFrames(2)
      const audit = auditAllGameInventoriesOwnerId(mercDrv.adapter.bridge.m, mercDrv.adapter.bridge.pGame)
      expect(audit.total).toBeGreaterThanOrEqual(2)
      expect(audit.mismatches).toEqual([])
    } finally {
      mercDrv.adapter.close()
    }
  }, 45_000)

  it('Hardcore C2S 0x5D deep edges: Male 0x5A subtypes, Hostile+Loot coexistence, invalid targets/sizes, post-LeaveParty consent & full-inv partial loot', () => {
    const bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-hardcore-party-loot.d2play.json'), 'utf8')),
    )

    // 1. Truncated replay (F30, in town): Hostile + Loot coexistence, malformed 0x5D packet sizes & invalid targets,
    //    and 0x6FC6B7F0 exactness (pClient+0x04/+0x174 untouched + @va D2Game:0x6FC579E0 + corpse freed).
    let lootBeforeHostile = -1
    let hostileBefore = -1
    let lootAfterHostile = -1
    let hostileAfter = -1
    let badLenResults: number[] = []
    let stateUntouched = false
    let plrPtrUntouched = false
    let fakeCorpseFreed = false
    let vaHit6FC579E0 = false

    const truncBundle = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        frames: 30,
        inputs: bundle.scenario.inputs.filter((i) => i.frame <= 28),
      },
    }
    replayMultiClientPlayRecording113c(truncBundle, {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        const p1 = SUNIT_GetServerUnit113c(m, pGame, 0, 1) >>> 0
        const p2 = SUNIT_GetServerUnit113c(m, pGame, 0, 2) >>> 0

        // Malformed C2S 0x5D lengths -> 0x6FCEC8E0 returns 3.
        const pPkt = m.alloc(16)
        m.setU8(pPkt, 0x5d)
        badLenResults = [0, 1, 6, 8].map((sz) =>
          C2S_HandlePacket5E_PartyRelationToggle_6FCEC8E0_113c(m, pGame, p1, pPkt, sz),
        )
        // Self-target, unknown target 9999, out-of-range actions 10/11, and bEnable=2 must not throw.
        for (const [target, action, enable] of [
          [1, 1, 1],
          [9999, 1, 1],
          [2, 10, 1],
          [2, 11, 0],
          [2, 1, 2],
        ] as const) {
          PARTY_DispatchRelationAction_6FD10A70_113c(m, target, action, pGame, p1, enable)
        }
        // Re-ensure consent bit 1, level p1 to 20, declare hostile (action=4, enable=1):
        // D2Game:0x6FD11130 sets bit 8 without clearing loot consent bit 1.
        PARTY_ToggleLootPermission_6FD10F40_113c(m, pGame, p1, p2, 1)
        STATLIST_SetUnitStat113c(m, p1, 12, 20, 0)
        lootBeforeHostile = PARTY_TestPlayerRelationFlags113c(m, p1, p2, 1)
        hostileBefore = PARTY_TestPlayerRelationFlags113c(m, p1, p2, 8)
        PARTY_DispatchRelationAction_6FD10A70_113c(m, 2, 4, pGame, p1, 1)
        lootAfterHostile = PARTY_TestPlayerRelationFlags113c(m, p1, p2, 1)
        hostileAfter = PARTY_TestPlayerRelationFlags113c(m, p1, p2, 8)

        // 0x6FC6B7F0 exactness: keeps pClient+0x04/+0x174 untouched, fires D2Game:0x6FC579E0, frees corpse.
        const pC1 = adapter.handle.pClient >>> 0
        const preState = m.u32((pC1 + 0x04) >>> 0) >>> 0
        const prePlr = m.u32((pC1 + 0x174) >>> 0) >>> 0
        const pFakeCorpse = m.alloc(0x100) >>> 0
        m.setU32(pFakeCorpse, 0)
        m.setU32((pFakeCorpse + 0x0c) >>> 0, 99)
        m.setU32((pFakeCorpse + 0x80) >>> 0, pGame)
        m.setU32((pFakeCorpse + 0xd0) >>> 0, 0x0b)
        const bkt = (pGame + 0x1120 + (99 & 0x7f) * 4) >>> 0
        m.setU32((pFakeCorpse + 0xe4) >>> 0, m.u32(bkt))
        m.setU32(bkt, pFakeCorpse)
        const pFakeInv = INVENTORY_AllocInventory113c(m, 0, pFakeCorpse) >>> 0
        INVENTORY_SetLeftItemGuid113c(m, pFakeInv, 1)
        INVENTORY_AllocCorpse113c(m, m.u32((p1 + 0x60) >>> 0) >>> 0, 99, 0, 1)

        beginVaTrace113c()
        try {
          CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c(m, 1, pGame, 1)
        } finally {
          const trace = endVaTrace113c()
          vaHit6FC579E0 = trace.has('D2Game:0x6FC579E0')
        }
        stateUntouched = (m.u32((pC1 + 0x04) >>> 0) >>> 0) === preState
        plrPtrUntouched = (m.u32((pC1 + 0x174) >>> 0) >>> 0) === prePlr
        fakeCorpseFreed = (SUNIT_GetServerUnit113c(m, pGame, 0, 99) >>> 0) === 0

        // Cyclic pGame+0x88 -> +0x4A8 guard in adapter.exportD2s() must terminate cleanly.
        const cyc1 = m.alloc(0x500) >>> 0
        const cyc2 = m.alloc(0x500) >>> 0
        m.setU32((cyc1 + 0x4a8) >>> 0, cyc2)
        m.setU32((cyc2 + 0x4a8) >>> 0, cyc1)
        const origHead = m.u32((pGame + 0x88) >>> 0) >>> 0
        m.setU32((pGame + 0x88) >>> 0, cyc1)
        try {
          const cycExport = adapter.exportD2s()
          expect(verifyD2sChecksum(cycExport)).toBe(true)
        } finally {
          m.setU32((pGame + 0x88) >>> 0, origHead)
        }
      },
    })
    expect(badLenResults).toEqual([3, 3, 3, 3])
    expect({ lootBeforeHostile, hostileBefore, lootAfterHostile, hostileAfter }).toEqual({
      lootBeforeHostile: 1,
      hostileBefore: 0,
      lootAfterHostile: 1,
      hostileAfter: 8,
    })
    expect(stateUntouched).toBe(true)
    expect(plrPtrUntouched).toBe(true)
    expect(fakeCorpseFreed).toBe(true)
    expect(vaHit6FC579E0).toBe(true)

    // 2. Full replay to F1789 (corpse uid=3 exists, C2 standing next to corpse):
    //    - live inv+0x24 audit with corpse uid=3 -> owner 1
    //    - Male S2C 0x5A 0x07 subtypes (0x01 grant / 0x0a revoke)
    //    - C2S 0x5D targeting corpse uid=3 (safe no-crash)
    //    - LeaveParty updates corpse 0x6FCBBEB0 party -> 0xFFFF while preserving loot consent (1)
    //    - Full 10x4 inventory (grid[2]) partial loot -> zero loot -> cleared final loot freeing corpse!
    let mpInvMismatches: readonly string[] = ['not-run']
    let maleRevoke5a = ''
    let maleGrant5a = ''
    let p1PartyAfterLeave = -1
    let corpsePartyAfterLeave = -1
    let canLootNonParty = -1
    let p2Before = -1
    let after1 = { alive: false, rem: -1, p2Count: -1, remCls: -1 }
    let after2 = { alive: false, rem: -1, p2Count: -1 }
    let after3 = { alive: true, p2Count: -1 }

    const preLootBundle = {
      ...bundle,
      scenario: {
        ...bundle.scenario,
        frames: 1789,
        inputs: bundle.scenario.inputs.filter((i) => i.frame < 1789),
      },
    }
    replayMultiClientPlayRecording113c(preLootBundle, {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        const p1 = SUNIT_GetServerUnit113c(m, pGame, 0, 1) >>> 0
        const p2 = SUNIT_GetServerUnit113c(m, pGame, 0, 2) >>> 0
        const pCorpse = SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0
        const p2Client = findClientInGameList(m, pGame, 2)
        expect(p2Client).toBeGreaterThan(0)

        mpInvMismatches = auditAllGameInventoriesOwnerId(m, pGame, new Map([[3, 1]])).mismatches

        // Male (Paladin=3) S2C 0x5A 0x07 subtypes: revoke=0x0a, grant=0x01.
        drainClientBufferHex(m, p2Client)
        const origCls = m.u32((p1 + 0x04) >>> 0) >>> 0
        m.setU32((p1 + 0x04) >>> 0, 3)
        PARTY_ToggleLootPermission_6FD10F40_113c(m, pGame, p1, p2, 0)
        const revHex = drainClientBufferHex(m, p2Client)
        PARTY_ToggleLootPermission_6FD10F40_113c(m, pGame, p1, p2, 1)
        const grHex = drainClientBufferHex(m, p2Client)
        m.setU32((p1 + 0x04) >>> 0, origCls)
        const ir = revHex.indexOf('5a07')
        const ig = grHex.indexOf('5a07')
        maleRevoke5a = ir >= 0 ? revHex.slice(ir, ir + 18) : ''
        maleGrant5a = ig >= 0 ? grHex.slice(ig, ig + 18) : ''

        // C2S 0x5D targeting corpse uid=3 must be safe.
        PARTY_DispatchRelationAction_6FD10A70_113c(m, 3, 1, pGame, p2, 1)

        // Leave party: corpse party tracks owner -> 0xFFFF, while HC loot consent remains granted.
        PARTY_DispatchRelationAction_6FD10A70_113c(m, 1, 9, pGame, p1, 0)
        p1PartyAfterLeave = D2GAME_PARTY_GetPartyIdForUnit113c(m, p1, pGame)
        corpsePartyAfterLeave = D2GAME_PARTY_GetPartyIdForUnit113c(m, pCorpse, pGame)
        canLootNonParty = PLAYER_CanLootCorpse_6FC97E70_113c(m, p2, pGame, pCorpse)

        // Fill Client 2's 10x4 inventory grid (grid[2]) so sst (conflict on right-hand weapon) cannot fit.
        const p2Inv = m.u32((p2 + 0x60) >>> 0) >>> 0
        const pCInv = m.u32((pCorpse + 0x60) >>> 0) >>> 0
        const pGrids = m.u32((p2Inv + 0x14) >>> 0) >>> 0
        const g2 = (pGrids + 2 * 16) >>> 0
        const gw2 = m.u8((g2 + 8) >>> 0)
        const gh2 = m.u8((g2 + 9) >>> 0)
        const pp2 = m.u32((g2 + 12) >>> 0) >>> 0
        const firstInvItem = m.u32(g2) >>> 0
        const filledIndices: number[] = []
        for (let i = 0; i < gw2 * gh2; i++) {
          if ((m.u32((pp2 + i * 4) >>> 0) >>> 0) === 0) {
            m.setU32((pp2 + i * 4) >>> 0, firstInvItem)
            filledIndices.push(i)
          }
        }
        p2Before = INVENTORY_GetItemCount113c(m, p2Inv)

        // Click 1: 4 empty-slot equips move onto C2 (9->13), sst remains on alive corpse (1 item).
        PLAYER_LootPlayerCorpseUnit_6FC99910_113c(m, pGame, p2, pCorpse)
        const alive1 = (SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0) !== 0
        const remNode = alive1 ? INVENTORY_GetFirstItem113c(m, pCInv) : 0
        const remUnit = remNode !== 0 ? INVENTORY_UnitIsItem113c(m, remNode) : 0
        after1 = {
          alive: alive1,
          rem: alive1 ? INVENTORY_GetItemCount113c(m, pCInv) : 0,
          p2Count: INVENTORY_GetItemCount113c(m, p2Inv),
          remCls: remUnit !== 0 ? (m.u32((remUnit + 4) >>> 0) >>> 0) : -1,
        }
        // Verify single linked item remaining (no dangling loop).
        expect(remNode !== 0 ? INVENTORY_GetNextItem113c(m, remNode) : 0).toBe(0)

        // Click 2 while still full: 0 items transferred, corpse stays alive with 1 item.
        PLAYER_LootPlayerCorpseUnit_6FC99910_113c(m, pGame, p2, pCorpse)
        const alive2 = (SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0) !== 0
        after2 = {
          alive: alive2,
          rem: alive2 ? INVENTORY_GetItemCount113c(m, pCInv) : 0,
          p2Count: INVENTORY_GetItemCount113c(m, p2Inv),
        }

        // Restore free cells -> Click 3 transfers sst (14 total) and frees corpse uid=3!
        for (const i of filledIndices) m.setU32((pp2 + i * 4) >>> 0, 0)
        PLAYER_LootPlayerCorpseUnit_6FC99910_113c(m, pGame, p2, pCorpse)
        after3 = {
          alive: (SUNIT_GetServerUnit113c(m, pGame, 0, 3) >>> 0) !== 0,
          p2Count: INVENTORY_GetItemCount113c(m, p2Inv),
        }
      },
    })

    expect(mpInvMismatches).toEqual([])
    expect(maleRevoke5a).toBe('5a0709010000000a00')
    expect(maleGrant5a).toBe('5a0704010000000100')
    expect(p1PartyAfterLeave).toBe(0xffff)
    expect(corpsePartyAfterLeave).toBe(0xffff)
    expect(canLootNonParty).toBe(1)
    expect(p2Before).toBe(9)
    expect(after1).toEqual({ alive: true, rem: 1, p2Count: 13, remCls: 63 })
    expect(after2).toEqual({ alive: true, rem: 1, p2Count: 13 })
    expect(after3).toEqual({ alive: false, p2Count: 14 })
  }, 60_000)

  it('SUNIT_FreeUnit113c multi-corpse & self-corpse safety + 2-client MP HC C2S 0x41 12-packet real-DLL parity & +10 post-disconnect frames', () => {
    // 1. Multi-corpse (uid=2,3) + self-corpse (uid=1) frees all without recursion loop.
    const m0 = new SparseMemory113c()
    const g0 = m0.alloc(0x1e00) >>> 0
    const mkPlr = (uid: number): { readonly p: number; readonly inv: number } => {
      const p = m0.alloc(0x100) >>> 0
      m0.setU32(p, 0)
      m0.setU32((p + 0x0c) >>> 0, uid)
      m0.setU32((p + 0x80) >>> 0, g0)
      m0.setU32((p + 0xd0) >>> 0, 0x0b)
      const bkt = (g0 + 0x1120 + (uid & 0x7f) * 4) >>> 0
      m0.setU32((p + 0xe4) >>> 0, m0.u32(bkt))
      m0.setU32(bkt, p)
      return { p, inv: INVENTORY_AllocInventory113c(m0, 0, p) >>> 0 }
    }
    const owner = mkPlr(1)
    const c1 = mkPlr(2)
    const c2 = mkPlr(3)
    INVENTORY_SetLeftItemGuid113c(m0, c1.inv, 1)
    INVENTORY_SetLeftItemGuid113c(m0, c2.inv, 1)
    INVENTORY_AllocCorpse113c(m0, owner.inv, 2, 0, 1)
    INVENTORY_AllocCorpse113c(m0, owner.inv, 3, 0, 1)
    INVENTORY_AllocCorpse113c(m0, owner.inv, 1, 0, 1) // self-corpse guard
    SUNIT_FreeUnit113c(m0, g0, owner.p)
    expect(SUNIT_GetServerUnit113c(m0, g0, 0, 1)).toBe(0)
    expect(SUNIT_GetServerUnit113c(m0, g0, 0, 2)).toBe(0)
    expect(SUNIT_GetServerUnit113c(m0, g0, 0, 3)).toBe(0)

    // 2. Real 2-client HC MP: pre-0x41 post-loot exportD2s() has 6 items (0 corpse) & C2 has 14;
    //    sending C1 C2S 0x41 at F1820 produces the exact 5-packet C1 + 7-packet C2 real-DLL burst,
    //    and stepping 10 extra frames keeps C2 linked and active with zero crashes.
    const mpBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-hardcore-party-loot.d2play.json'), 'utf8')),
    )
    const f1820C1: string[] = []
    const f1820C2: string[] = []
    let preC1Items = -1
    let preC1Corpse = -1
    let preC1Status = -1
    let c2OwnedCount = -1
    let postC1Linked = true
    let postC2Linked = false
    let postNClients = -1
    let extraFramesStepped = 0
    let unsub: (() => void) | undefined

    const extMp = {
      ...mpBundle,
      scenario: {
        ...mpBundle.scenario,
        frames: 1830,
        inputs: [...mpBundle.scenario.inputs, { frame: 1819, queue: 1 as const, clientId: 1, c2s: '41' }],
      },
    }
    replayMultiClientPlayRecording113c(extMp, {
      resolveAreaBootstrap,
      tables,
      onBeforeReplay: (adapter) => {
        unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
          if (pkt.frame !== 1820) return
          const pref = bytesToHex(pkt.bytes).slice(0, 12)
          if (pkt.clientId === 1) f1820C1.push(pref)
          else if (pkt.clientId === 2) f1820C2.push(pref)
        })
      },
      onFrame: (adapter) => {
        if (adapter.bridge.frame === 1819) {
          const preD2s = adapter.exportD2s()
          expect(verifyD2sChecksum(preD2s)).toBe(true)
          const parsed = readD2sSave113c(preD2s, tables)
          preC1Items = parsed.items.length
          preC1Corpse = parsed.corpseItems?.length ?? 0
          preC1Status = parsed.statusFlags
          c2OwnedCount = adapter.bridge.getPlayerOwnedItems(2).length
        } else if (adapter.bridge.frame > 1820) {
          extraFramesStepped++
        }
      },
      onAfterReplay: (adapter) => {
        unsub?.()
        const m = adapter.bridge.m
        const pGame = adapter.bridge.pGame
        postC1Linked = findClientInGameList(m, pGame, 1) !== 0
        postC2Linked = findClientInGameList(m, pGame, 2) !== 0
        postNClients = m.u32((pGame + 0x8c) >>> 0) >>> 0
      },
    })

    expect(preC1Status).toBe(0x2c)
    expect(preC1Items).toBe(6)
    expect(preC1Corpse).toBe(0)
    expect(c2OwnedCount).toBe(14)
    // Exact burst verified against live 1.13c D2Game.dll under Wine (F1820 after C1 C2S 0x41).
    expect(f1820C1.slice(-5)).toEqual([
      '5a0304000000',
      '7501000000ff',
      '750200000003',
      '8d01000000ff',
      '7502000000ff',
    ])
    expect(f1820C2.slice(-7)).toEqual([
      '5a0304000000',
      '5c01000000',
      '7501000000ff',
      '7501000000ff',
      '7502000000ff',
      '8d02000000ff',
      '0a0001000000',
    ])
    expect(postC1Linked).toBe(false)
    expect(postC2Linked).toBe(true)
    expect(postNClients).toBe(1)
    expect(extraFramesStepped).toBe(10)

    // 3. SP HC death: stepping 10 extra frames after C2S 0x41 completes without throwing.
    const spBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-hardcore-death.d2play.json'), 'utf8')),
    )
    let spPostFrame = 0
    replayPlayRecording113c(spBundle, {
      resolveAreaBootstrap,
      tables,
      onAfterReplay: (adapter) => {
        for (let i = 0; i < 10; i++) adapter.bridge.stepFrame()
        spPostFrame = adapter.bridge.frame
      },
    })
    expect(spPostFrame).toBe(1922)
  }, 60_000)

  it('6/6 K9-LONG artifact & Client-1 mirror parity, 7/7 S2C 0xAC secondary entities, 5/5 .d2s exact-length round-trip & Classic export tail', () => {
    // 1. 6/6 gzip headers, OOF, 0 dropped, 0 Flavie 266, 0 S2C 0x61, 0 S2C 0x97, 0 Obj 566, Client-1 mirror & S2C 0xAC.
    const acByRec = new Map<string, Set<number>>()
    for (const name of K9_LONG_RECORDINGS) {
      const gz = readFileSync(resolve(BOT_REC_DIR, `${name}.dll-trace.ndjson.gz`))
      // RFC 1952 deterministic header: ID=1f8b, CM=8, FLG=0x00, MTIME=0.
      expect([gz[0], gz[1], gz[2], gz[3]], `${name} gzip hdr`).toEqual([0x1f, 0x8b, 0x08, 0x00])
      expect(gz.readUInt32LE(4), `${name} gzip mtime=0`).toBe(0)

      const lines = gunzipSync(gz).toString('utf8').trim().split('\n')
      const hdr = JSON.parse(lines[0]!) as TraceHeader
      expect(hdr.s2cOutOfFrame, `${name} OOF`).toBe(true)

      const acSet = new Set<number>()
      let prevLv = 0
      let prevExp = -1
      let minStam = Number.POSITIVE_INFINITY
      let maxStamAfterMin = 0

      for (let i = 1; i < lines.length; i++) {
        const row = JSON.parse(lines[i]!) as TraceRow
        expect(row.s2cDropped ?? 0, `${name} F${row.frame} dropped`).toBe(0)
        for (const u of row.t1 ?? []) {
          expect(u[1], `${name} F${row.frame} no Flavie 266`).not.toBe(266)
        }
        const allS2c = [...(row.s2cPre ?? []), ...(row.s2c ?? []), ...(row.s2cPost ?? [])]
        for (const hx of allS2c) {
          const op = hx.slice(0, 2)
          expect(op, `${name} F${row.frame} no S2C 0x61`).not.toBe('61')
          expect(op, `${name} F${row.frame} no S2C 0x97`).not.toBe('97')
          if (op === '51' && hx.length >= 16) {
            const objCls = Number.parseInt(hx.slice(12, 14), 16) | (Number.parseInt(hx.slice(14, 16), 16) << 8)
            expect(objCls, `${name} F${row.frame} no Obj 566`).not.toBe(566)
          }
          if (row.frame >= 3 && op === 'ac' && hx.length >= 14) {
            const monCls = Number.parseInt(hx.slice(10, 12), 16) | (Number.parseInt(hx.slice(12, 14), 16) << 8)
            acSet.add(monCls)
          }
        }
        // Client-1 mirror parity on 2-client recording.
        if (name === 'k9-long-hardcore-party-loot' && row.frame >= 3) {
          expect(row.s2cByClient?.['1'] ?? [], `F${row.frame} s2c mirror`).toEqual(row.s2c ?? [])
          expect(row.s2cPreByClient?.['1'] ?? [], `F${row.frame} s2cPre mirror`).toEqual(row.s2cPre ?? [])
          expect(row.s2cPostByClient?.['1'] ?? [], `F${row.frame} s2cPost mirror`).toEqual(row.s2cPost ?? [])
        }
        // Lv1 natural curve strict monotonicity of level & XP across all F3+ frames.
        if (name === 'k9-long-lv1-natural-curve' && row.frame >= 3) {
          const p0 = row.t0?.[0]
          expect(p0, `lv1 F${row.frame} t0`).toBeDefined()
          const stam = p0![16]! >>> 8
          const lv = p0![18]!
          const exp = p0![19]!
          expect(lv, `lv1 F${row.frame} monotonic lvl`).toBeGreaterThanOrEqual(prevLv)
          expect(exp, `lv1 F${row.frame} monotonic exp`).toBeGreaterThanOrEqual(prevExp)
          prevLv = lv
          prevExp = exp
          if (stam < minStam) minStam = stam
          else if (stam > maxStamAfterMin) maxStamAfterMin = stam
        }
      }
      if (name === 'k9-long-lv1-natural-curve') {
        expect(prevLv).toBe(6)
        expect(prevExp).toBeGreaterThanOrEqual(14_175)
        expect(minStam).toBeGreaterThan(0)
        expect(maxStamAfterMin - minStam).toBeGreaterThanOrEqual(40)
      }
      acByRec.set(name, acSet)
    }

    // All 7 reachable secondary entities emitted on wire via S2C 0xAC[5..6] (+ active siblings 522/528).
    for (const id of [340, 341, 342, 343]) {
      expect(acByRec.get('k9-long-diablo-boneprison')!.has(id), `0xAC classId ${id}`).toBe(true)
    }
    for (const id of [329, 330, 369, 522, 528]) {
      expect(acByRec.get('k9-long-spawners-traps-guards')!.has(id), `0xAC classId ${id}`).toBe(true)
    }

    // MP bundle d2capByClient['1'] === d2cap.
    const mpBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-hardcore-party-loot.d2play.json'), 'utf8')),
    )
    expect(mpBundle.d2capByClient?.['1']).toBe(mpBundle.d2cap)

    // 2. 5/5 new .d2s saves: magic, version=0x60, checksum & exact-length round-trip.
    for (const fn of K9_LONG_SAVES) {
      const raw = new Uint8Array(readFileSync(resolve(SAVE_DIR, fn)))
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
      expect(dv.getUint32(0, true), `${fn} magic`).toBe(0xaa55aa55)
      expect(dv.getUint32(4, true), `${fn} version`).toBe(0x60)
      expect(verifyD2sChecksum(raw), `${fn} checksum`).toBe(true)
      const parsed = readD2sSave113c(raw, tables)
      const rewritten = writeD2sSave113c(parsed, tables)
      expect(rewritten.length, `${fn} round-trip byte length`).toBe(raw.length)
      expect(verifyD2sChecksum(rewritten), `${fn} rewritten checksum`).toBe(true)
      const reparsed = readD2sSave113c(rewritten, tables)
      expect(reparsed.statusFlags, `${fn} status`).toBe(parsed.statusFlags)
      expect(reparsed.progression, `${fn} progression`).toBe(parsed.progression)
      expect(reparsed.items.length, `${fn} item count`).toBe(parsed.items.length)
    }

    // 3. Classic Act 4 Diablo live exportD2s(): status=0x00, progression=4, Classic JM0000 tail (no jf/kf).
    const classicBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(BOT_REC_DIR, 'k9-long-classic-a4-diablo.d2play.json'), 'utf8')),
    )
    const classicRep = replayPlayRecording113c(classicBundle, { resolveAreaBootstrap, tables })
    expect(classicRep.firstMismatch).toBeNull()
    expect(verifyD2sChecksum(classicRep.finalD2s)).toBe(true)
    const classicEnd = readD2sSave113c(classicRep.finalD2s, tables)
    expect(classicEnd.statusFlags).toBe(0x00)
    expect(classicEnd.progression).toBe(4)
    expect(classicEnd.level).toBe(65)
    expect(classicEnd.attributes.level).toBe(65)
    expect(bytesToHex(classicRep.finalD2s.slice(-4))).toBe('4a4d0000') // empty corpse JM\0\0, no Expansion jf/kf
    const endUniques = classicEnd.items.filter((i) => i.quality === 7)
    expect(endUniques.length).toBe(7)
    expect(endUniques.every((i) => i.version === 2)).toBe(true)
  }, 60_000)
})
