import { AUTHENTIC_113C_OVERLAYS } from '../../common/data/overlays-meta.ts'
import { CANONICAL_OBJECT_AUTOMAP_BY_ID } from '../../common/formats/automap-canonical-data.ts'
import {
  computeAutomapObjectPixelCoords,
  resolveObjectAutomapCellId,
  type AutomapCell,
} from '../../common/formats/automap-table.ts'
import { CANONICAL_QUEST_ITEM_CODES, resolveItemQualityString } from '../../common/items/ground-items.ts'
import { CANONICAL_113C_OVERLAYS } from '../../common/skills/missiles-data.ts'
import { hasMonStats2Flag, MONSTATS2_FLAGINDEX } from '../../common/units/monstats2-flags.ts'
import { getMonsterKindByClassId, getSuperUniqueByIndex } from '../../common/units/monsters-data.ts'
import { getTownNpcDescriptorByHcIdx, npcDisplayName } from '../../common/units/npc-table.ts'
import { MONSTER_CLASS_TO_PET_TYPE_IDX } from '../../common/units/pet-type-table.ts'
import { resolveAutomapShrineBadge } from '../../common/world/automap-metadata.ts'
import { CANONICAL_113C_OBJECTS } from '../../common/world/objects-meta.ts'
import { lookupTbl } from '../i18n/lang.ts'
import type { AtlasFrame } from '../render/atlas.ts'
import { celFileArtKey } from '../render/cel-file-key.ts'
import type { AtlasHandle } from '../render/renderer.ts'
import type { AutomapEntityMarker, AutomapShrineDescriptor } from '../ui/minimap.ts'
import type { SceneUnitDrawable } from '../view/unit-drawables.ts'
import type { LoadedOverlayArt } from './missile-overlay-renderer.ts'

export function resolveDynamicAutomapObjectCell113c(
  objectClassId: number,
  mode: number,
  levelId: number,
  subX: number,
  subY: number,
  existingObjects?: readonly { readonly cellNo: number; readonly xPixel: number; readonly yPixel: number }[],
): AutomapCell | null {
  if (objectClassId !== 366 || mode !== 2) return null
  const cellNo = resolveObjectAutomapCellId({
    objectClassId,
    autoMapCol: CANONICAL_OBJECT_AUTOMAP_BY_ID[objectClassId] ?? 0,
    levelId,
    mode,
  })
  if (cellNo < 0) return null
  const { xPixel, yPixel } = computeAutomapObjectPixelCoords(subX, subY)
  const alreadyPresent = existingObjects?.some(
    (c) =>
      c.cellNo === cellNo &&
      Math.abs(c.xPixel - xPixel) <= 8 &&
      Math.abs(c.yPixel - yPixel) <= 8,
  )
  if (alreadyPresent) return null
  return {
    cellNo,
    xPixel,
    yPixel,
    cellX: Math.floor(subX / 5),
    cellY: Math.floor(subY / 5),
    fSaved: 0,
    preRevealed: true,
  }
}

/**
 * D2Client.dll 0x6FB11D91..0x6FB11DFB: persistently inserts dynamically revealed object automap
 * cells (Act III Kurast Sewer Stairs 366 -> cell 223 on `mode === 2`) into `objects` using
 * level-local `u.subX`/`u.subY` (already shifted by `cullAndNormalizeUnitsToPaddedView`) so
 * `cellX`/`cellY` and `preRevealed` match `Minimap`.
 */
export function syncDynamicAutomapObjectCells113c(
  units: readonly {
    readonly unitKind: string
    readonly classId: number
    readonly mode: number
    readonly subX?: number
    readonly subY?: number
  }[],
  levelId: number,
  objects: AutomapCell[],
  invalidateSpatialIndex: (cells: readonly AutomapCell[]) => void,
): number {
  let added = 0
  for (const u of units) {
    if (u.unitKind !== 'object' || u.classId !== 366 || u.mode !== 2) continue
    const dynCell = resolveDynamicAutomapObjectCell113c(
      u.classId,
      u.mode,
      levelId,
      u.subX ?? 0,
      u.subY ?? 0,
      objects,
    )
    if (dynCell) {
      objects.push(dynCell)
      invalidateSpatialIndex(objects)
      added += 1
    }
  }
  return added
}

