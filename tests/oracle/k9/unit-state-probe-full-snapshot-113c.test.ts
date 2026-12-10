import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

import { createMapServiceAreaLevelSource } from '../../../src/client/map/map-service-area-source.ts'
import {
  STATLIST_AllocList113c,
  STATLIST_GetStatListFromUnitAndState113c,
  STATLIST_InsertSubList113c,
  STATLIST_SetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import {
  getFrameDmgObserver113c,
  getFrameDotObserver113c,
  registerFrameDmgObserver113c,
  type FrameDmgEvent113c,
} from '../../../src/d2kern-113c/game/frame-observers-113c.ts'
import { SUNITDMG_ApplyResistancesAndAbsorb113c } from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import {
  SUNITDMG_ExecuteMissileOrMeleeDmg113c,
  getOrHydrateSliceWorld113c,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import { D2DamageStrc, D2DamageStrc_SIZE } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import {
  LocalKernelD2gsAdapter113c,
  parsePlayRecordingBundle113c,
  replayPlayRecording113c,
  type PlayRecordingBundle113c,
} from '../../../src/server/index.ts'
import { createAreaBootstrapResolver } from '../../../src/server/world/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../../../tools/lib/node-map-loader.ts'
import { classifyUnitStateDivergence } from '../../../tools/oracle/cluster-play-divergences.ts'
import { createUnitStateProbe, type OracleUnitStateDivergence } from '../../../tools/oracle/import-play-recording.ts'
import {
  ORACLE_STATE_COUNT_113C,
  diffFrame113c,
  diffFullFrameSnapshot113c,
  sampleUnitActiveStates113c,
} from '../../../tools/oracle/lib/kernel-frame-sampler.ts'
import { diffItemFrameRows, parseTrace, type TraceFrame } from '../../../tools/oracle/lib/trace-diff.ts'
import { runK6S2Replay113c } from '../../../tools/oracle/k6-s2/k6-s2-replay.ts'

const REPO_ROOT = resolve(import.meta.dirname, '../../..')
const MANUAL_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/recordings')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')

function loadManualFixture(name: string): {
  bundle: PlayRecordingBundle113c
  traceText: string
} {
  const bundle = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(resolve(MANUAL_DIR, `${name}.d2play.json`), 'utf8')),
  )
  const traceText = gunzipSync(
    readFileSync(resolve(MANUAL_DIR, `${name}.dll-trace.ndjson.gz`)),
  ).toString('utf8')
  return { bundle, traceText }
}

function truncateBundle(bundle: PlayRecordingBundle113c, maxFrame: number): PlayRecordingBundle113c {
  return {
    ...bundle,
    scenario: {
      ...bundle.scenario,
      frames: maxFrame,
      inputs: bundle.scenario.inputs.filter((inp) => inp.frame <= maxFrame),
    },
  }
}

function tamperTraceFrame(
  traceText: string,
  targetFrame: number,
  mutate: (frameObj: Record<string, unknown>) => void,
): string {
  const lines = traceText.split('\n')
  const out: string[] = []
  let found = false
  for (const line of lines) {
    if (!line.trim()) continue
    const obj = JSON.parse(line) as Record<string, unknown>
    if (obj.frame === targetFrame) {
      mutate(obj)
      found = true
    }
    out.push(JSON.stringify(obj))
  }
  if (!found) throw new Error(`Target frame ${targetFrame} not found in trace`)
  return `${out.join('\n')}\n`
}

