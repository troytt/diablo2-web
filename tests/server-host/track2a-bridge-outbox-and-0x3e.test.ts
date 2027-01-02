import { describe, expect, it } from 'vitest'
import {
  D2gsS2cFramer,
  createMemoryStreamPair,
} from '../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
} from '../../src/server-host/index.ts'

function makePadded0x3e(): Uint8Array {
  // Real-DLL D2Game@0x6FCAB010 34-byte (0x22) zero-padded S2C 0x3E packet with bLen = 0x07.
  const pkt = new Uint8Array(0x22)
  pkt.set([0x3e, 0x07, 0x0e, 0x1a, 0x31, 0x01, 0x00], 0)
  return pkt
}

describe('D2gsKernelBridge113c captureOutboxes, loopback uncompressed path, and 0x3E trimming', () => {
  it('retains 0 outbox entries across 10,000 S2C packets when captureOutboxes is false while listeners still receive every packet', () => {
    const bridge = new D2gsKernelBridge113c({ captureOutboxes: false })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: 'NoLeak',
      defaultCharClass: 1,
    })
    let uncompressedCount = 0
    let wireCount = 0
    bridge.onUncompressedS2CPacket((rec) => {
      if (rec.opcode === 0x26) uncompressedCount++
    })
    bridge.onWirePacket((rec) => {
      if (rec.firstOpcode === 0x26) wireCount++
    })

    for (let i = 0; i < 10_000; i++) {
      bridge.sendSystemChatMessage(conn.clientId, 'x')
    }

    expect(uncompressedCount).toBe(10_000)
    expect(wireCount).toBe(10_000)
    expect(bridge.drainUncompressedS2CPackets()).toHaveLength(0)
    expect(bridge.drainWirePackets()).toHaveLength(0)
  })

  it('delivers all 10,000 packets directly on the uncompressed loopback fast path with 0 outbox growth', () => {
    const bridge = new D2gsKernelBridge113c({ captureOutboxes: false })
    const conn = bridge.connectD2gsAdapter({
      defaultCharName: 'FastLoop',
      defaultCharClass: 1,
      wireFormat: 'uncompressed',
    })
    expect(conn.session.state).toBe('ingame')
    expect(conn.handle.wireFormat).toBe('uncompressed')

    let chatCount = 0
    conn.session.onPacket((pkt) => {
      if (pkt[0] === 0x26) chatCount++
    })

    for (let i = 0; i < 10_000; i++) {
      bridge.sendSystemChatMessage(conn.clientId, 'y')
    }

    expect(chatCount).toBe(10_000)
    expect(conn.adapter.stats.protocolErrors).toBe(0)
    expect(bridge.drainUncompressedS2CPackets()).toHaveLength(0)
    expect(bridge.drainWirePackets()).toHaveLength(0)
  })

  it('trims 34-byte zero-padded 0x3E on uncompressed streams (0 spurious 0x00 frames) while preserving 34B in uncompressedOutbox', () => {
    // Case A: uncompressed fast path (captureOutboxes: false, zero listeners)
    const fastBridge = new D2gsKernelBridge113c({ captureOutboxes: false })
    const fastConn = fastBridge.connectD2gsAdapter({
      defaultCharClass: 1,
      wireFormat: 'uncompressed',
    })
    const fastOpcodes: number[] = []
    fastConn.session.onPacket((pkt) => fastOpcodes.push(pkt[0]!))
    const padded = makePadded0x3e()
    const fastInternal = fastBridge as unknown as {
      queueBytesToClientBuffer(m: unknown, pClient: number, bytes: Uint8Array): void
      flushAllClientQueuesToSink(): void
      drainSinkToConsumers(): void
    }
    fastOpcodes.length = 0
    fastInternal.queueBytesToClientBuffer(fastBridge.m, fastConn.handle.pClient, padded)
    fastInternal.flushAllClientQueuesToSink()
    fastInternal.drainSinkToConsumers()
    expect(fastOpcodes).toEqual([0x3e])

    // Case B: uncompressed stream with captureOutboxes: true -> stream trimmed, uncompressedOutbox stays 34B
    const capBridge = new D2gsKernelBridge113c({ captureOutboxes: true })
    const [clientStream, serverStream] = createMemoryStreamPair()
    const framer = new D2gsS2cFramer(false)
    const streamOpcodes: number[] = []
    const streamLens: number[] = []
    clientStream.onData((chunk) => {
      for (const pkt of framer.push(chunk)) {
        streamOpcodes.push(pkt.packetId)
        streamLens.push(pkt.bytes.byteLength)
      }
    })
    const handle = capBridge.attachClientStream(serverStream, {
      wireFormat: 'uncompressed',
    })
    capBridge.drainUncompressedS2CPackets(handle.clientId)
    const capInternal = capBridge as unknown as {
      queueBytesToClientBuffer(m: unknown, pClient: number, bytes: Uint8Array): void
      flushAllClientQueuesToSink(): void
      drainSinkToConsumers(): void
    }
    capInternal.queueBytesToClientBuffer(capBridge.m, handle.pClient, padded)
    capInternal.flushAllClientQueuesToSink()
    capInternal.drainSinkToConsumers()
    expect(streamOpcodes).toEqual([0x3e])
    expect(streamLens).toEqual([7])
    const outbox = capBridge.drainUncompressedS2CPackets(handle.clientId)
    expect(outbox).toHaveLength(1)
    expect(outbox[0]!.bytes.byteLength).toBe(0x22)
  })

  it('LocalKernelD2gsAdapter113c defaults to uncompressed + captureOutboxes=false, uses compressed when playRecorder is set, and accumulates small tick(dtMs)', () => {
    const live = new LocalKernelD2gsAdapter113c({ charName: 'LiveSp', classId: 1 })
    expect(live.state).toBe('ingame')
    expect(live.handle.wireFormat).toBe('uncompressed')
    expect(live.bridge.drainUncompressedS2CPackets()).toHaveLength(0)
    expect(live.bridge.drainWirePackets()).toHaveLength(0)

    const startFrame = live.tickCount
    // Integer dtMs in 1..10 must accumulate as milliseconds rather than stepping 8 kernel frames.
    expect(live.tick(8)).toBe(0)
    expect(live.tickCount).toBe(startFrame)
    expect(live.stepByMs(32)).toBe(1)
    expect(live.tickCount).toBe(startFrame + 1)

    const recorded = new LocalKernelD2gsAdapter113c({
      charName: 'RecSp',
      classId: 1,
      playRecorder: new PlayRecorder113c(),
    })
    expect(recorded.state).toBe('ingame')
    expect(recorded.handle.wireFormat).toBe('compressed')
    expect(recorded.bridge.drainUncompressedS2CPackets()).toHaveLength(0)
  })
})
