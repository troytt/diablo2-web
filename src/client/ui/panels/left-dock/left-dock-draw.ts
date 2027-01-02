import type { WorldPanelsContext } from '../../world-panels-context.ts'
import type { D2FontRenderer, D2ColorCode } from '../../font.ts'
import {
  drawCursorFootprintPreview113c,
  drawGridItemBackdropCells113c,
  drawItemSocketOverlay,
  drawPanelGoldBox113c,
  resolveGridItemTintIndex113c,
  resolveItemSpriteRect,
  type InventoryPanel,
} from '../../inventory.ts'
import { drawResolvedItemIcon } from '../../item-icon-renderer.ts'
import { requireTbl } from '../../../i18n/lang.ts'
import { BAKED_UI_MANIFEST } from '../../../../common/items/baked-ui-meta.ts'
import {
  buildQuestLogPage,
  trueTombSymbolFrame113c,
  QUEST_STATE_BOX_GRAYED_MASK,
  INVPS_FRAME_W,
  INVPS_FRAME_H,
  INVPS_DRAW_REL_X,
  INVPS_DRAW_REL_BOTTOM_Y,
} from '../../../world/quest-log-state.ts'
import { D2_COLOR_INDEX_TO_NAME } from '../../../../common/chat/chat-113c.ts'
import {
  type LeftDockPanelKind,
  BARKSCROLL_RUNE_POS,
  BARKSCROLL_GLOW_POS,
  BARKSCROLL_STEP_THRESHOLDS,
  STONE_BOX_BG_FILL,
  BUTTON_HOVER_BOX_PAD_X,
  BUTTON_HOVER_BOX_MIN_W,
  BUTTON_HOVER_BOX_H,
  BUTTON_HOVER_TEXT_OFFSET_Y,
  VENDOR_BUTTON_HOVER_ANCHOR_Y,
  VENDOR_STATUS_TEXT_POS,
  ACT_TAB_LAYOUT,
  CLASSIC_QUEST_TAB_LAYOUT,
  QUEST_SOCKET_DC6_FRAME,
  questIconTopLeft113c,
  questSocketTopLeft113c,
  getStashGridOrigin113c,
  STASH_DEPOSIT_ALL_BTN,
  CUBE_PANEL_ORIGIN,
  CUBE_GRID_ORIGIN,
  CUBE_TRANSMUTE_BTN_BOUNDS,
  CUBE_CLOSE_BTN_BOUNDS,
  VENDOR_GRID_ORIGIN,
  VENDOR_BUTTON_TABLE_X,
  VENDOR_BUTTON_DRAW_Y,
  VENDOR_BUTTON_SPECS,
  resolveVendorButtonLayout,
  VENDOR_TABS,
  isUseItemPanel,
} from '../panel-layout-constants.ts'
import {
  questFlagWordIndex,
  getActQuests,
  resolveWaypointName,
  getActWaypoints,
  getWaypointRowOffsetY,
  getWaypointTextOffsetY,
} from '../quest-waypoint-data.ts'

function drawStashDepositAllButton(ctx: CanvasRenderingContext2D, font: D2FontRenderer, ox: number, oy: number, label: string): void {
  const { relX0, relX1, relY0, relY1 } = STASH_DEPOSIT_ALL_BTN
  const [x, y, w, h] = [ox + relX0, oy + relY0, relX1 - relX0, relY1 - relY0]
  ctx.fillStyle = STONE_BOX_BG_FILL
  ctx.fillRect(x, y, w, h)
  ctx.strokeStyle = '#8c7448'
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1)
  font.drawText(ctx, label, x + w / 2, y + h - 6, { font: 'font16', color: 'gold', align: 'center' })
}

