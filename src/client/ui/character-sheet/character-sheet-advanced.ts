import { CANONICAL_CHARSTATS, type CharacterClassCode } from '../../../common/units/classes.ts'
import {
  CHAR_ADV_STATS_BTN_BOUNDS,
  CHAR_ADV_STATS_PANEL_BOUNDS,
  CHAR_PANEL_ORIGIN,
  doesSkillUseAttackRating,
} from './character-sheet-layout.ts'
import {
  ROLLBACK_SKILLS_113C,
  computeEffectiveIas,
  computeRawAnimDataActionFrame113c,
  computeRawOneShotTicks113c,
  computeRawPlayerAnimSpeed113c,
  computeRollbackSkillTiming113c,
  computeShapeshiftWeaponDelay113c,
  computeStepSpeed256,
  computeWhirlwindCadenceTicks113c,
  getCharAnimClip113c,
  type CharAnimClipKey,
} from '../../../common/units/char-anim-speed.ts'
import type {
  CharacterSheetAttributes,
  CharacterSheetPanelContext,
  IasBreakpointEntry,
  IasBreakpointResult,
} from './character-sheet-context.ts'
import type { D2ColorCode, D2FontRenderer } from '../font.ts'
import { cltStAttackRate113c } from '../../../common/skills/clt-st-attackrate-113c.ts'
import { getSkillAnimModes } from '../../../common/skills/skill-anim-modes.ts'
import { withD2rHdSheetDrawImage } from '../d2r-hd-sheet.ts'

/**
 * Computes 1.13c FCR (Faster Cast Rate) breakpoints for the character class, shapeshift/vampire form,
 * and right-click skill (`AnimData.d2` & `BH.dll` `0x10116c20`).
 */
export function computeFcrBreakpoints(
  classCode: CharacterClassCode | null,
  attrs: CharacterSheetAttributes,
): readonly number[] {
  if (attrs.vampireState) return [6, 11, 18, 24, 35, 48, 65, 86, 120, 180]
  if (attrs.werebearState) return [7, 15, 26, 40, 63, 99, 163]
  if (attrs.werewolfState) return [6, 14, 26, 40, 60, 95, 157]
  const rSkill = attrs.rightSkillId ?? 0
  if (classCode === 'sor' && (rSkill === 49 || rSkill === 53)) {
    return [7, 15, 23, 35, 52, 78, 117, 194]
  }
  switch (classCode) {
    case 'ama':
      return [7, 14, 22, 32, 48, 68, 99, 152]
    case 'sor':
    case 'bar':
      return [9, 20, 37, 63, 105, 200]
    case 'nec':
    case 'pal':
      return [9, 18, 30, 48, 75, 125]
    case 'dru':
      return [4, 10, 19, 30, 46, 68, 99, 163]
    case 'ass':
      return [8, 16, 27, 42, 65, 102, 174]
    default:
      return [9, 18, 30, 48, 75, 125]
  }
}

/**
 * Computes 1.13c FHR (Faster Hit Recovery) breakpoints for the character class, shapeshift/vampire form,
 * and equipped weapon type (`AnimData.d2` & `BH.dll` `0x10116d60`).
 */
export function computeFhrBreakpoints(
  classCode: CharacterClassCode | null,
  attrs: CharacterSheetAttributes,
): readonly number[] {
  if (attrs.vampireState) return [2, 6, 10, 16, 24, 34, 48, 72, 117]
  if (attrs.werebearState) return [5, 10, 16, 24, 37, 54, 86, 152, 360]
  if (attrs.werewolfState) return [9, 20, 42, 86, 280]
  switch (classCode) {
    case 'ama':
      return [6, 13, 20, 32, 52, 86, 174, 600]
    case 'sor':
      return [5, 9, 14, 20, 30, 42, 60, 86, 142, 280]
    case 'nec':
      return [5, 10, 16, 26, 39, 56, 86, 152, 377]
    case 'pal':
      return attrs.isSpearOrStaff ? [3, 7, 13, 20, 32, 48, 75, 129, 280] : [7, 15, 27, 48, 86, 200]
    case 'bar':
    case 'ass':
      return [7, 15, 27, 48, 86, 200]
    case 'dru':
      return attrs.isOneHandSwinging
        ? [3, 7, 13, 19, 29, 42, 63, 99, 174, 456]
        : [5, 10, 16, 26, 39, 56, 86, 152, 377]
    default:
      return [7, 15, 27, 48, 86, 200]
  }
}

