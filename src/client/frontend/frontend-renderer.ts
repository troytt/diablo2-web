/**
 * Diablo II v1.13c Authentic Front-End & Battle.net 800x600 Canvas Renderer coordinator.
 *
 * Manages lifecycle, asset loading, on-demand frame gating, and delegates bitmap font rendering,
 * widgets, dialogs, stage buttons, screen renderers, and input handling to companion modules.
 */

import {
  CAMPFIRE_CLASS_ORDER,
  HERO_TOKENS,
  getCampfireSlotHitBox,
} from './flow/campfire-layout.ts'
import {
  CANONICAL_FRONTEND_STRINGS_CHI,
  isChiFrontendActive,
  resolveStringByTblId,
} from './flow/localization.ts'
import type {
  ActiveInputField,
  BnetFlowState,
  DisconnectErrorScreenState,
} from './flow/types.ts'
import {
  drawBitmapText,
  drawWrappedBitmapText,
  measureBitmapText,
  measureBitmapTextPartial113c,
  measureBitmapTextRaw113c,
  measureBitmapTextRawN113c,
  wrapText,
} from './frontend-bitmap-font.ts'
import {
  CAMPFIRE_OVERLAY_SPECS,
  END_GAME_CLASSIC_UI_IMAGES_113C,
  FRONTEND_COLOR_INDICES,
  PRIMARY_FRONTEND_FONT_ATLASES,
  PRIMARY_FRONTEND_UI_IMAGES,
  STATIC_UI_IMAGES,
  TICK_ANIMATED_STAGES,
  hasClassicEndgameManifestAssets,
  shouldRenderMenuFrame,
} from './frontend-constants.ts'
import type {
  FrontendAsyncHandlers,
  FrontendColorIndex,
  FrontendFontName,
  FrontendManifest,
  FrontendRendererContext,
  MenuFrameDirtySignal,
  UiButtonDef,
} from './frontend-context.ts'
import {
  getActiveConfirmDialog,
  isSinglePlayerDifficultyDialogOpen,
  renderConfirmDialog,
  renderSinglePlayerDifficultyDialog,
} from './frontend-dialogs.ts'
import {
  eventToCanvasCoords,
  getFieldValue,
  handleKeyDown,
  handleMouseDown,
  handleMouseMove,
  handleMouseUp,
  handleWheel,
  setFieldValue,
} from './frontend-input.ts'
import { getActiveButtons } from './frontend-stage-buttons.ts'
import {
  renderBnetCreateAccount,
  renderBnetLogin,
  renderBnetPleaseRead,
  renderBnetTermsOfUse,
  renderMainMenu,
  renderPopupModal,
} from './screens/auth-screens.ts'
import { renderCharCreate, renderCharSelect } from './screens/character-screens.ts'
import {
  renderBnetLobby,
  renderDisconnectError,
  renderDoorLoading,
  renderEndGame,
} from './screens/lobby-screens.ts'
import { SharedAssetPool } from '../multibox/shared-asset-pool.ts'
import { CursorController } from '../ui/cursor.ts'
import { withD2rHdSheetDrawImage } from '../ui/d2r-hd-sheet.ts'
import { getGlobalD2rUiAssetsService } from '../ui/d2r-ui-service.ts'
import type { FontAtlasMeta } from '../ui/font.ts'
import { syncCrispBackingStore } from '../view/crisp-scale.ts'

