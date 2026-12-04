/**
 * Canonical `D2Game.dll:0x6FD27238` (`gItemSpellTable`) spell-icon dispatcher for
 * `ITEMS_UseSpellIconOrScrollItem_6FCCD0F0_113c` (`0x6FCCD0F0`).
 *
 * Self-registers at module load via `registerDefaultSpellIconHandler113c` so every
 * C2S dispatch / fresh-bridge / standalone kernel bundle has all 12 item spell-icon
 * handlers (`0x6FCCCFD0..0x6FCCF450`) bound without depending on `k4-quest-replay-113c.ts`.
 */

import { DATATBLS_GetItemsTxtRecordMemPort113c } from '../common/k0-d2common-memports.ts'
import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { MONAI_TransferItemCellStatFromItemToUnit_6FCCCA20_113c } from './k2-w2b5-113c.ts'
import { ITEMS_SendUseScrollOrTomePacket3F_6FCCCFD0_113c } from './k2-w4b7-113c.ts'
import {
  ITEMS_UseTimedStateBuffPotion_6FCCE4D0_113c,
  registerDefaultSpellIconHandler113c,
} from './k2-w5b3-113c.ts'
import {
  ITEMS_UseFlatOrBuffPotion_6FCCEA40_113c,
  ITEMS_UseHealingOrManaPotion_6FCCEDC0_113c,
  ITEMS_UsePercentagePotion_6FCCE6D0_113c,
} from './k2-w5b6-113c.ts'
import { ITEMS_UseAntidoteOrThawingCurePotion_6FCCF370_113c } from './k2-w6b2-113c.ts'
import {
  ITEMS_SpellCastFireballAtCoords_6FCCDEE0_113c,
  ITEMS_SpellCastFireballAtTargetOrPath_6FCCDF20_113c,
  ITEMS_SpellIdentifyInventoryItem_6FCCDAC0_113c,
} from './k2-w6b5-113c.ts'
import { ITEMS_UseScrollOrTomeOfIdentify_6FCCD9C0_113c } from './k2-w7b3-113c.ts'
import { SKILLS_SrvDo_BookOrScrollOfTownPortal_6FCCF450_113c } from './k2-w8b2-113c.ts'

export function dispatchSpellIconHandler113c(
  m: Memory113c,
  pHandlerFn: number,
  pGame: number,
  pOwnerUnit: number,
  pItem: number,
  pTargetUnit: number,
  nX: number,
  nY: number,
  nSpellParam: number,
): number {
  const sm = m as SparseMemory113c
  switch (pHandlerFn >>> 0) {
    case 0x6fcccfd0:
      return ITEMS_SendUseScrollOrTomePacket3F_6FCCCFD0_113c(sm, nSpellParam, pOwnerUnit, pItem)
    case 0x6fccdac0:
      return ITEMS_SpellIdentifyInventoryItem_6FCCDAC0_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
    case 0x6fccf450:
      return SKILLS_SrvDo_BookOrScrollOfTownPortal_6FCCF450_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
    case 0x6fccedc0:
      return ITEMS_UseHealingOrManaPotion_6FCCEDC0_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        nX,
        nY,
        pTargetUnit,
        nSpellParam,
      )
    case 0x6fccea40:
      return ITEMS_UseFlatOrBuffPotion_6FCCEA40_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        nX,
        nY,
        pTargetUnit,
        nSpellParam,
      )
    case 0x6fcce6d0:
      return ITEMS_UsePercentagePotion_6FCCE6D0_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        nX,
        nY,
        pTargetUnit,
        nSpellParam,
      )
    case 0x6fccf370:
      return ITEMS_UseAntidoteOrThawingCurePotion_6FCCF370_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
    case 0x6fccd9c0:
      return ITEMS_UseScrollOrTomeOfIdentify_6FCCD9C0_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
    case 0x6fccca20:
      return MONAI_TransferItemCellStatFromItemToUnit_6FCCCA20_113c(m, pOwnerUnit, pItem)
    case 0x6fcce4d0:
      return ITEMS_UseTimedStateBuffPotion_6FCCE4D0_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
    case 0x6fccdf20: {
      const nItemId = pItem !== 0 ? (m.u32((pItem + 0x04) >>> 0) | 0) : -1
      const hasTxt = (DATATBLS_GetItemsTxtRecordMemPort113c(m, nItemId) >>> 0) !== 0
      ITEMS_SpellCastFireballAtTargetOrPath_6FCCDF20_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
      return hasTxt ? 1 : 0
    }
    case 0x6fccdee0: {
      const nItemId = pItem !== 0 ? (m.u32((pItem + 0x04) >>> 0) | 0) : -1
      const hasTxt = (DATATBLS_GetItemsTxtRecordMemPort113c(m, nItemId) >>> 0) !== 0
      ITEMS_SpellCastFireballAtCoords_6FCCDEE0_113c(
        sm,
        pGame,
        pOwnerUnit,
        pItem,
        pTargetUnit,
        nX,
        nY,
        nSpellParam,
      )
      return hasTxt ? 1 : 0
    }
    default:
      return 0
  }
}

export function ensureSpellIconDispatchRegistered113c(): void {
  registerDefaultSpellIconHandler113c(dispatchSpellIconHandler113c)
}

ensureSpellIconDispatchRegistered113c()
