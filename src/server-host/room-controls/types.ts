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
  readonly locked: boolean
  readonly maxPlayers: number
  readonly initialMaxPlayers: number
  readonly slowMo: boolean
  readonly keepEmptyAlive: boolean
  readonly emptyExtendedUntilMs: number | null
  readonly active: Readonly<Record<string, ActiveRoomModifierState>>
  readonly supportedControlIds: readonly string[]
}

export type RoomControlErrorCode =
  | 'SANDBOX_REQUIRED'
  | 'SANDBOX_IRREVERSIBLE'
  | 'CONFIRMATION_REQUIRED'
  | 'CONTROL_NOT_IMPLEMENTED'
  | 'INSUFFICIENT_PERMISSION'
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
      /** Atomic RBAC precondition: reject with 403 `INSUFFICIENT_PERMISSION` if sandbox state or sandbox controls are involved. */
      readonly requireNonSandbox?: boolean | undefined
    }
  | {
      readonly action: 'cancel'
      readonly controlId: string
      readonly autoBroadcast?: boolean | undefined
      /** Atomic RBAC precondition: reject with 403 `INSUFFICIENT_PERMISSION` if cancelling a sandbox control. */
      readonly requireNonSandbox?: boolean | undefined
    }
  | {
      readonly action: 'reset_all'
      readonly confirmed?: boolean | undefined
      readonly autoBroadcast?: boolean | undefined
      /** Atomic RBAC precondition: reject with 403 `INSUFFICIENT_PERMISSION` if sandbox is enabled or any active modifier requires sandbox. */
      readonly requireNonSandbox?: boolean | undefined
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

export type RoomControlDropRateMode = '1x' | '2x' | '3x' | '5x' | '10x' | '0-NoDrop'

export type RoomControlDropPoolOverride =
  | null
  | 'runes_all'
  | 'runes_midhigh'
  | 'gems_all'
  | 'gems_perfect'
  | 'charms_jewels'

export type RoomControlMonsterAura =
  | null
  | 'fanaticism'
  | 'conviction'
  | 'might'
  | 'holy_freeze'
  | 'random'

export type RoomControlPlayerAura =
  | 'redemption'
  | 'meditation'
  | 'fanaticism'
  | 'vigor'
  | 'holy_shock'

export type RoomControlSecretPortalKind = 'cow' | 'uber_tristram'

export interface RoomControlKernelModifiersPatch {
  readonly stopSpawn?: boolean | undefined
  readonly disablePvp?: boolean | undefined
  readonly disableLoot?: boolean | undefined
  readonly godMode?: boolean | undefined
  readonly godModeTarget?: string | undefined
  readonly simulatedPlayers?: number | undefined
  readonly dropRateMode?: RoomControlDropRateMode | undefined
  readonly bonusMf?: number | undefined
  readonly bonusMfTarget?: string | undefined
  readonly xpMult?: number | undefined
  readonly xpTarget?: string | undefined
  readonly gfMult?: number | undefined
  readonly gfTarget?: string | undefined
  readonly runeWeightMult?: number | undefined
  readonly densityMult?: number | undefined
  readonly champRatioMult?: number | undefined
  readonly monHpMult?: number | undefined
  readonly monDmgMult?: number | undefined
  readonly monSpdMult?: number | undefined
  readonly monResDelta?: number | undefined
  readonly alvlBonus?: number | undefined
  readonly allAreas85?: boolean | undefined
  readonly forceDropQuality?: 0 | 5 | 7 | undefined
  readonly uniqueAllowDupes?: boolean | undefined
  readonly uniqueIgnoreTc?: boolean | undefined
  readonly dropPoolOverride?: RoomControlDropPoolOverride | undefined
  readonly potionFlood?: boolean | undefined
  readonly lootPinataMult?: number | undefined
  readonly dcloneArmed?: boolean | undefined
  readonly uberTristramBossesArmed?: boolean | undefined
  readonly monChaosAura?: RoomControlMonsterAura | undefined
  readonly allUniqueMon?: boolean | undefined
  readonly oneHp?: boolean | undefined
  readonly infManaTarget?: string | null | undefined
}

export interface RoomControlRecallTownResult {
  readonly recalledCount: number
  readonly alreadyInTownCount: number
  readonly failedCount: number
}

export interface RoomControlClearGroundResult {
  readonly clearedCount: number
  readonly keptCount: number
}

export type RoomControlSpawnBossFailureReason =
  | 'NO_ALIVE_PLAYER'
  | 'TARGET_IN_TOWN'
  | 'MONSTER_CAP_REACHED'
  | 'SPAWN_FAILED'

export interface RoomControlSpawnBossResult {
  readonly ok: boolean
  readonly reason?: RoomControlSpawnBossFailureReason | undefined
  readonly classId: number
  readonly unitId: number
  readonly targetCharName: string | null
  readonly x: number
  readonly y: number
  readonly liveHostileCount?: number | undefined
}

export interface RoomControlOpenPortalResult {
  readonly ok: boolean
  readonly portal: RoomControlSecretPortalKind
  readonly destLevel: number
  readonly townLevel: number
  readonly portalUnitId: number
  readonly x: number
  readonly y: number
}

/**
 * Narrow kernel bridge contract consumed by `RoomControlController` and all control handlers.
 * Implemented by `RoomControlKernelAdapter113c` in production and easily faked in unit tests.
 */
export interface RoomControlBridgePort {
  readonly difficulty: number
  readonly frame: number
  readonly initSeed: number
  readonly isExpansion: boolean
  readonly initialMaxPlayers: number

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

  setKernelModifiers(patch: RoomControlKernelModifiersPatch): void

  clearAllKernelModifiers(): void

  clearAllHostility(): number

  recallPlayersToTown(targetCharName: string | null): RoomControlRecallTownResult

  clearGroundItems(keepValuable: boolean): RoomControlClearGroundResult

  applyLiveMonsterHp(): number

  applyLiveMonsterSpeed(): number

  applyLiveMonsterResist(): number

  applyLiveMonsterAura(): number

  promoteLiveMonstersUnique(maxBatch?: number): number

  syncPlayerTurbo(enabled: boolean, targetCharName: string | null): number

  refillPlayerManaStamina(targetCharName: string | null): number

  syncPlayerAura(
    aura: RoomControlPlayerAura | null,
    targetCharName: string | null,
  ): number

  spawnBossNearPlayer(
    bossClassId: number,
    targetCharName: string | null,
  ): RoomControlSpawnBossResult

  /**
   * Optional read-only preflight check for `fun_drop_boss` (verifying alive target, non-town room,
   * and live hostile monster cap `< 512`) so rejected calls fail before latching Sandbox Mode.
   */
  canSpawnBossNearPlayer?(
    targetCharName: string | null,
  ): RoomControlSpawnBossFailureReason | null

  sendFireworksWaveToTarget(waveIdx: number, targetCharName: string | null): number

  sendPlaySoundToTarget(soundCode: number, targetCharName: string | null): number

  broadcastDcloneWalksEvent(): number

  openSecretPortal(
    portal: RoomControlSecretPortalKind,
    targetCharName: string | null,
  ): RoomControlOpenPortalResult

  forceSaveAllPlayers(): number

  setMaxPlayersForAdmin(maxPlayers: number): void

  resetEmptySinceTimer(): void
}

export interface RoomControlControllerOptions {
  readonly initialMaxPlayers?: number | undefined
  readonly forceSaveAllPlayers?: (() => number) | undefined
  readonly onMaxPlayersChanged?: ((maxPlayers: number) => void) | undefined
  readonly onLockedChanged?: ((locked: boolean) => void) | undefined
  readonly onEmptyLifetimeExtended?:
    | ((extendedUntilMs: number | null, keepEmptyAlive: boolean) => void)
    | undefined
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

export interface RoomControlSubControlRequest {
  readonly controlId: string
  readonly enabled?: boolean | undefined
  readonly value?: RoomControlValue | undefined
  readonly opts?: Readonly<Record<string, unknown>> | undefined
  readonly target?: string | undefined
  readonly durationSec?: number | null | undefined
}

export interface RoomControlSubControlResult {
  readonly controlId: string
  readonly active: boolean
  readonly metrics?: Readonly<Record<string, unknown>> | undefined
}

export interface RoomControlForceSaveResult {
  readonly savedCount: number
  readonly skippedSandbox: boolean
}

export interface RoomControlHandlerContext {
  readonly bridge: RoomControlBridgePort
  readonly isSandbox: () => boolean
  readonly isPaused: () => boolean
  readonly setPaused: (paused: boolean) => void
  readonly isLocked: () => boolean
  readonly setLocked: (locked: boolean) => void
  readonly getMaxPlayers: () => number
  readonly getInitialMaxPlayers: () => number
  readonly setMaxPlayers: (maxPlayers: number) => void
  readonly isSlowMo: () => boolean
  readonly setSlowMo: (slowMo: boolean) => void
  readonly isKeepEmptyAlive: () => boolean
  readonly getEmptyExtendedUntilMs: () => number | null
  readonly setEmptyLifetime: (extendedUntilMs: number | null, keepEmptyAlive: boolean) => void
  readonly forceSaveAllPlayers: () => RoomControlForceSaveResult
  readonly cancelPeer: (controlId: string) => boolean
  readonly applySubControl: (req: RoomControlSubControlRequest) => RoomControlSubControlResult
  readonly scheduleFrameTask: (
    delayFrames: number,
    callback: (ctx: RoomControlHandlerContext, frame: number) => void,
    tag?: string,
  ) => void
  readonly clearScheduledFrameTasks: (tag?: string) => void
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

  /**
   * Optional dynamic high-risk predicate evaluated BEFORE Sandbox Mode is latched
   * (e.g. `fun_polymorph` requires `confirmed: true` when `opts.mob === 'dolls'`).
   */
  isHighRisk?(input: RoomControlApplyInput): boolean

  /**
   * Optional read-only runtime precondition check evaluated AFTER `validate` and `highRisk`
   * confirmation and STRICTLY BEFORE latching Sandbox Mode ON (e.g. Expansion-only checks
   * and `fun_drop_boss` town/cap checks).
   */
  precheck?(ctx: RoomControlHandlerContext, input: RoomControlApplyInput): void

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

export interface RoomControlRegistrar {
  register(controlId: string, factory: RoomControlHandlerFactory): this
}
