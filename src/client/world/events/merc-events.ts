/**
 * `Merc` and hireling/pet assignment event handler.
 */

import { resolveEquippedWeaponClass } from '../../../common/units/char-anim-speed.ts'
import { resolveHirelingName } from '../../../common/units/hireling-table.ts'
import { makeUnitKey, type ClientUnit } from '../client-unit.ts'
import {
  DEAD_MERC_NAME_ID_NONE,
  MERC_HIRE_LIST_MAX_SLOTS_113C,
  type ClientWorldInternal,
} from '../world-skill-state-tables.ts'
import type { MercEventInput } from './event-types.ts'
import { recalcUnitEquipment0x6FB32FE0 } from './shared-item-helpers.ts'
import { resolveOwnMercId113c } from './shared-monster-helpers.ts'
import { clearRevivedCorpseMarks113c, clearUnitDeadFlag0x6FB56210 } from './shared-unit-helpers.ts'

/**
 * 1.13c `D2Client.dll 0x6fad1e2d..0x6fad1e47`: synchronizes a hireling monster unit (`petType === 7`)
 * across both local and remote owners (`0x6fafef50` name/seed/`|=0x202`, `0x6fb56210` clear `0x10000`/`|=0x4`,
 * and `D2Common.#11090(unit, 1)` mode=1/`|=0x1`).
 */
function syncHirelingUnitOnAssign113c(
  world: ClientWorldInternal,
  mercUnit: ClientUnit,
  mercId: number,
  ownerId: number,
  resolvedClassId: number,
  isSummonAction: boolean,
  resolvedName: string | undefined,
  resolvedNameZh: string | undefined,
  resolvedSeed: number | undefined,
): void {
  const motionUnit = world.npcMotion.getUnit(mercId)
  if (mercUnit.classId === 0 && resolvedClassId > 0) {
    mercUnit.classId = resolvedClassId
    if (motionUnit && motionUnit.dwClassId === 0) {
      motionUnit.dwClassId = resolvedClassId
    }
  }
  mercUnit.ownerType = 'player'
  mercUnit.ownerId = ownerId
  if (!isSummonAction) {
    if (resolvedName !== undefined) mercUnit.name = resolvedName
    if (resolvedNameZh !== undefined) mercUnit.nameZh = resolvedNameZh
    if (resolvedSeed !== undefined) mercUnit.nameSeed = resolvedSeed
    clearUnitDeadFlag0x6FB56210(mercUnit)
    mercUnit.flags = (mercUnit.flags | 0x203) >>> 0
    mercUnit.dead = false
    mercUnit.deathFxTriggered = false
    world._deadSoundUnitIds.delete(mercId)
    clearRevivedCorpseMarks113c(mercUnit)
    mercUnit.mode = 1
    if (motionUnit) {
      motionUnit.dwFlags = (motionUnit.dwFlags | 0x203) >>> 0
    }
  }
}

