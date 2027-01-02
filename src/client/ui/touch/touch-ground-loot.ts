/**
 * Phase 5 spring-repulsion ground item label layout and sequential foot loot pickup queue.
 */

import {
  DEFAULT_INTERACT_MAX_SCREEN_RANGE,
  type FootLootCandidate,
  type GroundLootCandidateInput,
  type TouchGroundLabelBox,
} from './touch-types.ts'

// ============================================================================
// Phase 5 (#1385): Spring-Repulsion Ground Label Magnet & Sequential Loot Queue
// ============================================================================

export const TOUCH_GROUND_LABEL_MIN_HEIGHT = 28

const TOUCH_GROUND_LABEL_PAD_X = 12

const TOUCH_GROUND_LABEL_GAP_Y = 4

export function resolveLootPriorityTier(item: {
  readonly code?: string | undefined
  readonly quality?: string | undefined
}): number {
  const q = (item.quality ?? '').toLowerCase()
  const code = (item.code ?? '').trim().toLowerCase()
  if (q === 'unique' || q === 'set' || /^r(2[0-9]|3[0-3])$/.test(code)) return 6
  if (q === 'rare' || q === 'crafted') return 5
  if (q === 'magic' || /^r(0[1-9]|1[0-9])$/.test(code)) return 4
  if (q === 'superior' || q === 'socketed') return 3
  if (/^(hp[1-5]|hpo|hpf|mp[1-5]|mpo|mpf|rvs|rvl|vps|yps|wms|tsc|isc)$/.test(code)) {
    return 2
  }
  return 1
}

/**
 * Compute non-overlapping mobile touch ground label boxes (`height >= 28px`, horizontal padding `12px`)
 * using iterative vertical spring-repulsion so dense loot piles never stack on top of each other.
 * Preserves each item's true world `(anchorX, anchorY)` for drawing a leader line back to the drop spot.
 */
export function layoutTouchGroundLabels(
  items: readonly GroundLootCandidateInput[],
  logicalWidth: number = 800,
  logicalHeight: number = 600,
): TouchGroundLabelBox[] {
  if (items.length === 0) return []
  const working = items.map((item) => {
    const textW = Math.max(40, item.textWidthPx ?? item.label.length * 9)
    const boxWidth = textW + TOUCH_GROUND_LABEL_PAD_X * 2
    const boxHeight = TOUCH_GROUND_LABEL_MIN_HEIGHT
    const rawX = Math.round(item.screenX - boxWidth / 2)
    const boxX = Math.max(8, Math.min(logicalWidth - boxWidth - 8, rawX))
    const rawY = Math.round(item.screenY - boxHeight - 8)
    const boxY = Math.max(8, Math.min(logicalHeight - boxHeight - 60, rawY))
    return {
      id: item.id,
      label: item.label,
      quality: item.quality ?? 'normal',
      anchorX: item.screenX,
      anchorY: item.screenY,
      boxX,
      boxY,
      boxWidth,
      boxHeight,
    }
  })

  // Sort bottom-to-top by anchorY so lower items keep their ground position and push upper labels upward
  working.sort((a, b) => b.anchorY - a.anchorY || a.id - b.id)

  for (let pass = 0; pass < 6; pass++) {
    let anyMoved = false
    for (let i = 0; i < working.length; i++) {
      const a = working[i]!
      for (let j = i + 1; j < working.length; j++) {
        const b = working[j]!
        const overlapX =
          a.boxX < b.boxX + b.boxWidth + 4 && a.boxX + a.boxWidth + 4 > b.boxX
        const overlapY =
          a.boxY < b.boxY + b.boxHeight + TOUCH_GROUND_LABEL_GAP_Y &&
          a.boxY + a.boxHeight + TOUCH_GROUND_LABEL_GAP_Y > b.boxY
        if (overlapX && overlapY) {
          const targetBY = a.boxY - b.boxHeight - TOUCH_GROUND_LABEL_GAP_Y
          if (b.boxY !== targetBY) {
            b.boxY = Math.max(6, targetBY)
            anyMoved = true
          }
        }
      }
    }
    if (!anyMoved) break
  }

  return working.map((w) => ({
    ...w,
    displaced:
      Math.hypot(
        w.boxX + w.boxWidth / 2 - w.anchorX,
        w.boxY + w.boxHeight - w.anchorY,
      ) > 16,
  }))
}

export function hitTestTouchGroundLabels(
  x: number,
  y: number,
  boxes: readonly TouchGroundLabelBox[],
): TouchGroundLabelBox | null {
  for (let i = boxes.length - 1; i >= 0; i--) {
    const b = boxes[i]!
    if (
      x >= b.boxX &&
      x <= b.boxX + b.boxWidth &&
      y >= b.boxY &&
      y <= b.boxY + b.boxHeight
    ) {
      return b
    }
  }
  return null
}

/**
 * Build a priority-sorted queue of ground loot within `maxPickupRadiusPx` of the player's feet
 * (`Unique / Set / High Rune` > `Rare` > `Magic` > `Potion` > `Gold/Normal`, then by closer distance).
 */
export function buildFootLootQueue(
  playerScreenX: number,
  playerScreenY: number,
  groundItems: readonly GroundLootCandidateInput[],
  maxPickupRadiusPx: number = DEFAULT_INTERACT_MAX_SCREEN_RANGE,
): FootLootCandidate[] {
  const candidates: FootLootCandidate[] = []
  for (const item of groundItems) {
    const dist = Math.hypot(item.screenX - playerScreenX, item.screenY - playerScreenY)
    if (!Number.isFinite(dist) || dist > maxPickupRadiusPx) continue
    const priorityTier = resolveLootPriorityTier(item)
    const distScore = 1 - dist / Math.max(1, maxPickupRadiusPx)
    const score = priorityTier * 10 + distScore
    candidates.push({
      ...item,
      priorityTier,
      distancePx: dist,
      score,
    })
  }
  candidates.sort((a, b) => b.score - a.score || a.distancePx - b.distancePx || a.id - b.id)
  return candidates
}

/**
 * Filter walk-over auto-pickup candidates (Gold `gld` and beltable potions when belt has space)
 * within `autoPickupRadiusPx` (default `56px` ≈ 2 subtiles).
 */
export function collectAutoPickupCandidates(
  playerScreenX: number,
  playerScreenY: number,
  groundItems: readonly GroundLootCandidateInput[],
  options: {
    readonly enabled: boolean
    readonly beltHasSpace: boolean
    readonly autoPickupRadiusPx?: number | undefined
  },
): GroundLootCandidateInput[] {
  if (!options.enabled) return []
  const radius = options.autoPickupRadiusPx ?? 56
  const picked: GroundLootCandidateInput[] = []
  for (const item of groundItems) {
    const dist = Math.hypot(item.screenX - playerScreenX, item.screenY - playerScreenY)
    if (!Number.isFinite(dist) || dist > radius) continue
    const code = (item.code ?? '').trim().toLowerCase()
    if (code === 'gld') {
      picked.push(item)
    } else if (
      options.beltHasSpace &&
      /^(hp[1-5]|hpo|hpf|mp[1-5]|mpo|mpf|rvs|rvl)$/.test(code)
    ) {
      picked.push(item)
    }
  }
  return picked
}
