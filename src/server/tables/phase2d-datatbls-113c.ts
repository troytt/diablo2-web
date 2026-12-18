/**
 * Official Diablo II: Lord of Destruction v1.13c compiled Phase 2D binary tables
 * (`CubeMain`, `Npc`, full post-load `Objects`, `Hireling`, `Shrines`, `ObjGroup`,
 * `CharTemplate`), `D2Game.dll` PE static tables (`gItemSpellTable`, `gObjOperateTable`,
 * `gNpcStaticFlags`, `gObjTrapTable`, `gShrineRdataTable`, `gShrineEffectTable`,
 * `gActChestLevelRange`, `gActNpcIntroIds`, and both quest NPC speech `.data` slices
 * (`0x6FD1FBE8..0x6FD27237` Acts 2–4 & `0x6FD27E50..0x6FD2DBEF` Acts 1 & 5)), 10 `.bss`
 * global ranges, and 2 `D2Common.dll` time IATs.
 *
 * Pure browser-isomorphic TypeScript:
 * - Zero Node built-ins (`node:*`), zero external imports outside `src/server/`.
 * - Zero `Array.prototype.sort` / `toSorted` calls.
 * - Byte-for-byte identical to official 1.13c MPQ post-load tables and `D2Game.dll`.
 * - Every hydration slot uses zero-boundary-safe guards so invoking over real 1.13c
 *   snapshots or `d2game-datatbls-113c.img.gz` performs 0 writes and 0 allocations.
 * - NEVER hydrates `0x6FDD908C` (`Fog!#10209`) or `0x6FDE3D00`.
 */

import { hasLoadedU32_113c } from '../common/fog-linker-113c.ts'
import type { Memory113c } from '../mem/sparse-memory.ts'
import { inflateBase64Bytes113c } from './item-datatbls-113c.ts'

export const CUBEMAIN_TXT_COUNT_113C = 151
export const CUBEMAIN_TXT_STRIDE_113C = 0x148
export const CUBEMAIN_TXT_PTR_VA_113C = 0x6fdf1464
export const CUBEMAIN_TXT_COUNT_VA_113C = 0x6fdf1468

export const NPC_TXT_COUNT_113C = 17
export const NPC_TXT_STRIDE_113C = 0x04c
export const NPC_TXT_PTR_VA_113C = 0x6fdf0880
export const NPC_TXT_COUNT_VA_113C = 0x6fdf0884

export const OBJECTS_TXT_COUNT_113C = 573
export const OBJECTS_TXT_STRIDE_113C = 0x1c0
export const OBJECTS_TXT_PTR_VA_113C = 0x6fdf0b94
export const OBJECTS_TXT_COUNT_VA_113C = 0x6fdf0b98

export const HIRELING_TXT_COUNT_113C = 120
export const HIRELING_TXT_STRIDE_113C = 0x118
export const HIRELING_TXT_PTR_VA_113C = 0x6fdf0078
export const HIRELING_TXT_COUNT_VA_113C = 0x6fdf007c
export const HIRELING_SUBTYPE_LUT_VA_113C = 0x6fdf0080
export const HIRELING_SUBTYPE_LUT_SLOTS_113C = 512

// Note: `D2Common:0x6FD8E900`/`0x6FD8E910` read `0x6FDF0B8C`/`0x6FDF0B90` (stride `0xB8`,
// `Shrines.bin`), while `D2Common:0x6FD8E960` reads `0x6FDF0B9C`/`0x6FDF0BA0` (stride `0x34`,
// `ObjGroup.bin`). Legacy TS identifiers in `datatbls-113c.ts` swapped the two names, but
// their slot VAs and strides match `D2Common.dll` verbatim.
export const SHRINES_TXT_COUNT_113C = 23
export const SHRINES_TXT_STRIDE_113C = 0x0b8
export const SHRINES_TXT_PTR_VA_113C = 0x6fdf0b8c
export const SHRINES_TXT_COUNT_VA_113C = 0x6fdf0b90

export const OBJGROUP_TXT_COUNT_113C = 133
export const OBJGROUP_TXT_STRIDE_113C = 0x034
export const OBJGROUP_TXT_PTR_VA_113C = 0x6fdf0b9c
export const OBJGROUP_TXT_COUNT_VA_113C = 0x6fdf0ba0

export const CHARTEMPLATE_TXT_COUNT_113C = 30
export const CHARTEMPLATE_TXT_STRIDE_113C = 0x0f0
export const CHARTEMPLATE_TXT_PTR_VA_113C = 0x6fdf13f8
export const CHARTEMPLATE_TXT_COUNT_VA_113C = 0x6fdf13fc
export const CHARTEMPLATE_LEVEL_START_LUT_VA_113C = 0x6fdefa60
export const CHARTEMPLATE_LEVEL_START_LUT_SLOTS_113C = 64

