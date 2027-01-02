#!/usr/bin/env npx tsx
/**
 * Deterministic Multi-Perspective Multiplayer `.d2cap` Golden Exporter.
 *
 * Exports 8 curated client-perspective `.d2cap` captures into `tests/fixtures/netproto/mp/`
 * directly from manifest-verified zero-divergence real-DLL multi-client `.d2play.json` bundles
 * (`tests/fixtures/oracle/play/bot-recordings/`).
 *
 * Usage:
 *   npx tsx tools/oracle/export-mp-golden-d2cap.ts          # write / refresh all 8 fixtures
 *   npx tsx tools/oracle/export-mp-golden-d2cap.ts --check  # fail if committed files drift
 */

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PLAY_RECORDING_EPOCH_ISO_113C,
  parsePlayRecordingBundle113c,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { expandOracle0x3eZeroTailPackets113c } from './lib/s2c-normalizer.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
  writeFileAtomic,
} from './play-recording-manifest.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
export const MP_GOLDEN_D2CAP_DIR = resolve(HERE, '../../tests/fixtures/netproto/mp')

export interface MpGoldenD2CapSpec {
  readonly fileName: string
  readonly recordingName: string
  readonly clientId: number
  readonly description: string
}

export const MP_GOLDEN_D2CAP_SPECS: readonly MpGoldenD2CapSpec[] = [
  {
    fileName: '01-mp-party-xp-loot-tp-p1.d2cap',
    recordingName: 'k9-mp-party-xp-loot-tp',
    clientId: 1,
    description: '2P party invite/accept, Blood Moor shared XP, ground loot, and shared Town Portal (P1 perspective)',
  },
  {
    fileName: '02-mp-party-xp-loot-tp-p2.d2cap',
    recordingName: 'k9-mp-party-xp-loot-tp',
    clientId: 2,
    description: '2P party invite/accept, Blood Moor shared XP, ground loot, and shared Town Portal (P2 perspective)',
  },
  {
    fileName: '03-mp-trade-edge-cases-p1.d2cap',
    recordingName: 'mp-trade-edge-cases-socket-cube',
    clientId: 1,
    description: '2P trade edge cases (non-empty cube reject, withdraw reset, inv-full 0x77 0x09, socketed atomic swap, disconnect rollback; P1)',
  },
  {
    fileName: '04-mp-trade-edge-cases-p2.d2cap',
    recordingName: 'mp-trade-edge-cases-socket-cube',
    clientId: 2,
    description: '2P trade edge cases (non-empty cube reject, withdraw reset, inv-full 0x77 0x09, socketed atomic swap, disconnect rollback; P2)',
  },
  {
    fileName: '05-mp-hostile-pvp-ear-p1.d2cap',
    recordingName: 'mp-3p-hostile-pvp-unhostile-corpse',
    clientId: 1,
    description: '3P party-hostile propagation, unhostile, 60s cooldown, FF immunity, 17% PvP kill + ear, respawn & corpse recovery (P1)',
  },
  {
    fileName: '06-mp-hostile-pvp-ear-p2.d2cap',
    recordingName: 'mp-3p-hostile-pvp-unhostile-corpse',
    clientId: 2,
    description: '3P party-hostile propagation, unhostile, 60s cooldown, FF immunity, 17% PvP kill + ear, respawn & corpse recovery (P2)',
  },
  {
    fileName: '07-mp-move-target-leave-0x10-0x5c-p1.d2cap',
    recordingName: 'mp-move-target-and-leave-0x10-0x5c',
    clientId: 1,
    description: '2P C2S 0x02/0x04 -> S2C 0x10 PlayerMoveToTarget and mid-game C2S 0x69 -> S2C 0x5C PlayerLeaveGame (P1)',
  },
  {
    fileName: '08-mp-8p-full-room-p1.d2cap',
    recordingName: 'mp-8p-full-room-lifecycle',
    clientId: 1,
    description: '8-player full room (all 7 classes + 2nd Sorceress) join burst, 8P party, Blood Moor scaling, chat/whisper, staggered 0x69 leave (P1)',
  },
] as const

/**
 * Extract a deterministic, strict-framing-clean `.d2cap` string for `clientId` from a verified
 * multi-client `PlayRecordingBundle113c`.
 */
