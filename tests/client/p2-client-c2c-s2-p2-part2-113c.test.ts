/**
 * Wave C2c (#2183 part 2, closing #2183 and cli-s2):
 * Comprehensive deterministic regression suite covering all 63 findings across all 4 groups:
 * - Batch 1 (`C2-CharSheet-StatEngine-SkillDesc`, 13 findings)
 * - Batch 2 (`C2-D2Win-Font-Palette-Frontend`, 16 findings)
 * - Batch 3 (`C2-QuestLog-Waypoint-Automap`, 14 findings)
 * - Batch 4 (`C2-UI-Core-Panel-HUD`, 20 findings)
 */

import { describe, expect, it, vi } from 'vitest'
import { AutomapView } from '../../src/client/automap/automap-view.ts'
import { isAreaSpeechQuestActive113c } from '../../src/client/audio/d2gs-play-sound-113c.ts'
import { CommandMapper, ViewportCamera } from '../../src/client/input/command-mapper.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { resolvePanelCameraShiftFlags113c } from '../../src/client/session/session-render-builder.ts'
import {
  computeCombatStats,
  selectSkillWeapon,
  wieldType,
  type CombatArmItem,
  type CombatInput,
  type CombatSkillInput,
  type CombatWeaponRow,
} from '../../src/client/ui-model/combat-stats.ts'
import { clientUnitToMonsterTargetInfo } from '../../src/client/ui-model/hud-item-adapter.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import {
  CharacterSheetPanel,
  doesSkillShowDamageRow,
  doesSkillUseAttackRating,
} from '../../src/client/ui/character-sheet.ts'
import { ControlBarHud } from '../../src/client/ui/control-bar.ts'
import {
  ALL_D2WIN_FONT_NAMES_113C,
  D2FontRenderer,
  FONT_TBL_NHEIGHT_113C,
  MONSTER_INDICATOR_CELL_SIZE_113C,
  MONSTER_INDICATOR_FRAME_COUNT_113C,
  binarySearchGlyph113c,
  computeBlockHeight113c,
  computeFontMetrics113c,
  lookupGlyph113c,
  parseFontTblMetrics,
  resolveFontLocaleTuple113c,
  resolvePl2TextShiftRgb113c,
  type FontAtlasMeta,
} from '../../src/client/ui/font.ts'
import {
  GlobesHud,
  LIFE_GLOBE_BOUNDS,
  MANA_GLOBE_BOUNDS,
  SHOW_HP_TEXT_STORAGE_KEY,
  SHOW_MP_TEXT_STORAGE_KEY,
} from '../../src/client/ui/globes.ts'
import { SkillHotkeysHud } from '../../src/client/ui/hotkeys.ts'
import {
  HudManager,
  isUiBlockedInClassic113c,
  resolveLoadingScreenPath113c,
} from '../../src/client/ui/hud-manager.ts'
import { isPointInterceptedByHud } from '../../src/client/ui/hud-input-router.ts'
import {
  AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C,
  AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C,
  AUTOMAP_MAP_INDEX_BYTES_113C,
  AUTOMAP_MAP_INDEX_MAGIC_113C,
  AUTOMAP_REVEAL_DISTANCE_THRESHOLD,
  AUTOMAP_TILE_SEEN_FLAG_113C,
  Minimap,
  computeAutomapRevealDistance,
  decodeAutomapMapIndex113c,
  encodeAutomapMapIndex113c,
  loadAutomapLayerFromBuffer113c,
  openAutomapSeedSlot113c,
  resolveAutomapLayerId113c,
  resolveAutomapSheetName,
  saveAutomapLayerToBuffer113c,
  type AutomapPersistenceStorage113c,
} from '../../src/client/ui/minimap.ts'
import {
  buildMonsterHoverSubtext,
  hitTestEscapeMenu,
} from '../../src/client/ui/panels/escape-monster-tooltip.ts'
import {
  activateEscapeSubmenuRow,
  adjustEscapeSubmenuHorizontal,
  computeOptionsSubmenuLayout,
  drawOptionsSubmenu,
  enterEscapeMenuScreen,
  handleEscapeSubmenuMouseMove,
  moveEscapeSubmenuSelection,
} from '../../src/client/ui/panels/escape-options-menu.ts'
import { CLASSIC_WAYPOINT_TAB_LAYOUT } from '../../src/client/ui/panels/panel-layout-constants.ts'
import { SkillTreePanel } from '../../src/client/ui/skill-tree-panel.ts'
import { UI_113C } from '../../src/common/ui/ui-policy-113c.ts'
import { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'
import {
  getActiveActForStateColorshifts113c,
  setActiveActForStateColorshifts113c,
} from '../../src/client/view/unit-drawables.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { StatList } from '../../src/client/world/stat-list.ts'
import {
  A2Q6_TRUE_TOMB_TEXT_KEY,
  BAAL_THRONE_CLIENT_MONSTER_UNIT_ID_BASE_113C,
  QUEST_ICON_FILES_113C,
  QuestLogState,
  clampQuestActTab113c,
  hitTestQuestActTab113c,
  isQuestActTabUnlocked113c,
  trueTombSymbolFrame113c,
} from '../../src/client/world/quest-log-state.ts'
import { encodeTbl } from '../../src/baker/io/tbl-writer.ts'
import { wrapChatText113c } from '../../src/common/chat/chat-113c.ts'
import { SKILLS_BY_ID } from '../../src/common/data/skills-catalog.ts'
import {
  decodePl2,
  getColorShiftTable113c,
  getRedTransformForAct113c,
  getReviveTransformForAct113c,
  synthesizeBrightenShift113c,
  synthesizeRedOnlyShift113c,
  type Pl2,
} from '../../src/common/formats/pl2.ts'
import { TblError, computeTblCrc16, decodeTbl } from '../../src/common/formats/tbl.ts'
import {
  CONTRAST_MAX_113C,
  CONTRAST_SLIDER_STEPS_113C,
  GAMMA_MAX_113C,
  GAMMA_MIN_113C,
  GAMMA_SLIDER_STEPS_113C,
  buildFogGammaRamp113c,
  contrastFromSliderStep113c,
  gammaFromSliderStep113c,
  sliderStepFromContrast113c,
  sliderStepFromGamma113c,
} from '../../src/common/gfx/gamma-contrast-113c.ts'
import {
  calculateDetailedDamage,
  createInitialState,
  evaluateSkillDescDam,
} from '../../src/common/skills/skill-calc-engine.ts'
import { buildSkillTooltipLines } from '../../src/common/skills/skill-tooltip-builder.ts'
import {
  KINSOKU_NO_LINE_START_113C,
  formatInt32WithCommas113c,
  formatUint32WithCommas113c,
  isLineBreak113c,
  isWhitespace113c,
  normalizeD2LangCode113c,
  wordWrap113c,
} from '../../src/common/ui/d2lang-text-113c.ts'

// ─── Shared Test Helpers ─────────────────────────────────────────────────────────────────────────────

function makeSkillInput(id: number, overrides: Partial<CombatSkillInput> = {}): CombatSkillInput {
  return {
    id,
    level: 5,
    weapSel: 0,
    kick: false,
    srcDam: 128,
    itypeA1: '',
    itypeA1IsThrown: false,
    range: 'h2h',
    toHitPercent: 0,
    damagePercent: 0,
    skillPhysical256: { min: 0, max: 0 },
    spellDamage: null,
    ...overrides,
  }
}

function makeWeaponArm(overrides: {
  code: string
  types: readonly string[]
  weapon: Partial<CombatWeaponRow>
  canBeEquipped?: boolean
  localStats?: Record<number, number>
}): CombatArmItem {
  const typeSet = new Set(overrides.types)
  const statMap = overrides.localStats ?? {}
  return {
    component: 5,
    ethereal: false,
    canBeEquipped: overrides.canBeEquipped ?? true,
    isType: (t: string) => typeSet.has(t),
    weapon: {
      code: overrides.code,
      minDam: 10,
      maxDam: 20,
      twoHandMinDam: 0,
      twoHandMaxDam: 0,
      minMisDam: 0,
      maxMisDam: 0,
      twoHanded: false,
      oneOrTwoHanded: false,
      throwable: typeSet.has('thro'),
      weaponClass: '1hs',
      strBonus: 100,
      dexBonus: 0,
      ...overrides.weapon,
    },
    localRaw: (statId: number) => statMap[statId] ?? 0,
  }
}

function makeCombatInput(overrides: Partial<CombatInput>): CombatInput {
  return {
    charClass: 'bar',
    clvl: 30,
    toHitFactor: 20,
    strength: 100,
    dexterity: 80,
    dexterityWithoutStates: 80,
    lists: [],
    rightArm: null,
    leftArm: null,
    primaryArm: null,
    boots: null,
    masteries: [],
    isDamageRelated: () => false,
    hasStateColorFlag: () => false,
    leftSkill: makeSkillInput(0),
    rightSkill: makeSkillInput(0),
    ...overrides,
  }
}

function createMockCtx() {
  const fillRects: Array<{ x: number; y: number; w: number; h: number; fillStyle: string; alpha: number }> = []
  const drawImages: Array<{ img: unknown; args: number[]; alpha: number }> = []
  const strokeRects: Array<{ x: number; y: number; w: number; h: number }> = []
  const clipRects: Array<{ x: number; y: number; w: number; h: number }> = []
  const alphaStack: number[] = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    shadowBlur: 0,
    save: vi.fn(function (this: { globalAlpha: number }) {
      alphaStack.push(this.globalAlpha)
    }),
    restore: vi.fn(function (this: { globalAlpha: number }) {
      if (alphaStack.length > 0) this.globalAlpha = alphaStack.pop()!
    }),
    beginPath: vi.fn(),
    rect: vi.fn((x: number, y: number, w: number, h: number) => {
      clipRects.push({ x, y, w, h })
    }),
    clip: vi.fn(),
    fillRect: vi.fn(function (this: { fillStyle: string; globalAlpha: number }, x: number, y: number, w: number, h: number) {
      fillRects.push({ x, y, w, h, fillStyle: this.fillStyle, alpha: this.globalAlpha })
    }),
    strokeRect: vi.fn((x: number, y: number, w: number, h: number) => {
      strokeRects.push({ x, y, w, h })
    }),
    drawImage: vi.fn(function (this: { globalAlpha: number }, img: unknown, ...args: number[]) {
      drawImages.push({ img, args, alpha: this.globalAlpha })
    }),
    fillText: vi.fn(),
    measureText: vi.fn((t: string) => ({ width: t.length * 7 })),
    translate: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
  } as unknown as CanvasRenderingContext2D
  return { ctx, fillRects, drawImages, strokeRects, clipRects }
}

function createTrackingFont() {
  const calls: Array<{
    text: string
    x: number
    y: number
    opts?: { font?: string; color?: string; align?: string; shadow?: boolean }
  }> = []
  const font = {
    drawText: vi.fn((_ctx: unknown, text: string, x: number, y: number, opts?: any) => {
      calls.push({ text, x, y, opts })
    }),
    measureText: vi.fn((text: string) => text.replace(/ÿc[0-9a-z]/g, '').length * 7),
    measureRawWidth113c: vi.fn((text: string) => text.length * 7),
    measureRawWidthN113c: vi.fn((text: string, n: number) => Math.min(text.length, n) * 7),
    getLineHeight: vi.fn(() => FONT_TBL_NHEIGHT_113C.font16),
  } as unknown as D2FontRenderer & { calls: typeof calls }
  return Object.assign(font, { calls })
}

function buildMinimalWooTbl(
  glyphs: ReadonlyArray<{ code: number; width: number; height?: number; frame?: number }>,
  nHeight = 10,
  nWidth = 10,
): Uint8Array {
  const buf = new Uint8Array(12 + glyphs.length * 14)
  buf[0] = 0x57 // W
  buf[1] = 0x6f // o
  buf[2] = 0x6f // o
  buf[3] = 0x21 // !
  buf[4] = 0x01
  buf[8] = glyphs.length & 0xff
  buf[9] = (glyphs.length >> 8) & 0xff
  buf[10] = nHeight & 0xff
  buf[11] = nWidth & 0xff
  for (let i = 0; i < glyphs.length; i += 1) {
    const g = glyphs[i]!
    const off = 12 + i * 14
    buf[off] = g.code & 0xff
    buf[off + 1] = (g.code >> 8) & 0xff
    buf[off + 3] = g.width & 0xff
    buf[off + 4] = (g.height ?? nHeight) & 0xff
    const fr = g.frame ?? i
    buf[off + 8] = fr & 0xff
    buf[off + 9] = (fr >> 8) & 0xff
  }
  return buf
}

