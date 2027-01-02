import { describe, expect, it } from 'vitest'
import { BUILTIN_PLUGINS, PLUGIN_MENU_LAYOUT } from '../../plugins/index.ts'
import {
  getForgeCatalog,
} from '../../plugins/item-forge/forge-catalog.ts'
import {
  applyCraftedRecipe,
  clearDraftAffixes,
  compileForgeDraft,
  computeDraftAlvl,
  createCustomBaseDraft,
  createFullSetDrafts,
  createJewelFillerFromPreset,
  createPresetRunewordDraft,
  createPresetSetItemDraft,
  createPresetUniqueDraft,
  createPropEntryFromSpecCode,
  getAffixPickerState,
  rollDraftVariableProps,
  rollRandomAffixesForDraft,
  toggleDraftAffix,
} from '../../plugins/item-forge/forge-engine.ts'
import { FORGE_I18N } from '../../plugins/item-forge/forge-i18n.ts'
import { createItemForgePlugin, itemForgePlugin } from '../../plugins/item-forge/index.ts'
import {
  validatePluginI18nDictionary,
  type PluginSessionView,
} from '../../src/client/plugin-host/api.ts'
import { PluginConfigStore } from '../../src/client/plugin-host/plugin-config-store.ts'
import { PluginHost } from '../../src/client/plugin-host/plugin-host.ts'
import { buildPluginMenuViewModel } from '../../src/client/plugin-host/plugin-menu-model.ts'
import {
  OnlineSession,
  type OnlineSessionLobbySnapshot,
  type OnlineSessionPhase,
} from '../../src/client/session/online-session.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { formatItemTooltip } from '../../src/common/items/item-tooltip.ts'
import type { Item } from '../../src/common/items/items.ts'
import {
  D2gsAdapter,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { LocalKernelD2gsAdapter113c } from '../../src/server-host/loopback-adapter-impl.ts'
import { LocalLobbyProvider } from '../../src/server-host/loopback-adapter.ts'

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly map = new Map<string, string>()
  getItem(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value)
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
}

