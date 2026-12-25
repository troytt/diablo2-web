/**
 * `#2092` (`[K8a]` / `[K9]`) save-load order: saved hand skills (`D2Game:0x6FD0CC90` ->
 * `0x6FCC2100` at `0x6FD0CE96`, legacy `0x6FC75E10` at `0x6FC75FEA` / `0x6FC75FFE`) are assigned
 * during save load BEFORE `QUESTS_OnClientJoinGame` (`0x6FC55090` at `0x6FC76238` / `0x6FC7640E`).
 *
 * Also pins exact 1.13c `D2Game.dll` behavior for:
 * - `0x6FCC2100 -> 0x6FCC1D10 -> 0x6FCBF3B0`: 10 `immediate` auras execute once + schedule `ev8(51)`,
 *   while 10 non-`immediate` auras (`99, 102, 103, 109, 114, 118, 119, 120, 123, 124`) set gfx state
 *   + `[350, 351]` statlist + `ev8(51)` without calling `0x6FCC1E80` on Frame 2 (first pulse at F51).
 * - `0x6FD0CA60` (`'if'` skill load) & `0x6FC694E0` (hotkeys): never synthesize `baseLvl = 0`
 *   `D2SkillStrc` nodes for unlearned class skills so `+Skills` gear cannot activate them.
 *
 * Ground truth: `kb/save/d2game-save-load-order-and-quest-join-113c.md` §2 & §6.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { UNITS_GetPlayerData113c } from '../../../src/server/common/composit.ts'
import { UNITS_GetRightSkill113c } from '../../../src/server/common/quest-record.ts'
import {
  SKILLS_GetLeftSkillFromSkillList113c,
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
} from '../../../src/server/common/skills.ts'
import {
  STATES_CheckState113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_GetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import { D2StatListStrc, D2UnitStrc } from '../../../src/server/mem/layout.generated.ts'
import type { Memory113c } from '../../../src/server/mem/sparse-memory.ts'
import {
  bytesToHex,
  encodeC2sSelectSkill,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sChecksum,
  writeD2sSave113c,
  type ItemData,
  type LocalAreaBootstrapResolver,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { isOracleToolchainAvailable113c } from '../../../tools/oracle/fn-daemon.ts'
import {
  buildOracleScenarioJson,
  compareOracleWithRecording,
  createUnitStateProbe,
} from '../../../tools/oracle/import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const RECORDINGS_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/recordings')
const TILES_PACK_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const RUN_HEADLESS_SH = resolve(REPO_ROOT, 'tools/oracle/run-headless-oracle.sh')
const HAS_ORACLE_DLL_TOOLCHAIN =
  isOracleToolchainAvailable113c() && existsSync(RUN_HEADLESS_SH) && existsSync(TILES_PACK_DIR)

const D2S_HOTKEYS_OFFSET = 0x38
const D2S_LEFT_SKILL_OFFSET = 0x78
const D2S_RIGHT_SKILL_OFFSET = 0x7c
const PALADIN_CLASS_SKILL_BASE = 96

const STAT_HITPOINTS = 6
const STAT_MANA = 8
const STAT_ITEM_ALLSKILLS = 127
const STAT_ITEM_SINGLESKILL = 107

let cachedResolverPromise: Promise<LocalAreaBootstrapResolver> | null = null
function getSharedResolver(): Promise<LocalAreaBootstrapResolver> {
  if (cachedResolverPromise === null) {
    cachedResolverPromise = loadMapServiceFromDir(TILES_PACK_DIR).then((mapService) =>
      createAreaBootstrapResolver(createMapServiceAreaLevelSource(mapService)),
    )
  }
  return cachedResolverPromise
}

interface ObservedHandSkillSnapshot {
  readonly pPlayer: number
  readonly leftSkillId: number
  readonly rightSkillId: number
  readonly storedLeftSkillId: number
  readonly storedRightSkillId: number
  readonly activeAuraStates: number[]
  readonly statListAuraStates: number[]
  readonly event8Entries: Array<{ readonly expireFrame: number; readonly arg14: number }>
  readonly queuedOpcodesSoFar: string[]
}

function readPlayerSkillIds(
  m: Memory113c,
  pPlayer: number,
): {
  readonly leftSkillId: number
  readonly rightSkillId: number
  readonly storedLeftSkillId: number
  readonly storedRightSkillId: number
} {
  const pSkills = m.get(pPlayer >>> 0, D2UnitStrc.pSkills) >>> 0
  const pLeft = pSkills !== 0 ? SKILLS_GetLeftSkillFromSkillList113c(m, pSkills) >>> 0 : 0
  const pRight = UNITS_GetRightSkill113c(m, pPlayer >>> 0) >>> 0
  const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer >>> 0) >>> 0
  return {
    leftSkillId: pLeft !== 0 ? SKILLS_GetSkillIdFromSkill113c(m, pLeft, 0, 0) | 0 : -1,
    rightSkillId: pRight !== 0 ? SKILLS_GetSkillIdFromSkill113c(m, pRight, 0, 0) | 0 : -1,
    storedLeftSkillId: pPlayerData !== 0 ? m.u32((pPlayerData + 0x74) >>> 0) | 0 : -1,
    storedRightSkillId: pPlayerData !== 0 ? m.u32((pPlayerData + 0x70) >>> 0) | 0 : -1,
  }
}

function readEvent8Entries(
  m: Memory113c,
  pUnit: number,
): Array<{ readonly expireFrame: number; readonly arg14: number }> {
  const out: Array<{ readonly expireFrame: number; readonly arg14: number }> = []
  let pEv = m.u32((pUnit + 0xdc) >>> 0) >>> 0
  let guard = 0
  while (pEv !== 0 && guard++ < 64) {
    if (m.u8(pEv) === 8) {
      out.push({
        expireFrame: m.u32((pEv + 0x04) >>> 0) >>> 0,
        arg14: m.u32((pEv + 0x14) >>> 0) | 0,
      })
    }
    pEv = m.u32((pEv + 0x24) >>> 0) >>> 0
  }
  return out
}

function readStatListEntries(
  m: Memory113c,
  pStatList: number,
): Array<{ readonly statId: number; readonly layer: number; readonly value: number }> {
  if (pStatList === 0) return []
  const pStat = m.get(pStatList >>> 0, D2StatListStrc.pStat) >>> 0
  const count = m.get(pStatList >>> 0, D2StatListStrc.wStatCount) & 0xffff
  const out: Array<{ readonly statId: number; readonly layer: number; readonly value: number }> = []
  if (pStat === 0 || count === 0) return out
  for (let i = 0; i < count; i++) {
    const off = (pStat + i * 8) >>> 0
    const layer = m.u16(off) & 0xffff
    const statId = m.u16((off + 2) >>> 0) & 0xffff
    const value = m.u32((off + 4) >>> 0) | 0
    out.push({ statId, layer, value })
  }
  return out
}

function readQueuedClientPacketBytes(m: Memory113c, pPlayer: number): Uint8Array {
  const pPlayerData = UNITS_GetPlayerData113c(m, pPlayer >>> 0) >>> 0
  if (pPlayerData === 0) return new Uint8Array(0)
  const pClient = m.u32((pPlayerData + 0x9c) >>> 0) >>> 0
  if (pClient === 0) return new Uint8Array(0)
  const pHead = m.u32((pClient + 0x1b8) >>> 0) >>> 0
  if (pHead === 0) return new Uint8Array(0)
  const len = Math.min(m.u32(pHead) >>> 0, 2048)
  const out = new Uint8Array(len)
  for (let i = 0; i < len; i++) out[i] = m.u8((pHead + 4 + i) >>> 0)
  return out
}

/**
 * Boots a `D2gsKernelBridge113c` from `d2s` and observes live player memory at the exact instant
 * `QUESTS_OnClientJoinGame_6FC55090_113c` dispatches its first `+0xD4` quest-join callback
 * (`bInit` transitions `0 -> 1` on `pQuestCtrl + 0x08`, then `pLocals + 0x04 = 0x0d` with
 * `pLocals + 0x00 = pGame` and `pLocals + 0x0c = pPlayer` right before `dispatchQuestJoinNodeCallback113c`).
 */