export const D2GAME_ITEM_SPELL_TABLE_VA_113C = 0x6fd27238
export const D2GAME_ITEM_SPELL_TABLE_SIZE_113C = 252
export const D2GAME_OBJ_OPERATE_TABLE_VA_113C = 0x6fd27bb8
export const D2GAME_OBJ_OPERATE_TABLE_SIZE_113C = 404
export const D2GAME_NPC_STATIC_FLAGS_VA_113C = 0x6fd27870
export const D2GAME_NPC_STATIC_FLAGS_SIZE_113C = 348
export const D2GAME_OBJ_TRAP_TABLE_VA_113C = 0x6fd27b8c
export const D2GAME_OBJ_TRAP_TABLE_SIZE_113C = 44
export const D2GAME_SHRINE_RDATA_TABLE_VA_113C = 0x6fd1a5f8
export const D2GAME_SHRINE_RDATA_TABLE_SIZE_113C = 288
export const D2GAME_SHRINE_EFFECT_TABLE_VA_113C = 0x6fd27d4c
export const D2GAME_SHRINE_EFFECT_TABLE_SIZE_113C = 260
export const D2GAME_ACT_CHEST_LEVEL_RANGE_VA_113C = 0x6fd1bd8c
export const D2GAME_ACT_CHEST_LEVEL_RANGE_SIZE_113C = 40
export const D2GAME_ACT_NPC_INTRO_IDS_VA_113C = 0x6fd2df90
export const D2GAME_ACT_NPC_INTRO_IDS_SIZE_113C = 112
export const D2GAME_QUEST_NPC_SPEECH_DATA_VA_113C = 0x6fd27e50
export const D2GAME_QUEST_NPC_SPEECH_DATA_SIZE_113C = 23968
export const D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_VA_113C = 0x6fd1fbe8
export const D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_SIZE_113C = 30288

export const D2COMMON_TIME_IAT_1_VA_113C = 0x6fdd91d4
export const D2COMMON_TIME_IAT_2_VA_113C = 0x6fdd91fc
export const D2COMMON_TIME_IAT_SENTINEL_113C = 0x00010000

const CUBEMAIN_BIN_B64_113C =
  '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'

const NPC_BIN_B64_113C =
  'm8zAwODAAiSYGBgagBSICQOzmJE4LNjZHcIMDAalDAw7OoDqgfwDzNQxawpMjgpmnUIzi5NEswTU' +
  'EWZtpKJZx6lo1iYqmvUXzSxBEs2aYYUw6x8VzfpPRbP+UNGsqYyoZmmSaJaCH8IsRmqaBTSDgQPV' +
  'LGVks5iQ9LNgslckIsxioKJZ/xmpZxYTFd0FAA=='

const OBJECTS_BIN_B64_113C =
  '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' +
  '+1+MHDpGAGHb7zBi+z1p/HJW/0vC+f1/'

const HIRELING_BIN_B64_113C =
  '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' +
  'L0WfB6jPG6sh+dFc5vJf'

const SHRINES_BIN_B64_113C =
  '1Za9DcJADIV9PyEkQAiBUFAxQ9ZgCUAUFAzDSJQpGYYBsI2RkCJBh+5Zei58zSfr+WwiopNJwrvj' +
  '5XCmL/Hr/T/h4LijMntWz7q6VzXzqXN75Q5w3EG5I6tjPdy7nH6/xSMZHHdQ7pHNpGDvCwSfRO11' +
  'bv7ugbjHnEU7q9QVTr8LQO4N5xKQe8t5Asjdcp7aziSguZS/b/axK5G4K/sDJW4NcwcM7rnty878' +
  'TSDc9WCNps7tlHsxOFvS55YbtgHst9ywS/P2Pcfpt/hkBdhv8UlrN3gJNpdrUO4n'

const OBJGROUP_BIN_B64_113C =
  '7ZhrbFRFFIDvLKWFTWkrXGgXoWGX8AdRSBNQBCIhAaO1sj/k4Q8TTfyBEn+Y8MMECgQRDPKWaILB' +
  'RETeL02URxEIiSKgUuShf8SgKBAwyFPBmPjN3rm7Q7m7M3NDSCA9yddpZs+559wzZ87Mrue5yxB4' +
  'FB6DoRGf1yNyTCHh3CxYZfHsRjUK4XkdGctL6A4aFIwNDdGxedGx5cZ+/Xrm52rxVQcp6CmK+wvf' +
  'R6rMg27840N3Gxt0OjD2KvE+zc0qB6nCXBN8YpG3MAcylDBvf8EluHxb3oIs+FLUXIXh+SPV+LI2' +
  '18Fg0xxh02RZY6GNiBmb9POcyl2Z5ZrG8TMWBiv7KMlms7kxnU7n52Y75kA+fDzDHJgLb8N78D5s' +
  'hE2aTSXSBZHxjIPVmu6oIkGGdSCEd1dEupkSow7Ga+9USjKZTN5mAkyEZbAU3o3oVW33wsMYPiLc' +
  '9txVuA6n4EFh1xPvlpQZPn8joq7jLOqsGHW9nKGqRK5Vu76lx78D82GxocenGgqpXqDsXPwkDTVQ' +
  'H5G3z2CDo5+FsKjEOoXvk05n8nMfwGbYYrDJaH0nzj79HLbBDtgJLRb7J46fXerZ0kcr1Aizn+2w' +
  'G/bAV7AW1kc8v0aKH/i5CNcc1+emZ1cH+vv/CmfgLFyAG56h98JJ1T/OwWQmpsA0cUtsuSSE7xOe' +
  'sdNhBswscRfTl+cFeBFegqkwzSK2chGcoxXQCTqL4GxtanOeVQZSJZSuq03bOqi2qIM30ZkNb8Ec' +
  'mCvufI2GfXSrV+hZj8MwGA4jhPKD+H4yJ9LmNVgDD/H5AMt7SPj8rYa9nUxm83PyPA3vsLUl7rF6' +
  'Dg7Bt/CdwY+etbAftDrY7Idv4AB8Dwc9c2yjRbCn5d7uIYIzanuxvV1T/P5lEr2/hXVnqh39rB+D' +
  '4yeL11tSf59XHO8U8tnSxyTGV0XEXqgJ/FTW+X5deO9F51kYC1lh1w+krFM5kD7GiOJGSTUl1/+I' +
  '0j/l2ftxPRfiSDrGuf0UNk9DIzxjmbcn0BsJA2Xv8ez29gT+THSoAynyDHgdZsDMqNgabr9bPu+5' +
  '56Bd2qVd7k9ZQt9Y6vg960P0t8k7G2yw7Ikr0FsFa2Ed/GxxF9uMzhb4GnolPO8LC5u96HwEu2EP' +
  '7LOwWYnOx445WI3+Gkeb9TH8tMi7L3wp7O9Vh9H9wcKPfgK3on/EMbaj6B+D43ACfrTI9S/o/GTh' +
  'J9VYmLuG/nW4Ku++8KmFn43oXIRLDnk7j+4Fxxz8GeNO8Q82N+Am/Gv5m9B/8rtSwhyb/huxSLjH' +
  'VoZNRyhPBHt2pUWuf0PntGPefkf/DzgDlfjqAlWJNn7qc36qq9Xl8iy6V+Bvw5rqP6VdtlwfLTSv' +
  'IuFu0xmbZMItB+G+btH6oinXD+CjK3QDH7onzDY90Km1iM3XYuuNfh8Lm759C3OyR6dV7QyA/iVi' +
  'q74Hzsb/AQ=='

