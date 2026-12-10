/**
 * `#2090` (`[K9]`) `.d2s` `0x7701` NPC intro flags load (`D2Game:0x6FD0B440`) and live export
 * (`D2Game:0x6FD0B610`) round-trip (`kb/save/d2game-save-load-order-and-quest-join-113c.md` §6,
 * `kb/save/d2s-load-time-normalisation-113c.md` §5/§6).
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { QUESTS_SetNpcIntroFlags_6FC54D00_113c } from '../../../src/d2kern-113c/game/k2-laneK-0x6fc5-w1-113c.ts'
import {
  QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c,
  QUESTS_SetPlayerNpcIntroFlag_6FC895F0_113c,
} from '../../../src/d2kern-113c/game/k2-w2b2-113c.ts'
import { PLAYER_AllocPlayerDataQuestBitBuffers_6FC576F0_113c } from '../../../src/d2kern-113c/game/k2-w4b2-113c.ts'
import { PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c } from '../../../src/d2kern-113c/game/k2-w5b9-113c.ts'
import {
  PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c,
  PLAYERSAVE_PLR_INTRO_ERR_113C,
  PLAYERSAVE_PLR_INTRO_MAGIC_113C,
  PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C,
} from '../../../src/d2kern-113c/game/playersave-load-113c.ts'
import {
  D2GameStrc_SIZE,
  D2PlayerDataStrc_SIZE,
  D2UnitStrc,
  D2UnitStrc_SIZE,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import {
  createDefaultNpcIntroData,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sChecksum,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  replayPlayRecording113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { BotDriver } from '../../../tools/oracle/bot/bot-driver.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SH = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HAS_ORACLE_DLL_TOOLCHAIN =
  isOracleToolchainAvailable113c() && existsSync(RUN_HEADLESS_SH) && existsSync(TILES_PACK_DIR)

const D2S_NPC_INTRO_OFFSET = 0x2c9
const NPC_AKARA_CLASS_ID = 148
const NPC_WARRIV_CLASS_ID = 155
const NPC_MALAH_CLASS_ID = 0x201 // 513 -> bit 31 (byte +0x07 bit 7 = 0x80)
const AKARA_INTRO_MSG_IDS = new Set([0x000b, 0x000c])

let cachedResolverPromise: Promise<LocalAreaBootstrapResolver> | null = null
function getSharedResolver(): Promise<LocalAreaBootstrapResolver> {
  if (cachedResolverPromise === null) {
    cachedResolverPromise = loadMapServiceFromDir(TILES_PACK_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedResolverPromise
}

function readSave(name: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(SAVES_DIR, name)))
}

/** Builds a valid 52-byte `0x7701` section with distinct deterministic non-zero bytes in all 6x8B groups. */
function makePatternNpcIntroSection(): Uint8Array {
  const sec = createDefaultNpcIntroData()
  for (let i = 4; i < 52; i++) {
    sec[i] = ((i * 0x1d + 0x37) ^ 0xa5) & 0xff
  }
  // Ensure every 8-byte group has distinct high and low bits set (including bit 0 and bit 63).
  for (let g = 0; g < 6; g++) {
    sec[4 + g * 8] = (sec[4 + g * 8]! | 0x01) & 0xff
    sec[4 + g * 8 + 7] = (sec[4 + g * 8 + 7]! | 0x80) & 0xff
  }
  return sec
}

/** Reads the 6 live 8-byte NPC intro/welcome bit buffers directly out of `pPlayerData+0x60..+0x68`. */
function readLiveNpcIntroGroupsFromMemory(
  m: SparseMemory113c,
  pPlayer: number,
): {
  readonly intro: readonly [Uint8Array, Uint8Array, Uint8Array]
  readonly welcome: readonly [Uint8Array, Uint8Array, Uint8Array]
} {
  const pPlayerData = m.get(pPlayer >>> 0, D2UnitStrc.pUnitData) >>> 0
  expect(pPlayerData).not.toBe(0)
  const intro: Uint8Array[] = []
  const welcome: Uint8Array[] = []
  for (let d = 0; d < 3; d++) {
    const pPair = m.u32((pPlayerData + 0x60 + d * 4) >>> 0) >>> 0
    expect(pPair).not.toBe(0)
    const pIntroBuf = m.u32(m.u32(pPair) >>> 0) >>> 0
    const pWelcomeBuf = m.u32(m.u32((pPair + 0x04) >>> 0) >>> 0) >>> 0
    expect(pIntroBuf).not.toBe(0)
    expect(pWelcomeBuf).not.toBe(0)
    intro.push(m.readBytes(pIntroBuf, 8))
    welcome.push(m.readBytes(pWelcomeBuf, 8))
  }
  return {
    intro: [intro[0]!, intro[1]!, intro[2]!],
    welcome: [welcome[0]!, welcome[1]!, welcome[2]!],
  }
}

