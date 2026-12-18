/**
 * Decode a raw S2C capture written by `gsclient.py` (records of `f64 seconds, u32 length, bytes`)
 * into one line per D2GS packet, followed by an opcode histogram.
 *
 * Usage: npx tsx tools/oracle/realm-probe/decode-s2c.ts <capture.s2c.bin>
 */
import { readFileSync } from 'node:fs'

import { D2gsS2cFramer } from '../../../src/netproto/index.ts'

const path = process.argv[2]
if (path === undefined) {
  console.error('usage: npx tsx tools/oracle/realm-probe/decode-s2c.ts <capture.s2c.bin>')
  process.exit(2)
}

const buf = readFileSync(path)
const framer = new D2gsS2cFramer()
const histogram = new Map<number, number>()
const hex2 = (n: number): string => n.toString(16).padStart(2, '0')

let off = 0
while (off + 12 <= buf.length) {
  const seconds = buf.readDoubleLE(off)
  const length = buf.readUInt32LE(off + 8)
  const chunk = buf.subarray(off + 12, off + 12 + length)
  off += 12 + length
  for (const packet of framer.push(new Uint8Array(chunk))) {
    histogram.set(packet.packetId, (histogram.get(packet.packetId) ?? 0) + 1)
    const hex = Buffer.from(packet.bytes).toString('hex')
    const shown = hex.length > 96 ? `${hex.slice(0, 96)}…` : hex
    console.log(`${seconds.toFixed(3)} 0x${hex2(packet.packetId)} len=${String(packet.bytes.length)} ${shown}`)
  }
}

const summary = [...histogram.entries()]
  .sort((a, b) => a[0] - b[0])
  .map(([id, count]) => `0x${hex2(id)}x${String(count)}`)
  .join(' ')
console.log(`HIST ${summary}`)
