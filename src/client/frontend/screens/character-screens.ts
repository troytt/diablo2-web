/** 7-class campfire character creation and 8-slot character selection screen renderers. */

import {
  CAMPFIRE_CLASS_ORDER,
  CAMPFIRE_FLAME_CONTROL_SPEC,
  getAnimImageLoopFrame,
} from '../flow/campfire-layout.ts'
import { formatCharacterLevelAndClass, isChiFrontendActive } from '../flow/localization.ts'
import {
  computeCharacterExpirationDays,
  formatCharacterExpirationText,
  getCharSelectMaxScrollStep,
  getRosterCharacterTitle,
} from '../flow/roster-flow.ts'
import type { CampfireClassId } from '../flow/types.ts'
import { CAMPFIRE_OVERLAY_SPECS, SINGLE_PLAYER_RECORD_CHECKBOX } from '../frontend-constants.ts'
import type { FrontendRendererContext } from '../frontend-context.ts'
import { isSinglePlayerDifficultyDialogOpen } from '../frontend-dialogs.ts'
import { getStageButtons } from '../frontend-stage-buttons.ts'
import {
  drawAnimStripFrame,
  drawButton,
  drawCharacterAvatar,
  drawCheckbox,
  drawEditBox,
} from '../frontend-widgets.ts'
import { formatCharacterActionError, formatCharacterCreateError } from '../../session/active-char-lock.ts'

export function renderCharCreate(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-char-create.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  const s = renderer.getLocalizedStrings()

  // Top banner: "Choose a class for your campaign"
  renderer.drawBitmapText(s.chooseClassTitle, 400, 18, {
    font: 'font30',
    color: 4,
    align: 'center',
  })

  // Active or hovered class name & lore description under the title banner
  const activeClassId = renderer.state.hoveredClass ?? renderer.state.selectedClass
  if (activeClassId) {
    const clsInfo = s.classes[activeClassId]
    renderer.drawBitmapText(clsInfo.name, 400, 52, {
      font: 'font24',
      color: 4,
      align: 'center',
    })
    renderer.drawWrappedBitmapText(clsInfo.desc, 400, 80, 420, {
      font: 'font16',
      color: 0,
      align: 'center',
      lineStep: 17,
    })
  }

  // Draw back-row classes first (those in `nu1` or `nu2`), then campfire flame, then selected/stepping classes (`fw`, `nu3`, `bw`)
  const backClasses: CampfireClassId[] = []
  const frontClasses: CampfireClassId[] = []
  for (const id of CAMPFIRE_CLASS_ORDER) {
    const phase = renderer.state.campfireClasses[id].phase
    if (phase === 'fw' || phase === 'nu3' || phase === 'bw') {
      frontClasses.push(id)
    } else {
      backClasses.push(id)
    }
  }

  for (const id of backClasses) {
    drawCampfireClass(renderer, id)
  }

  // Expansion Campfire flame (`fire.dc6`, D2Launch.dll 0x6fa63080: control anchor (345, 470) minus f0.offset (-34, 132) -> (379, 338), #701)
  const flameStrip = renderer.manifest!.animStrips['campfireFlame']
  if (!flameStrip || flameStrip.frames.length === 0) {
    throw new Error('Missing campfireFlame strip in manifest.json')
  }
  const flameFrame = getAnimImageLoopFrame(
    renderer.state.globalTick,
    flameStrip.frameCount,
    flameStrip.rate ?? CAMPFIRE_FLAME_CONTROL_SPEC.speed,
  )
  const flameF0 = flameStrip.frames[0]!
  const flameDrawX = CAMPFIRE_FLAME_CONTROL_SPEC.x - flameF0.anchorX
  const flameDrawY = CAMPFIRE_FLAME_CONTROL_SPEC.y - (flameF0.anchorY + flameF0.h)
  drawAnimStripFrame(renderer,
    flameStrip,
    flameFrame,
    flameDrawX,
    flameDrawY,
    flameStrip.drawMode ?? CAMPFIRE_FLAME_CONTROL_SPEC.drawMode,
  )

  for (const id of frontClasses) {
    drawCampfireClass(renderer, id)
  }

  // Bottom character name input and checkboxes (visible once a class is selected)
  if (renderer.state.selectedClass) {
    renderer.drawBitmapText(s.characterName, 318, 466, {
      font: 'font16',
      color: 4,
      align: 'left',
    })
    drawEditBox(renderer, 'charName', 318, 485, 175, 28, renderer.state.charName, {
      drawFrameImage: true,
      font: 'fontformal12',
      color: 0,
    })

    drawCheckbox(renderer,
      318,
      520,
      renderer.state.isExpansion,
      renderer.requireStr(22731, 'expansionCharacter'),
      4,
    )
    drawCheckbox(renderer, 318, 540, renderer.state.isHardcore, s.hardcore, renderer.state.isHardcore ? 1 : 4)
    if (renderer.state.playMode !== 'single') {
      drawCheckbox(renderer,
        318,
        560,
        renderer.state.isLadder,
        renderer.requireStr(10927, 'ladderCharacter'),
        4,
      )
    }
  }

  if (!renderer.state.popupModal && (renderer.state.charCreateError || renderer.state.lastError)) {
    const rawErr = renderer.state.charCreateError || renderer.state.lastError || ''
    renderer.drawBitmapText(formatCharacterCreateError(rawErr), 400, 444, {
      font: 'fontformal12',
      color: 1,
      align: 'center',
    })
  }

  for (const btn of renderer.getActiveButtons()) {
    drawButton(renderer, btn)
  }
}

