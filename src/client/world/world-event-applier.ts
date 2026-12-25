/**
 * ServerEvent State Machine Dispatcher & Outgoing Command Applier (`src/client/world/world-event-applier.ts`).
 */

import {
  ClickButtonId,
  ITEM_FLAG_COMPACT,
  ITEM_FLAG_ETHEREAL,
  ITEM_FLAG_IDENTIFIED,
  ITEM_FLAG_INSOCKET,
  ITEM_FLAG_PERSONALIZED,
  ITEM_FLAG_RUNEWORD,
  ITEM_FLAG_SOCKETED,
  ITEM_FLAG_TARGETING,
  MONSTATS_HCIDX_COUNT,
  RUNES_BIN_RECORD_SIZE_113C,
  mapD2gs0xB4ReasonToErrorCode113c,
  parseRunesBinRecord113c,
  resolveMonsterCmdLifePct,
  unitTypeFromId,
  unitTypeToId,
  wireUnitTypeId,
  type CharClassId,
  type ClientCommand,
  type ItemData,
  type NpcCommandPayload113c,
  type ServerEvent,
  type SkillLevel,
  type UnitRef,
  type UnitType,
  type UnitTypeId,
  type UnitTypeName,
} from '../../netproto/index.ts'
import type { ClientInventoryManager } from './inventory.ts'
import { resolveUnitMonSoundRow113c } from '../../common/audio/mon-sounds-113c.ts'
import { getSoundIdByName113c } from '../../common/audio/sounds-113c.ts'
import { CANONICAL_NPC_MSG_ID_TO_TBL_KEY } from '../../common/data/canonical-npc-dialog-table.ts'
import { OVERLAY_TXT_ROWS } from '../../common/data/overlay-txt-rows.ts'
import { resolveTblKey } from '../../common/data/canonical-tbl-strings.ts'
import {
  CHAT_LINE_TTL_MS,
  MESSAGE_LOG_MAX_ENTRIES,
  overheadSpeechByteLength113c,
  overheadSpeechTtlMs113c,
  formatChatPacket0x26,
  formatEventPacket0x5A,
} from '../../common/chat/chat-113c.ts'
import { resolveCjkVoiceSubtitle113c } from '../../common/chat/cjk-voice-subtitles-113c.ts'
import { BAKED_UI_MANIFEST } from '../../common/items/baked-ui-meta.ts'
import {
  computeItemRequirements113c,
  getItemBaseEquipMeta113c,
  getItemTypeEquipMeta113c,
  type EquipCandidateItem113c,
} from '../../common/items/equip-req-113c.ts'
import { isItemInactive113c, itemTypeIsA } from '../../common/items/item-types.ts'
import {
  imbueItemData113c,
  isEligibleForCharsiImbue113c,
  onlineItemDataToUiInventoryItem,
  type CharsiImbueOptions,
} from '../../common/items/item-bridge.ts'
import {
  D2COMMON_10160_PathUpdateDirection,
  D2COMMON_10212_PATH_SetMoveFlags,
  D2Common_10153,
  D2Common_10214,
  MONMODE_DEAD,
  MONMODE_DEATH,
  MONMODE_GETHIT,
  MONMODE_KNOCKBACK,
  MONMODE_NEUTRAL,
  MONMODE_RUN,
  MONMODE_WALK,
  PATHTYPE_KNOCKBACK_CLIENT,
  PATHTYPE_TOWARD,
  PATH_GetXPosition,
  PATH_GetYPosition,
  PATH_SetFootprintCollisionMask,
  PATH_SetMoveTestCollisionMask,
  UNITFLAG_DOUPDATE,
  type DynamicPath,
} from '../../common/path/index.ts'
import { MISSILE_CLASS_ID_TO_KEY } from '../../common/skills/missiles-data.ts'
import { getSkillClientRow113c } from '../../common/skills/skill-client-113c.ts'
import { isSkillAllowedInTown } from '../../common/skills/skills-meta.ts'
import {
  computeEffectiveFhr,
  computeOneShotDurationMs,
  resolveEquippedWeaponClass,
} from '../../common/units/char-anim-speed.ts'
import { isSubmergeCapableMonsterHcIdx113c } from '../../common/units/monai-113c.ts'
import { resolveHirelingName } from '../../common/units/hireling-table.ts'
import { monsterLight113c } from '../../common/units/light-sources-113c.ts'
import {
  MON_UMOD,
  hasMonsterUMod,
  resolveMonsterUModIds,
} from '../../common/units/monster-death-fx.ts'
import { MONSTER_HCIDX_SIZEX } from '../../common/units/monster-mapping.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { FIXED_UNIQUE_BOSS_HCIDX_SET, rollUniqueMonsterNameKeys } from '../../common/units/monsters-data.ts'
import { MONSTATS_113C_ROWS, SUPERUNIQUES_113C_ROWS } from '../../common/units/monstats-113c-data.ts'
import { isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import { actOfLevel } from '../../common/world/acts.ts'
import {
  CANONICAL_113C_OBJECTS,
  CANONICAL_113C_SHRINES,
  SHRINE_CODE_TO_OVERLAYS_113C,
  getNpcPlaceholderHcIdx,
} from '../../common/world/objects-meta.ts'
import { OBJECTS_TXT_113C, getObjectsTxtRecord113c } from '../../common/world/objects-txt-113c.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import { isSkillsTxtRow113c, skillHasWarp113c } from '../input/click-rules-113c.ts'
import { map0x0DCodeToPlrMode } from '../../netproto/index.ts'
import {
  PLAYER_SOUND_TABLE_0x6FBA7694,
  resolve0x2CPlaySound113c,
  resolveBlockSoundId113c,
  resolveHitClassSoundIds113c,
  rollMonsterFleeDelayTicks113c,
} from '../audio/d2gs-play-sound-113c.ts'
import {
  computeFootstepDebounceTicks113c,
  computeFootstepVolume113c,
  resolveFootstepSoundId113c,
  resolvePlayerFootstepSoundId113c,
  resolveSndUnitIdentity113c,
} from '../audio/footstep-113c.ts'
import { STATE_OVERLAYS, STATE_PGSV_OVERLAYS } from '../render/overlays-meta.ts'
import { computeEffectiveMercenaryStats } from '../ui-model/derived-stats.ts'
import {
  CLASS_ID_TO_CODE,
  preaggregateEquipmentSkillBonuses,
} from '../ui-model/hud-skill-bonuses.ts'
import { SKILLS_TXT_ROWS, type SkillsTxtRow } from '../ui-model/stat-engine/generated-states-skills.ts'
import { SEED_RollLimitedRandomNumber, SEED_RollRandomNumber } from '../../common/rng/d2-rng.ts'
import { resolveGroundItemFlippyKey } from '../ui/inventory.ts'
import type { ClientWorld } from './client-world.ts'
import { applyUnitSkillEvent113c } from './skill-prg-dispatch-113c.ts'
import {
  STATE_BONEARMOR,
  clearBoneArmorOverlays113c,
  removeOverlayVariantsByName0x6FB227F0,
  removeUnitOverlay113c,
  syncBoneArmorOverlays113c,
} from './bone-armor-overlays-113c.ts'
import {
  applyClientMonsterChangeClassOverlays113c,
  applyClientMonsterInitOverlays113c,
  clearClientMonsterDeadModeOverlays113c,
  initClientMonsterSpecialTrajectory0x6FB570C0,
} from './monster-overlays-113c.ts'
import { ClientUnit, makeUnitKey } from './client-unit.ts'
import {
  OBJECT_IS_ATTACKABLE_SET_113C,
  applyDoorSetMode0x6FAD5040,
  applyObjectUnitFlags0x6FAD5490,
  objectLitForMode,
  resetObjectAnim,
  setObjectLight,
} from './object-light.ts'
import { updateObjectModeSound113c } from './object-sound-113c.ts'
import {
  SHRINE_PLAYER_LEVEL_STAT,
  enirhsReverseName113c,
  resolveShrineOperateFx113c,
  resolveShrineOperateSoundId113c,
} from './shrine-operate-fx-113c.ts'
import { SKILLS_TXT_ROW_COUNT } from './quest-fx-data-113c.ts'
import { HORADRIC_ORIFICE_OBJECT_CLASS } from './quest-fx-horadric-113c.ts'
import {
  playStateCastOverlay113c,
  playStateRemOverlay113c,
  removeStateCastOverlay113c,
} from './state-cast-overlay-113c.ts'
import { releasePredictedState113c } from './state-ids-113c.ts'
import { stateOffSoundRequest113c, stateOnSoundRequest113c } from './state-on-sound-113c.ts'
import {
  STATE_HIDE_113C,
  STATE_NOTONDEAD_113C,
  STATE_TRANSFORM_113C,
  applyTransformRefresh0x6FB234D0,
  dispatchStateRemFunc0x6FB220B0,
  dispatchStateSetFunc0x6FB22530,
  isUnitInDeadMode113c,
  readStateListStatParam0,
  updateMonsterAllegiance0x6FB559E0,
} from './state-funcs-113c.ts'
import { isMonsterUndead113c, SANCTUARY_AURA_113C } from './world-missile-stepper.ts'
import { addLocalSystemMessageImpl } from './world-chat-social.ts'
import {
  QUEST_OBJECT_REJECT_WINDOW_MS,
  QUEST_QOL_HINT_COOLDOWN_MS,
  isTrackedQuestRejectObject113c,
  resolveServerQuestObjectRejectHint113c,
} from './quest-item-difficulty-qol.ts'
import { DEFAULT_SKILLS_113C } from '../../common/units/default-skills-113c.ts'
import type { CharacterClassCode } from '../../common/units/classes.ts'
import {
  clearUnitSkSrvDoFuncFlag0x40_113c,
  cltStSucceeds113c,
  forceStopLeap0x6FB77290,
  hasUnitSkSrvDoFuncFlag0x40_113c,
  refreshChannelCltSt15Or8_113c,
  runCltDo45Whirlwind0x6FB764B0,
  setUnitSkSrvDoFuncFlag0x40_113c,
  updateUnitDwFlags113c,
} from './world-skill-missiles.ts'
import { resolveExplicitTargetUnit0x6FB55F70 } from './skill-targeting-113c.ts'
import {
  ALL_PALADIN_AURA_STATES,
  BUTTON_ACTION_CLOSE_STASH,
  BUTTON_ACTION_OPEN_CUBE,
  BUTTON_ACTION_OPEN_STASH,
  DEAD_MERC_NAME_ID_NONE,
  MAX_D2_STAT_ID,
  MERC_HIRE_LIST_MAX_SLOTS_113C,
  PALADIN_AURA_SKILL_STATES,
  getPortalLevelBit113c,
  isMonsterOneShotMode,
  sortRosterMap0x6FB4DA70,
  type ChatLogEntry,
  type ClientWorldInternal,
  type PartyMemberState,
  type RosterPetState,
} from './world-skill-state-tables.ts'

/** `D2Unit.dwFlags` (`+0xC4`) bit 1 set by S2C 0x62 unitType 1 (D2Client.dll 0x6faf93a6). */
const UNITFLAG_SELECTABLE = 0x00000002
/** `D2Unit.dwFlags` (`+0xC4`) bit 9 set on hirelings (`0x6fafef6d: |= 0x202`) and skipped by S2C `0xAB` (`0x6fb5d0db`). */
const UNITFLAG_HIRELING_0x200 = 0x00000200
/**
 * v1.13c `Skills.txt` rows with `ItemCltCheckStart = 1` (`D2Common.dll 0x6fdb4ba6`: bit 34 = `0x22` ->
 * byte `+0x08` bit `0x04` = `gdwBitMasks[2]`, tested at `D2Client.dll 0x6fb790ea..0x6fb790fc`).
 * When set, `0x6fb79030` invokes `ClientStart` (`0x6fb51cf0`, temporarily clearing state 118 `corpse_noselect`
 * on a dead target) and aborts before `ItemCastSound`/`ItemCastOverlay`/`ClientDo` if it returns 0.
 */
const ITEM_CLT_CHECK_START_SKILLS_113C: ReadonlySet<number> = new Set([74, 83])
/** v1.13c `States.txt` / `states.bin` record count (`gnStates`, valid IDs `0..184`, checked at `0x6fb2377f`/`0x6fb220c5`). */
const STATES_TXT_ROW_COUNT_113C = 185
/**
 * v1.13c `States.txt` rows with `noclear = 1` (`D2Common.dll 0x6fdafd8d`: bit 36 = `0x24` ->
 * byte `+0x14` bit `0x10` = `gdwBitMasks[4]`, tested at `D2Client.dll 0x6fb237ec..0x6fb237f5`).
 * Re-setting an already-active state clears its existing StatList via `D2Common.#10343` unless `noclear = 1`.
 */
const STATE_NOCLEAR_113C: ReadonlySet<number> = new Set([14, 151])
/** Valid lowercase `Overlay.txt` names for `0x6fb79177..0x6fb79196` bounds check (`0 <= id < overlayCount`). */
const VALID_OVERLAY_NAMES_113C: ReadonlySet<string> = new Set(
  OVERLAY_TXT_ROWS.map((r) => r.name.trim().toLowerCase()).filter((n) => n !== ''),
)
/** `States.txt` #118 `corpse_noselect` (temporarily cleared on dead target by `0x6fb79111..0x6fb79153`). */
const STATE_CORPSE_NOSELECT = 0x76

/** `D2Client.dll 0x6fb55440` (`IsUnitDead`): `UNITFLAG_DEAD` (`0x10000`), monster mode 0/12, or player mode 0/17. */
function isUnitDead0x6FB55440(unit: ClientUnit): boolean {
  if (unit.dead || (unit.flags & 0x10000) !== 0) return true
  if (unit.unitType === 'monster') return unit.mode === 0 || unit.mode === 12
  if (unit.unitType === 'player') return unit.mode === 0 || unit.mode === 17
  return false
}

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
  const isSelf = caster.unitType === 'player' && (caster.id === world.selfId || world.selfId === 0)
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
/** `pItemData+0x18` bitmask flags not re-exported by `netproto/index.ts` (matching `D2Common.dll 0x6fd7c4c3`). */
const ITEM_FLAG_EQUIPPED = 0x00000001
const ITEM_FLAG_BROKEN = 0x00000100
/** S2C 0x7D flag that clears `ITEM_FLAG_BROKEN` (0x100) (D2Client.dll 0x6fb34ec0). */
const ITEM_FLAG_REPAIRED = 0x00000200
const ITEM_FLAG_NEWITEM = 0x00002000
/** `pItemData+0x18` flag cleared alongside `ITEM_FLAG_TARGETING` by S2C 0x3E when stat 0x46 > 0 (`0x6fb35a7b`). */
const ITEM_FLAG_NOEQUIP = 0x00004000
/** S2C 0x3F icon table that auto-opens the inventory panel (`D2Client.dll 0x6fba9e94 = 2`, `0x6fba9e98 = {0, 2}`). */
const CURSOR_AUTO_OPEN_INV_ICONS_113C = new Set<number>([0, 2])
const CHAR_CLASS_CODES_113C: readonly CharacterClassCode[] = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass']
const ITEM_FLAG_ISEAR = 0x00010000
const ITEM_FLAG_STARTERITEM = 0x00020000
/** `sgptDataTables+0xC6C` / `+0xC70` bit packing for stat 0xCC (`item_charged_skill`, D2Client.dll 0x6fb359ff..0x6fb35a15). */
const ITEM_CHARGED_SKILL_PARAM_SHIFT = 6
const ITEM_CHARGED_SKILL_PARAM_MASK = 0x3f
const RED_TEXT = 1
const ARTISAN_REFUSALS: Readonly<Record<number, string>> = { 154: "Charsi can't imbue that item.", 511: "Larzuk can't add sockets to that item.", 512: "Anya can't personalize that item." }

/** `D2Client.dll 0x6fb5f841..0x6fb5f8af`: all v1.13c `Skills.txt` rows (0..356) whose `srvdofunc` (`+0x2e`) hits a non-default jump-table slot in `0x6fb5f894`. */
const SKILL_FORCE_STOP_SRVDOFUNC_113C: Readonly<Record<number, number>> = {
  107: 0x43, // Charge -> 0x6fadb4c0
  132: 0x4d, // Leap -> 0x6fb77290
  143: 0x4e, // Leap Attack -> 0x6fb77290
  151: 0x4c, // Whirlwind -> 0x6fb76450
  352: 0x43, // SerpentCharge -> 0x6fadb4c0
}
const STATE_SKILL_MOVE_113C = 0x12
const STATE_UNINTERRUPTABLE_113C = 0x36
const WHIRLWIND_LOOP_SOUND_ID_113C = 0x9e3 // 2531 (D2Client.dll 0x6fb76472)
const WARP_FADE_DURATION_MS_113C = 0x1f4 // 500 ms (D2Client.dll 0x6fac0ea6)
const PLAYER_COLLISION_MASK_113C = 0x1c09 // D2Common.#11164 (0x6fb5f6c2 / 0x6fb76104)
const MONSTER_FOOTPRINT_MASK_113C = 0x100 // D2Common.#11056 (0x6fb5f6e1 / 0x6fb760bb)

/** `D2Client.dll 0x6fac9a2d..0x6fac9a96`: elemental hit overlay IDs attached by player cmd `0x13` when `(hitClass & 0xf0) && (hitClass & 0x0f)`. */
const PLAYER_NOFHR_HIT_OVERLAY_113C: Readonly<Record<number, number>> = {
  0x10: 0x36,
  0x20: 0x51,
  0x30: 0x24,
  0x40: 0x01,
  0x70: 0x93,
  0x80: 0x15,
  0x90: 0x71,
}

const ITEM_ACCEPT_WINDOWS_113C = new Set<string>(['orifice', 'imbue', 'add_sockets', 'personalize'])

/** Resolve a `.tbl` string by 1.13c NPC/object message stringId (`0x6fb2c8f0` / `0x6fb2d200` / `0x6fb2deef`). */
function resolveNpcMsgTexts113c(
  stringId: number,
  displayLang: 'ENG' | 'CHI',
): { readonly text: string; readonly textEn: string; readonly textZh: string } {
  if (stringId <= 0) return { text: '', textEn: '', textZh: '' }
  const tblKey = CANONICAL_NPC_MSG_ID_TO_TBL_KEY[stringId]
  const idKey = `string#${stringId}`
  const textEn = (tblKey ? resolveTblKey(tblKey, 'ENG') : undefined) ?? resolveTblKey(idKey, 'ENG') ?? ''
  const textZh = (tblKey ? resolveTblKey(tblKey, 'CHI') : undefined) ?? resolveTblKey(idKey, 'CHI') ?? textEn
  const text = displayLang === 'ENG' ? textEn : textZh
  return { text, textEn, textZh }
}

/** `D2Client.dll 0x6fb2d850`: enqueue a localized system chat line from a `.tbl` string index (`S2C 0x5D` `q=3/15`). */
function pushQuestTblChatMessage0x6FB2D850(
  world: ClientWorldInternal,
  stringId: number,
  color: number,
): void {
  const key = `string#${stringId}`
  const en = resolveTblKey(key, 'ENG') ?? ''
  const zh = resolveTblKey(key, 'CHI') ?? en
  const displayText = world.lang === 'ENG' ? en : zh
  if (!displayText) return
  const entry = addLocalSystemMessageImpl.call(world, displayText, color)
  const patched: ChatLogEntry = {
    ...entry,
    source: 'd2gs',
    formattedEn: en,
    formattedZh: zh,
  }
  const logIdx = world._chatLog.lastIndexOf(entry)
  if (logIdx >= 0) world._chatLog[logIdx] = patched
  const streamLen = world._activeChatStream.length
  if (streamLen > 0 && world._activeChatStream[streamLen - 1]?.id === entry.id) {
    world._activeChatStream[streamLen - 1] = { ...patched }
  }
}

/** `D2Common.#11104` (`0x6fd6a2d0`): returns true iff monster `classId` is one of the 5 hireling classes (0x10f, 0x152, 0x167, 0x230, 0x231). */
function isHirelingMonsterClassId113c(classId: number): boolean {
  return classId === 0x10f || classId === 0x152 || classId === 0x167 || classId === 0x230 || classId === 0x231
}

/**
 * `D2Client.dll 0x6fada1b0` (`MoveUnitToPoint` drift check) for players, monsters (fallback), and other units (types 0..5).
 * - Early exits on `x == 0 || y == 0`, dead flag, monster modes `0`/`12`, or player modes `0`/`17`.
 * - Records `unit.lastServerX/Y` (`unit+0x8c/+0x8e`).
 * - Threshold: `flag == 1 -> 10`, `flag == 2 -> 0`, `flag == 0`: local player `(mode==1 ? 3 : mode==3 ? 7 : 5) + ((rtt+50)>>>7)`,
 *   monster `(3..5 ? 5 : 6..11 ? 7 : 15)`, remote player / other `15`.
 * - Non-self units exceeding threshold snap to `(x, y)`; local player records `_lastSelfDriftCheck` without teleporting
 *   (in `0x6fada3ea..0x6fada40d`, local player sends C2S `0x5F` at L2 instead of snapping).
 */
function applyUnitDriftCheck0x6FADA1B0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  x: number,
  y: number,
  flag: 0 | 1 | 2,
  targetX = 0,
  targetY = 0,
): { readonly checked: boolean; readonly drifted: boolean; readonly threshold: number } {
  const sx = x & 0xffff
  const sy = y & 0xffff
  if (sx === 0 || sy === 0) return { checked: false, drifted: false, threshold: 0 }
  if (unit.dead || (unit.flags & 0x10000) !== 0) return { checked: false, drifted: false, threshold: 0 }
  if (unit.unitType === 'monster' && (unit.mode === 0 || unit.mode === 12)) {
    return { checked: false, drifted: false, threshold: 0 }
  }
  if (unit.unitType === 'player' && (unit.mode === 0 || unit.mode === 17)) {
    return { checked: false, drifted: false, threshold: 0 }
  }
  unit.lastServerX = sx
  unit.lastServerY = sy

  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  let threshold: number
  if (flag === 1) {
    threshold = 10
  } else if (flag === 2) {
    threshold = 0
  } else if (isSelf) {
    const modeBase = unit.mode === 1 ? 3 : unit.mode === 3 ? 7 : 5
    const rttMs = Math.max(0, Math.trunc(world.lastRttMs ?? 0))
    threshold = modeBase + ((rttMs + 50) >>> 7)
  } else if (unit.unitType === 'monster') {
    threshold =
      unit.mode >= 3 && unit.mode <= 5 ? 5 : unit.mode >= 6 && unit.mode <= 11 ? 7 : 15
  } else {
    threshold = 15
  }

  const curX = Math.trunc(unit.x)
  const curY = Math.trunc(unit.y)
  if (curX === 0 && curY === 0) {
    if (isSelf) {
      // D2Client.dll 0x6FADA3EA..0x6FADA40D: local player NEVER snaps on (0,0) in 0x6FADA1B0;
      // record drifted=true so L2 sends C2S 0x5F.
      world._lastSelfDriftCheck = {
        serverX: sx,
        serverY: sy,
        clientX: 0,
        clientY: 0,
        targetX: targetX & 0xffff,
        targetY: targetY & 0xffff,
        threshold,
        flag,
        drifted: true,
      }
      return { checked: true, drifted: true, threshold }
    }
    unit.x = sx
    unit.y = sy
    if (!unit.moving) {
      unit.targetX = sx
      unit.targetY = sy
    }
    return { checked: true, drifted: true, threshold }
  }

  const tx = targetX & 0xffff
  const ty = targetY & 0xffff
  let drifted = Math.abs(sx - curX) > threshold || Math.abs(sy - curY) > threshold
  // D2Client.dll 0x6FADA1B0 -> 0x6FB1E860: when flag === 0, if BOTH current and server positions
  // are offscreen relative to the local player (> 50 sub-tiles), always snap non-self units.
  if (!drifted && flag === 0 && !isSelf && (world._self.x !== 0 || world._self.y !== 0)) {
    const selfX = Math.trunc(world._self.x)
    const selfY = Math.trunc(world._self.y)
    const curOffscreen = Math.abs(curX - selfX) > 50 || Math.abs(curY - selfY) > 50
    const srvOffscreen = Math.abs(sx - selfX) > 50 || Math.abs(sy - selfY) > 50
    if (curOffscreen && srvOffscreen) {
      drifted = true
    }
  }
  if (drifted && flag === 0 && tx > 0) {
    const dxS = curX - sx
    const dyS = curY - sy
    const distServerSq = dxS * dxS + dyS * dyS
    if (distServerSq < 0x64) {
      const dxT = curX - tx
      const dyT = curY - ty
      if (dxT * dxT + dyT * dyT < distServerSq) {
        drifted = false
      }
    }
  }
  if (isSelf) {
    world._lastSelfDriftCheck = {
      serverX: sx,
      serverY: sy,
      clientX: curX,
      clientY: curY,
      targetX: tx,
      targetY: ty,
      threshold,
      flag,
      drifted,
    }
  } else if (drifted) {
    unit.x = sx
    unit.y = sy
    if (!unit.moving) {
      unit.targetX = sx
      unit.targetY = sy
    }
  }
  return { checked: true, drifted, threshold }
}

/**
 * `D2Client.dll 0x6fafe14d..0x6fafe19a` (monster cmd `0x13` from `0x0C`/`0x0D`/`0x0F`):
 * passes bit 7 of `rawLife` to `0x6facfca0` (`monsterData17` bit 0), and writes
 * `STAT_HITPOINTS (6) = (low7 > 1 ? low7 + 1 : low7) << 8` ONLY when `low7 !== 0` (never kills on 0).
 */
function applyMonsterNoFhrHit0x6FAFE14D(
  world: ClientWorldInternal,
  unit: ClientUnit,
  npcUnit: NonNullable<ReturnType<ClientWorldInternal['npcMotion']['getUnit']>>,
  hitClassByte: number,
  rawLifeByte: number,
): void {
  const rawLife = rawLifeByte & 0xff
  // D2Client.dll 0x6fafe14d..0x6fafe1a0: s[0] = hitClass ([ebx]), s[1] = rawLife ([ebx+0x4]).
  world.npcMotion.executeCmd0x6FAFDC70(npcUnit, 0x13, [hitClassByte & 0xff, rawLife, 0, 0, 0, 0, 0])
  world.syncClientUnitFromNpcMotion(npcUnit)
  const low7 = rawLife & 0x7f
  if (low7 > 0) {
    const scaled = low7 > 1 ? low7 + 1 : low7
    unit.stats.set(6 /* STAT_HITPOINTS */, scaled << 8, 0)
  }
}

/**
 * Resolve monster life (`0..128`, or `undefined` when the command does not write `STAT_HITPOINTS`)
 * from a full 7-dword `0x6FAFDC70` argument block:
 * - `0x6D` NPCStop (`0x6fb5f32e`): implicit `cmd=0x07` from unmasked `s[2]`
 * - `0x06` GH / `0x07` NU / `0x08` DT / `0x09` DD: from `s[2]`
 * - `0x13` non-FHR hit (`0x6fafe16c`): from `s[1]` low 7 bits (`> 1 ? v + 1 : v`, `0 -> undefined`)
 * - `0x14` KB (`0x6fafe1e6`): from unmasked `s[5]` (`1..128`, `0 -> undefined`)
 */
function resolveMonsterNpcLifeFromArgs113c(
  opcode: number | undefined,
  cmd: number,
  s: readonly (number | null)[],
): number | undefined {
  if (opcode === 0x6d) {
    return typeof s[2] === 'number' ? resolveMonsterCmdLifePct(0x07, s[2]) : undefined
  }
  if (cmd === 0x06 || cmd === 0x07 || cmd === 0x08 || cmd === 0x09) {
    return typeof s[2] === 'number' ? resolveMonsterCmdLifePct(cmd, s[2]) : undefined
  }
  if (cmd === 0x13) {
    return typeof s[1] === 'number' ? resolveMonsterCmdLifePct(0x06, s[1]) : undefined
  }
  if (cmd === 0x14) {
    const raw = typeof s[5] === 'number' ? s[5] & 0xff : 0
    return raw > 0 ? Math.min(128, raw) : undefined
  }
  return undefined
}

/**
 * Mirror an explicit `0x6FAFDC70` monster life update into `unit.stats` stat 6 (`life << 8`,
 * `D2Common.#10887`) for non-roster-merc monsters and into `_merc`/`_pets` roster entries
 * (keeping `syncMercStat6FromLifePct` authoritative for the player's own roster merc).
 */
function syncMonsterLifeStat6AndRoster113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  lifePct: number | undefined,
  isDead: boolean,
  opts?: {
    readonly reviveRosterFlags?: boolean
    readonly skipMercStat6?: boolean
    readonly skipRosterLife?: boolean
    readonly skipStat6?: boolean
  },
): void {
  const isOwnRosterMerc = world.isOwnRosterMercUnitId(unit.id)
  if (isDead || lifePct === 0) {
    if (!opts?.skipStat6 && !isOwnRosterMerc) {
      unit.stats.set(6 /* STAT_HITPOINTS */, 0, 0)
    }
    if (world._merc && unit.id === world._merc.mercId) {
      world._merc.isDead = true
      world._merc.lifePct = 0
      world._merc.lifePctScale = 128
      syncMercStat6FromLifePct(world, unit, 0, 128)
    }
    const pet = world._pets.get(unit.id)
    if (pet) {
      pet.isDead = true
      pet.lifePct = 0
      pet.lifePctScale = 128
    }
    return
  }
  if (lifePct !== undefined && lifePct > 0) {
    if (!opts?.skipStat6 && !isOwnRosterMerc) {
      unit.stats.set(6 /* STAT_HITPOINTS */, lifePct << 8, 0)
    }
    if (!opts?.skipRosterLife) {
      if (world._merc && unit.id === world._merc.mercId) {
        world._merc.lifePct = lifePct
        world._merc.lifePctScale = 128
        if (opts?.reviveRosterFlags && world._deadMercNameId === DEAD_MERC_NAME_ID_NONE) {
          world._merc.isDead = false
        }
        if (!opts?.skipMercStat6) {
          syncMercStat6FromLifePct(world, unit, lifePct, 128)
        }
      }
      const pet = world._pets.get(unit.id)
      if (pet) {
        pet.lifePct = lifePct
        pet.lifePctScale = 128
        if (opts?.reviveRosterFlags) {
          pet.isDead = false
        }
      }
    }
  }
}

/** `D2Client.dll 0x6fada590`: attach elemental hit-class overlay on player/monster DT/GH/KB or no-FHR hit. */
function applyElementalHitClassOverlay0x6FADA590(
  world: ClientWorldInternal,
  unit: ClientUnit,
  hitClass: number,
): void {
  const elem = hitClass & 0xf0
  if (elem === 0) return
  const overlayId = PLAYER_NOFHR_HIT_OVERLAY_113C[elem]
  if (overlayId !== undefined) {
    world.attachServerOverlay(unit, overlayId)
  }
}

/** `D2Client.dll 0x6fac9a0d..0x6fac9a96`: record hitClass and attach elemental overlay for player cmd `0x13`. */
function applyPlayerNoFhrHit0x6FAC9A0D(
  world: ClientWorldInternal,
  unit: ClientUnit,
  hitClass: number,
): void {
  unit.hitClass = hitClass
  if (unit.unitType !== 'player') return
  if ((hitClass & 0x0f) !== 0) {
    applyElementalHitClassOverlay0x6FADA590(world, unit, hitClass)
  }
}

/**
 * `D2Client.dll 0x6FAC9B39..0x6FAC9B5A`: player can enter `PLRMODE_BLOCK (9)` only if holding an equipped
 * shield (`INVENTORY_GetEquippedShield != NULL`) OR dual Assassin claws (`weaponClassCode == 13`, HT2).
 */
function playerCanBlock0x6FAC9B39(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const isSelf = world.selfId === 0 || unit.id === world.selfId
  const eqItems = isSelf
    ? world._containers.equipment.values()
    : (world._containers.remoteEquipmentByPlayerId.get(unit.id)?.values() ?? [])
  let hand4Type: string | undefined
  let hand5Type: string | undefined
  for (const item of eqItems) {
    const slot = getEquipSlot113c(item)
    if (slot !== 4 && slot !== 5) continue
    if (isItemInactive113c(item) || unit.deactivatedItemIds.has(item.id)) continue
    const meta = getItemBaseEquipMeta113c(item.code)
    const typeCode = meta?.type
    if (!typeCode) continue
    if (itemTypeIsA(typeCode, 'shld') || itemTypeIsA(typeCode, 'shie')) {
      return true
    }
    if (slot === 4) hand4Type = typeCode
    if (slot === 5) hand5Type = typeCode
  }
  if (hand4Type && hand5Type && itemTypeIsA(hand4Type, 'h2h') && itemTypeIsA(hand5Type, 'h2h')) {
    return true
  }
  return false
}

/**
 * `D2Client.dll 0x6FAFD160` (`InitMonsterUnit` / `0x6FAFD610` `ChangeClass`):
 * Seeds the 6 difficulty resistances (`stats 36, 37, 39, 41, 43, 45`), the monster's 8 `MonStats.txt`
 * skills (with difficulty bonus levels: NM +3, Hell +7 per 0x6FAFD450), and fixed initial facing overrides
 * (`0x6FAFD532..0x6FAFD59C`: `baseId 96 -> 7`, `classId 351 -> 24`, `353 -> 40`, `352/357/344 -> 0`).
 */
function seedMonsterInitStatsAndSkills0x6FAFD160(
  world: ClientWorldInternal,
  unit: ClientUnit,
  applyFacingOverrides: boolean,
): void {
  const monRow = MONSTATS_113C_ROWS[unit.classId]
  if (!monRow) return
  const diffIdx = Math.max(0, Math.min(2, world.difficulty | 0)) as 0 | 1 | 2
  unit.stats.set(36, monRow.resDm[diffIdx] ?? 0, 0)
  unit.stats.set(37, monRow.resMa[diffIdx] ?? 0, 0)
  unit.stats.set(39, monRow.resFi[diffIdx] ?? 0, 0)
  unit.stats.set(41, monRow.resLi[diffIdx] ?? 0, 0)
  unit.stats.set(43, monRow.resCo[diffIdx] ?? 0, 0)
  unit.stats.set(45, monRow.resPo[diffIdx] ?? 0, 0)
  if (!unit.monsterSkills) {
    unit.monsterSkills = new Map()
  } else {
    unit.monsterSkills.clear()
  }
  const diffSkillBonus = diffIdx === 2 ? 7 : diffIdx === 1 ? 3 : 0
  for (const sk of monRow.skills) {
    if (sk.skillId > 0) {
      unit.monsterSkills.set(sk.skillId, {
        level: Math.max(1, sk.level + diffSkillBonus),
        mode: sk.mode === 'S1' ? 8 : sk.mode === 'S2' ? 9 : sk.mode === 'S3' ? 10 : sk.mode === 'S4' ? 11 : sk.mode === 'SC' ? 7 : 4,
      })
    }
  }
  if (applyFacingOverrides) {
    if (unit.classId === 351) {
      unit.setDirection(24)
    } else if (unit.classId === 353) {
      unit.setDirection(40)
    } else if (unit.classId === 352 || unit.classId === 357 || unit.classId === 344) {
      unit.setDirection(0)
    } else if (
      unit.classId === 96 ||
      monRow.baseId === 'mummy1' ||
      unit.classId === 301 ||
      monRow.baseId === 'vilechild1'
    ) {
      unit.setDirection(7)
    }
  }
}

/**
 * `D2Client.dll 0x6FB5F687..0x6FB5F6EB`: refresh `pUnit->nAct` (`+0x18`) and player `0x1c09` / live monster `0x100` collision masks.
 */
function refreshUnitActAndCollisionOnReassign113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  fallbackAreaId: number,
): void {
  const areaId = world.resolveAreaFromRevealedRooms(unit.x, unit.y) || fallbackAreaId
  unit.act = areaId > 0 ? actOfLevel(areaId) - 1 : world.act
  if (unit.unitType === 'player') {
    unit.collisionMask = PLAYER_COLLISION_MASK_113C
    const pathUnit = world._playerPathUnits?.get(unit.id)
    if (pathUnit?.pDynamicPath) {
      D2Common_10214(pathUnit)
      PATH_SetMoveTestCollisionMask(pathUnit.pDynamicPath, PLAYER_COLLISION_MASK_113C)
    }
  } else if (unit.unitType === 'monster' && unit.mode !== 0 && unit.mode !== 12) {
    unit.footprintCollisionMask = MONSTER_FOOTPRINT_MASK_113C
    const npcUnit = world.npcMotion.getUnit(unit.id)
    if (npcUnit?.pDynamicPath) {
      PATH_SetFootprintCollisionMask(npcUnit.pDynamicPath, MONSTER_FOOTPRINT_MASK_113C)
    }
  }
}

/** `D2Client.dll 0x6fb76472..0x6fb764a1`: stop looping Whirlwind sound `0x9e3` (2531) bound to `unit`. */
function emitWhirlwindLoopStop113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  isSelf: boolean,
): void {
  world.pushSoundRequest({
    kind: 'unit-sound-stop',
    soundId: WHIRLWIND_LOOP_SOUND_ID_113C,
    skillId: 151,
    unitId: unit.id,
    unit: {
      unitType: unit.unitType,
      id: unit.id,
      x: unit.x,
      y: unit.y,
      ...(isSelf ? { isLocalPlayer: true } : {}),
    },
    x: unit.x,
    y: unit.y,
    local: isSelf,
  })
}

function findWorldItemById(
  containers: ClientInventoryManager,
  itemId: number,
  world?: ClientWorldInternal,
): ItemData | undefined {
  const direct =
    containers.allById.get(itemId) ??
    containers.inventory.get(itemId) ??
    containers.equipment.get(itemId) ??
    containers.belt.get(itemId) ??
    containers.cube.get(itemId) ??
    containers.stash.get(itemId) ??
    (containers.cursor?.id === itemId ? containers.cursor : undefined) ??
    (Map.prototype.get.call(containers.merc, itemId) as ItemData | undefined) ??
    containers.ground.get(itemId) ??
    containers.shop.get(itemId) ??
    containers.tradeSelf.get(itemId) ??
    containers.tradePartner.get(itemId)
  if (direct) return direct
  for (const playerSlots of containers.remoteEquipmentByPlayerId.values()) {
    for (const eq of playerSlots.values()) {
      if (eq.id === itemId) return eq
    }
  }
  if (containers.remoteEquipmentByMercId) {
    for (const mercSlots of containers.remoteEquipmentByMercId.values()) {
      for (const eq of mercSlots.values()) {
        if (eq.id === itemId) return eq
      }
    }
  }
  for (const children of containers.sockets.values()) {
    const found = children.find((c) => c.id === itemId)
    if (found) return found
  }
  return world?.getUnit('item', itemId)?.itemData
}

/**
 * `D2Client.dll 0x6fb31aa0`: inspects unit for temporary state/StatList `0x36` (54, uninterruptable,
 * `D2Common.#10871`); when present, clears and frees it (`#10945`/`#11111`/`#11108`), mirrors to `_self`
 * for the local player, and calls `D2Common.#10819` (`0x6fd83110`: refreshes anim/velocity for unit
 * types `0..3`, skipping `item` = 4 and `tile` = 5).
 */
function clearUnitTempState0x36_0x6FB31AA0(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  const hadState36 =
    unit.states.has(0x36) ||
    unit.stats.getStateStats(0x36) !== undefined ||
    (isSelf && (world._self.states.has(0x36) || world._self.stats.getStateStats(0x36) !== undefined))
  if (!hadState36) return false
  unit.states.remove(0x36)
  unit.stats.removeStateStats(0x36)
  if (isSelf) {
    world._self.states.delete(0x36)
    world._self.stats.removeStateStats(0x36)
  }
  // D2Common.#10819 (0x6fd83120..0x6fd83132): skips dwType >= 5 (tile) and dwType == 4 (item).
  if (unit.unitType === 'player') {
    const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
    unit.animStepSpeed256 = speedInfo.stepSpeed256
    unit.animEffRate = speedInfo.effRate
    if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
      world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
    }
    unit.animRefreshSeq++
  } else if (unit.unitType === 'monster') {
    syncMonsterNpcMotionState113c(world, unit)
    unit.animRefreshSeq++
  } else if (unit.unitType === 'object' || unit.unitType === 'missile') {
    unit.animRefreshSeq++
  }
  return true
}

/** `D2Client.dll 0x6fb31aa0`: clears temporary state/statlist `0x36` on an item unit (ground or container) if present. */
function clearItemTempState0x36(world: ClientWorldInternal, itemId: number): void {
  const unit = world.getUnit('item', itemId)
  if (unit) {
    clearUnitTempState0x36_0x6FB31AA0(world, unit)
  }
  const containerItem = world._containers.allById.get(itemId) as
    | (ItemData & { tempState36?: boolean; states?: Set<number> })
    | undefined
  if (containerItem) {
    if (containerItem.tempState36) {
      containerItem.tempState36 = false
    }
    if (containerItem.states instanceof Set) {
      containerItem.states.delete(0x36)
    }
  }
}

/** `D2Common.#10977` (`0x6fd73900`): sets or clears `flag` on `pItemData+0x18` (`rawFlags` / numeric `flags`). */
function setItemFlagBit0x6FD73900(item: ItemData, flag: number, enabled: boolean): boolean {
  const apply = (word: number): number => (enabled ? word | flag : word & ~flag) >>> 0
  const baseRaw =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  const nextRaw = apply(baseRaw)
  ;(item as MutableItemData).rawFlags = nextRaw
  if (typeof item.flags === 'number') {
    ;(item as MutableItemData).flags = apply(item.flags) as any
  }
  return nextRaw !== baseRaw
}

interface ItemOwnerScope {
  readonly unitType: UnitType
  readonly id: number
}

function itemMatchesOwnerScope(item: ItemData, scope: ItemOwnerScope): boolean {
  if (item.ownerId === undefined || item.ownerId === 0) return false
  if ((item.ownerId >>> 0) !== (scope.id >>> 0)) return false
  if (scope.unitType === 'player') {
    return item.ownerType === undefined || item.ownerType === 0 || item.ownerType === 'player'
  }
  if (scope.unitType === 'monster') {
    return item.ownerType === 1 || item.ownerType === 'monster'
  }
  return item.ownerType === scope.unitType
}

/** Finds an item exclusively within the specified owner unit's container(s) so colliding IDs stay isolated. */
function findWorldItemInOwnerContainer(
  world: ClientWorldInternal,
  itemId: number,
  owner: ClientUnit,
): ItemData | undefined {
  const c = world._containers
  if (owner.unitType === 'player') {
    const isSelf = world.selfId !== 0 && owner.id === world.selfId
    if (!isSelf) {
      const remoteSlots = c.remoteEquipmentByPlayerId.get(owner.id)
      if (remoteSlots) {
        for (const eq of remoteSlots.values()) {
          if (eq.id === itemId) return eq
        }
      }
      return undefined
    }
    const localDirect =
      c.equipment.get(itemId) ??
      c.inventory.get(itemId) ??
      c.belt.get(itemId) ??
      c.stash.get(itemId) ??
      c.cube.get(itemId) ??
      c.tradeSelf.get(itemId) ??
      (c.cursor?.id === itemId ? c.cursor : undefined)
    if (localDirect) return localDirect
    for (const children of c.sockets.values()) {
      for (const child of children) {
        if (child.id === itemId) return child
      }
    }
    return undefined
  }
  if (owner.unitType === 'monster') {
    const ownMercId = resolveOwnMercId113c(world)
    if (ownMercId !== 0 && owner.id === ownMercId) {
      const directMerc = Map.prototype.get.call(c.merc, itemId) as ItemData | undefined
      if (directMerc && directMerc.id === itemId) return directMerc
      for (const eq of c.mercBySlot.values()) {
        if (eq.id === itemId) return eq
      }
    }
    const remoteMercSlots = c.remoteEquipmentByMercId?.get(owner.id)
    if (remoteMercSlots) {
      for (const eq of remoteMercSlots.values()) {
        if (eq.id === itemId) return eq
      }
    }
    return undefined
  }
  return undefined
}

/**
 * Collects the primary item and any distinct mirror copies across containers and the item unit table.
 * When `ownerScope` is supplied (e.g. `0x7D SetItemState` / `0x6FB32FE0`), restricts updates strictly
 * to that owner's containers so colliding remote item IDs can never mutate local player equipment flags.
 */
function collectItemCopiesEverywhere(
  world: ClientWorldInternal,
  item: ItemData,
  ownerScope?: ItemOwnerScope,
): Set<ItemData> {
  const id = item.id
  const targets = new Set<ItemData>([item])
  const c = world._containers
  const checkMap = (map: ReadonlyMap<number, ItemData> | undefined): void => {
    if (!map) return
    const direct = Map.prototype.get.call(map, id) as ItemData | undefined
    if (direct && direct.id === id) targets.add(direct)
  }
  const checkSlotMap = (map: ReadonlyMap<number, ItemData> | undefined): void => {
    if (!map) return
    for (const entry of Map.prototype.values.call(map) as Iterable<ItemData>) {
      if (entry && entry.id === id) targets.add(entry)
    }
  }
  const unitCopy = world.getUnit('item', id)?.itemData
  if (ownerScope) {
    const isSelf = ownerScope.unitType === 'player' && world.selfId !== 0 && ownerScope.id === world.selfId
    const ownMercId = resolveOwnMercId113c(world)
    const isOwnMerc = ownerScope.unitType === 'monster' && ownMercId !== 0 && ownerScope.id === ownMercId
    if (isSelf) {
      checkMap(c.equipment)
      checkSlotMap(c.equipmentBySlot)
      checkMap(c.inventory)
      checkMap(c.stash)
      checkMap(c.cube)
      checkMap(c.belt)
      checkSlotMap(c.beltBySlot)
      checkMap(c.tradeSelf)
      if (c.cursor && c.cursor.id === id) targets.add(c.cursor)
      for (const children of c.sockets.values()) {
        for (const child of children) {
          if (child.id === id) targets.add(child)
        }
      }
      checkMap(c.allById)
      if (unitCopy && (!unitCopy.ownerId || itemMatchesOwnerScope(unitCopy, ownerScope))) {
        targets.add(unitCopy)
      }
      return targets
    }
    if (ownerScope.unitType === 'player') {
      checkSlotMap(c.remoteEquipmentByPlayerId.get(ownerScope.id))
      const allCopy = c.allById.get(id)
      if (allCopy && !c.isHeldInLocalPlayerContainer(id) && itemMatchesOwnerScope(allCopy, ownerScope)) {
        targets.add(allCopy)
      }
      if (unitCopy && itemMatchesOwnerScope(unitCopy, ownerScope)) {
        targets.add(unitCopy)
      }
      return targets
    }
    if (isOwnMerc) {
      checkMap(c.merc)
      checkSlotMap(c.mercBySlot)
      if (!c.isHeldInPlayerNonMercContainer(id)) {
        checkMap(c.allById)
      }
      if (unitCopy && itemMatchesOwnerScope(unitCopy, ownerScope)) {
        targets.add(unitCopy)
      }
      return targets
    }
    if (ownerScope.unitType === 'monster') {
      checkSlotMap(c.remoteEquipmentByMercId?.get(ownerScope.id))
      const allCopy = c.allById.get(id)
      if (allCopy && !c.isHeldInLocalPlayerContainer(id) && itemMatchesOwnerScope(allCopy, ownerScope)) {
        targets.add(allCopy)
      }
      if (unitCopy && itemMatchesOwnerScope(unitCopy, ownerScope)) {
        targets.add(unitCopy)
      }
      return targets
    }
  }
  checkMap(c.allById)
  checkMap(c.equipment)
  checkSlotMap(c.equipmentBySlot)
  checkMap(c.merc)
  checkSlotMap(c.mercBySlot)
  checkMap(c.inventory)
  checkMap(c.stash)
  checkMap(c.cube)
  checkMap(c.belt)
  checkSlotMap(c.beltBySlot)
  checkMap(c.ground)
  checkMap(c.tradeSelf)
  checkMap(c.tradePartner)
  checkMap(c.shop)
  if (c.cursor && c.cursor.id === id) targets.add(c.cursor)
  for (const children of c.sockets.values()) {
    for (const child of children) {
      if (child.id === id) targets.add(child)
    }
  }
  for (const playerSlots of c.remoteEquipmentByPlayerId.values()) {
    for (const eq of playerSlots.values()) {
      if (eq.id === id) targets.add(eq)
    }
  }
  if (c.remoteEquipmentByMercId) {
    for (const mercSlots of c.remoteEquipmentByMercId.values()) {
      for (const eq of mercSlots.values()) {
        if (eq.id === id) targets.add(eq)
      }
    }
  }
  if (unitCopy) targets.add(unitCopy)
  return targets
}

/** Synchronizes a `pItemData+0x18` bit flag across the primary item and matching container/unit copies. */
function syncItemFlagEverywhere(
  world: ClientWorldInternal,
  item: ItemData,
  flag: number,
  enabled: boolean,
  ownerScope?: ItemOwnerScope,
): boolean {
  let changed = false
  for (const t of collectItemCopiesEverywhere(world, item, ownerScope)) {
    if (setItemFlagBit0x6FD73900(t, flag, enabled)) changed = true
  }
  return changed
}

/** Synchronizes `ITEM_FLAG_BROKEN` (0x100) and `broken` boolean across matching container/unit copies. */
function syncItemBrokenFlagEverywhere(
  world: ClientWorldInternal,
  item: ItemData,
  broken: boolean,
  ownerScope?: ItemOwnerScope,
): void {
  for (const t of collectItemCopiesEverywhere(world, item, ownerScope)) {
    setItemFlagBit0x6FD73900(t, ITEM_FLAG_BROKEN, broken)
    ;(t as MutableItemData).broken = broken
  }
}

/** Removes a freed, unequipped, or re-synced active item ID from detached-StatList tracking sets. */
function pruneDeactivatedItemId(
  world: ClientWorldInternal,
  itemId: number,
  ownerType?: UnitType | number | undefined,
  ownerId?: number | undefined,
): void {
  const hasExplicitOwner = ownerId !== undefined && ownerId !== 0
  if (hasExplicitOwner) {
    const validType =
      typeof ownerType === 'string' ||
      (typeof ownerType === 'number' && Number.isInteger(ownerType) && ownerType >= 0 && ownerType <= 5)
    if (validType) {
      world.getUnit(ownerType as UnitType, ownerId >>> 0)?.deactivatedItemIds.delete(itemId)
    }
    const isExplicitRemotePlayer =
      (ownerType === 0 || ownerType === 'player') && (world.selfId === 0 || ownerId !== world.selfId)
    const ownMercId = resolveOwnMercId113c(world)
    const isExplicitRemoteMerc =
      (ownerType === 1 || ownerType === 'monster') && (ownMercId === 0 || ownerId !== ownMercId)
    if (isExplicitRemotePlayer || isExplicitRemoteMerc) {
      return
    }
  }
  if (world.selfId !== 0) {
    world.getUnit('player', world.selfId)?.deactivatedItemIds.delete(itemId)
  }
  const ownMercId = resolveOwnMercId113c(world)
  if (ownMercId !== 0) {
    world.getUnit('monster', ownMercId)?.deactivatedItemIds.delete(itemId)
  }
}

function getEquipSlot113c(item: ItemData): number {
  return item.bodyLoc ?? item.equippedSlot ?? (item as { readonly equipSlot?: number }).equipSlot ?? 0
}

function isBrokenItem113c(item: ItemData): boolean {
  const raw =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  return item.broken === true || (raw & ITEM_FLAG_BROKEN) !== 0
}

function hasNoEquipFlag113c(item: ItemData): boolean {
  const raw =
    typeof item.rawFlags === 'number'
      ? item.rawFlags
      : typeof item.flags === 'number'
        ? item.flags
        : 0
  return (raw & ITEM_FLAG_NOEQUIP) !== 0
}

/**
 * `D2Client.dll 0x6fb31c49..0x6fb31c89` & `0x6fb331f1..0x6fb3322d` (`D2Common.#11144` / `#10744`):
 * quiver items (`bowq`/`xboq` and descendants) require a matching missile weapon (`bow`/`xbow`) in
 * the opposite hand slot (checks slot 4 first; if that is the item itself, checks slot 5).
 */
function isQuiverCompatible0x6FB31C30(eq: ItemData, equipped: readonly ItemData[]): boolean {
  if (!eq.code) return true
  const base = getItemBaseEquipMeta113c(eq.code)
  if (!base || !base.type) return true
  const typeMeta = getItemTypeEquipMeta113c(base.type)
  const requiredWeaponType =
    typeMeta?.quiver ||
    (itemTypeIsA(base.type, 'bowq') ? 'bow' : itemTypeIsA(base.type, 'xboq') ? 'xbow' : '')
  if (!requiredWeaponType) return true
  const slot4 = equipped.find((it) => getEquipSlot113c(it) === 4)
  const other = slot4 && slot4.id === eq.id ? equipped.find((it) => getEquipSlot113c(it) === 5) : slot4
  if (!other || !other.code) return false
  const otherBase = getItemBaseEquipMeta113c(other.code)
  if (!otherBase) return false
  return (
    itemTypeIsA(otherBase.type, requiredWeaponType) ||
    (otherBase.type2 !== '' && itemTypeIsA(otherBase.type2, requiredWeaponType))
  )
}

const CHARM_ITEM_CODES_113C = new Set(['cm1', 'cm2', 'cm3'])

function toEquipCandidate113c(
  item: ItemData,
  sockets: ReadonlyMap<number, readonly ItemData[]>,
): EquipCandidateItem113c {
  const children = sockets.get(item.id)
  const extra = item as { readonly level?: number | undefined; readonly reqLevel?: number | undefined }
  return {
    id: item.id,
    code: item.code,
    bodyLoc: item.bodyLoc ?? item.equippedSlot,
    quality: item.quality,
    level: extra.level ?? item.ilvl,
    ilvl: item.ilvl,
    identified: item.identified,
    ethereal: item.ethereal,
    broken: item.broken,
    reqLevel: extra.reqLevel,
    stats: item.stats,
    runewordStats: item.runewordStats,
    ...(children && children.length > 0
      ? { socketedItems: children.map((c) => toEquipCandidate113c(c, sockets)) }
      : {}),
    rawItemData: item,
  }
}

function sumActiveItemAttrBonus(
  item: ItemData,
  sockets: ReadonlyMap<number, readonly ItemData[]>,
  statId: 0 | 2,
  level: number,
  deactivated: ReadonlySet<number>,
): number {
  if (item.identified === false || isItemInactive113c(item)) return 0
  if (deactivated.has(item.id)) return 0
  const perLevelStat = statId === 0 ? 220 : 221
  let sum = 0
  const addList = (list: readonly { readonly statId: number; readonly value: number }[] | undefined): void => {
    if (!list) return
    for (const s of list) {
      if (s.statId === statId) sum += s.value
      else if (s.statId === perLevelStat && level > 0) sum += Math.floor((s.value * level) / 8)
    }
  }
  addList(item.stats)
  addList(item.runewordStats)
  const children = sockets.get(item.id)
  if (children) {
    for (const child of children) {
      if (child.identified === false) continue
      addList(child.stats)
    }
  }
  return sum
}

/**
 * `D2Client.dll 0x6fb33032..0x6fb332a2`: updates `ITEM_FLAG_NOEQUIP` (`0x4000`) on active inventory
 * charms (self only) and active body slots `1..10` using a 100-iteration (`0x64`) fixed-point pass.
 * Only enforces each requirement axis (`reqStr`/`reqDex`/`reqLevel`) when that stat is initialized on
 * the unit so stat-less snapshots never get stripped spuriously.
 */
function syncEquippedItemNoEquipFlags0x6FB32FE0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  isSelf: boolean,
): boolean {
  const hasStr = isSelf ? world._self.stats.has(0) || unit.stats.has(0) : unit.stats.has(0)
  const hasDex = isSelf ? world._self.stats.has(2) || unit.stats.has(2) : unit.stats.has(2)
  const hasLevel = isSelf
    ? world._self.stats.has(12) || unit.stats.has(12) || world._self.level > 0
    : unit.stats.has(12)

  const baseStr = isSelf
    ? (world._self.stats.has(0) ? world._self.stats.get(0) : unit.stats.get(0))
    : unit.stats.get(0)
  const baseDex = isSelf
    ? (world._self.stats.has(2) ? world._self.stats.get(2) : unit.stats.get(2))
    : unit.stats.get(2)
  const level = isSelf
    ? (world._self.stats.has(12)
        ? world._self.stats.get(12)
        : unit.stats.has(12)
          ? unit.stats.get(12)
          : world._self.level)
    : unit.stats.get(12)
  const playerClass: CharacterClassCode | undefined =
    unit.unitType === 'player'
      ? isSelf
        ? world._self.charClass !== null
          ? CLASS_ID_TO_CODE[world._self.charClass as CharClassId]
          : undefined
        : CLASS_ID_TO_CODE[unit.classId as CharClassId]
      : undefined
  const ownMercId = resolveOwnMercId113c(world)
  const isRemoteMercUnit =
    unit.unitType === 'monster' && (ownMercId === 0 || unit.id !== ownMercId)
  const sockets = isRemoteMercUnit
    ? world._containers.remoteMercSockets
    : world._containers.sockets
  const ownerScope: ItemOwnerScope = { unitType: unit.unitType, id: unit.id }
  let changed = false

  // Phase 1 (0x6fb33032..0x6fb330a9): active inventory charms (nodePage 1, D2Common.#11057).
  // #11057 (0x6fd787e7..0x6fd78845) rejects broken (0x100), NOEQUIP (0x4000), unidentified, and
  // failing-requirement charms; 0x6fb33085..0x6fb33094 only clears 0x4000 and re-attaches passing
  // detached charms (never spuriously setting 0x4000 on failing charms or clearing it on unid/broken).
  const activeCharms: ItemData[] = []
  if (isSelf) {
    for (const invItem of world._containers.inventory.values()) {
      if (!invItem.code || !CHARM_ITEM_CODES_113C.has(invItem.code.trim().toLowerCase())) continue
      if (isBrokenItem113c(invItem) || hasNoEquipFlag113c(invItem) || invItem.identified === false) {
        continue
      }
      const req = computeItemRequirements113c(toEquipCandidate113c(invItem, sockets), { playerClass })
      const meets =
        (!hasLevel || req.reqLevel <= level) &&
        (!hasStr || req.reqStr <= baseStr) &&
        (!hasDex || req.reqDex <= baseDex) &&
        (!req.classOnly || !playerClass || req.classOnly === playerClass)
      if (meets) {
        if (unit.deactivatedItemIds.delete(invItem.id)) {
          unit.itemStatSyncSeq++
          changed = true
        }
        activeCharms.push(invItem)
      }
    }
  }

  // Collect equipped items in active body slots 1..10 (skip swap slots 11/12; 0x6fb3315b: cmp esi, 0xb).
  const equipped: ItemData[] = []
  if (isSelf) {
    for (const eq of world._containers.equipment.values()) {
      const slot = getEquipSlot113c(eq)
      if (slot >= 1 && slot <= 10 && eq.code) equipped.push(eq)
    }
  } else if (unit.unitType === 'player') {
    const remote = world._containers.remoteEquipmentByPlayerId.get(unit.id)
    if (remote) {
      for (const [slot, eq] of remote.entries()) {
        if (slot >= 1 && slot <= 10 && eq.code) equipped.push(eq)
      }
    }
  } else if (
    unit.unitType === 'monster' &&
    ((ownMercId !== 0 && ownMercId === unit.id) ||
      (unit.flags & 0x200) !== 0 ||
      ((world.npcMotion.getUnit(unit.id)?.dwFlags ?? 0) & 0x200) !== 0)
  ) {
    const allowOwnerless = !isRemoteMercUnit
    for (const eq of Map.prototype.values.call(world._containers.merc) as Iterable<ItemData>) {
      if (!eq || !eq.code) continue
      const isOwnerless = eq.ownerId === undefined || eq.ownerId === 0
      if (eq.ownerId === unit.id || (allowOwnerless && isOwnerless)) {
        equipped.push(eq)
      }
    }
    if (isRemoteMercUnit) {
      const remoteMercSlots = world._containers.remoteEquipmentByMercId?.get(unit.id)
      if (remoteMercSlots) {
        for (const eq of remoteMercSlots.values()) {
          if (eq && eq.code) equipped.push(eq)
        }
      }
    }
  }
  if (equipped.length === 0) return changed

  const reqById = new Map<number, ReturnType<typeof computeItemRequirements113c>>()
  for (const eq of equipped) {
    reqById.set(
      eq.id,
      computeItemRequirements113c(toEquipCandidate113c(eq, sockets), {
        playerClass,
        includeWeaponSwap: true,
      }),
    )
  }

  const computeTotals = (): { str: number; dex: number } => {
    let str = baseStr
    let dex = baseDex
    for (const ch of activeCharms) {
      str += sumActiveItemAttrBonus(ch, sockets, 0, level, unit.deactivatedItemIds)
      dex += sumActiveItemAttrBonus(ch, sockets, 2, level, unit.deactivatedItemIds)
    }
    for (const eq of equipped) {
      str += sumActiveItemAttrBonus(eq, sockets, 0, level, unit.deactivatedItemIds)
      dex += sumActiveItemAttrBonus(eq, sockets, 2, level, unit.deactivatedItemIds)
    }
    if (unit.unitType === 'player') {
      for (const s of world.resolvePlayerSetBonusStats(unit.id)) {
        if (s.statId === 0) str += s.value
        else if (s.statId === 2) dex += s.value
        else if (s.statId === 220 && level > 0) str += Math.floor((s.value * level) / 8)
        else if (s.statId === 221 && level > 0) dex += Math.floor((s.value * level) / 8)
      }
    }
    return { str, dex }
  }

  // D2Common.#10244 (0x6fd76e23 unid, 0x6fd77038..0x6fd77062 hireling classOnly) + 0x6fb31c30 quiver check.
  const meetsReq = (eq: ItemData, totals: { str: number; dex: number }): boolean => {
    if (eq.identified === false) return false
    const req = reqById.get(eq.id)
    if (req) {
      if (hasLevel && req.reqLevel > level) return false
      if (hasStr && req.reqStr > totals.str) return false
      if (hasDex && req.reqDex > totals.dex) return false
      if (req.classOnly) {
        if (unit.unitType === 'monster') {
          // 0x6fd7703b..0x6fd77059: Act 5 Barbarian hirelings (0x230=560, 0x231=561) may equip `bar` items.
          if (req.classOnly !== 'bar' || (unit.classId !== 560 && unit.classId !== 561)) return false
        } else if (playerClass && req.classOnly !== playerClass) {
          return false
        }
      }
    }
    return isQuiverCompatible0x6FB31C30(eq, equipped)
  }

  // Phase 2 (0x6fb330c0..0x6fb33162): mark active non-broken items failing requirements with 0x4000
  // and detach their StatList (0x6fb32610 -> D2Common.#11127).
  for (let iter = 0; iter < 100; iter++) {
    let anyMarked = false
    const totals = computeTotals()
    for (const eq of equipped) {
      if (isBrokenItem113c(eq)) continue
      if (hasNoEquipFlag113c(eq) && unit.deactivatedItemIds.has(eq.id)) continue
      if (!meetsReq(eq, totals)) {
        const bitSet = syncItemFlagEverywhere(world, eq, ITEM_FLAG_NOEQUIP, true, ownerScope)
        const newlyDetached = !unit.deactivatedItemIds.has(eq.id)
        if (newlyDetached) unit.deactivatedItemIds.add(eq.id)
        if (bitSet || newlyDetached) {
          changed = true
          anyMarked = true
        }
      }
    }
    if (!anyMarked) break
  }

  // Phase 3 (0x6fb33168..0x6fb332a2, up to 0x64=100 passes): re-enable non-broken items in slots 1..10
  // that have either 0x4000 set OR a detached StatList (D2Common.#11160(item, 0) == 0 at 0x6fb331cd),
  // clearing 0x4000, reloading component (0x6fb19a90), and calling 0x6fb31ff0(1) -> #10600(0, 0).
  for (let iter = 0; iter < 100; iter++) {
    let anyCleared = false
    const totals = computeTotals()
    for (const eq of equipped) {
      if (isBrokenItem113c(eq)) continue
      const isNoEquip = hasNoEquipFlag113c(eq)
      const isDetached = unit.deactivatedItemIds.has(eq.id)
      if (!isNoEquip && !isDetached) continue
      if (meetsReq(eq, totals)) {
        if (isNoEquip) {
          syncItemFlagEverywhere(world, eq, ITEM_FLAG_NOEQUIP, false, ownerScope)
        }
        if (isDetached) {
          unit.deactivatedItemIds.delete(eq.id)
        }
        // D2Client.dll 0x6fb33289..0x6fb3329a: sync item StatList on every Phase 3 re-enable.
        unit.itemStatSyncSeq++
        changed = true
        anyCleared = true
      }
    }
    if (!anyCleared) break
  }

  return changed
}

/**
 * `D2Client.dll 0x6fb32fe0` (`RecalcEquippedItems`): shared by S2C `0x1D..0x20` (stats 0/2/12),
 * `0x47`/`0x48` (`0x6fb5e2b0`/`0x6fb5e260`), `0x53`, `0x74`, `0x7D`, `0x92`, and item equip actions.
 * Runs only on `UNIT_PLAYER` (0) or hireling units (`dwFlags & 0x200` at `0x6fb32ff7..0x6fb33007`).
 * Pass 0 (`0x6FB31B90`) snapshots HP/Mana/Stamina (stats 6/8/10) + `(leftSkill/rightSkill, ownerGUID)`;
 * Pass 5 (`0x6FB32410`) restores vitals and deterministically rebinds exact `(skillId, ownerGUID)`.
 */
export function recalcUnitEquipment0x6FB32FE0(world: ClientWorldInternal, unit: ClientUnit): boolean {
  const motionFlags =
    unit.unitType === 'monster' ? (world.npcMotion.getUnit(unit.id)?.dwFlags ?? 0) : 0
  const ownMercIdRecalc = resolveOwnMercId113c(world)
  const isHireling =
    unit.unitType === 'monster' &&
    ((unit.flags & 0x200) !== 0 ||
      (motionFlags & 0x200) !== 0 ||
      (ownMercIdRecalc !== 0 && ownMercIdRecalc === unit.id))
  if (unit.unitType !== 'player' && !isHireling) return false
  const isSelf = unit.unitType === 'player' && world.selfId !== 0 && unit.id === world.selfId
  // Pass 0 (D2Client.dll 0x6FB31B90 sSaveSkillSelections): snapshot vitals (stats 6/8/10) and
  // exact (skillId, ownerGUID) handles (defaulting to 0xFFFFFFFF for native skills).
  const savedSelection = isSelf
    ? {
        hasHp: world._self.stats.has(6),
        hp: world._self.stats.get(6),
        hasMana: world._self.stats.has(8),
        mana: world._self.stats.get(8),
        hasStamina: world._self.stats.has(10),
        stamina: world._self.stats.get(10),
        leftSkill: world._self.leftSkill,
        leftOwnerId: world._self.leftSkillItemId ?? 0xffffffff,
        rightSkill: world._self.rightSkill,
        rightOwnerId: world._self.rightSkillItemId ?? 0xffffffff,
      }
    : null
  const flagsChanged = syncEquippedItemNoEquipFlags0x6FB32FE0(world, unit, isSelf)
  if (flagsChanged) {
    unit.componentRefreshSeq++
    world._containers.revision++
    world._containers.hudRevision++
  }
  if (isSelf) {
    // Pass 5 (D2Client.dll 0x6FB32410 sRestoreSkillSelections): restore snapshotted vitals and
    // rebind exact (skillId, ownerGUID) when the owning equipped item remains active.
    if (savedSelection) {
      if (savedSelection.hasHp) world._self.stats.set(6, savedSelection.hp)
      if (savedSelection.hasMana) world._self.stats.set(8, savedSelection.mana)
      if (savedSelection.hasStamina) world._self.stats.set(10, savedSelection.stamina)
      const isItemOwnerActive = (ownerId: number): boolean => {
        if (ownerId === 0xffffffff) return true
        // Preserve synthetic/server-assigned item skill handles not tracked in local container map unless deactivated.
        if (!world._containers.allById.has(ownerId)) {
          return !unit.deactivatedItemIds.has(ownerId)
        }
        const eq = world._containers.equipment.get(ownerId)
        if (!eq) return false
        const slot = getEquipSlot113c(eq)
        if (slot < 1 || slot > 10) return false
        return !isItemInactive113c(eq) && !unit.deactivatedItemIds.has(ownerId)
      }
      if (savedSelection.leftOwnerId !== 0xffffffff) {
        if (isItemOwnerActive(savedSelection.leftOwnerId)) {
          world._self.leftSkill = savedSelection.leftSkill
          world._self.leftSkillItemId = savedSelection.leftOwnerId
        } else if (unit.skills.has(savedSelection.leftSkill) || world._self.skills.has(savedSelection.leftSkill)) {
          world._self.leftSkill = savedSelection.leftSkill
          world._self.leftSkillItemId = undefined
        } else {
          world._self.leftSkill = 0
          world._self.leftSkillItemId = undefined
        }
      }
      if (savedSelection.rightOwnerId !== 0xffffffff) {
        if (isItemOwnerActive(savedSelection.rightOwnerId)) {
          world._self.rightSkill = savedSelection.rightSkill
          world._self.rightSkillItemId = savedSelection.rightOwnerId
        } else if (unit.skills.has(savedSelection.rightSkill) || world._self.skills.has(savedSelection.rightSkill)) {
          world._self.rightSkill = savedSelection.rightSkill
          world._self.rightSkillItemId = undefined
        } else {
          world._self.rightSkill = 0
          world._self.rightSkillItemId = undefined
        }
      }
    }
    unit.equipmentRecalcSeq++
    ;(world as unknown as { refreshSelfEquipmentCaches?: () => void }).refreshSelfEquipmentCaches?.()
  } else if (unit.unitType === 'player') {
    world.invalidatePlayerLightCache()
    world.syncPlayerSetBonusStates(unit.id)
    if (unit.mode === 2 || unit.mode === 3 || unit.mode === 6) {
      const speedInfo = world.resolvePlayerAnimSpeed(unit.mode, unit.id)
      unit.animStepSpeed256 = speedInfo.stepSpeed256
      unit.animEffRate = speedInfo.effRate
    }
    unit.equipmentRecalcSeq++
    world._remoteEquipmentRecalcSeq++
  } else {
    world.invalidatePlayerLightCache()
    syncMonsterNpcMotionState113c(world, unit)
    unit.equipmentRecalcSeq++
    world._remoteEquipmentRecalcSeq++
  }
  return true
}

/**
 * `D2Client.dll 0x6fb32fb6..0x6fb32fd3 -> 0x6faf7ab0`:
 * When a sold item awaiting removal (`[0x6fbc978e]!=0 && [0x6fbc9781]==1 && itemId==[0x6fbc9786]`) is freed
 * (via `S2C 0x42 ClearCursor` or item removal `0x6faf7cd0/7d00/7d30`), clears the pending flag and sets
 * `[0x6fbc974f]`:
 *   - No prior abort/desync, or `now - [0x6fbd2301] > 1000 ms` -> `now + 100 ms` (`0x64`)
 *   - Recent abort/desync (`[0x6fbd2305] > 0` and `elapsed <= 1000 ms`) -> `now + (min([0x6fbd2305], 10) + 30) * 500 ms`
 * Note: `[0x6fbd2301]` / `[0x6fbd2305]` are written ONLY by aborted/desynced tx paths (`0x6faf71b6`/`0x6faf8542`),
 * NOT by normal sends (`0x6faf7039` writes `[0x6fbd2309]`).
 */
/** Resolves the local player's active mercenary unit ID (`0` if none is assigned). */
function resolveOwnMercId113c(world: ClientWorldInternal): number {
  if (world._merc && world._merc.mercId > 0) {
    return world._merc.mercId
  }
  if (world.selfId !== 0) {
    for (const pet of world._pets.values()) {
      if (pet.petType === 7 && pet.ownerId === world.selfId && pet.unitId > 0) {
        return pet.unitId
      }
    }
  }
  return 0
}

/** `D2Client.dll 0x6faf7ca0`: buy-side pending NPC shop tx unlock (`result === 0`). */
function maybeCompleteNpcShopBuyTx0x6FAF7CA0(
  world: ClientWorldInternal,
  itemId: number,
  nowMs?: number,
): boolean {
  const pending = world._npcShopPendingTx
  if (!pending.awaitingRemoval || pending.result !== 0 || (itemId >>> 0) !== pending.itemId) {
    return false
  }
  const now = world.resolveEventNowMs(nowMs)
  const abortCount = world._npcShopAbortCount
  const lastAbort = world._npcShopLastAbortMs
  const elapsed =
    now >= lastAbort ? now - lastAbort : (Math.trunc(now) - Math.trunc(lastAbort)) >>> 0
  const delayMs =
    abortCount > 0 && elapsed <= 1000 ? (Math.min(abortCount, 10) + 30) * 500 : 100
  world._npcShopCooldownUntilMs = now + delayMs
  world._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
  world.clearNpcTransactionWait113c()
  world._npcShopRefreshSeq++
  return true
}

function maybeCompleteNpcShopSellTx0x6FAF7AB0(
  world: ClientWorldInternal,
  removedItemId: number,
  nowMs?: number,
): boolean {
  const pending = world._npcShopPendingTx
  if (!pending.awaitingRemoval || pending.result !== 1 || (removedItemId >>> 0) !== pending.itemId) {
    return false
  }
  const now = world.resolveEventNowMs(nowMs)
  const abortCount = world._npcShopAbortCount
  const lastAbort = world._npcShopLastAbortMs
  const elapsed =
    now >= lastAbort ? now - lastAbort : (Math.trunc(now) - Math.trunc(lastAbort)) >>> 0
  const delayMs =
    abortCount > 0 && elapsed <= 1000 ? (Math.min(abortCount, 10) + 30) * 500 : 100
  world._npcShopCooldownUntilMs = now + delayMs
  world._npcShopPendingTx = { awaitingRemoval: false, result: 0, itemId: 0 }
  world.clearNpcTransactionWait113c()
  world._npcShopRefreshSeq++
  return true
}

const SKILLS_TXT_BY_ID_113C: ReadonlyMap<number, SkillsTxtRow> = new Map(
  SKILLS_TXT_ROWS.map((row) => [row.id, row]),
)

/**
 * `D2Client.dll 0x6fb50ced..0x6fb50d15`: requires both a valid `SkillDesc.txt` record (`0x6fab17f0`)
 * and `Skills.txt` `enhanceable` flag bit 17 (`D2Common.#11068`, byte `+0x06 & 0x02`).
 * Verified 357/357 against 1.13c `Skills.txt` + `SkillDesc.txt`: matches all 210 class skills,
 * skill 197 (`DiabWall`, page 3), and skill 350 (`Delerium Change`, page 0); excludes non-enhanceable
 * `0..5` and `217..220` and all monster skills without `skilldesc`.
 */
function isSkillEnhanceableWithDesc113c(row: SkillsTxtRow): boolean {
  return row.skillPage > 0 || row.id === 350
}

/**
 * `D2Client.dll 0x6fb5d3d0 -> 0x6fb50c40`: adjusts native skill bonuses (`[pSkill+0x2c]` via
 * `D2Common.#10886`, clamped >= 0) across matching skills on a player unit, removes any skill whose
 * effective level drops to 0 (`D2Common.#10773`), and invokes passive refresh (`D2Common.#10418`).
 */
function applyPlayerSkillBonus0x6FB50C40(
  world: ClientWorldInternal,
  playerId: number,
  delta: number,
  skillGroup: number,
  mode: number,
): void {
  // 0x6fb5d3f3..0x6fb5d419: player hash table [0x6fbba608] ONLY.
  const playerUnit = world.getUnit('player', playerId >>> 0)
  if (!playerUnit) return
  // 0x6fb50c4e..0x6fb50c54: delta == 0 is invalid (no-op in TS).
  const adj = Math.trunc(delta)
  if (adj === 0) return

  const elemFilter = skillGroup & 0xff
  const pageMode = mode & 0xff
  const isSelf = world.selfId !== 0 && playerUnit.id === world.selfId

  // Snapshot native skill IDs (D2Common.#10304 == -1: owner=-1 native skill nodes only).
  const skillIds = new Set<number>()
  for (const id of playerUnit.skills.keys()) skillIds.add(id)
  for (const id of playerUnit.defaultSkills.keys()) skillIds.add(id)
  for (const id of playerUnit.skillBonuses.keys()) skillIds.add(id)
  if (isSelf) {
    for (const id of world._self.skillEntries.keys()) skillIds.add(id)
    for (const id of world._self.skills.keys()) skillIds.add(id)
  }

  const readStat = (statId: number, param = 0): number =>
    isSelf
      ? (world._self.stats.has(statId, param)
          ? world._self.stats.get(statId, param)
          : playerUnit.stats.get(statId, param))
      : playerUnit.stats.get(statId, param)

  const classId = isSelf && world._self.charClass !== null ? world._self.charClass : playerUnit.classId
  const classCode = CLASS_ID_TO_CODE[classId as CharClassId]
  const selfLevel = isSelf
    ? (world._self.level > 0 ? world._self.level : readStat(12, 0))
    : readStat(12, 0)
  // D2Common.#10306 -> 0x6fd9eba0 (0x6fd9ebc8..0x6fd9ebd9): state 0x86 (134, shrine_skill) adds +2.
  const shrineSkillBonus =
    playerUnit.states.has(134) || (isSelf && world._self.states.has(134)) ? 2 : 0
  // Active equipped-item, socket, runeword, set, and inventory-charm +skills for local player
  // (pass selfStats=undefined so unit stats read via readStat are never double-counted; excludes 0x4100 & detached).
  const equipAgg = isSelf
    ? preaggregateEquipmentSkillBonuses(
        world._containers,
        undefined,
        world._self.weaponSet === 1 ? 1 : 0,
        selfLevel,
        classCode ?? null,
        playerUnit.deactivatedItemIds,
      )
    : undefined
  const allSkillsStat = readStat(127, 0) + (equipAgg?.allSkills ?? 0)
  const classSkillsStat = classCode
    ? readStat(83, classId) + (equipAgg?.classSkills.get(classId) ?? 0)
    : 0

  for (const skillId of skillIds) {
    const row = SKILLS_TXT_BY_ID_113C.get(skillId)
    if (!row || !isSkillEnhanceableWithDesc113c(row)) continue

    const selfEntry = isSelf ? world._self.skillEntries.get(skillId) : undefined
    const baseLevel =
      selfEntry?.baseLevel ??
      playerUnit.skills.get(skillId) ??
      playerUnit.defaultSkills.get(skillId) ??
      (isSelf ? (selfEntry?.level ?? world._self.skills.get(skillId) ?? 0) : 0)
    const curBonus = playerUnit.skillBonuses.get(skillId) ?? (selfEntry?.bonus ?? 0)

    // D2Common.#10306 -> 0x6fd9fcb0:
    //   stat 127 + state 134 (+2) + [pSkill+0x2c] + (ownClass: stat 83 + stat 188[(classId<<3)+skillPage-1]
    //   + min(3, stat 97) | crossClass: uncapped stat 97) + (eType>0: stat 126[eType]) + stat 107[skillId].
    const isOwnClass = Boolean(classCode && row.charclass === classCode)
    const tabParam = isOwnClass && row.skillPage > 0 ? (classId << 3) + (row.skillPage - 1) : -1
    const tabSkillsStat =
      tabParam >= 0 ? readStat(188, tabParam) + (equipAgg?.tabSkills.get(tabParam) ?? 0) : 0
    const rawOskill = readStat(97, skillId) + (equipAgg?.oskills.get(skillId) ?? 0)
    const oskillStat = isOwnClass ? Math.min(3, rawOskill) : rawOskill
    const elemSkillStat =
      row.eType > 0
        ? readStat(126, row.eType) + (equipAgg?.elemSkillsByParam?.get(row.eType) ?? 0)
        : 0
    const singleSkillStat = readStat(107, skillId) + (equipAgg?.singleSkills.get(skillId) ?? 0)
    const statBonus =
      allSkillsStat +
      shrineSkillBonus +
      (isOwnClass ? classSkillsStat : 0) +
      tabSkillsStat +
      oskillStat +
      elemSkillStat +
      singleSkillStat

    // 0x6fb50d00..0x6fb50d0b: D2Common.#10306(pPlayer, pSkill, 1) > 0
    const effBefore = Math.max(0, baseLevel + curBonus + statBonus)
    if (effBefore <= 0) continue

    // 0x6fb50d17..0x6fb50d28: elemType filter (`Skills.txt` EType at +0x1dc), 0 = all.
    if (elemFilter !== 0 && row.eType !== elemFilter) continue

    // 0x6fb50d2a..0x6fb50d40: SkillPage filter (`SkillDesc.txt` +0x02 == mode + 1), 4 = all.
    if (pageMode !== 4 && row.skillPage !== pageMode + 1) continue

    // 0x6fb50d54: D2Common.#10886(pPlayer, skillId, adj) -> [pSkill+0x2c] = max(0, [pSkill+0x2c] + adj).
    const nextBonus = Math.max(0, (curBonus + adj) | 0)
    playerUnit.skillBonuses.set(skillId, nextBonus)
    if (isSelf) {
      world._self.skillEntries.set(skillId, {
        skillId,
        skill: skillId,
        level: baseLevel + nextBonus,
        baseLevel,
        bonus: nextBonus,
      })
      world._self.skills.set(skillId, baseLevel + nextBonus)
    }

    // 0x6fb50d59..0x6fb50d81: if effective level is now 0, remove skill via D2Common.#10773 (0x6fda28b0).
    const effAfter = Math.max(0, baseLevel + nextBonus + statBonus)
    if (effAfter === 0) {
      // 0x6fda28d3..0x6fda28e5: clear wPassiveState (Skills.bin +0x94) if > 0.
      if (row.passiveState !== null && row.passiveState > 0) {
        playerUnit.states.remove(row.passiveState)
        if (isSelf) {
          world._self.states.delete(row.passiveState)
        }
      }
      // 0x6fda2936..0x6fda294b: clear active/used skill ([pSkillInfo+0x10]) when matching.
      if (playerUnit.castState?.skillId === skillId) {
        playerUnit.castState = undefined
        playerUnit.activeSeqMode = undefined
      }
      playerUnit.skills.delete(skillId)
      playerUnit.skillBonuses.delete(skillId)
      playerUnit.defaultSkills.delete(skillId)
      playerUnit.skillQuantities.delete(skillId)
      if (isSelf) {
        world._self.skills.delete(skillId)
        world._self.skillEntries.delete(skillId)
        world._self.defaultSkills.delete(skillId)
        world._self.skillQuantities.delete(skillId)
        clearZeroedNativeSkillBindings(world, skillId, playerUnit)
      } else {
        if (playerUnit.leftSkill === skillId && playerUnit.leftSkillItemId === undefined) {
          playerUnit.leftSkill = 0
        }
        if (playerUnit.rightSkill === skillId && playerUnit.rightSkillItemId === undefined) {
          playerUnit.rightSkill = 0
        }
      }
    }
  }

  // 0x6fb50d94..0x6fb50d95: D2Common.#10418(pPlayer) passive skill refresh (runs even if skill list is empty).
  playerUnit.passiveSkillRefreshSeq++
  if (isSelf) {
    world._containers.hudRevision++
    world.refreshSelfLocomotionAnimSpeed()
  }
}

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

/**
 * `D2Client.dll 0x6fb5eb10` (jump table `0x6fb5eb7c`/`0x6fb5eb8c`, stats `0..12`):
 * Shared post-stat hook invoked by S2C 0x1D..0x1F (local) and S2C 0x20 (both local and remote players).
 * - stat 0 (str) / 2 (dex): `0x6fb32fe0(player)` equipment recalc.
 * - stat 6 (hp): when `value !== 0 && player.mode === 17` (`PLRMODE_DEAD`, never `0` `PLRMODE_DEATH`),
 *   unconditionally sets `mode = 5` (`PLRMODE_TOWNNEUTRAL`, `0x6fb5eb39`) and clears dead flag (`0x6fb56210`).
 * - stat 12 (lvl): calls `0x6fb5e3f0(gpPlayer)` -> `0x6fb32fe0(gpPlayer)` even when a remote player levels up;
 *   if `player === gpPlayer`, also calls `0x6fb5c970(gpPlayer)` then `0x6fb32fe0(gpPlayer)`.
 */
/**
 * 1.13c `D2Client.dll 0x6fb56210`: clears `UNITFLAG_ISDEAD` (`0x10000`) and sets `UNITFLAG_ATTACKABLE` (`0x04`).
 * Called on player revive (`0x6fb5eb43`, `0x6fb5ec8c`, `0x6fb5ed6c`) and hireling assign (`0x6fad1e38`).
 */
function clearUnitDeadFlag0x6FB56210(unit: ClientUnit): void {
  unit.flags = ((unit.flags & ~0x10000) | 0x4) >>> 0
}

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
      motionUnit.mode = 1
      motionUnit.isDead = false
    }
  }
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

/** Clears unbound hotkeys and native left/right hand assignments when a player loses a native skill. */
function clearZeroedNativeSkillBindings(
  world: ClientWorldInternal,
  skillId: number,
  targetUnit?: ClientUnit,
): void {
  if (skillId <= 0) return
  const hasCharges =
    (world._self.skillCharges.get(skillId) ?? 0) > 0 ||
    (world._self.skillQuantities.get(skillId) ?? 0) > 0
  // D2Client.dll 0x6FAC8CD3..0x6FAC8CFF: stat 97 (oskill) grants regardless of class;
  // stat 107 (item_singleskill) ONLY grants when skill.classCode matches player's charClass!
  const selfClassCode =
    world._self.charClass >= 0 && world._self.charClass < CHAR_CLASS_CODES_113C.length
      ? CHAR_CLASS_CODES_113C[world._self.charClass]
      : undefined
  const skillClassCode = SKILLS_BY_ID[skillId]?.classCode?.toLowerCase()
  let hasDirectItemGrant = false
  for (const eq of world.containers.equipment.values()) {
    const slot = getEquipSlot113c(eq)
    if (slot === 11 || slot === 12) continue
    if (eq.identified === false || isItemInactive113c(eq) || targetUnit?.deactivatedItemIds.has(eq.id)) {
      continue
    }
    const statLists: Array<readonly { statId: number; param?: number; value: number }[] | undefined> = [
      eq.stats,
      eq.runewordStats,
    ]
    if (Array.isArray(eq.setBonusStats)) {
      for (const sb of eq.setBonusStats) {
        if (Array.isArray(sb?.stats)) {
          statLists.push(sb.stats)
        }
      }
    }
    for (const list of statLists) {
      if (!Array.isArray(list)) continue
      if (
        list.some((s) => {
          if (s.param !== skillId || s.value <= 0) return false
          if (s.statId === 97) return true
          if (s.statId === 107) {
            return !skillClassCode || !selfClassCode || skillClassCode === selfClassCode
          }
          return false
        })
      ) {
        hasDirectItemGrant = true
        break
      }
    }
    if (hasDirectItemGrant) break
  }
  if (!hasCharges && !hasDirectItemGrant) {
    for (const [slot, binding] of world.skillHotkeys.entries()) {
      if (
        binding.skill === skillId &&
        (binding.itemId === undefined || binding.itemId === 0xffffffff)
      ) {
        world.skillHotkeys.delete(slot)
      }
    }
    if (world._self.leftSkill === skillId && world._self.leftSkillItemId === undefined) {
      world._self.leftSkill = 0
      if (targetUnit) targetUnit.leftSkill = 0
    }
    if (world._self.rightSkill === skillId && world._self.rightSkillItemId === undefined) {
      world._self.rightSkill = 0
      if (targetUnit) targetUnit.rightSkill = 0
      world.syncSelfRightHandAuraState(0)
    }
  }
}

type MutableItemData = { -readonly [K in keyof ItemData]: ItemData[K] }

/** Syncs all cached `ItemData` booleans from the single-source-of-truth `pItemData+0x18` bitmask (`D2Client.dll 0x6fb321b0`). */
function syncItemDataBooleansFromRawFlags(item: ItemData, rawFlags: number): void {
  const m = item as MutableItemData
  const compact = (rawFlags & ITEM_FLAG_COMPACT) !== 0
  m.equipped = (rawFlags & ITEM_FLAG_EQUIPPED) !== 0
  m.inSocket = (rawFlags & ITEM_FLAG_INSOCKET) !== 0
  m.identified = (rawFlags & ITEM_FLAG_IDENTIFIED) !== 0
  m.broken = (rawFlags & ITEM_FLAG_BROKEN) !== 0
  m.socketed = (rawFlags & ITEM_FLAG_SOCKETED) !== 0
  m.newItem = (rawFlags & ITEM_FLAG_NEWITEM) !== 0
  m.isEar = (rawFlags & ITEM_FLAG_ISEAR) !== 0
  m.starterItem = (rawFlags & ITEM_FLAG_STARTERITEM) !== 0
  m.compact = compact
  m.simple = compact
  m.ethereal = (rawFlags & ITEM_FLAG_ETHEREAL) !== 0
  m.personalized = (rawFlags & ITEM_FLAG_PERSONALIZED) !== 0
  m.runeword = (rawFlags & ITEM_FLAG_RUNEWORD) !== 0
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

const MAX_SAVE_CHUNK_FILE_BYTES = 1024 * 1024

/** Default MonUMod list executed before the 9 unit slots (`D2Client.dll 0x6fb86d2c..0x6fb86d3c`). */
const DEFAULT_MON_UMODS_0x6FB86D2C = [1, 2, 3, 4] as const

/** Champion title prefix map matching `D2Client.dll 0x6fb86d64` (uMod -> TBL string key / fallback). */
const CHAMPION_TITLE_BY_UMOD_0x6FB86D64: Readonly<Record<number, { readonly key: string; readonly fallback: string }>> = {
  16: { key: 'Champion', fallback: 'Champion' },
  36: { key: 'Ghostly', fallback: 'Ghostly' },
  37: { key: 'Fanatic', fallback: 'Fanatic' },
  38: { key: 'Possessed', fallback: 'Possessed' },
  39: { key: 'Berserker', fallback: 'Berserker' },
}

/**
 * 1.13c `D2Client.dll 0x6fad0f20` (called by `S2C 0x57` at `0x6fb5d624` and monster init `0x6fafd428`/`0x6fafd8a4`):
 * When `unit` is a monster and `aUMods[0] !== 0` (`0x6fad0f3a`), executes client modifier callbacks from
 * dispatch table `0x6fbaa340` for the default list `{1, 2, 3, 4}` (`0x6fb86d2c`) followed by all 9 slots
 * `aUMods[0..8]`, passing `isUnique = (fTypeFlag >> 3) & 1`, then refreshes the monster colormap/palette.
 */
function applyMonsterModifierEffects0x6FAD0F20(
  world: ClientWorldInternal,
  unit: ClientUnit,
  slots: readonly number[],
): void {
  if (unit.unitType !== 'monster') return
  if ((slots[0] ?? 0) === 0) return
  // Read dedicated pMonsterData+0x16 rank booleans (never unit.flags bits 0x02/0x04 which
  // overlap pUnit+0xC4 UNITFLAG_SELECTABLE=0x02 and UNITFLAG_ATTACKABLE=0x04).
  const isUnique = unit.isUnique === true
  const isChampion = unit.isChampion === true
  const isSuperUnique = unit.isSuperUnique === true

  const stepSeedByte = (): number => {
    const lo = BigInt(unit.seed.lo >>> 0)
    const hi = BigInt(unit.seed.hi >>> 0)
    const prod = lo * 0x6ac690c5n + hi
    unit.seed.lo = Number(prod & 0xffffffffn) >>> 0
    unit.seed.hi = Number((prod >> 32n) & 0xffffffffn) >>> 0
    return unit.seed.lo & 0xff
  }

  const runCallback = (uMod: number): void => {
    switch (uMod) {
      // 0x6fad0620: monster unique / champion / superunique name synthesis
      case 1:
      case 12:
      case 16:
      case 36:
      case 37:
      case 38:
      case 39: {
        if (!isUnique) return
        const tblLang: 'ENG' | 'CHI' = world.lang === 'zh' ? 'CHI' : 'ENG'
        const formatTemplate = (tpl: string, args: readonly string[]): string =>
          tpl.replace(/%([0-2])/g, (_, d) => args[Number(d)] ?? '')
        const monRow =
          unit.classId >= 0 && unit.classId < MONSTATS_113C_ROWS.length
            ? MONSTATS_113C_ROWS[unit.classId]
            : undefined
        if (isSuperUnique) {
          const suIdx = unit.superUniqueId ?? -1
          const su =
            suIdx >= 0 && suIdx < SUPERUNIQUES_113C_ROWS.length
              ? SUPERUNIQUES_113C_ROWS[suIdx]
              : undefined
          if (su?.name) {
            unit.name = resolveTblKey(su.name, tblLang) ?? su.name
          } else {
            // 0x6FAD069F: SuperUnique wNameStr == 0 fallback 0x1506 ("an evil force")
            unit.name = resolveTblKey('dummy', tblLang) ?? (tblLang === 'CHI' ? '邪恶力量' : 'an evil force')
          }
          return
        }
        if (isChampion) {
          // 0x6fad075e..0x6fad07a0: loop checks ebx=0..3 ({16,36,37,38}); unmatched exits at ebx=4 (uMod 39 = Berserker, 0x2b4f).
          const entry = CHAMPION_TITLE_BY_UMOD_0x6FB86D64[uMod] ?? CHAMPION_TITLE_BY_UMOD_0x6FB86D64[39]!
          const prefix = resolveTblKey(entry.key, tblLang) ?? entry.fallback
          const baseName = monRow ? (resolveTblKey(monRow.nameStr, tblLang) ?? monRow.nameStr) : ''
          const champTpl = resolveTblKey('ChampFormatX', tblLang) ?? '%0 %1'
          unit.name = baseName
            ? (champTpl.includes('%0') && champTpl.includes('%1')
                ? formatTemplate(champTpl, [prefix, baseName])
                : `${prefix} ${baseName}`)
            : prefix
          return
        }
        // Non-champion unique: D2Common.#10614(unit.seed, nameSeed) at 0x6fad071b
        const seed16 = (unit.nameSeed ?? 0) & 0xffff
        unit.seed.lo = seed16 >>> 0
        unit.seed.hi = 666
        if (uMod === 12) {
          unit.name = resolveTblKey('Bloodraven', tblLang) ?? 'Blood Raven'
          return
        }
        if (FIXED_UNIQUE_BOSS_HCIDX_SET.has(unit.classId)) {
          if (monRow?.nameStr) {
            unit.name = resolveTblKey(monRow.nameStr, tblLang) ?? monRow.nameStr
          }
          return
        }
        const keys = rollUniqueMonsterNameKeys(seed16)
        if (keys.length > 0) {
          const parts = keys.map((k) => resolveTblKey(k, tblLang) ?? k).filter((s) => s.length > 0)
          if (parts.length >= 3) {
            const tpl2 = resolveTblKey('Monster2Format', tblLang) ?? '%0 %1 %2'
            unit.name = tpl2.includes('%0') ? formatTemplate(tpl2, parts) : `${parts[0]} ${parts[1]} ${parts[2]}`
          } else if (parts.length === 2) {
            const tpl1 = resolveTblKey('Monster1Format', tblLang) ?? '%0 %1'
            unit.name = tpl1.includes('%0') ? formatTemplate(tpl1, parts) : `${parts[0]} ${parts[1]}`
          } else if (parts.length === 1) {
            unit.name = parts[0]!
          }
        }
        return
      }
      // 0x6fad0510: recreate unit light (radius 7; champions draw B, G, R via 3 LCG steps, others MonStats2 RGB)
      case 3: {
        if (!isUnique) return
        // 0x6fad0520..0x6fad052c: free and clear prior light ([edi+0x64] = 0) before recreating.
        unit.monsterLight = undefined
        if (isChampion) {
          const b = stepSeedByte()
          const g = stepSeedByte()
          const r = stepSeedByte()
          unit.monsterLight = { radius: 7, r, g, b }
        } else if (
          Number.isInteger(unit.classId) &&
          unit.classId >= 0 &&
          unit.classId < MONSTATS_113C_ROWS.length
        ) {
          try {
            const [, r, g, b] = monsterLight113c(unit.classId)
            unit.monsterLight = { radius: 7, r, g, b }
          } catch {
            // 0x6fad05b8..0x6fad05ba: null MonStats2 row -> skip light creation without throwing.
          }
        }
        return
      }
      // 0x6facf9b0: client-side resistance & Stone Skin defense updates (exact 2-immunity cap)
      case 8:
      case 9:
      case 17:
      case 18:
      case 23:
      case 25:
      case 27:
      case 28: {
        if (!isUnique) return
        // 0x6facf9c6..0x6facf9dd: Stone Skin (28) doubles stat 31 (armorclass) before the immunity check.
        if (uMod === 28) {
          const curAc = unit.stats.get(31) | 0
          unit.stats.set(31, (curAc << 1) | 0, 0)
        }
        let fire = unit.stats.get(39) | 0 // 0x27
        let light = unit.stats.get(41) | 0 // 0x29
        let cold = unit.stats.get(43) | 0 // 0x2B
        const poison = unit.stats.get(45) | 0 // 0x2D
        const phys = unit.stats.get(36) | 0 // 0x24
        const magic = unit.stats.get(37) | 0 // 0x25
        let immunities =
          (fire >= 100 ? 1 : 0) +
          (light >= 100 ? 1 : 0) +
          (cold >= 100 ? 1 : 0) +
          (poison >= 100 ? 1 : 0) +
          (phys >= 100 ? 1 : 0) +
          (magic >= 100 ? 1 : 0)
        if (immunities >= 2) return
        if (uMod === 8) {
          if (cold < 100) {
            cold = (cold + 40) | 0
            unit.stats.set(43, cold, 0)
            if (cold >= 100) immunities++
          }
          if (immunities < 2 && fire < 100) {
            fire = (fire + 40) | 0
            unit.stats.set(39, fire, 0)
            if (fire >= 100) immunities++
          }
          if (immunities < 2 && light < 100) {
            light = (light + 40) | 0
            unit.stats.set(41, light, 0)
          }
        } else if (uMod === 9) {
          unit.stats.set(39, (fire + 75) | 0, 0)
        } else if (uMod === 18) {
          unit.stats.set(43, (cold + 75) | 0, 0)
        } else if (uMod === 17) {
          unit.stats.set(41, (light + 75) | 0, 0)
        } else if (uMod === 23) {
          unit.stats.set(45, (poison + 75) | 0, 0)
        } else if (uMod === 25) {
          unit.stats.set(37, (magic + 20) | 0, 0)
        } else if (uMod === 27) {
          if (cold < 75) {
            cold = (cold + 20) | 0
            unit.stats.set(43, cold, 0)
            if (cold >= 100) immunities++
          }
          if (immunities < 2 && fire < 75) {
            fire = (fire + 20) | 0
            unit.stats.set(39, fire, 0)
            if (fire >= 100) immunities++
          }
          if (immunities < 2 && light < 75) {
            light = (light + 20) | 0
            unit.stats.set(41, light, 0)
          }
        } else if (uMod === 28) {
          unit.stats.set(36, (phys + 50) | 0, 0)
        }
        return
      }
      // 0x6facfc80: zero pMonsterData+0x18 (runs regardless of isUnique)
      case 11:
        unit.monsterData18 = 0
        return
      // 0x6facfc40: D2Common.#10302(unit, 0xB8 MonTeleport, 1, 1) + #10630 + #10368(pSkill, 4)
      case 26: {
        if (!isUnique) return
        if (!unit.monsterSkills) {
          unit.monsterSkills = new Map()
        }
        unit.monsterSkills.set(0xb8, { level: 1, mode: 4 })
        const npcUnit = world.npcMotion.getUnit(unit.id)
        if (npcUnit) {
          npcUnit.monsterSkills = unit.monsterSkills
        }
        return
      }
      default:
        return
    }
  }

  for (const defMod of DEFAULT_MON_UMODS_0x6FB86D2C) {
    runCallback(defMod)
  }
  for (let i = 0; i < 9; i++) {
    const m = (slots[i] ?? 0) & 0xff
    if (m !== 0) runCallback(m)
  }

  if (
    typeof world.initMonsterPaletteIndex === 'function' &&
    Number.isInteger(unit.classId) &&
    unit.classId >= 0 &&
    unit.classId < MONSTATS_113C_ROWS.length
  ) {
    try {
      world.initMonsterPaletteIndex(unit)
    } catch {
      // Unknown MonStats/MonStats2 classId or missing palette table: never throw on live S2C ingest.
    }
  }
  unit.componentRefreshSeq++
  unit.modifierEffectsSeq++
  if (typeof world.invalidatePlayerLightCache === 'function') {
    world.invalidatePlayerLightCache()
  }
}

/**
 * 1.13c `D2Client.dll 0x6fb4d630`: look up roster entry by player unitId OR corpse GUID (`roster+0x38`).
 * Returns `undefined` for `0xFFFFFFFF` or when absent.
 */
function findRosterEntry0x6FB4D630(
  world: ClientWorldInternal,
  unitId: number,
): PartyMemberState | undefined {
  const id = unitId >>> 0
  if (id === 0xffffffff) return undefined
  const direct = world._party.get(id)
  if (direct) return direct
  const ownerId = world._corpses.get(id)
  return ownerId !== undefined ? world._party.get(ownerId) : undefined
}

/** 1.13c `D2Client.dll 0x6faffd90`: read directed 16-bit relation flags `srcId -> dstId` (`roster+0x34`). */
function getDirectedRelationFlags0x6FAFFD90(
  world: ClientWorldInternal,
  srcId: number,
  dstId: number,
): number {
  const s = srcId >>> 0
  const d = dstId >>> 0
  if (s === d) return 0
  const roster = findRosterEntry0x6FB4D630(world, s)
  if (!roster) return 0
  return world._playerRelations.get(roster.unitId)?.get(d) ?? 0
}

/**
 * 1.13c `D2Client.dll 0x6fad1b90 -> 0x6fb4dc60`: returns true when `ownerId` is hostile to `selfId`
 * (null `gpPlayer` at `0x6fad1bb7..0x6fad1bef` -> hostile; own pet -> friendly;
 * same non-0xFFFF party -> friendly; otherwise checks directed bit `0x08` on `selfId -> ownerId`).
 */
function isOwnerHostileToSelf0x6FB4DC60(
  world: ClientWorldInternal,
  selfId: number,
  ownerId: number,
): boolean {
  if (selfId === 0) return true
  if (ownerId === selfId) return false
  const selfRoster = findRosterEntry0x6FB4D630(world, selfId)
  const ownerRoster = findRosterEntry0x6FB4D630(world, ownerId)
  if (!selfRoster || !ownerRoster) return true
  if (
    selfRoster.partyId !== undefined &&
    selfRoster.partyId !== 0xffff &&
    selfRoster.partyId === ownerRoster.partyId
  ) {
    return false
  }
  return (getDirectedRelationFlags0x6FAFFD90(world, selfRoster.unitId, ownerRoster.unitId) & 0x08) !== 0
}

/**
 * 1.13c `D2Client.dll 0x6fb4d850` (`Roster_GetPlayerDisplayName`): returns `roster+0x66`
 * (`displayName ?? charName`) via `0x6fb4d630`, else `D2Common.#10920` (`playerUnit.name`).
 */
function getPlayerDisplayName0x6FB4D850(
  world: ClientWorldInternal,
  unitId: number,
): string | undefined {
  if (typeof world.getPlayerDisplayName === 'function') {
    return world.getPlayerDisplayName(unitId)
  }
  const entry = findRosterEntry0x6FB4D630(world, unitId)
  if (entry) {
    return entry.displayName ?? entry.charName
  }
  const unit = world.getUnit('player', unitId >>> 0)
  return unit?.name && unit.name.length > 0 ? unit.name : undefined
}

/**
 * 1.13c `D2Client.dll 0x6fb4da70` (`Roster_SortList`): resorts `world._party` Map order and bumps `_rosterSortSeq`.
 */
function sortRoster0x6FB4DA70(world: ClientWorldInternal): void {
  if (typeof world.sortRoster0x6FB4DA70 === 'function') {
    world.sortRoster0x6FB4DA70()
    return
  }
  const hasSelf = world.selfId !== 0 || world._controlledUnit !== null
  const effectiveSelfId = hasSelf ? (world.selfId >>> 0) : 0xffffffff
  const localPartyId = hasSelf ? ((findRosterEntry0x6FB4D630(world, effectiveSelfId)?.partyId ?? 0xffff) & 0xffff) : 0xffff
  sortRosterMap0x6FB4DA70(world._party, effectiveSelfId, localPartyId, world.arenaFlags ?? 0)
  world._rosterSortSeq++
}

/**
 * 1.13c `D2Client.dll 0x6fad1cc0` (called by `S2C 0x75 -> 0x6fb4e3b4`): unconditionally refreshes
 * base (`gfx+0x34`, `0x6fad1d17`) and active (`gfx+0x38`, `0x6fad1d21`) palette indices and draw flags
 * for all roster pets with `petType === 4` (`PetType.txt` row 4 = `skeleton`).
 */
function refreshPetType4Hostility0x6FAD1CC0(world: ClientWorldInternal): void {
  for (const pet of world._pets.values() as Iterable<RosterPetState>) {
    if (pet.petType !== 4) continue
    const unit = world.getUnit('monster', pet.unitId)
    if (!unit) continue
    const hostile = isOwnerHostileToSelf0x6FB4DC60(world, world.selfId, pet.ownerId)
    const drawFriendly = hostile ? 0 : 1
    unit.basePaletteIndex = drawFriendly
    unit.paletteIndex = drawFriendly
    unit.petBaseDrawFriendly = drawFriendly
    unit.petDrawFriendly = drawFriendly
    unit.petHostile = hostile
  }
  world._petHostilityRefreshSeq++
}

/**
 * 1.13c `D2Client.dll 0x6fad1b10` (`RosterPets_IsPetHostileToLocal`):
 * Resolves `unitId` in `world._pets` (`g_pPetList`, `0x6FBCC4D4`) to `ownerId` (`0xFFFFFFFF` if absent).
 * Returns `true` (hostile) when `ownerId === 0xFFFFFFFF`; otherwise checks directed `owner -> local`
 * hostility bit `0x08` via `0x6faffd90(ownerId, localId, 0x08)`.
 */
export function isPetHostileToLocal0x6FAD1B10(world: ClientWorldInternal, unitId: number): boolean {
  if (typeof world.isPetHostileToLocal0x6FAD1B10 === 'function') {
    return world.isPetHostileToLocal0x6FAD1B10(unitId)
  }
  const pet = (world._pets as Map<number, RosterPetState>).get(unitId >>> 0)
  const ownerId = pet !== undefined ? (pet.ownerId >>> 0) : 0xffffffff
  if (ownerId === 0xffffffff || ownerId === 0) {
    return true
  }
  const selfId = world.selfId >>> 0
  if (selfId !== 0 && ownerId === selfId) {
    return false
  }
  return (getDirectedRelationFlags0x6FAFFD90(world, ownerId, selfId) & 0x08) !== 0
}

/**
 * 1.13c `D2Client.dll 0x6fad1bf0` (called by `S2C 0x8C` when `otherId === gpPlayer->dwUnitId`):
 * refreshes friendly/hostile draw flags and palette indices (`gfx+0x34/+0x38`) for `ownerId`'s
 * necroskeleton (363) / necromage (364) pets using `0x6fad1b10` (`0x6faffd90(ownerId, selfId, 0x08)`).
 */
function refreshOwnerSkeletonHostility0x6FAD1BF0(world: ClientWorldInternal, ownerId: number): void {
  const owner = ownerId >>> 0
  for (const pet of world._pets.values() as Iterable<RosterPetState>) {
    if ((pet.ownerId >>> 0) !== owner) continue
    if (pet.classId !== 363 && pet.classId !== 364) continue
    const unit = world.getUnit('monster', pet.unitId)
    if (!unit) continue
    const hostile = isPetHostileToLocal0x6FAD1B10(world, pet.unitId)
    const drawFriendly = hostile ? 0 : 1
    // 0x6fad1c4d..0x6fad1c7c -> 0x6fb55920: update active palette/flag only when matching prior base, then update base.
    const oldBase = unit.basePaletteIndex
    const oldActive = unit.paletteIndex
    const activeMatchesBase =
      oldBase !== undefined
        ? oldActive === oldBase
        : unit.petBaseDrawFriendly === undefined || unit.petDrawFriendly === unit.petBaseDrawFriendly
    if (oldBase === undefined || oldActive === oldBase) {
      unit.paletteIndex = drawFriendly
    }
    unit.basePaletteIndex = drawFriendly
    if (activeMatchesBase) {
      unit.petDrawFriendly = drawFriendly
    }
    unit.petBaseDrawFriendly = drawFriendly
    unit.petHostile = hostile
  }
  world._petHostilityRefreshSeq++
}

/**
 * 1.13c `D2Client.dll 0x6fb2e405..0x6fb2e509`: resolves localized killer name + infix TBL ID
 * (`0x0E3F` monster/object, `0x0E40` player/SuperUnique) for `S2C 0x5A` event `0x06`.
 */
function resolve0x5AKiller113c(
  subType: number,
  arg: number,
  name2Word: number,
  lang: 'ENG' | 'CHI',
): { readonly name?: string | undefined; readonly midTblId: 0x0e3f | 0x0e40 } {
  if (subType === 1) {
    if ((name2Word & 0xff) === 0) {
      const row = arg >= 0 && arg < MONSTATS_113C_ROWS.length ? MONSTATS_113C_ROWS[arg] : undefined
      if (!row) return { midTblId: 0x0e3f }
      return { name: resolveTblKey(row.nameStr, lang) ?? row.nameStr, midTblId: 0x0e3f }
    }
    const suIdx = name2Word & 0xffff
    const su = suIdx < SUPERUNIQUES_113C_ROWS.length ? SUPERUNIQUES_113C_ROWS[suIdx] : undefined
    if (!su) return { midTblId: 0x0e40 }
    return { name: resolveTblKey(su.name, lang) ?? su.name, midTblId: 0x0e40 }
  }
  if (subType === 2) {
    const obj = arg >= 0 && arg < OBJECTS_TXT_113C.length ? OBJECTS_TXT_113C[arg] : undefined
    if (!obj) return { midTblId: 0x0e3f }
    if (arg === 0x0b) {
      // Handled via TBL 0x0C98 ('an Exploding Barrel' / '爆炸木桶') in formatEventPacket0x5A.
      return { midTblId: 0x0e3f }
    }
    const localized =
      resolveTblKey(obj.name, lang) ??
      (lang === 'CHI' ? CANONICAL_113C_OBJECTS[arg]?.nameZh : undefined) ??
      obj.name
    return { name: localized, midTblId: 0x0e3f }
  }
  return { midTblId: 0x0e40 }
}

/**
 * 1.13c `D2Client.dll 0x6fb5c55c..0x6fb5c5b6` (`SaveCharacterD2S`): validates `.d2s` header magic
 * `0xAA55AA55` and minimum length (`0x82` for version `<= 0x5B`, `0x14F` for newer versions), returning
 * the `u16` character flags/progression word (`+0x18` for `version <= 0x5B`, `+0x24` for `version > 0x5B`)
 * written to `WORD [pGameInfo + 0x1EB]`, or `null` when invalid.
 */
export function extractD2sCharacterFlagsWord0x6FB5C530(buf: Uint8Array): number | null {
  if (buf.byteLength < 8) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (dv.getUint32(0, true) !== 0xaa55aa55) return null
  const version = dv.getUint32(4, true)
  const isLegacy = version <= 0x5b
  const minLen = isLegacy ? 0x82 : 0x14f
  if (buf.byteLength < minLen) return null
  return dv.getUint16(isLegacy ? 0x18 : 0x24, true)
}

function normalizeMonsterHpStatValue(v: number | undefined): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  return v > 4096 ? Math.floor(v / 256) : Math.floor(v)
}

function syncMercStat6FromLifePct(
  world: ClientWorldInternal,
  mercUnit: ClientUnit | undefined,
  pct: number,
  scale: 100 | 128,
): void {
  const merc = world._merc
  if (!merc) return
  const hasMercStat6 = merc.stats.has(6)
  const hasUnitStat6 = mercUnit ? mercUnit.stats.has(6) : false
  if (!hasMercStat6 && !hasUnitStat6) return
  if (pct <= 0) {
    merc.stats.delete(6)
    mercUnit?.stats.delete(6)
    return
  }
  const rawHp = normalizeMonsterHpStatValue(merc.stats.get(6) ?? mercUnit?.stats.get(6))
  const rawMaxHp =
    normalizeMonsterHpStatValue(merc.stats.get(7) ?? mercUnit?.stats.get(7)) ??
    computeEffectiveMercenaryStats(world as unknown as ClientWorld)?.maxHp
  if (
    rawHp !== undefined &&
    rawMaxHp !== undefined &&
    rawMaxHp > 0 &&
    Math.min(scale, Math.max(1, Math.round((rawHp * scale) / rawMaxHp))) === Math.round(pct)
  ) {
    return
  }
  merc.stats.delete(6)
  mercUnit?.stats.delete(6)
}

/**
 * 1.13c `D2Client.dll` (`0x6facbfd5..0x6facbfee`, `0x6fac9d80`) & `D2Game.dll` (`0x6fc9865e..0x6fc98684`):
 * Returns `true` when the local player's stamina stat has been initialized and `stamina <= 0`.
 */
function isSelfStaminaExhausted(world: ClientWorldInternal): boolean {
  const self = world._self
  const hasStaminaInitialized =
    self.maxStamina > 0 || self.stats.has(10) || self.stats.has(11)
  return hasStaminaInitialized && self.stamina <= 0
}

/**
 * 1.13c `D2Client.dll` `0x6facc50c -> 0x6fac9d80` (`Player_CheckRunStaminaExhausted`):
 * When the local player is in `PLRMODE_RUN (3)` and `STAT_STAMINA (10) == 0`, immediately
 * transitions the local player into walk mode (`PLRMODE_WALK = 2` or `PLRMODE_TWALK = 6` in town).
 */
const PLAYER_DEATH_MODES = new Set([0, 17])

function clearZeroLifeDeathInTown(world: ClientWorldInternal): void {
  const mode = world.getUnit('player', world.selfId)?.mode
  if (world._self.isDead && isTownLevel(world.areaId) && (mode === undefined || !PLAYER_DEATH_MODES.has(mode))) [world._self.isDead, world._isSelfDead] = [false, false]
}

function downgradeSelfRunOnStaminaExhausted(world: ClientWorldInternal): void {
  if (!isSelfStaminaExhausted(world)) return
  const walkMode = isTownLevel(world.areaId) ? 6 : 2
  const resolvedSelfId = world.selfId || (world.getUnit('player', 1) ? 1 : 0)
  if (resolvedSelfId !== 0) {
    const selfUnit = world.getUnit('player', resolvedSelfId)
    if (selfUnit && !selfUnit.dead) {
      if (selfUnit.moveMode === 'run') {
        selfUnit.moveMode = 'walk'
      }
      if (selfUnit.mode === 3) {
        selfUnit.mode = walkMode
        const speedInfo = world.resolvePlayerAnimSpeed(walkMode, selfUnit.id)
        selfUnit.modeDurationMs = undefined
        selfUnit.modeUntilMs = undefined
        selfUnit.animStepSpeed256 = speedInfo.stepSpeed256
        selfUnit.animEffRate = speedInfo.effRate
        world._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
      }
    }
  }
  if (!world._self.isDead && world._self.mode === 3) {
    world._self.mode = walkMode
  }
}


/** ItemStatCost ids whose 0xAC value adds onto the monster's base anim-rate stats (NpcMotion). */
const ASSIGN_ANIM_RATE_STATS: ReadonlySet<number> = new Set([67, 68, 69, 93, 96, 99, 102, 105])

export function noteOutgoingCommandImpl(
  this: ClientWorldInternal,
  cmd: ClientCommand,
  nowMs?: number,
  selfXOverride?: number,
  selfYOverride?: number,
): void {
  if (cmd && typeof cmd === 'object') {
    if (this._notedCommands.has(cmd)) return
    this._notedCommands.add(cmd)
  }
  const cur = this._npcInteraction
  const worldHasUnits = this.selfId !== 0 || this.areaId !== 0 || this._units.size > 0
  switch (cmd.type) {
    case 'NpcInit': {
      this._pendingMeleeAttack = null
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      this._pendingQuestObjectInteract = null
      const targetUnitType = cmd.target.unitType ?? (cmd.target as any).kind ?? 'monster'
      const resolvedUnitType: 1 | 2 =
        targetUnitType === 'object' || targetUnitType === 2 ? 2 : 1
      const targetUnit =
        resolvedUnitType === 2
          ? this.getUnit('object', cmd.target.id)
          : (this.getUnit(targetUnitType, cmd.target.id) ?? this.getUnit('monster', cmd.target.id))
      // D2Client.dll 0x6FAFBA20..0x6FAFBAC1 (D2CLIENT_InitNPCInteract): if pNpcUnit is NULL in the
      // active client unit table (unloaded via S2C 0x0A / 0x08 RoomHide), call D2CLIENT_CloseNPCInteract
      // (0x6FAF92F0) instead of arming g_bIsInteractingWithNPC (0x6FBC9721) on a missing unit (#2009).
      if (worldHasUnits && !targetUnit) {
        if (cur.npcId !== null) {
          this.npcMotion.setNpcInteractionLock(cur.npcId, false)
        }
        this._containers.clearShop()
        this._pendingWantsInteractUnitIds.delete(cmd.target.id)
        this._npcInteraction = {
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
        break
      }
      if (cur.npcId !== null && cur.npcId !== cmd.target.id) {
        this.npcMotion.setNpcInteractionLock(cur.npcId, false)
      }
      this.npcMotion.setNpcInteractionLock(cmd.target.id, true)
      const perNpcInfo = this._npcInfoByUnitId.get(cmd.target.id)
      const sameNpcInfo = cur.infoNpcId === cmd.target.id || cur.npcId === cmd.target.id
      const preserveArtisanWindow =
        cur.npcId === cmd.target.id &&
        (cur.unitType ?? 1) === resolvedUnitType &&
        (cur.activeWindow === 'imbue' ||
          cur.activeWindow === 'add_sockets' ||
          cur.activeWindow === 'personalize')
      this._npcInteraction = {
        ...cur,
        npcId: cmd.target.id,
        unitType: resolvedUnitType,
        infoNpcId: perNpcInfo ? cmd.target.id : sameNpcInfo ? cur.infoNpcId : undefined,
        window: preserveArtisanWindow ? cur.window : 'none',
        activeWindow: preserveArtisanWindow ? cur.activeWindow : 'none',
        npcInfoRaw: perNpcInfo?.npcInfoRaw ?? (sameNpcInfo ? cur.npcInfoRaw : undefined),
        messages: perNpcInfo?.messages ?? (sameNpcInfo ? cur.messages : undefined),
        allMessages: perNpcInfo?.allMessages ?? (sameNpcInfo ? cur.allMessages : undefined),
        hadWantsInteract:
          targetUnit?.wantsInteract === true ||
          this.getUnit('monster', cmd.target.id)?.wantsInteract === true ||
          this._pendingWantsInteractUnitIds.has(cmd.target.id) ||
          this._pre0x28WantsInteractUnitId === cmd.target.id
            ? true
            : undefined,
      }
      if (this._pre0x28WantsInteractUnitId === cmd.target.id) {
        this._pre0x28WantsInteractUnitId = null
      }
      this._pendingWantsInteractUnitIds.delete(cmd.target.id)
      if (targetUnit) {
        targetUnit.wantsInteract = false
      }
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        if (targetUnit) {
          const selfUnit = this.ensureUnit('player', resolvedSelfId)
          selfUnit.targetUnit = cmd.target
          selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
        }
      }
      break
    }
    case 'Interact': {
      this._pendingMeleeAttack = null
      const targetUnit = this.getUnit(cmd.target.unitType, cmd.target.id)
      if (
        targetUnit?.unitType === 'object' &&
        isTrackedQuestRejectObject113c(targetUnit.classId, targetUnit.mode ?? 0)
      ) {
        this._pendingQuestObjectInteract = {
          objectId: targetUnit.id,
          classId: targetUnit.classId,
          mode: targetUnit.mode ?? 0,
          sentAtMs: this.resolveEventNowMs(nowMs),
        }
      } else {
        this._pendingQuestObjectInteract = null
      }
      const isMonsterTarget =
        cmd.target.unitType === 1 ||
        cmd.target.unitType === 'monster' ||
        targetUnit?.unitType === 'monster'
      if (!isMonsterTarget) {
        this._pendingWantsInteractUnitIds.delete(cmd.target.id)
        if (targetUnit) {
          targetUnit.wantsInteract = false
        }
      }
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        if (targetUnit) {
          const selfUnit = this.ensureUnit('player', resolvedSelfId)
          selfUnit.targetUnit = cmd.target
          selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
          // D2Client.dll 0x6FADACBA..0x6FADAD83: for attackable objects (dwFlags & 0x04 or
          // Objects.txt IsAttackable0=1), predict client Skill 1 (Kick) — or Skill 0 (Attack) for
          // Compelling Orb (404 mode 0) / Hellforge (376 mode 2) — right before transmitting C2S 0x13.
          // Exception (0x6FADAD07..0x6FADAD2A): Hellforge (376) mode 0 (placing Soulstone) sends
          // C2S 0x13 and returns immediately without calling 0x6FB530C0 (no Kick or Attack).
          const targetObjMode = targetUnit.mode ?? 0
          if (
            targetUnit.unitType === 'object' &&
            !(targetUnit.classId === 376 && targetObjMode === 0) &&
            ((targetUnit.flags & 0x04) !== 0 || OBJECT_IS_ATTACKABLE_SET_113C.has(targetUnit.classId))
          ) {
            const predictedSkill =
              (targetUnit.classId === 404 && targetObjMode === 0) ||
              (targetUnit.classId === 376 && targetObjMode === 2)
                ? 0
                : 1
            this.applySkillCastToUnit(selfUnit, predictedSkill, targetUnit.x, targetUnit.y, 1, true, nowMs, false)
          }
        }
      }
      break
    }
    case 'OperateObject': {
      this._pendingMeleeAttack = null
      const opTarget = this.getUnit('object', cmd.objectId)
      if (opTarget && isTrackedQuestRejectObject113c(opTarget.classId, opTarget.mode ?? 0)) {
        this._pendingQuestObjectInteract = {
          objectId: opTarget.id,
          classId: opTarget.classId,
          mode: opTarget.mode ?? 0,
          sentAtMs: this.resolveEventNowMs(nowMs),
        }
      } else {
        this._pendingQuestObjectInteract = null
      }
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        if (opTarget) {
          const selfUnit = this.ensureUnit('player', resolvedSelfId)
          selfUnit.faceToward(opTarget.x, opTarget.y, false)
          const opObjMode = opTarget.mode ?? 0
          if (
            !(opTarget.classId === 376 && opObjMode === 0) &&
            ((opTarget.flags & 0x04) !== 0 || OBJECT_IS_ATTACKABLE_SET_113C.has(opTarget.classId))
          ) {
            const predictedSkill =
              (opTarget.classId === 404 && opObjMode === 0) ||
              (opTarget.classId === 376 && opObjMode === 2)
                ? 0
                : 1
            this.applySkillCastToUnit(selfUnit, predictedSkill, opTarget.x, opTarget.y, 1, true, nowMs, false)
          }
        }
      }
      break
    }
    case 'TakeWarp':
    case 'WarpTo': {
      this._pendingMeleeAttack = null
      this._pendingQuestObjectInteract = null
      break
    }
    case 'NpcOpenTrade':
    case 'NpcOpenGamble': {
      const win = cmd.type === 'NpcOpenTrade' ? 'trade' : 'gamble'
      this._containers.clearShop()
      this._pendingGambleBuyCount = 0
      // D2Client.dll 0x6FAF8C80 (D2CLIENT_OpenNPCStore -> 0x6FAF6150 D2CLIENT_GetCurrentInteractingNPC):
      // when the NPC monster unit is absent from the active client unit table, abort opening the store (#2009).
      if (worldHasUnits && !this.getUnit('monster', cmd.npcId)) {
        if (cur.npcId !== null) {
          this.npcMotion.setNpcInteractionLock(cur.npcId, false)
        }
        this._npcInteraction = {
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
        break
      }
      this._inventoryMode = win === 'trade' ? 0x06 : 0x07
      this._npcInteraction = {
        ...cur,
        npcId: cmd.npcId,
        window: win,
        activeWindow: win,
      }
      break
    }
    case 'NpcEntityAction':
    case 'NpcAction':
      if (cmd.action === 0) {
        const curWin = cur.activeWindow ?? cur.window
        const npcUnit = cmd.npcId
          ? this.getUnit('monster', cmd.npcId)
          : cur.npcId
            ? this.getUnit('monster', cur.npcId)
            : undefined
        const isArtisanNpc =
          npcUnit?.classId === 154 || npcUnit?.classId === 511 || npcUnit?.classId === 512
        const isTravelComplement =
          !isArtisanNpc &&
          curWin !== 'imbue' &&
          curWin !== 'add_sockets' &&
          curWin !== 'personalize' &&
          (cmd.complement === 1 || cmd.complement === 40 || cmd.complement === 75 || cmd.complement === 109)
        const isCharsi =
          curWin === 'imbue' ||
          (npcUnit?.classId === 154 &&
            curWin !== 'trade' &&
            curWin !== 'gamble' &&
            !isTravelComplement) ||
          (curWin === 'none' &&
            !isTravelComplement &&
            (this._quests[3]! & 0x0002) !== 0 &&
            (npcUnit === undefined || npcUnit.classId === 154))
        if (curWin === 'imbue' || curWin === 'add_sockets' || curWin === 'personalize') {
          // D2Client.dll 0x6FB4F830 mode 1 (0x6FB4F926 -> 0x6FAF5FB0, C2S 0x38): the confirm sets
          // [0x6FBBB214] = 3 (0x6FB4F8CF..0x6FB4F8D4) and leaves the window open; only S2C 0x58
          // action 4 (back to state 2) or 6 / 7 (close) moves it on.
          this._awaitingArtisanConfirmNpcId = (cmd.npcId || cur.npcId) ?? null
          this._itemAcceptState = 3
        } else {
          if (isCharsi) {
            this._awaitingArtisanConfirmNpcId = (cmd.npcId || cur.npcId) ?? null
          }
          if (isCharsi || curWin === 'orifice') {
            this._npcInteraction = { ...cur, window: 'none', activeWindow: 'none' }
          }
        }
      } else if (cmd.action === 1 || cmd.action === 2 || cmd.action === 3) {
        if (worldHasUnits && !this.getUnit('monster', cmd.npcId)) {
          if (cur.npcId !== null) {
            this.npcMotion.setNpcInteractionLock(cur.npcId, false)
          }
          this._containers.clearShop()
          this._pendingGambleBuyCount = 0
          this._npcInteraction = {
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
          break
        }
        if (cmd.action === 1) {
          this._containers.clearShop()
          this._npcInteraction = { ...cur, npcId: cmd.npcId, window: 'trade', activeWindow: 'trade' }
        } else if (cmd.action === 2) {
          this._containers.clearShop()
          this._pendingGambleBuyCount = 0
          this._npcInteraction = { ...cur, npcId: cmd.npcId, window: 'gamble', activeWindow: 'gamble' }
        } else {
          this._npcInteraction = { ...cur, npcId: cmd.npcId, window: 'none', activeWindow: 'hire' }
        }
      }
      break
    case 'PlayNpcMessage': {
      const classId = cmd.classId ?? cmd.npcClassId ?? cmd.hcIdx
      if (classId !== undefined) {
        this.markNpcIntroPlayed(this.act, classId)
      }
      break
    }
    case 'QuestMessage': {
      const npcId = cmd.npcId
      if (npcId !== undefined && npcId !== 0) {
        this._pendingWantsInteractUnitIds.delete(npcId)
        const unit = this.getUnit('monster', npcId)
        if (unit) {
          unit.wantsInteract = false
        }
      }
      break
    }
    case 'NpcCancel': {
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      this._itemAcceptState = 0
      if (this._inventoryMode === 0x06 || this._inventoryMode === 0x07 || this._inventoryMode === 0x13) {
        this._inventoryMode = 0
      }
      if (cur.npcId !== null) {
        this.npcMotion.setNpcInteractionLock(cur.npcId, false)
      }
      this._s2cReplayShopOpen = false
      this._containers.clearShop()
      // D2Client.dll 0x6FAF7B20 -> 0x6FAF6A60 + 0x6FAF7BF3: clear hireling candidate list
      // and active NPC message list ([0x6FBC3B10] = 0), and clear wait/idle timers.
      this._mercHireList.length = 0
      this._npcMessageList = null
      this.clearNpcTransactionWait113c()
      this.resetNihlathakIdleTimer113c()
      const cancelNpcId = cmd.npcId ?? cur.npcId
      if (cancelNpcId !== null && cancelNpcId !== undefined && cancelNpcId !== 0) {
        this._pendingWantsInteractUnitIds.delete(cancelNpcId)
        const unit = this.getUnit('monster', cancelNpcId)
        if (unit) {
          unit.wantsInteract = false
          // D2Client.dll 0x6FAF7BAD (`or ecx, 2`), 0x6FAF7C2B (`and ebx, ~0x40`), 0x6FAF7C35..0x6FAF7C57 (MONMODE_NEUTRAL = 1).
          updateUnitDwFlags113c(this, unit, 0x40, UNITFLAG_SELECTABLE)
          if (!unit.dead && unit.mode !== 0 && unit.mode !== 12) {
            unit.mode = 1
          }
        }
      }
      this._npcInteraction = {
        ...cur,
        npcId: null,
        infoNpcId: null,
        window: 'none',
        activeWindow: 'none',
        npcInfoRaw: undefined,
        npcTalkRaw: undefined,
        messages: undefined,
        allMessages: undefined,
        hadWantsInteract: undefined,
      }
      this.pushSoundRequest({ kind: 'speech-stop' })
      break
    }
    case 'StaffInOrifice': {
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      if (cmd.state === 3) {
        // D2Client.dll 0x6FB4F830 mode 0: the confirm (C2S 0x44 with state 3 at 0x6FB4F913) sets
        // [0x6FBBB214] = 3 and leaves the Orifice window open until S2C 0x58 action 4 or 5.
        this._itemAcceptState = 3
        break
      }
      // D2Client.dll 0x6FB501FC -> 0x6FB4F9E0: clear item-accept state and inventory mode 0x13
      // on non-confirm Orifice exit/auto-cancel (matching NpcCancel).
      this._itemAcceptState = 0
      if (this._inventoryMode === 0x13) {
        this._inventoryMode = 0
      }
      this._npcInteraction = {
        ...cur,
        npcId: null,
        window: 'none',
        activeWindow: 'none',
      }
      break
    }
    case 'ClickButton': {
      const buttonId = cmd.buttonId ?? cmd.button ?? 0
      if (buttonId === ClickButtonId.CloseStash) {
        if (this._inventoryMode === 0x0c || this._inventoryMode === 0x0d) {
          this._inventoryMode = 0
        }
        this._npcInteraction = { ...cur, stashOpen: false }
      } else if (buttonId === ClickButtonId.CloseCube) {
        if (this._inventoryMode === 0x0e) {
          this._inventoryMode = 0
        }
        this._npcInteraction = { ...cur, cubeOpen: false }
      } else if (buttonId === ClickButtonId.TradeAccept) {
        // D2Client.dll 0x6fb0999b: target accepts incoming invitation -> state=3, panel open.
        this._trade.pendingModal = null
        this._trade.panelOpen = true
        this._trade.tradeState = 3
      } else if (buttonId === ClickButtonId.TradeOk) {
        // D2Client.dll 0x6FB09600 (0x6FB0961B / 0x6FB0963C): Accept sets tradeState = 7 and
        // unconditionally clears [0x6FBC77F4] = 0xFFFFFFFF (cancelStartedAtMs = undefined).
        this._trade.cancelPending = false
        this._trade.cancelStartedAtMs = undefined
        if (!this._trade.acceptDisabled) {
          this._trade.selfAccepted = true
          this._trade.tradeState = 7
        }
      } else if (buttonId === ClickButtonId.TradeUnaccept) {
        // D2Client.dll 0x6FB095C0 (0x6FB095E9): unconditionally reset gTradeState ([0x6FBCC2CC]) to 3.
        this._trade.selfAccepted = false
        this._trade.tradeState = 3
      } else if (buttonId === ClickButtonId.TradeGold) {
        // D2Client.dll 0x6fb096a8..0x6fb096b5: ignore local TradeGold updates while tradeState is 4, 5, or 6.
        const st = this._trade.tradeState ?? 0
        if (st === 4 || st === 5 || st === 6) {
          break
        }
        const offeredGold = (cmd as any).complement ?? cmd.amount ?? 0
        this._trade.selfGold = Math.max(0, Math.floor(Number(offeredGold) || 0))
        this._trade.selfAccepted = false
      } else if (buttonId === ClickButtonId.TradeCancel) {
        // D2Client.dll 0x6FB09650 (0x6FB0967B..0x6FB09695): when gTradeState != 7, set cancel-pending
        // flag [0x6FBC77F8]=1, snapshot GetTickCount() into [0x6FBC77F4] (30s timeout in 0x6FB09830),
        // and transition tradeState=7 without destroying the trade view before S2C 0x77 0x0C arrives.
        this._trade.pendingModal = null
        if (this._trade.tradeState !== 7) {
          this._trade.cancelPending = true
          this._trade.cancelStartedAtMs = Date.now()
          this._trade.tradeState = 7
        }
      }
      break
    }
    case 'Resurrect':
      this._pendingMeleeAttack = null
      break
    case 'WaypointGo':
      this._waypointOpen = false
      this._waypointUnitId = null
      break
    case 'SelectSkill': {
      const selSkill = cmd.skill ?? 0
      if (selSkill > 0 && this._self.skillEntries.has(selSkill)) {
        const entry = this._self.skillEntries.get(selSkill)!
        const eff = (entry.baseLevel ?? entry.level ?? 0) + (entry.bonus ?? 0)
        const charges = Math.max(
          this._self.skillCharges.get(selSkill) ?? 0,
          this._self.skillQuantities.get(selSkill) ?? 0,
        )
        if (eff <= 0 && charges <= 0 && (cmd.itemId === undefined || cmd.itemId === 0xffffffff)) {
          break
        }
      }
      if (cmd.hand === 'left') {
        this._self.leftSkill = selSkill
        this._self.leftSkillItemId = cmd.itemId
      } else {
        this._self.rightSkill = selSkill
        this._self.rightSkillItemId = cmd.itemId
        this.syncSelfRightHandAuraState(selSkill)
      }
      break
    }
    case 'AssignSkillHotkey': {
      this.assignSkillHotkey(cmd.slot, cmd.hand, cmd.skill, cmd.itemId)
      break
    }
    case 'RunToggle': {
      this._self.runMode = cmd.run
      break
    }
    case 'Move':
    case 'WalkToLocation':
    case 'RunToLocation':
    case 'MoveToUnit':
    case 'WalkToTarget':
    case 'RunToTarget': {
      this._pendingMeleeAttack = null
      this._pendingQuestObjectInteract = null
      const isWalk =
        isSelfStaminaExhausted(this) ||
        cmd.type === 'WalkToLocation' ||
        cmd.type === 'WalkToTarget' ||
        (cmd.type === 'Move' && cmd.run === false) ||
        (cmd.type === 'MoveToUnit' && cmd.run === false)
      const nextMode = isWalk ? (isTownLevel(this.areaId) ? 6 : 2) : 3
      if (this.selfId !== 0) {
        const selfUnit = this.getUnit('player', this.selfId)
        if (selfUnit) {
          this.clearUnitCastState(selfUnit)
          selfUnit.moveMode = isWalk ? 'walk' : 'run'
          if (!selfUnit.dead) {
            selfUnit.mode = nextMode
          }
        }
      }
      if (!this._self.isDead) {
        this._self.mode = nextMode
        this._self.moving = true
      }
      this._self.castState = undefined
      break
    }
    case 'SkillAt':
    case 'CastLeftSkillOnLocation':
    case 'CastRightSkillOnLocation': {
      this._pendingMeleeAttack = null
      this._pendingQuestObjectInteract = null
      const isRight =
        cmd.type === 'CastRightSkillOnLocation' || (cmd.type === 'SkillAt' && cmd.hand === 'right')
      const hand: 'left' | 'right' = isRight ? 'right' : 'left'
      const fallback = this._pendingSkillFallback0x6FAC9030
      this._pendingSkillFallback0x6FAC9030 = null
      const useFallback = fallback !== null && fallback.hand === hand
      const skillId = useFallback ? fallback.skillId : isRight ? this._self.rightSkill : this._self.leftSkill
      const isFromItem = useFallback ? fallback.itemGuid !== 0xffffffff : this.isSelectedSkillFromItem(isRight)
      if (isTownLevel(this.areaId) && !isSkillAllowedInTown(skillId)) {
        break
      }
      const targetX = cmd.type === 'SkillAt' ? cmd.at.x : cmd.x
      const targetY = cmd.type === 'SkillAt' ? cmd.at.y : cmd.y
      const now = this.resolveEventNowMs(nowMs)
      if (this.selfId !== 0) {
        const selfUnit = this.ensureUnit('player', this.selfId)
        // D2Client.dll 0x6FACA13B..0x6FACA150 (SendSkillPacket): increment player base stat 0x148 (328) on every skill packet sent.
        const nextSkillSeq = ((selfUnit.stats.get(328) ?? 0) + 1) | 0
        selfUnit.stats.set(328, nextSkillSeq)
        this._self.stats.set(328, nextSkillSeq)
        if (selfXOverride !== undefined && selfYOverride !== undefined) {
          selfUnit.x = selfXOverride
          selfUnit.y = selfYOverride
          this._self.x = selfXOverride
          this._self.y = selfYOverride
        }
        // A location cast has no target unit (CltDo18 0x6FAC5C40 reads it via 0x6FB55F70: none → mode 2).
        selfUnit.targetUnit = undefined
        const isBusyActiveCast =
          selfUnit.castState &&
          selfUnit.castState.skillId === skillId &&
          now < selfUnit.castState.untilMs
        if (!isBusyActiveCast) {
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          this.applySkillCastToUnit(selfUnit, skillId, targetX, targetY, 1, true, nowMs, isFromItem)
        } else if ((skillId === 41 || skillId === 230) && selfUnit.castState) {
          // 1.13c continuous channeling skills (#41 Inferno, #230 Arctic Blast):
          // Sustain the active channel and aim toward the cursor without restarting wind-up frames.
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          selfUnit.castState.targetX = targetX
          selfUnit.castState.targetY = targetY
          selfUnit.castState.untilMs = Math.max(selfUnit.castState.untilMs, now + 240)
          selfUnit.castState.durationMs = Math.max(
            selfUnit.castState.durationMs ?? 0,
            (selfUnit.castState.elapsedMs ?? 0) + 240,
          )
          selfUnit.modeUntilMs = selfUnit.castState.untilMs
          selfUnit.modeDurationMs = selfUnit.castState.durationMs
          selfUnit.faceToward(targetX, targetY, false)
          this._self.castState = selfUnit.castState
        }
      } else {
        this._lastLocalCastSkillId = skillId
        this._lastLocalCastAtMs = now
      }
      break
    }
    case 'SkillOn':
    case 'CastLeftSkillOnTarget':
    case 'CastRightSkillOnTarget': {
      this._pendingQuestObjectInteract = null
      const isRight =
        cmd.type === 'CastRightSkillOnTarget' || (cmd.type === 'SkillOn' && cmd.hand === 'right')
      const hand: 'left' | 'right' = isRight ? 'right' : 'left'
      const fallback = this._pendingSkillFallback0x6FAC9030
      this._pendingSkillFallback0x6FAC9030 = null
      const useFallback = fallback !== null && fallback.hand === hand
      const skillId = useFallback ? fallback.skillId : isRight ? this._self.rightSkill : this._self.leftSkill
      const isFromItem = useFallback ? fallback.itemGuid !== 0xffffffff : this.isSelectedSkillFromItem(isRight)
      if (isTownLevel(this.areaId) && !isSkillAllowedInTown(skillId)) {
        break
      }
      if (this.selfId !== 0) {
        const selfUnitSeq = this.ensureUnit('player', this.selfId)
        const nextSkillSeq = ((selfUnitSeq.stats.get(328) ?? 0) + 1) | 0
        selfUnitSeq.stats.set(328, nextSkillSeq)
        this._self.stats.set(328, nextSkillSeq)
      }
      const isShift = cmd.type === 'SkillOn' && cmd.shift === true
      const targetRef: UnitRef =
        cmd.type === 'SkillOn' ? cmd.target : { unitType: cmd.unitKind, id: cmd.unitId }
      const targetUnit = this.getUnit(targetRef.unitType, targetRef.id)
      const targetX = targetUnit?.x ?? this._self.x
      const targetY = targetUnit?.y ?? this._self.y
      const now = this.resolveEventNowMs(nowMs)

      // 1.13c sub_6FC836D0 (D2Game/src/PLAYER/PlrMsg.cpp:1018-1033):
      // When casting an unshifted melee skill (D2Common_11016 == 1) on a target unit that is
      // outside UNITS_IsInMeleeRange, the player walks/runs toward the target first and only
      // enters the attack animation once within melee range (sub_6FC7F780).
      if (
        !isShift &&
        targetUnit !== undefined &&
        (targetUnit.x !== 0 || targetUnit.y !== 0) &&
        this.isSelfMeleeSkill(skillId) &&
        !this.isTargetInSelfMeleeRange(targetUnit, selfXOverride, selfYOverride)
      ) {
        const existingPending = this._pendingMeleeAttack
        if (
          !existingPending ||
          existingPending.skillId !== skillId ||
          existingPending.hand !== hand ||
          existingPending.target.unitType !== targetRef.unitType ||
          existingPending.target.id !== targetRef.id
        ) {
          this._pendingMeleeAttack = {
            skillId,
            hand,
            target: targetRef,
            startedAtMs: now,
          }
        }
        if (this.selfId !== 0) {
          const selfUnit = this.ensureUnit('player', this.selfId)
          this.clearUnitCastState(selfUnit)
          this._self.castState = undefined
          selfUnit.targetUnit = targetRef
          if (selfXOverride !== undefined && selfYOverride !== undefined) {
            selfUnit.x = selfXOverride
            selfUnit.y = selfYOverride
            this._self.x = selfXOverride
            this._self.y = selfYOverride
          }
          if (!this.skipSelfTurnStep) {
            selfUnit.targetX = targetUnit.x
            selfUnit.targetY = targetUnit.y
          }
          selfUnit.faceToward(targetUnit.x, targetUnit.y, false)
          const inTown = isTownLevel(this.areaId)
          const isWalk = inTown || isSelfStaminaExhausted(this) || selfUnit.moveMode === 'walk'
          selfUnit.moveMode = isWalk ? 'walk' : 'run'
          if (!selfUnit.dead) {
            selfUnit.mode = isWalk ? (inTown ? 6 : 2) : 3
          }
        }
        break
      }

      this._pendingMeleeAttack = null
      if (this.selfId !== 0) {
        const selfUnit = this.ensureUnit('player', this.selfId)
        if (selfXOverride !== undefined && selfYOverride !== undefined) {
          selfUnit.x = selfXOverride
          selfUnit.y = selfYOverride
          this._self.x = selfXOverride
          this._self.y = selfYOverride
        }
        selfUnit.targetUnit = targetRef
        const isBusyActiveCast =
          selfUnit.castState &&
          selfUnit.castState.skillId === skillId &&
          now < selfUnit.castState.untilMs
        if (!isBusyActiveCast) {
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          this.applySkillCastToUnit(selfUnit, skillId, targetX, targetY, 1, true, nowMs, isFromItem)
        } else if ((skillId === 41 || skillId === 230) && selfUnit.castState) {
          this._lastLocalCastSkillId = skillId
          this._lastLocalCastAtMs = now
          selfUnit.castState.targetX = targetX
          selfUnit.castState.targetY = targetY
          selfUnit.castState.untilMs = Math.max(selfUnit.castState.untilMs, now + 240)
          selfUnit.castState.durationMs = Math.max(
            selfUnit.castState.durationMs ?? 0,
            (selfUnit.castState.elapsedMs ?? 0) + 240,
          )
          selfUnit.modeUntilMs = selfUnit.castState.untilMs
          selfUnit.modeDurationMs = selfUnit.castState.durationMs
          selfUnit.faceToward(targetX, targetY, false)
          this._self.castState = selfUnit.castState
        }
      } else {
        this._lastLocalCastSkillId = skillId
        this._lastLocalCastAtMs = now
      }
      break
    }
    case 'BeltRemove': {
      this._pendingBeltPickupItemIds.add(cmd.itemId >>> 0)
      break
    }
    case 'BeltUse': {
      this._pendingBeltPickupItemIds.delete(cmd.itemId >>> 0)
      break
    }
    case 'NpcBuy': {
      // D2Client.dll 0x6faf7039: normal NPC shop send stamps [0x6fbd2309] only (not abort globals [0x6fbd2301/05]).
      const tNow = this.resolveEventNowMs(nowMs)
      this._npcShopLastSendMs = tNow
      this.armNpcTransactionWait113c(nowMs)
      // 0x32 with the gamble bit: the next unidentified item the server places into the inventory is the
      // purchased one (D2Game `dwBoughtItemId`), which 0x37 IdentifyFromGamble then identifies (#1006).
      if (cmd.gamble) this._pendingGambleBuyCount = (this._pendingGambleBuyCount ?? 0) + 1
      break
    }
    case 'NpcSell': {
      // D2Client.dll 0x6faf7039: normal send stamps [0x6fbd2309] only.
      // Only the missing-item abort path (0x6faf6fd5 -> 0x6faf71b6..0x6faf71d6) writes [0x6fbd2301]
      // and increments [0x6fbd2305] (unexpected cursor desync 0x6faf8542 uses world.noteNpcShopTxAbort).
      const tNow = this.resolveEventNowMs(nowMs)
      this._npcShopLastSendMs = tNow
      const sellItemId = cmd.itemId >>> 0
      const hasItem =
        findWorldItemById(this._containers, sellItemId, this) !== undefined ||
        this.getUnit('item', sellItemId) !== undefined
      if (!hasItem) {
        this.noteNpcShopTxAbort(tNow)
      } else {
        this.armNpcTransactionWait113c(nowMs)
      }
      break
    }
    case 'NpcGamble':
    case 'NpcRepairItem':
    case 'NpcRepairAll':
    case 'NpcIdentifyAll':
    case 'NpcResurrectMerc':
    case 'MercResurrect':
    case 'HireMerc':
    case 'MercHire': {
      this.armNpcTransactionWait113c(nowMs)
      break
    }
    case 'OverheadChat': {
      const resolvedSelfId = this.selfId || (this.getUnit('player', 1) ? 1 : 0)
      if (resolvedSelfId !== 0) {
        const selfUnit = this.ensureUnit('player', resolvedSelfId)
        const cleaned = cmd.text.trim()
        if (cleaned.length > 0) {
          const tNow = this.resolveEventNowMs(nowMs)
          const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cleaned))
          selfUnit.overheadText = cleaned
          selfUnit.overheadExpireMs = tNow + ttlMs
          ;(selfUnit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
          selfUnit.overheadColor = 0
        } else {
          selfUnit.overheadText = undefined
          selfUnit.overheadExpireMs = undefined
          selfUnit.overheadColor = undefined
        }
      }
      break
    }
    case 'Chat': {
      if (cmd.whisperTo && cmd.whisperTo.trim()) {
        this.recordOutgoingWhisperTarget(cmd.whisperTo)
      }
      break
    }
    default:
      break
  }
}

/**
 * 1.13c `D2Client.dll` (`0x6FB5C560` / `0x6FB5CE00` / `0x6FB22530` -> `D2Common #10819`):
 * Synchronizes active monster states (`STATE_FREEZE = 1`, `STATE_COLD = 11`, `STATE_HOLYWINDCOLD = 44`,
 * `STATE_DECREPIFY = 60`, ...) and state-list speed stats (`stat 67` `velocitypercent`, `stat 68`
 * `attackrate`, `stat 69` `other_animrate`, `stat 93/96/99/102/105`) onto `NpcMotionUnit` and
 * recalculates `wAnimSpeed` and `dwVelocity` via `#10819`.
 */
function syncMonsterNpcMotionState113c(world: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.unitType !== 'monster') return
  const npcUnit = world.npcMotion.getUnit(unit.id)
  if (!npcUnit) return
  npcUnit.states.clear()
  for (const st of unit.states.values()) {
    npcUnit.states.add(st)
  }
  const base67 = unit.stats.has(67) ? unit.stats.getBase(67) : (unit.velocityPercent ?? 75)
  const base68 = unit.stats.has(68) ? unit.stats.getBase(68) : 100
  const base69 = unit.stats.has(69) ? unit.stats.getBase(69) : 100
  let delta67 = unit.stats.get(67) - unit.stats.getBase(67)
  let delta68 = unit.stats.get(68) - unit.stats.getBase(68)
  let delta69 = unit.stats.get(69) - unit.stats.getBase(69)
  if (unit.states.has(11) && unit.stats.getStateStats(11) === undefined) {
    delta67 -= 50
    delta68 -= 50
    delta69 -= 50
  }
  if (unit.states.has(44) && unit.stats.getStateStats(44) === undefined) {
    delta67 -= 35
    delta68 -= 35
    delta69 -= 35
  }
  if (unit.states.has(60) && unit.stats.getStateStats(60) === undefined) {
    delta67 -= 50
    delta68 -= 50
    delta69 -= 50
  }
  npcUnit.stat67 = base67 + delta67
  npcUnit.stat68 = base68 + delta68
  npcUnit.stat69 = base69 + delta69
  npcUnit.stat93 = unit.stats.get(93)
  npcUnit.stat96 = unit.stats.get(96)
  npcUnit.stat99 = unit.stats.get(99)
  npcUnit.stat102 = unit.stats.get(102)
  npcUnit.stat105 = unit.stats.get(105)
  world.npcMotion.updateAnimRateAndVelocity10819(npcUnit)
  if (npcUnit.wAnimSpeed > 0) {
    unit.animStepSpeed256 = npcUnit.wAnimSpeed
  }
}

export function applyWorldEventImpl(this: ClientWorldInternal, rawEv: ServerEvent | Record<string, any>, nowMs?: number): void {
  if (!rawEv || typeof rawEv !== 'object') return
  if (nowMs !== undefined && Number.isFinite(nowMs)) {
    this._clockMs = nowMs
    this._clockExplicit = true
    this._timeMs = nowMs
  }
  let ev: any = rawEv
  if (ev.type === 'ActDataLoaded') {
    const area = ev.townAreaId ?? ev.areaId
    if (area === undefined || area === null) {
      throw new Error('ActDataLoaded missing areaId')
    }
    ev = {
      type: 'LoadAct',
      act: Number(ev.act ?? 0),
      mapSeed: Number(ev.mapSeed ?? 0) >>> 0,
      areaId: Number(area),
      objectSeed: Number(ev.unknown ?? 0) >>> 0,
    }
  } else if (ev.type === 'PlayerAssign' || ev.type === 'AssignPlayer' || ev.type === 'EntitySpawn' || ev.type === 'MonsterSpawned') {
    const rawId = ev.unitId ?? ev.id
    if (rawId === undefined || rawId === null) {
      throw new Error(`${ev.type} missing unitId`)
    }
    const isPlayerEv = ev.type === 'PlayerAssign' || ev.type === 'AssignPlayer'
    const uType =
      isPlayerEv
        ? 'player'
        : ev.type === 'MonsterSpawned'
          ? 'monster'
          : unitTypeFromId(ev.unitType ?? 1)
    const uId = Number(rawId)
    const lifePct = ev.hpRatio !== undefined
      ? Math.round(Number(ev.hpRatio))
      : ev.maxHp
        ? Math.round((Number(ev.hp ?? ev.maxHp) / Number(ev.maxHp)) * 128)
        : 128
    const defaultMode =
      uType === 'monster'
        ? lifePct <= 0
          ? 12
          : 1
        : uType === 'player'
          ? 1
          : 0
    const rawSpawnClassId = ev.classId !== undefined ? Number(ev.classId) : -1
    ev = {
      type: 'UnitAssign',
      classId: rawSpawnClassId >= 0 ? rawSpawnClassId : 0,
      isSelf:
        uType === 'player' &&
        (this.selfId !== 0 ? this.selfId === uId : (isPlayerEv || ev.isSelf === true)),
      unit: {
        unitType: uType,
        id: uId,
        classId: rawSpawnClassId,
        name: ev.name ?? ev.code,
        x: Number(ev.x ?? 0),
        y: Number(ev.y ?? 0),
        ...(ev.direction !== undefined ? { direction: Number(ev.direction) } : {}),
        lifePct,
        mode: ev.mode !== undefined ? Number(ev.mode) : defaultMode,
        ...(ev.monUMods !== undefined
          ? { monUMods: ev.monUMods }
          : Array.isArray(ev.modifiers)
            ? { monUMods: resolveMonsterUModIds(ev.modifiers) }
            : {}),
        ...(ev.isMinion !== undefined
          ? { isMinion: Boolean(ev.isMinion) }
          : ev.rank === 'minion'
            ? { isMinion: true }
            : {}),
        ...(ev.tempSummonExpireTick !== undefined
          ? { tempSummonExpireTick: Number(ev.tempSummonExpireTick) }
          : {}),
      },
    }
  } else if (ev.type === 'ReassignPlayer') {
    ev = {
      type: 'UnitReassign',
      unitType: unitTypeFromId(ev.unitType ?? 0),
      id: Number(ev.unitId ?? ev.id ?? 0),
      at: ev.at ?? { x: Number(ev.x ?? 0), y: Number(ev.y ?? 0) },
      snap: Boolean(ev.snap ?? ev.true ?? false),
    }
  } else if (ev.type === 'EntityRemove') {
    ev = {
      type: 'UnitRemove',
      unitType: unitTypeFromId(ev.unitType ?? 1),
      id: Number(ev.unitId ?? ev.id ?? 0),
    }
  } else if (ev.type === 'UnitMove') {
    const evAny = ev as any
    const rawUnitType = evAny.unitType ?? evAny.unit?.unitType
    const uType = typeof rawUnitType === 'number' ? unitTypeFromId(rawUnitType) : (rawUnitType ?? 'player')
    const uId = Number(evAny.id ?? evAny.unitId ?? evAny.unit?.id ?? 0)
    const hasFrom = evAny.from !== undefined || evAny.currentX !== undefined
    const from = hasFrom
      ? {
          x: Number(evAny.from?.x ?? evAny.currentX ?? 0),
          y: Number(evAny.from?.y ?? evAny.currentY ?? 0),
        }
      : undefined
    const toX = Number(evAny.to?.x ?? evAny.targetX ?? evAny.x ?? (from ? from.x : 0))
    const toY = Number(evAny.to?.y ?? evAny.targetY ?? evAny.y ?? (from ? from.y : 0))
    ev = {
      type: 'UnitMove',
      unitType: uType,
      id: uId,
      mode: evAny.mode ?? evAny.moveMode ?? 'walk',
      ...(evAny.source !== undefined ? { source: evAny.source } : {}),
      ...(evAny.moveType !== undefined ? { moveType: Number(evAny.moveType) } : {}),
      ...(evAny.hitClass !== undefined ? { hitClass: Number(evAny.hitClass) } : {}),
      ...(evAny.rawTargetType !== undefined ? { rawTargetType: Number(evAny.rawTargetType) } : {}),
      ...(evAny.rawTargetId !== undefined ? { rawTargetId: Number(evAny.rawTargetId) } : {}),
      ...(from ? { from } : {}),
      to: {
        x: toX,
        y: toY,
      },
      ...(evAny.target ? { target: evAny.target } : {}),
      ...(evAny.velocityPercent !== undefined ? { velocityPercent: Number(evAny.velocityPercent) } : {}),
      ...(evAny.pathType !== undefined ? { pathType: Number(evAny.pathType) } : {}),
      ...(evAny.npc !== undefined ? { npc: evAny.npc } : {}),
      ...(evAny.deferToUnitQueue113c === true ? { deferToUnitQueue113c: true } : {}),
    }
  } else if (ev.type === 'CastAtCoord') {
    ev = {
      type: 'SkillCast',
      caster: ev.caster ?? ev.unit ?? { unitType: ev.unitType ?? 0, id: Number(ev.unitId ?? ev.id ?? (this.selfId || 1)) },
      skill: Number(ev.skill ?? ev.skillId ?? 0),
      level: Number(ev.level ?? 1),
      target: ev.at ?? ev.target ?? {
        x: Number(ev.targetX ?? ev.x ?? 0),
        y: Number(ev.targetY ?? ev.y ?? 0),
      },
    }
  } else if (ev.type === 'CastOnUnit') {
    ev = {
      type: 'SkillCast',
      caster: ev.caster ?? ev.unit ?? { unitType: ev.unitType ?? 0, id: Number(ev.unitId ?? ev.id ?? (this.selfId || 1)) },
      skill: Number(ev.skill ?? ev.skillId ?? 0),
      level: Number(ev.level ?? 1),
      target: ev.target ?? {
        unitType: ev.targetType ?? ev.targetUnitType ?? 1,
        id: Number(ev.targetId ?? ev.targetUnitId ?? 0),
      },
    }
  } else if (ev.type === 'ChatMessage') {
    ev = {
      type: 'Chat',
      kind: 'say',
      from: ev.speaker ?? ev.from ?? 'Server',
      text: String(ev.text ?? ''),
    }
  } else if (ev.type === 'LifeManaPotUpdate' || ev.type === 'PlayerLifeManaChange') {
    ev = {
      type: 'LifeMana',
      life: Number(ev.life ?? 0),
      mana: Number(ev.mana ?? 0),
      stamina: Number(ev.stamina ?? 0),
      ...(ev.lifeRegen !== undefined ? { lifeRegen: Number(ev.lifeRegen) } : {}),
      ...(ev.manaRegen !== undefined ? { manaRegen: Number(ev.manaRegen) } : {}),
      at: ev.at ?? { x: Number(ev.x ?? 0), y: Number(ev.y ?? 0) },
    }
  } else if (ev.type === 'StatChange' || ev.type === 'UnitStatUpdate') {
    ev = {
      type: 'StatSet',
      ...(ev.source !== undefined ? { source: ev.source } : {}),
      ...(ev.unit
        ? { unit: ev.unit }
        : ev.unitType !== undefined && ev.unitId !== undefined
          ? { unit: { unitType: unitTypeFromId(ev.unitType), id: Number(ev.unitId) } }
          : {}),
      stat: Number(ev.stat ?? ev.statId ?? 0),
      value: Number(ev.value ?? 0),
      param: Number(ev.param ?? 0),
      ...(ev.flag !== undefined ? { flag: Number(ev.flag) } : {}),
    }
  } else if (ev.type === 'UnitState') {
    const uRef = ev.unit ?? {
      unitType: unitTypeFromId(ev.unitType ?? 0),
      id: Number(ev.unitId ?? (this.selfId || 1)),
    }
    if (ev.active === false) {
      ev = {
        type: 'StateEnd',
        unit: uRef,
        state: Number(ev.stateId ?? ev.state ?? 0),
      }
    } else {
      ev = {
        type: 'StateSet',
        unit: uRef,
        state: Number(ev.stateId ?? ev.state ?? 0),
        ...(Array.isArray(ev.stats) ? { stats: ev.stats } : {}),
      }
    }
  } else if (ev.type === 'SkillUpdate') {
    const baseLevel = Number(ev.baseLevel ?? ev.level ?? 0)
    const bonus = Number(ev.bonusLevel ?? ev.bonus ?? 0)
    ev = {
      type: 'SkillList',
      unitId: Number(ev.unitId ?? this.selfId),
      skills: [
        {
          skillId: Number(ev.skillId ?? ev.skill ?? 0),
          skill: Number(ev.skillId ?? ev.skill ?? 0),
          level: baseLevel + bonus,
          baseLevel,
          bonus,
        },
      ],
    }
  } else if (ev.type === 'MercStatChange') {
    ev = {
      type: 'Merc',
      kind: 'stat',
      mercId: Number(ev.mercId ?? 0),
      stat: Number(ev.statId ?? ev.stat ?? 0),
      value: Number(ev.value ?? 0),
    }
  } else if (ev.type === 'Damage') {
    const isPlayerTarget = unitTypeFromId(ev.unitType ?? 1) === 'player'
    ev = {
      type: 'UnitMode',
      unitType: ev.unitType ?? 1,
      id: Number(ev.unitId ?? ev.id ?? 0),
      mode: Number(ev.mode ?? (ev.lifePct === 0 ? (isPlayerTarget ? 17 : 12) : (isPlayerTarget ? 4 : 3))),
      lifePct: Number(ev.lifePct ?? 0),
    }
  } else if (ev.type === 'UnitUseSkillOnTarget' || ev.type === 'UnitUseSkill') {
    this.emitSkillCastSound({
      skillId: Number(ev.skill ?? ev.skillId ?? 0),
      charclass: ev.charclass,
      x: ev.x !== undefined ? Number(ev.x) : undefined,
      y: ev.y !== undefined ? Number(ev.y) : undefined,
      unitId: ev.unitId !== undefined ? Number(ev.unitId) : undefined,
    })
    return
  } else if (ev.type === 'MissileImpact') {
    this.emitMissileImpactSound({
      missileId: ev.missileId,
      entityId: ev.entityId !== undefined ? Number(ev.entityId) : undefined,
      x: ev.x !== undefined ? Number(ev.x) : undefined,
      y: ev.y !== undefined ? Number(ev.y) : undefined,
      prog: ev.prog,
    })
    return
  } else if (ev.type === 'AssignNpc') {
    const uId = Number(ev.unitId ?? ev.id ?? 0)
    if (uId > 0) {
      this._deadSoundUnitIds.delete(uId)
    }
    const rawNpcClassId = ev.classId !== undefined ? Number(ev.classId) : -1
    ev = {
      type: 'UnitAssign',
      classId: rawNpcClassId >= 0 ? rawNpcClassId : 0,
      isSelf: false,
      unit: {
        unitType: 'monster',
        id: uId,
        classId: rawNpcClassId,
        x: Number(ev.x ?? 0),
        y: Number(ev.y ?? 0),
        lifePct: ev.life !== undefined && Number(ev.life) <= 0 ? 0 : 128,
        mode: ev.life !== undefined && Number(ev.life) <= 0 ? 12 : 1,
      },
    }
  } else if (ev.type === 'NpcState') {
    const uId = Number(ev.unitId ?? ev.id ?? 0)
    const state = Number(ev.state ?? ev.mode ?? 0)
    const existing = uId > 0 ? this.getUnit('monster', uId) : undefined
    if (state === 0x08 || state === 0x09) {
      this.emitUnitDeathSound({
        unitType: 1,
        unitId: uId,
        classId: existing?.classId ?? (ev.classId !== undefined ? Number(ev.classId) : -1),
        x: ev.x !== undefined ? Number(ev.x) : existing?.x,
        y: ev.y !== undefined ? Number(ev.y) : existing?.y,
      })
    }
    if (existing) {
      const wasDead = existing.dead
      existing.mode = state === 0x08 || state === 0x09 ? 12 : state
      if (ev.x !== undefined) existing.x = Number(ev.x)
      if (ev.y !== undefined) existing.y = Number(ev.y)
      if (state === 0x08 || state === 0x09 || (ev.life !== undefined && Number(ev.life) <= 0)) {
        existing.lifePct = 0
      }
      if (!wasDead && existing.dead) {
        existing.diedAtMs = this._timeMs
      }
      if (existing.mode === 12) {
        clearClientMonsterDeadModeOverlays113c(existing)
      }
    }
    return
  }

  switch (ev.type) {
    case 'GameLoading':
      // S2C 0x00 (D2Client.dll 0x6fb5c520): shared bare `ret` no-op; does NOT mutate loading flags.
      break

    case 'GameLogonSuccess':
      // S2C 0x02 (D2Client.dll 0x6fb5c4f0): sends C2S 0x6B in session layer and increments counters [0x6fbcc4e0]/[0x6fbcc4e8];
      // does NOT mutate loading flags.
      this._gameLogonSuccessCount++
      break

    case 'CompressionInfo':
      // S2C 0xAF (D2Client.dll 0x6fb5d450 -> 0x6fb5d46a): sets connection flag [0x6fbcc39c] = 1;
      // does NOT mutate loading flags.
      this._serverConnected = true
      this._compressionMode = ev.compressionMode & 0xff
      break

    case 'GameLogonAck':
      if (ev.difficulty === 0 || ev.difficulty === 1 || ev.difficulty === 2) {
        this.difficulty = ev.difficulty
      }
      break

    case 'GameFlags':
      // S2C 0x01 (D2Client.dll 0x6fb5fa90): writes difficulty [0x6fbcc390], expansion [0x6fbc9854],
      // ladder [0x6fbc9858], raw 32-bit arenaFlags [0x6fb9264c], then tail-calls InitUI (0x6fb73540).
      this.difficulty = ev.difficulty
      this.hardcore = ev.hardcore
      this.expansion = ev.expansion
      // D2Client.dll 0x6FACDAAC..0x6FACDABB: the Quest Log act-5 guard needs both the client
      // capability (call at 0x6FACDAAC) and this game flag ([0x6FBC9854]).
      this._questLog.expansion = this.clientExpansion && ev.expansion
      this.ladder = ev.ladder
      this.arenaFlags = (ev.arenaFlags ?? (ev.hardcore ? 0x0800 : 0)) >>> 0
      this._gameFlagsInitUiSeq++
      break

    case 'LoadAct': {
      this._deadSoundUnitIds.clear()
      const prevAreaId = this.areaId
      if (prevAreaId !== 0 && prevAreaId !== ev.areaId) {
        this._waypointOpen = false
        this._waypointUnitId = null
        this.pruneNonSelfUnitsOnAreaTransition()
      }
      this.act = ev.act
      this.mapSeed = ev.mapSeed >>> 0
      this.areaId = ev.areaId
      this._hasLoadedAct = true
      if (this.selfId !== 0 && this._units.has(makeUnitKey('player', this.selfId))) {
        const portalBit = getPortalLevelBit113c(ev.areaId)
        if (portalBit !== 0) {
          this._self.portalFlags = (this._self.portalFlags | portalBit) >>> 0
        }
      }
      if (this._questLog.pendingEclipse) {
        // D2Client.dll 0x6faf3fd6..0x6faf401f: apply deferred Tainted Sun eclipse ([0x6fbcc400])
        // only when loading Act II (`cmp bl, 0x1`), while unconditionally clearing the flag on any LoadAct.
        this._questLog.pendingEclipse = false
        if ((ev.act & 0xff) === 1) {
          this._environmentState = { cycleIndex: 5, ticks: 0, eclipse: true }
          this._environmentOverrideSeq++
        }
      }
      this._collisionRevision++
      if (ev.objectSeed !== undefined) {
        this.objectSeed = ev.objectSeed >>> 0
      }
      this._awaitingArtisanConfirmNpcId = null
      this._pendingQuestObjectInteract = null
      this._itemAcceptState = 0
      this._inventoryMode = 0
      this._pre0x28WantsInteractUnitId = null
      this._standaloneObjectBanner = null
      this._objectSpeechDialog = null
      this._npcInteraction = {
        npcId: null,
        window: 'none',
        activeWindow: 'none',
        stashOpen: false,
        cubeOpen: false,
      }
      this._s2cReplayShopOpen = false
      this._containers.clearShop()
      if (!this._isSelfDead || this._self.maxLife === 0 || this._self.life > 0 || this._self.stats.get(6) > 0) {
        this._isSelfDead = false
        this._self.isDead = false
        if (this.selfId !== 0) {
          const selfUnit = this._units.get(makeUnitKey('player', this.selfId))
          if (selfUnit) {
            if (selfUnit.lifePct <= 0) {
              selfUnit.lifePct =
                this._self.maxLife > 0 && this._self.life > 0
                  ? Math.max(1, Math.round((this._self.life / this._self.maxLife) * 128))
                  : 128
            }
            if (
              isTownLevel(this.areaId) ||
              selfUnit.mode === 0 ||
              selfUnit.mode === 17 ||
              selfUnit.mode === 10
            ) {
              selfUnit.mode = isTownLevel(this.areaId) ? 5 : 1
              clearUnitDeadFlag0x6FB56210(selfUnit)
            } else if ((selfUnit.flags & 0x10000) !== 0) {
              clearUnitDeadFlag0x6FB56210(selfUnit)
            }
            this._self.mode = selfUnit.mode
          }
        }
      }
      this.syncPlayerTownModes()
      break
    }

    case 'LoadComplete':
      // S2C 0x04 LoadDone (D2Client.dll 0x6fb5dfe0): [0x6fbcc3a0]=1, [0x6fbcc3a8]=0, gfx refresh (0x6fb1d1c0),
      // and zero pPlayerData+0x150..+0x15C pending interaction/queued skill fields.
      this.loading = false
      this._unloading = false
      this._unloadStartedAtMs = null
      this._loadDoneSeq++
      this._pendingQuestObjectInteract = null
      this._pendingMeleeAttack = null
      break

    case 'EnvironmentSync':
      this._environmentState = {
        cycleIndex: ev.cycleIndex,
        ticks: ev.ticks,
        eclipse: ev.eclipse,
      }
      this._environmentOverrideSeq++
      break

    case 'UnloadComplete':
      // S2C 0x05 UnloadDone (D2Client.dll 0x6fb5cb70): WeatherFree (session layer), [0x6fbcc3a0]=0,
      // [0x6fbcc3a8]=1, record GetTickCount() -> [0x6fbc9884] for 180s act-unload watchdog.
      this.loading = true
      this._unloading = true
      this._hasLoadedAct = false
      this._unloadStartedAtMs = this.resolveEventNowMs(nowMs)
      this._pendingQuestObjectInteract = null
      this._pendingMeleeAttack = null
      this._itemAcceptState = 0
      this._inventoryMode = 0
      this._pre0x28WantsInteractUnitId = null
      this._standaloneObjectBanner = null
      this._objectSpeechDialog = null
      break

    case 'GameLogout':
      this.loading = false
      this._unloading = false
      this._unloadStartedAtMs = null
      this._serverConnected = false
      this._pendingQuestObjectInteract = null
      this._pendingMeleeAttack = null
      if (ev.reason !== undefined) {
        this._lastLogoutReason = ev.reason >>> 0
        this._lastLogoutErrorCode = mapD2gs0xB4ReasonToErrorCode113c(ev.reason)
      }
      break

    case 'CanGoToAct':
      // S2C 0x61 PlayCutscene (D2Client.dll 0x6fb5f940 -> 0x6fb399a0): plays cinematic 0..7,
      // sends C2S 0x48 in L2, and leaves game on index 7; NEVER unlocks act-travel permissions.
      break

    case 'OpenUi': {
      // D2Client.dll 0x6fb5f980 -> 0x6fb50250 (jump table 0x6fb50300):
      // - 0 (0x6fb50264): set mode=0, [0x6fbbb21c]=unitId, open item-accept orifice UI (0x6fb4ff70).
      // - 1 (0x6fb502cf): close item-accept UI ONLY (0x6fb4f9e0); does NOT end NPC interaction.
      // - 4 (0x6fb5027b): set [0x6fbbb214]=2, destroy/null wait widget [0x6fbbb224]=0.
      // - 5 (0x6fb5029e): unconditionally D2Common.#10466(pInv, NULL) clearCursor BEFORE checking extra;
      //                   play sound (extra != 0 ? 5 : 3); then jump to 0x6fb4f9e0 (close UI only).
      // - 6, 7 (0x6fb502d4): close item-accept UI (0x6fb4f9e0) AND end NPC interaction (0x6faf8150).
      const closeItemAcceptOnly0x6FB4F9E0 = () => {
        this._itemAcceptState = 0
        this._awaitingArtisanConfirmNpcId = null
        this._pendingQuestObjectInteract = null
        if (this._inventoryMode === 0x13) {
          this._inventoryMode = 0
        }
        const curW = this._npcInteraction.window
        const curAw = this._npcInteraction.activeWindow ?? curW
        this._npcInteraction = {
          ...this._npcInteraction,
          window: ITEM_ACCEPT_WINDOWS_113C.has(curW) ? 'none' : curW,
          activeWindow: ITEM_ACCEPT_WINDOWS_113C.has(curAw) ? 'none' : curAw,
        }
      }
      if (ev.uiId === 0) {
        this._itemAcceptState = 1
        this._itemAcceptTargetUnitId = ev.unitId >>> 0
        this._inventoryMode = 0x13
        this._pendingQuestObjectInteract = null
        this._npcInteraction = {
          ...this._npcInteraction,
          npcId: ev.unitId > 0 ? ev.unitId : this._npcInteraction.npcId,
          unitType: 2,
          window: 'orifice',
          activeWindow: 'orifice',
        }
      } else if (ev.uiId === 1) {
        closeItemAcceptOnly0x6FB4F9E0()
      } else if (ev.uiId === 4) {
        this._itemAcceptState = 2
        this._awaitingArtisanConfirmNpcId = null
        this._pendingQuestObjectInteract = null
      } else if (ev.uiId === 5) {
        // Unconditionally clear cursor item (D2Common.#10466) before inspecting `extra` (0x6fb5029e..0x6fb502ab).
        this._containers.clearCursor()
        this.pushSoundRequest({ soundId: (ev.extra ?? 0) !== 0 ? 5 : 3 })
        closeItemAcceptOnly0x6FB4F9E0()
      } else if (ev.uiId === 6) {
        // D2Client.dll 0x6FB502D4..0x6FB502D9: S2C 0x58 action 6 unconditionally closes UI 0x0E
        // (0x6FB4F9E0) and ends NPC interaction (0x6FAF8150); never opens an artisan panel.
        this._itemAcceptState = 0
        if (this._inventoryMode === 0x13) this._inventoryMode = 0
        this._awaitingArtisanConfirmNpcId = null
        this._pendingQuestObjectInteract = null
        this._npcInteraction = {
          ...this._npcInteraction,
          npcId: null,
          infoNpcId: null,
          window: 'none',
          activeWindow: 'none',
        }
      } else if (ev.uiId === 7) {
        // D2Client.dll 0x6FB502D4..0x6FB502D9: S2C 0x58 action 7 unconditionally closes UI 0x0E
        // (0x6FB4F9E0) and ends NPC interaction (0x6FAF8150); never opens an artisan panel.
        const refusedBy = this._awaitingArtisanConfirmNpcId === null ? undefined : this.getUnit('monster', this._awaitingArtisanConfirmNpcId)?.classId
        const refusal = refusedBy === undefined ? undefined : ARTISAN_REFUSALS[refusedBy]
        if (refusal !== undefined) addLocalSystemMessageImpl.call(this, refusal, RED_TEXT)
        this._itemAcceptState = 0
        if (this._inventoryMode === 0x13) this._inventoryMode = 0
        this._awaitingArtisanConfirmNpcId = null
        this._pendingQuestObjectInteract = null
        this._npcInteraction = {
          ...this._npcInteraction,
          npcId: null,
          infoNpcId: null,
          window: 'none',
          activeWindow: 'none',
        }
      } else if (ev.uiId === 8) {
        this._itemAcceptState = 1
        this._inventoryMode = 0x13
        this._npcInteraction = {
          ...this._npcInteraction,
          npcId: ev.unitId > 0 ? ev.unitId : this._npcInteraction.npcId,
          window: 'personalize',
          activeWindow: 'personalize',
        }
      }
      break
    }

    case 'RoomReveal':
      this._revealedRooms.add(`${ev.areaId}:${ev.tileX}:${ev.tileY}`)
      if (ev.roomSeed !== undefined) {
        this.setRevealedRoomSeed(
          ev.areaId,
          ev.tileX,
          ev.tileY,
          ev.roomSeed,
          ev.tileX * 5,
          ev.tileY * 5,
          (ev.tileW ?? 8) * 5,
          (ev.tileH ?? 8) * 5,
          true,
        )
      }
      this._revealedAreaIdsCache = null
      this._collisionRevision++
      if (
        ev.areaId > 0 &&
        (this.areaId === 0 || !this.getRevealedAreaIds().includes(this.areaId))
      ) {
        this.areaId = ev.areaId
        this.syncPlayerTownModes()
      } else if (this._self.x !== 0 || this._self.y !== 0) {
        const roomAreaId = this.resolveAreaFromRevealedRooms(this._self.x, this._self.y)
        if (roomAreaId > 0 && roomAreaId !== this.areaId) {
          this.areaId = roomAreaId
          this.syncPlayerTownModes()
        }
      }
      break

    case 'RoomHide': {
      const roomKey = `${ev.areaId}:${ev.tileX}:${ev.tileY}`
      const seededRoom = this._revealedRoomSeeds.get(roomKey)
      this._revealedRooms.delete(roomKey)
      this._revealedRoomSeeds.delete(roomKey)
      this._revealedAreaIdsCache = null
      this._collisionRevision++
      this.pruneUnitsInHiddenRoom(ev.tileX, ev.tileY, seededRoom?.subW, seededRoom?.subH)
      if (this.areaId > 0 && ev.areaId === this.areaId && this._revealedRooms.size > 0) {
        const revealedAreas = this.getRevealedAreaIds()
        if (!revealedAreas.includes(this.areaId)) {
          const roomAreaId =
            this.resolveAreaFromRevealedRooms(this._self.x, this._self.y) ||
            (revealedAreas[0] ?? 0)
          if (roomAreaId > 0 && roomAreaId !== this.areaId) {
            this.areaId = roomAreaId
            this.syncPlayerTownModes()
          }
        }
      }
      break
    }

    case 'UnitAssign': {
      const rawUnitId = (ev as any).id ?? (ev as any).unitId
      const unitPayload =
        ev.unit ??
        (rawUnitId !== undefined && (ev as any).unitType !== undefined
          ? {
              id: rawUnitId,
              unitType: (ev as any).unitType,
              classId: (ev as any).classId !== undefined ? Number((ev as any).classId) : -1,
              name: (ev as any).name,
              x: (ev as any).x ?? 0,
              y: (ev as any).y ?? 0,
              mode: (ev as any).mode,
              direction: (ev as any).direction,
              lifePct: (ev as any).lifePct,
            }
          : null)
      if (!unitPayload) {
        throw new Error('UnitAssign missing unit payload')
      }
      // S2C 0x0B GameHandshake (D2Client.dll 0x6fb5d6e0): strictly looks up an existing client unit
      // (returns without creating a phantom unit on miss), clears path direction (#10706(pPath, 0)),
      // writes controlled classId [0x6fbc991c] and gpPlayer [0x6fbcbbfc] (supporting control transfer
      // when selfId !== 0 and non-player unitTypes), and leaves unit.mode untouched.
      if (ev.source === 0x0b) {
        const existing = this.getUnit(unitPayload.unitType, unitPayload.id)
        if (!existing) {
          break
        }
        const switching =
          (this._controlledUnit !== null &&
            (this._controlledUnit.unitType !== existing.unitType ||
              this._controlledUnit.id !== existing.id)) ||
          (this.selfId !== 0 && this.selfId !== existing.id)
        if (this._controlledUnit !== null || this.selfId !== 0) {
          // 0x6fb5d70d -> 0x6fb70250 (UI_ShutdownOnGameLeave): detach previous controlled unit UI/trade/wait state.
          this._waitingForSkillUpdate = false
          if (switching) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
            // 0x6FB702B8 -> 0x6FB09740 (Trade_CloseAndCleanup) & UI panel teardown on controlled-unit detach.
            this._trade.active = false
            this._trade.panelOpen = false
            this._trade.tradeState = 0
            this._trade.pendingModal = null
            this._trade.selfAccepted = false
            this._trade.partnerAccepted = false
            this._trade.acceptDisabled = false
            this._trade.selfGold = 0
            this._trade.partnerGold = 0
            this._containers.clearTrade()
            this._containers.clearShop()
            this._inventoryMode = 0
            this._waypointOpen = false
            this._waypointUnitId = null
            if (this._npcInteraction.npcId !== null) {
              this.npcMotion.setNpcInteractionLock(this._npcInteraction.npcId, false)
            }
            this._npcInteraction = {
              npcId: null,
              unitType: undefined,
              window: 'none',
              activeWindow: 'none',
              stashOpen: false,
              cubeOpen: false,
            }
          }
        }
        // 0x6fb5d712..0x6fb5d718: D2Common.#10706(pUnit->pPath, 0) resets unit direction to 0.
        existing.setDirection(0)
        // 0x6fb5d71d..0x6fb5d734: [0x6fbc991c] = (u8)dwClassId, [0x6fbcbbfc] = pUnit.
        this._controlledUnitClassId = existing.classId & 0xff
        this._controlledUnit = { unitType: existing.unitType, id: existing.id }
        this.selfId = existing.id
        this._self.unitId = existing.id
        this._containers.setSelfMercId(resolveOwnMercId113c(this))
        if (existing.unitType === 'player') {
          if (existing.name) {
            this._self.name = existing.name
          }
          if (existing.classId >= 0 && existing.classId <= 6) {
            this._self.charClass = existing.classId as CharClassId
            if (switching || this._self.defaultSkills.size === 0) {
              this._self.defaultSkills.clear()
              const code = CHAR_CLASS_CODES_113C[existing.classId]!
              for (const id of DEFAULT_SKILLS_113C[code]) this._self.defaultSkills.set(id, 1)
            }
          }
          // Mirror 0x59 / 0x6FAC924B..0x6FAC926A base anim/velocity stats (67/68/69 = 100) onto _self if unset.
          for (const baseStatId of [67, 68, 69] as const) {
            if (!this._self.stats.has(baseStatId) && existing.stats.has(baseStatId)) {
              this._self.stats.set(baseStatId, existing.stats.getBase(baseStatId), 0)
            }
          }
          if (existing.x !== 0 || existing.y !== 0) {
            this._self.x = existing.x
            this._self.y = existing.y
            this._self.targetX = existing.x
            this._self.targetY = existing.y
          }
          const dead = existing.mode === 0 || existing.mode === 17
          this._isSelfDead = dead
          this._self.isDead = dead
          this._self.mode = existing.mode
          this._self.moving = existing.mode === 2 || existing.mode === 3 || existing.mode === 6
          this.reconcileOwnMercOwnerAndPosition(this._self.x, this._self.y)
        } else {
          if (existing.x !== 0 || existing.y !== 0) {
            this._self.x = existing.x
            this._self.y = existing.y
            this._self.targetX = existing.x
            this._self.targetY = existing.y
          }
          this._isSelfDead = existing.dead
          this._self.isDead = existing.dead
          this._self.mode = existing.mode
          this._self.moving = false
        }
        break
      }
      const assignUnitType = unitTypeFromId(unitPayload.unitType)
      const key = makeUnitKey(assignUnitType, unitPayload.id)
      let unit = this._units.get(key)
      // D2Client.dll 0x6FB57780 (0x6fb577e1..0x6fb5783f) & 0x6FB5E66B: validate monster classId in [0, 734)
      // BEFORE discarding an existing unit or inserting into _units, dropping invalid 0xAC cleanly with
      // zero half-initialized orphan entries. Sibling pre-insert guard for objects (0x6FB575C0, [0, 573)).
      if (assignUnitType === 'monster') {
        const cid = unitPayload.classId
        if (
          !Number.isInteger(cid) ||
          cid >= MONSTATS_113C_ROWS.length ||
          (cid < 0 && (ev.source === 0xac || !unit))
        ) {
          break
        }
      } else if (assignUnitType === 'object') {
        const cid = unitPayload.classId
        if (
          !Number.isInteger(cid) ||
          cid >= OBJECTS_TXT_113C.length ||
          (cid < 0 && (ev.source === 0x51 || !unit))
        ) {
          break
        }
        const objRecPre = cid >= 0 ? OBJECTS_TXT_113C[cid] : undefined
        const maxObjModes = objRecPre?.lit.length ?? 8
        if (
          unitPayload.mode !== undefined &&
          (!Number.isInteger(unitPayload.mode) || unitPayload.mode < 0 || unitPayload.mode >= maxObjModes)
        ) {
          break
        }
      }
      // D2Client.dll 0x6FB57780..0x6FB57888 (own hireling reuse) vs 0x6FB57360 (server unit replace):
      // For the local player's existing active hireling (petType==7), 1.13c reuses the existing unit + DynamicPath,
      // frees old overlays, and skips reallocating. For any other existing monster (including same-classId 0xAC),
      // object (0x51), player (0x59), or tile, 0x6FB57360 runs full teardown (0x6FB56EF0) and allocates a fresh unit.
      const reuseOwnHirelingUnit = Boolean(
        unit &&
          unit.unitType === 'monster' &&
          this.isOwnRosterMercUnitId(unit.id) &&
          (unitPayload.classId < 0 || unit.classId === unitPayload.classId),
      )
      const replacedMonsterUnit = Boolean(
        unit &&
          unit.unitType === 'monster' &&
          !reuseOwnHirelingUnit &&
          (ev.source === 0xac || (unitPayload.classId >= 0 && unit.classId !== unitPayload.classId)),
      )
      const replacedObjectUnit = Boolean(unit && unit.unitType === 'object' && ev.source === 0x51)
      const replacedPlayerUnit = Boolean(unit && unit.unitType === 'player' && ev.source === 0x59)
      const replacedTileUnit = Boolean(unit && unit.unitType === 'tile')
      const prevHadObjectLoopSound = Boolean(
        unit &&
          unit.unitType === 'object' &&
          ((unit.objectLoopSoundId ?? 0) > 0 || this._soundLoopObjectIds?.has(unit.id)),
      )
      const prevObjectPos =
        unit && unit.unitType === 'object' ? { x: unit.x, y: unit.y } : undefined
      if (reuseOwnHirelingUnit && unit) {
        // 0x6FB57830..0x6FB57888: reuse existing own-merc unit + DynamicPath, free gfx/overlays.
        unit.overlays = []
      } else if (replacedMonsterUnit && unit) {
        unit.queuedPackets.length = 0
        this.npcMotion.removeMonster(unit.id)
        this._deadSoundUnitIds.delete(unit.id)
        if (unit.id !== 0 && this._npcInteraction.unitType !== 2 && this._npcInteraction.npcId === unit.id) {
          this._npcInteraction = {
            ...this._npcInteraction,
            npcId: null,
            infoNpcId: null,
            unitType: undefined,
            window: 'none',
            activeWindow: 'none',
          }
        }
        this.pushSoundRequest({
          kind: 'unit-loop-stop',
          unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
        })
        this.pushSoundRequest({
          kind: 'unit-sounds-detach',
          unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
          forceStop: false,
        })
        unit = undefined
      } else if (replacedObjectUnit && unit) {
        unit.queuedPackets.length = 0
        this.clearObjectCollisionFootprint(key)
        this._soundLoopObjectIds?.delete(unit.id)
        if (unit.id !== 0 && this._npcInteraction.unitType === 2 && this._npcInteraction.npcId === unit.id) {
          this.clearObjectNpcInteraction(unit.id)
        }
        this.pushSoundRequest({
          kind: 'unit-sounds-detach',
          unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
          forceStop: false,
        })
        unit = undefined
      } else if (replacedPlayerUnit && unit) {
        const isLocalReplaced = this.selfId !== 0 && unit.id === this.selfId
        unit.queuedPackets.length = 0
        this._playerPathUnits.delete(unit.id)
        this._setBonusStatesByPlayerId.delete(unit.id)
        this.pushSoundRequest({
          kind: 'unit-loop-stop',
          unit: { unitType: 'player', id: unit.id, x: unit.x, y: unit.y, ...(isLocalReplaced ? { isLocalPlayer: true } : {}) },
          x: unit.x,
          y: unit.y,
        })
        this.pushSoundRequest({
          kind: 'unit-sounds-detach',
          unit: { unitType: 'player', id: unit.id, x: unit.x, y: unit.y, ...(isLocalReplaced ? { isLocalPlayer: true } : {}) },
          x: unit.x,
          y: unit.y,
          forceStop: false,
        })
        unit = undefined
      } else if (replacedTileUnit && unit) {
        unit.queuedPackets.length = 0
        unit = undefined
      }
      const existed = unit !== undefined
      const wasDeadBeforeAssign = unit?.dead ?? false
      const prevMode = unit?.mode
      if (!unit) {
        unit = new ClientUnit(unitPayload)
        // D2Client.dll 0x6FB5764E..0x6FB5766E: set expansion flag bit 25 (0x2000000) only when expansion is true; clear in Classic.
        unit.flagsEx = (this.expansion ? (unit.flagsEx | 0x2000000) : (unit.flagsEx & ~0x2000000)) >>> 0
        const spawnArea =
          unit.x !== 0 || unit.y !== 0
            ? this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId
            : this.areaId
        unit.act = spawnArea > 0 ? Math.max(0, actOfLevel(spawnArea) - 1) : this.act
        this._units.set(key, unit)
      } else {
        unit.updateFromSnapshot(unitPayload)
        if (
          unit.unitType === 'monster' &&
          wasDeadBeforeAssign &&
          (unitPayload.lifePct ?? unit.lifePct) > 0 &&
          unitPayload.mode !== 0 &&
          unitPayload.mode !== 12
        ) {
          unit.dead = false
          unit.deathFxTriggered = false
          this._deadSoundUnitIds.delete(unit.id)
          clearRevivedCorpseMarks113c(unit)
        }
      }
      // D2Client.dll 0x6FB57780 (0x6FB57AC5..0x6FB57B5B -> 0x6FAD1B10): attach pet.ownerId from roster BEFORE
      // seedUnitFromActiveRoom -> initMonsterPaletteIndex so necroskeleton (363) / necromage (364) resolve friendly palette.
      if (unit.unitType === 'monster') {
        const prePet = this._pets.get(unit.id)
        if (prePet && (prePet.classId === 0 || unit.classId === 0 || prePet.classId === unit.classId)) {
          unit.ownerType = 'player'
          unit.ownerId = prePet.ownerId
          const ownerPlr = this.getUnit('player', prePet.ownerId)
          const explicitOwnerWClass =
            (ownerPlr as { weaponClass?: string } | undefined)?.weaponClass ??
            (ownerPlr as { wclass?: string } | undefined)?.wclass
          const ownerEquip =
            prePet.ownerId === this.selfId && this.selfId !== 0
              ? Array.from(this._containers.equipment.values())
              : Array.from(this.resolvePlayerActiveEquipment(prePet.ownerId, false) ?? [])
          const ownerWClass =
            explicitOwnerWClass ??
            (ownerEquip.length > 0 ? resolveEquippedWeaponClass(ownerEquip) : undefined)
          if (ownerWClass) {
            unit.ownerWeaponClass = ownerWClass
          }
        }
      }
      this.seedUnitFromActiveRoom(unit, existed)
      // D2Client.dll 0x6FAFD160 (MONSTER_InitClientStats, called from 0x6FB57780 S2C 0xAC monster creation):
      // STATLIST_SetUnitStat(pMonster, STAT_LEVEL = 12, pMonStatsTxt->nLevel[nDifficulty], 0).
      const hasSavedOwnMercLevel =
        unit.unitType === 'monster' &&
        this._merc !== null &&
        unit.id === this._merc.mercId &&
        this._merc.stats.has(12)
      if (!existed && unit.unitType === 'monster') {
        const monRow = MONSTATS_113C_ROWS[unit.classId]
        if (monRow) {
          const diffIdx = Math.max(0, Math.min(2, this.difficulty | 0)) as 0 | 1 | 2
          if (!hasSavedOwnMercLevel) {
            const baseMlvl = monRow.level[diffIdx] ?? 0
            if (baseMlvl > 0) {
              unit.stats.set(12, baseMlvl)
            }
          }
          // 0x6FAFD160: seed 6 difficulty resists (36,37,39,41,43,45), 8 skills, and fixed initial facings (Hydra/Valkyrie/etc.).
          seedMonsterInitStatsAndSkills0x6FAFD160(this, unit, true)
        }
        // 0x6FAFD428 -> 0x6FAD0F20: apply MonUMod init modifiers on S2C 0xAC creation (Stone Skin AC*2, resist bonuses, light, MonTeleport).
        if (unit.bossMods && unit.bossMods.length > 0 && unit.bossMods[0] !== 0) {
          applyMonsterModifierEffects0x6FAD0F20(this, unit, unit.bossMods)
        }
      }
      if (typeof unitPayload.level === 'number' && Number.isFinite(unitPayload.level) && unitPayload.level > 0) {
        unit.stats.set(12, Math.trunc(unitPayload.level))
      }
      // D2Client.dll 0x6fb5e678..0x6fb5e70b (S2C 0xAC monster init):
      // - Skip SetStat(7, 0x8000) / SetStat(6, life << 8) for local player's own hireling (#11104 + pet list 0x6fbcc4d4).
      // - Clear UNITFLAGEX_NODRAW (0x40000 at unit+0xc8) for hirelings assigned in mode 1 (MONMODE_NEUTRAL).
      // - Always initialize stat 0x148 (328) = (u16)(x + y) on the monster unit.
      if (unit.unitType === 'monster') {
        const isHirelingMon = isHirelingMonsterClassId113c(unit.classId)
        const isOwnMercFor0xAC = isHirelingMon && this.isOwnRosterMercUnitId(unit.id)
        if (!isOwnMercFor0xAC) {
          unit.stats.set(7 /* STAT_MAXHP */, 0x8000, 0)
          unit.stats.set(6 /* STAT_HITPOINTS */, ((unit.lifePct & 0xff) << 8) | 0, 0)
        }
        const resolvedAssignMode =
          unitPayload.mode !== undefined ? unitPayload.mode : unit.lifePct <= 0 ? 12 : 1
        if (isHirelingMon && resolvedAssignMode === 1) {
          unit.clientNoDraw = false
        }
        unit.stats.set(0x148, (Math.trunc(unit.x) + Math.trunc(unit.y)) & 0xffff, 0)
      }
      if (unit.unitType === 'player' && !existed) {
        // D2Client.dll 0x6fac924b..0x6fac926a (CreatePlayer via 0x59 AssignPlayer):
        // initialize base stats 68 (attackrate)=100, 67 (velocitypercent)=100, 69 (other_animrate)=100
        // before applying any optional synthetic snapshot stats.
        unit.stats.set(68, 100, 0)
        unit.stats.set(67, 100, 0)
        unit.stats.set(69, 100, 0)
      }
      // S2C 0xAC trailing stat list (D2Client.dll 0x6fb5e73c..0x6fb5e85a): each Send-Other stat is added to the
      // new monster's stat list (#10930 / #10442 / #10188), e.g. velocitypercent / attackrate / alignment / fade.
      // Anim-rate stats (67/68/69/93/96/99/102/105) are summed onto the base list by the motion layer
      // (NpcMotion.applyAssignStatList); the others (alignment 172, fade 181, ...) are stored as sent.
      if (unitPayload.stats) {
        for (const st of unitPayload.stats) {
          if (!ASSIGN_ANIM_RATE_STATS.has(st.statId)) {
            unit.stats.set(st.statId, st.value, st.param)
          }
        }
      }
      if (unitPayload.mode === undefined) {
        if (unit.unitType === 'player') {
          unit.mode = isTownLevel(this.areaId) ? 5 : 1
        } else if (unit.unitType === 'monster') {
          unit.mode = unit.lifePct <= 0 ? 12 : 1
        }
      }
      // Note: D2Client.dll 0x6fb5e648 passes 4-bit nMode verbatim (preserving S1=8, S2=9, etc. without clamping to 1).
      if (unit.unitType === 'object') {
        // S2C 0x51 object init (0x6fad5490): a new unit has no light (unit+0x64 = 0, 0x6fad54ad) and #10595 runs for
        // the packet mode (0x6fad556a). A 0x51 for an existing (type, id) replaces the unit (0x6fb57360), so the light
        // and packet queue restart too. The session then applies the EnvEffect switch or `Lit[mode]` (0x6fad564e).
        const objectRecord = getObjectsTxtRecord113c(unit.classId)
        unit.queuedPackets.length = 0
        unit.objectLight = null
        // The replaced unit starts with zeroed ClientFn fields ([unit+0xD4] / [unit+0xC8], 0x6fb57444).
        unit.clientFnTimer = 0
        unit.clientFnInit = 0
        // The replaced unit has no handled sound mode yet (unit +0x70 = 0): 0x6fad37e0 plays no one-shot for it,
        // and replacing an existing object frees its prior sound handles (0x6fb57360 -> 0x6fb56d61 -> 0x6fad3120, #998).
        if (prevHadObjectLoopSound) {
          const stopX = prevObjectPos?.x ?? unit.x
          const stopY = prevObjectPos?.y ?? unit.y
          this.pushSoundRequest({
            kind: 'unit-loop-stop',
            unit: { unitType: 'object', id: unit.id, x: stopX, y: stopY },
            x: stopX,
            y: stopY,
          })
        }
        unit.objectSoundMode = undefined
        unit.objectLoopSoundId = undefined
        if (Number.isInteger(unit.mode) && unit.mode >= 0 && unit.mode < objectRecord.lit.length) {
          resetObjectAnim(unit, objectRecord)
        }
        // D2Client.dll 0x6FAD5490 (AllocObjectData): initialize 1.13c unit flags
        // 0x02 (Selectable[mode]), 0x04 (IsAttackable0), 0x20 (!BlocksLight[mode]), 0x100000 (OrderFlag[mode]==1),
        // without clobbering S2C 0x51 byte-13 interactType carried in unit.flags for shrines/portals.
        const allocObjFlags = applyObjectUnitFlags0x6FAD5490(
          unit.classId,
          unit.mode,
          unit.flags & ~0xff,
          true,
        )
        unit.objectUnitFlags = allocObjFlags
        if (unit.interactType === undefined && unit.flags === 0) {
          unit.flags = allocObjFlags
        }
        // D2Client.dll 0x6fb57605..0x6fb57622: bind Shrines.txt record (#10403/#10128) & run 0x6fad46f0 -> 0x6fad5950.
        syncShrineInit0x6FAD46F0(this, unit)
        // D2Client.dll 0x6FB575C0 & 0x6FAD55A9..0x6FAD55E6: initialize portal destination areaId from byte @0x0D
        // (interactType) on 0x51, or default from active level's Act (when areaId > 0) for class 59/60 portals.
        if (
          (unit.classId === 59 ||
            unit.classId === 60 ||
            unit.classId === 298 ||
            unit.classId === 342 ||
            unit.classId === 563 ||
            unit.classId === 569 ||
            objectRecord.operateFn === 23 ||
            objectRecord.operateFn === 26) &&
          unit.interactType !== undefined &&
          unit.interactType > 0
        ) {
          unit.portalAreaId = unit.interactType
        } else if (unit.classId === 59 && this.areaId > 0 && (!unit.portalAreaId || unit.portalAreaId <= 0)) {
          const actIdx = Math.max(0, Math.min(4, actOfLevel(this.areaId) - 1))
          unit.portalAreaId = ([1, 40, 75, 103, 109] as const)[actIdx] ?? 1
        } else if (unit.classId === 60 && this.areaId > 0 && (!unit.portalAreaId || unit.portalAreaId <= 0)) {
          unit.portalAreaId = this.areaId === 38 ? 4 : 38
        }
        // D2Client.dll 0x6FB57400 -> 0x6FAD5B70 (Objects.txt HasOverlay): post-insert looping object overlays:
        // (1) Overlay #71 (0x47, 'multigleam') in mode 0 on all 8 sparkly chests (354..356, 397, 405..407, 455);
        // (2) Overlay #182 (0xB6, 'horadric_light') on taintedsunaltar (149, mode 1) and orifice (152, any mode).
        if (
          unit.mode === 0 &&
          (unit.classId === 354 ||
            unit.classId === 355 ||
            unit.classId === 356 ||
            unit.classId === 397 ||
            unit.classId === 405 ||
            unit.classId === 406 ||
            unit.classId === 407 ||
            unit.classId === 455)
        ) {
          if (!unit.overlays.some((o) => o.token.toLowerCase() === 'multigleam')) {
            this.attachUnitOverlay(unit, 'multigleam', true)
          }
        } else if ((unit.classId === 149 && unit.mode === 1) || unit.classId === 152) {
          if (!unit.overlays.some((o) => o.token.toLowerCase() === 'horadric_light')) {
            this.attachUnitOverlay(unit, 'horadric_light', true)
          }
        }
        if (!existed || unit.mode !== prevMode || unit.modeStartedAtMs === undefined) {
          const objNow = this.resolveEventNowMs(nowMs)
          unit.modeStartedAtMs = objNow
          unit.animStartedAtMs = objNow
          unit.modeElapsedMs = 0
          if (unit.mode === 1 && objectRecord.isDoor !== 0) {
            // Doors only: DoorAnim 0x6fad5400 is not ported, so the port keeps its timed 1 → 2 for them. Every
            // other object leaves mode 1 through the 1.13c animation tick (tickObjectAnim).
            const objMeta = unit.objectMeta
            const opFrames = objMeta?.frameCnt?.[1] || 15
            const opDelta = objMeta?.frameDelta?.[1] || 200
            const durationMs = Math.ceil(((opFrames * 256) / opDelta) * 40)
            unit.modeDurationMs = durationMs
            unit.modeUntilMs = objNow + durationMs
          } else {
            unit.modeDurationMs = undefined
            unit.modeUntilMs = undefined
          }
        }
      }
      if (unit.unitType === 'object') {
        const placeholderHcIdx = getNpcPlaceholderHcIdx(unit.classId)
        if (placeholderHcIdx !== undefined) {
          unit.hidden = this.hasActiveMonsterNpc(placeholderHcIdx)
        }
        this.updateObjectCollisionFootprint(unit)
      }
      unit.moving = false
      unit.moveMode = 'stop'
      if (unit.unitType === 'monster') {
        this._monsters.set(unit.id, unit)
        if (unit.dead || unit.mode === 0 || unit.mode === 12 || unit.lifePct <= 0) {
          unit.deathFxTriggered = true
          if (unit.id > 0) {
            this._deadSoundUnitIds.add(unit.id)
          }
        } else if (!existed && !unit.dead && unit.mode !== 0 && unit.mode !== 12 && unit.lifePct > 0) {
          this._deadSoundUnitIds.delete(unit.id)
          // D2Client.dll 0x6FB57B99: calls 0x6FAD3170(unit, monRow.init) unconditionally (including town NPCs).
          const monRow = resolveUnitMonSoundRow113c(unit)
          if (monRow && monRow.init > 0) {
            this.pushSoundRequest({
              soundId: monRow.init,
              unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
              x: unit.x,
              y: unit.y,
            })
          }
        }
        if (
          !unit.dead &&
          unit.tempSummonExpireTick === undefined &&
          hasMonsterUMod(unit, MON_UMOD.TEMPSUMMON)
        ) {
          unit.tempSummonExpireTick = this.frameCount + 500
        }
        if (isTownNpcHcIdx(unit.classId)) {
          this.reconcileNpcPlaceholderObjects(unit.classId)
        }
        if (this._pendingWantsInteractUnitIds.delete(unit.id)) {
          unit.wantsInteract = true
        }
        if (unit.id < 900000 && unit.classId >= 351 && unit.classId <= 353) {
          for (const m of Array.from(this._monsters.values())) {
            if (m.id >= 920000 && m.classId >= 351 && m.classId <= 353) {
              this._units.delete(m.key)
              this._monsters.delete(m.id)
              this._pets.delete(m.id)
              this.npcMotion.removeMonster(m.id)
            }
          }
        }
        if (unit.id < 900000 && (unit.classId === 356 || unit.classId === 357)) {
          for (const m of Array.from(this._monsters.values())) {
            if (m.id !== unit.id && m.classId === unit.classId && m.id >= 900000) {
              this._units.delete(m.key)
              this._monsters.delete(m.id)
              this._pets.delete(m.id)
              this.npcMotion.removeMonster(m.id)
            }
          }
          if (!unit.ownerType) unit.ownerType = 'player'
          if (!unit.ownerId) unit.ownerId = this.selfId || 1
          if (!unit.dead) {
            if (unit.classId === 356) {
              if (!unit.name) unit.name = 'Decoy'
              if (!unit.nameZh) unit.nameZh = '诱饵'
              unit.states.add(63)
              if (!existed && !unit.overlays.some((o) => o.token === 'dopllezon_appear')) {
                this.attachUnitOverlay(unit, 'dopllezon_appear', false)
              }
            } else if (unit.classId === 357) {
              if (!unit.name) unit.name = 'Valkyrie'
              if (!unit.nameZh) unit.nameZh = '女武神'
              unit.states.add(93)
              if (!existed) {
                playStateCastOverlay113c(this, unit, 93)
              }
              if (!unit.overlays.some((o) => o.token === 'valkyrie')) {
                this.attachUnitOverlay(unit, 'valkyrie', true)
              }
            }
          }
        }
        if (unit.dead) {
          if (existed && !wasDeadBeforeAssign) {
            unit.diedAtMs = this._timeMs
          }
          unit.lifePct = 0
          unit.moveMode = 'stop'
          unit.targetX = unit.x
          unit.targetY = unit.y
          unit.setDirection(unit.direction)
        } else {
          unit.diedAtMs = undefined
        }
        if (unit.classId === 0) {
          const knownClassId = this.resolveKnownMonsterClassId(unit.id)
          if (knownClassId > 0) {
            unit.classId = knownClassId
          }
        }
        if (
          unit.x === 0 &&
          unit.y === 0 &&
          (this.isOwnMercUnitId(unit.id) || this.isOwnPetUnitId(unit.id)) &&
          (this._self.x !== 0 || this._self.y !== 0)
        ) {
          unit.x = this._self.x
          unit.y = this._self.y
          unit.targetX = this._self.x
          unit.targetY = this._self.y
        }
        if (!reuseOwnHirelingUnit || !this.npcMotion.getUnit(unit.id)) {
          this.npcMotion.spawnMonster({
            unitId: unit.id,
            classId: unit.classId,
            x: unit.x,
            y: unit.y,
            mode: unit.mode,
            direction: unit.direction,
            lifePct: unit.lifePct,
            isDead: unit.dead,
            ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
          })
        } else if (unit.x !== 0 || unit.y !== 0) {
          const existingNpc = this.npcMotion.getUnit(unit.id)
          if (existingNpc) {
            existingNpc.lifeByte = unit.lifePct
          }
          this.npcMotion.reassignMonster(unit.id, unit.x, unit.y)
        }
        if (unit.mode === 14 && isSubmergeCapableMonsterHcIdx113c(unit.classId)) {
          // Pre-submerged water-pool monsters (`TE`/`TN`/`FD`) assigned directly in `MONMODE_SEQUENCE (14)`
          // start calmly underwater on the final sequence frame (`s1` frame `0`) rather than replaying a sink animation.
          const preSubmergedStartMs = this.resolveEventNowMs(nowMs) - 10_000
          unit.animStartedAtMs = preSubmergedStartMs
          unit.modeStartedAtMs = preSubmergedStartMs
        }
        if (unitPayload.stats) {
          // 0xAC Send-Other stats live in their own stat list (flag 0x40, D2Client.dll 0x6fb5e803..0x6fb5e841) on
          // top of the base list (stat67 = 75, stat68 = stat69 = 100 at 0x6fafd1ff..0x6fafd21e); unit stat reads
          // sum both lists, so the motion copies add the sent values.
          this.npcMotion.applyAssignStatList(unit.id, unitPayload.stats)
        }
        const pendingMercStats = this._pendingMercStats.get(unit.id)
        if (pendingMercStats) {
          for (const [statId, val] of pendingMercStats) {
            if (!unit.stats.has(statId)) {
              unit.stats.set(statId, val)
            }
          }
        }
        if (
          this._merc &&
          unit.id === this._merc.mercId &&
          !(this._merc.classId > 0 && unit.classId > 0 && this._merc.classId !== unit.classId)
        ) {
          if (this._merc.classId === 0 && unit.classId > 0) {
            this._merc.classId = unit.classId
          }
          for (const [statId, val] of this._merc.stats) {
            if (!unit.stats.has(statId)) {
              unit.stats.set(statId, val)
            }
          }
          for (const st of unit.stats.entries()) {
            if (st.statId === 0x148) continue
            this._merc.stats.set(st.statId, st.value)
            if (st.statId === 13) {
              this._merc.exp = st.value
            }
          }
          // D2Client.dll 0x6fb5e678..0x6fb5e6dc: 0xAC skips SetStat(7,0x8000)/SetStat(6,life<<8)
          // for the local player's own hireling, so never overwrite or delete stat 6 here.
          this._merc.lifePct = unit.lifePct
          this._merc.lifePctScale = 128
          if (unit.lifePct <= 0 || unit.mode === 0 || unit.mode === 12) {
            this._merc.isDead = true
          } else if (this._deadMercNameId === DEAD_MERC_NAME_ID_NONE) {
            // A live 0xAC assign never clears the 0x9B dead-hireling record (`word [0x6fba23e8]`); only
            // `0x9B(0xFFFF)` does, so a stale pre-death life byte cannot hide NPC Resurrect.
            this._merc.isDead = false
            this._merc.reviveCost = 0
          }
          if (!this._pets.has(unit.id)) {
            this._pets.set(unit.id, {
              unitId: unit.id,
              petType: 7,
              classId: unit.classId,
              ownerId: this._merc.ownerId || this.selfId,
              lifePct: unit.lifePct,
              lifePctScale: 128,
              isDead: this._merc.isDead,
            })
          }
        }
        const pet = this._pets.get(unit.id)
        if (pet) {
          if (pet.classId > 0 && unit.classId > 0 && pet.classId !== unit.classId) {
            // Unit ID was reused by the server for an unrelated monster; evict stale pet entry.
            this._pets.delete(unit.id)
          } else {
            if (pet.classId === 0 && unit.classId > 0) {
              ;(pet as { classId: number }).classId = unit.classId
            }
            pet.lifePct = unit.lifePct
            pet.lifePctScale = 128
            if (unit.lifePct <= 0 || unit.mode === 0 || unit.mode === 12) {
              pet.isDead = true
            } else {
              pet.isDead = false
            }
            // S2C 0x7A/0x81 roster (D2Client pet list 0x6FBCC4D4): pPet->dwOwnerId & hireling name/seed.
            unit.ownerType = 'player'
            unit.ownerId = pet.ownerId
            if (pet.petType === 7 || (this._merc !== null && this._merc.mercId === unit.id)) {
              if (pet.name !== undefined) unit.name = pet.name
              if (pet.nameZh !== undefined) unit.nameZh = pet.nameZh
              if (pet.arg0 !== undefined) unit.nameSeed = pet.arg0
              // D2Client.dll 0x6fb5e664 -> 0x6fb57780 -> 0x6fb57bdc -> 0x6fafef6d:
              // `or dword ptr [pUnit+0xc4], 0x202` for any petType === 7 hireling (local or remote)
              // on 0xAC unit creation (`0x81 -> 0xAC` and `0x0A -> 0xAC` ordering).
              unit.flags = (unit.flags | 0x202) >>> 0
              const hirelingMotion = this.npcMotion.getUnit(unit.id)
              if (hirelingMotion) {
                hirelingMotion.dwFlags = (hirelingMotion.dwFlags | 0x202) >>> 0
              }
            }
          }
        }
        // D2Client.dll 0x6FB570C0: runs unconditionally for every newly created monster (including 3D trajectories
        // for boneprison1..4, izualghost, tyrael3, and special overlays even in mode 0/DT).
        if (!existed) {
          const specialTraj = initClientMonsterSpecialTrajectory0x6FB570C0(unit)
          if (specialTraj.syncTyraelRoomMissile) {
            for (const other of this._units.values()) {
              if (other.unitType === 'missile' && other.classId === 625) {
                other.targetX = unit.x
                other.targetY = unit.y
              }
            }
          }
          applyClientMonsterInitOverlays113c(unit, () => this._nextOverlayId++)
          if (unit.mode === 12) {
            clearClientMonsterDeadModeOverlays113c(unit)
          }
        } else if ((prevMode === 0 || prevMode === 12) && !unit.dead && unit.lifePct > 0) {
          clearRevivedCorpseMarks113c(unit)
          applyClientMonsterInitOverlays113c(unit, () => this._nextOverlayId++)
        } else if (unit.mode === 12) {
          clearClientMonsterDeadModeOverlays113c(unit)
        }
      }

      const isSelfPlayer =
        unit.unitType === 'player' &&
        (this.selfId !== 0 ? unit.id === this.selfId : ev.isSelf === true)

      if (unit.unitType === 'player' && unit.classId >= 0 && unit.classId <= 6 && unit.defaultSkills.size === 0) {
        // D2Client 0x6FAC91E0 -> D2Common.#10506: every player unit (local and remote) gets Attack + CharStats Skill 1..10.
        const code = CHAR_CLASS_CODES_113C[unit.classId]!
        for (const id of DEFAULT_SKILLS_113C[code]) unit.defaultSkills.set(id, 1)
      }

      if (unit.unitType === 'player' && !existed) {
        // D2Client.dll 0x6FAC9310..0x6FAC9335: randomize initial remote player direction via LCG & 0x3F.
        if (!isSelfPlayer && unitPayload.direction === undefined) {
          const randDir = SEED_RollRandomNumber(unit.seed) & 0x3f
          unit.setDirection(randDir)
        }
        // D2Client.dll 0x6FAC91E0: dead-spawn player corpse collision footprint (pattern 5, mask 0x8000).
        if (unit.mode === 0 || unit.mode === 17) {
          unit.collisionPattern = 5
          unit.footprintCollisionMask = 0x8000
        }
        // D2Client.dll 0x6FAC90B0: refresh COF/components of nearby state-0x3F monsters on player spawn.
        for (const m of this._monsters.values()) {
          if (m.states.has(0x3f)) {
            m.componentRefreshSeq++
          }
        }
      }

      if (isSelfPlayer) {
        if (this.selfId === 0 && ev.isSelf === true) {
          this.selfId = unit.id
          this._self.unitId = unit.id
          this._containers.setSelfMercId(resolveOwnMercId113c(this))
        }
        for (const baseStatId of [67, 68, 69] as const) {
          if (!this._self.stats.has(baseStatId) && unit.stats.has(baseStatId)) {
            this._self.stats.set(baseStatId, unit.stats.getBase(baseStatId), 0)
          }
        }
        if (unitPayload.name !== undefined) {
          this._self.name = unitPayload.name
        } else if (unit.name) {
          this._self.name = unit.name
        }
        if (unit.classId >= 0 && unit.classId <= 6) {
          this._self.charClass = unit.classId as CharClassId
          // D2Client 0x6FAC91E0 -> D2Common #10506: the new player unit gets Attack + CharStats Skill 1..10.
          if (this._self.defaultSkills.size === 0) {
            const code = CHAR_CLASS_CODES_113C[unit.classId]!
            for (const id of DEFAULT_SKILLS_113C[code]) this._self.defaultSkills.set(id, 1)
          }
        }
        if (replacedPlayerUnit || unit.x !== 0 || unit.y !== 0) {
          this._self.x = unit.x
          this._self.y = unit.y
          this._self.targetX = unit.x
          this._self.targetY = unit.y
        }
        if (unit.mode === 0 || unit.mode === 17) {
          this._isSelfDead = true
          this._self.isDead = true
        } else {
          this._isSelfDead = false
          this._self.isDead = false
          if ((unit.flags & 0x10000) !== 0) {
            clearUnitDeadFlag0x6FB56210(unit)
          }
        }
        this._self.mode = unit.mode
        this._self.moving = unit.mode === 2 || unit.mode === 3 || unit.mode === 6
        this.reconcileOwnMercOwnerAndPosition(this._self.x, this._self.y)
      }
      if (unit.unitType === 'player') {
        if (unit.mode !== 0 && unit.mode !== 17 && (unit.flags & 0x10000) !== 0) {
          clearUnitDeadFlag0x6FB56210(unit)
        }
        this.syncPlayerSetBonusStates(unit.id)
        const existingRoster = this._party.get(unit.id)
        if (existingRoster) {
          if (!existingRoster.charName && unit.name) {
            existingRoster.charName = unit.name
          }
          if (existingRoster.charClass === undefined && unit.classId >= 0 && unit.classId <= 6) {
            existingRoster.charClass = unit.classId
          }
          const statLvl = unit.stats.get(12)
          if (existingRoster.charLevel === undefined && statLvl !== undefined && statLvl > 0) {
            existingRoster.charLevel = statLvl
          }
          if (
            (existingRoster.areaId === undefined || existingRoster.areaId === 0) &&
            (unit.x !== 0 || unit.y !== 0)
          ) {
            const unitArea = this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId
            if (unitArea > 0) {
              existingRoster.areaId = unitArea
              existingRoster.levelId = unitArea
            }
          }
        }
      }
      break
    }

    case 'UnitRemove': {
      const uId = Number(ev.id ?? ev.unitId ?? (ev as any).unit?.id ?? 0)
      const uTypeRaw = ev.unitType ?? (ev as any).unit?.unitType ?? 0
      const typeName = unitTypeFromId(uTypeRaw)
      const key = makeUnitKey(uTypeRaw, uId)
      const removedUnit = this._units.get(key)
      // D2Client.dll 0x6FB5CA40..0x6FB5CA9B (Packet 0x0A RemoveUnit, Issue #1710):
      // When bUnitType == 1 (UNIT_MONSTER), walks g_pRosterPetList (0x6FBCC4D4) for
      // dwPetType == 7 && dwOwnerId == selfId and returns immediately without checking isDead/UNITFLAG_DEAD.
      if (typeName === 'monster' && this.isOwnRosterMercUnitId(uId)) {
        if (uId !== 0) {
          this._containers.removeMercEquipment(uId)
        }
        break
      }
      const removedMonsterClassId =
        typeName === 'monster' ? (removedUnit?.classId ?? (ev as any).classId) : undefined
      if (typeName === 'item') {
        const priorItem = removedUnit?.itemData ?? findWorldItemById(this._containers, uId, this)
        this._containers.removeGroundItemById(uId)
        pruneDeactivatedItemId(this, uId, priorItem?.ownerType, priorItem?.ownerId)
        // D2Client.dll 0x6FB56EF0 -> 0x6FB3D370: clear hovered/selected item UI references on item removal.
        if (this._cursorTargetState.itemId === uId) {
          this._cursorTargetState = { ...this._cursorTargetState, itemId: 0 }
        }
      }
      if (typeName === 'player' && uId !== 0) {
        const wasSelfRemoved = uId === this.selfId
        if (wasSelfRemoved) {
          // D2Client.dll 0x6FB56EF0 -> 0x6FB56D60 -> 0x6FB70250: detach local controlled player UI state & zero gpPlayer.
          this._controlledUnit = null
          this._waitingForSkillUpdate = false
          this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          this.selfId = 0
          this._self.unitId = 0
        } else {
          this._containers.removePlayerEquipment(uId)
        }
        this._playerPathUnits.delete(uId)
        this._setBonusStatesByPlayerId.delete(uId)
        if (removedUnit) {
          // D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, bForceStop=0): detach all handles, fade loops, keep live one-shots playing.
          this.pushSoundRequest({
            kind: 'unit-loop-stop',
            unit: { unitType: 'player', id: uId, x: removedUnit.x, y: removedUnit.y, ...(wasSelfRemoved ? { isLocalPlayer: true } : {}) },
            x: removedUnit.x,
            y: removedUnit.y,
          })
          this.pushSoundRequest({
            kind: 'unit-sounds-detach',
            unit: { unitType: 'player', id: uId, x: removedUnit.x, y: removedUnit.y, ...(wasSelfRemoved ? { isLocalPlayer: true } : {}) },
            x: removedUnit.x,
            y: removedUnit.y,
            forceStop: false,
          })
        }
      }
      if (typeName === 'monster') {
        if (uId !== 0) {
          this._containers.removeMercEquipment(uId)
        }
        if (uId !== 0 && this._npcInteraction.unitType !== 2 && this._npcInteraction.npcId === uId) {
          this.npcMotion.setNpcInteractionLock(uId, false)
          this._s2cReplayShopOpen = false
          this._containers.clearShop()
          this._pendingWantsInteractUnitIds.delete(uId)
          this._npcInteraction = {
            ...this._npcInteraction,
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
        }
        if (removedUnit) {
          if (this._merc && this._merc.mercId === uId) {
            for (const st of removedUnit.stats.entries()) {
              this._merc.stats.set(st.statId, st.value)
              if (st.statId === 13) {
                this._merc.exp = st.value
              }
            }
          } else if (this._pendingMercStats.has(uId)) {
            const pendingMap = this._pendingMercStats.get(uId)!
            for (const st of removedUnit.stats.entries()) {
              pendingMap.set(st.statId, st.value)
            }
          }
        }
        this._monsters.delete(uId)
        this.npcMotion.removeMonster(uId)
        if (removedUnit) {
          // D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, bForceStop=0): detach handles, fade loops, keep live one-shots playing.
          this.pushSoundRequest({
            kind: 'unit-loop-stop',
            unit: { unitType: 'monster', id: uId, x: removedUnit.x, y: removedUnit.y },
            x: removedUnit.x,
            y: removedUnit.y,
          })
          this.pushSoundRequest({
            kind: 'unit-sounds-detach',
            unit: { unitType: 'monster', id: uId, x: removedUnit.x, y: removedUnit.y },
            x: removedUnit.x,
            y: removedUnit.y,
            forceStop: false,
          })
        }
        // D2Client.dll 0x6FB5CA40 (S2C 0x0A RemoveGroundUnit) unlinks the world unit from
        // g_pClientUnitTable[1] when its room unloads, but NEVER deletes entries from
        // g_pRosterPetList (0x6FBCC4D4, this._pets); server roster pets are removed exclusively
        // by S2C 0x7A SummonAction (action = 0, 0x6FB5C720 -> 0x6FAD1840). Only synthetic
        // client-only summons (uId >= 900000) are cleaned up here.
        if (uId >= 900000) {
          this._pets.delete(uId)
        }
      }
      if (typeName === 'object') {
        if (uId !== 0 && this._npcInteraction.unitType === 2 && this._npcInteraction.npcId === uId) {
          this.clearObjectNpcInteraction(uId)
        }
        if (removedUnit?.classId === 267 && this._npcInteraction.stashOpen) {
          if (this._inventoryMode === 0x0c || this._inventoryMode === 0x0d) {
            this._inventoryMode = 0
          }
          this._npcInteraction = { ...this._npcInteraction, stashOpen: false }
        }
        this.clearObjectCollisionFootprint(key)
        this._portals.delete(uId)
        if (removedUnit) {
          // D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, bForceStop=0): detach handles while letting live one-shots finish.
          this.pushSoundRequest({
            kind: 'unit-sounds-detach',
            unit: { unitType: 'object', id: uId, x: removedUnit.x, y: removedUnit.y },
            x: removedUnit.x,
            y: removedUnit.y,
            forceStop: false,
          })
        }
      }
      if (typeName === 'missile' && removedUnit) {
        this.pushSoundRequest({
          kind: 'unit-sounds-detach',
          unit: { unitType: 'missile', id: uId, x: removedUnit.x, y: removedUnit.y },
          x: removedUnit.x,
          y: removedUnit.y,
          forceStop: false,
        })
      }
      if (removedUnit) {
        // D2Client.dll 0x6FB5CA40 -> 0x6FB5AF30 (D2CLIENT_RemoveClientUnit -> D2CLIENT_FreeUnitPacketList):
        // Free all pending nodes in unit+0xD8 when the unit is removed.
        removedUnit.queuedPackets.length = 0
      }
      this._units.delete(key)
      if (removedMonsterClassId !== undefined && isTownNpcHcIdx(removedMonsterClassId)) {
        this.reconcileNpcPlaceholderObjects(removedMonsterClassId)
      }
      break
    }

    case 'UnitMove': {
      const evAny = ev as any
      const uId = Number(ev.id ?? evAny.unitId ?? evAny.unit?.id ?? 0)
      const uType = ev.unitType ?? evAny.unit?.unitType
      if (
        !this._drainingQueuedUnitPacket &&
        (this.deferUnitPackets113c || evAny.deferToUnitQueue113c === true)
      ) {
        // S2C 0x0F, 0x10, 0x67, 0x68, 0x6D (D2Client 0x6fb5ce20 -> 0x6fb5bc60 / 0x6fb5bc40 -> 0x6fb5c630, #1708):
        // look up the existing unit via D2CLIENT_FindServerSideUnit (0x6fb59600); if not found, drop the packet.
        // Otherwise append to the per-unit FIFO packet queue (unit+0xd8) to be drained at the end of the unit's
        // 25 Hz tick (0x6fadb1e0 -> 0x6fb5bc20).
        this.enqueueUnitPacket113c(uType, uId, ev)
        break
      }
      // S2C 0x0F / 0x10 (D2Client.dll 0x6fb5cf0b..0x6fb5cf32): lookup miss drops the packet with no phantom unit.
      const is0x0F = ev.source === 0x0f
      const is0x10 = ev.source === 0x10
      const unit = is0x0F || is0x10 ? this.getUnit(uType, uId) : this.ensureWorldOrGroundUnit(uType, uId)
      if (!unit) break
      if (unit.unitType === 'monster') {
        this._monsters.set(unit.id, unit)
      }
      if (is0x0F && ev.hitClass !== undefined) {
        unit.hitClass = ev.hitClass
      }
      if ((is0x0F || is0x10) && unit.unitType === 'monster') {
        const npcUnit =
          this.npcMotion.getUnit(uId) ??
          this.npcMotion.spawnMonster({
            unitId: unit.id,
            classId: unit.classId,
            x: unit.x,
            y: unit.y,
            mode: unit.mode,
            direction: unit.direction,
            lifePct: unit.lifePct,
            isDead: unit.dead,
            ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
          })
        // D2Client.dll 0x6fb5f542 (0x0F) / 0x6fb5f4e9 (0x10): drift check (currentX, currentY, flag=0) before 0x6fada750.
        if (ev.from && ev.from.x !== 0 && ev.from.y !== 0) {
          this.npcMotion.runDriftCheck0x6FADA1B0(npcUnit, ev.from.x, ev.from.y)
        }
        const wasDeadMon = unit.dead
        const cmd = ev.moveType ?? (is0x10 ? 0x00 : 0x01)
        const s0 = is0x10 ? (ev.rawTargetType ?? (ev.target ? unitTypeToId(ev.target.unitType) : 0)) : ev.to.x
        const s1 = is0x10 ? (ev.rawTargetId ?? ev.target?.id ?? 0) : ev.to.y
        const s2 = is0x10 ? 0 : (ev.hitClass ?? 0)
        const args: [number, number, number, number, number, number, number] = [s0, s1, s2, 0, 0, 0, 0]
        const monCmdLife = resolveMonsterNpcLifeFromArgs113c(undefined, cmd, args)
        if (cmd === 0x13) {
          // Non-FHR hit (0x6fafe14d): preserves castState/mode, updates monsterData17 bit 0 & stat 6 when low7 > 0.
          applyMonsterNoFhrHit0x6FAFE14D(this, unit, npcUnit, s0 & 0xff, s1 & 0xff)
          this.emitMonsterModeSound(unit, 13)
          if (!unit.dead) this.triggerMonsterGetHitFx(unit)
          syncMonsterLifeStat6AndRoster113c(this, unit, monCmdLife, false)
        } else {
          this.clearUnitCastState(unit)
          this.npcMotion.executeCmd0x6FAFDC70(npcUnit, cmd, args)
          this.syncClientUnitFromNpcMotion(npcUnit)
          const isMonDead = unit.dead || cmd === 0x08 || cmd === 0x09
          if (!wasDeadMon && isMonDead) {
            unit.diedAtMs = this._timeMs
            this.triggerMonsterDeathFx(unit)
          } else if (!unit.dead && cmd === 0x06) {
            this.triggerMonsterGetHitFx(unit)
          }
          syncMonsterLifeStat6AndRoster113c(this, unit, monCmdLife, isMonDead)
        }
        break
      }
      if ((is0x0F || is0x10) && unit.unitType !== 'monster') {
        // D2Client.dll 0x6fb5f542 (0x0F) / 0x6fb5f4e9 (0x10): run 0x6fada1b0 drift check (flag=0) BEFORE 0x6fada750.
        if (ev.from && ev.from.x !== 0 && ev.from.y !== 0) {
          applyUnitDriftCheck0x6FADA1B0(this, unit, ev.from.x, ev.from.y, 0)
        }
        const rawMsg = ev.moveType
        const msg0 = is0x10 ? (ev.rawTargetType ?? (ev.target ? unitTypeToId(ev.target.unitType) : 0)) : ev.to.x
        const msg1 = is0x10 ? (ev.rawTargetId ?? ev.target?.id ?? 0) : ev.to.y
        if (unit.unitType === 'object') {
          // D2Client.dll 0x6fb5f554 (0x0F) / 0x6fb5f4fb (0x10) -> 0x6fada750 -> 0x6fad5ce0 (ObjectEvent):
          // validate object mode against Objects.txt Lit[0..7] bounds matching 0x0C/0x0D/0x0E.
          if (rawMsg === 3) {
            const objRec0f =
              Number.isInteger(unit.classId) &&
              unit.classId >= 0 &&
              unit.classId < OBJECTS_TXT_113C.length
                ? OBJECTS_TXT_113C[unit.classId]
                : undefined
            const maxModes0f = objRec0f?.lit.length ?? 8
            if (Number.isInteger(msg1) && msg1 >= 0 && msg1 < maxModes0f) {
              unit.mode = msg1
              this.updateObjectCollisionFootprint(unit)
              syncShrineInit0x6FAD46F0(this, unit)
            }
          } else if (rawMsg === 0x15) {
            applyShrineOperateFx.call(this, unit, msg0)
          }
          break
        }
        if (unit.unitType === 'item') {
          // D2Client.dll 0x6fada786 -> 0x6fb31d30: only eventCode === 2 sets mode = msg[1] and UNITFLAG_SELECTABLE (0x02).
          if (rawMsg === 2) {
            unit.mode = msg1 >>> 0
            unit.flags = msg0 !== 0 ? (unit.flags | 0x02) >>> 0 : (unit.flags & ~0x02) >>> 0
          }
          break
        }
        if (unit.unitType === 'missile' || unit.unitType === 'tile') {
          break
        }
        if (
          unit.unitType === 'player' &&
          rawMsg !== undefined &&
          rawMsg !== 0x00 &&
          rawMsg !== 0x01 &&
          rawMsg !== 0x17 &&
          rawMsg !== 0x18
        ) {
          if (rawMsg === 0x13) {
            // D2Client.dll 0x6fb5f552 / 0x6fb5f4fb -> 0x6fac984f / 0x6fac9a0d..0x6fac9ac2: delegate to shared cmd 0x13
            // path so non-FHR hit attaches elemental overlay, emits sounds, AND runs flag-1 drift check on msg coords.
            this.applyUnitModeImmediate(
              unit,
              {
                type: 'UnitMode',
                source: 0x0d,
                unitType: 0,
                id: unit.id,
                rawCmd: 0x13,
                at: { x: msg0, y: msg1 },
                ...(ev.hitClass !== undefined ? { hitClass: ev.hitClass } : {}),
              },
              nowMs,
            )
            break
          }
          const mappedMode = map0x0DCodeToPlrMode(rawMsg, isTownLevel(this.areaId))
          if (mappedMode !== undefined) {
            this.applyUnitModeImmediate(
              unit,
              {
                type: 'UnitMode',
                source: 0x0d,
                unitType: 0,
                id: unit.id,
                rawCmd: rawMsg,
                mode: mappedMode,
                at: { x: msg0, y: msg1 },
                ...(ev.hitClass !== undefined ? { hitClass: ev.hitClass } : {}),
              },
              nowMs,
            )
            if (rawMsg === 0x14) {
              unit.targetX = msg0
              unit.targetY = msg1
              unit.moveMode = 'knockback'
              unit.moving = Math.hypot(msg0 - unit.x, msg1 - unit.y) > 1e-4
            }
          }
          // 0x02 / 0x15 / 0x16 / invalid: do not misclassify as run or walk locomotion.
          break
        }
        if (
          unit.unitType === 'player' &&
          !unit.dead &&
          (unit.flags & 0x10000) === 0 &&
          unit.mode !== 0 &&
          unit.mode !== 17 &&
          is0x10 &&
          (rawMsg === 0x00 || rawMsg === 0x18)
        ) {
          // D2Client.dll 0x6fac9963 (0x00) / 0x6fac99a2 (0x18) -> 0x6fada070(unit, msg[0], msg[1]):
          // if target unit lookup fails, jump to 0x6fac98fa -> NU (1) / TN (5) with moving = false.
          const resolvedTarget =
            ev.target !== undefined ? this.getUnit(ev.target.unitType, ev.target.id) : undefined
          const isSelfTarget =
            ev.target !== undefined &&
            unitTypeFromId(ev.target.unitType) === 'player' &&
            this.selfId !== 0 &&
            ev.target.id === this.selfId
          if (!resolvedTarget && !isSelfTarget) {
            const inTown = isTownLevel(this.areaId)
            this.clearUnitCastState(unit)
            unit.targetUnit = undefined
            unit.moveMode = 'stop'
            unit.moving = false
            unit.mode = inTown ? 5 : 1
            if (this.selfId !== 0 && unit.id === this.selfId) {
              this._self.mode = unit.mode
              this._self.moving = false
            }
            break
          }
        }
      }
      if ((unit.dead || (unit.flags & 0x10000) !== 0) && unit.unitType !== 'monster') {
        break
      }
      const wasDead = unit.dead
      const now = this.resolveEventNowMs(nowMs)
      const moveMode = ev.mode ?? evAny.moveMode ?? 'walk'
      if (unit.unitType === 'monster' && wasDead) {
        const stopLife =
          typeof evAny.lifePct === 'number'
            ? evAny.lifePct
            : ev.npc?.opcode === 0x6d && typeof ev.npc.s[2] === 'number'
              ? ev.npc.s[2]
              : undefined
        const isExplicitStopResurrect =
          (moveMode === 'stop' || ev.npc?.cmd === 0x07) &&
          (unit.mode === 12 || unit.states.has(96)) &&
          stopLife !== undefined &&
          stopLife > 0
        if (!isExplicitStopResurrect) {
          // D2Client.dll 0x6fb5f309..0x6fb5f320: 0x6D increments base stat 0x148 unconditionally
          // before 0x6fada750(cmd=7), with no dead/mode/life gate.
          if (ev.npc?.opcode === 0x6d) {
            const nextPierceIdx = ((unit.stats.getBase(0x148, 0) | 0) + 1) | 0
            unit.stats.set(0x148, nextPierceIdx, 0)
            const npcFor148 = this.npcMotion.getUnit(uId)
            if (npcFor148) {
              npcFor148.stat148 = nextPierceIdx
            }
          }
          break
        }
        unit.reviveMonster(stopLife, 1)
        this.npcMotion.reviveMonster(uId, stopLife, 1)
        unit.diedAtMs = undefined
        this._deadSoundUnitIds.delete(unit.id)
        clearRevivedCorpseMarks113c(unit)
      }
      if (!unit.dead && typeof evAny.lifePct === 'number' && evAny.lifePct > 0) {
        unit.lifePct = evAny.lifePct
      }
      // Preserve active castState on monster cmd 0x13 (0x6fafdcf9/0x6fafe14d non-FHR hit) and early
      // player stop UnitMove packets (#1377); 0x6D NPCStop (cmd 7) NEVER rolls back monster Neutral mode.
      const isMonsterNpcCmd13 = unit.unitType === 'monster' && ev.npc?.cmd === 0x13
      const preserveActiveCast =
        isMonsterNpcCmd13 ||
        (unit.unitType === 'player' &&
          moveMode === 'stop' &&
          unit.castState !== undefined &&
          now < unit.castState.untilMs &&
          (!unit.castState.missileSpawned || now - unit.castState.startedAtMs <= 250))
      if (!preserveActiveCast && unit.castState !== undefined) {
        this.clearUnitCastState(unit)
      }

      if (unit.unitType === 'monster') {
        if (unit.x === 0 && unit.y === 0) {
          if (ev.from && (ev.from.x !== 0 || ev.from.y !== 0)) {
            unit.x = ev.from.x
            unit.y = ev.from.y
          } else if (ev.npc?.driftCheckAt && (ev.npc.driftCheckAt.x !== 0 || ev.npc.driftCheckAt.y !== 0)) {
            unit.x = ev.npc.driftCheckAt.x
            unit.y = ev.npc.driftCheckAt.y
          } else if (ev.to.x !== 0 || ev.to.y !== 0) {
            unit.x = ev.to.x
            unit.y = ev.to.y
          } else if (
            (this.isOwnMercUnitId(uId) || this.isOwnPetUnitId(uId)) &&
            (this._self.x !== 0 || this._self.y !== 0)
          ) {
            unit.x = this._self.x
            unit.y = this._self.y
          }
        }
        const existingNpc = this.npcMotion.getUnit(uId)
        if (!existingNpc) {
          this.npcMotion.spawnMonster({
            unitId: unit.id,
            classId: unit.classId,
            x: unit.x,
            y: unit.y,
            mode: unit.mode,
            direction: unit.direction,
            lifePct: unit.lifePct,
            isDead: unit.dead,
            ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
          })
        } else if (
          existingNpc.pDynamicPath &&
          PATH_GetXPosition(existingNpc.pDynamicPath) === 0 &&
          PATH_GetYPosition(existingNpc.pDynamicPath) === 0 &&
          (unit.x !== 0 || unit.y !== 0)
        ) {
          this.npcMotion.reassignMonster(uId, unit.x, unit.y)
        }
        if (!isMonsterNpcCmd13) {
          if (ev.velocityPercent !== undefined) {
            unit.velocityPercent = ev.velocityPercent
          }
          if (ev.pathType !== undefined) {
            unit.pathType = ev.pathType
          }
          unit.targetUnit = moveMode === 'stop' ? undefined : ev.target
        }
        let npcPayload: NpcCommandPayload113c
        if (ev.npc !== undefined) {
          npcPayload = ev.npc
        } else if (moveMode === 'stop') {
          const stopX = Math.round(ev.to.x)
          const stopY = Math.round(ev.to.y)
          npcPayload = {
            opcode: 0x6d,
            cmd: 0x07,
            s: [stopX, stopY, unit.lifePct || 128, 2, 0, 4, 0],
            driftCheckAt: { x: stopX, y: stopY },
          }
        } else if (ev.target !== undefined) {
          // Preserve exact 1.13c target unit type 0..5 (never fold object/missile/item/tile into monster 1).
          const targetTypeId = unitTypeToId(ev.target.unitType)
          npcPayload = {
            opcode: 0x68,
            cmd: moveMode === 'run' ? 0x18 : 0x00,
            s: [
              targetTypeId,
              ev.target.id,
              1,
              ev.pathType ?? PATHTYPE_TOWARD,
              ev.velocityPercent ?? 0,
              14,
              0,
            ],
            driftCheckAt:
              ev.from && (ev.from.x !== 0 || ev.from.y !== 0)
                ? { x: Math.round(ev.from.x), y: Math.round(ev.from.y) }
                : null,
          }
        } else if (moveMode === 'knockback') {
          const kbX = Math.round(ev.to.x)
          const kbY = Math.round(ev.to.y)
          const kbDist = Math.max(1, Math.round(Math.hypot(kbX - unit.x, kbY - unit.y)))
          npcPayload = {
            opcode: 0x67,
            cmd: 0x14,
            s: [kbX, kbY, kbDist, PATHTYPE_KNOCKBACK_CLIENT, 0, 128, 0],
            driftCheckAt: null,
          }
        } else {
          npcPayload = {
            opcode: 0x67,
            cmd: moveMode === 'run' ? 0x17 : 0x01,
            s: [
              Math.round(ev.to.x),
              Math.round(ev.to.y),
              1,
              ev.pathType ?? PATHTYPE_TOWARD,
              ev.velocityPercent ?? 0,
              14,
              0,
            ],
            driftCheckAt:
              ev.from && (ev.from.x !== 0 || ev.from.y !== 0)
                ? { x: Math.round(ev.from.x), y: Math.round(ev.from.y) }
                : null,
          }
        }
        // #119 Sanctuary (Issue #1277): when an undead monster is knocked back (cmd === 0x14 only;
        // 0x09=DD, 0x0E/0x0F=S2, 0x13=special are NOT knockback in D2Client.dll 0x6fb82e68)
        // while Sanctuary (state 47/100) is active on the monster or a nearby player, ensure tgtoverlay='cast_undead' (#79)
        // and cltmissilea='sanctuarybolt' are attached on the pulse frame.
        if (
          (ev.npc !== undefined ? ev.npc.cmd === 0x14 : moveMode === 'knockback') &&
          isMonsterUndead113c(unit)
        ) {
          let sanctuaryOwnerId: number | undefined
          if (unit.states.has(47) || unit.states.has(100) || this._self.states.has(47)) {
            sanctuaryOwnerId = this.selfId || 1
          } else {
            for (const u of this._units.values()) {
              if (u.unitType === 'player' && (u.states.has(47) || u.states.has(100))) {
                sanctuaryOwnerId = u.id
                break
              }
            }
          }
          if (sanctuaryOwnerId !== undefined) {
            if (!unit.overlays.some((o) => o.token === SANCTUARY_AURA_113C.tgtOverlay)) {
              this.attachUnitOverlay(unit, SANCTUARY_AURA_113C.tgtOverlay, false)
            }
            const hasBolt = Array.from(this._units.values()).some(
              (u) =>
                u.unitType === 'missile' &&
                u.missileKey === SANCTUARY_AURA_113C.cltMissileA &&
                Math.hypot(u.x - unit.x, u.y - unit.y) <= 2,
            )
            if (!hasBolt) {
              const bolt = this.spawnMissileByKey(
                SANCTUARY_AURA_113C.cltMissileA,
                unit.x,
                unit.y,
                unit.x,
                unit.y,
                {
                  ownerType: 'player',
                  ownerId: sanctuaryOwnerId,
                  sourceSkillId: SANCTUARY_AURA_113C.skillId,
                  skillLevel: 1,
                },
              )
              bolt.vx = 0
              bolt.vy = 0
            }
          }
        }
        // D2Client.dll 0x6fb5f309..0x6fb5f320 (S2C 0x6D NPCStop): unconditionally increment base
        // stat 0x148 (328, pierce_idx) via D2Common.#10587 (GetUnitBaseStat) -> inc -> #10887 before 0x6fada750(cmd=7).
        if (npcPayload.opcode === 0x6d) {
          const prevPierceIdx = unit.stats.getBase(0x148, 0) | 0
          unit.stats.set(0x148, (prevPierceIdx + 1) | 0, 0)
          const npcFor148 = this.npcMotion.getUnit(uId)
          if (npcFor148) {
            npcFor148.stat148 = prevPierceIdx
          }
        }
        this.npcMotion.applyCommandForUnit(uId, npcPayload)
        if (isMonsterNpcCmd13) {
          this.emitMonsterModeSound(unit, 13)
          if (!unit.dead) {
            this.triggerMonsterGetHitFx(unit)
          }
        }
        const npcCmdLife =
          npcPayload.opcode === 0x6d || ev.npc !== undefined
            ? resolveMonsterNpcLifeFromArgs113c(npcPayload.opcode, npcPayload.cmd, npcPayload.s)
            : undefined
        const moveLifeByte =
          typeof evAny.lifePct === 'number' && evAny.lifePct > 0
            ? evAny.lifePct
            : npcCmdLife !== undefined && npcCmdLife > 0
              ? npcCmdLife
              : undefined
        if (moveLifeByte !== undefined && !unit.dead) {
          unit.lifePct = moveLifeByte
        }
        syncMonsterLifeStat6AndRoster113c(
          this,
          unit,
          moveLifeByte ?? npcCmdLife,
          npcCmdLife === 0 || unit.dead,
          { reviveRosterFlags: true },
        )
        if (unit.mode === 0 || unit.mode === 3 || unit.mode === 13) {
          // D2Client.dll 0x6FADA6C0 -> 0x6FADA590: monster DT(0)/GH(3)/KB(13) elemental hit-class overlays.
          const monHitClass = ev.hitClass ?? unit.hitClass ?? 0
          if (monHitClass !== 0) {
            applyElementalHitClassOverlay0x6FADA590(this, unit, monHitClass)
          }
        }
        if (wasDead && !unit.dead) {
          unit.deathFxTriggered = false
          this._deadSoundUnitIds.delete(unit.id)
          clearRevivedCorpseMarks113c(unit)
          if (unit.lifePct <= 0) {
            unit.lifePct =
              typeof evAny.lifePct === 'number' && evAny.lifePct > 0
                ? evAny.lifePct
                : npcPayload.opcode === 0x6d && npcPayload.s[2] && npcPayload.s[2] > 0
                  ? npcPayload.s[2]
                  : 128
          }
          const existingPet = this._pets.get(unit.id)
          if (existingPet) {
            existingPet.isDead = false
            if (existingPet.lifePct <= 0) {
              existingPet.lifePct = unit.lifePct
              existingPet.lifePctScale = 128
            }
          }
        }
        break
      }

      const isSelfPlayer =
        unit.unitType === 'player' &&
        (is0x0F || is0x10 ? this.selfId !== 0 && unit.id === this.selfId : unit.id === this.selfId || this.selfId === 0)
      if (
        isSelfPlayer &&
        unit.x === 0 &&
        unit.y === 0 &&
        (this._self.x !== 0 || this._self.y !== 0)
      ) {
        unit.x = this._self.x
        unit.y = this._self.y
      }
      // D2Client.dll 0x6fac9939 (0x01) / 0x6fac9973 (0x17): move-to-location (0x6fada040(msg[0], msg[1])),
      // never move-to-target — do not attach targetUnit, overwrite coords from an unrelated unit, or force moving.
      const is0x10LocCmd = is0x10 && (ev.moveType === 0x01 || ev.moveType === 0x17)
      const effectiveTarget = is0x10LocCmd ? undefined : ev.target
      const isSelfActiveTargetChase =
        isSelfPlayer &&
        moveMode !== 'stop' &&
        (this._pendingMeleeAttack !== null || effectiveTarget !== undefined)
      const isRemotePlayer = unit.unitType === 'player' && !isSelfPlayer
      const snapLimit =
        moveMode === 'knockback'
          ? 10
          : isRemotePlayer
            ? 15
            : moveMode === 'run'
              ? 7
              : 5

      if (!is0x0F && !is0x10) {
        if (ev.from && (ev.from.x !== 0 || ev.from.y !== 0)) {
          if (unit.x === 0 && unit.y === 0) {
            unit.x = ev.from.x
            unit.y = ev.from.y
          } else {
            const maxDelta = Math.max(Math.abs(ev.from.x - unit.x), Math.abs(ev.from.y - unit.y))
            if (maxDelta > snapLimit) {
              unit.x = ev.from.x
              unit.y = ev.from.y
            }
          }
        } else if (moveMode === 'stop' || (unit.x === 0 && unit.y === 0)) {
          if (ev.to.x !== 0 || ev.to.y !== 0) {
            unit.x = ev.to.x
            unit.y = ev.to.y
          }
        }
      }
      let targetX =
        is0x10LocCmd && ev.rawTargetType !== undefined ? ev.rawTargetType : ev.to.x
      let targetY =
        is0x10LocCmd && ev.rawTargetId !== undefined ? ev.rawTargetId : ev.to.y
      if (
        effectiveTarget &&
        ((targetX === 0 && targetY === 0) ||
          (ev.from !== undefined && targetX === ev.from.x && targetY === ev.from.y))
      ) {
        const targetUnit = this.getUnit(effectiveTarget.unitType, effectiveTarget.id)
        if (targetUnit && (targetUnit.x !== 0 || targetUnit.y !== 0)) {
          targetX = targetUnit.x
          targetY = targetUnit.y
        } else if (
          unitTypeFromId(effectiveTarget.unitType) === 'player' &&
          (effectiveTarget.id === this.selfId || this.selfId === 0) &&
          (this._self.x !== 0 || this._self.y !== 0)
        ) {
          targetX = this._self.x
          targetY = this._self.y
        }
      }
      const effectiveMoveMode =
        isSelfPlayer && moveMode === 'run' && isSelfStaminaExhausted(this) ? 'walk' : moveMode
      unit.targetX = targetX
      unit.targetY = targetY
      if (!preserveActiveCast) {
        unit.targetUnit = effectiveMoveMode === 'stop' ? undefined : effectiveTarget
      }
      unit.moveMode = effectiveMoveMode
      unit.moving =
        effectiveMoveMode !== 'stop' &&
        (Math.hypot(targetX - unit.x, targetY - unit.y) > 1e-4 || effectiveTarget !== undefined)
      if (ev.velocityPercent !== undefined) {
        unit.velocityPercent = ev.velocityPercent
      } else if (unit.unitType === 'player') {
        unit.velocityPercent = undefined
      }
      if (ev.pathType !== undefined) {
        unit.pathType = ev.pathType
      }
      if (unit.moveMode !== 'stop' || Math.hypot(targetX - unit.x, targetY - unit.y) > 0.15) {
        if (targetX !== 0 || targetY !== 0) {
          unit.faceToward(targetX, targetY, false)
        }
      }
      if (unit.unitType === 'player' && unit.mode !== 0 && unit.mode !== 17) {
        const inTown = isTownLevel(this.areaId)
        if (effectiveMoveMode === 'stop') {
          if (!preserveActiveCast) {
            unit.mode = inTown ? 5 : 1
          }
        } else if (effectiveMoveMode === 'run') {
          unit.mode = 3
        } else if (effectiveMoveMode === 'knockback') {
          unit.mode = 19
        } else {
          unit.mode = inTown ? 6 : 2
        }
        if (effectiveMoveMode !== 'stop') {
          unit.castState = undefined
          unit.activeSeqMode = undefined
        } else if (unit.mode !== 18) {
          unit.activeSeqMode = undefined
        }
        if (unit.mode === 2 || unit.mode === 3 || unit.mode === 6) {
          const speedInfo = this.resolvePlayerAnimSpeed(unit.mode, unit.id)
          unit.modeDurationMs = undefined
          unit.modeUntilMs = undefined
          unit.animStepSpeed256 = speedInfo.stepSpeed256
          unit.animEffRate = speedInfo.effRate
          if (unit.id === this.selfId || this.selfId === 0) {
            this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
          }
        }
      }
      if (isSelfPlayer) {
        if (is0x0F || is0x10 || (isSelfActiveTargetChase && (unit.x !== 0 || unit.y !== 0))) {
          // 0x0F / 0x10 already ran 0x6fada1b0 drift check; never blindly overwrite _self.x/y with ev.from.
          this._self.x = unit.x
          this._self.y = unit.y
        } else if (ev.from && (ev.from.x !== 0 || ev.from.y !== 0)) {
          this._self.x = ev.from.x
          this._self.y = ev.from.y
        } else if (ev.to.x !== 0 || ev.to.y !== 0) {
          this._self.x = ev.to.x
          this._self.y = ev.to.y
        }
        if (targetX !== 0 || targetY !== 0) {
          this._self.targetX = targetX
          this._self.targetY = targetY
        }
        this._self.mode = unit.mode
        this._self.moving =
          moveMode !== 'stop' && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)
      }
      break
    }

    case 'UnitReassign': {
      // D2Client.dll 0x6FB5F664..0x6FB5F66D: lookup via 0x6FB54E20; NULL returns immediately (no phantom unit).
      const unit = this.getUnit(ev.unitType, ev.id)
      if (!unit) break
      const now = this.resolveEventNowMs(nowMs)
      // Never hijack selfId when selfId === 0 (0x6FB5F6EC compares directly against gpPlayer [0x6FBCBBFC]).
      const isSelfPlayer =
        unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId
      const isDeadPlayer =
        unit.unitType === 'player' &&
        (unit.dead ||
          unit.mode === 0 ||
          unit.mode === 17 ||
          (isSelfPlayer && (this._isSelfDead || this._self.isDead)))
      const isDeadMonster =
        unit.unitType === 'monster' && (unit.dead || unit.mode === 0 || unit.mode === 12)
      // D2Client.dll 0x6FB57E80..0x6FB57EBF: UNITFLAG_DEAD (0x10000), monster DT(0)/DD(12), or
      // player DT(0)/DD(17) skips teleportation completely and NEVER clears the dead flag.
      // Control still returns to 0x6FB5F687..0x6FB5F6EB to refresh nAct and collision masks.
      if (isDeadPlayer || isDeadMonster || unit.dead) {
        if (unit.unitType === 'monster') {
          this._monsters.set(unit.id, unit)
        }
        refreshUnitActAndCollisionOnReassign113c(this, unit, this.areaId)
        break
      }
      const roomAreaId = isSelfPlayer ? this.resolveAreaFromRevealedRooms(ev.at.x, ev.at.y) : 0
      const targetAreaId = roomAreaId > 0 ? roomAreaId : (ev.areaId ?? this.areaId)
      if (isSelfPlayer && targetAreaId > 0 && targetAreaId !== this.areaId) {
        this.areaId = targetAreaId
        this.syncPlayerTownModes()
      }
      // D2Client.dll 0x6FB57EDB..0x6FB57F23 -> 0x6FAC0EA0: when local player reassigns with
      // snap (u8@0xA) != 0 and the active used skill lacks the warp flag (skillHasWarp113c),
      // trigger the 500 ms (0x1F4) warp fade timer ([0x6FBCC554] = now + 500).
      if (isSelfPlayer && ev.snap) {
        const usedSkillId = (unit.castState ?? this._self.castState)?.skillId
        if (usedSkillId === undefined || !isSkillsTxtRow113c(usedSkillId) || !skillHasWarp113c(usedSkillId)) {
          this._warpFadeUntilMs = now + WARP_FADE_DURATION_MS_113C
        }
      }
      // 1.13c D2Client.dll 0x6FB5F640 -> 0x6FB57E20:
      // S2C 0x15 ReassignPlayer repositions the unit's DynamicPath and drops its walk/run path,
      // but does NOT clear an active cast/skill animation (mode 10 PLRMODE_CAST for Teleport #54,
      // mode 18 PLRMODE_SEQUENCE for Dragon Flight #275, etc.). Clearing castState on the action
      // frame prematurely unlocked the cast backswing across all 7 classes.
      const preserveActiveCast =
        unit.unitType === 'player' &&
        unit.castState !== undefined &&
        now < unit.castState.untilMs &&
        (!isTownLevel(targetAreaId) || isSkillAllowedInTown(unit.castState.skillId))
      if (!preserveActiveCast && unit.castState !== undefined) {
        this.clearUnitCastState(unit)
      }
      if (unit.unitType === 'monster') {
        this._monsters.set(unit.id, unit)
        unit.x = ev.at.x
        unit.y = ev.at.y
        unit.targetX = ev.at.x
        unit.targetY = ev.at.y
        unit.moving = false
        unit.moveMode = 'stop'
        unit.targetUnit = undefined
        const pet = this._pets.get(unit.id)
        if (pet) {
          if (pet.classId === 0 && unit.classId > 0) {
            ;(pet as { classId: number }).classId = unit.classId
          }
          unit.ownerType = 'player'
          unit.ownerId = pet.ownerId || this.selfId
        }
        if (!this.npcMotion.getUnit(ev.id)) {
          this.npcMotion.spawnMonster({
            unitId: unit.id,
            classId: unit.classId,
            x: ev.at.x,
            y: ev.at.y,
            mode: unit.mode,
            direction: unit.direction,
            lifePct: unit.lifePct,
            isDead: false,
          })
        } else {
          this.npcMotion.reassignMonster(ev.id, ev.at.x, ev.at.y)
        }
        refreshUnitActAndCollisionOnReassign113c(this, unit, this.areaId)
        break
      }
      unit.x = ev.at.x
      unit.y = ev.at.y
      unit.targetX = ev.at.x
      unit.targetY = ev.at.y
      unit.moving = false
      unit.moveMode = 'stop'
      unit.targetUnit = undefined
      // D2Client.dll 0x6FB57E20 -> 0x6FB57D50: post-warp neutral refresh (1 <-> 5) runs for BOTH local and remote
      // players ONLY when already in neutral/town-neutral (mode 1 or 5), never forcing walk/run/cast modes.
      const unitTargetArea =
        this.resolveAreaFromRevealedRooms(ev.at.x, ev.at.y) || targetAreaId || this.areaId
      if (isSelfPlayer) {
        this._self.x = ev.at.x
        this._self.y = ev.at.y
        this._self.targetX = ev.at.x
        this._self.targetY = ev.at.y
        if (targetAreaId > 0 && targetAreaId !== this.areaId) {
          this.areaId = targetAreaId
        }
        if (unit.lifePct <= 0 && this._self.life > 0) {
          unit.lifePct =
            this._self.maxLife > 0
              ? Math.max(1, Math.round((this._self.life / this._self.maxLife) * 128))
              : 128
        }
        if (!preserveActiveCast && (unit.mode === 1 || unit.mode === 5)) {
          unit.mode = isTownLevel(this.areaId) ? 5 : 1
        }
        this._self.mode = unit.mode
        this._self.moving = false
        this.syncPlayerTownModes()
        this.reconcileOwnMercOwnerAndPosition(this._self.x, this._self.y)
      } else if (unit.unitType === 'player' && (unit.mode === 1 || unit.mode === 5)) {
        unit.mode = isTownLevel(unitTargetArea) ? 5 : 1
      }
      refreshUnitActAndCollisionOnReassign113c(this, unit, targetAreaId)
      break
    }

    case 'UnitOverlay': {
      // S2C 0x11, D2Client 0x6FB5DAA0: find the unit in the client unit table of wire type `rawUnitType`
      // (0x6fb5dab8 -> 0x6FB54E20). The server sends type 6 / id 0xFFFFFFFF when it has no unit; no client
      // table exists for it, so the lookup fails and the packet is ignored, as is any unknown unit (0x6fb5dac7).
      if (!Number.isInteger(ev.rawUnitType) || ev.rawUnitType < 0 || ev.rawUnitType > 5) break
      const unit = this.getUnit(ev.rawUnitType as UnitTypeId, ev.id)
      if (!unit) break
      // D2Client.dll 0x6fb5dad9: cmp edi, [sgptDataTables+0xbc0]; jge ret.
      if (
        !Number.isInteger(ev.overlayIndex) ||
        ev.overlayIndex < 0 ||
        ev.overlayIndex >= OVERLAY_TXT_ROWS.length
      ) {
        break
      }
      this.attachServerOverlay(unit, ev.overlayIndex)
      // D2Client.dll 0x6fb5daf2..0x6fb5db22: hardcoded unit sound triggers inline after 0x6fb1b300:
      // 0x97 (151 steallife) -> 0x18C (396 impact_steal_life); 0x98 (152 stealmana) -> 0x18D (397 impact_steal_mana).
      if (ev.overlayIndex === 0x97 || ev.overlayIndex === 0x98) {
        this.pushSoundRequest({
          soundId: ev.overlayIndex === 0x97 ? 0x18c : 0x18d,
          unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
        })
      }
      break
    }

    case 'UnitHoverTextClear':
    case 'UnitOverhead' as any: {
      // S2C 0x76, D2Client 0x6FB5D370: look the unit up in the table of wire type `rawUnitType`; an unknown
      // unit (or type 6 / id 0xFFFFFFFF) is ignored. Only the overhead hover message (unit+0xA4) is freed —
      // mode, HP and ISDEAD are untouched, so a dead unit stays dead (Refs #916).
      const rawUnitType = Number(ev.rawUnitType ?? (ev as any).unitType ?? -1)
      const rawUnitId = Number(ev.id ?? (ev as any).unitId ?? 0)
      if (!Number.isInteger(rawUnitType) || rawUnitType < 0 || rawUnitType > 5) break
      const unit = this.getUnit(rawUnitType as UnitTypeId, rawUnitId)
      if (!unit) break
      unit.overheadText = undefined
      unit.overheadExpireMs = undefined
      unit.overheadColor = undefined
      ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
      break
    }

    case 'UnitMode': {
      const uId = Number(ev.id ?? ev.unitId ?? (ev as any).unit?.id ?? 0)
      const uType: UnitType = ev.unitType ?? (ev as any).unit?.unitType ?? 1
      if (
        !this._drainingQueuedUnitPacket &&
        (ev.source === 0x0e ||
          ev.eventCode !== undefined ||
          this.deferUnitPackets113c ||
          (ev as { deferToUnitQueue113c?: boolean }).deferToUnitQueue113c === true)
      ) {
        // S2C 0x0C, 0x0D, 0x0E, 0x69, 0x6A, 0x6B, 0x6C (D2Client 0x6fb5ce20 -> 0x6fb5bc60 / 0x6fb5bc40 -> 0x6fb5c630, #1708):
        // look up the existing unit via D2Client_FindUnit (0x6fb59600); if not found, drop the packet. Otherwise append
        // to the per-unit FIFO packet queue (unit+0xd8) to be drained at the end of the unit's 25 Hz tick
        // (0x6fadb1e0 -> 0x6fb5bc20).
        this.enqueueUnitPacket113c(uType, uId, ev)
        break
      }
      const existedBefore = this.getUnit(uType, uId) !== undefined
      // S2C 0x0C / 0x0D / 0x0E (D2Client.dll 0x6fb5cf0b..0x6fb5cf32): unknown unit is dropped without fabricating a phantom entity.
      const unit =
        ev.source === 0x0c || ev.source === 0x0d || ev.source === 0x0e
          ? this.getUnit(uType, uId)
          : this.ensureWorldOrGroundUnit(uType, uId)
      if (!unit) break
      if (!existedBefore && unit.unitType === 'monster' && ev.mode === 12) {
        unit.dead = true
        unit.deathFxTriggered = true
        if (unit.id > 0) {
          this._deadSoundUnitIds.add(unit.id)
        }
      }
      this.applyUnitModeImmediate(unit, ev, nowMs)
      break
    }

    case 'Interact': {
      const actorType: UnitType = ev.actor?.unitType ?? ev.unit?.unitType ?? ev.unitType ?? 0
      const actorId = Number(ev.actor?.id ?? ev.unit?.id ?? ev.unitId ?? (this.selfId || 1))
      const unit = this.ensureWorldOrGroundUnit(actorType, actorId)
      if (!unit || unit.dead) break
      let targetX = unit.x
      let targetY = unit.y
      if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
        targetX = Number(ev.target.x ?? unit.x)
        targetY = Number(ev.target.y ?? unit.y)
      } else if (ev.target && typeof ev.target === 'object' && 'unitType' in ev.target) {
        unit.targetUnit = ev.target
        const targetUnit = this.getUnit(ev.target.unitType, ev.target.id)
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
        const npcUnit = this.npcMotion.getUnit(unit.id)
        if (npcUnit?.pDynamicPath) {
          D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, unit.targetDirection)
        }
      }
      break
    }

    case 'SkillCast': {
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
          break
        }
        const ownerType = ev.owner ? unitTypeFromId(ev.owner.unitType) : 'player'
        const ownerId = ev.owner?.id ?? 0
        const ownerUnit = ev.owner ? this.getUnit(ev.owner.unitType, ev.owner.id) : undefined
        const startX = ev.at ? Number(ev.at.x) : (ownerUnit?.x ?? this._self.x)
        const startY = ev.at ? Number(ev.at.y) : (ownerUnit?.y ?? this._self.y)
        let targetX = startX
        let targetY = startY
        if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
          targetX = Number(ev.target.x ?? startX)
          targetY = Number(ev.target.y ?? startY)
        }
        this.spawnMissileByKey(missileKey, startX, startY, targetX, targetY, {
          id: casterId > 0 ? casterId : undefined,
          classId: missileClassId,
          ownerType,
          ownerId,
          skillLevel: level,
          ...(typeof (ev as { pierce?: unknown }).pierce === 'number'
            ? { pierceRemaining: Number((ev as { pierce?: number }).pierce) }
            : {}),
        })
        break
      }

      if (ev.triggered === true) {
        // S2C 0x99 / 0x9A (D2Client.dll 0x6fb5f0f0 / 0x6fb5f090 -> 0x6fb79030):
        // both units must exist (0x99) or both coordinates be non-zero (0x9A).
        const caster = this.getUnit(casterType, casterId)
        if (!caster) break
        const triggerParam = ((ev as { param?: number }).param ?? 0) & 0xffff
        if (ev.target && typeof ev.target === 'object' && 'x' in ev.target) {
          const tx = Number(ev.target.x)
          const ty = Number(ev.target.y)
          if (!tx || !ty) break
          executeTriggeredSkill0x6FB79030(this, caster, undefined, skillId, level, tx, ty, triggerParam)
        } else {
          const ref = ev.target as UnitRef | undefined
          const tgt = ref ? this.getUnit(ref.unitType, ref.id) : undefined
          if (!tgt) break
          executeTriggeredSkill0x6FB79030(this, caster, tgt, skillId, level, 0, 0, triggerParam)
        }
        break
      }
      if (
        !this._drainingQueuedUnitPacket &&
        (this.deferUnitPackets113c || (ev as { deferToUnitQueue113c?: boolean }).deferToUnitQueue113c === true)
      ) {
        // S2C 0x4C, 0x4D (D2Client 0x6fb5ce20 -> 0x6fb5bc60 -> 0x6fb5c630, #1708):
        // look up the existing unit via D2CLIENT_FindServerSideUnit (0x6fb59600); if not found, drop the packet.
        // Otherwise append to unit+0xd8 to be drained at the end of the unit's 25 Hz tick (0x6fadb1e0 -> 0x6fb5bc20).
        this.enqueueUnitPacket113c(casterType, casterId, ev)
        break
      }
      // D2Client.dll 0x6fb5f1d3 (0x4C) / 0x6fb5f163 (0x4D): `test ecx, ecx; je ret` — drop when caster unit is absent.
      const unit = this.getUnit(casterType, casterId)
      if (!unit || unit.dead) break
      // D2Client.dll 0x6fb51cf8..0x6fb51d0c: reject out-of-range 32-bit skill IDs (e.g. 0x4D with non-zero high 16 bits).
      if (!isSkillsTxtRow113c(skillId)) break

      const now = this.resolveEventNowMs(nowMs)
      if (unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)) {
        this._pendingMeleeAttack = null
      }
      const timeSinceLocalCast = now - this._lastLocalCastAtMs
      const isSelfEcho =
        unit.unitType === 'player' &&
        (unit.id === this.selfId || this.selfId === 0) &&
        skillId === this._lastLocalCastSkillId &&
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
          const targetUnit = this.getUnit(targetRef.unitType, targetRef.id)
          if (targetUnit) {
            targetX = targetUnit.x
            targetY = targetUnit.y
          } else if (unitTypeFromId(targetRef.unitType) === 'player' && targetRef.id === this.selfId) {
            targetX = this._self.x
            targetY = this._self.y
          }
        }
      }
      if (
        (skillId === 41 || skillId === 230 || skillId === 266) &&
        unit.castState &&
        unit.castState.skillId === skillId &&
        now < unit.castState.untilMs
      ) {
        const isSelfCaster = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
        this._lastLocalCastSkillId = -1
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
        refreshChannelCltSt15Or8_113c(this, unit, unit.castState, skillId, isSelfCaster, !isSelfEcho)
        if (isSelfCaster) {
          this._self.castState = unit.castState
        }
      } else if (isSelfEcho) {
        this._lastLocalCastSkillId = -1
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
          this.applySkillCastToUnit(unit, skillId, targetX, targetY, level, false, nowMs)
        }
      } else {
        this.applySkillCastToUnit(unit, skillId, targetX, targetY, level, true, nowMs)
      }
      break
    }

    case 'ProtocolSync': {
      // S2C 0x92 RemoveUnitItems (D2Client.dll 0x6fb5e230 -> 0x6fb34c60):
      // Looks up any unit (unitType 0..5, unitId) via 0x6fb54e20 and strips all equipped items (nodePage 3)
      // plus active inventory charms (nodePage 1 where D2Common.#11057 != 0). Never touches trade state.
      if (ev.opcode === 0x92 && ev.unit) {
        const rawType = ev.unit.rawUnitType
        const unitId = ev.unit.id >>> 0
        if (Number.isInteger(rawType) && rawType >= 0 && rawType <= 5) {
          const targetUnit = this.getUnit(rawType as UnitTypeId, unitId)
          if (targetUnit) {
            if (rawType === 0) {
              const isSelfTarget = this.selfId !== 0 && unitId === this.selfId
              if (isSelfTarget) {
                // D2Client.dll 0x6FB34D12: reset living player to neutral mode (cmd 7) before stripping items.
                if (!targetUnit.dead && targetUnit.mode !== 0 && targetUnit.mode !== 17) {
                  targetUnit.moving = false
                  targetUnit.mode = isTownLevel(this.areaId) ? 5 : 1
                  this._self.moving = false
                  this._self.mode = targetUnit.mode
                }
                // D2Client.dll 0x6FB34DAA -> D2Common.#11162 (0x6FD71710..0x6FD71747):
                // strips equipment, charms, AND all remaining inventory/belt/stash/cube/cursor nodes (preserving trade state).
                const removedAll = this._containers.clearAllPlayerInventory()
                for (const itemId of removedAll) {
                  if (!this._containers.ground.has(itemId) && !this._containers.allById.has(itemId)) {
                    this._units.delete(makeUnitKey('item', itemId))
                  }
                  targetUnit.deactivatedItemIds.delete(itemId)
                }
                targetUnit.deactivatedItemIds.clear()
                recalcUnitEquipment0x6FB32FE0(this, targetUnit)
              } else {
                const removedEq = this._containers.removePlayerEquipment(unitId)
                for (const itemId of removedEq) {
                  if (
                    !this._containers.ground.has(itemId) &&
                    !this._containers.isHeldInLocalPlayerContainer(itemId) &&
                    !this._containers.allById.has(itemId)
                  ) {
                    this._units.delete(makeUnitKey('item', itemId))
                  }
                  targetUnit.deactivatedItemIds.delete(itemId)
                }
                targetUnit.deactivatedItemIds.clear()
                this.syncPlayerSetBonusStates(unitId)
                this.invalidatePlayerLightCache()
                this._remoteEquipmentRecalcSeq++
                targetUnit.equipmentRecalcSeq++
              }
            } else if (rawType === 1) {
              const ownMercId = resolveOwnMercId113c(this)
              if (unitId !== 0 && unitId === ownMercId) {
                const removedMerc = this._containers.clearMerc()
                for (const itemId of removedMerc) {
                  if (
                    !this._containers.ground.has(itemId) &&
                    !this._containers.isHeldInLocalPlayerContainer(itemId) &&
                    !this._containers.allById.has(itemId)
                  ) {
                    this._units.delete(makeUnitKey('item', itemId))
                  }
                  targetUnit.deactivatedItemIds.delete(itemId)
                }
              }
              const removedRemoteMerc = this._containers.removeMercEquipment(unitId)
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
        const unit = this.getUnit('monster', me.monsterId)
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
          applyMonsterModifierEffects0x6FAD0F20(this, unit, slots)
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
          const motionUnit = this.npcMotion.getUnit(ev.unit.id)
          if (motionUnit) {
            motionUnit.dwFlags = (motionUnit.dwFlags | UNITFLAG_SELECTABLE) >>> 0
            this.npcMotion.setNpcInteractionLock(ev.unit.id, false)
          }
          const cur = this._npcInteraction
          if (cur.npcId !== null && cur.npcId !== ev.unit.id) {
            this.npcMotion.setNpcInteractionLock(cur.npcId, false)
          }
          this._containers.clearShop()
          this._awaitingArtisanConfirmNpcId = null
          this._npcInteraction = {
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
          this.closeCancelablePanels()
        }
      } else if (ev.opcode === 0x5f && (ev.portalFlags !== undefined || ev.playerData2C !== undefined)) {
        // S2C 0x5F PortalFlags (D2Client.dll 0x6fb5c050 -> D2Common.#10073):
        // 0x6fb5c055 requires local player unit allocated (`g_pPlayerUnit != NULL`) before writing `pPlayerData+0x2C`.
        if (this.selfId !== 0 && this.getUnit('player', this.selfId)) {
          this._self.portalFlags = (ev.portalFlags ?? ev.playerData2C ?? 0) >>> 0
        }
      } else if (ev.opcode === 0xa6 && ev.runewordUpdate) {
        // S2C 0xA6 UpdateRunewordTable (D2Client.dll 0x6fb5bf20 -> D2Common.#10005 0x6fdc0ff0):
        // Only subType === 0 updates the runtime Runes.txt table (`0x6fb5bf23: test al, al; jne ret`).
        // Sparse Map storage preserves exact 0x120-byte records & logical `gnRunes = maxIndex + 1` without
        // allocating a dense array for large indices (e.g. 0xFFFF).
        const rw = ev.runewordUpdate
        if (rw.subType === 0 && rw.recordBytes.byteLength >= RUNES_BIN_RECORD_SIZE_113C) {
          const idx = rw.recordIndex & 0xffff
          this._dynamicRunewordRecords.set(idx, parseRunesBinRecord113c(rw.recordBytes))
          if (this._dynamicRunewordCount <= idx) {
            this._dynamicRunewordCount = idx + 1
          }
        }
      }
      // S2C 0x16 UnitPositionUpdate (D2Client.dll 0x6fb5d9d0): drift check 0x6fada1b0 for every existing unit (types 0..5).
      if (ev.opcode === 0x16 && ev.entries) {
        for (const entry of ev.entries) {
          const unit = this.getUnit(entry.unitType, entry.id)
          if (!unit) continue
          if (unit.unitType === 'monster') {
            const npcUnit = this.npcMotion.getUnit(entry.id)
            if (npcUnit) {
              this.npcMotion.runDriftCheck0x6FADA1B0(npcUnit, entry.x, entry.y)
              this.syncClientUnitFromNpcMotion(npcUnit)
              continue
            }
          }
          applyUnitDriftCheck0x6FADA1B0(this, unit, entry.x, entry.y, 0)
        }
      }
      // S2C 0x93 PlayerSkillBonus (D2Client.dll 0x6fb5d3d0 -> 0x6fb50c40):
      // Adjusts native skill bonuses ([pSkill+0x2c], D2Common.#10886) matching elemType & SkillPage,
      // removes any skill whose effective level hits 0 (#10773), and refreshes passives (#10418).
      if (ev.opcode === 0x93 && ev.playerSkillUpdate) {
        const u = ev.playerSkillUpdate
        applyPlayerSkillBonus0x6FB50C40(this, u.playerId, u.value, u.skillGroup, u.mode)
      }
      // S2C 0x98 (D2Client.dll 0x6fafc3c0): monster lookup only, then pMonsterData+0x40 = value.
      if (ev.opcode === 0x98 && ev.evilHut) {
        const unit = this.getUnit('monster', ev.evilHut.monsterId)
        if (unit) unit.monsterData40 = ev.evilHut.value
      }
      break
    }

    case 'MonsterSpecial':
      // S2C 0xA4 (D2Client.dll 0x6fb5d760): `cmp ebx, [MonStats count]; jge` then 0x6fb1a0c0(classId, 0)
      // preloads the monster's graphics; the port queues the id for the art cache.
      if (ev.classId >= 0 && ev.classId < MONSTATS_HCIDX_COUNT) {
        this._monsterPreloadRequests.push(ev.classId)
      }
      break

    case 'UnloadAct':
      break

    case 'CreateMissile': {
      // S2C 0x73 CreateMissile (D2Client.dll 0x6fb5eee0 -> 0x6fb630f0):
      // 0x6fb630f6..0x6fb63129 validates 0 <= classId < sgptDataTables->nMissilesTxtRecordCount (684);
      // out-of-bounds classId returns NULL silently without fabricating a placeholder missile.
      const missileClassId = Number(ev.missileClassId ?? -1)
      if (
        !Number.isInteger(missileClassId) ||
        missileClassId < 0 ||
        !Object.prototype.hasOwnProperty.call(MISSILE_CLASS_ID_TO_KEY, missileClassId)
      ) {
        break
      }
      const missileKey = MISSILE_CLASS_ID_TO_KEY[missileClassId]
      if (!missileKey) break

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
              : this.selfId
      }
      const ownerUnit = ownerType !== undefined ? this.getUnit(ownerType, ownerId) : undefined
      const startX = ev.at ? Number(ev.at.x) : (ownerUnit?.x ?? this._self.x)
      const startY = ev.at ? Number(ev.at.y) : (ownerUnit?.y ?? this._self.y)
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
      const missile = this.spawnMissileByKey(missileKey, startX, startY, targetX, targetY, {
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
      break
    }

    case 'UnitSkillEvent': {
      // S2C 0xA3 handler 0x6fb5efb0: the event needs the caster (0x6fb5efd7); the target lookup is not checked.
      // Skills.txt `progressive` -> 0x6fb52950, otherwise 0x6fb51b10 (`cltprgfunc1`); both run the SkillCltDoFunc
      // slot then dosound / tgtsound / tgtoverlay (see skill-prg-dispatch-113c.ts).
      const casterRawType = ev.caster.rawUnitType
      const targetRawType = ev.target.rawUnitType
      const casterUnit =
        Number.isInteger(casterRawType) && casterRawType >= 0 && casterRawType <= 5
          ? this.getUnit(casterRawType as UnitTypeId, ev.caster.id)
          : undefined
      if (!casterUnit) break
      const targetUnit =
        Number.isInteger(targetRawType) && targetRawType >= 0 && targetRawType <= 5
          ? this.getUnit(targetRawType as UnitTypeId, ev.target.id)
          : undefined
      applyUnitSkillEvent113c(this, {
        flag: ev.flag,
        skill: ev.skill,
        level: ev.level,
        caster: casterUnit,
        target: targetUnit,
        x: ev.x,
        y: ev.y,
      })
      break
    }

    case 'StatSet': {
      // 1.13c stat ids are 9-bit (ItemStatCost.txt). netproto still wraps some non-stat packets
      // (0x8000|op / 0x9000|op opaque envelopes) as pseudo StatSet events;
      // those must never enter a unit StatList.
      if (ev.stat < 0 || ev.stat > MAX_D2_STAT_ID) break
      this.invalidatePlayerLightCache()
      if (!ev.unit) {
        // S2C 0x19 / 0x1D..0x1F (D2Client.dll 0x6fb5edf0 -> D2Common.#10887 + 0x6fb5eb10 on gpPlayer).
        const selfUnit =
          this.selfId !== 0 ? this._units.get(makeUnitKey('player', this.selfId)) : undefined
        const currentMode = selfUnit ? selfUnit.mode : this._self.mode
        const prevSelfIsDead = this._self.isDead
        const isWireBaseAttr = ev.source === 0x1d || ev.source === 0x1e || ev.source === 0x1f
        const applyParam = isWireBaseAttr ? 0 : (ev.param ?? 0)
        this._self.applyStat(ev.stat, ev.value, applyParam)
        // D2Client.dll 0x6fb5eb2a..0x6fb5eb48 revives strictly when value !== 0 && mode === 17 (PLRMODE_DEAD).
        if (ev.stat === 6 && currentMode !== 17) {
          this._self.isDead = prevSelfIsDead
        }
        clearZeroLifeDeathInTown(this)
        if (selfUnit) {
          // S2C 0x19 carries a synthetic `param: 1` delta tag in stats.ts; D2Client.dll 0x6fb5ee9d
          // always passes layer/param 0 to D2Common.#10887 for 0x19..0x1F.
          const statParam =
            isWireBaseAttr || ev.source === 0x19 || (ev.stat === 14 && ev.param === 1)
              ? 0
              : (ev.param ?? 0)
          selfUnit.stats.set(ev.stat, this._self.stats.get(ev.stat, statParam), statParam)
          applyPlayerStatPostHook0x6FB5EB10(this, selfUnit, ev.stat, ev.value, true)
        } else {
          if (ev.stat === 6 && ev.value !== 0 && this._self.mode === 17) {
            this._isSelfDead = false
            this._self.isDead = false
            this._self.mode = 5
          }
          if (ev.stat === 0 || ev.stat === 2) {
            this.recalcSelfEquipment()
          } else if (ev.stat === 12) {
            refreshLocalPlayerItemsAndSkillsOnLevel0x6FB5C970(this, undefined)
            this.recalcSelfEquipment()
          }
        }
        if (ev.stat === 10 || ev.stat === 11) {
          downgradeSelfRunOnStaminaExhausted(this)
        }
      } else if (unitTypeFromId(ev.unit.unitType) === 'player') {
        // S2C 0x20 AttributeNotification (D2Client.dll 0x6fb5ed80):
        // 1. Lookup in player hash table [0x6fbba608] ONLY; return on miss (no phantom unit).
        // 2. Call D2Common.#10887(player, stat, val, 0); mirror to `_self` only when `selfId !== 0 && id === selfId`.
        // 3. Call 0x6fb5eb10(player, stat, val) for BOTH local and remote players.
        const playerUnit = this.getUnit('player', ev.unit.id)
        if (!playerUnit) break
        const statParam =
          ev.source === 0x20 ? 0 : ev.stat === 14 && ev.param === 1 ? 0 : (ev.param ?? 0)
        const isSelf = this.selfId !== 0 && playerUnit.id === this.selfId
        if (isSelf) {
          const prevSelfIsDead = this._self.isDead
          this._self.applyStat(ev.stat, ev.value, statParam)
          if (ev.stat === 6 && playerUnit.mode !== 17) {
            this._self.isDead = prevSelfIsDead
          }
          clearZeroLifeDeathInTown(this)
          playerUnit.stats.set(ev.stat, this._self.stats.get(ev.stat, statParam), statParam)
        } else {
          playerUnit.stats.set(ev.stat, ev.value, statParam)
        }
        applyPlayerStatPostHook0x6FB5EB10(this, playerUnit, ev.stat, ev.value, isSelf)
        if (isSelf && (ev.stat === 10 || ev.stat === 11)) {
          downgradeSelfRunOnStaminaExhausted(this)
        }
      } else if (ev.unit && (ev.unit.unitType === 4 || unitTypeFromId(ev.unit.unitType) === 'item')) {
        const itemId = ev.unit.id
        const item = findWorldItemById(this._containers, itemId)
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
            const clamped = updateItemChargedSkill113c(this._containers, item, targetLayer, reqCharges)
            if (clamped !== null) {
              const isLocalOwnedItem =
                this._containers.equipment.has(itemId) ||
                this._containers.isHeldInLocalPlayerContainer(itemId)
              if (skillId > 0 && isLocalOwnedItem) {
                this._self.skillCharges.set(skillId, clamped)
                if (clamped <= 0) {
                  // Depleting an item's charged copy leaves the player's own learned skill hand intact;
                  // only unlearned charged skills clear the hand.
                  const nativeEntry = this._self.skillEntries.get(skillId)
                  const nativeLevel = nativeEntry
                    ? (nativeEntry.baseLevel ?? nativeEntry.level ?? 0) + (nativeEntry.bonus ?? 0)
                    : 0
                  const shouldClearHand = (handItemId: number | undefined): boolean => {
                    if (nativeLevel > 0) return false
                    return handItemId === undefined || handItemId === 0xffffffff || handItemId === itemId
                  }
                  if (this._self.leftSkill === skillId && shouldClearHand(this._self.leftSkillItemId)) {
                    this._self.leftSkill = 0
                    this._self.leftSkillItemId = undefined
                  }
                  if (this._self.rightSkill === skillId && shouldClearHand(this._self.rightSkillItemId)) {
                    this._self.rightSkill = 0
                    this._self.rightSkillItemId = undefined
                  }
                }
              }
              this._containers.revision++
              this._containers.hudRevision++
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
              ;(item as any).stats = mutableStats
              if (ev.stat === 72) {
                ;(item as any).curDurability = ev.value
                ;(item as any).durability = ev.value
              } else if (ev.stat === 73) {
                ;(item as any).maxDurability = ev.value
              } else if (ev.stat === 70) {
                ;(item as any).quantity = ev.value
              } else if (ev.stat === 31) {
                ;(item as any).defense = ev.value
              } else if (ev.stat === 14) {
                ;(item as any).goldAmount = ev.value
              } else if (ev.stat === 194) {
                ;(item as any).totalSockets = ev.value
              }
              mutated = true
            }
            // D2Client.dll 0x6fb35a34..0x6fb35a96:
            //   stat != 0x46 (70) -> call 0x6fb32fe0(pPlayer) when gpPlayerUnit != NULL
            //   stat == 0x46 && (value | 0) > 0 -> clear 0x04 (TARGETING) and 0x4000 (NOEQUIP), NOT 0x100 (BROKEN).
            if (ev.stat !== 70) {
              if (this.selfId !== 0) {
                const selfUnit3e = this.getUnit('player', this.selfId)
                if (selfUnit3e) {
                  recalcUnitEquipment0x6FB32FE0(this, selfUnit3e)
                } else {
                  this.recalcSelfEquipment()
                }
              }
            } else if ((ev.value | 0) > 0) {
              const clearedT = syncItemFlagEverywhere(this, item, ITEM_FLAG_TARGETING, false)
              const clearedN = syncItemFlagEverywhere(this, item, ITEM_FLAG_NOEQUIP, false)
              if (clearedT || clearedN) mutated = true
            }
            if (mutated) {
              this._containers.revision++
              this._containers.hudRevision++
            }
          }
        }
      } else {
        const isMonsterTarget = unitTypeFromId(ev.unit.unitType) === 'monster'
        if (isMonsterTarget && this._merc && ev.unit.id === this._merc.mercId) {
          this._merc.stats.set(ev.stat, ev.value)
          if (ev.stat === 13) {
            this._merc.exp = ev.value
          }
        }
        const targetUnit = isMonsterTarget
          ? this.ensureWorldOrGroundUnit(ev.unit.unitType, ev.unit.id)
          : this.ensureUnit(ev.unit.unitType, ev.unit.id)
        if (!targetUnit) break
        targetUnit.stats.set(ev.stat, ev.value, ev.param ?? 0)
        if (this._merc && targetUnit.unitType === 'monster' && targetUnit.id === this._merc.mercId) {
          this._merc.stats.set(ev.stat, ev.value)
          if (ev.stat === 13) {
            this._merc.exp = ev.value
          }
        }
        if (targetUnit.unitType === 'monster' && (ev.stat === 6 || ev.stat === 7)) {
          const rawHp = normalizeMonsterHpStatValue(
            targetUnit.stats.get(6) ??
              (this._merc && targetUnit.id === this._merc.mercId
                ? this._merc.stats.get(6)
                : undefined),
          )
          const rawMaxHp =
            normalizeMonsterHpStatValue(
              targetUnit.stats.get(7) ??
                (this._merc && targetUnit.id === this._merc.mercId
                  ? this._merc.stats.get(7)
                  : undefined),
            ) ??
            (this._merc && targetUnit.id === this._merc.mercId
              ? computeEffectiveMercenaryStats(this as unknown as ClientWorld)?.maxHp
              : undefined)
          if (rawHp !== undefined && rawMaxHp !== undefined && rawMaxHp > 0) {
            const life128 =
              rawHp <= 0
                ? 0
                : Math.min(128, Math.max(1, Math.round((rawHp * 128) / rawMaxHp)))
            targetUnit.lifePct = life128
            const motionUnit = this.npcMotion.getUnit(targetUnit.id)
            if (motionUnit) {
              motionUnit.lifeByte = life128
            }
            if (this._merc && targetUnit.id === this._merc.mercId) {
              this._merc.lifePct = life128
              this._merc.lifePctScale = 128
              this._merc.isDead = rawHp <= 0 || this._deadMercNameId !== DEAD_MERC_NAME_ID_NONE
            }
            const pet = this._pets.get(targetUnit.id)
            if (pet) {
              pet.lifePct = life128
              pet.lifePctScale = 128
              pet.isDead = rawHp <= 0
            }
          }
        }
      }
      break
    }

    case 'WalkVerify': {
      // D2Client.dll 0x6fb5d950 -> 0x6fb5c140:
      // 1. Lookup gpPlayer [0x6fbcbbfc]; NULL -> return.
      // 2. D2Common.#10887(gpPlayer, STAT_STAMINA=10, stamina << 8, 0).
      // 3. 0x6fada1b0(gpPlayer, x, y, 0, (u16)(x + dx), (u16)(y + dy)) (L2 also verifies via predictor).
      // 4. Downgrade local player from run to walk if stamina is exhausted.
      const atX = ev.x ?? 0
      const atY = ev.y ?? 0
      const selfUnit = this.selfId !== 0 ? this._units.get(makeUnitKey('player', this.selfId)) : undefined
      if (!selfUnit) break
      const isMovementSkillActive =
        Boolean(
          selfUnit.castState &&
            (selfUnit.castState.skillId === 107 ||
              selfUnit.castState.skillId === 132 ||
              selfUnit.castState.skillId === 143 ||
              selfUnit.castState.skillId === 151),
        ) ||
        selfUnit.states.has(18) ||
        this._self.states.has(18)
      const isDeadSelf = selfUnit.dead || selfUnit.mode === 0 || selfUnit.mode === 17
      const canUpdatePos = !isMovementSkillActive && !isDeadSelf && atX !== 0 && atY !== 0

      this._self.applyLifeMana(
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
        applyUnitDriftCheck0x6FADA1B0(this, selfUnit, atX, atY, 0, leadTargetX, leadTargetY)
        selfUnit.x = atX
        selfUnit.y = atY
        this._self.x = atX
        this._self.y = atY
        if (!selfUnit.moving) {
          this._self.targetX = atX
          this._self.targetY = atY
        }
      }
      downgradeSelfRunOnStaminaExhausted(this)
      break
    }

    case 'LifeMana': {
      const atX = ev.at?.x ?? 0
      const atY = ev.at?.y ?? 0
      const selfUnit = this.selfId !== 0 ? this._units.get(makeUnitKey('player', this.selfId)) : undefined

      const wasModeZeroDeath = selfUnit?.mode === 0
      const prevSelfDead = this._isSelfDead
      const prevSelfIsDead = this._self.isDead
      this._self.applyLifeMana(
        ev.life,
        ev.mana,
        ev.stamina,
        selfUnit ? 0 : atX,
        selfUnit ? 0 : atY,
        ev.lifeRegen,
        ev.manaRegen,
      )
      clearZeroLifeDeathInTown(this)
      if (wasModeZeroDeath) {
        this._isSelfDead = prevSelfDead
        this._self.isDead = prevSelfIsDead
      } else if (ev.life > 0) {
        this._isSelfDead = false
        this._self.isDead = false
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
          this,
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
          this._self.states.has(18)
        if (wasUninitializedPos && (selfUnit.x !== 0 || selfUnit.y !== 0)) {
          this._self.x = selfUnit.x
          this._self.y = selfUnit.y
          if (!selfUnit.moving) {
            this._self.targetX = selfUnit.x
            this._self.targetY = selfUnit.y
          }
        } else if (!this.skipSelfTurnStep && drift.checked && !isMovementSkillActive) {
          // Standalone ClientWorld (without OnlineSession predictor, e.g. raw .d2cap replay):
          // follow validated non-zero live coordinates after 0x6fada1b0 without clobbering targetX/Y while moving
          // or snapping backward during active movement skills (Charge/Leap/LeapAttack/Whirlwind / state 18, #1307).
          selfUnit.x = atX
          selfUnit.y = atY
          this._self.x = atX
          this._self.y = atY
          if (!selfUnit.moving) {
            this._self.targetX = atX
            this._self.targetY = atY
          }
        }
        // D2Client.dll 0x6fb5ebe0 (0x95, 0x6fb5ec78) & 0x6fb5eca0 (0x18, 0x6fb5ed58):
        // When life != 0 and dwMode == 0x11 (17, PLRMODE_DEAD), transitions to mode 5 (PLRMODE_TNEUTRAL)
        // unconditionally (mov edi, 5; call 0x6FADA6C0) and clears UNITFLAG_DEAD (Issue #1709).
        if (ev.life > 0 && selfUnit.mode === 17) {
          selfUnit.mode = 5
          clearUnitDeadFlag0x6FB56210(selfUnit)
          selfUnit.dead = false
          this._self.mode = 5
        }
        if (ev.life > 0 && selfUnit.lifePct <= 0) {
          selfUnit.lifePct =
            this._self.maxLife > 0
              ? Math.max(1, Math.round((this._self.life / this._self.maxLife) * 128))
              : 128
        }
      }
      downgradeSelfRunOnStaminaExhausted(this)
      break
    }

    case 'Experience': {
      this._self.applyExperience(ev.value, ev.isDelta ?? false)
      const selfUnit =
        this.selfId !== 0 ? this._units.get(makeUnitKey('player', this.selfId)) : undefined
      if (selfUnit) selfUnit.stats.set(13, this._self.experience)
      break
    }

    case 'StateSkillEffect': {
      // D2Client.dll 0x6fb5f7f0 (S2C 0xA5 ForceStopSkill):
      // 1. Lookup existing unit via 0x6fb54e20; NULL -> return (never fabricate phantom unit).
      // 2. Bounds-check 0 <= u16@6 (skillId) < [sgptDataTables+0xba0] (357).
      // 3. Dispatch on i16 [SkillsTxt+0x2e] (srvdofunc) via jump table 0x6fb5f894 / index table 0x6fb5f8a4:
      //    - 0x43 (67: Charge #107, SerpentCharge #352) -> 0x6fadb4c0: skillFlags bit0=>|=2, clear STATE_UNINTERRUPTABLE (0x36=54)
      //    - 0x4c (76: Whirlwind #151) -> 0x6fb76450: skillFlags bit0=>|=2, stop loop sound 0x9e3 (2531)
      //    - 0x4d/0x4e (77: Leap #132, 78: Leap Attack #143) -> 0x6fb77290 -> 0x6fb76060: restore landing collision
      // 4. Unconditionally clear STATE_SKILL_MOVE (0x12=18) via D2Common.#10945.
      const unitRef = ev.unit ?? (ev as any).target
      if (!unitRef) break
      const unit = this.getUnit(unitRef.unitType, unitRef.id)
      if (!unit) break
      if (!Number.isInteger(ev.skillId) || ev.skillId < 0 || ev.skillId >= SKILLS_TXT_ROW_COUNT) {
        break
      }
      const isSelf = unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId
      const prevCastSkillId = unit.castState?.skillId
      const srvDoFunc = SKILL_FORCE_STOP_SRVDOFUNC_113C[ev.skillId] ?? 0
      switch (srvDoFunc) {
        case 0x43: {
          // 0x6fadb4c0: Charge (#107) / SerpentCharge (#352) — set bit 1 of usedSkillFlags (when bit 0 set)
          // and clear STATE_UNINTERRUPTABLE (54) WITHOUT clearing castState, so CltDo[37] (0x6FADB6E0)
          // executes radius-3 melee fallback & #436/#441 non-truncation on live 0xA5 packets.
          if (unit.usedSkillFlags !== undefined && (unit.usedSkillFlags & 0x01) !== 0) {
            unit.usedSkillFlags |= 0x02
          }
          unit.states.remove(STATE_UNINTERRUPTABLE_113C)
          if (isSelf) {
            this._self.states.delete(STATE_UNINTERRUPTABLE_113C)
          }
          break
        }
        case 0x4c: {
          // 0x6fb76450: Whirlwind (#151) — always stop looping sound 0x9e3 (2531) even without active castState
          if (unit.usedSkillFlags !== undefined && (unit.usedSkillFlags & 0x01) !== 0) {
            unit.usedSkillFlags |= 0x02
          }
          // Run CltDo[45] stop-phase cleanup before clearing an active Whirlwind castState (or a
          // still-reserved 0x0401 WW state without castState) so the destination collision pattern,
          // collisionMask (0x0401), and usedSkillFlags are never leaked (0x6FB764B0). When no WW
          // cast/reservation is active, leave usedSkillFlags at 0x03 per raw 0x6FB76450.
          // emitStopSound=false avoids double-stopping sound 2531 alongside clearUnitCastState / emitWhirlwindLoopStop113c.
          const hasActiveWhirlwind =
            prevCastSkillId === 151 ||
            (prevCastSkillId === undefined &&
              unit.usedSkillParams?.skillId === 151 &&
              unit.collisionMask === 0x0401)
          if (hasActiveWhirlwind && ((unit.usedSkillFlags ?? 0) & 0x03) === 0x03) {
            runCltDo45Whirlwind0x6FB764B0(this, unit, 151, false)
          }
          this.clearUnitCastState(unit)
          unit.states.remove(174)
          if (isSelf) {
            this._self.states.delete(174)
          }
          if (prevCastSkillId !== 151) {
            emitWhirlwindLoopStop113c(this, unit, isSelf)
          }
          break
        }
        case 0x4d:
        case 0x4e: {
          // 0x6fb77290 -> 0x6fb57e20 + 0x6fb76060: Leap (#132) / Leap Attack (#143) force-stop.
          // Clears reserved destination collision, repositions living unit to saved (Param1, Param2),
          // and restores footprint/move mask/pathType. Does NOT attach a 'dust' overlay.
          forceStopLeap0x6FB77290(this, unit)
          unit.altitude = 0
          unit.traj3d = undefined
          this.clearUnitCastState(unit)
          break
        }
        default: {
          // D2Client.dll 0x6fb5f854..0x6fb5f886: non-0x43/0x4C/0x4D/0x4E srvdofunc only clears STATE_SKILL_MOVE (0x12).
          break
        }
      }
      unit.states.remove(STATE_SKILL_MOVE_113C)
      if (isSelf) {
        this._self.states.delete(STATE_SKILL_MOVE_113C)
      }
      break
    }

    case 'StateSet': {
      const unitRef = ev.unit ?? (ev as any).target
      if (!unitRef) break
      // D2Client.dll 0x6fb5ded1 (0xA7), 0x6fb5dd94 (0xA8), 0x6fb5dbb4 (0xAA): NULL unit -> return immediately (no phantom unit).
      const unit = this.getUnit(unitRef.unitType, unitRef.id)
      if (!unit) break
      // S2C 0xAA lists several states; D2Client 0x6fb5db90 sets each one (0x6fb5dc03), including a
      // state whose stat list bailed out (the packet ends after it without calling StateSetFunc 0x6fb22530).
      const entries = ev.states ?? [{ state: ev.state, stats: ev.stats }]
      const isSelf = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
      for (const entry of entries) {
        const entryAborted0xAA = ev.origin === 0xaa && (entry as { complete?: boolean }).complete === false
        // D2Client.dll 0x6fb2377f / 0x6fb2254f: reject state IDs outside 0..gnStates-1 (185 in v1.13c).
        if (!Number.isInteger(entry.state) || entry.state < 0 || entry.state >= STATES_TXT_ROW_COUNT_113C) {
          if (entryAborted0xAA) break
          continue
        }
        const wasAlreadySet = unit.states.has(entry.state)
        // Capture pre-refresh statlist presence & stat 172 (UNITSTAT_alignment) BEFORE D2Common.#10343 clears entries.
        const hadStatListBefore = unit.stats.hasStateStatList(entry.state)
        let prevAlign = hadStatListBefore
          ? (readStateListStatParam0(unit.stats.getStateStats(entry.state), 172) ?? 0)
          : 4
        // D2Client.dll 0x6FB237A5..0x6FB237D1: States.txt notondead (+0x14 bit 0x80: #172 restinpeace, #173 corpseexp):
        // when unit is already in MONMODE_DEAD (12) or PLRMODE_DEAD (17), SetState ONLY sets the state bit (#10945)
        // and returns without playing onsound, clearing statlist, adding overlays, or running transform/hide logic.
        const isNotOnDeadFastPath = STATE_NOTONDEAD_113C.has(entry.state) && isUnitInDeadMode113c(unit)
        if (isNotOnDeadFastPath) {
          unit.states.add(entry.state)
          releasePredictedState113c(unit, entry.state)
          if (isSelf) {
            this._self.states.add(entry.state)
          }
        } else {
          // D2Client 0x6fb23760: States.txt onsound plays only when the state was not already set (0x6fb237fc).
          const stateOnSound = stateOnSoundRequest113c(unit, entry.state, wasAlreadySet)
          if (stateOnSound) this.pushSoundRequest(stateOnSound)
          // D2Client 0x6fb237d6..0x6fb237fa: if already active and States.txt `noclear` (+0x14 bit 4: #14/#151) is 0,
          // clear entries INSIDE the existing StatListEx via D2Common.#10343 WITHOUT freeing/unlinking the shell.
          if (wasAlreadySet && !STATE_NOCLEAR_113C.has(entry.state)) {
            unit.stats.clearStateStatEntries(entry.state)
            unit.states.removeStateStats(entry.state)
            if (isSelf) {
              this._self.stats.clearStateStatEntries(entry.state)
            }
          }
          unit.states.add(entry.state)
          // 0x6fb2382d -> 0x6FB22C80: States.txt castoverlay runs unconditionally on SetState (even on refresh!).
          playStateCastOverlay113c(this, unit, entry.state)
          releasePredictedState113c(unit, entry.state)
          if (isSelf) {
            this._self.states.add(entry.state)
          }
          // 0x6FB23832..0x6FB2386B: IsDead (0x6FB55440) && HasHideState (D2Common.#10341) ->
          // set UNITFLAGEX_NODRAW (0x40000), clear UNITFLAG_SELECTABLE (0x02), set UNITFLAG_NOSHADOW (0x20).
          if (isUnitDead0x6FB55440(unit)) {
            let hasHide = false
            for (const s of unit.states) {
              if (STATE_HIDE_113C.has(s)) {
                hasHide = true
                break
              }
            }
            if (hasHide) {
              unit.clientNoDraw = true
              unit.selectableCleared = true
              unit.flags = ((unit.flags & ~UNITFLAG_SELECTABLE) | 0x20) >>> 0
              if (unit.unitType === 'monster') {
                const npcUnit = this.npcMotion.getUnit(unit.id)
                if (npcUnit) {
                  npcUnit.dwFlags = ((npcUnit.dwFlags & ~UNITFLAG_SELECTABLE) | 0x20) >>> 0
                }
              }
            }
          }
          // 0x6FB23874..0x6FB2387A: States.txt transform (+0x10 bit 0x08) -> refresh unit gfx/mode (0x6FB234D0).
          if (STATE_TRANSFORM_113C.has(entry.state)) {
            applyTransformRefresh0x6FB234D0(this, unit, isSelf)
          }
        }
        if (entry.stats && entry.stats.length > 0) {
          // D2Client 0x6fb22610 -> D2Common.#10188: merge per `(statId, param)` (removing entries set to 0, keeping shell).
          const merged = unit.stats.mergeStateStats(entry.state, entry.stats)
          if (merged.length > 0) {
            unit.states.add(entry.state, merged)
          } else {
            unit.states.removeStateStats(entry.state)
          }
          if (isSelf) {
            this._self.stats.mergeStateStats(entry.state, entry.stats)
          }
          // 0x6FB22698..0x6FB226A5 -> 0x6FB559E0: UpdateMonsterAllegiance on stat 172 (UNITSTAT_alignment) change.
          for (const st of entry.stats) {
            if (st.statId === 172 && (st.param ?? 0) === 0) {
              updateMonsterAllegiance0x6FB559E0(this, unit, prevAlign, st.value)
              prevAlign = st.value
            }
          }
        }
        // D2Client StateSetFunc dispatch (`0x6fb22530`):
        // - `0xA7` (`0x6fb5dee2`): runs unconditionally after `SetState`.
        // - `0xA8` (`0x6fb5dea3`): runs ONLY when stat loop hit `0x1FF` (`ev.complete === true`).
        // - `0xAA` (`0x6fb5dcfa`): runs ONLY when that state's stat list completed (`entry.complete === true`).
        // - `0xA5`: does not call `0x6fb22530`.
        const runsSetFunc =
          ev.origin === undefined ||
          ev.origin === 0xa7 ||
          (ev.origin === 0xa8 && ev.complete === true) ||
          (ev.origin === 0xaa && (entry as { complete?: boolean }).complete === true)
        if (runsSetFunc) {
          dispatchStateSetFunc0x6FB22530(this, unit, entry.state, isSelf, {
            applyChangeClass: (u, stateStats) => {
              // States.txt #142 `changeclass` (StateSetFunc[5] @ 0x6FB235B0 -> 0x6FAFD610):
              // Requires monster + attached state 142 statlist; reads stat 355 (param 0) only (no global fallback),
              // allows hcIdx 0 (skeleton1), preserves prevMode === 8 (MONMODE_SKILL1) else NU (1), and for
              // newClassId === 543 (0x21F baalthrone) faces (x, y + 10) via D2Common.#10739.
              if (u.unitType !== 'monster' || !u.stats.hasStateStatList(142)) return
              // D2Common.#10680 returns 0 when stat 355 is absent from an attached StatListEx (e.g. value=0 skeleton1).
              const newClassId = readStateListStatParam0(stateStats, 355) ?? 0
              if (
                typeof newClassId !== 'number' ||
                !Number.isInteger(newClassId) ||
                newClassId < 0 ||
                newClassId >= MONSTATS_113C_ROWS.length
              ) {
                return
              }
              const prevMode = u.mode
              applyClientMonsterChangeClassOverlays113c(u, newClassId, () => this._nextOverlayId++)
              u.stats.set(67, 100, 0)
              u.stats.set(68, 100, 0)
              u.stats.set(69, 100, 0)
              u.stats.set(7, 0x8000, 0)
              u.stats.set(6, 0x8000, 0)
              seedMonsterInitStatsAndSkills0x6FAFD160(this, u, false)
              const [baseLightRadius, baseLightR, baseLightG, baseLightB] = monsterLight113c(newClassId)
              u.monsterLight =
                baseLightRadius > 0
                  ? { radius: baseLightRadius, r: baseLightR, g: baseLightG, b: baseLightB }
                  : undefined
              this.initMonsterPaletteIndex(u)
              if (u.bossMods && u.bossMods.length > 0 && u.bossMods[0] !== 0) {
                applyMonsterModifierEffects0x6FAD0F20(this, u, u.bossMods)
              }
              const nextMode = prevMode === 8 ? 8 : 1
              u.mode = nextMode
              const npcUnit = this.npcMotion.changeMonsterClass0x6FAFD610(u.id, newClassId, nextMode)
              // 0x6FB235F9..0x6FB2361A: newClassId === 0x21F (543 baalthrone) -> D2Common.#10739(pPath, x, y + 10, 1)
              if (newClassId === 543) {
                const bx = Math.floor(u.x)
                const by = Math.floor(u.y) + 10
                u.faceToward(bx, by, true)
                if (npcUnit?.pDynamicPath) {
                  D2COMMON_10160_PathUpdateDirection(npcUnit.pDynamicPath, u.targetDirection)
                  npcUnit.dwDirection = u.direction
                }
              }
            },
            applyRevive: (u) => {
              // D2Client.dll 0x6FB23560: clear 0x40, unconditionally force mode 1 (Neutral),
              // set 0x80000000 (UNITFLAG_ISREVIVE), and refresh dynamic path collision (#10704).
              updateUnitDwFlags113c(this, u, 0x40, 0x80000000)
              if (u.unitType !== 'monster') {
                u.mode = 1
                return
              }
              clearRevivedCorpseMarks113c(u)
              const reviveLife = u.lifePct > 0 ? u.lifePct : 128
              u.reviveMonster(reviveLife, 1)
              const revivedNpc = this.npcMotion.reviveMonster(u.id, reviveLife, 1, true)
              if (revivedNpc?.pDynamicPath) {
                u.collisionPattern = revivedNpc.pDynamicPath.dwCollisionPattern
              }
              u.diedAtMs = undefined
              this._deadSoundUnitIds.delete(u.id)
              const existingPet = this._pets.get(u.id)
              if (existingPet) {
                existingPet.isDead = false
                if (existingPet.lifePct <= 0) {
                  existingPet.lifePct = u.lifePct
                  existingPet.lifePctScale = 128
                }
              }
            },
          })
        }
        // D2Client.dll 0x6fb5db90: a stat-list bail-out terminates the entire 0xAA loop (protects synthetic events too).
        if (entryAborted0xAA) break
      }
      // 0x6FB226D8..0x6FB226EB -> D2Common.#10819: refresh anim speed across ALL player modes (not only locomotion 2/3/6)
      // so attackrate (68) / other_animrate (69) / velocitypercent (67) updates apply immediately in attack/cast/block/gethit.
      if (unit.unitType === 'player') {
        const speedInfo = this.resolvePlayerAnimSpeed(unit.mode, unit.id)
        unit.animStepSpeed256 = speedInfo.stepSpeed256
        unit.animEffRate = speedInfo.effRate
        if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
          this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
        }
      } else if (unit.unitType === 'monster') {
        syncMonsterNpcMotionState113c(this, unit)
      }
      break
    }

    case 'StateEnd': {
      const unitRef = ev.unit ?? (ev as any).target
      if (!unitRef) break
      // D2Client.dll 0x6fb5dd51..0x6fb5dd53 (0xA9): NULL unit or state >= gnStates (185, 0x6fb220c5/0x6fb2364f) -> return.
      if (!Number.isInteger(ev.state) || ev.state < 0 || ev.state >= STATES_TXT_ROW_COUNT_113C) break
      const unit = this.getUnit(unitRef.unitType, unitRef.id)
      if (!unit) break
      const isSelf = unit.unitType === 'player' && (unit.id === this.selfId || this.selfId === 0)
      const wasActive = unit.states.has(ev.state)
      // 1. StateRemFunc (`0x6fb220b0` @ `0x6fb5dd5d`) runs strictly BEFORE ClearState (`0x6fb23630` @ `0x6fb5dd65`)
      //    so all 12 remfunc slots & cltevent unlink inspect the still-attached state statlist.
      dispatchStateRemFunc0x6FB220B0(this, unit, ev.state, isSelf)
      // 2. ClearState (`0x6fb23630` @ `0x6fb5dd65`): frees statlist, plays `offsound` (0x6fb2369f),
      //    clears state bit (0x6fb236bb), removes cast/state overlays, plays `removerlay` (0x6fb236cd),
      //    runs transform refresh (0x6fb2373d -> 0x6fb234d0), and refreshes anim speed (#10819 at 0x6fb2374d).
      const offSnd = stateOffSoundRequest113c(unit, ev.state, wasActive)
      if (offSnd) {
        this.pushSoundRequest(offSnd)
      }
      unit.states.remove(ev.state)
      releasePredictedState113c(unit, ev.state)
      unit.stats.removeStateStats(ev.state)
      removeStateCastOverlay113c(unit, ev.state)
      if (wasActive) {
        playStateRemOverlay113c(this, unit, ev.state)
      }
      const stateOverlayTokens = STATE_OVERLAYS[ev.state]
      const pgsvToken = STATE_PGSV_OVERLAYS[ev.state]
      if (stateOverlayTokens || pgsvToken) {
        const tokensToRemove = new Set<string>(
          stateOverlayTokens
            ? (Array.isArray(stateOverlayTokens) ? stateOverlayTokens : [stateOverlayTokens]).map(
                (t) => String(t).toLowerCase(),
              )
            : [],
        )
        if (ev.state === 20) {
          tokensToRemove.add('chillarmor')
          tokensToRemove.add('chillingarmor')
        } else if (ev.state === 151) {
          for (let i = 1; i <= 3; i++) {
            tokensToRemove.add(`cyclonearmor${i}front`)
            tokensToRemove.add(`cyclonearmor${i}back`)
          }
        } else if (pgsvToken) {
          const prefix = pgsvToken.slice(0, -1).toLowerCase()
          for (let i = 1; i <= 3; i++) {
            tokensToRemove.add(`${prefix}${i}`)
          }
        }
        for (const tok of tokensToRemove) {
          removeOverlayVariantsByName0x6FB227F0(unit, tok)
        }
        unit.overlays = unit.overlays.filter(
          (o) => !tokensToRemove.has(o.token.toLowerCase()),
        )
      }
      if (isSelf) {
        this._self.states.delete(ev.state)
        this._self.stats.removeStateStats(ev.state)
      }
      if (STATE_TRANSFORM_113C.has(ev.state)) {
        applyTransformRefresh0x6FB234D0(this, unit, isSelf)
      }
      if (unit.unitType === 'player') {
        const speedInfo = this.resolvePlayerAnimSpeed(unit.mode, unit.id)
        unit.animStepSpeed256 = speedInfo.stepSpeed256
        unit.animEffRate = speedInfo.effRate
        if (isSelf && (unit.mode === 2 || unit.mode === 3 || unit.mode === 6)) {
          this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
        }
      } else if (unit.unitType === 'monster') {
        syncMonsterNpcMotionState113c(this, unit)
      }
      break
    }

    case 'WeaponSwitch': {
      // S2C 0x97 WeaponSwitch (1B, D2Client.dll 0x6fb5bf50):
      // Flips local weapon-set tab ([0x6fbcbc94] ^= 1) strictly when both Fog.#10227 (clientExpansion)
      // and game-flags expansion ([0x6fbc9854], written by S2C 0x01 GameFlags) are non-zero (#765).
      // Items and skills arrive separately via 0x9D action 0x17 and 0x23.
      if (this.clientExpansion && this.expansion) {
        this._self.weaponSet = this._self.weaponSet === 0 ? 1 : 0
      }
      break
    }

    case 'Item':
    case 'ItemEvent':
    case 'ItemAction':
    case 'WorldItemAction': {
      if (!ev.item && ev.action === 0x17) {
        if (this.clientExpansion && this.expansion) {
          this._self.weaponSet = this._self.weaponSet === 0 ? 1 : 0
          this.invalidatePlayerLightCache()
        }
        break
      }
      this.invalidatePlayerLightCache()
      if (ev.action === 'remove' || ev.action === 'sell') {
        const removedId = Number((ev as { itemId?: number }).itemId ?? ev.item?.id ?? 0) >>> 0
        if (removedId > 0) {
          const removePayload =
            ev.item ??
            ({
              id: removedId,
              code: String((ev as { code?: string }).code ?? ''),
              x: 0,
              y: 0,
            } as ItemData)
          this._containers.applyItemEvent(ev.action, removePayload, 'inventory', this.selfId)
          this._units.delete(makeUnitKey('item', removedId))
          pruneDeactivatedItemId(this, removedId, ev.ownerType, ev.ownerId)
          maybeCompleteNpcShopSellTx0x6FAF7AB0(this, removedId, nowMs)
          this.syncPlayerSetBonusStates(this.selfId)
        }
        break
      }
      if (
        !ev.item &&
        (ev as any).itemId !== undefined &&
        typeof (ev as any).code === 'string' &&
        (ev as any).code.trim() !== ''
      ) {
        ;(ev as any).item = {
          id: (ev as any).itemId,
          code: (ev as any).code,
          x: (ev as any).x ?? 0,
          y: (ev as any).y ?? 0,
        }
      }
      if (!ev.item) {
        throw new Error(`${ev.type} missing item payload`)
      }
      // 0x9D action 0x17 ITEMACTION_WEAPONSWITCH (#765, PROJECT rule 24): one packet per item the
      // swap moved, carrying the item's NEW body loc (D2MOO D2Game `InvMode.cpp:178-181` ->
      // `SCmd.cpp:1588-1591`; full bitstream `SCmd.cpp:1456-1500`; socketed children re-sent right
      // after as 0x13 `SCmd.cpp:1501-1509`). It is placed like any equipment update below and
      // NEVER toggles the tab (only 0x97 does). Remote players' equipment is isolated in
      // `ClientInventoryManager.remoteEquipmentByPlayerId` (issue #879) so it never evicts local slots.
      const effectiveAction = ev.action ?? ev.item?.action ?? 0
      const isCursorImode =
        ev.item?.location === 4 &&
        effectiveAction !== 0x03 &&
        (ev.item.worldX === undefined || ev.item.worldX === 0) &&
        (ev.item.worldY === undefined || ev.item.worldY === 0)
      const defaultContainer =
        effectiveAction === 0x13 ||
        (effectiveAction !== 0x0a && (ev.item?.location === 6 || ev.item?.inSocket === true))
          ? 'socket'
          : effectiveAction === 0x11
            ? 'inventory'
            : effectiveAction === 0x01 ||
                effectiveAction === 0x12 ||
                effectiveAction === 0x16 ||
                isCursorImode
              ? 'cursor'
              : ev.type === 'WorldItemAction' ||
                  effectiveAction === 0x00 ||
                  effectiveAction === 0x02 ||
                  effectiveAction === 0x03 ||
                  ev.item?.location === 3 ||
                  ev.item?.location === 5
                ? 'ground'
                : effectiveAction === 0x06 ||
                    effectiveAction === 0x07 ||
                    effectiveAction === 0x08 ||
                    effectiveAction === 0x09 ||
                    effectiveAction === 0x14 ||
                    effectiveAction === 0x17 ||
                    ev.item?.location === 1
                  ? 'equipment'
                  : 'inventory'
      let effectiveContainer =
        effectiveAction === 0x11
          ? 'inventory'
          : (ev.container ?? ev.item?.container ?? defaultContainer)
      if (
        isCursorImode &&
        (effectiveAction === 0x02 || effectiveAction === 0x00)
      ) {
        effectiveContainer = 'cursor'
        ;(this as any)._lastOptimisticImbuedItem = null
      } else if (
        ev.action === 'imbue' ||
        (this as any)._lastOptimisticImbuedItem?.id === ev.item.id
      ) {
        ;(this as any)._lastOptimisticImbuedItem = null
      }
      if (
        effectiveAction === 0x0f &&
        this._pendingBeltPickupItemIds.delete(ev.item.id >>> 0) &&
        (((ev.item.rawFlags ?? ev.item.flags ?? 0) & 0x20) === 0)
      ) {
        effectiveContainer = 'cursor'
      }
      let itemPayload = ev.item
      const itemOwnerType = itemPayload.ownerType
      const itemOwnerId = itemPayload.ownerId
      const selfMercId = resolveOwnMercId113c(this)
      this._containers.setSelfMercId(selfMercId)
      const isPlayerOwnerType =
        itemOwnerType === undefined || itemOwnerType === 0 || itemOwnerType === 'player'
      const isRemotePlayerItem =
        (itemOwnerType === 0 || itemOwnerType === 'player') &&
        itemOwnerId !== undefined &&
        itemOwnerId !== 0 &&
        this.selfId !== 0 &&
        itemOwnerId !== this.selfId
      const isLocalPlayerItem =
        isPlayerOwnerType &&
        (itemOwnerId === undefined || itemOwnerId === 0 || (this.selfId !== 0 && itemOwnerId === this.selfId))
      const isMercOwnerItem = itemOwnerType === 1 || itemOwnerType === 'monster'
      const isRemoteMercItem =
        isMercOwnerItem &&
        itemOwnerId !== undefined &&
        itemOwnerId !== 0 &&
        (selfMercId === 0 || itemOwnerId !== selfMercId)
      const isLocalMercItem = isMercOwnerItem && !isRemoteMercItem

      // D2Client.dll 0x6FB333F0 (0x9D) & 0x6FB335C0 (0x9C):
      // Inspect ITEMFLAG_BOUGHT (0x02): always clear bit 0x02 (#10977), and when bSendIdentRequest != 0
      // (0x04 PutInContainer, 0x0E PutInBelt, or local-player 0x06 Equip) && !(flags & 0x10) (IDENTIFIED),
      // queue C2S 0x37 IdentifyFromGamble(itemId) regardless of whether the gamble UI is still open.
      const preRawFlags =
        typeof itemPayload.rawFlags === 'number'
          ? itemPayload.rawFlags
          : typeof itemPayload.flags === 'number'
            ? itemPayload.flags
            : 0
      const hasBoughtFlag = (preRawFlags & 0x02) !== 0
      const preRawIdentified =
        itemPayload.identified !== undefined
          ? Boolean(itemPayload.identified)
          : (preRawFlags & 0x10) !== 0
      const bSendIdentRequest =
        effectiveAction === 0x04 ||
        effectiveAction === 0x0e ||
        (effectiveAction === 0x06 && isLocalPlayerItem)
      if (hasBoughtFlag) {
        const clearedRaw = (preRawFlags & ~0x02) >>> 0
        itemPayload = {
          ...itemPayload,
          rawFlags: clearedRaw,
          ...(typeof itemPayload.flags === 'number'
            ? { flags: ((itemPayload.flags & ~0x02) >>> 0) as typeof itemPayload.flags }
            : {}),
          ...((itemPayload as { isGambleMystery?: boolean }).isGambleMystery
            ? { isGambleMystery: false }
            : {}),
        } as typeof itemPayload
        if (bSendIdentRequest && !preRawIdentified) {
          if ((this._pendingGambleBuyCount ?? 0) > 0) {
            this._pendingGambleBuyCount--
          }
          this._pendingGambleIdentifyItemIds.push(itemPayload.id)
        }
      } else if (
        this._npcInteraction.window === 'gamble' &&
        effectiveContainer === 'inventory' &&
        (effectiveAction === 0x04 || effectiveAction === 0x15)
      ) {
        if (!preRawIdentified && effectiveAction === 0x04 && (this._pendingGambleBuyCount ?? 0) > 0) {
          this._pendingGambleBuyCount--
          this._pendingGambleIdentifyItemIds.push(itemPayload.id)
        }
        if ((itemPayload as { isGambleMystery?: boolean }).isGambleMystery) {
          itemPayload = { ...itemPayload, isGambleMystery: false } as typeof itemPayload
        }
      }
      const isShopWindowOpen =
        this._npcInteraction.window === 'trade' ||
        this._npcInteraction.window === 'gamble' ||
        this._npcInteraction.activeWindow === 'trade' ||
        this._npcInteraction.activeWindow === 'gamble'
      // D2Client.dll 0x6FB340A6 ([0x6FBC9721]): single shop-open flag authorizes both 0x0B & 0x0C.
      const shopOpen = isShopWindowOpen || this._s2cReplayShopOpen === true
      const wasEquippedBefore0x03 =
        effectiveAction === 0x03 &&
        (this._containers.equipment.has(itemPayload.id) ||
          Map.prototype.has.call(this._containers.merc, itemPayload.id))
      if (
        (effectiveAction === 0x11 || effectiveAction === 0x16) &&
        itemPayload.opcode === 0x9d &&
        itemOwnerId !== undefined &&
        itemOwnerId !== 0 &&
        !this.getUnit(itemOwnerType ?? 0, itemOwnerId) &&
        !this._containers.equipment.has(itemPayload.id) &&
        !Map.prototype.has.call(this._containers.merc, itemPayload.id) &&
        !this._containers.remoteEquipmentByPlayerId.has(itemOwnerId) &&
        !this._containers.remoteEquipmentByMercId.has(itemOwnerId)
      ) {
        // D2Client.dll 0x6fb3574c / 0x6fb337ce: owner unit missing -> return without fabricating item.
        break
      }
      const wasInShopBefore0x0c =
        effectiveAction === 0x0c && this._containers.shop.has(itemPayload.id)
      const wasLocalEquipBefore0x08 =
        effectiveAction === 0x08 && isLocalPlayerItem && this._containers.equipment.has(itemPayload.id)
      const wasBlockedNonEquip0x08 =
        effectiveAction === 0x08 &&
        isLocalPlayerItem &&
        !wasLocalEquipBefore0x08 &&
        this._containers.cursor?.id !== itemPayload.id &&
        (this._containers.isHeldInLocalPlayerContainer(itemPayload.id) ||
          this._containers.shop.has(itemPayload.id) ||
          this._containers.tradePartner.has(itemPayload.id) ||
          this._containers.ground.has(itemPayload.id))
      const wasInTradePartnerBefore0x05 =
        effectiveAction === 0x05 && this._containers.tradePartner.has(itemPayload.id)
      this._containers.applyItemEvent(effectiveAction, itemPayload, effectiveContainer, this.selfId, {
        selfMercId,
        shopOpen,
      })
      const isStillTracked = isRemoteMercItem
        ? Array.from(
            this._containers.remoteEquipmentByMercId.get(itemOwnerId)?.values() ?? [],
          ).some((eq) => eq.id === itemPayload.id)
        : isRemotePlayerItem
          ? Array.from(
              this._containers.remoteEquipmentByPlayerId.get(itemOwnerId)?.values() ?? [],
            ).some((eq) => eq.id === itemPayload.id)
          : this._containers.allById.has(itemPayload.id)
      const wasIgnoredShop0x0c =
        effectiveAction === 0x0c &&
        (!wasInShopBefore0x0c || !shopOpen || itemPayload.storePage === 0)
      if (!isStillTracked && !wasIgnoredShop0x0c) {
        pruneDeactivatedItemId(this, itemPayload.id, itemOwnerType, itemOwnerId)
        if (isLocalPlayerItem) {
          // D2Client.dll 0x6faf7cd0/7d00/7d30: full-bitstream 0x9C/0x9D removal of pending sold item triggers 0x6faf7ab0.
          maybeCompleteNpcShopSellTx0x6FAF7AB0(this, itemPayload.id, nowMs)
        }
      } else if (isStillTracked && !isItemInactive113c(itemPayload)) {
        pruneDeactivatedItemId(this, itemPayload.id, itemOwnerType, itemOwnerId)
      }
      const itemNumericFlags =
        typeof itemPayload.rawFlags === 'number'
          ? itemPayload.rawFlags
          : typeof itemPayload.flags === 'number'
            ? itemPayload.flags
            : 0
      const runEquipRecalc0x6FB32FE0 = (): void => {
        if (isLocalPlayerItem) {
          const selfUnitEq = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
          if (selfUnitEq) {
            recalcUnitEquipment0x6FB32FE0(this, selfUnitEq)
          } else {
            this.recalcSelfEquipment()
          }
        } else if (isRemotePlayerItem) {
          const remotePlayerUnit = this.getUnit('player', itemOwnerId)
          if (remotePlayerUnit) recalcUnitEquipment0x6FB32FE0(this, remotePlayerUnit)
        } else if (isLocalMercItem) {
          const mercUnitId = itemOwnerId || selfMercId
          const mercUnit = mercUnitId ? this.getUnit('monster', mercUnitId) : undefined
          if (mercUnit) recalcUnitEquipment0x6FB32FE0(this, mercUnit)
        } else if (isRemoteMercItem) {
          const remoteMercUnit = this.getUnit('monster', itemOwnerId)
          if (remoteMercUnit) recalcUnitEquipment0x6FB32FE0(this, remoteMercUnit)
        }
      }
      const canClearTempState0x36 =
        isLocalPlayerItem ||
        (isLocalMercItem && !this._containers.isHeldInPlayerNonMercContainer(itemPayload.id)) ||
        (isRemotePlayerItem && !this._containers.isHeldInLocalPlayerContainer(itemPayload.id))
      if (effectiveAction === 0x06) {
        // D2Client.dll 0x6fb36720..0x6fb3678b: unconditionally clear cursor target state (0x6fac62d0)
        // when !(flags & 0x08), clear state 0x36 (0x6fb31aa0), unlock buy tx (0x6faf7ca0), and
        // run RecalcEquippedItems (0x6fb32fe0 @ 0x6fb36757).
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        if (isLocalPlayerItem) {
          if ((itemNumericFlags & 0x08) === 0) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          }
          maybeCompleteNpcShopBuyTx0x6FAF7CA0(this, itemPayload.id, nowMs)
        }
        runEquipRecalc0x6FB32FE0()
      } else if (effectiveAction === 0x07) {
        // D2Client.dll 0x6FB361A0: IndirectSwapBodyItem (bodyLoc in {4,5,11,12}) -> recalc, clear state 0x36,
        // reset cursor target state, and reset living player neutral mode.
        const slot07 = itemPayload.bodyLoc || itemPayload.equippedSlot || 0
        if (slot07 === 4 || slot07 === 5 || slot07 === 11 || slot07 === 12) {
          if (canClearTempState0x36) {
            clearItemTempState0x36(this, itemPayload.id)
          }
          if (isLocalPlayerItem) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
            const selfU07 = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
            if (selfU07 && !selfU07.dead && selfU07.mode !== 0 && selfU07.mode !== 17) {
              selfU07.moving = false
              selfU07.mode = isTownLevel(this.areaId) ? 5 : 1
              this._self.moving = false
              this._self.mode = selfU07.mode
            }
          }
          runEquipRecalc0x6FB32FE0()
        }
      } else if (effectiveAction === 0x08) {
        // D2Client.dll 0x6fb35fdf..0x6fb36105: run 0x6fb32fe0 on owner; only gpPlayer unlocks sell tx
        // (0x6faf7cd0), resets cursor target state (0x6fac62d0), and clears state 0x36 (0x6fb31aa0).
        if (!wasBlockedNonEquip0x08) {
          if (isLocalPlayerItem) {
            maybeCompleteNpcShopSellTx0x6FAF7AB0(this, itemPayload.id, nowMs)
            clearItemTempState0x36(this, itemPayload.id)
            if (this._containers.cursor?.id === itemPayload.id || wasLocalEquipBefore0x08) {
              this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
            }
          }
          runEquipRecalc0x6FB32FE0()
        }
      } else if (effectiveAction === 0x09) {
        // D2Client.dll 0x6FB369E0 -> 0x6FB35CF0 (0x40) / 0x6FB34300 (0x80): player-only recalc + state 0x36.
        if (isPlayerOwnerType && (itemNumericFlags & 0xc0) !== 0) {
          if (canClearTempState0x36) {
            clearItemTempState0x36(this, itemPayload.id)
          }
          if (isLocalPlayerItem && (itemNumericFlags & 0x80) !== 0) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          }
          runEquipRecalc0x6FB32FE0()
        }
      } else if (effectiveAction === 0x0a) {
        // D2Client.dll 0x6fb3236b..0x6fb323fe:
        // - If reload missed (#11145 error), remove item unit (0x6fb56ef0).
        // - If !(flags & 0x08) (not INSOCKET), sync cursor target state (0x6FAC62D0).
        // - If cursor item remains non-null, run 0x6fb31aa0 on it.
        if (!this._containers.allById.has(itemPayload.id) && isLocalPlayerItem) {
          this._units.delete(makeUnitKey('item', itemPayload.id))
        } else if (isLocalPlayerItem) {
          if ((itemNumericFlags & 0x08) === 0) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          }
          if (this._containers.cursor !== null) {
            clearItemTempState0x36(this, this._containers.cursor.id)
          }
        }
      } else if (effectiveAction === 0x04) {
        // D2Client.dll 0x6FB34750 -> 0x6FB32660: partner trade plays drop sound without cursor reset;
        // non-partner detaches cursor target state, unlocks buy tx, triggers cube 'hst'/'qf2' quest,
        // clears state 0x36, and recalcs if an active charm entered inventory.
        if (
          !(
            (itemPayload.location === 0 && itemPayload.invPage === 0xff) ||
            (itemPayload.location === 4 && (itemPayload.storePage === 0 || itemPayload.invPage === 0xff))
          )
        ) {
          if (canClearTempState0x36) {
            clearItemTempState0x36(this, itemPayload.id)
          }
          const isPartnerOffer = effectiveContainer === 'tradePartner' || itemPayload.storePage === 2
          if (isPartnerOffer) {
            this.pushSoundRequest({
              soundId: 7,
              soundName: 'item_drop',
              x: this._self.x,
              y: this._self.y,
            })
          } else if (isLocalPlayerItem) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
            maybeCompleteNpcShopBuyTx0x6FAF7CA0(this, itemPayload.id, nowMs)
            const code04 = (itemPayload.code ?? '').trim().toLowerCase()
            if (itemPayload.storePage === 4 && (code04 === 'hst' || code04 === 'qf2')) {
              this._cubeQuestTriggerCount = (this._cubeQuestTriggerCount ?? 0) + 1
            }
            if (CHARM_ITEM_CODES_113C.has(code04)) {
              runEquipRecalc0x6FB32FE0()
            }
          }
        }
      } else if (effectiveAction === 0x0d) {
        // D2Client.dll 0x6FB35AA0 -> 0x6FB33D00 / 0x6FB33EC0: clear state 0x36, reset cursor target
        // on old-item-to-cursor, and recalc when a charm enters/leaves inventory.
        if (isLocalPlayerItem) {
          clearItemTempState0x36(this, itemPayload.id)
          if (this._containers.cursor?.id === itemPayload.id) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          }
          const code0d = (itemPayload.code ?? '').trim().toLowerCase()
          if (CHARM_ITEM_CODES_113C.has(code0d)) {
            runEquipRecalc0x6FB32FE0()
          }
        }
      } else if (effectiveAction === 0x0f || effectiveAction === 0x10) {
        // D2Client.dll 0x6FB32C60 (0x0F) / 0x6FB32E10 (0x10): clear state 0x36 & reset cursor target state.
        if (isLocalPlayerItem) {
          clearItemTempState0x36(this, itemPayload.id)
          if (
            effectiveAction === 0x0f ||
            this._containers.cursor?.id === itemPayload.id
          ) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          }
        }
      } else if (effectiveAction === 0x00 || effectiveAction === 0x01 || effectiveAction === 0x02 || effectiveAction === 0x03) {
        // D2Client.dll 0x6FB34BB0 (0x00) / 0x6FB34AF0 (0x01) / 0x6FB34990 (0x02) / 0x6FB36810 (0x03):
        // clear state 0x36 (0x6FB31AA0); reset cursor target state on 0x01/0x02; recalc when 0x03 replaced equipped item.
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        if ((effectiveAction === 0x01 || effectiveAction === 0x02) && isLocalPlayerItem) {
          this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        }
        if (effectiveAction === 0x03 && wasEquippedBefore0x03) {
          runEquipRecalc0x6FB32FE0()
        }
      } else if (effectiveAction === 0x05) {
        // D2Client.dll 0x6FB344F0 (HandleItemRemoveFromContainer):
        // - Clear state 0x36 (0x6FB31AA0), run 0x6FAF7D00 sell unlock even on move-to-cursor.
        // - Partner trade removal (storePage === 2 / tradePartner) plays sound ID 1;
        //   non-partner deleted removal resets _cursorTargetState; charm removal triggers recalc.
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        const isPartner05 = effectiveContainer === 'tradePartner' || itemPayload.storePage === 2
        if (isPartner05) {
          // D2Client.dll 0x6FB3462E..0x6FB34704: partner-trade removal plays sound ID 1 ONLY inside IFLAG_DELETED (0x20).
          if (wasInTradePartnerBefore0x05 && (itemNumericFlags & 0x20) !== 0) {
            this.pushSoundRequest({ soundId: 1, x: this._self.x, y: this._self.y })
          }
        } else if (isLocalPlayerItem) {
          maybeCompleteNpcShopSellTx0x6FAF7AB0(this, itemPayload.id, nowMs)
          if (!isStillTracked || this._containers.cursor?.id === itemPayload.id) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          }
          const code05 = (itemPayload.code ?? '').trim().toLowerCase()
          if (CHARM_ITEM_CODES_113C.has(code05)) {
            runEquipRecalc0x6FB32FE0()
          }
        }
      } else if (effectiveAction === 0x0e) {
        // D2Client.dll 0x6FB33AD0 (0x9C action 0x0E PutInBelt):
        // bSendIdentRequest=1 on ITEMFLAG_BOUGHT (0x02), reset cursor target globals,
        // clear state 0x36 (0x6FB31AA0), and unlock pending shop buy (0x6FAF7AB0).
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        if (isLocalPlayerItem) {
          this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          maybeCompleteNpcShopBuyTx0x6FAF7CA0(this, itemPayload.id, nowMs)
          if ((itemNumericFlags & 0x02) !== 0 && !itemPayload.identified) {
            this._pendingGambleIdentifyItemIds.push(itemPayload.id)
          }
        }
      } else if (effectiveAction === 0x11) {
        // D2Client.dll 0x6fb3583c / 0x6fb358c8 / 0x6fb3594c / 0x6fb3595b: clear state 0x36, reset cursor
        // target state (0x6fac62d0), and refresh local player equipment via 0x6fb32fe0 ONLY when owner == gpPlayer.
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        if (isLocalPlayerItem) {
          this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          const selfUnit11 =
            this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
          if (selfUnit11) {
            recalcUnitEquipment0x6FB32FE0(this, selfUnit11)
          } else {
            this.recalcSelfEquipment()
          }
        }
      } else if (effectiveAction === 0x12) {
        // D2Client.dll 0x6FB339E0 (0x9C action 0x12 ToCursor): update cursor target globals
        // ([0x6FBCB834] = item, [0x6FBCB864] = 4 if item else 1).
        if (isLocalPlayerItem) {
          const cur12 = this._containers.cursor
          this._cursorTargetState = {
            itemId: cur12 ? cur12.id : 0,
            icon: 0,
            skillId: 0xffff,
            mode: 5,
            state: cur12 ? 4 : 1,
          }
        }
      } else if (effectiveAction === 0x13) {
        // D2Client.dll 0x6FB33880 (0x9D action 0x13 AddToSocket): reset cursor target state when !(flags & 0x08),
        // recalc equipped host item, and clear state 0x36 (0x6FB31AA0).
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        const hostId13 = Number(itemPayload.ownerId ?? 0)
        const hostEquippedLocal = hostId13 > 0 && this._containers.equipment.has(hostId13)
        if ((itemNumericFlags & 0x08) === 0 && (hostEquippedLocal || this._containers.isHeldInLocalPlayerContainer(hostId13))) {
          this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        }
        if (hostEquippedLocal) {
          const selfUnit13 = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
          if (selfUnit13) recalcUnitEquipment0x6FB32FE0(this, selfUnit13)
          else this.recalcSelfEquipment()
        }
      } else if (effectiveAction === 0x14 || effectiveAction === 0x17) {
        if (canClearTempState0x36) {
          clearItemTempState0x36(this, itemPayload.id)
        }
        runEquipRecalc0x6FB32FE0()
      } else if (effectiveAction === 0x15) {
        // D2Client.dll 0x6FB34F00 (HandleItemUpdateStats): player-only; location 1 recalcs + detaches cursor
        // if !(flags & 0x08); location 2 belt attaches overlay 0x46 (70 itemgleam) when flags & 0x400;
        // location 0 non-partner detaches cursor target state.
        if (isPlayerOwnerType) {
          if (canClearTempState0x36) {
            clearItemTempState0x36(this, itemPayload.id)
          }
          if (itemPayload.location === 1) {
            if (isLocalPlayerItem && (itemNumericFlags & 0x08) === 0) {
              this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
            }
            runEquipRecalc0x6FB32FE0()
          } else if (itemPayload.location === 0 && isLocalPlayerItem && itemPayload.storePage !== 2) {
            this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          } else if (itemPayload.location === 2 && isLocalPlayerItem && (itemNumericFlags & 0x400) !== 0) {
            const selfU15 = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
            if (selfU15) {
              this.attachServerOverlay(selfU15, 0x46)
            }
          }
        }
      } else if (effectiveAction === 0x16) {
        // D2Client.dll 0x6FB33790: sync cursor target globals on local player copy-to-cursor.
        if (isLocalPlayerItem && this._containers.cursor?.id === itemPayload.id) {
          this._cursorTargetState = { itemId: itemPayload.id, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        }
      }
      if (isRemotePlayerItem) {
        this.syncPlayerSetBonusStates(itemOwnerId)
      } else if (!isRemoteMercItem) {
        this.syncPlayerSetBonusStates(this.selfId)
      }
      if (
        effectiveContainer === 'ground' &&
        this._containers.ground.has(ev.item.id)
      ) {
        const itemUnit = this.ensureUnit('item', ev.item.id)
        itemUnit.x = ev.item.worldX || ev.item.x || 0
        itemUnit.y = ev.item.worldY || ev.item.y || 0
        const trimmedCode = ev.item.code.trim()
        const goldStatVal = ev.item.stats?.find((s: { statId: number; value: number }) => s.statId === 14)?.value
        const goldAmt =
          ev.item.goldAmount ??
          (trimmedCode === 'gld' ? (ev.item.quantity ?? goldStatVal ?? 1) : undefined)
        itemUnit.goldAmount = goldAmt
        itemUnit.itemCode = trimmedCode
        itemUnit.itemQuality = ev.item.quality
        itemUnit.itemData = ev.item
        const uiItem = onlineItemDataToUiInventoryItem(
          ev.item,
          this._containers.sockets.get(ev.item.id),
        )
        itemUnit.flippyFile = uiItem.flippyFile
        itemUnit.invFile = uiItem.invFile
        itemUnit.invtransform = uiItem.invtransform
        itemUnit.name =
          trimmedCode === 'gld' && goldAmt !== undefined
            ? `${goldAmt} Gold`
            : (uiItem.name || ev.item.code)
        itemUnit.nameZh =
          trimmedCode === 'gld' && goldAmt !== undefined
            ? `${goldAmt} 金币`
            : (uiItem.nameZh || uiItem.baseNameZh || itemUnit.name)

        // D2Client.dll 0x6fb32820 / 0x6fb34bb0 / 0x6fb34990 / 0x6fb36810:
        // - Mode 5 (ev.item.location === 5) enters dropping mode + flippy/drop sound regardless of IFLAG_NEWITEM
        // - Action 0x02 / 'drop' (DropToGround) -> mode 5 (ITEMMODE_DROPPING)
        // - Action 0x00 / 'groundSpawn' (AddToGround) -> mode 5 if IFLAG_NEWITEM (0x2000) or location===5, else mode 3
        // - Action 0x03 (OnGround) -> honors bitstream location===5, else mode 3
        const rawFlags = ev.item.rawFlags ?? ev.item.flags ?? 0
        const isDropping =
          ev.item.location === 5 ||
          effectiveAction === 0x02 ||
          effectiveAction === 'drop' ||
          ((effectiveAction === 0x00 || effectiveAction === 'groundSpawn') &&
            ((rawFlags & 0x2000) !== 0 || ev.item.newItem === true))
        if (isDropping) {
          const now = this.resolveEventNowMs(nowMs)
          const flippyKey = resolveGroundItemFlippyKey(
            {
              isGold: trimmedCode === 'gld',
              amount: goldAmt ?? 1,
              code: trimmedCode,
              ...(uiItem.quality ? { quality: uiItem.quality } : {}),
              ...(itemUnit.name ? { name: itemUnit.name } : {}),
              ...(uiItem.flippyFile ? { flippyFile: uiItem.flippyFile } : {}),
              ...(uiItem.invFile ? { invFile: uiItem.invFile } : {}),
              ...(uiItem.invtransform ? { invtransform: uiItem.invtransform } : {}),
            },
            BAKED_UI_MANIFEST.flippyFrames,
            BAKED_UI_MANIFEST.codeToFlippyFile,
          )
          const flippyFrames = flippyKey ? BAKED_UI_MANIFEST.flippyFrames?.[flippyKey] : undefined
          const flippyFrameCount =
            flippyFrames && flippyFrames.length > 0 ? flippyFrames.length : 12
          const dropDurationMs = flippyFrameCount * 40
          itemUnit.mode = 5
          // D2Client.dll 0x6FB3288D: mode 5 (dropping) clears UNITFLAG_TARGETABLE (0x02) until landing.
          itemUnit.flags = (itemUnit.flags & ~0x02) >>> 0
          itemUnit.animStartedAtMs = now
          itemUnit.modeStartedAtMs = now
          itemUnit.modeDurationMs = dropDurationMs
          itemUnit.modeElapsedMs = 0
          itemUnit.modeUntilMs = now + dropDurationMs

          // D2Client.dll 0x6fb327c0 (`PlayItemFlippyAndScheduleDropSound` on mode 5):
          // 1. Immediate PlaySound(0xd8 = 216 /* item_flippy */, pItem, 0, 0, 0)
          this.pushSoundRequest({
            soundId: 216,
            unit: { unitType: 'item', id: itemUnit.id },
            x: itemUnit.x,
            y: itemUnit.y,
          })
          // 2. Scheduled landing sound: PlaySound(dropSoundId, pItem, dropSfxFrame, 0, 0) + SetSoundVolume(handle, 0xb4 = 180)
          const dropSoundId = uiItem.dropSound
            ? (getSoundIdByName113c(uiItem.dropSound) ?? 0)
            : trimmedCode === 'gld'
              ? 221
              : 0
          const dropSfxFrame =
            uiItem.dropSfxFrame !== undefined && uiItem.dropSfxFrame > 0
              ? Math.floor(uiItem.dropSfxFrame)
              : 12
          if (dropSoundId > 0) {
            this.pushSoundRequest({
              soundId: dropSoundId,
              unit: { unitType: 'item', id: itemUnit.id },
              x: itemUnit.x,
              y: itemUnit.y,
              delayTicks: dropSfxFrame,
              volume: 180,
              volumeOverride: 180,
            })
          }
        } else {
          itemUnit.mode = 3
          // D2Client.dll 0x6FB328C8: mode 3 (on ground) sets UNITFLAG_TARGETABLE (0x02).
          itemUnit.flags = (itemUnit.flags | 0x02) >>> 0
          itemUnit.animStartedAtMs = undefined
          itemUnit.modeStartedAtMs = undefined
          itemUnit.modeDurationMs = undefined
          itemUnit.modeElapsedMs = undefined
          itemUnit.modeUntilMs = undefined
        }
      } else {
        if (!this._containers.ground.has(ev.item.id)) {
          this._units.delete(makeUnitKey('item', ev.item.id))
        }
        if (effectiveContainer === 'socket') {
          const hostId = Number(itemPayload.ownerId ?? 0)
          const groundHost = hostId > 0 ? this._containers.ground.get(hostId) : undefined
          const groundUnit = hostId > 0 ? this.getUnit('item', hostId) : undefined
          if (groundHost && groundUnit) {
            const uiHost = onlineItemDataToUiInventoryItem(
              groundHost,
              this._containers.sockets.get(hostId),
            )
            groundUnit.flippyFile = uiHost.flippyFile
            groundUnit.invFile = uiHost.invFile
            groundUnit.invtransform = uiHost.invtransform
            if (groundUnit.itemCode !== 'gld') {
              groundUnit.name = uiHost.name || groundHost.code
              groundUnit.nameZh = uiHost.nameZh || uiHost.baseNameZh || groundUnit.name
            }
          }
        }
        if (
          effectiveContainer === 'cursor' &&
          effectiveAction !== 0x0a &&
          isLocalPlayerItem &&
          this._containers.cursor?.id === ev.item.id &&
          (ev.item.location === undefined || ev.item.location === 4)
        ) {
          // D2Client.dll 0x6fb328d9 (item mode 4 OnCursor -> PlaySound(0xeb = 235 /* item_pickup */, 0, 0, 0, 0))
          this.pushSoundRequest({ soundId: 235 })
        }
      }
      break
    }

    case 'CursorClear': {
      // S2C 0x42 ClearCursor (D2Client.dll 0x6fb5db70 -> 0x6fb32f50):
      // Looks up unit via 0x6fb54e20 and requires unit != NULL && unit === g_pPlayerUnit ([0x6fbcbbfc]);
      // clears cursor item (#10466), resets cursor targeting globals (0x6fac62d0), frees item unit
      // (0x6fb56ef0), and triggers 0x6faf7ab0 when the freed item matches a pending sold-item tracker.
      const isValidType =
        typeof ev.unitType === 'string' ||
        (typeof ev.unitType === 'number' && Number.isInteger(ev.unitType) && ev.unitType >= 0 && ev.unitType <= 5)
      if (!isValidType) break
      const uType = unitTypeFromId(ev.unitType)
      const uId = (Number(ev.id ?? 0) >>> 0)
      if (
        uType === 'player' &&
        this.selfId !== 0 &&
        uId === (this.selfId >>> 0) &&
        this.getUnit('player', this.selfId) !== undefined
      ) {
        const cleared = this._containers.clearCursor()
        if (cleared) {
          this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
          this._units.delete(makeUnitKey('item', cleared.id))
          pruneDeactivatedItemId(this, cleared.id, 0, this.selfId)
          maybeCompleteNpcShopSellTx0x6FAF7AB0(this, cleared.id, nowMs)
        }
      }
      break
    }

    case 'UseSpecialItem': {
      // S2C 0x7C UseSpecialItem (D2Client.dll 0x6fb5d2a0 -> 0x6fb31aa0):
      // Looks up existing client unit (any type 0..5) via 0x6fb54e20; if state 0x36 (54, uninterruptable)
      // StatList exists, removes it (dual-writing _self for local player) and calls D2Common.#10819
      // (skipping unit types 4=item and 5=tile).
      const isValidType =
        typeof ev.unitType === 'string' ||
        (typeof ev.unitType === 'number' && Number.isInteger(ev.unitType) && ev.unitType >= 0 && ev.unitType <= 5)
      if (!isValidType) break
      const uId = Number(ev.id ?? 0) >>> 0
      const unit = this.getUnit(ev.unitType, uId)
      if (unit) {
        clearUnitTempState0x36_0x6FB31AA0(this, unit)
      }
      break
    }

    case 'CursorItemAssign': {
      // S2C 0x3F AssignCursorItem (D2Client.dll 0x6fb5f910 -> 0x6fb36a40):
      // - skillId === 0xFFFF && icon === 0xFF (0x6fb36ce2): cancel cursor mode, clear ITEM_FLAG_TARGETING
      //   (0x4 via D2Common.#10977) and temporary state 0x36 (0x6fb31aa0), reset [0x6fbcb834/54/58/64].
      // - skillId === 0xFFFF && icon !== 0xFF (0x6fb36d52): auto-open inventory only if icon in {0, 2},
      //   lookup item globally (0x6fbbae08), set ITEM_FLAG_TARGETING (0x4), enter cursor mode 6.
      // - skillId !== 0xFFFF (0x6fb36a56): auto-open inventory only if icon in {0, 2},
      //   lookup item globally, enter cursor mode 6 WITHOUT modifying ITEM_FLAG_TARGETING.
      const icon = (ev.icon ?? 0) & 0xff
      const itemId = (ev.itemId ?? 0) >>> 0
      const skillId = (ev.skillId ?? 0xffff) & 0xffff
      if (skillId === 0xffff && icon === 0xff) {
        const item = findWorldItemById(this._containers, itemId)
        if (item) {
          setItemFlagBit0x6FD73900(item, ITEM_FLAG_TARGETING, false)
          this._containers.revision++
          this._containers.hudRevision++
        }
        clearItemTempState0x36(this, itemId)
        this._cursorTargetState = { itemId: 0, icon: 0, skillId: 0xffff, mode: 5, state: 1 }
        this._pendingCursorItemAssign = {
          cancelled: true,
          icon: 0,
          itemId,
          skillId,
          autoOpenInventory: false,
          itemFound: item !== undefined,
        }
        break
      }
      const autoOpenInventory = CURSOR_AUTO_OPEN_INV_ICONS_113C.has(icon) && !this.isSelfDead
      const item = findWorldItemById(this._containers, itemId)
      if (item) {
        if (skillId === 0xffff) {
          setItemFlagBit0x6FD73900(item, ITEM_FLAG_TARGETING, true)
          this._containers.revision++
          this._containers.hudRevision++
        }
        this._cursorTargetState = { itemId, icon, skillId, mode: 6, state: 6 }
      }
      if (item || autoOpenInventory) {
        this._pendingCursorItemAssign = {
          cancelled: false,
          icon,
          itemId,
          skillId,
          autoOpenInventory,
          itemFound: item !== undefined,
        }
      }
      break
    }

    case 'ItemFlagUpdate': {
      // S2C 0x7D SetItemState (D2Client.dll 0x6fb5e1f0 -> 0x6fb34df0):
      //   flag == IFLAG_BROKEN (0x100)   -> ITEMS_SetItemFlag(pItem, 0x100, enabled)
      //   flag == IFLAG_REPAIRED (0x200) -> ITEMS_SetItemFlag(pItem, 0x100, 0)
      //   any other flag                 -> ignored (never IFLAG_IDENTIFIED, #1006)
      if (ev.direct === true) {
        // S2C 0x40 SetItemFlags (D2Client.dll 0x6fb5d340 -> 0x6fb321b0): D2Common.#10977(item, flag, enabled)
        // updates pItemData+0x18 directly; sync every derived ItemData boolean across all copies.
        const dItem = findWorldItemById(this._containers, ev.itemId, this)
        if (!dItem) break
        for (const t of collectItemCopiesEverywhere(this, dItem)) {
          setItemFlagBit0x6FD73900(t, ev.flag, ev.enabled !== 0)
          const nextRaw = typeof t.rawFlags === 'number' ? t.rawFlags : 0
          syncItemDataBooleansFromRawFlags(t, nextRaw)
        }
        this.invalidatePlayerLightCache()
        this.syncPlayerSetBonusStates(this.selfId)
        this._containers.revision++
        this._containers.hudRevision++
        break
      }
      // D2Client.dll 0x6fb34df1..0x6fb34e63: validate owner (u8@1, u32@2) via 0x6fb54e20 and resolve the
      // item strictly within that owner's container first so colliding remote IDs never mutate local gear.
      const ownerType = Number(ev.ownerType)
      if (!Number.isInteger(ownerType) || ownerType < 0 || ownerType > 5) break
      const owner = this.getUnit(ownerType as UnitTypeId, Number(ev.ownerId) >>> 0)
      if (!owner) break
      const ownMercId7d = resolveOwnMercId113c(this)
      const isRemotePlayer7d =
        owner.unitType === 'player' && (this.selfId === 0 || owner.id !== this.selfId)
      const isRemoteMonster7d =
        owner.unitType === 'monster' && (ownMercId7d === 0 || owner.id !== ownMercId7d)
      const isRemoteHireling7d =
        isRemoteMonster7d &&
        ((owner.flags & 0x200) !== 0 ||
          ((this.npcMotion.getUnit(owner.id)?.dwFlags ?? 0) & 0x200) !== 0 ||
          isHirelingMonsterClassId113c(owner.classId) ||
          this._containers.remoteEquipmentByMercId.has(owner.id) ||
          this._pets.get(owner.id)?.petType === 7)
      const ownedItem = findWorldItemInOwnerContainer(this, ev.itemId, owner)
      let item = ownedItem
      let flagOwnerScope: ItemOwnerScope | undefined = ownedItem
        ? { unitType: owner.unitType, id: owner.id }
        : undefined
      if (!item) {
        if (
          (isRemotePlayer7d || isRemoteHireling7d) &&
          this._containers.isHeldInLocalPlayerContainer(ev.itemId)
        ) {
          break
        }
        item = findWorldItemById(this._containers, ev.itemId, this)
        if (!item) break
      }
      const isSelfPlayer7d =
        owner.unitType === 'player' && this.selfId !== 0 && owner.id === this.selfId
      const skipLocalPlayerFlagWrite =
        !ownedItem &&
        !isSelfPlayer7d &&
        this._containers.isHeldInPlayerNonMercContainer(ev.itemId)
      if (ev.flag === ITEM_FLAG_BROKEN) {
        // 0x6fb34e85..0x6fb34eb6: #10977(item, 0x100, enabled), 0x6fb193c0 / 0x6fb32610 / 0x6fb1a220
        // (unload visual component + detach statlist #11127), #10600(owner, item, 1, 1), 0x6fb32fe0(owner).
        if (!skipLocalPlayerFlagWrite) {
          syncItemBrokenFlagEverywhere(this, item, ev.enabled !== 0, flagOwnerScope)
        }
        owner.componentRefreshSeq++
        owner.deactivatedItemIds.add(item.id)
        owner.itemStatSyncSeq++
        recalcUnitEquipment0x6FB32FE0(this, owner)
        this._containers.revision++
        this._containers.hudRevision++
      } else if (ev.flag === ITEM_FLAG_REPAIRED) {
        // 0x6fb34ec0..0x6fb34eef: #10977(item, 0x100, 0), 0x6fb325b0 (reload visual component unless
        // bodyLoc is swap slot 11/12), #10600(owner, item, 0, 0), 0x6fb32fe0(owner).
        if (!skipLocalPlayerFlagWrite) {
          syncItemBrokenFlagEverywhere(this, item, false, flagOwnerScope)
        }
        const bodyLoc =
          item.bodyLoc ?? item.equippedSlot ?? (item as { equipSlot?: number }).equipSlot ?? 0
        if (bodyLoc !== 11 && bodyLoc !== 12) {
          owner.componentRefreshSeq++
        }
        owner.deactivatedItemIds.delete(item.id)
        owner.itemStatSyncSeq++
        recalcUnitEquipment0x6FB32FE0(this, owner)
        this._containers.revision++
        this._containers.hudRevision++
      }
      break
    }

    case 'ItemRelate': {
      // S2C 0x47 RefreshUnitItems1 / 0x48 RefreshUnitItems2 (D2Client.dll 0x6fb5e2b0 / 0x6fb5e260):
      // Reads raw unitType (u8@1) and host unitId (u32@3), looks up via 0x6fb54e20 (rejecting >5 or miss),
      // and calls 0x6fb32fe0 (equipped-item reqs / IFLAG_NOEQUIP 0x4000, set bonuses, light, anim speed).
      // Never modifies stats or IFLAG_IDENTIFIED (#1006).
      const rawType =
        ev.rawUnitType !== undefined
          ? Number(ev.rawUnitType)
          : ev.unitType !== undefined
            ? typeof ev.unitType === 'string'
              ? unitTypeToId(ev.unitType)
              : Number(ev.unitType)
            : Number(ev.param ?? 0) & 0xff
      if (!Number.isInteger(rawType) || rawType < 0 || rawType > 5) break
      const hostUnitId = Number(ev.unitId ?? ev.itemId ?? 0) >>> 0
      const hostUnit = this.getUnit(rawType as UnitTypeId, hostUnitId)
      if (!hostUnit) break
      recalcUnitEquipment0x6FB32FE0(this, hostUnit)
      break
    }

    case 'SkillList': {
      // S2C 0x22 with @0xB != 0 (unit in state 7 `playerbody`): D2Client 0x6fb5c800 returns before any lookup (#1654).
      if (ev.playerBodySkip === true) break
      const isStatus0x22 = ev.source === 0x22 || (ev as { isSkillStatus?: boolean }).isSkillStatus === true
      if (isStatus0x22) {
        // S2C 0x22 UpdateSkillStatus (D2Client.dll 0x6fb5c800):
        // - Lookup strictly in player hash table [0x6fbba608]; return on miss (never hijack selfId).
        // - Verify native skill (owner=-1, D2Common.#10708) exists on the player before setting quantity.
        // - Store [pSkill+0x30] via D2Common.#10252 in `skillQuantities` (NEVER `skillCharges`, which is 0x3E stat 204).
        const playerUnit = this.getUnit('player', ev.unitId)
        if (!playerUnit) break
        const isSelfPlayer = this.selfId !== 0 && playerUnit.id === this.selfId
        for (const sk of ev.skills) {
          const skillId = sk.skillId
          if (!isSkillsTxtRow113c(skillId)) continue
          const hasNativeSkill =
            playerUnit.skills.has(skillId) ||
            playerUnit.defaultSkills.has(skillId) ||
            (isSelfPlayer &&
              (this._self.skills.has(skillId) ||
                this._self.skillEntries.has(skillId) ||
                this._self.defaultSkills.has(skillId)))
          if (!hasNativeSkill) continue
          const rawQty =
            ((sk as { quantity?: number }).quantity ??
              (ev as { quantity?: number }).quantity ??
              sk.level ??
              0) & 0xff
          playerUnit.skillQuantities.set(skillId, rawQty)
          if (isSelfPlayer) {
            this._self.skillQuantities.set(skillId, rawQty)
          }
        }
        break
      }

      const isUpdate0x21 = ev.source === 0x21 || ev.flag !== undefined
      if (isUpdate0x21) {
        // S2C 0x21 UpdateSkill (D2Client.dll 0x6fb5c910):
        // - Lookup (unitType@1, unitId@3) via 0x6fb54e20; return on miss (never hijack selfId or clear flag).
        // - Call D2Common.#10302(unit, skillId, level, bRemove=@2):
        //   level === 0 && bRemove !== 0 removes the native skill (0x6fda28b0); otherwise writes [pSkill+0x28] = level.
        // - Mirror to `_self` ONLY when unit is the local player (unitType==='player' && selfId!==0 && id===selfId).
        // - Clear waiting-for-skill-update flag [0x6fbcbfb8] = 0 (0x6fb5c955).
        const targetUnit = this.getUnit(unitTypeFromId(ev.unitType ?? 0), ev.unitId)
        if (!targetUnit) break
        const isSelfPlayer =
          targetUnit.unitType === 'player' && this.selfId !== 0 && targetUnit.id === this.selfId
        const bRemove = (ev.flag ?? 0) !== 0
        let appliedAny = false
        for (const sk of ev.skills) {
          const skillId = sk.skillId
          if (!isSkillsTxtRow113c(skillId)) continue
          appliedAny = true
          const baseLevel = sk.baseLevel ?? sk.level
          if (baseLevel === 0 && bRemove) {
            targetUnit.skills.delete(skillId)
            targetUnit.skillBonuses.delete(skillId)
            targetUnit.defaultSkills.delete(skillId)
            targetUnit.skillQuantities.delete(skillId)
            if (isSelfPlayer) {
              this._self.skills.delete(skillId)
              this._self.skillEntries.delete(skillId)
              this._self.defaultSkills.delete(skillId)
              this._self.skillQuantities.delete(skillId)
              clearZeroedNativeSkillBindings(this, skillId, targetUnit)
            } else {
              if (targetUnit.leftSkill === skillId && targetUnit.leftSkillItemId === undefined) {
                targetUnit.leftSkill = 0
              }
              if (targetUnit.rightSkill === skillId && targetUnit.rightSkillItemId === undefined) {
                targetUnit.rightSkill = 0
              }
            }
          } else {
            targetUnit.skills.set(skillId, baseLevel)
            if (sk.bonus !== undefined) {
              targetUnit.skillBonuses.set(skillId, Math.max(0, Math.trunc(sk.bonus)))
            }
            if (isSelfPlayer) {
              const existing = this._self.skillEntries.get(skillId)
              const bonus = sk.bonus ?? existing?.bonus ?? 0
              const merged: SkillLevel = {
                skillId,
                skill: skillId,
                level: sk.level,
                baseLevel,
                bonus,
              }
              this._self.skillEntries.set(skillId, merged)
              this._self.skills.set(skillId, baseLevel + bonus)
              if (skillId > 0 && baseLevel <= 0 && bonus <= 0 && sk.level <= 0) {
                clearZeroedNativeSkillBindings(this, skillId, targetUnit)
              }
            }
          }
        }
        if (appliedAny) {
          this._waitingForSkillUpdate = false
        }
        break
      }

      // S2C 0x94 BaseSkillLevels & synthetic bulk SkillList
      if (this.selfId === 0 && ev.unitId !== 0) {
        this.selfId = ev.unitId
        this._self.unitId = ev.unitId
        this._containers.setSelfMercId(resolveOwnMercId113c(this))
      }
      const listedPlayer = this.getUnit('player', ev.unitId || this.selfId)
      const isSelfList = ev.unitId === this.selfId || ev.unitId === 0
      for (const sk of ev.skills) {
        const baseLevel = sk.baseLevel ?? sk.level
        if (listedPlayer && isSkillsTxtRow113c(sk.skillId)) {
          listedPlayer.skills.set(sk.skillId, baseLevel)
          if (sk.bonus !== undefined) {
            listedPlayer.skillBonuses.set(sk.skillId, Math.max(0, Math.trunc(sk.bonus)))
          }
        }
        if (!isSelfList) continue
        const rawQuantity = (sk as { quantity?: number }).quantity
        if (rawQuantity !== undefined) {
          this._self.skillQuantities.set(sk.skillId, rawQuantity)
          listedPlayer?.skillQuantities.set(sk.skillId, rawQuantity)
        }
        const existing = this._self.skillEntries.get(sk.skillId)
        const bonus = sk.bonus ?? existing?.bonus ?? 0
        const merged: SkillLevel = {
          skillId: sk.skillId,
          skill: sk.skillId,
          level: sk.level,
          baseLevel,
          bonus,
        }
        this._self.skillEntries.set(sk.skillId, merged)
        this._self.skills.set(sk.skillId, baseLevel + bonus)
        if (sk.skillId > 0 && baseLevel <= 0 && bonus <= 0 && sk.level <= 0) {
          clearZeroedNativeSkillBindings(this, sk.skillId, listedPlayer)
        }
      }
      break
    }

    case 'ActiveSkill': {
      const isHotkey = (ev as any).isHotkey === true || (ev as any).slot !== undefined
      if (isHotkey) {
        // S2C 0x7B AssignSkillHotkey (D2Client.dll 0x6fb5c6d0): direct slot write with NO cross-slot
        // dedup (dedup occurs only on interactive UI rebinding at 0x6faed280).
        const slot = (ev as any).slot ?? ev.unitId
        this.applyServerSkillHotkey0x6FB5C6D0(slot, ev.hand, ev.skill, ev.itemId)
        break
      }
      // S2C 0x23 AssignSkill (D2Client.dll 0x6fb5c780):
      // - Lookup strictly in player hash table [0x6fbba608]; return on miss (never hijack selfId).
      // - Validate 0 <= skillId < SKILLS_TXT_ROW_COUNT (D2Common.#10546 @ 0x6fd9ed6e / #10978 @ 0x6fd9ecce).
      // - No weaponSet toggle on (unitId===0, skill===0xFFFF); only S2C 0x97 toggles weaponSet.
      // - Sync left/right skill + itemId on BOTH remote and local player units; mirror to `_self` only for self.
      if (!isSkillsTxtRow113c(ev.skill)) break
      const playerUnit = this.getUnit('player', ev.unitId)
      if (!playerUnit) break
      const itemId =
        typeof (ev as any).itemId === 'number' && ((ev as any).itemId >>> 0) !== 0xffffffff
          ? ((ev as any).itemId >>> 0)
          : undefined
      if (ev.hand === 'left') {
        playerUnit.leftSkill = ev.skill
        playerUnit.leftSkillItemId = itemId
      } else {
        playerUnit.rightSkill = ev.skill
        playerUnit.rightSkillItemId = itemId
      }
      if (this.selfId !== 0 && playerUnit.id === this.selfId) {
        if (ev.hand === 'left') {
          this._self.leftSkill = ev.skill
          this._self.leftSkillItemId = itemId
        } else {
          this._self.rightSkill = ev.skill
          this._self.rightSkillItemId = itemId
          this.syncSelfRightHandAuraState(ev.skill)
        }
      }
      break
    }

    case 'NpcMenu':
    case 'NpcInfo':
    case 'Npc': {
      const targetId = ev.npcId ?? ev.unitId ?? ev.npcUnitId
      if (ev.kind === 'heal' && targetId !== undefined) {
        // S2C 0xAB UpdateUnitLife (D2Client.dll 0x6fb5d0b0):
        // 1. Lookup unit via 0x6fb54e20; NULL -> return without mutating party/merc/pets/npcMotion (0x6fb5d0d1).
        // 2. Reject local player `[0x6fbcbbfc]` (0x6fb5d0d9).
        // 3. Reject `([unit+0xC4] >> 9) & 1 != 0` (`UNITFLAG_HIRELING_0x200`, set by 0x81 -> 0x6fafef6d; 0x6fb5d0db..0x6fb5d0eb).
        // 4. Monster (`type == 1`): `D2Common.#10887(unit, 6, life128 << 8, 0)` (0x6fb5d0f2..0x6fb5d104); never revives.
        // 5. Other types: lookup roster `0x6fb4d630(unitId)` and write `[roster+0x14] = (life128 * 100) >> 7` (0x6fb5d105..0x6fb5d128).
        const resolvedType =
          ev.unitType === undefined
            ? (1 as UnitTypeId)
            : typeof ev.unitType === 'number'
              ? wireUnitTypeId(ev.unitType)
              : (ev.unitType as UnitType)
        const unit = resolvedType !== undefined ? this.getUnit(resolvedType, targetId) : undefined
        if (!unit) break
        if (unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId) break
        const motionUnit = unit.unitType === 'monster' ? this.npcMotion.getUnit(targetId) : undefined
        if (
          ((unit.flags ?? 0) & UNITFLAG_HIRELING_0x200) !== 0 ||
          ((motionUnit?.dwFlags ?? 0) & UNITFLAG_HIRELING_0x200) !== 0
        ) {
          break
        }
        const life128 = (ev.result ?? ev.lifePct ?? 0) & 0xff
        if (unit.unitType === 'monster') {
          unit.stats.set(6, life128 << 8)
          unit.lifePct = life128
          if (motionUnit) {
            motionUnit.lifeByte = life128
          }
          if (this._merc && this._merc.mercId === targetId) {
            this._merc.lifePct = life128
            this._merc.lifePctScale = 128
          }
          const pet = this._pets.get(targetId)
          if (pet) {
            pet.lifePct = life128
            pet.lifePctScale = 128
          }
        } else if ((targetId >>> 0) !== 0xffffffff) {
          const member = this._party.get(targetId)
          if (member) {
            this._party.set(targetId, { ...member, lifePct: ((life128 * 100) >> 7) & 0xff })
          }
        }
      } else if (ev.kind === 'info') {
        // D2Client.dll 0x6fb5d680 -> 0x6fb2de50 (3-way dispatch on pkt[1] unitType):
        const rawUnitType = ev.unitType ?? 1
        const rawSlot0 = (ev.allMessages?.[0] ?? ev.messages?.[0]) as
          | { readonly menu?: number | undefined; readonly stringId?: number | undefined }
          | undefined
        const displayLang = this.lang

        if (rawUnitType === 2) {
          // Branch 2: UNIT_OBJECT (0x6fb2df2f..0x6fb2df91) — reads slot[0] unconditionally (no count/menu/unitId/pUnit gates).
          const obj = targetId !== undefined ? this.getUnit('object', targetId) : undefined
          const slot0Menu = (rawSlot0?.menu ?? 0) & 0xff
          const slot0StringId = (rawSlot0?.stringId ?? 0) & 0xffff
          const resolved = resolveNpcMsgTexts113c(slot0StringId, displayLang)
          if (slot0Menu === 3) {
            // 0x6fb2df47: cmp BYTE PTR [edi+0x8], 3 -> call 0x6fb2c8f0(u16@0xa) standalone banner ([0x6fbc3a60]).
            this._standaloneObjectBanner = {
              seq: ++this._standaloneObjectBannerSeq,
              stringId: slot0StringId,
              text: resolved.text,
              textEn: resolved.textEn,
              textZh: resolved.textZh,
            }
          } else {
            // 0x6fb2df5e: [0x6fbc3af4] = pUnit ? u16(classId) : 0; [0x6fbc3ac6] = unitId; call 0x6fb2d200(u16@0xa, 1).
            const objUnitId = (targetId ?? 0) >>> 0
            this._objectSpeechDialog = {
              seq: ++this._objectSpeechDialogSeq,
              unitId: objUnitId,
              objectClassId: obj ? obj.classId & 0xffff : 0,
              stringId: slot0StringId,
              menu: slot0Menu,
              text: resolved.text,
              textEn: resolved.textEn,
              textZh: resolved.textZh,
            }
            const objMessages =
              slot0StringId > 0 ? [{ menu: slot0Menu, stringId: slot0StringId }] : []
            if (objUnitId !== 0) {
              this._npcInfoByUnitId.set(objUnitId, {
                npcInfoRaw: ev.raw,
                messages: objMessages,
                allMessages: ev.allMessages,
              })
            }
            this._npcInteraction = {
              ...this._npcInteraction,
              npcId: objUnitId,
              infoNpcId: objUnitId,
              unitType: 2,
              window: 'none',
              activeWindow: 'none',
              npcInfoRaw: ev.raw,
              messages: objMessages,
              allMessages: ev.allMessages,
            }
          }
          break
        }

        if (rawUnitType !== 1) {
          // Branch 3: unitType !== 1 && unitType !== 2 (0x6fb2df92..0x6fb2dfac):
          // Free & null gpNpcMessageList ([0x6fbc3b10] = 0); do NOT write _npcInfoByUnitId or npcId/infoNpcId/unitType.
          this._npcMessageList = null
          this._npcInteraction = {
            ...this._npcInteraction,
            npcInfoRaw: undefined,
            messages: undefined,
            allMessages: undefined,
          }
          break
        }

        // Branch 1: UNIT_MONSTER (0x6fb2de59..0x6fb2df2e)
        const count =
          typeof ev.count === 'number'
            ? Math.max(0, Math.min(8, ev.count))
            : Array.isArray(ev.messages)
              ? Math.min(8, ev.messages.length)
              : 0
        const monsterUnit = targetId !== undefined ? this.getUnit('monster', targetId) : undefined
        // 0x6fb2dedb: only when monster is found AND count === 1 AND slot[0].menu === 3 -> unit overhead [esi+0xa4].
        if (monsterUnit && count === 1 && rawSlot0?.menu === 3) {
          const strId = (rawSlot0.stringId ?? 0) & 0xffff
          monsterUnit.overheadText = undefined
          monsterUnit.overheadExpireMs = undefined
          if (strId > 0) {
            const { text: overhead } = resolveNpcMsgTexts113c(strId, displayLang)
            if (overhead) {
              const tNow = this._worldClockMs > 0 ? this._worldClockMs : Date.now()
              // D2Client.dll 0x6FB2DEF9..0x6FB2DF23: the overhead struct is built from
              // sprintf("%d", stringId) (format at 0x6FB8057C), so #10454 measures the decimal id.
              const ttlMs = overheadSpeechTtlMs113c(String(strId).length)
              monsterUnit.overheadText = overhead
              monsterUnit.overheadExpireMs = tNow + ttlMs
              ;(monsterUnit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
              monsterUnit.overheadColor = 0
              ;(monsterUnit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
            }
          }
          break
        }

        // 0x6fb2de84: free old gpNpcMessageList, alloc new, load `count` slots (D2Common.#10485 asserts
        // count < 8, i.e. 0..7 valid across the 8 wire slots), and sort ascending strictly by wStringId
        // (D2Common.#10151 -> comparator 0x6fd8d040: `cmp WORD PTR [ecx], WORD PTR [edx]`).
        const rawSource = Array.isArray(ev.allMessages)
          ? ev.allMessages.slice(0, count)
          : Array.isArray(ev.messages)
            ? ev.messages.slice(0, count)
            : []
        const listEntries: Array<{ readonly menu: number; readonly stringId: number }> = rawSource.map(
          (m: { readonly menu?: number | undefined; readonly stringId: number }) => ({
            menu: (m.menu ?? 0) & 0xff,
            stringId: (m.stringId ?? 0) & 0xffff,
          }),
        )
        listEntries.sort((a, b) => a.stringId - b.stringId)
        this._npcMessageList = listEntries

        const slicedMessages =
          typeof ev.count === 'number' && Array.isArray(ev.messages)
            ? ev.messages.slice(0, Math.max(0, ev.count))
            : ev.messages
        const validMessages = Array.isArray(slicedMessages)
          ? slicedMessages.filter(
              (m: { readonly menu?: number | undefined; readonly stringId: number }) =>
                m.stringId > 0 && (m.menu === undefined || m.menu <= 2),
            )
          : slicedMessages
        if (targetId !== undefined && targetId !== 0) {
          this._npcInfoByUnitId.set(targetId, {
            npcInfoRaw: ev.raw,
            messages: validMessages,
            allMessages: ev.allMessages,
          })
        }
        if (
          this._npcInteraction.npcId === null ||
          targetId === undefined ||
          targetId === 0 ||
          this._npcInteraction.npcId === targetId
        ) {
          this._npcInteraction = {
            ...this._npcInteraction,
            ...(targetId !== undefined && targetId !== 0 ? { infoNpcId: targetId } : {}),
            unitType: 1,
            npcInfoRaw: ev.raw,
            messages: validMessages,
            allMessages: ev.allMessages,
          }
        }
      } else if (ev.kind === 'wantsInteract') {
        // S2C 0x8A NPCWantsInteract (D2Client.dll 0x6fb5db30 -> 0x6faf7970):
        // 1. Validate wire unitType in 0..5 (no fold to 'object') and look up existing unit; drop on miss
        //    (never cache in _pendingWantsInteractUnitIds). Accepts targetId === 0.
        if (targetId === undefined) break
        const rawType = ev.unitType !== undefined ? ev.unitType : 1
        if (!Number.isInteger(rawType) || rawType < 0 || rawType > 5) break
        const unit = this.getUnit(rawType as UnitTypeId, targetId >>> 0)
        if (!unit) break
        // 2. act5pow (classId = 0x216 = 534, 0x6faf7996..0x6faf79d9): pure SFX branch, NO overlay 0x48 / wantsInteract!
        //    If type === 1 && pMonsterData+0x3C !== -1 -> sound 0x11FB (wussie_cheer_1), else 0x11FF (wussie_help_me).
        if (unit.classId === 0x216) {
          const hasData3C =
            unit.unitType === 'monster' &&
            unit.monsterData3C !== undefined &&
            (unit.monsterData3C | 0) !== -1
          this.pushSoundRequest({
            soundId: hasData3C ? 0x11fb : 0x11ff,
            unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
          })
          break
        }
        // 3. Skip if this unit is the currently interacting NPC (0x6faf79da..0x6faf79e1 -> 0x6faf6150).
        const curNpcId = this._npcInteraction.npcId
        if (
          curNpcId !== null &&
          curNpcId === unit.id &&
          (this._npcInteraction.unitType === undefined
            ? rawType === 1
            : this._npcInteraction.unitType === rawType)
        ) {
          break
        }
        // 4. Attach Overlay 0x48 (npcalert, mode 3) via 0x6fb1b300 and mark wantsInteract = true.
        this.attachServerOverlay(unit, 0x48)
        unit.wantsInteract = true
        // 5. act2guard2 (classId = 0x14B = 331, 0x6faf79fa..0x6faf7a5f): if no current interacting NPC,
        //    player quest 0x0C bits 8 and 1 are both clear (D2Common.#10174 on [0x6fbc973b]), and no object
        //    with classId 0x13E is in mode 2 (0x6fb55360 -> 0x6faf5e30 -> [0x6fbcc33e] == 0), play 0x0F8F (guard_halt).
        if (curNpcId === null && unit.classId === 0x14b) {
          const q12 = this._quests[0x0c] ?? 0
          if ((q12 & ((1 << 8) | (1 << 1))) === 0) {
            let guardSuppressed = false
            for (const obj of this.getUnitsByType('object')) {
              if (obj.classId === 0x13e && obj.mode === 2) {
                guardSuppressed = true
                break
              }
            }
            if (!guardSuppressed) {
              this.pushSoundRequest({
                soundId: 0x0f8f,
                unit: { unitType: unit.unitType, id: unit.id, x: unit.x, y: unit.y },
                x: unit.x,
                y: unit.y,
              })
            }
          }
        }
      } else if (ev.kind === 'assign') {
        if (targetId !== undefined) {
          const existingNpc = this.getUnit('monster', targetId)
          const unit =
            existingNpc ??
            (ev.classId !== undefined && ev.classId >= 0
              ? this.ensureUnit('monster', targetId)
              : undefined)
          if (unit) {
            if (ev.classId !== undefined && ev.classId >= 0) unit.classId = ev.classId
            if (ev.x !== undefined) unit.x = ev.x
            if (ev.y !== undefined) unit.y = ev.y
            if (this._pendingWantsInteractUnitIds.delete(targetId)) {
              unit.wantsInteract = true
            }
          }
          if (Array.isArray(ev.messages)) {
            this._npcInfoByUnitId.set(targetId, { messages: ev.messages })
          }
        }
        this._npcInteraction = {
          ...this._npcInteraction,
          ...(targetId !== undefined ? { npcId: targetId, infoNpcId: targetId } : {}),
          ...(Array.isArray(ev.messages) ? { messages: ev.messages } : {}),
        }
      } else if (ev.kind === 'menu' || ev.kind === 'setTalk') {
        const actIdx = Number(ev.act ?? ev.result ?? this.act)
        if (Array.isArray(ev.npcFlags)) {
          // D2Client.dll 0x6fb5c750 -> 0x6faf5dd0: ignores pkt[1] (nAct), scans 12 u16 NPC classIds
          // at pkt+2, skips any word >= MonStats count (734, including 0xFFFF unused slots), and
          // marks matching entries in the act-independent NPC table (0x6fba37a8, byte +0x12 = 1).
          const arr = new Uint16Array(12).fill(0xffff)
          for (let i = 0; i < Math.min(arr.length, ev.npcFlags.length); i++) {
            const w = ev.npcFlags[i]! & 0xffff
            arr[i] = w
            if (w < MONSTATS_HCIDX_COUNT) {
              // D2Client.dll 0x6FAF5DD0..0x6FAF5E19: S2C 0x91 ONLY sets one-shot bWelcomeBack (+0x12 = 1)
              // for mode-2 return greetings; it does NOT mark intro-played state.
              this._npcWelcomeBackFlags.add(w)
            }
          }
          this._npcTalkFlagsByAct.set(actIdx, arr)
        }
        this._npcInteraction = {
          ...this._npcInteraction,
          ...(this._npcInteraction.npcId === null && targetId !== undefined && targetId !== 0
            ? { npcId: targetId }
            : {}),
          npcTalkRaw: ev.raw,
        }
      }
      break
    }

    case 'NpcTransaction': {
      // Gold and items are driven by stat 14 and 0x9C/0x9D/0x42 only (D2Client 0x6fafbc80 copies 15B to
      // 0x6fbc977f and 0x6fafb5d0 ignores [11..14]). On sell ok (result === 1, 0x6fafb602..0x6fafb693), if the
      // sold item is still present in the client item table, arm [0x6fbc978e]=1 so the subsequent 0x42
      // ClearCursor (or 0x9D remove) completes the transaction and refreshes the shop timer via 0x6faf7ab0.
      const txItemId = Number(ev.itemId ?? 0) >>> 0
      if (ev.result === 1) {
        const stillPresent =
          txItemId !== 0xffffffff &&
          (findWorldItemById(this._containers, txItemId, this) !== undefined ||
            this.getUnit('item', txItemId) !== undefined)
        this._npcShopPendingTx = stillPresent
          ? { awaitingRemoval: true, result: 1, itemId: txItemId }
          : { awaitingRemoval: false, result: 1, itemId: txItemId }
        if (!stillPresent) this.clearNpcTransactionWait113c()
      } else if (ev.result === 0) {
        // D2Client.dll 0x6FAFB694..0x6FAFB6E6 (S2C 0x2A buy ok): if the bought item is not yet in
        // local player containers, arm [0x6FBC978E]=1 (`awaitingRemoval: true`) so subsequent 0x9C/0x9D
        // delivery (`0x04`/`0x06`/`0x0E`) invokes 0x6FAF7CA0 -> 0x6FAF7AB0 to unlock & refresh UI.
        const alreadyHeldLocally =
          txItemId !== 0xffffffff && this._containers.isHeldInLocalPlayerContainer(txItemId)
        this._npcShopPendingTx =
          txItemId !== 0xffffffff && !alreadyHeldLocally
            ? { awaitingRemoval: true, result: 0, itemId: txItemId }
            : { awaitingRemoval: false, result: 0, itemId: txItemId }
        if (alreadyHeldLocally || txItemId === 0xffffffff) this.clearNpcTransactionWait113c()
      } else {
        this._npcShopPendingTx = { awaitingRemoval: false, result: Number(ev.result ?? 0) & 0xff, itemId: txItemId }
        this.clearNpcTransactionWait113c()
      }
      // A rejected buy (result other than 0 buy-ok / 1 sell-ok) never delivers the gambled item (#1006).
      if (ev.result !== 0 && ev.result !== 1 && (this._pendingGambleBuyCount ?? 0) > 0) {
        this._pendingGambleBuyCount--
      }
      this._lastNpcTransaction = {
        seq: ++this._npcTransactionSeq,
        result: ev.result,
        flag: ev.flag,
        itemId: ev.itemId,
        gold: ev.gold,
      }
      break
    }

    case 'WaypointMenu': {
      // S2C 0x63 WaypointMenu (D2Client.dll 0x6fb5f8b0 -> 0x6fb5aa20 -> D2Common.#10979 0x6fdb7d60):
      // Drop invalid headers safely (only 0x0102 keep, 0x0000/0x0101 reset are valid).
      const hdr = ev.header
      const isValidHeader =
        ev.headerValid !== false &&
        (hdr === undefined || hdr === 0x0102 || hdr === 0x0000 || hdr === 0x0101)
      if (!isValidHeader) {
        break
      }
      // 0x6fb5aa70..0x6fb5aabf: close mutually-exclusive conflicting UI panels (stash, cube, trade,
      // NPC shop/interact/dialog, artisan/orifice) before opening the waypoint menu.
      this.closeCancelablePanels()
      this._waypoints.clear()
      this._waypointUnitId = ev.unitId
      this._waypointOpen = true
      this._waypointMenuSeq++
      if (hdr !== 0x0000 && hdr !== 0x0101) {
        for (const wp of ev.open) {
          this._waypoints.add(wp)
        }
      }
      // D2Common.#10979 (0x6fdb7dcb..0x6fdb7dd9): word[1] |= 0x0001 (Rogue Encampment bit 0 always unlocked).
      this._waypoints.add(0)
      break
    }

    case 'QuestState': {
      if (ev.kind === 'history' || ev.source === 0x52) {
        const raw = ev.statusBytes ?? ev.historyBytes
        if (raw) {
          this._questHistory.set(raw.subarray(0, this._questHistory.length))
          this._questLog.apply52(raw)
        } else {
          const arr = ev.quests ?? ev.flags ?? []
          const len = Math.min(this._questHistory.length, arr.length)
          for (let i = 0; i < len; i++) {
            this._questHistory[i] = (arr[i] ?? 0) & 0xff
          }
          this._questLog.apply52(this._questHistory)
        }
        break
      }
      if (ev.kind === 'item' || ev.source === 0x50) {
        const arr = ev.quests ?? ev.flags ?? []
        const copy = new Uint16Array(7)
        for (let i = 0; i < Math.min(7, arr.length); i++) {
          copy[i] = (arr[i] ?? 0) & 0xffff
        }
        this._questItemState = copy
        // D2Client.dll 0x6faf6150 (GetCurrentInteractingNPC): [0x6fbc9721]!=0 and table[1] lookup of [0x6fbc971d].
        const hasInteractingNpc =
          this._npcInteraction.npcId !== null &&
          (this._npcInteraction.unitType ?? 1) === 1 &&
          this.getUnit('monster', this._npcInteraction.npcId) !== undefined
        const fx50 = this._questLog.apply50(copy, {
          hasInteractingNpc,
          popupHirelingDisabled: this.popupHirelingDisabled,
          expansion: this.expansion,
          playerDeadOrDying: this.isSelfDead,
        })
        this._pendingQuest50Effects = fx50
        break
      }
      if (ev.kind === 'status' || ev.source === 0x5d) {
        const arr = ev.quests ?? ev.flags ?? []
        const rawExtra = arr[2] ?? 0
        const qs = ev.questStatus ?? {
          questId: arr[0] ?? 0,
          alertFlags: (arr[1] ?? 0) & 0xff,
          filterStatus: ((arr[1] ?? 0) >>> 8) & 0xff,
          extra: (rawExtra << 16) >> 16,
        }
        this._questStatus = qs
        const openUiIds = this._pendingQuestOpenUiIds
        const uiConflictPolicy = this._pendingQuestUiConflictPolicy
        this._pendingQuestOpenUiIds = null
        this._pendingQuestUiConflictPolicy = null
        const nowMs = this._worldClockMs > 0 ? this._worldClockMs : Date.now()
        const fx5d = this._questLog.apply5D(qs.questId, qs.alertFlags, qs.filterStatus, qs.extra, {
          denQuestWord: this._quests[1] ?? 0,
          playerDeadOrDying: this.isSelfDead,
          expansion: this.expansion,
          difficulty: this.difficulty,
          hasLoadedAct: this._hasLoadedAct,
          nowSec: Math.max(1, Math.floor(nowMs / 1000)),
          bSpeaking: this.questLogSpeaking113c || this._questLog.speaking,
          ...(openUiIds !== null ? { openUiIds } : {}),
          ...(uiConflictPolicy !== null ? { uiConflictPolicy } : {}),
        })
        if (fx5d.chatTblId !== undefined) {
          pushQuestTblChatMessage0x6FB2D850(this, fx5d.chatTblId, 0)
        }
        if (fx5d.clearMonsterSelectableClassId !== undefined) {
          // D2Client.dll 0x6fb553a0 -> 0x6facc920 (class 0x92) / 0x6facc900 (class 0x20F):
          // walk server-only monster table 0x6fbba808 (excluding client-only dwFlags & 0x200000)
          // and clear UNITFLAG_SELECTABLE (0x02).
          const targetCls = fx5d.clearMonsterSelectableClassId
          for (const m of this.getUnitsByType('monster')) {
            if ((m.flags & 0x200000) !== 0) continue
            if (m.classId === targetCls) {
              // Preserve MONFLAG_SUPERUNIQUE (0x02) on SuperUnique monsters while keeping non-SU quest targets
              // (e.g. Cain/Baal) aligned with s2c-wave-c4 and tracking UNITFLAG_SELECTABLE clearance on selectableCleared.
              if (!m.isSuperUnique) {
                m.flags = (m.flags & ~UNITFLAG_SELECTABLE) >>> 0
              }
              m.selectableCleared = true
            }
          }
        }
        if (fx5d.triggerEclipse) {
          // D2Client.dll 0x6faf3859 -> D2Common.#10358(gpAct, pRoom, 5, 0, 1).
          this._environmentState = { cycleIndex: 5, ticks: 0, eclipse: true }
          this._environmentOverrideSeq++
        }
        for (const soundId of fx5d.soundIds) {
          this.pushSoundRequest({ soundId })
        }
        if (fx5d.uiCancelNpc && this._npcInteraction.npcId !== null) {
          this._npcInteraction = {
            ...this._npcInteraction,
            npcId: null,
            infoNpcId: null,
            window: 'none',
            activeWindow: 'none',
          }
        }
        this._pendingQuest5DEffects = fx5d
        break
      }
      if (ev.kind === 'availability' || ev.source === 0x5e) {
        const avail = new Uint8Array(37)
        if (ev.availabilityBytes) {
          avail.set(ev.availabilityBytes.subarray(0, 37))
        } else {
          for (let i = 0; i < Math.min(18, ev.quests.length); i++) {
            avail[i * 2] = (ev.quests[i] ?? 0) & 0xff
            if (i * 2 + 1 < 37) avail[i * 2 + 1] = ((ev.quests[i] ?? 0) >>> 8) & 0xff
          }
        }
        this._gameQuestAvailability = avail
        this._hasGameQuestAvailability = true
        break
      }
      if (ev.kind === 'special' || ev.source === 0x89) {
        this._specialQuestEvent = ev.specialEventId ?? ev.quests[0] ?? 0
        if (this._specialQuestEvent === 19) {
          this.armWorldstoneShake()
        }
        break
      }
      if (ev.kind === 'log' || ev.source === 0x29) {
        // S2C 0x29 GameQuestLog (D2Client.dll 0x6fb5c330 -> D2Common.#10795([0x6fbc973f], pkt+1, 0x60, 0)):
        // Writes strictly to the independent game quest buffer (`_gameQuests` / `_gameQuestLog`),
        // NEVER copying into the player personal quest buffer (`_quests` @ [0x6fbc973b]) or setting `_hasQuestInfo`.
        const incoming = ev.flags ?? ev.quests ?? []
        const gCopy = new Uint16Array(Math.max(48, this._gameQuests.length, incoming.length))
        gCopy.set(this._gameQuests)
        for (let i = 0; i < incoming.length; i++) {
          gCopy[i] = (incoming[i] ?? 0) & 0xffff
        }
        this._gameQuests = gCopy
        this._gameQuestLog = gCopy
        break
      }
      // D2Client.dll 0x6fafb8a0: updateType === 6 copies directly into the player quest record (0x6fafb8bc);
      // updateType !== 6 performs raw lookup `(updateType, unitId)` in table[updateType] (0..5; no 0->1 fallback):
      // - Miss (0x6fafb8ee..0x6fafb94b): zero local player pending interact state (pPlayerData+0x150..+0x15c),
      //   run 0x6faf6a60(unitId) cleanup, do NOT overwrite quests (L2 sends C2S 0x30(u32(pkt[6]), unitId)).
      // - Hit (0x6fafb955..0x6fafb996): walk table[1] with 0x6faf6770 (for MonStats+0x0D & 0x01 `.npc`
      //   monsters, remove overlay 0x48 npcalert), set target `flags |= UNITFLAG_SELECTABLE (0x02)`, copy 96B quests.
      if (ev.updateType !== undefined && ev.updateType !== 6) {
        const rawType = ev.updateType
        const targetId = (ev.unitId ?? 0) >>> 0
        const foundUnit =
          rawType >= 0 && rawType <= 5 && ev.unitId !== undefined
            ? this.getUnit(rawType as UnitTypeId, targetId)
            : undefined
        if (!foundUnit) {
          this._pendingQuestObjectInteract = null
          this._pendingMeleeAttack = null
          if (
            this.selfId !== 0 &&
            (this._controlledUnit === null || this._controlledUnit.unitType === 'player')
          ) {
            const selfUnit = this.getUnit('player', this.selfId)
            if (selfUnit) {
              selfUnit.targetUnit = undefined
            }
          }
          // 0x6faf6a60(targetId): look up targetId in table[1] (monsters, 0x6fbba808); when found,
          // invoke 0x6faf60a0 to clear hire list globals & that monster's shop inventory; stop speech
          // and clear NPC interaction only if matching targetId (never disturb an unrelated active NPC).
          if (this.getUnit('monster', targetId) !== undefined) {
            this._mercHireList.length = 0
            this.npcMotion.setNpcInteractionLock(targetId, false)
            if (this._npcInteraction.npcId === null || this._npcInteraction.npcId === targetId) {
              this._containers.clearShop()
              this._pendingGambleBuyCount = 0
            }
          }
          if (this._npcInteraction.npcId === targetId) {
            this.npcMotion.setNpcInteractionLock(targetId, false)
            this._containers.clearShop()
            this._pendingGambleBuyCount = 0
            this._npcInteraction = {
              ...this._npcInteraction,
              npcId: null,
              infoNpcId: null,
              window: 'none',
              activeWindow: 'none',
            }
          }
          if (this._speechPendingCount > 0) {
            this.pushSoundRequest({ kind: 'speech-stop' })
          }
          break
        }
        // 0x6fafb968 -> 0x6faf6770 (0x6faf679f..ab): MonStats+0x0D & 0x01 (bit 8 = `.npc`, incl. non-interactive
        // town NPCs such as 152 rogue1 / 270 rogue2) -> remove overlay 0x48 (npcalert / wantsInteract).
        this._pre0x28WantsInteractUnitId =
          rawType === 1 && foundUnit.wantsInteract === true ? targetId : null
        for (const m of this.getUnitsByType('monster')) {
          if (MONSTATS_113C_ROWS[m.classId]?.npc) {
            if (m.overlays.length > 0) {
              m.overlays = m.overlays.filter(
                (o: { readonly overlayId: number; readonly token: string }) =>
                  o.overlayId !== 0x48 && o.token !== 'npcalert',
              )
            }
            m.wantsInteract = false
          }
        }
        // 0x6fafb985: or DWORD PTR [esi+0xc4], 0x2
        foundUnit.flags = (foundUnit.flags | UNITFLAG_SELECTABLE) >>> 0
        // 0x6FAFBA53..0x6FAFBA75: turn interacting NPC toward local player EXCEPT Frozen Anya (527 = 0x20F)
        // and the 3 Ancient Statues (537..539 = 0x219..0x21B).
        if (
          rawType === 1 &&
          foundUnit.classId !== 0x20f &&
          foundUnit.classId !== 0x219 &&
          foundUnit.classId !== 0x21a &&
          foundUnit.classId !== 0x21b
        ) {
          const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
          if (selfUnit && (selfUnit.x !== 0 || selfUnit.y !== 0)) {
            foundUnit.faceToward(selfUnit.x, selfUnit.y, false)
          }
        }
      }
      this._hasPlayerQuests = true
      const incoming = ev.flags ?? ev.quests ?? []
      const copy = new Uint16Array(Math.max(48, this._quests.length, incoming.length))
      copy.set(this._quests)
      for (let i = 0; i < incoming.length; i++) {
        copy[i] = (incoming[i] ?? 0) & 0xffff
      }
      this._quests = copy
      this._hasQuestInfo = true
      break
    }

    case 'CorpseAssign': {
      const ownerId = Number(ev.ownerId ?? 0) >>> 0
      const corpseId = Number(ev.corpseId ?? 0) >>> 0
      const assign = Number(ev.assign ?? 1)
      if (ev.source === 0x74) {
        // S2C 0x74 PlayerCorpseAssign (D2Client.dll 0x6fb5def0 -> 0x6fac94e0):
        // Distinct from 0x8E (which manages roster+0x38 corpse list `_corpses`).
        // 1. assign == 0: return immediately without touching `_corpses` (0x6fac94e3..0x6fac94e8).
        if (assign === 0) break
        // 2. Look up owner in player hash table (0x6fbba608); return if missing.
        const owner = this.getUnit('player', ownerId)
        if (!owner) break
        const isLocalOwner =
          this.selfId !== 0 &&
          owner.id === this.selfId &&
          (this._controlledUnit === null || this._controlledUnit.unitType === 'player')
        // 3. Death sync (0x6fac9539..0x6fac9554): if not already flagged dead (0x10000) and mode not 0/17,
        //    force PLRMODE_DEATH (0) via 0x6fada6c0.
        if (!owner.dead && (owner.flags & 0x10000) === 0 && owner.mode !== 0 && owner.mode !== 17) {
          owner.mode = 0
          owner.moving = false
          owner.targetX = owner.x
          owner.targetY = owner.y
          updateUnitDwFlags113c(this, owner, 0x40, 0x10000)
          if (isLocalOwner) {
            this._isSelfDead = true
            this._self.isDead = true
            this._self.mode = 0
            this._self.moving = false
          }
        }
        // 4. Local owner corpse snap (0x6fac9559..0x6fac95fe): lookup corpse unit (returns before
        //    equipment strip if missing!), clear collision mask (#11164(0)), set pattern 5 (#10671(5)),
        //    relocate corpse to owner (x, y) (#10533), and copy direction (#10042 -> #10706).
        if (isLocalOwner) {
          const corpse = this.getUnit('player', corpseId)
          if (!corpse) break
          corpse.collisionMask = 0
          corpse.collisionPattern = 5
          corpse.moving = false
          corpse.x = owner.x
          corpse.y = owner.y
          corpse.targetX = owner.x
          corpse.targetY = owner.y
          corpse.setDirection(owner.direction)
        }
        // 5. Equipment strip for BOTH local and remote owner (0x6fac9603..0x6fac96cd):
        //    removes and frees all node-3 equipped items, keeping inventory/belt/stash/cube/cursor intact.
        if (isLocalOwner) {
          const removedIds = this._containers.clearEquipment()
          for (const itemId of removedIds) {
            if (!this._containers.ground.has(itemId) && !this._containers.allById.has(itemId)) {
              this._units.delete(makeUnitKey('item', itemId))
            }
          }
          this.recalcSelfEquipment()
        } else {
          const removedIds = this._containers.removePlayerEquipment(owner.id)
          for (const itemId of removedIds) {
            if (
              !this._containers.ground.has(itemId) &&
              !this._containers.isHeldInLocalPlayerContainer(itemId) &&
              !this._containers.allById.has(itemId)
            ) {
              this._units.delete(makeUnitKey('item', itemId))
            }
          }
          this.syncPlayerSetBonusStates(owner.id)
          this.invalidatePlayerLightCache()
          owner.equipmentRecalcSeq++
          this._remoteEquipmentRecalcSeq++
        }
        break
      }
      // S2C 0x8E CorpseAssign (D2Client.dll 0x6fb5d130 -> 0x6fb4d760 assign / 0x6fb4d700 unassign).
      // Permits corpseId === 0, links corpseId into roster+0x38 (`corpseIds`, dedup + prepend),
      // and on assign === 0 removes corpseId ONLY if owned by `ownerId`'s roster entry.
      if (assign !== 0) {
        const active = findRosterEntry0x6FB4D630(this, ownerId)
        if (!active && ownerId === 0xffffffff) break
        const targetOwnerId = active ? active.unitId : ownerId
        const prevOwner = this._corpses.get(corpseId)
        if (prevOwner !== undefined && prevOwner !== targetOwnerId) {
          const prevActive = this._party.get(prevOwner)
          if (prevActive?.corpseIds?.includes(corpseId)) {
            this._party.set(prevOwner, {
              ...prevActive,
              corpseIds: prevActive.corpseIds.filter((id: number) => id !== corpseId),
            })
          }
          const prevDet = this._detachedParty.get(prevOwner)
          if (prevDet?.corpseIds?.includes(corpseId)) {
            const nextPrev = prevDet.corpseIds.filter((id: number) => id !== corpseId)
            if (nextPrev.length === 0) this._detachedParty.delete(prevOwner)
            else this._detachedParty.set(prevOwner, { ...prevDet, corpseIds: nextPrev })
          }
        }
        if (active) {
          const curIds = active.corpseIds ?? []
          const nextIds = curIds.includes(corpseId) ? curIds : [corpseId, ...curIds]
          this._party.set(active.unitId, { ...active, corpseIds: nextIds })
          this._corpses.set(corpseId, active.unitId)
        } else {
          // 0x6fb4d773..0x6fb4d7b5: when corpse arrives before S2C 0x5B, allocate/reuse a detached roster
          // entry in [0x6fbcbc18] so subsequent S2C 0x5B recycles it with its corpseIds list intact.
          if (ownerId !== 0xffffffff) {
            const det = this._detachedParty.get(ownerId) ?? {
              unitId: ownerId,
              partyState: 0,
              hostile: false,
              lootPermit: false,
            }
            const curIds = det.corpseIds ?? []
            const nextIds = curIds.includes(corpseId) ? curIds : [corpseId, ...curIds]
            this._detachedParty.set(ownerId, { ...det, corpseIds: nextIds })
            this._corpses.set(corpseId, ownerId)
          }
        }
      } else {
        // 0x6fb4d700: look up ownerId's roster entry via 0x6fb4d630 and unlink corpseId ONLY if present there.
        const active = findRosterEntry0x6FB4D630(this, ownerId)
        if (active) {
          const curIds = active.corpseIds ?? []
          const ownedByActive = curIds.includes(corpseId) || this._corpses.get(corpseId) === active.unitId
          if (ownedByActive) {
            this._party.set(active.unitId, {
              ...active,
              corpseIds: curIds.filter((id: number) => id !== corpseId),
            })
            if (this._corpses.get(corpseId) === active.unitId) {
              this._corpses.delete(corpseId)
            }
          }
        } else {
          const det = this._detachedParty.get(ownerId)
          if (det) {
            const curIds = det.corpseIds ?? []
            const ownedByDet = curIds.includes(corpseId) || this._corpses.get(corpseId) === ownerId
            if (ownedByDet) {
              const nextIds = curIds.filter((id: number) => id !== corpseId)
              if (this._corpses.get(corpseId) === ownerId) {
                this._corpses.delete(corpseId)
              }
              if (nextIds.length === 0) {
                this._detachedParty.delete(ownerId)
              } else {
                this._detachedParty.set(ownerId, { ...det, corpseIds: nextIds })
              }
            }
          }
        }
      }
      break
    }

    case 'Party': {
      // S2C 0x66: the 1.13c client handler (D2Client.dll 0x6fb5c040) is a bare `ret`; the packet changes nothing.
      if (ev.source === 0x66) {
        break
      }
      const rawUnitId = ev.unitId ?? ev.playerId ?? ev.subjectId
      const rawOtherId = ev.otherId ?? ev.objectId
      const rawRel = ev.relation ?? ev.state ?? ev.relations

      // S2C 0x75 PlayerPartyInfo (D2Client.dll 0x6fb5d870 -> 0x6fb4e380):
      // Update existing non-corpse roster entry's partyId (only 0xFFFF = unpartied; 0 is valid),
      // charLevel, and partyFlags (unconditional DWORD[roster+0x30]), then refresh petType==4 hostility
      // (0x6fad1cc0) and roster sort/UI (0x6fb4da70 / 0x6fb272e0).
      if (ev.source === 0x75) {
        const targetId = (rawUnitId ?? 0) >>> 0
        const member = findRosterEntry0x6FB4D630(this, targetId)
        // 0x6fb4e389..0x6fb4e399: ignore missing roster entries AND corpse GUIDs in roster+0x38.
        if (!member || member.corpseIds?.includes(targetId) || this._corpses.has(targetId)) {
          break
        }
        const partyId = (ev.partyId ?? 0xffff) & 0xffff
        const charLevel = (ev.charLevel ?? 0) & 0xffff
        const partyFlags = (ev.partyFlags ?? rawRel ?? 0) & 0xffff
        this._party.set(member.unitId, {
          ...member,
          partyId,
          charLevel,
          partyState: partyFlags,
          relation: partyFlags,
        })
        refreshPetType4Hostility0x6FAD1CC0(this)
        sortRoster0x6FB4DA70(this)
        break
      }

      // S2C 0x7F PartyMemberState for pets / hirelings (isPlayer === 0, D2Client.dll 0x6fad1950):
      // Requires pet membership in g_pPetList (`_pets`), saves u16 areaId (+0x10) and u16 life (+0x1C),
      // and ONLY when `pet.petType === 7` (hireling) recalculates world monster stat 6 as
      // `trunc(maxLife * life / 100)` via D2Common.#10913 / #10887.
      if (ev.kind === 'memberState' && (ev.isPlayer === false || ev.relation === 0)) {
        const targetId = (rawUnitId ?? 0) >>> 0
        const pet = rawUnitId !== undefined ? this._pets.get(targetId) : undefined
        if (!pet) {
          break
        }
        if (ev.areaId !== undefined) {
          pet.areaId = ev.areaId & 0xffff
        }
        const pct100 = ev.lifePct !== undefined ? ev.lifePct & 0xffff : undefined
        if (pct100 !== undefined) {
          pet.lifePct = pct100
          pet.lifePctScale = 100
          pet.isDead = pct100 <= 0
        }
        if (pet.petType === 7) {
          const isOwnMerc = Boolean(
            this._merc &&
              this._merc.mercId === targetId &&
              this.selfId !== 0 &&
              pet.ownerId === this.selfId,
          )
          if (isOwnMerc) {
            if (ev.areaId !== undefined) {
              this._merc!.areaId = ev.areaId & 0xffff
            }
            if (pct100 !== undefined) {
              this._merc!.lifePct = pct100
              this._merc!.lifePctScale = 100
              this._merc!.isDead = pct100 <= 0 || this._deadMercNameId !== DEAD_MERC_NAME_ID_NONE
            }
          }
          const unit = this.getUnit('monster', targetId)
          if (unit && pct100 !== undefined) {
            // 0x6fad19c8..0x6fad19e7: D2Common.#10913(unit, 0) -> imul life -> signed /100 -> #10887(unit, 6, val, 0).
            const maxLife = unit.stats.has(7)
              ? unit.stats.get(7) | 0
              : isOwnMerc && this._merc!.stats.has(7)
                ? this._merc!.stats.get(7)! | 0
                : 0
            const newHp = Math.trunc(Math.imul(maxLife, pct100 | 0) / 100) | 0
            unit.stats.set(6, newHp, 0)
            if (isOwnMerc) {
              this._merc!.stats.set(6, newHp)
            }
            unit.lifePct =
              pct100 <= 0 ? 0 : Math.min(128, Math.max(1, Math.round((pct100 * 128) / 100)))
          }
        }
        break
      }

      // S2C 0x7F PartyMemberState for players (isPlayer !== 0, D2Client.dll 0x6fb5d836..0x6fb5d854):
      // Returns if roster entry is absent; writes ONLY lifePct (+0x14) and areaId (+0x24) verbatim,
      // then resorts roster (0x6fb5d84d -> 0x6fb4da70) and refreshes party UI (0x6fb272e0).
      if (ev.source === 0x7f) {
        const member = findRosterEntry0x6FB4D630(this, (rawUnitId ?? 0) >>> 0)
        if (!member) {
          break
        }
        const lifePct = ev.lifePct !== undefined ? ev.lifePct & 0xffff : member.lifePct
        const areaId = ev.areaId !== undefined ? ev.areaId & 0xffff : member.areaId
        this._party.set(member.unitId, {
          ...member,
          ...(lifePct !== undefined ? { lifePct } : {}),
          ...(areaId !== undefined ? { areaId, levelId: areaId } : {}),
        })
        sortRoster0x6FB4DA70(this)
        break
      }

      // S2C 0x8B PlayerPartyRelation (D2Client.dll 0x6fb5d800):
      // Returns if roster entry is absent; unconditionally writes full u8@5 into DWORD[roster+0x30]
      // (partyState) with no range clamp and NEVER touches relation bitmask / lootPermit / hostile / squelched.
      if (ev.source === 0x8b) {
        const member = findRosterEntry0x6FB4D630(this, (rawUnitId ?? 0) >>> 0)
        if (!member) {
          break
        }
        const stateByte = (rawRel ?? 0) & 0xff
        this._party.set(member.unitId, {
          ...member,
          partyState: stateByte,
          relation: stateByte,
        })
        break
      }

      // S2C 0x8C RelationshipUpdate (D2Client.dll 0x6fb5d7b0 -> 0x6faffe20 / 0x6faffd10 / 0x6fad1bf0):
      // Maintains directed relation table `unitId -> otherId -> u16 flags` (ignoring unitId == otherId)
      // on existing roster entries only. Verified bitmask (0x6faffd90 xrefs):
      //   0x01 = allow corpse loot (0x6fb4dc43), 0x04 = chat squelch (0x6fb2d1b6), 0x08 = hostile (0x6fb4e570).
      if (ev.source === 0x8c) {
        const srcRaw = (rawUnitId ?? 0) >>> 0
        const otherId = (rawOtherId ?? 0) >>> 0
        const flags16 = (rawRel ?? 0) & 0xffff
        const srcMember = findRosterEntry0x6FB4D630(this, srcRaw)
        if (!srcMember) {
          break
        }
        if (srcRaw !== otherId && srcMember.unitId !== otherId) {
          let outgoing = this._playerRelations.get(srcMember.unitId)
          if (!outgoing) {
            outgoing = new Map<number, number>()
            this._playerRelations.set(srcMember.unitId, outgoing)
          }
          outgoing.set(otherId, flags16)
          // Mirror only local player's outgoing flags (self -> otherId) onto otherId's PartyMemberState;
          // incoming (A -> self) and third-party (A -> B) edges stay isolated in `_playerRelations`.
          if (this.selfId !== 0 && srcMember.unitId === this.selfId) {
            const lootPermit = (flags16 & 0x01) !== 0
            const muted = (flags16 & 0x02) !== 0
            const squelched = (flags16 & 0x04) !== 0
            const hostile = (flags16 & 0x08) !== 0
            const dstMember = this._party.get(otherId)
            if (squelched) {
              this._squelchedPlayerIds.add(otherId)
              if (dstMember?.charName) {
                this._squelchedPlayerNames.add(dstMember.charName.toLowerCase())
              }
            } else {
              this._squelchedPlayerIds.delete(otherId)
              if (dstMember?.charName) {
                this._squelchedPlayerNames.delete(dstMember.charName.toLowerCase())
              }
            }
            if (flags16 === 0) {
              this._ignoredPlayerIds.delete(otherId)
              if (dstMember?.charName) {
                this._ignoredPlayerNames.delete(dstMember.charName.toLowerCase())
              }
            }
            if (dstMember) {
              this._party.set(otherId, {
                ...dstMember,
                relation: flags16,
                lootPermit,
                muted,
                squelched,
                ...(flags16 === 0 ? { ignored: false } : {}),
                hostile,
              })
            }
          }
        }
        // 0x6fb5d7df..0x6fb5d7f5: when otherId == gpPlayer->dwUnitId, refresh owner's skeletons (363/364).
        if (this.selfId !== 0 && otherId === this.selfId) {
          refreshOwnerSkeletonHostility0x6FAD1BF0(this, srcRaw)
        }
        break
      }

      // S2C 0x5B PlayerInGame (D2Client.dll 0x6fb5d8f0 -> 0x6fb4e3d0 -> 0x6fb4d310 / 0x6fb4d3b0):
      // 1. Rejects 0xFFFFFFFF (`0x6fb4e3d6: cmp ebx, 0xffffffff`).
      // 2. Searches active roster `[0x6fbcbc14]` by `unitId == id || strcmp(name, charName) == 0` (`0x6fb4d3b0`)
      //    and reuses entry in-place (re-keying if unitId changed for the same charName).
      // 3. Otherwise recycles from detached roster list `[0x6fbcbc18]` (populated by 0x8E before 0x5B).
      // 4. Writes roster+0x20 (level), +0x22 (partyId; ONLY 0xFFFF is NO_PARTY, 0 is valid), +0x30 (relation),
      //    +0x44 (rosterWord44), +0x46 (nameSuffix / displayName "%s {%s}"), +0x4A (nameSuffix2), and sorts roster.
      if (ev.source === 0x5b) {
        const joinId = (rawUnitId ?? 0) >>> 0
        if (joinId === 0xffffffff) {
          break
        }
        let existing: PartyMemberState | undefined = this._party.get(joinId)
        let matchedOldId: number | undefined
        if (!existing && ev.charName) {
          for (const [entryId, entry] of this._party.entries()) {
            if (entry.charName === ev.charName) {
              existing = entry
              matchedOldId = entryId
              break
            }
          }
        }
        if (matchedOldId !== undefined && matchedOldId !== joinId) {
          this._party.delete(matchedOldId)
          // D2Client.dll 0x6fb4d3b0 -> 0x6fb4d310 updates node->dwUnitId in-place, preserving roster+0x34 (relations)
          // and roster+0x38 (corpses) on the reused node.
          for (const [corpseId, ownerId] of [...this._corpses.entries()]) {
            if (ownerId === matchedOldId) {
              this._corpses.set(corpseId, joinId)
            }
          }
          const oldOutgoing = this._playerRelations.get(matchedOldId)
          if (oldOutgoing) {
            this._playerRelations.delete(matchedOldId)
            const dstOutgoing = this._playerRelations.get(joinId) ?? new Map<number, number>()
            for (const [targetId, flags] of oldOutgoing.entries()) {
              if (targetId !== joinId && !dstOutgoing.has(targetId)) {
                dstOutgoing.set(targetId, flags)
              }
            }
            if (dstOutgoing.size > 0) {
              this._playerRelations.set(joinId, dstOutgoing)
            }
          }
          for (const [srcId, edges] of this._playerRelations.entries()) {
            const oldFlags = edges.get(matchedOldId)
            if (oldFlags !== undefined) {
              edges.delete(matchedOldId)
              if (srcId !== joinId && !edges.has(joinId)) {
                edges.set(joinId, oldFlags)
              }
            }
          }
          if (this._squelchedPlayerIds.delete(matchedOldId)) {
            this._squelchedPlayerIds.add(joinId)
          }
          if (this._ignoredPlayerIds.delete(matchedOldId)) {
            this._ignoredPlayerIds.add(joinId)
          }
        }
        if (!existing) {
          const detached = this._detachedParty.get(joinId)
          if (detached) {
            existing = detached
            this._detachedParty.delete(joinId)
          } else if (ev.charName) {
            for (const [detId, detEntry] of this._detachedParty.entries()) {
              if (detEntry.charName === ev.charName) {
                existing = detEntry
                this._detachedParty.delete(detId)
                break
              }
            }
          }
        }
        const selfOutgoingFlags =
          this.selfId !== 0 ? getDirectedRelationFlags0x6FAFFD90(this, this.selfId, joinId) : 0
        const prev: PartyMemberState = existing
          ? { ...existing, unitId: joinId }
          : {
              unitId: joinId,
              partyState: 0,
              hostile: (selfOutgoingFlags & 0x08) !== 0,
              lootPermit: (selfOutgoingFlags & 0x01) !== 0,
            }
        const partyId = (ev.partyId ?? prev.partyId ?? 0xffff) & 0xffff
        const rel16 = (rawRel ?? 0) & 0xffff
        // D2Client.dll 0x6FB4D356 (`mov DWORD PTR [eax+0x30], ecx`): store wire relation (`rel16`) verbatim
        // into `partyState` (`[roster+0x30]`), matching S2C 0x75 and 0x8B. Never synthesize `1` from `partyId !== 0xFFFF`.
        const partyState = rawRel !== undefined ? rel16 : (prev.partyState ?? 0)
        const resolvedCharName = ev.charName ?? prev.charName
        const resolvedNameSuffix = ev.nameSuffix !== undefined ? ev.nameSuffix : prev.nameSuffix
        // D2Client.dll 0x6FB4D37C..0x6FB4D3A8: `*szClanTag ? sprintf('%s {%s}', name, clanTag) : strcpy(name)`.
        const resolvedDisplayName =
          ev.displayName !== undefined
            ? ev.displayName
            : resolvedCharName !== undefined
              ? resolvedNameSuffix
                ? `${resolvedCharName} {${resolvedNameSuffix}}`
                : resolvedCharName
              : prev.displayName
        const squelched =
          Boolean(prev.squelched) ||
          this._squelchedPlayerIds.has(joinId) ||
          (resolvedCharName ? this._squelchedPlayerNames.has(resolvedCharName.toLowerCase()) : false)
        const ignored =
          Boolean(prev.ignored) ||
          this._ignoredPlayerIds.has(joinId) ||
          (resolvedCharName ? this._ignoredPlayerNames.has(resolvedCharName.toLowerCase()) : false)
        this._party.set(joinId, {
          ...prev,
          unitId: joinId,
          ...(resolvedCharName !== undefined ? { charName: resolvedCharName } : {}),
          ...(ev.charClass !== undefined ? { charClass: ev.charClass } : {}),
          ...(ev.charLevel !== undefined ? { charLevel: ev.charLevel } : {}),
          partyId,
          ...(rawRel !== undefined ? { relation: rel16 } : {}),
          ...(resolvedDisplayName !== undefined ? { displayName: resolvedDisplayName } : {}),
          ...(resolvedNameSuffix !== undefined ? { nameSuffix: resolvedNameSuffix } : {}),
          ...(ev.nameSuffix2 !== undefined ? { nameSuffix2: ev.nameSuffix2 } : {}),
          ...(ev.rosterWord44 !== undefined ? { rosterWord44: ev.rosterWord44 } : {}),
          partyState,
          hostile: prev.hostile ?? (selfOutgoingFlags & 0x08) !== 0,
          lootPermit: prev.lootPermit ?? (selfOutgoingFlags & 0x01) !== 0,
          muted: prev.muted ?? (selfOutgoingFlags & 0x02) !== 0,
          squelched: Boolean(squelched),
          ignored: Boolean(ignored),
        })
        sortRoster0x6FB4DA70(this)
        break
      }

      // Helper for S2C 0x5C PlayerLeftGame (`D2Client.dll 0x6fb5d8e0 -> 0x6fb4e280`) and legacy untagged leave events:
      // Rejects only 0xFFFFFFFF (`0x6fb4e282`), removes roster + detached entries, frees roster+0x34 relations and
      // roster+0x38 corpses, and unconditionally resorts roster (`0x6fb4e2c6 / 0x6fb4e36b -> 0x6fb4da70`).
      const removePlayerFromRoster0x6FB4E280 = (rawLeaveId: number): void => {
        const leaveId = rawLeaveId >>> 0
        if (leaveId === 0xffffffff) {
          return
        }
        const departing = this._party.get(leaveId)
        this._party.delete(leaveId)
        this._detachedParty.delete(leaveId)
        // D2Client.dll 0x6fb4e2f0..0x6fb4e324: free roster+0x34 relation list.
        this._playerRelations.delete(leaveId)
        for (const edges of this._playerRelations.values()) {
          edges.delete(leaveId)
        }
        // D2Client.dll 0x6fb4e327..0x6fb4e34e: free roster+0x38 corpse list for departing player.
        for (const [corpseId, ownerId] of [...this._corpses.entries()]) {
          if (ownerId === leaveId) {
            this._corpses.delete(corpseId)
          }
        }
        this._squelchedPlayerIds.delete(leaveId)
        if (departing?.charName) {
          this._squelchedPlayerNames.delete(departing.charName.toLowerCase())
        }
        // D2Client.dll 0x6fb4e2c6 / 0x6fb4e36b: resort roster (0x6fb4da70) even if absent.
        sortRoster0x6FB4DA70(this)
      }

      // Dedicated S2C 0x5C PlayerLeftGame branch (above `if (id !== 0)` and `id === this.selfId` guards).
      if (ev.source === 0x5c) {
        removePlayerFromRoster0x6FB4E280(rawUnitId ?? 0)
        break
      }

      // S2C 0x8D AssignPlayerToParty (D2Client.dll 0x6fb5d780):
      // Looks up existing roster entry via 0x6fb4d630; returns immediately on NULL (no phantom entry).
      // Writes ONLY WORD [roster+0x22] = partyId (0xFFFF = no-party; 0 is a valid party ID!),
      // NEVER overwrites [roster+0x30] (`partyState`), then resorts roster (0x6fb4da70) & refreshes UI.
      if (ev.source === 0x8d) {
        const targetId = (rawUnitId ?? 0) >>> 0
        const member = findRosterEntry0x6FB4D630(this, targetId)
        if (!member) {
          break
        }
        const partyId = (ev.partyId ?? 0xffff) & 0xffff
        this._party.set(member.unitId, {
          ...member,
          partyId,
        })
        sortRoster0x6FB4DA70(this)
        break
      }

      // S2C 0x90 PartyMemberMapPos (D2Client.dll 0x6fb5d220):
      // Looks up existing roster entry via 0x6fb4d630; returns immediately on NULL (0x6fb5d231 je) without
      // creating a phantom roster entry. Updates ONLY roster+0x28/+0x2C (x/y) and never forces partyState.
      if (ev.source === 0x90 || ev.kind === 'memberPos') {
        const targetId = (rawUnitId ?? 0) >>> 0
        const member = findRosterEntry0x6FB4D630(this, targetId)
        if (!member) {
          break
        }
        const rawX = ev.at?.x ?? ev.x
        const rawY = ev.at?.y ?? ev.y
        if (rawX !== undefined && rawY !== undefined) {
          const x = Number(rawX) | 0
          const y = Number(rawY) | 0
          this._party.set(member.unitId, {
            ...member,
            at: { x, y },
            x,
            y,
          })
        }
        break
      }

      // S2C 0x65 PlayerKillCount (D2Client.dll 0x6fb5d890): hoisted above `if (id !== 0)` so unitId === 0
      // and corpse GUIDs resolve via 0x6fb4d630. Stores sign-extended 16-bit kill count into roster+0x18
      // (0x6fb5d8a1..0x6fb5d8c3) and unconditionally calls 0x6fb4da70 (`Roster_SortList`, 0x6fb5d8b5/0x6fb5d8c6).
      if (ev.source === 0x65) {
        const member = findRosterEntry0x6FB4D630(this, (rawUnitId ?? 0) >>> 0)
        if (member && ev.killCount !== undefined) {
          const signedKills = (ev.killCount << 16) >> 16
          this._party.set(member.unitId, { ...member, killCount: signedKills })
          sortRoster0x6FB4DA70(this)
        }
        break
      }

      const id =
        this.selfId !== 0 && rawUnitId === this.selfId && rawOtherId !== undefined
          ? rawOtherId
          : (rawUnitId ?? rawOtherId ?? 0)
      if (id !== 0) {
        if (
          this.selfId !== 0 &&
          id === this.selfId &&
          !ev.charName &&
          !this._party.has(id) &&
          (ev.kind !== 'roster' || ev.partyId === undefined || ev.partyId === 0xffff)
        ) {
          break
        }
        // Legacy synthetic untagged leave event with partyId === 0xffff and no source/level/relation.
        // 0x5B PlayerInGame, 0x75 PlayerPartyInfo, and 0x8D AssignPlayerToParty also send partyId === 0xffff when unpartied and must NEVER delete the roster entry (#965).
        const isLegacyPlayerLeftGame =
          ev.kind === 'roster' &&
          ev.partyId === 0xffff &&
          !ev.charName &&
          ev.source === undefined &&
          ev.charLevel === undefined &&
          ev.relation === undefined
        if (isLegacyPlayerLeftGame) {
          removePlayerFromRoster0x6FB4E280(id)
          break
        }
        const prevEntry = this._party.get(id)
        const isNewEntry = prevEntry === undefined
        const selfOutgoingFlags =
          this.selfId !== 0 ? getDirectedRelationFlags0x6FAFFD90(this, this.selfId, id) : 0
        const prev: PartyMemberState = prevEntry ?? {
          unitId: id,
          partyState: 0,
          hostile: (selfOutgoingFlags & 0x08) !== 0,
          lootPermit: (selfOutgoingFlags & 0x01) !== 0,
        }

        let partyState = prev.partyState ?? 0
        // Preserve outgoing 0x8C hostility (self -> id bit 0x08) across subsequent 0x5B / 0x8D / 0x90 updates.
        const hostile = prev.hostile ?? (selfOutgoingFlags & 0x08) !== 0
        let lootPermit = prev.lootPermit ?? (selfOutgoingFlags & 0x01) !== 0
        let nextPartyId = ev.partyId ?? prev.partyId

        const explicitPartyState = (ev as { partyState?: number | string }).partyState
        if (typeof explicitPartyState === 'number') {
          partyState = explicitPartyState
        } else if (explicitPartyState === 'invited_me' || explicitPartyState === 'invited_by') {
          partyState = 2
        } else if (explicitPartyState === 'invited') {
          partyState = 4
        } else if (explicitPartyState === 'in_party' || explicitPartyState === 'partied') {
          partyState = 1
        } else if (explicitPartyState === 'none') {
          partyState = 0
        } else if (ev.kind === 'roster') {
          if (rawRel !== undefined) {
            const inPartyHi = (rawRel >>> 16) & 0xffff
            const relLo = rawRel & 0xffff
            if (inPartyHi >= 1 && inPartyHi <= 4) {
              partyState = inPartyHi
            } else if ((ev.partyId === undefined || ev.partyId === 0xffff) && relLo >= 1 && relLo <= 4) {
              partyState = relLo
            } else if (ev.partyId !== undefined) {
              partyState = ev.partyId !== 0xffff ? 1 : 0
            }
          } else if (ev.partyId !== undefined) {
            partyState = ev.partyId !== 0xffff ? 1 : 0
          } else if (isNewEntry && prev.partyId === undefined) {
            // Issue #909 R4.3: local/test roster entries without explicit partyId default to partied
            nextPartyId = 1
            partyState = 1
          }
        } else if (ev.kind === 'relation' && rawRel !== undefined) {
          if ((rawOtherId === undefined || ev.subKind === 'partyState') && rawRel <= 4) {
            partyState = rawRel
          }
          if ((rawRel & 0x04) !== 0 || (rawOtherId !== undefined && rawRel === 1)) {
            lootPermit = true
          } else if (rawOtherId !== undefined) {
            lootPermit = false
          }
        } else if ((ev.kind === 'memberState' || ev.kind === 'memberPos') && partyState === 0) {
          // 0x7F (isPlayer !== false) and 0x90 are only sent for members in our party (#965).
          partyState = 1
        }

        const playerUnit = this.getUnit('player', id)
        const fallbackName =
          id === this.selfId ? this._self.name || playerUnit?.name : playerUnit?.name
        const fallbackClass =
          id === this.selfId
            ? this._self.charClass
            : playerUnit && playerUnit.classId >= 0 && playerUnit.classId <= 6
              ? playerUnit.classId
              : undefined
        const statLevel = playerUnit?.stats.get(12)
        const fallbackLevel =
          id === this.selfId
            ? this._self.level > 0
              ? this._self.level
              : statLevel
            : statLevel !== undefined && statLevel > 0
              ? statLevel
              : undefined

        let nextAreaId = ev.areaId ?? ev.levelId ?? prev.areaId
        const nextAt =
          ev.at ??
          (ev.x !== undefined && ev.y !== undefined ? { x: Number(ev.x), y: Number(ev.y) } : prev.at)
        if (!nextAreaId || nextAreaId === 0) {
          const posX = nextAt?.x ?? playerUnit?.x ?? 0
          const posY = nextAt?.y ?? playerUnit?.y ?? 0
          if (posX > 0 || posY > 0) {
            const roomArea = this.resolveAreaFromRevealedRooms(posX, posY)
            if (roomArea > 0) {
              nextAreaId = roomArea
            }
          }
          if ((!nextAreaId || nextAreaId === 0) && playerUnit && this.areaId > 0) {
            nextAreaId = this.areaId
          }
        }

        const resolvedCharName = ev.charName ?? prev.charName ?? (fallbackName ? fallbackName : undefined)
        const resolvedCharClass = ev.charClass ?? prev.charClass ?? fallbackClass
        const resolvedCharLevel = ev.charLevel ?? prev.charLevel ?? fallbackLevel
        const squelched =
          Boolean(prev.squelched) ||
          this._squelchedPlayerIds.has(id) ||
          (resolvedCharName ? this._squelchedPlayerNames.has(resolvedCharName.toLowerCase()) : false)
        const ignored =
          Boolean(prev.ignored) ||
          this._ignoredPlayerIds.has(id) ||
          (resolvedCharName ? this._ignoredPlayerNames.has(resolvedCharName.toLowerCase()) : false)

        if (ev.lifePct !== undefined && playerUnit) {
          if (playerUnit.mode === 0 || playerUnit.mode === 17 || ev.lifePct <= 0) {
            playerUnit.lifePct = 0
          } else {
            playerUnit.lifePct = Math.min(128, Math.max(1, Math.round((ev.lifePct * 128) / 100)))
          }
        }
        this._party.set(id, {
          ...prev,
          ...(resolvedCharName !== undefined ? { charName: resolvedCharName } : {}),
          ...(resolvedCharClass !== undefined ? { charClass: resolvedCharClass } : {}),
          ...(resolvedCharLevel !== undefined ? { charLevel: resolvedCharLevel } : {}),
          ...(nextPartyId !== undefined ? { partyId: nextPartyId } : {}),
          ...(rawRel !== undefined && ev.kind !== 'memberState' ? { relation: rawRel } : {}),
          ...(ev.lifePct !== undefined ? { lifePct: ev.lifePct } : {}),
          ...(ev.displayName !== undefined ? { displayName: ev.displayName } : {}),
          ...(ev.nameSuffix !== undefined ? { nameSuffix: ev.nameSuffix } : {}),
          ...(ev.nameSuffix2 !== undefined ? { nameSuffix2: ev.nameSuffix2 } : {}),
          ...(ev.rosterWord44 !== undefined ? { rosterWord44: ev.rosterWord44 } : {}),
          ...(nextAreaId !== undefined ? { areaId: nextAreaId, levelId: nextAreaId } : {}),
          ...(nextAt !== undefined ? { at: nextAt, x: nextAt.x, y: nextAt.y } : {}),
          partyState,
          hostile,
          lootPermit,
          squelched: Boolean(squelched),
          ignored: Boolean(ignored),
        })
      }
      break
    }

    case 'Trade': {
      const gold = ev.gold ?? ev.amount
      const is0x79 =
        ev.source === 0x79 ||
        (ev.source === undefined &&
          ((ev.kind === 'gold' && ev.action === undefined) ||
            ((ev.action ?? 0) & 0xff00) === 0x7900))
      const is0x78 =
        ev.source === 0x78 ||
        (ev.source === undefined &&
          (ev.kind === 'accepted' || ev.kind === 'partnerAccept' || ev.action === 0x78))

      if (is0x79) {
        const action =
          ev.kind === 'gold' && ev.action === undefined
            ? 0x7900 | (ev.isSelf ? 1 : 0)
            : (ev.action ?? 0x7900)
        this._trade.lastAction = action
        if (gold !== undefined) {
          // 0x79 GoldInTrade: low byte is `bySelf` (D2Client.dll 0x6fb5bfb0).
          if ((action & 0xff) !== 0) {
            this._trade.selfGold = gold >>> 0
          } else {
            this._trade.partnerGold = gold >>> 0
          }
        }
        break
      }

      if (is0x78) {
        // S2C 0x78 TradePartnerInfo (21B, D2Client.dll 0x6fb5bfd0):
        // ONLY caches partner name (forced NUL at byte 15 -> max 15 chars, [0x6fbcfed8])
        // and partner GUID ([0x6fbc77e4]). Never opens the trade window or mutates tradeState/accept flags.
        if (ev.partnerName !== undefined) {
          this._trade.partnerName = ev.partnerName.slice(0, 15)
        }
        if (ev.partnerId !== undefined) {
          this._trade.partnerId = ev.partnerId >>> 0
        }
        this._trade.lastAction = 0x78
        break
      }

      // S2C 0x77 ButtonActions (2B, D2Client.dll 0x6fb5f930 -> 0x6fb09ed0, jump table 0x6fb0a520):
      // cmp eax, 0x15; ja ret — actions outside 0x00..0x15 (including wire `0x77 0x78`) are completely ignored.
      const action = ev.action ?? 0
      if (!Number.isInteger(action) || action < 0 || action > 0x15) {
        break
      }
      this._trade.lastAction = action

      // 0x6fb09650: protocol error-cancel -> emit C2S 0x4F subcmd=2, arm 30s timeout [0x6FBC77F4], and set tradeState = 7.
      const tradeErrorCancel0x6FB09650 = () => {
        if (this._trade.tradeState !== 7) {
          this._trade.cancelPending = true
          this._trade.cancelStartedAtMs = Date.now()
          this._trade.tradeState = 7
        }
        this._pendingTradeReplies.push({
          buttonId: ClickButtonId.TradeCancel,
          amount: 0,
          preserveTradeState7: true,
        })
      }

      // 0x6fb09740(bCompleted): destroy wait/request modals; if state != 7, close UI 0x17, clear
      // acceptDisabled + trade items/gold + inventoryMode, and if state != 0 send C2S 0x4F subcmd=2 & state=0.
      const closeTrade0x6FB09740 = (bCompleted: 0 | 1) => {
        this._trade.pendingModal = null
        this._trade.cancelPending = false
        this._trade.cancelStartedAtMs = undefined
        const curState = this._trade.tradeState ?? 0
        if (curState !== 7) {
          if (this._trade.panelOpen || this._trade.active) {
            this._trade.panelOpen = false
            this._trade.active = false
            this._trade.acceptDisabled = false
            this._trade.selfAccepted = false
            this._trade.partnerAccepted = false
            this._trade.partnerGold = 0
            this._trade.selfGold = 0
            this._inventoryMode = 0
            this._containers.clearTrade()
          }
          if (curState !== 0) {
            this._pendingTradeReplies.push({
              buttonId: ClickButtonId.TradeCancel,
              amount: 0,
            })
            this._trade.tradeState = 0
          }
        }
        this._trade.lastCloseResult = bCompleted
      }

      // 0x6fad3200(pPlayer, 0x17): play "cannot carry / not enough room" class voice line.
      const playTradeNoRoomSpeech0x17 = (unit: ClientUnit | undefined) => {
        if (!unit || unit.unitType !== 'player') return
        const isLocal = this.selfId !== 0 && unit.id === this.selfId
        if (isLocal && (unit.mode === 0x11 || this.isSelfDead)) return
        const resolved = resolve0x2CPlaySound113c(
          0x17,
          {
            unitType: 'player',
            id: unit.id,
            classId: unit.classId,
            x: unit.x,
            y: unit.y,
            mode: unit.mode,
            isLocalPlayer: isLocal,
          },
          {
            localPlayerId: this.selfId,
            localPlayerX: this._self.x,
            localPlayerY: this._self.y,
          },
        )
        if (resolved !== null) {
          this.pushSoundRequest(resolved)
        }
      }

      // 0x6fb41070(mode: 0 | 1): called with 0 by 0x00 (0x6fb0a092) & 0x01 (0x6fb0a2a5) -> [0x6fbcbc34]=0x0a,
      // and with 1 BEFORE switching on tradeState by 0x05 (0x6fb0a2f6) & 0x06 (0x6fb0a400) -> [0x6fbcbc34]=0x0b.
      // Plays sound 3 if either accept checkmark was set, then clears both checkmarks.
      const initTradeInv0x6FB41070 = (mode: 0 | 1) => {
        if (this._trade.selfAccepted || this._trade.partnerAccepted) {
          this.pushSoundRequest({ soundId: 3 })
        }
        this._trade.selfAccepted = false
        this._trade.partnerAccepted = false
        this._inventoryMode = mode === 1 ? 0x0b : 0x0a
      }

      // 0x6fb09f59..0x6fb09fc1 (0x00) / 0x6fb0a181..0x6fb0a1e1 (0x01): check [0x6fbc3a68] (NPC speech)
      // and walk open UIs against desc[i]+0x5C (column 0x17 trade; jmptbls 0x6fb0a578 / 0x6fb0a58c).
      // Policy 1 closes open UI, 4 cancels NPC, 2/3/>4 (or active speech) aborts to 0x6fb0a4f6 -> 0x6fb09650.
      const pendingTradeOpenUis = this._pendingTradeOpenUiIds as readonly number[] | null
      const pendingTradePolicy = this._pendingTradeUiConflictPolicy as ((openUiId: number) => number) | null
      const pendingTradeSpeechOpen = Boolean(this._pendingTradeSpeechOpen)
      this._pendingTradeOpenUiIds = null
      this._pendingTradeUiConflictPolicy = null
      this._pendingTradeSpeechOpen = false
      const defaultTradePolicy0x17 = (id: number): number => {
        if (
          id === 0x08 ||
          id === 0x0c ||
          id === 0x0e ||
          id === 0x12 ||
          id === 0x17 ||
          id === 0x19 ||
          id === 0x1a ||
          id === 0x1b ||
          id === 0x1c ||
          id === 0x1d ||
          id === 0x1e ||
          id === 0x20
        ) {
          return 3
        }
        if (
          id === 0x01 ||
          id === 0x02 ||
          id === 0x03 ||
          id === 0x04 ||
          id === 0x05 ||
          id === 0x09 ||
          id === 0x0b ||
          id === 0x0f ||
          id === 0x10 ||
          id === 0x14 ||
          id === 0x16 ||
          id === 0x18 ||
          id === 0x21 ||
          id === 0x22 ||
          id === 0x24 ||
          id === 0x25
        ) {
          return 1
        }
        return 0
      }
      const checkTradeUi0x17Conflicts = (): boolean => {
        if (pendingTradeSpeechOpen) {
          tradeErrorCancel0x6FB09650()
          return false
        }
        if (!pendingTradeOpenUis || pendingTradeOpenUis.length === 0) {
          return true
        }
        const resolvePolicy = pendingTradePolicy ?? defaultTradePolicy0x17
        const uiCloseIds: number[] = []
        let uiCancelNpc = false
        const sorted: number[] = [...new Set<number>(pendingTradeOpenUis)]
          .filter((id) => id !== 0x17)
          .sort((a, b) => a - b)
        for (const id of sorted) {
          const p = resolvePolicy(id)
          if (p === 0) {
            continue
          } else if (p === 1) {
            uiCloseIds.push(id)
          } else if (p === 4) {
            uiCancelNpc = true
          } else {
            if (uiCloseIds.length > 0 || uiCancelNpc) {
              this._pendingTradeUiEffects = { uiCloseIds, uiCancelNpc }
            }
            tradeErrorCancel0x6FB09650()
            return false
          }
        }
        if (uiCloseIds.length > 0 || uiCancelNpc) {
          this._pendingTradeUiEffects = { uiCloseIds, uiCancelNpc }
        }
        return true
      }

      switch (action) {
        case 0x00: {
          // 0x6fb09f2c: initiator waiting dialog ("asking other player to trade").
          if ((this._trade.tradeState ?? 0) !== 0) {
            tradeErrorCancel0x6FB09650()
            break
          }
          if (!this._trade.panelOpen) {
            if (!checkTradeUi0x17Conflicts()) {
              break
            }
            if (!this.isSelfDead) {
              this._trade.panelOpen = true
            }
            if (this._trade.panelOpen) {
              this._trade.partnerGold = 0
              this._trade.selfGold = 0
            }
            this._trade.acceptDisabled = false
          }
          this._trade.tradeState = 1
          this._trade.active = false
          this._trade.pendingModal = 'wait'
          initTradeInv0x6FB41070(0)
          break
        }
        case 0x01: {
          // 0x6fb0a0f9: incoming trade invitation dialog.
          if ((this._trade.tradeState ?? 0) !== 0) {
            tradeErrorCancel0x6FB09650()
            break
          }
          // 0x6fb0a108..0x6fb0a147: reject with C2S 0x4F subcmd=2 (keeping state=0) when holding a cursor
          // item (#11017), pause/esc/popup dialog ([0x6fbcbc08]), duplicate request dialog (0x6fb09ac0:
          // [0x6fbc77e8] != 0), or chat input ([0x6fbaad94]) is open.
          if (
            this._containers.cursor !== null ||
            this._tradeIncomingBlocked ||
            this._trade.pendingModal === 'request'
          ) {
            this._pendingTradeReplies.push({
              buttonId: ClickButtonId.TradeCancel,
              amount: 0,
            })
            break
          }
          if (!this._trade.panelOpen) {
            if (!checkTradeUi0x17Conflicts()) {
              break
            }
            if (!this.isSelfDead) {
              this._trade.panelOpen = true
            }
            if (this._trade.panelOpen) {
              this._trade.partnerGold = 0
              this._trade.selfGold = 0
            }
          }
          this._trade.tradeState = 2
          this._trade.active = false
          this._trade.pendingModal = 'request'
          initTradeInv0x6FB41070(0)
          break
        }
        case 0x02: {
          // 0x6fb0a2af: partner cancelled/declined trade.
          if (this._trade.selfAccepted || this._trade.partnerAccepted) {
            this.pushSoundRequest({ soundId: 3 })
          }
          this._trade.selfAccepted = false
          this._trade.partnerAccepted = false
          closeTrade0x6FB09740(0)
          break
        }
        case 0x05: {
          // 0x6fb0a2e7: partner accepted (requires UI 0x17 [0x6fbaaddc] open; NOT gated by acceptDisabled!).
          // Calls 0x6fb41070(1) BEFORE switching on tradeState (sets _inventoryMode=0x0b, clears both checkmarks
          // with sound 3 if either was set), then dispatches via sub-jump-table 0x6fb0a5a0 for states 3..7.
          if (!this._trade.panelOpen && !this._trade.active) {
            break
          }
          // D2Client.dll 0x6FB0A2F8: mov DWORD PTR ds:0x6fbc77f4, 0xffffffff
          this._trade.cancelPending = false
          this._trade.cancelStartedAtMs = undefined
          initTradeInv0x6FB41070(1)
          const st = this._trade.tradeState ?? 0
          if (st === 3 || st === 5) {
            // 0x6fb0a31f (st=3) / 0x6fb0a39d (st=5): both checkmarks cleared by 0x6fb41070(1) -> plays sound 1.
            const soundId = this._trade.selfAccepted || this._trade.partnerAccepted ? 3 : 1
            this._trade.tradeState = 5
            this.pushSoundRequest({ soundId })
            this._trade.selfAccepted = false
            this._trade.partnerAccepted = true
          } else if (st === 4) {
            // 0x6fb0a361 (st=4 -> 6): plays sound 1 (total [3, 1] since selfAccepted was cleared above).
            this._trade.tradeState = 6
            if (!(this._trade.selfAccepted && this._trade.partnerAccepted)) {
              this.pushSoundRequest({ soundId: 1 })
            }
            this._trade.selfAccepted = true
            this._trade.partnerAccepted = true
          } else if (st === 6 || st === 7) {
            // 0x6fb0a518: bare ret after 0x6fb41070(1) already cleared checkmarks & set mode 0x0b.
          } else {
            tradeErrorCancel0x6FB09650()
          }
          break
        }
        case 0x06: {
          // 0x6fb0a3d5: trade opened / unaccepted / offer updated (requires UI 0x17 [0x6fbaaddc] open).
          // Echoes C2S 0x4F subcmd=8 with selfGold ([0x6fbc77ec]), then calls 0x6fb41070(1) BEFORE switching
          // via sub-jump-table 0x6fb0a5b4 for tradeState 1..7 (state 2 or 0 -> 0x6fb09650 error-cancel).
          if (!this._trade.panelOpen && !this._trade.active) {
            break
          }
          this._pendingTradeReplies.push({
            buttonId: ClickButtonId.TradeGold,
            amount: this._trade.selfGold >>> 0,
          })
          // D2Client.dll 0x6FB0A402: mov DWORD PTR ds:0x6fbc77f4, 0xffffffff
          this._trade.cancelPending = false
          this._trade.cancelStartedAtMs = undefined
          initTradeInv0x6FB41070(1)
          const st = this._trade.tradeState ?? 0
          if (st === 1) {
            // 0x6fb0a473: wait -> open; zeroes partnerGold ([0x6fbc77fc]) & closes wait dialog.
            this._trade.partnerGold = 0
            this._trade.tradeState = 3
            this._trade.active = true
            this._trade.pendingModal = null
          } else if (st === 3 || st === 4 || st === 5 || st === 6 || st === 7) {
            // 0x6fb0a427 (st=7) / 0x6fb0a444 (st=3) / 0x6fb0a4c1 (st=4..6): checkmarks already cleared by 0x6fb41070(1).
            this._trade.tradeState = 3
            this._trade.active = true
            this._trade.pendingModal = null
          } else {
            // state 0 or state 2 -> 0x6fb0a4f6 -> 0x6fb09650 (keeps panelOpen, gold, items, mode 0x0b, state=7).
            tradeErrorCancel0x6FB09650()
          }
          break
        }
        case 0x09: {
          // 0x6fb0a09d: local player speech 0x17 ("not enough room"); does NOT clear accept checkmarks.
          const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
          playTradeNoRoomSpeech0x17(selfUnit)
          break
        }
        case 0x0a: {
          // 0x6fb0a0b0: trade partner ([0x6fbc77e4]) speech 0x17; does NOT clear accept checkmarks.
          const partnerUnit =
            this._trade.partnerId !== undefined
              ? this.getUnit('player', this._trade.partnerId)
              : undefined
          playTradeNoRoomSpeech0x17(partnerUnit)
          break
        }
        case 0x0c: {
          // 0x6fb09f03: set state=0 then closeTrade(0) (does not echo C2S 0x4F subcmd=2).
          this._trade.tradeState = 0
          closeTrade0x6FB09740(0)
          break
        }
        case 0x0d: {
          // 0x6fb09f16: set state=0 then closeTrade(1) (completed; does not echo C2S 0x4F subcmd=2).
          this._trade.tradeState = 0
          closeTrade0x6FB09740(1)
          break
        }
        case 0x0e: {
          // 0x6fb0a4ff: ONLY sets red lockout [0x6fbcbe74]=1; does NOT clear accept checkmarks.
          this._trade.acceptDisabled = true
          break
        }
        case 0x0f: {
          // 0x6fb0a50e: ONLY clears red lockout [0x6fbcbe74]=0.
          this._trade.acceptDisabled = false
          break
        }
        case BUTTON_ACTION_OPEN_STASH: {
          // 0x6fb09ef1 -> 0x6fb484a0 (stores [0x6fbcbc34]=0x0c at 0x6fb48751).
          this._inventoryMode = 0x0c
          this._npcInteraction = { ...this._npcInteraction, stashOpen: true, cubeOpen: false }
          break
        }
        case BUTTON_ACTION_CLOSE_STASH: {
          // 0x6fb09efa -> 0x6fb48320: only closes stash when [0x6fbcbc34] is 0x0C or 0x0D.
          if (this._inventoryMode === 0x0c || this._inventoryMode === 0x0d) {
            this._inventoryMode = 0
            this._npcInteraction = { ...this._npcInteraction, stashOpen: false }
          }
          break
        }
        case BUTTON_ACTION_OPEN_CUBE: {
          // 0x6fb09ee8 -> 0x6fb48070 (stores [0x6fbcbc34]=0x0e at 0x6fb482a7).
          this._inventoryMode = 0x0e
          this._npcInteraction = { ...this._npcInteraction, cubeOpen: true, stashOpen: false }
          break
        }
        case 0x03:
        case 0x04:
        case 0x07:
        case 0x08:
        case 0x0b:
        case 0x12:
        case 0x13:
        case 0x14:
        default:
          // 0x6fb0a518: bare ret no-op in D2Client jump table 0x6fb0a520.
          break
      }
      break
    }

    case 'Chat': {
      const effectiveEventType = ev.eventType ?? (ev as any).chatType
      // D2Client.dll 0x6fb2f780 -> 0x6fb2fb63: S2C 0x26 handles ONLY chatType in {1, 2, 4, 5, 6, 7};
      // any other value (0x00, 0x03, >= 0x08) returns immediately without touching world state or chatLog.
      if (
        ev.kind === 'ignored' ||
        (ev.kind !== 'event' &&
          effectiveEventType !== undefined &&
          effectiveEventType !== 1 &&
          effectiveEventType !== 2 &&
          effectiveEventType !== 4 &&
          effectiveEventType !== 5 &&
          effectiveEventType !== 6 &&
          effectiveEventType !== 7)
      ) {
        break
      }
      const hasInvalidRawUnitType = (ev as { readonly rawUnitType?: number }).rawUnitType !== undefined
      const senderUnitId = ev.unit?.id ?? (ev as any).unitId
      const senderUnitType = ev.unit?.unitType ?? (ev as any).unitType ?? 0
      const senderName = ev.from ?? ev.name1 ?? (ev as any).speaker ?? (ev as any).charName
      const effectiveKind: 'say' | 'whisper' | 'overhead' | 'system' | 'event' =
        (ev.kind as string) === 'chat'
          ? 'say'
          : (ev.kind ??
            ((ev as any).chatType === 0x05
              ? 'overhead'
              : (ev as any).chatType === 0x02 || (ev as any).chatType === 0x06
                ? 'whisper'
                : (ev as any).chatType === 0x04
                  ? 'system'
                  : 'say'))

      // 1.13c Party Squelch / Ignore filtering (D2Client.dll 0x6fb2f78e -> 0x6fb4dd80):
      // - Squelched players: drop normal chat (0x01), overhead speech (0x05), and incoming whispers (0x02).
      // - Ignored players: drop incoming whispers (0x02).
      // D2Client.dll 0x6FB2F78E..0x6FB2F7AB: the gate runs before the chat type is looked at, so it covers
      // every type (4 and 6 included), but only when pkt[3] == 0 and the roster entry for pkt[4] exists.
      const rawUnitType0x26 = (ev as { readonly rawUnitType?: number }).rawUnitType
      const wireUnitType0x26: number | undefined =
        rawUnitType0x26 !== undefined
          ? rawUnitType0x26
          : typeof ev.unit?.unitType === 'number'
            ? ev.unit.unitType
            : undefined
      if (wireUnitType0x26 !== undefined && effectiveKind !== 'event') {
        if (wireUnitType0x26 === 0 && this.isPlayerSquelched(senderUnitId, senderName)) {
          break
        }
        if (
          effectiveKind === 'whisper' &&
          effectiveEventType !== 0x06 &&
          wireUnitType0x26 === 0 &&
          this.isPlayerIgnored(senderUnitId, senderName)
        ) {
          break
        }
      } else if (effectiveKind === 'say' || effectiveKind === 'overhead') {
        if (this.isPlayerSquelched(senderUnitId, senderName)) {
          break
        }
      } else if (effectiveKind === 'whisper' && effectiveEventType !== 0x06) {
        if (
          this.isPlayerSquelched(senderUnitId, senderName) ||
          this.isPlayerIgnored(senderUnitId, senderName)
        ) {
          break
        }
      }

      // 1.13c Overhead Speech Bubble (`!text`, S2C 0x26 chatType == 0x05, 0x6fb2fb3a -> 0x6fb2b470):
      // Looks up existing unit via getUnit(unitType, unitId) (permitting unitId === 0 at 0x6fb2f816);
      // drops unknown units immediately (0x6fb2fb3e: test edi, edi; je ret — NEVER calls ensureUnit!).
      // Sets unit overhead text with 10,000 ms (0x2710) lifetime; does NOT push to top-left chat stream.
      if (effectiveKind === 'overhead') {
        if (hasInvalidRawUnitType) {
          break
        }
        let unit: ClientUnit | undefined
        if (senderUnitId !== undefined) {
          if (typeof senderUnitType === 'number' && (!Number.isInteger(senderUnitType) || senderUnitType < 0 || senderUnitType > 5)) {
            break
          }
          unit = this.getUnit(senderUnitType, senderUnitId)
        } else if (senderName) {
          for (const u of this._units.values()) {
            if (u.unitType === 'player' && u.name === senderName) {
              unit = u
              break
            }
          }
        }
        if (unit) {
          const cleaned = ev.text.trim()
          if (cleaned.length > 0) {
            const tNow = this.resolveEventNowMs(nowMs)
            // D2Client.dll 0x6FB2B470 -> D2Common #10454(0, text, [0x6FBC3ACE]) (0x6FB2B4B0..0x6FB2B4B9).
            const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cleaned))
            unit.overheadText = cleaned
            unit.overheadExpireMs = tNow + ttlMs
            ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
            unit.overheadColor = ev.color ?? 0
            ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
          } else {
            unit.overheadText = undefined
            unit.overheadExpireMs = undefined
            unit.overheadColor = undefined
            ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = undefined
          }
        }
        break
      }

      // S2C 0x26 chatType == 7 opens the Inifuss recipe scroll UI (0x6fb29440) rather than chat log
      if (effectiveKind !== 'event' && effectiveEventType === 7) {
        break
      }

      const tNow = this.resolveEventNowMs(nowMs)
      let formattedEn = ev.text
      let formattedZh = ev.text
      let effectiveColor = ev.color ?? 0

      if (effectiveKind === 'event' && effectiveEventType !== undefined) {
        const argVal = (ev.arg ?? 0) >>> 0
        const subTypeVal = ev.subType ?? 0
        const name2Str = ev.name2 ?? ''
        const name2Word =
          ev.name2Word !== undefined
            ? ev.name2Word & 0xffff
            : name2Str.length > 0
              ? ((name2Str.charCodeAt(0) & 0xff) |
                  ((name2Str.length > 1 ? name2Str.charCodeAt(1) & 0xff : 0) << 8)) &
                0xffff
              : 0
        // D2Client.dll 0x6fb2e148 -> 0x6fb4d850: self roster+0x66 name (incl. corpse GUID & unitId 0)
        // for event 0x02 self-join suppression, with D2Common.#10920 / _self.name fallback.
        const hasLocalPlayer = this.selfId !== 0 || this._controlledUnit !== null
        const localPlayerName = hasLocalPlayer
          ? (getPlayerDisplayName0x6FB4D850(this, this.selfId) ?? (this._self.name || undefined))
          : undefined
        // D2Client.dll 0x6fb2cfc0 -> 0x6fb4d630: event 0x07 reads roster+0x66 (`displayName ?? charName`)
        // and suppresses non-hostility messages when self->sender has squelch bit 0x04 (`0x6fb2d1b6`).
        let resolvedPlayerName: string | undefined
        let senderSquelched = false
        if (effectiveEventType === 0x07) {
          const roster07 = findRosterEntry0x6FB4D630(this, argVal)
          resolvedPlayerName = roster07 ? (roster07.displayName ?? roster07.charName ?? '').slice(0, 15) : ''
          senderSquelched = Boolean(
            roster07 &&
              this.selfId !== 0 &&
              (getDirectedRelationFlags0x6FAFFD90(this, this.selfId, roster07.unitId) & 0x04) !== 0,
          )
          if (subTypeVal === 3) {
            // 0x6fb2d07c..0x6fb2d081: hostility-declared sound 0x10.
            this.pushSoundRequest({ soundId: 0x10 })
          }
        }
        const killerEn =
          effectiveEventType === 0x06
            ? resolve0x5AKiller113c(subTypeVal, argVal, name2Word, 'ENG')
            : undefined
        const killerZh =
          effectiveEventType === 0x06
            ? resolve0x5AKiller113c(subTypeVal, argVal, name2Word, 'CHI')
            : undefined
        const baseFmtInput = {
          eventType: effectiveEventType,
          color: ev.color ?? 0,
          arg: argVal,
          subType: subTypeVal,
          name1: senderName ?? '',
          name2: name2Str,
          name2Word,
          localPlayerName,
          resolvedPlayerName,
          senderSquelched,
        }
        const resEn = formatEventPacket0x5A(
          killerEn
            ? { ...baseFmtInput, resolvedKillerName: killerEn.name, killerMidTblId: killerEn.midTblId }
            : baseFmtInput,
          'ENG',
        )
        const resZh = formatEventPacket0x5A(
          killerZh
            ? { ...baseFmtInput, resolvedKillerName: killerZh.name, killerMidTblId: killerZh.midTblId }
            : baseFmtInput,
          'CHI',
        )
        formattedEn = resEn.text
        formattedZh = resZh.text
        effectiveColor = resEn.color
        if (effectiveEventType === 0x12) {
          // 1.13c D2Client.dll 0x6FB2E5E6..0x6FB2E660 (S2C 0x5A event 0x12 "Diablo Walks the Earth", Issue #1720):
          // 1. If gpAct != NULL (0x6fb2e609), calls D2Common.#10358(gpAct, pRoom, 5, 0, 1) for darkness eclipse.
          if (this._hasLoadedAct) {
            this._environmentState = { cycleIndex: 5, ticks: 0, eclipse: true }
            this._environmentOverrideSeq++
          }
          // 2. Starts screen shake (4000/10000/4000 ms, amp 6) and plays sound 0x1220 (monster_diablo_taunt_ex).
          this.startScreenShake(10000, 6, 4000, 4000)
          this.pushSoundRequest({ soundId: 0x1220 })
        }
      } else if (effectiveKind === 'whisper') {
        const chatType = effectiveEventType === 0x06 ? 0x06 : 0x02
        const sender = senderName ?? ''
        const rawMsg = ev.name2 ?? ev.text
        formattedEn = formatChatPacket0x26({ chatType, senderName: sender, message: rawMsg }, 'ENG').text
        formattedZh = formatChatPacket0x26({ chatType, senderName: sender, message: rawMsg }, 'CHI').text
        // D2Client.dll 0x6FB2F8EA (type 6) and 0x6FB2F991 / 0x6FB2F9C9 (type 2): push 2, pkt[8] unused.
        effectiveColor = 2
        if (sender) {
          if (chatType === 0x02) {
            this.recordIncomingWhisperTarget(sender)
          } else {
            this.recordOutgoingWhisperTarget(sender)
          }
        }
      } else if (effectiveKind === 'say') {
        const sender = senderName ?? ''
        const rawMsg = ev.name2 ?? ev.text
        if (wireUnitType0x26 !== undefined) {
          // D2Client.dll 0x6FB2F9ED..0x6FB2FB28: layout depends on pkt[3]; colour stays pkt[8].
          const fmtIn = {
            chatType: 0x01,
            color: ev.color ?? 0,
            senderName: sender,
            message: rawMsg,
            unitType: wireUnitType0x26,
          }
          formattedEn = formatChatPacket0x26(fmtIn, 'ENG').text
          formattedZh = formatChatPacket0x26(fmtIn, 'CHI').text
        } else if (sender && !rawMsg.startsWith(`${sender}: `) && !rawMsg.startsWith(`${sender}：`)) {
          formattedEn = formatChatPacket0x26(
            { chatType: 0x01, color: ev.color ?? 0, senderName: sender, message: rawMsg },
            'ENG',
          ).text
          formattedZh = formatChatPacket0x26(
            { chatType: 0x01, color: ev.color ?? 0, senderName: sender, message: rawMsg },
            'CHI',
          ).text
        }
      } else if (effectiveKind === 'system') {
        const rawMsg = ev.name2 ?? ev.text
        formattedEn = rawMsg
        formattedZh = rawMsg
        if (ev.color === undefined && (ev as any).chatType === 0x04) {
          effectiveColor = 4
        }
      }

      const displayText = this.lang === 'ENG' ? formattedEn : formattedZh
      // D2Client.dll 0x6fb2e02e / 0x6fb2e53f / 0x6fb2e67c / 0x6fb2d850: silent or empty event messages
      // (0x0C, 0x0E, >0x12, self-join 0x02, invalid/squelched 0x07) must never enqueue fake chat rows.
      if (effectiveKind === 'event' && displayText.length === 0) {
        break
      }
      const entry: ChatLogEntry = {
        id: this._nextChatEntryId++,
        kind: effectiveKind,
        from: senderName,
        unit:
          ev.unit ??
          (senderUnitId !== undefined ? { unitType: senderUnitType, id: senderUnitId } : undefined),
        text: displayText,
        rawText: ev.name2 ?? ev.text,
        formattedEn,
        formattedZh,
        color: effectiveColor,
        eventType: effectiveEventType,
        subType: ev.subType,
        arg: ev.arg,
        createdAtMs: tNow,
        expireAtMs: tNow + CHAT_LINE_TTL_MS,
        elapsedMs: 0,
      }

      // Persistent Message Log (`0x6fb2db7e`: max 128 entries, unaffected by 10s overlay expiration)
      this._chatLog.push(entry)
      while (this._chatLog.length > MESSAGE_LOG_MAX_ENTRIES) {
        this._chatLog.shift()
      }

      // Active Top-Left Chat Stream (`0x6fb2b730`: expires after 10,000 ms)
      this._activeChatStream.push({ ...entry })
      while (this._activeChatStream.length > MESSAGE_LOG_MAX_ENTRIES) {
        this._activeChatStream.shift()
      }
      // D2Client.dll 0x6FB2D9EA..0x6FB2DA1A: play sound ID 6 (cursor_switch) when enqueuing screen chat message, deduped per frame.
      if ((this as { _lastChatNotifyFrame?: number })._lastChatNotifyFrame !== this.frameCount) {
        ;(this as { _lastChatNotifyFrame?: number })._lastChatNotifyFrame = this.frameCount
        this.pushSoundRequest({ kind: 'sound', soundId: 6 })
      }
      break
    }

    case 'PlaySound': {
      // S2C 0xA4 MonsterSpecialSkill (`src/netproto/d2gs/s2c/misc.ts:151`) decodes as
      // `{ type: 'PlaySound', sound: classId }` with `unit === undefined`.
      // D2Client.dll `0x6fb5d760` plays ZERO sound — guard `if (!ev.unit) break;` (D8 / D24).
      if (!ev.unit) {
        break
      }
      // S2C 0x2C PlaySound (`D2Client.dll` `0x6fb5d740` -> `0x6fad3f20`):
      // Looks up unit via `D2CLIENT_FindClientSideUnit` (`0x6fb54e20`) BEFORE switching on `nSound`.
      // If the unit is not present in ClientWorld, `0x6fad3f3b` returns immediately and plays nothing.
      const uType = unitTypeFromId(ev.unit.unitType)
      const uId = Number(ev.unit.id ?? 0)
      const isSelfPlayer = uType === 'player' && this.selfId !== 0 && uId === this.selfId
      const unit = this.getUnit(uType, uId)
      // D2Client.dll 0x6FAD3F38..0x6FAD3F41: unconditionally return on unit lookup miss!
      if (!unit) {
        break
      }
      // D2Client.dll 0x6FAD41C5..0x6FAD41F5: case 92 sets deferred Tower speech timers (+25 / +75)
      // when code 37 (0x25) previously stored a pending Tower speech sound.
      if (ev.sound === 92) {
        if (((this as any)._pendingTowerSpeechSoundId as number | undefined) ?? 0) {
          ;(this as any)._towerDeferredSpeechTick1 = this.frameCount + 25
          ;(this as any)._towerDeferredSpeechTick2 = this.frameCount + 75
          ;(this as any)._towerDeferredSpeechArmed = true
        }
        break
      }
      // D2Client.dll 0x6FAD3200: 75-tick (0x4B) same-sound audio dedup for player codes 19..24 ([0x6FBCC4D0]/[0x6FBCC4CC]).
      // Dedup suppresses only the duplicate audio request, never blocking client QoL hints below.
      let dedup0x2CVoiceAudio = false
      if (uType === 'player' && ev.sound >= 19 && ev.sound <= 24) {
        const lastCode = (this as any)._last0x2CVoiceCode as number | undefined
        const lastTick = ((this as any)._last0x2CVoiceTick as number | undefined) ?? -100
        if (lastCode === ev.sound && this.frameCount - lastTick < 75) {
          dedup0x2CVoiceAudio = true
        } else {
          ;(this as any)._last0x2CVoiceCode = ev.sound
          ;(this as any)._last0x2CVoiceTick = this.frameCount
        }
      }
      const unitClassId = unit.classId
      const unitX = unit.x
      const unitY = unit.y
      const unitMode = unit.mode
      // 0x6FAD3FBA: Case 12 reads stat 350 from state 0x44 (68) statlist (fallback to merged unit stats).
      const state68Stats = unit.stats.getStateStats(68)
      const state68ModSkill = state68Stats?.find((s) => s.statId === 350)?.value ?? 0
      const modSkillId = state68ModSkill > 0 ? state68ModSkill : unit.stats.get(350)
      // D2Client.dll 0x6FAD2C10 (PlayMonsterFleeSound, S2C 0x2C case 17):
      // Enforce 4-tick global combat-sound cooldown ([0x6FBCC4C4]) and roll 6..8 tick delay via local player LCG.
      let fleeDelayTicks: number | undefined
      if (ev.sound === 17) {
        const lastCombatTick = ((this as any)._lastCombatSoundTick as number | undefined) ?? -100
        if (((this.frameCount - lastCombatTick) >>> 0) < 4) {
          break
        }
        const selfUnitForSeed = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
        const seedTarget = selfUnitForSeed?.seed ?? this._questFxSeed
        fleeDelayTicks = rollMonsterFleeDelayTicks113c(seedTarget)
      }
      const resolved = resolve0x2CPlaySound113c(
        ev.sound,
        {
          unitType: uType,
          id: uId,
          classId: unitClassId,
          x: unitX,
          y: unitY,
          mode: unitMode,
          isLocalPlayer: isSelfPlayer,
          ...(modSkillId > 0 ? { modifierListSkillId: modSkillId } : {}),
          hasSkill: (skillId: number) =>
            isSelfPlayer ? (this._self.skills.get(skillId) ?? 0) > 0 : true,
          ...(unit.isUnique !== undefined ? { isUnique: unit.isUnique } : {}),
          ...(unit.isMinion !== undefined ? { isMinion: unit.isMinion } : {}),
          ...(unit.isChampion !== undefined ? { isChampion: unit.isChampion } : {}),
          ...(unit.isSuperUnique !== undefined ? { isSuperUnique: unit.isSuperUnique } : {}),
          ...(unit.superUniqueId !== undefined ? { superUniqueId: unit.superUniqueId } : {}),
          ...(unit.name !== undefined ? { name: unit.name } : {}),
        },
        {
          localPlayerId: this.selfId,
          localPlayerX: this._self.x,
          localPlayerY: this._self.y,
          ...(fleeDelayTicks !== undefined ? { fleeDelayTicks } : {}),
          greetingOptions: { mode: 0, rng: () => 0.9 },
        },
      )
      if (resolved !== null && !dedup0x2CVoiceAudio) {
        // D2Client.dll 0x6FAD2C7D / 0x6FAD4306: stamp [unit+0x7C] (lastModeSoundTick) and global [0x6FBCC4C4] on flee/speech.
        unit.lastModeSoundTick = this.frameCount
        ;(unit as any)._lastModeSoundTick = this.frameCount
        if (ev.sound === 17) {
          ;(this as any)._lastCombatSoundTick = this.frameCount
        }
        if (resolved.deferTowerSpeech && resolved.speechSoundId !== undefined) {
          // Code 37 (Forgotten Tower): store deferred speech for code 92 and mute BGM without immediate speech!
          ;(this as any)._pendingTowerSpeechSoundId = resolved.speechSoundId
          this.pushSoundRequest({
            ...resolved,
            speechSoundId: undefined,
          })
        } else {
          if (resolved.speechSoundId !== undefined) {
            this._speechPendingCount += 1
          }
          this.pushSoundRequest(resolved)
          // D2Client.dll 0x6FB2C270: in CJK locales (CHI/KOR/JPN), attach voice-line overhead subtitles
          // via 0x6FB2B470 for player/monster voice sounds in [0x0B76..0x1230] (only when played, never deferred).
          const playedVoiceSoundId = resolved.speechSoundId ?? resolved.soundId
          if (playedVoiceSoundId !== undefined) {
            const cjkSubtitle = resolveCjkVoiceSubtitle113c(
              uType,
              unitClassId,
              playedVoiceSoundId,
              this.lang,
            )
            if (cjkSubtitle !== null) {
              const tNow = this.resolveEventNowMs()
              const ttlMs = overheadSpeechTtlMs113c(overheadSpeechByteLength113c(cjkSubtitle))
              unit.overheadText = cjkSubtitle
              unit.overheadExpireMs = tNow + ttlMs
              ;(unit as { _overheadTtlMs?: number | undefined })._overheadTtlMs = ttlMs
              ;(unit as { _overheadElapsedMs?: number | undefined })._overheadElapsedMs = 0
              unit.overheadColor = 0
            }
          }
        }
      }
      if (isSelfPlayer && this._pendingQuestObjectInteract !== null) {
        const pending = this._pendingQuestObjectInteract
        const tNow = this.resolveEventNowMs()
        if (tNow < pending.sentAtMs || tNow - pending.sentAtMs > QUEST_OBJECT_REJECT_WINDOW_MS) {
          this._pendingQuestObjectInteract = null
        } else if (
          this._npcInteraction.activeWindow !== 'orifice' &&
          (this.getUnit('object', pending.objectId)?.mode ?? pending.mode) === pending.mode
        ) {
          const hint = resolveServerQuestObjectRejectHint113c({
            pending,
            soundId: ev.sound,
            gameDifficulty: this.difficulty,
            containers: this._containers,
            quests: this._quests,
            lang: this.lang,
          })
          if (hint !== null) {
            this._pendingQuestObjectInteract = null
            const prevHint = this._lastQuestQolHint
            if (
              !prevHint ||
              prevHint.text !== hint ||
              tNow < prevHint.atMs ||
              tNow - prevHint.atMs >= QUEST_QOL_HINT_COOLDOWN_MS
            ) {
              this._lastQuestQolHint = { text: hint, atMs: tNow }
              addLocalSystemMessageImpl.call(this, hint, RED_TEXT, tNow)
            }
          }
        }
      }
      break
    }

    case 'Merc': {
      if (ev.kind === 'assign' && ev.mercId !== undefined) {
        const isSummonAction = (ev as any).isSummonAction === true || (ev as any).summonAction !== undefined
        const action = (ev as any).summonAction ?? ev.stat ?? 1
        if (isSummonAction && action === 0) {
          // 1.13c D2Client.dll 0x6fb5c720 -> 0x6fad1840(petId):
          // Find node in g_pPetList (`_pets`) matching petId; if `petType === 7 && ownerId === gpPlayer->id`
          // (`0x6fad185f..0x6fad1883`, with null gpPlayer yielding 0xFFFFFFFF), KEEP the node and set
          // `[+0x20] = 1` (`isDead = true`) without zeroing `lifePct`. For all other pets and remote players'
          // mercs, unlink and remove the node from `_pets` (`0x6fad1884..0x6fad18b9`).
          const localPlayerId = this.selfId !== 0 ? this.selfId >>> 0 : 0xffffffff
          const existingPet = this._pets.get(ev.mercId)
          if (existingPet && existingPet.petType === 7 && (existingPet.ownerId >>> 0) === localPlayerId) {
            existingPet.isDead = true
            if (this._merc && this._merc.mercId === ev.mercId) {
              this._merc.isDead = true
            }
          } else {
            this._pets.delete(ev.mercId)
            if (this._merc && this._merc.mercId === ev.mercId && existingPet === undefined) {
              this._merc.isDead = true
            }
          }
          this._containers.setSelfMercId(resolveOwnMercId113c(this))
          break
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
          const petUnit = this.getUnit('monster', ev.mercId)
          if (petUnit && petUnit.classId === 0 && ev.classId && ev.classId > 0) {
            petUnit.classId = ev.classId
          }
          const petOwnerId = ev.ownerId ?? this.selfId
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
            for (const m of Array.from(this._monsters.values())) {
              if (m.id >= 900000 && m.classId === resolvedPetClassId) {
                this._units.delete(m.key)
                this._monsters.delete(m.id)
                this._pets.delete(m.id)
                this.npcMotion.removeMonster(m.id)
              }
            }
          }
          // D2Client.dll 0x6fad1918..0x6fad194a (called by both 0x7A and 0x81):
          // New node initializes lifePct = 0x64 (100, percent scale); existing node updates
          // classId/ownerId/petType and clears isDead ([+0x20]=0) WITHOUT resetting lifePct.
          const prevPet = this._pets.get(ev.mercId)
          const useScale100 = is0x81 || isSummonAction
          this._pets.set(ev.mercId, {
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
            const ownerPlr = this.getUnit('player', petOwnerId)
            const explicitOwnerWClass =
              (ownerPlr as { weaponClass?: string } | undefined)?.weaponClass ??
              (ownerPlr as { wclass?: string } | undefined)?.wclass
            const ownerEquip =
              petOwnerId === this.selfId && this.selfId !== 0
                ? Array.from(this._containers.equipment.values())
                : Array.from(this.resolvePlayerActiveEquipment(petOwnerId, false) ?? [])
            const ownerWClass =
              explicitOwnerWClass ??
              (ownerEquip.length > 0 ? resolveEquippedWeaponClass(ownerEquip) : undefined)
            if (ownerWClass) {
              petUnit.ownerWeaponClass = ownerWClass
            }
            if (petUnit.classId === 363 || petUnit.classId === 364) {
              this.initMonsterPaletteIndex(petUnit)
            }
          }
        } else {
          // petType === 7 (hireling): BOTH 0x7A and 0x81 call 0x6fad18c0 to register/update g_pPetList
          // for ALL owners (including teammates' hirelings!), while maintaining local `this._merc` /
          // `this._self.mercId` projection ONLY when owner matches local player (selfId !== 0).
          const useScale100 = is0x81 || isSummonAction
          const isOwnOwner = useScale100
            ? this.selfId !== 0 && ev.ownerId === this.selfId
            : ev.ownerId === undefined || ev.ownerId === this.selfId || this.selfId === 0
          const targetOwnerId = ev.ownerId ?? this.selfId
          // D2Client.dll 0x6FAD18C0 accepts any petUnitId (incl. 0) on both wire 0x7A and wire 0x81;
          // keep mercId === 0 clear strictly for legacy synthetic events without source: 0x81.
          const hasPetNode = isSummonAction || is0x81 || ev.mercId !== 0
          const prevPet = hasPetNode ? this._pets.get(ev.mercId) : undefined
          const mercUnit = hasPetNode ? this.getUnit('monster', ev.mercId) : undefined

          if (isOwnOwner) {
            const prevMerc = this._merc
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
              this._containers.clearMerc()
            }
            if (prevMerc && prevMerc.mercId !== 0 && prevMerc.mercId !== ev.mercId) {
              this._pets.delete(prevMerc.mercId)
              if (isReplacingMerc) {
                this._pendingMercStats.delete(prevMerc.mercId)
                this._monsters.delete(prevMerc.mercId)
                this.npcMotion.removeMonster(prevMerc.mercId)
                this._units.delete(makeUnitKey(1, prevMerc.mercId))
              }
            }
            this._self.mercId = ev.mercId === 0 ? null : ev.mercId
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
                this,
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
              const pendingStats = this._pendingMercStats.get(ev.mercId)
              if (pendingStats) {
                for (const [statId, val] of pendingStats) {
                  mergedStats.set(statId, val)
                }
                this._pendingMercStats.delete(ev.mercId)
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
            this._merc = !hasPetNode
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
                  hireList: this._mercHireList,
                }
            if (hasPetNode) {
              for (const [id, p] of this._pets.entries()) {
                if (p.petType === 7 && p.ownerId === targetOwnerId && id !== ev.mercId) {
                  this._pets.delete(id)
                }
              }
              this._pets.set(ev.mercId, {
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
              for (const [id, p] of this._pets.entries()) {
                if (p.petType === 7 && p.ownerId === targetOwnerId) {
                  this._pets.delete(id)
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
                this,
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
            for (const [id, p] of this._pets.entries()) {
              if (p.petType === 7 && p.ownerId === targetOwnerId && id !== ev.mercId) {
                this._pets.delete(id)
              }
            }
            this._pets.set(ev.mercId, {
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
        const mUnit = ev.mercId !== undefined ? this.getUnit('monster', ev.mercId) : undefined
        if (!mUnit) break
        const statId = ev.stat ?? ev.statId ?? 13
        if (statId === 12) {
          recalcUnitEquipment0x6FB32FE0(this, mUnit)
        }
        const isCurrentMerc = Boolean(this._merc && this._merc.mercId === ev.mercId)
        const baseVal = mUnit.stats.has(statId)
          ? mUnit.stats.getBase(statId)
          : isCurrentMerc && this._merc!.stats.has(statId)
            ? this._merc!.stats.get(statId)!
            : isCurrentMerc && statId === 13 && this._merc!.exp !== undefined
              ? this._merc!.exp
              : 0
        const v = statId === 13 ? (baseVal + ev.value) >>> 0 : (baseVal + ev.value) | 0
        mUnit.stats.set(statId, v, 0)
        if (isCurrentMerc && this._merc) {
          this._merc.stats.set(statId, v)
          if (statId === 13) {
            this._merc.exp = v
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
          const mercUnit = this.getUnit('monster', ev.mercId)
          if (!mercUnit) break
          if (statId === 12) {
            recalcUnitEquipment0x6FB32FE0(this, mercUnit)
          }
          const v = statId === 13 ? ev.value >>> 0 : ev.value | 0
          mercUnit.stats.set(statId, v, 0)
          if (this._merc && this._merc.mercId === ev.mercId) {
            this._merc.stats.set(statId, v)
            if (statId === 13) {
              this._merc.exp = v
            }
          }
        } else if (ev.mercId === undefined && revNameId !== undefined && revCost !== undefined) {
          // 0x9B MercReviveCost (D2Client.dll 0x6fb5e1e0 -> 0x6fafa350): stores the name id at
          // `word [0x6fba23e8]` and the cost at `dword [0x6fbcc334]`. D2Game sends `0x9B(nameId, cost)` when
          // the hireling dies (0x6fcb8120 -> 0x6fcb8200) or on join with a dead hireling (0x6fcb75a8), and
          // `0x9B(0xFFFF, 0)` to clear it after a resurrect / hire (0x6fc6906a, 0x6fce0faa).
          this._deadMercNameId = revNameId & 0xffff
          this._deadMercReviveCost = this._deadMercNameId === DEAD_MERC_NAME_ID_NONE ? 0 : revCost
          if (this._deadMercNameId === DEAD_MERC_NAME_ID_NONE) {
            if (this._merc) {
              if (this._merc.mercId === 0) {
                // Placeholder created from a previous 0x9B dead record with no hireling unit: nothing left.
                this._merc = null
              } else {
                this._merc.reviveCost = 0
                this._merc.deadNameId = undefined
                this._merc.reviveNameId = undefined
                const liveMercUnit = this.getUnit('monster', this._merc.mercId)
                if (
                  liveMercUnit &&
                  !liveMercUnit.dead &&
                  liveMercUnit.mode !== 0 &&
                  liveMercUnit.mode !== 12 &&
                  liveMercUnit.lifePct > 0
                ) {
                  this._merc.isDead = false
                }
              }
            }
            this._containers.setSelfMercId(resolveOwnMercId113c(this))
            break
          }
          const currentClassId = this._merc?.classId ?? 0
          const resolvedName = resolveHirelingName(currentClassId, revNameId, 'ENG')
          const resolvedNameZh = resolveHirelingName(currentClassId, revNameId, 'CHI')
          if (!this._merc) {
            this._merc = {
              mercId: 0,
              ownerId: this.selfId,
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
              hireList: this._mercHireList,
            }
          } else {
            // D2Client.dll 0x6fb5e1e0 -> 0x6fafa350: S2C 0x9B only writes dead-merc globals [0x6fba23e8]/[0x6fbcc334]
            // and NEVER deletes nodes from g_pPetList (`_pets`), preserving the dead local hireling node retained
            // by 0x6fad1840 (`RemoveRosterPet`, S2C 0x7A action=0).
            this._merc.nameId = revNameId
            this._merc.name = resolvedName
            this._merc.nameZh = resolvedNameZh
            this._merc.deadNameId = revNameId
            this._merc.reviveNameId = revNameId
            this._merc.reviveCost = revCost
            this._merc.lifePct = 0
            this._merc.isDead = true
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
          this._mercHireList.length = 0
        } else {
          // 0x4E MercForHire (D2Client.dll 0x6faf5a50): fixed 10-slot table (0x6fbc9685..0x6fbc9725, stride 0x10);
          // drop 11th and subsequent entries until 0x4F clears the list.
          if (this._mercHireList.length < MERC_HIRE_LIST_MAX_SLOTS_113C) {
            this._mercHireList.push({
              nameId: ev.nameId & 0xffff,
              seed: (ev.seed ?? ev.value ?? 0) >>> 0,
            })
          }
        }
      }
      this._containers.setSelfMercId(resolveOwnMercId113c(this))
      break
    }

    case 'Portal': {
      const localId = Number(ev.localId ?? (ev as any).portalId ?? 0) >>> 0
      if (ev.source === 0x60) {
        // S2C 0x60 TownPortalState (7B, D2Client.dll 0x6fb5d2f0 -> 0x6fad47a0):
        // - Requires non-null gpPlayer ([0x6fbcbbfc], 0x6fb5d303).
        // - Looks up UNIT_OBJECT localId in table[2]; requires classId 0x3B (59) or 0x3C (60).
        // - Writes pObjectData+0x04 = areaId, ORs ONLY bits 0x01|0x02 into pObjectData+0x05 (#10258/#10111).
        // - Merges into _portals without erasing ownerId/ownerName/remoteId set by 0x82.
        if (this.selfId === 0 && this._controlledUnit === null) {
          break
        }
        const obj = this.getUnit('object', localId)
        if (!obj || (obj.classId !== 0x3b && obj.classId !== 0x3c)) {
          break
        }
        const areaId = (ev.areaId ?? ev.destAreaId ?? 0) & 0xff
        const prev = this._portals.get(localId)
        const baseFlags = obj.portalFlags ?? prev?.flags ?? 0
        const nextFlags = (baseFlags | ((ev.flags ?? 0) & 0x03)) & 0xff
        obj.portalAreaId = areaId
        obj.portalFlags = nextFlags
        this._portals.set(localId, {
          ...(prev ?? { localId }),
          localId,
          areaId,
          flags: nextFlags,
        })
        break
      }
      if (ev.source === 0x82) {
        // S2C 0x82 PortalOwnership (29B, D2Client.dll 0x6fb5d160):
        // - Writes ownerName (max 15 chars, Storm.#501(..., 0x10)) to localId object's pObjectData+0x28
        //   without disturbing areaId (+0x04) or flags (+0x05); merges into _portals.
        // - If remoteId === 0xFFFFFFFF (0x6fb5d1a8), returns immediately without updating remote/roster.
        // - Otherwise writes ownerName to remoteId object + merges remoteId into _portals, and writes
        //   [roster+0x3C]=localId, [roster+0x40]=remoteId on ownerId's roster entry (0x6fb4d630).
        const ownerId = Number(ev.ownerId ?? 0) >>> 0
        const ownerName = (ev.ownerName ?? '').slice(0, 15)
        const remoteId = ev.remoteId !== undefined ? Number(ev.remoteId) >>> 0 : 0xffffffff
        const localObj = this.getUnit('object', localId)
        if (localObj) {
          localObj.portalOwnerName = ownerName
        }
        const prevLocal = this._portals.get(localId)
        this._portals.set(localId, {
          ...(prevLocal ?? { localId }),
          localId,
          ownerId,
          ownerName,
          ...(remoteId !== 0xffffffff ? { remoteId } : {}),
        })
        if (remoteId === 0xffffffff) {
          break
        }
        const remoteObj = this.getUnit('object', remoteId)
        if (remoteObj) {
          remoteObj.portalOwnerName = ownerName
        }
        const prevRemote = this._portals.get(remoteId)
        this._portals.set(remoteId, {
          ...(prevRemote ?? { localId: remoteId }),
          localId: remoteId,
          remoteId: localId,
          ownerId,
          ownerName,
        })
        const roster = findRosterEntry0x6FB4D630(this, ownerId)
        if (roster) {
          this._party.set(roster.unitId, {
            ...roster,
            portalLocalId: localId,
            portalRemoteId: remoteId,
          })
        }
        break
      }
      // Untagged synthetic Portal event: merge instead of destructively overwriting existing fields.
      const prev = this._portals.get(localId)
      const nextAreaId = ev.areaId ?? ev.destAreaId ?? prev?.areaId
      const nextFlags =
        ev.flags !== undefined
          ? ((prev?.flags ?? 0) | (ev.flags & 0x03)) & 0xff
          : prev?.flags
      const nextOwnerName = ev.ownerName !== undefined ? ev.ownerName.slice(0, 15) : prev?.ownerName
      const nextOwnerId = ev.ownerId !== undefined ? Number(ev.ownerId) >>> 0 : prev?.ownerId
      const nextRemoteId =
        ev.remoteId !== undefined && Number(ev.remoteId) >>> 0 !== 0xffffffff
          ? Number(ev.remoteId) >>> 0
          : prev?.remoteId
      const obj = this.getUnit('object', localId)
      if (obj) {
        if (nextAreaId !== undefined && (obj.classId === 0x3b || obj.classId === 0x3c)) {
          obj.portalAreaId = nextAreaId & 0xff
        }
        if (nextFlags !== undefined && (obj.classId === 0x3b || obj.classId === 0x3c)) {
          obj.portalFlags = nextFlags
        }
        if (nextOwnerName !== undefined) {
          obj.portalOwnerName = nextOwnerName
        }
      }
      this._portals.set(localId, {
        ...(prev ?? { localId }),
        localId,
        ...(nextRemoteId !== undefined ? { remoteId: nextRemoteId } : {}),
        ...(nextOwnerName !== undefined ? { ownerName: nextOwnerName } : {}),
        ...(nextOwnerId !== undefined ? { ownerId: nextOwnerId } : {}),
        ...(nextAreaId !== undefined ? { areaId: nextAreaId & 0xff } : {}),
        ...(nextFlags !== undefined ? { flags: nextFlags } : {}),
      })
      break
    }

    case 'Pong':
      this.lastRttMs = ev.rttMs
      break

    case 'SaveChunk': {
      // S2C 0xB3 SaveChunk (D2Client.dll 0x6fb5cd70..0x6fb5ce19):
      // If active buffer is null OR `isFirst` (pkt[2] !== 0), free any prior buffer, zero offset,
      // and allocate `totalSize` bytes; append `chunk` at current offset; once `offset === totalSize`,
      // commit completed payload (with 0x6fb5c55c .d2s header check) and release the active buffer.
      const totalSize = (ev.totalSize ?? 0) >>> 0
      const chunk = ev.chunk instanceof Uint8Array ? ev.chunk : new Uint8Array(0)
      if (this._saveChunkBuf === null || ev.isFirst) {
        this._saveChunkBuf = null
        this._saveChunkOffset = 0
        this._saveChunkTotalSize = 0
        if (totalSize > MAX_SAVE_CHUNK_FILE_BYTES) {
          break
        }
        this._saveChunkBuf = new Uint8Array(totalSize)
        this._saveChunkTotalSize = totalSize
        this._saveChunkOffset = 0
      }
      if (this._saveChunkOffset + chunk.byteLength > this._saveChunkBuf.byteLength) {
        // Guard against malformed overflowing chunks without retaining corrupt state.
        this._saveChunkBuf = null
        this._saveChunkOffset = 0
        this._saveChunkTotalSize = 0
        break
      }
      if (chunk.byteLength > 0) {
        this._saveChunkBuf.set(chunk, this._saveChunkOffset)
        this._saveChunkOffset += chunk.byteLength
      }
      if (this._saveChunkOffset === totalSize) {
        // D2Client.dll 0x6fb5c55c: SaveCharacter uses [0x6fbcbbd0] (actual offset), not initial alloc size.
        const completed =
          this._saveChunkOffset === this._saveChunkBuf.byteLength
            ? this._saveChunkBuf
            : this._saveChunkBuf.slice(0, this._saveChunkOffset)
        const flagsWord = extractD2sCharacterFlagsWord0x6FB5C530(completed)
        this._lastCompletedSave = completed
        this._lastCompletedSaveValidD2s = flagsWord !== null
        if (flagsWord !== null) {
          // D2Client.dll 0x6fb5c59c / 0x6fb5c5b6: write extracted u16 flags/progression to WORD [pGameInfo + 0x1EB].
          this._questLog.seedClassicEndgameFlags113c(flagsWord)
        }
        this._completedSaveSeq++
        this._saveChunkBuf = null
        this._saveChunkOffset = 0
        this._saveChunkTotalSize = 0
      }
      break
    }

    case 'Warden':
    case 'Opaque':
      break
  }

  for (const cb of this._changeListeners) {
    cb(ev)
  }
}

/**
 * Revive (#95) resurrects the corpse unit in place (D2Game `SKILLS_SrvDo058_Revive` 0x6FC71340: same unitId and
 * classId, mode 12 -> 1, then STATE_REVIVE 96), unlike Raise Skeleton/Mage which spawn a new unit. The client cast
 * (`SKILLS_CltSt24_Revive` 0x6FB78620) only spawns revivesmall/medium/large, so a living unit must never keep the
 * corpse-consumption marks STATE_CORPSE_NODRAW (104) / STATE_CORPSE_NOSELECT (118) / `corpseSuppressed`, which
 * the drawables and pickers treat as "corpse gone".
 */
/**
 * D2Client.dll `0x6FB57605..0x6FB57622` -> `0x6FAD46F0` (`OBJECTS_InitShrine`) -> `0x6FAD5950`:
 * For a shrine object (`D2Common.#10934`, `Objects.txt` `isShrine`), binds `Shrines.txt` record
 * (`D2Common.#10403` / `#10128`) from `pObjectData+0x04` (`interactType ?? flags`), clears any prior
 * shrine overlays (`0x6FB19660`), and when `unit.mode === 0` attaches `0x6FB82F60[code]` overlays
 * (`ovl1` 59..68 & `ovl2` 57..58, type 3 looping) for codes `6..15`.
 */
function syncShrineInit0x6FAD46F0(world: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.unitType !== 'object') return
  const meta = CANONICAL_113C_OBJECTS[unit.classId]
  if (!meta?.isShrine) return
  if (meta.selectableMask === 0 || unit.classId === 625 || meta.nameEn?.toLowerCase() === 'an evil force') {
    return
  }
  const shrineCode = (unit.interactType ?? unit.flags) & 0xff
  unit.shrineType = shrineCode
  unit.shrineRecord = CANONICAL_113C_SHRINES[shrineCode]
  const pair = SHRINE_CODE_TO_OVERLAYS_113C[shrineCode]
  if (!pair) return
  const iconLower = pair.icon.toLowerCase()
  const shimmerLower = pair.shimmer.toLowerCase()
  unit.overlays = unit.overlays.filter(
    (o) => o.token.toLowerCase() !== iconLower && o.token.toLowerCase() !== shimmerLower,
  )
  if (unit.mode === 0) {
    world.attachUnitOverlay(unit, pair.icon, true)
    world.attachUnitOverlay(unit, pair.shimmer, true)
  }
}

export function clearRevivedCorpseMarks113c(unit: ClientUnit): void {
  if (unit.unitType !== 'monster') return
  unit.states.remove(104)
  unit.states.remove(118)
  unit.corpseSuppressed = false
  unit.clientNoDraw = false
}

export function applyUnitModeImmediateImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  ev: Extract<ServerEvent, { readonly type: 'UnitMode' }>,
  nowMs?: number,
): void {
  const uId = unit.id
  if (
    unit.unitType === 'item' &&
    (ev.source === 0x0c || ev.source === 0x0d) &&
    ev.rawCmd !== undefined
  ) {
    // D2Client.dll 0x6fada786 -> 0x6fb31d30: only cmd === 2 updates mode = msg[1] and UNITFLAG_SELECTABLE (0x02).
    if (ev.rawCmd === 2) {
      const msg0 = (ev.source === 0x0c ? (ev.hitClass ?? 0) : (ev.at?.x ?? 0)) >>> 0
      const msg1 = (ev.source === 0x0c ? (ev.rawLife ?? ev.lifePct ?? 0) : (ev.at?.y ?? 0)) >>> 0
      unit.mode = msg1
      unit.flags = msg0 !== 0 ? (unit.flags | 0x02) >>> 0 : (unit.flags & ~0x02) >>> 0
    }
    return
  }
  if (
    unit.unitType === 'object' &&
    (ev.source === 0x0c || ev.source === 0x0d) &&
    ev.rawCmd !== undefined
  ) {
    // D2Client.dll 0x6fada775 -> 0x6fad5ce0 (ObjectEvent): event 3 -> 0x6fad59f0 (ObjectSetMode) + shrine/overlay/flags/sound;
    // event 0x15 -> 0x6fad4b90 (ShrineOperateEvent + 0x6fad4a70 operate sound).
    if (ev.rawCmd === 3) {
      const nextMode = ev.source === 0x0c ? (ev.rawLife ?? ev.lifePct ?? 0) : (ev.at?.y ?? 0)
      const eventFlag0cd = ev.source === 0x0c ? (ev.hitClass ?? 0) : (ev.at?.x ?? 0)
      const objRec0cd =
        Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < OBJECTS_TXT_113C.length
          ? OBJECTS_TXT_113C[unit.classId]
          : undefined
      const maxModes0cd = objRec0cd?.lit.length ?? 8
      if (!Number.isInteger(nextMode) || nextMode < 0 || nextMode >= maxModes0cd) {
        return
      }
      const prevMode0cd = unit.mode
      let doorRes0cd: ReturnType<typeof applyDoorSetMode0x6FAD5040> | undefined
      if (objRec0cd) {
        if (objRec0cd.isDoor !== 0) {
          doorRes0cd = applyDoorSetMode0x6FAD5040(unit, objRec0cd, nextMode, eventFlag0cd, this._timeMs)
        } else {
          unit.mode = nextMode
          const nextObjFlags = applyObjectUnitFlags0x6FAD5490(
            unit.classId,
            nextMode,
            unit.objectUnitFlags ?? (unit.flags & ~0xff),
            false,
          )
          unit.objectUnitFlags = nextObjFlags
          if (unit.interactType === undefined) {
            unit.flags = nextObjFlags
          }
          setObjectLight(unit, objRec0cd, objectLitForMode(objRec0cd, nextMode))
          resetObjectAnim(unit, objRec0cd)
          syncShrineInit0x6FAD46F0(this, unit)
          const isSparkly0cd =
            unit.classId === 354 ||
            unit.classId === 355 ||
            unit.classId === 356 ||
            unit.classId === 397 ||
            unit.classId === 405 ||
            unit.classId === 406 ||
            unit.classId === 407 ||
            unit.classId === 455
          if (isSparkly0cd) {
            if (nextMode === 0) {
              if (!unit.overlays.some((o) => o.token === 'multigleam')) {
                this.attachUnitOverlay(unit, 'multigleam', true)
              }
            } else {
              removeUnitOverlay113c(unit, 'multigleam')
            }
          }
        }
        for (const snd of updateObjectModeSound113c(unit, objRec0cd)) {
          this.pushSoundRequest({
            ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
            ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
            ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
          })
        }
      } else {
        unit.mode = nextMode
      }
      if (prevMode0cd !== unit.mode) {
        unit.modeStartedAtMs = this._timeMs
        unit.animStartedAtMs = this._timeMs
      }
      this.updateObjectCollisionFootprint(unit, doorRes0cd?.clearCollision === true)
    } else if (ev.rawCmd === 0x15) {
      const playerId = ev.source === 0x0c ? (ev.hitClass ?? 0) : (ev.at?.x ?? 0)
      applyShrineOperateFx.call(this, unit, playerId)
    }
    return
  }
  if (unit.unitType === 'object' && ev.eventCode !== undefined && ev.eventCode !== 3) {
    // S2C 0x0E ObjectEvent 0x6fad5ce0: event 0x15 is the operate fx (0x6fad4b90; no mode change, no light).
    // Any other eventCode hits 1.13c D2Client.dll 0x6FAD5CED fatal assert (preserved per Client P0 contract).
    if (ev.eventCode === 0x15) {
      applyShrineOperateFx.call(this, unit, ev.eventFlag ?? 0)
      return
    }
    throw new RangeError(`ObjectEvent 0x6fad5ce0: event ${ev.eventCode} is not 3 or 0x15`)
  }
  // S2C 0x0E non-object units (D2Client.dll 0x6fb5f560 -> 0x6fada750):
  // passes eventCode (pkt[6]) and msg = { eventFlag (u8@7), dwParam (u32@8) } to the unit-type handler
  // instead of treating dwParam (ev.mode) as a raw PlrMode/MonMode (which threw RangeError when > 19 / > 15).
  if ((ev.source === 0x0e || ev.eventCode !== undefined) && unit.unitType !== 'object') {
    const eventCode = ev.eventCode ?? 0
    const msg0 = (ev.eventFlag ?? 0) >>> 0
    const msg1 = (ev.mode ?? 0) >>> 0
    if (unit.unitType === 'item') {
      // D2Client.dll 0x6fada786 -> 0x6fb31d30: only eventCode === 2 runs; sets mode = msg[1] (#11090)
      // and sets/clears UNITFLAG_SELECTABLE (0x02) on unit.flags from msg[0] !== 0.
      if (eventCode === 2) {
        unit.mode = msg1
        unit.flags = msg0 !== 0 ? (unit.flags | 0x02) >>> 0 : (unit.flags & ~0x02) >>> 0
      }
      return
    }
    if (unit.unitType === 'monster') {
      // D2Client.dll 0x6fada763 -> 0x6fafdc70(unit, cmd = eventCode, s = [msg0, msg1, 0, 0, 0, 0, 0]).
      if (eventCode < 0 || eventCode > 0x1d) return
      this._monsters.set(unit.id, unit)
      const wasDead0e = unit.dead
      const npcUnit =
        this.npcMotion.getUnit(uId) ??
        this.npcMotion.spawnMonster({
          unitId: unit.id,
          classId: unit.classId,
          x: unit.x,
          y: unit.y,
          mode: unit.mode,
          direction: unit.direction,
          lifePct: unit.lifePct,
          isDead: unit.dead,
          ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
        })
      const args0e: [number, number, number, number, number, number, number] = [msg0, msg1, 0, 0, 0, 0, 0]
      const life0e = resolveMonsterNpcLifeFromArgs113c(undefined, eventCode, args0e)
      if (eventCode === 0x13) {
        applyMonsterNoFhrHit0x6FAFE14D(this, unit, npcUnit, msg0 & 0xff, msg1 & 0xff)
        this.emitMonsterModeSound(unit, 13)
        if (!unit.dead) this.triggerMonsterGetHitFx(unit)
        syncMonsterLifeStat6AndRoster113c(this, unit, life0e, false)
      } else {
        this.clearUnitCastState(unit)
        this.npcMotion.executeCmd0x6FAFDC70(npcUnit, eventCode, args0e)
        this.syncClientUnitFromNpcMotion(npcUnit)
        const isDead0e = unit.dead || eventCode === 0x08 || eventCode === 0x09
        if (!wasDead0e && isDead0e) {
          unit.diedAtMs = this._timeMs
          this.triggerMonsterDeathFx(unit)
        } else if (!unit.dead && eventCode === 0x06) {
          this.triggerMonsterGetHitFx(unit)
        }
        syncMonsterLifeStat6AndRoster113c(this, unit, life0e, isDead0e)
      }
      return
    }
    if (unit.unitType === 'player') {
      // D2Client.dll 0x6fada75e -> 0x6fac9830(eventCode, unit, msg = [msg0, msg1], 1).
      if (eventCode === 0x13) {
        this.applyUnitModeImmediate(
          unit,
          {
            type: 'UnitMode',
            source: 0x0d,
            unitType: 0,
            id: unit.id,
            rawCmd: 0x13,
            at: { x: msg0, y: msg1 },
          },
          nowMs,
        )
        return
      }
      const mappedMode = map0x0DCodeToPlrMode(eventCode, isTownLevel(this.areaId))
      if (mappedMode !== undefined) {
        this.applyUnitModeImmediate(
          unit,
          {
            type: 'UnitMode',
            source: 0x0d,
            unitType: 0,
            id: unit.id,
            rawCmd: eventCode,
            mode: mappedMode,
            at: { x: msg0, y: msg1 },
          },
          nowMs,
        )
      }
      return
    }
    // UNIT_MISSILE (3) & UNIT_TILE (5): 0x6fada750 jumps directly to 0x6fada79c (no-op).
    return
  }
  if (unit.unitType === 'monster') {
    this._monsters.set(unit.id, unit)
  }
  if (
    unit.unitType === 'object' &&
    ev.mode !== undefined &&
    this._pendingQuestObjectInteract !== null &&
    this._pendingQuestObjectInteract.objectId === uId &&
    ev.mode !== this._pendingQuestObjectInteract.mode
  ) {
    this._pendingQuestObjectInteract = null
  }
  const wasDead = unit.dead
  if (ev.mode !== undefined) {
    if (unit.unitType === 'player' && (!Number.isInteger(ev.mode) || ev.mode < 0 || ev.mode > 19)) {
      return
    }
    if (
      unit.unitType === 'monster' &&
      ev.npc === undefined &&
      (!Number.isInteger(ev.mode) || ev.mode < 0 || ev.mode > 15)
    ) {
      return
    }
    if (unit.unitType === 'object') {
      const objRecMode =
        Number.isInteger(unit.classId) && unit.classId >= 0 && unit.classId < OBJECTS_TXT_113C.length
          ? OBJECTS_TXT_113C[unit.classId]
          : undefined
      const maxObjModes = objRecMode?.lit.length ?? 8
      if (!Number.isInteger(ev.mode) || ev.mode < 0 || ev.mode >= maxObjModes) {
        return
      }
    }
  }

  if (unit.unitType === 'monster') {
    if (unit.x === 0 && unit.y === 0) {
      if (ev.at && (ev.at.x !== 0 || ev.at.y !== 0)) {
        unit.x = ev.at.x
        unit.y = ev.at.y
      } else if (ev.npc?.driftCheckAt && (ev.npc.driftCheckAt.x !== 0 || ev.npc.driftCheckAt.y !== 0)) {
        unit.x = ev.npc.driftCheckAt.x
        unit.y = ev.npc.driftCheckAt.y
      } else if (
        (this.isOwnMercUnitId(uId) || this.isOwnPetUnitId(uId)) &&
        (this._self.x !== 0 || this._self.y !== 0)
      ) {
        unit.x = this._self.x
        unit.y = this._self.y
      }
      if (unit.x !== 0 || unit.y !== 0) {
        unit.targetX = unit.x
        unit.targetY = unit.y
      }
    }
    let npcUnit = this.npcMotion.getUnit(uId)
    if (!npcUnit) {
      npcUnit = this.npcMotion.spawnMonster({
        unitId: unit.id,
        classId: unit.classId,
        x: unit.x,
        y: unit.y,
        mode: unit.mode,
        direction: unit.direction,
        lifePct: unit.lifePct,
        isDead: unit.dead,
        ...(unit.velocityPercent !== undefined ? { stat67: unit.velocityPercent } : {}),
      })
    } else if (
      npcUnit.pDynamicPath &&
      PATH_GetXPosition(npcUnit.pDynamicPath) === 0 &&
      PATH_GetYPosition(npcUnit.pDynamicPath) === 0 &&
      (unit.x !== 0 || unit.y !== 0)
    ) {
      this.npcMotion.reassignMonster(uId, unit.x, unit.y)
    }
    const is0x0C = ev.source === 0x0c
    const is0x0D = ev.source === 0x0d
    const resolved0x0CCmd = is0x0C ? (ev.rawCmd ?? 0x13) : undefined
    const isDeathOrCorpseCmd =
      ev.mode === 0 ||
      ev.mode === 12 ||
      ev.npc?.cmd === 0x08 ||
      ev.npc?.cmd === 0x09 ||
      resolved0x0CCmd === 0x08 ||
      resolved0x0CCmd === 0x09 ||
      (is0x0D && (ev.rawCmd === 0x08 || ev.rawCmd === 0x09))
    const isSettledCorpseOrRevived = unit.mode === 12 || unit.states.has(96)
    const rawCmd = ev.npc?.cmd ?? ev.rawCmd
    const isResurrectMode =
      ev.mode === 14 ||
      ((ev.mode === 1 || ev.mode === 8) &&
        (rawCmd === undefined ||
          rawCmd === 0x07 ||
          rawCmd === 0x0c ||
          rawCmd === 0x0d ||
          rawCmd === 0x15 ||
          rawCmd === 0x16))
    const isExplicitResurrect =
      !isDeathOrCorpseCmd &&
      isSettledCorpseOrRevived &&
      isResurrectMode &&
      (ev.lifePct === undefined || ev.lifePct > 0)
    if (wasDead && !isDeathOrCorpseCmd && !isExplicitResurrect) {
      return
    }
    const now = this.resolveEventNowMs(nowMs)
    // S2C 0x0C NPCGetHit (D2Client 0x6FB5F5F0 -> 0x6FADA750 cmd 0x13 @ 0x6FAFE14D) only refreshes the life byte,
    // pMonsterData+0x17 bit 0, and hit class: it never changes the anim mode, restarts the frame, or ends the running skill.
    const is0x0CCmd13 =
      (is0x0C && resolved0x0CCmd === 0x13) ||
      (!is0x0C && !is0x0D && ev.npc === undefined && ev.mode === undefined && ev.hitClass !== undefined)
    const isNpcCmd13 = ev.npc?.cmd === 0x13
    const isNpcNoOpCmd =
      ev.npc !== undefined && (ev.npc.cmd === 0x02 || ev.npc.cmd === 0x03 || ev.npc.cmd > 0x1d)
    const isDamageOnlyHit = is0x0CCmd13 || isNpcCmd13 || (is0x0D && ev.rawCmd === 0x13)
    const preserveActiveCast =
      isDamageOnlyHit ||
      (ev.mode === 1 &&
        ev.npc === undefined &&
        unit.castState !== undefined &&
        now < unit.castState.untilMs &&
        now - unit.castState.startedAtMs <= 150)
    if (!preserveActiveCast) {
      this.clearUnitCastState(unit)
    }
    if (ev.hitClass !== undefined) {
      unit.hitClass = ev.hitClass
    }
    if (wasDead && isExplicitResurrect) {
      const reviveLife = ev.lifePct !== undefined && ev.lifePct > 0 ? ev.lifePct : 128
      unit.reviveMonster(reviveLife, ev.mode!)
      this.npcMotion.reviveMonster(uId, reviveLife, ev.mode!)
      unit.diedAtMs = undefined
      this._deadSoundUnitIds.delete(unit.id)
      clearRevivedCorpseMarks113c(unit)
      applyClientMonsterInitOverlays113c(unit, () => this._nextOverlayId++)
    } else if (isDeathOrCorpseCmd) {
      unit.lifePct = 0
      npcUnit.lifeByte = 0
    } else if (ev.npc !== undefined) {
      if (
        (ev.npc.cmd === 0x06 || ev.npc.cmd === 0x07) &&
        ev.lifePct !== undefined &&
        ev.lifePct > 0
      ) {
        unit.lifePct = ev.lifePct
        npcUnit.lifeByte = ev.lifePct
      }
    } else if (!is0x0C && !is0x0D && ev.lifePct !== undefined && ev.lifePct > 0) {
      unit.lifePct = ev.lifePct
      npcUnit.lifeByte = ev.lifePct
    }
    if (ev.npc !== undefined) {
      this.npcMotion.applyCommandForUnit(uId, ev.npc)
      if (isNpcCmd13) {
        this.emitMonsterModeSound(unit, 13)
      }
    } else if (is0x0CCmd13) {
      // D2Client.dll 0x6fb5f5f0 -> 0x6fafe14d: pass full unmasked rawLife so bit 7 updates pMonsterData+0x17 bit 0.
      const rawLife = ev.rawLife ?? ev.lifePct ?? 0
      applyMonsterNoFhrHit0x6FAFE14D(this, unit, npcUnit, ev.hitClass ?? 0, rawLife)
      this.emitMonsterModeSound(unit, 13)
    } else if (is0x0C && resolved0x0CCmd !== undefined) {
      // Non-0x13 S2C 0x0C command: dispatch raw pkt[6] with msg = {u8@7, u8@8, 0..0} via 0x6fafdc70.
      this.npcMotion.executeCmd0x6FAFDC70(npcUnit, resolved0x0CCmd, [
        ev.hitClass ?? 0,
        ev.rawLife ?? ev.lifePct ?? 0,
        0,
        0,
        0,
        0,
        0,
      ])
      this.syncClientUnitFromNpcMotion(npcUnit)
    } else if (is0x0D && ev.rawCmd !== undefined) {
      // S2C 0x0D on a monster (0x6fb5f590 -> 0x6fada768 -> 0x6fafdc70): msg = {u16@7, u16@9, u8@11, 0..0}.
      if (ev.rawCmd === 0x13) {
        applyMonsterNoFhrHit0x6FAFE14D(this, unit, npcUnit, (ev.at?.x ?? 0) & 0xff, (ev.at?.y ?? 0) & 0xff)
      } else {
        this.npcMotion.executeCmd0x6FAFDC70(npcUnit, ev.rawCmd, [
          ev.at?.x ?? 0,
          ev.at?.y ?? 0,
          ev.hitClass ?? 0,
          0,
          0,
          0,
          0,
        ])
        this.syncClientUnitFromNpcMotion(npcUnit)
      }
    } else if (ev.mode === 0) {
      this.npcMotion.executeCmd0x6FAFDC70(npcUnit, 0x08, [
        0,
        0,
        0,
        2,
        0,
        4,
        ev.hitClass ?? 0,
      ])
      this.syncClientUnitFromNpcMotion(npcUnit)
    } else if (ev.mode === 12) {
      this.npcMotion.executeCmd0x6FAFDC70(npcUnit, 0x09, [
        0,
        0,
        0,
        2,
        0,
        4,
        ev.hitClass ?? 0,
      ])
      this.syncClientUnitFromNpcMotion(npcUnit)
    } else if (ev.mode === 3) {
      this.npcMotion.applyGetHitForUnit(uId, 3, ev.lifePct ?? unit.lifePct, ev.hitClass)
    } else if (ev.mode !== undefined && !preserveActiveCast) {
      if (ev.at && (ev.at.x !== 0 || ev.at.y !== 0)) {
        this.npcMotion.runDriftCheck0x6FADA1B0(npcUnit, ev.at.x, ev.at.y)
      }
      const forceRestart = isMonsterOneShotMode(ev.mode) || ev.mode === 14
      const restarted = this.npcMotion.changeAnimMode0x6FADA6C0(npcUnit, ev.mode, forceRestart)
      npcUnit.lastAnimRestarted = false
      this.syncClientUnitFromNpcMotion(npcUnit, undefined, restarted)
    }
    if (!preserveActiveCast && !isNpcNoOpCmd && !unit.dead && !unit.castState) {
      const mMode = unit.mode
      if (
        mMode === 4 ||
        mMode === 5 ||
        mMode === 7 ||
        mMode === 8 ||
        mMode === 9 ||
        mMode === 10 ||
        mMode === 11 ||
        mMode === 14
      ) {
        let tx: number | undefined
        let ty: number | undefined
        const evAny = ev as Record<string, any>
        const isTargetedNpcOpcode =
          (ev.npc?.opcode === 0x6a || ev.npc?.opcode === 0x6c) && Array.isArray(ev.npc.s)
        const npcTargetTypeValid =
          isTargetedNpcOpcode &&
          Number.isInteger(ev.npc!.s[0]) &&
          ev.npc!.s[0] >= 0 &&
          ev.npc!.s[0] <= 5
        const npcHasTargetUnit =
          npcTargetTypeValid &&
          typeof ev.npc!.s[1] === 'number' &&
          ev.npc!.s[1] > 0
        if (isTargetedNpcOpcode && !npcHasTargetUnit) {
          unit.targetUnit = undefined
        }
        const rawTargetRef =
          evAny.target ??
          evAny.targetUnit ??
          (ev.npc as any)?.targetUnit ??
          (npcHasTargetUnit
            ? { unitType: ev.npc!.s[0] as UnitTypeId, id: ev.npc!.s[1] }
            : undefined)
        if (rawTargetRef && typeof rawTargetRef === 'object' && rawTargetRef.id !== undefined) {
          const tType = rawTargetRef.unitType ?? 0
          const isValidTargetType =
            typeof tType === 'string' ||
            (Number.isInteger(tType) && tType >= 0 && tType <= 5)
          if (isValidTargetType) {
            unit.targetUnit = { unitType: unitTypeFromId(tType), id: Number(rawTargetRef.id) }
            const tUnit = this.getUnit(tType, rawTargetRef.id)
            if (tUnit && (tUnit.x !== 0 || tUnit.y !== 0)) {
              tx = tUnit.x
              ty = tUnit.y
            } else if (
              (tType === 0 || tType === 'player') &&
              (rawTargetRef.id === this.selfId || this.selfId === 0) &&
              (this._self.x !== 0 || this._self.y !== 0)
            ) {
              tx = this._self.x
              ty = this._self.y
            }
          } else {
            unit.targetUnit = undefined
          }
        }
        if (tx === undefined || ty === undefined) {
          if (typeof evAny.targetX === 'number' && typeof evAny.targetY === 'number') {
            tx = evAny.targetX
            ty = evAny.targetY
          } else if (
            typeof (ev.npc as any)?.targetX === 'number' &&
            typeof (ev.npc as any)?.targetY === 'number'
          ) {
            tx = (ev.npc as any).targetX
            ty = (ev.npc as any).targetY
          } else if (
            (ev.npc?.opcode === 0x69 || ev.npc?.opcode === 0x6b) &&
            Array.isArray(ev.npc.s) &&
            typeof ev.npc.s[0] === 'number' &&
            typeof ev.npc.s[1] === 'number' &&
            (ev.npc.s[0] !== 0 || ev.npc.s[1] !== 0)
          ) {
            tx = ev.npc.s[0]
            ty = ev.npc.s[1]
          }
        }
        this.spawnMonsterModeMissile(unit, mMode, tx, ty)
      } else if ((unit as any)._lastModeMissileMode !== undefined) {
        ;(unit as any)._lastModeMissileMode = undefined
      }
    }
    if (unit.mode === 0 || unit.mode === 3 || unit.mode === 13) {
      // D2Client.dll 0x6FADA6C0 -> 0x6FADA590: monster DT(0)/GH(3)/KB(13) elemental hit-class overlays.
      const monHitClass = ev.hitClass ?? unit.hitClass ?? 0
      if (monHitClass !== 0) {
        applyElementalHitClassOverlay0x6FADA590(this, unit, monHitClass)
      }
    }
    if (wasDead && !unit.dead) {
      unit.diedAtMs = undefined
      clearRevivedCorpseMarks113c(unit)
    }
    if (unit.dead) {
      if (!wasDead) {
        unit.diedAtMs = this._timeMs
      }
      unit.lifePct = 0
      unit.moveMode = 'stop'
      unit.targetX = unit.x
      unit.targetY = unit.y
      unit.targetUnit = undefined
      unit.setDirection(unit.direction)
      this.clearUnitCastState(unit)
      unit.modeDurationMs = undefined
      unit.modeUntilMs = undefined
      unit.animStepSpeed256 = undefined
      unit.animEffRate = undefined
    }
    // D2Client.dll 0x6fafe180..0x6fafe195: S2C 0x0C with low-7-bit life == 0 (rawLife 0x00 or 0x80)
    // skips SetUnitStat(6) and NEVER triggers death FX or marks merc/pet dead.
    const allowZeroLifeDeath = !is0x0C && !isDamageOnlyHit && !is0x0D
    const isZeroLifeKill = allowZeroLifeDeath && ev.lifePct !== undefined && ev.lifePct <= 0
    if (!wasDead && (unit.dead || ev.mode === 0 || ev.mode === 12 || isZeroLifeKill)) {
      this.triggerMonsterDeathFx(unit)
    } else if (
      !unit.dead &&
      (ev.mode === 3 || ev.npc?.cmd === 0x06 || isDamageOnlyHit)
    ) {
      this.triggerMonsterGetHitFx(unit)
    }
    const effectiveNpcLife =
      ev.npc !== undefined
        ? (resolveMonsterNpcLifeFromArgs113c(ev.npc.opcode, ev.npc.cmd, ev.npc.s) ??
            (ev.npc.cmd === 0x06 || ev.npc.cmd === 0x07 ? ev.lifePct : undefined))
        : ev.lifePct
    const hasEffectiveLife =
      effectiveNpcLife !== undefined && (allowZeroLifeDeath ? true : effectiveNpcLife > 0)
    const syncedLife = hasEffectiveLife ? (is0x0CCmd13 ? unit.lifePct : effectiveNpcLife) : undefined
    const isMonDeadMode = unit.dead || ev.mode === 0 || ev.mode === 12 || isZeroLifeKill
    syncMonsterLifeStat6AndRoster113c(
      this,
      unit,
      is0x0D ? undefined : syncedLife,
      isMonDeadMode,
      {
        skipMercStat6: is0x0CCmd13,
        skipStat6: is0x0CCmd13 || (ev.npc === undefined && !isMonDeadMode),
      },
    )
    return
  }

  const isPlayerNoFhrHit =
    unit.unitType === 'player' && ev.rawCmd === 0x13 && ev.mode === undefined
  let effectiveNonMonMode =
    ev.mode !== undefined
      ? ev.mode
      : unit.unitType === 'player' && ev.source === 0x0c && ev.rawCmd !== undefined
        ? map0x0DCodeToPlrMode(ev.rawCmd, isTownLevel(this.areaId))
        : undefined
  // D2Client.dll 0x6FAC9871..0x6FAC9896: while player is in PLRMODE_KNOCKBACK (19), non-forced commands
  // are ignored (returning 1); forced exits snap to subtile center and reset path type.
  if (unit.unitType === 'player' && unit.mode === 19) {
    const isForcedKbExit =
      ev.source !== 0x0d ||
      ev.rawCmd === 0x08 ||
      ev.rawCmd === 0x09 ||
      ev.rawCmd === 0x14 ||
      ev.rawCmd === 0x13
    if (!isForcedKbExit) {
      return
    }
    if (!isPlayerNoFhrHit && ev.rawCmd !== 0x14) {
      unit.x = Math.trunc(unit.x)
      unit.y = Math.trunc(unit.y)
      unit.targetX = unit.x
      unit.targetY = unit.y
      unit.pathType = PATHTYPE_TOWARD
    }
  }
  // D2Client.dll 0x6FAC9B39..0x6FAC9B5A: cmd 0x12 (PLRMODE_BLOCK = 9) requires an equipped shield or
  // dual Assassin claws (weaponClassCode == 13, HT2); suppress mode 9 & block sound otherwise.
  let blockSuppressed = false
  if (
    unit.unitType === 'player' &&
    (ev.rawCmd === 0x12 || effectiveNonMonMode === 9) &&
    !playerCanBlock0x6FAC9B39(this, unit)
  ) {
    blockSuppressed = true
    effectiveNonMonMode = undefined
  }
  // D2Client.dll 0x6fac9b8d (cmd 0x08 DT): runs drift check (flag=0) BEFORE SetAnimMode(0) so dead gate doesn't skip it.
  if (ev.source === 0x0d && unit.unitType === 'player' && ev.rawCmd === 0x08 && ev.at) {
    applyUnitDriftCheck0x6FADA1B0(this, unit, ev.at.x, ev.at.y, 0)
  }
  if (isPlayerNoFhrHit) {
    // D2Client.dll 0x6fac984f & 0x6fac9a0d..0x6fac9ad1: skips mode/cast cancel and never calls SetAnimMode.
    applyPlayerNoFhrHit0x6FAC9A0D(this, unit, ev.hitClass ?? 0)
  }

  let doorSetModeRes: ReturnType<typeof applyDoorSetMode0x6FAD5040> | undefined
  if (effectiveNonMonMode !== undefined) {
    const prevObjectMode = unit.mode
    let resolvedMode = effectiveNonMonMode
    if (unit.unitType === 'player' && (resolvedMode === 1 || resolvedMode === 2)) {
      const posAreaId =
        ev.at && (ev.at.x !== 0 || ev.at.y !== 0)
          ? this.resolveAreaFromRevealedRooms(ev.at.x, ev.at.y) || this.areaId
          : this.areaId
      if (isTownLevel(posAreaId)) {
        resolvedMode = resolvedMode === 2 ? 6 : 5
      }
    }
    const now = this.resolveEventNowMs(nowMs)
    const preserveActiveCast =
      (resolvedMode === 1 || resolvedMode === 5) &&
      unit.castState !== undefined &&
      now < unit.castState.untilMs &&
      now - unit.castState.startedAtMs <= 150
    if (!preserveActiveCast) {
      if (unit.unitType === 'object' && unit.objectSoundMode === undefined) {
        unit.objectSoundMode = prevObjectMode
      }
      this.clearUnitCastState(unit)
      // D2Client.dll 0x6FADA6C0: clear UNITFLAG_SKSRVDOFUNC (0x40) on player anim mode change.
      if (unit.unitType === 'player') {
        clearUnitSkSrvDoFuncFlag0x40_113c(this, unit)
      }
      unit.mode = resolvedMode
      // D2Client.dll 0x6FADA6C0 -> 0x6FADA590: elemental hit-class overlays on player DT(0)/GH(4)/KB(19).
      if (unit.unitType === 'player' && (resolvedMode === 0 || resolvedMode === 4 || resolvedMode === 19)) {
        const plrHitClass = ev.hitClass ?? unit.hitClass ?? 0
        if (plrHitClass !== 0) {
          applyElementalHitClassOverlay0x6FADA590(this, unit, plrHitClass)
        }
      }
    }
    if (
      wasDead &&
      unit.unitType === 'player' &&
      resolvedMode !== 0 &&
      resolvedMode !== 17 &&
      (ev.lifePct === undefined || ev.lifePct > 0)
    ) {
      unit.lifePct = ev.lifePct !== undefined && ev.lifePct > 0 ? ev.lifePct : 128
    }
    const isMovingMode =
      resolvedMode === 2 ||
      resolvedMode === 3 ||
      resolvedMode === 6 ||
      resolvedMode === 19
    if (!isMovingMode) {
      unit.moveMode = 'stop'
      unit.moving = false
      unit.targetUnit = undefined
      unit.targetX = unit.x
      unit.targetY = unit.y
    }
    if (!preserveActiveCast) {
      unit.modeStartedAtMs = now
      if (unit.unitType === 'object') {
        unit.animStartedAtMs = now
      }
      unit.modeElapsedMs = 0
      if (
        unit.unitType === 'player' &&
        (resolvedMode === 4 || (resolvedMode >= 7 && resolvedMode <= 16) || resolvedMode === 18 || resolvedMode === 19)
      ) {
        // Mode 19 (knockback) resolves the GH clip with the GetBaseAnimSpeed step (0x6FD832C9).
        const speedInfo = this.resolvePlayerAnimSpeed(resolvedMode, unit.id)
        unit.modeDurationMs = speedInfo.durationMs
        unit.modeUntilMs = now + speedInfo.durationMs
        unit.animStepSpeed256 = speedInfo.stepSpeed256
        unit.animEffRate = speedInfo.effRate
      } else if (unit.unitType === 'player' && (resolvedMode === 2 || resolvedMode === 3 || resolvedMode === 6)) {
        const speedInfo = this.resolvePlayerAnimSpeed(resolvedMode, unit.id)
        unit.modeDurationMs = undefined
        unit.modeUntilMs = undefined
        unit.animStepSpeed256 = speedInfo.stepSpeed256
        unit.animEffRate = speedInfo.effRate
        if (unit.id === this.selfId || this.selfId === 0) {
          this._selfLocomotionAnimSpeed256 = speedInfo.stepSpeed256
        }
      } else if (
        unit.unitType === 'object' &&
        resolvedMode === 1 &&
        Number.isInteger(unit.classId) &&
        unit.classId >= 0 &&
        unit.classId < OBJECTS_TXT_113C.length &&
        getObjectsTxtRecord113c(unit.classId).isDoor !== 0
      ) {
        // Doors: seed UI mode-duration timer alongside DoorAnim 0x6fad5400 tick progression.
        const objMeta = unit.objectMeta
        const opFrames = objMeta?.frameCnt?.[1] || 15
        const opDelta = objMeta?.frameDelta?.[1] || 200
        const durationMs = Math.ceil(((opFrames * 256) / opDelta) * 40)
        unit.modeDurationMs = durationMs
        unit.modeUntilMs = now + durationMs
        unit.animStepSpeed256 = opDelta
        unit.animEffRate = undefined
      } else {
        unit.modeDurationMs = undefined
        unit.modeUntilMs = undefined
        unit.animStepSpeed256 = undefined
        unit.animEffRate = undefined
      }
    }
    if (
      unit.unitType === 'object' &&
      ev.eventCode === 3 &&
      Number.isInteger(unit.classId) &&
      unit.classId >= 0 &&
      unit.classId < OBJECTS_TXT_113C.length
    ) {
      // ObjectSetMode 0x6fad59f0 on a non-door, or DoorSetMode 0x6fad5040 on a door:
      const objectRecord = getObjectsTxtRecord113c(unit.classId)
      if (
        objectRecord.isDoor !== 0 &&
        Number.isInteger(resolvedMode) &&
        resolvedMode >= 0 &&
        resolvedMode < objectRecord.lit.length
      ) {
        // Restore prevObjectMode before DoorSetMode 0x6fad5040 so 0->2=>1 and 2->0=>3 transitions fire cleanly.
        unit.mode = prevObjectMode
        doorSetModeRes = applyDoorSetMode0x6FAD5040(unit, objectRecord, resolvedMode, ev.eventFlag ?? 0, now)
      } else if (
        objectRecord.isDoor === 0 &&
        Number.isInteger(resolvedMode) &&
        resolvedMode >= 0 &&
        resolvedMode < objectRecord.lit.length
      ) {
        // D2Client.dll 0x6fad59f0: on mode change, #11090 (0x6fad5a1b) rolls #10595 once, then the tail
        // at 0x6fad5b05 rolls #10595 again; same-mode 0x0E rolls only in the tail (verified by object-light-113c.test.ts).
        if (prevObjectMode !== resolvedMode) {
          resetObjectAnim(unit, objectRecord)
        }
        // D2Client.dll 0x6fad59f0: update unit flags (0x02/0x20/0x100000), light, anim, shrine & sparkly-chest multigleam (0x47).
        const nextObjFlags0e = applyObjectUnitFlags0x6FAD5490(
          unit.classId,
          resolvedMode,
          unit.objectUnitFlags ?? (unit.flags & ~0xff),
          false,
        )
        unit.objectUnitFlags = nextObjFlags0e
        if (unit.interactType === undefined) {
          unit.flags = nextObjFlags0e
        }
        setObjectLight(unit, objectRecord, objectLitForMode(objectRecord, resolvedMode))
        resetObjectAnim(unit, objectRecord)
        // D2Client.dll 0x6fad5a24 (0x6fb1a220) / 0x6fad5950: clear shrine idle overlays on mode !== 0,
        // or re-attach them when returning to unactivated mode 0.
        syncShrineInit0x6FAD46F0(this, unit)
        const isSparkly0e =
          unit.classId === 354 ||
          unit.classId === 355 ||
          unit.classId === 356 ||
          unit.classId === 397 ||
          unit.classId === 405 ||
          unit.classId === 406 ||
          unit.classId === 407 ||
          unit.classId === 455
        if (isSparkly0e) {
          if (resolvedMode === 0) {
            if (!unit.overlays.some((o) => o.token === 'multigleam')) {
              this.attachUnitOverlay(unit, 'multigleam', true)
            }
          } else {
            removeUnitOverlay113c(unit, 'multigleam')
          }
        }
      }
    }
  }
  if (ev.source === 0x0d && unit.unitType === 'player') {
    const hasNonZeroAt = ev.at !== undefined && (ev.at.x !== 0 || ev.at.y !== 0)
    // D2Client.dll 0x6fac9830: only explicit coordinate cmds invoke 0x6fada1b0; non-coordinate cmds
    // (0x02/0x15/0x16/invalid) never touch unit position, and locomotion cmds fall back to NU/TN on (0,0)/miss.
    switch (ev.rawCmd) {
      case 0x06: // GH -> 0x6fac99fb (flag=1, threshold=10)
      case 0x12: // BL -> 0x6fac9b7b (flag=1, threshold=10)
      case 0x13: // non-FHR hit -> 0x6fac9ac2 (flag=1, threshold=10)
        if (hasNonZeroAt) {
          applyUnitDriftCheck0x6FADA1B0(this, unit, ev.at!.x, ev.at!.y, 1)
        }
        break
      case 0x19: // S1 -> 0x6fac9ce6 (flag=0)
        if (hasNonZeroAt) {
          applyUnitDriftCheck0x6FADA1B0(this, unit, ev.at!.x, ev.at!.y, 0)
        }
        break
      case 0x08: // DT: already ran flag=0 drift check before SetAnimMode(0)
      case 0x09: // DD (0x6fac9c1b): never touches position
        break
      case 0x14: // KB (0x6fac9ae2..0x6fac9b0d): snap to subtile center, pathType=11, distance 5
        if (hasNonZeroAt) {
          unit.x = Math.trunc(unit.x)
          unit.y = Math.trunc(unit.y)
          unit.pathType = PATHTYPE_KNOCKBACK_CLIENT
          const kbDx = ev.at!.x - unit.x
          const kbDy = ev.at!.y - unit.y
          const kbLen = Math.hypot(kbDx, kbDy)
          if (kbLen > 1e-4) {
            const kbScale = Math.min(5, kbLen) / kbLen
            unit.targetX = unit.x + kbDx * kbScale
            unit.targetY = unit.y + kbDy * kbScale
            unit.moveMode = 'knockback'
            unit.moving = true
          } else {
            unit.targetX = unit.x
            unit.targetY = unit.y
            unit.moveMode = 'knockback'
            unit.moving = false
          }
        }
        break
      case 0x00: {
        // WL/TW to target unit (0x6fac9963 -> 0x6fada070(type=msg[0], id=msg[1]); missing -> fallback 0x6fac98fa NU/TN)
        const inTown = isTownLevel(this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId)
        const targetUnit =
          ev.at && ev.at.x <= 5 && ev.at.y !== 0 ? this.getUnit(unitTypeFromId(ev.at.x), ev.at.y) : undefined
        if (targetUnit && Math.hypot(targetUnit.x - unit.x, targetUnit.y - unit.y) > 1e-4) {
          unit.targetX = targetUnit.x
          unit.targetY = targetUnit.y
          unit.moveMode = 'walk'
          unit.moving = true
          unit.mode = inTown ? 6 : 2
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x01: {
        // WL/TW to location (0x6fac9939 -> 0x6fada040; zero coord or zero distance -> fallback 0x6fac98fa NU/TN)
        const inTown = isTownLevel(
          (hasNonZeroAt ? this.resolveAreaFromRevealedRooms(ev.at!.x, ev.at!.y) : 0) || this.areaId,
        )
        if (ev.at && ev.at.x !== 0 && ev.at.y !== 0 && Math.hypot(ev.at.x - unit.x, ev.at.y - unit.y) > 1e-4) {
          unit.targetX = ev.at.x
          unit.targetY = ev.at.y
          unit.moveMode = 'walk'
          unit.moving = true
          unit.mode = inTown ? 6 : 2
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x17: {
        // RN to loc (0x6fac9973 -> 0x6fada040; zero coord or zero distance -> fallback 0x6fac98fa NU/TN)
        const inTown = isTownLevel(
          (hasNonZeroAt ? this.resolveAreaFromRevealedRooms(ev.at!.x, ev.at!.y) : 0) || this.areaId,
        )
        if (ev.at && ev.at.x !== 0 && ev.at.y !== 0 && Math.hypot(ev.at.x - unit.x, ev.at.y - unit.y) > 1e-4) {
          unit.targetX = ev.at.x
          unit.targetY = ev.at.y
          unit.moveMode = 'run'
          unit.moving = true
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x18: {
        // RN to target unit (0x6fac99a2 -> 0x6fada070; fallback to NU/TN if absent)
        const inTown = isTownLevel(this.resolveAreaFromRevealedRooms(unit.x, unit.y) || this.areaId)
        const targetUnit =
          ev.at && ev.at.x <= 5 && ev.at.y !== 0 ? this.getUnit(unitTypeFromId(ev.at.x), ev.at.y) : undefined
        if (targetUnit && Math.hypot(targetUnit.x - unit.x, targetUnit.y - unit.y) > 1e-4) {
          unit.targetX = targetUnit.x
          unit.targetY = targetUnit.y
          unit.moveMode = 'run'
          unit.moving = true
        } else {
          unit.moving = false
          unit.moveMode = 'stop'
          unit.mode = inTown ? 5 : 1
        }
        break
      }
      case 0x07: // NU/TN -> 0x6fada460 (threshold 1)
        if (hasNonZeroAt) {
          unit.lastServerX = ev.at!.x & 0xffff
          unit.lastServerY = ev.at!.y & 0xffff
          const farFromStop =
            (unit.x === 0 && unit.y === 0) ||
            Math.abs(ev.at!.x - Math.trunc(unit.x)) > 1 ||
            Math.abs(ev.at!.y - Math.trunc(unit.y)) > 1
          if (farFromStop) {
            const isRemote = this.selfId !== 0 && unit.id !== this.selfId
            if (isRemote) {
              if (wasDead || (unit.x === 0 && unit.y === 0)) {
                // 0x6FADA460 bWasDead != 0 (revive): flag-2 zero-threshold snap.
                unit.x = ev.at!.x
                unit.y = ev.at!.y
                unit.targetX = ev.at!.x
                unit.targetY = ev.at!.y
              } else {
                // 0x6FADA460 living remote player > 1 sub-tile: RUN (0x17) catch-up.
                unit.targetX = ev.at!.x
                unit.targetY = ev.at!.y
                unit.moveMode = 'run'
                unit.moving = true
                unit.mode = 3
              }
            } else if (!wasDead && (unit.x !== 0 || unit.y !== 0)) {
              // 0x6FADA460 local player > 1 sub-tile: WALK (0x01) catch-up.
              unit.targetX = ev.at!.x
              unit.targetY = ev.at!.y
              unit.moveMode = 'walk'
              unit.moving = true
            }
          }
        }
        break
      case 0x02: // Interact target (unitType=at.x, unitId=at.y) — never snaps unit coords
      case 0x16: // Skill target unit (targetType=at.x, targetId=at.y)
        if (ev.at && ev.at.x <= 5 && ev.at.y !== 0) {
          unit.targetUnit = { unitType: unitTypeFromId(ev.at.x), id: ev.at.y }
        }
        break
      case 0x15: // Skill target XY
        if (hasNonZeroAt) {
          unit.targetX = ev.at!.x
          unit.targetY = ev.at!.y
        }
        break
      default:
        break
    }
  } else if (ev.at && (ev.at.x !== 0 || ev.at.y !== 0) && ev.source !== 0x0d) {
    unit.x = ev.at.x
    unit.y = ev.at.y
    if (!unit.moving) {
      unit.targetX = ev.at.x
      unit.targetY = ev.at.y
    }
  }
  if (ev.hitClass !== undefined) {
    unit.hitClass = ev.hitClass
  }
  if (ev.lifePct !== undefined) {
    if (unit.unitType === 'player') {
      // D2Client.dll 0x6fb5f5c4..0x6fb5f5da: ONLY S2C 0x0D updates party roster HP; S2C 0x0C (0x6fb5f5f0) never does.
      if (ev.source !== 0x0c) {
        const rosterEntry = this._party.get(unit.id)
        if (rosterEntry) {
          this._party.set(unit.id, { ...rosterEntry, lifePct: ev.lifePct })
        }
      }
      if (unit.mode === 0 || unit.mode === 17) {
        unit.lifePct = 0
      } else if (ev.lifePct > 0 && ev.source !== 0x0c) {
        unit.lifePct = ev.lifePct
      }
    } else if (ev.source !== 0x0c) {
      unit.lifePct = ev.lifePct
    }
  }
  if (unit.dead) {
    unit.lifePct = 0
    unit.moveMode = 'stop'
    unit.targetX = unit.x
    unit.targetY = unit.y
    unit.targetUnit = undefined
    unit.setDirection(unit.direction)
    this.clearUnitCastState(unit)
    unit.modeDurationMs = undefined
    unit.modeUntilMs = undefined
    unit.animStepSpeed256 = undefined
    unit.animEffRate = undefined
  }
  if (unit.unitType === 'object') {
    // D2Client.dll 0x6FAD514D: DoorSetMode clears collision immediately on target modes 2/4/5 (incl. 0->2 => mode 1),
    // while still stamping `_unblockedSubTiles` to clear static DT1 `COLLIDE_DOOR` bits on animated & non-animated doors.
    this.updateObjectCollisionFootprint(unit, doorSetModeRes?.clearCollision === true)
    if (
      ev.mode !== undefined &&
      unit.mode !== undefined &&
      Number.isInteger(unit.classId) &&
      unit.classId >= 0 &&
      unit.classId < OBJECTS_TXT_113C.length
    ) {
      const objectRecord = getObjectsTxtRecord113c(unit.classId)
      for (const snd of updateObjectModeSound113c(unit, objectRecord)) {
        this.pushSoundRequest({
          ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
          ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
          unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
          ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
        })
      }
    }
  }
  if (unit.unitType === 'player' && (effectiveNonMonMode !== undefined || ev.hitClass !== undefined || isPlayerNoFhrHit)) {
    const clsIdx =
      unit.classId >= 0 && unit.classId <= 6 ? unit.classId : (this._self.charClass ?? 0)
    const sndId = resolveSndUnitIdentity113c(unit)
    const morphMonRow = sndId.transformed ? resolveUnitMonSoundRow113c({ classId: sndId.classId }) : undefined
    const playerSounds = PLAYER_SOUND_TABLE_0x6FBA7694[clsIdx] ?? PLAYER_SOUND_TABLE_0x6FBA7694[0]!
    const isLocalPlayerSnd = unit.id === this.selfId || this.selfId === 0
    const playerUnitRef = { unitType: 'player' as const, id: unit.id, x: unit.x, y: unit.y }
    const effHitClass = ev.hitClass ?? 0
    const emitPlayerHitClassSounds = (effMode: number) => {
      if (unit.states.has(146)) return // STATE_INVIS (146) suppresses entire 0x6FAD3630
      if (effHitClass <= 0) return
      const ids = resolveHitClassSoundIds113c(effHitClass, { mode: effMode, unitType: 0 })
      for (let i = 0; i < ids.length; i++) {
        this.pushSoundRequest({
          soundId: ids[i]!,
          unit: playerUnitRef,
          x: unit.x,
          y: unit.y,
          ...(isLocalPlayerSnd && i === 0 ? { volume: 255 } : {}),
        })
      }
    }
    if (!wasDead && (effectiveNonMonMode === 0 || effectiveNonMonMode === 17)) {
      if (!unit.states.has(146)) {
        emitPlayerHitClassSounds(0)
        this.emitUnitDeathSound({
          unitType: 'player',
          unitId: unit.id,
          classId: clsIdx,
          x: unit.x,
          y: unit.y,
        })
      }
    } else if (
      !unit.dead &&
      (effectiveNonMonMode === 4 ||
        effectiveNonMonMode === 19 ||
        isPlayerNoFhrHit ||
        (effectiveNonMonMode === undefined && ev.hitClass !== undefined))
    ) {
      // D2Client.dll 0x6FAD3630: STATE_INVIS (146) suppresses entire function; STATE_FREEZE (1) / 0xA0 suppresses vocal;
      // player GH/KB vocal uses delayTicks = 2, and shapeshifted players play their transformed MonSounds hitSound.
      if (!unit.states.has(146)) {
        emitPlayerHitClassSounds(effectiveNonMonMode ?? unit.mode)
        // D2Client.dll 0x6FAD371F -> 0x6FB37BD0: suppress GH/KB vocal while active speech is playing.
        if (!unit.states.has(1) && (effHitClass & 0xf0) !== 0xa0 && !this.isSpeechPlaying()) {
          const hitVocalId = morphMonRow && morphMonRow.hitSound > 0 ? morphMonRow.hitSound : playerSounds.getHit1
          const hitDelay = morphMonRow ? (morphMonRow.hitDelay > 0 ? morphMonRow.hitDelay : undefined) : 2
          unit.lastModeSoundTick = this.frameCount
          this.pushSoundRequest({
            soundId: hitVocalId,
            unit: playerUnitRef,
            x: unit.x,
            y: unit.y,
            ...(hitDelay !== undefined ? { delayTicks: hitDelay } : {}),
          })
        }
      }
    } else if (!unit.dead && !blockSuppressed && effectiveNonMonMode === 9) {
      // D2Client.dll 0x6fac9b5c (0x12 BL -> mode 9) -> 0x6fad2d60 -> 0x6fad21c0: block_weapon_1 (398) / block_arrow_1 (401)
      const blockSnd = resolveBlockSoundId113c(effHitClass || (unit.hitClass ?? 0))
      if (blockSnd > 0) {
        unit.lastModeSoundTick = this.frameCount
        ;(this as any)._lastCombatSoundTick = this.frameCount
        this.pushSoundRequest({
          soundId: blockSnd,
          unit: playerUnitRef,
          x: unit.x,
          y: unit.y,
        })
      }
    } else if (!unit.dead && (ev.mode === 2 || ev.mode === 3 || ev.mode === 6)) {
      const isLocal = isLocalPlayerSnd
      const speed256 = Math.max(1, unit.animStepSpeed256 ?? 256)
      const stepTicks = Math.max(1, Math.floor((((unit.totalFrames || 8) << 8) / 2) / speed256))
      const debounceTicks = computeFootstepDebounceTicks113c(stepTicks)
      const lastFsTick = unit.lastFootstepTick ?? ((unit as any)._lastFootstepTick as number | undefined) ?? -100
      const elapsedTicks = Math.max(0, this.frameCount - lastFsTick)
      if (elapsedTicks >= debounceTicks || lastFsTick < 0) {
        unit.lastFootstepTick = this.frameCount
        ;(unit as any)._lastFootstepTick = this.frameCount
        const tileMat = this.queryTileFootstepMaterial(unit.x, unit.y)
        const fsSoundId =
          morphMonRow && morphMonRow.footstep > 0
            ? resolveFootstepSoundId113c(morphMonRow.footstep, this.areaId, ev.mode === 3, tileMat)
            : resolvePlayerFootstepSoundId113c(clsIdx, ev.mode, this.areaId, tileMat)
        const fsVol = computeFootstepVolume113c(isLocal, elapsedTicks, stepTicks)
        if (fsSoundId > 0) {
          this.pushSoundRequest({
            soundId: fsSoundId,
            unit: playerUnitRef,
            x: unit.x,
            y: unit.y,
            volume: fsVol,
          })
        }
      }
    } else if (
      !unit.dead &&
      !unit.castState &&
      (ev.mode === 7 || ev.mode === 8 || ev.mode === 11 || ev.mode === 12)
    ) {
      this.emitSkillKeyframeSound({
        skillId: unit.mode === 12 ? 1 : unit.mode === 11 ? 2 : 0,
        flag: 1,
        unitId: unit.id,
        unitType: unit.unitType,
        x: unit.x,
        y: unit.y,
        local: isLocalPlayerSnd,
      })
    }
  }
  if (unit.unitType === 'player' && this.selfId !== 0 && unit.id === this.selfId) {
    if (effectiveNonMonMode === 0 || effectiveNonMonMode === 17) {
      this._isSelfDead = true
      this._self.isDead = true
    } else if (effectiveNonMonMode !== undefined) {
      // D2Client.dll 0x6fac9830 (PLAYER_SetMode, e.g. 0x6fac9c39 rawCode=0x07 Neutral -> sub_6FB56210):
      // Transitioning to a non-death player mode clears UNITFLAG_DEAD.
      this._isSelfDead = false
      this._self.isDead = false
    }
    this._self.mode = unit.mode
    this._self.moving = unit.mode === 2 || unit.mode === 3 || unit.mode === 6
  }
}

export function executeCharsiImbueImpl(
  this: ClientWorldInternal,
  itemId?: number,
  _npcId?: number,
  options?: CharsiImbueOptions & { readonly force?: boolean },
): ItemData | null {
  const q3 = this._quests[3] ?? this._gameQuestLog[3] ?? 0
  const isImbueWindowOpen =
    Boolean(options?.force) ||
    this._npcInteraction.window === 'imbue' ||
    this._npcInteraction.activeWindow === 'imbue' ||
    this._awaitingArtisanConfirmNpcId !== null
  if (!isImbueWindowOpen && (q3 & 0x0001) !== 0 && (q3 & 0x0002) === 0) {
    return null
  }
  if (this._hasQuestInfo && !isImbueWindowOpen && (q3 & 0x0002) === 0) {
    return null
  }

  const targetId =
    typeof itemId === 'number' && Number.isFinite(itemId) && itemId > 0
      ? itemId
      : this._containers.cursor?.id
  const targetItem =
    (targetId !== undefined ? this._containers.allById.get(targetId) : undefined) ??
    (this._containers.cursor && (targetId === undefined || this._containers.cursor.id === targetId)
      ? this._containers.cursor
      : undefined)
  if (!targetItem || !isEligibleForCharsiImbue113c(targetItem, options?.dropTables)) {
    return null
  }

  const rawLvl = this._self.stats.get(12) ?? (this._self as any).level
  const playerLevel =
    typeof rawLvl === 'number' && Number.isFinite(rawLvl) && rawLvl > 0 ? Math.trunc(rawLvl) : 8

  const imbued = imbueItemData113c(targetItem, playerLevel, options)
  this._containers.removeItemById(targetItem.id)
  this._containers.applyItemEvent(0x02, imbued, 'cursor', this.selfId)
  ;(this as any)._lastOptimisticImbuedItem = imbued

  const nextQ3 = ((this._quests[3] ?? 0) & ~0x0002) | 0x0001
  this._quests[3] = nextQ3
  if ((this._gameQuests[3] ?? 0) !== 0 || !this._hasPlayerQuests) {
    this._gameQuests[3] = ((this._gameQuests[3] ?? 0) & ~0x0002) | 0x0001
    this._gameQuestLog[3] = this._gameQuests[3]!
  }
  this._hasQuestInfo = true

  this._npcInteraction = {
    ...this._npcInteraction,
    npcId: null,
    infoNpcId: null,
    window: 'none',
    activeWindow: 'none',
  }
  return imbued
}

/**
 * S2C 0x0E event 0x15 → 0x6fad4b90 (ShrineOperateEvent) + 0x6fad4a70 (PlayShrineOperateSound):
 * - Checks D2Common #10934 (`IsShrine`) for shrine code (#10945); non-shrines fall back to `Objects.txt`
 *   `ShrineFunction` (+0x16F, which is 0 for all 573 rows in 1.13c).
 * - Looks up the operating player (`pkt[7]`) in the client unit table; returns on miss (`0x6fad4bed`).
 * - Reads player level via stat 12 (`D2Common #10973`).
 * - Unconditionally finishes with `0x6fad4a70(shrine, player)`, anchoring the operate sound on the operating player.
 */
function applyShrineOperateFx(this: ClientWorldInternal, shrine: ClientUnit, playerId: number): void {
  const player: ClientUnit | undefined = this.getUnit('player', playerId)
  if (player === undefined) return
  const meta = CANONICAL_113C_OBJECTS[shrine.classId]
  const isShrineObj = meta?.isShrine === true
  const shrineCode = isShrineObj ? (shrine.interactType ?? shrine.flags ?? 0) : 0
  const levelStat = player.stats.get(SHRINE_PLAYER_LEVEL_STAT)
  const level =
    levelStat > 0
      ? levelStat
      : player.id === this.selfId
        ? this._self.stats.get(SHRINE_PLAYER_LEVEL_STAT) || this._self.level
        : 0
  const fx = resolveShrineOperateFx113c(shrineCode, shrine.x, shrine.y, level)
  for (const m of fx.missiles) {
    this.spawnMissileByKey(m.missile, m.sourceX, m.sourceY, m.targetX, m.targetY, {
      ownerType: 'player',
      ownerId: player.id,
      skillLevel: m.level,
    })
  }
  if (fx.reverseName && typeof player.name === 'string') {
    player.name = enirhsReverseName113c(player.name)
    if (player.id === this.selfId) this._self.name = enirhsReverseName113c(this._self.name)
  }
  // 0x6FAD4C39 -> 0x6FAD4A70(shrine, player): play shrine operate sound anchored on operating player.
  const soundId = resolveShrineOperateSoundId113c(shrineCode)
  if (soundId > 0) {
    ;(shrine as any).shrineOperateSoundEmittedBy0x15 = true
    this.pushSoundRequest({
      soundId,
      unit: { unitType: 'player', id: player.id, x: player.x, y: player.y },
      x: player.x,
      y: player.y,
    })
  }
}
