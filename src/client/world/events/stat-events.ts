/**
 * `StatSet`, `WalkVerify`, `LifeMana`, `Experience`, and `WeaponSwitch` event handlers.
 */

import { ITEM_FLAG_TARGETING, unitTypeFromId, type ItemData } from '../../../netproto/index.ts'
import { isSkillsTxtRow113c } from '../../../common/skills/skill-input-predicates-113c.ts'
import type { ClientInventoryManager } from '../inventory.ts'
import { computeEffectiveMercenaryStats } from '../derived-stats.ts'
import { makeUnitKey, type ClientUnit } from '../client-unit.ts'
import {
  DEAD_MERC_NAME_ID_NONE,
  MAX_D2_STAT_ID,
  type ClientWorldInternal,
} from '../world-skill-state-tables.ts'
import type { ServerEventOf } from './event-types.ts'
import {
  findWorldItemById,
  getEquipSlot113c,
  hasNoEquipFlag113c,
  isBrokenItem113c,
  ITEM_FLAG_NOEQUIP,
  recalcUnitEquipment0x6FB32FE0,
  syncItemFlagEverywhere,
  type MutableItemData,
} from './shared-item-helpers.ts'
import { normalizeMonsterHpStatValue } from './shared-monster-helpers.ts'
import {
  applyUnitDriftCheck0x6FADA1B0,
  clearUnitDeadFlag0x6FB56210,
  clearZeroLifeDeathInTown,
  downgradeSelfRunOnStaminaExhausted,
} from './shared-unit-helpers.ts'

/** `sgptDataTables+0xC6C` / `+0xC70` bit packing for stat 0xCC (`item_charged_skill`, D2Client.dll 0x6fb359ff..0x6fb35a15). */

const ITEM_CHARGED_SKILL_PARAM_SHIFT = 6

const ITEM_CHARGED_SKILL_PARAM_MASK = 0x3f

/**
 * `D2Client.dll 0x6fb5c970`: on local player level-up (stat 12), walks every equipped inventory item
 * (`#10460`/`#10464`/`#11147`/`#11160`) to un-apply (`#11127`) and re-apply (`#10164`) item statlists,
 * oskills, and charged skills on the player unit, and unconditionally re-selects saved left/right skills
 * with native owner `-1` (`D2Common.#10546` / `#10978`).
 */
function refreshLocalPlayerItemsAndSkillsOnLevel0x6FB5C970(
  world: ClientWorldInternal,
  playerUnit: ClientUnit | undefined,
): void {
  const savedLeft = world._self.leftSkill
  const savedRight = world._self.rightSkill
  // Walk all equipped local items (slots 1..10): re-apply level-scaling item statlists, oskills, and charges.
  world._self.skillCharges.clear()
  for (const eq of world._containers.equipment.values()) {
    if (!eq) continue
    const slot = getEquipSlot113c(eq)
    if (slot < 1 || slot > 10) continue
    if (hasNoEquipFlag113c(eq) || isBrokenItem113c(eq)) continue
    const statSources: Array<readonly { statId: number; param?: number; value: number }[] | undefined> = [
      eq.stats,
      eq.runewordStats,
    ]
    if (Array.isArray(eq.setBonusStats)) {
      for (const sb of eq.setBonusStats) {
        if (Array.isArray(sb?.stats)) {
          statSources.push(sb.stats)
        }
      }
    }
    for (const list of statSources) {
      if (!Array.isArray(list)) continue
      for (const st of list) {
        if (st.statId === 204) {
          const layer = (st.param ?? 0) >>> 0
          const skillId = layer >>> 6
          const charges = st.value & 0xff
          if (skillId > 0) {
            const prev = world._self.skillCharges.get(skillId) ?? 0
            world._self.skillCharges.set(skillId, Math.max(prev, charges))
          }
        }
      }
    }
    if (playerUnit) {
      playerUnit.itemStatSyncSeq++
    }
  }
  world._containers.revision++
  world._containers.hudRevision++
  // 0x6fb5ca1a..0x6fb5ca2b: re-select native saved left/right skills with owner -1 (0xffffffff);
  // non-native item-granted skills preserve their itemId binding.
  const isNativeSkill = (skillId: number): boolean => {
    if (skillId <= 0) return true
    const entry = world._self.skillEntries.get(skillId)
    if (entry && ((entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0)) > 0) return true
    return (world._self.skills.get(skillId) ?? 0) > 0 || world._self.defaultSkills.has(skillId)
  }
  if (isSkillsTxtRow113c(savedLeft)) {
    world._self.leftSkill = savedLeft
    if (isNativeSkill(savedLeft)) {
      world._self.leftSkillItemId = undefined
      if (playerUnit) playerUnit.leftSkillItemId = undefined
    }
    if (playerUnit) {
      playerUnit.leftSkill = savedLeft
    }
  }
  if (isSkillsTxtRow113c(savedRight)) {
    world._self.rightSkill = savedRight
    if (isNativeSkill(savedRight)) {
      world._self.rightSkillItemId = undefined
      if (playerUnit) playerUnit.rightSkillItemId = undefined
    }
    if (playerUnit) {
      playerUnit.rightSkill = savedRight
    }
    world.syncSelfRightHandAuraState(savedRight)
  }
  world._levelItemSkillRefreshSeq++
}

