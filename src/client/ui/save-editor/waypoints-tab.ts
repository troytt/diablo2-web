import {
  ACT_LABELS_113C,
  applyWaypointScopePreset,
  countUnlockedWaypoints,
  DIFFICULTY_LABELS_113C,
  EDITOR_WAYPOINTS_BY_ACT_113C,
  setActWaypoints,
  type D2sEditorDraft,
  type WaypointScopePreset,
} from '../../session/single-player-d2s-editor.ts'
import type { SaveEditorTabContext } from './save-editor-types.ts'

export function renderWaypointsTab(ctx: SaveEditorTabContext, container: HTMLElement, d: D2sEditorDraft): void {
  const { doc, state, t, pick, renderModal } = ctx
  // Difficulty tabs
  const diffBar = doc.createElement('div')
  diffBar.className = 'd2-sp-edit__banner'
  const diffTabs = doc.createElement('div')
  diffTabs.className = 'd2-sp-edit__subtabs'
  for (const di of [0, 1, 2] as const) {
    const cnt = countUnlockedWaypoints(d, di)
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${state.activeWaypointDiff === di ? ' d2-sp-edit__btn--active' : ''}`
    btn.dataset['spEditWpDiff'] = String(di)
    btn.textContent = `${pick(DIFFICULTY_LABELS_113C[di])} (${cnt}/39)`
    btn.addEventListener('click', () => {
      state.activeWaypointDiff = di
      renderModal()
    })
    diffTabs.appendChild(btn)
  }
  const wpNote = doc.createElement('span')
  wpNote.style.fontSize = '11.5px'
  wpNote.style.color = '#a99b82'
  wpNote.textContent = t(
    '注：按 1.13c 原版规则，罗格营地 (#0) 始终点亮',
    'Note: Rogue Encampment (#0) is always unlocked per 1.13c',
  )
  diffBar.append(diffTabs, wpNote)
  container.appendChild(diffBar)

  // Scope preset toolbar
  const scopeBar = doc.createElement('div')
  scopeBar.className = 'd2-sp-edit__toolbar'
  const scopeLbl = doc.createElement('span')
  scopeLbl.className = 'd2-sp-edit__toolbar-label'
  scopeLbl.textContent = t('点亮范围预设：', 'Unlock Scope:')
  scopeBar.appendChild(scopeLbl)

  const presets: ReadonlyArray<{ readonly id: WaypointScopePreset; readonly label: string }> = [
    { id: 'reset', label: t('仅罗格营地', 'Reset (A1 Town)') },
    { id: 'towns', label: t('仅五幕城镇 (5)', 'Towns Only (5)') },
    { id: 'act1', label: t('至第 1 幕 (9)', 'Up to Act 1 (9)') },
    { id: 'act2', label: t('至第 2 幕 (18)', 'Up to Act 2 (18)') },
    { id: 'act3', label: t('至第 3 幕 (27)', 'Up to Act 3 (27)') },
    { id: 'act4', label: t('至第 4 幕 (30)', 'Up to Act 4 (30)') },
    { id: 'all_diff', label: t('本难度全开 (39)', 'All in Difficulty (39)') },
    { id: 'all_3_diffs', label: t('三难度全开 (117)', 'All 3 Difficulties (117)') },
  ]
  for (const p of presets) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    btn.dataset['spEditWpPreset'] = p.id
    btn.textContent = p.label
    btn.addEventListener('click', () => {
      applyWaypointScopePreset(d, state.activeWaypointDiff, p.id)
      state.dirty = true
      renderModal()
    })
    scopeBar.appendChild(btn)
  }
  container.appendChild(scopeBar)

  // 5-Act cards
  const actGrid = doc.createElement('div')
  actGrid.className = 'd2-sp-edit__grid-2'
  const wpFlags = d.waypoints[state.activeWaypointDiff]

  for (const act of [1, 2, 3, 4, 5] as const) {
    const wps = EDITOR_WAYPOINTS_BY_ACT_113C[act]
    const actUnlockedCount = wps.filter((w) => wpFlags[w.waypointId]).length

    const card = doc.createElement('div')
    card.className = 'd2-sp-edit__card'
    const head = doc.createElement('div')
    head.className = 'd2-sp-edit__card-head'
    const hTitle = doc.createElement('h4')
    hTitle.className = 'd2-sp-edit__card-title'
    hTitle.textContent = `${pick(ACT_LABELS_113C[act - 1]!)} (${actUnlockedCount}/${wps.length})`

    const actBtns = doc.createElement('div')
    actBtns.className = 'd2-sp-edit__subtabs'
    const allBtn = doc.createElement('button')
    allBtn.type = 'button'
    allBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    allBtn.dataset['spEditWpActToggle'] = `${act}:on`
    allBtn.textContent = t('全选', 'All')
    allBtn.addEventListener('click', () => {
      setActWaypoints(d, state.activeWaypointDiff, act, true)
      state.dirty = true
      renderModal()
    })
    const noneBtn = doc.createElement('button')
    noneBtn.type = 'button'
    noneBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    noneBtn.dataset['spEditWpActToggle'] = `${act}:off`
    noneBtn.textContent = t('清空', 'None')
    noneBtn.addEventListener('click', () => {
      setActWaypoints(d, state.activeWaypointDiff, act, false)
      state.dirty = true
      renderModal()
    })
    actBtns.append(allBtn, noneBtn)
    head.append(hTitle, actBtns)
    card.appendChild(head)

    const list = doc.createElement('div')
    list.className = 'd2-sp-edit__wp-list'
    for (const wp of wps) {
      const isTownZero = wp.waypointId === 0
      const item = doc.createElement('label')
      item.className = `d2-sp-edit__wp-item${isTownZero ? ' d2-sp-edit__wp-item--locked' : ''}`
      const left = doc.createElement('span')
      left.className = 'd2-sp-edit__check'
      const cb = doc.createElement('input')
      cb.type = 'checkbox'
      cb.dataset['spEditWpIdx'] = String(wp.waypointId)
      cb.checked = isTownZero ? true : Boolean(wpFlags[wp.waypointId])
      cb.disabled = isTownZero
      cb.addEventListener('change', () => {
        wpFlags[wp.waypointId] = cb.checked
        state.dirty = true
        renderModal()
      })
      left.append(cb, doc.createTextNode(t(wp.nameZh, wp.nameEn)))

      const areaTag = doc.createElement('span')
      areaTag.className = 'd2-sp-edit__field-hint'
      areaTag.textContent = `#${wp.waypointId} · Area ${wp.levelId}`
      item.append(left, areaTag)
      list.appendChild(item)
    }
    card.appendChild(list)
    actGrid.appendChild(card)
  }

  container.appendChild(actGrid)

}
