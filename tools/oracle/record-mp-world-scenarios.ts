/**
 * `MP-WORLD` (7 scenarios) — Act 1–5 Multiplayer Shared Quests, Hell 3P Immunity Breaking &
 * Death XP Penalty, and Cross-Act Waypoint/TP Restrictions.
 *
 * Consumed by `tools/oracle/record-mp-golden-scenarios.ts`.
 */

import type { LocalAreaBootstrapResolver } from '../../src/netproto/index.ts'
import type { PlayRecordingBundle113c } from '../../src/server-host/index.ts'
import {
  C2S_INV_PAGE_CUBE,
  C2S_INV_PAGE_INVENTORY,
  C2S_ORIFICE_SUBACTION_INSERT,
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_RELATION_BUTTON_HOSTILE,
  C2S_TRADE_BUTTON_CLOSE_CUBE,
  C2S_TRADE_BUTTON_TRANSMUTE_CUBE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  C2S_UNIT_TYPE_PLAYER,
  MISSILE_LOS_COLLIDE_MASK_113C,
  PLAYER_MOVE_COLLIDE_MASK_113C,
  chebyshevDist,
  distSq,
  encodeC2sClearPlayerIntro,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sStaffInOrifice,
  encodeC2sTradeButton,
  encodeInteractWithEntity,
  encodeNpcCancel,
  encodeNpcInit,
  encodeNpcMenuRequest,
  encodeNpcQuestMessage,
  encodePartyAction,
  encodePickupGroundItem,
  encodePickupInventoryToCursor,
  encodePlayerRelationship,
  encodeRequestQuestLog,
  encodeResurrectPlayer,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeRunToLocation,
  encodeUseBeltItem,
  encodeUseInventoryItem,
  hasClearLine,
  observeTrueTalRashaTombLevelId,
  readActLevels,
  readGeneratedLevelRooms,
  readLoadedCollisionGrid,
  readRoomLevelId,
  readUnitRoomPtr,
  readUnitStat,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPoint,
} from './bot/index.ts'
import {
  MultiClientBotDriver,
  listHostileMonstersInArea,
  loadOracleSave,
} from './multi-client-bot-driver.ts'

const DEFAULT_SEED = 12345

const SKILL_STATIC_FIELD = 42
const SKILL_FIRE_BALL = 47
const SKILL_CHAIN_LIGHTNING = 53
const SKILL_FROZEN_ORB = 64
const SKILL_LOWER_RESIST = 91
const SKILL_CONVICTION = 123

const STAT_FIRERESIST = 39

function formParty(driver: MultiClientBotDriver, leaderCid: number, memberCids: readonly number[]): void {
  const leaderId = driver.getPlayerUnitId(leaderCid)
  for (const mCid of memberCids) {
    const mId = driver.getPlayerUnitId(mCid)
    driver.sendC2s(leaderCid, encodePartyAction(C2S_PARTY_ACTION_INVITE, mId))
    driver.stepFrames(3)
    driver.sendC2s(mCid, encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, leaderId))
    driver.stepFrames(3)
  }
}

function observeFirstCorpseUnitId(driver: MultiClientBotDriver, cid: number): number {
  const m = driver.adapter.bridge.m
  const pPlayer = driver.getPlayerPtr(cid)
  if (pPlayer === 0) return 0
  const pInv = m.u32((pPlayer + 0x60) >>> 0) >>> 0
  if (pInv === 0) return 0
  const pCorpse = m.u32((pInv + 0x34) >>> 0) >>> 0
  if (pCorpse === 0) return 0
  return m.u32((pCorpse + 0x04) >>> 0) >>> 0
}

function readMonsterResist(driver: MultiClientBotDriver, monUnitId: number, statId: number): number {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let pMon = m.u32((pGame + 0x1320 + ((monUnitId & 0x7f) << 2)) >>> 0) >>> 0
  while (pMon !== 0 && (m.u32((pMon + 0x0c) >>> 0) >>> 0) !== (monUnitId >>> 0)) {
    pMon = m.u32((pMon + 0xe4) >>> 0) >>> 0
  }
  if (pMon === 0) return 0
  return readUnitStat(m, pMon, statId, 0) | 0
}

function walkToNpcAndTalk(
  driver: MultiClientBotDriver,
  cid: number,
  npcClassId: number,
  opts: {
    readonly scrollIds?: readonly number[]
    readonly menuOption?: number
    readonly itemGuid?: number
    readonly closeAfter?: boolean
    readonly fallbackPos?: ObservedPoint
    readonly maxFrames?: number
  } = {},
): boolean {
  const maxFrames = opts.maxFrames ?? 360
  const startFrame = driver.frame
  const areaId = driver.observePlayer(cid).areaId
  const findNpc = () =>
    driver
      .observeActiveUnits(cid)
      .npcs.find((n) => n.levelId === areaId && n.classId === npcClassId)

  let npc = findNpc()
  if (npc === undefined && opts.fallbackPos !== undefined) {
    driver.walkClientTo(cid, opts.fallbackPos.x, opts.fallbackPos.y, {
      arrivalRadius: 6,
      maxFrames: Math.min(200, maxFrames),
      stopWhen: () => findNpc() !== undefined,
    })
    npc = findNpc()
  }
  if (npc === undefined) {
    const rooms = readGeneratedLevelRooms(driver.view(cid), areaId)
    for (const r of rooms) {
      if (driver.frame - startFrame >= maxFrames) break
      driver.walkClientTo(cid, r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 8,
        maxFrames: Math.min(100, maxFrames - (driver.frame - startFrame)),
        stopWhen: () => findNpc() !== undefined,
      })
      npc = findNpc()
      if (npc !== undefined) break
    }
  }
  if (npc === undefined) return false

  let engaged = false
  let target = findNpc() ?? npc
  for (let pass = 0; pass < 4; pass++) {
    const cur = findNpc() ?? npc
    const p = driver.observePlayer(cid)
    if (chebyshevDist(p.x, p.y, cur.x, cur.y) > 3) {
      driver.walkClientTo(cid, cur.x, cur.y, {
        arrivalRadius: 3,
        maxFrames: Math.min(160, Math.max(24, maxFrames - (driver.frame - startFrame))),
      })
    }
    target = findNpc() ?? cur
    driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, target.unitId))
    for (let w = 0; w < 24; w++) {
      driver.stepFrame()
      const pAfter = driver.observePlayer(cid)
      if (pAfter.isInteracting && pAfter.interactUnitId === target.unitId) {
        engaged = true
        break
      }
    }
    if (engaged) break
  }
  if (!engaged) return false
  driver.sendC2s(cid, encodeNpcInit(target.unitId))
  driver.stepFrames(3)
  for (const scrollId of opts.scrollIds ?? []) {
    driver.sendC2s(cid, encodeNpcQuestMessage(target.unitId, scrollId))
    driver.stepFrames(4)
  }
  if (opts.menuOption !== undefined) {
    driver.sendC2s(cid, encodeNpcMenuRequest(opts.menuOption, target.unitId, opts.itemGuid ?? 0))
    driver.stepFrames(14)
  }
  if (opts.closeAfter !== false && driver.observePlayer(cid).areaId === areaId) {
    driver.sendC2s(cid, encodeNpcCancel(target.unitId))
    driver.stepFrames(3)
  }
  return true
}

function findObjectInArea(
  driver: MultiClientBotDriver,
  cid: number,
  areaId: number,
  predicate: (o: ObservedObject) => boolean,
  opts?: { readonly presetDefs?: readonly number[]; readonly maxFrames?: number },
): ObservedObject | null {
  const findNow = (): ObservedObject | undefined =>
    driver.observeActiveUnits(cid).objects.find((o) => o.levelId === areaId && predicate(o))
  let obj = findNow()
  if (obj !== undefined) return obj

  const maxFrames = opts?.maxFrames ?? 900
  const startFrame = driver.frame
  const visited = new Set<number>()
  const presetSet = opts?.presetDefs !== undefined ? new Set(opts.presetDefs) : null

  while (driver.frame - startFrame < maxFrames) {
    const plr = driver.observePlayer(cid)
    const rooms = readGeneratedLevelRooms(driver.view(cid), areaId).filter(
      (r) => !visited.has(r.roomExPtr),
    )
    if (rooms.length === 0) break
    rooms.sort((a, b) => {
      const aMatch = presetSet !== null && a.levelPresetId !== null && presetSet.has(a.levelPresetId) ? 0 : 1
      const bMatch = presetSet !== null && b.levelPresetId !== null && presetSet.has(b.levelPresetId) ? 0 : 1
      if (aMatch !== bMatch) return aMatch - bMatch
      const ax = a.subX + (a.subW >> 1)
      const ay = a.subY + (a.subH >> 1)
      const bx = b.subX + (b.subW >> 1)
      const by = b.subY + (b.subH >> 1)
      return distSq(plr.x, plr.y, ax, ay) - distSq(plr.x, plr.y, bx, by)
    })
    const nextRoom = rooms[0]!
    visited.add(nextRoom.roomExPtr)
    const isPriorityPreset =
      presetSet !== null && nextRoom.levelPresetId !== null && presetSet.has(nextRoom.levelPresetId)
    driver.walkClientTo(
      cid,
      nextRoom.subX + (nextRoom.subW >> 1),
      nextRoom.subY + (nextRoom.subH >> 1),
      {
        arrivalRadius: 6,
        maxFrames: Math.min(isPriorityPreset ? 600 : 200, maxFrames - (driver.frame - startFrame)),
        stopWhen: () => findNow() !== undefined,
      },
    )
    obj = findNow()
    if (obj !== undefined) return obj
  }
  return findNow() ?? null
}

/**
 * Read-only scan of `pGame + 0x1520` (`UNIT_OBJECT` hash buckets) to locate an already-spawned
 * portal object in `curArea` leading to `destAreaId` (zero memory writes, zero RNG, zero lazy alloc).
 */
function findSpawnedPortalInGame(
  driver: MultiClientBotDriver,
  curArea: number,
  destAreaId: number,
  portalClassId?: number,
  nearX?: number,
  nearY?: number,
): { readonly unitId: number; readonly x: number; readonly y: number } | null {
  const m = driver.adapter.bridge.m
  const pGame = driver.adapter.bridge.pGame
  let best: { readonly unitId: number; readonly x: number; readonly y: number } | null = null
  let bestDist = Infinity
  for (let b = 0; b < 128; b++) {
    let pObj = m.u32((pGame + 0x1520 + (b << 2)) >>> 0) >>> 0
    let guard = 0
    while (pObj !== 0 && guard++ < 512) {
      const cls = m.u32((pObj + 0x04) >>> 0) >>> 0
      const classOk =
        portalClassId !== undefined ? cls === portalClassId : cls === 59 || cls === 60
      if (classOk) {
        const pRoom = readUnitRoomPtr(m, pObj)
        const lvl = pRoom !== 0 ? readRoomLevelId(m, pRoom) : 0
        if (lvl === curArea) {
          const pObjData = m.u32((pObj + 0x14) >>> 0) >>> 0
          const portalDest = pObjData !== 0 ? m.u8((pObjData + 0x04) >>> 0) : 0
          if (portalDest === destAreaId || portalClassId !== undefined) {
            const pPath = m.u32((pObj + 0x2c) >>> 0) >>> 0
            if (pPath !== 0) {
              const x = m.u32((pPath + 0x0c) >>> 0) | 0
              const y = m.u32((pPath + 0x10) >>> 0) | 0
              const unitId = m.u32((pObj + 0x0c) >>> 0) >>> 0
              if (x > 0 && y > 0) {
                const d =
                  nearX !== undefined && nearY !== undefined ? distSq(nearX, nearY, x, y) : 0
                if (best === null || d < bestDist) {
                  best = { unitId, x, y }
                  bestDist = d
                }
              }
            }
          }
        }
      }
      pObj = m.u32((pObj + 0xe4) >>> 0) >>> 0
    }
  }
  return best
}

