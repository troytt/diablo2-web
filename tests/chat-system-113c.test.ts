import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_INPUT_MAX_CHARS,
  CHAT_OVERLAY_LINE_HEIGHT,
  CHAT_OVERLAY_MAX_ACTIVE_LINES,
  CHAT_OVERLAY_MAX_LINES_PER_MESSAGE,
  CHAT_OVERLAY_TTL_MS,
  LOBBY_CHAT_HISTORY_MAX_ENTRIES,
  LOBBY_CHAT_INPUT_MAX_CHARS,
  MESSAGE_LOG_MAX_ENTRIES,
  OVERHEAD_BUBBLE_BASELINE_OFFSET_Y,
  OVERHEAD_BUBBLE_MAX_WIDTH,
  overheadSpeechDurationFrames113c,
  overheadSpeechTtlMs113c,
  computeChatOverlayLayout113c,
  computeOverheadBubbleLayout113c,
  extractBncsReplyTarget113c,
  formatBncsChatEvent113c,
  formatBncsWhisperSender113c,
  formatChatPacket0x26,
  formatEventPacket0x5A,
  parseInGameChatInput,
  resolveChatTblIndex,
  resolveOverheadBubbleOverlap113c,
  resolveOverheadBubbleText113c,
  rewriteLobbyChatCommand113c,
  wrapChatText113c,
} from '../src/common/chat/chat-113c.ts'
import {
  appendIncomingLobbyChatMessage,
  createInitialFlowState,
} from '../src/client/frontend/flow-state.ts'
import { FrontendImeSink } from '../src/client/frontend/frontend-ime-sink.ts'
import { FrontendRenderer } from '../src/client/frontend/frontend-renderer.ts'
import {
  BncsOpcode,
  encodeBncsLeaveChat,
  encodeBncsNotifyJoin,
} from '../src/netproto/index.ts'
import { setLang } from '../src/client/i18n/lang.ts'
import { CommandMapper, ViewportCamera } from '../src/client/input/command-mapper.ts'
import { OnlineSession } from '../src/client/session/online-session.ts'
import { HudModel } from '../src/client/ui-model/hud-model.ts'
import { parseColoredText } from '../src/client/ui/font.ts'
import { HudManager } from '../src/client/ui/hud-manager.ts'
import { ClientWorld } from '../src/client/world/client-world.ts'
import { defaultTextCodec, resolveTextCodec } from '../src/netproto/core/text-codec.ts'

function createMockCanvasContext() {
  const fillRectCalls: Array<{ x: number; y: number; w: number; h: number; fillStyle: string }> = []
  const fillTextCalls: Array<{ text: string; x: number; y: number; fillStyle: string }> = []
  const ctx: any = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillRectCalls.push({ x, y, w, h, fillStyle: String(ctx.fillStyle) })
    }),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    fillText: vi.fn((text: string, x: number, y: number) => {
      fillTextCalls.push({ text, x, y, fillStyle: String(ctx.fillStyle) })
    }),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    drawImage: vi.fn(),
    putImageData: vi.fn(),
    createImageData: vi.fn((w: number, h: number) => ({
      width: w,
      height: h,
      data: new Uint8ClampedArray(w * h * 4),
    })),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    createRadialGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    setTransform: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
  }
  return { ctx, fillRectCalls, fillTextCalls }
}

function createMockCanvas(width = 800, height = 600) {
  const { ctx, fillRectCalls, fillTextCalls } = createMockCanvasContext()
  const canvas: any = {
    width,
    height,
    style: {},
    getContext: vi.fn(() => ctx),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  }
  return { canvas, ctx, fillRectCalls, fillTextCalls }
}