// ===================================================================================================
// BATCH 1: C2-CharSheet-StatEngine-SkillDesc (13 findings)
// ===================================================================================================

describe('Wave C2c Batch 1: CharSheet AR/descdam, Skill Tooltip, Speedbar, Escape & Belt Parity (13 findings)', () => {
  it('0x6FADD4D0, 0x6FADD500 & 0x6FADD680: descatt[3] Throw, EvalDualWieldPair broken-item filter & descatt[1] single-wep AR', () => {
    const sword = makeWeaponArm({
      code: 'swd',
      types: ['swor', 'mele', 'weap'],
      weapon: { minDam: 12, maxDam: 24 },
      localStats: { [19]: 40 },
    })
    const javelin = makeWeaponArm({
      code: 'jav',
      types: ['jave', 'thro', 'mele', 'weap'],
      weapon: { minDam: 6, maxDam: 14, minMisDam: 8, maxMisDam: 18 },
      localStats: { [19]: 30 },
    })
    const brokenSword = makeWeaponArm({
      code: 'swd',
      types: ['swor', 'mele', 'weap'],
      weapon: { minDam: 50, maxDam: 90 },
      canBeEquipped: false,
    })

    const throwingPotion = makeWeaponArm({
      code: 'opl',
      types: ['tpot', 'thro', 'weap'],
      weapon: { minDam: 1, maxDam: 2, minMisDam: 5, maxMisDam: 10, throwable: true },
      localStats: { [19]: 30 },
    })

    // 0x6FADD500: EvalDualWieldPair skips disabled/broken arm and throwing potions (`tpot`)
    const disabledDual = makeCombatInput({
      rightArm: brokenSword,
      leftArm: sword,
      primaryArm: 'left',
      leftSkill: makeSkillInput(0),
      rightSkill: makeSkillInput(133),
    })
    expect(selectSkillWeapon(disabledDual, makeSkillInput(0))).toBe('left')

    // 0x6FADD4D0: descatt[3] (#2 Throw) zeroes AR for throwing potions (`tpot`, 0x26) & gates throwing mastery on state 78
    const throwPotionStats = computeCombatStats(
      makeCombatInput({
        rightArm: throwingPotion,
        primaryArm: 'right',
        leftSkill: makeSkillInput(2, { itypeA1: 'thro', itypeA1IsThrown: true, range: 'rng' }),
      }),
    )
    expect(doesSkillUseAttackRating(2)).toBe(true)
    expect(throwPotionStats.left.attackRating).toBe(0)

    const throwNoMasteryState = computeCombatStats(
      makeCombatInput({
        charClass: 'bar',
        rightArm: javelin,
        primaryArm: 'right',
        masteries: [{ statId: 345, itemType: 'thro', value: 100 }],
        hasState: () => false,
        leftSkill: makeSkillInput(2, { itypeA1: 'thro', itypeA1IsThrown: true, range: 'rng' }),
      }),
    )
    const throwWithMasteryState = computeCombatStats(
      makeCombatInput({
        charClass: 'bar',
        rightArm: javelin,
        primaryArm: 'right',
        masteries: [{ statId: 345, itemType: 'thro', value: 100 }],
        hasState: (st: number) => st === 78,
        leftSkill: makeSkillInput(2, { itypeA1: 'thro', itypeA1IsThrown: true, range: 'rng' }),
      }),
    )
    expect(throwWithMasteryState.left.attackRating).toBeGreaterThan(throwNoMasteryState.left.attackRating)

    // A-M4: #4 Left Hand Throw (`descatt[4]`, `0x6FADF260 -> 0x6FADC4F0`) does NOT gate throwing mastery on state 78
    const leftThrowNoState = computeCombatStats(
      makeCombatInput({
        charClass: 'bar',
        rightArm: javelin,
        primaryArm: 'right',
        masteries: [{ statId: 345, itemType: 'thro', value: 100 }],
        hasState: () => false,
        leftSkill: makeSkillInput(4, { itypeA1: 'thro', itypeA1IsThrown: true, range: 'rng' }),
      }),
    )
    const leftThrowWithState = computeCombatStats(
      makeCombatInput({
        charClass: 'bar',
        rightArm: javelin,
        primaryArm: 'right',
        masteries: [{ statId: 345, itemType: 'thro', value: 100 }],
        hasState: (st: number) => st === 78,
        leftSkill: makeSkillInput(4, { itypeA1: 'thro', itypeA1IsThrown: true, range: 'rng' }),
      }),
    )
    expect(leftThrowNoState.left.attackRating).toBe(leftThrowWithState.left.attackRating)
    expect(leftThrowNoState.left.attackRating).toBeGreaterThan(throwNoMasteryState.left.attackRating)

    // 0x6FADD680: descatt[1] finishing move adds stat 325 (`progressive_tohit`) & tints AR blue
    const finisherWithCharges = computeCombatStats(
      makeCombatInput({
        charClass: 'ass',
        rightArm: sword,
        primaryArm: 'right',
        lists: [{ kind: 'state', get: (st: number) => (st === 325 ? 150 : 0) }],
        leftSkill: makeSkillInput(255, { finishing: true, range: 'h2h' }),
      }),
    )
    expect(finisherWithCharges.left.attackRatingColor).toBe('blue')
    expect(finisherWithCharges.left.attackRating).toBeGreaterThan(0)
  })

  it('0x6FAE0DB0 & 0x6FAE4AB0: descatt[2] Attack/Zeal/DoubleSwing AR and descdam[19] dual-wield hands', () => {
    const bastardR = makeWeaponArm({
      code: 'bsw',
      types: ['swor', 'mele', 'weap'],
      weapon: { minDam: 10, maxDam: 20, twoHandMinDam: 20, twoHandMaxDam: 30, oneOrTwoHanded: true },
      localStats: { [19]: 100 },
    })
    const bastardL = makeWeaponArm({
      code: 'bsw',
      types: ['swor', 'mele', 'weap'],
      weapon: { minDam: 20, maxDam: 40, twoHandMinDam: 30, twoHandMaxDam: 50, oneOrTwoHanded: true },
      localStats: { [19]: 250 },
    })
    const input = makeCombatInput({
      charClass: 'bar',
      rightArm: bastardR,
      leftArm: bastardL,
      primaryArm: 'right',
      leftSkill: makeSkillInput(0),
      rightSkill: makeSkillInput(133, { level: 10, weapSel: 3 }), // Double Swing (descatt[2] & descdam[19])
    })
    expect(wieldType(input)).toBe(1)
    const stats = computeCombatStats(input)
    expect(stats.left.attackRating).toBeGreaterThan(0)
    expect(stats.right.attackRating).toBeGreaterThan(0)
    expect(stats.right.damage.physMin).toBeGreaterThan(0)
    expect(stats.right.damage.physMax).toBeGreaterThanOrEqual(stats.right.damage.physMin)
    expect(stats.right.secondaryDamage).toBeDefined()

    // 0x6FAE0DB0: newly added single-hand-damage descatt[2] skills (#143 Leap Attack, #106 Zeal) populate dual AR boxes
    // (stat 19 `tohit` is Damagerelated=1 in ItemStatCost.txt so right arm +100 and left arm +250 stay isolated per hand!)
    for (const skillId of [143, 106, 152, 232, 233]) {
      const dualAr = computeCombatStats(
        makeCombatInput({
          charClass: 'bar',
          rightArm: bastardR,
          leftArm: bastardL,
          primaryArm: 'right',
          isDamageRelated: (statId: number) => statId === 19,
          leftSkill: makeSkillInput(skillId, { level: 5 }),
        }),
      )
      expect(dualAr.left.attackRatingTop).toBeDefined()
      expect(dualAr.left.attackRatingBottom).toBeDefined()
      expect(dualAr.left.attackRatingBottom).toBeGreaterThan(dualAr.left.attackRatingTop!)
    }

    // True server preview: descdam[19] single-hand fallback preserves skill physical & elemental damage
    const singleHandDoubleSwing = computeCombatStats(
      makeCombatInput({
        charClass: 'bar',
        rightArm: bastardR,
        leftArm: null,
        primaryArm: 'right',
        lists: [{ kind: 'item', get: (st: number) => (st === 48 ? 10 : st === 49 ? 20 : 0) }],
        leftSkill: makeSkillInput(133, {
          level: 10,
          weapSel: 3,
          skillPhysical256: { min: 50 << 8, max: 100 << 8 },
          skillElemMin: 30,
          skillElemMax: 60,
          skillElemType: 'ltng',
        }),
      }),
    )
    expect(singleHandDoubleSwing.left.formulaBreakdown.skillPhysMin).toBe(50)
    expect(singleHandDoubleSwing.left.formulaBreakdown.skillPhysMax).toBe(100)
    expect(singleHandDoubleSwing.left.formulaBreakdown.skillElemMin).toBe(30)
    expect(singleHandDoubleSwing.left.damageColor).toBe('red') // 0x6FAE0E30 gear fire (48/49) colors red
  })

  it('0x6FAE07B0 & 0x6FAE5140: descdam[8]/descdam[9] spell colors (Blaze/FireWall/Firestorm) and descdam[24] Blade Fury 2H SrcDam', () => {
    // 0x6FAE07B0: Inferno (#41) keeps 256ths precision before stream scaling (* 25 / ddamCalc2 >> 8)
    const sorc = createInitialState('sor')
    sorc.hardPoints[41] = 10 // Inferno
    sorc.hardPoints[37] = 10 // Warmth synergy
    sorc.hardPoints[61] = 5  // Fire Mastery
    const infernoSkill = SKILLS_BY_ID[41]!
    const detailed = calculateDetailedDamage(sorc, infernoSkill, 10)
    expect(detailed.withSynergyMin256).toBeDefined()
    expect(detailed.streamFramesFactor).toBe(25)
    expect(detailed.streamDivisor).toBe(1)

    // A-I1 (`0x6FAE5070`): ALL descdam[9] skills (#46 Blaze, #51 Fire Wall, #225 Firestorm) color fire damage red
    for (const fireSpellId of [46, 51, 225]) {
      const spellRes = computeCombatStats(
        makeCombatInput({
          charClass: 'sor',
          rightSkill: makeSkillInput(fireSpellId, {
            srcDam: 0,
            spellDamage: { min: 40, max: 60 },
            skillElemType: 'fire',
          }),
        }),
      )
      expect(spellRes.right.damageColor).toBe('red')
    }

    // 0x6FAE5140: Blade Fury (#266) is descdam[24] -> unhalved 2H SrcDam (96) + elemental color via computeCombatStats
    expect(doesSkillShowDamageRow(266)).toBe(true)
    const asn = createInitialState('ass')
    asn.hardPoints[266] = 10
    const bfEval = evaluateSkillDescDam(asn, SKILLS_BY_ID[266]!, 10)
    expect(bfEval).not.toBeNull()

    const twoHandSword = makeWeaponArm({
      code: 'gsd',
      types: ['swor', 'mele', 'weap'],
      weapon: {
        minDam: 20,
        maxDam: 40,
        twoHandMinDam: 40,
        twoHandMaxDam: 80,
        twoHanded: true,
        weaponClass: '2hs',
      },
    })
    const bf2h = computeCombatStats(
      makeCombatInput({
        charClass: 'ass',
        rightArm: twoHandSword,
        primaryArm: 'right',
        lists: [{ kind: 'item', get: (st: number) => (st === 50 ? 5 : st === 51 ? 25 : 0) }],
        rightSkill: makeSkillInput(266, { level: 10, srcDam: 96, skillElemType: 'ltng' }),
      }),
    )
    // True server (Missiles.txt bladefragment1 Half2HSrc=1): Blade Fury (#266) halves 2H SrcDam to 48
    expect(bf2h.right.formulaBreakdown.srcDam).toBe(48)
    expect(bf2h.right.damageColor).toBe('yellow')
  })

  it('0x6FAE3B50: DrawSkillTooltipUnlocked First Level (effectiveLevel=0), StrSkill119 item-granted & SkillTreePanel forwarding', () => {
    const sorc = createInitialState('sor')
    sorc.hardPoints[36] = 5 // Fire Bolt
    const fireBolt = SKILLS_BY_ID[36]!
    const unlockedLines = buildSkillTooltipLines({
      state: sorc,
      skill: fireBolt,
      baseLevel: 5,
      effectiveLevel: 5,
      maxLevel: 20,
      reqLevel: 1,
      canAllocate: true,
      lang: 'en',
    })
    const cappedLines = buildSkillTooltipLines({
      state: sorc,
      skill: fireBolt,
      baseLevel: 20,
      effectiveLevel: 20,
      maxLevel: 20,
      reqLevel: 1,
      canAllocate: false,
      lang: 'en',
    })
    const hasNext = (lines: readonly { text: string }[]) =>
      lines.some((l) => /next level/i.test(l.text))
    expect(hasNext(unlockedLines)).toBe(true)
    expect(hasNext(cappedLines)).toBe(false)

    // A-I2 #3(a): canAllocate=true, effectiveLevel=0 -> "First Level" (StrSkill17) and NO "Required Level" line
    const freshSorc = createInitialState('sor')
    const firstLevelLines = buildSkillTooltipLines({
      state: freshSorc,
      skill: fireBolt,
      baseLevel: 0,
      effectiveLevel: 0,
      maxLevel: 20,
      reqLevel: 1,
      canAllocate: true,
      hasAnyHardSkillPoints: false,
      lang: 'en',
    })
    expect(firstLevelLines.some((l) => /first level/i.test(l.text))).toBe(true)
    expect(firstLevelLines.some((l) => /required level/i.test(l.text))).toBe(false)

    // A-I2 #3(b): effectiveLevel > 0, hasAnyHardSkillPoints = false -> emits StrSkill119
    const itemGrantedLines = buildSkillTooltipLines({
      state: freshSorc,
      skill: fireBolt,
      baseLevel: 0,
      effectiveLevel: 3,
      maxLevel: 20,
      reqLevel: 1,
      canAllocate: false,
      hasAnyHardSkillPoints: false,
      lang: 'en',
    })
    expect(itemGrantedLines.some((l) => /current skill level:\s*3/i.test(l.text))).toBe(true)

    // A-M6: SkillTreePanel.formatSkillTooltipLines forwards canAllocate / hasAnyHardSkillPoints
    const panel = new SkillTreePanel()
    panel.setClass('sor')
    panel.lang = 'ENG'
    panel.characterLevel = 5
    panel.unspentSkillPoints = 1
    const panelFirstLines = panel.formatSkillTooltipLines(36)
    expect(panelFirstLines.some((l) => /first level/i.test(l.text))).toBe(true)
    expect(panelFirstLines.some((l) => /required level/i.test(l.text))).toBe(false)
  })

  it('0x6FAEC880, 0x6FAEC8E0, 0x6FAEC9A0: Escape close/toggle flow (CommandMapper) and Belt 480ms TTL pending lock', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 0, name: 'Ama', x: 100, y: 100, lifePct: 100, mode: 1 },
    })
    const hud = new HudManager()
    const predictor = new LocalMovementPredictor({ initialX: 100, initialY: 100 })
    const automap = new AutomapView()
    const emitted: Array<{ type: string; [k: string]: unknown }> = []
    let clockMs = 1000
    const model = new HudModel({
      world,
      hudManager: hud,
      predictor,
      automap,
      now: () => clockMs,
      onCommand: (cmd: any) => emitted.push(cmd),
    })

    // A-I2 #1 (`0x6FAEC880`): Escape closes speedbar popup, belt popup & help overlay WITHOUT opening Escape menu
    const mapper = new CommandMapper({
      world,
      camera: new ViewportCamera({ width: 800, height: 600 } as any),
      hudManager: hud,
      hudModel: model,
      sendCommand: (c) => emitted.push(c as any),
      onEscapeMenu: () => {
        hud.worldPanels.escapeMenuOpen = !hud.worldPanels.escapeMenuOpen
      },
    })
    hud.hotkeys.openPopup = 'right'
    hud.belt.lockedOpen = true
    hud.helpOverlayOpen = true
    hud.showHirelingTutorialPopup113c()
    expect(mapper.handleKeyDown({ key: 'Escape', code: 'Escape', preventDefault: vi.fn() } as any)).toBe(true)
    expect(hud.hotkeys.openPopup).toBeNull()
    expect(hud.belt.lockedOpen).toBe(false)
    expect(hud.helpOverlayOpen).toBe(false)
    expect(hud.hirelingTutorialPopupVisible113c).toBe(false)
    expect(hud.worldPanels.escapeMenuOpen).toBe(false)

    // Row 0 empty (even if row 1 col 0 is occupied) -> belt hotkey 1 refuses (`0x6FAD99E2`)
    const beltMap = world.containers.beltBySlot as Map<number, any>
    beltMap.set(4, { id: 501, code: 'hp1', name: 'Minor Healing Potion' })
    expect(model.useBeltSlot(0, false)).toBe(false)
    expect(emitted.filter((c) => c.type === 'BeltUse')).toHaveLength(0)

    // Populate row 0 col 0 (slot 0) and row 0 col 3 (slot 3)
    beltMap.set(0, { id: 500, code: 'hp1', name: 'Minor Healing Potion' })
    beltMap.set(3, { id: 503, code: 'mp1', name: 'Minor Mana Potion' })

    // Cursor item blocks belt hotkey (`0x6FAD9997`)
    ;(world.containers as any).cursor = { id: 999, code: 'swd' }
    expect(model.useBeltSlot(0, false)).toBe(false)
    ;(world.containers as any).cursor = null

    // Dead player blocks belt hotkey (`0x6FAEC9B4`)
    world.self.mode = 17 // PLRMODE_DEAD
    expect(model.useBeltSlot(3, false)).toBe(false)
    world.self.mode = 1

    // A-B1 (`0x6FB31D04`: 12-frame = 480ms TTL): pending lock blocks duplicate BeltUse for 480ms,
    // then auto-expires if server rejected/dropped C2S 0x26 (item ID still 500) so column is never deadlocked.
    expect(model.useBeltSlot(0, false)).toBe(true)
    expect(model.useBeltSlot(0, false)).toBe(false)
    clockMs += 400
    expect(model.useBeltSlot(0, false)).toBe(false) // still within 480ms TTL
    clockMs += 80
    expect(model.useBeltSlot(0, false)).toBe(true) // 480ms elapsed -> auto-unlocked!
    expect(model.useBeltSlot(3, false)).toBe(true)
    expect(emitted.filter((c) => c.type === 'BeltUse')).toHaveLength(3)
  })

  it('0x6FAEE7F0 & 0x6FB6C8F0: Speedbar ListPool deduplication / forced row-4 / 0-charge & AR hover hitPct==0 suppression', () => {
    const hotkeys = new SkillHotkeysHud()
    hotkeys.setAvailableSkills([
      // Official SkillDesc.txt ListPool == 2 for #219 Scroll of Townportal: two scroll items deduplicate into 1 cell
      { skillId: 219, name: 'Scroll of Townportal', nameZh: '城鎮傳送卷軸', level: 1, manaCost: 0, leftUsable: false, rightUsable: true, isItemSkill: true, itemId: 101, charges: 1 },
      { skillId: 219, name: 'Scroll of Townportal', nameZh: '城鎮傳送卷軸', level: 1, manaCost: 0, leftUsable: false, rightUsable: true, isItemSkill: true, itemId: 102, charges: 1 },
      // Official SkillDesc.txt ListPool == 0 for #220 Book of Townportal: stays distinct from #219
      { skillId: 220, name: 'Book of Townportal', nameZh: '城鎮傳送之書', level: 1, manaCost: 0, leftUsable: false, rightUsable: true, isItemSkill: true, itemId: 103, charges: 5 },
      // Forced listRow: 4 override keeps 0-charge item-granted #54 Teleport in Row 4 (overriding native SkillDesc row 2)
      { skillId: 54, name: 'Teleport', nameZh: '传送', level: 1, manaCost: 24, leftUsable: false, rightUsable: true, isItemSkill: true, itemId: 201, charges: 0, listRow: 4 },
    ])
    const popupCells = hotkeys.getPopupCells('right')
    // A-I2 #4: ListPool=2 deduplicates the two #219 scroll items into 1 cell while keeping #220 distinct
    const scrollCells = popupCells.filter((c) => c.skill.skillId === 219)
    expect(scrollCells).toHaveLength(1)
    expect(popupCells.filter((c) => c.skill.skillId === 220)).toHaveLength(1)
    const zeroChargeCell = popupCells.find((c) => c.skill.skillId === 54)
    expect(zeroChargeCell).toBeDefined()
    expect(zeroChargeCell!.listRow).toBe(4)
    expect(zeroChargeCell!.skill.charges).toBe(0)
    expect(hotkeys.availableSkills.some((s) => s.skillId === 54 && s.charges === 0)).toBe(true)
    hotkeys.bindHotkey('F3', 'right', 54, 201)
    expect(hotkeys.triggerFunctionKey('F3')).toBeNull()
    expect(hotkeys.bindings.get('F3')?.skillId).toBe(54)

    const sheet = new CharacterSheetPanel()
    sheet.lang = 'ENG'
    sheet.hoveredElement = 'leftAr'
    sheet.attrs.level = 10
    sheet.attrs.leftSkillId = 0
    sheet.attrs.leftAttackRating = 0
    sheet.attrs.lastMonsterClassId = 0 // Skeleton
    sheet.attrs.lastMonsterLevel = 10
    sheet.attrs.lastDefenseMonsterClassId = 1
    expect(sheet.formatVanillaHoverTooltipLines()).toEqual([])
    sheet.attrs.leftAttackRating = 500
    const lines = sheet.formatVanillaHoverTooltipLines()
    expect(lines.length).toBe(2)
  })
})

