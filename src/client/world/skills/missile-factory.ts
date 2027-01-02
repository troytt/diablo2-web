/**
 * Client missile spawning, overlay attachment, and ranged/cast-delay helpers.
 */
import { getMissileSoundEntry113c } from '../../../common/audio/skill-sounds-113c.ts'
import { OVERLAY_TXT_ROWS } from '../../../common/data/overlay-txt-rows.ts'
import {
  PATH_ComputePathBlessedHammer_6FDB6920,
  PATH_ComputePathChargedBolt_6FDB6AA0,
} from '../../../common/path/index.ts'
import { type D2SeedStrc, SEED_InitLowSeed, SEED_RollLimitedRandomNumber } from '../../../common/rng/d2-rng.ts'
import { calculatePierceStats } from '../../../common/skills/amazon-passive.ts'
import { cltDo25RingEntries113c } from '../../../common/skills/cltdo25-ring-113c.ts'
import {
  missileCltColsByName113c,
  type MissileCltColsRow113c,
} from '../../../common/skills/missile-clt-cols-113c.ts'
import { CANONICAL_113C_MISSILES, getMissileTxtData } from '../../../common/skills/missiles-data.ts'
import { resolveSkillSequenceFrame } from '../../../common/skills/skill-anim-modes.ts'
import { computeActionFrameTicks, getCharAnimClip113c } from '../../../common/units/char-anim-speed.ts'
import { dir64FromPoints } from '../../../common/units/direction.ts'
import {
  computeOverlayYOffset113c,
  hasMonStats2Flag,
  MONSTATS2_FLAGINDEX,
} from '../../../common/units/monstats2-flags.ts'
import { resolveEffectiveUnitGfx113c } from '../../../common/units/unit-transform-mode-113c.ts'
import { reportMissingArt } from '../../config/missing-art.ts'
import { fogCos, fogSin } from '../../weather/fog-sin-table.ts'
import { removeUnitOverlay113c } from '../bone-armor-overlays-113c.ts'
import { ClientUnit, type ClientUnitOverlay } from '../client-unit.ts'
import { LOB_DEFAULT_AZ, lobFrames, lobTraj3d } from '../missile-lob-113c.ts'
import { stepTraj3dZ } from '../quest-fx-horadric-113c.ts'
import { d2OctagonalDistance0x6FDCF5E0 } from '../skill-active-states-113c.ts'
import { computeSinuousPath0x6FAF0200, resolveBowArrowModifier0x6FDA0D40 } from '../skill-targeting-113c.ts'
import {
  type ClientWorldInternal,
  CROSSBOW_ITEM_CODES,
  getMissileCollideType113c,
  OVERLAY_INDICES_NOT_REPLACED,
  type SpawnMissileOptions,
} from '../world-skill-state-tables.ts'
import { resolvePlayerWeaponClassForUnit113c } from './world-sound-emitter.ts'

/** Soft cap for evicting oldest purely decorative/trail client missiles during extreme combat bursts. */
export const MAX_CLIENT_MISSILES_SOFT_CAP = 512

/** Shared lightweight marker returned when `0x6FB630F0` aborts creation (`|dx| >= 100 || |dy| >= 100`). */
const ABORTED_MISSILE_MARKER: ClientUnit = {
  unitType: 'missile',
  id: -1,
  key: 'missile:-1',
  classId: 0,
  name: '',
  x: 0,
  y: 0,
  mode: 1,
  aborted: true,
  missileKey: '',
  seed: { lo: 1, hi: 666 },
  overlays: [],
} as unknown as ClientUnit

function isDecorativeTrailMissile113c(
  collideType: number,
  cltRow: MissileCltColsRow113c | undefined,
  rawRow: (typeof CANONICAL_113C_MISSILES)[string] | undefined,
  explosionMissile: string,
  emitterKind: ClientUnit['emitterKind'],
): boolean {
  if (collideType !== 0) return false
  if (emitterKind !== undefined || explosionMissile.length > 0) return false
  if (rawRow?.alwaysExplode || rawRow?.cltSubMissile1 || rawRow?.cltHitSubMissile1) return false
  const doFunc = cltRow?.pCltDoFunc ?? 1
  const hitFunc = cltRow?.pCltHitFunc ?? 0
  return (doFunc === 0 || doFunc === 1) && hitFunc === 0
}

const OVERLAY_TXT_ROW_BY_NAME: ReadonlyMap<string, { readonly index: number; readonly row: (typeof OVERLAY_TXT_ROWS)[number] }> = new Map(
  OVERLAY_TXT_ROWS.map((row, index) => [row.name.trim().toLowerCase(), { index, row }]),
)

export function attachUnitOverlayImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  overlayToken: string,
  loop = false,
  opts?: {
    readonly startFrameJitter?: number | undefined
    readonly animRateJitter?: number | undefined
  },
): ClientUnitOverlay {
  const cleanToken = overlayToken.trim().toLowerCase()
  const matched = OVERLAY_TXT_ROW_BY_NAME.get(cleanToken)
  if (matched === undefined) {
    reportMissingArt(
      'overlay',
      cleanToken || overlayToken,
      `attachUnitOverlay: '${overlayToken}' is not a 1.13c Overlay.txt row`,
    )
    return undefined as unknown as ClientUnitOverlay
  }
  const { index: overlayIndex, row } = matched
  // D2Client.dll 0x6FB1B33C..0x6FB1B34A: skip expansion overlays (version >= 100) in Classic mode.
  const isExpansion = this.clientExpansion !== false && this.expansion !== false
  if (!isExpansion && (row.version ?? 0) >= 100) {
    return undefined as unknown as ClientUnitOverlay
  }
  const totalFrames = Math.max(1, row.frames)
  // D2Client.dll 0x6FB1B53E..0x6FB1B578: exclusive rand bounds [0, jitter - 1].
  const rateJitter =
    opts?.animRateJitter !== undefined && opts.animRateJitter > 0
      ? Math.floor(Math.random() * opts.animRateJitter)
      : 0
  const startFrame =
    opts?.startFrameJitter !== undefined && opts.startFrameJitter > 0
      ? Math.floor(Math.random() * Math.min(totalFrames, opts.startFrameJitter))
      : 0
  const animRate = Math.max(1, row.animRate + rateJitter)
  const maxTicks = Math.max(1, Math.ceil((totalFrames * 16) / animRate))
  // Overlay.txt `Trans` draw level passed through unclamped (0 none .. 5 modulate);
  // the drawable layer maps it via `overlayTransToBlendMode`.
  const blendMode = row.trans
  const entry: ClientUnitOverlay = {
    overlayId: this._nextOverlayId++,
    token: cleanToken,
    frame: startFrame,
    totalFrames,
    animRate,
    loop,
    blendMode,
    xOffset: row.xOffset,
    yOffset: computeOverlayYOffset113c(row, unit),
    preDraw: row.preDraw !== 0,
    startedAtMs: Date.now(),
    ageTicks: 0,
    maxTicks,
    lightRadius: row.radius,
    lightColor: [row.red, row.green, row.blue] as const,
    ...(row.loopWaitTime > 0 ? { loopWaitTime: row.loopWaitTime } : {}),
  }
  // D2Client.dll 0x6FB1B363..0x6FB1B38D: reject clientNoDraw (unit+0xc8 bit 18) and ALL MonStats2.NOOVLY monsters.
  if (
    unit.clientNoDraw !== true &&
    !(unit.unitType === 'monster' && hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOOVLY))
  ) {
    // D2Client.dll 0x6FB1B3AB..0x6FB1B3C5: remove first prior same-ID overlay except 0x8C..0x8E & 0x9E.
    if (!OVERLAY_INDICES_NOT_REPLACED.has(overlayIndex)) {
      removeUnitOverlay113c(unit, overlayIndex)
    }
    unit.overlays.push(entry)
  }
  return entry
}