describe('Diablo II 1.13c In-Game Chat System (Issue #910)', () => {
  beforeEach(() => {
    setLang('en')
  })

  describe('R1. Top-Left Real-Time Chat & Event Message Stream Overlay (0x6fb2b730 / 0x6fb2d850)', () => {
    it('enforces 10,000 ms (0x2710) TTL on active top-left overlay while preserving Message Log', () => {
      expect(CHAT_OVERLAY_TTL_MS).toBe(10_000)
      const world = new ClientWorld()
      world.apply(
        {
          type: 'Chat',
          kind: 'say',
          from: 'Sorceress',
          text: 'Need TP please',
          color: 0,
        },
        1_000,
      )

      expect(world.activeChatOverlayEntries).toHaveLength(1)
      expect(world.activeChatOverlayEntries[0]?.text).toBe('Sorceress: Need TP please')
      expect(world.activeChatOverlayEntries[0]?.expireAtMs).toBe(11_000)
      expect(world.messageLogEntries).toHaveLength(1)

      // At 10,999 ms (just before 10s expiration), message is still active
      world.expireChatAndOverhead(10_999)
      expect(world.activeChatOverlayEntries).toHaveLength(1)

      // At 11,000 ms (10,000 ms elapsed), message is evicted from top-left overlay
      world.expireChatAndOverhead(11_000)
      expect(world.activeChatOverlayEntries).toHaveLength(0)
      // Still preserved in M Message Log
      expect(world.messageLogEntries).toHaveLength(1)
      expect(world.messageLogEntries[0]?.text).toBe('Sorceress: Need TP please')
    })

    it('word-wraps up to 6 lines per message and preserves inline color codes across wrapped lines', () => {
      expect(CHAT_OVERLAY_MAX_LINES_PER_MESSAGE).toBe(6)
      const measure = (s: string) => s.replace(/\xffc[0-9a-zA-Z:;/.+-]/g, '').length * 10
      const text =
        '\xffc2Green start word1 word2 word3 \xffc8orange continuation word4 word5 word6 word7 word8 word9 word10 word11 word12 word13 word14 word15'
      const wrapped = wrapChatText113c(text, measure, 120, 0)
      expect(wrapped.length).toBeGreaterThan(1)
      expect(wrapped.length).toBeLessThanOrEqual(6)
      // Continuation lines after \xffc8 carry the inline color prefix
      const hasCarriedOrange = wrapped.slice(1).some((l) => l.text.startsWith('\xffc8'))
      expect(hasCarriedOrange).toBe(true)
    })

    it('avoids top-left portraits (y=20 vs y=95) and shifts right when a left panel is open', () => {
      const baseLayout = computeChatOverlayLayout113c({
        screenWidth: 800,
        leftPanelOpen: false,
        rightPanelOpen: false,
        hasTopLeftPortraits: false,
      })
      expect(baseLayout).toMatchObject({
        startX: 15,
        startY: 20,
        maxWrapWidth: 730,
      })

      const portraitLayout = computeChatOverlayLayout113c({
        screenWidth: 800,
        leftPanelOpen: false,
        rightPanelOpen: false,
        hasTopLeftPortraits: true,
      })
      expect(portraitLayout).toMatchObject({
        startX: 15,
        startY: 95,
        maxWrapWidth: 730,
      })

      const leftOpenLayout = computeChatOverlayLayout113c({
        screenWidth: 800,
        leftPanelOpen: true,
        rightPanelOpen: false,
        hasTopLeftPortraits: false,
      })
      expect(leftOpenLayout).toMatchObject({
        startX: 415,
        startY: 20,
        maxWrapWidth: 300,
      })
    })

    it('caps rendered active overlay lines at 18 (0x12) with 15px line height and translucent black rect', () => {
      expect(CHAT_OVERLAY_MAX_ACTIVE_LINES).toBe(18)
      expect(CHAT_OVERLAY_LINE_HEIGHT).toBe(15)
      const { canvas, ctx, fillRectCalls, fillTextCalls } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)

      const messages = []
      for (let i = 1; i <= 25; i++) {
        messages.push({
          text: `Line ${i}`,
          color: 0,
          createdAtMs: 1000,
          expireAtMs: 11000,
        })
      }
      hud.chatOverlayMessages = messages
      hud.renderChatOverlay(ctx, 800, 2000)

      // Only the newest 18 lines (Line 8 .. Line 25) should be rendered
      const renderedTexts = fillTextCalls.map((c) => c.text)
      expect(renderedTexts).not.toContain('Line 7')
      expect(renderedTexts).toContain('Line 8')
      expect(renderedTexts).toContain('Line 25')
      expect(fillRectCalls.filter((r) => r.fillStyle === 'rgba(0, 0, 0, 0.65)')).toHaveLength(18)
    })

    it('glides the remaining lines up when the top line expires instead of jumping a line', () => {
      const { canvas, ctx, fillRectCalls } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)
      const line = (text: string, expireAtMs: number) => ({ text, color: 0, createdAtMs: 1000, expireAtMs })
      hud.chatOverlayMessages = [line('Old', 2010), line('Newer', 9000)]
      const newerTopAt = (nowMs: number) => {
        fillRectCalls.length = 0
        hud.renderChatOverlay(ctx, 800, nowMs)
        return fillRectCalls.filter((r) => r.fillStyle === 'rgba(0, 0, 0, 0.65)').at(-1)!.y
      }
      const before = newerTopAt(2000)
      const [justExpired, midGlide, settled] = [2016, 2066, 2400].map(newerTopAt)
      expect(justExpired).toBe(before)
      expect(midGlide).toBeLessThan(before)
      expect(midGlide).toBeGreaterThan(settled)
      expect(settled).toBe(before - CHAT_OVERLAY_LINE_HEIGHT)
    })
  })

  describe('R2. Unit Overhead Speech Bubble (!text Overhead Speech, 0x6fb2b470 / 0x6fb2dc00 / 0x6fb2af20)', () => {
    it('sets unit.overheadText with 10s TTL on S2C 0x26 (chatType=0x05) without polluting chat overlay or message log', () => {
      // D2Common.dll #10454 (0x6FD682A1..0x6FD682D5): lifetime = min(len, 0xFE) * 8 + 0x7D draw frames,
      // not a flat 10 s ("Follow me!" is 10 bytes -> 205 frames; 40 ms nominal frame -> 8200 ms).
      expect(overheadSpeechDurationFrames113c(10)).toBe(205)
      expect(overheadSpeechTtlMs113c(10)).toBe(8_200)
      const world = new ClientWorld()
      world.apply({
        type: 'UnitAssign',
        unit: {
          unitType: 'player',
          id: 1,
          classId: 1,
          name: 'Sorceress',
          x: 5000,
          y: 5000,
        },
        isSelf: true,
      })

      // S2C 0x26 with chatType = 0x05 (overhead speech)
      world.apply(
        {
          type: 'Chat',
          kind: 'overhead',
          eventType: 0x05,
          unit: { unitType: 0, id: 1 },
          from: 'Sorceress',
          text: 'Follow me!',
          color: 0,
        },
        2_000,
      )

      const selfUnit = world.getUnit('player', 1)
      expect(selfUnit?.overheadText).toBe('Follow me!')
      expect(selfUnit?.overheadExpireMs).toBe(10_200)
      // Must NOT push to top-left chat stream or message log
      expect(world.activeChatOverlayEntries).toHaveLength(0)
      expect(world.messageLogEntries).toHaveLength(0)

      // Expires after 10,000 ms
      world.expireChatAndOverhead(12_000)
      expect(selfUnit?.overheadText).toBeUndefined()
    })

    it('clears unit overhead speech on S2C 0x76 (UnitOverhead clear) or empty overhead string', () => {
      const world = new ClientWorld()
      world.apply({
        type: 'UnitAssign',
        unit: {
          unitType: 'player',
          id: 1,
          classId: 1,
          name: 'Sorceress',
          x: 5000,
          y: 5000,
        },
        isSelf: true,
      })
      world.noteOutgoingCommand({ type: 'OverheadChat', text: 'Help!' }, 1_000)
      expect(world.getUnit('player', 1)?.overheadText).toBe('Help!')

      world.apply({ type: 'UnitHoverTextClear', rawUnitType: 0, id: 1 }, 1_500)
      expect(world.getUnit('player', 1)?.overheadText).toBeUndefined()
    })

    it('wraps overhead bubbles at 180px (0xB4) and resolves overlapping rectangles via bounded 2D search (0x6fb2af20)', () => {
      expect(OVERHEAD_BUBBLE_MAX_WIDTH).toBe(180)
      const measure = (s: string) => s.length * 8
      const layout = computeOverheadBubbleLayout113c('Hello Sanctuary', 400, 300, measure, 0)
      expect(layout).not.toBeNull()
      expect(layout!.rect.w).toBe(15 * 8 + 20)
      expect(layout!.rect.h).toBe(1 * 15 + 6)
      // D2Client.dll 0x6FB2CABC..0x6FB2CACB: y = unitY - 50 - n*15 - 3 = unitY - 53 - n*15.
      expect(layout!.rect.y).toBe(300 - 50 - 15 - 3)

      // D2Client.dll 0x6FB2AF20..0x6FB2B0A0: on collision, searches dx=50..350 (step 50),
      // dy=35..245 (step 35) with sign table [1, 1, -1, 1, 1, -1, -1, -1] and 400x280 test rect.
      const r1 = resolveOverheadBubbleOverlap113c(layout!.rect, [])!
      const r2 = resolveOverheadBubbleOverlap113c(layout!.rect, [r1])!
      expect(r2.x).toBe(r1.x + 50)
      expect(r2.y).toBe(r1.y + 35)
      expect(r2.x + r2.w <= r1.x || r1.x + r1.w <= r2.x || r2.y + r2.h <= r1.y || r1.y + r1.h <= r2.y).toBe(true)
    })

    it('resolves Shrine/Object overhead .tbl string indices (D2Game.dll 0x6fc8da80 3683+Code & D2Client.dll 0x6fb2daa0) and renders text inside the bubble rect (Issue #995)', () => {
      // Skill Shrine (Code = 12 -> 3683 + 12 = 3695) & Mana Recharge Shrine (Code = 13 -> 3683 + 13 = 3696)
      expect(resolveOverheadBubbleText113c('3695', 'object', 'ENG')).toBe(
        'You feel more skillful.',
      )
      expect(resolveOverheadBubbleText113c('3695', 'object', 'CHI')).toBe(
        '你覺得技能變強了。',
      )
      expect(resolveOverheadBubbleText113c('3696', 'object', 'ENG')).toBe(
        'Your spiritual force recovers quickly.',
      )
      expect(resolveOverheadBubbleText113c('3696', 'object', 'CHI')).toBe(
        '你的精神力量快速的回復。',
      )
      // All 23 Shrine codes (0..22 -> 3683..3705) must resolve to non-numeric localized strings
      for (let code = 0; code <= 22; code++) {
        const strId = String(3683 + code)
        const en = resolveOverheadBubbleText113c(strId, 'object', 'ENG')
        const zh = resolveOverheadBubbleText113c(strId, 'object', 'CHI')
        expect(en.length).toBeGreaterThan(0)
        expect(en).not.toBe(strId)
        expect(zh.length).toBeGreaterThan(0)
        expect(zh).not.toBe(strId)
      }
      // Player !text with numeric content stays literal (0x6fb2dc00)
      expect(resolveOverheadBubbleText113c('3695', 'player', 'ENG')).toBe('3695')

      // Verify renderOverheadSpeechBubbles draws localized text with alphabetic baseline inside the box
      const { canvas, ctx, fillRectCalls, fillTextCalls } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)
      hud.lang = 'CHI'
      hud.overheadSpeechBubbles = [
        {
          unitType: 'object',
          unitId: 42,
          unitKey: 'object:42',
          text: '3695',
          color: 0,
          screenX: 400,
          screenY: 300,
        },
      ]
      hud.renderOverheadSpeechBubbles(ctx, 1_000)

      expect(fillRectCalls).toHaveLength(1)
      expect(fillTextCalls).toHaveLength(1)
      const box = fillRectCalls[0]!
      const drawnText = fillTextCalls[0]!
      // D2Client.dll 0x6FB2B28B..0x6FB2B2DD: bg rect is (x, y+4)..(x+w, y+h-1), baseline y + 18 (= box.y - 4 + 18).
      expect(drawnText.text).toBe('你覺得技能變強了。')
      expect(drawnText.y).toBe(box.y - 4 + OVERHEAD_BUBBLE_BASELINE_OFFSET_Y)
      // 13px font16 glyph [drawnText.y - 13, drawnText.y] must sit strictly inside [box.y, box.y + box.h]
      expect(drawnText.y - 13).toBeGreaterThanOrEqual(box.y)
      expect(drawnText.y).toBeLessThanOrEqual(box.y + box.h)
      expect(ctx.strokeRect).not.toHaveBeenCalled()
    })
  })

  describe('R3. 1.13c In-Game Chat Input Bar & Command Parser', () => {
    it('parses !overhead, %whisper, /w, /whisper, /msg, /r, /reply, /clear, /fps, and /players N', () => {
      expect(CHAT_INPUT_MAX_CHARS).toBe(255)
      expect(parseInGameChatInput('!Selling Shako')).toEqual({
        kind: 'overhead',
        text: 'Selling Shako',
      })
      // D2Client.dll prefix table 0x6FB9285C: the whisper shorthand prefix string (0x6FB84E38) is "@".
      expect(parseInGameChatInput('%DeckardCain Stay awhile').kind).toBe('say')
      expect(parseInGameChatInput('@DeckardCain Stay awhile')).toEqual({
        kind: 'whisper',
        target: 'DeckardCain',
        text: 'Stay awhile',
      })
      expect(parseInGameChatInput('/w Akara Need potions')).toEqual({
        kind: 'whisper',
        target: 'Akara',
        text: 'Need potions',
        // D2Client.dll 0x6FB20652: the command literal is kept for the "%s %s %s" Battle.net forward.
        command: '/w',
      })
      expect(parseInGameChatInput('/whisper Charsi Imbue ready')).toEqual({
        kind: 'whisper',
        target: 'Charsi',
        text: 'Imbue ready',
        // D2Client.dll 0x6FB20652: the command literal is kept for the "%s %s %s" Battle.net forward.
        command: '/whisper',
      })
      expect(parseInGameChatInput('/msg Tyrael Open portal')).toEqual({
        kind: 'whisper',
        target: 'Tyrael',
        text: 'Open portal',
        // D2Client.dll 0x6FB20652: the command literal is kept for the "%s %s %s" Battle.net forward.
        command: '/msg',
      })
      expect(parseInGameChatInput('/r On my way!', 'Tyrael')).toEqual({
        kind: 'whisper',
        target: 'Tyrael',
        text: 'On my way!',
        command: '/w',
        isReply: true,
      })
      expect(parseInGameChatInput('/r Back soon', 'Tenyi-Sctp*ace4499')).toEqual({
        kind: 'whisper',
        target: '*ace4499',
        text: 'Back soon',
        command: '/w',
        isReply: true,
      })
      expect(parseInGameChatInput('/reply Be right there', 'Akara')).toEqual({
        kind: 'whisper',
        target: 'Akara',
        text: 'Be right there',
        command: '/w',
        isReply: true,
      })
      expect(parseInGameChatInput('/r No target yet', null)).toEqual({
        kind: 'local_error',
        errorKey: 'noReplyTarget',
      })
      expect(parseInGameChatInput('/clear')).toEqual({ kind: 'local_clear' })
      expect(parseInGameChatInput('/fps')).toEqual({ kind: 'local_fps', mode: 'compact' })
      expect(parseInGameChatInput('/players 8')).toEqual({
        kind: 'local_players',
        count: 8,
        valid: true,
      })
    })

    it('executes submitChatInput and ArrowUp/ArrowDown history navigation on OnlineSession', () => {
      const { canvas } = createMockCanvas(800, 600)
      const hudManager = new HudManager(canvas)
      const session = new OnlineSession({ hudManager })
      session.handleServerEvent({
        type: 'UnitAssign',
        unit: {
          unitType: 'player',
          id: 1,
          classId: 1,
          name: 'Sorceress',
          x: 5000,
          y: 5000,
        },
        isSelf: true,
      })

      // 1. !overhead sets local overhead bubble and dispatches OverheadChat
      session.submitChatInput('!Tp up', 1_000)
      expect(session.world.getUnit('player', 1)?.overheadText).toBe('Tp up')
      expect(session.getSentCommands().at(-1)).toEqual({
        type: 'OverheadChat',
        text: 'Tp up',
      })

      // 2. /w target msg dispatches whisper and sets lastWhisperTarget.
      // D2Client.dll 0x6FB2060A..0x6FB20684: the in-game C2S 0x15 whisper is sent only when the name is
      // in the game roster (roster+0x66, case-insensitive compare at 0x6FB2062B); otherwise the line is
      // forwarded to Battle.net as "<command> <name> <message>" (0x6FB20641..0x6FB20671).
      session.submitChatInput('/w Stranger hello there', 1_500)
      expect(session.getSentBncsChatCommands().at(-1)).toBe('/w Stranger hello there')
      expect(session.getSentCommands().at(-1)).toEqual({ type: 'OverheadChat', text: 'Tp up' })
      session.handleServerEvent({
        type: 'Party',
        kind: 'roster',
        unitId: 2,
        charName: 'Paladin',
        charClass: 3,
        charLevel: 30,
        areaId: 1,
      } as any)
      session.submitChatInput('/w paladin Baal run next', 2_000)
      expect(session.getSentCommands().at(-1)).toEqual({ type: 'Chat', text: 'Baal run next', whisperTo: 'paladin' })
      session.submitChatInput('/w Paladin Baal run next', 2_000)
      expect(session.world.lastWhisperTarget).toBe('Paladin')
      expect(session.getSentCommands().at(-1)).toEqual({
        type: 'Chat',
        text: 'Baal run next',
        whisperTo: 'Paladin',
      })

      // 3. /r msg replies to lastWhisperTarget
      session.submitChatInput('/r Ready!', 3_000)
      expect(session.getSentCommands().at(-1)).toEqual({
        type: 'Chat',
        text: 'Ready!',
        whisperTo: 'Paladin',
      })

      // 4. /fps toggles hudManager.showFps
      expect(hudManager.showFps).toBe(false)
      session.submitChatInput('/fps', 4_000)
      expect(hudManager.showFps).toBe(true)

      // 5. /players 8 sends a single C2S 0x15 chat packet (`D2Client.dll 0x6FB20A94..0x6FB20B75`);
      // the server echoes S2C 0x26 `players set to 8` back instead of double-emitting locally.
      session.submitChatInput('/players 8', 5_000)
      expect(session.world.activeChatOverlayEntries.some((m) => m.text === 'players set to 8')).toBe(
        false,
      )
      expect(session.getSentCommands()).toContainEqual({ type: 'Chat', text: 'players set to 8' })
      session.handleServerEvent({
        type: 'Chat',
        kind: 'system',
        eventType: 0x04,
        text: 'players set to 8',
        color: 0,
      } as any)
      expect(session.world.activeChatOverlayEntries.some((m) => m.text === 'players set to 8')).toBe(
        true,
      )

      // 6. /clear clears active overlay but keeps messageLogEntries
      session.submitChatInput('/clear', 6_000)
      expect(session.world.activeChatOverlayEntries).toHaveLength(0)
      expect(session.world.messageLogEntries.length).toBeGreaterThan(0)

      // 7. Input history navigation
      expect(session.navigateChatInputHistory('up')).toBe('/clear')
      expect(session.navigateChatInputHistory('up')).toBe('/players 8')
      expect(session.navigateChatInputHistory('down')).toBe('/clear')
    })

    it('routes /ann (/announce) and BNCS slash commands to BNCS SID_CHATCOMMAND (0x0E) without leaking to D2GS 0x15 (Issue #38)', () => {
      // 1. parseInGameChatInput parses /ann <msg> and /announce <msg> as bncs_command
      expect(parseInGameChatInput('/ann Server maintenance in 5m')).toEqual({
        kind: 'bncs_command',
        command: '/ann Server maintenance in 5m',
        isAnnounce: true,
      })
      expect(parseInGameChatInput('/announce Season reset tonight')).toEqual({
        kind: 'bncs_command',
        command: '/announce Season reset tonight',
        isAnnounce: true,
      })
      // Empty /ann or /announce returns local_error announceUsage
      expect(parseInGameChatInput('/ann')).toEqual({
        kind: 'local_error',
        errorKey: 'announceUsage',
      })
      expect(parseInGameChatInput('/announce   ')).toEqual({
        kind: 'local_error',
        errorKey: 'announceUsage',
      })
      // Other Battle.net slash commands (/whoami, /f l, /time) also route to bncs_command
      expect(parseInGameChatInput('/whoami')).toEqual({
        kind: 'bncs_command',
        command: '/whoami',
      })

      // 2. OnlineSession.submitChatInput sends /ann via BNCS (sendBncsChatCommand) and NEVER via D2GS 0x15
      const { canvas } = createMockCanvas(800, 600)
      const hudManager = new HudManager(canvas)
      const session = new OnlineSession({ hudManager })

      const d2gsBefore = session.getSentCommands().length
      expect(session.submitChatInput('/ann Global boss event starting!', 1_000)).toBe(true)
      expect(session.getSentCommands()).toHaveLength(d2gsBefore)
      expect(session.getSentBncsChatCommands()).toEqual(['/ann Global boss event starting!'])

      // Empty /ann prints red usage message locally without sending any packet
      expect(session.submitChatInput('/ann', 2_000)).toBe(false)
      expect(
        session.world.activeChatOverlayEntries.some(
          (e) => e.text === 'Usage: /ann <message>' && e.color === 1,
        ),
      ).toBe(true)
    })

    it('renders incoming BNCS SID_CHATEVENT (0x0F) broadcast/info/whisper and D2GS 0x26 chatType=0x04 system announcements in gold (Issue #38)', () => {
      const { canvas } = createMockCanvas(800, 600)
      const hudManager = new HudManager(canvas)
      const session = new OnlineSession({ hudManager })
      const receivedChatEntries: any[] = []
      session.onChatMessage((entry) => receivedChatEntries.push(entry))

      // 1. BNCS SID_CHATEVENT EID_BROADCAST (0x06) from /ann
      const broadcastEntry = session.handleBncsChatEvent(
        {
          kind: 'broadcast',
          eventId: 0x06,
          username: 'Admin',
          text: 'Announcement from Admin: Server restart in 10 minutes',
        },
        3_000,
      )
      expect(broadcastEntry).not.toBeNull()
      expect(broadcastEntry?.kind).toBe('system')
      expect(broadcastEntry?.color).toBe(4)
      expect(broadcastEntry?.text).toBe('Announcement from Admin: Server restart in 10 minutes')
      expect(session.world.activeChatOverlayEntries.at(-1)?.text).toBe(
        'Announcement from Admin: Server restart in 10 minutes',
      )
      expect(session.world.activeChatOverlayEntries.at(-1)?.color).toBe(4)
      expect(receivedChatEntries.at(-1)?.text).toBe(
        'Announcement from Admin: Server restart in 10 minutes',
      )

      // 2. BNCS SID_CHATEVENT EID_BROADCAST (0x06) with raw text and sender username
      const rawBroadcast = formatBncsChatEvent113c({
        kind: 'broadcast',
        eventId: 0x06,
        username: 'Moderator',
        text: 'Uber Diablo event active',
      })
      expect(rawBroadcast?.text).toBe('<Moderator> Uber Diablo event active')
      expect(rawBroadcast?.color).toBe(4)

      // 3. D2GS S2C 0x26 chatType=0x04 system message (0x6fb2f7ea)
      const sys0x26 = formatChatPacket0x26(
        { chatType: 0x04, senderName: 'Server', message: 'World Event Active' },
        'ENG',
      )
      expect(sys0x26.kind).toBe('system')
      expect(sys0x26.text).toBe('World Event Active')
      expect(sys0x26.color).toBe(4)

      // 4. BNCS SID_CHATEVENT /f m or /w with Storm.dll CP1252-widened GBK mojibake ("ÄãÊÇ£¿" -> "你是？")
      const unmojibakeWhisper = formatBncsChatEvent113c(
        {
          kind: 'whisper',
          eventId: 0x04,
          username: 'Tenyi-Sctp*ace4499',
          text: 'ÄãÊÇ£¿',
        },
        'CHI',
      )
      expect(unmojibakeWhisper?.rawMessage).toBe('你是？')
      expect(unmojibakeWhisper?.text).toContain('Tenyi-Sctp (*ace4499)')
      expect(unmojibakeWhisper?.text).toContain('你是？')

      // 5. BNCS SID_CHATEVENT EID_CHANNEL (0x07) updates channel name and formats join confirmation
      const chEvt = formatBncsChatEvent113c(
        { kind: 'channel', eventId: 0x07, username: 'Player', text: 'Diablo II' },
        'ENG',
      )
      expect(chEvt?.channelName).toBe('Diablo II')
      expect(chEvt?.text).toContain('Diablo II')
    })

    it('sets D2GS C2S 0x15/0x14 pkt[2] locale=0x09 (LNG_CHI) for Chinese GBK chat and encodes BNCS SID_CHATCOMMAND (0x0E) as UTF-8', async () => {
      const {
        encodeC2sChat,
        encodeC2sOverheadChat,
        D2GS_CHAT_LOCALE_CHI,
        D2GS_CHAT_LOCALE_ENG,
        encodeBncsChatCommand,
        decodeBncsS2cPacket,
        BncsOpcode,
        BncsFramer,
        encodeBncsFrame,
        ByteWriter,
      } = await import('../src/netproto/index.ts')

      // Pure ASCII keeps pkt[2] = 0x00 (LNG_ENG)
      const asciiSay = encodeC2sChat('hello world')
      expect(asciiSay[2]).toBe(D2GS_CHAT_LOCALE_ENG)
      const asciiOverhead = encodeC2sOverheadChat('hello')
      expect(asciiOverhead[2]).toBe(D2GS_CHAT_LOCALE_ENG)

      // Non-ASCII GBK sets pkt[2] = 0x09 (LNG_CHI, D2Client.dll 0x6fb20b34 -> 0x6fb2b4f0 MultiByteToWideChar)
      const zhSay = encodeC2sChat('你是？')
      expect(zhSay[2]).toBe(D2GS_CHAT_LOCALE_CHI)
      expect( Array.from(zhSay.slice(3, 9)) ).toEqual([0xc4, 0xe3, 0xca, 0xc7, 0xa3, 0xbf])
      const zhOverhead = encodeC2sOverheadChat('你是？')
      expect(zhOverhead[2]).toBe(D2GS_CHAT_LOCALE_CHI)

      // BNCS SID_CHATCOMMAND (0x0E) encodes Chinese text as UTF-8 for D2Lang!Unicode::utf8ToUnicode (0x6fc08cd0)
      const bncsCmd = encodeBncsChatCommand('/f m 你是？')
      // Header (4B) + "/f m " (5B) + "你是？" in UTF-8 (9B: E4 BD A0 E6 98 AF EF BC 9F) + NUL (1B) = 19B
      expect(bncsCmd.byteLength).toBe(19)
      expect(Array.from(bncsCmd.slice(9, 18))).toEqual([
        0xe4, 0xbd, 0xa0, 0xe6, 0x98, 0xaf, 0xef, 0xbc, 0x9f,
      ])

      // Verify round-trip decoding of SID_CHATEVENT (0x0F) carrying Storm.dll double-encoded UTF-8 bytes
      const w = new ByteWriter(64)
      w.u32(0x05) // EID_TALK
      w.u32(0)
      w.u32(20)
      w.u32(0)
      w.u32(0)
      w.u32(0)
      w.cstring('Tenyi-Sctp*ace4499')
      w.bytes(new Uint8Array([0xc3, 0x84, 0xc3, 0xa3, 0xc3, 0x8a, 0xc3, 0x87, 0xc2, 0xa3, 0xc2, 0xbf, 0x00]))
      const rawPkt = new BncsFramer().push(encodeBncsFrame(BncsOpcode.SID_CHATEVENT, w.toUint8Array()))[0]!
      const decoded = decodeBncsS2cPacket(rawPkt)
      expect(decoded.type).toBe('SID_CHATEVENT')
      if (decoded.type === 'SID_CHATEVENT') {
        expect(decoded.event.username).toBe('Tenyi-Sctp*ace4499')
        expect(decoded.event.text).toBe('你是？')
      }
    })
  })

  describe('R4. S2C 0x26 & S2C 0x5A Multilingual TBL Formatting & Squelch/Ignore Filtering', () => {
    it('formats S2C 0x26 (0x01 say, 0x02 whisper from, 0x06 whisper to) in ENG and CHI', () => {
      const sayEn = formatChatPacket0x26(
        { chatType: 0x01, charName: 'Amazon', text: 'Hello', color: 0 },
        'ENG',
      )
      expect(sayEn.text).toBe('Amazon: Hello')

      const sayZh = formatChatPacket0x26(
        { chatType: 0x01, charName: 'Amazon', text: 'Hello', color: 0 },
        'CHI',
      )
      expect(sayZh.text).toBe('Amazon：Hello')

      const whisperFromEn = formatChatPacket0x26(
        { chatType: 0x02, charName: 'Necro', accountName: 'bnet_nec', text: 'Trade?', color: 2 },
        'ENG',
      )
      expect(whisperFromEn.text).toBe('Necro (bnet_nec) whispers: Trade?')

      const whisperFromZh = formatChatPacket0x26(
        { chatType: 0x02, charName: 'Necro', accountName: 'bnet_nec', text: 'Trade?', color: 2 },
        'CHI',
      )
      expect(whisperFromZh.text).toBe('Necro (bnet_nec)耳語：Trade?')

      const whisperToEn = formatChatPacket0x26(
        { chatType: 0x06, charName: 'Barb', text: 'Sure', color: 2 },
        'ENG',
      )
      // D2Client.dll 0x6FB2F8DD..0x6FB2F8F4: the formatted TBL 0x0E4A line goes through 0x6FB6E760, which
      // removes every colour escape, and is then shown in colour 2 whatever pkt[8] holds.
      expect(whisperToEn.text).toBe('You whispered to Barb: Sure')
      expect(whisperToEn.color).toBe(2)

      const whisperToZh = formatChatPacket0x26(
        { chatType: 0x06, charName: 'Barb', text: 'Sure', color: 2 },
        'CHI',
      )
      expect(whisperToZh.text).toBe('你的耳語對像是Barb：Sure')
    })

    it('formats S2C 0x5A event messages (0x00..0x12) using authentic .tbl strings in ENG and CHI', () => {
      expect(
        formatEventPacket0x5A({ eventType: 0x02, color: 4, arg: 0, name1: 'Paladin', name2: 'pal_acc' }, 'ENG').text,
      ).toContain('Paladin')
      expect(
        formatEventPacket0x5A({ eventType: 0x02, color: 4, arg: 0, name1: 'Paladin', name2: 'pal_acc' }, 'CHI').text,
      ).toContain('暗黑破壞神')

      expect(
        formatEventPacket0x5A({ eventType: 0x11, color: 4, arg: 42, name1: '', name2: '' }, 'ENG').text,
      ).toBe('42 Stones of Jordan Sold to Merchants')
      expect(
        formatEventPacket0x5A({ eventType: 0x12, color: 4, arg: 0, name1: '', name2: '' }, 'ENG').text,
      ).toBe('Diablo Walks the Earth')
    })

    it('filters incoming chat, overhead speech, and whispers when sender is squelched or ignored', () => {
      const world = new ClientWorld()
      world.apply({
        type: 'Party',
        kind: 'roster',
        playerId: 2,
        charName: 'Spammer',
        charClass: 4,
        charLevel: 10,
        partyId: 0xffff,
      })

      // Squelch Spammer
      world.setPlayerSquelched(2, true)
      expect(world.isPlayerSquelched('Spammer')).toBe(true)

      // Normal chat (0x01), whisper (0x02), and overhead (0x05) from Spammer are dropped
      world.apply({ type: 'Chat', kind: 'say', unit: { unitType: 0, id: 2 }, from: 'Spammer', text: 'Buy gold' })
      world.apply({ type: 'Chat', kind: 'whisper', unit: { unitType: 0, id: 2 }, from: 'Spammer', text: 'PM spam' })
      world.apply({ type: 'Chat', kind: 'overhead', unit: { unitType: 0, id: 2 }, from: 'Spammer', text: 'Overhead spam' })
      expect(world.activeChatOverlayEntries).toHaveLength(0)
      expect(world.messageLogEntries).toHaveLength(0)

      // Unsquelch but Ignore Spammer: normal chat allowed, whisper dropped
      world.setPlayerSquelched(2, false)
      world.setPlayerIgnored(2, true)
      world.apply({ type: 'Chat', kind: 'whisper', unit: { unitType: 0, id: 2 }, from: 'Spammer', text: 'Blocked whisper' })
      expect(world.activeChatOverlayEntries).toHaveLength(0)

      world.apply({ type: 'Chat', kind: 'say', unit: { unitType: 0, id: 2 }, from: 'Spammer', text: 'Allowed public chat' })
      expect(world.activeChatOverlayEntries).toHaveLength(1)
    })
  })

  describe('R5. M Key Message Log Panel (0x6fb2c770 MSG_OpenMessageLog)', () => {
    it('toggles leftPanel="msg" on M key in CommandMapper and HudManager and mini-panel msg button', () => {
      const { canvas } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)
      const world = new ClientWorld()
      const hudModel = new HudModel({ world, hudManager: hud })

      expect(hud.leftPanel).toBe('none')
      hud.handleKeyDown('m')
      expect(hud.leftPanel).toBe('msg')
      expect(hudModel.getSnapshot().panels.msg).toBe(true)
      expect(hudModel.getSnapshot().panels.messageLog).toBe(true)

      hud.handleKeyDown('m')
      expect(hud.leftPanel).toBe('none')

      // Also verify CommandMapper 'M' hotkey
      const mapper = new CommandMapper({
        world,
        camera: new ViewportCamera(800, 600),
        hudManager: hud,
        hudModel,
      })
      mapper.handleKeyDown({ key: 'M' })
      expect(hud.leftPanel).toBe('msg')
    })

    it('persists up to 128 entries (0x80) in Message Log and supports Clear Messages and Close buttons', () => {
      expect(MESSAGE_LOG_MAX_ENTRIES).toBe(128)
      const { canvas, fillTextCalls } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)
      const world = new ClientWorld()
      const hudModel = new HudModel({ world, hudManager: hud })
      hud.onClearMessages = () => world.clearMessageLog()

      for (let i = 1; i <= 140; i++) {
        world.apply(
          {
            type: 'Chat',
            kind: 'say',
            from: 'Hero',
            text: `Msg #${i}`,
            color: 0,
          },
          i * 100,
        )
      }

      // Capped at 128 entries (Msg #13 .. Msg #140)
      expect(world.messageLogEntries).toHaveLength(128)
      expect(world.messageLogEntries[0]?.text).toBe('Hero: Msg #13')
      expect(world.messageLogEntries[127]?.text).toBe('Hero: Msg #140')

      // Open Message Log panel and render
      hud.toggleLeftPanel('msg')
      hudModel.syncFromWorld()
      hud.render()

      const renderedTitle = resolveChatTblIndex(0x0fc3, 'ENG') || 'Message Log'
      expect(fillTextCalls.some((c) => c.text.includes(renderedTitle))).toBe(true)

      // Clear Messages callback empties messageLogEntries and activeChatOverlayEntries
      hud.onClearMessages?.()
      expect(world.messageLogEntries).toHaveLength(0)
      expect(world.activeChatOverlayEntries).toHaveLength(0)
    })

    it('renders 0x6fb2c770 MSG_OpenMessageLog without duplicate fillText draws and closes on Close (0x1030) click', () => {
      const { canvas, fillTextCalls, fillRectCalls } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)
      hud.setLang('ENG')
      const world = new ClientWorld()
      const hudModel = new HudModel({ world, hudManager: hud })

      world.apply(
        {
          type: 'Chat',
          kind: 'say',
          from: 'Deckard',
          text: 'ÿc4Stay awhile and listen',
          color: 4,
        },
        1000,
      )

      hud.toggleLeftPanel('msg')
      hudModel.syncFromWorld()
      fillTextCalls.length = 0
      fillRectCalls.length = 0
      hud.render(1000)

      // Outer stone box background fill at [5+1, 30, 800-20-2, 600-130-2]
      expect(
        fillRectCalls.some(
          (r) => r.x === 6 && r.y === 30 && r.w === 778 && r.h === 468,
        ),
      ).toBe(true)

      // Message text is drawn exactly ONCE (no duplicate fillTextSafe shadow) and strips ÿc4
      const msgDraws = fillTextCalls.filter((c) => c.text.includes('Stay awhile and listen'))
      expect(msgDraws).toHaveLength(1)
      expect(msgDraws[0]!.text).not.toContain('ÿc')

      // Clicking "Close" (0x1030) at (400, 600 - 114 = 486) closes the Message Log
      hud.handleClick(395, 486, 0)
      expect(hud.leftPanel).toBe('none')
    })

    it('renders 0x6fb20140 CHAT_DrawChatInputBox & 0x6fb1ef20 CHAT_DrawCursor with 500ms/100ms blinking _ cursor and no Say: prefix', () => {
      const { canvas, fillTextCalls, fillRectCalls } = createMockCanvas(800, 600)
      const hud = new HudManager(canvas)
      hud.setLang('ENG')
      hud.chatInputOpen = true
      hud.chatInputText = 'Hello PD2'

      fillTextCalls.length = 0
      fillRectCalls.length = 0
      // nowMs = 100 -> 100 % 600 < 500 -> '_' cursor visible
      hud.render(100)

      // 0x6fb2025b: D2GFX_DrawFilledRect(127, 600 - 103 = 497, 800 - 128 = 672, 600 - 56 = 544) -> w = 545, h = 47
      expect(
        fillRectCalls.some(
          (r) => r.x === 127 && r.y === 497 && r.w === 545 && r.h === 47,
        ),
      ).toBe(true)

      // Typed text drawn at (131, 600 - 88 = 512) without any "Say:" prefix
      expect(fillTextCalls.some((c) => c.text === 'Hello PD2' && c.x === 131 && c.y === 512)).toBe(
        true,
      )
      expect(fillTextCalls.some((c) => c.text.includes('Say:'))).toBe(false)
      expect(fillTextCalls.some((c) => c.text === '_' && c.y === 512 && c.x > 131)).toBe(true)

      // nowMs = 550 -> 550 % 600 >= 500 -> '_' cursor hidden during 100ms blink-off window
      fillTextCalls.length = 0
      hud.render(550)
      expect(fillTextCalls.some((c) => c.text === '_')).toBe(false)
    })

    it('decodes raw 0xFF 0x63 (ÿcX) color escapes in D2GS/BNCS packets without U+FFFD replacement corruption', () => {
      // Raw bytes for: ÿc8[D2GS] - No commercial purpose is allowed!ÿc4
      const rawAsciiWithColor = new Uint8Array([
        0xff, 0x63, 0x38,
        ...new TextEncoder().encode('[D2GS] - No commercial purpose is allowed!'),
        0xff, 0x63, 0x34,
      ])
      const decodedGbk = defaultTextCodec.decode(rawAsciiWithColor)
      const decodedUtf8 = resolveTextCodec('utf-8').decode(rawAsciiWithColor)
      expect(decodedGbk).toBe('\xffc8[D2GS] - No commercial purpose is allowed!\xffc4')
      expect(decodedUtf8).toBe('\xffc8[D2GS] - No commercial purpose is allowed!\xffc4')
      expect(decodedGbk).not.toContain('\ufffd')

      const spans = parseColoredText(decodedGbk, 'red')
      expect(spans).toEqual([
        { text: '[D2GS] - No commercial purpose is allowed!', color: 'orange' },
      ])

      // Also verify Chinese GBK + raw 0xFF color codes round-trip cleanly
      const gbkColored = defaultTextCodec.encode('\xffc9欢迎来到暗黑破坏神2\xffc1')
      expect(gbkColored[0]).toBe(0xff)
      expect(gbkColored[1]).toBe(0x63)
      expect(gbkColored[2]).toBe(0x39)
      expect(defaultTextCodec.decode(gbkColored)).toBe('\xffc9欢迎来到暗黑破坏神2\xffc1')
    })

    it('persists /players N across consecutive games within the same session and resets on new session (Issue #1407)', async () => {
      const { canvas } = createMockCanvas(800, 600)
      const hudManager = new HudManager(canvas)
      const session = new OnlineSession({ hudManager })

      // Initial state before any /players command: null
      expect(session.persistedPlayersCount).toBeNull()

      // Enter Game 1
      session.handleServerEvent({
        type: 'LoadAct',
        act: 0,
        mapSeed: 0x11112222,
        areaId: 1,
        objectSeed: 0,
      })
      session.handleServerEvent({
        type: 'UnitAssign',
        unit: { unitType: 'player', id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000 },
        isSelf: true,
      })
      // No /players command auto-sent in Game 1
      expect(session.getSentCommands().some((c) => c.type === 'Chat' && c.text.startsWith('/players'))).toBe(
        false,
      )

      // Set /players 8 in Game 1
      expect(session.submitChatInput('/players 8', 1_000)).toBe(true)
      expect(session.persistedPlayersCount).toBe(8)
      expect(session.getSentCommands().at(-1)).toEqual({ type: 'Chat', text: 'players set to 8' })

      // D2Client 0x6fb20a83: out-of-range counts are clamped to 1..8, never rejected
      expect(session.submitChatInput('/players 0', 1_500)).toBe(true)
      expect(session.persistedPlayersCount).toBe(1)
      expect(session.submitChatInput('/players 9', 1_600)).toBe(true)
      expect(session.persistedPlayersCount).toBe(8)

      // Leave Game 1 and enter Game 2 in the same session
      await session.leaveGame()
      expect(session.persistedPlayersCount).toBe(8)

      const cmdsBeforeGame2 = session.getSentCommands().length
      const shownBeforeGame2 = session.world.activeChatOverlayEntries.filter(
        (m) => m.kind === 'system' && m.text === 'players set to 8',
      ).length
      session.handleServerEvent({
        type: 'LoadAct',
        act: 0,
        mapSeed: 0x33334444,
        areaId: 1,
        objectSeed: 0,
      })
      // Game 2 automatically applies /players 8
      expect(session.getSentCommands().slice(cmdsBeforeGame2)).toEqual([
        { type: 'Chat', text: 'players set to 8' },
      ])
      // leaveGame() resets the world (clearActiveGameWorldState, ba1a7a51), so the Game 1 chat overlay is gone and
      // Game 2 shows the persisted line exactly once (same as Game 3 below).
      expect(shownBeforeGame2).toBe(0)
      expect(
        session.world.activeChatOverlayEntries.filter((m) => m.kind === 'system' && m.text === 'players set to 8'),
      ).toHaveLength(1)

      // Subsequent init events in the same Game 2 do not re-send /players 8
      session.handleServerEvent({
        type: 'UnitAssign',
        unit: { unitType: 'player', id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000 },
        isSelf: true,
      })
      expect(session.getSentCommands().slice(cmdsBeforeGame2)).toEqual([
        { type: 'Chat', text: 'players set to 8' },
      ])
      expect(
        session.world.activeChatOverlayEntries.filter((m) => m.kind === 'system' && m.text === 'players set to 8'),
      ).toHaveLength(1)

      // Change to "/players 3" in Game 2, then leave and enter Game 3
      expect(session.submitChatInput('/players 3', 2_000)).toBe(true)
      expect(session.persistedPlayersCount).toBe(3)
      await session.leaveGame()

      const cmdsBeforeGame3 = session.getSentCommands().length
      session.handleServerEvent({
        type: 'LoadAct',
        act: 0,
        mapSeed: 0x55556666,
        areaId: 1,
        objectSeed: 0,
      })
      expect(session.getSentCommands().slice(cmdsBeforeGame3)).toEqual([
        { type: 'Chat', text: 'players set to 3' },
      ])
      expect(
        session.world.activeChatOverlayEntries.some((m) => m.text === 'players set to 3'),
      ).toBe(true)

      // A brand-new OnlineSession (fresh page load) resets to null
      const freshSession = new OnlineSession()
      expect(freshSession.persistedPlayersCount).toBeNull()
    })
  })
})

