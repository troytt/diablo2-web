const WARN_BELOW = 0.4
const FULL_AT = 0.12

export const lowLifeIntensity = (hp: number, maxHp: number): number =>
  maxHp <= 0 || hp <= 0 ? 0 : Math.max(0, Math.min(1, (WARN_BELOW - hp / maxHp) / (WARN_BELOW - FULL_AT)))

export const lowLifePulse = (intensity: number, nowMs: number): number => {
  const periodMs = 1300 - 650 * intensity
  return 0.6 + 0.4 * Math.sin((nowMs / periodMs) * Math.PI * 2)
}

const VIGNETTE_BASE_SIZE = 256

interface CachedVignette {
  readonly key: string
  readonly canvas: HTMLCanvasElement | OffscreenCanvas
}

let cachedVignette: CachedVignette | null = null

function getOrBakeVignette(width: number, height: number, intensity: number): HTMLCanvasElement | OffscreenCanvas | null {
  if (width <= 0 || height <= 0) return null
  const maxDim = Math.max(width, height)
  const scale = VIGNETTE_BASE_SIZE / maxDim
  const bw = Math.max(32, Math.round(width * scale))
  const bh = Math.max(32, Math.round(height * scale))
  const intensityBucket = Math.round(intensity * 20)
  const key = `${bw}x${bh}:${intensityBucket}`
  if (cachedVignette !== null && cachedVignette.key === key) {
    return cachedVignette.canvas
  }
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null
  if (typeof OffscreenCanvas === 'function') {
    canvas = new OffscreenCanvas(bw, bh)
  } else if (typeof document !== 'undefined') {
    const el = document.createElement('canvas')
    el.width = bw
    el.height = bh
    canvas = el
  }
  if (canvas === null) return null
  const gctx = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (gctx === null) return null
  const qIntensity = intensityBucket / 20
  const cx = bw / 2
  const cy = bh / 2
  const glow = gctx.createRadialGradient(cx, cy, Math.min(bw, bh) * (0.42 - 0.1 * qIntensity), cx, cy, Math.hypot(cx, cy))
  glow.addColorStop(0, 'rgba(110, 0, 0, 0)')
  glow.addColorStop(0.7, 'rgba(130, 6, 6, 0.55)')
  glow.addColorStop(1, 'rgba(160, 10, 10, 1)')
  gctx.clearRect(0, 0, bw, bh)
  gctx.fillStyle = glow
  gctx.fillRect(0, 0, bw, bh)
  cachedVignette = { key, canvas }
  return canvas
}

export function drawLowLifeWarning(ctx: CanvasRenderingContext2D, width: number, height: number, intensity: number, nowMs: number): void {
  if (intensity <= 0) return
  const alpha = (0.22 + 0.4 * intensity) * lowLifePulse(intensity, nowMs)
  if (typeof ctx.drawImage === 'function') {
    const baked = getOrBakeVignette(width, height, intensity)
    if (baked !== null) {
      ctx.save()
      ctx.globalAlpha = (typeof ctx.globalAlpha === 'number' ? ctx.globalAlpha : 1) * alpha
      ctx.imageSmoothingEnabled = true
      ctx.drawImage(baked, 0, 0, width, height)
      ctx.restore()
      return
    }
  }
  const cx = width / 2
  const cy = height / 2
  const glow = ctx.createRadialGradient(cx, cy, Math.min(width, height) * (0.42 - 0.1 * intensity), cx, cy, Math.hypot(cx, cy))
  glow.addColorStop(0, 'rgba(110, 0, 0, 0)')
  glow.addColorStop(0.7, `rgba(130, 6, 6, ${(alpha * 0.55).toFixed(3)})`)
  glow.addColorStop(1, `rgba(160, 10, 10, ${alpha.toFixed(3)})`)
  ctx.save()
  ctx.fillStyle = glow
  ctx.fillRect(0, 0, width, height)
  ctx.restore()
}