describe('[#2095] Full-snapshot play-recording state probe & kernel parity regressions', () => {
  const mapServicePromise = loadMapServiceFromDir(TILES_DIR)
  const getResolver = async () =>
    createAreaBootstrapResolver(createMapServiceAreaLevelSource(await mapServicePromise))

  it('catches single-field tampering on every F3+ snapshot field (level, stat0..15, t1, t3, t4 scalar/triple, gs, st, dot, dmg)', async () => {
    const resolveAreaBootstrap = await getResolver()
    const { bundle, traceText } = loadManualFixture('nec-pb')
    const shortBundle = truncateBundle(bundle, 5)
    const combatBundle = truncateBundle(bundle, 405)

    const runWithTrace = (b: PlayRecordingBundle113c, txt: string): OracleUnitStateDivergence | null => {
      const probe = createUnitStateProbe(txt)
      replayPlayRecording113c(b, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      const first = probe.finish()
      expect(getFrameDotObserver113c()).toBeNull()
      expect(getFrameDmgObserver113c()).toBeNull()
      return first
    }

    // Baseline untampered replay through F405 (covers t0, t1, t3@397, t4, gs, st, dot@3, dmg@401)
    expect(runWithTrace(combatBundle, traceText)).toBeNull()

    const parsed = parseTrace(traceText)
    const f3 = parsed.frames.get(3)!
    const playerId = f3.t0![0]![0]!
    const firstMonId = f3.t1![0]![0]!
    const itemWithStats = f3.t4!.find((r) => r.length > parsed.header.itemFields!.length)!
    const itemWithStatsId = itemWithStats[0]!
    const firstStatTripleId = itemWithStats[parsed.header.itemFields!.length]!
    const firstStatTripleParam = itemWithStats[parsed.header.itemFields!.length + 1]!

    // 1. t0 level (column 7)
    const t0LevelDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const t0 = o.t0 as number[][]
        t0[0]![7] = t0[0]![7]! + 1
      }),
    )
    expect(t0LevelDiff).toMatchObject({ frame: 4, kind: 't0', unitType: 0, field: 'level', unitId: playerId })

    // 2. t0 stat0..15 (test representative vitals/exp/gold/attributes via live probe + all 14 statIds via diffFullFrameSnapshot113c)
    for (const statId of [0, 6, 8, 13, 14]) {
      const col = parsed.header.unitFields.length + parsed.header.statIds.indexOf(statId)
      const statDiff = runWithTrace(
        shortBundle,
        tamperTraceFrame(traceText, 4, (o) => {
          const t0 = o.t0 as number[][]
          t0[0]![col] = t0[0]![col]! + 1
        }),
      )
      expect(statDiff).toMatchObject({
        frame: 4,
        kind: 't0',
        unitType: 0,
        field: `stat${statId}`,
        unitId: playerId,
      })
    }
    // Verify EVERY statId in header.statIds is checked by diffFullFrameSnapshot113c
    for (let sIdx = 0; sIdx < parsed.header.statIds.length; sIdx++) {
      const statId = parsed.header.statIds[sIdx]!
      const col = parsed.header.unitFields.length + sIdx
      const tampered: TraceFrame = structuredClone(f3)
      tampered.t0![0]![col] = tampered.t0![0]![col]! + 1
      const d = diffFullFrameSnapshot113c(tampered, f3, parsed.header)
      expect(d).toMatchObject({ frame: 3, kind: 't0', unitType: 0, field: `stat${statId}`, unitId: playerId })
    }

    // 3. t1 level & stat6
    const t1LevelDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const t1 = o.t1 as number[][]
        t1[0]![7] = t1[0]![7]! + 1
      }),
    )
    expect(t1LevelDiff).toMatchObject({ frame: 4, kind: 't1', unitType: 1, field: 'level', unitId: firstMonId })

    const t1HpCol = parsed.header.unitFields.length + parsed.header.statIds.indexOf(6)
    const t1HpDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const t1 = o.t1 as number[][]
        t1[0]![t1HpCol] = t1[0]![t1HpCol]! + 1
      }),
    )
    expect(t1HpDiff).toMatchObject({ frame: 4, kind: 't1', unitType: 1, field: 'stat6', unitId: firstMonId })

    // 4. t4 scalar field (itemFlags) & trailing [statId, param, value] triple
    const itemFlagsCol = parsed.header.itemFields!.indexOf('itemFlags')
    const t4ScalarDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const t4 = o.t4 as number[][]
        const row = t4.find((r) => r[0] === itemWithStatsId)!
        row[itemFlagsCol] = (row[itemFlagsCol]! ^ 1) >>> 0
      }),
    )
    expect(t4ScalarDiff).toMatchObject({
      frame: 4,
      kind: 't4',
      unitType: 4,
      field: 'itemFlags',
      unitId: itemWithStatsId,
    })

    const t4StatDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const t4 = o.t4 as number[][]
        const row = t4.find((r) => r[0] === itemWithStatsId)!
        const valCol = parsed.header.itemFields!.length + 2
        row[valCol] = row[valCol]! + 1
      }),
    )
    expect(t4StatDiff).toMatchObject({
      frame: 4,
      kind: 't4',
      unitType: 4,
      field: `stat(${firstStatTripleId}:${firstStatTripleParam})`,
      unitId: itemWithStatsId,
    })

    // 5. gs (game RNG seed)
    const gsDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const gs = o.gs as [number, number]
        gs[0] = (gs[0] + 1) >>> 0
      }),
    )
    expect(gsDiff).toMatchObject({ frame: 4, kind: 'gs', unitType: null, field: 'gs', unitId: null })

    // 6. st (active unit states via D2Common.#10871)
    const stDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const st = o.st as number[][]
        st[0]!.push(182)
      }),
    )
    expect(stDiff).toMatchObject({ frame: 4, kind: 'st', unitType: null, field: 'st' })

    // 7. dot (HP regen / DoT ticks at F4)
    const dotDiff = runWithTrace(
      shortBundle,
      tamperTraceFrame(traceText, 4, (o) => {
        const dot = o.dot as number[][]
        dot[0]![3] = dot[0]![3]! + 1
      }),
    )
    expect(dotDiff).toMatchObject({ frame: 4, kind: 'dot', unitType: null, field: 'dot[0]', unitId: playerId })

    // 8. t3 missile row at F397
    const f397 = parsed.frames.get(397)!
    const missileId = f397.t3![0]![0]!
    const t3Diff = runWithTrace(
      combatBundle,
      tamperTraceFrame(traceText, 397, (o) => {
        const t3 = o.t3 as number[][]
        t3[0]![3] = t3[0]![3]! + 1
      }),
    )
    expect(t3Diff).toMatchObject({ frame: 397, kind: 't3', unitType: 3, field: 'x', unitId: missileId })

    // 9. dmg raw[5] and ret at F401
    const f401 = parsed.frames.get(401)!
    const dmgDefId = f401.dmg![0]!.def[1]
    const dmgRawDiff = runWithTrace(
      combatBundle,
      tamperTraceFrame(traceText, 401, (o) => {
        const dmg = o.dmg as Array<{ raw: number[] }>
        dmg[0]!.raw[5] = (dmg[0]!.raw[5]! + 1) >>> 0
      }),
    )
    expect(dmgRawDiff).toMatchObject({
      frame: 401,
      kind: 'dmg',
      unitType: null,
      field: 'dmg[0].raw[5]',
      unitId: dmgDefId,
    })

    // Also verify every dmg subfield (att, def, hp, ret, raw[0..17], count) via diffFullFrameSnapshot113c
    const dmgSubfieldCases: Array<{
      mutate: (f: TraceFrame) => void
      expectedField: string
    }> = [
      { mutate: (f) => { f.dmg![0]!.att[1] += 1 }, expectedField: 'dmg[0].att' },
      { mutate: (f) => { f.dmg![0]!.def[0] += 1 }, expectedField: 'dmg[0].def' },
      { mutate: (f) => { f.dmg![0]!.hp[0] += 1 }, expectedField: 'dmg[0].hp' },
      { mutate: (f) => { f.dmg![0]!.ret += 1 }, expectedField: 'dmg[0].ret' },
      { mutate: (f) => { f.dmg![0]!.raw[0] ^= 2 }, expectedField: 'dmg[0].raw[0]' },
      { mutate: (f) => { f.dmg![0]!.raw[11] += 1 }, expectedField: 'dmg[0].raw[11]' },
      { mutate: (f) => { f.dmg!.pop() }, expectedField: 'dmg.count' },
    ]
    for (const tc of dmgSubfieldCases) {
      const tampered = structuredClone(f401)
      tc.mutate(tampered)
      const d = diffFullFrameSnapshot113c(tampered, f401, parsed.header)
      expect(d?.kind).toBe('dmg')
      expect(d?.field).toBe(tc.expectedField)
    }
  }, 60_000)

  it('unconditionally uninstalls dot/dmg observers when onFrame throws and guards against un-armed onFrame', async () => {
    const resolveAreaBootstrap = await getResolver()
    const { bundle, traceText } = loadManualFixture('nec-pb')
    const shortBundle = truncateBundle(bundle, 5)

    // 1. Throw mid-replay -> onAfterReplay runs in finally and clears both observers
    const probe = createUnitStateProbe(traceText)
    expect(() =>
      replayPlayRecording113c(shortBundle, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: (adapter) => {
          probe.onFrame(adapter)
          if (adapter.bridge.frame === 3) {
            expect(getFrameDotObserver113c()).not.toBeNull()
            expect(getFrameDmgObserver113c()).not.toBeNull()
            throw new Error('synthetic mid-replay abort')
          }
        },
        onAfterReplay: probe.onAfterReplay,
      }),
    ).toThrow('synthetic mid-replay abort')
    expect(getFrameDotObserver113c()).toBeNull()
    expect(getFrameDmgObserver113c()).toBeNull()

    // 2. Calling onFrame at F3 without onBeforeReplay throws immediately instead of silently missing dot/dmg
    const unarmed = createUnitStateProbe(traceText)
    expect(() =>
      replayPlayRecording113c(shortBundle, {
        resolveAreaBootstrap,
        onFrame: unarmed.onFrame,
      }),
    ).toThrow(/onBeforeReplay was not invoked/)
    unarmed.dispose()
    expect(getFrameDotObserver113c()).toBeNull()
    expect(getFrameDmgObserver113c()).toBeNull()
  }, 30_000)

  it('sampleUnitActiveStates113c matches brute-force D2Common.#10871 (0..182) loop identically', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    const m = adapter.bridge.m
    const pPlayer = adapter.handle.getPlayerPtr()

    const pStatListEx = m.u32((pPlayer + 0x5c) >>> 0) >>> 0
    expect(pStatListEx).toBeGreaterThan(0)
    // Attach several active state lists (including unsorted, duplicate state id, state 0, and out-of-range state 183)
    for (const st of [100, 12, 12, 182, 0, 183, 1, 55]) {
      const pList = STATLIST_AllocList113c(m, 0x02, 0, 0, st, 0)
      STATLIST_InsertSubList113c(m, pStatListEx, pList)
    }

    const bruteForce: number[] = []
    for (let st = 0; st < ORACLE_STATE_COUNT_113C; st++) {
      if (STATLIST_GetStatListFromUnitAndState113c(m, pPlayer, st) !== 0) {
        bruteForce.push(st)
      }
    }
    const fast = sampleUnitActiveStates113c(m, pPlayer, ORACLE_STATE_COUNT_113C)
    expect(fast).toEqual(bruteForce)
    expect(fast).toContain(1)
    expect(fast).toContain(12)
    expect(fast).toContain(55)
    expect(fast).toContain(100)
    expect(fast).toContain(182)
    expect(fast).not.toContain(0)
    expect(fast).not.toContain(183)
  })

  it('classifyUnitStateDivergence classifies all 8 snapshot kinds cleanly', () => {
    expect(
      classifyUnitStateDivergence({
        frame: 4,
        kind: 't0',
        unitType: 0,
        field: 'level',
        unitId: 1,
        oracle: ['1,2,5,100,100,1,2,1,10,10'],
        kernel: ['1,2,5,100,100,1,2,2,10,10'],
      }),
    ).toMatchObject({ unitType: 't0', fieldSignature: 'level', fields: ['level'] })

    expect(
      classifyUnitStateDivergence({
        frame: 4,
        kind: 't0',
        unitType: 0,
        field: 'stat8',
        unitId: 1,
        oracle: ['1,4,5,100,100,1,2,1,15514'],
        kernel: ['1,4,5,100,100,1,2,1,15481'],
      }),
    ).toMatchObject({ unitType: 't0', fieldSignature: 'stat', fields: ['stat'] })

    expect(
      classifyUnitStateDivergence({
        frame: 397,
        kind: 't3',
        unitType: 3,
        field: 'x',
        unitId: 9,
        oracle: ['9,100,1,200,300,0,0,-1'],
        kernel: ['9,100,1,201,300,0,0,-1'],
      }),
    ).toMatchObject({ unitType: 't3', fieldSignature: 'x/y', fields: ['x/y'] })

    expect(
      classifyUnitStateDivergence({
        frame: 4,
        kind: 't4',
        unitType: 4,
        field: 'stat(7:0)',
        unitId: 11,
        oracle: ['11,10,1,0,0,7,0,100'],
        kernel: ['11,10,1,0,0,7,0,101'],
      }),
    ).toMatchObject({ unitType: 't4', fieldSignature: 'item:stat(7:0)', fields: ['item'] })

    expect(
      classifyUnitStateDivergence({
        frame: 4,
        kind: 'gs',
        unitType: null,
        field: 'gs',
        unitId: null,
        oracle: ['1,2'],
        kernel: ['1,3'],
      }),
    ).toMatchObject({ unitType: 'gs', fieldSignature: 'gs', fields: ['seed'] })

    expect(
      classifyUnitStateDivergence({
        frame: 4,
        kind: 'st',
        unitType: null,
        field: 'st',
        unitId: 1,
        oracle: ['0:1:12'],
        kernel: ['0:1:12,182'],
      }),
    ).toMatchObject({ unitType: 'st', fieldSignature: 'st', fields: ['state'] })

    expect(
      classifyUnitStateDivergence({
        frame: 4,
        kind: 'dot',
        unitType: null,
        field: 'dot[0]',
        unitId: 1,
        oracle: ['0,1,100,120'],
        kernel: ['0,1,100,121'],
      }),
    ).toMatchObject({ unitType: 'dot', fieldSignature: 'dot[0]', fields: ['dot'] })

    expect(
      classifyUnitStateDivergence({
        frame: 401,
        kind: 'dmg',
        unitType: null,
        field: 'dmg[0].raw[5]',
        unitId: 1,
        oracle: ['{"raw":[32,5,317,0,0,2]}'],
        kernel: ['{"raw":[32,5,317,0,0,1]}'],
      }),
    ).toMatchObject({ unitType: 'dmg', fieldSignature: 'dmg[0].raw[5]', fields: ['dmg'] })
  })

  it('pins Frame-2 vitals parity (0x6FD0CC90 savedHp/savedMana + EVENT 3 + dual 0x6FCF51A0) across bar-combat-1, nec-pb, pal-deffensive, sor-ice', async () => {
    const resolveAreaBootstrap = await getResolver()
    for (const name of ['bar-combat-1', 'nec-pb', 'pal-deffensive', 'sor-ice']) {
      const { bundle, traceText } = loadManualFixture(name)
      const shortBundle = truncateBundle(bundle, 5)
      const probe = createUnitStateProbe(traceText)
      replayPlayRecording113c(shortBundle, {
        resolveAreaBootstrap,
        onBeforeReplay: probe.onBeforeReplay,
        onFrame: probe.onFrame,
        onAfterReplay: probe.onAfterReplay,
      })
      expect(probe.finish(), `${name} F3..F5 full snapshot`).toBeNull()
    }
  }, 30_000)

  it('pins SUNITDMG_ApplyResistancesAndAbsorb (0x6FCFC0B0 / 0x6FD22AB0): leaves dwBurnDamage (+0x14) untouched and keeps dwPoisLen (+0x2C) when dwPoisDamage == 0', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 1 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const pPlayer = adapter.handle.getPlayerPtr()
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0,
      x: 4504,
      y: 4500,
      hp: 500,
      maxHp: 500,
    })

    // Give defender 75% Fire Resistance (stat 39) and 0% PLR (stat 110)
    STATLIST_SetUnitStat113c(m, pPlayer, 39, 75, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 110, 0, 0)

    const pDmg = m.alloc(D2DamageStrc_SIZE) >>> 0
    m.fill(pDmg, D2DamageStrc_SIZE, 0)
    m.set(pDmg, D2DamageStrc.dwPhysDamage, 400)
    m.set(pDmg, D2DamageStrc.dwBurnDamage, 2)
    m.set(pDmg, D2DamageStrc.dwPoisDamage, 0)
    m.set(pDmg, D2DamageStrc.dwPoisLen, 300)

    const observed: FrameDmgEvent113c[] = []
    registerFrameDmgObserver113c((ev) => observed.push(ev))
    try {
      const ret = SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmg, pGame)
      expect(ret).toBe(400)
      expect(m.get(pDmg, D2DamageStrc.dwBurnDamage)).toBe(2)
      expect(m.get(pDmg, D2DamageStrc.dwPoisLen)).toBe(300)
      expect(observed).toHaveLength(1)
      expect(observed[0]!.raw[5]).toBe(2)
      expect(observed[0]!.raw[11]).toBe(300)
      expect(observed[0]!.ret).toBe(400)
    } finally {
      registerFrameDmgObserver113c(null)
    }
  })

  it('pins SUNITDMG_ExecuteMissileOrMeleeDmg113c melee dwHitFlags (monster=0x20, player=0x22) and dwBurnDamage (+0x13C >> 7 = 2)', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ areaId: 2, x: 4500, y: 4500, classId: 4 })
    const m = adapter.bridge.m
    const pGame = adapter.bridge.pGame
    const world = getOrHydrateSliceWorld113c(m, pGame)
    const pPlayer = adapter.handle.getPlayerPtr()
    const { pMonster } = adapter.bridge.createKernelMonsterInRoom({
      classId: 0,
      x: 4502,
      y: 4500,
      hp: 5000,
      maxHp: 5000,
    })

    // Ensure guaranteed to-hit by setting high attack rating / level on both sides
    STATLIST_SetUnitStat113c(m, pMonster, 19, 10000, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 19, 10000, 0)
    STATLIST_SetUnitStat113c(m, pMonster, 31, 0, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, 31, 0, 0)

    const observed: FrameDmgEvent113c[] = []
    registerFrameDmgObserver113c((ev) => observed.push(ev))
    try {
      // Monster melee -> delegates fill to SUNITDMG_AllocCombat (0x6FCFDDE0): dwHitFlags = 0x20 (32), dwBurnDamage = 2
      for (let i = 0; i < 8 && observed.length === 0; i++) {
        SUNITDMG_ExecuteMissileOrMeleeDmg113c(world, pMonster, pPlayer, 0, 0)
      }
      const monEventCount = observed.length
      expect(monEventCount).toBeGreaterThan(0)
      // Player melee -> sets dwHitFlags |= 0x02 before SUNITDMG_FillDamageValues (0x6FCC2D54): dwHitFlags = 0x22 (34), dwBurnDamage = 2
      for (let i = 0; i < 8 && observed.length === monEventCount; i++) {
        SUNITDMG_ExecuteMissileOrMeleeDmg113c(world, pPlayer, pMonster, 0, 0)
      }
      expect(observed.length).toBeGreaterThan(monEventCount)
      expect(observed[0]!.raw[0]).toBe(32)
      expect(observed[0]!.raw[5]).toBe(2)
      expect(observed[monEventCount]!.raw[0]).toBe(34)
      expect(observed[monEventCount]!.raw[5]).toBe(2)
    } finally {
      registerFrameDmgObserver113c(null)
    }
  })

  it('rejects duplicate unit/item/state IDs in diffFullFrameSnapshot113c, diffFrame113c, and diffItemFrameRows', () => {
    const { traceText } = loadManualFixture('nec-pb')
    const parsed = parseTrace(traceText)
    const f3 = parsed.frames.get(3)!
    const f397 = parsed.frames.get(397)!

    // Duplicate t0 row in actual (corrupted first row + good second row with same id must NOT be masked)
    const dupT0Actual = structuredClone(f3)
    const badPlayerRow = [...dupT0Actual.t0![0]!]
    badPlayerRow[3] = badPlayerRow[3]! + 99
    dupT0Actual.t0 = [badPlayerRow, ...dupT0Actual.t0!]
    expect(diffFullFrameSnapshot113c(f3, dupT0Actual, parsed.header)).toMatchObject({
      frame: 3,
      kind: 't0',
      unitType: 0,
      field: 'duplicate-id',
      unitId: f3.t0![0]![0]!,
    })
    expect(diffFrame113c(f3, dupT0Actual, parsed.header, 'strict')).toMatchObject({
      frame: 3,
      key: 't0',
      field: 'duplicate-id',
      id: f3.t0![0]![0]!,
    })

    // Duplicate t1 row in golden
    const dupT1Gold = structuredClone(f3)
    dupT1Gold.t1 = [dupT1Gold.t1![0]!, ...dupT1Gold.t1!]
    expect(diffFullFrameSnapshot113c(dupT1Gold, f3, parsed.header)).toMatchObject({
      frame: 3,
      kind: 't1',
      unitType: 1,
      field: 'duplicate-id',
      unitId: f3.t1![0]![0]!,
    })

    // Duplicate t3 missile row in actual
    const dupT3Actual = structuredClone(f397)
    dupT3Actual.t3 = [dupT3Actual.t3![0]!, ...dupT3Actual.t3!]
    expect(diffFullFrameSnapshot113c(f397, dupT3Actual, parsed.header)).toMatchObject({
      frame: 397,
      kind: 't3',
      unitType: 3,
      field: 'duplicate-id',
      unitId: f397.t3![0]![0]!,
    })

    // Duplicate t4 item row in actual & golden
    const dupT4Actual = structuredClone(f3)
    const badItemRow = [...dupT4Actual.t4![0]!]
    badItemRow[1] = badItemRow[1]! + 1
    dupT4Actual.t4 = [badItemRow, ...dupT4Actual.t4!]
    expect(diffItemFrameRows(f3.t4, dupT4Actual.t4, parsed.header.itemFields!, 'strict')).toMatchObject({
      key: 't4',
      field: 'duplicate-id',
      id: f3.t4![0]![0]!,
    })
    expect(diffFullFrameSnapshot113c(f3, dupT4Actual, parsed.header)).toMatchObject({
      frame: 3,
      kind: 't4',
      unitType: 4,
      field: 'duplicate-id',
      unitId: f3.t4![0]![0]!,
    })
    const dupT4Gold = structuredClone(f3)
    dupT4Gold.t4 = [dupT4Gold.t4![0]!, ...dupT4Gold.t4!]
    expect(diffItemFrameRows(dupT4Gold.t4, f3.t4, parsed.header.itemFields!, 'strict')).toMatchObject({
      key: 't4',
      field: 'duplicate-id',
      id: f3.t4![0]![0]!,
    })

    // Duplicate st row in actual
    const dupStActual = structuredClone(f3)
    dupStActual.st = [dupStActual.st![0]!, ...dupStActual.st!]
    expect(diffFullFrameSnapshot113c(f3, dupStActual, parsed.header)).toMatchObject({
      frame: 3,
      kind: 'st',
      unitType: null,
      field: 'duplicate-id',
      unitId: f3.st![0]![1]!,
    })
  })

  it('pins unarmed Act 5 Barbarian hireling melee damage without double-counting Strength (k6s2-act5-harrogath-shenk-anya F821 = 1248, strictHorizon >= 860)', () => {
    const dmgs: FrameDmgEvent113c[] = []
    registerFrameDmgObserver113c((ev) => dmgs.push(ev))
    let res
    try {
      res = runK6S2Replay113c('k6s2-act5-harrogath-shenk-anya', 2)
    } finally {
      registerFrameDmgObserver113c(null)
    }
    expect(res.bootCheck).toBeNull()
    expect(res.strictHorizon).toBeGreaterThanOrEqual(860)
    const mercHit = dmgs.find((e) => e.att[0] === 1 && e.att[1] === 11 && e.def[0] === 1 && e.def[1] === 13)
    expect(mercHit).toBeDefined()
    expect(mercHit!.ret).toBe(1248)
    expect(mercHit!.raw[0]).toBe(32)
    expect(mercHit!.raw[5]).toBe(2)
  }, 30_000)
})
