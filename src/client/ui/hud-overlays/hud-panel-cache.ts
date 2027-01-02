/**
 * Offscreen `400×553` Canvas2D backing-store cache for the `char` and `inv` dock panels.
 *
 * Collapses repeated full-panel redraws (30+ `fillText` and 13+ `drawImage` calls per panel)
 * into a single `drawImage` blit during HUD repaints whenever panel inputs are unchanged.
 * Tooltips, overlays, and cursor items remain drawn directly outside the cached surfaces.
 */

import { getGlobalD2rUiAssetsService } from '../d2r-ui-service.ts'
import { withD2rHdSheetDrawImage } from '../d2r-hd-sheet.ts'
import type { HudContext } from '../hud-context.ts'
import {
  EQUIP_SLOTS_KEYS,
  hasAnyOwnKey,
  isUiItemEthereal,
  isUiItemUnidentified,
  type UiInventoryItem,
} from '../inventory.ts'
import type { InventoryPanelDrawAssets } from '../inventory/inventory-types.ts'

const PANEL_LOGICAL_WIDTH = 400
const PANEL_LOGICAL_HEIGHT = 553
const MAX_CACHE_EDGE_PX = 4096

export interface CharPanelLiveRuntime {
  hp: number
  maxHp: number
  mana: number
  maxMana: number
  stamina: number
  maxStamina: number
  leftSkillDmg: string
  rightSkillDmg: string
}

export interface CharPanelDrawAssets {
  borderLeftImg: HTMLImageElement | null
  charSheetImg: HTMLImageElement | null
  buySellBtnImg: HTMLImageElement | null
  levelBtnImg?: HTMLImageElement | null
  questLastImg?: HTMLImageElement | null
}

interface CachedPanelSurface {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D
  key: string | null
}

interface HudPanelCacheBundle {
  char: CachedPanelSurface | null | undefined
  inv: CachedPanelSurface | null | undefined
}

const cacheByHud = new WeakMap<HudContext, HudPanelCacheBundle>()
const objectIds = new WeakMap<object, number>()
let nextObjectId = 1

function objId(obj: object | null | undefined): number {
  if (!obj) return 0
  let id = objectIds.get(obj)
  if (id === undefined) {
    id = nextObjectId
    nextObjectId += 1
    objectIds.set(obj, id)
  }
  return id
}

function imgKey(img: HTMLImageElement | null | undefined): string {
  if (!img) return '0'
  const ready = img.complete === false ? 0 : 1
  const w = img.naturalWidth || img.width || 0
  const h = img.naturalHeight || img.height || 0
  return `${objId(img)}:${ready}:${w}x${h}`
}

function fontKey(hud: HudContext): string {
  const font = hud.font as HudContext['font'] & { getAct?: () => number }
  const act = typeof font.getAct === 'function' ? font.getAct() : 1
  return `${objId(hud.font)}:${hud.font.loaded ? 1 : 0}:${act}`
}

function getOrCreateSurface(
  hud: HudContext,
  kind: 'char' | 'inv',
): CachedPanelSurface | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null
  }
  let bundle = cacheByHud.get(hud)
  if (bundle === undefined) {
    bundle = { char: undefined, inv: undefined }
    cacheByHud.set(hud, bundle)
  }
  const existing = bundle[kind]
  if (existing !== undefined) return existing

  const canvas = document.createElement('canvas')
  if (!canvas) {
    bundle[kind] = null
    return null
  }
  const pctx = canvas.getContext('2d')
  if (
    !pctx ||
    typeof pctx.setTransform !== 'function' ||
    typeof pctx.clearRect !== 'function' ||
    typeof pctx.drawImage !== 'function'
  ) {
    bundle[kind] = null
    return null
  }
  const surface: CachedPanelSurface = { canvas, ctx: pctx, key: null }
  bundle[kind] = surface
  return surface
}

