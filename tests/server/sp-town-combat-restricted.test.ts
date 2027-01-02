import { describe, expect, it } from 'vitest'
import { CommandMapper, type CommandMapperDeps } from '../../src/client/input/command-mapper.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { IN_TOWN_SKILL_IDS_113C, isSkillAllowedInTown } from '../../src/common/skills/skills-meta.ts'
import {
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type ClientCommand,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  LocalLobbyProvider,
} from '../../src/server-host/index.ts'
import { STATLIST_GetUnitStat113c } from '../../src/server/common/statlist.ts'
import { SUNIT_HASH_OFFSET_BY_TYPE_113C } from '../../src/server/game/game-strc.ts'
import { D2UnitStrc } from '../../src/server/mem/layout.generated.ts'

function buildMaxedSorcD2s(charName: string): Uint8Array {
  const seed = new LocalKernelD2gsAdapter113c({
    charName,
    classId: 1,
    level: 90,
    areaId: 1,
    mapSeed: 0x13572468,
  })
  const parsed = readD2sSave113c(seed.exportD2s())
  return writeD2sSave113c(
    {
      ...parsed,
      attributes: {
        ...parsed.attributes,
        level: 90,
        manaFixed: 2000 * 256,
        maxManaFixed: 2000 * 256,
        hitpointsFixed: 1500 * 256,
        maxHpFixed: 1500 * 256,
      },
      skillLevels: new Uint8Array(30).fill(20),
    },
    getDefault113cItemDataTables(),
  )
}

function getLiveMissileCount(adapter: LocalKernelD2gsAdapter113c): number {
  const m = adapter.bridge.m
  const pGame = adapter.bridge.pGame
  let count = 0
  const base = (pGame + SUNIT_HASH_OFFSET_BY_TYPE_113C[3]!) >>> 0
  for (let b = 0; b < 128; b += 1) {
    let u = m.u32((base + b * 4) >>> 0) >>> 0
    let guard = 0
    while (u !== 0 && guard < 512) {
      guard += 1
      if ((m.get(u, D2UnitStrc.dwUnitType) >>> 0) === 3) {
        count += 1
      }
      u = m.u32((u + 0xe4) >>> 0) >>> 0
    }
  }
  return count
}

function castRightSkillAndObserve(
  adapter: LocalKernelD2gsAdapter113c,
  events: ServerEvent[],
  pPlayer: number,
  skillId: number,
  targetX: number,
  targetY: number,
  frames = 16,
): {
  readonly sawCastMode: boolean
  readonly peakMissiles: number
  readonly manaDelta: number
} {
  const m = adapter.bridge.m
  const manaBefore = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0
  adapter.send({
    type: 'SelectSkill',
    hand: 'right',
    skillId,
    itemId: 0xffffffff,
  } as ClientCommand)
  adapter.stepFrame()
  adapter.send({
    type: 'SkillAt',
    hand: 'right',
    at: { x: targetX, y: targetY },
    hold: false,
  } as ClientCommand)
  let sawCastMode = false
  let peakMissiles = 0
  let minMana = manaBefore
  for (let i = 0; i < frames; i += 1) {
    adapter.stepFrame()
    const mode = m.u32((pPlayer + 0x10) >>> 0) >>> 0
    if (mode === 10 || mode === 18) sawCastMode = true
    const mc = getLiveMissileCount(adapter)
    if (mc > peakMissiles) peakMissiles = mc
    const curMana = STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0
    if (curMana < minMana) minMana = curMana
  }
  // Keep reference to events so callers can inspect if needed
  void events
  return {
    sawCastMode,
    peakMissiles,
    manaDelta: manaBefore - minMana,
  }
}

