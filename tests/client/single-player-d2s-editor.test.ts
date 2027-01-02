import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  isD2sNewCharacterHeader113c,
  readD2sSave113c,
  verifyD2sChecksum,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { CHARACTER_CLASS_CODES } from '../../src/common/units/classes.ts'
import { getInventoryGoldLimit, STASH_GOLD_CAP } from '../../src/common/items/inventory-model.ts'
import {
  createInitialFlowState,
} from '../../src/client/frontend/flow-state.ts'
import {
  FrontendRenderer,
  type FrontendManifest,
} from '../../src/client/frontend/frontend-renderer.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import {
  applyCharacterQuickPreset,
  applyD2sEditorDraft,
  applyDerivedVitalsToDraft,
  applyQuestStage,
  applyStoryProgressPreset,
  applyWaypointScopePreset,
  autoFillSkillPrerequisites,
  CLASS_SKILL_BASE_113C,
  computeDerivedVitals113c,
  computeExpectedPointBudgets113c,
  countCompletedQuests,
  countUnlockedWaypoints,
  D2S_MAX_CORE_STAT_113C,
  D2S_MAX_SKILL_PTS_113C,
  D2S_MAX_STAT_PTS_113C,
  D2S_MAX_VITAL_DISPLAY_113C,
  getAkaraRespecState,
  getCowKingKilled,
  getEditorCharacterTitle,
  getEditorClassSkillTabs,
  loadD2sEditorDraft,
  normalizeQuestWord113c,
  QUEST_EDITOR_CATALOG_113C,
  resetDraftAttributes,
  resetDraftSkills,
  resolveQuestStageId113c,
  setActWaypoints,
  setAkaraRespecState,
  setAllSkillsLevel,
  setCowKingKilled,
  setDraftLevelWithExp,
  setSkillTabLevel,
} from '../../src/client/session/single-player-d2s-editor.ts'
import { LocalKernelD2gsAdapter113c } from '../../src/server-host/loopback-adapter-impl.ts'
import { LocalLobbyProvider } from '../../src/server-host/loopback-adapter.ts'

function collectD2sFixtures(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      collectD2sFixtures(full, out)
    } else if (name.endsWith('.d2s')) {
      out.push(full)
    }
  }
  return out.sort()
}

function createMinimalManifest(): FrontendManifest {
  return {
    baseWidth: 800,
    baseHeight: 600,
    assets: {},
    fonts: {},
    animStrips: {},
    strings: {
      en: {
        createNewCharacter: 'CREATE NEW CHARACTER',
        convertToExpansion: 'CONVERT TO EXPANSION',
        deleteCharacter: 'DELETE CHARACTER',
        exit: 'EXIT',
        ok: 'OK',
      },
    },
  } as unknown as FrontendManifest
}

