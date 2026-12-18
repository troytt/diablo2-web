/**
 * Diablo II v1.13c Health & Mana Globes (`Panel\Hlthmana.dc6` & `Panel\overlap.dc6`).
 *
 * Implements bottom-up liquid clipping proportional to `hp / maxHp` and `mana / maxMana`,
 * poison green globe state, demon/angel gargoyle glass relief overlays (`overlap.dc6`),
 * and hover/click-to-lock numerical readout (`Life: X / Y`, `Mana: X / Y`).
 */

import type { D2FontRenderer } from './font.ts'
import type { TblLang } from '../i18n/lang.ts'
import { reportMissingArt } from '../../client/scene/world-renderer.ts'
import { resolveTblKey } from '../../common/data/canonical-tbl-strings.ts'

export type VitalSmoothStatId = 6 | 8 | 10

export interface VitalSmoothSlotState {
  target: number
  tTarget: number
  start: number
  tStart: number
  initialized: boolean
}

/**
 * D2Client.dll `0x6FAD6B20..0x6FAD6CCA` (`sub_6FAD6B20`):
 * 3-slot (`stat 6` = Life, `stat 8` = Mana, `stat 10` = Stamina) 25fps frame-based linear interpolator
 * for globe liquid clip height and stamina bar fill width.
 *
 * - Slot 0 (`stat 6`, Life): `allowDecreaseSmooth = false` (`bl = 0`) — life decreases snap immediately.
 * - Slot 1 (`stat 8`, Mana): `allowDecreaseSmooth = true` (`bl = 1`).
 * - Slot 2 (`stat 10`, Stamina): `allowDecreaseSmooth = true` (`bl = 1`).
 * - Large jumps (`Math.abs(target - cur) >= (max >> 3)`, i.e. >= 12.5% of max) snap immediately (`start = cur; tStart = frame`).
 * - Small changes interpolate linearly over `duration = clamp(tTarget - tStart, 7, 15)` frames (25fps):
 *   `val = start + Math.trunc(((target - start) * (elapsed + 1)) / duration)` while `cur > 0 && elapsed < duration && target !== start`.
 */
export class VitalStatSmoother113c {
  private readonly slots: [VitalSmoothSlotState, VitalSmoothSlotState, VitalSmoothSlotState] = [
    { target: 0, tTarget: 0, start: 0, tStart: 0, initialized: false },
    { target: 0, tTarget: 0, start: 0, tStart: 0, initialized: false },
    { target: 0, tTarget: 0, start: 0, tStart: 0, initialized: false },
  ]

  reset(): void {
    for (const s of this.slots) {
      s.target = 0
      s.tTarget = 0
      s.start = 0
      s.tStart = 0
      s.initialized = false
    }
  }

  sample(statId: VitalSmoothStatId, rawCur: number, rawMax: number, frame: number): number {
    const cur = Math.trunc(rawCur)
    const max = Math.trunc(rawMax)
    if (max <= 0) return 0

    let slotIdx: 0 | 1 | 2
    let allowDecreaseSmooth: boolean
    if (statId === 6) {
      slotIdx = 0
      allowDecreaseSmooth = false
    } else if (statId === 8) {
      slotIdx = 1
      allowDecreaseSmooth = true
    } else if (statId === 10) {
      slotIdx = 2
      allowDecreaseSmooth = true
    } else {
      // D2Client.dll 0x6FAD6B4E: unsupported statId returns 0 (`xor eax, eax; ret`).
      return 0
    }

    const slot = this.slots[slotIdx]
    const f = Math.max(0, Math.trunc(frame))

    if (!slot.initialized || f <= 1) {
      slot.start = cur
      slot.target = cur
      slot.tStart = f
      slot.tTarget = f
      slot.initialized = true
    }

    if (!allowDecreaseSmooth && cur < slot.target) {
      slot.start = cur
      slot.target = cur
      slot.tTarget = f
      slot.tStart = f
    }

    const delta = slot.target - cur
    if (delta !== 0) {
      const absDelta = delta < 0 ? -delta : delta
      if (absDelta >= (max >> 3)) {
        slot.start = cur
        slot.tStart = f
      } else {
        slot.tStart = slot.tTarget
        slot.start = cur === max ? cur : slot.target
      }
      slot.target = cur
      slot.tTarget = f
    }

    const elapsed = f - slot.tTarget
    let duration = slot.tTarget - slot.tStart
    if (duration > 15) duration = 15
    else if (duration < 7) duration = 7

    let val = cur
    if (cur > 0 && elapsed >= 0 && elapsed < duration) {
      const span = slot.target - slot.start
      if (span !== 0) {
        val = slot.start + Math.trunc((span * (elapsed + 1)) / duration)
      }
    }

    if (val < 0) val = 0
    else if (val > max) val = max
    return val
  }
}

