/**
 * @file src/server-host/room-controls/controller.ts
 * Per-room modular control coordinator (`RoomControlController`) and pluggable handler
 * registry (`RoomControlRegistry`).
 *
 * Strictly deterministic: timestamps (`nowEpochMs`) are always supplied by the caller,
 * and random rolls use an internal XorShift32 PRNG seeded from `bridge.initSeed`.
 */

import { getRoomControlSpec } from './catalog.ts'
import { registerAllRoomControlHandlers } from './handlers/register-all.ts'
import {
  RoomControlError,
  type ActiveRoomModifierState,
  type RoomControlApplyInput,
  type RoomControlBridgePort,
  type RoomControlCommand,
  type RoomControlControllerOptions,
  type RoomControlExecuteResult,
  type RoomControlForceSaveResult,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerFactory,
  type RoomControlHandlerOutput,
  type RoomControlRegistrar,
  type RoomControlSnapshot,
  type RoomControlSubControlRequest,
  type RoomControlSubControlResult,
  type RoomControlValue,
} from './types.ts'

const MAX_DURATION_SEC = 86_400
const MAX_SCHEDULED_FRAME_TASKS = 64

interface ScheduledFrameTask {
  readonly targetFrame: number
  readonly tag: string | undefined
  readonly callback: (ctx: RoomControlHandlerContext, frame: number) => void
}

interface ActiveExecutionScope {
  readonly target: string
  readonly durationSec: number | null
  readonly nowEpochMs: number
}

function clampMaxPlayers(raw: number): number {
  if (!Number.isFinite(raw)) return 8
  return Math.max(1, Math.min(8, Math.trunc(raw)))
}

export class RoomControlRegistry implements RoomControlRegistrar {
  private readonly factories = new Map<string, RoomControlHandlerFactory>()

  register(controlId: string, factory: RoomControlHandlerFactory): this {
    this.factories.set(controlId, factory)
    return this
  }

  has(controlId: string): boolean {
    return this.factories.has(controlId)
  }

  createInstance(controlId: string): RoomControlHandler | undefined {
    const factory = this.factories.get(controlId)
    return factory !== undefined ? factory() : undefined
  }

  listSupportedIds(): readonly string[] {
    const ids = new Set<string>(this.factories.keys())
    ids.add('ctrl_reset_all')
    return Array.from(ids).sort()
  }
}

export function createDefaultRoomControlRegistry(): RoomControlRegistry {
  return registerAllRoomControlHandlers(new RoomControlRegistry())
}

export class RoomControlController {
  private readonly bridge: RoomControlBridgePort
  private readonly registry: RoomControlRegistry
  private readonly options: RoomControlControllerOptions
  private readonly handlers = new Map<string, RoomControlHandler>()
  private readonly activeModifiers = new Map<string, ActiveRoomModifierState>()
  private readonly scheduledFrameTasks: ScheduledFrameTask[] = []
  private readonly initialMaxPlayersVal: number
  private sandbox = false
  private sandboxEnabledAtMsVal: number | null = null
  private paused = false
  private locked = false
  private maxPlayersVal: number
  private slowMo = false
  private keepEmptyAliveVal = false
  private emptyExtendedUntilMsVal: number | null = null
  private prngState: number
  private tickHandlerCount = 0
  private disposed = false

  constructor(
    bridge: RoomControlBridgePort,
    registry: RoomControlRegistry = createDefaultRoomControlRegistry(),
    options: RoomControlControllerOptions = {},
  ) {
    this.bridge = bridge
    this.registry = registry
    this.options = options
    const rawInitialMax =
      options.initialMaxPlayers !== undefined
        ? options.initialMaxPlayers
        : bridge.initialMaxPlayers
    this.initialMaxPlayersVal = clampMaxPlayers(rawInitialMax)
    this.maxPlayersVal = this.initialMaxPlayersVal
    const initialSeed = (bridge.initSeed ^ 0x9e3779b9) >>> 0
    this.prngState = initialSeed === 0 ? 0x243f6a88 : initialSeed
  }

  get isSandbox(): boolean {
    return this.sandbox
  }

  get sandboxEnabledAtMs(): number | null {
    return this.sandboxEnabledAtMsVal
  }