const TRAP_SKILL_IDS = new Set<number>([251, 256, 261, 262, 271, 272, 276])

const CLASS_CODE_TO_INDEX: Readonly<Record<CharacterClassCode, number>> = {
  ama: 0,
  sor: 1,
  nec: 2,
  pal: 3,
  bar: 4,
  dru: 5,
  ass: 6,
}

const CLIP_KEY_TO_MODE: Readonly<Record<string, number>> = {
  a1: 7,
  a2: 8,
  th: 11,
  kk: 12,
  s1: 13,
  s2: 14,
  s3: 15,
  s4: 16,
  sq: 18,
}

function isIasGovernedSkill(skillId: number): boolean {
  if (skillId === 0 || skillId === 1 || skillId === 2 || skillId === 4) return true
  if (skillId === 22 || skillId === 25 || skillId === 35 || skillId === 97 || skillId === 151) return true
  if (TRAP_SKILL_IDS.has(skillId)) return true
  if (doesSkillUseAttackRating(skillId)) return true
  return false
}

/**
 * Computes 1.13c IAS (Increased Attack Speed) breakpoints and frame counts relative to the right-click skill,
 * driven directly from `ANIMDATA_PLAYER_CLIPS_113C` via `computeRawPlayerAnimSpeed113c`,
 * `computeWhirlwindCadenceTicks113c`, `computeRollbackSkillTiming113c`, and `computeShapeshiftWeaponDelay113c`.
 */
