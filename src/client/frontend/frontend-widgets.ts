/** Shared front-end canvas widget primitives (anim strips, avatars, buttons, editboxes, checkboxes, radios, logo). */

import {
  ensureAvatarComposite,
  getReadyAvatarComposite,
  hasActiveCharacterSkinAvatar,
} from './avatar-compositor.ts'
import { getAnimImageLoopFrame } from './flow/campfire-layout.ts'
import type { ActiveInputField, RosterCharacter } from './flow/types.ts'
import type {
  FrontendColorIndex,
  FrontendFontName,
  FrontendRendererContext,
  PackedAnimStripMeta,
  UiButtonDef,
} from './frontend-context.ts'
import { parseMcpAvatarStatstring } from './statstring-avatar.ts'

/**
 * Draw an animated strip frame at `(controlX + frame.anchorX, controlY + frame.anchorY)`.
 * Supports `D2Gdi` `drawMode`:
 * - `drawMode === 5` (`DRAWMODE_NORMAL` / `false`): standard `'source-over'` opaque draw
 * - `drawMode === 3` (`DRAWMODE_MODULATE` / `true`): `'screen'` additive/modulate blend
 * - `drawMode === 1` (`DRAWMODE_TRANS50`): 50% alpha
 * Fails fast if strip or image is missing (`#709`).
 */
export function drawAnimStripFrame(
  renderer: FrontendRendererContext,
  strip: PackedAnimStripMeta | undefined,
  frameIdx: number,
  controlX: number,
  controlY: number,
  additiveOrDrawMode: boolean | number = false,
): void {
  if (!strip || strip.frames.length === 0) {
    throw new Error('Missing or empty animation strip metadata')
  }
  const img = renderer.images.get(strip.file)
  if (!img) {
    throw new Error(`Missing loaded image for animation strip "${strip.file}"`)
  }
  const safeIdx = ((frameIdx % strip.frames.length) + strip.frames.length) % strip.frames.length
  const f = strip.frames[safeIdx]!
  const mode =
    typeof additiveOrDrawMode === 'number'
      ? additiveOrDrawMode
      : additiveOrDrawMode
        ? 3
        : (strip.drawMode ?? 5)

  if (mode === 3) {
    renderer.ctx.save()
    renderer.ctx.globalCompositeOperation = 'screen'
    renderer.ctx.drawImage(
      img,
      f.x,
      f.y,
      f.w,
      f.h,
      controlX + f.anchorX,
      controlY + f.anchorY,
      f.w,
      f.h,
    )
    renderer.ctx.restore()
  } else if (mode === 1) {
    renderer.ctx.save()
    renderer.ctx.globalAlpha = 0.5
    renderer.ctx.drawImage(
      img,
      f.x,
      f.y,
      f.w,
      f.h,
      controlX + f.anchorX,
      controlY + f.anchorY,
      f.w,
      f.h,
    )
    renderer.ctx.restore()
  } else {
    renderer.ctx.drawImage(
      img,
      f.x,
      f.y,
      f.w,
      f.h,
      controlX + f.anchorX,
      controlY + f.anchorY,
      f.w,
      f.h,
    )
  }
}

/**
 * Draw a character TN avatar at the control point (#696, #719, #926):
 * - When the MCP 0x19 (MCP_CHARLIST2) statstring has equipped components,
 *   blits the runtime-composited CLASS-TN-WCLASS paperdoll (same /chars/<class>
 *   layer packs as in-game; D2Launch.dll 0x6fa4a440 statstring semantics).
 * - While that composite loads (or without layer packs), falls back to the
 *   baked base TN strip from manifest.charAvatars[char.heroToken].
 */
export function drawCharacterAvatar(
  renderer: FrontendRendererContext,
  char: RosterCharacter,
  frameIdx: number,
  controlX: number,
  controlY: number,
): void {
  const avatarStrip = renderer.manifest?.charAvatars[char.heroToken]

  const avatarDesc =
    char.avatarDesc ??
    parseMcpAvatarStatstring(char.statstring, char.classId, char.equipmentGraphics)

  // Issue #926: equipped looks come from the runtime paperdoll compositor
  // (same `/chars/<class>` layer packs as in-game). While it loads — or when
  // it is unavailable (no packs / node) — the baked naked TN strip remains
  // the fallback, replacing the never-implemented avatar-layers sprites.
  if (avatarDesc.hasEquippedComponents || hasActiveCharacterSkinAvatar(char.heroToken)) {
    const composite = getReadyAvatarComposite(char.heroToken, avatarDesc)
    if (composite && composite.frames.length > 0) {
      const safeIdx2 =
        ((frameIdx % composite.frames.length) + composite.frames.length) %
        composite.frames.length
      const cf = composite.frames[safeIdx2]!
      renderer.ctx.drawImage(
        composite.sheet,
        cf.x,
        cf.y,
        cf.w,
        cf.h,
        controlX + cf.anchorX,
        controlY + cf.anchorY,
        cf.drawW ?? cf.w,
        cf.drawH ?? cf.h,
      )
      return
    }
    void ensureAvatarComposite(char.heroToken, avatarDesc)
  }

  drawAnimStripFrame(renderer, avatarStrip, frameIdx, controlX, controlY, false)
}

