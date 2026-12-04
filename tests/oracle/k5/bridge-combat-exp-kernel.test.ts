/**
 * @file tests/oracle/k5/bridge-combat-exp-kernel.test.ts
 * `[K5 / #2031]` Phase 2B-2b comprehensive verification suite for fresh-world 1.13c kernel
 * combat, missiles, AoE spells, town rejection, kill XP, level-up, multi-client isolation,
 * pre-2C equipped item stat projection idempotency, and zero legacy `D2Rng` usage.
 *
 * Every kernel path includes `beginVaTrace113c()` / `endVaTrace113c()` before/after flip
 * assertions proving genuine `D2Game.dll` / `D2Common.dll` kernel functions execute.
 */

import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { OnlineSession } from '../../../src/client/session/online-session.ts'
import { D2Rng } from '../../../src/common/rng/d2-rng.ts'
import { hasLoadedU32_113c } from '../../../src/d2kern-113c/common/fog-linker-113c.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/d2kern-113c/common/inline-helpers.ts'
import {
  STATES_CheckState113c,
  STATES_ToggleState113c,
  STATLIST_GetUnitBaseStat113c,
  STATLIST_GetUnitStat113c,
} from '../../../src/d2kern-113c/common/statlist.ts'
import {
  UNITS_GetX113c,
  UNITS_GetY113c,
} from '../../../src/d2kern-113c/common/unit.ts'
import { GAME_StepClientJoinStatesAndTimeouts113c } from '../../../src/d2kern-113c/game/boot-init-gap-a-113c.ts'
import { MONSTER_Event7_MonUModEvent2_113c } from '../../../src/d2kern-113c/game/k2-items-tc-w1-113c.ts'
import { SUNITDMG_ApplyResistancesAndAbsorb113c } from '../../../src/d2kern-113c/game/k2-real-s2c-combat-113c.ts'
import { UNITS_ChangeAnimMode113c } from '../../../src/d2kern-113c/game/monster-events.ts'
import { MONSTER_GetDifficultyAndPlayerBonus113c } from '../../../src/d2kern-113c/game/regpop-spawn-113c.ts'
import {
  stepFallenSliceFrame113c,
  type FallenSliceWorld113c,
} from '../../../src/d2kern-113c/game/replay-kernel-113c.ts'
import {
  D2CorpseStrc,
  D2DamageStrc,
  D2DamageStrc_SIZE,
  D2GameStrc,
  D2InventoryStrc,
  D2UnitStrc,
} from '../../../src/d2kern-113c/mem/layout.generated.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'
import { hydrateD2GameMonsterTablesIntoMemory113c } from '../../../src/d2kern-113c/tables/monster-datatbls-113c.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/d2kern-113c/va-trace-113c.ts'
import {
  encodeC2sGameLogon,
  type ItemData,
  type ItemQualityLevel,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  type D2gsBridgeClientHandle113c,
  type UncompressedS2CPacketRecord113c,
} from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/net/local-kernel-d2gs-adapter-113c.ts'
import {
  getServerItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type D2sItemInput,
} from '../../../src/server/index.ts'

const STAT_STRENGTH = 0
const STAT_STATPTS = 4
const STAT_NEWSKILLS = 5
const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_MANA = 8
const STAT_MAXMANA = 9
const STAT_STAMINA = 10
const STAT_MAXSTAMINA = 11
const STAT_LEVEL = 12
const STAT_EXPERIENCE = 13
const STAT_MINDAMAGE = 21
const STAT_MAXDAMAGE = 22
const STAT_ITEM_ALLSKILLS = 127

function makeC2sSkillAtLoc(opcode: number, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(5)
  const dv = new DataView(pkt.buffer)
  pkt[0] = opcode & 0xff
  dv.setUint16(1, x & 0xffff, true)
  dv.setUint16(3, y & 0xffff, true)
  return pkt
}

function makeC2sSkillOnUnit(opcode: number, unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(9)
  const dv = new DataView(pkt.buffer)
  pkt[0] = opcode & 0xff
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return pkt
}

function makeC2sSelectSkill(skillId: number, leftHand: boolean): Uint8Array {
  const pkt = new Uint8Array(9)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x3c
  dv.setUint16(1, skillId & 0xffff, true)
  pkt[3] = 0
  pkt[4] = leftHand ? 0x80 : 0x00
  dv.setInt32(5, -1, true)
  return pkt
}

function makeC2sPickFromInv(itemId: number): Uint8Array {
  const pkt = new Uint8Array(5)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x19
  dv.setUint32(1, itemId >>> 0, true)
  return pkt
}

function makeC2sEquipFromCursor(itemId: number, bodyLoc: number): Uint8Array {
  const pkt = new Uint8Array(9)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x1a
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint32(5, bodyLoc >>> 0, true)
  return pkt
}

function makeC2sUnequipToCursor(bodyLoc: number): Uint8Array {
  const pkt = new Uint8Array(3)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x1c
  dv.setUint16(1, bodyLoc & 0xffff, true)
  return pkt
}

function makeC2sMove(x: number, y: number): Uint8Array {
  return makeC2sSkillAtLoc(0x03, x, y)
}

function makeC2sDropToInv(itemId: number, x: number, y: number, container = 0): Uint8Array {
  const pkt = new Uint8Array(17)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x18
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint32(5, x >>> 0, true)
  dv.setUint32(9, y >>> 0, true)
  dv.setUint32(13, container >>> 0, true)
  return pkt
}

function bootFreshClient(
  bridge: D2gsKernelBridge113c,
  charClass: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1,
  clientId = 1,
  charName = 'KernelHero',
): D2gsBridgeClientHandle113c {
  const handle = bridge.registerHeadlessClient(clientId, { defaultCharClass: charClass })
  const logon = encodeC2sGameLogon({
    gameHash: 0x20312b2b,
    gameToken: clientId,
    charClass,
    versionByte: 0x0d,
    charName,
  })
  bridge.feedC2SPacket(clientId, logon)
  bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
  bridge.drainUncompressedS2CPackets(clientId)
  return handle
}

function stepFrames(bridge: D2gsKernelBridge113c, count: number): void {
  for (let i = 0; i < count; i++) {
    bridge.stepFrame()
  }
}

function findFirstActiveMissilePtr(bridge: D2gsKernelBridge113c): number {
  // In D2GameStrc, missile hash table (UNIT_MISSILE=3) lives at `pGame + 0x1920` (128 buckets).
  const base = (bridge.pGame + 0x1920) >>> 0
  for (let b = 0; b < 128; b++) {
    const pUnit = bridge.m.u32((base + b * 4) >>> 0) >>> 0
    if (pUnit !== 0 && (bridge.m.get(pUnit, D2UnitStrc.dwUnitType) >>> 0) === 3) {
      return pUnit
    }
  }
  return 0
}

function makeTestItem(
  id: number,
  code: string,
  opts: {
    readonly location: number
    readonly bodyLoc?: number
    readonly x?: number
    readonly y?: number
    readonly quality?: ItemQualityLevel
    readonly sockets?: number
    readonly compact?: boolean
    readonly inSocket?: boolean
    readonly stats?: readonly { readonly statId: number; readonly param?: number; readonly value: number }[]
  },
): ItemData {
  const paddedCode = code.padEnd(4, ' ')
  const flags = (0x00000010 | (opts.sockets ? 0x00000800 : 0)) >>> 0
  return {
    id,
    itemId: id,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags,
    rawFlags: flags,
    version: 101,
    location: opts.location,
    container:
      opts.location === 1
        ? 'equipment'
        : opts.location === 4
          ? 'cursor'
          : opts.location === 6
            ? 'socket'
            : 'inventory',
    bodyLoc: opts.bodyLoc ?? 0,
    equippedSlot: opts.bodyLoc ?? 0,
    gridX: opts.x ?? 0,
    gridY: opts.y ?? 0,
    storePage: opts.location === 1 ? 0 : 1,
    storagePage: opts.location === 1 ? 0 : 1,
    worldX: 0,
    worldY: 0,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    code,
    rawCode: paddedCode,
    compact: Boolean(opts.compact),
    simple: Boolean(opts.compact),
    identified: true,
    socketed: Boolean(opts.sockets),
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: false,
    inSocket: Boolean(opts.inSocket),
    equipped: opts.location === 1,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: opts.sockets ?? 0,
    quality: opts.quality ?? 2,
    invWidth: 1,
    invHeight: 1,
    stats: opts.stats
      ? opts.stats.map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value }))
      : [],
    setBonusStats: [],
    runewordStats: [],
  }
}