  get isPaused(): boolean {
    return this.paused
  }

  get isLocked(): boolean {
    return this.locked
  }

  get maxPlayers(): number {
    return this.maxPlayersVal
  }

  get initialMaxPlayers(): number {
    return this.initialMaxPlayersVal
  }

  get isSlowMo(): boolean {
    return this.slowMo
  }

  get keepEmptyAlive(): boolean {
    return this.keepEmptyAliveVal
  }

  get emptyExtendedUntilMs(): number | null {
    return this.emptyExtendedUntilMsVal
  }

  get activeModifierCount(): number {
    return this.activeModifiers.size
  }

  get hasActiveTickHandlers(): boolean {
    return this.tickHandlerCount > 0 || this.scheduledFrameTasks.length > 0
  }

  getSnapshot(): RoomControlSnapshot {
    const active: Record<string, ActiveRoomModifierState> = {}
    for (const [id, state] of this.activeModifiers) {
      active[id] = {
        controlId: state.controlId,
        value: state.value,
        opts: { ...state.opts },
        target: state.target,
        startedAtMs: state.startedAtMs,
        expiresAtMs: state.expiresAtMs,
      }
    }
    return {
      sandbox: this.sandbox,
      sandboxEnabledAtMs: this.sandboxEnabledAtMsVal,
      paused: this.paused,
      locked: this.locked,
      maxPlayers: this.maxPlayersVal,
      initialMaxPlayers: this.initialMaxPlayersVal,
      slowMo: this.slowMo,
      keepEmptyAlive: this.keepEmptyAliveVal,
      emptyExtendedUntilMs: this.emptyExtendedUntilMsVal,
      active,
      supportedControlIds: this.registry.listSupportedIds(),
    }
  }

  enableSandbox(
    nowEpochMs: number,
    autoBroadcast = true,
  ): {
    readonly newlyEnabled: boolean
    readonly broadcastSent: number
    readonly snapshot: RoomControlSnapshot
  } {
    if (this.sandbox) {
      return {
        newlyEnabled: false,
        broadcastSent: 0,
        snapshot: this.getSnapshot(),
      }
    }
    this.sandbox = true
    this.sandboxEnabledAtMsVal = nowEpochMs
    const broadcastSent = autoBroadcast
      ? this.broadcastMessage(
          '[Sandbox] Sandbox Mode enabled for this room. Character saves & ladder updates are disabled.',
          0x04,
        )
      : 0
    return {
      newlyEnabled: true,
      broadcastSent,
      snapshot: this.getSnapshot(),
    }
  }

  execute(command: RoomControlCommand, nowEpochMs: number): RoomControlExecuteResult {
    switch (command.action) {
      case 'set_sandbox': {
        if (!command.enabled) {
          if (this.sandbox) {
            throw new RoomControlError(
              'SANDBOX_IRREVERSIBLE',
              'Sandbox mode cannot be disabled once enabled for a room.',
              400,
            )
          }
          return {
            ok: true,
            action: 'set_sandbox',
            sandboxAutoEnabled: false,
            broadcastSent: 0,
            snapshot: this.getSnapshot(),
          }
        }
        const res = this.enableSandbox(nowEpochMs, command.autoBroadcast !== false)
        return {
          ok: true,
          action: 'set_sandbox',
          sandboxAutoEnabled: res.newlyEnabled,
          broadcastSent: res.broadcastSent,
          snapshot: res.snapshot,
        }
      }

      case 'reset_all': {
        if (command.requireNonSandbox === true) {
          this.assertNonSandboxForReset()
        }
        if (command.confirmed !== true) {
          throw new RoomControlError(
            'CONFIRMATION_REQUIRED',
            'Resetting all room modifiers requires explicit confirmation (confirmed: true).',
            400,
          )
        }
        return this.executeResetAll(command.autoBroadcast !== false)
      }

      case 'cancel': {
        return this.executeCancel(
          command.controlId,
          command.autoBroadcast !== false,
          command.requireNonSandbox === true,
        )
      }

      case 'execute': {
        const trimmedControlId =
          typeof command.controlId === 'string' ? command.controlId.trim() : ''
        if (trimmedControlId === 'ctrl_reset_all') {
          if (command.requireNonSandbox === true) {
            this.assertNonSandboxForReset()
          }
          if (command.confirmed !== true) {
            throw new RoomControlError(
              'CONFIRMATION_REQUIRED',
              'ctrl_reset_all requires explicit confirmation (confirmed: true).',
              400,
            )
          }
          return this.executeResetAll(command.autoBroadcast !== false)
        }
        return this.executeControl(command, nowEpochMs)
      }
    }
  }

