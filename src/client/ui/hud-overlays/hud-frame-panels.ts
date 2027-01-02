/**
 * Second pass of `renderHudFrame`: left/right dock panels, bottom chrome, NPC modals, tooltips, escape menu, and death overlay.
 */

import { requireTbl } from '../../i18n/lang.ts'
import { drawAutoCombatBadge } from '../auto-combat-badge.ts'
import type { D2ColorCode } from '../font.ts'
import type { HudContext } from '../hud-context.ts'
import { resolveTouchHudContext } from '../hud-input/hud-input-shared.ts'
import { renderLevelEntryTitle113c } from '../level-entry-title.ts'
import type { AutomapHudFootprint } from '../minimap.ts'
import { isUseItemPanel } from '../panels/panel-layout-constants.ts'
import { drawPotionShortageBadge } from '../potion-shortage-badge.ts'
import { drawToasts } from '../toasts.ts'
import { readSafeAreaInsetsLogical, toMonsterTargetHudInfo } from '../touch-controls.ts'
import type { CompactD2rHudMetrics, CompactHudLayoutOptions } from '../touch/touch-types.ts'
import { drawXpBar, drawXpGains, xpProgress } from '../xp-bar.ts'
import type { ViewportProfile } from '../../view/viewport-profile.ts'
import {
  ENDGAME_COUNTDOWN_COLOR_ID_113C,
  ENDGAME_COUNTDOWN_DRAW_Y_113C,
  ENDGAME_COUNTDOWN_TBL_ID_113C,
  formatEndgameCountdownText113c,
} from '../../world/quest-log-state.ts'
import { D2_COLOR_INDEX_TO_NAME } from '../../../common/chat/chat-113c.ts'
import { resolveTblKey } from '../../../common/data/canonical-tbl-strings.ts'
import { drawCachedCharPanel, drawCachedInventoryPanel } from './hud-panel-cache.ts'

interface HudFramePanelsPassArgs {
  readonly ctx: CanvasRenderingContext2D
  readonly nowMs: number
  readonly is640: boolean
  readonly profile: ViewportProfile
  readonly deltaLeft: number
  readonly deltaRight: number
  readonly panelOffsetY: number
  readonly barOffsetX: number
  readonly barOffsetY: number
  readonly panelScale: number
  readonly useHdUi: boolean
  readonly d2rUiRevision: number
  readonly compactOpts: CompactHudLayoutOptions | null
  readonly compactMetrics: CompactD2rHudMetrics | null
  readonly automapFootprint: AutomapHudFootprint | null
}

