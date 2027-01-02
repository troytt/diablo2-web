/** Battle.net lobby, end-game victory, disconnect error, and Dark Wanderer door loading screen renderers. */

import { D2MULTI_CONTROL_RECORDS, getAnimImageLoopFrame } from '../flow/campfire-layout.ts'
import { formatCharacterLevelAndClass, isChiFrontendActive } from '../flow/localization.ts'
import { getRosterCharacterTitle } from '../flow/roster-flow.ts'
import { isDifficultyUnlocked } from '../flow/shared.ts'
import { getWrappedJoinGameDetailLines, getWrappedLobbyChatLines } from '../frontend-bitmap-font.ts'
import {
  computeDisconnectErrorLayout113c,
  getEndGameAssets113c,
  getEndGameLayout113c,
} from '../frontend-constants.ts'
import type { FrontendColorIndex, FrontendRendererContext } from '../frontend-context.ts'
import { getStageButtons } from '../frontend-stage-buttons.ts'
import {
  drawAnimStripFrame,
  drawButton,
  drawCharacterAvatar,
  drawCheckbox,
  drawEditBox,
  drawRadioButton,
} from '../frontend-widgets.ts'

export function renderBnetLobby(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-waiting-room.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  const s = renderer.getLocalizedStrings()
  const sRecord = s
  const L = s.lobby

  // Top-left & Top-right small burning D2 logos (`D2logoBlackBnet.dc6` + `D2logoBnet.dc6` at (84, 52) & (726, 52) per D2Multi.dll 0x6f9ea1b0 & 0x6f9ea240)
  const bnetBlackStrip = renderer.manifest!.animStrips['logoBnetBlack']
  const bnetFireStrip = renderer.manifest!.animStrips['logoBnetFire']
  const bnetBlackFrame = bnetBlackStrip
    ? getAnimImageLoopFrame(
        renderer.state.globalTick,
        bnetBlackStrip.frameCount,
        bnetBlackStrip.rate ?? 1,
      )
    : 0
  const bnetFireFrame = bnetFireStrip
    ? getAnimImageLoopFrame(
        renderer.state.globalTick,
        bnetFireStrip.frameCount,
        bnetFireStrip.rate ?? 1,
      )
    : 0
  for (const logoX of [84, 726]) {
    drawAnimStripFrame(renderer, bnetBlackStrip, bnetBlackFrame, logoX, 52, false)
    drawAnimStripFrame(renderer, bnetFireStrip, bnetFireFrame, logoX, 52, true)
  }

  // Left Chat Window channel header & messages (`D2Multi.dll` 0x6f9ea120, #704)
  if (renderer.state.channelName.trim().length > 0) {
    renderer.drawBitmapText(
      renderer.state.channelName,
      D2MULTI_CONTROL_RECORDS.channelTitle.centerX,
      D2MULTI_CONTROL_RECORDS.channelTitle.y,
      {
        font: 'font16',
        color: 4,
        align: 'center',
      },
    )
  }
  const wrappedLines = getWrappedLobbyChatLines(renderer)
  const visibleLineCount = 14
  const maxLobbyScroll = Math.max(0, wrappedLines.length - visibleLineCount)
  const clampedScroll = Math.max(0, Math.min(maxLobbyScroll, renderer.state.lobbyChatScroll ?? 0))
  renderer.state.lobbyChatScroll = clampedScroll
  const endIdx = wrappedLines.length - clampedScroll
  const startIdx = Math.max(0, endIdx - visibleLineCount)
  const canClipChat =
    typeof renderer.ctx.save === 'function' &&
    typeof renderer.ctx.beginPath === 'function' &&
    typeof renderer.ctx.rect === 'function' &&
    typeof renderer.ctx.clip === 'function' &&
    typeof renderer.ctx.restore === 'function'
  if (canClipChat) {
    renderer.ctx.save()
    renderer.ctx.beginPath()
    renderer.ctx.rect(26, 102, 356, 300)
    renderer.ctx.clip()
  }
  try {
    for (let idx = startIdx; idx < endIdx; idx++) {
      const line = wrappedLines[idx]!
      const row = idx - startIdx
      renderer.drawBitmapText(line.text, 32, 114 + row * 20, {
        font: 'fontformal11',
        color: line.color,
        align: 'left',
      })
    }
  } finally {
    if (canClipChat) {
      renderer.ctx.restore()
    }
  }

  // Chat Input box (`x = 28, y = 418, w = 335, h = 28` inside braided frame per D2Multi.dll 0x6f9ea150)
  drawEditBox(renderer, 'chatInput', 28, 418, 335, 28, renderer.state.chatInput, {
    drawFrameImage: false,
    font: 'fontformal11',
    color: 0,
  })

  // Center Chat Gem (`gembutton.dc6` at `(398, 461)` inside the Celtic knot medallion per D2Multi.dll 0x6f9ea270)
  const gemImg = renderer.images.get('gembutton.png')
  if (gemImg) {
    const gw = Math.floor(gemImg.width / 2)
    const gh = gemImg.height
    renderer.ctx.drawImage(gemImg, renderer.state.gemActivated ? gw : 0, 0, gw, gh, 398, 461, gw, gh)
  }

  // Right-hand `Create Game` (`create-game-bg.png` @ 0x6f9ea930) / `Join Game` (`join-game-bg.png` @ 0x6f9ea510) sub-panel at `(415, 74)`
  const isJoinPanel = renderer.state.lobbySubPanel === 'join'
  const panelBg = renderer.images.get(isJoinPanel ? 'join-game-bg.png' : 'create-game-bg.png')
  if (panelBg) {
    renderer.ctx.drawImage(panelBg, 415, 74)
  }

  if (isJoinPanel) {
    // Title: `strId = 5151` ("JOIN GAME"), `x = 496, y_top = 84, w = 200, h = 22` (`0x6f9ea540`)
    renderer.drawBitmapText(renderer.requireStr(5151, 'lobby.joinGameTitle'), 596, 84, {
      font: 'font24',
      color: 4,
      align: 'center',
    })

    // Side-by-side labels & editboxes (`0x6f9ea570..0x6f9ea630`):
    // - `Game Name` label at `(428, 109)`, editbox inside gold border `(425, 123, 167, 25)` (`x_text = 432`)
    // - `Password` label at `(602, 109)`, editbox inside gold border `(599, 123, 168, 25)` (`x_text = 606`)
    renderer.drawBitmapText(L.gameName, 428, 109, { font: 'font16', color: 4, align: 'left' })
    drawEditBox(renderer, 'gameName', 425, 123, 167, 25, renderer.state.gameName, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: 0,
    })

    renderer.drawBitmapText(L.gamePassword, 602, 109, { font: 'font16', color: 4, align: 'left' })
    drawEditBox(renderer, 'gamePassword', 599, 123, 168, 25, renderer.state.gamePassword, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: 0,
    })

    // Game list header: `strId = 5275` ("Game Name Players") at `(431, 196)` (`0x6f9ea5d0`)
    renderer.drawBitmapText(renderer.requireStr(5275, 'lobby.joinGameListHeader'), 431, 196, {
      font: 'font16',
      color: 4,
      align: 'left',
    })

    // Left Game List TextBox (`0x6f9ea660`: `x = 432, y = 220, w = 160, h = 173`, `fontformal10` via `0x6f9e9c60`, 2 columns at `+0` and `+0x87 = +135` per `0x6f9e4a8b..0x6f9e4aa5`)
    const games = renderer.state.realmGames
    const listVisibleRows = 11
    const listRowStep = 15
    const maxListScroll = Math.max(0, games.length - listVisibleRows)
    const listStartIdx = Math.max(0, Math.min(renderer.state.joinGameListScroll, maxListScroll))

    renderer.ctx.save()
    renderer.ctx.beginPath()
    renderer.ctx.rect(428, 216, 162, 177)
    renderer.ctx.clip()
    for (let i = 0; i < listVisibleRows; i++) {
      const g = games[listStartIdx + i]
      if (!g) break
      const rowY = 220 + i * listRowStep
      const isSelected =
        renderer.state.selectedGameName !== '' && renderer.state.selectedGameName === g.name
      if (isSelected) {
        renderer.ctx.fillStyle = 'rgba(210, 175, 85, 0.22)'
        renderer.ctx.fillRect(428, rowY, 162, listRowStep)
      }
      const rowColor: FrontendColorIndex = isSelected ? 4 : 0
      renderer.ctx.save()
      renderer.ctx.beginPath()
      renderer.ctx.rect(428, 216, 135, 177)
      renderer.ctx.clip()
      renderer.drawBitmapText(g.name, 432, rowY, {
        font: 'fontformal10',
        color: rowColor,
        align: 'left',
      })
      renderer.ctx.restore()
      renderer.drawBitmapText(String(g.playerCount), 567, rowY, {
        font: 'fontformal10',
        color: rowColor,
        align: 'left',
      })
    }
    renderer.ctx.restore()

    // Right Game Details TextBox (`0x6f9ea780`: `x = 609, y = 199, w = 143, h = 194`, formatted by `0x6f9e3280`)
    const detailLines = getWrappedJoinGameDetailLines(renderer)
    const detailVisibleRows = 14
    const detailRowStep = 13
    const maxDetailScroll = Math.max(0, detailLines.length - detailVisibleRows)
    const detailStartIdx = Math.max(
      0,
      Math.min(renderer.state.joinGameDetailsScroll, maxDetailScroll),
    )

    renderer.ctx.save()
    renderer.ctx.beginPath()
    renderer.ctx.rect(608, 195, 143, 198)
    renderer.ctx.clip()
    for (let i = 0; i < detailVisibleRows; i++) {
      const line = detailLines[detailStartIdx + i]
      if (!line) break
      if (line.text.length > 0) {
        renderer.drawBitmapText(line.text, 609, 199 + i * detailRowStep, {
          font: 'fontformal10',
          color: line.color,
          align: 'left',
        })
      }
    }
    renderer.ctx.restore()

    // Scrollbars (`joingamescrollbars.dc6` / `scrollbar.png`: left list @ `x = 592, y = 214..394`, right details @ `x = 753, y = 192..394`)
    const sbImg = renderer.images.get('scrollbar.png')
    if (sbImg) {
      const fw = 12
      const fh = 14
      // Left list scrollbar (`0x6f9e9c94`)
      renderer.ctx.drawImage(sbImg, 0, 0, fw, fh, 592, 214, fw, fh)
      renderer.ctx.drawImage(sbImg, fw, 0, fw, fh, 592, 380, fw, fh)
      const listRatio = maxListScroll > 0 ? listStartIdx / maxListScroll : 0
      const listThumbY = Math.round(228 + listRatio * (366 - 228))
      renderer.ctx.drawImage(sbImg, fw * 4, 0, fw, fh, 592, listThumbY, fw, fh)

      // Right details scrollbar (`0x6f9e9ca0`)
      renderer.ctx.drawImage(sbImg, 0, 0, fw, fh, 753, 192, fw, fh)
      renderer.ctx.drawImage(sbImg, fw, 0, fw, fh, 753, 380, fw, fh)
      const detailRatio = maxDetailScroll > 0 ? detailStartIdx / maxDetailScroll : 0
      const detailThumbY = Math.round(206 + detailRatio * (366 - 206))
      renderer.ctx.drawImage(sbImg, fw * 4, 0, fw, fh, 753, detailThumbY, fw, fh)
    }
  } else {
    renderer.drawBitmapText(L.createGameTitle, 596, 88, {
      font: 'font24',
      color: 4,
      align: 'center',
    })

    // 1. Game Name (`x = 427, y = 137, w = 188, h = 25` per D2Multi.dll 0x6f9ea990 & 0x6f9eaab0)
    renderer.drawBitmapText(L.gameName, 427, 119, { font: 'font16', color: 4, align: 'left' })
    drawEditBox(renderer, 'gameName', 427, 137, 188, 25, renderer.state.gameName, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: 0,
    })

    // 2. Password (`x = 427, y = 191, w = 188, h = 25` per D2Multi.dll 0x6f9ea9c0 & 0x6f9eaae0)
    renderer.drawBitmapText(L.gamePassword, 427, 173, { font: 'font16', color: 4, align: 'left' })
    drawEditBox(renderer, 'gamePassword', 427, 191, 188, 25, renderer.state.gamePassword, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: 0,
    })

    // 3. Game Description (`x = 427, y = 245, w = 342, h = 25` per D2Multi.dll 0x6f9ea9f0 & 0x6f9eab10)
    renderer.drawBitmapText(L.gameDescription, 427, 227, { font: 'font16', color: 4, align: 'left' })
    drawEditBox(renderer, 'gameDescription', 427, 245, 342, 25, renderer.state.gameDescription, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: 0,
    })

    // 4. Max Number of Players (`x = 655, y = 278, w = 42, h = 29` per create-game-bg.png box & D2Multi.dll 0x6f9eaa20)
    renderer.drawBitmapText(L.maxPlayers, 427, 286, { font: 'font16', color: 4, align: 'left' })
    drawEditBox(renderer, 'maxPlayers', 655, 278, 42, 29, renderer.state.maxPlayers, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: 0,
    })

    // 5. Character Difference (`x = 655, y = 315, w = 42, h = 29` per create-game-bg.png box & D2Multi.dll 0x6f9eaa50..0x6f9eac00)
    drawCheckbox(renderer,
      431,
      323,
      renderer.state.charDifferenceEnabled,
      L.charDifference,
      renderer.state.charDifferenceEnabled ? 4 : 5,
      'joingameclickbox.png',
    )
    if (!renderer.state.charDifferenceEnabled) {
      const glbImg = renderer.images.get('grey-level-box.png')
      if (glbImg) {
        renderer.ctx.drawImage(glbImg, 659, 316)
      }
    }
    drawEditBox(renderer, 'charDifference', 655, 315, 42, 29, renderer.state.charDifference, {
      drawFrameImage: false,
      font: 'fontformal12',
      color: renderer.state.charDifferenceEnabled ? 0 : 5,
    })

    // 6. Select Difficulty (`Normal`, `Nightmare`, `Hell` per D2Multi.dll 0x6f9eac30..0x6f9ead20 & 0x6f9e517b..0x6f9e535f)
    const selectedCharForDiff = renderer.state.roster[renderer.state.selectedSlotIndex]
    const nightmareUnlocked = isDifficultyUnlocked(selectedCharForDiff, 'nightmare')
    const hellUnlocked = isDifficultyUnlocked(selectedCharForDiff, 'hell')
    renderer.drawBitmapText(L.selectDifficulty, 427, 350, { font: 'font16', color: 4, align: 'left' })
    drawRadioButton(renderer, 430, 368, renderer.state.difficulty === 'normal', L.normal, false)
    drawRadioButton(renderer,
      555,
      368,
      renderer.state.difficulty === 'nightmare' && nightmareUnlocked,
      L.nightmare,
      !nightmareUnlocked,
    )
    drawRadioButton(renderer,
      698,
      368,
      renderer.state.difficulty === 'hell' && hellUnlocked,
      L.hell,
      !hellUnlocked,
    )
  }

  // Bottom Channel Character Lineup Bar (`y = 500..585` per D2Multi.dll 0x6f9ea0c0 / 0x6f9d2940 / 0x6f9db42a, #696 & #707)
  const selectedChar = renderer.state.roster[renderer.state.selectedSlotIndex]
  if (selectedChar) {
    const avatarFrame = renderer.state.avatarAnims[selectedChar.heroToken]?.frameIndex ?? 0
    drawCharacterAvatar(renderer, selectedChar, avatarFrame, 64, 578)
    const rawTitle = getRosterCharacterTitle(selectedChar)
    renderer.drawBitmapText(`${rawTitle}${selectedChar.name}`, 134, 528, {
      font: 'font16',
      color: selectedChar.isHardcore ? 1 : 4,
      align: 'left',
    })
    const levelAndClassText = formatCharacterLevelAndClass(
      selectedChar.level,
      selectedChar.classId,
      sRecord,
    )
    renderer.drawBitmapText(levelAndClassText, 134, 548, {
      font: 'fontformal10',
      color: 0,
      align: 'left',
    })
  }

  for (const btn of getStageButtons(renderer)) {
    drawButton(renderer, btn)
  }
}

