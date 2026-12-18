/**
 * `#2098` (`[K9-4]`) Gate 2 challenger FINDING (expected RED on `890bb074`): the real DLL's
 * Frame-2 `s2cPre` (Step-11 `C2S 0x6B` join burst) is captured in every committed trace but is a
 * bucket the lockstep never reads, and the TS kernel does not emit the out-of-frame class packets
 * the DLL emits there (`0x6FC6BEF2 -> 0x6FCEC030(bForce = 1)`: `0x95`, plus `0x1C` / `0x19` when
 * experience / inventory gold are non-zero).
 *
 * Observed on all 153 committed fixtures: DLL Frame-2 `s2cPre` carries `0x95` x153, `0x1C` x152 and
 * `0x19` x2; the TS Frame-2 recordings carry none of them.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { parsePlayRecordingBundle113c } from '../../../src/server-host/index.ts'
import { compareOracleWithRecording } from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const PLAY_ROOT = resolve(REPO_ROOT, 'tests/fixtures/oracle/play')

/** Opcodes emitted by `0x6FCEC030` (client save-header sync), the class `#2098` set out to verify. */
const SYNC_CLASS = new Set(['95', '96', '18', '19', '1a', '1b', '1c'])

const FIXTURES: readonly { readonly dir: string; readonly name: string; readonly opcodes: readonly string[] }[] = [
  { dir: '.', name: 'play-town-walk', opcodes: ['95'] },
  { dir: 'bot-recordings', name: 'g3-dark-wood', opcodes: ['95', '1c'] },
  { dir: 'recordings', name: 'ama-bow', opcodes: ['95', '1c'] },
  { dir: 'recordings', name: 'nec-curse', opcodes: ['95', '19', '1c'] },
]

interface LoadedF2 {
  readonly oracleText: string
  readonly oracleLines: string[]
  readonly f2Index: number
  readonly f2Row: { frame: number; s2cPre?: string[]; s2c: string[]; s2cPost?: string[] }
  readonly d2cap: string
  readonly lastFrame: number
  readonly recordingF2: string[]
}

function loadF2(dir: string, name: string): LoadedF2 {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(PLAY_ROOT, dir, `${name}.d2play.json`), 'utf8')),
  )
  const oracleText = gunzipSync(
    readFileSync(resolve(PLAY_ROOT, dir, `${name}.dll-trace.ndjson.gz`)),
  ).toString('utf8')
  const oracleLines = oracleText.split('\n')
  const f2Index = oracleLines.findIndex((l) => l.startsWith('{"frame":2,'))
  const recordingF2: string[] = []
  for (const raw of bundle.d2cap.split('\n')) {
    if (raw.trim().length === 0) continue
    const rec = JSON.parse(raw) as { t?: number; conn?: string; dir?: string; hex?: string }
    if (rec.conn === 'game' && rec.dir === 's2c' && rec.t === 1080 && rec.hex !== undefined) {
      recordingF2.push(rec.hex.toLowerCase())
    }
  }
  return {
    oracleText,
    oracleLines,
    f2Index,
    f2Row: JSON.parse(oracleLines[f2Index]!) as LoadedF2['f2Row'],
    d2cap: bundle.d2cap,
    lastFrame: bundle.scenario.frames,
    recordingF2,
  }
}

describe('[#2098 challenger FINDING] Frame-2 s2cPre (Step-11 join burst) save-header sync packets', () => {
  for (const fx of FIXTURES) {
    it(`${fx.name}: the TS Frame-2 recording carries the real DLL's join ${fx.opcodes.map((o) => `0x${o}`).join(' / ')} byte for byte`, () => {
      const f2 = loadF2(fx.dir, fx.name)
      const dllSync = (f2.f2Row.s2cPre ?? []).map((h) => h.toLowerCase()).filter((h) => SYNC_CLASS.has(h.slice(0, 2)))
      // Authentic real-DLL content of the committed trace.
      expect(dllSync.map((h) => h.slice(0, 2))).toEqual([...fx.opcodes])

      // Multiset containment: every DLL sync packet has its own TS counterpart on Frame 2.
      const pool = [...f2.recordingF2]
      const missing: string[] = []
      for (const hex of dllSync) {
        const at = pool.indexOf(hex)
        if (at >= 0) pool.splice(at, 1)
        else missing.push(hex)
      }
      expect(missing, 'real-DLL Frame-2 s2cPre sync packets absent from the TS recording').toEqual([])
    })
  }

  it('play-town-walk: tampering the real DLL Frame-2 s2cPre 0x95 changes the lockstep verdict', () => {
    const f2 = loadF2('.', 'play-town-walk')
    const pre = f2.f2Row.s2cPre ?? []
    const at = pre.findIndex((h) => h.toLowerCase().startsWith('95'))
    expect(at).toBeGreaterThanOrEqual(0)
    const verdict = (row: LoadedF2['f2Row']): string => {
      const lines = [...f2.oracleLines]
      lines[f2.f2Index] = JSON.stringify(row)
      try {
        return JSON.stringify(compareOracleWithRecording(lines.join('\n'), f2.d2cap, f2.lastFrame))
      } catch (err) {
        return `throws: ${String(err)}`
      }
    }
    const clean = verdict(f2.f2Row)
    const hex = pre[at]!
    const flipped = `${hex.slice(0, 4)}${(Number.parseInt(hex.slice(4, 6), 16) ^ 0x01).toString(16).padStart(2, '0')}${hex.slice(6)}`
    const tampers: readonly (readonly [string, string[]])[] = [
      ['0x95 deleted', pre.filter((_, i) => i !== at)],
      ['0x95 duplicated', [...pre.slice(0, at + 1), hex, ...pre.slice(at + 1)]],
      ['0x95 byte flipped', pre.map((h, i) => (i === at ? flipped : h))],
    ]
    for (const [label, tampered] of tampers) {
      expect(verdict({ ...f2.f2Row, s2cPre: tampered }), label).not.toBe(clean)
    }
  })
})