describe('Single-Player Item Forge — Catalog, Engine & 1.13c Full-Spectrum Sweep', () => {
  it('validates bilingual i18n dictionary, plugin metadata, and no-hotkey contract', () => {
    expect(() => validatePluginI18nDictionary('item-forge', FORGE_I18N)).not.toThrow()
    expect(itemForgePlugin.id).toBe('item-forge')
    expect(itemForgePlugin.singlePlayerOnly).toBe(true)
    expect(itemForgePlugin.defaultEnabled).toBe(true)
    expect(BUILTIN_PLUGINS).toContain(itemForgePlugin)
    expect(PLUGIN_MENU_LAYOUT.groupOf['item-forge']).toBe('loot')
    // No hotkey setting per design requirement
    const settingKeys = (itemForgePlugin.settings ?? []).map((s) => s.key)
    expect(settingKeys).toEqual(['showFloatingButton', 'showToolbarShortcut'])
  })

  it('loads complete 1.13c catalogs (659 bases, 401 uniques / 385 enabled, 32 sets / 127 items, 78 runewords, 1378 affixes)', () => {
    const cat = getForgeCatalog()
    expect(cat.bases.length).toBeGreaterThanOrEqual(650)
    expect(cat.uniques.length).toBe(401)
    expect(cat.uniques.filter((u) => u.enabled).length).toBe(385)
    expect(cat.sets.length).toBe(32)
    expect(cat.setItems.length).toBe(127)
    expect(cat.runewords.length).toBe(78)
    expect(cat.prefixes.length).toBe(637)
    expect(cat.suffixes.length).toBe(741)
    expect(cat.socketRunes.length).toBe(33)
    expect(cat.socketGems.length).toBe(35)
    expect(cat.craftedRecipes.length).toBeGreaterThanOrEqual(10)
  })

  it('builds a lossless 3-level base item taxonomy covering all 659 1.13c bases with exact drill-down paths', () => {
    const cat = getForgeCatalog()
    expect(cat.bases.length).toBe(659)
    expect(cat.baseTaxonomy.map((n) => n.id)).toEqual([
      'equipment',
      'consumable',
      'socketable',
      'quest-misc',
    ])

    // Exact node count conservation across L1 -> L2 -> L3
    const l1Sum = cat.baseTaxonomy.reduce((acc, n) => acc + n.count, 0)
    expect(l1Sum).toBe(cat.bases.length)

    const l1Map = new Map(cat.baseTaxonomy.map((n) => [n.id, n]))
    for (const l1 of cat.baseTaxonomy) {
      expect(l1.count).toBeGreaterThan(0)
      expect(l1.children && l1.children.length > 0).toBe(true)
      const l2Sum = (l1.children ?? []).reduce((acc, n) => acc + n.count, 0)
      expect(l2Sum, `L1 ${l1.id} child count mismatch`).toBe(l1.count)
      for (const l2 of l1.children ?? []) {
        expect(l2.count).toBeGreaterThan(0)
        if (l2.children && l2.children.length > 0) {
          const l3Sum = l2.children.reduce((acc, n) => acc + n.count, 0)
          expect(l3Sum, `L2 ${l1.id}/${l2.id} child count mismatch`).toBe(l2.count)
        }
      }
    }

    // Every single base item maps to an existing leaf node in baseTaxonomy and indexes its path for search
    for (const b of cat.bases) {
      const l1 = l1Map.get(b.treeL1)
      expect(l1, `${b.code} missing L1 ${b.treeL1}`).toBeDefined()
      const l2 = l1?.children?.find((n) => n.id === b.treeL2)
      expect(l2, `${b.code} missing L2 ${b.treeL1}/${b.treeL2}`).toBeDefined()
      if (l2?.children && l2.children.length > 0) {
        const l3 = l2.children.find((n) => n.id === b.treeL3)
        expect(l3, `${b.code} missing L3 ${b.treeL1}/${b.treeL2}/${b.treeL3}`).toBeDefined()
      } else {
        expect(b.treeL3, `${b.code} unexpected L3 ${b.treeL3}`).toBeUndefined()
      }
      expect(b.treePathZh.length).toBeGreaterThan(0)
      expect(b.treePathEn.length).toBeGreaterThan(0)
      expect(b.searchText).toContain(b.treePathZh.toLowerCase())
      expect(b.searchText).toContain(b.treePathEn.toLowerCase())
    }

    // Exact path assertions across Equipment, Consumable, Socketable, and Quest/Misc
    const expectPath = (
      code: string,
      treeL1: string,
      treeL2: string,
      treeL3: string | undefined,
      pathZh: string,
    ): void => {
      const entry = cat.basesByCode.get(code)
      expect(entry, `Missing base ${code}`).toBeDefined()
      expect(entry?.treeL1).toBe(treeL1)
      expect(entry?.treeL2).toBe(treeL2)
      expect(entry?.treeL3).toBe(treeL3)
      expect(entry?.treePathZh).toBe(pathZh)
    }

    // 装备 -> 武器 -> 双手斧 -> 冠军之斧 (7ga) & 单手斧 -> 狂战士斧 (7wa)
    expectPath('7ga', 'equipment', 'weapon', 'axe-2h', '装备 › 武器 › 双手斧')
    expectPath('7wa', 'equipment', 'weapon', 'axe-1h', '装备 › 武器 › 单手斧')
    // 装备 -> 防具 -> 盾牌 -> 君主盾 (uit)
    expectPath('uit', 'equipment', 'armor', 'shie', '装备 › 防具 › 盾牌')
    // 装备 -> 饰品 / 护身符
    expectPath('rin', 'equipment', 'jewelry', undefined, '装备 › 饰品')
    expectPath('cm1', 'equipment', 'charm', undefined, '装备 › 护身符与珠宝')
    // 消耗品 -> 回复药剂 -> 全面回复活力药剂 (rvl) / 回复活力药剂 (rvs)
    expectPath('rvl', 'consumable', 'rpot', undefined, '消耗品 › 回复药剂')
    expectPath('rvs', 'consumable', 'rpot', undefined, '消耗品 › 回复药剂')
    expectPath('hp5', 'consumable', 'hpot', undefined, '消耗品 › 治疗药剂')
    expectPath('mp5', 'consumable', 'mpot', undefined, '消耗品 › 法力药剂')
    // 符文与宝石 & 任务杂项
    expectPath('r31', 'socketable', 'rune', 'rune-high', '符文与宝石 › 符文 (#01–#33) › 高级符文 (#23–#33)')
    expectPath('gpv', 'socketable', 'gem', 'gema', '符文与宝石 › 宝石与骷髅 › 紫宝石')
    expectPath('gld', 'quest-misc', 'misc-other', undefined, '任务与杂项 › 金币 / 器官 / 其他')

    // Verify 消耗品 -> 回复药剂 contains exactly the 2 rejuvenation potions (rvs, rvl)
    const rpotItems = cat.bases.filter((b) => b.treeL1 === 'consumable' && b.treeL2 === 'rpot')
    expect(rpotItems.map((b) => b.code).sort()).toEqual(['rvl', 'rvs'])

    // Verify both flagship custom items (7ga Champion Axe & rvl Full Rejuvenation Potion) compile & round-trip cleanly
    const axeCompiled = compileForgeDraft(createCustomBaseDraft('7ga', 6, 85))
    expect(axeCompiled.ok, axeCompiled.error).toBe(true)
    expect(axeCompiled.decodedItem?.code).toBe('7ga')
    expect(axeCompiled.previewUiItem).not.toBeNull()

    const rvlCompiled = compileForgeDraft(createCustomBaseDraft('rvl', 2, 85))
    expect(rvlCompiled.ok, rvlCompiled.error).toBe(true)
    expect(rvlCompiled.decodedItem?.code).toBe('rvl')
    expect(rvlCompiled.decodedItem?.compact).toBe(true)
    expect(rvlCompiled.previewUiItem).not.toBeNull()
  })

  it('sweeps ALL 385 enabled Uniques: every preset compiles, round-trips 1.13c bitstream, and renders tooltip', () => {
    const cat = getForgeCatalog()
    const enabledUniques = cat.uniques.filter((u) => u.enabled)
    expect(enabledUniques.length).toBe(385)

    for (const u of enabledUniques) {
      const draft = createPresetUniqueDraft(u.id, 'max', 0x113c0001 + u.id)
      const compiled = compileForgeDraft(draft, { playerLevel: 90 })
      expect(compiled.ok, `Unique #${u.id} (${u.nameEn}) failed: ${compiled.error}`).toBe(true)
      expect(compiled.bitstreamBytes.byteLength).toBeGreaterThan(4)
      expect(compiled.decodedItem?.quality).toBe(7)
      expect(compiled.decodedItem?.uniqueItemId).toBe(u.id)
      expect(compiled.previewUiItem).not.toBeNull()
      const tip = formatItemTooltip(compiled.previewUiItem!.rawItem as Item, 'en')
      expect(tip.title.length).toBeGreaterThan(0)
    }

    // Spot-check special uniques: Ethereal Edge (ethereal flag), Ormus' Robes (skill-rand), Hellfire Torch (randclassskill), Titan's Revenge (rep-quant)
    const ethEdge = cat.uniques.find((u) => u.index === 'Ethereal Edge')!
    const ethDraft = createPresetUniqueDraft(ethEdge.id, 'max')
    expect(ethDraft.ethereal).toBe(true)
    const ethCompiled = compileForgeDraft(ethDraft)
    expect(ethCompiled.ok).toBe(true)
    expect(ethCompiled.decodedItem?.ethereal).toBe(true)

    const ormus = cat.uniques.find((u) => u.index === "Ormus' Robes")!
    const ormusCompiled = compileForgeDraft(createPresetUniqueDraft(ormus.id, 'max'))
    expect(ormusCompiled.ok).toBe(true)
    expect(ormusCompiled.decodedItem?.stats.some((s) => s.statId === 107 && s.value === 3)).toBe(true)

    const torch = cat.uniques.find((u) => u.index === 'Hellfire Torch')!
    const torchCompiled = compileForgeDraft(createPresetUniqueDraft(torch.id, 'max'))
    expect(torchCompiled.ok).toBe(true)
    expect(torchCompiled.decodedItem?.stats.some((s) => s.statId === 83 && s.value === 3)).toBe(true)

    const titans = cat.uniques.find((u) => u.index === "Titan's Revenge")!
    const titansCompiled = compileForgeDraft(createPresetUniqueDraft(titans.id, 'max'))
    expect(titansCompiled.ok).toBe(true)
    expect(titansCompiled.decodedItem?.stats.some((s) => s.statId === 253 && s.value === 30)).toBe(true)
  })

  it('sweeps ALL 127 Set items & verifies full-set drop builder preserves setBonusStats', () => {
    const cat = getForgeCatalog()
    for (const si of cat.setItems) {
      const draft = createPresetSetItemDraft(si.id, 'max', 0x223c0001 + si.id)
      const compiled = compileForgeDraft(draft, { playerLevel: 90 })
      expect(compiled.ok, `SetItem #${si.id} (${si.nameEn}) failed: ${compiled.error}`).toBe(true)
      expect(compiled.decodedItem?.quality).toBe(5)
      expect(compiled.decodedItem?.setItemId).toBe(si.id)
      expect(compiled.previewUiItem).not.toBeNull()
    }

    const talDrafts = createFullSetDrafts("Tal Rasha's Wrappings", 'max')
    expect(talDrafts.length).toBe(5)
    const talArmor = talDrafts.find((d) => d.baseCode === 'uth')!
    const talArmorCompiled = compileForgeDraft(talArmor)
    expect(talArmorCompiled.ok).toBe(true)
    expect((talArmorCompiled.decodedItem?.setBonusStats ?? []).length).toBeGreaterThan(0)
  })

  it('sweeps ALL 78 complete Runewords with valid recommended bases and ordered runes', () => {
    const cat = getForgeCatalog()
    expect(cat.runewords.length).toBe(78)
    for (const rw of cat.runewords) {
      expect(rw.validBaseCodes.length, `Runeword ${rw.nameEn} must have valid bases`).toBeGreaterThan(0)
      const draft = createPresetRunewordDraft(rw.id, undefined, 'max', 0x333c0001 + rw.id)
      const compiled = compileForgeDraft(draft, { playerLevel: 90 })
      expect(compiled.ok, `Runeword #${rw.id} (${rw.nameEn}) failed: ${compiled.error}`).toBe(true)
      expect(compiled.warnings).not.toContain('runewordBaseMismatch')
      expect(compiled.decodedItem?.runeword).toBe(true)
      expect(compiled.decodedItem?.totalSockets).toBe(rw.runes.length)
      expect(compiled.decodedItem?.socketedItems?.map((c) => c.code)).toEqual(rw.runes)
    }
  })

  it('enforces 1.13c Magic (1P+1S), Rare/Crafted (3P+3S), group mutex, alvl, and 6-slot rareAffixes round-trip', () => {
    const cat = getForgeCatalog()
    // Magic Small Charm (cm1, qlvl=28, ilvl=99 -> alvl=85)
    let magicDraft = createCustomBaseDraft('cm1', 4, 99)
    expect(computeDraftAlvl(magicDraft)).toBeGreaterThanOrEqual(80)
    const preState = getAffixPickerState(magicDraft, true)
    expect(preState.maxSlots).toBe(1)
    const fine = preState.candidates.find((c) => c.affix.nameEn === 'Fine' && c.canSelect)
    expect(fine).toBeDefined()
    magicDraft = toggleDraftAffix(magicDraft, true, fine!.affix.id, 'max')
    expect(magicDraft.magicPrefixId).toBe(fine!.affix.id)

    const sufState = getAffixPickerState(magicDraft, false)
    const vita = sufState.candidates.find((c) => c.affix.nameEn === 'of Vita' && c.canSelect)
    expect(vita).toBeDefined()
    magicDraft = toggleDraftAffix(magicDraft, false, vita!.affix.id, 'max')
    expect(magicDraft.magicSuffixId).toBe(vita!.affix.id)

    const magicCompiled = compileForgeDraft(magicDraft)
    expect(magicCompiled.ok).toBe(true)
    expect(magicCompiled.decodedItem?.magicPrefixId).toBe(fine!.affix.id)
    expect(magicCompiled.decodedItem?.magicSuffixId).toBe(vita!.affix.id)

    // Rare Ring (rin): max 3 prefixes + 3 suffixes + group conflict enforcement
    let rareDraft = createCustomBaseDraft('rin', 6, 90)
    const rarePre = getAffixPickerState(rareDraft, true)
    expect(rarePre.maxSlots).toBe(3)
    // Pick two affixes from the same group (e.g., resistance or mana group) and verify second is blocked
    const groupCounts = new Map<number, number[]>()
    for (const c of rarePre.candidates) {
      if (c.canSelect && c.affix.group > 0) {
        const arr = groupCounts.get(c.affix.group) ?? []
        arr.push(c.affix.id)
        groupCounts.set(c.affix.group, arr)
      }
    }
    const pairEntry = [...groupCounts.entries()].find(([, ids]) => ids.length >= 2)
    expect(pairEntry).toBeDefined()
    const [sharedGroup, [firstId, secondId]] = pairEntry!
    rareDraft = toggleDraftAffix(rareDraft, true, firstId!, 'max')
    const afterFirst = getAffixPickerState(rareDraft, true)
    const secondCand = afterFirst.candidates.find((c) => c.affix.id === secondId)
    expect(secondCand?.conflictGroup).toBe(sharedGroup)
    expect(secondCand?.canSelect).toBe(false)
    // Attempt to force-toggle conflicted affix must be rejected
    const unchanged = toggleDraftAffix(rareDraft, true, secondId!, 'max')
    expect(unchanged.rarePrefixIds).toEqual([firstId!])

    // Randomize full Rare affixes & round-trip
    rareDraft = rollRandomAffixesForDraft(clearDraftAffixes(rareDraft), 'max', 0x55aa1234)
    expect(rareDraft.rarePrefixIds.length).toBeGreaterThan(0)
    expect(rareDraft.rarePrefixIds.length).toBeLessThanOrEqual(3)
    expect(rareDraft.rareSuffixIds.length).toBeGreaterThan(0)
    expect(rareDraft.rareSuffixIds.length).toBeLessThanOrEqual(3)
    const rareCompiled = compileForgeDraft(rareDraft)
    expect(rareCompiled.ok).toBe(true)
    expect(rareCompiled.decodedItem?.quality).toBe(6)
    expect(rareCompiled.decodedItem?.rareAffixes?.[0]).toBe(rareDraft.rarePrefixIds[0])
    expect(rareCompiled.decodedItem?.rareAffixes?.[1]).toBe(rareDraft.rareSuffixIds[0])

    // Crafted Caster Amulet recipe + custom property + roll Min/Max
    let crafted = applyCraftedRecipe(createCustomBaseDraft('amu', 8, 95), 'caster-amulet', 'max')
    expect(crafted.quality).toBe(8)
    expect(crafted.props.some((p) => p.code === 'cast2' && p.value === 10)).toBe(true)
    crafted = rollDraftVariableProps(crafted, 'min')
    expect(crafted.props.some((p) => p.code === 'cast2' && p.value === 5)).toBe(true)
    crafted = { ...crafted, props: [...crafted.props, { ...createPropEntryFromSpecCode('sor'), value: 2, min: 2, max: 2 }] }
    const craftedCompiled = compileForgeDraft(crafted)
    expect(craftedCompiled.ok).toBe(true)
    expect(craftedCompiled.decodedItem?.quality).toBe(8)
    expect(craftedCompiled.decodedItem?.stats.some((s) => s.statId === 83 && s.param === 1 && s.value === 2)).toBe(true)

    // Socketed custom Jewel + Rune + Gem + Compact Gold
    let sockArmor = createCustomBaseDraft('uap', 3, 85)
    sockArmor = {
      ...sockArmor,
      totalSockets: 3,
      socketFillers: [
        { kind: 'rune', code: 'r30' },
        { kind: 'gem', code: 'gpy' },
        createJewelFillerFromPreset('ed-ias'),
      ],
    }
    const sockCompiled = compileForgeDraft(sockArmor)
    expect(sockCompiled.ok).toBe(true)
    expect(sockCompiled.decodedItem?.totalSockets).toBe(3)
    expect(sockCompiled.decodedItem?.socketedItems?.length).toBe(3)

    const goldCompiled = compileForgeDraft({ ...createCustomBaseDraft('gld', 2, 1), goldAmount: 123456 })
    expect(goldCompiled.ok).toBe(true)
    expect(goldCompiled.decodedItem?.compact).toBe(true)
    expect(goldCompiled.decodedItem?.goldAmount).toBe(123456)
    expect(cat.basesByCode.get('gld')?.isGold).toBe(true)
  })
})

