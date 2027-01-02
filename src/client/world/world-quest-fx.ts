/**
 * 1.13c Monster Hit/Death FX, Screen Shake, and Quest Visual Controllers (`src/client/world/world-quest-fx.ts`).
 */

import {
  HELLFORGE_OBJECT_CLASS,
  HELLFORGE_SMASH_SOUND,
  HELLFORGE_SONG_SOUND,
  HF_CONTROL_MISSILE,
} from './quest-fx-hellforge-113c.ts'
import {
  ANYA_CENTER_MISSILE,
  ANYA_INITIAL_TARGET_Y,
  FROZEN_ANYA_INTERACT_OBJECT_CLASS,
  FROZEN_ANYA_OBJECT_CLASS,
  TAINTED_SUN_ALTAR_OBJECT_CLASS,
  TAINTED_SUN_CONTROL_MISSILE,
} from './quest-fx-tainted-anya-baal-113c.ts'
import { d2Rand, LIGHT_SEED_HI, type D2Seed } from '../../common/drlg/light-grid.ts'
import {
  CANONICAL_113C_MISSILES,
  MISSILE_CLASS_ID_TO_KEY,
  getMissileTxtData,
} from '../../common/skills/missiles-data.ts'
import {
  D2CLIENT_DEATH_BOOM_POINTS,
  D2CLIENT_NOVA_RING_X,
  D2CLIENT_NOVA_RING_Y,
  MON_UMOD,
  calcColdEnchantedDeathNova,
  computeChargedBolt8WayVectors,
  getBossDeathFxSpec,
  getShatterDeathMissileIds113c,
  getInnateMonsterDeathOverlays,
  hasMonsterUMod,
  hasShatterState113c,
  isBaalCloneMonster,
  isBoneFetishMonster,
  isFireTowerMonster,
  isPoisonDeadMonster,
  isScarabMonster,
  isSuicideMinionMonster,
  hasAnyMonsterUMods, resolveMonsterUModIdsInto,
  resolveSuicideExplodeMissileKeys,
} from '../../common/units/monster-death-fx.ts'
import { ClientUnit } from './client-unit.ts'
import { applyClientMonsterDeathModeOverlays113c } from './monster-overlays-113c.ts'
import {
  BR_DEATH_CONTROL_INITIAL_COUNTDOWN,
  BR_DEATH_MISSILES_113C,
  MEPHISTO_DEATH_CONTROL_INITIAL_COUNTDOWN,
  MEPHISTO_DEATH_MISSILES_113C,
  OVERSEER_CONTROL_INITIAL_COUNTDOWN,
} from './boss-death-cltdo-113c.ts'
import {
  COMPELLING_ORB_MONSTER_CLASS,
  DURANCE_STAIRS_OBJECT_CLASS,
  MONUMOD_QUESTCOMPLETE,
  ORB_MIST_MISSILE_ROWS,
  ORB_MIST_SONG_DURATION_TICKS,
  ORB_MIST_SONG_SOUND,
  TOWER_CHEST_OBJECT_CLASS,
  TOWER_MIST_MISSILE_ROWS,
  orbMistTarget,
} from './quest-fx-compelling-orb-113c.ts'
import { QUEST_FX_MISSILES_113C } from './quest-fx-data-113c.ts'
import {
  DURIEL_MONSTER_CLASS,
  HORADRIC_MISSILE_ROWS,
  HORADRIC_ORIFICE_OBJECT_CLASS,
  HORADRIC_ORIFICE_OVERLAY,
  HORADRIC_QUEST_MUSIC_DURATION_TICKS,
  HORADRIC_QUEST_MUSIC_SOUND,
  TRAJ_FIXED_SHIFT,
  lightningTraj3d,
  staffTraj3d,
  type HoradricStaffSpawn,
} from './quest-fx-horadric-113c.ts'
import type { ClientWorldInternal } from './world-skill-state-tables.ts'

/** MonStats.txt 243 `diablo`: preloaded by `0x6FB0343E..0x6FB03445` (`0x6FB1A0C0(0xF3, 1)`) on SpecialQuestEvent 12. */
export const DIABLO_MONSTER_CLASS_113C = 0xf3
/** `D2Client.dll 0x6FB03654`: `D2Common.#10482` mask `0x05` (`COLLIDE_WALL | COLLIDE_MISSILE_BARRIER`) for Den of Evil sunbeams. */
export const DEN_OF_EVIL_LIGHT_COLLISION_MASK_113C = 0x05

export function triggerMonsterGetHitFxImpl(this: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.unitType !== 'monster' || unit.dead) return
  if (
    unit.isNpc ||
    unit.ownerType === 'player' ||
    this._pets.has(unit.id) ||
    (this._merc && unit.id === this._merc.mercId)
  ) {
    return
  }
  const vectors = computeChargedBolt8WayVectors(16)
  const mlvl = Math.max(1, unit.stats.get(12) || 1)
  if (
    !unit.isMinion &&
    hasMonsterUMod(unit, MON_UMOD.LIGHTNING) &&
    (unit.monsterData17 === undefined || (unit.monsterData17 & 1) !== 0)
  ) {
    for (const vec of vectors) {
      this.spawnMissileByKey(
        'lightunique',
        unit.x,
        unit.y,
        unit.x + vec.dx,
        unit.y + vec.dy,
        {
          ownerType: 'monster',
          ownerId: unit.id,
          sourceSkillId: 38,
          skillLevel: Math.max(1, Math.floor(mlvl / 2)),
          jitterIndex: vec.index + 1,
        },
      )
    }
  }
  if (hasMonsterUMod(unit, MON_UMOD.SCARAB) || isScarabMonster(unit.classId, unit.name)) {
    for (const vec of vectors) {
      this.spawnMissileByKey(
        'buglightning',
        unit.x,
        unit.y,
        unit.x + vec.dx,
        unit.y + vec.dy,
        {
          ownerType: 'monster',
          ownerId: unit.id,
          sourceSkillId: 38,
          skillLevel: mlvl,
          jitterIndex: vec.index + 1,
        },
      )
    }
  }
}

/** D2Client death handlers 0x6fad0a60 / 0x6fad0d20 / 0x6fad0e60 play sound 0x99a (necromancer_corpseexp_1). */
const CORPSE_EXPLODE_SOUND_113C = 0x99a

function pushCorpseExplodeSound(this: ClientWorldInternal, unit: ClientUnit): void {
  this.pushSoundRequest({
    soundId: CORPSE_EXPLODE_SOUND_113C,
    unit: { unitType: 'monster', id: unit.id, x: unit.x, y: unit.y },
    x: unit.x,
    y: unit.y,
  })
}

/** Stationary death missile at (x, y); lifetime = Missiles.txt `Range` of the real row. */
function spawnStaticDeathMissile(
  this: ClientWorldInternal,
  unit: ClientUnit,
  missileKey: string,
  x: number,
  y: number,
): ClientUnit {
  const row = getMissileTxtData(missileKey)
  const m = this.spawnMissileByKey(missileKey, x, y, x, y, {
    ownerType: 'monster',
    ownerId: unit.id,
    loopAnim: false,
    maxTicks: Math.max(1, row.range),
  })
  m.vx = 0
  m.vy = 0
  return m
}

/** `missileKey` at the five D2Client death-boom points (`D2CLIENT_DEATH_BOOM_POINTS`). */
function spawnDeathBoomPoints(this: ClientWorldInternal, unit: ClientUnit, missileKey: string): void {
  for (const p of D2CLIENT_DEATH_BOOM_POINTS) {
    spawnStaticDeathMissile.call(this, unit, missileKey, unit.x + p.dx, unit.y + p.dy)
  }
}

/**
 * D2Client 0x6fb51020(missile, -1, …) -> 0x6fb50db0(0): one `missileKey` per entry of the 64-entry ring
 * table, aimed at `(x + X[i], y + Y[i])`. The velocity override passed in ebx is `Vel` of
 * `velocityMissileKey` (0x6fabcb5c).
 */
