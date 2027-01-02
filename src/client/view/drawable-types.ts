import type { StatListReaderLike } from '../../common/units/char-anim-speed.ts'
import type { SorceressAppearanceSpec } from '../../common/units/char-appearance.ts'
import type { UnitKind } from '../../netproto/index.ts'
import type { LightEmitterInput, PointLightInput } from '../scene/lighting-presets.ts'
import type { UnitCastState } from '../world/client-unit.ts'
import type { RenderableObjectLight } from '../world/object-light.ts'

export type { LightEmitterInput, PointLightInput } from '../scene/lighting-presets.ts'

export type DrawableBlendMode =
  | 'normal'
  | 'additive'
  | 'trans25'
  | 'trans50'
  | 'trans75'
  | 'modulate'
  | 'burn'
  | 'transhighlight'
  | 'highlight'

export type SceneUnitKind = UnitKind | 'warp'

/**
 * One overlay of a unit. Its light (if any) is not an input: it is the compiled overlay.bin row of `token`
 * (InitRadius → Radius and Red/Green/Blue, created by 0x6fb1b4ca), see {@link buildSceneDrawables}.
 */
export interface UnitOverlayState {
  readonly overlayId: number
  readonly token?: string | undefined
  readonly frame?: number | undefined
  readonly totalFrames?: number | undefined
  readonly blendMode?: DrawableBlendMode | number | undefined
  readonly xOffset?: number | undefined
  readonly yOffset?: number | undefined
  readonly preDraw?: boolean | undefined
  readonly loop?: boolean | undefined
}

/**
 * Structural unit input compatible with both `UnitSnapshot` (from `src/netproto`)
 * and `ClientUnit` (from `src/client/world/unit-table.ts`).
 */
