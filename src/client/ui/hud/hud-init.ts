/**
 * `HudManager` initialization, asset manifest/image loading, class/locale sync,
 * enhancement flags, lifecycle reset/refresh, and published state factories.
 */

import { BAKED_UI_MANIFEST, isBakedUiManifestHydrated } from '../../../common/items/baked-ui-meta.ts'
import { prepareDynamicItemsAtlas } from '../../../common/items/item-palette-dyer.ts'
import { setTooltipLocale } from '../../../common/items/item-tooltip.ts'
import { D2_EXPERIENCE_TABLE_99 } from '../../../common/progression/experience-113c.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import { resolveHirelingName } from '../../../common/units/hireling-table.ts'
import { LEVEL_ENTRY_TITLE_ATLAS } from '../../../common/world/level-entry-titles-113c.ts'
import { getGameLang, setCurrentLang, toTblLang, type GameLang, type TblLang } from '../../i18n/lang.ts'
import { SharedAssetPool } from '../../multibox/shared-asset-pool.ts'
import type {
  GroundItemEnhancementsConfig,
  HudEnhancementsConfig,
} from '../../settings/client-settings.ts'
import { formatKeyBindingCode } from '../../settings/key-bindings.ts'
import type { ViewportProfile } from '../../view/viewport-profile.ts'
import type { EndgameQuestHudState113c } from '../../world/quest-log-state.ts'
import type { ControlBarState } from '../control-bar.ts'
import type { BuySellCursorMode } from '../cursor.ts'
import type { PublishedHudState } from '../hud-context.ts'
import { computeDockingLayout } from '../hud-viewport-layout.ts'
import { MOBILE_HUD_ATLAS_URL } from '../mobile-hud-sprites.ts'
import type { HudMercView } from '../world-panels-context.ts'
import type { HudHostContext } from './hud-host-context.ts'

export function createInitialHudState(): PublishedHudState {
  return {
    ready: false,
    dc6DecodeFailures: 0,
    decodedDc6Count: 415,
    cursorState: 'POINTING',
    cursorTradeMode: null,
    cursorAnimation: 'protate',
    cursorFrameIndex: 0,
    assetsLoaded: {
      ctrlPnl: false,
      globes: false,
      borders: false,
      invSheet: false,
      charSheet: false,
      skillTree: false,
      font: false,
      itemsAtlas: false,
      questsAtlas: false,
    },
    leftPanel: 'none',
    rightPanel: 'none',
    beltExpanded: false,
    beltPotionsCount: 0,
    miniPanelOpen: true,
    isRunning: true,
    showGroundLabels: false,
    cursorItem: null,
    equippedSlots: [],
    bagItemsCount: 0,
    weaponSwapSet: 0,
    leftSkillId: 0,
    rightSkillId: 0,
    characterLevel: 0,
    statPoints: 0,
    skillPoints: 0,
    hp: 0,
    maxHp: 0,
    mana: 0,
    maxMana: 0,
    stamina: 0,
    maxStamina: 0,
    docking: computeDockingLayout(800, 600, 1),
    vendorTradeState: 'idle',
  }
}

export function createInitialEndgameQuestState113c(): EndgameQuestHudState113c {
  return {
    countdownDeadlineSec: 0,
    countdownSec: 0,
    classicEndgameCompleted: false,
    classicEndgameTitleFlag: false,
    classicEndgameTitleBits: 0,
    expansionDiabloCompleted: false,
    baalQuestCompletedFlag: false,
    diabloDeathUnitId: -1,
    diabloStillDying: false,
  }
}

export function createFallbackHudCanvas(getViewport: () => ViewportProfile): HTMLCanvasElement {
  return ({
    width: 800,
    height: 600,
    clientWidth: 800,
    clientHeight: 600,
    style: { cursor: 'none', pointerEvents: 'none' },
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width: getViewport().width,
      height: getViewport().height,
      right: getViewport().width,
      bottom: getViewport().height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    getContext: () => null,
    addEventListener: () => {},
  } as unknown as HTMLCanvasElement)
}