/**
 * Draw a campfire class in its current phase along with its required secondary overlay (`#702`, `#709`):
 * - `ba.fw_ov` (`drawMode = 5`, `DRAWMODE_NORMAL` opaque)
 * - `pa.fw_ov` (`drawMode = 5`, `DRAWMODE_NORMAL` opaque)
 * - `ne.{nu3,fw,bw}_ov` (`drawMode = 3`, `DRAWMODE_MODULATE` screen)
 * - `so.{nu3,fw,bw}_ov` (`drawMode = 3`, `DRAWMODE_MODULATE` screen)
 */
function drawCampfireClass(renderer: FrontendRendererContext, id: CampfireClassId): void {
  const slot = renderer.state.campfireClasses[id]
  const strips = renderer.manifest?.campfireClasses[id]
  if (!strips) {
    throw new Error(`Missing campfire class strips for "${id}"`)
  }
  const baseStrip = strips[slot.phase]
  if (!baseStrip) {
    throw new Error(`Missing campfire base strip "${id}.${slot.phase}"`)
  }
  drawAnimStripFrame(renderer,
    baseStrip,
    slot.frameIndex,
    slot.anchorX,
    slot.anchorY,
    baseStrip.drawMode ?? 5,
  )
  const ovSpec = CAMPFIRE_OVERLAY_SPECS[id]?.[slot.phase]
  if (ovSpec) {
    const ovStrip = strips[ovSpec.stripKey]
    if (!ovStrip) {
      throw new Error(`Missing required campfire overlay strip "${id}.${ovSpec.stripKey}"`)
    }
    drawAnimStripFrame(renderer,
      ovStrip,
      slot.frameIndex,
      slot.anchorX,
      slot.anchorY,
      ovStrip.drawMode ?? ovSpec.drawMode,
    )
  }
}

