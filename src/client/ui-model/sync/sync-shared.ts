/**
 * Shared types, sentinel constants, and deferred combat-attribute helpers for HUD world synchronization.
 */

import type { SkillCatalogEntry } from '../../../common/data/skills-catalog.ts'
import type { HirelingCandidateDesc } from '../../../common/units/hireling-table.ts'
import type { HudManager } from '../../ui/hud-manager.ts'
import type { UiInventoryItem } from '../../ui/inventory.ts'
import type { NpcInteractionState } from '../../world/client-world.ts'
import type { CharacterAttributes } from '../../ui/character-sheet.ts'
import type { NpcMenuContext } from '../../ui/panels/npc-dialog-menu.ts'
import type { SkillRangeCode } from '../combat-stats.ts'
import { resolveClassCode } from '../hud-item-adapter.ts'
import { aggregateUnit } from '../../world/stat-engine.ts'
import type { HudManagerCompat, HudModelContext } from '../hud-model-context.ts'

export type SkillCatalogEntryWithRange = SkillCatalogEntry & { readonly range?: SkillRangeCode | undefined }
export type MutableNpcMenuContext = { -readonly [K in keyof NpcMenuContext]: NpcMenuContext[K] }

export function readHudLangCompat(hud: object): HudManagerCompat {
  return hud as HudManagerCompat
}

export const NPC_STATE_CLOSED: NpcInteractionState = {
  npcId: null,
  window: 'none',
  stashOpen: false,
  cubeOpen: false,
}

export const EMPTY_HIRE_CANDIDATES: readonly HirelingCandidateDesc[] = []

export type HudWorldSelf = HudModelContext['world']['self']

export type HudPlayerStats = HudWorldSelf['stats']

export type HudCharAttrs = HudManager['charSheet']['attrs']

export type HudAggregatedUnit = ReturnType<typeof aggregateUnit>

export interface ContainerSyncSnapshot {
  readonly containersDirty: boolean
  readonly containersRev: number
  readonly containersDigest: number
  readonly isArtisanPanelOpen: boolean
  readonly activeSlotItem: UiInventoryItem | null
  readonly questRewardId: string | null
  readonly storeOpen: boolean
}

export interface DirtyCombatSyncState {
  readonly classCode: ReturnType<typeof resolveClassCode> | null
  readonly combatStatRev: number
  readonly statesAndSkillsHash: number
  readonly isActivelyRunning: boolean
}

const DEFERRED_COMBAT_ATTR_KEYS = [
  'weaponStrBonus',
  'weaponDexBonus',
  'weaponPhysBaseMin',
  'weaponPhysBaseMax',
  'weaponIsRanged',
  'arPctBonus',
  'leftSkillDmg',
  'leftSkillDmgColor',
  'leftSkillDmgTop',
  'leftSkillDmgBottom',
  'leftSkillDmgTopColor',
  'leftSkillDmgBottomColor',
  'leftDamageFormula',
  'leftAR',
  'leftARColor',
  'leftARTop',
  'leftARBottom',
  'rightSkillDmg',
  'rightSkillDmgColor',
  'rightSkillDmgTop',
  'rightSkillDmgBottom',
  'rightSkillDmgTopColor',
  'rightSkillDmgBottomColor',
  'rightDamageFormula',
  'rightAR',
  'rightARColor',
  'rightARTop',
  'rightARBottom',
  'attackRating',
  'leftAttackRating',
  'baseAttackRating',
  'rightAttackRating',
  'baseRightAttackRating',
] as const

type DeferredCombatAttrKey = (typeof DEFERRED_COMBAT_ATTR_KEYS)[number]
type CharacterAttributesWithDeferred = CharacterAttributes & Partial<Record<DeferredCombatAttrKey, unknown>>

interface LazyCombatAttrsState {
  readonly backing: Partial<Record<DeferredCombatAttrKey, unknown>>
  flush: (() => void) | null
  flushing: boolean
}

export const lazyCombatAttrsMap = new WeakMap<object, LazyCombatAttrsState>()

export function ensureLazyCombatAttrs(attrs: CharacterAttributes): LazyCombatAttrsState {
  let state = lazyCombatAttrsMap.get(attrs)
  if (state !== undefined) return state
  const backing: Partial<Record<DeferredCombatAttrKey, unknown>> = {}
  const attrsRecord = attrs as CharacterAttributesWithDeferred
  state = { backing, flush: null, flushing: false }
  for (let i = 0; i < DEFERRED_COMBAT_ATTR_KEYS.length; i += 1) {
    const key = DEFERRED_COMBAT_ATTR_KEYS[i]!
    backing[key] = attrsRecord[key]
    Object.defineProperty(attrs, key, {
      enumerable: true,
      configurable: true,
      get(): unknown {
        if (state!.flush !== null && !state!.flushing) {
          const fn = state!.flush
          state!.flush = null
          state!.flushing = true
          try {
            fn()
          } finally {
            state!.flushing = false
          }
        }
        return backing[key]
      },
      set(val: unknown): void {
        backing[key] = val
      },
    })
  }
  lazyCombatAttrsMap.set(attrs, state)
  return state
}

/** Flush any deferred `computeCombatStats` evaluation queued while the Character Sheet panel was closed. */
export function flushDeferredCombatStatsForAttrs(attrs: object | undefined | null): boolean {
  if (!attrs) return false
  const state = lazyCombatAttrsMap.get(attrs)
  if (state === undefined || state.flush === null || state.flushing) return false
  const fn = state.flush
  state.flush = null
  state.flushing = true
  try {
    fn()
  } finally {
    state.flushing = false
  }
  return true
}