function applyPlayerStatPostHook0x6FB5EB10(
  world: ClientWorldInternal,
  playerUnit: ClientUnit,
  stat: number,
  value: number,
  isSelf: boolean,
): void {
  switch (stat) {
    case 0:
    case 2:
      recalcUnitEquipment0x6FB32FE0(world, playerUnit)
      break
    case 6:
      if (value !== 0 && playerUnit.mode === 17) {
        // D2Client.dll 0x6fb5eb35..0x6fb5eb48: set mode 5 (PLRMODE_TNEUTRAL) and call 0x6fb56210 to clear 0x10000.
        playerUnit.mode = 5
        clearUnitDeadFlag0x6FB56210(playerUnit)
        if (isSelf) {
          world._isSelfDead = false
          world._self.isDead = false
          world._self.mode = 5
        }
        if ((value | 0) > 0 && playerUnit.lifePct <= 0) {
          const maxRaw = playerUnit.stats.get(7)
          playerUnit.lifePct =
            maxRaw > 0 ? Math.min(128, Math.max(1, Math.round((value / maxRaw) * 128))) : 128
        }
      } else if (isSelf && !world._self.isDead && world._self.life > 0 && playerUnit.lifePct <= 0) {
        playerUnit.lifePct =
          world._self.maxLife > 0
            ? Math.min(128, Math.max(1, Math.round((world._self.life / world._self.maxLife) * 128)))
            : 128
      }
      break
    case 12: {
      if (world.selfId !== 0) {
        const gpPlayer = world.getUnit('player', world.selfId)
        if (gpPlayer) {
          recalcUnitEquipment0x6FB32FE0(world, gpPlayer)
        }
      }
      if (isSelf) {
        refreshLocalPlayerItemsAndSkillsOnLevel0x6FB5C970(world, playerUnit)
        recalcUnitEquipment0x6FB32FE0(world, playerUnit)
      }
      break
    }
    default:
      break
  }
}

/**
 * Mirrors `D2Client.dll 0x6fb32210` for S2C 0x3E stat `0xCC` (204 `item_charged_skill`):
 * - Searches the item's modifier stat lists (`stats`, `runewordStats`) for an existing non-zero stat 204
 *   at exact layer `(skillId << 6) | (skillLevel & 0x3F)`.
 * - Requires `1 <= (prevVal >> 8) <= 0xFF` (`0x6fb322ae..0x6fb322ba`), clamps `curCharges` to `[0, maxCharges]`
 *   (`0x6fb322bc..0x6fb322ce`), and writes `(maxCharges << 8) | clamped`.
 * - On miss, recurses through socketed children (`pItem+0x60`, `0x6fb32263..0x6fb322a3`).
 * - Never inserts a synthetic `maxCharges = 0` entry when no matching stat exists.
 */
