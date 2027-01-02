import type { PlayerClassToken, SorceressLayerCompositor } from '../../common/units/char-appearance.ts'
import type { AutomapView } from '../automap/automap-view.ts'
import type { AtlasFrame } from '../render/atlas.ts'
import type { CharacterSkinService } from '../render/character-skin-cache.ts'
import type { D2rVfxService } from '../render/d2r-vfx/d2r-vfx-service.ts'
import type { LoadedMonsterArt } from '../render/monster-art.ts'
import type { AtlasHandle, SpriteRenderer } from '../render/renderer.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { Minimap } from '../ui/minimap.ts'
import type { SceneFrameSnapshot, SceneSource } from '../view/scene-source.ts'
import type {
  PointLightInput,
  SceneEntityDrawable,
  SceneMissileDrawable,
  SceneOverlayDrawable,
  SceneUnitDrawable,
} from '../view/unit-drawables.ts'
import type { ViewportProfile } from '../view/viewport-profile.ts'
import type { SceneWeatherPass } from '../weather/weather-render-pass.ts'
import type { SceneBackdropPass } from './backdrop-pass.ts'
import type { EntityArtCache, LoadedCharacter, LoadedObjectArt } from './entity-art-loader.ts'
import type { LightingPassTargets, LightingPreset } from './lighting-presets.ts'
import type { LoadedMissileArt, LoadedOverlayArt } from './missile-overlay-renderer.ts'
import type { PlayerPaperdollGpuCache } from './paperdoll-gpu-cache.ts'
import type { TileAtlasGpuCache } from './tile-atlas-gpu-cache.ts'

export interface SpriteOutlineDrawer {
  draw(
    renderer: SpriteRenderer,
    unitId: number,
    frame: AtlasFrame,
    atlas: AtlasHandle | undefined,
    x: number,
    y: number,
    nowMs?: number,
  ): void
}

export interface SceneSourceRenderContext {
  readonly source: SceneSource
  readonly lightingPreset: LightingPreset
  readonly lightingTargets?: LightingPassTargets | undefined
  readonly renderer?: SpriteRenderer | null | undefined
  readonly tileGpuCache?: TileAtlasGpuCache | null | undefined
  readonly paperdollGpuCache?: PlayerPaperdollGpuCache | null | undefined
  readonly sharedCompositorResolver?: ((token: PlayerClassToken) => SorceressLayerCompositor) | undefined
  readonly spriteOutlines?: SpriteOutlineDrawer | null | undefined
  readonly characterSkinService?: CharacterSkinService | null | undefined
  readonly d2rVfxService?: D2rVfxService | null | undefined
  readonly activePlayerUnitId?: number | undefined
  /** `D2Client.dll 0x6FB712D7`: `g_QuestAvail[1] != 0` (`S2C 0x5E` byte 1, Den of Evil availability). */
  readonly denQuestAvailable?: boolean | undefined
  readonly localPlayerClassToken?: PlayerClassToken | null | undefined
  readonly playerClassByUnitId?: ReadonlyMap<number, PlayerClassToken> | undefined
  readonly entityArtCache?: EntityArtCache | null | undefined
  readonly characterArt?: LoadedCharacter | null | undefined
  readonly characterArtByToken?: ReadonlyMap<string, LoadedCharacter> | undefined
  /**
   * On-demand loader for `char-<token>.r8` class packs. Called (fire-and-forget,
   * internally deduped) when a player unit or disguised summon renders without
   * its class pack in `characterArtByToken` yet.
   */
  readonly ensureCharacterArt?: ((token: string) => Promise<void>) | undefined
  /**
   * #954 retention signal: fired whenever a draw resolves a class pack from
   * `characterArtByToken`, so the owner can track live use and evict packs no
   * unit has needed for a while (multiplayer: present players stay MRU).
   */
  readonly noteCharacterArtUse?: ((token: string) => void) | undefined
  readonly monsterArtMap?: ReadonlyMap<string, LoadedMonsterArt> | undefined
  readonly objectArtMap?: ReadonlyMap<string, LoadedObjectArt> | undefined
  readonly missileArtMap?: ReadonlyMap<string, LoadedMissileArt> | undefined
  readonly overlayArtMap?: ReadonlyMap<string, LoadedOverlayArt> | undefined
  readonly itemsAtlasHandle?: AtlasHandle | undefined
  readonly minimap?: Minimap | null | undefined
  readonly automapView?: AutomapView | null | undefined
  readonly hudManager?: HudManager | null | undefined
  /** 1.13c weather: updated after the camera is set, drawn after the floors and after the roofs. */
  readonly weather?: SceneWeatherPass | null | undefined
  /**
   * 1.13c level backdrops (0x6fb3b110: Arcane Sanctuary starfield 0x6fb3ae00, Arreat Summit sky 0x6fb3a6c0), drawn
   * unlit right after the camera is set, before any wall or floor (#1537 / #1538).
   */
  readonly backdrop?: SceneBackdropPass | null | undefined
  /** Graphics quality preset: max decorative VFX drawn per frame (`selectVfxSkipSet`); absent / `Infinity` = no cap. */
  readonly vfxBudget?: number | undefined
  /** Active graphics quality tier propagated to D2R VFX `'auto'` budgets and mesh-skin supersampling. */
  readonly graphicsQuality?: 'high' | 'medium' | 'low' | undefined
  /** Graphics quality preset: max ground item labels per frame (`capGroundItemLabels`); absent / `Infinity` = no cap. */
  readonly groundLabelMax?: number | undefined
  readonly nowMs?: number | undefined
  /** Optional separate real-time clock for HUD rendering while world `nowMs` is frozen (`ctrl_pause`). */
  readonly hudNowMs?: number | undefined
  readonly onFrameSnapshot?: ((snapshot: SceneFrameSnapshot) => void) | undefined
}

/**
 * Optional legacy context fields accepted by `renderSceneSourceFrame` when invoked
 * directly with a synthetic test context instead of a `SceneSource`.
 */
export interface LegacySceneRenderContextFields {
  readonly hud?: HudManager | null | undefined
  readonly viewportProfile?: ViewportProfile | undefined
  readonly cameraX?: number | undefined
  readonly cameraY?: number | undefined
  readonly cameraTopLeft?: { readonly x: number; readonly y: number } | undefined
  readonly unitDrawables?: readonly SceneUnitDrawable[] | undefined
  readonly missileDrawables?: readonly SceneMissileDrawable[] | undefined
  readonly overlayDrawables?: readonly SceneOverlayDrawable[] | undefined
  readonly sortedDrawables?: readonly SceneEntityDrawable[] | undefined
  readonly pointLights?: readonly PointLightInput[] | undefined
  readonly hoveredUnit?: { readonly id?: number | undefined } | null | undefined
}
