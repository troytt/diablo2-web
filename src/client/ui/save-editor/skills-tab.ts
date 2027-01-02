import {
  autoFillSkillPrerequisites,
  computeExpectedPointBudgets113c,
  D2S_STANDARD_SKILL_CAP_113C,
  D2S_UNLOCKED_SKILL_CAP,
  getDraftSkillCap,
  getEditorClassSkillTabs,
  resetDraftSkills,
  setAllSkillsLevel,
  setSkillTabLevel,
  type D2sEditorDraft,
} from '../../session/single-player-d2s-editor.ts'
import type { SaveEditorTabContext } from './save-editor-types.ts'

export function renderSkillsTab(ctx: SaveEditorTabContext, container: HTMLElement, d: D2sEditorDraft): void {
  const { doc, state, t, markDirty, renderModal } = ctx
  const skillTabs = getEditorClassSkillTabs(d.classCode)
  const cap = getDraftSkillCap(d)
  const budgets = computeExpectedPointBudgets113c(d)

  // Toolbar
  const bar = doc.createElement('div')
  bar.className = 'd2-sp-edit__toolbar'

  const addAction = (id: string, label: string, onClick: () => void, cls = ''): void => {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${cls ? ` ${cls}` : ''}`
    btn.dataset['spEditSkillAction'] = id
    btn.textContent = label
    btn.addEventListener('click', () => {
      onClick()
      state.dirty = true
      renderModal()
    })
    bar.appendChild(btn)
  }

  addAction('reset', t('一键洗点 (清零并返还)', 'Reset All & Refund'), () => {
    resetDraftSkills(d, true)
  })
  addAction('prereqs', t('自动补齐前置技能 (1级)', 'Auto-Fill Prereqs (Lv.1)'), () => {
    autoFillSkillPrerequisites(d)
  })
  addAction('max_tab', t(`本系全满 ${cap} 级`, `Max Current Tab (${cap})`), () => {
    setSkillTabLevel(d, state.activeSkillTab, cap)
  })
  addAction('max_all', t(`全技能满 ${cap} 级`, `Max All 30 Skills (${cap})`), () => {
    setAllSkillsLevel(d, cap)
  })

  // Unlock cap toggle (20 vs 99)
  const capLbl = doc.createElement('label')
  capLbl.className = 'd2-sp-edit__check'
  capLbl.style.marginLeft = 'auto'
  const capCb = doc.createElement('input')
  capCb.type = 'checkbox'
  capCb.dataset['spEditSkillUnlockCap'] = 'true'
  capCb.checked = d.allowUnlockedSkillCap
  capCb.addEventListener('change', () => {
    d.allowUnlockedSkillCap = capCb.checked
    if (!d.allowUnlockedSkillCap) {
      for (let i = 0; i < 30; i++) {
        if (d.skillLevels[i]! > D2S_STANDARD_SKILL_CAP_113C) {
          d.skillLevels[i] = D2S_STANDARD_SKILL_CAP_113C
        }
      }
    }
    state.dirty = true
    renderModal()
  })
  capLbl.append(
    capCb,
    doc.createTextNode(
      t(`突破 20 级上限 (最高 ${D2S_UNLOCKED_SKILL_CAP})`, `Unlock Cap (max ${D2S_UNLOCKED_SKILL_CAP})`),
    ),
  )
  bar.appendChild(capLbl)
  container.appendChild(bar)

  // Sub-tabs for the 3 class skill trees + live spent readout
  const subRow = doc.createElement('div')
  subRow.className = 'd2-sp-edit__banner'
  const subTabs = doc.createElement('div')
  subTabs.className = 'd2-sp-edit__subtabs'

  for (const st of skillTabs) {
    let tabSum = 0
    for (const slot of st.skills) {
      tabSum += d.skillLevels[slot.slotIndex] ?? 0
    }
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${state.activeSkillTab === st.tabIndex ? ' d2-sp-edit__btn--active' : ''}`
    btn.dataset['spEditSkillTab'] = String(st.tabIndex)
    btn.textContent = `${t(st.labelZh, st.labelEn)} (${tabSum})`
    btn.addEventListener('click', () => {
      state.activeSkillTab = st.tabIndex
      renderModal()
    })
    subTabs.appendChild(btn)
  }

  const summary = doc.createElement('span')
  summary.style.fontSize = '11.5px'
  summary.style.color = '#d9c496'
  summary.textContent = t(
    `已投技能点：${budgets.spentSkillPoints} · 未分配技能点：${d.skillPts}`,
    `Spent: ${budgets.spentSkillPoints} · Unspent: ${d.skillPts}`,
  )
  subRow.append(subTabs, summary)
  container.appendChild(subRow)

  // Authentic 6-row x 3-col skill tree grid for activeSkillTab
  const activeGroup = skillTabs[state.activeSkillTab]!
  const byPos = new Map<string, (typeof activeGroup.skills)[number]>()
  for (const s of activeGroup.skills) {
    byPos.set(`${s.row}:${s.col}`, s)
  }

  const grid = doc.createElement('div')
  grid.className = 'd2-sp-edit__skill-grid'

  for (let row = 1; row <= 6; row++) {
    for (let col = 1; col <= 3; col++) {
      const slot = byPos.get(`${row}:${col}`)
      const cell = doc.createElement('div')
      if (!slot) {
        cell.className = 'd2-sp-edit__skill-cell d2-sp-edit__skill-cell--empty'
        grid.appendChild(cell)
        continue
      }

      const curLv = d.skillLevels[slot.slotIndex] ?? 0
      cell.className = `d2-sp-edit__skill-cell${curLv > 0 ? ' d2-sp-edit__skill-cell--active' : ''}`

      const top = doc.createElement('div')
      top.className = 'd2-sp-edit__skill-top'
      const nameEl = doc.createElement('div')
      nameEl.className = 'd2-sp-edit__skill-name'
      nameEl.textContent = t(slot.nameZh, slot.nameEn)
      const reqEl = doc.createElement('span')
      reqEl.className = 'd2-sp-edit__skill-req'
      reqEl.textContent = `Lv.${slot.reqlevel}`
      top.append(nameEl, reqEl)

      const ctrl = doc.createElement('div')
      ctrl.className = 'd2-sp-edit__skill-ctrl'

      const minusBtn = doc.createElement('button')
      minusBtn.type = 'button'
      minusBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      minusBtn.textContent = '−'
      minusBtn.disabled = curLv <= 0
      minusBtn.addEventListener('click', () => {
        d.skillLevels[slot.slotIndex] = Math.max(0, (d.skillLevels[slot.slotIndex] ?? 0) - 1)
        state.dirty = true
        renderModal()
      })

      const inp = doc.createElement('input')
      inp.type = 'number'
      inp.className = 'd2-sp-edit__input d2-sp-edit__skill-input'
      inp.dataset['spEditSkillSlot'] = String(slot.slotIndex)
      inp.min = '0'
      inp.max = String(cap)
      inp.value = String(curLv)
      inp.addEventListener('input', () => {
        const parsed = Number(inp.value)
        if (!Number.isFinite(parsed)) return
        d.skillLevels[slot.slotIndex] = Math.max(0, Math.min(cap, Math.trunc(parsed)))
        markDirty()
      })
      inp.addEventListener('change', () => {
        const parsed = Number(inp.value)
        const clamped = Number.isFinite(parsed)
          ? Math.max(0, Math.min(cap, Math.trunc(parsed)))
          : 0
        d.skillLevels[slot.slotIndex] = clamped
        state.dirty = true
        renderModal()
      })

      const plusBtn = doc.createElement('button')
      plusBtn.type = 'button'
      plusBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      plusBtn.textContent = '+'
      plusBtn.disabled = curLv >= cap
      plusBtn.addEventListener('click', () => {
        d.skillLevels[slot.slotIndex] = Math.min(cap, (d.skillLevels[slot.slotIndex] ?? 0) + 1)
        state.dirty = true
        renderModal()
      })

      const maxBtn = doc.createElement('button')
      maxBtn.type = 'button'
      maxBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
      maxBtn.textContent = String(cap)
      maxBtn.addEventListener('click', () => {
        d.skillLevels[slot.slotIndex] = curLv === cap ? 0 : cap
        state.dirty = true
        renderModal()
      })

      ctrl.append(minusBtn, inp, plusBtn, maxBtn)
      cell.append(top, ctrl)
      grid.appendChild(cell)
    }
  }
  container.appendChild(grid)

}
