import { getInventoryGoldLimit, STASH_GOLD_CAP } from '../../../common/items/inventory-model.ts'
import { getExpThreshold113c, MAX_CHARACTER_LEVEL_113C } from '../../../common/progression/experience-113c.ts'
import {
  ACT_LABELS_113C,
  applyCharacterQuickPreset,
  applyDerivedVitalsToDraft,
  CLASS_ID_TO_EXP_NAME_113C,
  computeDerivedVitals113c,
  computeExpectedPointBudgets113c,
  D2S_MAX_CORE_STAT_113C,
  D2S_MAX_EXPERIENCE_113C,
  D2S_MAX_SKILL_PTS_113C,
  D2S_MAX_STAT_PTS_113C,
  D2S_MAX_VITAL_DISPLAY_113C,
  DIFFICULTY_LABELS_113C,
  getEditorCharacterTitle,
  resetDraftAttributes,
  setDraftLevelWithExp,
  type ActIndex,
  type D2sEditorDraft,
  type DifficultyIndex,
} from '../../session/single-player-d2s-editor.ts'
import type { SaveEditorTabContext } from './save-editor-types.ts'

function makeNumberField(
  ctx: SaveEditorTabContext,
  opts: {
    readonly fieldId: string
    readonly label: string
    readonly hint?: string | undefined
    readonly value: number
    readonly min: number
    readonly max: number
    readonly onInputVal: (val: number) => void
    readonly onCommitVal?: ((val: number) => void) | undefined
    readonly extraBtn?: {
      readonly label: string
      readonly presetId: string
      readonly onClick: () => void
    } | undefined
  },
): HTMLDivElement {
  const { doc, state, markDirty, renderModal } = ctx
  const wrap = doc.createElement('div')
  wrap.className = 'd2-sp-edit__field'
  const lblRow = doc.createElement('div')
  lblRow.className = 'd2-sp-edit__field-label'
  const lblSpan = doc.createElement('span')
  lblSpan.textContent = opts.label
  lblRow.appendChild(lblSpan)
  if (opts.hint) {
    const hintSpan = doc.createElement('span')
    hintSpan.className = 'd2-sp-edit__field-hint'
    hintSpan.textContent = opts.hint
    lblRow.appendChild(hintSpan)
  }

  const inputRow = doc.createElement('div')
  inputRow.className = 'd2-sp-edit__input-row'
  const inp = doc.createElement('input')
  inp.type = 'number'
  inp.className = 'd2-sp-edit__input'
  inp.dataset['spEditField'] = opts.fieldId
  inp.min = String(opts.min)
  inp.max = String(opts.max)
  inp.step = '1'
  inp.value = String(opts.value)
  inp.addEventListener('input', () => {
    const parsed = Number(inp.value)
    if (!Number.isFinite(parsed)) return
    opts.onInputVal(Math.max(opts.min, Math.min(opts.max, Math.trunc(parsed))))
    markDirty()
  })
  inp.addEventListener('change', () => {
    const parsed = Number(inp.value)
    const clamped = Number.isFinite(parsed)
      ? Math.max(opts.min, Math.min(opts.max, Math.trunc(parsed)))
      : opts.min
    inp.value = String(clamped)
    if (opts.onCommitVal) {
      opts.onCommitVal(clamped)
    } else {
      opts.onInputVal(clamped)
    }
    state.dirty = true
    renderModal()
  })
  inputRow.appendChild(inp)

  if (opts.extraBtn) {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.className = 'd2-sp-edit__btn d2-sp-edit__btn--sm'
    btn.dataset['spEditPreset'] = opts.extraBtn.presetId
    btn.textContent = opts.extraBtn.label
    btn.addEventListener('click', () => {
      opts.extraBtn!.onClick()
      state.dirty = true
      renderModal()
    })
    inputRow.appendChild(btn)
  }

  wrap.append(lblRow, inputRow)
  return wrap

}