export function attachServerOverlayImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  overlayIndex: number,
  opts?: {
    readonly startFrameJitter?: number | undefined
    readonly animRateJitter?: number | undefined
  },
): ClientUnitOverlay | undefined {
  const row = Number.isInteger(overlayIndex) ? OVERLAY_TXT_ROWS[overlayIndex] : undefined
  if (row === undefined) return undefined
  // D2Client.dll 0x6FB1B33C..0x6FB1B34A: skip expansion overlays (version >= 100) in Classic mode.
  const isExpansion = this.clientExpansion !== false && this.expansion !== false
  if (!isExpansion && (row.version ?? 0) >= 100) return undefined
  const token = row.name.trim().toLowerCase()
  if (unit.clientNoDraw === true) return undefined
  // D2Client.dll 0x6FB1B379..0x6FB1B38D: block ALL overlays on monsters with MonStats2.NOOVLY (bit 2).
  if (
    unit.unitType === 'monster' &&
    hasMonStats2Flag(unit.classId, MONSTATS2_FLAGINDEX.NOOVLY)
  ) {
    return undefined
  }
  // D2Client.dll 0x6FB1B3AB..0x6FB1B3C5: remove first prior same-ID overlay except 0x8C..0x8E & 0x9E (which stack!).
  if (!OVERLAY_INDICES_NOT_REPLACED.has(overlayIndex)) {
    removeUnitOverlay113c(unit, overlayIndex)
  }
  // D2Client.dll 0x6FB1B53E..0x6FB1B578: exclusive rand bounds [0, jitter - 1].
  const rateJitter =
    opts?.animRateJitter !== undefined && opts.animRateJitter > 0
      ? Math.floor(Math.random() * opts.animRateJitter)
      : 0
  const startFrame =
    opts?.startFrameJitter !== undefined && opts.startFrameJitter > 0
      ? Math.floor(Math.random() * Math.min(Math.max(1, row.frames), opts.startFrameJitter))
      : 0
  const animRate = row.animRate + rateJitter
  const entry: ClientUnitOverlay = {
    overlayId: this._nextOverlayId++,
    token,
    frame: startFrame,
    totalFrames: row.frames,
    animRate,
    loop: false,
    blendMode: row.trans,
    xOffset: row.xOffset,
    yOffset: computeOverlayYOffset113c(row, unit),
    preDraw: row.preDraw !== 0,
    startedAtMs: Date.now(),
    ageTicks: 0,
    maxTicks: animRate > 0 ? Math.ceil((row.frames * 16) / animRate) : Number.POSITIVE_INFINITY,
    lightRadius: row.radius,
    lightColor: [row.red, row.green, row.blue] as const,
    ...(row.loopWaitTime > 0 ? { loopWaitTime: row.loopWaitTime } : {}),
  }
  unit.overlays = [...unit.overlays, entry]
  return entry
}

/**
 * D2Client.dll 0x6FB50B30: 8-way facing offset table `(dir64 >> 3) & 7` used by `0x6FB63307..0x6FB63379`
 * when a moving missile's start and target coincide.
 */
const SAME_TILE_FACING_DX_0x6FB50B30: readonly number[] = [0, -1, -2, -1, 0, 1, 2, 1]

const SAME_TILE_FACING_DY_0x6FB50B30: readonly number[] = [2, 1, 0, -1, -2, -1, 0, 1]

