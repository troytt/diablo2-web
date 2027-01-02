/** Pure type-only leaf contracts and `FrontendRendererContext` interface for front-end rendering modules. */

import type {
  ActiveInputField,
  BnetFlowState,
  DisconnectErrorScreenState,
  FrontendManifestStrings,
} from './flow/types.ts'
import type { CursorController } from '../ui/cursor.ts'
import type { FontAtlasMeta } from '../ui/font.ts'

export interface PackedAnimFrame {
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly anchorX: number
  readonly anchorY: number
}

export interface PackedAnimStripMeta {
  readonly file: string
  readonly width: number
  readonly height: number
  readonly frameCount: number
  readonly rate?: number | undefined
  readonly animRate?: number | undefined
  /** `D2Gdi` drawMode (`5` = `DRAWMODE_NORMAL` opaque, `3` = `DRAWMODE_MODULATE` screen/additive). */
  readonly drawMode?: number | undefined
  readonly frames: readonly PackedAnimFrame[]
}

export interface FrontendManifest {
  readonly version: string
  readonly decodedDc6Count: number
  /** Written by `pack-frontend-ui.ts` when Classic `endgame.dc6` / `classic-font*` PNGs were baked. */
  readonly classicEndgameAssets?: boolean | undefined
  readonly animStrips: Record<string, PackedAnimStripMeta>
  readonly campfireClasses: Record<string, Record<string, PackedAnimStripMeta>>
  readonly charAvatars: Record<string, PackedAnimStripMeta>
  readonly fontColors: readonly number[]
  readonly strings: FrontendManifestStrings
}

export type FrontendFontName =
  | 'font6'
  | 'font8'
  | 'font16'
  | 'font24'
  | 'font30'
  | 'font42'
  | 'fontexocet8'
  | 'fontexocet10'
  | 'fontformal10'
  | 'fontformal11'
  | 'fontformal12'
  | 'fontridiculous'

/**
 * PL2 text color indices (`D2Win.dll` `0x6f8ef0df..0x6f8ef0ef` & `D2Gfx_DrawChar` `0x6f876580..0x6f87658f`):
 * 0 = White, 1 = Red, 2 = Green, 3 = Blue, 4 = Gold, 5 = DarkGray, 6 = Black,
 * 7 = Tan, 8 = Orange, 9 = Yellow, 10 = DarkGreen, 11 = Purple, 12 = MediumGreen
 */
export type FrontendColorIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12

export interface UiButtonDef {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly sprite: string
  readonly label?: string
  readonly font?: FrontendFontName
  readonly color?: FrontendColorIndex
  readonly disabled?: boolean
  readonly disabledFrameOffset?: number
  readonly onClick: () => void
}

export interface EndGameLayout113c {
  readonly width: number
  readonly height: number
  readonly offsetX: number
  readonly offsetY: number
  readonly congratsBottom: number
  readonly vanquishedBottom: number | null
  readonly nameBottom: number
  readonly knownAsBottom: number
  readonly titleBottom: number
  readonly okX: number
  readonly okBottom: number
  readonly okW: number
  readonly okH: number
  readonly okLabelBottom: number
}

export interface EndGameAssets113c {
  readonly bgKey: string
  readonly okKey: string
  readonly font42Key: string
  readonly font16Key: string
}

export interface DisconnectErrorLine113c {
  readonly text: string
  readonly x: number
  readonly yBottom: number
}

export interface DisconnectErrorLayout113c {
  readonly font: 'font42' | 'font30'
  readonly color: 0
  readonly lines: readonly DisconnectErrorLine113c[]
}

export interface FrontendAsyncHandlers {
  readonly onSinglePlayer?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onOpenSinglePlayerSaveManager?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onExportSinglePlayerCharacter?:
    | ((state: BnetFlowState, charName: string) => Promise<void> | void)
    | undefined
  readonly onEditSinglePlayerCharacter?:
    | ((state: BnetFlowState, charName: string) => Promise<void> | void)
    | undefined
  readonly onFrontendStageChange?: ((state: BnetFlowState) => void) | undefined
  readonly onConnect?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onLogin?: ((state: BnetFlowState, createNewAccount: boolean) => Promise<void> | void) | undefined
  readonly onCreateCharacter?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onSelectCharacter?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onDeleteCharacter?: ((state: BnetFlowState, charName: string) => Promise<void> | void) | undefined
  readonly onConvertCharacter?: ((state: BnetFlowState, charName: string) => Promise<void> | void) | undefined
  readonly onListGames?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onSelectJoinGame?: ((state: BnetFlowState, gameName: string) => Promise<void> | void) | undefined
  readonly onTypeJoinGameName?: ((state: BnetFlowState, gameName: string) => Promise<void> | void) | undefined
  readonly onCreateGame?: ((state: BnetFlowState) => Promise<void> | void) | undefined
  readonly onJoinGame?: ((state: BnetFlowState, gameName: string, gamePassword: string) => Promise<void> | void) | undefined
  readonly onSendChat?: ((state: BnetFlowState, message: string) => Promise<void> | void) | undefined
  readonly onLeaveLobby?: ((state: BnetFlowState) => Promise<void> | void) | undefined
}

