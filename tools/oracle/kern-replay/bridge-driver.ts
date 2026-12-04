/**
 * @file tools/oracle/kern-replay/bridge-driver.ts
 * `[K5 / #2031]` Dual-drive S2C byte-equality harness:
 * Boots BOTH `ReplayKernel113c` (`stepFrame113c`) and `D2gsKernelBridge113c` (`adoptSnapshot: true`)
 * from the exact same 1.13c snapshot & save state in TWO independent `SparseMemory113c` worlds
 * (strictly sequentially to prevent cross-world module-global contamination), feeds the exact same
 * C2S script frame-by-frame, collects uncompressed raw S2C whole packets (`Uint8Array[][]`), and
 * compares every packet byte-for-byte with zero filtering, masking, sorting, deduping, or truncation.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c } from '../../../src/d2kern-113c/game/k2-w7b1-113c.ts'
import type { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  drainClientS2CPackets113c,
  isFrameS2CTraceActive113c,
} from '../../../src/d2kern-113c/net/packet-sink.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import {
  REPO_ROOT_113C,
  bootFromSnapshot113c,
  loadScenario113c,
  loadSnapshotFile113c,
  snapshotPath113c,
  stepFrame113c,
  type ReplayScenario113c,
} from './replay-113c.ts'

export interface DualDriveOptions113c {
  readonly scenarioName: string
  readonly bootFrame?: number
  readonly snapshotPath?: string
  readonly scenario?: ReplayScenario113c
  readonly maxFrame?: number
  readonly saveBytes?: Uint8Array
}

export interface S2CPacketByteMismatch113c {
  readonly frame: number
  readonly kind: 'frame-count' | 'packet-count' | 'packet-length' | 'packet-byte'
  readonly packetIndex: number
  readonly byteOffset: number
  readonly replayPacketCount: number
  readonly bridgePacketCount: number
  readonly replayHex: string | null
  readonly bridgeHex: string | null
  readonly detail: string
}

export interface S2CStreamComparison113c {
  readonly equal: boolean
  readonly framesCompared: number
  readonly nonEmptyFramesReplay: number
  readonly nonEmptyFramesBridge: number
  readonly replayPackets: number
  readonly bridgePackets: number
  readonly replayBytes: number
  readonly bridgeBytes: number
  readonly firstMismatch: S2CPacketByteMismatch113c | null
  readonly mismatchCount: number
}

export interface DualDriveC2SInput113c {
  readonly frame: number
  readonly c2s: string
}

export interface DualDriveFlushResult113c {
  readonly replayPackets: readonly Uint8Array[]
  readonly bridgePackets: readonly Uint8Array[]
  readonly replayVaHits: ReadonlySet<string>
  readonly bridgeVaHits: ReadonlySet<string>
  readonly comparison: S2CStreamComparison113c
}

export interface DualDriveResult113c {
  readonly scenario: string
  readonly bootFrame: number
  readonly endFrame: number
  readonly framesCompared: number
  readonly clientId: number
  readonly worldsIndependent: boolean
  readonly bridge: D2gsKernelBridge113c
  readonly replayMemory: SparseMemory113c
  readonly bridgeMemory: SparseMemory113c
  readonly replayPGame: number
  readonly bridgePGame: number
  readonly replayS2cByFrame: readonly (readonly Uint8Array[])[]
  readonly bridgeS2cByFrame: readonly (readonly Uint8Array[])[]
  readonly c2sInputs: readonly DualDriveC2SInput113c[]
  readonly replayVaHits: ReadonlySet<string>
  readonly bridgeVaHits: ReadonlySet<string>
  readonly comparison: S2CStreamComparison113c
  readonly summary: string
}

export function bytesToHex113c(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, '0')
  }
  return out
}

export function hexToBytes113c(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '')
  if ((clean.length & 1) !== 0) {
    throw new Error(`Invalid odd-length hex packet string: "${hex}"`)
  }
  if (!/^[0-9a-fA-F]*$/.test(clean)) {
    throw new Error(`Invalid non-hex characters in packet string: "${hex}"`)
  }
  const out = new Uint8Array(clean.length >>> 1)
  for (let i = 0; i < out.byteLength; i++) {
    out[i] = Number.parseInt(clean.substring(i * 2, i * 2 + 2), 16) & 0xff
  }
  return out
}

/**
 * Pure whole-packet, in-order, raw byte-for-byte S2C comparator.
 * Performs ZERO filtering, ZERO masking, ZERO sorting, ZERO deduping, and ZERO truncation.
 */
