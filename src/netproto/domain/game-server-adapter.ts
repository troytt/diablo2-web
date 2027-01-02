/**
 * Protocol-neutral `GameServerAdapter` interface (PROJECT.md § Interface Contracts).
 */

import type { ItemData } from './ids.ts'
import type { CloseReason } from '../transport/byte-stream.ts'
import type { ClientCommand } from './client-command.ts'
import type { ServerEvent } from './server-event.ts'

export interface GameServerStats {
  readonly unknownPackets: number
  readonly opaquePackets: number
  readonly rttMs: number | null
  readonly bytesIn: number
  readonly bytesOut: number
  readonly packetsIn?: number | undefined
  readonly packetsOut?: number | undefined
  readonly packetsReceived?: number | undefined
  readonly packetsSent?: number | undefined
  readonly protocolErrors?: number | undefined
}

export interface GameRoomControlSignal {
  readonly paused?: boolean | undefined
  readonly sandbox?: boolean | undefined
}

export interface GameServerAdapter {
  readonly state: 'loading' | 'ingame' | 'inGame' | 'closed'
  send(cmd: ClientCommand): void
  onEvent(cb: (ev: ServerEvent) => void): () => void
  /**
   * Optional batch boundary notifications emitted around multi-packet S2C chunk drains so consumers
   * (such as `OnlineSession` / `HudModel`) can coalesce downstream UI synchronization once per chunk.
   */
  readonly onBatch?: ((cb: (phase: 'start' | 'end') => void) => () => void) | undefined
  onClose(cb: (reason: CloseReason) => void): () => void
  /**
   * Optional out-of-band server room control notifications (e.g. Realm `/ws/game` `CONTROL` frame
   * carrying authoritative `{ paused, sandbox }` state for client animation freeze sync).
   */
  readonly onControl?: ((cb: (ev: GameRoomControlSignal) => void) => () => void) | undefined
  readonly lastControl?: GameRoomControlSignal | null | undefined
  leave(): void
  readonly close?: ((reason?: CloseReason) => void | Promise<void>) | undefined
  /**
   * Optional deterministic round-trip barrier (used by worker-backed adapters) that resolves once
   * all previously queued commands, ticks, and resulting S2C frames (including any deferred area
   * geometry lookups) have been delivered to the main thread.
   */
  readonly flushAsync?: (() => Promise<void>) | undefined
  /**
   * In-process game servers only (Single Player `LocalLoopbackAdapter`): advance the server by the
   * client's `LogicClock` step. Driven exclusively by `OnlineSession.tick`; remote adapters omit it.
   */
  readonly tick?: ((dtMs?: number) => void) | undefined
  /**
   * In-process game servers only (`LocalLoopbackAdapter`): query or update the active `/players N`
   * (`1..8`) override on the authoritative `GameInstance`.
   */
  readonly getPlayersX?: (() => number) | undefined
  readonly setPlayersX?: ((value: number) => number) | undefined
  /**
   * In-process Single Player game servers only (`LocalKernelD2gsAdapter113c` / `LocalLoopbackAdapter`):
   * authoritatively construct and drop a custom item on a valid walkable ground sub-tile near the
   * local player, broadcasting S2C `0x9C` (`action = 0x02`) + socketed children `0x9D` (`0x13`).
   * Remote Battle.net/D2GS adapters omit this method.
   */
  readonly spawnGroundItem?: ((item: Partial<ItemData> & { readonly code: string }) => ItemData) | undefined
  /**
   * Async variant of `spawnGroundItem` that resolves with the authoritative spawned `ItemData`
   * (or rejects on error) once a worker-backed Single Player adapter completes the drop.
   */
  readonly spawnGroundItemAsync?:
    | ((item: Partial<ItemData> & { readonly code: string }) => Promise<ItemData>)
    | undefined
  /**
   * In-process Single Player game servers only (`LocalKernelD2gsAdapter113c` / `LocalLoopbackAdapter`):
   * serialize the active player's live authoritative state into a 1.13c v96 `.d2s` binary buffer.
   * Remote Battle.net/D2GS adapters omit this method.
   */
  readonly exportD2s?: (() => Uint8Array) | undefined
  /**
   * Async variant of `exportD2s` that fetches an exact frame-synchronous `.d2s` snapshot from a
   * worker-backed Single Player adapter instead of returning a cached periodic snapshot.
   */
  readonly exportD2sAsync?: (() => Promise<Uint8Array>) | undefined
  readonly stats: GameServerStats
}