function createTownInputHarness() {
  const world = new ClientWorld()
  const hudManager = new HudManager()
  const sent: ClientCommand[] = []
  const hudModel = new HudModel({
    world,
    hudManager,
    onCommand: (cmd) => sent.push(cmd),
  })
  hudManager.commandSink = hudModel

  const mockCamera = {
    subX: 5000,
    subY: 5000,
    subtileToScreen(x: number, y: number) {
      return { x: (x - 5000) * 16 + 400, y: (y - 5000) * 8 + 300 }
    },
    screenToSubtile(x: number, y: number) {
      return { x: Math.round((x - 400) / 16 + 5000), y: Math.round((y - 300) / 8 + 5000) }
    },
    snapTo() {},
    update() {},
  }

  const mapper = new CommandMapper({
    world,
    hudManager,
    hudModel,
    camera: mockCamera as unknown as NonNullable<CommandMapperDeps['camera']>,
    sendCommand: (cmd) => sent.push(cmd),
  })

  // Act 1 Rogue Encampment (areaId = 1, town)
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 0x12345678, areaId: 1 })
  world.apply({
    type: 'UnitAssign',
    isSelf: true,
    unit: {
      unitType: 0,
      id: 1,
      classId: 1,
      name: 'SorcTown',
      x: 5000,
      y: 5000,
      mode: 5,
      lifePct: 128,
    },
  })
  world.self.mana = 1000
  world.self.maxMana = 1000
  world.self.leftSkill = 47 // Fire Ball
  world.self.rightSkill = 56 // Meteor
  const mutableSkills = world.self.skills as Map<number, number>
  for (const sid of [40, 47, 50, 54, 56, 58, 59, 60, 64]) {
    mutableSkills.set(sid, 20)
  }
  hudManager.hotkeys.setAvailableSkills([
    { skillId: 40, name: 'Frozen Armor', nameZh: '冰封装甲', level: 20, manaCost: 7, leftUsable: false, rightUsable: true },
    { skillId: 47, name: 'Fire Ball', nameZh: '火球', level: 20, manaCost: 14, leftUsable: true, rightUsable: true },
    { skillId: 54, name: 'Teleport', nameZh: '传送', level: 20, manaCost: 5, leftUsable: false, rightUsable: true },
    { skillId: 56, name: 'Meteor', nameZh: '陨石', level: 20, manaCost: 30, leftUsable: false, rightUsable: true },
    { skillId: 58, name: 'Energy Shield', nameZh: '能量护盾', level: 20, manaCost: 5, leftUsable: false, rightUsable: true },
    { skillId: 59, name: 'Blizzard', nameZh: '暴风雪', level: 20, manaCost: 42, leftUsable: false, rightUsable: true },
    { skillId: 60, name: 'Chilling Armor', nameZh: '寒冰装甲', level: 20, manaCost: 17, leftUsable: false, rightUsable: true },
    { skillId: 64, name: 'Frozen Orb', nameZh: '冰封球', level: 20, manaCost: 34, leftUsable: false, rightUsable: true },
  ])

  return { world, hudManager, hudModel, mapper, sent }
}