const CHARTEMPLATE_BIN_B64_113C =
  '7dfPS8MwFAfw16Ui7eXRrW7LHCXQ1ZWdhic9eHF/ww7e7I8hihva1m1/vlmReBHaQzrSmgchEHL5' +
  'kIS873p3yF6LYrODP4vAkA2GVzNI07RcuITqIjX25PGBmQZA9LlnF3xeMsZO603P6yrv9RSpEwqv' +
  'Lcv7kZXeczlre0fMGQ0C6d63aK+g1yBgeyHejYV3xkdQw2tUnW9etMI7r3F2Zp373BLvTae9PQLO' +
  'xHduJ8K7kuRNXzLt1d4zewmBqYuL/kp4n2X9v8m29MZfiUL9xsmL7mL8641kefNUUS/FoH8vvLG0' +
  'fjJT0GsSCF3eT86FV1a9R0cF3y/3+rQZ7899/i/ebZSomBcscCm6+CDdq2ge1N5Oew2L5wXP9gL5' +
  'XjXzkfZ22tuzACn/kBbSvYrmI+3ttJdYQBF9fGrg/SqZj7S3017TAh9taj9K90bHjYr5SHtb7v0G'

const ITEM_SPELL_TABLE_B64_113C =
  'Y2CAgAvnz+QfuHUmH8QO+AKhD7yF0A6vIPSFZxC64DNU/iaEVjgFlX8C5d+H0A/uQejBCOSBGAA='

const OBJ_OPERATE_TABLE_B64_113C =
  'tU+7agJREL2fIPkCP8FPuJ9gL8Ii9mcra39AskVs1kBWo0g6MQQCStwi4Y7FvZnKPIootklwi7SC' +
  'B0utM3CY4cy558w1xhi7E5hPgf4IbCGYvAniDmd2vRMUTUF+KWin5Grk2MvUFkrtXJCNOb8LNlNq' +
  'CFvnHATJK/etANsg7sk/0edKYb6431B7rUgulog+6LfiDSdVzQKSQUDcD8wOiGZ811VENwrr6bUW' +
  'lJijjx7FH/2/BZWFh+0r2i8eJSJ75m6kyIfMutVjRs5803OYpA4RkSmxdah6cr/8T8chXjskKwez' +
  'J//gz277zzoA'

const NPC_STATIC_FLAGS_B64_113C =
  'Lc/JEQIhFITh7pk5zJiJZSgG41nDcCtLg3AJwu1oLOrF9QE/HL5qeDxgLskxpypjnbO0JM/IG3LP' +
  'xa3Kxg73CVuHrHTFM/s3vOART9SNXfIEO+65U/dIVtIL32k5/OAXf1mrdal7pvo6/uPiCFeY7nZt' +
  'LbDPuSHvSD3dOK+5if4uVuQ6VNhhi4PgDw=='

const OBJ_TRAP_TABLE_B64_113C =
  'Y2BgYJiw40R+AxAXAHECEDPsh/BB9IMlEMwFVAcA'

const SHRINE_RDATA_TABLE_B64_113C =
  'Y2BgYPgPBAwgMOdEPoy9YAaCnYDEZkBiL5iOYG9YfSJ/NZBuAOIHayDijVBxdSDdDGVrA+kWKFsT' +
  'SDdB2bpAuhVkF5DNDaTboOLSQLodiA2AZi4C0h1Q8VAg3QnEBchu2IlgG2xBcvNJJDfvQLAbjiKp' +
  'OYTERgoTAA=='

const SHRINE_EFFECT_TABLE_B64_113C =
  'k2BgYDCYfiI/BUgz4mAzAbEAkM0KFQexuZDY/FD2h2kINSA2FxIbpuYCkpoLSGouIKnZgKRmA5Ka' +
  'DUhqCqYh3ImNDXJzAJDNDBUHsdmQ2DAzRYEYAA=='