function joinD2sAndObserveAtQuestJoinCallback(
  d2s: Uint8Array,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
  onFirstQuestJoinCallback: (m: Memory113c, pPlayer: number) => void,
): { readonly bridge: D2gsKernelBridge113c; readonly playerPtr: number; readonly joinS2cHex: string[] } {
  const tables = getDefault113cItemDataTables()
  const parsed = readD2sSave113c(d2s, tables)
  const bootstrap = resolveAreaBootstrap({
    act: 1,
    areaId: 1,
    mapSeed: 12345,
    difficulty: parsed.activeDifficulty,
  })
  const a = parsed.attributes
  const initialPlayerStats: Record<number, number> = {
    0: a.strength,
    1: a.energy,
    2: a.dexterity,
    3: a.vitality,
    4: a.statPts,
    5: a.skillPts,
    6: a.hitpointsFixed,
    7: a.maxHpFixed,
    8: a.manaFixed,
    9: a.maxManaFixed,
    10: a.staminaFixed,
    11: a.maxStaminaFixed,
    12: a.level,
    13: a.experience,
    14: a.gold,
    15: a.goldBank,
  }
  const initialSkillLevels: Record<number, number> = {}
  for (let i = 0; i < Math.min(30, parsed.skillLevels.length); i++) {
    initialSkillLevels[PALADIN_CLASS_SKILL_BASE + i] = parsed.skillLevels[i]!
  }

  const bridge = new D2gsKernelBridge113c({
    initSeed: 12345,
    difficulty: parsed.activeDifficulty,
    expansion: (parsed.statusFlags & 0x20) !== 0,
    act: 0,
    areaId: 1,
    ...(bootstrap?.drlgBundleData !== undefined ? { drlgBundleData: bootstrap.drlgBundleData } : {}),
    resolveAreaBootstrap,
    initialPlayerStats,
    initialSkillLevels,
    initialHotkeys: parsed.hotkeys,
    initialItems: parsed.items,
    ...(parsed.questsRaw !== undefined ? { initialQuestData: parsed.questsRaw } : {}),
    ...(parsed.waypointsRaw !== undefined ? { initialWaypointData: parsed.waypointsRaw } : {}),
    ...(parsed.npcIntro.byteLength === 52 ? { initialNpcIntroData: parsed.npcIntro } : {}),
    initialLeftSkill: parsed.leftSkill ?? 0,
    initialRightSkill: parsed.rightSkill ?? 0,
    tables,
  })

  const m = bridge.m
  const pGame = bridge.pGame >>> 0
  const pQuestCtrl = m.u32((pGame + 0x10f4) >>> 0) >>> 0
  expect(pQuestCtrl).not.toBe(0)
  const bInitAddr = (pQuestCtrl + 0x08) >>> 0
  expect(m.u32(bInitAddr)).toBe(0)

  let enteredQuestJoin = false
  let firedCallbackObserver = false
  const origSetU32 = m.setU32.bind(m)
  m.setU32 = (addr: number, val: number): void => {
    origSetU32(addr, val)
    const a32 = addr >>> 0
    if (!enteredQuestJoin && a32 === bInitAddr && (val >>> 0) === 1) {
      enteredQuestJoin = true
      return
    }
    if (enteredQuestJoin && !firedCallbackObserver && (val >>> 0) === 0x0d) {
      const base = (a32 - 0x04) >>> 0
      if ((m.u32(base) >>> 0) === pGame) {
        const pPlayer = m.u32((base + 0x0c) >>> 0) >>> 0
        if (pPlayer !== 0) {
          firedCallbackObserver = true
          onFirstQuestJoinCallback(m, pPlayer)
        }
      }
    }
  }

  let playerPtr = 0
  const joinS2cHex: string[] = []
  try {
    const connected = bridge.connectD2gsAdapter({
      logon: {
        gameHash: 12345,
        gameToken: 1,
        charClass: parsed.charClass,
        versionByte: 0x0d,
        charName: parsed.name,
      },
      tables,
      tap: {
        record: (entry) => {
          if (entry.dir === 's2c') joinS2cHex.push(bytesToHex(entry.raw))
        },
      },
    })
    playerPtr = connected.handle.getPlayerPtr()
  } finally {
    m.setU32 = origSetU32
  }
  expect(enteredQuestJoin).toBe(true)
  expect(firedCallbackObserver).toBe(true)
  return { bridge, playerPtr, joinS2cHex }
}

function extractFrameS2cHex(d2capText: string, targetFrame: number): string[] {
  const out: string[] = []
  for (const line of d2capText.split('\n')) {
    if (!line.startsWith('{')) continue
    const rec = JSON.parse(line) as { dir?: string; hex?: string; t?: number }
    if (rec.dir !== 's2c' || typeof rec.hex !== 'string' || typeof rec.t !== 'number') continue
    const frame = Math.round((rec.t - 1000) / 40)
    if (frame === targetFrame) out.push(rec.hex.toLowerCase())
  }
  return out
}

function extractPlayerStatePackets(packets: readonly string[]): string[] {
  return packets.filter(
    (h) =>
      (h.startsWith('a80001000000') || h.startsWith('a70001000000')) &&
      h.length >= 14,
  )
}

function extractPlayerStateIdsFromPackets(packets: readonly string[]): number[] {
  const ids: number[] = []
  for (const h of extractPlayerStatePackets(packets)) {
    if (h.startsWith('a8')) {
      ids.push(parseInt(h.slice(14, 16), 16))
    } else if (h.startsWith('a7')) {
      ids.push(parseInt(h.slice(12, 14), 16))
    }
  }
  return ids
}

function loadRecordingD2s(name: string): Uint8Array {
  const raw = JSON.parse(readFileSync(resolve(RECORDINGS_DIR, `${name}.d2play.json`), 'utf8')) as {
    d2sBase64: string
  }
  return new Uint8Array(Buffer.from(raw.d2sBase64, 'base64'))
}

function patchD2sHandSkills(baseD2s: Uint8Array, leftSkill: number, rightSkill: number): Uint8Array {
  const copy = new Uint8Array(baseD2s)
  const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)
  dv.setUint32(D2S_LEFT_SKILL_OFFSET, leftSkill >>> 0, true)
  dv.setUint32(D2S_RIGHT_SKILL_OFFSET, rightSkill >>> 0, true)
  writeD2sChecksum(copy)
  return copy
}