export function renderCharSelect(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-char-select.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  const s = renderer.getLocalizedStrings()
  const sRecord = s
  renderer.drawBitmapText(renderer.requireStr(5272, 'selectCharacterTitle'), 309, 22, {
    font: 'font30',
    color: 4,
    align: 'center',
  })

  // Top-right Realm info (only drawn when a gateway/realm is active)
  if (renderer.state.gateway.trim().length > 0) {
    const realmLabel = isChiFrontendActive()
      ? `${renderer.state.gateway} 伺服器`
      : `${renderer.state.gateway} Realm`
    renderer.drawBitmapText(realmLabel, 690, 56, {
      font: 'font16',
      color: 4,
      align: 'center',
    })
  }

  if (!renderer.state.popupModal && renderer.state.lastError) {
    renderer.drawBitmapText(formatCharacterActionError(renderer.state.lastError), 300, 56, {
      font: 'fontformal11',
      color: 1,
      align: 'center',
    })
  }

  // 8 visible character slots (2 columns x 4 rows) scrolled by `charSelectScrollOffset`
  // (`D2Launch.dll` `0x6fa4c250` & `0x6fa4d56b..0x6fa4d59e`, 2 characters per scrollbar step).
  // Col 0: x = 37, Col 1: x = 309
  // Row tops: y = 85, 178, 271, 364 (height = 93 each)
  const maxScrollSteps = getCharSelectMaxScrollStep(renderer.state.roster.length)
  const curScrollStep = Math.max(
    0,
    Math.min(maxScrollSteps, Math.floor(Math.max(0, renderer.state.charSelectScrollOffset ?? 0) / 2)),
  )
  const scrollOffset = curScrollStep * 2
  const boxImg = renderer.images.get('charselectbox.png')
  for (let i = 0; i < 8; i++) {
    const rosterIdx = scrollOffset + i
    const char = renderer.state.roster[rosterIdx]
    if (!char) continue
    const col = i % 2
    const row = Math.floor(i / 2)
    const slotX = col === 0 ? 37 : 309
    const slotY = 85 + row * 93

    if (rosterIdx === renderer.state.selectedSlotIndex && boxImg) {
      renderer.ctx.drawImage(boxImg, slotX, slotY)
    }

    // Draw animated Town-Neutral (TN) composite avatar standing on left side of slot (#696)
    const avatarFrame = renderer.state.avatarAnims[char.heroToken]?.frameIndex ?? 0
    drawCharacterAvatar(renderer, char, avatarFrame, slotX + 36, slotY + 82)

    // Right side metadata per D2Launch.dll (0x6fa4af00..0x6fa4b302):
    // D2Win.#10094(pTextBox, -1, -2) sets 14px line spacing when up to 5 lines are present:
    // optional Title from D2Win.#10205 (0x6fa4b08e..0x6fa4b0cd, gold=4 or red=1 if Hardcore),
    // Name (gold=4 or red=1 if Hardcore), localized Level & Class (#707),
    // EXPANSION CHARACTER (#22731, green=2), LADDER CHARACTER (#10927, gold=4), dynamic Expiration (#698)
    const rawTitle = getRosterCharacterTitle(char)
    const titleText = rawTitle.trim()
    const textX = slotX + 78
    const lineStep = titleText.length > 0 ? 14 : 16
    let lineY = titleText.length > 0 ? slotY + 4 : slotY + 6
    if (titleText.length > 0) {
      renderer.drawBitmapText(titleText, textX, lineY, {
        font: 'font16',
        color: char.isHardcore ? 1 : 4,
        align: 'left',
      })
      lineY += lineStep
    }
    renderer.drawBitmapText(char.name, textX, lineY, {
      font: 'font16',
      color: char.isHardcore ? 1 : 4,
      align: 'left',
    })
    lineY += lineStep
    const levelAndClassText = formatCharacterLevelAndClass(char.level, char.classId, sRecord)
    renderer.drawBitmapText(levelAndClassText, textX, lineY, {
      font: 'font16',
      color: 0,
      align: 'left',
    })
    lineY += lineStep
    if (char.isExpansion) {
      renderer.drawBitmapText(renderer.requireStr(22731, 'expansionCharacter'), textX, lineY, {
        font: 'font16',
        color: 2, // Bright Green (0x6fa4b241: push 2)
        align: 'left',
      })
      lineY += lineStep
    }
    if (char.isLadder) {
      renderer.drawBitmapText(renderer.requireStr(10927, 'ladderCharacter'), textX, lineY, {
        font: 'font16',
        color: 4, // Gold (0x6fa4b269: push 4)
        align: 'left',
      })
      lineY += lineStep
    }

    const expDays = char.expirationDays ?? computeCharacterExpirationDays(char.expiresAt)
    const expBanner = formatCharacterExpirationText(expDays, sRecord)
    if (expBanner !== null) {
      renderer.drawBitmapText(expBanner.text, textX, lineY, {
        font: 'fontformal10',
        color: expBanner.isUrgent ? 1 : 9,
        align: 'left',
      })
    }
  }

  // Character selection scrollbar (`D2Launch.dll` `0x6fa65aa0` @ `0x6fa60f14` + `0x6fa62e70`:
  // `x = 585, y_bottom = 457, w = 10, h = 363` -> `y = 94..457`; `D2Win_Scrollbar_Draw` `0x6f8eaf40`
  // only draws when `maxScrollSteps > 0`, i.e. `roster.length > 8`).
  if (maxScrollSteps > 0) {
    const sbImg = renderer.images.get('scrollbar.png')
    if (sbImg) {
      const fw = 12
      const fh = 14
      const trackTop = 108
      const trackBottom = 429
      const ratio = curScrollStep / maxScrollSteps
      const thumbY = Math.round(trackTop + ratio * (trackBottom - trackTop))
      renderer.ctx.drawImage(sbImg, fw * 4, 0, fw, fh, 585, thumbY, fw, fh)
    }
  }

  // `#2037` Single Player "record this game" option (web-port developer tool, not a 1.13c control).
  if (renderer.state.playMode === 'single') {
    const recordOn = renderer.state.recordSinglePlayer === true
    drawCheckbox(renderer,
      SINGLE_PLAYER_RECORD_CHECKBOX.x,
      SINGLE_PLAYER_RECORD_CHECKBOX.y,
      recordOn,
      isChiFrontendActive() ? '錄製本局' : 'Record Game',
      recordOn ? 1 : 4,
    )
  }

  // The difficulty dialog is layered on top of the still-visible character screen controls.
  const stageButtons = isSinglePlayerDifficultyDialogOpen(renderer)
    ? getStageButtons(renderer)
    : renderer.getActiveButtons()
  for (const btn of stageButtons) {
    drawButton(renderer, btn)
  }
}
