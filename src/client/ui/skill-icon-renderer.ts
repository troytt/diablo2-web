/**
 * Unified D2R HD Skill Icon Renderer (`src/client/ui/skill-icon-renderer.ts`).
 *
 * Routes skill tree, hotkey slots/popups/speedbar, granted skills, and touch skill slots
 * through `D2rUiAssetsService` when HD skill icons are enabled and loaded, falling back
 * transparently to the caller's 1.13c drawing routine otherwise.
 */

import type { D2rSkillIconTint } from '../../common/ui/d2r-ui-assets.ts'
import { getGlobalD2rUiAssetsService, type D2rUiAssetsService } from './d2r-ui-service.ts'

export type SkillIconVariant = 'default' | 'sword' | 'fist'

export interface DrawResolvedSkillIconOptions {
  readonly pressed?: boolean | undefined
  readonly variant?: SkillIconVariant | undefined
  readonly tint?: D2rSkillIconTint | undefined
  readonly d2rService?: D2rUiAssetsService | null | undefined
  readonly fallbackDraw?: (() => void) | undefined
}

export function resolveSkillIconAtlasKey(skillId: number, variant: SkillIconVariant = 'default'): string {
  if (skillId === 0) {
    if (variant === 'sword') return 'skill_0_sword'
    if (variant === 'fist') return 'skill_0_fist'
  }
  return `skill_${String(skillId)}`
}

/**
 * Draws a D2R HD skill icon if enabled and ready; otherwise invokes `options.fallbackDraw`.
 * Returns `true` when the HD icon was rendered, `false` when the fallback path ran.
 */
export function drawResolvedSkillIcon(
  ctx: CanvasRenderingContext2D,
  skillId: number,
  dx: number,
  dy: number,
  w: number,
  h: number,
  options: DrawResolvedSkillIconOptions = {},
): boolean {
  const svc = options.d2rService === undefined ? getGlobalD2rUiAssetsService() : options.d2rService
  if (svc !== null && svc.isSkillIconsActive() && Number.isFinite(skillId) && skillId >= 0 && w > 0 && h > 0) {
    const key = resolveSkillIconAtlasKey(skillId, options.variant ?? 'default')
    const hd = svc.resolveHdSkillIcon(key, options.pressed === true, options.tint ?? 'none')
    if (hd !== null && hd.sw > 0 && hd.sh > 0) {
      const prevSmooth = ctx.imageSmoothingEnabled
      const prevQuality = ctx.imageSmoothingQuality
      try {
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(hd.source, hd.sx, hd.sy, hd.sw, hd.sh, dx, dy, w, h)
      } finally {
        ctx.imageSmoothingEnabled = prevSmooth
        if (prevQuality !== undefined) {
          ctx.imageSmoothingQuality = prevQuality
        }
      }
      return true
    }
  }

  options.fallbackDraw?.()
  return false
}