export const HIRELING_CLASS_IDS: ReadonlySet<number> = new Set([271, 338, 359, 560, 561])

/**
 * Classifies a dynamic monster drawable into its 1.13c / MapHack automap marker (`AutomapEntityMarker`),
 * or `null` if it should not be drawn on the automap (Issue #881).
 */
export function classifyAutomapMonsterMarker(
  u: Pick<
    SceneUnitDrawable,
    | 'classId'
    | 'worldX'
    | 'worldY'
    | 'mode'
    | 'lifePct'
    | 'isCorpse'
    | 'isNpc'
    | 'flags'
    | 'isChampion'
    | 'isUnique'
    | 'isSuperUnique'
    | 'superUniqueId'
    | 'ownerType'
    | 'ownerId'
    | 'name'
    | 'nameZh'
    | 'states'
  >,
  showMonsters: boolean,
  isEn: boolean,
  localPlayerId?: number,
  partyMemberIds?: ReadonlySet<number>,
  playerNamesById?: ReadonlyMap<number, string>,
): AutomapEntityMarker | null {
  if (u.isCorpse || u.mode === 0 || u.mode === 12 || u.lifePct <= 0) {
    return null
  }
  // D2Client.dll 0x6FB1155B..0x6FB11574: UNITFLAG_21 (0x200000) suppresses automap marker.
  if (((u.flags ?? 0) & 0x200000) !== 0) {
    return null
  }
  // Unactivated Arreat Ancients statues (hcIdx 537..539) never appear on automap
  if (u.classId >= 537 && u.classId <= 539) {
    return null
  }
  // MonStats2.txt noMap === 1 (0x6fab1510(classId, 1)) suppresses automap crosshair
  if (hasMonStats2Flag(u.classId, MONSTATS2_FLAGINDEX.NOMAP)) {
    return null
  }

  // 1. Town & Friendly NPCs (1.13c white 0x216 crosshair)
  const npcDesc = getTownNpcDescriptorByHcIdx(u.classId)
  if (npcDesc) {
    return {
      x: u.worldX,
      y: u.worldY,
      kind: 'npc',
      classId: u.classId,
      alive: true,
      name: isEn ? npcDesc.displayName : npcDisplayName(npcDesc.displayName),
    }
  }
  const mk = getMonsterKindByClassId(u.classId)
  const tblLang = isEn ? 'ENG' : 'CHI'
  const isDummyName =
    mk?.nameKey?.toLowerCase() === 'dummy' ||
    u.name === 'Dummy' ||
    u.name === 'An Evil Force' ||
    u.name === '一股邪恶力量' ||
    u.name === '一股邪惡力量' ||
    u.nameZh === '一股邪恶力量' ||
    u.nameZh === '一股邪惡力量'
  if (isDummyName) {
    return null
  }
  // 1.13c D2Client 0x6fb11582 & 0x6fb11b6c -> 0x6fab1760(classId, 9):
  // Non-TownNpc monsters only draw an automap NPC crosshair/label when MonStats.txt `interact` (bit 9) is set.
  if (u.isNpc || mk?.interact) {
    const resolvedName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) ?? mk.nameKey : undefined
    const fallbackName = isEn ? (u.name ?? resolvedName) : (u.nameZh ?? resolvedName ?? u.name)
    if (
      fallbackName === 'Dummy' ||
      fallbackName === 'An Evil Force' ||
      fallbackName === '一股邪恶力量' ||
      fallbackName === '一股邪惡力量'
    ) {
      return null
    }
    return {
      x: u.worldX,
      y: u.worldY,
      kind: 'npc',
      classId: u.classId,
      alive: true,
      ...(fallbackName ? { name: fallbackName } : {}),
    }
  }

  // 2. Friendly Player Mercenaries & Summons/Pets (1.13c 0x214/0x215/0x216 crosshairs)
  const isHirelingClass = HIRELING_CLASS_IDS.has(u.classId)
  const isPetTypeClass = u.classId in MONSTER_CLASS_TO_PET_TYPE_IDX || u.classId === 356
  if (u.ownerType === 'player' || isHirelingClass || isPetTypeClass) {
    const isForeignPlayerPet =
      u.ownerType === 'player' &&
      localPlayerId !== undefined &&
      u.ownerId !== undefined &&
      u.ownerId !== localPlayerId
    if (isForeignPlayerPet) {
      // D2Client.dll 0x6FB11640..0x6FB11653: fail closed when party membership is unknown.
      const inParty = partyMemberIds ? partyMemberIds.has(u.ownerId!) : false
      // D2Client.dll 0x6FB1161D..0x6FB11653: transformed summon (Decoy/Shadow) requires state 0x25 (37).
      // Non-party renders red (`0x6FBCC211`) with owner name; same-party renders `ownPet` (`0x6FBCC214`).
      const hasTransformState =
        u.states instanceof Set
          ? u.states.has(0x25)
          : Array.isArray(u.states)
            ? u.states.includes(0x25)
            : false
      if (!inParty) {
        if (hasTransformState) {
          const ownerName = playerNamesById?.get(u.ownerId!)
          return {
            x: u.worldX,
            y: u.worldY,
            kind: 'nonPartyPlayer',
            classId: u.classId,
            alive: true,
            ...(ownerName ? { name: ownerName } : {}),
          }
        }
        return null
      }
      return {
        x: u.worldX,
        y: u.worldY,
        kind: hasTransformState ? 'ownPet' : 'partyPet',
        classId: u.classId,
        alive: true,
      }
    }
    return {
      x: u.worldX,
      y: u.worldY,
      kind: isHirelingClass ? 'mercenary' : 'ownPet',
      classId: u.classId,
      alive: true,
    }
  }

  // 3. Hostile Monsters (only when automapShowMonsters is enabled)
  if (!showMonsters) {
    return null
  }
  if (
    (mk && mk.killable === false) ||
    !hasMonStats2Flag(u.classId, MONSTATS2_FLAGINDEX.ISATT) ||
    (u.classId >= 340 && u.classId <= 344) ||
    (u.classId >= 351 && u.classId <= 353) ||
    (u.classId >= 410 && u.classId <= 416)
  ) {
    return null
  }

  const flags = u.flags ?? 0
  let kind: AutomapEntityMarker['kind'] = 'monsterNormal'
  if (
    u.isSuperUnique === true ||
    (flags & 0x02) !== 0 ||
    u.superUniqueId !== undefined ||
    Boolean(mk?.boss && !u.isUnique && !u.isChampion && (flags & 0x0c) === 0)
  ) {
    kind = 'monsterSuperUnique'
  } else if (u.isUnique === true || (flags & 0x08) !== 0) {
    kind = 'monsterUnique'
  } else if (u.isChampion === true || (flags & 0x04) !== 0) {
    kind = 'monsterChampion'
  } else if ((flags & 0x10) !== 0) {
    kind = 'monsterMinion'
  }

  let displayName: string | undefined
  if (kind === 'monsterSuperUnique') {
    const suSpec = u.superUniqueId !== undefined ? getSuperUniqueByIndex(u.superUniqueId) : undefined
    const suName = suSpec?.nameKey ? lookupTbl(suSpec.nameKey, tblLang) ?? suSpec.nameKey : undefined
    const mkName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) ?? mk.nameKey : undefined
    displayName = isEn ? (u.name ?? suName ?? mkName) : (u.nameZh ?? suName ?? u.name ?? mkName)
  }

  return {
    x: u.worldX,
    y: u.worldY,
    kind,
    classId: u.classId,
    alive: true,
    ...(displayName ? { name: displayName } : {}),
  }
}

