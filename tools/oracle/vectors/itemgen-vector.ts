import { createHash } from 'node:crypto'
import {
  evaluateItemgenVector113c,
  type ItemGenVectorInput113c,
  type ItemGenVectorOutput113c,
} from '../../../src/d2kern-113c/game/k2-d2tv-evaluators-113c.ts'
import {
  type CopyOnWritePageMemory113c,
  createK2DatatblsMemory113c,
} from './monspawn-vector.ts'
import { parseVectorHeader, type VectorHeader } from './vector-format.ts'

export const ITEMGEN_INPUT_BYTES = 44
export const ITEMGEN_OUTPUT_BYTES = 156
export const ITEMGEN_RECORD_SIZE = 200

const ZERO_SHA256 = '0'.repeat(64)

export interface ItemGenVectorRecord
  extends ItemGenVectorInput113c,
    Omit<ItemGenVectorOutput113c, 'bitstream' | 'dropSeqStream'> {
  readonly index: number
  readonly bitstreamSha256: string
  readonly dropSeqSha256: string
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function parseItemGenVectors(rawBuffer: Uint8Array): {
  header: VectorHeader
  records: ItemGenVectorRecord[]
} {
  const header = parseVectorHeader(rawBuffer)
  if (header.kind !== 'ITEMGEN') {
    throw new Error(`Expected D2TV kind 'ITEMGEN', got '${header.kind}'`)
  }
  if (header.recordSize !== ITEMGEN_RECORD_SIZE) {
    throw new Error(`Expected ITEMGEN recordSize ${ITEMGEN_RECORD_SIZE}, got ${header.recordSize}`)
  }
  const view = new DataView(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength)
  const records: ItemGenVectorRecord[] = []
  let off = 32
  for (let i = 0; i < header.recordCount; i++) {
    records.push({
      index: i,
      // Inputs (+0 .. +43)
      mode: rawBuffer[off + 0]!,
      difficulty: rawBuffer[off + 1]!,
      bExpansion: rawBuffer[off + 2]!,
      ilvl: rawBuffer[off + 3]!,
      gameSeedLo: view.getUint32(off + 4, true),
      gameSeedHi: view.getUint32(off + 8, true),
      auxSeedLo: view.getUint32(off + 12, true),
      auxSeedHi: view.getUint32(off + 16, true),
      targetId: view.getUint16(off + 20, true),
      itemFormat: view.getUint16(off + 22, true),
      quality: rawBuffer[off + 24]!,
      dropFlags: rawBuffer[off + 25]!,
      uniqueSetIdx: view.getUint16(off + 26, true),
      mfBonus: view.getUint16(off + 28, true),
      goldFind: view.getInt16(off + 30, true),
      nPartyFactor: rawBuffer[off + 32]!,
      maxDrops: rawBuffer[off + 33]!,
      presetQty: view.getUint16(off + 34, true),
      presetDur: view.getUint16(off + 36, true),
      presetMaxDur: view.getUint16(off + 38, true),
      presetFlags: view.getUint32(off + 40, true),
      // Outputs (+44 .. +199)
      createdCount: rawBuffer[off + 44]!,
      finalQuality: rawBuffer[off + 45]!,
      sockets: rawBuffer[off + 46]!,
      itemMode: rawBuffer[off + 47]!,
      firstItemId: view.getUint16(off + 48, true),
      firstIlvl: view.getUint16(off + 50, true),
      itemFlags: view.getUint32(off + 52, true),
      fileIndex: view.getInt32(off + 56, true),
      magicPrefix: [
        view.getUint16(off + 60, true),
        view.getUint16(off + 62, true),
        view.getUint16(off + 64, true),
      ],
      magicSuffix: [
        view.getUint16(off + 66, true),
        view.getUint16(off + 68, true),
        view.getUint16(off + 70, true),
      ],
      rarePrefix: view.getUint16(off + 72, true),
      rareSuffix: view.getUint16(off + 74, true),
      autoAffix: view.getUint16(off + 76, true),
      defense: view.getInt16(off + 78, true),
      durability: view.getInt16(off + 80, true),
      maxDurability: view.getInt16(off + 82, true),
      minDamage: view.getInt16(off + 84, true),
      maxDamage: view.getInt16(off + 86, true),
      secMinDamage: view.getInt16(off + 88, true),
      secMaxDamage: view.getInt16(off + 90, true),
      goldOrQty: view.getInt32(off + 92, true),
      posX: view.getUint16(off + 96, true),
      posY: view.getUint16(off + 98, true),
      bitstreamBytes: view.getUint16(off + 100, true),
      totalBitstreamBytes: view.getUint16(off + 102, true),
      outGameSeedLo: view.getUint32(off + 104, true),
      outGameSeedHi: view.getUint32(off + 108, true),
      outDropperSeedLo: view.getUint32(off + 112, true),
      outDropperSeedHi: view.getUint32(off + 116, true),
      outUnitSeedLo: view.getUint32(off + 120, true),
      outUnitSeedHi: view.getUint32(off + 124, true),
      outItemSeedLo: view.getUint32(off + 128, true),
      outItemSeedHi: view.getUint32(off + 132, true),
      bitstreamSha256: bytesToHex(rawBuffer.subarray(off + 136, off + 168)),
      dropSeqSha256: bytesToHex(rawBuffer.subarray(off + 168, off + 200)),
    })
    off += ITEMGEN_RECORD_SIZE
  }
  return { header, records }
}

export const readItemgenVectors = parseItemGenVectors

export interface ItemGenMismatch {
  readonly index: number
  readonly field: string
  readonly expected: number | string
  readonly actual: number | string
  readonly record: ItemGenVectorRecord
}

export function verifyItemGenVectors(
  rawBuffer: Uint8Array,
  mem?: CopyOnWritePageMemory113c,
): {
  header: VectorHeader
  totalRecords: number
  mismatches: ItemGenMismatch[]
} {
  const { header, records } = parseItemGenVectors(rawBuffer)
  const m = mem ?? createK2DatatblsMemory113c()
  const mismatches: ItemGenMismatch[] = []

  const check = (
    rec: ItemGenVectorRecord,
    field: string,
    expected: number | string,
    actual: number | string,
  ) => {
    if (expected !== actual) {
      mismatches.push({ index: rec.index, field, expected, actual, record: rec })
    }
  }

  for (const rec of records) {
    m.resetOverlay()
    const out = evaluateItemgenVector113c(m, rec)
    const actualBitSha =
      out.createdCount > 0
        ? createHash('sha256').update(out.bitstream).digest('hex')
        : ZERO_SHA256
    const actualSeqSha = createHash('sha256').update(out.dropSeqStream).digest('hex')

    check(rec, 'createdCount', rec.createdCount, out.createdCount)
    check(rec, 'finalQuality', rec.finalQuality, out.finalQuality)
    check(rec, 'sockets', rec.sockets, out.sockets)
    check(rec, 'itemMode', rec.itemMode, out.itemMode)
    check(rec, 'firstItemId', rec.firstItemId, out.firstItemId)
    check(rec, 'firstIlvl', rec.firstIlvl, out.firstIlvl)
    check(rec, 'itemFlags', rec.itemFlags, out.itemFlags)
    check(rec, 'fileIndex', rec.fileIndex, out.fileIndex)
    check(rec, 'magicPrefix', rec.magicPrefix.join(','), out.magicPrefix.join(','))
    check(rec, 'magicSuffix', rec.magicSuffix.join(','), out.magicSuffix.join(','))
    check(rec, 'rarePrefix', rec.rarePrefix, out.rarePrefix)
    check(rec, 'rareSuffix', rec.rareSuffix, out.rareSuffix)
    check(rec, 'autoAffix', rec.autoAffix, out.autoAffix)
    check(rec, 'defense', rec.defense, out.defense)
    check(rec, 'durability', rec.durability, out.durability)
    check(rec, 'maxDurability', rec.maxDurability, out.maxDurability)
    check(rec, 'minDamage', rec.minDamage, out.minDamage)
    check(rec, 'maxDamage', rec.maxDamage, out.maxDamage)
    check(rec, 'secMinDamage', rec.secMinDamage, out.secMinDamage)
    check(rec, 'secMaxDamage', rec.secMaxDamage, out.secMaxDamage)
    check(rec, 'goldOrQty', rec.goldOrQty, out.goldOrQty)
    check(rec, 'posX', rec.posX, out.posX)
    check(rec, 'posY', rec.posY, out.posY)
    check(rec, 'bitstreamBytes', rec.bitstreamBytes, out.bitstreamBytes)
    check(rec, 'totalBitstreamBytes', rec.totalBitstreamBytes, out.totalBitstreamBytes)
    check(rec, 'outGameSeedLo', rec.outGameSeedLo, out.outGameSeedLo)
    check(rec, 'outGameSeedHi', rec.outGameSeedHi, out.outGameSeedHi)
    check(rec, 'outDropperSeedLo', rec.outDropperSeedLo, out.outDropperSeedLo)
    check(rec, 'outDropperSeedHi', rec.outDropperSeedHi, out.outDropperSeedHi)
    check(rec, 'outUnitSeedLo', rec.outUnitSeedLo, out.outUnitSeedLo)
    check(rec, 'outUnitSeedHi', rec.outUnitSeedHi, out.outUnitSeedHi)
    check(rec, 'outItemSeedLo', rec.outItemSeedLo, out.outItemSeedLo)
    check(rec, 'outItemSeedHi', rec.outItemSeedHi, out.outItemSeedHi)
    check(rec, 'bitstreamSha256', rec.bitstreamSha256, actualBitSha)
    check(rec, 'dropSeqSha256', rec.dropSeqSha256, actualSeqSha)
  }

  return { header, totalRecords: records.length, mismatches }
}

export const verifyItemgenVectors = verifyItemGenVectors