/**
 * Draw a button strictly following `D2Win.dll` `Button_Draw` (`0x6f8efa80`) and `Button_DrawText` (`0x6f8ef94e`):
 * - `h >= 35` (`0x23`): `fontexocet10` (`fontId = 9`), `yAdjust = 4`
 * - `h < 35`:           `fontridiculous` (`fontId = 10`), `yAdjust = h === 32 ? 3 : h > 20 ? 2 : 1`
 * - `color = 0`, `blendMode = 'multiply'` (`D2Gdi` `blendMode = 4` `multiplyBlend[src][dst]`)
 * - Pressed offset `(-2, +2)` (`0x6f8ef94e sub ebx, 2; add edi, 2`)
 * - Disabled state (`#706`): rendered with `DRAWMODE_TRANS50` (`globalAlpha = 0.5`) and disabled frame offset if present (never CSS `brightness`).
 */
export function drawButton(renderer: FrontendRendererContext, btn: UiButtonDef): void {
  const img = renderer.images.get(btn.sprite)
  const isDown = !btn.disabled && renderer.pressedButtonId === btn.id
  if (btn.disabled) {
    renderer.ctx.save()
    renderer.ctx.globalAlpha = 0.5
  }
  if (img) {
    const numFrames = btn.disabledFrameOffset !== undefined ? 3 : 2
    const stateW = Math.floor(img.width / numFrames)
    const stateH = img.height
    const frameIndex = btn.disabled
      ? (btn.disabledFrameOffset ?? 0)
      : isDown
        ? 1
        : 0
    const sx = frameIndex * stateW
    renderer.ctx.drawImage(img, sx, 0, stateW, stateH, btn.x, btn.y, btn.w, btn.h)
  }
  if (btn.label) {
    const dx = isDown ? -2 : 0
    const dy = isDown ? 2 : 0
    const font: FrontendFontName = btn.font ?? (btn.h >= 35 ? 'fontexocet10' : 'fontridiculous')
    const yAdjust = btn.h >= 35 ? 4 : btn.h === 32 ? 3 : btn.h > 20 ? 2 : 1
    const meta = renderer.fontMetas[font]
    const lineHeight = meta?.lineHeight ?? (btn.h >= 35 ? 13 : 8)
    const frameH = meta?.glyphs[65]?.frameH ?? lineHeight
    const centerX = btn.x + Math.floor(btn.w / 2) + dx
    const color: FrontendColorIndex = btn.color ?? 0

    if (btn.label.includes('\n')) {
      // Two-line button (`[esi+0x40] & 0x40` at 0x6f8ef954..0x6f8efa55)
      const lines = btn.label.split('\n')
      const third = Math.trunc((btn.h - lineHeight) / 3)
      const yBottom1 = btn.y + btn.h - 2 * third + yAdjust + dy
      const yBottom2 = btn.y + btn.h - third + yAdjust + dy
      renderer.drawBitmapText(lines[0] ?? '', centerX, yBottom1 - frameH, {
        font,
        color,
        align: 'center',
        vAlign: 'top',
        blendMode: 'multiply',
      })
      renderer.drawBitmapText(lines[1] ?? '', centerX, yBottom2 - frameH, {
        font,
        color,
        align: 'center',
        vAlign: 'top',
        blendMode: 'multiply',
      })
    } else {
      const yBottom = btn.y + btn.h - ((btn.h - lineHeight) >> 1) + yAdjust + dy
      renderer.drawBitmapText(btn.label, centerX, yBottom - frameH, {
        font,
        color,
        align: 'center',
        vAlign: 'top',
        blendMode: 'multiply',
      })
    }
  }
  if (btn.disabled) {
    renderer.ctx.restore()
  }
}

/**
 * Draw a Diablo II editbox (`textbox.png` or custom rect) with text and a 250ms blinking `"_"` underscore cursor
 * (`D2Win.dll` `0x6f8f1c70` / `D2WinEditBox.cpp:1184-1193`, `#705`).
 */
