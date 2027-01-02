import { describe, expect, it } from 'vitest'
import {
  aggregateAndSortProperties,
  formatItemTooltip,
  mergeFormattedProcStatLines,
} from '../../src/common/items/item-tooltip.ts'
import {
  itemToUiInventoryItem,
  onlineItemDataToUiInventoryItem,
} from '../../src/common/items/item-bridge.ts'
import { applySocketToUiItem } from '../../src/client/ui/inventory.ts'
import { ItemQuality, type Item, type RolledItemProp } from '../../src/common/items/items.ts'

function makeMonarchBase() {
  return {
    id: 'uit',
    code: 'uit',
    name: 'Monarch',
    kind: 'armor' as const,
    type: 'shie',
    tags: ['shie'],
    invWidth: 2,
    invHeight: 3,
    maxStack: 1,
    value: 1000,
    damage: 0,
    defense: 147,
    reqstr: 156,
    reqdex: 0,
    levelreq: 54,
    level: 72,
  }
}

function makeJewelItem(id: string, props: RolledItemProp[]): Item {
  return {
    id,
    code: 'jew',
    name: 'Rainbow Facet',
    base: {
      id: 'jew',
      code: 'jew',
      name: 'Jewel',
      kind: 'misc',
      type: 'jewl',
      tags: ['jewl'],
      invWidth: 1,
      invHeight: 1,
      maxStack: 1,
      value: 5000,
      damage: 0,
      defense: 0,
      levelreq: 49,
      level: 85,
    },
    prefix: [],
    suffix: [],
    invWidth: 1,
    invHeight: 1,
    value: 5000,
    quality: ItemQuality.UNIQUE,
    rarity: 'unique',
    level: 85,
    ilvl: 85,
    identified: true,
    flags: { identified: true },
    rolledProps: props,
    stats: {},
  } as unknown as Item
}