export function wireHudManagerInstance(host: HudHostContext): void {
    host.worldPanels.onPlayUiSound = (soundId) => {
      host.onPlayUiSound?.(soundId)
    }
    host.setLang(getGameLang())
    host.worldPanels.activePlayerInventory = host.inventory
    host.worldPanels.onDefaultClose = () => {
      const prev = host.leftPanel
      host.leftPanel = 'none'
      host.worldPanels.activePanel = 'none'
      if (prev !== 'none') host.leaveLeftPanel(prev)
      host.syncPublishedState()
    }
    host.worldPanels.onDefaultWaypointTeleport = (act, slug, levelId) => {
      if (host._commandSink) {
        host._commandSink.teleportToLevel(levelId)
      } else {
        host.callbacks.onWaypointTeleport(act, slug, levelId)
      }
    }
    host.worldPanels.onAutomapOptionChanged = (rowId) => {
      if (rowId === 'automapSize') {
        host.callbacks.onToggleAutomapMode?.()
      } else if (rowId === 'automapFade') {
        host.callbacks.onCycleAutomapFade?.()
      } else if (rowId === 'automapCenter') {
        const enabled =
          host.worldPanels.getEscapeMenuSettings?.().automapCenter ??
          host.worldPanels.escapeMenuFallbackSettings.automapCenter ??
          true
        if (host.callbacks.onSetAutomapCenter) {
          host.callbacks.onSetAutomapCenter(enabled)
        } else {
          host.callbacks.onResetAutomapPan?.()
        }
      } else if (rowId === 'automapParty') {
        host.callbacks.onToggleAutomapParty?.()
      } else if (rowId === 'automapNames') {
        host.callbacks.onToggleAutomapNames?.()
      }
    }
    host.hotkeys.bindSharedIconCache(host.skillTree.getSkillIconsMap())
    host.hotkeys.tooltipResolver = (skillId: number) => host.skillTree.getTooltipViewModel(skillId)
    host.hotkeys.baseCalcStateResolver = () => host.skillTree.getSkillCalcState()
    if (host.hudCanvas && host.hudCanvas.style) {
      host.hudCanvas.style.cursor = 'none'
    }
    host.bindEvents()
}

