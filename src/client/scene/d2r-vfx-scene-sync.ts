import type { D2rVfxCatalogEntry } from '../../common/d2r-vfx/vfx-manifest.ts'
import { SKILLS_BY_ID } from '../../common/data/skills-catalog.ts'
import { CANONICAL_113C_MISSILES } from '../../common/skills/missiles-data.ts'
import { SKILL_CLIENT_ROWS_113C } from '../../common/skills/skill-client-113c.ts'
import { resolvePlayerClassTokenForUnit } from '../../common/units/character-skin.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import type { D2rVfxRenderer, D2rVfxSceneEntity } from '../render/d2r-vfx/d2r-vfx-renderer.ts'
import { getGlobalD2rVfxService, type D2rVfxService } from '../render/d2r-vfx/d2r-vfx-service.ts'
import type { SpriteRenderer } from '../render/renderer.ts'
import type { LevelView } from '../map/level-view.ts'
import {
  setArtlessMissileDrawableFilter,
  setArtlessOverlayDrawableFilter,
  type SceneEntityDrawable,
} from '../view/unit-drawables.ts'
import { createHiddenVfxDrawableSet } from './missile-overlay-draw.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'
import { unitHasState113c } from './unit-shadows.ts'
import { isDecorativeMissileKey } from './vfx-budget.ts'

