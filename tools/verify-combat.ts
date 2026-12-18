/**
 * Headless 1.13c combat verification against `src/server` and `src/server-host`.
 *
 * Verifies:
 * - Tab-delimited table parsing (`parseTable`, `numberCell`, `findRow`)
 * - Kernel `SUNITDMG_ApplyResistancesAndAbsorb113c` (`D2Game:0x6FCFC0B0`) settlement invariants
 * - Kernel `SUNITDMG_ComputeHitChance113c` (`D2Game:0x6FCFDF20`) clamping and monotonicity
 * - Kernel `SUNITDMG_ConsumeManaCost113c` (`D2Game:0x6FCFA970`) deduction and zero clamping
 * - Kernel `SUNITDMG_ComputeExperienceGain113c` (`D2Game:0x6FCFE8F0`) level-gap and bonus scaling
 * - Live `LocalKernelD2gsAdapter113c` headless combat: InTown rejection, Blood Moor Teleport,
 *   Fire Bolt damage/mana cost, monster kill + XP + level-up, and deterministic replay.
 *
 * Usage: npx tsx tools/verify-combat.ts
 */
import { parseTable, numberCell, findRow } from '../src/common/items/tables.ts'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../src/server/common/inline-helpers.ts'
import { UNITS_GetX113c, UNITS_GetY113c } from '../src/server/common/unit.ts'
import {
  SUNITDMG_ApplyResistancesAndAbsorb113c,
  SUNITDMG_ComputeExperienceGain113c,
  SUNITDMG_ComputeHitChance113c,
  SUNITDMG_ConsumeManaCost113c,
} from '../src/server/game/k2-real-s2c-combat-113c.ts'
import {
  D2DamageStrc_SIZE,
  D2GameStrc,
  D2GameStrc_SIZE,
  D2StatListExStrc_SIZE,
  D2UnitStrc,
  D2UnitStrc_SIZE,
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
  SparseMemory113c,
  UNIT_MONSTER,
  UNIT_PLAYER,
} from '../src/server/index.ts'
import {
  asUnitId,
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  writeD2sSave113c,
  type LocalAreaBootstrapResolver,
  type ServerEvent,
} from '../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../src/server-host/local-kernel-d2gs-adapter-113c.ts'

const FIXED_ONE = 256
const problems: string[] = []
let checks = 0

function expect(condition: boolean, description: string): void {
  checks += 1
  if (!condition) problems.push(description)
}

function allocCombatPair(difficulty: 0 | 1 | 2 = 0): {
  readonly m: SparseMemory113c
  readonly pGame: number
  readonly pPlayer: number
  readonly pMonster: number
} {
  const m = new SparseMemory113c()
  const pTables = m.alloc(0x1000)
  m.setU32(D2COMMON_SGPT_DATATABLES_VA_113C, pTables)
  const pGame = m.alloc(D2GameStrc_SIZE)
  m.set(pGame, D2GameStrc.bExpansion, 1)
  m.set(pGame, D2GameStrc.nDifficulty, difficulty)

  const allocUnit = (unitType: number, unitId: number, classId: number): number => {
    const pUnit = m.alloc(D2UnitStrc_SIZE)
    const pStatList = m.alloc(D2StatListExStrc_SIZE)
    m.set(pUnit, D2UnitStrc.dwUnitType, unitType)
    m.set(pUnit, D2UnitStrc.dwClassId, classId)
    m.set(pUnit, D2UnitStrc.dwUnitId, unitId)
    m.set(pUnit, D2UnitStrc.dwAnimMode, 1)
    m.set(pUnit, D2UnitStrc.pStatListEx, pStatList)
    m.set(pUnit, D2UnitStrc.pGame, pGame)
    m.setU32((pStatList + 0x10) >>> 0, 0x80000000)
    return pUnit
  }

  return {
    m,
    pGame,
    pPlayer: allocUnit(UNIT_PLAYER, 1, 4), // Barbarian
    pMonster: allocUnit(UNIT_MONSTER, 2, 19), // Fallen
  }
}

// --- 1. table parsing -------------------------------------------------------

const MONSTATS_TEXT = [
  'Id\tName\tHP\tDamage\tCooldownTicks\tReach\tAggroRadius\tSpeed\tXP',
  'fallen\tFallen\t12\t3\t24\t36\t200\t80\t8',
  'zombie\tZombie\t30\t6\t32\t40\t160\t50\t15\t\t',
  'skeleton\tSkeleton\t18\t4\t28\t38\t240\t70\t12',
  'empty\tSmall Rat\t\t2\t\t\t\t\t4',
  'nulled\tNull Beast\t(null)\t5\t30\t40\t180\t60\t9',
].join('\r\n')