export {
  CAMPFIRE_OVERLAY_SPECS,
  DISCONNECT_ERROR_SINGLE_LINE_MARGIN_113C,
  DISCONNECT_ERROR_WRAP_WIDTH_113C,
  DISCONNECT_ERROR_Y_113C,
  END_GAME_CLASSIC_LAYOUT_113C,
  END_GAME_CLASSIC_UI_IMAGES_113C,
  END_GAME_LAYOUT_113C,
  END_GAME_UI_IMAGES_113C,
  FRONTEND_COLOR_INDICES,
  SINGLE_PLAYER_RECORD_CHECKBOX,
  STATIC_UI_IMAGES,
  computeDisconnectErrorLayout113c,
  getEndGameAssets113c,
  getEndGameLayout113c,
  hasClassicEndgameManifestAssets,
  normalizeFrontendColorIndex,
  shouldRenderMenuFrame,
} from './frontend-constants.ts'
export type {
  DisconnectErrorLayout113c,
  DisconnectErrorLine113c,
  EndGameAssets113c,
  EndGameLayout113c,
  FrontendAsyncHandlers,
  FrontendColorIndex,
  FrontendFontName,
  FrontendManifest,
  MenuFrameDirtySignal,
  PackedAnimFrame,
  PackedAnimStripMeta,
  UiButtonDef,
} from './frontend-context.ts'