export async function initHudAssets(host: HudHostContext, baseUrl = '/ui', options?: { readonly tradeHallOnly?: boolean | undefined }): Promise<void> {
  if (options?.tradeHallOnly) {
    host.tradeHallMode = true
    host.rightPanel = 'inv'
    host.inventory.visible = true
  } else {
    host.hotkeys.preloadSkillIcons()
    host.skillTree.preloadAssets()
  }

  try {
    await host.font.load(`${baseUrl}/fonts`)
  } catch (err) {
    console.warn(`[HudManager] Failed to load font metrics from ${baseUrl}/fonts:`, err)
  }

  if (baseUrl === '/ui' && isBakedUiManifestHydrated()) {
    host.itemRects = BAKED_UI_MANIFEST.itemRects
    if (BAKED_UI_MANIFEST.portraitRects) {
      host.portraitRects = BAKED_UI_MANIFEST.portraitRects
    }
    host.decodedDc6Count = BAKED_UI_MANIFEST.decodedDc6Count
    host.dc6DecodeFailures = BAKED_UI_MANIFEST.dc6DecodeFailures
  } else {
    try {
      const mRes = await fetch(`${baseUrl}/manifest.json`)
      if (mRes.ok) {
        const manifest = (await mRes.json()) as {
          itemRects: Record<string, { x: number; y: number; w: number; h: number }>
          portraitRects?: Record<string, { x: number; y: number; w: number; h: number }>
          decodedDc6Count: number
          dc6DecodeFailures: number
        }
        host.itemRects = manifest.itemRects
        if (manifest.portraitRects) {
          host.portraitRects = manifest.portraitRects
        }
        host.decodedDc6Count = manifest.decodedDc6Count
        host.dc6DecodeFailures = manifest.dc6DecodeFailures
      }
    } catch {
      // Keep default manifest metadata
    }
  }

  const pool = SharedAssetPool.getGlobal()
  let loadingDoorLocalFile: string | undefined
  try {
    const feManifest = (await pool.fetchJson(`${baseUrl}/frontend/manifest.json`)) as {
      assets?: { mediumButtonBlank?: { width: number; height: number; frameCount: number } }
      animStrips?: {
        loadingDoor?: {
          file?: string
          frames?: readonly { x: number; y: number; w: number; h: number }[]
        }
        loadingDoorLocal?: {
          file?: string
          frames?: readonly { x: number; y: number; w: number; h: number }[]
        }
      }
    }
    const mbb = feManifest?.assets?.mediumButtonBlank
    if (mbb) {
      host.worldPanels.mediumButtonBlankMeta = {
        frameW: mbb.width,
        frameH: mbb.height,
        frames: mbb.frameCount,
      }
    }
    const globalDoorFrames = feManifest?.animStrips?.loadingDoor?.frames
    if (globalDoorFrames && globalDoorFrames.length > 0) {
      host.loadingDoorFrames.loadingDoor = globalDoorFrames
    }
    const localDoorStrip = feManifest?.animStrips?.loadingDoorLocal
    if (localDoorStrip?.file) {
      loadingDoorLocalFile = localDoorStrip.file
      if (localDoorStrip.frames && localDoorStrip.frames.length > 0) {
        host.loadingDoorFrames.loadingDoorLocal = localDoorStrip.frames
      }
    }
  } catch {
    // Fallback to default 128x35 2-frame mediumbuttonblank dimensions
  }

  const tradeHallImageFiles: Record<string, string> = {
    borderLeft: `${baseUrl}/border-left.png`,
    borderRight: `${baseUrl}/border-right.png`,
    invSheet: `${baseUrl}/inv-sheet.png`,
    invTab0: `${baseUrl}/inv-tab-0.png`,
    invTab1: `${baseUrl}/inv-tab-1.png`,
    stashBg: `${baseUrl}/stash-bg.png`,
    cubeBg: `${baseUrl}/cube-bg.png`,
    tradeBg: `${baseUrl}/trade-bg.png`,
    tradeBtn: `${baseUrl}/tradebtn.png`,
    buySellBtn: `${baseUrl}/buysellbtn.png`,
    goldCoinBtn: `${baseUrl}/goldcoinbtn.png`,
    boxPieces: `${baseUrl}/boxpieces.png`,
    cursorHand: `${baseUrl}/cursor-hand.png`,
    cursorAtlas: `${baseUrl}/cursor.png`,
    itemsAtlas: `${baseUrl}/items-atlas.png`,
    gemSocket: `${baseUrl}/gemsocket.png`,
    btnMedium: `${baseUrl}/frontend/btn-medium.png`,
    mediumButtonBlank: `${baseUrl}/frontend/btn-medium.png`,
  }

  const imageFiles: Record<string, string> = options?.tradeHallOnly
    ? tradeHallImageFiles
    : {
    ctrlPnl: `${baseUrl}/ctrlpnl-800.png`,
    ctrlPnl640: `${baseUrl}/ctrlpnl-640.png`,
    globeLife: `${baseUrl}/globe-life.png`,
    globeMana: `${baseUrl}/globe-mana.png`,
    globePoison: `${baseUrl}/globe-poison.png`,
    overlapLeft: `${baseUrl}/overlap-left.png`,
    overlapRight: `${baseUrl}/overlap-right.png`,
    borderLeft: `${baseUrl}/border-left.png`,
    borderRight: `${baseUrl}/border-right.png`,
    charSheet: `${baseUrl}/char-sheet.png`,
    ...(BAKED_UI_MANIFEST.images.charSheetClassic
      ? { charSheetClassic: `${baseUrl}/char-sheet-classic.png` }
      : {}),
    invSheet: `${baseUrl}/inv-sheet.png`,
    ...(BAKED_UI_MANIFEST.images.invSheetClassic
      ? { invSheetClassic: `${baseUrl}/inv-sheet-classic.png` }
      : {}),
    ...(BAKED_UI_MANIFEST.images.duroIcon
      ? { duroIcon: `${baseUrl}/duroicon.png` }
      : {}),
    ...(BAKED_UI_MANIFEST.images.invWarn
      ? { invWarn: `${baseUrl}/invwarn.png` }
      : {}),
    ...(BAKED_UI_MANIFEST.images.hostilePic
      ? { hostilePic: `${baseUrl}/hostilepic.png` }
      : {}),
    loadingDoor: `${baseUrl}/frontend/loading-door-strip.png`,
    ...(loadingDoorLocalFile
      ? { loadingDoorLocal: `${baseUrl}/frontend/${loadingDoorLocalFile}` }
      : {}),
    invTab0: `${baseUrl}/inv-tab-0.png`,
    invTab1: `${baseUrl}/inv-tab-1.png`,
    questBg: `${baseUrl}/quest-bg.png`,
    waypointBg: `${baseUrl}/waypoint-bg.png`,
    stashBg: `${baseUrl}/stash-bg.png`,
    cubeBg: `${baseUrl}/cube-bg.png`,
    vendorBg: `${baseUrl}/vendor-bg.png`,
    vendorTabs: `${baseUrl}/vendor-tabs.png`,
    popbelt: `${baseUrl}/popbelt.png`,
    miniPanel: `${baseUrl}/minipanel.png`,
    miniPanelSingle: `${baseUrl}/minipanel-s.png`,
    miniPanelBtns: `${baseUrl}/minipanel-btns.png`,
    deathHardcore: `${baseUrl}/death-hardcore.png`,
    deathInst: `${baseUrl}/death-inst.png`,
    runBtn: `${baseUrl}/runbutton.png`,
    menuBtn: `${baseUrl}/menubutton.png`,
    buySellBtn: `${baseUrl}/buysellbtn.png`,
    goldCoinBtn: `${baseUrl}/goldcoinbtn.png`,
    miniConvert: `${baseUrl}/miniconvert.png`,
    levelBtn: `${baseUrl}/level-btn.png`,
    levelSocket: `${baseUrl}/level-socket.png`,
    skillPoints: `${baseUrl}/skillpoints.png`,
    skillTabs: `${baseUrl}/skill-tree-tabs.png`,
    waypointTabs: `${baseUrl}/waypoint-tabs.png`,
    ...(BAKED_UI_MANIFEST.images.waypointTabsClassic
      ? { waypointTabsClassic: `${baseUrl}/waypoint-tabs-classic.png` }
      : {}),
    waypointIcons: `${baseUrl}/waypoint-icons.png`,
    questTabs: `${baseUrl}/quest-tabs.png`,
    ...(BAKED_UI_MANIFEST.images.questTabsClassic
      ? { questTabsClassic: `${baseUrl}/quest-tabs-classic.png` }
      : {}),
    questSockets: `${baseUrl}/questsockets.png`,
    questLast: `${baseUrl}/questlast.png`,
    genericSkills: `${baseUrl}/generic-skills.png`,
    cursorHand: `${baseUrl}/cursor-hand.png`,
    cursorAtlas: `${baseUrl}/cursor.png`,
    boxPieces: `${baseUrl}/boxpieces.png`,
    focus16: `${baseUrl}/focus16.png`,
    textSlid: `${baseUrl}/textslid.png`,
    escOptions: `${baseUrl}/esc-options.png`,
    escExit: `${baseUrl}/esc-exit.png`,
    escReturn: `${baseUrl}/esc-return.png`,
    pentSpin: `${baseUrl}/pentspin.png`,
    itemsAtlas: `${baseUrl}/items-atlas.png`,
    questsAtlas: `${baseUrl}/quests-atlas.png`,
    portraitsAtlas: `${baseUrl}/portraits-atlas.png`,
    scroinBg: `${baseUrl}/scroin.png`,
    scroinRunes: `${baseUrl}/scroin2.png`,
    scroinGlow: `${baseUrl}/scroin3.png`,
    horadricBg: `${baseUrl}/horadricback.png`,
    upgradeBg: `${baseUrl}/upgrade.png`,
    invps: `${baseUrl}/invps.png`,
    recipeScrollBg: `${baseUrl}/recipescroll.png`,
    mercBg: `${baseUrl}/merc-bg.png`,
    invArmor: `${baseUrl}/inv-armor.png`,
    invHelmGlove: `${baseUrl}/inv-helm-glove.png`,
    invWeapons: `${baseUrl}/inv-weapons.png`,
    tradeBg: `${baseUrl}/trade-bg.png`,
    tradeBtn: `${baseUrl}/tradebtn.png`,
    partyBg: `${baseUrl}/party-bg.png`,
    partyButtons: `${baseUrl}/partybuttons.png`,
    partyBoxes: `${baseUrl}/partyboxes.png`,
    partyBar: `${baseUrl}/partybar.png`,
    gemSocket: `${baseUrl}/gemsocket.png`,
    btnMedium: `${baseUrl}/frontend/btn-medium.png`,
    mediumButtonBlank: `${baseUrl}/frontend/btn-medium.png`,
    levelEntryTitles: `${baseUrl}/${LEVEL_ENTRY_TITLE_ATLAS.image}`,
    mobileHudAtlas: MOBILE_HUD_ATLAS_URL,
    ...(BAKED_UI_MANIFEST.images.monsterIndicators
      ? { monsterIndicators: `${baseUrl}/fonts/monster-indicators.png` }
      : {}),
  }

  await Promise.all(
    Object.entries(imageFiles).map(async ([key, src]) => {
      const img = await pool.loadImage(src)
      if (img) {
        if (key === 'monsterIndicators') {
          host.font.setMonsterIndicatorsImage(img)
        }
        host.images.set(
          key,
          key === 'itemsAtlas'
            ? (prepareDynamicItemsAtlas(
                img,
                BAKED_UI_MANIFEST.itemRects,
                BAKED_UI_MANIFEST.atlasWidth,
                BAKED_UI_MANIFEST.atlasHeight,
              ) as unknown as HTMLImageElement)
            : img,
        )
      }
    }),
  )

  host.bindEvents()
  host.syncPublishedState()
  host.state.ready = true
}

