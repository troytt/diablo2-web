/**
 * Issue #937: 1.13c `D2Client.dll` (`0x6fb4f830`, `0x6fb50250 -> 0x6fb502d4`, `0x6fb50375`) and
 * `D2Game.dll` (`0x6fcecfe0 -> 0x6fce00c0 -> 0x6fce0947`) parity for Charsi Imbue, Larzuk Add Sockets,
 * and Anya Personalize confirmation lifecycle.
 */
import { describe, expect, it, vi } from 'vitest'
import { ClientWorld } from '../src/client/world/client-world.ts'
import { HudManager } from '../src/client/ui/hud-manager.ts'
import { HudModel } from '../src/client/ui-model/hud-model.ts'
import { decode0x58OpenUi, type ClientCommand, type ItemData } from '../src/netproto/index.ts'

function createArtisanTestHarness() {
  const world = new ClientWorld()
  const hud = new HudManager()
  const commands: ClientCommand[] = []
  const model = new HudModel({
    world,
    hudManager: hud,
    onCommand: (cmd) => {
      commands.push(cmd)
      world.noteOutgoingCommand(cmd)
    },
  })
  world.apply({
    type: 'UnitAssign',
    isSelf: true,
    unit: {
      unitType: 'player',
      id: 1,
      classId: 4, // Barbarian
      name: 'Tester',
      x: 5100,
      y: 5050,
      lifePct: 128,
      mode: 1,
    },
  } as any)
  world.apply({ type: 'StatSet', stat: 12, value: 35, param: 0 } as any)
  return { world, hud, model, commands }
}

function clickHud(hud: HudManager, x: number, y: number, button = 0): void {
  hud.handleHudMouseDown({
    clientX: x,
    clientY: y,
    _logicalX: x,
    _logicalY: y,
    button,
    shiftKey: false,
    ctrlKey: false,
    defaultPrevented: false,
    preventDefault: () => {},
    stopPropagation: () => {},
  } as unknown as MouseEvent)
}

/**
 * Mouse-down + mouse-up on the same logical point.
 * Per `D2Client.dll 0x6FB4F7B0 -> 0x6FB4F830`, useitem confirm/close buttons latch the depressed
 * cell on mouse-down and commit on mouse-up back inside the button rect.
 */
function clickAndReleaseHud(hud: HudManager, x: number, y: number, button = 0): void {
  clickHud(hud, x, y, button)
  hud.handleHudMouseUp(x, y, button)
}

function makeItemData(overrides: Partial<ItemData> & { id: number; code: string }): ItemData {
  return {
    itemId: overrides.id,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags: 0x10,
    rawFlags: 0x10,
    version: 100,
    location: 0,
    container: 'inventory',
    bodyLoc: 0,
    equippedSlot: 0,
    gridX: 0,
    gridY: 0,
    storePage: 1,
    storagePage: 1,
    worldX: 0,
    worldY: 0,
    x: 0,
    y: 0,
    rawCode: `${overrides.code} `,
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
    equipped: false,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    quality: 2,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    ...overrides,
  }
}