export function spawnMissileByKeyImpl(
  this: ClientWorldInternal,
  missileKey: string,
  startX: number,
  startY: number,
  targetX: number,
  targetY: number,
  opts?: SpawnMissileOptions,
): ClientUnit {
  const cleanKey = missileKey.trim().toLowerCase()
  const data = getMissileTxtData(cleanKey)
  const canonical = CANONICAL_113C_MISSILES[cleanKey]
  const rawRow = canonical
  const classId = opts?.classId ?? canonical?.id ?? data.id ?? 0
  const id = opts?.id ?? this._nextMissileId++
  // D2Client 0x6fb63417..0x6fb63429 uses the create-struct level (`pParam+0x30`) as-is in
  // `Range + LevRange * level`; level 0 (e.g. S2C 0x73 @0x1E = 0) is not raised to 1 (#1655).
  const level = opts?.skillLevel ?? 1

  // Resolve owner unit early (used by SlowMissiles 0x6FB6323D, same-tile facing 0x6FB63307, pierce 0x6FB60A60, bow draw stop 0x6FB636E4).
  const ownerUnit: ClientUnit | undefined =
    opts?.ownerId !== undefined && opts?.ownerType !== undefined
      ? this.getUnit(opts.ownerType, opts.ownerId)
      : opts?.rawOwnerType !== undefined
        ? undefined
        : opts?.ownerId !== undefined
          ? this.getUnit('player', opts.ownerId)
          : opts?.ownerType === 'player'
            ? this.getUnit('player', this.selfId || 1)
            : undefined
  const isSelfOwner =
    ownerUnit?.unitType === 'player' && (ownerUnit.id === this.selfId || this.selfId === 0)

  // D2Client 0x6FB63208..0x6FB6322B: initial velocity = Vel + trunc(slvl * VelLev / 8) (NO MaxVel clamp!).
  // Flags & 0x10 (opts.rawVelocity): raw fixed-point velocity before *75/100 (no << 8).
  const velLev = data.velLev ?? 0
  let preSlowVel: number
  if (opts?.rawVelocity !== undefined && Number.isFinite(opts.rawVelocity)) {
    preSlowVel = Math.trunc(opts.rawVelocity)
  } else {
    let effVel = data.vel + Math.trunc((level * velLev) / 8)
    if (opts?.velocity !== undefined && Number.isFinite(opts.velocity)) {
      effVel = opts.velocity
    }
    preSlowVel = effVel > 0 ? effVel << 8 : 0
  }

  // D2Client 0x6FB63233..0x6FB63289: SlowMissiles (state 0x57 = 87, stat 0xA1 = 161) applies to ANY owner
  // when Missiles.txt CanSlow (dwFlags bit 3) is set: scales velocity by nSlowPct/100 BEFORE *75/100,
  // and later extends range by range += trunc(range * 100 / nSlowPct) at 0x6FB63450..0x6FB6346B.
  let nSlowPct = 100
  const canSlow = rawRow?.canSlow ?? data.canSlow ?? false
  if (ownerUnit && canSlow && ownerUnit.states?.has(87)) {
    const state87Stats =
      ownerUnit.stats?.getStateStats(87) ??
      (isSelfOwner ? this._self.stats.getStateStats(87) : undefined)
    if (state87Stats !== undefined) {
      const entry161 = state87Stats.find((s: { readonly statId: number; readonly value: number }) => s.statId === 161)
      nSlowPct = entry161 ? entry161.value : 0
    } else {
      nSlowPct = 33
    }
    if (preSlowVel > 0 && nSlowPct !== 100) {
      preSlowVel = Math.trunc((preSlowVel * nSlowPct) / 100)
    }
  }
  const dwVelocity = preSlowVel > 0 ? Math.trunc((preSlowVel * 75) / 100) : 0
  const speedSubTilesPerTick = dwVelocity > 0 ? (16 * dwVelocity) / 65536 : 0

  let aimX = targetX
  let aimY = targetY
  // D2Client 0x6FB632ED..0x6FB633B6: for moving missiles (dwVelocity > 0), same-tile aim uses owner's
  // 8-way facing offset (0x6FB50B30), and |dx| >= 100 || |dy| >= 100 aborts creation (returns NULL).
  if (
    dwVelocity > 0 &&
    !(Math.hypot(targetX - startX, targetY - startY) <= 1e-5 && opts?.verticalDescentPerTick !== undefined && opts.verticalDescentPerTick > 0)
  ) {
    if (Math.hypot(aimX - startX, aimY - startY) <= 1e-5 && ownerUnit) {
      const dir8 = (ownerUnit.direction >> 3) & 7
      aimX = startX + SAME_TILE_FACING_DX_0x6FB50B30[dir8]!
      aimY = startY + SAME_TILE_FACING_DY_0x6FB50B30[dir8]!
    }
    const deltaIntX = Math.abs(Math.floor(aimX) - Math.floor(startX))
    const deltaIntY = Math.abs(Math.floor(aimY) - Math.floor(startY))
    if (deltaIntX >= 100 || deltaIntY >= 100) {
      return ABORTED_MISSILE_MARKER
    }
  }

  const dx = aimX - startX
  const dy = aimY - startY
  const dist = Math.hypot(dx, dy)
  const dir64 =
    opts?.direction !== undefined
      ? opts.direction & 0x3f
      : dir64FromPoints(
          startX,
          startY,
          aimX,
          aimY,
          ownerUnit && Number.isInteger(ownerUnit.direction) ? ownerUnit.direction & 0x3f : 0,
        )

  let vx = 0
  let vy = 0
  let missileDirX: number | undefined
  let missileDirY: number | undefined
  if (dist > 1e-5) {
    missileDirX = dx / dist
    missileDirY = dy / dist
  } else if (ownerUnit) {
    const dir8 = ((ownerUnit.direction ?? 0) >> 3) & 7
    const fdx = SAME_TILE_FACING_DX_0x6FB50B30[dir8]!
    const fdy = SAME_TILE_FACING_DY_0x6FB50B30[dir8]!
    const flen = Math.hypot(fdx, fdy) || 1
    missileDirX = fdx / flen
    missileDirY = fdy / flen
  } else if (opts?.direction !== undefined) {
    const dir8 = ((opts.direction & 0x3f) >> 3) & 7
    const fdx = SAME_TILE_FACING_DX_0x6FB50B30[dir8]!
    const fdy = SAME_TILE_FACING_DY_0x6FB50B30[dir8]!
    const flen = Math.hypot(fdx, fdy) || 1
    missileDirX = fdx / flen
    missileDirY = fdy / flen
  } else {
    // Server 0x6FC8F930 same-tile aim fallback without owner/direction: (+1, +1).
    missileDirX = Math.SQRT1_2
    missileDirY = Math.SQRT1_2
  }
  if (
    speedSubTilesPerTick > 0 &&
    !(dist <= 1e-5 && opts?.verticalDescentPerTick !== undefined && opts.verticalDescentPerTick > 0)
  ) {
    vx = missileDirX * speedSubTilesPerTick
    vy = missileDirY * speedSubTilesPerTick
  }

  const totalFrames = Math.max(1, data.animLen || 1)
  const animSpeed = Math.max(1, data.animSpeed || 16)
  const loopAnim = opts?.loopAnim ?? (data.loopAnim !== 0)
  // 1.13c D2Client.dll 0x6FB63408..0x6FB63488 (Issues #1091, #1132, #1514):
  // - If dwFlags & 0x8000 (opts.maxTicks): range = opts.maxTicks
  // - Else:
  //   range = data.range + level * data.levRange
  //   if (dwFlags & 0x08 && row.subLoop): range += (subStop - subStart) * opts.subLoopCount
  //   if (nSlowPct != 0 && nSlowPct != 100): range += trunc(range * 100 / nSlowPct) (0x6FB63450..0x6FB6346B)
  // - If dwFlags & 0x200 (opts.startFrameOffset): range -= opts.startFrameOffset
  let computedRange: number
  if (opts?.maxTicks !== undefined) {
    computedRange = opts.maxTicks
  } else {
    computedRange = data.range + level * (data.levRange ?? 0)
    if (
      opts?.subLoopCount !== undefined &&
      opts.subLoopCount !== 0 &&
      rawRow?.subLoop &&
      (opts.missileCreateFlags === undefined || (opts.missileCreateFlags & 0x08) !== 0)
    ) {
      const subSpan = (rawRow.subStop ?? 0) - (rawRow.subStart ?? 0)
      computedRange += subSpan * opts.subLoopCount
    }
    const effRangeSlowPct =
      opts?.rangePct !== undefined && opts.rangePct !== 0 ? opts.rangePct : nSlowPct
    if (effRangeSlowPct !== 0 && effRangeSlowPct !== 100) {
      computedRange += Math.trunc((computedRange * 100) / effRangeSlowPct)
    }
  }
  if (opts?.startFrameOffset !== undefined && opts.startFrameOffset !== 0) {
    computedRange -= opts.startFrameOffset
  }
  const maxTicks = Math.max(1, computedRange)

  const unit = new ClientUnit({
    unitType: 'missile',
    id,
    classId,
    name: cleanKey,
    x: startX,
    y: startY,
    mode: 1,
    direction: dir64,
    ownerType: opts?.ownerType,
    ownerId: opts?.ownerId,
  })
  unit.missileKey = cleanKey
  const cltRow = missileCltColsByName113c(cleanKey)
  const cachedCollideType = cltRow !== undefined ? cltRow.collideType : getMissileCollideType113c(cleanKey)
  unit.cachedMissileRowsKey = cleanKey
  unit.cachedStepMissileRow = canonical
  unit.cachedCltMissileRow = cltRow
  unit.cachedMissileCollideType = cachedCollideType
  unit.rawOwnerType = opts?.rawOwnerType
  unit.missileCreateFlags = opts?.missileCreateFlags
  unit.targetX = aimX
  unit.targetY = aimY
  if (opts?.targetUnit !== undefined) {
    unit.homingTarget = opts.targetUnit
    if (rawRow?.pCltHitFunc === 13) {
      unit.cltCountdown = 1
    }
  }
  unit.vx = vx
  unit.vy = vy
  unit.missileDirX = missileDirX
  unit.missileDirY = missileDirY
  unit.accel = data.accel ?? 0
  unit.dwVelocity = dwVelocity
  unit.dwMaxVelocity = (data.maxVel ?? 0) << 8
  unit.dwAccel = data.accel ?? 0
  unit.dwAccelCounter = 0
  if (opts?.fixedDirection === true) {
    unit.fixedDirection = true
  }
  unit.ageTicks = 0
  unit.maxTicks = maxTicks
  // 1.13c D2Client.dll 0x6FB6348D..0x6FB634A8 (#10837) & 0x6FB63527..0x6FB6353F (Issue #1511):
  // Activate is the minimum elapsed frame count before unit collision activates (unit.ageTicks >= cltActivateTicks).
  const activateVal = opts?.activateOverride ?? rawRow?.activate ?? data.activate ?? 0
  unit.cltActivateTicks = Math.max(0, activateVal)
  const initStepsVal = rawRow?.initSteps ?? data.initSteps ?? 0
  unit.initSteps = initStepsVal
  if (initStepsVal !== 0) {
    unit.clientInitStepsFlag = true
  }
  if (opts?.subLoopCount !== undefined) {
    unit.subLoops = opts.subLoopCount
  }
  unit.xoffset = rawRow?.xoffset ?? data.xoffset ?? 0
  unit.yoffset = rawRow?.yoffset ?? data.yoffset ?? 0
  unit.zoffset = rawRow?.zoffset ?? data.zoffset ?? 0
  const randStart = rawRow?.randStart ?? 0
  const rawInitFrame = opts?.initialFrame ?? opts?.startFrameOffset
  const initFrame =
    rawInitFrame !== undefined
      ? ((rawInitFrame % totalFrames) + totalFrames) % totalFrames
      : randStart > 0
        ? id % Math.min(totalFrames, randStart)
        : 0
  unit.initialFrame = rawInitFrame !== undefined || randStart > 0 ? initFrame : undefined
  unit.frame = initFrame
  unit.totalFrames = totalFrames
  unit.animSpeed = animSpeed
  unit.loopAnim = loopAnim
  unit.numDirections = data.numDirections || 1
  // Missiles.txt SubLoop / SubStart / SubStop (D2MissilesTxt +0x180/+0x181/+0x182, read by the D2Client missile
  // creator at 0x6FB63441). Every value comes from the row (Issue #1092); an empty SubStart cell is 0 in the
  // compiled table, which the canonical rows encode by omitting the field.
  if (rawRow?.subLoop && rawRow.subStop !== undefined) {
    unit.subLoop = Number(rawRow.subLoop)
    unit.subStart = rawRow.subStart ?? 0
    unit.subStop = rawRow.subStop
  }
  unit.explosionMissile = data.explosionMissile || ''
  unit.alwaysExplode = Boolean(rawRow?.alwaysExplode)
  // Lazily allocate hitUnitIds on piercing or first hit (avoids Set allocation for non-piercing missiles).
  unit.hitUnitIds = undefined
  unit.piercedTargets = undefined
  unit.altitude = opts?.altitude
  unit.verticalDescentPerTick = opts?.verticalDescentPerTick
  if (opts?.trajectoryFlags !== undefined) {
    unit.trajectoryFlags = opts.trajectoryFlags
  }
  unit.missileSeed = opts?.missileSeed ? { lo: opts.missileSeed.lo >>> 0, hi: opts.missileSeed.hi >>> 0 } : undefined
  const defaultLowSeed = (Math.imul(id, 0x9e3779b9) ^ Math.imul(this.frameCount + 1, 0x85ebca6b)) >>> 0
  SEED_InitLowSeed(unit.seed, opts?.missileSeed ? opts.missileSeed.lo >>> 0 : defaultLowSeed)
  if (opts?.missileSeed?.hi !== undefined) {
    unit.seed.hi = opts.missileSeed.hi >>> 0
  }
  // D2Client 0x6FB63570 (flags & 0x2000): random 64-way direction via unit.seed.
  if (opts?.randomDirection === true) {
    unit.direction = SEED_RollLimitedRandomNumber(unit.seed, 64) & 0x3f
  }
  // 1.13c lobbed missiles (0x6FB6359C flags & 0x400 distance-clamped range, 0x6FB635DC flags & 0x100 ballistic Z lob + dir lock):
  const isLobbedMissile113c =
    opts?.lob === true ||
    cleanKey === 'bomb in air' ||
    cleanKey === 'shock field in air' ||
    cleanKey === 'baal spawn monsters' ||
    opts?.sourceSkillId === 251 ||
    opts?.sourceSkillId === 286 ||
    cleanKey === 'pantherpotorange' ||
    cleanKey === 'pantherpotgreen' ||
    cleanKey === 'oilpotion' ||
    cleanKey === 'explosivepotion' ||
    cleanKey === 'fulminatingpotion' ||
    cleanKey === 'rancidgasepotion' ||
    cleanKey === 'chokinggaspoition' ||
    cleanKey === 'stranglinggaspotion'
  const shouldClampLobRange =
    opts?.lobClampRange !== false &&
    (opts?.lobClampRange === true || isLobbedMissile113c) &&
    opts?.maxTicks === undefined &&
    dwVelocity > 0
  if (shouldClampLobRange) {
    // 0x6FB6359C (flags & 0x400): uses D2Common.#10080 octagonal distance; clamps 0 -> 1 inside lobFrames.
    const lobDist = d2OctagonalDistance0x6FDCF5E0(startX, startY, aimX, aimY)
    const frames = lobFrames(lobDist, dwVelocity)
    unit.maxTicks = frames
    unit.vx = (aimX - startX) / frames
    unit.vy = (aimY - startY) / frames
  }
  if (isLobbedMissile113c && dwVelocity > 0) {
    const frames = unit.maxTicks
    const lobHeight = opts?.lobHeight !== undefined ? Math.max(0, opts.lobHeight) : 0x1e
    unit.alwaysExplode = true
    unit.traj3d = lobTraj3d(frames, lobHeight, opts?.lobAz ?? LOB_DEFAULT_AZ)
    // 0x6fb635f5: the create steps the new trajectory once (0x6fb77fb0).
    unit.altitude = stepTraj3dZ(unit.traj3d)
    // 0x6fb635fa..0x6fb63615: flag 0x100 sets direction = (tx + ty) & 0x3f and locks direction (#10520(path, 0)).
    if (opts?.direction === undefined) {
      unit.direction = (Math.floor(aimX) + Math.floor(aimY)) & 0x3f
    }
    unit.fixedDirection = true
  }
  // 1.13c Missiles.txt Pierce column (D2Client.dll 0x6FB6363C -> 0x6FB60A60):
  // Only Missiles.txt Pierce=1 rows can pierce (guidedarrow #86 has Pierce=0 in 1.13c!).
  // Reads stat 156 (item_pierce) + stat 166 (skill_pierce) without double-counting self stats;
  // owner stat 328 (0x148) is the RNG LOW SEED passed to SEED_InitLowSeed (0x6FB60AFC..0x6FB60B0F), NOT pierce%!
  // Remote players (0x6FB60AE6..0x6FB60AFA) force totalPiercePct = 100 (0x64) with lowSeed = 0 when stat156+stat166 > 0.
  const canPierce = Boolean(rawRow?.pierce)
  unit.canPierce = canPierce
  unit.pierceCount = 0
  if (typeof opts?.pierceRemaining === 'number') {
    const rem = canPierce ? Math.min(4, Math.max(0, Math.floor(opts.pierceRemaining))) : 0
    unit.pierceRemaining = rem
    unit.pierce = rem > 0
  } else if (opts?.pierce !== undefined) {
    unit.pierce = opts.pierce
  } else if (canPierce) {
    const pierceOwner =
      ownerUnit ??
      (opts?.rawOwnerType === undefined && opts?.ownerId === undefined && !opts?.ownerType
        ? this.getUnit('player', this.selfId || 1)
        : undefined)
    const isSelfPierceOwner =
      pierceOwner?.unitType === 'player' && (pierceOwner.id === this.selfId || this.selfId === 0)
    const ownerStat166 = pierceOwner?.stats?.get(166) ?? 0
    const ownerStat156 = pierceOwner?.stats?.get(156) ?? 0
    const selfStat166 = isSelfPierceOwner && ownerStat166 === 0 ? (this._self.stats.get(166) ?? 0) : 0
    const selfStat156 = isSelfPierceOwner && ownerStat156 === 0 ? (this._self.stats.get(156) ?? 0) : 0
    const statPierce = ownerStat166 + ownerStat156 + selfStat166 + selfStat156
    const ownerAny = pierceOwner as unknown as Record<string, unknown> | undefined
    const propSkillPierce = typeof ownerAny?.skill_pierce === 'number' ? ownerAny.skill_pierce : 0
    const propItemPierce = typeof ownerAny?.item_pierce === 'number' ? ownerAny.item_pierce : 0
    const propPiercePct =
      typeof ownerAny?.pierceChancePct === 'number'
        ? ownerAny.pierceChancePct
        : typeof ownerAny?.pierce === 'number'
          ? ownerAny.pierce
          : ownerAny?.pierce === true
            ? 100
            : 0
    let pierceSlvl = 0
    if (ownerAny?.skills instanceof Map) {
      pierceSlvl = Number(ownerAny.skills.get(33) ?? 0)
    } else if (ownerAny?.skills && typeof ownerAny.skills === 'object') {
      pierceSlvl = Number((ownerAny.skills as Record<number, unknown>)[33] ?? 0)
    }
    if (pierceSlvl <= 0 && pierceOwner) {
      pierceSlvl = (pierceOwner.stats.get(107, 33) ?? 0) + (pierceOwner.stats.get(97, 33) ?? 0)
    }
    if (pierceSlvl <= 0 && isSelfPierceOwner) {
      pierceSlvl = this._self.skills.get(33) ?? 0
    }
    const passivePiercePct =
      pierceSlvl > 0 && statPierce === 0 && propSkillPierce === 0
        ? calculatePierceStats(pierceSlvl, opts?.sourceSkillId).chancePct
        : 0
    const rawPierceTotal = statPierce + propSkillPierce + propItemPierce + propPiercePct + passivePiercePct
    const isRemotePlayerOwner =
      pierceOwner !== undefined &&
      pierceOwner.unitType === 'player' &&
      this.selfId > 0 &&
      pierceOwner.id !== this.selfId
    const totalPiercePct =
      rawPierceTotal > 0
        ? isRemotePlayerOwner
          ? 100
          : Math.min(100, rawPierceTotal)
        : 0
    let nPierce = 0
    if (totalPiercePct > 0) {
      // 0x6FB60AE6..0x6FB60B46: local player/monster seeds pierce LCG from owner base stat 0x148 (328);
      // unconditionally call SEED_InitLowSeed even when base stat 328 is 0 (matching D2Game:0x6FC8F660).
      const pierceSeed: D2SeedStrc = { lo: 0, hi: 666 }
      const rawOwnerSeed328 = isRemotePlayerOwner
        ? 0
        : (pierceOwner?.stats.getBase(328) ??
          (isSelfPierceOwner ? (this._self.stats.getBase(328) ?? 0) : 0))
      SEED_InitLowSeed(pierceSeed, rawOwnerSeed328 >>> 0)
      for (let i = 0; i < 4; i++) {
        if (SEED_RollLimitedRandomNumber(pierceSeed, 100) >= totalPiercePct) break
        nPierce++
      }
    }
    unit.pierceRemaining = nPierce
    unit.pierce = nPierce > 0
  } else {
    unit.pierceRemaining = 0
    unit.pierce = false
  }
  if (unit.canPierce || unit.pierce) {
    unit.hitUnitIds = new Set<number>()
    unit.piercedTargets = unit.hitUnitIds
  }
  unit.originX = opts?.originX ?? startX
  unit.originY = opts?.originY ?? startY
  unit.jitterIndex = opts?.jitterIndex
  unit.emitterKind = opts?.emitterKind ?? (cleanKey === 'frozenorb' ? 'frozenorb' : undefined)
  unit.startedAtMs = this._clockMs ?? (this._timeMs > 0 ? this._timeMs : Date.now())
  unit.startedAtTick = this.frameCount
  unit.sourceSkillId = opts?.sourceSkillId
  unit.skillLevel = level
  if (opts?.noLight === true) unit.missileNoLight = true

  if (opts?.sinuousSeed !== undefined) {
    // 1.13c D2Client.dll 0x6FAF0200 (`#280 Royal Strike` tier 2 `royalstrikechainlightning`):
    // clamps range >= 78 to 77 and populates sinuous zigzag waypoints (`0x6FB86500`/`0x6FB864E0`, flip every 15 steps).
    if (unit.maxTicks > 0x4d) {
      unit.maxTicks = 0x4d
    }
    const waypoints = computeSinuousPath0x6FAF0200(
      startX,
      startY,
      aimX,
      aimY,
      unit.maxTicks,
      opts.sinuousSeed,
    )
    unit.pathWaypoints = waypoints
    unit.pathWaypointIndex = 0
    if (waypoints.length > 0 && speedSubTilesPerTick > 0) {
      const wp0 = waypoints[0]!
      const wpDx = wp0.x - startX
      const wpDy = wp0.y - startY
      const wpDist = Math.hypot(wpDx, wpDy)
      if (wpDist > 1e-5) {
        unit.vx = (wpDx / wpDist) * speedSubTilesPerTick
        unit.vy = (wpDy / wpDist) * speedSubTilesPerTick
        unit.direction = dir64FromPoints(startX, startY, wp0.x, wp0.y, unit.direction)
      }
    }
  } else if (opts?.blessedHammerPath === true) {
    // 1.13c D2Common.#10647(pPath, 0x0E) + #10334 -> PATH_ComputePathBlessedHammer (0x6FDB6920):
    // 77-waypoint cursor-independent outward spiral using exact Fog.dll #10083/#10084 LUT.
    unit.pathType = 0x0e
    const waypoints = PATH_ComputePathBlessedHammer_6FDB6920(startX, startY, fogCos, fogSin)
    unit.pathWaypoints = waypoints
    unit.pathWaypointIndex = 0
    if (waypoints.length > 0 && speedSubTilesPerTick > 0) {
      const wp0 = waypoints[0]!
      const wpDx = wp0.x - startX
      const wpDy = wp0.y - startY
      const wpDist = Math.hypot(wpDx, wpDy)
      if (wpDist > 1e-5) {
        unit.vx = (wpDx / wpDist) * speedSubTilesPerTick
        unit.vy = (wpDy / wpDist) * speedSubTilesPerTick
        if (!unit.fixedDirection) {
          unit.direction = dir64FromPoints(startX, startY, wp0.x, wp0.y, unit.direction)
        }
      }
    }
  } else if (
    opts?.skipChargedBoltPath !== true &&
    (cleanKey === 'chargedbolt' ||
      cleanKey === 'chargedstrikebolt' ||
      cleanKey === 'clawsofthunderbolt' ||
      cleanKey === 'sentrychargedbolt' ||
      cleanKey === 'imp charged bolt' ||
      cleanKey === 'lightunique' ||
      cleanKey === 'buglightning' ||
      cleanKey === 'diabwallmaker' ||
      cleanKey === 'catapultchargedballbolt' ||
      cleanKey === 'radamentholybolt' ||
      cleanKey === 'vines' ||
      ((cleanKey === 'lightjavalinexplosion' ||
        cleanKey === 'advlightjavexplode' ||
        cleanKey === 'firestormmaker' ||
        cleanKey === 'twister' ||
        cleanKey === 'tornado') &&
        (opts?.jitterIndex !== undefined || opts?.chargedBoltSeed !== undefined)))
  ) {
    // 1.13c SKILLS_InitChargedBolt (0x6FC61F50), SKILLS_CltInitChargedBolt (0x6FB23B60, 0x4D cap),
    // CltHit46 init callback (0x6FB60290, 0xFF cap), & SKILLS_CltInitDiabWallMaker (0x6FB06D00):
    // 0x6FB23B74..0x6FB23B87 clamps BOTH remaining and total frames unconditionally to 0x4D (77) when >= 0x4E (78);
    // 0x6FB23B90..0x6FB23B9C seeds lowSeed = D2Common.#10983(pPath) (uint16 targetX after 0x6FB50B30) + nInitArg, hiSeed = 0x29A.
    const maxCbSteps =
      opts?.chargedBoltMaxSteps ?? (cleanKey === 'catapultchargedballbolt' ? 0xff : 0x4d)
    if (unit.maxTicks > maxCbSteps) {
      unit.maxTicks = maxCbSteps
    }
    const nInitArg = opts?.jitterIndex ?? 0
    const lowSeed =
      opts?.chargedBoltSeed !== undefined
        ? opts.chargedBoltSeed >>> 0
        : (((Math.floor(aimX) & 0xffff) + nInitArg) >>> 0)
    let useChargedBoltPath = true
    let pathLowSeed = lowSeed
    let pathHighSeed = 0x29a
    if (cleanKey === 'diabwallmaker') {
      // 1.13c SKILLS_CltInitDiabWallMaker (0x6FB06D00):
      // Seeds missile RNG from targetX + jitterIndex (hi = 666), then rolls RAND(100):
      // < 20 (20%): SKIPS PATHTYPE_CHARGEDBOLT (straight-line missile);
      // >= 20 (80%): uses PATHTYPE_CHARGEDBOLT with post-roll RNG state.
      const wallSeed: D2SeedStrc = { lo: 0, hi: 666 }
      SEED_InitLowSeed(wallSeed, lowSeed)
      const roll = SEED_RollLimitedRandomNumber(wallSeed, 100)
      if (roll < 20) {
        useChargedBoltPath = false
      } else {
        pathLowSeed = wallSeed.lo
        pathHighSeed = wallSeed.hi
      }
    }
    if (useChargedBoltPath) {
      unit.pathType = 0x0a
      const waypoints = PATH_ComputePathChargedBolt_6FDB6AA0(
        startX,
        startY,
        aimX,
        aimY,
        Math.min(unit.maxTicks, maxCbSteps),
        pathLowSeed,
        pathHighSeed,
      )
      unit.pathWaypoints = waypoints
      unit.pathWaypointIndex = 0
      if (waypoints.length > 0 && speedSubTilesPerTick > 0) {
        const wp0 = waypoints[0]!
        const wpDx = wp0.x - startX
        const wpDy = wp0.y - startY
        const wpDist = Math.hypot(wpDx, wpDy)
        if (wpDist > 1e-5) {
          unit.vx = (wpDx / wpDist) * speedSubTilesPerTick
          unit.vy = (wpDy / wpDist) * speedSubTilesPerTick
          if (!unit.fixedDirection) {
            unit.direction = dir64FromPoints(startX, startY, wp0.x, wp0.y, unit.direction)
          }
        }
      }
    }
  }

  if (
    this._units.missileCount >= MAX_CLIENT_MISSILES_SOFT_CAP &&
    isDecorativeTrailMissile113c(
      cachedCollideType,
      cltRow,
      rawRow,
      unit.explosionMissile,
      unit.emitterKind,
    )
  ) {
    for (const existing of this._units.values()) {
      if (
        existing.unitType === 'missile' &&
        (existing as { _isDecorativeTrailMissile?: boolean })._isDecorativeTrailMissile === true
      ) {
        this._units.delete(existing.key)
        break
      }
    }
  }
  if (
    isDecorativeTrailMissile113c(
      cachedCollideType,
      cltRow,
      rawRow,
      unit.explosionMissile,
      unit.emitterKind,
    )
  ) {
    ;(unit as { _isDecorativeTrailMissile?: boolean })._isDecorativeTrailMissile = true
  }
  this._units.set(unit.key, unit)

  // 1.13c D2Client.dll MISSMODE_CltDo09_MeteorCenter (0x6fb68f00):
  // meteorcenter (#101), vampiremeteorcenter (#133), and royalstrikemeteorcenter (#564) are stationary
  // AlwaysExplode=1 controllers; their CltSubMissile1 (`meteor`) and CltSubMissile2 (`meteortail`) are
  // spawned on elapsed === 0 inside `CltDo[9]` (`stepMissileUnitImpl`), covering both local cast and S2C 0x73.
  if (
    cleanKey === 'meteorcenter' ||
    cleanKey === 'vampiremeteorcenter' ||
    cleanKey === 'royalstrikemeteorcenter'
  ) {
    unit.vx = 0
    unit.vy = 0
    unit.alwaysExplode = true
  } else if (
    (cleanKey === 'meteor' ||
      cleanKey === 'vampiremeteor' ||
      cleanKey === 'royalstrikemeteor') &&
    opts?.expandSubMissiles !== false
  ) {
    const descentFrames = Math.max(1, unit.maxTicks - 1)
    const skyX = targetX - (15 * descentFrames) / 32
    const skyY = targetY
    const initAlt = opts?.altitude ?? 25 * descentFrames
    unit.originX = targetX
    unit.originY = targetY
    unit.x = skyX
    unit.y = skyY
    unit.altitude = initAlt
    unit.vx = 15 / 32
    unit.vy = 0
    unit.pierce = true
    unit.alwaysExplode = true
    const tailKey =
      cleanKey === 'royalstrikemeteor' ? 'royalstrikemeteortail' : 'meteortail'
    const tail = this.spawnMissileByKey(tailKey, skyX, skyY, targetX, targetY, {
      ownerType: opts?.ownerType,
      ownerId: opts?.ownerId,
      sourceSkillId: opts?.sourceSkillId ?? 56,
      skillLevel: level,
      maxTicks: unit.maxTicks,
      altitude: initAlt,
      originX: targetX,
      originY: targetY,
      pierce: true,
      expandSubMissiles: false,
    })
    tail.vx = 15 / 32
    tail.vy = 0
    tail.alwaysExplode = false
    tail.explosionMissile = ''
  }

  const spawnSoundEntry = getMissileSoundEntry113c(classId > 0 ? classId : cleanKey)
  this.emitMissileSpawnSound({
    missileId: classId > 0 ? classId : cleanKey,
    entityId: unit.id,
    x: unit.x,
    y: unit.y,
  })
  // D2Client.dll 0x6FB636E4..0x6FB63700: when TravelSound starts on a missile with an owner,
  // stop sound 0x13A (314 = `weapon_bow_draw_1`) on the owner unit.
  if (spawnSoundEntry && spawnSoundEntry.travelSound > 0 && ownerUnit) {
    this.pushSoundRequest({
      kind: 'unit-sound-stop',
      soundId: 0x13a,
      unitId: ownerUnit.id,
      unit: {
        unitType: ownerUnit.unitType,
        id: ownerUnit.id,
        x: ownerUnit.x,
        y: ownerUnit.y,
      },
      x: ownerUnit.x,
      y: ownerUnit.y,
    })
  }

  return unit
}