function updateItemChargedSkill113c(
  containers: ClientInventoryManager,
  item: ItemData,
  targetLayer: number,
  reqCharges: number,
  visited = new Set<number>(),
): number | null {
  if (visited.has(item.id)) return null
  visited.add(item.id)

  const flatLists: readonly ('stats' | 'runewordStats')[] = ['stats', 'runewordStats']
  for (const prop of flatLists) {
    const src = item[prop]
    if (!Array.isArray(src)) continue
    const idx = src.findIndex(
      (s) => s.statId === 204 && (((s.param ?? 0) & 0xffff) === targetLayer) && s.value !== 0,
    )
    if (idx < 0) continue
    const maxCharges = (src[idx]!.value | 0) >> 8
    if (maxCharges <= 0 || maxCharges > 0xff) return null
    const clamped = reqCharges <= 0 ? 0 : reqCharges >= maxCharges ? maxCharges : reqCharges
    const nextVal = ((maxCharges << 8) + (clamped & 0xff)) | 0
    const nextList = [...src]
    nextList[idx] = { statId: 204, value: nextVal, param: targetLayer }
    ;(item as MutableItemData)[prop] = nextList
    const canonical = containers.allById.get(item.id)
    if (canonical && canonical !== item) {
      ;(canonical as MutableItemData)[prop] = nextList
    }
    return clamped
  }

  if (Array.isArray(item.setBonusStats)) {
    for (let sbIdx = 0; sbIdx < item.setBonusStats.length; sbIdx++) {
      const sb = item.setBonusStats[sbIdx]
      if (!sb || !Array.isArray(sb.stats)) continue
      const idx = sb.stats.findIndex(
        (s: { statId: number; param?: number; value: number }) =>
          s.statId === 204 && (((s.param ?? 0) & 0xffff) === targetLayer) && s.value !== 0,
      )
      if (idx < 0) continue
      const maxCharges = (sb.stats[idx]!.value | 0) >> 8
      if (maxCharges <= 0 || maxCharges > 0xff) return null
      const clamped = reqCharges <= 0 ? 0 : reqCharges >= maxCharges ? maxCharges : reqCharges
      const nextVal = ((maxCharges << 8) + (clamped & 0xff)) | 0
      const nextStats = [...sb.stats]
      nextStats[idx] = { statId: 204, value: nextVal, param: targetLayer }
      const nextSetBonuses = [...item.setBonusStats]
      nextSetBonuses[sbIdx] = { index: sb.index, stats: nextStats }
      ;(item as MutableItemData).setBonusStats = nextSetBonuses
      const canonical = containers.allById.get(item.id)
      if (canonical && canonical !== item) {
        ;(canonical as MutableItemData).setBonusStats = nextSetBonuses
      }
      return clamped
    }
  }

  const fromContainer = containers.sockets.get(item.id)
  const fromEmbedded = (item as { socketedItems?: readonly ItemData[] }).socketedItems
  const children: ItemData[] = []
  if (fromContainer) children.push(...fromContainer)
  if (Array.isArray(fromEmbedded)) {
    for (const emb of fromEmbedded) {
      if (!children.some((c) => c.id === emb.id)) children.push(emb)
    }
  }
  for (const child of children) {
    const updated = updateItemChargedSkill113c(containers, child, targetLayer, reqCharges, visited)
    if (updated !== null) {
      if (Array.isArray(fromEmbedded)) {
        const twin = fromEmbedded.find((e) => e.id === child.id && e !== child)
        if (twin) {
          ;(twin as MutableItemData).stats = child.stats
          ;(twin as MutableItemData).runewordStats = child.runewordStats
          ;(twin as MutableItemData).setBonusStats = child.setBonusStats
        }
      }
      return updated
    }
  }
  return null
}

