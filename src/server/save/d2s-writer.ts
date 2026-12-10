/**
 * Diablo II 1.13c v96 `.d2s` Character Save Binary Writer (`src/server/save/d2s-writer.ts`).
 * Re-exports the pure binary codec from `src/netproto/index.ts`.
 */

export {
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  writeD2s,
  writeD2sSave,
  writeD2sSave113c,
  writeItemListSection,
} from '../../netproto/index.ts'