export function renderAttrsTab(ctx: SaveEditorTabContext, container: HTMLElement, d: D2sEditorDraft): void {
  const { doc, state, t, pick, renderModal } = ctx
  const budgets = computeExpectedPointBudgets113c(d)
  const derivedVitals = computeDerivedVitals113c(d)
  const titleMsg = getEditorCharacterTitle(d)
  const invGoldCap = getInventoryGoldLimit(d.level)

  // Quick preset toolbar
  const bar = doc.createElement('div')
  bar.className = 'd2-sp-edit__toolbar'
  const barLbl = doc.createElement('span')
  barLbl.className = 'd2-sp-edit__toolbar-label'
  barLbl.textContent = t('快捷模板：', 'Quick Presets:')
  bar.appendChild(barLbl)

  const addPresetBtn = (id: string, label: string, onClick: () => void, cls = ''): void => {
    const b = doc.createElement('button')
    b.type = 'button'
    b.className = `d2-sp-edit__btn d2-sp-edit__btn--sm${cls ? ` ${cls}` : ''}`
    b.dataset['spEditPreset'] = id
    b.textContent = label
    b.addEventListener('click', () => {
      onClick()
      state.dirty = true
      state.feedback = null
      renderModal()
    })
    bar.appendChild(b)
  }

  addPresetBtn('lv85_mf', t('Lv.85 地狱刷宝模板', 'Lv.85 Hell-Ready'), () => {
    applyCharacterQuickPreset(d, 'lv85_mf')
  })
  addPresetBtn('lv99_max', t('Lv.99 满级全通关模板', 'Lv.99 Maxed All-Clear'), () => {
    applyCharacterQuickPreset(d, 'lv99_max')
  })
  addPresetBtn('sync_budgets', t('按等级与任务核算剩余点数', 'Sync Stat/Skill Budgets'), () => {
    const b = computeExpectedPointBudgets113c(d)
    d.statPts = b.expectedRemainingStatPoints
    d.skillPts = b.expectedRemainingSkillPoints
  })
  addPresetBtn('recalc_vitals', t('重算血蓝耐力', 'Recalculate Vitals'), () => {
    applyDerivedVitalsToDraft(d)
  })
  addPresetBtn('reset_attrs', t('重置属性点 (洗点)', 'Reset Core Stats'), () => {
    resetDraftAttributes(d, true)
  })
  container.appendChild(bar)

  // Helpful 1.13c budget readout banner (non-blocking)
  const budgetBanner = doc.createElement('div')
  budgetBanner.className = 'd2-sp-edit__banner'
  budgetBanner.textContent = t(
    `1.13c 合法点数参考（Lv.${d.level} + 已完成任务奖励 +${budgets.questStatBonus} 属性 / +${budgets.questSkillBonus} 技能 / +${derivedVitals.goldenBirdCount * 20} 生命）：属性点已用 ${budgets.spentStatPoints}/${budgets.totalStatPoints}（建议剩余 ${budgets.expectedRemainingStatPoints}），技能点已用 ${budgets.spentSkillPoints}/${budgets.totalSkillPoints}（建议剩余 ${budgets.expectedRemainingSkillPoints}）。`,
    `1.13c Budget Reference (Lv.${d.level} + Quests +${budgets.questStatBonus} stat / +${budgets.questSkillBonus} skill / +${derivedVitals.goldenBirdCount * 20} life): Stats spent ${budgets.spentStatPoints}/${budgets.totalStatPoints} (rem ${budgets.expectedRemainingStatPoints}), Skills spent ${budgets.spentSkillPoints}/${budgets.totalSkillPoints} (rem ${budgets.expectedRemainingSkillPoints}).`,
  )
  container.appendChild(budgetBanner)

  const grid = doc.createElement('div')
  grid.className = 'd2-sp-edit__grid-2'

  // Card 1: Core Attributes & Level/Experience
  const coreCard = doc.createElement('div')
  coreCard.className = 'd2-sp-edit__card'
  const coreHead = doc.createElement('div')
  coreHead.className = 'd2-sp-edit__card-head'
  const coreTitle = doc.createElement('h4')
  coreTitle.className = 'd2-sp-edit__card-title'
  coreTitle.textContent = t('等级与基础属性', 'Level & Core Attributes')
  coreHead.appendChild(coreTitle)
  coreCard.appendChild(coreHead)

  const coreFields = doc.createElement('div')
  coreFields.className = 'd2-sp-edit__field-grid'
  const expNext =
    d.level < MAX_CHARACTER_LEVEL_113C
      ? getExpThreshold113c(d.level, CLASS_ID_TO_EXP_NAME_113C[d.classId])
      : D2S_MAX_EXPERIENCE_113C

  coreFields.append(
    makeNumberField(ctx, {
      fieldId: 'level',
      label: t('角色等级 (Level)', 'Character Level'),
      hint: '1–99',
      value: d.level,
      min: 1,
      max: MAX_CHARACTER_LEVEL_113C,
      onInputVal: (v) => setDraftLevelWithExp(d, v, { recalculateVitals: state.autoRecalcVitals }),
      onCommitVal: (v) => setDraftLevelWithExp(d, v, { recalculateVitals: state.autoRecalcVitals }),
    }),
    makeNumberField(ctx, {
      fieldId: 'experience',
      label: t('经验值 (Experience)', 'Experience'),
      hint: d.level < 99 ? `下级 ${expNext.toLocaleString()}` : 'MAX',
      value: d.experience,
      min: 0,
      max: D2S_MAX_EXPERIENCE_113C,
      onInputVal: (v) => {
        d.experience = v
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'strength',
      label: t('力量 (Strength)', 'Strength'),
      hint: `0–${D2S_MAX_CORE_STAT_113C}`,
      value: d.strength,
      min: 0,
      max: D2S_MAX_CORE_STAT_113C,
      onInputVal: (v) => {
        d.strength = v
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'dexterity',
      label: t('敏捷 (Dexterity)', 'Dexterity'),
      hint: `0–${D2S_MAX_CORE_STAT_113C}`,
      value: d.dexterity,
      min: 0,
      max: D2S_MAX_CORE_STAT_113C,
      onInputVal: (v) => {
        d.dexterity = v
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'vitality',
      label: t('体力 (Vitality)', 'Vitality'),
      hint: `0–${D2S_MAX_CORE_STAT_113C}`,
      value: d.vitality,
      min: 0,
      max: D2S_MAX_CORE_STAT_113C,
      onInputVal: (v) => {
        d.vitality = v
        if (state.autoRecalcVitals) applyDerivedVitalsToDraft(d)
      },
      onCommitVal: (v) => {
        d.vitality = v
        if (state.autoRecalcVitals) applyDerivedVitalsToDraft(d)
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'energy',
      label: t('精力 (Energy)', 'Energy'),
      hint: `0–${D2S_MAX_CORE_STAT_113C}`,
      value: d.energy,
      min: 0,
      max: D2S_MAX_CORE_STAT_113C,
      onInputVal: (v) => {
        d.energy = v
        if (state.autoRecalcVitals) applyDerivedVitalsToDraft(d)
      },
      onCommitVal: (v) => {
        d.energy = v
        if (state.autoRecalcVitals) applyDerivedVitalsToDraft(d)
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'statPts',
      label: t('剩余属性点', 'Unspent Stat Pts'),
      hint: `0–${D2S_MAX_STAT_PTS_113C}`,
      value: d.statPts,
      min: 0,
      max: D2S_MAX_STAT_PTS_113C,
      onInputVal: (v) => {
        d.statPts = v
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'skillPts',
      label: t('剩余技能点', 'Unspent Skill Pts'),
      hint: `0–${D2S_MAX_SKILL_PTS_113C}`,
      value: d.skillPts,
      min: 0,
      max: D2S_MAX_SKILL_PTS_113C,
      onInputVal: (v) => {
        d.skillPts = v
      },
    }),
  )
  coreCard.appendChild(coreFields)
  grid.appendChild(coreCard)

  // Card 2: Vitals & Gold
  const vitalsCard = doc.createElement('div')
  vitalsCard.className = 'd2-sp-edit__card'
  const vitalsHead = doc.createElement('div')
  vitalsHead.className = 'd2-sp-edit__card-head'
  const vitalsTitle = doc.createElement('h4')
  vitalsTitle.className = 'd2-sp-edit__card-title'
  vitalsTitle.textContent = t('生命 / 法力 / 耐力与金币', 'Vitals & Gold')

  const autoChk = doc.createElement('label')
  autoChk.className = 'd2-sp-edit__check'
  const autoInp = doc.createElement('input')
  autoInp.type = 'checkbox'
  autoInp.checked = state.autoRecalcVitals
  autoInp.addEventListener('change', () => {
    state.autoRecalcVitals = autoInp.checked
  })
  autoChk.append(autoInp, doc.createTextNode(t('改等级/体/精自动重算', 'Auto-sync vitals')))
  vitalsHead.append(vitalsTitle, autoChk)
  vitalsCard.appendChild(vitalsHead)

  const vitalFields = doc.createElement('div')
  vitalFields.className = 'd2-sp-edit__field-grid'
  vitalFields.append(
    makeNumberField(ctx, {
      fieldId: 'maxHp',
      label: t('基础生命上限', 'Base Max Life'),
      hint: t(`公式 ${derivedVitals.maxHp}`, `Calc ${derivedVitals.maxHp}`),
      value: d.maxHp,
      min: 1,
      max: D2S_MAX_VITAL_DISPLAY_113C,
      onInputVal: (v) => {
        d.maxHp = v
        d.maxHpFrac = 0
        if (d.hp > v) {
          d.hp = v
          d.hpFrac = 0
        }
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'hp',
      label: t('当前生命', 'Current Life'),
      hint: `0–${D2S_MAX_VITAL_DISPLAY_113C}`,
      value: d.hp,
      min: 0,
      max: D2S_MAX_VITAL_DISPLAY_113C,
      onInputVal: (v) => {
        d.hp = v
        d.hpFrac = 0
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'maxMana',
      label: t('基础法力上限', 'Base Max Mana'),
      hint: t(`公式 ${derivedVitals.maxMana}`, `Calc ${derivedVitals.maxMana}`),
      value: d.maxMana,
      min: 0,
      max: D2S_MAX_VITAL_DISPLAY_113C,
      onInputVal: (v) => {
        d.maxMana = v
        d.maxManaFrac = 0
        if (d.mana > v) {
          d.mana = v
          d.manaFrac = 0
        }
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'mana',
      label: t('当前法力', 'Current Mana'),
      hint: `0–${D2S_MAX_VITAL_DISPLAY_113C}`,
      value: d.mana,
      min: 0,
      max: D2S_MAX_VITAL_DISPLAY_113C,
      onInputVal: (v) => {
        d.mana = v
        d.manaFrac = 0
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'maxStamina',
      label: t('基础耐力上限', 'Base Max Stamina'),
      hint: t(`公式 ${derivedVitals.maxStamina}`, `Calc ${derivedVitals.maxStamina}`),
      value: d.maxStamina,
      min: 1,
      max: D2S_MAX_VITAL_DISPLAY_113C,
      onInputVal: (v) => {
        d.maxStamina = v
        d.maxStaminaFrac = 0
        if (d.stamina > v) {
          d.stamina = v
          d.staminaFrac = 0
        }
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'stamina',
      label: t('当前耐力', 'Current Stamina'),
      hint: `0–${D2S_MAX_VITAL_DISPLAY_113C}`,
      value: d.stamina,
      min: 0,
      max: D2S_MAX_VITAL_DISPLAY_113C,
      onInputVal: (v) => {
        d.stamina = v
        d.staminaFrac = 0
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'gold',
      label: t('背包金币', 'Inventory Gold'),
      hint: `≤ ${invGoldCap.toLocaleString()}`,
      value: d.gold,
      min: 0,
      max: invGoldCap,
      onInputVal: (v) => {
        d.gold = v
      },
      extraBtn: {
        label: t('满', 'Max'),
        presetId: 'max_gold',
        onClick: () => {
          d.gold = getInventoryGoldLimit(d.level)
        },
      },
    }),
    makeNumberField(ctx, {
      fieldId: 'goldBank',
      label: t('储物箱金币', 'Stash Gold'),
      hint: `≤ ${STASH_GOLD_CAP.toLocaleString()}`,
      value: d.goldBank,
      min: 0,
      max: STASH_GOLD_CAP,
      onInputVal: (v) => {
        d.goldBank = v
      },
      extraBtn: {
        label: t('满', 'Max'),
        presetId: 'max_bank',
        onClick: () => {
          d.goldBank = STASH_GOLD_CAP
        },
      },
    }),
  )
  vitalsCard.appendChild(vitalFields)
  grid.appendChild(vitalsCard)
  container.appendChild(grid)

  // Card 3: Difficulty Progression, Starting Act & Mode Flags
  const progCard = doc.createElement('div')
  progCard.className = 'd2-sp-edit__card'
  const progHead = doc.createElement('div')
  progHead.className = 'd2-sp-edit__card-head'
  const progTitle = doc.createElement('h4')
  progTitle.className = 'd2-sp-edit__card-title'
  progTitle.textContent = t(
    `难度权限、出生幕与角色模式（当前称号：${pick(titleMsg)}）`,
    `Difficulty Access, Starting Acts & Character Mode (Title: ${pick(titleMsg)})`,
  )
  progHead.appendChild(progTitle)
  progCard.appendChild(progHead)

  const progRow = doc.createElement('div')
  progRow.className = 'd2-sp-edit__grid-2'

  // Progression selector
  const progField = doc.createElement('div')
  progField.className = 'd2-sp-edit__field'
  const progLbl = doc.createElement('div')
  progLbl.className = 'd2-sp-edit__field-label'
  progLbl.textContent = t('通关进度 / 解锁难度 (0x25)', 'Difficulty Progression (0x25)')
  const progSel = doc.createElement('select')
  progSel.className = 'd2-sp-edit__select'
  progSel.dataset['spEditField'] = 'progression'
  const step = d.isExpansion ? 5 : 4
  const progOpts: readonly { readonly val: number; readonly label: string }[] = [
    { val: 0, label: t('仅普通难度 (progression=0)', 'Normal Only (progression=0)') },
    {
      val: step,
      label: t(
        `已通普通 · 解锁噩梦 (progression=${step})`,
        `Normal Cleared · Nightmare Unlocked (${step})`,
      ),
    },
    {
      val: step * 2,
      label: t(
        `已通噩梦 · 解锁地狱 (progression=${step * 2})`,
        `Nightmare Cleared · Hell Unlocked (${step * 2})`,
      ),
    },
    {
      val: step * 3,
      label: t(
        `已通地狱 · 最高称号 (progression=${step * 3})`,
        `Hell Cleared · Max Title (${step * 3})`,
      ),
    },
  ]
  const matchedExact = progOpts.some((o) => o.val === d.progression)
  for (const o of progOpts) {
    const opt = doc.createElement('option')
    opt.value = String(o.val)
    opt.textContent = o.label
    opt.selected = d.progression === o.val
    progSel.appendChild(opt)
  }
  if (!matchedExact) {
    const customOpt = doc.createElement('option')
    customOpt.value = String(d.progression)
    customOpt.textContent = t(`当前自定义进度 (${d.progression})`, `Custom Progression (${d.progression})`)
    customOpt.selected = true
    progSel.appendChild(customOpt)
  }
  progSel.addEventListener('change', () => {
    d.progression = Number(progSel.value) || 0
    state.dirty = true
    renderModal()
  })
  progField.append(progLbl, progSel)

  // Default active difficulty selector
  const diffField = doc.createElement('div')
  diffField.className = 'd2-sp-edit__field'
  const diffLbl = doc.createElement('div')
  diffLbl.className = 'd2-sp-edit__field-label'
  diffLbl.textContent = t('默认激活难度 (0xA8 0x80 位)', 'Default Active Difficulty')
  const diffSel = doc.createElement('select')
  diffSel.className = 'd2-sp-edit__select'
  diffSel.dataset['spEditField'] = 'activeDifficulty'
  for (const diffIdx of [0, 1, 2] as const) {
    const opt = doc.createElement('option')
    opt.value = String(diffIdx)
    opt.textContent = pick(DIFFICULTY_LABELS_113C[diffIdx])
    opt.selected = d.activeDifficulty === diffIdx
    diffSel.appendChild(opt)
  }
  diffSel.addEventListener('change', () => {
    d.activeDifficulty = Number(diffSel.value) as DifficultyIndex
    state.dirty = true
    renderModal()
  })
  diffField.append(diffLbl, diffSel)
  progRow.append(progField, diffField)
  progCard.appendChild(progRow)

  // Per-difficulty starting Act selectors
  const actGrid = doc.createElement('div')
  actGrid.className = 'd2-sp-edit__grid-3'
  const maxActIdx: ActIndex = d.isExpansion ? 4 : 3
  for (const diffIdx of [0, 1, 2] as const) {
    const f = doc.createElement('div')
    f.className = 'd2-sp-edit__field'
    const l = doc.createElement('div')
    l.className = 'd2-sp-edit__field-label'
    l.textContent = t(
      `${pick(DIFFICULTY_LABELS_113C[diffIdx])}所在幕`,
      `${pick(DIFFICULTY_LABELS_113C[diffIdx])} Starting Act`,
    )
    const sel = doc.createElement('select')
    sel.className = 'd2-sp-edit__select'
    sel.dataset['spEditField'] = `act-${diffIdx}`
    for (let a = 0; a <= maxActIdx; a++) {
      const opt = doc.createElement('option')
      opt.value = String(a)
      opt.textContent = pick(ACT_LABELS_113C[a]!)
      opt.selected = d.difficultyActs[diffIdx] === a
      sel.appendChild(opt)
    }
    sel.addEventListener('change', () => {
      d.difficultyActs[diffIdx] = Number(sel.value) as ActIndex
      state.dirty = true
      renderModal()
    })
    f.append(l, sel)
    actGrid.appendChild(f)
  }
  progCard.appendChild(actGrid)

  // Mode checkboxes: Expansion, Hardcore, Dead/Revive
  const flagsRow = doc.createElement('div')
  flagsRow.className = 'd2-sp-edit__check-row'

  const addFlagCheck = (
    fieldId: string,
    label: string,
    checked: boolean,
    onChange: (val: boolean) => void,
  ): void => {
    const lbl = doc.createElement('label')
    lbl.className = 'd2-sp-edit__check'
    const cb = doc.createElement('input')
    cb.type = 'checkbox'
    cb.dataset['spEditField'] = fieldId
    cb.checked = checked
    cb.addEventListener('change', () => {
      onChange(cb.checked)
      state.dirty = true
      renderModal()
    })
    lbl.append(cb, doc.createTextNode(label))
    flagsRow.appendChild(lbl)
  }

  addFlagCheck('isExpansion', t('资料片人物 (LoD)', 'Expansion (LoD)'), d.isExpansion, (v) => {
    d.isExpansion = v
    if (!v) {
      for (const di of [0, 1, 2] as const) {
        if (d.difficultyActs[di] > 3) d.difficultyActs[di] = 3
      }
      if (d.progression > 12) d.progression = 12
    }
  })
  addFlagCheck('isHardcore', t('专家模式 (Hardcore)', 'Hardcore'), d.isHardcore, (v) => {
    d.isHardcore = v
    if (!v) d.isDead = false
  })
  addFlagCheck('isDead', t('已阵亡标记 (取消勾选可复活专家角色)', 'Dead Flag (uncheck to Revive HC)'), d.isDead, (v) => {
    d.isDead = v
  })

  progCard.appendChild(flagsRow)
  container.appendChild(progCard)

}