const ACT_CHEST_LEVEL_RANGE_B64_113C =
  'Y2JgYFAFYk0g9gRiHyBOA+IMIM4B4lwg7gBiAA=='

const ACT_NPC_INTRO_IDS_B64_113C =
  'Dcy5FUBQFEXRR/SVol6WgCIMRZhCtZCZdrDXudGtI6KloaKjyCJ6HRiZ2Fk52JhZOLm4eXj5SD5K' +
  'Uu6Pzw79AQ=='

const QUEST_NPC_SPEECH_DATA_B64_113C =
  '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' +
  '6US58g8='

const QUEST_NPC_SPEECH_DATA_LOWER_B64_113C =
  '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'


interface DecodedPhase2dBinTables113c {
  readonly cubeMain: Uint8Array
  readonly npc: Uint8Array
  readonly objects: Uint8Array
  readonly hireling: Uint8Array
  readonly shrines: Uint8Array
  readonly objGroup: Uint8Array
  readonly charTemplate: Uint8Array
}

interface DecodedPhase2dStaticTables113c {
  readonly itemSpellTable: Uint8Array
  readonly objOperateTable: Uint8Array
  readonly npcStaticFlags: Uint8Array
  readonly objTrapTable: Uint8Array
  readonly shrineRdataTable: Uint8Array
  readonly shrineEffectTable: Uint8Array
  readonly actChestLevelRange: Uint8Array
  readonly actNpcIntroIds: Uint8Array
  readonly questNpcSpeechData: Uint8Array
  readonly questNpcSpeechDataLower: Uint8Array
}

let cachedPhase2dBinTables113c: DecodedPhase2dBinTables113c | null = null
let cachedPhase2dStaticTables113c: DecodedPhase2dStaticTables113c | null = null

function getDecodedPhase2dBinTables113c(): DecodedPhase2dBinTables113c {
  if (cachedPhase2dBinTables113c !== null) return cachedPhase2dBinTables113c
  cachedPhase2dBinTables113c = {
    cubeMain: inflateBase64Bytes113c(
      CUBEMAIN_BIN_B64_113C,
      CUBEMAIN_TXT_COUNT_113C * CUBEMAIN_TXT_STRIDE_113C,
    ),
    npc: inflateBase64Bytes113c(
      NPC_BIN_B64_113C,
      NPC_TXT_COUNT_113C * NPC_TXT_STRIDE_113C,
    ),
    objects: inflateBase64Bytes113c(
      OBJECTS_BIN_B64_113C,
      OBJECTS_TXT_COUNT_113C * OBJECTS_TXT_STRIDE_113C,
    ),
    hireling: inflateBase64Bytes113c(
      HIRELING_BIN_B64_113C,
      HIRELING_TXT_COUNT_113C * HIRELING_TXT_STRIDE_113C,
    ),
    shrines: inflateBase64Bytes113c(
      SHRINES_BIN_B64_113C,
      SHRINES_TXT_COUNT_113C * SHRINES_TXT_STRIDE_113C,
    ),
    objGroup: inflateBase64Bytes113c(
      OBJGROUP_BIN_B64_113C,
      OBJGROUP_TXT_COUNT_113C * OBJGROUP_TXT_STRIDE_113C,
    ),
    charTemplate: inflateBase64Bytes113c(
      CHARTEMPLATE_BIN_B64_113C,
      CHARTEMPLATE_TXT_COUNT_113C * CHARTEMPLATE_TXT_STRIDE_113C,
    ),
  }
  return cachedPhase2dBinTables113c
}

function getDecodedPhase2dStaticTables113c(): DecodedPhase2dStaticTables113c {
  if (cachedPhase2dStaticTables113c !== null) return cachedPhase2dStaticTables113c
  cachedPhase2dStaticTables113c = {
    itemSpellTable: inflateBase64Bytes113c(
      ITEM_SPELL_TABLE_B64_113C,
      D2GAME_ITEM_SPELL_TABLE_SIZE_113C,
    ),
    objOperateTable: inflateBase64Bytes113c(
      OBJ_OPERATE_TABLE_B64_113C,
      D2GAME_OBJ_OPERATE_TABLE_SIZE_113C,
    ),
    npcStaticFlags: inflateBase64Bytes113c(
      NPC_STATIC_FLAGS_B64_113C,
      D2GAME_NPC_STATIC_FLAGS_SIZE_113C,
    ),
    objTrapTable: inflateBase64Bytes113c(
      OBJ_TRAP_TABLE_B64_113C,
      D2GAME_OBJ_TRAP_TABLE_SIZE_113C,
    ),
    shrineRdataTable: inflateBase64Bytes113c(
      SHRINE_RDATA_TABLE_B64_113C,
      D2GAME_SHRINE_RDATA_TABLE_SIZE_113C,
    ),
    shrineEffectTable: inflateBase64Bytes113c(
      SHRINE_EFFECT_TABLE_B64_113C,
      D2GAME_SHRINE_EFFECT_TABLE_SIZE_113C,
    ),
    actChestLevelRange: inflateBase64Bytes113c(
      ACT_CHEST_LEVEL_RANGE_B64_113C,
      D2GAME_ACT_CHEST_LEVEL_RANGE_SIZE_113C,
    ),
    actNpcIntroIds: inflateBase64Bytes113c(
      ACT_NPC_INTRO_IDS_B64_113C,
      D2GAME_ACT_NPC_INTRO_IDS_SIZE_113C,
    ),
    questNpcSpeechData: inflateBase64Bytes113c(
      QUEST_NPC_SPEECH_DATA_B64_113C,
      D2GAME_QUEST_NPC_SPEECH_DATA_SIZE_113C,
    ),
    questNpcSpeechDataLower: inflateBase64Bytes113c(
      QUEST_NPC_SPEECH_DATA_LOWER_B64_113C,
      D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_SIZE_113C,
    ),
  }
  return cachedPhase2dStaticTables113c
}

