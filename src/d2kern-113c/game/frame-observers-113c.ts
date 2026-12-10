/**
 * Lightweight optional per-frame observer hooks for `d2oracle/1` trace verification (`dot` and `dmg`).
 *
 * When no observer is registered (production runtime and default unit tests), both slots are `null`
 * and every call site performs only a single reference check with zero allocations.
 */

/** One `STATLIST_SetUnitStat(..., stat=6, ...)` DoT/regen tick: `[unitType, unitId, hp0, hp1]`. */
export type FrameDotEvent113c = readonly [number, number, number, number]

/** One `SUNITDMG_ApplyResistancesAndAbsorb` (`0x6FCFC0B0`) event matching `d2oracle.c:apply_damage_hook`. */
export interface FrameDmgEvent113c {
  readonly att: readonly [number, number]
  readonly def: readonly [number, number]
  readonly hp: readonly [number, number]
  readonly ret: number
  readonly raw: readonly number[]
}

export type FrameDotObserver113c = (event: FrameDotEvent113c) => void
export type FrameDmgObserver113c = (event: FrameDmgEvent113c) => void

let frameDotObserver113c: FrameDotObserver113c | null = null
let frameDmgObserver113c: FrameDmgObserver113c | null = null

/** Registers (or clears with `null`) the per-frame `dot` observer for `0x6FC9684A` & `0x6FC97D12`. */
export function registerFrameDotObserver113c(cb: FrameDotObserver113c | null): void {
  frameDotObserver113c = cb
}

/** Registers (or clears with `null`) the per-frame `dmg` observer for `0x6FCFC0B0`. */
export function registerFrameDmgObserver113c(cb: FrameDmgObserver113c | null): void {
  frameDmgObserver113c = cb
}

export function getFrameDotObserver113c(): FrameDotObserver113c | null {
  return frameDotObserver113c
}

export function getFrameDmgObserver113c(): FrameDmgObserver113c | null {
  return frameDmgObserver113c
}