describe('#1567 /players per D2Client 0x6fb20a4b', () => {
  it('prefix match + atoi + clamp 1..8, bare "players N" is ordinary chat', async () => {
    const { parseInGameChatInput, playersSetChatText113c } = await import('../src/common/chat/chat-113c.ts')
    const count = (t: string) => (parseInGameChatInput(t) as { count: number }).count
    expect(count('/players 5')).toBe(5)
    expect(count('/players')).toBe(1)
    expect(count('/players 0')).toBe(1)
    expect(count('/players 12')).toBe(8)
    expect(count('/players3')).toBe(3)
    expect(count('/players set 5')).toBe(1)
    expect(parseInGameChatInput('players 3')).toEqual({ kind: 'say', text: 'players 3' })
    expect(playersSetChatText113c(4)).toBe('players set to 4')
  })
})

describe('#1568 /nopickup (D2Client 0x6fb20aaa / 0x6FBCC2F0)', () => {
  it('parses as a local toggle that sends nothing and flips ClientWorld.noPickup', async () => {
    const { parseInGameChatInput } = await import('../src/common/chat/chat-113c.ts')
    expect(parseInGameChatInput('/nopickup')).toEqual({ kind: 'local_nopickup' })
    const { canvas } = createMockCanvas(800, 600)
    const session = new OnlineSession({ hudManager: new HudManager(canvas) })
    const before = session.getSentCommands().length
    expect(session.world.noPickup).toBe(false)
    expect(session.submitChatInput('/nopickup', 1_000)).toBe(true)
    expect(session.world.noPickup).toBe(true)
    expect(session.getSentCommands().length).toBe(before)
    session.submitChatInput('/nopickup', 2_000)
    expect(session.world.noPickup).toBe(false)
  })
})

