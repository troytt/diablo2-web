/**
 * Issue #1408 — Akara "Reset Stat/Skill Points" click has no effect online.
 *
 * 1.13c ground truth:
 * - D2Client.dll quest gate table 0x6fba2330: Akara (148) = quest 1, bit 0, wantSet 1 (0x6fafa3a0).
 * - Menu callback 0x6fafa2a0 -> 0x6faf9c80 opens the confirm box (text 0x2ba0, buttons 0xd49 / 0xd48).
 * - Confirm callback 0x6faf90d0: C2S 0x30 NpcCancel (0x6faf8150) first, then C2S 0x38 action 0, complement 0.
 * - D2Game.dll 0x6fce00c0 @ 0x6fce0504: Akara (0x94) resets via 0x6fc82340.
 */

import { describe, expect, it } from 'vitest'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { WorldPanelsHud, buildNpcMenuOptions } from '../../src/client/ui/world-panels.ts'
import { getTownNpcDescriptorByHcIdx } from '../../src/common/units/npc-table.ts'
import {
  encodeClientCommand,
  type ClientCommand,
  type ItemData,
} from '../../src/netproto/index.ts'
import { DRLGWARP_TestRoomTileBit113c } from '../../src/server/common/items.ts'
import { UNITS_GetRightSkill113c } from '../../src/server/common/quest-record.ts'
import {
  SKILLS_EvaluateSkillLevel113c,
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
} from '../../src/server/common/skills.ts'
import { STATLIST_GetUnitBaseStat113c } from '../../src/server/common/statlist.ts'
import { ACT1Q1_CompleteAkaraRespecReward_6FC82340_113c } from '../../src/server/game/k2-w2b2-113c.ts'
import { D2gsKernelBridge113c } from '../../src/server-host/d2gs-kernel-bridge-113c.ts'

function feedCmd(bridge: D2gsKernelBridge113c, clientId: number, cmd: ClientCommand): void {
  for (const pkt of encodeClientCommand(cmd)) {
    bridge.feedC2SPacket(clientId, pkt)
  }
}

function getRightSkillId(bridge: D2gsKernelBridge113c, pPlayer: number): number {
  const pSkill = UNITS_GetRightSkill113c(bridge.m, pPlayer) >>> 0
  return pSkill !== 0 ? SKILLS_GetSkillIdFromSkill113c(bridge.m, pSkill, 0, 0) : 0
}

function getBaseSkillLevel(bridge: D2gsKernelBridge113c, pPlayer: number, skillId: number): number {
  const pSkill = SKILLS_GetSkillById113c(bridge.m, pPlayer, skillId, -1) >>> 0
  return pSkill !== 0 ? (SKILLS_EvaluateSkillLevel113c(bridge.m, pPlayer, pSkill, 0) | 0) : 0
}

function makeKernelItem(
  id: number,
  code: string,
  opts: {
    location: number
    bodyLoc?: number
    x?: number
    y?: number
    invWidth?: number
    invHeight?: number
    quality?: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8
    stats?: { statId: number; param?: number; value: number }[]
  },
): ItemData {
  const flags = 0x00000010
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
    container: opts.location === 1 ? 'equipment' : 'inventory',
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
    rawCode: code.padEnd(4, ' '),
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
    broken: false,
    inSocket: false,
    equipped: opts.location === 1,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: opts.quality ?? 2,
    invWidth: opts.invWidth ?? 1,
    invHeight: opts.invHeight ?? 1,
    stats: (opts.stats ?? []).map((s) => ({ statId: s.statId, param: s.param ?? 0, value: s.value })),
    setBonusStats: [],
    runewordStats: [],
  }
}

const AKARA_HCIDX = 148

