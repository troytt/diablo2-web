/**
 * @file tests/oracle/k5/phase2d-cutover-kernel.test.ts
 * `[K5 / #2031]` Phase 2D-2 Atomic Single-Truth `pPlayer->pInventory` Cutover Verification Suite:
 * Exercises EVERY live Feature 9, 10, and 11 C2S flow end-to-end on a fresh `D2gsKernelBridge113c`
 * (and `LocalKernelD2gsAdapter113c` for `.d2s` roundtrip) with ZERO shadow `ownedItems[]` arrays:
 *  1. `C2S 0x60` weapon swap (`pClient+0x45C`, `pPlayerData+0x84/+0x80`, `S2C 0x97`, `S2C 0x23`) +
 *     `D2GAME_ITEMSTAT_OnStatChangedCallback113c` (`0x6FCF9470`) live `+skills` / `oskill`
 *     (`stat 97`, `stat 107`, `stat 127`) across equip, unequip, weapon swap, and socketing.
 *  2. Gheed Gamble (`0x13 -> 0x2F -> 0x38(2)` emitting `14x 0x9C (act=11)` -> `0x32 (dwBufferType=2)`
 *     gamble buy -> `0x30` frees per-player gamble inventory).
 *  3. Deckard Cain `265` Paid (`100g/item` without Q4b0) & Free (with Q4b0) `0x34` + Tristram Cain `146` rejection.
 *  4. Charsi (`154`) Single, Repair-All (`0x80000000`), and Low-Gold Partial Durability Repair (`0x35`).
 *  5. Horadric Cube Transmute (`0x20 box -> 0x4F 0x18`, `3x gcr -> gfr` -> `0x4F 0x17` close).
 *  6. Socket (`0x28`) + Authentic 1.13c Runewords (`Stealth` `0x509e`, `Delirium` `0x2a9e`, Ladder-gated `Spirit`).
 *  7. Stash (`0x13 #267 -> 0x4F 0x14/0x13/0x12` deposit/withdraw + `0x19/0x1E` gold sync + close) +
 *     Drop Gold (`0x50` spawning ground `gld` + pickup `0x16`).
 *  8. `.d2s` export + reload roundtrip via one-way `getPlayerOwnedItems` kernel projection +
 *     static zero-`ownedItems` guard on `src/server/net/d2gs-kernel-bridge-113c.ts`.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { QUESTRECORD_SetQuestState113c } from '../../../src/d2kern-113c/common/quest-record.ts'
import {
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillLevel113c,
} from '../../../src/d2kern-113c/common/skills.ts'
import { STATLIST_GetUnitStat113c } from '../../../src/d2kern-113c/common/statlist.ts'
import { UNITS_GetX113c, UNITS_GetY113c } from '../../../src/d2kern-113c/common/unit.ts'
import { PLAYER_GetQuestRecordForDifficulty_6FC21020_113c } from '../../../src/d2kern-113c/game/k2-laneH-0x6fc2-w1-113c.ts'
import { D2UnitStrc } from '../../../src/d2kern-113c/mem/layout.generated.ts'
import {
  ClickButtonId,
  NpcActionId,
  decodeD2gsItemPacket,
  encodeC2sClickButton,
  encodeC2sDropGold,
  encodeC2sGameLogon,
  encodeC2sInteract,
  encodeC2sItemEquip,
  encodeC2sItemPickup,
  encodeC2sItemToCube,
  encodeC2sItemToCursor,
  encodeC2sItemUnequip,
  encodeC2sItemUse,
  encodeC2sNpcBuy,
  encodeC2sNpcCancel,
  encodeC2sNpcEntityAction,
  encodeC2sNpcIdentifyAll,
  encodeC2sNpcInit,
  encodeC2sNpcRepairAll,
  encodeC2sNpcRepairItem,
  encodeC2sSelectSkill,
  encodeC2sSocketItem,
  getDefault113cItemDataTables,
  type CharClassId,
  type ItemData,
} from '../../../src/netproto/index.ts'
import {
  D2gsKernelBridge113c,
  type D2gsKernelBridgeOptions113c,
} from '../../../src/server/net/d2gs-kernel-bridge-113c.ts'
import { LocalKernelD2gsAdapter113c } from '../../../src/server/net/local-kernel-d2gs-adapter-113c.ts'
import { readD2sSave113c, type D2sItemInput } from '../../../src/server/save/d2s-reader.ts'
import {
  createDefaultQuestData,
  createDefaultWaypointData,
  writeD2sSave113c,
} from '../../../src/server/save/d2s-writer.ts'

const REPO_ROOT = resolve(__dirname, '../../..')
const ITEM_TABLES = getDefault113cItemDataTables()

const STAT_STRENGTH = 0
const STAT_LEVEL = 12
const STAT_GOLD = 14
const STAT_GOLDBANK = 15
const STAT_DURABILITY = 72
const STAT_ITEM_NONCLASSSKILL = 97
const STAT_ITEM_SINGLESKILL = 107
const STAT_ITEM_ALLSKILLS = 127
const STAT_ITEM_NUMSOCKETS = 194

function mkItem(
  code: string,
  overrides: Partial<ItemData> = {},
): ItemData {
  const compact = overrides.compact ?? false
  const identified = overrides.identified ?? true
  const location = overrides.location ?? 0
  const bodyLoc = overrides.bodyLoc ?? 0
  const gridX = overrides.gridX ?? overrides.x ?? 0
  const gridY = overrides.gridY ?? overrides.y ?? 0
  const flags = overrides.flags ?? (identified ? 0x10 : 0)
  return {
    ...overrides,
    id: overrides.id ?? 0,
    itemId: overrides.itemId ?? 0,
    opcode: overrides.opcode ?? 0x9c,
    action: overrides.action ?? 0,
    category: overrides.category ?? 0,
    flags,
    rawFlags: overrides.rawFlags ?? flags,
    version: overrides.version ?? 101,
    location,
    container: overrides.container ?? 'inventory',
    bodyLoc,
    equippedSlot: overrides.equippedSlot ?? bodyLoc,
    gridX,
    gridY,
    storePage: overrides.storePage ?? (location === 1 ? 0 : 1),
    storagePage: overrides.storagePage ?? (location === 1 ? 0 : 1),
    worldX: overrides.worldX ?? 0,
    worldY: overrides.worldY ?? 0,
    x: overrides.x ?? gridX,
    y: overrides.y ?? gridY,
    code,
    rawCode: overrides.rawCode ?? code.padEnd(4, ' ').slice(0, 4),
    compact,
    simple: overrides.simple ?? compact,
    identified,
    socketed:
      overrides.socketed ??
      Boolean(overrides.totalSockets && overrides.totalSockets > 0),
    ethereal: overrides.ethereal ?? false,
    runeword: overrides.runeword ?? false,
    personalized: overrides.personalized ?? false,
    isEar: overrides.isEar ?? false,
    newItem: overrides.newItem ?? false,
    starterItem: overrides.starterItem ?? false,
    broken: overrides.broken ?? false,
    inSocket: overrides.inSocket ?? false,
    equipped: overrides.equipped ?? location === 1,
    socketedChildCount: overrides.socketedChildCount ?? 0,
    usedSockets: overrides.usedSockets ?? 0,
    totalSockets: overrides.totalSockets ?? 0,
    ilvl: overrides.ilvl ?? 25,
    quality: overrides.quality ?? 2,
    invWidth: overrides.invWidth ?? 1,
    invHeight: overrides.invHeight ?? 1,
    stats: overrides.stats ?? [],
    setBonusStats: overrides.setBonusStats ?? [],
    runewordStats: overrides.runewordStats ?? [],
  }
}

function bootBridge(
  opts: D2gsKernelBridgeOptions113c,
  charClass: CharClassId = 1,
  charName = 'CutoverHero',
) {
  const bridge = new D2gsKernelBridge113c({
    areaId: 1,
    spawnX: 5560,
    spawnY: 5920,
    expansion: true,
    ...opts,
  })
  const handle = bridge.registerHeadlessClient(1, {
    defaultCharClass: charClass,
    defaultCharName: charName,
  })
  bridge.feedC2SPacket(
    1,
    encodeC2sGameLogon({
      gameHash: 0x11223344,
      gameToken: 1,
      charClass,
      versionByte: 0x0d,
      charName,
    }),
  )
  bridge.feedC2SPacket(1, new Uint8Array([0x6b]))
  bridge.stepFrame()
  bridge.drainUncompressedS2CPackets(1)
  return { bridge, handle, pPlayer: handle.getPlayerPtr() }
}

describe('[K5 / #2031] Phase 2D-2 Atomic Single-Truth pPlayer->pInventory Cutover', () => {
  it('routes C2S 0x60 weapon swap (pClient+0x45C, pPlayerData+0x84/+0x80, 0x97/0x23) and 0x6FCF9470 (+skills/oskill/allskills) through kernel', () => {
    const { bridge, pPlayer } = bootBridge(
      {
        // Authentic 1.13c `Misc.txt`: Fal rune (`r19`) requires `levelreq = 41`
        initialPlayerStats: { [STAT_STRENGTH]: 50, [STAT_LEVEL]: 50 },
        initialLeftSkill: 36, // Fire Bolt
        initialRightSkill: 54, // Teleport
        initialAltLeftSkill: 0, // Attack
        initialAltRightSkill: 39, // Ice Bolt
        initialSkillLevels: { 36: 1, 39: 1 },
        initialItems: [
          mkItem('sst', {
            location: 1,
            bodyLoc: 4,
            quality: 4,
            totalSockets: 1,
            stats: [
              { statId: STAT_ITEM_SINGLESKILL, param: 36, value: 2 }, // +2 Fire Bolt
              { statId: STAT_ITEM_NONCLASSSKILL, param: 54, value: 1 }, // +1 Teleport Oskill
              { statId: STAT_ITEM_ALLSKILLS, param: 0, value: 1 }, // +1 All Skills
            ],
          }),
          mkItem('wnd', {
            location: 1,
            bodyLoc: 11,
            quality: 4,
            stats: [{ statId: STAT_ITEM_SINGLESKILL, param: 39, value: 3 }], // +3 Ice Bolt on swap
          }),
          mkItem('r19', { location: 0, gridX: 0, gridY: 0, compact: true }), // Fal (+10 STR)
        ],
      },
      1, // Sorceress
      'SwapSorc',
    )
    const m = bridge.m
    const pFireBolt = SKILLS_GetSkillById113c(m, pPlayer, 36, -1)
    const pIceBolt = SKILLS_GetSkillById113c(m, pPlayer, 39, -1)
    const pTele = SKILLS_GetSkillById113c(m, pPlayer, 54, -1)
    expect(pFireBolt).toBeGreaterThan(0)
    expect(pTele).toBeGreaterThan(0)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pFireBolt, 1)).toBe(4) // 1 base + 2 single + 1 all
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pIceBolt, 1)).toBe(2) // 1 base + 1 all
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pTele, 1)).toBe(2) // 0 base + 1 oskill + 1 all

    // Verify initial weapon-swap state projection reads live kernel memory (`pClient+0x45C`, `pPlayerData+0x84/+0x80`)
    expect(bridge.getPlayerWeaponSwapState(1)).toEqual({
      activeWeapon: 0,
      altLeftSkill: 0,
      altRightSkill: 39,
    })

    // Socket `r19` Fal (+10 STR) into equipped `sst` via live `0x28`
    const owned0 = bridge.getPlayerOwnedItems(1)
    const sstId = owned0.find((i) => i.code.trim() === 'sst')!.id
    const falId = owned0.find((i) => i.code.trim() === 'r19')!.id
    bridge.feedC2SPacket(1, encodeC2sItemToCursor(falId))
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sSocketItem(falId, sstId))
    bridge.stepFrame()
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STRENGTH, 0)).toBe(60) // 50 + 10 Fal

    // Swap weapons (`C2S 0x60`) -> `activeWeapon` flips 0->1, `S2C 0x97` + `0x23` emitted, active bonuses switch to `wnd`
    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, new Uint8Array([0x60]))
    bridge.stepFrame()
    const swapPkts = bridge.drainUncompressedS2CPackets(1)
    expect(swapPkts.some((p) => p.opcode === 0x97)).toBe(true)
    expect(swapPkts.some((p) => p.opcode === 0x23)).toBe(true)
    expect(bridge.getPlayerWeaponSwapState(1)?.activeWeapon).toBe(1)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STRENGTH, 0)).toBe(50) // Fal on inactive set
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pFireBolt, 1)).toBe(1) // base only
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pIceBolt, 1)).toBe(4) // 1 base + 3 single from wnd
    expect(SKILLS_GetSkillById113c(m, pPlayer, 54, -1)).toBe(0) // 0-base Oskill unlinked!

    // Swap back (`C2S 0x60`) -> `activeWeapon` flips 1->0 and restores `sst` + Fal bonuses
    bridge.feedC2SPacket(1, new Uint8Array([0x60]))
    bridge.stepFrame()
    expect(bridge.getPlayerWeaponSwapState(1)?.activeWeapon).toBe(0)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_STRENGTH, 0)).toBe(60)
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pFireBolt, 1)).toBe(4)

    // Unequip (`C2S 0x1C`) & re-equip (`C2S 0x1A`) removes & restores bonuses cleanly
    bridge.feedC2SPacket(1, encodeC2sSelectSkill('right', 54))
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sItemUnequip(4))
    bridge.stepFrame()
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pFireBolt, 1)).toBe(1)
    expect(SKILLS_GetSkillById113c(m, pPlayer, 54, -1)).toBe(0)
    bridge.feedC2SPacket(1, encodeC2sItemEquip(sstId, 4))
    bridge.stepFrame()
    expect(SKILLS_GetSkillLevel113c(m, pPlayer, pFireBolt, 1)).toBe(4)
  })

  it('executes Gheed Gamble (14x 0x9C act=11 -> 0x32 dwBufferType=2 buy -> 0x30 free), Cain 265 paid & free + 146 reject, and Charsi single/all/partial repair', () => {
    const { bridge, pPlayer } = bootBridge(
      {
        initialPlayerStats: { [STAT_STRENGTH]: 50, [STAT_LEVEL]: 25, [STAT_GOLD]: 100000 },
        initialItems: [
          mkItem('cap', { location: 1, bodyLoc: 1, durability: 4, curDurability: 4, maxDurability: 12 }),
          mkItem('qui', { location: 1, bodyLoc: 3, durability: 2, curDurability: 2, maxDurability: 20 }),
          mkItem('rin', {
            location: 0,
            gridX: 0,
            gridY: 0,
            quality: 4,
            identified: false,
            magicPrefixId: 1,
            stats: [{ statId: 19, param: 0, value: 10 }],
          }),
          mkItem('amu', {
            location: 0,
            gridX: 1,
            gridY: 0,
            quality: 4,
            identified: false,
            magicPrefixId: 1,
            stats: [{ statId: 19, param: 0, value: 15 }],
          }),
        ],
      },
      1,
      'VendorHero',
    )
    const m = bridge.m

    // 1. Gheed Gamble (`147`): `0x13 -> 0x2F -> 0x38(2)` emits exact 14x `0x9C (action=0x0B)`,
    //    then `0x32 (gamble=true -> dwBufferType=2)` buys item into inventory, and `0x30` frees gamble inv.
    const gheed = bridge.createKernelMonsterInRoom({ classId: 147, x: 5562, y: 5920 })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 1, id: gheed.unitId }))
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sNpcInit({ unitType: 1, id: gheed.unitId }))
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, encodeC2sNpcEntityAction(NpcActionId.Gamble, gheed.unitId, 0))
    bridge.stepFrame()
    const gamble9c = bridge
      .drainUncompressedS2CPackets(1)
      .filter((p) => p.opcode === 0x9c)
      .map((p) => decodeD2gsItemPacket(p.bytes, ITEM_TABLES))
      .filter((d) => d.action === 0x0b)
    expect(gamble9c.length).toBe(14)

    const goldBeforeGamble = STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0
    const countBeforeGamble = bridge.getPlayerOwnedItems(1).length
    bridge.feedC2SPacket(
      1,
      encodeC2sNpcBuy({
        npcId: gheed.unitId,
        itemId: gamble9c[0]!.itemId,
        itemMode: 0,
        gamble: true,
        shiftFill: false,
        cost: 0,
      }),
    )
    bridge.stepFrame()
    const buyPkts = bridge.drainUncompressedS2CPackets(1)
    expect(buyPkts.some((p) => p.opcode === 0x2a && p.bytes[1] === 4 && p.bytes[2] === 0)).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBeLessThan(goldBeforeGamble)
    expect(bridge.getPlayerOwnedItems(1).length).toBe(countBeforeGamble + 1)
    bridge.feedC2SPacket(1, encodeC2sNpcCancel({ unitType: 1, id: gheed.unitId }))
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)

    // 2. Tristram Cain (`146`) MUST reject `0x34` per `D2Game:0x6FCDDBA0..0x6FCDDBCD`
    const tristramCain = bridge.createKernelMonsterInRoom({ classId: 146, x: 5563, y: 5920 })
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 1, id: tristramCain.unitId }))
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, encodeC2sNpcIdentifyAll(tristramCain.unitId))
    bridge.stepFrame()
    expect(bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'rin')?.identified).toBe(false)
    bridge.feedC2SPacket(1, encodeC2sNpcCancel({ unitType: 1, id: tristramCain.unitId }))
    bridge.stepFrame()

    // 3. Town Cain (`265`) Paid (100g per unidentified item without Q4b0: rin + amu + any unid gambled item)
    const townCain = bridge.createKernelMonsterInRoom({ classId: 265, x: 5564, y: 5920 })
    bridge.stepFrame()
    const unidCountBeforeCain = bridge
      .getPlayerOwnedItems(1)
      .filter((i) => !i.identified && i.location !== 6).length
    expect(unidCountBeforeCain).toBeGreaterThanOrEqual(2)
    const goldBeforeCainPaid = STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0
    bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 1, id: townCain.unitId }))
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, encodeC2sNpcIdentifyAll(townCain.unitId))
    bridge.stepFrame()
    expect(bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'rin')?.identified).toBe(true)
    expect(bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'amu')?.identified).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(
      goldBeforeCainPaid - unidCountBeforeCain * 100,
    )
    bridge.feedC2SPacket(1, encodeC2sNpcCancel({ unitType: 1, id: townCain.unitId }))
    bridge.stepFrame()

    // 4. Town Cain (`265`) Free when Quest 4 bit 0 (A1Q3) is set: spawn + pick up unid ring -> 0g charged!
    const groundUnid = bridge.spawnGroundItemInRoom(
      { code: 'rin', quality: 4, identified: false, magicPrefixId: 1, ilvl: 10 },
      5561,
      5920,
    )
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sItemPickup(groundUnid.id, false))
    bridge.stepFrame()
    const pQuestRec = PLAYER_GetQuestRecordForDifficulty_6FC21020_113c(m, pPlayer, bridge.pGame) >>> 0
    QUESTRECORD_SetQuestState113c(m, pQuestRec, 4, 0)
    const goldBeforeCainFree = STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0
    bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 1, id: townCain.unitId }))
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sNpcIdentifyAll(townCain.unitId))
    bridge.stepFrame()
    expect(bridge.getPlayerOwnedItems(1).find((i) => i.id === groundUnid.id)?.identified).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(goldBeforeCainFree)
    bridge.feedC2SPacket(1, encodeC2sNpcCancel({ unitType: 1, id: townCain.unitId }))
    bridge.stepFrame()

    // 5. Charsi (`154`) Single Repair (`cap` 4 -> 12) + Repair-All (`qui` 2 -> 20)
    const charsi = bridge.createKernelMonsterInRoom({ classId: 154, x: 5562, y: 5921 })
    bridge.stepFrame()
    const capId = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'cap')!.id
    bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 1, id: charsi.unitId }))
    bridge.stepFrame()
    bridge.feedC2SPacket(
      1,
      encodeC2sNpcRepairItem({ npcId: charsi.unitId, itemId: capId, itemMode: 1, durability: 4 }),
    )
    bridge.stepFrame()
    expect(bridge.getPlayerOwnedItems(1).find((i) => i.id === capId)?.durability).toBe(12)

    bridge.feedC2SPacket(1, encodeC2sNpcRepairAll(charsi.unitId))
    bridge.stepFrame()
    expect(bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'qui')?.durability).toBe(20)
    bridge.feedC2SPacket(1, encodeC2sNpcCancel({ unitType: 1, id: charsi.unitId }))
    bridge.stepFrame()

    // 6. Charsi (`154`) Low-Gold Partial Durability Repair (`0x6FCDE104..0x6FCDE1BA`)
    const partial = bootBridge(
      {
        initialPlayerStats: { [STAT_STRENGTH]: 80, [STAT_LEVEL]: 40, [STAT_GOLD]: 100, [STAT_GOLDBANK]: 0 },
        initialItems: [
          mkItem('9bs', {
            location: 1,
            bodyLoc: 4,
            quality: 4,
            magicPrefixId: 1,
            durability: 1,
            curDurability: 1,
            maxDurability: 32,
          }),
        ],
      },
      4,
      'PartialBarb',
    )
    const charsi2 = partial.bridge.createKernelMonsterInRoom({ classId: 154, x: 5562, y: 5920 })
    partial.bridge.stepFrame()
    const swordId = partial.bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === '9bs')!.id
    partial.bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 1, id: charsi2.unitId }))
    partial.bridge.stepFrame()
    partial.bridge.feedC2SPacket(
      1,
      encodeC2sNpcRepairItem({ npcId: charsi2.unitId, itemId: swordId, itemMode: 1, durability: 1 }),
    )
    partial.bridge.stepFrame()
    const swordAfterPartial = partial.bridge.getPlayerOwnedItems(1).find((i) => i.id === swordId)!
    expect(swordAfterPartial.durability).toBeGreaterThan(1)
    expect(swordAfterPartial.durability).toBeLessThan(32)
    expect(STATLIST_GetUnitStat113c(partial.bridge.m, partial.pPlayer, STAT_GOLD, 0) >>> 0).toBe(0)
  })

  it('executes Cube transmute (0x20 box -> 0x4F 0x18), Runewords (Stealth, Delirium, Ladder-gated Spirit), Stash (0x13/0x4F + 0x19/0x1E sync), and Drop Gold (0x50 -> 0x16)', () => {
    // 1. Cube transmute (`3x gcr -> gfr`), Stash (`#267` Deposit/Withdraw/Close), Drop Gold (`0x50 -> 0x16`)
    const { bridge, pPlayer } = bootBridge(
      {
        initialPlayerStats: { [STAT_LEVEL]: 25, [STAT_GOLD]: 50000, [STAT_GOLDBANK]: 10000 },
        initialItems: [
          mkItem('box', { location: 0, gridX: 0, gridY: 0, invWidth: 2, invHeight: 2 }),
          mkItem('gcr', { location: 0, gridX: 2, gridY: 0, compact: true }),
          mkItem('gcr', { location: 0, gridX: 3, gridY: 0, compact: true }),
          mkItem('gcr', { location: 0, gridX: 4, gridY: 0, compact: true }),
        ],
      },
      1,
      'CubeStashHero',
    )
    const m = bridge.m
    const owned = bridge.getPlayerOwnedItems(1)
    const boxId = owned.find((i) => i.code.trim() === 'box')!.id
    const rubies = owned.filter((i) => i.code.trim() === 'gcr')
    expect(rubies.length).toBe(3)
    for (const r of rubies) {
      bridge.feedC2SPacket(1, encodeC2sItemToCursor(r.id))
      bridge.stepFrame()
      bridge.feedC2SPacket(1, encodeC2sItemToCube(r.id, boxId))
      bridge.stepFrame()
    }
    const px = UNITS_GetX113c(m, pPlayer) & 0xffff
    const py = UNITS_GetY113c(m, pPlayer) & 0xffff
    bridge.feedC2SPacket(1, encodeC2sItemUse(boxId, { x: px, y: py }))
    bridge.stepFrame()
    bridge.feedC2SPacket(1, encodeC2sClickButton(ClickButtonId.Transmute, 0))
    bridge.stepFrame()
    const cubeItems = bridge.getPlayerOwnedItems(1).filter((i) => i.storagePage === 4)
    expect(cubeItems.map((i) => i.code.trim())).toEqual(['gfr'])
    bridge.feedC2SPacket(1, encodeC2sClickButton(ClickButtonId.CloseCube, 0))
    bridge.stepFrame()

    // Stash `#267`: `0x13` open -> `0x4F 0x14` deposit 12345 -> `0x4F 0x13` withdraw 2345 -> `0x1E/0x19` sync -> `0x4F 0x12` close
    const stash = bridge.spawnObjectInRoom({ classId: 267, x: px + 2, y: py })
    bridge.stepFrame()
    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, encodeC2sInteract({ unitType: 2, id: stash.unitId }))
    bridge.stepFrame()
    expect(bridge.drainUncompressedS2CPackets(1).some((p) => p.opcode === 0x77 && p.bytes[1] === 0x10)).toBe(true)

    bridge.feedC2SPacket(1, encodeC2sClickButton(ClickButtonId.DepositGold, 12345))
    bridge.stepFrame()
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(37655)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLDBANK, 0) >>> 0).toBe(22345)

    bridge.drainUncompressedS2CPackets(1)
    bridge.feedC2SPacket(1, encodeC2sClickButton(ClickButtonId.WithdrawGold, 2345))
    let goldSyncSeen = false
    for (let f = 0; f < 22; f++) {
      bridge.stepFrame()
      const pkts = bridge.drainUncompressedS2CPackets(1)
      if (pkts.some((p) => p.opcode === 0x19 || p.opcode === 0x1d || p.opcode === 0x1e || p.opcode === 0x1f)) {
        goldSyncSeen = true
      }
    }
    expect(goldSyncSeen).toBe(true)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(40000)
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLDBANK, 0) >>> 0).toBe(20000)
    bridge.feedC2SPacket(1, encodeC2sClickButton(ClickButtonId.CloseStash, 0))
    bridge.stepFrame()

    // Drop Gold (`0x50` 777g) -> spawns ground `gld` -> pickup (`0x16`) restores exact balance
    bridge.feedC2SPacket(1, encodeC2sDropGold(m.get(pPlayer, D2UnitStrc.dwUnitId) >>> 0, 777))
    bridge.stepFrame()
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(39223)
    const gld = bridge.getGroundItems().find((g) => g.item.code.trim() === 'gld' && g.item.goldAmount === 777)
    expect(gld).toBeDefined()
    bridge.feedC2SPacket(1, encodeC2sItemPickup(gld!.item.id, false))
    bridge.stepFrame()
    expect(STATLIST_GetUnitStat113c(m, pPlayer, STAT_GOLD, 0) >>> 0).toBe(40000)

    // 2. Socket (`0x28`) + Runewords: Stealth (`0x509e`), Delirium (`0x2a9e`), Ladder-gated Spirit
    const craftRuneword = (baseCode: string, runes: readonly string[], ladder: boolean) => {
      const items: ItemData[] = [
        mkItem(baseCode, {
          location: 0,
          gridX: 0,
          gridY: 0,
          quality: 2,
          ilvl: 50, // Authentic 1.13c `ItemTypes.txt`: 3os `crn` requires `ilvl >= 41`, 4os `crs` requires `ilvl >= 26`
          totalSockets: runes.length,
          stats: [{ statId: STAT_ITEM_NUMSOCKETS, param: 0, value: runes.length }],
        }),
        ...runes.map((r, idx) => mkItem(r, { location: 0, gridX: 3 + idx, gridY: 0, compact: true })),
      ]
      const run = bootBridge({ ladder, initialItems: items }, 1, 'RwCrafter')
      const o = run.bridge.getPlayerOwnedItems(1)
      const hostId = o.find((i) => i.code.trim() === baseCode)!.id
      for (const rCode of runes) {
        const curRune = run.bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === rCode && i.location === 0)!
        run.bridge.feedC2SPacket(1, encodeC2sItemToCursor(curRune.id))
        run.bridge.stepFrame()
        run.bridge.feedC2SPacket(1, encodeC2sSocketItem(curRune.id, hostId))
        run.bridge.stepFrame()
      }
      return run.bridge.getPlayerOwnedItems(1).find((i) => i.id === hostId)!
    }

    const stealth = craftRuneword('lea', ['r07', 'r05'], false)
    expect(stealth.runeword).toBe(true)
    expect(stealth.runewordData).toBe(0x509e)

    const delirium = craftRuneword('crn', ['r20', 'r24', 'r16'], false)
    expect(delirium.runeword).toBe(true)
    expect(delirium.runewordData).toBe(0x2a9e)

    const spiritNonLadder = craftRuneword('crs', ['r07', 'r10', 'r09', 'r11'], false)
    expect(spiritNonLadder.runeword).toBe(false)

    const spiritLadder = craftRuneword('crs', ['r07', 'r10', 'r09', 'r11'], true)
    expect(spiritLadder.runeword).toBe(true)
    expect(spiritLadder.runewordData).toBe(0x509b)
  })

  it('persists one-way kernel pPlayer->pInventory projection across .d2s export/reload AND enforces ZERO ownedItems references in bridge', () => {
    const itemsIn: D2sItemInput[] = [
      mkItem('cap', { location: 1, bodyLoc: 1, durability: 12, curDurability: 12, maxDurability: 12 }) as D2sItemInput,
      mkItem('sst', { location: 1, bodyLoc: 4, durability: 20, curDurability: 20, maxDurability: 20 }) as D2sItemInput,
      mkItem('hp1', { location: 0, gridX: 0, gridY: 0, compact: true }) as D2sItemInput,
    ]
    const d2sIn = writeD2sSave113c(
      {
        name: 'Roundtrip',
        classId: 1,
        level: 10,
        statusFlags: 0x20,
        progression: 0,
        activeWeapon: 0,
        leftSkill: 0,
        rightSkill: 0,
        activeDifficulty: 0,
        activeAct: 0,
        mapSeed: 0x12345678,
        questsRaw: createDefaultQuestData(),
        waypointsRaw: createDefaultWaypointData(),
        attributes: {
          strength: 30,
          energy: 40,
          dexterity: 30,
          vitality: 20,
          statPts: 0,
          newSkills: 0,
          hitpointsFixed: 80 << 8,
          maxHpFixed: 80 << 8,
          manaFixed: 80 << 8,
          maxManaFixed: 80 << 8,
          staminaFixed: 80 << 8,
          maxStaminaFixed: 80 << 8,
          level: 10,
          experience: 10000,
          gold: 2500,
          goldBank: 4000,
        },
        skills: new Uint8Array(30),
        items: itemsIn,
      },
      ITEM_TABLES,
    )

    const adapter1 = new LocalKernelD2gsAdapter113c({ d2s: d2sIn })
    const exported = adapter1.exportD2s()
    const parsed = readD2sSave113c(exported, ITEM_TABLES)
    expect(parsed.items.map((i) => i.code.trim()).sort()).toEqual(['cap', 'hp1', 'sst'])
    expect(parsed.attributes.gold).toBe(2500)
    expect(parsed.attributes.goldBank).toBe(4000)

    const adapter2 = new LocalKernelD2gsAdapter113c({ d2s: exported })
    const reloaded = adapter2.bridge.getPlayerOwnedItems(adapter2.handle.clientId)
    expect(reloaded.map((i) => i.code.trim()).sort()).toEqual(['cap', 'hp1', 'sst'])
    adapter1.leave()
    adapter2.leave()

    // Static guard: ZERO `ownedItems` references in `src/server/net/d2gs-kernel-bridge-113c.ts`
    const bridgeSrc = readFileSync(
      resolve(REPO_ROOT, 'src/server/net/d2gs-kernel-bridge-113c.ts'),
      'utf8',
    )
    expect(/\bownedItems\b/.test(bridgeSrc)).toBe(false)
  })

  it('validates non-town C2S 0x20 TP scroll/tome guards (tbk 2->1->0->0, dx=51 OOB, Uber Tristram 0x88, and 10 negative attacks)', () => {
    const countPortals = (pkts: ReadonlyArray<{ readonly opcode: number }>): number =>
      pkts.filter((p) => p.opcode === 0x51).length

    // A. Legitimate non-town `tbk` (qty 2 -> 1 -> 0 -> 0): kills M5c
    {
      const { bridge, pPlayer } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tbk', { location: 0, gridX: 0, gridY: 0, compact: false, quantity: 2 }),
          ],
        },
        1,
        'TbkCaster',
      )
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const tbk0 = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tbk')!
      expect(tbk0.quantity).toBe(2)

      // 2 -> 1: emits S2C 0x3E + S2C 0x51 portal
      bridge.feedC2SPacket(1, encodeC2sItemUse(tbk0.id, { x: plrX, y: plrY }))
      bridge.stepFrame()
      const pkts1 = bridge.drainUncompressedS2CPackets(1)
      expect(pkts1.some((p) => p.opcode === 0x3e)).toBe(true)
      expect(countPortals(pkts1)).toBe(1)
      expect(bridge.getPlayerOwnedItems(1).find((i) => i.id === tbk0.id)?.quantity).toBe(1)

      // 1 -> 0: emits S2C 0x3E + S2C 0x51 portal
      bridge.feedC2SPacket(1, encodeC2sItemUse(tbk0.id, { x: plrX, y: plrY }))
      bridge.stepFrame()
      const pkts2 = bridge.drainUncompressedS2CPackets(1)
      expect(pkts2.some((p) => p.opcode === 0x3e)).toBe(true)
      expect(countPortals(pkts2)).toBe(1)
      expect(bridge.getPlayerOwnedItems(1).find((i) => i.id === tbk0.id)?.quantity).toBe(0)

      // 0 -> 0: no portal, no 0x3E, no crash
      expect(() => {
        bridge.feedC2SPacket(1, encodeC2sItemUse(tbk0.id, { x: plrX, y: plrY }))
        bridge.stepFrame()
      }).not.toThrow()
      const pkts3 = bridge.drainUncompressedS2CPackets(1)
      expect(countPortals(pkts3)).toBe(0)
      expect(pkts3.some((p) => p.opcode === 0x3e)).toBe(false)
      expect(bridge.getPlayerOwnedItems(1).find((i) => i.id === tbk0.id)?.quantity).toBe(0)
    }

    // B. Out-of-range dx=51 / dy=51 (> 50) non-town `tsc` does NOT consume or spawn portal (kills M5b); dx=50 succeeds
    {
      const { bridge, pPlayer } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [mkItem('tsc', { location: 0, gridX: 0, gridY: 0, compact: true })],
        },
        1,
        'RangeCheck',
      )
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const tsc = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tsc')!

      bridge.feedC2SPacket(1, encodeC2sItemUse(tsc.id, { x: plrX + 51, y: plrY }))
      bridge.stepFrame()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridge.getPlayerOwnedItems(1).some((i) => i.id === tsc.id)).toBe(true)

      bridge.feedC2SPacket(1, encodeC2sItemUse(tsc.id, { x: plrX, y: plrY + 51 }))
      bridge.stepFrame()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridge.getPlayerOwnedItems(1).some((i) => i.id === tsc.id)).toBe(true)

      // Boundary dx=50 succeeds
      bridge.feedC2SPacket(1, encodeC2sItemUse(tsc.id, { x: plrX + 50, y: plrY }))
      bridge.stepFrame()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(1)
      expect(bridge.getPlayerOwnedItems(1).some((i) => i.id === tsc.id)).toBe(false)
    }

    // C. Uber Tristram (`areaId = 0x88`) rejects non-town TP scroll (matching D2Game:0x6FCCF450)
    {
      const { bridge, pPlayer } = bootBridge(
        {
          areaId: 0x88,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [mkItem('tsc', { location: 0, gridX: 0, gridY: 0, compact: true })],
        },
        1,
        'UberTrist',
      )
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const tsc = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tsc')!
      expect(() => {
        bridge.feedC2SPacket(1, encodeC2sItemUse(tsc.id, { x: plrX, y: plrY }))
        bridge.stepFrame()
      }).not.toThrow()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridge.getPlayerOwnedItems(1).some((i) => i.id === tsc.id)).toBe(true)
    }

    // D1 & D2. Ground `tsc` and ground `tbk` (qty=5) rejected without throw/decrement/portal
    {
      const { bridge, pPlayer } = bootBridge({ areaId: 2, spawnX: 5560, spawnY: 5920 }, 1, 'GroundAtk')
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const groundTsc = bridge.spawnGroundItemInRoom({ code: 'tsc', compact: true }, plrX + 1, plrY)
      const groundTbk = bridge.spawnGroundItemInRoom(
        { code: 'tbk', compact: false, quantity: 5 },
        plrX + 2,
        plrY,
      )
      bridge.drainUncompressedS2CPackets(1)

      expect(() => {
        bridge.feedC2SPacket(1, encodeC2sItemUse(groundTsc.id, { x: plrX, y: plrY }))
        bridge.stepFrame()
      }).not.toThrow()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridge.getGroundItems().some((g) => g.item.id === groundTsc.id)).toBe(true)

      expect(() => {
        bridge.feedC2SPacket(1, encodeC2sItemUse(groundTbk.id, { x: plrX, y: plrY }))
        bridge.stepFrame()
      }).not.toThrow()
      const pktsTbk = bridge.drainUncompressedS2CPackets(1)
      expect(countPortals(pktsTbk)).toBe(0)
      expect(pktsTbk.some((p) => p.opcode === 0x3e)).toBe(false)
      const groundTbkAfter = bridge.getGroundItems().find((g) => g.item.id === groundTbk.id)
      expect(groundTbkAfter?.item.quantity).toBe(5)
    }

    // D3 & D4. Cross-client `tsc` and cross-client `tbk` (qty=5): Client 2 targeting Client 1's items
    {
      const { bridge } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tsc', { location: 0, gridX: 0, gridY: 0, compact: true }),
            mkItem('tbk', { location: 0, gridX: 1, gridY: 0, compact: false, quantity: 5 }),
          ],
        },
        1,
        'VictimP1',
      )
      const handle2 = bridge.registerHeadlessClient(2, {
        defaultCharClass: 1,
        defaultCharName: 'AttackerP2',
      })
      bridge.feedC2SPacket(
        2,
        encodeC2sGameLogon({
          gameHash: 0x11223344,
          gameToken: 2,
          charClass: 1,
          versionByte: 0x0d,
          charName: 'AttackerP2',
        }),
      )
      bridge.feedC2SPacket(2, new Uint8Array([0x6b]))
      bridge.stepFrame()
      bridge.drainUncompressedS2CPackets(1)
      bridge.drainUncompressedS2CPackets(2)

      const p2Ptr = handle2.getPlayerPtr()
      const p2X = UNITS_GetX113c(bridge.m, p2Ptr) & 0xffff
      const p2Y = UNITS_GetY113c(bridge.m, p2Ptr) & 0xffff
      const p1Tsc = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tsc')!
      const p1Tbk = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tbk')!

      expect(() => {
        bridge.feedC2SPacket(2, encodeC2sItemUse(p1Tsc.id, { x: p2X, y: p2Y }))
        bridge.stepFrame()
      }).not.toThrow()
      expect(countPortals(bridge.drainUncompressedS2CPackets(2))).toBe(0)
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridge.getPlayerOwnedItems(1).some((i) => i.id === p1Tsc.id)).toBe(true)

      expect(() => {
        bridge.feedC2SPacket(2, encodeC2sItemUse(p1Tbk.id, { x: p2X, y: p2Y }))
        bridge.stepFrame()
      }).not.toThrow()
      const p2TbkPkts = bridge.drainUncompressedS2CPackets(2)
      const p1TbkPkts = bridge.drainUncompressedS2CPackets(1)
      expect(countPortals(p2TbkPkts)).toBe(0)
      expect(countPortals(p1TbkPkts)).toBe(0)
      expect(p2TbkPkts.some((p) => p.opcode === 0x3e)).toBe(false)
      expect(bridge.getPlayerOwnedItems(1).find((i) => i.id === p1Tbk.id)?.quantity).toBe(5)
    }

    // D5 & D6 (+ Cube). Stash `tsc` & stash `tbk` (qty=5) + Cube `tsc` in Blood Moor
    {
      const { bridge, pPlayer } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tsc', {
              location: 0,
              container: 'stash',
              storePage: 5,
              storagePage: 5,
              gridX: 0,
              gridY: 0,
              compact: true,
            }),
            mkItem('tbk', {
              location: 0,
              container: 'stash',
              storePage: 5,
              storagePage: 5,
              gridX: 1,
              gridY: 0,
              compact: false,
              quantity: 5,
            }),
            mkItem('tsc', {
              location: 0,
              container: 'cube',
              storePage: 4,
              storagePage: 4,
              gridX: 0,
              gridY: 0,
              compact: true,
            }),
          ],
        },
        1,
        'StashCubeAtk',
      )
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const owned = bridge.getPlayerOwnedItems(1)
      const stashTsc = owned.find((i) => i.code.trim() === 'tsc' && i.storagePage === 5)!
      const stashTbk = owned.find((i) => i.code.trim() === 'tbk' && i.storagePage === 5)!
      const cubeTsc = owned.find((i) => i.code.trim() === 'tsc' && i.storagePage === 4)!
      expect(stashTsc).toBeDefined()
      expect(stashTbk.quantity).toBe(5)
      expect(cubeTsc).toBeDefined()

      for (const targetId of [stashTsc.id, stashTbk.id, cubeTsc.id]) {
        expect(() => {
          bridge.feedC2SPacket(1, encodeC2sItemUse(targetId, { x: plrX, y: plrY }))
          bridge.stepFrame()
        }).not.toThrow()
        const pkts = bridge.drainUncompressedS2CPackets(1)
        expect(countPortals(pkts)).toBe(0)
        expect(pkts.some((p) => p.opcode === 0x3e)).toBe(false)
      }
      const after = bridge.getPlayerOwnedItems(1)
      expect(after.some((i) => i.id === stashTsc.id && i.storagePage === 5)).toBe(true)
      expect(after.find((i) => i.id === stashTbk.id)?.quantity).toBe(5)
      expect(after.some((i) => i.id === cubeTsc.id && i.storagePage === 4)).toBe(true)
    }

    // D7. Belt `tsc` (`location = 2`) rejected
    {
      const { bridge, pPlayer } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tsc', {
              location: 2,
              container: 'belt',
              storePage: 0,
              storagePage: 0,
              gridX: 0,
              gridY: 0,
              compact: true,
            }),
          ],
        },
        1,
        'BeltAtk',
      )
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const beltTsc = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tsc' && i.location === 2)!
      expect(beltTsc).toBeDefined()
      expect(() => {
        bridge.feedC2SPacket(1, encodeC2sItemUse(beltTsc.id, { x: plrX, y: plrY }))
        bridge.stepFrame()
      }).not.toThrow()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridge.getPlayerOwnedItems(1).some((i) => i.id === beltTsc.id && i.location === 2)).toBe(true)
    }

    // D8 & D9. Cursor `tsc` and cursor `tbk` (qty=5) (`location = 4`) rejected
    {
      const { bridge: bridgeTsc, pPlayer: pTsc } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tsc', {
              location: 4,
              container: 'cursor',
              storePage: 0,
              storagePage: 0,
              compact: true,
            }),
          ],
        },
        1,
        'CursorTscAtk',
      )
      const curTsc = bridgeTsc.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tsc' && i.location === 4)!
      expect(curTsc).toBeDefined()
      expect(() => {
        bridgeTsc.feedC2SPacket(
          1,
          encodeC2sItemUse(curTsc.id, {
            x: UNITS_GetX113c(bridgeTsc.m, pTsc) & 0xffff,
            y: UNITS_GetY113c(bridgeTsc.m, pTsc) & 0xffff,
          }),
        )
        bridgeTsc.stepFrame()
      }).not.toThrow()
      expect(countPortals(bridgeTsc.drainUncompressedS2CPackets(1))).toBe(0)
      expect(bridgeTsc.getPlayerOwnedItems(1).some((i) => i.id === curTsc.id && i.location === 4)).toBe(true)

      const { bridge: bridgeTbk, pPlayer: pTbk } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tbk', {
              location: 4,
              container: 'cursor',
              storePage: 0,
              storagePage: 0,
              compact: false,
              quantity: 5,
            }),
          ],
        },
        1,
        'CursorTbkAtk',
      )
      const curTbk = bridgeTbk.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tbk' && i.location === 4)!
      expect(curTbk.quantity).toBe(5)
      expect(() => {
        bridgeTbk.feedC2SPacket(
          1,
          encodeC2sItemUse(curTbk.id, {
            x: UNITS_GetX113c(bridgeTbk.m, pTbk) & 0xffff,
            y: UNITS_GetY113c(bridgeTbk.m, pTbk) & 0xffff,
          }),
        )
        bridgeTbk.stepFrame()
      }).not.toThrow()
      const pktsCurTbk = bridgeTbk.drainUncompressedS2CPackets(1)
      expect(countPortals(pktsCurTbk)).toBe(0)
      expect(pktsCurTbk.some((p) => p.opcode === 0x3e)).toBe(false)
      expect(bridgeTbk.getPlayerOwnedItems(1).find((i) => i.id === curTbk.id)?.quantity).toBe(5)
    }

    // D10. Inventory `tsc` while holding another item (`hp1`) on cursor rejected
    {
      const { bridge, pPlayer } = bootBridge(
        {
          areaId: 2,
          spawnX: 5560,
          spawnY: 5920,
          initialItems: [
            mkItem('tsc', { location: 0, gridX: 0, gridY: 0, compact: true }),
            mkItem('hp1', {
              location: 4,
              container: 'cursor',
              storePage: 0,
              storagePage: 0,
              compact: true,
            }),
          ],
        },
        1,
        'CursorHeldAtk',
      )
      const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
      const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
      const invTsc = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'tsc' && i.location === 0)!
      const heldHp1 = bridge.getPlayerOwnedItems(1).find((i) => i.code.trim() === 'hp1' && i.location === 4)!
      expect(invTsc).toBeDefined()
      expect(heldHp1).toBeDefined()

      expect(() => {
        bridge.feedC2SPacket(1, encodeC2sItemUse(invTsc.id, { x: plrX, y: plrY }))
        bridge.stepFrame()
      }).not.toThrow()
      expect(countPortals(bridge.drainUncompressedS2CPackets(1))).toBe(0)
      const after = bridge.getPlayerOwnedItems(1)
      expect(after.some((i) => i.id === invTsc.id && i.location === 0)).toBe(true)
      expect(after.some((i) => i.id === heldHp1.id && i.location === 4)).toBe(true)
    }
  })

  it('synchronizes ITEM_FLAG_IDENTIFIED_113C (0x10) unconditionally with explicit identified boolean in initialItems and ground spawns', () => {
    const { bridge, pPlayer } = bootBridge(
      {
        areaId: 1,
        spawnX: 5560,
        spawnY: 5920,
        initialItems: [
          mkItem('rin', {
            location: 0,
            gridX: 0,
            gridY: 0,
            quality: 4,
            magicPrefixId: 1,
            flags: 0x10,
            rawFlags: 0x10,
            identified: false,
            stats: [{ statId: 19, param: 0, value: 10 }],
          }),
          mkItem('amu', {
            location: 0,
            gridX: 1,
            gridY: 0,
            quality: 4,
            magicPrefixId: 1,
            flags: 0,
            rawFlags: 0,
            identified: true,
            stats: [{ statId: 19, param: 0, value: 10 }],
          }),
        ],
      },
      1,
      'IdFlagSync',
    )

    const owned = bridge.getPlayerOwnedItems(1)
    const unidRing = owned.find((i) => i.code.trim() === 'rin')!
    const idAmulet = owned.find((i) => i.code.trim() === 'amu')!
    expect(unidRing.identified).toBe(false)
    expect((unidRing.flags & 0x10) === 0).toBe(true)
    expect(idAmulet.identified).toBe(true)
    expect((idAmulet.flags & 0x10) === 0x10).toBe(true)

    // Also verify `populateKernelItemUnitFromItemData` via `spawnGroundItemInRoom`
    const plrX = UNITS_GetX113c(bridge.m, pPlayer) & 0xffff
    const plrY = UNITS_GetY113c(bridge.m, pPlayer) & 0xffff
    const groundUnid = bridge.spawnGroundItemInRoom(
      {
        code: 'rin',
        quality: 4,
        magicPrefixId: 1,
        flags: 0x10,
        rawFlags: 0x10,
        identified: false,
        stats: [{ statId: 19, param: 0, value: 10 }],
      },
      plrX + 1,
      plrY,
    )
    const groundId = bridge.spawnGroundItemInRoom(
      {
        code: 'amu',
        quality: 4,
        magicPrefixId: 1,
        flags: 0,
        rawFlags: 0,
        identified: true,
        stats: [{ statId: 19, param: 0, value: 10 }],
      },
      plrX + 2,
      plrY,
    )
    expect(groundUnid.identified).toBe(false)
    expect((groundUnid.flags & 0x10) === 0).toBe(true)
    expect(groundId.identified).toBe(true)
    expect((groundId.flags & 0x10) === 0x10).toBe(true)
  })
})