/**
 * Builds a dynamic shrine radar descriptor (`AutomapShrineDescriptor`) for a shrine object
 * (`CANONICAL_113C_OBJECTS[u.classId]?.isShrine === true`), or `null` if not a shrine (Issue #881).
 */
export function buildAutomapShrineDescriptor(
  u: Pick<
    SceneUnitDrawable,
    'classId' | 'worldX' | 'worldY' | 'mode' | 'interactType' | 'shrineType' | 'flags'
  >,
  isEn: boolean,
  overlayArtMap?: ReadonlyMap<string, LoadedOverlayArt> | null,
): AutomapShrineDescriptor | null {
  const objMeta = CANONICAL_113C_OBJECTS[u.classId]
  // Issue #1371: Require selectableMask !== 0, exclude inactive desert shrine (625) and dummy evil force objects
  if (
    !objMeta?.isShrine ||
    objMeta.selectableMask === 0 ||
    u.classId === 625 ||
    (objMeta.nameEn && objMeta.nameEn.toLowerCase() === 'an evil force')
  ) {
    return null
  }
  const shrineCode =
    u.interactType !== undefined && u.interactType > 0
      ? u.interactType
      : u.shrineType !== undefined && u.shrineType > 0
        ? u.shrineType
        : u.flags !== undefined && u.flags >= 1 && u.flags <= 22
          ? u.flags
          : objMeta.parm0 === 1
            ? 2
            : objMeta.parm0 === 2
              ? 3
              : 0
  const badge = resolveAutomapShrineBadge(shrineCode)

  let overlayAtlas: AtlasHandle | undefined
  let overlayFrame: AtlasFrame | undefined
  if (badge.overlayToken && overlayArtMap) {
    const lowerToken = badge.overlayToken.toLowerCase()
    const celFile =
      AUTHENTIC_113C_OVERLAYS[lowerToken]?.filename ??
      CANONICAL_113C_OVERLAYS[lowerToken]?.filename
    const celKey = celFile ? celFileArtKey(celFile) : undefined
    const shrineOvArt =
      (celKey ? overlayArtMap.get(celKey) : undefined) ??
      overlayArtMap.get(badge.overlayToken) ??
      overlayArtMap.get(lowerToken)
    const shrineOvGroup = shrineOvArt?.frames[0]
    if (shrineOvArt && shrineOvGroup && shrineOvGroup.length > 0) {
      overlayAtlas = shrineOvArt.handle
      overlayFrame = shrineOvGroup[0]
    }
  }

  return {
    x: u.worldX,
    y: u.worldY,
    shrineCode,
    mode: u.mode,
    shortLabel: isEn ? badge.shortEn : badge.shortZh,
    labelColor: badge.labelColor,
    markerColor: badge.markerColor,
    ...(overlayAtlas && overlayFrame ? { overlayAtlas, overlayFrame } : {}),
  }
}