/**
 * D2Client.dll victory screen `0x6faf3a70`:
 * - Expansion (`0x6fbc9854 != 0`): 800x600 `endgame2.dc6` (`Palette\endgame2\pal.pl2`).
 * - Classic (`0x6fbc9854 == 0`): 640x480 `endgame.dc6` (`Palette\endgame\pal.pl2`) centered at
 *   `(80, 60)` over `#000000`, with string 5099 at `y = 107` and Classic row positions (`0x6faf3710`, `0x6faf2c70`).
 */
export function renderEndGame(renderer: FrontendRendererContext): void {
  const endGame = renderer.state.endGame
  if (!endGame) {
    throw new Error('end_game stage without victory screen state')
  }
  const expansion = endGame.expansion ?? true
  const L = getEndGameLayout113c(expansion)
  const assets = getEndGameAssets113c(expansion)
  const bg = renderer.images.get(assets.bgKey)
  const ok = renderer.images.get(assets.okKey)
  if (!bg || !ok) {
    throw new Error(`Missing victory screen images ${assets.bgKey} / ${assets.okKey}`)
  }
  if (L.offsetX !== 0 || L.offsetY !== 0) {
    renderer.ctx.fillStyle = '#000000'
    renderer.ctx.fillRect(0, 0, 800, 600)
  }
  renderer.ctx.drawImage(bg, L.offsetX, L.offsetY)

  const font42 = renderer.fontMetas.font42
  const font16 = renderer.fontMetas.font16
  if (!font42 || !font16) {
    throw new Error('Missing font42 / font16 metrics for the victory screen')
  }
  const h42 = font42.glyphs[65]?.frameH ?? font42.lineHeight
  const h16 = font16.glyphs[65]?.frameH ?? font16.lineHeight
  const centerX = L.offsetX + Math.trunc(L.width / 2)
  const gold = { font: 'font42', color: 4, align: 'center', atlasKey: assets.font42Key } as const
  renderer.drawBitmapText(renderer.requireStr(5098), centerX, L.offsetY + L.congratsBottom - h42, gold)
  if (L.vanquishedBottom !== null) {
    renderer.drawBitmapText(renderer.requireStr(5099), centerX, L.offsetY + L.vanquishedBottom - h42, gold)
  }
  renderer.drawBitmapText(endGame.nameLine, centerX, L.offsetY + L.nameBottom - h42, gold)
  renderer.drawBitmapText(renderer.requireStr(5100), centerX, L.offsetY + L.knownAsBottom - h42, gold)
  renderer.drawBitmapText(endGame.titleLine, centerX, L.offsetY + L.titleBottom - h42, gold)

  const frame = endGame.pressed ? 1 : 0
  const okDrawX = L.offsetX + L.okX
  const okDrawY = L.offsetY + L.okBottom - L.okH
  renderer.ctx.drawImage(ok, frame * L.okW, 0, L.okW, L.okH, okDrawX, okDrawY, L.okW, L.okH)
  const label = renderer.requireStr(5102, 'ok')
  const shift = endGame.pressed ? 2 : 0
  const labelX = centerX - Math.trunc(renderer.measureBitmapText(label, 'font16') / 2) - shift
  renderer.drawBitmapText(label, labelX, L.offsetY + L.okLabelBottom + shift - h16, {
    font: 'font16',
    color: 0,
    atlasKey: assets.font16Key,
  })
}