export function resolveRangedAttackMissileKey113c(
  world: ClientWorldInternal,
  caster: ClientUnit,
  _mode = caster.mode,
): 'magicarrow' | 'explodingarrow' | 'arrow' | 'bolt' | undefined {
  return resolveBowArrowModifier0x6FDA0D40(world, caster)?.missileKey
}

export function isCrossbowEquippedImpl(this: ClientWorldInternal, caster: ClientUnit): boolean {
  if (resolveRangedAttackMissileKey113c(this, caster) === 'bolt') {
    return true
  }
  if (caster.unitType === 'player') {
    const isSelf = caster.id === this.selfId || this.selfId === 0
    if (isSelf) {
      const eqWeapon =
        this._containers.equipmentBySlot.get(4) ?? this._containers.equipmentBySlot.get(5)
      if (eqWeapon) {
        const code = (eqWeapon.code ?? '').trim().toLowerCase()
        if (CROSSBOW_ITEM_CODES.has(code)) return true
      }
    }
    const activeEq = this.resolvePlayerActiveEquipment?.(caster.id, isSelf)
    if (activeEq) {
      for (const item of activeEq) {
        const code = (item.code ?? '').trim().toLowerCase()
        if (CROSSBOW_ITEM_CODES.has(code)) return true
      }
    }
    const casterAny = caster as unknown as Record<string, unknown>
    if (casterAny.isCrossbow === true) return true
    const weaponCode =
      casterAny.weaponCode ?? casterAny.equippedWeaponCode ?? caster.itemCode ?? caster.itemData?.code
    if (typeof weaponCode === 'string' && CROSSBOW_ITEM_CODES.has(weaponCode.trim().toLowerCase())) {
      return true
    }
    const weaponType = casterAny.equippedWeaponType ?? casterAny.weaponItemType
    if (
      typeof weaponType === 'string' &&
      (weaponType.toLowerCase() === 'crossbow' || weaponType.toLowerCase() === 'xbow')
    ) {
      return true
    }
  }
  return false
}