/**
 * Classify whether a ground item drawable qualifies for Unique (quality=7) or Set (quality=5)
 * loot beam and permanent ground label enhancements.
 *
 * Excludes gold (`gld`) and quest items (`CANONICAL_QUEST_ITEM_CODES`, which share gold text color
 * `#c4a060` in 1.13c) so only genuine Unique/Set equipment items receive beams/permanent labels.
 */
export function resolveGroundItemLootBeamQuality(
  u: SceneUnitDrawable,
  rawCode: string,
): 'unique' | 'set' | null {
  if (rawCode === 'gld' || (rawCode.length > 0 && CANONICAL_QUEST_ITEM_CODES.has(rawCode))) {
    return null
  }
  if (u.itemQuality !== undefined) {
    if (u.itemQuality === 7) return 'unique'
    if (u.itemQuality === 5) return 'set'
    return null
  }
  const resolvedQuality = resolveItemQualityString(undefined, rawCode, u)
  if (resolvedQuality === 'unique' || resolvedQuality === 'set') {
    return resolvedQuality
  }
  const normalizedColor = u.itemColor?.trim().toLowerCase()
  if (normalizedColor === '#c4a060') return 'unique'
  if (normalizedColor === '#00fc00' || normalizedColor === '#00ff00') return 'set'
  return null
}