/**
 * Apply the server-assigned character class (MCP character list / `0x59` UnitAssign classId) to every
 * class-dependent panel: skill tree layout, quickbar, character sheet and item requirement context.
 * Hard points, bonus levels and quickbar skills are cleared; `HudModel` rebuilds them from the server skill list.
 */
export function setHudCharacterClass(host: HudHostContext, classCode: CharacterClassCode): void {
  if (host.tradeHallMode) {
    host.currentClass = classCode
    host.charSheet.classCode = classCode
    host.inventory.updatePlayerContext({ classCode })
    host.syncPublishedState()
    return
  }
  if (host.currentClass === classCode && host.skillTree.characterClass === classCode) {
    host.hotkeys.preloadClassSkillIcons(classCode)
    return
  }
  host.currentClass = classCode
  host.charSheet.classCode = classCode
  host.skillTree.setClass(classCode)
  host.skillTree.hardPoints.clear()
  host.skillTree.bonusLevels.clear()
  host.hotkeys.setAvailableSkills([])
  host.hotkeys.preloadClassSkillIcons(classCode)
  host.inventory.updatePlayerContext({ classCode })
  host.syncPublishedState()
}

/**
 * Normalize a campfire class ID (`'am'`, `'so'`, `'ne'`, `'pa'`, `'ba'`, `'dz'`, `'as'`),
 * sprite token (`'ai'`), or 3-letter class code (`'ama'`, `'sor'`, `'nec'`, `'pal'`, `'bar'`, `'dru'`, `'ass'`)
 * and preload all 30 class skill icons, universal action/scroll icons, and 3 skill tree tab backgrounds.
 */
