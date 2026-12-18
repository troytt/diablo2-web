/**
 * @file src/server-host/room-controls/controller.ts
 * Per-room modular control coordinator (`RoomControlController`) and pluggable handler
 * registry (`RoomControlRegistry`).
 *
 * Strictly deterministic: timestamps (`nowEpochMs`) are always supplied by the caller,
 * and random rolls use an internal XorShift32 PRNG seeded from `bridge.initSeed`.
 */

import { getRoomControlSpec } from './catalog.ts'
import { createAllCowsHandler } from './handlers/all-cows-handler.ts'
import { createGoldRainHandler } from './handlers/gold-rain-handler.ts'
import { createKillAllHandler } from './handlers/kill-all-handler.ts'
import { createPauseHandler } from './handlers/pause-handler.ts'
import {
  RoomControlError,
  type ActiveRoomModifierState,
  type RoomControlApplyInput,
  type RoomControlBridgePort,
  type RoomControlCommand,
  type RoomControlExecuteResult,
  type RoomControlHandler,
  type RoomControlHandlerContext,
  type RoomControlHandlerFactory,
  type RoomControlSnapshot,
  type RoomControlValue,
} from './types.ts'

const MAX_DURATION_SEC = 86_400

export class RoomControlRegistry {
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
  const registry = new RoomControlRegistry()
  registry.register('ctrl_pause', createPauseHandler)
  registry.register('ctrl_kill_all', createKillAllHandler)
  registry.register('fun_gold_rain', createGoldRainHandler)
  registry.register('fun_all_cows', createAllCowsHandler)
  return registry
}

export class RoomControlController {
  private readonly bridge: RoomControlBridgePort
  private readonly registry: RoomControlRegistry
  private readonly handlers = new Map<string, RoomControlHandler>()
  private readonly activeModifiers = new Map<string, ActiveRoomModifierState>()
  private sandbox = false
  private sandboxEnabledAtMsVal: number | null = null
  private paused = false
  private prngState: number
  private tickHandlerCount = 0
  private disposed = false

  constructor(
    bridge: RoomControlBridgePort,
    registry: RoomControlRegistry = createDefaultRoomControlRegistry(),
  ) {
    this.bridge = bridge
    this.registry = registry
    const initialSeed = ((bridge.initSeed ^ 0x9e3779b9) >>> 0)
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

  get activeModifierCount(): number {
    return this.activeModifiers.size
  }

  get hasActiveTickHandlers(): boolean {
    return this.tickHandlerCount > 0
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
        return this.executeCancel(command.controlId, command.autoBroadcast !== false)
      }

      case 'execute': {
        if (command.controlId === 'ctrl_reset_all') {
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
    const ctx = this.createContext()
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
    if (this.disposed || this.paused || this.tickHandlerCount === 0) return
    this.prngState = ((this.prngState ^ ((frame + 1) * 0x45d9f3b)) >>> 0) || 0x243f6a88
    const ctx = this.createContext()
    for (const [id, state] of this.activeModifiers) {
      const handler = this.handlers.get(id)
      if (handler !== undefined && handler.onTick !== undefined) {
        handler.onTick(ctx, state, frame, nowEpochMs)
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.activeModifiers.clear()
    this.tickHandlerCount = 0
    this.paused = false
    this.bridge.setMonsterSpawnClassOverride(null)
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

  private executeControl(
    command: Extract<RoomControlCommand, { readonly action: 'execute' }>,
    nowEpochMs: number,
  ): RoomControlExecuteResult {
    const controlId = typeof command.controlId === 'string' ? command.controlId.trim() : ''
    if (controlId.length === 0) {
      throw new RoomControlError('BAD_REQUEST', 'controlId is required.', 400)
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
      const ctx = this.createContext()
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

    // Validate parameters & confirmation BEFORE touching sandbox state so invalid requests
    // never accidentally latch Sandbox Mode ON.
    if (handler.validate !== undefined) {
      handler.validate(applyInput)
    }
    if (spec.highRisk && command.confirmed !== true) {
      throw new RoomControlError(
        'CONFIRMATION_REQUIRED',
        `High-risk control '${controlId}' requires explicit confirmation (confirmed: true).`,
        400,
        { controlId },
      )
    }

    let sandboxAutoEnabled = false
    let broadcastSent = 0
    if (spec.requiresSandbox && !this.sandbox) {
      if (command.enableSandbox === true) {
        const sbRes = this.enableSandbox(nowEpochMs, autoBroadcast)
        sandboxAutoEnabled = sbRes.newlyEnabled
        broadcastSent += sbRes.broadcastSent
      } else {
        throw new RoomControlError(
          'SANDBOX_REQUIRED',
          `Control '${controlId}' requires Sandbox Mode. Enable sandbox first or pass enableSandbox: true.`,
          409,
          { controlId },
        )
      }
    }

    const ctx = this.createContext()
    const out = handler.apply(ctx, applyInput)

    const shouldBeActive = out.active !== undefined ? out.active : spec.kind !== 'button'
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

  private executeCancel(controlIdRaw: string, autoBroadcast: boolean): RoomControlExecuteResult {
    const controlId = typeof controlIdRaw === 'string' ? controlIdRaw.trim() : ''
    if (controlId.length === 0) {
      throw new RoomControlError('BAD_REQUEST', 'controlId is required.', 400)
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
    this.paused = false
    this.tickHandlerCount = 0
    this.bridge.setMonsterSpawnClassOverride(null)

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

  private createContext(): RoomControlHandlerContext {
    return {
      bridge: this.bridge,
      isSandbox: () => this.sandbox,
      isPaused: () => this.paused,
      setPaused: (next: boolean) => {
        this.paused = next
      },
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