const monstats = parseTable(MONSTATS_TEXT)
expect(monstats.columns[0] === 'Id', 'header columns are read in order')
expect(monstats.rows.length === 5, 'every non-empty line becomes a record')
expect(monstats.rows[2]?.Id === 'skeleton', 'records are keyed by column name')
expect(monstats.rows[3]?.HP === undefined, 'an empty cell is absent, not empty-string')
expect(monstats.rows[4]?.HP === undefined, 'the (null) marker means absent')
expect(numberCell(monstats.rows[3] ?? {}, 'HP', 20) === 20, 'a missing numeric cell falls back to the default')
expect(findRow(monstats, 'Id', 'ZOMBIE')?.Name === 'Zombie', 'row lookup is case-insensitive')

// --- 2. SUNITDMG_ApplyResistancesAndAbsorb113c (0x6FCFC0B0) -----------------

{
  // Zero incoming damage settles to zero.
  const { m, pPlayer, pMonster } = allocCombatPair(0)
  const pDmg = m.alloc(D2DamageStrc_SIZE)
  SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg)
  const phys = m.u32((pDmg + 0x08) >>> 0) | 0
  const fire = m.u32((pDmg + 0x10) >>> 0) | 0
  const absorb = m.u32((pDmg + 0x48) >>> 0) | 0
  const total = m.u32((pDmg + 0x4c) >>> 0) | 0
  expect(phys === 0 && fire === 0 && absorb === 0 && total === 0, 'zero incoming damage settles to zero across all channels')
}

{
  // Physical flat DR (stat 34) applies before physical resistance (stat 36): (100 - 20) * 50% = 40.
  const { m, pPlayer, pMonster } = allocCombatPair(0)
  STATLIST_SetUnitStat113c(m, pMonster, 34, 20, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 36, 50, 0)
  const pDmg = m.alloc(D2DamageStrc_SIZE)
  m.setU32((pDmg + 0x08) >>> 0, (100 * FIXED_ONE) >>> 0)
  SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg)
  const phys = m.u32((pDmg + 0x08) >>> 0) | 0
  const total = m.u32((pDmg + 0x4c) >>> 0) | 0
  expect(phys === 40 * FIXED_ONE && total === 40 * FIXED_ONE, `physical DR + 50% physRes settles 100 -> 40 (got ${String(phys / FIXED_ONE)})`)
}

{
  // Fire resist (39) reduced by attacker fire pierce (333), then pct absorb (142) + flat absorb (143).
  // 100 fire vs 75 res - 25 pierce = 50% res -> 50 fire; 20% absorb -> -10 dmg / +10 absorb (40 fire);
  // +5 flat absorb -> -5 dmg / +5 absorb (35 fire, 15 absorb).
  const { m, pPlayer, pMonster } = allocCombatPair(0)
  STATLIST_SetUnitStat113c(m, pMonster, 39, 75, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 333, 25, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 142, 20, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 143, 5, 0)
  const pDmg = m.alloc(D2DamageStrc_SIZE)
  m.setU32((pDmg + 0x10) >>> 0, (100 * FIXED_ONE) >>> 0)
  SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg)
  const fire = m.u32((pDmg + 0x10) >>> 0) | 0
  const absorb = m.u32((pDmg + 0x48) >>> 0) | 0
  expect(fire === 35 * FIXED_ONE && absorb === 15 * FIXED_ONE, `fire res+pierce+absorb settles 100 -> 35 dmg / 15 absorb (got ${String(fire / FIXED_ONE)} / ${String(absorb / FIXED_ONE)})`)
}

{
  // Monster fire immunity (res >= 100) is not broken by ordinary item pierce.
  const { m, pPlayer, pMonster } = allocCombatPair(2)
  STATLIST_SetUnitStat113c(m, pMonster, 39, 100, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 333, 50, 0)
  const pDmg = m.alloc(D2DamageStrc_SIZE)
  m.setU32((pDmg + 0x10) >>> 0, (100 * FIXED_ONE) >>> 0)
  SUNITDMG_ApplyResistancesAndAbsorb113c(m, pPlayer, pMonster, pDmg)
  const fire = m.u32((pDmg + 0x10) >>> 0) | 0
  expect(fire === 0, `immune monster (100 fire res) takes 0 fire damage despite item pierce (got ${String(fire)})`)
}

