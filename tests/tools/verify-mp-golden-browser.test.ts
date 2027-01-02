import { deflateSync, inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  FORBIDDEN_PNG_METADATA_CHUNKS,
  stripPngMetadataChunks,
} from '../../tools/verify-mp-golden-browser.ts'

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const lenBuf = Buffer.alloc(4)
  lenBuf.writeUInt32BE(data.byteLength, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf])
}

interface ParsedPngChunk {
  readonly type: string
  readonly data: Buffer
  readonly storedCrc: number
  readonly computedCrc: number
}

function parsePngChunks(buf: Buffer): ParsedPngChunk[] {
  expect(buf.byteLength).toBeGreaterThanOrEqual(8)
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE)).toBe(true)
  const chunks: ParsedPngChunk[] = []
  let offset = 8
  while (offset < buf.byteLength) {
    expect(offset + 12).toBeLessThanOrEqual(buf.byteLength)
    const dataLen = buf.readUInt32BE(offset)
    const chunkEnd = offset + 12 + dataLen
    expect(chunkEnd).toBeLessThanOrEqual(buf.byteLength)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + dataLen)
    const storedCrc = buf.readUInt32BE(offset + 8 + dataLen)
    const computedCrc = crc32(buf.subarray(offset + 4, offset + 8 + dataLen))
    chunks.push({ type, data, storedCrc, computedCrc })
    offset = chunkEnd
  }
  expect(offset).toBe(buf.byteLength)
  return chunks
}

function buildMinimalIhdr(): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(1, 0)
  ihdr.writeUInt32BE(1, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return ihdr
}

describe('verify-mp-golden-browser PNG metadata sanitization', () => {
  it('registers all required text, EXIF, and C2PA chunk types as forbidden', () => {
    for (const chunkType of ['tEXt', 'iTXt', 'zTXt', 'eXIf', 'caBX', 'c2pa']) {
      expect(FORBIDDEN_PNG_METADATA_CHUNKS.has(chunkType)).toBe(true)
    }
  })

  it('strips tEXt, iTXt, zTXt, eXIf, caBX (C2PA JUMBF), and c2pa while preserving IHDR/IDAT/IEND and CRC32', () => {
    const rawScanline = Buffer.from([0, 0x20, 0x40, 0x80, 0xff])
    const ihdrData = buildMinimalIhdr()
    const idatData = deflateSync(rawScanline)

    const dirtyPng = Buffer.concat([
      PNG_SIGNATURE,
      makePngChunk('IHDR', ihdrData),
      makePngChunk('tEXt', Buffer.from('Software\0SyntheticTest')),
      makePngChunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<xmp/>')),
      makePngChunk('zTXt', Buffer.concat([Buffer.from('Comment\0\0'), deflateSync(Buffer.from('hidden-note'))])),
      makePngChunk('eXIf', Buffer.from('MM\x00\x2a\x00\x00\x00\x08')),
      makePngChunk('caBX', Buffer.from('jumb\x00\x00\x00\x10c2pa.manifest')),
      makePngChunk('c2pa', Buffer.from('c2pa-legacy-payload')),
      makePngChunk('IDAT', idatData),
      makePngChunk('IEND', Buffer.alloc(0)),
    ])

    const cleaned = stripPngMetadataChunks(dirtyPng)
    const chunks = parsePngChunks(cleaned)

    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'IDAT', 'IEND'])
    for (const chunk of chunks) {
      expect(chunk.storedCrc).toBe(chunk.computedCrc)
    }
    expect(chunks[0]!.data.equals(ihdrData)).toBe(true)
    expect(inflateSync(chunks[1]!.data).equals(rawScanline)).toBe(true)
    expect(chunks[2]!.data.byteLength).toBe(0)
    expect(stripPngMetadataChunks(cleaned).equals(cleaned)).toBe(true)
  })

  it('preserves standard non-metadata ancillary chunks (sRGB, pHYs) untouched', () => {
    const ihdrData = buildMinimalIhdr()
    const idatData = deflateSync(Buffer.from([0, 1, 2, 3, 255]))
    const physData = Buffer.alloc(9)
    physData.writeUInt32BE(2835, 0)
    physData.writeUInt32BE(2835, 4)
    physData[8] = 1

    const cleanPng = Buffer.concat([
      PNG_SIGNATURE,
      makePngChunk('IHDR', ihdrData),
      makePngChunk('sRGB', Buffer.from([0])),
      makePngChunk('pHYs', physData),
      makePngChunk('IDAT', idatData),
      makePngChunk('IEND', Buffer.alloc(0)),
    ])

    const output = stripPngMetadataChunks(cleanPng)
    expect(output.equals(cleanPng)).toBe(true)
    const chunks = parsePngChunks(output)
    expect(chunks.map((c) => c.type)).toEqual(['IHDR', 'sRGB', 'pHYs', 'IDAT', 'IEND'])
    for (const chunk of chunks) {
      expect(chunk.storedCrc).toBe(chunk.computedCrc)
    }
  })

  it('fails closed on invalid PNG signatures and truncated chunks', () => {
    expect(() => stripPngMetadataChunks(Buffer.alloc(0))).toThrow(/Invalid PNG buffer/)
    expect(() => stripPngMetadataChunks(Buffer.from('not-a-png-file'))).toThrow(/Invalid PNG buffer/)

    const truncatedHeader = Buffer.concat([PNG_SIGNATURE, Buffer.from([0x00, 0x00, 0x00, 0x0d, 0x49])])
    expect(() => stripPngMetadataChunks(truncatedHeader)).toThrow(/Truncated PNG chunk header/)

    const validChunk = makePngChunk('IHDR', buildMinimalIhdr())
    const truncatedBody = Buffer.concat([PNG_SIGNATURE, validChunk.subarray(0, validChunk.byteLength - 3)])
    expect(() => stripPngMetadataChunks(truncatedBody)).toThrow(/Truncated PNG chunk IHDR/)
  })
})