describe('Classic 1.13c Single-Player Town No-Combat Restriction', () => {
  it('blocks damaging & town-disallowed skills inside Rogue Encampment (Area 1) via LocalLobbyProvider.enterGame while allowing IN_TOWN_SKILL_IDS_113C buffs', async () => {
    const rawD2s = buildMaxedSorcD2s('TownSorc')
    const lobby = new LocalLobbyProvider()
    const adapter = await lobby.enterGame({
      charName: 'TownSorc',
      d2sBytes: rawD2s,
      mapSeed: 0x13572468,
    })
    if (!(adapter instanceof LocalKernelD2gsAdapter113c)) {
      throw new Error('Expected in-thread LocalKernelD2gsAdapter113c')
    }
    try {
      const events: ServerEvent[] = []
      adapter.onEvent((ev) => events.push(ev))
      for (let i = 0; i < 4; i += 1) adapter.stepFrame()

      const pPlayer = adapter.handle.getPlayerPtr()
      const m = adapter.bridge.m
      expect(m.get(pPlayer, D2UnitStrc.dwClassId) >>> 0).toBe(1) // Sorceress loaded from d2sBytes
      expect(STATLIST_GetUnitStat113c(m, pPlayer, 8, 0) | 0).toBeGreaterThanOrEqual(1000 * 256)
      const pPath = m.u32((pPlayer + 0x2c) >>> 0) >>> 0
      const playerX = m.u16((pPath + 0x02) >>> 0)
      const playerY = m.u16((pPath + 0x06) >>> 0)

      // Combat / town-disallowed skills must all be blocked in Area 1
      for (const blockedSkillId of [47, 56, 59, 64]) {
        expect(isSkillAllowedInTown(blockedSkillId)).toBe(false)
        const obs = castRightSkillAndObserve(adapter, events, pPlayer, blockedSkillId, playerX + 6, playerY + 4, 16)
        expect(obs.peakMissiles, `skillId=${String(blockedSkillId)} must not spawn missiles in town`).toBe(0)
        expect(obs.manaDelta, `skillId=${String(blockedSkillId)} must not consume mana in town`).toBe(0)
      }

      // Teleport (#54) must also remain blocked inside town
      expect(isSkillAllowedInTown(54)).toBe(false)
      const tp = castRightSkillAndObserve(adapter, events, pPlayer, 54, playerX + 6, playerY + 4, 16)
      expect(tp.manaDelta).toBe(0)
      expect(m.u16((pPath + 0x02) >>> 0)).toBe(playerX)
      expect(m.u16((pPath + 0x06) >>> 0)).toBe(playerY)

      // Classic 1.13c InTown=1 Sorceress skills must remain allowed in Area 1
      for (const townSkillId of [58, 60, 40]) {
        expect(IN_TOWN_SKILL_IDS_113C.has(townSkillId)).toBe(true)
        const obs = castRightSkillAndObserve(adapter, events, pPlayer, townSkillId, playerX, playerY, 20)
        expect(
          obs.sawCastMode && obs.manaDelta > 0,
          `IN_TOWN_SKILL_IDS_113C skillId=${String(townSkillId)} must be castable in town (sawCastMode=${String(obs.sawCastMode)}, manaDelta=${String(obs.manaDelta)})`,
        ).toBe(true)
      }
    } finally {
      adapter.close()
    }
  })

  it('blocks combat skills on client CommandMapper in Rogue Encampment while allowing authentic IN_TOWN_SKILL_IDS_113C skills', () => {
    const { world, hudManager, hudModel, mapper, sent } = createTownInputHarness()

    hudModel.sync()
    expect(hudManager.hotkeys.inTown).toBe(true)

    // Right-click Meteor (#56) in Rogue Encampment -> blocked, triggers not-in-town speech
    sent.length = 0
    world.drainWorldSoundRequests()
    mapper.handlePointerDown(480, 320, 2, 1000)
    expect(sent.length).toBe(0)
    expect(world.drainWorldSoundRequests().length).toBeGreaterThan(0)

    // Quick-cast Fire Ball (#47), Teleport (#54), Blizzard (#59), Frozen Orb (#64) -> all blocked
    for (const [idx, skillId] of [47, 54, 59, 64].entries()) {
      sent.length = 0
      const ok = mapper.quickCastSkillAtCursor(skillId, undefined, 2000 + idx * 500)
      expect(ok, `quickCast skillId=${String(skillId)} must be rejected in town`).toBe(false)
      expect(sent.length).toBe(0)
    }

    // Shift + Left-click Fire Ball (#47) -> blocked
    sent.length = 0
    mapper.handleKeyDown({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }, 5000)
    mapper.handlePointerDown(480, 320, 0, 5100)
    mapper.handleKeyUp({ key: 'Shift', code: 'ShiftLeft', shiftKey: false }, 5150)
    expect(sent.some((c) => c.type === 'SkillAt' || c.type === 'SkillOn')).toBe(false)

    // Client missile stepper removes non-town missiles in Area 1
    const worldAny = world as unknown as {
      spawnMissileByKey: (
        key: string,
        x: number,
        y: number,
        tx: number,
        ty: number,
        opts: { ownerType: string; ownerId: number },
      ) => { key: string }
      stepMissileUnit: (u: { key: string }) => void
    }
    const fb = worldAny.spawnMissileByKey('fireball', 5000, 5000, 5015, 5000, {
      ownerType: 'player',
      ownerId: 1,
    })
    worldAny.stepMissileUnit(fb)
    expect(world.units.has(fb.key)).toBe(false)

    // Authentic IN_TOWN_SKILL_IDS_113C skills (Energy Shield #58, Chilling Armor #60) remain allowed
    for (const [idx, skillId] of [58, 60].entries()) {
      sent.length = 0
      world.drainWorldSoundRequests()
      const ok = mapper.quickCastSkillAtCursor(skillId, undefined, 7000 + idx * 1200)
      expect(ok, `quickCast IN_TOWN skillId=${String(skillId)} must succeed in town`).toBe(true)
      expect(sent.some((c) => c.type === 'SkillAt')).toBe(true)
    }
  })
})