export function compareS2CStreamsByteExact113c(
  replayByFrame: readonly (readonly Uint8Array[])[],
  bridgeByFrame: readonly (readonly Uint8Array[])[],
  firstFrame = 3,
): S2CStreamComparison113c {
  let nonEmptyFramesReplay = 0
  let nonEmptyFramesBridge = 0
  let replayPackets = 0
  let bridgePackets = 0
  let replayBytes = 0
  let bridgeBytes = 0

  for (let f = 0; f < replayByFrame.length; f++) {
    const pkts = replayByFrame[f]!
    if (pkts.length > 0) nonEmptyFramesReplay++
    replayPackets += pkts.length
    for (let p = 0; p < pkts.length; p++) {
      replayBytes += pkts[p]!.byteLength
    }
  }
  for (let f = 0; f < bridgeByFrame.length; f++) {
    const pkts = bridgeByFrame[f]!
    if (pkts.length > 0) nonEmptyFramesBridge++
    bridgePackets += pkts.length
    for (let p = 0; p < pkts.length; p++) {
      bridgeBytes += pkts[p]!.byteLength
    }
  }

  let firstMismatch: S2CPacketByteMismatch113c | null = null
  let mismatchCount = 0
  const recordMismatch = (m: S2CPacketByteMismatch113c): void => {
    mismatchCount++
    if (firstMismatch === null) firstMismatch = m
  }

  if (replayByFrame.length !== bridgeByFrame.length) {
    recordMismatch({
      frame: firstFrame + Math.min(replayByFrame.length, bridgeByFrame.length),
      kind: 'frame-count',
      packetIndex: -1,
      byteOffset: -1,
      replayPacketCount: replayByFrame.length,
      bridgePacketCount: bridgeByFrame.length,
      replayHex: null,
      bridgeHex: null,
      detail: `frame count mismatch: replay=${replayByFrame.length} frames vs bridge=${bridgeByFrame.length} frames`,
    })
  }

  const sharedFrames = Math.min(replayByFrame.length, bridgeByFrame.length)
  for (let f = 0; f < sharedFrames; f++) {
    const frameNo = firstFrame + f
    const rPkts = replayByFrame[f]!
    const bPkts = bridgeByFrame[f]!
    if (rPkts.length !== bPkts.length) {
      recordMismatch({
        frame: frameNo,
        kind: 'packet-count',
        packetIndex: Math.min(rPkts.length, bPkts.length),
        byteOffset: -1,
        replayPacketCount: rPkts.length,
        bridgePacketCount: bPkts.length,
        replayHex: rPkts.map(bytesToHex113c).join(' | '),
        bridgeHex: bPkts.map(bytesToHex113c).join(' | '),
        detail: `F${frameNo} packet count mismatch: replay=${rPkts.length} vs bridge=${bPkts.length}`,
      })
      continue
    }

    for (let p = 0; p < rPkts.length; p++) {
      const rBytes = rPkts[p]!
      const bBytes = bPkts[p]!
      if (rBytes.byteLength !== bBytes.byteLength) {
        recordMismatch({
          frame: frameNo,
          kind: 'packet-length',
          packetIndex: p,
          byteOffset: Math.min(rBytes.byteLength, bBytes.byteLength),
          replayPacketCount: rPkts.length,
          bridgePacketCount: bPkts.length,
          replayHex: bytesToHex113c(rBytes),
          bridgeHex: bytesToHex113c(bBytes),
          detail: `F${frameNo} pkt[${p}] length mismatch: replay=${rBytes.byteLength}B vs bridge=${bBytes.byteLength}B`,
        })
        continue
      }

      for (let i = 0; i < rBytes.byteLength; i++) {
        if (rBytes[i] !== bBytes[i]) {
          recordMismatch({
            frame: frameNo,
            kind: 'packet-byte',
            packetIndex: p,
            byteOffset: i,
            replayPacketCount: rPkts.length,
            bridgePacketCount: bPkts.length,
            replayHex: bytesToHex113c(rBytes),
            bridgeHex: bytesToHex113c(bBytes),
            detail: `F${frameNo} pkt[${p}] byte[${i}] mismatch: replay=0x${rBytes[i]!.toString(16).padStart(2, '0')} vs bridge=0x${bBytes[i]!.toString(16).padStart(2, '0')}`,
          })
          break
        }
      }
    }
  }

  return {
    equal: mismatchCount === 0,
    framesCompared: sharedFrames,
    nonEmptyFramesReplay,
    nonEmptyFramesBridge,
    replayPackets,
    bridgePackets,
    replayBytes,
    bridgeBytes,
    firstMismatch,
    mismatchCount,
  }
}