function spawnD2ClientNovaRing(
  this: ClientWorldInternal,
  unit: ClientUnit,
  missileKey: string,
  velocityMissileKey: string,
  level: number,
): void {
  const ownData = CANONICAL_113C_MISSILES[missileKey.trim().toLowerCase()]
  const overrideData = CANONICAL_113C_MISSILES[velocityMissileKey.trim().toLowerCase()]
  if (!ownData || !overrideData) {
    return
  }
  const ownVel = ownData.vel
  const overrideVel = overrideData.vel
  if (!(ownVel > 0) || !(overrideVel > 0)) {
    return
  }
  const velScale = overrideVel / ownVel
  for (let i = 0; i < D2CLIENT_NOVA_RING_X.length; i++) {
    const m = this.spawnMissileByKey(
      missileKey,
      unit.x,
      unit.y,
      unit.x + D2CLIENT_NOVA_RING_X[i]!,
      unit.y + D2CLIENT_NOVA_RING_Y[i]!,
      { ownerType: 'monster', ownerId: unit.id, skillLevel: Math.max(1, level) },
    )
    if (m.vx !== undefined) m.vx *= velScale
    if (m.vy !== undefined) m.vy *= velScale
  }
}

/**
 * Bone Fetish death (MonStats deathDmg, nBaseId bonefetish1, D2Game.dll 0x6fc65320): creates
 * exactly one MISSILE_MONSTERCORPSEEXPLODE (#117) at the unit (#1210). No undeadmissile skulls.
 */
function applyBoneFetishDeath(this: ClientWorldInternal, unit: ClientUnit): void {
  unit.corpseSuppressed = true
  this.attachUnitOverlay(unit, 'fetishdeath1', false)
  this.attachUnitOverlay(unit, 'fetishdeath2', false)
  spawnStaticDeathMissile.call(this, unit, 'monstercorpseexplode', unit.x, unit.y)
}

export function triggerMonsterDeathFxImpl(this: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.unitType !== 'monster' || unit.deathFxTriggered) return
  if (unit.mode !== 12) {
    this.emitMonsterModeSound(unit, 0)
  } else if (unit.id > 0) {
    this._deadSoundUnitIds.add(unit.id)
  }
  unit.deathFxTriggered = true
  if (unit.mode !== 12) {
    applyClientMonsterDeathModeOverlays113c(unit, () => this._nextOverlayId++)
  }
  if (
    unit.isNpc ||
    unit.ownerType === 'player' ||
    this._pets.has(unit.id) ||
    (this._merc && unit.id === this._merc.mercId)
  ) {
    return
  }
  const mlvl = Math.max(1, unit.stats.get(12) || 1)

  // 1. Freeze / Shatter on Death (`D2Client.dll` 0x6FAFBEC0): States.txt shatter=1 (#1 freeze, #107 shatter,
  // #184 uberminion) or MonUMod #35 shatter_on_death. Spawns with dwFlags = 0x2020 (0x6FB63570 4-way shard direction),
  // and MissCltHitFunc[31] leaves the icebreak*melt puddle at matching direction (#1453).
  if (hasShatterState113c(unit.states) || hasMonsterUMod(unit, MON_UMOD.SHATTER_ON_DEATH)) {
    unit.corpseSuppressed = true
    const shatterDir = (unit.id + Math.round(unit.x) + Math.round(unit.y)) & 3
    // 0x6FAFBEDD..0x6FAFBF38: uberminion (#184) without freeze (#1) -> 0x1AB + 0x1AA, no ice;
    // 0x6FAFBF42..0x6FAFBF92: otherwise 0x10F + MonStats2.Height, then 0x113.
    for (const missileId of getShatterDeathMissileIds113c(unit.classId, unit.states)) {
      const mKey = MISSILE_CLASS_ID_TO_KEY[missileId]
      if (mKey === undefined) continue
      const isShard = missileId >= 272 && missileId <= 274
      const shard = this.spawnMissileByKey(mKey, unit.x, unit.y, unit.x, unit.y, {
        ownerType: 'monster',
        ownerId: unit.id,
        direction: isShard ? shatterDir : 0,
        loopAnim: false,
      })
      shard.vx = 0
      shard.vy = 0
    }
  }

  // 2. MonUMod Death Effects
  // D2Client.dll 0x6FAD0C40 / 0x6FAD0D20 / 0x6FAD0E60 / 0x6FAD0FA0:
  // - umod 9 (FIRE) & umod 31 (CORPSEBOOMDEATH): mode 0 frame 4 via ev2 (`!isMinion`); never on mode-12 dead-spawn!
  // - umod 40 (PAINWORMDEATH, 0x6FAD0FA0): mode 0 live death regardless of isMinion (discards isUnique arg); never on mode-12!
  // - umod 18 (COLD): mode 0 frame 4 via ev2 (`!isMinion`); umod 10 (POISON) & umod 42 (NOVADEATH): regardless of isMinion.
  if (!unit.isMinion) {
    if (hasMonsterUMod(unit, MON_UMOD.KILL_MINIONS)) {
      // MonUMod 15 killminionsdeath (D2Game.dll 0x6fc6fd10) (#1213).
      for (const m of this._monsters.values()) {
        if (m.id === unit.id || m.dead) continue
        if (
          (m.isMinion || m.ownerId === unit.id) &&
          Math.hypot(m.x - unit.x, m.y - unit.y) <= 25
        ) {
          m.tempSummonExpireTick = this.frameCount + 1
        }
      }
    }
  }

  // UMod 42 (NOVADEATH) runs on mode 0 regardless of isMinion (0x6FAD0C40 edi==0x2A).
  if (unit.mode === 0 && hasMonsterUMod(unit, MON_UMOD.NOVADEATH)) {
    spawnD2ClientNovaRing.call(this, unit, 'nova', 'nova', mlvl)
    markMonUniqueFired113c(unit, 'ev2:42')
  }

  // UMod 9 (FIRE), 10 (POISON), 18 (COLD), 31 (CORPSEBOOMDEATH), 40 (PAINWORMDEATH) fire on live mode 0
  // via ev2 (frame 4 for 9/10/18/31); if the monster has no active NpcMotion frame stepper (synthetic snapshot),
  // fire immediately for mode 0 (never on mode 12 dead-assigned corpses!).
  const hasActiveNpcMotion = this.npcMotion.getUnit(unit.id) !== undefined
  if (unit.mode === 0 && !hasActiveNpcMotion) {
    if (!unit.isMinion && hasMonsterUMod(unit, MON_UMOD.FIRE)) {
      spawnDeathBoomPoints.call(this, unit, 'monstercorpseexplode')
      spawnDeathBoomPoints.call(this, unit, 'fireexplosion')
      pushCorpseExplodeSound.call(this, unit)
      markMonUniqueFired113c(unit, 'ev2:9')
    }
    if (!unit.isMinion && hasMonsterUMod(unit, MON_UMOD.CORPSEBOOMDEATH)) {
      spawnDeathBoomPoints.call(this, unit, 'fireexplosion')
      pushCorpseExplodeSound.call(this, unit)
      markMonUniqueFired113c(unit, 'ev2:31')
    }
    if (hasMonsterUMod(unit, MON_UMOD.PAINWORMDEATH)) {
      for (const key of ['monstercorpseexplode', 'pain worm appear'] as const) {
        spawnStaticDeathMissile.call(this, unit, key, unit.x, unit.y)
      }
      pushCorpseExplodeSound.call(this, unit)
      markMonUniqueFired113c(unit, 'ev2:40')
    }
    if (!unit.isMinion && hasMonsterUMod(unit, MON_UMOD.COLD)) {
      const novaSpec = calcColdEnchantedDeathNova(mlvl)
      spawnD2ClientNovaRing.call(
        this,
        unit,
        novaSpec.missileKey,
        novaSpec.velocityMissileKey,
        novaSpec.skillLevel,
      )
      markMonUniqueFired113c(unit, 'ev2:18')
    }
    if (hasMonsterUMod(unit, MON_UMOD.POISON) || isPoisonDeadMonster(unit.classId, unit.name)) {
      const centerCloud = this.spawnMissileByKey(
        'corpsepoisoncloud',
        unit.x,
        unit.y,
        unit.x,
        unit.y,
        {
          ownerType: 'monster',
          ownerId: unit.id,
          skillLevel: mlvl,
          maxTicks: getMissileTxtData('corpsepoisoncloud').range,
        },
      )
      centerCloud.vx = 0
      centerCloud.vy = 0
      markMonUniqueFired113c(unit, 'ev2:10')
    }
  }

  if (isBoneFetishMonster(unit.classId, unit.name)) {
    applyBoneFetishDeath.call(this, unit)
  }

  // MonUMod #20 Scarab (`D2Client.dll` mode 0 / `D2Game.dll` `0x6FC41B00` -> `0x6FC460D0`, #1995):
  // Fires 8 radial `buglightning` (#225) bolts at `slvl = mlvl` across all monster ranks (including minions).
  if (
    unit.mode === 0 &&
    (hasMonsterUMod(unit, MON_UMOD.SCARAB) || isScarabMonster(unit.classId, unit.name))
  ) {
    const boltKey = 'buglightning'
    const vectors = computeChargedBolt8WayVectors(16)
    for (const vec of vectors) {
      this.spawnMissileByKey(boltKey, unit.x, unit.y, unit.x + vec.dx, unit.y + vec.dy, {
        ownerType: 'monster',
        ownerId: unit.id,
        sourceSkillId: 38,
        skillLevel: mlvl,
        jitterIndex: vec.index + 1,
      })
    }
  }

  // 3. Innate Monster Death Overlays & Special Monster Death Missiles
  const innateOverlays = getInnateMonsterDeathOverlays(unit.classId, unit.name)
  for (const ovToken of innateOverlays) {
    this.attachUnitOverlay(unit, ovToken, false)
  }
  if (
    unit.mode === 0 &&
    (hasMonsterUMod(unit, MON_UMOD.SUICIDEMINION_EXPLODE) ||
      isSuicideMinionMonster(unit.classId, unit.name))
  ) {
    // D2Client 0x6FACFFC0 (MonUMod 33 event 2, mode 0 frame 4): spawns 427/428 if aip1>=1 AND unconditionally
    // falls through to also spawn 426 (suicidecorpseexplode). Ignores isMinion and emits NO direct 0x99A sound.
    unit.corpseSuppressed = true
    if (!hasActiveNpcMotion) {
      for (const suiKey of resolveSuicideExplodeMissileKeys(unit.classId, this.difficulty ?? 0, unit.aip1)) {
        spawnStaticDeathMissile.call(this, unit, suiKey, unit.x, unit.y)
      }
      markMonUniqueFired113c(unit, 'ev2:33')
    }
  }
  if (isFireTowerMonster(unit.classId, unit.name)) {
    // D2Client 0x6fafe850 (classId 0x1b3 = 435 barricadetower): spawns 0x1a8 'tower death' (#424, Range=1) (#1220).
    spawnStaticDeathMissile.call(this, unit, 'tower death', unit.x, unit.y)
  }
  if (isBaalCloneMonster(unit.classId, unit.name)) {
    // D2Client 0x6fafe588 -> 0x6fafe717 (classId 0x23a = 570 baalclone): spawns 0x266 'baalclonedeath' (#614, Range=20,
    // AnimLen=20, CelFile=Expansion\Baalteleport) and sets mode 0xc (MONMODE_DEAD, corpseSuppressed) (#1216, #1221).
    unit.corpseSuppressed = true
    unit.mode = 12
    spawnStaticDeathMissile.call(this, unit, 'baalclonedeath', unit.x, unit.y)
  }

  // 4 & 5 & 6. Act Boss & Quest Boss Death FX Controller (D2Client.dll 0x6FAD0FB0 MonUMod 22 event 1):
  // Gated strictly on MonUMod 22 and mode === 0 (or mode === 14 for Coldworm 284); never replays on dead-assigned
  // mode-12 corpses, and never fabricates client-side Duriel maggots or client-side minion purges.
  dispatchMonUniqueQuestComplete0x6FAD0FB0(this, unit)
}

