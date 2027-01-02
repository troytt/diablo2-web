/**
 * Combat, cast, triggered-skill, protocol-sync, missile-create, and unit-skill event handlers.
 */

import {
  parseRunesBinRecord113c,
  RUNES_BIN_RECORD_SIZE_113C,
  unitTypeFromId,
  unitTypeToId,
  type UnitRef,
  type UnitType,
  type UnitTypeId,
  type UnitTypeName,
} from '../../../netproto/index.ts'
import { OVERLAY_TXT_ROWS } from '../../../common/data/overlay-txt-rows.ts'
import { D2COMMON_10160_PathUpdateDirection } from '../../../common/path/index.ts'
import { SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { MISSILE_CLASS_ID_TO_KEY } from '../../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../../common/skills/skill-client-113c.ts'
import { isSkillAllowedInTown } from '../../../common/skills/skills-meta.ts'
import { isTownLevel } from '../../../common/world/scene-population.ts'
import { isSkillsTxtRow113c } from '../../../common/skills/skill-input-predicates-113c.ts'
import { applyUnitSkillEvent113c } from '../skill-prg-dispatch-113c.ts'
import { makeUnitKey, type ClientUnit } from '../client-unit.ts'
import { SKILLS_TXT_ROW_COUNT } from '../quest-fx-data-113c.ts'
import {
  clearUnitSkSrvDoFuncFlag0x40_113c,
  cltStSucceeds113c,
  hasUnitSkSrvDoFuncFlag0x40_113c,
  refreshChannelCltSt15Or8_113c,
  setUnitSkSrvDoFuncFlag0x40_113c,
} from '../world-skill-missiles.ts'
import { resolveExplicitTargetUnit0x6FB55F70 } from '../skill-targeting-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'
import type { InteractEventInput, ServerEventOf, SkillCastEventInput } from './event-types.ts'
import { recalcUnitEquipment0x6FB32FE0 } from './shared-item-helpers.ts'
import {
  applyMonsterModifierEffects0x6FAD0F20,
  resolveOwnMercId113c,
} from './shared-monster-helpers.ts'
import {
  applyUnitDriftCheck0x6FADA1B0,
  isUnitDead0x6FB55440,
  UNITFLAG_SELECTABLE,
} from './shared-unit-helpers.ts'
import { applyPlayerSkillBonus0x6FB50C40 } from './skill-events.ts'

/**
 * v1.13c `Skills.txt` rows with `ItemCltCheckStart = 1` (`D2Common.dll 0x6fdb4ba6`: bit 34 = `0x22` ->
 * byte `+0x08` bit `0x04` = `gdwBitMasks[2]`, tested at `D2Client.dll 0x6fb790ea..0x6fb790fc`).
 * When set, `0x6fb79030` invokes `ClientStart` (`0x6fb51cf0`, temporarily clearing state 118 `corpse_noselect`
 * on a dead target) and aborts before `ItemCastSound`/`ItemCastOverlay`/`ClientDo` if it returns 0.
 */
const ITEM_CLT_CHECK_START_SKILLS_113C: ReadonlySet<number> = new Set([74, 83])

/** Valid lowercase `Overlay.txt` names for `0x6fb79177..0x6fb79196` bounds check (`0 <= id < overlayCount`). */

const VALID_OVERLAY_NAMES_113C: ReadonlySet<string> = new Set(
  OVERLAY_TXT_ROWS.map((r) => r.name.trim().toLowerCase()).filter((n) => n !== ''),
)

/** `States.txt` #118 `corpse_noselect` (temporarily cleared on dead target by `0x6fb79111..0x6fb79153`). */

const STATE_CORPSE_NOSELECT = 0x76

/**
 * Shared v1.13c triggered-skill executor for S2C `0x99` (`0x6fb5f0f0`) and `0x9A` (`0x6fb5f090`),
 * mirroring `D2Client.dll 0x6fb79030`:
 * 1. Bounds-check `0 <= skillId < SKILLS_TXT_ROW_COUNT` (`0x6fb79038..0x6fb7905c`).
 * 2. Save caster path target (`targetUnit`, `targetX`, `targetY`) and `dwFlags` bit `0x40` (`0x6fb79097..0x6fb790c8`);
 *    restore unconditionally in `finally` (`0x6fb791c8..0x6fb7920d`).
 * 3. Temporarily bind `target` unit (`0x99`, `#11129`) or `(x, y)` coords (`0x9A`, `#10286`).
 * 4. If `ItemCltCheckStart` (`Skills.txt +0x08 & 0x04`: #74 Corpse Explosion, #83 Poison Explosion):
 *    temporarily clear state `0x76` (`corpse_noselect`) on a dead target (`0x6fb790fe..0x6fb7912f`),
 *    run `ClientStart` (`0x6fb51cf0`); on failure abort before SFX/VFX/ClientDo (`0x6fb79144`); on success
 *    restore state `0x76` (`0x6fb7914e..0x6fb79153`).
 * 5. Emit `ItemCastSound` (`+0x122`, `> 0` per `0x6fb38a81`) on caster (`0x6fb79158..0x6fb79173`).
 * 6. Attach `ItemCastOverlay` (`+0x124`, valid `Overlay.txt` row) as one-shot mode 2 on caster (`0x6fb79177..0x6fb791a9`).
 * 7. Run `ClientDo` (`0x6fb52c90`) with verbatim `level` (preserving `0`) and `u16 param` (`0x6fb791aa..0x6fb791c0`).
 * Never issues a unit command, so caster mode, `castState`, and facing remain untouched.
 */
function executeTriggeredSkill0x6FB79030(
  world: ClientWorldInternal,
  caster: ClientUnit,
  target: ClientUnit | undefined,
  skillId: number,
  level: number,
  x: number,
  y: number,
  param: number,
): boolean {
  if (!Number.isInteger(skillId) || skillId < 0 || skillId >= SKILLS_TXT_ROW_COUNT) {
    return false
  }
  // 1.13c D2Client.dll 0x6FB7906A -> 0x6FADA0B0: pre-sync path target unit before reading/saving it,
  // clearing stale despawned targetUnit references prior to save/restore.
  resolveExplicitTargetUnit0x6FB55F70(world, caster)
  const savedTargetUnit = caster.targetUnit
  const savedTargetX = caster.targetX
  const savedTargetY = caster.targetY
  const savedFlag0x40 = hasUnitSkSrvDoFuncFlag0x40_113c(world, caster)
  const isSelf = caster.unitType === 'player' && world.selfId !== 0 && caster.id === world.selfId
  const wireLevel = Math.max(0, level)
  const wireParam = param & 0xffff

  try {
    let tempTargetRef: UnitRef | undefined
    let execX: number
    let execY: number
    if (target !== undefined) {
      tempTargetRef = { unitType: unitTypeToId(target.unitType), id: target.id }
      caster.targetUnit = tempTargetRef
      execX = target.x
      execY = target.y
    } else {
      caster.targetUnit = undefined
      caster.targetX = x
      caster.targetY = y
      execX = x
      execY = y
    }

    const row = getSkillClientRow113c(skillId)
    let startRan = false
    let startSucceeded = true
    if (ITEM_CLT_CHECK_START_SKILLS_113C.has(skillId)) {
      startRan = true
      let clearedCorpseNoSelect = false
      let corpseNoSelectStats: readonly { readonly statId: number; readonly param: number; readonly value: number }[] | undefined
      if (target !== undefined && isUnitDead0x6FB55440(target) && target.states.has(STATE_CORPSE_NOSELECT)) {
        corpseNoSelectStats = target.states.getStateStats(STATE_CORPSE_NOSELECT)
        target.states.remove(STATE_CORPSE_NOSELECT)
        clearedCorpseNoSelect = true
      }
      // D2Client.dll 0x6FB7913D -> 0x6FB51CF0(unit, skillId, -1, level), the regular client cast start:
      // - Skills.txt `InTown` clear and the caster's room in town -> used skill cleared, return 0
      //   (0x6FB51F34..0x6FB51F9C);
      // - SkillCltStFunc (0x6FB52037; CltSt[21] also snapshots the corpse into Param1..3) returning 0 -> used
      //   skill cleared and player / monster mode set back to neutral (0x6FB52041..0x6FB5205C), and with
      //   `stsuccessonly` (both #74 and #83) return 0 before any sound (0x6FB52071);
      // - success -> `stsound` (+0xFC, the non-item sound because the second argument is -1).
      const casterRoomArea =
        world._revealedRooms.size > 0 ? world.resolveAreaFromRevealedRooms(caster.x, caster.y) : world.areaId
      const inTownBlocked = !isSkillAllowedInTown(skillId) && isTownLevel(casterRoomArea)
      startSucceeded = !inTownBlocked && cltStSucceeds113c(world, caster, skillId, execX, execY)
      if (!startSucceeded) {
        caster.usedSkillFlags = 0
        caster.castState = undefined
        if (isSelf) world._self.castState = undefined
        if (!inTownBlocked && (caster.unitType === 'player' || caster.unitType === 'monster')) {
          caster.mode = caster.unitType === 'player' && isTownLevel(world.areaId) ? 5 : 1
          if (caster.unitType === 'monster') {
            const npcUnit = world.npcMotion?.getUnit?.(caster.id)
            if (npcUnit) world.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, 1, true)
          }
        }
        caster.lastTriggeredSkill = {
          skillId,
          level: wireLevel,
          param: wireParam,
          ...(tempTargetRef !== undefined ? { targetUnit: tempTargetRef } : {}),
          targetX: execX,
          targetY: execY,
          startRan: true,
          startSucceeded: false,
          itemCastSound: 0,
          itemCastOverlay: '',
        }
        return false
      }
      if (row && row.stSound > 0) {
        world.pushSoundRequest({
          soundId: row.stSound,
          skillId,
          unitId: caster.id,
          unit: {
            unitType: caster.unitType,
            id: caster.id,
            x: caster.x,
            y: caster.y,
            ...(isSelf ? { isLocalPlayer: true } : {}),
          },
          x: caster.x,
          y: caster.y,
          local: isSelf,
        })
      }
      if (clearedCorpseNoSelect && target !== undefined) {
        target.states.add(STATE_CORPSE_NOSELECT, corpseNoSelectStats)
      }
    }

    let emittedSound = 0
    if (row && row.itemCastSound > 0) {
      emittedSound = row.itemCastSound
      world.pushSoundRequest({
        soundId: row.itemCastSound,
        skillId,
        unitId: caster.id,
        unit: {
          unitType: caster.unitType,
          id: caster.id,
          x: caster.x,
          y: caster.y,
          ...(isSelf ? { isLocalPlayer: true } : {}),
        },
        x: caster.x,
        y: caster.y,
        local: isSelf,
      })
    }

    let emittedOverlay = ''
    if (row && row.itemCastOverlay !== '' && VALID_OVERLAY_NAMES_113C.has(row.itemCastOverlay.trim().toLowerCase())) {
      emittedOverlay = row.itemCastOverlay
      world.attachUnitOverlay(caster, row.itemCastOverlay, false)
    }

    caster.lastTriggeredSkill = {
      skillId,
      level: wireLevel,
      param: wireParam,
      ...(tempTargetRef !== undefined ? { targetUnit: tempTargetRef } : {}),
      targetX: execX,
      targetY: execY,
      startRan,
      startSucceeded,
      itemCastSound: emittedSound,
      itemCastOverlay: emittedOverlay,
    }

    // D2Client.dll 0x6FB52E4B -> 0x6FB52E5F -> 0x6FB52E7A -> 0x6FB52EA4:
    // emitDoSoundBeforeTail=true emits Skills.txt `dosound` BEFORE `runSkillDoTargetTail113c` (`tgtsound`/`tgtoverlay`),
    // strictly gated on `doOk !== false`.
    const doOk = world.spawnMissilesForSkill(caster, skillId, execX, execY, wireLevel, false, wireParam, true)
    return doOk !== false
  } finally {
    caster.targetUnit = savedTargetUnit
    caster.targetX = savedTargetX
    caster.targetY = savedTargetY
    if (savedFlag0x40) {
      setUnitSkSrvDoFuncFlag0x40_113c(world, caster)
    } else {
      clearUnitSkSrvDoFuncFlag0x40_113c(world, caster)
    }
  }
}

