import type { BaseStatKey } from '../../../common/units/unit-types.ts'
import type {
  CharacterSheetAttributes,
  CharacterSheetPanelContext,
  DamageHandKey,
  FormattedStatBasePlusBonus,
} from './character-sheet-context.ts'
import type { D2ColorCode, D2FontRenderer } from '../font.ts'
import { DEFAULT_LAST_MONSTER_CLASS_ID_113C, computeMonsterHoverCombatStats113c } from '../../ui-model/character-sheet-helpers.ts'
import { MONSTATS_113C_ROWS } from '../../../common/units/monstats-113c-data.ts'
import { SKILL_DESC_BY_SKILL_ID } from '../../../common/data/skilldesc-table.ts'
import { lookupTbl, requireTbl } from '../../i18n/lang.ts'

/**
 * Ground Truth (`D2Client.dll 0x6FADE350`): the character sheet Attack Rating box is drawn only when the
 * skill's `SkillDesc.txt` `descatt` column selects a valid entry of the descatt dispatch table
 * (`mov ax,[skilldesc+0x14]; cmp ax,0x48; jae skip; cmp [eax*4+0x6FBA52A0],0; je skip`). Entries 1..5 are
 * populated (0x6FADD680, 0x6FAE0DB0, 0x6FADD4D0, 0x6FADF260, 0x6FADC3D0); 0 / empty never shows the box.
 */
export function doesSkillUseAttackRating(skillId: number | null | undefined): boolean {
  if (skillId === null || skillId === undefined || skillId < 0) return false
  const rec = SKILL_DESC_BY_SKILL_ID[skillId]
  if (!rec) return false
  return DESCATT_TABLE_POPULATED.has(rec.descatt)
}

/** Populated slots of the D2Client.dll descatt table at 0x6FBA52A0 (index 0 and 6..17 are null). */
const DESCATT_TABLE_POPULATED: ReadonlySet<number> = new Set([1, 2, 3, 4, 5])

/**
 * Ground Truth (`D2Client.dll 0x6FADFD30`, the character sheet attack block): the "Damage" row is drawn only when
 * `SkillDesc.txt` `descdam` selects a non-null entry of the descdam dispatch table at `0x6FBA5210`
 * (`mov ax,[skilldesc+0x12]; cmp ax,0x90; jae skip; cmp [eax*4+0x6FBA5210],0; je skip`, 0x6FADFEA4..0x6FADFEC6).
 * Entries 1..24 are populated (0x6FAE5470 .. 0x6FAE5140), 0 and 25+ are null (oracle P5.4,
 * kb/ui/oracle-client-display-113c.md §5).
 */
export function doesSkillShowDamageRow(skillId: number | null | undefined): boolean {
  if (skillId === null || skillId === undefined || skillId < 0) return false
  const rec = SKILL_DESC_BY_SKILL_ID[skillId]
  if (!rec) return false
  return rec.descdam >= 1 && rec.descdam <= 24
}

/**
 * Ground Truth (`D2Game.dll 0x6FCFDE90` `SUNITDMG_CheckToHit`):
 * Two sequential integer truncations, clamped to `[5, 95]`:
 * `arRatio = trunc(100 * ar / (ar + def))`, `chance = trunc(2 * alvl * arRatio / (alvl + dlvl))`.
 */
export function computeCharSheetHitChancePct(
  attackerAr: number,
  defenderDef: number,
  attackerLvl: number,
  defenderLvl: number,
): number {
  const alvl = Math.max(1, Math.trunc(attackerLvl || 1))
  const dlvl = Math.max(1, Math.trunc(defenderLvl || alvl))
  const ar = Math.max(0, Math.trunc(attackerAr || 0))
  const def = Math.max(0, Math.trunc(defenderDef || 0))
  const denom = ar + def
  const arRatio = denom <= 0 ? 100 : Math.trunc((100 * ar) / denom)
  const raw = Math.trunc((2 * alvl * arRatio) / (alvl + dlvl))
  return Math.max(5, Math.min(95, raw))
}

/**
 * Ground Truth (`D2Common.dll #10918` `UNITS_GetBlockRate` @ `0x6FD87BE0` & `D2Client.dll 0x6FB6C430` `#263` Weapon Block):
 * Computes total character block percentage clamped to `[0, 75]`.
 */