function castTownPortalWithRetry(driver: MultiClientBotDriver, cid: number): void {
  const offsets: readonly [number, number][] = [
    [0, 0],
    [4, 4],
    [-4, 4],
    [4, -4],
    [-4, -4],
  ]
  let lastErr: unknown = null
  for (let attempt = 0; attempt < offsets.length; attempt++) {
    if (attempt > 0) {
      const cur = driver.observePlayer(cid)
      const [dx, dy] = offsets[attempt]!
      driver.walkClientTo(cid, cur.x + dx, cur.y + dy, { arrivalRadius: 2, maxFrames: 40 })
      driver.stepFrames(8)
    }
    try {
      driver.castTownPortal(cid)
      return
    } catch (err) {
      lastErr = err
    }
  }
  const p = driver.observePlayer(cid)
  const tbk = driver.observeInventory(cid).find((i) => i.code.trim() === 'tbk')
  throw new Error(
    `castTownPortalWithRetry(cid=${cid}) failed (area=${p.areaId}@(${p.x},${p.y}) hp=${p.hp} mode=${p.animMode} hasTbk=${tbk !== undefined}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
  )
}

function enterPortalToArea(
  driver: MultiClientBotDriver,
  cid: number,
  destAreaId: number,
  opts?: { readonly portalClassId?: number; readonly maxFrames?: number },
): boolean {
  const pCur = driver.observePlayer(cid)
  const curArea = pCur.areaId
  if (curArea === destAreaId) return true
  const maxFrames = opts?.maxFrames ?? 500
  const spawned = findSpawnedPortalInGame(
    driver,
    curArea,
    destAreaId,
    opts?.portalClassId,
    pCur.x,
    pCur.y,
  )
  if (spawned !== null) {
    // Walk directly to the exact spawned portal coordinates (handling Kurast Docks bridge if in L75).
    if (curArea === 75 && driver.observePlayer(cid).y > 5110 && spawned.y < 5070) {
      driver.walkClientTo(cid, 5120, 5086, { arrivalRadius: 8, maxFrames: 200 })
    }
    driver.walkClientTo(cid, spawned.x, spawned.y, {
      arrivalRadius: opts?.portalClassId === 100 ? 1 : 2,
      maxFrames: Math.min(maxFrames, 450),
    })
    for (let i = 0; i < 6; i++) {
      if (driver.observePlayer(cid).areaId === destAreaId) return true
      driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, spawned.unitId))
      for (let s = 0; s < 18; s++) {
        driver.stepFrame()
        if (driver.observePlayer(cid).areaId === destAreaId) return true
      }
    }
    if (driver.observePlayer(cid).areaId === destAreaId) return true
  }
  const portal = findObjectInArea(
    driver,
    cid,
    curArea,
    (o) =>
      (opts?.portalClassId !== undefined ? o.classId === opts.portalClassId : o.isPortal) &&
      (o.portalDestLevelId === destAreaId || opts?.portalClassId !== undefined),
    { maxFrames },
  )
  if (portal === null) return false
  driver.walkClientTo(cid, portal.x, portal.y, { arrivalRadius: 3, maxFrames: 240 })
  for (let i = 0; i < 6; i++) {
    if (driver.observePlayer(cid).areaId === destAreaId) return true
    driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portal.unitId))
    driver.stepFrames(8)
  }
  return driver.observePlayer(cid).areaId === destAreaId
}

/**
 * BFS parent-tree maze & bridge navigator for complex multi-room U-bend dungeons (`L49` Sewers L3,
 * `L107 -> L108` River of Flame lava bridge, `L129 -> L130 -> L131` WSK2/WSK3).
 * Computes shortest paths across the loaded collision grid, drinks potions, clears blocking
 * monsters within 10 subtiles, opens closed doors, and avoids revisiting dead-end 16x16 buckets.
 */
function walkBfsClearingThreats(
  driver: MultiClientBotDriver,
  cid: number,
  target: ObservedPoint,
  opts: {
    readonly allowedLevelIds: readonly number[]
    readonly stopWhen: () => boolean
    readonly maxFrames: number
    readonly skillId?: number
    readonly skipCombat?: boolean
    readonly allowPoint?: (x: number, y: number) => boolean
  },
): boolean {
  const endFrame = driver.frame + Math.max(0, opts.maxFrames | 0)
  const allowedSet = new Set(opts.allowedLevelIds)
  const skillId = opts.skillId ?? SKILL_FIRE_BALL
  const visited = new Set<string>()
  const roomsByLevel = new Map<number, ReturnType<typeof readGeneratedLevelRooms>>()
  for (const lvl of opts.allowedLevelIds) {
    roomsByLevel.set(lvl, readGeneratedLevelRooms(driver.view(cid), lvl))
  }
  const isPlayableUnloaded = (x: number, y: number): boolean => {
    for (const rooms of roomsByLevel.values()) {
      for (const r of rooms) {
        if (x >= r.subX && x < r.subX + r.subW && y >= r.subY && y < r.subY + r.subH) {
          return r.levelPresetId !== 836
        }
      }
    }
    return false
  }
  const bKey = (x: number, y: number) => `${Math.floor(x / 16)},${Math.floor(y / 16)}`
  const dirs: readonly [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]

  while (driver.frame < endFrame) {
    if (opts.stopWhen()) return true
    const iterStartFrame = driver.frame
    const p = driver.observePlayer(cid)
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17 || !allowedSet.has(p.areaId)) {
      return opts.stopWhen()
    }
    visited.add(bKey(p.x, p.y))

    // Maintain HP/MP
    if (p.hp * 100 < p.maxHp * 70) {
      const inv = driver.observeInventory(cid)
      const pot = inv.find((it) => (it.isBelt || it.isInventory) && (it.code.startsWith('hp') || it.code === 'rvs' || it.code === 'rvl'))
      if (pot !== undefined) {
        driver.sendC2s(cid, pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, p.x, p.y))
        driver.stepFrames(5)
        continue
      }
    }
    const minWalkMana = skillId === SKILL_CHAIN_LIGHTNING ? 36 : 22
    if (p.mana < minWalkMana) {
      const inv = driver.observeInventory(cid)
      const pot = inv.find((it) => (it.isBelt || it.isInventory) && (it.code.startsWith('mp') || it.code === 'rvs' || it.code === 'rvl'))
      if (pot !== undefined) {
        driver.sendC2s(cid, pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, p.x, p.y))
        driver.stepFrames(5)
        continue
      }
    }

    // Open any nearby closed door & blast close threats blocking corridors
    const active = driver.observeActiveUnits(cid)
    const closedDoor = active.objects.find(
      (o) => o.levelId === p.areaId && o.isClosedDoor && chebyshevDist(p.x, p.y, o.x, o.y) <= 7,
    )
    if (closedDoor !== undefined) {
      if (chebyshevDist(p.x, p.y, closedDoor.x, closedDoor.y) > 3) {
        driver.walkClientTo(cid, closedDoor.x, closedDoor.y, { arrivalRadius: 2, maxFrames: 30 })
      }
      driver.sendC2s(cid, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, closedDoor.unitId))
      driver.stepFrames(5)
      continue
    }
    const isKillableThreat = (m: ObservedMonster): boolean =>
      m.isKillable && m.classId !== 543 && m.classId !== 545 && m.classId !== 559
    if (opts.skipCombat !== true) {
      const threat = listHostileMonstersInArea(driver, cid, p.areaId).find(
        (m) => isKillableThreat(m) && chebyshevDist(p.x, p.y, m.x, m.y) <= 9,
      )
      if (threat !== undefined) {
        const minMana =
          skillId === SKILL_FROZEN_ORB ? 32 : skillId === SKILL_CHAIN_LIGHTNING ? 24 : 14
        if (p.mana >= minMana) {
          driver.selectSkill(cid, 'right', skillId)
          driver.sendC2s(cid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
          driver.stepFrames(8)
        } else {
          driver.stepFrames(14)
        }
        continue
      }
    }

    // BFS over loaded walkable tiles
    const grid = readLoadedCollisionGrid(driver.view(cid))
    const qx: number[] = [p.x]
    const qy: number[] = [p.y]
    const qDist: number[] = [0]
    const qParent: number[] = [-1]
    const seen = new Set<number>([(p.x & 0xffff) | ((p.y & 0xffff) << 16)])
    let head = 0
    let bestTargetIdx = -1
    let bestTargetDistSq = Number.MAX_SAFE_INTEGER
    let bestFrontierIdx = -1
    let bestFrontierScore = Number.MAX_SAFE_INTEGER
    let bestUnvisitedIdx = -1
    let bestUnvisitedScore = Number.MAX_SAFE_INTEGER

    while (head < qx.length && head < 40000) {
      const cx = qx[head]!
      const cy = qy[head]!
      const cd = qDist[head]!
      let touchesUnloaded = false
      for (const [dx, dy] of dirs) {
        const nx = cx + dx
        const ny = cy + dy
        if (opts.allowPoint !== undefined && !opts.allowPoint(nx, ny)) continue
        const mask = grid.getMask(nx, ny)
        if (mask === null) {
          if (isPlayableUnloaded(nx, ny)) touchesUnloaded = true
          continue
        }
        if ((mask & PLAYER_MOVE_COLLIDE_MASK_113C) !== 0) continue
        const nLvl = grid.getLevelIdAt(nx, ny)
        if (nLvl === null || !allowedSet.has(nLvl)) continue
        const k = (nx & 0xffff) | ((ny & 0xffff) << 16)
        if (seen.has(k)) continue
        seen.add(k)
        qx.push(nx)
        qy.push(ny)
        qDist.push(cd + 1)
        qParent.push(head)
      }
      const dSqT = distSq(cx, cy, target.x, target.y)
      if (dSqT < bestTargetDistSq) {
        bestTargetDistSq = dSqT
        bestTargetIdx = head
      }
      if (head > 0) {
        const bk = bKey(cx, cy)
        if (!visited.has(bk)) {
          const score = Math.sqrt(dSqT) + cd * 0.08
          if (touchesUnloaded) {
            if (score < bestFrontierScore) {
              bestFrontierScore = score
              bestFrontierIdx = head
            }
          } else if (score < bestUnvisitedScore) {
            bestUnvisitedScore = score
            bestUnvisitedIdx = head
          }
        }
      }
      head++
    }

    const curDistToTarget = Math.sqrt(distSq(p.x, p.y, target.x, target.y))
    const bestTargetDist = Math.sqrt(bestTargetDistSq)
    const bestFrontierTargetDist =
      bestFrontierIdx !== -1
        ? Math.sqrt(distSq(qx[bestFrontierIdx]!, qy[bestFrontierIdx]!, target.x, target.y))
        : Number.MAX_SAFE_INTEGER
    const bestTargetMakesProgress =
      bestTargetIdx > 0 &&
      bestTargetDist + 6 < curDistToTarget &&
      !visited.has(bKey(qx[bestTargetIdx]!, qy[bestTargetIdx]!))
    const goalIdx =
      bestTargetDistSq <= 10 * 10
        ? bestTargetIdx
        : bestTargetMakesProgress && bestTargetDist <= bestFrontierTargetDist
          ? bestTargetIdx
          : bestFrontierIdx !== -1
            ? bestFrontierIdx
            : bestUnvisitedIdx !== -1
              ? bestUnvisitedIdx
              : bestTargetIdx
    if (goalIdx <= 0) {
      visited.clear()
      driver.stepFrames(8)
      continue
    }

    // Reconstruct exact walkable path along the BFS parent tree and follow it in 18-subtile
    // A*-guided chunks (so sharp 90-degree lava causeway bends never clip railings).
    const chain: number[] = []
    for (let cur = goalIdx; cur > 0; cur = qParent[cur]!) {
      chain.push(cur)
    }
    chain.reverse()
    const chunkOffsets: number[] = []
    for (let wi = Math.min(18, chain.length - 1); wi < chain.length; wi += 18) {
      chunkOffsets.push(wi)
    }
    if (chunkOffsets.length === 0 || chunkOffsets[chunkOffsets.length - 1] !== chain.length - 1) {
      chunkOffsets.push(chain.length - 1)
    }
    for (const ci of chunkOffsets) {
      if (driver.frame >= endFrame) break
      if (opts.stopWhen()) return true
      const ptIdx = chain[ci]!
      const hx = qx[ptIdx]!
      const hy = qy[ptIdx]!
      const beforeX = driver.observePlayer(cid).x
      const beforeY = driver.observePlayer(cid).y
      driver.walkClientTo(cid, hx, hy, {
        arrivalRadius: 3,
        maxFrames: Math.min(60, Math.max(8, endFrame - driver.frame)),
        stopWhen: () => {
          if (opts.stopWhen()) return true
          const cur = driver.observePlayer(cid)
          visited.add(bKey(cur.x, cur.y))
          if (cur.hp <= 0 || cur.hp * 100 < cur.maxHp * 65) return true
          if (opts.skipCombat === true) return false
          return listHostileMonstersInArea(driver, cid, cur.areaId).some(
            (m) => isKillableThreat(m) && chebyshevDist(cur.x, cur.y, m.x, m.y) <= 8,
          )
        },
      })
      const after = driver.observePlayer(cid)
      visited.add(bKey(after.x, after.y))
      if (
        after.hp <= 0 ||
        after.hp * 100 < after.maxHp * 65 ||
        (opts.skipCombat !== true &&
          listHostileMonstersInArea(driver, cid, after.areaId).some(
            (m) => isKillableThreat(m) && chebyshevDist(after.x, after.y, m.x, m.y) <= 8,
          ))
      ) {
        break
      }
      if (chebyshevDist(beforeX, beforeY, after.x, after.y) <= 1) {
        visited.add(bKey(hx, hy))
        break
      }
    }
    if (driver.frame === iterStartFrame && driver.frame < endFrame) {
      driver.stepFrames(2)
    }
  }
  return opts.stopWhen()
}

function descendWarpClearingThreats(
  driver: MultiClientBotDriver,
  cid: number,
  destLevelId: number,
  maxFrames = 1800,
  skillId = SKILL_FIRE_BALL,
): boolean {
  const startArea = driver.observePlayer(cid).areaId
  if (startArea === destLevelId) return true
  const rooms = readGeneratedLevelRooms(driver.view(cid), startArea)
  const warpRoom = rooms.find((r) => r.warps.some((w) => w.destLevelId === destLevelId))
  const warp = warpRoom?.warps.find((w) => w.destLevelId === destLevelId)
  if (warp === undefined || warpRoom === undefined) {
    return driver.walkClientThroughWarp(cid, destLevelId, maxFrames)
  }
  const target: ObservedPoint = {
    x: warpRoom.subX + (warpRoom.subW >> 1),
    y: warpRoom.subY + (warpRoom.subH >> 1),
  }
  walkBfsClearingThreats(driver, cid, target, {
    allowedLevelIds: [startArea],
    skillId,
    stopWhen: () =>
      driver.observePlayer(cid).areaId === destLevelId ||
      driver
        .observeActiveUnits(cid)
        .warps.some((w) => w.levelId === startArea && w.destLevelId === destLevelId && chebyshevDist(driver.observePlayer(cid).x, driver.observePlayer(cid).y, w.x, w.y) <= 12),
    maxFrames: Math.floor(maxFrames * 0.75),
  })
  if (driver.observePlayer(cid).areaId === destLevelId) return true
  return driver.walkClientThroughWarp(cid, destLevelId, Math.max(400, Math.floor(maxFrames * 0.35)))
}

function returnPartyToTown(driver: MultiClientBotDriver, townAreaId: number, label: string): void {
  // Resurrect any dead party member back to town first, then cast TP with a living member who has tbk.
  for (const cid of [1, 2]) {
    const p = driver.observePlayer(cid)
    if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) {
      for (let w = 0; w < 60 && driver.observePlayer(cid).animMode !== 17; w++) driver.stepFrame()
      driver.sendC2s(cid, encodeResurrectPlayer())
      driver.stepFrames(16)
    }
  }
  if (driver.observePlayer(1).areaId !== townAreaId) {
    castTownPortalWithRetry(driver, 1)
    if (!enterPortalToArea(driver, 1, townAreaId)) {
      throw new Error(`${label}: P1 failed TP return to town L${townAreaId}`)
    }
  }
  if (driver.observePlayer(2).areaId !== townAreaId) {
    if (!enterPortalToArea(driver, 2, townAreaId)) {
      driver.castTownPortal(2)
      if (!enterPortalToArea(driver, 2, townAreaId)) {
        throw new Error(`${label}: P2 failed TP return to town L${townAreaId}`)
      }
    }
  }
}

function killSpecificBossesWithParty(
  driver: MultiClientBotDriver,
  opts: {
    readonly areaId: number
    readonly casterCid: number
    readonly followerCid?: number
    readonly bossClassIds: readonly number[]
    readonly presetDefs?: readonly number[]
    readonly waypoints?: readonly ObservedPoint[]
    readonly primarySkillId?: number
    readonly altSkillId?: number
    readonly stopWhen: () => boolean
    readonly maxFrames: number
  },
): boolean {
  const startFrame = driver.frame
  const bossSet = new Set(opts.bossClassIds)
  const presetSet = opts.presetDefs !== undefined ? new Set(opts.presetDefs) : null
  const visited = new Set<number>()
  const stuckBossRooms = new Set<number>()
  const deadEndBuckets = new Set<string>()
  const staticFailedUnits = new Set<number>()
  let wpIdx = 0
  const primarySkill = opts.primarySkillId ?? SKILL_FIRE_BALL
  const altSkill = opts.altSkillId ?? SKILL_CHAIN_LIGHTNING

  while (driver.frame - startFrame < opts.maxFrames) {
    if (opts.stopWhen()) return true
    const pCaster = driver.observePlayer(opts.casterCid)
    if (pCaster.areaId !== opts.areaId || pCaster.hp <= 0 || pCaster.animMode === 0 || pCaster.animMode === 17) {
      return false
    }
    if (pCaster.hp * 100 < pCaster.maxHp * 70) {
      const inv = driver.observeInventory(opts.casterCid)
      const beltHp = inv.find((it) => it.isBelt && (it.code.startsWith('hp') || it.code === 'rvs' || it.code === 'rvl'))
      if (beltHp !== undefined) {
        driver.sendC2s(opts.casterCid, encodeUseBeltItem(beltHp.unitId))
        driver.stepFrames(5)
      } else {
        const invHp = inv.find((it) => it.isInventory && (it.code.startsWith('hp') || it.code === 'rvs' || it.code === 'rvl'))
        if (invHp !== undefined) {
          driver.sendC2s(opts.casterCid, encodeUseInventoryItem(invHp.unitId, pCaster.x, pCaster.y))
          driver.stepFrames(5)
        } else if (
          pCaster.hp * 100 < pCaster.maxHp * 45 &&
          opts.areaId !== 120 &&
          opts.followerCid !== undefined &&
          !driver.hasClientLeft(opts.followerCid) &&
          driver.observePlayer(opts.followerCid).areaId === opts.areaId
        ) {
          // Emergency town heal via follower TP (never on Arreat Summit L120!).
          const townInfo: Readonly<Record<number, { readonly town: number; readonly npc: number; readonly fallback?: ObservedPoint }>> = {
            0: { town: 1, npc: 148 },
            1: { town: 40, npc: 178 },
            2: { town: 75, npc: 255, fallback: { x: 5120, y: 5086 } },
            3: { town: 103, npc: 405, fallback: { x: 5083, y: 5058 } },
            4: { town: 109, npc: 513, fallback: { x: 5078, y: 5027 } },
          }
          const ti = townInfo[pCaster.act]
          if (ti !== undefined) {
            const followerHasTbk = driver
              .observeInventory(opts.followerCid)
              .some((it) => it.isInventory && it.code.trim() === 'tbk')
            if (followerHasTbk) {
              driver.castTownPortal(opts.followerCid)
            } else {
              castTownPortalWithRetry(driver, opts.casterCid)
            }
            if (enterPortalToArea(driver, opts.casterCid, ti.town)) {
              walkToNpcAndTalk(driver, opts.casterCid, ti.npc, {
                ...(ti.fallback !== undefined ? { fallbackPos: ti.fallback } : {}),
                maxFrames: 300,
              })
              if (!enterPortalToArea(driver, opts.casterCid, opts.areaId, { maxFrames: 450 })) {
                return false
              }
              continue
            }
          }
        }
      }
    }
    if (pCaster.mana < 22) {
      const inv = driver.observeInventory(opts.casterCid)
      const beltMp = inv.find((it) => it.isBelt && (it.code.startsWith('mp') || it.code === 'rvs' || it.code === 'rvl'))
      if (beltMp !== undefined) {
        driver.sendC2s(opts.casterCid, encodeUseBeltItem(beltMp.unitId))
        driver.stepFrames(5)
      } else {
        const invMp = inv.find((it) => it.isInventory && (it.code.startsWith('mp') || it.code === 'rvs' || it.code === 'rvl'))
        if (invMp !== undefined) {
          driver.sendC2s(opts.casterCid, encodeUseInventoryItem(invMp.unitId, pCaster.x, pCaster.y))
          driver.stepFrames(5)
        } else {
          driver.stepFrames(18)
        }
      }
      continue
    }

    const active = driver.observeActiveUnits(opts.casterCid)
    const bosses = active.monsters
      .filter((m) => m.levelId === opts.areaId && !m.isDead && m.hp > 0 && bossSet.has(m.classId))
      .sort(
        (a, b) =>
          distSq(pCaster.x, pCaster.y, a.x, a.y) - distSq(pCaster.x, pCaster.y, b.x, b.y) ||
          a.unitId - b.unitId,
      )

    if (bosses.length === 0) {
      // Clear immediate blocking monsters or Act 5 barricade doors/walls (`432, 433, 435, 524, 525`).
      const nearby = listHostileMonstersInArea(driver, opts.casterCid, opts.areaId).find(
        (m) =>
          chebyshevDist(pCaster.x, pCaster.y, m.x, m.y) <=
          (m.classId === 432 || m.classId === 433 || m.classId === 524 || m.classId === 525 ? 12 : 8),
      )
      if (nearby !== undefined) {
        driver.selectSkill(opts.casterCid, 'right', SKILL_FIRE_BALL)
        driver.sendC2s(opts.casterCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, nearby.unitId))
        driver.stepFrames(8)
        continue
      }
      if (opts.waypoints !== undefined && wpIdx < opts.waypoints.length) {
        const pt = opts.waypoints[wpIdx++]!
        const beforeWpFrame = driver.frame
        driver.walkClientTo(opts.casterCid, pt.x, pt.y, {
          arrivalRadius: 8,
          maxFrames: Math.min(900, opts.maxFrames - (driver.frame - startFrame)),
          avoidBuckets: deadEndBuckets,
          stopWhen: () =>
            opts.stopWhen() ||
            driver.observePlayer(opts.casterCid).hp * 100 < driver.observePlayer(opts.casterCid).maxHp * 45 ||
            driver
              .observeActiveUnits(opts.casterCid)
              .monsters.some((m) => m.levelId === opts.areaId && !m.isDead && m.hp > 0 && bossSet.has(m.classId)),
        })
        if (driver.frame === beforeWpFrame) driver.stepFrames(8)
        continue
      }
      const rooms = readGeneratedLevelRooms(driver.view(opts.casterCid), opts.areaId).filter(
        (r) => !visited.has(r.roomExPtr),
      )
      if (rooms.length === 0) {
        visited.clear()
        wpIdx = 0
        driver.stepFrames(12)
        continue
      }
      rooms.sort((a, b) => {
        const aMatch = presetSet !== null && a.levelPresetId !== null && presetSet.has(a.levelPresetId) ? 0 : 1
        const bMatch = presetSet !== null && b.levelPresetId !== null && presetSet.has(b.levelPresetId) ? 0 : 1
        if (aMatch !== bMatch) return aMatch - bMatch
        const ax = a.subX + (a.subW >> 1)
        const ay = a.subY + (a.subH >> 1)
        const bx = b.subX + (b.subW >> 1)
        const by = b.subY + (b.subH >> 1)
        return distSq(pCaster.x, pCaster.y, ax, ay) - distSq(pCaster.x, pCaster.y, bx, by)
      })
      const next = rooms[0]!
      visited.add(next.roomExPtr)
      const isPriority =
        presetSet !== null && next.levelPresetId !== null && presetSet.has(next.levelPresetId)
      const beforeRoomFrame = driver.frame
      driver.walkClientTo(
        opts.casterCid,
        next.subX + (next.subW >> 1),
        next.subY + (next.subH >> 1),
        {
          arrivalRadius: 6,
          maxFrames: Math.min(isPriority ? 600 : 180, opts.maxFrames - (driver.frame - startFrame)),
          stopWhen: () =>
            opts.stopWhen() ||
            driver.observePlayer(opts.casterCid).hp * 100 < driver.observePlayer(opts.casterCid).maxHp * 45 ||
            driver
              .observeActiveUnits(opts.casterCid)
              .monsters.some((m) => m.levelId === opts.areaId && !m.isDead && m.hp > 0 && bossSet.has(m.classId)),
        },
      )
      if (driver.frame === beforeRoomFrame) driver.stepFrames(8)
      continue
    }

    const boss = bosses[0]!
    if (opts.followerCid !== undefined && !driver.hasClientLeft(opts.followerCid)) {
      const pf = driver.observePlayer(opts.followerCid)
      if (pf.areaId === opts.areaId && chebyshevDist(pf.x, pf.y, boss.x, boss.y) > 22) {
        driver.walkClientTo(opts.followerCid, boss.x, boss.y, {
          arrivalRadius: 12,
          maxFrames: Math.min(180, opts.maxFrames - (driver.frame - startFrame)),
        })
      }
    }

    const grid = readLoadedCollisionGrid(driver.view(opts.casterCid))
    const distToBoss = chebyshevDist(pCaster.x, pCaster.y, boss.x, boss.y)
    if (
      distToBoss > 15 ||
      !hasClearLine(grid, pCaster.x, pCaster.y, boss.x, boss.y, MISSILE_LOS_COLLIDE_MASK_113C)
    ) {
      const beforeX = pCaster.x
      const beforeY = pCaster.y
      driver.walkClientTo(opts.casterCid, boss.x, boss.y, {
        arrivalRadius: 11,
        maxFrames: Math.min(360, opts.maxFrames - (driver.frame - startFrame)),
        avoidBuckets: deadEndBuckets,
        stopWhen: () => {
          const cp = driver.observePlayer(opts.casterCid)
          if (cp.hp <= 0 || cp.hp * 100 < cp.maxHp * 65) return true
          const cb = driver
            .observeActiveUnits(opts.casterCid)
            .monsters.find((m) => m.unitId === boss.unitId)
          if (cb === undefined || cb.isDead || cb.hp <= 0) return true
          return (
            chebyshevDist(cp.x, cp.y, cb.x, cb.y) <= 13 &&
            hasClearLine(
              readLoadedCollisionGrid(driver.view(opts.casterCid)),
              cp.x,
              cp.y,
              cb.x,
              cb.y,
              MISSILE_LOS_COLLIDE_MASK_113C,
            )
          )
        },
      })
      const afterWalk = driver.observePlayer(opts.casterCid)
      if (chebyshevDist(beforeX, beforeY, afterWalk.x, afterWalk.y) <= 3 && chebyshevDist(afterWalk.x, afterWalk.y, boss.x, boss.y) > 15) {
        // Direct walk blocked by a dungeon wall / unloaded room boundary (e.g. Sewers L3):
        // hop through intermediate rooms to route around the wall toward the boss!
        const allRooms = readGeneratedLevelRooms(driver.view(opts.casterCid), opts.areaId).filter(
          (r) => !stuckBossRooms.has(r.roomExPtr),
        )
        if (allRooms.length === 0) {
          stuckBossRooms.clear()
        } else {
          // Pick an unvisited neighbor room near P1 (within 70 tiles) that isn't P1's stuck tile, preferring closer to boss.
          allRooms.sort((a, b) => {
            const ax = a.subX + (a.subW >> 1)
            const ay = a.subY + (a.subH >> 1)
            const bx = b.subX + (b.subW >> 1)
            const by = b.subY + (b.subH >> 1)
            const da = distSq(afterWalk.x, afterWalk.y, ax, ay)
            const db = distSq(afterWalk.x, afterWalk.y, bx, by)
            const aNear = da <= 75 * 75 && da >= 12 * 12 ? 0 : 1
            const bNear = db <= 75 * 75 && db >= 12 * 12 ? 0 : 1
            if (aNear !== bNear) return aNear - bNear
            return distSq(boss.x, boss.y, ax, ay) - distSq(boss.x, boss.y, bx, by)
          })
          const hop = allRooms[0]!
          stuckBossRooms.add(hop.roomExPtr)
          driver.walkClientTo(opts.casterCid, hop.subX + (hop.subW >> 1), hop.subY + (hop.subH >> 1), {
            arrivalRadius: 6,
            maxFrames: Math.min(260, opts.maxFrames - (driver.frame - startFrame)),
          })
        }
      }
    } else if (distToBoss <= 4) {
      // Step back slightly to keep Sorceress out of melee range!
      const awayX = pCaster.x + Math.sign(pCaster.x - boss.x || 1) * 7
      const awayY = pCaster.y + Math.sign(pCaster.y - boss.y || 1) * 7
      driver.walkClientTo(opts.casterCid, awayX, awayY, { arrivalRadius: 3, maxFrames: 24 })
    }

    const curBoss = driver
      .observeActiveUnits(opts.casterCid)
      .monsters.find((m) => m.unitId === boss.unitId)
    if (curBoss === undefined || curBoss.isDead || curBoss.hp <= 0) continue

    const curCaster = driver.observePlayer(opts.casterCid)
    const curDist = chebyshevDist(curCaster.x, curCaster.y, curBoss.x, curBoss.y)
    // Open with Static Field on high-HP Normal bosses (`maxHp >= 5000`, `hp > 35%`) to shred HP quickly.
    if (
      curBoss.maxHp >= 5000 &&
      curBoss.hp * 100 > curBoss.maxHp * 35 &&
      !staticFailedUnits.has(curBoss.unitId)
    ) {
      if (curDist > 7) {
        driver.walkClientTo(opts.casterCid, curBoss.x, curBoss.y, {
          arrivalRadius: 6,
          maxFrames: 40,
          avoidBuckets: deadEndBuckets,
        })
      }
      const pForStatic = driver.observePlayer(opts.casterCid)
      const bForStatic = driver
        .observeActiveUnits(opts.casterCid)
        .monsters.find((m) => m.unitId === curBoss.unitId)
      if (
        bForStatic !== undefined &&
        !bForStatic.isDead &&
        bForStatic.hp > 0 &&
        chebyshevDist(pForStatic.x, pForStatic.y, bForStatic.x, bForStatic.y) <= 8
      ) {
        const hpBeforeStatic = bForStatic.hp
        driver.selectSkill(opts.casterCid, 'right', SKILL_STATIC_FIELD)
        driver.sendC2s(opts.casterCid, encodeRightSkillOnLocation(bForStatic.x, bForStatic.y))
        driver.stepFrames(8)
        const bAfterStatic = driver
          .observeActiveUnits(opts.casterCid)
          .monsters.find((m) => m.unitId === curBoss.unitId)
        if (bAfterStatic === undefined || bAfterStatic.isDead || bAfterStatic.hp < hpBeforeStatic) {
          continue
        }
        staticFailedUnits.add(curBoss.unitId)
      }
    }

    const hpBefore = curBoss.hp
    driver.selectSkill(opts.casterCid, 'right', primarySkill)
    driver.sendC2s(opts.casterCid, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, curBoss.unitId))
    driver.stepFrames(primarySkill === SKILL_FIRE_BALL ? 8 : 14)

    const afterPrimary = driver
      .observeActiveUnits(opts.casterCid)
      .monsters.find((m) => m.unitId === boss.unitId)
    if (afterPrimary !== undefined && !afterPrimary.isDead && afterPrimary.hp >= hpBefore) {
      // Switch to alt skill (e.g. Chain Lightning / Frozen Orb against Fire-resistant bosses).
      driver.selectSkill(opts.casterCid, 'right', altSkill)
      driver.sendC2s(
        opts.casterCid,
        encodeRightSkillOnLocation(afterPrimary.x, afterPrimary.y),
      )
      driver.stepFrames(14)
    }
  }
  return opts.stopWhen()
}

// ============================================================================
// MP-WORLD #8: `mp-2p-act1-boss-cain-andariel`
// ============================================================================
export function recordMpAct1BossCainAndariel(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 12000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHostOne',
        charClass: 1,
        areaId: 1,
        saveName: 'mp-world-host-a1.d2s',
        d2sBytes: loadOracleSave('mp/mp-world-host-a1.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 3,
        areaId: 1,
        saveName: 't2-proto-paladin-0x9a.d2s',
        d2sBytes: loadOracleSave('k9/t2-proto-paladin-0x9a.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formParty(driver, 1, [2])

  // 1. A1Q2 Blood Raven (`ACT1Q2_CompleteBloodRavenPartyCallback_6FC81EC0`):
  //    Both WP to Cold Plains (3) -> walk to Burial Grounds (17) -> kill Blood Raven (267).
  if (!driver.useWaypoint(1, 3) || !driver.useWaypoint(2, 3)) {
    throw new Error('mp-act1: failed WP to Cold Plains (3)')
  }
  if (!driver.walkClientToOutdoorLevel(1, 17, 900) || !driver.walkClientToOutdoorLevel(2, 17, 900)) {
    throw new Error('mp-act1: failed to reach Burial Grounds (17)')
  }
  const killedBloodRaven = killSpecificBossesWithParty(driver, {
    areaId: 17,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [267],
    stopWhen: () =>
      (driver.observeQuestWord(1, 2) & 0x0002) !== 0 &&
      (driver.observeQuestWord(2, 2) & 0x0002) !== 0,
    maxFrames: 2000,
  })
  if (!killedBloodRaven) {
    throw new Error(
      `mp-act1: A1Q2 Blood Raven shared kill failed (p1=0x${driver.observeQuestWord(1, 2).toString(16)}, p2=0x${driver.observeQuestWord(2, 2).toString(16)})`,
    )
  }
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 1, 1) || !enterPortalToArea(driver, 2, 1)) {
    throw new Error('mp-act1: failed TP return after Blood Raven')
  }

  // 2. A1Q4 Rescue Cain (`ACT1Q4_SetCainRescuedByPartyCallback_6FC816F0` +
  //    `ACT1Q4_CompleteCainRescuePartyCallback_6FC829B0`):
  //    P1 grabs Inifuss Scroll (`Obj 30` in Dark Wood 5) -> Akara (`0x70`) -> Cairn Stones (`Obj 17..21` in Stony Field 4)
  //    -> Tristram Red Portal (`Obj 60`) -> Both enter Tristram (`38`) -> free Cain (`Obj 26`) -> Akara (`0x76`).
  if (!driver.useWaypoint(1, 5) || !driver.useWaypoint(2, 5)) {
    throw new Error('mp-act1: failed WP to Dark Wood (5)')
  }
  const tree = findObjectInArea(driver, 1, 5, (o) => o.classId === 30, { presetDefs: [161], maxFrames: 1200 })
  if (tree === null) throw new Error('mp-act1: failed to locate Inifuss Tree (Obj 30)')
  // Clear Treehead Woodfist and Dark Wood defenders around the tree BEFORE grabbing the scroll!
  for (let i = 0; i < 30; i++) {
    const p1 = driver.observePlayer(1)
    const threat = listHostileMonstersInArea(driver, 1, 5).find(
      (m) => chebyshevDist(tree.x, tree.y, m.x, m.y) <= 18 || chebyshevDist(p1.x, p1.y, m.x, m.y) <= 12,
    )
    if (threat === undefined) break
    driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
    driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(8)
  }
  driver.walkClientTo(1, tree.x, tree.y, { arrivalRadius: 3, maxFrames: 240 })
  driver.walkClientTo(2, tree.x + 3, tree.y + 3, { arrivalRadius: 6, maxFrames: 700 })
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, tree.unitId))
  driver.stepFrames(12)
  const bks = driver.observeActiveUnits(1).groundItems.find((g) => g.levelId === 5 && g.code === 'bks')
  if (bks === undefined) throw new Error('mp-act1: Inifuss Scroll (bks) did not drop')
  driver.walkClientTo(1, bks.x, bks.y, { arrivalRadius: 2, maxFrames: 120 })
  driver.sendC2s(1, encodePickupGroundItem(bks.unitId))
  driver.stepFrames(8)

  // Return to Town via P1 Town Portal -> decode scroll at Akara (`148`, `0x70`).
  const p1AtTree = driver.observePlayer(1)
  driver.walkClientTo(2, p1AtTree.x + 2, p1AtTree.y, { arrivalRadius: 4, maxFrames: 900 })
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 1, 1) || !enterPortalToArea(driver, 2, 1)) {
    throw new Error(
      `mp-act1: failed TP return from Dark Wood for Akara (p1=${JSON.stringify({ a: driver.observePlayer(1).areaId, x: driver.observePlayer(1).x, y: driver.observePlayer(1).y, hp: driver.observePlayer(1).hp })}, p2=${JSON.stringify({ a: driver.observePlayer(2).areaId, x: driver.observePlayer(2).x, y: driver.observePlayer(2).y, hp: driver.observePlayer(2).hp })})`,
    )
  }
  if (!walkToNpcAndTalk(driver, 1, 148, { scrollIds: [0x70] })) {
    throw new Error('mp-act1: P1 failed Akara decode (0x70)')
  }

  // Both WP to Stony Field (`4`) -> P1 operates Cairn Stones `17..21` -> Tristram portal (`60`).
  if (!driver.useWaypoint(1, 4) || !driver.useWaypoint(2, 4)) {
    throw new Error('mp-act1: failed WP to Stony Field (4)')
  }
  const cairn = findObjectInArea(driver, 1, 4, (o) => o.classId >= 17 && o.classId <= 21, {
    presetDefs: [160],
    maxFrames: 1200,
  })
  if (cairn === null) throw new Error('mp-act1: failed to locate Cairn Stones')
  // Clear Rakanishu & Fallen defenders near Cairn Stones before activating the stones.
  for (let i = 0; i < 25; i++) {
    const threat = listHostileMonstersInArea(driver, 1, 4).find(
      (m) => chebyshevDist(cairn.x, cairn.y, m.x, m.y) <= 16,
    )
    if (threat === undefined) break
    driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
    driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(8)
  }
  driver.walkClientTo(1, cairn.x, cairn.y, { arrivalRadius: 4, maxFrames: 240 })
  driver.walkClientTo(2, cairn.x + 3, cairn.y + 3, { arrivalRadius: 5, maxFrames: 600 })
  for (let pass = 0; pass < 6; pass++) {
    if (findSpawnedPortalInGame(driver, 4, 38, 60) !== null) break
    const stones = driver
      .observeActiveUnits(1)
      .objects.filter((o) => o.levelId === 4 && o.classId >= 17 && o.classId <= 21 && o.animMode === 0)
      .sort((a, b) => a.classId - b.classId || a.unitId - b.unitId)
    if (stones.length === 0) break
    for (const st of stones) {
      driver.walkClientTo(1, st.x, st.y, { arrivalRadius: 2, maxFrames: 120 })
      driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, st.unitId))
      for (let w = 0; w < 24; w++) {
        driver.stepFrame()
        const curSt = driver.observeActiveUnits(1).objects.find((o) => o.unitId === st.unitId)
        if (curSt !== undefined && curSt.animMode !== 0) break
      }
    }
  }
  // Wait up to 400 frames for the Tristram Red Portal (`Obj 60`) lightning sequence to spawn AND open (`animMode === 2`)!
  for (let w = 0; w < 100; w++) {
    driver.stepFrames(4)
    const p60 = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 4 && o.classId === 60)
    if (p60 !== undefined && p60.animMode === 2) break
  }
  driver.stepFrames(12)

  if (!enterPortalToArea(driver, 1, 38, { portalClassId: 60 }) || !enterPortalToArea(driver, 2, 38, { portalClassId: 60 })) {
    const p60 = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 4 && o.classId === 60)
    throw new Error(
      `mp-act1: failed to enter Tristram Red Portal (38) (p1=${driver.observePlayer(1).areaId}, p2=${driver.observePlayer(2).areaId}, p60=${JSON.stringify(p60 ?? null)}, q4p1=0x${driver.observeQuestWord(1, 4).toString(16)})`,
    )
  }
  const gibbet = findObjectInArea(driver, 1, 38, (o) => o.classId === 26, { maxFrames: 800 })
  if (gibbet === null) throw new Error('mp-act1: failed to locate Cain Gibbet (Obj 26)')
  driver.walkClientTo(1, gibbet.x, gibbet.y, { arrivalRadius: 3, maxFrames: 240 })
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, gibbet.unitId))
  driver.stepFrames(25)

  // Return to Town -> talk to Akara (`0x76`) to complete Cain rescue on party!
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 1, 1) || !enterPortalToArea(driver, 2, 1)) {
    throw new Error('mp-act1: failed TP return from Tristram')
  }
  walkToNpcAndTalk(driver, 1, 148, { scrollIds: [0x76] })
  driver.stepFrames(8)

  // 3. A1Q6 Andariel (`ACT1Q6_SyncCompletionForPlayerOutsideAct1_6FC83000` / shared kill + Warriv -> Act 2):
  //    P1 takes Catacombs L2 WP (35) -> L3 (36) -> L4 (37) -> casts shared TP for P2 -> both kill Andariel (156)!
  if (!driver.useWaypoint(1, 35)) throw new Error('mp-act1: P1 failed WP to Catacombs L2 (35)')
  if (!driver.walkClientThroughWarp(1, 36, 1200) || !driver.walkClientThroughWarp(1, 37, 1200)) {
    throw new Error('mp-act1: P1 failed to descend Catacombs L2 -> L3 -> L4 (37)')
  }
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 2, 37, { maxFrames: 450 })) {
    throw new Error('mp-act1: P2 failed to enter P1 Catacombs L4 TP')
  }
  const killedAndy = killSpecificBossesWithParty(driver, {
    areaId: 37,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [156],
    stopWhen: () =>
      (driver.observeQuestWord(1, 6) & 0x0003) !== 0 &&
      (driver.observeQuestWord(2, 6) & 0x0003) !== 0,
    maxFrames: 2400,
  })
  // Wait up to 480 frames for Andariel's death fire-explosion quest timer to set A1Q6 bit 1 (`0x0002`,
  // required by `ACT1Q6_NpcIntroAndRewardWarrivAndTownsfolk_6FC83F90`) on BOTH party members!
  for (let w = 0; w < 120; w++) {
    if (
      (driver.observeQuestWord(1, 6) & 0x0003) !== 0 &&
      (driver.observeQuestWord(2, 6) & 0x0003) !== 0
    ) {
      break
    }
    driver.stepFrames(4)
  }
  driver.stepFrames(16)
  if (!killedAndy) {
    throw new Error('mp-act1: failed to kill Andariel (156)')
  }

  // Both TP back to Town -> Warriv (`155`, scroll `0xB7` completes A1Q6 -> then menu `0` travels to Act 2 L40)!
  returnPartyToTown(driver, 1, 'mp-act1 after Andariel')
  const q6BeforeWarriv = [driver.observeQuestWord(1, 6), driver.observeQuestWord(2, 6)] as const
  const warrivLogs: string[] = []
  for (const cid of [1, 2]) {
    const ok1 = walkToNpcAndTalk(driver, cid, 155, { scrollIds: [0xb7], closeAfter: true })
    driver.stepFrames(8)
    const qMid = driver.observeQuestWord(cid, 6)
    const ok2 = walkToNpcAndTalk(driver, cid, 155, { menuOption: 0, itemGuid: 0, closeAfter: false })
    driver.stepFrames(20)
    driver.sendC2s(cid, encodeC2sClearPlayerIntro())
    driver.stepFrames(4)
    warrivLogs.push(`c${cid}:ok1=${ok1},qMid=0x${qMid.toString(16)},ok2=${ok2},area=${driver.observePlayer(cid).areaId}`)
  }

  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(8)

  const p1Area = driver.observePlayer(1).areaId
  const p2Area = driver.observePlayer(2).areaId
  if (p1Area !== 40 || p2Area !== 40) {
    throw new Error(
      `mp-act1: expected both players in Act 2 L40 (got p1=${p1Area}, p2=${p2Area}, q6Before=[0x${q6BeforeWarriv[0].toString(16)},0x${q6BeforeWarriv[1].toString(16)}], ${warrivLogs.join(' ')})`,
    )
  }
  console.log(
    `[mp-2p-act1-boss-cain-andariel] p1(q2=0x${driver.observeQuestWord(1, 2).toString(16)},q4=0x${driver.observeQuestWord(1, 4).toString(16)},q6=0x${driver.observeQuestWord(1, 6).toString(16)}) p2(q2=0x${driver.observeQuestWord(2, 2).toString(16)},q4=0x${driver.observeQuestWord(2, 4).toString(16)},q6=0x${driver.observeQuestWord(2, 6).toString(16)}) frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-2p-act1-boss-cain-andariel',
    'MP-WORLD #8: 2-client Act 1 shared Blood Raven (A1Q2), Rescue Cain (A1Q4), Andariel (A1Q6), and dual Warriv Act 1 -> Act 2 transition',
  )
}

