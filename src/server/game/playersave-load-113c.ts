/**
 * Diablo II v1.13c `D2Game.dll` `.d2s` player save-load section loaders (image base `0x6FC20000`).
 *
 * Binary evidence (`objdump -d -M intel` on 1.13c `samples/d2/D2Game.dll`):
 * - `0x6FD0B440` (`159B`, v96 loader `0x6FD0DB50` step 4 at `0x6FD0DC00`): loads the `52`-byte
 *   (`0x34`) `0x7701` NPC intro flags section into `pPlayerData->pNpcIntro[0..2]` (`+0x60..+0x68`).
 * - `0x6FD0CB50` (`114B`): `'JM'` item-list section wrapper calling `0x6FC74810` (`bIsMercOrDirect = 0`).
 * - `0x6FD0CF30` (`800B`, step 8 at `0x6FD0DCA6`) + `0x6FCACF80` + `0x6FC57B10`: loads corpse `'JM'`
 *   section, creates corpse `UNIT_PLAYER`, loads its items, registers it on `pPlayer->pInventory`,
 *   broadcasts `S2C 0x8E`, and places it near town spawn on join (`0x6FC6B624..0x6FC6B739`).
 * - `0x6FD0D960` (`496B`, step 9 at `0x6FD0DCC0`) + `0x6FCE1250` + `0x6FCB6680` + `0x6FCDFFA0`:
 *   loads mercenary from `.d2s` header `+0xAF..+0xBE`, restores exact saved `{ seed, absName, typeId }`,
 *   levels up to saved EXP (`0x6FC68BA0`), handles dead flag `0x10000` (`0x6FCB8120`), and warps
 *   alive merc to town spawn (`0x6FC6B73E`).
 * - `0x6FD0CBD0` (`192B`, step 10 at `0x6FD0DCDA`): loads Expansion `'jf'` (`0x666A`) mercenary
 *   items, updates equipment stats (`0x6FCF51A0`), and refills HP when alive (`0x6FCFFA90`).
 * - `0x6FD0D880` (`224B`, step 12 at `0x6FD0DD06`) + `0x6FD0D710` + `0x6FC69B40`: loads Expansion
 *   `'kf'` (`0x666B`) Iron Golem item (+ socketed children), stores `dwItemGuid` in `pClient + 0x484`,
 *   and summons the Iron Golem (`0x5A` -> `0x6FC71540`) on town entry (`0x6FC6B743..0x6FC6B7DE`).
 *
 * Routines in this file are outside `tools/oracle/callgraph/manifest-113c.json`, so they record
 * no VA-trace hit calls (`kb/save/d2game-save-load-corpse-merc-golem-113c.md`). Manifested callees
 * invoked by these routines record their own VA-trace hits directly.
 */