export function computeCharacterBlockChancePct(attrs: CharacterSheetAttributes): number {
  if (typeof attrs.blockChance === 'number' && Number.isFinite(attrs.blockChance)) {
    return Math.max(0, Math.min(75, Math.trunc(attrs.blockChance)))
  }
  if (typeof attrs.shieldBaseBlock === 'number' && attrs.shieldBaseBlock > 0) {
    const extra = Math.trunc(attrs.extraBlockPct || 0)
    const total = attrs.shieldBaseBlock + extra
    if (attrs.expansion === false) {
      return Math.max(0, Math.min(75, Math.trunc(total)))
    }
    const clvl = Math.max(1, Math.trunc(attrs.level || 1))
    const dex = Math.max(0, Math.trunc(attrs.dex || 0))
    const scaled = Math.floor((total * Math.max(0, dex - 15)) / (clvl * 2))
    return Math.max(0, Math.min(75, scaled))
  }
  if (typeof attrs.weaponBlockChance === 'number' && attrs.weaponBlockChance > 0) {
    return Math.max(0, Math.min(75, Math.trunc(attrs.weaponBlockChance)))
  }
  return 0
}

/**
 * Resolves canonical D2 1.13c resistance value color (`D2Client.dll` `0x6FB6D933..0x6FB6D955`):
 * - `displayed < 0` or (`baseDisplayed !== undefined && displayed < baseDisplayed`) -> `'red'`
 * - `baseDisplayed !== undefined && displayed > baseDisplayed` -> `'blue'` (preserved even when capped!)
 * - `displayed >= maxCap` -> `'gold'` (only when not blue)
 * - otherwise -> `'white'`
 */
export function resolveResistanceValueColor(
  displayed: number,
  maxCap: number = 75,
  baseDisplayed?: number,
): D2ColorCode {
  if (displayed < 0) return 'red'
  if (baseDisplayed !== undefined) {
    if (displayed < baseDisplayed) return 'red'
    if (displayed > baseDisplayed) return 'blue'
  }
  if (displayed >= maxCap) return 'gold'
  return 'white'
}

/**
 * Formats a character primary attribute as `base+bonus` (`x+y`, or `x-y` when reduced by curses/debuffs).
 */
export function formatStatBasePlusBonus(total: number, base: number): FormattedStatBasePlusBonus {
  const safeTotal = Math.round(total)
  const safeBase = Math.round(base)
  const bonus = safeTotal - safeBase
  let text: string
  let color: D2ColorCode
  if (bonus > 0) {
    text = `${safeBase}+${bonus}`
    color = 'blue'
  } else if (bonus < 0) {
    text = `${safeBase}-${Math.abs(bonus)}`
    color = 'red'
  } else {
    text = `${safeBase}+0`
    color = 'white'
  }
  const font: 'font8' | 'font6' = text.length >= 6 ? 'font6' : 'font8'
  return { text, font, color }
}

export const CHAR_PANEL_ORIGIN = { x: 80, y: 60, width: 320, height: 432 } as const

export const CHAR_CLOSE_BTN_BOUNDS = { x: 80 + 128, y: 60 + 388, w: 32, h: 32 } as const

export const CHAR_ADV_STATS_BTN_BOUNDS = { x: 80 + 92, y: 60 + 388, w: 32, h: 32 } as const

export const CHAR_ADV_STATS_PANEL_BOUNDS = { x: 80 + 6, y: 60 + 6, w: 308, h: 376 } as const

/** Clamp a batch-5 stat allocation request (`Shift+Click` or touch `[+5]`) to `0..5`. */
export function clampBatch5StatCount(statPoints: number): number {
  if (!Number.isFinite(statPoints) || statPoints <= 0) return 0
  return Math.max(0, Math.min(5, Math.floor(statPoints)))
}

/**
 * Stat allocation `+` button cells: the same native 30x30 `Panel\Level.dc6` cells as the
 * control-bar buttons, vertically centered on the attribute text row — the `font8` label
 * baseline sits at y = 94/156/242/304 (panel space) with its visible ink center ~4px above
 * the baseline, so the 30px cell top lands at baseline - 19.
 */