export function computeIasBreakpoints(
  classCode: CharacterClassCode | null,
  attrs: CharacterSheetAttributes,
): IasBreakpointResult {
  const rightSkillId = attrs.rightSkillId ?? 0
  if (!isIasGovernedSkill(rightSkillId)) {
    return { isAttack: false, entries: [], activeIndex: -1 }
  }
  const classId = classCode ? (CLASS_CODE_TO_INDEX[classCode] ?? 3) : 3
  const wclass = ((attrs.weaponClass || '1hs').trim().toLowerCase()) || '1hs'
  const baseWclass = ((attrs.weaponBaseWclass || wclass).trim().toLowerCase()) || 'hth'
  const wsm = attrs.weaponWsm ?? 0
  const primaryWsm = attrs.primaryWeaponWsm ?? wsm
  const primaryWepIas = attrs.primaryWeaponIas ?? 0
  const skillEias = attrs.skillEias ?? 0

  const entries: IasBreakpointEntry[] = []
  let prevFrames = ''

  if (rightSkillId === 151) {
    // Whirlwind (#151): driven strictly by on-weapon IAS vs primary weapon WSM and raw `Weapons.txt` `wclass`.
    for (let wepIas = 0; wepIas <= 250; wepIas++) {
      const cadence = computeWhirlwindCadenceTicks113c(primaryWsm, wepIas, false, {
        classIdOrToken: classId,
        weaponClass: baseWclass,
        expansion: attrs.expansion,
      })
      const frames = `${cadence}`
      if (frames !== prevFrames) {
        entries.push({ ias: wepIas, frames })
        prevFrames = frames
      }
    }
    const curIas = Math.max(0, Math.trunc(attrs.primaryWeaponIas ?? attrs.ias ?? 0))
    let activeIndex = 0
    for (let i = 0; i < entries.length; i++) {
      if (entries[i]!.ias <= curIas) activeIndex = i
    }
    return { isAttack: true, entries, activeIndex }
  }

  const animModes = getSkillAnimModes(rightSkillId)
  const animUpper = (animModes.anim || 'A1').trim().toUpperCase()
  const seqTransUpper = (animModes.seqTrans || 'A1').trim().toUpperCase()
  let clipKey: CharAnimClipKey = 'a1'
  let seqPenalty = 0
  if (TRAP_SKILL_IDS.has(rightSkillId)) {
    clipKey = 's2'
  } else if (animUpper === 'SQ' && seqTransUpper !== 'SC' && seqTransUpper !== 'SQ') {
    const seqLower = seqTransUpper.toLowerCase()
    clipKey = (seqLower in CLIP_KEY_TO_MODE && seqLower !== 'sq' ? seqLower : 'a1') as CharAnimClipKey
    seqPenalty = 30
  } else if (animUpper === 'TH') {
    clipKey = 'th'
  } else if (animUpper === 'KK') {
    clipKey = 'kk'
  } else if (animUpper === 'A2') {
    clipKey = 'a2'
  }
  const cltStBonus = cltStAttackRate113c(rightSkillId)
  const isRollback = rightSkillId in ROLLBACK_SKILLS_113C
  const morphId = attrs.werewolfState ? 430 : attrs.werebearState ? 431 : undefined
  const mode = CLIP_KEY_TO_MODE[clipKey] ?? 7
  const clip = getCharAnimClip113c(classId, clipKey, {
    weaponClass: wclass,
    ...(morphId !== undefined ? { morphMonsterClassId: morphId } : {}),
  })
  const actionFrame = Math.max(1, computeRawAnimDataActionFrame113c(clip) || clip.actionFrame || 1)
  const morphBaseSpeed =
    morphId !== undefined
      ? Math.max(
          1,
          Math.floor(
            (clip.frames * 256) /
              computeShapeshiftWeaponDelay113c(
                classId,
                baseWclass,
                primaryWsm,
                primaryWepIas,
                baseWclass !== 'hth',
              ),
          ),
        )
      : null

  for (let ias = 0; ias <= 250; ias++) {
    const step =
      morphBaseSpeed !== null
        ? computeStepSpeed256(
            morphBaseSpeed,
            computeEffectiveIas({
              itemIas: ias,
              skillIas: skillEias + cltStBonus - seqPenalty,
              weaponWsm: primaryWsm,
            }),
          )
        : Math.max(
            1,
            computeRawPlayerAnimSpeed113c({
              mode,
              classId,
              statAcc: ias,
              stat68Acc: 100 + skillEias + cltStBonus - wsm - seqPenalty,
              stat67Acc: 0,
              weaponClass: wclass,
            }),
          )
    let frames: string
    if (isRollback) {
      const rb = computeRollbackSkillTiming113c({
        skillId: rightSkillId,
        frames: clip.frames,
        actionFrame,
        stepSpeed256: step,
      })!
      frames = `${rb.firstHitTicks}|${rb.intervalTicks}|${rb.finalCycleTicks}`
    } else {
      frames = `${Math.max(1, computeRawOneShotTicks113c(clip.frames, step))}`
    }
    if (frames !== prevFrames) {
      entries.push({ ias, frames })
      prevFrames = frames
    }
  }

  const curIas = Math.max(0, Math.trunc(attrs.ias ?? 0))
  let activeIndex = 0
  for (let i = 0; i < entries.length; i++) {
    if (entries[i]!.ias <= curIas) activeIndex = i
  }
  return { isAttack: true, entries, activeIndex }
}