export function handleStatSet(world: ClientWorldInternal, ev: ServerEventOf<'StatSet'>): void {
  // 1.13c stat ids are 9-bit (ItemStatCost.txt). netproto still wraps some non-stat packets
  // (0x8000|op / 0x9000|op opaque envelopes) as pseudo StatSet events;
  // those must never enter a unit StatList.
  if (ev.stat < 0 || ev.stat > MAX_D2_STAT_ID) return
  world.invalidatePlayerLightCache()
  if (!ev.unit) {
    // S2C 0x19 / 0x1D..0x1F (D2Client.dll 0x6fb5edf0 -> D2Common.#10887 + 0x6fb5eb10 on gpPlayer).
    const selfUnit =
      world.selfId !== 0 ? world._units.get(makeUnitKey('player', world.selfId)) : undefined
    const currentMode = selfUnit ? selfUnit.mode : world._self.mode
    const prevSelfIsDead = world._self.isDead
    const isWireBaseAttr = ev.source === 0x1d || ev.source === 0x1e || ev.source === 0x1f
    const applyParam = isWireBaseAttr ? 0 : (ev.param ?? 0)
    world._self.applyStat(ev.stat, ev.value, applyParam)
    // D2Client.dll 0x6fb5eb2a..0x6fb5eb48 revives strictly when value !== 0 && mode === 17 (PLRMODE_DEAD).
    if (ev.stat === 6 && currentMode !== 17) {
      world._self.isDead = prevSelfIsDead
    }
    clearZeroLifeDeathInTown(world)
    if (selfUnit) {
      // S2C 0x19 carries a synthetic `param: 1` delta tag in stats.ts; D2Client.dll 0x6fb5ee9d
      // always passes layer/param 0 to D2Common.#10887 for 0x19..0x1F.
      const statParam =
        isWireBaseAttr || ev.source === 0x19 || (ev.stat === 14 && ev.param === 1)
          ? 0
          : (ev.param ?? 0)
      selfUnit.stats.set(ev.stat, world._self.stats.getBase(ev.stat, statParam), statParam)
      applyPlayerStatPostHook0x6FB5EB10(world, selfUnit, ev.stat, ev.value, true)
    } else {
      if (ev.stat === 6 && ev.value !== 0 && world._self.mode === 17) {
        world._isSelfDead = false
        world._self.isDead = false
        world._self.mode = 5
      }
      if (ev.stat === 0 || ev.stat === 2) {
        world.recalcSelfEquipment()
      } else if (ev.stat === 12) {
        refreshLocalPlayerItemsAndSkillsOnLevel0x6FB5C970(world, undefined)
        world.recalcSelfEquipment()
      }
    }
    if (ev.stat === 10 || ev.stat === 11) {
      downgradeSelfRunOnStaminaExhausted(world)
    }
  } else if (unitTypeFromId(ev.unit.unitType) === 'player') {
    // S2C 0x20 AttributeNotification (D2Client.dll 0x6fb5ed80):
    // 1. Lookup in player hash table [0x6fbba608] ONLY; return on miss (no phantom unit).
    // 2. Call D2Common.#10887(player, stat, val, 0); mirror to `_self` only when `selfId !== 0 && id === selfId`.
    // 3. Call 0x6fb5eb10(player, stat, val) for BOTH local and remote players.
    const playerUnit = world.getUnit('player', ev.unit.id)
    if (!playerUnit) return
    const statParam =
      ev.source === 0x20 ? 0 : ev.stat === 14 && ev.param === 1 ? 0 : (ev.param ?? 0)
    const isSelf = world.selfId !== 0 && playerUnit.id === world.selfId
    if (isSelf) {
      const prevSelfIsDead = world._self.isDead
      world._self.applyStat(ev.stat, ev.value, statParam)
      if (ev.stat === 6 && playerUnit.mode !== 17) {
        world._self.isDead = prevSelfIsDead
      }
      clearZeroLifeDeathInTown(world)
      playerUnit.stats.set(ev.stat, world._self.stats.getBase(ev.stat, statParam), statParam)
    } else {
      playerUnit.stats.set(ev.stat, ev.value, statParam)
    }
    applyPlayerStatPostHook0x6FB5EB10(world, playerUnit, ev.stat, ev.value, isSelf)
    if (isSelf && (ev.stat === 10 || ev.stat === 11)) {
      downgradeSelfRunOnStaminaExhausted(world)
    }
  } else if (ev.unit && (ev.unit.unitType === 4 || unitTypeFromId(ev.unit.unitType) === 'item')) {
    const itemId = ev.unit.id
    const item = findWorldItemById(world._containers, itemId)
    if (item) {
      // S2C 0x3E UpdateItemStats (D2Client.dll 0x6fb5e300 -> 0x6fb35990):
      // `ev.value` is always a stat value, never item flags.
      if (ev.stat === 204) {
        // D2Client.dll 0x6fb359dd..0x6fb35a20 -> 0x6fb32210:
        // skillId = rawParam >>> 6 (+0xC6C), skillLevel = rawParam & 0x3F (+0xC70), charges = value & 0xFF.
        const rawParam = (ev.param ?? 0) & 0xffff
        const skillId = rawParam >>> ITEM_CHARGED_SKILL_PARAM_SHIFT
        const skillLevel = rawParam & ITEM_CHARGED_SKILL_PARAM_MASK
        const targetLayer = ((skillId << ITEM_CHARGED_SKILL_PARAM_SHIFT) + skillLevel) >>> 0
        const reqCharges = ev.value & 0xff
        const clamped = updateItemChargedSkill113c(world._containers, item, targetLayer, reqCharges)
        if (clamped !== null) {
          const isLocalOwnedItem =
            world._containers.equipment.has(itemId) ||
            world._containers.isHeldInLocalPlayerContainer(itemId)
          if (skillId > 0 && isLocalOwnedItem) {
            world._self.skillCharges.set(skillId, clamped)
            if (clamped <= 0) {
              // Depleting an item's charged copy leaves the player's own learned skill hand intact;
              // only unlearned charged skills clear the hand.
              const nativeEntry = world._self.skillEntries.get(skillId)
              const nativeLevel = nativeEntry
                ? (nativeEntry.baseLevel ?? nativeEntry.level ?? 0) + (nativeEntry.bonus ?? 0)
                : 0
              const shouldClearHand = (handItemId: number | undefined): boolean => {
                if (nativeLevel > 0) return false
                return handItemId === undefined || handItemId === 0xffffffff || handItemId === itemId
              }
              if (world._self.leftSkill === skillId && shouldClearHand(world._self.leftSkillItemId)) {
                world._self.leftSkill = 0
                world._self.leftSkillItemId = undefined
              }
              if (world._self.rightSkill === skillId && shouldClearHand(world._self.rightSkillItemId)) {
                world._self.rightSkill = 0
                world._self.rightSkillItemId = undefined
              }
            }
          }
          world._containers.revision++
          world._containers.hudRevision++
        }
      } else if (ev.stat >= 0 && ev.stat <= MAX_D2_STAT_ID) {
        let mutated = false
        // D2Client.dll 0x6fb35a23..0x6fb35a34: only when 1-bit flag === 1, call D2Common.#10887(pItem, stat, val, 0)
        // with hardcoded layer 0 (never ev.param).
        if (ev.flag === 1) {
          const mutableStats = [...item.stats]
          const existingIdx = mutableStats.findIndex(
            (s) => s.statId === ev.stat && (s.param ?? 0) === 0,
          )
          if (existingIdx >= 0) {
            mutableStats[existingIdx] = { statId: ev.stat, value: ev.value, param: 0 }
          } else {
            mutableStats.push({ statId: ev.stat, value: ev.value, param: 0 })
          }
          const mItem = item as MutableItemData & { curDurability?: number; goldAmount?: number }
          mItem.stats = mutableStats
          if (ev.stat === 72) {
            mItem.curDurability = ev.value
            mItem.durability = ev.value
          } else if (ev.stat === 73) {
            mItem.maxDurability = ev.value
          } else if (ev.stat === 70) {
            mItem.quantity = ev.value
          } else if (ev.stat === 31) {
            mItem.defense = ev.value
          } else if (ev.stat === 14) {
            mItem.goldAmount = ev.value
          } else if (ev.stat === 194) {
            mItem.totalSockets = ev.value
          }
          mutated = true
        }
        // D2Client.dll 0x6fb35a34..0x6fb35a96:
        //   stat != 0x46 (70) -> call 0x6fb32fe0(pPlayer) when gpPlayerUnit != NULL
        //   stat == 0x46 && (value | 0) > 0 -> clear 0x04 (TARGETING) and 0x4000 (NOEQUIP), NOT 0x100 (BROKEN).
        if (ev.stat !== 70) {
          if (world.selfId !== 0) {
            const selfUnit3e = world.getUnit('player', world.selfId)
            if (selfUnit3e) {
              recalcUnitEquipment0x6FB32FE0(world, selfUnit3e)
            } else {
              world.recalcSelfEquipment()
            }
          }
        } else if ((ev.value | 0) > 0) {
          const clearedT = syncItemFlagEverywhere(world, item, ITEM_FLAG_TARGETING, false)
          const clearedN = syncItemFlagEverywhere(world, item, ITEM_FLAG_NOEQUIP, false)
          if (clearedT || clearedN) mutated = true
        }
        if (mutated) {
          world._containers.revision++
          world._containers.hudRevision++
        }
      }
    }
  } else {
    const isMonsterTarget = unitTypeFromId(ev.unit.unitType) === 'monster'
    if (isMonsterTarget && world._merc && ev.unit.id === world._merc.mercId) {
      world._merc.stats.set(ev.stat, ev.value)
      if (ev.stat === 13) {
        world._merc.exp = ev.value
      }
    }
    const targetUnit = isMonsterTarget
      ? world.ensureWorldOrGroundUnit(ev.unit.unitType, ev.unit.id)
      : world.ensureUnit(ev.unit.unitType, ev.unit.id)
    if (!targetUnit) return
    targetUnit.stats.set(ev.stat, ev.value, ev.param ?? 0)
    if (world._merc && targetUnit.unitType === 'monster' && targetUnit.id === world._merc.mercId) {
      world._merc.stats.set(ev.stat, ev.value)
      if (ev.stat === 13) {
        world._merc.exp = ev.value
      }
    }
    if (targetUnit.unitType === 'monster' && (ev.stat === 6 || ev.stat === 7)) {
      const rawHp = normalizeMonsterHpStatValue(
        targetUnit.stats.get(6) ??
          (world._merc && targetUnit.id === world._merc.mercId
            ? world._merc.stats.get(6)
            : undefined),
      )
      const rawMaxHp =
        normalizeMonsterHpStatValue(
          targetUnit.stats.get(7) ??
            (world._merc && targetUnit.id === world._merc.mercId
              ? world._merc.stats.get(7)
              : undefined),
        ) ??
        (world._merc && targetUnit.id === world._merc.mercId
          ? computeEffectiveMercenaryStats(world)?.maxHp
          : undefined)
      if (rawHp !== undefined && rawMaxHp !== undefined && rawMaxHp > 0) {
        const life128 =
          rawHp <= 0
            ? 0
            : Math.min(128, Math.max(1, Math.round((rawHp * 128) / rawMaxHp)))
        targetUnit.lifePct = life128
        const motionUnit = world.npcMotion.getUnit(targetUnit.id)
        if (motionUnit) {
          motionUnit.lifeByte = life128
        }
        if (world._merc && targetUnit.id === world._merc.mercId) {
          world._merc.lifePct = life128
          world._merc.lifePctScale = 128
          world._merc.isDead = rawHp <= 0 || world._deadMercNameId !== DEAD_MERC_NAME_ID_NONE
        }
        const pet = world._pets.get(targetUnit.id)
        if (pet) {
          pet.lifePct = life128
          pet.lifePctScale = 128
          pet.isDead = rawHp <= 0
        }
      }
    }
  }
}