export const STAT_ALLOC_BUTTONS: Readonly<Record<BaseStatKey, { x: number; y: number; w: number; h: number }>> = {
  str: { x: 80 + 122, y: 60 + 75, w: 30, h: 30 },
  dex: { x: 80 + 122, y: 60 + 137, w: 30, h: 30 },
  vit: { x: 80 + 122, y: 60 + 223, w: 30, h: 30 },
  ene: { x: 80 + 122, y: 60 + 285, w: 30, h: 30 },
}

export const STAT_BATCH5_BUTTONS: Readonly<Record<BaseStatKey, { x: number; y: number; w: number; h: number }>> = {
  str: { x: 80 + 84, y: 60 + 106, w: 34, h: 28 },
  dex: { x: 80 + 84, y: 60 + 168, w: 34, h: 28 },
  vit: { x: 80 + 84, y: 60 + 254, w: 34, h: 28 },
  ene: { x: 80 + 84, y: 60 + 316, w: 34, h: 28 },
}

export const STAT_ROW_BOUNDS: Readonly<Record<BaseStatKey, { x: number; y: number; w: number; h: number }>> = {
  str: { x: 80 + 12, y: 60 + 78, w: 140, h: 30 },
  dex: { x: 80 + 12, y: 60 + 140, w: 140, h: 30 },
  vit: { x: 80 + 12, y: 60 + 226, w: 140, h: 30 },
  ene: { x: 80 + 12, y: 60 + 288, w: 140, h: 30 },
}

export const DAMAGE_ROW_BOUNDS: Readonly<Record<DamageHandKey, { x: number; y: number; w: number; h: number }>> = {
  left: { x: 80 + 160, y: 60 + 76, w: 152, h: 24 },
  right: { x: 80 + 160, y: 60 + 101, w: 152, h: 25 },
}

/**
 * Remaining Stat Points section (below Energy, panel space y 341..362). The 1.13c
 * client composites this at runtime with two sunken D2Win beveled slots — they are
 * NOT part of the `invchar6.dc6` art (that region is plain stone) and their widths
 * differ (79 vs 38), so vanilla draws them programmatically rather than from a
 * sprite: a wide banner behind the two stacked red `strchrstat`/`strchrrema` lines
 * and a narrower counter socket whose number is WHITE (red is only the label text).
 * Bounds measured from a live 1.13c capture anchored on the four `+` button rows.
 */
export const STAT_POINTS_BANNER_BOUNDS = { x: 80 + 5, y: 60 + 341, w: 79, h: 21 } as const

export const STAT_POINTS_NUMBER_BOX_BOUNDS = { x: 80 + 85, y: 60 + 341, w: 38, h: 21 } as const

/**
 * Sunken gold-railed slot, drawn programmatically exactly like the 1.13c D2Win
 * beveled rects the client uses for the stat-points banner/counter. Rail and
 * interior colors are sampled from the sibling value slots that ARE baked into
 * `invchar6.dc6` (e.g. the Energy row slot at panel-rel (55, 292)):
 * top rail rgb(172,156,100), interior rgb(4,4,4), an inner light line
 * rgb(172,172,172) above the bottom rail rgb(140,124,80).
 */
export function drawStatPointsSunkenSlot(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  ctx.fillStyle = '#040404'
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = '#ac9c64'
  ctx.fillRect(x, y, w, 1)
  ctx.fillStyle = '#acacac'
  ctx.fillRect(x, y + h - 2, w, 1)
  ctx.fillStyle = '#8c7c50'
  ctx.fillRect(x, y + h - 1, w, 1)
}

/**
 * Neutral, not-ready character attributes. Every field is filled from server packets
 * (`ClientWorld.self`) by `HudModel.syncFromWorld()`; nothing is pre-seeded with demo values.
 */
export function createEmptyCharacterAttributes(): CharacterSheetAttributes {
  return {
    name: '',
    classNameZh: '',
    classNameEn: '',
    level: 0,
    xp: 0,
    nextLevelXp: 0,
    str: 0,
    dex: 0,
    vit: 0,
    ene: 0,
    statPoints: 0,
    baseMaxHp: 0,
    baseMaxMana: 0,
    baseMaxStamina: 0,
    defense: 0,
    attackRating: 0,
    fireRes: 0,
    coldRes: 0,
    lightRes: 0,
    poisRes: 0,
  }
}