describe('[K5 / #2031] Phase 2B-2b Combat, Missiles, Kill XP & Level-Up via 1.13c Kernel', () => {
  it('executes fresh-world melee Attack (#0, 0x06) and right-click melee approach (0x0D) with before/after VA flips', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 0,
      initialRightSkill: 0,
      initialPlayerStats: { 2: 200, 12: 50, 21: 12, 22: 18 },
    })
    const handle = bootFreshClient(bridge, 4, 1, 'MeleeBarb')
    expect(handle.getPlayerPtr()).not.toBe(0)
    const adjZombie = bridge.createKernelMonsterInRoom({
      classId: 5,
      x: 5561,
      y: 5920,
      hp: 120,
      maxHp: 120,
    })

    // Control (before): stepping idle frames must NOT hit combat dispatch/damage VAs.
    beginVaTrace113c()
    stepFrames(bridge, 4)
    const idleTrace = endVaTrace113c()
    expect(idleTrace.has('D2Game:0x6FCEE9D0')).toBe(false)
    expect(idleTrace.has('D2Game:0x6FCEE870')).toBe(false)
    expect(idleTrace.has('D2Game:0x6FCFC530')).toBe(false)
    expect(idleTrace.has('D2Game:0x6FCFDE90')).toBe(false)
    expect(idleTrace.has('D2Game:0x6FCFED30')).toBe(false)

    // Action (after): C2S 0x06 LeftSkillOnUnit executes full kernel melee pipeline.
    beginVaTrace113c()
    bridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, adjZombie.unitId))
    stepFrames(bridge, 18)
    const meleeTrace = endVaTrace113c()
    expect(meleeTrace.has('D2Game:0x6FCEE9D0')).toBe(true) // C2S_Packet06_LeftSkillOnUnit
    expect(meleeTrace.has('D2Game:0x6FCFC530')).toBe(true) // SUNITDMG_ComputeWeaponBaseDamage
    expect(meleeTrace.has('D2Game:0x6FCFDE90')).toBe(true) // SUNITDMG_CheckToHit
    expect(meleeTrace.has('D2Game:0x6FCFD450')).toBe(true) // SUNITDMG_FillDamageValues
    expect(meleeTrace.has('D2Game:0x6FCFED30')).toBe(true) // SUNITDMG_ExecuteEvents
    expect(meleeTrace.has('D2Game:0x6FCFCF20')).toBe(true) // SUNITDMG_ApplySideEffectsAndKill
    const hpAfterAdj = STATLIST_GetUnitStat113c(bridge.m, adjZombie.pMonster, STAT_HITPOINTS, 0) >> 8
    expect(hpAfterAdj).toBeLessThan(120)

    // Right-click melee approach (`0x0D` with `#0 Attack`) on an out-of-range monster (10 subtiles away).
    const farBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 0,
      initialRightSkill: 0,
      initialPlayerStats: { 2: 200, 12: 50, 21: 15, 22: 20 },
    })
    const farHandle = bootFreshClient(farBridge, 4, 1, 'RunnerBarb')
    const pFarPlr = farHandle.getPlayerPtr()
    const farZombie = farBridge.createKernelMonsterInRoom({
      classId: 5,
      x: 5570,
      y: 5920,
      hp: 100,
      maxHp: 100,
    })

    beginVaTrace113c()
    farBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, farZombie.unitId))
    let approached = false
    let landedHit = false
    for (let f = 0; f < 60; f++) {
      farBridge.stepFrame()
      if (UNITS_GetX113c(farBridge.m, pFarPlr) > 5560) approached = true
      if ((STATLIST_GetUnitStat113c(farBridge.m, farZombie.pMonster, STAT_HITPOINTS, 0) >> 8) < 100) {
        landedHit = true
        break
      }
    }
    const rightMeleeTrace = endVaTrace113c()
    expect(rightMeleeTrace.has('D2Game:0x6FCEE870')).toBe(true) // C2S_Packet0D_RightSkillOnUnit
    expect(approached).toBe(true)
    expect(landedHit).toBe(true)
    expect(UNITS_GetX113c(farBridge.m, pFarPlr)).toBeGreaterThan(5563)
  })

  it('executes fresh-world spells (#36 Fire Bolt, #47 Fire Ball, #54 Teleport, AoE #48 Nova & #44 Frost Nova) with real D2SkillsTxt mana costs and enforces town rejection', () => {
    // 1. Town rejection in Area 1 (Rogue Encampment) for non-intown skills (`#54 Teleport`, `#36 Fire Bolt`, `#47 Fire Ball`, `#48 Nova`)
    const townBridge = new D2gsKernelBridge113c({
      areaId: 1,
      spawnX: 5096,
      spawnY: 5048,
      initialLeftSkill: 36,
      initialRightSkill: 54,
      initialSkillLevels: { 36: 3, 47: 5, 48: 5, 54: 1 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 20 },
    })
    const townHandle = bootFreshClient(townBridge, 1, 1, 'TownSorc')
    const pTownPlr = townHandle.getPlayerPtr()
    const townMana0 = STATLIST_GetUnitStat113c(townBridge.m, pTownPlr, STAT_MANA, 0)

    for (const skId of [54, 47, 48]) {
      townBridge.feedC2SPacket(1, makeC2sSelectSkill(skId, false))
      townBridge.stepFrame()
      townBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5102, 5048))
      stepFrames(townBridge, 18)
      expect(STATLIST_GetUnitStat113c(townBridge.m, pTownPlr, STAT_MANA, 0)).toBe(townMana0)
      expect(UNITS_GetX113c(townBridge.m, pTownPlr)).toBe(5096)
      expect(UNITS_GetY113c(townBridge.m, pTownPlr)).toBe(5048)
      expect(findFirstActiveMissilePtr(townBridge)).toBe(0)
    }
    // Left-hand `#36 Fire Bolt` (`0x05`) also rejected in Town with 0 mana burn and 0 missiles.
    townBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x05, 5102, 5048))
    stepFrames(townBridge, 18)
    expect(STATLIST_GetUnitStat113c(townBridge.m, pTownPlr, STAT_MANA, 0)).toBe(townMana0)
    expect(findFirstActiveMissilePtr(townBridge)).toBe(0)

    // 2. Field spells: `#54 Teleport` (24 mana = 6144), `#36 Fire Bolt` (2.5 mana = 640), `#47 Fire Ball` (slvl 5 -> 7 mana = 1792)
    const fieldBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 36,
      initialRightSkill: 54,
      initialSkillLevels: { 36: 3, 47: 5, 48: 5, 44: 5, 54: 1 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 20 },
    })
    const fieldHandle = bootFreshClient(fieldBridge, 1, 1, 'FieldSorc')
    const pPlr = fieldHandle.getPlayerPtr()

    // (a) Teleport `#54` with before/after VA flip checks
    beginVaTrace113c()
    stepFrames(fieldBridge, 2)
    const preSpellTrace = endVaTrace113c()
    expect(preSpellTrace.has('D2Game:0x6FC63450')).toBe(false)
    expect(preSpellTrace.has('D2Game:0x6FCC28F0')).toBe(false)
    expect(preSpellTrace.has('D2Game:0x6FC8F930')).toBe(false)
    expect(preSpellTrace.has('D2Game:0x6FC63AA0')).toBe(false)

    const manaBeforeTp = STATLIST_GetUnitStat113c(fieldBridge.m, pPlr, STAT_MANA, 0)
    beginVaTrace113c()
    fieldBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5568, 5920))
    stepFrames(fieldBridge, 16)
    const tpTrace = endVaTrace113c()
    expect(tpTrace.has('D2Game:0x6FC63450')).toBe(true) // SKILLS_SrvDo029_Teleport
    expect(UNITS_GetX113c(fieldBridge.m, pPlr)).toBe(5568)
    expect(UNITS_GetY113c(fieldBridge.m, pPlr)).toBe(5920)
    // Teleport `#54` consumes exact 24 mana (`24 << 8`) at action frame 6; with authentic 1.13c
    // recurring `EVENT 3` (`0x6FC99B10`) scheduled at player spawn, the remaining 10 frames of
    // `stepFrames(16)` regenerate `floor(51200 / 3000) = 17` 256ths/frame (`+170`).
    expect(STATLIST_GetUnitStat113c(fieldBridge.m, pPlr, STAT_MANA, 0)).toBe(
      manaBeforeTp - (24 << 8) + 10 * 17,
    )
    const tpPkts = fieldBridge.drainUncompressedS2CPackets(1)
    expect(tpPkts.some((p) => p.bytes[0] === 0x15)).toBe(true) // S2C 0x15 UnitReassign

    // (b) Fire Bolt `#36` (left click `0x06`): exact `D2SkillsTxt` mana cost `2.5` (`640`), spawns projectile & hits Zombie
    const zBolt = fieldBridge.createKernelMonsterInRoom({
      classId: 5,
      x: 5571,
      y: 5920,
      hp: 80,
      maxHp: 80,
    })
    fieldBridge.stepFrame()
    const manaBeforeBolt = STATLIST_GetUnitStat113c(fieldBridge.m, pPlr, STAT_MANA, 0)
    beginVaTrace113c()
    fieldBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, zBolt.unitId))
    stepFrames(fieldBridge, 18)
    const boltTrace = endVaTrace113c()
    expect(boltTrace.has('D2Game:0x6FCC28F0')).toBe(true) // SKILLS_CreateDirectionalProjectile
    expect(boltTrace.has('D2Game:0x6FC8F930')).toBe(true) // MISSILE_CreateServerProjectile
    // Fire Bolt `#36` costs 2.5 mana (`640`); all 18 frames stay below `maxMana = 51200`, so
    // authentic `EVENT 3` (`0x6FC99B10`) adds `18 * floor(51200 / 3000) = 18 * 17` 256ths.
    expect(STATLIST_GetUnitStat113c(fieldBridge.m, pPlr, STAT_MANA, 0)).toBe(
      manaBeforeBolt - 640 + 18 * 17,
    )
    expect(STATLIST_GetUnitStat113c(fieldBridge.m, zBolt.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(80)

    // (c) Fire Ball `#47` (right click `0x0D`, slvl 5 -> mana = (5 + 0.5*4) = 7 -> 1792): kills Fallen & emits `0x69` DT+DD
    fieldBridge.feedC2SPacket(1, makeC2sSelectSkill(47, false))
    fieldBridge.stepFrame()
    const fallen = fieldBridge.createKernelMonsterInRoom({
      classId: 19,
      x: 5570,
      y: 5920,
      hp: 10,
      maxHp: 10,
    })
    fieldBridge.stepFrame()
    fieldBridge.drainUncompressedS2CPackets(1)
    const manaBeforeBall = STATLIST_GetUnitStat113c(fieldBridge.m, pPlr, STAT_MANA, 0)
    fieldBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, fallen.unitId))
    stepFrames(fieldBridge, 45)
    // Fire Ball `#47` (slvl 5) costs 7 mana (`7 << 8 = 1792`); all 45 frames stay below `51200`,
    // adding `45 * 17` 256ths of authentic `EVENT 3` passive mana regeneration.
    expect(STATLIST_GetUnitStat113c(fieldBridge.m, pPlr, STAT_MANA, 0)).toBe(
      manaBeforeBall - (7 << 8) + 45 * 17,
    )
    expect(fieldBridge.m.get(fallen.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
    const fbPkts = fieldBridge.drainUncompressedS2CPackets(1)
    const death0x69Cmds = fbPkts
      .filter((p) => p.bytes[0] === 0x69)
      .map((p) => p.bytes[5]!)
    expect(death0x69Cmds).toContain(0x08) // DT dying
    expect(death0x69Cmds).toContain(0x09) // DD corpse

    // (d) AoE `#48 Nova` and `#44 Frost Nova` each damage multiple monsters in opposite directions in a single cast
    for (const skId of [48, 44]) {
      const aoeBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialRightSkill: skId,
        initialSkillLevels: { [skId]: 5 },
        initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 20 },
      })
      const aoeHandle = bootFreshClient(aoeBridge, 1, 1, `AoeSorc${skId}`)
      const pAoePlr = aoeHandle.getPlayerPtr()
      const eastMon = aoeBridge.createKernelMonsterInRoom({ classId: 5, x: 5563, y: 5920, hp: 100, maxHp: 100 })
      const westMon = aoeBridge.createKernelMonsterInRoom({ classId: 5, x: 5557, y: 5920, hp: 100, maxHp: 100 })
      const aoeMana0 = STATLIST_GetUnitStat113c(aoeBridge.m, pAoePlr, STAT_MANA, 0)
      beginVaTrace113c()
      stepFrames(aoeBridge, 2)
      expect(endVaTrace113c().has('D2Game:0x6FC63AA0')).toBe(false)

      beginVaTrace113c()
      aoeBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5563, 5920))
      stepFrames(aoeBridge, 25)
      const aoeTrace = endVaTrace113c()
      expect(aoeTrace.has('D2Game:0x6FC63AA0')).toBe(true) // SKILLS_SrvDo_NovaRing113c
      expect(STATLIST_GetUnitStat113c(aoeBridge.m, pAoePlr, STAT_MANA, 0)).toBeLessThan(aoeMana0)
      expect(STATLIST_GetUnitStat113c(aoeBridge.m, eastMon.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(100)
      expect(STATLIST_GetUnitStat113c(aoeBridge.m, westMon.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(100)
    }
  })

  it('exercises monster-events.ts:501 UNIT_MISSILE UNITS_UpdateAnimFrame113c (D2Common:0x6FD835F0) VA hit when hydrated and safe skip when unhydrated or negative count', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 47,
      initialSkillLevels: { 47: 5 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 10 },
    })
    bootFreshClient(bridge, 1, 1, 'MissileSorc')
    const farTarget = bridge.createKernelMonsterInRoom({ classId: 5, x: 5580, y: 5920, hp: 100, maxHp: 100 })
    bridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, farTarget.unitId))
    // Step F1..F7 so Fire Ball missile spawns into `pGame` unit hash (`0x1920`).
    stepFrames(bridge, 7)
    const pMissile = findFirstActiveMissilePtr(bridge)
    expect(pMissile).not.toBe(0)

    const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
    const origPtr = bridge.m.u32((sgpt + 0xb64) >>> 0) >>> 0
    const origCnt = bridge.m.u32((sgpt + 0xb6c) >>> 0) >>> 0
    expect(origPtr).not.toBe(0)
    expect(origCnt | 0).toBeGreaterThan(0)

    // 1. Hydrated: `UNITS_ChangeAnimMode113c` on fresh `UNIT_MISSILE` MUST hit `D2Common:0x6FD835F0`.
    const curMode = bridge.m.get(pMissile, D2UnitStrc.dwAnimMode) >>> 0
    const altMode = curMode === 0 ? 1 : 0
    beginVaTrace113c()
    const changed1 = UNITS_ChangeAnimMode113c(bridge.m, pMissile, altMode)
    const hitHydrated = endVaTrace113c()
    expect(changed1).toBe(1)
    expect(hitHydrated.has('D2Common:0x6FD835F0')).toBe(true)

    try {
      // 2. Unhydrated `nMissilesTxt === 0`: MUST skip `0x6FD835F0` cleanly without throwing.
      bridge.m.setU32((sgpt + 0xb6c) >>> 0, 0)
      beginVaTrace113c()
      const changedZero = UNITS_ChangeAnimMode113c(bridge.m, pMissile, curMode)
      const hitZero = endVaTrace113c()
      expect(changedZero).toBe(1)
      expect(hitZero.has('D2Common:0x6FD835F0')).toBe(false)

      // 3. Negative `nMissilesTxt === -1` (`0xFFFFFFFF`): MUST skip `0x6FD835F0` cleanly without throwing.
      bridge.m.setU32((sgpt + 0xb6c) >>> 0, 0xffffffff)
      beginVaTrace113c()
      const changedNeg = UNITS_ChangeAnimMode113c(bridge.m, pMissile, altMode)
      const hitNeg = endVaTrace113c()
      expect(changedNeg).toBe(1)
      expect(hitNeg.has('D2Common:0x6FD835F0')).toBe(false)

      // 4. Null `pMissilesTxt === 0` with positive count: MUST skip `0x6FD835F0` cleanly without throwing.
      bridge.m.setU32((sgpt + 0xb6c) >>> 0, origCnt)
      bridge.m.setU32((sgpt + 0xb64) >>> 0, 0)
      beginVaTrace113c()
      const changedNullPtr = UNITS_ChangeAnimMode113c(bridge.m, pMissile, curMode)
      const hitNullPtr = endVaTrace113c()
      expect(changedNullPtr).toBe(1)
      expect(hitNullPtr.has('D2Common:0x6FD835F0')).toBe(false)

      // 5. Partially loaded `pMissilesTxt` (only record 0 header bytes loaded, target record `+0xa0`/`+0x178` unloaded):
      // MUST skip `0x6FD835F0` cleanly without throwing `read of unloaded byte`.
      const partialBase = 0x44000000
      bridge.m.setU32(partialBase, 0x00000001)
      bridge.m.setU32((sgpt + 0xb64) >>> 0, partialBase)
      bridge.m.setU32((sgpt + 0xb6c) >>> 0, origCnt)
      beginVaTrace113c()
      const changedPartial = UNITS_ChangeAnimMode113c(bridge.m, pMissile, altMode)
      const hitPartial = endVaTrace113c()
      expect(changedPartial).toBe(1)
      expect(hitPartial.has('D2Common:0x6FD835F0')).toBe(false)
    } finally {
      bridge.m.setU32((sgpt + 0xb64) >>> 0, origPtr)
      bridge.m.setU32((sgpt + 0xb6c) >>> 0, origCnt)
    }
  })

  it('computes authentic /players 1 vs 8 XP (33 vs 148), level-diff penalty, PLAYER_LevelUp (0x6FD0B090) CharStats<<6 vitals, and emits 0x1A/1D..1F once with zero repeat leak', () => {
    // 1. Exact `/players 1` (33) vs `/players 8` (148) + level-diff penalty (clvl 10 -> 7, clvl 15 -> 1)
    const measureZombieKillXp = (playersX: number, clvl: number): number => {
      const b = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayersX: playersX,
        initialRightSkill: 47,
        initialSkillLevels: { 47: 10 },
        initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: clvl },
      })
      const h = bootFreshClient(b, 1, 1, `XpSorc_${playersX}_${clvl}`)
      const pPlr = h.getPlayerPtr()
      const exp0 = STATLIST_GetUnitStat113c(b.m, pPlr, STAT_EXPERIENCE, 0) >>> 0
      const z = b.createKernelMonsterInRoom({ classId: 5, x: 5563, y: 5920, hp: 10, maxHp: 10 })
      b.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, z.unitId))
      stepFrames(b, 30)
      return ((STATLIST_GetUnitStat113c(b.m, pPlr, STAT_EXPERIENCE, 0) >>> 0) - exp0) >>> 0
    }
    expect(measureZombieKillXp(1, 1)).toBe(33)
    expect(measureZombieKillXp(8, 1)).toBe(148)
    expect(measureZombieKillXp(1, 10)).toBe(7)
    expect(measureZombieKillXp(1, 15)).toBe(1)

    // 2. Level-up (`490` XP -> kill Fallen `classId=19` -> `>= 500` XP -> Level 2) + VA flips + zero repeat `0x1D/1E/1F` leak
    const lvlBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 47,
      initialSkillLevels: { 47: 5 },
      initialPlayerStats: {
        4: 0, // statPts
        5: 0, // newSkills
        8: 200 << 8,
        9: 200 << 8,
        12: 1, // level 1
        13: 490, // 10 XP away from Level 2 threshold (500)
      },
    })
    const lvlHandle = bootFreshClient(lvlBridge, 1, 1, 'LevelSorc')
    const pPlr = lvlHandle.getPlayerPtr()
    const maxHpBefore = STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_MAXHP, 0) | 0
    const maxManaBefore = STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_MAXMANA, 0) | 0
    const maxStamBefore = STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_MAXSTAMINA, 0) | 0

    // Before kill: idle frames must NOT hit level-up or XP distribution VAs.
    beginVaTrace113c()
    stepFrames(lvlBridge, 3)
    const preLvlTrace = endVaTrace113c()
    expect(preLvlTrace.has('D2Game:0x6FCFEEE0')).toBe(false)
    expect(preLvlTrace.has('D2Game:0x6FCFE6D0')).toBe(false)
    expect(preLvlTrace.has('D2Game:0x6FD0B090')).toBe(false)
    lvlBridge.drainUncompressedS2CPackets(1)

    const fallen = lvlBridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920, hp: 10, maxHp: 10 })
    lvlBridge.stepFrame()
    lvlBridge.drainUncompressedS2CPackets(1)

    beginVaTrace113c()
    lvlBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, fallen.unitId))
    stepFrames(lvlBridge, 45)
    const lvlTrace = endVaTrace113c()

    expect(lvlTrace.has('D2Game:0x6FCFEEE0')).toBe(true) // SUNITDMG_DistributeExperience
    expect(lvlTrace.has('D2Game:0x6FCFE6D0')).toBe(true) // SUNITDMG_AddPlayerExperienceAndCheckLevelUp
    expect(lvlTrace.has('D2Game:0x6FD0B090')).toBe(true) // PLAYER_LevelUp
    expect(lvlTrace.has('D2Game:0x6FC4BE20')).toBe(true) // PLAYER_CheckAndSendCharSaveToClient
    expect(lvlTrace.has('D2Game:0x6FCEC030')).toBe(true) // PLAYER_SyncClientLifeManaStaminaGoldAndCoords
    expect(lvlTrace.has('D2Game:0x6FCABDA0')).toBe(true) // NET_SendPacket1A1B1C_StatUpdate

    // Exact 1.13c Sorceress `CharStats.bin` level-up deltas (`LifePerLevel=4<<6=256`, `ManaPerLevel=8<<6=512`, `StaminaPerLevel=4<<6=256`)
    expect(STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_LEVEL, 0)).toBe(2)
    expect(STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_STATPTS, 0)).toBe(5)
    expect(STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_NEWSKILLS, 0)).toBe(1)
    expect(STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_MAXHP, 0)).toBe(maxHpBefore + (4 << 6))
    expect(STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_MAXMANA, 0)).toBe(maxManaBefore + (8 << 6))
    expect(STATLIST_GetUnitBaseStat113c(lvlBridge.m, pPlr, STAT_MAXSTAMINA, 0)).toBe(maxStamBefore + (4 << 6))

    const lvlPkts = lvlBridge.drainUncompressedS2CPackets(1)
    const expPkts = lvlPkts.filter((p) => p.bytes[0] === 0x1a || p.bytes[0] === 0x1b || p.bytes[0] === 0x1c)
    const statPkts = lvlPkts.filter((p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f)
    expect(expPkts.length).toBeGreaterThanOrEqual(1)
    expect(statPkts.length).toBeGreaterThanOrEqual(1)

    // Subsequent 40 idle frames must emit ZERO repeat `0x1D`/`0x1E`/`0x1F` packets (`STATLIST_FreeModStats113c` cleared `pModStat`).
    stepFrames(lvlBridge, 40)
    const postPkts: UncompressedS2CPacketRecord113c[] = lvlBridge.drainUncompressedS2CPackets(1)
    const leakedStatPkts = postPkts.filter(
      (p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f,
    )
    expect(leakedStatPkts.length).toBe(0)
  })

  it('maintains strict multi-client isolation via C2S_DispatchPacketMem113c (client 1 vs client 2 targeting distinct monsters)', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 36,
      initialRightSkill: 47,
      initialSkillLevels: { 36: 5, 47: 5 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 10 },
    })
    const h1 = bootFreshClient(bridge, 1, 1, 'SorcOne')
    const h2 = bootFreshClient(bridge, 1, 2, 'SorcTwo')
    const p1 = h1.getPlayerPtr()
    const p2 = h2.getPlayerPtr()
    expect(p1).not.toBe(p2)

    const monEast = bridge.createKernelMonsterInRoom({ classId: 5, x: 5564, y: 5920, hp: 100, maxHp: 100 })
    const monWest = bridge.createKernelMonsterInRoom({ classId: 5, x: 5556, y: 5920, hp: 100, maxHp: 100 })
    bridge.stepFrame()

    const c1Mana0 = STATLIST_GetUnitStat113c(bridge.m, p1, STAT_MANA, 0)
    const c2Mana0 = STATLIST_GetUnitStat113c(bridge.m, p2, STAT_MANA, 0)

    // Client 1 casts `#36 Fire Bolt` (`0x06`) at `monEast` ONLY: Client 2 & `monWest` remain untouched.
    bridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, monEast.unitId))
    stepFrames(bridge, 20)
    expect(STATLIST_GetUnitStat113c(bridge.m, p1, STAT_MANA, 0)).toBeLessThan(c1Mana0)
    expect(STATLIST_GetUnitStat113c(bridge.m, p2, STAT_MANA, 0)).toBe(c2Mana0)
    expect(STATLIST_GetUnitStat113c(bridge.m, monEast.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(100)
    expect(STATLIST_GetUnitStat113c(bridge.m, monWest.pMonster, STAT_HITPOINTS, 0) >> 8).toBe(100)

    // Client 2 casts `#47 Fire Ball` (`0x0D`) at `monWest` ONLY: Client 1 spends 0 mana (only
    // authentic `EVENT 3` passive mana regen `+17/frame × 20 frames = +340`), `monWest` takes damage.
    const c1ManaAfter1 = STATLIST_GetUnitStat113c(bridge.m, p1, STAT_MANA, 0)
    bridge.feedC2SPacket(2, makeC2sSkillOnUnit(0x0d, 1, monWest.unitId))
    stepFrames(bridge, 20)
    expect(STATLIST_GetUnitStat113c(bridge.m, p1, STAT_MANA, 0)).toBe(
      Math.min(200 << 8, c1ManaAfter1 + 20 * 17),
    )
    expect(STATLIST_GetUnitStat113c(bridge.m, p2, STAT_MANA, 0)).toBeLessThan(c2Mana0)
    expect(STATLIST_GetUnitStat113c(bridge.m, monWest.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(100)

    // Location-targeted multi-client isolation: Client 1 casts `#54 Teleport` (`0x0C`) to `(5566, 5924)`;
    // Client 2 stays at `(5560, 5920)` with unchanged mana.
    const tpBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 54,
      initialSkillLevels: { 54: 1 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 18 },
    })
    const tpH1 = bootFreshClient(tpBridge, 1, 1, 'TpSorcOne')
    const tpH2 = bootFreshClient(tpBridge, 1, 2, 'TpSorcTwo')
    const tpP1 = tpH1.getPlayerPtr()
    const tpP2 = tpH2.getPlayerPtr()
    const tpMana1Before = STATLIST_GetUnitStat113c(tpBridge.m, tpP1, STAT_MANA, 0)
    const tpMana2Before = STATLIST_GetUnitStat113c(tpBridge.m, tpP2, STAT_MANA, 0)
    tpBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5566, 5924))
    stepFrames(tpBridge, 16)
    expect(UNITS_GetX113c(tpBridge.m, tpP1)).toBe(5566)
    expect(UNITS_GetY113c(tpBridge.m, tpP1)).toBe(5924)
    // Teleport `#54` deducts 24 mana on action frame 6; remaining 10 frames regenerate `+10 * 17` 256ths.
    expect(STATLIST_GetUnitStat113c(tpBridge.m, tpP1, STAT_MANA, 0)).toBe(
      tpMana1Before - (24 << 8) + 10 * 17,
    )
    expect(UNITS_GetX113c(tpBridge.m, tpP2)).toBe(5560)
    expect(UNITS_GetY113c(tpBridge.m, tpP2)).toBe(5920)
    expect(STATLIST_GetUnitStat113c(tpBridge.m, tpP2, STAT_MANA, 0)).toBe(tpMana2Before)
  })

  it('enforces pre-2C ownedItems equip/unequip/weapon-swap idempotency, unpolluted .d2s base stats, explicit invalid skill/weapon throws, and zero D2Rng usage on kernel combat/XP', () => {
    // 1. Equip / unequip (5 cycles) + weapon swap (4 swaps) idempotency & unpolluted `.d2s` base stats
    const d2sItems: D2sItemInput[] = [
      {
        id: 1,
        code: 'amu',
        location: 0, // Inventory
        bodyLoc: 0,
        gridX: 0,
        gridY: 0,
        storePage: 1,
        quality: 4,
        ilvl: 10,
        identified: true,
        compact: false,
        stats: [
          { statId: STAT_STRENGTH, param: 0, value: 15 },
          { statId: STAT_ITEM_ALLSKILLS, param: 0, value: 2 },
        ],
      },
      {
        id: 2,
        code: 'ssd',
        location: 1, // Equipped primary right hand
        bodyLoc: 4,
        gridX: 0,
        gridY: 0,
        storePage: 0,
        quality: 4,
        ilvl: 10,
        identified: true,
        compact: false,
        durability: 24,
        maxDurability: 24,
        stats: [{ statId: STAT_STRENGTH, param: 0, value: 4 }],
      },
      {
        id: 3,
        code: 'wnd',
        location: 1, // Equipped alternate right hand
        bodyLoc: 11,
        gridX: 0,
        gridY: 0,
        storePage: 0,
        quality: 4,
        ilvl: 10,
        identified: true,
        compact: false,
        durability: 15,
        maxDurability: 15,
        stats: [{ statId: STAT_ITEM_ALLSKILLS, param: 0, value: 1 }],
      },
    ]
    const initialD2s = writeD2sSave113c(
      {
        name: 'IdempSorc',
        classId: 1,
        level: 10,
        statusFlags: 0x20,
        progression: 0,
        activeDifficulty: 0,
        activeAct: 0,
        mapSeed: 0x20312b2b,
        hotkeys: new Array<number>(16).fill(0xffff),
        leftSkill: 0,
        rightSkill: 36,
        attributes: {
          strength: 25,
          energy: 35,
          dexterity: 25,
          vitality: 15,
          statPts: 0,
          newSkills: 0,
          hitpointsFixed: 60 * 256,
          maxHpFixed: 60 * 256,
          manaFixed: 60 * 256,
          maxManaFixed: 60 * 256,
          staminaFixed: 80 * 256,
          maxStaminaFixed: 80 * 256,
          level: 10,
          experience: 0,
          gold: 0,
          goldBank: 0,
        },
        skills: new Uint8Array(30),
        items: d2sItems,
      },
      getServerItemDataTables(),
    )
    const adapter = new LocalKernelD2gsAdapter113c({
      d2s: initialD2s,
      areaId: 2,
      x: 5560,
      y: 5920,
    })
    const session = new OnlineSession()
    session.attachGameServer(adapter)
    session.tick(40, 1000)
    expect(session.phase).toBe('ingame')

    const clientId = adapter.handle.clientId
    const m = adapter.bridge.m
    const pPlr = adapter.handle.getPlayerPtr()
    const owned = adapter.bridge.getPlayerOwnedItems(clientId)
    const bonusAmulet = owned.find((it) => it.code.trim() === 'amu')
    expect(bonusAmulet).toBeDefined()

    const baseStr0 = STATLIST_GetUnitBaseStat113c(m, pPlr, STAT_STRENGTH, 0) | 0
    const effStr0 = STATLIST_GetUnitStat113c(m, pPlr, STAT_STRENGTH, 0) | 0
    const effAllSk0 = STATLIST_GetUnitStat113c(m, pPlr, STAT_ITEM_ALLSKILLS, 0) | 0
    const effMinDmg0 = STATLIST_GetUnitStat113c(m, pPlr, STAT_MINDAMAGE, 0) | 0
    const effMaxDmg0 = STATLIST_GetUnitStat113c(m, pPlr, STAT_MAXDAMAGE, 0) | 0
    expect(baseStr0).toBe(25)
    expect(effStr0).toBe(29) // 25 base + 4 from equipped `ssd`
    expect(effAllSk0).toBe(0)
    expect(effMinDmg0).toBeGreaterThan(0)
    expect(effMaxDmg0).toBeGreaterThanOrEqual(effMinDmg0)

    // Repeat equip -> unequip of `bonusAmulet` (bodyLoc 2) 5 times: zero stat drift!
    for (let round = 0; round < 5; round++) {
      adapter.bridge.feedC2SPacket(clientId, makeC2sPickFromInv(bonusAmulet!.id))
      adapter.bridge.stepFrame()
      adapter.bridge.feedC2SPacket(clientId, makeC2sEquipFromCursor(bonusAmulet!.id, 2))
      adapter.bridge.stepFrame()
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_STRENGTH, 0) | 0).toBe(44) // 25 + 4 + 15
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_ITEM_ALLSKILLS, 0) | 0).toBe(2)
      // Base stat & exported `.d2s` MUST stay unpolluted at `25` while equipped!
      expect(STATLIST_GetUnitBaseStat113c(m, pPlr, STAT_STRENGTH, 0) | 0).toBe(25)
      expect(readD2sSave113c(adapter.exportD2s()).attributes.strength).toBe(25)

      adapter.bridge.feedC2SPacket(clientId, makeC2sUnequipToCursor(2))
      adapter.bridge.stepFrame()
      adapter.bridge.feedC2SPacket(clientId, makeC2sDropToInv(bonusAmulet!.id, 0, 0, 0))
      adapter.bridge.stepFrame()
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_STRENGTH, 0) | 0).toBe(effStr0)
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_ITEM_ALLSKILLS, 0) | 0).toBe(effAllSk0)
      expect(STATLIST_GetUnitBaseStat113c(m, pPlr, STAT_STRENGTH, 0) | 0).toBe(baseStr0)
    }

    // Weapon swap (`0x60`) 4 times (back to primary tab): exact zero drift!
    for (let s = 0; s < 2; s++) {
      adapter.bridge.feedC2SPacket(clientId, new Uint8Array([0x60]))
      adapter.bridge.stepFrame()
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_STRENGTH, 0) | 0).toBe(25)
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_ITEM_ALLSKILLS, 0) | 0).toBe(1)

      adapter.bridge.feedC2SPacket(clientId, new Uint8Array([0x60]))
      adapter.bridge.stepFrame()
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_STRENGTH, 0) | 0).toBe(effStr0)
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_ITEM_ALLSKILLS, 0) | 0).toBe(effAllSk0)
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_MINDAMAGE, 0) | 0).toBe(effMinDmg0)
      expect(STATLIST_GetUnitStat113c(m, pPlr, STAT_MAXDAMAGE, 0) | 0).toBe(effMaxDmg0)
    }
    session.leaveGame()

    // 2. Negative throws: monster-only skill (`skillId=200`) and corrupt weapon code (`'zzz'`)
    const badSkillBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 200,
      initialSkillLevels: { 200: 1 },
    })
    bootFreshClient(badSkillBridge, 1, 1, 'BadSkSorc')
    badSkillBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5564, 5920))
    expect(() => badSkillBridge.stepFrame()).toThrow(/Unknown 1\.13c player skillId=200/)

    const badWeaponBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 0,
      initialItems: [makeTestItem(7010, 'zzz', { location: 1, bodyLoc: 4 })],
    })
    // Authentic Phase 2D-2 kernel JM hydration fails fast at join on unknown item code 'zzz'
    expect(() => bootFreshClient(badWeaponBridge, 4, 1, 'BadWepBarb')).toThrow(
      /Unknown 1\.13c item code "zzz" in kernel ItemsTxt linker/,
    )

    // 3. Zero legacy `D2Rng` (`this.rng`) consumption during kernel melee, Fire Ball, kill XP, and level-up
    const meleeRngBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 0,
      initialPlayerStats: {
        2: 200,
        6: 500 << 8,
        7: 500 << 8,
        12: 10,
        19: 5000,
        21: 10,
        22: 15,
      },
    })
    bootFreshClient(meleeRngBridge, 4, 1, 'ZeroRngBarb')
    const meleeZombie = meleeRngBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 100, maxHp: 100 })
    meleeRngBridge.stepFrame()

    const killRngBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 47,
      initialSkillLevels: { 47: 8 },
      initialPlayerStats: {
        6: 500 << 8,
        7: 500 << 8,
        8: 200 << 8,
        9: 200 << 8,
        12: 1,
        13: 498, // maggotbaby1 (`mlvl=16`, `wTcId=0`) yields >=2 XP after 5/256 level-diff scaling -> >=500 (Level 2)
      },
    })
    const killRngHandle = bootFreshClient(killRngBridge, 1, 1, 'ZeroRngSorc')
    const pKillRngPlr = killRngHandle.getPlayerPtr()
    // `maggotbaby1` (`classId=180`) has legitimate `wTcId === 0` (no Phase-2C drop RNG) and positive XP!
    const zeroTcMon = killRngBridge.createKernelMonsterInRoom({ classId: 180, x: 5562, y: 5920, hp: 1, maxHp: 1 })
    killRngBridge.stepFrame()

    const randSpy = vi.spyOn(D2Rng.prototype, 'rand')
    const randRangeSpy = vi.spyOn(D2Rng.prototype, 'randRange')
    const nextSpy = vi.spyOn(D2Rng.prototype, 'next')
    try {
      // Melee strike (`0x06`, up to 3 swings to resolve authentic 1.13c To-Hit on `pUnit->hSeed`)
      for (let swing = 0; swing < 3; swing++) {
        if ((STATLIST_GetUnitStat113c(meleeRngBridge.m, meleeZombie.pMonster, STAT_HITPOINTS, 0) >> 8) < 100) {
          break
        }
        meleeRngBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, meleeZombie.unitId))
        stepFrames(meleeRngBridge, 18)
      }
      const hpAfterMelee = STATLIST_GetUnitStat113c(meleeRngBridge.m, meleeZombie.pMonster, STAT_HITPOINTS, 0) >> 8
      expect(hpAfterMelee).toBeLessThan(100)
      expect(hpAfterMelee).toBeGreaterThan(0)

      // Fire Ball (`0x0D`) kill + XP + Level-Up (`1 -> 2`)
      killRngBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, zeroTcMon.unitId))
      stepFrames(killRngBridge, 45)
      expect(killRngBridge.m.get(zeroTcMon.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
      expect(STATLIST_GetUnitBaseStat113c(killRngBridge.m, pKillRngPlr, STAT_EXPERIENCE, 0) >>> 0).toBeGreaterThanOrEqual(500)
      expect(STATLIST_GetUnitBaseStat113c(killRngBridge.m, pKillRngPlr, STAT_LEVEL, 0)).toBe(2)

      // Strictly ZERO calls to legacy `D2Rng` during all kernel combat/missile/XP/level-up steps!
      expect(randSpy).not.toHaveBeenCalled()
      expect(randRangeSpy).not.toHaveBeenCalled()
      expect(nextSpy).not.toHaveBeenCalled()
    } finally {
      randSpy.mockRestore()
      randRangeSpy.mockRestore()
      nextSpy.mockRestore()
    }
  })

  it('sweeps all 210 player class skills (0x0D/0x0C/0x06) and all 8 corpse skills on fresh D2gsKernelBridge113c with zero crashes', () => {
    const classRanges: ReadonlyArray<readonly [0 | 1 | 2 | 3 | 4 | 5 | 6, number, number]> = [
      [0, 6, 35], // Amazon
      [1, 36, 65], // Sorceress
      [2, 66, 95], // Necromancer
      [3, 96, 125], // Paladin
      [4, 126, 155], // Barbarian
      [5, 221, 250], // Druid
      [6, 251, 280], // Assassin
    ]
    const crashes: string[] = []
    let skillsTested = 0
    for (const [charClass, start, end] of classRanges) {
      for (let sk = start; sk <= end; sk++) {
        skillsTested++
        try {
          const bridge = new D2gsKernelBridge113c({
            areaId: 2,
            spawnX: 5560,
            spawnY: 5920,
            initialLeftSkill: sk,
            initialRightSkill: sk,
            initialPlayerStats: { 6: 200 << 8, 7: 200 << 8, 8: 200 << 8, 9: 200 << 8, 12: 30 },
            initialSkillLevels: { [sk]: 10 },
          })
          bootFreshClient(bridge, charClass, 1, `Sk${sk}`)
          const mon = bridge.createKernelMonsterInRoom({ classId: 5, x: 5563, y: 5920, hp: 500, maxHp: 500 })
          bridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, mon.unitId))
          stepFrames(bridge, 12)
          bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5563, 5920))
          stepFrames(bridge, 12)
          bridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, mon.unitId))
          stepFrames(bridge, 12)
        } catch (err) {
          crashes.push(`class=${charClass} sk=${sk}: ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    }
    expect(skillsTested).toBe(210)
    expect(crashes).toEqual([])

    // All 8 player corpse-targeting skills on a freshly killed Fallen corpse (`mode = 12`).
    const corpseSkills: ReadonlyArray<readonly [0 | 1 | 2 | 3 | 4 | 5 | 6, number]> = [
      [2, 70], // Raise Skeleton
      [2, 74], // Corpse Explosion
      [2, 80], // Skeletal Mage
      [2, 83], // Desecrate/Poison Explosion
      [2, 95], // Revive
      [4, 131], // Find Potion
      [4, 142], // Find Item
      [4, 150], // Grim Ward
    ]
    const corpseCrashes: string[] = []
    for (const [charClass, sk] of corpseSkills) {
      try {
        const bridge = new D2gsKernelBridge113c({
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialRightSkill: sk,
          initialPlayerStats: { 6: 200 << 8, 7: 200 << 8, 8: 200 << 8, 9: 200 << 8, 12: 30 },
          initialSkillLevels: { [sk]: 10 },
        })
        bootFreshClient(bridge, charClass, 1, `Corpse${sk}`)
        const corpse = bridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920, hp: 1, maxHp: 10 })
        bridge.m.set(corpse.pMonster, D2UnitStrc.dwAnimMode, 12)
        bridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, corpse.unitId))
        stepFrames(bridge, 12)
      } catch (err) {
        corpseCrashes.push(`class=${charClass} sk=${sk}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    expect(corpseCrashes).toEqual([])

    // Energy Shield (`#58`) struck by an adjacent Zombie over 65 frames (`0x6FDEF0B0` / `0x6FDE4EC4` / `0x6FDE4EE4`).
    const esBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 58,
      initialPlayerStats: { 6: 500 << 8, 7: 500 << 8, 8: 500 << 8, 9: 500 << 8, 12: 30 },
      initialSkillLevels: { 58: 10 },
    })
    bootFreshClient(esBridge, 1, 1, 'EsStruckSorc')
    esBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 500, maxHp: 500 })
    esBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5560, 5920))
    expect(() => stepFrames(esBridge, 65)).not.toThrow()

    // Multi-tick pet-follow (`Valkyrie #32`, `Clay Golem #75`, `Carrion Vine #231`, `Shadow Warrior #268`)
    // with C2S `0x03` owner walk away over 50 total frames (exercises `PATH_GetDirectionRing` & offset LUTs).
    const petFollowCases: ReadonlyArray<readonly [0 | 1 | 2 | 3 | 4 | 5 | 6, number]> = [
      [0, 32], // Valkyrie
      [2, 75], // Clay Golem
      [5, 231], // Carrion Vine
      [6, 268], // Shadow Warrior
    ]
    const petCrashes: string[] = []
    for (const [charClass, sk] of petFollowCases) {
      try {
        const petBridge = new D2gsKernelBridge113c({
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialRightSkill: sk,
          initialPlayerStats: { 6: 400 << 8, 7: 400 << 8, 8: 400 << 8, 9: 400 << 8, 12: 30 },
          initialSkillLevels: { [sk]: 10 },
        })
        bootFreshClient(petBridge, charClass, 1, `PetFollow${sk}`)
        petBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5562, 5920))
        stepFrames(petBridge, 15)
        petBridge.feedC2SPacket(1, makeC2sMove(5574, 5920))
        stepFrames(petBridge, 35)
      } catch (err) {
        petCrashes.push(`class=${charClass} sk=${sk}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    expect(petCrashes).toEqual([])

    // Iter 4: Druid Werewolf (`#223`) & Werebear (`#228`) chase-attack (distance 6, `0x06` Attack + `#232 Feral Rage` / `#233 Maul`),
    // Dire Wolf (`#237`) chase, and Act 5 running monsters (`classId >= 410`) entering `MONMODE_RUN (15)`
    // exercise the 16-byte tail `0x6FDDC9F8..0x6FDDCA08` of `plrSwitch6fddc5f8` (`1,040` bytes).
    const morphChaseCases: ReadonlyArray<readonly [number, number]> = [
      [223, 0],   // Werewolf + Normal Attack
      [223, 232], // Werewolf + Feral Rage
      [228, 0],   // Werebear + Normal Attack
      [228, 233], // Werebear + Maul
    ]
    const morphCrashes: string[] = []
    for (const [morphSkill, attackSkill] of morphChaseCases) {
      try {
        const mb = new D2gsKernelBridge113c({
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialLeftSkill: attackSkill,
          initialRightSkill: morphSkill,
          initialPlayerStats: { 6: 1000 << 8, 7: 1000 << 8, 8: 1000 << 8, 9: 1000 << 8, 12: 50 },
          initialSkillLevels: { [morphSkill]: 10, ...(attackSkill > 0 ? { [attackSkill]: 10 } : {}) },
        })
        bootFreshClient(mb, 5, 1, `Morph${morphSkill}_${attackSkill}`)
        const mon = mb.createKernelMonsterInRoom({ classId: 5, x: 5566, y: 5920, hp: 500, maxHp: 500 })
        mb.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5560, 5920))
        stepFrames(mb, 10)
        mb.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, mon.unitId))
        stepFrames(mb, 25)
      } catch (err) {
        morphCrashes.push(`morph=${morphSkill} atk=${attackSkill}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    expect(morphCrashes).toEqual([])

    // Dire Wolf (`#237`, `classId = 420 >= 0x19A`) chase + Act 5 running monster (`classId = 441, 502`) entering `MONMODE_RUN (15)`.
    const wolfBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 237,
      initialPlayerStats: { 6: 600 << 8, 7: 600 << 8, 8: 600 << 8, 9: 600 << 8, 12: 40 },
      initialSkillLevels: { 237: 10 },
    })
    bootFreshClient(wolfBridge, 5, 1, 'DireWolfChase')
    wolfBridge.createKernelMonsterInRoom({ classId: 5, x: 5566, y: 5920, hp: 500, maxHp: 500 })
    const act5RunMon = wolfBridge.createKernelMonsterInRoom({ classId: 441, x: 5564, y: 5922, hp: 500, maxHp: 500 })
    // Verify full 1,040-byte `plrSwitch6fddc5f8` tail + Iter 4 swept D2Common/D2Game static tables are hydrated in memory.
    expect(hasLoadedU32_113c(wolfBridge.m, 0x6fddc9f8)).toBe(true)
    expect(wolfBridge.m.u32(0x6fddc9f8)).toBe(1)
    expect(hasLoadedU32_113c(wolfBridge.m, 0x6fddca04)).toBe(true)
    expect(wolfBridge.m.u32(0x6fddca04)).toBe(0)
    expect(wolfBridge.m.u32(0x6fde4e7c)).toBe(1)
    expect(wolfBridge.m.u32(0x6fde4084)).toBe(1)
    expect(wolfBridge.m.u32(0x6fd1ce00)).toBe(48)
    expect(wolfBridge.m.u32(0x6fd1ce38)).toBe(59)
    expect(wolfBridge.m.u32(0x6fd1ce7c)).toBe(1)
    expect(wolfBridge.m.u32(0x6fd1ce88)).toBe(4)
    expect(wolfBridge.m.u32(0x6fd1bc1c)).toBe(0x6fcbd3b0)
    expect(wolfBridge.m.u32(0x6fd1cee8)).toBe(2)
    expect(wolfBridge.m.u32(0x6fd1b69c)).toBe(0x11f)
    expect(wolfBridge.m.u32(0x6fd1bb08)).toBe(0x1100311f)
    expect(wolfBridge.m.u32(0x6fd1d038)).toBe(0xfffffffb)
    expect(wolfBridge.m.u32(0x6fd2e600)).toBe(1)
    expect(wolfBridge.m.u32(0x6fd2f3c0)).toBe(4)
    expect(wolfBridge.m.u32(0x6fd2f4fc)).toBe(0x6fc44250)
    expect(() => {
      UNITS_ChangeAnimMode113c(wolfBridge.m, act5RunMon.pMonster, 15)
      wolfBridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5561, 5920))
      stepFrames(wolfBridge, 15)
      wolfBridge.feedC2SPacket(1, makeC2sMove(5572, 5920))
      stepFrames(wolfBridge, 35)
    }).not.toThrow()

    // Iter 4: Unique/Boss monster with `uMod = 27` (Spectral Hit, `bBoss |= 0x08`) fighting player
    // (both monster-hits-player and player-kills-monster) exercises `0x6FD1CE00` via `D2Game:0x6FC42B60`.
    const spectralHitBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 0,
      initialRightSkill: 47,
      initialPlayerStats: { 6: 2000 << 8, 7: 2000 << 8, 8: 500 << 8, 9: 500 << 8, 12: 40 },
      initialSkillLevels: { 47: 20 },
    })
    bootFreshClient(spectralHitBridge, 1, 1, 'SpectralBossTest')
    const specBoss1 = spectralHitBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 5000, maxHp: 5000 })
    const pSpecMonData1 = spectralHitBridge.m.get(specBoss1.pMonster, D2UnitStrc.pUnitData) >>> 0
    spectralHitBridge.m.setU8((pSpecMonData1 + 0x16) >>> 0, spectralHitBridge.m.u8((pSpecMonData1 + 0x16) >>> 0) | 0x08)
    spectralHitBridge.m.setU8((pSpecMonData1 + 0x1c) >>> 0, 27)
    beginVaTrace113c()
    expect(() => stepFrames(spectralHitBridge, 60)).not.toThrow()
    const specHitTrace = endVaTrace113c()
    expect(specHitTrace.has('D2Game:0x6FC42B60')).toBe(true)

    // Player-kills-monster mode on a `uMod = 27` Spectral Hit boss.
    const specBoss2 = spectralHitBridge.createKernelMonsterInRoom({ classId: 5, x: 5562, y: 5920, hp: 20, maxHp: 20 })
    const pSpecMonData2 = spectralHitBridge.m.get(specBoss2.pMonster, D2UnitStrc.pUnitData) >>> 0
    spectralHitBridge.m.setU8((pSpecMonData2 + 0x16) >>> 0, spectralHitBridge.m.u8((pSpecMonData2 + 0x16) >>> 0) | 0x08)
    spectralHitBridge.m.setU8((pSpecMonData2 + 0x1c) >>> 0, 27)
    expect(() => {
      spectralHitBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, specBoss2.unitId))
      stepFrames(spectralHitBridge, 25)
    }).not.toThrow()
  }, 120_000)

  it('delivers 0x01/0x00/0x02 handshake packets intact on 0x6B fast-path and autoProcessSystemPackets=false batch with 0 Frame-1 duplicate 0x1D/1E/1F packets (kills M14) and rejects truncated skill packets before side effects', () => {
    // 1. 0x6B fast-path (`curState === 0`, no prior 0x68): MUST preserve [0x01, 0x00, 0x02, 0x0b, ...]
    const fastBridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    fastBridge.registerHeadlessClient(1)
    fastBridge.feedC2SPacket(1, new Uint8Array([0x6b]))
    const fastOps = fastBridge.drainUncompressedS2CPackets(1).map((p) => p.bytes[0]!)
    expect(fastOps.slice(0, 4)).toEqual([0x01, 0x00, 0x02, 0x0b])
    // Frame 1 immediately after 0x6B MUST emit ZERO duplicate 0x1D/0x1E/0x1F stat packets (kills M14).
    fastBridge.stepFrame()
    const fastF1StatPkts = fastBridge
      .drainUncompressedS2CPackets(1)
      .filter((p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f)
    expect(fastF1StatPkts.length).toBe(0)

    // 2. `autoProcessSystemPackets: false` with queued `0x68` + `0x6B` before `pumpInboundQueues()`
    const batchBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      autoProcessSystemPackets: false,
    })
    batchBridge.registerHeadlessClient(1)
    batchBridge.feedC2SPacket(
      1,
      encodeC2sGameLogon({
        gameHash: 0x20312b2b,
        gameToken: 1,
        charClass: 1,
        versionByte: 0x0d,
        charName: 'BatchSorc',
      }),
    )
    batchBridge.feedC2SPacket(1, new Uint8Array([0x6b]))
    batchBridge.pumpInboundQueues()
    const batchOps = batchBridge.drainUncompressedS2CPackets(1).map((p) => p.bytes[0]!)
    expect(batchOps.slice(0, 4)).toEqual([0x01, 0x00, 0x02, 0x0b])
    batchBridge.stepFrame()
    const batchF1StatPkts = batchBridge
      .drainUncompressedS2CPackets(1)
      .filter((p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f)
    expect(batchF1StatPkts.length).toBe(0)

    // 3. Standard `bootFreshClient` (`0x68` + `0x6B`) Frame-1 zero `0x1D/1E/1F` check (kills M14 directly)
    const stdBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 12: 10, 13: 5000 },
    })
    bootFreshClient(stdBridge, 1, 1, 'StdSorc')
    stdBridge.stepFrame()
    const stdF1StatPkts = stdBridge
      .drainUncompressedS2CPackets(1)
      .filter((p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f)
    expect(stdF1StatPkts.length).toBe(0)

    // 4. Truncated skill packet (`[0x06]` 1 byte < 9 bytes) rejected cleanly BEFORE skill/weapon side effects
    const truncBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 200, // monster-only skill would throw if pre-dispatch ran before length check
    })
    bootFreshClient(truncBridge, 1, 1, 'TruncSorc')
    truncBridge.feedC2SPacket(1, new Uint8Array([0x06]))
    expect(() => truncBridge.stepFrame()).not.toThrow()
  })

  it('routes C2S 0x3A and 0x3B directly through kernel 0x6FCEC960 and 0x6FCEDA20 (Vitality/Energy/Shift-click clamping + exact single 0x1D per changed stat)', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 4: 5, 5: 2, 12: 10 },
    })
    const handle = bootFreshClient(bridge, 1, 1, 'StatKernelSorc')
    const pPlr = handle.getPlayerPtr()

    const vit0 = STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, 3, 0) | 0
    const ene0 = STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, 1, 0) | 0
    const maxHp0 = STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXHP, 0) >> 8
    const maxMana0 = STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXMANA, 0) >> 8
    const maxStam0 = STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXSTAMINA, 0) >> 8

    // Control (before): idle frame does not hit 0x6FCEC960 / 0x6FCEDA20.
    beginVaTrace113c()
    bridge.stepFrame()
    const preTrace = endVaTrace113c()
    expect(preTrace.has('D2Game:0x6FCEC960')).toBe(false)
    expect(preTrace.has('D2Game:0x6FCEDA20')).toBe(false)
    bridge.drainUncompressedS2CPackets(1)

    // 1. +1 Vitality (`0x3A 03 00`): Sorceress gains +1 Vit, +2 MaxHP, +1 MaxStam, exact single 0x1D/1E/1F each.
    beginVaTrace113c()
    bridge.feedC2SPacket(1, new Uint8Array([0x3a, 0x03, 0x00]))
    bridge.stepFrame()
    const vitTrace = endVaTrace113c()
    expect(vitTrace.has('D2Game:0x6FCEC960')).toBe(true)
    expect(vitTrace.has('D2Game:0x6FD0AEE0')).toBe(true)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, 3, 0)).toBe(vit0 + 1)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_STATPTS, 0)).toBe(4)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXHP, 0) >> 8).toBe(maxHp0 + 2)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXSTAMINA, 0) >> 8).toBe(maxStam0 + 1)
    const vitStatPkts = bridge
      .drainUncompressedS2CPackets(1)
      .filter((p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f)
    expect(vitStatPkts.filter((p) => p.bytes[1] === 3).length).toBe(1)
    expect(vitStatPkts.filter((p) => p.bytes[1] === STAT_STATPTS).length).toBe(1)
    expect(vitStatPkts.filter((p) => p.bytes[1] === STAT_MAXHP).length).toBe(1)
    expect(vitStatPkts.filter((p) => p.bytes[1] === STAT_MAXSTAMINA).length).toBe(1)

    // 2. +1 Energy (`0x3A 01 00`): Sorceress gains +1 Ene, +2 MaxMana, exact single 0x1D/1E/1F each.
    bridge.feedC2SPacket(1, new Uint8Array([0x3a, 0x01, 0x00]))
    bridge.stepFrame()
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, 1, 0)).toBe(ene0 + 1)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_STATPTS, 0)).toBe(3)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXMANA, 0) >> 8).toBe(maxMana0 + 2)
    const eneStatPkts = bridge
      .drainUncompressedS2CPackets(1)
      .filter((p) => p.bytes[0] === 0x1d || p.bytes[0] === 0x1e || p.bytes[0] === 0x1f)
    expect(eneStatPkts.filter((p) => p.bytes[1] === 1).length).toBe(1)
    expect(eneStatPkts.filter((p) => p.bytes[1] === STAT_STATPTS).length).toBe(1)
    expect(eneStatPkts.filter((p) => p.bytes[1] === STAT_MAXMANA).length).toBe(1)

    // 3. Shift-click Vitality (`0x3A 03 63`, spendCount=100 > availPts=3): clamps to remaining 3 pts!
    bridge.feedC2SPacket(1, new Uint8Array([0x3a, 0x03, 0x63]))
    bridge.stepFrame()
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_STATPTS, 0)).toBe(0)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, 3, 0)).toBe(vit0 + 4)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXHP, 0) >> 8).toBe(maxHp0 + 8)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_MAXSTAMINA, 0) >> 8).toBe(maxStam0 + 4)
    bridge.drainUncompressedS2CPackets(1)

    // 4. `0x3B` SpendSkillPoint (`#36 Fire Bolt`): hits 0x6FCEDA20, emits exact single 0x1D STAT_NEWSKILLS.
    beginVaTrace113c()
    bridge.feedC2SPacket(1, new Uint8Array([0x3b, 36, 0]))
    bridge.stepFrame()
    const skTrace = endVaTrace113c()
    expect(skTrace.has('D2Game:0x6FCEDA20')).toBe(true)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlr, STAT_NEWSKILLS, 0)).toBe(1)
    const skPkts = bridge.drainUncompressedS2CPackets(1)
    expect(skPkts.filter((p) => p.bytes[0] === 0x1d && p.bytes[1] === STAT_NEWSKILLS).length).toBe(1)
    expect(skPkts.some((p) => p.bytes[0] === 0x21)).toBe(true)
  })

  it('isolates dual-wield off-hand local stats, selects 2H damage for hybrid 1or2handed swords, avoids +STR/+DEX equip-req double-counting, and projects compact socketed runes via 0x28', () => {
    // 1. Dual-wield Barbarian: `ssd` (+50% ED, 2..7 -> 3..10) + off-hand `bsd` (reqstr=48, +200% ED, +30 maxdmg,
    // plus socketed `r10` Thul cold damage and `r19` Fal +10 STR).
    // Off-hand `ISC_FLAG_DAMAGE_RELATED` stats (`17, 18, 21..24, 54, 55, 56`) MUST NOT leak onto `pPlayer`,
    // while off-hand non-damage global stats (`r19` +10 STR) MUST still project (base STR=50 meets `bsd` reqstr=48 -> 60)!
    const dwBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 50, 12: 45 },
      initialItems: [
        makeTestItem(8001, 'ssd', {
          location: 1,
          bodyLoc: 4,
          quality: 4,
          stats: [
            { statId: 17, value: 50 },
            { statId: 18, value: 50 },
          ],
        }),
        makeTestItem(8002, 'bsd', {
          location: 1,
          bodyLoc: 5,
          quality: 4,
          sockets: 2,
          stats: [
            { statId: 17, value: 200 },
            { statId: 18, value: 200 },
            { statId: STAT_MAXDAMAGE, value: 30 },
          ],
        }),
        makeTestItem(8003, 'r10', { location: 6, inSocket: true, compact: true }), // Thul (3..14 cold, len 75) in off-hand
        makeTestItem(8004, 'r19', { location: 6, inSocket: true, compact: true }), // Fal (+10 STR) in off-hand
      ],
    })
    const dwHandle = bootFreshClient(dwBridge, 4, 1, 'DualWieldBarb')
    const pDw = dwHandle.getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, STAT_MINDAMAGE, 0)).toBe(3)
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, STAT_MAXDAMAGE, 0)).toBe(10)
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, 17, 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, 18, 0)).toBe(0)
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, 54, 0)).toBe(0) // off-hand coldmindam isolated
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, 55, 0)).toBe(0) // off-hand coldmaxdam isolated
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, 56, 0)).toBe(0) // off-hand coldlength isolated
    expect(STATLIST_GetUnitStat113c(dwBridge.m, pDw, STAT_STRENGTH, 0)).toBe(60) // 50 base + 10 from off-hand Fal

    // Main-hand `r10` Thul MUST project its non-physical damage-related cold stats (3..14, len 75) onto `pPlayer`.
    const dwMainThulBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 50, 12: 45 },
      initialItems: [
        makeTestItem(8005, 'ssd', { location: 1, bodyLoc: 4, sockets: 1 }),
        makeTestItem(8006, 'r10', { location: 6, inSocket: true, compact: true }), // Thul in main-hand `ssd`
        makeTestItem(8007, 'bsd', { location: 1, bodyLoc: 5 }),
      ],
    })
    const pDwMain = bootFreshClient(dwMainThulBridge, 4, 1, 'MainThulBarb').getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(dwMainThulBridge.m, pDwMain, 54, 0)).toBe(3)
    expect(STATLIST_GetUnitStat113c(dwMainThulBridge.m, pDwMain, 55, 0)).toBe(14)
    expect(STATLIST_GetUnitStat113c(dwMainThulBridge.m, pDwMain, 56, 0)).toBe(75)

    // 2. Hybrid `1or2handed` Claymore (`clm`, reqstr=47, 1H 5..12 on stats 21/22, 2H 13..30 on stats 23/24):
    // Authentic 1.13c D2Common stores 1H damage on stats 21/22 (`5..12`) and 2H damage on stats 23/24 (`13..30`).
    // With compact `r06` (+9 max -> stats 22 & 24) + `r12` (+9 min -> stats 21 & 23), NO 2x double-count:
    // 2H stats 23/24 = (13+9, 30+9) = (22, 39), 1H stats 21/22 = (5+9, 12+9) = (14, 21).
    const clmSorcBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 60, 12: 45 },
      initialItems: [makeTestItem(8010, 'clm', { location: 1, bodyLoc: 4 })],
    })
    const pClmSorc = bootFreshClient(clmSorcBridge, 1, 1, 'ClmSorc').getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(clmSorcBridge.m, pClmSorc, STAT_MINDAMAGE, 0)).toBe(5)
    expect(STATLIST_GetUnitStat113c(clmSorcBridge.m, pClmSorc, STAT_MAXDAMAGE, 0)).toBe(12)
    expect(STATLIST_GetUnitStat113c(clmSorcBridge.m, pClmSorc, 23, 0)).toBe(13)
    expect(STATLIST_GetUnitStat113c(clmSorcBridge.m, pClmSorc, 24, 0)).toBe(30)

    const clmSorcSockBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 60, 12: 45 },
      initialItems: [
        makeTestItem(8013, 'clm', { location: 1, bodyLoc: 4, sockets: 2 }),
        makeTestItem(8014, 'r06', { location: 6, inSocket: true, compact: true }), // Ith (+9 max)
        makeTestItem(8015, 'r12', { location: 6, inSocket: true, compact: true }), // Sol (+9 min)
      ],
    })
    const pClmSorcSock = bootFreshClient(clmSorcSockBridge, 1, 1, 'ClmSorcSock').getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(clmSorcSockBridge.m, pClmSorcSock, STAT_MINDAMAGE, 0)).toBe(14)
    expect(STATLIST_GetUnitStat113c(clmSorcSockBridge.m, pClmSorcSock, STAT_MAXDAMAGE, 0)).toBe(21)
    expect(STATLIST_GetUnitStat113c(clmSorcSockBridge.m, pClmSorcSock, 23, 0)).toBe(22)
    expect(STATLIST_GetUnitStat113c(clmSorcSockBridge.m, pClmSorcSock, 24, 0)).toBe(39)

    const clmBarbSoloSockBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 60, 12: 45 },
      initialItems: [
        makeTestItem(8016, 'clm', { location: 1, bodyLoc: 4, sockets: 2 }),
        makeTestItem(8017, 'r06', { location: 6, inSocket: true, compact: true }),
        makeTestItem(8018, 'r12', { location: 6, inSocket: true, compact: true }),
      ],
    })
    const pClmBarbSoloSock = bootFreshClient(clmBarbSoloSockBridge, 4, 1, 'ClmBarbSolo').getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(clmBarbSoloSockBridge.m, pClmBarbSoloSock, STAT_MINDAMAGE, 0)).toBe(14)
    expect(STATLIST_GetUnitStat113c(clmBarbSoloSockBridge.m, pClmBarbSoloSock, STAT_MAXDAMAGE, 0)).toBe(21)
    expect(STATLIST_GetUnitStat113c(clmBarbSoloSockBridge.m, pClmBarbSoloSock, 23, 0)).toBe(22)
    expect(STATLIST_GetUnitStat113c(clmBarbSoloSockBridge.m, pClmBarbSoloSock, 24, 0)).toBe(39)

    const clmBarbShieldBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 60, 12: 45 },
      initialItems: [
        makeTestItem(8011, 'clm', { location: 1, bodyLoc: 4 }),
        makeTestItem(8012, 'buc', { location: 1, bodyLoc: 5 }),
      ],
    })
    const pClmBarb = bootFreshClient(clmBarbShieldBridge, 4, 1, 'ClmBarb').getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(clmBarbShieldBridge.m, pClmBarb, STAT_MINDAMAGE, 0)).toBe(5)
    expect(STATLIST_GetUnitStat113c(clmBarbShieldBridge.m, pClmBarb, STAT_MAXDAMAGE, 0)).toBe(12)

    const clmBarbShieldSockBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 60, 12: 45 },
      initialItems: [
        makeTestItem(8019, 'clm', { location: 1, bodyLoc: 4, sockets: 2 }),
        makeTestItem(8020, 'r06', { location: 6, inSocket: true, compact: true }),
        makeTestItem(8021, 'r12', { location: 6, inSocket: true, compact: true }),
        makeTestItem(8022, 'buc', { location: 1, bodyLoc: 5 }),
      ],
    })
    const pClmBarbShieldSock = bootFreshClient(clmBarbShieldSockBridge, 4, 1, 'ClmBarb1HSock').getPlayerPtr()
    expect(STATLIST_GetUnitStat113c(clmBarbShieldSockBridge.m, pClmBarbShieldSock, STAT_MINDAMAGE, 0)).toBe(14)
    expect(STATLIST_GetUnitStat113c(clmBarbShieldSockBridge.m, pClmBarbShieldSock, STAT_MAXDAMAGE, 0)).toBe(21)

    // 3. Equip requirement double-count fix: `baseStr=20` + `+15 STR` amulet (`effStr=35`) MUST REJECT
    // Ring Mail (`rng`, `reqstr=36`), and MUST SUCCEED after spending 1 `0x3A` STR point (`baseStr=21, effStr=36`).
    const reqBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 20, 4: 1, 12: 10 },
      initialItems: [
        makeTestItem(8101, 'amu', {
          location: 1,
          bodyLoc: 2,
          quality: 4,
          stats: [{ statId: STAT_STRENGTH, value: 15 }],
        }),
        makeTestItem(8102, 'rng', { location: 4 }), // on cursor
      ],
    })
    bootFreshClient(reqBridge, 1, 1, 'EquipReqSorc')
    const rngId = reqBridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'rng')!.id
    reqBridge.feedC2SPacket(1, makeC2sEquipFromCursor(rngId, 3))
    reqBridge.stepFrame()
    expect(reqBridge.getPlayerOwnedItems(1).find((i) => i.id === rngId)?.location).toBe(4) // rejected!

    reqBridge.feedC2SPacket(1, new Uint8Array([0x3a, 0x00, 0x00])) // +1 STR -> base=21, eff=36
    reqBridge.stepFrame()
    reqBridge.feedC2SPacket(1, makeC2sEquipFromCursor(rngId, 3))
    reqBridge.stepFrame()
    expect(reqBridge.getPlayerOwnedItems(1).find((i) => i.id === rngId)?.location).toBe(1) // equipped!

    // 4. Compact socketed runes via live C2S `0x28`: El (`r01`, +50 AR in weapon) & Fal (`r19`, +10 STR in armor)
    // MUST project into `STATLIST_GetUnitStat113c` immediately while leaving `STATLIST_GetUnitBaseStat113c` unpolluted.
    const sockBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 0: 25, 12: 45 },
      initialItems: [
        makeTestItem(8201, 'ssd', { location: 1, bodyLoc: 4, sockets: 2 }),
        makeTestItem(8202, 'qui', { location: 1, bodyLoc: 3, sockets: 2 }),
        makeTestItem(8203, 'r01', { location: 4, compact: true }), // El on cursor
        makeTestItem(8204, 'r19', { location: 0, x: 0, y: 0, compact: true }), // Fal in inv
      ],
    })
    const pSock = bootFreshClient(sockBridge, 1, 1, 'RuneSockSorc').getPlayerPtr()
    const sockOwned = sockBridge.getPlayerOwnedItems(1)
    const ssdId = sockOwned.find((i) => i.code.trim() === 'ssd')!.id
    const quiId = sockOwned.find((i) => i.code.trim() === 'qui')!.id
    const r01Id = sockOwned.find((i) => i.code.trim() === 'r01')!.id
    const r19Id = sockOwned.find((i) => i.code.trim() === 'r19')!.id
    const arBefore = STATLIST_GetUnitStat113c(sockBridge.m, pSock, 19, 0) | 0

    const sockElPkt = new Uint8Array(9)
    sockElPkt[0] = 0x28
    new DataView(sockElPkt.buffer).setUint32(1, r01Id, true)
    new DataView(sockElPkt.buffer).setUint32(5, ssdId, true)
    sockBridge.feedC2SPacket(1, sockElPkt)
    sockBridge.stepFrame()
    expect(STATLIST_GetUnitStat113c(sockBridge.m, pSock, 19, 0) | 0).toBe(arBefore + 50)

    sockBridge.feedC2SPacket(1, makeC2sPickFromInv(r19Id))
    sockBridge.stepFrame()
    const sockFalPkt = new Uint8Array(9)
    sockFalPkt[0] = 0x28
    new DataView(sockFalPkt.buffer).setUint32(1, r19Id, true)
    new DataView(sockFalPkt.buffer).setUint32(5, quiId, true)
    sockBridge.feedC2SPacket(1, sockFalPkt)
    sockBridge.stepFrame()
    expect(STATLIST_GetUnitStat113c(sockBridge.m, pSock, STAT_STRENGTH, 0) | 0).toBe(35)
    expect(STATLIST_GetUnitBaseStat113c(sockBridge.m, pSock, STAT_STRENGTH, 0) | 0).toBe(25)

    // 5. Authentic 1.13c item-local exclusion (beyond old 26-stat allowlist): live C2S `0x28` socketing
    // `gpw` Perfect Diamond in shield (`39/41/43/45 === 19`), `gcy` Chipped Topaz in helm (`80 === 9`),
    // `r04` Nef in weapon (`81 === 1`), `.d2s` export/reload roundtrip preserving projected stats with
    // unpolluted base stats, AND live kernel `SUNITDMG_ApplyResistancesAndAbsorb113c` fire mitigation!
    const resD2sItems: D2sItemInput[] = [
      {
        id: 101,
        code: 'buc',
        location: 1,
        bodyLoc: 5,
        gridX: 0,
        gridY: 0,
        storePage: 0,
        quality: 2,
        ilvl: 20,
        identified: true,
        compact: false,
        socketed: true,
        totalSockets: 1,
        durability: 12,
        maxDurability: 12,
        stats: [],
      },
      {
        id: 102,
        code: 'cap',
        location: 1,
        bodyLoc: 1,
        gridX: 0,
        gridY: 0,
        storePage: 0,
        quality: 2,
        ilvl: 20,
        identified: true,
        compact: false,
        socketed: true,
        totalSockets: 1,
        durability: 12,
        maxDurability: 12,
        stats: [],
      },
      {
        id: 103,
        code: 'ssd',
        location: 1,
        bodyLoc: 4,
        gridX: 0,
        gridY: 0,
        storePage: 0,
        quality: 2,
        ilvl: 20,
        identified: true,
        compact: false,
        socketed: true,
        totalSockets: 1,
        durability: 24,
        maxDurability: 24,
        stats: [],
      },
      {
        id: 104,
        code: 'gpw',
        location: 0,
        gridX: 0,
        gridY: 0,
        storePage: 1,
        quality: 2,
        ilvl: 20,
        identified: true,
        compact: true,
        stats: [],
      },
      {
        id: 105,
        code: 'gcy',
        location: 0,
        gridX: 1,
        gridY: 0,
        storePage: 1,
        quality: 2,
        ilvl: 20,
        identified: true,
        compact: true,
        stats: [],
      },
      {
        id: 106,
        code: 'r04',
        location: 0,
        gridX: 2,
        gridY: 0,
        storePage: 1,
        quality: 2,
        ilvl: 20,
        identified: true,
        compact: true,
        stats: [],
      },
    ]
    const resInitD2s = writeD2sSave113c(
      {
        name: 'ResProjSorc',
        classId: 1,
        level: 30,
        statusFlags: 0x20,
        progression: 0,
        activeDifficulty: 0,
        activeAct: 0,
        mapSeed: 0x20312b2b,
        hotkeys: new Array<number>(16).fill(0xffff),
        leftSkill: 0,
        rightSkill: 36,
        attributes: {
          strength: 40,
          energy: 35,
          dexterity: 25,
          vitality: 20,
          statPts: 0,
          newSkills: 0,
          hitpointsFixed: 100 * 256,
          maxHpFixed: 100 * 256,
          manaFixed: 100 * 256,
          maxManaFixed: 100 * 256,
          staminaFixed: 80 * 256,
          maxStaminaFixed: 80 * 256,
          level: 30,
          experience: 0,
          gold: 0,
          goldBank: 0,
        },
        skills: new Uint8Array(30),
        items: resD2sItems,
      },
      getServerItemDataTables(),
    )
    const resAdapter = new LocalKernelD2gsAdapter113c({
      d2s: resInitD2s,
      areaId: 2,
      x: 5560,
      y: 5920,
    })
    const resSession = new OnlineSession()
    resSession.attachGameServer(resAdapter)
    resSession.tick(40, 1000)
    expect(resSession.phase).toBe('ingame')

    const rCid = resAdapter.handle.clientId
    const rOwned = resAdapter.bridge.getPlayerOwnedItems(rCid)
    const idOf = (c: string): number => rOwned.find((it) => it.code.trim() === c)!.id
    const makeSockPkt = (gemId: number, hostId: number): Uint8Array => {
      const p = new Uint8Array(9)
      p[0] = 0x28
      const dv = new DataView(p.buffer)
      dv.setUint32(1, gemId >>> 0, true)
      dv.setUint32(5, hostId >>> 0, true)
      return p
    }
    for (const [gemCode, hostCode] of [
      ['gpw', 'buc'],
      ['gcy', 'cap'],
      ['r04', 'ssd'],
    ] as const) {
      resAdapter.bridge.feedC2SPacket(rCid, makeC2sPickFromInv(idOf(gemCode)))
      resAdapter.bridge.stepFrame()
      resAdapter.bridge.feedC2SPacket(rCid, makeSockPkt(idOf(gemCode), idOf(hostCode)))
      resAdapter.bridge.stepFrame()
    }
    const pRes1 = resAdapter.handle.getPlayerPtr()
    for (const resStat of [39, 41, 43, 45]) {
      expect(STATLIST_GetUnitStat113c(resAdapter.bridge.m, pRes1, resStat, 0) | 0).toBe(19)
      expect(STATLIST_GetUnitBaseStat113c(resAdapter.bridge.m, pRes1, resStat, 0) | 0).toBe(0)
    }
    expect(STATLIST_GetUnitStat113c(resAdapter.bridge.m, pRes1, 80, 0) | 0).toBe(9) // MF from gcy
    expect(STATLIST_GetUnitBaseStat113c(resAdapter.bridge.m, pRes1, 80, 0) | 0).toBe(0)
    expect(STATLIST_GetUnitStat113c(resAdapter.bridge.m, pRes1, 81, 0) | 0).toBe(1) // Knockback from r04
    expect(STATLIST_GetUnitBaseStat113c(resAdapter.bridge.m, pRes1, 81, 0) | 0).toBe(0)

    const exportedResD2s = resAdapter.exportD2s()
    expect(readD2sSave113c(exportedResD2s).attributes.strength).toBe(40)
    resSession.leaveGame()

    // Reload exported `.d2s` into a fresh adapter and verify projected stats survive roundtrip cleanly!
    const reloadAdapter = new LocalKernelD2gsAdapter113c({
      d2s: exportedResD2s,
      areaId: 2,
      x: 5560,
      y: 5920,
    })
    const reloadSession = new OnlineSession()
    reloadSession.attachGameServer(reloadAdapter)
    reloadSession.tick(40, 1000)
    expect(reloadSession.phase).toBe('ingame')
    const pResReload = reloadAdapter.handle.getPlayerPtr()
    for (const resStat of [39, 41, 43, 45]) {
      expect(STATLIST_GetUnitStat113c(reloadAdapter.bridge.m, pResReload, resStat, 0) | 0).toBe(19)
      expect(STATLIST_GetUnitBaseStat113c(reloadAdapter.bridge.m, pResReload, resStat, 0) | 0).toBe(0)
    }
    expect(STATLIST_GetUnitStat113c(reloadAdapter.bridge.m, pResReload, 80, 0) | 0).toBe(9)
    expect(STATLIST_GetUnitStat113c(reloadAdapter.bridge.m, pResReload, 81, 0) | 0).toBe(1)
    expect(STATLIST_GetUnitBaseStat113c(reloadAdapter.bridge.m, pResReload, STAT_STRENGTH, 0) | 0).toBe(40)
    reloadSession.leaveGame()

    // Live kernel `SUNITDMG_ApplyResistancesAndAbsorb113c` mitigation check (`100 << 8` fire dmg):
    // Naked = 100 HP, `gpw` (+19% AllRes) shield = 81 HP, `+75% FireRes` armor = 25 HP.
    const evalKernelFireDmg = (items: readonly ItemData[]): number => {
      const fb = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        // Authentic 1.13c `Armor.txt`: Buckler (`buc`) requires `reqstr = 12` (Sorceress base STR = 10)
        initialPlayerStats: { 0: 20, 6: 500 << 8, 7: 500 << 8, 12: 30 },
        initialItems: items,
      })
      const pDef = bootFreshClient(fb, 1, 1, 'FireDefSorc').getPlayerPtr()
      const attacker = fb.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 100, maxHp: 100 })
      const pDmg = fb.m.alloc(D2DamageStrc_SIZE)
      fb.m.set(pDmg, D2DamageStrc.dwFireDamage, 100 << 8)
      SUNITDMG_ApplyResistancesAndAbsorb113c(fb.m, fb.pGame, attacker.pMonster, pDef, pDmg, true)
      return (fb.m.get(pDmg, D2DamageStrc.dwDmgTotal) | 0) >> 8
    }
    expect(evalKernelFireDmg([])).toBe(100)
    expect(
      evalKernelFireDmg([
        makeTestItem(8301, 'buc', { location: 1, bodyLoc: 5, sockets: 1 }),
        makeTestItem(8302, 'gpw', { location: 6, inSocket: true, compact: true }),
      ]),
    ).toBe(81)
    expect(
      evalKernelFireDmg([
        makeTestItem(8303, 'qui', {
          location: 1,
          bodyLoc: 3,
          quality: 4,
          stats: [{ statId: 39, value: 75 }],
        }),
      ]),
    ).toBe(25)
  })

  it('delivers all 4 distinct 0x65 kill-count packets in hydrated multi-client worlds and kills surviving mutants M3, M4, M5, and M7', () => {
    // 1. Hydrated 4-client `dirtyKillPlayerIds` (both `zeroArena=true` and `zeroArena=false`):
    // All 4 clients receive their own distinct `0x65` packet and `dirtyKillPlayerIds` drains to 0.
    for (const zeroArena of [true, false]) {
      const b = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
      const handles = [1, 2, 3, 4].map((cid) => bootFreshClient(b, 1, cid, `HydHero${cid}`))
      const m = b.m
      const fakeItemsTxt = m.alloc(0x1b0)
      m.setU32(0x6fdefb94, fakeItemsTxt)
      m.setU32(0x6fdd908c, 1)
      const pArenaCtrl = m.u32((b.pGame + 0x1d28) >>> 0) >>> 0
      if (pArenaCtrl !== 0) {
        m.setU32((pArenaCtrl + 8) >>> 0, (m.u32((pArenaCtrl + 8) >>> 0) | 4) >>> 0)
      }
      const dirtyKillPlayerIds = new Set<number>()
      const playerKillsById = new Map<number, number>()
      const playerById = new Map<number, number>()
      const world: FallenSliceWorld113c = {
        m,
        pGame: b.pGame,
        pTimer: m.get(b.pGame, D2GameStrc.pTimer) >>> 0,
        hasFullDrlg: false,
        dirtyKillPlayerIds,
        playerKillsById,
        unitsByKey: new Map<string, number>(),
        monsterById: new Map<number, number>(),
        playerById,
        pathUnitByPtr: new Map(),
        roomByPtr: new Map(),
        minionIdsByLeaderId: new Map(),
        lastFrameOrd: [],
        lastFrameDmg: [],
      }
      const expectedByCid = new Map<number, { uid: number; kills: number }>()
      for (let i = 0; i < 4; i++) {
        const cid = i + 1
        const pPlr = handles[i]!.getPlayerPtr()
        const uid = m.get(pPlr, D2UnitStrc.dwUnitId) >>> 0
        const kills = cid * 11
        playerById.set(uid, pPlr)
        dirtyKillPlayerIds.add(uid)
        playerKillsById.set(uid, kills)
        expectedByCid.set(cid, { uid, kills })
        if (zeroArena) {
          const pPlrData = m.get(pPlr, D2UnitStrc.pUnitData) >>> 0
          m.setU32((pPlrData + 0x34) >>> 0, 0)
        }
      }
      stepFallenSliceFrame113c(world, [])
      expect(dirtyKillPlayerIds.size).toBe(0)
      b.stepFrame() // Flush kernel `pClient+0x1b8` packet queues to `b.uncompressedOutbox`.
      for (const cid of [1, 2, 3, 4]) {
        const pkts65 = b.drainUncompressedS2CPackets(cid).filter((p) => p.bytes[0] === 0x65)
        expect(pkts65.length).toBe(1)
        const dv = new DataView(
          pkts65[0]!.bytes.buffer,
          pkts65[0]!.bytes.byteOffset,
          pkts65[0]!.bytes.byteLength,
        )
        const exp = expectedByCid.get(cid)!
        expect(dv.getUint32(1, true)).toBe(exp.uid)
        expect(dv.getUint16(5, true)).toBe(exp.kills)
      }
    }

    // 1b. Unspawned connecting client (`pClient+0x174 === 0`, `pClient+0x1a8 === pGame` with `pGame+0x0c === uid1`)
    // MUST NOT steal `client1`'s `0x65`, and cyclic hydrated `pClient+0x4a8` chains MUST terminate cleanly.
    {
      const b = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
      const h1 = bootFreshClient(b, 1, 1, 'RealClient1')
      const h5 = b.registerHeadlessClient(5, { defaultCharClass: 1 }) // unspawned (`+0x174 === 0`)
      const m = b.m
      const pPlr1 = h1.getPlayerPtr()
      const uid1 = m.get(pPlr1, D2UnitStrc.dwUnitId) >>> 0
      const pC1 = h1.pClient >>> 0
      const pC5 = h5.pClient >>> 0
      m.setU32((pC5 + 0x174) >>> 0, 0)
      m.setU32((pC5 + 0x1a8) >>> 0, b.pGame >>> 0)
      m.setU32((b.pGame + 0x0c) >>> 0, uid1 >>> 0)
      // Zero `pArenaUnit` (`pPlrData + 0x34`) on `pPlr1` so `stepFallenSliceFrame113c` exercises the
      // `pGame+0x88` client-chain fallback (`replay-kernel-113c.ts:4833-4858`), killing `M26`.
      const pPlrData1 = m.get(pPlr1, D2UnitStrc.pUnitData) >>> 0
      m.setU32((pPlrData1 + 0x34) >>> 0, 0)
      // Link unspawned `pC5` ahead of `pC1` on `pGame+0x88` so an erroneous `+0x1a8` fallback would steal `0x65`.
      m.setU32((b.pGame + 0x88) >>> 0, pC5)
      m.setU32((pC5 + 0x4a8) >>> 0, pC1)
      m.setU32((pC1 + 0x4a8) >>> 0, 0)

      const fakeItemsTxt = m.alloc(0x1b0)
      m.setU32(0x6fdefb94, fakeItemsTxt)
      m.setU32(0x6fdd908c, 1)
      const pArenaCtrl = m.u32((b.pGame + 0x1d28) >>> 0) >>> 0
      if (pArenaCtrl !== 0) {
        m.setU32((pArenaCtrl + 8) >>> 0, (m.u32((pArenaCtrl + 8) >>> 0) | 4) >>> 0)
      }
      const dirtyKillPlayerIds = new Set<number>([uid1])
      const world: FallenSliceWorld113c = {
        m,
        pGame: b.pGame,
        pTimer: m.get(b.pGame, D2GameStrc.pTimer) >>> 0,
        hasFullDrlg: false,
        dirtyKillPlayerIds,
        playerKillsById: new Map<number, number>([[uid1, 77]]),
        unitsByKey: new Map<string, number>(),
        monsterById: new Map<number, number>(),
        playerById: new Map<number, number>([[uid1, pPlr1]]),
        pathUnitByPtr: new Map(),
        roomByPtr: new Map(),
        minionIdsByLeaderId: new Map(),
        lastFrameOrd: [],
        lastFrameDmg: [],
      }
      stepFallenSliceFrame113c(world, [])
      expect(dirtyKillPlayerIds.size).toBe(0)
      b.stepFrame()
      const c5Pkts = b.drainUncompressedS2CPackets(5).filter((p) => p.bytes[0] === 0x65)
      const c1Pkts = b.drainUncompressedS2CPackets(1).filter((p) => p.bytes[0] === 0x65)
      expect(c5Pkts.length).toBe(0)
      expect(c1Pkts.length).toBe(1)
      const dv1 = new DataView(
        c1Pkts[0]!.bytes.buffer,
        c1Pkts[0]!.bytes.byteOffset,
        c1Pkts[0]!.bytes.byteLength,
      )
      expect(dv1.getUint32(1, true)).toBe(uid1)
      expect(dv1.getUint16(5, true)).toBe(77)

      // Cyclic hydrated `pClient+0x4a8` chain (`pC5 -> pC1 -> pC5`) MUST terminate cleanly AND visit
      // each cyclic node exactly once (`visitedClients` guard, killing `M27` & `M27b`).
      m.setU32((pC1 + 0x4a8) >>> 0, pC5)
      dirtyKillPlayerIds.add(uid1)
      expect(() => stepFallenSliceFrame113c(world, [])).not.toThrow()
      const cycleVisits = new Map<number, number>()
      expect(() =>
        GAME_StepClientJoinStatesAndTimeouts113c(m, b.pGame, 0, {
          getClientRoomOpts: (_mem, pc) => {
            const addr = pc >>> 0
            cycleVisits.set(addr, (cycleVisits.get(addr) ?? 0) + 1)
            return undefined
          },
        }),
      ).not.toThrow()
      expect(cycleVisits.size).toBe(2)
      expect(cycleVisits.get(pC5)).toBe(1)
      expect(cycleVisits.get(pC1)).toBe(1)
    }

    // 2. Kill M3 (`regpop-spawn-113c.ts:3397`): `[0x6fdf0b58] = 0xFFFFFFFF` (-1) MUST skip
    // `DATATBLS_GetMonLvlTxtRecord113c` (`D2Common:0x6FDB03C0`) and return fallback skillBonus.
    const m3Bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    bootFreshClient(m3Bridge, 1, 1, 'M3Sorc')
    const m3Mem = m3Bridge.m
    const outSkill = m3Mem.alloc(4)
    m3Mem.setU32(0x6fdf0b54, m3Mem.alloc(64))
    m3Mem.setU32(0x6fdf0b58, 0xffffffff)
    m3Mem.setU8((m3Bridge.pGame + 0x6d) >>> 0, 2) // Hell -> fallback 7
    beginVaTrace113c()
    MONSTER_GetDifficultyAndPlayerBonus113c(m3Mem, m3Bridge.pGame, 0, 0, 0, 0, 0, outSkill)
    const m3Trace = endVaTrace113c()
    expect(m3Trace.has('D2Common:0x6FDB03C0')).toBe(false)
    expect(m3Mem.u32(outSkill) | 0).toBe(7)

    // 3. Kill M4 (`STATE_FREEZE (1)` blocks right-skill `0x0C` Teleport & Fire Ball) + Kill M7 (`dwFlags & 0x0e === 0x0e`)
    const m4Bridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialRightSkill: 54,
      initialSkillLevels: { 54: 1, 47: 5 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 20 },
    })
    const pM4 = bootFreshClient(m4Bridge, 1, 1, 'M4Sorc').getPlayerPtr()
    // Kill M7: fresh-world `pPlayer` MUST have `UNITFLAG_TARGETABLE | CANBEATTACKED | ISALIVE` (`0x0e`).
    expect((m4Bridge.m.get(pM4, D2UnitStrc.dwFlags) >>> 0) & 0x0e).toBe(0x0e)

    STATES_ToggleState113c(m4Bridge.m, pM4, 1, 1) // STATE_FREEZE = 1
    const m4Mana0 = STATLIST_GetUnitStat113c(m4Bridge.m, pM4, STAT_MANA, 0)
    m4Bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5568, 5920))
    stepFrames(m4Bridge, 16)
    expect(STATLIST_GetUnitStat113c(m4Bridge.m, pM4, STAT_MANA, 0)).toBe(m4Mana0)
    expect(UNITS_GetX113c(m4Bridge.m, pM4)).toBe(5560)
    expect(UNITS_GetY113c(m4Bridge.m, pM4)).toBe(5920)
    // Also verify Fire Ball (`#47`) is blocked while frozen.
    m4Bridge.feedC2SPacket(1, makeC2sSelectSkill(47, false))
    m4Bridge.stepFrame()
    m4Bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5568, 5920))
    stepFrames(m4Bridge, 16)
    expect(STATLIST_GetUnitStat113c(m4Bridge.m, pM4, STAT_MANA, 0)).toBe(m4Mana0)
    // Unfreeze: Teleport succeeds!
    STATES_ToggleState113c(m4Bridge.m, pM4, 1, 0)
    m4Bridge.feedC2SPacket(1, makeC2sSelectSkill(54, false))
    m4Bridge.stepFrame()
    m4Bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 5568, 5920))
    stepFrames(m4Bridge, 16)
    expect(STATLIST_GetUnitStat113c(m4Bridge.m, pM4, STAT_MANA, 0)).toBe(
      m4Mana0 - (24 << 8) + 10 * 17,
    )
    expect(UNITS_GetX113c(m4Bridge.m, pM4)).toBe(5568)

    // 4. Kill M5 (`x === 0 || y === 0` gate on `0x0C` within 50-subtile radius): player at `(10, 10)`
    // casting `#48 Nova` at `(0, 10)` and `(10, 0)` MUST burn 0 mana.
    const m5Bridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 10,
      spawnY: 10,
      initialRightSkill: 48,
      initialSkillLevels: { 48: 5 },
      initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 20 },
    })
    const pM5 = bootFreshClient(m5Bridge, 1, 1, 'M5Sorc').getPlayerPtr()
    const m5Mana0 = STATLIST_GetUnitStat113c(m5Bridge.m, pM5, STAT_MANA, 0)
    m5Bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 0, 10))
    stepFrames(m5Bridge, 16)
    expect(STATLIST_GetUnitStat113c(m5Bridge.m, pM5, STAT_MANA, 0)).toBe(m5Mana0)
    m5Bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 10, 0))
    stepFrames(m5Bridge, 16)
    expect(STATLIST_GetUnitStat113c(m5Bridge.m, pM5, STAT_MANA, 0)).toBe(m5Mana0)
    // Positive control: valid non-zero coords `(12, 12)` cast Nova and consume mana.
    m5Bridge.feedC2SPacket(1, makeC2sSkillAtLoc(0x0c, 12, 12))
    stepFrames(m5Bridge, 16)
    expect(STATLIST_GetUnitStat113c(m5Bridge.m, pM5, STAT_MANA, 0)).toBeLessThan(m5Mana0)
  })

  it('handles player death cleanly (gold=0, gold=1000, and 2-client distinct corpse GUIDs), BaalThrone AI, Find Potion #131, Act 1-4 boss kills, uMod=21 Event2, and kills M31 partial-hydration regression', () => {
    const readCorpseGuids = (m: D2gsKernelBridge113c['m'], pPlayer: number): number[] => {
      const pInv = m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
      if (pInv === 0) return []
      let pCorpse = m.get(pInv, D2InventoryStrc.pFirstCorpse) >>> 0
      const out: number[] = []
      let guard = 0
      while (pCorpse !== 0 && guard++ < 16) {
        out.push(m.get(pCorpse, D2CorpseStrc.dwUnitId) >>> 0)
        pCorpse = m.get(pCorpse, D2CorpseStrc.pNextCorpse) >>> 0
      }
      return out
    }

    // 1. Single-client Player Death with gold = 0 and gold = 1000
    for (const gold of [0, 1000]) {
      const deathBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayerStats: { 6: 1 << 8, 7: 100 << 8, 12: 10, 14: gold },
      })
      const h = bootFreshClient(deathBridge, 1, 1, `DeathG${gold}`)
      const pPlr = h.getPlayerPtr()
      const plrGuid = deathBridge.m.get(pPlr, D2UnitStrc.dwUnitId) >>> 0
      const ctrBefore = deathBridge.m.u32((deathBridge.pGame + 0x90) >>> 0) >>> 0
      expect(ctrBefore).toBeGreaterThanOrEqual(plrGuid)
      expect(deathBridge.m.u32(0x6fdf1424)).toBe(16)
      const pPortals = deathBridge.m.u32(0x6fdf1420) >>> 0
      expect(pPortals).toBeGreaterThan(0)
      expect(deathBridge.m.u32(pPortals)).toBe(1)
      expect(deathBridge.m.u32((pPortals + 15 * 4) >>> 0)).toBe(134)
      expect(deathBridge.m.u32(0x6fd2d8bc)).toBe(1)

      deathBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 500, maxHp: 500 })
      beginVaTrace113c()
      expect(() => stepFrames(deathBridge, 120)).not.toThrow()
      const deathTrace = endVaTrace113c()
      expect(deathTrace.has('D2Game:0x6FC99730')).toBe(true)
      expect(deathTrace.has('D2Game:0x6FC99210')).toBe(true)
      expect(deathBridge.m.get(pPlr, D2UnitStrc.dwAnimMode) >>> 0).toBe(17)
      expect(STATLIST_GetUnitStat113c(deathBridge.m, pPlr, STAT_HITPOINTS, 0)).toBe(0)
      const ctrAfter = deathBridge.m.u32((deathBridge.pGame + 0x90) >>> 0) >>> 0
      expect(ctrAfter).toBeGreaterThan(ctrBefore)
      const corpses = readCorpseGuids(deathBridge.m, pPlr)
      expect(corpses.length).toBe(1)
      expect(corpses[0]).not.toBe(plrGuid)
    }

    // 2. Two-client Co-op Player Death (both join-before-death and join-after-first-death orders)
    for (const joinAfterFirstDeath of [false, true]) {
      const coopBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayerStats: { 6: 1 << 8, 7: 100 << 8, 12: 10, 14: 500 },
      })
      const h1 = bootFreshClient(coopBridge, 1, 1, 'CoopDie1')
      const p1 = h1.getPlayerPtr()
      const id1 = coopBridge.m.get(p1, D2UnitStrc.dwUnitId) >>> 0
      let p2 = 0
      let id2 = 0
      if (!joinAfterFirstDeath) {
        const h2 = bootFreshClient(coopBridge, 4, 2, 'CoopDie2')
        p2 = h2.getPlayerPtr()
        id2 = coopBridge.m.get(p2, D2UnitStrc.dwUnitId) >>> 0
        expect(coopBridge.m.u32((coopBridge.pGame + 0x90) >>> 0) >>> 0).toBeGreaterThanOrEqual(id2)
        coopBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 500, maxHp: 500 })
        coopBridge.createKernelMonsterInRoom({ classId: 5, x: 5559, y: 5920, hp: 500, maxHp: 500 })
        expect(() => stepFrames(coopBridge, 250)).not.toThrow()
      } else {
        coopBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 500, maxHp: 500 })
        expect(() => stepFrames(coopBridge, 120)).not.toThrow()
        const h2 = bootFreshClient(coopBridge, 4, 2, 'CoopDie2')
        p2 = h2.getPlayerPtr()
        id2 = coopBridge.m.get(p2, D2UnitStrc.dwUnitId) >>> 0
        coopBridge.createKernelMonsterInRoom({ classId: 5, x: 5559, y: 5920, hp: 500, maxHp: 500 })
        expect(() => stepFrames(coopBridge, 250)).not.toThrow()
      }
      expect(coopBridge.m.get(p1, D2UnitStrc.dwAnimMode) >>> 0).toBe(17)
      expect(coopBridge.m.get(p2, D2UnitStrc.dwAnimMode) >>> 0).toBe(17)
      const c1 = readCorpseGuids(coopBridge.m, p1)
      const c2 = readCorpseGuids(coopBridge.m, p2)
      expect(c1.length).toBe(1)
      expect(c2.length).toBe(1)
      const distinctGuids = new Set([id1, id2, c1[0]!, c2[0]!])
      expect(distinctGuids.size).toBe(4)
      expect(coopBridge.m.u32((coopBridge.pGame + 0x90) >>> 0) >>> 0).toBeGreaterThanOrEqual(4)
    }

    // 3. BaalThrone (`cid = 543`) 35F AI/combat & D2Game IAT `0x6FD18D14` hydration
    const baalBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialPlayerStats: { 6: 5000 << 8, 7: 5000 << 8, 8: 2000 << 8, 9: 2000 << 8, 12: 50 },
    })
    bootFreshClient(baalBridge, 1, 1, 'BaalCheck')
    expect(hasLoadedU32_113c(baalBridge.m, 0x6fd18d14)).toBe(true)
    expect(baalBridge.m.u32(0x6fd18d14)).toBe(0)
    baalBridge.createKernelMonsterInRoom({ classId: 543, x: 5563, y: 5920, hp: 500, maxHp: 500 })
    expect(() => stepFrames(baalBridge, 35)).not.toThrow()

    // 4. Barbarian `#131 Find Potion` on corpse, Act 1-4 Boss Kills (`156`, `229`, `242`, `409`),
    //    `uMod = 21` `MONSTER_Event7_MonUModEvent2_113c`, and byte-exact `expfield.d2` / Andariel gem tables
    const barbBridge = new D2gsKernelBridge113c({
      areaId: 2,
      spawnX: 5560,
      spawnY: 5920,
      initialLeftSkill: 0,
      initialRightSkill: 131,
      initialPlayerStats: { 6: 2000 << 8, 7: 2000 << 8, 8: 1000 << 8, 9: 1000 << 8, 12: 50, 21: 500, 22: 600 },
      initialSkillLevels: { 131: 20 },
    })
    bootFreshClient(barbBridge, 4, 1, 'FindPotBarb')
    // Verify byte-exact `expfield.d2` (65,536B), centers (128, 128), `0x6FDE9BA0`/`0x6FDE9BC4`, and Andariel gem tables
    const pFieldData = barbBridge.m.u32(0x6fdf1404) >>> 0
    expect(pFieldData).toBeGreaterThan(0)
    const expFieldBytes = new Uint8Array(65536)
    for (let i = 0; i < 65536; i++) expFieldBytes[i] = barbBridge.m.u8((pFieldData + i) >>> 0)
    expect(createHash('sha256').update(expFieldBytes).digest('hex')).toBe(
      '427bead32901375f556cfeaeadb425996c1cfd761c34ef102156a72bbbf8ed79',
    )
    expect(barbBridge.m.u32(0x6fdf1414)).toBe(128)
    expect(barbBridge.m.u32(0x6fdf1418)).toBe(128)
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => barbBridge.m.u32((0x6fde9ba0 + i * 4) >>> 0) | 0)).toEqual([
      0, 1, 1, 1, 0, -1, -1, -1, 0,
    ])
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => barbBridge.m.u32((0x6fde9bc4 + i * 4) >>> 0) | 0)).toEqual([
      -1, -1, 0, 1, 1, 1, 0, -1, 0,
    ])
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => barbBridge.m.u32((0x6fd2a4d8 + i * 4) >>> 0) >>> 0)).toEqual([
      0x20766367, 0x20726367, 0x20626367, 0x20796367, 0x20676367, 0x20776367, 0x20636b73,
    ])
    expect([0, 1, 2, 3, 4, 5, 6].map((i) => barbBridge.m.u32((0x6fd2a4f4 + i * 4) >>> 0) >>> 0)).toEqual([
      0x20767367, 0x20727367, 0x20627367, 0x20797367, 0x20677367, 0x20777367, 0x20756b73,
    ])

    const corpseMon = barbBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 1, maxHp: 100 })
    barbBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, corpseMon.unitId))
    stepFrames(barbBridge, 35)
    expect(
      barbBridge.m.get(corpseMon.pMonster, D2UnitStrc.dwAnimMode) >>> 0,
      'Zombie must naturally transition to mode 12 (DEAD) without manual poke',
    ).toBe(12)
    beginVaTrace113c()
    let findPotVas: Set<string>
    try {
      expect(() => {
        barbBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, corpseMon.unitId))
        stepFrames(barbBridge, 30)
      }).not.toThrow()
    } finally {
      findPotVas = endVaTrace113c()
    }
    expect(
      STATES_CheckState113c(barbBridge.m, corpseMon.pMonster, 0x76),
      'Find Potion must set state 0x76 (CORPSE_NODRAW) on the naturally dead corpse',
    ).not.toBe(0)
    expect(findPotVas.has('D2Game:0x6FCC1350')).toBe(true)
    expect(findPotVas.has('D2Common:0x6FDCE290')).toBe(true)

    // Act 1-4 Boss Kills (`Andariel 156`, `Radament 229`, `Mephisto 242`, `Hephasto 409`)
    for (const bossCid of [156, 229, 242, 409]) {
      const bossBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialRightSkill: 47,
        initialPlayerStats: { 6: 5000 << 8, 7: 5000 << 8, 8: 2000 << 8, 9: 2000 << 8, 12: 50, 21: 500, 22: 600 },
        initialSkillLevels: { 47: 20 },
      })
      bootFreshClient(bossBridge, 1, 1, `KillBoss${bossCid}`)
      const boss = bossBridge.createKernelMonsterInRoom({ classId: bossCid, x: 5562, y: 5920, hp: 1, maxHp: 100 })
      expect(() => {
        bossBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x0d, 1, boss.unitId))
        stepFrames(bossBridge, 20)
        if (STATLIST_GetUnitStat113c(bossBridge.m, boss.pMonster, STAT_HITPOINTS, 0) > 0) {
          bossBridge.feedC2SPacket(1, makeC2sSkillOnUnit(0x06, 1, boss.unitId))
          stepFrames(bossBridge, 20)
        }
      }).not.toThrow()
      expect(STATLIST_GetUnitStat113c(bossBridge.m, boss.pMonster, STAT_HITPOINTS, 0)).toBe(0)
    }

    // `uMod = 21` `MONSTER_Event7_MonUModEvent2_113c`
    const um21Bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
    bootFreshClient(um21Bridge, 1, 1, 'UMod21Test')
    const um21Mon = um21Bridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 500, maxHp: 500 })
    const pUm21Data = um21Bridge.m.get(um21Mon.pMonster, D2UnitStrc.pUnitData) >>> 0
    um21Bridge.m.setU8((pUm21Data + 0x16) >>> 0, um21Bridge.m.u8((pUm21Data + 0x16) >>> 0) | 0x08)
    um21Bridge.m.setU8((pUm21Data + 0x1c) >>> 0, 21)
    expect(() => MONSTER_Event7_MonUModEvent2_113c(um21Bridge.m, um21Bridge.pGame, um21Mon.pMonster)).not.toThrow()

    // 5. Kill C2 M31: direct `hydrateD2GameMonsterTablesIntoMemory113c` heals both old 1,024B-truncated
    //    `0x6FDDC5F8..0x6FDDC9F7` (leaving `0x6FDDC9F8..0x6FDDCA07` unloaded) AND zero-corrupted `0x6FDDC9F8 = 0`.
    const truncMem = new SparseMemory113c()
    truncMem.fill(0x6fddc5f8, 1024, 1)
    hydrateD2GameMonsterTablesIntoMemory113c(truncMem)
    expect(hasLoadedU32_113c(truncMem, 0x6fddc9f8)).toBe(true)
    expect(truncMem.u32(0x6fddc9f8)).toBe(1)
    expect(hasLoadedU32_113c(truncMem, 0x6fddca04)).toBe(true)
    expect(truncMem.u32(0x6fddca04)).toBe(0)

    const zeroCorruptMem = new SparseMemory113c()
    zeroCorruptMem.fill(0x6fddc5f8, 1040, 0)
    hydrateD2GameMonsterTablesIntoMemory113c(zeroCorruptMem)
    expect(zeroCorruptMem.u32(0x6fddc9f8)).toBe(1)
    expect(zeroCorruptMem.u32(0x6fddca04)).toBe(0)
  }, 120_000)
})