export interface GlobeState {
  readonly hp: number
  readonly maxHp: number
  readonly mana: number
  readonly maxMana: number
  readonly poisoned?: boolean
  /** True while `STATE_HEALTHPOT` (`state = 100` / `0x64`) is active (`D2Client.dll 0x6fad7c3c`). */
  readonly healthPotActive?: boolean
  /** Target HP percentage (`0..100`) from `STAT_HPREGEN (74)` (`D2Client.dll 0x6fad7c5c`). */
  readonly potionLifePercent?: number
  /** True while `STATE_MANAPOT` (`state = 106` / `0x6A`) is active (`D2Client.dll 0x6fad7ad0`). */
  readonly manaPotActive?: boolean
  /** Target Mana percentage (`0..100`) from `STAT_MANARECOVERY (26)` (`D2Client.dll 0x6fad7b06`). */
  readonly potionManaPercent?: number
  /** Optional 25fps frame counter for `0x6FAD6B20` globe fill smoothing. */
  readonly frame?: number
  /** True when the local player is dead (`PLRMODE_DEAD = 0x11`, suppresses 2px life clamp & 0..1 -> 1 text clamp). */
  readonly isDead?: boolean
}

export interface GlobeBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** Canonical 800x600 Life Globe coordinates (`D2Client.dll` `0x6fad7bd0`: `xLeft = 29`, `yBottom = 600 - 13 = 587` -> `yTop = 507`). */
export const LIFE_GLOBE_BOUNDS: GlobeBounds = {
  x: 29,
  y: 507,
  width: 80,
  height: 80,
}

/** Canonical 800x600 Mana Globe coordinates (`D2Client.dll` `0x6fad7a90`: `xLeft = 800 - 111 = 689`, `yBottom = 600 - 13 = 587` -> `yTop = 507`). */
export const MANA_GLOBE_BOUNDS: GlobeBounds = {
  x: 689,
  y: 507,
  width: 80,
  height: 80,
}

/** Canonical 640x480 Life Globe coordinates (`D2Client.dll` `0x6fad7bd0`: `xLeft = 29`, `yBottom = 480 - 13 = 467` -> `yTop = 387`). */
export const LIFE_GLOBE_BOUNDS_640: GlobeBounds = {
  x: 29,
  y: 387,
  width: 80,
  height: 80,
}

/** Canonical 640x480 Mana Globe coordinates (`D2Client.dll` `0x6fad7a90`: `xLeft = 640 - 111 = 529`, `yBottom = 480 - 13 = 467` -> `yTop = 387`). */
export const MANA_GLOBE_BOUNDS_640: GlobeBounds = {
  x: 529,
  y: 387,
  width: 80,
  height: 80,
}

export const SHOW_HP_TEXT_STORAGE_KEY = 'd2_show_hp_text'
export const SHOW_MP_TEXT_STORAGE_KEY = 'd2_show_mp_text'

