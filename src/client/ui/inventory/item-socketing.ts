import { CANONICAL_RUNES_TABLE, RUNE_CODE_TO_NAME, checkRunewordMatch } from '../../../common/items/runeword.ts'
import type { D2ColorCode } from '../font.ts'
import type { Item } from '../../../common/items/items.ts'
import {
  getGemColorTransform,
  getSocketableInfo,
  getSocketableSlotLines,
  isGemCode,
  isJewelCode,
  isRuneCode,
  isSocketableCode,
  type SocketTargetCategory,
} from '../../../common/items/gems-data.ts'
import type { UiInventoryItem } from '../../../common/items/inventory-model.ts'
import { formatPropertyCode, mergeFormattedProcStatLines } from '../../../common/items/item-tooltip.ts'
import { getEmbeddedDropTables } from '../../../common/items/embedded-drop-tables.ts'
import {
  getSocketedItemModifiersForHost,
  isSocketableDomainItem,
  resolveSocketTargetCategory,
  socketItemIntoHost,
} from '../../../common/items/gems.ts'
import { isA } from '../../../common/items/item-types.ts'
import { isUiItemUnidentified } from './item-stacks-and-rules.ts'
import { translateItemName } from '../../../common/i18n/tooltip-i18n.ts'

/**
 * Ground Truth (Diablo II v1.13c):
 * Returns true if `item` is a socketable filler (Gem, Rune, or Jewel).
 */
export function isSocketableUiItem(item: UiInventoryItem | null | undefined): boolean {
  if (!item) return false
  const code = (item.code ?? '').trim().toLowerCase()
  if (isSocketableCode(code)) return true
  if (
    item.quality === 'rune' &&
    (item.sockets ?? 0) === 0 &&
    (!Array.isArray(item.allowedSlots) || item.allowedSlots.length === 0) &&
    !item.runewordRunes
  ) {
    return true
  }
  if (item.rawItem && isSocketableDomainItem(item.rawItem)) {
    return true
  }
  const baseZh = (item.baseNameZh ?? '').trim()
  const baseEn = (item.baseNameEn ?? '').trim().toLowerCase()
  if (baseZh.includes('珠宝') || baseEn === 'jewel') {
    return true
  }
  return false
}

/**
 * Ground Truth (D2Common.dll 1.13c @ 0x6fd75a90):
 * Resolves the target equipment slot category (`'weapon' | 'helm' | 'armor' | 'shield'`)
 * for a socketed host `UiInventoryItem`, or `null` if it cannot accept sockets.
 */
export function resolveUiSocketTargetCategory(
  target: UiInventoryItem | null | undefined,
): SocketTargetCategory | null {
  if (!target) return null
  if (isSocketableUiItem(target)) return null

  const code = (target.code ?? '').trim().toLowerCase()
  if (code) {
    const dropTables = getEmbeddedDropTables()
    if (dropTables.weapons.get(code) !== undefined) {
      return 'weapon'
    }
    const aRow = dropTables.armor.get(code)
    if (aRow) {
      const aType = (aRow.type ?? '').trim().toLowerCase()
      if (dropTables.isA(aType, 'helm')) return 'helm'
      if (dropTables.isA(aType, 'tors')) return 'armor'
      if (
        dropTables.isA(aType, 'shie') ||
        dropTables.isA(aType, 'shld') ||
        dropTables.isA(aType, 'ashd') ||
        dropTables.isA(aType, 'head')
      ) {
        return 'shield'
      }
      return null
    }
  }

  const slots = target.allowedSlots ?? []
  if (slots.includes('helm')) return 'helm'
  if (slots.includes('armor')) return 'armor'
  if (slots.includes('weapon1')) return 'weapon'
  if (slots.includes('weapon2')) {
    if (target.damage !== undefined && target.defense === undefined) {
      return 'weapon'
    }
    const fromDomain = resolveSocketTargetCategory({
      code: target.code,
      base: target.rawItem?.base,
      allowedSlots: target.allowedSlots,
    })
    return fromDomain ?? 'shield'
  }

  return resolveSocketTargetCategory({
    code: target.code,
    base: target.rawItem?.base,
    allowedSlots: target.allowedSlots,
  })
}