describe('Single-Player Item Forge — Authoritative Server Drops (d2kern-113c) + Online Isolation', () => {
  it('spawns forged Unique, Runeword (with socketed runes), and Set items in d2kern-113c via OnlineSession, emits 0x9C/0x9D, prevents tile overlap, and persists pickup across .d2s reload', async () => {
    const lobby = new LocalLobbyProvider()
    await lobby.createCharacter({ name: 'ForgeHero', classId: 1 })
    const session = new OnlineSession()

    const receivedEvents: ServerEvent[] = []
    session.onServerEvent((ev) => receivedEvents.push(ev))

    const adapter = await lobby.enterGame({ charName: 'ForgeHero', difficulty: 0 })
    expect(adapter).toBeInstanceOf(LocalKernelD2gsAdapter113c)
    const characters = await lobby.listCharacters()
    session.attachGameServer(adapter, {
      localCharacter: {
        characters,
        selectedName: 'ForgeHero',
        writeProgression: (name, prog) => lobby.writeCharacterProgression(name, prog),
      },
    })
    session.tick(40, 40)

    const cat = getForgeCatalog()
    const shako = cat.uniques.find((u) => u.index === 'Harlequin Crest')!
    const shakoCompiled = compileForgeDraft(createPresetUniqueDraft(shako.id, 'max'))
    const enigmaCompiled = compileForgeDraft(createPresetRunewordDraft(33, 'xtp', 'max'))
    const talAmu = cat.setItems.find((s) => s.index === "Tal Rasha's Adjudication")!
    const talAmuCompiled = compileForgeDraft(createPresetSetItemDraft(talAmu.id, 'max'))

    const droppedShako = session.spawnSinglePlayerGroundItem(shakoCompiled.itemData)
    const droppedEnigma = session.spawnSinglePlayerGroundItem(enigmaCompiled.itemData)
    const droppedTal = session.spawnSinglePlayerGroundItem(talAmuCompiled.itemData)

    expect(droppedShako.code).toBe('uap')
    expect(droppedShako.quality).toBe(7)
    expect(droppedEnigma.code).toBe('xtp')
    expect(droppedEnigma.runeword).toBe(true)
    expect(droppedEnigma.totalSockets).toBe(3)
    expect(droppedTal.code).toBe('amu')
    expect(droppedTal.quality).toBe(5)

    expect(droppedShako.id).not.toBe(droppedEnigma.id)
    expect(droppedEnigma.id).not.toBe(droppedTal.id)
    expect(droppedShako.id).not.toBe(droppedTal.id)

    // Consecutive drops must land on distinct non-overlapping sub-tiles
    const coords = new Set([
      `${droppedShako.x}:${droppedShako.y}`,
      `${droppedEnigma.x}:${droppedEnigma.y}`,
      `${droppedTal.x}:${droppedTal.y}`,
    ])
    expect(coords.size).toBe(3)

    // Client world received S2C 0x9C (action=0x02 drop) and 0x9D (socketed runes)
    expect(session.world.containers.ground.has(droppedShako.id)).toBe(true)
    expect(session.world.containers.ground.has(droppedEnigma.id)).toBe(true)
    expect(session.world.containers.ground.has(droppedTal.id)).toBe(true)
    const itemEvents = receivedEvents.filter((e) => e.type === 'ItemEvent')
    expect(itemEvents.some((e) => e.item?.id === droppedShako.id && e.action === 0x02)).toBe(true)
    const enigmaSocketChildren = itemEvents.filter(
      (e) =>
        e.item?.opcode === 0x9d &&
        e.item?.ownerType === 4 &&
        e.item?.ownerId === droppedEnigma.id,
    )
    expect(enigmaSocketChildren.length).toBe(3)
    expect(enigmaSocketChildren.map((e) => e.item?.code)).toEqual(['r31', 'r06', 'r30'])

    // Verify Shako pickup -> save (.d2s) -> re-enter Single Player persists the forged item
    session.sendCommand({
      type: 'ItemPickup',
      itemId: droppedShako.id,
      toCursor: false,
    })
    for (let i = 1; i <= 10; i++) session.tick(40, 40 * (i + 1))
    const invItems = [...session.world.containers.inventory.values()]
    const eqItems = [...session.world.containers.equipment.values()]
    const curItem = session.world.containers.cursor
    const groundHasShako = session.world.containers.ground.has(droppedShako.id)
    expect(
      {
        inv: invItems.map((i) => ({ id: i.id, code: i.code, q: i.quality })),
        eq: eqItems.map((i) => ({ id: i.id, code: i.code, q: i.quality })),
        cur: curItem ? { id: curItem.id, code: curItem.code } : null,
        groundHasShako,
        shakoPos: { x: droppedShako.x, y: droppedShako.y },
        playerPos: { x: session.world.self.x, y: session.world.self.y },
      }.inv.some((it) => it.code === 'uap' && it.q === 7),
      JSON.stringify({
        inv: invItems.map((i) => ({ id: i.id, code: i.code, q: i.quality })),
        eq: eqItems.map((i) => ({ id: i.id, code: i.code, q: i.quality })),
        cur: curItem ? { id: curItem.id, code: curItem.code } : null,
        groundHasShako,
        shakoPos: { x: droppedShako.x, y: droppedShako.y },
        playerPos: { x: session.world.self.x, y: session.world.self.y },
      }),
    ).toBe(true)

    await session.leaveGame()

    // Re-enter SP game and confirm Shako survived .d2s save/load
    const adapter2 = await lobby.enterGame({ charName: 'ForgeHero', difficulty: 0 })
    const chars2 = await lobby.listCharacters()
    session.attachGameServer(adapter2, {
      localCharacter: {
        characters: chars2,
        selectedName: 'ForgeHero',
        writeProgression: (name, prog) => lobby.writeCharacterProgression(name, prog),
      },
    })
    session.tick(40, 40)
    const reloadedShako = [...session.world.containers.inventory.values()].find(
      (it) => it.code === 'uap' && it.quality === 7,
    )
    expect(reloadedShako).toBeDefined()
    expect(reloadedShako?.uniqueItemId).toBe(shako.id)
    await session.leaveGame()
  })

  it('spawns forged items directly on standalone LocalKernelD2gsAdapter113c without overlap', () => {
    const adapter = new LocalKernelD2gsAdapter113c({ mapSeed: 0x113c1234, difficulty: 0 })
    const events: ServerEvent[] = []
    adapter.onEvent((ev) => events.push(ev))

    const compiled = compileForgeDraft(createPresetRunewordDraft(130, 'uit', 'max')) // Spirit Monarch
    const first = adapter.spawnGroundItem(compiled.itemData)
    const second = adapter.spawnGroundItem(compiled.itemData)
    expect(first.code).toBe('uit')
    expect(first.runeword).toBe(true)
    expect(first.totalSockets).toBe(4)
    expect(second.id).not.toBe(first.id)
    expect(`${first.x}:${first.y}`).not.toBe(`${second.x}:${second.y}`)
    expect(
      events.some(
        (e) =>
          e.type === 'ItemEvent' &&
          e.item?.id === first.id &&
          e.action === 0x02,
      ),
    ).toBe(true)
    const spiritRunes = events.filter(
      (e): e is Extract<ServerEvent, { readonly type: 'ItemEvent' }> =>
        e.type === 'ItemEvent' &&
        e.item?.opcode === 0x9d &&
        e.item?.ownerType === 4 &&
        e.item?.ownerId === first.id,
    )
    expect(spiritRunes.map((e) => e.item?.code)).toEqual(['r07', 'r10', 'r09', 'r11'])
    adapter.close()
  })

  it('strictly blocks remote D2gsAdapter and online sessions, and hides/deactivates plugin in ModMenu when online', async () => {
    // 1. Remote D2gsAdapter must NOT expose spawnGroundItem
    expect((D2gsAdapter.prototype as { spawnGroundItem?: unknown }).spawnGroundItem).toBeUndefined()

    // 2. OnlineSession refuses spawnSinglePlayerGroundItem when not in SP game
    const onlineSession = new OnlineSession()
    expect(() => onlineSession.spawnSinglePlayerGroundItem({ code: 'uap' })).toThrow(/Single[ -]Player/i)

    // 3. PluginHost + ModMenu hide and auto-deactivate singlePlayerOnly plugins in online mode
    const baseSnapshot = new OnlineSession().getSnapshot()
    let phase: OnlineSessionPhase = 'disconnected'
    let selectedRealm: OnlineSessionLobbySnapshot['selectedRealm'] = null
    const stateListeners = new Set<(snap: OnlineSessionLobbySnapshot) => void>()
    const world = new ClientWorld()

    const getSnapshot = (): OnlineSessionLobbySnapshot => ({
      ...baseSnapshot,
      phase,
      selectedRealm,
    })

    const emitSnapshot = (): void => {
      const snap = getSnapshot()
      for (const fn of stateListeners) fn(snap)
    }

    const sessionView: PluginSessionView = {
      get phase() {
        return phase
      },
      world,
      loginHost: 'localhost',
      getSnapshot,
      onServerEvent: () => () => {},
      onStateChange: (fn) => {
        stateListeners.add(fn)
        return () => stateListeners.delete(fn)
      },
    }

    const storage = new MemoryStorage()
    const forgePlugin = createItemForgePlugin()
    const configStore = new PluginConfigStore([forgePlugin], { storage })
    let spAllowed = true

    const host = new PluginHost({
      plugins: [forgePlugin],
      configStore,
      session: sessionView,
      isSinglePlayerAvailable: () => spAllowed,
      autoStart: false,
      toolbar: {
        setPluginsButtonState() {},
        addContribution: () => () => {},
      },
    })

    const isForgeActive = (): boolean =>
      host.list().find((p) => p.id === 'item-forge')?.active === true

    // In Single Player (disconnected / local), plugin is available & active
    await host.start()
    expect(host.isPluginAvailable('item-forge')).toBe(true)
    expect(isForgeActive()).toBe(true)
    const spMenu = buildPluginMenuViewModel(host, 'zh')
    expect(spMenu.cards.some((p) => p.id === 'item-forge' && p.singlePlayerOnly)).toBe(true)

    // Transition to Battle.net Online lobby -> automatically deactivated & hidden from ModMenu
    phase = 'lobby'
    selectedRealm = { id: 1, title: 'Realm', description: 'Online' }
    emitSnapshot()
    await host.refreshAvailability()

    expect(host.isPluginAvailable('item-forge')).toBe(false)
    expect(isForgeActive()).toBe(false)
    // User's saved SP preference remains intact (not overwritten to false)
    expect(configStore.isEnabled('item-forge')).toBe(true)
    const onlineMenu = buildPluginMenuViewModel(host, 'zh')
    expect(onlineMenu.cards.some((p) => p.id === 'item-forge')).toBe(false)

    // Return to Single Player -> automatically reactivated & visible again
    phase = 'disconnected'
    selectedRealm = null
    emitSnapshot()
    await host.refreshAvailability()
    expect(host.isPluginAvailable('item-forge')).toBe(true)
    expect(isForgeActive()).toBe(true)

    // Server site-config disables Single Player -> hidden & deactivated
    spAllowed = false
    await host.refreshAvailability()
    expect(host.isPluginAvailable('item-forge')).toBe(false)
    expect(isForgeActive()).toBe(false)

    await host.destroy()
  })
})