export function formatDualDriveSummary113c(
  scenario: string,
  comparison: S2CStreamComparison113c,
): string {
  return `[dual-drive] ${scenario}: frames=${comparison.framesCompared}, packets=${comparison.bridgePackets}/${comparison.replayPackets}, bytes=${comparison.bridgeBytes}/${comparison.replayBytes}, equal=${comparison.equal}`
}

/**
 * Executes a strictly sequential two-world dual-drive run:
 * Pass 1 boots a fresh `SparseMemory113c` via `bootFromSnapshot113c` and runs `stepFrame113c`.
 * Pass 2 boots a SECOND independent `SparseMemory113c` via `bootFromSnapshot113c`, constructs
 * `D2gsKernelBridge113c({ memory, pGame, adoptSnapshot: true })` (zero bridge-only world-mutation
 * setup helpers), feeds the exact same C2S packets via `feedC2SPacket`, steps via `stepFrame`,
 * and collects raw uncompressed S2C packets via `drainUncompressedS2CPackets`.
 */
export function runDualDriveS2C113c(options: DualDriveOptions113c): DualDriveResult113c {
  const bootFrame = options.bootFrame ?? 2
  const scenario = options.scenario ?? loadScenario113c(options.scenarioName)
  const saveBytes =
    options.saveBytes !== undefined
      ? options.saveBytes
      : scenario.save !== undefined
        ? new Uint8Array(readFileSync(join(REPO_ROOT_113C, scenario.save)))
        : undefined
  const snapPath = options.snapshotPath ?? snapshotPath113c(options.scenarioName, bootFrame)
  const snap = loadSnapshotFile113c(snapPath)
  const endFrame =
    options.maxFrame !== undefined ? Math.min(options.maxFrame, scenario.frames) : scenario.frames

  if (endFrame <= bootFrame) {
    throw new Error(
      `runDualDriveS2C113c(${options.scenarioName}): endFrame=${endFrame} must be > bootFrame=${bootFrame}`,
    )
  }

  const inputsByFrame = new Map<number, Uint8Array[]>()
  const c2sInputs: DualDriveC2SInput113c[] = []
  for (const inp of scenario.inputs) {
    if (inp.frame <= bootFrame || inp.frame > endFrame) continue
    let list = inputsByFrame.get(inp.frame)
    if (list === undefined) {
      list = []
      inputsByFrame.set(inp.frame, list)
    }
    list.push(hexToBytes113c(inp.c2s))
    c2sInputs.push({ frame: inp.frame, c2s: inp.c2s })
  }

  // Pass 1: ReplayKernel113c (strictly sequential, independent VA trace)
  const replayS2cByFrame: Uint8Array[][] = []
  let replayWorld!: ReturnType<typeof bootFromSnapshot113c>
  let replayVaHits: Set<string> = new Set<string>()
  beginVaTrace113c()
  try {
    replayWorld = bootFromSnapshot113c(snap, saveBytes)
    if (replayWorld.bootFrame !== bootFrame) {
      throw new Error(
        `runDualDriveS2C113c(${options.scenarioName}): replay booted at F${replayWorld.bootFrame}, expected F${bootFrame}`,
      )
    }
    for (let f = bootFrame + 1; f <= endFrame; f++) {
      const rawInputs = inputsByFrame.get(f) ?? []
      const frameInputs: Uint8Array[] = []
      for (let i = 0; i < rawInputs.length; i++) {
        frameInputs.push(Uint8Array.from(rawInputs[i]!))
      }
      stepFrame113c(replayWorld, frameInputs)
      replayS2cByFrame.push(replayWorld.lastFrameS2c.map(hexToBytes113c))
    }
  } finally {
    replayVaHits = endVaTrace113c()
  }

  if (isFrameS2CTraceActive113c()) {
    throw new Error(
      `runDualDriveS2C113c(${options.scenarioName}): activeFrameS2CTrace113c leaked after Replay Pass 1`,
    )
  }

  // Pass 2: D2gsKernelBridge113c on a SECOND independent world (independent VA trace)
  const bridgeS2cByFrame: Uint8Array[][] = []
  let bridgeWorld!: ReturnType<typeof bootFromSnapshot113c>
  let bridge!: D2gsKernelBridge113c
  let worldsIndependent = false
  let clientId = 0
  let bridgeVaHits: Set<string> = new Set<string>()
  beginVaTrace113c()
  try {
    bridgeWorld = bootFromSnapshot113c(snap, saveBytes)
    if (bridgeWorld.bootFrame !== bootFrame) {
      throw new Error(
        `runDualDriveS2C113c(${options.scenarioName}): bridge booted at F${bridgeWorld.bootFrame}, expected F${bootFrame}`,
      )
    }
    worldsIndependent = bridgeWorld.m !== replayWorld.m
    if (!worldsIndependent) {
      throw new Error(
        `runDualDriveS2C113c(${options.scenarioName}): bridge and replay must use independent SparseMemory113c worlds`,
      )
    }

    bridge = new D2gsKernelBridge113c({
      memory: bridgeWorld.m,
      pGame: bridgeWorld.pGame,
      adoptSnapshot: true,
    })
    const adoptedIds = bridge.getAdoptedClientIds()
    if (adoptedIds.length === 0) {
      throw new Error(
        `runDualDriveS2C113c(${options.scenarioName}): bridge adopted 0 snapshot clients`,
      )
    }
    clientId = adoptedIds[0]!
    const preStepPackets = bridge.drainUncompressedS2CPackets(clientId)
    if (preStepPackets.length !== 0) {
      throw new Error(
        `runDualDriveS2C113c(${options.scenarioName}): bridge emitted ${preStepPackets.length} unexpected pre-step S2C packets`,
      )
    }

    for (let f = bootFrame + 1; f <= endFrame; f++) {
      const rawInputs = inputsByFrame.get(f) ?? []
      for (let i = 0; i < rawInputs.length; i++) {
        const ok = bridge.feedC2SPacket(clientId, Uint8Array.from(rawInputs[i]!))
        if (!ok) {
          throw new Error(
            `runDualDriveS2C113c(${options.scenarioName}): bridge.feedC2SPacket returned false at F${f} input[${i}]`,
          )
        }
      }
      bridge.stepFrame()
      const drained = bridge.drainUncompressedS2CPackets(clientId)
      const framePkts: Uint8Array[] = []
      for (let i = 0; i < drained.length; i++) {
        framePkts.push(Uint8Array.from(drained[i]!.bytes))
      }
      bridgeS2cByFrame.push(framePkts)
      bridge.drainWirePackets(clientId)
    }
  } finally {
    bridgeVaHits = endVaTrace113c()
  }

  const comparison = compareS2CStreamsByteExact113c(
    replayS2cByFrame,
    bridgeS2cByFrame,
    bootFrame + 1,
  )
  const summary = formatDualDriveSummary113c(options.scenarioName, comparison)

  return {
    scenario: options.scenarioName,
    bootFrame,
    endFrame,
    framesCompared: comparison.framesCompared,
    clientId,
    worldsIndependent,
    bridge,
    replayMemory: replayWorld.m,
    bridgeMemory: bridgeWorld.m,
    replayPGame: replayWorld.pGame,
    bridgePGame: bridgeWorld.pGame,
    replayS2cByFrame,
    bridgeS2cByFrame,
    c2sInputs,
    replayVaHits,
    bridgeVaHits,
    comparison,
    summary,
  }
}