export function renderHudFramePanelsAndChrome(
  hud: HudContext,
  args: HudFramePanelsPassArgs,
): void {
  const {
    ctx,
    nowMs,
    is640,
    profile,
    deltaLeft,
    deltaRight,
    panelOffsetY,
    barOffsetX,
    barOffsetY,
    panelScale,
    useHdUi,
    d2rUiRevision,
    compactOpts,
    compactMetrics,
    automapFootprint,
  } = args

  // 1. Left-Half Dock Panel (`0..400, panelOffsetY..panelOffsetY+553`, or `0..320, 0..432` in 640x480)
  const borderLeftImg = is640 ? null : (hud.images.get('borderLeft') ?? null)
  const borderRightImg = is640 ? null : (hud.images.get('borderRight') ?? null)
  hud.charSheet.touchBatchAllocEnabled = hud.touchControls.enabled
  if (hud.leftPanel === 'char') {
    const charLiveRuntime = {
      hp: hud.hp,
      maxHp: hud.maxHp,
      mana: hud.mana,
      maxMana: hud.maxMana,
      stamina: hud.stamina,
      maxStamina: hud.maxStamina,
      leftSkillDmg:
        hud.charSheet.attrs.leftSkillDmg ||
        hud.computeActiveSkillDmgString(hud.hotkeys.leftSkillId),
      rightSkillDmg:
        hud.charSheet.attrs.rightSkillDmg ||
        hud.computeActiveSkillDmgString(hud.hotkeys.rightSkillId),
    }
    const charAssets = {
      borderLeftImg,
      charSheetImg:
        (!hud.worldPanels.gameExpansion ? hud.images.get('charSheetClassic') : null) ??
        hud.images.get('charSheet') ??
        null,
      buySellBtnImg: hud.images.get('buySellBtn') ?? null,
      levelBtnImg: hud.images.get('levelBtn') ?? null,
      questLastImg: hud.images.get('questLast') ?? null,
    }
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    drawCachedCharPanel(hud, ctx, charLiveRuntime, charAssets, is640, panelScale, useHdUi, d2rUiRevision)
    ctx.restore()
  } else if (hud.leftPanel !== 'none') {
    ctx.save()
    const isPendingTradeOnly =
      hud.leftPanel === 'trade' &&
      !hud.trade?.active &&
      (hud.trade?.pendingModal === 'wait' || hud.trade?.pendingModal === 'request')
    if (
      hud.leftPanel !== 'hire' &&
      hud.leftPanel !== 'msg' &&
      !isPendingTradeOnly &&
      !isUseItemPanel(hud.leftPanel)
    ) {
      ctx.translate(deltaLeft, panelOffsetY)
    }
    if (hud.partyMembers.length > 0 && hud.worldPanels.partyMembers.length === 0) {
      hud.worldPanels.partyMembers = hud.partyMembers
    }
    if (!hud.worldPanels.localPlayerName && hud.charSheet.attrs.name) {
      hud.worldPanels.localPlayerName = hud.charSheet.attrs.name
    }
    if (hud.worldPanels.localPlayerClass === null && hud.currentClass !== null) {
      hud.worldPanels.localPlayerClass = hud.currentClass
    }
    if (hud.worldPanels.localPlayerLevel <= 1 && hud.charSheet.attrs.level > 1) {
      hud.worldPanels.localPlayerLevel = hud.charSheet.attrs.level
    }
    if (
      hud.leftPanel === 'quest' ||
      hud.leftPanel === 'waypoint' ||
      hud.leftPanel === 'stash' ||
      hud.leftPanel === 'cube' ||
      hud.leftPanel === 'vendor' ||
      hud.leftPanel === 'merc' ||
      hud.leftPanel === 'party' ||
      hud.leftPanel === 'barkscroll' ||
      hud.leftPanel === 'recipescroll'
    ) {
      hud.worldPanels.drawLeftDockPanel(
        ctx,
        hud.leftPanel,
        {
          borderLeftImg,
          questBgImg: hud.images.get('questBg') ?? null,
          waypointBgImg: hud.images.get('waypointBg') ?? null,
          stashBgImg: hud.images.get('stashBg') ?? null,
          cubeBgImg: hud.images.get('cubeBg') ?? null,
          vendorBgImg: hud.images.get('vendorBg') ?? null,
          vendorTabsImg: hud.images.get('vendorTabs') ?? null,
          buySellBtnImg: hud.images.get('buySellBtn') ?? null,
          goldCoinBtnImg: hud.images.get('goldCoinBtn') ?? null,
          miniConvertImg: hud.images.get('miniConvert') ?? null,
          questsAtlasImg: hud.images.get('questsAtlas') ?? null,
          itemsAtlasImg: hud.images.get('itemsAtlas') ?? null,
          waypointTabsImg: hud.images.get('waypointTabs') ?? null,
          waypointTabsClassicImg: hud.images.get('waypointTabsClassic') ?? null,
          waypointIconsImg: hud.images.get('waypointIcons') ?? null,
          questTabsImg: hud.images.get('questTabs') ?? null,
          questTabsClassicImg: hud.images.get('questTabsClassic') ?? null,
          questSocketsImg: hud.images.get('questSockets') ?? null,
          questLastImg: hud.images.get('questLast') ?? null,
          scroinBgImg: hud.images.get('scroinBg') ?? null,
          scroinRunesImg: hud.images.get('scroinRunes') ?? null,
          scroinGlowImg: hud.images.get('scroinGlow') ?? null,
          horadricBgImg: hud.images.get('horadricBg') ?? null,
          invpsImg: hud.images.get('invps') ?? null,
          recipeScrollBgImg: hud.images.get('recipeScrollBg') ?? null,
          mercBgImg: hud.images.get('mercBg') ?? null,
          invArmorImg: hud.images.get('invArmor') ?? null,
          invHelmGloveImg: hud.images.get('invHelmGlove') ?? null,
          invWeaponsImg: hud.images.get('invWeapons') ?? null,
          partyBgImg: hud.images.get('partyBg') ?? null,
          partyButtonsImg: hud.images.get('partyButtons') ?? null,
          partyBoxesImg: hud.images.get('partyBoxes') ?? null,
          partyBarImg: hud.images.get('partyBar') ?? null,
          nowMs,
          inventory: hud.inventory,
        },
        hud.font,
      )
    } else if (typeof hud.worldPanels.renderActiveLeftPanel === 'function') {
      hud.worldPanels.renderActiveLeftPanel(
        ctx,
        hud.leftPanel,
        hud.font,
        {
          borderLeftImg,
          boxPiecesImg: hud.images.get('boxPieces'),
          focus16Img: hud.images.get('focus16'),
          textSlidImg: hud.images.get('textSlid') ?? hud.images.get('textslid'),
          horadricBgImg: hud.images.get('horadricBg') ?? null,
          upgradeBgImg: hud.images.get('upgradeBg') ?? null,
          buySellBtnImg: hud.images.get('buySellBtn') ?? null,
          tradeBgImg: hud.images.get('tradeBg') ?? null,
          tradeBtnImg: hud.images.get('tradeBtn') ?? null,
          goldCoinBtnImg: hud.images.get('goldCoinBtn') ?? null,
          itemsAtlasImg: hud.images.get('itemsAtlas') ?? null,
          partyBgImg: hud.images.get('partyBg') ?? null,
          partyButtonsImg: hud.images.get('partyButtons') ?? null,
          partyBoxesImg: hud.images.get('partyBoxes') ?? null,
          partyBarImg: hud.images.get('partyBar') ?? null,
          inventory: hud.inventory,
        },
        profile.width,
        profile.height,
      )
    } else {
      hud.worldPanels.drawLeftDockPanel(
        ctx,
        hud.leftPanel,
        {
          borderLeftImg,
          questBgImg: hud.images.get('questBg') ?? null,
          waypointBgImg: hud.images.get('waypointBg') ?? null,
          stashBgImg: hud.images.get('stashBg') ?? null,
          cubeBgImg: hud.images.get('cubeBg') ?? null,
          vendorBgImg: hud.images.get('vendorBg') ?? null,
          vendorTabsImg: hud.images.get('vendorTabs') ?? null,
          buySellBtnImg: hud.images.get('buySellBtn') ?? null,
          goldCoinBtnImg: hud.images.get('goldCoinBtn') ?? null,
          miniConvertImg: hud.images.get('miniConvert') ?? null,
          questsAtlasImg: hud.images.get('questsAtlas') ?? null,
          itemsAtlasImg: hud.images.get('itemsAtlas') ?? null,
          waypointTabsImg: hud.images.get('waypointTabs') ?? null,
          waypointTabsClassicImg: hud.images.get('waypointTabsClassic') ?? null,
          waypointIconsImg: hud.images.get('waypointIcons') ?? null,
          questTabsImg: hud.images.get('questTabs') ?? null,
          questTabsClassicImg: hud.images.get('questTabsClassic') ?? null,
          questSocketsImg: hud.images.get('questSockets') ?? null,
          questLastImg: hud.images.get('questLast') ?? null,
          scroinBgImg: hud.images.get('scroinBg') ?? null,
          scroinRunesImg: hud.images.get('scroinRunes') ?? null,
          scroinGlowImg: hud.images.get('scroinGlow') ?? null,
          mercBgImg: hud.images.get('mercBg') ?? null,
          invArmorImg: hud.images.get('invArmor') ?? null,
          invHelmGloveImg: hud.images.get('invHelmGlove') ?? null,
          invWeaponsImg: hud.images.get('invWeapons') ?? null,
          partyBgImg: hud.images.get('partyBg') ?? null,
          partyButtonsImg: hud.images.get('partyButtons') ?? null,
          partyBoxesImg: hud.images.get('partyBoxes') ?? null,
          partyBarImg: hud.images.get('partyBar') ?? null,
          nowMs,
          inventory: hud.inventory,
        },
        hud.font,
      )
    }
    ctx.restore()
  } else if (hud.tradeHallMode) {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    ctx.fillStyle = '#0c0a08'
    ctx.fillRect(0, 0, 400, 553)
    if (borderLeftImg) {
      ctx.drawImage(borderLeftImg, 0, 0)
    }
    ctx.fillStyle = 'rgba(14, 12, 10, 0.94)'
    ctx.fillRect(80, 60, 320, 432)
    ctx.strokeStyle = '#5a482c'
    ctx.lineWidth = 1
    ctx.strokeRect(80.5, 60.5, 319, 431)
    const hintTitle =
      hud.tradeHallIdleHint?.title ||
      (hud.lang === 'ENG' ? 'Trade Hall Workspace' : '暗黑破坏神 II · 交易工作台')
    const hintSub =
      hud.tradeHallIdleHint?.subtitle ||
      (hud.lang === 'ENG'
        ? 'Open A1 Stash or select a player to start trading'
        : '点击上方「打开 A1 储藏箱」整理装备，或在左侧选择玩家发起交易')
    hud.font.drawText(ctx, hintTitle, 240, 256, {
      font: 'font16',
      color: 'gold',
      align: 'center',
    })
    hud.font.drawText(ctx, hintSub, 240, 286, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
    ctx.restore()
  }

  // 2. Right-Half Dock Panel (`400+deltaRight..800+deltaRight, panelOffsetY..panelOffsetY+553`, or `320..640, 0..432` in 640x480)
  if (hud.rightPanel === 'inv') {
    hud.inventory.stashOpen = hud.leftPanel === 'stash'
    hud.inventory.lang = hud.lang
    const invAssets = {
      borderRightImg,
      invSheetImg:
        (!hud.worldPanels.gameExpansion ? hud.images.get('invSheetClassic') : null) ??
        hud.images.get('invSheet') ??
        null,
      invTab0Img: hud.images.get('invTab0') ?? null,
      invTab1Img: hud.images.get('invTab1') ?? null,
      buySellBtnImg: hud.images.get('buySellBtn') ?? null,
      goldCoinBtnImg: hud.images.get('goldCoinBtn') ?? null,
      gemSocketImg: hud.images.get('gemSocket') ?? null,
      itemsAtlasImg: hud.images.get('itemsAtlas') ?? null,
      itemRects: hud.itemRects,
    }
    ctx.save()
    ctx.translate(deltaRight, panelOffsetY)
    drawCachedInventoryPanel(hud, ctx, invAssets, is640, panelScale, useHdUi, d2rUiRevision)
    ctx.restore()
  } else if (hud.rightPanel === 'skill') {
    if (hud.d2rUiService !== undefined) {
      hud.skillTree.d2rUiService = hud.d2rUiService
    }
    ctx.save()
    ctx.translate(deltaRight, panelOffsetY)
    hud.skillTree.draw(
      ctx,
      {
        borderRightImg,
        skillPointsImg: hud.images.get('skillPoints') ?? null,
        skillTabsImg: hud.images.get('skillTabs') ?? null,
        buySellBtnImg: hud.images.get('buySellBtn') ?? null,
      },
      hud.font,
      true,
    )
    ctx.restore()
  }

  // 2b. Top-Left Real-Time Chat & Event Message Stream Overlay (`D2Client.dll` `0x6fb2b730` `MSG_DrawChatOverlay`)
  hud.renderChatOverlay(ctx, profile.width, nowMs)
  const overlayLang = hud.lang === 'ENG' ? 'ENG' : 'CHI'
  if (hud.autoCombatBadge !== null) drawAutoCombatBadge(ctx, hud.font, hud.autoCombatBadge, barOffsetX, barOffsetY, overlayLang)
  if (hud.potionShortage !== null) drawPotionShortageBadge(ctx, hud.font, hud.potionShortage, barOffsetX, barOffsetY, overlayLang)
  if (hud.showXpBar) {
    const xpState = hud.buildControlBarState()
    hud.xpRate.record(xpState.xp, nowMs)
    hud.xpGains.record(xpState.xp, nowMs)
    const railExpandedAtTop =
      compactMetrics !== null &&
      resolveTouchHudContext(hud) === 'world' &&
      !hud.touchControls.utilityBarCollapsed &&
      compactMetrics.topUtilityBar.y < 36
    const gripAtTop =
      compactMetrics !== null &&
      resolveTouchHudContext(hud) === 'world' &&
      compactMetrics.utilityGrip.y < 36
    const mobileTopLeftBound =
      railExpandedAtTop && gripAtTop
        ? Math.min(compactMetrics.utilityGrip.x, compactMetrics.moreUtilityBtn.x)
        : railExpandedAtTop
          ? compactMetrics.moreUtilityBtn.x
          : gripAtTop
            ? compactMetrics.utilityGrip.x
            : profile.width
    const xpRightLimit = Math.min(automapFootprint?.titleLeft ?? profile.width, mobileTopLeftBound - 6)
    const xpFitsTopBar =
      mobileTopLeftBound >= profile.width ||
      Math.round((profile.width - 300) / 2) + 300 <= mobileTopLeftBound - 6
    if (hud.leftPanel === 'none' && hud.rightPanel === 'none' && !hud.worldPanels.escapeMenuOpen && xpFitsTopBar) {
      const gainAnchor = drawXpBar(ctx, hud.font, xpState, profile.width, overlayLang, { perHour: hud.xpRate.perHour(nowMs), mouseX: hud.mouseX, mouseY: hud.mouseY, rightLimit: xpRightLimit })
      if (gainAnchor) drawXpGains(ctx, hud.font, hud.xpGains, nowMs, gainAnchor)
    }
  }
  drawToasts(ctx, hud.font, hud.toasts, nowMs, profile.width / 2, hud.showXpBar ? 36 : 8)
  // D2Client.dll 0x6FB02D90..0x6FB02EA4 (0x6FB021A0 / 0x6FB02420 / 0x6FB02600):
  // Draw `.tbl` 0x13E9 (5097, "%d Seconds Until Game Ends") in font 0x0D (`fontingamechat`),
  // color 0x09 (`yellow`), centered horizontally at y = 0x177 (375), deferred while Diablo is dying (rem > 70).
  const endgameRemainingSec = hud.getEndgameCountdownRemainingSec113c(Date.now() / 1000)
  if (endgameRemainingSec > 0) {
    const template = resolveTblKey(`string#${ENDGAME_COUNTDOWN_TBL_ID_113C}`, overlayLang)
    const label = formatEndgameCountdownText113c(endgameRemainingSec, overlayLang, template)
    const colorName = (D2_COLOR_INDEX_TO_NAME[ENDGAME_COUNTDOWN_COLOR_ID_113C] ?? 'yellow') as D2ColorCode
    hud.font.drawText(ctx, label, Math.trunc(profile.width / 2), ENDGAME_COUNTDOWN_DRAW_Y_113C, {
      font: 'fontingamechat',
      color: colorName,
      align: 'center',
      lang: overlayLang,
    })
  }
  if (hud.hirelingTutorialPopupVisible113c) {
    const tip =
      overlayLang === 'ENG'
        ? 'Press O to open Hireling Inventory'
        : '按 O 键打开佣兵装备栏'
    hud.font.drawText(ctx, tip, Math.trunc(profile.width / 2), 92, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
  // D2Client.dll 0x6FAD7D60 (`Panel\DuroIcon.dc6`): low-durability equipment warning icon (<= 25% dura)
  const duroIconImg = hud.images.get('duroIcon') ?? null
  if (duroIconImg && hud.leftPanel === 'none' && hud.rightPanel === 'none') {
    const hasLowDurability = Object.values(hud.inventory.equipped).some(
      (it) =>
        typeof it === 'object' &&
        it !== null &&
        it.durability !== undefined &&
        it.durability.max > 0 &&
        it.durability.current / it.durability.max <= 0.25,
    )
    if (hasLowDurability) {
      const iconW = 48
      const iconH = 64
      const iconX = profile.width - iconW - 12
      const iconY = 84
      ctx.drawImage(duroIconImg, 0, 0, iconW, iconH, iconX, iconY, iconW, iconH)
    }
  }

  // 3..6. Bottom Control Panel, Globes, Belt, and Skill Hotkeys
  // When Mobile Phase 3 (#1383) D2R Compact HUD mode is active, render the 524px Demon/Angel Compact Center Bar,
  // Top-Right 6-in-1 Utility Bar, and Bottom-Right 6x2 Skill Wheel (`F1–F6` / `F7–F12`).
  if (hud.tradeHallMode) {
    // Trade Hall mode intentionally omits the bottom control bar, globes, belt, and skill speedbar.
  } else if (hud.touchControls.compactHudActive) {
    const cbState = hud.buildControlBarState()
    const safeInsets = readSafeAreaInsetsLogical(profile.width, profile.height)
    hud.touchControls.drawCompactD2rHudAndWheel(ctx, hud.font, {
      logicalWidth: profile.width,
      logicalHeight: profile.height,
      hp: Math.round(hud.hp),
      maxHp: Math.round(hud.maxHp),
      mana: Math.round(hud.mana),
      maxMana: Math.round(hud.maxMana),
      stamina: Math.round(hud.stamina),
      maxStamina: Math.round(hud.maxStamina),
      xpRatio: xpProgress(cbState),
      isRunning: hud.isRunning,
      beltExpanded: hud.belt.isExpanded,
      showGroundLabels: hud.showGroundLabels,
      unspentStatPoints: hud.charSheet.attrs.statPoints,
      unspentSkillPoints: hud.skillTree.unspentSkillPoints,
      weaponSwapSet: hud.inventory.weaponSwapSet,
      leftPanel: hud.leftPanel,
      rightPanel: hud.rightPanel,
      images: hud.images,
      hotkeys: hud.hotkeys,
      belt: hud.belt,
      context: resolveTouchHudContext(hud),
      panelOffsetY,
      lang: hud.lang,
      nowMs,
      poisoned: hud.poisoned,
      healthPotActive: hud.healthPotActive,
      potionLifePercent: hud.potionLifePercent,
      manaPotActive: hud.manaPotActive,
      potionManaPercent: hud.potionManaPercent,
      showLifeText: hud.globes.lifeTextPinned,
      showManaText: hud.globes.manaTextPinned,
      beltMaxRows: hud.belt.maxRows,
      marginRightPx: safeInsets.right,
      portraitRight: compactOpts?.portraitRight,
      itemRects: hud.itemRects,
    })
  } else {
    const activeCtrlPnlImg = is640
      ? (hud.images.get('ctrlPnl640') ?? hud.images.get('ctrlPnl') ?? null)
      : (hud.images.get('ctrlPnl') ?? null)
    const activeMiniPanelImg =
      !hud.controlBar.isMultiplayer && hud.images.get('miniPanelSingle')
        ? hud.images.get('miniPanelSingle')!
        : (hud.images.get('miniPanel') ?? null)

    ctx.save()
    ctx.translate(barOffsetX, barOffsetY)
    const effectiveSimFrame =
      hud.simFrame !== undefined ? hud.simFrame : Math.max(0, Math.floor(nowMs / 40))
    hud.syncControlBarPanels()
    hud.controlBar.draw(
      ctx,
      { ...hud.buildControlBarState(), frame: effectiveSimFrame },
      {
        ctrlPnlImg: activeCtrlPnlImg,
        runBtnImg: hud.images.get('runBtn') ?? null,
        menuBtnImg: hud.images.get('menuBtn') ?? null,
        miniPanelImg: activeMiniPanelImg,
        miniPanelBtnsImg: hud.images.get('miniPanelBtns') ?? null,
        levelBtnImg: hud.images.get('levelBtn') ?? null,
        levelSocketImg: hud.images.get('levelSocket') ?? null,
      },
      hud.font,
    )

    // 4. Life & Mana Globes (`Hlthmana.dc6` + `overlap.dc6`)
    hud.globes.draw(
      ctx,
      {
        hp: hud.hp,
        maxHp: hud.maxHp,
        mana: hud.mana,
        maxMana: hud.maxMana,
        poisoned: hud.poisoned,
        healthPotActive: hud.healthPotActive,
        potionLifePercent: hud.potionLifePercent,
        manaPotActive: hud.manaPotActive,
        potionManaPercent: hud.potionManaPercent,
        frame: effectiveSimFrame,
        isDead: hud.isDead,
      },
      {
        lifeImg: hud.images.get('globeLife') ?? null,
        manaImg: hud.images.get('globeMana') ?? null,
        poisonImg: hud.images.get('globePoison') ?? null,
        overlapLeftImg: hud.images.get('overlapLeft') ?? null,
        overlapRightImg: hud.images.get('overlapRight') ?? null,
      },
      hud.font,
    )

    // 5. 4x4 Belt & Pop-up Belt (`ctrlpnl_popbelt.dc6`, D2Client.dll 0x6FAD8DC0)
    hud.belt.draw(
      ctx,
      {
        popbeltImg: hud.images.get('popbelt') ?? null,
        itemsAtlasImg: hud.images.get('itemsAtlas') ?? null,
        itemRects: hud.itemRects,
      },
      hud.font,
      {
        escapeMenuOpen: Boolean(hud.escapeMenuOpen),
        uninterruptableState: Boolean(hud.uninterruptableState),
        cursorItem: hud.inventory.cursorItem,
        hotkeyLabels: hud.beltHotkeyLabels,
      },
    )

    // 6. Left & Right Active Skill Slots & Speedbar Popup (`spellsel.cpp`) — drawn above belt so speedbar popup & tooltips are never occluded
    if (hud.maxMana > 0 || hud.mana > 0) {
      hud.hotkeys.currentMana = hud.mana
    }
    hud.hotkeys.draw(
      ctx,
      hud.images.get('genericSkills') ?? null,
      hud.font,
      Boolean(hud.inventory.equipped.weapon1),
    )

    // 6b. 1.13c Quest Alert button (`UI 0x11`, `D2Client.dll` `0x6face5f0`)
    const alertRect = hud.getQuestAlertBarLocalRect()
    if (alertRect && hud.questAlert) {
      const label = requireTbl('CfgQuestLog', hud.lang)
      const textW = hud.font.measureText(label, 'font16')
      const labelX = alertRect.x1 + 1 + 17 - Math.trunc(textW / 2)
      hud.font.drawText(ctx, label, labelX, alertRect.yText, {
        font: 'font16',
        color: 'white',
        align: 'left',
      })
      const socketImg = hud.images.get('levelSocket') ?? null
      if (socketImg) {
        ctx.drawImage(socketImg, alertRect.x1, alertRect.y2 - 36)
      }
      const btnImg = hud.images.get('levelBtn') ?? null
      if (btnImg) {
        const frame =
          hud.questAlert.alertPressed && hud.hitTestQuestAlert(hud.mouseX, hud.mouseY) ? 1 : 0
        ctx.drawImage(btnImg, frame * 30, 0, 30, 30, alertRect.x1 + 3, alertRect.y2 - 34, 30, 30)
      }
    }
    ctx.restore()
  }

  // 6c. In-Game Chat Input Box (`D2Client.dll` `0x6fb20140` `CHAT_DrawChatInputBox` + `0x6fb1ef20` `CHAT_DrawCursor`)
  hud.renderChatInputBox(ctx, profile.width, profile.height, nowMs)

  // 7. Top-Center Monster Target Health Bar & Plaque (`D2Client.dll` `0x6FB70850` + Mobile Phase 2 Cone Target Fallback)
  const effectiveTargetMonster =
    hud.targetMonster ??
    (hud.touchControls.enabled && hud.touchControls.lockedMonster !== null
      ? toMonsterTargetHudInfo(hud.touchControls.lockedMonster.candidate)
      : null)
  hud.worldPanels.drawMonsterTargetBar(ctx, effectiveTargetMonster, hud.font, {
    leftPanelOpen: hud.leftPanel !== 'none',
    rightPanelOpen: hud.rightPanel !== 'none',
    canvasWidth: profile.width,
  })

  // 7b. Mobile Left-Thumb Dynamic / Fixed Joystick Overlay (Mobile Phase 2, Issue #1382)
  if (hud.touchControls.enabled && resolveTouchHudContext(hud) === 'world') {
    hud.touchControls.drawJoystick(
      ctx,
      hud.font,
      hud.lang,
      profile.width,
      profile.height,
      nowMs,
      hud.images.get('mobileHudAtlas'),
    )
  }

  // 8. Town NPC Stone Interaction Menu (`npcmenu.cpp` + `dialog.cpp` + `boxpieces.dc6`)
  if (
    (hud.worldPanels.npcMenu || hud.worldPanels.npcSpeech !== null) &&
    hud.leftPanel !== 'hire' &&
    hud.worldPanels.activePanel !== 'hire'
  ) {
    hud.worldPanels.drawNpcMenu(
      ctx,
      hud.font,
      {
        boxPiecesImg: hud.images.get('boxPieces') ?? null,
        focus16Img: hud.images.get('focus16') ?? null,
      },
      profile.width,
      profile.height,
    )
  }

  // 8b. Cursor-anchored NPC transaction confirmation modal (`D2Client.dll 0x6FAF7500`)
  if (hud.worldPanels.npcConfirmDialog) {
    hud.worldPanels.drawNpcConfirmDialog(
      ctx,
      hud.font,
      hud.images.get('boxPieces') ?? null,
      profile.width,
      profile.height,
    )
  }

  // 8c. Red S2C 0x2A NPCTransaction error popup (`D2Client.dll 0x6FAFB420`/`0x6FAFB5D0`, TBL `0x0D4B` Continue)
  if (hud.worldPanels.npcTransactionErrorModal) {
    hud.worldPanels.drawNpcTransactionErrorModal(
      ctx,
      hud.font,
      hud.images.get('boxPieces') ?? null,
      profile.width,
      profile.height,
    )
  }

  // 10. Hover Tooltips (Inventory / Equipment / Stash / Cube / Vendor / Merc / Trade / Quest Reward / Skill Tree)
  // Suppress PC hover item tooltip while mobile Tap-to-Inspect comparison card overlay (#1384 / #1969) is open.
  if (
    (hud.rightPanel === 'inv' ||
      hud.leftPanel === 'stash' ||
      hud.leftPanel === 'cube' ||
      hud.leftPanel === 'vendor' ||
      hud.leftPanel === 'merc' ||
      hud.leftPanel === 'trade' ||
      hud.leftPanel === 'imbue' ||
      hud.leftPanel === 'add_sockets' ||
      hud.leftPanel === 'personalize' ||
      hud.leftPanel === 'orifice') &&
    hud.inventory.hoveredItem &&
    !hud.inventory.cursorItem &&
    !(hud.touchControls.enabled && hud.touchControls.selectedPanelItem !== null)
  ) {
    hud.worldPanels.drawItemTooltip(
      ctx,
      hud.inventory.hoveredItem,
      hud.font,
      hud.leftPanel === 'vendor',
      profile.width,
      profile.height,
    )
  }
  if (hud.leftPanel === 'char' && hud.charSheet.showStatGainTooltips && hud.charSheet.hoveredStat) {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    hud.charSheet.drawStatTooltip(ctx, hud.font, profile.width - deltaLeft - 8)
    ctx.restore()
  }
  if (hud.leftPanel === 'char' && hud.charSheet.showDamageFormulaTooltips && hud.charSheet.hoveredDamageHand) {
    ctx.save()
    ctx.translate(deltaLeft, panelOffsetY)
    hud.charSheet.drawDamageTooltip(ctx, hud.font, profile.width - deltaLeft - 8)
    ctx.restore()
  }
  if (hud.rightPanel === 'skill' && hud.skillTree.hoveredSkill) {
    ctx.save()
    ctx.translate(deltaRight, panelOffsetY)
    hud.skillTree.drawSkillTooltip(ctx, hud.font, 8 - deltaRight)
    ctx.restore()
  }

  // 10a-mobile. Mobile Phase 4 (#1384): Tap-locked Item Inspection, Equipped-vs-Selected Comparison Card & Context Action Bar
  if (hud.touchControls.enabled && hud.touchControls.selectedPanelItem !== null) {
    hud.touchControls.drawSelectedItemContextOverlay(ctx, hud.font, {
      logicalWidth: profile.width,
      logicalHeight: profile.height,
      leftPanel: hud.leftPanel,
      rightPanel: hud.rightPanel,
      vendorMode: hud.worldPanels.vendorMode,
      equipped: hud.inventory.equipped,
      images: hud.images,
      lang: hud.lang,
    })
  }

  // 10b. Gold dialog (drop / deposit / withdraw)
  hud.drawGoldDialog(ctx)

  // 10c. Authentic In-Game Escape Menu (`D2Client.dll` `gmenu.cpp` `0x6fb15230`)
  if (hud.worldPanels.escapeMenuOpen) {
    hud.worldPanels.drawEscapeMenu(ctx, profile.width, profile.height, nowMs, {
      escOptionsImg: hud.images.get('escOptions') ?? null,
      escExitImg: hud.images.get('escExit') ?? null,
      escReturnImg: hud.images.get('escReturn') ?? null,
      pentSpinImg: hud.images.get('pentSpin') ?? null,
      boxPiecesImg: hud.images.get('boxPieces') ?? null,
      textSlidImg: hud.images.get('textSlid') ?? null,
      focus16Img: hud.images.get('focus16') ?? null,
      btnMediumImg: hud.images.get('btnMedium') ?? null,
      font: hud.font,
    })
  }

  // 10c-2. Level entry title (`D2Client.dll` `0x6fb6f0d0`, called from the UI draw at `0x6fb73aa1` after the
  // escape menu `0x6fb15230`): "Entering The Blood Moor", 120 frames, centred at (W/2, H/2 - 0x8c).
  if (!hud.tradeHallMode) {
    renderLevelEntryTitle113c(
      ctx,
      hud.levelEntryTitle,
      hud.resolveLevelEntryLevelId(),
      hud.levelEntryQuestSource,
      hud.images.get('levelEntryTitles') ?? null,
      hud.state.ready,
      nowMs,
      profile.width,
      profile.height,
    )
  }

  // 10d. Authentic Death Presentation (`D2Client.dll 0x6FB6EE60..0x6FB6F0B2`):
  // No full-screen red scrim; D2Win.#10138 takes BOTTOM Y (W/2 - img.width/2 - 1, bottomY - img.height).
  if (hud.isDead || Boolean(hud.worldPanels.isDead)) {
    const centerX = Math.trunc(profile.width / 2)
    let curY = Math.trunc(profile.height / 2) - 0x5e
    ctx.save()
    const hardcoreImg = hud.images.get('deathHardcore')
    const instImg = hud.images.get('deathInst')

    if (hardcoreImg) {
      ctx.drawImage(
        hardcoreImg,
        centerX - Math.trunc(hardcoreImg.width / 2) - 1,
        curY - hardcoreImg.height,
      )
    } else {
      hud.font.drawText(
        ctx,
        hud.lang === 'CHI' ? '你已經死了' : 'YOU HAVE DIED',
        centerX,
        curY,
        {
          font: 'fontexocet10',
          color: 'red',
          align: 'center',
          lang: hud.lang,
        },
      )
    }

    curY += 0x30
    if (instImg) {
      ctx.drawImage(
        instImg,
        centerX - Math.trunc(instImg.width / 2) - 1,
        curY - instImg.height,
      )
    } else {
      hud.font.drawText(
        ctx,
        hud.lang === 'CHI' ? '請按 ESC 繼續' : 'PRESS ESC TO CONTINUE.',
        centerX,
        curY,
        {
          font: 'font16',
          color: 'red',
          align: 'center',
          lang: hud.lang,
        },
      )
    }

    const isHardcore = Boolean(hud.isHardcore || hud.worldPanels.gameHardcore)
    const goldLost = Math.trunc(hud.goldLost ?? 0)
    const difficulty = Math.trunc(hud.difficulty ?? 0)
    // Line 3 (`0x6FB6EF9E..0x6FB6F049`): Hardcore TBL 0x13E8, else if STAT_GOLDLOST (0xAF) != 0 -> TBL 0x13E6.
    let line3: string | null = null
    if (isHardcore) {
      line3 = requireTbl('string#5096', hud.lang)
    } else if (goldLost !== 0) {
      line3 = requireTbl('string#5094', hud.lang).replace('%d', String(goldLost))
    }
    if (line3) {
      curY += 0x30
      hud.font.drawText(ctx, line3, centerX, curY, {
        font: 'font30',
        color: 'red',
        align: 'center',
        lang: hud.lang,
      })
    }
    // Line 4 (`0x6FB6F04E..0x6FB6F0B2`): difficulty > 0 (NM/Hell) && !Hardcore -> TBL 0x13E7.
    if (difficulty > 0 && !isHardcore) {
      curY += 0x30
      hud.font.drawText(ctx, requireTbl('string#5095', hud.lang), centerX, curY, {
        font: 'font30',
        color: 'red',
        align: 'center',
        lang: hud.lang,
      })
    }
    ctx.restore()
  }

  // 11. Authentic Hand / Trade Cursor & Held Item at Hotspot
  // (on the dedicated cursor layer when present — see renderCursorLayer)
  if (hud.cursorCanvas === null) {
    hud.renderCursor(ctx, nowMs)
  }
}