/** Locates a quest node by `dwQuestId` (`+0x00`) in `pGame->pQuestControl (+0x10F4)`. */
function findQuestNodeById(m: SparseMemory113c, pGame: number, questId: number): number {
  const pQuestControl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
  if (pQuestControl === 0) return 0
  let pQuest = m.u32(pQuestControl) >>> 0
  while (pQuest !== 0) {
    if ((m.u32(pQuest) >>> 0) === (questId >>> 0)) return pQuest
    pQuest = m.u32((pQuest + 0xf4) >>> 0) >>> 0
  }
  return 0
}

/** Extracts `S2C 0x27` (`NPCInfo`, 40B) message IDs from hex packet strings. */
function extractS2c27MessageIds(hexPackets: readonly string[]): number[][] {
  const out: number[][] = []
  for (const raw of hexPackets) {
    const hex = raw.toLowerCase()
    if (!hex.startsWith('27') || hex.length !== 80) continue
    const count = Math.min(parseInt(hex.slice(12, 14), 16), 8)
    const ids: number[] = []
    for (let i = 0; i < count; i++) {
      // D2MessageStrc at +8 + 4*i: { u8 nMenu (+0), u8 _pad (+1), u16LE wStringId (+2..+3) }.
      const off = (10 + i * 4) * 2
      const lo = parseInt(hex.slice(off, off + 2), 16)
      const hi = parseInt(hex.slice(off + 2, off + 4), 16)
      ids.push((hi << 8) | lo)
    }
    out.push(ids)
  }
  return out
}

function allocStandalonePlayerWithIntroBuffers(): {
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly pPlayerData: number
} {
  const m = new SparseMemory113c()
  const pGame = m.alloc(D2GameStrc_SIZE) >>> 0
  const pPlayer = m.alloc(D2UnitStrc_SIZE) >>> 0
  const pPlayerData = m.alloc(D2PlayerDataStrc_SIZE) >>> 0
  m.set(pPlayer, D2UnitStrc.dwUnitType, 0)
  m.set(pPlayer, D2UnitStrc.pUnitData, pPlayerData)
  PLAYER_AllocPlayerDataQuestBitBuffers_6FC576F0_113c(m, pPlayer, pGame)
  return { m, pGame, pPlayer, pPlayerData }
}

