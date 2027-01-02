/** Title, Battle.net login, terms of use, create account, please read, and popup modal screen renderers. */

import { resolveBnetConnectStageText } from '../flow/auth-flow.ts'
import { D2LAUNCH_CONTROL_RECORDS } from '../flow/campfire-layout.ts'
import { getTermsWrappedLines } from '../frontend-bitmap-font.ts'
import type { FrontendRendererContext } from '../frontend-context.ts'
import { getStageButtons } from '../frontend-stage-buttons.ts'
import {
  drawBurningMainLogo,
  drawButton,
  drawEditBox,
} from '../frontend-widgets.ts'
import { formatLoginScreenErrorForDisplay } from '../../session/active-char-lock.ts'

export function renderMainMenu(renderer: FrontendRendererContext, showConnectingModal: boolean): void {
  const bg = renderer.images.get('bg-main-menu.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  drawBurningMainLogo(renderer)

  if (!showConnectingModal) {
    for (const btn of renderer.getActiveButtons()) {
      drawButton(renderer, btn)
    }
  } else {
    // Render `PopUp_340x224.dc6` at (230, 188) and single BNCS stage status control (`0x6fa6158c`, #699)
    const popup = renderer.images.get('popup-340x224.png')
    if (popup) renderer.ctx.drawImage(popup, 230, 188)

    const modalSpec = D2LAUNCH_CONTROL_RECORDS.bnetConnectingModal
    const titleText = renderer.requireStr(modalSpec.titleCenter.tblId, 'battleNet')
    const stageStatusText = resolveBnetConnectStageText(
      renderer.state,
      renderer.getLocalizedStrings(),
    )

    renderer.drawBitmapText(titleText, modalSpec.titleCenter.x, 214, {
      font: 'font24',
      color: 4,
      align: 'center',
    })
    renderer.drawWrappedBitmapText(
      stageStatusText,
      modalSpec.statusText.centerX,
      modalSpec.statusText.centerY,
      modalSpec.statusText.w,
      {
        font: 'fontformal12',
        color: 0,
        align: 'center',
      },
    )

    for (const btn of renderer.getActiveButtons()) {
      drawButton(renderer, btn)
    }
  }

  // Version string at bottom-left (`D2Launch.dll` 0x6fa64310: x=0, w=200, y_bottom=599, h=40, align=2, Font16, color=0)
  renderer.drawBitmapText('v 1.13c', 100, 560, { font: 'font16', color: 0, align: 'center' })
}

export function renderBnetLogin(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-main-menu.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  drawBurningMainLogo(renderer)

  const headerSpec = D2LAUNCH_CONTROL_RECORDS.bnetLoginHeader
  // Title: .tbl 5204 ("Battle.net Log In") below the Expansion Set / Lord of Destruction banner
  renderer.drawBitmapText(
    renderer.requireStr(headerSpec.title.tblId, 'loginTitle'),
    headerSpec.title.centerX,
    headerSpec.title.y + 10,
    {
      font: 'font24',
      color: 4,
      align: 'center',
    },
  )

  const loginErr = !renderer.state.popupModal
    ? renderer.state.loginError || renderer.state.lastError
    : null
  if (loginErr) {
    const displayErr = formatLoginScreenErrorForDisplay(loginErr)
    renderer.drawWrappedBitmapText(displayErr, headerSpec.instruction.centerX, 244, 700, {
      font: 'fontformal11',
      color: 1,
      align: 'center',
      lineStep: 14,
      maxLines: 4,
    })
  } else {
    // Instruction: .tbl 5205 at (200, 244, 400, 60) (#700)
    renderer.drawWrappedBitmapText(
      renderer.requireStr(headerSpec.instruction.tblId, 'loginInstruction'),
      headerSpec.instruction.centerX,
      headerSpec.instruction.y + 8,
      headerSpec.instruction.w,
      {
        font: 'fontformal12',
        color: 0,
        align: 'center',
        lineStep: 18,
      },
    )
  }

  // Account Name label & editbox (D2Launch.dll 0x6fa61310..0x6fa616d0)
  renderer.drawBitmapText(renderer.requireStr(5206, 'accountName'), 278, 296, {
    font: 'font16',
    color: 4,
    align: 'left',
  })
  drawEditBox(renderer, 'accountName', 278, 316, 243, 31, renderer.state.accountName, {
    drawFrameImage: true,
    font: 'fontformal12',
    color: 0,
  })

  // Password label & editbox
  renderer.drawBitmapText(renderer.requireStr(5207, 'password'), 278, 356, {
    font: 'font16',
    color: 4,
    align: 'left',
  })
  drawEditBox(renderer, 'accountPassword', 278, 376, 243, 31, renderer.state.accountPassword, {
    drawFrameImage: true,
    maskChar: '*',
    font: 'fontformal12',
    color: 0,
  })

  for (const btn of getStageButtons(renderer)) {
    drawButton(renderer, btn)
  }
}

/**
 * Stage: Battle.net Terms of Use (`D2Launch.dll` `0x6fa51450`, layout `0x6fa60bf0`).
 */
export function renderBnetTermsOfUse(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-main-menu.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  drawBurningMainLogo(renderer)

  const touBg = renderer.images.get('terms-of-use-bg.png')
  if (touBg) {
    renderer.ctx.drawImage(touBg, 103, 75)
  }

  renderer.drawBitmapText(renderer.requireStr(5180, 'termsOfUseTitle'), 388, 104, {
    font: 'font24',
    color: 4,
    align: 'center',
  })

  const lines = getTermsWrappedLines(renderer)
  const visibleLines = 18
  const lineStep = 16
  const maxScroll = Math.max(0, lines.length - visibleLines)
  const startLine = Math.max(0, Math.min(maxScroll, renderer.state.termsScrollLine))

  renderer.ctx.save()
  renderer.ctx.beginPath()
  renderer.ctx.rect(120, 149, 540, 318)
  renderer.ctx.clip()
  for (let i = 0; i < visibleLines; i++) {
    const lineText = lines[startLine + i]
    if (lineText === undefined) break
    if (lineText.length > 0) {
      renderer.drawBitmapText(lineText, 120, 149 + i * lineStep, {
        font: 'fontformal10',
        color: 0,
        align: 'left',
      })
    }
  }
  renderer.ctx.restore()

  const sbImg = renderer.images.get('scrollbar.png')
  if (sbImg) {
    const fw = 12
    const fh = 14
    renderer.ctx.drawImage(sbImg, 0, 0, fw, fh, 668, 149, fw, fh)
    renderer.ctx.drawImage(sbImg, fw, 0, fw, fh, 668, 453, fw, fh)
    const trackTop = 163
    const trackBottom = 439
    const ratio = maxScroll > 0 ? startLine / maxScroll : 0
    const thumbY = Math.round(trackTop + ratio * (trackBottom - trackTop))
    renderer.ctx.drawImage(sbImg, fw * 4, 0, fw, fh, 668, thumbY, fw, fh)
  }

  for (const btn of getStageButtons(renderer)) {
    drawButton(renderer, btn)
  }
}

/**
 * Stage: Create Battle.net Account (`D2Launch.dll` `0x6fa57780`, layout `0x6fa61310..0x6fa61fa0`).
 */
export function renderBnetCreateAccount(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-main-menu.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  drawBurningMainLogo(renderer)

  // Instruction text (strId = 5223 "Enter the Name and Password for your new battle.net account."): (200, 250, 400, 100), font16, centered
  renderer.drawWrappedBitmapText(renderer.requireStr(5223, 'createAccountInstruction'), 400, 250, 400, {
    font: 'font16',
    color: 0,
    align: 'center',
    lineStep: 17,
  })

  // Field 1: Account Name (strId = 5224) label at (321, 308), frame/editbox at (319, 321, 169, 26)
  renderer.drawBitmapText(renderer.requireStr(5224, 'accountName'), 321, 308, {
    font: 'font16',
    color: 4,
    align: 'left',
  })
  drawEditBox(renderer, 'accountName', 319, 321, 169, 26, renderer.state.accountName, {
    drawFrameImage: true,
    font: 'fontformal12',
    color: 0,
  })

  // Field 2: Password (strId = 5225) label at (321, 362), frame/editbox at (319, 375, 169, 26)
  renderer.drawBitmapText(renderer.requireStr(5225, 'password'), 321, 362, {
    font: 'font16',
    color: 4,
    align: 'left',
  })
  drawEditBox(renderer, 'accountPassword', 319, 375, 169, 26, renderer.state.accountPassword, {
    drawFrameImage: true,
    maskChar: '*',
    font: 'fontformal12',
    color: 0,
  })

  // Field 3: Verify Password (strId = 10834) label at (321, 416), frame/editbox at (319, 429, 169, 26)
  renderer.drawBitmapText(renderer.requireStr(10834, 'verifyPassword'), 321, 416, {
    font: 'font16',
    color: 4,
    align: 'left',
  })
  drawEditBox(renderer,
    'accountVerifyPassword',
    319,
    429,
    169,
    26,
    renderer.state.accountVerifyPassword,
    {
      drawFrameImage: true,
      maskChar: '*',
      font: 'fontformal12',
      color: 0,
    },
  )

  for (const btn of getStageButtons(renderer)) {
    drawButton(renderer, btn)
  }
}

/**
 * Stage: PLEASE READ Confirmation (`D2Launch.dll` `0x6fa584d0`, layout `0x6fa620f0..0x6fa621e0`).
 */
export function renderBnetPleaseRead(renderer: FrontendRendererContext): void {
  const bg = renderer.images.get('bg-main-menu.png')
  if (bg) renderer.ctx.drawImage(bg, 0, 0)

  drawBurningMainLogo(renderer)

  const touBg = renderer.images.get('terms-of-use-bg.png')
  if (touBg) {
    renderer.ctx.drawImage(touBg, 103, 75)
  }

  renderer.drawBitmapText(renderer.requireStr(5227, 'pleaseReadTitle'), 388, 104, {
    font: 'font24',
    color: 4,
    align: 'center',
  })

  const para1 = renderer.requireStr(5228, 'pleaseReadPara1')
  const para2 = renderer.requireStr(5229, 'pleaseReadPara2')
  const para3 = renderer.requireStr(5230, 'pleaseReadPara3')

  renderer.drawWrappedBitmapText(para1, 395, 162, 570, {
    font: 'fontformal12',
    color: 0,
    align: 'center',
    lineStep: 17,
  })
  renderer.drawWrappedBitmapText(para2, 395, 292, 570, {
    font: 'fontformal12',
    color: 0,
    align: 'center',
    lineStep: 17,
  })
  renderer.drawWrappedBitmapText(para3, 395, 382, 570, {
    font: 'fontformal12',
    color: 0,
    align: 'center',
    lineStep: 17,
  })

  for (const btn of getStageButtons(renderer)) {
    drawButton(renderer, btn)
  }
}

/**
 * Render a centered `PopUpOK.dc6` (`268x176`) modal popup at `(268, 212)` (`D2Launch.dll` `0x6fa55090`).
 */
export function renderPopupModal(renderer: FrontendRendererContext, modal: {
  readonly title?: string | undefined
  readonly message: string
}): void {
  const popupImg = renderer.images.get('popup-okcancel.png')
  if (popupImg) {
    renderer.ctx.drawImage(popupImg, 268, 212)
  }

  if (modal.title) {
    renderer.drawWrappedBitmapText(modal.title, 400, 232, 224, {
      font: 'fontformal12',
      color: 1,
      align: 'center',
      lineStep: 15,
      maxLines: 2,
    })
    renderer.drawWrappedBitmapText(modal.message, 400, 256, 224, {
      font: 'fontformal12',
      color: 0,
      align: 'center',
      lineStep: 15,
      maxLines: 4,
    })
  } else {
    renderer.drawWrappedBitmapText(modal.message, 400, 238, 224, {
      font: 'fontformal12',
      color: 0,
      align: 'center',
      lineStep: 16,
      maxLines: 4,
    })
  }

  for (const btn of renderer.getActiveButtons()) {
    drawButton(renderer, btn)
  }
}
