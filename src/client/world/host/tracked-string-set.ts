/**
 * Standalone leaf helpers, NPC class-ID sets, spatial hash utilities, `TrackedStringSet`,
 * and initial-state factories for `ClientWorld`.
 */

import type { ItemData, ItemStat } from '../../../netproto/index.ts'
import type { ClientUnit } from '../client-unit.ts'
import type {
  NpcInteractionState,
  ScreenShakeState,
  TrackedStringSetView,
  TradeSessionState,
} from '../world-context.ts'

/**
 * `D2Client.dll 0x6FAF5C50` (`IsNonMenuNpc`): exact 13 NPC monster classIds that have no stone
 * menu and auto-cancel (`C2S 0x30`) on `S2C 0x28` when no menu 0/1 speech is queued.
 */
export const NON_MENU_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([
  146, // 0x92 Deckard Cain (Tristram)
  251, // 0xFB Tyrael (Act 2)
  266, // 0x10A Navi
  331, // 0x14B
  377, // 0x179
  378, // 0x17A
  406, // 0x196 Izual Ghost
  408, // 0x198 Hadriel
  521, // 0x209 Act 5 Barbarian Combatant
  527, // 0x20F Frozen Anya
  537, // 0x219 Ancient Statue 1
  538, // 0x21A Ancient Statue 2
  539, // 0x21B Ancient Statue 3
])

/** `D2Client.dll 0x6FAFBA53..0x6FAFBA71`: NPCs that must NOT turn toward the player on S2C 0x28 hit. */
export const NO_TURN_ON_INTERACT_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([527, 537, 538, 539])

/** `D2Client.dll 0x6FAFB553..0x6FAFB592`: the 5 Deckard Cain classIds across Acts 1..5. */
export const CAIN_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([244, 245, 246, 265, 520])

export class TrackedStringSet extends Set<string> implements TrackedStringSetView {
  revision = 0
  override add(value: string): this {
    if (!super.has(value)) {
      super.add(value)
      this.revision += 1
    }
    return this
  }
  override delete(value: string): boolean {
    const removed = super.delete(value)
    if (removed) this.revision += 1
    return removed
  }
  override clear(): void {
    if (super.size > 0) {
      super.clear()
      this.revision += 1
    }
  }
}

export const REVEALED_ROOM_BUCKET_SIZE = 40
export const EMPTY_ITEM_STATS: readonly ItemStat[] = Object.freeze([])

export interface RevealedRoomRectEntry {
  readonly key: string
  readonly areaId: number
  readonly subX: number
  readonly subY: number
  readonly subW: number
  readonly subH: number
  readonly maxX: number
  readonly maxY: number
}

export function hashNumberSet(set: ReadonlySet<number> | undefined): number {
  if (!set || set.size === 0) return 0
  let h = set.size
  for (const v of set) {
    h = (Math.imul(h ^ (v | 0), 0x01000193) + (v >>> 0)) | 0
  }
  return h
}

export function hashEquipmentMap(items: Iterable<ItemData> | undefined): number {
  if (!items) return 0
  let h = 2166136261 | 0
  let count = 0
  for (const item of items) {
    if (!item) continue
    count += 1
    const slot = item.bodyLoc || item.equippedSlot || (item as { equipSlot?: number }).equipSlot || 0
    const statsLen = item.stats?.length ?? 0
    const propsLen = (item as { rolledProperties?: readonly unknown[] }).rolledProperties?.length ?? 0
    const flags = (item as { flags?: number }).flags ?? 0
    h = Math.imul(h ^ (item.id | 0), 16777619)
    h = Math.imul(h ^ ((slot << 16) ^ (item.setItemId ?? 0)), 16777619)
    h = Math.imul(h ^ ((statsLen << 8) ^ propsLen ^ (flags | 0)), 16777619)
  }
  return (h ^ count) | 0
}

export function hashNumberSetFnv(set: ReadonlySet<number>): number {
  if (set.size === 0) return 0
  let h = 2166136261 | 0
  for (const v of set) {
    h ^= Math.imul(v | 0, 2654435761)
  }
  return (h ^ set.size) | 0
}

export function packSubTile(ix: number, iy: number): number {
  return (ix + 0x80000) * 0x100000 + (iy + 0x80000)
}

export function staticPathUnitKey(unitType: number, unitId: number): number {
  return unitType * 0x100000000 + (unitId >>> 0)
}

/** Packed-subtile 16-bit collision bits stamped by `setSubTileBlocked` (walk + object + door + missile barrier). */
export const EXPLICIT_BLOCKED_SUBTILE_BITS = 0x0c05

/** 5-cell `+` cross offsets for 1.13c player collision pattern 1 (`dwUnitSize = 2`). */
export const PATTERN1_CROSS_OFFSETS: readonly (readonly [number, number])[] = Object.freeze([
  [0, 0],
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
])

export function createTickPhaseBuckets(): [
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
  ClientUnit[],
] {
  return [[], [], [], [], [], [], [], []]
}

export function createInitialTradeState(): TradeSessionState {
  return {
    active: false,
    lastAction: 0,
    tradeState: 0,
    panelOpen: false,
    lastCloseResult: null,
    pendingModal: null,
    partnerGold: 0,
    selfGold: 0,
    selfAccepted: false,
    partnerAccepted: false,
    acceptDisabled: false,
  }
}

export function createInitialNpcInteraction(): NpcInteractionState {
  return {
    npcId: null,
    window: 'none',
    activeWindow: 'none',
    stashOpen: false,
    cubeOpen: false,
  }
}

export function createInitialCursorTargetState(): {
  readonly itemId: number
  readonly icon: number
  readonly skillId: number
  readonly mode: 5 | 6
  readonly state: 1 | 4 | 6
} {
  return { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
}

export function createInitialNpcShopPendingTx(): {
  readonly awaitingRemoval: boolean
  readonly result: number
  readonly itemId: number
} {
  return { awaitingRemoval: false, result: 0, itemId: 0 }
}

export function createInitialScreenShake(): ScreenShakeState {
  return {
    active: false,
    startMs: 0,
    rampUpMs: 0,
    sustainMs: 0,
    rampDownMs: 0,
    amplitude: 0,
    offsetX: 0,
    offsetY: 0,
  }
}
