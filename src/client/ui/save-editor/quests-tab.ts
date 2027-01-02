import {
  ACT_LABELS_113C,
  applyQuestStage,
  applyStoryProgressPreset,
  countCompletedQuests,
  DIFFICULTY_LABELS_113C,
  getAkaraRespecState,
  getCowKingKilled,
  QUEST_EDITOR_BY_ACT_113C,
  resolveQuestStageId113c,
  setAkaraRespecState,
  setCowKingKilled,
  type AkaraRespecState,
  type D2sEditorDraft,
  type StoryProgressPreset,
} from '../../session/single-player-d2s-editor.ts'
import type { SaveEditorTabContext } from './save-editor-types.ts'

export function renderQuestsTab(ctx: SaveEditorTabContext, container: HTMLElement, d: D2sEditorDraft): void {
  const { doc, state, t, pick, renderModal } = ctx
  // Difficulty tabs
  const diffBar = doc.createElement('div')
  diffBar.className = 'd2-sp-edit__banner'
  const diffTabs = doc.createElement('div')
  diffTabs.className = 'd2-sp-edit__subtabs'
  for (const di of [0, 1, 2] as const) {
    const done = countCompletedQuests(d, di)
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${state.activeQuestDiff === di ? ' d2-sp-edit__btn--active' : ''}`
    btn.dataset['spEditQuestDiff'] = String(di)
    btn.textContent = `${pick(DIFFICULTY_LABELS_113C[di])} (${done}/27)`
    btn.addEventListener('click', () => {
      state.activeQuestDiff = di
      renderModal()
    })
    diffTabs.appendChild(btn)
  }

  const rawToggle = doc.createElement('label')
  rawToggle.className = 'd2-sp-edit__check'
  const rawCb = doc.createElement('input')
  rawCb.type = 'checkbox'
  rawCb.dataset['spEditQuestRawToggle'] = 'true'
  rawCb.checked = state.showRawQuestHex
  rawCb.addEventListener('change', () => {
    state.showRawQuestHex = rawCb.checked
    renderModal()
  })
  rawToggle.append(rawCb, doc.createTextNode(t('显示 16 进制任务字', 'Show Raw Hex')))
  diffBar.append(diffTabs, rawToggle)
  container.appendChild(diffBar)

  // Macro story progress presets
  const presetBar = doc.createElement('div')
  presetBar.className = 'd2-sp-edit__toolbar'
  const presetLbl = doc.createElement('span')
  presetLbl.className = 'd2-sp-edit__toolbar-label'
  presetLbl.textContent = t('剧情阶段预设：', 'Story Stage Presets:')
  presetBar.appendChild(presetLbl)

  const storyPresets: ReadonlyArray<{ readonly id: StoryProgressPreset; readonly label: string }> = [
    { id: 'fresh', label: t('重置本难度', 'Reset Difficulty') },
    { id: 'start_act_2', label: t('推至第 2 幕', 'Reach Act 2') },
    { id: 'start_act_3', label: t('推至第 3 幕', 'Reach Act 3') },
    { id: 'start_act_4', label: t('推至第 4 幕', 'Reach Act 4') },
    { id: 'start_act_5', label: t('推至第 5 幕', 'Reach Act 5') },
    { id: 'clear_diff', label: t('本难度全完成 (27)', 'Complete Difficulty (27)') },
    { id: 'clear_all_hell', label: t('三难度全通关 (地狱毕业)', 'Clear All 3 Difficulties') },
  ]
  for (const p of storyPresets) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    btn.dataset['spEditQuestPreset'] = p.id
    btn.textContent = p.label
    btn.addEventListener('click', () => {
      applyStoryProgressPreset(d, state.activeQuestDiff, p.id)
      state.dirty = true
      renderModal()
    })
    presetBar.appendChild(btn)
  }
  container.appendChild(presetBar)

  // Special hidden flags: Akara Respec (Word 41) & Cow King (Word 4 bit 10)
  const specialBar = doc.createElement('div')
  specialBar.className = 'd2-sp-edit__toolbar'
  const respecLbl = doc.createElement('span')
  respecLbl.className = 'd2-sp-edit__toolbar-label'
  respecLbl.textContent = t('阿卡拉洗点 (Word 41)：', 'Akara Respec (Word 41):')
  const respecSel = doc.createElement('select')
  respecSel.className = 'd2-sp-edit__select'
  respecSel.style.width = 'auto'
  respecSel.dataset['spEditRespec'] = 'true'
  const curRespec = getAkaraRespecState(d, state.activeQuestDiff)
  const respecOpts: ReadonlyArray<{ readonly val: AkaraRespecState; readonly label: string }> = [
    { val: 'locked', label: t('未解锁 (0x0000)', 'Locked (0x0000)') },
    { val: 'available', label: t('可使用洗点 (0x8002)', 'Available (0x8002)') },
    { val: 'used', label: t('已消耗 (0x0001)', 'Used (0x0001)') },
  ]
  for (const ro of respecOpts) {
    const opt = doc.createElement('option')
    opt.value = ro.val
    opt.textContent = ro.label
    opt.selected = curRespec === ro.val
    respecSel.appendChild(opt)
  }
  respecSel.addEventListener('change', () => {
    setAkaraRespecState(d, state.activeQuestDiff, respecSel.value as AkaraRespecState)
    state.dirty = true
    renderModal()
  })

  const cowLbl = doc.createElement('label')
  cowLbl.className = 'd2-sp-edit__check'
  cowLbl.style.marginLeft = '12px'
  const cowCb = doc.createElement('input')
  cowCb.type = 'checkbox'
  cowCb.dataset['spEditCowking'] = 'true'
  cowCb.checked = getCowKingKilled(d, state.activeQuestDiff)
  cowCb.addEventListener('change', () => {
    setCowKingKilled(d, state.activeQuestDiff, cowCb.checked)
    state.dirty = true
    renderModal()
  })
  cowLbl.append(
    cowCb,
    doc.createTextNode(
      t('已击杀奶牛王 (取消勾选可重新开牛关)', 'Cow King Killed (uncheck to reopen Cow Level)'),
    ),
  )
  specialBar.append(respecLbl, respecSel, cowLbl)
  container.appendChild(specialBar)

  // 5-Act Quest cards
  const qWords = d.quests[state.activeQuestDiff]
  for (const act of [1, 2, 3, 4, 5] as const) {
    const actQuests = QUEST_EDITOR_BY_ACT_113C[act]
    const actDone = actQuests.filter((q) => ((qWords[q.wordIndex] ?? 0) & 0x0001) !== 0).length

    const card = doc.createElement('div')
    card.className = 'd2-sp-edit__card'
    const head = doc.createElement('div')
    head.className = 'd2-sp-edit__card-head'
    const hTitle = doc.createElement('h4')
    hTitle.className = 'd2-sp-edit__card-title'
    hTitle.textContent = `${pick(ACT_LABELS_113C[act - 1]!)} (${actDone}/${actQuests.length})`

    const actActions = doc.createElement('div')
    actActions.className = 'd2-sp-edit__subtabs'
    const actCompleteBtn = doc.createElement('button')
    actCompleteBtn.type = 'button'
    actCompleteBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    actCompleteBtn.textContent = t('本幕全完成', 'Complete Act')
    actCompleteBtn.addEventListener('click', () => {
      for (const q of actQuests) {
        applyQuestStage(d, state.activeQuestDiff, q.questId, 'completed')
      }
      state.dirty = true
      renderModal()
    })
    const actResetBtn = doc.createElement('button')
    actResetBtn.type = 'button'
    actResetBtn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    actResetBtn.textContent = t('本幕重置', 'Reset Act')
    actResetBtn.addEventListener('click', () => {
      for (const q of actQuests) {
        applyQuestStage(d, state.activeQuestDiff, q.questId, 'not_started')
      }
      state.dirty = true
      renderModal()
    })
    actActions.append(actCompleteBtn, actResetBtn)
    head.append(hTitle, actActions)
    card.appendChild(head)

    const list = doc.createElement('div')
    list.className = 'd2-sp-edit__quest-list'
    for (const q of actQuests) {
      const rawWord = qWords[q.wordIndex] ?? 0
      const currentStageId = resolveQuestStageId113c(rawWord, q)
      const isDone = (rawWord & 0x0001) !== 0

      const row = doc.createElement('div')
      row.className = `d2-sp-edit__quest-row${isDone ? ' d2-sp-edit__quest-row--done' : ''}`

      const info = doc.createElement('div')
      info.className = 'd2-sp-edit__quest-info'
      const titleLine = doc.createElement('div')
      titleLine.className = 'd2-sp-edit__quest-title'
      titleLine.textContent = `A${q.act}Q${q.slotIndex + 1} · ${t(q.titleZh, q.titleEn)}`
      if (state.showRawQuestHex) {
        const hexBadge = doc.createElement('span')
        hexBadge.className = 'd2-sp-edit__quest-hex'
        hexBadge.textContent = `W${q.wordIndex}=0x${rawWord.toString(16).toUpperCase().padStart(4, '0')}`
        titleLine.appendChild(hexBadge)
      }
      const rewardLine = doc.createElement('div')
      rewardLine.className = 'd2-sp-edit__quest-reward'
      rewardLine.textContent = t(q.rewardSummaryZh, q.rewardSummaryEn)
      info.append(titleLine, rewardLine)

      const sel = doc.createElement('select')
      sel.className = 'd2-sp-edit__select'
      sel.dataset['spEditQuestSelect'] = q.questId
      for (const st of q.stages) {
        const opt = doc.createElement('option')
        opt.value = st.id
        opt.textContent = t(st.labelZh, st.labelEn)
        opt.selected = st.id === currentStageId
        sel.appendChild(opt)
      }
      sel.addEventListener('change', () => {
        applyQuestStage(d, state.activeQuestDiff, q.questId, sel.value)
        state.dirty = true
        renderModal()
      })

      row.append(info, sel)
      list.appendChild(row)
    }
    card.appendChild(list)
    container.appendChild(card)
  }

}
