/**
 * Wave C2b (#2183 part 1, cli-s2 P2, 67 findings) deterministic v1.13c parity regression suite.
 *
 * Every test exercises real live client code paths (CommandMapper, HudManager, HudModel,
 * WorldPanels, PartyTradePanel, NpcDialogMenu, HirelingPanel, InventoryPanel, LeftDockRenderer,
 * HudWorldOverlays, ClientWorld, chat-113c, key-bindings) against official v1.13c DLL VAs.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  D2_CMD,
  DEFAULT_KEY_113C,
  DEFAULT_KEY_113C_BUILTIN_FALLBACK,
  VK_NONE,
  mouseButtonToBindingCode113c,
  parseDefaultKeyFile113c,
  vkToBindingCode,
} from '../../src/client/settings/default-key-113c.ts'
import {
  createDefaultKeyBindings,
  formatKeyBindingCode,
  sanitizeKeyBindings,
} from '../../src/client/settings/key-bindings.ts'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { OutboundRateLimiter } from '../../src/client/session/rate-limiter.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import {
  handleHudKeyDown,
  handleHudMouseDown,
  handleHudMouseMove,
  handleHudMouseUp,
  isPointInterceptedByHud,
} from '../../src/client/ui/hud-input-router.ts'
import {
  drawPortraitLifeBar113c,
  getMercPortraitFrameX113c,
  hasVisibleTopLeftPortraits,
  renderChatInputBox,
  renderChatOverlay,
  renderOverheadSpeechBubbles,
} from '../../src/client/ui/hud-world-overlays.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { ClickButtonId, type ClientCommand } from '../../src/netproto/index.ts'
import { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'
import {
  drawPartyPanelImpl,
  truncatePartyAreaName113c,
} from '../../src/client/ui/panels/party-trade-panel.ts'
import {
  buildNpcMenuOptions,
  computeNpcSpeechBoxRect113c,
  initNpcGossipRotation113c,
  resolveNpcMenuHeaderText113c,
} from '../../src/client/ui/panels/npc-dialog-menu.ts'
import { getTownNpcDescriptorByHcIdx } from '../../src/common/units/npc-table.ts'
import { npcTransactionMessageKey } from '../../src/client/ui-model/hud-command-actions.ts'
import {
  resolveChainedNpcSpeechId113c,
  STANDALONE_SPEECH_CLOSE_ACK_IDS_113C,
} from '../../src/client/ui-model/hud-world-sync.ts'
import { enforceActiveInteractionRange113c } from '../../src/client/session/session-level-navigation.ts'
import { NON_MENU_NPC_CLASS_IDS_113C } from '../../src/client/world/client-world.ts'
import {
  computeChatOverlayLayout113c,
  computeOverheadBubbleLayout113c,
  isPlayerOverheadWhitelistedStrId113c,
  OVERHEAD_BUBBLE_MAX_LINES,
  resolveOverheadBubbleOverlap113c,
  resolveOverheadBubbleText113c,
} from '../../src/common/chat/chat-113c.ts'
import {
  MONSTER_CJK_SUBTITLE_TABLE_113C,
  PLAYER_CJK_SUBTITLE_TABLES_113C,
  resolveCjkVoiceSubtitle113c,
} from '../../src/common/chat/cjk-voice-subtitles-113c.ts'
import {
  handleServerEvent,
  submitSessionChatInput,
} from '../../src/client/session/session-event-processor.ts'
import {
  computeCursorItemGridPlacement,
  drawGridItemBackdropCells113c,
  drawPanelGoldBox113c,
  GRID_ITEM_BG_BLUE,
  GRID_ITEM_BG_GREEN,
  GRID_ITEM_BG_RED,
  GRID_ITEM_BG_UNIDENTIFIED,
  GRID_ITEM_BG_YELLOW,
  InventoryPanel,
} from '../../src/client/ui/inventory.ts'
import {
  resolveVendorButtonLayout,
  resolveVendorDefaultTab113c,
  TRADER_CLASS_IDS,
} from '../../src/client/ui/panels/panel-layout-constants.ts'
import {
  formatMercStatNumber113c,
  resolveNpcConfirmDialogWidth113c,
} from '../../src/client/ui/panels/hireling-panel.ts'
import { computeEffectiveMercenaryStats } from '../../src/client/world/derived-stats.ts'
import { renderHudFrame } from '../../src/client/ui/hud-world-overlays.ts'

function createBatch1Harness(options?: {
  expansion?: boolean
  gameType?: number
  withMerc?: boolean
}) {
  const world = new ClientWorld()
  world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
  world.apply({ type: 'PlayerAssign', unitId: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000 })
  if (options?.expansion !== undefined) {
    world.expansion = options.expansion
  }
  if (options?.gameType !== undefined) {
    world.gameType = options.gameType
  }
  const hudManager = new HudManager()
  hudManager.worldPanels.gameExpansion = world.expansion
  hudManager.hotkeys.gameExpansion = world.expansion
  const sent: ClientCommand[] = []
  const hudModel = new HudModel({
    world,
    hudManager,
    onCommand: (cmd) => sent.push(cmd),
  })
  if (options?.withMerc) {
    world.apply({
      type: 'Merc',
      kind: 'assign',
      ownerId: 1,
      mercId: 50,
      classId: 271,
      nameId: 7,
    })
    hudManager.merc = {
      unitId: 50,
      classId: 271,
      name: 'Emilio',
      level: 10,
      hp: 120,
      maxHp: 200,
      isDead: false,
    } as any
  }
  const kb = createDefaultKeyBindings()
  ;(hudManager as any).getActiveKeyBindings = () => kb
  const onToggleChatInput = vi.fn(() => {
    hudManager.chatInputOpen = !hudManager.chatInputOpen
  })
  const mapper = new CommandMapper({
    world,
    hudManager,
    hudModel,
    predictor: new LocalMovementPredictor(),
    rateLimiter: new OutboundRateLimiter({ moveMinIntervalMs: 0 }),
    sendCommand: (cmd) => sent.push(cmd),
    onToggleChatInput,
  })
  return { world, hudManager, hudModel, mapper, sent, kb, onToggleChatInput }
}

function makeFakeCanvasCtx() {
  const fillRects: Array<{ fillStyle: string; x: number; y: number; w: number; h: number }> = []
  const strokeRects: Array<{ strokeStyle: string; x: number; y: number; w: number; h: number }> = []
  const texts: Array<{ text: string; x: number; y: number; opts?: unknown }> = []
  const ctx: any = {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    imageSmoothingEnabled: false,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRects.push({ fillStyle: String(ctx.fillStyle), x, y, w, h })
    }),
    strokeRect: vi.fn((x: number, y: number, w: number, h: number) => {
      strokeRects.push({ strokeStyle: String(ctx.strokeStyle), x, y, w, h })
    }),
  }
  return { ctx, fillRects, strokeRects, texts }
}

describe('Wave C2b Batch 1: KeyConfig, Skill Hotkeys, UI Policy Gates & Portraits (v1.13c)', () => {
  it('0x6FAE9910: maps mouse pseudo-keys 0x100..0x102 and falls back to built-in 0x6FBA4A98 table when default.key is invalid', () => {
    // Secondary mouse button defaults preserved by vkToBindingCode (0x6FAC2050 / 0x6FAC2000)
    expect(vkToBindingCode(0x100)).toBe('MouseMiddle')
    expect(vkToBindingCode(0x101)).toBe('MouseBack')
    expect(vkToBindingCode(0x102)).toBe('MouseForward')
    expect(mouseButtonToBindingCode113c(1)).toBe('MouseMiddle')
    expect(mouseButtonToBindingCode113c(3)).toBe('MouseBack')
    expect(mouseButtonToBindingCode113c(4)).toBe('MouseForward')
    expect(formatKeyBindingCode('MouseMiddle', 'en')).toBe('Middle Mouse')
    expect(formatKeyBindingCode('MouseBack', 'en')).toBe('Mouse 4')
    expect(formatKeyBindingCode('MouseForward', 'en')).toBe('Mouse 5')

    const defaults = createDefaultKeyBindings()
    expect(defaults.automap).toEqual({ primary: 'Tab', secondary: 'MouseMiddle' })
    expect(defaults.toggleRunWalk).toEqual({ primary: 'KeyR', secondary: 'MouseForward' })
    expect(defaults.showItems).toEqual({ primary: 'Alt', secondary: 'MouseBack' })

    // Built-in fallback table 0x6FBA4A98 binds cmd 34 (run) to VK_CONTROL (0x11) and preserves
    // cmd 1 (inventory) as [0x49 ('I'), 0x42 ('B')] (slot=1 primary, slot=0 secondary).
    expect(DEFAULT_KEY_113C_BUILTIN_FALLBACK[D2_CMD.run]).toEqual([0x11, VK_NONE])
    expect(DEFAULT_KEY_113C_BUILTIN_FALLBACK[D2_CMD.inventoryScreen]).toEqual([0x49, 0x42])
    expect(DEFAULT_KEY_113C[D2_CMD.run]).toEqual([VK_NONE, VK_NONE])
    expect(parseDefaultKeyFile113c(null)).toBe(DEFAULT_KEY_113C_BUILTIN_FALLBACK)
    expect(parseDefaultKeyFile113c(new Uint8Array(0x47a))).toBe(DEFAULT_KEY_113C_BUILTIN_FALLBACK)
    // Live key-bindings loader wired to parseDefaultKeyFile113c -> fallback vs valid default.key
    const fallbackBindings = createDefaultKeyBindings(null)
    expect(fallbackBindings.inventoryScreen).toEqual({ primary: 'KeyI', secondary: 'KeyB' })
    expect(fallbackBindings.run).toEqual({ primary: 'Control', secondary: null })

    // Valid default.key buffer (magic 0x5357, ver 0x25, size 0x47a) parses cleanly
    const buf = new Uint8Array(0x47a)
    const dv = new DataView(buf.buffer)
    dv.setUint16(0, 0x5357, true)
    dv.setUint16(2, 0x25, true)
    dv.setUint16(4, 0x47a, true)
    for (let cmd = 0; cmd < 57; cmd++) {
      const [p, s] = DEFAULT_KEY_113C[cmd]!
      const off0 = 6 + cmd * 20
      dv.setUint32(off0, cmd, true)
      dv.setUint16(off0 + 4, p, true)
      dv.setUint32(off0 + 6, 1, true)
      dv.setUint32(off0 + 10, cmd, true)
      dv.setUint16(off0 + 14, s, true)
      dv.setUint32(off0 + 16, 0, true)
    }
    const parsed = parseDefaultKeyFile113c(buf)
    expect(parsed[D2_CMD.run]).toEqual([VK_NONE, VK_NONE])
    expect(parsed[D2_CMD.automap]).toEqual([0x09, 0x100])

    // Live CommandMapper dispatches MouseBack (button 3) for ShowItems down+up
    const h = createBatch1Harness()
    h.mapper.handlePointerDown(400, 300, 3, 1000)
    expect(h.hudManager.showGroundLabels).toBe(true)
    h.mapper.handlePointerUp(3)
    expect(h.hudManager.showGroundLabels).toBe(false)
  })

  it('0x6FAEA730: sanitizeKeyBindings rejects persisted bindings with any duplicate code and resets to defaults', () => {
    const dupAcrossActions = sanitizeKeyBindings({
      inventoryScreen: { primary: 'KeyK', secondary: null },
      characterScreen: { primary: 'KeyK', secondary: null },
    })
    expect(dupAcrossActions.inventoryScreen).toEqual({ primary: 'KeyI', secondary: 'KeyB' })
    expect(dupAcrossActions.characterScreen).toEqual({ primary: 'KeyA', secondary: 'KeyC' })

    const dupWithinAction = sanitizeKeyBindings({
      inventoryScreen: { primary: 'KeyK', secondary: 'KeyK' },
    })
    expect(dupWithinAction.inventoryScreen).toEqual({ primary: 'KeyI', secondary: 'KeyB' })

    const dupAgainstDefault = sanitizeKeyBindings({
      inventoryScreen: { primary: 'KeyA', secondary: null },
    })
    expect(dupAgainstDefault.inventoryScreen).toEqual({ primary: 'KeyI', secondary: 'KeyB' })
  })

  it('0x6FAEA9F0/0x6FAEABB0/0x6FAEABF0/0x6FAEADB0: speedbar open blocks activation when no icon hovered; Classic blocks slots 9..15 only', () => {
    const h = createBatch1Harness({ expansion: true })
    h.hudManager.hotkeys.availableSkills = [
      { skillId: 36, side: 'right', level: 1, name: 'Fire Bolt' } as any,
      { skillId: 47, side: 'right', level: 1, name: 'Fire Ball' } as any,
      { skillId: 54, side: 'right', level: 1, name: 'Teleport' } as any,
    ]
    h.kb.selectSkill9 = { primary: 'KeyU', secondary: null }
    h.kb.selectSkill10 = { primary: 'KeyJ', secondary: null }
    h.kb.selectSkill16 = { primary: 'KeyL', secondary: null }

    h.hudManager.hotkeys.bindHotkey('F1', 'right', 36)
    h.hudManager.hotkeys.bindHotkey('F8', 'right', 47)
    h.hudManager.hotkeys.bindHotkey('SKILL9', 'right', 54)
    h.hudManager.hotkeys.bindHotkey('SKILL10', 'right', 47)
    h.hudManager.hotkeys.bindHotkey('SKILL16', 'right', 54)

    // Speedbar open, cursor NOT hovering any skill icon -> pressing F1/F8/SKILL9/SKILL16 must NOT activate!
    h.hudManager.hotkeys.openPopup = 'right'
    h.hudManager.hotkeys.hoveredPopupSkill = null
    const beforeSent = h.sent.length
    h.mapper.handleKeyDown({ key: 'F1', code: 'F1' })
    h.mapper.handleKeyDown({ key: 'F8', code: 'F8' })
    h.mapper.handleKeyDown({ key: 'u', code: 'KeyU' })
    h.mapper.handleKeyDown({ key: 'l', code: 'KeyL' })
    expect(h.sent.length).toBe(beforeSent)
    expect(h.hudManager.hotkeys.triggerFunctionKey('F1')).toBeNull()
    expect(h.hudManager.hotkeys.triggerFunctionKey('F8')).toBeNull()
    expect(h.hudManager.hotkeys.triggerFunctionKey('SKILL9')).toBeNull()
    expect(h.hudManager.hotkeys.triggerFunctionKey('SKILL16')).toBeNull()

    // Close speedbar -> activation works in Expansion
    h.hudManager.hotkeys.openPopup = null
    h.mapper.handleKeyDown({ key: 'l', code: 'KeyL' })
    expect(h.sent.some((c) => c.type === 'SelectSkill' && c.skill === 54)).toBe(true)

    // Classic (`expansion === false`): slots 9..15 (`SKILL10..16`, 0x6FAEAB70..0x6FAEA9F0) are blocked;
    // slot 8 (`SKILL9`, 0x6FAEABB0) and slots 0..7 remain active.
    const classic = createBatch1Harness({ expansion: false })
    classic.hudManager.hotkeys.availableSkills = [
      { skillId: 36, side: 'right', level: 1, name: 'Fire Bolt' } as any,
      { skillId: 47, side: 'right', level: 1, name: 'Fire Ball' } as any,
      { skillId: 54, side: 'right', level: 1, name: 'Teleport' } as any,
    ]
    classic.kb.selectSkill9 = { primary: 'KeyU', secondary: null }
    classic.kb.selectSkill10 = { primary: 'KeyJ', secondary: null }
    classic.kb.selectSkill16 = { primary: 'KeyL', secondary: null }
    classic.hudManager.hotkeys.bindHotkey('SKILL9', 'right', 36)
    classic.hudManager.hotkeys.bindHotkey('SKILL10', 'right', 47)
    classic.hudManager.hotkeys.bindHotkey('SKILL16', 'right', 54)

    classic.mapper.handleKeyDown({ key: 'j', code: 'KeyJ' })
    classic.mapper.handleKeyDown({ key: 'l', code: 'KeyL' })
    expect(classic.sent.filter((c) => c.type === 'SelectSkill')).toHaveLength(0)
    expect(classic.hudManager.hotkeys.triggerFunctionKey('SKILL10')).toBeNull()
    expect(classic.hudManager.hotkeys.triggerFunctionKey('SKILL16')).toBeNull()

    classic.mapper.handleKeyDown({ key: 'u', code: 'KeyU' })
    expect(classic.sent.some((c) => c.type === 'SelectSkill' && c.skill === 36)).toBe(true)

    // hud-input-router also routes custom selectSkill9..16 and enforces Classic gate on 10..16
    const beforeRouterSent = classic.sent.length
    handleHudKeyDown(classic.hudManager, { key: 'l', code: 'KeyL', preventDefault: () => {} } as any)
    expect(classic.sent.length).toBe(beforeRouterSent)
    handleHudKeyDown(classic.hudManager, { key: 'u', code: 'KeyU', preventDefault: () => {} } as any)
    expect(
      classic.sent.slice(beforeRouterSent).some((c) => c.type === 'SelectSkill' && c.skill === 36),
    ).toBe(true)
  })

  it('0x6FAEAEE0: Hireling screen toggle (cmd 54, UI 0x24) is blocked in Classic even with an alive merc', () => {
    const classic = createBatch1Harness({ expansion: false, withMerc: true })
    classic.mapper.handleKeyDown({ key: 'o', code: 'KeyO' })
    expect(classic.hudManager.leftPanel).toBe('none')
    expect(classic.hudModel.togglePanel('merc')).toBe(false)
    classic.hudManager.toggleLeftPanel('merc')
    expect(classic.hudManager.leftPanel).toBe('none')
    handleHudKeyDown(classic.hudManager, { key: 'o', code: 'KeyO', preventDefault: () => {} } as any)
    expect(classic.hudManager.leftPanel).toBe('none')

    const exp = createBatch1Harness({ expansion: true, withMerc: true })
    exp.mapper.handleKeyDown({ key: 'o', code: 'KeyO' })
    expect(exp.hudManager.leftPanel).toBe('merc')
  })

  it('0x6FAEB300: ShowBelt (~) without an equipped belt returns early without closing panels or latching belt open', () => {
    const h = createBatch1Harness()
    h.hudManager.toggleSkillSpeedBar113c()
    expect(h.hudManager.hotkeys.openPopup).toBe('right')
    h.hudManager.toggleBeltPopup113c()
    expect(h.hudManager.hotkeys.openPopup).toBe('right')
    expect(h.hudManager.belt.lockedOpen).toBe(false)

    // Equip a belt -> ShowBelt closes conflicting Speedbar (matrix row 3 col 31 = 1) and latches belt open
    h.hudManager.belt.setEquippedBelt('lbl')
    h.hudManager.toggleBeltPopup113c()
    expect(h.hudManager.hotkeys.openPopup).toBeNull()
    expect(h.hudManager.belt.lockedOpen).toBe(true)
  })

  it('0x6FAEBA70 & 0x6FAEBC10: HelpScreen (UI 0x21) and Chat input (UI 0x05) enforce full UI policy columns', () => {
    const h = createBatch1Harness()
    // Help closes conflicting panels (Speedbar row 3 col 33 = 1; SkillTree row 4 col 33 = 1)
    // and is blocked by Stash (row 25 col 33 = 2)
    h.hudManager.toggleRightPanel('skill')
    h.hudManager.toggleHelpOverlay()
    expect(h.hudManager.helpOverlayOpen).toBe(true)
    expect(h.hudManager.rightPanel).toBe('none')
    h.hudManager.toggleHelpOverlay()
    expect(h.hudManager.helpOverlayOpen).toBe(false)

    h.hudManager.toggleLeftPanel('stash')
    h.hudManager.toggleHelpOverlay()
    expect(h.hudManager.helpOverlayOpen).toBe(false)
    h.hudManager.closeAllPanels()

    // Chat input (Enter via CommandMapper) enforces UI policy column 0x05:
    // closes Speedbar & Belt, and is blocked while Help or GameMenu is open
    const tBase = performance.now() + 500
    h.hudManager.belt.setEquippedBelt('lbl')
    h.hudManager.toggleBeltPopup113c()
    expect(h.hudManager.belt.lockedOpen).toBe(true)
    h.mapper.handleKeyDown({ key: 'Enter', code: 'Enter' }, tBase)
    expect(h.hudManager.chatInputOpen).toBe(true)
    expect(h.hudManager.belt.lockedOpen).toBe(false)

    // Close chat, open Help -> pressing Enter must NOT open chat (RAW_ROWS[33][5] == 2 refuse)
    h.hudManager.chatInputOpen = false
    h.hudManager.toggleHelpOverlay()
    expect(h.hudManager.helpOverlayOpen).toBe(true)
    h.mapper.handleKeyDown({ key: 'Enter', code: 'Enter' }, tBase + 1000)
    expect(h.hudManager.chatInputOpen).toBe(false)
  })

  it('0x6FB0B5A0: portrait life bar draws at y=14..19 above cel, uses exact RGB + trunc width, and suppresses at 0%', () => {
    const f0 = makeFakeCanvasCtx()
    drawPortraitLifeBar113c(f0.ctx, 15, 0)
    expect(f0.fillRects).toHaveLength(0)

    const f50 = makeFakeCanvasCtx()
    drawPortraitLifeBar113c(f50.ctx, 15, 50)
    expect(f50.fillRects).toEqual([
      { fillStyle: '#008000', x: 15, y: 14, w: 23, h: 5 },
      { fillStyle: '#000000', x: 38, y: 14, w: 23, h: 5 },
    ])

    // 49% -> trunc(49*46/100) = trunc(22.54) = 22 (NOT Math.round 23!), yellow #c0c000
    const f49 = makeFakeCanvasCtx()
    drawPortraitLifeBar113c(f49.ctx, 15, 49)
    expect(f49.fillRects).toEqual([
      { fillStyle: '#c0c000', x: 15, y: 14, w: 22, h: 5 },
      { fillStyle: '#000000', x: 37, y: 14, w: 24, h: 5 },
    ])

    // 24% -> trunc(24*46/100) = 11, red #ff0000
    const f24 = makeFakeCanvasCtx()
    drawPortraitLifeBar113c(f24.ctx, 15, 24)
    expect(f24.fillRects).toEqual([
      { fillStyle: '#ff0000', x: 15, y: 14, w: 11, h: 5 },
      { fillStyle: '#000000', x: 26, y: 14, w: 35, h: 5 },
    ])
  })

  it('0x6FB0C3D0: Z-key portrait toggle cycles 0->1->2->0 in MP (mode 1 hides party, keeps merc/summons) and 0->2->0 in SP', () => {
    const sp = createBatch1Harness({ gameType: 0, withMerc: true })
    expect(sp.hudManager.portraitDisplayMode113c).toBe(0)
    sp.mapper.handleKeyDown({ key: 'z', code: 'KeyZ' })
    expect(sp.hudManager.portraitDisplayMode113c).toBe(2)
    expect(sp.hudManager.showPartyPortraits).toBe(false)
    expect(sp.hudManager.portraitUiOpen113c).toBe(false)
    sp.mapper.handleKeyDown({ key: 'z', code: 'KeyZ' })
    expect(sp.hudManager.portraitDisplayMode113c).toBe(0)
    expect(sp.hudManager.showPartyPortraits).toBe(true)
    expect(sp.hudManager.portraitUiOpen113c).toBe(true)

    const mp = createBatch1Harness({ gameType: 1, withMerc: true })
    mp.hudManager.worldPanels.localPartyId = 1
    mp.hudManager.partyMembers = [
      { unitId: 1, name: 'Sorc', partyId: 1, isSelf: true } as any,
      { unitId: 2, name: 'Ally', partyId: 1, lifePct: 80 } as any,
    ]
    expect(getMercPortraitFrameX113c(mp.hudManager)).toBe(14 + 56)

    // First Z in MP -> mode 1 (party hidden, merc/summons kept at x=14)
    mp.mapper.handleKeyDown({ key: 'z', code: 'KeyZ' })
    expect(mp.hudManager.portraitDisplayMode113c).toBe(1)
    expect(mp.hudManager.showPartyPortraits).toBe(true)
    expect(getMercPortraitFrameX113c(mp.hudManager)).toBe(14)
    expect(hasVisibleTopLeftPortraits(mp.hudManager)).toBe(true)

    // Render check in mode 1: draws merc bar at x=15, y=14, does NOT draw party member portrait
    const fake = makeFakeCanvasCtx()
    fake.ctx.canvas = { width: 800, height: 600 }
    fake.ctx.beginPath = vi.fn()
    fake.ctx.moveTo = vi.fn()
    fake.ctx.lineTo = vi.fn()
    fake.ctx.stroke = vi.fn()
    fake.ctx.closePath = vi.fn()
    fake.ctx.arc = vi.fn()
    fake.ctx.fill = vi.fn()
    fake.ctx.clip = vi.fn()
    fake.ctx.rect = vi.fn()
    fake.ctx.setTransform = vi.fn()
    fake.ctx.measureText = vi.fn(() => ({ width: 20 }))
    fake.ctx.fillText = vi.fn()
    mp.hudManager.ctx = fake.ctx
    ;(mp.hudManager.font as any).drawText = vi.fn((_c: any, text: string, x: number, y: number) => {
      fake.texts.push({ text, x, y })
    })
    mp.hudManager.render()
    expect(fake.texts.some((t) => t.text === 'Ally')).toBe(false)
    expect(fake.texts.some((t) => t.text === 'Emilio')).toBe(true)
    expect(fake.fillRects.some((r) => r.x === 15 && r.y === 14 && r.h === 5)).toBe(true)

    // Second Z in MP -> mode 2 (all hidden)
    mp.mapper.handleKeyDown({ key: 'z', code: 'KeyZ' })
    expect(mp.hudManager.portraitDisplayMode113c).toBe(2)
    expect(mp.hudManager.showPartyPortraits).toBe(false)
    expect(hasVisibleTopLeftPortraits(mp.hudManager)).toBe(false)
    expect(mp.hudManager.isPointInMercPortrait(20, 30)).toBe(false)

    // Third Z in MP -> back to mode 0
    mp.mapper.handleKeyDown({ key: 'z', code: 'KeyZ' })
    expect(mp.hudManager.portraitDisplayMode113c).toBe(0)
    expect(getMercPortraitFrameX113c(mp.hudManager)).toBe(14 + 56)
  })

  it('0x6FB36A40: S2C 0x3F inventory auto-open respects UI 0x01 policy (blocks on npcMenu/npcSpeech without dismissing NPC)', () => {
    const h = createBatch1Harness()
    h.world.apply({
      type: 'ItemAction',
      action: 0x04,
      item: {
        id: 999,
        code: 'isc',
        container: 'inventory',
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        identified: true,
      },
    } as any)

    // Case 1: npcMenu open -> S2C 0x3F (icon 0) must NOT dismiss npcMenu and must NOT open Inventory
    h.world.apply({
      type: 'UnitAssign',
      unit: {
        unitType: 'monster',
        id: 77,
        classId: 148,
        x: 5002,
        y: 5002,
        life: 100,
        maxLife: 100,
      },
    } as any)
    h.world.markNpcIntroPlayed(0, 148)
    ;(h.world as any)._npcInteraction = {
      ...(h.world as any)._npcInteraction,
      npcId: 77,
      npcClassId: 148,
      activeWindow: 'none',
      window: 'none',
    }
    h.hudModel.sync()
    expect(h.hudManager.worldPanels.npcMenu).not.toBeNull()
    const dismissSpy = vi.spyOn(h.hudManager, 'dismissNpcMenu')
    h.world.apply({ type: 'CursorItemAssign', icon: 0, itemId: 999, skillId: 0 } as any)
    h.hudModel.sync()
    expect(dismissSpy).not.toHaveBeenCalled()
    expect(h.hudManager.worldPanels.npcMenu).not.toBeNull()
    expect(h.hudManager.rightPanel).toBe('none')

    // Case 2: npcSpeech active -> S2C 0x3F (icon 0) must NOT auto-open Inventory
    ;(h.world as any)._npcInteraction = {
      ...(h.world as any)._npcInteraction,
      npcId: null,
      npcClassId: null,
    }
    h.hudManager.worldPanels.npcMenu = null
    h.hudManager.worldPanels.npcSpeech = { text: 'Greetings', npcId: 77 } as any
    h.world.apply({ type: 'CursorItemAssign', icon: 0, itemId: 999, skillId: 0 } as any)
    h.hudModel.sync()
    expect(h.hudManager.rightPanel).toBe('none')

    // Case 3: neither npcMenu nor npcSpeech active -> auto-opens Inventory cleanly
    h.hudManager.worldPanels.npcSpeech = null
    h.world.apply({ type: 'CursorItemAssign', icon: 0, itemId: 999, skillId: 0 } as any)
    h.hudModel.sync()
    expect(h.hudManager.rightPanel).toBe('inv')
  })
})

describe('Wave C2b Batch 2: Trade State Machine, Pending Trade Modals & Party Screen (v1.13c)', () => {
  it('0x6FB095C0: Unaccept trade (C2S 0x4F 0x07) unconditionally sets tradeState = 3 even when partnerAccepted', () => {
    const h = createBatch1Harness()
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x00 } as any)
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x06 } as any)
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x05 } as any)
    expect(h.world.trade.partnerAccepted).toBe(true)
    expect(h.world.trade.tradeState).toBe(5)

    // Unaccept via hudModel.clickButton(0x07) -> tradeState = 3 unconditionally (0x6FB095E9)
    h.hudModel.clickButton(ClickButtonId.TradeUnaccept, 0)
    expect(h.world.trade.selfAccepted).toBe(false)
    expect(h.world.trade.tradeState).toBe(3)

    // Also via world.noteOutgoingCommand directly
    ;(h.world.trade as any).partnerAccepted = true
    ;(h.world.trade as any).tradeState = 6
    h.world.noteOutgoingCommand({ type: 'ClickButton', buttonId: ClickButtonId.TradeUnaccept, amount: 0 })
    expect(h.world.trade.tradeState).toBe(3)
  })

  it('0x6FB09650 & 0x6FB09830: Cancel trade enters state 7 with 30s timeout without premature wipe; S2C 0x77 0x0C or >30s timeout cleans up', () => {
    const h = createBatch1Harness()
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x00 } as any)
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x06 } as any)
    h.world.apply({ type: 'Trade', source: 0x79, action: 0x7901, gold: 5000 } as any)
    expect(h.world.trade.active).toBe(true)
    expect(h.world.trade.selfGold).toBe(5000)

    // Click Cancel (0x02) -> state 7, cancelPending=true, active/selfGold preserved until S2C 0x77 0x0C
    h.hudModel.clickButton(ClickButtonId.TradeCancel, 0)
    expect(h.world.trade.tradeState).toBe(7)
    expect(h.world.trade.cancelPending).toBe(true)
    expect(h.world.trade.cancelStartedAtMs).toBeDefined()
    expect(h.world.trade.active).toBe(true)
    expect(h.world.trade.selfGold).toBe(5000)

    const startedAt = h.world.trade.cancelStartedAtMs!
    // At +30000ms (0x7530, jbe): NOT timed out yet
    expect(h.world.pollTradeCancelTimeout113c(startedAt + 0x7530)).toBe(false)
    expect(h.world.trade.tradeState).toBe(7)

    // At +30001ms: times out cleanly (`0x6FB09830`), clears state, returns true so caller emits LeaveGame
    expect(h.world.pollTradeCancelTimeout113c(startedAt + 0x7531)).toBe(true)
    expect(h.world.trade.tradeState).toBe(0)
    expect(h.world.trade.active).toBe(false)
    expect(h.world.trade.selfGold).toBe(0)
  })

  it('0x6FB09740: Completed trade (0x77 0x0D) keeps Inventory open when alive and closes Chat Input UI 0x05; cancelled trade closes Inventory', () => {
    const h = createBatch1Harness()
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x00 } as any)
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x06 } as any)
    h.hudModel.sync()
    expect(h.hudManager.leftPanel).toBe('trade')
    expect(h.hudManager.rightPanel).toBe('inv')

    const onCloseChat = vi.fn()
    h.hudManager.onCloseChatInput = onCloseChat
    h.hudManager.chatInputOpen = true
    h.hudManager.chatInputText = 'ty'

    // Completed trade (S2C 0x77 0x0D -> lastCloseResult = 1) while alive -> keeps Inventory open, closes chat
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x0d } as any)
    h.hudModel.sync()
    expect(h.hudManager.leftPanel).toBe('none')
    expect(h.hudManager.rightPanel).toBe('inv')
    expect(h.hudManager.inventory.visible).toBe(true)
    expect(h.hudManager.chatInputOpen).toBe(false)
    expect(onCloseChat).toHaveBeenCalledTimes(1)

    // Cancelled trade (S2C 0x77 0x0C -> lastCloseResult = 0) -> closes Inventory too
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x00 } as any)
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x06 } as any)
    h.hudModel.sync()
    h.world.apply({ type: 'Trade', source: 0x77, action: 0x0c } as any)
    h.hudModel.sync()
    expect(h.hudManager.leftPanel).toBe('none')
    expect(h.hudManager.rightPanel).toBe('none')
    expect(h.hudManager.inventory.visible).toBe(false)
  })

  it('0x6FB099E0 & 0x6FB09AC0: pending trade wait/request modals anchor at y=100, emit sound 2, cancel on outside click with state 7, and render verbatim #0x0FCA', () => {
    const wp = new WorldPanelsHud()
    const sounds: number[] = []
    const clicks: Array<{ btn: number; comp: number }> = []
    wp.onPlayUiSound = (id) => sounds.push(id)

    const layout800 = wp.getPendingTradeModalLayout(800, 600)
    expect(layout800.y).toBe(100)
    expect(layout800.x).toBe(270)

    // Outgoing wait modal: clicking OUTSIDE cancels via 0x6FB098A0 (sound 2, tradeState=7, C2S 0x4F 0x02)
    wp.trade = {
      active: false,
      pendingModal: 'wait',
      tradeState: 1,
      partnerName: 'Alice',
      selfName: 'Hero',
      partnerGold: 0,
      selfGold: 0,
      selfAccepted: false,
      partnerAccepted: false,
      acceptDisabled: false,
    } as any
    const handledWaitOut = wp.handlePendingTradeModalClick(
      10,
      10,
      (btn, comp = 0) => clicks.push({ btn, comp }),
      800,
      600,
    )
    expect(handledWaitOut).toBe(true)
    expect(sounds).toEqual([2])
    expect(clicks).toEqual([{ btn: 0x02, comp: 0 }])
    expect((wp.trade as any).tradeState).toBe(7)
    expect(wp.trade!.pendingModal).toBeNull()

    // Incoming request modal: verbatim #0x0FCA (no partner name prepended), outside click cancels, OK sets state 3 + sound 2
    sounds.length = 0
    clicks.length = 0
    wp.lang = 'ENG'
    wp.trade = {
      active: false,
      pendingModal: 'request',
      tradeState: 2,
      partnerName: 'Bob',
      selfName: 'Hero',
      partnerGold: 0,
      selfGold: 0,
      selfAccepted: false,
      partnerAccepted: false,
      acceptDisabled: false,
    } as any
    const drawn: string[] = []
    const fakeFont = {
      drawText: vi.fn((_c: any, text: string) => drawn.push(text)),
      measureText: vi.fn((t: string) => t.length * 6),
    } as any
    const fake = makeFakeCanvasCtx()
    wp.drawPendingTradeModal(fake.ctx, fakeFont, null, 800, 600)
    expect(drawn).toContain('agree to trade')
    expect(drawn.some((t) => t.includes('Bob'))).toBe(false)

    // OK click -> sound 2, state 3, C2S 0x4F 0x03
    wp.handlePendingTradeModalClick(
      layout800.ok.x + 5,
      layout800.ok.y + 5,
      (btn, comp = 0) => clicks.push({ btn, comp }),
      800,
      600,
    )
    expect(sounds).toEqual([2])
    expect(clicks).toEqual([{ btn: 0x03, comp: 0 }])
    expect((wp.trade as any).tradeState).toBe(3)

    // Outside click on request modal -> sound 2, state 7, C2S 0x4F 0x02
    sounds.length = 0
    clicks.length = 0
    wp.trade!.pendingModal = 'request'
    ;(wp.trade as any).tradeState = 2
    wp.handlePendingTradeModalClick(
      5,
      5,
      (btn, comp = 0) => clicks.push({ btn, comp }),
      800,
      600,
    )
    expect(sounds).toEqual([2])
    expect(clicks).toEqual([{ btn: 0x02, comp: 0 }])
    expect((wp.trade as any).tradeState).toBe(7)
  })

  it('0x6FB253D0/0x6FB254A0/0x6FB255D0/0x6FB25780/0x6FB258C0/0x6FB25D30/0x6FB260F0/0x6FB263C0: Party screen layout, singleton collapse, area truncation, Leave font8 green, local header font downscale & hover banners', () => {
    // 0x6FB254A0 area truncation preserves trailing char (e.g. closing ')')
    const mockMeasure = { measureText: (s: string) => s.length * 10 }
    const trunc = truncatePartyAreaName113c('Catacombs Level (4)', 140, mockMeasure, 'font6')
    expect(trunc.endsWith('...)')).toBe(true)
    expect(mockMeasure.measureText(trunc)).toBeLessThanOrEqual(140)

    const wp = new WorldPanelsHud()
    wp.lang = 'CHI'
    wp.localPlayerId = 1
    wp.localPlayerName = 'VeryLongHeroName' // length 16 -> len+1 = 17 >= 14 -> font6 (0x6FB260F0)
    wp.localPartyId = 0 // valid partyId 0!
    ;(wp as any).isHardcore = true
    // Member 2 shares party 0 (count=2 -> active party), Member 3 has singleton partyId=2 (collapsed to 'none'!)
    // Member 4 is unpartied (0xFFFF)
    wp.partyMembers = [
      { unitId: 2, name: 'Ally', charClass: 1, level: 25, partyId: 0, partyState: 0, areaId: 35, lifePct: 80, hostile: false } as any,
      { unitId: 3, name: 'SoloGuy', charClass: 4, level: 9, partyId: 2, partyState: 0, areaId: 1, lifePct: 100, hostile: false, incomingHostile: true } as any,
      { unitId: 4, name: 'Unpartied', charClass: 0, level: 5, partyId: 0xffff, partyState: 0, areaId: 1, lifePct: 100, hostile: true } as any,
    ]

    expect(wp.isLocalPlayerInParty()).toBe(true)
    const roster = wp.getOrderedPartyRoster()
    expect(roster.map((r) => [r.member.unitId, r.groupKey])).toEqual([
      [2, 'local'],
      [3, 'none'], // singleton partyId=2 collapsed to 'none'
      [4, 'none'],
    ])

    const drawCalls: Array<{ text: string; x: number; y: number; font: string; color: string }> = []
    const fakeFont = {
      drawText: vi.fn((_c: any, text: string, x: number, y: number, opts: any) => {
        drawCalls.push({ text, x, y, font: opts?.font, color: opts?.color })
      }),
      measureText: vi.fn((t: string) => t.length * 6),
    } as any
    const fake = makeFakeCanvasCtx()

    // Hover name of member 4 (female class 0, selfHostile=true) to exercise 0x6FB263C0 HC banner
    wp.hoveredPartyControl = {
      kind: 'name',
      rowIndex: 2,
      member: wp.partyMembers[2],
      centerX: 80 + 0x58,
      anchorY: 60 + 50,
    }
    drawPartyPanelImpl.call(wp, fake.ctx, 80, 60, fakeFont, {
      partyBgImg: null,
      partyButtonsImg: null,
      partyBoxesImg: null,
      partyBarImg: null,
      buySellBtnImg: null,
    })

    // 0x6FB260F0: local player name uses font6 at y=60+31=91 and NO 'Level X Class' subtitle at y=108
    const headerCall = drawCalls.find((c) => c.text === 'VeryLongHeroName')
    expect(headerCall).toMatchObject({ y: 91, font: 'font6', color: 'white' })
    expect(drawCalls.some((c) => c.y === 60 + 48)).toBe(false)

    // 0x6FB255D0: Leave Party button uses font8 green at y=60+33=93
    const leaveCall = drawCalls.find((c) => c.font === 'font8' && c.color === 'green' && c.y === 93)
    expect(leaveCall).toBeDefined()

    // 0x6FB253D0: exactly ONE separator bar (between row 0 'local' and row 1 'none'; NOT between row 1 'none' and row 2 'none')
    const sepRects = fake.fillRects.filter((r) => r.fillStyle === '#6c5838')
    expect(sepRects).toHaveLength(1)

    // 0x6FB25780: row 0 member name 'Ally' drawn at rowY - 2 = (60 + 90) - 2 = 148 in green
    const allyName = drawCalls.find((c) => c.text === 'Ally')
    expect(allyName).toMatchObject({ y: 148, color: 'green' })

    // 0x6FB258C0: localized Chinese level readout ('等級: 25', NOT hardcoded 'Lvl : 25') in rowColor
    const allyLvl = drawCalls.find((c) => c.text === '等級: 25')
    expect(allyLvl).toMatchObject({ color: 'green' })
    expect(drawCalls.some((c) => c.text.includes('Lvl :'))).toBe(false)

    // 0x6FB254A0: NO fabricated 46x4 red life bar (#180808 / #b81818) drawn on Party screen
    expect(fake.fillRects.some((r) => r.fillStyle === '#b81818' || r.fillStyle === '#180808')).toBe(false)

    // 0x6FB263C0: HC name-hover banner renders at (ox+36=116, oy+35=95, h=30) with orange hostility line
    expect(fake.fillRects.some((r) => r.x === 116 && r.y === 95 && r.h === 30)).toBe(true)
    expect(drawCalls.some((c) => c.x === 121 && c.y === 110 && c.color === 'orange')).toBe(true)

    // 0x6FB25D30: Leave button hover tooltip anchors at (ox+213=293, oy+55=115) verbatim
    drawCalls.length = 0
    wp.hoveredPartyControl = { kind: 'leave', centerX: 80 + 253, anchorY: 60 + 15 }
    drawPartyPanelImpl.call(wp, fake.ctx, 80, 60, fakeFont, {
      partyBgImg: null,
      partyButtonsImg: null,
      partyBoxesImg: null,
      partyBarImg: null,
      buySellBtnImg: null,
    })
    expect(drawCalls.some((c) => c.x === 293 && c.y === 115)).toBe(true)

    // Singleton localPartyId with 0 other members -> isLocalPlayerInParty() === false (0x6FB255D0)
    wp.partyMembers = []
    expect(wp.isLocalPlayerInParty()).toBe(false)
  })
})

describe('Wave C2b Batch 3: NPC Menu Gates, Welcome-Back, Speech Chain, Hire Dialog & Transactions (v1.13c)', () => {
  it('0x6FAF5CC0 & 0x6FAFA3A0: Kashya Hire strictly q2 bit 0 || lvl>=8; Anya/Nihlathak unconditional; Akara Respec Hell fallback & strIdx 0x2BA0', () => {
    const kashya = getTownNpcDescriptorByHcIdx(150)!
    const qBit1Only = new Array(48).fill(0)
    qBit1Only[2] = 2 // bit 1 reward-pending only
    expect(
      buildNpcMenuOptions(kashya, { questFlags: qBit1Only, playerLevel: 5 }).map((o) => o.id),
    ).not.toContain('hire')
    const qBit0 = new Array(48).fill(0)
    qBit0[2] = 1
    expect(
      buildNpcMenuOptions(kashya, { questFlags: qBit0, playerLevel: 5 }).map((o) => o.id),
    ).toContain('hire')
    expect(
      buildNpcMenuOptions(kashya, { questFlags: qBit1Only, playerLevel: 8 }).map((o) => o.id),
    ).toContain('hire')

    // Anya(512) Trade/Gamble & Nihlathak(514) Gamble are unconditional static rows in 0x6FBA3BA0
    const anya = getTownNpcDescriptorByHcIdx(512)!
    const nihl = getTownNpcDescriptorByHcIdx(514)!
    const qZero = new Array(48).fill(0)
    expect(buildNpcMenuOptions(anya, { questFlags: qZero }).map((o) => o.id)).toEqual(
      expect.arrayContaining(['trade', 'gamble']),
    )
    const q37Set = new Array(48).fill(0)
    q37Set[37] = 3
    expect(buildNpcMenuOptions(nihl, { questFlags: q37Set }).map((o) => o.id)).toContain('gamble')

    // 0x6FAFA3A0 + 0x6FAF8F18..0x6FAF8F64: Akara Respec gate
    const akara = getTownNpcDescriptorByHcIdx(148)!
    const qDenDoneNoQ41 = new Array(48).fill(0)
    qDenDoneNoQ41[1] = 1
    // Normal (diff=0) & NM (diff=1) with q41=0 -> HIDDEN
    expect(
      buildNpcMenuOptions(akara, { questFlags: qDenDoneNoQ41, difficulty: 0 }).map((o) => o.id),
    ).not.toContain('respec')
    expect(
      buildNpcMenuOptions(akara, { questFlags: qDenDoneNoQ41, difficulty: 1 }).map((o) => o.id),
    ).not.toContain('respec')
    // Hell (diff=2) with q41=0 -> VISIBLE with strIdx 0x2BA0 (11168)
    const hellOpts = buildNpcMenuOptions(akara, { questFlags: qDenDoneNoQ41, difficulty: 2 })
    const respecOpt = hellOpts.find((o) => o.id === 'respec')
    expect(respecOpt).toBeDefined()
    expect(respecOpt!.strIdx).toBe(0x2ba0)
    // Normal with q41 bit 1 set -> VISIBLE; once q41 bit 0 set -> HIDDEN even in Hell
    const q41Bit1 = [...qDenDoneNoQ41]
    q41Bit1[41] = 2
    expect(
      buildNpcMenuOptions(akara, { questFlags: q41Bit1, difficulty: 0 }).map((o) => o.id),
    ).toContain('respec')
    const q41Consumed = [...qDenDoneNoQ41]
    q41Consumed[41] = 3
    expect(
      buildNpcMenuOptions(akara, { questFlags: q41Consumed, difficulty: 2 }).map((o) => o.id),
    ).not.toContain('respec')
  })

  it('0x6FAF5DD0 & 0x6FAF5FF0 & 0x6FAF6E00: separate S2C 0x91 bWelcomeBack, 123/125->126 speech chain, and 64-bit LCG gossip init', () => {
    const { world, hudManager, hudModel, sent } = createBatch1Harness()
    world.apply({ type: 'NpcInfo', kind: 'setTalk', act: 0, npcFlags: [148, 0xffff, 734] } as any)
    // S2C 0x91 sets welcome-back ONLY (not intro-played), ignores >= 734
    expect(world.hasNpcWelcomeBack(148)).toBe(true)
    expect(world.hasNpcIntroPlayed(0, 148)).toBe(false)
    expect(world.hasNpcWelcomeBack(734)).toBe(false)

    // Spawn Akara near player so syncNpcInteraction consumes welcome-back once and emits C2S 0x4D
    world.markNpcIntroPlayed(0, 148)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 500, classId: 148, x: 5002, y: 5002, lifePct: 128 },
    })
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 500 } })
    hudModel.syncFromWorld()
    expect(world.hasNpcWelcomeBack(148)).toBe(false)
    expect(sent.some((c) => c.type === 'PlayNpcMessage' && c.classId === 148)).toBe(true)

    // 0x6FAF5FF0: 2-entry chained speech follow-up table 0x6FBA42F4 (123->126, 125->126)
    expect(resolveChainedNpcSpeechId113c(123)).toBe(126)
    expect(resolveChainedNpcSpeechId113c(125)).toBe(126)
    expect(resolveChainedNpcSpeechId113c(126)).toBeNull()

    // Live auto-play chain via HudModel: Cain (244) delivers menu=0 stringId=123 -> dismiss -> chains 126
    const cain = getTownNpcDescriptorByHcIdx(244)!
    world.markNpcIntroPlayed(0, 244)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 501, classId: 244, x: 5002, y: 5002, lifePct: 128 },
    })
    world.apply({
      type: 'NpcInfo',
      kind: 'info',
      npcId: 501,
      messages: [{ menu: 0, stringId: 123 }],
    } as any)
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 501 } })
    hudModel.syncFromWorld()
    expect(hudManager.worldPanels.npcSpeech?.stringId).toBe(123)
    hudManager.worldPanels.closeNpcSpeech()
    expect(hudManager.worldPanels.npcSpeech?.stringId).toBe(126)
    expect(cain.hcIdx).toBe(244)

    // 0x6FAF6E00: 64-bit LCG (0x6AC690C5) produces distinct starting gossip cursors across different game seeds
    const mapA = new Map<number, number>()
    const mapB = new Map<number, number>()
    initNpcGossipRotation113c(mapA, 0x12345678, 1)
    initNpcGossipRotation113c(mapB, 0x87654321, 2)
    let diffs = 0
    for (const [hcIdx, idxA] of mapA.entries()) {
      if (mapB.get(hcIdx) !== idxA) diffs++
    }
    expect(diffs).toBeGreaterThan(3)
  })

  it('0x6FAF9C80 & 0x6FAFA270 & 0x6FAFA2F0: Talk submenu header 0x0D35 without eager speech; Respec confirm header 0x2BA0 with ok/cancel', () => {
    const wp = new WorldPanelsHud()
    wp.lang = 'ENG'
    const akara = getTownNpcDescriptorByHcIdx(148)!
    const qFlags = new Array(48).fill(0)
    qFlags[1] = 1
    qFlags[41] = 2
    wp.openNpcMenu(akara, 400, 220, 500, { questFlags: qFlags, difficulty: 0 })

    // Main menu header is NPC name
    expect(resolveNpcMenuHeaderText113c(wp.npcMenu!, 'ENG')).toBe('Akara')

    // 0x6FAFA2F0: clicking 'talk' opens Talk submenu WITHOUT eagerly creating wp.npcSpeech
    expect(wp.clickNpcMenuOption('talk')).toBe(true)
    expect(wp.npcMenu?.submenu).toBe('talk')
    expect(wp.npcSpeech).toBeNull()
    // 0x6FAFA270: Talk submenu header is TBL 0x0D35 ('talk' / '交談')
    expect(resolveNpcMenuHeaderText113c(wp.npcMenu!, 'ENG')).toBe('talk')
    expect(resolveNpcMenuHeaderText113c(wp.npcMenu!, 'CHI')).toBe('交談')

    // Return to main menu and click 'respec' -> 0x6FAF9C80 header 0x2BA0 + options 'ok' (0x0D49) & 'cancel' (0x0D48)
    expect(wp.clickNpcMenuOption('cancel')).toBe(true)
    expect(wp.clickNpcMenuOption('respec')).toBe(true)
    expect(wp.npcMenu?.submenu).toBe('respec')
    expect(resolveNpcMenuHeaderText113c(wp.npcMenu!, 'ENG')).toBe('Reset Stat/Skill Points')
    expect(wp.npcMenu?.options?.[0]?.labelEn).toBe('ok')
    expect(wp.npcMenu?.options?.[0]?.strIdx).toBe(0x0d49)
    expect(wp.npcMenu?.options?.[1]?.labelEn).toBe('cancel')
    expect(wp.npcMenu?.options?.[1]?.strIdx).toBe(0x0d48)
  })

  it('0x6FAF9440 & 0x6FAF7500: Hire dialog gold title, 0x0D48 cancel preserving context without greeting replay, and 5-type cursor-anchored gold confirm modal', () => {
    const wp = new WorldPanelsHud()
    wp.lang = 'CHI'
    const playedGreetings: number[] = []
    wp.onPlayNpcSpeech = (id) => playedGreetings.push(id)
    const kashya = getTownNpcDescriptorByHcIdx(150)!
    const qFlags = new Array(48).fill(0)
    qFlags[2] = 1
    wp.openNpcMenu(kashya, 400, 220, 202, {
      questFlags: qFlags,
      playerLevel: 12,
      expansion: true,
      hasDeadMercenary: true,
      deadMercenaryReviveCost: 500,
    })
    expect(playedGreetings.length).toBe(1)
    playedGreetings.length = 0

    // Enter Hire panel -> render -> title must be 'gold', Cancel button must be TBL 0x0D48 ('取消', not '返回')
    expect(wp.clickNpcMenuOption('hire')).toBe(true)
    const drawCalls: Array<{ text: string; font: string; color: string; x: number; y: number }> = []
    const fakeFont = {
      hasFont: () => true,
      drawText: vi.fn((_c: any, text: string, x: number, y: number, opts: any) => {
        drawCalls.push({ text, font: opts?.font, color: opts?.color, x, y })
      }),
      measureText: vi.fn((t: string) => t.length * 8),
    } as any
    const fake = makeFakeCanvasCtx()
    wp.drawHireMercDialog(fake.ctx, fakeFont, { boxPiecesImg: {} as any, textSlidImg: {} as any }, 800, 600)
    expect(drawCalls.some((c) => c.color === 'gold' && c.font === 'font16')).toBe(true)
    expect(drawCalls.some((c) => c.text === '取消' && c.y === 420)).toBe(true)

    // Click Cancel on Hire dialog -> reopens Kashya menu preserving context (resurrect still present!) without replaying greeting
    wp.handleHireMercClick(400, 420, {}, 800, 600)
    expect(wp.npcMenu?.options?.map((o) => o.id)).toContain('resurrect')
    expect(playedGreetings).toEqual([])

    // 0x6FAF7500: cursor-anchored shop confirm type 1 (Buy 0x0D14) truncates itemName at '\n', draws gold font16 + Yes/No
    wp.lang = 'ENG'
    drawCalls.length = 0
    let confirmed = false
    wp.openNpcConfirmDialog({
      type: 1,
      itemName: 'Short Sword\nOne-Hand Damage: 2 to 7',
      cost: 125,
      anchorX: 250,
      anchorY: 180,
      onConfirm: () => {
        confirmed = true
      },
    })
    wp.drawNpcConfirmDialog(fake.ctx, fakeFont, {} as any, 800, 600)
    expect(drawCalls.find((c) => c.text === 'Buy')).toMatchObject({ font: 'font16', color: 'gold' })
    expect(drawCalls.find((c) => c.text === 'Short Sword')).toMatchObject({ font: 'font16', color: 'gold' })
    expect(drawCalls.some((c) => c.text.includes('One-Hand'))).toBe(false)
    expect(drawCalls.find((c) => c.text === 'Gold:')).toMatchObject({ font: 'font16', color: 'gold' })
    expect(drawCalls.find((c) => c.text === '125')).toMatchObject({ font: 'font16', color: 'gold' })
    expect(drawCalls.find((c) => c.text === 'Yes')).toBeDefined()
    expect(drawCalls.find((c) => c.text === 'No')).toBeDefined()
    // Click Yes inside cursor-anchored box (cx=100, cy=92 -> Yes band y=204..228)
    expect(wp.handleNpcConfirmClick(250, 214, 800, 600)).toBe(true)
    expect(confirmed).toBe(true)
    expect(wp.npcConfirmDialog).toBeNull()
  })

  it('0x6FAF7B20 & 0x6FAF83B0 & 0x6FAFB8A0: NpcCancel cleanup, txn timeouts, Nihlathak 0x11D0 idle voice, cursor auto-dismiss & non-menu/no-turn NPCs', () => {
    const { world, hudManager, hudModel, sent } = createBatch1Harness()
    // Spawn Nihlathak (514 = 0x202) and Frozen Anya (527 = 0x20F)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 600, classId: 514, x: 5003, y: 5002, lifePct: 128, mode: 4, flags: 0x40 },
    })
    const nihlNpcBefore = world.npcMotion.getUnit(600)!
    nihlNpcBefore.dwFlags = ((nihlNpcBefore.dwFlags & ~0x02) | 0x40) >>> 0
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 601, classId: 527, x: 5004, y: 5004, lifePct: 128, mode: 1 },
    })
    world.getUnit('monster', 601)!.dir = 0
    world.apply({
      type: 'NpcInfo',
      kind: 'info',
      npcId: 600,
      messages: [{ menu: 2, stringId: 100 }],
    } as any)
    world.apply({ type: 'MercHireList', entries: [{ nameId: 3411, seed: 1 }] } as any)
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 600 } })

    // 0x6FAF7B20: NpcCancel clears mercHireList, npcMessageList, restores flags (|2, &~0x40) & MONMODE_NEUTRAL (1)
    world.noteOutgoingCommand({ type: 'NpcCancel', target: { unitType: 1, id: 600 }, npcId: 600 })
    expect(world.mercHireList).toHaveLength(0)
    expect(world.npcMessageList).toBeNull()
    const nihlUnit = world.getUnit('monster', 600)!
    const nihlNpc = world.npcMotion.getUnit(600)!
    expect(nihlNpc.dwFlags & 0x02).toBe(0x02)
    expect(nihlNpc.dwFlags & 0x40).toBe(0)
    expect(nihlUnit.flags).toBe(0x40)
    expect(nihlUnit.mode).toBe(1)

    // 0x6FAF83B0: Nihlathak idle sound 0x11D0 fires once after 120+rand(30)s
    expect(world.pollNihlathakIdleSound113c(1000, 0x202, 5)).toBeNull()
    expect(world.pollNihlathakIdleSound113c(1000 + 124_999, 0x202, 5)).toBeNull()
    expect(world.pollNihlathakIdleSound113c(1000 + 125_000, 0x202, 5)).toBe(0x11d0)
    expect(world.pollNihlathakIdleSound113c(1000 + 200_000, 0x202, 5)).toBeNull() // one-shot

    // 0x6FAF83B0: transaction wait hard timeout (60s = 0xEA60) returns 'leave_game'
    world.armNpcTransactionWait113c(10_000)
    expect(world.pollNpcTransactionTimeout113c(69_999)).toBe('none')
    expect(world.pollNpcTransactionTimeout113c(70_001)).toBe('leave_game')

    // 0x6FAF83B0: auto-dismiss confirm dialog when cursor holds an item via enforceActiveInteractionRange113c
    hudManager.worldPanels.openNpcConfirmDialog({ type: 2, itemName: 'Cap', cost: 10 })
    hudManager.inventory.cursorItem = { id: '99', code: 'cap', name: 'Cap', width: 2, height: 2 } as any
    const forwarded: ClientCommand[] = []
    enforceActiveInteractionRange113c({
      world,
      hudManager,
      hudModel,
      predictor: new LocalMovementPredictor(),
      forwardCommandToAdapter: (cmd: ClientCommand) => forwarded.push(cmd),
    } as any)
    expect(hudManager.worldPanels.npcConfirmDialog).toBeNull()
    hudManager.inventory.cursorItem = null

    // 0x6FAFB8A0: Frozen Anya (527) does NOT turn toward player on S2C 0x28 hit; non-menu NPC auto-cancels
    const anyaBeforeDir = world.getUnit('monster', 601)!.dir
    world.apply({ type: 'QuestState', source: 0x28, updateType: 1, unitId: 601, flags: [0] } as any)
    expect(world.getUnit('monster', 601)!.dir).toBe(anyaBeforeDir)
    expect(NON_MENU_NPC_CLASS_IDS_113C.has(527)).toBe(true)
    expect(NON_MENU_NPC_CLASS_IDS_113C.has(406)).toBe(true)
    expect(NON_MENU_NPC_CLASS_IDS_113C.has(408)).toBe(true)
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 601 } })
    sent.length = 0
    hudModel.syncFromWorld()
    expect(sent.some((c) => c.type === 'NpcCancel' && (c.npcId === 601 || c.target?.id === 601))).toBe(true)
  })

  it('0x6FAFB420 & 0x6FAFB5D0: result 14 -> TransactionResults9 in red Continue modal; non-shop result 5 flags hireling tip and reopens Cain menu without Identify', () => {
    expect(npcTransactionMessageKey(14)).toBe('TransactionResults9')
    expect(npcTransactionMessageKey(10)).toBe('TransactionResults4')
    expect(npcTransactionMessageKey(12)).toBe('TransactionResults10')

    const { world, hudManager, hudModel } = createBatch1Harness()
    hudManager.lang = 'ENG'
    hudManager.worldPanels.lang = 'ENG'
    world.markNpcIntroPlayed(0, 244)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 700, classId: 244, x: 5002, y: 5002, lifePct: 128 },
    })
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 700 } })
    hudModel.syncFromWorld()

    // S2C 0x2A result 14 -> red Continue modal with TransactionResults9 text
    world.apply({ type: 'NpcTransaction', result: 14, flag: 0, itemId: 0, gold: 0 } as any)
    hudModel.syncFromWorld()
    expect(hudManager.worldPanels.npcTransactionErrorModal).not.toBeNull()
    expect(hudManager.worldPanels.npcTransactionErrorModal!.text).toBe('I cannot complete that request.')
    const drawn: Array<{ text: string; color: string }> = []
    const fakeFont = {
      drawText: vi.fn((_c: any, text: string, _x: number, _y: number, opts: any) => {
        drawn.push({ text, color: opts?.color })
      }),
    } as any
    const fake = makeFakeCanvasCtx()
    hudManager.worldPanels.drawNpcTransactionErrorModal(fake.ctx, fakeFont, null, 800, 600)
    expect(drawn).toEqual(
      expect.arrayContaining([
        { text: 'I cannot complete that request.', color: 'red' },
        { text: 'Continue', color: 'white' },
      ]),
    )
    expect(hudManager.worldPanels.handleNpcTransactionErrorClick(400, 300)).toBe(true)
    expect(hudManager.worldPanels.npcTransactionErrorModal).toBeNull()

    // Non-shop result 5 -> resets UI 0x23 portrait strip (0x6FB0AC00), leaves Help untouched, and reopens Cain menu without Identify Items
    hudManager.portraitDisplayMode113c = 2
    hudManager.portraitUiOpen113c = false
    hudManager.showPartyPortraits = false
    hudManager.helpOverlayOpen = false
    hudManager.worldPanels.npcMenu = null
    world.apply({ type: 'NpcTransaction', result: 5, flag: 0, itemId: 0, gold: 0 } as any)
    hudModel.syncFromWorld()
    expect(hudManager.portraitDisplayMode113c).toBe(0)
    expect(hudManager.portraitUiOpen113c).toBe(true)
    expect(hudManager.showPartyPortraits).toBe(true)
    expect(hudManager.helpOverlayOpen).toBe(false)
    expect(hudManager.worldPanels.hirelingTipPending).toBe(true)
    const reopenedMenu = hudManager.worldPanels.npcMenu as {
      descriptor?: { hcIdx?: number }
      options?: Array<{ id: string }>
    } | null
    expect(reopenedMenu?.descriptor?.hcIdx).toBe(244)
    expect(reopenedMenu?.options?.map((o) => o.id)).not.toContain('identify')
  })
})

describe('Wave C2b Batch 4: Chat Input/Overlay, Overhead, CJK Subtitles, Message Log, Scrolls & Recipe Scroll (v1.13c)', () => {
  it('0x6FB20140 & 0x6FB20700: chat input wraps & clips line 2 at maxWrapW, closes on disconnecting; /help usage emits blue color=3', () => {
    const hud = new HudManager()
    hud.chatInputOpen = true
    hud.chatInputText = 'word '.repeat(80) // > 3 lines long
    const drawnLines: string[] = []
    ;(hud as any).font = {
      measureText: (s: string) => s.length * 8,
      drawText: vi.fn((_c: any, text: string) => {
        if (text !== '_') drawnLines.push(text)
      }),
    }
    const fake = makeFakeCanvasCtx()
    renderChatInputBox(hud, fake.ctx, 800, 600, 100)
    expect(drawnLines.length).toBe(3)
    // Line 2 MUST be wrapped/clipped to maxWrapW (535px -> <= 67 chars), never dumping the entire tail
    for (const l of drawnLines) {
      expect(l.length * 8).toBeLessThanOrEqual(535)
    }

    // Disconnecting flag auto-closes chat input (0x6FB20267..0x6FB20379)
    ;(hud as any).disconnecting = true
    renderChatInputBox(hud, fake.ctx, 800, 600, 200)
    expect(hud.chatInputOpen).toBe(false)

    // 0x6FB20700: /help with extra argument emits local usage message in color=3 (blue), never red
    const { world, hudModel } = createBatch1Harness({ gameType: 3 })
    submitSessionChatInput(
      {
        world,
        hudManager: hud,
        hudModel,
        chatInputHistory: [],
        chatInputHistoryIndex: 0,
        dispatchCommand: () => true,
        sendBncsChatCommand: () => true,
      } as any,
      '/help extraarg',
      1000,
    )
    const lastMsg = world.chatLog.at(-1)
    expect(lastMsg?.color).toBe(3)
    expect(lastMsg?.text).toContain('Correct usage is:')
  })

  it('0x6FB2B240 & 0x6FB2CA40 & 0x6FB2DAA0 & 0x6FB2DC00: 10-line cap, -53-n*15 anchor, left-align x+10 y+18, overlap drop, -30/-10 Y offset, side==3 hide, 4-range whitelist & 199-char cap', () => {
    expect(OVERHEAD_BUBBLE_MAX_LINES).toBe(10)
    const measure = (s: string) => s.length * 10
    const tenLineText = Array.from({ length: 12 }, (_, i) => `LineNumber${i}ExceedsWidth180`).join('\n')
    const layout = computeOverheadBubbleLayout113c(tenLineText, 400, 300, measure, 0)
    expect(layout.lines).toHaveLength(10)
    // 0x6FB2CABC..0x6FB2CACB: y = 300 - 50 - 10*15 - 3 = 97
    expect(layout.boxY).toBe(97)

    // 0x6FB2AF28 & 0x6FB2CB02..0x6FB2CB2C: 16-slot tracked cap rejects the 17th bubble with null,
    // and exhausting the bounded 2D 400x280 search on overlapping bubbles also returns null (dropped).
    const placed: any[] = []
    for (let i = 0; i < 16; i++) {
      const col = i % 4
      const row = Math.floor(i / 4)
      const r = resolveOverheadBubbleOverlap113c({ x: col * 150, y: row * 100, width: 100, height: 21 }, placed)
      expect(r).not.toBeNull()
    }
    const dropped = resolveOverheadBubbleOverlap113c({ x: 650, y: 500, width: 100, height: 21 }, placed)
    expect(dropped).toBeNull()

    // 0x6FB2DC00: player 'ÿÿ<id>' whitelist allows 0x42D (1069) & 0x2AA4 (10916) & 0x5586 (21894), rejects 3695 & 64
    expect(isPlayerOverheadWhitelistedStrId113c(0x42d)).toBe(true)
    expect(isPlayerOverheadWhitelistedStrId113c(0x50f)).toBe(true)
    expect(isPlayerOverheadWhitelistedStrId113c(0x5587)).toBe(true)
    expect(isPlayerOverheadWhitelistedStrId113c(0x5615)).toBe(true)
    expect(isPlayerOverheadWhitelistedStrId113c(0x2aa4)).toBe(true)
    expect(isPlayerOverheadWhitelistedStrId113c(0x5586)).toBe(true)
    expect(isPlayerOverheadWhitelistedStrId113c(64)).toBe(false)
    expect(isPlayerOverheadWhitelistedStrId113c(3695)).toBe(false)
    // Rejected ID stays literal, never expanding arbitrary TBL entry
    expect(resolveOverheadBubbleText113c('\xff\xff3695', 'player', 'ENG')).toBe('\xff\xff3695')
    // 199-char truncation cap (0xC7)
    expect(resolveOverheadBubbleText113c('A'.repeat(250), 'player', 'ENG')).toHaveLength(199)
    expect(resolveOverheadBubbleText113c('B'.repeat(250), 'monster', 'ENG')).toHaveLength(199)

    // 0x6FB2B240 render check: left-aligned at x+10, y+18, rect (x, y+4, w, h-5), skipped when y<0 or side==3
    const hud = new HudManager()
    const draws: Array<{ text: string; x: number; y: number; align: string }> = []
    ;(hud as any).font = {
      measureText: (s: string) => s.length * 8,
      drawText: vi.fn((_c: any, text: string, x: number, y: number, opts: any) => {
        draws.push({ text, x, y, align: opts?.align })
      }),
    }
    hud.overheadSpeechBubbles = [
      { unitType: 'player', unitId: 1, unitKey: 'player:1', screenX: 400, screenY: 300, text: 'Hello' },
      { unitType: 'player', unitId: 2, unitKey: 'player:2', screenX: 400, screenY: 20, text: 'ClippedTop' }, // y = 20-53-15 = -48 < 0 -> skipped
    ]
    const fake = makeFakeCanvasCtx()
    renderOverheadSpeechBubbles(hud, fake.ctx, 1000)
    expect(draws).toHaveLength(1)
    expect(draws[0]!.align).toBe('left')
    expect(draws[0]!.x).toBe(fake.fillRects[0]!.x + 10)
    expect(draws[0]!.y).toBe(fake.fillRects[0]!.y - 4 + 18)

    // Both panels open (side == 3) -> suppress overhead bubbles completely
    draws.length = 0
    hud.leftPanel = 'stash'
    hud.rightPanel = 'inv'
    renderOverheadSpeechBubbles(hud, fake.ctx, 1000)
    expect(draws).toHaveLength(0)

    // 0x6FB2DAA0 & 0x6FB2DC00: player -30px vs monster -10px Y offset in syncFromWorld
    const { world, hudManager, hudModel } = createBatch1Harness()
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 20, classId: 1, x: 5000, y: 5000, lifePct: 128 },
    })
    world.getUnit('player', 1)!.overheadText = 'PlayerSays'
    world.getUnit('monster', 20)!.overheadText = 'MonsterSays'
    hudModel.syncFromWorld()
    const pBub = hudManager.overheadSpeechBubbles.find((b) => b.unitType === 'player')!
    const mBub = hudManager.overheadSpeechBubbles.find((b) => b.unitType === 'monster')!
    expect(pBub.screenY - mBub.screenY).toBe(-20) // -30 vs -10
  })

  it('0x6FB2B730 & 0x6FB2C770 & 0x6FB2D850: chat overlay stays visible with both panels open (side==3), Message Log uses font16 title/close, and screen chat emits sound 6', () => {
    // 0x6FB2B730: side==3 (both panels open) uses x=15, full wrap width, and IS rendered (only 'msg' hides it)
    const layoutBoth = computeChatOverlayLayout113c({
      screenWidth: 800,
      hasTopLeftPortraits: false,
      leftPanelOpen: true,
      rightPanelOpen: true,
    })
    expect(layoutBoth.startX).toBe(15)
    expect(layoutBoth.maxWrapWidth).toBe(730)

    const hud = new HudManager()
    hud.leftPanel = 'vendor'
    hud.rightPanel = 'inv'
    hud.chatOverlayMessages = [{ text: 'Incoming whisper!', color: 2, createdAtMs: 1000, expireAtMs: 11000 }]
    const drawn: string[] = []
    ;(hud as any).font = {
      measureText: (s: string) => s.length * 8,
      drawText: vi.fn((_c: any, text: string) => drawn.push(text)),
    }
    renderChatOverlay(hud, makeFakeCanvasCtx().ctx, 800, 2000)
    expect(drawn).toEqual(['Incoming whisper!'])

    // Hidden ONLY when Message Log ('msg') is open
    drawn.length = 0
    hud.leftPanel = 'msg'
    renderChatOverlay(hud, makeFakeCanvasCtx().ctx, 800, 2000)
    expect(drawn).toEqual([])

    // 0x6FB2C770: Message Log Title & Close use font16 while entries use fontingamechat
    const wp = new WorldPanelsHud()
    wp.lang = 'ENG'
    wp.messageLogEntries = [{ text: 'Hello log', color: 0 }]
    const msgDraws: Array<{ text: string; font: string }> = []
    const msgFont = {
      measureText: (s: string) => s.length * 8,
      drawText: vi.fn((_c: any, text: string, _x: number, _y: number, opts: any) => {
        msgDraws.push({ text, font: opts?.font })
      }),
    } as any
    wp.renderActiveLeftPanel(makeFakeCanvasCtx().ctx, 'msg', msgFont, { boxPiecesImg: null, textSlidImg: null }, 800, 600)
    expect(msgDraws.find((d) => d.text === 'Message Log')?.font).toBe('font16')
    expect(msgDraws.find((d) => d.text === 'Close')?.font).toBe('font16')
    expect(msgDraws.find((d) => d.text === 'Hello log')?.font).toBe('fontingamechat')

    // 0x6FB2D850: adding a screen message emits sound ID 6 (cursor_switch)
    const world = new ClientWorld()
    world.addSystemChatMessage('Diablo Walks the Earth', 4, 1000)
    const sounds = world.drainWorldSoundRequests()
    expect(sounds.some((s) => s.soundId === 6)).toBe(true)
  })

  it('0x6FB2C270: CJK voice-line subtitle tables resolve player (7x74) & monster (6) sounds in CHI only and attach overhead text on PlaySound', () => {
    // Player Amazon (class 0) sound 2953 -> '\xff\xff1069', Sorceress (class 1) sound 3265 -> '\xff\xff1069'
    expect(resolveCjkVoiceSubtitle113c('player', 0, 2953, 'CHI')).toBe('\xff\xff1069')
    expect(resolveCjkVoiceSubtitle113c('player', 1, 3265, 'CHI')).toBe('\xff\xff1069')
    expect(resolveCjkVoiceSubtitle113c('player', 0, 2953, 'ENG')).toBeNull()
    // Monster sound 4615 -> '22697', 4612 -> '1069'
    expect(resolveCjkVoiceSubtitle113c('monster', 1, 4615, 'CHI')).toBe('22697')
    expect(resolveCjkVoiceSubtitle113c('monster', 1, 4612, 'KOR')).toBe('1069')
    expect(resolveCjkVoiceSubtitle113c('monster', 1, 4615, 'ENG')).toBeNull()

    // Live S2C 0x2C PlaySound code 19 (impossible -> Sorc 3265) in CHI sets unit.overheadText
    const world = new ClientWorld()
    world.lang = 'CHI'
    world.apply({ type: 'PlayerAssign', unitId: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000 })
    world.apply({ type: 'PlaySound', unit: { unitType: 0, id: 1 }, sound: 19 } as any)
    expect(world.getUnit('player', 1)?.overheadText).toBe('\xff\xff1069')
  })

  it('0x6FB2CC60 & 0x6FB2D200 & 0x6FB3E770 & 0x6FB47A70: barkscroll sound 0x0A6F, standalone 325x112 + 5-ID close ack, and Recipe Scroll UI 0x25', () => {
    // 0x6FB2CC60: deciphered barkscroll starts at animFrame 0 and emits sound 0x0A6F (2671) once per rune
    const wp = new WorldPanelsHud()
    const uiSounds: number[] = []
    wp.onPlayUiSound = (id) => uiSounds.push(id)
    wp.openBarkscroll(true, [0, 1, 2, 3, 4])
    const dummyImg = {} as any
    const dummyFont = { measureText: () => 8, drawText: vi.fn() } as any
    wp.drawLeftDockPanel(makeFakeCanvasCtx().ctx, 'barkscroll', { scroinBgImg: dummyImg, nowMs: 1000 } as any, dummyFont)
    expect(wp.barkscrollAnimFrame).toBe(0)
    expect(uiSounds).toEqual([])
    wp.drawLeftDockPanel(makeFakeCanvasCtx().ctx, 'barkscroll', { scroinBgImg: dummyImg, nowMs: 1050 } as any, dummyFont)
    expect(wp.barkscrollAnimFrame).toBe(1)
    expect(uiSounds).toEqual([0x0a6f])

    // 0x6FB2D200: standalone scroll rect is 325x112 at ((sw-325)/2, 12) for mode 0, (ox, oy+261) for mode 1
    wp.openStandaloneSpeech('', 'Countess lore', { stringId: 127, mode: 0 })
    expect(computeNpcSpeechBoxRect113c(null, wp.npcSpeech, 800, 600)).toEqual({
      x: 237,
      y: 12,
      w: 325,
      h: 112,
      isStandalone: true,
    })
    wp.openStandaloneSpeech('', 'Quest replay', { tblKey: 'A1Q1InitAkara', mode: 1 })
    expect(computeNpcSpeechBoxRect113c(null, wp.npcSpeech, 800, 600)).toEqual({
      x: 80,
      y: 60 + 261,
      w: 325,
      h: 112,
      isStandalone: true,
    })
    // Exact 5-ID close-ack whitelist
    expect([...STANDALONE_SPEECH_CLOSE_ACK_IDS_113C].sort((a, b) => a - b)).toEqual([
      127, 396, 20002, 20131, 20169,
    ])
    wp.closeNpcSpeech()

    // 0x6FB47A70 & 0x6FB3E770: Recipe Scroll UI 0x25 gates on expansion && !npcSpeech, preserves wire color, draws at (ox+80, oy+130) with NO close button
    wp.gameExpansion = false
    expect(wp.openRecipeScroll('Cube recipe', 4)).toBe(false)
    wp.gameExpansion = true
    wp.openStandaloneSpeech('', 'Busy speech', { stringId: 127 })
    expect(wp.openRecipeScroll('Cube recipe', 4)).toBe(false)
    wp.closeNpcSpeech()
    expect(wp.openRecipeScroll('Cube recipe', 4)).toBe(true)
    expect(wp.recipeScrollColor).toBe(4)

    const rsDraws: Array<{ text: string; x: number; y: number; font: string; color: string }> = []
    const rsFont = {
      measureText: (s: string) => s.length * 6,
      drawText: vi.fn((_c: any, text: string, x: number, y: number, opts: any) => {
        rsDraws.push({ text, x, y, font: opts?.font, color: opts?.color })
      }),
    } as any
    const rsFake = makeFakeCanvasCtx()
    wp.drawLeftDockPanel(
      rsFake.ctx,
      'recipescroll',
      { recipeScrollBgImg: dummyImg, buySellBtnImg: dummyImg } as any,
      rsFont,
    )
    expect(rsDraws[0]).toMatchObject({ x: 80 + 80, y: 60 + 130, font: 'fontformal10', color: 'gold' })
    // Only recipescroll bg drawn — NO fabricated buysellbtn close button!
    expect(rsFake.ctx.drawImage).toHaveBeenCalledTimes(1)
  })
})

describe('Wave C2b Batch 5: Inventory Tints, Panel Gold, ReqLevel, Merc Stats, Vendor Tabs & UseItem (v1.13c)', () => {
  it('0x6FB3C600 & 0x6FB445D0: exact 5-entry 0.25 alpha palette, screen-clipped cell fill, and cursor-held hover clear + footprint store', () => {
    // 0x6FB3C600: exact 5 RGB entries at DRAWMODE_TRANS25 (0.25 alpha)
    expect(GRID_ITEM_BG_RED).toBe('rgba(128, 0, 0, 0.25)')
    expect(GRID_ITEM_BG_GREEN).toBe('rgba(0, 128, 0, 0.25)')
    expect(GRID_ITEM_BG_BLUE).toBe('rgba(0, 0, 128, 0.25)')
    expect(GRID_ITEM_BG_YELLOW).toBe('rgba(128, 128, 0, 0.25)')
    expect(GRID_ITEM_BG_UNIDENTIFIED).toBe('rgba(128, 64, 64, 0.25)')

    // 0x6FB3C64A..0x6FB3C660: cells outside [0, screenW) x [0, screenH) are clipped
    const fake = makeFakeCanvasCtx()
    drawGridItemBackdropCells113c(
      fake.ctx,
      { x: 780, y: 580, cellPx: 29 },
      0,
      0,
      2,
      2,
      4,
      800,
      600,
    )
    // Only cell (0,0) at (780, 580) is inside [0,800)x[0,600); (809,580), (780,609), (809,609) are skipped!
    expect(fake.fillRects).toHaveLength(1)
    expect(fake.fillRects[0]).toMatchObject({ x: 780, y: 580, w: 29, h: 29, fillStyle: GRID_ITEM_BG_UNIDENTIFIED })

    // 0x6FB445D0: InventoryPanel.handleMouseMove clears hoveredItem and stores footprint when cursorItem != null
    const inv = new InventoryPanel()
    inv.visible = true
    const cap = { id: 'i1', code: 'cap', name: 'Cap', invWidth: 2, invHeight: 2 } as any
    const ring = { id: 'i2', code: 'rin', name: 'Ring', invWidth: 1, invHeight: 1 } as any
    inv.gridItems = [{ item: cap, col: 0, row: 0 }]
    // Empty cursor -> hoveredItem set
    inv.handleMouseMove(417 + 10, 315 + 10)
    expect(inv.hoveredItem?.item.id).toBe('i1')
    // Holding cursor item -> hoveredItem CLEARED, footprint computed & stored
    inv.cursorItem = ring
    inv.handleMouseMove(417 + 10, 315 + 10)
    expect(inv.hoveredItem).toBeNull()
    expect(inv.lastValidFootprintPlacement).toMatchObject({ col: 0, row: 0, inBounds: true })

    // WorldPanelsHud.handleMouseMove also splits cleanly for Stash & Cube when holding cursor item
    const wp = new WorldPanelsHud()
    wp.activePlayerInventory = inv
    wp.stashItems = [{ item: cap, col: 0, row: 0 }]
    wp.handleMouseMove(154 + 10, 142 + 10)
    expect(wp.hoveredStashItem).toBeNull()
    expect(wp.lastValidStashFootprint).toMatchObject({ col: 0, row: 0, inBounds: true })
    inv.cursorItem = null
    wp.handleMouseMove(154 + 10, 142 + 10)
    expect(wp.hoveredStashItem?.item.id).toBe('i1')

    // Even-dim centering uses sprite rect width/height when available
    const pl = computeCursorItemGridPlacement(417 + 15, 315 + 15, { x: 417, y: 315, cols: 10, rows: 4, cellPx: 29 }, cap, [])
    expect(pl.inBounds).toBe(true)
  })

  it('0x6FB3CFB0: shared panel gold box draws Font16 across Stash (LoD/Classic), Inventory, Vendor & Mode 3 with pressed goldcoinbtn frame 1 + y+1', () => {
    const drawTextCalls: Array<{ text: string; x: number; y: number; font: string; align: string }> = []
    const font = {
      measureText: (s: string) => s.length * 8,
      drawText: vi.fn((_c: any, text: string, x: number, y: number, opts: any) => {
        drawTextCalls.push({ text, x, y, font: opts?.font, align: opts?.align })
      }),
    } as any
    const goldImg = { width: 40, height: 18 } as any

    // Mode 0: Stash LoD pressed vs unpressed + Classic y offset (oy+236, btn oy+218)
    const f0 = makeFakeCanvasCtx()
    drawPanelGoldBox113c(f0.ctx, font, 0, { ox: 80, oy: 60, gold: 12345, goldCoinBtnImg: goldImg, pressed: true, expansion: true })
    expect(drawTextCalls.at(-1)).toEqual({ text: '12345', x: 80 + 0xa5, y: 60 + 40, font: 'font16', align: 'left' })
    expect(f0.ctx.drawImage).toHaveBeenCalledWith(goldImg, 20, 0, 20, 18, 80 + 0x4b, 60 + 23, 20, 18)

    const f0c = makeFakeCanvasCtx()
    drawPanelGoldBox113c(f0c.ctx, font, 0, { ox: 80, oy: 60, gold: 500, goldCoinBtnImg: goldImg, pressed: false, expansion: false })
    expect(drawTextCalls.at(-1)).toEqual({ text: '500', x: 80 + 0xa5, y: 60 + 236, font: 'font16', align: 'left' })
    expect(f0c.ctx.drawImage).toHaveBeenCalledWith(goldImg, 0, 0, 20, 18, 80 + 0x4b, 60 + 218, 20, 18)

    // Mode 1: Inventory pressed (frame 1, y+1) & left-aligned at ox+108, oy+408 in font16
    const f1 = makeFakeCanvasCtx()
    drawPanelGoldBox113c(f1.ctx, font, 1, { ox: 400, oy: 60, gold: 9876, goldCoinBtnImg: goldImg, pressed: true })
    expect(drawTextCalls.at(-1)).toEqual({ text: '9876', x: 508, y: 468, font: 'font16', align: 'left' })
    expect(f1.ctx.drawImage).toHaveBeenCalledWith(goldImg, 20, 0, 20, 18, 484, 452, 20, 18)

    // Mode 2: Vendor Font16 right-aligned amount at ox+0xC6 and left-aligned 'stash' at ox+0x15, oy+374
    drawTextCalls.length = 0
    drawPanelGoldBox113c(makeFakeCanvasCtx().ctx, font, 2, { ox: 80, oy: 60, gold: 7777, lang: 'ENG' })
    expect(drawTextCalls).toEqual([
      { text: '7777', x: 80 + 0xc6, y: 60 + 374, font: 'font16', align: 'right' },
      { text: 'Stash', x: 80 + 0x15, y: 60 + 374, font: 'font16', align: 'left' },
    ])

    // Mode 3: Stash-label-only (skips numeric amount)
    drawTextCalls.length = 0
    drawPanelGoldBox113c(makeFakeCanvasCtx().ctx, font, 3, { ox: 80, oy: 60, gold: 7777, lang: 'ENG' })
    expect(drawTextCalls).toEqual([{ text: 'Stash', x: 80 + 0x15, y: 60 + 374, font: 'font16', align: 'left' }])
  })

  it('0x6FB3DE40: Required Level tooltip line uses TBL ItemStats1p in both ENG and CHI (normal items and socketables)', () => {
    const wp = new WorldPanelsHud()
    wp.setPlayerContext({ level: 1, str: 100, dex: 100 })
    const drawn: string[] = []
    const font = {
      measureText: (s: string) => s.length * 8,
      drawText: vi.fn((_c: any, text: string) => {
        drawn.push(text)
      }),
    } as any

    const armor = { id: 'a1', code: 'uap', name: 'Shako', reqLevel: 62, identified: true, invWidth: 2, invHeight: 2, stats: [] } as any
    const gem = { id: 'g1', code: 'gsv', name: 'Amethyst', reqLevel: 12, identified: true, invWidth: 1, invHeight: 1, stats: [] } as any

    wp.lang = 'CHI'
    drawn.length = 0
    wp.drawItemTooltip(makeFakeCanvasCtx().ctx, { item: armor, x: 400, y: 300 }, font, false)
    expect(drawn).toContain('須要等級： 62')
    expect(drawn.some((t) => t.includes('需要等级:'))).toBe(false)

    drawn.length = 0
    wp.drawItemTooltip(makeFakeCanvasCtx().ctx, { item: gem, x: 400, y: 300 }, font, false)
    expect(drawn).toContain('須要等級： 12')

    wp.lang = 'ENG'
    drawn.length = 0
    wp.drawItemTooltip(makeFakeCanvasCtx().ctx, { item: armor, x: 400, y: 300 }, font, false)
    expect(drawn).toContain('Required Level: 62')
  })

  it('0x6FB3EA20: Mercenary panel uses font8->font6 + commas, Magic dmg is blue, exact poison >>8 formula, Classic resist penalties & life trunc', () => {
    // 1. D2Lang#10002 comma formatter
    expect(formatMercStatNumber113c(1234567)).toBe('1,234,567')
    expect(formatMercStatNumber113c(-100)).toBe('-100')
    expect(formatMercStatNumber113c(999)).toBe('999')

    // 2. Panel font8 -> font6 shrink + y+=1 + commas + life truncation (no Math.round)
    const wp = new WorldPanelsHud()
    wp.merc = {
      name: 'Waheed',
      classId: 338,
      level: 85,
      experience: 65432100,
      nextExp: 67890123,
      strength: 185,
      dexterity: 150,
      maxLife: 1001,
      lifePct: 50,
      lifePctScale: 100,
      defense: 12345,
      minDamage: 1000,
      maxDamage: 9999,
      fireResist: 75,
      coldResist: 75,
      lightResist: 75,
      poisonResist: 75,
    } as any
    const calls: Array<{ text: string; font: string; y: number }> = []
    const font = {
      measureText: (s: string, f: string) => (f === 'font8' ? s.length * 10 : s.length * 6),
      drawText: vi.fn((_c: any, text: string, _x: number, y: number, opts: any) => {
        calls.push({ text, font: opts?.font, y })
      }),
    } as any
    wp.drawMercenaryPanel(makeFakeCanvasCtx().ctx, 80, 60, font, {
      mercBgImg: null,
      invArmorImg: null,
      invHelmGloveImg: null,
      invWeaponsImg: null,
      buySellBtnImg: null,
      itemsAtlasImg: null,
    })
    const expCall = calls.find((c) => c.text === '65,432,100')
    const defCall = calls.find((c) => c.text === '12,345')
    const strCall = calls.find((c) => c.text === '185')
    const lifeCall = calls.find((c) => c.text === '500 / 1001') // trunc(50*1001/100)=500, NOT round=501
    expect(expCall?.font).toBe('font8')
    expect(strCall?.font).toBe('font8')
    // '12,345' is 6 chars * 10 = 60 > maxW 48 -> shrinks to font6 with y = 60 + 354 - 1 = 413 (vs 412 for font8)
    expect(defCall).toMatchObject({ font: 'font6', y: 60 + 354 - 1 })
    expect(lifeCall).toBeDefined()

    // 3. Magic damage color = blue (NOT orange), poison >> 8 (stat 101 override vs stat 59/stat 326), Classic resist penalties (-20 NM / -50 Hell)
    const { world } = createBatch1Harness({ expansion: false })
    ;(world as any).difficulty = 2 // Classic Hell -> -50 resist penalty (NOT -100 LoD)
    world.apply({
      type: 'Merc',
      kind: 'assign',
      ownerId: 1,
      mercId: 777,
      classId: 338,
      nameId: 1,
    } as any)
    // Assign merc monster unit with Magic damage (stat 52/53)
    // Use level 1 merc with pinned hirelingId=10 so tableBaseResist is well below the 75 cap in Normal.
    const mercUnit = {
      id: 777,
      classId: 338,
      stats: {
        get: (id: number) => (id === 12 ? 1 : 0),
        getBase: () => 0,
        has: (id: number) => id === 12,
        entries: () => [[12, 1]],
        stateIds: () => [],
        getStateStats: () => undefined,
      },
      states: new Set<number>(),
    }
    ;(world as any).getUnit = (t: string, id: number) => (t === 'monster' && id === 777 ? mercUnit : undefined)
    const mercSlots = world.containers.mercBySlot as Map<number, any>
    mercSlots.set(4, {
      id: 901,
      code: 'spr',
      bodyLoc: 4,
      stats: [
        { statId: 52, value: 10 },
        { statId: 53, value: 20 },
      ],
    })
    // Pin hirelingId=0 (Normal Act 1 Rogue, base resist well below 75) so resist penalties never clamp at 75.
    ;(world.merc as any).hirelingId = 0
    const magicStats = computeEffectiveMercenaryStats(world, 'ENG')
    expect(magicStats?.damageColor).toBe('blue')
    // Compare Classic resist penalties (0 Normal / -20 NM / -50 Hell) vs LoD (-100 Hell)
    const classicHellFr = magicStats!.fireResist
    ;(world as any).difficulty = 1
    const classicNmFr = computeEffectiveMercenaryStats(world, 'ENG')!.fireResist
    ;(world as any).difficulty = 0
    const classicNormFr = computeEffectiveMercenaryStats(world, 'ENG')!.fireResist
    expect(classicNormFr - classicNmFr).toBe(20)
    expect(classicNormFr - classicHellFr).toBe(50)
    world.expansion = true
    ;(world as any).difficulty = 2
    const lodHellFr = computeEffectiveMercenaryStats(world, 'ENG')!.fireResist
    expect(classicHellFr - lodHellFr).toBe(50)

    // Poison damage: rate=100, stat 59=100, stat 326=2 -> len=50 -> (100*50)>>8 = 19 (NOT (5000+128)>>8 = 20)
    mercSlots.set(4, {
      id: 902,
      code: 'spr',
      bodyLoc: 4,
      stats: [
        { statId: 57, value: 100 },
        { statId: 58, value: 100 },
        { statId: 59, value: 100 },
        { statId: 326, value: 2 },
      ],
    })
    const poisStats = computeEffectiveMercenaryStats(world, 'ENG')!
    expect(poisStats.damageColor).toBe('green')
    // Without poison rate, compare pure phys delta
    mercSlots.set(4, { id: 902, code: 'spr', bodyLoc: 4, stats: [] })
    const physOnly = computeEffectiveMercenaryStats(world, 'ENG')!
    expect(poisStats.minDamage - physOnly.minDamage).toBe((100 * 50) >> 8)

    // Poison with missing frames (stat 59=0, stat 101=0): adds 0 damage (NO fabricated 50-frame default), still green
    mercSlots.set(4, {
      id: 903,
      code: 'spr',
      bodyLoc: 4,
      stats: [{ statId: 57, value: 100 }, { statId: 58, value: 100 }],
    })
    const noFramePois = computeEffectiveMercenaryStats(world, 'ENG')!
    expect(noFramePois.damageColor).toBe('green')
    expect(noFramePois.minDamage - physOnly.minDamage).toBe(0)
  })

  it('0x6FB3F430 & 0x6FB3F710 & 0x6FB411A0: Nihlathak excluded from traders, unlisted NPC returns [], NPC-specific default tabs & 500ms lock timer', () => {
    // 0x6FB3F430
    expect(TRADER_CLASS_IDS.has(514)).toBe(false)
    expect(resolveVendorButtonLayout(514, 'trade')).toEqual([])
    expect(resolveVendorButtonLayout(514, 'gamble')).toEqual(['buy', 'sell', 'blank', 'close'])
    expect(resolveVendorButtonLayout(999, 'trade')).toEqual([])

    // 0x6FB411A0 jump table mapping
    expect(resolveVendorDefaultTab113c(147)).toEqual({ tab: 'armor', lock500ms: true })
    expect(resolveVendorDefaultTab113c(512)).toEqual({ tab: 'armor', lock500ms: true })
    expect(resolveVendorDefaultTab113c(154)).toEqual({ tab: 'weapons1', lock500ms: true })
    expect(resolveVendorDefaultTab113c(511)).toEqual({ tab: 'weapons1', lock500ms: true })
    expect(resolveVendorDefaultTab113c(148)).toEqual({ tab: 'misc', lock500ms: true })
    expect(resolveVendorDefaultTab113c(513)).toEqual({ tab: 'misc', lock500ms: true })
    expect(resolveVendorDefaultTab113c(199)).toEqual({ tab: 'armor', lock500ms: false })
    expect(resolveVendorDefaultTab113c(254)).toEqual({ tab: 'armor', lock500ms: false })

    // 0x6FB3F710 + 0x6FB411A0: Akara opens on Misc and stays locked for 500ms while partial Armor items stream in
    const wp = new WorldPanelsHud()
    const akara = getTownNpcDescriptorByHcIdx(148)!
    const armorItem = { storePage: 1, placement: { item: { id: 'a1', code: 'cap', invWidth: 2, invHeight: 2 } as any, col: 0, row: 0 } }
    const miscItem = { storePage: 4, placement: { item: { id: 'm1', code: 'hp1', invWidth: 1, invHeight: 1 } as any, col: 0, row: 0 } }
    const outOfRangeItem = { storePage: 5, placement: { item: { id: 'bad', code: 'hp1', invWidth: 1, invHeight: 1 } as any, col: 1, row: 0 } }

    // Initial partial packet with only Armor + storePage=5 (must NOT throw, must stay locked on 'misc')
    wp.setVendorShop({ npcId: 10, descriptor: akara, mode: 'trade', items: [armorItem, outOfRangeItem], nowMs: 1000 })
    expect(wp.activeVendorTab).toBe('misc')
    expect(wp.vendorDefaultTabLockUntilMs).toBe(1500)
    // Second partial packet at 1200ms (still locked) -> stays on 'misc'
    wp.setVendorShop({ npcId: 10, descriptor: akara, mode: 'trade', items: [armorItem], nowMs: 1200 })
    expect(wp.activeVendorTab).toBe('misc')
    // Expiry at 1600ms with misc still empty -> wraps forward to first non-empty tab ('armor')
    wp.pollVendorTabLockExpiry(1600)
    expect(wp.vendorDefaultTabLockUntilMs).toBe(0)
    expect(wp.activeVendorTab).toBe('armor')

    // Reopen Akara with misc arriving at 2200ms (before lock expires) -> stays on 'misc'
    wp.clearVendorShop()
    wp.setVendorShop({ npcId: 10, descriptor: akara, mode: 'trade', items: [armorItem], nowMs: 2000 })
    wp.setVendorShop({ npcId: 10, descriptor: akara, mode: 'trade', items: [armorItem, miscItem], nowMs: 2200 })
    wp.pollVendorTabLockExpiry(2600)
    expect(wp.activeVendorTab).toBe('misc')
  })

  it('0x6FB4F460 & 0x6FB4FB00 & 0x6FB4FD70 & 0x6FB50250: UseItem screen coords, state 2 item gate, dead auto-close, state 3 cancel lock + sound 1, RMB & 0x58 6/7 close', () => {
    const { world, hudManager: hud, hudModel, sent: commands } = createBatch1Harness({ expansion: true })
    const uiSounds: number[] = []
    hud.worldPanels.onPlayUiSound = (id) => uiSounds.push(id)
    ;(hudModel as any).uiSound = (id: number) => uiSounds.push(id)

    // 0x6FB4F460: renderHudFrame in widescreen (1068x600) must NOT translate UseItem by deltaLeft/panelOffsetY
    const transforms: Array<[number, number]> = []
    const fakeCanvas = makeFakeCanvasCtx()
    ;(fakeCanvas.ctx as any).translate = vi.fn((x: number, y: number) => transforms.push([x, y]))
    ;(hud as any).hudCanvas = {
      clientWidth: 1068,
      clientHeight: 600,
      width: 1068,
      height: 600,
      style: {},
      getContext: () => fakeCanvas.ctx,
    }
    ;(hud as any).ctx = fakeCanvas.ctx
    ;(hud as any).enableIdleThrottle = false
    ;(hud as any).viewportProfile = {
      ...hud.viewportProfile,
      width: 1068,
      height: 600,
      panelOffsetY: 30,
    }
    hud.leftPanel = 'orifice'
    hud.worldPanels.activePanel = 'orifice'
    const renderSpy = vi.spyOn(hud.worldPanels, 'renderActiveLeftPanel').mockImplementation(() => {})
    renderHudFrame(hud, 100)
    expect(renderSpy).toHaveBeenCalled()
    // deltaLeft or panelOffsetY is non-zero in 1068x600 with panelOffsetY=30; UseItem must NOT be translated by it
    const docking = hud.getDockingLayout()
    expect(transforms).not.toContainEqual([docking.leftDockX, docking.panelOffsetY ?? 30])
    renderSpy.mockRestore()

    // 0x6FB4FB00: placed item drawn ONLY when !itemAcceptWaiting (state 2), hidden in state 3, no socket overlay
    const item = { id: '55', code: 'cap', name: 'Cap', kind: 'armor', allowedSlots: ['head'], sockets: 2, invWidth: 2, invHeight: 2 } as any
    const drawImgState2 = vi.fn()
    const drawImgState3 = vi.fn()
    const fakeFont = {
      getFontMeta: () => ({ lineHeight: 16 }),
      measureText: () => 40,
      drawText: vi.fn(),
    } as any
    const upgradeImg = { tag: 'upgrade', width: 119, height: 184 } as any
    const btnImg = { tag: 'btn', width: 640, height: 32 } as any
    const atlasImg = { tag: 'atlas', width: 512, height: 512 } as any
    hud.worldPanels.questRewardItem = item
    hud.worldPanels.itemAcceptWaiting = false
    hud.worldPanels.renderActiveLeftPanel(
      { ...makeFakeCanvasCtx().ctx, drawImage: drawImgState2 } as any,
      'imbue',
      fakeFont,
      { upgradeBgImg: upgradeImg, buySellBtnImg: btnImg, itemsAtlasImg: atlasImg },
    )
    // State 2: Inset (1) + 2 buttons (2) + placed item (1, NO socket overlay!) = exactly 1 atlasImg draw
    expect(drawImgState2.mock.calls.filter((c) => c[0] === atlasImg)).toHaveLength(1)
    expect(drawImgState2).toHaveBeenCalledTimes(4)
    hud.worldPanels.itemAcceptWaiting = true
    hud.worldPanels.renderActiveLeftPanel(
      { ...makeFakeCanvasCtx().ctx, drawImage: drawImgState3 } as any,
      'imbue',
      fakeFont,
      { upgradeBgImg: upgradeImg, buySellBtnImg: btnImg, itemsAtlasImg: atlasImg },
    )
    // State 3 hides placed item (0 atlasImg draws) and renders wait popup (#0x0D19)
    expect(drawImgState3.mock.calls.filter((c) => c[0] === atlasImg)).toHaveLength(0)
    expect(fakeFont.drawText).toHaveBeenCalled()
    hud.worldPanels.itemAcceptWaiting = false

    // 0x6FB50320: RMB places & picks an eligible item (sockets=0 for imbue) with item drop sound on place & UI sound 1 on pick
    const imbueableItem = { id: '55', code: 'cap', name: 'Cap', kind: 'armor', allowedSlots: ['head'], quality: 2, sockets: 0, invWidth: 2, invHeight: 2 } as any
    hud.worldPanels.questRewardItem = null
    hud.inventory.cursorItem = imbueableItem
    hud.worldPanels.itemAcceptClickStampMs = -1000
    uiSounds.length = 0
    const nowSpy = vi.spyOn(performance, 'now')
    nowSpy.mockReturnValue(5000)
    hud.worldPanels.handleActiveLeftPanelClick('imbue', 160, 150, true, false, { inventory: hud.inventory })
    expect((hud.worldPanels.questRewardItem as { id: string } | null)?.id).toBe('55')
    expect(hud.inventory.cursorItem).toBeNull()
    expect(uiSounds.length).toBeGreaterThan(0) // drop sound played
    // Second click within 400ms debounced
    nowSpy.mockReturnValue(5200)
    hud.worldPanels.handleActiveLeftPanelClick('imbue', 160, 150, true, false, { inventory: hud.inventory })
    expect((hud.worldPanels.questRewardItem as { id: string } | null)?.id).toBe('55')
    // Click after 400ms picks item back up with UI sound 1
    uiSounds.length = 0
    nowSpy.mockReturnValue(5500)
    hud.worldPanels.handleActiveLeftPanelClick('imbue', 160, 150, true, false, { inventory: hud.inventory })
    expect(hud.worldPanels.questRewardItem).toBeNull()
    expect(hud.inventory.cursorItem?.id).toBe('55')
    expect(uiSounds).toContain(1)
    nowSpy.mockRestore()

    // 0x6FB4FD70: closeHoradricOrifice refuses in state 3, plays UI sound 1 in state 1/2
    ;(world as any)._itemAcceptState = 3
    commands.length = 0
    uiSounds.length = 0
    hudModel.closeHoradricOrifice(42)
    expect(commands).toEqual([])
    expect(uiSounds).toEqual([])
    ;(world as any)._itemAcceptState = 1
    hudModel.closeHoradricOrifice(42)
    expect(uiSounds).toContain(1)
    expect(commands.some((c) => c.type === 'StaffInOrifice')).toBe(true)

    // 0x6FB50250: S2C 0x58 actions 6 & 7 ALWAYS close UseItem + Inventory without opening imbue/add_sockets
    world.apply({ type: 'OpenUi', unitType: 1, unitId: 511, uiId: 6, extra: 0 } as any)
    expect(world.npcInteraction.window).toBe('none')
    expect(world.itemAcceptState).toBe(0)
    world.apply({ type: 'OpenUi', unitType: 1, unitId: 511, uiId: 7, extra: 0 } as any)
    expect(world.npcInteraction.window).toBe('none')
    hud.leftPanel = 'imbue'
    hud.rightPanel = 'inv'
    hud.inventory.visible = true
    hudModel.completeArtisanUi(6, 154)
    expect(hud.leftPanel).toBe('none')
    expect(hud.rightPanel).toBe('none')
    expect(hud.inventory.visible).toBe(false)

    // 0x6FB4FB00: dead player auto-closes open UseItem panel on syncFromWorld
    hud.leftPanel = 'orifice'
    hud.worldPanels.activePanel = 'orifice'
    hud.rightPanel = 'inv'
    hud.inventory.visible = true
    ;(world as any)._itemAcceptState = 2
    ;(world as any)._isSelfDead = true
    hudModel.syncFromWorld()
    expect(hud.leftPanel).toBe('none')
    expect(hud.rightPanel).toBe('none')
    expect(world.itemAcceptState).toBe(0)
  })
})

describe('Wave C2b Gate 2 r2 Regression Suite: Live End-to-End Parity Verification (v1.13c)', () => {
  it('A-B1/Ch-B1 (0x6FB2C270/0x6FB2DC00): every CJK voice subtitle ID resolves to real localized text (never ÿÿ/digits) and defers Forgotten Tower speech', () => {
    // 1. Exhaustive sweep across ALL 7 player classes x 74 entries + 6 monster entries
    const allPlayerStrs = new Set<string>()
    for (let cls = 0; cls < PLAYER_CJK_SUBTITLE_TABLES_113C.length; cls++) {
      for (const soundId of Object.keys(PLAYER_CJK_SUBTITLE_TABLES_113C[cls]!).map(Number)) {
        const raw = resolveCjkVoiceSubtitle113c('player', cls, soundId, 'CHI')
        expect(raw).not.toBeNull()
        allPlayerStrs.add(raw!)
        const resolved = resolveOverheadBubbleText113c(raw!, 'player', 'CHI')
        expect(resolved.length).toBeGreaterThan(0)
        expect(resolved.startsWith('\xff\xff')).toBe(false)
        expect(/^\d+$/.test(resolved)).toBe(false)
      }
    }
    expect(allPlayerStrs.size).toBeGreaterThanOrEqual(350)

    for (const soundId of Object.keys(MONSTER_CJK_SUBTITLE_TABLE_113C).map(Number)) {
      const raw = resolveCjkVoiceSubtitle113c('monster', 271, soundId, 'CHI')
      expect(raw).not.toBeNull()
      const resolved = resolveOverheadBubbleText113c(raw!, 'monster', 'CHI')
      expect(resolved.length).toBeGreaterThan(0)
      expect(resolved.startsWith('\xff\xff')).toBe(false)
      expect(/^\d+$/.test(resolved)).toBe(false)
    }

    // 2. Live S2C 0x2C PlaySound -> hudModel.syncFromWorld() renders exact CHI text from all 3 TBLs
    const { world, hudManager, hudModel } = createBatch1Harness({ expansion: true })
    world.lang = 'CHI'
    hudManager.lang = 'CHI'
    // string.tbl (1069 = Sorc impossible)
    world.apply({ type: 'PlaySound', unit: { unitType: 0, id: 1 }, sound: 19 } as any)
    hudModel.syncFromWorld()
    expect(hudManager.overheadSpeechBubbles[0]?.text).toBe('不可能。')
    // patchstring.tbl (10916 = Retreat!)
    expect(resolveOverheadBubbleText113c('\xff\xff10916', 'player', 'CHI')).toBe('撤退！')
    // expansionstring.tbl (22697 = Merc Thanks)
    expect(resolveOverheadBubbleText113c('22697', 'monster', 'CHI')).toBe('謝了。')

    // 3. Forgotten Tower deferred speech (code 37 -> code 92) MUST NOT attach CJK subtitle prematurely
    world.getUnit('player', 1)!.overheadText = undefined
    world.apply({ type: 'PlaySound', unit: { unitType: 0, id: 1 }, sound: 37 } as any)
    world.apply({ type: 'PlaySound', unit: { unitType: 0, id: 1 }, sound: 92 } as any)
    expect(world.getUnit('player', 1)!.overheadText).toBeUndefined()
    // Advance discrete simulation ticks until deferred speech fires
    for (let i = 0; i < 60; i++) {
      ;(world as any).stepDiscreteSimulationTick(40)
    }
    expect(world.getUnit('player', 1)!.overheadText).toBeDefined()
    const deferredText = resolveOverheadBubbleText113c(world.getUnit('player', 1)!.overheadText!, 'player', 'CHI')
    expect(deferredText.length).toBeGreaterThan(0)
    expect(deferredText.startsWith('\xff\xff')).toBe(false)
  })

  it('B-B1 & Ch-I2 (0x6FAF83B0/0x6FAFB5D0): real clock epoch never triggers instant LeaveGame, clears stale cooldown, and clears wait on S2C 0x2A + 0x9C buy completion', () => {
    const { world, hudManager, hudModel } = createBatch1Harness({ expansion: true })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 100, classId: 154, x: 5002, y: 5002, lifePct: 128 },
    })
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 100 } })
    ;(world as any)._npcShopCooldownUntilMs = performance.now() + 9999

    const forwarded: ClientCommand[] = []
    const host = {
      world,
      hudManager,
      hudModel,
      predictor: new LocalMovementPredictor(),
      forwardCommandToAdapter: (cmd: ClientCommand) => forwarded.push(cmd),
    } as any

    // Arm wait via real NpcBuy command (uses world.resolveEventNowMs(), NOT Date.now())
    world.noteOutgoingCommand({
      type: 'NpcBuy',
      npcId: 100,
      itemId: 9001,
      mode: 0,
      cost: 50,
    } as any)
    // Stale cooldown cleared on arm (0x6FAF6B65)
    expect((world as any)._npcShopCooldownUntilMs).toBe(0)
    expect((world as any)._npcTxnWaitActive).toBe(true)

    // Immediate next-frame range/timeout poll MUST NOT trigger LeaveGame (B-B1 epoch bug)
    enforceActiveInteractionRange113c(host)
    expect(forwarded.some((c) => c.type === 'LeaveGame')).toBe(false)

    // Completing buy via S2C 0x2A (result 0) + S2C 0x9C clears _npcTxnWaitActive (Ch-I2)
    world.apply({ type: 'NpcTransaction', result: 0, flag: 0, itemId: 9001, gold: 0 } as any)
    world.apply({
      type: 'ItemAction',
      action: 4, // to store/inventory
      category: 0,
      itemId: 9001,
      code: 'hp1',
      location: 0,
      container: 2,
      x: 0,
      y: 0,
      equippedSlot: 0,
    } as any)
    expect((world as any)._npcTxnWaitActive).toBe(false)
    forwarded.length = 0
    enforceActiveInteractionRange113c(host)
    expect(forwarded).toEqual([])

    // Re-arm and verify hard 60s timeout DOES fire LeaveGame through enforceActiveInteractionRange113c
    const nowSpy = vi.spyOn(performance, 'now')
    nowSpy.mockReturnValue(100_000)
    world.armNpcTransactionWait113c()
    nowSpy.mockReturnValue(159_000)
    enforceActiveInteractionRange113c(host)
    expect(forwarded.some((c) => c.type === 'LeaveGame')).toBe(false)
    nowSpy.mockReturnValue(161_000)
    enforceActiveInteractionRange113c(host)
    expect(forwarded.some((c) => c.type === 'LeaveGame')).toBe(true)
    nowSpy.mockRestore()
  })

  it('B-B2/Ch-I6 (0x6FB50250): live SessionEventProcessor & HudModel unconditionally close UseItem + Inventory and send NpcCancel on S2C 0x58 actions 6 & 7', () => {
    for (const uiId of [6, 7] as const) {
      const { world, hudManager, hudModel, sent } = createBatch1Harness({ expansion: true })
      hudManager.leftPanel = uiId === 6 ? 'imbue' : 'add_sockets'
      hudManager.worldPanels.activePanel = hudManager.leftPanel
      hudManager.rightPanel = 'inv'
      hudManager.inventory.visible = true
      ;(world as any)._itemAcceptState = 3
      ;(hudModel as any).pendingArtisanConfirmNpcId = null

      const minimalHost = {
        world,
        hudManager,
        hudModel,
        camera: { centerOn: vi.fn() },
        mapService: null,
        automapView: { reset: vi.fn(), onMapAdd: vi.fn(), onMapRemove: vi.fn() },
        predictor: new LocalMovementPredictor(),
        interpolator: { reset: vi.fn(), noteUnitUpdate: vi.fn(), removeUnit: vi.fn() },
        rateLimiter: new OutboundRateLimiter({ moveMinIntervalMs: 0 }),
        commandMapper: { reset: vi.fn() },
        logicClock: { noteWarpOrActLoad: vi.fn() },
        weather: { reset: vi.fn() },
        audioRuntime: { setTimeOfDay: vi.fn() },
        phaseValue: 'in_game',
        environmentValue: { initialize: vi.fn(), period: 0 },
        clientActLoaded: true,
        envEffects: { refresh: vi.fn() },
        syncActiveAreaFromPlayerPosition: vi.fn(() => ({ areaId: 1 })),
        handleUnexpectedDisconnect: vi.fn(),
        onServerEventApplied: vi.fn(),
        drainWorldSoundRequests: vi.fn(),
        eventListeners: [],
      } as any

      handleServerEvent(minimalHost, {
        type: 'OpenUi',
        unitType: 1,
        unitId: 511,
        uiId,
        extra: 0,
      } as any)

      expect(hudManager.leftPanel).toBe('none')
      expect(hudManager.rightPanel).toBe('none')
      expect(hudManager.inventory.visible).toBe(false)
      expect(sent.some((c) => c.type === 'NpcCancel')).toBe(true)
    }
  })

  it('Ch-B2 & Ch-B3 (0x6FB4FD70 & 0x6FB4F460): all 3 artisan rewards enter state-3 cancel lock, Inventory [X] refuses state-3 close, and 1280x960 tall viewport clicks UseItem', () => {
    // 1. Ch-B2: all 3 artisan rewards enter state 3 on confirmQuestReward and block closeActiveNpcPanel
    for (const kind of ['imbue', 'add_sockets', 'personalize'] as const) {
      const { world, hudManager, hudModel, sent } = createBatch1Harness({ expansion: true })
      const npcId = kind === 'imbue' ? 154 : kind === 'add_sockets' ? 511 : 512
      hudModel.openArtisanWindow(kind, npcId)
      expect(world.npcInteraction.window).toBe(kind)
      const cap = { id: '55', code: 'cap', name: 'Cap', kind: 'armor', allowedSlots: ['head'], quality: 2, sockets: 0, invWidth: 2, invHeight: 2 } as any
      hudManager.worldPanels.questRewardItem = cap
      sent.length = 0
      hudModel.confirmQuestReward(55, npcId)
      expect(world.itemAcceptState).toBe(3)
      expect(hudManager.worldPanels.itemAcceptWaiting).toBe(true)

      sent.length = 0
      hudModel.closeActiveNpcPanel()
      expect(sent.some((c) => c.type === 'NpcCancel')).toBe(false)
      expect(hudManager.leftPanel).toBe(kind)
    }

    // 2. Ch-B2: Inventory [X] button MUST NOT close Inventory or UseItem when Orifice is in state 3
    {
      const { world, hudManager, hudModel } = createBatch1Harness({ expansion: true })
      hudModel.openArtisanWindow('orifice', 99)
      ;(world as any)._itemAcceptState = 3
      hudManager.worldPanels.itemAcceptWaiting = true
      hudManager.rightPanel = 'inv'
      hudManager.inventory.visible = true

      // Click Inventory [X] button at (419 + 15, 449 + 15) = (434, 464) in 800x600
      const ox = hudManager.getDockingLayout().rightDockX
      const oy = hudManager.getDockingLayout().panelOffsetY ?? 0
      handleHudMouseDown(hudManager, ox + 19 + 15, oy + 389 + 15, 0)
      handleHudMouseUp(hudManager, ox + 19 + 15, oy + 389 + 15, 0)
      expect(hudManager.leftPanel).toBe('orifice')
      expect(hudManager.rightPanel).toBe('inv')
      expect(hudManager.inventory.visible).toBe(true)
    }

    // 3. Ch-B3: On 1280x960 (panelOffsetY = 180), UseItem at screen y = 140 (< panelOffsetY) IS intercepted and accepts LMB + RMB
    {
      const { hudManager, hudModel } = createBatch1Harness({ expansion: true })
      ;(hudManager as any).viewportProfile = {
        ...hudManager.viewportProfile,
        width: 1280,
        height: 960,
        panelOffsetY: 180,
      }
      hudModel.openArtisanWindow('imbue', 154)
      expect(isPointInterceptedByHud(hudManager, 160, 140)).toBe(true)

      const cap = { id: '55', code: 'cap', name: 'Cap', kind: 'armor', allowedSlots: ['head'], quality: 2, sockets: 0, invWidth: 2, invHeight: 2 } as any
      hudManager.inventory.cursorItem = cap
      hudManager.worldPanels.itemAcceptClickStampMs = -1000
      const nowSpy = vi.spyOn(performance, 'now')
      nowSpy.mockReturnValue(8000)
      handleHudMouseDown(hudManager, 160, 140, 0)
      expect((hudManager.worldPanels.questRewardItem as { id: string } | null)?.id).toBe('55')
      expect(hudManager.inventory.cursorItem).toBeNull()
      // RMB pick back up after 400ms via real handleHudMouseDown(button=2)
      nowSpy.mockReturnValue(8500)
      handleHudMouseDown(hudManager, {
        _logicalX: 160,
        _logicalY: 140,
        button: 2,
        shiftKey: false,
        defaultPrevented: false,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
      } as any)
      expect(hudManager.worldPanels.questRewardItem).toBeNull()
      expect(hudManager.inventory.cursorItem?.id).toBe('55')
      nowSpy.mockRestore()
    }
  })

  it('Ch-I1 (0x6FAF5DD0): welcome-back S2C 0x91 plays mode 2 return greeting instead of being muted by suppressGreeting', () => {
    const { world, hudManager, hudModel, sent } = createBatch1Harness({ expansion: true })
    const playedSpeeches: number[] = []
    hudManager.worldPanels.onPlayNpcSpeech = (id) => playedSpeeches.push(id)

    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 1480, classId: 148, x: 5002, y: 5002, lifePct: 128 },
    })
    // Server sends S2C 0x91 welcome-back greeting flag for Akara (148)
    world.apply({
      type: 'NpcInfo',
      kind: 'setTalk',
      act: 0,
      npcFlags: [148],
    } as any)
    sent.length = 0
    playedSpeeches.length = 0
    world.noteOutgoingCommand({ type: 'NpcInit', target: { unitType: 1, id: 1480 } })
    world.apply({ type: 'QuestState', source: 0x28, updateType: 1, unitId: 1480, flags: [0] } as any)
    hudModel.syncFromWorld()

    expect(sent.some((c) => c.type === 'PlayNpcMessage' && (c as any).classId === 148)).toBe(true)
    // Mode-2 return greeting MUST have played (not muted by suppressGreeting=true)
    expect(playedSpeeches.length).toBeGreaterThanOrEqual(1)
  })

  it('A-I1/Ch-I4 (0x6FB09650/0x6FB09600) & A-I2 (0x6FB20140): trade cancel timeout clears on all resolution paths; disconnecting clears chatInputText and calls onCloseChatInput', () => {
    // 1. A-I1/Ch-I4: every trade close/confirm path clears cancelStartedAtMs
    const clearCases: Array<(w: ClientWorld) => void> = [
      (w) => w.noteOutgoingCommand({ type: 'ClickButton', buttonId: ClickButtonId.TradeOk, complement: 0 }),
      (w) => w.apply({ type: 'Trade', action: 0x05 } as any),
      (w) => w.apply({ type: 'Trade', action: 0x06 } as any),
      (w) => w.closeCancelablePanels(),
      (w) => w.reset(),
    ]
    for (const clearFn of clearCases) {
      const w = new ClientWorld()
      w.apply({ type: 'Trade', action: 0x01 } as any)
      w.noteOutgoingCommand({ type: 'ClickButton', buttonId: ClickButtonId.TradeCancel, complement: 0 })
      expect(w.trade.cancelPending).toBe(true)
      expect(w.trade.cancelStartedAtMs).toBeDefined()
      clearFn(w)
      expect(w.trade.cancelPending).toBe(false)
      expect(w.trade.cancelStartedAtMs).toBeUndefined()
      expect(w.pollTradeCancelTimeout113c(Date.now() + 60_000)).toBe(false)
    }

    // 2. A-I2: typed hud.disconnecting = true clears chatInputText and triggers onCloseChatInput
    const hud = new HudManager()
    const closeSpy = vi.fn()
    hud.onCloseChatInput = closeSpy
    hud.chatInputOpen = true
    hud.chatInputText = 'unsent whisper'
    hud.disconnecting = true
    renderChatInputBox(hud, makeFakeCanvasCtx().ctx, 800, 600, 100)
    expect(hud.chatInputOpen).toBe(false)
    expect(hud.chatInputText).toBe('')
    expect(closeSpy).toHaveBeenCalledTimes(1)
  })

  it('A-I4/Ch-I5 (0x6FB47A70/0x6FB3E770/0x6FB47910): atomic Recipe Scroll UI 0x25 gating and left-half click dismiss', () => {
    const { world, hudManager, hudModel } = createBatch1Harness({ expansion: false })
    hudManager.worldPanels.gameExpansion = false

    // Classic game: tr1 useItem refuses opening recipescroll and leaves activePanel untouched
    hudModel.useItem({ id: '900', code: 'tr1', name: 'Scroll of Resistance', invWidth: 1, invHeight: 1 } as any)
    expect(hudManager.leftPanel).toBe('none')
    expect(hudManager.worldPanels.activePanel).toBe('none')

    // LoD game while player is dead -> UI policy refuses BEFORE mutating worldPanels.activePanel
    world.expansion = true
    hudManager.worldPanels.gameExpansion = true
    hudManager.isDead = true
    expect(hudManager.openRecipeScroll113c('Dead player test', 0)).toBe(false)
    expect(hudManager.leftPanel).toBe('none')
    expect(hudManager.worldPanels.activePanel).toBe('none')

    // Alive LoD player with no npcSpeech -> opens cleanly; right-half click ignored, left-half click dismisses (0x6FB47910)
    hudManager.isDead = false
    expect(hudManager.openRecipeScroll113c('Cube recipe', 4)).toBe(true)
    expect(hudManager.leftPanel).toBe('recipescroll')
    expect(hudManager.worldPanels.activePanel).toBe('recipescroll')
    // Right half (x > 400) is NOT intercepted and does NOT dismiss
    expect(isPointInterceptedByHud(hudManager, 600, 250)).toBe(false)
    handleHudMouseDown(hudManager, 600, 250)
    expect(hudManager.leftPanel).toBe('recipescroll')
    expect(hudManager.worldPanels.activePanel).toBe('recipescroll')
    // Left half (0 <= x <= 400 && 0 <= y <= 551) IS intercepted and dismisses cleanly via live router
    expect(isPointInterceptedByHud(hudManager, 200, 250)).toBe(true)
    handleHudMouseDown(hudManager, 200, 250)
    expect(hudManager.leftPanel).toBe('none')
    expect(hudManager.worldPanels.activePanel).toBe('none')
  })

  it('B-I2/Ch-I7 (0x6FAF7500), B-I3 (STAT_POISON_COUNT 326), B-I4 (resetNpcGossipRotation), B-I5 (single sound 1 & state-3 tooltip suppress), and Minors (A-M2, B-M1..B-M3)', () => {
    // 1. B-I2/Ch-I7: explicit vendor Buy/Sell/Repair modes wire live openNpcConfirmDialog types 1..3; type 5 auto-sizes width
    {
      const { hudManager } = createBatch1Harness({ expansion: true })
      const wp = hudManager.worldPanels
      const charsi = getTownNpcDescriptorByHcIdx(154)!
      const sword = { id: '701', code: 'ssd', name: 'Short Sword', buyCost: 120, sellCost: 30, repairCost: 15, invWidth: 1, invHeight: 3, durability: 5, maxDurability: 20 } as any
      wp.setVendorShop({
        npcId: 154,
        descriptor: charsi,
        mode: 'trade',
        items: [{ storePage: 2, placement: { item: sword, col: 0, row: 0 } }],
      })
      wp.activePanel = 'vendor'
      hudManager.leftPanel = 'vendor'
      hudManager.rightPanel = 'inv'
      hudManager.inventory.visible = true
      hudManager.inventory.gridItems = [{ item: sword, col: 0, row: 0 }]

      // Explicit Buy mode (type 1) via live handleHudMouseDown on vendor grid cell (0,0)
      wp.vendorTradeState = 'buy'
      const oxLeft = hudManager.getDockingLayout().leftDockX
      const oyDock = hudManager.getDockingLayout().panelOffsetY ?? 0
      handleHudMouseDown(hudManager, oxLeft + 97 + 14, oyDock + 126 + 14)
      expect(wp.npcConfirmDialog?.type).toBe(1)
      wp.dismissNpcConfirmDialogs()

      // Explicit Sell mode (type 2) via handleHudMouseDown on inventory grid item (INV_GRID_ORIGIN: x=417, y=315)
      const oxRight = hudManager.getDockingLayout().rightDockX
      wp.vendorTradeState = 'sell'
      handleHudMouseDown(hudManager, oxRight + 17 + 14, oyDock + 315 + 14)
      expect(wp.npcConfirmDialog?.type).toBe(2)
      wp.dismissNpcConfirmDialogs()

      // Explicit Repair mode (type 3) via handleHudMouseDown on damaged inventory item
      wp.vendorTradeState = 'repair'
      handleHudMouseDown(hudManager, oxRight + 17 + 14, oyDock + 315 + 14)
      expect(wp.npcConfirmDialog?.type).toBe(3)
      wp.dismissNpcConfirmDialogs()

      // Auto-sized width for long text exceeds 300px without clipping (0x6FB53E40 w=0)
      const wideW = resolveNpcConfirmDialogWidth113c(
        { measureText: (s: string) => s.length * 8 } as any,
        ['Replacing your mercenary will permanently dismiss your current hireling and lose equipped items.'],
        800,
      )
      expect(wideW).toBeGreaterThan(300)
    }

    // 2. B-I3: multi-item merc poison gear synthesizes runtime STAT_POISON_COUNT (326) when absent
    {
      const { world } = createBatch1Harness({ expansion: true })
      world.apply({
        type: 'Merc',
        kind: 'assign',
        ownerId: 1,
        mercId: 888,
        classId: 338,
        nameId: 1,
      } as any)
      const mercUnit = {
        id: 888,
        classId: 338,
        stats: {
          get: (id: number) => (id === 12 ? 10 : 0),
          getBase: () => 0,
          has: (id: number) => id === 12,
          entries: () => [[12, 10]],
          stateIds: () => [],
          getStateStats: () => undefined,
        },
        states: new Set<number>(),
      }
      ;(world as any).getUnit = (t: string, id: number) => (t === 'monster' && id === 888 ? mercUnit : undefined)
      const mercSlots = world.containers.mercBySlot as Map<number, any>
      mercSlots.set(4, { id: 1, code: 'spr', bodyLoc: 4, stats: [] })
      const basePhys = computeEffectiveMercenaryStats(world, 'ENG')!

      // Weapon with poison + Helm socketed with Emerald (NEITHER carries persisted stat 326)
      mercSlots.set(4, {
        id: 1,
        code: 'spr',
        bodyLoc: 4,
        stats: [
          { statId: 57, value: 100 },
          { statId: 58, value: 100 },
          { statId: 59, value: 100 },
        ],
      })
      mercSlots.set(1, {
        id: 2,
        code: 'cap',
        bodyLoc: 1,
        stats: [],
        socketedChildren: [
          {
            id: 3,
            code: 'gsg',
            stats: [
              { statId: 57, value: 100 },
              { statId: 58, value: 100 },
              { statId: 59, value: 100 },
            ],
          },
        ],
      })
      const twoPoisonSources = computeEffectiveMercenaryStats(world, 'ENG')!
      // Rate = 100+100 = 200; avgLen = (100+100)/2 = 100 -> (200*100)>>8 = 78 (NOT un-averaged 156!)
      expect(twoPoisonSources.minDamage - basePhys.minDamage).toBe((200 * 100) >> 8)
    }

    // 3. B-I4: resetNpcGossipRotation clears initialized seed key & cursor state for a fresh game
    {
      const wp = new WorldPanelsHud()
      wp.ensureNpcGossipRotationForGame(0x12345678, 0)
      expect(wp._npcGossipCursor.size).toBeGreaterThan(0)
      expect((wp as any)._npcGossipSeedKey).toBe('305419896:0')
      wp.resetNpcGossipRotation()
      expect(wp._npcGossipCursor.size).toBe(0)
      expect((wp as any)._npcGossipSeedKey).toBeNull()
    }

    // 4. B-I5 + B-M1 + B-M2 + B-M3: UseItem state-3 hover suppressed, single sound 1 on close,
    //    trade grid cursor-held hover cleared, error modal hover updates on move, wait popup at (150, 130)
    {
      const { hudManager, hudModel } = createBatch1Harness({ expansion: true })
      const wp = hudManager.worldPanels
      const sounds: number[] = []
      wp.onPlayUiSound = (id) => sounds.push(id)
      hudManager.onPlayUiSound = (id) => sounds.push(id)
      ;(hudModel as any).uiSound = (id: number) => sounds.push(id)

      // B-I5: hover suppressed in state 3
      wp.activePanel = 'imbue'
      wp.questRewardItem = { id: '55', code: 'cap', name: 'Cap', invWidth: 2, invHeight: 2 } as any
      wp.itemAcceptWaiting = true
      wp.handleMouseMove(160, 150)
      expect(wp.hoveredQuestRewardItem).toBeNull()

      // B-M3: state-3 wait popup box anchored at x=150, y=130 (0x6FB4F853 -> center (300, 166), NOT top-center (400, 136))
      const waitFake = makeFakeCanvasCtx()
      const waitDrawTexts: Array<{ x: number; y: number }> = []
      wp.renderActiveLeftPanel(
        waitFake.ctx,
        'imbue',
        {
          getFontMeta: () => ({ lineHeight: 16 }),
          measureText: () => 40,
          drawText: vi.fn((_c: any, _t: string, x: number, y: number) => waitDrawTexts.push({ x, y })),
        } as any,
        { upgradeBgImg: { width: 119, height: 184 } as any, buySellBtnImg: { width: 640, height: 32 } as any },
      )
      expect(waitDrawTexts.some((t) => t.x === 150 + 150 && t.y === 130 + 36)).toBe(true)

      // B-I5: clicking UseItem [X] close (USE_ITEM_LAYOUT.buttons[1] = [177..209]x[224..256]) in state 1/2 plays UI sound 1 ONCE (no duplicate 1 or 4)
      wp.itemAcceptWaiting = false
      hudModel.openArtisanWindow('orifice', 42)
      wp.itemAcceptClickStampMs = -1000
      sounds.length = 0
      handleHudMouseDown(hudManager, 193, 240)
      handleHudMouseUp(hudManager, 193, 240, 0)
      expect(sounds).toEqual([1])

      // B-M1: trade grid hover clears when holding cursorItem (0x6FB445D0)
      wp.activePlayerInventory = hudManager.inventory
      wp.activePanel = 'trade'
      wp.trade = {
        panelOpen: true,
        selfItems: [{ id: 't1', code: 'cap', name: 'Cap', invWidth: 2, invHeight: 2, gridX: 0, gridY: 0 }],
        partnerItems: [],
      } as any
      hudManager.inventory.cursorItem = null
      wp.handleMouseMove(80 + 18 + 14, 60 + 252 + 14)
      expect(wp.hoveredTradeItem?.item.id).toBe('t1')
      hudManager.inventory.cursorItem = { id: 'c1', code: 'rin', name: 'Ring', invWidth: 1, invHeight: 1 } as any
      wp.handleMouseMove(80 + 18 + 14, 60 + 252 + 14)
      expect(wp.hoveredTradeItem).toBeNull()

      // B-M2: error modal hoveredContinue updates on pointer move (cy = 300-110 = 190 -> Continue band y = 256..284)
      wp.openNpcTransactionErrorModal('I cannot complete that request.')
      expect(wp.npcTransactionErrorModal?.hoveredContinue).toBe(false)
      handleHudMouseMove(hudManager, 400, 270)
      expect(wp.npcTransactionErrorModal?.hoveredContinue).toBe(true)
      handleHudMouseMove(hudManager, 100, 100)
      expect(wp.npcTransactionErrorModal?.hoveredContinue).toBe(false)
    }

    // 5. A-M2: Party Screen 1-line tooltip draws box at oy+42, h=15 and partyBtn centers at ox+218
    {
      const wp = new WorldPanelsHud()
      wp.lang = 'ENG'
      wp.partyMembers = [
        {
          playerId: 1,
          name: 'Hero',
          classId: 1,
          level: 10,
          areaId: 1,
          partyId: 0xffff,
          isLocal: true,
          relationship: 'none',
          hostile: false,
          squelch: false,
          loot: false,
        } as any,
        {
          playerId: 2,
          name: 'Ally',
          classId: 0,
          level: 10,
          areaId: 1,
          partyId: 0xffff,
          isLocal: false,
          relationship: 'none',
          hostile: false,
          squelch: false,
          loot: false,
        } as any,
      ]
      wp.hoveredPartyControl = { kind: 'partyBtn', member: wp.partyMembers[1], rowIndex: 0 } as any
      const fake = makeFakeCanvasCtx()
      const texts: Array<{ text: string; x: number; y: number }> = []
      const fakeFont = {
        measureText: (s: string) => s.length * 8,
        drawText: vi.fn((_c: any, text: string, x: number, y: number) => {
          texts.push({ text, x, y })
        }),
      } as any
      drawPartyPanelImpl.call(wp, fake.ctx, 80, 60, fakeFont, { partyBgImg: null, partyBtnImg: null } as any)
      expect(texts.some((t) => t.x === 80 + 218)).toBe(true)
      // 1-line Leave tooltip uses oy+42, h=15 (`0x6FB25220`)
      const fakeLeave = makeFakeCanvasCtx()
      wp.partyMembers[0] = { ...wp.partyMembers[0]!, partyId: 1, relationship: 'in_party' } as any
      wp.partyMembers[1] = { ...wp.partyMembers[1]!, partyId: 1, relationship: 'in_party' } as any
      wp.hoveredPartyControl = { kind: 'leave', member: wp.partyMembers[0] } as any
      drawPartyPanelImpl.call(wp, fakeLeave.ctx, 80, 60, fakeFont, { partyBgImg: null, partyBtnImg: null } as any)
      expect(fakeLeave.fillRects.some((r) => r.y === 60 + 42 && r.h === 15)).toBe(true)
    }
  })
})

describe('Wave C2b Gate 2 r3 Regression Suite: Modal Routing, Confirm Pricing, Widescreen RecipeScroll & Classic UI 0x23 (v1.13c)', () => {
  it('R2-B1 (0x6FAF7500/0x6FAFB420/0x6FB099E0): all 4 modals intercept clicks across 800x600 & 1280x720 without soft-lock and Escape closes them cleanly', () => {
    const { world, hudManager, sent } = createBatch1Harness({ expansion: true })
    const wp = hudManager.worldPanels
    ;(hudManager as any).viewportProfile = {
      ...hudManager.viewportProfile,
      width: 1280,
      height: 720,
      panelOffsetY: 60,
    }
    wp.viewportWidth = 1280
    wp.viewportHeight = 720

    // 1. npcTransactionErrorModal at 1280x720 with leftPanel='none' and npcMenu open: Continue dismisses modal WITHOUT closing npcMenu
    const akara = getTownNpcDescriptorByHcIdx(148)!
    wp.openNpcMenu(akara, 200, 220, 148)
    wp.openNpcTransactionErrorModal('I cannot complete that request.')
    expect(isPointInterceptedByHud(hudManager, 640, 326)).toBe(true)
    handleHudMouseDown(hudManager, 640, 326)
    expect(wp.npcTransactionErrorModal).toBeNull()
    expect(wp.npcMenu).not.toBeNull()
    wp.npcMenu = null

    // 2. npcConfirmDialog in 1280x720 center gap: clicking Yes confirms; clicking outside dismisses WITHOUT clearing vendorTradeState
    let buyConfirmed = false
    wp.vendorTradeState = 'buy'
    wp.openNpcConfirmDialog({
      type: 1,
      itemName: 'Minor Healing Potion',
      cost: 125,
      anchorX: 640,
      anchorY: 300,
      onConfirm: () => {
        buyConfirmed = true
      },
    })
    expect(isPointInterceptedByHud(hudManager, 640, 336)).toBe(true)
    handleHudMouseDown(hudManager, 640, 336)
    expect(buyConfirmed).toBe(true)
    expect(wp.npcConfirmDialog).toBeNull()

    wp.vendorTradeState = 'buy'
    wp.openNpcConfirmDialog({
      type: 1,
      itemName: 'Minor Healing Potion',
      cost: 125,
      anchorX: 200,
      anchorY: 200,
      onConfirm: () => {},
    })
    expect(isPointInterceptedByHud(hudManager, 640, 300)).toBe(true)
    handleHudMouseDown(hudManager, 640, 300)
    expect(wp.npcConfirmDialog).toBeNull()
    expect(wp.vendorTradeState).toBe('buy')

    // 3. replaceMercConfirmOpen (Type 5) on 800x600: clicking far outside at (50, 50) intercepts & dismisses cleanly
    ;(hudManager as any).viewportProfile = {
      ...hudManager.viewportProfile,
      width: 800,
      height: 600,
      panelOffsetY: 0,
    }
    wp.viewportWidth = 800
    wp.viewportHeight = 600
    hudManager.leftPanel = 'hire'
    wp.activePanel = 'hire'
    wp.replaceMercConfirmOpen = true
    expect(isPointInterceptedByHud(hudManager, 50, 50)).toBe(true)
    handleHudMouseDown(hudManager, 50, 50)
    expect(wp.replaceMercConfirmOpen).toBe(false)
    expect(hudManager.leftPanel).toBe('hire')
    hudManager.leftPanel = 'none'
    wp.activePanel = 'none'

    // 4. pendingTradeModal ('wait') at 1280x720: outside click at (640, 400) intercepts & cancels trade
    ;(hudManager as any).viewportProfile = {
      ...hudManager.viewportProfile,
      width: 1280,
      height: 720,
      panelOffsetY: 60,
    }
    wp.viewportWidth = 1280
    wp.viewportHeight = 720
    world.apply({ type: 'Trade', action: 0x00 } as any)
    hudManager.trade = { ...hudManager.trade, pendingModal: 'wait' }
    wp.trade = { ...wp.trade, pendingModal: 'wait' }
    sent.length = 0
    expect(isPointInterceptedByHud(hudManager, 640, 400)).toBe(true)
    handleHudMouseDown(hudManager, 640, 400)
    expect(wp.trade.pendingModal).toBeNull()
    expect(sent.some((c) => c.type === 'ClickButton' && (c.buttonId === ClickButtonId.TradeCancel || c.button === ClickButtonId.TradeCancel))).toBe(true)
    hudManager.trade = { ...hudManager.trade, pendingModal: null }

    // 5. Escape / closeAllPanels() clears npcConfirmDialog, replaceMercConfirmOpen, and npcTransactionErrorModal
    wp.openNpcConfirmDialog({ type: 1, itemName: 'Potion', cost: 50, onConfirm: () => {} })
    expect(hudManager.closeAllPanels()).toBe(true)
    expect(wp.npcConfirmDialog).toBeNull()

    wp.openNpcTransactionErrorModal('Error text')
    expect(hudManager.closeAllPanels()).toBe(true)
    expect(wp.npcTransactionErrorModal).toBeNull()

    wp.replaceMercConfirmOpen = true
    expect(hudManager.closeAllPanels()).toBe(true)
    expect(wp.replaceMercConfirmOpen).toBe(false)
  })

  it('R2-I1, R2-I2, R2-I3 & R2-M2: Buy buyCost/viewport anchor, undamaged Repair reject, 1280x720 RecipeScroll x=500 dismiss, Classic UI 0x23 & uniform NpcBuy clock', () => {
    // 1. R2-I1: Buy confirm reads buyCost (125) and anchors at viewport Y (193, not dock-local 133) on 1280x720;
    //    Repair confirm skips undamaged items (repairCost === undefined) per 0x6FAF5B40.
    {
      const { hudManager } = createBatch1Harness({ expansion: true })
      const wp = hudManager.worldPanels
      ;(hudManager as any).viewportProfile = {
        ...hudManager.viewportProfile,
        width: 1280,
        height: 720,
        panelOffsetY: 60,
      }
      wp.viewportWidth = 1280
      wp.viewportHeight = 720
      const charsi = getTownNpcDescriptorByHcIdx(154)!
      const potion = { id: '301', code: 'hp1', name: 'Minor Healing Potion', buyCost: 125, invWidth: 1, invHeight: 1 } as any
      const undamagedArmor = { id: '401', code: 'qui', name: 'Quilted Armor', invWidth: 2, invHeight: 3 } as any
      wp.setVendorShop({
        npcId: 154,
        descriptor: charsi,
        mode: 'trade',
        items: [{ storePage: 4, placement: { item: potion, col: 0, row: 0 } }],
      })
      wp.activeVendorTab = 'misc'
      wp.activePanel = 'vendor'
      hudManager.leftPanel = 'vendor'
      hudManager.rightPanel = 'inv'
      hudManager.inventory.visible = true
      hudManager.inventory.gridItems = [{ item: undamagedArmor, col: 0, row: 0 }]

      const docking = hudManager.getDockingLayout()
      const buyVpX = docking.leftDockX + 97 + 9
      const buyVpY = (docking.panelOffsetY ?? 60) + 126 + 7
      wp.vendorTradeState = 'buy'
      handleHudMouseDown(hudManager, buyVpX, buyVpY)
      expect(wp.npcConfirmDialog).toMatchObject({
        type: 1,
        itemName: 'Minor Healing Potion',
        cost: 125,
        anchorX: buyVpX,
        anchorY: buyVpY,
      })
      wp.dismissNpcConfirmDialogs()

      // Undamaged item (repairCost === undefined) MUST NOT open Repair confirm modal
      wp.vendorTradeState = 'repair'
      const repVpX = docking.rightDockX + 17 + 14
      const repVpY = (docking.panelOffsetY ?? 60) + 315 + 14
      handleHudMouseDown(hudManager, repVpX, repVpY)
      expect(wp.npcConfirmDialog).toBeNull()
    }

    // 2. R2-I2: Recipe Scroll (UI 0x25) on 1280x720 dismisses on LMB at x = 500 (400 < x <= 640)
    {
      const { hudManager } = createBatch1Harness({ expansion: true })
      ;(hudManager as any).viewportProfile = {
        ...hudManager.viewportProfile,
        width: 1280,
        height: 720,
        panelOffsetY: 60,
      }
      expect(hudManager.openRecipeScroll113c('Horadric Scroll', 0)).toBe(true)
      expect(isPointInterceptedByHud(hudManager, 500, 50)).toBe(true)
      handleHudMouseDown(hudManager, 500, 50)
      expect(hudManager.leftPanel).toBe('none')
      expect(hudManager.worldPanels.activePanel).toBe('none')
    }

    // 3. R2-I3: Classic (expansion=false) S2C 0x2A result === 5 unconditionally opens UI 0x23 (`portraitUiOpen113c === true`)
    {
      const { world, hudManager, hudModel } = createBatch1Harness({ expansion: false })
      hudManager.worldPanels.gameExpansion = false
      hudManager.portraitDisplayMode113c = 2
      hudManager.portraitUiOpen113c = false
      hudManager.helpOverlayOpen = false
      world.apply({ type: 'NpcTransaction', result: 5, flag: 0, itemId: 0, gold: 0 } as any)
      hudModel.syncFromWorld()
      expect(hudManager.portraitDisplayMode113c).toBe(0)
      expect(hudManager.portraitUiOpen113c).toBe(true)
      expect(hudManager.showPartyPortraits).toBe(true)
      expect(hudManager.helpOverlayOpen).toBe(false)
      expect(hudManager.worldPanels.hirelingTipPending).toBe(true)
    }

    // 4. R2-M2: Explicit-timestamp applyEvent(..., 500) + NpcBuy/NpcSell still uses monotonic clock matching pollNpcTransactionTimeout113c()
    {
      const { world } = createBatch1Harness({ expansion: true })
      const nowSpy = vi.spyOn(performance, 'now')
      nowSpy.mockReturnValue(250_000)
      world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 }, 500)
      world.noteOutgoingCommand({ type: 'NpcBuy', npcId: 154, itemId: 301, mode: 0, cost: 125 } as any)
      // Must NOT falsely expire against stale _clockMs=500 when performance.now()=250_000
      expect(world.pollNpcTransactionTimeout113c()).toBe('none')
      nowSpy.mockReturnValue(310_001)
      expect(world.pollNpcTransactionTimeout113c()).toBe('leave_game')
      nowSpy.mockRestore()
    }
  })
})