describe('[K9] #2090 D2Game:0x6FD0B440 PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c', () => {
  it('loads all 6x8B intro/welcome groups verbatim with zero normalisation and round-trips via 0x6FD0B610', () => {
    const { m, pPlayer } = allocStandalonePlayerWithIntroBuffers()
    const section = makePatternNpcIntroSection()
    // Byte +0x02..+0x03 is ignored by real 0x6FD0B440 (only magic 0x7701 + remaining size >= 0x34 are checked).
    section[2] = 0xaa
    section[3] = 0x55

    const pSection = m.alloc(0x40) >>> 0
    for (let i = 0; i < section.byteLength; i++) {
      m.setU8((pSection + i) >>> 0, section[i]!)
    }

    const rc = PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(m, pPlayer, pSection, section.byteLength)
    expect(rc).toBe(0)

    const live = readLiveNpcIntroGroupsFromMemory(m, pPlayer)
    expect(live.intro[0]).toEqual(section.subarray(0x04, 0x0c))
    expect(live.intro[1]).toEqual(section.subarray(0x0c, 0x14))
    expect(live.intro[2]).toEqual(section.subarray(0x14, 0x1c))
    expect(live.welcome[0]).toEqual(section.subarray(0x1c, 0x24))
    expect(live.welcome[1]).toEqual(section.subarray(0x24, 0x2c))
    expect(live.welcome[2]).toEqual(section.subarray(0x2c, 0x34))

    // Round-trip through the ported writer 0x6FD0B610 (writes canonical header 0x7701, 0x0034 + 6x8B).
    const ppCurPos = m.alloc(4) >>> 0
    const pOut = m.alloc(PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C) >>> 0
    m.setU32(ppCurPos, pOut)
    expect(
      PLAYERSAVE_WritePlrIntroSection_6FD0B610_113c(
        m,
        pPlayer,
        ppCurPos,
        (pOut + PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C) >>> 0,
      ),
    ).toBe(0)
    expect(m.u32(ppCurPos)).toBe((pOut + PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C) >>> 0)
    const written = m.readBytes(pOut, PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C)
    expect(written[0]! | (written[1]! << 8)).toBe(PLAYERSAVE_PLR_INTRO_MAGIC_113C)
    expect(written[2]! | (written[3]! << 8)).toBe(PLAYERSAVE_PLR_INTRO_SECTION_SIZE_113C)
    expect(written.subarray(4)).toEqual(section.subarray(4))
  })

  it('returns 0x11 on bad header, truncated size, or missing bit buffers without mutating existing flags', () => {
    const { m, pPlayer, pPlayerData } = allocStandalonePlayerWithIntroBuffers()
    const valid = makePatternNpcIntroSection()
    const pSec = m.alloc(0x40) >>> 0
    for (let i = 0; i < valid.byteLength; i++) m.setU8((pSec + i) >>> 0, valid[i]!)
    expect(PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(m, pPlayer, pSec, 0x34)).toBe(0)

    // Truncated sizes and null pointer return 0x11.
    for (const badSize of [-1, 0, 2, 0x33]) {
      expect(PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(m, pPlayer, pSec, badSize)).toBe(
        PLAYERSAVE_PLR_INTRO_ERR_113C,
      )
    }
    expect(PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(m, pPlayer, 0, 0x34)).toBe(
      PLAYERSAVE_PLR_INTRO_ERR_113C,
    )

    // Bad magic words return 0x11 without overwriting previously loaded buffers.
    const badBuf = new Uint8Array(0x34).fill(0xff)
    for (const badMagic of [0x0000, 0x7700, 0x7702, 0x0177, 0xffff]) {
      badBuf[0] = badMagic & 0xff
      badBuf[1] = (badMagic >>> 8) & 0xff
      for (let i = 0; i < badBuf.byteLength; i++) m.setU8((pSec + i) >>> 0, badBuf[i]!)
      expect(PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(m, pPlayer, pSec, 0x34)).toBe(
        PLAYERSAVE_PLR_INTRO_ERR_113C,
      )
    }
    const unchanged = readLiveNpcIntroGroupsFromMemory(m, pPlayer)
    expect(unchanged.intro[0]).toEqual(valid.subarray(0x04, 0x0c))
    expect(unchanged.welcome[2]).toEqual(valid.subarray(0x2c, 0x34))

    // Missing pair pointer fails atomically with 0x11 and does not partially overwrite earlier pairs.
    const savedPair2 = m.u32((pPlayerData + 0x68) >>> 0) >>> 0
    m.setU32((pPlayerData + 0x68) >>> 0, 0)
    const zeroValid = createDefaultNpcIntroData()
    for (let i = 0; i < zeroValid.byteLength; i++) m.setU8((pSec + i) >>> 0, zeroValid[i]!)
    expect(PLAYERSAVE_LoadPlrIntroSection_6FD0B440_113c(m, pPlayer, pSec, 0x34)).toBe(
      PLAYERSAVE_PLR_INTRO_ERR_113C,
    )
    m.setU32((pPlayerData + 0x68) >>> 0, savedPair2)
    expect(readLiveNpcIntroGroupsFromMemory(m, pPlayer).intro[0]).toEqual(valid.subarray(0x04, 0x0c))
  })
})