function readU32IfLoaded113c(m: Memory113c, va: number): number {
  const addr = va >>> 0
  return hasLoadedU32_113c(m, addr) ? (m.u32(addr) >>> 0) : 0
}

function writeBytes113c(m: Memory113c, baseVa: number, bytes: Uint8Array): void {
  const base = baseVa >>> 0
  const len = bytes.length
  const fullDwords = len >>> 2
  const dv = new DataView(bytes.buffer, bytes.byteOffset, len)
  for (let i = 0; i < fullDwords; i++) {
    m.setU32((base + (i << 2)) >>> 0, dv.getUint32(i << 2, true))
  }
  for (let i = fullDwords << 2; i < len; i++) {
    m.setU8((base + i) >>> 0, bytes[i]!)
  }
}

function allocAndLoadBytes113c(m: Memory113c, bytes: Uint8Array): number {
  const ptr = m.alloc(bytes.length) >>> 0
  writeBytes113c(m, ptr, bytes)
  return ptr
}

/**
 * Ensures the full 573 × `0x1C0` post-load `Objects.bin` table is hydrated at
 * `0x6FDF0B94` / `0x6FDF0B98`, automatically upgrading any sparse 7-field stub (where
 * Stash `#267` `bOperateFn (+0x1B3)` is `0`) while performing strictly `0` writes and `0`
 * allocations on real 1.13c snapshots and `d2game-datatbls-113c.img.gz`.
 */
export function ensureFullObjectsTxtTable113c(m: Memory113c): number {
  const pObjs = readU32IfLoaded113c(m, OBJECTS_TXT_PTR_VA_113C)
  const nObjs = readU32IfLoaded113c(m, OBJECTS_TXT_COUNT_VA_113C)
  const stashRecVa = (pObjs + 267 * OBJECTS_TXT_STRIDE_113C) >>> 0
  if (
    pObjs !== 0 &&
    nObjs >= OBJECTS_TXT_COUNT_113C &&
    hasLoadedU32_113c(m, pObjs) &&
    hasLoadedU32_113c(m, (stashRecVa + 0x1b0) >>> 0) &&
    m.u8((stashRecVa + 0x1b3) >>> 0) !== 0
  ) {
    return pObjs
  }
  const t = getDecodedPhase2dBinTables113c()
  const pNew = allocAndLoadBytes113c(m, t.objects)
  m.setU32(OBJECTS_TXT_PTR_VA_113C, pNew)
  m.setU32(OBJECTS_TXT_COUNT_VA_113C, OBJECTS_TXT_COUNT_113C)
  return pNew
}

/**
 * Hydrates all 7 Phase 2D compiled `.bin` tables (`CubeMain`, `Npc`, full post-load `Objects`,
 * `Hireling`, `Shrines`, `ObjGroup`, `CharTemplate`) into `m`.
 *
 * Strictly preserves any table already hydrated by a snapshot (`{ writes: 0, allocs: 0 }` over
 * all 42 real snapshots and `d2game-datatbls-113c.img.gz`).
 */
