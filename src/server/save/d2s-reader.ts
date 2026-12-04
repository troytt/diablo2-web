/**
 * Diablo II 1.13c v96 `.d2s` Character Save Binary Reader (`src/server/save/d2s-reader.ts`).
 * Re-exports the pure binary codec from `src/netproto/index.ts`.
 */

import { getDefault113cItemDataTables } from '../../netproto/index.ts'

export const getServerItemDataTables = getDefault113cItemDataTables

export {
  D2S_HEADER_SIZE_113C,
  extractCharSummaryFromD2s,
  isD2sNewCharacterHeader113c,
  readD2s,
  readD2sNewCharacterHeader113c,
  readD2sSave,
  readD2sSave113c,
  readItemListSection,
  type D2sCharacterData,
  type D2sCharacterSave,
  type D2sDecodedCharacterSave,
  type D2sDecodedMercData,
  type D2sItemInput,
  type D2sMercData,
  type D2sMercenaryHeader,
  type D2sNewCharacterHeader113c,
  type D2sSavedItem,
} from '../../netproto/index.ts'
