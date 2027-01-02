/**
 * Typed `postMessage` IPC protocol between the main daemon thread and `game-worker.ts` shards
 * (`realm-server/worker-protocol.ts`, SPEC.md §6.2).
 *
 * Strictly erasable TypeScript; imports only `src/netproto/index.ts` and `src/server-host/index.ts`
 * (Boundary Rule 13).
 */

import type { CharClassId } from '../src/netproto/index.ts'
import type {
  D2gsRealmCloseGameInfo113c,
  D2gsRealmEnterGameInfo113c,
  D2gsRealmLadderUpdateInfo113c,
  D2gsRealmLeaveGameInfo113c,
  D2gsRealmLevelUpInfo113c,
  D2gsRealmUnlockCharInfo113c,
  RealmFileTime113c,
  RealmSaveReason,
  RoomControlCommand,
} from '../src/server-host/index.ts'

export const TICK_HISTOGRAM_LABELS = [
  '<1ms',
  '<5ms',
  '<10ms',
  '<20ms',
  '<30ms',
  '<40ms',
  '>=40ms',
] as const

export const TICK_HISTOGRAM_BOUNDS_MS = [1, 5, 10, 20, 30, 40] as const

export interface TickLatencyHistogramSnapshot {
  readonly labels: readonly string[]
  readonly counts: readonly number[]
  readonly tickCount: number
  readonly overrunCount: number
  readonly totalDurationMs?: number | undefined
  readonly avgMs: number
  readonly p50Ms: number
  readonly p95Ms: number
  readonly p99Ms: number
  readonly maxMs: number
}

export interface WorkerPlayerRuntimeInfo {
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: number
  readonly level: number
  readonly areaId: number
  readonly rttMs: number
  readonly entered: boolean
}

export interface WorkerGameRuntimeInfo {
  readonly gameId: number
  readonly name: string
  readonly frame: number
  readonly playerCount: number
  readonly hasFullDrlg: boolean
  readonly sandbox: boolean
  readonly paused: boolean
  readonly locked: boolean
  readonly maxPlayers: number
  readonly slowMo: boolean
  readonly activeModifierCount: number
  readonly diabloWalks?: boolean | undefined
  readonly dcloneSpawned?: boolean | undefined
  readonly players: readonly WorkerPlayerRuntimeInfo[]
}

export interface WorkerWorldEventSojNotifyResult {
  readonly accepted: boolean
  readonly deliveredClients: number
}

export interface WorkerWorldEventTriggerDcloneResult {
  readonly armed: boolean
  readonly alreadyWalked: boolean
  readonly alreadySpawned: boolean
  readonly deliveredClients: number
}

export interface WorkerSojSoldEvent {
  readonly workerId: number
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly itemId: number
}

export interface WorkerInGameWhisperEvent {
  readonly workerId: number
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly isReply: boolean
  readonly target?: string | undefined
  readonly targetTooLong?: boolean | undefined
  readonly text: string
  readonly usageError?: string | undefined
}

export interface WorkerStatsSnapshot {
  readonly workerId: number
  readonly threadId: number
  readonly mode: 'thread' | 'inline'
  readonly state: 'starting' | 'ready' | 'crashed' | 'stopping' | 'stopped'
  readonly activeGames: number
  readonly activeClients: number
  readonly gameIds: readonly number[]
  readonly histogram: TickLatencyHistogramSnapshot
  readonly sharedDrlgBytes: number
  readonly games: readonly WorkerGameRuntimeInfo[]
}

export interface WorkerSharedDrlgPayload {
  readonly manifestJson: string
  readonly sharedBinBuffer: SharedArrayBuffer
}

export interface GameWorkerInitData {
  readonly workerId: number
  readonly tickIntervalMs: number
  readonly drlgBundle: WorkerSharedDrlgPayload | null
  readonly enableBattleNetEvents: boolean
  readonly ladderSeasonStart: RealmFileTime113c
  readonly emptyGameCheckIntervalMs: number
  readonly emptyGameInitialTimeoutMs?: number | undefined
  readonly emptyGameTimeoutMs?: number | undefined
  readonly allowTestFaultInjection: boolean
}

export interface WorkerCreateGamePayload {
  readonly gameId: number
  readonly name: string
  readonly password?: string | undefined
  readonly description?: string | undefined
  readonly difficulty: 0 | 1 | 2
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly maxPlayers: number
  readonly initSeed: number
  readonly objectSeed: number
  readonly gameData: number
}

export interface WorkerClientAuthPayload {
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  readonly charClass: CharClassId
  readonly gameToken: number
  readonly playerData: number
  readonly address: string
}

// ─── Main Thread -> Worker ───────────────────────────────────────────────────