export function resolveCastActionFrameDelayMsImpl(
  this: ClientWorldInternal,
  unit: ClientUnit,
  mode: number,
  skillId: number,
  _seqNum: number,
  stepSpeed256: number,
  durationMs: number,
): number {
  if (unit.unitType !== 'player') return 0
  if (
    skillId === 159 ||
    skillId === 161 ||
    skillId === 162 ||
    skillId === 166 ||
    skillId === 167 ||
    skillId === 176 ||
    skillId === 180 ||
    skillId === 198 ||
    skillId === 206 ||
    skillId === 216 ||
    skillId === 284 ||
    skillId === 287 ||
    skillId === 288 ||
    skillId === 293 ||
    skillId === 294 ||
    skillId === 301 ||
    skillId === 303 ||
    skillId === 304 ||
    skillId === 305 ||
    skillId === 307 ||
    skillId === 314 ||
    skillId === 320 ||
    skillId === 325 ||
    skillId === 352
  ) {
    return 0
  }
  const step = stepSpeed256 > 0 ? stepSpeed256 : 256
  const isSelf = unit.id === this.selfId || this.selfId === 0
  const wclass = resolvePlayerWeaponClassForUnit113c(this, unit)
  if (mode === 18) {
    // SQ sequence clips (mode 18): walk the canonical SequenceTbls.cpp player sequence
    // with the unit's equipped weapon class and fire on the first event frame.
    const maxTicks = Math.max(1, Math.ceil(durationMs / 40))
    for (let ticks = 0; ticks <= maxTicks; ticks += 1) {
      const rec = resolveSkillSequenceFrame(skillId, wclass, ticks, step)
      if (rec && rec.event !== 0) return Math.min(durationMs, ticks * 40)
    }
    return 0
  }
  const eff = resolveEffectiveUnitGfx113c({
    unitType: 'player',
    classId: unit.classId,
    mode,
    hasState: (st) => unit.states.has(st) || (isSelf && this._self.states.has(st)),
  })
  const morphMonsterClassId = eff.transformed && eff.unitType === 'monster' ? eff.classId : undefined
  const clip = getCharAnimClip113c(unit.classId, mode, {
    weaponClass: wclass,
    morphMonsterClassId,
  })
  const actionFrame = clip?.actionFrame ?? 0
  if (!(actionFrame > 0)) return 0
  return Math.min(durationMs, computeActionFrameTicks(actionFrame, step) * 40)
}

/**
 * 0x6FB50DB0(0) / D2Game sub_6FD14170: 64 creates of `missileKey` from (centerX, centerY) toward the 64-entry
 * radius-30 offset table with an explicit velocity (param flag 4). `diabfire` (id 176) alternates param flag 0x4000,
 * so every second create has no light. Lifetime is the missile's own Range + LevRange*lvl.
 */
export function spawnCltDo25Ring113c(
  world: ClientWorldInternal,
  missileKey: string,
  centerX: number,
  centerY: number,
  velocity: number,
  opts: Pick<SpawnMissileOptions, 'ownerType' | 'ownerId' | 'sourceSkillId' | 'skillLevel'>,
): ClientUnit[] {
  const row = CANONICAL_113C_MISSILES[missileKey.trim().toLowerCase()]
  if (row === undefined) {
    return []
  }
  const out: ClientUnit[] = []
  for (const entry of cltDo25RingEntries113c(row.id)) {
    out.push(
      world.spawnMissileByKey(row.name, centerX, centerY, centerX + entry.dx, centerY + entry.dy, {
        ...opts,
        velocity,
        ...(entry.noLight ? { noLight: true } : {}),
      }),
    )
  }
  return out
}
