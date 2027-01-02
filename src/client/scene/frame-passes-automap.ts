import type { AutomapCell } from '../../common/formats/automap-table.ts'
import { isTownLevel } from '../../common/world/scene-population.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import { getTblLang, lookupTbl } from '../i18n/lang.ts'
import type { SpriteRenderer } from '../render/renderer.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type {
  AutomapEntityMarker,
  AutomapPortalDescriptor,
  AutomapShrineDescriptor,
  AutomapStashDescriptor,
  Minimap,
  MinimapLevel,
} from '../ui/minimap.ts'
import type { LevelView } from '../map/level-view.ts'
import type { SceneFrameSnapshot } from '../view/scene-source.ts'
import {
  buildAutomapShrineDescriptor,
  classifyAutomapMonsterMarker,
  syncDynamicAutomapObjectCells113c,
} from './automap-markers.ts'
import type { SceneSourceRenderContext } from './scene-context.ts'

const DEFAULT_RADAR_CONFIG: { readonly automapShowMonsters: boolean; readonly automapShowShrines: boolean; readonly automapShowWaypoints?: boolean } = Object.freeze({ automapShowMonsters: false, automapShowShrines: false })
const scratchPartyMemberIds = new Set<number>()
const scratchPlayerNamesById = new Map<number, string>()
const scratchAutomapEntities: AutomapEntityMarker[] = []
const scratchAutomapShrines: AutomapShrineDescriptor[] = []
const scratchAutomapPortals: AutomapPortalDescriptor[] = []
const scratchAutomapStashes: AutomapStashDescriptor[] = []