/**
 * Ground Truth (D2Common.dll 1.13c & D2Game.dll `0x6fc479c0`):
 * Checks whether `socketable` (Gem, Rune, or Jewel) can be inserted into `target`:
 * - `socketable` must be a valid identified socketable item (Gem, Rune, or Jewel).
 * - `target` must be an identified non-socketable equipment item in `weapon`, `helm`, `armor`, or `shield` category.
 * - `target` must have `sockets > 0` and `(socketedItems?.length ?? 0) < sockets`.
 */
export function canSocketUiItem(
  socketable: UiInventoryItem | null | undefined,
  target: UiInventoryItem | null | undefined,
): boolean {
  if (!socketable || !target || socketable === target) return false
  if (!isSocketableUiItem(socketable)) return false
  if (isSocketableUiItem(target)) return false
  if (isUiItemUnidentified(socketable) || isUiItemUnidentified(target)) return false
  const totalSockets =
    target.sockets ??
    (target as { totalSockets?: number }).totalSockets ??
    target.rawItem?.totalSockets ??
    (target.rawItem as { sockets?: number } | undefined)?.sockets ??
    0
  if (totalSockets <= 0) return false
  const usedSockets = Math.max(
    (target as { usedSockets?: number }).usedSockets ?? 0,
    target.socketedItems?.length ?? target.rawItem?.socketedItems?.length ?? 0,
  )
  if (usedSockets >= totalSockets) return false
  const category = resolveUiSocketTargetCategory(target)
  return category !== null
}

function isSocketInstructionOrCountLine(text: string): boolean {
  const t = text.trim()
  return (
    t.includes('可镶嵌进有凹槽的装备') ||
    t.includes('Can be Inserted into Socketed Items') ||
    /^带插槽\s*\(\d+\)$/.test(t) ||
    /^凹槽\s*\(\d+\)$/.test(t) ||
    /^Socketed\s*\(\d+\)$/i.test(t) ||
    t === '未辨识' ||
    t === '未鉴定' ||
    t === 'Unidentified'
  )
}

function insertStatLinesBeforeSocketLine(
  existing: readonly { text: string; color?: D2ColorCode }[],
  added: readonly { text: string; color?: D2ColorCode }[],
): { text: string; color?: D2ColorCode }[] {
  if (added.length === 0) return mergeFormattedProcStatLines(existing)
  const sockIdx = existing.findIndex(s =>
    /^(?:带插槽|凹槽|Socketed)\s*\(\d+\)$/i.test(s.text.trim()),
  )
  if (sockIdx === -1) {
    return mergeFormattedProcStatLines([...existing, ...added])
  }
  const mergedBefore = mergeFormattedProcStatLines([...existing.slice(0, sockIdx), ...added])
  return [...mergedBefore, ...existing.slice(sockIdx)]
}

