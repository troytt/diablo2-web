/**
 * @file tests/oracle/k5/phase2d-spell-icon-cold-reg.test.ts
 * `[K5 / #2031]` Phase 2D-1 Cold ESM Spell-Icon Self-Registration Regression Test:
 *
 * Intentionally MUST NOT import `replay-113c.ts`, `k4-quest-replay-113c.ts`, or any snapshot
 * loader that calls `installK4QuestReplay113c()`. Proves that `C2S_DispatchRawMem113c` (`0x20` /
 * `0x26`) dispatches through `gItemSpellTable` (`0x6FD27238`) solely via the cold ESM
 * self-registration in `c2s-dispatch-113c.ts` / `spell-icon-dispatch-113c.ts`.
 */

import { describe, expect, it } from 'vitest'
import {
  INVENTORY_GetFirstItem113c,
  INVENTORY_GetNextItem113c,
} from '../../../src/d2kern-113c/common/inventory.ts'
import { ITEMS_GetBaseCode113c } from '../../../src/d2kern-113c/common/items.ts'
import { STATLIST_GetUnitStat113c } from '../../../src/d2kern-113c/common/statlist.ts'
import { C2S_DispatchRawMem113c } from '../../../src/d2kern-113c/game/c2s-dispatch-113c.ts'
import { ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c } from '../../../src/d2kern-113c/game/k2-w12b1-113c.ts'
import { D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import type { ItemData } from '../../../src/netproto/domain/ids.ts'
import { encodeC2sGameLogon } from '../../../src/netproto/index.ts'
import { getServerItemDataTables } from '../../../src/server/index.ts'
import { D2gsKernelBridge113c } from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import { writeItemListSection } from '../../../src/server/save/d2s-writer.ts'

const ITEM_TABLES = getServerItemDataTables()
const SCRATCH_PKT_VA = 0x7e410000
const SCRATCH_JM_VA = 0x7e412000
const SCRATCH_OUT_VA = 0x7e416000

function u32le(v: number): [number, number, number, number] {
  const u = v >>> 0
  return [u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff]
}

function makeColdItem(code: string, overrides: Partial<ItemData> = {}): ItemData {
  const padded = code.padEnd(4, ' ')
  const loc = overrides.location ?? 0
  const bodyLoc = overrides.bodyLoc ?? overrides.equippedSlot ?? 0
  const gridX = overrides.gridX ?? overrides.x ?? 0
  const gridY = overrides.gridY ?? overrides.y ?? 0
  const storePage = overrides.storePage ?? overrides.storagePage ?? (loc === 0 ? 1 : 0)
  const compact = overrides.compact ?? true
  return {
    id: 0,
    itemId: 0,
    opcode: 0x9c,
    action: 0,
    category: 0,
    flags: 0,
    rawFlags: 0,
    version: 101,
    location: loc,
    container: loc === 1 ? 'equipment' : loc === 2 ? 'belt' : 'inventory',
    bodyLoc,
    equippedSlot: bodyLoc,
    gridX,
    gridY,
    storePage,
    storagePage: storePage,
    worldX: 0,
    worldY: 0,
    x: gridX,
    y: gridY,
    code: code.trim(),
    rawCode: padded,
    compact,
    simple: compact,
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
    equipped: loc === 1,
    socketedChildCount: 0,
    usedSockets: 0,
    totalSockets: 0,
    ilvl: 20,
    quality: 2,
    invWidth: 1,
    invHeight: 1,
    stats: [],
    setBonusStats: [],
    runewordStats: [],
    socketedItems: [],
    ...overrides,
  }
}

function dispatchPkt(bridge: D2gsKernelBridge113c, pPlayer: number, pkt: Uint8Array): number {
  for (let i = 0; i < pkt.length; i++) {
    bridge.m.setU8((SCRATCH_PKT_VA + i) >>> 0, pkt[i]!)
  }
  return C2S_DispatchRawMem113c(bridge.m, bridge.pGame, pPlayer, SCRATCH_PKT_VA, pkt.length) | 0
}

function findInvItemByCode(
  bridge: D2gsKernelBridge113c,
  pPlayer: number,
  code4: string,
  animMode?: number,
): number {
  const padded = code4.padEnd(4, ' ')
  const want =
    (padded.charCodeAt(0) |
      (padded.charCodeAt(1) << 8) |
      (padded.charCodeAt(2) << 16) |
      (padded.charCodeAt(3) << 24)) >>>
    0
  const pInv = bridge.m.get(pPlayer, D2UnitStrc.pInventory) >>> 0
  let pCur = INVENTORY_GetFirstItem113c(bridge.m, pInv) >>> 0
  while (pCur !== 0) {
    if ((ITEMS_GetBaseCode113c(bridge.m, pCur) >>> 0) === want) {
      if (animMode === undefined || bridge.m.get(pCur, D2UnitStrc.dwAnimMode) === animMode) {
        return pCur
      }
    }
    pCur = INVENTORY_GetNextItem113c(bridge.m, pCur) >>> 0
  }
  return 0
}

describe('[K5 / #2031] Phase 2D-1 Cold ESM Spell-Icon Self-Registration (no k4-quest-replay)', () => {
  it('dispatches C2S 0x20 (isc -> S2C 0x3F) and C2S 0x26 (bShiftMerc=1 hp1 heal) solely via c2s-dispatch self-registration', () => {
    const bridge = new D2gsKernelBridge113c({
      areaId: 1,
      spawnX: 5560,
      spawnY: 5920,
      expansion: true,
      initialPlayerStats: {
        0: 100,
        1: 100,
        2: 100,
        3: 100,
        6: 80 << 8,
        7: 100 << 8,
        8: 80 << 8,
        9: 100 << 8,
        12: 20,
      },
    })

    const handle = bridge.registerHeadlessClient(1, {
      defaultCharName: 'ColdRegSorc',
      defaultCharClass: 1,
    })
    bridge.feedC2SPacket(
      1,
      encodeC2sGameLogon({
        gameHash: 0,
        gameToken: 1,
        charClass: 1,
        versionByte: 0x0d,
        charName: 'ColdRegSorc',
      }),
    )
    bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)

    const pPlayer = handle.getPlayerPtr() >>> 0
    expect(pPlayer).not.toBe(0)

    const jm = writeItemListSection(
      [
        makeColdItem('isc', { compact: true, location: 0, gridX: 0, gridY: 0, storagePage: 1 }),
        makeColdItem('hbl', { compact: false, location: 1, equippedSlot: 8, storagePage: 0 }),
        makeColdItem('hp1', { compact: true, location: 2, gridX: 0, gridY: 0, storagePage: 0 }),
      ],
      ITEM_TABLES,
    )
    for (let i = 0; i < jm.length; i++) {
      bridge.m.setU8((SCRATCH_JM_VA + i) >>> 0, jm[i]!)
    }
    bridge.m.setU32(SCRATCH_OUT_VA, 0)
    expect(
      ITEMS_DeserializeAndPlaceItemListFromJMStream_6FC74810_113c(
        bridge.m,
        SCRATCH_JM_VA,
        bridge.pGame,
        pPlayer,
        0x60,
        jm.length,
        0,
        SCRATCH_OUT_VA,
      ),
    ).toBe(0)
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)

    // 1. C2S 0x20 on Identify Scroll ('isc ') -> gItemSpellTable[1] precheck 0x6FCCCFD0 -> S2C 0x3F
    const pIsc = findInvItemByCode(bridge, pPlayer, 'isc ')
    expect(pIsc).not.toBe(0)
    const iscId = bridge.m.get(pIsc, D2UnitStrc.dwUnitId) >>> 0
    const pkt20 = new Uint8Array([0x20, ...u32le(iscId), ...u32le(5560), ...u32le(5920)])
    expect(dispatchPkt(bridge, pPlayer, pkt20)).toBe(0)
    bridge.stepFrame()
    const pkts20 = bridge.drainUncompressedS2CPackets(1)
    expect(pkts20.some((p) => p.opcode === 0x3f)).toBe(true)
    expect(pkts20.some((p) => p.opcode === 0x7c)).toBe(false)

    // 2. C2S 0x26 bShiftMerc=1 on belt 'hp1 ' -> gItemSpellTable[3] 0x6FCCEDC0 heals hired merc
    const merc = bridge.createKernelMonsterInRoom({ classId: 271, x: 5562, y: 5920, hp: 20, maxHp: 200 })
    const pPlrData = bridge.m.get(pPlayer, D2UnitStrc.pUnitData) >>> 0
    const pPetBase = bridge.m.u32(bridge.m.u32((pPlrData + 0x44) >>> 0) >>> 0) >>> 0
    const pMercNode = bridge.m.alloc(0x20) >>> 0
    bridge.m.setU8(pMercNode, 0)
    bridge.m.setU32((pMercNode + 0x04) >>> 0, merc.unitId >>> 0)
    bridge.m.setU32((pPetBase + 0x54) >>> 0, pMercNode)

    const pBeltHp = findInvItemByCode(bridge, pPlayer, 'hp1 ', 2)
    expect(pBeltHp).not.toBe(0)
    const beltHpId = bridge.m.get(pBeltHp, D2UnitStrc.dwUnitId) >>> 0
    const mercHpBefore = STATLIST_GetUnitStat113c(bridge.m, merc.pMonster, 6, 0) >> 8
    const pkt26 = new Uint8Array([0x26, ...u32le(beltHpId), ...u32le(1), 0, 0, 0, 0])
    expect(dispatchPkt(bridge, pPlayer, pkt26)).toBe(0)
    expect(STATLIST_GetUnitStat113c(bridge.m, merc.pMonster, 0x4a, 0)).toBeGreaterThan(0)
    for (let f = 0; f < 100; f++) {
      bridge.stepFrame()
    }
    bridge.drainUncompressedS2CPackets(1)
    expect(STATLIST_GetUnitStat113c(bridge.m, merc.pMonster, 6, 0) >> 8).toBeGreaterThan(mercHpBefore)
  })
})