{
  // Player in Hell (difficulty=2) with 0 fire res receives -100% penalty -> 2x fire damage (capped at -100).
  const { m, pPlayer, pMonster } = allocCombatPair(2)
  STATLIST_SetUnitStat113c(m, pPlayer, 39, 0, 0)
  const pDmg = m.alloc(D2DamageStrc_SIZE)
  m.setU32((pDmg + 0x10) >>> 0, (50 * FIXED_ONE) >>> 0)
  SUNITDMG_ApplyResistancesAndAbsorb113c(m, pMonster, pPlayer, pDmg)
  const fire = m.u32((pDmg + 0x10) >>> 0) | 0
  expect(fire === 100 * FIXED_ONE, `Hell difficulty -100 resist penalty doubles 50 fire -> 100 (got ${String(fire / FIXED_ONE)})`)
}

// --- 3. SUNITDMG_ComputeHitChance113c (0x6FCFDF20) --------------------------

{
  const { m, pGame, pPlayer, pMonster } = allocCombatPair(0)
  STATLIST_SetUnitStat113c(m, pPlayer, 12, 10, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 2, 20, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 19, 100, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 12, 10, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 31, 200, 0)
  const baseHit = SUNITDMG_ComputeHitChance113c(m, pGame, pPlayer, pMonster, 0, 0)

  STATLIST_SetUnitStat113c(m, pPlayer, 19, 800, 0)
  const highArHit = SUNITDMG_ComputeHitChance113c(m, pGame, pPlayer, pMonster, 0, 0)
  expect(highArHit > baseHit, `higher AR raises hit chance (${String(baseHit)}% -> ${String(highArHit)}%)`)

  STATLIST_SetUnitStat113c(m, pPlayer, 19, 100000, 0)
  const maxClamped = SUNITDMG_ComputeHitChance113c(m, pGame, pPlayer, pMonster, 0, 0)
  expect(maxClamped === 95, `hit chance clamps upward at 95% (got ${String(maxClamped)}%)`)

  STATLIST_SetUnitStat113c(m, pPlayer, 19, 0, 0)
  STATLIST_SetUnitStat113c(m, pPlayer, 12, 1, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 12, 99, 0)
  STATLIST_SetUnitStat113c(m, pMonster, 31, 50000, 0)
  const minClamped = SUNITDMG_ComputeHitChance113c(m, pGame, pPlayer, pMonster, 0, 0)
  expect(minClamped === 5, `hit chance clamps downward at 5% (got ${String(minClamped)}%)`)
}

// --- 4. SUNITDMG_ConsumeManaCost113c & SUNITDMG_ComputeExperienceGain113c ---

{
  const { m, pGame, pPlayer } = allocCombatPair(0)
  STATLIST_SetUnitStat113c(m, pPlayer, 8, 25 * FIXED_ONE, 0)
  SUNITDMG_ConsumeManaCost113c(m, pPlayer, 10 * FIXED_ONE)
  expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) === 15 * FIXED_ONE, 'mana consumption subtracts exact fixed-point cost')
  SUNITDMG_ConsumeManaCost113c(m, pPlayer, 50 * FIXED_ONE)
  expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) === 0, 'mana consumption clamps at 0')

  STATLIST_SetUnitStat113c(m, pPlayer, 12, 10, 0)
  const equalXp = SUNITDMG_ComputeExperienceGain113c(m, pGame, pPlayer, 10, 1000)
  const farXp = SUNITDMG_ComputeExperienceGain113c(m, pGame, pPlayer, 1, 1000)
  expect(equalXp === 1000, `equal-level kill awards full XP (got ${String(equalXp)})`)
  expect(farXp > 0 && farXp < equalXp, `large level gap reduces XP gain (${String(farXp)} < ${String(equalXp)})`)

  STATLIST_SetUnitStat113c(m, pPlayer, 85, 10, 0) // +10% experience gained
  const bonusXp = SUNITDMG_ComputeExperienceGain113c(m, pGame, pPlayer, 10, 1000)
  expect(bonusXp === 1100, `+10% addexp stat scales XP to 1100 (got ${String(bonusXp)})`)
}

// --- 5. Live LocalKernelD2gsAdapter113c combat & determinism ----------------