export function handleInteract(world: ClientWorldInternal, ev: InteractEventInput): void {
  const actorType: UnitType = ev.actor?.unitType ?? ev.unit?.unitType ?? ev.unitType ?? 0
  const actorId = Number(ev.actor?.id ?? ev.unit?.id ?? ev.unitId ?? (world.selfId || 1))
  const unit = world.ensureWorldOrGroundUnit(actorType, actorId)
  if (!unit || unit.dead) return
  let targetX = unit.x
  let targetY = unit.y
  if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
    targetX = Number(ev.target.x ?? unit.x)
    targetY = Number(ev.target.y ?? unit.y)
  } else if (ev.target && typeof ev.target === 'object' && 'unitType' in ev.target) {
    unit.targetUnit = ev.target
    const targetUnit = world.getUnit(ev.target.unitType, ev.target.id)
    if (targetUnit) {
      targetX = targetUnit.x
      targetY = targetUnit.y
    }
  } else if (ev.x !== undefined && ev.y !== undefined) {
    targetX = Number(ev.x)
    targetY = Number(ev.y)
  }
  unit.moveMode = 'stop'
  unit.moving = false
  unit.faceToward(targetX, targetY, false)
  if (unit.unitType === 'monster') {
    const npcUnit = world.npcMotion.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, unit.targetDirection)
    }
  }
}

