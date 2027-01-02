/**
 * Interactive Single-Player Item Forge Modal & Floating HUD Button
 * (`plugins/item-forge/forge-modal.ts`).
 *
 * Strictly uses `src/client/plugin-host/api.ts` for modal overlay lifecycle, toasts,
 * language, and SP ground-drop capabilities (Architectural Rule 9 compliant).
 */

import {
  TOOLBAR_ITEM_FORGE_ICON_SVG,
  closeModalDomOverlay,
  openModalDomOverlay,
  removeStaleModalOverlayById,
  type GameLang,
  type PluginContext,
  type PluginToastColor,
} from '../../src/client/plugin-host/api.ts'
import { formatItemTooltip } from '../../src/common/items/item-tooltip.ts'
import type { Item } from '../../src/common/items/items.ts'
import type { ItemQuality } from '../../src/netproto/index.ts'
import {
  getForgeCatalog,
  type BaseCategory,
  type BaseTier,
  type BaseTreeL1Id,
  type ForgeBaseTaxonomyNode,
  type ForgeCatalog,
  type ForgePropCategory,
  type ForgePropertySpec,
} from './forge-catalog.ts'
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
  randomizeDraftRareName,
  rollDraftVariableProps,
  rollRandomAffixesForDraft,
  toggleDraftAffix,
  type CompiledForgeResult,
  type ForgeDraft,
  type ForgeMode,
  type ForgePropEntry,
  type ForgeRollMode,
  type ForgeSocketFiller,
} from './forge-engine.ts'
import { pickLangText, tForge, type ForgeI18nKey } from './forge-i18n.ts'
import { ensureItemForgeStyles, removeItemForgeStyles } from './forge-styles.ts'

const OVERLAY_DOM_ID = 'd2-item-forge-overlay'
const FAB_DOM_ID = 'd2-item-forge-fab'
const MAX_RECENT_FORGES = 8

interface RecentForgeRecord {
  readonly label: string
  readonly draft: ForgeDraft
}

function qualityToToastColor(quality: ItemQuality, isRuneword: boolean): PluginToastColor {
  if (isRuneword || quality === 7) return 'gold'
  if (quality === 5) return 'green'
  if (quality === 6) return 'yellow'
  if (quality === 8) return 'orange'
  if (quality === 4) return 'blue'
  return 'white'
}

function getPreferredDefaultUniqueId(catalog: ForgeCatalog): number {
  const shako = catalog.uniques.find(
    (u) => u.enabled && (u.index.toLowerCase().includes('harlequin') || u.baseCode === 'uap'),
  )
  return shako?.id ?? catalog.uniques.find((u) => u.enabled)?.id ?? 0
}

function getPreferredDefaultSetItemId(catalog: ForgeCatalog): number {
  const talArmor = catalog.setItems.find(
    (s) => s.index.toLowerCase().includes('tal rasha') && s.baseCode === 'uth',
  )
  return talArmor?.id ?? catalog.setItems[0]?.id ?? 0
}

function getPreferredDefaultRunewordId(catalog: ForgeCatalog): number {
  return catalog.runewordsById.get(33)?.id ?? catalog.runewords[0]?.id ?? 1
}

export interface ItemForgeController {
  open(): void
  close(): void
  isOpen(): boolean
  syncVisibility(): void
  destroy(): void
}