function inferCandidateRunewordItemTypes(
  target: UiInventoryItem,
  category: SocketTargetCategory,
): string[] {
  const types = new Set<string>()
  const code = (target.code ?? '').trim().toLowerCase()
  const dropTables = getEmbeddedDropTables()

  const rawBaseType = (target.rawItem?.base as { type?: string } | undefined)?.type
  if (rawBaseType) {
    types.add(rawBaseType.trim().toLowerCase())
  }
  if (target.rawItem?.base?.tags) {
    for (const tag of target.rawItem.base.tags) {
      types.add(tag.trim().toLowerCase())
    }
  }
  const wRow = dropTables.weapons.get(code) as { type?: string } | undefined
  if (wRow?.type) types.add(wRow.type.trim().toLowerCase())
  const aRow = dropTables.armor.get(code) as { type?: string } | undefined
  if (aRow?.type) types.add(aRow.type.trim().toLowerCase())

  // Expand canonical ItemTypes.txt hierarchy (Equiv1 / Equiv2) when any canonical type is known
  const seedTypes = Array.from(types).filter(t => dropTables.itemTypes.byCode.has(t))
  if (seedTypes.length > 0) {
    for (const seed of seedTypes) {
      for (const candidateCode of dropTables.itemTypes.byCode.keys()) {
        if (dropTables.isA(seed, candidateCode)) {
          types.add(candidateCode)
        }
      }
      if (dropTables.isA(seed, 'shie') || dropTables.isA(seed, 'ashd')) {
        types.add('shld')
      }
      if (dropTables.isA(seed, 'ashd') || dropTables.isA(seed, 'pala')) {
        types.add('pash')
        types.add('pala')
      }
    }
    return Array.from(types).filter(t => t.length > 0)
  }

  // Fallback for synthetic test items without a canonical Weapons.txt / Armor.txt code
  if (category === 'helm') {
    types.add('helm')
    types.add('armo')
  } else if (category === 'armor') {
    types.add('tors')
    types.add('armo')
  } else if (category === 'shield') {
    types.add('shld')
    types.add('shie')
    types.add('armo')
    const nameStr = `${target.name} ${target.baseNameZh} ${target.baseNameEn ?? ''}`.toLowerCase()
    if (nameStr.includes('targe') || nameStr.includes('rondache') || nameStr.includes('akaran') || nameStr.includes('vortex') || nameStr.includes('kurast') || nameStr.includes('zakarum') || target.reqClass === 'pal') {
      types.add('pash')
    }
  } else if (category === 'weapon') {
    const nameStr = `${target.name} ${target.baseNameZh} ${target.baseNameEn ?? ''} ${target.speedText ?? ''}`.toLowerCase()
    if (nameStr.includes('sword') || nameStr.includes('blade') || nameStr.includes('剑') || nameStr.includes('刃')) {
      types.add('swor')
      types.add('mele')
    }
    if (nameStr.includes('axe') || nameStr.includes('斧')) {
      types.add('axe')
      types.add('mele')
    }
    if (nameStr.includes('pole') || nameStr.includes('halberd') || nameStr.includes('scythe') || nameStr.includes('thresher') || nameStr.includes('长柄') || nameStr.includes('镰')) {
      types.add('pole')
      types.add('mele')
    }
    if (nameStr.includes('staff') || nameStr.includes('stave') || nameStr.includes('法杖') || nameStr.includes('长杖')) {
      types.add('staf')
      types.add('mele')
    }
    if (nameStr.includes('mace') || nameStr.includes('flail') || nameStr.includes('连枷') || nameStr.includes('钉头槌') || nameStr.includes('锤')) {
      types.add('mace')
      types.add('hamm')
      types.add('club')
      types.add('mele')
    }
    if (nameStr.includes('scepter') || nameStr.includes('权杖')) {
      types.add('scep')
      types.add('mele')
    }
    if (nameStr.includes('wand') || nameStr.includes('魔杖')) {
      types.add('wand')
      types.add('mele')
    }
    if (nameStr.includes('bow') || nameStr.includes('弓')) {
      types.add('bow')
      types.add('miss')
    }
    if (nameStr.includes('claw') || nameStr.includes('katar') || nameStr.includes('爪') || nameStr.includes('拳刃')) {
      types.add('h2h')
      types.add('mele')
    }
    if (nameStr.includes('spear') || nameStr.includes('lance') || nameStr.includes('长矛') || nameStr.includes('枪')) {
      types.add('spea')
      types.add('mele')
    }
    types.add('weap')
    if (!types.has('miss')) {
      types.add('mele')
    }
  }

  return Array.from(types).filter(t => t.length > 0)
}

