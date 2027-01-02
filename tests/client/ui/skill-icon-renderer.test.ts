import { describe, expect, it, vi } from 'vitest'
import {
  drawResolvedSkillIcon,
  resolveSkillIconAtlasKey,
} from '../../../src/client/ui/skill-icon-renderer.ts'
import {
  D2rUiAssetsService,
  tintSkillIconRgbaPixels,
  type ResolvedD2rHdIcon,
} from '../../../src/client/ui/d2r-ui-service.ts'

function makeMockCtx() {
  const calls: Array<{ args: unknown[]; smooth: boolean; quality: string }> = []
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low' as ImageSmoothingQuality,
    drawImage: vi.fn((...args: unknown[]) => {
      calls.push({
        args,
        smooth: ctx.imageSmoothingEnabled,
        quality: ctx.imageSmoothingQuality,
      })
    }),
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls }
}

describe('skill-icon-renderer', () => {
  it('maps generic Attack (skillId 0) variants and class skill IDs cleanly', () => {
    expect(resolveSkillIconAtlasKey(0)).toBe('skill_0')
    expect(resolveSkillIconAtlasKey(0, 'sword')).toBe('skill_0_sword')
    expect(resolveSkillIconAtlasKey(0, 'fist')).toBe('skill_0_fist')
    expect(resolveSkillIconAtlasKey(47)).toBe('skill_47')
    expect(resolveSkillIconAtlasKey(47, 'sword')).toBe('skill_47')
  })

  it('draws HD icon with high-quality smoothing and restores prior canvas state', () => {
    const fakeSource = { tag: 'atlas-page-0' } as unknown as CanvasImageSource
    const resolved: ResolvedD2rHdIcon = { source: fakeSource, sx: 130, sy: 0, sw: 128, sh: 128 }
    const resolveHdSkillIcon = vi.fn(() => resolved)
    const fakeSvc = {
      isSkillIconsActive: () => true,
      resolveHdSkillIcon,
    } as unknown as D2rUiAssetsService

    const { ctx, calls } = makeMockCtx()
    const fallback = vi.fn()
    const drew = drawResolvedSkillIcon(ctx, 47, 10, 20, 48, 48, {
      pressed: true,
      tint: 'red',
      d2rService: fakeSvc,
      fallbackDraw: fallback,
    })

    expect(drew).toBe(true)
    expect(fallback).not.toHaveBeenCalled()
    expect(resolveHdSkillIcon).toHaveBeenCalledWith('skill_47', true, 'red')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({
      args: [fakeSource, 130, 0, 128, 128, 10, 20, 48, 48],
      smooth: true,
      quality: 'high',
    })
    expect(ctx.imageSmoothingEnabled).toBe(false)
    expect(ctx.imageSmoothingQuality).toBe('low')
  })

  it('falls back transparently when service is inactive, null, or icon not yet loaded', () => {
    const { ctx, calls } = makeMockCtx()
    const fb1 = vi.fn()
    expect(drawResolvedSkillIcon(ctx, 47, 0, 0, 48, 48, { d2rService: null, fallbackDraw: fb1 })).toBe(false)
    expect(fb1).toHaveBeenCalledTimes(1)

    const inactiveSvc = {
      isSkillIconsActive: () => false,
      resolveHdSkillIcon: vi.fn(),
    } as unknown as D2rUiAssetsService
    const fb2 = vi.fn()
    expect(drawResolvedSkillIcon(ctx, 47, 0, 0, 48, 48, { d2rService: inactiveSvc, fallbackDraw: fb2 })).toBe(false)
    expect(fb2).toHaveBeenCalledTimes(1)
    expect(inactiveSvc.resolveHdSkillIcon).not.toHaveBeenCalled()

    const loadingSvc = {
      isSkillIconsActive: () => true,
      resolveHdSkillIcon: vi.fn(() => null),
    } as unknown as D2rUiAssetsService
    const fb3 = vi.fn()
    expect(drawResolvedSkillIcon(ctx, 0, 0, 0, 48, 48, { variant: 'sword', d2rService: loadingSvc, fallbackDraw: fb3 })).toBe(false)
    expect(loadingSvc.resolveHdSkillIcon).toHaveBeenCalledWith('skill_0_sword', false, 'none')
    expect(fb3).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(0)
  })

  it('applies red/gold/dim tint preserving alpha and dark outlines', () => {
    const src = new Uint8ClampedArray([
      200, 200, 200, 255,
      0, 0, 0, 0,
    ])
    const red = tintSkillIconRgbaPixels(src, 'red')
    expect(red[0]).toBe(200)
    expect(red[1]).toBe(60)
    expect(red[2]).toBe(60)
    expect(red[3]).toBe(255)
    expect(red[7]).toBe(0)

    const dim = tintSkillIconRgbaPixels(src, 'dim')
    expect(dim[0]).toBe(90)
    expect(dim[1]).toBe(90)
    expect(dim[2]).toBe(90)
    expect(dim[3]).toBe(255)
  })

  it('performs zero fetches on D2rUiAssetsService when disabled and bumps skillIconRevision on toggle & load', async () => {
    const fetchSpy = vi.fn<typeof fetch>()
    const svc = new D2rUiAssetsService({ fetchImpl: fetchSpy })
    expect(svc.isSkillIconsActive()).toBe(false)
    expect(svc.resolveHdSkillIcon('skill_47')).toBeNull()
    expect(fetchSpy).not.toHaveBeenCalled()

    const rev0 = svc.getSkillIconRevision()
    svc.setConfig({ enabled: true, skillIconsEnabled: true, assetBaseUrl: '/d2r-test' })
    expect(svc.getSkillIconRevision()).toBe(rev0 + 1)

    svc.resetToVanilla()
    expect(svc.isSkillIconsActive()).toBe(false)
    expect(svc.getSkillIconRevision()).toBe(rev0 + 2)
  })
})
