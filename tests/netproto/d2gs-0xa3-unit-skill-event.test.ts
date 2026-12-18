/**
 * #829 — S2C 0xA3 (24 B; D2Client handler 0x6fb5efb0, D2Game builder 0x6fc9a190 / serializer
 * 0x6fcaba90): `u8 flag, i16 skill, i16 level, u8 casterType, u32 casterId, u8 targetType,
 * u32 targetId, u32 x, u32 y`. It runs the skill's Skills.txt `cltprgfunc1`; Thunder Storm's
 * fn #84 is the only caller of ForceLightning.
 */

import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import {
  SKILLS_GetSkillById113c,
  SKILLS_SetSkillLevelOnUnit113c,
} from '../../src/server/common/skills.ts'
import {
  STATLIST_GetUnitStat113c,
  STATLIST_SetUnitStat113c,
} from '../../src/server/common/statlist.ts'
import { UNIT_FlushEventNotifyQueueToClient113c } from '../../src/server/game/boot-init-gap-a-113c.ts'
import { NET_SendPacketA3_AuraTargetSkill_6FCABA90_113c } from '../../src/server/game/k2-w4b4-113c.ts'
import { SKILLS_SpawnProjectileAtTargetUnitIfBothOutsideTown_6FC62510_113c } from '../../src/server/game/k2-w6b1-113c.ts'
import { SKILLS_SrvDo046_EnchantOrRevivePetWithAuraState_6FC63FA0_113c } from '../../src/server/game/k2-w7b1-113c.ts'
import { decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import {
  encode0xA3AuraSkill,
  getDefault113cItemDataTables,
  serverEventToS2cPackets,
} from '../../src/netproto/index.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

/** Thunder Storm (57) level 20 by player 1 on monster 42. */
const STRIKE = Uint8Array.from([
  0xa3, 0x00, 0x39, 0x00, 0x14, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x2a, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00,
])

describe('S2C 0xA3 UnitSkillEvent', () => {
  it('decodes the 1.13c layout', () => {
    expect(decodeD2gsS2cPacket(STRIKE)).toEqual({
      type: 'UnitSkillEvent',
      flag: 0,
      skill: 57,
      level: 20,
      caster: { rawUnitType: 0, id: 1 },
      target: { rawUnitType: 1, id: 42 },
      x: 0,
      y: 0,
    })
  })

  it('encodes the 24-byte 1.13c layout (D2Game 0x6fc9a190 + 0x6fcaba90) and round-trips via serverEventToS2cPackets', () => {
    const ev = {
      type: 'UnitSkillEvent' as const,
      flag: 0,
      skill: 57,
      level: 20,
      caster: { rawUnitType: 0, id: 1 },
      target: { rawUnitType: 1, id: 42 },
      x: 0,
      y: 0,
    }
    const encoded = encode0xA3AuraSkill(ev)
    expect(encoded).toEqual(STRIKE)
    expect(serverEventToS2cPackets(ev)).toEqual([STRIKE])
    expect(decodeD2gsS2cPacket(encoded)).toEqual(ev)
  })

  it('is no longer a SkillCast (the old layout read casterId 1310777, skill 256, level 0, x 256)', () => {
    const ev = decodeD2gsS2cPacket(STRIKE)
    expect(ev.type).not.toBe('SkillCast')
    expect(ev).not.toHaveProperty('caster.id', 1310777)
  })

  it('sign-extends skill and level (movsx 0x6fb5f008 / 0x6fb5f069), keeps raw unit types and full u32 x / y', () => {
    const p = new Uint8Array(24)
    const dv = new DataView(p.buffer)
    p[0] = 0xa3
    p[1] = 0x7f
    dv.setInt16(2, -1, true)
    dv.setInt16(4, -2, true)
    p[6] = 9
    dv.setUint32(7, 0xfffffffe, true)
    p[11] = 200
    dv.setUint32(12, 7, true)
    dv.setUint32(16, 0x12345678, true)
    dv.setUint32(20, 0x9abcdef0, true)
    expect(decodeD2gsS2cPacket(p)).toEqual({
      type: 'UnitSkillEvent',
      flag: 0x7f,
      skill: -1,
      level: -2,
      caster: { rawUnitType: 9, id: 0xfffffffe },
      target: { rawUnitType: 200, id: 7 },
      x: 0x12345678,
      y: 0x9abcdef0,
    })
  })

  it('d2kern-113c Thunder Storm (0x6FC62510 + 0x6FC9A190 + 0x6FCABA90) suppresses strike in town, emits exact 24-byte S2C 0xA3 in wilderness, and drives ClientWorld CltDo84', () => {
    const runScenario = (areaId: number) => {
      const bridge = new D2gsKernelBridge113c({
        initSeed: 0x829,
        difficulty: 0,
        act: 0,
        areaId,
        spawnX: 5040,
        spawnY: 5040,
        initialPlayerStats: { 12: 30 },
        initialSkillLevels: { 57: 20 },
        tables: getDefault113cItemDataTables(),
      })
      const connected = bridge.connectD2gsAdapter({
        logon: {
          gameHash: 0x829,
          gameToken: 1,
          charClass: 1, // Sorceress
          versionByte: 0x0d,
          charName: 'StormSorc',
        },
        tables: bridge.tables,
      })
      const { m, pGame } = bridge
      const pPlayer = connected.handle.getPlayerPtr()
      const pClient = connected.handle.pClient
      // Ensure player has skill 57 (Thunder Storm) at Lv.20 and active STATE_THUNDERSTORM (38)
      if (SKILLS_GetSkillById113c(m, pPlayer, 57, -1) === 0) {
        SKILLS_SetSkillLevelOnUnit113c(m, pPlayer, 57, 20, 1, 0, 0)
      }
      bridge.setUnitStateAndSync(pPlayer, 38, true)

      const mon = bridge.createKernelMonsterInRoom({
        classId: 0,
        unitId: 42,
        x: 5043,
        y: 5040,
      })
      STATLIST_SetUnitStat113c(m, mon.pMonster, 7, 500 << 8, 0)
      STATLIST_SetUnitStat113c(m, mon.pMonster, 6, 500 << 8, 0)
      bridge.drainUncompressedS2CPackets(connected.handle.clientId)

      // Exercise D2Game:0x6FC62510 town guard directly & Thunder Storm SrvDo046 (0x6FC63FA0)
      const townGuardedMissile = SKILLS_SpawnProjectileAtTargetUnitIfBothOutsideTown_6FC62510_113c(
        m,
        pPlayer,
        mon.pMonster,
        pGame,
        166, // thunderstorm1
        57,
        20,
      )
      SKILLS_SrvDo046_EnchantOrRevivePetWithAuraState_6FC63FA0_113c(m, pGame, pPlayer, 57, 20)

      // Check queued 0xA3 unit event node (`0x6FC9A190`) and verify native bridge frame sync
      // (`buildClientRoomSyncCallees113c` -> `0x6FCABA90`) or explicit event-notify flush emits 0xA3.
      const queuedHead = m.u32((pPlayer + 0xec) >>> 0) >>> 0
      const emittedA3: Uint8Array[] = []
      if (queuedHead !== 0) {
        UNIT_FlushEventNotifyQueueToClient113c(m, pClient, pPlayer, {
          onNotifyOpcode(mem, opcode, pCl, _pUnit, pNode) {
            if (opcode === 0xa3) {
              NET_SendPacketA3_AuraTargetSkill_6FCABA90_113c(
                mem,
                mem.u8((pNode + 0x08) >>> 0),
                mem.u16((pNode + 0x0a) >>> 0),
                pCl,
                mem.u16((pNode + 0x0c) >>> 0),
                mem.u32((pNode + 0x10) >>> 0) & 0xff,
                mem.u32((pNode + 0x14) >>> 0) >>> 0,
                mem.u32((pNode + 0x18) >>> 0) & 0xff,
                mem.u32((pNode + 0x1c) >>> 0) >>> 0,
                mem.u32((pNode + 0x20) >>> 0) | 0,
                mem.u32((pNode + 0x24) >>> 0) | 0,
              )
            }
          },
        })
      }
      // Step one frame so queued S2C bytes are drained via bridge buffers
      bridge.stepFrame()
      for (const rec of bridge.drainUncompressedS2CPackets(connected.handle.clientId)) {
        if (rec.bytes[0] === 0xa3) emittedA3.push(new Uint8Array(rec.bytes))
      }
      const hpAfter = STATLIST_GetUnitStat113c(m, mon.pMonster, 6, 0) >> 8
      const playerUnitId = connected.handle.getPlayerUnitId()
      connected.handle.close()
      return { townGuardedMissile, queuedHead, emittedA3, hpAfter, playerUnitId }
    }

    // In Act 1 Town (areaId=1, Rogue Encampment): 0x6FC62510 suppresses strike and emits zero S2C 0xA3
    const town = runScenario(1)
    expect(town.townGuardedMissile).toBe(0)
    expect(town.queuedHead).toBe(0)
    expect(town.emittedA3).toHaveLength(0)
    expect(town.hpAfter).toBe(500)

    // In Blood Moor wilderness (areaId=2): 0x6FC62510 spawns missile, 0x6FC9A190 queues 0xA3,
    // and 0x6FCABA90 serializes the exact 24-byte STRIKE packet
    const wild = runScenario(2)
    expect(wild.playerUnitId).toBe(1)
    expect(wild.townGuardedMissile).not.toBe(0)
    expect(wild.queuedHead).not.toBe(0)
    expect(wild.emittedA3.length).toBeGreaterThanOrEqual(1)
    expect(wild.emittedA3[0]).toEqual(STRIKE)
    const decoded = decodeD2gsS2cPacket(wild.emittedA3[0]!)
    expect(decoded).toEqual({
      type: 'UnitSkillEvent',
      flag: 0,
      skill: 57,
      level: 20,
      caster: { rawUnitType: 0, id: 1 },
      target: { rawUnitType: 1, id: 42 },
      x: 0,
      y: 0,
    })

    // ClientWorld consumes decoded S2C 0xA3 -> CltDo84 (0x6FB24350) spawns thunderstorm1 + lightning overlay
    const clientWorld = new ClientWorld()
    clientWorld.applyEvent({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, x: 5040, y: 5040, mode: 1, lifePct: 100 },
    })
    clientWorld.applyEvent({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 42, classId: 0, x: 5043, y: 5040, mode: 1, lifePct: 100 },
    })
    clientWorld.applyEvent(decoded)
    const tsMissiles = clientWorld
      .getUnitsByType('missile')
      .filter((ms) => ms.missileKey === 'thunderstorm1' && ms.sourceSkillId === 57)
    expect(tsMissiles).toHaveLength(1)
    expect(tsMissiles[0]!.skillLevel).toBe(20)
    expect(clientWorld.getUnit('monster', 42)!.overlays.some((o) => o.token === 'lightning')).toBe(true)
  })
})