export function formatVanillaHoverTooltipLines(panel: CharacterSheetPanelContext): string[] {
  if (!panel.hoveredElement) return []
  const clvl = Math.max(1, Math.trunc(panel.attrs.level || 1))
  const diff = panel.attrs.difficulty ?? 0
  const monOpts = {
    expansion: panel.attrs.expansion,
    ladder: panel.attrs.ladder,
    gameType: panel.attrs.gameType,
  }
  const hoverStats = computeMonsterHoverCombatStats113c(
    panel.attrs.lastMonsterClassId ?? DEFAULT_LAST_MONSTER_CLASS_ID_113C,
    diff,
    monOpts,
  )
  const defStats = computeMonsterHoverCombatStats113c(
    panel.attrs.lastDefenseMonsterClassId ?? panel.attrs.lastMonsterClassId ?? DEFAULT_LAST_MONSTER_CLASS_ID_113C,
    diff,
    monOpts,
  )
  const resolveMonName = (explicit: string | undefined, fallbackKey: string | undefined): string => {
    if (explicit && explicit.trim().length > 0) return explicit.trim()
    if (fallbackKey) return lookupTbl(fallbackKey, panel.lang) ?? ''
    return ''
  }

  if (panel.hoveredElement === 'close') {
    return [requireTbl('strClose', panel.lang)]
  }
  if (panel.hoveredElement === 'advStats') {
    return [panel.lang === 'ENG' ? 'Advanced Stats' : '更多属性']
  }
  if (panel.hoveredElement === 'defense') {
    // D2Client.dll 0x6FB6C520: uses [0x6FBA218C] (defaults to 0x13 fallen1), adds STAT_ARMORCLASS_VS_HTH (33).
    const defMonLvl = Math.max(1, Math.trunc(panel.attrs.lastDefenseMonsterLevel ?? panel.attrs.lastMonsterLevel ?? defStats?.level ?? 1))
    const defMonName = resolveMonName(panel.attrs.lastDefenseMonsterName ?? panel.attrs.lastMonsterName, defStats?.nameKey)
    const monAr = panel.attrs.lastMonsterAttackRating ?? defStats?.attackRating ?? 0
    const effDef = (panel.attrs.defense ?? 0) + (panel.attrs.defenseVsHth ?? 0)
    const monHitPct = computeCharSheetHitChancePct(monAr, effDef, defMonLvl, clvl)
    const blockPct = computeCharacterBlockChancePct(panel.attrs)
    if (blockPct > 0) {
      const raw = requireTbl('patchstring#105', panel.lang)
        .replace('%d', String(blockPct))
        .replace('%s', defMonName)
        .replace('%d', String(monHitPct))
      return raw.split(/\r?\n/).filter(line => line.length > 0)
    }
    const raw = requireTbl('patchstring#104', panel.lang)
      .replace('%s', defMonName)
      .replace('%d', String(monHitPct))
    return raw.split(/\r?\n/).filter(line => line.length > 0)
  }
  if (panel.hoveredElement === 'leftAr' || panel.hoveredElement === 'rightAr') {
    const skillId =
      panel.hoveredElement === 'leftAr'
        ? (panel.attrs.leftSkillId ?? 0)
        : (panel.attrs.rightSkillId ?? 0)
    if (!doesSkillUseAttackRating(skillId)) return []
    const ar =
      panel.hoveredElement === 'leftAr'
        ? (panel.attrs.leftAttackRating ?? panel.attrs.leftAR ?? panel.attrs.attackRating)
        : (panel.attrs.rightAttackRating ?? panel.attrs.rightAR ?? panel.attrs.attackRating)
    // D2Client.dll 0x6FB6CB97 (`if (!nAttackRating) return 0`) -> 0x6FB6C9B8 (`if (!hitPct) suppress`):
    // suppress the AR hover box when attack rating is 0 (e.g. throwing potion or non-AR attack).
    if (!Number.isFinite(ar) || ar <= 0) return []
    const atkMonLvl = Math.max(1, Math.trunc(panel.attrs.lastMonsterLevel ?? hoverStats?.level ?? 1))
    const atkMonName = resolveMonName(panel.attrs.lastMonsterName, hoverStats?.nameKey)
    const hoverMonRow =
      MONSTATS_113C_ROWS[panel.attrs.lastMonsterClassId ?? DEFAULT_LAST_MONSTER_CLASS_ID_113C]
    const isDemon = panel.attrs.lastMonsterIsDemon ?? Boolean(hoverMonRow?.isDemon)
    const isUndead =
      panel.attrs.lastMonsterIsUndead ?? Boolean(hoverMonRow?.isLUndead || hoverMonRow?.isHUndead)
    const isBossOrUnique =
      panel.attrs.lastMonsterIsBossOrUnique ?? Boolean(hoverMonRow?.boss || hoverMonRow?.primeevil)
    const isMerc = Boolean(panel.attrs.lastMonsterIsMerc)
    const isPlayer = Boolean(panel.attrs.lastMonsterIsPlayer)
    let hitPct: number
    if (panel.attrs.lastMonsterIsRunning) {
      // Running target auto-hit (D2Game.dll 0x6FCFB790).
      hitPct = 100
    } else {
      let effAr = ar
      let effDef = panel.attrs.lastMonsterDefense ?? hoverStats?.defense ?? 0
      // D2Game.dll 0x6FCFB1F0: +AR vs Demon (stat 123) and +AR vs Undead (stat 124) add to base AR before %AR.
      const flatRaceAr = (isDemon ? (panel.attrs.arVsDemon ?? 0) : 0) + (isUndead ? (panel.attrs.arVsUndead ?? 0) : 0)
      if (flatRaceAr !== 0) {
        const arPct = panel.attrs.arPctBonus ?? 0
        effAr += flatRaceAr + Math.trunc((flatRaceAr * arPct) / 100)
      }
      // ITD (stat 115) zeroes defense vs normal non-boss/non-unique/non-player/non-merc monsters.
      if (panel.attrs.ignoreTargetDefense && !isBossOrUnique && !isMerc && !isPlayer) {
        effDef = 0
      }
      // -% Target Defense (stat 116), halved vs bosses/uniques/players/mercs.
      let tdPct = Math.trunc(panel.attrs.targetDefensePct ?? 0)
      if (tdPct > 0) {
        if (isBossOrUnique || isMerc || isPlayer) tdPct = Math.trunc(tdPct / 2)
        const clampedTd = Math.max(0, Math.min(100, tdPct))
        effDef -= Math.trunc((effDef * clampedTd) / 100)
      }
      if (effDef < 0) {
        effAr -= effDef
        effDef = 0
      }
      if (effAr < 0) {
        effDef -= effAr
        effAr = 0
      }
      hitPct = computeCharSheetHitChancePct(effAr, effDef, clvl, atkMonLvl)
    }
    const header = requireTbl('StrChr20', panel.lang)
    const detail = requireTbl('patchstring#103', panel.lang)
      .replace('%s', atkMonName)
      .replace('%d', String(hitPct))
    return [header, detail]
  }
  return []
}