export function preloadHudForCharacterClass(host: HudHostContext, classOrToken: string): CharacterClassCode | null {
  const map: Readonly<Record<string, CharacterClassCode>> = {
    am: 'ama',
    ama: 'ama',
    amazon: 'ama',
    so: 'sor',
    sor: 'sor',
    sorceress: 'sor',
    ne: 'nec',
    nec: 'nec',
    necromancer: 'nec',
    pa: 'pal',
    pal: 'pal',
    paladin: 'pal',
    ba: 'bar',
    bar: 'bar',
    barbarian: 'bar',
    dz: 'dru',
    dr: 'dru',
    dru: 'dru',
    druid: 'dru',
    as: 'ass',
    ai: 'ass',
    ass: 'ass',
    assassin: 'ass',
  }
  const normalized = map[classOrToken.trim().toLowerCase()] ?? null
  if (normalized === null) return null
  host.setCharacterClass(normalized)
  return normalized
}

/** @internal */
export function resolveHudLocalizedMercLabel(host: HudHostContext, merc: HudMercView | null | undefined, lang: TblLang = host._lang): string {
  if (!merc) return lang === 'CHI' ? '佣兵' : 'Merc'
  const isRealMercName = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
  const rawClassId = Number(merc.classId ?? merc.hcIdx ?? 0)
  const normClassId = rawClassId === 560 ? 561 : rawClassId
  const tblName =
    typeof merc.nameId === 'number' && merc.nameId >= 0 && (normClassId > 0 || merc.nameId >= 1000)
      ? resolveHirelingName(normClassId, merc.nameId, lang)
      : ''
  const validTblName = isRealMercName(tblName) ? tblName : ''
  const validNameZh = isRealMercName(merc.nameZh) ? merc.nameZh : ''
  const validNameEn = isRealMercName(merc.nameEn) ? merc.nameEn : ''
  const validName = isRealMercName(merc.name) ? merc.name : ''
  if (lang === 'CHI') {
    return String(validNameZh || validTblName || validName || merc.name || '佣兵')
  }
  return String(validNameEn || validTblName || validName || merc.name || 'Merc')
}

export function setHudLang(host: HudHostContext, lang: GameLang | TblLang): void {
  const tbl = toTblLang(lang)
  host._lang = tbl
  setCurrentLang(tbl === 'ENG' ? 'en' : 'zh')
  setTooltipLocale(tbl === 'ENG' ? 'en' : 'zh')
  host.worldPanels.setLanguage(tbl)
  host.charSheet.lang = tbl
  host.skillTree.lang = tbl
  host.hotkeys.lang = tbl
  host.controlBar.lang = tbl
  host.globes.lang = tbl
  host.syncBeltHotkeyLabels()
  const isRealMercName = (s: unknown): s is string =>
    typeof s === 'string' && s.length > 0 && !s.startsWith('Mercenary #') && !s.startsWith('Merc #')
  const syncMercObjLang = (m: HudMercView | null | undefined) => {
    if (!m || typeof m !== 'object') return
    const rawClassId = Number(m.classId ?? m.hcIdx ?? 0)
    const normClassId = rawClassId === 560 ? 561 : rawClassId
    if (typeof m.nameId === 'number' && m.nameId >= 0 && (normClassId > 0 || m.nameId >= 1000)) {
      if (!isRealMercName(m.nameEn)) {
        const en = resolveHirelingName(normClassId, m.nameId, 'ENG')
        if (isRealMercName(en)) {
          m.nameEn = en
        }
      }
      if (!isRealMercName(m.nameZh)) {
        const zh = resolveHirelingName(normClassId, m.nameId, 'CHI')
        if (isRealMercName(zh)) {
          m.nameZh = zh
        }
      }
    }
    if (!isRealMercName(m.nameEn) && isRealMercName(m.name) && m.name !== m.nameZh) {
      m.nameEn = m.name
    }
    if (isRealMercName(m.nameEn) || isRealMercName(m.nameZh)) {
      m.name = host.resolveLocalizedMercLabel(m, tbl)
    }
  }
  syncMercObjLang(host.merc)
  if (host.worldPanels.merc !== host.merc) {
    syncMercObjLang(host.worldPanels.merc)
  }
}