function getAdvStatsCompositeCanvas(
  panel: CharacterSheetPanelContext,
  charSheetImg: HTMLImageElement,
  questLastImg: HTMLImageElement,
  frame: 0 | 1,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  if (
    !panel.advStatsCompositeCache ||
    panel.advStatsCompositeCache.charSheetImg !== charSheetImg ||
    panel.advStatsCompositeCache.questLastImg !== questLastImg
  ) {
    panel.advStatsCompositeCache = {
      charSheetImg,
      questLastImg,
      frames: [null, null],
    }
  }
  const existing = panel.advStatsCompositeCache.frames[frame]
  if (existing) return existing
  const canvas = document.createElement('canvas')
  canvas.width = CHAR_PANEL_ORIGIN.width
  canvas.height = CHAR_PANEL_ORIGIN.height
  const cctx = canvas.getContext('2d')
  if (!cctx || typeof cctx.drawImage !== 'function') return null
  cctx.imageSmoothingEnabled = false
  const panelX = CHAR_ADV_STATS_BTN_BOUNDS.x - CHAR_PANEL_ORIGIN.x
  const panelY = CHAR_ADV_STATS_BTN_BOUNDS.y - CHAR_PANEL_ORIGIN.y
  withD2rHdSheetDrawImage(cctx, true, () => {
    cctx.drawImage(charSheetImg, 126, 386, 36, 36, panelX - 2, panelY - 2, 36, 36)
    cctx.drawImage(questLastImg, frame * 30, 0, 30, 30, panelX + 1, panelY + 1, 30, 30)
  })
  panel.advStatsCompositeCache.frames[frame] = canvas
  return canvas
}

export function drawAdvancedStatsQuestionButton(
  panel: CharacterSheetPanelContext,
  ctx: CanvasRenderingContext2D,
  assets: {
      charSheetImg: HTMLImageElement | null
      questLastImg?: HTMLImageElement | null
    },
  font: D2FontRenderer,
): void {
  const b = CHAR_ADV_STATS_BTN_BOUNDS
  const depressed = panel.advStatsBtnPressed || panel.advancedStatsOpen
  const frame: 0 | 1 = depressed ? 1 : 0

  // When both native sprites are loaded in the browser (`width > 0`), pre-composite the 36x36
  // socket and 30x30 `questlast.dc6` frame at 1:1 native texel resolution on a 320x432 layer
  // and draw it at `(CHAR_PANEL_ORIGIN.x, CHAR_PANEL_ORIGIN.y)`. This guarantees identical
  // texel-to-pixel rounding with the neighboring Close button socket and prevents Skia subrect
  // perimeter anti-aliasing from blending `questlast.dc6` row 0 into the top gold border under fractional `uiScale`.
  if (
    assets.charSheetImg &&
    assets.charSheetImg.width > 0 &&
    assets.questLastImg &&
    assets.questLastImg.width > 0
  ) {
    const composite = getAdvStatsCompositeCanvas(panel, assets.charSheetImg, assets.questLastImg, frame)
    if (composite) {
      ctx.drawImage(composite, CHAR_PANEL_ORIGIN.x, CHAR_PANEL_ORIGIN.y)
      return
    }
  }

  // 1. Sunken gold-beveled button socket (cloned from the native `invchar6.dc6` Close button socket at 126,386)
  if (assets.charSheetImg) {
    ctx.drawImage(assets.charSheetImg, 126, 386, 36, 36, b.x - 2, b.y - 2, 36, 36)
  } else {
    ctx.fillStyle = '#0c0a08'
    ctx.fillRect(b.x, b.y, b.w, b.h)
    ctx.strokeStyle = '#ac9c64'
    ctx.lineWidth = 1
    ctx.strokeRect(b.x - 0.5, b.y - 0.5, b.w + 1, b.h + 1)
  }

  // 2. Authentic `data/global/ui/MENU/questlast.dc6` speech-bubble `!` button (frame 0 raised / frame 1 pressed, 30x30)
  if (assets.questLastImg) {
    ctx.drawImage(assets.questLastImg, frame * 30, 0, 30, 30, b.x + 1, b.y + 1, 30, 30)
  } else {
    const offset = depressed ? 1 : 0
    font.drawText(ctx, '!', b.x + Math.round(b.w / 2) + offset, b.y + 22 + offset, {
      font: 'fontexocet10',
      color: panel.advancedStatsOpen ? 'yellow' : 'gold',
      align: 'center',
      shadow: true,
    })
  }
}