function applyStatDeltaToTargetBase(
  target: UiInventoryItem,
  addedZh: readonly { text: string; color?: D2ColorCode }[],
  addedEn: readonly { text: string; color?: D2ColorCode }[],
): void {
  let edPct = 0
  let defPct = 0
  let flatDef = 0
  let addMinDmg = 0
  let addMaxDmg = 0
  let reqPct = 0
  let indestruct = false

  for (const line of addedZh) {
    const t = line.text.trim()
    if (t.includes('无法破坏') || /Indestructible/i.test(t)) {
      indestruct = true
    }
    const edMatch = /^\+(\d+)%\s*(?:增强伤害|强化伤害)/.exec(t)
    if (edMatch) edPct += Number(edMatch[1])

    const defPctMatch = /^\+(\d+)%\s*(?:增强防御|强化防御)/.exec(t)
    if (defPctMatch) defPct += Number(defPctMatch[1])

    const flatDefMatch = /^\+(\d+)\s*防御$/.exec(t)
    if (flatDefMatch) flatDef += Number(flatDefMatch[1])

    const physRangeMatch = /^增加\s*(\d+)\s*-\s*(\d+)\s*伤害$/.exec(t)
    if (physRangeMatch) {
      addMinDmg += Number(physRangeMatch[1])
      addMaxDmg += Number(physRangeMatch[2])
    }
    const minDmgMatch = /^\+(\d+)\s*最小伤害$/.exec(t)
    if (minDmgMatch) addMinDmg += Number(minDmgMatch[1])
    const maxDmgMatch = /^\+(\d+)\s*最大伤害$/.exec(t)
    if (maxDmgMatch) addMaxDmg += Number(maxDmgMatch[1])

    const reqMatch = /^(?:装备)?需求\s*(-\d+)%/.exec(t)
    if (reqMatch) reqPct += Number(reqMatch[1])
  }

  // Fallback check on English lines if a test only supplied English stat text on a custom jewel
  if (
    edPct === 0 &&
    defPct === 0 &&
    flatDef === 0 &&
    addMinDmg === 0 &&
    addMaxDmg === 0 &&
    reqPct === 0 &&
    !indestruct
  ) {
    for (const line of addedEn) {
      const t = line.text.trim()
      if (/Indestructible/i.test(t)) indestruct = true
      const edMatch = /^\+(\d+)%\s*Enhanced Damage/i.exec(t)
      if (edMatch) edPct += Number(edMatch[1])
      const defPctMatch = /^\+(\d+)%\s*Enhanced Defense/i.exec(t)
      if (defPctMatch) defPct += Number(defPctMatch[1])
      const flatDefMatch = /^\+(\d+)\s*Defense$/i.exec(t)
      if (flatDefMatch) flatDef += Number(flatDefMatch[1])
      const physRangeMatch = /^Adds\s*(\d+)\s*(?:-|to)\s*(\d+)\s*Damage$/i.exec(t)
      if (physRangeMatch) {
        addMinDmg += Number(physRangeMatch[1])
        addMaxDmg += Number(physRangeMatch[2])
      }
      const minDmgMatch = /^\+(\d+)\s*to Minimum Damage$/i.exec(t)
      if (minDmgMatch) addMinDmg += Number(minDmgMatch[1])
      const maxDmgMatch = /^\+(\d+)\s*to Maximum Damage$/i.exec(t)
      if (maxDmgMatch) addMaxDmg += Number(maxDmgMatch[1])
      const reqMatch = /^Requirements\s*([+-]\d+)%/i.exec(t)
      if (reqMatch) reqPct += Number(reqMatch[1])
    }
  }

  const mutable = target as unknown as Record<string, unknown>

  if (indestruct) {
    delete mutable.durability
  }

  if (reqPct !== 0) {
    if (mutable._baseReqStr === undefined && target.reqStr !== undefined) {
      mutable._baseReqStr = target.reqStr
    }
    if (mutable._baseReqDex === undefined && target.reqDex !== undefined) {
      mutable._baseReqDex = target.reqDex
    }
    const nextCumReq = ((mutable._cumReqPct as number | undefined) ?? 0) + reqPct
    mutable._cumReqPct = nextCumReq
    if (typeof mutable._baseReqStr === 'number') {
      // D2Common #10244 0x6fd76db0: base + MulDiv(item_req_percent, base, 100), truncated toward zero (#1645).
      mutable.reqStr = Math.max(0, mutable._baseReqStr + Math.trunc((mutable._baseReqStr * nextCumReq) / 100))
    }
    if (typeof mutable._baseReqDex === 'number') {
      mutable.reqDex = Math.max(0, mutable._baseReqDex + Math.trunc((mutable._baseReqDex * nextCumReq) / 100))
    }
  }

  if (target.defense !== undefined && (defPct !== 0 || flatDef !== 0)) {
    if (mutable._baseDefense === undefined) {
      mutable._baseDefense = target.defense
    }
    const nextCumDefPct = ((mutable._cumDefPct as number | undefined) ?? 0) + defPct
    const nextCumFlatDef = ((mutable._cumFlatDef as number | undefined) ?? 0) + flatDef
    mutable._cumDefPct = nextCumDefPct
    mutable._cumFlatDef = nextCumFlatDef
    const baseDef = mutable._baseDefense as number
    mutable.defense = Math.floor((baseDef * (100 + nextCumDefPct)) / 100) + nextCumFlatDef
  }

  if (target.damage !== undefined && (edPct !== 0 || addMinDmg !== 0 || addMaxDmg !== 0)) {
    if (mutable._baseDamageStr === undefined) {
      mutable._baseDamageStr = target.damage
    }
    if (mutable._baseDamageEnStr === undefined && target.damageEn !== undefined) {
      mutable._baseDamageEnStr = target.damageEn
    }
    const nextCumEdPct = ((mutable._cumEdPct as number | undefined) ?? 0) + edPct
    const nextCumMinDmg = ((mutable._cumMinDmg as number | undefined) ?? 0) + addMinDmg
    const nextCumMaxDmg = ((mutable._cumMaxDmg as number | undefined) ?? 0) + addMaxDmg
    mutable._cumEdPct = nextCumEdPct
    mutable._cumMinDmg = nextCumMinDmg
    mutable._cumMaxDmg = nextCumMaxDmg

    const baseDmgStr = String(mutable._baseDamageStr)
    mutable.damage = baseDmgStr.replace(/(\d+)\s*-\s*(\d+)/g, (_m, minS, maxS) => {
      const bMin = Number(minS)
      const bMax = Number(maxS)
      const nMin = Math.floor((bMin * (100 + nextCumEdPct)) / 100) + nextCumMinDmg
      const nMax = Math.floor((bMax * (100 + nextCumEdPct)) / 100) + nextCumMaxDmg
      return `${nMin} - ${nMax}`
    })
    if (typeof mutable._baseDamageEnStr === 'string') {
      mutable.damageEn = mutable._baseDamageEnStr.replace(
        /(\d+)\s*(?:to|-)\s*(\d+)/gi,
        (_m, minS, maxS) => {
          const bMin = Number(minS)
          const bMax = Number(maxS)
          const nMin = Math.floor((bMin * (100 + nextCumEdPct)) / 100) + nextCumMinDmg
          const nMax = Math.floor((bMax * (100 + nextCumEdPct)) / 100) + nextCumMaxDmg
          return `${nMin} to ${nMax}`
        },
      )
    }

    const updateDmgInfo = (key: 'oneHandDamage' | 'twoHandDamage' | 'throwDamage'): void => {
      const existing = target[key]
      if (!existing) return
      const bMin = existing.baseMin ?? existing.min
      const bMax = existing.baseMax ?? existing.max
      let effMin = bMin
      let effMax = bMax
      if (existing.isLowQuality) {
        effMin = Math.max(1, Math.floor(effMin * 0.75))
        effMax = Math.max(1, Math.floor(effMax * 0.75))
      }
      if (existing.isEthereal ?? target.ethereal) {
        effMin = Math.floor(effMin * 1.5)
        effMax = Math.floor(effMax * 1.5)
      }
      const nextEd = (existing.edPct ?? 0) + edPct
      const nextExtraMaxEd = existing.extraMaxEdPct ?? 0
      const nextFlatMin = (existing.flatMin ?? 0) + addMinDmg
      const nextFlatMax = (existing.flatMax ?? 0) + addMaxDmg
      let finalMin = Math.floor((effMin * (100 + nextEd)) / 100) + nextFlatMin
      let finalMax = Math.floor((effMax * (100 + nextEd + nextExtraMaxEd)) / 100) + nextFlatMax
      if (nextEd + nextExtraMaxEd > 0 && finalMax === effMax) {
        finalMax = effMax + 1
      }
      if ((nextEd !== 0 || nextExtraMaxEd !== 0 || nextFlatMin !== 0 || nextFlatMax !== 0) && finalMin >= finalMax) {
        finalMax = finalMin + 1
      }
      mutable[key] = {
        ...existing,
        min: finalMin,
        max: finalMax,
        baseMin: bMin,
        baseMax: bMax,
        isEnhanced: true,
        ...(nextEd !== 0 ? { edPct: nextEd } : {}),
        ...(nextFlatMin !== 0 ? { flatMin: nextFlatMin } : {}),
        ...(nextFlatMax !== 0 ? { flatMax: nextFlatMax } : {}),
      }
    }
    updateDmgInfo('oneHandDamage')
    updateDmgInfo('twoHandDamage')
    updateDmgInfo('throwDamage')
  }
}