  checkExpirations(nowEpochMs: number): number {
    if (this.disposed || this.activeModifiers.size === 0) return 0
    const expiredIds: string[] = []
    for (const [id, state] of this.activeModifiers) {
      if (state.expiresAtMs !== null && nowEpochMs >= state.expiresAtMs) {
        expiredIds.push(id)
      }
    }
    if (expiredIds.length === 0) return 0
    const ctx = this.createContext({ target: 'all', durationSec: null, nowEpochMs })
    for (let i = 0; i < expiredIds.length; i++) {
      const id = expiredIds[i]!
      this.activeModifiers.delete(id)
      const handler = this.handlers.get(id)
      if (handler !== undefined && handler.revert !== undefined) {
        const out = handler.revert(ctx, 'expired', true)
        if (out.broadcastMessage !== undefined) {
          this.broadcastMessage(out.broadcastMessage, out.broadcastColor)
        }
      }
    }
    this.recountTickHandlers()
    return expiredIds.length
  }

  onFrameTick(frame: number, nowEpochMs: number): void {
    if (this.disposed || this.paused || !this.hasActiveTickHandlers) return
    this.prngState = ((this.prngState ^ ((frame + 1) * 0x45d9f3b)) >>> 0) || 0x243f6a88
    const ctx = this.createContext({ target: 'all', durationSec: null, nowEpochMs })

    if (this.tickHandlerCount > 0) {
      const snapshot = Array.from(this.activeModifiers.entries())
      for (let i = 0; i < snapshot.length; i++) {
        const pair = snapshot[i]!
        const id = pair[0]
        const state = pair[1]
        if (!this.activeModifiers.has(id)) continue
        const handler = this.handlers.get(id)
        if (handler !== undefined && handler.onTick !== undefined) {
          handler.onTick(ctx, state, frame, nowEpochMs)
        }
      }
    }

    if (this.scheduledFrameTasks.length > 0) {
      const due: ScheduledFrameTask[] = []
      let writeIdx = 0
      for (let i = 0; i < this.scheduledFrameTasks.length; i++) {
        const task = this.scheduledFrameTasks[i]!
        if (frame >= task.targetFrame) {
          due.push(task)
        } else {
          this.scheduledFrameTasks[writeIdx++] = task
        }
      }
      this.scheduledFrameTasks.length = writeIdx
      for (let i = 0; i < due.length; i++) {
        due[i]!.callback(ctx, frame)
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.activeModifiers.clear()
    this.scheduledFrameTasks.length = 0
    this.tickHandlerCount = 0
    this.paused = false
    this.locked = false
    this.slowMo = false
    this.keepEmptyAliveVal = false
    this.emptyExtendedUntilMsVal = null
    this.bridge.setMonsterSpawnClassOverride(null)
    this.bridge.clearAllKernelModifiers()
  }

  private getOrCreateHandler(controlId: string): RoomControlHandler | undefined {
    const existing = this.handlers.get(controlId)
    if (existing !== undefined) return existing
    const created = this.registry.createInstance(controlId)
    if (created !== undefined) {
      this.handlers.set(controlId, created)
    }
    return created
  }

  private hasActiveSandboxModifier(): boolean {
    for (const [id, state] of this.activeModifiers) {
      if (getRoomControlSpec(id)?.requiresSandbox === true) return true
      if (getRoomControlSpec(state.controlId)?.requiresSandbox === true) return true
    }
    return false
  }

  private assertNonSandboxForReset(): void {
    if (this.sandbox || this.hasActiveSandboxModifier()) {
      throw new RoomControlError(
        'INSUFFICIENT_PERMISSION',
        'Sandbox control permission (rooms:control_sandbox) is required to reset a sandboxed room.',
        403,
        { requiredPermission: 'rooms:control_sandbox', controlId: 'ctrl_reset_all' },
      )
    }
  }

  private executeControl(
    command: Extract<RoomControlCommand, { readonly action: 'execute' }>,
    nowEpochMs: number,
  ): RoomControlExecuteResult {
    const controlId = typeof command.controlId === 'string' ? command.controlId.trim() : ''
    if (controlId.length === 0) {
      throw new RoomControlError('BAD_REQUEST', 'controlId is required.', 400)
    }

    if (
      command.requireNonSandbox === true &&
      (command.enableSandbox === true || getRoomControlSpec(controlId)?.requiresSandbox === true)
    ) {
      throw new RoomControlError(
        'INSUFFICIENT_PERMISSION',
        `Sandbox control permission (rooms:control_sandbox) is required for '${controlId}'.`,
        403,
        { requiredPermission: 'rooms:control_sandbox', controlId },
      )
    }

    const handler = this.getOrCreateHandler(controlId)
    if (handler === undefined) {
      const catalogSpec = getRoomControlSpec(controlId)
      if (catalogSpec !== undefined) {
        throw new RoomControlError(
          'CONTROL_NOT_IMPLEMENTED',
          `Room control '${controlId}' is reserved in the 55-control catalog but not implemented yet.`,
          501,
          { controlId, category: catalogSpec.category },
        )
      }
      throw new RoomControlError('BAD_REQUEST', `Unknown room control: '${controlId}'.`, 400)
    }

    const spec = handler.spec
    const autoBroadcast = command.autoBroadcast !== false
    const target =
      typeof command.target === 'string' && command.target.trim().length > 0
        ? command.target.trim()
        : 'all'

    let durationSec: number | null = null
    if (command.durationSec !== undefined) {
      if (
        typeof command.durationSec !== 'number' ||
        !Number.isFinite(command.durationSec) ||
        command.durationSec < 0 ||
        command.durationSec > MAX_DURATION_SEC
      ) {
        throw new RoomControlError(
          'BAD_REQUEST',
          `durationSec must be a finite number in [0, ${MAX_DURATION_SEC}].`,
          400,
        )
      }
      durationSec = Math.floor(command.durationSec)
    }

    const rawOpts: Record<string, unknown> =
      command.opts !== undefined && typeof command.opts === 'object' && command.opts !== null
        ? { ...command.opts }
        : {}

    let resolvedValue: RoomControlValue
    if (spec.kind === 'toggle') {
      resolvedValue =
        command.enabled !== undefined
          ? Boolean(command.enabled)
          : command.value !== undefined
            ? Boolean(command.value)
            : true
    } else if (command.value !== undefined) {
      resolvedValue = command.value
    } else if (command.enabled !== undefined) {
      resolvedValue = Boolean(command.enabled)
    } else {
      resolvedValue = true
    }

    const applyInput: RoomControlApplyInput = {
      value: resolvedValue,
      opts: rawOpts,
      target,
      durationSec,
      autoBroadcast,
      nowEpochMs,
    }

    // Disabling a toggle never requires high-risk confirmation or sandbox enablement.
    const isToggleDisable = spec.kind === 'toggle' && resolvedValue === false
    if (isToggleDisable) {
      const ctx = this.createContext({ target, durationSec, nowEpochMs })
      const wasActive = this.activeModifiers.delete(controlId)
      this.recountTickHandlers()
      let metrics: Readonly<Record<string, unknown>> | undefined
      let broadcastSent = 0
      if (wasActive && handler.revert !== undefined) {
        const out = handler.revert(ctx, 'disabled', autoBroadcast)
        metrics = out.metrics
        if (out.broadcastMessage !== undefined) {
          broadcastSent += this.broadcastMessage(out.broadcastMessage, out.broadcastColor)
        }
      }
      return {
        ok: true,
        action: 'execute',
        controlId,
        active: false,
        metrics,
        broadcastSent,
        snapshot: this.getSnapshot(),
      }
    }

    // Validate parameters, confirmation (including dynamic highRisk predicates such as
    // `fun_polymorph` with `opts.mob === 'dolls'`), and read-only runtime preconditions
    // BEFORE touching sandbox state so rejected requests never poison a normal room.
    if (handler.validate !== undefined) {
      handler.validate(applyInput)
    }
    const isDynamicHighRisk =
      handler.isHighRisk !== undefined && handler.isHighRisk(applyInput)
    if ((spec.highRisk || isDynamicHighRisk) && command.confirmed !== true) {
      throw new RoomControlError(
        'CONFIRMATION_REQUIRED',
        `High-risk control '${controlId}' requires explicit confirmation (confirmed: true).`,
        400,
        { controlId },
      )
    }

    const ctx = this.createContext({ target, durationSec, nowEpochMs })
    if (handler.precheck !== undefined) {
      handler.precheck(ctx, applyInput)
    }

    const wasAlreadySandbox = this.sandbox
    const needsSandboxAutoEnable = spec.requiresSandbox && !wasAlreadySandbox
    if (needsSandboxAutoEnable && command.enableSandbox !== true) {
      throw new RoomControlError(
        'SANDBOX_REQUIRED',
        `Control '${controlId}' requires Sandbox Mode. Enable sandbox first or pass enableSandbox: true.`,
        409,
        { controlId },
      )
    }

    // Latch sandbox silently before `handler.apply` so handlers observe `ctx.isSandbox() === true`,
    // deferring the `[Sandbox]` broadcast until `apply()` succeeds. If `apply()` rejects with a
    // `RoomControlError` (e.g. `SPAWN_FAILED` / no walkable tile), roll back the fresh latch so
    // rejected 400 calls never irreversibly poison a normal room or emit spurious broadcasts.
    if (needsSandboxAutoEnable) {
      this.sandbox = true
      this.sandboxEnabledAtMsVal = nowEpochMs
    }

    let out: RoomControlHandlerOutput
    try {
      out = handler.apply(ctx, applyInput)
    } catch (err) {
      if (needsSandboxAutoEnable && err instanceof RoomControlError) {
        this.sandbox = false
        this.sandboxEnabledAtMsVal = null
      }
      throw err
    }

    let sandboxAutoEnabled = false
    let broadcastSent = 0
    if (needsSandboxAutoEnable) {
      sandboxAutoEnabled = true
      if (autoBroadcast) {
        broadcastSent += this.broadcastMessage(
          '[Sandbox] Sandbox Mode enabled for this room. Character saves & ladder updates are disabled.',
          0x04,
        )
      }
    }

    const shouldBeActive =
      out.active !== undefined ? out.active : spec.kind !== 'button' && spec.kind !== 'preset'
    if (shouldBeActive) {
      const expiresAtMs =
        spec.timed && durationSec !== null && durationSec > 0
          ? nowEpochMs + durationSec * 1000
          : null
      this.activeModifiers.set(controlId, {
        controlId,
        value: out.storedValue !== undefined ? out.storedValue : resolvedValue,
        opts: out.storedOpts !== undefined ? { ...out.storedOpts } : rawOpts,
        target,
        startedAtMs: nowEpochMs,
        expiresAtMs,
      })
    } else {
      this.activeModifiers.delete(controlId)
    }
    this.recountTickHandlers()

    if (out.broadcastMessage !== undefined) {
      broadcastSent += this.broadcastMessage(out.broadcastMessage, out.broadcastColor)
    }

    return {
      ok: true,
      action: 'execute',
      controlId,
      sandboxAutoEnabled,
      active: shouldBeActive,
      metrics: out.metrics,
      broadcastSent,
      snapshot: this.getSnapshot(),
    }
  }

  private executeCancel(
    controlIdRaw: string,
    autoBroadcast: boolean,
    requireNonSandbox = false,
  ): RoomControlExecuteResult {
    const controlId = typeof controlIdRaw === 'string' ? controlIdRaw.trim() : ''
    if (controlId.length === 0) {
      throw new RoomControlError('BAD_REQUEST', 'controlId is required.', 400)
    }
    if (requireNonSandbox && getRoomControlSpec(controlId)?.requiresSandbox === true) {
      throw new RoomControlError(
        'INSUFFICIENT_PERMISSION',
        `Sandbox control permission (rooms:control_sandbox) is required to cancel '${controlId}'.`,
        403,
        { requiredPermission: 'rooms:control_sandbox', controlId },
      )
    }
    if (!this.registry.has(controlId) && getRoomControlSpec(controlId) === undefined) {
      throw new RoomControlError('BAD_REQUEST', `Unknown room control: '${controlId}'.`, 400)
    }
    const wasActive = this.activeModifiers.delete(controlId)
    this.recountTickHandlers()
    let metrics: Readonly<Record<string, unknown>> | undefined
    let broadcastSent = 0
    if (wasActive) {
      const handler = this.handlers.get(controlId)
      if (handler !== undefined && handler.revert !== undefined) {
        const out = handler.revert(this.createContext(), 'cancelled', autoBroadcast)
        metrics = out.metrics
        if (out.broadcastMessage !== undefined) {
          broadcastSent += this.broadcastMessage(out.broadcastMessage, out.broadcastColor)
        }
      }
    }
    return {
      ok: true,
      action: 'cancel',
      controlId,
      active: false,
      metrics,
      broadcastSent,
      snapshot: this.getSnapshot(),
    }
  }

  private executeResetAll(autoBroadcast: boolean): RoomControlExecuteResult {
    const ctx = this.createContext()
    const revertedIds: string[] = []
    for (const id of Array.from(this.activeModifiers.keys())) {
      this.activeModifiers.delete(id)
      revertedIds.push(id)
      const handler = this.handlers.get(id)
      if (handler !== undefined && handler.revert !== undefined) {
        handler.revert(ctx, 'reset', false)
      }
    }
    this.scheduledFrameTasks.length = 0
    this.paused = false
    this.slowMo = false
    const wasLocked = this.locked
    this.locked = false
    const prevMaxPlayers = this.maxPlayersVal
    this.maxPlayersVal = this.initialMaxPlayersVal
    const hadEmptyExtend = this.keepEmptyAliveVal || this.emptyExtendedUntilMsVal !== null
    this.keepEmptyAliveVal = false
    this.emptyExtendedUntilMsVal = null
    this.tickHandlerCount = 0

    this.bridge.setMonsterSpawnClassOverride(null)
    this.bridge.clearAllKernelModifiers()
    if (prevMaxPlayers !== this.initialMaxPlayersVal) {
      this.bridge.setMaxPlayersForAdmin(this.initialMaxPlayersVal)
      if (this.options.onMaxPlayersChanged !== undefined) {
        this.options.onMaxPlayersChanged(this.initialMaxPlayersVal)
      }
    }
    if (wasLocked && this.options.onLockedChanged !== undefined) {
      this.options.onLockedChanged(false)
    }
    if (hadEmptyExtend) {
      this.bridge.resetEmptySinceTimer()
      if (this.options.onEmptyLifetimeExtended !== undefined) {
        this.options.onEmptyLifetimeExtended(null, false)
      }
    }

    const broadcastSent = autoBroadcast
      ? this.broadcastMessage(
          this.sandbox
            ? '[Sandbox] All room modifiers have been reset (Sandbox Mode remains active).'
            : '[Admin] All room modifiers have been reset.',
          0x04,
        )
      : 0

    return {
      ok: true,
      action: 'reset_all',
      controlId: 'ctrl_reset_all',
      active: false,
      metrics: { revertedCount: revertedIds.length, revertedIds },
      broadcastSent,
      snapshot: this.getSnapshot(),
    }
  }

  private cancelPeerInternal(controlIdRaw: string, scope?: ActiveExecutionScope): boolean {
    const controlId = controlIdRaw.trim()
    if (controlId.length === 0) return false
    const wasActive = this.activeModifiers.delete(controlId)
    if (!wasActive) return false
    this.recountTickHandlers()
    const handler = this.handlers.get(controlId)
    if (handler !== undefined && handler.revert !== undefined) {
      handler.revert(this.createContext(scope), 'cancelled', false)
    }
    return true
  }

  private applySubControlInternal(
    req: RoomControlSubControlRequest,
    parentScope?: ActiveExecutionScope,
  ): RoomControlSubControlResult {
    const controlId = typeof req.controlId === 'string' ? req.controlId.trim() : ''
    if (controlId.length === 0) {
      throw new RoomControlError('BAD_REQUEST', 'Sub-control controlId is required.', 400)
    }
    const handler = this.getOrCreateHandler(controlId)
    if (handler === undefined) {
      const catalogSpec = getRoomControlSpec(controlId)
      if (catalogSpec !== undefined) {
        throw new RoomControlError(
          'CONTROL_NOT_IMPLEMENTED',
          `Sub-control '${controlId}' is reserved in the 55-control catalog but not implemented yet.`,
          501,
          { controlId, category: catalogSpec.category },
        )
      }
      throw new RoomControlError('BAD_REQUEST', `Unknown room sub-control: '${controlId}'.`, 400)
    }

    const spec = handler.spec
    const target =
      req.target !== undefined && req.target.trim().length > 0
        ? req.target.trim()
        : (parentScope?.target ?? 'all')
    const durationSec =
      req.durationSec !== undefined ? req.durationSec : (parentScope?.durationSec ?? null)
    const nowEpochMs = parentScope?.nowEpochMs ?? 0
    const rawOpts: Record<string, unknown> =
      req.opts !== undefined && typeof req.opts === 'object' && req.opts !== null
        ? { ...req.opts }
        : {}

    let resolvedValue: RoomControlValue
    if (spec.kind === 'toggle') {
      resolvedValue =
        req.enabled !== undefined
          ? Boolean(req.enabled)
          : req.value !== undefined
            ? Boolean(req.value)
            : true
    } else if (req.value !== undefined) {
      resolvedValue = req.value
    } else if (req.enabled !== undefined) {
      resolvedValue = Boolean(req.enabled)
    } else {
      resolvedValue = true
    }

    const applyInput: RoomControlApplyInput = {
      value: resolvedValue,
      opts: rawOpts,
      target,
      durationSec,
      autoBroadcast: false,
      nowEpochMs,
    }
    if (handler.validate !== undefined) {
      handler.validate(applyInput)
    }

    const childScope: ActiveExecutionScope = { target, durationSec, nowEpochMs }
    const childCtx = this.createContext(childScope)
    if (handler.precheck !== undefined) {
      handler.precheck(childCtx, applyInput)
    }
    const out = handler.apply(childCtx, applyInput)
    const shouldBeActive =
      out.active !== undefined ? out.active : spec.kind !== 'button' && spec.kind !== 'preset'

    if (shouldBeActive) {
      const expiresAtMs =
        spec.timed && durationSec !== null && durationSec > 0
          ? nowEpochMs + durationSec * 1000
          : null
      this.activeModifiers.set(controlId, {
        controlId,
        value: out.storedValue !== undefined ? out.storedValue : resolvedValue,
        opts: out.storedOpts !== undefined ? { ...out.storedOpts } : rawOpts,
        target,
        startedAtMs: nowEpochMs,
        expiresAtMs,
      })
    } else {
      this.activeModifiers.delete(controlId)
    }
    this.recountTickHandlers()

    return {
      controlId,
      active: shouldBeActive,
      ...(out.metrics !== undefined ? { metrics: out.metrics } : {}),
    }
  }

  private scheduleFrameTaskInternal(
    delayFrames: number,
    callback: (ctx: RoomControlHandlerContext, frame: number) => void,
    tag?: string,
  ): void {
    if (this.disposed) return
    const safeDelay = Number.isFinite(delayFrames) ? Math.max(1, Math.floor(delayFrames)) : 1
    if (this.scheduledFrameTasks.length >= MAX_SCHEDULED_FRAME_TASKS) {
      this.scheduledFrameTasks.shift()
    }
    this.scheduledFrameTasks.push({
      targetFrame: this.bridge.frame + safeDelay,
      tag,
      callback,
    })
  }

  private clearScheduledFrameTasksInternal(tag?: string): void {
    if (tag === undefined) {
      this.scheduledFrameTasks.length = 0
      return
    }
    let writeIdx = 0
    for (let i = 0; i < this.scheduledFrameTasks.length; i++) {
      const task = this.scheduledFrameTasks[i]!
      if (task.tag !== tag) {
        this.scheduledFrameTasks[writeIdx++] = task
      }
    }
    this.scheduledFrameTasks.length = writeIdx
  }

  private forceSaveAllPlayersInternal(): RoomControlForceSaveResult {
    if (this.sandbox) {
      return { savedCount: 0, skippedSandbox: true }
    }
    const savedCount =
      this.options.forceSaveAllPlayers !== undefined
        ? this.options.forceSaveAllPlayers()
        : this.bridge.forceSaveAllPlayers()
    return { savedCount, skippedSandbox: false }
  }

  private createContext(scope?: ActiveExecutionScope): RoomControlHandlerContext {
    return {
      bridge: this.bridge,
      isSandbox: () => this.sandbox,
      isPaused: () => this.paused,
      setPaused: (next: boolean) => {
        this.paused = next
      },
      isLocked: () => this.locked,
      setLocked: (next: boolean) => {
        const nextLocked = Boolean(next)
        if (this.locked === nextLocked) return
        this.locked = nextLocked
        if (this.options.onLockedChanged !== undefined) {
          this.options.onLockedChanged(nextLocked)
        }
      },
      getMaxPlayers: () => this.maxPlayersVal,
      getInitialMaxPlayers: () => this.initialMaxPlayersVal,
      setMaxPlayers: (next: number) => {
        const clamped = clampMaxPlayers(next)
        this.maxPlayersVal = clamped
        this.bridge.setMaxPlayersForAdmin(clamped)
        if (this.options.onMaxPlayersChanged !== undefined) {
          this.options.onMaxPlayersChanged(clamped)
        }
      },
      isSlowMo: () => this.slowMo,
      setSlowMo: (next: boolean) => {
        this.slowMo = Boolean(next)
      },
      isKeepEmptyAlive: () => this.keepEmptyAliveVal,
      getEmptyExtendedUntilMs: () => this.emptyExtendedUntilMsVal,
      setEmptyLifetime: (extendedUntilMs: number | null, keepEmptyAlive: boolean) => {
        this.emptyExtendedUntilMsVal = extendedUntilMs
        this.keepEmptyAliveVal = Boolean(keepEmptyAlive)
        this.bridge.resetEmptySinceTimer()
        if (this.options.onEmptyLifetimeExtended !== undefined) {
          this.options.onEmptyLifetimeExtended(this.emptyExtendedUntilMsVal, this.keepEmptyAliveVal)
        }
      },
      forceSaveAllPlayers: () => this.forceSaveAllPlayersInternal(),
      cancelPeer: (controlId: string) => this.cancelPeerInternal(controlId, scope),
      applySubControl: (req: RoomControlSubControlRequest) =>
        this.applySubControlInternal(req, scope),
      scheduleFrameTask: (
        delayFrames: number,
        callback: (ctx: RoomControlHandlerContext, frame: number) => void,
        tag?: string,
      ) => this.scheduleFrameTaskInternal(delayFrames, callback, tag),
      clearScheduledFrameTasks: (tag?: string) => this.clearScheduledFrameTasksInternal(tag),
      nextRandomU32: () => this.nextRandomU32(),
      broadcast: (message: string, color?: number) => this.broadcastMessage(message, color),
    }
  }

  private nextRandomU32(): number {
    let x = this.prngState >>> 0
    x = (x ^ ((x << 13) >>> 0)) >>> 0
    x = (x ^ (x >>> 17)) >>> 0
    x = (x ^ ((x << 5) >>> 0)) >>> 0
    this.prngState = x === 0 ? 0x243f6a88 : x
    return this.prngState >>> 0
  }

  private broadcastMessage(message: string, color = 0x04): number {
    return this.bridge.sendSystemChatMessage('all', message, {
      chatType: 0x04,
      color,
      senderName: '',
    })
  }

  private recountTickHandlers(): void {
    let count = 0
    for (const id of this.activeModifiers.keys()) {
      const handler = this.handlers.get(id)
      if (handler !== undefined && handler.onTick !== undefined) {
        count++
      }
    }
    this.tickHandlerCount = count
  }
}