/**
 * `D2Client.dll 0x6FAF3420` (`DrawDisconnectError`) + `0x6FAF3A40` modal countdown loop:
 * clears to `#000000`, renders in Font 3 (`font42`) if `w < 800 - 40` else wrapped Font 2 (`font30`)
 * at width `600` (`yBottom = 200 + 2 * i * lineHeight`), decrements `remainingFrames`, and invokes
 * `onDisconnectErrorDone` once it reaches `0`.
 */
export function renderDisconnectError(renderer: FrontendRendererContext): void {
  const ctx = renderer.ctx
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, 800, 600)
  const err = renderer.state.disconnectError
  if (!err) return
  const font42 = renderer.fontMetas.font42
  const font30 = renderer.fontMetas.font30
  if (!font42 || !font30) {
    throw new Error('Missing font42 / font30 metrics for the disconnect error screen')
  }
  const layout = computeDisconnectErrorLayout113c(
    err.message,
    800,
    (text, font) => renderer.measureBitmapText(text, font),
    (text, maxWidth) => renderer.wrapText(text, maxWidth, 'font30'),
    font30.lineHeight,
  )
  const activeMeta = layout.font === 'font42' ? font42 : font30
  const glyphH = activeMeta.glyphs[65]?.frameH ?? activeMeta.lineHeight
  for (const line of layout.lines) {
    renderer.drawBitmapText(line.text, line.x, line.yBottom - glyphH, {
      font: layout.font,
      color: layout.color,
    })
  }
  if (err.remainingFrames > 0) {
    err.remainingFrames -= 1
  }
  if (err.remainingFrames <= 0) {
    renderer.state.disconnectError = null
    renderer.onDisconnectErrorDone?.(renderer.state, err)
  }
}