export function createItemForgeController(ctx: PluginContext): ItemForgeController {
  const catalog = getForgeCatalog()

  let draft: ForgeDraft = createPresetUniqueDraft(getPreferredDefaultUniqueId(catalog), 'max')
  let lastRollMode: ForgeRollMode = 'max'
  let seedSeq = 1
  let isOpenState = false
  let destroyed = false

  // Catalog filter states
  let catalogSearch = ''
  let uniqueCatFilter: 'all' | BaseCategory = 'all'
  let includeDisabledUniques = false
  let setFilter = 'all'
  let runewordSocketFilter = 'all'
  let baseTreeL1: 'all' | BaseTreeL1Id = 'all'
  let baseTreeL2 = 'all'
  let baseTreeL3 = 'all'
  let baseTierFilter: 'all' | BaseTier = 'all'

  // Affix & Property picker UI states
  let affixSearch = ''
  let ignoreAlvlCap = false
  let propPickerOpen = false
  let propPickerTarget: 'main' | 'base' = 'main'
  let propPickerCat: 'all' | ForgePropCategory = 'all'
  let propPickerSearch = ''
  let basePropsExpanded = false
  let setBonusesExpanded = false

  const recentForges: RecentForgeRecord[] = []

  const doc = typeof document !== 'undefined' ? document : null

  let overlayEl: HTMLDivElement | null = null
  let fabEl: HTMLButtonElement | null = null
  let catalogListEl: HTMLDivElement | null = null
  let catalogCountEl: HTMLSpanElement | null = null
  let editorColEl: HTMLDivElement | null = null
  let previewColEl: HTMLDivElement | null = null
  let headerEl: HTMLDivElement | null = null
  let catalogControlsEl: HTMLDivElement | null = null

  const nextSeed = (): number => {
    seedSeq = (seedSeq + 1) | 0
    return (0x9e3779b9 ^ Math.imul(seedSeq, 0x85ebca6b)) >>> 0
  }

  const lang = (): GameLang => ctx.lang.get()
  const tr = (key: ForgeI18nKey, params?: Readonly<Record<string, string | number>>): string =>
    tForge(key, lang(), params)

  const getPlayerLevel = (): number => {
    const p = ctx.localItemDrop.getPlayerContext()
    return p.level > 0 ? p.level : 99
  }

  const handleGlobalKeydown = (ev: KeyboardEvent): void => {
    if (!isOpenState) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopImmediatePropagation()
      close()
    }
  }

  const mountDom = (): void => {
    if (!doc || !doc.body || overlayEl) return
    ensureItemForgeStyles(doc)
    removeStaleModalOverlayById(OVERLAY_DOM_ID, doc)

    // Floating SP HUD button
    const existingFab = doc.getElementById(FAB_DOM_ID)
    if (existingFab && existingFab.parentNode) {
      existingFab.parentNode.removeChild(existingFab)
    }
    fabEl = doc.createElement('button')
    fabEl.id = FAB_DOM_ID
    fabEl.type = 'button'
    fabEl.className = 'd2-forge-fab'
    fabEl.hidden = true
    fabEl.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      open()
    })
    doc.body.appendChild(fabEl)

    // Modal overlay
    overlayEl = doc.createElement('div')
    overlayEl.id = OVERLAY_DOM_ID
    overlayEl.className = 'd2-forge-overlay'
    overlayEl.setAttribute('data-d2-modal-overlay', 'true')
    overlayEl.setAttribute('role', 'dialog')
    overlayEl.setAttribute('aria-modal', 'true')
    overlayEl.hidden = true

    overlayEl.addEventListener('mousedown', (ev) => {
      if (ev.target === overlayEl) {
        ev.preventDefault()
        close()
      }
    })
    // Isolate all typing inside the modal from game hotkeys
    overlayEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault()
        ev.stopPropagation()
        close()
        return
      }
      ev.stopPropagation()
    })
    overlayEl.addEventListener('keyup', (ev) => {
      ev.stopPropagation()
    })
    overlayEl.addEventListener('keypress', (ev) => {
      ev.stopPropagation()
    })

    const modal = doc.createElement('div')
    modal.className = 'd2-forge-modal'
    modal.addEventListener('mousedown', (ev) => ev.stopPropagation())

    headerEl = doc.createElement('div')
    headerEl.className = 'd2-forge-header'
    modal.appendChild(headerEl)

    const body = doc.createElement('div')
    body.className = 'd2-forge-body'

    const catCol = doc.createElement('div')
    catCol.className = 'd2-forge-col d2-forge-col--catalog'
    catalogControlsEl = doc.createElement('div')
    catalogControlsEl.className = 'd2-forge-cat-controls'
    catalogListEl = doc.createElement('div')
    catalogListEl.className = 'd2-forge-cat-list'
    catCol.appendChild(catalogControlsEl)
    catCol.appendChild(catalogListEl)

    editorColEl = doc.createElement('div')
    editorColEl.className = 'd2-forge-col d2-forge-col--editor'

    previewColEl = doc.createElement('div')
    previewColEl.className = 'd2-forge-col d2-forge-col--preview'

    body.appendChild(catCol)
    body.appendChild(editorColEl)
    body.appendChild(previewColEl)
    modal.appendChild(body)
    overlayEl.appendChild(modal)

    closeModalDomOverlay(overlayEl)
    doc.body.appendChild(overlayEl)

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', handleGlobalKeydown, true)
    }
  }

  const renderFab = (): void => {
    if (!fabEl) return
    const showSetting = ctx.settings.get('showFloatingButton') !== false
    const canShow = showSetting && ctx.localItemDrop.isSinglePlayerInGame()
    fabEl.hidden = !canShow
    fabEl.title = tr('floatingBtnTitle')
    fabEl.innerHTML = `<span class="d2-forge-fab__icon">${TOOLBAR_ITEM_FORGE_ICON_SVG}</span><span>${tr('floatingBtnLabel')}</span>`
  }

  const switchMode = (nextMode: ForgeMode): void => {
    if (draft.mode === nextMode) return
    catalogSearch = ''
    propPickerOpen = false
    if (nextMode === 'unique') {
      draft = createPresetUniqueDraft(
        draft.uniqueItemId ?? getPreferredDefaultUniqueId(catalog),
        lastRollMode,
        nextSeed(),
      )
    } else if (nextMode === 'set') {
      draft = createPresetSetItemDraft(
        draft.setItemId ?? getPreferredDefaultSetItemId(catalog),
        lastRollMode,
        nextSeed(),
      )
    } else if (nextMode === 'runeword') {
      draft = createPresetRunewordDraft(
        draft.runewordId ?? getPreferredDefaultRunewordId(catalog),
        undefined,
        lastRollMode,
        nextSeed(),
      )
    } else {
      draft = createCustomBaseDraft(draft.baseCode || 'uap', 6, 85, nextSeed())
    }
    renderAllModal()
  }

  const renderHeader = (): void => {
    if (!doc || !headerEl) return
    headerEl.innerHTML = ''

    const brand = doc.createElement('div')
    brand.className = 'd2-forge-brand'

    const title = doc.createElement('h2')
    title.className = 'd2-forge-title'
    title.textContent = tr('modalTitle')
    brand.appendChild(title)

    const badge = doc.createElement('span')
    badge.className = 'd2-forge-sp-badge'
    badge.textContent = tr('spOnlyBadge')
    brand.appendChild(badge)
    headerEl.appendChild(brand)

    const tabs = doc.createElement('div')
    tabs.className = 'd2-forge-tabs'
    const tabDefs: ReadonlyArray<{ mode: ForgeMode; key: ForgeI18nKey }> = [
      { mode: 'unique', key: 'tabUnique' },
      { mode: 'set', key: 'tabSet' },
      { mode: 'runeword', key: 'tabRuneword' },
      { mode: 'custom', key: 'tabCustom' },
    ]
    for (const td of tabDefs) {
      const btn = doc.createElement('button')
      btn.type = 'button'
      btn.className = `d2-forge-tab${draft.mode === td.mode ? ' d2-forge-tab--active' : ''}`
      btn.dataset['forgeTab'] = td.mode
      btn.textContent = tr(td.key)
      btn.addEventListener('click', () => switchMode(td.mode))
      tabs.appendChild(btn)
    }
    headerEl.appendChild(tabs)

    const closeBtn = doc.createElement('button')
    closeBtn.type = 'button'
    closeBtn.className = 'd2-forge-close'
    closeBtn.dataset['forgeClose'] = 'true'
    closeBtn.textContent = `${tr('closeBtn')} (Esc)`
    closeBtn.addEventListener('click', () => close())
    headerEl.appendChild(closeBtn)
  }

  const renderCatalogControls = (): void => {
    if (!doc || !catalogControlsEl) return
    catalogControlsEl.innerHTML = ''

    const search = doc.createElement('input')
    search.type = 'search'
    search.className = 'd2-forge-input'
    search.dataset['forgeSearch'] = 'catalog'
    search.value = catalogSearch
    search.placeholder =
      draft.mode === 'unique'
        ? tr('searchPlaceholderUnique')
        : draft.mode === 'set'
          ? tr('searchPlaceholderSet')
          : draft.mode === 'runeword'
            ? tr('searchPlaceholderRuneword')
            : tr('searchPlaceholderBase')
    search.addEventListener('input', () => {
      catalogSearch = search.value
      renderCatalogList()
    })
    catalogControlsEl.appendChild(search)

    if (draft.mode === 'unique') {
      const catSel = doc.createElement('select')
      catSel.className = 'd2-forge-select'
      const opts: Array<{ val: 'all' | BaseCategory; key: ForgeI18nKey }> = [
        { val: 'all', key: 'allCategories' },
        { val: 'weapon', key: 'catWeapon' },
        { val: 'armor', key: 'catArmor' },
        { val: 'jewelry', key: 'catJewelry' },
        { val: 'charm', key: 'catCharm' },
      ]
      for (const o of opts) {
        const opt = doc.createElement('option')
        opt.value = o.val
        opt.textContent = tr(o.key)
        opt.selected = uniqueCatFilter === o.val
        catSel.appendChild(opt)
      }
      catSel.addEventListener('change', () => {
        uniqueCatFilter = catSel.value as 'all' | BaseCategory
        renderCatalogList()
      })
      catalogControlsEl.appendChild(catSel)
    } else if (draft.mode === 'custom') {
      const l = lang()
      const cascadeWrap = doc.createElement('div')
      cascadeWrap.className = 'd2-forge-cascade'
      cascadeWrap.dataset['forgeCascade'] = 'true'

      const l1Node: ForgeBaseTaxonomyNode | undefined =
        baseTreeL1 === 'all'
          ? undefined
          : catalog.baseTaxonomy.find((n) => n.id === baseTreeL1)
      const l2Node: ForgeBaseTaxonomyNode | undefined =
        l1Node && baseTreeL2 !== 'all'
          ? l1Node.children?.find((n) => n.id === baseTreeL2)
          : undefined
      const l3Node: ForgeBaseTaxonomyNode | undefined =
        l2Node && baseTreeL3 !== 'all'
          ? l2Node.children?.find((n) => n.id === baseTreeL3)
          : undefined

      const addCascadeRow = (
        labelKey: ForgeI18nKey,
        dataAttr: string,
        allLabel: string,
        nodes: readonly ForgeBaseTaxonomyNode[],
        currentVal: string,
        onSelect: (val: string) => void,
      ): void => {
        const row = doc.createElement('div')
        row.className = 'd2-forge-cascade__row'
        const lbl = doc.createElement('span')
        lbl.className = 'd2-forge-cascade__label'
        lbl.textContent = tr(labelKey)
        const sel = doc.createElement('select')
        sel.className = 'd2-forge-select d2-forge-cascade__select'
        sel.dataset[dataAttr] = 'true'

        const allOpt = doc.createElement('option')
        allOpt.value = 'all'
        allOpt.textContent = allLabel
        allOpt.selected = currentVal === 'all'
        sel.appendChild(allOpt)

        for (const n of nodes) {
          const opt = doc.createElement('option')
          opt.value = n.id
          opt.textContent = `${pickLangText(l, n.labelZh, n.labelEn)} (${n.count})`
          opt.selected = currentVal === n.id
          sel.appendChild(opt)
        }
        sel.addEventListener('change', () => onSelect(sel.value))
        row.append(lbl, sel)
        cascadeWrap.appendChild(row)
      }

      // Level 1: 大类 (装备 / 消耗品 / 符文与宝石 / 任务与杂项)
      addCascadeRow(
        'cascadeL1Label',
        'forgeCatL1',
        tr('cascadeAllL1', { n: catalog.bases.length }),
        catalog.baseTaxonomy,
        baseTreeL1,
        (val) => {
          baseTreeL1 = val as 'all' | BaseTreeL1Id
          baseTreeL2 = 'all'
          baseTreeL3 = 'all'
          baseTierFilter = 'all'
          renderCatalogControls()
          renderCatalogList()
        },
      )

      // Level 2: 中类 (e.g. 武器 / 防具 / 饰品 / 回复药剂 / 治疗药剂 / 符文 / 宝石)
      if (l1Node && l1Node.children && l1Node.children.length > 0) {
        addCascadeRow(
          'cascadeL2Label',
          'forgeCatL2',
          tr('cascadeAllUnder', {
            name: pickLangText(l, l1Node.labelZh, l1Node.labelEn),
            n: l1Node.count,
          }),
          l1Node.children,
          baseTreeL2,
          (val) => {
            baseTreeL2 = val
            baseTreeL3 = 'all'
            baseTierFilter = 'all'
            renderCatalogControls()
            renderCatalogList()
          },
        )
      }

      // Level 3: 小类 (e.g. 单手斧 / 双手斧 / 盔甲 / 盾牌 / 高级符文 / 紫宝石)
      if (l2Node && l2Node.children && l2Node.children.length > 0) {
        addCascadeRow(
          'cascadeL3Label',
          'forgeCatL3',
          tr('cascadeAllUnder', {
            name: pickLangText(l, l2Node.labelZh, l2Node.labelEn),
            n: l2Node.count,
          }),
          l2Node.children,
          baseTreeL3,
          (val) => {
            baseTreeL3 = val
            baseTierFilter = 'all'
            renderCatalogControls()
            renderCatalogList()
          },
        )
      }

      // Optional Tier quick-filter pills when current category contains Normal/Exceptional/Elite items
      const scopedWithoutTier = catalog.bases.filter((b) => {
        if (baseTreeL1 !== 'all' && b.treeL1 !== baseTreeL1) return false
        if (baseTreeL2 !== 'all' && b.treeL2 !== baseTreeL2) return false
        if (baseTreeL3 !== 'all' && b.treeL3 !== baseTreeL3) return false
        return true
      })
      const hasEquipTiers =
        baseTreeL1 === 'equipment' &&
        scopedWithoutTier.some(
          (b) => b.tier === 'normal' || b.tier === 'exceptional' || b.tier === 'elite',
        )
      if (hasEquipTiers) {
        const tierRow = doc.createElement('div')
        tierRow.className = 'd2-forge-cascade__tiers'
        const tierDefs: Array<{ val: 'all' | BaseTier; key: ForgeI18nKey }> = [
          { val: 'all', key: 'cascadeTierAll' },
          { val: 'normal', key: 'tierNormal' },
          { val: 'exceptional', key: 'tierExceptional' },
          { val: 'elite', key: 'tierElite' },
        ]
        for (const td of tierDefs) {
          const pill = doc.createElement('button')
          pill.type = 'button'
          pill.className = `d2-forge-pill d2-forge-pill--btn${baseTierFilter === td.val ? ' d2-forge-pill--active' : ''}`
          pill.dataset['forgeTier'] = td.val
          pill.textContent = tr(td.key)
          pill.addEventListener('click', () => {
            baseTierFilter = td.val
            renderCatalogControls()
            renderCatalogList()
          })
          tierRow.appendChild(pill)
        }
        cascadeWrap.appendChild(tierRow)
      }

      // Breadcrumb + Reset bar whenever any taxonomy filter is active
      if (l1Node) {
        const crumbRow = doc.createElement('div')
        crumbRow.className = 'd2-forge-cascade__crumb-row'
        crumbRow.dataset['forgeBreadcrumb'] = 'true'

        const crumbs = doc.createElement('div')
        crumbs.className = 'd2-forge-cascade__crumbs'

        const addCrumb = (text: string, onClick: () => void, isFirst: boolean): void => {
          if (!isFirst) {
            const sep = doc.createElement('span')
            sep.textContent = '›'
            crumbs.appendChild(sep)
          }
          const btn = doc.createElement('button')
          btn.type = 'button'
          btn.className = 'd2-forge-cascade__crumb-btn'
          btn.textContent = text
          btn.addEventListener('click', onClick)
          crumbs.appendChild(btn)
        }

        addCrumb(
          pickLangText(l, l1Node.labelZh, l1Node.labelEn),
          () => {
            baseTreeL2 = 'all'
            baseTreeL3 = 'all'
            baseTierFilter = 'all'
            renderCatalogControls()
            renderCatalogList()
          },
          true,
        )
        if (l2Node) {
          addCrumb(
            pickLangText(l, l2Node.labelZh, l2Node.labelEn),
            () => {
              baseTreeL3 = 'all'
              baseTierFilter = 'all'
              renderCatalogControls()
              renderCatalogList()
            },
            false,
          )
        }
        if (l3Node) {
          addCrumb(
            pickLangText(l, l3Node.labelZh, l3Node.labelEn),
            () => {
              baseTierFilter = 'all'
              renderCatalogControls()
              renderCatalogList()
            },
            false,
          )
        }

        const resetBtn = doc.createElement('button')
        resetBtn.type = 'button'
        resetBtn.className = 'd2-forge-cascade__reset'
        resetBtn.dataset['forgeCascadeReset'] = 'true'
        resetBtn.textContent = tr('cascadeReset')
        resetBtn.addEventListener('click', () => {
          baseTreeL1 = 'all'
          baseTreeL2 = 'all'
          baseTreeL3 = 'all'
          baseTierFilter = 'all'
          renderCatalogControls()
          renderCatalogList()
        })

        crumbRow.append(crumbs, resetBtn)
        cascadeWrap.appendChild(crumbRow)
      }

      catalogControlsEl.appendChild(cascadeWrap)
    } else if (draft.mode === 'set') {
      const setSel = doc.createElement('select')
      setSel.className = 'd2-forge-select'
      const allOpt = doc.createElement('option')
      allOpt.value = 'all'
      allOpt.textContent = tr('allSets')
      allOpt.selected = setFilter === 'all'
      setSel.appendChild(allOpt)
      for (const s of catalog.sets) {
        const opt = doc.createElement('option')
        opt.value = s.index
        opt.textContent = `${pickLangText(lang(), s.nameZh, s.nameEn)} (${s.items.length})`
        opt.selected = setFilter === s.index
        setSel.appendChild(opt)
      }
      setSel.addEventListener('change', () => {
        setFilter = setSel.value
        renderCatalogList()
      })
      catalogControlsEl.appendChild(setSel)
    } else if (draft.mode === 'runeword') {
      const sockSel = doc.createElement('select')
      sockSel.className = 'd2-forge-select'
      const allOpt = doc.createElement('option')
      allOpt.value = 'all'
      allOpt.textContent = tr('allSockets')
      allOpt.selected = runewordSocketFilter === 'all'
      sockSel.appendChild(allOpt)
      for (const n of [2, 3, 4, 5, 6]) {
        const opt = doc.createElement('option')
        opt.value = String(n)
        opt.textContent = tr('socketsN', { n })
        opt.selected = runewordSocketFilter === String(n)
        sockSel.appendChild(opt)
      }
      sockSel.addEventListener('change', () => {
        runewordSocketFilter = sockSel.value
        renderCatalogList()
      })
      catalogControlsEl.appendChild(sockSel)
    }

    const metaRow = doc.createElement('div')
    metaRow.className = 'd2-forge-cat-meta'

    catalogCountEl = doc.createElement('span')
    metaRow.appendChild(catalogCountEl)

    if (draft.mode === 'unique') {
      const chkLabel = doc.createElement('label')
      chkLabel.className = 'd2-forge-check'
      chkLabel.style.fontSize = '10.5px'
      const chk = doc.createElement('input')
      chk.type = 'checkbox'
      chk.checked = includeDisabledUniques
      chk.addEventListener('change', () => {
        includeDisabledUniques = chk.checked
        renderCatalogList()
      })
      chkLabel.appendChild(chk)
      chkLabel.appendChild(doc.createTextNode(tr('includeDisabledUniques')))
      metaRow.appendChild(chkLabel)
    }
    catalogControlsEl.appendChild(metaRow)
  }

  const renderCatalogList = (): void => {
    if (!doc || !catalogListEl) return
    catalogListEl.innerHTML = ''
    const q = catalogSearch.trim().toLowerCase()
    const l = lang()
    let total = 0
    let shown = 0

    if (draft.mode === 'unique') {
      const pool = catalog.uniques.filter((u) => includeDisabledUniques || u.enabled)
      total = pool.length
      const matched = pool.filter((u) => {
        if (uniqueCatFilter !== 'all' && u.category !== uniqueCatFilter) return false
        if (q && !u.searchText.includes(q)) return false
        return true
      })
      shown = matched.length
      for (const u of matched) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.className = `d2-forge-cat-item${draft.uniqueItemId === u.id ? ' d2-forge-cat-item--active' : ''}`
        btn.dataset['forgeUniqueId'] = String(u.id)
        const title = doc.createElement('span')
        title.className = 'd2-forge-cat-item__title d2-forge-cat-item__title--unique'
        title.textContent = pickLangText(l, u.nameZh, u.nameEn)
        const sub = doc.createElement('span')
        sub.className = 'd2-forge-cat-item__sub'
        sub.innerHTML = `<span>${escapeHtml(pickLangText(l, u.baseNameZh, u.baseNameEn))}</span><span>Req ${u.levelreq || 1}</span>`
        btn.appendChild(title)
        btn.appendChild(sub)
        btn.addEventListener('click', () => {
          draft = createPresetUniqueDraft(u.id, lastRollMode, nextSeed())
          renderCatalogList()
          renderEditor()
          renderPreview()
        })
        catalogListEl.appendChild(btn)
      }
    } else if (draft.mode === 'set') {
      total = catalog.setItems.length
      const matched = catalog.setItems.filter((si) => {
        if (setFilter !== 'all' && si.setIndex !== setFilter) return false
        if (q && !si.searchText.includes(q)) return false
        return true
      })
      shown = matched.length
      for (const si of matched) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.className = `d2-forge-cat-item${draft.setItemId === si.id ? ' d2-forge-cat-item--active' : ''}`
        btn.dataset['forgeSetItemId'] = String(si.id)
        const title = doc.createElement('span')
        title.className = 'd2-forge-cat-item__title d2-forge-cat-item__title--set'
        title.textContent = pickLangText(l, si.nameZh, si.nameEn)
        const sub = doc.createElement('span')
        sub.className = 'd2-forge-cat-item__sub'
        sub.innerHTML = `<span>${escapeHtml(pickLangText(l, si.setNameZh, si.setNameEn))}</span><span>${escapeHtml(pickLangText(l, si.baseNameZh, si.baseNameEn))}</span>`
        btn.appendChild(title)
        btn.appendChild(sub)
        btn.addEventListener('click', () => {
          draft = createPresetSetItemDraft(si.id, lastRollMode, nextSeed())
          renderCatalogList()
          renderEditor()
          renderPreview()
        })
        catalogListEl.appendChild(btn)
      }
    } else if (draft.mode === 'runeword') {
      total = catalog.runewords.length
      const matched = catalog.runewords.filter((rw) => {
        if (runewordSocketFilter !== 'all' && String(rw.socketCount) !== runewordSocketFilter) {
          return false
        }
        if (q && !rw.searchText.includes(q)) return false
        return true
      })
      shown = matched.length
      for (const rw of matched) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.className = `d2-forge-cat-item${draft.runewordId === rw.id ? ' d2-forge-cat-item--active' : ''}`
        btn.dataset['forgeRunewordId'] = String(rw.id)
        const title = doc.createElement('span')
        title.className = 'd2-forge-cat-item__title d2-forge-cat-item__title--runeword'
        title.textContent = pickLangText(l, rw.nameZh, rw.nameEn)
        const sub = doc.createElement('span')
        sub.className = 'd2-forge-cat-item__sub'
        sub.innerHTML = `<span>${escapeHtml(rw.runeLabel)}</span><span>${escapeHtml(tr('socketsN', { n: rw.socketCount }))}</span>`
        btn.appendChild(title)
        btn.appendChild(sub)
        btn.addEventListener('click', () => {
          draft = createPresetRunewordDraft(rw.id, undefined, lastRollMode, nextSeed())
          renderCatalogList()
          renderEditor()
          renderPreview()
        })
        catalogListEl.appendChild(btn)
      }
    } else {
      total = catalog.bases.length
      const matched = catalog.bases.filter((b) => {
        if (baseTreeL1 !== 'all' && b.treeL1 !== baseTreeL1) return false
        if (baseTreeL2 !== 'all' && b.treeL2 !== baseTreeL2) return false
        if (baseTreeL3 !== 'all' && b.treeL3 !== baseTreeL3) return false
        if (baseTierFilter !== 'all' && b.tier !== baseTierFilter) return false
        if (q && !b.searchText.includes(q)) return false
        return true
      })
      shown = matched.length
      for (const b of matched) {
        const btn = doc.createElement('button')
        btn.type = 'button'
        btn.className = `d2-forge-cat-item${draft.baseCode === b.code ? ' d2-forge-cat-item--active' : ''}`
        btn.dataset['forgeBaseCode'] = b.code
        const title = doc.createElement('span')
        title.className = 'd2-forge-cat-item__title d2-forge-cat-item__title--base'
        title.textContent = pickLangText(l, b.nameZh, b.nameEn)
        const tierKey: ForgeI18nKey =
          b.tier === 'elite'
            ? 'tierElite'
            : b.tier === 'exceptional'
              ? 'tierExceptional'
              : b.tier === 'normal'
                ? 'tierNormal'
                : 'tierMisc'
        const sub = doc.createElement('span')
        sub.className = 'd2-forge-cat-item__sub'
        const leafLabel = pickLangText(l, b.treePathZh, b.treePathEn).split(' › ').pop() ?? b.type
        sub.innerHTML = `<span>${escapeHtml(tr(tierKey))} · ${escapeHtml(b.code)}</span><span>${b.maxSockets > 0 ? escapeHtml(tr('socketsN', { n: b.maxSockets })) : escapeHtml(leafLabel)}</span>`
        btn.appendChild(title)
        btn.appendChild(sub)
        btn.addEventListener('click', () => {
          const prevQuality = b.compactSave ? 2 : draft.quality
          draft = createCustomBaseDraft(b.code, prevQuality, draft.ilvl, nextSeed())
          renderCatalogList()
          renderEditor()
          renderPreview()
        })
        catalogListEl.appendChild(btn)
      }
    }

    if (catalogCountEl) {
      catalogCountEl.textContent = tr('presetCountSummary', { shown, total })
    }
    if (shown === 0) {
      const empty = doc.createElement('div')
      empty.className = 'd2-forge-hint'
      empty.style.padding = '12px 8px'
      empty.style.display = 'flex'
      empty.style.flexDirection = 'column'
      empty.style.gap = '6px'
      empty.appendChild(doc.createTextNode(tr('noMatches')))
      if (draft.mode === 'custom' && q && (baseTreeL1 !== 'all' || baseTierFilter !== 'all')) {
        const searchAllBtn = doc.createElement('button')
        searchAllBtn.type = 'button'
        searchAllBtn.className = 'd2-forge-btn d2-forge-btn--sm'
        searchAllBtn.dataset['forgeSearchAllBtn'] = 'true'
        searchAllBtn.textContent = tr('cascadeSearchAllFallback', {
          n: catalog.bases.length,
          q: catalogSearch.trim(),
        })
        searchAllBtn.addEventListener('click', () => {
          baseTreeL1 = 'all'
          baseTreeL2 = 'all'
          baseTreeL3 = 'all'
          baseTierFilter = 'all'
          renderCatalogControls()
          renderCatalogList()
        })
        empty.appendChild(searchAllBtn)
      }
      catalogListEl.appendChild(empty)
    }
  }

  const renderPropRow = (
    prop: ForgePropEntry,
    onChange: (next: ForgePropEntry) => void,
    onRemove: () => void,
  ): HTMLElement => {
    const row = doc!.createElement('div')
    row.className = 'd2-forge-prop-row'

    const spec: ForgePropertySpec | undefined = catalog.propertyByCode.get(prop.code.toLowerCase())
    const l = lang()
    const nameEl = doc!.createElement('div')
    nameEl.className = 'd2-forge-prop-row__name'
    const labelText = spec ? pickLangText(l, spec.labelZh, spec.labelEn) : prop.code
    nameEl.appendChild(doc!.createTextNode(labelText))
    const codeSpan = doc!.createElement('span')
    codeSpan.className = 'd2-forge-prop-row__code'
    codeSpan.textContent = prop.code
    nameEl.appendChild(codeSpan)
    if (
      prop.rangeMin !== undefined &&
      prop.rangeMax !== undefined &&
      prop.rangeMin !== prop.rangeMax
    ) {
      const rSpan = doc!.createElement('span')
      rSpan.className = 'd2-forge-prop-row__range'
      rSpan.textContent = `[${prop.rangeMin}-${prop.rangeMax}]`
      nameEl.appendChild(rSpan)
    }
    row.appendChild(nameEl)

    const controls = doc!.createElement('div')
    controls.className = 'd2-forge-prop-row__controls'
    const kind = spec?.paramKind ?? 'none'

    const addNumInput = (
      labelKey: ForgeI18nKey,
      val: number,
      min: number,
      max: number,
      apply: (n: number) => void,
    ): void => {
      const wrap = doc!.createElement('label')
      wrap.className = 'd2-forge-row'
      wrap.style.gap = '3px'
      wrap.style.fontSize = '10.5px'
      wrap.style.color = '#9e8d6a'
      wrap.appendChild(doc!.createTextNode(tr(labelKey)))
      const inp = doc!.createElement('input')
      inp.type = 'number'
      inp.className = 'd2-forge-input d2-forge-input--sm'
      inp.value = String(val)
      inp.min = String(min)
      inp.max = String(max)
      inp.addEventListener('change', () => {
        const parsed = Math.trunc(Number(inp.value))
        if (Number.isFinite(parsed)) {
          apply(parsed)
        }
      })
      wrap.appendChild(inp)
      controls.appendChild(wrap)
    }

    const addSkillSelect = (auraOnly: boolean): void => {
      const sel = doc!.createElement('select')
      sel.className = 'd2-forge-select'
      sel.style.width = '140px'
      sel.style.fontSize = '11px'
      const list = auraOnly ? catalog.auraSkills : catalog.skills
      const curId = prop.param ?? list[0]?.id ?? 54
      for (const sk of list) {
        const opt = doc!.createElement('option')
        opt.value = String(sk.id)
        opt.textContent = pickLangText(l, `${sk.nameZh} (${sk.nameEn})`, sk.nameEn)
        opt.selected = sk.id === curId
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => {
        onChange({ ...prop, param: Number(sel.value) })
      })
      controls.appendChild(sel)
    }

    if (spec?.isBoolean) {
      const pill = doc!.createElement('span')
      pill.className = 'd2-forge-pill'
      pill.textContent = 'ON'
      controls.appendChild(pill)
    } else if (kind === 'skill' || kind === 'aura') {
      addSkillSelect(kind === 'aura')
      addNumInput('propSlvlLabel', prop.value, spec?.minVal ?? 1, spec?.maxVal ?? 31, (n) =>
        onChange({ ...prop, value: n, min: n, max: n }),
      )
    } else if (kind === 'skilltab') {
      const sel = doc!.createElement('select')
      sel.className = 'd2-forge-select'
      sel.style.width = '168px'
      sel.style.fontSize = '11px'
      const curPar = prop.param ?? 0
      for (const st of catalog.skillTabs) {
        const opt = doc!.createElement('option')
        opt.value = String(st.par)
        opt.textContent = pickLangText(l, st.nameZh, st.nameEn)
        opt.selected = st.par === curPar
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => onChange({ ...prop, param: Number(sel.value) }))
      controls.appendChild(sel)
      addNumInput('propValLabel', prop.value, 1, 7, (n) =>
        onChange({ ...prop, value: n, min: n, max: n }),
      )
    } else if (kind === 'proc') {
      addSkillSelect(false)
      addNumInput('propChanceLabel', prop.min ?? prop.value, 1, 100, (n) =>
        onChange({ ...prop, value: n, min: n }),
      )
      addNumInput('propSlvlLabel', prop.max ?? 1, 1, 63, (n) => onChange({ ...prop, max: n }))
    } else if (kind === 'charged') {
      addSkillSelect(false)
      addNumInput('propChargesLabel', prop.min ?? prop.value, 1, 255, (n) =>
        onChange({ ...prop, value: n, min: n }),
      )
      addNumInput('propSlvlLabel', prop.max ?? 1, 1, 63, (n) => onChange({ ...prop, max: n }))
    } else if (kind === 'range' || kind === 'cold' || kind === 'poison' || kind === 'elem') {
      addNumInput('propMinLabel', prop.min ?? prop.value, 0, 1023, (n) =>
        onChange({ ...prop, value: n, min: n, max: Math.max(n, prop.max ?? n) }),
      )
      addNumInput('propMaxLabel', prop.max ?? prop.value, 0, 1023, (n) =>
        onChange({ ...prop, max: n }),
      )
      if (kind === 'cold' || kind === 'poison' || kind === 'elem') {
        addNumInput('propFramesLabel', prop.param ?? 50, 1, 511, (n) =>
          onChange({ ...prop, param: n }),
        )
      }
    } else if (kind === 'reanimate') {
      const sel = doc!.createElement('select')
      sel.className = 'd2-forge-select'
      sel.style.width = '115px'
      sel.style.fontSize = '11px'
      for (const mon of catalog.reanimateMonsters) {
        const opt = doc!.createElement('option')
        opt.value = String(mon.id)
        opt.textContent = pickLangText(l, mon.nameZh, mon.nameEn)
        opt.selected = mon.id === (prop.param ?? 1)
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => onChange({ ...prop, param: Number(sel.value) }))
      controls.appendChild(sel)
      addNumInput('propChanceLabel', prop.value, 1, 100, (n) =>
        onChange({ ...prop, value: n, min: n, max: n }),
      )
    } else {
      addNumInput(
        'propValLabel',
        prop.value,
        spec?.minVal ?? -999,
        spec?.maxVal ?? 2047,
        (n) => onChange({ ...prop, value: n, min: n, max: n }),
      )
    }

    const delBtn = doc!.createElement('button')
    delBtn.type = 'button'
    delBtn.className = 'd2-forge-btn d2-forge-btn--sm d2-forge-btn--danger'
    delBtn.title = tr('propRemoveTitle')
    delBtn.textContent = '×'
    delBtn.addEventListener('click', onRemove)
    controls.appendChild(delBtn)

    row.appendChild(controls)
    return row
  }

  const renderPropPickerPanel = (target: 'main' | 'base'): HTMLElement => {
    const panel = doc!.createElement('div')
    panel.className = 'd2-forge-prop-picker'
    const l = lang()

    const cats = doc!.createElement('div')
    cats.className = 'd2-forge-row'
    const catDefs: Array<{ id: 'all' | ForgePropCategory; key: ForgeI18nKey }> = [
      { id: 'all', key: 'propCatAll' },
      { id: 'core', key: 'propCatCore' },
      { id: 'offense', key: 'propCatOffense' },
      { id: 'defense', key: 'propCatDefense' },
      { id: 'skills', key: 'propCatSkills' },
      { id: 'utility', key: 'propCatUtility' },
    ]
    for (const c of catDefs) {
      const p = doc!.createElement('button')
      p.type = 'button'
      p.className = `d2-forge-pill d2-forge-pill--btn${propPickerCat === c.id ? ' d2-forge-pill--active' : ''}`
      p.textContent = tr(c.key)
      p.addEventListener('click', () => {
        propPickerCat = c.id
        renderEditor()
      })
      cats.appendChild(p)
    }
    panel.appendChild(cats)

    const search = doc!.createElement('input')
    search.type = 'search'
    search.className = 'd2-forge-input'
    search.value = propPickerSearch
    search.placeholder = tr('propSearchPlaceholder')
    const listWrap = doc!.createElement('div')
    listWrap.style.maxHeight = '160px'
    listWrap.style.overflowY = 'auto'
    listWrap.style.display = 'grid'
    listWrap.style.gridTemplateColumns = 'repeat(2, minmax(0, 1fr))'
    listWrap.style.gap = '4px'

    const populateSpecs = (): void => {
      listWrap.innerHTML = ''
      const q = propPickerSearch.trim().toLowerCase()
      const filtered = catalog.propertySpecs.filter((s) => {
        if (propPickerCat !== 'all' && s.category !== propPickerCat) return false
        if (q && !s.searchText.includes(q)) return false
        return true
      })
      for (const spec of filtered) {
        const b = doc!.createElement('button')
        b.type = 'button'
        b.className = 'd2-forge-affix-btn'
        b.style.border = '1px solid rgba(160, 128, 70, 0.2)'
        b.innerHTML = `<span class="d2-forge-affix-btn__top"><span>${escapeHtml(pickLangText(l, spec.labelZh, spec.labelEn))}</span><span class="d2-forge-prop-row__code">${escapeHtml(spec.code)}</span></span>`
        b.addEventListener('click', () => {
          const entry = createPropEntryFromSpecCode(spec.code)
          if (target === 'base') {
            draft = { ...draft, baseProps: [...draft.baseProps, entry] }
          } else {
            draft = { ...draft, props: [...draft.props, entry] }
          }
          propPickerOpen = false
          renderEditor()
          renderPreview()
        })
        listWrap.appendChild(b)
      }
    }

    search.addEventListener('input', () => {
      propPickerSearch = search.value
      populateSpecs()
    })
    populateSpecs()

    panel.appendChild(search)
    panel.appendChild(listWrap)
    return panel
  }

  const renderAffixLibraryCard = (): HTMLElement => {
    const card = doc!.createElement('div')
    card.className = 'd2-forge-card'
    const l = lang()
    const alvl = computeDraftAlvl(draft)

    const head = doc!.createElement('div')
    head.className = 'd2-forge-card__head'
    const title = doc!.createElement('h3')
    title.className = 'd2-forge-card__title'
    title.textContent = tr('sectionAffixes')
    head.appendChild(title)

    const actions = doc!.createElement('div')
    actions.className = 'd2-forge-row'
    const alvlBadge = doc!.createElement('span')
    alvlBadge.className = 'd2-forge-pill'
    alvlBadge.textContent = `${tr('labelAlvl')}: ${alvl}`
    actions.appendChild(alvlBadge)

    const rollBtn = doc!.createElement('button')
    rollBtn.type = 'button'
    rollBtn.className = 'd2-forge-btn d2-forge-btn--sm'
    rollBtn.textContent = tr('affixRandomize')
    rollBtn.addEventListener('click', () => {
      draft = rollRandomAffixesForDraft(draft, 'random', nextSeed())
      renderEditor()
      renderPreview()
    })
    actions.appendChild(rollBtn)

    const clearBtn = doc!.createElement('button')
    clearBtn.type = 'button'
    clearBtn.className = 'd2-forge-btn d2-forge-btn--sm d2-forge-btn--danger'
    clearBtn.textContent = tr('affixClearAll')
    clearBtn.addEventListener('click', () => {
      draft = clearDraftAffixes(draft)
      renderEditor()
      renderPreview()
    })
    actions.appendChild(clearBtn)
    head.appendChild(actions)
    card.appendChild(head)

    const filterRow = doc!.createElement('div')
    filterRow.className = 'd2-forge-row'
    const search = doc!.createElement('input')
    search.type = 'search'
    search.className = 'd2-forge-input'
    search.style.flex = '1 1 160px'
    search.value = affixSearch
    search.placeholder = tr('affixSearchPlaceholder')
    filterRow.appendChild(search)

    const ignoreLabel = doc!.createElement('label')
    ignoreLabel.className = 'd2-forge-check'
    ignoreLabel.style.fontSize = '11px'
    const ignoreChk = doc!.createElement('input')
    ignoreChk.type = 'checkbox'
    ignoreChk.checked = ignoreAlvlCap
    ignoreChk.addEventListener('change', () => {
      ignoreAlvlCap = ignoreChk.checked
      renderCols()
    })
    ignoreLabel.appendChild(ignoreChk)
    ignoreLabel.appendChild(doc!.createTextNode(tr('affixShowAllToggle')))
    filterRow.appendChild(ignoreLabel)
    card.appendChild(filterRow)

    const cols = doc!.createElement('div')
    cols.className = 'd2-forge-affix-cols'

    const renderCols = (): void => {
      cols.innerHTML = ''
      const q = affixSearch.trim().toLowerCase()
      for (const isPrefix of [true, false]) {
        const state = getAffixPickerState(draft, isPrefix, ignoreAlvlCap)
        const box = doc!.createElement('div')
        box.className = 'd2-forge-affix-box'

        const boxHead = doc!.createElement('div')
        boxHead.className = 'd2-forge-affix-box__head'
        boxHead.textContent = tr(isPrefix ? 'affixPrefixes' : 'affixSuffixes', {
          count: state.selectedIds.length,
          max: state.maxSlots,
        })
        box.appendChild(boxHead)

        const list = doc!.createElement('div')
        list.className = 'd2-forge-affix-box__list'
        const filtered = state.candidates.filter((c) => {
          if (q && !c.affix.searchText.includes(q)) return false
          return true
        })

        // Selected first, then eligible, then locked
        filtered.sort((a, b) => {
          if (a.selected !== b.selected) return a.selected ? -1 : 1
          if (a.canSelect !== b.canSelect) return a.canSelect ? -1 : 1
          return a.affix.level - b.affix.level
        })

        if (filtered.length === 0) {
          const hint = doc!.createElement('div')
          hint.className = 'd2-forge-hint'
          hint.style.padding = '8px'
          hint.textContent = tr('affixNoEligible')
          list.appendChild(hint)
        } else {
          for (const cand of filtered) {
            const btn = doc!.createElement('button')
            btn.type = 'button'
            btn.className = `d2-forge-affix-btn${cand.selected ? ' d2-forge-affix-btn--selected' : ''}`
            btn.disabled = !cand.canSelect
            btn.dataset['forgeAffixId'] = String(cand.affix.id)
            btn.dataset['forgeAffixPrefix'] = String(isPrefix)

            let badgeHtml = ''
            if (cand.conflictGroup !== null) {
              badgeHtml = `<span class="d2-forge-affix-badge d2-forge-affix-badge--conflict">${escapeHtml(tr('affixGroupConflict', { group: cand.conflictGroup }))}</span>`
            } else if (!cand.eligibleAlvl) {
              badgeHtml = `<span class="d2-forge-affix-badge d2-forge-affix-badge--alvl">${escapeHtml(tr('affixAlvlTooLow', { req: cand.affix.level }))}</span>`
            }

            const dispName = pickLangText(
              l,
              cand.affix.nameZh !== cand.affix.nameEn
                ? `${cand.affix.nameZh} (${cand.affix.nameEn})`
                : cand.affix.nameEn,
              cand.affix.nameEn,
            )
            btn.innerHTML = `<span class="d2-forge-affix-btn__top"><span>${escapeHtml(dispName)}</span>${badgeHtml}</span><span class="d2-forge-affix-btn__meta">lvl ${cand.affix.level} · grp ${cand.affix.group} · ${escapeHtml(cand.affix.summary)}</span>`
            btn.addEventListener('click', () => {
              draft = toggleDraftAffix(draft, isPrefix, cand.affix.id, lastRollMode, nextSeed())
              renderEditor()
              renderPreview()
            })
            list.appendChild(btn)
          }
        }
        box.appendChild(list)
        cols.appendChild(box)
      }
    }

    search.addEventListener('input', () => {
      affixSearch = search.value
      renderCols()
    })
    renderCols()
    card.appendChild(cols)
    return card
  }

  const renderEditor = (): void => {
    if (!doc || !editorColEl) return
    editorColEl.innerHTML = ''
    const l = lang()
    const base = catalog.basesByCode.get(draft.baseCode)

    // 1. Preset Roll Bar (for Unique, Set, Runeword, or Crafted recipe)
    const hasVariableProps =
      draft.props.some((p) => p.rangeMin !== undefined && p.rangeMax !== undefined && p.rangeMin !== p.rangeMax) ||
      draft.setBonusProps.some((g) =>
        g.props.some((p) => p.rangeMin !== undefined && p.rangeMax !== undefined && p.rangeMin !== p.rangeMax),
      ) ||
      base?.kind === 'armor'

    if (draft.mode !== 'custom' || hasVariableProps) {
      const rollCard = doc.createElement('div')
      rollCard.className = 'd2-forge-row'
      const rollModes: Array<{ mode: ForgeRollMode; key: ForgeI18nKey }> = [
        { mode: 'max', key: 'rollMax' },
        { mode: 'min', key: 'rollMin' },
        { mode: 'random', key: 'rollRandom' },
      ]
      for (const rm of rollModes) {
        const b = doc.createElement('button')
        b.type = 'button'
        b.className = `d2-forge-btn d2-forge-btn--sm`
        b.dataset['forgeRoll'] = rm.mode
        b.textContent = tr(rm.key)
        b.addEventListener('click', () => {
          lastRollMode = rm.mode
          draft = rollDraftVariableProps(draft, rm.mode, nextSeed())
          renderEditor()
          renderPreview()
        })
        rollCard.appendChild(b)
      }
      editorColEl.appendChild(rollCard)
    }

    // 2. Base & Quality / Metadata Card
    const metaCard = doc.createElement('div')
    metaCard.className = 'd2-forge-card'
    const metaHead = doc.createElement('div')
    metaHead.className = 'd2-forge-card__head'
    const metaTitle = doc.createElement('h3')
    metaTitle.className = 'd2-forge-card__title'
    metaTitle.textContent =
      draft.mode === 'runeword' ? tr('sectionRunewordBase') : tr('sectionBaseAndMeta')
    metaHead.appendChild(metaTitle)
    if (base) {
      const basePill = doc.createElement('span')
      basePill.className = 'd2-forge-pill'
      basePill.textContent = `${pickLangText(l, base.treePathZh, base.treePathEn)} · ${pickLangText(l, base.nameZh, base.nameEn)} (${base.code})`
      metaHead.appendChild(basePill)
    }
    metaCard.appendChild(metaHead)

    const grid = doc.createElement('div')
    grid.className = 'd2-forge-grid2'

    // Runeword compatible base selector
    if (draft.mode === 'runeword' && draft.runewordId !== undefined) {
      const rw = catalog.runewordsById.get(draft.runewordId)
      if (rw) {
        const fBase = doc.createElement('div')
        fBase.className = 'd2-forge-field'
        fBase.style.gridColumn = '1 / -1'
        const lbl = doc.createElement('span')
        lbl.className = 'd2-forge-field__label'
        lbl.textContent = `${tr('labelBaseItem')} (${rw.validBaseCodes.length})`
        fBase.appendChild(lbl)

        const sel = doc.createElement('select')
        sel.className = 'd2-forge-select'
        sel.dataset['forgeRwBase'] = 'true'
        for (const bc of rw.validBaseCodes) {
          const b = catalog.basesByCode.get(bc)
          if (!b) continue
          const opt = doc.createElement('option')
          opt.value = b.code
          opt.textContent = `${pickLangText(l, b.nameZh, b.nameEn)} [${b.code}] (${tr('socketsN', { n: b.maxSockets })})`
          opt.selected = b.code === draft.baseCode
          sel.appendChild(opt)
        }
        sel.addEventListener('change', () => {
          draft = createPresetRunewordDraft(rw.id, sel.value, lastRollMode, nextSeed())
          renderEditor()
          renderPreview()
        })
        fBase.appendChild(sel)
        grid.appendChild(fBase)
      }
    }

    // Quality selector (Custom mode, non-compact bases)
    if (draft.mode === 'custom' && base && !base.compactSave) {
      const fQual = doc.createElement('div')
      fQual.className = 'd2-forge-field'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = tr('labelQuality')
      fQual.appendChild(lbl)
      const sel = doc.createElement('select')
      sel.className = 'd2-forge-select'
      sel.dataset['forgeQuality'] = 'true'
      const quals: Array<{ val: ItemQuality; key: ForgeI18nKey }> = [
        { val: 1, key: 'qualLow' },
        { val: 2, key: 'qualNormal' },
        { val: 3, key: 'qualSuperior' },
        { val: 4, key: 'qualMagic' },
        { val: 6, key: 'qualRare' },
        { val: 8, key: 'qualCrafted' },
      ]
      for (const q of quals) {
        const opt = doc.createElement('option')
        opt.value = String(q.val)
        opt.textContent = tr(q.key)
        opt.selected = draft.quality === q.val
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => {
        const nextQ = Number(sel.value) as ItemQuality
        let nextDraft: ForgeDraft = {
          ...clearDraftAffixes(draft),
          quality: nextQ,
          craftedRecipeId: nextQ === 8 ? draft.craftedRecipeId : undefined,
        }
        if ((nextQ === 6 || nextQ === 8) && nextDraft.rarePrefixNameIdx === undefined) {
          nextDraft = randomizeDraftRareName(nextDraft, nextSeed())
        }
        draft = nextDraft
        renderEditor()
        renderPreview()
      })
      fQual.appendChild(sel)
      grid.appendChild(fQual)
    }

    // Low quality subtype
    if (draft.mode === 'custom' && draft.quality === 1 && base && !base.compactSave) {
      const fLow = doc.createElement('div')
      fLow.className = 'd2-forge-field'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = tr('labelLowQualityType')
      fLow.appendChild(lbl)
      const sel = doc.createElement('select')
      sel.className = 'd2-forge-select'
      const lowTypes: Array<{ val: 0 | 1 | 2 | 3; key: ForgeI18nKey }> = [
        { val: 0, key: 'lowQualCrude' },
        { val: 1, key: 'lowQualCracked' },
        { val: 2, key: 'lowQualDamaged' },
        { val: 3, key: 'lowQualLow' },
      ]
      for (const lt of lowTypes) {
        const opt = doc.createElement('option')
        opt.value = String(lt.val)
        opt.textContent = tr(lt.key)
        opt.selected = draft.lowQualityType === lt.val
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => {
        draft = { ...draft, lowQualityType: Number(sel.value) as 0 | 1 | 2 | 3 }
        renderPreview()
      })
      fLow.appendChild(sel)
      grid.appendChild(fLow)
    }

    // Crafted Recipe Template (when Custom + Crafted)
    if (draft.mode === 'custom' && draft.quality === 8 && base && !base.compactSave) {
      const fCraft = doc.createElement('div')
      fCraft.className = 'd2-forge-field'
      fCraft.style.gridColumn = '1 / -1'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = tr('sectionCraftedRecipe')
      fCraft.appendChild(lbl)
      const sel = doc.createElement('select')
      sel.className = 'd2-forge-select'
      const noneOpt = doc.createElement('option')
      noneOpt.value = ''
      noneOpt.textContent = tr('craftedNoRecipe')
      noneOpt.selected = !draft.craftedRecipeId
      sel.appendChild(noneOpt)
      for (const rec of catalog.craftedRecipes) {
        const opt = doc.createElement('option')
        opt.value = rec.id
        opt.textContent = pickLangText(l, rec.labelZh, rec.labelEn)
        opt.selected = draft.craftedRecipeId === rec.id
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => {
        draft = applyCraftedRecipe(draft, sel.value || undefined, lastRollMode, nextSeed())
        renderCatalogList()
        renderEditor()
        renderPreview()
      })
      fCraft.appendChild(sel)
      grid.appendChild(fCraft)
    }

    // Item Level (non-compact)
    if (base && !base.compactSave) {
      const fIlvl = doc.createElement('div')
      fIlvl.className = 'd2-forge-field'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = tr('labelIlvl')
      fIlvl.appendChild(lbl)
      const inp = doc.createElement('input')
      inp.type = 'number'
      inp.className = 'd2-forge-input'
      inp.min = '1'
      inp.max = '99'
      inp.value = String(draft.ilvl)
      inp.addEventListener('change', () => {
        const v = Math.max(1, Math.min(99, Math.trunc(Number(inp.value) || 85)))
        draft = { ...draft, ilvl: v }
        renderEditor()
        renderPreview()
      })
      fIlvl.appendChild(inp)
      grid.appendChild(fIlvl)
    }

    // Defense (Armor)
    if (base && base.kind === 'armor' && !base.compactSave) {
      const fDef = doc.createElement('div')
      fDef.className = 'd2-forge-field'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = `${tr('labelDefense')} (${base.minac}–${base.maxac})`
      fDef.appendChild(lbl)
      const inp = doc.createElement('input')
      inp.type = 'number'
      inp.className = 'd2-forge-input'
      inp.min = '1'
      inp.max = '2037'
      inp.value = String(draft.defense ?? base.maxac)
      inp.addEventListener('change', () => {
        const v = Math.max(1, Math.min(2037, Math.trunc(Number(inp.value) || base.maxac)))
        draft = { ...draft, defense: v }
        renderPreview()
      })
      fDef.appendChild(inp)
      grid.appendChild(fDef)
    }

    // Quantity (stackable / tomes)
    if (base && base.stackable && !base.isGold) {
      const fQty = doc.createElement('div')
      fQty.className = 'd2-forge-field'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = `${tr('labelQuantity')} (1–511)`
      fQty.appendChild(lbl)
      const inp = doc.createElement('input')
      inp.type = 'number'
      inp.className = 'd2-forge-input'
      inp.min = '1'
      inp.max = '511'
      inp.value = String(draft.quantity ?? base.maxStack)
      inp.addEventListener('change', () => {
        const v = Math.max(1, Math.min(511, Math.trunc(Number(inp.value) || 1)))
        draft = { ...draft, quantity: v }
        renderPreview()
      })
      fQty.appendChild(inp)
      grid.appendChild(fQty)
    }

    // Gold amount (gld)
    if (base && base.isGold) {
      const fGold = doc.createElement('div')
      fGold.className = 'd2-forge-field'
      fGold.style.gridColumn = '1 / -1'
      const lbl = doc.createElement('span')
      lbl.className = 'd2-forge-field__label'
      lbl.textContent = tr('labelGoldAmount')
      fGold.appendChild(lbl)
      const inp = doc.createElement('input')
      inp.type = 'number'
      inp.className = 'd2-forge-input'
      inp.min = '1'
      inp.max = '2500000'
      inp.value = String(draft.goldAmount ?? 50000)
      inp.addEventListener('change', () => {
        const v = Math.max(1, Math.min(2500000, Math.trunc(Number(inp.value) || 1000)))
        draft = { ...draft, goldAmount: v }
        renderPreview()
      })
      fGold.appendChild(inp)
      grid.appendChild(fGold)
    }

    metaCard.appendChild(grid)

    // Flags row: Identified, Ethereal, Personalize
    if (base && !base.compactSave) {
      const flagRow = doc.createElement('div')
      flagRow.className = 'd2-forge-row'

      if (draft.mode !== 'runeword') {
        const idLbl = doc.createElement('label')
        idLbl.className = 'd2-forge-check'
        const idChk = doc.createElement('input')
        idChk.type = 'checkbox'
        idChk.checked = draft.identified
        idChk.addEventListener('change', () => {
          draft = { ...draft, identified: idChk.checked }
          renderPreview()
        })
        idLbl.appendChild(idChk)
        idLbl.appendChild(doc.createTextNode(tr('labelIdentified')))
        flagRow.appendChild(idLbl)
      }

      if (base.etherealEligible) {
        const ethLbl = doc.createElement('label')
        ethLbl.className = 'd2-forge-check'
        const ethChk = doc.createElement('input')
        ethChk.type = 'checkbox'
        ethChk.checked = draft.ethereal
        ethChk.dataset['forgeEthereal'] = 'true'
        ethChk.addEventListener('change', () => {
          const nextEth = ethChk.checked
          let nextDef = draft.defense
          if (base.kind === 'armor' && nextDef !== undefined) {
            nextDef = nextEth ? Math.floor(nextDef * 1.5) : Math.max(base.minac, Math.ceil(nextDef / 1.5))
          }
          draft = {
            ...draft,
            ethereal: nextEth,
            ...(nextDef !== undefined ? { defense: nextDef } : {}),
          }
          renderEditor()
          renderPreview()
        })
        ethLbl.appendChild(ethChk)
        ethLbl.appendChild(doc.createTextNode(tr('labelEthereal')))
        flagRow.appendChild(ethLbl)
      }

      // Personalize toggle + ASCII input
      const persLbl = doc.createElement('label')
      persLbl.className = 'd2-forge-check'
      const persChk = doc.createElement('input')
      persChk.type = 'checkbox'
      persChk.checked = draft.personalized
      persChk.addEventListener('change', () => {
        draft = {
          ...draft,
          personalized: persChk.checked,
          personalizedName: draft.personalizedName || (persChk.checked ? 'Hero' : ''),
        }
        renderEditor()
        renderPreview()
      })
      persLbl.appendChild(persChk)
      persLbl.appendChild(doc.createTextNode(tr('labelPersonalize')))
      flagRow.appendChild(persLbl)

      if (draft.personalized) {
        const pInp = doc.createElement('input')
        pInp.type = 'text'
        pInp.className = 'd2-forge-input'
        pInp.style.width = '130px'
        pInp.maxLength = 15
        pInp.placeholder = tr('labelPersonalizePlaceholder')
        pInp.value = draft.personalizedName
        pInp.addEventListener('input', () => {
          draft = { ...draft, personalizedName: pInp.value }
          renderPreview()
        })
        flagRow.appendChild(pInp)
      }

      metaCard.appendChild(flagRow)

      // Rare/Crafted Name picker
      if (draft.quality === 6 || draft.quality === 8) {
        const rnRow = doc.createElement('div')
        rnRow.className = 'd2-forge-row'
        const preSel = doc.createElement('select')
        preSel.className = 'd2-forge-select'
        preSel.style.flex = '1 1 110px'
        for (const rp of catalog.rarePrefixes) {
          const opt = doc.createElement('option')
          opt.value = String(rp.index)
          opt.textContent = pickLangText(l, `${rp.nameZh} (${rp.nameEn})`, rp.nameEn)
          opt.selected = rp.index === (draft.rarePrefixNameIdx ?? 0)
          preSel.appendChild(opt)
        }
        preSel.addEventListener('change', () => {
          draft = { ...draft, rarePrefixNameIdx: Number(preSel.value) }
          renderPreview()
        })

        const sufSel = doc.createElement('select')
        sufSel.className = 'd2-forge-select'
        sufSel.style.flex = '1 1 110px'
        for (const rs of catalog.rareSuffixes) {
          const opt = doc.createElement('option')
          opt.value = String(rs.index)
          opt.textContent = pickLangText(l, `${rs.nameZh} (${rs.nameEn})`, rs.nameEn)
          opt.selected = rs.index === (draft.rareSuffixNameIdx ?? 0)
          sufSel.appendChild(opt)
        }
        sufSel.addEventListener('change', () => {
          draft = { ...draft, rareSuffixNameIdx: Number(sufSel.value) }
          renderPreview()
        })

        const rndBtn = doc.createElement('button')
        rndBtn.type = 'button'
        rndBtn.className = 'd2-forge-btn d2-forge-btn--sm'
        rndBtn.textContent = tr('labelRandomRareName')
        rndBtn.addEventListener('click', () => {
          draft = randomizeDraftRareName(draft, nextSeed())
          renderEditor()
          renderPreview()
        })
        rnRow.appendChild(preSel)
        rnRow.appendChild(sufSel)
        rnRow.appendChild(rndBtn)
        metaCard.appendChild(rnRow)
      }

      // AutoMagic selector (when class base supports autoPrefix, e.g. Paladin shields, Amazon weapons)
      if (base.autoPrefix > 0 && draft.mode === 'custom') {
        const matchingAuto = catalog.autoMagics.filter((a) => a.group === base.autoPrefix)
        if (matchingAuto.length > 0) {
          const fAuto = doc.createElement('div')
          fAuto.className = 'd2-forge-field'
          const lbl = doc.createElement('span')
          lbl.className = 'd2-forge-field__label'
          lbl.textContent = tr('labelAutoMagic')
          fAuto.appendChild(lbl)
          const sel = doc.createElement('select')
          sel.className = 'd2-forge-select'
          const none = doc.createElement('option')
          none.value = '0'
          none.textContent = tr('noneOption')
          none.selected = !draft.autoAffixId
          sel.appendChild(none)
          for (const am of matchingAuto) {
            const opt = doc.createElement('option')
            opt.value = String(am.id + 1)
            const summary = am.mods.map((m) => `${m.code} ${m.min}-${m.max}`).join(', ')
            opt.textContent = `${am.name} (lvl ${am.level}: ${summary})`
            opt.selected = draft.autoAffixId === am.id + 1
            sel.appendChild(opt)
          }
          sel.addEventListener('change', () => {
            const nextAutoId = Number(sel.value)
            draft = { ...draft, autoAffixId: nextAutoId > 0 ? nextAutoId : undefined }
            renderPreview()
          })
          fAuto.appendChild(sel)
          metaCard.appendChild(fAuto)
        }
      }
    }

    editorColEl.appendChild(metaCard)

    // 3. Official Affix Library Card (Custom mode + Magic/Rare/Crafted + non-compact)
    if (
      draft.mode === 'custom' &&
      base &&
      !base.compactSave &&
      (draft.quality === 4 || draft.quality === 6 || draft.quality === 8)
    ) {
      editorColEl.appendChild(renderAffixLibraryCard())
    }

    // 4. Main Properties Editor Card
    if (base && base.compactSave) {
      const compactNotice = doc.createElement('div')
      compactNotice.className = 'd2-forge-status d2-forge-status--warn'
      compactNotice.textContent = tr('warningCompactNoMods')
      editorColEl.appendChild(compactNotice)
    } else {
      const propCard = doc.createElement('div')
      propCard.className = 'd2-forge-card'

      const propHead = doc.createElement('div')
      propHead.className = 'd2-forge-card__head'
      const propTitle = doc.createElement('h3')
      propTitle.className = 'd2-forge-card__title'
      propTitle.textContent = `${tr('sectionProps')} (${draft.props.length})`
      propHead.appendChild(propTitle)

      const propBtns = doc.createElement('div')
      propBtns.className = 'd2-forge-row'
      const addBtn = doc.createElement('button')
      addBtn.type = 'button'
      addBtn.className = 'd2-forge-btn d2-forge-btn--sm'
      addBtn.dataset['forgeAddProp'] = 'main'
      addBtn.textContent = tr('addPropBtn')
      addBtn.addEventListener('click', () => {
        if (propPickerOpen && propPickerTarget === 'main') {
          propPickerOpen = false
        } else {
          propPickerOpen = true
          propPickerTarget = 'main'
          propPickerSearch = ''
        }
        renderEditor()
      })
      propBtns.appendChild(addBtn)

      if (draft.props.length > 0) {
        const clearBtn = doc.createElement('button')
        clearBtn.type = 'button'
        clearBtn.className = 'd2-forge-btn d2-forge-btn--sm d2-forge-btn--danger'
        clearBtn.textContent = tr('clearCustomProps')
        clearBtn.addEventListener('click', () => {
          draft = { ...draft, props: [] }
          renderEditor()
          renderPreview()
        })
        propBtns.appendChild(clearBtn)
      }
      propHead.appendChild(propBtns)
      propCard.appendChild(propHead)

      if (propPickerOpen && propPickerTarget === 'main') {
        propCard.appendChild(renderPropPickerPanel('main'))
      }

      if (draft.props.length === 0) {
        const hint = doc.createElement('div')
        hint.className = 'd2-forge-hint'
        hint.textContent = tr('noPropsHint')
        propCard.appendChild(hint)
      } else {
        const list = doc.createElement('div')
        list.className = 'd2-forge-prop-list'
        draft.props.forEach((p, idx) => {
          list.appendChild(
            renderPropRow(
              p,
              (updated) => {
                const next = [...draft.props]
                next[idx] = updated
                draft = { ...draft, props: next }
                renderPreview()
              },
              () => {
                draft = { ...draft, props: draft.props.filter((_, i) => i !== idx) }
                renderEditor()
                renderPreview()
              },
            ),
          )
        })
        propCard.appendChild(list)
      }
      editorColEl.appendChild(propCard)
    }

    // 5. Runeword Base Item Properties sub-card (Superior +15% ED, Paladin Shield res, Staffmods)
    if (draft.mode === 'runeword' && base && !base.compactSave) {
      const baseCard = doc.createElement('div')
      baseCard.className = 'd2-forge-card'
      const head = doc.createElement('div')
      head.className = 'd2-forge-card__head'
      const toggleBtn = doc.createElement('button')
      toggleBtn.type = 'button'
      toggleBtn.className = 'd2-forge-btn d2-forge-btn--sm'
      toggleBtn.style.border = 'none'
      toggleBtn.style.background = 'transparent'
      toggleBtn.style.padding = '0'
      toggleBtn.textContent = `${basePropsExpanded ? '▾' : '▸'} ${tr('sectionBaseProps')} (${draft.baseProps.length})`
      toggleBtn.addEventListener('click', () => {
        basePropsExpanded = !basePropsExpanded
        renderEditor()
      })
      head.appendChild(toggleBtn)

      const rightBtns = doc.createElement('div')
      rightBtns.className = 'd2-forge-row'
      const supBtn = doc.createElement('button')
      supBtn.type = 'button'
      supBtn.className = 'd2-forge-btn d2-forge-btn--sm'
      supBtn.textContent = tr('superiorPreset15Ed')
      supBtn.addEventListener('click', () => {
        const edCode = base.kind === 'armor' ? 'ac%' : 'dmg%'
        const existing = draft.baseProps.filter((p) => p.code !== edCode)
        const edProp = { ...createPropEntryFromSpecCode(edCode), value: 15, min: 15, max: 15 }
        const nextDef =
          base.kind === 'armor'
            ? Math.floor((base.maxac + 1) * (draft.ethereal ? 1.5 : 1))
            : draft.defense
        draft = {
          ...draft,
          quality: 3,
          baseProps: [edProp, ...existing],
          ...(nextDef !== undefined ? { defense: nextDef } : {}),
        }
        basePropsExpanded = true
        renderEditor()
        renderPreview()
      })
      rightBtns.appendChild(supBtn)

      const addBaseBtn = doc.createElement('button')
      addBaseBtn.type = 'button'
      addBaseBtn.className = 'd2-forge-btn d2-forge-btn--sm'
      addBaseBtn.textContent = tr('addBasePropBtn')
      addBaseBtn.addEventListener('click', () => {
        basePropsExpanded = true
        propPickerOpen = !(propPickerOpen && propPickerTarget === 'base')
        propPickerTarget = 'base'
        propPickerSearch = ''
        renderEditor()
      })
      rightBtns.appendChild(addBaseBtn)
      head.appendChild(rightBtns)
      baseCard.appendChild(head)

      if (basePropsExpanded) {
        if (propPickerOpen && propPickerTarget === 'base') {
          baseCard.appendChild(renderPropPickerPanel('base'))
        }
        const list = doc.createElement('div')
        list.className = 'd2-forge-prop-list'
        draft.baseProps.forEach((p, idx) => {
          list.appendChild(
            renderPropRow(
              p,
              (updated) => {
                const next = [...draft.baseProps]
                next[idx] = updated
                draft = { ...draft, baseProps: next }
                renderPreview()
              },
              () => {
                draft = { ...draft, baseProps: draft.baseProps.filter((_, i) => i !== idx) }
                renderEditor()
                renderPreview()
              },
            ),
          )
        })
        baseCard.appendChild(list)
      }
      editorColEl.appendChild(baseCard)
    }

    // 6. Partial Set Item Bonuses (aprops) when in Set mode
    if (draft.mode === 'set' && draft.setBonusProps.length > 0) {
      const setCard = doc.createElement('div')
      setCard.className = 'd2-forge-card'
      const head = doc.createElement('div')
      head.className = 'd2-forge-card__head'
      const toggleBtn = doc.createElement('button')
      toggleBtn.type = 'button'
      toggleBtn.className = 'd2-forge-btn d2-forge-btn--sm'
      toggleBtn.style.border = 'none'
      toggleBtn.style.background = 'transparent'
      toggleBtn.style.padding = '0'
      toggleBtn.style.color = '#67e667'
      const totalAprops = draft.setBonusProps.reduce((acc, g) => acc + g.props.length, 0)
      toggleBtn.textContent = `${setBonusesExpanded ? '▾' : '▸'} ${tr('sectionSetBonuses')} (${totalAprops})`
      toggleBtn.addEventListener('click', () => {
        setBonusesExpanded = !setBonusesExpanded
        renderEditor()
      })
      head.appendChild(toggleBtn)
      setCard.appendChild(head)

      if (setBonusesExpanded) {
        for (let gIdx = 0; gIdx < draft.setBonusProps.length; gIdx++) {
          const grp = draft.setBonusProps[gIdx]!
          const subTitle = doc.createElement('div')
          subTitle.className = 'd2-forge-field__label'
          subTitle.style.color = '#55e055'
          subTitle.textContent = tr('setTierLabel', { n: grp.index + 2 })
          setCard.appendChild(subTitle)

          const list = doc.createElement('div')
          list.className = 'd2-forge-prop-list'
          grp.props.forEach((p, pIdx) => {
            list.appendChild(
              renderPropRow(
                p,
                (updated) => {
                  const nextGroups = draft.setBonusProps.map((g, gi) =>
                    gi !== gIdx
                      ? g
                      : { ...g, props: g.props.map((item, pi) => (pi === pIdx ? updated : item)) },
                  )
                  draft = { ...draft, setBonusProps: nextGroups }
                  renderPreview()
                },
                () => {
                  const nextGroups = draft.setBonusProps
                    .map((g, gi) =>
                      gi !== gIdx ? g : { ...g, props: g.props.filter((_, pi) => pi !== pIdx) },
                    )
                    .filter((g) => g.props.length > 0)
                  draft = { ...draft, setBonusProps: nextGroups }
                  renderEditor()
                  renderPreview()
                },
              ),
            )
          })
          setCard.appendChild(list)
        }
      }
      editorColEl.appendChild(setCard)
    }

    // 7. Sockets & Fillers Card
    if (base && !base.compactSave && base.maxSockets > 0) {
      const sockCard = doc.createElement('div')
      sockCard.className = 'd2-forge-card'
      const head = doc.createElement('div')
      head.className = 'd2-forge-card__head'
      const title = doc.createElement('h3')
      title.className = 'd2-forge-card__title'
      title.textContent = tr('sectionSockets')
      head.appendChild(title)

      if (draft.mode !== 'runeword') {
        const countWrap = doc.createElement('div')
        countWrap.className = 'd2-forge-row'
        const lbl = doc.createElement('span')
        lbl.className = 'd2-forge-field__label'
        lbl.textContent = tr('socketsCountLabel', { max: base.maxSockets })
        countWrap.appendChild(lbl)

        const sel = doc.createElement('select')
        sel.className = 'd2-forge-select'
        sel.style.width = '64px'
        sel.dataset['forgeSockets'] = 'true'
        for (let n = 0; n <= base.maxSockets; n++) {
          const opt = doc.createElement('option')
          opt.value = String(n)
          opt.textContent = String(n)
          opt.selected = draft.totalSockets === n
          sel.appendChild(opt)
        }
        sel.addEventListener('change', () => {
          const n = Number(sel.value)
          const nextFillers: ForgeSocketFiller[] = []
          for (let i = 0; i < n; i++) {
            nextFillers.push(draft.socketFillers[i] ?? { kind: 'empty' })
          }
          draft = { ...draft, totalSockets: n, socketFillers: nextFillers }
          renderEditor()
          renderPreview()
        })
        countWrap.appendChild(sel)
        head.appendChild(countWrap)
      }
      sockCard.appendChild(head)

      if (draft.mode === 'runeword' && draft.runewordId !== undefined) {
        const rw = catalog.runewordsById.get(draft.runewordId)
        if (rw) {
          const info = doc.createElement('div')
          info.className = 'd2-forge-hint'
          info.textContent = tr('socketsLockedRuneword', {
            n: rw.socketCount,
            runes: rw.runeLabel,
          })
          sockCard.appendChild(info)
        }
      } else if (draft.totalSockets > 0) {
        const gridEl = doc.createElement('div')
        gridEl.className = 'd2-forge-socket-grid'
        for (let i = 0; i < draft.totalSockets; i++) {
          const filler = draft.socketFillers[i] ?? { kind: 'empty' }
          const sRow = doc.createElement('div')
          sRow.className = 'd2-forge-socket-row'

          const slotLbl = doc.createElement('span')
          slotLbl.style.color = '#9e8d6a'
          slotLbl.textContent = tr('socketSlotLabel', { n: i + 1 })
          sRow.appendChild(slotLbl)

          const kindSel = doc.createElement('select')
          kindSel.className = 'd2-forge-select'
          const kindOpts: Array<{ k: ForgeSocketFiller['kind']; key: ForgeI18nKey }> = [
            { k: 'empty', key: 'socketTypeEmpty' },
            { k: 'rune', key: 'socketTypeRune' },
            { k: 'gem', key: 'socketTypeGem' },
            { k: 'jewel', key: 'socketTypeJewel' },
          ]
          for (const ko of kindOpts) {
            const opt = doc.createElement('option')
            opt.value = ko.k
            opt.textContent = tr(ko.key)
            opt.selected = filler.kind === ko.k
            kindSel.appendChild(opt)
          }
          kindSel.addEventListener('change', () => {
            const k = kindSel.value as ForgeSocketFiller['kind']
            const nextFillers = [...draft.socketFillers]
            if (k === 'empty') nextFillers[i] = { kind: 'empty' }
            else if (k === 'rune') nextFillers[i] = { kind: 'rune', code: 'r30' } // Ber
            else if (k === 'gem') nextFillers[i] = { kind: 'gem', code: 'gpy' } // Perfect Topaz
            else nextFillers[i] = createJewelFillerFromPreset('ed-ias')
            draft = { ...draft, socketFillers: nextFillers }
            renderEditor()
            renderPreview()
          })
          sRow.appendChild(kindSel)

          if (filler.kind === 'empty') {
            const emp = doc.createElement('span')
            emp.className = 'd2-forge-hint'
            emp.textContent = tr('socketEmpty')
            sRow.appendChild(emp)
          } else if (filler.kind === 'rune') {
            const itemSel = doc.createElement('select')
            itemSel.className = 'd2-forge-select'
            for (const r of catalog.socketRunes) {
              const opt = doc.createElement('option')
              opt.value = r.code
              opt.textContent = `#${r.num} ${pickLangText(l, r.nameZh, r.nameEn)}`
              opt.selected = r.code === filler.code
              itemSel.appendChild(opt)
            }
            itemSel.addEventListener('change', () => {
              const nextFillers = [...draft.socketFillers]
              nextFillers[i] = { kind: 'rune', code: itemSel.value }
              draft = { ...draft, socketFillers: nextFillers }
              renderPreview()
            })
            sRow.appendChild(itemSel)
          } else if (filler.kind === 'gem') {
            const itemSel = doc.createElement('select')
            itemSel.className = 'd2-forge-select'
            for (const g of catalog.socketGems) {
              const opt = doc.createElement('option')
              opt.value = g.code
              opt.textContent = pickLangText(l, g.nameZh, g.nameEn)
              opt.selected = g.code === filler.code
              itemSel.appendChild(opt)
            }
            itemSel.addEventListener('change', () => {
              const nextFillers = [...draft.socketFillers]
              nextFillers[i] = { kind: 'gem', code: itemSel.value }
              draft = { ...draft, socketFillers: nextFillers }
              renderPreview()
            })
            sRow.appendChild(itemSel)
          } else {
            const jSel = doc.createElement('select')
            jSel.className = 'd2-forge-select'
            for (const jp of catalog.jewelPresets) {
              const opt = doc.createElement('option')
              opt.value = jp.id
              opt.textContent = tr(jp.labelKey)
              opt.selected = jp.id === filler.presetId
              jSel.appendChild(opt)
            }
            jSel.addEventListener('change', () => {
              const nextFillers = [...draft.socketFillers]
              nextFillers[i] = createJewelFillerFromPreset(jSel.value)
              draft = { ...draft, socketFillers: nextFillers }
              renderPreview()
            })
            sRow.appendChild(jSel)
          }

          gridEl.appendChild(sRow)
        }
        sockCard.appendChild(gridEl)
      }
      editorColEl.appendChild(sockCard)
    }
  }

  const renderTooltipBox = (compiled: CompiledForgeResult): HTMLElement => {
    const box = doc!.createElement('div')
    box.className = 'd2-forge-tooltip'
    box.dataset['forgeTooltip'] = 'true'
    const l = lang()
    const isEn = l === 'en'

    if (!compiled.ok || !compiled.previewUiItem) {
      const err = doc!.createElement('div')
      err.className = 'd2-forge-tooltip__line--red'
      err.textContent = compiled.error ?? 'Preview unavailable'
      box.appendChild(err)
      return box
    }

    const ui = compiled.previewUiItem
    const rawItem = ui.rawItem as Item | undefined
    const formatted = rawItem
      ? formatItemTooltip(
          { ...rawItem, charLevel: getPlayerLevel() } as Item,
          isEn ? 'en' : 'zh',
          { showItemStatRanges: false },
        )
      : null

    const addLine = (text: string, cls: string): void => {
      if (!text) return
      const d = doc!.createElement('div')
      d.className = cls
      d.textContent = text
      box.appendChild(d)
    }

    const titleColor = formatted?.qualityColor ?? '#f4f1ea'
    const titleEl = doc!.createElement('div')
    titleEl.className = 'd2-forge-tooltip__title'
    titleEl.style.color = titleColor
    const displayTitle = formatted?.title ?? (isEn ? ui.nameEn : ui.name)
    titleEl.textContent =
      draft.personalized && draft.personalizedName.trim()
        ? `${draft.personalizedName.trim()}'s ${displayTitle}`
        : displayTitle
    box.appendChild(titleEl)

    if (formatted?.subTitle && formatted.subTitle !== formatted.title) {
      const subEl = doc!.createElement('div')
      subEl.className = 'd2-forge-tooltip__sub'
      subEl.style.color = titleColor
      subEl.textContent = formatted.subTitle
      box.appendChild(subEl)
    }

    if (formatted?.runewordRunes) {
      addLine(formatted.runewordRunes, 'd2-forge-tooltip__runes')
    }

    if (formatted?.defense !== undefined && formatted.defense > 0) {
      addLine(
        `${isEn ? 'Defense' : '防御'}: ${formatted.defense}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (formatted?.oneHandDamage) {
      addLine(
        `${isEn ? 'One-Hand Damage' : '单手伤害'}: ${formatted.oneHandDamage.min} ${isEn ? 'to' : '到'} ${formatted.oneHandDamage.max}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (formatted?.twoHandDamage) {
      addLine(
        `${isEn ? 'Two-Hand Damage' : '双手伤害'}: ${formatted.twoHandDamage.min} ${isEn ? 'to' : '到'} ${formatted.twoHandDamage.max}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (formatted?.throwDamage) {
      addLine(
        `${isEn ? 'Throw Damage' : '投掷伤害'}: ${formatted.throwDamage.min} ${isEn ? 'to' : '到'} ${formatted.throwDamage.max}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (formatted?.durability && formatted.durability.max > 0) {
      addLine(
        isEn
          ? `Durability: ${formatted.durability.current} of ${formatted.durability.max}`
          : `耐久度: ${formatted.durability.current} 之 ${formatted.durability.max}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (ui.quantity !== undefined && ui.quantity > 1 && compiled.decodedItem?.compact !== true) {
      addLine(
        `${isEn ? 'Quantity' : '数量'}: ${ui.quantity}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (compiled.decodedItem?.goldAmount !== undefined) {
      addLine(
        `${compiled.decodedItem.goldAmount.toLocaleString()} ${isEn ? 'Gold' : '金币'}`,
        'd2-forge-tooltip__line--gold',
      )
    }
    if (formatted?.reqDex && formatted.reqDex > 0) {
      addLine(
        `${isEn ? 'Required Dexterity' : '需要敏捷'}: ${formatted.reqDex}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (formatted?.reqStr && formatted.reqStr > 0) {
      addLine(
        `${isEn ? 'Required Strength' : '需要力量'}: ${formatted.reqStr}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (draft.identified && formatted?.reqLevel && formatted.reqLevel > 1) {
      addLine(
        `${isEn ? 'Required Level' : '需要等级'}: ${formatted.reqLevel}`,
        'd2-forge-tooltip__line--white',
      )
    }
    if (formatted?.speedText) {
      addLine(formatted.speedText, 'd2-forge-tooltip__line--white')
    }
    if (!compiled.decodedItem?.compact) {
      addLine(
        `${isEn ? 'Item Level' : '物品等级'}: ${draft.ilvl}`,
        'd2-forge-tooltip__line--gray',
      )
    }

    if (!draft.identified && draft.mode !== 'runeword' && !compiled.decodedItem?.compact) {
      addLine(tr('unidentifiedBanner'), 'd2-forge-tooltip__line--red')
    } else if (formatted) {
      for (const line of formatted.lines) {
        const c = line.color ?? 'blue'
        const cls =
          c === 'green'
            ? 'd2-forge-tooltip__line--green'
            : c === 'gold'
              ? 'd2-forge-tooltip__line--gold'
              : c === 'red'
                ? 'd2-forge-tooltip__line--red'
                : c === 'gray'
                  ? 'd2-forge-tooltip__line--gray'
                  : c === 'white'
                    ? 'd2-forge-tooltip__line--white'
                    : c === 'orange'
                      ? 'd2-forge-tooltip__line--orange'
                      : c === 'yellow'
                        ? 'd2-forge-tooltip__line--yellow'
                        : 'd2-forge-tooltip__line--blue'
        addLine(line.text, cls)
      }
      if (formatted.setName) {
        const spacer = doc!.createElement('div')
        spacer.style.height = '4px'
        box.appendChild(spacer)
        addLine(formatted.setName, 'd2-forge-tooltip__line--gold')
        if (formatted.setPieces) {
          for (const piece of formatted.setPieces) {
            addLine(piece, 'd2-forge-tooltip__line--green')
          }
        }
      }
    }

    return box
  }

  const pushRecentForge = (label: string, snapshotDraft: ForgeDraft): void => {
    const existingIdx = recentForges.findIndex((r) => r.label === label)
    if (existingIdx !== -1) recentForges.splice(existingIdx, 1)
    recentForges.unshift({ label, draft: snapshotDraft })
    if (recentForges.length > MAX_RECENT_FORGES) {
      recentForges.length = MAX_RECENT_FORGES
    }
  }

  const handleDropCurrent = async (): Promise<void> => {
    if (!ctx.localItemDrop.isSinglePlayerInGame()) {
      ctx.notify.show({
        title: tr('toastSpOnlyTitle'),
        detail: tr('toastSpOnlyDetail'),
        color: 'red',
      })
      return
    }
    const compiled = compileForgeDraft(draft, { playerLevel: getPlayerLevel() })
    if (!compiled.ok) {
      ctx.notify.show({
        title: tr('toastDropFailedTitle'),
        detail: compiled.error ?? 'Validation error',
        color: 'red',
      })
      return
    }
    const count = Math.max(1, Math.min(10, Math.trunc(draft.dropCount || 1)))
    try {
      for (let i = 0; i < count; i++) {
        if (ctx.localItemDrop.spawnGroundItemAsync) {
          await ctx.localItemDrop.spawnGroundItemAsync(compiled.itemData)
        } else {
          ctx.localItemDrop.spawnGroundItem(compiled.itemData)
        }
      }
      const l = lang()
      const rawItem = compiled.previewUiItem?.rawItem as Item | undefined
      const formattedTitle = rawItem
        ? formatItemTooltip(
            { ...rawItem, charLevel: getPlayerLevel() } as Item,
            l === 'en' ? 'en' : 'zh',
            { showItemStatRanges: false },
          ).title
        : undefined
      const displayName =
        formattedTitle ||
        (compiled.previewUiItem
          ? l === 'en'
            ? compiled.previewUiItem.nameEn
            : compiled.previewUiItem.name
          : draft.baseCode)
      pushRecentForge(displayName, draft)
      ctx.notify.show({
        title: tr('toastDroppedTitle'),
        detail: tr('toastDroppedDetail', { name: displayName, count }),
        color: qualityToToastColor(draft.quality, draft.mode === 'runeword'),
      })
      renderPreview()
    } catch (err) {
      ctx.notify.show({
        title: tr('toastDropFailedTitle'),
        detail: err instanceof Error ? err.message : String(err),
        color: 'red',
      })
    }
  }

  const handleDropFullSet = async (): Promise<void> => {
    if (!ctx.localItemDrop.isSinglePlayerInGame()) {
      ctx.notify.show({
        title: tr('toastSpOnlyTitle'),
        detail: tr('toastSpOnlyDetail'),
        color: 'red',
      })
      return
    }
    if (draft.setItemId === undefined) return
    const si = catalog.setItemsById.get(draft.setItemId)
    if (!si) return
    const setDrafts = createFullSetDrafts(si.setIndex, lastRollMode, nextSeed())
    if (setDrafts.length === 0) return
    try {
      let dropped = 0
      for (const pieceDraft of setDrafts) {
        const compiled = compileForgeDraft(pieceDraft, { playerLevel: getPlayerLevel() })
        if (compiled.ok) {
          if (ctx.localItemDrop.spawnGroundItemAsync) {
            await ctx.localItemDrop.spawnGroundItemAsync(compiled.itemData)
          } else {
            ctx.localItemDrop.spawnGroundItem(compiled.itemData)
          }
          dropped++
        }
      }
      ctx.notify.show({
        title: tr('toastDroppedSetTitle'),
        detail: tr('toastDroppedSetDetail', {
          setName: pickLangText(lang(), si.setNameZh, si.setNameEn),
          count: dropped,
        }),
        color: 'green',
      })
    } catch (err) {
      ctx.notify.show({
        title: tr('toastDropFailedTitle'),
        detail: err instanceof Error ? err.message : String(err),
        color: 'red',
      })
    }
  }

  const renderPreview = (): void => {
    if (!doc || !previewColEl) return
    previewColEl.innerHTML = ''
    const compiled = compileForgeDraft(draft, { playerLevel: getPlayerLevel() })
    const inSpGame = ctx.localItemDrop.isSinglePlayerInGame()

    const previewHead = doc.createElement('div')
    previewHead.className = 'd2-forge-card__title'
    previewHead.textContent = tr('sectionPreview')
    previewColEl.appendChild(previewHead)

    previewColEl.appendChild(renderTooltipBox(compiled))

    // Bitstream validation status
    const statusEl = doc.createElement('div')
    statusEl.className = `d2-forge-status ${compiled.ok ? 'd2-forge-status--ok' : 'd2-forge-status--err'}`
    statusEl.dataset['forgeValidation'] = compiled.ok ? 'ok' : 'error'
    statusEl.textContent = compiled.ok
      ? tr('bitstreamOk', { bytes: compiled.bitstreamBytes.byteLength })
      : tr('bitstreamError', { msg: compiled.error ?? 'Unknown error' })
    previewColEl.appendChild(statusEl)

    for (const w of compiled.warnings) {
      const warnEl = doc.createElement('div')
      warnEl.className = 'd2-forge-status d2-forge-status--warn'
      if (w === 'clamped') warnEl.textContent = tr('warningClamped')
      else if (w === 'compactNoMods') warnEl.textContent = tr('warningCompactNoMods')
      else if (w === 'runewordBaseMismatch') warnEl.textContent = tr('warningRunewordBaseMismatch')
      else warnEl.textContent = w
      previewColEl.appendChild(warnEl)
    }

    if (!inSpGame) {
      const warnEl = doc.createElement('div')
      warnEl.className = 'd2-forge-status d2-forge-status--warn'
      warnEl.textContent = tr('notInSpGameHint')
      previewColEl.appendChild(warnEl)
    }

    // Drop count + Drop CTA
    const dropRow = doc.createElement('div')
    dropRow.className = 'd2-forge-row'
    dropRow.style.justifyContent = 'space-between'
    const cntLbl = doc.createElement('span')
    cntLbl.className = 'd2-forge-field__label'
    cntLbl.textContent = tr('dropCountLabel')
    dropRow.appendChild(cntLbl)

    const cntInp = doc.createElement('input')
    cntInp.type = 'number'
    cntInp.className = 'd2-forge-input d2-forge-input--num'
    cntInp.min = '1'
    cntInp.max = '10'
    cntInp.value = String(draft.dropCount)
    cntInp.dataset['forgeDropCount'] = 'true'
    cntInp.addEventListener('change', () => {
      const n = Math.max(1, Math.min(10, Math.trunc(Number(cntInp.value) || 1)))
      draft = { ...draft, dropCount: n }
      dropBtn.textContent = n > 1 ? tr('dropCountBtn', { count: n }) : tr('dropBtn')
    })
    dropRow.appendChild(cntInp)
    previewColEl.appendChild(dropRow)

    const dropBtn = doc.createElement('button')
    dropBtn.type = 'button'
    dropBtn.className = 'd2-forge-btn d2-forge-btn--primary'
    dropBtn.dataset['forgeDropBtn'] = 'true'
    dropBtn.disabled = !inSpGame || !compiled.ok
    dropBtn.textContent =
      draft.dropCount > 1 ? tr('dropCountBtn', { count: draft.dropCount }) : tr('dropBtn')
    dropBtn.addEventListener('click', handleDropCurrent)
    previewColEl.appendChild(dropBtn)

    if (draft.mode === 'set' && draft.setItemId !== undefined) {
      const si = catalog.setItemsById.get(draft.setItemId)
      const setDef = si
        ? catalog.sets.find((s) => s.index.toLowerCase() === si.setIndex.toLowerCase())
        : undefined
      if (setDef && setDef.items.length > 1) {
        const setBtn = doc.createElement('button')
        setBtn.type = 'button'
        setBtn.className = 'd2-forge-btn d2-forge-btn--set'
        setBtn.dataset['forgeDropFullSetBtn'] = 'true'
        setBtn.disabled = !inSpGame
        setBtn.textContent = tr('dropFullSetBtn', { count: setDef.items.length })
        setBtn.addEventListener('click', handleDropFullSet)
        previewColEl.appendChild(setBtn)
      }
    }

    // Recent Forges history chips
    if (recentForges.length > 0) {
      const recHead = doc.createElement('div')
      recHead.className = 'd2-forge-field__label'
      recHead.style.marginTop = '4px'
      recHead.textContent = tr('sectionRecent')
      previewColEl.appendChild(recHead)

      const recWrap = doc.createElement('div')
      recWrap.className = 'd2-forge-recent'
      for (const rec of recentForges) {
        const chip = doc.createElement('button')
        chip.type = 'button'
        chip.className = 'd2-forge-recent__chip'
        chip.textContent = rec.label
        chip.addEventListener('click', () => {
          draft = rec.draft
          renderAllModal()
        })
        recWrap.appendChild(chip)
      }
      previewColEl.appendChild(recWrap)
    }
  }

  const renderAllModal = (): void => {
    renderHeader()
    renderCatalogControls()
    renderCatalogList()
    renderEditor()
    renderPreview()
  }

  const open = (): void => {
    if (destroyed) return
    if (!ctx.localItemDrop.isSinglePlayerMode()) {
      ctx.notify.show({
        title: tr('toastSpOnlyTitle'),
        detail: tr('toastSpOnlyDetail'),
        color: 'red',
      })
      return
    }
    mountDom()
    if (!overlayEl) return
    ctx.localItemDrop.closeOtherModals()
    isOpenState = true
    renderAllModal()
    openModalDomOverlay(overlayEl)
  }

  const close = (): void => {
    if (!isOpenState && !overlayEl) return
    isOpenState = false
    if (overlayEl) {
      closeModalDomOverlay(overlayEl)
    }
  }

  const syncVisibility = (): void => {
    if (destroyed) return
    if (!ctx.localItemDrop.isSinglePlayerMode() && isOpenState) {
      close()
    }
    if (ctx.localItemDrop.isSinglePlayerInGame()) {
      mountDom()
    }
    renderFab()
    if (isOpenState) {
      renderAllModal()
    }
  }

  const unregModalOwner = ctx.localItemDrop.registerModalOwner({
    element: () => overlayEl,
    isOpen: () => isOpenState,
    close,
  })

  const destroy = (): void => {
    if (destroyed) return
    destroyed = true
    close()
    unregModalOwner()
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', handleGlobalKeydown, true)
    }
    if (overlayEl && overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl)
    }
    overlayEl = null
    if (fabEl && fabEl.parentNode) {
      fabEl.parentNode.removeChild(fabEl)
    }
    fabEl = null
    removeItemForgeStyles(doc)
  }

  // Initial sync
  syncVisibility()

  return {
    open,
    close,
    isOpen: () => isOpenState,
    syncVisibility,
    destroy,
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