export function handleMerc(world: ClientWorldInternal, ev: MercEventInput): void {
  if (ev.kind === 'assign' && ev.mercId !== undefined) {
    const isSummonAction = ev.isSummonAction === true || ev.summonAction !== undefined
    const action = ev.summonAction ?? ev.stat ?? 1
    if (isSummonAction && action === 0) {
      // 1.13c D2Client.dll 0x6fb5c720 -> 0x6fad1840(petId):
      // Find node in g_pPetList (`_pets`) matching petId; if `petType === 7 && ownerId === gpPlayer->id`
      // (`0x6fad185f..0x6fad1883`, with null gpPlayer yielding 0xFFFFFFFF), KEEP the node and set
      // `[+0x20] = 1` (`isDead = true`) without zeroing `lifePct`. For all other pets and remote players'
      // mercs, unlink and remove the node from `_pets` (`0x6fad1884..0x6fad18b9`).
      const localPlayerId = world.selfId !== 0 ? world.selfId >>> 0 : 0xffffffff
      const existingPet = world._pets.get(ev.mercId)
      if (existingPet && existingPet.petType === 7 && (existingPet.ownerId >>> 0) === localPlayerId) {
        existingPet.isDead = true
        if (world._merc && world._merc.mercId === ev.mercId) {
          world._merc.isDead = true
        }
      } else {
        world._pets.delete(ev.mercId)
        if (world._merc && world._merc.mercId === ev.mercId && existingPet === undefined) {
          world._merc.isDead = true
        }
      }
      world._containers.setSelfMercId(resolveOwnMercId113c(world))
      return
    }
    const is0x81 = ev.source === 0x81
    const petType =
      ev.petType !== undefined
        ? ev.petType
        : isSummonAction
          ? ((ev.stat !== undefined ? ev.value : undefined) ?? 0)
          : 7
    const evSeed =
      typeof ev.seed === 'number'
        ? ev.seed >>> 0
        : !isSummonAction && typeof ev.value === 'number'
          ? ev.value >>> 0
          : undefined
    const evNameDword =
      typeof ev.nameDword === 'number'
        ? ev.nameDword >>> 0
        : ev.nameId !== undefined
          ? ev.nameId & 0xffff
          : undefined
    const evNameId =
      ev.nameId !== undefined
        ? ev.nameId & 0xffff
        : evNameDword !== undefined
          ? evNameDword & 0xffff
          : undefined
    const isNonMercPet = petType !== 7

    if (isNonMercPet) {
      // 0x7A (petType != 7) OR 0x81 (kind != 7, D2Client.dll 0x6fad1d60 -> 0x6fad18c0):
      // Register/update g_pPetList for ANY owner and store {arg0=seed, arg1=nameDword, arg2=0};
      // NEVER touch this._merc, this._self.mercId, or this._containers.clearMerc()!
      const petUnit = world.getUnit('monster', ev.mercId)
      if (petUnit && petUnit.classId === 0 && ev.classId && ev.classId > 0) {
        petUnit.classId = ev.classId
      }
      const petOwnerId = ev.ownerId ?? world.selfId
      if (petUnit) {
        petUnit.ownerType = 'player'
        petUnit.ownerId = petOwnerId
      }
      const resolvedPetClassId = ev.classId ?? petUnit?.classId ?? 0
      if (
        isSummonAction &&
        ev.mercId < 900000 &&
        (resolvedPetClassId === 356 || resolvedPetClassId === 357)
      ) {
        for (const m of world._monsters.values()) {
          if (m.id >= 900000 && m.classId === resolvedPetClassId) {
            world._units.delete(m.key)
            world._monsters.delete(m.id)
            world._pets.delete(m.id)
            world.npcMotion.removeMonster(m.id)
          }
        }
      }
      // D2Client.dll 0x6fad1918..0x6fad194a (called by both 0x7A and 0x81):
      // New node initializes lifePct = 0x64 (100, percent scale); existing node updates
      // classId/ownerId/petType and clears isDead ([+0x20]=0) WITHOUT resetting lifePct.
      const prevPet = world._pets.get(ev.mercId)
      const useScale100 = is0x81 || isSummonAction
      world._pets.set(ev.mercId, {
        unitId: ev.mercId,
        ownerId: petOwnerId,
        petType,
        classId: resolvedPetClassId,
        ...(prevPet?.areaId !== undefined ? { areaId: prevPet.areaId } : {}),
        lifePct:
          prevPet !== undefined
            ? prevPet.lifePct
            : useScale100
              ? 100
              : petUnit?.lifePct && petUnit.lifePct > 0
                ? petUnit.lifePct
                : 128,
        lifePctScale: prevPet?.lifePctScale ?? (useScale100 ? 100 : 128),
        isDead: false,
        ...(is0x81
          ? { arg0: evSeed ?? 0, arg1: evNameDword ?? 0, arg2: 0 }
          : {
              ...(prevPet?.arg0 !== undefined ? { arg0: prevPet.arg0 } : {}),
              ...(prevPet?.arg1 !== undefined ? { arg1: prevPet.arg1 } : {}),
              ...(prevPet?.arg2 !== undefined ? { arg2: prevPet.arg2 } : {}),
            }),
      })
      // D2Client.dll 0x6FAD1B10: if the monster unit already exists (0xAC preceded 0x7A/0x81),
      // refresh owner metadata and skeleton/necromage (363/364) palette index immediately.
      if (petUnit) {
        petUnit.ownerType = 'player'
        petUnit.ownerId = petOwnerId
        const ownerPlr = world.getUnit('player', petOwnerId)
        const explicitOwnerWClass =
          (ownerPlr as { weaponClass?: string } | undefined)?.weaponClass ??
          (ownerPlr as { wclass?: string } | undefined)?.wclass
        const ownerEquip =
          petOwnerId === world.selfId && world.selfId !== 0
            ? Array.from(world._containers.equipment.values())
            : Array.from(world.resolvePlayerActiveEquipment(petOwnerId, false) ?? [])
        const ownerWClass =
          explicitOwnerWClass ??
          (ownerEquip.length > 0 ? resolveEquippedWeaponClass(ownerEquip) : undefined)
        if (ownerWClass) {
          petUnit.ownerWeaponClass = ownerWClass
        }
        if (petUnit.classId === 363 || petUnit.classId === 364) {
          world.initMonsterPaletteIndex(petUnit)
        }
      }
    } else {
      // petType === 7 (hireling): BOTH 0x7A and 0x81 call 0x6fad18c0 to register/update g_pPetList
      // for ALL owners (including teammates' hirelings!), while maintaining local `this._merc` /
      // `this._self.mercId` projection ONLY when owner matches local player (selfId !== 0).
      const useScale100 = is0x81 || isSummonAction
      const isOwnOwner = useScale100
        ? world.selfId !== 0 && ev.ownerId === world.selfId
        : ev.ownerId === undefined || ev.ownerId === world.selfId || world.selfId === 0
      const targetOwnerId = ev.ownerId ?? world.selfId
      // D2Client.dll 0x6FAD18C0 accepts any petUnitId (incl. 0) on both wire 0x7A and wire 0x81;
      // keep mercId === 0 clear strictly for legacy synthetic events without source: 0x81.
      const hasPetNode = isSummonAction || is0x81 || ev.mercId !== 0
      const prevPet = hasPetNode ? world._pets.get(ev.mercId) : undefined
      const mercUnit = hasPetNode ? world.getUnit('monster', ev.mercId) : undefined

      if (isOwnOwner) {
        const prevMerc = world._merc
        // Issue #994: Detect when S2C 0x81 AssignMerc replaces an existing mercenary
        // (vs resurrecting the same dead mercenary or re-syncing on area/Act transition).
        const hasMatchingIdentity =
          prevMerc !== null &&
          (ev.classId === undefined ||
            ev.classId === 0 ||
            prevMerc.classId === 0 ||
            ev.classId === prevMerc.classId) &&
          ((evNameId !== undefined &&
            prevMerc.nameId !== undefined &&
            evNameId === prevMerc.nameId) ||
            (evSeed !== undefined &&
              prevMerc.seed !== undefined &&
              evSeed === prevMerc.seed)) &&
          (evNameId === undefined ||
            prevMerc.nameId === undefined ||
            evNameId === prevMerc.nameId) &&
          (evSeed === undefined ||
            prevMerc.seed === undefined ||
            evSeed === prevMerc.seed)
        const isReplacingMerc =
          !isSummonAction &&
          ev.mercId !== 0 &&
          prevMerc !== null &&
          ((ev.classId !== undefined &&
            ev.classId > 0 &&
            prevMerc.classId > 0 &&
            ev.classId !== prevMerc.classId) ||
            (evNameId !== undefined &&
              prevMerc.nameId !== undefined &&
              evNameId !== prevMerc.nameId) ||
            (evSeed !== undefined &&
              prevMerc.seed !== undefined &&
              evSeed !== prevMerc.seed) ||
            (!prevMerc.isDead &&
              !hasMatchingIdentity &&
              prevMerc.mercId !== 0 &&
              ev.mercId !== prevMerc.mercId))
        if ((!useScale100 && ev.mercId === 0) || isReplacingMerc) {
          world._containers.clearMerc()
        }
        if (prevMerc && prevMerc.mercId !== 0 && prevMerc.mercId !== ev.mercId) {
          world._pets.delete(prevMerc.mercId)
          if (isReplacingMerc) {
            world._pendingMercStats.delete(prevMerc.mercId)
            world._monsters.delete(prevMerc.mercId)
            world.npcMotion.removeMonster(prevMerc.mercId)
            world._units.delete(makeUnitKey(1, prevMerc.mercId))
          }
        }
        world._self.mercId = ev.mercId === 0 ? null : ev.mercId
        const resolvedClassId =
          ev.classId ?? (isReplacingMerc ? undefined : prevMerc?.classId) ?? mercUnit?.classId ?? 0
        const resolvedNameId =
          evNameId !== undefined
            ? evNameId
            : !isReplacingMerc && prevMerc?.nameId !== undefined
              ? prevMerc.nameId
              : undefined
        const resolvedSeed =
          evSeed !== undefined
            ? evSeed
            : !isReplacingMerc && prevMerc?.seed !== undefined
              ? prevMerc.seed
              : undefined
        const resolvedName =
          resolvedNameId !== undefined
            ? resolveHirelingName(resolvedClassId, resolvedNameId, 'ENG')
            : !isReplacingMerc
              ? prevMerc?.name
              : undefined
        const resolvedNameZh =
          resolvedNameId !== undefined
            ? resolveHirelingName(resolvedClassId, resolvedNameId, 'CHI')
            : !isReplacingMerc
              ? prevMerc?.nameZh
              : undefined
        if (mercUnit) {
          syncHirelingUnitOnAssign113c(
            world,
            mercUnit,
            ev.mercId,
            targetOwnerId,
            resolvedClassId,
            isSummonAction,
            resolvedName,
            resolvedNameZh,
            resolvedSeed,
          )
        }
        const mergedStats = new Map<number, number>()
        if (!isReplacingMerc && prevMerc?.stats) {
          for (const [statId, val] of prevMerc.stats) {
            mergedStats.set(statId, val)
          }
        }
        if (ev.mercId !== 0) {
          const pendingStats = world._pendingMercStats.get(ev.mercId)
          if (pendingStats) {
            for (const [statId, val] of pendingStats) {
              mergedStats.set(statId, val)
            }
            world._pendingMercStats.delete(ev.mercId)
          }
          if (mercUnit && (!isReplacingMerc || prevMerc?.mercId !== ev.mercId)) {
            for (const st of mercUnit.stats.entries()) {
              mergedStats.set(st.statId, st.value)
            }
          }
          if (mercUnit) {
            for (const [statId, val] of mergedStats) {
              mercUnit.stats.set(statId, val)
            }
          }
        }
        const resolvedExp =
          mergedStats.get(13) ?? (isReplacingMerc ? undefined : prevMerc?.exp)
        if (resolvedExp !== undefined && !mergedStats.has(13)) {
          mergedStats.set(13, resolvedExp)
          if (mercUnit) {
            mercUnit.stats.set(13, resolvedExp)
          }
        }
        const nextPetLifePct =
          prevPet !== undefined
            ? prevPet.lifePct
            : useScale100
              ? 100
              : mercUnit?.lifePct && mercUnit.lifePct > 0
                ? mercUnit.lifePct
                : 128
        const nextPetLifeScale = prevPet?.lifePctScale ?? (useScale100 ? 100 : 128)
        world._merc = !hasPetNode
          ? null
          : {
              mercId: ev.mercId,
              ownerId: targetOwnerId,
              classId: resolvedClassId,
              ...(resolvedNameId !== undefined ? { nameId: resolvedNameId } : {}),
              ...(resolvedSeed !== undefined ? { seed: resolvedSeed } : {}),
              ...(resolvedName !== undefined ? { name: resolvedName } : {}),
              ...(resolvedNameZh !== undefined ? { nameZh: resolvedNameZh } : {}),
              ...(prevPet?.areaId !== undefined ? { areaId: prevPet.areaId } : {}),
              exp: resolvedExp,
              lifePct: useScale100
                ? nextPetLifePct
                : mercUnit?.lifePct && mercUnit.lifePct > 0
                  ? mercUnit.lifePct
                  : 128,
              lifePctScale: useScale100 ? nextPetLifeScale : 128,
              isDead: false,
              reviveCost: 0,
              stats: mergedStats,
              hireList: world._mercHireList,
            }
        if (hasPetNode) {
          for (const [id, p] of world._pets.entries()) {
            if (p.petType === 7 && p.ownerId === targetOwnerId && id !== ev.mercId) {
              world._pets.delete(id)
            }
          }
          world._pets.set(ev.mercId, {
            unitId: ev.mercId,
            ownerId: targetOwnerId,
            petType: 7,
            classId: resolvedClassId,
            ...(prevPet?.areaId !== undefined ? { areaId: prevPet.areaId } : {}),
            lifePct: nextPetLifePct,
            lifePctScale: nextPetLifeScale,
            isDead: false,
            ...(is0x81
              ? { arg0: evSeed ?? 0, arg1: evNameDword ?? 0, arg2: 0 }
              : {
                  ...(prevPet?.arg0 !== undefined ? { arg0: prevPet.arg0 } : {}),
                  ...(prevPet?.arg1 !== undefined ? { arg1: prevPet.arg1 } : {}),
                  ...(prevPet?.arg2 !== undefined ? { arg2: prevPet.arg2 } : {}),
                }),
            ...(resolvedNameId !== undefined ? { nameId: resolvedNameId } : {}),
            ...(resolvedName !== undefined ? { name: resolvedName } : {}),
            ...(resolvedNameZh !== undefined ? { nameZh: resolvedNameZh } : {}),
          })
        } else {
          for (const [id, p] of world._pets.entries()) {
            if (p.petType === 7 && p.ownerId === targetOwnerId) {
              world._pets.delete(id)
            }
          }
        }
      } else if (hasPetNode) {
        // Remote player's hireling (or selfId === 0 on wire 0x7A/0x81): register in `_pets`
        // without touching local `this._merc`, `this._self.mercId`, or `_containers.merc`!
        const resolvedClassId = ev.classId ?? prevPet?.classId ?? mercUnit?.classId ?? 0
        const resolvedNameId = evNameId ?? prevPet?.nameId
        const resolvedSeed = evSeed ?? prevPet?.arg0
        const resolvedName =
          resolvedNameId !== undefined
            ? resolveHirelingName(resolvedClassId, resolvedNameId, 'ENG')
            : prevPet?.name
        const resolvedNameZh =
          resolvedNameId !== undefined
            ? resolveHirelingName(resolvedClassId, resolvedNameId, 'CHI')
            : prevPet?.nameZh
        if (mercUnit) {
          syncHirelingUnitOnAssign113c(
            world,
            mercUnit,
            ev.mercId,
            targetOwnerId,
            resolvedClassId,
            isSummonAction,
            resolvedName,
            resolvedNameZh,
            resolvedSeed,
          )
        }
        for (const [id, p] of world._pets.entries()) {
          if (p.petType === 7 && p.ownerId === targetOwnerId && id !== ev.mercId) {
            world._pets.delete(id)
          }
        }
        world._pets.set(ev.mercId, {
          unitId: ev.mercId,
          ownerId: targetOwnerId,
          petType: 7,
          classId: resolvedClassId,
          ...(prevPet?.areaId !== undefined ? { areaId: prevPet.areaId } : {}),
          lifePct: prevPet !== undefined ? prevPet.lifePct : useScale100 ? 100 : 128,
          lifePctScale: prevPet?.lifePctScale ?? (useScale100 ? 100 : 128),
          isDead: false,
          ...(is0x81
            ? { arg0: evSeed ?? 0, arg1: evNameDword ?? 0, arg2: 0 }
            : {
                ...(prevPet?.arg0 !== undefined ? { arg0: prevPet.arg0 } : {}),
                ...(prevPet?.arg1 !== undefined ? { arg1: prevPet.arg1 } : {}),
                ...(prevPet?.arg2 !== undefined ? { arg2: prevPet.arg2 } : {}),
              }),
          ...(resolvedNameId !== undefined ? { nameId: resolvedNameId } : {}),
          ...(resolvedName !== undefined ? { name: resolvedName } : {}),
          ...(resolvedNameZh !== undefined ? { nameZh: resolvedNameZh } : {}),
        })
      }
    }
  } else if (ev.kind === 'exp' && ev.value !== undefined) {
    // S2C 0xA1/0xA2 MonsterStatAddByte/Word (D2Client.dll 0x6fb5ea40 jt[3..4], ebp=1):
    // 1. Lookup ANY monster in table[1] (0x6fbba808); return immediately on miss (no _pendingMercStats!).
    // 2. When stat === 12 (0x0C, level), call 0x6fb5e3f0 -> 0x6fb32fe0 BEFORE AddUnitStat.
    // 3. Call D2Common.#10551 (signed 32-bit add; keep unsigned >>> 0 only for stat 13 experience > 2^31).
    const mUnit = ev.mercId !== undefined ? world.getUnit('monster', ev.mercId) : undefined
    if (!mUnit) return
    const statId = ev.stat ?? ev.statId ?? 13
    if (statId === 12) {
      recalcUnitEquipment0x6FB32FE0(world, mUnit)
    }
    const isCurrentMerc = Boolean(world._merc && world._merc.mercId === ev.mercId)
    const baseVal = mUnit.stats.has(statId)
      ? mUnit.stats.getBase(statId)
      : isCurrentMerc && world._merc!.stats.has(statId)
        ? world._merc!.stats.get(statId)!
        : isCurrentMerc && statId === 13 && world._merc!.exp !== undefined
          ? world._merc!.exp
          : 0
    const v = statId === 13 ? (baseVal + ev.value) >>> 0 : (baseVal + ev.value) | 0
    mUnit.stats.set(statId, v, 0)
    if (isCurrentMerc && world._merc) {
      world._merc.stats.set(statId, v)
      if (statId === 13) {
        world._merc.exp = v
      }
    }
  } else if (ev.kind === 'stat' || ev.kind === 'attr' || ev.kind === 'reviveCost') {
    const statId = ev.stat ?? ev.statId
    const revNameId =
      ev.nameId ?? ev.deadNameId ?? (ev as { reviveNameId?: number }).reviveNameId
    const revCost = ev.reviveCost ?? ev.value
    if (ev.mercId !== undefined && statId !== undefined && ev.value !== undefined) {
      // S2C 0x9E/0x9F/0xA0 MonsterStatByte/Word/Dword (D2Client.dll 0x6fb5ea40 jt[0..2], ebp=0):
      // 1. Lookup ANY monster in table[1] (0x6fbba808); return immediately on miss (no _pendingMercStats!).
      // 2. When stat === 12 (0x0C, level), call 0x6fb5e3f0 -> 0x6fb32fe0 BEFORE SetUnitStat.
      // 3. Call D2Common.#10887 (SetUnitStat: unsigned >>> 0 for stat 13 experience, signed i32 otherwise).
      const mercUnit = world.getUnit('monster', ev.mercId)
      if (!mercUnit) return
      if (statId === 12) {
        recalcUnitEquipment0x6FB32FE0(world, mercUnit)
      }
      const v = statId === 13 ? ev.value >>> 0 : ev.value | 0
      mercUnit.stats.set(statId, v, 0)
      if (world._merc && world._merc.mercId === ev.mercId) {
        world._merc.stats.set(statId, v)
        if (statId === 13) {
          world._merc.exp = v
        }
      }
    } else if (ev.mercId === undefined && revNameId !== undefined && revCost !== undefined) {
      // 0x9B MercReviveCost (D2Client.dll 0x6fb5e1e0 -> 0x6fafa350): stores the name id at
      // `word [0x6fba23e8]` and the cost at `dword [0x6fbcc334]`. D2Game sends `0x9B(nameId, cost)` when
      // the hireling dies (0x6fcb8120 -> 0x6fcb8200) or on join with a dead hireling (0x6fcb75a8), and
      // `0x9B(0xFFFF, 0)` to clear it after a resurrect / hire (0x6fc6906a, 0x6fce0faa).
      world._deadMercNameId = revNameId & 0xffff
      world._deadMercReviveCost = world._deadMercNameId === DEAD_MERC_NAME_ID_NONE ? 0 : revCost
      if (world._deadMercNameId === DEAD_MERC_NAME_ID_NONE) {
        if (world._merc) {
          if (world._merc.mercId === 0) {
            // Placeholder created from a previous 0x9B dead record with no hireling unit: nothing left.
            world._merc = null
          } else {
            world._merc.reviveCost = 0
            world._merc.deadNameId = undefined
            world._merc.reviveNameId = undefined
            const liveMercUnit = world.getUnit('monster', world._merc.mercId)
            if (
              liveMercUnit &&
              !liveMercUnit.dead &&
              liveMercUnit.mode !== 0 &&
              liveMercUnit.mode !== 12 &&
              liveMercUnit.lifePct > 0
            ) {
              world._merc.isDead = false
            }
          }
        }
        world._containers.setSelfMercId(resolveOwnMercId113c(world))
        return
      }
      const currentClassId = world._merc?.classId ?? 0
      const resolvedName = resolveHirelingName(currentClassId, revNameId, 'ENG')
      const resolvedNameZh = resolveHirelingName(currentClassId, revNameId, 'CHI')
      if (!world._merc) {
        world._merc = {
          mercId: 0,
          ownerId: world.selfId,
          classId: 0,
          nameId: revNameId,
          name: resolvedName,
          nameZh: resolvedNameZh,
          lifePct: 0,
          isDead: true,
          reviveCost: revCost,
          deadNameId: revNameId,
          reviveNameId: revNameId,
          stats: new Map<number, number>(),
          hireList: world._mercHireList,
        }
      } else {
        // D2Client.dll 0x6fb5e1e0 -> 0x6fafa350: S2C 0x9B only writes dead-merc globals [0x6fba23e8]/[0x6fbcc334]
        // and NEVER deletes nodes from g_pPetList (`_pets`), preserving the dead local hireling node retained
        // by 0x6fad1840 (`RemoveRosterPet`, S2C 0x7A action=0).
        world._merc.nameId = revNameId
        world._merc.name = resolvedName
        world._merc.nameZh = resolvedNameZh
        world._merc.deadNameId = revNameId
        world._merc.reviveNameId = revNameId
        world._merc.reviveCost = revCost
        world._merc.lifePct = 0
        world._merc.isDead = true
      }
    }
  } else if (
    ev.kind === 'hireList' ||
    ev.kind === 'forHireListStart' ||
    ev.kind === 'hireListStart' ||
    ev.kind === 'forHire'
  ) {
    if (ev.nameId === undefined || ev.kind === 'forHireListStart' || ev.kind === 'hireListStart') {
      // 0x4F StartMercList
      world._mercHireList.length = 0
    } else {
      // 0x4E MercForHire (D2Client.dll 0x6faf5a50): fixed 10-slot table (0x6fbc9685..0x6fbc9725, stride 0x10);
      // drop 11th and subsequent entries until 0x4F clears the list.
      if (world._mercHireList.length < MERC_HIRE_LIST_MAX_SLOTS_113C) {
        world._mercHireList.push({
          nameId: ev.nameId & 0xffff,
          seed: (ev.seed ?? ev.value ?? 0) >>> 0,
        })
      }
    }
  }
  world._containers.setSelfMercId(resolveOwnMercId113c(world))
}