export function hydratePhase2dBinTablesIntoMemory113c(m: Memory113c): void {
  const t = getDecodedPhase2dBinTables113c()

  // 1. `CubeMain.bin` (`0x6FDF1464` ptr, `0x6FDF1468` cnt = 151, stride 0x148)
  if (
    readU32IfLoaded113c(m, CUBEMAIN_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, CUBEMAIN_TXT_COUNT_VA_113C) < CUBEMAIN_TXT_COUNT_113C
  ) {
    const pCubeMain = allocAndLoadBytes113c(m, t.cubeMain)
    m.setU32(CUBEMAIN_TXT_PTR_VA_113C, pCubeMain)
    m.setU32(CUBEMAIN_TXT_COUNT_VA_113C, CUBEMAIN_TXT_COUNT_113C)
  }

  // 2. `Npc.bin` (`0x6FDF0880` ptr, `0x6FDF0884` cnt = 17, stride 0x04C)
  if (
    readU32IfLoaded113c(m, NPC_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, NPC_TXT_COUNT_VA_113C) < NPC_TXT_COUNT_113C
  ) {
    const pNpc = allocAndLoadBytes113c(m, t.npc)
    m.setU32(NPC_TXT_PTR_VA_113C, pNpc)
    m.setU32(NPC_TXT_COUNT_VA_113C, NPC_TXT_COUNT_113C)
  }

  // 3. Full post-load `Objects.bin` (`0x6FDF0B94` ptr, `0x6FDF0B98` cnt = 573, stride 0x1C0)
  ensureFullObjectsTxtTable113c(m)

  // 4. `Hireling.bin` (`0x6FDF0078` ptr, `0x6FDF007C` cnt = 120, stride 0x118) +
  //    `nHirelingSubTypeStartIndices[2][256]` LUT at `0x6FDF0080..0x6FDF0880` (`D2Common:0x6FDA971D..0x6FDA9825`).
  if (
    readU32IfLoaded113c(m, HIRELING_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, HIRELING_TXT_COUNT_VA_113C) < HIRELING_TXT_COUNT_113C
  ) {
    const pHireling = allocAndLoadBytes113c(m, t.hireling)
    m.setU32(HIRELING_TXT_PTR_VA_113C, pHireling)
    m.setU32(HIRELING_TXT_COUNT_VA_113C, HIRELING_TXT_COUNT_113C)
    for (let i = 0; i < HIRELING_SUBTYPE_LUT_SLOTS_113C; i++) {
      m.setU32((HIRELING_SUBTYPE_LUT_VA_113C + i * 4) >>> 0, 0xffffffff)
    }
    for (let i = 0; i < HIRELING_TXT_COUNT_113C; i++) {
      const pRec = (pHireling + Math.imul(i, HIRELING_TXT_STRIDE_113C)) >>> 0
      const dwSubTypeId = m.u32((pRec + 0x04) >>> 0) | 0
      if (dwSubTypeId >= 0 && dwSubTypeId < 0x100) {
        const isExp = m.u16(pRec) >= 0x64 ? 1 : 0
        const lutAddr = (HIRELING_SUBTYPE_LUT_VA_113C + (((isExp << 8) + dwSubTypeId) << 2)) >>> 0
        if ((m.u32(lutAddr) | 0) < 0) {
          m.setU32(lutAddr, i >>> 0)
        }
      }
    }
  }

  // 5. `Shrines.bin` (`0x6FDF0B8C` ptr, `0x6FDF0B90` cnt = 23, stride 0x0B8)
  if (
    readU32IfLoaded113c(m, SHRINES_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, SHRINES_TXT_COUNT_VA_113C) < SHRINES_TXT_COUNT_113C
  ) {
    const pShrines = allocAndLoadBytes113c(m, t.shrines)
    m.setU32(SHRINES_TXT_PTR_VA_113C, pShrines)
    m.setU32(SHRINES_TXT_COUNT_VA_113C, SHRINES_TXT_COUNT_113C)
  }

  // 6. `ObjGroup.bin` (`0x6FDF0B9C` ptr, `0x6FDF0BA0` cnt = 133, stride 0x034)
  if (
    readU32IfLoaded113c(m, OBJGROUP_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, OBJGROUP_TXT_COUNT_VA_113C) < OBJGROUP_TXT_COUNT_113C
  ) {
    const pObjGroup = allocAndLoadBytes113c(m, t.objGroup)
    m.setU32(OBJGROUP_TXT_PTR_VA_113C, pObjGroup)
    m.setU32(OBJGROUP_TXT_COUNT_VA_113C, OBJGROUP_TXT_COUNT_113C)
  }

  // 7. `CharTemplate.bin` (`0x6FDF13F8` ptr, `0x6FDF13FC` cnt = 30, stride 0x0F0) +
  //    `gCharTemplateLevelStart[64]` LUT at `0x6FDEFA60..0x6FDEFB5F` (`D2Common:0x6FDCFEE0`).
  if (
    readU32IfLoaded113c(m, CHARTEMPLATE_TXT_PTR_VA_113C) === 0 ||
    readU32IfLoaded113c(m, CHARTEMPLATE_TXT_COUNT_VA_113C) < CHARTEMPLATE_TXT_COUNT_113C
  ) {
    const pCharTemplate = allocAndLoadBytes113c(m, t.charTemplate)
    m.setU32(CHARTEMPLATE_TXT_PTR_VA_113C, pCharTemplate)
    m.setU32(CHARTEMPLATE_TXT_COUNT_VA_113C, CHARTEMPLATE_TXT_COUNT_113C)
    for (let i = 0; i < CHARTEMPLATE_LEVEL_START_LUT_SLOTS_113C; i++) {
      m.setU32((CHARTEMPLATE_LEVEL_START_LUT_VA_113C + i * 4) >>> 0, 0)
    }
    let prevLevel = 0
    for (let i = 0; i < CHARTEMPLATE_TXT_COUNT_113C; i++) {
      const lvl = m.u8(
        (pCharTemplate + Math.imul(i, CHARTEMPLATE_TXT_STRIDE_113C) + 0x1f) >>> 0,
      )
      if (lvl > prevLevel && lvl < CHARTEMPLATE_LEVEL_START_LUT_SLOTS_113C) {
        m.setU32((CHARTEMPLATE_LEVEL_START_LUT_VA_113C + (lvl << 2)) >>> 0, i >>> 0)
        prevLevel = lvl
      }
    }
  }
}

const PHASE2D_SINGLE_BSS_VAS_113C: readonly number[] = [
  0x6fd31c00,
  0x6fd31c08,
  0x6fd31c14,
  0x6fd31c18,
  0x6fd31c24,
  0x6fd31c38,
  0x6fd31f98,
  0x6fdf1470,
  0x6fdf1474,
  0x6fdf1478,
]

/**
 * Hydrates all 10 `D2Game.dll` PE static tables (8 core tables + both quest NPC speech `.data`
 * slices: `0x6FD1FBE8..0x6FD27237` Acts 2–4 & `0x6FD27E50..0x6FD2DBEF` Acts 1 & 5), 10 `.bss`
 * global ranges, and 2 `D2Common.dll` time IATs using provably zero-boundary-safe guards
 * (`{ writes: 0, allocs: 0 }` on all 42 real snapshots and `d2game-datatbls-113c.img.gz`).
 *
 * NEVER touches `0x6FDD908C` (`Fog!#10209`) or `0x6FDE3D00`.
 */
