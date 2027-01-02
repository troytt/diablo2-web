/**
 * Shared internal event compatibility types for `src/client/session/events/`.
 *
 * Strict type-only leaf: never imports runtime code or parent session modules.
 * Strict import boundary: imports only from `src/netproto/index.ts`.
 */

import type { ServerEvent, UnitType } from '../../../netproto/index.ts'

interface LegacyUnitRef {
  readonly unitType?: UnitType | undefined
  readonly id?: number | undefined
}

export type LegacyServerEvent =
  | {
      readonly type: 'PortalOwner' | 'PortalInfo'
      readonly source?: number | undefined
      readonly portalId?: number | undefined
      readonly localId?: number | undefined
      readonly unitId?: number | undefined
      readonly areaId?: number | undefined
      readonly levelId?: number | undefined
      readonly ownerId?: number | undefined
      readonly ownerName?: string | undefined
      readonly remoteId?: number | undefined
      readonly flags?: number | undefined
    }
  | {
      readonly type: 'MercAssign'
      readonly ownerId?: number | undefined
      readonly mercId?: number | undefined
      readonly classId?: number | undefined
      readonly nameId?: number | undefined
      readonly seed?: number | undefined
    }
  | {
      readonly type: 'PlayerKill'
      readonly victimId?: number | undefined
      readonly ownerId?: number | undefined
      readonly corpseId?: number | undefined
    }
  | {
      readonly type: 'Interact'
      readonly actor?: LegacyUnitRef | undefined
      readonly unit?: LegacyUnitRef | undefined
      readonly unitType?: UnitType | undefined
      readonly unitId?: number | undefined
    }

type SkillCastEvent = Extract<ServerEvent, { readonly type: 'SkillCast' }>
type UnitMoveEvent = Extract<ServerEvent, { readonly type: 'UnitMove' }>
type UnitModeEvent = Extract<ServerEvent, { readonly type: 'UnitMode' }>

export interface SkillCastCompat extends SkillCastEvent {
  readonly unit?: LegacyUnitRef | undefined
  readonly actor?: LegacyUnitRef | undefined
  readonly unitType?: UnitType | undefined
  readonly unitId?: number | undefined
  readonly attackerType?: UnitType | undefined
  readonly attackerId?: number | undefined
  readonly monsterId?: number | undefined
  readonly kind?: string | undefined
  readonly attackType?: number | undefined
  readonly skillLevel?: number | undefined
  readonly targetX?: number | undefined
  readonly targetY?: number | undefined
  readonly deferToUnitQueue113c?: boolean | undefined
}

export interface UnitMoveCompat extends UnitMoveEvent {
  readonly deferToUnitQueue113c?: boolean | undefined
}

export interface UnitModeCompat extends UnitModeEvent {
  readonly unitId?: number | undefined
}