export function setHudEnhancementsImpl(host: HudHostContext, patch: Partial<HudEnhancementsConfig>): void {
  if (typeof patch.showBasePlusBonusStats === 'boolean') {
    host.charSheet.showBasePlusBonusStats = patch.showBasePlusBonusStats
  }
  if (typeof patch.showBasePlusBonusSkills === 'boolean') {
    host.skillTree.showBasePlusBonusSkills = patch.showBasePlusBonusSkills
    host.hotkeys.showBasePlusBonusSkills = patch.showBasePlusBonusSkills
  }
  if (typeof patch.showStatGainTooltips === 'boolean') {
    host.charSheet.showStatGainTooltips = patch.showStatGainTooltips
    if (!patch.showStatGainTooltips) {
      host.charSheet.hoveredStat = null
    }
  }
  if (typeof patch.showWeaponDamageFormula === 'boolean') {
    host.worldPanels.showWeaponDamageFormula = patch.showWeaponDamageFormula
    host.charSheet.showDamageFormulaTooltips = patch.showWeaponDamageFormula
    if (!patch.showWeaponDamageFormula) {
      host.charSheet.hoveredDamageHand = null
    }
  }
  if (typeof patch.showAdvancedStatsButton === 'boolean') {
    host.charSheet.showAdvancedStatsButton = patch.showAdvancedStatsButton
    if (!patch.showAdvancedStatsButton) {
      host.charSheet.advancedStatsOpen = false
    }
  }
  if (typeof patch.showRuneNumbers === 'boolean') {
    host.worldPanels.showRuneNumbers = patch.showRuneNumbers
  }
  if (typeof patch.showItemStatRanges === 'boolean') {
    host.worldPanels.showItemStatRanges = patch.showItemStatRanges
  }
}

export function getHudEnhancementsImpl(host: HudHostContext): HudEnhancementsConfig {
  return {
    showBasePlusBonusStats: host.charSheet.showBasePlusBonusStats,
    showBasePlusBonusSkills: host.skillTree.showBasePlusBonusSkills,
    showStatGainTooltips: host.charSheet.showStatGainTooltips,
    showWeaponDamageFormula: host.worldPanels.showWeaponDamageFormula,
    showAdvancedStatsButton: host.charSheet.showAdvancedStatsButton,
    showRuneNumbers: host.worldPanels.showRuneNumbers,
    showItemStatRanges: host.worldPanels.showItemStatRanges,
  }
}

export function setHudGroundItemEnhancementsImpl(host: HudHostContext, patch: Partial<GroundItemEnhancementsConfig>): void {
  const nextBeams =
    typeof patch.showUniqueSetBeams === 'boolean'
      ? patch.showUniqueSetBeams
      : host.groundItemEnhancements.showUniqueSetBeams
  const nextLabels =
    typeof patch.alwaysShowUniqueSetLabels === 'boolean'
      ? patch.alwaysShowUniqueSetLabels
      : host.groundItemEnhancements.alwaysShowUniqueSetLabels
  host.groundItemEnhancements = {
    showUniqueSetBeams: nextBeams,
    alwaysShowUniqueSetLabels: nextLabels,
  }
  if (!nextBeams) {
    host.groundItemBeams = []
  }
}

/**
 * `D2Client.dll 0x6FB73540` (`InitUI`, tail-called by `S2C 0x01 GameFlags` handler `0x6FB5FA90`):
 * Resets all HUD panels, Help overlay, MiniPanel open default, 3-slot vital smoothers,
 * UI reopen guard & Quest Log cooldown, act loading overlay, hireling tutorial flag,
 * and reloads persistent `Show HP Text` / `Show MP Text` preferences (`0x6FAD7D60`).
 */