describe('Issue #937: Larzuk Add Sockets, Charsi Imbue, and Anya Personalize confirm flow (1.13c)', () => {
  it('Larzuk add_sockets confirm sends only C2S 0x38 (no premature 0x30 NpcCancel, no Charsi imbue hijack, no stone menu pop) and completes on S2C 0x58 (uiId=6, unitId=npcId)', () => {
    // D2Client.dll 0x6FB5034C..0x6FB5035F drops a left click < 0x190 ms (400 ms) after window open
    // (0x6FB4FF8E) or the previous accepted click; advance monotonic clock past 400 ms per read.
    let fakeNowMs = 1_000_000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => (fakeNowMs += 500))
    try {
      const { world, hud, model, commands } = createArtisanTestHarness()
      const larzukId = 5110
      world.apply({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: larzukId,
          classId: 511, // Larzuk
          x: 5104,
          y: 5050,
          lifePct: 128,
          mode: 1,
        },
      } as any)

      // Both A1Q3 Imbue (quest[3]) and A5Q1 Siege on Harrogath (quest[35]) rewards are available:
      // confirming Larzuk Add Sockets must NOT trigger client-side Charsi Imbue!
      world.quests[3] = 0x0002
      world.quests[35] = 0x0002

      const monarch: ItemData = makeItemData({
        id: 8001,
        code: 'uit',
        quality: 2, // Normal
        ilvl: 72,
        invWidth: 2,
        invHeight: 3,
        location: 0,
        container: 'inventory',
        gridX: 0,
        gridY: 0,
        x: 0,
        y: 0,
        stats: [{ statId: 31, param: 0, value: 148 }],
      })
      const charm: ItemData = makeItemData({
        id: 8002,
        code: 'cm1',
        quality: 4,
        ilvl: 50,
        invWidth: 1,
        invHeight: 1,
        location: 0,
        container: 'inventory',
        gridX: 5,
        gridY: 0,
        x: 5,
        y: 0,
      })
      world.containers.applyItemEvent(0x00, monarch, 'inventory', 1)
      world.containers.applyItemEvent(0x00, charm, 'inventory', 1)
      model.syncFromWorld()

      // 1. Interact with Larzuk and select 'add_sockets' from NPC menu (0x6fafbe10 -> 0x6fafbd00 -> 0x6fb4ff70)
      world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: larzukId } })
      model.handleNpcMenuAction('add_sockets', larzukId)
      expect(hud.leftPanel).toBe('add_sockets')
      expect(hud.rightPanel).toBe('inv')
      expect(hud.inventory.visible).toBe(true)
      expect(commands.some((c) => c.type === 'NpcCancel')).toBe(false)

      // 2. Pick up Monarch from inventory to cursor (C2S 0x19 ItemToCursor) and server puts it on cursor
      clickHud(hud, 419 + 14, 315 + 14)
      expect(commands).toContainEqual({ type: 'ItemToCursor', itemId: 8001 })
      world.containers.removeItemById(8001)
      world.containers.applyItemEvent(0x02, { ...monarch, location: 4, container: 'cursor' }, 'cursor', 1)
      model.syncFromWorld()
      expect(hud.inventory.cursorItem?.id).toBe('8001')

      // 3. Place Monarch into useitem slot [123..211, 106..220] (0x6fb5038e -> 0x6fb4f950: state 1 -> 2)
      clickAndReleaseHud(hud, 167, 160)
      expect(hud.worldPanels.questRewardItem?.id).toBe('8001')
      expect(hud.inventory.cursorItem).toBeNull()

      // 4. While useitem slot is occupied (state == 2, 0x6fb50375), clicking another item in the inventory
      // grid must NOT emit ItemToCursor (which would desync pCursorItem on the server).
      commands.length = 0
      clickHud(hud, 419 + 5 * 29 + 14, 315 + 14)
      expect(commands).toEqual([])
      expect(hud.worldPanels.questRewardItem?.id).toBe('8001')

      // 5. Click Confirm button 0 [122..154, 224..256] (0x6fb4f7b0 latch on mouse-down -> 0x6fb4f830 ->
      // 0x6faf5fb0 on mouse-up): sends ONLY C2S 0x38 NpcEntityAction(action=0, npcId=larzukId, complement=8001),
      // enters state 3 waiting for S2C 0x58 (keeps leftPanel='add_sockets' & wait popup open, does NOT send
      // C2S 0x30 NpcCancel yet, does NOT re-open NPC stone menu, keeps inventory open).
      clickHud(hud, 138, 240)
      expect(commands).toEqual([])
      hud.handleHudMouseUp(138, 240, 0)
      expect(commands).toEqual([
        {
          type: 'NpcEntityAction',
          action: 0,
          npcId: larzukId,
          complement: 8001,
        },
      ])
      expect(world.itemAcceptState).toBe(3)
      expect((hud.worldPanels as any).itemAcceptWaiting).toBe(true)
      expect(hud.leftPanel).toBe('add_sockets')
      expect(hud.rightPanel).toBe('inv')
      expect(hud.inventory.visible).toBe(true)
      expect(hud.worldPanels.npcMenu).toBeNull()
      // Monarch was NOT hijacked by client-side Charsi Imbue (still quality 2, A1Q3 bit still intact)
      expect(world.containers.cursor?.quality).toBe(2)
      expect(world.quests[3]! & 0x0002).toBe(0x0002)

      // 6. Server D2Game.dll 0x6fce05aa..0x6fce0947 adds 4 sockets to Monarch on cursor and sends
      // 7-byte S2C 0x58: [0x58, u32(larzukId), 6, 0]
      world.containers.removeItemById(8001)
      world.containers.applyItemEvent(
        0x02,
        {
          ...monarch,
          location: 4,
          container: 'cursor',
          socketed: true,
          totalSockets: 4,
        },
        'cursor',
        1,
      )
      const raw58 = new Uint8Array(7)
      raw58[0] = 0x58
      new DataView(raw58.buffer).setUint32(1, larzukId, true)
      raw58[5] = 6
      raw58[6] = 0
      const openUiEv = decode0x58OpenUi(raw58)
      expect(openUiEv).toMatchObject({ type: 'OpenUi', unitId: larzukId, uiId: 6 })

      commands.length = 0
      world.apply(openUiEv)

      // D2Client.dll 0x6fb502d4 -> 0x6fb4f9e0 -> 0x6fb4fa7b UI_SetState(0x0E, 1, 0) -> 0x6faf8150 -> 0x6faf7b20:
      // closes composite UI_ANVIL (0x0E, including Inventory) without re-opening 'imbue', keeps the
      // 4-socket Monarch on cursor, and sends C2S 0x30 NpcCancel(larzukId).
      expect(world.itemAcceptState).toBe(0)
      expect((hud.worldPanels as any).itemAcceptWaiting).toBe(false)
      expect(hud.leftPanel).toBe('none')
      expect(hud.rightPanel).toBe('none')
      expect(hud.inventory.visible).toBe(false)
      expect(hud.worldPanels.npcMenu).toBeNull()
      expect(hud.inventory.cursorItem?.id).toBe('8001')
      expect(hud.inventory.cursorItem?.sockets).toBe(4)
      expect(commands).toEqual([
        {
          type: 'NpcCancel',
          target: { unitType: 1, id: larzukId },
        },
      ])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('Charsi imbue and Anya personalize complete on S2C 0x58 (uiId=6 or 7, unitId=npcId) by sending NpcCancel without re-opening artisan panels', () => {
    // D2Client.dll 0x6FB5034C..0x6FB5035F 400 ms click debounce
    let fakeNowMs = 2_000_000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => (fakeNowMs += 500))
    try {
      const { world, hud, model, commands } = createArtisanTestHarness()
      const anyaId = 5120
      world.apply({
        type: 'UnitAssign',
        unit: {
          unitType: 'monster',
          id: anyaId,
          classId: 512, // Anya
          x: 5106,
          y: 5050,
          lifePct: 128,
          mode: 1,
        },
      } as any)
      world.quests[38] = 0x0002

      const helm: ItemData = makeItemData({
        id: 9001,
        code: 'ci3',
        quality: 7, // Unique (eligible for personalize and sockets, ineligible for imbue)
        ilvl: 85,
        invWidth: 2,
        invHeight: 2,
        location: 4,
        container: 'cursor',
      })
      world.containers.applyItemEvent(0x02, helm, 'cursor', 1)
      model.syncFromWorld()

      world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: anyaId } })
      model.handleNpcMenuAction('personalize', anyaId)
      expect(hud.leftPanel).toBe('personalize')

      // Place Diadem in slot and confirm via mouse-down latch + mouse-up commit (0x6FB4F7B0 -> 0x6FB4F830)
      clickAndReleaseHud(hud, 167, 160)
      expect(hud.worldPanels.questRewardItem?.id).toBe('9001')
      commands.length = 0
      clickAndReleaseHud(hud, 138, 240)
      expect(commands).toEqual([
        {
          type: 'NpcEntityAction',
          action: 0,
          npcId: anyaId,
          complement: 9001,
        },
      ])
      expect(world.itemAcceptState).toBe(3)
      expect(hud.leftPanel).toBe('personalize')

      // Server sends S2C 0x58 with unitId = anyaId, uiId = 6 (success)
      commands.length = 0
      world.apply({
        type: 'OpenUi',
        unitId: anyaId,
        unitType: 1,
        uiId: 6,
        extra: 0,
      })
      expect(world.itemAcceptState).toBe(0)
      expect(hud.leftPanel).toBe('none')
      // D2Client.dll 0x6fb502d4 -> 0x6fb4f9e0 -> 0x6fb4fa7b UI_SetState(0x0E, 1, 0): closes Inventory too.
      expect(hud.rightPanel).toBe('none')
      expect(hud.inventory.visible).toBe(false)
      expect(commands).toEqual([
        {
          type: 'NpcCancel',
          target: { unitType: 1, id: anyaId },
        },
      ])
    } finally {
      nowSpy.mockRestore()
    }
  })

  it('Charsi imbue confirm sends C2S 0x38 without confusing itemIds matching town area ids (1, 40, 75, 109) and completes server-authoritatively on S2C 0x58', () => {
    // D2Client.dll 0x6FB4F830 -> 0x6FAF5FB0 sends C2S 0x38 { action: 0, npcId: [0x6FBC971D], complement: itemId }
    // and enters state 3 (no speculative client-side imbue mutation); server D2Game.dll sends the imbued
    // rare item update + S2C 0x58 (uiId=6, unitId=charsiId).
    let fakeNowMs = 3_000_000
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => (fakeNowMs += 500))
    try {
      for (const itemId of [1, 40, 75, 109]) {
        const { world, hud, model, commands } = createArtisanTestHarness()
        const charsiId = 1540
        world.apply({
          type: 'UnitAssign',
          unit: {
            unitType: 'monster',
            id: charsiId,
            classId: 154, // Charsi
            x: 5100,
            y: 5040,
            lifePct: 128,
            mode: 1,
          },
        } as any)

        const diadem: ItemData = makeItemData({
          id: itemId,
          code: 'ci3',
          quality: 2,
          ilvl: 85,
          invWidth: 2,
          invHeight: 2,
          location: 4,
          container: 'cursor',
        })
        world.containers.applyItemEvent(0x02, diadem, 'cursor', 1)
        model.syncFromWorld()

        ;(world as any)._hasQuestInfo = true
        world.quests[3] = 0x0002
        world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: charsiId } })
        model.handleNpcMenuAction('imbue', charsiId)
        expect(hud.leftPanel).toBe('imbue')

        clickAndReleaseHud(hud, 167, 160)
        expect(hud.worldPanels.questRewardItem?.id).toBe(String(itemId))

        commands.length = 0
        clickAndReleaseHud(hud, 138, 240)

        expect(commands).toEqual([
          {
            type: 'NpcEntityAction',
            action: 0,
            npcId: charsiId,
            complement: itemId,
          },
        ])
        // State 3 holds the window open without speculative local imbue until server responds (0x6FB4F830)
        expect(world.itemAcceptState).toBe(3)
        expect((hud.worldPanels as any).itemAcceptWaiting).toBe(true)
        expect(hud.leftPanel).toBe('imbue')
        expect(world.containers.cursor?.quality).toBe(2)

        // Server D2Game.dll sends the imbued rare Diadem on cursor + S2C 0x58 (uiId=6, unitId=charsiId)
        world.containers.removeItemById(itemId)
        world.containers.applyItemEvent(
          0x02,
          {
            ...diadem,
            quality: 6, // Rare
            stats: [{ statId: 31, param: 0, value: 85 }],
          },
          'cursor',
          1,
        )
        commands.length = 0
        world.apply({
          type: 'OpenUi',
          unitId: charsiId,
          unitType: 1,
          uiId: 6,
          extra: 0,
        })

        expect(world.itemAcceptState).toBe(0)
        expect(hud.leftPanel).toBe('none')
        // D2Client.dll 0x6fb502d4 -> 0x6fb4f9e0 -> 0x6fb4fa7b UI_SetState(0x0E, 1, 0): closes Inventory too.
        expect(hud.rightPanel).toBe('none')
        expect(hud.inventory.visible).toBe(false)
        expect(world.containers.cursor?.id).toBe(itemId)
        expect(world.containers.cursor?.quality).toBe(6)
        expect((world.containers.cursor?.stats?.length ?? 0) > 0).toBe(true)
        const cursorAfter = hud.inventory.cursorItem as any
        expect(cursorAfter?.id).toBe(String(itemId))
        expect(cursorAfter?.quality).toBe('rare')
        expect(commands).toEqual([
          {
            type: 'NpcCancel',
            target: { unitType: 1, id: charsiId },
          },
        ])
      }
    } finally {
      nowSpy.mockRestore()
    }
  })
})