export function drawLeftDockPanelImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  kind: Exclude<LeftDockPanelKind, 'none' | 'char'>,
  assets: {
    borderLeftImg: HTMLImageElement | null
    questBgImg: HTMLImageElement | null
    waypointBgImg: HTMLImageElement | null
    stashBgImg: HTMLImageElement | null
    cubeBgImg: HTMLImageElement | null
    vendorBgImg: HTMLImageElement | null
    vendorTabsImg?: HTMLImageElement | null
    buySellBtnImg: HTMLImageElement | null
    goldCoinBtnImg?: HTMLImageElement | null
    miniConvertImg?: HTMLImageElement | null
    questsAtlasImg?: HTMLImageElement | null
    questSocketsImg?: HTMLImageElement | null
    questLastImg?: HTMLImageElement | null
    scroinBgImg?: HTMLImageElement | null
    scroinRunesImg?: HTMLImageElement | null
    scroinGlowImg?: HTMLImageElement | null
    horadricBgImg?: HTMLImageElement | null
    upgradeBgImg?: HTMLImageElement | null
    invpsImg?: HTMLImageElement | null
    recipeScrollBgImg?: HTMLImageElement | null
    mercBgImg?: HTMLImageElement | null
    invArmorImg?: HTMLImageElement | null
    invHelmGloveImg?: HTMLImageElement | null
    invWeaponsImg?: HTMLImageElement | null
    partyBgImg?: HTMLImageElement | null
    partyButtonsImg?: HTMLImageElement | null
    partyBoxesImg?: HTMLImageElement | null
    partyBarImg?: HTMLImageElement | null
    nowMs?: number
    itemsAtlasImg?: HTMLImageElement | null
    waypointTabsImg?: HTMLImageElement | null
    waypointTabsClassicImg?: HTMLImageElement | null
    waypointIconsImg?: HTMLImageElement | null
    questTabsImg?: HTMLImageElement | null
    questTabsClassicImg?: HTMLImageElement | null
    inventory?: InventoryPanel | null
  },
  font: D2FontRenderer,
): void {
  // useitem.cpp windows draw only their inset + buttons (no border frame, no close button).
  if (isUseItemPanel(kind)) {
    this.renderActiveLeftPanel(ctx, kind, font, {
      horadricBgImg: assets.horadricBgImg,
      upgradeBgImg: assets.upgradeBgImg,
      buySellBtnImg: assets.buySellBtnImg,
      itemsAtlasImg: assets.itemsAtlasImg,
    })
    return
  }

  // 1. Left 800x600 Gothic Stone Border (`800BorderFrame.dc6` frames 0..4)
  if (assets.borderLeftImg) {
    ctx.drawImage(assets.borderLeftImg, 0, 0)
  }

  const ox = 80
  const oy = 60

  const isEn = this.lang === 'ENG'

  if (kind === 'quest') {
    if (assets.questBgImg) ctx.drawImage(assets.questBgImg, ox, oy)
    // D2Client.dll 0x6FACF054..0x6FACF193: Quest Log tabs test quests 7/15/23/(26&&expansion) independently.
    const questTabsImg =
      assets.questTabsImg !== undefined ? assets.questTabsImg : this.getQuestTabsImage()
    const validQuestTabs = this.assertValidUiImage(questTabsImg, 'questTabsImg')
    const classicCandidate =
      !this.gameExpansion
        ? assets.questTabsClassicImg !== undefined
          ? assets.questTabsClassicImg
          : (typeof this.getClassicQuestTabsImage === 'function'
              ? this.getClassicQuestTabsImage()
              : null)
        : null
    const useClassicSheet = Boolean(
      classicCandidate && classicCandidate.complete !== false && (classicCandidate.naturalWidth ?? 0) > 0,
    )
    const tabSheet = useClassicSheet ? classicCandidate! : validQuestTabs
    const tabFrameW = useClassicSheet ? CLASSIC_QUEST_TAB_LAYOUT.frameWidth : ACT_TAB_LAYOUT.frameWidth
    const tabFrameH = useClassicSheet ? CLASSIC_QUEST_TAB_LAYOUT.height : ACT_TAB_LAYOUT.height
    const maxQuestTabs = this.gameExpansion ? 5 : 4
    const tabOffsets = this.gameExpansion
      ? [0x05, 0x43, 0x81, 0xbf, 0xfd]
      : CLASSIC_QUEST_TAB_LAYOUT.offsets
    if (this.selectedActTab > maxQuestTabs) {
      this.selectedActTab = maxQuestTabs
      this.selectedQuestIdx = -1
    }
    for (let i = 0; i < maxQuestTabs; i++) {
      const act = i + 1
      if (!this.isQuestActTabVisible113c(act)) continue
      const active = this.selectedActTab === act
      const frameIdx = active ? i * 2 : i * 2 + 1
      const sx = frameIdx * tabFrameW
      const tx = ox + (tabOffsets[i] ?? (ACT_TAB_LAYOUT.startXOffset + i * ACT_TAB_LAYOUT.strideX))
      ctx.drawImage(
        tabSheet,
        sx,
        0,
        tabFrameW,
        tabFrameH,
        tx,
        oy + ACT_TAB_LAYOUT.topYOffset,
        tabFrameW,
        tabFrameH,
      )
    }

    const quests = getActQuests(this.selectedActTab)
    if (this.selectedQuestIdx >= quests.length) {
      this.selectedQuestIdx = -1
    }

    const atlas = this.assertValidUiImage(
      assets.questsAtlasImg !== undefined ? assets.questsAtlasImg : this.getQuestsAtlasImage(),
      'questsAtlasImg',
    )
    const questSocketsImg =
      assets.questSocketsImg !== undefined ? assets.questSocketsImg : this.getQuestSocketsImage()
    const questLastImg =
      assets.questLastImg !== undefined ? assets.questLastImg : this.getQuestLastImage()

    for (let i = 0; i < 6; i++) {
      // In Act 4, sockets 3, 4, 5 (indices 3, 4, 5) are unassigned
      if (i >= quests.length) {
        continue
      }
      const q = quests[i]!
      const status = this.getQuestStatus(q)
      const selected = this.selectedQuestIdx === i && status !== 'locked'
      const pressed = this.pressedQuestSlot === i && status !== 'locked'
      let displayState = this.getQuestDisplayState(q)
      let rectKey = q.iconKey
      let mouseDownShift = false
      if (displayState === 0) {
        // D2Client.dll 0x6FACF26E..0x6FACF36C: 25-frame completion animation (>100ms/frame), sound 0x0E on frame 1 (expansion),
        // ack bit 12 + C2S 0x58 once frame >= 25 (0x19).
        let frame = this.questAnimFrames[i]!
        if (frame >= 25) {
          const fidx = questFlagWordIndex(q)
          if (fidx < this.serverQuestFlags.length) {
            this.serverQuestFlags[fidx] = ((this.serverQuestFlags[fidx] ?? 0) | QUEST_STATE_BOX_GRAYED_MASK) & 0xffff
          }
          this.questDisplayStates.set(q.id, 1)
          this.onQuestAnimationAck?.(fidx)
          frame = 24
          displayState = 1
        }
        const animKey = `${q.iconKey}_f${frame}`
        rectKey = animKey in BAKED_UI_MANIFEST.questRects
          ? animKey
          : frame >= 24 && `${q.iconKey}_done` in BAKED_UI_MANIFEST.questRects
            ? `${q.iconKey}_done`
            : q.iconKey
        if (displayState === 0) {
          const now = assets.nowMs ?? (typeof performance !== 'undefined' ? performance.now() : 0)
          const last = this.questAnimLastTickMs[i]!
          if (last === 0) {
            this.questAnimLastTickMs[i] = now
          } else if (now - last > 0x64) {
            this.questAnimLastTickMs[i] = now
            this.questAnimFrames[i] = frame + 1
            if (frame + 1 === 1 && this.gameExpansion) {
              this.onPlayUiSound?.(0x0e)
            }
          }
        }
      } else if (displayState === 1) {
        // D2Client.dll 0x6FACF371..0x6FACF418: completed static; mouse-down uses questdone.dc6 + y-1 shift ([0x6FBAA3FC]=-1).
        if (pressed) {
          const donePressedKey = `${q.iconKey}_done_pressed`
          rectKey = donePressedKey in BAKED_UI_MANIFEST.questRects ? donePressedKey : `${q.iconKey}_done`
          mouseDownShift = true
        } else {
          rectKey = `${q.iconKey}_done`
        }
      } else if (displayState === 3) {
        // D2Client.dll 0x6FACF4AC..0x6FACF4CE: active; frame 0x19 (_pressed) ONLY while mouse-down pressed (`0x6FBD23F5`).
        rectKey =
          pressed && `${q.iconKey}_pressed` in BAKED_UI_MANIFEST.questRects
            ? `${q.iconKey}_pressed`
            : q.iconKey
      } else {
        rectKey =
          `${q.iconKey}_unstarted` in BAKED_UI_MANIFEST.questRects
            ? `${q.iconKey}_unstarted`
            : q.iconKey
      }
      const rect = BAKED_UI_MANIFEST.questRects[rectKey]
      if (!rect) {
        throw new Error(`Missing quest icon sprite rect: ${rectKey}`)
      }
      // D2Client.dll 0x6facf2c1..0x6facf4e0: icon DC6 bottom-left anchored at slot table `0x6fba8100` (drawX, drawY).
      const icon = questIconTopLeft113c(i, mouseDownShift)
      ctx.drawImage(atlas, rect.x, rect.y, rect.w, rect.h, ox + icon.x, oy + icon.y, rect.w, rect.h)

      // D2Client.dll 0x6facf4f3..0x6facf558: questsockets.dc6 overlay drawn after the icon, 1px higher when selected.
      if (questSocketsImg) {
        const socketFrame = selected ? 1 : 0
        const sw = QUEST_SOCKET_DC6_FRAME.width
        const sh = QUEST_SOCKET_DC6_FRAME.height
        const socket = questSocketTopLeft113c(i, selected)
        ctx.drawImage(questSocketsImg, socketFrame * sw, 0, sw, sh, ox + socket.x, oy + socket.y, sw, sh)
      }
    }

    const activeQ = this.selectedQuestIdx >= 0 ? quests[this.selectedQuestIdx] : undefined
    if (activeQ) {
      // D2Client.dll 0x6facf589..0x6facf5e3 (Issue #1008): the A2Q6 True Tomb symbol (invps.dc6) is drawn
      // BEFORE the title / body text (0x6facf65d..0x6facf73a), with drawMode 3 (DRAWMODE_MODULATE).
      if (activeQ.id === 'a2q6' && this.hasServerQuestState) {
        const bitIdx = questFlagWordIndex(activeQ)
        const page = buildQuestLogPage({
          row: bitIdx,
          playerWords: this.serverQuestFlags,
          gameWords: this.serverGameQuestFlags,
          status: this.serverQuestStatusBytes[bitIdx] ?? 0,
          den: this.denMonstersRemaining,
          barbs: this.questBarbsRemaining,
        })
        const tombFrame = trueTombSymbolFrame113c(activeQ.id, page, this.tombOffset)
        if (tombFrame !== null) {
          const invpsImg = this.assertValidUiImage(
            assets.invpsImg !== undefined ? assets.invpsImg : this.getInvpsImage(),
            'invpsImg',
          )
          ctx.save()
          ctx.globalCompositeOperation = 'screen'
          ctx.drawImage(
            invpsImg,
            tombFrame * INVPS_FRAME_W,
            0,
            INVPS_FRAME_W,
            INVPS_FRAME_H,
            ox + INVPS_DRAW_REL_X,
            oy + INVPS_DRAW_REL_BOTTOM_Y - INVPS_FRAME_H,
            INVPS_FRAME_W,
            INVPS_FRAME_H,
          )
          ctx.restore()
        }
      }
      // D2Client.dll 0x6FACF5E8: SetFont(8) = FontFormal11 for both quest title (`0x6FACF65D..0x6FACF6A2`)
      // and description body (`0x6FACF6A7..0x6FACF73A`):
      // - Title skips stringId 0xE8C (`qstsnull`), always renders in color 0 (`white`) centered at `(ox + 0xA0, oy + 0xF8)` (`ox + 160, oy + 248`).
      // - Body is hidden while `bSpeaking` (`this.questSpeaking`, `[0x6FBD23F3] != 0`), wraps at `0x10E` (270px),
      //   and draws from `(ox + 16, oy + 270)` (`[0x6FBAA3F4] = 16`, `[0x6FBAA3EC] = 270`) with `lineH = 20` (`0x14`) and no 6-line cap.
      const qInfo = this.getQuestDisplayText(activeQ)
      if (activeQ.titleKey !== 'qstsnull' && qInfo.title && qInfo.title !== 'qstsnull') {
        font.drawText(ctx, qInfo.title, ox + 160, oy + 248, {
          font: 'fontformal11',
          color: 'white',
          align: 'center',
        })
      }
      if (!this.questSpeaking && qInfo.body) {
        this.drawWrappedText(
          ctx,
          font,
          qInfo.body,
          ox + 16,
          oy + 270,
          270,
          20,
          Number.POSITIVE_INFINITY,
          'fontformal11',
        )
      }
    }

    if (questLastImg) {
      const lastFrame = this.pressedQuestButton === 'speech' ? 1 : 0
      // D2Client.dll 0x6FACF865..0x6FACF885: questlast.dc6 bottom at oy + 422 -> top at oy + 391 (height 31).
      ctx.drawImage(questLastImg, lastFrame * 28, 0, 28, 31, ox + 226, oy + 391, 28, 31)
    }
    if (assets.buySellBtnImg) {
      const closeFrame = this.pressedCloseKind === 'quest' ? 11 : 10
      ctx.drawImage(assets.buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 278, oy + 386, 32, 32)
    }

    // D2Client.dll 0x6FACF7EC (close button hover 0x1030) & 0x6FACF89C (speech button hover 0xE88):
    // SetFont(9) = FontExocet10, centered via D2Win.#10186 at `(ox + 296, oy + 385)` (Close) & `(ox + 241, oy + 385)` (Replay).
    if (this.hoveredQuestButton === 'speech' || this.hoveredQuestButton === 'close') {
      const hoverText =
        this.hoveredQuestButton === 'speech'
          ? this.resolveCanonicalQuestStateText('strplaylast')
          : this.resolveCanonicalQuestStateText('strClose')
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'fontexocet10') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      const centerX = this.hoveredQuestButton === 'speech' ? ox + 241 : ox + 296
      const anchorY = oy + 385
      const boxX = Math.round(centerX - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, centerX, anchorY - 5, {
        font: 'fontexocet10',
        color: 'white',
        align: 'center',
      })
    }
  } else if (kind === 'waypoint') {
    if (assets.waypointBgImg) ctx.drawImage(assets.waypointBgImg, ox, oy)
    this.drawActTabs(
      ctx,
      ox,
      oy,
      font,
      assets.waypointTabsImg !== undefined ? assets.waypointTabsImg : this.getWaypointTabsImage(),
      !this.gameExpansion
        ? assets.waypointTabsClassicImg !== undefined
          ? assets.waypointTabsClassicImg
          : (typeof this.getClassicWaypointTabsImage === 'function'
              ? this.getClassicWaypointTabsImage()
              : null)
        : null,
    )
    const wps = getActWaypoints(this.selectedActTab)

    for (let i = 0; i < wps.length; i++) {
      const wp = wps[i]!
      const rowY = getWaypointRowOffsetY(i)
      const wy = oy + rowY
      const isHovered = this.hoveredWaypointIdx === i
      const isUnlocked = this.isWaypointUnlocked(wp)
      const isCurrent = isUnlocked && this.isCurrentWaypoint(wp)

      if (isUnlocked) {
        const waypointIconsImg = this.assertValidUiImage(
          assets.waypointIconsImg !== undefined ? assets.waypointIconsImg : this.getWaypointIconsImage(),
          'waypointIconsImg',
        )
        // 1.13c (issue #933): frames 1/4 are the pressed cells — shown only while the
        // row is held down; hovering keeps the raised icon and only brightens the label.
        const isPressed = this.pressedWaypointIdx === i
        const iconFrameIdx = isCurrent ? (isPressed ? 1 : 0) : (isPressed ? 4 : 3)
        const iconSx = iconFrameIdx * 30
        ctx.drawImage(waypointIconsImg, iconSx, 0, 30, 30, ox + 17, wy + 1, 30, 30)
      }

      const wpName = resolveWaypointName(wp.levelId, this.lang)
      font.drawText(ctx, wpName, ox + 80, oy + getWaypointTextOffsetY(i), {
        font: 'fontexocet10',
        color: isUnlocked ? (isHovered ? 'white' : 'gold') : 'gray',
      })
    }
  } else if (kind === 'stash') {
    if (assets.stashBgImg) ctx.drawImage(assets.stashBgImg, ox, oy)
    // D2Client.dll 0x6FB3CFB0(0) (`0x6FB3D137..0x6FB3D2DF`):
    // Draws Panel\goldcoinbtn.dc6 at (ox + 0x4B, oy + 22 LoD / oy + 218 Classic) with pressed frame 1 & y+1,
    // and plain '%d' STAT_GOLDBANK left-aligned in Font16 at (ox + 0xA5, oy + 40 LoD / oy + 236 Classic).
    drawPanelGoldBox113c(ctx, font, 0, {
      ox,
      oy,
      gold: this.stashGold,
      goldCoinBtnImg:
        assets.goldCoinBtnImg !== undefined ? assets.goldCoinBtnImg : this.getGoldCoinBtnImage(),
      pressed: this.pressedStashGoldButton,
      expansion: this.gameExpansion,
      lang: this.lang,
    })

    if (this.stashDepositAllEnabled) drawStashDepositAllButton(ctx, font, ox, oy, this.lang === 'ENG' ? 'Deposit All' : '全部存入')

    // Stash grid cell borders (6x4 Classic / 6x8 LoD per D2Client.dll 0x6FB458FF..0x6FB4590F)
    const stashOrigin = getStashGridOrigin113c(this.gameExpansion)
    for (let r = 0; r < stashOrigin.rows; r++) {
      for (let c = 0; c < stashOrigin.cols; c++) {
        const cx = stashOrigin.x + c * stashOrigin.cellPx
        const cy = stashOrigin.y + r * stashOrigin.cellPx
        ctx.strokeStyle = 'rgba(64, 52, 38, 0.4)'
        ctx.strokeRect(cx + 0.5, cy + 0.5, stashOrigin.cellPx - 1, stashOrigin.cellPx - 1)
      }
    }

    // Draw items stored in stash
    const playerCtx = this.getEffectivePlayerContext()
    const stashCursorItem = (assets.inventory ?? this.activePlayerInventory)?.cursorItem ?? null
    const hasCursorItem = Boolean(stashCursorItem)
    const atlas =
      this.stashItems.length > 0
        ? this.assertValidUiImage(
            assets.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
            'itemsAtlasImg',
          )
        : (assets.itemsAtlasImg ?? null)
    for (const placed of this.stashItems) {
      const gx = stashOrigin.x + placed.col * stashOrigin.cellPx
      const gy = stashOrigin.y + placed.row * stashOrigin.cellPx
      const gw = placed.item.invWidth * stashOrigin.cellPx
      const gh = placed.item.invHeight * stashOrigin.cellPx
      const isHovered = this.hoveredStashItem?.item.id === placed.item.id

      const tintIdx = resolveGridItemTintIndex113c(placed.item, playerCtx, {
        isHovered,
        hasCursorItem,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        stashOrigin,
        placed.col,
        placed.row,
        placed.item.invWidth,
        placed.item.invHeight,
        tintIdx,
      )

      const rect = resolveItemSpriteRect(placed.item, BAKED_UI_MANIFEST.itemRects)
      if (!rect) {
        throw new Error(`Missing item sprite rect for stash item: ${placed.item.code}`)
      }
      const scale = Math.min(gw / rect.w, gh / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = gx + Math.round((gw - dw) / 2)
      const dy = gy + Math.round((gh - dh) / 2)
      drawResolvedItemIcon(ctx, placed.item, dx, dy, dw, dh, atlas, rect)

      drawItemSocketOverlay(ctx, placed.item, gx, gy, gw, gh, {
        itemsAtlasImg: atlas,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        isHovered,
      })
    }
    // D2Client.dll 0x6fb45b9f..0x6fb45c26: held-item placement preview, after the item pass.
    drawCursorFootprintPreview113c(
      ctx,
      this.lastMouse,
      stashOrigin,
      stashCursorItem,
      this.stashItems,
      this.lastValidStashFootprint as never,
      {
        container: 'stash',
        onValidPlacement: (p) => { this.lastValidStashFootprint = p },
      },
    )
  } else if (kind === 'cube') {
    if (assets.cubeBgImg) ctx.drawImage(assets.cubeBgImg, ox, oy)

    // 3x4 Horadric Cube grid cell borders (`Inventory.txt` Transmogrify Box1)
    for (let r = 0; r < CUBE_GRID_ORIGIN.rows; r++) {
      for (let c = 0; c < CUBE_GRID_ORIGIN.cols; c++) {
        const cx = CUBE_GRID_ORIGIN.x + c * CUBE_GRID_ORIGIN.cellPx
        const cy = CUBE_GRID_ORIGIN.y + r * CUBE_GRID_ORIGIN.cellPx
        ctx.strokeStyle = 'rgba(64, 52, 38, 0.4)'
        ctx.strokeRect(cx + 0.5, cy + 0.5, CUBE_GRID_ORIGIN.cellPx - 1, CUBE_GRID_ORIGIN.cellPx - 1)
      }
    }

    // Draw items stored in Horadric Cube
    const playerCtx = this.getEffectivePlayerContext()
    const hasCursorItem = Boolean((assets.inventory ?? this.activePlayerInventory)?.cursorItem)
    const atlas =
      this.cubeItems.length > 0
        ? this.assertValidUiImage(
            assets.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
            'itemsAtlasImg',
          )
        : (assets.itemsAtlasImg ?? null)
    for (const placed of this.cubeItems) {
      const gx = CUBE_GRID_ORIGIN.x + placed.col * CUBE_GRID_ORIGIN.cellPx
      const gy = CUBE_GRID_ORIGIN.y + placed.row * CUBE_GRID_ORIGIN.cellPx
      const gw = placed.item.invWidth * CUBE_GRID_ORIGIN.cellPx
      const gh = placed.item.invHeight * CUBE_GRID_ORIGIN.cellPx
      const isHovered = this.hoveredCubeItem?.item.id === placed.item.id

      const tintIdx = resolveGridItemTintIndex113c(placed.item, playerCtx, {
        isHovered,
        hasCursorItem,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        CUBE_GRID_ORIGIN,
        placed.col,
        placed.row,
        placed.item.invWidth,
        placed.item.invHeight,
        tintIdx,
      )

      const rect = resolveItemSpriteRect(placed.item, BAKED_UI_MANIFEST.itemRects)
      if (!rect) {
        throw new Error(`Missing item sprite rect for cube item: ${placed.item.code}`)
      }
      const scale = Math.min(gw / rect.w, gh / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = gx + Math.round((gw - dw) / 2)
      const dy = gy + Math.round((gh - dh) / 2)
      drawResolvedItemIcon(ctx, placed.item, dx, dy, dw, dh, atlas, rect)

      drawItemSocketOverlay(ctx, placed.item, gx, gy, gw, gh, {
        itemsAtlasImg: atlas,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        isHovered,
      })
    }
    // D2Client.dll 0x6fb45b9f..0x6fb45c26: held-item placement preview, after the item pass.
    const cubeCursorItem = (assets.inventory ?? this.activePlayerInventory)?.cursorItem ?? null
    drawCursorFootprintPreview113c(
      ctx,
      this.lastMouse,
      CUBE_GRID_ORIGIN,
      cubeCursorItem,
      this.cubeItems,
      this.lastValidCubeFootprint as never,
      {
        container: 'cube',
        onValidPlacement: (p) => { this.lastValidCubeFootprint = p },
      },
    )

    // D2Client.dll `0x6fb49615..0x6fb49656`: Cube Close button (`buysellbtn.dc6` frame 10 or 11 at `ox + 275, oy + 383`)
    if (assets.buySellBtnImg) {
      const closeFrame = this.pressedCloseKind === 'cube' ? 11 : 10
      ctx.drawImage(
        assets.buySellBtnImg,
        closeFrame * 32,
        0,
        32,
        32,
        ox + CUBE_CLOSE_BTN_BOUNDS.relX,
        oy + CUBE_CLOSE_BTN_BOUNDS.relY,
        CUBE_CLOSE_BTN_BOUNDS.w,
        CUBE_CLOSE_BTN_BOUNDS.h,
      )
    }

    // D2Client.dll `0x6fb49657..0x6fb49698`: Cube Transmute button (`miniconvert.dc6` frame 0 or 1 at `ox + 144, oy + 260`)
    const miniConvertImg = this.assertValidUiImage(
      assets.miniConvertImg !== undefined ? assets.miniConvertImg : this.getMiniConvertImage(),
      'miniConvertImg',
    )
    const transmuteFrame = this.pressedCubeButton === 'transmute' ? 1 : 0
    ctx.drawImage(
      miniConvertImg,
      transmuteFrame * 32,
      0,
      32,
      32,
      ox + CUBE_TRANSMUTE_BTN_BOUNDS.relX,
      oy + CUBE_TRANSMUTE_BTN_BOUNDS.relY,
      CUBE_TRANSMUTE_BTN_BOUNDS.w,
      CUBE_TRANSMUTE_BTN_BOUNDS.h,
    )

    // D2Client.dll `0x6fb49720..0x6fb497c8`: Centered framed hover tooltip (`改變`/`Transmute`, `關閉`/`Close` in Font16)
    if (this.hoveredCubeButton !== null) {
      const spec =
        this.hoveredCubeButton === 'transmute' ? CUBE_TRANSMUTE_BTN_BOUNDS : CUBE_CLOSE_BTN_BOUNDS
      const hoverText = requireTbl(spec.strIdx === 3341 ? 'strUiMenu2' : 'strClose', this.lang)
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      const centerX = ox + (spec.tooltipCenterX - CUBE_PANEL_ORIGIN.x)
      const anchorY = oy + (spec.tooltipAnchorY - CUBE_PANEL_ORIGIN.y)
      const boxX = Math.round(centerX - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, centerX, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
        font: 'font16',
        color: 'white',
        align: 'center',
      })
    }

    if (this.vendorStatusMsg && performance.now() < this.vendorStatusMsg.untilMs) {
      const statusText = this.vendorStatusMsg.text
      const statusW = Math.min(316, Math.max(80, font.renderedWidth(ctx, statusText, 'font8') + 16))
      const statusH = 20
      const centerX = ox + 160
      const boxX = Math.round(centerX - statusW / 2)
      const boxY = oy + 320
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, statusW, statusH)
      font.drawText(ctx, statusText, centerX, boxY + 14, {
        font: 'font8',
        color: this.vendorStatusMsg.color,
        align: 'center',
      })
    }
  } else if (kind === 'vendor') {
    if (!this.activeVendorDescriptor || this.activeVendorDescriptor.vendorId === null) {
      throw new Error('Cannot draw vendor panel without an active vendor descriptor')
    }
    if (!assets.vendorBgImg || !assets.vendorTabsImg || !assets.buySellBtnImg) {
      throw new Error('Missing required baked UI assets for vendor panel (vendorBgImg, vendorTabsImg, buySellBtnImg)')
    }

    // D2Client.dll 0x6FB49480..0x6FB494BA: expire 500 ms vendor default-tab lock & flush deferred refresh.
    const vendorNowMs =
      assets.nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now())
    this.pollVendorTabLockExpiry(vendorNowMs)

    // 1. D2Client.dll `0x6fb45c8a–0x6fb45d63`: `buysell.dc6` 320x432 stitched background
    ctx.drawImage(assets.vendorBgImg, ox, oy)

    // 2. D2Client.dll `0x6fb458a0..0x6fb45b58`: Items on the active store page (`Inventory.txt` Monster2 grid at `ox+16, oy+63`)
    const placements = this.getActiveVendorPlacements()
    const atlas =
      placements.length > 0
        ? this.assertValidUiImage(
            assets.itemsAtlasImg !== undefined ? assets.itemsAtlasImg : this.getItemsAtlasImage(),
            'itemsAtlasImg',
          )
        : (assets.itemsAtlasImg ?? null)
    const playerCtx = this.getEffectivePlayerContext()
    const hasCursorItem = Boolean((assets.inventory ?? this.activePlayerInventory)?.cursorItem)
    for (const placed of placements) {
      const gx = VENDOR_GRID_ORIGIN.x + placed.col * VENDOR_GRID_ORIGIN.cellPx
      const gy = VENDOR_GRID_ORIGIN.y + placed.row * VENDOR_GRID_ORIGIN.cellPx
      const gw = placed.item.invWidth * VENDOR_GRID_ORIGIN.cellPx
      const gh = placed.item.invHeight * VENDOR_GRID_ORIGIN.cellPx
      const isHovered = this.hoveredVendorItem?.item.id === placed.item.id

      const tintIdx = resolveGridItemTintIndex113c(placed.item, playerCtx, {
        isHovered,
        hasCursorItem,
        vendorMode: this.vendorMode,
        uninterruptableState: this.uninterruptableState,
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
      })
      drawGridItemBackdropCells113c(
        ctx,
        VENDOR_GRID_ORIGIN,
        placed.col,
        placed.row,
        placed.item.invWidth,
        placed.item.invHeight,
        tintIdx,
      )

      const rect = resolveItemSpriteRect(placed.item, BAKED_UI_MANIFEST.itemRects)
      if (!rect) {
        throw new Error(`Missing item sprite rect for vendor item: ${placed.item.code}`)
      }
      const scale = Math.min(gw / rect.w, gh / rect.h, 1)
      const dw = Math.round(rect.w * scale)
      const dh = Math.round(rect.h * scale)
      const dx = gx + Math.round((gw - dw) / 2)
      const dy = gy + Math.round((gh - dh) / 2)
      drawResolvedItemIcon(ctx, placed.item, dx, dy, dw, dh, atlas, rect)

      drawItemSocketOverlay(ctx, placed.item, gx, gy, gw, gh, {
        itemsAtlasImg: atlas,
        itemRects: BAKED_UI_MANIFEST.itemRects,
        isHovered,
      })
    }

    // 3. D2Client.dll `0x6fb45df1–0x6fb45e51`: button slots (`buysellbtn.dc6` at `ox + tableX - 1`, `oy + 385`)
    const btnLayout = resolveVendorButtonLayout(this.activeVendorDescriptor.hcIdx, this.vendorMode)
    for (let slot = 0; slot < btnLayout.length && slot < 4; slot++) {
      const frameIdx = this.getVendorButtonFrame(slot as 0 | 1 | 2 | 3, btnLayout)
      const drawX = ox + VENDOR_BUTTON_TABLE_X[slot]! - 1
      const drawY = oy + VENDOR_BUTTON_DRAW_Y
      ctx.drawImage(assets.buySellBtnImg, frameIdx * 32, 0, 32, 32, drawX, drawY, 32, 32)
    }

    // 4. D2Client.dll `0x6fb45e5e–0x6fb45f5d`: `buyselltabs.dc6` present tabs + Font16 `.tbl` labels (skipped in gamble mode)
    if (this.vendorMode !== 'gamble') {
      for (const tab of VENDOR_TABS) {
        if (!this.isVendorTabPresent(tab.id)) continue
        const selected = this.activeVendorTab === tab.id
        const frameIdx = selected ? tab.index : tab.index + 4
        ctx.drawImage(assets.vendorTabsImg, frameIdx * 79, 0, 79, 31, ox + tab.xOffset, oy, 79, 31)
        if (this.vendorMode === 'trade') {
          font.drawText(ctx, requireTbl(tab.tblKey, this.lang), ox + tab.centerX, oy + tab.textY, {
            font: 'font16',
            color: selected ? 'gold' : 'white',
            align: 'center',
          })
        }
      }
    }

    // 5. D2Client.dll `0x6fb494c5` -> `0x6fb3cfb0(2)` (`0x6fb3d00e..0x6fb3d0da`, `0x6fb3d25d..0x6fb3d2a0`):
    //    Bottom-left recessed box displays Stash Gold in Font16 (`#0xCF3` `'stash'` left-aligned at `ox + 21`
    //    and plain `%d` `STAT_GOLDBANK` right-aligned at `ox + 198`, baseline `oy + 374`), or temporary status toast.
    if (this.vendorStatusMsg && performance.now() < this.vendorStatusMsg.untilMs) {
      font.drawText(
        ctx,
        this.vendorStatusMsg.text,
        ox + VENDOR_STATUS_TEXT_POS.relX,
        oy + VENDOR_STATUS_TEXT_POS.relY,
        {
          font: 'font8',
          color: this.vendorStatusMsg.color,
          align: 'center',
        },
      )
    } else {
      drawPanelGoldBox113c(ctx, font, 2, {
        ox,
        oy,
        gold: this.stashGold,
        lang: this.lang,
      })
    }

    // 6. D2Client.dll `0x6fb3f260` -> D2Win #10085 (`0x6f8f33a0`): Left-anchored framed button hover text
    if (this.hoveredVendorButtonSlot !== null) {
      const slot = this.hoveredVendorButtonSlot
      const btnKind = btnLayout[slot]
      const spec = btnKind ? VENDOR_BUTTON_SPECS[btnKind] : undefined
      if (btnKind && spec?.enabled) {
        const hoverText =
          btnKind === 'repairAll'
            ? requireTbl('patchstring#95', this.lang).replace('%d', String(this.requireRepairAllCost()))
            : spec.tblKey
              ? requireTbl(spec.tblKey, this.lang)
              : isEn
                ? spec.labelEn
                : spec.labelZh
        // D2Win.dll #10110 (0x6F8F33A0 DrawPopupText): boxW = textW + 8, clamped to viewport
        const boxW = font.measureText(hoverText, 'font16') + 8
        const boxH = isEn ? 16 : 14
        const canvasW = ctx.canvas?.width || 800
        const canvasH = ctx.canvas?.height || 600
        const rawBoxX = ox + VENDOR_BUTTON_TABLE_X[slot]!
        const rawBoxY = oy + VENDOR_BUTTON_HOVER_ANCHOR_Y - boxH
        const boxX = Math.max(0, Math.min(Math.max(0, canvasW - boxW), rawBoxX))
        const boxY = Math.max(0, Math.min(Math.max(0, canvasH - boxH - 5), rawBoxY))
        ctx.fillStyle = STONE_BOX_BG_FILL
        ctx.fillRect(boxX, boxY, boxW, boxH)
        font.drawText(ctx, hoverText, boxX + 4, boxY + Math.round(boxH * 0.75), {
          font: 'font16',
          color: 'white',
          align: 'left',
        })
      }
    }
  } else if (kind === 'barkscroll') {
    // D2Client.dll `0x6fb2c380` (`BARKSCROLL_DrawBackground`) & `0x6fb2cc60` (`BARKSCROLL_Draw`):
    // 1. 4-frame stitched `scroin.dc6` background at `(ox, oy)` (`320x432`).
    const scroinBgImg =
      assets.scroinBgImg !== undefined ? assets.scroinBgImg : this.getScroinBgImage()
    if (scroinBgImg) {
      ctx.drawImage(scroinBgImg, ox, oy)
    }
    // 2. D2Client.dll `0x6fb2cd3a` (`mov eax, [ebp+8]; test eax, eax; je 0x6fb2cec6`, stdcall arg):
    //    When undeciphered (`bks`), neither `scroin2.dc6` nor `scroin3.dc6` is drawn.
    //    When deciphered (`bkd`), advance 20fps (50ms) animation (`0x6fbc3b07`) and reveal
    //    the 5 Cairn Stone rune numbers (`scroin2.dc6` frames 0..4) and starburst glows
    //    (`scroin3.dc6` frames 1..20 with `eDrawMode = 3` screen blend) in `cairnStoneOrder`.
    if (this.barkscrollDeciphered) {
      const now = assets.nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now())
      // D2Client.dll 0x6FB2CC60: start barkscrollAnimFrame at 0 on first draw and advance at 50ms steps.
      if (this.barkscrollLastTickMs === null) {
        this.barkscrollLastTickMs = now
      } else if (now - this.barkscrollLastTickMs >= 50) {
        const steps = Math.min(10, Math.floor((now - this.barkscrollLastTickMs) / 50))
        this.barkscrollLastTickMs += steps * 50
        this.barkscrollAnimFrame += steps
      }
      const scroinRunesImg =
        assets.scroinRunesImg !== undefined ? assets.scroinRunesImg : this.getScroinRunesImage()
      const scroinGlowImg =
        assets.scroinGlowImg !== undefined ? assets.scroinGlowImg : this.getScroinGlowImage()
      const order = this.cairnStoneOrder ?? [0, 1, 2, 3, 4]
      for (let stepIdx = 0; stepIdx < 5; stepIdx++) {
        const threshold = BARKSCROLL_STEP_THRESHOLDS[stepIdx]!
        if (this.barkscrollAnimFrame > threshold) {
          const delta = this.barkscrollAnimFrame - threshold
          // D2Client.dll 0x6FB2CDC7..0x6FB2CDE2: play sound 0x0A6F (2671 shrine_portal) once per rune on delta == 1.
          if ((this.barkscrollSoundPlayedMask & (1 << stepIdx)) === 0) {
            this.barkscrollSoundPlayedMask |= 1 << stepIdx
            this.onPlayUiSound?.(0x0a6f)
          }
          const stoneIdx = Math.max(0, Math.min(4, order[stepIdx] ?? stepIdx))
          if (scroinRunesImg) {
            const runePos = BARKSCROLL_RUNE_POS[stoneIdx]!
            const alpha = delta < 5 ? 0.25 : delta < 10 ? 0.5 : delta < 15 ? 0.75 : 1
            if (alpha < 1) {
              ctx.save()
              ctx.globalAlpha = alpha
              ctx.drawImage(
                scroinRunesImg,
                stepIdx * 40,
                0,
                40,
                25,
                ox + runePos.x,
                oy + runePos.y - 25,
                40,
                25,
              )
              ctx.restore()
            } else {
              ctx.drawImage(
                scroinRunesImg,
                stepIdx * 40,
                0,
                40,
                25,
                ox + runePos.x,
                oy + runePos.y - 25,
                40,
                25,
              )
            }
          }
          if (scroinGlowImg && delta <= 20) {
            const glowPos = BARKSCROLL_GLOW_POS[stoneIdx]!
            ctx.save()
            ctx.globalCompositeOperation = 'screen'
            ctx.drawImage(
              scroinGlowImg,
              (delta - 1) * 120,
              0,
              120,
              160,
              ox + glowPos.x - 150,
              oy + glowPos.y - 88,
              120,
              160,
            )
            ctx.restore()
          }
        }
      }
    }
    // 3. Close button (`buysellbtn.dc6` frame 10 at `ox + 277, oy + 387`, per `0x6fb2c3dc`;
    //    frame 11 depressed while held down, 1.13c mouse driver semantics).
    if (assets.buySellBtnImg) {
      const closeFrame = this.pressedCloseKind === 'barkscroll' ? 11 : 10
      ctx.drawImage(assets.buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 277, oy + 387, 32, 32)
    }
  } else if (kind === 'recipescroll') {
    // D2Client.dll 0x6FB3E770..0x6FB3E8CE (UI_DrawRecipeScroll):
    // Expansion-only ([0x6FBC9854] != 0); draws recipescroll.dc6 (320x432) at (ox, oy) and
    // stored scroll text [0x6FBCCC38] in font 4 (fontformal10) with stored color [0x6FBCBEF4]
    // at (ox + 0x50 = 80, oy + 0x82 = 130). Draws NO close button.
    if (!this.gameExpansion) return
    const recipeScrollBgImg =
      assets.recipeScrollBgImg !== undefined
        ? assets.recipeScrollBgImg
        : this.getRecipeScrollBgImage()
    if (recipeScrollBgImg) {
      ctx.drawImage(recipeScrollBgImg, ox, oy)
    }
    const scrollText = (
      this.recipeScrollText ||
      this.lookupQuestString('a2q2scroll', this.lang) ||
      this.resolveCanonicalQuestStateText('A2Q2EarlyReturnScrollCain', this.lang)
    )
      .replace(/^\d+\r?\n/, '')
      .trim()
    const scrollColor = (D2_COLOR_INDEX_TO_NAME[this.recipeScrollColor ?? 0] ?? 'white') as D2ColorCode
    this.drawWrappedText(ctx, font, scrollText, ox + 80, oy + 130, 192, 16, 10, 'fontformal10', scrollColor)
  } else if (kind === 'merc') {
    this.drawMercenaryPanel(ctx, ox, oy, font, {
      mercBgImg: assets.mercBgImg,
      invArmorImg: assets.invArmorImg,
      invHelmGloveImg: assets.invHelmGloveImg,
      invWeaponsImg: assets.invWeaponsImg,
      buySellBtnImg: assets.buySellBtnImg,
      itemsAtlasImg: assets.itemsAtlasImg,
      inventory: assets.inventory,
    })
  } else if (kind === 'party') {
    this.drawPartyPanel(ctx, ox, oy, font, {
      partyBgImg: assets.partyBgImg,
      partyButtonsImg: assets.partyButtonsImg,
      partyBoxesImg: assets.partyBoxesImg,
      partyBarImg: assets.partyBarImg,
      buySellBtnImg: assets.buySellBtnImg,
    })
  } else if (
    kind === 'hire' ||
    kind === 'trade' ||
    kind === 'msg'
  ) {
    this.renderActiveLeftPanel(ctx, kind, font, {
      buySellBtnImg: assets.buySellBtnImg,
    })
  }

    if (
      kind !== 'vendor' &&
      kind !== 'cube' &&
      kind !== 'quest' &&
      kind !== 'barkscroll' &&
      kind !== 'recipescroll' &&
      kind !== 'merc' &&
      kind !== 'msg' &&
      kind !== 'party' &&
      assets.buySellBtnImg
    ) {
      // Generic close `X` (stash / waypoint): frame 11 depressed while held down.
      const closeFrame = this.pressedCloseKind === kind ? 11 : 10
      ctx.drawImage(assets.buySellBtnImg, closeFrame * 32, 0, 32, 32, ox + 272, oy + 388, 32, 32)
    }

    if (kind === 'stash' && this.hoveredStashButton !== null) {
      const isGold = this.hoveredStashButton === 'gold'
      const hoverText = requireTbl(isGold ? 'strBankGoldWithdraw' : 'strClose', this.lang)
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      // D2Client.dll 0x6FB3D1F8 / 0x6FB3D23E: gold button tooltip #0x101C anchored at ox + 0x35 (53), oy + 22 (LoD) / oy + 218 (Classic).
      const anchorY = isGold ? oy + (this.gameExpansion ? 22 : 218) : oy + 384
      const boxX = isGold ? ox + 0x35 : Math.round(ox + 288 - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, isGold ? boxX + padX : ox + 288, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
        font: 'font16',
        color: 'white',
        align: isGold ? 'left' : 'center',
      })
    } else if (kind === 'waypoint' && this.hoveredWaypointClose) {
      const hoverText = requireTbl('strClose', this.lang)
      const padX = BUTTON_HOVER_BOX_PAD_X
      const boxW = Math.max(BUTTON_HOVER_BOX_MIN_W, font.measureText(hoverText, 'font16') + padX * 2)
      const boxH = BUTTON_HOVER_BOX_H
      const centerX = ox + 288
      const anchorY = oy + 384
      const boxX = Math.round(centerX - boxW / 2)
      const boxY = anchorY - boxH
      ctx.fillStyle = STONE_BOX_BG_FILL
      ctx.fillRect(boxX, boxY, boxW, boxH)
      font.drawText(ctx, hoverText, centerX, boxY + BUTTON_HOVER_TEXT_OFFSET_Y, {
        font: 'font16',
        color: 'white',
        align: 'center',
      })
    }
}