/**
 * Ground Truth (D2Game.dll 1.13c @ 0x6fc479c0 & D2Common.dll @ 0x6fd75a90):
 * Inserts 1 unit of `socketable` (Gem, Rune, or Jewel) into `target`:
 * 1. Jewels (`jew` / `jewl`) apply their own modifiers identically regardless of `target`'s equipment slot.
 * 2. Gems (`gcv`..`skz`) and Runes (`r01`..`r33`) apply slot-dependent modifiers (`weapon`, `helm`, `armor`, `shield`) per `Gems.txt`.
 * 3. Updates `target.socketedItems`, `target.stats`, `target.statsEn`, `target.reqLevel`, `target.defense`, `target.damage`, `target.reqStr`, `target.reqDex`, and `target.runewordRunes`.
 * 4. Checks and activates Runeword completion (`checkRunewordMatch`) when all sockets of a normal-quality base item are filled with runes.
 */
export function applySocketToUiItem(
  target: UiInventoryItem,
  socketable: UiInventoryItem,
): UiInventoryItem {
  if (!canSocketUiItem(socketable, target)) {
    throw new Error(
      `Cannot socket item "${socketable?.code ?? 'unknown'}" into target "${target?.code ?? 'unknown'}"`,
    )
  }

  const category = resolveUiSocketTargetCategory(target)!
  const code = (socketable.code ?? '').trim().toLowerCase()
  const insertedUnit: UiInventoryItem = {
    ...socketable,
    quantity: 1,
    stats: [...socketable.stats],
    ...(socketable.statsEn ? { statsEn: [...socketable.statsEn] } : {}),
  }

  const nextSocketed = [...(target.socketedItems ?? []), insertedUnit]
  const mutable = target as unknown as Record<string, unknown>
  mutable.socketedItems = nextSocketed

  if (target.quality === 'normal' && !target.invtransform && !target.chrtransform) {
    const gemTransform = getGemColorTransform(code)
    if (gemTransform) {
      mutable.invtransform = gemTransform
      mutable.chrtransform = gemTransform
    }
  }

  let addedZh: { text: string; color?: D2ColorCode }[] = []
  let addedEn: { text: string; color?: D2ColorCode }[] = []

  const isJewel =
    isJewelCode(code) ||
    Boolean(socketable.baseNameZh?.includes('珠宝')) ||
    socketable.baseNameEn?.trim().toLowerCase() === 'jewel'

  const hostCharLevel = Math.max(
    1,
    Math.trunc(
      Number(
        (target.rawItem as { charLevel?: number; playerLevel?: number } | undefined)?.charLevel ??
          (target.rawItem as { charLevel?: number; playerLevel?: number } | undefined)?.playerLevel ??
          (target as { charLevel?: number }).charLevel ??
          1,
      ) || 1,
    ),
  )

  if (isJewel) {
    // 1. Jewel: slot-independent modifiers across weapon, helm, armor, and shield
    addedZh = socketable.stats
      .filter(s => !isSocketInstructionOrCountLine(s.text))
      .map(s => ({ text: s.text, color: (s.color ?? 'blue') as D2ColorCode }))
    const srcEn = socketable.statsEn ?? socketable.stats
    addedEn = srcEn
      .filter(s => !isSocketInstructionOrCountLine(s.text))
      .map(s => ({ text: s.text, color: (s.color ?? 'blue') as D2ColorCode }))
  } else if (isGemCode(code) || isRuneCode(code)) {
    // 2. Gem or Rune: slot-dependent modifiers based on target category ('weapon' | 'helm' | 'armor' | 'shield')
    addedZh = getSocketableSlotLines(code, category, 'zh').map(text => ({
      text,
      color: 'blue' as D2ColorCode,
    }))
    addedEn = getSocketableSlotLines(code, category, 'en').map(text => ({
      text,
      color: 'blue' as D2ColorCode,
    }))
  } else if (socketable.rawItem) {
    const mods = getSocketedItemModifiersForHost(socketable.rawItem, category)
    addedZh = mods
      .map(m => ({
        text: formatPropertyCode(m.code, m.value, m.min, m.max, m.param, 'zh', hostCharLevel),
        color: 'blue' as D2ColorCode,
      }))
      .filter(l => l.text.length > 0)
    addedEn = mods
      .map(m => ({
        text: formatPropertyCode(m.code, m.value, m.min, m.max, m.param, 'en', hostCharLevel),
        color: 'blue' as D2ColorCode,
      }))
      .filter(l => l.text.length > 0)
  }

  // Update Required Level = max(host.reqLevel, socketable.reqLevel)
  const sockInfo = getSocketableInfo(code)
  const sockReqLvl = Math.max(sockInfo?.reqLevel ?? 0, socketable.reqLevel ?? 0)
  const nextReqLevel = Math.max(target.reqLevel ?? 0, sockReqLvl)
  if (nextReqLevel > 0) {
    mutable.reqLevel = nextReqLevel
  }

  // Update Runeword Rune sequence display (e.g. 'RalOrtTal' or 'TalThulOrtAmn')
  const runeSequence = nextSocketed
    .filter(s => isRuneCode(s.code))
    .map(s => RUNE_CODE_TO_NAME[(s.code ?? '').trim().toLowerCase()] ?? s.name)
    .join('')
  if (runeSequence.length > 0 && (target.quality === 'normal' || target.quality === 'rune')) {
    mutable.runewordRunes = `'${runeSequence}'`
  }

  // Check Runeword completion if all sockets of a normal item are now filled with Runes
  const totalSockets =
    target.sockets ??
    target.rawItem?.totalSockets ??
    (target.rawItem as { sockets?: number } | undefined)?.sockets ??
    0
  if (
    totalSockets > 0 &&
    nextSocketed.length === totalSockets &&
    target.quality === 'normal' &&
    nextSocketed.every(s => isRuneCode(s.code))
  ) {
    const dropTables = getEmbeddedDropTables()
    const runeCodes = nextSocketed.map(s => (s.code ?? '').trim().toLowerCase())
    const candidateTypes = inferCandidateRunewordItemTypes(target, category)
    const isAPred = (t: string, targetType: string): boolean => {
      if (t === targetType) return true
      if (
        dropTables.itemTypes.byCode.has(t) &&
        dropTables.itemTypes.byCode.has(targetType)
      ) {
        if (dropTables.isA(t, targetType)) return true
        if (isA(t, targetType, dropTables.itemTypes)) return true
      }
      return false
    }

    const syntheticBaseItem = {
      code: target.code ?? '',
      quality: 'normal',
      totalSockets,
      prefix: null,
      suffix: null,
      base: {
        id: target.code ?? '',
        name: target.baseNameEn ?? target.name,
        kind: category === 'weapon' ? 'weapon' : 'armor',
        tags: candidateTypes,
      },
    } as unknown as Item

    const matchedRw = checkRunewordMatch(
      syntheticBaseItem,
      runeCodes,
      isAPred,
      CANONICAL_RUNES_TABLE,
      { isLadder: true },
    )
    if (matchedRw) {
      const rwNameEn = matchedRw.runeName || matchedRw.name
      mutable.quality = 'rune'
      mutable.name = rwNameEn
      const rwZh = translateItemName(rwNameEn)
      mutable.nameZh = rwZh && rwZh !== rwNameEn ? rwZh : rwNameEn
      mutable.runewordRunes = `'${runeCodes.map(rc => RUNE_CODE_TO_NAME[rc] ?? rc).join('')}'`

      for (const prop of matchedRw.t1Codes) {
        const rolledVal = prop.min === prop.max ? prop.min : prop.max
        const zhLine = formatPropertyCode(prop.code, rolledVal, prop.min, prop.max, prop.param, 'zh', hostCharLevel)
        const enLine = formatPropertyCode(prop.code, rolledVal, prop.min, prop.max, prop.param, 'en', hostCharLevel)
        if (zhLine) addedZh.push({ text: zhLine, color: 'blue' })
        if (enLine) addedEn.push({ text: enLine, color: 'blue' })
      }
    }
  }

  mutable.stats = insertStatLinesBeforeSocketLine(target.stats, addedZh)
  if (target.statsEn !== undefined || addedEn.length > 0) {
    mutable.statsEn = insertStatLinesBeforeSocketLine(target.statsEn ?? target.stats, addedEn)
  }

  applyStatDeltaToTargetBase(target, addedZh, addedEn)

  if (
    target.rawItem &&
    target.rawItem.base &&
    (target.rawItem.totalSockets ?? 0) > (target.rawItem.socketedItems?.length ?? target.rawItem.socketedCount ?? 0)
  ) {
    const domainSocketable: Item =
      socketable.rawItem ??
      ({
        id: 0,
        code,
        name: socketable.name,
        quality: isJewel ? 4 : 2,
        level: sockReqLvl || 1,
        invWidth: 1,
        invHeight: 1,
        identified: true,
        base: {
          id: code,
          name: socketable.baseNameEn ?? socketable.name,
          kind: 'misc',
          type: isJewel ? 'jewl' : isRuneCode(code) ? 'rune' : 'gem',
          invWidth: 1,
          invHeight: 1,
          maxStack: 1,
          value: 100,
          damage: 0,
          defense: 0,
          tags: [isJewel ? 'jewl' : isRuneCode(code) ? 'rune' : 'gem'],
          level: sockReqLvl || 1,
        },
        rolledProps: [],
        stats: {},
      } as unknown as Item)
    mutable.rawItem = socketItemIntoHost(target.rawItem, domainSocketable, undefined, {
      isLadder: true,
    })
  }

  return target
}
