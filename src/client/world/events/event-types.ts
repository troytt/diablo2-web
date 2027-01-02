/**
 * Strictly typed server-event input aliases for world event handlers, capturing the small set of
 * legacy optional fields normalized or accepted alongside canonical `ServerEvent` variants.
 * Pure-type leaf module: never imports any runtime module or sibling event handler.
 */

import type { ItemData, Pt, ServerEvent, UnitRef, UnitType } from '../../../netproto/index.ts'

export type ServerEventOf<T extends ServerEvent['type']> = Extract<ServerEvent, { readonly type: T }>

export type UnitAssignEventInput = ServerEventOf<'UnitAssign'> & {
  readonly id?: number | undefined
  readonly mode?: number | undefined
  readonly direction?: number | undefined
  readonly lifePct?: number | undefined
}

export type UnitRemoveEventInput = ServerEventOf<'UnitRemove'> & {
  readonly unit?: { readonly unitType?: UnitType | undefined; readonly id?: number | undefined } | undefined
  readonly classId?: number | undefined
}

export type UnitMoveEventInput = ServerEventOf<'UnitMove'> & {
  readonly unit?: { readonly unitType?: UnitType | undefined; readonly id?: number | undefined } | undefined
  readonly deferToUnitQueue113c?: boolean | undefined
  readonly moveMode?: 'walk' | 'run' | 'knockback' | 'stop' | undefined
  readonly lifePct?: number | undefined
}

export type UnitHoverTextClearEventInput = Omit<ServerEventOf<'UnitHoverTextClear'>, 'type'> & {
  readonly type: 'UnitHoverTextClear' | 'UnitOverhead'
  readonly unitType?: number | undefined
  readonly unitId?: number | undefined
}

export type UnitModeEventInput = ServerEventOf<'UnitMode'> & {
  readonly unitId?: number | undefined
  readonly unit?: { readonly unitType?: UnitType | undefined; readonly id?: number | undefined } | undefined
}

export interface InteractEventInput {
  readonly type: 'Interact'
  readonly actor?: { readonly unitType?: UnitType | undefined; readonly id?: number | undefined } | undefined
  readonly unit?: { readonly unitType?: UnitType | undefined; readonly id?: number | undefined } | undefined
  readonly unitType?: UnitType | undefined
  readonly unitId?: number | undefined
  readonly target?: Pt | UnitRef | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
}

export type SkillCastEventInput = ServerEventOf<'SkillCast'> & {
  readonly kind?: string | undefined
  readonly unitType?: UnitType | undefined
  readonly attackerType?: UnitType | undefined
  readonly monsterId?: number | undefined
  readonly unitId?: number | undefined
  readonly attackerId?: number | undefined
  readonly attackType?: number | undefined
  readonly skillLevel?: number | undefined
  readonly targetX?: number | undefined
  readonly targetY?: number | undefined
  readonly targetType?: UnitType | undefined
  readonly targetId?: number | undefined
}

export type StateSkillEffectEventInput = ServerEventOf<'StateSkillEffect'> & {
  readonly target?: UnitRef | undefined
}

export type StateSetEventInput = ServerEventOf<'StateSet'> & {
  readonly target?: UnitRef | undefined
}

export type StateEndEventInput = ServerEventOf<'StateEnd'> & {
  readonly target?: UnitRef | undefined
}

export type ItemEventInput = Omit<ServerEventOf<'ItemEvent'>, 'type' | 'item'> & {
  readonly type: 'Item' | 'ItemEvent' | 'ItemAction' | 'WorldItemAction'
  item?: ItemData | undefined
  readonly ownerType?: UnitType | undefined
}

export type NpcEventInput = (Omit<ServerEventOf<'Npc'>, 'type'> | Omit<ServerEventOf<'NpcInfo'>, 'type'>) & {
  readonly type: 'Npc' | 'NpcInfo' | 'NpcMenu'
  readonly kind?: ServerEventOf<'Npc'>['kind'] | undefined
  readonly npcUnitId?: number | undefined
  readonly lifePct?: number | undefined
  readonly classId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly act?: number | undefined
  readonly npcFlags?: readonly number[] | undefined
  readonly result?: number | undefined
}

export type PartyEventInput = ServerEventOf<'Party'> & {
  readonly subjectId?: number | undefined
  readonly objectId?: number | undefined
  readonly state?: number | undefined
  readonly relations?: number | undefined
  readonly subKind?: string | undefined
  readonly levelId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
}

export type TradeEventInput = Omit<ServerEventOf<'Trade'>, 'action'> & {
  readonly action?: number | undefined
  readonly amount?: number | undefined
  readonly kind?: string | undefined
  readonly isSelf?: boolean | undefined
}

export type ChatEventInput = Omit<ServerEventOf<'Chat'>, 'kind'> & {
  readonly kind?: ServerEventOf<'Chat'>['kind'] | 'chat' | undefined
  readonly chatType?: number | undefined
  readonly unitId?: number | undefined
  readonly unitType?: UnitType | undefined
  readonly charName?: string | undefined
}

export type MercEventInput = Omit<ServerEventOf<'Merc'>, 'kind'> & {
  readonly kind?:
    | ServerEventOf<'Merc'>['kind']
    | 'attr'
    | 'reviveCost'
    | 'forHireListStart'
    | 'hireListStart'
    | 'forHire'
    | undefined
  readonly statId?: number | undefined
  readonly deadNameId?: number | undefined
  readonly reviveCost?: number | undefined
}