describe('[K9] #2090 D2gsKernelBridge113c & LocalKernelD2gsAdapter113c NPC intro load + live export', () => {
  it('loads all 6x8B groups verbatim on join and round-trips them byte-for-byte through exportD2s()', () => {
    const d2s = readSave('k4-act1-quest.d2s')
    const pattern = makePatternNpcIntroSection()
    d2s.set(pattern, D2S_NPC_INTRO_OFFSET)
    writeD2sChecksum(d2s)

    const adapter = new LocalKernelD2gsAdapter113c({ d2s })
    const pPlayer = adapter.handle.getPlayerPtr()
    expect(pPlayer).not.toBe(0)

    const live = readLiveNpcIntroGroupsFromMemory(adapter.bridge.m, pPlayer)
    expect(live.intro[0]).toEqual(pattern.subarray(0x04, 0x0c))
    expect(live.intro[1]).toEqual(pattern.subarray(0x0c, 0x14))
    expect(live.intro[2]).toEqual(pattern.subarray(0x14, 0x1c))
    expect(live.welcome[0]).toEqual(pattern.subarray(0x1c, 0x24))
    expect(live.welcome[1]).toEqual(pattern.subarray(0x24, 0x2c))
    expect(live.welcome[2]).toEqual(pattern.subarray(0x2c, 0x34))

    const bridgeBytes = adapter.bridge.getPlayerNpcIntroBytes(adapter.handle.clientId)
    expect(bridgeBytes).toEqual(pattern)

    const exported = adapter.exportD2s()
    const reparsed = readD2sSave113c(exported, getDefault113cItemDataTables())
    expect(reparsed.npcIntro).toEqual(pattern)

    // Unknown clientId falls back to a defensive copy of initialNpcIntroData.
    const fallbackBytes = adapter.bridge.getPlayerNpcIntroBytes(99999)
    expect(fallbackBytes).toEqual(pattern)
    fallbackBytes[4] ^= 0xff
    expect(adapter.bridge.getPlayerNpcIntroBytes(99999)).toEqual(pattern)
  })

  it('throws loudly in bridge and adapter on invalid 0x7701 header or section length', () => {
    const badMagic = createDefaultNpcIntroData()
    badMagic[0] = 0x02
    badMagic[1] = 0x77
    expect(() => new D2gsKernelBridge113c({ initialNpcIntroData: badMagic })).toThrow(/0x7701/)

    const shortBuf = createDefaultNpcIntroData().subarray(0, 51)
    expect(() => new D2gsKernelBridge113c({ initialNpcIntroData: shortBuf })).toThrow(/52/)

    const badSave = readSave('k4-act1-quest.d2s')
    badSave[D2S_NPC_INTRO_OFFSET] = 0x00
    badSave[D2S_NPC_INTRO_OFFSET + 1] = 0x00
    writeD2sChecksum(badSave)
    expect(() => new LocalKernelD2gsAdapter113c({ d2s: badSave })).toThrow(/0x7701/)
  })

  it('exports live kernel flag mutations from 0x6FC895F0 and 0x6FC54D00 through exportD2s() and reload', () => {
    const d2s = readSave('k4-act1-quest.d2s')
    d2s.set(createDefaultNpcIntroData(), D2S_NPC_INTRO_OFFSET)
    writeD2sChecksum(d2s)

    const adapter = new LocalKernelD2gsAdapter113c({ d2s })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()

    expect(QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c(m, pPlayer, NPC_AKARA_CLASS_ID, pGame)).toBe(0)
    expect(QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c(m, pPlayer, NPC_MALAH_CLASS_ID, pGame)).toBe(0)

    // Mutate pIntroFlags (+0x00) via 0x6FC895F0: Akara (bit 2 -> +0x04 |= 0x04) & Malah (bit 31 -> +0x07 |= 0x80).
    QUESTS_SetPlayerNpcIntroFlag_6FC895F0_113c(m, pPlayer, NPC_AKARA_CLASS_ID, pGame)
    QUESTS_SetPlayerNpcIntroFlag_6FC895F0_113c(m, pPlayer, NPC_MALAH_CLASS_ID, pGame)

    // Mutate pWelcomeFlags (+0x04) via 0x6FC54D00: Akara (bit 2) & Warriv (bit 4 -> +0x1C |= 0x14).
    const pNpcIds = m.alloc(8) >>> 0
    m.setU32(pNpcIds, NPC_AKARA_CLASS_ID)
    m.setU32((pNpcIds + 4) >>> 0, NPC_WARRIV_CLASS_ID)
    QUESTS_SetNpcIntroFlags_6FC54D00_113c(m, pPlayer, 2, pGame, pNpcIds)

    const exported = adapter.exportD2s()
    const parsed = readD2sSave113c(exported, getDefault113cItemDataTables())
    const expected = createDefaultNpcIntroData()
    expected[0x04] = 0x04 // Akara bit 2 in Normal pIntroFlags
    expected[0x07] = 0x80 // Malah bit 31 in Normal pIntroFlags
    expected[0x1c] = 0x14 // Akara bit 2 + Warriv bit 4 in Normal pWelcomeFlags
    expect(parsed.npcIntro).toEqual(expected)

    // Reload exported .d2s into a fresh kernel session and confirm both halves persist.
    const reloaded = new LocalKernelD2gsAdapter113c({ d2s: exported })
    const pReloadedPlayer = reloaded.handle.getPlayerPtr()
    expect(
      QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c(
        reloaded.bridge.m,
        pReloadedPlayer,
        NPC_AKARA_CLASS_ID,
        reloaded.bridge.pGame,
      ),
    ).not.toBe(0)
    expect(
      QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c(
        reloaded.bridge.m,
        pReloadedPlayer,
        NPC_MALAH_CLASS_ID,
        reloaded.bridge.pGame,
      ),
    ).not.toBe(0)
    expect(reloaded.bridge.getPlayerNpcIntroBytes(reloaded.handle.clientId)).toEqual(expected)
  })

  it('loads 0x7701 strictly before QUESTS_OnClientJoinGame_6FC55090_113c so 0x6FC79450 observes Malah (0x201) intro flag', () => {
    // Quest node 0x1F (Act 5 Siege on Harrogath, quest word 0x23 = 35) installs 0x6FC79450 at +0xD4.
    // When word 0x23 has none of bits 0, 15, 1, 4, 3, 2 set, 0x6FC79450 calls 0x6FC89590 for NPC
    // 0x201 (Malah, bit 31 -> section byte +0x07 bit 7) and sets pQuest->bLastState (+0x0C) = 1.
    const baseWithoutMalah = readSave('k4-act1-quest.d2s')
    baseWithoutMalah.set(createDefaultNpcIntroData(), D2S_NPC_INTRO_OFFSET)
    writeD2sChecksum(baseWithoutMalah)

    const adapterClear = new LocalKernelD2gsAdapter113c({ d2s: baseWithoutMalah })
    const qNodeClear = findQuestNodeById(adapterClear.bridge.m, adapterClear.bridge.pGame, 0x1f)
    expect(qNodeClear).not.toBe(0)
    expect(adapterClear.bridge.m.u32((qNodeClear + 0xd4) >>> 0)).toBe(0x6fc79450)
    expect(adapterClear.bridge.m.u8((qNodeClear + 0x0c) >>> 0)).toBe(0)
    expect(
      QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c(
        adapterClear.bridge.m,
        adapterClear.handle.getPlayerPtr(),
        NPC_MALAH_CLASS_ID,
        adapterClear.bridge.pGame,
      ),
    ).toBe(0)

    const withMalah = new Uint8Array(baseWithoutMalah)
    withMalah[D2S_NPC_INTRO_OFFSET + 0x07] = 0x80 // bit 31 = Malah (0x201) in Normal pIntroFlags
    writeD2sChecksum(withMalah)

    const adapterSet = new LocalKernelD2gsAdapter113c({ d2s: withMalah })
    const qNodeSet = findQuestNodeById(adapterSet.bridge.m, adapterSet.bridge.pGame, 0x1f)
    expect(qNodeSet).not.toBe(0)
    expect(adapterSet.bridge.m.u32((qNodeSet + 0xd4) >>> 0)).toBe(0x6fc79450)
    expect(adapterSet.bridge.m.u8((qNodeSet + 0x0c) >>> 0)).toBe(1)
    expect(
      QUESTS_GetPlayerNpcIntroFlag_6FC89590_113c(
        adapterSet.bridge.m,
        adapterSet.handle.getPlayerPtr(),
        NPC_MALAH_CLASS_ID,
        adapterSet.bridge.pGame,
      ),
    ).not.toBe(0)
  })
})