// ============================================================================
// MP-WORLD #9: `mp-2p-act2-radament-staff-duriel`
// ============================================================================
export function recordMpAct2RadamentStaffDuriel(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 18000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHostTwo',
        charClass: 1,
        areaId: 40,
        saveName: 'mp-world-host-a2.d2s',
        d2sBytes: loadOracleSave('mp/mp-world-host-a2.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 1,
        areaId: 40,
        saveName: 'k8a-a2-wp-arcane-canyon.d2s',
        d2sBytes: loadOracleSave('k8/k8a-a2-wp-arcane-canyon.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formParty(driver, 1, [2])

  // 1. A2Q1 Radament (`ACT2Q1_GrantRadamentKillFlagsToAct2PlayerCallback_6FCE55B0`):
  //    P1 takes Sewers L2 WP (48) -> L3 (49) and kills Radament (229) while partied P2 waits in
  //    Lut Gholein (L40, Act 2), triggering `0x6FCE7540 -> 0x6FCE6070 -> 0x6FCE55B0` (`0x2022`)!
  if (!driver.useWaypoint(1, 48)) throw new Error('mp-act2: P1 failed WP to Sewers L2 (48)')
  if (!driver.walkClientThroughWarp(1, 49, 1200)) {
    throw new Error('mp-act2: P1 failed to descend Sewers L2 -> L3 (49)')
  }
  const r49 = readGeneratedLevelRooms(driver.view(1), 49)
  const radPreset = r49.flatMap((r) => r.presets).find((p) => p.unitType === 1 && p.classId === 229)
  const radRooms = r49.filter((r) => r.levelPresetId !== null && [341, 342, 343, 344].includes(r.levelPresetId))
  const radTarget: ObservedPoint =
    radPreset !== undefined
      ? { x: radPreset.x, y: radPreset.y }
      : radRooms.length > 0
        ? { x: radRooms[0]!.subX + (radRooms[0]!.subW >> 1), y: radRooms[0]!.subY + (radRooms[0]!.subH >> 1) }
        : { x: driver.observePlayer(1).x, y: driver.observePlayer(1).y + 200 }
  // Traverse Sewers L3 U-bend maze with BFS parent-tree walker until P1 is within 18 subtiles of Radament!
  walkBfsClearingThreats(driver, 1, radTarget, {
    allowedLevelIds: [49],
    skillId: SKILL_FIRE_BALL,
    stopWhen: () => {
      const p1 = driver.observePlayer(1)
      const rad = driver.observeActiveUnits(1).monsters.find((m) => m.levelId === 49 && m.classId === 229 && !m.isDead)
      return (rad !== undefined && chebyshevDist(p1.x, p1.y, rad.x, rad.y) <= 16) || chebyshevDist(p1.x, p1.y, radTarget.x, radTarget.y) <= 14
    },
    maxFrames: 1800,
  })
  const killedRad = killSpecificBossesWithParty(driver, {
    areaId: 49,
    casterCid: 1,
    bossClassIds: [229],
    presetDefs: [341, 342, 343, 344],
    waypoints: [radTarget],
    primarySkillId: SKILL_FIRE_BALL,
    altSkillId: SKILL_CHAIN_LIGHTNING,
    stopWhen: () =>
      (driver.observeQuestWord(1, 9) & 0x0002) !== 0 &&
      (driver.observeQuestWord(2, 9) & 0x0002) !== 0,
    maxFrames: 2400,
  })
  if (!killedRad) {
    const radMon = driver.observeActiveUnits(1).monsters.find((m) => m.levelId === 49 && m.classId === 229)
    throw new Error(
      `mp-act2: A2Q1 Radament shared kill failed (p1=0x${driver.observeQuestWord(1, 9).toString(16)}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), p2=0x${driver.observeQuestWord(2, 9).toString(16)}@(${driver.observePlayer(2).x},${driver.observePlayer(2).y}), rad=${JSON.stringify(radMon ?? null)})`,
    )
  }
  returnPartyToTown(driver, 40, 'mp-act2 after Radament')

  // 2. Transmute `msf` + `vip` in P1's Horadric Cube (`box`) -> Horadric Staff (`hst`).
  const p1Inv = driver.observeInventory(1)
  const box = p1Inv.find((i) => i.isInventory && i.code.trim() === 'box')
  const msf = p1Inv.find((i) => i.isInventory && i.code.trim() === 'msf')
  const vip = p1Inv.find((i) => i.isInventory && i.code.trim() === 'vip')
  if (box === undefined || msf === undefined || vip === undefined) {
    throw new Error('mp-act2: P1 missing box/msf/vip for Horadric Staff transmute')
  }
  for (const ing of [msf, vip]) {
    driver.sendC2s(1, encodePickupInventoryToCursor(ing.unitId))
    driver.stepFrames(4)
    driver.sendC2s(1, encodeC2sPlaceCursorInContainer(ing.unitId, box.unitId))
    driver.stepFrames(4)
  }
  const p1Pos = driver.observePlayer(1)
  driver.sendC2s(1, encodeUseInventoryItem(box.unitId, p1Pos.x, p1Pos.y))
  driver.stepFrames(4)
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_TRANSMUTE_CUBE))
  driver.stepFrames(8)
  const hst = driver
    .observeInventory(1)
    .find((i) => i.invPage === C2S_INV_PAGE_CUBE && i.code.trim() === 'hst')
  if (hst === undefined) throw new Error('mp-act2: Horadric Staff (hst) transmute failed')
  // `hst` is 1x4 (taller than 1x3 `msf`)! Clear any 1x1 potion occupying `(msf.gridX, *)` first,
  // then scan columns `0..9` at `gy=0` so `hst` lands cleanly in inventory with an empty cursor.
  for (const blocker of driver
    .observeInventory(1)
    .filter((i) => i.isInventory && i.gridX === msf.gridX && (i.code.startsWith('rv') || i.code.startsWith('hp') || i.code.startsWith('mp')))) {
    driver.sendC2s(1, encodeUseInventoryItem(blocker.unitId, p1Pos.x, p1Pos.y))
    driver.stepFrames(3)
  }
  driver.sendC2s(1, encodePickupInventoryToCursor(hst.unitId))
  driver.stepFrames(4)
  for (const gx of [msf.gridX, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    if (driver.observePlayer(1).cursorItemUnitId === 0) break
    driver.sendC2s(1, encodeC2sPlaceCursorInBuffer(hst.unitId, gx, 0, C2S_INV_PAGE_INVENTORY))
    driver.stepFrames(3)
  }
  if (driver.observePlayer(1).cursorItemUnitId !== 0) {
    throw new Error(
      `mp-act2: failed to place 1x4 hst into P1 inventory (cursor=${driver.observePlayer(1).cursorItemUnitId}, inv=${JSON.stringify(driver.observeInventory(1).filter((i) => i.isInventory).map((i) => `${i.code}@(${i.gridX},${i.gridY})`))})`,
    )
  }
  driver.sendC2s(1, encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_CUBE))
  driver.stepFrames(4)

  // 3. Both WP to Canyon of the Magi (46) -> enter True Tal Rasha Tomb (`trueTombId`) ->
  //    P1 clears path & Orifice chamber -> inserts `hst` into `Obj 152` -> waits for `Obj 100` ->
  //    P2 walks P1's cleared path straight to `Obj 100` -> both enter Duriel's Lair (`L73`) -> kill Duriel (`211`)!
  if (!driver.useWaypoint(2, 46) || !driver.useWaypoint(1, 46)) {
    throw new Error('mp-act2: failed WP to Canyon (46)')
  }
  const trueTombId = observeTrueTalRashaTombLevelId(driver.view(1))
  if (trueTombId === null || trueTombId === 0) throw new Error('mp-act2: failed to resolve true Tal Rasha Tomb ID')
  if (
    !driver.walkClientThroughWarp(2, trueTombId, 1600) ||
    !driver.walkClientThroughWarp(1, trueTombId, 1600)
  ) {
    throw new Error(`mp-act2: failed to enter True Tomb (${trueTombId})`)
  }
  // BFS-navigate P1 to the Orifice room (`LvlPrest 460..463` / `Obj 152`), clearing threats & opening tomb doors.
  const tombRooms = readGeneratedLevelRooms(driver.view(1), trueTombId)
  const orificeRoom =
    tombRooms.find((r) => r.presets.some((p) => p.unitType === 2 && p.classId === 152)) ??
    tombRooms.find((r) => r.levelPresetId !== null && [460, 461, 462, 463].includes(r.levelPresetId))
  if (orificeRoom !== undefined) {
    const oTarget = {
      x: orificeRoom.subX + (orificeRoom.subW >> 1),
      y: orificeRoom.subY + (orificeRoom.subH >> 1),
    }
    walkBfsClearingThreats(driver, 1, oTarget, {
      allowedLevelIds: [trueTombId],
      skillId: SKILL_FIRE_BALL,
      stopWhen: () =>
        driver.observeActiveUnits(1).objects.some((o) => o.levelId === trueTombId && o.classId === 152),
      maxFrames: 3600,
    })
  }
  const orifice = findObjectInArea(driver, 1, trueTombId, (o) => o.classId === 152, {
    presetDefs: [460, 461, 462, 463],
    maxFrames: 2400,
  })
  if (orifice === null) throw new Error('mp-act2: failed to find Horadric Orifice (Obj 152)')
  walkBfsClearingThreats(driver, 1, { x: orifice.x, y: orifice.y }, {
    allowedLevelIds: [trueTombId],
    skillId: SKILL_FIRE_BALL,
    stopWhen: () => {
      const p1 = driver.observePlayer(1)
      const o152 = driver.observeActiveUnits(1).objects.find((o) => o.levelId === trueTombId && o.classId === 152) ?? orifice
      return chebyshevDist(p1.x, p1.y, o152.x, o152.y) <= 4
    },
    maxFrames: 2400,
  })
  // Clear monsters around Horadric Orifice (`Obj 152`).
  for (let c = 0; c < 30; c++) {
    const threat = listHostileMonstersInArea(driver, 1, trueTombId).find(
      (m) => chebyshevDist(orifice.x, orifice.y, m.x, m.y) <= 18,
    )
    if (threat === undefined) break
    driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
    driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(8)
  }
  driver.walkClientTo(1, orifice.x, orifice.y, { arrivalRadius: 2, maxFrames: 240 })
  for (let attempt = 0; attempt < 2; attempt++) {
    for (let s = 0; s < 16; s++) {
      const m = driver.observePlayer(1).animMode
      if (m === 1 || m === 5) break
      driver.stepFrame()
    }
    const liveOri =
      driver.observeActiveUnits(1).objects.find((o) => o.levelId === trueTombId && o.classId === 152) ??
      orifice
    const liveHst = driver.observeInventory(1).find((i) => i.code.trim() === 'hst')
    if (liveHst === undefined) break
    driver.walkClientTo(1, liveOri.x, liveOri.y, { arrivalRadius: 2, maxFrames: 120 })
    driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, liveOri.unitId))
    driver.stepFrames(6)
    if (driver.observePlayer(1).cursorItemUnitId !== liveHst.unitId) {
      driver.sendC2s(1, encodePickupInventoryToCursor(liveHst.unitId))
      driver.stepFrames(4)
    }
    driver.sendC2s(1, encodeC2sStaffInOrifice(liveOri.unitId, liveHst.unitId, C2S_ORIFICE_SUBACTION_INSERT))
    driver.stepFrames(10)
    if (!driver.observeInventory(1).some((i) => i.code.trim() === 'hst')) break
  }
  if (driver.observeInventory(1).some((i) => i.code.trim() === 'hst')) {
    const liveOri = driver.observeActiveUnits(1).objects.find((o) => o.levelId === trueTombId && o.classId === 152)
    throw new Error(
      `mp-act2: hst still present after C2S 0x44 (p1=@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), cursor=${driver.observePlayer(1).cursorItemUnitId}, q10=0x${driver.observeQuestWord(1, 10).toString(16)}, ori=${JSON.stringify(liveOri ?? null)})`,
    )
  }
  // Wait up to 480 frames for the 18-tick quest timer (`0x6FCE94E0`) to spawn `Obj 100` Duriel's Lair portal!
  for (let w = 0; w < 120; w++) {
    driver.stepFrames(4)
    const p100 = driver.observeActiveUnits(1).objects.find((o) => o.levelId === trueTombId && o.classId === 100)
    if (p100 !== undefined && (p100.animMode === 1 || p100.animMode === 2)) break
  }
  driver.stepFrames(12)
  const durielPortal = driver.observeActiveUnits(1).objects.find((o) => o.levelId === trueTombId && o.classId === 100)
  if (durielPortal !== undefined) {
    // Escort Paladin P2 along P1's cleared path to `Obj 100` in 80-frame bursts while P1
    // actively defends the Orifice room and drinks potions (never standing AFK).
    const p2EscortEnd = driver.frame + 2600
    while (
      driver.frame < p2EscortEnd &&
      chebyshevDist(driver.observePlayer(2).x, driver.observePlayer(2).y, durielPortal.x, durielPortal.y) > 5
    ) {
      const p1Now = driver.observePlayer(1)
      if (p1Now.hp * 100 < p1Now.maxHp * 75) {
        const pot = driver
          .observeInventory(1)
          .find((it) => (it.isBelt || it.isInventory) && (it.code.startsWith('hp') || it.code === 'rvs' || it.code === 'rvl'))
        if (pot !== undefined) {
          driver.sendC2s(1, pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, p1Now.x, p1Now.y))
        }
      }
      const p1Threat = listHostileMonstersInArea(driver, 1, trueTombId).find(
        (m) => m.isKillable && chebyshevDist(p1Now.x, p1Now.y, m.x, m.y) <= 18,
      )
      if (p1Threat !== undefined && p1Now.mana >= 16) {
        driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
        driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, p1Threat.unitId))
      }
      walkBfsClearingThreats(driver, 2, { x: durielPortal.x, y: durielPortal.y }, {
        allowedLevelIds: [trueTombId],
        skipCombat: true,
        stopWhen: () =>
          chebyshevDist(driver.observePlayer(2).x, driver.observePlayer(2).y, durielPortal.x, durielPortal.y) <= 5,
        maxFrames: 75,
      })
    }
    // Clear any straggler following P2 into the Orifice room before both enter L73.
    for (let c = 0; c < 15; c++) {
      const threat = listHostileMonstersInArea(driver, 1, trueTombId).find(
        (m) => m.isKillable && chebyshevDist(durielPortal.x, durielPortal.y, m.x, m.y) <= 18,
      )
      if (threat === undefined) break
      driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
      driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
      driver.stepFrames(8)
    }
  }
  if (
    !enterPortalToArea(driver, 1, 73, { portalClassId: 100, maxFrames: 600 }) ||
    !enterPortalToArea(driver, 2, 73, { portalClassId: 100, maxFrames: 600 })
  ) {
    const p1 = driver.observePlayer(1)
    const p2 = driver.observePlayer(2)
    const p100 = driver.observeActiveUnits(1).objects.find((o) => o.levelId === trueTombId && o.classId === 100)
    throw new Error(
      `mp-act2: failed to enter Duriel Lair (Obj 100 -> L73) (p1=${p1.areaId}@(${p1.x},${p1.y}) hp=${p1.hp} mode=${p1.animMode}, p2=${p2.areaId}@(${p2.x},${p2.y}) hp=${p2.hp} mode=${p2.animMode}, q14=0x${driver.observeQuestWord(1, 14).toString(16)}, p100=${JSON.stringify(p100 ?? null)})`,
    )
  }

  const killedDuriel = killSpecificBossesWithParty(driver, {
    areaId: 73,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [211],
    stopWhen: () =>
      driver
        .observeActiveUnits(1)
        .monsters.some((m) => m.levelId === 73 && m.classId === 211 && (m.isDead || m.hp <= 0)),
    maxFrames: 2200,
  })
  if (!killedDuriel) throw new Error('mp-act2: failed to kill Duriel (211)')
  driver.stepFrames(35)

  // Talk to Tyrael (`251`, scroll `0x12E`) -> take Tyrael's TP back to L40 -> Jerhyn -> Meshif -> Act 3 (`L75`)!
  walkToNpcAndTalk(driver, 1, 251, { scrollIds: [0x12e], maxFrames: 400 })
  driver.stepFrames(25)
  if (!enterPortalToArea(driver, 1, 40) || !enterPortalToArea(driver, 2, 40)) {
    throw new Error('mp-act2: failed Tyrael TP return to L40')
  }
  const l40 = readActLevels(driver.view(1)).find((l) => l.levelId === 40)!
  const jerhynFallback = { x: l40.subX + 71, y: l40.subY + 148 }
  const meshifFallback = { x: l40.subX + 207, y: l40.subY + 72 }
  for (const cid of [1, 2]) {
    walkToNpcAndTalk(driver, cid, 201, { scrollIds: [0x1ba], fallbackPos: jerhynFallback, maxFrames: 400 })
    walkToNpcAndTalk(driver, cid, 210, {
      scrollIds: [0x1c2],
      menuOption: 0,
      closeAfter: false,
      fallbackPos: meshifFallback,
      maxFrames: 450,
    })
    driver.stepFrames(14)
    driver.sendC2s(cid, encodeC2sClearPlayerIntro())
    driver.stepFrames(4)
  }

  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(8)

  if (driver.observePlayer(1).areaId !== 75 || driver.observePlayer(2).areaId !== 75) {
    throw new Error(
      `mp-act2: expected both players in Act 3 L75 (got p1=${driver.observePlayer(1).areaId}, p2=${driver.observePlayer(2).areaId})`,
    )
  }
  console.log(
    `[mp-2p-act2-radament-staff-duriel] p1(q9=0x${driver.observeQuestWord(1, 9).toString(16)},q14=0x${driver.observeQuestWord(1, 14).toString(16)}) p2(q9=0x${driver.observeQuestWord(2, 9).toString(16)},q14=0x${driver.observeQuestWord(2, 14).toString(16)}) frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-2p-act2-radament-staff-duriel',
    'MP-WORLD #9: 2-client Act 2 shared Radament (A2Q1), Horadric Staff check & Orifice (A2Q2), shared TP Duriel kill (A2Q6), and dual Act 2 -> Act 3 sailing',
  )
}

// ============================================================================
// MP-WORLD #10: `mp-2p-act3-council-mephisto`
// ============================================================================
export function recordMpAct3CouncilMephisto(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 12000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHostThree',
        charClass: 1,
        areaId: 75,
        saveName: 'mp-world-host-a3.d2s',
        d2sBytes: loadOracleSave('mp/mp-world-host-a3.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 1,
        areaId: 75,
        saveName: 'k8a-a3-fresh.d2s',
        d2sBytes: loadOracleSave('k8/k8a-a3-fresh.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formParty(driver, 1, [2])

  // 1. A3Q5 Travincal High Council (`ACT3Q5_CompleteCouncilPartyCallback_6FD037D0`):
  //    P1 WPs to Travincal (83) -> opens shared TP for P2 -> walk to Travincal Temple (`L100` warp room) -> kill Council (`345, 346, 347`).
  if (!driver.useWaypoint(1, 83)) {
    throw new Error('mp-act3: P1 failed WP to Travincal (83)')
  }
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 2, 83, { maxFrames: 450 })) {
    throw new Error('mp-act3: P2 failed to enter P1 Travincal TP')
  }
  const travRooms = readGeneratedLevelRooms(driver.view(1), 83)
  const templeRoom = travRooms.find((r) => r.warps.some((w) => w.destLevelId === 100))
  const templeAnchor: ObservedPoint =
    templeRoom !== undefined
      ? { x: templeRoom.subX + (templeRoom.subW >> 1), y: templeRoom.subY + (templeRoom.subH >> 1) }
      : { x: driver.observePlayer(1).x + 60, y: driver.observePlayer(1).y - 60 }
  const templeEntry: ObservedPoint = { x: templeAnchor.x + 6, y: templeAnchor.y + 18 }
  const councilWaypoints: readonly ObservedPoint[] = [
    templeEntry,
    { x: templeAnchor.x + 24, y: templeAnchor.y + 18 },
    templeAnchor,
    { x: templeAnchor.x - 16, y: templeAnchor.y + 14 },
  ]
  const killedCouncil = killSpecificBossesWithParty(driver, {
    areaId: 83,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [345, 346, 347],
    waypoints: councilWaypoints,
    primarySkillId: SKILL_FIRE_BALL,
    altSkillId: SKILL_FROZEN_ORB,
    stopWhen: () =>
      (driver.observeQuestWord(1, 21) & 0x0013) !== 0 &&
      (driver.observeQuestWord(2, 21) & 0x0013) !== 0,
    maxFrames: 3600,
  })
  if (!killedCouncil) {
    throw new Error(
      `mp-act3: A3Q5 Council shared completion failed (p1=0x${driver.observeQuestWord(1, 21).toString(16)}, p2=0x${driver.observeQuestWord(2, 21).toString(16)})`,
    )
  }
  // Return both to Kurast Docks (`L75`) -> walk east toward Natalya's dock (`(5221,5111)`, `InitFn 52` -> `0x6FD08310`)
  // and talk to Cain (`245`, `0x272`) so `q21 & 0x0001` unlocks Durance L3 TP!
  returnPartyToTown(driver, 75, 'mp-act3 after Council')
  driver.walkClientTo(1, 5210, 5105, { arrivalRadius: 6, maxFrames: 160 })
  for (const cid of [1, 2]) {
    walkToNpcAndTalk(driver, cid, 245, {
      scrollIds: [0x272],
      fallbackPos: { x: 5143, y: 5064 },
      maxFrames: 400,
    })
    driver.stepFrames(8)
  }

  // 2. A3Q6 Mephisto (`ACT3Q7_UnitIterate_CompleteInAct3ForParty_6FD05B60`):
  //    P1 has Durance L2 WP (101) -> descends to Durance L3 (102) -> casts shared TP -> P2 enters ->
  //    both kill Mephisto (`242`) -> both enter Act 4 Red Portal (`Obj 342`) -> Act 4 (`L103`)!
  if (!driver.useWaypoint(1, 101)) throw new Error('mp-act3: P1 failed WP to Durance L2 (101)')
  if (!driver.walkClientThroughWarp(1, 102, 1600)) {
    throw new Error('mp-act3: P1 failed to descend Durance L2 -> L3 (102)')
  }
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 2, 102, { maxFrames: 450 })) {
    throw new Error('mp-act3: P2 failed to enter P1 Durance L3 TP')
  }
  const r102 = readGeneratedLevelRooms(driver.view(1), 102)
  const mephPreset = r102.flatMap((r) => r.presets).find((p) => p.unitType === 1 && p.classId === 242)
  // First clear Bremm Sparkfist's central hall & Wyand's north corridor so P1 & P2 reach Mephisto cleanly.
  killSpecificBossesWithParty(driver, {
    areaId: 102,
    casterCid: 1,
    bossClassIds: [347, 134, 346],
    waypoints: [
      { x: 17642, y: 8068 },
      { x: 17618, y: 8034 },
    ],
    primarySkillId: SKILL_FROZEN_ORB,
    altSkillId: SKILL_FIRE_BALL,
    stopWhen: () =>
      driver
        .observeActiveUnits(1)
        .monsters.some((m) => m.levelId === 102 && m.classId === 242 && !m.isDead && m.hp > 0) &&
      !driver
        .observeActiveUnits(1)
        .monsters.some(
          (m) =>
            m.levelId === 102 &&
            !m.isDead &&
            m.hp > 0 &&
            (m.classId === 347 || m.classId === 346) &&
            chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, m.x, m.y) <= 20,
        ),
    maxFrames: 1200,
  })
  const mephWaypoints: readonly ObservedPoint[] =
    mephPreset !== undefined
      ? [
          { x: 17618, y: 8034 },
          { x: mephPreset.x + 14, y: mephPreset.y },
          { x: mephPreset.x, y: mephPreset.y },
        ]
      : [
          { x: 17618, y: 8034 },
          { x: 17565, y: 8068 },
        ]
  const killedMeph = killSpecificBossesWithParty(driver, {
    areaId: 102,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [242],
    waypoints: mephWaypoints,
    primarySkillId: SKILL_FROZEN_ORB,
    altSkillId: SKILL_FIRE_BALL,
    stopWhen: () =>
      (driver.observeQuestWord(1, 22) & 0x0001) !== 0 &&
      (driver.observeQuestWord(2, 22) & 0x0001) !== 0,
    maxFrames: 2600,
  })
  if (!killedMeph) {
    throw new Error(
      `mp-act3: A3Q6 Mephisto shared kill failed (p1=0x${driver.observeQuestWord(1, 22).toString(16)}, p2=0x${driver.observeQuestWord(2, 22).toString(16)})`,
    )
  }
  driver.stepFrames(30)

  // Both route around the moat via the west sanctum hallway (17555,8068) -> west bridge lip (17594,8070),
  // wait for Bone Bridge (`Obj 341`) + Hell Gate (`Obj 342`) animMode === 2, cross bridge, and enter Act 4 (`L103`)!
  // If P2 died during Mephisto, resurrect P2 into Kurast Docks (`L75`) first so P2 can take P1's bridge TP!
  const p2PostMeph = driver.observePlayer(2)
  if (p2PostMeph.hp <= 0 || p2PostMeph.animMode === 0 || p2PostMeph.animMode === 17) {
    for (let w = 0; w < 60 && driver.observePlayer(2).animMode !== 17; w++) driver.stepFrame()
    driver.sendC2s(2, encodeResurrectPlayer())
    driver.stepFrames(16)
  }
  const bridge = findObjectInArea(driver, 1, 102, (o) => o.classId === 341, { maxFrames: 400 })
  if (bridge !== null) {
    const p1Pos = driver.observePlayer(1)
    if (p1Pos.y > 8078 || p1Pos.y < 8060) {
      driver.walkClientTo(1, 17555, 8068, { arrivalRadius: 5, maxFrames: 300 })
    }
    driver.walkClientTo(1, bridge.x - 5, bridge.y, { arrivalRadius: 4, maxFrames: 350 })
    if (driver.observePlayer(2).areaId === 102) {
      const p2Pos = driver.observePlayer(2)
      if (p2Pos.y > 8078 || p2Pos.y < 8060) {
        driver.walkClientTo(2, 17545, p2Pos.y, { arrivalRadius: 5, maxFrames: 200 })
        driver.walkClientTo(2, 17555, 8068, { arrivalRadius: 5, maxFrames: 300 })
      }
      driver.walkClientTo(2, bridge.x - 5, bridge.y, { arrivalRadius: 4, maxFrames: 350 })
    }
    // If P2 is still in L102 but far from the bridge, route P2 via BFS around the moat.
    if (
      driver.observePlayer(2).areaId === 102 &&
      chebyshevDist(driver.observePlayer(2).x, driver.observePlayer(2).y, bridge.x, bridge.y) > 16
    ) {
      walkBfsClearingThreats(driver, 2, { x: bridge.x - 5, y: bridge.y }, {
        allowedLevelIds: [102],
        skipCombat: true,
        stopWhen: () =>
          chebyshevDist(driver.observePlayer(2).x, driver.observePlayer(2).y, bridge.x, bridge.y) <= 10,
        maxFrames: 600,
      })
    }
    // If P2 is in town (`L75`) (e.g., resurrected after Mephisto), open P1's bridge-lip TP so P2 arrives right on the bridge!
    if (driver.observePlayer(2).areaId !== 102) {
      castTownPortalWithRetry(driver, 1)
      enterPortalToArea(driver, 2, 102, { maxFrames: 450 })
    }
    for (let w = 0; w < 30; w++) {
      const bNow = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 102 && o.classId === 341)
      const pNow = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 102 && o.classId === 342)
      if (bNow !== undefined && bNow.animMode === 2 && pNow !== undefined && pNow.animMode === 2) break
      driver.stepFrames(4)
    }
    driver.stepFrames(8)
    driver.walkClientTo(2, bridge.x + 2, bridge.y, { arrivalRadius: 3, maxFrames: 240 })
    driver.walkClientTo(1, bridge.x + 2, bridge.y, { arrivalRadius: 3, maxFrames: 240 })
  }
  if (
    !enterPortalToArea(driver, 2, 103, { portalClassId: 342, maxFrames: 500 }) ||
    !enterPortalToArea(driver, 1, 103, { portalClassId: 342, maxFrames: 500 })
  ) {
    const bNow = driver.observeActiveUnits(2).objects.find((o) => o.levelId === 102 && o.classId === 341)
    const pNow = driver.observeActiveUnits(2).objects.find((o) => o.levelId === 102 && o.classId === 342)
    throw new Error(
      `mp-act3: failed to enter Act 4 Red Portal (Obj 342) (p1=${driver.observePlayer(1).areaId}, p2=${driver.observePlayer(2).areaId}@(${driver.observePlayer(2).x},${driver.observePlayer(2).y}), bridge=${JSON.stringify(bNow ?? null)}, portal=${JSON.stringify(pNow ?? null)})`,
    )
  }
  driver.sendC2s(1, encodeC2sClearPlayerIntro())
  driver.sendC2s(2, encodeC2sClearPlayerIntro())
  driver.stepFrames(6)

  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(8)

  console.log(
    `[mp-2p-act3-council-mephisto] p1(q21=0x${driver.observeQuestWord(1, 21).toString(16)},q22=0x${driver.observeQuestWord(1, 22).toString(16)}) p2(q21=0x${driver.observeQuestWord(2, 21).toString(16)},q22=0x${driver.observeQuestWord(2, 22).toString(16)}) frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-2p-act3-council-mephisto',
    'MP-WORLD #10: 2-client Act 3 Lam Esen Tome join check (A3Q4), shared Travincal High Council (A3Q5), shared Durance L3 TP Mephisto kill (A3Q6), and dual Act 4 Red Portal transition',
  )
}