function drawColoredSegments(
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  startX: number,
  y: number,
  segments: readonly { readonly text: string; readonly color: D2ColorCode }[],
): void {
  let curX = startX
  for (const seg of segments) {
    if (!seg.text) continue
    font.drawText(ctx, seg.text, curX, y, {
      font: 'font6',
      color: seg.color,
      align: 'left',
    })
    const w =
      typeof font?.measureText === 'function' ? font.measureText(seg.text, 'font6') : seg.text.length * 6
    curX += w
  }
}

export function drawAdvancedStatsOverlay(
  panel: CharacterSheetPanelContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  ox: number,
  oy: number,
): void {
  const isEn = panel.lang === 'ENG'
  const a = panel.attrs
  const box = CHAR_ADV_STATS_PANEL_BOUNDS

  // Dark stone overlay with double gothic gold/bronze frame
  ctx.fillStyle = 'rgba(4, 4, 4, 0.98)'
  ctx.fillRect(box.x, box.y, box.w, box.h)
  ctx.strokeStyle = '#8c7244'
  ctx.lineWidth = 1
  ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1)
  ctx.strokeStyle = '#2e2618'
  ctx.strokeRect(box.x + 2.5, box.y + 2.5, box.w - 5, box.h - 5)

  const leftX = ox + 12
  const rightX = ox + 166
  const rowStep = 11
  const sectionGap = 5
  let y = oy + 19

  // 1. Name
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Name: ' : '名称: ', color: 'tan' },
    { text: a.name || '-', color: 'white' },
  ])
  y += rowStep + sectionGap

  // 2. Resistances (Uncapped / Max + Poison/Curse Length)
  const uncappedFire = a.uncappedFireRes ?? a.fireRes ?? 0
  const maxFire = a.maxFireRes ?? 75
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Fire Resist: ' : '火焰抗性: ', color: 'tan' },
    { text: `${uncappedFire}`, color: 'red' },
    { text: ` / ${maxFire}`, color: 'white' },
  ])
  y += rowStep

  const uncappedCold = a.uncappedColdRes ?? a.coldRes ?? 0
  const maxCold = a.maxColdRes ?? 75
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Cold Resist: ' : '冰冷抗性: ', color: 'tan' },
    { text: `${uncappedCold}`, color: 'blue' },
    { text: ` / ${maxCold}`, color: 'white' },
  ])
  y += rowStep

  const uncappedLight = a.uncappedLightRes ?? a.lightRes ?? 0
  const maxLight = a.maxLightRes ?? 75
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Lightning Resist: ' : '闪电抗性: ', color: 'tan' },
    { text: `${uncappedLight}`, color: 'yellow' },
    { text: ` / ${maxLight}`, color: 'white' },
  ])
  y += rowStep

  const uncappedPois = a.uncappedPoisonRes ?? a.poisRes ?? 0
  const maxPois = a.maxPoisonRes ?? 75
  const poisLen = a.poisonLengthPct ?? 100
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Poison Resist: ' : '毒素抗性: ', color: 'tan' },
    { text: `${uncappedPois}`, color: 'green' },
    { text: ` / ${maxPois}  `, color: 'white' },
    { text: isEn ? 'Length: ' : '持续时间: ', color: 'tan' },
    { text: `${poisLen}%`, color: 'green' },
  ])
  y += rowStep

  const curseRes = a.curseRes ?? 0
  const maxCurseRes = a.maxCurseRes ?? 50
  const curseLen = a.curseLengthPct ?? Math.max(25, 100 - curseRes)
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Curse Resist: ' : '诅咒抗性: ', color: 'tan' },
    { text: `${curseRes}`, color: 'orange' },
    { text: ` / ${maxCurseRes} `, color: 'white' },
    { text: isEn ? 'Length: ' : '持续时间: ', color: 'tan' },
    { text: `${curseLen}%`, color: 'white' },
  ])
  y += rowStep + sectionGap

  // 3. Absorption, Damage Reduction, Attacker Takes Damage
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Absorption: ' : '伤害吸收: ', color: 'tan' },
    { text: `${a.fireAbsorbFlat ?? 0}/${a.fireAbsorbPct ?? 0}% `, color: 'red' },
    { text: `${a.coldAbsorbFlat ?? 0}/${a.coldAbsorbPct ?? 0}% `, color: 'blue' },
    { text: `${a.lightAbsorbFlat ?? 0}/${a.lightAbsorbPct ?? 0}% `, color: 'yellow' },
    { text: `${a.magicAbsorbFlat ?? 0}/${a.magicAbsorbPct ?? 0}%`, color: 'orange' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Damage Reduction: ' : '伤害减免: ', color: 'tan' },
    { text: `${a.drFlat ?? 0}/${a.drPct ?? 0}% `, color: 'white' },
    { text: `${a.mdrFlat ?? 0}/${a.mdrPct ?? 0}%`, color: 'orange' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Attacker Takes Damage: ' : '攻击者受到伤害: ', color: 'tan' },
    { text: `${a.atdPhys ?? 0} `, color: 'white' },
    { text: `${a.atdLight ?? 0}`, color: 'yellow' },
  ])
  y += rowStep + sectionGap

  // 4. Elemental Mastery, Elemental Pierce, Base AR, Base Def, Base Damage
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Elemental Mastery: ' : '元素掌握: ', color: 'tan' },
    { text: `${a.fireMasteryPct ?? 0}% `, color: 'red' },
    { text: `${a.coldMasteryPct ?? 0}% `, color: 'blue' },
    { text: `${a.lightMasteryPct ?? 0}% `, color: 'yellow' },
    { text: `${a.poisonMasteryPct ?? 0}% `, color: 'green' },
    { text: `${a.magicMasteryPct ?? 0}%`, color: 'orange' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Elemental Pierce: ' : '元素穿透: ', color: 'tan' },
    { text: `${a.firePiercePct ?? 0}% `, color: 'red' },
    { text: `${a.coldPiercePct ?? 0}% `, color: 'blue' },
    { text: `${a.lightPiercePct ?? 0}% `, color: 'yellow' },
    { text: `${a.poisonPiercePct ?? 0}% `, color: 'green' },
    { text: `${a.magicPiercePct ?? 0}%`, color: 'orange' },
  ])
  y += rowStep

  const toHitFactor = panel.classCode ? (CANONICAL_CHARSTATS[panel.classCode]?.toHitFactor ?? 0) : 0
  const dexAr = a.baseArDex ?? Math.max(0, ((a.dex ?? 0) - 7) * 5 + toHitFactor)
  const equipAr = a.baseArEquip ?? 0
  const totalBaseAr = dexAr + equipAr
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Base AR: ' : '基础命中: ', color: 'tan' },
    { text: isEn ? 'dex: ' : '敏捷: ', color: 'gray' },
    { text: `${dexAr} `, color: 'white' },
    { text: isEn ? 'equip: ' : '装备: ', color: 'gray' },
    { text: `${equipAr} `, color: 'white' },
    { text: isEn ? 'total: ' : '总计: ', color: 'gray' },
    { text: `${totalBaseAr}`, color: 'white' },
  ])
  y += rowStep

  const dexDef = a.baseDefDex ?? Math.floor((a.dex ?? 0) / 4)
  const equipDef = a.baseDefEquip ?? Math.max(0, (a.baseDefense ?? a.defense ?? 0) - dexDef)
  const totalBaseDef = dexDef + equipDef
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Base Def: ' : '基础防御: ', color: 'tan' },
    { text: isEn ? 'dex: ' : '敏捷: ', color: 'gray' },
    { text: `${dexDef} `, color: 'white' },
    { text: isEn ? 'equip: ' : '装备: ', color: 'gray' },
    { text: `${equipDef} `, color: 'white' },
    { text: isEn ? 'total: ' : '总计: ', color: 'gray' },
    { text: `${totalBaseDef}`, color: 'white' },
  ])
  y += rowStep

  const dmg1hMin = a.baseDmg1hMin ?? a.weaponPhysBaseMin ?? 0
  const dmg1hMax = a.baseDmg1hMax ?? a.weaponPhysBaseMax ?? 0
  const dmg2hMin = a.baseDmg2hMin ?? 0
  const dmg2hMax = a.baseDmg2hMax ?? 0
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Base Damage: ' : '基础伤害: ', color: 'tan' },
    { text: isEn ? '1h: ' : '单手: ', color: 'gray' },
    { text: `${dmg1hMin}-${dmg1hMax} `, color: 'white' },
    { text: isEn ? '2h: ' : '双手: ', color: 'gray' },
    { text: `${dmg2hMin}-${dmg2hMax}`, color: 'white' },
  ])
  y += rowStep + sectionGap

  // 5. Rates (2 columns)
  const fcr = a.fcr ?? 0
  const fbr = a.fbr ?? 0
  const fhr = a.fhr ?? 0
  const frw = a.frw ?? 0
  const arPct = a.arPct ?? a.arPctBonus ?? 0
  const ias = a.ias ?? 0

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Cast Rate: ' : '施法速度: ', color: 'tan' },
    { text: `${fcr}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'Block Rate: ' : '格挡速度: ', color: 'tan' },
    { text: `${fbr}`, color: 'white' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Hit Recovery: ' : '打击恢复: ', color: 'tan' },
    { text: `${fhr}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'Run/Walk: ' : '高跑速度: ', color: 'tan' },
    { text: `${frw}`, color: 'white' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Attack Rate: ' : '命中加成: ', color: 'tan' },
    { text: `${arPct}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: 'IAS: ', color: 'tan' },
    { text: `${ias}`, color: 'white' },
  ])
  y += rowStep + sectionGap

  // 6. Breakpoints (relative to Right Click Skill)
  drawColoredSegments(ctx, font, leftX, y, [
    {
      text: isEn ? 'Breakpoints (relative to Right Click Skill):' : '档位断点 (基于右键技能):',
      color: 'tan',
    },
  ])
  y += rowStep

  const fcrBps = computeFcrBreakpoints(panel.classCode, a)
  let activeFcrIdx = -1
  for (let i = 0; i < fcrBps.length; i++) {
    if (fcr >= fcrBps[i]!) activeFcrIdx = i
  }
  const fcrSegs: { text: string; color: D2ColorCode }[] = [{ text: 'FCR: ', color: 'tan' }]
  fcrBps.forEach((bp, idx) => {
    if (idx > 0) fcrSegs.push({ text: ' / ', color: 'white' })
    fcrSegs.push({ text: `${bp}`, color: idx === activeFcrIdx ? 'orange' : 'white' })
  })
  drawColoredSegments(ctx, font, leftX, y, fcrSegs)
  y += rowStep

  const fhrBps = computeFhrBreakpoints(panel.classCode, a)
  let activeFhrIdx = -1
  for (let i = 0; i < fhrBps.length; i++) {
    if (fhr >= fhrBps[i]!) activeFhrIdx = i
  }
  const fhrSegs: { text: string; color: D2ColorCode }[] = [{ text: 'FHR: ', color: 'tan' }]
  fhrBps.forEach((bp, idx) => {
    if (idx > 0) fhrSegs.push({ text: ' / ', color: 'white' })
    fhrSegs.push({ text: `${bp}`, color: idx === activeFhrIdx ? 'orange' : 'white' })
  })
  drawColoredSegments(ctx, font, leftX, y, fhrSegs)
  y += rowStep

  const iasRes = computeIasBreakpoints(panel.classCode, a)
  if (!iasRes.isAttack || iasRes.entries.length === 0) {
    drawColoredSegments(ctx, font, leftX, y, [
      { text: 'IAS: ', color: 'tan' },
      { text: isEn ? 'N/A (not an attack)' : '无 (非攻击技能)', color: 'white' },
    ])
  } else {
    const iasSegs: { text: string; color: D2ColorCode }[] = [
      { text: isEn ? 'IAS (Frames): ' : 'IAS (帧数): ', color: 'tan' },
    ]
    iasRes.entries.forEach((entry, idx) => {
      if (idx > 0) iasSegs.push({ text: ' / ', color: 'white' })
      const isActive = idx === iasRes.activeIndex
      const label = isActive ? `${entry.ias} (${entry.frames})` : `${entry.ias}`
      iasSegs.push({ text: label, color: isActive ? 'orange' : 'white' })
    })
    drawColoredSegments(ctx, font, leftX, y, iasSegs)
  }
  y += rowStep + sectionGap

  // 7. Combat Modifiers (2 columns)
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Crushing Blow: ' : '压碎性打击: ', color: 'tan' },
    { text: `${a.crushingBlow ?? 0}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'Open Wounds: ' : '撕开伤口: ', color: 'tan' },
    { text: `${a.openWounds ?? 0}%/+${a.openWoundsFlat ?? 0}`, color: 'white' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Deadly Strike: ' : '致命攻击: ', color: 'tan' },
    { text: `${a.deadlyStrike ?? 0}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'Critical Strike: ' : '双倍打击: ', color: 'tan' },
    { text: `${a.criticalStrike ?? 0}`, color: 'white' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Life Leech: ' : '生命偷取: ', color: 'tan' },
    { text: `${a.lifeLeech ?? 0}`, color: 'red' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'Mana Leech: ' : '法力偷取: ', color: 'tan' },
    { text: `${a.manaLeech ?? 0}`, color: 'blue' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Projectile Pierce: ' : '穿刺几率: ', color: 'tan' },
    { text: `${a.projectilePierce ?? 0}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'HP/MP per Kill: ' : '击杀回血/回蓝: ', color: 'tan' },
    { text: `${a.lifeAfterKill ?? 0}`, color: 'red' },
    { text: ' / ', color: 'white' },
    { text: `${a.manaAfterKill ?? 0}`, color: 'blue' },
  ])
  y += rowStep + sectionGap

  // 8. Added Damage, Magic Find, Gold Find, Stash Gold
  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Added Damage: ' : '附加伤害: ', color: 'tan' },
    { text: `${a.addedPhysDmg ?? 0}`, color: 'white' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: `${a.addedMagicMin ?? 0}-${a.addedMagicMax ?? 0}`, color: 'orange' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: `${a.addedFireMin ?? 0}-${a.addedFireMax ?? 0}`, color: 'red' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: `${a.addedColdMin ?? 0}-${a.addedColdMax ?? 0}`, color: 'blue' },
  ])
  y += rowStep

  const poisMin = a.addedPoisonMin ?? 0
  const poisMax = a.addedPoisonMax ?? 0
  const poisSec = a.addedPoisonSec ?? 0
  const poisText =
    poisMin > 0 || poisMax > 0
      ? isEn
        ? `${poisMin}-${poisMax} over ${poisSec.toFixed(1)}s`
        : `${poisMin}-${poisMax} (${poisSec.toFixed(1)}秒)`
      : '0-0'
  drawColoredSegments(ctx, font, leftX, y, [
    { text: `${a.addedLightMin ?? 0}-${a.addedLightMax ?? 0}`, color: 'yellow' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [{ text: poisText, color: 'green' }])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Magic Find: ' : '魔法装备掉率: ', color: 'tan' },
    { text: `${a.magicFind ?? 0}`, color: 'blue' },
  ])
  drawColoredSegments(ctx, font, rightX, y, [
    { text: isEn ? 'Gold Find: ' : '额外金币掉率: ', color: 'tan' },
    { text: `${a.goldFind ?? 0}`, color: 'yellow' },
  ])
  y += rowStep

  drawColoredSegments(ctx, font, leftX, y, [
    { text: isEn ? 'Stash Gold: ' : '储物箱金币: ', color: 'tan' },
    { text: `${a.stashGold ?? 0}`, color: 'yellow' },
  ])
}