export function handleWalkVerify(world: ClientWorldInternal, ev: ServerEventOf<'WalkVerify'>): void {
  // D2Client.dll 0x6fb5d950 -> 0x6fb5c140:
  // 1. Lookup gpPlayer [0x6fbcbbfc]; NULL -> return.
  // 2. D2Common.#10887(gpPlayer, STAT_STAMINA=10, stamina << 8, 0).
  // 3. 0x6fada1b0(gpPlayer, x, y, 0, (u16)(x + dx), (u16)(y + dy)) (L2 also verifies via predictor).
  // 4. Downgrade local player from run to walk if stamina is exhausted.
  const atX = ev.x ?? 0
  const atY = ev.y ?? 0
  const selfUnit = world.selfId !== 0 ? world._units.get(makeUnitKey('player', world.selfId)) : undefined
  if (!selfUnit) return
  const isMovementSkillActive =
    Boolean(
      selfUnit.castState &&
        (selfUnit.castState.skillId === 107 ||
          selfUnit.castState.skillId === 132 ||
          selfUnit.castState.skillId === 143 ||
          selfUnit.castState.skillId === 151),
    ) ||
    selfUnit.states.has(18) ||
    world._self.states.has(18)
  const isDeadSelf = selfUnit.dead || selfUnit.mode === 0 || selfUnit.mode === 17
  const canUpdatePos = !isMovementSkillActive && !isDeadSelf && atX !== 0 && atY !== 0

  world._self.applyLifeMana(
    -1,
    -1,
    ev.stamina,
    canUpdatePos ? atX : 0,
    canUpdatePos ? atY : 0,
  )
  if (ev.stamina >= 0) {
    selfUnit.stats.set(10 /* STAT_STAMINA */, (ev.stamina & 0x7fff) << 8, 0)
  }
  if (canUpdatePos) {
    const leadTargetX = (atX + (ev.vx ?? 0)) & 0xffff
    const leadTargetY = (atY + (ev.vy ?? 0)) & 0xffff
    applyUnitDriftCheck0x6FADA1B0(world, selfUnit, atX, atY, 0, leadTargetX, leadTargetY)
    selfUnit.x = atX
    selfUnit.y = atY
    world._self.x = atX
    world._self.y = atY
    if (!selfUnit.moving) {
      world._self.targetX = atX
      world._self.targetY = atY
    }
  }
  downgradeSelfRunOnStaminaExhausted(world)
}