export function hydratePhase2dStaticTablesAndBss113c(m: Memory113c): void {
  const s = getDecodedPhase2dStaticTables113c()

  // 1. `gItemSpellTable` (`0x6FD27238..0x6FD27334`, 252 B; zero start `0x6FD27238 = 0`,
  //    first non-zero `0x6FD27240 = 0x6FCCCFD0`, end `0x6FD27330 = 0x0000001F`).
  if (
    !hasLoadedU32_113c(m, 0x6fd27238) ||
    !hasLoadedU32_113c(m, 0x6fd27240) ||
    m.u32(0x6fd27240) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27330) ||
    m.u32(0x6fd27330) === 0
  ) {
    writeBytes113c(m, D2GAME_ITEM_SPELL_TABLE_VA_113C, s.itemSpellTable)
  }

  // 2. `gObjOperateTable` (`0x6FD27BB8..0x6FD27D4C`, 404 B; zero start `0x6FD27BB8 = 0`,
  //    zero end `0x6FD27D48 = 0`, first non-zero `0x6FD27BBC = 0x6FC8EF40`,
  //    last non-zero `0x6FD27CDC = 0x6FCDB550`).
  if (
    !hasLoadedU32_113c(m, 0x6fd27bb8) ||
    !hasLoadedU32_113c(m, 0x6fd27bbc) ||
    m.u32(0x6fd27bbc) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27cdc) ||
    m.u32(0x6fd27cdc) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27d48)
  ) {
    writeBytes113c(m, D2GAME_OBJ_OPERATE_TABLE_VA_113C, s.objOperateTable)
  }

  // 3. `gNpcStaticFlags` (`0x6FD27870..0x6FD279CC`, 348 B; non-zero start `0x94`, end `0x2B`).
  if (
    !hasLoadedU32_113c(m, 0x6fd27870) ||
    m.u32(0x6fd27870) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd279c8) ||
    m.u32(0x6fd279c8) === 0
  ) {
    writeBytes113c(m, D2GAME_NPC_STATIC_FLAGS_VA_113C, s.npcStaticFlags)
  }

  // 4. `gObjTrapTable` (`0x6FD27B8C..0x6FD27BB8`, 44 B; zero start `0x6FD27B8C = 0`,
  //    first non-zero `0x6FD27B90 = 0x6FC8B890`, end `0x6FD27BB4 = 0x0A`).
  if (
    !hasLoadedU32_113c(m, 0x6fd27b8c) ||
    !hasLoadedU32_113c(m, 0x6fd27b90) ||
    m.u32(0x6fd27b90) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27bb4) ||
    m.u32(0x6fd27bb4) === 0
  ) {
    writeBytes113c(m, D2GAME_OBJ_TRAP_TABLE_VA_113C, s.objTrapTable)
  }

  // 5. `gShrineRdataTable` (`0x6FD1A5F8..0x6FD1A718`, 288 B; zero start `0x6FD1A5F8 = 0`,
  //    zero end `0x6FD1A714 = 0`, first non-zero `0x6FD1A5FC = 0xFFFFFFFF`,
  //    last non-zero `0x6FD1A710 = 0xFFFFFFFF`).
  if (
    !hasLoadedU32_113c(m, 0x6fd1a5f8) ||
    !hasLoadedU32_113c(m, 0x6fd1a5fc) ||
    m.u32(0x6fd1a5fc) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1a710) ||
    m.u32(0x6fd1a710) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1a714)
  ) {
    writeBytes113c(m, D2GAME_SHRINE_RDATA_TABLE_VA_113C, s.shrineRdataTable)
  }

  // 6. `gShrineEffectTable` (`0x6FD27D4C..0x6FD27E50`, 260 B; non-zero start `0x18`, end `0x15`).
  if (
    !hasLoadedU32_113c(m, 0x6fd27d4c) ||
    m.u32(0x6fd27d4c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27e4c) ||
    m.u32(0x6fd27e4c) === 0
  ) {
    writeBytes113c(m, D2GAME_SHRINE_EFFECT_TABLE_VA_113C, s.shrineEffectTable)
  }

  // 7. `gActChestLevelRange` (`0x6FD1BD8C..0x6FD1BDB4`, 40 B; non-zero start `0x02`, end `0x88`).
  if (
    !hasLoadedU32_113c(m, 0x6fd1bd8c) ||
    m.u32(0x6fd1bd8c) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd1bdb0) ||
    m.u32(0x6fd1bdb0) === 0
  ) {
    writeBytes113c(m, D2GAME_ACT_CHEST_LEVEL_RANGE_VA_113C, s.actChestLevelRange)
  }

  // 8. `gActNpcIntroIds` (`0x6FD2DF90..0x6FD2E000`, 112 B; non-zero start `0x94`, end `0x200`).
  if (
    !hasLoadedU32_113c(m, 0x6fd2df90) ||
    m.u32(0x6fd2df90) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2dffc) ||
    m.u32(0x6fd2dffc) === 0
  ) {
    writeBytes113c(m, D2GAME_ACT_NPC_INTRO_IDS_VA_113C, s.actNpcIntroIds)
  }

  // 9. `gQuestNpcSpeechData` (`0x6FD27E50..0x6FD2DBEF`, 23,968 B, Acts 1 & 5; non-zero start
  //    `0x6FD27E50 = 0xFFFFFFFF`, last non-zero `0x6FD2DBE8 = 0x00000001`,
  //    zero end `0x6FD2DBEC = 0` guarded strictly with `hasLoadedU32_113c` ONLY).
  if (
    !hasLoadedU32_113c(m, 0x6fd27e50) ||
    m.u32(0x6fd27e50) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2dbe8) ||
    m.u32(0x6fd2dbe8) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd2dbec)
  ) {
    writeBytes113c(m, D2GAME_QUEST_NPC_SPEECH_DATA_VA_113C, s.questNpcSpeechData)
  }

  // 10. `gQuestNpcSpeechDataLower` (`0x6FD1FBE8..0x6FD27237`, 30,288 B, Acts 2–4; non-zero start
  //     `0x6FD1FBE8 = 0x00000129`, last non-zero `0x6FD27178 = 0x00000002`,
  //     zero end `0x6FD27234 = 0` guarded strictly with `hasLoadedU32_113c` ONLY).
  if (
    !hasLoadedU32_113c(m, 0x6fd1fbe8) ||
    m.u32(0x6fd1fbe8) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27178) ||
    m.u32(0x6fd27178) === 0 ||
    !hasLoadedU32_113c(m, 0x6fd27234)
  ) {
    writeBytes113c(m, D2GAME_QUEST_NPC_SPEECH_DATA_LOWER_VA_113C, s.questNpcSpeechDataLower)
  }

  // 11. `.bss` global ranges (guard STRICTLY `!hasLoadedU32_113c(m, va)` — NEVER `=== 0`!)
  for (let i = 0; i < PHASE2D_SINGLE_BSS_VAS_113C.length; i++) {
    const va = PHASE2D_SINGLE_BSS_VAS_113C[i]! >>> 0
    if (!hasLoadedU32_113c(m, va)) {
      m.setU32(va, 0)
    }
  }
  for (let va = 0x6fd31fa0; va < 0x6fd321a0; va = (va + 4) >>> 0) {
    if (!hasLoadedU32_113c(m, va)) {
      m.setU32(va, 0)
    }
  }
  for (let va = 0x6fd303b8; va < 0x6fd30bb8; va = (va + 4) >>> 0) {
    if (!hasLoadedU32_113c(m, va)) {
      m.setU32(va, 0)
    }
  }

  // 12. `D2Common.dll` time IATs (guard STRICTLY `!hasLoadedU32_113c` ONLY — NEVER `=== 0`!)
  if (!hasLoadedU32_113c(m, D2COMMON_TIME_IAT_1_VA_113C)) {
    m.setU32(D2COMMON_TIME_IAT_1_VA_113C, D2COMMON_TIME_IAT_SENTINEL_113C)
  }
  if (!hasLoadedU32_113c(m, D2COMMON_TIME_IAT_2_VA_113C)) {
    m.setU32(D2COMMON_TIME_IAT_2_VA_113C, D2COMMON_TIME_IAT_SENTINEL_113C)
  }
}

