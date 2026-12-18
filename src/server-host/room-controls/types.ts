/**
 * @file src/server-host/room-controls/types.ts
 * Modular Room Controls contract (Issue #2201): 55-control catalog types,
 * pluggable handler interface, narrow bridge port, and IPC-safe snapshot/command payloads.
 *
 * Strictly isomorphic & deterministic: zero Node built-ins, zero DOM globals,
 * zero `Math.random` / `Date.now`.
 */

export type RoomControlCategory = 'preset' | 'control' | 'boost' | 'fun_loot' | 'fun_monsters' | 'fun_world'

export type RoomControlKind = 'preset' | 'toggle' | 'slider' | 'select' | 'button'

export type RoomControlTier = 'blue' | 'green' | 'purple' | 'red'

export const ROOM_CONTROL_IDS = [
  // Presets (5)
  'preset_weekend',
  'preset_cow_fiesta',
  'preset_loot_pinata',
  'preset_hell_gauntlet',
  'preset_dclone',
  // Room Controls (14)
  'ctrl_pause',
  'ctrl_stop_spawn',
  'ctrl_lock_room',
  'ctrl_max_players',
  'ctrl_disable_pvp',
  'ctrl_disable_loot',
  'ctrl_god_mode',
  'ctrl_force_save',
  'ctrl_recall_town',
  'ctrl_kill_all',
  'ctrl_clear_ground',
  'ctrl_extend_empty',
  'ctrl_announce',
  'ctrl_reset_all',
  // Boosts & Multipliers (13)
  'boost_players_n',
  'boost_drop_rate',
  'boost_mf',
  'boost_xp',
  'boost_gf',
  'boost_rune',
  'boost_density',
  'boost_champ_ratio',
  'boost_mon_hp',
  'boost_mon_dmg',
  'boost_mon_spd',
  'boost_mon_res',
  'boost_alvl',
  // Fun: Loot & Drops (8)
  'fun_gold_rain',
  'fun_all_unique',
  'fun_all_set',
  'fun_all_runes',
  'fun_all_gems',
  'fun_charms_jewels',
  'fun_potion_flood',
  'fun_loot_pinata',
  // Fun: Monsters & Bosses (8)
  'fun_all_cows',
  'fun_polymorph',
  'fun_all_diablos',
  'fun_spawn_dclone',
  'fun_drop_boss',
  'fun_aura_chaos',
  'fun_all_unique_mon',
  'fun_one_hp',
  // Fun: Player & World (7)
  'fun_turbo',
  'fun_inf_mana',
  'fun_player_aura',
  'fun_slowmo',
  'fun_fireworks',
  'fun_secret_portal',
  'fun_emote_announce',
] as const

export type RoomControlId = (typeof ROOM_CONTROL_IDS)[number]

export interface RoomControlSpec {
  readonly id: RoomControlId
  readonly category: RoomControlCategory
  readonly kind: RoomControlKind
  readonly tier: RoomControlTier
  readonly timed: boolean
  readonly requiresSandbox: boolean
  readonly highRisk: boolean
  readonly implemented: boolean
}

export type RoomControlValue = boolean | number | string

export interface ActiveRoomModifierState {
  readonly controlId: string
  readonly value: RoomControlValue
  readonly opts: Readonly<Record<string, unknown>>
  readonly target: string
  readonly startedAtMs: number
  readonly expiresAtMs: number | null
}

export interface RoomControlSnapshot {
  readonly sandbox: boolean
  readonly sandboxEnabledAtMs: number | null
  readonly paused: boolean
  readonly active: Readonly<Record<string, ActiveRoomModifierState>>
  readonly supportedControlIds: readonly string[]
}

export type RoomControlErrorCode =
  | 'SANDBOX_REQUIRED'
  | 'SANDBOX_IRREVERSIBLE'
  | 'CONFIRMATION_REQUIRED'
  | 'CONTROL_NOT_IMPLEMENTED'
  | 'BAD_REQUEST'

export class RoomControlError extends Error {
  readonly code: RoomControlErrorCode
  readonly httpStatus: number
  readonly details: Readonly<Record<string, unknown>> | undefined

  constructor(
    code: RoomControlErrorCode,
    message: string,
    httpStatus: number,
    details?: Readonly<Record<string, unknown>>,
  ) {
    super(message)
    this.name = 'RoomControlError'
    this.code = code
    this.httpStatus = httpStatus
    this.details = details
  }
}

export type RoomControlCommand =
  | {
      readonly action: 'set_sandbox'
      readonly enabled: boolean
      readonly autoBroadcast?: boolean | undefined
    }
  | {
      readonly action: 'execute'
      readonly controlId: string
      readonly enabled?: boolean | undefined
      readonly value?: RoomControlValue | undefined
      readonly opts?: Readonly<Record<string, unknown>> | undefined
      readonly target?: string | undefined
      readonly durationSec?: number | undefined
      readonly autoBroadcast?: boolean | undefined
      readonly enableSandbox?: boolean | undefined
      readonly confirmed?: boolean | undefined
    }
  | {
      readonly action: 'cancel'
      readonly controlId: string
      readonly autoBroadcast?: boolean | undefined
    }
  | {
      readonly action: 'reset_all'
      readonly confirmed?: boolean | undefined
      readonly autoBroadcast?: boolean | undefined
    }