import { COLLISION_FindFreePositionWithStep113c } from '../common/collision.ts'
import { UNITS_GetPlayerData113c, UNITS_SetPlayerName113c } from '../common/composit.ts'
import { PATH_WarpUnitToRoomAndCoord113c } from '../common/drlg/maze.ts'
import { DUNGEON_FindFreeSpawnPositionInLevel113c } from '../common/dungeon.ts'
import { DATATBLS_CheckMonStats2FlagInline113c } from '../common/inline-helpers.ts'
import {
  INVENTORY_AllocCorpse113c,
  INVENTORY_AllocInventory113c,
  INVENTORY_GetCorpseUnitId113c,
  INVENTORY_GetFirstCorpse113c,
  INVENTORY_GetLeftItemGuid113c,
  INVENTORY_GetNextCorpse113c,
  INVENTORY_SetLeftItemGuid113c,
  ITEMS_DecodeItemCompactBitstream113c,
  UNITS_SetStaticPathPosX113c,
  UNITS_SetStaticPathPosY113c,
} from '../common/inventory.ts'
import { ITEMS_FindMatchingRunesTxtRecord113c, ITEMS_GetCommandFlags113c } from '../common/items.ts'
import {
  PATH_RemoveUnitCollisionFootprint113c,
  PATH_SetCollisionMask113c,
  PATH_SetUnitCollisionPattern113c,
} from '../common/path.ts'
import { HIRELING_GetActIndex113c, HIRELING_GetExpForLevel113c } from '../common/quest-record.ts'
import {
  SKILLS_EvaluateSkillLevel113c,
  SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c,
} from '../common/skills.ts'
import {
  DUNGEON_GetActLevelId113c,
  STATES_ToggleGfxStateFlag113c,
  STATLIST_GetMaxLifeFromUnit113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../common/statlist.ts'
import {
  UNIT_Alloc113c,
  UNITS_GetRoom113c,
  UNITS_GetUnitSizeX113c,
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../common/unit.ts'
import { UNITS_SetTargetUnitForDynamicUnit113c } from '../common/waypoint.ts'
import type { Memory113c, SparseMemory113c } from '../mem/sparse-memory.ts'
import { DATATBLS_GetMaxLevel113c } from '../tables/datatbls-113c.ts'
import {
  DATATBLS_GetHirelingTxtRecordFromActAndDifficulty113c,
  DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c,
} from '../tables/monster-tbls-113c.ts'
import {
  MONSTER_DeleteAiAndRegenEvents113c,
  SKILLS_ExecuteSkillDoFunc113c,
} from './a1c-post150-f786-f1040-113c.ts'
import { SUNITDMG_FreeAttackerCombatList113c } from './ai-fallen-113c.ts'
import {
  D2GAME_ARENA_FindPlayerSlotByUnit113c,
  D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats113c,
  D2GAME_SUNIT_IterateAllLivingPlayers113c,
} from './boot-init-gap-b-113c.ts'
import { ITEMS_AllocAndLoadFromBitstream_6FC2EAE0_113c } from './k2-laneI-0x6fc3-w1-113c.ts'
import { PLAYER_InitPlayerUnitSubsystems_6FC58620_113c } from './k2-w11b1-113c.ts'
import {
  HIRELING_AssignMercenaryToPlayer_6FC68FC0_113c,
  ITEMS_ClearInvalidRunewordOnItem_6FCF3280_113c,
  ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c,
} from './k2-w12b1-113c.ts'
import { SKILLS_SrvDo_IronGolem_6FC71540_113c } from './k2-w14b1-113c.ts'
import { S2C_Send10BytePacketToPlayerUnit_6FCAC530_113c } from './k2-w2b4-113c.ts'
import { UNITMSG_QueuePacket9EMercStat_6FC9A3A0_113c } from './k2-w3b8-113c.ts'
import { HIRELING_LevelUpHirelingAndSyncSkills_6FC68BA0_113c } from './k2-w5b6-113c.ts'
import { ITEMS_InsertFillerIntoSocketedItem_6FCF4A70_113c } from './k2-w6b6-113c.ts'
import { PETS_OnPetOrMercKilled_6FCB8120_113c } from './k2-w8b2-113c.ts'
import { PETS_WarpOrUnsummonPlayerPets_6FCB7340_113c } from './k2-w9b1-113c.ts'
import {
  SKILLS_SetUsedSkill113c,
  SUNIT_IsDeadOrDying113c,
  UNITS_ChangeAnimMode113c,
} from './monster-events.ts'
import {
  MONSTER_InitMonsterUnit113c,
  SUNIT_InitUnitSeed113c,
  SUNIT_PlaceServerUnitInRoom113c,
} from './regpop-spawn-113c.ts'
import { SUNIT_FreeUnit113c } from './replay-final11-113c.ts'
import { EVENT_FreeNode113c } from './timer-wheel.ts'

/** Wire size of the `.d2s` `0x7701` NPC intro flags section (`0x34` = 52 bytes). */
export const PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C = 0x34
/** Little-endian `u16` magic at offset `+0x00` of the `.d2s` NPC intro section (`0x01, 0x77`). */
export const PLAYERSAVE_PLR_INTRO_MAGIC_113C = 0x7701
/** Failure return code of `D2Game:0x6FD0B440` (`mov eax, 0x11` at `0x6FD0B453`). */
export const PLAYERSAVE_PLR_INTRO_ERR_113C = 0x11

/** `D2Game:0x6FD0CB50` item-list load failure return code (`0x14`). */
export const PLAYERSAVE_ITEMS_ERR_113C = 0x14
/** `D2Game:0x6FD0CF30` corpse section load failure return code (`0x15`). */
export const PLAYERSAVE_CORPSE_ERR_113C = 0x15
/** `D2Game:0x6FD0CBD0` `'jf'` hireling item-list failure return code (`0x16`). */
export const PLAYERSAVE_MERC_ITEMS_ERR_113C = 0x16
/** `D2Game:0x6FD0D880` `'kf'` Iron Golem section failure return code (`0x17`). */
export const PLAYERSAVE_IRON_GOLEM_ERR_113C = 0x17

/** `D2Game.dll` IAT slot pointing to `sgptDataTables` (`0x6FD1829C`). */
const D2GAME_IAT_SGPT_DATATABLES_VA_113C = 0x6fd1829c
/** `D2Game.dll` IAT slot pointing to `gdwBitMasks` (`0x6FD18BE0`). */
const D2GAME_IAT_GDW_BITMASKS_VA_113C = 0x6fd18be0
/** Iron Golem skill ID (`0x5A` = 90). */
const SKILL_IRON_GOLEM_113C = 0x5a

function resolveDataTablesPtr113c(m: Memory113c): number {
  const iatPtr = m.u32(D2GAME_IAT_SGPT_DATATABLES_VA_113C) >>> 0
  if (iatPtr !== 0) {
    const dt = m.u32(iatPtr) >>> 0
    if (dt !== 0) return dt
  }
  return m.u32(0x6fde9e1c) >>> 0
}

function findUnitInGameHash113c(
  m: Memory113c,
  pGame: number,
  hashTableOffset: number,
  dwUnitId: number,
): number {
  const targetGuid = dwUnitId >>> 0
  let pUnit = m.u32((pGame + hashTableOffset + ((targetGuid & 0x7f) << 2)) >>> 0) >>> 0
  let guard = 0
  while (pUnit !== 0 && guard++ < 512) {
    if ((m.u32((pUnit + 0x0c) >>> 0) >>> 0) === targetGuid) {
      return pUnit
    }
    pUnit = m.u32((pUnit + 0xe4) >>> 0) >>> 0
  }
  return 0
}

/**
 * `D2Game:0x6FD0B440` (`PLAYERSAVE_LoadPlrIntroSection`, `159B`; custom LTCG ABI
 * `ebx = ppCurPos`, `eax = pBufEnd`, `[esp+4] = pPlayerUnit`, `ret 0x4`).
 *
 * Validates that at least `0x34` bytes remain (`0x6FD0B444..0x6FD0B449`) and that
 * `u16LE(pSection) === 0x7701` (`0x6FD0B44B..0x6FD0B450`), returning `0x11` otherwise.
 * Copies all six 8-byte bitfield groups verbatim with zero normalisation (`0x6FD0B466..0x6FD0B4D2`)
 * into `pPlayerData->pNpcIntro[d]->{pIntroFlags (+0x00), pWelcomeFlags (+0x04)}->pBuffer (+0x00)`.
 *
 * Returns `0` on success, `0x11` on bad header/size or unallocated player/intro bit buffers.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(
  m: Memory113c,
  pPlayerUnit: number,
  pSection: number,
  nSectionSize: number,
): number {
  const sec = pSection >>> 0
  if (sec === 0 || !(nSectionSize >= PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C)) {
    return PLAYERSAVE_PLR_INTRO_ERR_113C
  }
  if (m.u16(sec) !== PLAYERSAVE_PLR_INTRO_MAGIC_113C) {
    return PLAYERSAVE_PLR_INTRO_ERR_113C
  }

  const pPlayerData = UNITS_GetPlayerData113c(m, pPlayerUnit >>> 0) >>> 0
  if (pPlayerData === 0) {
    return PLAYERSAVE_PLR_INTRO_ERR_113C
  }

  const introDst: [number, number, number] = [0, 0, 0]
  const welcomeDst: [number, number, number] = [0, 0, 0]
  for (let d = 0; d < 3; d++) {
    const pPair = m.u32((pPlayerData + 0x60 + d * 4) >>> 0) >>> 0
    if (pPair === 0) {
      return PLAYERSAVE_PLR_INTRO_ERR_113C
    }
    const pIntroBitBuf = m.u32(pPair) >>> 0
    const pWelcomeBitBuf = m.u32((pPair + 0x04) >>> 0) >>> 0
    if (pIntroBitBuf === 0 || pWelcomeBitBuf === 0) {
      return PLAYERSAVE_PLR_INTRO_ERR_113C
    }
    const pIntroBuf = m.u32(pIntroBitBuf) >>> 0
    const pWelcomeBuf = m.u32(pWelcomeBitBuf) >>> 0
    if (pIntroBuf === 0 || pWelcomeBuf === 0) {
      return PLAYERSAVE_PLR_INTRO_ERR_113C
    }
    introDst[d] = pIntroBuf
    welcomeDst[d] = pWelcomeBuf
  }

  for (let d = 0; d < 3; d++) {
    const introSrc = (sec + 0x04 + d * 8) >>> 0
    const pIntroBuf = introDst[d]!
    m.setU32(pIntroBuf, m.u32(introSrc))
    m.setU32((pIntroBuf + 0x04) >>> 0, m.u32((introSrc + 0x04) >>> 0))

    const welcomeSrc = (sec + 0x1c + d * 8) >>> 0
    const pWelcomeBuf = welcomeDst[d]!
    m.setU32(pWelcomeBuf, m.u32(welcomeSrc))
    m.setU32((pWelcomeBuf + 0x04) >>> 0, m.u32((welcomeSrc + 0x04) >>> 0))
  }

  return 0
}

/**
 * `D2Game:0x6FD0CB50` (`PLAYERSAVE_LoadItemListSection`, `114B`).
 *
 * Wrapper around `ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c` (`0x6FC74810`)
 * for save versions `0x48..0x60` (`bIsMercOrDirect = 0` for player, corpse, and mercenary item
 * streams). Advances `*ppCurPos` by bytes consumed on success; returns `0x14` (and stores sub-error
 * in `*pOutSubErr` if non-zero) on failure.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_LoadItemListSection_6FD0CB50_113c(
  m: SparseMemory113c,
  pGame: number,
  pOwnerUnit: number,
  ppCurPos: number,
  pBufEnd: number,
  nSaveVersion: number,
  pOutSubErr = 0,
): number {
  const curPtr = ppCurPos >>> 0
  const pCur = m.u32(curPtr) >>> 0
  const nRem = ((pBufEnd >>> 0) - pCur) | 0
  const ver = nSaveVersion >>> 0
  if (ver < 0x48 || ver > 0x60) {
    if ((pOutSubErr >>> 0) !== 0) m.setU32(pOutSubErr >>> 0, 1)
    return PLAYERSAVE_ITEMS_ERR_113C
  }
  const pOutBytesRead = m.alloc(4) >>> 0
  m.setU32(pOutBytesRead, 0)
  const rc =
    ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
      m,
      pCur,
      pGame >>> 0,
      pOwnerUnit >>> 0,
      ver | 0,
      nRem,
      0,
      pOutBytesRead,
    ) | 0
  if (rc !== 0) {
    if ((pOutSubErr >>> 0) !== 0) m.setU32(pOutSubErr >>> 0, rc >>> 0)
    return PLAYERSAVE_ITEMS_ERR_113C
  }
  const nBytesRead = m.u32(pOutBytesRead) >>> 0
  m.setU32(curPtr, (pCur + nBytesRead) >>> 0)
  return 0
}

/**
 * `D2Game:0x6FCACF80` (`NET_BroadcastPacket8E_CorpseAssign`, `45B`).
 *
 * Broadcasts 10-byte `S2C 0x8E` (`[0x8E, bAdd, u32LE dwPlayerGuid, u32LE dwCorpseGuid]`) to every
 * living player in `pGame` via `0x6FCFFC10` + `0x6FCAC530`.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_BroadcastCorpseAssign8E_6FCACF80_113c(
  m: SparseMemory113c,
  pGame: number,
  dwPlayerGuid: number,
  dwCorpseGuid: number,
  bAdd: number,
): void {
  const pPkt = m.alloc(0x10) >>> 0
  m.setU8(pPkt, 0x8e)
  m.setU8((pPkt + 1) >>> 0, bAdd & 0xff)
  m.setU32((pPkt + 2) >>> 0, dwPlayerGuid >>> 0)
  m.setU32((pPkt + 6) >>> 0, dwCorpseGuid >>> 0)
  D2GAME_SUNIT_IterateAllLivingPlayers113c(
    m,
    pGame >>> 0,
    (mem, _g, pTargetPlr, pArg) => {
      S2C_Send10BytePacketToPlayerUnit_6FCAC530_113c(mem, pTargetPlr, pArg)
    },
    pPkt,
  )
}

/**
 * `D2Game:0x6FD0CF30` (`PLAYERSAVE_LoadCorpseSection`, `800B`).
 *
 * Parses `'JM'` + `u16 nCorpses` (`0` or `1`). When `nCorpses === 1`, skips the 12-byte corpse
 * header (`0x6FD0D014`), allocates a corpse `UNIT_PLAYER`, initializes subsystems (`0x6FC58620`),
 * registers it at `pRoom = 0, (0, 0)` (`0x6FD00F40`), rolls its unit seed from `pGame + 0xD0`
 * (`0x6FD00110`), loads corpse `'JM'` items via `0x6FD0CB50 -> 0x6FC74810`, attaches the corpse to
 * `pPlayer->pInventory` (`INVENTORY_AllocCorpse113c`), and broadcasts `S2C 0x8E` (`0x6FCACF80`).
 *
 * Returns `0` on success, `0x15` (with sub-error `0x65..0x6A` or item sub-error) on failure.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_LoadCorpseSection_6FD0CF30_113c(
  m: SparseMemory113c,
  pGame: number,
  pPlayerUnit: number,
  ppCurPos: number,
  pBufEnd: number,
  nSaveVersion: number,
  pOutSubErr = 0,
): number {
  const game = pGame >>> 0
  const player = pPlayerUnit >>> 0
  const curPtr = ppCurPos >>> 0
  const bufEnd = pBufEnd >>> 0
  const subErrPtr = pOutSubErr >>> 0
  const fail = (subErr: number): number => {
    if (subErrPtr !== 0) m.setU32(subErrPtr, subErr >>> 0)
    return PLAYERSAVE_CORPSE_ERR_113C
  }

  if (player === 0 || (m.u32(player) >>> 0) !== 0) {
    return fail(0x65)
  }
  const pPlayerData = UNITS_GetPlayerData113c(m, player) >>> 0
  const pClient = pPlayerData !== 0 ? (m.u32((pPlayerData + 0x9c) >>> 0) >>> 0) : 0
  if (pClient === 0) {
    return fail(0x65)
  }

  let pCur = m.u32(curPtr) >>> 0
  if (((pCur + 4) >>> 0) > bufEnd) {
    return fail(0x66)
  }
  if (m.u16(pCur) !== 0x4d4a) {
    return fail(0x67)
  }
  const nCorpses = m.u16((pCur + 2) >>> 0)
  pCur = (pCur + 4) >>> 0
  if (nCorpses > 1) {
    return fail(0x68)
  }

  const pMemPool = m.u32((game + 0x1c) >>> 0) >>> 0
  const bExpansion = m.u32((game + 0x70) >>> 0) >>> 0
  const pAct0 = m.u32((game + 0xbc) >>> 0) >>> 0
  const pLocalCur = m.alloc(8) >>> 0
  const pLocalSubErr = (pLocalCur + 4) >>> 0

  for (let i = 0; i < nCorpses; i++) {
    const pAfterHdr = (pCur + 0x0c) >>> 0
    if (pAfterHdr > bufEnd) {
      return fail(0x69)
    }
    const nClassId = m.u32((player + 0x04) >>> 0) >>> 0
    if (nClassId >= 7) {
      return fail(0x6a)
    }
    m.setU32(pLocalCur, pAfterHdr)

    const pCorpse = UNIT_Alloc113c(m, 0, pMemPool) >>> 0
    if (pCorpse === 0) {
      return fail(0x6a)
    }
    m.setU32(pCorpse, 0)
    m.setU32((pCorpse + 0x04) >>> 0, nClassId)
    m.setU32((pCorpse + 0x08) >>> 0, pMemPool)
    m.setU32((pCorpse + 0x80) >>> 0, game)

    let dwFlags2 = m.u32((pCorpse + 0xc8) >>> 0) >>> 0
    dwFlags2 = bExpansion !== 0 ? (dwFlags2 | 0x02000000) >>> 0 : (dwFlags2 & 0xfdffffff) >>> 0
    dwFlags2 = (dwFlags2 | 0x04000000) >>> 0
    m.setU32((pCorpse + 0xc8) >>> 0, dwFlags2)

    m.setU8((pCorpse + 0x18) >>> 0, 0)
    m.setU32((pCorpse + 0x1c) >>> 0, pAct0)
    m.setU32((pCorpse + 0x74) >>> 0, 0)
    m.setU32((pCorpse + 0xc4) >>> 0, (m.u32((pCorpse + 0xc4) >>> 0) | 0x10) >>> 0)
    m.setU32((pCorpse + 0xd0) >>> 0, 0x0b)

    let dwCorpseId = ((m.u32((game + 0x90) >>> 0) + 1) >>> 0)
    if (dwCorpseId === 0xffffffff) dwCorpseId = 1
    m.setU32((game + 0x90) >>> 0, dwCorpseId)

    PLAYER_InitPlayerUnitSubsystems_6FC58620_113c(m, game, pCorpse, dwCorpseId)
    SUNIT_PlaceServerUnitInRoom113c(m, 0, 0, pCorpse, 0, game, 1)

    const corpseMode = m.u32((pCorpse + 0x10) >>> 0) >>> 0
    if (corpseMode === 0x11 || corpseMode === 0) {
      PATH_RemoveUnitCollisionFootprint113c(m, pCorpse, 1)
      PATH_SetUnitCollisionPattern113c(m, pCorpse, 5)
      PATH_SetCollisionMask113c(m, m.u32((pCorpse + 0x2c) >>> 0) >>> 0, 0x8000)
    }

    m.setU32((pCorpse + 0xc4) >>> 0, (m.u32((pCorpse + 0xc4) >>> 0) & 0xfffffffb) >>> 0)
    // D2Game:0x6FD00040: pCorpse->pPlayerData->pClient (+0x9C) = pClient
    const pCorpsePlayerData = UNITS_GetPlayerData113c(m, pCorpse) >>> 0
    if (pCorpsePlayerData !== 0) {
      m.setU32((pCorpsePlayerData + 0x9c) >>> 0, pClient)
    }
    // D2Game:0x6FC69A20 (pClient + 0x0D = szCharName) -> D2Common.#10140 UNITS_SetPlayerName
    UNITS_SetPlayerName113c(m, pCorpse, (pClient + 0x0d) >>> 0)
    // Roll corpse unit seed from pGame->pGameSeed (+0xD0)
    SUNIT_InitUnitSeed113c(m, pCorpse, (game + 0xd0) >>> 0)
    STATES_ToggleGfxStateFlag113c(m, pCorpse, 7, 1)
    m.setU32((pCorpse + 0xc4) >>> 0, (m.u32((pCorpse + 0xc4) >>> 0) & 0xffffffef) >>> 0)

    const dwPlayerGuid = m.u32((player + 0x0c) >>> 0) >>> 0
    const pCorpseInv = m.u32((pCorpse + 0x60) >>> 0) >>> 0
    INVENTORY_SetLeftItemGuid113c(m, pCorpseInv, dwPlayerGuid)

    m.setU32(pLocalSubErr, 0)
    const itemRc = PLAYERSAVE_LoadItemListSection_6FD0CB50_113c(
      m,
      game,
      pCorpse,
      pLocalCur,
      bufEnd,
      nSaveVersion,
      pLocalSubErr,
    )
    if (itemRc !== 0) {
      // `pCorpse` was inserted into `pGame + 0x1120` before `INVENTORY_AllocCorpse113c` linked it
      // onto `pPlayer->pInventory`, so free it here to prevent leaking an unlinked corpse + partial items.
      SUNIT_FreeUnit113c(m, game, pCorpse)
      return fail(m.u32(pLocalSubErr) >>> 0)
    }

    const pPlayerInv = m.u32((player + 0x60) >>> 0) >>> 0
    INVENTORY_AllocCorpse113c(m, pPlayerInv, m.u32((pCorpse + 0x0c) >>> 0) >>> 0, 0, 1)
    PLAYERSAVE_BroadcastCorpseAssign8E_6FCACF80_113c(
      m,
      game,
      dwPlayerGuid,
      m.u32((pCorpse + 0x0c) >>> 0) >>> 0,
      1,
    )
    pCur = m.u32(pLocalCur) >>> 0
  }

  m.setU32(curPtr, pCur)
  return 0
}

/**
 * `D2Game:0x6FCB6680` (`PETS_UpdatePetArgByGuid`, `81B`).
 *
 * Updates the 12-byte `pPetArg` payload (`+0x08` seed, `+0x0C` absolute nameId, `+0x10` hireTypeId)
 * on the node matching `dwPetGuid` in `pPlayerData->pPetList (+0x44)` bucket `nPetType`.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_UpdatePetTableArg_6FCB6680_113c(
  m: Memory113c,
  pPlayerUnit: number,
  nPetType: number,
  dwPetGuid: number,
  pPetArg12Bytes: number,
): void {
  const pPlayerData = UNITS_GetPlayerData113c(m, pPlayerUnit >>> 0) >>> 0
  if (pPlayerData === 0) return
  const pPetWrap = m.u32((pPlayerData + 0x44) >>> 0) >>> 0
  if (pPetWrap === 0) return
  const pt = nPetType | 0
  if (pt < 0) return
  const pTables = resolveDataTablesPtr113c(m)
  if (pTables === 0 || pt >= (m.u32((pTables + 0xbf0) >>> 0) | 0)) return
  const pSlots = m.u32(pPetWrap) >>> 0
  if (pSlots === 0) return
  const pSlot = (pSlots + Math.imul(pt, 0x0c)) >>> 0
  let pNode = m.u32(pSlot) >>> 0
  const guid = dwPetGuid >>> 0
  const arg = pPetArg12Bytes >>> 0
  let guard = 0
  while (pNode !== 0 && guard++ < 128) {
    if ((m.u32((pNode + 0x04) >>> 0) >>> 0) === guid) {
      m.setU32((pNode + 0x08) >>> 0, m.u32(arg))
      m.setU32((pNode + 0x0c) >>> 0, m.u32((arg + 4) >>> 0))
      m.setU32((pNode + 0x10) >>> 0, m.u32((arg + 8) >>> 0))
    }
    pNode = m.u32((pNode + 0x14) >>> 0) >>> 0
  }
}

/**
 * `D2Game:0x6FCE1250` (`HIRELING_SpawnMercenaryUnit`, `684B`).
 *
 * Allocates a mercenary `UNIT_MONSTER` (`pRoom = 0, (0, 0)`), rolls its unit seed from `pGame+0xD0`,
 * allocates `dwUnitId` from `pGame + 0x94`, sets `dwAnimMode = bDead ? 12 : 1`, initializes monster
 * subsystems (`0x6FCD0320`), inserts into game hash (`0x6FD00F40`), clears collision if dead, and
 * binds the mercenary to `pPlayerUnit` via `0x6FC68FC0`.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_SpawnHirelingUnit_6FCE1250_113c(
  m: SparseMemory113c,
  pGame: number,
  pPlayerUnit: number,
  wNameId: number,
  dwSeed: number,
  wMercTypeId: number,
  nClassId: number,
  bDead: number,
): number {
  const game = pGame >>> 0
  const player = pPlayerUnit >>> 0
  const bExpansion = m.u32((game + 0x70) >>> 0) >>> 0
  const nHireAct = HIRELING_GetActIndex113c(m, bExpansion, 0, wNameId & 0xffff) | 0

  let playerAct = m.u8((player + 0x18) >>> 0)
  if ((m.u32(player) >>> 0) === 0) {
    const pPlayerData = UNITS_GetPlayerData113c(m, player) >>> 0
    const pClient = pPlayerData !== 0 ? (m.u32((pPlayerData + 0x9c) >>> 0) >>> 0) : 0
    if (pClient !== 0) {
      playerAct = m.u8((pClient + 0x1ac) >>> 0)
    }
  }
  if (bExpansion === 0 && (nHireAct < 0 || playerAct !== nHireAct)) {
    return 0
  }

  const hireTypeU16 = wMercTypeId & 0xffff
  const pHirelingTxt =
    (hireTypeU16 !== 0xffff
      ? DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, bExpansion, hireTypeU16, 1)
      : DATATBLS_GetHirelingTxtRecordFromActAndDifficulty113c(
          m,
          bExpansion,
          nHireAct,
          m.u8((game + 0x6d) >>> 0),
          0,
        )) >>> 0
  if (pHirelingTxt === 0) {
    return 0
  }

  const wNameFirst = m.u16((pHirelingTxt + 0x114) >>> 0)
  const wNameLast = m.u16((pHirelingTxt + 0x116) >>> 0)
  const dwSeller = m.u32((pHirelingTxt + 0x14) >>> 0) >>> 0
  const resolvedClassId = (nClassId | 0) !== 0 ? (nClassId | 0) : (m.u32((pHirelingTxt + 0x08) >>> 0) | 0)

  let absName = wNameId & 0xffff
  if (absName < wNameFirst || absName > wNameLast) {
    absName = wNameFirst
  }

  // Mark hired name slot in pGame->pNpcControl (+0x1D24) when vendor table is populated (0x6FCE1343..0x6FCE136F).
  const pNpcCtrl = m.u32((game + 0x1d24) >>> 0) >>> 0
  if (pNpcCtrl !== 0 && (m.u32((pNpcCtrl + 4) >>> 0) >>> 0) !== 0) {
    const pOutIdx = m.alloc(4) >>> 0
    const pVendorSlot = D2GAME_ARENA_FindPlayerSlotByUnit113c(m, pOutIdx, game, dwSeller) >>> 0
    if (pVendorSlot !== 0) {
      const pMercList = m.u32((pVendorSlot + 0x10) >>> 0) >>> 0
      if (pMercList !== 0) {
        const entryPtr = (pMercList + ((absName - wNameFirst) << 4)) >>> 0
        if (m.u32((entryPtr + 0x0c) >>> 0) === 0) {
          m.setU32((entryPtr + 0x08) >>> 0, 1)
        }
      }
    }
  }

  const spawnMode = bDead !== 0 ? 0x0c : 1
  if (resolvedClassId < 0) return 0
  const pTables = resolveDataTablesPtr113c(m)
  if (pTables === 0 || resolvedClassId >= (m.u32((pTables + 0xa80) >>> 0) | 0)) {
    return 0
  }
  const pMonStatsBase = m.u32((pTables + 0xa78) >>> 0) >>> 0
  const pMonStats = (pMonStatsBase + Math.imul(resolvedClassId, 0x1a8)) >>> 0
  if (pMonStats === 0) return 0
  const pMasks = m.u32(D2GAME_IAT_GDW_BITMASKS_VA_113C) >>> 0
  const enabledMask = pMasks !== 0 ? m.u8((pMasks + 0x04) >>> 0) : 0x02
  if ((m.u8((pMonStats + 0x0f) >>> 0) & enabledMask) === 0) {
    return 0
  }

  const pMemPool = m.u32((game + 0x1c) >>> 0) >>> 0
  const pMerc = UNIT_Alloc113c(m, 1, pMemPool) >>> 0
  if (pMerc === 0) return 0

  m.setU32(pMerc, 1)
  m.setU32((pMerc + 0x04) >>> 0, resolvedClassId >>> 0)
  m.setU32((pMerc + 0x08) >>> 0, pMemPool)
  m.setU32((pMerc + 0x80) >>> 0, game)

  let dwFlags2 = m.u32((pMerc + 0xc8) >>> 0) >>> 0
  dwFlags2 = bExpansion !== 0 ? (dwFlags2 | 0x02000000) >>> 0 : (dwFlags2 & 0xfdffffff) >>> 0
  dwFlags2 = (dwFlags2 | 0x04000000) >>> 0
  m.setU32((pMerc + 0xc8) >>> 0, dwFlags2)

  m.setU8((pMerc + 0x18) >>> 0, 0)
  m.setU32((pMerc + 0x1c) >>> 0, m.u32((game + 0xbc) >>> 0) >>> 0)
  m.setU32((pMerc + 0x74) >>> 0, 0)
  // Roll merc unit seed from pGame->pGameSeed (+0xD0)
  SUNIT_InitUnitSeed113c(m, pMerc, (game + 0xd0) >>> 0)
  m.setU32((pMerc + 0xc4) >>> 0, (m.u32((pMerc + 0xc4) >>> 0) | 0x10) >>> 0)
  m.setU32((pMerc + 0xd0) >>> 0, 0x0b)

  let dwMercUnitId = ((m.u32((game + 0x94) >>> 0) + 1) >>> 0)
  if (dwMercUnitId === 0xffffffff) dwMercUnitId = 1
  m.setU32((game + 0x94) >>> 0, dwMercUnitId)
  m.setU32((pMerc + 0x10) >>> 0, spawnMode >>> 0)

  MONSTER_InitMonsterUnit113c(m, pMerc, 0, game, dwMercUnitId, true)
  SUNIT_PlaceServerUnitInRoom113c(m, 0, 0, pMerc, 0, game, 1)

  if (
    SUNIT_IsDeadOrDying113c(m, pMerc) !== 0 &&
    DATATBLS_CheckMonStats2FlagInline113c(m, resolvedClassId, 0x13) === 0
  ) {
    PATH_RemoveUnitCollisionFootprint113c(m, pMerc, 1)
    PATH_SetUnitCollisionPattern113c(m, pMerc, 5)
    PATH_SetCollisionMask113c(m, m.u32((pMerc + 0x2c) >>> 0) >>> 0, 0x8000)
  }

  const pMercSaveData = m.alloc(8) >>> 0
  m.setU16(pMercSaveData, absName)
  m.setU16((pMercSaveData + 2) >>> 0, 0)
  m.setU32((pMercSaveData + 4) >>> 0, dwSeed >>> 0)
  HIRELING_AssignMercenaryToPlayer_6FC68FC0_113c(
    m,
    game,
    player,
    pMerc,
    hireTypeU16,
    pMercSaveData,
    bDead !== 0 ? 1 : 0,
  )
  return pMerc
}

/**
 * `D2Game:0x6FD0D960` (`PLAYERSAVE_LoadHireling`, `496B`).
 *
 * Reads the 16-byte `.d2s` header slice at `+0xAF..+0xBE`:
 * - `+0x00` `u32 dwMercFlags` (`& 0x10000` = dead)
 * - `+0x04` `u32 dwMercSeed`
 * - `+0x08` `u16 wMercNameId` (offset relative to `pHirelingTxt->wNameFirst`)
 * - `+0x0A` `u16 wMercTypeId`
 * - `+0x0C` `u32 dwMercExp`
 *
 * Returns `0` early ONLY when all three of `dwMercExp === 0 && dwMercSeed === 0 && wMercNameId === 0`
 * (`0x6FD0D966..0x6FD0D97B`). Otherwise spawns the mercenary, overwrites pet bucket 7's `pPetArg`
 * with `{ dwMercSeed, clampedAbsNameId, wMercTypeId }` (`0x6FCB6680`), recomputes level from EXP,
 * calls `HIRELING_LevelUpHirelingAndSyncSkills_6FC68BA0_113c`, applies dead-merc finalization when
 * `dwMercFlags & 0x10000` is set, and guarantees `pMerc->pInventory` is allocated.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_LoadHireling_6FD0D960_113c(
  m: SparseMemory113c,
  pGame: number,
  pPlayerUnit: number,
  pMercHeader16Bytes: number,
): number {
  const game = pGame >>> 0
  const player = pPlayerUnit >>> 0
  const hdr = pMercHeader16Bytes >>> 0
  if (game === 0 || player === 0 || hdr === 0) return 0

  const dwMercFlags = m.u32(hdr) >>> 0
  const dwMercSeed = m.u32((hdr + 0x04) >>> 0) >>> 0
  const wMercNameId = m.u16((hdr + 0x08) >>> 0)
  const wMercTypeId = m.u16((hdr + 0x0a) >>> 0)
  const dwMercExp = m.u32((hdr + 0x0c) >>> 0) >>> 0

  // Exact early-return guard at D2Game:0x6FD0D966..0x6FD0D97B.
  if (dwMercExp === 0 && dwMercSeed === 0 && wMercNameId === 0) {
    return 0
  }

  const bExpansion = m.u32((game + 0x70) >>> 0) >>> 0
  const pHirelingTxt = DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(
    m,
    bExpansion,
    wMercTypeId,
    1,
  ) >>> 0
  if (pHirelingTxt === 0) {
    return 0
  }

  const wNameFirst = m.u16((pHirelingTxt + 0x114) >>> 0)
  const wNameLast = m.u16((pHirelingTxt + 0x116) >>> 0)
  let absName = (wNameFirst + wMercNameId) & 0xffff
  if (absName > wNameLast) {
    absName = wNameFirst
  }

  const bDead = (dwMercFlags & 0x10000) >>> 0
  const nClassId = m.u32((pHirelingTxt + 0x08) >>> 0) | 0
  const pMerc = PLAYERSAVE_SpawnHirelingUnit_6FCE1250_113c(
    m,
    game,
    player,
    absName,
    dwMercSeed,
    wMercTypeId,
    nClassId,
    bDead,
  ) >>> 0
  if (pMerc === 0) {
    return 0
  }

  const pPetArg = m.alloc(0x0c) >>> 0
  m.setU32(pPetArg, dwMercSeed)
  m.setU32((pPetArg + 0x04) >>> 0, absName >>> 0)
  m.setU32((pPetArg + 0x08) >>> 0, wMercTypeId >>> 0)
  PLAYERSAVE_UpdatePetTableArg_6FCB6680_113c(m, player, 7, m.u32((pMerc + 0x0c) >>> 0) >>> 0, pPetArg)

  STATLIST_GetUnitStat113c(m, player, 0x0c, 0)
  const maxLevel = DATATBLS_GetMaxLevel113c(m, 0) | 0
  const curExp = STATLIST_GetUnitStat113c(m, pMerc, 0x0d, 0) >>> 0
  if (curExp < dwMercExp) {
    STATLIST_SetUnitStat113c(m, pMerc, 0x0d, dwMercExp | 0, 0)
  }
  UNITMSG_QueuePacket9EMercStat_6FC9A3A0_113c(m, pMerc, 0x0d, dwMercExp | 0)

  let nMercLevel = 1
  let pLvlRec = DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, bExpansion, wMercTypeId, 1) >>> 0
  if (pLvlRec === 0) {
    SUNIT_FreeUnit113c(m, game, pMerc)
    return 0
  }
  while (true) {
    const nextLvl = (nMercLevel + 1) | 0
    if (nextLvl > maxLevel) break
    const expPerLvl = m.u32((pLvlRec + 0x20) >>> 0) | 0
    const reqExp = HIRELING_GetExpForLevel113c(nextLvl, expPerLvl) >>> 0
    if (dwMercExp < reqExp) break
    nMercLevel = nextLvl
    pLvlRec =
      DATATBLS_GetHirelingTxtRecordFromIdAndLevel113c(m, bExpansion, wMercTypeId, nMercLevel) >>> 0
    if (pLvlRec === 0) {
      SUNIT_FreeUnit113c(m, game, pMerc)
      return 0
    }
  }

  HIRELING_LevelUpHirelingAndSyncSkills_6FC68BA0_113c(m, game, player, pMerc, nMercLevel)

  if (bDead !== 0) {
    PETS_OnPetOrMercKilled_6FCB8120_113c(m, game, player, pMerc)
    m.setU32((pMerc + 0xc4) >>> 0, (m.u32((pMerc + 0xc4) >>> 0) | 0x10000) >>> 0)
    SUNITDMG_FreeAttackerCombatList113c(m, pMerc, game)
    UNITS_ChangeAnimMode113c(m, pMerc, 0x0c)
    MONSTER_DeleteAiAndRegenEvents113c(m, game, pMerc)
  }

  if ((m.u32((pMerc + 0x60) >>> 0) >>> 0) === 0) {
    INVENTORY_AllocInventory113c(m, 0, pMerc)
  }

  return pMerc
}

/**
 * `D2Game:0x6FD0CBD0` (`PLAYERSAVE_LoadHirelingItems`, `192B`, `'jf'` section).
 *
 * Expansion-only (`pGame + 0x70 !== 0`). Checks `'jf'` (`0x666A`), deserializes items into
 * `pMercUnit->pInventory` via `0x6FD0CB50 -> 0x6FC74810`, refreshes merc equipment stats
 * (`0x6FCF51A0`), and when the merc is alive (`0x6FCFFA90 === 0`) refills `STAT_HITPOINTS (6)` to
 * `STATLIST_GetMaxLifeFromUnit(pMercUnit)`.
 * Returns `0` on success, `0x16` on failure.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_LoadHirelingItems_6FD0CBD0_113c(
  m: SparseMemory113c,
  pGame: number,
  pMercUnit: number,
  ppCurPos: number,
  pBufEnd: number,
  nSaveVersion: number,
  pOutSubErr = 0,
): number {
  const game = pGame >>> 0
  const merc = pMercUnit >>> 0
  const curPtr = ppCurPos >>> 0
  const bufEnd = pBufEnd >>> 0
  const subErrPtr = pOutSubErr >>> 0

  if (m.u32((game + 0x70) >>> 0) === 0) {
    return 0
  }
  const pCur = m.u32(curPtr) >>> 0
  const pAfterTag = (pCur + 2) >>> 0
  if (pAfterTag > bufEnd) {
    return 0
  }
  if (m.u16(pCur) !== 0x666a) {
    if (subErrPtr !== 0) m.setU32(subErrPtr, 0x65)
    return PLAYERSAVE_MERC_ITEMS_ERR_113C
  }

  const pLocalCur = m.alloc(8) >>> 0
  const pLocalSubErr = (pLocalCur + 4) >>> 0
  m.setU32(pLocalCur, pAfterTag)

  if (merc !== 0) {
    m.setU32(pLocalSubErr, 0)
    const itemRc = PLAYERSAVE_LoadItemListSection_6FD0CB50_113c(
      m,
      game,
      merc,
      pLocalCur,
      bufEnd,
      nSaveVersion,
      pLocalSubErr,
    )
    if (itemRc !== 0) {
      if (subErrPtr !== 0) m.setU32(subErrPtr, m.u32(pLocalSubErr) >>> 0)
      return PLAYERSAVE_MERC_ITEMS_ERR_113C
    }
    D2GAME_ITEMS_UpdateAllInventoryAndEquipmentStats113c(m, game, merc, 0)
    if (SUNIT_IsDeadOrDying113c(m, merc) === 0) {
      const maxHp = STATLIST_GetMaxLifeFromUnit113c(m, merc) | 0
      STATLIST_SetUnitStat113c(m, merc, 6, maxHp, 0)
    }
  }

  m.setU32(curPtr, m.u32(pLocalCur) >>> 0)
  return 0
}

/**
 * `D2Game:0x6FD0D710` (`PLAYERSAVE_DeserializeSingleItemWithSockets`, `368B`).
 *
 * Deserializes a single `'JM'` item bitstream plus its `nSocketedCount` socketed children via
 * `0x6FC2EAE0` + `0x6FCF4A70`, and validates any runeword flag (`0x04000000`) via `0x6FCF3280`.
 * Returns `1` on success (`*pOutItemPtr = pHostItem`, `*ppCurPos` advanced), `0` on failure.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_DeserializeSingleItemWithSockets_6FD0D710_113c(
  m: SparseMemory113c,
  pGame: number,
  pPlayerUnit: number,
  pOutItemPtr: number,
  ppCurPos: number,
  pBufEnd: number,
  nSaveVersion: number,
): number {
  const game = pGame >>> 0
  const player = pPlayerUnit >>> 0
  const outItemPtr = pOutItemPtr >>> 0
  const curPtr = ppCurPos >>> 0
  const bufEnd = pBufEnd >>> 0

  m.setU32(outItemPtr, 0)
  let pCur = m.u32(curPtr) >>> 0
  const nRem = (bufEnd - pCur) | 0
  const pScratch = m.alloc(0x40) >>> 0
  const pHeader = pScratch
  const pBytesRead = (pScratch + 0x28) >>> 0
  const pReject = (pScratch + 0x2c) >>> 0
  m.fill(pHeader, 0x30, 0)

  ITEMS_DecodeItemCompactBitstream113c(m, pCur, nRem, 1, pHeader, nSaveVersion)
  if ((m.u32(pHeader) | 0) === -1) {
    return 0
  }

  m.setU32(pBytesRead, 0)
  let pHostItem =
    ITEMS_AllocAndLoadFromBitstream_6FC2EAE0_113c(
      m,
      game,
      pHeader,
      0,
      pCur,
      nRem,
      1,
      pBytesRead,
      nSaveVersion,
    ) >>> 0
  if (pHostItem === 0) {
    return 0
  }
  pCur = (pCur + (m.u32(pBytesRead) >>> 0)) >>> 0
  const nSocketedCount = m.u32((pHeader + 0x14) >>> 0) | 0

  for (let i = 0; i < nSocketedCount; i++) {
    const subRem = (bufEnd - pCur) | 0
    m.fill(pHeader, 0x28, 0)
    ITEMS_DecodeItemCompactBitstream113c(m, pCur, subRem, 1, pHeader, nSaveVersion)
    m.setU32(pBytesRead, 0)
    const pSubItem =
      ITEMS_AllocAndLoadFromBitstream_6FC2EAE0_113c(
        m,
        game,
        pHeader,
        0,
        pCur,
        subRem,
        1,
        pBytesRead,
        nSaveVersion,
      ) >>> 0
    if (pSubItem === 0) {
      SUNIT_FreeUnit113c(m, game, pHostItem)
      return 0
    }
    pCur = (pCur + (m.u32(pBytesRead) >>> 0)) >>> 0
    UNITS_ChangeAnimMode113c(m, pSubItem, 4)

    const hostGuid = m.u32((pHostItem + 0x0c) >>> 0) >>> 0
    const subGuid = m.u32((pSubItem + 0x0c) >>> 0) >>> 0
    m.setU32(pReject, 0)
    const inserted =
      ITEMS_InsertFillerIntoSocketedItem_6FCF4A70_113c(
        m,
        subGuid,
        game,
        player,
        hostGuid,
        pReject,
        0,
        1,
        0,
        0,
      ) | 0
    if (inserted === 0) {
      // Native `D2Game:0x6FD0D804 -> 0x6FD0D869` frees only `pHostItem`, leaking unattached
      // `pSubItem` (and any Event 3 replenish timer); free `pSubItem` first before freeing host.
      SUNIT_FreeUnit113c(m, game, pSubItem)
      SUNIT_FreeUnit113c(m, game, pHostItem)
      return 0
    }
  }

  if ((ITEMS_GetCommandFlags113c(m, pHostItem) & 0x04000000) !== 0) {
    if (ITEMS_FindMatchingRunesTxtRecord113c(m, pHostItem) === 0) {
      ITEMS_ClearInvalidRunewordOnItem_6FCF3280_113c(m, pHostItem, player, game)
      pHostItem = 0
    }
  }

  m.setU32(curPtr, pCur)
  m.setU32(outItemPtr, pHostItem)
  return 1
}

/**
 * `D2Game:0x6FC69B40` (`CLIENTS_SetIronGolemItemGuid`, `48B`).
 *
 * Writes `dwItemGuid` into `pClient + 0x484`.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_SetClientIronGolemItemGuid_6FC69B40_113c(
  m: Memory113c,
  pClient: number,
  dwItemGuid: number,
): void {
  const cli = pClient >>> 0
  if (cli === 0) {
    throw new Error('D2Game_6FC69B40: pClient is null')
  }
  m.setU32((cli + 0x484) >>> 0, dwItemGuid >>> 0)
}

/**
 * `D2Game:0x6FD0D880` (`PLAYERSAVE_LoadIronGolem`, `224B`, `'kf'` section).
 *
 * Expansion-only (`pGame + 0x70 !== 0`). Validates `'kf'` (`0x666B`) + `u8 hasGolem`. When
 * `hasGolem !== 0`, requires Iron Golem skill `0x5A` on `pPlayerUnit`, deserializes the metallic
 * `'JM'` item + socketed children (`0x6FD0D710`), sets item mode to `3` (`ITEMMODE_ON_GROUND`), and
 * saves `dwItemGuid` into `pClient + 0x484` (`0x6FC69B40`) so town entry (`0x6FC6B743..0x6FC6B7DE`)
 * summons the Iron Golem.
 *
 * Returns `0` on success, `0x17` on failure.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_LoadIronGolem_6FD0D880_113c(
  m: SparseMemory113c,
  pGame: number,
  pPlayerUnit: number,
  ppCurPos: number,
  pBufEnd: number,
  nSaveVersion: number,
): number {
  const game = pGame >>> 0
  const player = pPlayerUnit >>> 0
  const curPtr = ppCurPos >>> 0
  const bufEnd = pBufEnd >>> 0

  if (m.u32((game + 0x70) >>> 0) === 0) {
    return 0
  }
  const pCur = m.u32(curPtr) >>> 0
  const pAfterTag = (pCur + 2) >>> 0
  if (pAfterTag > bufEnd) {
    return 0
  }
  if (m.u16(pCur) !== 0x666b) {
    return PLAYERSAVE_IRON_GOLEM_ERR_113C
  }
  if (((pAfterTag + 1) >>> 0) > bufEnd) {
    return PLAYERSAVE_IRON_GOLEM_ERR_113C
  }
  const bHasGolem = m.u8(pAfterTag)
  const pAfterFlag = (pAfterTag + 1) >>> 0
  if (bHasGolem === 0) {
    m.setU32(curPtr, pAfterFlag)
    return 0
  }

  const pSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(
    m,
    player,
    SKILL_IRON_GOLEM_113C,
  ) >>> 0
  if (pSkill === 0) {
    return PLAYERSAVE_IRON_GOLEM_ERR_113C
  }
  SKILLS_SetUsedSkill113c(m, player, pSkill)

  const pScratch = m.alloc(8) >>> 0
  const pLocalCur = pScratch
  const pOutItem = (pScratch + 4) >>> 0
  m.setU32(pLocalCur, pAfterFlag)
  m.setU32(pOutItem, 0)

  const ok = PLAYERSAVE_DeserializeSingleItemWithSockets_6FD0D710_113c(
    m,
    game,
    player,
    pOutItem,
    pLocalCur,
    bufEnd,
    nSaveVersion,
  )
  if (ok === 0) {
    return PLAYERSAVE_IRON_GOLEM_ERR_113C
  }

  const pGolemItem = m.u32(pOutItem) >>> 0
  UNITS_ChangeAnimMode113c(m, pGolemItem, 3)
  const dwItemGuid = pGolemItem !== 0 ? (m.u32((pGolemItem + 0x0c) >>> 0) >>> 0) : 0xffffffff

  let pClient = 0
  if (player !== 0 && (m.u32(player) >>> 0) === 0) {
    const pPlayerData = UNITS_GetPlayerData113c(m, player) >>> 0
    pClient = pPlayerData !== 0 ? (m.u32((pPlayerData + 0x9c) >>> 0) >>> 0) : 0
  }
  PLAYERSAVE_SetClientIronGolemItemGuid_6FC69B40_113c(m, pClient, dwItemGuid)

  m.setU32(curPtr, m.u32(pLocalCur) >>> 0)
  return 0
}

/**
 * `D2Game:0x6FC57B10` (`PLAYER_PlaceCorpseAtTownCoords`, `372B`).
 *
 * Finds a free subtile near `pCoords8Bytes` in `pRoom` via `D2Common.#11049` (`nSize=2, nMask=0x9C19,
 * bAllowZero=4`), warps the corpse unit there (`D2Common.#10075`), switches to `PLRMODE_DEAD (17)`,
 * updates corpse flags/gfx state `7`, frees unit events `3`, `4`, `6`, and broadcasts `S2C 0x8E`.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_PlaceCorpseAtTownCoords_6FC57B10_113c(
  m: SparseMemory113c,
  pGame: number,
  pRoom: number,
  pCoords8Bytes: number,
  dwCorpseGuid: number,
): void {
  const game = pGame >>> 0
  const room = pRoom >>> 0
  const coords = pCoords8Bytes >>> 0
  if (room === 0 || game === 0) return

  COLLISION_FindFreePositionWithStep113c(m, room, coords, 2, 0x9c19, 4)

  const pCorpse = findUnitInGameHash113c(m, game, 0x1120, dwCorpseGuid >>> 0)
  if (pCorpse === 0) return

  const x = m.u32(coords) | 0
  const y = m.u32((coords + 4) >>> 0) | 0
  const pPath = m.u32((pCorpse + 0x2c) >>> 0) >>> 0
  PATH_WarpUnitToRoomAndCoord113c(m, pPath, pCorpse, room, x, y)

  m.setU32((pCorpse + 0xc4) >>> 0, (m.u32((pCorpse + 0xc4) >>> 0) | 2) >>> 0)
  UNITS_ChangeAnimMode113c(m, pCorpse, 0x11)
  m.setU32((pCorpse + 0xc4) >>> 0, (m.u32((pCorpse + 0xc4) >>> 0) & 0xfffffff7) >>> 0)
  STATES_ToggleGfxStateFlag113c(m, pCorpse, 7, 1)
  m.setU32((pCorpse + 0xc4) >>> 0, (m.u32((pCorpse + 0xc4) >>> 0) | 0x10) >>> 0)

  for (const evType of [3, 4, 6]) {
    let pEv = m.u32((pCorpse + 0xdc) >>> 0) >>> 0
    let evGuard = 0
    while (pEv !== 0 && evGuard++ < 128) {
      const pNext = m.u32((pEv + 0x24) >>> 0) >>> 0
      if (m.u8(pEv) === evType) {
        EVENT_FreeNode113c(m, game, pEv)
      }
      pEv = pNext
    }
  }

  const pCorpseInv = m.u32((pCorpse + 0x60) >>> 0) >>> 0
  const dwOwnerGuid = INVENTORY_GetLeftItemGuid113c(m, pCorpseInv) >>> 0
  if (dwOwnerGuid !== 0xffffffff) {
    PLAYERSAVE_BroadcastCorpseAssign8E_6FCACF80_113c(m, game, dwOwnerGuid, dwCorpseGuid >>> 0, 1)
  }
}

/**
 * `D2Game:0x6FCDFFA0` (`PETS_WarpAliveHirelingToPlayer`, `283B`).
 *
 * Checks `pPlayerData->pPetList (+0x44)` bucket `7` (`+0x54`) for a living mercenary (`(flags & 1) == 0`).
 * If found in `pGame + 0x1320`, warps player pets/merc to the player's current room & coordinates
 * via `PETS_WarpOrUnsummonPlayerPets_6FCB7340_113c` (`0x6FCB7340`). Dead mercenaries remain off-map.
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_WarpAliveHirelingToPlayer_6FCDFFA0_113c(
  m: SparseMemory113c,
  pGame: number,
  pPlayerUnit: number,
): void {
  const game = pGame >>> 0
  const player = pPlayerUnit >>> 0
  if (game === 0 || player === 0) return

  const pPlayerData = UNITS_GetPlayerData113c(m, player) >>> 0
  if (pPlayerData === 0) return
  const pTables = resolveDataTablesPtr113c(m)
  if (pTables === 0 || (m.u32((pTables + 0xbf0) >>> 0) | 0) <= 7) return
  const pPetWrap = m.u32((pPlayerData + 0x44) >>> 0) >>> 0
  if (pPetWrap === 0) return
  const pSlots = m.u32(pPetWrap) >>> 0
  if (pSlots === 0) return
  let pNode = m.u32((pSlots + 0x54) >>> 0) >>> 0
  let guard = 0
  while (pNode !== 0 && guard++ < 64) {
    if ((m.u8(pNode) & 1) === 0) break
    pNode = m.u32((pNode + 0x14) >>> 0) >>> 0
  }
  if (pNode === 0) return

  const dwMercGuid = m.u32((pNode + 0x04) >>> 0) >>> 0
  const pMerc = findUnitInGameHash113c(m, game, 0x1320, dwMercGuid)
  if (pMerc === 0) return

  const x = UNITS_GetX113c(m, player) | 0
  const y = UNITS_GetY113c(m, player) | 0
  PETS_WarpOrUnsummonPlayerPets_6FCB7340_113c(m, game, player, x, y)
}

/**
 * `D2Game:0x6FC6B624..0x6FC6B7DE` (tail of `0x6FC6B500` `CLIENTS_PlacePlayerInTownOrCoords`).
 *
 * Runs on town entry strictly AFTER `pPlayerUnit` is placed in town and BEFORE
 * `GAME_UpdateActRooms113c` populates town NPCs:
 * 1. Places every saved corpse registered on `pPlayerUnit->pInventory` near town spawn (`0x6FC57B10`).
 * 2. Warps any alive mercenary (`petType = 7`, `(flags & 1) == 0`) to player coordinates (`0x6FCDFFA0`).
 * 3. If `pClient + 0x484` holds a pending Iron Golem item GUID (`!= 0 && != 0xFFFFFFFF`), places
 *    the item at player `(x, y)`, targets it, executes Iron Golem (`0x5A` -> `0x6FC71540`) without
 *    consuming mana, and clears `pClient + 0x484 = 0xFFFFFFFF`.
 *
 * Outside `manifest-113c.json`; records no VA-trace hit.
 */
export function PLAYERSAVE_PlaceLoadedCompanionsInTown_6FC6B624_113c(
  m: SparseMemory113c,
  pGame: number,
  pClient: number,
  pPlayerUnit: number,
  fallbackRoomPtr = 0,
): void {
  const game = pGame >>> 0
  const client = pClient >>> 0
  const player = pPlayerUnit >>> 0
  if (game === 0 || client === 0 || player === 0) return

  const pPlayerRoom = (UNITS_GetRoom113c(m, player) || fallbackRoomPtr) >>> 0
  const playerAct = m.u8((client + 0x1ac) >>> 0) & 0xff
  const pAct = m.u32((game + 0xbc + playerAct * 4) >>> 0) >>> 0
  const pActMisc = pAct !== 0 ? (m.u32((pAct + 0x48) >>> 0) >>> 0) : 0
  const hasFullActDrlg = pActMisc !== 0 && (m.u32((pActMisc + 0x47c) >>> 0) >>> 0) !== 0

  // 1. Place saved corpses near town spawn (0x6FC6B624..0x6FC6B739).
  const pPlayerInv = m.u32((player + 0x60) >>> 0) >>> 0
  if (pPlayerInv !== 0) {
    let pCorpseRec = INVENTORY_GetFirstCorpse113c(m, pPlayerInv) >>> 0
    let guard = 0
    const pCoords = m.alloc(0x10) >>> 0
    while (pCorpseRec !== 0 && guard++ < 16) {
      const dwCorpseGuid = INVENTORY_GetCorpseUnitId113c(m, pCorpseRec) >>> 0
      // D2Common.#10209: bCountAsCorpse at +0x00 of D2CorpseStrc
      const bCountAsCorpse = m.u32(pCorpseRec) >>> 0
      if (bCountAsCorpse !== 0) {
        const pCorpse = findUnitInGameHash113c(m, game, 0x1120, dwCorpseGuid)
        if (pCorpse !== 0) {
          let targetRoom = pPlayerRoom
          let targetX = UNITS_GetX113c(m, player) | 0
          let targetY = UNITS_GetY113c(m, player) | 0
          if (hasFullActDrlg) {
            const townLevelId = DUNGEON_GetActLevelId113c(m, playerAct) | 0
            const unitSize = UNITS_GetUnitSizeX113c(m, pCorpse) | 0
            m.setU32(pCoords, 0)
            m.setU32((pCoords + 4) >>> 0, 0)
            const foundRoom =
              DUNGEON_FindFreeSpawnPositionInLevel113c(
                m,
                pAct,
                townLevelId,
                0,
                pCoords,
                (pCoords + 4) >>> 0,
                unitSize,
              ) >>> 0
            if (foundRoom !== 0) {
              targetRoom = foundRoom
              targetX = m.u32(pCoords) | 0
              targetY = m.u32((pCoords + 4) >>> 0) | 0
            }
          }
          m.setU32(pCoords, targetX >>> 0)
          m.setU32((pCoords + 4) >>> 0, targetY >>> 0)
          if (targetRoom !== 0) {
            PLAYERSAVE_PlaceCorpseAtTownCoords_6FC57B10_113c(
              m,
              game,
              targetRoom,
              pCoords,
              dwCorpseGuid,
            )
          }
        }
      }
      pCorpseRec = INVENTORY_GetNextCorpse113c(m, pCorpseRec) >>> 0
    }
  }

  // 2. Warp alive mercenary to player's town room & coordinates (0x6FC6B73E -> 0x6FCDFFA0).
  PLAYERSAVE_WarpAliveHirelingToPlayer_6FCDFFA0_113c(m, game, player)

  // 3. Summon saved Iron Golem from pending item GUID in pClient + 0x484 (0x6FC6B743..0x6FC6B7DE).
  const dwGolemItemGuid = m.u32((client + 0x484) >>> 0) >>> 0
  if (dwGolemItemGuid !== 0 && dwGolemItemGuid !== 0xffffffff) {
    const pItem = findUnitInGameHash113c(m, game, 0x1720, dwGolemItemGuid)
    if (pItem !== 0) {
      const pSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(
        m,
        player,
        SKILL_IRON_GOLEM_113C,
      ) >>> 0
      if (pSkill !== 0) {
        const effLvl = SKILLS_EvaluateSkillLevel113c(m, player, pSkill, 1) | 0
        UNITS_SetStaticPathPosX113c(m, pItem, UNITS_GetX113c(m, player) | 0)
        UNITS_SetStaticPathPosY113c(m, pItem, UNITS_GetY113c(m, player) | 0)
        UNITS_SetTargetUnitForDynamicUnit113c(m, player, pItem)
        // D2Game:0x6FC6B7BF..0x6FC6B7CB: invoke 0x6FCC19A0 without consuming mana (bConsumeMana = 0 -> bNoMana = 1).
        SKILLS_ExecuteSkillDoFunc113c(
          m,
          player,
          game,
          SKILL_IRON_GOLEM_113C,
          effLvl,
          0,
          0,
          0,
          (_wDoFuncIdx, skId, lvl) => SKILLS_SrvDo_IronGolem_6FC71540_113c(m, game, player, skId, lvl),
        )
      }
    }
    m.setU32((client + 0x484) >>> 0, 0xffffffff)
  }
}