function tryBlitCachedPanel(
  hud: HudContext,
  kind: 'char' | 'inv',
  ctx: CanvasRenderingContext2D,
  originX: number,
  originY: number,
  scale: number,
  useHdUi: boolean,
  key: string,
  drawInto: (pctx: CanvasRenderingContext2D) => void,
): boolean {
  if (!Number.isFinite(scale) || scale <= 0) return false
  const pixelW = Math.ceil(PANEL_LOGICAL_WIDTH * scale)
  const pixelH = Math.ceil(PANEL_LOGICAL_HEIGHT * scale)
  if (pixelW <= 0 || pixelH <= 0 || pixelW > MAX_CACHE_EDGE_PX || pixelH > MAX_CACHE_EDGE_PX) {
    return false
  }
  const surface = getOrCreateSurface(hud, kind)
  if (surface === null) return false

  if (surface.canvas.width !== pixelW || surface.canvas.height !== pixelH) {
    surface.canvas.width = pixelW
    surface.canvas.height = pixelH
    surface.key = null
  }
  if (surface.key !== key) {
    surface.key = null
    const pctx = surface.ctx
    pctx.setTransform(1, 0, 0, 1, 0, 0)
    pctx.clearRect(0, 0, pixelW, pixelH)
    pctx.setTransform(
      scale,
      0,
      0,
      scale,
      originX === 0 ? 0 : -originX * scale,
      originY === 0 ? 0 : -originY * scale,
    )
    pctx.imageSmoothingEnabled = false
    withD2rHdSheetDrawImage(pctx, useHdUi, () => {
      drawInto(pctx)
    })
    surface.key = key
  }

  const prevSmooth = ctx.imageSmoothingEnabled
  ctx.imageSmoothingEnabled = false
  // Use `pixelW / scale` so fractional scales (e.g. 553 * 1.2 = 663.6 -> 664) blit 1:1 without row drop.
  ctx.drawImage(surface.canvas, originX, originY, pixelW / scale, pixelH / scale)
  ctx.imageSmoothingEnabled = prevSmooth
  return true
}

function buildCharPanelKey(
  hud: HudContext,
  live: CharPanelLiveRuntime,
  assets: CharPanelDrawAssets,
  scale: number,
  useHdUi: boolean,
  d2rUiRevision: number,
): string {
  const cs = hud.charSheet
  const a = cs.attrs
  return [
    scale,
    useHdUi ? 1 : 0,
    d2rUiRevision,
    hud.hudRevision,
    hud.worldPanels.gameExpansion === false ? 0 : 1,
    hud.lang,
    cs.lang,
    cs.classCode ?? '',
    fontKey(hud),
    imgKey(assets.borderLeftImg),
    imgKey(assets.charSheetImg),
    imgKey(assets.buySellBtnImg),
    imgKey(assets.levelBtnImg),
    imgKey(assets.questLastImg),
    Math.floor(live.hp),
    Math.floor(live.maxHp),
    Math.floor(live.mana),
    Math.floor(live.maxMana),
    Math.floor(live.stamina),
    Math.floor(live.maxStamina),
    hud.hotkeys.leftSkillId,
    hud.hotkeys.rightSkillId,
    live.leftSkillDmg,
    live.rightSkillDmg,
    a.name,
    a.classNameEn,
    a.classNameZh,
    a.level,
    a.xp,
    a.nextLevelXp,
    a.str,
    a.baseStr ?? '',
    a.strColor ?? '',
    a.dex,
    a.baseDex ?? '',
    a.dexColor ?? '',
    a.vit,
    a.baseVit ?? '',
    a.vitColor ?? '',
    a.ene,
    a.baseEne ?? '',
    a.eneColor ?? '',
    a.statPoints,
    a.leftSkillId ?? '',
    a.rightSkillId ?? '',
    a.leftSkillName ?? '',
    a.rightSkillName ?? '',
    a.leftSkillDmg ?? '',
    a.rightSkillDmg ?? '',
    a.leftSkillBlockEmpty === true ? 1 : 0,
    a.rightSkillBlockEmpty === true ? 1 : 0,
    a.leftSkillDmgTop ?? '',
    a.leftSkillDmgBottom ?? '',
    a.leftSkillDmgTopColor ?? '',
    a.leftSkillDmgBottomColor ?? '',
    a.leftSkillDmgColor ?? '',
    a.rightSkillDmgTop ?? '',
    a.rightSkillDmgBottom ?? '',
    a.rightSkillDmgTopColor ?? '',
    a.rightSkillDmgBottomColor ?? '',
    a.rightSkillDmgColor ?? '',
    a.leftARTop ?? '',
    a.leftARBottom ?? '',
    a.leftARColor ?? '',
    a.leftAttackRating ?? '',
    a.leftAR ?? '',
    a.rightARTop ?? '',
    a.rightARBottom ?? '',
    a.rightARColor ?? '',
    a.rightAttackRating ?? '',
    a.rightAR ?? '',
    a.attackRating,
    a.defense,
    a.defenseColor ?? '',
    a.maxStamina ?? '',
    a.maxStaminaColor ?? '',
    a.maxHp ?? '',
    a.maxHpColor ?? '',
    a.isDead === true ? 1 : 0,
    a.maxMana ?? '',
    a.maxManaColor ?? '',
    a.fireRes,
    a.maxFireRes ?? '',
    a.baseFireRes ?? '',
    a.fireResColor ?? '',
    a.coldRes,
    a.maxColdRes ?? '',
    a.baseColdRes ?? '',
    a.coldResColor ?? '',
    a.lightRes,
    a.maxLightRes ?? '',
    a.baseLightRes ?? '',
    a.lightResColor ?? '',
    a.poisRes,
    a.maxPoisonRes ?? '',
    a.basePoisonRes ?? '',
    a.poisResColor ?? '',
    cs.closeButton.frame(),
    cs.pressedStatKey ?? '',
    cs.advStatsBtnPressed ? 1 : 0,
    cs.showBasePlusBonusStats ? 1 : 0,
    cs.showAdvancedStatsButton ? 1 : 0,
    cs.touchBatchAllocEnabled ? 1 : 0,
  ].join('|')
}