export function drawEditBox(
  renderer: FrontendRendererContext,
  field: Exclude<ActiveInputField, null>,
  x: number,
  y: number,
  w: number,
  h: number,
  value: string,
  options: {
    drawFrameImage?: boolean
    maskChar?: string
    font?: FrontendFontName
    color?: FrontendColorIndex
  } = {},
): void {
  if (options.drawFrameImage) {
    const tbImg = renderer.images.get('textbox.png')
    if (tbImg) {
      renderer.ctx.drawImage(tbImg, 0, 0, tbImg.width, tbImg.height, x, y, w, h)
    }
  }
  const displayValue = options.maskChar ? options.maskChar.repeat(value.length) : value
  const font = options.font ?? 'fontformal12'
  const color = options.color ?? 0
  const padX = 7
  const innerW = Math.max(16, w - padX * 2)
  const textW = renderer.measureBitmapText(displayValue, font)
  const cursorW = renderer.state.activeInput === field ? 10 : 0
  const scrollX = textW + cursorW > innerW ? textW + cursorW - innerW : 0
  const drawX = x + padX - scrollX
  const canClip =
    typeof renderer.ctx.save === 'function' &&
    typeof renderer.ctx.beginPath === 'function' &&
    typeof renderer.ctx.rect === 'function' &&
    typeof renderer.ctx.clip === 'function' &&
    typeof renderer.ctx.restore === 'function'
  if (canClip) {
    renderer.ctx.save()
    renderer.ctx.beginPath()
    renderer.ctx.rect(x + 2, y, Math.max(1, w - 4), h)
    renderer.ctx.clip()
  }
  try {
    renderer.drawBitmapText(displayValue, drawX, y + Math.floor(h / 2), {
      font,
      color,
      align: 'left',
      vAlign: 'middle',
    })

    // Per D2WinEditBox.cpp:1184-1193 (`(GetTickCount() >>> 8) & 1` / `Math.floor(nowMs / 250) & 1`),
    // draw an underscore `"_"` glyph immediately after the typed text using the active bitmap font.
    if (renderer.state.activeInput === field && (Math.floor(renderer.lastRenderNowMs / 250) & 1) !== 0) {
      renderer.drawBitmapText('_', drawX + textW, y + Math.floor(h / 2), {
        font,
        color,
        align: 'left',
        vAlign: 'middle',
      })
    }
  } finally {
    if (canClip) {
      renderer.ctx.restore()
    }
  }
}

export function drawCheckbox(
  renderer: FrontendRendererContext,
  x: number,
  y: number,
  checked: boolean,
  label: string,
  labelColor: FrontendColorIndex = 4,
  sprite = 'clickbox.png',
): void {
  const cbImg = renderer.images.get(sprite)
  if (cbImg) {
    const w = Math.floor(cbImg.width / 2)
    const h = cbImg.height
    renderer.ctx.drawImage(cbImg, checked ? w : 0, 0, w, h, x, y, w, h)
  }
  renderer.drawBitmapText(label, x + 22, y + 1, {
    font: 'font16',
    color: labelColor,
    align: 'left',
  })
}

export function drawRadioButton(
  renderer: FrontendRendererContext,
  x: number,
  y: number,
  selected: boolean,
  label: string,
  disabled = false,
): void {
  const rbImg = renderer.images.get('radiobutton.png')
  if (rbImg) {
    const w = Math.floor(rbImg.width / 2)
    const h = rbImg.height
    if (disabled) {
      renderer.ctx.save()
      renderer.ctx.globalAlpha = 0.5
      renderer.ctx.drawImage(rbImg, 0, 0, w, h, x, y, w, h)
      renderer.ctx.restore()
    } else {
      renderer.ctx.drawImage(rbImg, selected ? w : 0, 0, w, h, x, y, w, h)
    }
  }
  renderer.drawBitmapText(label, x + 22, y + 1, {
    font: 'font16',
    color: disabled ? 5 : 4,
    align: 'left',
  })
}

export function drawBurningMainLogo(renderer: FrontendRendererContext): void {
  if (!renderer.manifest) return
  const tick = renderer.state.globalTick
  const blackStrip = renderer.manifest.animStrips['logoMainBlack']
  const fireStrip = renderer.manifest.animStrips['logoMainFire']
  if (blackStrip) {
    const frameIdx = getAnimImageLoopFrame(tick, blackStrip.frameCount, blackStrip.rate ?? 1)
    drawAnimStripFrame(renderer, blackStrip, frameIdx, 400, 120, false)
  }
  if (fireStrip) {
    const frameIdx = getAnimImageLoopFrame(tick, fireStrip.frameCount, fireStrip.rate ?? 1)
    drawAnimStripFrame(renderer, fireStrip, frameIdx, 400, 120, true)
  }
}