export function handleSkillCast(world: ClientWorldInternal, ev: SkillCastEventInput, nowMs?: number): void {
  const casterType: UnitType =
    ev.caster?.unitType ??
    (ev.kind === 'monsterAttack' ? 1 : (ev.unitType ?? ev.attackerType ?? 0))
  const casterId = Number(
    ev.caster?.id ?? ev.monsterId ?? ev.unitId ?? ev.attackerId ?? 0,
  )
  const skillId = Number(ev.skillId ?? ev.skill ?? ev.attackType ?? 0)
  // Preserve wire level = 0 verbatim (`0x6fb5f208`, `0x6fb5f198`, `0x6fb5f134`, `0x6fb5f0d2`); never coerce 0 -> 1.
  const rawLevel = ev.level ?? ev.skillLevel
  const level = rawLevel !== undefined && Number.isFinite(Number(rawLevel)) ? Math.max(0, Number(rawLevel)) : 1

  // Legacy synthetic 0x73 missile-spawn shape (requires explicit `ev.at`, never triggered `0x99`/`0x9A`
  // or wire `0x4C`/`0x4D` with `casterType = 3`, which must follow standard unit lookup & bounds checks).
  if (unitTypeFromId(casterType) === 'missile' && ev.triggered !== true && ev.at !== undefined) {
    const missileClassId = skillId
    const missileKey = MISSILE_CLASS_ID_TO_KEY[missileClassId]
    if (!missileKey) {
      return
    }
    const ownerType = ev.owner ? unitTypeFromId(ev.owner.unitType) : 'player'
    const ownerId = ev.owner?.id ?? 0
    const ownerUnit = ev.owner ? world.getUnit(ev.owner.unitType, ev.owner.id) : undefined
    const startX = ev.at ? Number(ev.at.x) : (ownerUnit?.x ?? world._self.x)
    const startY = ev.at ? Number(ev.at.y) : (ownerUnit?.y ?? world._self.y)
    let targetX = startX
    let targetY = startY
    if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
      targetX = Number(ev.target.x ?? startX)
      targetY = Number(ev.target.y ?? startY)
    }
    world.spawnMissileByKey(missileKey, startX, startY, targetX, targetY, {
      id: casterId > 0 ? casterId : undefined,
      classId: missileClassId,
      ownerType,
      ownerId,
      skillLevel: level,
      ...(typeof (ev as { pierce?: unknown }).pierce === 'number'
        ? { pierceRemaining: Number((ev as { pierce?: number }).pierce) }
        : {}),
    })
    return
  }

  if (ev.triggered === true) {
    // S2C 0x99 / 0x9A (D2Client.dll 0x6fb5f0f0 / 0x6fb5f090 -> 0x6fb79030):
    // both units must exist (0x99) or both coordinates be non-zero (0x9A).
    const caster = world.getUnit(casterType, casterId)
    if (!caster) return
    const triggerParam = ((ev as { param?: number }).param ?? 0) & 0xffff
    if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
      const tx = Number(ev.target.x)
      const ty = Number(ev.target.y)
      if (!tx || !ty) return
      executeTriggeredSkill0x6FB79030(world, caster, undefined, skillId, level, tx, ty, triggerParam)
    } else {
      const ref = ev.target as UnitRef | undefined
      const tgt = ref ? world.getUnit(ref.unitType, ref.id) : undefined
      if (!tgt) return
      executeTriggeredSkill0x6FB79030(world, caster, tgt, skillId, level, 0, 0, triggerParam)
    }
    return
  }
  if (
    !world._drainingQueuedUnitPacket &&
    (world.deferUnitPackets113c || (ev as { deferToUnitQueue113c?: boolean }).deferToUnitQueue113c === true)
  ) {
    // S2C 0x4C, 0x4D (D2Client 0x6fb5ce20 -> 0x6fb5bc60 -> 0x6fb5c630, #1708):
    // look up the existing unit via D2CLIENT_FindServerSideUnit (0x6fb59600); if not found, drop the packet.
    // Otherwise append to unit+0xd8 to be drained at the end of the unit's 25 Hz tick (0x6fadb1e0 -> 0x6fb5bc20).
    world.enqueueUnitPacket113c(casterType, casterId, ev)
    return
  }
  // D2Client.dll 0x6fb5f1d3 (0x4C) / 0x6fb5f163 (0x4D): `test ecx, ecx; je ret` — drop when caster unit is absent.
  const unit = world.getUnit(casterType, casterId)
  if (!unit || unit.dead) return
  // D2Client.dll 0x6fb51cf8..0x6fb51d0c: reject out-of-range 32-bit skill IDs (e.g. 0x4D with non-zero high 16 bits).
  if (!isSkillsTxtRow113c(skillId)) return

  const now = world.resolveEventNowMs(nowMs)
  if (unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId) {
    world._pendingMeleeAttack = null
  }
  const timeSinceLocalCast = now - world._lastLocalCastAtMs
  const isSelfEcho =
    unit.unitType === 'player' &&
    world.selfId !== 0 &&
    unit.id === world.selfId &&
    skillId === world._lastLocalCastSkillId &&
    timeSinceLocalCast >= 0 &&
    timeSinceLocalCast <= 1000

  let targetX = unit.x
  let targetY = unit.y
  if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
    if (!isSelfEcho) {
      unit.targetUnit = undefined
    }
    targetX = Number(ev.target.x ?? unit.x)
    targetY = Number(ev.target.y ?? unit.y)
  } else if (ev.targetX !== undefined && ev.targetY !== undefined) {
    if (!isSelfEcho) {
      unit.targetUnit = undefined
    }
    targetX = Number(ev.targetX)
    targetY = Number(ev.targetY)
  } else {
    const targetRef: UnitRef | undefined =
      ev.target && typeof ev.target === 'object' && 'unitType' in ev.target
        ? ev.target
        : ev.targetId !== undefined
          ? { unitType: ev.targetType ?? 1, id: Number(ev.targetId) }
          : undefined
    if (targetRef) {
      unit.targetUnit = targetRef
      const targetUnit = world.getUnit(targetRef.unitType, targetRef.id)
      if (targetUnit) {
        targetX = targetUnit.x
        targetY = targetUnit.y
      } else if (unitTypeFromId(targetRef.unitType) === 'player' && targetRef.id === world.selfId) {
        targetX = world._self.x
        targetY = world._self.y
      }
    }
  }
  if (
    (skillId === 41 || skillId === 230 || skillId === 266) &&
    unit.castState &&
    unit.castState.skillId === skillId &&
    now < unit.castState.untilMs
  ) {
    const isSelfCaster = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
    world._lastLocalCastSkillId = -1
    unit.castState.targetX = targetX
    unit.castState.targetY = targetY
    unit.castState.untilMs = Math.max(unit.castState.untilMs, now + 280)
    unit.castState.durationMs = Math.max(
      unit.castState.durationMs ?? 0,
      (unit.castState.elapsedMs ?? 0) + 280,
    )
    unit.modeUntilMs = unit.castState.untilMs
    unit.modeDurationMs = unit.castState.durationMs
    unit.faceToward(targetX, targetY, false)
    // 1.13c CltSt[15] (0x6FB240F0) & CltSt[8] (0x6FAF0DE0): refresh dwFrame/dwFrameRemain & STATE_INFERNO (12) +7 ticks.
    refreshChannelCltSt15Or8_113c(world, unit, unit.castState, skillId, isSelfCaster, !isSelfEcho)
    if (isSelfCaster) {
      world._self.castState = unit.castState
    }
  } else if (isSelfEcho) {
    world._lastLocalCastSkillId = -1
    if (unit.castState && unit.castState.skillId === skillId && now < unit.castState.untilMs) {
      if (!unit.castState.movementDestLocked) {
        unit.castState.targetX = targetX
        unit.castState.targetY = targetY
      }
      if (unit.targetUnit !== undefined) {
        unit.castState.targetUnit = unit.targetUnit
      }
      unit.castState.missileSkillLevel =
        unit.castState.missileSkillLevel !== undefined
          ? Math.max(unit.castState.missileSkillLevel, level)
          : level
      if (!unit.castState.movementDestLocked) {
        unit.faceToward(targetX, targetY, false)
      }
    } else {
      world.applySkillCastToUnit(unit, skillId, targetX, targetY, level, false, nowMs)
    }
  } else {
    world.applySkillCastToUnit(unit, skillId, targetX, targetY, level, true, nowMs)
  }
}