/**
 * Triggers authentic `D2Game:0x6FC4BE20` (`PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c` ->
 * `0x6FCEC030`) on BOTH independent worlds after a dual-drive run, draining and byte-comparing
 * the emitted periodic vital/gold/experience sync packets (`0x95` + `0x1A..1C`).
 */
export function flushDualDriveClientSaveSync113c(
  res: DualDriveResult113c,
): DualDriveFlushResult113c {
  const pReplayClient = res.replayMemory.u32((res.replayPGame + 0x88) >>> 0) >>> 0
  const pBridgeClient = res.bridgeMemory.u32((res.bridgePGame + 0x88) >>> 0) >>> 0
  if (pReplayClient === 0 || pBridgeClient === 0) {
    throw new Error(
      `flushDualDriveClientSaveSync113c(${res.scenario}): missing active client pointer`,
    )
  }

  let replayVaHits: Set<string> = new Set<string>()
  const replayPackets: Uint8Array[] = []
  beginVaTrace113c()
  try {
    PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c(res.replayMemory, pReplayClient)
    const hexPkts = drainClientS2CPackets113c(res.replayMemory, pReplayClient)
    for (let i = 0; i < hexPkts.length; i++) {
      replayPackets.push(hexToBytes113c(hexPkts[i]!))
    }
  } finally {
    replayVaHits = endVaTrace113c()
  }

  let bridgeVaHits: Set<string> = new Set<string>()
  const bridgePackets: Uint8Array[] = []
  beginVaTrace113c()
  try {
    PLAYER_CheckAndSendCharSaveToClient_6FC4BE20_113c(res.bridgeMemory, pBridgeClient)
    res.bridge.pumpInboundQueues()
    const drained = res.bridge.drainUncompressedS2CPackets(res.clientId)
    for (let i = 0; i < drained.length; i++) {
      bridgePackets.push(Uint8Array.from(drained[i]!.bytes))
    }
    res.bridge.drainWirePackets(res.clientId)
  } finally {
    bridgeVaHits = endVaTrace113c()
  }

  const comparison = compareS2CStreamsByteExact113c(
    [replayPackets],
    [bridgePackets],
    res.endFrame + 1,
  )
  return {
    replayPackets,
    bridgePackets,
    replayVaHits,
    bridgeVaHits,
    comparison,
  }
}