// ============================================================================
// MP-WORLD #11: `mp-2p-act4-izual-diablo`
// ============================================================================
export function recordMpAct4IzualDiablo(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 22000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHostFour',
        charClass: 1,
        areaId: 103,
        saveName: 'mp-world-host-a4.d2s',
        d2sBytes: loadOracleSave('mp/mp-world-host-a4.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 1,
        areaId: 103,
        saveName: 'k8b-a4-fresh.d2s',
        d2sBytes: loadOracleSave('k8/k8b-a4-fresh.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formParty(driver, 1, [2])

  // 1. A4Q1 Izual: P1 WPs to City of the Damned (106) -> crosses south stairs (5680,4910)->(5698,4975)->(5718,5015)
  //    into Plains of Despair (105) -> casts shared TP -> P2 enters from Pandemonium Fortress (103) -> both kill Izual (256)!
  if (!driver.useWaypoint(1, 106)) {
    throw new Error('mp-act4: P1 failed WP to City of the Damned (106)')
  }
  driver.walkClientTo(1, 5680, 4910, {
    arrivalRadius: 8,
    maxFrames: 450,
    stopWhen: () => driver.observePlayer(1).areaId === 105,
  })
  if (driver.observePlayer(1).areaId !== 105) {
    driver.walkClientTo(1, 5698, 4975, {
      arrivalRadius: 6,
      maxFrames: 450,
      stopWhen: () => driver.observePlayer(1).areaId === 105,
    })
  }
  if (driver.observePlayer(1).areaId !== 105) {
    throw new Error(
      `mp-act4: P1 failed outdoor walk to Plains of Despair (105) (p1=${driver.observePlayer(1).areaId}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}))`,
    )
  }
  driver.walkClientTo(1, 5718, 5015, { arrivalRadius: 8, maxFrames: 300 })
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 2, 105, { maxFrames: 450 })) {
    throw new Error(
      `mp-act4: P2 failed to enter P1 Plains of Despair (105) TP (p2=${driver.observePlayer(2).areaId})`,
    )
  }
  const izualRooms = readGeneratedLevelRooms(driver.view(1), 105).filter((r) => r.levelPresetId === 822)
  const izualWaypoints: ObservedPoint[] = izualRooms.map((r) => ({
    x: r.subX + (r.subW >> 1),
    y: r.subY + (r.subH >> 1),
  }))
  if (izualWaypoints.length === 0) izualWaypoints.push({ x: 5620, y: 5060 })
  const killedIzual = killSpecificBossesWithParty(driver, {
    areaId: 105,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [256],
    presetDefs: [822],
    waypoints: izualWaypoints,
    primarySkillId: SKILL_FIRE_BALL,
    altSkillId: SKILL_CHAIN_LIGHTNING,
    stopWhen: () =>
      (driver.observeQuestWord(1, 25) & 0x0022) !== 0 ||
      driver.observeActiveUnits(1).npcs.some((n) => n.levelId === 105 && n.classId === 406),
    maxFrames: 4200,
  })
  if (!killedIzual) {
    const iz = driver.observeActiveUnits(1).monsters.find((m) => m.levelId === 105 && m.classId === 256)
    throw new Error(
      `mp-act4: failed to kill Izual (256) (p1=${driver.observePlayer(1).areaId}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), hp=${driver.observePlayer(1).hp}, q25=0x${driver.observeQuestWord(1, 25).toString(16)}, iz=${JSON.stringify(iz ?? null)})`,
    )
  }
  driver.stepFrames(40)
  walkToNpcAndTalk(driver, 1, 406, { scrollIds: [0x2a3], maxFrames: 240 })
  returnPartyToTown(driver, 103, 'mp-act4 after Izual')

  // 2. A4Q3 Chaos Sanctuary & Diablo (`ACT4Q3_CompleteQuestIfPlayerInAct4_6FCDA010`):
  //    Heal at Jamella (`405`) -> P1 WPs to River of Flame (107) -> BFS crosses lava bridge `LvlPrest 856`
  //    into Chaos Sanctuary (108) `(7794, 5555)` -> casts shared TP -> P2 joins from Fortress -> pop 5 seals
  //    -> kill seal bosses -> kill Diablo (`243`) -> Tyrael (`367`, `0x4E20`) -> Harrogath Portal (`566`) -> Act 5 (`L109`)!
  walkToNpcAndTalk(driver, 1, 405, { fallbackPos: { x: 5083, y: 5058 }, maxFrames: 240 })
  if (!driver.useWaypoint(1, 107)) {
    throw new Error('mp-act4: P1 failed WP to River of Flame (107)')
  }
  walkBfsClearingThreats(driver, 1, { x: 7794, y: 5545 }, {
    allowedLevelIds: [107, 108],
    skillId: SKILL_FROZEN_ORB,
    stopWhen: () => driver.observePlayer(1).areaId === 108 && driver.observePlayer(1).y <= 5575,
    maxFrames: 4500,
  })
  if (driver.observePlayer(1).areaId !== 108) {
    throw new Error(
      `mp-act4: P1 failed bridge crossing into Chaos Sanctuary (108) (p1=${driver.observePlayer(1).areaId}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), hp=${driver.observePlayer(1).hp})`,
    )
  }
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 2, 108, { maxFrames: 450 })) {
    throw new Error(`mp-act4: P2 failed to enter P1 Chaos Sanctuary TP (p2=${driver.observePlayer(2).areaId})`)
  }
  const sealIds = [392, 393, 394, 395, 396]
  const chaosWings: ReadonlyArray<{
    readonly name: string
    readonly entry: ObservedPoint
    readonly probes: readonly ObservedPoint[]
    readonly seals: readonly number[]
    readonly bossClassId: number
    readonly gather: ObservedPoint
  }> = [
    {
      name: 'west-vizier',
      entry: { x: 7735, y: 5293 },
      probes: [
        { x: 7685, y: 5293 },
        { x: 7655, y: 5275 },
        { x: 7655, y: 5315 },
      ],
      seals: [395, 396],
      bossClassId: 306,
      gather: { x: 7690, y: 5293 },
    },
    {
      name: 'north-deseis',
      entry: { x: 7793, y: 5235 },
      probes: [
        { x: 7793, y: 5190 },
        { x: 7773, y: 5155 },
        { x: 7815, y: 5155 },
      ],
      seals: [394],
      bossClassId: 312,
      gather: { x: 7793, y: 5195 },
    },
    {
      name: 'east-infector',
      entry: { x: 7850, y: 5293 },
      probes: [
        { x: 7895, y: 5293 },
        { x: 7915, y: 5275 },
        { x: 7915, y: 5315 },
        { x: 7893, y: 5313 },
      ],
      seals: [393, 392],
      bossClassId: 362,
      gather: { x: 7895, y: 5285 },
    },
  ]
  const heartAnchor: ObservedPoint = { x: 7793, y: 5293 }
  // Visit Central Star first so `DiabloStartPoint` (`Obj 255`) initializes before seals complete.
  walkBfsClearingThreats(driver, 1, heartAnchor, {
    allowedLevelIds: [108],
    skillId: SKILL_FROZEN_ORB,
    stopWhen: () => chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, heartAnchor.x, heartAnchor.y) <= 10,
    maxFrames: 1200,
  })
  const openedSealIds = new Set<number>()
  for (const wing of chaosWings) {
    walkBfsClearingThreats(driver, 1, wing.entry, {
      allowedLevelIds: [108],
      skillId: SKILL_FROZEN_ORB,
      stopWhen: () => chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, wing.entry.x, wing.entry.y) <= 10,
      maxFrames: 800,
    })
    for (const targetSealId of wing.seals) {
      let sealObj = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 108 && o.classId === targetSealId)
      for (const pr of wing.probes) {
        if (sealObj !== undefined) break
        walkBfsClearingThreats(driver, 1, pr, {
          allowedLevelIds: [108],
          skillId: SKILL_FROZEN_ORB,
          stopWhen: () =>
            driver.observeActiveUnits(1).objects.some((o) => o.levelId === 108 && o.classId === targetSealId) ||
            chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, pr.x, pr.y) <= 10,
          maxFrames: 600,
        })
        sealObj = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 108 && o.classId === targetSealId)
      }
      if (sealObj === undefined) {
        throw new Error(`mp-act4: failed to locate Chaos Seal ${targetSealId} in ${wing.name}`)
      }
      for (let actPass = 0; actPass < 3; actPass++) {
        const curSeal = driver.observeActiveUnits(1).objects.find((o) => o.unitId === sealObj!.unitId)
        if (curSeal !== undefined && curSeal.animMode !== 0) {
          openedSealIds.add(targetSealId)
          break
        }
        walkBfsClearingThreats(driver, 1, { x: sealObj.x, y: sealObj.y }, {
          allowedLevelIds: [108],
          skillId: SKILL_FROZEN_ORB,
          stopWhen: () => chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, sealObj!.x, sealObj!.y) <= 3,
          maxFrames: 400,
        })
        driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, sealObj.unitId))
        driver.stepFrames(14)
      }
    }
    // Gather at wing boss spawn point and kill ALL monsters of `wing.bossClassId` in the wing!
    walkBfsClearingThreats(driver, 1, wing.gather, {
      allowedLevelIds: [108],
      skillId: SKILL_FROZEN_ORB,
      stopWhen: () =>
        chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, wing.gather.x, wing.gather.y) <= 10 ||
        listHostileMonstersInArea(driver, 1, 108).some(
          (m) => m.classId === wing.bossClassId && chebyshevDist(wing.gather.x, wing.gather.y, m.x, m.y) <= 30,
        ),
      maxFrames: 400,
    })
    killSpecificBossesWithParty(driver, {
      areaId: 108,
      casterCid: 1,
      bossClassIds: [wing.bossClassId],
      waypoints: [wing.gather, wing.entry],
      primarySkillId: SKILL_FROZEN_ORB,
      altSkillId: SKILL_CHAIN_LIGHTNING,
      stopWhen: () =>
        !listHostileMonstersInArea(driver, 1, 108).some(
          (m) => m.classId === wing.bossClassId && chebyshevDist(wing.gather.x, wing.gather.y, m.x, m.y) <= 45,
        ),
      maxFrames: 1200,
    })
  }
  if (openedSealIds.size < 5) {
    throw new Error(`mp-act4: only opened ${openedSealIds.size}/5 Chaos Seals: [${[...openedSealIds].join(',')}]`)
  }

  // Sweep any straggler seal boss (`Grand Vizier` 306, `Lord De Seis` 312, `Infector` 362) still alive anywhere in L108!
  for (let sweep = 0; sweep < 4; sweep++) {
    const stragglers = listHostileMonstersInArea(driver, 1, 108).filter(
      (m) => m.classId === 306 || m.classId === 312 || m.classId === 362,
    )
    if (stragglers.length === 0) break
    const tgt = stragglers[0]!
    walkBfsClearingThreats(driver, 1, { x: tgt.x, y: tgt.y }, {
      allowedLevelIds: [108],
      skillId: SKILL_FROZEN_ORB,
      stopWhen: () =>
        chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, tgt.x, tgt.y) <= 12 ||
        !driver.observeActiveUnits(1).monsters.some((m) => m.unitId === tgt.unitId && !m.isDead && m.hp > 0),
      maxFrames: 600,
    })
    killSpecificBossesWithParty(driver, {
      areaId: 108,
      casterCid: 1,
      bossClassIds: [tgt.classId],
      primarySkillId: SKILL_FROZEN_ORB,
      altSkillId: SKILL_CHAIN_LIGHTNING,
      stopWhen: () =>
        !driver.observeActiveUnits(1).monsters.some((m) => m.unitId === tgt.unitId && !m.isDead && m.hp > 0),
      maxFrames: 400,
    })
  }

  // Return to Chaos Star (`preset 862`) for Diablo (`243`) spawn and bring P2 close!
  const heartRoom = readGeneratedLevelRooms(driver.view(1), 108).find((r) => r.levelPresetId === 862)
  if (heartRoom !== undefined) {
    const hx = heartRoom.subX + (heartRoom.subW >> 1)
    const hy = heartRoom.subY + (heartRoom.subH >> 1)
    walkBfsClearingThreats(driver, 1, { x: hx, y: hy }, {
      allowedLevelIds: [108],
      skillId: SKILL_FROZEN_ORB,
      stopWhen: () => chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, hx, hy) <= 10,
      maxFrames: 900,
    })
    walkBfsClearingThreats(driver, 2, { x: hx + 6, y: hy + 6 }, {
      allowedLevelIds: [108],
      skillId: SKILL_FIRE_BALL,
      stopWhen: () => chebyshevDist(driver.observePlayer(2).x, driver.observePlayer(2).y, hx + 6, hy + 6) <= 12,
      maxFrames: 900,
    })
  }
  // Wait for Diablo (`243`) to spawn!
  for (let w = 0; w < 220; w++) {
    if (driver.observeActiveUnits(1).monsters.some((m) => m.levelId === 108 && m.classId === 243)) {
      break
    }
    driver.stepFrames(4)
  }
  const killedDiablo = killSpecificBossesWithParty(driver, {
    areaId: 108,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [243],
    presetDefs: [862],
    primarySkillId: SKILL_FROZEN_ORB,
    altSkillId: SKILL_CHAIN_LIGHTNING,
    stopWhen: () =>
      (driver.observeQuestWord(1, 26) & 0x0001) !== 0 &&
      (driver.observeQuestWord(2, 26) & 0x0001) !== 0,
    maxFrames: 4200,
  })
  if (!killedDiablo) {
    const unpopped = driver
      .observeActiveUnits(1)
      .objects.filter((o) => o.levelId === 108 && sealIds.includes(o.classId) && o.animMode === 0)
      .map((o) => o.classId)
    const diab = driver.observeActiveUnits(1).monsters.find((m) => m.levelId === 108 && m.classId === 243)
    throw new Error(
      `mp-act4: A4Q3 Diablo shared kill failed (p1=0x${driver.observeQuestWord(1, 26).toString(16)} hp=${driver.observePlayer(1).hp}, p2=0x${driver.observeQuestWord(2, 26).toString(16)}, unpoppedSeals=${JSON.stringify(unpopped)}, diablo=${JSON.stringify(diab ?? null)})`,
    )
  }
  driver.stepFrames(30)

  // Both TP back to Fortress (`L103`) -> Tyrael (`367`, scroll `0x4E20`) -> Harrogath Portal (`Obj 566`) -> Act 5 (`L109`)!
  returnPartyToTown(driver, 103, 'mp-act4 after Diablo')
  walkToNpcAndTalk(driver, 1, 367, {
    scrollIds: [0x4e20],
    fallbackPos: { x: 5020, y: 5020 },
    maxFrames: 300,
  })
  driver.stepFrames(25)
  if (
    !enterPortalToArea(driver, 1, 109, { portalClassId: 566, maxFrames: 350 }) ||
    !enterPortalToArea(driver, 2, 109, { portalClassId: 566, maxFrames: 350 })
  ) {
    throw new Error('mp-act4: failed to enter Harrogath Red Portal (Obj 566 -> L109)')
  }

  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(8)

  console.log(
    `[mp-2p-act4-izual-diablo] p1(q25=0x${driver.observeQuestWord(1, 25).toString(16)},q26=0x${driver.observeQuestWord(1, 26).toString(16)}) p2(q25=0x${driver.observeQuestWord(2, 25).toString(16)},q26=0x${driver.observeQuestWord(2, 26).toString(16)}) frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-2p-act4-izual-diablo',
    'MP-WORLD #11: 2-client Act 4 shared Izual (A4Q1), Chaos Sanctuary 5 seals & shared Diablo kill (A4Q3), and dual Harrogath Red Portal Act 4 -> Act 5 transition',
  )
}

// ============================================================================
// MP-WORLD #12: `mp-2p-act5-shenk-ancients-baal`
// ============================================================================
export function recordMpAct5ShenkAncientsBaal(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 32000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'MpHostFive',
        charClass: 1,
        areaId: 109,
        saveName: 'mp-world-host-a5.d2s',
        d2sBytes: loadOracleSave('mp/mp-world-host-a5.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'Oracle',
        charClass: 1,
        areaId: 109,
        saveName: 'k8b-a5-fresh.d2s',
        d2sBytes: loadOracleSave('k8/k8b-a5-fresh.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2)
  formParty(driver, 1, [2])

  // 1. A5Q1 Shenk (`ACT5Q1_RewardPlayerInAct5PartyCallback_6FC78640`):
  //    Both WP to Frigid Highlands (111) -> walk outdoor to Bloody Foothills (110) -> kill Shenk (`479`).
  if (!driver.useWaypoint(1, 111) || !driver.useWaypoint(2, 111)) {
    throw new Error('mp-act5: failed WP to Frigid Highlands (111)')
  }
  if (!driver.walkClientToOutdoorLevel(1, 110, 900) || !driver.walkClientToOutdoorLevel(2, 110, 900)) {
    throw new Error('mp-act5: failed outdoor walk to Bloody Foothills (110)')
  }
  const shenkRooms = readGeneratedLevelRooms(driver.view(1), 110).filter((r) => r.levelPresetId === 879)
  const shenkCenter: ObservedPoint =
    shenkRooms.length > 0
      ? {
          x: Math.round(shenkRooms.reduce((s, r) => s + r.subX + (r.subW >> 1), 0) / shenkRooms.length),
          y: Math.round(shenkRooms.reduce((s, r) => s + r.subY + (r.subH >> 1), 0) / shenkRooms.length),
        }
      : { x: 3860, y: 5115 }
  const killedShenk = killSpecificBossesWithParty(driver, {
    areaId: 110,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [479],
    presetDefs: [879],
    waypoints: [
      { x: 3870, y: 5115 },
      shenkCenter,
      { x: 3915, y: 5115 },
      { x: 3870, y: 5075 },
      { x: 3870, y: 5155 },
    ],
    stopWhen: () =>
      (driver.observeQuestWord(1, 35) & 0x0003) !== 0 &&
      (driver.observeQuestWord(2, 35) & 0x0003) !== 0,
    maxFrames: 2600,
  })
  if (!killedShenk) {
    throw new Error(
      `mp-act5: A5Q1 Shenk shared kill failed (p1=0x${driver.observeQuestWord(1, 35).toString(16)} hp=${driver.observePlayer(1).hp}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), p2=0x${driver.observeQuestWord(2, 35).toString(16)})`,
    )
  }
  returnPartyToTown(driver, 109, 'mp-act5 after Shenk')

  // 2. A5Q5 Ancients (`ACT5Q5_CheckAndGrantAncientsRewardInAct5_6FC7C080`):
  //    P1 takes Ancients' Way WP (118) -> locates L120 stairs warp -> casts shared TP right next to stairs ->
  //    P2 joins from Harrogath right at the stairs -> both warp into Arreat Summit (120) -> wake Altar (`Obj 546` + `0x4E22`)
  //    -> defeat Talic/Madawc/Korlic (`540, 541, 542`) WITHOUT casting TP inside L120!
  if (!driver.useWaypoint(1, 118)) {
    throw new Error('mp-act5: P1 failed WP to Ancients Way (118)')
  }
  const l118Rooms = readGeneratedLevelRooms(driver.view(1), 118)
  const l120WarpRoom = l118Rooms.find((r) => r.warps.some((w) => w.destLevelId === 120))
  const l120Warp = l120WarpRoom?.warps.find((w) => w.destLevelId === 120)
  if (l120Warp === undefined) {
    throw new Error('mp-act5: failed to locate L120 warp in Ancients Way (118)')
  }
  const l120WarpRoomCenter = {
    x: l120WarpRoom!.subX + (l120WarpRoom!.subW >> 1),
    y: l120WarpRoom!.subY + (l120WarpRoom!.subH >> 1),
  }
  walkBfsClearingThreats(driver, 1, l120WarpRoomCenter, {
    allowedLevelIds: [118],
    skillId: SKILL_FIRE_BALL,
    stopWhen: () =>
      chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, l120WarpRoomCenter.x, l120WarpRoomCenter.y) <= 8,
    maxFrames: 2200,
  })
  for (let i = 0; i < 20; i++) {
    const p1 = driver.observePlayer(1)
    const threat = listHostileMonstersInArea(driver, 1, 118).find(
      (m) => chebyshevDist(p1.x, p1.y, m.x, m.y) <= 14,
    )
    if (threat === undefined) break
    driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
    driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(8)
  }
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 2, 118, { maxFrames: 450 })) {
    throw new Error('mp-act5: P2 failed to enter P1 Ancients Way (118) stairs TP')
  }
  // Clear any monsters near P2 at the stairs, then send P2 up into Arreat Summit (120) FIRST, then P1!
  for (let i = 0; i < 15; i++) {
    const p2 = driver.observePlayer(2)
    const threat = listHostileMonstersInArea(driver, 1, 118).find(
      (m) => chebyshevDist(p2.x, p2.y, m.x, m.y) <= 14,
    )
    if (threat === undefined) break
    driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
    driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(8)
  }
  if (!driver.walkClientThroughWarp(2, 120, 1200) || !driver.walkClientThroughWarp(1, 120, 1200)) {
    throw new Error(
      `mp-act5: failed warp into Arreat Summit (120) (p1=${driver.observePlayer(1).areaId}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), p2=${driver.observePlayer(2).areaId}@(${driver.observePlayer(2).x},${driver.observePlayer(2).y}))`,
    )
  }
  const altar = findObjectInArea(driver, 1, 120, (o) => o.classId === 546, { maxFrames: 500 })
  if (altar === null) throw new Error('mp-act5: failed to find Ancients Altar (Obj 546)')
  driver.walkClientTo(1, altar.x, altar.y, { arrivalRadius: 3, maxFrames: 200 })
  driver.walkClientTo(2, altar.x + 4, altar.y + 4, { arrivalRadius: 6, maxFrames: 200 })
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, altar.unitId))
  driver.stepFrames(8)
  driver.sendC2s(1, encodeNpcQuestMessage(0xffffffff, 0x4e22))
  driver.stepFrames(25)

  const beatAncients = killSpecificBossesWithParty(driver, {
    areaId: 120,
    casterCid: 1,
    followerCid: 2,
    bossClassIds: [540, 541, 542],
    primarySkillId: SKILL_CHAIN_LIGHTNING,
    altSkillId: SKILL_FIRE_BALL,
    stopWhen: () =>
      (driver.observeQuestWord(1, 39) & 0x0001) !== 0 &&
      (driver.observeQuestWord(2, 39) & 0x0001) !== 0,
    maxFrames: 3200,
  })
  if (!beatAncients) {
    throw new Error(
      `mp-act5: A5Q5 Ancients shared completion failed (p1=0x${driver.observeQuestWord(1, 39).toString(16)}, p2=0x${driver.observeQuestWord(2, 39).toString(16)})`,
    )
  }
  driver.stepFrames(20)

  // 3. A5Q6 Baal (`ACT5Q6_RewardPlayerInAct5PartyCallback_6FC78C90` + `CLIENTS_UpdateCharacterProgression_6FC6A2D0`):
  //    Return to Harrogath -> heal P1 at Malah (`513`) -> P1 takes WSK2 WP (`129`) -> WSK3 (`130`) -> Throne (`131`) ->
  //    clears landing zone & casts shared TP -> P2 joins Throne from Harrogath -> clear 5 waves ->
  //    both enter Worldstone Portal (`Obj 563`) -> kill Baal (`544`)!
  returnPartyToTown(driver, 109, 'mp-act5 after Ancients')
  walkToNpcAndTalk(driver, 1, 513, { fallbackPos: { x: 5078, y: 5027 }, maxFrames: 240 })
  if (!driver.useWaypoint(1, 129)) throw new Error('mp-act5: P1 failed WP to WSK2 (129)')
  if (
    !descendWarpClearingThreats(driver, 1, 130, 2200, SKILL_FIRE_BALL) ||
    !descendWarpClearingThreats(driver, 1, 131, 2200, SKILL_FIRE_BALL)
  ) {
    throw new Error(
      `mp-act5: P1 failed WSK2 -> WSK3 -> Throne (131) (p1=${driver.observePlayer(1).areaId}@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), hp=${driver.observePlayer(1).hp})`,
    )
  }
  // Walk P1 via the central aisle `(15092, 5135)` -> Throne hallway `(15092, 5078)`, bounded to the
  // central corridor so P1 never detours into the east/west side wings of `L131` (`wthrone.ds1`).
  const l131Rooms = readGeneratedLevelRooms(driver.view(1), 131)
  const baalPreset131 = l131Rooms
    .flatMap((r) => r.presets)
    .find((p) => p.unitType === 1 && p.classId === 543)
  const throneTarget: ObservedPoint =
    baalPreset131 !== undefined ? { x: baalPreset131.x, y: baalPreset131.y + 34 } : { x: 15090, y: 5045 }
  const l131Start = driver.observePlayer(1)
  const l131MinX = Math.min(15070, l131Start.x - 6)
  const l131MaxX = Math.max(15112, l131Start.x + 6)
  const allowL131Aisle = (x: number, y: number): boolean =>
    x >= l131MinX && x <= l131MaxX && y >= 5010 && y <= 5295

  const refillAtMalahViaNewTp = (): void => {
    castTownPortalWithRetry(driver, 1)
    if (enterPortalToArea(driver, 1, 109, { maxFrames: 240 })) {
      walkToNpcAndTalk(driver, 1, 513, { fallbackPos: { x: 5078, y: 5027 }, maxFrames: 240 })
      enterPortalToArea(driver, 1, 131, { maxFrames: 300 })
    }
  }
  if (driver.observePlayer(1).hp * 100 < driver.observePlayer(1).maxHp * 80 || driver.observePlayer(1).mana < 150) {
    refillAtMalahViaNewTp()
  }

  for (const stepPt of [
    { x: 15088, y: 5190 },
    { x: 15092, y: 5130 },
    { x: 15092, y: 5102 },
    { x: 15092, y: 5080 },
  ]) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const pCur = driver.observePlayer(1)
      if (chebyshevDist(pCur.x, pCur.y, stepPt.x, stepPt.y) <= 8 || pCur.y <= stepPt.y) break
      if (pCur.hp <= 0 || pCur.animMode === 0 || pCur.animMode === 17) {
        throw new Error(`mp-act5: P1 died in L131 aisle at F${driver.frame} (${pCur.x},${pCur.y})`)
      }
      walkBfsClearingThreats(driver, 1, stepPt, {
        allowedLevelIds: [131],
        skillId: attempt % 2 === 0 ? SKILL_FIRE_BALL : SKILL_FROZEN_ORB,
        skipCombat: attempt >= 6,
        allowPoint: allowL131Aisle,
        stopWhen: () => {
          const c = driver.observePlayer(1)
          return (
            chebyshevDist(c.x, c.y, stepPt.x, stepPt.y) <= 8 ||
            c.y <= stepPt.y ||
            c.hp * 100 < c.maxHp * 60 ||
            c.mana < 28
          )
        },
        maxFrames: 450,
      })
      const pAfter = driver.observePlayer(1)
      if (chebyshevDist(pAfter.x, pAfter.y, stepPt.x, stepPt.y) <= 8 || pAfter.y <= stepPt.y) break
      if (pAfter.hp * 100 < pAfter.maxHp * 65 || pAfter.mana < 36) {
        refillAtMalahViaNewTp()
      }
    }
  }
  if (driver.observePlayer(1).y > 5092) {
    const pFail = driver.observePlayer(1)
    const nearbyFail = listHostileMonstersInArea(driver, 1, 131)
      .filter((m) => chebyshevDist(pFail.x, pFail.y, m.x, m.y) <= 18)
      .slice(0, 8)
      .map((m) => `${m.classId}#${m.unitId}@(${m.x},${m.y})hp=${m.hp}`)
      .join(',')
    throw new Error(
      `mp-act5: P1 did not reach Throne entrance (15092,5080) before TP (p1=@(${pFail.x},${pFail.y}) hp=${pFail.hp} mana=${pFail.mana} frame=${driver.frame} nearby=[${nearbyFail}])`,
    )
  }
  for (let i = 0; i < 30; i++) {
    const p1 = driver.observePlayer(1)
    const threat = listHostileMonstersInArea(driver, 1, 131).find(
      (m) => m.isKillable && m.classId !== 543 && m.classId !== 545 && m.classId !== 559 && chebyshevDist(p1.x, p1.y, m.x, m.y) <= 18,
    )
    if (threat === undefined) break
    driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
    driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, threat.unitId))
    driver.stepFrames(10)
  }
  // Ensure P1 casts a FRESH Throne TP right at the Throne entrance (`y <= 5092`) using a non-empty tbk/tsc!
  const pPreTp = driver.observePlayer(1)
  const tpItems = driver.observeInventory(1).filter((it) => it.code === 'tbk' || it.code === 'tsc')
  const usableTp = tpItems[0]
  if (usableTp === undefined) {
    throw new Error(`mp-act5: P1 has no usable TP scroll/tome at (${pPreTp.x},${pPreTp.y})`)
  }
  driver.stepFrames(8)
  let thronePortalPos: { readonly unitId: number; readonly x: number; readonly y: number } | null = null
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = driver.observePlayer(1)
    if (attempt > 0) {
      driver.walkClientTo(1, cur.x + (attempt % 2 === 1 ? 4 : -4), Math.min(5088, cur.y + 2), {
        arrivalRadius: 2,
        maxFrames: 30,
      })
      driver.stepFrames(6)
    }
    const pNow = driver.observePlayer(1)
    driver.sendC2s(1, encodeUseInventoryItem(usableTp.unitId, pNow.x, pNow.y))
    driver.stepFrames(18)
    const found = findSpawnedPortalInGame(driver, 131, 109, 59, pNow.x, pNow.y)
    if (found !== null && found.y <= 5094) {
      thronePortalPos = found
      break
    }
  }
  if (thronePortalPos === null) {
    const foundAny = findSpawnedPortalInGame(driver, 131, 109, 59)
    throw new Error(
      `mp-act5: P1 failed to move Throne TP to y<=5092 (p1=@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), tpItems=${JSON.stringify(tpItems)}, foundPortal=${JSON.stringify(foundAny)})`,
    )
  }
  if (!enterPortalToArea(driver, 2, 131, { maxFrames: 450 })) {
    throw new Error('mp-act5: P2 failed to enter P1 Throne TP')
  }
  // Step P2 off the Throne TP tile so P2 never obstructs P1's portal pathing during Malah refills.
  driver.walkClientTo(2, Math.min(15112, thronePortalPos.x + 6), thronePortalPos.y + 2, {
    arrivalRadius: 2,
    maxFrames: 40,
  })

  const refillAtMalahViaThroneTp = (castFreshTp: boolean): boolean => {
    // During combat (`castFreshTp=true`), cast a fresh TP at P1's feet for instant 1-step escape;
    // between waves (`castFreshTp=false`), reuse the existing L131 TP to conserve `tbk` scrolls!
    const pStart = driver.observePlayer(1)
    if (pStart.hp <= 0 || pStart.animMode === 0 || pStart.animMode === 17) return false
    if (castFreshTp) {
      const tpNow = driver.observeInventory(1).find((it) => it.code === 'tbk' || it.code === 'tsc')
      if (tpNow !== undefined) {
        driver.sendC2s(1, encodeUseInventoryItem(tpNow.unitId, pStart.x, pStart.y))
        driver.stepFrames(14)
      }
    }
    const pNear = driver.observePlayer(1)
    const portal = findSpawnedPortalInGame(driver, 131, 109, 59, pNear.x, pNear.y) ?? thronePortalPos
    if (portal === null) return false
    for (let s = 0; s < 14; s++) {
      const p = driver.observePlayer(1)
      if (p.areaId === 109) break
      if (p.hp <= 0 || p.animMode === 0 || p.animMode === 17) return false
      if (chebyshevDist(p.x, p.y, portal.x, portal.y) > 4) {
        driver.sendC2s(1, encodeRunToLocation(portal.x, portal.y))
        driver.stepFrames(5)
      } else {
        driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portal.unitId))
        driver.stepFrames(10)
      }
    }
    if (driver.observePlayer(1).areaId !== 109) return false
    walkToNpcAndTalk(driver, 1, 513, { fallbackPos: { x: 5078, y: 5027 }, maxFrames: 240 })
    return enterPortalToArea(driver, 1, 131, { maxFrames: 300 })
  }

  // Top off HP/Mana at Malah right at the safe Throne TP (`y <= 5094`) before stepping north to wake Baal!
  if (driver.observePlayer(1).hp * 100 < driver.observePlayer(1).maxHp * 85 || driver.observePlayer(1).mana < 200) {
    refillAtMalahViaThroneTp(false)
  }
  // Walk straight north 18 subtiles along the center carpet to `(15092, 5062)` (never frontier BFS!).
  driver.walkClientTo(1, throneTarget.x, throneTarget.y, {
    arrivalRadius: 6,
    maxFrames: 160,
    stopWhen: () =>
      driver.observeActiveUnits(1).monsters.some((m) => m.levelId === 131 && m.classId === 543) ||
      chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, throneTarget.x, throneTarget.y) <= 6,
  })
  let sawBaalThrone = driver
    .observeActiveUnits(1)
    .monsters.some((m) => m.levelId === 131 && (m.classId === 543 || m.classId === 559))
  const baalCenter: ObservedPoint =
    baalPreset131 !== undefined ? { x: baalPreset131.x, y: baalPreset131.y } : { x: 15090, y: 5011 }
  const WAVE_BOSS_PRIORITY = new Set<number>([62, 105, 557, 558, 571])
  const CHAIN_LIGHTNING_WAVE = new Set<number>([62, 105, 381, 557, 558, 571, 466])
  let lastMalahRefillFrame = -1000
  let lastOrbFrame = -1000
  let lastKiteFrame = -1000
  let staticCastsInWave = 0
  const waveEndFrame = driver.frame + 14000
  while (driver.frame < waveEndFrame) {
    const waveIterStartFrame = driver.frame
    const p1Throne = driver.observePlayer(1)
    if (p1Throne.hp <= 0 || p1Throne.animMode === 0 || p1Throne.animMode === 17) {
      const nearby = driver
        .observeActiveUnits(1)
        .monsters.filter((m) => m.levelId === 131 && !m.isDead && chebyshevDist(p1Throne.x, p1Throne.y, m.x, m.y) <= 30)
        .slice(0, 8)
        .map((m) => `${m.classId}@(${m.x},${m.y})`)
        .join(',')
      throw new Error(`mp-act5: P1 died during Baal Throne waves at F${driver.frame} (${p1Throne.x},${p1Throne.y}) nearby=[${nearby}]`)
    }
    const p1InvNow = driver.observeInventory(1)
    if (p1Throne.hp * 100 < p1Throne.maxHp * 80) {
      const hpPot = p1InvNow.find(
        (it) => (it.isBelt || it.isInventory) && (it.code.startsWith('hp') || it.code === 'rvs' || it.code === 'rvl'),
      )
      if (hpPot !== undefined) {
        driver.sendC2s(
          1,
          hpPot.isBelt ? encodeUseBeltItem(hpPot.unitId) : encodeUseInventoryItem(hpPot.unitId, p1Throne.x, p1Throne.y),
        )
        driver.stepFrames(4)
        continue
      }
    }
    const activeMons = driver.observeActiveUnits(1).monsters
    const baalThrone = activeMons.find((m) => m.levelId === 131 && m.classId === 543)
    const baalWalk = activeMons.find((m) => m.levelId === 131 && m.classId === 559)
    if (baalThrone !== undefined || baalWalk !== undefined) {
      sawBaalThrone = true
    }
    if (baalWalk !== undefined) {
      // Keep P1 within 16 tiles of `559` so `AI_GeneralFindTargetOrThrottle` walks Baal into `Obj 563`!
      if (chebyshevDist(p1Throne.x, p1Throne.y, baalWalk.x, baalWalk.y) > 16) {
        driver.walkClientTo(1, baalWalk.x, baalWalk.y + 10, { arrivalRadius: 6, maxFrames: 80 })
      }
      if (driver.frame === waveIterStartFrame) {
        driver.stepFrames(15)
      }
      continue
    }
    // `MONAI_BaalThroneThink_6FCC8430_113c` scans radius `0x40` (64 subtiles) around `543:baalthrone`.
    // Keep combat strictly within Baal's 66-subtile scan disc (+ immediate 16-subtile self-defense).
    const scanCenter = baalThrone !== undefined ? { x: baalThrone.x, y: baalThrone.y } : baalCenter
    const hostiles = listHostileMonstersInArea(driver, 1, 131).filter(
      (m) =>
        m.isKillable &&
        m.classId !== 543 &&
        m.classId !== 545 &&
        m.classId !== 559 &&
        m.classId !== 351 &&
        m.classId !== 352 &&
        m.classId !== 353 &&
        (distSq(scanCenter.x, scanCenter.y, m.x, m.y) <= 66 * 66 ||
          distSq(p1Throne.x, p1Throne.y, m.x, m.y) <= 16 * 16),
    )
    const hasManaPot = p1InvNow.some(
      (it) => (it.isBelt || it.isInventory) && (it.code.startsWith('mp') || it.code === 'rvs' || it.code === 'rvl'),
    )
    const needCombatRefill = p1Throne.hp * 100 < p1Throne.maxHp * 78 || (!hasManaPot && p1Throne.mana < 55)
    const needIdleRefill = hostiles.length === 0 && (p1Throne.mana < 180 || p1Throne.hp * 100 < p1Throne.maxHp * 85)
    if (
      (needCombatRefill && driver.frame - lastMalahRefillFrame >= 45) ||
      (needIdleRefill && driver.frame - lastMalahRefillFrame >= 120)
    ) {
      // If enemies are right on top of P1 during emergency combat refill, step away FIRST so
      // `571` Lister cannot stun-lock P1 during the 14-frame TP cast window!
      if (needCombatRefill && hostiles.length > 0) {
        const nearE = hostiles.reduce((b, c) =>
          distSq(p1Throne.x, p1Throne.y, c.x, c.y) < distSq(p1Throne.x, p1Throne.y, b.x, b.y) ? c : b,
        )
        if (chebyshevDist(p1Throne.x, p1Throne.y, nearE.x, nearE.y) <= 8) {
          const corners: readonly ObservedPoint[] = [
            { x: 15072, y: 5040 },
            { x: 15112, y: 5040 },
            { x: 15072, y: 5074 },
            { x: 15112, y: 5074 },
          ]
          const bestCorner = corners.reduce((best, c) =>
            distSq(c.x, c.y, nearE.x, nearE.y) > distSq(best.x, best.y, nearE.x, nearE.y) ? c : best,
          )
          driver.walkClientTo(1, bestCorner.x, bestCorner.y, { arrivalRadius: 3, maxFrames: 24 })
        }
      }
      const ok = refillAtMalahViaThroneTp(needCombatRefill)
      lastMalahRefillFrame = driver.frame
      if (ok) continue
    }
    // Only consider `baalThrone === undefined` as "Baal entered Obj 563" when P1 is actually within
    // Throne observation range (`y <= 5066`), never right after returning from Malah at `y=5088`!
    if (sawBaalThrone && p1Throne.y <= 5066 && baalThrone === undefined && hostiles.length === 0) {
      // Baal has entered Worldstone Chamber (`Obj 563`) — top off at Malah if low before L132!
      const pPre132 = driver.observePlayer(1)
      if (pPre132.hp * 100 < pPre132.maxHp * 85 || pPre132.mana < 150) {
        refillAtMalahViaThroneTp(false)
      }
      driver.stepFrames(20)
      if (enterPortalToArea(driver, 1, 132, { portalClassId: 563, maxFrames: 300 })) {
        break
      }
      continue
    }
    if (hostiles.length > 0) {
      // Kite laterally/away across the Throne floor (`y in [5044..5072]`) whenever ANY hostile is
      // within `<= 10` tiles — NEVER lure Venom Lords/Lister south onto the Throne TP at `y=5088`!
      const closestAny = hostiles.reduce((best, cur) =>
        distSq(p1Throne.x, p1Throne.y, cur.x, cur.y) < distSq(p1Throne.x, p1Throne.y, best.x, best.y)
          ? cur
          : best,
      )
      const closestDist = chebyshevDist(p1Throne.x, p1Throne.y, closestAny.x, closestAny.y)
      // Cap Static Field (`42`) to 3 casts per wave on `558` Ventar; never stand in melee range of
      // `571` Lister (whose Smite-like stun/knockback locks P1 in place).
      if (
        staticCastsInWave < 3 &&
        closestDist <= 6 &&
        closestAny.maxHp > 0 &&
        closestAny.hp * 100 > closestAny.maxHp * 35 &&
        p1Throne.hp * 100 >= p1Throne.maxHp * 76 &&
        p1Throne.mana >= 12 &&
        closestAny.classId === 558
      ) {
        driver.selectSkill(1, 'right', SKILL_STATIC_FIELD)
        driver.sendC2s(1, encodeRightSkillOnLocation(closestAny.x, closestAny.y))
        staticCastsInWave++
        driver.stepFrames(9)
        continue
      }
      const kiteCooldown = closestAny.classId === 571 ? 12 : 28
      if ((closestDist <= 10 && driver.frame - lastKiteFrame >= kiteCooldown) || p1Throne.y < 5030) {
        // Pick the Throne floor corner that maximizes separation from `closestAny` without walking through it!
        const corners: readonly ObservedPoint[] = [
          { x: 15072, y: 5038 },
          { x: 15112, y: 5038 },
          { x: 15072, y: 5072 },
          { x: 15112, y: 5072 },
        ]
        const dxAway = p1Throne.x - closestAny.x
        const dyAway = p1Throne.y - closestAny.y
        const scored = corners
          .map((c) => {
            const dot = (c.x - p1Throne.x) * dxAway + (c.y - p1Throne.y) * dyAway
            const dEnemy = Math.sqrt(distSq(c.x, c.y, closestAny.x, closestAny.y))
            return { c, score: dEnemy + (dot > 0 ? 20 : -20) }
          })
          .sort((a, b) => b.score - a.score)
        const kitePt = scored[0]!.c
        driver.walkClientTo(1, kitePt.x, kitePt.y, {
          arrivalRadius: 3,
          maxFrames: 22,
        })
        lastKiteFrame = driver.frame
      }
      const pAfterKite = driver.observePlayer(1)
      const grid131 = readLoadedCollisionGrid(driver.view(1))
      // Prefer targets with clear LOS, then wave bosses (`62, 105, 557, 558, 571`), then closest!
      hostiles.sort(
        (a, b) =>
          (hasClearLine(grid131, pAfterKite.x, pAfterKite.y, a.x, a.y, MISSILE_LOS_COLLIDE_MASK_113C) ? 0 : 1) -
            (hasClearLine(grid131, pAfterKite.x, pAfterKite.y, b.x, b.y, MISSILE_LOS_COLLIDE_MASK_113C) ? 0 : 1) ||
          (WAVE_BOSS_PRIORITY.has(a.classId) ? 0 : 1) - (WAVE_BOSS_PRIORITY.has(b.classId) ? 0 : 1) ||
          distSq(pAfterKite.x, pAfterKite.y, a.x, a.y) - distSq(pAfterKite.x, pAfterKite.y, b.x, b.y),
      )
      const tgt = hostiles[0]!
      const wantOrb =
        driver.frame - lastOrbFrame >= 50 &&
        pAfterKite.mana >= 42 &&
        (hostiles.length >= 2 || tgt.classId === 571)
      const useChainLit = !wantOrb && CHAIN_LIGHTNING_WAVE.has(tgt.classId)
      const skillToUse = wantOrb
        ? SKILL_FROZEN_ORB
        : useChainLit
          ? SKILL_CHAIN_LIGHTNING
          : SKILL_FIRE_BALL
      const minManaNeeded = wantOrb ? 42 : useChainLit ? 36 : 18
      if (pAfterKite.mana < minManaNeeded) {
        const pot = p1InvNow.find(
          (it) => (it.isBelt || it.isInventory) && (it.code.startsWith('mp') || it.code === 'rvs' || it.code === 'rvl'),
        )
        if (pot !== undefined) {
          driver.sendC2s(1, pot.isBelt ? encodeUseBeltItem(pot.unitId) : encodeUseInventoryItem(pot.unitId, pAfterKite.x, pAfterKite.y))
          driver.stepFrames(5)
          continue
        }
        driver.stepFrames(18)
        continue
      }
      const clearLos = hasClearLine(
        grid131,
        pAfterKite.x,
        pAfterKite.y,
        tgt.x,
        tgt.y,
        MISSILE_LOS_COLLIDE_MASK_113C,
      )
      const curDistToTgt = chebyshevDist(pAfterKite.x, pAfterKite.y, tgt.x, tgt.y)
      if (curDistToTgt > 19 || !clearLos) {
        // Short bounded direct step inside the Throne floor (`x in [15072..15112], y in [5028..5072]`)
        // — never calls frontier BFS, and never `continue`s on 0-frame arrival so it cannot spin!
        const stepX = Math.max(15072, Math.min(15112, tgt.x))
        const stepY = Math.max(5028, Math.min(5072, tgt.y + 12))
        if (chebyshevDist(pAfterKite.x, pAfterKite.y, stepX, stepY) > 3) {
          driver.walkClientTo(1, stepX, stepY, { arrivalRadius: 3, maxFrames: 25 })
        } else if (!clearLos) {
          // Monster is tucked behind a pillar; step closer toward target X/Y to clear pillar LOS.
          const closerY = Math.max(5020, Math.min(5072, tgt.y + 6))
          driver.walkClientTo(1, stepX, closerY, { arrivalRadius: 2, maxFrames: 20 })
        }
      }
      driver.selectSkill(1, 'right', skillToUse)
      driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, tgt.unitId))
      if (wantOrb) lastOrbFrame = driver.frame
      driver.stepFrames(10)
    } else {
      staticCastsInWave = 0
      // Between waves, hold safe south stand-off anchor `(15090, 5045)` — inside Baal's `aidist=35`
      // wake range so every wave & `543 -> 559` morph triggers promptly, while 21 subtiles south of wave spawn!
      if (chebyshevDist(p1Throne.x, p1Throne.y, throneTarget.x, throneTarget.y) > 6 || p1Throne.y < 5036) {
        driver.walkClientTo(1, throneTarget.x, throneTarget.y, { arrivalRadius: 4, maxFrames: 45 })
      } else {
        driver.stepFrames(20)
      }
    }
    if (driver.frame === waveIterStartFrame) {
      driver.stepFrames(15)
    }
  }
  if (driver.observePlayer(1).areaId !== 132) {
    if (!enterPortalToArea(driver, 1, 132, { portalClassId: 563, maxFrames: 300 })) {
      const activeM = driver.observeActiveUnits(1).monsters.filter((m) => m.levelId === 131 && !m.isDead)
      const baalList = activeM.filter((m) => m.classId === 543 || m.classId === 559)
      const hallMons = activeM.filter((m) => m.y <= 5130 && m.isKillable)
      const p563 = driver.observeActiveUnits(1).objects.find((o) => o.levelId === 131 && o.classId === 563)
      throw new Error(
        `mp-act5: P1 failed to enter Worldstone Chamber (Obj 563 -> L132) (sawBaal=${sawBaalThrone}, frame=${driver.frame}, p1=@(${driver.observePlayer(1).x},${driver.observePlayer(1).y}), baal=${baalList.map((m) => `${m.classId}@(${m.x},${m.y})`).join(',')}, hall=${hallMons.slice(0, 10).map((m) => `${m.classId}@(${m.x},${m.y})`).join(',')}, p563=${JSON.stringify(p563 ?? null)})`,
      )
    }
  }
  // Leave partied P2 in Act 5 OUTSIDE Worldstone Chamber (`L132`) while P1 kills Baal (`544`):
  // Pass 1 (`0x6FC799E0`) rewards P1 inside `L132` (`0x6FC78BE0`), then Pass 2 (`0x6FC7AB00 ->
  // ACT5Q6_RewardPlayerInAct5PartyCallback_6FC78C90`) sees P2 in Act 5 (`act == 4`) with bit 0/1
  // unset, grants P2 `q40` bits 0 & 13, AND invokes `CLIENTS_UpdateCharacterProgression_6FC6A2D0`!
  const p2PreBaal = driver.observePlayer(2)
  if (p2PreBaal.hp <= 0 || p2PreBaal.animMode === 0 || p2PreBaal.animMode === 17) {
    for (let w = 0; w < 60 && driver.observePlayer(2).animMode !== 17; w++) driver.stepFrame()
    driver.sendC2s(2, encodeResurrectPlayer())
    driver.stepFrames(12)
  }
  const p2Act5Outside = driver.observePlayer(2)
  if (p2Act5Outside.act !== 4 || p2Act5Outside.areaId === 132) {
    throw new Error(
      `mp-act5: expected P2 in Act 5 outside L132 during Baal kill (got act=${p2Act5Outside.act}, area=${p2Act5Outside.areaId})`,
    )
  }

  // Dedicated Worldstone Chamber (L132) Baal (`544`) fight:
  // Static Field (`42`) shreds 2P Normal Baal down to <15% HP in ~8 casts, Malah TP refills
  // via P1's chamber TP if HP/Mana dip, and lv20 Fire Ball (`47`) finishes Baal for dual Slayer!
  const baalEndFrame = driver.frame + 4500
  let lastBaalMalahFrame = -1000
  let staticOnBaalCasts = 0
  while (driver.frame < baalEndFrame) {
    if (
      (driver.observeQuestWord(1, 40) & 0x0001) !== 0 &&
      (driver.observeQuestWord(2, 40) & 0x0001) !== 0
    ) {
      break
    }
    const iterStart = driver.frame
    const p1 = driver.observePlayer(1)
    if (p1.hp <= 0 || p1.animMode === 0 || p1.animMode === 17) {
      throw new Error(`mp-act5: P1 died fighting Baal in L132 at F${driver.frame} (${p1.x},${p1.y})`)
    }
    if (
      driver.frame - lastBaalMalahFrame >= 80 &&
      (p1.hp * 100 < p1.maxHp * 65 || p1.mana < 45)
    ) {
      const tp132 = driver.observeInventory(1).find((it) => it.code === 'tbk' || it.code === 'tsc')
      if (tp132 !== undefined) {
        driver.sendC2s(1, encodeUseInventoryItem(tp132.unitId, p1.x, p1.y))
        driver.stepFrames(14)
      }
      if (enterPortalToArea(driver, 1, 109, { maxFrames: 240 })) {
        walkToNpcAndTalk(driver, 1, 513, { fallbackPos: { x: 5078, y: 5027 }, maxFrames: 240 })
        enterPortalToArea(driver, 1, 132, { maxFrames: 300 })
      }
      lastBaalMalahFrame = driver.frame
      continue
    }
    const baal = driver
      .observeActiveUnits(1)
      .monsters.find((m) => m.levelId === 132 && !m.isDead && m.hp > 0 && m.classId === 544)
    if (baal === undefined) {
      driver.walkClientTo(1, 15134, 5900, {
        arrivalRadius: 8,
        maxFrames: 180,
        stopWhen: () =>
          driver
            .observeActiveUnits(1)
            .monsters.some((m) => m.levelId === 132 && !m.isDead && m.hp > 0 && m.classId === 544),
      })
      if (driver.frame === iterStart) driver.stepFrames(12)
      continue
    }
    const dBaal = chebyshevDist(p1.x, p1.y, baal.x, baal.y)
    const wantStatic =
      staticOnBaalCasts < 10 && baal.maxHp > 0 && baal.hp * 100 > baal.maxHp * 15
    if (wantStatic) {
      if (dBaal > 6) {
        driver.walkClientTo(1, baal.x, baal.y, {
          arrivalRadius: 5,
          maxFrames: 60,
          stopWhen: () => chebyshevDist(driver.observePlayer(1).x, driver.observePlayer(1).y, baal.x, baal.y) <= 6,
        })
      }
      driver.selectSkill(1, 'right', SKILL_STATIC_FIELD)
      driver.sendC2s(1, encodeRightSkillOnLocation(baal.x, baal.y))
      staticOnBaalCasts++
      driver.stepFrames(9)
    } else {
      const grid132 = readLoadedCollisionGrid(driver.view(1))
      const los = hasClearLine(grid132, p1.x, p1.y, baal.x, baal.y, MISSILE_LOS_COLLIDE_MASK_113C)
      if (dBaal > 16 || !los) {
        driver.walkClientTo(1, baal.x, baal.y, {
          arrivalRadius: 10,
          maxFrames: 60,
          stopWhen: () => {
            const c = driver.observePlayer(1)
            return (
              chebyshevDist(c.x, c.y, baal.x, baal.y) <= 14 &&
              hasClearLine(readLoadedCollisionGrid(driver.view(1)), c.x, c.y, baal.x, baal.y, MISSILE_LOS_COLLIDE_MASK_113C)
            )
          },
        })
      }
      driver.selectSkill(1, 'right', SKILL_FIRE_BALL)
      driver.sendC2s(1, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, baal.unitId))
      driver.stepFrames(10)
    }
    if (driver.frame === iterStart) driver.stepFrames(10)
  }
  const killedBaal =
    (driver.observeQuestWord(1, 40) & 0x0001) !== 0 &&
    (driver.observeQuestWord(2, 40) & 0x0001) !== 0
  if (!killedBaal) {
    const baalRem = driver.observeActiveUnits(1).monsters.find((m) => m.levelId === 132 && m.classId === 544)
    throw new Error(
      `mp-act5: A5Q6 Baal shared kill failed (p1=0x${driver.observeQuestWord(1, 40).toString(16)}, p2=0x${driver.observeQuestWord(2, 40).toString(16)}, baal=${baalRem ? `${baalRem.hp}/${baalRem.maxHp}@(${baalRem.x},${baalRem.y})` : 'none'})`,
    )
  }
  driver.stepFrames(40)

  driver.sendC2s(1, encodeRequestQuestLog())
  driver.sendC2s(2, encodeRequestQuestLog())
  driver.stepFrames(8)

  console.log(
    `[mp-2p-act5-shenk-ancients-baal] p1(q35=0x${driver.observeQuestWord(1, 35).toString(16)},q39=0x${driver.observeQuestWord(1, 39).toString(16)},q40=0x${driver.observeQuestWord(1, 40).toString(16)}) p2(q35=0x${driver.observeQuestWord(2, 35).toString(16)},q39=0x${driver.observeQuestWord(2, 39).toString(16)},q40=0x${driver.observeQuestWord(2, 40).toString(16)}) frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-2p-act5-shenk-ancients-baal',
    'MP-WORLD #12: 2-client Act 5 shared Shenk (A5Q1), Arreat Summit Ancients (A5Q5), Throne waves & shared Baal kill (A5Q6) with dual Slayer progression',
  )
}

// ============================================================================
// MP-WORLD #13: `mp-3p-hell-combat-immune-xp`
// ============================================================================
export function recordMp3pHellCombatImmuneXp(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 2, // HELL!
    playersX: 1,
    maxFrames: 9000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'Oracle',
        charClass: 3,
        areaId: 1,
        saveName: 'k9-rules-hell-pal-conviction.d2s',
        d2sBytes: loadOracleSave('k9/k9-rules-hell-pal-conviction.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpHellNec',
        charClass: 2,
        areaId: 1,
        saveName: 'mp-hell-nec.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-nec.d2s'),
      },
      {
        clientId: 3,
        joinFrame: 6,
        charName: 'MpHellSorc',
        charClass: 1,
        areaId: 1,
        saveName: 'mp-hell-sorc.d2s',
        d2sBytes: loadOracleSave('mp/mp-hell-sorc.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2) // F8
  formParty(driver, 1, [2, 3])
  const p3FireRes = driver.observeStat(3, STAT_FIRERESIST, 0)

  // All 3 walk into Hell Blood Moor (`L2`) and find a Hell Fire Immune monster (`ResFi >= 100`, e.g. Fallen!).
  if (!driver.walkClientToOutdoorLevel(1, 2, 700)) {
    throw new Error('mp-3p-hell: P1 failed to enter Hell Blood Moor')
  }
  if (!driver.walkClientToOutdoorLevel(2, 2, 700) || !driver.walkClientToOutdoorLevel(3, 2, 700)) {
    throw new Error('mp-3p-hell: P2/P3 failed to enter Hell Blood Moor')
  }

  let fireImmune: ObservedMonster | undefined
  const rooms = readGeneratedLevelRooms(driver.view(1), 2)
  for (const r of rooms) {
    const cx = r.subX + (r.subW >> 1)
    const cy = r.subY + (r.subH >> 1)
    driver.walkClientTo(1, cx, cy, {
      arrivalRadius: 6,
      maxFrames: 120,
      stopWhen: () =>
        listHostileMonstersInArea(driver, 1, 2).some(
          (m) => readMonsterResist(driver, m.unitId, STAT_FIRERESIST) >= 100,
        ),
    })
    fireImmune = listHostileMonstersInArea(driver, 1, 2).find(
      (m) => readMonsterResist(driver, m.unitId, STAT_FIRERESIST) >= 100,
    )
    if (fireImmune !== undefined) break
  }
  if (fireImmune === undefined) {
    throw new Error('mp-3p-hell: could not locate a Hell Fire Immune monster in Blood Moor')
  }

  // Gather P2 (Necro) and P3 (Sorc) near the Fire Immune monster while P1 stays back momentarily (no Conviction yet).
  driver.walkClientTo(1, fireImmune.x + 18, fireImmune.y, { arrivalRadius: 4, maxFrames: 150 })
  driver.walkClientTo(2, fireImmune.x + 6, fireImmune.y + 4, { arrivalRadius: 4, maxFrames: 300 })
  driver.walkClientTo(3, fireImmune.x + 6, fireImmune.y - 4, { arrivalRadius: 4, maxFrames: 300 })

  // 1. Pre-break probe: P3 casts Fire Ball at Fire Immune monster -> 0 damage!
  const targetBefore = driver
    .observeActiveUnits(3)
    .monsters.find((m) => m.unitId === fireImmune!.unitId)
  if (targetBefore === undefined || targetBefore.isDead) {
    throw new Error('mp-3p-hell: Fire Immune target vanished before probe')
  }
  const resBeforeBreak = readMonsterResist(driver, targetBefore.unitId, STAT_FIRERESIST)
  driver.selectSkill(3, 'right', SKILL_FIRE_BALL)
  driver.sendC2s(3, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, targetBefore.unitId))
  driver.stepFrames(14)

  // 2. Cooperative cross-player immunity break: P1 activates Conviction (#123) and walks in range,
  //    AND P2 casts Lower Resist (#91) on the target!
  driver.selectSkill(1, 'right', SKILL_CONVICTION)
  driver.walkClientTo(1, targetBefore.x + 4, targetBefore.y, { arrivalRadius: 4, maxFrames: 180 })
  driver.selectSkill(2, 'right', SKILL_LOWER_RESIST)
  driver.sendC2s(2, encodeRightSkillOnLocation(targetBefore.x, targetBefore.y))
  driver.stepFrames(35) // Let Conviction aura pulse + Lower Resist apply!

  const resAfterBreak = readMonsterResist(driver, targetBefore.unitId, STAT_FIRERESIST)
  if (resAfterBreak >= 100) {
    throw new Error(
      `mp-3p-hell: Conviction + Lower Resist did not break Fire Immunity (${resBeforeBreak} -> ${resAfterBreak})`,
    )
  }

  // 3. Post-break kill by P3 (Static Field + Fire Ball with LOS tracking) -> verify damage + 3P Hell shared XP!
  const xpBeforeKill = [1, 2, 3].map((c) => driver.observeExp(c))
  for (let i = 0; i < 32; i++) {
    const cur = driver
      .observeActiveUnits(3)
      .monsters.find((m) => m.unitId === targetBefore.unitId)
    if (cur === undefined || cur.isDead || cur.hp <= 0) break
    // Keep P1 (Conviction) and P3 (Sorc) near the moving Hell monster and re-apply Lower Resist every 8 casts.
    const p1Now = driver.observePlayer(1)
    if (chebyshevDist(p1Now.x, p1Now.y, cur.x, cur.y) > 8) {
      driver.walkClientTo(1, cur.x + 3, cur.y, { arrivalRadius: 4, maxFrames: 60 })
    }
    const p3Now = driver.observePlayer(3)
    if (chebyshevDist(p3Now.x, p3Now.y, cur.x, cur.y) > 9) {
      driver.walkClientTo(3, cur.x + 4, cur.y - 3, { arrivalRadius: 5, maxFrames: 60 })
    }
    if (i % 8 === 7) {
      driver.selectSkill(2, 'right', SKILL_LOWER_RESIST)
      driver.sendC2s(2, encodeRightSkillOnLocation(cur.x, cur.y))
      driver.stepFrames(8)
    }
    if (i < 2) {
      driver.selectSkill(3, 'right', SKILL_STATIC_FIELD)
      driver.sendC2s(3, encodeRightSkillOnLocation(cur.x, cur.y))
    } else {
      driver.selectSkill(3, 'right', SKILL_FIRE_BALL)
      driver.sendC2s(3, encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, cur.unitId))
    }
    driver.stepFrames(14)
  }
  const xpAfterKill = [1, 2, 3].map((c) => driver.observeExp(c))
  if (xpAfterKill[2]! <= xpBeforeKill[2]!) {
    throw new Error(
      `mp-3p-hell: P3 failed to kill broken Fire Immune for Hell XP (${xpBeforeKill[2]} -> ${xpAfterKill[2]})`,
    )
  }

  // 4. Hell 10% PvM death XP loss + teammate-covered corpse recovery (`75%` lost XP restored)!
  //    Walk P3 directly next to a live Hell monster and stand still until killed.
  const p3XpPreDeath = driver.observeExp(3)
  let killerMon = listHostileMonstersInArea(driver, 3, 2)[0]
  if (killerMon === undefined) {
    for (const r of rooms) {
      driver.walkClientTo(3, r.subX + (r.subW >> 1), r.subY + (r.subH >> 1), {
        arrivalRadius: 6,
        maxFrames: 120,
        stopWhen: () => listHostileMonstersInArea(driver, 3, 2).length > 0,
      })
      killerMon = listHostileMonstersInArea(driver, 3, 2)[0]
      if (killerMon !== undefined) break
    }
  }
  if (killerMon === undefined) throw new Error('mp-3p-hell: no live Hell monster for P3 death XP test')
  // Move P1 & P2 slightly away so monsters focus P3.
  driver.walkClientTo(1, killerMon.x + 18, killerMon.y + 18, { arrivalRadius: 5, maxFrames: 150 })
  driver.walkClientTo(2, killerMon.x + 18, killerMon.y + 16, { arrivalRadius: 5, maxFrames: 150 })
  for (let attempt = 0; attempt < 25; attempt++) {
    const p3 = driver.observePlayer(3)
    if (p3.hp <= 0 || p3.animMode === 0 || p3.animMode === 17) break
    const curK = listHostileMonstersInArea(driver, 3, 2)[0]
    if (curK !== undefined && chebyshevDist(p3.x, p3.y, curK.x, curK.y) > 2) {
      driver.walkClientTo(3, curK.x, curK.y, { arrivalRadius: 1, maxFrames: 60 })
    }
    driver.stepFrames(20)
  }
  for (let w = 0; w < 60 && driver.observePlayer(3).animMode !== 0x11; w++) {
    driver.stepFrame()
  }
  const p3Dead = driver.observePlayer(3)
  const p3XpPostDeath = driver.observeExp(3)
  if (p3Dead.animMode !== 0x11 || p3XpPostDeath >= p3XpPreDeath) {
    throw new Error(
      `mp-3p-hell: P3 did not suffer Hell 10% death XP loss (mode=${p3Dead.animMode}, xp=${p3XpPreDeath}->${p3XpPostDeath})`,
    )
  }
  const deathPos = { x: p3Dead.x, y: p3Dead.y }

  // P3 respawns (`C2S 0x41`), P1 casts TP near P3's corpse, P3 enters P1's TP and recovers corpse!
  driver.sendC2s(3, encodeResurrectPlayer())
  driver.stepFrames(16)
  const corpseId = observeFirstCorpseUnitId(driver, 3)
  if (corpseId === 0) throw new Error('mp-3p-hell: P3 corpse missing after C2S 0x41 respawn')
  driver.walkClientTo(1, deathPos.x + 2, deathPos.y + 2, { arrivalRadius: 4, maxFrames: 200 })
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 3, 2)) {
    throw new Error('mp-3p-hell: P3 failed to enter P1 Blood Moor TP for corpse recovery')
  }
  driver.walkClientTo(3, deathPos.x, deathPos.y, { arrivalRadius: 3, maxFrames: 180 })
  driver.sendC2s(3, encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, corpseId))
  driver.stepFrames(14)

  const p3XpRecovered = driver.observeExp(3)
  if (p3XpRecovered <= p3XpPostDeath) {
    throw new Error(
      `mp-3p-hell: P3 corpse recovery did not restore 75% lost Hell XP (${p3XpPostDeath} -> ${p3XpRecovered})`,
    )
  }

  // P2 leaves mid-game (`C2S 0x69`).
  driver.leaveClient(2, 12)
  driver.stepFrames(10)

  console.log(
    `[mp-3p-hell-combat-immune-xp] p3FireRes=${p3FireRes} resBreak=${resBeforeBreak}->${resAfterBreak} p3Xp=${p3XpPreDeath}->${p3XpPostDeath}->${p3XpRecovered} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-3p-hell-combat-immune-xp',
    'MP-WORLD #13: 3-client Hell difficulty (-100 resists), cooperative Paladin Conviction + Necro Lower Resist breaking Fire Immunity for Sorc, 3P Hell XP, 10% Hell PvM death XP loss + shared TP corpse recovery, and C2S 0x69 leave',
  )
}