export function stableD2rVfxLightUnitId(
  ownerEntityKey: string | undefined,
  fallbackIndex: number,
  ownerCounts: Map<string, number>,
): number {
  if (ownerEntityKey === undefined || ownerEntityKey.length === 0) {
    return -(100000 + fallbackIndex)
  }
  const occ = ownerCounts.get(ownerEntityKey) ?? 0
  ownerCounts.set(ownerEntityKey, occ + 1)
  let h = 0x811c9dc5
  for (let i = 0; i < ownerEntityKey.length; i += 1) {
    h ^= ownerEntityKey.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  h ^= occ
  h = Math.imul(h, 0x01000193)
  return -(0x100000 + ((h >>> 0) & 0x3fffffff))
}

export function resolveD2rVfxService(ctx: SceneSourceRenderContext): D2rVfxService | null {
  return ctx.d2rVfxService === null ? null : (ctx.d2rVfxService ?? getGlobalD2rVfxService())
}

/** D2R VFX service that currently owns the artless missile/overlay drawable filters. */
let d2rArtlessFilterOwner: object | null = null

type MutableD2rVfxSceneEntity = {
  -readonly [K in keyof D2rVfxSceneEntity]: D2rVfxSceneEntity[K]
}

/** Per-unit mode-entry sequence tracker for D2R monster & player timeline VFX (pruned each frame). */
const d2rTimelineModeByUnit = new Map<string, { mode: number; seq: number }>()
const vfxEntityPool: MutableD2rVfxSceneEntity[] = []
const scratchVfxEntities: D2rVfxSceneEntity[] = []
const scratchHiddenVfxKeys = createHiddenVfxDrawableSet()
const scratchSeenTimelineUnitKeys = new Set<string>()

function allocVfxEntity(idx: number, entry: D2rVfxCatalogEntry): MutableD2rVfxSceneEntity {
  let slot = vfxEntityPool[idx]
  if (slot === undefined) {
    slot = {
      entityKey: '',
      kind: 'missile',
      key: '',
      unitId: 0,
      subX: 0,
      subY: 0,
      worldX: 0,
      worldY: 0,
      originWorldX: undefined,
      originWorldY: undefined,
      altitude: 0,
      direction: 0,
      dir64: undefined,
      vx: 0,
      vy: 0,
      frame: 0,
      totalFrames: 0,
      preDraw: undefined,
      groundLayer: undefined,
      isAura: undefined,
      ownerIsLocalPlayer: undefined,
      isDecorative: undefined,
      vanishGraceMs: undefined,
      sourceSkill: undefined,
      activeParts: undefined,
      detachedOnVanish: undefined,
      missileRangeSec: undefined,
      missileRangeFt: undefined,
      lightsOnly: undefined,
      missileRadiusFt: undefined,
      animationRate: undefined,
      colorVariantIndex: undefined,
      monsterMode: undefined,
      targetBoneWorldX: undefined,
      targetBoneWorldY: undefined,
      targetBoneAltitude: undefined,
      teleported: undefined,
      teleportTargetWorldX: undefined,
      teleportTargetWorldY: undefined,
      hasOverlay: undefined,
      entry,
    }
    vfxEntityPool.push(slot)
    return slot
  }
  slot.originWorldX = undefined
  slot.originWorldY = undefined
  slot.dir64 = undefined
  slot.preDraw = undefined
  slot.groundLayer = undefined
  slot.isAura = undefined
  slot.ownerIsLocalPlayer = undefined
  slot.isDecorative = undefined
  slot.vanishGraceMs = undefined
  slot.sourceSkill = undefined
  slot.activeParts = undefined
  slot.detachedOnVanish = undefined
  slot.missileRangeSec = undefined
  slot.missileRangeFt = undefined
  slot.lightsOnly = undefined
  slot.missileRadiusFt = undefined
  slot.animationRate = undefined
  slot.colorVariantIndex = undefined
  slot.monsterMode = undefined
  slot.targetBoneWorldX = undefined
  slot.targetBoneWorldY = undefined
  slot.targetBoneAltitude = undefined
  slot.teleported = undefined
  slot.teleportTargetWorldX = undefined
  slot.teleportTargetWorldY = undefined
  slot.hasOverlay = undefined
  slot.entry = entry
  return slot
}

/** Full 1.13c Skills.txt client skill name table (`id -> lower-cased skill name`) for D2R `sourceSkill` filters. */
const D2R_SKILL_NAME_LOWER_BY_ID: ReadonlyMap<number, string> = (() => {
  const m = new Map<number, string>()
  for (let i = 0; i < SKILL_CLIENT_ROWS_113C.length; i += 1) {
    const row = SKILL_CLIENT_ROWS_113C[i]!
    if (row.skill.length > 0) {
      m.set(row.id, row.skill.toLowerCase())
    }
  }
  return m
})()

export function resolveD2rSourceSkillName(sourceSkillId: number | undefined): string | undefined {
  if (sourceSkillId === undefined) return undefined
  const fromClient = D2R_SKILL_NAME_LOWER_BY_ID.get(sourceSkillId)
  if (fromClient !== undefined) return fromClient
  const fromCatalog = SKILLS_BY_ID[sourceSkillId]
  return fromCatalog !== undefined && fromCatalog.name.length > 0
    ? fromCatalog.name.toLowerCase()
    : undefined
}

const D2R_NECROMAGE_PART_VARIANTS = ['pos', 'cld', 'fir', 'lht'] as const

const D2R_DOOMKNIGHT_PART_VARIANTS = ['pos', 'fir', 'col', 'unh'] as const

const D2R_DOOMKNIGHT_PART_HC_IDS = new Set([311, 312, 701, 702, 713])

/**
 * Resolve D2R `UnitPartComponent` active part variants (`special3`/`special4`/`special5`) from S2C 0xAC
 * `COMPOSITS` slot indices (`S3=10`, `S4=11`, `S5=12`) for monsters with per-part elemental VFX.
 */
export function resolveD2rMonsterActiveParts(
  classId: number,
  compVariants: readonly number[] | undefined,
): Readonly<Record<string, string>> | undefined {
  if (compVariants === undefined) return undefined
  if (classId === 364) {
    const s4 = compVariants[11]
    const s5 = compVariants[12] ?? s4
    if (typeof s4 !== 'number' && typeof s5 !== 'number') return undefined
    const out: Record<string, string> = {}
    if (typeof s4 === 'number') out.special4 = D2R_NECROMAGE_PART_VARIANTS[s4 & 3]!
    if (typeof s5 === 'number') out.special5 = D2R_NECROMAGE_PART_VARIANTS[s5 & 3]!
    return out
  }
  if (D2R_DOOMKNIGHT_PART_HC_IDS.has(classId)) {
    const s3 = compVariants[10]
    const s4 = compVariants[11] ?? s3
    if (typeof s3 !== 'number' && typeof s4 !== 'number') return undefined
    const out: Record<string, string> = {}
    if (typeof s3 === 'number') out.special3 = D2R_DOOMKNIGHT_PART_VARIANTS[s3 & 3]!
    if (typeof s4 === 'number') out.special4 = D2R_DOOMKNIGHT_PART_VARIANTS[s4 & 3]!
    return out
  }
  return undefined
}

const D2R_MONSTER_MODE_TOKEN: Readonly<Record<number, string>> = {
  0: 'DT',
  1: 'NU',
  2: 'WL',
  3: 'GH',
  4: 'A1',
  5: 'A2',
  6: 'BL',
  7: 'SC',
  8: 'S1',
  9: 'S2',
  10: 'S3',
  11: 'S4',
  12: 'DD',
  13: 'GH',
  14: 'SQ',
  15: 'RN',
}

const PALADIN_CHARGE_SKILL_ID = 107

export type D2rVfxPlayerClassToken = 'ama' | 'ass' | 'bar' | 'dru' | 'nec' | 'pal' | 'sor'

/**
 * Resolves the D2R `playerTimelines` mode token for a player drawable.
 * - `mode === 0` (`DT`) resolves to `'DT'` for all 7 classes (blood pools).
 * - `mode === 14` (`S2`) resolves to `'S2'` (legacy/direct Charge mode).
 * - `mode === 18` (`SQ`) resolves to `'S2'` for Paladin (`'pal'`) ONLY when actively casting
 *   Charge (`skillId === 107`, matching 1.13c `Skills.txt` `anim=SQ, seqnum=4` and D2R
 *   `paladin_state_machine.json` `modeId: 18, skillIndex: 107`).
 */
export function resolveD2rPlayerTimelineModeToken(
  d2rClass: D2rVfxPlayerClassToken | null,
  mode: number,
  castSkillId?: number,
  lastSkillId?: number,
): string | undefined {
  if (mode === 0) return 'DT'
  if (mode === 14) return 'S2'
  if (mode === 18 && d2rClass === 'pal') {
    const activeSkillId =
      castSkillId !== undefined && castSkillId > 0 ? castSkillId : lastSkillId
    if (activeSkillId === PALADIN_CHARGE_SKILL_ID) {
      return 'S2'
    }
  }
  return undefined
}

const D2R_PLAYER_CLASS_BY_ID: readonly D2rVfxPlayerClassToken[] = [
  'ama',
  'sor',
  'nec',
  'pal',
  'bar',
  'dru',
  'ass',
]

const D2R_PLAYER_CLASS_BY_TOKEN: Readonly<Record<string, D2rVfxPlayerClassToken>> = {
  am: 'ama',
  ama: 'ama',
  so: 'sor',
  sor: 'sor',
  ne: 'nec',
  nec: 'nec',
  pa: 'pal',
  pal: 'pal',
  ba: 'bar',
  bar: 'bar',
  dz: 'dru',
  dr: 'dru',
  dru: 'dru',
  ai: 'ass',
  as: 'ass',
  ass: 'ass',
}

export function resolveD2rPlayerClassToken(
  classId: number,
  token: string,
): D2rVfxPlayerClassToken | null {
  if (Number.isInteger(classId) && classId >= 0 && classId < D2R_PLAYER_CLASS_BY_ID.length) {
    return D2R_PLAYER_CLASS_BY_ID[classId]!
  }
  const lower = token.trim().toLowerCase()
  return D2R_PLAYER_CLASS_BY_TOKEN[lower] ?? null
}

function trackD2rTimelineModeEntry(
  trackerKey: string,
  mode: number,
  seenKeys: Set<string>,
): number {
  seenKeys.add(trackerKey)
  const prev = d2rTimelineModeByUnit.get(trackerKey)
  if (prev === undefined) {
    d2rTimelineModeByUnit.set(trackerKey, { mode, seq: 1 })
    return 1
  }
  if (prev.mode !== mode) {
    prev.mode = mode
    prev.seq += 1
  }
  return prev.seq
}

export function syncD2rArtlessDrawableFilters(activeSvc: D2rVfxService | null): void {
  if (activeSvc !== null) {
    if (d2rArtlessFilterOwner !== activeSvc) {
      const svc = activeSvc
      d2rArtlessFilterOwner = svc
      setArtlessMissileDrawableFilter((missileKey) => {
        const entry = svc.resolveCatalogEntry('missile', missileKey)
        return entry !== null && entry.hideVanillaOnly !== true
      })
      setArtlessOverlayDrawableFilter((overlayToken) => {
        const entry = svc.resolveCatalogEntry('overlay', overlayToken)
        return entry !== null && entry.hideVanillaOnly !== true
      })
    }
  } else if (d2rArtlessFilterOwner !== null) {
    d2rArtlessFilterOwner = null
    setArtlessMissileDrawableFilter(null)
    setArtlessOverlayDrawableFilter(null)
    d2rTimelineModeByUnit.clear()
  }
}

export function resetD2rVfxSceneSyncState(): void {
  d2rArtlessFilterOwner = null
  setArtlessMissileDrawableFilter(null)
  setArtlessOverlayDrawableFilter(null)
  d2rTimelineModeByUnit.clear()
  vfxEntityPool.length = 0
  scratchVfxEntities.length = 0
  scratchHiddenVfxKeys.clear()
  scratchSeenTimelineUnitKeys.clear()
}

export interface D2rVfxFramePassOut {
  renderer: D2rVfxRenderer | null
  hiddenVfxKeys: Set<SceneEntityDrawable> | null
  lights: ReturnType<D2rVfxRenderer['stepAndCollectLights']>
  lightsEnabled: boolean
}

export const EMPTY_D2R_VFX_LIGHTS: ReturnType<D2rVfxRenderer['stepAndCollectLights']> = []

export function runD2rVfxFrameSync(
  ctx: SceneSourceRenderContext,
  d2rSvcForVfx: D2rVfxService | null,
  d2rVfxActive: boolean,
  levelView: LevelView | null,
  nowMs: number,
  renderer: SpriteRenderer,
  renderCamX: number,
  renderCamY: number,
  sortedEntities: readonly SceneEntityDrawable[],
  minEntityX: number,
  maxEntityX: number,
  minEntityY: number,
  maxEntityY: number,
  vfxSkip: ReadonlySet<SceneEntityDrawable> | null,
  out: D2rVfxFramePassOut,
): void {
  let d2rVfxRenderer: D2rVfxRenderer | null = null
  let hiddenVfxKeys: Set<SceneEntityDrawable> | null = null
  let d2rVfxLights: ReturnType<D2rVfxRenderer['stepAndCollectLights']> = EMPTY_D2R_VFX_LIGHTS
  let d2rVfxLightsEnabled = false
  if (d2rSvcForVfx !== null && d2rVfxActive) {
    scratchVfxEntities.length = 0
    scratchHiddenVfxKeys.clear()
    scratchSeenTimelineUnitKeys.clear()
    const vfxEntities = scratchVfxEntities
    const seenTimelineUnitKeys = scratchSeenTimelineUnitKeys
    let localPlayerUnitId = ctx.activePlayerUnitId
    if (localPlayerUnitId === undefined) {
      for (const ent of sortedEntities) {
        if (ent.drawableKind === 'unit' && ent.unitKind === 'player' && ent.isLocalPlayer === true) {
          localPlayerUnitId = ent.unitId
          break
        }
      }
    }
    for (const ent of sortedEntities) {
      if (vfxSkip !== null && vfxSkip.has(ent)) continue
      if (ent.drawableKind === 'missile') {
        const sy = ent.worldY - (ent.altitude ?? 0)
        if (
          ent.worldX < minEntityX ||
          ent.worldX > maxEntityX ||
          (ent.worldY < minEntityY && sy < minEntityY) ||
          (ent.worldY > maxEntityY && sy > maxEntityY)
        ) {
          continue
        }
        const entry = d2rSvcForVfx.resolveCatalogEntry('missile', ent.missileKey)
        if (entry !== null) {
          const sourceSkill = resolveD2rSourceSkillName(ent.sourceSkillId)
          const hasVisual =
            typeof d2rSvcForVfx.hasActiveVisualEffect === 'function'
              ? d2rSvcForVfx.hasActiveVisualEffect(entry, sourceSkill)
              : true
          if (entry.keepVanillaSprite !== true && hasVisual) {
            scratchHiddenVfxKeys.add(ent)
            hiddenVfxKeys = scratchHiddenVfxKeys
          }
          if (!entry.hideVanillaOnly && hasVisual) {
            const missileTxt = CANONICAL_113C_MISSILES[ent.missileKey]
            const missileRangeSec =
              ent.totalFrames !== undefined && ent.totalFrames > 0
                ? ent.totalFrames / 25
                : undefined
            const missileRadiusFt =
              missileTxt !== undefined && missileTxt.size !== undefined && missileTxt.size > 0
                ? missileTxt.size * 2
                : missileTxt !== undefined &&
                    ent.missileKey.startsWith('curse') &&
                    missileTxt.cltParam1 !== undefined &&
                    missileTxt.cltParam1 > 0
                  ? missileTxt.cltParam1 * 2
                  : undefined
            // For parabolic 3D-trajectory missiles (e.g. Meteor), preserve exact screen Y while
            // grounding worldY at landing sortY so depth sorting and soft-particle altitude stay accurate.
            const rawAlt = ent.altitude ?? 0
            const has3dTraj = ent.pathSubX !== undefined && ent.pathSubY !== undefined
            const vfxWorldY = has3dTraj ? ent.sortY : ent.worldY
            const vfxAltitude = has3dTraj ? Math.max(0, ent.sortY - (ent.worldY - rawAlt)) : rawAlt
            const slot = allocVfxEntity(vfxEntities.length, entry)
            slot.entityKey = `m:${String(ent.unitId)}`
            slot.kind = 'missile'
            slot.key = ent.missileKey
            slot.unitId = ent.unitId
            slot.subX = ent.pathSubX ?? ent.subX ?? 0
            slot.subY = ent.pathSubY ?? ent.subY ?? 0
            slot.worldX = ent.worldX
            slot.worldY = vfxWorldY
            if (ent.originWorldX !== undefined && ent.originWorldY !== undefined) {
              slot.originWorldX = ent.originWorldX
              slot.originWorldY = ent.originWorldY
            }
            slot.altitude = vfxAltitude
            slot.direction = ent.direction
            slot.dir64 = ent.dir64
            slot.vx = ent.vx ?? 0
            slot.vy = ent.vy ?? 0
            slot.frame = ent.frame
            slot.totalFrames = ent.totalFrames ?? 0
            if (ent.groundLayer === true) slot.groundLayer = true
            if (isDecorativeMissileKey(ent.missileKey)) slot.isDecorative = true
            slot.sourceSkill = sourceSkill
            slot.missileRangeSec = missileRangeSec
            slot.missileRadiusFt = missileRadiusFt
            vfxEntities.push(slot)
          }
        }
      } else if (ent.drawableKind === 'overlay') {
        if (
          ent.worldX < minEntityX ||
          ent.worldX > maxEntityX ||
          ent.worldY < minEntityY ||
          ent.worldY > maxEntityY
        ) {
          continue
        }
        const entry = d2rSvcForVfx.resolveCatalogEntry('overlay', ent.token)
        if (entry !== null) {
          const hasVisual =
            typeof d2rSvcForVfx.hasActiveVisualEffect === 'function'
              ? d2rSvcForVfx.hasActiveVisualEffect(entry)
              : true
          if (entry.keepVanillaSprite !== true && hasVisual) {
            scratchHiddenVfxKeys.add(ent)
            hiddenVfxKeys = scratchHiddenVfxKeys
          }
          if (!entry.hideVanillaOnly && hasVisual) {
            const alignedWorldX = ent.worldX - (ent.xOffset ?? 0)
            const isTeleport = ent.token.toLowerCase() === 'teleport'
            const slot = allocVfxEntity(vfxEntities.length, entry)
            slot.entityKey = `o:${String(ent.ownerUnitId)}:${String(ent.overlayId)}:${ent.token}`
            slot.kind = 'overlay'
            slot.key = ent.token
            slot.unitId = (ent.ownerUnitId * 31) ^ ent.overlayId
            slot.subX = ent.subX ?? 0
            slot.subY = ent.subY ?? 0
            slot.worldX = alignedWorldX
            slot.worldY = ent.sortY
            if (ent.originWorldX !== undefined && ent.originWorldY !== undefined) {
              slot.originWorldX = ent.originWorldX
              slot.originWorldY = ent.originWorldY
            }
            slot.altitude = 0
            slot.direction = ent.ownerDir64 ?? 0
            slot.dir64 = ent.ownerDir64
            slot.vx = 0
            slot.vy = 0
            slot.frame = ent.frame
            slot.totalFrames = ent.totalFrames
            if (ent.preDraw === true) slot.preDraw = true
            if (ent.isAura === true) slot.isAura = true
            if (localPlayerUnitId !== undefined && ent.ownerUnitId === localPlayerUnitId) {
              slot.ownerIsLocalPlayer = true
            } else if (ent.loop === false) {
              slot.isDecorative = true
            }
            if (ent.loopWaitMs !== undefined && ent.loopWaitMs > 0) {
              slot.vanishGraceMs = ent.loopWaitMs + 250
            }
            slot.hasOverlay = true
            if (isTeleport) {
              slot.teleported = true
              slot.teleportTargetWorldX = alignedWorldX
              slot.teleportTargetWorldY = ent.sortY
            }
            vfxEntities.push(slot)
          }
        }
      } else if (ent.drawableKind === 'unit' && ent.unitKind === 'monster') {
        if (
          ent.worldX < minEntityX ||
          ent.worldX > maxEntityX ||
          ent.worldY < minEntityY ||
          ent.worldY > maxEntityY
        ) {
          continue
        }
        const monKey = String(ent.classId)
        const activeParts = resolveD2rMonsterActiveParts(ent.classId, ent.compVariants)
        const isAliveMonster =
          !ent.isCorpse &&
          !Boolean((ent as { dead?: boolean }).dead) &&
          ent.mode !== 0 &&
          ent.mode !== 12
        if (isAliveMonster) {
          const entry = d2rSvcForVfx.resolveCatalogEntry('monster', monKey)
          if (entry !== null && !entry.hideVanillaOnly) {
            const slot = allocVfxEntity(vfxEntities.length, entry)
            slot.entityKey = `u:${String(ent.unitId)}:${monKey}`
            slot.kind = 'monster'
            slot.key = monKey
            slot.unitId = ent.unitId
            slot.subX = ent.subX
            slot.subY = ent.subY
            slot.worldX = ent.worldX
            slot.worldY = ent.sortY
            slot.altitude = ent.altitude ?? 0
            slot.direction = ent.direction
            slot.vx = 0
            slot.vy = 0
            slot.frame = ent.frame
            slot.totalFrames = 25
            slot.monsterMode = ent.mode
            slot.activeParts = activeParts
            vfxEntities.push(slot)
          }
        }
        // Monster timelines evaluate regardless of `isCorpse`/`dead` so `DT` (mode 0) death timelines fire reliably.
        const modeSeq = trackD2rTimelineModeEntry(
          `m:${String(ent.unitId)}`,
          ent.mode,
          seenTimelineUnitKeys,
        )
        const modeToken = D2R_MONSTER_MODE_TOKEN[ent.mode]
        if (modeToken !== undefined) {
          const tlEntry = d2rSvcForVfx.resolveTimelineEntry('monster', monKey, modeToken)
          if (tlEntry !== null && !tlEntry.hideVanillaOnly) {
            const slot = allocVfxEntity(vfxEntities.length, tlEntry)
            slot.entityKey = `tl:m:${String(ent.unitId)}:${modeToken}:${String(modeSeq)}`
            slot.kind = 'monster'
            slot.key = monKey
            slot.unitId = ent.unitId
            slot.subX = ent.subX
            slot.subY = ent.subY
            slot.worldX = ent.worldX
            slot.worldY = ent.sortY
            slot.altitude = ent.altitude ?? 0
            slot.direction = ent.direction
            slot.vx = 0
            slot.vy = 0
            slot.frame = ent.frame
            slot.totalFrames = 25
            slot.monsterMode = ent.mode
            slot.activeParts = activeParts
            if (modeToken === 'DT') slot.detachedOnVanish = true
            vfxEntities.push(slot)
          }
        }
      } else if (ent.drawableKind === 'unit' && ent.unitKind === 'player') {
        if (
          ent.isLocalPlayer !== true &&
          (ent.worldX < minEntityX ||
            ent.worldX > maxEntityX ||
            ent.worldY < minEntityY ||
            ent.worldY > maxEntityY)
        ) {
          continue
        }
        const isAlivePlayer =
          !ent.isCorpse &&
          !Boolean((ent as { dead?: boolean }).dead) &&
          ent.mode !== 0 &&
          ent.mode !== 17
        if (isAlivePlayer && unitHasState113c(ent, 101)) {
          const psEntry = d2rSvcForVfx.resolveCatalogEntry('playerState', '101')
          if (psEntry !== null && !psEntry.hideVanillaOnly) {
            // Classic 2D Paladin sprites already render the animated `sh='hsh'` Holy Shield
            // component in hand across all 16 directions and modes. Attaching rigid 3D
            // `holyshield_*` meshes at static D2R skeleton bone offset `[1.7851, 4.2536, 0.1026]`
            // duplicates the shield detached to the side, so emit golden dynamic light only
            // unless the player is rendered with a 3D mesh skin.
            const skinSvc = ctx.characterSkinService ?? getGlobalCharacterSkinService()
            const skinCfg = skinSvc.getConfig()
            const isSelfForSkin =
              ent.isLocalPlayer === true ||
              (ent.isLocalPlayer !== false &&
                (ctx.activePlayerUnitId === undefined || ent.unitId === ctx.activePlayerUnitId))
            const skinClassTok =
              skinCfg.enabled && (skinCfg.scope === 'class' || isSelfForSkin)
                ? resolvePlayerClassTokenForUnit(ent.classId, ent.token)
                : null
            const selectedSkinManifest =
              skinClassTok !== null && skinSvc.getSelectedSkinId(skinClassTok) !== null
                ? skinSvc.peekSelectedManifest(skinClassTok)
                : null
            const has3dMeshSkin =
              selectedSkinManifest !== null &&
              selectedSkinManifest !== 'loading' &&
              selectedSkinManifest.format === 'mesh'
            const slot = allocVfxEntity(vfxEntities.length, psEntry)
            slot.entityKey = `ps:${String(ent.unitId)}:101`
            slot.kind = 'player'
            slot.key = '101'
            slot.unitId = ent.unitId
            slot.subX = ent.subX
            slot.subY = ent.subY
            slot.worldX = ent.worldX
            slot.worldY = ent.sortY
            slot.altitude = ent.altitude ?? 0
            slot.direction = ent.direction
            slot.vx = 0
            slot.vy = 0
            slot.frame = ent.frame
            slot.totalFrames = 25
            if (!has3dMeshSkin) slot.lightsOnly = true
            if (ent.isLocalPlayer === true) slot.ownerIsLocalPlayer = true
            vfxEntities.push(slot)
          }
        }
        // Player timelines evaluate regardless of `isCorpse`/`dead` so 7-class `DT` (mode 0) blood pools fire cleanly.
        const modeSeq = trackD2rTimelineModeEntry(
          `p:${String(ent.unitId)}`,
          ent.mode,
          seenTimelineUnitKeys,
        )
        const d2rClass = resolveD2rPlayerClassToken(ent.classId, ent.token)
        const modeToken = resolveD2rPlayerTimelineModeToken(
          d2rClass,
          ent.mode,
          ent.castState?.skillId,
          ent.lastSkillId,
        )
        if (modeToken !== undefined && d2rClass !== null) {
          const ptlEntry = d2rSvcForVfx.resolveTimelineEntry('player', d2rClass, modeToken)
          if (ptlEntry !== null && !ptlEntry.hideVanillaOnly) {
            const slot = allocVfxEntity(vfxEntities.length, ptlEntry)
            slot.entityKey = `tl:p:${String(ent.unitId)}:${modeToken}:${String(modeSeq)}`
            slot.kind = 'player'
            slot.key = d2rClass
            slot.unitId = ent.unitId
            slot.subX = ent.subX
            slot.subY = ent.subY
            slot.worldX = ent.worldX
            slot.worldY = ent.sortY
            slot.altitude = ent.altitude ?? 0
            slot.direction = ent.direction
            slot.vx = 0
            slot.vy = 0
            slot.frame = ent.frame
            slot.totalFrames = 25
            if (modeToken === 'DT') slot.detachedOnVanish = true
            if (ent.isLocalPlayer === true) slot.ownerIsLocalPlayer = true
            vfxEntities.push(slot)
          }
        }
      }
    }
    // Prune departed units from the per-unit mode tracker to prevent unbounded growth.
    for (const k of d2rTimelineModeByUnit.keys()) {
      if (!seenTimelineUnitKeys.has(k)) {
        d2rTimelineModeByUnit.delete(k)
      }
    }
    d2rVfxRenderer = d2rSvcForVfx.getVfxRenderer(renderer)
    if (d2rVfxRenderer !== null) {
      const vfxCfg = d2rSvcForVfx.getConfig()
      d2rVfxLightsEnabled = vfxCfg.lightsEnabled
      d2rVfxRenderer.setGraphicsQuality?.(ctx.graphicsQuality ?? 'high', ctx.vfxBudget)
      d2rVfxRenderer.beginFrame()
      d2rVfxLights = d2rVfxRenderer.stepAndCollectLights(
        vfxEntities,
        nowMs,
        vfxCfg,
        renderCamX,
        renderCamY,
        levelView?.isoOriginX ?? 0,
        levelView?.isoOriginY ?? 0,
      )
    }
    scratchVfxEntities.length = 0
  }
  out.renderer = d2rVfxRenderer
  out.hiddenVfxKeys = hiddenVfxKeys
  out.lights = d2rVfxLights
  out.lightsEnabled = d2rVfxLightsEnabled
}
