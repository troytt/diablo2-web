/**
 * Buffer-chunked NDJSON / gzipped-NDJSON line reader for `d2oracle/1` traces.
 *
 * Avoids V8's `512 MiB` (`0x1fffffe8`) maximum string length ceiling (`ERR_STRING_TOO_LONG`)
 * that crashes `gunzipSync(readFileSync(path)).toString('utf8')` on long multi-act traces,
 * and avoids materializing a whole-file `string[]` array via `.split('\n')`.
 */

import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

/** Accepted line sources for trace parsers, preserving backward compatibility with `string`. */
export type NdjsonLineSource = string | Buffer | Uint8Array | Iterable<string>

const BYTE_LF = 0x0a
const BYTE_CR = 0x0d

/**
 * Synchronously read and gunzip a `.ndjson.gz` file into a raw `Buffer` without decoding
 * the entire payload into a single UTF-8 string.
 */
export function readGzipBufferSync(gzPath: string): Buffer {
  return gunzipSync(readFileSync(gzPath))
}

/**
 * Iterate `\n`-delimited lines from a `string`, `Buffer`, `Uint8Array`, or `Iterable<string>`.
 *
 * - For `Buffer` / `Uint8Array`, slices directly between `0x0A` byte boundaries and decodes one
 *   line at a time (`subarray(start, end).toString('utf8')`), never creating a whole-file string.
 * - For `string`, scans `indexOf('\n', offset)` sequentially without allocating a `split('\n')` array.
 * - Strips an optional trailing `\r` (`0x0D`) before `\n`.
 */
export function* iterNdjsonLines(source: NdjsonLineSource): Generator<string, void, undefined> {
  if (typeof source === 'string') {
    let start = 0
    const len = source.length
    while (start <= len) {
      const nl = source.indexOf('\n', start)
      if (nl < 0) {
        const end = len > start && source.charCodeAt(len - 1) === BYTE_CR ? len - 1 : len
        yield source.slice(start, end)
        return
      }
      const end = nl > start && source.charCodeAt(nl - 1) === BYTE_CR ? nl - 1 : nl
      yield source.slice(start, end)
      start = nl + 1
    }
    return
  }

  if (source instanceof Uint8Array) {
    const buf = Buffer.isBuffer(source)
      ? source
      : Buffer.from(source.buffer, source.byteOffset, source.byteLength)
    let start = 0
    const len = buf.byteLength
    while (start <= len) {
      const nl = buf.indexOf(BYTE_LF, start)
      if (nl < 0) {
        const end = len > start && buf[len - 1] === BYTE_CR ? len - 1 : len
        yield buf.subarray(start, end).toString('utf8')
        return
      }
      const end = nl > start && buf[nl - 1] === BYTE_CR ? nl - 1 : nl
      yield buf.subarray(start, end).toString('utf8')
      start = nl + 1
    }
    return
  }

  for (const line of source) {
    yield line
  }
}

/**
 * Convenience generator yielding UTF-8 lines directly from a `.ndjson.gz` file on disk
 * without converting the whole decompressed buffer to a single UTF-8 string.
 */
export function iterGzipNdjsonLines(gzPath: string): Generator<string, void, undefined> {
  return iterNdjsonLines(readGzipBufferSync(gzPath))
}