describe('1.13c proc/CTC stat merging on the same item (D2Common.#10308 / descFunc=15)', () => {
  it('merges 4x identical death-skill Rainbow Facets on a JMoD into a single 400% line (EN & ZH)', () => {
    const facets = [1, 2, 3, 4].map((n) =>
      makeJewelItem(`facet-ltng-die-${n}`, [
        { code: 'death-skill', param: 53, min: 100, max: 47, value: 100 },
        { code: 'extra-ltng', min: 5, max: 5, value: 5 },
        { code: 'pierce-ltng', min: 5, max: 5, value: 5 },
      ]),
    )
    const jmod: Item = {
      id: 'jmod-1',
      code: 'uit',
      name: "Jeweler's Monarch of Deflecting",
      base: makeMonarchBase(),
      prefix: [],
      suffix: [],
      invWidth: 2,
      invHeight: 3,
      value: 1000,
      quality: ItemQuality.MAGIC,
      rarity: 'magic',
      level: 72,
      ilvl: 72,
      identified: true,
      sockets: 4,
      totalSockets: 4,
      flags: { identified: true, socketed: true },
      rolledProps: [
        { code: 'fbr', min: 30, max: 30, value: 30 },
        { code: 'block', min: 20, max: 20, value: 20 },
      ],
      socketedItems: facets,
      stats: {},
    } as unknown as Item

    const ttEn = formatItemTooltip(jmod, 'en')
    const deathLinesEn = ttEn.lines.filter((l) => /when you Die/i.test(l.text))
    expect(deathLinesEn).toHaveLength(1)
    expect(deathLinesEn[0]!.text).toBe('400% Chance to cast level 47 Chain Lightning when you Die')

    const ttZh = formatItemTooltip(jmod, 'zh')
    const deathLinesZh = ttZh.lines.filter((l) => l.text.includes('死亡时'))
    expect(deathLinesZh).toHaveLength(1)
    expect(deathLinesZh[0]!.text).toContain('400%')
    expect(deathLinesZh[0]!.text).toContain('47')
  })

  it('merges ALL 6 v1.13c descFunc=15 proc triggers (death, level-up, hit, att, kill, gethit)', () => {
    const cases: readonly { readonly code: string; readonly alias: string; readonly skillId: number; readonly slvl: number; readonly c1: number; readonly c2: number }[] = [
      { code: 'death-skill', alias: 'item_skillondeath', skillId: 59, slvl: 37, c1: 100, c2: 100 },
      { code: 'levelup-skill', alias: 'item_skillonlevelup', skillId: 44, slvl: 43, c1: 100, c2: 100 },
      { code: 'hit-skill', alias: 'item_skillonhit', skillId: 42, slvl: 10, c1: 7, c2: 8 },
      { code: 'att-skill', alias: 'item_skillonattack', skillId: 55, slvl: 18, c1: 12, c2: 13 },
      { code: 'kill-skill', alias: 'item_skillonkill', skillId: 92, slvl: 20, c1: 25, c2: 25 },
      { code: 'gethit-skill', alias: 'item_skillongethit', skillId: 44, slvl: 3, c1: 5, c2: 5 },
    ]

    for (const tc of cases) {
      const merged = aggregateAndSortProperties([
        { code: tc.code, param: tc.skillId, min: tc.c1, max: tc.slvl, value: tc.c1 },
        { code: tc.alias, param: tc.skillId, min: tc.c2, max: tc.slvl, value: tc.c2 },
      ])
      expect(merged).toHaveLength(1)
      expect(merged[0]).toMatchObject({
        code: tc.code,
        min: tc.c1 + tc.c2,
        max: tc.slvl,
        value: tc.c1 + tc.c2,
      })
    }
  })

  it('merges string and numeric skill params for the same skill+slvl, while keeping different trigger/skill/slvl separate', () => {
    const merged = aggregateAndSortProperties([
      { code: 'death-skill', param: 'Blizzard', min: 100, max: 37, value: 100 },
      { code: 'death-skill', param: 59, min: 100, max: 37, value: 100 },
      { code: 'death-skill', param: 59, min: 100, max: 25, value: 100 },
      { code: 'levelup-skill', param: 59, min: 100, max: 37, value: 100 },
      { code: 'death-skill', param: 'Meteor', min: 100, max: 31, value: 100 },
    ])
    expect(merged).toHaveLength(4)
    expect(merged[0]).toMatchObject({ code: 'death-skill', min: 200, max: 37, value: 200 })
    expect(merged[1]).toMatchObject({ code: 'death-skill', min: 100, max: 25, value: 100 })
    expect(merged[2]).toMatchObject({ code: 'death-skill', min: 100, max: 31, value: 100 })
    expect(merged[3]).toMatchObject({ code: 'levelup-skill', min: 100, max: 37, value: 100 })
  })

  it('merges socketed online 0x9C/0x9D facets in onlineItemDataToUiInventoryItem (in-game & Trade Hall)', () => {
    const hostArmor = {
      id: 9001,
      code: 'utp',
      quality: 4,
      ilvl: 85,
      identified: true,
      socketed: true,
      totalSockets: 3,
      defense: 500,
      stats: [{ statId: 7, value: 100 << 8 }],
    }
    const coldDieFacet = (id: number) => ({
      id,
      code: 'jew',
      quality: 7,
      ilvl: 85,
      identified: true,
      stats: [
        { statId: 197, param: (59 << 6) | 37, value: 100 },
        { statId: 331, value: 5 },
        { statId: 335, value: 5 },
      ],
    })
    const coldLvlFacet = {
      id: 9004,
      code: 'jew',
      quality: 7,
      ilvl: 85,
      identified: true,
      stats: [
        { statId: 199, param: (44 << 6) | 43, value: 100 },
        { statId: 331, value: 5 },
        { statId: 335, value: 5 },
      ],
    }

    const uiItem = onlineItemDataToUiInventoryItem(hostArmor, [
      coldDieFacet(9002),
      coldDieFacet(9003),
      coldLvlFacet,
    ])
    const dieLinesEn = (uiItem.statsEn ?? []).filter((s) => /when you Die/i.test(s.text))
    const lvlLinesEn = (uiItem.statsEn ?? []).filter((s) => /when you Level-Up/i.test(s.text))
    expect(dieLinesEn).toHaveLength(1)
    expect(dieLinesEn[0]!.text).toBe('200% Chance to cast level 37 Blizzard when you Die')
    expect(lvlLinesEn).toHaveLength(1)
    expect(lvlLinesEn[0]!.text).toBe('100% Chance to cast level 43 Frost Nova when you Level-Up')

    const dieLinesZh = uiItem.stats.filter((s) => s.text.includes('死亡时'))
    expect(dieLinesZh).toHaveLength(1)
    expect(dieLinesZh[0]!.text).toContain('200%')
  })

  it('merges proc lines immediately when socketing 2 jewels via applySocketToUiItem', () => {
    const host = itemToUiInventoryItem({
      id: 'sock-host',
      code: 'uit',
      name: 'Monarch',
      base: makeMonarchBase(),
      prefix: [],
      suffix: [],
      invWidth: 2,
      invHeight: 3,
      value: 1000,
      quality: ItemQuality.NORMAL,
      rarity: 'normal',
      level: 72,
      ilvl: 72,
      identified: true,
      sockets: 2,
      totalSockets: 2,
      flags: { identified: true, socketed: true },
      rolledProps: [],
      stats: {},
    } as unknown as Item)

    const facet1 = itemToUiInventoryItem(
      makeJewelItem('f1', [{ code: 'levelup-skill', param: 44, min: 100, max: 43, value: 100 }]),
    )
    const facet2 = itemToUiInventoryItem(
      makeJewelItem('f2', [{ code: 'levelup-skill', param: 44, min: 100, max: 43, value: 100 }]),
    )

    applySocketToUiItem(host, facet1)
    applySocketToUiItem(host, facet2)

    const zhLvl = host.stats.filter((s) => s.text.includes('升级时'))
    const enLvl = (host.statsEn ?? []).filter((s) => /when you Level-Up/i.test(s.text))
    expect(zhLvl).toHaveLength(1)
    expect(zhLvl[0]!.text).toContain('200%')
    expect(enLvl).toHaveLength(1)
    expect(enLvl[0]!.text).toBe('200% Chance to cast level 43 Frost Nova when you Level-Up')
  })

  it('merges formatted English and Chinese CTC line variants cleanly', () => {
    expect(
      mergeFormattedProcStatLines([
        { text: '5% Chance to cast level 3 Frost Nova when struck' },
        { text: '5% Chance to cast level 3 Frost Nova when struck' },
        { text: '5% Chance to cast level 10 Frost Nova when struck' },
      ]),
    ).toEqual([
      { text: '10% Chance to cast level 3 Frost Nova when struck' },
      { text: '5% Chance to cast level 10 Frost Nova when struck' },
    ])
  })
})