export function drawVanillaHoverTooltip(
  panel: CharacterSheetPanelContext,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  ox: number,
  oy: number,
): void {
  const lines = panel.formatVanillaHoverTooltipLines()
  if (lines.length === 0) return
  const maxW = lines.reduce((acc, line) => Math.max(acc, font.measureText(line, 'font16')), 0)
  const boxW = Math.max(44, maxW + 16)
  const lineH = 16
  const boxH = lines.length * lineH + 8
  const centerX =
    panel.hoveredElement === 'close'
      ? ox + 143
      : panel.hoveredElement === 'advStats'
        ? ox + 108
        : panel.hoveredElement === 'defense'
          ? ox + 239
          : ox + 241
  const anchorY =
    panel.hoveredElement === 'close' || panel.hoveredElement === 'advStats'
      ? oy + 385
      : panel.hoveredElement === 'defense'
        ? oy + 190
        : panel.hoveredElement === 'rightAr'
          ? oy + 164
          : oy + 138
  const boxX = Math.max(ox + 4, Math.min(ox + 316 - boxW, Math.round(centerX - boxW / 2)))
  const boxY = anchorY - boxH
  ctx.fillStyle = 'rgba(0, 0, 0, 0.85)'
  ctx.fillRect(boxX, boxY, boxW, boxH)
  for (let i = 0; i < lines.length; i++) {
    font.drawText(ctx, lines[i]!, boxX + Math.round(boxW / 2), boxY + 15 + i * lineH, {
      font: 'font16',
      color: 'white',
      align: 'center',
    })
  }
}