// ===================================================================================================
// BATCH 2: C2-D2Win-Font-Palette-Frontend (16 findings)
// ===================================================================================================

describe('Wave C2c Batch 2: D2Lang/D2Win Font, Kinsoku Wrap, TBL CRC16, PL2 Per-Act & Framed Bg (16 findings)', () => {
  it('0x6FC08630: Unicode::isLineBreak kinsoku rules & strict <0x100 MSVCRT isWhitespace113c', () => {
    expect(isWhitespace113c(0x20)).toBe(true)
    expect(isWhitespace113c(0x09)).toBe(true)
    expect(isWhitespace113c(0x0d)).toBe(true)
    expect(isWhitespace113c(0x3000)).toBe(false)

    expect(KINSOKU_NO_LINE_START_113C.size).toBe(9)
    for (const cp of [0x2026, 0x3001, 0x3002, 0xff01, 0xff0c, 0xff0e, 0xff1f, 0xff61, 0xff64]) {
      const ch = String.fromCharCode(cp)
      expect(isLineBreak113c(`漢${ch}`, 1, 'CHI')).toBe(false)
      expect(isLineBreak113c(`漢${ch}`, 1, 'JPN')).toBe(false)
    }
    expect(isLineBreak113c('漢A', 1, 'CHI')).toBe(false)
    expect(isLineBreak113c('漢Ａ', 1, 'CHI')).toBe(false)
    expect(isLineBreak113c('漢字', 1, 'CHI')).toBe(true)

    expect(isLineBreak113c('foo bar', 4, 'ENG')).toBe(true)
    expect(isLineBreak113c('foo bar', 3, 'ENG')).toBe(false)
    expect(isLineBreak113c('한글', 1, 'KOR')).toBe(false)
    expect(isLineBreak113c('한 글', 2, 'KOR')).toBe(true)
    expect(normalizeD2LangCode113c('ENG_HAN')).toBe(12)
  })

  it('0x6FC092F0: ComputeTblCrc16 CRC16-CCITT (init 0xFFFF, poly 0x1021) & decodeTbl validation', () => {
    const sample = new TextEncoder().encode('123456789')
    expect(computeTblCrc16(sample)).toBe(0x29b1)
    expect(computeTblCrc16(new Uint8Array(0))).toBe(0xffff)

    const key = new TextEncoder().encode('k\0')
    const val = new TextEncoder().encode('v\0')
    const headerSize = 21
    const indexSize = 2
    const hashSize = 17
    const keyOff = headerSize + indexSize + hashSize
    const valOff = keyOff + key.length
    const totalLen = valOff + val.length
    const tbl = new Uint8Array(totalLen)
    const dv = new DataView(tbl.buffer)
    dv.setUint16(2, 1, true)
    dv.setUint32(4, 1, true)
    tbl[8] = 1
    dv.setUint32(9, keyOff, true)
    dv.setUint32(13, 1, true)
    dv.setUint32(17, totalLen, true)
    dv.setUint16(headerSize, 0, true)
    const hOff = headerSize + indexSize
    tbl[hOff] = 1
    dv.setUint16(hOff + 1, 0, true)
    dv.setUint32(hOff + 3, 0, true)
    dv.setUint32(hOff + 7, keyOff, true)
    dv.setUint32(hOff + 11, valOff, true)
    dv.setUint16(hOff + 15, val.length, true)
    tbl.set(key, keyOff)
    tbl.set(val, valOff)
    const crc = computeTblCrc16(tbl, keyOff, totalLen)
    dv.setUint16(0, crc, true)
    const decoded = decodeTbl(tbl)
    expect(decoded.dict.get('k')).toBe('v')

    // A-I2 #6: encodeTbl writes valid CRC16-CCITT and decodeTbl throws TblError on corrupted CRC byte
    const encoded = encodeTbl([
      { key: 'strTest1', value: 'Hello Sanctuary' },
      { key: 'strTest2', value: 'Rogue Encampment' },
    ])
    const roundTripped = decodeTbl(encoded)
    expect(roundTripped.dict.get('strTest1')).toBe('Hello Sanctuary')
    expect(roundTripped.dict.get('strTest2')).toBe('Rogue Encampment')
    const corrupted = new Uint8Array(encoded)
    corrupted[0] = (corrupted[0]! ^ 0x01) & 0xff
    expect(() => decodeTbl(corrupted)).toThrow(TblError)
    // Opt-out bypasses CRC verification when explicitly requested
    expect(decodeTbl(corrupted, 'utf-8', { verifyCrc: false }).dict.get('strTest1')).toBe('Hello Sanctuary')
  })

  it('0x6FC09A80 & 0x6FC09BC0: FormatUint32WithCommas & FormatInt32WithCommas invariant ASCII commas (incl. >= 1e21)', () => {
    expect(formatUint32WithCommas113c(0)).toBe('0')
    expect(formatUint32WithCommas113c(999)).toBe('999')
    expect(formatUint32WithCommas113c(1000)).toBe('1,000')
    expect(formatUint32WithCommas113c(1234567890)).toBe('1,234,567,890')
    expect(formatInt32WithCommas113c(-1234567)).toBe('-1,234,567')
    expect(formatInt32WithCommas113c(1234)).toBe('1,234')
    // Ch-M3: guard against JS scientific notation at >= 1e21
    expect(formatUint32WithCommas113c(1e21)).toBe('1,000,000,000,000,000,000,000')
    expect(formatInt32WithCommas113c(1e21)).toBe('1,000,000,000,000,000,000,000')
    expect(formatInt32WithCommas113c(-1e21)).toBe('-1,000,000,000,000,000,000,000')

    const sheet = new CharacterSheetPanel()
    sheet.visible = true
    sheet.attrs.str = 1250
    const { ctx } = createMockCtx()
    const font = createTrackingFont()
    sheet.draw(
      ctx,
      {
        hp: 100,
        maxHp: 100,
        mana: 50,
        maxMana: 50,
        stamina: 100,
        maxStamina: 100,
        leftSkillDmg: '1-2',
        rightSkillDmg: '1-2',
      },
      {
        borderLeftImg: null,
        charSheetImg: { width: 320, height: 432 } as any,
        buySellBtnImg: null,
      },
      font,
      true,
    )
    expect(font.calls.some((c) => c.text === '1,250')).toBe(true)
  })

  it('0x6F8EEE50 & 0x6F8EEF20: PL2 color-shift tables, active-act overrides, brighten & red-only synthesis', () => {
    const baseRgb = new Uint8Array(256 * 3)
    for (let i = 0; i < 256; i += 1) {
      baseRgb[i * 3] = i
      baseRgb[i * 3 + 1] = i
      baseRgb[i * 3 + 2] = i
    }
    // A-I2 #7: Verify exact 170% brighten ramp (`min(255, trunc(c * 170 / 100))`)
    const brighten = synthesizeBrightenShift113c(baseRgb)
    expect(brighten.length).toBe(256)
    expect(brighten[0]).toBe(0)
    expect(brighten[100]).toBe(170)
    expect(brighten[150]).toBe(255)
    expect(brighten[200]).toBe(255)

    // Verify exact red-only channel projection (`nearest(r, 0, 0)`) on a palette containing pure-red entries
    const redPal = new Uint8Array(256 * 3)
    for (let i = 0; i < 128; i += 1) {
      // Indices 0..127: pure red shades (r = i*2, g = 0, b = 0)
      redPal[i * 3] = i * 2
      redPal[i * 3 + 1] = 0
      redPal[i * 3 + 2] = 0
    }
    for (let i = 128; i < 256; i += 1) {
      // Indices 128..255: arbitrary colorful entries with R = (i - 128) * 2, G = 180, B = 220
      redPal[i * 3] = (i - 128) * 2
      redPal[i * 3 + 1] = 180
      redPal[i * 3 + 2] = 220
    }
    const redOnly = synthesizeRedOnlyShift113c(redPal)
    expect(redOnly.length).toBe(256)
    // Entry 128 + 50 has R=100, G=180, B=220 -> nearest(100, 0, 0) is index 50!
    expect(redOnly[178]).toBe(50)
    expect(redOnly[128]).toBe(0)

    setActiveActForStateColorshifts113c(4)
    expect(getActiveActForStateColorshifts113c()).toBe(4)
    expect(getRedTransformForAct113c(4).length).toBe(256)
    expect(getReviveTransformForAct113c(4).length).toBe(256)
    setActiveActForStateColorshifts113c(1)

    const rgbAct1 = resolvePl2TextShiftRgb113c('gold', 16053492, 1)
    const rgbAct4 = resolvePl2TextShiftRgb113c('gold', 16053492, 4)
    expect(rgbAct1).toHaveLength(3)
    expect(rgbAct4).toHaveLength(3)

    const dummyShift = new Uint8Array(256).fill(42)
    const fakePl2 = {
      hueVariations: [dummyShift],
    } as unknown as Pl2
    expect(getColorShiftTable113c(fakePl2, 0)).toBe(dummyShift)
    expect(typeof decodePl2).toBe('function')
  })

  it('0x6F8F1C30, 0x6F8F2080, 0x6F8F2150, 0x6F8F2410, 0x6F8F2700, 0x6F8F2940, 0x6F8F2B20, 0x6F8F2B40, 0x6F8F2E90, 0x6F8F3110: D2Win font system parity', () => {
    expect(ALL_D2WIN_FONT_NAMES_113C).toHaveLength(14)

    expect(resolveFontLocaleTuple113c('ENG')).toMatchObject({ usesBinarySearch: false })
    expect(resolveFontLocaleTuple113c('JPN')).toMatchObject({ usesBinarySearch: true })
    expect(resolveFontLocaleTuple113c('KOR')).toMatchObject({ usesBinarySearch: true })
    expect(resolveFontLocaleTuple113c('CHI')).toMatchObject({ usesBinarySearch: true })
    expect(resolveFontLocaleTuple113c('POL')).toMatchObject({ usesBinarySearch: true })
    expect(resolveFontLocaleTuple113c('RUS')).toMatchObject({ usesBinarySearch: true })
    expect(resolveFontLocaleTuple113c('ENG_HAN')).toMatchObject({ usesBinarySearch: false })

    const glyphDefs = Array.from({ length: 40 }, (_, i) => ({
      code: i < 32 ? i : 0x4e00 + i,
      width: 8,
      height: 12,
      frame: i,
    }))
    const tblBytes = buildMinimalWooTbl(glyphDefs, 12, 12)
    const parsed = parseFontTblMetrics(tblBytes, 'CHI')
    expect(parsed.nHeight).toBe(12)
    expect(parsed.glyphCount).toBe(40)
    expect(binarySearchGlyph113c(parsed.glyphs, 0x4e00 + 35)?.code).toBe(0x4e00 + 35)
    expect(binarySearchGlyph113c(parsed.glyphs, 0x9999)).toBe(parsed.glyphs[31])

    const meta = {
      name: 'font16',
      atlasWidth: 256,
      atlasHeight: 256,
      lineHeight: parsed.lineHeight,
      nHeight: parsed.nHeight,
      nWidth: parsed.nWidth,
      glyphs: parsed.glyphs,
      sparseCodes: true,
    } as unknown as FontAtlasMeta
    expect(lookupGlyph113c(meta, 0x9999, 'CHI')).toBe(parsed.glyphs[31])

    const metricsEng = computeFontMetrics113c(10, 'ENG')
    expect(metricsEng.lineHeight).toBeGreaterThan(0)
    const block3 = computeBlockHeight113c(3, 13, 'ENG')
    const tupleEng = resolveFontLocaleTuple113c('ENG')
    expect(block3).toBe(Math.trunc((3 * tupleEng.lineMultiplier * 13) / 10))

    const renderer = new D2FontRenderer()
    const latinTbl = buildMinimalWooTbl(
      Array.from({ length: 128 }, (_, i) => ({ code: i, width: i === 0x6d ? 10 : 6, height: 10, frame: i })),
      10,
      10,
    )
    renderer.loadFontTblMetrics113c('font16', latinTbl, 'ENG')
    expect(renderer.measureRawWidth113c('abcd', 'font16')).toBe(24)
    expect(renderer.measureRawWidthN113c('abcdef', 3, 'font16')).toBe(18)
    const dims = renderer.getTextDimensions113c('ab\ncdef', 'font16', 'ENG')
    expect(dims.width).toBe(24)
    expect(dims.height).toBe(computeBlockHeight113c(2, 10, 'ENG'))

    const wrapped = wordWrap113c('abcdefghij', 24, (s, n) => renderer.measureRawWidthN113c(s, n, 'font16'), 'ENG')
    expect(wrapped).toEqual(['abcd', 'efgh', 'ij'])

    // Ch-I5 & A-M5: wordWrap113c NaN guard, consecutive ASCII spaces (no spurious ""), CHI/JPN \xffc: color escape preservation,
    // and chat-113c fullwidth alphanumeric alignment with isLineBreak113c.
    const m10 = (s: string, n: number) => Math.min(s.length, n) * 10
    expect(wordWrap113c('Hello World', Number.NaN, m10, 'ENG')).toEqual(
      wordWrap113c('Hello World', 1, m10, 'ENG'),
    )
    expect(wordWrap113c('abc   def', 30, m10, 'ENG')).toEqual(['abc', 'def'])
    expect(wordWrap113c('   hello', 30, m10, 'ENG')).toEqual(['hel', 'lo'])
    const chiEscWrapped = wordWrap113c('一二\xffc:三四', 40, (s, n) => {
      let w = 0
      const slice = s.slice(0, n)
      for (let i = 0; i < slice.length; i += 1) {
        if (slice.charCodeAt(i) === 0xff && slice[i + 1] === 'c' && i + 2 < slice.length) {
          i += 2
          continue
        }
        w += 20
      }
      return w
    }, 'CHI')
    expect(chiEscWrapped.every((line) => !line.endsWith('\xff') && !line.endsWith('\xffc'))).toBe(true)
    const chatWrapped = wrapChatText113c('zzzz abcＡ', 50, (s) => s.length * 10)
    expect(chatWrapped.some((l) => l.text.includes('abcＡ'))).toBe(true)

    const { ctx, clipRects, drawImages } = createMockCtx()
    const fakeMi = {
      width: MONSTER_INDICATOR_CELL_SIZE_113C * MONSTER_INDICATOR_FRAME_COUNT_113C,
      height: 15,
    } as HTMLImageElement
    renderer.setMonsterIndicatorsImage(fakeMi)
    renderer.drawClippedText113c(
      ctx,
      'ÿc1Hiÿm0!',
      20,
      40,
      { x: 10, y: 10, w: 200, h: 100 },
      { font: 'font16', color: 'white' },
    )
    expect(clipRects).toEqual([{ x: 10, y: 10, w: 200, h: 100 }])
    expect(drawImages.some((d) => d.img === fakeMi)).toBe(true)

    // A-M2 / Ch-M1: drawClippedText113c honors align: 'center' | 'right'
    const drawTextSpy = vi.spyOn(renderer, 'drawText')
    renderer.drawClippedText113c(ctx, 'abcd', 100, 40, null, { font: 'font16', align: 'center' })
    expect(drawTextSpy).toHaveBeenLastCalledWith(ctx, 'abcd', 88, 40, expect.objectContaining({ align: 'left' }))
    renderer.drawClippedText113c(ctx, 'abcd', 100, 40, null, { font: 'font16', align: 'right' })
    expect(drawTextSpy).toHaveBeenLastCalledWith(ctx, 'abcd', 76, 40, expect.objectContaining({ align: 'left' }))
    drawTextSpy.mockRestore()

    // A-I2 #2 & A-M3 (`0x6F8F2E90` DrawFramedTextBg): H - 31 bottom clamp & 3px baseline inset in both ENG and CHI
    for (const lang of ['ENG', 'CHI'] as const) {
      const hudFrame = new HudManager()
      hudFrame.enableIdleThrottle = false
      hudFrame.lang = lang
      const gCtx = createMockCtx()
      const gFont = createTrackingFont()
      ;(gFont as any).renderedWidth = vi.fn(() => 24)
      ;(gFont as any).getFontHeight113c = vi.fn(() => 10)
      ;(hudFrame as any).font = gFont
      ;(hudFrame as any).hudCanvas = {
        width: 800,
        height: 600,
        style: {},
        getContext: () => gCtx.ctx,
      }
      hudFrame.ctx = gCtx.ctx
      hudFrame.showGroundLabels = true
      hudFrame.groundItemLabelBoxes = [
        { id: 1, text: 'Key', x: 100, y: 590, width: 32, height: 16, color: '#ffffff', isHovered: false } as any,
      ]
      hudFrame.render(1000)
      // Box clamped bottom to H - 31 = 569 -> y = 553, baseline = 569 - 3 = 566
      const boxRect = gCtx.fillRects.find((r) => r.w === 32 && r.h === 16)
      expect(boxRect).toBeDefined()
      expect(boxRect!.y).toBe(600 - 31 - 16)
      const labelCall = gFont.calls.find((c) => c.text === 'Key')
      expect(labelCall).toBeDefined()
      expect(labelCall!.y).toBe(600 - 31 - 3)
    }
  })
})