export interface RoomControlExecuteResult {
  readonly ok: true
  readonly action: RoomControlCommand['action']
  readonly controlId?: string | undefined
  readonly sandboxAutoEnabled?: boolean | undefined
  readonly active?: boolean | undefined
  readonly metrics?: Readonly<Record<string, unknown>> | undefined
  readonly broadcastSent?: number | undefined
  readonly snapshot: RoomControlSnapshot
}

export interface RoomControlLivePlayerInfo {
  readonly clientId: number
  readonly charName: string
  readonly pPlayer: number
  readonly areaId: number
  readonly actIdx: number
  readonly x: number
  readonly y: number
  readonly level: number
  readonly alive: boolean
}

export type KillMonstersScope = 'area' | 'act' | 'all'

export interface RoomControlKillMonstersOptions {
  readonly scope: KillMonstersScope
  readonly targetCharName: string | null
  readonly triggerDrops: boolean
  readonly paused: boolean
}

export interface RoomControlKillMonstersResult {
  readonly killedCount: number
  readonly droppedItemCount: number
  readonly scope: KillMonstersScope
  readonly triggerDrops: boolean
}

export interface RoomControlReplaceMonstersResult {
  readonly convertedCount: number
  readonly skippedCount: number
  readonly originalsByNewUnitId: ReadonlyMap<number, number>
}

export interface RoomControlRevertMonstersResult {
  readonly revertedCount: number
  readonly skippedDeadCount: number
}

export type RoomControlSpawnClassOverride = (
  classId: number,
  wFlags: number,
) => number | null

/**
 * Narrow kernel bridge contract consumed by `RoomControlController` and all control handlers.
 * Implemented by `D2gsKernelBridge113c` in production and easily faked in unit tests.
 */
export interface RoomControlBridgePort {
  readonly difficulty: number
  readonly frame: number
  readonly initSeed: number

  sendSystemChatMessage(
    clientId: number | 'all',
    message: string,
    opts?: {
      readonly chatType?: number | undefined
      readonly color?: number | undefined
      readonly senderName?: string | undefined
    },
  ): number

  listLivePlayersForAdmin(): readonly RoomControlLivePlayerInfo[]

  killMonstersInScopeForAdmin(
    opts: RoomControlKillMonstersOptions,
  ): RoomControlKillMonstersResult

  dropGoldPileNearPlayerForAdmin(
    pPlayer: number,
    offsetX: number,
    offsetY: number,
    goldAmount: number,
    paused: boolean,
  ): boolean

  countGroundItemsInGame(): number

  setMonsterSpawnClassOverride(override: RoomControlSpawnClassOverride | null): void

  replaceLiveMonstersWithClassForAdmin(
    targetClassId: number,
    predicate: (classId: number) => boolean,
    paused: boolean,
  ): RoomControlReplaceMonstersResult

  revertReplacedMonstersForAdmin(
    originalsByNewUnitId: ReadonlyMap<number, number>,
    paused: boolean,
  ): RoomControlRevertMonstersResult

  freezeLivePlayersForPause(): number
}

export interface RoomControlApplyInput {
  readonly value: RoomControlValue
  readonly opts: Readonly<Record<string, unknown>>
  readonly target: string
  readonly durationSec: number | null
  readonly autoBroadcast: boolean
  readonly nowEpochMs: number
}

export interface RoomControlHandlerOutput {
  readonly active?: boolean | undefined
  readonly storedValue?: RoomControlValue | undefined
  readonly storedOpts?: Readonly<Record<string, unknown>> | undefined
  readonly metrics?: Readonly<Record<string, unknown>> | undefined
  readonly broadcastMessage?: string | undefined
  readonly broadcastColor?: number | undefined
}

export interface RoomControlHandlerContext {
  readonly bridge: RoomControlBridgePort
  readonly isSandbox: () => boolean
  readonly isPaused: () => boolean
  readonly setPaused: (paused: boolean) => void
  readonly nextRandomU32: () => number
  readonly broadcast: (message: string, color?: number) => number
}

/**
 * Pluggable room-control handler interface.
 * Each control registers a factory `() => RoomControlHandler` in `RoomControlRegistry`,
 * so every game room receives an isolated handler instance with its own local state.
 */
export interface RoomControlHandler {
  readonly spec: RoomControlSpec

  validate?(input: RoomControlApplyInput): void

  apply(
    ctx: RoomControlHandlerContext,
    input: RoomControlApplyInput,
  ): RoomControlHandlerOutput

  revert?(
    ctx: RoomControlHandlerContext,
    reason: 'disabled' | 'cancelled' | 'expired' | 'reset',
    autoBroadcast: boolean,
  ): RoomControlHandlerOutput

  onTick?(
    ctx: RoomControlHandlerContext,
    state: ActiveRoomModifierState,
    frame: number,
    nowEpochMs: number,
  ): void
}

export type RoomControlHandlerFactory = () => RoomControlHandler
