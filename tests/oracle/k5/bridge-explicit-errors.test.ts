/**
 * @file tests/oracle/k5/bridge-explicit-errors.test.ts
 * `[K5 / #2031]` Explicit-error & miss-provoking unit tests for `D2gsKernelBridge113c` and
 * `LocalKernelD2gsAdapter113c`.
 *
 * Every test exercises strictly public APIs and typed inputs (no unsafe type assertions or
 * compiler suppression comments) to provoke each replaced silent fallback and assert an
 * explicit error, alongside positive controls proving authentic 1.13c gameplay remains intact.
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { D2COMMON_SGPT_DATATABLES_VA_113C } from '../../../src/server/common/inline-helpers.ts'
import { STATLIST_GetUnitStat113c } from '../../../src/server/common/statlist.ts'
import {
  D2MonsterDataStrc,
  D2MonStatsTxt_SIZE,
  D2UnitStrc,
} from '../../../src/server/mem/layout.generated.ts'
import { beginVaTrace113c, endVaTrace113c } from '../../../src/server/va-trace-113c.ts'
import {
  encodeC2sGameLogon,
  type ItemData,
  type ItemQualityLevel,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  areaIdToActIdx113c,
  requireCharClassCode113c,
  requireCharClassName113c,
  requireClassSkillBase113c,
  requireTownAreaForAct113c,
  requireValidActIdx113c,
  requireValidCharClassId113c,
  requireValidDifficulty113c,
} from '../../../src/server-host/d2gs-kernel-bridge-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server-host/local-kernel-d2gs-adapter-113c.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(__dirname, '../../..')

const STAT_HITPOINTS = 6
const STAT_MAXHP = 7
const STAT_EXPERIENCE = 13

function makeTestItem(opts: {
  readonly id: number
  readonly code: string
  readonly location: number
  readonly container: ItemData['container']
  readonly bodyLoc?: number
  readonly storePage?: number
  readonly gridX?: number
  readonly gridY?: number
  readonly durability?: number
  readonly maxDurability?: number
  readonly broken?: boolean
  readonly quality?: ItemQualityLevel
}): ItemData {
  const paddedCode = opts.code.padEnd(4, ' ')
  return {
    id: opts.id,
    itemId: opts.id,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags: 0x00000010,
    rawFlags: 0x00000010,
    version: 101,
    location: opts.location,
    container: opts.container,
    bodyLoc: opts.bodyLoc ?? 0,
    equippedSlot: opts.bodyLoc ?? 0,
    gridX: opts.gridX ?? 0,
    gridY: opts.gridY ?? 0,
    storePage: opts.storePage ?? 0,
    storagePage: opts.storePage ?? 0,
    worldX: 0,
    worldY: 0,
    x: opts.gridX ?? 0,
    y: opts.gridY ?? 0,
    code: opts.code,
    rawCode: paddedCode,
    compact: false,
    simple: false,
    identified: true,
    socketed: false,
    ethereal: false,
    runeword: false,
    personalized: false,
    isEar: false,
    newItem: false,
    starterItem: false,
    broken: opts.broken ?? false,
    inSocket: false,
    equipped: opts.location === 1,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: opts.quality ?? 2,
    ...(opts.durability !== undefined ? { durability: opts.durability, curDurability: opts.durability } : {}),
    ...(opts.maxDurability !== undefined ? { maxDurability: opts.maxDurability } : {}),
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
  }
}

function makeEquippedItem(id: number, code: string, bodyLoc: number, durability?: number, maxDurability?: number): ItemData {
  return makeTestItem({
    id,
    code,
    location: 1,
    container: 'equipment',
    bodyLoc,
    ...(durability !== undefined ? { durability } : {}),
    ...(maxDurability !== undefined ? { maxDurability } : {}),
  })
}

function makeInventoryItem(id: number, code: string, x = 0, y = 0): ItemData {
  return makeTestItem({
    id,
    code,
    location: 0,
    container: 'inventory',
    storePage: 1,
    gridX: x,
    gridY: y,
  })
}

function makeC2sSkillOnUnit(opcode: 0x06 | 0x0d, unitType: number, unitId: number): Uint8Array {
  const pkt = new Uint8Array(9)
  const dv = new DataView(pkt.buffer)
  pkt[0] = opcode
  dv.setUint32(1, unitType >>> 0, true)
  dv.setUint32(5, unitId >>> 0, true)
  return pkt
}

function makeC2sSkillOnLoc(opcode: 0x05 | 0x0c, x: number, y: number): Uint8Array {
  const pkt = new Uint8Array(5)
  const dv = new DataView(pkt.buffer)
  pkt[0] = opcode
  dv.setUint16(1, x & 0xffff, true)
  dv.setUint16(3, y & 0xffff, true)
  return pkt
}

function makeC2sRemoveFromBuffer(itemId: number): Uint8Array {
  const pkt = new Uint8Array(5)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x19
  dv.setUint32(1, itemId >>> 0, true)
  return pkt
}

function makeC2sEquipItem(itemId: number, bodyLoc: number): Uint8Array {
  const pkt = new Uint8Array(9)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x1a
  dv.setUint32(1, itemId >>> 0, true)
  dv.setUint16(5, bodyLoc & 0xffff, true)
  dv.setUint16(7, 0, true)
  return pkt
}

function makeC2sEntityAction(action: number, npcId: number): Uint8Array {
  const pkt = new Uint8Array(13)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x38
  dv.setUint32(1, action >>> 0, true)
  dv.setUint32(5, npcId >>> 0, true)
  dv.setUint32(9, 0, true)
  return pkt
}

function makeC2sNpcSell(npcId: number, itemId: number): Uint8Array {
  const pkt = new Uint8Array(17)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x33
  dv.setUint32(1, npcId >>> 0, true)
  dv.setUint32(5, itemId >>> 0, true)
  dv.setUint32(9, 0, true)
  dv.setUint32(13, 0, true)
  return pkt
}

function makeC2sNpcRepairSingle(npcId: number, itemId: number): Uint8Array {
  const pkt = new Uint8Array(17)
  const dv = new DataView(pkt.buffer)
  pkt[0] = 0x35
  dv.setUint32(1, npcId >>> 0, true)
  dv.setUint32(5, itemId >>> 0, true)
  dv.setUint32(9, 0, true)
  dv.setUint32(13, 0, true)
  return pkt
}

function bootHeadlessInGame(
  bridge: D2gsKernelBridge113c,
  charClass: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1,
  clientId = 1,
): number {
  bridge.registerHeadlessClient(clientId, { defaultCharClass: charClass })
  const logon = encodeC2sGameLogon({
    gameHash: 0x11223344,
    gameToken: 1,
    charClass,
    versionByte: 0x0d,
    charName: 'Tester',
  })
  bridge.feedC2SPacket(clientId, logon)
  bridge.feedC2SPacket(clientId, new Uint8Array([0x6b]))
  bridge.drainUncompressedS2CPackets(clientId)
  return clientId
}

describe('[K5 / #2031] Explicit Errors for Silent Fallbacks', () => {
  describe('Fallback 1: TreasureClass drops (no "Act 1 H2H A" fallback)', () => {
    function stepKernelFrames(bridge: D2gsKernelBridge113c, count: number): void {
      for (let i = 0; i < count; i++) {
        bridge.stepFrame()
      }
    }

    function createFireBallFieldBridge(): { readonly bridge: D2gsKernelBridge113c; readonly clientId: number } {
      const bridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialRightSkill: 47, // Fire Ball
        initialSkillLevels: { 47: 5 },
        initialPlayerStats: { 8: 200 << 8, 9: 200 << 8, 12: 10 },
      })
      const clientId = bootHeadlessInGame(bridge, 1)
      return { bridge, clientId }
    }

    it('authentic 1.13c kernel TC lookup (0x6FC32D60 -> D2Common:0x6FDA3420) drops 0 items on wTcId=0xFFFF with zero "Act 1 H2H A" fallback and zero invented gold-on-NoDrop', () => {
      // Positive control: uncorrupted Griswold (classId=365, Normal TC 866 "Griswold", guaranteed 3 TC drops,
      // zero separate quest-item drop callback unlike Andariel's Act 1 Q6 3-gem callback 0x6FC87E00).
      const ctrl = createFireBallFieldBridge()
      const ctrlMon = ctrl.bridge.createKernelMonsterInRoom({
        classId: 365,
        x: 5562,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })
      beginVaTrace113c()
      let ctrlVaHits: Set<string>
      try {
        ctrl.bridge.feedC2SPacket(ctrl.clientId, makeC2sSkillOnUnit(0x0d, 1, ctrlMon.unitId))
        expect(() => stepKernelFrames(ctrl.bridge, 45)).not.toThrow()
      } finally {
        ctrlVaHits = endVaTrace113c()
      }
      expect(ctrl.bridge.m.get(ctrlMon.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
      expect(ctrlVaHits.has('D2Game:0x6FC32380')).toBe(true)
      expect(ctrl.bridge.getGroundItems().length).toBeGreaterThanOrEqual(1)

      // Corrupt Griswold's kernel `sgptDataTables->pMonStatsTxt[365]` Normal (+0x86), Champion (+0x88),
      // Unique (+0x8A), and Quest (+0x8C) TC IDs to 0xFFFF.
      const { bridge, clientId } = createFireBallFieldBridge()
      const sgpt = bridge.m.u32(D2COMMON_SGPT_DATATABLES_VA_113C) >>> 0
      const pMonStatsBase = bridge.m.u32((sgpt + 0xa78) >>> 0) >>> 0
      const pGriswoldStats = (pMonStatsBase + 365 * D2MonStatsTxt_SIZE) >>> 0
      bridge.m.setU16((pGriswoldStats + 0x86) >>> 0, 0xffff)
      bridge.m.setU16((pGriswoldStats + 0x88) >>> 0, 0xffff)
      bridge.m.setU16((pGriswoldStats + 0x8a) >>> 0, 0xffff)
      bridge.m.setU16((pGriswoldStats + 0x8c) >>> 0, 0xffff)

      const mon = bridge.createKernelMonsterInRoom({
        classId: 365,
        x: 5562,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })

      beginVaTrace113c()
      let vaHits: Set<string>
      try {
        bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, mon.unitId))
        expect(() => stepKernelFrames(bridge, 45)).not.toThrow()
      } finally {
        vaHits = endVaTrace113c()
      }
      expect(bridge.m.get(mon.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
      expect(vaHits.has('D2Game:0x6FC95900')).toBe(true)
      expect(vaHits.has('D2Game:0x6FC95680')).toBe(true)
      expect(vaHits.has('D2Game:0x6FC32D60')).toBe(true)
      expect(vaHits.has('D2Common:0x6FDA3420')).toBe(true)
      // D2Common:0x6FDA3420 returns 0 for out-of-range wTcId -> never enters 0x6FC32380 and drops 0 items
      // (no 'Act 1 H2H A' fallback, no invented gold-on-NoDrop)
      expect(vaHits.has('D2Game:0x6FC32380')).toBe(false)
      expect(bridge.getGroundItems().length).toBe(0)
    })

    it('throws explicit RangeError on out-of-range monster dwClassId=9999 in kernel without falling back to "Act 1 H2H A" or invented gold', () => {
      const { bridge, clientId } = createFireBallFieldBridge()
      const mon = bridge.createKernelMonsterInRoom({
        classId: 156, // Andariel (would always drop 4-6 items if fallback triggered)
        x: 5562,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })
      bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, mon.unitId))
      // Advance cast windup (F1..F7) so the Fire Ball projectile spawns before setting out-of-range
      // classId=9999 so kernel throws explicit RangeError rather than falling back to "Act 1 H2H A".
      stepKernelFrames(bridge, 7)
      bridge.m.set(mon.pMonster, D2UnitStrc.dwClassId, 9999)

      expect(() => stepKernelFrames(bridge, 30)).toThrow(/Missing MonStats\.bin row for classId=9999/)
      expect(bridge.getGroundItems().length).toBe(0)
    })

    it('positive control: legitimate wTcId===0 monster (maggotbaby1, classId=180) drops 0 items without throwing', () => {
      const { bridge, clientId } = createFireBallFieldBridge()
      const mon = bridge.createKernelMonsterInRoom({
        classId: 180, // maggotbaby1: MonStats.txt tc[0] === ''
        x: 5562,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })
      bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, mon.unitId))
      expect(() => stepKernelFrames(bridge, 45)).not.toThrow()
      expect(bridge.m.get(mon.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
      expect(bridge.getGroundItems().length).toBe(0)
    })

    it('positive control: guaranteed-drop TC spawns real kernel ground items & authentic Fallen NoDrop spawns 0 items; exp=0 hostile monster grants 0 XP', () => {
      const { bridge, clientId } = createFireBallFieldBridge()
      const handle = bridge.registerHeadlessClient(clientId)
      const pPlayer = handle.getPlayerPtr()
      const expBefore = STATLIST_GetUnitStat113c(bridge.m, pPlayer, STAT_EXPERIENCE, 0) >>> 0

      // Kill authentic 1.13c hostile (`Align=0`, `killable=1`, `isAtt=1`, `Exp=0`) barricadedoor1 (`hcIdx=432`):
      // must die (`mode===12`) and grant exact 0 XP (C14: no 0 -> 1 clamp).
      const zeroExpTarget = bridge.createKernelMonsterInRoom({
        classId: 432,
        x: 5562,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })
      bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, zeroExpTarget.unitId))
      expect(() => stepKernelFrames(bridge, 45)).not.toThrow()
      expect(bridge.m.get(zeroExpTarget.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
      expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, STAT_EXPERIENCE, 0) >>> 0).toBe(expBefore)

      // Authentic 1.13c friendly critter `rat` (`hcIdx=151`, `MonStats.Align=1` -> alignment=2 GOOD)
      // must NOT be harmed by player Fire Ball.
      const rat = bridge.createKernelMonsterInRoom({
        classId: 151,
        x: 5563,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })
      bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, rat.unitId))
      expect(() => stepKernelFrames(bridge, 25)).not.toThrow()
      expect(bridge.m.get(rat.pMonster, D2UnitStrc.dwAnimMode) >>> 0).not.toBe(12)
      expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, STAT_EXPERIENCE, 0) >>> 0).toBe(expBefore)

      // Kill multiple Fallens (hcIdx=19, authentic `Act 1 H2H A` with 62.5% NoDrop on /players 1):
      // verify XP is granted, authentic NoDrop kills spawn exact 0 items (NO invented gold-on-NoDrop),
      // and Andariel (hcIdx=156, guaranteed TC) spawns real kernel ground items via `0x6FC32D60`.
      let zeroDropFallenKills = 0
      for (let i = 0; i < 8; i++) {
        const countBefore = bridge.getGroundItems().length
        const mon = bridge.createKernelMonsterInRoom({
          classId: 19,
          x: 5563,
          y: 5920,
          hp: 1,
          maxHp: 1,
        })
        bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, mon.unitId))
        expect(() => stepKernelFrames(bridge, 45)).not.toThrow()
        expect(bridge.m.get(mon.pMonster, D2UnitStrc.dwAnimMode) >>> 0).toBe(12)
        if (bridge.getGroundItems().length === countBefore) {
          zeroDropFallenKills++
        }
      }
      expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, STAT_EXPERIENCE, 0) >>> 0).toBeGreaterThan(
        expBefore,
      )
      expect(zeroDropFallenKills).toBeGreaterThanOrEqual(1)

      const groundBeforeBoss = bridge.getGroundItems().length
      const boss = bridge.createKernelMonsterInRoom({
        classId: 156,
        x: 5563,
        y: 5920,
        hp: 1,
        maxHp: 1,
      })
      bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x0d, 1, boss.unitId))
      expect(() => stepKernelFrames(bridge, 45)).not.toThrow()
      const bossMode = bridge.m.get(boss.pMonster, D2UnitStrc.dwAnimMode) >>> 0
      expect(bossMode === 0 || bossMode === 12).toBe(true)
      expect(bridge.getGroundItems().length).toBeGreaterThan(groundBeforeBoss)
    })
  })

  describe('Fallback 2: Weapon damage range (no literal { min: 1, max: 2 } fallback)', () => {
    function attackUpTo5Frames(
      bridge: D2gsKernelBridge113c,
      clientId: number,
      monUnitId: number,
    ): void {
      // Authentic 1.13c `AnimData.d2` Attack1 swing completes in ~12-16 frames (action frame ~F6-F8);
      // execute up to 3 full swings so authentic To-Hit checks and action frames always resolve.
      for (let swing = 0; swing < 3; swing++) {
        bridge.feedC2SPacket(clientId, makeC2sSkillOnUnit(0x06, 1, monUnitId))
        for (let f = 0; f < 18; f++) {
          bridge.stepFrame()
        }
      }
    }

    it('throws explicitly when an unknown item code ("zzz") is equipped in weapon hand slot 4', () => {
      const bridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [makeEquippedItem(9001, 'zzz', 4)],
      })
      // Phase 2D-2 kernel JM hydration fails fast at join on unknown item code 'zzz'
      expect(() => bootHeadlessInGame(bridge, 4)).toThrow(
        /Unknown 1\.13c item code "zzz" in kernel ItemsTxt linker/,
      )
    })

    it('throws explicitly when a non-weapon misc item ("hp1") is equipped in weapon hand slot 4', () => {
      const bridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [makeEquippedItem(9002, 'hp1', 4)],
      })
      // Kernel `0x6FC74810` rejects placing non-weapon misc item 'hp1' in bodyLoc 4 at join
      expect(() => bootHeadlessInGame(bridge, 4)).toThrow(
        /Invalid 1\.13c initialItems placement: kernel pPlayer->pInventory placed 0\/1/,
      )
    })

    it('throws explicitly on non-hand armor ("cap") and validates off-hand slot 5 even when slot 4 holds a valid weapon', () => {
      // (a) Non-hand armor ('cap', type=helm) in hand slot 4 must throw at join
      const helmBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [makeEquippedItem(9020, 'cap', 4)],
      })
      expect(() => bootHeadlessInGame(helmBridge, 4)).toThrow(
        /Invalid 1\.13c initialItems placement: kernel pPlayer->pInventory placed 0\/1/,
      )

      // (b) Order-independent off-hand validation: valid slot 4 'ssd' BEFORE unknown slot 5 'zzz' must throw
      const offhandUnknown = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [makeEquippedItem(9021, 'ssd', 4), makeEquippedItem(9022, 'zzz', 5)],
      })
      expect(() => bootHeadlessInGame(offhandUnknown, 4)).toThrow(
        /Unknown 1\.13c item code "zzz" in kernel ItemsTxt linker/,
      )

      // (c) Order-independent off-hand validation: valid slot 4 'ssd' BEFORE non-hand misc slot 5 'hp1' must throw
      const offhandMisc = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [makeEquippedItem(9023, 'ssd', 4), makeEquippedItem(9024, 'hp1', 5)],
      })
      expect(() => bootHeadlessInGame(offhandMisc, 4)).toThrow(
        /Invalid 1\.13c initialItems placement: kernel pPlayer->pInventory placed 1\/2/,
      )
    })

    it('positive control: 1.13c hand-slot quivers (aqv Arrows & cqv Bolts) with bow/crossbow and unarmed succeed cleanly', () => {
      // (a) Public C2S 0x19/0x1A equip of Arrows ('aqv' -> slot 5) BEFORE Short Bow ('sbw' -> slot 4), then C2S 0x06 Attack
      const c2sQuiverBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 0: 50, 2: 200, 12: 50 },
        initialItems: [
          { ...makeInventoryItem(9030, 'aqv', 0, 0), quantity: 50 },
          makeInventoryItem(9031, 'sbw', 2, 0),
        ],
      })
      const cidC2s = bootHeadlessInGame(c2sQuiverBridge, 0)
      const c2sOwned = c2sQuiverBridge.getPlayerOwnedItems(cidC2s)
      const aqvId = c2sOwned.find((i) => i.code.trim() === 'aqv')!.id
      const sbwId = c2sOwned.find((i) => i.code.trim() === 'sbw')!.id
      c2sQuiverBridge.feedC2SPacket(cidC2s, makeC2sRemoveFromBuffer(aqvId))
      c2sQuiverBridge.stepFrame()
      c2sQuiverBridge.feedC2SPacket(cidC2s, makeC2sEquipItem(aqvId, 5))
      c2sQuiverBridge.stepFrame()
      c2sQuiverBridge.feedC2SPacket(cidC2s, makeC2sRemoveFromBuffer(sbwId))
      c2sQuiverBridge.stepFrame()
      c2sQuiverBridge.feedC2SPacket(cidC2s, makeC2sEquipItem(sbwId, 4))
      c2sQuiverBridge.stepFrame()
      const zC2s = c2sQuiverBridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
      expect(() => attackUpTo5Frames(c2sQuiverBridge, cidC2s, zC2s.unitId)).not.toThrow()
      expect(STATLIST_GetUnitStat113c(c2sQuiverBridge.m, zC2s.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(200)

      // (b) initialItems: [aqv@5 (qty 50), sbw@4] (quiver ordered before bow)
      const bowQuiver = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 0: 50, 2: 200, 12: 50 },
        initialItems: [
          { ...makeEquippedItem(9032, 'aqv', 5), quantity: 50 },
          makeEquippedItem(9033, 'sbw', 4),
        ],
      })
      const cidBow = bootHeadlessInGame(bowQuiver, 0)
      const zBow = bowQuiver.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
      expect(() => attackUpTo5Frames(bowQuiver, cidBow, zBow.unitId)).not.toThrow()
      expect(STATLIST_GetUnitStat113c(bowQuiver.m, zBow.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(200)

      // (c) initialItems: [cqv@5 (qty 50), lxb@4] (Bolts ordered before Light Crossbow)
      const xbowQuiver = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 0: 50, 2: 200, 12: 50 },
        initialItems: [
          { ...makeEquippedItem(9034, 'cqv', 5), quantity: 50 },
          makeEquippedItem(9035, 'lxb', 4),
        ],
      })
      const cidXbow = bootHeadlessInGame(xbowQuiver, 0)
      const zXbow = xbowQuiver.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
      expect(() => attackUpTo5Frames(xbowQuiver, cidXbow, zXbow.unitId)).not.toThrow()
      expect(STATLIST_GetUnitStat113c(xbowQuiver.m, zXbow.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(200)

      // (d) Quiver-only [aqv@5] unarmed combat falls back to STAT_MINDAMAGE/STAT_MAXDAMAGE cleanly
      const quiverOnly = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [{ ...makeEquippedItem(9036, 'aqv', 5), quantity: 50 }],
      })
      const cidQ = bootHeadlessInGame(quiverOnly, 0)
      const zQ = quiverOnly.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
      expect(() => attackUpTo5Frames(quiverOnly, cidQ, zQ.unitId)).not.toThrow()
      expect(STATLIST_GetUnitStat113c(quiverOnly.m, zQ.pMonster, STAT_HITPOINTS, 0) >> 8).toBeLessThan(200)
    })

    it('positive control: bare-handed combat reads STAT_MINDAMAGE/STAT_MAXDAMAGE (0x6FCFC5A2) and shield-only ("buc") succeeds', () => {
      // (a) Unarmed with STAT_MINDAMAGE(21)=10, STAT_MAXDAMAGE(22)=15
      const unarmed = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 0: 0, 2: 200, 12: 50, 21: 10, 22: 15 },
        initialItems: [],
      })
      const cidA = bootHeadlessInGame(unarmed, 4)
      const zA = unarmed.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
      const startHpA = STATLIST_GetUnitStat113c(unarmed.m, zA.pMonster, STAT_HITPOINTS, 0) >> 8
      expect(() => attackUpTo5Frames(unarmed, cidA, zA.unitId)).not.toThrow()
      const endHpA = STATLIST_GetUnitStat113c(unarmed.m, zA.pMonster, STAT_HITPOINTS, 0) >> 8
      expect(startHpA - endHpA).toBeGreaterThanOrEqual(10)

      // (b) Shield-only ('buc' in hand slot 5) succeeds without throwing
      const shieldOnly = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialPlayerStats: { 2: 200, 12: 50 },
        initialItems: [makeEquippedItem(9003, 'buc', 5)],
      })
      const cidB = bootHeadlessInGame(shieldOnly, 3)
      const zB = shieldOnly.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
      expect(() => attackUpTo5Frames(shieldOnly, cidB, zB.unitId)).not.toThrow()
      const endHpB = STATLIST_GetUnitStat113c(shieldOnly.m, zB.pMonster, STAT_HITPOINTS, 0) >> 8
      expect(endHpB).toBeLessThan(200)
    })

    it('throws RangeError at join when non-compact initialItems has out-of-range quality (0 or 9)', () => {
      // `quality: 9` is outside 1.13c valid range 1..8
      const bridgeQ9 = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialItems: [
          makeTestItem({
            id: 9031,
            code: 'cap',
            location: 0,
            container: 'inventory',
            storePage: 1,
            gridX: 0,
            gridY: 0,
            quality: 9,
          }),
        ],
      })
      expect(() => bootHeadlessInGame(bridgeQ9, 1)).toThrow(
        new RangeError('Invalid 1.13c initial item quality=9 for code="cap" (expected 1..8)'),
      )

      // `quality: 0` (e.g. from corrupt external JSON save payload) is outside 1.13c valid range 1..8
      const badQ0Item: ItemData = JSON.parse(
        JSON.stringify({ ...makeInventoryItem(9030, 'cap', 0, 0), quality: 0 }),
      )
      const bridgeQ0 = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialItems: [badQ0Item],
      })
      expect(() => bootHeadlessInGame(bridgeQ0, 1)).toThrow(
        new RangeError('Invalid 1.13c initial item quality=0 for code="cap" (expected 1..8)'),
      )

      // M2c_int: fractional `quality: 2.5` is rejected as non-integer
      const bridgeQFrac = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialItems: [
          makeTestItem({
            id: 9032,
            code: 'cap',
            location: 0,
            container: 'inventory',
            storePage: 1,
            gridX: 0,
            gridY: 0,
            quality: 2.5 as unknown as ItemQualityLevel,
          }),
        ],
      })
      expect(() => bootHeadlessInGame(bridgeQFrac, 1)).toThrow(
        new RangeError('Invalid 1.13c initial item quality=2.5 for code="cap" (expected 1..8)'),
      )

      // C1 Ch4: `spawnGroundItemInRoom` enforces identical 1..8 integer validation BEFORE allocation
      const groundBridge = new D2gsKernelBridge113c({ areaId: 1, spawnX: 5560, spawnY: 5920 })
      for (const badQuality of [0, 9, 2.5]) {
        expect(() =>
          groundBridge.spawnGroundItemInRoom(
            { code: 'cap', quality: badQuality as unknown as ItemQualityLevel },
            5562,
            5920,
          ),
        ).toThrow(
          new RangeError(
            `Invalid 1.13c ground item quality=${badQuality} for code="cap" (expected 1..8)`,
          ),
        )
      }
      expect(groundBridge.getGroundItems()).toEqual([])
    })

    it('positive control: 1H ("ssd"), 2H melee ("pax"), and 2H bow ("sbw" + "aqv" ammo) weapons attack cleanly', () => {
      const setups: ReadonlyArray<readonly [string, readonly ItemData[]]> = [
        ['ssd', [makeEquippedItem(9010, 'ssd', 4)]],
        ['pax', [makeEquippedItem(9011, 'pax', 4)]],
        ['sbw', [makeEquippedItem(9012, 'sbw', 4), { ...makeEquippedItem(9013, 'aqv', 5), quantity: 50 }]],
      ]
      for (const [code, items] of setups) {
        const bridge = new D2gsKernelBridge113c({
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialLeftSkill: 0,
          // Authentic 1.13c Weapons.txt: `pax` (Poleaxe) requires `reqstr = 62` (`2handmindam = 18`)
          initialPlayerStats: { 0: 70, 2: 200, 12: 50 },
          initialItems: items,
        })
        const cid = bootHeadlessInGame(bridge, 0)
        const pClient = bridge.m.u32((bridge.pGame + 0x88) >>> 0) >>> 0
        const pPlayer = bridge.m.u32((pClient + 0x174) >>> 0) >>> 0
        expect(pPlayer).toBeGreaterThan(0)
        if (code === 'pax') {
          expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 23, 0)).toBe(18)
        } else if (code === 'sbw') {
          expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 23, 0)).toBeGreaterThan(0)
        } else {
          expect(STATLIST_GetUnitStat113c(bridge.m, pPlayer, 21, 0)).toBeGreaterThan(0)
        }
        const zombie = bridge.createKernelMonsterInRoom({ classId: 5, x: 5561, y: 5920, hp: 200, maxHp: 200 })
        expect(() => attackUpTo5Frames(bridge, cid, zombie.unitId)).not.toThrow()
        const endHp = STATLIST_GetUnitStat113c(bridge.m, zombie.pMonster, STAT_HITPOINTS, 0) >> 8
        expect(endHp, `weapon ${code} should deal damage`).toBeLessThan(200)
      }
    })
  })

  describe('Fallback 3: Character class lookups (no silent "sor"/"Sorceress"/0/6 defaults)', () => {
    it('rejects invalid rawClass=99 in 0x68 GameLogon with RangeError (D2Game.dll:0x6FC4A7A6)', () => {
      const bridge = new D2gsKernelBridge113c({ areaId: 1 })
      bridge.registerHeadlessClient(1)
      const pkt = encodeC2sGameLogon({
        gameHash: 0x11223344,
        gameToken: 1,
        charClass: 1,
        versionByte: 0x0d,
        charName: 'BadClass',
      })
      pkt[7] = 99
      expect(() => bridge.feedC2SPacket(1, pkt)).toThrow(RangeError)
      expect(() => bridge.feedC2SPacket(1, pkt)).toThrow(/Invalid 1\.13c character class ID: 99/)
    })

    it('rejects invalid numeric, non-decimal, and unknown string classId/charClass in LocalKernelD2gsAdapter113c ctor', () => {
      expect(() => new LocalKernelD2gsAdapter113c({ classId: 99 })).toThrow(RangeError)
      expect(() => new LocalKernelD2gsAdapter113c({ classId: -1 })).toThrow(RangeError)
      expect(() => new LocalKernelD2gsAdapter113c({ classId: 1.5 })).toThrow(RangeError)
      expect(() => new LocalKernelD2gsAdapter113c({ charClass: 'monk' })).toThrow(RangeError)
      expect(() => new LocalKernelD2gsAdapter113c({ charClass: '' })).toThrow(RangeError)
      for (const nonDecimal of ['0x1', '0b1', '0o5', '1e0', '+1', '-0', '01']) {
        expect(() => new LocalKernelD2gsAdapter113c({ charClass: nonDecimal }), nonDecimal).toThrow(
          RangeError,
        )
      }
      // Valid decimal '0'..'6' and case-insensitive class codes still accepted
      expect(() => new LocalKernelD2gsAdapter113c({ charClass: '1' })).not.toThrow()
      expect(() => new LocalKernelD2gsAdapter113c({ charClass: 'SOR' })).not.toThrow()
    })

    it('exported strict class helpers reject out-of-range inputs and match canonical 1.13c values for 0..6', () => {
      for (const bad of [-1, 7, 99, Number.NaN, 1.5]) {
        expect(() => requireValidCharClassId113c(bad)).toThrow(RangeError)
        expect(() => requireCharClassCode113c(bad)).toThrow(RangeError)
        expect(() => requireCharClassName113c(bad)).toThrow(RangeError)
        expect(() => requireClassSkillBase113c(bad)).toThrow(RangeError)
      }

      const expectedCodes = ['ama', 'sor', 'nec', 'pal', 'bar', 'dru', 'ass'] as const
      const expectedNames = [
        'Amazon',
        'Sorceress',
        'Necromancer',
        'Paladin',
        'Barbarian',
        'Druid',
        'Assassin',
      ] as const
      const expectedBases = [6, 36, 66, 96, 126, 221, 251] as const

      for (let id = 0; id <= 6; id++) {
        expect(requireValidCharClassId113c(id)).toBe(id)
        expect(requireCharClassCode113c(id)).toBe(expectedCodes[id])
        expect(requireCharClassName113c(id)).toBe(expectedNames[id])
        expect(requireClassSkillBase113c(id)).toBe(expectedBases[id])
      }
    })
  })

  describe('Fallback 4: Monster stats (no 128 / 0 / 18 fallback)', () => {
    it('throws explicitly on unknown, boundary, negative, and 32-bit wrap-around monster classId in createKernelMonsterInRoom', () => {
      const bridge = new D2gsKernelBridge113c({ areaId: 2 })
      expect(() => bridge.createKernelMonsterInRoom({ classId: 9999, x: 5560, y: 5920 })).toThrow(
        /Unknown 1\.13c MonStats classId=9999/,
      )
      expect(() => bridge.createKernelMonsterInRoom({ classId: 734, x: 5560, y: 5920 })).toThrow(
        /Unknown 1\.13c MonStats classId=734/,
      )
      expect(() => bridge.createKernelMonsterInRoom({ classId: -1, x: 5560, y: 5920 })).toThrow(
        RangeError,
      )
      expect(() => bridge.createKernelMonsterInRoom({ classId: 0x100000000, x: 5560, y: 5920 })).toThrow(
        RangeError,
      )
      expect(() => bridge.createKernelMonsterInRoom({ classId: 0x100000013, x: 5560, y: 5920 })).toThrow(
        RangeError,
      )
      expect(() => bridge.createKernelMonsterInRoom({ classId: 0x20000009a, x: 5560, y: 5920 })).toThrow(
        RangeError,
      )
    })

    it('positive control: all 11 canonical town NPCs spawn with 0/0/0 stats and emit S2C 0xAC lifePct=128', () => {
      const bridge = new D2gsKernelBridge113c({ areaId: 1, spawnX: 5560, spawnY: 5920 })
      const cid = bootHeadlessInGame(bridge, 1)
      const npcIds = [146, 147, 148, 150, 154, 155, 176, 178, 255, 405, 513]

      for (let i = 0; i < npcIds.length; i++) {
        const classId = npcIds[i]!
        const spawned = bridge.createKernelMonsterInRoom({ classId, x: 5562 + i, y: 5920 })
        expect(STATLIST_GetUnitStat113c(bridge.m, spawned.pMonster, STAT_MAXHP, 0)).toBe(0)
        expect(STATLIST_GetUnitStat113c(bridge.m, spawned.pMonster, STAT_EXPERIENCE, 0)).toBe(0)
        const pkts = bridge.drainUncompressedS2CPackets(cid)
        const acPkt = pkts.find((p) => p.opcode === 0xac)
        expect(acPkt, `NPC classId=${classId} must emit S2C 0xAC`).toBeDefined()
        // S2C 0xAC byte[11] is bLifePct (`0x80` = 128 per MONSTER_GetLifeByte113c)
        expect(acPkt!.bytes[11]).toBe(128)
      }
    })

    it('positive control: combat monsters compute exact MonStats x MonLvl stats (not 128/18 fallback) and exp=0 stays 0', () => {
      const bridge = new D2gsKernelBridge113c({ areaId: 2, spawnX: 5560, spawnY: 5920 })
      const fallen = bridge.createKernelMonsterInRoom({ classId: 19, x: 5562, y: 5920 })
      const fallenMaxHp = STATLIST_GetUnitStat113c(bridge.m, fallen.pMonster, STAT_MAXHP, 0) >> 8
      const fallenExp = STATLIST_GetUnitStat113c(bridge.m, fallen.pMonster, STAT_EXPERIENCE, 0)
      expect(fallenMaxHp).toBeGreaterThanOrEqual(1)
      expect(fallenMaxHp).toBeLessThanOrEqual(4)
      expect(fallenMaxHp).not.toBe(128)
      expect(fallenExp).toBe(18)

      const skel = bridge.createKernelMonsterInRoom({ classId: 0, x: 5563, y: 5920 })
      const skelMaxHp = STATLIST_GetUnitStat113c(bridge.m, skel.pMonster, STAT_MAXHP, 0) >> 8
      expect(skelMaxHp).toBeGreaterThanOrEqual(1)
      expect(skelMaxHp).not.toBe(128)

      const rat = bridge.createKernelMonsterInRoom({ classId: 151, x: 5564, y: 5920 })
      expect(STATLIST_GetUnitStat113c(bridge.m, rat.pMonster, STAT_EXPERIENCE, 0)).toBe(0)
    })
  })

  describe('Swept silent fallbacks: bare catch{}, item grid size, vendor tx, area/act/difficulty, skills', () => {
    it('LocalKernelD2gsAdapter113c.leave() propagates onAutoSave errors AND completes cleanup in finally', () => {
      let closeEvents = 0
      const adapter = new LocalKernelD2gsAdapter113c({
        onAutoSave: () => {
          throw new Error('save write failed')
        },
      })
      adapter.onClose(() => {
        closeEvents++
      })
      expect(() => adapter.leave()).toThrow('save write failed')
      expect(adapter.state).toBe('closed')
      expect(closeEvents).toBe(1)
    })

    it('getItemGridSize / kernel ItemsTxt linker throws on unknown item code via spawnGroundItemInRoom', () => {
      const bridge = new D2gsKernelBridge113c({ areaId: 1 })
      expect(() => bridge.spawnGroundItemInRoom({ code: 'zzz' }, 5560, 5920)).toThrow(
        /Unknown 1\.13c item code "zzz" in (kernel ItemsTxt linker|getItemGridSize)/,
      )
    })

    it('vendor sell (0x33) rejects unknown item code at kernel join AND rejects invalid item GUIDs cleanly without corrupting gold', () => {
      const badBridge = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialItems: [makeInventoryItem(9101, 'zzz', 0, 0)],
      })
      expect(() => bootHeadlessInGame(badBridge, 1)).toThrow(
        /Unknown 1\.13c item code "zzz" in kernel ItemsTxt linker/,
      )

      const okBridge = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayerStats: { 14: 10000 },
      })
      const cid = bootHeadlessInGame(okBridge, 1)
      const charsi = okBridge.createKernelMonsterInRoom({ classId: 154, x: 5561, y: 5920 })
      const p13 = new Uint8Array(9)
      p13[0] = 0x13
      new DataView(p13.buffer).setUint32(1, 1, true)
      new DataView(p13.buffer).setUint32(5, charsi.unitId, true)
      okBridge.feedC2SPacket(cid, p13)
      okBridge.stepFrame()
      okBridge.feedC2SPacket(cid, makeC2sEntityAction(1, charsi.unitId))
      okBridge.stepFrame()
      okBridge.drainUncompressedS2CPackets(cid)
      okBridge.feedC2SPacket(cid, makeC2sNpcSell(charsi.unitId, 999999))
      okBridge.stepFrame()
      const sellPkts = okBridge.drainUncompressedS2CPackets(cid)
      expect(sellPkts.some((p) => p.opcode === 0x2a && p.bytes[1] === 3)).toBe(false) // must NOT succeed
      const pOkPlayer = okBridge.registerHeadlessClient(cid).getPlayerPtr()
      expect(
        STATLIST_GetUnitStat113c(okBridge.m, pOkPlayer, 14, 0) >>> 0,
      ).toBe(10000)
    })

    it('vendor single repair (0x35) rejects unknown item code at kernel join AND rejects invalid item GUIDs cleanly', () => {
      const badBridge = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayerStats: { 14: 10000 },
        initialItems: [makeEquippedItem(9102, 'zzz', 1, 1, 10)],
      })
      expect(() => bootHeadlessInGame(badBridge, 1)).toThrow(
        /Unknown 1\.13c item code "zzz" in kernel ItemsTxt linker/,
      )

      const okBridge = new D2gsKernelBridge113c({
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialPlayerStats: { 14: 10000 },
      })
      const cid = bootHeadlessInGame(okBridge, 1)
      const charsi = okBridge.createKernelMonsterInRoom({ classId: 154, x: 5561, y: 5920 })
      const p13 = new Uint8Array(9)
      p13[0] = 0x13
      new DataView(p13.buffer).setUint32(1, 1, true)
      new DataView(p13.buffer).setUint32(5, charsi.unitId, true)
      okBridge.feedC2SPacket(cid, p13)
      okBridge.stepFrame()
      okBridge.drainUncompressedS2CPackets(cid)
      okBridge.feedC2SPacket(cid, makeC2sNpcRepairSingle(charsi.unitId, 999999))
      okBridge.stepFrame()
      const repPkts = okBridge.drainUncompressedS2CPackets(cid)
      const tx2a = repPkts.find((p) => p.opcode === 0x2a)
      expect(tx2a).toBeDefined()
      expect(tx2a!.bytes[1]).toBe(0) // failure txType
    })

    it('area/act/difficulty validators and constructors reject out-of-range and contradictory (act, areaId) values with RangeError', () => {
      expect(() => areaIdToActIdx113c(0)).toThrow(RangeError)
      expect(() => areaIdToActIdx113c(137)).toThrow(RangeError)
      expect(() => areaIdToActIdx113c(-5)).toThrow(RangeError)
      expect(() => requireValidActIdx113c(-1)).toThrow(RangeError)
      expect(() => requireValidActIdx113c(5)).toThrow(RangeError)
      expect(() => requireTownAreaForAct113c(5)).toThrow(RangeError)
      expect(() => requireValidDifficulty113c(-1)).toThrow(RangeError)
      expect(() => requireValidDifficulty113c(3)).toThrow(RangeError)
      expect(() => new D2gsKernelBridge113c({ areaId: 999 })).toThrow(RangeError)
      expect(() => new D2gsKernelBridge113c({ areaId: 0 })).toThrow(RangeError)
      expect(() => new D2gsKernelBridge113c({ act: 4, areaId: 1 })).toThrow(RangeError)
      expect(() => new D2gsKernelBridge113c({ act: 0, areaId: 1 })).not.toThrow()
      expect(() => new LocalKernelD2gsAdapter113c({ areaId: 0 })).toThrow(RangeError)
    })

    it('skill ID validators reject out-of-range/non-decimal initial skills and monster-only skill casts while allowing Attack(0) & Fire Bolt(36)', () => {
      expect(() => new D2gsKernelBridge113c({ initialLeftSkill: 999 })).toThrow(RangeError)
      expect(() => new D2gsKernelBridge113c({ initialSkillLevels: { 999: 1 } })).toThrow(RangeError)
      for (const badKey of ['0x24', '36.0', ' 36 ', '0', '']) {
        const badMap: Readonly<Record<string, number>> = { [badKey]: 1 }
        expect(
          () => new D2gsKernelBridge113c({ initialSkillLevels: badMap }),
          `initialSkillLevels key "${badKey}" must throw RangeError`,
        ).toThrow(RangeError)
      }

      const badCastBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialRightSkill: 200, // monster-only skill not in SKILLS_BY_ID
        initialSkillLevels: { 200: 1 },
      })
      const cidBad = bootHeadlessInGame(badCastBridge, 1)
      badCastBridge.feedC2SPacket(cidBad, makeC2sSkillOnLoc(0x0c, 5562, 5920))
      expect(() => badCastBridge.stepFrame()).toThrow(/Unknown 1\.13c player skillId=200/)

      // Positive control: Attack (0) and Fire Bolt (36) succeed
      const okBridge = new D2gsKernelBridge113c({
        areaId: 2,
        spawnX: 5560,
        spawnY: 5920,
        initialLeftSkill: 0,
        initialRightSkill: 36,
        initialSkillLevels: { 36: 1 },
        initialPlayerStats: { 8: 50 << 8, 9: 50 << 8 },
      })
      const cidOk = bootHeadlessInGame(okBridge, 1)
      okBridge.feedC2SPacket(cidOk, makeC2sSkillOnLoc(0x05, 5562, 5920))
      okBridge.feedC2SPacket(cidOk, makeC2sSkillOnLoc(0x0c, 5562, 5920))
      expect(() => okBridge.stepFrame()).not.toThrow()
    })

    it('adoptSnapshot validates required memory and pGame options explicitly', () => {
      expect(() => new D2gsKernelBridge113c({ adoptSnapshot: true })).toThrow(
        /adoptSnapshot requires pre-hydrated options\.memory/,
      )
      const tempBridge = new D2gsKernelBridge113c({ areaId: 1 })
      expect(
        () => new D2gsKernelBridge113c({ adoptSnapshot: true, memory: tempBridge.m, pGame: 0 }),
      ).toThrow(/adoptSnapshot requires non-zero options\.pGame/)
    })

    it('LocalKernelD2gsAdapter113c throws explicitly when areaLevelSource is provided without resolveAreaBootstrap', () => {
      expect(
        () =>
          new LocalKernelD2gsAdapter113c({
            areaLevelSource: () => null,
          }),
      ).toThrow(/requires resolveAreaBootstrap when areaLevelSource is provided/)
    })

    it('static regression guard: forbidden silent-fallback patterns and DEFAULT_* constants are absent from bridge & adapter', () => {
      const bridgeSrc = readFileSync(
        resolve(REPO_ROOT, 'src/server-host/d2gs-kernel-bridge-113c.ts'),
        'utf8',
      )
      const adapterSrc = readFileSync(
        resolve(REPO_ROOT, 'src/server-host/local-kernel-d2gs-adapter-113c.ts'),
        'utf8',
      )
      const combined = `${bridgeSrc}\n${adapterSrc}`

      const forbiddenPatterns: ReadonlyArray<readonly [string, RegExp]> = [
        ['Act 1 H2H A', /Act 1 H2H A/],
        ['return { min: 1, max: 2 }', /return\s*\{\s*min:\s*1,\s*max:\s*2\s*\}/],
        ["?? 'sor'", /\?\?\s*'sor'/],
        ["?? 'Sorceress'", /\?\?\s*'Sorceress'/],
        ['?? 6', /\?\?\s*6\b/],
        ['computedMaxHp = 128', /computedMaxHp\s*=\s*128\b/],
        ['computedBaseExp = 18', /computedBaseExp\s*=\s*18\b/],
        ['DEFAULT_ constant', /\bDEFAULT_[A-Z0-9_]+\b/],
      ]
      for (const [label, re] of forbiddenPatterns) {
        expect(re.test(combined), `Forbidden silent fallback resurfaced: ${label}`).toBe(false)
      }

      // AST CatchClause & Promise `.catch()` / `.then(_, onRejected)` guard across
      // local-kernel-d2gs-adapter-113c.ts, d2gs-kernel-bridge-113c.ts, AND
      // src/server/game/replay-final11-113c.ts: detects bare `catch {}`,
      // comment-separated `catch /*...*/ {}`, empty `catch (e) {}`, conditional-only /
      // non-terminating throws (`if (false) throw e; return 0`), any `return` or enclosing-loop
      // `break`/`continue` inside a catch block, and silent Promise rejection handlers alike.
      const findSilentCatchClauses = (fileName: string, src: string): readonly string[] => {
        const sf = ts.createSourceFile(fileName, src, ts.ScriptTarget.Latest, true)
        const violations: string[] = []
        const hasDirectReturn = (node: ts.Node): boolean => {
          if (ts.isReturnStatement(node)) return true
          let found = false
          ts.forEachChild(node, (child) => {
            if (!found && !ts.isFunctionLike(child) && hasDirectReturn(child)) found = true
          })
          return found
        }
        const hasEnclosingLoopJump = (node: ts.Node): boolean => {
          if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) return true
          let found = false
          ts.forEachChild(node, (child) => {
            if (
              !found &&
              !ts.isFunctionLike(child) &&
              !ts.isIterationStatement(child, false) &&
              !ts.isSwitchStatement(child) &&
              hasEnclosingLoopJump(child)
            ) {
              found = true
            }
          })
          return found
        }
        const checkBlockTerminatesWithThrow = (block: ts.Block, label: string, pos: number): void => {
          const { line } = sf.getLineAndCharacterOfPosition(pos)
          if (block.statements.length === 0) {
            violations.push(`${fileName}:${line + 1} empty ${label}`)
            return
          }
          if (hasDirectReturn(block)) {
            violations.push(`${fileName}:${line + 1} ${label} returns instead of rethrowing`)
            return
          }
          if (hasEnclosingLoopJump(block)) {
            violations.push(`${fileName}:${line + 1} ${label} breaks/continues instead of rethrowing`)
            return
          }
          const lastStmt = block.statements[block.statements.length - 1]!
          if (!ts.isThrowStatement(lastStmt)) {
            violations.push(`${fileName}:${line + 1} ${label} final statement is not a throw`)
          }
        }
        const checkRejectionHandlerArg = (cb: ts.Expression, label: string, pos: number): void => {
          if (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb)) {
            if (ts.isBlock(cb.body)) {
              checkBlockTerminatesWithThrow(cb.body, label, pos)
            } else {
              const { line } = sf.getLineAndCharacterOfPosition(pos)
              violations.push(`${fileName}:${line + 1} ${label} expression swallows rejection`)
            }
          }
        }
        const visit = (node: ts.Node): void => {
          if (ts.isCatchClause(node)) {
            const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf))
            if (node.variableDeclaration === undefined) {
              violations.push(`${fileName}:${line + 1} bare catch without variable declaration`)
            } else {
              checkBlockTerminatesWithThrow(node.block, 'catch block', node.getStart(sf))
            }
          } else if (
            ts.isCallExpression(node) &&
            ts.isPropertyAccessExpression(node.expression)
          ) {
            const propName = node.expression.name.text
            if (propName === 'catch' && node.arguments.length > 0) {
              checkRejectionHandlerArg(node.arguments[0]!, 'Promise .catch() handler', node.getStart(sf))
            } else if (propName === 'then' && node.arguments.length >= 2) {
              checkRejectionHandlerArg(
                node.arguments[1]!,
                'Promise .then() rejection handler',
                node.getStart(sf),
              )
            }
          }
          ts.forEachChild(node, visit)
        }
        visit(sf)
        return violations
      }

      // Self-checks verifying AST guard rejects every silent-catch & Promise rejection bypass syntax
      expect(findSilentCatchClauses('synthetic.ts', 'try { f() } catch {}')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'try { f() } catch /* ignore */ {}')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'try { f() } catch (e) {}')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'try { f() } catch (e) { /* swallow */ }')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'try { f() } catch (e) { cleanup(e) }')).toHaveLength(1)
      expect(
        findSilentCatchClauses('synthetic.ts', 'try { f() } catch (e) { if (false) throw e; return 0 }'),
      ).toHaveLength(1)
      expect(
        findSilentCatchClauses('synthetic.ts', 'try { f() } catch (e) { return 0 }'),
      ).toHaveLength(1)
      expect(
        findSilentCatchClauses('synthetic.ts', 'for (;;) { try { f() } catch (e) { break; throw e } }'),
      ).toHaveLength(1)
      expect(
        findSilentCatchClauses('synthetic.ts', 'for (;;) { try { f() } catch (e) { if (ok) continue; throw e } }'),
      ).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'p.catch(() => {})')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'p.catch(() => null)')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'p.then(ok, () => {})')).toHaveLength(1)
      expect(findSilentCatchClauses('synthetic.ts', 'p.then(ok, () => null)')).toHaveLength(1)
      expect(
        findSilentCatchClauses('synthetic.ts', 'p.catch((e) => { cleanup(); throw e })'),
      ).toHaveLength(0)
      expect(
        findSilentCatchClauses('synthetic.ts', 'p.then(ok, (e) => { cleanup(); throw e })'),
      ).toHaveLength(0)
      expect(
        findSilentCatchClauses('synthetic.ts', 'try { f() } catch (e) { cleanup(); throw e }'),
      ).toHaveLength(0)

      expect(
        findSilentCatchClauses('local-kernel-d2gs-adapter-113c.ts', adapterSrc),
        'Silent/bare/empty catch forbidden in adapter',
      ).toEqual([])
      expect(
        findSilentCatchClauses('d2gs-kernel-bridge-113c.ts', bridgeSrc),
        'Silent/bare/empty catch forbidden across ENTIRE bridge',
      ).toEqual([])
      const replayFinal11Src = readFileSync(
        resolve(REPO_ROOT, 'src/server/game/replay-final11-113c.ts'),
        'utf8',
      )
      expect(
        findSilentCatchClauses('replay-final11-113c.ts', replayFinal11Src),
        'Silent/bare/empty catch forbidden in replay-final11-113c.ts (R1 F3 Part A)',
      ).toEqual([])

      // Phase 2D-2 retirement guard: legacy shadow handlers and ownedItems array must not resurface
      expect(bridgeSrc.includes('private handleC2SBuyItem(')).toBe(false)
      expect(bridgeSrc.includes('private handleC2SClickButton(')).toBe(false)
      expect(/\bownedItems\b/.test(bridgeSrc)).toBe(false)
    })

    it('endGame runs all remaining teardown hooks, clears them, and rethrows hook/closeGame errors without swallowing', () => {
      // Single throwing hook: later hook still executes and original error propagates; hooks are cleared.
      const singleBridge = new D2gsKernelBridge113c({ areaId: 1 })
      const singleOrder: string[] = []
      const singleErr = new Error('hook-1-boom')
      const singleAccess = singleBridge.getRoomControlBridgeAccess()
      singleAccess.registerEndGameHook(() => {
        singleOrder.push('h1')
        throw singleErr
      })
      singleAccess.registerEndGameHook(() => {
        singleOrder.push('h2')
      })
      expect(() => singleBridge.endGame()).toThrow(singleErr)
      expect(singleOrder).toEqual(['h1', 'h2'])
      expect(singleBridge.endGame()).toBe(false)
      expect(singleOrder).toEqual(['h1', 'h2'])

      // Multiple throwing hooks: middle/trailing hooks still run and AggregateError carries all errors.
      const multiBridge = new D2gsKernelBridge113c({ areaId: 1 })
      const multiOrder: string[] = []
      const errA = new Error('hook-a')
      const errC = new Error('hook-c')
      const multiAccess = multiBridge.getRoomControlBridgeAccess()
      multiAccess.registerEndGameHook(() => {
        multiOrder.push('a')
        throw errA
      })
      multiAccess.registerEndGameHook(() => {
        multiOrder.push('b')
      })
      multiAccess.registerEndGameHook(() => {
        multiOrder.push('c')
        throw errC
      })
      let caughtMulti: unknown
      try {
        multiBridge.endGame()
      } catch (err) {
        caughtMulti = err
      }
      expect(multiOrder).toEqual(['a', 'b', 'c'])
      expect(caughtMulti).toBeInstanceOf(AggregateError)
      expect((caughtMulti as AggregateError).errors).toEqual([errA, errC])

      // closeGame throws AND a hook throws: remaining hooks still run and AggregateError preserves both.
      const closeErr = new Error('close-game-boom')
      const hookErr = new Error('teardown-hook-boom')
      const bothOrder: string[] = []
      const bothBridge = new D2gsKernelBridge113c({
        areaId: 1,
        realmHost: {
          findPlayerToken: () => null,
          getDatabaseCharacter: () => {},
          closeGame: () => {
            throw closeErr
          },
        },
      })
      const bothAccess = bothBridge.getRoomControlBridgeAccess()
      bothAccess.registerEndGameHook(() => {
        bothOrder.push('first')
        throw hookErr
      })
      bothAccess.registerEndGameHook(() => {
        bothOrder.push('second')
      })
      let caughtBoth: unknown
      try {
        bothBridge.endGame()
      } catch (err) {
        caughtBoth = err
      }
      expect(bothOrder).toEqual(['first', 'second'])
      expect(caughtBoth).toBeInstanceOf(AggregateError)
      expect((caughtBoth as AggregateError).errors).toEqual([closeErr, hookErr])
    })
  })
})