function hasMonUniqueFired113c(unit: ClientUnit, key: string): boolean {
  const fired = unit._monUniqueFiredKeys
  return fired !== undefined && fired.has(key)
}

function markMonUniqueFired113c(unit: ClientUnit, key: string): void {
  let fired = unit._monUniqueFiredKeys
  if (!fired) {
    fired = new Set<string>()
    unit._monUniqueFiredKeys = fired
  }
  fired.add(key)
}

/**
 * `D2Client.dll 0x6FAD0FB0` (`MonUMod` 22 `questcomplete`, event 1):
 * Triggers boss death FX controllers strictly when the monster has MonUMod 22 and enters `mode === 0`
 * (or `mode === 14` `MONMODE_SEQUENCE` for Coldworm the Burrower `classId === 284`).
 */
export function dispatchMonUniqueQuestComplete0x6FAD0FB0(
  world: ClientWorldInternal,
  unit: ClientUnit,
): boolean {
  if (unit.unitType !== 'monster') return false
  if (!hasMonsterUMod(unit, MONUMOD_QUESTCOMPLETE)) return false
  const isColdworm = unit.classId === 284
  if (isColdworm ? unit.mode !== 14 : unit.mode !== 0) return false
  if (hasMonUniqueFired113c(unit, 'ev1:22')) return false
  markMonUniqueFired113c(unit, 'ev1:22')

  if (unit.classId === COMPELLING_ORB_MONSTER_CLASS) {
    world.spawnCompellingOrbMist(unit)
    return true
  }

  const bossSpec = getBossDeathFxSpec(unit.classId, unit.name)
  if (!bossSpec) return false

  const ctrlSeed: D2Seed = {
    lo: ((unit.id ^ 0x6ac690c5) + Math.floor(unit.x) * 31 + Math.floor(unit.y)) >>> 0,
    hi: LIGHT_SEED_HI,
  }
  if (bossSpec.bossKey === 'countess') {
    const x = Math.floor(unit.x)
    const y = Math.floor(unit.y)
    let chest: { x: number; y: number } | null =
      world._nearRoomObjectFinder !== null
        ? world._nearRoomObjectFinder(x, y, TOWER_CHEST_OBJECT_CLASS)
        : null
    if (chest === null) {
      for (const obj of world._units.values()) {
        if (obj.unitType === 'object' && obj.classId === TOWER_CHEST_OBJECT_CLASS) {
          chest = { x: Math.floor(obj.x), y: Math.floor(obj.y) }
          break
        }
      }
    }
    const target = orbMistTarget(
      { x, y },
      chest === null ? null : { x: Math.floor(chest.x), y: Math.floor(chest.y) },
    )
    const mistRow = TOWER_MIST_MISSILE_ROWS.mist
    world.spawnMissileByKey(mistRow.name, x, y, target.x, target.y, {
      classId: mistRow.id,
      ownerType: 'monster',
      ownerId: unit.id,
      maxTicks: mistRow.range,
      loopAnim: true,
      missileSeed: ctrlSeed,
    })
    const spawnerRow = TOWER_MIST_MISSILE_ROWS.chestSpawner
    const spawnerSeed: D2Seed = {
      lo: ((unit.id ^ 0x5bd1e995) + target.x * 31 + target.y) >>> 0,
      hi: LIGHT_SEED_HI,
    }
    const spawner = world.spawnMissileByKey(
      spawnerRow.name,
      target.x,
      target.y,
      target.x,
      target.y,
      {
        classId: spawnerRow.id,
        ownerType: 'monster',
        ownerId: unit.id,
        maxTicks: spawnerRow.range,
        loopAnim: true,
        missileSeed: spawnerSeed,
      },
    )
    spawner.vx = 0
    spawner.vy = 0
    spawner.cltCountdownY = 0
  } else {
    // D2Client.dll 0x6FB02600..0x6FB02615: Diablo MonUMod-22 mode-0 death handler stores Diablo's dwUnitId
    // into DWORD [0x6FBA2134] so 0x6FB02D90 defers the countdown banner while mode != 0x0C and deadline - 70 > now.
    if (bossSpec.bossKey === 'diablo') {
      world._questLog?.recordDiabloDeathUnitId113c(unit.id)
    }
    // D2Client.dll 0x6FB03075..0x6FB03089: Izual death triggers StartSongOverride(ebx=0, 0x1253=4691, 0, 0xfa=250, 0, 0, 0)
    // before spawning client missile 0x17b ('izual control').
    if (bossSpec.bossKey === 'izual') {
      world.pushSoundRequest({
        stingerSoundId: 4691,
        stingerDelayTicks: 0,
        stingerDurationTicks: 250,
        resumeBlock: false,
      })
    }
    const ctrl =
      bossSpec.controllerMissile === null
        ? null
        : world.spawnMissileByKey(bossSpec.controllerMissile, unit.x, unit.y, unit.x, unit.y, {
            ownerType: 'monster',
            ownerId: unit.id,
            loopAnim: true,
            missileSeed: ctrlSeed,
          })
    if (ctrl) {
      ctrl.vx = 0
      ctrl.vy = 0
      if (bossSpec.bossKey === 'bloodraven') {
        ctrl.cltCountdown = BR_DEATH_CONTROL_INITIAL_COUNTDOWN
        for (const key of BR_DEATH_MISSILES_113C.slice(1)) {
          const m = world.spawnMissileByKey(key, unit.x, unit.y, unit.x, unit.y, {
            ownerType: 'monster',
            ownerId: unit.id,
          })
          m.vx = 0
          m.vy = 0
        }
      } else if (bossSpec.bossKey === 'shenk') {
        ctrl.cltCountdown = OVERSEER_CONTROL_INITIAL_COUNTDOWN
      } else if (bossSpec.bossKey === 'mephisto') {
        ctrl.cltCountdown = MEPHISTO_DEATH_CONTROL_INITIAL_COUNTDOWN
        ctrl.cltCountdownY = MEPHISTO_DEATH_CONTROL_INITIAL_COUNTDOWN
        for (const key of MEPHISTO_DEATH_MISSILES_113C.slice(1)) {
          const m = world.spawnMissileByKey(key, unit.x, unit.y, unit.x, unit.y, {
            ownerType: 'monster',
            ownerId: unit.id,
            maxTicks: getMissileTxtData(key).range,
          })
          m.vx = 0
          m.vy = 0
        }
      }
    }
  }
  return true
}