function makeOpenAreaResolver(): LocalAreaBootstrapResolver {
  return (req) => {
    const originX = 5000
    const originY = 5000
    const subW = 40
    const subH = 40
    const collision = new Uint16Array(subW * subH)
    for (let y = 0; y < subH; y++) {
      for (let x = 0; x < subW; x++) {
        if (x === 0 || y === 0 || x === subW - 1 || y === subH - 1) {
          collision[y * subW + x] = 0x0001
        }
      }
    }
    return {
      areaId: req.areaId,
      spawnX: originX + 20,
      spawnY: originY + 20,
      originX,
      originY,
      subWidth: subW,
      subHeight: subH,
      collision,
      rooms: [{ areaId: req.areaId, tileX: originX / 5, tileY: originY / 5 }],
      roomRects: [{ index: 0, x: originX, y: originY, w: subW, h: subH, seed: 1 }],
      adjacentAreaIds: [],
      warps: [],
      monsters: [],
      objects: [],
      isWalkable: (areaId, sx, sy) =>
        areaId === req.areaId &&
        sx > originX &&
        sy > originY &&
        sx < originX + subW - 1 &&
        sy < originY + subH - 1,
    }
  }
}

function makeSorceressD2s(experience: number): Uint8Array {
  const skills = new Uint8Array(30)
  skills[0] = 3 // #36 Fire Bolt lvl 3
  skills[18] = 1 // #54 Teleport lvl 1
  return writeD2sSave113c({
    name: 'VerifyCombat',
    classId: 1,
    level: 1,
    statusFlags: 0x20,
    progression: 0,
    activeWeapon: 0,
    leftSkill: 36,
    rightSkill: 54,
    altLeftSkill: 0,
    altRightSkill: 36,
    activeDifficulty: 0,
    activeAct: 0,
    mapSeed: 0x113c0001,
    questsRaw: createDefaultQuestData(),
    waypointsRaw: createDefaultWaypointData(),
    npcIntro: createDefaultNpcIntroData(),
    attributes: {
      strength: 20,
      energy: 40,
      dexterity: 25,
      vitality: 20,
      statPts: 0,
      newSkills: 0,
      hitpointsFixed: 80 * FIXED_ONE,
      maxHpFixed: 80 * FIXED_ONE,
      manaFixed: 200 * FIXED_ONE,
      maxManaFixed: 200 * FIXED_ONE,
      staminaFixed: 74 * FIXED_ONE,
      maxStaminaFixed: 74 * FIXED_ONE,
      level: 1,
      experience,
      gold: 0,
      goldBank: 0,
    },
    skills,
    items: [],
  })
}

const resolver = makeOpenAreaResolver()

// 5a. InTown rejection (Area 1: Rogue Encampment)
{
  const town = new LocalKernelD2gsAdapter113c({
    d2s: makeSorceressD2s(0),
    areaId: 1,
    mapSeed: 0x113c0001,
    resolveAreaBootstrap: resolver,
  })
  const events: ServerEvent[] = []
  town.onEvent((ev) => events.push(ev))
  town.stepFrames(4)
  const m = town.bridge.m
  const pPlayer = town.handle.getPlayerPtr()
  const x0 = UNITS_GetX113c(m, pPlayer)
  const y0 = UNITS_GetY113c(m, pPlayer)
  const mana0 = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0)
  events.length = 0

  town.send({ type: 'SkillAt', hand: 'right', at: { x: x0 + 5, y: y0 }, hold: false })
  town.send({ type: 'SkillAt', hand: 'left', at: { x: x0 + 3, y: y0 }, hold: false })
  town.stepFrames(16)

  expect((m.get(pPlayer, D2UnitStrc.dwAnimMode) >>> 0) === 5, 'town player remains in PLRMODE_TOWN_NEUTRAL on skill attempt')
  expect(UNITS_GetX113c(m, pPlayer) === x0 && UNITS_GetY113c(m, pPlayer) === y0, 'Teleport is rejected in town')
  expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) === mana0, 'rejected town skills spend no mana')
  expect(!events.some((e) => e.type === 'UnitReassign' || e.type === 'CreateMissile'), 'rejected town skills emit no reassign or missile')
  expect((town.getStats().protocolErrors ?? 0) === 0, 'town rejection run has 0 protocol errors')
  town.close()
}