export function resetHudForInitUi(host: HudHostContext): void {
  host.closeAllPanels()
  host.invalidateCanvasRectCache()
  host.handleHudMouseUp(-1, -1, 0)
  host.worldPanels.releaseMomentaryVendorButton()
  host.helpOverlayOpen = false
  host.controlBar.miniPanelOpen = true
  host.resetVitalSmoothers()
  host.uiReopenGuardUntilMs = -Infinity
  host.questLogClosedAtMs = Number.NEGATIVE_INFINITY
  host.hirelingTutorialPopupVisible113c = false
  host.mercPortraitIconOpen113c = false
  host.actLoadingOverlay113c = { active: false, frame: 0, progress: 0, act: 0 }
  host.endgameQuestState113c = {
    countdownDeadlineSec: 0,
    countdownSec: 0,
    classicEndgameCompleted: false,
    classicEndgameTitleFlag: false,
    classicEndgameTitleBits: 0,
    expansionDiabloCompleted: false,
    baalQuestCompletedFlag: false,
    diabloDeathUnitId: -1,
    diabloStillDying: false,
  }
  host.globes.restorePersistedTextPins113c()
  host.syncControlBarPanels()
  host.syncPublishedState()
}

type BeltSlotAction = 'useBeltSlot1' | 'useBeltSlot2' | 'useBeltSlot3' | 'useBeltSlot4'
type BeltHotkeyTuple = readonly [string, string, string, string]

interface BeltHotkeyCacheEntry {
  kb: ReturnType<HudHostContext['getActiveKeyBindings']>
  locale: 'en' | 'zh'
  c0: string | null | undefined
  c1: string | null | undefined
  c2: string | null | undefined
  c3: string | null | undefined
  labels: BeltHotkeyTuple
}

const formattedBeltKeyCacheEn = new Map<string, string>()
const formattedBeltKeyCacheZh = new Map<string, string>()
const beltHotkeyCacheByHost = new WeakMap<HudHostContext, BeltHotkeyCacheEntry>()

function formatBeltSlotCode(code: string, locale: 'en' | 'zh'): string {
  const cache = locale === 'en' ? formattedBeltKeyCacheEn : formattedBeltKeyCacheZh
  let cached = cache.get(code)
  if (cached === undefined) {
    const formatted = formatKeyBindingCode(code, locale)
    cached =
      formatted &&
      formatted !== '—' &&
      formatted !== '-' &&
      formatted !== 'None' &&
      formatted !== '無' &&
      formatted !== 'Unbound' &&
      formatted !== '未绑定'
        ? formatted
        : ''
    cache.set(code, cached)
  }
  return cached
}

function resolveBeltSlotLabel(
  kb: ReturnType<HudHostContext['getActiveKeyBindings']>,
  action: BeltSlotAction,
  fallback: string,
  locale: 'en' | 'zh',
): string {
  const slot = kb[action]
  if (!slot) return fallback
  const code = slot.primary ?? slot.secondary ?? null
  return code ? formatBeltSlotCode(code, locale) : ''
}

function beltSlotCodeOf(
  kb: ReturnType<HudHostContext['getActiveKeyBindings']>,
  action: BeltSlotAction,
): string | null | undefined {
  const slot = kb[action]
  return slot ? (slot.primary ?? slot.secondary ?? null) : undefined
}

/** D2Client.dll `0x6FAD9110` (`0x6FBCA2E4`): sync bottom-row belt hotkey labels from active keybindings. */
export function syncHudBeltHotkeyLabels(host: HudHostContext): void {
  const kb = host.getActiveKeyBindings()
  const locale: 'en' | 'zh' = host._lang === 'ENG' ? 'en' : 'zh'
  const c0 = beltSlotCodeOf(kb, 'useBeltSlot1')
  const c1 = beltSlotCodeOf(kb, 'useBeltSlot2')
  const c2 = beltSlotCodeOf(kb, 'useBeltSlot3')
  const c3 = beltSlotCodeOf(kb, 'useBeltSlot4')
  const cached = beltHotkeyCacheByHost.get(host)
  if (
    cached !== undefined &&
    cached.kb === kb &&
    cached.locale === locale &&
    cached.c0 === c0 &&
    cached.c1 === c1 &&
    cached.c2 === c2 &&
    cached.c3 === c3
  ) {
    if (host.beltHotkeyLabels !== cached.labels) {
      host.beltHotkeyLabels = cached.labels
    }
    return
  }
  const next: BeltHotkeyTuple = [
    resolveBeltSlotLabel(kb, 'useBeltSlot1', '1', locale),
    resolveBeltSlotLabel(kb, 'useBeltSlot2', '2', locale),
    resolveBeltSlotLabel(kb, 'useBeltSlot3', '3', locale),
    resolveBeltSlotLabel(kb, 'useBeltSlot4', '4', locale),
  ]
  if (
    next[0] !== host.beltHotkeyLabels[0] ||
    next[1] !== host.beltHotkeyLabels[1] ||
    next[2] !== host.beltHotkeyLabels[2] ||
    next[3] !== host.beltHotkeyLabels[3]
  ) {
    host.beltHotkeyLabels = next
  }
  const settled = host.beltHotkeyLabels
  if (cached !== undefined) {
    cached.kb = kb
    cached.locale = locale
    cached.c0 = c0
    cached.c1 = c1
    cached.c2 = c2
    cached.c3 = c3
    cached.labels = settled
  } else {
    beltHotkeyCacheByHost.set(host, { kb, locale, c0, c1, c2, c3, labels: settled })
  }
}