describe('[K9] #2090 real 1.13c D2Game.dll parity with non-zero 0x7701 NPC intro flags', () => {
  it.skipIf(!HAS_ORACLE_DLL_TOOLCHAIN)(
    'matches real 1.13c D2Game.dll S2C 0x27 and unit state when Akara intro bit is clear vs set',
    async () => {
      const resolveAreaBootstrap = await getSharedResolver()
      const tables = getDefault113cItemDataTables()
      const seed = 12345

      const runVariant = (label: string, npcIntroSection: Uint8Array) => {
        const d2s = readSave('k4-act1-quest.d2s')
        d2s.set(npcIntroSection, D2S_NPC_INTRO_OFFSET)
        writeD2sChecksum(d2s)
        const parsed = readD2sSave113c(d2s, tables)

        const playRecorder = new PlayRecorder113c()
        const adapter = new LocalKernelD2gsAdapter113c({
          charName: parsed.name,
          d2s,
          difficulty: parsed.activeDifficulty,
          mapSeed: seed,
          playersX: 1,
          playRecorder,
          resolveAreaBootstrap,
          tables,
        })
        const driver = new BotDriver(adapter, { maxFrames: 260 })
        driver.stepFrames(5)
        const talked = driver.talkToNpc(NPC_AKARA_CLASS_ID, { closeAfter: true, maxFrames: 220 })
        expect(talked, `${label}: talkToNpc(Akara)`).toBe(true)
        driver.stepFrames(5)

        const bundle = exportPlayRecording113c(adapter, { name: label })
        const workDir = mkdtempSync(join(tmpdir(), `k9-2090-${label}-`))
        try {
          const savePath = join(workDir, `${label}.d2s`)
          const scnPath = join(workDir, 'scenario.json')
          const tracePath = join(workDir, 'trace.ndjson')
          writeFileSync(savePath, d2s)
          writeFileSync(
            scnPath,
            JSON.stringify(buildOracleScenarioJson(bundle, label, savePath), null, 2) + '\n',
            'utf8',
          )
          const proc = spawnSync('bash', [RUN_HEADLESS_SH, scnPath, tracePath], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 180_000,
          })
          expect(
            proc.status,
            `${label} run-headless-oracle.sh failed:\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`,
          ).toBe(0)
          expect(existsSync(tracePath), `${label} trace.ndjson missing`).toBe(true)

          const oracleText = readFileSync(tracePath, 'utf8')
          const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames)
          expect(cmp.firstDivergence, `${label} S2C divergence`).toBeNull()

          const probe = createUnitStateProbe(oracleText)
          const replay = replayPlayRecording113c(bundle, {
            resolveAreaBootstrap,
            onBeforeReplay: probe.onBeforeReplay,
            onFrame: probe.onFrame,
            onAfterReplay: probe.onAfterReplay,
          })
          expect(replay.firstMismatch, `${label} TS replay mismatch`).toBeNull()
          expect(probe.finish(), `${label} unit-state divergence`).toBeNull()

          const dll27Hex: string[] = []
          const lines = oracleText.trim().split('\n')
          for (let i = 1; i < lines.length; i++) {
            const row = JSON.parse(lines[i]!) as { frame?: number; s2c?: string[] }
            if ((row.frame ?? 0) >= 3 && Array.isArray(row.s2c)) {
              for (const pkt of row.s2c) {
                if (pkt.toLowerCase().startsWith('27')) dll27Hex.push(pkt)
              }
            }
          }
          const ts27Hex: string[] = []
          for (const line of bundle.d2cap.split('\n')) {
            if (!line.startsWith('{')) continue
            const rec = JSON.parse(line) as { dir?: string; hex?: string; t?: number }
            if (
              rec.dir === 's2c' &&
              typeof rec.hex === 'string' &&
              typeof rec.t === 'number' &&
              (rec.t - 1000) / 40 >= 3 &&
              rec.hex.toLowerCase().startsWith('27')
            ) {
              ts27Hex.push(rec.hex)
            }
          }
          return {
            dllMsgs: extractS2c27MessageIds(dll27Hex),
            tsMsgs: extractS2c27MessageIds(ts27Hex),
          }
        } finally {
          rmSync(workDir, { recursive: true, force: true })
        }
      }

      const introClear = createDefaultNpcIntroData()
      const clearRes = runVariant('akara-intro-clear', introClear)
      expect(clearRes.dllMsgs.length).toBeGreaterThan(0)
      expect(clearRes.tsMsgs).toEqual(clearRes.dllMsgs)
      expect(
        clearRes.dllMsgs.some((ids) => ids.some((id) => AKARA_INTRO_MSG_IDS.has(id))),
        'when Akara intro bit is clear, S2C 0x27 must include Akara intro message (0x000b/0x000c)',
      ).toBe(true)

      const introSet = createDefaultNpcIntroData()
      introSet[0x04] = 0x04 // Normal Akara (148) intro bit = 1
      introSet[0x0c] = 0x15 // Nightmare intro bits (non-zero)
      introSet[0x14] = 0x2a // Hell intro bits (non-zero)
      introSet[0x1c] = 0x04 // Normal welcome Akara bit (non-zero)
      introSet[0x24] = 0x08 // Nightmare welcome bit (non-zero)
      introSet[0x2c] = 0x80 // Hell welcome bit (non-zero)
      const setRes = runVariant('akara-intro-set', introSet)
      expect(setRes.dllMsgs.length).toBeGreaterThan(0)
      expect(setRes.tsMsgs).toEqual(setRes.dllMsgs)
      expect(
        setRes.dllMsgs.some((ids) => ids.some((id) => AKARA_INTRO_MSG_IDS.has(id))),
        'when Akara intro bit is set in 0x7701, S2C 0x27 must omit Akara intro message',
      ).toBe(false)
    },
    180_000,
  )
})
