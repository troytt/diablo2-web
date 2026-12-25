import { describe, expect, it, vi } from 'vitest'
import {
  SKILL_PANEL_ORIGIN,
  SkillTreePanel,
  resolveSkillPanelLayout,
} from '../../../src/client/ui/skill-tree-panel.ts'
import type {
  D2rUiAssetsService,
  ResolvedD2rSkillPanel,
} from '../../../src/client/ui/d2r-ui-service.ts'
import type { D2FontRenderer } from '../../../src/client/ui/font.ts'
import { validateD2rHdSkillPanelsManifest } from '../../../src/common/ui/d2r-ui-assets.ts'

function makeFakeHdPanel(): ResolvedD2rSkillPanel {
  const manifest = validateD2rHdSkillPanelsManifest({
    schema: 1,
    shared: {
      panelBg: { file: 'shared/panel_bg.webp', width: 755, height: 980 },
      treeBg: { file: 'shared/panel_skilltreebg.webp', width: 665, height: 844 },
      closeBtn: { file: 'shared/closebtn.webp', width: 332, height: 84, frames: 4 },
    },
    layout: {
      canvasW: 1162,
      canvasH: 1507,
      treeBgRect: { x: 68, y: 145, w: 1023, h: 1298 },
      tabBgRect: { x: 132, y: 160, w: 895, h: 1169 },
      tabRects: [
        { x: 130, y: 160, w: 294, h: 99 },
        { x: 428, y: 160, w: 294, h: 99 },
        { x: 724, y: 160, w: 294, h: 99 },
      ],
      tabTextRects: [
        { x: 153, y: 172, w: 260, h: 76 },
        { x: 449, y: 172, w: 260, h: 76 },
        { x: 748, y: 172, w: 260, h: 76 },
      ],
      skillCols: [253, 515, 775],
      skillRows: [296, 478, 654, 834, 1014, 1190],
      iconSize: 130,
      titleRect: { x: 91, y: 64, w: 972, h: 71 },
      counterRect: { x: 91, y: 1388, w: 972, h: 60 },
      socketRect: { x: 148, y: 82, w: 52, h: 52 },
      cancelRect: { x: 1075, y: 9, w: 83, h: 84 },
    },
    classes: {
      sor: { tabs: ['sor/tab-0.webp', 'sor/tab-1.webp', 'sor/tab-2.webp'] },
    },
  })
  return {
    classCode: 'sor',
    layout: manifest.layout,
    panelBg: { id: 'panelBg' } as unknown as CanvasImageSource,
    treeBg: { id: 'treeBg' } as unknown as CanvasImageSource,
    closeBtn: { id: 'closeBtn' } as unknown as CanvasImageSource,
    closeBtnWidth: 332,
    closeBtnHeight: 84,
    closeBtnFrames: 4,
    tabs: [
      { id: 'tab-0' } as unknown as CanvasImageSource,
      { id: 'tab-1' } as unknown as CanvasImageSource,
      { id: 'tab-2' } as unknown as CanvasImageSource,
    ],
  }
}

function makeFakeFont(): D2FontRenderer {
  return {
    drawText: vi.fn(),
    measureText: vi.fn((text: string) => text.length * 6),
  } as unknown as D2FontRenderer
}

function makeFakeCtx() {
  const drawCalls: unknown[][] = []
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    drawImage: vi.fn((...args: unknown[]) => {
      drawCalls.push(args)
    }),
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawCalls }
}