/**
 * Refresh HUD display, input focus, cursor, and pointer-event interception state without dropping
 * any item currently held on the cursor (`inventory.cursorItem`).
 */
export function refreshHudDisplayState(host: HudHostContext, nowMs: number = performance.now()): void {
  host.invalidateCanvasRectCache()
  host.setInputFocused(true)
  host.handleHudMouseUp(-1, -1, 0)
  host.worldPanels.releaseMomentaryVendorButton()
  host.hotkeys.openPopup = null
  host.belt.lockedOpen = false
  host.helpOverlayOpen = false
  host.goldDialog = null
  host.showGroundLabels = false
  host.escapeMenuOpen = false
  if (host.inventory.cursorItem === null) {
    host.pendingIdentifyScrollId = null
    host.clearCursorTargetState()
    host.inventory.cancelIdentifyMode()
    host.worldPanels.vendorTradeState = 'idle'
  }
  host.cursor.resetIdle(nowMs)
  host.syncCursorMode(nowMs)
  const intercept =
    host.isPointInterceptedByHud(host.mouseX, host.mouseY) ||
    host.inventory.cursorItem !== null ||
    host.worldPanels.vendorTradeState !== 'idle' ||
    host.inventory.isIdentifyMode() ||
    host.pendingIdentifyScrollId !== null
  if (host.hudCanvas?.style) {
    const nextPointerEvents = intercept ? 'auto' : 'none'
    if (host.hudCanvas.style.pointerEvents !== nextPointerEvents) {
      host.hudCanvas.style.pointerEvents = nextPointerEvents
    }
  }
  host.hudRevision += 1
  host.lastIdleRepaintSignature = null
  host.lastFullHudRepaintMs = -Infinity
  host.lastCursorLayerSignature = null
  host.syncPublishedState()
}

/** @internal */
export function buildHudControlBarState(host: HudHostContext): ControlBarState {
  return {
    level: host.charSheet.attrs.level,
    xp: host.charSheet.attrs.xp,
    currentLevelXp: D2_EXPERIENCE_TABLE_99[host.charSheet.attrs.level] ?? 0,
    nextLevelXp: host.charSheet.attrs.nextLevelXp,
    stamina: host.stamina,
    maxStamina: host.maxStamina,
    isRunning: host.isRunning,
    unspentStatPoints: host.charSheet.attrs.statPoints,
    unspentSkillPoints: host.skillTree.unspentSkillPoints,
    isStaminaBlue: host.isStaminaBlue,
    ...(host.isStaminaShrine !== undefined ? { isStaminaShrine: host.isStaminaShrine } : {}),
    ...(host.simFrame !== undefined ? { frame: host.simFrame } : {}),
  }
}

/**
 * Synchronizes the `CursorController` `buysell.dc6` override mode from active HUD states
 * (`inventory.isIdentifyMode()` or `worldPanels.vendorTradeState`).
 */
export function syncHudCursorMode(host: HudHostContext, nowMs: number = host.cursor.lastNowMs): void {
  const tradeMode: BuySellCursorMode | null =
    host.inventory.isIdentifyMode() || host.pendingIdentifyScrollId !== null
      ? 'identify'
      : host.leftPanel === 'vendor' && host.worldPanels.vendorTradeState !== 'idle'
        ? host.worldPanels.vendorTradeState
        : null
  host.cursor.setTradeCursorMode(tradeMode, nowMs)
}

export function syncHudPlayerContext(host: HudHostContext): void {
  // Not ready until the server assigns the class; requirement checks keep their neutral context.
  if (host.currentClass === null) return
  const level = Math.max(1, host.charSheet.attrs.level)
  const str = Math.max(0, host.charSheet.attrs.str)
  const dex = Math.max(0, host.charSheet.attrs.dex)
  const classCode = host.currentClass
  const invCtx = host.inventory.playerContext
  if (
    invCtx.level !== level ||
    invCtx.str !== str ||
    invCtx.dex !== dex ||
    invCtx.classCode !== classCode
  ) {
    host.inventory.setPlayerContext({ level, str, dex, classCode })
  }
  const wpCtx = host.worldPanels.vendorPlayerStats
  if (
    host.worldPanels.vendorCharLevel !== level ||
    wpCtx.level !== level ||
    wpCtx.str !== str ||
    wpCtx.dex !== dex ||
    wpCtx.classCode !== classCode
  ) {
    host.worldPanels.setPlayerContext({ level, str, dex, classCode })
  }
}