interface RecordedDualDriveDumpEntry113c {
  readonly scenario: string
  readonly bootFrame: number
  readonly replayS2cByFrame: readonly (readonly Uint8Array[])[]
  readonly bridgeS2cByFrame: readonly (readonly Uint8Array[])[]
  readonly c2sInputs: readonly DualDriveC2SInput113c[]
  readonly replayVaHits: ReadonlySet<string>
  readonly bridgeVaHits: ReadonlySet<string>
}

function formatScenarioStreamNdjson113c(
  scenario: string,
  firstFrame: number,
  frames: readonly (readonly Uint8Array[])[],
): string {
  const lines: string[] = [JSON.stringify({ k: 'hdr', scenario, firstFrame, frames: frames.length })]
  for (let i = 0; i < frames.length; i++) {
    const pkts = frames[i]!
    const hexList: string[] = []
    for (let j = 0; j < pkts.length; j++) {
      hexList.push(bytesToHex113c(pkts[j]!))
    }
    lines.push(JSON.stringify({ frame: firstFrame + i, s2c: hexList }))
  }
  return `${lines.join('\n')}\n`
}

/**
 * Accumulates dual-drive S2C streams, C2S scripts, and per-pass VA traces across scenarios
 * and flushes per-scenario + canonical frame-rebased merged artifacts to `D2W_DUAL_DUMP_DIR`.
 */
export class DualDriveDumpCollector113c {
  private readonly entries: RecordedDualDriveDumpEntry113c[] = []