// ============================================================================
// MP-WORLD #14: `mp-2p-cross-act-tp-wp-restrictions`
// ============================================================================
export function recordMpCrossActTpWpRestrictions(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const driver = new MultiClientBotDriver({
    seed: DEFAULT_SEED,
    difficulty: 0,
    playersX: 1,
    maxFrames: 6000,
    resolveAreaBootstrap,
    clients: [
      {
        clientId: 1,
        joinFrame: 2,
        charName: 'Oracle',
        charClass: 1,
        areaId: 1,
        saveName: 'k8b-cow-ready.d2s',
        d2sBytes: loadOracleSave('k8/k8b-cow-ready.d2s'),
      },
      {
        clientId: 2,
        joinFrame: 4,
        charName: 'MpHostThree',
        charClass: 1,
        areaId: 75,
        saveName: 'mp-world-host-a3.d2s',
        d2sBytes: loadOracleSave('mp/mp-world-host-a3.d2s'),
      },
    ],
  })

  driver.stepUntilAllJoined(2) // F6: P1 in Act 1 L1, P2 in Act 3 L75!
  const p1Id = driver.getPlayerUnitId(1)
  const p2Id = driver.getPlayerUnitId(2)

  // 1. Cross-Act party formation + `S2C 0x7F` cross-Act area sync (`L75 -> L40 -> L1`) via `C2S 0x49`!
  formParty(driver, 1, [2])
  driver.stepFrames(25)

  if (!driver.useWaypoint(2, 40, 450)) {
    throw new Error('mp-cross-act: P2 failed WP Act 3 (75) -> Act 2 (40)')
  }
  driver.stepFrames(25)
  if (!driver.useWaypoint(2, 1, 450)) {
    throw new Error('mp-cross-act: P2 failed WP Act 2 (40) -> Act 1 (1)')
  }
  driver.stepFrames(16)

  // 2. Anti-TPPK + Hostile TP entry restriction:
  //    Both P1 and P2 walk to Blood Moor (2) and each opens a TP (`Obj 59`), then return to Town (1).
  //    P1 declares hostility on P2 (`0x5D btn=4 val=1`) -> `D2Game` auto-destroys P1's own TP
  //    (`PLAYER_DestroyPlayerTownPortalPair_6FC586F0`), while P2's TP remains in town ->
  //    P1 attempts to enter hostile P2's TP -> REJECTED!
  if (!driver.walkClientToOutdoorLevel(1, 2, 700) || !driver.walkClientToOutdoorLevel(2, 2, 700)) {
    throw new Error('mp-cross-act: failed to enter Blood Moor (2)')
  }
  const p2TpInBm = driver.castTownPortal(2)
  castTownPortalWithRetry(driver, 1)
  if (!enterPortalToArea(driver, 1, 1) || !enterPortalToArea(driver, 2, 1)) {
    throw new Error('mp-cross-act: failed to return through Blood Moor TPs')
  }
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 1, p2Id))
  driver.stepFrames(10)

  const p2TownTp = findObjectInArea(driver, 1, 1, (o) => o.classId === 59 && o.portalDestLevelId === 2, {
    maxFrames: 200,
  })
  if (p2TownTp === null) {
    throw new Error(`mp-cross-act: could not locate P2 Town Portal in Rogue Encampment (bmTp=${p2TpInBm})`)
  }
  driver.walkClientTo(1, p2TownTp.x, p2TownTp.y, { arrivalRadius: 3, maxFrames: 200 })
  driver.sendC2s(1, encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, p2TownTp.unitId))
  driver.stepFrames(12)
  if (driver.observePlayer(1).areaId !== 1) {
    throw new Error('mp-cross-act: hostile P1 was improperly allowed to enter P2 Town Portal!')
  }

  // 3. Mutually unhostile -> P2 takes Act 1 WP to Act 2 (`40`) -> P1 takes Act 1 WP to Act 2 (`40`) ->
  //    re-party in Lut Gholein -> P2 takes WP to Act 3 (`75`) and leaves (`C2S 0x69`)!
  driver.sendC2s(1, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 0, p2Id))
  driver.stepFrames(4)
  driver.sendC2s(2, encodePlayerRelationship(C2S_RELATION_BUTTON_HOSTILE, 0, p1Id))
  driver.stepFrames(6)

  if (!driver.useWaypoint(2, 40, 450)) {
    throw new Error('mp-cross-act: P2 failed WP Act 1 (1) -> Act 2 (40)')
  }
  if (!driver.useWaypoint(1, 40, 450)) {
    throw new Error('mp-cross-act: P1 failed WP Act 1 (1) -> Act 2 (40)')
  }
  formParty(driver, 1, [2])
  driver.stepFrames(12)

  if (!driver.useWaypoint(2, 75, 450)) {
    throw new Error('mp-cross-act: P2 failed WP Act 2 (40) -> Act 3 (75)')
  }
  driver.stepFrames(20)
  driver.leaveClient(2, 12)
  driver.stepFrames(10)

  console.log(
    `[mp-2p-cross-act-tp-wp-restrictions] p1FinalArea=${driver.observePlayer(1).areaId} frames=${driver.frame}`,
  )
  return driver.finishAndExport(
    'mp-2p-cross-act-tp-wp-restrictions',
    'MP-WORLD #14: 2-client cross-Act join (A1 + A3), cross-Act C2S 0x49 WP jumps with S2C 0x7F area sync, hostile TP entry refusal, cross-Act rendezvous in Lut Gholein, and mid-game C2S 0x69 leave',
  )
}