export type MainToWorkerMessage =
  | {
      readonly type: 'create_game'
      readonly reqId: number
      readonly game: WorkerCreateGamePayload
    }
  | {
      readonly type: 'attach_client'
      readonly reqId: number
      readonly gameId: number
      readonly auth: WorkerClientAuthPayload
    }
  | {
      readonly type: 'c2s_bytes'
      readonly gameId: number
      readonly clientId: number
      readonly bytes: Uint8Array
    }
  | {
      readonly type: 'disconnect_client'
      readonly gameId: number
      readonly clientId: number
    }
  | {
      readonly type: 'deliver_char'
      readonly gameId: number
      readonly clientId: number
      readonly playerData: number
      readonly playerInfo: RealmFileTime113c
      readonly d2sBytes: Uint8Array | null
    }
  | {
      readonly type: 'kick_client'
      readonly reqId: number
      readonly gameId: number
      readonly clientId: number
    }
  | {
      readonly type: 'end_game'
      readonly reqId: number
      readonly gameId: number
      readonly saveReason?: RealmSaveReason | undefined
    }
  | {
      readonly type: 'broadcast_chat'
      readonly reqId: number
      readonly gameId: number
      readonly clientId: number | 'all'
      readonly message: string
      readonly chatType?: number | undefined
      readonly color?: number | undefined
      readonly senderName?: string | undefined
    }
  | {
      readonly type: 'save_all'
      readonly reqId: number
      readonly gameId: number
    }
  | {
      readonly type: 'room_control_get'
      readonly reqId: number
      readonly gameId: number
    }
  | {
      readonly type: 'room_control_exec'
      readonly reqId: number
      readonly gameId: number
      readonly command: RoomControlCommand
    }
  | {
      readonly type: 'world_event_soj_notify'
      readonly reqId: number
      readonly gameId: number
      readonly sojCount: number
      readonly emitS2c0x26: boolean
    }
  | {
      readonly type: 'world_event_trigger_dclone'
      readonly reqId: number
      readonly gameId: number
      readonly sojCount?: number | undefined
      readonly forceRearm?: boolean | undefined
      readonly emitS2c0x26: boolean
      readonly allowSandbox?: boolean | undefined
    }
  | {
      readonly type: 'stats_req'
      readonly reqId: number
    }
  | {
      readonly type: 'shutdown'
      readonly reqId: number
    }
  | {
      /** Strictly gated by `allowTestFaultInjection === true` in `RealmWorkerHost`. */
      readonly type: 'debug_crash'
      readonly exitCode?: number | undefined
    }

// ─── Worker -> Main Thread ───────────────────────────────────────────────────

export type WorkerRealmCallbackPayload =
  | {
      readonly cb: 'get_char'
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly accountName: string
      readonly playerData: number
    }
  | {
      readonly cb: 'save_char'
      readonly gameId: number
      readonly gameData: number
      readonly charName: string
      readonly accountName: string
      readonly playerData: number
      readonly reason: RealmSaveReason
      readonly d2sBytes: Uint8Array
    }
  | {
      readonly cb: 'save_unchanged'
      readonly gameId: number
      readonly gameData: number
      readonly charName: string
      readonly accountName: string
    }
  | {
      readonly cb: 'unlock_char'
      readonly gameId: number
      readonly info: D2gsRealmUnlockCharInfo113c
    }
  | {
      readonly cb: 'enter_game'
      readonly gameId: number
      readonly clientId: number
      readonly accountName: string
      readonly areaId: number
      readonly info: D2gsRealmEnterGameInfo113c
    }
  | {
      readonly cb: 'leave_game'
      readonly gameId: number
      readonly info: D2gsRealmLeaveGameInfo113c
    }
  | {
      readonly cb: 'update_ladder'
      readonly gameId: number
      readonly info: D2gsRealmLadderUpdateInfo113c
    }
  | {
      readonly cb: 'level_up'
      readonly gameId: number
      readonly info: D2gsRealmLevelUpInfo113c
    }

export type WorkerToMainMessage =
  | {
      readonly type: 'ready'
      readonly workerId: number
      readonly threadId: number
      readonly sharedDrlgBytes: number
    }
  | {
      readonly type: 'rpc_ok'
      readonly reqId: number
      readonly value?: unknown
    }
  | {
      readonly type: 'rpc_err'
      readonly reqId: number
      readonly code: string
      readonly message: string
    }
  | {
      readonly type: 's2c_bytes'
      readonly gameId: number
      readonly clientId: number
      readonly bytes: Uint8Array
    }
  | {
      readonly type: 'client_rejected'
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly code: string
      readonly message: string
    }
  | {
      readonly type: 'client_disconnected'
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly accountName: string
      readonly leaveGameFired: boolean
    }
  | {
      readonly type: 'realm_cb'
      readonly workerId: number
      readonly payload: WorkerRealmCallbackPayload
    }
  | {
      readonly type: 'room_control_state'
      readonly gameId: number
      readonly paused: boolean
      readonly sandbox: boolean
      readonly locked?: boolean | undefined
      readonly maxPlayers?: number | undefined
      readonly slowMo?: boolean | undefined
    }
  | {
      readonly type: 'world_event_soj_sold'
      readonly workerId: number
      readonly gameId: number
      readonly clientId: number
      readonly charName: string
      readonly accountName: string
      readonly itemId: number
    }
  | ({ readonly type: 'ingame_whisper' } & WorkerInGameWhisperEvent)
  | {
      readonly type: 'game_closed'
      readonly workerId: number
      readonly gameId: number
      readonly info: D2gsRealmCloseGameInfo113c
    }
  | {
      readonly type: 'worker_stats'
      readonly stats: WorkerStatsSnapshot
    }
  | {
      readonly type: 'tick_overrun'
      readonly workerId: number
      readonly durationMs: number
      readonly budgetMs: number
      readonly activeGames: number
      readonly overrunCount: number
    }
  | {
      readonly type: 'worker_log'
      readonly level: 'debug' | 'info' | 'warn' | 'error'
      readonly msg: string
      readonly fields?: Readonly<Record<string, unknown>> | undefined
    }