export function handleProtocolSync(world: ClientWorldInternal, ev: ServerEventOf<'ProtocolSync'>): void {
  // S2C 0x92 RemoveUnitItems (D2Client.dll 0x6fb5e230 -> 0x6fb34c60):
  // Looks up any unit (unitType 0..5, unitId) via 0x6fb54e20 and strips all equipped items (nodePage 3)
  // plus active inventory charms (nodePage 1 where D2Common.#11057 != 0). Never touches trade state.
  if (ev.opcode === 0x92 && ev.unit) {
    const rawType = ev.unit.rawUnitType
    const unitId = ev.unit.id >>> 0
    if (Number.isInteger(rawType) && rawType >= 0 && rawType <= 5) {
      const targetUnit = world.getUnit(rawType as UnitTypeId, unitId)
      if (targetUnit) {
        if (rawType === 0) {
          const isSelfTarget = world.selfId !== 0 && unitId === world.selfId
          if (isSelfTarget) {
            // D2Client.dll 0x6FB34D12: reset living player to neutral mode (cmd 7) before stripping items.
            if (!targetUnit.dead && targetUnit.mode !== 0 && targetUnit.mode !== 17) {
              targetUnit.moving = false
              targetUnit.mode = isTownLevel(world.areaId) ? 5 : 1
              world._self.moving = false
              world._self.mode = targetUnit.mode
            }
            // D2Client.dll 0x6FB34DAA -> D2Common.#11162 (0x6FD71710..0x6FD71747):
            // strips equipment, charms, AND all remaining inventory/belt/stash/cube/cursor nodes (preserving trade state).
            const removedAll = world._containers.clearAllPlayerInventory()
            for (const itemId of removedAll) {
              if (!world._containers.ground.has(itemId) && !world._containers.allById.has(itemId)) {
                world._units.delete(makeUnitKey('item', itemId))
              }
              targetUnit.deactivatedItemIds.delete(itemId)
            }
            targetUnit.deactivatedItemIds.clear()
            recalcUnitEquipment0x6FB32FE0(world, targetUnit)
          } else {
            const removedEq = world._containers.removePlayerEquipment(unitId)
            for (const itemId of removedEq) {
              if (
                !world._containers.ground.has(itemId) &&
                !world._containers.isHeldInLocalPlayerContainer(itemId) &&
                !world._containers.allById.has(itemId)
              ) {
                world._units.delete(makeUnitKey('item', itemId))
              }
              targetUnit.deactivatedItemIds.delete(itemId)
            }
            targetUnit.deactivatedItemIds.clear()
            world.syncPlayerSetBonusStates(unitId)
            world.invalidatePlayerLightCache()
            world._remoteEquipmentRecalcSeq++
            targetUnit.equipmentRecalcSeq++
          }
        } else if (rawType === 1) {
          const ownMercId = resolveOwnMercId113c(world)
          if (unitId !== 0 && unitId === ownMercId) {
            const removedMerc = world._containers.clearMerc()
            for (const itemId of removedMerc) {
              if (
                !world._containers.ground.has(itemId) &&
                !world._containers.isHeldInLocalPlayerContainer(itemId) &&
                !world._containers.allById.has(itemId)
              ) {
                world._units.delete(makeUnitKey('item', itemId))
              }
              targetUnit.deactivatedItemIds.delete(itemId)
            }
          }
          const removedRemoteMerc = world._containers.removeMercEquipment(unitId)
          for (const itemId of removedRemoteMerc) {
            targetUnit.deactivatedItemIds.delete(itemId)
          }
          targetUnit.deactivatedItemIds.clear()
          targetUnit.equipmentRecalcSeq++
        } else {
          targetUnit.equipmentRecalcSeq++
        }
      }
    }
  }
  // S2C 0x57 MonsterEnchant (D2Client.dll 0x6fb5d560 -> 0x6fad0f20): only type-1 units;
  // rewrite nameSeed (+0x14), aUMods[0..2] (+0x1C..+0x1E, keeping slots 3..8), champion (0x04) when
  // u16@12 != 0, unique (0x08) unconditionally, then invoke 0x6fad0f20 (default list + 9 slots).
  const me = ev.opcode === 0x57 ? ev.monsterEnchant : undefined
  if (me && me.unitType === 1) {
    const unit = world.getUnit('monster', me.monsterId)
    if (unit) {
      const slots = new Array<number>(9).fill(0)
      const prior = unit.monUModSlots ?? unit.bossMods ?? []
      for (let k = 0; k < 9 && k < prior.length; k++) {
        slots[k] = (prior[k] ?? 0) & 0xff
      }
      for (let k = 0; k < 3; k++) {
        slots[k] = (me.bossMods[k] ?? 0) & 0xff
      }
      unit.monUModSlots = slots
      const end = slots.indexOf(0)
      const trimmed = end >= 0 ? slots.slice(0, end) : slots.slice()
      unit.bossMods = trimmed
      unit.monUMods = trimmed
      unit.nameSeed = me.nameSeed & 0xffff
      unit.isUnique = true
      unit.flags = (unit.flags | 0x08) >>> 0
      if (me.champion) {
        unit.isChampion = true
        unit.flags = (unit.flags | 0x04) >>> 0
      }
      applyMonsterModifierEffects0x6FAD0F20(world, unit, slots)
    }
  }
  if (ev.opcode === 0x62 && ev.unit) {
    // S2C 0x62 InteractionStop (D2Client.dll 0x6fb5dfd0 -> 0x6faf9370, jump table 0x6faf9424):
    //   unitType 1       (0x6faf93a2): if unit found, `or dword ptr [unit+0xc4], 0x2` (UNITFLAG_SELECTABLE);
    //                                  then clear NPC interaction/shop/menu state (0x6faf67c0, [0x6fbc9663]=0).
    //   unitType 2, 4, 6 (0x6faf941a): call 0x6fb6e350(1, 0) to close all cancelable UI panels (0x6fb809d8).
    //   unitType 0, 3, 5, >= 7 (0x6faf9423): no-op.
    const rawType = ev.unit.rawUnitType
    if (rawType === 1) {
      // D2Unit.dwFlags (+0xC4) lives on NpcMotionUnit.dwFlags (ClientUnit.flags is pMonsterData->fTypeFlag
      // where bit 0x02 marks SuperUnique, so never OR 0x02 into ClientUnit.flags).
      const motionUnit = world.npcMotion.getUnit(ev.unit.id)
      if (motionUnit) {
        motionUnit.dwFlags = (motionUnit.dwFlags | UNITFLAG_SELECTABLE) >>> 0
        world.npcMotion.setNpcInteractionLock(ev.unit.id, false)
      }
      const cur = world._npcInteraction
      if (cur.npcId !== null && cur.npcId !== ev.unit.id) {
        world.npcMotion.setNpcInteractionLock(cur.npcId, false)
      }
      world._containers.clearShop()
      world._awaitingArtisanConfirmNpcId = null
      world._npcInteraction = {
        ...cur,
        npcId: null,
        infoNpcId: null,
        unitType: undefined,
        window: 'none',
        activeWindow: 'none',
        npcInfoRaw: undefined,
        npcTalkRaw: undefined,
        messages: undefined,
        allMessages: undefined,
        hadWantsInteract: undefined,
      }
    } else if (rawType === 2 || rawType === 4 || rawType === 6) {
      world.closeCancelablePanels()
    }
  } else if (ev.opcode === 0x5f && (ev.portalFlags !== undefined || ev.playerData2C !== undefined)) {
    // S2C 0x5F PortalFlags (D2Client.dll 0x6fb5c050 -> D2Common.#10073):
    // 0x6fb5c055 requires local player unit allocated (`g_pPlayerUnit != NULL`) before writing `pPlayerData+0x2C`.
    if (world.selfId !== 0 && world.getUnit('player', world.selfId)) {
      world._self.portalFlags = (ev.portalFlags ?? ev.playerData2C ?? 0) >>> 0
    }
  } else if (ev.opcode === 0xa6 && ev.runewordUpdate) {
    // S2C 0xA6 UpdateRunewordTable (D2Client.dll 0x6fb5bf20 -> D2Common.#10005 0x6fdc0ff0):
    // Only subType === 0 updates the runtime Runes.txt table (`0x6fb5bf23: test al, al; jne ret`).
    // Sparse Map storage preserves exact 0x120-byte records & logical `gnRunes = maxIndex + 1` without
    // allocating a dense array for large indices (e.g. 0xFFFF).
    const rw = ev.runewordUpdate
    if (rw.subType === 0 && rw.recordBytes.byteLength >= RUNES_BIN_RECORD_SIZE_113C) {
      const idx = rw.recordIndex & 0xffff
      world._dynamicRunewordRecords.set(idx, parseRunesBinRecord113c(rw.recordBytes))
      if (world._dynamicRunewordCount <= idx) {
        world._dynamicRunewordCount = idx + 1
      }
    }
  }
  // S2C 0x16 UnitPositionUpdate (D2Client.dll 0x6fb5d9d0): drift check 0x6fada1b0 for every existing unit (types 0..5).
  if (ev.opcode === 0x16 && ev.entries) {
    for (const entry of ev.entries) {
      const unit = world.getUnit(entry.unitType, entry.id)
      if (!unit) continue
      if (unit.unitType === 'monster') {
        const npcUnit = world.npcMotion.getUnit(entry.id)
        if (npcUnit) {
          world.npcMotion.runDriftCheck0x6FADA1B0(npcUnit, entry.x, entry.y)
          world.syncClientUnitFromNpcMotion(npcUnit)
          continue
        }
      }
      applyUnitDriftCheck0x6FADA1B0(world, unit, entry.x, entry.y, 0)
    }
  }
  // S2C 0x93 PlayerSkillBonus (D2Client.dll 0x6fb5d3d0 -> 0x6fb50c40):
  // Adjusts native skill bonuses ([pSkill+0x2c], D2Common.#10886) matching elemType & SkillPage,
  // removes any skill whose effective level hits 0 (#10773), and refreshes passives (#10418).
  if (ev.opcode === 0x93 && ev.playerSkillUpdate) {
    const u = ev.playerSkillUpdate
    applyPlayerSkillBonus0x6FB50C40(world, u.playerId, u.value, u.skillGroup, u.mode)
  }
  // S2C 0x98 (D2Client.dll 0x6fafc3c0): monster lookup only, then pMonsterData+0x40 = value.
  if (ev.opcode === 0x98 && ev.evilHut) {
    const unit = world.getUnit('monster', ev.evilHut.monsterId)
    if (unit) unit.monsterData40 = ev.evilHut.value
  }
}