describe('SkillTreePanel D2R horizontal layout', () => {
  it('returns exact vanilla 1.13c layout when hdPanel is null', () => {
    const l = resolveSkillPanelLayout(null, 'sor', 2)
    expect(l.mode).toBe('113c')
    expect(l.panelRect).toEqual({
      x: SKILL_PANEL_ORIGIN.x,
      y: SKILL_PANEL_ORIGIN.y,
      w: SKILL_PANEL_ORIGIN.width,
      h: SKILL_PANEL_ORIGIN.height,
    })
    expect(l.iconSize).toBe(48)
    expect(l.getNodeRect(1, 2)).toEqual({ x: 484, y: 74, w: 48, h: 48 })
    expect(l.closeRect).toEqual({ x: 571, y: 445, w: 32, h: 32 })
  })

  it('scales D2R 1162x1507 canvas to fit 400x490 above the mana orb inside 400x553 right dock', () => {
    const hd = makeFakeHdPanel()
    const l = resolveSkillPanelLayout(hd, 'sor', 2)
    expect(l.mode).toBe('d2r')
    expect(l.panelRect.y).toBe(2)
    expect(l.panelRect.y + l.panelRect.h).toBeLessThanOrEqual(492)
    expect(l.panelRect.x).toBeGreaterThanOrEqual(400)
    expect(l.panelRect.x + l.panelRect.w).toBeLessThanOrEqual(800)
    expect(l.iconSize).toBeCloseTo((130 * 490) / 1507, 3)
    expect(l.tabHitRects[0].y).toBeCloseTo(l.tabHitRects[1].y, 3)
    expect(l.tabHitRects[0].x).toBeLessThan(l.tabHitRects[1].x)
    expect(l.tabHitRects[1].x).toBeLessThan(l.tabHitRects[2].x)
    expect(l.closeRect).not.toBeNull()
    expect(l.closeRect!.x + l.closeRect!.w).toBeLessThanOrEqual(800)
    expect(l.closeRect!.y).toBeGreaterThanOrEqual(2)
  })

  it('routes horizontal tab clicks, skill allocation, hover, and close button via the D2R layout', () => {
    const hd = makeFakeHdPanel()
    const hdSvc = {
      isSkillPanelActive: () => true,
      isSkillIconsActive: () => true,
      resolveHdSkillPanel: () => hd,
      resolveHdSkillIcon: () => ({
        source: { id: 'skills-atlas' } as unknown as CanvasImageSource,
        sx: 0,
        sy: 0,
        sw: 128,
        sh: 128,
      }),
    } as unknown as D2rUiAssetsService

    const panel = new SkillTreePanel('sor')
    panel.d2rUiService = hdSvc
    panel.visible = true
    panel.characterLevel = 30
    panel.unspentSkillPoints = 5
    panel.activeTab = 2

    const layout = panel.getActiveLayout()
    expect(layout.mode).toBe('d2r')

    // Click middle tab (Tab1 -> Lightning, canonical tab 1)
    const midTab = layout.tabHitRects[1]
    expect(panel.handleClick(midTab.x + midTab.w / 2, midTab.y + midTab.h / 2)).toBe(true)
    expect(panel.activeTab).toBe(1)

    // Click right tab (Tab2 -> Fire, canonical tab 0)
    const rightTab = layout.tabHitRects[2]
    expect(panel.handleClick(rightTab.x + rightTab.w / 2, rightTab.y + rightTab.h / 2)).toBe(true)
    expect(panel.activeTab).toBe(0)

    // Fire Bolt (id=36, row=1, col=2) on Fire tab
    const fbRect = layout.getNodeRect(1, 2)
    panel.handleMouseMove(fbRect.x + fbRect.w / 2, fbRect.y + fbRect.h / 2)
    expect(panel.hoveredSkill?.skillId).toBe(36)

    const onAlloc = vi.fn()
    expect(panel.handleClick(fbRect.x + fbRect.w / 2, fbRect.y + fbRect.h / 2, onAlloc)).toBe(true)
    expect(onAlloc).toHaveBeenCalledWith(36)

    // Draw D2R panel and confirm vanilla borderRightImg is NOT drawn
    const borderRightImg = { id: 'vanillaBorder' } as unknown as HTMLImageElement
    const { ctx, drawCalls } = makeFakeCtx()
    panel.draw(
      ctx,
      { borderRightImg, skillPointsImg: null, buySellBtnImg: null, skillTabsImg: null },
      makeFakeFont(),
    )
    expect(drawCalls.some((c) => c[0] === borderRightImg)).toBe(false)
    expect(drawCalls.some((c) => c[0] === hd.panelBg)).toBe(true)
    expect(drawCalls.some((c) => c[0] === hd.treeBg)).toBe(true)
    expect(drawCalls.some((c) => c[0] === hd.tabs[0])).toBe(true)
    expect(drawCalls.some((c) => c[0] === hd.closeBtn)).toBe(true)

    // Close button press + release closes panel
    const cb = panel.getCloseButtonBounds()!
    expect(panel.handleClick(cb.x + cb.w / 2, cb.y + cb.h / 2)).toBe(true)
    expect(panel.visible).toBe(true)
    expect(panel.handleMouseUp(cb.x + cb.w / 2, cb.y + cb.h / 2)).toBe(true)
    expect(panel.visible).toBe(false)
  })

  it('reverts cleanly to vanilla 1.13c frame with HD icons when skillPanelEnabled is false', () => {
    const hdIconSource = { id: 'skills-atlas' } as unknown as CanvasImageSource
    const svc = {
      isSkillPanelActive: () => false,
      isSkillIconsActive: () => true,
      resolveHdSkillPanel: vi.fn(() => null),
      resolveHdSkillIcon: () => ({ source: hdIconSource, sx: 0, sy: 0, sw: 128, sh: 128 }),
    } as unknown as D2rUiAssetsService

    const panel = new SkillTreePanel('sor')
    panel.d2rUiService = svc
    panel.visible = true
    expect(panel.getActiveLayout().mode).toBe('113c')

    const borderRightImg = { id: 'vanillaBorder' } as unknown as HTMLImageElement
    const { ctx, drawCalls } = makeFakeCtx()
    panel.draw(
      ctx,
      { borderRightImg, skillPointsImg: null, buySellBtnImg: null, skillTabsImg: null },
      makeFakeFont(),
    )
    expect(drawCalls.some((c) => c[0] === borderRightImg)).toBe(true)
    expect(drawCalls.some((c) => c[0] === hdIconSource)).toBe(true)
    expect(svc.resolveHdSkillPanel).not.toHaveBeenCalled()
  })

  it('validates manifest fail-fast on invalid tab counts or traversal paths', () => {
    expect(() => validateD2rHdSkillPanelsManifest({ schema: 2 })).toThrow(/schema/i)
    expect(() =>
      validateD2rHdSkillPanelsManifest({
        schema: 1,
        shared: {
          panelBg: { file: '../evil.webp', width: 100, height: 100 },
          treeBg: { file: 'a.webp', width: 100, height: 100 },
          closeBtn: { file: 'b.webp', width: 100, height: 25, frames: 4 },
        },
        layout: {},
        classes: {},
      }),
    ).toThrow(/panelBg/i)
  })
})