export class GlobesHud {
  lifeHovered = false
  manaHovered = false
  lifeTextPinned = false
  manaTextPinned = false
  lang: TblLang = 'CHI'
  is640 = false
  smoother = new VitalStatSmoother113c()
  /** Optional listener invoked when pinned `Show HP Text` / `Show MP Text` changes (`0x6FBCC4B0` / `0x6FBCC4B4`). */
  onTextPinChanged: ((showHpText: boolean, showMpText: boolean) => void) | null = null

  constructor() {
    this.restorePersistedTextPins113c()
  }

  /** `D2Client.dll 0x6FAD7E9C..0x6FAD7ED5`: restore persistent `Show HP Text` (`0x6FBCC4B0`) & `Show MP Text` (`0x6FBCC4B4`). */
  restorePersistedTextPins113c(explicit?: { readonly showHpText?: boolean; readonly showMpText?: boolean }): void {
    if (explicit) {
      if (typeof explicit.showHpText === 'boolean') this.lifeTextPinned = explicit.showHpText
      if (typeof explicit.showMpText === 'boolean') this.manaTextPinned = explicit.showMpText
      return
    }
    try {
      if (typeof localStorage !== 'undefined') {
        const hpSaved = localStorage.getItem(SHOW_HP_TEXT_STORAGE_KEY)
        if (hpSaved === '0' || hpSaved === '1') this.lifeTextPinned = hpSaved === '1'
        const mpSaved = localStorage.getItem(SHOW_MP_TEXT_STORAGE_KEY)
        if (mpSaved === '0' || mpSaved === '1') this.manaTextPinned = mpSaved === '1'
      }
    } catch {
      // ignore storage errors
    }
  }

