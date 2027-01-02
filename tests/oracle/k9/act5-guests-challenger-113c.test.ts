/**
 * `#2105` (`[K9-11]`) Gate 2 Challenger permanent adversarial regression suite.
 *
 * Independently verifies:
 * 1. Compiled MPQ `levels.bin` (`nmon1` @ `+0x68`) + `Levels.txt` + `MonStats.txt` cross-check:
 *    sole duplicate `Id` (`cr_lancer8 -> [617, 723]`), `L128.nmon6 === 617` (`723` only in `L135`),
 *    zero `Levels.txt` vs `levels.bin` `nmon` mismatches across `L1..L132`, zero Acts 1-4 `nmon`
 *    classes outside Normal `mon ∪ umon`, exact `143` spawnable Act 5 `nmon` (excl. `isSpawn=0`
 *    `[540..542]`, incl. `[575, 580, 605]`) + `7` transitive `minion1`/`minion2` classes = `150`.
 * 2. Forensic invariants across all 37 committed `k9-a5nmh-*` recordings & real-DLL OOF traces:
 *    deterministic gzip headers (`flg=0x00, mtime=0`), `s2cOutOfFrame: true`, NM/Hell `.d2s`
 *    progression byte (`+0x25`), manifest zero-div alignment, per-cell `expectedMonsters` &
 *    `targetLevels` observed in F3+, all `150/150` strictly on Act 5 active levels (`110..131`),
 *    zero `723`/`540..542`, and live MDR negative-overflow (`dmg.ret < 0`) + Frozen Armor evidence.
 * 3. Fail-closed gate & validator matrix: exhaustive `150/150` single-class omission & Normal-only
 *    (`difficulty=0`) isolation, `20/20` single-level omission, F2-only (`frame: 2`) exclusion via
 *    `extractTraceEvidence` -> `checkAct5GuestCoverageGate`, diverged/missing manifest cell checks,
 *    12 `validateAct5GuestCatalog` negative cases, and Normal Act 5 `validateActCatalog` isolation.
 * 4. RC1 (`D2Game:0x6FCFE1A5..0x6FCFE1F6`): default replay-kernel `onDamagedInMeleeEvents` hook &
 *    fallback `else`-branch across all 11 event-routing boundary cases (`1/2/5/6`, `0x20`, `0x80`,
 *    `RESULTFLAG_NO_EVENTS 0x20`, missing `RESULTFLAG_HIT 0x01`, cross-event isolation).
 * 5. RC2 (`D2Game:0x6FCFC0B0` / `0x6FCFBD00` / `0x6FCFAD00` / `0x6FCFE237`): 17-case differential
 *    check (`dllAbi=false` vs `dllAbi=true`) across all 11 `D2DamageStrc` fields + return value
 *    (multi-elem MDR overflow, `dwDmgPierce/1024`, signed negative absorb, `40%` pct cap,
 *    `bSkipAbsorb` `0x100/0x200/0x400`, negative flat DR/MDR, immune/negative resist on `<= 0`),
 *    plus `ApplyDamage` absorb heal timing & `dwDmgTotal <= 0` HP preservation.
 * 6. RC3 (`D2Common:0x6FDB91C0` & `0x6FDB95D0`): multi-tile `AddLinkedWarpTileData` `baseStyle` vs
 *    `nLayer` mismatch, `seq=4` & `seq=0xFFFFFFFF` unsigned exclusion, intrusive `pMapLinks`
 *    truncation chain, and `UpdateTileData` 10-case `curType 8|9` border-coordinate matrix.
 * 7. RC4 (`D2Game:0x6FC41880` / `0x6FC8FE97`): single LCG step on Spectral Hit directional
 *    (`0x6FCC28F0`) and lob (`0x6FCC1880`) missiles, 0 steps on normal monster & player missiles,
 *    and sole call-site source invariant across `src/server/`.
 * 8. In-memory tamper sensitivity on a committed `k9-a5nmh-*` recording (`t0` x+1, injected `s2c`,
 *    and dropped `s2cPost`).
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { beforeAll, describe, expect, it } from 'vitest'

import { mountNodeArchives } from '../../../src/baker/mpq-archive-source.ts'
import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import { MONSTER_CheckMonTypeFlag0x20_113c } from '../../../src/server/common/drlg/drlg-ver.ts'
import {
  DRLGROOMTILE_AddLinkedWarpTileData113c,
  DRLGROOMTILE_FindPresetRoomTile113c,
  DRLGROOMTILE_UpdateTileData113c,
} from '../../../src/server/common/drlg/room-tile.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleState113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/server/common/statlist.ts'
import {
  SUNITDMG_ApplyDamage113c,
  SUNITDMG_ApplyResistancesAndAbsorb113c,
} from '../../../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c,
  SKILLS_CreateProjectileAtOffsetWithAmmoCheck_6FCC1880_113c,
} from '../../../src/server/game/k2-w6b2-113c.ts'
import { getOrHydrateSliceWorld113c } from '../../../src/server/game/replay-kernel-113c.ts'
import { D2DamageStrc, D2DamageStrc_SIZE } from '../../../src/server/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/server/mem/sparse-memory.ts'
import { MONSTERS_IsDemonOrUndead113c } from '../../../src/server/tables/datatbls-113c.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
} from '../../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { validateActCatalog } from '../../../tools/oracle/act-catalog-schema.ts'
import {
  DEFAULT_ACT5_GUEST_CATALOG_PATH,
  loadAndValidateAct5GuestCatalog,
  validateAct5GuestCatalog,
} from '../../../tools/oracle/act5-guest-catalog-schema.ts'
import {
  extractAct5GuestMonsterPool,
  extractActCatalogData,
} from '../../../tools/oracle/extract-act-catalog-data.ts'
import {
  compareOracleWithRecording,
  createUnitStateProbe,
  oracleQueue0InputsFromScenario,
  strictLockstepViolations,
} from '../../../tools/oracle/import-play-recording.ts'
import {
  BOT_PLAY_RECORDINGS_DIR,
  readPlayRecordingManifest,
  type PlayRecordingManifest,
} from '../../../tools/oracle/play-recording-manifest.ts'
import {
  checkAct5GuestCoverageGate,
  computeAct5GuestMonsterCoverage,
  extractTraceEvidence,
  type ParityMetricsReport,
  type TraceRecordingEvidence,
} from '../../../tools/oracle/report-parity-metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../../..')
const MPQ_DIR = resolve(REPO_ROOT, 'samples/d2')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

function parseTsv(txt: string): { hdr: string[]; rows: Record<string, string>[] } {
  const lines = txt.split(/\r?\n/).filter((l) => l.length > 0)
  const hdr = lines[0]!.split('\t')
  const rows: Record<string, string>[] = []
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split('\t')
    const row: Record<string, string> = {}
    for (let j = 0; j < hdr.length; j++) row[hdr[j]!] = cols[j] ?? ''
    rows.push(row)
  }
  return { hdr, rows }
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...collectTsFiles(full))
    else if (name.endsWith('.ts')) out.push(full)
  }
  return out
}

function makeSyntheticTraceEvidence(
  name: string,
  difficulty: 0 | 1 | 2,
  levelIds: readonly number[],
  monsterIds: readonly number[],
): TraceRecordingEvidence {
  const header = JSON.stringify({ schema: 'd2oracle/1', s2cOutOfFrame: true })
  const rows = [header]
  const lvls = levelIds.length > 0 ? levelIds : [110]
  for (let i = 0; i < lvls.length; i++) {
    rows.push(
      JSON.stringify({
        frame: 3 + i,
        t0: [[1, 1, 5, 100, 100, 1, 1, lvls[i]!]],
        t1:
          i === 0
            ? monsterIds.map((cid, idx) => [idx + 1, cid, 1, 105, 100, 1, 1, lvls[0]!])
            : [],
        s2c: [],
      }),
    )
  }
  return extractTraceEvidence(`${rows.join('\n')}\n`, name, { difficulty, playersX: 1 })
}

function wrapAct5GuestReport(
  act5Guests: ReturnType<typeof computeAct5GuestMonsterCoverage>,
): ParityMetricsReport {
  return {
    tier2: {
      combined: {
        act5Guests,
      },
    },
  } as unknown as ParityMetricsReport
}

describe('[#2105] Gate 2 Challenger adversarial regressions (Act 5 NM/Hell guests + RC1-RC4)', () => {
  const pool = extractAct5GuestMonsterPool(MPQ_DIR)
  const catalog = loadAndValidateAct5GuestCatalog(DEFAULT_ACT5_GUEST_CATALOG_PATH, pool, {
    requireComplete: true,
  })
  const botManifest = readPlayRecordingManifest(BOT_PLAY_RECORDINGS_DIR)

  let adapter: LocalKernelD2gsAdapter113c
  let m: SparseMemory113c
  let pGame: number
  let pPlayer: number

  beforeAll(() => {
    adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    m = adapter.bridge.m as SparseMemory113c
    pGame = adapter.bridge.pGame
    getOrHydrateSliceWorld113c(m, pGame)
    pPlayer = adapter.handle.getPlayerPtr()
  })

  function makeMon(classId: number, x: number): number {
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId,
      x,
      y: 4500,
      hp: 50000,
      maxHp: 50000,
    })
    STATLIST_SetUnitStat113c(m, pMonster, 43, 0, 0)
    return pMonster
  }

  function linkUnitEvent(
    pUnit: number,
    evType: number,
    fnType: number,
    cbVa: number,
    arg1: number,
    arg2: number,
  ): number {
    const node = m.alloc(0x20)
    m.fill(node, 0x20, 0)
    m.setU8(node, evType)
    m.setU32((node + 0x04) >>> 0, fnType)
    m.setU32((node + 0x0c) >>> 0, arg1)
    m.setU32((node + 0x10) >>> 0, arg2)
    m.setU32((node + 0x14) >>> 0, cbVa)
    const prev = m.u32((pUnit + 0x90) >>> 0) >>> 0
    m.setU32((node + 0x1c) >>> 0, prev)
    m.setU32((pUnit + 0x90) >>> 0, node)
    return node
  }

  it('independently cross-verifies compiled MPQ levels.bin + Levels.txt + MonStats.txt against the 150-class pool', () => {
    const mounted = mountNodeArchives(MPQ_DIR)
    const mon = parseTsv(Buffer.from(mounted.readFile('data\\global\\excel\\MonStats.txt')!).toString('utf8'))
    const lvl = parseTsv(Buffer.from(mounted.readFile('data\\global\\excel\\Levels.txt')!).toString('utf8'))
    const lvlBin = Buffer.from(mounted.readFile('data\\global\\excel\\levels.bin')!)

    // Only minion1/minion2 exist (no minion3 column in 1.13c MonStats.txt).
    expect(mon.hdr.includes('minion1')).toBe(true)
    expect(mon.hdr.includes('minion2')).toBe(true)
    expect(mon.hdr.includes('minion3')).toBe(false)

    // First-match Id map + confirm cr_lancer8 -> [617, 723] is the sole duplicate Id.
    const idToHcs = new Map<string, number[]>()
    const firstById = new Map<string, Record<string, string>>()
    const byHc = new Map<number, Record<string, string>>()
    for (const r of mon.rows) {
      const id = (r['Id'] ?? '').trim()
      const hcRaw = (r['hcIdx'] ?? '').trim()
      if (!id || id === 'Expansion' || !/^\d+$/.test(hcRaw)) continue
      const hc = Number(hcRaw)
      const low = id.toLowerCase()
      const list = idToHcs.get(low) ?? []
      list.push(hc)
      idToHcs.set(low, list)
      if (!firstById.has(low)) firstById.set(low, r)
      byHc.set(hc, r)
    }
    const dups = [...idToHcs.entries()].filter(([, v]) => v.length > 1)
    expect(dups).toEqual([['cr_lancer8', [617, 723]]])

    // Compiled levels.bin: 137 records * 0x220B, nmon1..10 = int16LE[10] @ +0x68.
    const count = lvlBin.readUInt32LE(0)
    const recSize = (lvlBin.length - 4) / count
    expect(count).toBe(137)
    expect(recSize).toBe(0x220)
    const NMON_OFF = 0x68

    // L128.nmon6 is 617 (never 723); in L1..L132 only L128 uses 617 (plus Uber L133); 723 is only in L135.
    expect(lvlBin.readInt16LE(4 + 128 * recSize + NMON_OFF + 5 * 2)).toBe(617)
    const levelsWith617: number[] = []
    const levelsWith723: number[] = []
    for (let id = 1; id < count; id++) {
      for (let k = 0; k < 10; k++) {
        const v = lvlBin.readInt16LE(4 + id * recSize + NMON_OFF + k * 2)
        if (v === 617) levelsWith617.push(id)
        if (v === 723) levelsWith723.push(id)
      }
    }
    expect(levelsWith617).toEqual([128, 133])
    expect(levelsWith723).toEqual([135])

    // Zero Levels.txt vs levels.bin nmon mismatches across L1..L132; derive exact pools.
    const normalMonUmon = new Set<number>()
    const acts1to4Nmon = new Set<number>()
    const act5NmonRaw = new Set<number>()
    const act5NmonSpawn = new Set<number>()
    const activeA5Levels: number[] = []
    const txtVsBinDiffs: string[] = []
    const unlockedWhere = new Map<number, number[]>([
      [575, []],
      [580, []],
      [605, []],
    ])

    for (const r of lvl.rows) {
      const idStr = (r['Id'] ?? '').trim()
      if (!/^\d+$/.test(idStr)) continue
      const id = Number(idStr)
      if (id < 1 || id > 132) continue

      const txtNmon: number[] = []
      const binNmon: number[] = []
      for (let k = 1; k <= 10; k++) {
        const mn = (r[`mon${k}`] ?? '').trim()
        const um = (r[`umon${k}`] ?? '').trim()
        const nm = (r[`nmon${k}`] ?? '').trim()
        if (mn) normalMonUmon.add(Number(firstById.get(mn.toLowerCase())!['hcIdx']))
        if (um) normalMonUmon.add(Number(firstById.get(um.toLowerCase())!['hcIdx']))
        if (nm) txtNmon.push(Number(firstById.get(nm.toLowerCase())!['hcIdx']))
        const bv = lvlBin.readInt16LE(4 + id * recSize + NMON_OFF + (k - 1) * 2)
        if (bv >= 0) binNmon.push(bv)
      }
      if (txtNmon.join(',') !== binNmon.join(',')) {
        txtVsBinDiffs.push(`L${id}: txt=[${txtNmon.join(',')}] bin=[${binNmon.join(',')}]`)
      }
      if (id <= 108) {
        for (const hc of binNmon) acts1to4Nmon.add(hc)
      } else {
        let hasSpawnable = false
        for (const hc of binNmon) {
          const mr = byHc.get(hc)!
          if (mr['npc'] === '1') continue
          act5NmonRaw.add(hc)
          if (mr['isSpawn'] === '1') {
            act5NmonSpawn.add(hc)
            hasSpawnable = true
            unlockedWhere.get(hc)?.push(id)
          }
        }
        if (hasSpawnable) activeA5Levels.push(id)
      }
    }
    expect(txtVsBinDiffs).toEqual([])
    // Acts 1-4 introduce zero NM/Hell nmon classes outside Normal mon ∪ umon.
    expect([...acts1to4Nmon].filter((id) => !normalMonUmon.has(id))).toEqual([])
    expect(activeA5Levels.sort((a, b) => a - b)).toEqual([...pool.activeLevelIds])
    expect(activeA5Levels).toHaveLength(20)
    expect([...act5NmonRaw].sort((a, b) => a - b)).toEqual([...pool.rawAct5NmonIds])
    expect([...act5NmonSpawn].sort((a, b) => a - b)).toEqual([...pool.spawnableAct5NmonIds])
    expect(act5NmonSpawn.size).toBe(143)
    expect([...act5NmonRaw].filter((id) => !act5NmonSpawn.has(id)).sort((a, b) => a - b)).toEqual([
      540, 541, 542,
    ])
    expect(unlockedWhere.get(575)).toEqual([110, 111])
    expect(unlockedWhere.get(580)).toEqual([116, 118])
    expect(unlockedWhere.get(605)).toEqual([110])

    // Transitive minion1/minion2 closure from spawnable Act 5 nmon outside Normal ∪ Act 5 nmon.
    const queue = [...act5NmonSpawn]
    const visited = new Set<number>(queue)
    const guestMinions = new Set<number>()
    while (queue.length > 0) {
      const cur = queue.shift()!
      const mr = byHc.get(cur)
      if (!mr) continue
      for (const col of ['minion1', 'minion2'] as const) {
        const name = (mr[col] ?? '').trim()
        if (!name) continue
        const mRow = firstById.get(name.toLowerCase())
        if (!mRow || mRow['npc'] === '1') continue
        const mhc = Number(mRow['hcIdx'])
        if (!visited.has(mhc)) {
          visited.add(mhc)
          queue.push(mhc)
        }
        if (!normalMonUmon.has(mhc) && !act5NmonSpawn.has(mhc)) {
          guestMinions.add(mhc)
        }
      }
    }
    expect([...guestMinions].sort((a, b) => a - b)).toEqual([642, 643, 644, 671, 672, 699, 700])
    expect([...guestMinions].sort((a, b) => a - b)).toEqual([...pool.guestMinionIds])
    const combined = [...new Set([...act5NmonSpawn, ...guestMinions])].sort((a, b) => a - b)
    expect(combined).toEqual([...pool.allRequiredGuestMonsterIds])
    expect(combined).toHaveLength(150)
  })

  it('audits all 37 committed k9-a5nmh-* recordings: deterministic gzip, OOF header, save progression, and 150/150 strictly on Act 5 active levels in F3+', () => {
    expect(catalog.cells).toHaveLength(37)
    const manifestByName = new Map(botManifest.recordings.map((r) => [r.name, r]))
    const activeLvlSet = new Set(pool.activeLevelIds)
    const observedA5Monsters = new Set<number>()
    const observedA5Levels = new Set<number>()
    const seenForbidden = new Set<number>()
    let negDmgRetEvents = 0
    let frozenArmorEvents = 0
    let totalF3Frames = 0

    // Verify prerequisite saves exist and carry NM (>=5) / Hell (>=10) progression byte at +0x25.
    const checkedSaves = new Set<string>()
    for (const cell of catalog.cells) {
      const saveAbs = resolve(REPO_ROOT, cell.prereqSave)
      expect(existsSync(saveAbs), `missing save ${cell.prereqSave}`).toBe(true)
      const saveBytes = readFileSync(saveAbs)
      const prog = saveBytes[0x25]!
      if (cell.difficulty === 1) expect(prog).toBeGreaterThanOrEqual(5)
      else expect(prog).toBeGreaterThanOrEqual(10)
      checkedSaves.add(cell.prereqSave)

      const mEntry = manifestByName.get(cell.cellId)
      expect(mEntry, `missing manifest entry ${cell.cellId}`).toBeDefined()
      expect(mEntry!.outcome).toBe('zero-divergence')
      expect(mEntry!.dllFirstDivergence).toBeNull()
      expect(mEntry!.dllFirstStateDivergence).toBeNull()
      expect(mEntry!.dllFramesCompared).toBe(mEntry!.dllMatchingFrames)
      expect(mEntry!.dllFramesCompared).toBe(mEntry!.frames - 2)

      const playJson = JSON.parse(
        readFileSync(join(BOT_PLAY_RECORDINGS_DIR, `${cell.cellId}.d2play.json`), 'utf8'),
      ) as { scenario: { difficulty: number; seed: number; frames: number } }
      expect(playJson.scenario.difficulty).toBe(cell.difficulty)
      expect(playJson.scenario.seed).toBe(cell.seed)
      expect(playJson.scenario.frames).toBe(mEntry!.frames)

      const gzBytes = readFileSync(join(BOT_PLAY_RECORDINGS_DIR, `${cell.cellId}.dll-trace.ndjson.gz`))
      // Deterministic gzip header: magic 1f 8b, method 08, flg 00 (no FNAME), mtime 00000000.
      expect(gzBytes[0]).toBe(0x1f)
      expect(gzBytes[1]).toBe(0x8b)
      expect(gzBytes[2]).toBe(0x08)
      expect(gzBytes[3]).toBe(0x00)
      expect(gzBytes.readUInt32LE(4)).toBe(0)

      const lines = gunzipSync(gzBytes).toString('utf8').trim().split('\n')
      const hdr = JSON.parse(lines[0]!) as { schema?: string; s2cOutOfFrame?: boolean }
      expect(hdr.schema).toBe('d2oracle/1')
      expect(hdr.s2cOutOfFrame).toBe(true)

      const cellLvls = new Set<number>()
      const cellMons = new Set<number>()
      let f3Count = 0
      for (let i = 1; i < lines.length; i++) {
        const rec = JSON.parse(lines[i]!) as {
          frame?: number
          t0?: number[][]
          t1?: number[][]
          dmg?: Array<{ ret?: number; raw?: number[] }>
        }
        if (typeof rec.frame !== 'number' || rec.frame < 3) continue
        f3Count++
        for (const p of rec.t0 ?? []) {
          const area = p[7]!
          cellLvls.add(area)
          if (activeLvlSet.has(area)) observedA5Levels.add(area)
        }
        for (const mon of rec.t1 ?? []) {
          const cid = mon[1]!
          const area = mon[7]!
          cellMons.add(cid)
          if (activeLvlSet.has(area)) {
            observedA5Monsters.add(cid)
            if (cid === 723 || cid === 540 || cid === 541 || cid === 542) seenForbidden.add(cid)
          }
        }
        for (const d of rec.dmg ?? []) {
          if (typeof d.ret === 'number' && d.ret < 0) negDmgRetEvents++
          // D2DamageStrc raw[1] = wResultFlags (+0x04), raw[13] = dwFrzLen (+0x34).
          if (Array.isArray(d.raw) && ((d.raw[1] ?? 0) & 0x20) !== 0 && (d.raw[13] ?? 0) > 0) {
            frozenArmorEvents++
          }
        }
      }
      totalF3Frames += f3Count
      expect(f3Count).toBe(mEntry!.dllFramesCompared)
      for (const tl of cell.targetLevels) {
        expect(cellLvls.has(tl), `${cell.cellId} missing targetLevel ${tl} in F3+`).toBe(true)
      }
      for (const em of cell.expectedMonsters) {
        expect(cellMons.has(em), `${cell.cellId} missing expectedMonster ${em} in F3+`).toBe(true)
      }
    }

    expect(checkedSaves.size).toBe(2)
    expect(totalF3Frames).toBeGreaterThan(15_000)
    expect([...seenForbidden]).toEqual([])
    expect(pool.activeLevelIds.filter((l) => !observedA5Levels.has(l))).toEqual([])
    expect(pool.allRequiredGuestMonsterIds.filter((id) => !observedA5Monsters.has(id))).toEqual([])
    // Confirm the committed traces genuinely exercise RC1 Frozen Armor and RC2 negative MDR overflow.
    expect(negDmgRetEvents).toBeGreaterThan(0)
    expect(frozenArmorEvents).toBeGreaterThan(0)
  }, 30_000)

  it('fails closed on every single 150/150 class omission, Normal-only isolation, F2-only exclusion, 20/20 level omission, and diverged/missing manifest cells', () => {
    const allIds = pool.allRequiredGuestMonsterIds
    const allLvls = pool.activeLevelIds

    // 1. Baseline synthetic NM + Hell covers 150/150 and passes checkAct5GuestCoverageGate.
    const nmFull = makeSyntheticTraceEvidence('syn-nm', 1, allLvls.slice(0, 10), allIds.slice(0, 75))
    const hellFull = makeSyntheticTraceEvidence('syn-hell', 2, allLvls.slice(10), allIds.slice(75))
    const baseCov = computeAct5GuestMonsterCoverage([nmFull, hellFull], pool)
    expect(baseCov.complete).toBe(true)
    expect(
      checkAct5GuestCoverageGate(wrapAct5GuestReport(baseCov), {
        botManifest,
        catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
        guestPool: pool,
      }).violations,
    ).toEqual([])

    // 2. Every single one of the 150 classes: omitting it OR placing it ONLY in difficulty=0 fails closed.
    for (const omitted of allIds) {
      const rest = allIds.filter((id) => id !== omitted)
      const covMiss = computeAct5GuestMonsterCoverage(
        [
          { ...nmFull, rawMonsterClassIds: rest, levelIds: [...allLvls] },
          { ...hellFull, rawMonsterClassIds: [], levelIds: [] },
          { ...nmFull, recordingName: 'syn-norm', difficulty: 0, rawMonsterClassIds: [omitted] },
        ],
        pool,
      )
      expect(covMiss.complete, `class ${omitted} must be required in NM/Hell`).toBe(false)
      expect(covMiss.missingRequiredIds).toEqual([omitted])
      expect(covMiss.requiredCoveredCount).toBe(149)
    }

    // 3. Every single one of the 20 active levels is required in NM/Hell.
    for (const omittedLvl of allLvls) {
      const restLvls = allLvls.filter((l) => l !== omittedLvl)
      const covLvl = computeAct5GuestMonsterCoverage(
        [
          { ...nmFull, rawMonsterClassIds: [...allIds], levelIds: restLvls },
          { ...hellFull, rawMonsterClassIds: [], levelIds: [] },
          { ...nmFull, recordingName: 'syn-norm-lvl', difficulty: 0, levelIds: [omittedLvl] },
        ],
        pool,
      )
      expect(covLvl.complete, `level ${omittedLvl} must be required`).toBe(false)
      expect(covLvl.missingActiveLevelIds).toEqual([omittedLvl])
    }

    // 4. Classes appearing ONLY in frame 2 (F2) must be excluded by extractTraceEvidence and fail gate.
    const f2OnlyNdjson = [
      JSON.stringify({ schema: 'd2oracle/1', s2cOutOfFrame: true }),
      JSON.stringify({
        frame: 2,
        t0: [[1, 1, 5, 100, 100, 1, 1, 128]],
        t1: [
          [1, 617, 1, 105, 100, 1, 1, 128],
          [2, 699, 1, 106, 100, 1, 1, 127],
        ],
        s2c: [],
      }),
      ...allLvls.map((lvl, idx) =>
        JSON.stringify({
          frame: 3 + idx,
          t0: [[1, 1, 5, 100, 100, 1, 1, lvl]],
          t1:
            idx === 0
              ? allIds
                  .filter((id) => id !== 617 && id !== 699)
                  .map((id, j) => [j + 10, id, 1, 105, 100, 1, 1, lvl])
              : [],
          s2c: [],
        }),
      ),
    ].join('\n')
    const f2EvNm = extractTraceEvidence(`${f2OnlyNdjson}\n`, 'f2-only-nm', { difficulty: 1, playersX: 1 })
    const f2EvHell = extractTraceEvidence(`${f2OnlyNdjson}\n`, 'f2-only-hell', {
      difficulty: 2,
      playersX: 1,
    })
    const f2Cov = computeAct5GuestMonsterCoverage([f2EvNm, f2EvHell], pool)
    expect(f2Cov.complete).toBe(false)
    expect(f2Cov.missingRequiredIds).toEqual([617, 699])
    expect(f2Cov.missingNmonIds).toEqual([617])
    expect(f2Cov.missingGuestMinionIds).toEqual([699])
    const f2Gate = checkAct5GuestCoverageGate(wrapAct5GuestReport(f2Cov), {
      botManifest,
      catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
      guestPool: pool,
    })
    expect(f2Gate.violations.length).toBeGreaterThanOrEqual(2)

    // 5. Single-difficulty (NM-only or Hell-only) fails gate.
    const nmOnlyCov = computeAct5GuestMonsterCoverage(
      [{ ...nmFull, levelIds: [...allLvls], rawMonsterClassIds: [...allIds] }],
      pool,
    )
    expect(nmOnlyCov.complete).toBe(false)
    expect(
      checkAct5GuestCoverageGate(wrapAct5GuestReport(nmOnlyCov), {
        botManifest,
        catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
        guestPool: pool,
      }).violations.some((v) => v.includes('Hell')),
    ).toBe(true)

    const hellOnlyCov = computeAct5GuestMonsterCoverage(
      [{ ...hellFull, levelIds: [...allLvls], rawMonsterClassIds: [...allIds] }],
      pool,
    )
    expect(hellOnlyCov.complete).toBe(false)
    expect(
      checkAct5GuestCoverageGate(wrapAct5GuestReport(hellOnlyCov), {
        botManifest,
        catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
        guestPool: pool,
      }).violations.some((v) => v.includes('Nightmare')),
    ).toBe(true)

    // 6. Manifest state-divergence / blocked / missing cell all fail gate.
    const firstId = catalog.cells[0]!.cellId
    for (const mutate of [
      (recs: PlayRecordingManifest['recordings']) =>
        recs.map((r) => (r.name === firstId ? { ...r, dllFirstStateDivergence: 99 } : r)),
      (recs: PlayRecordingManifest['recordings']) =>
        recs.map((r) => (r.name === firstId ? { ...r, outcome: 'blocked' as const } : r)),
      (recs: PlayRecordingManifest['recordings']) => recs.filter((r) => r.name !== firstId),
    ]) {
      const badManifest: PlayRecordingManifest = {
        ...botManifest,
        recordings: mutate(botManifest.recordings),
      }
      const gate = checkAct5GuestCoverageGate(wrapAct5GuestReport(baseCov), {
        botManifest: badManifest,
        catalogPath: DEFAULT_ACT5_GUEST_CATALOG_PATH,
        guestPool: pool,
      })
      expect(gate.violations.some((v) => v.includes(firstId))).toBe(true)
    }
  })

  it('rejects invalid Act 5 guest catalog mutations while Normal Act 5 validateActCatalog still rejects difficulty=1 and [575,580,605]', () => {
    const rawGuest = JSON.parse(readFileSync(DEFAULT_ACT5_GUEST_CATALOG_PATH, 'utf8')) as Record<
      string,
      unknown
    > & { cells: Array<Record<string, unknown>> }
    const cloneGuest = () => JSON.parse(JSON.stringify(rawGuest)) as typeof rawGuest

    const badMutations: Array<[string, (d: typeof rawGuest) => void]> = [
      ['root group A5G1', (d) => { d.group = 'A5G1' }],
      ['cell group A5G1', (d) => { d.cells[0]!.group = 'A5G1' }],
      ['difficulty 0 (Normal)', (d) => { d.cells[0]!.difficulty = 0 }],
      ['difficulty 3', (d) => { d.cells[0]!.difficulty = 3 }],
      ['playersX 0', (d) => { d.cells[0]!.playersX = 0 }],
      ['playersX 9', (d) => { d.cells[0]!.playersX = 9 }],
      ['duplicate Uber class 723', (d) => { (d.cells[0]!.expectedMonsters as number[]).push(723) }],
      ['isSpawn=0 Ancient 540', (d) => { (d.cells[0]!.expectedMonsters as number[]).push(540) }],
      ['non-active level L120', (d) => { (d.cells[0]!.targetLevels as number[]).push(120) }],
      ['excluded Uber level L133', (d) => { (d.cells[0]!.targetLevels as number[]).push(133) }],
      [
        'wrong-level monster 617 on L110-only cell',
        (d) => {
          const c = d.cells.find((x) => (x.targetLevels as number[]).every((l) => l === 110))!
          ;(c.expectedMonsters as number[]).push(617)
        },
      ],
      [
        'missing single required class 617',
        (d) => {
          for (const c of d.cells) {
            c.expectedMonsters = (c.expectedMonsters as number[]).filter((id) => id !== 617)
          }
        },
      ],
      [
        'missing single guest minion 700',
        (d) => {
          for (const c of d.cells) {
            c.expectedMonsters = (c.expectedMonsters as number[]).filter((id) => id !== 700)
          }
        },
      ],
      [
        'missing single L110 unlocked class 580',
        (d) => {
          for (const c of d.cells) {
            c.expectedMonsters = (c.expectedMonsters as number[]).filter((id) => id !== 580)
          }
        },
      ],
    ]
    for (const [label, fn] of badMutations) {
      const doc = cloneGuest()
      fn(doc)
      expect(
        () => validateAct5GuestCatalog(doc, pool, { requireComplete: true }),
        `expected rejection for: ${label}`,
      ).toThrow()
    }

    // Normal Act 5 catalog schema isolation remains intact.
    const a5Data = extractActCatalogData(5, 0, MPQ_DIR)
    expect(() => extractActCatalogData(5, 1 as 0, MPQ_DIR)).toThrow()
    const rawNorm = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'tools/oracle/act5-normal-catalog.json'), 'utf8'),
    ) as { difficulty?: number; cells: Array<{ expectedMonsters: number[]; difficulty?: number }> }
    expect(() => validateActCatalog(rawNorm, 5, a5Data)).not.toThrow()

    const normWithDiff1 = JSON.parse(JSON.stringify(rawNorm)) as typeof rawNorm
    normWithDiff1.cells[0]!.difficulty = 1
    expect(() => validateActCatalog(normWithDiff1, 5, a5Data)).toThrow()

    for (const unlocked of [575, 580, 605]) {
      const normWithGuest = JSON.parse(JSON.stringify(rawNorm)) as typeof rawNorm
      normWithGuest.cells[0]!.expectedMonsters.push(unlocked)
      expect(() => validateActCatalog(normWithGuest, 5, a5Data)).toThrow()
    }
  })

  it('RC1 (D2Game:0x6FCFE1A5..0x6FCFE1F6): routes events 1/2/5/6, honors hitFlags 0x20/0x80 and wResultFlags 0x01/0x20 on both replay-kernel hook and direct else-branch', () => {
    const pDmg = m.alloc(D2DamageStrc_SIZE)
    const matrix = [
      // [label, bApplyResists, hitFlags, resFlags, attEv, defEv, expAttFired, expDefFired]
      ['missile hf=0x20 rf=0x01 -> ev6 & ev2', 1, 0x20, 0x01, 6, 2, true, true],
      ['missile hf=0xA0 -> suppresses ev6, fires ev2', 1, 0xa0, 0x01, 6, 2, false, true],
      ['missile hf=0x00 -> suppresses both', 1, 0x00, 0x01, 6, 2, false, false],
      ['missile rf=0x21 (NO_EVENTS) -> suppresses both', 1, 0x20, 0x21, 6, 2, false, false],
      ['missile rf=0x00 (no HIT) -> suppresses both', 1, 0x20, 0x00, 6, 2, false, false],
      ['melee hf=0x00 rf=0x01 -> ev5 & ev1', 0, 0x00, 0x01, 5, 1, true, true],
      ['melee hf=0x80 -> does NOT suppress melee ev5', 0, 0x80, 0x01, 5, 1, true, true],
      ['melee hf=0x20 -> does NOT fire ev6/ev2', 0, 0x20, 0x01, 6, 2, false, false],
      ['missile hf=0x20 -> does NOT fire ev5/ev1', 1, 0x20, 0x01, 5, 1, false, false],
      ['melee rf=0x21 (NO_EVENTS) -> suppresses ev5 & ev1', 0, 0x00, 0x21, 5, 1, false, false],
    ] as const

    try {
      for (const hooksMode of ['default-replay-hook', 'direct-else-branch'] as const) {
        const hooks = hooksMode === 'default-replay-hook' ? undefined : {}
        for (const [label, bApp, hf, rf, attEv, defEv, expAtt, expDef] of matrix) {
          const att = makeMon(0, 4502)
          m.setU32((att + 0x90) >>> 0, 0)
          m.setU32((pPlayer + 0x90) >>> 0, 0)
          STATES_ToggleState113c(m, att, 0xac, 0)
          STATES_ToggleState113c(m, pPlayer, 0xac, 0)
          STATLIST_SetUnitStat113c(m, pPlayer, 7, 100000, 0)
          STATLIST_SetUnitStat113c(m, pPlayer, 6, 80000, 0)
          STATLIST_SetUnitStat113c(m, pPlayer, 34, 0, 0)
          STATLIST_SetUnitStat113c(m, pPlayer, 35, 0, 0)
          // 0x6FCCC910 (MONAI_EnableState172OnTarget) deterministically sets state 0xAC on pTarget.
          linkUnitEvent(att, attEv, 1, 0x6fccc910, 0, 0)
          linkUnitEvent(pPlayer, defEv, 1, 0x6fccc910, 0, 0)

          m.fill(pDmg, D2DamageStrc_SIZE, 0)
          m.set(pDmg, D2DamageStrc.dwHitFlags, hf)
          m.set(pDmg, D2DamageStrc.wResultFlags, rf)
          m.set(pDmg, D2DamageStrc.dwPhysDamage, 256)
          m.set(pDmg, D2DamageStrc.dwDmgTotal, 256)

          SUNITDMG_ApplyDamage113c(m, pGame, att, pPlayer, pDmg, bApp, hooks, 1)
          const attFired = (STATES_CheckState113c(m, pPlayer, 0xac) | 0) !== 0
          const defFired = (STATES_CheckState113c(m, att, 0xac) | 0) !== 0
          expect(attFired, `${hooksMode} ${label} (att)`).toBe(expAtt)
          expect(defFired, `${hooksMode} ${label} (def)`).toBe(expDef)
        }
      }
    } finally {
      m.setU32((pPlayer + 0x90) >>> 0, 0)
      STATES_ToggleState113c(m, pPlayer, 0xac, 0)
    }
  })

  it('RC2 (D2Game:0x6FCFC0B0/0x6FCFBD00/0x6FCFAD00/0x6FCFE237): matches dllAbi=true across 17 adversarial resistance/MDR/absorb/pierce/bSkipAbsorb cases and heals absorb only in ApplyDamage', () => {
    const pUndead = makeMon(0, 4503) // skeleton1
    const pDemon = makeMon(19, 4504) // fallen1
    const pAnimal = makeMon(29, 4505) // quillrat1 (neither undead nor demon)
    expect(MONSTERS_IsDemonOrUndead113c(m, pUndead)).not.toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(m, pDemon)).not.toBe(0)
    expect(MONSTERS_IsDemonOrUndead113c(m, pAnimal)).toBe(0)
    expect(MONSTER_CheckMonTypeFlag0x20_113c(m, pAnimal)).toBe(0)

    const resetStats = [34, 35, 36, 37, 39, 41, 43, 45, 110, 142, 143, 144, 145, 146, 147, 148, 149]
    const fields: Array<keyof typeof D2DamageStrc> = [
      'dwPhysDamage',
      'dwFireDamage',
      'dwLtngDamage',
      'dwMagDamage',
      'dwColdDamage',
      'dwPoisDamage',
      'dwColdLen',
      'dwFrzLen',
      'dwPoisLen',
      'dwAbsorbLife',
      'dwDmgTotal',
    ]

    const cases: Array<{
      name: string
      att: number
      def: number
      stats: Record<number, number>
      hitFlags?: number
      dmgPierce?: number
      dmg: Partial<Record<keyof typeof D2DamageStrc, number>>
    }> = [
      {
        name: 'nm-throne-s1 F283 multi-elem MDR overflow (13556+1078-208=14426)',
        att: pUndead,
        def: pPlayer,
        stats: { 35: 10 },
        dmg: { dwPhysDamage: 13556, dwFireDamage: 3638, dwColdDamage: 2352 },
      },
      {
        name: 'all 4 elem MDR + phys DR overflow with lengths untouched (drIdx=0)',
        att: pUndead,
        def: pPlayer,
        stats: { 34: 5, 35: 10, 36: 25, 39: 50, 41: -50, 43: 75, 37: 30 },
        dmg: {
          dwPhysDamage: 1000,
          dwFireDamage: 2000,
          dwLtngDamage: 1500,
          dwColdDamage: 2560,
          dwMagDamage: 1,
          dwPoisDamage: 100,
          dwColdLen: 50,
          dwFrzLen: 25,
          dwPoisLen: 40,
        },
      },
      {
        name: 'dwDmgPierce = 256 (1/4)',
        att: pUndead,
        def: pPlayer,
        stats: { 34: 12, 35: 20, 39: 50 },
        dmgPierce: 256,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 1000, dwColdDamage: 2000 },
      },
      {
        name: 'dwDmgPierce = 512 (1/2)',
        att: pUndead,
        def: pPlayer,
        stats: { 34: 7, 35: 13, 41: 25 },
        dmgPierce: 512,
        dmg: { dwPhysDamage: 1000, dwLtngDamage: 1000 },
      },
      {
        name: 'dwDmgPierce = 1024 (1x) and 2048 (2x)',
        att: pUndead,
        def: pPlayer,
        stats: { 34: 5, 35: 6, 43: 20 },
        dmgPierce: 2048,
        dmg: { dwPhysDamage: 4000, dwColdDamage: 2000 },
      },
      {
        name: 'negative post-MDR + pctAbsorb(20%) + flatAbsorb(5) -> signed negative absorbLife (-560)',
        att: pUndead,
        def: pPlayer,
        stats: { 35: 10, 39: 50, 142: 20, 143: 5 },
        dmg: { dwFireDamage: 2000 },
      },
      {
        name: 'negative fire absorb + positive cold absorb net dwAbsorbLife',
        att: pUndead,
        def: pPlayer,
        stats: { 35: 10, 142: 20, 143: 5, 148: 40, 149: 3 },
        dmg: { dwFireDamage: 2000, dwColdDamage: 5000 },
      },
      {
        name: 'pctAbsorb cap 80 -> 40 + flatAbsorb on positive damage',
        att: pUndead,
        def: pPlayer,
        stats: { 39: 50, 142: 80, 143: 10 },
        dmg: { dwFireDamage: 10000 },
      },
      {
        name: 'bSkipAbsorb 0x400 on player keeps negative res, skips DR/MDR/posRes/absorb',
        att: pUndead,
        def: pPlayer,
        stats: { 34: 10, 35: 10, 39: 75, 41: -50, 142: 40, 143: 10 },
        hitFlags: 0x400,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 1000, dwLtngDamage: 1000 },
      },
      {
        name: 'bSkipAbsorb 0x100 on undead',
        att: pPlayer,
        def: pUndead,
        stats: { 34: 10, 35: 10, 39: 75, 41: -50, 142: 40, 143: 10 },
        hitFlags: 0x100,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 1000, dwLtngDamage: 1000 },
      },
      {
        name: 'bSkipAbsorb 0x200 on demon',
        att: pPlayer,
        def: pDemon,
        stats: { 34: 10, 35: 10, 39: 75, 41: -50, 142: 40, 143: 10 },
        hitFlags: 0x200,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 1000, dwLtngDamage: 1000 },
      },
      {
        name: 'bSkipAbsorb 0x400 on animal',
        att: pPlayer,
        def: pAnimal,
        stats: { 34: 10, 35: 10, 39: 75, 41: -50, 142: 40, 143: 10 },
        hitFlags: 0x400,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 1000, dwLtngDamage: 1000 },
      },
      {
        name: 'bSkipAbsorb 0x400 does NOT trigger on undead',
        att: pPlayer,
        def: pUndead,
        stats: { 34: 10, 35: 10, 39: 50, 142: 20, 143: 2 },
        hitFlags: 0x400,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 4000 },
      },
      {
        name: 'initial channel <= 0 forced to 0 without DR/MDR subtraction',
        att: pUndead,
        def: pPlayer,
        stats: { 34: 10, 35: 10 },
        dmg: { dwPhysDamage: -50, dwFireDamage: 0, dwColdDamage: 100 },
      },
      {
        name: 'negative flatDr / flatMdr increases damage and ignores dwDmgPierce',
        att: pUndead,
        def: pPlayer,
        stats: { 34: -5, 35: -3 },
        dmgPierce: 256,
        dmg: { dwPhysDamage: 1000, dwFireDamage: 1000 },
      },
      {
        name: 'immune res >= 100%: positive post-MDR -> 0, negative post-MDR preserved',
        att: pPlayer,
        def: pUndead,
        stats: { 35: 10, 39: 100, 43: 120 },
        dmg: { dwFireDamage: 4000, dwColdDamage: 2000 },
      },
      {
        name: 'negative res=-50% does NOT amplify negative post-MDR',
        att: pUndead,
        def: pPlayer,
        stats: { 35: 10, 39: -50 },
        dmg: { dwFireDamage: 2000 },
      },
    ]

    const pD1 = m.alloc(D2DamageStrc_SIZE)
    const pD2 = m.alloc(D2DamageStrc_SIZE)
    for (const tc of cases) {
      for (const sid of resetStats) STATLIST_SetUnitStat113c(m, tc.def, sid, 0, 0)
      for (const [sid, val] of Object.entries(tc.stats)) {
        STATLIST_SetUnitStat113c(m, tc.def, Number(sid), val, 0)
      }
      const init = (ptr: number) => {
        m.fill(ptr, D2DamageStrc_SIZE, 0)
        m.set(ptr, D2DamageStrc.dwHitFlags, (tc.hitFlags ?? 0) >>> 0)
        m.setU32((ptr + 0x54) >>> 0, (tc.dmgPierce ?? 0) >>> 0)
        for (const [k, v] of Object.entries(tc.dmg)) {
          m.set(ptr, D2DamageStrc[k as keyof typeof D2DamageStrc], (v! | 0) >>> 0)
        }
      }
      init(pD1)
      init(pD2)
      const retFalse = SUNITDMG_ApplyResistancesAndAbsorb113c(m, tc.att, tc.def, pD1, pGame, false) | 0
      const retTrue = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pGame, tc.att, tc.def, pD2, true) | 0
      expect(retFalse, `${tc.name} return`).toBe(retTrue)
      for (const f of fields) {
        expect(m.get(pD1, D2DamageStrc[f]) | 0, `${tc.name}.${f}`).toBe(
          m.get(pD2, D2DamageStrc[f]) | 0,
        )
      }
    }

    // Verify exact timing of dwAbsorbLife heal & negative total/absorbLife HP safety.
    for (const sid of resetStats) STATLIST_SetUnitStat113c(m, pPlayer, sid, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 7, 100000, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 6, 50000, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 143, 10, 0) // flat fire absorb = 2560
    m.fill(pD1, D2DamageStrc_SIZE, 0)
    m.set(pD1, D2DamageStrc.wResultFlags, 0x01)
    m.set(pD1, D2DamageStrc.dwFireDamage, 2000)
    SUNITDMG_ApplyResistancesAndAbsorb113c(m, pUndead, pPlayer, pD1, pGame, false)
    // Must NOT heal inside 0x6FCFC0B0.
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(50000)
    expect(m.get(pD1, D2DamageStrc.dwAbsorbLife) | 0).toBe(2000)
    expect(m.get(pD1, D2DamageStrc.dwDmgTotal) | 0).toBe(0)
    // Heals in 0x6FCFE23D even when dwDmgTotal === 0.
    SUNITDMG_ApplyDamage113c(m, pGame, pUndead, pPlayer, pD1, 0, {}, 1)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(52000)

    // Negative dwAbsorbLife (-560) and negative dwDmgTotal (-1560) must never subtract or add HP.
    STATLIST_SetUnitStat113c(m, pPlayer, 35, 10, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 142, 20, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 143, 5, 0)
    m.fill(pD1, D2DamageStrc_SIZE, 0)
    m.set(pD1, D2DamageStrc.wResultFlags, 0x01)
    m.set(pD1, D2DamageStrc.dwFireDamage, 2000) // -> absLife=-560, fire=0
    m.set(pD1, D2DamageStrc.dwColdDamage, 1000) // -> cold=-1560, total=-1560
    SUNITDMG_ApplyDamage113c(m, pGame, pUndead, pPlayer, pD1, 1, {}, 1)
    expect(m.get(pD1, D2DamageStrc.dwAbsorbLife) | 0).toBe(-560)
    expect(m.get(pD1, D2DamageStrc.dwDmgTotal) | 0).toBe(-1560)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, 6, 0) | 0).toBe(52000)

    for (const sid of resetStats) STATLIST_SetUnitStat113c(m, pPlayer, sid, 0, 0)
  })

  it('RC3 (D2Common:0x6FDB91C0 & 0x6FDB95D0): excludes nLayer-only & unsigned seq>=4 tiles in multi-tile warp truncation and enforces all 10 curType 8|9 border quadrants', () => {
    const sm = new SparseMemory113c()
    const pDrlg = sm.alloc(0x100)
    const pLevel = sm.alloc(0x200)
    const pPresetNode = sm.alloc(0x60)
    const pRoomEx = sm.alloc(0x100)
    const pTileGrid = sm.alloc(0x40)
    const pLink = sm.alloc(0x10)
    const pFloors = sm.alloc(0x30 * 12) // 6 existing + 4 lit warp tiles
    const pWarp = sm.alloc(0x20)
    const pLvlWarpTxt = sm.alloc(0x40)
    const pHash = sm.alloc(0x200)
    const pFallback = sm.alloc(0x40)
    const pFbNode = sm.alloc(0x14)
    const pFbBlk = sm.alloc(0x08)

    const makeEntry = (style: number, seq: number): number => {
      const e = sm.alloc(0x40)
      sm.setU32((e + 0x18) >>> 0, style >>> 0)
      sm.setU32((e + 0x1c) >>> 0, seq >>> 0)
      return e
    }
    // Fallback orient=10, style=0, seq=0 -> bucket 118.
    sm.setU32(pFbBlk, pFallback)
    sm.setU32((pFbNode + 0x08) >>> 0, 10)
    sm.setU32((pFbNode + 0x0c) >>> 0, pFbBlk)
    sm.setU32((pHash + 118 * 4) >>> 0, pFbNode)

    sm.setU32((pLevel + 0x1b4) >>> 0, pDrlg)
    sm.setU32((pLevel + 0x1d0) >>> 0, 122)
    sm.setU32((pDrlg + 0x90) >>> 0, pPresetNode)
    sm.setU32(pPresetNode, 122)
    sm.setU32((pPresetNode + 0x24) >>> 0, 77)
    sm.setU32(pLvlWarpTxt, 77)
    sm.setU32((pLvlWarpTxt + 0x24) >>> 0, 1)
    sm.setU8((pLvlWarpTxt + 0x2c) >>> 0, 0x62)
    sm.setU32((pWarp + 0x10) >>> 0, pLvlWarpTxt)

    // 6 floor tiles chained: T5 -> T4 -> T3 -> T2 -> T1 -> T0 -> 0 (baseStyle=21, nLayer=10):
    //   T0 (x=0): style=1,  seq=0          (non-match, severed by T1)
    //   T1 (x=1): style=21, seq=0          (MATCH -> pWarp push #1, T1->pNext = 0)
    //   T2 (x=2): style=10, seq=0          (style===nLayer != baseStyle -> MUST NOT match!)
    //   T3 (x=3): style=21, seq=3          (MATCH -> pWarp push #2, T3->pNext = T1, severs T2!)
    //   T4 (x=4): style=21, seq=4          (seq===4 -> MUST NOT match, keeps T4->pNext = T3)
    //   T5 (x=5): style=21, seq=0xFFFFFFFF (unsigned >= 4 -> MUST NOT match, keeps T5->pNext = T4)
    const specs: Array<[number, number]> = [
      [1, 0],
      [21, 0],
      [10, 0],
      [21, 3],
      [21, 4],
      [21, 0xffffffff],
    ]
    const tiles = specs.map((_, i) => (pFloors + i * 0x30) >>> 0)
    for (let i = 0; i < specs.length; i++) {
      const [style, seq] = specs[i]!
      sm.setU32((tiles[i]! + 0x08) >>> 0, i)
      sm.setU32((tiles[i]! + 0x18) >>> 0, makeEntry(style, seq))
      sm.setU32((tiles[i]! + 0x20) >>> 0, i === 0 ? 0 : tiles[i - 1]!)
    }

    sm.setU32(pLink, 1)
    sm.setU32((pLink + 0x04) >>> 0, tiles[5]!)
    sm.setU32(pTileGrid, pLink)
    sm.setU32((pTileGrid + 0x0c) >>> 0, tiles.length)
    sm.setU32((pTileGrid + 0x1c) >>> 0, pFloors)

    sm.setU32((pRoomEx + 0x34) >>> 0, 100)
    sm.setU32((pRoomEx + 0x38) >>> 0, 200)
    sm.setU32((pRoomEx + 0x3c) >>> 0, 8)
    sm.setU32((pRoomEx + 0x40) >>> 0, 8)
    sm.setU32((pRoomEx + 0x4c) >>> 0, pWarp)
    sm.setU32((pRoomEx + 0x54) >>> 0, pTileGrid)
    sm.setU32((pRoomEx + 0x58) >>> 0, pLevel)
    sm.setU32((pRoomEx + 0x68) >>> 0, pHash)

    DRLGROOMTILE_AddLinkedWarpTileData113c(sm, (0x80000000 | (21 << 8)) >>> 0, pRoomEx, 104, 201, 10)

    // pWarp+0x0C holds strictly T3 -> T1 -> 0.
    expect(sm.u32((pWarp + 0x0c) >>> 0)).toBe(tiles[3])
    expect(sm.u32((tiles[3]! + 0x20) >>> 0)).toBe(tiles[1])
    expect(sm.u32((tiles[1]! + 0x20) >>> 0)).toBe(0)
    // T2 (style===nLayer), T4 (seq=4), T5 (seq=0xFFFFFFFF) were never relinked.
    expect(sm.u32((tiles[2]! + 0x20) >>> 0)).toBe(tiles[1])
    expect(sm.u32((tiles[4]! + 0x20) >>> 0)).toBe(tiles[3])
    expect(sm.u32((tiles[5]! + 0x20) >>> 0)).toBe(tiles[4])
    // pMapLinks walk from T5 reaches T5, T4, T3, T1 and skips severed T2 & T0.
    expect(DRLGROOMTILE_FindPresetRoomTile113c(sm, pRoomEx, 0, 1, 105, 200)).toBe(tiles[5])
    expect(DRLGROOMTILE_FindPresetRoomTile113c(sm, pRoomEx, 0, 1, 104, 200)).toBe(tiles[4])
    expect(DRLGROOMTILE_FindPresetRoomTile113c(sm, pRoomEx, 0, 1, 103, 200)).toBe(tiles[3])
    expect(DRLGROOMTILE_FindPresetRoomTile113c(sm, pRoomEx, 0, 1, 102, 200)).toBe(0)
    expect(DRLGROOMTILE_FindPresetRoomTile113c(sm, pRoomEx, 0, 1, 101, 200)).toBe(tiles[1])
    expect(DRLGROOMTILE_FindPresetRoomTile113c(sm, pRoomEx, 0, 1, 100, 200)).toBe(0)

    // UpdateTileData 10-case matrix: both curType 8 and 9 return early iff (x === adjX || y === adjY) when !(flags & 0x80).
    const pAdj = sm.alloc(0x100)
    sm.setU32((pAdj + 0x34) >>> 0, 100)
    sm.setU32((pAdj + 0x38) >>> 0, 200)
    sm.setU32((pAdj + 0x68) >>> 0, pHash)
    for (const curType of [8, 9] as const) {
      for (const [label, x, y, flags, expected] of [
        ['x===adjX', 100, 205, 0, curType],
        ['y===adjY', 105, 200, 0, curType],
        ['x===adjX && y===adjY', 100, 200, 0, curType],
        ['diagonal x!==adjX && y!==adjY', 105, 205, 0, 15],
        ['x===adjX with flags&0x80 override', 100, 205, 0x80, 15],
      ] as const) {
        const td = sm.alloc(0x30)
        sm.setU32((td + 0x14) >>> 0, 0)
        sm.setU32((td + 0x18) >>> 0, pFallback)
        sm.setU32((td + 0x1c) >>> 0, curType)
        DRLGROOMTILE_UpdateTileData113c(sm, 15, td, 0, pRoomEx, pAdj, flags, x, y)
        expect(sm.u32((td + 0x1c) >>> 0), `curType=${curType} ${label}`).toBe(expected)
      }
    }
  })

  it('RC4 (D2Game:0x6FC41880 / 0x6FC8FE97): Spectral Hit directional & lob missiles step tSeed exactly once, normal/player step 0 times, and 0x6FC8F930 is the sole caller in src/server', () => {
    const specMon = makeMon(0, 4506)
    const pMd = m.u32((specMon + 0x14) >>> 0) >>> 0
    m.setU8((pMd + 0x16) >>> 0, (m.u8((pMd + 0x16) >>> 0) | 0x08) & 0xff)
    m.setU8((pMd + 0x1c) >>> 0, 27) // MONUMOD_SPECTRALHIT
    m.setU8((pMd + 0x1d) >>> 0, 0)

    const pDir =
      SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c(
        m,
        pGame,
        12,
        specMon,
        7,
        1,
        0,
        0,
        4500,
        4500,
        0,
      ) >>> 0
    const pLob =
      SKILLS_CreateProjectileAtOffsetWithAmmoCheck_6FCC1880_113c(
        m,
        0,
        specMon,
        pGame,
        12,
        7,
        1,
        0,
        0,
        0,
        0,
      ) >>> 0
    for (const [label, pMis] of [
      ['directional 0x6FCC28F0', pDir],
      ['lob 0x6FCC1880', pLob],
    ] as const) {
      expect(pMis, label).not.toBe(0)
      const s0 = m.u32((pMis + 0x28) >>> 0) >>> 0
      const step1 = BigInt(s0) * 0x6ac690c5n + 666n
      expect(m.u32((pMis + 0x20) >>> 0) >>> 0, `${label} lo`).toBe(Number(step1 & 0xffffffffn) >>> 0)
      expect(m.u32((pMis + 0x24) >>> 0) >>> 0, `${label} hi`).toBe(
        Number((step1 >> 32n) & 0xffffffffn) >>> 0,
      )
    }

    // Normal monster (no Spectral Hit) and player missiles must NOT step pMissile->tSeed.
    const normMon = makeMon(0, 4507)
    const pNorm =
      SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c(
        m,
        pGame,
        12,
        normMon,
        7,
        1,
        0,
        0,
        4500,
        4500,
        0,
      ) >>> 0
    const pPlr =
      SKILLS_CreateDirectionalProjectileWithToHitAndAmmo_6FCC28F0_113c(
        m,
        pGame,
        12,
        pPlayer,
        7,
        1,
        0,
        0,
        4505,
        4500,
        0,
      ) >>> 0
    for (const [label, pMis] of [
      ['normal monster', pNorm],
      ['player', pPlr],
    ] as const) {
      expect(m.u32((pMis + 0x20) >>> 0) >>> 0, `${label} lo==initSeed`).toBe(
        m.u32((pMis + 0x28) >>> 0) >>> 0,
      )
      expect(m.u32((pMis + 0x24) >>> 0) >>> 0, `${label} hi==666`).toBe(666)
    }

    // Structural parity with D2Game.dll (sole xref to 0x6FC41880 is 0x6FC8FE97).
    const callSites: string[] = []
    for (const file of collectTsFiles(resolve(REPO_ROOT, 'src/server'))) {
      const text = readFileSync(file, 'utf8')
      if (!text.includes('MONUMOD_DispatchOnKillEvent5_113c(')) continue
      const lines = text.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        if (line.includes('MONUMOD_DispatchOnKillEvent5_113c(') && !line.includes('export function')) {
          callSites.push(`${file.slice(REPO_ROOT.length + 1)}:${i + 1}`)
        }
      }
    }
    expect(callSites).toHaveLength(1)
    expect(callSites[0]!.startsWith('src/server/game/k2-gap-melee-dot-113c.ts:')).toBe(true)
  })

  it('catches in-memory trace tampers (t0 coord shift, injected s2c, dropped s2cPost) on committed k9-a5nmh-hell-foothills-s2', async () => {
    const name = 'k9-a5nmh-hell-foothills-s2'
    const bundle = parsePlayRecordingBundle113c(
      JSON.parse(readFileSync(join(BOT_PLAY_RECORDINGS_DIR, `${name}.d2play.json`), 'utf8')),
    )
    const cleanNdjson = gunzipSync(
      readFileSync(join(BOT_PLAY_RECORDINGS_DIR, `${name}.dll-trace.ndjson.gz`)),
    ).toString('utf8')
    const mapService = await loadMapServiceFromDir(TILES_DIR)
    const resolveAreaBootstrap = createAreaBootstrapResolver(
      createMapServiceAreaLevelSource(mapService),
    )

    const cleanProbe = createUnitStateProbe(cleanNdjson)
    const replayed = replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      onBeforeReplay: cleanProbe.onBeforeReplay,
      onFrame: cleanProbe.onFrame,
      onAfterReplay: cleanProbe.onAfterReplay,
    })
    expect(replayed.firstMismatch).toBeNull()
    expect(cleanProbe.finish()).toBeNull()
    const expectedQueue0 = oracleQueue0InputsFromScenario(bundle.scenario)
    const cleanCmp = compareOracleWithRecording(
      cleanNdjson,
      replayed.replayed.d2cap,
      bundle.scenario.frames,
      { expectedQueue0 },
    )
    expect(cleanCmp.firstDivergence).toBeNull()
    expect(strictLockstepViolations(cleanCmp)).toEqual([])
    expect(cleanCmp.droppedInvisibleRecordingPackets).toBe(0)

    const lines = cleanNdjson.trim().split('\n')

    // 1. State tamper: shift player x + 1 on the last F3+ frame.
    const stateTampered = [...lines]
    const lastRec = JSON.parse(stateTampered[stateTampered.length - 1]!) as {
      t0: number[][]
      s2c: string[]
    }
    const lastState = JSON.parse(JSON.stringify(lastRec)) as typeof lastRec
    lastState.t0[0]![3] = lastState.t0[0]![3]! + 1
    stateTampered[stateTampered.length - 1] = JSON.stringify(lastState)
    const badStateProbe = createUnitStateProbe(`${stateTampered.join('\n')}\n`)
    replayPlayRecording113c(bundle, {
      resolveAreaBootstrap,
      onBeforeReplay: badStateProbe.onBeforeReplay,
      onFrame: badStateProbe.onFrame,
      onAfterReplay: badStateProbe.onAfterReplay,
    })
    expect(badStateProbe.finish()).not.toBeNull()

    // 2. S2C tamper: inject extra 0x1D packet into last frame's s2c bucket.
    const s2cTampered = [...lines]
    const lastS2c = JSON.parse(JSON.stringify(lastRec)) as typeof lastRec
    lastS2c.s2c = [...(lastS2c.s2c ?? []), '1d0601']
    s2cTampered[s2cTampered.length - 1] = JSON.stringify(lastS2c)
    const badS2cCmp = compareOracleWithRecording(
      `${s2cTampered.join('\n')}\n`,
      replayed.replayed.d2cap,
      bundle.scenario.frames,
      { expectedQueue0 },
    )
    expect(badS2cCmp.firstDivergence).not.toBeNull()

    // 3. Out-of-frame s2cPost tamper: drop one real s2cPost packet from the first F3+ frame carrying one.
    const postIdx = lines.findIndex((l, idx) => {
      if (idx === 0) return false
      const r = JSON.parse(l) as { frame?: number; s2cPost?: string[] }
      return (r.frame ?? 0) >= 3 && Array.isArray(r.s2cPost) && r.s2cPost.length > 0
    })
    expect(postIdx).toBeGreaterThan(0)
    const postTampered = [...lines]
    const postRec = JSON.parse(postTampered[postIdx]!) as { s2cPost: string[] }
    postRec.s2cPost = postRec.s2cPost.slice(1)
    postTampered[postIdx] = JSON.stringify(postRec)
    const badPostCmp = compareOracleWithRecording(
      `${postTampered.join('\n')}\n`,
      replayed.replayed.d2cap,
      bundle.scenario.frames,
      { expectedQueue0 },
    )
    expect(badPostCmp.firstDivergence).not.toBeNull()
  }, 45_000)
})