// 5b. Blood Moor (Area 2) Teleport, Fire Bolt damage, kill, XP, level-up, and determinism
function runBloodMoorScenario(): {
  readonly teleported: boolean
  readonly damagedZombie: boolean
  readonly spentMana: boolean
  readonly killedZombie: boolean
  readonly leveledUp: boolean
  readonly maxHpGrew: boolean
  readonly xpAfter: number
  readonly protocolErrors: number
  readonly digest: string
} {
  const adapter = new LocalKernelD2gsAdapter113c({
    d2s: makeSorceressD2s(490), // Sorceress level 2 threshold is 500 XP
    areaId: 2,
    mapSeed: 0x113c0002,
    resolveAreaBootstrap: resolver,
  })
  const events: ServerEvent[] = []
  adapter.onEvent((ev) => events.push(ev))
  adapter.stepFrames(4)

  const m = adapter.bridge.m
  const pPlayer = adapter.handle.getPlayerPtr()
  const maxHp0 = STATLIST_GetUnitStat113c(m, pPlayer, 7, 0)
  const tpX = UNITS_GetX113c(m, pPlayer) + 6
  const tpY = UNITS_GetY113c(m, pPlayer) + 2

  adapter.send({ type: 'SkillAt', hand: 'right', at: { x: tpX, y: tpY }, hold: false })
  adapter.stepFrames(40)
  const teleported = UNITS_GetX113c(m, pPlayer) === tpX && UNITS_GetY113c(m, pPlayer) === tpY

  const durable = adapter.bridge.createKernelMonsterInRoom({
    classId: 5, // Zombie
    x: tpX + 2,
    y: tpY,
    maxHp: 80,
    hp: 80,
  })
  adapter.stepFrames(2)
  const manaBeforeCast = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0)
  adapter.send({
    type: 'SkillOn',
    hand: 'left',
    target: { unitType: 1, id: asUnitId(durable.unitId) },
    shift: false,
    hold: false,
  })
  adapter.stepFrames(36)
  const durableHp = STATLIST_GetUnitStat113c(m, durable.pMonster, 6, 0) >> 8
  const spentMana = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) < manaBeforeCast

  // Finish a 1-HP Zombie to verify kill, XP award, and level-up to level 2.
  const fragile = adapter.bridge.createKernelMonsterInRoom({
    classId: 5,
    x: tpX - 2,
    y: tpY,
    maxHp: 2,
    hp: 1,
  })
  adapter.stepFrames(2)
  adapter.send({
    type: 'SkillOn',
    hand: 'left',
    target: { unitType: 1, id: asUnitId(fragile.unitId) },
    shift: false,
    hold: false,
  })
  adapter.stepFrames(36)

  const fragileHp = STATLIST_GetUnitStat113c(m, fragile.pMonster, 6, 0)
  const fragileMode = m.get(fragile.pMonster, D2UnitStrc.dwAnimMode) >>> 0
  const levelAfter = STATLIST_GetUnitStat113c(m, pPlayer, 12, 0)
  const xpAfter = STATLIST_GetUnitStat113c(m, pPlayer, 13, 0)
  const maxHpAfter = STATLIST_GetUnitStat113c(m, pPlayer, 7, 0)
  const manaAfter = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0)
  const protocolErrors = (adapter.getStats().protocolErrors ?? 0) + adapter.d2gsAdapter.listenerErrors
  const digest = JSON.stringify([
    UNITS_GetX113c(m, pPlayer),
    UNITS_GetY113c(m, pPlayer),
    levelAfter,
    xpAfter,
    maxHpAfter,
    manaAfter,
    durableHp,
    fragileHp,
    fragileMode,
    events.length,
  ])
  adapter.close()

  return {
    teleported,
    damagedZombie: durableHp > 0 && durableHp < 80,
    spentMana,
    killedZombie: fragileHp <= 0 || fragileMode === 12 || fragileMode === 13,
    leveledUp: levelAfter >= 2,
    maxHpGrew: maxHpAfter > maxHp0,
    xpAfter,
    protocolErrors,
    digest,
  }
}

const runA = runBloodMoorScenario()
const runB = runBloodMoorScenario()
expect(runA.teleported, 'Teleport in Blood Moor moves player to destination subtile')
expect(runA.damagedZombie, 'Fire Bolt damages a live Blood Moor Zombie through d2kern-113c')
expect(runA.spentMana, 'Fire Bolt deducts real D2SkillsTxt mana cost')
expect(runA.killedZombie, 'lethal Fire Bolt kills the Zombie (hp <= 0 or death/dead mode)')
expect(runA.xpAfter >= 500, `killing Zombie grants XP past level-2 threshold (xp=${String(runA.xpAfter)})`)
expect(runA.leveledUp, 'crossing Sorceress XP threshold levels player up to level 2')
expect(runA.maxHpGrew, 'leveling up raises player max HP')
expect(runA.protocolErrors === 0, 'Blood Moor combat scenario produces 0 protocol errors')
expect(runA.digest === runB.digest, 'same seed and C2S commands produce identical kernel combat state')

console.log(`checks     ${String(checks)}`)
console.log(`problems   ${String(problems.length)}`)
for (const problem of problems.slice(0, 12)) console.log(`  - ${problem}`)
console.log(problems.length === 0 ? 'RESULT     combat behaviours hold' : 'RESULT     FAILED')
process.exit(problems.length === 0 ? 0 : 1)