/** Volatile inputs that can change a rendered menu frame. */
export interface MenuFrameDirtySignal {
  readonly stage?: string
  readonly tick: number
  readonly mouseX: number
  readonly mouseY: number
  readonly inputVersion: number
  /** Text-input caret blink phase: `Math.floor(nowMs / 250)` (matches the caret draw). */
  readonly blinkPhase: number
  /** Whether the current stage renders tick-driven animation. */
  readonly stageAnimates: boolean
}

interface DrawBitmapTextOptions {
  font?: FrontendFontName
  color?: FrontendColorIndex | number
  align?: 'left' | 'center' | 'right'
  vAlign?: 'top' | 'middle'
  lineGap?: number
  blendMode?: GlobalCompositeOperation
  /** Image key of a font atlas baked with another palette (same glyph layout as `fonts/<font>-c<color>.png`). */
  atlasKey?: string
}

interface DrawWrappedBitmapTextOptions {
  font?: FrontendFontName
  color?: FrontendColorIndex
  align?: 'left' | 'center'
  lineStep?: number
  /** Keep at most this many lines; the last kept line ends with '...' when text was cut. */
  maxLines?: number
}

/**
 * Pure type-only leaf context contract implemented by `FrontendRenderer` and consumed
 * by its companion rendering/dialog/input/screen modules.
 */
export interface FrontendRendererContext {
  readonly canvas: HTMLCanvasElement
  readonly ctx: CanvasRenderingContext2D
  readonly state: BnetFlowState
  readonly cursor: CursorController
  manifest: FrontendManifest | null
  fontMetas: Record<string, FontAtlasMeta>
  images: Map<string, HTMLImageElement>
  cursorAtlas: HTMLImageElement | null
  pressedButtonId: string | null
  confirmDialogMouseDownOutside: boolean
  lastClickSlotTime: number
  lastClickSlotIndex: number
  lastClickJoinGameTime: number
  lastClickJoinGameName: string
  lastMouseX: number
  lastMouseY: number
  lastRenderNowMs: number
  ready: boolean
  inputVersion: number
  focusRequestedInClick: boolean
  readonly lobbyCommandHistory: string[]
  lobbyCommandHistoryIndex: number
  onEnterDoorLoading?: ((state: BnetFlowState) => void) | undefined
  onEndGameDone?: ((state: BnetFlowState) => void) | undefined
  onDisconnectErrorDone?: ((state: BnetFlowState, finished: DisconnectErrorScreenState) => void) | undefined
  onPlaySound?: ((soundId: number) => void) | undefined
  onActiveInputChange?: ((field: ActiveInputField, focusSink?: boolean) => void) | undefined
  onRenderSync?: (() => void) | undefined
  asyncHandlers: FrontendAsyncHandlers | null
  markDirty(): void
  setActiveInput(field: ActiveInputField, focusSink?: boolean): void
  blurImeSink(): void
  getLocalizedStrings(): FrontendManifest['strings']
  requireStr(tblId: number, keyFallback?: string): string
  measureBitmapText(text: string, font: FrontendFontName): number
  measureBitmapTextRawN113c(text: string, maxChars: number, font: FrontendFontName): number
  measureBitmapTextRaw113c(text: string, font: FrontendFontName): number
  measureBitmapTextPartial113c(text: string, maxChars: number, font: FrontendFontName): number
  drawBitmapText(text: string, x: number, y: number, options?: DrawBitmapTextOptions): void
  drawWrappedBitmapText(text: string, x: number, y: number, maxWidth: number, options?: DrawWrappedBitmapTextOptions): void
  wrapText(text: string, maxWidth: number, font?: FrontendFontName): string[]
  getActiveButtons(): UiButtonDef[]
  getFieldValue(field: Exclude<ActiveInputField, null>): string
  setFieldValue(field: Exclude<ActiveInputField, null>, val: string): void
}