function itemVisualKey(item: UiInventoryItem, isHovered: boolean): string | null {
  if (item.overlays && item.overlays.length > 0) return null
  const rec = item as UiInventoryItem & { rawFlags?: unknown; flags?: unknown }
  const rawFlags =
    typeof rec.rawFlags === 'number'
      ? rec.rawFlags
      : typeof rec.flags === 'number'
        ? rec.flags
        : typeof item.rawItem?.rawFlags === 'number'
          ? item.rawItem.rawFlags
          : 0
  const broken = (item.rawItem?.flags as { broken?: boolean } | undefined)?.broken === true ? 1 : 0
  const unid = isUiItemUnidentified(item) ? 1 : 0
  const eth = isUiItemEthereal(item) ? 1 : 0
  let key = `${objId(item)}:${item.id}:${item.code}:${item.invFile}:${item.baseInvFile ?? ''}:${item.quality}:${item.invWidth}x${item.invHeight}:${unid}${eth}${broken}:${item.isGambleMystery === true ? 1 : 0}:${rawFlags}:${item.invtransform ?? ''}`
  if (isHovered && (item.sockets ?? 0) > 0) {
    const sock = item.socketedItems
    key += `:s${item.sockets ?? 0}`
    if (sock && sock.length > 0) {
      for (let i = 0; i < sock.length; i += 1) {
        const si = sock[i]!
        if (si.overlays && si.overlays.length > 0) return null
        key += `,${objId(si)}:${si.code}:${si.invFile}:${si.invtransform ?? ''}`
      }
    }
  }
  return key
}