export function handleCreateMissile(world: ClientWorldInternal, ev: ServerEventOf<'CreateMissile'>): void {
  // S2C 0x73 CreateMissile (D2Client.dll 0x6fb5eee0 -> 0x6fb630f0):
  // 0x6fb630f6..0x6fb63129 validates 0 <= classId < sgptDataTables->nMissilesTxtRecordCount (684);
  // out-of-bounds classId returns NULL silently without fabricating a placeholder missile.
  const missileClassId = Number(ev.missileClassId ?? -1)
  if (
    !Number.isInteger(missileClassId) ||
    missileClassId < 0 ||
    !Object.prototype.hasOwnProperty.call(MISSILE_CLASS_ID_TO_KEY, missileClassId)
  ) {
    return
  }
  const missileKey = MISSILE_CLASS_ID_TO_KEY[missileClassId]
  if (!missileKey) return

  const ownerRef = ev.owner
  const isWire0x73 = ev.rawOwnerType !== undefined
  let ownerType: UnitTypeName | undefined
  let ownerId: number
  let rawOwnerType: number | undefined
  if (isWire0x73) {
    rawOwnerType = ev.rawOwnerType! & 0xff
    ownerId =
      ev.ownerId !== undefined
        ? Number(ev.ownerId)
        : ownerRef
          ? Number(ownerRef.id)
          : 0
    // 0x6fb5ef5f..0x6fb5ef66 passes raw u8@0x19 verbatim to D2Common.#10069:
    // invalid rawOwnerType > 5 MUST NOT fall back to local player (`'player'` / `this.selfId`).
    if (rawOwnerType >= 0 && rawOwnerType <= 5) {
      ownerType = unitTypeFromId(rawOwnerType as UnitTypeId)
    } else {
      ownerType = undefined
    }
  } else {
    ownerType =
      ev.ownerType !== undefined
        ? unitTypeFromId(ev.ownerType)
        : ownerRef
          ? unitTypeFromId(ownerRef.unitType)
          : 'player'
    ownerId =
      ev.ownerId !== undefined
        ? Number(ev.ownerId)
        : ownerRef
          ? Number(ownerRef.id)
          : world.selfId
  }
  const ownerUnit = ownerType !== undefined ? world.getUnit(ownerType, ownerId) : undefined
  const startX = ev.at ? Number(ev.at.x) : (ownerUnit?.x ?? world._self.x)
  const startY = ev.at ? Number(ev.at.y) : (ownerUnit?.y ?? world._self.y)
  const hasTarget =
    ev.hasTarget !== undefined
      ? ev.hasTarget
      : Boolean(ev.target && ev.target.x !== 0 && ev.target.y !== 0)
  const targetX = hasTarget && ev.target ? Number(ev.target.x ?? startX) : startX
  const targetY = hasTarget && ev.target ? Number(ev.target.y ?? startY) : startY
  // 0x6fb5ef2a..0x6fb5ef50: 0x40000021 when targetX != 0 && targetY != 0, else 0x40000001.
  const missileCreateFlags = hasTarget ? 0x40000021 : 0x40000001
  // S2C 0x73 @0x1E is passed unchanged into the create struct (D2Client 0x6fb5ef1e); level 0 is valid (#1655).
  const level = Number(ev.level ?? 1)
  const pierceIdx = ev.pierceIdx ?? 0
  const missile = world.spawnMissileByKey(missileKey, startX, startY, targetX, targetY, {
    classId: missileClassId,
    ...(ownerType !== undefined ? { ownerType } : {}),
    ...(rawOwnerType !== undefined ? { rawOwnerType } : {}),
    ownerId,
    missileCreateFlags,
    skillLevel: level,
    // D2Client 0x6fb5ef6b..0x6fb5ef7e: stat 0x148 (pierce_idx) is set only when @0x1F != 0.
    ...(pierceIdx !== 0 ? { pierceRemaining: pierceIdx } : {}),
  })
  // D2Client 0x6fb5ef83..0x6fb5ef8a: D2Common #10970 stores @0x17 into missile data +0x10 (frame countdown).
  // The client range (+0x0E) is kept, so elapsed = range - remaining (D2Common 0x6FDBA240).
  if (ev.remainingFrames !== undefined) {
    const range = missile.maxTicks
    if (range !== undefined && Number.isFinite(range)) {
      missile.ageTicks = range - ev.remainingFrames
    }
  }
  // D2Client 0x6fb5ef8f..0x6fb5efa0: roll random starting animation frame from missile seed
  // `rand(&pMissile->pSeed, nFrameCount >> 8) << 8` (`0x6fab1380`).
  if (isWire0x73 || ev.remainingFrames !== undefined) {
    const nFrames = Math.max(1, missile.totalFrames ?? 1)
    const randFrame = SEED_RollLimitedRandomNumber(missile.seed, nFrames)
    missile.initialFrame = randFrame
    missile.frame = randFrame
  }
}