/** OK button hit test of `0x6faf2e70` / `0x6faf2f00`: x in [w/2-48, w/2+48], y in [h-112, h-80] (inclusive). */
export function isInsideEndGameOk(renderer: FrontendRendererContext, x: number, y: number): boolean {
  const L = getEndGameLayout113c(renderer.state.endGame?.expansion ?? true)
  const lx = x - L.offsetX
  const ly = y - L.offsetY
  return lx >= L.okX && lx <= L.okX + L.okW && ly >= L.okBottom - L.okH && ly <= L.okBottom
}

/** `0x6fbcc38c = 1`: the victory loop ends; the client continues to the lobby. */
export function finishEndGame(renderer: FrontendRendererContext): void {
  if (!renderer.onEndGameDone) {
    throw new Error('FrontendRenderer.onEndGameDone is not set: the victory screen cannot return to the lobby')
  }
  renderer.state.endGame = null
  renderer.onEndGameDone(renderer.state)
}

export function renderDoorLoading(renderer: FrontendRendererContext): void {
  const ctx = renderer.ctx
  ctx.fillStyle = '#000000'
  ctx.fillRect(0, 0, 800, 600)

  // D2Client.dll 0x6FB71590..0x6FB715BE: non-English locales prefer `DATA\LOCAL\UI\LoadingScreen` (`loadingDoorLocal`) when present.
  const isNonEnglish = isChiFrontendActive()
  const doorStrip =
    (isNonEnglish ? renderer.manifest?.animStrips['loadingDoorLocal'] : undefined) ??
    renderer.manifest?.animStrips['loadingDoor']
  if (!doorStrip || doorStrip.frames.length === 0) {
    throw new Error('Missing loadingDoor animation strip in manifest.json')
  }
  const img = renderer.images.get(doorStrip.file)
  if (!img) {
    throw new Error(`Missing loaded image for loadingDoor strip "${doorStrip.file}"`)
  }
  const idx = Math.max(0, Math.min(doorStrip.frames.length - 1, renderer.state.doorFrame))
  const f = doorStrip.frames[idx]!
  // Per D2Client.dll 0x6fb71935..0x6fb71971:
  // Loadingscreen.dc6 is 256x256 (0x100x0x100), drawn 1:1 centered at:
  //   x = (screenW / 2) - 0x80 = 400 - 128 = 272
  //   y_bottom = (screenH / 2) + 0x80 = 300 + 128 = 428 -> y_top = 428 - 256 = 172
  const drawW = f.w
  const drawH = f.h
  const drawX = Math.floor((800 - drawW) / 2)
  const drawY = Math.floor((600 - drawH) / 2)
  ctx.drawImage(img, f.x, f.y, f.w, f.h, drawX, drawY, drawW, drawH)
}