/** Locates the `'if'` (`0x69, 0x66`) skill section in a raw v96 `.d2s` after the `'gf'` header (`0x2fd`). */
function findD2sIfSectionOffset(d2s: Uint8Array): number {
  for (let i = 0x2fd; i < d2s.byteLength - 32; i++) {
    if (d2s[i] === 0x69 && d2s[i + 1] === 0x66 && d2s[i + 32] === 0x4a && d2s[i + 33] === 0x4d) {
      return i
    }
  }
  throw new Error('Could not locate "if" skill section in .d2s')
}

/** Runs `d2s` for `frames` in TS and (when available) real 1.13c `D2Game.dll` via `run-headless-oracle.sh`. */
function runAndVerifyAgainstRealDll(
  label: string,
  d2s: Uint8Array,
  framesToStep: number,
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): {
  readonly bundle: ReturnType<typeof exportPlayRecording113c>
  readonly oracleText: string
  readonly hpByFrame: Map<number, number>
  readonly manaByFrame: Map<number, number>
} {
  const tables = getDefault113cItemDataTables()
  const parsed = readD2sSave113c(d2s, tables)
  const playRecorder = new PlayRecorder113c()
  const adapter = new LocalKernelD2gsAdapter113c({
    charName: parsed.name,
    d2s,
    difficulty: parsed.activeDifficulty,
    mapSeed: 12345,
    playersX: 1,
    playRecorder,
    resolveAreaBootstrap,
    tables,
  })
  const hpByFrame = new Map<number, number>()
  const manaByFrame = new Map<number, number>()
  const recordVitals = (): void => {
    const pPlr = adapter.handle.getPlayerPtr()
    hpByFrame.set(adapter.tickCount, STATLIST_GetUnitStat113c(adapter.bridge.m, pPlr, STAT_HITPOINTS, 0) | 0)
    manaByFrame.set(adapter.tickCount, STATLIST_GetUnitStat113c(adapter.bridge.m, pPlr, STAT_MANA, 0) | 0)
  }
  recordVitals()
  for (let i = 0; i < framesToStep; i++) {
    adapter.bridge.stepFrame()
    recordVitals()
  }

  const bundle = exportPlayRecording113c(adapter, { name: label })
  const workDir = mkdtempSync(join(tmpdir(), `k9-2092-${label}-`))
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
    return { bundle, oracleText, hpByFrame, manaByFrame }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

describe('[K9] #2092 saved hand skills assigned during save load before QUESTS_OnClientJoinGame (0x6FC55090)', () => {
  it('assigns left & right hand skills and activates right-hand aura BEFORE quest-join callbacks execute', async () => {
    const resolveAreaBootstrap = await getSharedResolver()
    const palOffD2s = loadRecordingD2s('pal-offensive')
    // Saved left=106 (Zeal), right=124 (Redemption -> STATE_REDEMPTION = 50 = 0x32).
    const patched = patchD2sHandSkills(palOffD2s, 106, 124)

    const observed: ObservedHandSkillSnapshot[] = []
    const { playerPtr } = joinD2sAndObserveAtQuestJoinCallback(
      patched,
      resolveAreaBootstrap,
      (m, pPlayer) => {
        const skills = readPlayerSkillIds(m, pPlayer)
        const activeAuraStates: number[] = []
        const statListAuraStates: number[] = []
        for (const st of [28, 33, 34, 35, 49, 50]) {
          if (STATES_CheckState113c(m, pPlayer, st) !== 0) activeAuraStates.push(st)
          if (STATLIST_GetStatListFromUnitAndState113c(m, pPlayer, st) !== 0) statListAuraStates.push(st)
        }
        const queued = readQueuedClientPacketBytes(m, pPlayer)
        // Walk authentic Step-11 queued packets before `0x6FC55090` (`0x5E`):
        // `0x59(26)`, `0xAA(len=byte[6])`, `0x76(6)`, `0x94(6+3*byte[1])`, `0x22(12) × N`, `0x23(13) × M`.
        const queuedOpcodesSoFar: string[] = []
        let off = 0
        const fixedLen: Record<number, number> = { 0x0b: 6, 0x59: 26, 0x75: 13, 0x76: 6, 0x22: 12, 0x21: 12, 0x23: 13 }
        while (off < queued.byteLength) {
          const op = queued[off]!
          queuedOpcodesSoFar.push(op.toString(16).padStart(2, '0'))
          let sz: number | undefined = fixedLen[op]
          if (op === 0xaa && off + 6 < queued.byteLength) {
            sz = queued[off + 6]!
          } else if (op === 0x94 && off + 1 < queued.byteLength) {
            sz = 6 + 3 * queued[off + 1]!
          }
          if (sz === undefined || sz <= 0 || off + sz > queued.byteLength) break
          off += sz
        }
        observed.push({
          pPlayer,
          ...skills,
          activeAuraStates,
          statListAuraStates,
          event8Entries: readEvent8Entries(m, pPlayer),
          queuedOpcodesSoFar,
        })
      },
    )

    expect(observed).toHaveLength(1)
    const snap = observed[0]!
    expect(snap.pPlayer).toBe(playerPtr)
    expect(snap.leftSkillId).toBe(106)
    expect(snap.rightSkillId).toBe(124)
    expect(snap.storedLeftSkillId).toBe(106)
    expect(snap.storedRightSkillId).toBe(124)
    // Right-hand aura state 50 (Redemption) and its statlist are ALREADY active during 0x6FC55090!
    expect(snap.activeAuraStates).toEqual([50])
    expect(snap.statListAuraStates).toEqual([50])
    // `0x6FCC1D10 -> 0x6FCBF3B0` schedules the first EVENT_AURAPULSE at frame 51.
    expect(snap.event8Entries).toEqual([{ expireFrame: 51, arg14: -1 }])
    // Authentic Step-11 (`#2111`) pre-`0x6FC55090` wire burst:
    // `0x59(0,0) -> 0xAA -> 0x76` (`0x6FC9B0A0`, no `0x75`) -> `0x94` (`0x6FD0CA60`) ->
    // `0x22 × 2` (equipped item +skills) -> `0x23 × 2` (`0x6FD0CE61` left + `0x6FD0CE96 -> 0x6FCC2100` right).
    expect(snap.queuedOpcodesSoFar).toEqual(['59', 'aa', '76', '94', '22', '22', '23', '23'])

    // Verify D2Game:0x6FD0CDFC / 0x6FCC2100 skip skill 5 (Left Hand Swing).
    const skill5Save = patchD2sHandSkills(palOffD2s, 5, 5)
    let observedSkill5: { leftSkillId: number; rightSkillId: number } | null = null
    joinD2sAndObserveAtQuestJoinCallback(skill5Save, resolveAreaBootstrap, (m, pPlayer) => {
      observedSkill5 = readPlayerSkillIds(m, pPlayer)
    })
    expect(observedSkill5).not.toBeNull()
    expect(observedSkill5!.leftSkillId).toBe(0)
    expect(observedSkill5!.rightSkillId).toBe(0)
  }, 60_000)

  it('preserves bit-identical pal-offensive F2 0xA8 (state 0x32), EVENT_AURAPULSE period, F80 0xA9, and F3+ lockstep (plus pal-deffensive)', async () => {
    const resolveAreaBootstrap = await getSharedResolver()

    // 1. pal-offensive (saved left=0, right=124 Redemption -> state 0x32 = 50)
    const palOffBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(RECORDINGS_DIR, 'pal-offensive.d2play.json'), 'utf8')),
    )
    const palOffOracleText = gunzipSync(
      readFileSync(resolve(RECORDINGS_DIR, 'pal-offensive.dll-trace.ndjson.gz')),
    ).toString('utf8')
    const palOffOracleRows = palOffOracleText
      .trim()
      .split('\n')
      .slice(1)
      .map((l) => JSON.parse(l) as { frame: number; s2c?: string[] })
    const palOffF2Oracle = palOffOracleRows.find((r) => r.frame === 2)!
    const palOffF80Oracle = palOffOracleRows.find((r) => r.frame === 80)!

    const palOffProbe = createUnitStateProbe(palOffOracleText)
    let palOffF2Event8: Array<{ readonly expireFrame: number; readonly arg14: number }> = []
    let palOffF51Event8: Array<{ readonly expireFrame: number; readonly arg14: number }> = []
    const palOffReplay = replayPlayRecording113c(palOffBundle, {
      resolveAreaBootstrap,
      onBeforeReplay: palOffProbe.onBeforeReplay,
      onFrame: (adapter) => {
        palOffProbe.onFrame(adapter)
        const frame = adapter.tickCount
        if (frame === 2) {
          palOffF2Event8 = readEvent8Entries(adapter.bridge.m, adapter.handle.getPlayerPtr())
        } else if (frame === 51) {
          palOffF51Event8 = readEvent8Entries(adapter.bridge.m, adapter.handle.getPlayerPtr())
        }
      },
      onAfterReplay: palOffProbe.onAfterReplay,
    })
    expect(palOffReplay.firstMismatch).toBeNull()
    expect(palOffProbe.finish()).toBeNull()

    const palOffCmp = compareOracleWithRecording(
      palOffOracleText,
      palOffReplay.replayed.d2cap,
      palOffBundle.scenario.frames,
    )
    expect(palOffCmp.firstDivergence).toBeNull()

    // Verify F2 player 0xA8 / 0xA7 ordering puts Redemption (0x32 = 50) first in exact real-DLL order.
    const palOffTsF2 = extractFrameS2cHex(palOffReplay.replayed.d2cap, 2)
    expect(extractPlayerStatePackets(palOffTsF2)).toEqual(
      extractPlayerStatePackets(palOffF2Oracle.s2c ?? []),
    )
    expect(extractPlayerStateIdsFromPackets(palOffTsF2)).toEqual([0x32, 0x43, 0x69, 0xaf, 0xb5, 0xb6, 0xb7])

    // Verify EVENT_AURAPULSE exact 50-frame grid period: F2 -> 51, F51 -> 101.
    expect(palOffF2Event8).toEqual([{ expireFrame: 51, arg14: -1 }])
    expect(palOffF51Event8).toEqual([{ expireFrame: 101, arg14: -1 }])

    // Verify switching Redemption -> Might on F80 emits S2C 0x23 + S2C 0xA9 (state 0x32) on exact real-DLL frame 80.
    const palOffTsF80 = extractFrameS2cHex(palOffReplay.replayed.d2cap, 80).filter(
      (h) => h.startsWith('23') || h.startsWith('a9'),
    )
    const palOffDllF80 = (palOffF80Oracle.s2c ?? []).filter(
      (h) => h.startsWith('23') || h.startsWith('a9'),
    )
    expect(palOffTsF80).toEqual(['230001000000006200ffffffff', 'a9000100000032'])
    expect(palOffTsF80).toEqual(palOffDllF80)

    // 2. pal-deffensive (saved left=0, right=0 -> no saved aura on F2)
    const palDefBundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(resolve(RECORDINGS_DIR, 'pal-deffensive.d2play.json'), 'utf8')),
    )
    const palDefOracleText = gunzipSync(
      readFileSync(resolve(RECORDINGS_DIR, 'pal-deffensive.dll-trace.ndjson.gz')),
    ).toString('utf8')
    const palDefOracleF2 = JSON.parse(palDefOracleText.trim().split('\n')[2]!) as {
      frame: number
      s2c?: string[]
    }
    const palDefProbe = createUnitStateProbe(palDefOracleText)
    let palDefF2Event8: Array<{ readonly expireFrame: number; readonly arg14: number }> = []
    const palDefReplay = replayPlayRecording113c(palDefBundle, {
      resolveAreaBootstrap,
      onBeforeReplay: palDefProbe.onBeforeReplay,
      onFrame: (adapter) => {
        palDefProbe.onFrame(adapter)
        if (adapter.tickCount === 2) {
          palDefF2Event8 = readEvent8Entries(adapter.bridge.m, adapter.handle.getPlayerPtr())
        }
      },
      onAfterReplay: palDefProbe.onAfterReplay,
    })
    expect(palDefReplay.firstMismatch).toBeNull()
    expect(palDefProbe.finish()).toBeNull()
    const palDefCmp = compareOracleWithRecording(
      palDefOracleText,
      palDefReplay.replayed.d2cap,
      palDefBundle.scenario.frames,
    )
    expect(palDefCmp.firstDivergence).toBeNull()
    expect(palDefF2Event8).toEqual([])
    const palDefTsF2 = extractFrameS2cHex(palDefReplay.replayed.d2cap, 2)
    expect(extractPlayerStatePackets(palDefTsF2)).toEqual(
      extractPlayerStatePackets(palDefOracleF2.s2c ?? []),
    )
    expect(extractPlayerStateIdsFromPackets(palDefTsF2)).toEqual([0x43, 0x69, 0xaf, 0xb5, 0xb6, 0xb7])
  }, 60_000)

  it('emits S2C 0xA9 for the old saved aura on Frame 3 when switching right-hand aura immediately on F3', async () => {
    const resolveAreaBootstrap = await getSharedResolver()
    const tables = getDefault113cItemDataTables()
    const d2s = loadRecordingD2s('pal-offensive') // saved rightSkill = 124 (Redemption, state 0x32)
    const parsed = readD2sSave113c(d2s, tables)
    const seed = 12345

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

    // Adapter is at frame 2 right after join; feeding C2S 0x3C now runs on Frame 3.
    expect(adapter.tickCount).toBe(2)
    adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeC2sSelectSkill('right', 98)) // Might
    for (let i = 0; i < 4; i++) adapter.bridge.stepFrame()

    const bundle = exportPlayRecording113c(adapter, { name: 'pal-f3-aura-switch' })
    const f3S2c = extractFrameS2cHex(bundle.d2cap, 3).filter(
      (h) => h.startsWith('23') || h.startsWith('a9'),
    )
    expect(f3S2c).toEqual(['230001000000006200ffffffff', 'a9000100000032'])

    // Verify exact Frame-3 S2C 0x23 + 0xA9 and unit-state lockstep against real 1.13c D2Game.dll when available.
    if (HAS_ORACLE_DLL_TOOLCHAIN) {
      const workDir = mkdtempSync(join(tmpdir(), 'k9-2092-f3-switch-'))
      try {
        const savePath = join(workDir, 'pal-f3-aura-switch.d2s')
        const scnPath = join(workDir, 'scenario.json')
        const tracePath = join(workDir, 'trace.ndjson')
        writeFileSync(savePath, d2s)
        writeFileSync(
          scnPath,
          JSON.stringify(buildOracleScenarioJson(bundle, 'pal-f3-aura-switch', savePath), null, 2) + '\n',
          'utf8',
        )
        const proc = spawnSync('bash', [RUN_HEADLESS_SH, scnPath, tracePath], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
          timeout: 180_000,
        })
        expect(
          proc.status,
          `run-headless-oracle.sh failed:\nstdout: ${proc.stdout}\nstderr: ${proc.stderr}`,
        ).toBe(0)
        const oracleText = readFileSync(tracePath, 'utf8')
        const cmp = compareOracleWithRecording(oracleText, bundle.d2cap, bundle.scenario.frames)
        expect(cmp.firstDivergence).toBeNull()
        const probe = createUnitStateProbe(oracleText)
        const replay = replayPlayRecording113c(bundle, {
          resolveAreaBootstrap,
          onBeforeReplay: probe.onBeforeReplay,
          onFrame: probe.onFrame,
          onAfterReplay: probe.onAfterReplay,
        })
        expect(replay.firstMismatch).toBeNull()
        expect(probe.finish()).toBeNull()

        const dllF3 = (
          JSON.parse(oracleText.trim().split('\n')[3]!) as { frame: number; s2c?: string[] }
        ).s2c ?? []
        expect(dllF3.filter((h) => h.startsWith('23') || h.startsWith('a9'))).toEqual([
          '230001000000006200ffffffff',
          'a9000100000032',
        ])
      } finally {
        rmSync(workDir, { recursive: true, force: true })
      }
    }
  }, 180_000)

  it('matches 0x6FCC1D10 across all 20 Paladin auras (10 immediate vs 10 non-immediate: zero F2 Prayer/Sanctuary delta, [350,351] only on non-immediate, ev8(51)) and skips adoptedSnapshot restores', async () => {
    const resolveAreaBootstrap = await getSharedResolver()
    const tables = getDefault113cItemDataTables()
    const palOffD2s = loadRecordingD2s('pal-offensive')
    const palDefD2s = loadRecordingD2s('pal-deffensive')

    // Damaged-HP pal-deffensive save so Prayer (99) would visibly heal HP + drain mana if pulsed early.
    const parsedDef = readD2sSave113c(palDefD2s, tables)
    const damagedHalfHp = Math.max(256, Math.trunc(parsedDef.attributes.maxHpFixed / 2))
    const palDefDamagedD2s = writeD2sSave113c(
      {
        ...parsedDef,
        attributes: {
          ...parsedDef.attributes,
          hitpointsFixed: damagedHalfHp,
        },
      },
      tables,
    )

    const all20Auras: ReadonlyArray<{
      readonly name: string
      readonly skillId: number
      readonly expectedState: number
      readonly immediate: boolean
      readonly srcD2s: Uint8Array
    }> = [
      // 10 immediate auras (`pSkillsTxt+0x05 & 0x80 !== 0`)
      { name: 'Might', skillId: 98, expectedState: 33, immediate: true, srcD2s: palOffD2s },
      { name: 'Resist Fire', skillId: 100, expectedState: 3, immediate: true, srcD2s: palDefD2s },
      { name: 'Defiance', skillId: 104, expectedState: 37, immediate: true, srcD2s: palDefD2s },
      { name: 'Resist Cold', skillId: 105, expectedState: 4, immediate: true, srcD2s: palDefD2s },
      { name: 'Blessed Aim', skillId: 108, expectedState: 40, immediate: true, srcD2s: palOffD2s },
      { name: 'Resist Lightning', skillId: 110, expectedState: 5, immediate: true, srcD2s: palDefD2s },
      { name: 'Concentration', skillId: 113, expectedState: 42, immediate: true, srcD2s: palOffD2s },
      { name: 'Vigor', skillId: 115, expectedState: 41, immediate: true, srcD2s: palDefD2s },
      { name: 'Fanaticism', skillId: 122, expectedState: 49, immediate: true, srcD2s: palOffD2s },
      { name: 'Salvation', skillId: 125, expectedState: 8, immediate: true, srcD2s: palDefD2s },
      // 10 non-immediate auras (`pSkillsTxt+0x05 & 0x80 === 0`): F2 statlist MUST contain [350, 351] ONLY!
      { name: 'Prayer', skillId: 99, expectedState: 34, immediate: false, srcD2s: palDefDamagedD2s },
      { name: 'Holy Fire', skillId: 102, expectedState: 35, immediate: false, srcD2s: palOffD2s },
      { name: 'Thorns', skillId: 103, expectedState: 36, immediate: false, srcD2s: palOffD2s },
      { name: 'Cleansing', skillId: 109, expectedState: 45, immediate: false, srcD2s: palDefD2s },
      { name: 'Holy Freeze', skillId: 114, expectedState: 43, immediate: false, srcD2s: palOffD2s },
      { name: 'Holy Shock', skillId: 118, expectedState: 46, immediate: false, srcD2s: palOffD2s },
      { name: 'Sanctuary', skillId: 119, expectedState: 47, immediate: false, srcD2s: palOffD2s },
      { name: 'Meditation', skillId: 120, expectedState: 48, immediate: false, srcD2s: palDefD2s },
      { name: 'Conviction', skillId: 123, expectedState: 28, immediate: false, srcD2s: palOffD2s },
      { name: 'Redemption', skillId: 124, expectedState: 50, immediate: false, srcD2s: palOffD2s },
    ]

    // Baseline HP & Mana with rightSkill = 0 (no aura) for each source save at BOTH quest-join
    // (`0x6FC55090`, before F2 `EVENT 3` + dual `0x6FCF51A0` set-item scaling) and end of F2, so we
    // verify delta = 0 at both points on F2.
    const baselineVitals = new Map<
      Uint8Array,
      { atJoinHp: number; atJoinMana: number; postF2Hp: number; postF2Mana: number }
    >()
    for (const srcD2s of [palOffD2s, palDefD2s, palDefDamagedD2s]) {
      const noAura = patchD2sHandSkills(srcD2s, 0, 0)
      let atJoinHp = 0
      let atJoinMana = 0
      const { bridge, playerPtr } = joinD2sAndObserveAtQuestJoinCallback(
        noAura,
        resolveAreaBootstrap,
        (m, pPlr) => {
          atJoinHp = STATLIST_GetUnitStat113c(m, pPlr, STAT_HITPOINTS, 0) | 0
          atJoinMana = STATLIST_GetUnitStat113c(m, pPlr, STAT_MANA, 0) | 0
        },
      )
      baselineVitals.set(srcD2s, {
        atJoinHp,
        atJoinMana,
        postF2Hp: STATLIST_GetUnitStat113c(bridge.m, playerPtr, STAT_HITPOINTS, 0) | 0,
        postF2Mana: STATLIST_GetUnitStat113c(bridge.m, playerPtr, STAT_MANA, 0) | 0,
      })
    }

    for (const { name, skillId, expectedState, immediate, srcD2s } of all20Auras) {
      const d2s = patchD2sHandSkills(srcD2s, 0, skillId)
      let observedDuringJoin: {
        rightSkillId: number
        hasState: boolean
        statIds: number[]
        expireFrame: number
        ev8: Array<{ readonly expireFrame: number; readonly arg14: number }>
        hp: number
        mana: number
      } | null = null

      const { bridge, playerPtr, joinS2cHex } = joinD2sAndObserveAtQuestJoinCallback(
        d2s,
        resolveAreaBootstrap,
        (m, pPlayer) => {
          const pStatList = STATLIST_GetStatListFromUnitAndState113c(m, pPlayer, expectedState)
          const stats = readStatListEntries(m, pStatList)
          observedDuringJoin = {
            rightSkillId: readPlayerSkillIds(m, pPlayer).rightSkillId,
            hasState: STATES_CheckState113c(m, pPlayer, expectedState) !== 0,
            statIds: stats.map((s) => s.statId).sort((a, b) => a - b),
            expireFrame: pStatList !== 0 ? m.get(pStatList >>> 0, D2StatListStrc.dwExpireFrame) >>> 0 : 0,
            ev8: readEvent8Entries(m, pPlayer),
            hp: STATLIST_GetUnitStat113c(m, pPlayer, STAT_HITPOINTS, 0) | 0,
            mana: STATLIST_GetUnitStat113c(m, pPlayer, STAT_MANA, 0) | 0,
          }
        },
      )
      const postF2Hp = STATLIST_GetUnitStat113c(bridge.m, playerPtr, STAT_HITPOINTS, 0) | 0
      const postF2Mana = STATLIST_GetUnitStat113c(bridge.m, playerPtr, STAT_MANA, 0) | 0

      expect(observedDuringJoin, name).not.toBeNull()
      expect(observedDuringJoin!.rightSkillId, name).toBe(skillId)
      expect(observedDuringJoin!.hasState, name).toBe(true)
      expect(observedDuringJoin!.ev8, name).toEqual([{ expireFrame: 51, arg14: -1 }])

      const base = baselineVitals.get(srcD2s)!
      if (immediate) {
        // Immediate auras ran `SKILLS_ExecuteSkillDoFunc` once on F2 (`dwExpireFrame = 52`) and applied aura stats + [350, 351].
        expect(observedDuringJoin!.expireFrame, name).toBe(52)
        expect(observedDuringJoin!.statIds, name).toContain(350)
        expect(observedDuringJoin!.statIds, name).toContain(351)
        expect(observedDuringJoin!.statIds.length, name).toBeGreaterThan(2)
      } else {
        // Non-immediate auras MUST ONLY carry [350 (skillId), 351 (effLvl)] on F2 (no pulse stats, no dwExpireFrame)!
        expect(observedDuringJoin!.expireFrame, name).toBe(0)
        expect(observedDuringJoin!.statIds, name).toEqual([350, 351])
        // Zero F2 HP/Mana delta at both quest-join and post-F2 (catches Prayer F2 heal/mana drain & Sanctuary F2 mana drain).
        expect(observedDuringJoin!.hp, `${name} at-quest-join F2 HP delta`).toBe(base.atJoinHp)
        expect(observedDuringJoin!.mana, `${name} at-quest-join F2 Mana delta`).toBe(base.atJoinMana)
        expect(postF2Hp, `${name} post-F2 HP delta`).toBe(base.postF2Hp)
        expect(postF2Mana, `${name} post-F2 Mana delta`).toBe(base.postF2Mana)
      }

      // Authentic Step-11 (`#2111`) pre-`0x03` burst:
      // Step 9 (`af 01 00 02`) -> `0x6FC9B0A0` (`59(0,0) aa 76`) -> `0x94` -> `0x22 × 2` ->
      // `0x23` (saved right-hand skill from `0x6FD0CE96 -> 0x6FCC2100`; saved left is `0`) ->
      // `0x6FC55090` (`5e 28 29`) -> `0x0b 5f` -> 1st copy-list base stats (`1d`/`1e`/`1f`) ->
      // `0x9C`/`0x9D` -> `0x7B` -> `0x23 × 2` -> `0x6FC6BEF2` join sync (`0x95` + `0x1C`) ahead of `0x03`.
      const pre03Ops: string[] = []
      for (const h of joinS2cHex) {
        const op = h.slice(0, 2)
        if (op === '03') break
        pre03Ops.push(op)
      }
      expect(pre03Ops.slice(0, 16), name).toEqual([
        'af',
        '01',
        '00',
        '02',
        '59',
        'aa',
        '76',
        '94',
        '22',
        '22',
        '23',
        '5e',
        '28',
        '29',
        '0b',
        '5f',
      ])
      const postQuestPre03 = pre03Ops.slice(16)
      // `0x6FC6BE15` 1st copy-list stats (`1d`/`1e`/`1f`) -> `0x9C`/`0x9D` -> `0x7B` ->
      // `0x23 × 2` (`0x6FC6BEB5`/`0x6FC6BEDB`) -> `0x6FC6BEE0` 2nd copy-list stats (`1d`/`1e`/`1f`) ->
      // `0x6FC6BEF2 -> 0x6FCEC030` join sync (`95 1c`).
      expect(postQuestPre03.slice(-2), name).toEqual(['95', '1c'])
      const pair23Idx = postQuestPre03.findIndex(
        (op, i) => op === '23' && postQuestPre03[i + 1] === '23',
      )
      expect(pair23Idx, `${name}: expected 0x23×2 before 0x6FC6BEE0`).toBeGreaterThanOrEqual(0)
      for (const midOp of postQuestPre03.slice(0, pair23Idx)) {
        expect(['1d', '1e', '1f', '9c', '9d', '7b'], name).toContain(midOp)
      }
      for (const stat2Op of postQuestPre03.slice(pair23Idx + 2, -2)) {
        expect(['1d', '1e', '1f'], name).toContain(stat2Op)
      }
      // F2 player state 0xA8 / 0xA7 packets remain strictly ascending with the saved aura state first.
      const f2StateIds = extractPlayerStateIdsFromPackets(joinS2cHex)
      expect(f2StateIds[0], name).toBe(expectedState)
      expect([...f2StateIds].sort((a, b) => a - b), name).toEqual(f2StateIds)
    }

    // Adopted snapshot restore: live mid-game hand skills, aura state, and EVENT_AURAPULSE schedule
    // must remain untouched even when initialLeftSkill / initialRightSkill differ from live state.
    const liveAdapter = new LocalKernelD2gsAdapter113c({ d2s: palOffD2s, resolveAreaBootstrap })
    // Switch mid-game from saved Redemption (124, state 50) to Fanaticism (122, state 49).
    liveAdapter.bridge.feedC2SPacket(liveAdapter.handle.clientId, encodeC2sSelectSkill('right', 122))
    for (let i = 0; i < 10; i++) liveAdapter.bridge.stepFrame()

    const mLive = liveAdapter.bridge.m
    const pLivePlayer = liveAdapter.handle.getPlayerPtr()
    expect(readPlayerSkillIds(mLive, pLivePlayer).rightSkillId).toBe(122)
    expect(STATES_CheckState113c(mLive, pLivePlayer, 49)).not.toBe(0)
    expect(STATES_CheckState113c(mLive, pLivePlayer, 50)).toBe(0)
    const ev8BeforeAdopt = readEvent8Entries(mLive, pLivePlayer)
    expect(ev8BeforeAdopt.length).toBeGreaterThan(0)

    const adopted = new D2gsKernelBridge113c({
      adoptSnapshot: true,
      memory: mLive,
      pGame: liveAdapter.bridge.pGame,
      initialLeftSkill: 106,
      initialRightSkill: 124,
    })
    // Triggering C2S 0x6B (EnterGame) on an adopted snapshot enters enterGameAndSyncWorld;
    // the `!this.adoptedSnapshot` guard must skip both 0x6FD0CC90 fixups and hand-skill reassignment.
    adopted.feedC2SPacket(liveAdapter.handle.clientId, new Uint8Array([0x6b]))
    adopted.stepFrame()

    expect(readPlayerSkillIds(mLive, pLivePlayer).leftSkillId).toBe(0)
    expect(readPlayerSkillIds(mLive, pLivePlayer).rightSkillId).toBe(122)
    expect(STATES_CheckState113c(mLive, pLivePlayer, 49)).not.toBe(0)
    expect(STATES_CheckState113c(mLive, pLivePlayer, 50)).toBe(0)
    expect(readEvent8Entries(mLive, pLivePlayer)).toEqual(ev8BeforeAdopt)
  }, 120_000)

  it.skipIf(!HAS_ORACLE_DLL_TOOLCHAIN)(
    'matches real 1.13c D2Game.dll F2..F55 lockstep for Prayer (99, zero F2 delta -> F51 heal/drain) and Holy Fire (102, [350,351] on F2 -> F51 pulse)',
    async () => {
      const resolveAreaBootstrap = await getSharedResolver()
      const tables = getDefault113cItemDataTables()

      // 1. Prayer (99, state 0x22 = 34) with damaged HP: zero HP/Mana delta on F2..F50, first pulse on F51!
      const palDefD2s = loadRecordingD2s('pal-deffensive')
      const parsedDef = readD2sSave113c(palDefD2s, tables)
      const damagedHp = Math.max(256, Math.trunc(parsedDef.attributes.maxHpFixed / 2))
      const prayerD2s = writeD2sSave113c(
        {
          ...parsedDef,
          leftSkill: 0,
          rightSkill: 99,
          leftRightSkills: [0, 99, 0, 0],
          attributes: {
            ...parsedDef.attributes,
            hitpointsFixed: damagedHp,
          },
        },
        tables,
      )
      const prayerRes = runAndVerifyAgainstRealDll('pal-prayer-f2-f55', prayerD2s, 53, resolveAreaBootstrap)
      const prayerOracleRows = prayerRes.oracleText
        .trim()
        .split('\n')
        .slice(1)
        .map((l) => JSON.parse(l) as { frame: number; s2c?: string[]; t0?: number[][] })
      const prayerF2 = prayerOracleRows.find((r) => r.frame === 2)!
      const prayerF50 = prayerOracleRows.find((r) => r.frame === 50)!
      const prayerF51 = prayerOracleRows.find((r) => r.frame === 51)!
      // F2 player state 0xA8 / 0xA7 matches real DLL bit-for-bit (state 0x22 = Prayer, 14B [350, 351] only).
      const prayerF2States = extractPlayerStatePackets(prayerF2.s2c ?? [])
      expect(prayerF2States[0]!.slice(12, 16)).toBe('0e22')
      expect(extractPlayerStatePackets(extractFrameS2cHex(prayerRes.bundle.d2cap, 2))).toEqual(
        prayerF2States,
      )
      // t0 stat columns: index 12 = stat 6 (HP), index 14 = stat 8 (Mana).
      const dllHpF2 = prayerF2.t0![0]![12]!
      const dllManaF2 = prayerF2.t0![0]![14]!
      const dllHpF50 = prayerF50.t0![0]![12]!
      const dllManaF50 = prayerF50.t0![0]![14]!
      const dllHpF51 = prayerF51.t0![0]![12]!
      const dllManaF51 = prayerF51.t0![0]![14]!
      const tsHpF2 = prayerRes.hpByFrame.get(2)!
      const tsManaF2 = prayerRes.manaByFrame.get(2)!
      const tsHpF50 = prayerRes.hpByFrame.get(50)!
      const tsManaF50 = prayerRes.manaByFrame.get(50)!
      const tsHpF51 = prayerRes.hpByFrame.get(51)!
      const tsManaF51 = prayerRes.manaByFrame.get(51)!
      // Zero Prayer pulse across F2..F50 in BOTH real DLL and TS; exact identical heal (+8960) & mana drain (-2816) on F51!
      expect(tsManaF2).toBe(dllManaF2)
      expect(dllHpF50 - dllHpF2).toBe(0)
      expect(dllManaF50 - dllManaF2).toBe(0)
      expect(tsHpF50 - tsHpF2).toBe(0)
      expect(tsManaF50 - tsManaF2).toBe(0)
      expect(dllHpF51 - dllHpF50).toBeGreaterThan(0)
      expect(dllManaF51 - dllManaF50).toBeLessThan(0)
      expect(tsHpF51 - tsHpF50).toBe(dllHpF51 - dllHpF50)
      expect(tsManaF51 - tsManaF50).toBe(dllManaF51 - dllManaF50)
      expect(tsManaF51).toBe(dllManaF51)

      // 2. Holy Fire (102, state 0x23 = 35): F2 0xA8 has [350, 351] ONLY; first fire-damage pulse on F51!
      const holyFireD2s = patchD2sHandSkills(loadRecordingD2s('pal-offensive'), 0, 102)
      const hfRes = runAndVerifyAgainstRealDll('pal-holyfire-f2-f55', holyFireD2s, 53, resolveAreaBootstrap)
      const hfOracleRows = hfRes.oracleText
        .trim()
        .split('\n')
        .slice(1)
        .map((l) => JSON.parse(l) as { frame: number; s2c?: string[] })
      const hfF2 = hfOracleRows.find((r) => r.frame === 2)!
      const hfF51 = hfOracleRows.find((r) => r.frame === 51)!
      expect(extractPlayerStatePackets(extractFrameS2cHex(hfRes.bundle.d2cap, 2))).toEqual(
        extractPlayerStatePackets(hfF2.s2c ?? []),
      )
      // Real DLL F2 0xA8 for Holy Fire (state 0x23) is 14 bytes (28 hex chars = [350, 351] only).
      const hfF2AuraPkt = extractPlayerStatePackets(hfF2.s2c ?? [])[0]!
      expect(hfF2AuraPkt.slice(12, 16)).toBe('0e23')
      // On Frame 51, both real DLL and TS emit the expanded Holy Fire 0xA8 with passive fire-damage stats.
      const hfF51AuraPkts = extractPlayerStatePackets(hfF51.s2c ?? []).filter(
        (h) => h.startsWith('a8') && h.slice(14, 16) === '23',
      )
      expect(hfF51AuraPkts.length).toBe(1)
      expect(hfF51AuraPkts[0]!.length).toBeGreaterThan(hfF2AuraPkt.length)
      expect(
        extractPlayerStatePackets(extractFrameS2cHex(hfRes.bundle.d2cap, 51)).filter(
          (h) => h.startsWith('a8') && h.slice(14, 16) === '23',
        ),
      ).toEqual(hfF51AuraPkts)
    },
    180_000,
  )

  it('never synthesizes baseLvl=0 nodes for unlearned class skills with +Skills gear (hand skills or hotkeys), while preserving item-granted +Specific Skill and universal start skills', async () => {
    const resolveAreaBootstrap = await getSharedResolver()
    const palOffD2s = loadRecordingD2s('pal-offensive')
    // Zero all 30 Paladin class skills in 'if', keep all +5 Paladin Skills gear, save unlearned
    // left=106 (Zeal), right=124 (Redemption), and bind unlearned skills (124, 98, 122) to hotkeys.
    const unlearnedD2s = patchD2sHandSkills(palOffD2s, 106, 124)
    const ifOff = findD2sIfSectionOffset(unlearnedD2s)
    unlearnedD2s.fill(0, ifOff + 2, ifOff + 32)
    const dv = new DataView(unlearnedD2s.buffer, unlearnedD2s.byteOffset, unlearnedD2s.byteLength)
    dv.setUint32(D2S_HOTKEYS_OFFSET + 0 * 4, 124, true) // F1 -> unlearned Redemption (right)
    dv.setUint32(D2S_HOTKEYS_OFFSET + 1 * 4, 98, true) // F2 -> unlearned Might (right)
    dv.setUint32(D2S_HOTKEYS_OFFSET + 2 * 4, 122, true) // F3 -> unlearned Fanaticism (right)
    writeD2sChecksum(unlearnedD2s)

    let observedUnlearned: {
      leftSkillId: number
      rightSkillId: number
      has124Node: boolean
      has106Node: boolean
      has98Node: boolean
      has122Node: boolean
      hasInnateUniversal: boolean
      hasRedemptionState: boolean
      hasRedemptionStatList: boolean
      ev8Count: number
    } | null = null

    joinD2sAndObserveAtQuestJoinCallback(unlearnedD2s, resolveAreaBootstrap, (m, pPlayer) => {
      const skills = readPlayerSkillIds(m, pPlayer)
      observedUnlearned = {
        leftSkillId: skills.leftSkillId,
        rightSkillId: skills.rightSkillId,
        has124Node: SKILLS_GetSkillById113c(m, pPlayer, 124, -1) !== 0,
        has106Node: SKILLS_GetSkillById113c(m, pPlayer, 106, -1) !== 0,
        has98Node: SKILLS_GetSkillById113c(m, pPlayer, 98, -1) !== 0,
        has122Node: SKILLS_GetSkillById113c(m, pPlayer, 122, -1) !== 0,
        hasInnateUniversal: [0, 1, 2, 3, 217, 218, 219, 220].every(
          (id) => SKILLS_GetSkillById113c(m, pPlayer, id, -1) !== 0,
        ),
        hasRedemptionState: STATES_CheckState113c(m, pPlayer, 50) !== 0,
        hasRedemptionStatList: STATLIST_GetStatListFromUnitAndState113c(m, pPlayer, 50) !== 0,
        ev8Count: readEvent8Entries(m, pPlayer).length,
      }
    })

    expect(observedUnlearned).not.toBeNull()
    expect(observedUnlearned!.has124Node).toBe(false)
    expect(observedUnlearned!.has106Node).toBe(false)
    expect(observedUnlearned!.has98Node).toBe(false)
    expect(observedUnlearned!.has122Node).toBe(false)
    expect(observedUnlearned!.hasInnateUniversal).toBe(true)
    expect(observedUnlearned!.leftSkillId).toBe(0)
    expect(observedUnlearned!.rightSkillId).toBe(0)
    expect(observedUnlearned!.hasRedemptionState).toBe(false)
    expect(observedUnlearned!.hasRedemptionStatList).toBe(false)
    expect(observedUnlearned!.ev8Count).toBe(0)

    // Cross-check against real 1.13c D2Game.dll that real DLL also refuses to activate unlearned Redemption!
    if (HAS_ORACLE_DLL_TOOLCHAIN) {
      const dllRes = runAndVerifyAgainstRealDll('pal-unlearned-redemption', unlearnedD2s, 6, resolveAreaBootstrap)
      const f2Row = JSON.parse(dllRes.oracleText.trim().split('\n')[2]!) as {
        frame: number
        s2c?: string[]
        st?: number[][]
      }
      const plrSt = (f2Row.st ?? []).find((r) => r[0] === 0 && r[1] === 1) ?? []
      expect(plrSt).not.toContain(50)
      expect(extractPlayerStatePackets(extractFrameS2cHex(dllRes.bundle.d2cap, 2))).toEqual(
        extractPlayerStatePackets(f2Row.s2c ?? []),
      )
    }

    // Positive control: equipping an item with explicit +1 to Redemption (STAT_ITEM_SINGLESKILL = 107)
    // creates the Redemption node natively via 0x6FCF9470 during loadInitialItemsIntoKernelInventory,
    // so 0x6FD0CC90 assigns and activates Redemption BEFORE QUESTS_OnClientJoinGame_6FC55090_113c.
    const tables = getDefault113cItemDataTables()
    const baseWeapon = readD2sSave113c(palOffD2s, tables).items.find(
      (it) => it.location === 1 && it.bodyLoc === 4,
    )
    expect(baseWeapon).toBeDefined()
    const scepterWithRedemption: ItemData = {
      ...baseWeapon!,
      stats: [
        { statId: STAT_ITEM_SINGLESKILL, param: 124, value: 1 }, // +1 to Redemption (Paladin Only)
        { statId: STAT_ITEM_ALLSKILLS, param: 0, value: 2 }, // +2 All Skills -> effLvl = 3
      ],
    }
    const zeroSkills: Record<number, number> = {}
    for (let i = 0; i < 30; i++) zeroSkills[PALADIN_CLASS_SKILL_BASE + i] = 0
    const bootstrap = resolveAreaBootstrap({ act: 1, areaId: 1, mapSeed: 12345, difficulty: 0 })
    const scepterBridge = new D2gsKernelBridge113c({
      initSeed: 12345,
      difficulty: 0,
      expansion: true,
      act: 0,
      areaId: 1,
      ...(bootstrap?.drlgBundleData !== undefined ? { drlgBundleData: bootstrap.drlgBundleData } : {}),
      resolveAreaBootstrap,
      initialPlayerStats: { 0: 300, 1: 100, 2: 300, 3: 300, 12: 90 },
      initialSkillLevels: zeroSkills,
      initialItems: [scepterWithRedemption],
      initialLeftSkill: 0,
      initialRightSkill: 124,
      tables,
    })
    const connected = scepterBridge.connectD2gsAdapter({
      logon: { gameHash: 12345, gameToken: 1, charClass: 3, versionByte: 0x0d, charName: 'ScepterPal' },
      tables,
    })
    const pScepterPlr = connected.handle.getPlayerPtr()
    expect(readPlayerSkillIds(scepterBridge.m, pScepterPlr).rightSkillId).toBe(124)
    expect(STATES_CheckState113c(scepterBridge.m, pScepterPlr, 50)).not.toBe(0)
    const pRedempList = STATLIST_GetStatListFromUnitAndState113c(scepterBridge.m, pScepterPlr, 50)
    expect(readStatListEntries(scepterBridge.m, pRedempList)).toEqual([
      { statId: 350, layer: 0, value: 124 },
      { statId: 351, layer: 0, value: 3 },
    ])
    expect(readEvent8Entries(scepterBridge.m, pScepterPlr)).toEqual([{ expireFrame: 51, arg14: -1 }])
  }, 180_000)
})