  record(res: DualDriveResult113c, flush?: DualDriveFlushResult113c): void {
    const replayFrames: (readonly Uint8Array[])[] = []
    const bridgeFrames: (readonly Uint8Array[])[] = []
    for (let i = 0; i < res.replayS2cByFrame.length; i++) {
      replayFrames.push(res.replayS2cByFrame[i]!)
    }
    for (let i = 0; i < res.bridgeS2cByFrame.length; i++) {
      bridgeFrames.push(res.bridgeS2cByFrame[i]!)
    }
    const replayVas = new Set<string>(res.replayVaHits)
    const bridgeVas = new Set<string>(res.bridgeVaHits)
    if (flush !== undefined) {
      replayFrames.push(flush.replayPackets)
      bridgeFrames.push(flush.bridgePackets)
      for (const va of flush.replayVaHits) replayVas.add(va)
      for (const va of flush.bridgeVaHits) bridgeVas.add(va)
    }
    this.entries.push({
      scenario: res.scenario,
      bootFrame: res.bootFrame,
      replayS2cByFrame: replayFrames,
      bridgeS2cByFrame: bridgeFrames,
      c2sInputs: res.c2sInputs,
      replayVaHits: replayVas,
      bridgeVaHits: bridgeVas,
    })
  }

  flushToDir(dumpDir: string): void {
    mkdirSync(dumpDir, { recursive: true })
    const mergedBridgeLines: string[] = [
      JSON.stringify({ k: 'hdr', merged: true, scenarios: this.entries.length }),
    ]
    const mergedReplayLines: string[] = [
      JSON.stringify({ k: 'hdr', merged: true, scenarios: this.entries.length }),
    ]
    const mergedInputs: Array<{ readonly frame: number; readonly c2s: string; readonly scenario: string }> = []
    const mergedBridgeVas = new Set<string>()
    const mergedReplayVas = new Set<string>()

    let globalFrameBase = 1
    for (let eIdx = 0; eIdx < this.entries.length; eIdx++) {
      const entry = this.entries[eIdx]!
      const firstFrame = entry.bootFrame + 1
      writeFileSync(
        join(dumpDir, `${entry.scenario}.bridge.ndjson`),
        formatScenarioStreamNdjson113c(entry.scenario, firstFrame, entry.bridgeS2cByFrame),
      )
      writeFileSync(
        join(dumpDir, `${entry.scenario}.replay.ndjson`),
        formatScenarioStreamNdjson113c(entry.scenario, firstFrame, entry.replayS2cByFrame),
      )

      const nFrames = Math.max(entry.bridgeS2cByFrame.length, entry.replayS2cByFrame.length)
      for (let i = 0; i < entry.bridgeS2cByFrame.length; i++) {
        const pkts = entry.bridgeS2cByFrame[i]!
        const hexList: string[] = []
        for (let j = 0; j < pkts.length; j++) {
          hexList.push(bytesToHex113c(pkts[j]!))
        }
        mergedBridgeLines.push(JSON.stringify({ frame: globalFrameBase + i, s2c: hexList }))
      }
      for (let i = 0; i < entry.replayS2cByFrame.length; i++) {
        const pkts = entry.replayS2cByFrame[i]!
        const hexList: string[] = []
        for (let j = 0; j < pkts.length; j++) {
          hexList.push(bytesToHex113c(pkts[j]!))
        }
        mergedReplayLines.push(JSON.stringify({ frame: globalFrameBase + i, s2c: hexList }))
      }
      for (let k = 0; k < entry.c2sInputs.length; k++) {
        const inp = entry.c2sInputs[k]!
        mergedInputs.push({
          frame: globalFrameBase + (inp.frame - firstFrame),
          c2s: inp.c2s,
          scenario: entry.scenario,
        })
      }
      for (const va of entry.bridgeVaHits) mergedBridgeVas.add(va)
      for (const va of entry.replayVaHits) mergedReplayVas.add(va)
      globalFrameBase += nFrames
    }

    writeFileSync(join(dumpDir, 'bridge.ndjson'), `${mergedBridgeLines.join('\n')}\n`)
    writeFileSync(join(dumpDir, 'replay.ndjson'), `${mergedReplayLines.join('\n')}\n`)
    writeFileSync(join(dumpDir, 'c2s.json'), `${JSON.stringify({ inputs: mergedInputs }, null, 2)}\n`)
    writeFileSync(join(dumpDir, 'va-bridge.json'), `${JSON.stringify(Array.from(mergedBridgeVas), null, 2)}\n`)
    writeFileSync(join(dumpDir, 'va-replay.json'), `${JSON.stringify(Array.from(mergedReplayVas), null, 2)}\n`)
  }
}