/**
 * Exact v1.13c `Missiles.bin` `+0x05 & 0x10` (`NoMultiShot`, 148 rows, checked at `D2Client.dll 0x6FAD01F2..0x6FAD01FE`)
 * plus `+0x05 & 0x20` (`NoUniqueMod`, 7 rows: 144, 145, 398, 399, 493, 494, 675).
 * Multishot (`MonUMod 29`, `0x6FAD0180`) never clones these missiles.
 */
const MULTISHOT_EXCLUDED_MISSILE_IDS_113C = new Set<number>([
  18, 19, 20, 21, 29, 30, 33, 34, 42, 51, 52, 53, 54, 81, 82, 83, 84, 88, 89, 97, 103,
  106, 107, 108, 109, 110, 111, 112, 113, 115, 116, 117, 134, 144, 145, 151, 152, 153,
  154, 158, 159, 160, 161, 162, 163, 164, 165, 173, 174, 191, 194, 195, 201, 202, 204,
  216, 233, 250, 251, 253, 254, 256, 257, 263, 265, 284, 291, 293, 294, 295, 296, 297,
  298, 299, 302, 303, 304, 305, 306, 307, 311, 312, 313, 314, 315, 316, 317, 318, 319,
  327, 328, 342, 354, 359, 360, 361, 362, 368, 369, 373, 374, 375, 376, 377, 378, 380,
  385, 386, 388, 398, 399, 405, 407, 409, 412, 414, 416, 417, 419, 422, 426, 427, 428,
  430, 435, 442, 445, 454, 466, 467, 468, 481, 482, 493, 494, 496, 501, 519, 522, 529,
  533, 541, 542, 551, 556, 560, 566, 576, 578, 579, 587, 588, 671, 672, 675,
])

function spawnMonUniqueLightBolts0x6FAD0BF0(
  world: ClientWorldInternal,
  unit: ClientUnit,
  mlvl: number,
): void {
  // D2Client.dll 0x6FAD035D..0x6FAD038B: spawning missile 0xC3 ('lightunique') on UNIT_MONSTER
  // requires (pMonsterData+0x17 & 1) != 0 when set via 0x6FACFCA0 (cmd 0x06 s2&0x80 / cmd 0x13 s1&0x80).
  if (unit.monsterData17 !== undefined && (unit.monsterData17 & 1) === 0) {
    return
  }
  const vectors = computeChargedBolt8WayVectors(16)
  const boltLevel = Math.max(1, mlvl >> 1)
  for (const vec of vectors) {
    world.spawnMissileByKey('lightunique', unit.x, unit.y, unit.x + vec.dx, unit.y + vec.dy, {
      classId: 0xc3,
      ownerType: 'monster',
      ownerId: unit.id,
      sourceSkillId: 38,
      skillLevel: boltLevel,
      jitterIndex: vec.index + 1,
      isMultishotCopy: true,
    })
  }
}

/**
 * `D2Client.dll 0x6FAD12F0` (`MonUnique_DispatchEvent`):
 * Unified 5-event dispatcher walking the 9 mod slots (`0x6FBA9FE0[43][5]`, 14 active umods / 15 entries):
 * - `evIdx = 0` (mode exit): umod 23 (`0x6FAD0BF0`: `isUnique && mode === 3 && frame === 2` -> 8-way `0xC3` bolts)
 * - `evIdx = 1` (mode enter): umod 22 (`0x6FAD0FB0` questcomplete)
 * - `evIdx = 2` (25 Hz tick): umods 9, 10, 11 (`0x6FAD1210` overlays @ mode 0 frame 13 + maggot spawn @ mode 12),
 *   17 (`0x6FAD0BF0`: `isUnique && mode === 3 && frame === 2` -> 8-way `0xC3` bolts), 18, 20 (`0x6FAD0B70`),
 *   31, 32 (`0x6FAD00E0`), 33 (`0x6FACFFC0`), 40, 42 (`0x6FAD0C40`)
 * - `evIdx = 3` (hit): umod 17 (`0x6FAD0BC0`: `isUnique && mode !== 3` -> 8-way `0xC3` bolts)
 * - `evIdx = 4` (missile create): umod 29 (`0x6FAD0180`: `isUnique && !NoMultiShot` -> 2 angled flanking copies)
 */