// ===================================================================================================
// BATCH 3: C2-QuestLog-Waypoint-Automap (14 findings)
// ===================================================================================================

describe('Wave C2c Batch 3: QuestLog, S2C 0x50/0x5D, Classic Waypoints & Automap Persistence/Reveal (14 findings)', () => {
  it('0x6FACD740: Area-entry monologue quest guard gates on S2C 0x5E availability + game/player quest words', () => {
    const avail = new Uint8Array(0x25)
    avail[1] = 1
    const gameWords = new Uint16Array(41)
    const wordsIncomplete = new Uint16Array(41)
    const wordsComplete = new Uint16Array(41)
    wordsComplete[1] = 0x0001 // A1Q1 reward granted (completed)
    expect(
      isAreaSpeechQuestActive113c(1, {
        questAvailability: avail,
        hasQuestAvailability: true,
        gameWords,
        playerWords: wordsIncomplete,
      }),
    ).toBe(true)
    expect(
      isAreaSpeechQuestActive113c(1, {
        questAvailability: avail,
        hasQuestAvailability: true,
        gameWords,
        playerWords: wordsComplete,
      }),
    ).toBe(false)
    // Missing S2C 0x5E availability -> suppressed
    expect(isAreaSpeechQuestActive113c(1, { gameWords, playerWords: wordsIncomplete })).toBe(false)
  })

  it('0x6FACD930, 0x6FACEF10, 0x6FB5A3E0: Quest icons, Classic 4-tab QuestLog & Classic 4-act Waypoint tabs', () => {
    expect(QUEST_ICON_FILES_113C.length).toBeGreaterThanOrEqual(27)
    expect(hitTestQuestActTab113c(250, 12, false)).toBe(3)
    expect(hitTestQuestActTab113c(280, 12, true)).toBe(4)
    expect(isQuestActTabUnlocked113c(0, new Uint16Array(41), true)).toBe(true)
    expect(isQuestActTabUnlocked113c(1, new Uint16Array(41), true)).toBe(false)
    const unlockedAct2 = new Uint16Array(41)
    unlockedAct2[7] = 0x0001
    expect(clampQuestActTab113c(4, unlockedAct2, true)).toBe(1)
    expect(
      trueTombSymbolFrame113c('a2q6', { text: { kind: 'key', key: A2Q6_TRUE_TOMB_TEXT_KEY } } as any, 3),
    ).toBe(3)
    expect(CLASSIC_WAYPOINT_TAB_LAYOUT.count).toBe(4)
  })

  it('0x6FACE070, 0x6FACE160, 0x6FAF5E50: S2C 0x50 type 2/36, Baal throne GUID isolation, live bSpeaking, Duriel preload & hireling popup', () => {
    const q = new QuestLogState()
    q.apply50([36, 1, 0, 0, 0, 0])
    expect(q.baalThroneMonsterPending).toBe(true)
    const seed = { lo: 0x12345678, hi: 0x9abcdef0 }
    const spawnRes = q.consumeBaalThroneMonsterSpawn113c(seed, 100, 200)
    expect(spawnRes).not.toBeNull()
    expect(spawnRes!.classId).toBe(149)
    expect(spawnRes!.spawns.length).toBeGreaterThanOrEqual(2)
    expect(spawnRes!.spawns.length).toBeLessThanOrEqual(4)
    // Ch-B1: 0x6FB8E834 initializes to 1 so first incremented GUID is 2
    expect(spawnRes!.spawns[0]!.guid).toBe(2)
    expect(spawnRes!.spawns[0]!.worldUnitId).toBeGreaterThanOrEqual(BAAL_THRONE_CLIENT_MONSTER_UNIT_ID_BASE_113C)
    expect(q.baalThroneMonsterSpawned).toBe(true)

    // Ch-B1: Spawning Baal throne client chickens NEVER overwrites live server monsters (monster:1 / monster:2)
    const liveWorld = new ClientWorld()
    liveWorld.applyEvent({ type: 'AssignNpc', unitId: 1, classId: 544, x: 15095, y: 5040, lifePct: 128, mode: 1 } as any)
    liveWorld.applyEvent({ type: 'AssignNpc', unitId: 2, classId: 545, x: 15096, y: 5040, lifePct: 128, mode: 1 } as any)
    liveWorld.applyEvent({ type: 'QuestState', kind: 'item', source: 0x50, quests: [36, 0x1234, 0, 0, 0, 0, 0] } as any)
    const spawnedChickens = liveWorld.spawnPendingBaalThroneClientMonsters113c(15090, 5040)
    expect(spawnedChickens.length).toBeGreaterThanOrEqual(2)
    expect(liveWorld.getUnit('monster', 1)?.classId).toBe(544)
    expect(liveWorld.getUnit('monster', 2)?.classId).toBe(545)
    expect(spawnedChickens.every((c) => c.classId === 0x95 && (c.flags & 0x200000) !== 0 && c.id >= BAAL_THRONE_CLIENT_MONSTER_UNIT_ID_BASE_113C)).toBe(true)
    expect(liveWorld.hasLiveBaalThroneClientMonster113c()).toBe(true)

    // B-B1 / Ch-I1: Setting world.questLog.speaking = true syncs questLogSpeaking113c and suppresses S2C 0x5D selectRequest
    liveWorld.questLog.openQuestLog(0)
    liveWorld.questLog.alertState = 1
    liveWorld.questLog.speaking = true
    expect(liveWorld.questLogSpeaking113c).toBe(true)
    liveWorld.questLog.selectRequest = null
    liveWorld.applyEvent({
      type: 'QuestState',
      kind: 'status',
      source: 0x5d,
      questStatus: { questId: 2, alertFlags: 0, filterStatus: 1, extra: 0 },
    } as any)
    expect(liveWorld.questLog.selectRequest).toBeNull()
    liveWorld.questLog.speaking = false

    // B-I2: S2C 0x5D Duriel 0xD3 preload flows through session-event-processor into ClientWorld._monsterPreloadRequests
    const session = new OnlineSession()
    ;(session as any).handleServerEvent({
      type: 'QuestState',
      kind: 'status',
      source: 0x5d,
      questStatus: { questId: 13, alertFlags: 0x01, filterStatus: 0, extra: 0 },
    })
    expect(session.world.drainMonsterPreloadRequests()).toContain(0xd3)

    // B-I1: Hireling tutorial popup dismissal (toggleLeftPanel('merc') & closeAllPanels) persists PopupHireling = 1
    // R3 (Challenger R2-M1): isPointInterceptedByHud intercepts hireling banner clicks across 640x480, 800x600, and 1280x720
    const dismissSpy = vi.fn()
    session.hudManager.onDismissHirelingPopup = dismissSpy
    session.hudManager.showHirelingTutorialPopup113c()
    expect(session.hudManager.hirelingTutorialPopupVisible113c).toBe(true)
    expect(session.hudManager.isPointInHirelingTutorialPopup113c(400, 90)).toBe(true)
    session.hudManager.resize(800, 600)
    expect(isPointInterceptedByHud(session.hudManager, 400, 90)).toBe(true)
    session.hudManager.resize(1280, 720)
    expect(isPointInterceptedByHud(session.hudManager, 640, 90)).toBe(true)
    session.hudManager.resize(640, 480)
    expect(isPointInterceptedByHud(session.hudManager, 320, 90)).toBe(true)
    session.hudManager.resize(800, 600)
    session.hudManager.toggleLeftPanel('merc', 5000)
    expect(session.hudManager.hirelingTutorialPopupVisible113c).toBe(false)
    expect(isPointInterceptedByHud(session.hudManager, 450, 90)).toBe(false)
    expect(dismissSpy).toHaveBeenCalledTimes(1)

    q.hireListPendingFlag = 1
    q.apply50([2, 5, 0, 0, 0, 0], {
      expansion: true,
      playerDeadOrDying: false,
      popupHirelingDisabled: false,
    })
    expect(q.hireListPendingFlag).toBe(0)
    expect(q.lastHiredMercNameId).toBe(5)
    expect(q.popupHirelingTip).toBe(true)
    expect(q.mercIconOpen).toBe(true)

    q.apply5D(13, 0x01, 0, 0, { denQuestWord: 0, playerDeadOrDying: false })
    expect(q.drainPendingPreloadMonsterClasses113c()).toContain(0xd3)
    q.apply5D(10, 0x01, 0, 0, { denQuestWord: 0, playerDeadOrDying: false, hasLoadedAct: false })
    expect(q.pendingEclipse).toBe(true)
    // 0x6FACE407 -> 0x6FB021A0: triggers on q=0x17, flags&0x20, extraSigned === 5
    q.apply5D(23, 0x20, 0, 5, { denQuestWord: 0, playerDeadOrDying: false, nowSec: 1000 })
    expect(q.getEndgameCountdownRemainingSec113c(1002)).toBe(3)
  })

  it('0x6FACE940: QuestLog 250ms close-to-reopen debounce (bypassed when alertVisible is true)', () => {
    const hud = new HudManager()
    hud.toggleLeftPanel('quest', 1000)
    expect(hud.leftPanel).toBe('quest')
    hud.toggleLeftPanel('quest', 1200)
    expect(hud.leftPanel).toBe('none')

    hud.toggleLeftPanel('quest', 1350)
    expect(hud.leftPanel).toBe('none')

    hud.questAlert = { alertVisible: true } as any
    hud.toggleLeftPanel('quest', 1360)
    expect(hud.leftPanel).toBe('quest')
    hud.questAlert = null
    hud.toggleLeftPanel('quest', 1400)
    hud.toggleLeftPanel('quest', 1700)
    expect(hud.leftPanel).toBe('quest')
  })

  it('0x6FB0F3E0, 0x6FB11140, 0x6FB11E70, 0x6FB0FB50, 0x6FB108D0, 0x6FB12AF0: Automap .map persistence, 4 sprite sets, center reset & reveal threshold', async () => {
    expect(resolveAutomapSheetName(0, false, 1, true)).toBe('MaxiMap')
    expect(resolveAutomapSheetName(0, true, 1, true)).toBe('MaxiMapS')
    expect(resolveAutomapSheetName(1, false, 40, true)).toBe('Act2Map')
    expect(resolveAutomapSheetName(1, true, 40, true)).toBe('Act2MapS')
    expect(resolveAutomapSheetName(2, false, 103, true)).toBe('Act4Map')
    expect(resolveAutomapSheetName(3, false, 109, true)).toBe('ExTnMap')
    expect(resolveAutomapSheetName(3, true, 109, true)).toBe('ExTnMapS')
    expect(resolveAutomapSheetName(3, false, 109, false)).toBe('MaxiMap')

    expect(AUTOMAP_REVEAL_DISTANCE_THRESHOLD).toBe(160)
    expect(AUTOMAP_TILE_SEEN_FLAG_113C).toBe(0x20000)
    expect(computeAutomapRevealDistance(0, 0)).toBe(0)
    expect(computeAutomapRevealDistance(200, 0)).toBeGreaterThanOrEqual(AUTOMAP_REVEAL_DISTANCE_THRESHOLD)

    const mm = new Minimap()
    mm.panX = 48
    mm.panY = -32
    mm.autoMapCenter = false
    mm.resetAutomapCenter113c(false)
    expect(mm.panX).toBe(48)
    mm.resetAutomapCenter113c(true)
    expect(mm.panX).toBe(0)
    expect(mm.panY).toBe(0)

    const storeMap = new Map<string, string>()
    const storage: AutomapPersistenceStorage113c = {
      getItem: (k) => storeMap.get(k) ?? null,
      setItem: (k, v) => { storeMap.set(k, v) },
      removeItem: (k) => { storeMap.delete(k) },
    }
    const enc = encodeAutomapMapIndex113c({
      magic: AUTOMAP_MAP_INDEX_MAGIC_113C,
      nextSlot: 1,
      seeds: [0x1111, 0x2222, 0x3333, 0x4444],
    })
    expect(enc.byteLength).toBe(AUTOMAP_MAP_INDEX_BYTES_113C)
    const dec = decodeAutomapMapIndex113c(enc)
    expect(dec?.magic).toBe(AUTOMAP_MAP_INDEX_MAGIC_113C)
    expect(dec?.seeds).toEqual([0x1111, 0x2222, 0x3333, 0x4444])

    const slot0 = openAutomapSeedSlot113c(storage, 'Hero', 0xdeadbeef)
    expect(slot0.slot).toBe(0)
    const slot0Again = openAutomapSeedSlot113c(storage, 'Hero', 0xdeadbeef)
    expect(slot0Again.slot).toBe(0)

    expect(AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C).toBe(100)
    expect(AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C).toBe(0x190)
    // B-B2: exact 32-byte D2AutomapFileEntryStrc on-disk layout (`+0x00 nextEntryOffset, +0x04 layerNo, ...`)
    const buf = saveAutomapLayerToBuffer113c(null, {
      layerNo: 2,
      fSaved: 1,
      mapType: 3,
      floors: [{ xPixel: 10, yPixel: 20, cellNo: 300 }],
      walls: [{ xPixel: 11, yPixel: 21, cellNo: 301 }],
      objects: [{ xPixel: 12, yPixel: 22, cellNo: 315 }],
      extras: [{ xPixel: 13, yPixel: 23, cellNo: 10 }],
    })
    const dv1 = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
    expect(dv1.getUint32(2 * 4, true)).toBe(0x190)
    expect(dv1.getUint32(0x190 + 0x00, true)).toBe(0) // nextEntryOffset
    expect(dv1.getUint32(0x190 + 0x04, true)).toBe(2) // layerNo
    expect(dv1.getUint32(0x190 + 0x08, true)).toBe(1) // fSaved
    expect(dv1.getUint32(0x190 + 0x0c, true)).toBe(3) // mapType
    expect(dv1.getUint32(0x190 + 0x10, true)).toBe(6) // floorsBytes
    expect(dv1.getUint32(0x190 + 0x14, true)).toBe(6) // wallsBytes
    expect(dv1.getUint32(0x190 + 0x18, true)).toBe(6) // objectsBytes
    expect(dv1.getUint32(0x190 + 0x1c, true)).toBe(6) // extrasBytes

    const buf2 = saveAutomapLayerToBuffer113c(buf, {
      layerNo: 2,
      fSaved: 1,
      mapType: 3,
      floors: [{ xPixel: 14, yPixel: 24, cellNo: 302 }],
      walls: [],
      objects: [],
      extras: [],
    })
    const dv2 = new DataView(buf2.buffer, buf2.byteOffset, buf2.byteLength)
    expect(dv2.getUint32(0x190 + 0x00, true)).toBe(buf.byteLength) // linked via +0x00!

    const loaded = loadAutomapLayerFromBuffer113c(buf2, 2, 3)
    expect(loaded).not.toBeNull()
    expect(loaded!.floors).toHaveLength(2)
    expect(loaded!.walls).toHaveLength(1)
    expect(loaded!.objects).toHaveLength(1)
    expect(loaded!.extras).toHaveLength(1)
    expect(loaded!.floors[0]).toMatchObject({ xPixel: 10, yPixel: 20, cellNo: 300 })

    // Ch-I2: Self-loop cycle guard at +0x00 (must return 1 cell, NOT 1,024 duplicates)
    const loopBuf = new Uint8Array(buf)
    new DataView(loopBuf.buffer).setUint32(0x190 + 0x00, 0x190, true)
    const loopLoaded = loadAutomapLayerFromBuffer113c(loopBuf, 2, 3)
    expect(loopLoaded.floors).toHaveLength(1)

    // Ch-I2: Atomic entry staging prevents partial floor leakage when walls has invalid cellNo
    const badBuf = saveAutomapLayerToBuffer113c(null, {
      layerNo: 5,
      fSaved: 0,
      mapType: 0,
      floors: [{ xPixel: 10, yPixel: 20, cellNo: 10 }],
      walls: [{ xPixel: 11, yPixel: 21, cellNo: 32000 }],
      objects: [],
      extras: [],
    })
    const badLoaded = loadAutomapLayerFromBuffer113c(badBuf, 5, 0)
    expect(badLoaded.invalidatedEntries).toBe(1)
    expect(badLoaded.floors).toHaveLength(0)
    expect(badLoaded.walls).toHaveLength(0)

    // B-B2 / Ch-I2: Levels.txt Layer lookup eliminates 100..136 % 100 collisions & delta fSaved prevents duplicate growth
    expect(resolveAutomapLayerId113c(1)).toBe(0)
    expect(resolveAutomapLayerId113c(101)).toBe(75)
    expect(resolveAutomapLayerId113c(103)).toBe(77)
    expect(resolveAutomapLayerId113c(132)).toBe(99)
    const spMap = new Minimap()
    const spStoreMap = new Map<string, string>()
    const spStorage: AutomapPersistenceStorage113c = {
      getItem: (k) => spStoreMap.get(k) ?? null,
      setItem: (k, v) => { spStoreMap.set(k, v) },
      removeItem: (k) => { spStoreMap.delete(k) },
    }
    spMap.openSinglePlayerMapSession113c('Paladin', 0xabcdef01, 0, spStorage)
    const lvl1: any = {
      key: 'lvl1',
      levelId: 1,
      cellsX: 32,
      cellsY: 32,
      blocked: new Uint8Array(32 * 32),
      gridWidth: 32 * 5,
      markers: [],
      automap: {
        floors: [{ cellNo: 10, xPixel: 160, yPixel: 80, cellX: 10, cellY: 10 }],
        walls: [],
        objects: [],
        extras: [],
      },
    }
    const lvl101: any = { ...lvl1, key: 'lvl101', levelId: 101 }
    spMap.reveal(lvl1, 10, 10, undefined, undefined, true)
    expect(spMap.saveCurrentLayerToMapFile113c(lvl1)).toBe(true)
    const sizeAfterFirstSave = spStoreMap.get('d2_automap_file:Paladin.ma0')?.length ?? 0
    expect(sizeAfterFirstSave).toBeGreaterThan(0)
    // Repeated save of same explored cells writes 0 duplicate bytes (`fSaved` delta tracking)
    expect(spMap.saveCurrentLayerToMapFile113c(lvl1)).toBe(false)
    expect(spStoreMap.get('d2_automap_file:Paladin.ma0')?.length).toBe(sizeAfterFirstSave)
    // Level 101 (Durance 2 -> layer 75) does NOT collide with Level 1 (layer 0)
    const loaded101 = spMap.loadLayerFromMapFile113c(lvl101)
    expect(loaded101?.floors).toHaveLength(0)

    // R3 (Shard B R2-B1 / Challenger R2-I2):
    // (a) Re-opening the exact same SP session (e.g. Act 1 -> Act 2 LoadAct) preserves savedCellKeysByLayer (0 duplicate appends)
    const reopenedSame = spMap.openSinglePlayerMapSession113c('Paladin', 0xabcdef01, 0, spStorage)
    expect(reopenedSame?.slot).toBe(0)
    expect(spMap.saveCurrentLayerToMapFile113c(lvl1)).toBe(false)
    expect(spStoreMap.get('d2_automap_file:Paladin.ma0')?.length).toBe(sizeAfterFirstSave)
    // (b) Closing Game 1 (HeroA) clears lastDrawnLevel/lastLevelKey so Game 2 (HeroB) never receives HeroA's stale cells
    const crossMap = new Minimap()
    const crossStore = new Map<string, string>()
    const crossStorage: AutomapPersistenceStorage113c = {
      getItem: (k) => crossStore.get(k) ?? null,
      setItem: (k, v) => { crossStore.set(k, v) },
      removeItem: (k) => { crossStore.delete(k) },
    }
    const stubRenderer: any = {
      gl: { SCISSOR_TEST: 0, enable: () => {}, disable: () => {}, scissor: () => {} },
      flush: () => {},
      drawSprite: () => {},
      drawLine: () => {},
      drawRect: () => {},
      drawSolid: () => {},
    }
    crossMap.openSinglePlayerMapSession113c('HeroA', 0x11112222, 0, crossStorage)
    crossMap.reveal(lvl1, 10, 10, undefined, undefined, true)
    crossMap.draw(stubRenderer, lvl1, 10, 10, { x: 0, y: 0, zoom: 1 }, { width: 800, height: 600 })
    crossMap.closeSinglePlayerMapSession113c()
    expect(crossStore.get('d2_automap_file:HeroA.ma0')).toBeTruthy()
    // Now join Game 2 as HeroB and close/switch — HeroB.ma0 must NOT be populated with HeroA's stale lvl1
    crossMap.openSinglePlayerMapSession113c('HeroB', 0x33334444, 0, crossStorage)
    crossMap.closeSinglePlayerMapSession113c()
    expect(crossStore.get('d2_automap_file:HeroB.ma0')).toBeUndefined()

    // B-I7: AutomapView.buildMinimapLevel populates real `automapLayerId` & `drlgRooms` from LevelView.rooms
    const av = new AutomapView()
    av.setContext(0x1234, 0, 101, {
      id: 101,
      areaId: 101,
      levelId: 101,
      act: 2,
      seed: 0x1234,
      difficulty: 0,
      originX: 0,
      originY: 0,
      subOriginX: 0,
      subOriginY: 0,
      width: 100,
      height: 100,
      subWidth: 100,
      subHeight: 100,
      cellsX: 20,
      cellsY: 20,
      gridWidth: 100,
      gridHeight: 100,
      blocked: new Uint8Array(100 * 100),
      rooms: [
        { index: 0, areaId: 101, tileX: 0, tileY: 0, tileW: 8, tileH: 8, localTileX: 0, localTileY: 0, subX: 0, subY: 0, subW: 40, subH: 40, worldSubX: 0, worldSubY: 0, room1InitSeed: 1, revealed: true, nearIndices: [0, 1] },
        { index: 1, areaId: 101, tileX: 8, tileY: 0, tileW: 8, tileH: 8, localTileX: 8, localTileY: 0, subX: 40, subY: 0, subW: 40, subH: 40, worldSubX: 40, worldSubY: 0, room1InitSeed: 2, revealed: true, nearIndices: [0, 1] },
      ],
      automap: { layerId: 75, floors: [], walls: [], objects: [], extras: [] },
    } as any)
    const builtMinimapLvl = av.buildMinimapLevel('ENG', 101)
    expect(builtMinimapLvl.automapLayerId).toBe(75)
    expect(builtMinimapLvl.drlgRooms).toHaveLength(2)
    expect(builtMinimapLvl.drlgRooms![0]!.adjacentRoomIds).toEqual([1])

    // B-B2 / B-I7: OnlineSession LoadAct arms post-warp reveal delay & opens SP map session; leaveGame closes it
    const liveMinimap = new Minimap()
    const delaySpy = vi.spyOn(liveMinimap, 'setPostWarpRevealDelay113c')
    const openSpSpy = vi.spyOn(liveMinimap, 'openSinglePlayerMapSession113c')
    const closeSpSpy = vi.spyOn(liveMinimap, 'closeSinglePlayerMapSession113c')
    const spSession = new OnlineSession({ minimap: liveMinimap })
    ;(spSession as any).localCharacterContext = { characters: [], selectedName: 'Hero', writeProgression: vi.fn() }
    ;(spSession as any).gameAdapter = { leave: vi.fn(), send: vi.fn(), onEvent: () => () => {}, onClose: () => () => {} }
    spSession.world.self.name = 'Hero'
    ;(spSession as any).handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 0x55aa1234, areaId: 1 })
    expect(delaySpy).toHaveBeenCalledWith(1)
    expect(openSpSpy).toHaveBeenCalledWith('Hero', 0x55aa1234, 0)
    await spSession.leaveGame()
    expect(closeSpSpy).toHaveBeenCalled()
  })
})