function buildInventoryPanelKey(
  hud: HudContext,
  assets: InventoryPanelDrawAssets,
  scale: number,
  useHdUi: boolean,
  d2rUiRevision: number,
): string | null {
  const inv = hud.inventory
  const hoveredObj = inv.hoveredItem?.item ?? null
  const pc = inv.playerContext
  const qf = inv.questFlags
  const globalD2r = getGlobalD2rUiAssetsService()
  const parts: (string | number)[] = [
    scale,
    useHdUi ? 1 : 0,
    d2rUiRevision,
    globalD2r ? (globalD2r.isItemIconsActive() ? 1 : 0) : 0,
    globalD2r ? globalD2r.getIconRevision() : 0,
    hud.hudRevision,
    hud.worldPanels.gameExpansion === false ? 0 : 1,
    hud.lang,
    inv.lang,
    fontKey(hud),
    imgKey(assets.borderRightImg),
    imgKey(assets.invSheetImg),
    inv.weaponSwapSet === 1 ? imgKey(assets.invTab0Img) : '',
    inv.weaponSwapSet === 1 ? imgKey(assets.invTab1Img) : '',
    imgKey(assets.buySellBtnImg),
    imgKey(assets.goldCoinBtnImg),
    hoveredObj !== null ? imgKey(assets.gemSocketImg) : '',
    imgKey(assets.itemsAtlasImg),
    objId(assets.itemRects),
    hasAnyOwnKey(assets.itemRects) ? 1 : 0,
    inv.stashOpen ? 1 : 0,
    inv.weaponSwapSet,
    Math.floor(Math.max(0, inv.gold)),
    inv.closeButton.frame(),
    inv.pressedGoldButton ? 1 : 0,
    inv.uninterruptableState ? 1 : 0,
    inv.playerContextSeq,
    pc.level,
    pc.str,
    pc.dex,
    pc.classCode ?? '',
    pc.gameDifficulty ?? '',
    qf ? `${qf[9] ?? 0},${qf[20] ?? 0},${qf[37] ?? 0}` : '',
    objId(hoveredObj),
    inv.gridItems.length,
  ]
  for (let i = 0; i < EQUIP_SLOTS_KEYS.length; i += 1) {
    const eq = inv.equipped[EQUIP_SLOTS_KEYS[i]!]
    if (!eq) {
      parts.push('')
      continue
    }
    const ik = itemVisualKey(eq, hoveredObj === eq)
    if (ik === null) return null
    parts.push(ik)
  }
  for (let i = 0; i < inv.gridItems.length; i += 1) {
    const placed = inv.gridItems[i]!
    const ik = itemVisualKey(placed.item, hoveredObj === placed.item)
    if (ik === null) return null
    parts.push(`${placed.col},${placed.row},${ik}`)
  }
  return parts.join('|')
}

/** Draw the character sheet panel via its cached `400×553` surface, bypassing dynamic states. */
export function drawCachedCharPanel(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  live: CharPanelLiveRuntime,
  assets: CharPanelDrawAssets,
  is640: boolean,
  scale: number,
  useHdUi: boolean,
  d2rUiRevision: number,
): void {
  const cs = hud.charSheet
  if (!cs.visible) return
  // Bypass when 640x480, advanced stats overlay is open, vanilla hover tooltip is active, or
  // touch batch-5 allocation buttons are shown (their pressed state is private to CharacterSheetPanel).
  const bypass =
    is640 ||
    cs.advancedStatsOpen ||
    cs.hoveredElement !== null ||
    (cs.touchBatchAllocEnabled && cs.attrs.statPoints >= 2)
  if (!bypass) {
    const key = buildCharPanelKey(hud, live, assets, scale, useHdUi, d2rUiRevision)
    if (
      tryBlitCachedPanel(hud, 'char', ctx, 0, 0, scale, useHdUi, key, (pctx) => {
        cs.draw(pctx, live, assets, hud.font, true)
      })
    ) {
      return
    }
  }
  cs.draw(ctx, live, assets, hud.font, true)
}

/** Draw the inventory panel via its cached `400×553` surface (local `x = 400..800`), bypassing dynamic states. */
export function drawCachedInventoryPanel(
  hud: HudContext,
  ctx: CanvasRenderingContext2D,
  assets: InventoryPanelDrawAssets,
  is640: boolean,
  scale: number,
  useHdUi: boolean,
  d2rUiRevision: number,
): void {
  const inv = hud.inventory
  if (!inv.visible) return
  // Bypass when 640x480, dragging an item (live footprint preview), or hovering a panel button tooltip.
  const bypass = is640 || inv.cursorItem !== null || inv.hoveredButton !== null
  if (!bypass) {
    const key = buildInventoryPanelKey(hud, assets, scale, useHdUi, d2rUiRevision)
    if (
      key !== null &&
      tryBlitCachedPanel(hud, 'inv', ctx, 400, 0, scale, useHdUi, key, (pctx) => {
        inv.draw(pctx, assets, hud.font)
      })
    ) {
      return
    }
  }
  inv.draw(ctx, assets, hud.font)
}