const _monUModScratch: number[] = []
export function dispatchMonUniqueEvent113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  evIdx: 0 | 1 | 2 | 3 | 4,
  arg?: unknown,
): void {
  if (unit.unitType !== 'monster') return
  const hasAny = hasAnyMonsterUMods(unit)
  const needsPoison = evIdx === 2 && unit.mode === 0 && isPoisonDeadMonster(unit.classId, unit.name)
  if (!hasAny && !needsPoison) return
  const umods = hasAny ? (resolveMonsterUModIdsInto(unit, _monUModScratch, 9), _monUModScratch.slice()) : []
  if (needsPoison && !umods.includes(MON_UMOD.POISON)) umods.push(MON_UMOD.POISON)
  if (umods.length === 0) return

  const mlvl = Math.max(1, unit.stats.get(12) || 1)
  const npc = world.npcMotion.getUnit(unit.id)
  const shiftedFrame = npc ? (npc.wFrame >> 8) : 4

  for (const modId of umods) {
    if (modId === 0) break
    if (evIdx === 0) {
      // 0x6FAD0BF0 (umod 23 ev0): isUnique && mode === 3 (GH) && frame === 2 -> 8-way 0xC3 lightunique at mlvl >> 1.
      if (modId === 23 && !unit.isMinion && unit.mode === 3 && shiftedFrame === 2) {
        spawnMonUniqueLightBolts0x6FAD0BF0(world, unit, mlvl)
      }
      continue
    }

    if (evIdx === 1) {
      if (modId === MONUMOD_QUESTCOMPLETE) {
        dispatchMonUniqueQuestComplete0x6FAD0FB0(world, unit)
      }
      continue
    }

    if (evIdx === 2) {
      if (modId === 11 && unit.mode === 0 && shiftedFrame === 13 && !hasMonUniqueFired113c(unit, 'ev2:11')) {
        // 0x6FAD1210 (umod 11 durieldead): attach overlays 0x34 (52) & 0x9C (156) at mode 0 frame 13.
        markMonUniqueFired113c(unit, 'ev2:11')
        world.attachServerOverlay(unit, 0x34)
        world.attachServerOverlay(unit, 0x9c)
      } else if (modId === 11 && unit.mode === 12) {
        // 0x6FAD1296..0x6FAD12E6 (umod 11 durieldead mode 12): seed % 100 === 0 && monsterData18 < 100
        // -> spawn 4 client maggot critters (classId 0xE3 = 227) and increment monsterData18 by 4.
        const spawnedCount = unit.monsterData18 ?? 0
        if (d2Rand(unit.seed, 100) === 0 && spawnedCount < 100) {
          unit.monsterData18 = spawnedCount + 4
          for (let i = 0; i < 4; i++) {
            const clientId = 0x7f100000 + ((unit.id & 0xffff) << 8) + ((spawnedCount + i) & 0xff)
            const ox = (i % 2 === 0 ? -1 : 1)
            const oy = (i < 2 ? -1 : 1)
            world.apply({
              type: 'UnitAssign',
              unit: {
                unitType: 'monster',
                id: clientId,
                classId: 227,
                x: unit.x + ox,
                y: unit.y + oy,
                mode: 1,
                lifePct: 100,
              },
            })
          }
        }
      } else if (modId === MON_UMOD.LIGHTNING && !unit.isMinion && unit.mode === 3 && shiftedFrame === 2) {
        // 0x6FAD0BF0 (umod 17 ev2): isUnique && mode === 3 (GH) && frame === 2 -> 8-way 0xC3 lightunique at mlvl >> 1.
        spawnMonUniqueLightBolts0x6FAD0BF0(world, unit, mlvl)
      } else if (
        modId === MON_UMOD.COLD &&
        unit.mode === 0 &&
        shiftedFrame === 4 &&
        !unit.isMinion &&
        !hasMonUniqueFired113c(unit, 'ev2:18')
      ) {
        markMonUniqueFired113c(unit, 'ev2:18')
        const novaSpec = calcColdEnchantedDeathNova(mlvl)
        spawnD2ClientNovaRing.call(
          world,
          unit,
          novaSpec.missileKey,
          novaSpec.velocityMissileKey,
          novaSpec.skillLevel,
        )
      } else if (
        modId === MON_UMOD.POISON &&
        unit.mode === 0 &&
        shiftedFrame === 4 &&
        !hasMonUniqueFired113c(unit, 'ev2:10')
      ) {
        markMonUniqueFired113c(unit, 'ev2:10')
        const centerCloud = world.spawnMissileByKey(
          'corpsepoisoncloud',
          unit.x,
          unit.y,
          unit.x,
          unit.y,
          {
            ownerType: 'monster',
            ownerId: unit.id,
            skillLevel: mlvl,
            maxTicks: getMissileTxtData('corpsepoisoncloud').range,
          },
        )
        centerCloud.vx = 0
        centerCloud.vy = 0
      } else if (
        modId === MON_UMOD.FIRE &&
        unit.mode === 0 &&
        shiftedFrame === 4 &&
        !unit.isMinion &&
        !hasMonUniqueFired113c(unit, 'ev2:9')
      ) {
        // 0x6FAD0D20 (umod 9 fire): mode 0 frame 4 -> 5x 0x75 monstercorpseexplode + 5x 0x52 fireexplosion + sound 0x99A.
        markMonUniqueFired113c(unit, 'ev2:9')
        spawnDeathBoomPoints.call(world, unit, 'monstercorpseexplode')
        spawnDeathBoomPoints.call(world, unit, 'fireexplosion')
        pushCorpseExplodeSound.call(world, unit)
      } else if (
        modId === MON_UMOD.CORPSEBOOMDEATH &&
        unit.mode === 0 &&
        shiftedFrame === 4 &&
        !unit.isMinion &&
        !hasMonUniqueFired113c(unit, 'ev2:31')
      ) {
        // 0x6FAD0E60 (umod 31 corpseboom): mode 0 frame 4 -> 5x 0x52 fireexplosion + sound 0x99A.
        markMonUniqueFired113c(unit, 'ev2:31')
        spawnDeathBoomPoints.call(world, unit, 'fireexplosion')
        pushCorpseExplodeSound.call(world, unit)
      } else if (
        modId === MON_UMOD.PAINWORMDEATH &&
        unit.mode === 0 &&
        !hasMonUniqueFired113c(unit, 'ev2:40')
      ) {
        // 0x6FAD0FA0 -> 0x6FAD0A60 (umod 40 worms_on_death): ignores isUnique/isMinion, fires on mode 0 live death.
        markMonUniqueFired113c(unit, 'ev2:40')
        for (const key of ['monstercorpseexplode', 'pain worm appear'] as const) {
          spawnStaticDeathMissile.call(world, unit, key, unit.x, unit.y)
        }
        pushCorpseExplodeSound.call(world, unit)
      } else if (modId === 32 && unit.mode === 0 && shiftedFrame === 4 && !hasMonUniqueFired113c(unit, 'ev2:32')) {
        // 0x6FAD00E0 (umod 32 firespike_explode): spawns missile 42 ('explodingarrowexp') at mode 0 frame 4.
        markMonUniqueFired113c(unit, 'ev2:32')
        spawnStaticDeathMissile.call(world, unit, 'explodingarrowexp', unit.x, unit.y)
      } else if (
        modId === MON_UMOD.SUICIDEMINION_EXPLODE &&
        unit.mode === 0 &&
        shiftedFrame === 4 &&
        !hasMonUniqueFired113c(unit, 'ev2:33')
      ) {
        // 0x6FACFFC0 (umod 33 suicideminion_explode): mode 0 frame 4, ignores isMinion, spawns elem + 426, no 0x99A.
        markMonUniqueFired113c(unit, 'ev2:33')
        unit.corpseSuppressed = true
        for (const suiKey of resolveSuicideExplodeMissileKeys(unit.classId, world.difficulty ?? 0, unit.aip1)) {
          spawnStaticDeathMissile.call(world, unit, suiKey, unit.x, unit.y)
        }
      } else if (modId === MON_UMOD.NOVADEATH && unit.mode === 0 && !hasMonUniqueFired113c(unit, 'ev2:42')) {
        markMonUniqueFired113c(unit, 'ev2:42')
        spawnD2ClientNovaRing.call(world, unit, 'nova', 'nova', mlvl)
      }
      continue
    }

    if (evIdx === 3) {
      // 0x6FAD0BC0 (umod 17 ev3): requires isUnique (!unit.isMinion) && mode !== 3 (avoids double-fire with ev2).
      if (modId === MON_UMOD.LIGHTNING && !unit.isMinion && unit.mode !== 3) {
        spawnMonUniqueLightBolts0x6FAD0BF0(world, unit, mlvl)
      }
      continue
    }

    if (evIdx === 4) {
      if (modId === 29 && !unit.isMinion && arg && typeof arg === 'object') {
        // 0x6FAD0180 (umod 29 multishot): requires isUnique (!unit.isMinion), skips NoMultiShot/NoUniqueMod
        // missiles (Missiles.bin +0x05 & 0x10/0x20), and passes isMultishotCopy: true to prevent recursion.
        const baseMissile = arg as ClientUnit
        if (
          baseMissile.unitType === 'missile' &&
          baseMissile.missileKey &&
          !baseMissile._isMultishotCopy
        ) {
          const missileClassId =
            baseMissile.classId >= 0 ? baseMissile.classId : getMissileTxtData(baseMissile.missileKey).id
          if (!MULTISHOT_EXCLUDED_MISSILE_IDS_113C.has(missileClassId)) {
            const dx = (baseMissile.targetX ?? baseMissile.x) - baseMissile.x
            const dy = (baseMissile.targetY ?? baseMissile.y) - baseMissile.y
            const dist = Math.hypot(dx, dy)
            if (dist > 0.05) {
              const baseAngle = Math.atan2(dy, dx)
              for (const spread of [-0.18, 0.18]) {
                const a = baseAngle + spread
                const tx = baseMissile.x + Math.cos(a) * dist
                const ty = baseMissile.y + Math.sin(a) * dist
                const copy = world.spawnMissileByKey(baseMissile.missileKey, baseMissile.x, baseMissile.y, tx, ty, {
                  ownerType: 'monster',
                  ownerId: unit.id,
                  skillLevel: baseMissile.skillLevel ?? mlvl,
                  isMultishotCopy: true,
                })
                copy._isMultishotCopy = true
              }
            }
          }
        }
      }
    }
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB3AD30` (called by `UpdateScreenShake` `0x6FB3AFD0`, Issue #1721, #2023):
 * Computes `targetVol = clamp(trunc(amp * 255 / 20), 0, 255)`.
 * When starting `0x1C4` (`452` `andariel_quake_loop`), initializes its volume to `0` (`0x6FB3AD84`)
 * and slews `[rec+0x1C]` toward `targetVol` by `±6` per frame (`0x6FB3ADC2`/`0x6FB3ADCB`), calling
 * `StopSound` (`0x6FB38BF0`) only once the slewed volume reaches `0` (unless `immediateStop` is set
 * for area change / session reset).
 */
export function updateScreenShakeSound113c(
  this: ClientWorldInternal,
  amp: number,
  immediateStop = false,
): void {
  const safeAmp = Number.isFinite(amp) ? amp : 0
  const targetVol = Math.max(0, Math.min(255, Math.trunc((safeAmp * 255) / 20)))
  if (immediateStop && targetVol === 0) {
    if (this._screenShakeSoundActive) {
      const unitId = this._screenShakeSoundUnitId || this.selfId || 1
      const unit = { unitType: 'player' as const, id: unitId, isLocalPlayer: true }
      this._screenShakeSoundActive = false
      this._screenShakeSoundVol = 0
      this._screenShakeSoundUnitId = 0
      this.pushSoundRequest({
        kind: 'unit-sound-stop',
        soundId: 0x1c4,
        unitId,
        unit,
        local: true,
      })
    }
    return
  }

  let startedNow = false
  if (!this._screenShakeSoundActive) {
    if (targetVol <= 0) return
    const unitId = this._screenShakeSoundUnitId || this.selfId || 1
    this._screenShakeSoundUnitId = unitId
    this._screenShakeSoundActive = true
    // 0x6fb3ad84..0x6fb3ad86: start 0x1c4 at initial volume 0, then slew +6 toward targetVol on the same frame.
    this._screenShakeSoundVol = 0
    startedNow = true
  }

  const curVol = this._screenShakeSoundVol ?? 0
  let nextVol = curVol
  if (targetVol > curVol) {
    nextVol = Math.min(targetVol, curVol + 6)
  } else if (targetVol < curVol) {
    nextVol = Math.max(targetVol, curVol - 6)
  }

  const unitId = this._screenShakeSoundUnitId || this.selfId || 1
  const unit = { unitType: 'player' as const, id: unitId, isLocalPlayer: true }
  if (nextVol === 0) {
    this._screenShakeSoundActive = false
    this._screenShakeSoundVol = 0
    this._screenShakeSoundUnitId = 0
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 0x1c4,
      unitId,
      unit,
      local: true,
    })
    return
  }

  if (startedNow || nextVol !== curVol) {
    this._screenShakeSoundVol = nextVol
    this.pushSoundRequest({
      kind: 'unit-loop-start',
      soundId: 0x1c4,
      unitId,
      unit,
      local: true,
      volume: nextVol,
      volumeOverride: nextVol,
    })
  }
}

/**
 * 1.13c `D2Client.dll` `0x6FB39EB0` (`ClearScreenShake`): zeroes the active screen shake state and stops
 * any active `0x1C4` (`452` `andariel_quake_loop`) loop sound immediately (area change / reset).
 */
export function clearScreenShakeImpl(this: ClientWorldInternal): void {
  updateScreenShakeSound113c.call(this, 0, true)
  this._screenShake = {
    active: false,
    startMs: 0,
    rampUpMs: 0,
    sustainMs: 0,
    rampDownMs: 0,
    amplitude: 0,
    offsetX: 0,
    offsetY: 0,
  }
}

export function startScreenShakeImpl(this: ClientWorldInternal, sustainMs: number, amplitude: number, rampUpMs = 0, rampDownMs = 0): void {
  const sustain = Math.trunc(sustainMs)
  // 1.13c StartScreenShake (0x6FB39F00): test esi, esi; je -> no-op when sustain <= 0 (#1721).
  if (sustain <= 0) return
  this._screenShake = {
    active: true,
    startMs: this._simTimeMs,
    rampUpMs: Math.max(0, Math.trunc(rampUpMs)),
    sustainMs: sustain,
    rampDownMs: Math.max(0, Math.trunc(rampDownMs)),
    amplitude: Math.max(0, Math.trunc(amplitude)),
    offsetX: 0,
    offsetY: 0,
  }
  this.updateScreenShake()
}

export function updateScreenShakeImpl(this: ClientWorldInternal): void {
  const sh = this._screenShake
  if (!sh.active) {
    // D2Client.dll 0x6FB3B003 -> 0x6FB3AD30(0): called unconditionally every inactive/expired frame
    // to drive the -6/frame decay of 0x1C4 until volume hits 0 (no-op when no shake loop is active).
    updateScreenShakeSound113c.call(this, 0, false)
    return
  }
  const dt = this._simTimeMs - sh.startMs
  const totalMs = sh.rampUpMs + sh.sustainMs + sh.rampDownMs
  // 1.13c UpdateScreenShake (0x6FB3AFD0 -> 0x6FB3AFFF..0x6FB3B018): cmp ecx, eax; jbe -> ends when dt > totalMs,
  // zeroing visual shake and stepping quake loop sound toward 0 by -6/frame via 0x6FB3AD30(0).
  if (dt < 0 || dt > totalMs) {
    this._screenShake = {
      active: false,
      startMs: 0,
      rampUpMs: 0,
      sustainMs: 0,
      rampDownMs: 0,
      amplitude: 0,
      offsetX: 0,
      offsetY: 0,
    }
    updateScreenShakeSound113c.call(this, 0, false)
    return
  }
  let amp = 0
  if (dt < sh.rampUpMs && sh.rampUpMs > 0) {
    amp = Math.trunc((sh.amplitude * dt) / sh.rampUpMs)
  } else if (dt < sh.rampUpMs + sh.sustainMs) {
    amp = sh.amplitude
  } else if (sh.rampDownMs > 0) {
    const remDown = sh.rampDownMs - (dt - sh.rampUpMs - sh.sustainMs)
    amp = Math.trunc((sh.amplitude * remDown) / sh.rampDownMs)
  }
  if (amp > 0) {
    // 1.13c 0x6FB3B065..0x6FB3B088: draws RAND(2*amp) - amp twice from the local player unit seed (unit+0x20, #1721).
    const selfPlayer = this.selfId ? this.getUnit('player', this.selfId) : undefined
    const shakeSeed = selfPlayer?.seed ?? this._questFxSeed
    const offsetX = d2Rand(shakeSeed, 2 * amp) - amp
    const offsetY = d2Rand(shakeSeed, 2 * amp) - amp
    this._screenShake = { ...sh, offsetX, offsetY }
  } else {
    this._screenShake = { ...sh, offsetX: 0, offsetY: 0 }
  }
  // D2Client.dll 0x6FB3B0A7..0x6FB3B0AE: passes raw amp (ebx, including 0 during ramp-up) to 0x6FB3AD30.
  updateScreenShakeSound113c.call(this, amp)
}

export function spawnDenOfEvilLightsInRoomImpl(
  this: ClientWorldInternal,
  roomSubX: number,
  roomSubY: number,
  roomSubW: number,
  roomSubH: number,
): ClientUnit[] {
  if (roomSubW <= 0 || roomSubH <= 0) return []
  const row287 = QUEST_FX_MISSILES_113C[287]!
  // D2Client.dll 0x6FB035C8..0x6FB03647: draws dx, dy from gpPlayer's LCG seed ([gpPlayer+0x20/+0x24],
  // multiplier 0x6AC690C5) twice per attempt; falls back to _questFxSeed when no local player unit exists.
  const selfPlayer = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
  const rngSeed = selfPlayer?.seed ?? this._questFxSeed
  const spawned: ClientUnit[] = []
  let attempts = 0
  while (spawned.length < 3 && attempts < 25) {
    attempts += 1
    const dx = d2Rand(rngSeed, roomSubW)
    const dy = d2Rand(rngSeed, roomSubH)
    const x = roomSubX + dx
    const y = roomSubY + dy
    // D2Client.dll 0x6FB03654..0x6FB03668 -> D2Common.#10482(room, x, y, 0x05): reject both wall (0x01)
    // and missile-blocking (0x04) tiles (e.g. pillars/low walls).
    if (this.checkCollisionMask0x6FD9C9D0(x, y, DEN_OF_EVIL_LIGHT_COLLISION_MASK_113C)) continue
    const missileSeed: D2Seed = {
      lo: d2Rand(this._questFxSeed, 0x7fffffff),
      hi: LIGHT_SEED_HI,
    }
    const dir64 = d2Rand(missileSeed, 64)
    const initialFrame = d2Rand(missileSeed, row287.animLen)
    const lightUnit = this.spawnMissileByKey('denofevillight', x, y, x, y, {
      classId: row287.id,
      ownerType: 'player',
      ownerId: this.selfId || 1,
      maxTicks: row287.range,
      loopAnim: true,
      direction: dir64,
      initialFrame,
      missileSeed,
    })
    lightUnit.vx = 0
    lightUnit.vy = 0
    spawned.push(lightUnit)
  }
  return spawned
}

export function spawnCairnStonesControllerImpl(this: ClientWorldInternal, stoneX: number, stoneY: number): ClientUnit {
  const row288 = QUEST_FX_MISSILES_113C[288]!
  const missileSeed: D2Seed = {
    lo: (Math.floor(stoneX) ^ 0x6ac690c5) >>> 0,
    hi: LIGHT_SEED_HI,
  }
  const ctrl = this.spawnMissileByKey('cairnstones', stoneX, stoneY, stoneX, stoneY, {
    classId: row288.id,
    ownerType: 'player',
    ownerId: this.selfId || 1,
    maxTicks: row288.range,
    loopAnim: true,
    missileSeed,
  })
  ctrl.vx = 0
  ctrl.vy = 0
  return ctrl
}

export function spawnDiabloAppearsControllerImpl(this: ClientWorldInternal, x: number, y: number): ClientUnit {
  const row372 = QUEST_FX_MISSILES_113C[372]!
  const ctrl = this.spawnMissileByKey('diablo appears', x, y, x, y, {
    classId: row372.id,
    ownerType: 'player',
    ownerId: this.selfId || 1,
    maxTicks: row372.range,
    loopAnim: false,
  })
  ctrl.vx = 0
  ctrl.vy = 0
  // D2Client.dll 0x6FB0343E..0x6FB03445: preload Diablo (MonStats 0xF3 = 243) art via 0x6FB1A0C0(0xF3, 1).
  this.requestMonsterPreload?.(DIABLO_MONSTER_CLASS_113C)
  return ctrl
}

export function spawnCompellingOrbMistImpl(this: ClientWorldInternal, orb: ClientUnit): ClientUnit {
  if (orb.unitType !== 'monster' || orb.classId !== COMPELLING_ORB_MONSTER_CLASS) {
    throw new Error(`spawnCompellingOrbMist: unit ${orb.key} is not MonStats 366 compellingorb`)
  }
  const x = Math.floor(orb.x)
  const y = Math.floor(orb.y)
  const finder = this._nearRoomObjectFinder
  let stairs: ClientUnit | null = null
  if (finder !== null) {
    stairs = finder(x, y, DURANCE_STAIRS_OBJECT_CLASS)
  } else {
    let bestDistSq = Number.POSITIVE_INFINITY
    for (const u of this._units.values()) {
      if (u.unitType !== 'object' || u.classId !== DURANCE_STAIRS_OBJECT_CLASS) continue
      const dx = u.x - x
      const dy = u.y - y
      const dSq = dx * dx + dy * dy
      if (dSq < bestDistSq) {
        bestDistSq = dSq
        stairs = u
      }
    }
  }
  // D2Client.dll 0x6FB030EB..0x6FB03103: Compelling Orb calls StartSongOverride(ebx=0, 0x124f=4687, 0, 0x15e=350, 0, 0, 0)
  // ONLY when Durance stairs object 0x182 (`stairs`) is non-null, before spawning missile 0x170 (`orbmist`).
  if (stairs !== null) {
    this.pushSoundRequest({
      stingerSoundId: ORB_MIST_SONG_SOUND,
      stingerDelayTicks: 0,
      stingerDurationTicks: ORB_MIST_SONG_DURATION_TICKS,
      resumeBlock: false,
    })
  }
  const target = orbMistTarget({ x, y }, stairs === null ? null : { x: Math.floor(stairs.x), y: Math.floor(stairs.y) })
  const row = ORB_MIST_MISSILE_ROWS.mist
  const mist = this.spawnMissileByKey(row.name, x, y, target.x, target.y, {
    classId: row.id,
    ownerType: 'monster',
    ownerId: orb.id,
    maxTicks: row.range,
    loopAnim: true,
    // UNVERIFIED: the initial unit seed of a client missile (unit+0x20) is not ported; the RAND steps are.
    missileSeed: { lo: d2Rand(this._questFxSeed, 0x7fffffff), hi: LIGHT_SEED_HI },
  })
  // D2Client.dll 0x6FB03200..0x6FB0320D: D2Common.#10637(mist, stairs.dwUnitId) writes pMissileData+0x28 (TargetX).
  if (stairs !== null && !mist.aborted && typeof stairs.id === 'number') {
    mist.cltCountdown = stairs.id
  }
  return mist
}

export function spawnHoradricStaffAtOrificeImpl(this: ClientWorldInternal, orifice: ClientUnit): ClientUnit {
  if (orifice.unitType !== 'object' || orifice.classId !== HORADRIC_ORIFICE_OBJECT_CLASS) {
    throw new Error(`spawnHoradricStaffAtOrifice: unit ${orifice.key} is not objects.txt 152 orifice`)
  }
  const row = HORADRIC_MISSILE_ROWS.staff
  // D2Client.dll 0x6FB03487..0x6FB0349E: StartSongOverride(ebx=1, 0x1252=4690, 0, 0x2d5=725, 0, 0, 0) before spawning missile 0x152.
  this.pushSoundRequest({
    stingerSoundId: HORADRIC_QUEST_MUSIC_SOUND,
    stingerDelayTicks: 0,
    stingerDurationTicks: HORADRIC_QUEST_MUSIC_DURATION_TICKS,
    resumeBlock: true,
  })
  const x = Math.floor(orifice.x)
  const y = Math.floor(orifice.y)
  const staff = this.spawnMissileByKey(row.name, x, y, x, y, {
    classId: row.id,
    ownerType: 'player',
    ownerId: this.selfId || 1,
    maxTicks: row.range,
    loopAnim: true,
    // UNVERIFIED: the initial unit seed of a client missile (unit+0x20) is not ported; the RAND steps are.
    missileSeed: { lo: d2Rand(this._questFxSeed, 0x7fffffff), hi: LIGHT_SEED_HI },
  })
  staff.vx = 0
  staff.vy = 0
  staff.traj3d = staffTraj3d()
  staff.altitude = staff.traj3d.z >> TRAJ_FIXED_SHIFT
  if (this.attachServerOverlay(orifice, HORADRIC_ORIFICE_OVERLAY) === undefined) {
    throw new Error('spawnHoradricStaffAtOrifice: Overlay.txt 181 light_jet was not created')
  }
  // D2Client.dll 0x6FB03531..0x6FB03538: preload Duriel (MonStats 0xD3 = 211) art via 0x6FB1A0C0(0xD3, 1).
  this.requestMonsterPreload?.(DURIEL_MONSTER_CLASS)
  return staff
}

export function spawnHoradricStaffChildImpl(this: ClientWorldInternal, spawn: HoradricStaffSpawn, staff: ClientUnit): ClientUnit {
  const owner = { ownerType: staff.ownerType, ownerId: staff.ownerId }
  switch (spawn.kind) {
    case 'light': {
      const row = HORADRIC_MISSILE_ROWS.light
      const unit = this.spawnMissileByKey(row.name, spawn.x, spawn.y, spawn.x, spawn.y, {
        classId: row.id,
        ...owner,
        maxTicks: spawn.frames, // #10558 / #10970
        direction: spawn.dir, // #10706
        loopAnim: true,
      })
      unit.vx = 0
      unit.vy = 0
      unit.fixedDirection = true
      return unit
    }
    case 'lightning': {
      const row = HORADRIC_MISSILE_ROWS.lightning
      const unit = this.spawnMissileByKey(row.name, spawn.x, spawn.y, spawn.targetX, spawn.targetY, {
        classId: row.id,
        ...owner,
        maxTicks: row.range,
        direction: spawn.dir,
      })
      unit.direction = spawn.dir // #10706 after create; #10520(path, 0) keeps it
      unit.fixedDirection = true
      unit.traj3d = lightningTraj3d()
      unit.altitude = unit.traj3d.z >> TRAJ_FIXED_SHIFT
      return unit
    }
    case 'dust': {
      const row = HORADRIC_MISSILE_ROWS.dust
      const unit = this.spawnMissileByKey(row.name, spawn.x, spawn.y, spawn.targetX, spawn.targetY, {
        classId: row.id,
        ...owner,
        maxTicks: row.range,
      })
      unit.animSpeed = spawn.animSpeed // #10441(unit, 0x40)
      return unit
    }
  }
}

export function spawnCairnSkyBoltImpl(this: ClientWorldInternal, x: number, y: number, parent: ClientUnit): ClientUnit {
  const row384 = QUEST_FX_MISSILES_113C[384]!
  // 1.13c 0x6FB628E0 (cairn stones bolt init): flags = 0x2003 (random direction),
  // traj z = CltParam1 << 11, vz = -(CltParam2 << 11), Range/remaining = trunc(CltParam1 / CltParam2).
  const descentTicks = Math.max(1, Math.trunc(row384.cltParam1 / Math.max(1, row384.cltParam2)))
  const bolt = this.spawnMissileByKey('cairn stones bolt', x, y, x, y, {
    classId: row384.id,
    ownerType: parent.ownerType,
    ownerId: parent.ownerId,
    maxTicks: descentTicks,
    altitude: row384.cltParam1,
    verticalDescentPerTick: row384.cltParam2,
    loopAnim: true,
    randomDirection: true,
    expandSubMissiles: false,
  })
  bolt.vx = 0
  bolt.vy = 0
  bolt.traj3d = {
    z: row384.cltParam1 << 11,
    vz: -(row384.cltParam2 << 11),
    az: 0,
    targetZ: 0,
    rising: false,
    stopped: false,
  }
  return bolt
}

/**
 * 0x6fb03220 (special quest event 14) once the forge is found: song override 0x1251, PlaySound(0x23, forge) and
 * client missile 373 `hfcontrol` at the forge with TargetX = forge id, TargetY = 0.
 */
export function spawnHellforgeShowAtForgeImpl(this: ClientWorldInternal, forge: ClientUnit): ClientUnit {
  if (forge.unitType !== 'object' || forge.classId !== HELLFORGE_OBJECT_CLASS) {
    throw new Error(`spawnHellforgeShowAtForge: unit ${forge.key} is not objects.txt 376 Hellforge`)
  }
  // D2Client.dll 0x6FB0324F..0x6FB03263: StartSongOverride(ebx=0, 0x1251=4689, 0, 0x15e=350, 0, 0, 0).
  this.pushSoundRequest({
    stingerSoundId: HELLFORGE_SONG_SOUND,
    stingerDelayTicks: 0,
    stingerDurationTicks: 350,
    resumeBlock: false,
  })
  this.pushSoundRequest({ soundId: HELLFORGE_SMASH_SOUND, unit: { unitType: forge.unitType, id: forge.id, x: forge.x, y: forge.y } })
  const x = Math.floor(forge.x)
  const y = Math.floor(forge.y)
  const ctl = this.spawnMissileByKey('hfcontrol', x, y, x, y, {
    classId: HF_CONTROL_MISSILE,
    ownerType: 'player',
    ownerId: this.selfId || 1,
  })
  ctl.vx = 0
  ctl.vy = 0
  ctl.cltCountdown = forge.id
  ctl.cltCountdownY = 0
  return ctl
}

/**
 * 0x6fb02c50 (special quest event 6) once the Tainted Sun altar (`Objects.txt` 149) is found:
 * spawns client missile 350 (`0x15e` `taintedsuncontrol`) at `(altarX, altarY)` and writes
 * `TargetY = altar.id` (`0x6fb02cec -> D2Common.#10019`), leaving `TargetX = 0` for the controller phase
 * written by `CltDo[33]` (`0x6fb6492a -> D2Common.#10637`).
 */
export function spawnTaintedSunShowAtAltarImpl(this: ClientWorldInternal, altar: ClientUnit): ClientUnit {
  if (altar.unitType !== 'object' || altar.classId !== TAINTED_SUN_ALTAR_OBJECT_CLASS) {
    throw new Error(`spawnTaintedSunShowAtAltar: unit ${altar.key} is not objects.txt 149 taintedsunaltar`)
  }
  const x = Math.floor(altar.x)
  const y = Math.floor(altar.y)
  const ctl = this.spawnMissileByKey('taintedsuncontrol', x, y, x, y, {
    classId: TAINTED_SUN_CONTROL_MISSILE,
    ownerType: 'player',
    ownerId: this.selfId || 1,
  })
  ctl.vx = 0
  ctl.vy = 0
  ctl.cltCountdown = 0
  ctl.cltCountdownY = altar.id
  return ctl
}

/**
 * 0x6fb02b70 (special quest event 16) once Frozen Anya (`Objects.txt` 460 or dynamic 558, #2020) is found:
 * spawns client missile 528 (`0x210` `anya center`) at `(anyaX, anyaY)` with
 * `TargetX = anya.id`, `TargetY = 25` (`0x19`, `0x6fb02bcd`).
 */
export function spawnAnyaRescueShowAtAnyaImpl(this: ClientWorldInternal, anya: ClientUnit): ClientUnit {
  if (
    anya.unitType !== 'object' ||
    (anya.classId !== FROZEN_ANYA_OBJECT_CLASS && anya.classId !== FROZEN_ANYA_INTERACT_OBJECT_CLASS)
  ) {
    throw new Error(`spawnAnyaRescueShowAtAnya: unit ${anya.key} is not objects.txt 460/558 FrozenAnya`)
  }
  const x = Math.floor(anya.x)
  const y = Math.floor(anya.y)
  const ctl = this.spawnMissileByKey('anya center', x, y, x, y, {
    classId: ANYA_CENTER_MISSILE,
    ownerType: 'player',
    ownerId: this.selfId || 1,
  })
  ctl.vx = 0
  ctl.vy = 0
  ctl.cltCountdown = anya.id
  ctl.cltCountdownY = ANYA_INITIAL_TARGET_Y
  return ctl
}