// ===================================================================================================
// BATCH 4: C2-UI-Core-Panel-HUD (20 findings)
// ===================================================================================================

describe('Wave C2c Batch 4: Core Panel, Globes, Escape Submenus, Monster Sublines, SetUIState & InitUI (20 findings)', () => {
  it('0x6FAD6970 & 0x6FAD78B0: Exp bar & Stamina bar centered borderless font16 tooltips + shrine vs potion blue split', () => {
    const bar = new ControlBarHud()
    bar.lang = 'ENG'
    const baseState = {
      level: 10,
      xp: 12500,
      currentLevelXp: 10000,
      nextLevelXp: 25000,
      stamina: 140,
      maxStamina: 100,
      isRunning: true,
      isStaminaBlue: true,
      isStaminaShrine: false,
      unspentStatPoints: 0,
      unspentSkillPoints: 0,
    }
    const emptyAssets = {
      ctrlPnlImg: null,
      runBtnImg: null,
      menuBtnImg: null,
      miniPanelImg: null,
      miniPanelSingleImg: null,
      miniPanelBtnsImg: null,
      levelBtnImg: null,
      levelSocketImg: null,
      skillPointsImg: null,
    }

    bar.hoveredElement = 'exp'
    const expTrack = createMockCtx()
    const expFont = createTrackingFont()
    bar.draw(expTrack.ctx, baseState, emptyAssets, expFont)
    const expCall = expFont.calls.find((c) => c.text.includes('12500'))
    expect(expCall).toBeDefined()
    expect(expCall!.opts?.font).toBe('font16')
    expect(expCall!.opts?.align).toBe('center')
    expect(expCall!.y).toBe(600 - 0x33)
    expect(expTrack.fillRects.filter((r) => r.y < 555)).toHaveLength(0)

    bar.hoveredElement = 'stamina'
    const stamTrack = createMockCtx()
    const stamFont = createTrackingFont()
    bar.draw(stamTrack.ctx, baseState, emptyAssets, stamFont)
    const stamCall = stamFont.calls.find((c) => c.text.includes('100 / 100'))
    expect(stamCall).toBeDefined()
    expect(stamCall!.opts?.font).toBe('font16')
    expect(stamCall!.opts?.align).toBe('center')
    expect(stamCall!.y).toBe(600 - 0x34)
    expect(stamCall!.opts?.color).toBe('blue')
  })

  it('0x6FAD7590, 0x6FAD7A90, 0x6FAD7BD0, 0x6FAD7D60: Globes truncating idiv, 0<clipH<=2 alive clamp, hover boxes & text pin persistence', () => {
    expect(GlobesHud.computeClipRect(MANA_GLOBE_BOUNDS, 1, 3, 0).clipH).toBe(26)
    expect(GlobesHud.computeClipRect(LIFE_GLOBE_BOUNDS, 1, 500, 2, false).clipH).toBe(0)
    expect(GlobesHud.computeClipRect(LIFE_GLOBE_BOUNDS, 7, 500, 2, false).clipH).toBe(2)
    expect(GlobesHud.computeClipRect(LIFE_GLOBE_BOUNDS, 7, 500, 2, true).clipH).toBe(1)

    const globes = new GlobesHud()
    globes.is640 = false
    globes.handleMouseMove(30, 525)
    expect(globes.lifeHovered).toBe(true)
    globes.handleMouseMove(110, 585)
    expect(globes.lifeHovered).toBe(true)
    globes.handleMouseMove(111, 550)
    expect(globes.lifeHovered).toBe(false)
    globes.handleMouseMove(800 - 111, 550)
    expect(globes.manaHovered).toBe(true)

    const pins: Array<[boolean, boolean]> = []
    globes.onTextPinChanged = (hp, mp) => pins.push([hp, mp])
    expect(globes.handleClick(65, 550)).toBe(true)
    expect(globes.lifeTextPinned).toBe(true)
    expect(pins).toEqual([[true, false]])
    globes.restorePersistedTextPins113c({ showHpText: false, showMpText: true })
    expect(globes.lifeTextPinned).toBe(false)
    expect(globes.manaTextPinned).toBe(true)
    expect(SHOW_HP_TEXT_STORAGE_KEY).toBe('d2_show_hp_text')
    expect(SHOW_MP_TEXT_STORAGE_KEY).toBe('d2_show_mp_text')
  })

  it('0x6FAD8CE0 & 0x6FB13880 & 0x6FB6E2E0 & 0x6FB72790 & 0x6FB73540: Panel blocking, Classic UI guard, 100ms reopen guard & InitUI reset', () => {
    const hud = new HudManager()
    hud.leftPanel = 'none'
    hud.hotkeys.openPopup = 'left'
    hud.syncControlBarPanels()
    expect(hud.controlBar.leftPanelOpen).toBe(true)
    hud.hotkeys.openPopup = null
    hud.leftPanel = 'imbue'
    expect(hud.controlBar.leftPanelOpen).toBe(false)
    hud.leftPanel = 'recipescroll'
    expect(hud.controlBar.leftPanelOpen).toBe(false)
    hud.leftPanel = 'char'
    expect(hud.controlBar.leftPanelOpen).toBe(true)

    expect(isUiBlockedInClassic113c(UI_113C.portraitStrip, false)).toBe(true)
    expect(isUiBlockedInClassic113c(UI_113C.hireling, false)).toBe(true)
    expect(isUiBlockedInClassic113c(UI_113C.recipeScroll, false)).toBe(true)
    expect(isUiBlockedInClassic113c(UI_113C.hireling, true)).toBe(false)

    hud.leftPanel = 'none'
    hud.worldPanels.gameExpansion = false
    hud.toggleLeftPanel('merc', 5000)
    expect(hud.leftPanel).toBe('none')
    hud.worldPanels.gameExpansion = true
    hud.toggleLeftPanel('merc', 5200)
    expect(hud.leftPanel).toBe('merc')

    hud.armUiReopenGuard113c(6000)
    expect((hud as any).uiReopenGuardUntilMs).toBe(6100)

    // 0x6FB73540 & B-I4: Multi-game S2C 0x01 GameFlags triggers InitUI on Game 1 AND Game 2 after world.reset(),
    // resetting endgameQuestState113c too.
    const world = new ClientWorld()
    const predictor = new LocalMovementPredictor({ initialX: 100, initialY: 100 })
    const automap = new AutomapView()
    const model = new HudModel({ world, hudManager: hud, predictor, automap, onCommand: () => {} })
    hud.helpOverlayOpen = true
    hud.controlBar.miniPanelOpen = false
    hud.syncEndgameQuestState113c({
      countdownDeadlineSec: 9999,
      countdownSec: 90,
      classicEndgameCompleted: true,
      classicEndgameTitleFlag: true,
      classicEndgameTitleBits: 1,
      expansionDiabloCompleted: false,
      baalQuestCompletedFlag: false,
    })
    ;(model as any)._pendingBeltUseByCol = [
      { itemId: 12, expiresAtMs: 9999 },
      { itemId: 34, expiresAtMs: 9999 },
      null,
      null,
    ]
    world.apply({ type: 'GameFlags', difficulty: 0, hardcore: false, expansion: true, ladder: false })
    model.syncFromWorld()
    expect(hud.leftPanel).toBe('none')
    expect(hud.helpOverlayOpen).toBe(false)
    // D2Client.dll 0x6FB73540: InitUI opens miniPanel (`UI[0x15] = 1`) on game join
    expect(hud.controlBar.miniPanelOpen).toBe(true)
    expect((model as any)._pendingBeltUseByCol).toEqual([null, null, null, null])
    expect(hud.endgameQuestState113c.countdownDeadlineSec).toBe(0)
    expect(hud.endgameQuestState113c.classicEndgameCompleted).toBe(false)

    // Game 2 after ClientWorld.reset(): _gameFlagsInitUiSeq stays monotonic so Game 2 ALWAYS triggers resetForInitUi()
    world.reset()
    hud.helpOverlayOpen = true
    hud.syncEndgameQuestState113c({
      countdownDeadlineSec: 8888,
      countdownSec: 60,
      classicEndgameCompleted: false,
      classicEndgameTitleFlag: false,
      classicEndgameTitleBits: 0,
      expansionDiabloCompleted: true,
      baalQuestCompletedFlag: true,
    })
    world.apply({ type: 'GameFlags', difficulty: 1, hardcore: false, expansion: true, ladder: false })
    model.syncFromWorld()
    expect(hud.helpOverlayOpen).toBe(false)
    expect(hud.endgameQuestState113c.countdownDeadlineSec).toBe(0)
    expect(hud.endgameQuestState113c.baalQuestCompletedFlag).toBe(false)

    // B-I3: Unified SetUIState camera shift flags (`resolvePanelCameraShiftFlags113c`) in both buildSceneSnapshot & tickSessionFrame
    const shiftSession = new OnlineSession()
    shiftSession.hudManager.leftPanel = 'msg'
    shiftSession.hudManager.rightPanel = 'none'
    expect(resolvePanelCameraShiftFlags113c(shiftSession.hudManager)).toEqual({ leftPanelOpen: false, rightPanelOpen: false })
    shiftSession.tick(40, 1000)
    expect(shiftSession.camera.panelShiftX).toBe(0)
    shiftSession.setWorldPaused(true)
    shiftSession.tick(40, 1040)
    expect(shiftSession.camera.panelShiftX).toBe(0)
    shiftSession.hudManager.leftPanel = 'imbue'
    shiftSession.hudManager.rightPanel = 'inv'
    expect(resolvePanelCameraShiftFlags113c(shiftSession.hudManager)).toEqual({ leftPanelOpen: false, rightPanelOpen: true })
    shiftSession.tick(40, 1080)
    expect(shiftSession.camera.panelShiftX).toBeGreaterThan(0)
    shiftSession.setWorldPaused(false)
    shiftSession.tick(40, 1120)
    expect(shiftSession.camera.panelShiftX).toBeGreaterThan(0)
    hud.leftPanel = 'none'
  })

  it('0x6FB14080, 0x6FB14110, 0x6FB14F50, 0x6FB15230: Escape Options Classic/muted guards, NaN gamma ramp, 5-row hitTest & wrap', () => {
    expect(CONTRAST_SLIDER_STEPS_113C).toBe(100)
    expect(GAMMA_SLIDER_STEPS_113C).toBe(21)
    expect(contrastFromSliderStep113c(0)).toBe(0)
    expect(contrastFromSliderStep113c(99)).toBe(CONTRAST_MAX_113C)
    expect(sliderStepFromContrast113c(50)).toBeGreaterThanOrEqual(48)
    expect(gammaFromSliderStep113c(0)).toBe(GAMMA_MIN_113C)
    expect(gammaFromSliderStep113c(20)).toBe(GAMMA_MAX_113C)
    expect(sliderStepFromGamma113c(155)).toBe(10)
    const ramp = buildFogGammaRamp113c(155, 100)
    expect(ramp[0]).toBe(0)
    expect(ramp[255]).toBe(255)

    // Ch-I3: NaN guards fall back to v1.13c defaults instead of producing NaN or an all-zero black LUT
    expect(gammaFromSliderStep113c(Number.NaN)).toBe(155)
    expect(contrastFromSliderStep113c(Number.NaN)).toBe(100)
    const nanRamp = buildFogGammaRamp113c(Number.NaN, Number.NaN)
    expect(nanRamp[255]).toBe(255)
    expect(nanRamp.reduce((a, b) => a + b, 0)).toBeGreaterThan(0)

    // 0x6FB15230: No translucent black backdrop plaque on Options submenu (only OptBar slider borders)
    const wp = new WorldPanelsHud()
    enterEscapeMenuScreen(wp, 'video')
    const { ctx, fillRects } = createMockCtx()
    const font = createTrackingFont()
    drawOptionsSubmenu(wp, ctx, 800, 600, 1000, { pentSpinImg: null, font })
    expect(fillRects.some((r) => r.fillStyle.includes('0.52'))).toBe(false)
    expect(fillRects.some((r) => r.w >= 450 && r.h >= 200)).toBe(false)

    // 0x6FB14080: Y-only hit test (mouse at x=5 far left still selects row at that Y!)
    const layout = computeOptionsSubmenuLayout('video', 800, 600, wp.optionsSubmenuSelectedIndex, 0, undefined, 'en')
    expect(layout.rows.length).toBeGreaterThan(2)
    expect(layout.rows[1]!.expansionOnly).toBe(true) // B-I6: resolution is expansionOnly (0x6FB9AAB8)
    const targetRow = layout.rows[1]!
    const midY = Math.round(targetRow.rowY + targetRow.rowHeight / 2)
    handleEscapeSubmenuMouseMove(wp, 5, midY, 800, 600)
    expect(wp.optionsSubmenuSelectedIndex).toBe(1)

    // 0x6FB14F50: Down arrow wraps cleanly
    wp.optionsSubmenuSelectedIndex = layout.rows.length - 1
    const wrappedRow = moveEscapeSubmenuSelection(wp, 1)
    expect(wrappedRow).toBe(0)

    // B-I6: Classic mode skips resolution row & refuses to mutate it
    wp.gameExpansion = false
    wp.optionsSubmenuSelectedIndex = 0
    expect(moveEscapeSubmenuSelection(wp, 1)).toBe(2) // skipped index 1 (resolution)
    wp.optionsSubmenuSelectedIndex = 1
    expect(adjustEscapeSubmenuHorizontal(wp, 1)).toBe(false)
    expect(activateEscapeSubmenuRow(wp, 1)).toBeNull()
    wp.gameExpansion = true

    // B-I6 / Ch-I4: Sound Options while audioMuted=true skips disabled rows 0 & 1 on entry and blocks horizontal mutation
    wp.escapeMenuFallbackSettings.audioMuted = true
    wp.escapeMenuFallbackSettings.masterVolume = 0.8
    enterEscapeMenuScreen(wp, 'sound', 0)
    expect(wp.optionsSubmenuSelectedIndex).toBe(2) // skipped disabled soundVolume(0) & musicVolume(1)
    wp.optionsSubmenuSelectedIndex = 0
    expect(adjustEscapeSubmenuHorizontal(wp, 1)).toBe(false)
    expect(wp.escapeMenuFallbackSettings.masterVolume).toBe(0.8)
    expect(wp.escapeMenuFallbackSettings.audioMuted).toBe(true)

    // Ch-I4: hitTestEscapeMenu returns valid rowsMeta indices >= 3 (not capped to 0..2)
    const fiveRows = [0, 1, 2, 3, 4].map((i) => ({ y: 135 + i * 50, type: 0, disabled: false }))
    expect(hitTestEscapeMenu(400, 295, 800, 600, fiveRows)).toBe(3)
    expect(hitTestEscapeMenu(400, 345, 800, 600, fiveRows)).toBe(4)

    // R3 (Challenger R2-M2): NaN defaultSelectedIndex never leaks NaN into optionsSubmenuSelectedIndex
    enterEscapeMenuScreen(wp, 'sound', Number.NaN)
    expect(Number.isFinite(wp.optionsSubmenuSelectedIndex)).toBe(true)
    expect(wp.optionsSubmenuSelectedIndex).toBe(2) // audioMuted=true skips 0 & 1
    wp.escapeMenuFallbackSettings.audioMuted = false
    enterEscapeMenuScreen(wp, 'sound', Number.NaN)
    expect(wp.optionsSubmenuSelectedIndex).toBe(0)
    enterEscapeMenuScreen(wp, 'main', Number.NaN)
    expect(wp.optionsSubmenuSelectedIndex).toBe(0)
  })

  it('0x6FB6FCA0, 0x6FB6FEC0, 0x6FB71580, 0x6FB719B0, 0x6FB71A20: Monster sublines/live resists, item colors & localized loading screen', () => {
    const uberSub = buildMonsterHoverSubtext(
      {
        name: 'Uber Mephisto',
        hcIdx: 704,
        hp: 100,
        maxHp: 100,
        rank: 'unique',
        isDemon: true,
        resistances: { cold: 100, lightning: 110, poison: 110 },
      },
      'en',
    )
    expect(uberSub.line2).toBe('')

    const normalSub = buildMonsterHoverSubtext(
      {
        name: 'Fallen',
        hcIdx: 19,
        hp: 50,
        maxHp: 50,
        rank: 'unique',
        isDemon: true,
        modifiers: ['strong'],
        resistances: { fire: 100, cold: 100 },
      },
      'en',
    )
    expect(normalSub.line1Y).toBe(49)
    expect(normalSub.line2Y).toBe(59)
    // 0x6FB6FCA0: comma inherits preceding immunity color (not reset to white)
    expect(normalSub.line2Colored).toBe('ÿc1Immune to Fire, ÿc3Immune to Cold')

    // B-B3: Real StatList + mergeStateStats (Conviction -20 fire res) properly breaks 110 -> 90 immunity
    // while preserving 130 -> 110 unbroken immunity on real ClientUnits!
    const brokenStats = new StatList()
    brokenStats.mergeStateStats(28, [{ statId: 39, param: 0, value: -20 }])
    const brokenUnit: any = {
      id: 77,
      unitType: 'monster',
      classId: 19, // Fallen (static fire res 0; + Fire Enchanted uMod 9 -> +75; test with base + uMod via real StatList)
      name: 'Fallen',
      hp: 50,
      maxHp: 50,
      bossMods: [9, 25], // +75 + 40? verify via baseStats & state-only!
      stats: brokenStats,
    }
    const baseAndStateStats = new StatList()
    baseAndStateStats.set(39, 110)
    baseAndStateStats.mergeStateStats(28, [{ statId: 39, param: 0, value: -20 }])
    const brokenBaseInfo = clientUnitToMonsterTargetInfo({
      ...brokenUnit,
      bossMods: [],
      stats: baseAndStateStats,
    })
    expect(brokenBaseInfo?.resistances?.fire).toBe(90) // 110 - 20 = 90 (immunity broken!)

    const unbrokenBaseStats = new StatList()
    unbrokenBaseStats.set(39, 130)
    unbrokenBaseStats.mergeStateStats(28, [{ statId: 39, param: 0, value: -20 }])
    const unbrokenBaseInfo = clientUnitToMonsterTargetInfo({
      ...brokenUnit,
      bossMods: [],
      stats: unbrokenBaseStats,
    })
    expect(unbrokenBaseInfo?.resistances?.fire).toBe(110) // 130 - 20 = 110 (still immune!)

    // State-only delta on a real ClientUnit (when MonStats base resist is NOT in baseStats):
    // Fire Enchanted Fallen + Conviction (-20) reduces static+uMod resistance by exactly 20 without wiping base resist!
    const stateOnlyUnit = new ClientUnit({
      id: 78,
      unitType: 'monster',
      classId: 19,
      name: 'Fallen',
      x: 100,
      y: 100,
      lifePct: 50,
      bossMods: [9], // Fire Enchanted (+75 fire res)
    })
    stateOnlyUnit.stats.mergeStateStats(28, [{ statId: 39, param: 0, value: -20 }])
    const stateOnlyNoConvictionUnit = new ClientUnit({
      id: 79,
      unitType: 'monster',
      classId: 19,
      name: 'Fallen',
      x: 100,
      y: 100,
      lifePct: 50,
      bossMods: [9],
    })
    const stateOnlyInfo = clientUnitToMonsterTargetInfo(stateOnlyUnit)
    const stateOnlyNoConviction = clientUnitToMonsterTargetInfo(stateOnlyNoConvictionUnit)
    expect(stateOnlyInfo!.resistances!.fire!).toBe(stateOnlyNoConviction!.resistances!.fire! - 20)

    // B-I5 / B-M5: Act loading screen renders full-screen black + loadingDoorLocal (CHI) with ZERO HUD chrome on top
    const loadHud = new HudManager()
    loadHud.enableIdleThrottle = false
    loadHud.lang = 'CHI'
    const loadCtx = createMockCtx()
    ;(loadHud as any).hudCanvas = {
      width: 800,
      height: 600,
      style: {},
      getContext: () => loadCtx.ctx,
    }
    loadHud.ctx = loadCtx.ctx
    const fakeLocalDoor = { naturalWidth: 2560, width: 2560, height: 256 } as HTMLImageElement
    const fakeGlobalDoor = { naturalWidth: 2560, width: 2560, height: 256 } as HTMLImageElement
    ;(loadHud as any).images.set('loadingDoorLocal', fakeLocalDoor)
    ;(loadHud as any).images.set('loadingDoor', fakeGlobalDoor)
    loadHud.beginActLoadingScreen113c(2)
    loadHud.advanceActLoadingProgress113c(0.5)
    // R3 (Challenger R2-I1): full-screen act loading screen intercepts world clicks everywhere
    expect(isPointInterceptedByHud(loadHud, 200, 200)).toBe(true)
    loadHud.render(2000)
    expect(loadCtx.fillRects).toHaveLength(1)
    expect(loadCtx.fillRects[0]).toMatchObject({ x: 0, y: 0, w: 800, h: 600, fillStyle: '#000000' })
    expect(loadCtx.drawImages).toHaveLength(1)
    expect(loadCtx.drawImages[0]!.img).toBe(fakeLocalDoor)
    loadHud.finishActLoadingScreen113c()
    expect(isPointInterceptedByHud(loadHud, 200, 200)).toBe(false)

    // R3 (Gate 1 r2): authentic `nowMs < uiReopenGuardUntilMs` without artificial 150ms cap
    loadHud.armUiReopenGuard113c(10_000)
    expect(loadHud.isChatOrMenuOpenBlocked113c(5_000)).toBe(true)
    expect(loadHud.isChatOrMenuOpenBlocked113c(10_099)).toBe(true)
    expect(loadHud.isChatOrMenuOpenBlocked113c(10_100)).toBe(false)

    const wp = new WorldPanelsHud()
    wp.lang = 'ENG'
    const checkColor = (item: Record<string, unknown>, expected: string) => {
      const { ctx } = createMockCtx()
      const font = createTrackingFont()
      wp.drawItemTooltip(ctx, { item: { nameZh: item.name, ...item } as any, x: 300, y: 300 }, font)
      expect(font.calls[0]?.opts?.color).toBe(expected)
    }
    checkColor({ id: '1', code: 'leg', name: "Wirt's Leg", quality: 'normal', invWidth: 1, invHeight: 3, allowedSlots: [], stats: [] }, 'white')
    checkColor({ id: '2', code: 'r31', name: 'Jah Rune', quality: 'rune', invWidth: 1, invHeight: 1, allowedSlots: [], stats: [] }, 'orange')
    checkColor({ id: '3', code: 'pk1', name: 'Key of Terror', quality: 'normal', invWidth: 1, invHeight: 1, allowedSlots: [], stats: [] }, 'orange')
    checkColor({ id: '4', code: 'crs', name: 'Call to Arms', quality: 'rune', runewordRunes: "'AmnRalMalIstOhm'", invWidth: 2, invHeight: 3, allowedSlots: [], stats: [] }, 'gold')
    checkColor({ id: '5', code: 'swd', name: 'Tempered Sword', quality: 'tempered', invWidth: 1, invHeight: 3, allowedSlots: [], stats: [] }, 'darkgreen')
    checkColor({ id: '6', code: 'swd', name: 'Ethereal Sword', quality: 'normal', ethereal: true, invWidth: 1, invHeight: 3, allowedSlots: [], stats: [] }, 'gray')

    expect(resolveLoadingScreenPath113c(0)).toBe('DATA\\GLOBAL\\UI\\Loading\\Loadingscreen')
    expect(resolveLoadingScreenPath113c(9)).toBe('DATA\\LOCAL\\UI\\LoadingScreen')
  })
})