export function renderSceneAutomapPass(
  ctx: SceneSourceRenderContext,
  hudManager: HudManager | null,
  snapshot: SceneFrameSnapshot,
  levelView: LevelView | null,
  renderer: SpriteRenderer,
  effectivePlayerWorld: { readonly x: number; readonly y: number },
  camX: number,
  camY: number,
): void {
  if (ctx.minimap && ctx.automapView) {
    const mode = ctx.automapView.getMode()
    const minimapWithLastMode = ctx.minimap as Minimap & {
      __lastAutomapRevealMode?: string
    }
    const automapWithToggle = ctx.automapView as AutomapView & {
      consumeVisibilityToggleRequest?: () => boolean
      consumeCloseRequest?: () => boolean
    }
    if (typeof automapWithToggle.consumeCloseRequest === 'function') {
      if (automapWithToggle.consumeCloseRequest()) {
        ctx.minimap.visible = false
      }
    }
    if (typeof automapWithToggle.consumeVisibilityToggleRequest === 'function') {
      if (automapWithToggle.consumeVisibilityToggleRequest()) {
        ctx.minimap.cycleDisplayMode()
      }
    }
    const prevRevealMode = minimapWithLastMode.__lastAutomapRevealMode
    if (prevRevealMode !== mode) {
      minimapWithLastMode.__lastAutomapRevealMode = mode
      if ((mode === 'level' || mode === 'act') && prevRevealMode !== undefined) {
        ctx.minimap.visible = true
      }
    }

    if (ctx.minimap.visible) {
      if (levelView && levelView.areaId > 0) {
        ctx.automapView.syncActiveLevel(levelView.areaId, levelView)
      } else if (snapshot.levelId > 0 && ctx.automapView.getCurrentAreaId() !== snapshot.levelId) {
        ctx.automapView.syncActiveLevel(snapshot.levelId)
      }
      const baseMinimapLevel = ctx.automapView.buildMinimapLevel(
        undefined,
        levelView?.areaId ?? snapshot.levelId,
      )
      const effectiveOriginX = levelView?.isoOriginX ?? baseMinimapLevel.originX ?? 0
      const effectiveOriginY = levelView?.isoOriginY ?? baseMinimapLevel.originY ?? 0
      const effectivePreRevealTown =
        Boolean(baseMinimapLevel.preRevealTown) ||
        isTownLevel(snapshot.levelId) ||
        mode === 'level' ||
        mode === 'act'
      const effectiveAutomap = baseMinimapLevel.automap
      // `u.subX`/`u.subY` on `snapshot.entities.unitDrawables` are already normalized to
      // level-local sub-tiles by `cullAndNormalizeUnitsToPaddedView` (do not re-subtract subOrigin).
      syncDynamicAutomapObjectCells113c(
        snapshot.entities.unitDrawables,
        snapshot.levelId,
        effectiveAutomap.objects as AutomapCell[],
        (cells) => ctx.minimap?.invalidateSpatialIndex(cells),
      )
      const effectiveMinimapLevel: MinimapLevel =
        (baseMinimapLevel.originX ?? 0) === effectiveOriginX &&
        (baseMinimapLevel.originY ?? 0) === effectiveOriginY &&
        Boolean(baseMinimapLevel.preRevealTown) === effectivePreRevealTown &&
        effectiveAutomap === baseMinimapLevel.automap
          ? baseMinimapLevel
          : {
              ...baseMinimapLevel,
              originX: effectiveOriginX,
              originY: effectiveOriginY,
              preRevealTown: effectivePreRevealTown,
              automap: effectiveAutomap,
            }
      const localSub = snapshot.playerLocalSubTile
      const playerCellX = Math.floor(localSub.x / 5)
      const playerCellY = Math.floor(localSub.y / 5)
      ctx.minimap.reveal(
        effectiveMinimapLevel,
        playerCellX,
        playerCellY,
        effectivePlayerWorld.x,
        effectivePlayerWorld.y,
        false,
      )

      const isEn = getTblLang() === 'ENG'
      const radar =
        typeof ctx.automapView.getRadarConfig === 'function'
          ? ctx.automapView.getRadarConfig()
          : DEFAULT_RADAR_CONFIG
      const highlightWaypoints =
        typeof ctx.automapView.getShowWaypoints === 'function'
          ? ctx.automapView.getShowWaypoints()
          : Boolean(radar.automapShowWaypoints)
      let localPlayerId: number | undefined
      let localPlayerDead = Boolean(hudManager?.isDead)
      let localPlayerHasBodyState = false
      const partyMemberIds = scratchPartyMemberIds
      if (partyMemberIds.size > 0) partyMemberIds.clear()
      const playerNamesById = scratchPlayerNamesById
      if (playerNamesById.size > 0) playerNamesById.clear()
      for (const u of snapshot.entities.unitDrawables) {
        if (u.unitKind === 'player') {
          if (u.name) playerNamesById.set(u.unitId, u.name)
          if (u.isPartyMember) partyMemberIds.add(u.unitId)
          if (u.isLocalPlayer) {
            localPlayerId = u.unitId
            if (u.mode === 0 || u.mode === 17 || ((u.flags ?? 0) & 0x10000) !== 0) {
              localPlayerDead = true
            }
            if (u.states instanceof Set ? u.states.has(7) : Array.isArray(u.states) ? u.states.includes(7) : false) {
              localPlayerHasBodyState = true
            }
          }
        }
      }
      const automapEntities = scratchAutomapEntities
      automapEntities.length = 0
      const automapShrines = scratchAutomapShrines
      automapShrines.length = 0
      const automapPortals = scratchAutomapPortals
      automapPortals.length = 0
      const automapStashes = scratchAutomapStashes
      automapStashes.length = 0
      // Miniature portal marker art: frame 0 of the looping Town Portal sprite (`town_portal_on_hd`).
      const portalIconArt = ctx.overlayArtMap?.get('town_portal_on_hd')
      const portalIconFrame = portalIconArt?.frames[0]?.[0]
      for (const u of snapshot.entities.unitDrawables) {
        if (u.unitKind === 'monster') {
          const marker = classifyAutomapMonsterMarker(
            u,
            radar.automapShowMonsters,
            isEn,
            localPlayerId,
            partyMemberIds,
            playerNamesById,
          )
          if (marker) {
            automapEntities.push(marker)
          }
        } else if (u.unitKind === 'object') {
          if (u.classId === 59 || u.classId === 60) {
            // Label follows the active string-table language (`ENG` -> `name`, `CHI` -> `nameZh`),
            // matching the hovered world label of the same portal.
            const portalLabel = isEn ? u.name || u.nameZh : u.nameZh || u.name
            automapPortals.push({
              x: u.worldX,
              y: u.worldY,
              active: true,
              kind: u.classId === 60 ? 'red' : 'blue',
              ...(portalLabel ? { label: portalLabel } : {}),
              ...(portalIconArt && portalIconFrame
                ? { iconAtlas: portalIconArt.handle, iconFrame: portalIconFrame }
                : {}),
            })
          } else if (u.classId === 267) {
            // D2Client.dll 0x6FB11ACA..0x6FB11B29: Stash (0x10B) passes TBL 0xCF3 ("Stash").
            const stashLabel = lookupTbl('string#3315', isEn ? 'ENG' : 'CHI') ?? (isEn ? 'Stash' : '儲藏箱')
            automapStashes.push({
              x: u.worldX,
              y: u.worldY,
              label: stashLabel,
            })
          } else if (radar.automapShowShrines) {
            const shrineDesc = buildAutomapShrineDescriptor(u, isEn, ctx.overlayArtMap)
            if (shrineDesc) {
              automapShrines.push(shrineDesc)
            }
          }
        } else if (u.unitKind === 'player' && !u.isLocalPlayer) {
          const isDeadPlr = u.isCorpse || u.mode === 0 || u.mode === 17 || ((u.flags ?? 0) & 0x10000) !== 0
          if (isDeadPlr) {
            // D2Client.dll 0x6FB116EA..0x6FB11714 & 0x6FB11A25: only local player's own corpse (or matching owner GUID) is shown.
            if (
              u.mode === 17 &&
              localPlayerId !== undefined &&
              u.corpseOwnerId !== undefined &&
              u.corpseOwnerId === localPlayerId
            ) {
              automapEntities.push({
                x: u.worldX,
                y: u.worldY,
                kind: 'corpse',
                ...(u.name !== undefined ? { name: u.name } : {}),
              })
            }
          } else {
            automapEntities.push({
              x: u.worldX,
              y: u.worldY,
              kind: u.isPartyMember && !u.isHostile ? 'party' : 'nonPartyPlayer',
              ...(u.name !== undefined ? { name: u.name } : {}),
            })
          }
        }
      }
      ctx.minimap.draw(
        renderer,
        effectiveMinimapLevel,
        playerCellX,
        playerCellY,
        { x: camX, y: camY, zoom: 1 },
        {
          width: snapshot.viewportProfile.width,
          height: snapshot.viewportProfile.height,
        },
        {
          playerWorldX: effectivePlayerWorld.x,
          playerWorldY: effectivePlayerWorld.y,
          playerScreenX: effectivePlayerWorld.x - camX + snapshot.viewportProfile.width / 2,
          playerScreenY: effectivePlayerWorld.y - camY + snapshot.viewportProfile.height / 2,
          leftPanelOpen: Boolean(hudManager && hudManager.leftPanel !== 'none'),
          rightPanelOpen: Boolean(hudManager && hudManager.rightPanel !== 'none'),
          entities: automapEntities,
          portals: automapPortals,
          ...(automapStashes.length > 0 ? { stashes: automapStashes } : {}),
          ...(automapShrines.length > 0 ? { shrines: automapShrines } : {}),
          ...(highlightWaypoints ? { highlightWaypoints: true } : {}),
          autoMapPos: hudManager?.autoMapPos ?? ctx.minimap.autoMapPos,
          portraitState: hudManager ? (hudManager.portraitDisplayMode113c ?? (hudManager.showPartyPortraits ? 0 : 2)) : 0,
          playerDead: localPlayerDead,
          playerHasBodyState: localPlayerHasBodyState,
          levelId: snapshot.levelId,
        },
      )
    } else {
      if (ctx.minimap.lastRenderStats.warpLabels.length > 0) {
        ctx.minimap.lastRenderStats.warpLabels = []
      }
      if (ctx.minimap.lastRenderStats.entityLabels.length > 0) {
        ctx.minimap.lastRenderStats.entityLabels = []
      }
      ctx.minimap.lastRenderStats.hudText = null
    }
  }
}
