/**
 * `#2225` regression tests for Diablo II v1.13c Amazon passive Dodge (13) / Avoid (18) / Evade (29)
 * `PLRMODE_SPECIAL1` (`mode = 13`) entry/exit, partial `SUnitDmgHooks113c` forwarding,
 * deferred end-of-frame `S2C 0x4C` sync ordering (no spurious `S2C 0x0D` `0x12`),
 * `Evade (29)` `0x0200` sound (`S2C 0x2C`), melee `0x08` avoidance flag, and
 * `D2Game:0x6FCFB790` shield-block-before-avoidance ordering.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
} from '../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../src/server-host/index.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../src/server/common/inline-helpers.ts'
import {
  SKILLS_GetUsedSkillMemPort113c,
  STATLIST_GetStatListFromUnitAndStateMemPort113c,
} from '../../src/server/common/k0-d2common-memports.ts'
import {
  PATH_GetTargetUnit113c,
  PATH_SetTargetUnit113c,
  PATH_SetType113c,
} from '../../src/server/common/path.ts'
import {
  SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c,
  SKILLS_GetSkillIdFromSkill113c,
  SKILLS_SetParam0C113c,
} from '../../src/server/common/skills.ts'
import {
  STATES_ToggleGfxStateFlag113c,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import {
  UNITROOM_RefreshUnit113c,
  UNITS_GetBlockChance113c,
  UNITS_GetRoom113c,
} from '../../src/server/common/unit.ts'
import { MISSILE_ApplyDamageStrcToTarget113c } from '../../src/server/game/k2-gap-melee-dot-113c.ts'
import {
  MONSTER_BroadcastEventSoundToClients113c,
  SUNITDMG_ApplySideEffectsAndKill113c,
  SUNITDMG_RollDodgeAvoidEvadeBlock113c,
  SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c,
  SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c,
  SUNITDMG_TriggerBlockEvents113c,
  getDefaultSUnitDmgHooks113c,
  setDefaultSUnitDmgHooks113c,
  type SUnitDmgHooks113c,
} from '../../src/server/game/k2-real-s2c-combat-113c.ts'
import { SKILLS_RollAvoidAndApplySkillDamage_6FCC10B0_113c } from '../../src/server/game/k2-w4b6-113c.ts'
import { PLAYER_TryStartDodgeOrAvoidModeK3_113c } from '../../src/server/game/k3-p52-handlers-113c.ts'
import {
  MONSTER_ClearModeEvents113c,
  SKILLS_SetUsedSkill113c,
} from '../../src/server/game/monster-events.ts'
import { SKILLS_GetRecordPtrFast113c } from '../../src/server/game/regpop-spawn-113c.ts'
import {
  SUNITDMG_ExecuteMissileOrMeleeDmg113c,
  SUNIT_FlushClientRoomUpdatesOnly113c,
  SUNIT_ScheduleModeAnimEvents113c,
  getOrHydrateSliceWorld113c,
} from '../../src/server/game/replay-kernel-113c.ts'
import { EVENT_FreeNode113c, EVENT_SetEventFull113c } from '../../src/server/game/timer-wheel.ts'
import {
  D2ActiveRoomStrc,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2DynamicPathStrc,
  D2EventStrc,
  D2GameStrc,
  D2InventoryStrc,
  D2SkillStrc,
  D2UnitStrc,
  D2UnitStrc_SIZE,
} from '../../src/server/mem/layout.generated.ts'
import type { Memory113c } from '../../src/server/mem/sparse-memory.ts'
import { drainClientS2CPackets113c } from '../../src/server/net/packet-sink.ts'
import { seedNext, seedRoll } from '../../src/server/prng.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../src/server/va-trace-113c.ts'
import { encodeRunToLocation } from '../../tools/oracle/bot/c2s-encoders.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const SAVES_DIR = resolve(HERE, '../fixtures/oracle/saves')

const AMA_PASSIVES_D2S = new Uint8Array(readFileSync(resolve(SAVES_DIR, 'amazon-l40-passives.d2s')))
const AMA_BOW_D2S = new Uint8Array(readFileSync(resolve(SAVES_DIR, 'k9/k9-nm-ama-a1-a5.d2s')))
const AMA_L1_D2S = new Uint8Array(readFileSync(resolve(SAVES_DIR, 'a1-amazon-l1.d2s')))
const ASS_SHADOW_D2S = new Uint8Array(readFileSync(resolve(SAVES_DIR, 't3/b2-ass-shadow.d2s')))
const PAL_AURAS_D2S = new Uint8Array(readFileSync(resolve(SAVES_DIR, 'paladin-l40-auras.d2s')))

const STAT_DEX = 2
const STAT_HP = 6
const STAT_MAXHP = 7
const STAT_PASSIVE_DODGE = 338
const STAT_PASSIVE_AVOID = 339
const STAT_PASSIVE_EVADE = 340
const STAT_PASSIVE_WEAPONBLOCK = 348
const STAT_LAST_LIFE_PCT = 0x160

const SKILL_DODGE = 13
const SKILL_AVOID = 18
const SKILL_EVADE = 29
const SKILL_SMITE = 97

const MISSILE_SPIKE1 = 7
const MISSILE_FETISH_INFERNO1 = 144
const MISSILE_DIABLIGHT = 172

const MON_QUILLRAT1 = 63
const MON_VALKYRIE = 357

const ITEM_TABLES = getDefault113cItemDataTables()

interface HeroContext {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly m: Memory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly pClient: number
  readonly world: ReturnType<typeof getOrHydrateSliceWorld113c>
  readonly pRoom: number
  readonly px: number
  readonly py: number
  readonly playerId: number
}

function buildDualClawAssassinD2s(): Uint8Array {
  const parsed = readD2sSave113c(ASS_SHADOW_D2S)
  const items = parsed.items ?? []
  const mainClaw = items.find((it) => it.location === 1 && it.equippedSlot === 4)
  if (mainClaw === undefined) {
    throw new Error('Expected main-hand claw in b2-ass-shadow.d2s')
  }
  const offHand = items.find((it) => it.location === 1 && it.equippedSlot === 5)
  const nextId = offHand !== undefined ? offHand.id : 14
  const nextGuid =
    offHand !== undefined && offHand.guid !== undefined
      ? offHand.guid
      : ((mainClaw.guid ?? 0x1000) + 0x1111) >>> 0
  const offClaw = {
    ...mainClaw,
    id: nextId,
    itemId: nextId,
    guid: nextGuid,
    bodyLoc: 5,
    equippedSlot: 5,
    gridX: 5,
    x: 5,
  }
  const nextItems = items.filter((it) => !(it.location === 1 && it.equippedSlot === 5))
  nextItems.push(offClaw)
  return writeD2sSave113c({ ...parsed, items: nextItems }, ITEM_TABLES)
}

function bootHero(d2s: Uint8Array, areaId = 2, difficulty: 0 | 1 | 2 = 0): HeroContext {
  const adapter = new LocalKernelD2gsAdapter113c({
    captureOutboxes: true,
    d2s,
    areaId,
    difficulty,
    mapSeed: 12345,
    tables: ITEM_TABLES,
  })
  adapter.stepFrame()
  const m = adapter.bridge.m
  const pGame = adapter.bridge.pGame >>> 0
  const pPlayer = adapter.handle.getPlayerPtr() >>> 0
  const pClient = adapter.handle.pClient >>> 0
  const world = getOrHydrateSliceWorld113c(m, pGame)
  const pRoom = UNITS_GetRoom113c(m, pPlayer) >>> 0
  const pPath = m.get(pPlayer, D2UnitStrc.pPath) >>> 0
  const px = m.get(pPath, D2DynamicPathStrc.wPosX)
  const py = m.get(pPath, D2DynamicPathStrc.wPosY)
  const playerId = m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0
  drainClientS2CPackets113c(m, pClient)
  adapter.bridge.drainUncompressedS2CPackets()
  return { adapter, m, pGame, pPlayer, pClient, world, pRoom, px, py, playerId }
}

function clearAllUnitEvents(m: Memory113c, pGame: number, pUnit: number): void {
  let ev = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  let guard = 0
  while (ev !== 0 && guard++ < 128) {
    const next = m.get(ev, D2EventStrc.pUnitNext) >>> 0
    EVENT_FreeNode113c(m, pGame, ev)
    ev = next
  }
}

function spawnQuietMonster(
  ctx: HeroContext,
  classId: number,
  dx: number,
  dy: number,
  hp = 500,
): { readonly pMonster: number; readonly unitId: number } {
  const spawned = ctx.adapter.bridge.createKernelMonsterInRoom({
    classId,
    x: ctx.px + dx,
    y: ctx.py + dy,
    hp,
    maxHp: hp,
  })
  clearAllUnitEvents(ctx.m, ctx.pGame, spawned.pMonster)
  drainClientS2CPackets113c(ctx.m, ctx.pClient)
  ctx.adapter.bridge.drainUncompressedS2CPackets()
  return { pMonster: spawned.pMonster >>> 0, unitId: spawned.unitId >>> 0 }
}

function listUnitEvents(
  m: Memory113c,
  pUnit: number,
): Array<{ readonly nType: number; readonly dwFrame: number }> {
  const out: Array<{ readonly nType: number; readonly dwFrame: number }> = []
  let ev = m.get(pUnit, D2UnitStrc.pEventFirst) >>> 0
  const seen = new Set<number>()
  while (ev !== 0 && !seen.has(ev)) {
    seen.add(ev)
    out.push({
      nType: m.get(ev, D2EventStrc.nType),
      dwFrame: m.get(ev, D2EventStrc.dwFrame) >>> 0,
    })
    ev = m.get(ev, D2EventStrc.pUnitNext) >>> 0
  }
  return out
}

function allocDamage(
  m: Memory113c,
  wResultFlags: number,
  dwPhysDamage = 256,
  dwDmgTotal = 0,
  dwHitFlags = 0,
): number {
  const pDmg = m.alloc(D2DamageStrc_SIZE) >>> 0
  m.set(pDmg, D2DamageStrc.wResultFlags, wResultFlags & 0xffff)
  m.set(pDmg, D2DamageStrc.dwPhysDamage, dwPhysDamage >>> 0)
  m.set(pDmg, D2DamageStrc.dwDmgTotal, dwDmgTotal >>> 0)
  m.set(pDmg, D2DamageStrc.dwHitFlags, dwHitFlags >>> 0)
  return pDmg
}

function allocMissile(
  m: Memory113c,
  missileId: number,
  ownerType: number,
  ownerId: number,
): number {
  const pMis = m.alloc(D2UnitStrc_SIZE) >>> 0
  m.set(pMis, D2UnitStrc.dwUnitType, 3)
  m.set(pMis, D2UnitStrc.dwClassId, missileId >>> 0)
  m.set(pMis, D2UnitStrc.dwFlags2, 0x400)
  m.set(pMis, D2UnitStrc.dwSourceUnitType, ownerType >>> 0)
  m.set(pMis, D2UnitStrc.dwSourceUnitId, ownerId >>> 0)
  return pMis
}

function withDefaultHooks<T>(hooks: SUnitDmgHooks113c | undefined, fn: () => T): T {
  const prev = getDefaultSUnitDmgHooks113c()
  setDefaultSUnitDmgHooks113c(hooks)
  try {
    return fn()
  } finally {
    setDefaultSUnitDmgHooks113c(prev)
  }
}

function makeDodgeOrAvoidHook(world: HeroContext['world']): SUnitDmgHooks113c {
  return {
    onPlayerDodgeOrAvoid: (mem, pg, pDef, pAtt, wResultFlags) => {
      PLAYER_TryStartDodgeOrAvoidModeK3_113c(
        mem,
        pg,
        pDef,
        pAtt,
        wResultFlags,
        (mInner, pgInner, plr) => {
          SUNIT_ScheduleModeAnimEvents113c(mInner, pgInner, plr, 0, 1)
        },
        (mode, flags) => {
          const pu = world.pathUnitByPtr.get(pDef)
          if (pu !== undefined) {
            pu.dwAnimMode = mode
            pu.dwFlags = flags
          }
        },
      )
    },
  }
}

function setUnitSeed(m: Memory113c, pUnit: number, lo: number, hi: number): void {
  m.set(pUnit, D2UnitStrc.seedLo, lo >>> 0)
  m.set(pUnit, D2UnitStrc.seedHi, hi >>> 0)
}

function getUnitSeed(m: Memory113c, pUnit: number): readonly [number, number] {
  return [m.get(pUnit, D2UnitStrc.seedLo) >>> 0, m.get(pUnit, D2UnitStrc.seedHi) >>> 0]
}

function findSeedForRoll(predicate: (roll0: number) => boolean): readonly [number, number] {
  for (let lo = 1; lo < 10000; lo++) {
    const s = { lo, hi: 666 }
    if (predicate(seedRoll(s, 100))) {
      return [lo, 666]
    }
  }
  throw new Error('Failed to locate deterministic PRNG seed')
}

function countRngDraws(
  before: readonly [number, number],
  after: readonly [number, number],
): number {
  const s = { lo: before[0] >>> 0, hi: before[1] >>> 0 }
  for (let i = 0; i <= 16; i++) {
    if ((s.lo >>> 0) === (after[0] >>> 0) && (s.hi >>> 0) === (after[1] >>> 0)) {
      return i
    }
    seedNext(s)
  }
  return -1
}

function hexU16LE(hex: string, byteOff: number): number {
  const lo = Number.parseInt(hex.slice(byteOff * 2, byteOff * 2 + 2), 16)
  const hi = Number.parseInt(hex.slice(byteOff * 2 + 2, byteOff * 2 + 4), 16)
  return lo | (hi << 8)
}

function hexU32LE(hex: string, byteOff: number): number {
  const b0 = Number.parseInt(hex.slice(byteOff * 2, byteOff * 2 + 2), 16)
  const b1 = Number.parseInt(hex.slice(byteOff * 2 + 2, byteOff * 2 + 4), 16)
  const b2 = Number.parseInt(hex.slice(byteOff * 2 + 4, byteOff * 2 + 6), 16)
  const b3 = Number.parseInt(hex.slice(byteOff * 2 + 6, byteOff * 2 + 8), 16)
  return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0
}

function getUsedSkillId(m: Memory113c, pUnit: number): number {
  const pSkill = SKILLS_GetUsedSkillMemPort113c(m, pUnit) >>> 0
  if (pSkill === 0) return -1
  return SKILLS_GetSkillIdFromSkill113c(m, pSkill, 0, 0) | 0
}

function resetRoomUpdateList(m: Memory113c, pRoom: number, unitsInOrder: readonly number[]): void {
  let prev = 0
  for (let i = unitsInOrder.length - 1; i >= 0; i--) {
    const u = unitsInOrder[i]! >>> 0
    m.set(u, D2UnitStrc.pRoomUpdateNext, prev)
    m.set(u, D2UnitStrc.dwFlags, (m.get(u, D2UnitStrc.dwFlags) | 0x2000) >>> 0)
    prev = u
  }
  m.set(pRoom, D2ActiveRoomStrc.pUpdateList, prev)
}

describe('[#2225] Amazon passive Dodge/Avoid/Evade mode=13, hooks, and S2C sync (1.13c)', () => {
  it('forwards onPlayerDodgeOrAvoid and onPlayerBlock across partial hooks without pulling unrelated default callbacks', () => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer } = ctx
    const { pMonster, unitId: monId } = spawnQuietMonster(ctx, MON_QUILLRAT1, 3, 0)
    m.set(pGame, D2GameStrc.dwGameFrame, 100)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_AVOID, 100, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_DODGE, 100, 0)

    const dodgeFlags: number[] = []
    let blockCalls = 0
    let unexpectedKillCalls = 0
    let unexpectedMonModeCalls = 0
    let unexpectedPoisonCalls = 0

    withDefaultHooks(
      {
        onPlayerDodgeOrAvoid: (_mem, _pg, _def, _att, wFlags) => {
          dodgeFlags.push(wFlags >>> 0)
        },
        onPlayerBlock: () => {
          blockCalls++
        },
        onKillUnit: () => {
          unexpectedKillCalls++
        },
        onMonsterStartMode: () => {
          unexpectedMonModeCalls++
        },
        onApplyPoison: () => {
          unexpectedPoisonCalls++
        },
      },
      () => {
        const partial: SUnitDmgHooks113c = { suppressDirectS2c: true }

        // Direct SUNITDMG_ApplySideEffectsAndKill113c with 0x100 (Avoid) and 0x80 (Dodge)
        SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x100), partial)
        SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x80), partial)
        expect(dodgeFlags).toEqual([0x100, 0x80])

        // Missile path (buildMeleeDotCombatHooks passes a partial SUnitDmgHooks113c)
        const pMis = allocMissile(m, MISSILE_SPIKE1, 1, monId)
        MISSILE_ApplyDamageStrcToTarget113c(m, allocDamage(m, 0x01), pGame, pMis, pPlayer)
        expect(dodgeFlags.length).toBe(3)
        expect((dodgeFlags[2]! & 0x100) !== 0).toBe(true)

        // Radial skill path (0x6FCC10B0) with partial combatHooks
        SKILLS_RollAvoidAndApplySkillDamage_6FCC10B0_113c(
          m,
          pMonster,
          allocDamage(m, 0x01),
          pGame,
          pPlayer,
          partial,
        )
        expect(dodgeFlags.length).toBe(4)
        expect((dodgeFlags[3]! & 0x100) !== 0).toBe(true)

        // SUNITDMG_TriggerBlockEvents113c + 0x10/0x8000 via partial hook
        SUNITDMG_TriggerBlockEvents113c(m, pGame, pPlayer, partial)
        SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x10), partial)
        m.set(pGame, D2GameStrc.dwGameFrame, 150)
        SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x8000), partial)
        expect(blockCalls).toBe(3)
        expect(unexpectedKillCalls).toBe(0)
        expect(unexpectedMonModeCalls).toBe(0)
        expect(unexpectedPoisonCalls).toBe(0)
      },
    )
  })

  it('partial hook does not inherit unrelated default callbacks (onKillUnit / onMonsterStartMode / onApplyPoison)', () => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer } = ctx
    const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 3, 0)
    let unexpectedKill = 0
    let unexpectedMonMode = 0
    let unexpectedPoison = 0
    withDefaultHooks(
      {
        onKillUnit: () => {
          unexpectedKill++
        },
        onMonsterStartMode: () => {
          unexpectedMonMode++
        },
        onApplyPoison: () => {
          unexpectedPoison++
        },
      },
      () => {
        const partial: SUnitDmgHooks113c = { suppressDirectS2c: true }
        SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pMonster, allocDamage(m, 0x02), partial)
      },
    )
    expect(unexpectedKill).toBe(0)
    expect(unexpectedMonMode).toBe(0)
    expect(unexpectedPoison).toBe(0)
  })

  it.each([
    { label: 'site :9672 player 0x4004', site: 'plr4004' as const },
    { label: 'site :9782 monster 0x4004', site: 'mon4004' as const },
    { label: 'site :9801 monster HP delta > 4', site: 'monHpDelta' as const },
    { label: 'site :9616 player death', site: 'plrDeath' as const },
    { label: 'Evade 0x200 sound', site: 'evade200' as const },
    { label: 'standalone hydrated 0x180', site: 'standalone180' as const },
  ])('forwards onUnitFlagsUpdated from k2DefaultSUnitDmgHooks at $label', ({ site }) => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer } = ctx
    const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 3, 0, 100)
    const partial: SUnitDmgHooks113c = { suppressDirectS2c: true }
    const calls: Array<readonly [number, number]> = []

    withDefaultHooks(
      {
        onUnitFlagsUpdated: (_mem, pUnit, nextFlags) => {
          calls.push([pUnit >>> 0, nextFlags >>> 0])
        },
      },
      () => {
        if (site === 'plr4004') {
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x4000), partial)
          expect(calls).toHaveLength(1)
          expect(calls[0]![0]).toBe(pPlayer)
          expect((calls[0]![1] & 0x8000) !== 0).toBe(true)
        } else if (site === 'mon4004') {
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pPlayer, pMonster, allocDamage(m, 0x4000), partial)
          expect(calls).toHaveLength(1)
          expect(calls[0]![0]).toBe(pMonster)
          expect((calls[0]![1] & 0x8000) !== 0).toBe(true)
        } else if (site === 'monHpDelta') {
          STATLIST_SetUnitStat113c(m, pMonster, STAT_MAXHP, 100 << 8, 0)
          STATLIST_SetUnitStat113c(m, pMonster, STAT_HP, 1 << 8, 0)
          STATLIST_SetUnitStat113c(m, pMonster, STAT_LAST_LIFE_PCT, 100, 0)
          SUNITDMG_ApplySideEffectsAndKill113c(
            m,
            pGame,
            pPlayer,
            pMonster,
            allocDamage(m, 0x01, 256, 256),
            partial,
          )
          expect(calls).toHaveLength(1)
          expect(calls[0]![0]).toBe(pMonster)
          expect((calls[0]![1] & 0x8000) !== 0).toBe(true)
        } else if (site === 'plrDeath') {
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x02), partial)
          expect(calls).toHaveLength(1)
          expect(calls[0]![0]).toBe(pPlayer)
          expect(calls[0]![1]).toBe(m.get(pPlayer, D2UnitStrc.dwFlags) >>> 0)
        } else if (site === 'evade200') {
          m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x400) >>> 0)
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x200), partial)
          expect(calls).toHaveLength(1)
          expect(calls[0]![0]).toBe(pPlayer)
          expect((calls[0]![1] & 0x400) !== 0).toBe(true)
        } else {
          const frame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0
          m.set(pPlayer, D2UnitStrc.dwAnimMode, 1)
          m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x01) >>> 0)
          MONSTER_ClearModeEvents113c(m, pGame, pPlayer)
          SUNITDMG_ApplySideEffectsAndKill113c(m, pGame, pMonster, pPlayer, allocDamage(m, 0x100), partial)
          expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
          expect(getUsedSkillId(m, pPlayer)).toBe(SKILL_AVOID)
          const evs = listUnitEvents(m, pPlayer)
          expect(evs.some((e) => e.nType === 6 || e.nType === 7)).toBe(false)
          expect(evs.some((e) => e.nType === 0 && e.dwFrame === frame + 2)).toBe(true)
          expect(evs.some((e) => e.nType === 1 && e.dwFrame === frame + 9)).toBe(true)
          expect(calls).toHaveLength(1)
          expect(calls[0]![0]).toBe(pPlayer)
          expect((calls[0]![1] & 0x01) !== 0).toBe(true)
        }
      },
    )
  })

  it('standalone hydrated 0x180 without any hooks enters mode 13 via PLAYER_StartModeOnUnit113c (Event 0/1, no Event 6/7)', () => {
    const standalone = bootHero(AMA_BOW_D2S)
    const { pMonster: sMon } = spawnQuietMonster(standalone, MON_QUILLRAT1, 4, 0)
    const sFrame = standalone.m.get(standalone.pGame, D2GameStrc.dwGameFrame) >>> 0
    withDefaultHooks(undefined, () => {
      SUNITDMG_ApplySideEffectsAndKill113c(
        standalone.m,
        standalone.pGame,
        sMon,
        standalone.pPlayer,
        allocDamage(standalone.m, 0x100),
      )
    })
    expect(standalone.m.get(standalone.pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
    expect(getUsedSkillId(standalone.m, standalone.pPlayer)).toBe(SKILL_AVOID)
    const sEvs = listUnitEvents(standalone.m, standalone.pPlayer)
    expect(sEvs.some((e) => e.nType === 6 || e.nType === 7)).toBe(false)
    expect(sEvs.some((e) => e.nType === 0 && e.dwFrame === sFrame + 2)).toBe(true)
    expect(sEvs.some((e) => e.nType === 1 && e.dwFrame === sFrame + 9)).toBe(true)
  })

  it.each([
    { label: 'Avoid (18)', resultFlag: 0x100, skillId: SKILL_AVOID },
    { label: 'Dodge (13)', resultFlag: 0x80, skillId: SKILL_DODGE },
  ])(
    '$label interrupting attack mode 7 clears stale Event 1, sets pUsedSkill with dwParam0C|=4, defers 0x4C, and exits at F+9',
    ({ resultFlag, skillId }) => {
      const ctx = bootHero(AMA_BOW_D2S)
      const { adapter, m, pGame, pPlayer, pClient, world, playerId } = ctx
      const { pMonster, unitId: monId } = spawnQuietMonster(ctx, MON_QUILLRAT1, 5, 0)
      const startFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0

      // Put Amazon mid-attack (mode 7) with active bow skill (dwParam0C=0) and stale Event 1 at F+3
      const pAttackSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(m, pPlayer, 0) >>> 0
      expect(pAttackSkill).not.toBe(0)
      SKILLS_SetParam0C113c(m, pAttackSkill, 0)
      SKILLS_SetUsedSkill113c(m, pPlayer, pAttackSkill)
      m.set(pPlayer, D2UnitStrc.dwAnimMode, 7)
      m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x01) >>> 0)
      MONSTER_ClearModeEvents113c(m, pGame, pPlayer)
      EVENT_SetEventFull113c(m, pGame, pPlayer, 1, startFrame + 3, 0, 0, 0)

      withDefaultHooks(makeDodgeOrAvoidHook(world), () => {
        SUNITDMG_ApplySideEffectsAndKill113c(
          m,
          pGame,
          pMonster,
          pPlayer,
          allocDamage(m, resultFlag),
          { suppressDirectS2c: true },
        )
      })

      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
      expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x01) !== 0).toBe(true)
      const pUsed = SKILLS_GetUsedSkillMemPort113c(m, pPlayer) >>> 0
      expect(pUsed).not.toBe(0)
      expect(SKILLS_GetSkillIdFromSkill113c(m, pUsed, 0, 0)).toBe(skillId)
      expect((m.get(pUsed, D2SkillStrc.dwParam0C) & 4) !== 0).toBe(true)

      const evs = listUnitEvents(m, pPlayer)
      expect(evs.some((e) => e.nType === 1 && e.dwFrame === startFrame + 3)).toBe(false)
      expect(evs.some((e) => e.nType === 6 || e.nType === 7)).toBe(false)
      expect(evs.some((e) => e.nType === 0 && e.dwFrame === startFrame + 2)).toBe(true)
      expect(evs.some((e) => e.nType === 1 && e.dwFrame === startFrame + 9)).toBe(true)

      // No immediate mid-frame 0x4C
      expect(drainClientS2CPackets113c(m, pClient)).toEqual([])

      // End-of-frame flush emits 16-byte S2C 0x4C and zero 0x0D
      SUNIT_FlushClientRoomUpdatesOnly113c(world)
      const flushed = drainClientS2CPackets113c(m, pClient)
      const pkt4C = flushed.filter((h) => h.startsWith('4c'))
      expect(pkt4C).toHaveLength(1)
      expect(pkt4C[0]!.length).toBe(32)
      expect(hexU32LE(pkt4C[0]!, 2)).toBe(playerId)
      expect(hexU16LE(pkt4C[0]!, 6)).toBe(skillId)
      expect(Number.parseInt(pkt4C[0]!.slice(18, 20), 16)).toBe(1)
      expect(hexU32LE(pkt4C[0]!, 10)).toBe(monId)
      expect(flushed.filter((h) => h.startsWith('0d'))).toEqual([])

      // Stays in mode 13 through F+8 (does not pop early at F+3), exits to mode 1 at F+9
      for (let i = 1; i <= 8; i++) {
        adapter.stepFrame()
        expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
      }
      adapter.stepFrame()
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(SKILLS_GetUsedSkillMemPort113c(m, pPlayer)).toBe(0)
    },
  )

  it.each([
    { label: 'Avoid (18) via missile', useMissile: true, resultFlag: 0x100 },
    { label: 'Dodge (13) via partial hook', useMissile: false, resultFlag: 0x80 },
  ])(
    '$label from neutral mode 1 ignores C2S 0x03 during F+1..F+8, exits to mode 1 at F+9 (no freeze), and accepts C2S 0x03 afterward',
    ({ useMissile, resultFlag }) => {
      const ctx = bootHero(AMA_BOW_D2S)
      const { adapter, m, pGame, pPlayer, world, px, py } = ctx
      const { pMonster, unitId: monId } = spawnQuietMonster(ctx, MON_QUILLRAT1, 8, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_AVOID, 100, 0)
      const startFrame = m.get(pGame, D2GameStrc.dwGameFrame) >>> 0

      withDefaultHooks(makeDodgeOrAvoidHook(world), () => {
        if (useMissile) {
          const pMis = allocMissile(m, MISSILE_SPIKE1, 1, monId)
          MISSILE_ApplyDamageStrcToTarget113c(m, allocDamage(m, 0x01), pGame, pMis, pPlayer)
        } else {
          SUNITDMG_ApplySideEffectsAndKill113c(
            m,
            pGame,
            pMonster,
            pPlayer,
            allocDamage(m, resultFlag),
            { suppressDirectS2c: true },
          )
        }
      })

      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
      const evs = listUnitEvents(m, pPlayer)
      expect(evs.some((e) => e.nType === 6 || e.nType === 7)).toBe(false)
      expect(evs.some((e) => e.nType === 0 && e.dwFrame === startFrame + 2)).toBe(true)
      expect(evs.some((e) => e.nType === 1 && e.dwFrame === startFrame + 9)).toBe(true)

      for (let i = 1; i <= 8; i++) {
        if (i === 1 || i === 5) {
          adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeRunToLocation(px - 6, py))
        }
        adapter.stepFrame()
        expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
      }

      adapter.stepFrame()
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(SKILLS_GetUsedSkillMemPort113c(m, pPlayer)).toBe(0)

      adapter.bridge.feedC2SPacket(adapter.handle.clientId, encodeRunToLocation(px - 6, py))
      adapter.stepFrame()
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(3)
    },
  )

  it('defers S2C 0x4C to end-of-frame pRoom+0x1C order (0x68 before 0x4C when monster precedes player, and vice versa)', () => {
    const prepareDirtyMonster = (ctx: HeroContext, pMonster: number): void => {
      const pMonPath = ctx.m.get(pMonster, D2UnitStrc.pPath) >>> 0
      PATH_SetType113c(ctx.m, pMonPath, 2)
      PATH_SetTargetUnit113c(ctx.m, pMonPath, ctx.pPlayer)
      ctx.m.set(pMonster, D2UnitStrc.dwAnimMode, 2)
      ctx.m.set(pMonster, D2UnitStrc.dwFlags, (ctx.m.get(pMonster, D2UnitStrc.dwFlags) | 0x01) >>> 0)
    }

    // Monster precedes player in pRoom->pUpdateList -> 0x68 before 0x4C
    const ctx1 = bootHero(AMA_BOW_D2S)
    const { pMonster: mon1 } = spawnQuietMonster(ctx1, MON_QUILLRAT1, 4, 0)
    prepareDirtyMonster(ctx1, mon1)
    ctx1.m.set(ctx1.pPlayer, D2UnitStrc.dwFlags, (ctx1.m.get(ctx1.pPlayer, D2UnitStrc.dwFlags) & ~0x01) >>> 0)
    resetRoomUpdateList(ctx1.m, ctx1.pRoom, [mon1, ctx1.pPlayer])
    drainClientS2CPackets113c(ctx1.m, ctx1.pClient)

    PLAYER_TryStartDodgeOrAvoidModeK3_113c(
      ctx1.m,
      ctx1.pGame,
      ctx1.pPlayer,
      mon1,
      0x100,
      () => {},
    )
    expect(drainClientS2CPackets113c(ctx1.m, ctx1.pClient)).toEqual([])
    SUNIT_FlushClientRoomUpdatesOnly113c(ctx1.world)
    const pkts1 = drainClientS2CPackets113c(ctx1.m, ctx1.pClient)
    const idx68First = pkts1.findIndex((h) => h.startsWith('68'))
    const idx4CAfter = pkts1.findIndex((h) => h.startsWith('4c'))
    expect(idx68First).toBeGreaterThanOrEqual(0)
    expect(idx4CAfter).toBeGreaterThan(idx68First)
    expect(pkts1.filter((h) => h.startsWith('0d'))).toEqual([])

    // Player precedes monster in pRoom->pUpdateList -> 0x4C before 0x68
    const ctx2 = bootHero(AMA_BOW_D2S)
    const { pMonster: mon2 } = spawnQuietMonster(ctx2, MON_QUILLRAT1, 4, 0)
    prepareDirtyMonster(ctx2, mon2)
    ctx2.m.set(
      ctx2.pPlayer,
      D2UnitStrc.dwFlags,
      (ctx2.m.get(ctx2.pPlayer, D2UnitStrc.dwFlags) & ~0x2001) >>> 0,
    )
    resetRoomUpdateList(ctx2.m, ctx2.pRoom, [mon2])
    drainClientS2CPackets113c(ctx2.m, ctx2.pClient)

    PLAYER_TryStartDodgeOrAvoidModeK3_113c(
      ctx2.m,
      ctx2.pGame,
      ctx2.pPlayer,
      mon2,
      0x80,
      () => {},
    )
    expect(drainClientS2CPackets113c(ctx2.m, ctx2.pClient)).toEqual([])
    SUNIT_FlushClientRoomUpdatesOnly113c(ctx2.world)
    const pkts2 = drainClientS2CPackets113c(ctx2.m, ctx2.pClient)
    const idx4CFirst = pkts2.findIndex((h) => h.startsWith('4c'))
    const idx68After = pkts2.findIndex((h) => h.startsWith('68'))
    expect(idx4CFirst).toBeGreaterThanOrEqual(0)
    expect(idx68After).toBeGreaterThan(idx4CFirst)
    expect(pkts2.filter((h) => h.startsWith('0d'))).toEqual([])

    // Live replay-kernel-113c syncPathUnit via SUNITDMG_ExecuteMissileOrMeleeDmg113c keeps dwFlags|=1
    const ctx3 = bootHero(AMA_BOW_D2S)
    const { pMonster: mon3 } = spawnQuietMonster(ctx3, MON_QUILLRAT1, 1, 0)
    STATLIST_SetUnitStat113c(ctx3.m, ctx3.pPlayer, STAT_PASSIVE_DODGE, 100, 0)
    ctx3.m.set(ctx3.pPlayer, D2UnitStrc.dwFlags, (ctx3.m.get(ctx3.pPlayer, D2UnitStrc.dwFlags) & ~0x01) >>> 0)
    drainClientS2CPackets113c(ctx3.m, ctx3.pClient)

    // Retry seeds until melee to-hit succeeds and triggers Dodge (13)
    let triggered = false
    for (let s = 1; s <= 64 && !triggered; s++) {
      setUnitSeed(ctx3.m, mon3, s, 999)
      SUNITDMG_ExecuteMissileOrMeleeDmg113c(ctx3.world, mon3, ctx3.pPlayer, 1000000, 0)
      if (ctx3.m.get(ctx3.pPlayer, D2UnitStrc.dwAnimMode) === 13) {
        triggered = true
      }
    }
    expect(triggered).toBe(true)
    expect((ctx3.m.get(ctx3.pPlayer, D2UnitStrc.dwFlags) & 0x01) !== 0).toBe(true)
    const pu = ctx3.world.pathUnitByPtr.get(ctx3.pPlayer)
    expect(pu).toBeDefined()
    expect(((pu!.dwFlags >>> 0) & 0x01) !== 0).toBe(true)
    expect(drainClientS2CPackets113c(ctx3.m, ctx3.pClient).filter((h) => h.startsWith('4c'))).toEqual([])
    SUNIT_FlushClientRoomUpdatesOnly113c(ctx3.world)
    const pkts3 = drainClientS2CPackets113c(ctx3.m, ctx3.pClient)
    expect(pkts3.filter((h) => h.startsWith('4c'))).toHaveLength(1)
    expect(pkts3.filter((h) => h.startsWith('0d'))).toEqual([])
  })

  it('never emits spurious S2C 0x0D (0x12) for mode 13 while mode 9 block still emits 0x0D (0x12)', () => {
    // Pre-dirty dwFlags |= 1 (already on pRoom->pUpdateList earlier in frame) before Avoid (18)
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer, pClient, world } = ctx
    const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 4, 0)
    UNITROOM_RefreshUnit113c(m, pPlayer)
    m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) | 0x01) >>> 0)
    PLAYER_TryStartDodgeOrAvoidModeK3_113c(m, pGame, pPlayer, pMonster, 0x100, () => {})
    SUNIT_FlushClientRoomUpdatesOnly113c(world)
    const pktsPreDirty = drainClientS2CPackets113c(m, pClient)
    expect(pktsPreDirty.filter((h) => h.startsWith('0d'))).toEqual([])
    expect(pktsPreDirty.filter((h) => h.startsWith('4c'))).toHaveLength(1)

    // mode 13 with pUsedSkill === 0 and dwFlags |= 1 -> zero 0x0D
    SKILLS_SetUsedSkill113c(m, pPlayer, 0)
    m.set(pPlayer, D2UnitStrc.dwAnimMode, 13)
    UNITROOM_RefreshUnit113c(m, pPlayer)
    m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) | 0x01) >>> 0)
    SUNIT_FlushClientRoomUpdatesOnly113c(world)
    const pktsNoSkill = drainClientS2CPackets113c(m, pClient)
    expect(pktsNoSkill.filter((h) => h.startsWith('0d'))).toEqual([])

    // Control: mode 9 (PLRMODE_BLOCK) emits 0x0D with action byte 0x12
    m.set(pPlayer, D2UnitStrc.dwAnimMode, 9)
    UNITROOM_RefreshUnit113c(m, pPlayer)
    m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) | 0x01) >>> 0)
    SUNIT_FlushClientRoomUpdatesOnly113c(world)
    const pktsBlock = drainClientS2CPackets113c(m, pClient).filter((h) => h.startsWith('0d'))
    expect(pktsBlock).toHaveLength(1)
    expect(Number.parseInt(pktsBlock[0]!.slice(12, 14), 16)).toBe(0x12)
  })

  it('passes live dwAnimMode and dwFlags to syncPathUnit via onAfterModeStarted (including mode=5 reset in town and pRoom===0)', () => {
    // In town (areaId = 1): Avoid has InTown=0 -> resets to mode 5
    const townCtx = bootHero(AMA_BOW_D2S, 1)
    const { pMonster: townMon } = spawnQuietMonster(townCtx, MON_QUILLRAT1, 3, 0)
    const townSync: Array<readonly [number, number]> = []
    PLAYER_TryStartDodgeOrAvoidModeK3_113c(
      townCtx.m,
      townCtx.pGame,
      townCtx.pPlayer,
      townMon,
      0x100,
      () => {},
      (mode, flags) => townSync.push([mode >>> 0, flags >>> 0]),
    )
    expect(townCtx.m.get(townCtx.pPlayer, D2UnitStrc.dwAnimMode)).toBe(5)
    expect(SKILLS_GetUsedSkillMemPort113c(townCtx.m, townCtx.pPlayer)).toBe(0)
    expect(townSync).toEqual([
      [5, townCtx.m.get(townCtx.pPlayer, D2UnitStrc.dwFlags) >>> 0],
    ])
  })

  it('passes live dwAnimMode and dwFlags to syncPathUnit when pRoom===0 (mode=5 reset) and in normal field (mode=13)', () => {
    const noRoomCtx = bootHero(AMA_BOW_D2S, 2)
    const { pMonster: nrMon } = spawnQuietMonster(noRoomCtx, MON_QUILLRAT1, 3, 0)
    const pPath = noRoomCtx.m.get(noRoomCtx.pPlayer, D2UnitStrc.pPath) >>> 0
    const savedRoom = noRoomCtx.m.get(pPath, D2DynamicPathStrc.pRoom) >>> 0
    const noRoomSync: Array<readonly [number, number]> = []
    noRoomCtx.m.set(pPath, D2DynamicPathStrc.pRoom, 0)
    try {
      PLAYER_TryStartDodgeOrAvoidModeK3_113c(
        noRoomCtx.m,
        noRoomCtx.pGame,
        noRoomCtx.pPlayer,
        nrMon,
        0x100,
        () => {},
        (mode, flags) => noRoomSync.push([mode >>> 0, flags >>> 0]),
      )
      expect(noRoomCtx.m.get(noRoomCtx.pPlayer, D2UnitStrc.dwAnimMode)).toBe(5)
      expect(noRoomSync).toEqual([
        [5, noRoomCtx.m.get(noRoomCtx.pPlayer, D2UnitStrc.dwFlags) >>> 0],
      ])
    } finally {
      noRoomCtx.m.set(pPath, D2DynamicPathStrc.pRoom, savedRoom)
    }

    // Normal non-town control: reports live mode=13 with bit 0x01 set and bit 0x40 cleared
    const fieldCtx = bootHero(AMA_BOW_D2S, 2)
    const { pMonster: fMon } = spawnQuietMonster(fieldCtx, MON_QUILLRAT1, 3, 0)
    fieldCtx.m.set(
      fieldCtx.pPlayer,
      D2UnitStrc.dwFlags,
      (fieldCtx.m.get(fieldCtx.pPlayer, D2UnitStrc.dwFlags) | 0x40) >>> 0,
    )
    const fieldSync: Array<readonly [number, number]> = []
    PLAYER_TryStartDodgeOrAvoidModeK3_113c(
      fieldCtx.m,
      fieldCtx.pGame,
      fieldCtx.pPlayer,
      fMon,
      0x100,
      () => {},
      (mode, flags) => fieldSync.push([mode >>> 0, flags >>> 0]),
    )
    const liveFlags = fieldCtx.m.get(fieldCtx.pPlayer, D2UnitStrc.dwFlags) >>> 0
    expect(fieldSync).toEqual([[13, liveFlags]])
    expect((liveFlags & 0x01) !== 0).toBe(true)
    expect((liveFlags & 0x40) === 0).toBe(true)
  })

  it('Evade (29) on GetHit=1 missile sets sound 0x0C, emits S2C 0x2C to self client only, and stays moving', () => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer, pClient, world } = ctx
    const { unitId: monId } = spawnQuietMonster(ctx, MON_QUILLRAT1, 5, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_EVADE, 100, 0)
    m.set(pPlayer, D2UnitStrc.dwAnimMode, 3)
    m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x400) >>> 0)

    const pMis = allocMissile(m, MISSILE_SPIKE1, 1, monId)
    const pDmg = allocDamage(m, 0x01)
    MISSILE_ApplyDamageStrcToTarget113c(m, pDmg, pGame, pMis, pPlayer)

    const resFlags = m.get(pDmg, D2DamageStrc.wResultFlags) >>> 0
    expect((resFlags & 0x0200) !== 0).toBe(true)
    expect((resFlags & 0x0001) === 0).toBe(true)
    expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(3)
    expect(m.u16((pPlayer + 0x6e) >>> 0)).toBe(0x0c)
    expect(m.u32((pPlayer + 0x70) >>> 0) >>> 0).toBe(pPlayer)
    expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x400) !== 0).toBe(true)

    // Peer client (>= 0x10000) receives zero 0x2C because pSourceUnit === pDefender
    const pPeerClient = m.alloc(0x500) >>> 0
    const pPeerPlayer = m.alloc(D2UnitStrc_SIZE) >>> 0
    expect(pPeerClient).toBeGreaterThanOrEqual(0x10000)
    m.setU32((pPeerClient + 0x04) >>> 0, 4)
    m.setU32((pPeerClient + 0x174) >>> 0, pPeerPlayer)
    m.setU32((pPeerClient + 0x1a8) >>> 0, pGame)
    m.setU8((pPeerClient + 0x3d4) >>> 0, 1)
    MONSTER_BroadcastEventSoundToClients113c(m, pPlayer, pPeerClient)
    expect(drainClientS2CPackets113c(m, pPeerClient)).toEqual([])

    // End-of-frame sync emits 8-byte S2C 0x2C (wSound = 0x000C) to self client only, no 0x4C
    SUNIT_FlushClientRoomUpdatesOnly113c(world)
    const selfPkts = drainClientS2CPackets113c(m, pClient)
    const pkt2C = selfPkts.filter((h) => h.startsWith('2c'))
    expect(pkt2C).toHaveLength(1)
    expect(pkt2C[0]).toBe('2c00010000000c00')
    expect(selfPkts.filter((h) => h.startsWith('4c'))).toEqual([])
  })

  it('Evade (29) skips sound when signed i16 pSkillsTxt+0xFC <= 0 and returns unconditionally on 0x0204 and 0x0104 (g===0)', () => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer } = ctx
    const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 4, 0)
    const pSkillsTxt = SKILLS_GetRecordPtrFast113c(m, SKILL_EVADE) >>> 0
    expect(pSkillsTxt).not.toBe(0)
    const origStSound = m.u16((pSkillsTxt + 0xfc) >>> 0)
    expect(origStSound).toBe(2236)

    let flagUpdates = 0
    const hooks: SUnitDmgHooks113c = {
      onUnitFlagsUpdated: () => {
        flagUpdates++
      },
    }

    try {
      for (const rawStSound of [0xffff, 0x0000]) {
        m.setU16((pSkillsTxt + 0xfc) >>> 0, rawStSound)
        m.setU16((pPlayer + 0x6e) >>> 0, 0)
        m.set(pPlayer, D2UnitStrc.dwAnimMode, 3)
        m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x8400) >>> 0)
        flagUpdates = 0
        const ret = SUNITDMG_ApplySideEffectsAndKill113c(
          m,
          pGame,
          pMonster,
          pPlayer,
          allocDamage(m, 0x0204),
          hooks,
        )
        expect(ret).toBe(0)
        expect(m.u16((pPlayer + 0x6e) >>> 0)).toBe(0)
        expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x0400) === 0).toBe(true)
        expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x8000) === 0).toBe(true)
        expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(3)
        expect(flagUpdates).toBe(0)
      }
    } finally {
      m.setU16((pSkillsTxt + 0xfc) >>> 0, origStSound)
    }
  })

  it('returns unconditionally on 0x0204 with unloaded sgptDataTables or missing STATE_EVADE, and on 0x0104/0x0084/0x4100 with g===0', () => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer } = ctx
    const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 4, 0)
    const hooks: SUnitDmgHooks113c = { suppressDirectS2c: true }

    // Unloaded sgptDataTables + 0x0204 (and 0x4200) must return 0 without falling through to :9652..:9675
    const savedSgpt = m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, 0)
    try {
      for (const wFlags of [0x0204, 0x4200]) {
        m.set(pPlayer, D2UnitStrc.dwAnimMode, 3)
        m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x8400) >>> 0)
        const ret = SUNITDMG_ApplySideEffectsAndKill113c(
          m,
          pGame,
          pMonster,
          pPlayer,
          allocDamage(m, wFlags),
          hooks,
        )
        expect(ret).toBe(0)
        expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x8000) === 0).toBe(true)
        expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x0400) === 0).toBe(true)
        expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(3)
      }
    } finally {
      m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, savedSgpt)
    }

    // Missing STATE_EVADE statlist + 0x0204
    const l1 = bootHero(AMA_L1_D2S)
    const { pMonster: l1Mon } = spawnQuietMonster(l1, MON_QUILLRAT1, 4, 0)
    expect(STATLIST_GetStatListFromUnitAndStateMemPort113c(l1.m, l1.pPlayer, 0x44)).toBe(0)
    l1.m.set(l1.pPlayer, D2UnitStrc.dwAnimMode, 3)
    l1.m.set(l1.pPlayer, D2UnitStrc.dwFlags, (l1.m.get(l1.pPlayer, D2UnitStrc.dwFlags) & ~0x8400) >>> 0)
    expect(
      SUNITDMG_ApplySideEffectsAndKill113c(
        l1.m,
        l1.pGame,
        l1Mon,
        l1.pPlayer,
        allocDamage(l1.m, 0x0204),
      ),
    ).toBe(0)
    expect((l1.m.get(l1.pPlayer, D2UnitStrc.dwFlags) & 0x8400) === 0).toBe(true)
    expect(l1.m.get(l1.pPlayer, D2UnitStrc.dwAnimMode)).toBe(3)

    // 0x0104 / 0x0084 / 0x4100 with g === 0 must return 0 without falling through to 0x04/0x4004
    for (const wFlags of [0x0104, 0x0084, 0x4100]) {
      m.set(pPlayer, D2UnitStrc.dwAnimMode, 1)
      m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x8000) >>> 0)
      const ret = SUNITDMG_ApplySideEffectsAndKill113c(
        m,
        0,
        pMonster,
        pPlayer,
        allocDamage(m, wFlags),
      )
      expect(ret).toBe(0)
      expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x8000) === 0).toBe(true)
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(1)
    }
  })

  it('melee Evade (mask & 0x08) sets flagBit = 0 (neither 0x0200 nor 0x0010 Block)', () => {
    const ctx = bootHero(AMA_BOW_D2S)
    const { m, pGame, pPlayer } = ctx
    const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 1, 0)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_EVADE, 100, 0)
    m.set(pPlayer, D2UnitStrc.dwAnimMode, 3) // PLRMODE_RUN: auto-hit in 0x6FCFE5A0 and Evade in 0x6FCFB030

    const pDmg = allocDamage(m, 0)
    const wFlags = SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c(m, pMonster, pPlayer, pGame, 0, 0, pDmg)
    expect((wFlags & 0x0001) === 0).toBe(true)
    expect((wFlags & 0x0200) === 0).toBe(true)
    expect((wFlags & 0x0010) === 0).toBe(true)
    expect((wFlags & 0x8000) === 0).toBe(true)
    expect(m.get(pDmg, D2DamageStrc.wResultFlags)).toBe(wFlags)

    // Control: standing Dodge (0x04) sets 0x0080 and clears 0x0001
    m.set(pPlayer, D2UnitStrc.dwAnimMode, 1)
    STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_DODGE, 100, 0)
    let sawDodge = false
    for (let s = 1; s <= 64; s++) {
      setUnitSeed(m, pMonster, s, 777)
      const f = SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c(
        m,
        pMonster,
        pPlayer,
        pGame,
        1000000,
        0,
        allocDamage(m, 0),
      )
      if ((f & 0x0080) !== 0) {
        expect((f & 0x0001) === 0).toBe(true)
        sawDodge = true
        break
      }
    }
    expect(sawDodge).toBe(true)
  })

  it('0x6FCFB790 rolls shield block before passive avoidance and falls through on all early exits when bSkipAvoidance=0', () => {
    // (a) Shield + 100% Dodge (Classic bExpansion=0 for direct block chance)
    const shieldCtx = bootHero(AMA_PASSIVES_D2S)
    const { m: sm, pGame: spGame, pPlayer: sPlr } = shieldCtx
    const { pMonster: sAtt } = spawnQuietMonster(shieldCtx, MON_QUILLRAT1, 1, 0)
    sm.set(spGame, D2GameStrc.bExpansion, 0)
    STATLIST_SetUnitStat113c(sm, sPlr, STAT_PASSIVE_DODGE, 100, 0)
    const blockChance = UNITS_GetBlockChance113c(sm, sPlr, 0)
    expect(blockChance).toBeGreaterThan(0)
    expect(blockChance).toBeLessThan(100)

    const hitSeed = findSeedForRoll((r) => r < blockChance)
    const missSeed = findSeedForRoll((r) => r >= blockChance)

    setUnitSeed(sm, sPlr, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(sm, sPlr, spGame, 0, 0, sAtt, 1)).toBe(1)
    expect(countRngDraws(hitSeed, getUnitSeed(sm, sPlr))).toBe(1)

    setUnitSeed(sm, sPlr, missSeed[0], missSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(sm, sPlr, spGame, 0, 0, sAtt, 1)).toBe(0x04)
    expect(countRngDraws(missSeed, getUnitSeed(sm, sPlr))).toBe(2)

    // Control: bSkipAvoidance = 1 on shield miss returns 0
    setUnitSeed(sm, sPlr, missSeed[0], missSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(sm, sPlr, spGame, 1, 0, sAtt, 1)).toBe(0)
    expect(countRngDraws(missSeed, getUnitSeed(sm, sPlr))).toBe(1)

    // (c) bHasPhysDmg = 0 + shield + 100% Dodge + non-zero pAttacker skips shield block (1 RNG draw)
    setUnitSeed(sm, sPlr, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(sm, sPlr, spGame, 0, 0, sAtt, 0)).toBe(0x04)
    expect(countRngDraws(hitSeed, getUnitSeed(sm, sPlr))).toBe(1)

    // (d) pDmg === 0 melee caller (:9881) sees shield block (0x10) before Dodge (0x80)
    let meleeHitCount = 0
    for (let s = 1; s <= 128; s++) {
      setUnitSeed(sm, sAtt, s, 321)
      setUnitSeed(sm, sPlr, hitSeed[0], hitSeed[1])
      const fHit = SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c(sm, sAtt, sPlr, spGame, 1000000, 0, 0)
      if (fHit === 0) continue
      meleeHitCount++
      expect(fHit).toBe(0x10)
      setUnitSeed(sm, sAtt, s, 321)
      setUnitSeed(sm, sPlr, missSeed[0], missSeed[1])
      const fMiss = SUNITDMG_RollMeleeToHitAndBlock_6FCFE5A0_113c(sm, sAtt, sPlr, spGame, 1000000, 0, 0)
      expect(fMiss).toBe(0x80)
    }
    expect(meleeHitCount).toBeGreaterThan(0)

    // (e) blockChance <= 0 with shield equipped (Expansion dex <= 15) + 100% Dodge -> 0x04 (1 draw)
    sm.set(spGame, D2GameStrc.bExpansion, 1)
    STATLIST_SetUnitStat113c(sm, sPlr, STAT_DEX, 15, 0)
    if (UNITS_GetBlockChance113c(sm, sPlr, 1) > 0) {
      STATLIST_SetUnitStat113c(sm, sPlr, STAT_DEX, 0, 0)
    }
    expect(UNITS_GetBlockChance113c(sm, sPlr, 1)).toBeLessThanOrEqual(0)
    setUnitSeed(sm, sPlr, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(sm, sPlr, spGame, 0, 0, sAtt, 1)).toBe(0x04)
    expect(countRngDraws(hitSeed, getUnitSeed(sm, sPlr))).toBe(1)
    setUnitSeed(sm, sPlr, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(sm, sPlr, spGame, 1, 0, sAtt, 1)).toBe(0)
    expect(countRngDraws(hitSeed, getUnitSeed(sm, sPlr))).toBe(0)

    // (b) Shieldless (!hasShield) bow Amazon + 100% Dodge -> 0x04 (1 draw)
    const bowCtx = bootHero(AMA_BOW_D2S)
    const { m: bm, pGame: bpGame, pPlayer: bPlr } = bowCtx
    const { pMonster: bAtt } = spawnQuietMonster(bowCtx, MON_QUILLRAT1, 2, 0)
    STATLIST_SetUnitStat113c(bm, bPlr, STAT_PASSIVE_DODGE, 100, 0)
    setUnitSeed(bm, bPlr, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(bm, bPlr, bpGame, 0, 0, bAtt, 1)).toBe(0x04)
    expect(countRngDraws(hitSeed, getUnitSeed(bm, bPlr))).toBe(1)
    setUnitSeed(bm, bPlr, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(bm, bPlr, bpGame, 1, 0, bAtt, 1)).toBe(0)
    expect(countRngDraws(hitSeed, getUnitSeed(bm, bPlr))).toBe(0)

    // (f) Monster without block/shield (Valkyrie hcIdx=357) + 100% Dodge -> 0x04 (1 draw)
    const { pMonster: pValk } = spawnQuietMonster(bowCtx, MON_VALKYRIE, -2, 0)
    STATLIST_SetUnitStat113c(bm, pValk, STAT_PASSIVE_DODGE, 100, 0)
    setUnitSeed(bm, pValk, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(bm, pValk, bpGame, 0, 0, bAtt, 1)).toBe(0x04)
    expect(countRngDraws(hitSeed, getUnitSeed(bm, pValk))).toBe(1)
    setUnitSeed(bm, pValk, hitSeed[0], hitSeed[1])
    expect(SUNITDMG_RollPassiveWeaponBlockOrShieldBlock113c(bm, pValk, bpGame, 1, 0, bAtt, 1)).toBe(0)
    expect(countRngDraws(hitSeed, getUnitSeed(bm, pValk))).toBe(0)
  })

  it.each([
    { missileId: MISSILE_FETISH_INFERNO1, mode: 1, statId: STAT_PASSIVE_AVOID },
    { missileId: MISSILE_DIABLIGHT, mode: 3, statId: STAT_PASSIVE_EVADE },
  ])(
    'GetHit=0 && KnockBack=0 missile $missileId (mode=$mode) negates to 0x4000 without mode 13, 0x4C, or 0x2C',
    ({ missileId, mode, statId }) => {
      const ctx = bootHero(AMA_BOW_D2S)
      const { m, pGame, pPlayer, pClient, world } = ctx
      const { unitId: monId } = spawnQuietMonster(ctx, MON_QUILLRAT1, 4, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, statId, 100, 0)
      m.set(pPlayer, D2UnitStrc.dwAnimMode, mode)
      m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x400) >>> 0)
      m.setU16((pPlayer + 0x6e) >>> 0, 0)

      const pMis = allocMissile(m, missileId, 1, monId)
      const pDmg = allocDamage(m, 0x01)
      withDefaultHooks(makeDodgeOrAvoidHook(world), () => {
        MISSILE_ApplyDamageStrcToTarget113c(m, pDmg, pGame, pMis, pPlayer)
      })

      const resFlags = m.get(pDmg, D2DamageStrc.wResultFlags) >>> 0
      expect((resFlags & 0x4000) !== 0).toBe(true)
      expect((resFlags & 0x0001) === 0).toBe(true)
      expect((resFlags & 0x0380) === 0).toBe(true)
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(mode)
      expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x0400) === 0).toBe(true)
      SUNIT_FlushClientRoomUpdatesOnly113c(world)
      const pkts = drainClientS2CPackets113c(m, pClient)
      expect(pkts.filter((h) => h.startsWith('4c') || h.startsWith('2c'))).toEqual([])
    },
  )

  it('slvl=0 draws 0 RNG; null/unhashed attacker logs via D2Common:0x6FD62C00; corpse attacker emits S2C 0x4D', () => {
    // slvl = 0 -> zero RNG draws across melee, ranged, and moving modes
    const l1 = bootHero(AMA_L1_D2S)
    const { pMonster: l1Att } = spawnQuietMonster(l1, MON_QUILLRAT1, 2, 0)
    for (const [mode, bRanged] of [
      [1, 0],
      [1, 1],
      [3, 1],
    ] as const) {
      l1.m.set(l1.pPlayer, D2UnitStrc.dwAnimMode, mode)
      setUnitSeed(l1.m, l1.pPlayer, 0x1234, 0x5678)
      expect(SUNITDMG_RollDodgeAvoidEvadeBlock113c(l1.m, l1Att, l1.pPlayer, bRanged)).toBe(0)
      expect(getUnitSeed(l1.m, l1.pPlayer)).toEqual([0x1234, 0x5678])
    }

    // pAttacker = 0 and unhashed GUID -> logs D2Common:0x6FD62C00, stays out of mode 13
    const ctx = bootHero(AMA_BOW_D2S)
    const pUnhashed = ctx.m.alloc(D2UnitStrc_SIZE) >>> 0
    ctx.m.set(pUnhashed, D2UnitStrc.dwUnitType, 1)
    ctx.m.set(pUnhashed, D2UnitStrc.dwUnitId, 0x00777777)

    for (const pBadAtt of [0, pUnhashed]) {
      ctx.m.set(ctx.pPlayer, D2UnitStrc.dwAnimMode, 1)
      let hits = new Set<string>()
      beginVaTrace113c()
      try {
        PLAYER_TryStartDodgeOrAvoidModeK3_113c(
          ctx.m,
          ctx.pGame,
          ctx.pPlayer,
          pBadAtt,
          0x100,
          () => {},
        )
      } finally {
        hits = endVaTrace113c()
      }
      expect(hits.has('D2Common:0x6FD62C00')).toBe(true)
      expect(ctx.m.get(ctx.pPlayer, D2UnitStrc.dwAnimMode)).toBe(1)
      expect(drainClientS2CPackets113c(ctx.m, ctx.pClient).filter((h) => h.startsWith('4c'))).toEqual([])
    }

    // Dead monster corpse (type=1, mode=12) -> enters mode 13, clears target, emits 17-byte S2C 0x4D
    const { pMonster: corpse } = spawnQuietMonster(ctx, MON_QUILLRAT1, 3, 0)
    ctx.m.set(corpse, D2UnitStrc.dwAnimMode, 12)
    PLAYER_TryStartDodgeOrAvoidModeK3_113c(ctx.m, ctx.pGame, ctx.pPlayer, corpse, 0x100, () => {})
    expect(ctx.m.get(ctx.pPlayer, D2UnitStrc.dwAnimMode)).toBe(13)
    const pPath = ctx.m.get(ctx.pPlayer, D2UnitStrc.pPath) >>> 0
    expect(PATH_GetTargetUnit113c(ctx.m, pPath)).toBe(0)
    SUNIT_FlushClientRoomUpdatesOnly113c(ctx.world)
    const corpsePkts = drainClientS2CPackets113c(ctx.m, ctx.pClient)
    const pkt4D = corpsePkts.filter((h) => h.startsWith('4d'))
    expect(pkt4D).toHaveLength(1)
    expect(pkt4D[0]!.length).toBe(34)
    expect(corpsePkts.filter((h) => h.startsWith('4c'))).toEqual([])
  })

  it.each([
    { label: 'cursor item held', startMode: 1, kind: 'cursor' as const },
    { label: 'mode 0 (DEATH)', startMode: 0, kind: 'mode' as const },
    { label: 'mode 4 (GETHIT)', startMode: 4, kind: 'mode' as const },
    { label: 'mode 9 (BLOCK)', startMode: 9, kind: 'mode' as const },
    { label: 'mode 17 (DEAD)', startMode: 17, kind: 'mode' as const },
    { label: 'STATE_UNINTERRUPTABLE (54)', startMode: 1, kind: 'unint' as const },
    { label: 'Amazon already in mode 13', startMode: 13, kind: 'reenter' as const },
  ])(
    'rejects mode 13 transition on $label while keeping avoidance damage negation intact',
    ({ startMode, kind }) => {
      const ctx = bootHero(AMA_BOW_D2S)
      const { m, pGame, pPlayer } = ctx
      const { pMonster } = spawnQuietMonster(ctx, MON_QUILLRAT1, 4, 0)
      STATLIST_SetUnitStat113c(m, pPlayer, STAT_PASSIVE_AVOID, 100, 0)
      m.set(pPlayer, D2UnitStrc.dwAnimMode, startMode)
      m.set(pPlayer, D2UnitStrc.dwFlags, (m.get(pPlayer, D2UnitStrc.dwFlags) & ~0x01) >>> 0)

      const pAvoidSkill = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(m, pPlayer, SKILL_AVOID) >>> 0
      SKILLS_SetParam0C113c(m, pAvoidSkill, 0)

      const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
      if (kind === 'cursor') {
        m.set(pInv, D2InventoryStrc.pCursorItem, m.alloc(D2UnitStrc_SIZE) >>> 0)
      } else if (kind === 'unint') {
        STATES_ToggleGfxStateFlag113c(m, pPlayer, 0x36, 1)
      }

      // Passive avoidance still negates incoming ranged hit
      expect(SUNITDMG_RollDodgeAvoidEvadeBlock113c(m, pMonster, pPlayer, 1)).toBe(0x02)

      const started = PLAYER_TryStartDodgeOrAvoidModeK3_113c(
        m,
        pGame,
        pPlayer,
        pMonster,
        0x100,
        () => {},
      )
      expect(started).toBe(0)
      expect(m.get(pPlayer, D2UnitStrc.dwAnimMode)).toBe(startMode)
      if (kind === 'reenter') {
        expect((m.get(pAvoidSkill, D2SkillStrc.dwParam0C) & 4) !== 0).toBe(true)
        expect((m.get(pPlayer, D2UnitStrc.dwFlags) & 0x01) === 0).toBe(true)
      }
    },
  )

  it('Weapon Block (263) with dual claws triggers onPlayerBlock (not mode 13) on missile hit', () => {
    const assCtx = bootHero(buildDualClawAssassinD2s())
    const { pMonster: assAtt, unitId: assAttId } = spawnQuietMonster(assCtx, MON_QUILLRAT1, 4, 0)
    assCtx.m.set(assCtx.pGame, D2GameStrc.dwGameFrame, 100)
    STATLIST_SetUnitStat113c(assCtx.m, assCtx.pPlayer, STAT_PASSIVE_WEAPONBLOCK, 100, 0)
    const pAssMis = allocMissile(assCtx.m, MISSILE_SPIKE1, 1, assAttId)
    const pAssDmg = allocDamage(assCtx.m, 0x01)
    let assBlocks = 0
    let assDodges = 0
    withDefaultHooks(
      {
        onPlayerBlock: (mem, _pg, pDef) => {
          assBlocks++
          mem.set(pDef, D2UnitStrc.dwAnimMode, 9)
        },
        onPlayerDodgeOrAvoid: () => {
          assDodges++
        },
      },
      () => {
        MISSILE_ApplyDamageStrcToTarget113c(assCtx.m, pAssDmg, assCtx.pGame, pAssMis, assCtx.pPlayer)
      },
    )
    expect(assAtt).not.toBe(0)
    expect((assCtx.m.get(pAssDmg, D2DamageStrc.wResultFlags) & 0x0010) !== 0).toBe(true)
    expect((assCtx.m.get(pAssDmg, D2DamageStrc.wResultFlags) & 0x0001) === 0).toBe(true)
    expect(assBlocks).toBe(1)
    expect(assDodges).toBe(0)
    expect(assCtx.m.get(assCtx.pPlayer, D2UnitStrc.dwAnimMode)).toBe(9)
  })

  it('Valkyrie (hcIdx=357) negates missile hit without entering mode 13 or emitting 0x4C/0x2C', () => {
    const valkCtx = bootHero(AMA_BOW_D2S)
    const { unitId: vAttId } = spawnQuietMonster(valkCtx, MON_QUILLRAT1, 4, 0)
    const { pMonster: pValk } = spawnQuietMonster(valkCtx, MON_VALKYRIE, 1, 0)
    STATLIST_SetUnitStat113c(valkCtx.m, pValk, STAT_PASSIVE_DODGE, 100, 0)
    STATLIST_SetUnitStat113c(valkCtx.m, pValk, STAT_PASSIVE_AVOID, 100, 0)
    const pValkMis = allocMissile(valkCtx.m, MISSILE_SPIKE1, 1, vAttId)
    const pValkDmg = allocDamage(valkCtx.m, 0x01)
    MISSILE_ApplyDamageStrcToTarget113c(valkCtx.m, pValkDmg, valkCtx.pGame, pValkMis, pValk)
    expect((valkCtx.m.get(pValkDmg, D2DamageStrc.wResultFlags) & 0x0001) === 0).toBe(true)
    expect((valkCtx.m.get(pValkDmg, D2DamageStrc.wResultFlags) & 0x0100) !== 0).toBe(true)
    expect(valkCtx.m.get(pValk, D2UnitStrc.dwAnimMode)).toBe(1)
    SUNIT_FlushClientRoomUpdatesOnly113c(valkCtx.world)
    const vPkts = drainClientS2CPackets113c(valkCtx.m, valkCtx.pClient)
    expect(vPkts.filter((h) => h.startsWith('4c') || h.startsWith('2c'))).toEqual([])
  })

  it('active PLRMODE_SKILL1 (13) skill Smite (97) steps Event 0 and syncs 0x4C cleanly', () => {
    const palCtx = bootHero(PAL_AURAS_D2S)
    const { pMonster: palTgt } = spawnQuietMonster(palCtx, MON_QUILLRAT1, 1, 0)
    const pSmite = SKILLS_GetHighestLevelSkillFromUnitAndIdFastcall113c(
      palCtx.m,
      palCtx.pPlayer,
      SKILL_SMITE,
    ) >>> 0
    expect(pSmite).not.toBe(0)
    SKILLS_SetParam0C113c(palCtx.m, pSmite, (palCtx.m.get(pSmite, D2SkillStrc.dwParam0C) | 4) >>> 0)
    SKILLS_SetUsedSkill113c(palCtx.m, palCtx.pPlayer, pSmite)
    const palPath = palCtx.m.get(palCtx.pPlayer, D2UnitStrc.pPath) >>> 0
    PATH_SetTargetUnit113c(palCtx.m, palPath, palTgt)
    palCtx.m.set(palCtx.pPlayer, D2UnitStrc.dwAnimMode, 13)
    UNITROOM_RefreshUnit113c(palCtx.m, palCtx.pPlayer)
    palCtx.m.set(palCtx.pPlayer, D2UnitStrc.dwFlags, (palCtx.m.get(palCtx.pPlayer, D2UnitStrc.dwFlags) | 0x01) >>> 0)
    const palFrame = palCtx.m.get(palCtx.pGame, D2GameStrc.dwGameFrame) >>> 0
    MONSTER_ClearModeEvents113c(palCtx.m, palCtx.pGame, palCtx.pPlayer)
    EVENT_SetEventFull113c(palCtx.m, palCtx.pGame, palCtx.pPlayer, 0, palFrame + 1, 0, 1, 0)
    EVENT_SetEventFull113c(palCtx.m, palCtx.pGame, palCtx.pPlayer, 1, palFrame + 4, 0, 0, 0)

    SUNIT_FlushClientRoomUpdatesOnly113c(palCtx.world)
    const palPkts = drainClientS2CPackets113c(palCtx.m, palCtx.pClient)
    const pal4C = palPkts.filter((h) => h.startsWith('4c'))
    expect(pal4C).toHaveLength(1)
    expect(hexU16LE(pal4C[0]!, 6)).toBe(SKILL_SMITE)
    expect(palPkts.filter((h) => h.startsWith('0d'))).toEqual([])

    for (let i = 0; i < 4; i++) {
      palCtx.adapter.stepFrame()
    }
    expect(palCtx.m.get(palCtx.pPlayer, D2UnitStrc.dwAnimMode)).toBe(1)
  })
})