export class FrontendRenderer implements FrontendRendererContext {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D
  readonly state: BnetFlowState
  readonly cursor = new CursorController()
  manifest: FrontendManifest | null = null
  fontMetas: Record<string, FontAtlasMeta> = {}
  images = new Map<string, HTMLImageElement>()
  cursorAtlas: HTMLImageElement | null = null
  pressedButtonId: string | null = null
  /** @internal */ confirmDialogMouseDownOutside = false
  lastClickSlotTime = 0
  lastClickSlotIndex = -1
  lastClickJoinGameTime = 0
  lastClickJoinGameName = ''
  lastMouseX = 400
  lastMouseY = 300
  lastRenderNowMs = 0
  ready = false
  secondaryReady = false
  private loadedBaseUrl = '/ui/frontend'
  private readonly loadedOrQueuedImageKeys = new Set<string>()
  private secondaryLoadDeferred = false
  private secondaryLoadPromise: Promise<void> | null = null
  /** Bumped by every input entry point (keys/clicks/wheel) for on-demand menu rendering. */
  /** @internal */ inputVersion = 0
  /** Tracks whether `btn.onClick()` explicitly focused the IME sink during `handleMouseUp` so we do not immediately blur it. */
  /** @internal */ focusRequestedInClick = false
  /** 1.13c lobby slash-command history (`D2Multi.dll 0x6f9db090`, max 10 entries, cycled by `Tab` at `0x6f9db8ab`). */
  /** @internal */ readonly lobbyCommandHistory: string[] = []
  /** @internal */ lobbyCommandHistoryIndex = -1
  private lastMenuFrameSignal: MenuFrameDirtySignal | null = null
  private lastMenuFrameRenderMs: number | null = null
  private renderedMenuFrameOnce = false
  /** Callback invoked when Stage 6 (`door_loading`) begins so `bnet-main.ts` can boot Act 1 in background. */
  onEnterDoorLoading?: (state: BnetFlowState) => void
  /** Called when the victory screen (`end_game`) is dismissed (OK released inside the button or any key). */
  onEndGameDone?: (state: BnetFlowState) => void
  /** Called when the disconnect-error countdown (`0x6faf3a40`, 600 frames) reaches 0. */
  onDisconnectErrorDone?: (state: BnetFlowState, finished: DisconnectErrorScreenState) => void
  /**
   * 1.13c UI button & control sound callback (`D2Win.dll` `Button_OnMouseUp` / `0x6f8ef6f0` ->
   * `D2Client` / `D2Launch` `PlaySound(4)` `cursor_button_click` `cursor\button.wav`).
   */
  onPlaySound?: (soundId: number) => void
  /**
   * Callback invoked whenever active keyboard focus changes (e.g. editbox clicked/tabbed/cleared).
   * When `focusSink` is false, the IME sink updates its value/bounds and blurs without opening the soft keyboard.
   */
  onActiveInputChange?: (field: ActiveInputField, focusSink?: boolean) => void
  onRenderSync?: () => void
  asyncHandlers: FrontendAsyncHandlers | null = null
  constructor(canvas: HTMLCanvasElement, state: BnetFlowState) {
    this.canvas = canvas
    if (this.canvas && this.canvas.style) {
      this.canvas.style.cursor = 'none'
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Failed to acquire 2D context for bnet-canvas')
    ctx.imageSmoothingEnabled = false
    this.ctx = ctx
    this.state = state
    this.cursor.handleMouseMove(400, 300)
  }
  setAsyncHandlers(handlers: FrontendAsyncHandlers | null): void {
    this.asyncHandlers = handlers
  }
  markDirty(): void {
    this.inputVersion += 1
  }
  getActiveInput(): ActiveInputField {
    return this.state.activeInput
  }
  setActiveInput(field: ActiveInputField, focusSink = true): void {
    const changed = this.state.activeInput !== field
    this.state.activeInput = field
    this.focusRequestedInClick = focusSink && field !== null
    this.markDirty()
    if (!focusSink) {
      this.onActiveInputChange?.(field, false)
    } else if (changed || field !== null) {
      this.onActiveInputChange?.(field)
    }
  }
  blurImeSink(): void {
    this.onActiveInputChange?.(this.state.activeInput, false)
  }
  getActiveInputBounds(field: ActiveInputField = this.state.activeInput): {
    readonly x: number
    readonly y: number
    readonly width: number
    readonly height: number
  } | null {
    if (!field) return null

    if (this.state.stage === 'bnet_login') {
      if (field === 'accountName' || field === 'bnet_account') {
        return { x: 278, y: 316, width: 243, height: 31 }
      }
      if (field === 'accountPassword' || field === 'bnet_password') {
        return { x: 278, y: 376, width: 243, height: 31 }
      }
    }

    if (this.state.stage === 'bnet_create_account') {
      if (field === 'accountName' || field === 'bnet_account') {
        return { x: 278, y: 318, width: 243, height: 34 }
      }
      if (field === 'accountPassword' || field === 'bnet_password') {
        return { x: 278, y: 372, width: 243, height: 39 }
      }
      if (field === 'accountVerifyPassword' || field === 'bnet_verify_password') {
        return { x: 278, y: 426, width: 243, height: 45 }
      }
    }

    if (this.state.stage === 'char_create') {
      if (field === 'charName') {
        return { x: 318, y: 485, width: 175, height: 28 }
      }
    }

    if (this.state.stage === 'bnet_lobby') {
      if (field === 'chatInput') {
        return { x: 28, y: 418, width: 335, height: 28 }
      }
      if (this.state.lobbySubPanel === 'join') {
        if (field === 'gameName') {
          return { x: 425, y: 123, width: 167, height: 25 }
        }
        if (field === 'gamePassword') {
          return { x: 599, y: 123, width: 168, height: 25 }
        }
      } else if (this.state.lobbySubPanel === 'create') {
        if (field === 'gameName') {
          return { x: 427, y: 137, width: 188, height: 25 }
        }
        if (field === 'gamePassword') {
          return { x: 427, y: 191, width: 188, height: 25 }
        }
        if (field === 'gameDescription') {
          return { x: 427, y: 245, width: 342, height: 25 }
        }
        if (field === 'maxPlayers') {
          return { x: 655, y: 278, width: 42, height: 29 }
        }
        if (field === 'charDifference') {
          return { x: 650, y: 313, width: 55, height: 33 }
        }
      }
    }

    return null
  }
  getLocalizedStrings(): FrontendManifest['strings'] {
    if (!this.manifest) {
      throw new Error('Cannot access frontend strings: manifest is not loaded')
    }
    if (isChiFrontendActive()) {
      return CANONICAL_FRONTEND_STRINGS_CHI
    }
    return this.manifest.strings
  }
  /** @internal */ requireStr(tblId: number, keyFallback?: string): string {
    if (!this.manifest) {
      throw new Error(`Cannot resolve .tbl string #${tblId}: manifest is not loaded`)
    }
    return resolveStringByTblId(
      this.getLocalizedStrings(),
      tblId,
      keyFallback,
    )
  }
  private async loadImage(url: string, key: string): Promise<void> {
    const img = await SharedAssetPool.getGlobal().loadImage(url)
    if (!img) {
      throw new Error(`Failed to load frontend image: ${url}`)
    }
    this.images.set(key, img)
  }
  async load(
    baseUrl = '/ui/frontend',
    options?: { readonly deferSecondary?: boolean | undefined },
  ): Promise<void> {
    const pool = SharedAssetPool.getGlobal()
    const [manifest, fontMetas] = await Promise.all([
      pool.fetchJson<FrontendManifest>(`${baseUrl}/manifest.json`),
      pool.fetchJson<Record<string, FontAtlasMeta>>(`${baseUrl}/fonts/metrics.json`),
    ])

    this.manifest = manifest
    this.fontMetas = fontMetas
    this.loadedBaseUrl = baseUrl
    this.loadedOrQueuedImageKeys.clear()
    this.secondaryReady = false
    this.secondaryLoadPromise = null

    // Synchronize frame counts, playback rates, and frame-0 bounds from manifest into flow state; fail fast if missing.
    for (const id of CAMPFIRE_CLASS_ORDER) {
      const clsStrips = this.manifest.campfireClasses[id]
      if (!clsStrips) {
        throw new Error(`Missing campfire class strips for "${id}" in manifest.json`)
      }
      const slot = this.state.campfireClasses[id]
      for (const phase of ['nu1', 'nu2', 'fw', 'nu3', 'bw'] as const) {
        const strip = clsStrips[phase]
        if (!strip || strip.frames.length === 0) {
          throw new Error(`Missing campfire phase strip "${id}.${phase}" in manifest.json`)
        }
        slot.frameCount[phase] = strip.frameCount
        if (typeof strip.rate === 'number' && strip.rate > 0) {
          slot.frameRate[phase] = strip.rate
        }
        const f0 = strip.frames[0]!
        slot.frame0Bounds[phase] = {
          w: f0.w,
          h: f0.h,
          anchorX: f0.anchorX,
          anchorY: f0.anchorY,
        }
        const ovSpec = CAMPFIRE_OVERLAY_SPECS[id]?.[phase]
        if (ovSpec) {
          const ovStrip = clsStrips[ovSpec.stripKey]
          if (!ovStrip || ovStrip.frames.length === 0) {
            throw new Error(
              `Missing required campfire overlay strip "${id}.${ovSpec.stripKey}" in manifest.json`,
            )
          }
        }
      }
      slot.hitBox = getCampfireSlotHitBox(slot)
      const activeCount = Math.max(1, slot.frameCount[slot.phase] || 1)
      const activeBound =
        slot.phase === 'fw' || slot.phase === 'bw'
          ? Math.max(1, activeCount - 2)
          : Math.max(1, activeCount - 1)
      if (slot.frameIndex >= activeBound) {
        slot.frameIndex = 0
        slot.phaseTicks = 0
      }
    }

    for (const token of HERO_TOKENS) {
      const avatarStrip = this.manifest.charAvatars[token]
      if (!avatarStrip || avatarStrip.frames.length === 0) {
        throw new Error(`Missing character avatar strip for "${token}" in manifest.json`)
      }
      const anim = this.state.avatarAnims[token]
      anim.frameCount = avatarStrip.frameCount
      if (typeof avatarStrip.animRate === 'number' && avatarStrip.animRate > 0) {
        anim.animRate = avatarStrip.animRate
      }
      if (anim.frameIndex >= Math.max(1, anim.frameCount - 1)) {
        anim.acc = 0
        anim.frameIndex = 0
      }
    }

    // Stage 1: Main Menu, Battle.net connecting modal, popup modal, and cursor atlas only.
    const primaryPromises: Promise<void>[] = []
    const queuePrimary = (rel: string | undefined): void => {
      if (!rel || this.loadedOrQueuedImageKeys.has(rel)) return
      this.loadedOrQueuedImageKeys.add(rel)
      primaryPromises.push(this.loadImage(`${baseUrl}/${rel}`, rel))
    }
    for (const rel of PRIMARY_FRONTEND_UI_IMAGES) {
      queuePrimary(rel)
    }
    queuePrimary(this.manifest.animStrips['logoMainBlack']?.file)
    queuePrimary(this.manifest.animStrips['logoMainFire']?.file)
    for (const [fn, c] of PRIMARY_FRONTEND_FONT_ATLASES) {
      queuePrimary(`fonts/${fn}-c${c}.png`)
    }

    // Load full 34-frame cursor atlas (/ui/cursor.png, 256x176: protate, ohand, orotate, buysell)
    primaryPromises.push(
      pool.loadImage('/ui/cursor.png').then((img) => {
        if (!img) {
          throw new Error('Failed to load frontend cursor atlas: /ui/cursor.png')
        }
        this.cursorAtlas = img
      }),
    )

    await Promise.all(primaryPromises)
    this.ready = true
    if (options?.deferSecondary === true) {
      this.secondaryLoadDeferred = true
      return
    }
    this.secondaryLoadDeferred = false
    await this.ensureSecondaryLoaded()
  }

  /**
   * Stage 2: loads all secondary front-end assets (char select/create, loading door, lobby,
   * endgame, remaining font color atlases, avatar strips, and campfire strips). Deduplicated.
   */
  ensureSecondaryLoaded(): Promise<void> {
    if (this.secondaryReady || !this.manifest) return Promise.resolve()
    if (this.secondaryLoadPromise !== null) return this.secondaryLoadPromise

    const manifest = this.manifest
    const baseUrl = this.loadedBaseUrl
    const pool = SharedAssetPool.getGlobal()
    const addedKeys: string[] = []
    const promises: Promise<void>[] = []
    const queueRequired = (rel: string | undefined): void => {
      if (!rel || this.loadedOrQueuedImageKeys.has(rel)) return
      this.loadedOrQueuedImageKeys.add(rel)
      addedKeys.push(rel)
      promises.push(this.loadImage(`${baseUrl}/${rel}`, rel))
    }

    // Prioritize char-select / loading-door / lobby frames before the heavier campfire strips.
    queueRequired(manifest.animStrips['loadingDoorLocal']?.file)
    queueRequired(manifest.animStrips['loadingDoor']?.file)
    for (const priorityRel of [
      'loading-door-strip.png',
      'bg-char-select.png',
      'bg-char-create.png',
      'charselectbox.png',
      'difficulty-levels.png',
      'bg-waiting-room.png',
    ]) {
      queueRequired(priorityRel)
    }
    for (const rel of STATIC_UI_IMAGES) {
      queueRequired(rel)
    }
    // Load any manifest-declared animStrips not already covered by STATIC_UI_IMAGES.
    for (const strip of Object.values(manifest.animStrips)) {
      queueRequired(strip?.file)
    }
    // Gate optional preload of Classic endgame PNGs on manifest presence so unbaked
    // `public/ui/frontend` packs do not emit HTTP 404 responses during startup;
    // `renderEndGame()` still throws if the Classic branch is drawn without these files.
    if (hasClassicEndgameManifestAssets(manifest)) {
      for (const rel of END_GAME_CLASSIC_UI_IMAGES_113C) {
        if (this.loadedOrQueuedImageKeys.has(rel)) continue
        this.loadedOrQueuedImageKeys.add(rel)
        addedKeys.push(rel)
        promises.push(
          pool.loadImage(`${baseUrl}/${rel}`).then((img) => {
            if (img) this.images.set(rel, img)
          }),
        )
      }
    }

    // Load 7-class TN avatar strips
    for (const strip of Object.values(manifest.charAvatars)) {
      queueRequired(strip.file)
    }

    // Load remaining bitmap font atlases used across Front-End & Battle.net screens
    const activeFonts: FrontendFontName[] = [
      'font6',
      'font8',
      'font16',
      'font24',
      'font30',
      'font42',
      'fontexocet10',
      'fontformal10',
      'fontformal11',
      'fontformal12',
      'fontridiculous',
    ]
    const activeColors: readonly FrontendColorIndex[] = FRONTEND_COLOR_INDICES
    for (const fn of activeFonts) {
      for (const c of activeColors) {
        queueRequired(`fonts/${fn}-c${c}.png`)
      }
    }

    // Load 7-class campfire strips (including all `_ov` overlay strips)
    for (const id of CAMPFIRE_CLASS_ORDER) {
      const clsStrips = manifest.campfireClasses[id]!
      for (const strip of Object.values(clsStrips)) {
        queueRequired(strip.file)
      }
    }

    const wasDeferred = this.secondaryLoadDeferred
    const pending = Promise.all(promises)
      .then(() => {
        if (this.manifest !== manifest) return
        this.secondaryReady = true
        this.secondaryLoadDeferred = false
        this.markDirty()
        if (
          wasDeferred &&
          this.state.stage !== 'main_menu' &&
          this.state.stage !== 'bnet_connecting' &&
          this.state.stage !== 'in_game'
        ) {
          this.render(typeof performance !== 'undefined' ? performance.now() : 0)
        }
      })
      .catch((err: unknown) => {
        for (const key of addedKeys) {
          if (!this.images.has(key)) {
            this.loadedOrQueuedImageKeys.delete(key)
          }
        }
        if (this.secondaryLoadPromise === pending) {
          this.secondaryLoadPromise = null
        }
        throw err
      })
    this.secondaryLoadPromise = pending
    return pending
  }
  /**
   * Measure pixel width of a single line of text in the specified D2 bitmap font
   * (`D2Win.dll` `0x6F8F1FB0`: any `0xFF` + 2 chars skipped, except `ÿm<X>`/`ÿM<X>` which adds width of `'m'`).
   * Fails fast if font metrics or glyph metrics are missing (`#709`).
   */
  measureBitmapText(text: string, font: FrontendFontName): number {
    return measureBitmapText(this, text, font)
  }
  /**
   * `D2Win.dll` `#10055` (`0x6F8F2080` `GetRawWidthN`): sums glyph widths for up to `maxChars`
   * skipping ONLY `'\n'` (`0x0A`) and NOT stripping `'ÿc'`/`'ÿm'` escapes.
   */
  measureBitmapTextRawN113c(text: string, maxChars: number, font: FrontendFontName): number {
    return measureBitmapTextRawN113c(this, text, maxChars, font)
  }
  /**
   * `D2Win.dll` `#10028` (`0x6F8F2B20` `GetRawWidth`): raw width without stripping `'ÿc'`/`'ÿm'`.
   */
  measureBitmapTextRaw113c(text: string, font: FrontendFontName): number {
    return measureBitmapTextRaw113c(this, text, font)
  }
  /**
   * `D2Win.dll` `#10171` (`0x6F8F20C0` `GetWidthPartial`): skips `ÿc0..ÿc6` only when `i + 3 < maxChars`.
   */
  measureBitmapTextPartial113c(text: string, maxChars: number, font: FrontendFontName): number {
    return measureBitmapTextPartial113c(this, text, maxChars, font)
  }
  /**
   * Draw a single line or multi-line (`\n`) string using pre-baked colored DC6 bitmap font atlases.
   * Fails fast if font metrics or atlas image are missing (`#709`).
   */
  drawBitmapText(
    text: string,
    x: number,
    y: number,
    options: {
      font?: FrontendFontName
      color?: FrontendColorIndex | number
      align?: 'left' | 'center' | 'right'
      vAlign?: 'top' | 'middle'
      lineGap?: number
      blendMode?: GlobalCompositeOperation
      /** Image key of a font atlas baked with another palette (same glyph layout as `fonts/<font>-c<color>.png`). */
      atlasKey?: string
    } = {},
  ): void {
    drawBitmapText(this, text, x, y, options)
  }
  /**
   * Word-wrap text to `maxWidth` pixels and draw each line using `drawBitmapText`.
   */
  drawWrappedBitmapText(
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    options: {
      font?: FrontendFontName
      color?: FrontendColorIndex
      align?: 'left' | 'center'
      lineStep?: number
      /** Keep at most this many lines; the last kept line ends with '...' when text was cut. */
      maxLines?: number
    } = {},
  ): void {
    drawWrappedBitmapText(this, text, x, y, maxWidth, options)
  }
  /**
   * Return the list of interactive buttons for the current stage (or only the modal popup OK button when `popupModal` is open).
   */
  getActiveButtons(): UiButtonDef[] {
    return getActiveButtons(this)
  }
  wrapText(text: string, maxWidth: number, font: FrontendFontName = 'font16'): string[] {
    return wrapText(this, text, maxWidth, font)
  }
  /**
   * Render the active pre-game stage onto the 800x600 canvas.
   */
  render(nowMs = performance.now()): void {
    this.onRenderSync?.()
    if (!this.ready || !this.manifest) return
    // On-demand rendering: skip frames whose scene inputs did not change (see
    // shouldRenderMenuFrame) — an idle main menu stops repainting 800x600 at
    // display refresh rate and the GPU load drops with it.
    const d2rUi = getGlobalD2rUiAssetsService()
    const activeConfirm = getActiveConfirmDialog(this)
    const signal: MenuFrameDirtySignal = {
      stage: `${this.state.stage}:${this.state.lobbySubPanel}:${this.state.activeInput ?? ''}:${this.state.popupModal?.message ?? ''}:${activeConfirm ? `${activeConfirm.kind}:${activeConfirm.targetName}:${activeConfirm.focusedButton}` : ''}:${this.state.singlePlayerDifficultyDialogOpen ? '1' : '0'}:${this.state.createGameError ?? ''}:${this.state.lastError ?? ''}:${this.state.disconnectError?.errorCode ?? ''}:${this.state.disconnectError?.stringId ?? ''}:${this.state.realmGames.length}:${this.state.selectedGameName}:${this.state.selectedGameInfo?.name ?? ''}:${this.state.selectedGameInfo?.uptimeSec ?? -1}:${this.state.channelName}:${this.state.chatMessages.length}:${this.state.lobbyChatScroll ?? 0}:${d2rUi.isActive() ? d2rUi.getUiRevision() : 0}`,
      tick: this.state.globalTick,
      mouseX: this.lastMouseX,
      mouseY: this.lastMouseY,
      inputVersion: this.inputVersion,
      blinkPhase: Math.floor(nowMs / 250),
      stageAnimates: TICK_ANIMATED_STAGES.has(this.state.stage),
    }
    if (
      !this.renderedMenuFrameOnce ||
      this.state.stage === 'disconnect_error' ||
      shouldRenderMenuFrame(this.lastMenuFrameSignal, signal, nowMs, this.lastMenuFrameRenderMs)
    ) {
      this.lastMenuFrameSignal = signal
      this.lastMenuFrameRenderMs = nowMs
      this.renderedMenuFrameOnce = true
      this.renderInner(nowMs)
    }
  }
  private renderInner(nowMs: number): void {
    const d2rUi = getGlobalD2rUiAssetsService()
    if (!d2rUi.isActive()) {
      this.renderInnerImpl(nowMs)
      return
    }
    const origImages = this.images
    if (d2rUi.isFrontendActive()) {
      this.images = {
        get: (key: string) => d2rUi.resolveFrontendImage(key) ?? origImages.get(key),
        has: (key: string) => origImages.has(key),
        get size() {
          return origImages.size
        },
        entries: () => origImages.entries(),
        keys: () => origImages.keys(),
        values: () => origImages.values(),
        forEach: (cb: (v: HTMLImageElement, k: string, m: Map<string, HTMLImageElement>) => void, thisArg?: unknown) => {
          origImages.forEach((v, k, m) => cb.call(thisArg, d2rUi.resolveFrontendImage(k) ?? v, k, m))
        },
        [Symbol.iterator]: () => origImages[Symbol.iterator](),
      } as unknown as Map<string, HTMLImageElement>
    }
    try {
      withD2rHdSheetDrawImage(this.ctx, true, () => {
        this.renderInnerImpl(nowMs)
      })
    } finally {
      this.images = origImages
    }
  }
  private renderInnerImpl(nowMs: number): void {
    this.lastRenderNowMs = nowMs
    const ctx = this.ctx
    const pixelScale = syncCrispBackingStore(this.canvas, 800, 600)
    ctx.setTransform?.(pixelScale, 0, 0, pixelScale, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, 800, 600)

    const isPrimaryStage =
      this.state.stage === 'main_menu' || this.state.stage === 'bnet_connecting'
    if (
      !isPrimaryStage &&
      this.state.stage !== 'in_game' &&
      this.secondaryLoadDeferred &&
      !this.secondaryReady
    ) {
      void this.ensureSecondaryLoaded().catch(() => undefined)
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, 800, 600)
      this.cursor.render(ctx, this.cursorAtlas, nowMs)
      return
    }

    switch (this.state.stage) {
      case 'main_menu':
        renderMainMenu(this, false)
        break
      case 'bnet_connecting':
        renderMainMenu(this, true)
        break
      case 'bnet_login':
        renderBnetLogin(this)
        break
      case 'bnet_terms_of_use':
        renderBnetTermsOfUse(this)
        break
      case 'bnet_create_account':
        renderBnetCreateAccount(this)
        break
      case 'bnet_please_read':
        renderBnetPleaseRead(this)
        break
      case 'char_create':
        renderCharCreate(this)
        break
      case 'char_select':
        renderCharSelect(this)
        break
      case 'bnet_lobby':
        renderBnetLobby(this)
        break
      case 'door_loading':
        renderDoorLoading(this)
        break
      case 'in_game':
        break
      case 'end_game':
        renderEndGame(this)
        break
      case 'disconnect_error':
        renderDisconnectError(this)
        break
    }

    if (isSinglePlayerDifficultyDialogOpen(this)) {
      renderSinglePlayerDifficultyDialog(this)
    }

    const activeConfirm = getActiveConfirmDialog(this)
    if (activeConfirm !== null && this.state.popupModal === null) {
      renderConfirmDialog(this, activeConfirm)
    }

    if (this.state.popupModal !== null) {
      renderPopupModal(this, this.state.popupModal)
    }

    // Draw the authentic Diablo II animated hand cursor on top of all front-end screens
    if (this.state.stage !== 'in_game') {
      this.cursor.render(ctx, this.cursorAtlas, nowMs)
    }
  }
  /**
   * Convert a pointer event on `this.canvas` to 800x600 logical coordinates.
   */
  eventToCanvasCoords(e: MouseEvent): { x: number; y: number } {
    return eventToCanvasCoords(this, e)
  }
  handleMouseMove(x: number, y: number, nowMs = performance.now()): void {
    handleMouseMove(this, x, y, nowMs)
  }
  handleMouseDown(x: number, y: number, nowMs = performance.now()): void {
    handleMouseDown(this, x, y, nowMs)
  }
  handleMouseUp(x: number, y: number, nowMs = performance.now()): void {
    handleMouseUp(this, x, y, nowMs)
  }
  handleWheel(deltaY: number, x?: number, y?: number): void {
    handleWheel(this, deltaY, x, y)
  }
  handleKeyDown(e: KeyboardEvent): void {
    handleKeyDown(this, e)
  }
  getFieldValue(field: Exclude<ActiveInputField, null>): string {
    return getFieldValue(this, field)
  }
  setFieldValue(field: Exclude<ActiveInputField, null>, val: string): void {
    setFieldValue(this, field, val)
  }
}