function setupAkaraSession(): { session: OnlineSession; akaraId: number } {
  const session = new OnlineSession()
  session.hudManager.resize(800, 600)
  session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 0x11223344, areaId: 1 })
  session.handleServerEvent({
    type: 'UnitAssign',
    isSelf: true,
    unit: { unitType: 0, id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000 },
  })
  const akaraId = 148
  session.handleServerEvent({
    type: 'UnitAssign',
    unit: { unitType: 1, id: akaraId, classId: AKARA_HCIDX, name: 'Akara', x: 5002, y: 5000, lifePct: 128, mode: 1 },
  })
  const camera = session.camera as unknown as {
    subtileToScreen: (x: number, y: number) => { x: number; y: number }
    screenToSubtile: (x: number, y: number) => { x: number; y: number }
  }
  camera.subtileToScreen = (x: number, y: number) => ({ x: 400 + (x - 5000) * 16, y: 300 + (y - 5000) * 8 })
  camera.screenToSubtile = (x: number, y: number) => ({
    x: Math.round(5000 + (x - 400) / 16),
    y: Math.round(5000 + (y - 300) / 8),
  })
  return { session, akaraId }
}

describe('Issue #1408 — Akara respec', () => {
  it('gates the respec item on quest 1 bit 0 (D2Client 0x6fba2330 / 0x6faf8f18)', () => {
    const desc = getTownNpcDescriptorByHcIdx(AKARA_HCIDX)!
    // D2Client.dll 0x6FAF8F18..0x6FAF8F64: Normal difficulty requires q[41] bit 1 (0x0002) set alongside q[1] bit 0.
    const flagsBit0 = new Array(48).fill(0)
    flagsBit0[1] = 1
    flagsBit0[41] = 2
    const flagsBit1Only = new Array(48).fill(0)
    flagsBit1Only[1] = 2
    flagsBit1Only[41] = 2
    const withBit0 = buildNpcMenuOptions(desc, { questFlags: flagsBit0 }).map((o) => o.id)
    const withBit1Only = buildNpcMenuOptions(desc, { questFlags: flagsBit1Only }).map((o) => o.id)
    expect(withBit0).toContain('respec')
    expect(withBit1Only).not.toContain('respec')
  })

  it('keeps the confirm submenu across per-frame NPC menu sync', () => {
    const { session, akaraId } = setupAkaraSession()
    const wp = session.hudManager.worldPanels
    session.world.quests[1] = 1
    session.world.quests[41] = 2
    session.world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: akaraId } })
    session.hudModel.syncFromWorld()
    wp.closeNpcSpeech()
    session.hudModel.syncFromWorld()
    expect(wp.npcMenu?.options?.map((o) => o.id)).toContain('respec')

    expect(wp.clickNpcMenuOption('respec')).toBe(true)
    expect(wp.npcMenu?.submenu).toBe('respec')
    expect(wp.npcMenu?.options?.map((o) => o.id)).toEqual(['confirm_respec', 'cancel'])

    // Several frames later the confirm submenu must still be there.
    for (let i = 0; i < 3; i++) session.hudModel.syncFromWorld()
    expect(wp.npcMenu?.options?.map((o) => o.id)).toEqual(['confirm_respec', 'cancel'])
  })

  it('confirm sends C2S 0x30 NpcCancel then C2S 0x38 action 0 / complement 0 (D2Client 0x6faf90d0)', () => {
    const session = new OnlineSession()
    const desc = getTownNpcDescriptorByHcIdx(AKARA_HCIDX)!
    const npcUnitId = 4242
    const emitted: ClientCommand[] = []
    session.hudModel.onCommand = (cmd) => emitted.push(cmd)

    session.hudModel.handleNpcMenuAction('confirm_respec', npcUnitId, desc)

    const cancelIdx = emitted.findIndex((c) => c.type === 'NpcCancel')
    const actionIdx = emitted.findIndex((c) => c.type === 'NpcEntityAction')
    expect(cancelIdx).toBeGreaterThanOrEqual(0)
    expect(actionIdx).toBeGreaterThan(cancelIdx)
    const action = emitted[actionIdx] as Extract<ClientCommand, { type: 'NpcEntityAction' }>
    expect(action).toMatchObject({ action: 0, npcId: npcUnitId, complement: 0 })
    const wire = encodeClientCommand(action)[0]!
    expect(Array.from(wire)).toEqual([0x38, 0, 0, 0, 0, 0x92, 0x10, 0, 0, 0, 0, 0, 0])
  })

  it('standalone WorldPanelsHud confirm fires onNpcCancel before onNpcEntityAction(0, id, 0)', () => {
    const wp = new WorldPanelsHud()
    const log: string[] = []
    wp.onNpcCancel = (id) => log.push(`cancel:${id}`)
    wp.onNpcEntityAction = (a, id, c) => log.push(`action:${a}:${id}:${c}`)
    const desc = getTownNpcDescriptorByHcIdx(AKARA_HCIDX)!
    const qFlags = new Array(48).fill(0)
    qFlags[1] = 1
    qFlags[41] = 2
    wp.openNpcMenu(77, desc, { questFlags: qFlags } as any)
    expect(wp.clickNpcMenuOption('respec')).toBe(true)
    expect(wp.clickNpcMenuOption('confirm_respec')).toBe(true)
    expect(log).toEqual(['cancel:77', 'action:0:77:0'])
  })

  it('hides the respec option once Quest 41 (0x29) bit 0 is set (D2Client 0x6faf8f18)', () => {
    const desc = getTownNpcDescriptorByHcIdx(AKARA_HCIDX)!
    const availableFlags = new Array(48).fill(0)
    availableFlags[1] = 0x2001
    availableFlags[41] = 0x2002
    expect(buildNpcMenuOptions(desc, { questFlags: availableFlags }).map((o) => o.id)).toContain('respec')

    const consumedFlags = new Array(48).fill(0)
    consumedFlags[1] = 0x2001
    consumedFlags[41] = 0x2001
    expect(buildNpcMenuOptions(desc, { questFlags: consumedFlags }).map((o) => o.id)).not.toContain('respec')
  })

  it('clicking cancel in the respec confirm submenu returns to main NPC menu without closing session (D2Client 0x6faf9200)', () => {
    const wp = new WorldPanelsHud()
    const desc = getTownNpcDescriptorByHcIdx(AKARA_HCIDX)!
    let cancelFired = false
    const qFlags = new Array(48).fill(0)
    qFlags[1] = 1
    qFlags[41] = 2
    const ctx = { questFlags: qFlags, onCancel: () => { cancelFired = true } }
    wp.openNpcMenu(desc, 400, 300, 77, ctx)
    expect(wp.clickNpcMenuOption('respec', ctx)).toBe(true)
    expect(wp.npcMenu?.submenu).toBe('respec')

    expect(wp.clickNpcMenuOption('cancel', ctx)).toBe(true)
    expect(cancelFired).toBe(false)
    expect(wp.npcMenu).not.toBeNull()
    expect(wp.npcMenu?.submenu).toBe('main')
    expect(wp.npcMenu?.options?.map((o) => o.id)).toContain('respec')

    // Also verify confirm_respec succeeds when context is passed
    expect(wp.clickNpcMenuOption('respec', ctx)).toBe(true)
    const log: string[] = []
    wp.onNpcCancel = (id) => log.push(`cancel:${id}`)
    wp.onNpcEntityAction = (a, id, c) => log.push(`action:${a}:${id}:${c}`)
    expect(wp.clickNpcMenuOption('confirm_respec', ctx)).toBe(true)
    expect(log).toEqual(['cancel:77', 'action:0:77:0'])
  })

  it('D2gsKernelBridge113c executes Akara respec (stats + skills + Quest 41 bit 0) on C2S 0x38 NpcEntityAction(0, akara, 0)', () => {
    const bridge = new D2gsKernelBridge113c({
      initSeed: 12345,
      areaId: 1,
      spawnX: 5100,
      spawnY: 5050,
      // Sorceress base stats: str=10, dex=25, vit=10, ene=35; start with 10 statPts & 3 skill points
      initialPlayerStats: { 4: 10, 5: 3, 12: 10 },
    })
    const conn = bridge.connectD2gsAdapter({ defaultCharName: 'Sorceress', defaultCharClass: 1 })
    const cid = conn.clientId
    const pPlayer = conn.handle.getPlayerPtr() >>> 0
    const akara = bridge.createKernelMonsterInRoom({
      classId: AKARA_HCIDX,
      x: 5101,
      y: 5050,
    })
    bridge.stepFrame()

    // Grant Akara respec reward via D2Game:0x6FC82340 (sets Quest 41 bits 1 & 13 -> 0x2002)
    ACT1Q1_CompleteAkaraRespecReward_6FC82340_113c(bridge.m, pPlayer, bridge.pGame)
    const pQuestRec = bridge.getPlayerQuestRecordPtr(cid)
    expect(DRLGWARP_TestRoomTileBit113c(bridge.m, pQuestRec, 41, 1)).toBe(1)
    expect(DRLGWARP_TestRoomTileBit113c(bridge.m, pQuestRec, 41, 0)).toBe(0)

    // Allocate 5 Str, 5 Vit, and 2 points into Fire Bolt (skill 36) over real C2S wire packets
    feedCmd(bridge, cid, { type: 'AllocateStat', statId: 0, amount: 5 })
    feedCmd(bridge, cid, { type: 'AllocateStat', statId: 3, amount: 5 })
    feedCmd(bridge, cid, { type: 'AllocateSkill', skillId: 36 })
    feedCmd(bridge, cid, { type: 'AllocateSkill', skillId: 36 })
    bridge.stepFrame()
    feedCmd(bridge, cid, { type: 'SelectSkill', hand: 'right', skill: 36 })
    bridge.stepFrame()

    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 0, 0)).toBe(15)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 3, 0)).toBe(15)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 4, 0)).toBe(0)
    expect(getBaseSkillLevel(bridge, pPlayer, 36)).toBe(2)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 5, 0)).toBe(1)
    expect(getRightSkillId(bridge, pPlayer)).toBe(36)

    // Trigger Akara Respec via C2S 0x30 NpcCancel + C2S 0x38 NpcEntityAction(0, akaraId, 0)
    feedCmd(bridge, cid, { type: 'NpcCancel', target: { unitType: 1, id: akara.unitId }, npcId: akara.unitId })
    feedCmd(bridge, cid, { type: 'NpcEntityAction', action: 0, npcId: akara.unitId, complement: 0 })
    bridge.stepFrame()

    // Base stats restored, all stat/skill points refunded, and Quest 41 transitions bit 1 -> bit 0 (0x2001)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 0, 0)).toBe(10)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 3, 0)).toBe(10)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 4, 0)).toBe(10)
    expect(getBaseSkillLevel(bridge, pPlayer, 36)).toBe(0)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 5, 0)).toBe(3)
    expect(getRightSkillId(bridge, pPlayer)).toBe(0)
    expect(DRLGWARP_TestRoomTileBit113c(bridge.m, pQuestRec, 41, 0)).toBe(1)
    expect(DRLGWARP_TestRoomTileBit113c(bridge.m, pQuestRec, 41, 1)).toBe(0)

    // Second respec attempt in the same difficulty must be rejected
    feedCmd(bridge, cid, { type: 'AllocateStat', statId: 0, amount: 5 })
    feedCmd(bridge, cid, { type: 'NpcEntityAction', action: 0, npcId: akara.unitId, complement: 0 })
    bridge.stepFrame()
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 0, 0)).toBe(15)
    expect(STATLIST_GetUnitBaseStat113c(bridge.m, pPlayer, 4, 0)).toBe(5)
  })

  it('Issue #1490 — Akara respec clears bound skill hotkeys (WorldState, HudHotkeys, CommandMapper) and blocks selecting/casting unlearned skills even with +All Skills gear', () => {
    const { session } = setupAkaraSession()
    // Simulate Sorceress with +1 All Skills amulet equipped and learned Fire Bolt (36) + Charged Bolt (38)
    ;(session.world.containers.equipment as Map<number, any>).set(2, {
      id: 9001,
      code: 'amu',
      name: 'Maras',
      quality: 7,
      level: 67,
      identified: true,
      stats: [{ statId: 127, value: 1 }],
    })
    session.handleServerEvent({
      type: 'SkillList',
      unitId: 1,
      skills: [
        { skillId: 0, level: 1, baseLevel: 1, bonus: 0 },
        { skillId: 36, level: 2, baseLevel: 2, bonus: 0 },
        { skillId: 38, level: 1, baseLevel: 1, bonus: 0 },
      ],
    })
    session.handleServerEvent({
      type: 'ActiveSkill',
      unitId: 1,
      hand: 'right',
      skill: 36,
      itemId: 0xffffffff,
    })

    expect(session.hudManager.hotkeys.availableSkills.map((s) => s.skillId)).toContain(36)
    expect(session.hudManager.hotkeys.availableSkills.map((s) => s.skillId)).toContain(38)
    expect(session.hudManager.skillTree.bonusLevels.get(36)).toBe(1)

    // Bind F1 -> Fire Bolt (36) via CommandMapper (with speedbar open on right hand) and F2 -> Charged Bolt (38) via HudModel
    session.hudManager.hotkeys.openPopup = 'right'
    session.hudManager.hotkeys.hoveredPopupSkill = { side: 'right', skillId: 36 }
    expect(session.commandMapper.handleKeyDown({ key: 'F1', code: 'F1' })).toBe(true)
    session.hudManager.hotkeys.openPopup = null
    session.hudManager.hotkeys.hoveredPopupSkill = null
    expect(session.commandMapper.getSkillHotkey('F1')).toEqual({
      skillId: 36,
      hand: 'right',
      itemId: 0xffffffff,
    })
    expect(session.hudManager.hotkeys.bindings.get('F1')).toEqual({
      side: 'right',
      skillId: 36,
    })
    expect(session.world.skillHotkeys.get(0)).toEqual({
      hand: 'right',
      skill: 36,
      itemId: 0xffffffff,
    })

    session.hudModel.assignSkillHotkey(1, 'right', 38)
    session.hudModel.syncFromWorld()
    expect(session.hudManager.hotkeys.bindings.get('F2')?.skillId).toBe(38)
    expect(session.world.skillHotkeys.get(1)?.skill).toBe(38)

    // Now simulate Akara respec packets from server: skills 36 and 38 drop to baseLevel 0, active skills reset to 0
    const emittedAfterRespec: ClientCommand[] = []
    session.hudModel.onCommand = (cmd) => emittedAfterRespec.push(cmd)

    session.handleServerEvent({
      type: 'SkillList',
      unitId: 1,
      skills: [
        { skillId: 36, level: 0, baseLevel: 0, bonus: 0 },
        { skillId: 38, level: 0, baseLevel: 0, bonus: 0 },
      ],
    })
    session.handleServerEvent({
      type: 'ActiveSkill',
      unitId: 1,
      hand: 'right',
      skill: 0,
      itemId: 0xffffffff,
    })
    session.hudModel.syncFromWorld()

    // 1. Even with +1 All Skills equipped, 0-hard-point skills must NOT stay in availableSkills or bonusLevels
    expect(session.hudManager.hotkeys.availableSkills.map((s) => s.skillId)).toEqual([0])
    expect(session.hudManager.skillTree.bonusLevels.get(36)).toBeUndefined()
    expect(session.hudManager.skillTree.bonusLevels.get(38)).toBeUndefined()

    // 2. Client must auto-unbind stale hotkeys
    expect(session.world.skillHotkeys.get(0)).toBeUndefined()
    expect(session.world.skillHotkeys.get(1)).toBeUndefined()
    expect(session.hudManager.hotkeys.bindings.has('F1')).toBe(false)
    expect(session.hudManager.hotkeys.bindings.has('F2')).toBe(false)
    expect(session.commandMapper.getSkillHotkey('F1')).toBeUndefined()

    // 3. Pressing F1 / F2, cycling wheel, or attempting to select/cast skill 36 must be blocked
    emittedAfterRespec.length = 0
    session.commandMapper.handleKeyDown({ key: 'F1', code: 'F1' })
    expect(session.commandMapper.getSkillHotkey('F1')).toBeUndefined()
    expect(session.hudModel.activateSkillHotkey(0)).toBe(false)
    expect(session.hudManager.hotkeys.triggerFunctionKey('F1')).toBeNull()
    expect(session.hudModel.cycleBoundSkills(1)).toBe(false)
    expect(session.hudManager.hotkeys.cycleBoundSkills(1)).toBeNull()
    session.hudModel.selectSkill('right', 36)

    expect(emittedAfterRespec.filter((c) => c.type === 'SelectSkill')).toEqual([])
    expect(session.world.self?.rightSkill).toBe(0)
  })

  it('Issue #1490 — 1.13c kernel rejects SelectSkill (0x3C) after respec, validates active skills on oskill unequip (0x6FCF1ED0), and supports Token of Absolution (toa)', () => {
    const bridge = new D2gsKernelBridge113c({
      initSeed: 54321,
      areaId: 1,
      spawnX: 5100,
      spawnY: 5050,
      initialPlayerStats: { 5: 3, 12: 20 },
      initialItems: [
        makeKernelItem(8801, 'wnd', {
          location: 1,
          bodyLoc: 4,
          invWidth: 1,
          invHeight: 2,
          quality: 4,
          stats: [{ statId: 97, param: 54, value: 1 }], // +1 Teleport (oskill)
        }),
        makeKernelItem(8802, 'toa', {
          location: 0,
          x: 0,
          y: 0,
          invWidth: 1,
          invHeight: 1,
          quality: 2,
        }),
      ],
    })
    const conn = bridge.connectD2gsAdapter({ defaultCharName: 'Sorceress', defaultCharClass: 1 })
    const cid = conn.clientId
    const pPlayer = conn.handle.getPlayerPtr() >>> 0
    const akara = bridge.createKernelMonsterInRoom({
      classId: AKARA_HCIDX,
      x: 5101,
      y: 5050,
    })
    bridge.stepFrame()
    ACT1Q1_CompleteAkaraRespecReward_6FC82340_113c(bridge.m, pPlayer, bridge.pGame)

    // Learn Fire Bolt (36), select it on right hand, and bind slot 0 hotkey
    feedCmd(bridge, cid, { type: 'AllocateSkill', skillId: 36 })
    bridge.stepFrame()
    feedCmd(bridge, cid, { type: 'SelectSkill', hand: 'right', skill: 36 })
    feedCmd(bridge, cid, {
      type: 'AssignSkillHotkey',
      slot: 0,
      skill: 36,
      hand: 'right',
      itemId: 0xffffffff,
    })
    bridge.stepFrame()
    expect(getRightSkillId(bridge, pPlayer)).toBe(36)

    // Reset at Akara
    feedCmd(bridge, cid, { type: 'NpcEntityAction', action: 0, npcId: akara.unitId, complement: 0 })
    bridge.stepFrame()
    expect(getRightSkillId(bridge, pPlayer)).toBe(0)
    expect(getBaseSkillLevel(bridge, pPlayer, 36)).toBe(0)

    // Forged/stale SelectSkill(36) after respec must be rejected by D2Game:0x6FCEF480 gate
    feedCmd(bridge, cid, { type: 'SelectSkill', hand: 'right', skill: 36 })
    bridge.stepFrame()
    expect(getRightSkillId(bridge, pPlayer)).toBe(0)

    // Equipped wand grants +1 Teleport (oskill 97/54): select it, then unequip -> resets rightSkill to 0 (0x6FCF1ED0)
    feedCmd(bridge, cid, { type: 'SelectSkill', hand: 'right', skill: 54 })
    bridge.stepFrame()
    expect(getRightSkillId(bridge, pPlayer)).toBe(54)

    feedCmd(bridge, cid, { type: 'ItemUnequip', slot: 4 })
    bridge.stepFrame()
    expect(getRightSkillId(bridge, pPlayer)).toBe(0)

    // Put wand into inventory so cursor is empty before using Token of Absolution ('toa')
    const wndId = bridge.getPlayerOwnedItems(cid).find((i) => i.code.trim() === 'wnd')!.id
    const toaId = bridge.getPlayerOwnedItems(cid).find((i) => i.code.trim() === 'toa')!.id
    feedCmd(bridge, cid, { type: 'ItemPlace', itemId: wndId, x: 2, y: 0, buffer: 0 })
    // Token of Absolution ('toa', D2Game:0x6FCF9F55): re-allocate skill 36, select it, then consume 'toa'
    feedCmd(bridge, cid, { type: 'AllocateSkill', skillId: 36 })
    bridge.stepFrame()
    feedCmd(bridge, cid, { type: 'SelectSkill', hand: 'right', skill: 36 })
    bridge.stepFrame()
    expect(getBaseSkillLevel(bridge, pPlayer, 36)).toBe(1)
    expect(getRightSkillId(bridge, pPlayer)).toBe(36)

    feedCmd(bridge, cid, { type: 'ItemUse', itemId: toaId, at: { x: 5100, y: 5050 } })
    bridge.stepFrame()
    expect(getBaseSkillLevel(bridge, pPlayer, 36)).toBe(0)
    expect(getRightSkillId(bridge, pPlayer)).toBe(0)
    expect(bridge.getPlayerOwnedItems(cid).some((i) => i.code.trim() === 'toa')).toBe(false)
  })
})
