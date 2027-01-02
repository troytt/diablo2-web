/**
 * Pure NPC panel anchor and gamble-vendor constants shared between `ui-model/` and `ui/`.
 */

export const NPC_MENU_HEAD_OFFSET_Y = 150
export const NPC_MENU_MIN_ANCHOR_Y = 20

export function computeNpcMenuAnchorY(npcScreenY: number): number {
  return Math.max(NPC_MENU_MIN_ANCHOR_Y, Math.round(npcScreenY) - NPC_MENU_HEAD_OFFSET_Y)
}

export function computeNpcMenuAnchor(npcScreenX: number, npcScreenY: number): { x: number; y: number } {
  return {
    x: Math.round(npcScreenX),
    y: computeNpcMenuAnchorY(npcScreenY),
  }
}

export const GAMBLE_NPC_CLASS_IDS: ReadonlySet<number> = new Set([147, 199, 254, 405, 512, 514])