export function buildDeterministicClientD2Cap(
  bundle: PlayRecordingBundle113c,
  clientId: number,
): string {
  const raw =
    clientId === 1
      ? bundle.d2cap
      : bundle.d2capByClient?.[String(clientId)]
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(
      `Bundle "${bundle.scenario.name}" does not contain a d2cap stream for clientId=${String(clientId)}`,
    )
  }

  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (lines.length === 0) {
    throw new Error(`Empty d2cap stream for ${bundle.scenario.name} clientId=${String(clientId)}`)
  }

  const headerObj = JSON.parse(lines[0]!) as Record<string, unknown>
  const normalizedHeader = JSON.stringify({
    format: headerObj.format ?? 'd2cap-v1',
    createdAt: PLAY_RECORDING_EPOCH_ISO_113C,
    server: headerObj.server ?? 'local-d2kern-113c',
    character: headerObj.character ?? `Client${String(clientId)}`,
    scenario: bundle.scenario.name,
    clientId,
  })

  const outLines: string[] = [normalizedHeader]
  for (let i = 1; i < lines.length; i++) {
    const rec = JSON.parse(lines[i]!) as {
      readonly t: number
      readonly conn: string
      readonly dir: 'c2s' | 's2c'
      readonly hex: string
      readonly packetId?: number
    }
    if (rec.conn === 'game' && rec.dir === 's2c') {
      const expanded = expandOracle0x3eZeroTailPackets113c([rec.hex.toLowerCase()])
      for (const hex of expanded) {
        const op = Number.parseInt(hex.slice(0, 2), 16)
        outLines.push(
          JSON.stringify({
            t: rec.t,
            conn: 'game',
            dir: 's2c',
            hex,
            packetId: Number.isFinite(op) ? op : rec.packetId,
          }),
        )
      }
    } else {
      const hex = rec.hex.toLowerCase()
      const op = Number.parseInt(hex.slice(0, 2), 16)
      outLines.push(
        JSON.stringify({
          t: rec.t,
          conn: rec.conn,
          dir: rec.dir,
          hex,
          packetId: Number.isFinite(op) ? op : rec.packetId,
        }),
      )
    }
  }
  return `${outLines.join('\n')}\n`
}

export function exportOrCheckMpGoldenD2Caps(opts?: { readonly check?: boolean }): {
  readonly ok: boolean
  readonly count: number
  readonly diffs: readonly string[]
} {
  const checkOnly = opts?.check === true
  const manifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)
  const byName = new Map(manifest.recordings.map((r) => [r.name, r]))

  if (!checkOnly) {
    mkdirSync(MP_GOLDEN_D2CAP_DIR, { recursive: true })
  }

  const diffs: string[] = []
  for (const spec of MP_GOLDEN_D2CAP_SPECS) {
    const entry = byName.get(spec.recordingName)
    if (entry === undefined) {
      throw new Error(`Missing bot-recordings manifest entry for "${spec.recordingName}"`)
    }
    if (
      entry.dllFirstDivergence !== null ||
      entry.dllFirstStateDivergence !== null ||
      entry.dllFramesCompared <= 0 ||
      entry.dllMatchingFrames !== entry.dllFramesCompared
    ) {
      throw new Error(
        `Refusing to export golden .d2cap from non-zero-divergence recording "${spec.recordingName}"`,
      )
    }
    const bundlePath = join(BOT_PLAY_RECORDINGS_DIR, `${spec.recordingName}.d2play.json`)
    const bundle = parsePlayRecordingBundle113c(JSON.parse(readFileSync(bundlePath, 'utf8')))
    const expectedText = buildDeterministicClientD2Cap(bundle, spec.clientId)
    const outPath = join(MP_GOLDEN_D2CAP_DIR, spec.fileName)

    if (checkOnly) {
      if (!existsSync(outPath)) {
        diffs.push(`MISSING: tests/fixtures/netproto/mp/${spec.fileName}`)
      } else {
        const actualText = readFileSync(outPath, 'utf8')
        if (actualText !== expectedText) {
          diffs.push(`DRIFT: tests/fixtures/netproto/mp/${spec.fileName}`)
        }
      }
    } else {
      writeFileAtomic(outPath, expectedText)
    }
  }

  return { ok: diffs.length === 0, count: MP_GOLDEN_D2CAP_SPECS.length, diffs }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const check = process.argv.includes('--check')
  const res = exportOrCheckMpGoldenD2Caps({ check })
  if (check) {
    if (!res.ok) {
      console.error(`[export-mp-golden-d2cap] CHECK FAILED:\n  ${res.diffs.join('\n  ')}`)
      process.exit(1)
    }
    console.log(`[export-mp-golden-d2cap] CHECK OK (${res.count} fixtures match verified zero-divergence recordings)`)
  } else {
    console.log(`[export-mp-golden-d2cap] EXPORTED ${res.count} deterministic fixtures to tests/fixtures/netproto/mp/`)
  }
}