export interface UnitHitBox {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export interface RenderableUnitInput {
  readonly kind: SceneUnitKind
  readonly id: number
  readonly unitId?: number | undefined
  readonly classId: number
  readonly areaId?: number | undefined
  /** Sub-tile coordinates (may be fractional when interpolated by MotionPredictor). */
  readonly x: number
  readonly y: number
  readonly lightX?: number | undefined
  readonly lightY?: number | undefined
  /** Target sub-tile for moving units / missiles. */
  readonly targetX?: number | undefined
  readonly targetY?: number | undefined
  /** Spawn origin sub-tile for missiles (used by radial VFX such as D2R Nova). */
  readonly originX?: number | undefined
  readonly originY?: number | undefined
  readonly mode?: number | undefined
  /**
   * Facing. Players, monsters, objects and items: a dir64 (`common/units/direction.ts`), kept
   * by the motion layer; 0 (south) when absent. Missiles: the 16-direction index or dir64 used when no
   * target is given.
   */
  readonly direction?: number | undefined
  readonly frame?: number | undefined
  readonly totalFrames?: number | undefined
  readonly loopAnim?: boolean | undefined
  readonly missileKey?: string | undefined
  readonly vx?: number | undefined
  readonly vy?: number | undefined
  readonly altitude?: number | undefined
  /** Missiles: path direction pinned by PATH_SetDirection + #10520(path, 0); draw `direction`, not the heading. */
  readonly fixedDirection?: boolean | undefined
  readonly ageTicks?: number | undefined
  readonly maxTicks?: number | undefined
  readonly lifePct?: number | undefined
  readonly name?: string | undefined
  readonly nameZh?: string | undefined
  readonly code?: string | undefined
  readonly itemQuality?: number | undefined
  readonly itemColor?: string | undefined
  readonly goldAmount?: number | undefined
  readonly ethereal?: boolean | undefined
  readonly sockets?: number | undefined
  readonly token?: string | undefined
  readonly equipmentAppearance?: SorceressAppearanceSpec | undefined
  readonly appearanceKey?: string | undefined
  /** Paper-doll selection key for mesh skins (`encodeMeshPaperdollSelection`), when equipment is known. */
  readonly meshPaperdoll?: string | undefined
  readonly overlays?: readonly UnitOverlayState[] | undefined
  readonly states?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
  readonly isHovered?: boolean | undefined
  readonly isCorpse?: boolean | undefined
  /** True when the monster shattered (STATE_FREEZE / shatter_on_death) or exploded (goboom / suicideminion_explode). */
  readonly corpseSuppressed?: boolean | undefined
  /** True when D2Client UNITFLAG_DONOTDRAW (0x40000) is set (e.g. mephistodonotdraw MissCltHitFunc[34] 0x6FB607E0, nihlithak1). */
  readonly clientNoDraw?: boolean | undefined
  /** Skills.txt id of the skill that created a missile unit, when known (forwarded to replacement VFX). */
  readonly sourceSkillId?: number | undefined
  /** Attached state flags (`[gfx+0x30]+0x00`, `0x6FB22970`/`0x6FB22930`: bit `0x10` = `STATE_ATTACHED`). */
  readonly attachedFlags?: number | undefined
  /** Attached state 3D render offset (`[gfx+0x30]+0x04..+0x0C`, cleared by `0x6FB22930`). */
  readonly attachedOffset?: { readonly x: number; readonly y: number; readonly z: number } | undefined
  readonly quality?: number | undefined
  readonly isLocalPlayer?: boolean | undefined
  readonly hpRatio?: number | undefined
  readonly isChampion?: boolean | undefined
  readonly isUnique?: boolean | undefined
  readonly isSuperUnique?: boolean | undefined
  readonly superUniqueId?: number | undefined
  readonly warpId?: number | undefined
  readonly toLevelId?: number | undefined
  readonly radiusX?: number | undefined
  readonly radiusY?: number | undefined
  readonly itemCode?: string | undefined
  readonly flippyFile?: string | undefined
  readonly invFile?: string | undefined
  readonly invtransform?: string | undefined
  readonly castState?: UnitCastState | undefined
  /** Active skill sequence mode (`D2Common.#10175`, `[unit+0x40]`). */
  readonly activeSeqMode?: number | undefined
  readonly lastSkillId?: number | undefined
  readonly animMode?: string | undefined
  readonly animStartedAtMs?: number | undefined
  readonly animStepSpeed256?: number | undefined
  readonly animEffRate?: number | undefined
  /**
   * Objects: the light the object currently carries (unit+0x64 after SetObjectLight 0x6fad4920 and LightUpdate
   * 0x6fb59b50 easing; see `world/object-light.ts`), or absent when it has none. Nothing else makes an object light.
   */
  readonly objectPointLight?: RenderableObjectLight | undefined
  /** Complete STAT_VELOCITYPERCENT (67) total as tracked for the unit (locomotion anim scaling). */
  readonly velocityPercent?: number | undefined
  /**
   * Objects: identity of the object's light allocation (the #827 `ClientUnit.objectLight` object). A new identity is
   * SetObjectLight's Free + CreateLight, which re-creates the type-2 record at the head of the light list.
   */
  readonly objectLightAllocation?: object | undefined
  /** Monsters: dynamic unit light allocated by MonUMod 3 (0x6fad0510) / ChangeClass (0x6fafd610). */
  readonly monsterLight?: { readonly radius: number; readonly r: number; readonly g: number; readonly b: number } | undefined
  /** Monsters: max light radius from equipped component items (D2Common #11077, used by 0x6fac8bc0). */
  readonly componentLightRadius?: number | undefined
  /** Unit 64-bit RNG seed (used by MonUMod 3 fallback and missile flicker 0x6fb60df0). */
  readonly seed?: { lo: number; hi: number } | undefined
  /** Monsters: MonUMod ids of the 0xAC packet (up to 9, zero-terminated and trimmed); drives the umod-3 light. */
  readonly bossMods?: readonly number[] | undefined
  /** Monsters: S2C 0xAC component bytes (HD..S8), selecting per-unit MonStats2 variants such as Skeletal Mage hands. */
  readonly compVariants?: readonly number[] | undefined
  /**
   * Missiles: radius set by an immediate SetRadius right after the missile's CreateLight (the meteor-centre client hit
   * spawns its light missile and calls SetRadius(12), 0x6fb66702). Absent → Missiles.txt `Light`.
   */
  readonly missileLightRadius?: number | undefined
  /** Missiles: post-create dynamic light attached to `pMissile+0x64` (e.g. `SKILLS_CltDo30_Curse` `0x6FB78C49`). */
  readonly missileLight?:
    | {
        readonly radius: number
        readonly targetRadius: number
        readonly red: number
        readonly green: number
        readonly blue: number
        readonly requiresHighQuality?: boolean | undefined
      }
    | undefined
  /** Missiles: created with param flag 0x4000, so 0x6FB630F0 made no light for it (0x6FB6365B `test ah,0x40`). */
  readonly missileNoLight?: boolean | undefined
  /** Missiles: `D2Client.dll 0x6FB63535` / `0x6FB6186D` (`dwFlagsEx & 0x40000` while `elapsed <= InitSteps`). */
  readonly clientInitStepsFlag?: boolean | undefined
  /** All units: 3D trajectory projected screen X/Y pixel offsets (`D2Client.dll 0x6FB781EC..0x6FB78202 -> D2Common.#10132`). */
  readonly trajScreenOffsetX?: number | undefined
  readonly trajScreenOffsetY?: number | undefined
  readonly portalOwnerName?: string | undefined
  readonly portalAreaId?: number | undefined
  readonly isPartyMember?: boolean | undefined
  /** `D2Client.dll 0x6FB11490` / `0x6FB70450`: mutual/outgoing hostility with local player. */
  readonly isHostile?: boolean | undefined
  /** `D2Client.dll 0x6FB116F8`: player corpse owner GUID (`D2Common.#11134`). */
  readonly corpseOwnerId?: number | undefined
  /** Stat 89 item_lightradius of the player: radius 13 + v, ≤ 0 → unchanged (0x6fac8bc0). */
  readonly playerLightRadiusBonus?: number | undefined
  /** Stat 90 item_lightcolor of the player: 0 → white, else 0xRRGGBB (0x6fac89a0). */
  readonly playerLightColor?: number | undefined
  /** Unit stats accessor for resolving stats on remote players if bonus is not precalculated. */
  readonly stats?: StatListReaderLike | ReadonlyMap<number, number> | Record<number, number> | undefined
  readonly hitBox?: UnitHitBox | undefined
  readonly isSel?: boolean | undefined
  readonly noSel?: boolean | undefined
  readonly corpseSel?: boolean | undefined
  readonly paletteRow?: number | undefined
  /** Monsters: create-time palette index (gfx+0x38, `ClientUnit.paletteIndex`). */
  readonly paletteIndex?: number | undefined
  readonly sync?: number | boolean | undefined
  readonly isNpc?: boolean | undefined
  readonly wantsInteract?: boolean | undefined
  readonly interactType?: number | undefined
  readonly shrineType?: number | undefined
  readonly flags?: number | undefined
  readonly ownerType?: string | undefined
  readonly ownerId?: number | undefined
  readonly objectToken?: string | undefined
  readonly subtileX?: number | undefined
  readonly subtileY?: number | undefined
  readonly activeStates?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
  readonly overheadText?: string | undefined
  readonly overheadColor?: number | undefined
  readonly isFaded?: boolean | undefined
  readonly hasInvisState?: boolean | undefined
  readonly chargeCounts?: ReadonlyMap<number, number> | Record<number, number> | undefined
  readonly maulCharges?: number | undefined
  readonly maulMaxCharges?: number | undefined
  readonly feralRageCharges?: number | undefined
  readonly feralRageMaxCharges?: number | undefined
}

export type RenderableUnit = RenderableUnitInput

export interface SceneUnitDrawable {
  readonly drawableKind: 'unit'
  readonly unitKind: SceneUnitKind
  readonly id: number
  readonly unitId: number
  readonly classId: number
  readonly token: string
  readonly code?: string | undefined
  readonly itemQuality?: number | undefined
  readonly itemColor?: string | undefined
  readonly goldAmount?: number | undefined
  readonly ethereal?: boolean | undefined
  readonly sockets?: number | undefined
  readonly mode: number
  /** Facing as a dir64; the renderer picks the clip direction with `dir64ToClipDirection`. */
  readonly direction: number
  readonly frame: number
  readonly subX: number
  readonly subY: number
  readonly lightSubX?: number | undefined
  readonly lightSubY?: number | undefined
  readonly worldX: number
  readonly worldY: number
  readonly originWorldX?: number | undefined
  readonly originWorldY?: number | undefined
  readonly sortY: number
  readonly altitude?: number | undefined
  readonly blendMode: DrawableBlendMode
  readonly lifePct: number
  readonly name: string | undefined
  readonly nameZh?: string | undefined
  readonly isHovered: boolean
  readonly isCorpse: boolean
  readonly tintColor: readonly [number, number, number] | null
  readonly equipmentAppearance?: SorceressAppearanceSpec | undefined
  readonly appearanceKey?: string | undefined
  /** Paper-doll selection key for mesh skins (`encodeMeshPaperdollSelection`), when equipment is known. */
  readonly meshPaperdoll?: string | undefined
  readonly overlays: readonly SceneOverlayDrawable[]
  readonly warpId?: number | undefined
  readonly toLevelId?: number | undefined
  readonly radiusX?: number | undefined
  readonly radiusY?: number | undefined
  readonly itemCode?: string | undefined
  readonly flippyFile?: string | undefined
  readonly invFile?: string | undefined
  readonly invtransform?: string | undefined
  readonly castState?: UnitCastState | undefined
  /** Active skill sequence mode (`D2Common.#10175`, `[unit+0x40]`). */
  readonly activeSeqMode?: number | undefined
  readonly lastSkillId?: number | undefined
  readonly animMode?: string | undefined
  readonly animStartedAtMs?: number | undefined
  readonly animStepSpeed256?: number | undefined
  readonly animEffRate?: number | undefined
  /** Complete STAT_VELOCITYPERCENT (67) total as tracked for the unit (locomotion anim scaling). */
  readonly velocityPercent?: number | undefined
  /** Monsters: S2C 0xAC component bytes (see `RenderableUnitInput.compVariants`). */
  readonly compVariants?: readonly number[] | undefined
  readonly isLocalPlayer?: boolean | undefined
  readonly portalOwnerName?: string | undefined
  readonly portalAreaId?: number | undefined
  readonly isPartyMember?: boolean | undefined
  /** `D2Client.dll 0x6FB11490` / `0x6FB70450`: mutual/outgoing hostility with local player. */
  readonly isHostile?: boolean | undefined
  /** `D2Client.dll 0x6FB116F8`: player corpse owner GUID (`D2Common.#11134`). */
  readonly corpseOwnerId?: number | undefined
  readonly hitBox?: UnitHitBox | undefined
  readonly isSel?: boolean | undefined
  readonly noSel?: boolean | undefined
  readonly corpseSel?: boolean | undefined
  readonly paletteRow?: number | undefined
  readonly sync?: number | boolean | undefined
  readonly isNpc?: boolean | undefined
  readonly wantsInteract?: boolean | undefined
  readonly interactType?: number | undefined
  readonly shrineType?: number | undefined
  readonly flags?: number | undefined
  readonly isChampion?: boolean | undefined
  readonly isUnique?: boolean | undefined
  readonly isSuperUnique?: boolean | undefined
  readonly superUniqueId?: number | undefined
  readonly ownerType?: string | undefined
  readonly ownerId?: number | undefined
  readonly overheadText?: string | undefined
  readonly overheadColor?: number | undefined
  readonly isFaded?: boolean | undefined
  readonly hasInvisState?: boolean | undefined
  readonly states?: ReadonlySet<number> | readonly number[] | Iterable<number> | undefined
  readonly chargeCounts?: ReadonlyMap<number, number> | Record<number, number> | undefined
  readonly maulCharges?: number | undefined
  readonly maulMaxCharges?: number | undefined
  readonly feralRageCharges?: number | undefined
  readonly feralRageMaxCharges?: number | undefined
}

export interface SceneMissileDrawable {
  readonly drawableKind: 'missile'
  readonly unitId: number
  readonly missileClassId: number
  readonly missileKey: string
  /** Skills.txt id of the skill that created the missile (`pMissile` owner skill), when known. */
  readonly sourceSkillId?: number | undefined
  readonly celFile: string
  readonly direction: number
  /** True unpermuted 0..63 isometric direction (before DCC quantization) for 3D VFX orientation. */
  readonly dir64?: number | undefined
  readonly frame: number
  readonly totalFrames?: number | undefined
  readonly loopAnim?: boolean | undefined
  readonly vx?: number | undefined
  readonly vy?: number | undefined
  readonly altitude?: number | undefined
  readonly subX: number
  readonly subY: number
  readonly lightSubX?: number | undefined
  readonly lightSubY?: number | undefined
  /**
   * 1.13c path (DrawGrid cell) sub-tile when it differs from the projected draw position `subX/subY`: the Meteor
   * family's `meteor`/`meteortail` are spawned AT the target sub-tile and only their screen projection is offset by
   * `UNIT_Set3DTrajectory` (0x6FB77E30, xOffset/zOffset), so DrawGrid buckets them into the target cell (#1340).
   * Absent = the path position is `subX/subY`.
   */
  readonly pathSubX?: number | undefined
  readonly pathSubY?: number | undefined
  readonly worldX: number
  readonly worldY: number
  readonly originWorldX?: number | undefined
  readonly originWorldY?: number | undefined
  readonly sortY: number
  readonly blendMode: DrawableBlendMode
  readonly trans: number
  /** True when missile `dwFlags & 0x10000` (`UNITFLAG_DEAD` ground-layer draw: CltDo[2] blood/dirt, CltDo[48] crack). */
  readonly groundLayer?: boolean | undefined
  /** Raw `UnitAny.dwFlags` (e.g. `0x20` = `UNITFLAG_NOSHADOW`, `0x100000` = `UNITFLAG_DRAWUNDER`). */
  readonly flags?: number | undefined
  /** Radius of the missile's light in sub-tiles (Missiles.txt `Light` or the SetRadius override); 0 = no light. */
  readonly lightRadius: number
  /** Missiles.txt Red/Green/Blue of the light. */
  readonly lightColor: readonly [number, number, number]
}

export interface SceneOverlayDrawable {
  readonly drawableKind: 'overlay'
  readonly ownerUnitId: number
  readonly overlayId: number
  readonly token: string
  readonly frame: number
  readonly totalFrames: number
  readonly loop?: boolean | undefined
  readonly preDraw?: boolean | undefined
  readonly isAura?: boolean | undefined
  readonly ownerDir64?: number | undefined
  /** Non-zero `Overlay.txt` `LoopWaitTime` (ms) so 3D VFX bridge preserves instance across loop-wait gaps. */
  readonly loopWaitMs?: number | undefined
  readonly attachedDrawUnder?: boolean | undefined
  readonly xOffset?: number | undefined
  readonly subX?: number | undefined
  readonly subY?: number | undefined
  readonly worldX: number
  readonly worldY: number
  readonly originWorldX?: number | undefined
  readonly originWorldY?: number | undefined
  readonly sortY: number
  readonly blendMode: DrawableBlendMode
}

export type SceneEntityDrawable =
  | SceneUnitDrawable
  | SceneMissileDrawable
  | SceneOverlayDrawable

export interface OverlayMeta {
  readonly overlayId: number
  readonly token: string
  readonly totalFrames: number
  readonly yOffset: number
}

export interface StateColorShift {
  readonly stateId: number
  readonly priority: number
  readonly colorShift: number
  readonly lightRgb: readonly [number, number, number]
  readonly paletteRow: number
}

export interface BuildSceneDrawablesResult {
  readonly unitDrawables: readonly SceneUnitDrawable[]
  readonly missileDrawables: readonly SceneMissileDrawable[]
  readonly overlayDrawables: readonly SceneOverlayDrawable[]
  readonly sortedDrawables: readonly SceneEntityDrawable[]
  /** Object lights (#827) at their sub-tile: the scene's object-light snapshot. */
  readonly pointLights: readonly PointLightInput[]
  /**
   * Every light record the scene's units own this frame (SPEC #830 §6), in scene order: monsters, other players,
   * missiles, objects and overlays. The local player's own light is added by the lighting pass.
   */
  readonly lightEmitters: readonly LightEmitterInput[]
}

/**
 * Optional legacy / prototype-accessor fields accepted alongside `RenderableUnitInput`
 * and `UnitSnapshot` inside `buildSceneDrawables`.
 */
export interface LegacyRawUnitFields {
  readonly id?: number | undefined
  readonly unitId?: number | undefined
  readonly unitType?: number | string | undefined
  readonly classId?: number | undefined
  readonly equipmentAppearance?: SorceressAppearanceSpec | undefined
  readonly isLocalPlayer?: boolean | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly subtileX?: number | undefined
  readonly subtileY?: number | undefined
  readonly hasStates?: boolean | undefined
  readonly states?: RenderableUnitInput['states']
  readonly hasStats?: boolean | undefined
  readonly stats?: RenderableUnitInput['stats']
  readonly overheadText?: string | undefined
  readonly castState?: UnitCastState | undefined
  readonly modeUntilMs?: number | undefined
  readonly objectLight?: RenderableObjectLight | null | undefined
  readonly clientInitStepsFlag?: boolean | undefined
  readonly clientNoDraw?: boolean | undefined
  readonly originX?: number | undefined
  readonly originY?: number | undefined
  readonly sourceSkillId?: number | undefined
  readonly flags?: number | undefined
  readonly wantsInteract?: boolean | undefined
  readonly activeStates?: Iterable<number> | undefined
  readonly modeStartedAtMs?: number | undefined
  readonly animStepSpeed256?: number | undefined
  readonly animEffRate?: number | undefined
  readonly velocityPercent?: number | undefined
  readonly isFaded?: boolean | undefined
  readonly lastSkillId?: number | undefined
  readonly corpseSuppressed?: boolean | undefined
}