export function handleLifeMana(world: ClientWorldInternal, ev: ServerEventOf<'LifeMana'>): void {
  const atX = ev.at?.x ?? 0
  const atY = ev.at?.y ?? 0
  const selfUnit = world.selfId !== 0 ? world._units.get(makeUnitKey('player', world.selfId)) : undefined

  const wasModeZeroDeath = selfUnit?.mode === 0
  const prevSelfDead = world._isSelfDead
  const prevSelfIsDead = world._self.isDead
  world._self.applyLifeMana(
    ev.life,
    ev.mana,
    ev.stamina,
    selfUnit ? 0 : atX,
    selfUnit ? 0 : atY,
    ev.lifeRegen,
    ev.manaRegen,
  )
  clearZeroLifeDeathInTown(world)
  if (wasModeZeroDeath) {
    world._isSelfDead = prevSelfDead
    world._self.isDead = prevSelfIsDead
  } else if (ev.life > 0) {
    world._isSelfDead = false
    world._self.isDead = false
  }
  if (selfUnit) {
    // D2Client.dll 0x6fb5ec05..0x6fb5ec32 (0x95) & 0x6fb5ecc5..0x6fb5ed12 (0x18):
    // unconditionally mirror all pool/regen stats onto local player unit via D2Common.#10887:
    // stat 6 (hitpoints << 8), stat 8 (mana << 8), stat 10 (stamina << 8), stat 74 (lifeRegen), stat 26 (manaRegen).
    if (ev.life >= 0) {
      selfUnit.stats.set(6 /* STAT_HITPOINTS */, ev.life << 8, 0)
    }
    if (ev.mana >= 0) {
      selfUnit.stats.set(8 /* STAT_MANA */, ev.mana << 8, 0)
    }
    if (ev.stamina >= 0) {
      selfUnit.stats.set(10 /* STAT_STAMINA */, ev.stamina << 8, 0)
    }
    if (typeof ev.lifeRegen === 'number') {
      selfUnit.stats.set(74 /* STAT_HPREGEN */, ev.lifeRegen, 0)
    }
    if (typeof ev.manaRegen === 'number') {
      selfUnit.stats.set(26 /* STAT_MANARECOVERY */, ev.manaRegen, 0)
    }
    // D2Client.dll 0x6fb5ec73 (0x95) & 0x6fb5ed53 (0x18): run 0x6fada1b0 drift check BEFORE
    // the mode 17 -> 5 revive check (skips on x == 0 || y == 0 or UNITFLAG_DEAD, never overwrites
    // an already-positioned local player's coords/targetX/Y, and runs uniformly even during movement skills).
    const wasUninitializedPos = selfUnit.x === 0 && selfUnit.y === 0
    const leadTargetX = (atX + (ev.vx ?? 0)) & 0xffff
    const leadTargetY = (atY + (ev.vy ?? 0)) & 0xffff
    const drift = applyUnitDriftCheck0x6FADA1B0(
      world,
      selfUnit,
      atX,
      atY,
      0,
      leadTargetX,
      leadTargetY,
    )
    const isMovementSkillActive =
      Boolean(
        selfUnit.castState &&
          (selfUnit.castState.skillId === 107 ||
            selfUnit.castState.skillId === 132 ||
            selfUnit.castState.skillId === 143 ||
            selfUnit.castState.skillId === 151),
      ) ||
      selfUnit.states.has(18) ||
      world._self.states.has(18)
    if (wasUninitializedPos && (selfUnit.x !== 0 || selfUnit.y !== 0)) {
      world._self.x = selfUnit.x
      world._self.y = selfUnit.y
      if (!selfUnit.moving) {
        world._self.targetX = selfUnit.x
        world._self.targetY = selfUnit.y
      }
    } else if (!world.skipSelfTurnStep && drift.checked && !isMovementSkillActive) {
      // Standalone ClientWorld (without OnlineSession predictor, e.g. raw .d2cap replay):
      // follow validated non-zero live coordinates after 0x6fada1b0 without clobbering targetX/Y while moving
      // or snapping backward during active movement skills (Charge/Leap/LeapAttack/Whirlwind / state 18, #1307).
      selfUnit.x = atX
      selfUnit.y = atY
      world._self.x = atX
      world._self.y = atY
      if (!selfUnit.moving) {
        world._self.targetX = atX
        world._self.targetY = atY
      }
    }
    // D2Client.dll 0x6fb5ebe0 (0x95, 0x6fb5ec78) & 0x6fb5eca0 (0x18, 0x6fb5ed58):
    // When life != 0 and dwMode == 0x11 (17, PLRMODE_DEAD), transitions to mode 5 (PLRMODE_TNEUTRAL)
    // unconditionally (mov edi, 5; call 0x6FADA6C0) and clears UNITFLAG_DEAD (Issue #1709).
    if (ev.life > 0 && selfUnit.mode === 17) {
      selfUnit.mode = 5
      clearUnitDeadFlag0x6FB56210(selfUnit)
      selfUnit.dead = false
      world._self.mode = 5
    }
    if (ev.life > 0 && selfUnit.lifePct <= 0) {
      selfUnit.lifePct =
        world._self.maxLife > 0
          ? Math.max(1, Math.round((world._self.life / world._self.maxLife) * 128))
          : 128
    }
  }
  downgradeSelfRunOnStaminaExhausted(world)
}

export function handleExperience(world: ClientWorldInternal, ev: ServerEventOf<'Experience'>): void {
  world._self.applyExperience(ev.value, ev.isDelta ?? false)
  const selfUnit =
    world.selfId !== 0 ? world._units.get(makeUnitKey('player', world.selfId)) : undefined
  if (selfUnit) selfUnit.stats.set(13, world._self.experience)
}

export function handleWeaponSwitch(world: ClientWorldInternal): void {
  // S2C 0x97 WeaponSwitch (1B, D2Client.dll 0x6fb5bf50):
  // Flips local weapon-set tab ([0x6fbcbc94] ^= 1) strictly when both Fog.#10227 (clientExpansion)
  // and game-flags expansion ([0x6fbc9854], written by S2C 0x01 GameFlags) are non-zero (#765).
  // Items and skills arrive separately via 0x9D action 0x17 and 0x23.
  if (world.clientExpansion && world.expansion) {
    world._self.weaponSet = world._self.weaponSet === 0 ? 1 : 0
    world.invalidatePlayerLightCache()
  }
}