const OBJECTS_SUBCLASS_OFF_113C = 0x167
const OBJECTS_OPERATE_FN_OFF_113C = 0x1b3
const OBJECTS_SUBCLASS_WAYPOINT_BIT_113C = 0x40
const OBJECTS_OPERATE_FN_WAYPOINT_113C = 23

/**
 * Returns `true` iff `classId` is an official 1.13c waypoint object according to compiled
 * `Objects.bin` (`bOperateFn (+0x1B3) === 23` and `(bSubClass (+0x167) & 0x40) !== 0`).
 */
export function isWaypointObjectClassId113c(classId: number): boolean {
  if (!Number.isInteger(classId) || classId < 0 || classId >= OBJECTS_TXT_COUNT_113C) {
    return false
  }
  const objs = getDecodedPhase2dBinTables113c().objects
  const recOff = classId * OBJECTS_TXT_STRIDE_113C
  return (
    objs[recOff + OBJECTS_OPERATE_FN_OFF_113C] === OBJECTS_OPERATE_FN_WAYPOINT_113C &&
    ((objs[recOff + OBJECTS_SUBCLASS_OFF_113C]! & OBJECTS_SUBCLASS_WAYPOINT_BIT_113C) !== 0)
  )
}

/**
 * Returns `true` iff `classId` is a waypoint object in the live hydrated `Objects.bin` table in `m`
 * (`0x6FDF0B94` / `0x6FDF0B98`). Throws if `Objects.bin` is not hydrated in `m`.
 */
export function isWaypointObjectClassIdInMem113c(m: Memory113c, classId: number): boolean {
  if (!Number.isInteger(classId) || classId < 0) {
    return false
  }
  const pObjs = readU32IfLoaded113c(m, OBJECTS_TXT_PTR_VA_113C)
  const nObjs = readU32IfLoaded113c(m, OBJECTS_TXT_COUNT_VA_113C)
  if (pObjs === 0 || nObjs === 0) {
    throw new Error('Objects.bin is not hydrated in kernel memory (0x6FDF0B94/0x6FDF0B98)')
  }
  if (classId >= nObjs) {
    return false
  }
  const recVa = (pObjs + classId * OBJECTS_TXT_STRIDE_113C) >>> 0
  const operateFn = m.u8((recVa + OBJECTS_OPERATE_FN_OFF_113C) >>> 0)
  const subClass = m.u8((recVa + OBJECTS_SUBCLASS_OFF_113C) >>> 0)
  return (
    operateFn === OBJECTS_OPERATE_FN_WAYPOINT_113C &&
    ((subClass & OBJECTS_SUBCLASS_WAYPOINT_BIT_113C) !== 0)
  )
}