describe('#1570 local usage lines (D2Client 0x6fb2059e / 0x6fb20786)', () => {
  it('whisper commands without name/message print the literal-specific usage line', async () => {
    const { parseInGameChatInput } = await import('../src/common/chat/chat-113c.ts')
    expect(parseInGameChatInput('/w bob')).toEqual({
      kind: 'local_usage',
      text: '<BattleNet>: Correct usage is: /w (name) (message)',
    })
    expect(parseInGameChatInput('/whisper')).toEqual({
      kind: 'local_usage',
      text: '<BattleNet>: Correct usage is: /whisper (name) (message)',
    })
  })

  it('/help and /? forward without arguments and print usage with arguments', async () => {
    const { parseInGameChatInput } = await import('../src/common/chat/chat-113c.ts')
    expect(parseInGameChatInput('/help')).toEqual({ kind: 'bncs_command', command: '/help' })
    expect(parseInGameChatInput('/? x')).toEqual({ kind: 'local_usage', text: '<BattleNet>: Correct usage is: /?' })
  })
})

describe('/players gameType gate (D2Client 0x6FB20A4B..0x6FB20AA7)', () => {
  it('allows 0/1/6/8 (and undefined) and rejects 2/3/4/5/7/9', async () => {
    const {
      extractPlayersCommandCount,
      isLocalPlayersAllowed113c,
      parseInGameChatInput,
    } = await import('../src/common/chat/chat-113c.ts')

    for (const gt of [undefined, 0, 1, 6, 8] as const) {
      expect(isLocalPlayersAllowed113c(gt)).toBe(true)
      expect(parseInGameChatInput('/players 5', null, gt)).toEqual({
        kind: 'local_players',
        count: 5,
        valid: true,
      })
      expect(extractPlayersCommandCount('/players 5', gt)).toBe(5)
    }

    for (const gt of [2, 3, 4, 5, 7, 9] as const) {
      expect(isLocalPlayersAllowed113c(gt)).toBe(false)
      expect(extractPlayersCommandCount('/players 5', gt)).toBeNull()
    }
    expect(parseInGameChatInput('/players 5', null, 3)).toEqual({
      kind: 'bncs_command',
      command: '/players 5',
    })
  })

  it('does not latch persistedPlayersCount or auto-send on gameType 3, while applying on gameType 0', () => {
    const { canvas } = createMockCanvas(800, 600)
    const session = new OnlineSession({ hudManager: new HudManager(canvas) })
    session.world.gameType = 3

    // Direct dispatchCommand('/players 8') does not latch on gameType 3.
    expect(session.dispatchCommand({ type: 'Chat', text: '/players 8' }, 1_000)).toBe(true)
    expect(session.persistedPlayersCount).toBeNull()

    // Incoming S2C 0x26 system line still renders, but does not latch on gameType 3.
    session.handleServerEvent({
      type: 'Chat',
      kind: 'system',
      eventType: 0x04,
      text: 'players set to 8',
      color: 0,
    } as any)
    expect(
      session.world.activeChatOverlayEntries.some(
        (m) => m.kind === 'system' && m.text === 'players set to 8',
      ),
    ).toBe(true)
    expect(session.persistedPlayersCount).toBeNull()

    // Dormant persistedPlayersCount is not auto-sent on LoadAct when gameType === 3.
    session.persistedPlayersCount = 8
    session.appliedPersistedPlayersForGame = false
    const sentBeforeRealmInit = session.getSentCommands().length
    session.handleServerEvent({
      type: 'LoadAct',
      act: 0,
      mapSeed: 0x11112222,
      areaId: 1,
      objectSeed: 0,
    })
    expect(session.getSentCommands().slice(sentBeforeRealmInit)).toEqual([])
    expect(session.appliedPersistedPlayersForGame).toBe(false)

    // Switching back to gameType 0 applies the dormant count on LoadAct.
    session.world.gameType = 0
    const sentBeforeSpInit = session.getSentCommands().length
    session.handleServerEvent({
      type: 'LoadAct',
      act: 0,
      mapSeed: 0x33334444,
      areaId: 1,
      objectSeed: 0,
    })
    expect(session.getSentCommands().slice(sentBeforeSpInit)).toEqual([
      { type: 'Chat', text: 'players set to 8' },
    ])
    expect(session.appliedPersistedPlayersForGame).toBe(true)
    session.destroy()
  })

  it('tracks incoming in-game BNCS whispers for /r, rewrites /r in lobby, encodes SID_LEAVECHAT/SID_NOTIFYJOIN, and wires lobby chat buttons', async () => {
    expect(extractBncsReplyTarget113c('FriendHero*acct2')).toBe('*acct2')
    expect(formatBncsWhisperSender113c('FriendHero*acct2')).toBe('FriendHero (*acct2)')
    expect(LOBBY_CHAT_INPUT_MAX_CHARS).toBe(200)
    expect(LOBBY_CHAT_HISTORY_MAX_ENTRIES).toBe(10)
    expect(rewriteLobbyChatCommand113c('/r', '*acct2')).toEqual({
      kind: 'local_error',
      text: 'Correct usage is: /r (message)',
      color: 1,
    })
    expect(rewriteLobbyChatCommand113c('/r', null, 'ENG')).toEqual({
      kind: 'local_error',
      text: 'Nobody to reply to!',
      color: 1,
    })
    expect(rewriteLobbyChatCommand113c('/r hello', null, 'ENG')).toEqual({
      kind: 'local_error',
      text: 'Nobody to reply to!',
      color: 1,
    })
    expect(rewriteLobbyChatCommand113c('/r on my way', 'FriendHero*acct2')).toEqual({
      kind: 'send',
      text: '/w *acct2 on my way',
      whisperTarget: '*acct2',
    })

    const leavePkt = encodeBncsLeaveChat()
    expect([...leavePkt]).toEqual([0xff, BncsOpcode.SID_LEAVECHAT, 0x04, 0x00])
    const notifyPkt = encodeBncsNotifyJoin('d2-test1', 'pw123')
    expect(notifyPkt[0]).toBe(0xff)
    expect(notifyPkt[1]).toBe(BncsOpcode.SID_NOTIFYJOIN)
    expect([...notifyPkt.subarray(4, 12)]).toEqual([0x50, 0x58, 0x32, 0x44, 0x0d, 0x00, 0x00, 0x00])

    const sentBncs: string[] = []
    let enteredChat = 0
    const joinedChannels: Array<{ channel: string; flags?: number | undefined }> = []
    const mockFlow: any = {
      state: 'realm_ready',
      async selectCharacter() {},
      async enterChat() {
        enteredChat += 1
      },
      async joinChannel(channel: string, flags?: number) {
        joinedChannels.push({ channel, flags })
      },
      async leaveChat() {},
      async notifyJoin() {},
      async sendChat(text: string) {
        sentBncs.push(text)
      },
      onState: () => () => {},
      onSessionLost: () => () => {},
      onChatEvent: () => () => {},
      async close() {},
    }
    const { canvas } = createMockCanvas(800, 600)
    const hudManager = new HudManager(canvas)
    const session = new OnlineSession({ hudManager })
    ;(session as any).flow = mockFlow

    await session.selectCharacter('SorcMain')
    expect(enteredChat).toBe(1)
    expect(joinedChannels).toEqual([{ channel: 'Diablo II', flags: 0x05 }])

    // Simulate receiving an in-game BNCS whisper (phaseValue === 'ingame' takes formatInGameBncsChatEvent113c path)
    ;(session as any).phaseValue = 'ingame'
    session.handleBncsChatEvent({
      kind: 'whisper',
      eventId: 0x04,
      username: 'FriendChar*acct2',
      text: 'baal run?',
    })
    expect(session.world.lastWhisperTarget).toBe('*acct2')
    session.submitChatInput('/r coming now!', 4_000)
    expect(sentBncs.at(-1)).toBe('/w *acct2 coming now!')

    // Return to lobby and ensure /r still works without being wiped by world.reset()
    ;(session as any).phaseValue = 'lobby'
    await session.sendLobbyChat('/r in lobby now')
    expect(sentBncs.at(-1)).toBe('/w *acct2 in lobby now')

    // Lobby chat buffer holds >14 lines and updates channelName on EID_CHANNEL
    const flowState = createInitialFlowState()
    flowState.stage = 'bnet_lobby'
    appendIncomingLobbyChatMessage(
      flowState,
      { kind: 'system', source: 'bncs', text: 'Joining channel: Trade', color: 4, channelName: 'Trade' },
      { inGameView: false, sessionPhase: 'lobby' },
    )
    expect(flowState.channelName).toBe('Trade')
    for (let i = 0; i < 20; i++) {
      appendIncomingLobbyChatMessage(
        flowState,
        { kind: 'system', source: 'bncs', text: '---', color: 4 },
        { inGameView: false, sessionPhase: 'lobby' },
      )
    }
    expect(flowState.chatMessages.length).toBe(21)

    // Lobby buttons wired
    const sentFromUi: string[] = []
    const renderer = new FrontendRenderer(canvas, flowState)
    ;(renderer as any).manifest = {
      strings: {
        lobby: {
          send: 'SEND',
          whisper: 'WHISPER',
          help: 'HELP',
          squelch: 'SQUELCH',
          unsquelch: 'UNSQUELCH',
          emote: 'EMOTE',
          create: 'CREATE',
          join: 'JOIN',
          channel: 'CHANNEL',
          ladder: 'LADDER',
          quit: 'QUIT',
        },
        byId: { '5103': 'CANCEL', '5126': 'CREATE GAME' },
      },
    }
    renderer.setAsyncHandlers({
      onSendChat: async (_st, text) => {
        sentFromUi.push(text)
      },
    })
    const btn = (id: string) => renderer.getActiveButtons().find((b) => b.id === id)!
    btn('lobby_help').onClick()
    expect(sentFromUi.at(-1)).toBe('/help')
    flowState.chatInput = '*acct2 hello'
    btn('lobby_whisper').onClick()
    expect(sentFromUi.at(-1)).toBe('/w *acct2 hello')
    flowState.chatInput = '*spam'
    btn('lobby_squelch').onClick()
    expect(sentFromUi.at(-1)).toBe('/squelch *spam')
    flowState.chatInput = '*spam'
    btn('lobby_unsquelch').onClick()
    expect(sentFromUi.at(-1)).toBe('/unsquelch *spam')
    flowState.chatInput = 'salutes'
    btn('lobby_emote').onClick()
    expect(sentFromUi.at(-1)).toBe('/me salutes')

    session.destroy()
  })

  describe('1.13c Lobby & In-Game Chat Parity Fixes', () => {
    it('normalizes /squelch, /unsquelch, /ignore, /unignore targets and preserves 255-char in-game BNCS limit vs 200-char lobby limit', () => {
      expect(rewriteLobbyChatCommand113c('/squelch Spammer*bad1')).toEqual({
        kind: 'send',
        text: '/squelch *bad1',
      })
      expect(rewriteLobbyChatCommand113c('/unsquelch Spammer*bad1')).toEqual({
        kind: 'send',
        text: '/unsquelch *bad1',
      })
      expect(rewriteLobbyChatCommand113c('/ignore Spammer*bad1')).toEqual({
        kind: 'send',
        text: '/ignore *bad1',
      })
      expect(rewriteLobbyChatCommand113c('/unignore *bad1')).toEqual({
        kind: 'send',
        text: '/unignore *bad1',
      })
      expect(rewriteLobbyChatCommand113c('/squelch PlainName')).toEqual({
        kind: 'send',
        text: '/squelch PlainName',
      })
      const longLobby = `/w *acct2 ${'a'.repeat(240)}`
      const rewritten = rewriteLobbyChatCommand113c(longLobby)
      expect(rewritten.kind === 'send' && rewritten.text.length).toBe(200)

      const { canvas } = createMockCanvas(800, 600)
      const session = new OnlineSession({ hudManager: new HudManager(canvas) })
      const longInGame = `/ann ${'b'.repeat(300)}`
      expect(session.sendBncsChatCommand(longInGame)).toBe(true)
      expect(session.getSentBncsChatCommands().at(-1)?.length).toBe(255)
      session.destroy()
    })

    it('formats BNCS channel join, channel errors, and emote events per D2Multi.dll strings', () => {
      expect(
        formatBncsChatEvent113c({ kind: 'channel', eventId: 0x07, text: 'Trade' }, 'ENG'),
      ).toMatchObject({
        text: 'You have joined channel: Trade',
        color: 5,
        channelName: 'Trade',
      })
      expect(
        formatBncsChatEvent113c({ kind: 'channel', eventId: 0x07, text: 'Trade' }, 'CHI'),
      ).toMatchObject({
        text: '你已加入頻道：Trade',
        color: 5,
        channelName: 'Trade',
      })
      expect(
        formatBncsChatEvent113c({ kind: 'channelFull', eventId: 0x0d, text: 'Trade' }, 'ENG'),
      ).toMatchObject({
        text: 'The channel "Trade" is full. If you are having problems using Battle.net commands, please click the Help button.',
        color: 1,
      })
      expect(
        formatBncsChatEvent113c({ kind: 'channelRestricted', eventId: 0x0f, text: 'Op Mod' }, 'ENG'),
      ).toMatchObject({
        text: 'The channel "Op Mod" is restricted. If you are having problems using Battle.net commands, please click the Help button.',
        color: 1,
      })
      expect(
        formatBncsChatEvent113c({ kind: 'channelDoesNotExist', eventId: 0x0e, text: 'Ghost' }, 'ENG'),
      ).toMatchObject({
        text: 'The channel "Ghost" does not exist.',
        color: 1,
      })
      expect(
        formatBncsChatEvent113c(
          { kind: 'emote', eventId: 0x17, username: 'Cain', text: 'waves' },
          'ENG',
        ),
      ).toMatchObject({
        text: '*Cain waves*',
        color: 5,
      })
    })

    it('blocks squelched/ignored CharName*AccountName BNCS whispers from hijacking /r (lobby & in-game) and keeps emitting past the 128-entry chatLog cap', async () => {
      const { canvas } = createMockCanvas(800, 600)
      const session = new OnlineSession({ hudManager: new HudManager(canvas) })
      const received: string[] = []
      session.onChatMessage((entry) => received.push(entry.rawText ?? entry.text))

      expect(
        session.handleBncsChatEvent({
          kind: 'whisper',
          eventId: 0x04,
          username: 'Friend*ok1',
          text: 'hello friend',
        }),
      ).not.toBeNull()
      expect(session.world.lastWhisperTarget).toBe('*ok1')

      session.handleServerEvent({
        type: 'Party',
        kind: 'roster',
        unitId: 9,
        charName: 'Spammer',
        charClass: 1,
        charLevel: 10,
        areaId: 1,
      } as any)
      session.world.setPlayerSquelched(9, true)

      // Lobby path: dropped without overwriting /r
      expect(
        session.handleBncsChatEvent({
          kind: 'whisper',
          eventId: 0x04,
          username: 'Spammer*bad1',
          text: 'buy gold',
        }),
      ).toBeNull()
      expect(session.world.lastWhisperTarget).toBe('*ok1')
      expect(received).not.toContain('buy gold')

      // In-game path: also dropped without overwriting /r
      ;(session as any).phaseValue = 'ingame'
      expect(
        session.handleBncsChatEvent({
          kind: 'whisper',
          eventId: 0x04,
          username: 'Spammer*bad1',
          text: 'buy gold ingame',
        }),
      ).toBeNull()
      expect(session.world.lastWhisperTarget).toBe('*ok1')

      // Non-squelched in-game whisper still updates /r
      session.handleBncsChatEvent({
        kind: 'whisper',
        eventId: 0x04,
        username: 'Ally*ok1b',
        text: 'tp up',
      })
      expect(session.world.lastWhisperTarget).toBe('*ok1b')
      ;(session as any).phaseValue = 'lobby'

      // Fill chatLog past the 128-entry cap and confirm BNCS (lobby & in-game) and D2GS listeners still fire
      for (let i = 0; i < 140; i++) {
        session.world.addSystemChatMessage(`filler-${i}`, 0)
      }
      expect(session.world.chatLog.length).toBe(MESSAGE_LOG_MAX_ENTRIES)

      const afterCapBncs = session.handleBncsChatEvent({
        kind: 'whisper',
        eventId: 0x04,
        username: 'Friend*ok2',
        text: 'after cap bncs',
      })
      expect(afterCapBncs).not.toBeNull()
      expect(session.world.lastWhisperTarget).toBe('*ok2')
      expect(received.at(-1)).toBe('after cap bncs')

      ;(session as any).phaseValue = 'ingame'
      session.handleBncsChatEvent({
        kind: 'info',
        eventId: 0x12,
        username: '',
        text: 'after cap ingame info',
      })
      expect(received.at(-1)).toContain('after cap ingame info')
      ;(session as any).phaseValue = 'lobby'

      session.world.lastWhisperTarget = null
      ;(session as any).lastIncomingWhisperTargetValue = null
      ;(session as any).lastOutgoingWhisperTargetValue = null
      await session.sendLobbyChat('/r hi')
      expect(received.at(-1)).toBe('Nobody to reply to!')

      session.handleServerEvent({
        type: 'Chat',
        kind: 'say',
        from: 'Paladin',
        text: 'after cap d2gs',
        eventType: 0x01,
        color: 0,
      })
      expect(received.at(-1)).toBe('after cap d2gs')

      let leaveChatCalls = 0
      ;(session as any).flow = {
        async leaveChat() {
          leaveChatCalls += 1
        },
      }
      session.leaveLobbyChat()
      expect(leaveChatCalls).toBe(1)

      session.destroy()
    })

    it('keeps IME focus on lobby_whisper click, preserves partial /w target, keeps focus on Enter, cycles 10-entry Tab command history, and triggers onLeaveLobby', () => {
      const flowState = createInitialFlowState()
      flowState.stage = 'bnet_lobby'
      const { canvas } = createMockCanvas(800, 600)
      const listeners: Record<string, Array<(e: any) => void>> = {}
      const inputEl: any = {
        type: 'text',
        inputMode: 'text',
        value: '',
        maxLength: 200,
        style: {},
        dataset: {},
        setAttribute() {},
        addEventListener(evt: string, fn: (e: any) => void) {
          ;(listeners[evt] ??= []).push(fn)
        },
        removeEventListener() {},
        focus() {
          this.focused = true
        },
        blur() {
          this.focused = false
        },
        focused: false,
        setSelectionRange() {},
        remove() {},
      }
      const container: any = { appendChild() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) }
      const renderer = new FrontendRenderer(canvas, flowState)
      ;(renderer as any).canvas = {
        ...canvas,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      }
      ;(renderer as any).manifest = {
        strings: {
          lobby: {
            send: 'SEND',
            whisper: 'WHISPER',
            help: 'HELP',
            squelch: 'SQUELCH',
            unsquelch: 'UNSQUELCH',
            emote: 'EMOTE',
            create: 'CREATE',
            join: 'JOIN',
            channel: 'CHANNEL',
            ladder: 'LADDER',
            quit: 'QUIT',
          },
          byId: { '5103': 'CANCEL', '5126': 'CREATE GAME' },
        },
      }
      const sink = new FrontendImeSink({
        renderer,
        container,
        canvas: (renderer as any).canvas,
        inputElement: inputEl,
      })

      const sent: string[] = []
      let leftLobby = 0
      renderer.setAsyncHandlers({
        onSendChat: async (_st, text) => {
          sent.push(text)
        },
        onLeaveLobby: () => {
          leftLobby += 1
        },
      })

      const whisperBtn = renderer.getActiveButtons().find((b) => b.id === 'lobby_whisper')!
      const wx = whisperBtn.x + 10
      const wy = whisperBtn.y + 10
      renderer.handleMouseDown(wx, wy)
      renderer.handleMouseUp(wx, wy)
      expect(flowState.chatInput).toBe('/w ')
      expect(inputEl.value).toBe('/w ')
      expect(inputEl.focused).toBe(true)

      flowState.chatInput = '/w *acct2'
      renderer.handleMouseDown(wx, wy)
      renderer.handleMouseUp(wx, wy)
      expect(flowState.chatInput).toBe('/w *acct2 ')
      expect(inputEl.focused).toBe(true)

      flowState.chatInput = 'plain hello'
      renderer.handleKeyDown({ key: 'Enter', preventDefault() {} } as KeyboardEvent)
      expect(sent.at(-1)).toBe('plain hello')
      expect(flowState.chatInput).toBe('')
      expect(inputEl.focused).toBe(true)

      for (let i = 1; i <= 12; i++) {
        flowState.chatInput = `/w *u${i} msg${i}`
        renderer.handleKeyDown({ key: 'Enter', preventDefault() {} } as KeyboardEvent)
      }
      expect(inputEl.focused).toBe(true)

      renderer.handleKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {} } as KeyboardEvent)
      expect(flowState.chatInput).toBe('/w *u12 msg12')
      expect(inputEl.value).toBe('/w *u12 msg12')
      for (let i = 0; i < 9; i++) {
        renderer.handleKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {} } as KeyboardEvent)
      }
      expect(flowState.chatInput).toBe('/w *u3 msg3')
      renderer.handleKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {} } as KeyboardEvent)
      expect(flowState.chatInput).toBe('/w *u12 msg12')

      renderer.handleKeyDown({ key: 'Tab', shiftKey: true, preventDefault() {} } as KeyboardEvent)
      expect(flowState.activeInput).toBe('maxPlayers')

      const quitBtn = renderer.getActiveButtons().find((b) => b.id === 'lobby_tab_quit')!
      renderer.handleMouseDown(quitBtn.x + 10, quitBtn.y + 10)
      renderer.handleMouseUp(quitBtn.x + 10, quitBtn.y + 10)
      expect(flowState.stage).toBe('char_select')
      expect(leftLobby).toBe(1)

      sink.dispose()
    })
  })
})