export function handleUnitSkillEvent(world: ClientWorldInternal, ev: ServerEventOf<'UnitSkillEvent'>): void {
  // S2C 0xA3 handler 0x6fb5efb0: the event needs the caster (0x6fb5efd7); the target lookup is not checked.
  // Skills.txt `progressive` -> 0x6fb52950, otherwise 0x6fb51b10 (`cltprgfunc1`); both run the SkillCltDoFunc
  // slot then dosound / tgtsound / tgtoverlay (see skill-prg-dispatch-113c.ts).
  const casterRawType = ev.caster.rawUnitType
  const targetRawType = ev.target.rawUnitType
  const casterUnit =
    Number.isInteger(casterRawType) && casterRawType >= 0 && casterRawType <= 5
      ? world.getUnit(casterRawType as UnitTypeId, ev.caster.id)
      : undefined
  if (!casterUnit) return
  const targetUnit =
    Number.isInteger(targetRawType) && targetRawType >= 0 && targetRawType <= 5
      ? world.getUnit(targetRawType as UnitTypeId, ev.target.id)
      : undefined
  applyUnitSkillEvent113c(world, {
    flag: ev.flag,
    skill: ev.skill,
    level: ev.level,
    caster: casterUnit,
    target: targetUnit,
    x: ev.x,
    y: ev.y,
  })
}