  private persistTextPins113c(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SHOW_HP_TEXT_STORAGE_KEY, this.lifeTextPinned ? '1' : '0')
        localStorage.setItem(SHOW_MP_TEXT_STORAGE_KEY, this.manaTextPinned ? '1' : '0')
      }
    } catch {
      // ignore storage errors
    }
    this.onTextPinChanged?.(this.lifeTextPinned, this.manaTextPinned)
  }

  get hoveredGlobe(): 'hp' | 'mana' | null {
    if (this.lifeHovered) return 'hp'
    if (this.manaHovered) return 'mana'
    return null
  }

  set hoveredGlobe(val: 'hp' | 'mana' | null) {
    this.lifeHovered = val === 'hp'
    this.manaHovered = val === 'mana'
  }

  get lifeGlobeBounds(): GlobeBounds {
    return this.is640 ? LIFE_GLOBE_BOUNDS_640 : LIFE_GLOBE_BOUNDS
  }

  get manaGlobeBounds(): GlobeBounds {
    return this.is640 ? MANA_GLOBE_BOUNDS_640 : MANA_GLOBE_BOUNDS
  }

  /**
   * Compute vertical clip rectangle for a globe given current/max values.
   * Per `D2Client.dll 0x6FAD7ABD..0x6FAD7AC4` (Mana) & `0x6FAD7BF7..0x6FAD7C21` (Life):
   * - Uses truncating integer division `Math.trunc((clampedCur * height) / safeMax)`.
   * - Life Globe (`0x6FAD7C09..0x6FAD7C21`) clamps `clipH` to `minAlivePixels` (`2`) ONLY when
   *   `0 < rawClipH <= minAlivePixels` (`test ebx, ebx; jle` skips `0`) AND `!isDead` (`mode != 0x11`).
   * - Mana Globe (`0x6FAD7A90`) uses `minAlivePixels = 0` (no minimum clamp).
   */
  static computeClipRect(
    bounds: GlobeBounds,
    current: number,
    max: number,
    minAlivePixels = bounds === LIFE_GLOBE_BOUNDS || bounds === LIFE_GLOBE_BOUNDS_640 ? 2 : 0,
    isDead = false,
  ): { srcY: number; dstY: number; clipH: number; ratio: number } {
    const safeMax = Math.max(1, max)
    const clampedCur = Math.max(0, Math.min(safeMax, current))
    const ratio = clampedCur / safeMax
    const rawClipH = Math.trunc((clampedCur * bounds.height) / safeMax)
    const clipH =
      !isDead && minAlivePixels > 0 && rawClipH > 0 && rawClipH <= minAlivePixels
        ? Math.min(bounds.height, minAlivePixels)
        : rawClipH
    const srcY = bounds.height - clipH
    const dstY = bounds.y + srcY
    return { srcY, dstY, clipH, ratio }
  }

  /**
   * `D2Client.dll 0x6FAD7647..0x6FAD7730`: axis-aligned hover rectangles
   * `[0x1e..0x6e] x [H - 0x4b .. H - 0x0f]` (`[30..110] x [H-75..H-15]`) for life and
   * `[W - 0x6f .. W - 0x1f] x [H - 0x4b .. H - 0x0f]` (`[W-111..W-31] x [H-75..H-15]`) for mana.
   */
  handleMouseMove(logicalX: number, logicalY: number): void {
    const screenW = this.is640 ? 640 : 800
    const screenH = this.is640 ? 480 : 600
    const inY = logicalY >= screenH - 75 && logicalY <= screenH - 15
    this.lifeHovered = inY && logicalX >= 30 && logicalX <= 110
    this.manaHovered = inY && logicalX >= screenW - 111 && logicalX <= screenW - 31
  }

  handleClick(logicalX: number, logicalY: number): boolean {
    const screenW = this.is640 ? 640 : 800
    const screenH = this.is640 ? 480 : 600
    const inY = logicalY >= screenH - 75 && logicalY <= screenH - 15
    if (inY && logicalX >= 30 && logicalX <= 110) {
      this.lifeTextPinned = !this.lifeTextPinned
      this.persistTextPins113c()
      return true
    }
    if (inY && logicalX >= screenW - 111 && logicalX <= screenW - 31) {
      this.manaTextPinned = !this.manaTextPinned
      this.persistTextPins113c()
      return true
    }
    return false
  }

  draw(
    ctx: CanvasRenderingContext2D,
    state: GlobeState,
    assets: {
      lifeImg: HTMLImageElement | null
      manaImg: HTMLImageElement | null
      poisonImg: HTMLImageElement | null
      poisonLifeImg?: HTMLImageElement | null
      overlapLeftImg: HTMLImageElement | null
      overlapRightImg: HTMLImageElement | null
    },
    font: D2FontRenderer,
  ): void {
    const lifeBounds = this.lifeGlobeBounds
    const manaBounds = this.manaGlobeBounds
    // D2Client.dll 0x6FAD6B20: smooth on 256x (<< 8) fixed-point vitals when frame is supplied.
    const hpFixed = Math.round(state.hp * 256)
    const maxHpFixed = Math.round(state.maxHp * 256)
    const manaFixed = Math.round(state.mana * 256)
    const maxManaFixed = Math.round(state.maxMana * 256)
    const displayHpFixed =
      state.frame !== undefined
        ? this.smoother.sample(6, hpFixed, maxHpFixed, state.frame)
        : hpFixed
    const displayManaFixed =
      state.frame !== undefined
        ? this.smoother.sample(8, manaFixed, maxManaFixed, state.frame)
        : manaFixed
    const lifeClip = GlobesHud.computeClipRect(lifeBounds, displayHpFixed, maxHpFixed, 2, Boolean(state.isDead))
    const manaClip = GlobesHud.computeClipRect(manaBounds, displayManaFixed, maxManaFixed, 0, Boolean(state.isDead))
    const currentClipH = lifeClip.clipH
    const currentManaClipH = manaClip.clipH

    // Dark socket bowl under globes
    this.drawSocketBowl(ctx, lifeBounds)
    this.drawSocketBowl(ctx, manaBounds)

    // 1a. STATE_HEALTHPOT (100) 25%-alpha incremental red healing preview band (`D2Client.dll 0x6fad7c37..0x6fad7cbd`)
    // Always uses `assets.lifeImg` (`Hlthmana.dc6` frame 0 red liquid) even when `state.poisoned` is true (`0x6fad7c43`).
    if (state.healthPotActive && (state.potionLifePercent ?? 0) > 0 && assets.lifeImg) {
      const clampedLifePct = Math.min(100, Math.max(0, state.potionLifePercent!))
      const targetClipH = Math.min(
        lifeBounds.height,
        Math.trunc((clampedLifePct * lifeBounds.height) / 100),
      )
      if (targetClipH > currentClipH) {
        const bandH = targetClipH - currentClipH
        const bandTop = lifeBounds.height - targetClipH
        const prevAlpha = ctx.globalAlpha ?? 1
        ctx.save()
        ctx.globalAlpha = 0.25
        ctx.drawImage(
          assets.lifeImg,
          0,
          bandTop,
          lifeBounds.width,
          bandH,
          lifeBounds.x,
          lifeBounds.y + bandTop,
          lifeBounds.width,
          bandH,
        )
        ctx.globalAlpha = prevAlpha
        ctx.restore()
      }
    }

    // 1b. Draw Life Liquid (clipped bottom-up, opaque `DRAWMODE_NORMAL = 5` per `0x6fad7cc7..0x6fad7d18`)
    const poisonLiquidImg = assets.poisonImg ?? assets.poisonLifeImg ?? null
    const activeLifeImg = state.poisoned && poisonLiquidImg ? poisonLiquidImg : assets.lifeImg
    if (activeLifeImg && currentClipH > 0) {
      ctx.drawImage(
        activeLifeImg,
        0,
        lifeClip.srcY,
        lifeBounds.width,
        currentClipH,
        lifeBounds.x,
        lifeClip.dstY,
        lifeBounds.width,
        currentClipH,
      )
    } else if (currentClipH > 0) {
      reportMissingArt(
        'ui-globe',
        state.poisoned ? 'poison' : 'life',
        'Authentic life globe asset missing on draw',
      )
    }

    // 2a. STATE_MANAPOT (106) 25%-alpha incremental blue mana preview band (`D2Client.dll 0x6fad7ad0..0x6fad7b60`)
    if (state.manaPotActive && (state.potionManaPercent ?? 0) > 0 && assets.manaImg) {
      const clampedManaPct = Math.min(100, Math.max(0, state.potionManaPercent!))
      const targetManaClipH = Math.min(
        manaBounds.height,
        Math.trunc((clampedManaPct * manaBounds.height) / 100),
      )
      if (targetManaClipH > currentManaClipH) {
        const bandH = targetManaClipH - currentManaClipH
        const bandTop = manaBounds.height - targetManaClipH
        const prevAlpha = ctx.globalAlpha ?? 1
        ctx.save()
        ctx.globalAlpha = 0.25
        ctx.drawImage(
          assets.manaImg,
          0,
          bandTop,
          manaBounds.width,
          bandH,
          manaBounds.x,
          manaBounds.y + bandTop,
          manaBounds.width,
          bandH,
        )
        ctx.globalAlpha = prevAlpha
        ctx.restore()
      }
    }

    // 2b. Draw Mana Liquid (clipped bottom-up)
    if (assets.manaImg && currentManaClipH > 0) {
      ctx.drawImage(
        assets.manaImg,
        0,
        manaClip.srcY,
        manaBounds.width,
        currentManaClipH,
        manaBounds.x,
        manaClip.dstY,
        manaBounds.width,
        currentManaClipH,
      )
    } else if (currentManaClipH > 0) {
      reportMissingArt('ui-globe', 'mana', 'Authentic mana globe asset missing on draw')
    }

    // 3. Draw Demon & Angel Gargoyle Relief Overlays (`overlap.dc6`)
    if (assets.overlapLeftImg) {
      ctx.drawImage(assets.overlapLeftImg, 28, this.is640 ? 387 : 507)
    } else {
      reportMissingArt('ui-globe', 'overlap-left', 'Authentic overlap left asset missing on draw')
    }
    if (assets.overlapRightImg) {
      ctx.drawImage(assets.overlapRightImg, this.is640 ? 530 : 690, this.is640 ? 383 : 503)
    } else {
      reportMissingArt('ui-globe', 'overlap-right', 'Authentic overlap right asset missing on draw')
    }

    // 4. Full localized numerical readouts on mouse hover or pinned state via tbl format strings (`panelhealth`, `panelmana`, D2Client.dll 0x6FAD7590)
    // - Life X = 0x41 (`65` = `lifeBounds.x + 36`), Mana X = `W - 0x50` (`720` @ 800x600 / `560` @ 640x480), Y = `H - 0x5f` (`505` / `385`).
    // - Uses smoothed `SmoothVitalStat(6/8) >> 8` truncation (`0x6FAD767D..0x6FAD76B2`, `0x6FAD7752`);
    //   living player (`!isDead`) with `0 <= life <= 1` displays `1` (`0x6FAD76A5..0x6FAD76AE`).
    const screenW = this.is640 ? 640 : 800
    const tipY = this.is640 ? 385 : 505
    if (this.lifeTextPinned || this.lifeHovered) {
      let dispHp = displayHpFixed >> 8
      const dispMaxHp = Math.max(0, maxHpFixed >> 8)
      if (!state.isDead && dispMaxHp > 0 && dispHp >= 0 && dispHp <= 1) {
        dispHp = 1
      } else if (dispHp < 0) {
        dispHp = 0
      }
      const tmpl = resolveTblKey('panelhealth', this.lang) ?? (this.lang === 'ENG' ? 'Life: %d / %d' : '生命： %d / %d')
      const text = tmpl
        .replace(/%[du]/, String(dispHp))
        .replace(/%[du]/, String(dispMaxHp))
      this.drawGlobeTooltip(ctx, font, text, lifeBounds.x + 36, tipY)
    }
    if (this.manaTextPinned || this.manaHovered) {
      const dispMana = Math.max(0, displayManaFixed >> 8)
      const dispMaxMana = Math.max(0, maxManaFixed >> 8)
      const tmpl = resolveTblKey('panelmana', this.lang) ?? (this.lang === 'ENG' ? 'Mana: %d / %d' : '法力： %d / %d')
      const text = tmpl
        .replace(/%[du]/, String(dispMana))
        .replace(/%[du]/, String(dispMaxMana))
      this.drawGlobeTooltip(ctx, font, text, screenW - 0x50, tipY)
    }
  }

  private drawGlobeTooltip(
    ctx: CanvasRenderingContext2D,
    font: D2FontRenderer,
    text: string,
    cx: number,
    y: number,
  ): void {
    const maxW = this.is640 ? 640 : 800
    const w = font.measureText(text, 'font16')
    const clampedCx = Math.max(Math.ceil(w / 2) + 6, Math.min(maxW - Math.ceil(w / 2) - 6, Math.round(cx)))
    font.drawText(ctx, text, clampedCx, y, {
      font: 'font16',
      color: 'white',
      align: 'center',
      shadow: true,
    })
  }

  /**
   * Empty-globe backdrop. 1.13c shows the game world darkened through the
   * unfilled part of the health/mana globes (the HUD canvas is a transparent
   * overlay above the world), so this must stay TRANSLUCENT — an opaque bowl
   * here renders the classic "black upper half" at low HP/mana.
   */
  private drawSocketBowl(ctx: CanvasRenderingContext2D, b: GlobeBounds): void {
    ctx.save()
    ctx.beginPath()
    ctx.arc(b.x + b.width / 2, b.y + b.height / 2, b.width / 2 - 2, 0, Math.PI * 2)
    ctx.fillStyle = GLOBE_EMPTY_BACKDROP_STYLE
    ctx.fill()
    ctx.restore()
  }
}

/** Translucent dark glass over the world for the unfilled globe area (user-verified vs 1.13c). */
export const GLOBE_EMPTY_BACKDROP_STYLE = 'rgba(8, 6, 5, 0.55)'
