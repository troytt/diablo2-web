import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  iterGzipNdjsonLines,
  iterNdjsonLines,
  readGzipBufferSync,
} from '../../../tools/oracle/lib/ndjson-gzip-lines.ts'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Reference splitter matching `.toString('utf8').split('\n')` with optional trailing `\r` strip. */
function referenceSplitLines(text: string): string[] {
  return text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
}

describe('ndjson-gzip-lines (readGzipBufferSync, iterNdjsonLines, iterGzipNdjsonLines)', () => {
  const lineEndingCases: readonly {
    readonly label: string
    readonly payload: string
    readonly expected: readonly string[]
  }[] = [
    {
      label: 'LF with trailing newline',
      payload: '{"frame":1}\n{"frame":2}\n{"frame":3}\n',
      expected: ['{"frame":1}', '{"frame":2}', '{"frame":3}', ''],
    },
    {
      label: 'LF without trailing newline',
      payload: '{"frame":1}\n{"frame":2}',
      expected: ['{"frame":1}', '{"frame":2}'],
    },
    {
      label: 'CRLF with trailing newline',
      payload: '{"frame":1}\r\n{"frame":2}\r\n',
      expected: ['{"frame":1}', '{"frame":2}', ''],
    },
    {
      label: 'CRLF without trailing newline',
      payload: '{"frame":1}\r\n{"frame":2}',
      expected: ['{"frame":1}', '{"frame":2}'],
    },
    {
      label: 'mixed LF and CRLF endings',
      payload: 'alpha\r\nbeta\ngamma\r\ndelta',
      expected: ['alpha', 'beta', 'gamma', 'delta'],
    },
    {
      label: 'trailing lone CR without LF',
      payload: 'alpha\nbeta\r',
      expected: ['alpha', 'beta'],
    },
    {
      label: 'empty payload',
      payload: '',
      expected: [''],
    },
    {
      label: 'single LF blank line',
      payload: '\n',
      expected: ['', ''],
    },
    {
      label: 'single CRLF blank line',
      payload: '\r\n',
      expected: ['', ''],
    },
    {
      label: 'consecutive empty and whitespace-only lines',
      payload: 'line1\n\n   \n\t\r\n\r\nline2\n',
      expected: ['line1', '', '   ', '\t', '', 'line2', ''],
    },
    {
      label: 'single line with no newline at all',
      payload: '{"schema":"d2oracle/1"}',
      expected: ['{"schema":"d2oracle/1"}'],
    },
  ]

  it('matches deterministic reference splitting across string, Buffer, and Uint8Array for LF, CRLF, blank lines, and missing trailing newlines', () => {
    for (const tc of lineEndingCases) {
      const buf = Buffer.from(tc.payload, 'utf8')
      const expectedRef = referenceSplitLines(buf.toString('utf8'))
      expect(expectedRef, `${tc.label}: reference`).toEqual(tc.expected)

      // 1. string source
      expect([...iterNdjsonLines(tc.payload)], `${tc.label}: string`).toEqual(tc.expected)

      // 2. Buffer source
      expect([...iterNdjsonLines(buf)], `${tc.label}: Buffer`).toEqual(tc.expected)

      // 3. Plain Uint8Array view with non-zero byteOffset and surrounding sentinel bytes
      const sentinelPrefix = Buffer.from('PREFIX\nIGNORE\n', 'utf8')
      const sentinelSuffix = Buffer.from('\nSUFFIX\nIGNORE', 'utf8')
      const combined = Buffer.concat([sentinelPrefix, buf, sentinelSuffix])
      const slicedView = new Uint8Array(
        combined.buffer,
        combined.byteOffset + sentinelPrefix.byteLength,
        buf.byteLength,
      )
      expect(Buffer.isBuffer(slicedView)).toBe(false)
      expect([...iterNdjsonLines(slicedView)], `${tc.label}: sliced Uint8Array`).toEqual(
        tc.expected,
      )

      // Exact parity against `.toString('utf8').split('\n')` for pure-LF payloads
      if (!tc.payload.includes('\r')) {
        expect([...iterNdjsonLines(buf)], `${tc.label}: pure-LF split parity`).toEqual(
          buf.toString('utf8').split('\n'),
        )
      }
    }
  })

  it('yields lines cleanly from Iterable<string> sources (arrays and custom generators)', () => {
    const arr = ['{"schema":"d2oracle/1"}', '{"frame":3}', '']
    expect([...iterNdjsonLines(arr)]).toEqual(arr)

    function* customGen(): Generator<string, void, undefined> {
      yield '{"frame":10}'
      yield ''
      yield '{"frame":11}'
    }
    expect([...iterNdjsonLines(customGen())]).toEqual(['{"frame":10}', '', '{"frame":11}'])
  })

  it('preserves multi-byte UTF-8 characters split across 4 KiB, 16 KiB, and 64 KiB byte boundaries without corruption', () => {
    // 2-byte ('é' = C3 A9), 3-byte CJK ('关' = E5 85 B3), 4-byte emoji ('🔥' = F0 9F 94 A5).
    // Position multi-byte sequences so individual code points straddle 4096, 16384, and 65536 byte offsets.
    const multiByteToken = 'éЖ中文关卡覆盖🔥⚔️'
    const lines: string[] = []
    let byteCursor = 0
    const targetBoundaries = [4096, 16384, 65536]

    for (const boundary of targetBoundaries) {
      // Pad with ASCII lines until right before `boundary`, then straddle a multi-byte char across it.
      while (byteCursor + 64 < boundary) {
        const padLine = JSON.stringify({ pad: lines.length, body: 'a'.repeat(40) })
        lines.push(padLine)
        byteCursor += Buffer.byteLength(padLine, 'utf8') + 1
      }
      const remainingToBoundary = Math.max(0, boundary - byteCursor)
      // Place 3-byte and 4-byte characters right across the boundary byte index.
      const prefixLen = Math.max(0, remainingToBoundary - 2)
      const straddleLine = JSON.stringify({
        boundary,
        tag: `${'x'.repeat(prefixLen)}${multiByteToken}${'y'.repeat(16)}`,
      })
      lines.push(straddleLine)
      byteCursor += Buffer.byteLength(straddleLine, 'utf8') + 1
    }

    // Also include a single long line (> 72 KiB) densely packed with 2/3/4-byte UTF-8 sequences.
    const longUtf8Line = JSON.stringify({
      longLine: true,
      payload: multiByteToken.repeat(3000),
    })
    expect(Buffer.byteLength(longUtf8Line, 'utf8')).toBeGreaterThan(72 * 1024)
    lines.push(longUtf8Line)

    const lfPayload = `${lines.join('\n')}\n`
    const lfBuf = Buffer.from(lfPayload, 'utf8')
    expect(lfBuf.byteLength).toBeGreaterThan(130 * 1024)

    const expectedLf = lfBuf.toString('utf8').split('\n')
    const fromBuf = [...iterNdjsonLines(lfBuf)]
    const fromStr = [...iterNdjsonLines(lfPayload)]
    const fromUint8 = [
      ...iterNdjsonLines(new Uint8Array(lfBuf.buffer, lfBuf.byteOffset, lfBuf.byteLength)),
    ]

    expect(fromBuf).toEqual(expectedLf)
    expect(fromStr).toEqual(expectedLf)
    expect(fromUint8).toEqual(expectedLf)

    // Verify zero UTF-8 replacement characters (U+FFFD) and exact JSON round-trip on every non-empty line.
    for (const line of fromBuf) {
      expect(line).not.toContain('\uFFFD')
      if (line.length > 0) {
        expect(() => JSON.parse(line)).not.toThrow()
      }
    }
    const parsedLong = JSON.parse(fromBuf[fromBuf.length - 2]!) as {
      longLine: boolean
      payload: string
    }
    expect(parsedLong.longLine).toBe(true)
    expect(parsedLong.payload).toBe(multiByteToken.repeat(3000))
  })

  it('readGzipBufferSync and iterGzipNdjsonLines match gunzipSync().toString("utf8").split("\\n") deterministically on disk', () => {
    const dir = makeTempDir('ndjson-gzip-lines-')

    // 1. Realistic d2oracle/1 LF gzipped trace with blank lines and multi-byte UTF-8 notes
    const lfLines = [
      JSON.stringify({ schema: 'd2oracle/1', source: 'oracle', initSeed: 42, clients: 2 }),
      JSON.stringify({
        frame: 3,
        t0: [
          [1, 0, 5, 5000, 4500, 1, 2, 1],
          [2, 6, 5, 5005, 4505, 1, 2, 1],
        ],
        note: '普通/噩梦/地狱🔥',
      }),
      '',
      JSON.stringify({ frame: 4, t0: [[1, 0, 5, 5002, 4501, 1, 2, 2]], s2c: ['9500'] }),
    ]
    const lfRaw = Buffer.from(`${lfLines.join('\n')}\n`, 'utf8')
    const lfPath = join(dir, 'sample-lf.dll-trace.ndjson.gz')
    writeFileSync(lfPath, gzipSync(lfRaw))

    const decompressed = readGzipBufferSync(lfPath)
    expect(Buffer.isBuffer(decompressed)).toBe(true)
    expect(decompressed.equals(lfRaw)).toBe(true)
    expect([...iterGzipNdjsonLines(lfPath)]).toEqual(
      gunzipSync(readFileSync(lfPath)).toString('utf8').split('\n'),
    )

    // 2. CRLF gzipped trace without trailing newline
    const crlfRaw = Buffer.from(lfLines.join('\r\n'), 'utf8')
    const crlfPath = join(dir, 'sample-crlf-no-eol.dll-trace.ndjson.gz')
    writeFileSync(crlfPath, gzipSync(crlfRaw))

    expect(readGzipBufferSync(crlfPath).equals(crlfRaw)).toBe(true)
    expect([...iterGzipNdjsonLines(crlfPath)]).toEqual(lfLines)

    // 3. Empty gzipped file
    const emptyPath = join(dir, 'empty.ndjson.gz')
    writeFileSync(emptyPath, gzipSync(Buffer.alloc(0)))
    expect(readGzipBufferSync(emptyPath).byteLength).toBe(0)
    expect([...iterGzipNdjsonLines(emptyPath)]).toEqual([''])
  })

  it('iterNdjsonLines on a Buffer never invokes whole-buffer toString (avoids V8 512 MiB ERR_STRING_TOO_LONG)', () => {
    const payload = [
      '{"schema":"d2oracle/1","clients":1}',
      '{"frame":3,"t0":[[1,0,5,100,100,1,2,1]]}',
      '{"frame":4,"t0":[[1,0,5,101,100,1,2,1]]}',
    ].join('\n')
    const buf = Buffer.from(`${payload}\n`, 'utf8')
    const wholeBufToStringSpy = vi.spyOn(buf, 'toString')
    try {
      const lines = [...iterNdjsonLines(buf)]
      expect(lines).toEqual([
        '{"schema":"d2oracle/1","clients":1}',
        '{"frame":3,"t0":[[1,0,5,100,100,1,2,1]]}',
        '{"frame":4,"t0":[[1,0,5,101,100,1,2,1]]}',
        '',
      ])
      expect(wholeBufToStringSpy).not.toHaveBeenCalled()
    } finally {
      wholeBufToStringSpy.mockRestore()
    }
  })
})