describe('Single-Player .d2s Save Editor (v1.13c)', () => {
  const oracleRoot = join(process.cwd(), 'tests', 'fixtures', 'oracle')
  const fixturePaths = collectD2sFixtures(oracleRoot)

  it('losslessly round-trips ALL full real 1.13c .d2s fixtures with zero data corruption', () => {
    let fullCount = 0
    for (const filePath of fixturePaths) {
      const raw = new Uint8Array(readFileSync(filePath))
      if (isD2sNewCharacterHeader113c(raw)) continue
      fullCount++

      const orig = readD2sSave113c(raw)
      const draft = loadD2sEditorDraft(raw)
      const applied = applyD2sEditorDraft(draft)

      expect(applied.ok, `Round-trip failed for ${filePath}`).toBe(true)
      expect(applied.checksumValid).toBe(true)
      expect(verifyD2sChecksum(applied.bytes)).toBe(true)

      const rt = applied.parsed
      expect(rt.name).toBe(orig.name)
      expect(rt.classId).toBe(orig.classId)
      expect(rt.level).toBe(orig.level)
      expect(rt.statusFlags).toBe(orig.statusFlags)
      expect(rt.progression).toBe(orig.progression)
      expect(rt.activeDifficulty).toBe(orig.activeDifficulty)
      expect(rt.activeAct).toBe(orig.activeAct)
      expect(rt.mapSeed).toBe(orig.mapSeed)

      // Exact fixed-point vitals & core attributes
      expect(rt.attributes.strength).toBe(orig.attributes.strength)
      expect(rt.attributes.dexterity).toBe(orig.attributes.dexterity)
      expect(rt.attributes.vitality).toBe(orig.attributes.vitality)
      expect(rt.attributes.energy).toBe(orig.attributes.energy)
      expect(rt.attributes.statPts).toBe(orig.attributes.statPts)
      expect(rt.attributes.skillPts).toBe(orig.attributes.skillPts)
      expect(rt.attributes.hitpointsFixed).toBe(orig.attributes.hitpointsFixed)
      expect(rt.attributes.maxHpFixed).toBe(orig.attributes.maxHpFixed)
      expect(rt.attributes.manaFixed).toBe(orig.attributes.manaFixed)
      expect(rt.attributes.maxManaFixed).toBe(orig.attributes.maxManaFixed)
      expect(rt.attributes.staminaFixed).toBe(orig.attributes.staminaFixed)
      expect(rt.attributes.maxStaminaFixed).toBe(orig.attributes.maxStaminaFixed)
      expect(rt.attributes.experience).toBe(orig.attributes.experience)
      expect(Array.from(rt.skillLevels)).toEqual(Array.from(orig.skillLevels))

      // Untouched inventory, corpse, mercenary, iron golem preserved verbatim
      expect(rt.items.map((i) => i.code)).toEqual(orig.items.map((i) => i.code))
      expect(rt.corpseItems.length).toBe(orig.corpseItems.length)
      expect(rt.merc.seed).toBe(orig.merc.seed)
      expect(rt.merc.experience).toBe(orig.merc.experience)
      expect(rt.mercItems.map((i) => i.code)).toEqual(orig.mercItems.map((i) => i.code))
      expect(rt.ironGolem?.code ?? null).toBe(orig.ironGolem?.code ?? null)

      // Normalized quests match D2Common.#10795 fixed point
      for (let d = 0; d < 3; d++) {
        for (let q = 0; q < 48; q++) {
          expect(rt.quests[d]![q]).toBe(normalizeQuestWord113c(q, orig.quests[d]![q]!))
        }
      }
    }
    expect(fullCount).toBeGreaterThanOrEqual(60)
  })

  it('enforces 1.13c attribute bit widths, Experience.txt sync, CharStats vitals, gold caps, and titles', async () => {
    const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x113c9999 })
    await lobby.createCharacter({ name: 'StatHero', classId: 1, expansion: true })
    const raw = lobby.getCharacterD2s('StatHero')!
    const draft = loadD2sEditorDraft(raw)

    // Level 85 Experience.txt sync + derived Sorceress vitals
    setDraftLevelWithExp(draft, 85, { recalculateVitals: true })
    expect(draft.level).toBe(85)
    expect(draft.experience).toBeGreaterThan(1_000_000_000)

    // Complete A3Q1 Golden Bird in Normal & Nightmare -> +40 Life, A3Q4 in Normal -> +5 Stat, A1Q1/A2Q1/A4Q1 -> +4 Skills
    applyQuestStage(draft, 0, 'a3q1', 'completed')
    applyQuestStage(draft, 1, 'a3q1', 'completed')
    applyQuestStage(draft, 0, 'a3q4', 'completed')
    applyQuestStage(draft, 0, 'a1q1', 'completed')
    applyQuestStage(draft, 0, 'a2q1', 'completed')
    applyQuestStage(draft, 0, 'a4q1', 'completed')

    const vitals = computeDerivedVitals113c(draft)
    // Sorceress: base life 40 + 84*1 + (10-10)*2 + 2*20 = 164
    expect(vitals.goldenBirdCount).toBe(2)
    expect(vitals.maxHp).toBe(164)
    applyDerivedVitalsToDraft(draft)
    expect(draft.maxHp).toBe(164)
    expect(draft.hp).toBe(164)

    const budgets = computeExpectedPointBudgets113c(draft)
    expect(budgets.questStatBonus).toBe(5)
    expect(budgets.totalStatPoints).toBe(84 * 5 + 5)
    expect(budgets.questSkillBonus).toBe(4)
    expect(budgets.totalSkillPoints).toBe(84 + 4)

    // Test overflow clamping protections (10-bit str/statPts, 8-bit skillPts, 21-bit vitals, 1.13c gold caps)
    draft.strength = 9999
    draft.statPts = 5000
    draft.skillPts = 999
    draft.maxHp = 99999
    draft.hp = 99999
    draft.gold = 99_999_999
    draft.goldBank = 99_999_999
    draft.progression = 15
    draft.isHardcore = true
    draft.isDead = true

    expect(getEditorCharacterTitle(draft).en).toBe('Guardian')
    const applied = applyD2sEditorDraft(draft)
    expect(applied.ok).toBe(true)
    expect(applied.warnings.length).toBe(2) // inventory gold & stash gold clamped notices
    expect(applied.parsed.attributes.strength).toBe(D2S_MAX_CORE_STAT_113C)
    expect(applied.parsed.attributes.statPts).toBe(D2S_MAX_STAT_PTS_113C)
    expect(applied.parsed.attributes.skillPts).toBe(D2S_MAX_SKILL_PTS_113C)
    expect(applied.parsed.attributes.maxHpFixed >>> 8).toBe(D2S_MAX_VITAL_DISPLAY_113C)
    expect(applied.parsed.attributes.gold).toBe(getInventoryGoldLimit(85))
    expect(applied.parsed.attributes.goldBank).toBe(STASH_GOLD_CAP)
    expect(applied.parsed.isHardcore).toBe(true)
    expect(applied.parsed.isDead).toBe(true)

    // Revive Dead Hardcore character & reset attributes
    const draft2 = loadD2sEditorDraft(applied.bytes)
    draft2.isDead = false
    resetDraftAttributes(draft2, true)
    expect(draft2.strength).toBe(10) // Sorceress base Str
    expect(draft2.statPts).toBe(84 * 5 + 5)
    const revived = applyD2sEditorDraft(draft2)
    expect(revived.parsed.isHardcore).toBe(true)
    expect(revived.parsed.isDead).toBe(false)
  })

  it('covers all 7 classes × 30 skills (210 skills), prerequisite auto-fill, reset refund, and cap modes', async () => {
    for (const cls of CHARACTER_CLASS_CODES) {
      const tabs = getEditorClassSkillTabs(cls)
      expect(tabs.length).toBe(3)
      const seenSlots = new Set<number>()
      for (const tab of tabs) {
        expect(tab.skills.length).toBe(10)
        for (const s of tab.skills) {
          expect(s.slotIndex).toBeGreaterThanOrEqual(0)
          expect(s.slotIndex).toBeLessThan(30)
          expect(s.row).toBeGreaterThanOrEqual(1)
          expect(s.row).toBeLessThanOrEqual(6)
          expect(s.col).toBeGreaterThanOrEqual(1)
          expect(s.col).toBeLessThanOrEqual(3)
          expect(s.nameZh.length).toBeGreaterThan(0)
          expect(s.nameEn.length).toBeGreaterThan(0)
          seenSlots.add(s.slotIndex)
        }
      }
      expect(seenSlots.size, `Class ${cls} must cover all 30 skill slots`).toBe(30)
    }

    // Sorceress skill prerequisite auto-fill (Frozen Orb = 64 -> slot 28)
    const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x113c2222 })
    await lobby.createCharacter({ name: 'OrbHero', classId: 1 })
    const draft = loadD2sEditorDraft(lobby.getCharacterD2s('OrbHero')!)
    const sorBase = CLASS_SKILL_BASE_113C.sor // 36
    draft.skillLevels[64 - sorBase] = 20 // Frozen Orb = 20
    const added = autoFillSkillPrerequisites(draft)
    expect(added).toBeGreaterThanOrEqual(5)
    // Frozen Orb requires Blizzard (59) -> Glacial Spike (55) -> Ice Blast (45) -> Ice Bolt (39) + Frost Nova (44)
    expect(draft.skillLevels[59 - sorBase]).toBe(1)
    expect(draft.skillLevels[55 - sorBase]).toBe(1)
    expect(draft.skillLevels[45 - sorBase]).toBe(1)
    expect(draft.skillLevels[39 - sorBase]).toBe(1)
    expect(draft.skillLevels[44 - sorBase]).toBe(1)

    // Standard cap clamps > 20; unlocked cap persists Lv.50
    draft.skillLevels[64 - sorBase] = 50
    draft.allowUnlockedSkillCap = false
    expect(applyD2sEditorDraft(draft).parsed.skillLevels[64 - sorBase]).toBe(20)

    draft.allowUnlockedSkillCap = true
    expect(applyD2sEditorDraft(draft).parsed.skillLevels[64 - sorBase]).toBe(50)

    // Tab max & reset refund
    draft.allowUnlockedSkillCap = false
    setSkillTabLevel(draft, 2, 20)
    setAllSkillsLevel(draft, 5)
    expect(draft.skillLevels.every((v) => v === 5)).toBe(true)
    resetDraftSkills(draft, true)
    expect(draft.skillLevels.every((v) => v === 0)).toBe(true)
    expect(draft.skillPts).toBe(150)
  })

  it('supports all 3×39 waypoint scope presets while enforcing Rogue Encampment (#0) invariant', async () => {
    const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x113c3333 })
    await lobby.createCharacter({ name: 'WpHero', classId: 3 })
    const draft = loadD2sEditorDraft(lobby.getCharacterD2s('WpHero')!)

    applyWaypointScopePreset(draft, 0, 'towns')
    expect(countUnlockedWaypoints(draft, 0)).toBe(5)
    expect([0, 9, 18, 27, 30].every((i) => draft.waypoints[0][i])).toBe(true)

    applyWaypointScopePreset(draft, 0, 'act3')
    expect(countUnlockedWaypoints(draft, 0)).toBe(27)

    applyWaypointScopePreset(draft, 1, 'all_diff')
    expect(countUnlockedWaypoints(draft, 1)).toBe(39)

    setActWaypoints(draft, 0, 1, false)
    expect(draft.waypoints[0][0]).toBe(true) // WP 0 locked ON per D2Common.#10979
    expect(draft.waypoints[0][1]).toBe(false)

    applyWaypointScopePreset(draft, 0, 'all_3_diffs')
    expect(countUnlockedWaypoints(draft, 0)).toBe(39)
    expect(countUnlockedWaypoints(draft, 1)).toBe(39)
    expect(countUnlockedWaypoints(draft, 2)).toBe(39)

    applyWaypointScopePreset(draft, 2, 'reset')
    expect(countUnlockedWaypoints(draft, 2)).toBe(1)
    expect(draft.waypoints[2][0]).toBe(true)

    const applied = applyD2sEditorDraft(draft)
    expect(applied.ok).toBe(true)
    // Verify WS headers & bits survived binary serialization
    expect(applied.parsed.waypoints[0][0]).toBe(0x02)
    expect(applied.parsed.waypoints[0][1]).toBe(0x01)
    const reloaded = loadD2sEditorDraft(applied.bytes)
    expect(countUnlockedWaypoints(reloaded, 0)).toBe(39)
    expect(countUnlockedWaypoints(reloaded, 1)).toBe(39)
    expect(countUnlockedWaypoints(reloaded, 2)).toBe(1)
  })

  it('edits all 27 quests, Akara Respec, Cow King, and per-difficulty starting Acts cleanly and verifies live load inside d2kern-113c', async () => {
    expect(QUEST_EDITOR_CATALOG_113C.length).toBe(27)
    // Confirm non-sequential 1.13c word mappings match D2Game/D2Client ground truth
    const wordOf = (id: string) => QUEST_EDITOR_CATALOG_113C.find((q) => q.questId === id)?.wordIndex
    expect(wordOf('a1q5')).toBe(3)
    expect(wordOf('a1q3')).toBe(4)
    expect(wordOf('a1q4')).toBe(5)
    expect(wordOf('a3q4')).toBe(17)
    expect(wordOf('a3q3')).toBe(18)
    expect(wordOf('a3q2')).toBe(19)
    expect(wordOf('a3q1')).toBe(20)
    expect(wordOf('a4q3')).toBe(26)
    expect(wordOf('a4q2')).toBe(27)

    const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x113c4444 })
    await lobby.createCharacter({ name: 'QuestHero', classId: 1 })
    const draft = loadD2sEditorDraft(lobby.getCharacterD2s('QuestHero')!)

    // Apply Lv.85 Hell-ready preset, then customize Hell Act 3, A1Q1 reward pending, Cow King, and Respec
    applyCharacterQuickPreset(draft, 'lv85_mf')
    applyStoryProgressPreset(draft, 0, 'clear_diff')
    applyStoryProgressPreset(draft, 1, 'clear_diff')
    applyStoryProgressPreset(draft, 2, 'start_act_3')
    applyQuestStage(draft, 2, 'a1q1', 'reward_pending')
    applyQuestStage(draft, 2, 'a5q1', 'reward_pending')
    setAkaraRespecState(draft, 2, 'available')
    setCowKingKilled(draft, 2, true)
    // Changing a1q3 stage must preserve Cow King bit 10 on word 4!
    applyQuestStage(draft, 2, 'a1q3', 'completed')
    expect(getCowKingKilled(draft, 2)).toBe(true)
    expect(getAkaraRespecState(draft, 2)).toBe('available')
    expect(countCompletedQuests(draft, 0)).toBe(27)

    // Assign Sorceress Frozen Orb 20 + Teleport 1 + prereqs
    const sorBase = CLASS_SKILL_BASE_113C.sor
    draft.skillLevels[64 - sorBase] = 20 // Frozen Orb
    draft.skillLevels[54 - sorBase] = 1 // Teleport
    autoFillSkillPrerequisites(draft)

    // Distinct starting act per difficulty: Normal Act 5 (4), Nightmare Act 5 (4), Hell Act 3 (2)
    draft.difficultyActs = [4, 4, 2]
    draft.activeDifficulty = 0 // Normal active by default, then we will enter Hell explicitly!
    draft.strength = 156
    draft.vitality = 250
    applyDerivedVitalsToDraft(draft)

    const applied = applyD2sEditorDraft(draft)
    expect(applied.ok).toBe(true)
    await lobby.importCharacterD2s(applied.bytes)

    // 1. Enter Normal (difficulty 0) -> verify ALL 27 completed quests survive d2kern-113c +0xD4 join callbacks!
    const normAdapter = await lobby.enterGame({ charName: 'QuestHero', difficulty: 0 })
    expect(normAdapter).toBeInstanceOf(LocalKernelD2gsAdapter113c)
    const normSession = new OnlineSession()
    const normEvents: ServerEvent[] = []
    normSession.onServerEvent((ev) => normEvents.push(ev))
    normSession.attachGameServer(normAdapter)
    normSession.tick(40, 40)

    // Spawned directly in Act 5 Harrogath (Area 109)!
    expect(normSession.world.areaId).toBe(109)
    expect(normSession.world.self.level).toBe(85)
    expect(normSession.world.self.gold).toBe(850_000)
    expect(normSession.world.self.stashGold).toBe(STASH_GOLD_CAP)
    expect(normSession.world.self.skills.get(64)).toBe(20)
    expect(normSession.world.self.skills.get(54)).toBe(1)

    // Request Quest Info (C2S 0x40) -> check S2C 0x28 words survived without +0xD4 wipeout
    normSession.sendCommand({ type: 'RequestQuestData' })
    normSession.tick(40, 80)
    const qInfoEvent = [...normEvents]
      .reverse()
      .find((e) => e.type === 'QuestState' && e.source === 0x28)
    expect(qInfoEvent).toBeDefined()
    if (qInfoEvent && qInfoEvent.type === 'QuestState' && qInfoEvent.quests) {
      for (const desc of QUEST_EDITOR_CATALOG_113C) {
        const w = qInfoEvent.quests[desc.wordIndex] ?? 0
        expect(
          (w & 0x0001) !== 0,
          `Normal ${desc.questId} (word ${desc.wordIndex}) wiped on d2kern-113c join: 0x${w.toString(16)}`,
        ).toBe(true)
      }
      // Specifically check A5Q3 +10 All Resist bit 7 (0x0081) survived
      expect((qInfoEvent.quests[37] ?? 0) & 0x0081).toBe(0x0081)
    }
    await normSession.leaveGame()

    // 2. Now switch to Hell (difficulty 2) -> verify per-difficulty activeAct spawns directly in Act 3 Kurast Docks (Area 75)!
    const hellAdapter = await lobby.enterGame({ charName: 'QuestHero', difficulty: 2 })
    const hellSession = new OnlineSession()
    const hellEvents: ServerEvent[] = []
    hellSession.onServerEvent((ev) => hellEvents.push(ev))
    hellSession.attachGameServer(hellAdapter)
    hellSession.tick(40, 40)

    expect(hellSession.world.areaId).toBe(75)
    hellSession.sendCommand({ type: 'RequestQuestData' })
    hellSession.tick(40, 80)
    const hellQ = [...hellEvents]
      .reverse()
      .find((e) => e.type === 'QuestState' && e.source === 0x28)
    expect(hellQ).toBeDefined()
    if (hellQ && hellQ.type === 'QuestState' && hellQ.quests) {
      const a1q1Word = hellQ.quests[1] ?? 0
      const a1q1Desc = QUEST_EDITOR_CATALOG_113C.find((q) => q.questId === 'a1q1')!
      expect(resolveQuestStageId113c(a1q1Word, a1q1Desc)).toBe('reward_pending')
      // Word 41 Akara Respec available (0x8002)
      expect(((hellQ.quests[41] ?? 0) & 0x0002) !== 0).toBe(true)
      // Word 4 Cow King bit 10 preserved alongside A1Q3 completed
      expect((hellQ.quests[4] ?? 0) & 0x0401).toBe(0x0401)
    }
    await hellSession.leaveGame()
  })

  it('exposes char_select_edit_d2s button strictly in Single Player and hides it on Battle.net or when disabled', () => {
    const mockCtx = {
      imageSmoothingEnabled: false,
      save: vi.fn(),
      restore: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      drawImage: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 40 })),
    } as unknown as CanvasRenderingContext2D
    const mockCanvas = {
      width: 800,
      height: 600,
      style: {},
      getContext: () => mockCtx,
    } as unknown as HTMLCanvasElement

    const state = createInitialFlowState()
    state.stage = 'char_select'
    state.playMode = 'single'
    state.singlePlayerEnabled = true
    state.roster = [
      {
        id: 'solo-hero-1',
        name: 'SoloHero',
        classId: 'so',
        heroToken: 'so',
        className: 'Sorceress',
        level: 40,
        isExpansion: true,
        isHardcore: false,
        isLadder: false,
        progression: 5,
        createdAt: 1,
      },
    ]
    state.selectedSlotIndex = 0

    const renderer = new FrontendRenderer(mockCanvas, state)
    renderer.manifest = createMinimalManifest()
    renderer.setAsyncHandlers({
      onOpenSinglePlayerSaveManager: () => {},
      onExportSinglePlayerCharacter: () => {},
      onEditSinglePlayerCharacter: () => {},
    })

    const spButtons = renderer.getActiveButtons()
    const editBtn = spButtons.find((b) => b.id === 'char_select_edit_d2s')
    expect(editBtn).toBeDefined()
    expect(editBtn?.x).toBe(639)
    expect(editBtn?.y).toBe(416)
    expect(editBtn?.disabled).toBe(false)

    // Battle.net Online -> strictly hidden
    state.playMode = 'bnet'
    expect(renderer.getActiveButtons().some((b) => b.id === 'char_select_edit_d2s')).toBe(false)

    // Single Player disabled by site-config -> strictly hidden
    state.playMode = 'single'
    state.singlePlayerEnabled = false
    expect(renderer.getActiveButtons().some((b) => b.id === 'char_select_edit_d2s')).toBe(false)
  })
})
