/** Static asset lists, layout constants, color normalization, and dirty-frame gating for `FrontendRenderer`. */

import type { CampfireAnimPhase, CampfireClassId } from './flow/types.ts'
import type {
  DisconnectErrorLayout113c,
  DisconnectErrorLine113c,
  EndGameAssets113c,
  EndGameLayout113c,
  FrontendColorIndex,
  FrontendManifest,
  MenuFrameDirtySignal,
} from './frontend-context.ts'

/**
 * Required secondary overlay strips per campfire class and phase (`D2Launch.dll` @ `0x6fa5d236`, `0x6fa5d328`, `0x6fa5d4d5`, `0x6fa5d5b3`).
 */
export const CAMPFIRE_OVERLAY_SPECS: Readonly<
  Partial<
    Record<
      CampfireClassId,
      Readonly<
        Partial<Record<CampfireAnimPhase, { readonly stripKey: string; readonly drawMode: 3 | 5 }>>
      >
    >
  >
> = {
  ba: {
    fw: { stripKey: 'fw_ov', drawMode: 5 },
  },
  pa: {
    fw: { stripKey: 'fw_ov', drawMode: 5 },
  },
  ne: {
    nu3: { stripKey: 'nu3_ov', drawMode: 3 },
    fw: { stripKey: 'fw_ov', drawMode: 3 },
    bw: { stripKey: 'bw_ov', drawMode: 3 },
  },
  so: {
    nu3: { stripKey: 'nu3_ov', drawMode: 3 },
    fw: { stripKey: 'fw_ov', drawMode: 3 },
    bw: { stripKey: 'bw_ov', drawMode: 3 },
  },
} as const

export function hasClassicEndgameManifestAssets(
  manifest: Pick<FrontendManifest, 'classicEndgameAssets' | 'strings'>,
): boolean {
  return manifest.classicEndgameAssets === true || manifest.strings['5099'] !== undefined
}

export const FRONTEND_COLOR_INDICES: readonly FrontendColorIndex[] = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
]

/**
 * Clamp out-of-range color indices (`< 0` or `>= 13`) to `0` (White) per
 * `D2Win.dll` `0x6f8f283a..0x6f8f2845` (`cmp ebp, 0xd; jl ...; xor ebp, ebp`).
 */
export function normalizeFrontendColorIndex(color: number | undefined): FrontendColorIndex {
  if (typeof color === 'number' && Number.isInteger(color) && color >= 0 && color < 13) {
    return color as FrontendColorIndex
  }
  return 0
}

/**
 * Victory screen (D2Client.dll `0x6faf3a70`) assets, all baked with `data\global\palette\endgame2\pal.pl2`
 * (the screen loads `Palette\<bg name>\pal.dat/pal.pl2` through D2Win #10128 at `0x6faf3b62`).
 */
export const END_GAME_UI_IMAGES_113C = [
  'endgame/endgame2.png',
  'endgame/endgameok.png',
  'endgame/font42-c4.png',
  'endgame/font16-c0.png',
] as const

/**
 * Classic victory screen (`D2Client.dll 0x6faf3a70`, `0x6fbc9854 == 0`) assets baked with
 * `data\global\palette\endgame\pal.pl2` and 8-frame `ui\menu\endgame.dc6` (640x480).
 */
export const END_GAME_CLASSIC_UI_IMAGES_113C = [
  'endgame/endgame.png',
  'endgame/endgame-ok.png',
  'endgame/classic-font42-c4.png',
  'endgame/classic-font16-c0.png',
] as const

/**
 * Expansion-game layout of `0x6faf3a70` (`0x6fbc9854 != 0`, 800x600 `endgame2.dc6`).
 * Text `y` values are D2Win #10150 bottoms; the OK button is a bottom-anchored DC6 cell.
 */
export const END_GAME_LAYOUT_113C = {
  /** 5098 "Congratulations!", Font42 gold (`0x6faf3738`). */
  congratsBottom: 100,
  /** Character name, Font42 gold (`0x6faf2cf3`). */
  nameBottom: 187,
  /** 5100 "Will Henceforth Be Known As", Font42 gold (`0x6faf379c`). */
  knownAsBottom: 272,
  /** Title + name, Font42 gold (`0x6faf2e47`). */
  titleBottom: 357,
  /** `endgameok.dc6` at (w/2 - 0x30, h - 0x50) (`0x6faf3ea4..0x6faf3ead`); 96x32 frames, frame 1 = pressed. */
  okX: 400 - 0x30,
  okBottom: 600 - 0x50,
  okW: 96,
  okH: 32,
  /** 5102 "OK", Font16 white at y_bottom h - 0x58, shifted (-2, +2) while pressed (`0x6faf3ee6..0x6faf3ef2`). */
  okLabelBottom: 600 - 0x58,
} as const

/**
 * Classic-game layout of `0x6faf3a70` (`0x6fbc9854 == 0`, 640x480 `endgame.dc6` centered inside
 * the 800x600 frontend canvas at `(80, 60)` over `#000000`, per `0x6faf5219` / `0x6faf3710` / `0x6faf2c70`).
 */
export const END_GAME_CLASSIC_LAYOUT_113C: EndGameLayout113c = {
  width: 640,
  height: 480,
  offsetX: 80,
  offsetY: 60,
  /** 5098 "Congratulations!", Font42 gold (`0x6faf3738`, `0x3e = 62`). */
  congratsBottom: 62,
  /** 5099 "You Have Vanquished Diablo", Font42 gold (`0x6faf376e`, `0x6b = 107`). */
  vanquishedBottom: 107,
  /** Character name, Font42 gold (`0x6faf2cf3`, `0xbb = 187`). */
  nameBottom: 187,
  /** 5100 "Will Henceforth Be Known As", Font42 gold (`0x6faf379c`, `0xe8 = 232`). */
  knownAsBottom: 232,
  /** Title + name, Font42 gold (`0x6faf2e47`, `0x115 = 277`). */
  titleBottom: 277,
  /** `endgameok.dc6` at (320 - 48, 480 - 80) = (272, 400). */
  okX: 320 - 0x30,
  okBottom: 480 - 0x50,
  okW: 96,
  okH: 32,
  /** 5102 "OK", Font16 white at y_bottom 480 - 88 = 392. */
  okLabelBottom: 480 - 0x58,
}

export function getEndGameLayout113c(expansion: boolean): EndGameLayout113c {
  if (!expansion) return END_GAME_CLASSIC_LAYOUT_113C
  return {
    width: 800,
    height: 600,
    offsetX: 0,
    offsetY: 0,
    congratsBottom: END_GAME_LAYOUT_113C.congratsBottom,
    vanquishedBottom: null,
    nameBottom: END_GAME_LAYOUT_113C.nameBottom,
    knownAsBottom: END_GAME_LAYOUT_113C.knownAsBottom,
    titleBottom: END_GAME_LAYOUT_113C.titleBottom,
    okX: END_GAME_LAYOUT_113C.okX,
    okBottom: END_GAME_LAYOUT_113C.okBottom,
    okW: END_GAME_LAYOUT_113C.okW,
    okH: END_GAME_LAYOUT_113C.okH,
    okLabelBottom: END_GAME_LAYOUT_113C.okLabelBottom,
  }
}

export function getEndGameAssets113c(expansion: boolean): EndGameAssets113c {
  if (!expansion) {
    return {
      bgKey: END_GAME_CLASSIC_UI_IMAGES_113C[0],
      okKey: END_GAME_CLASSIC_UI_IMAGES_113C[1],
      font42Key: END_GAME_CLASSIC_UI_IMAGES_113C[2],
      font16Key: END_GAME_CLASSIC_UI_IMAGES_113C[3],
    }
  }
  return {
    bgKey: END_GAME_UI_IMAGES_113C[0],
    okKey: END_GAME_UI_IMAGES_113C[1],
    font42Key: END_GAME_UI_IMAGES_113C[2],
    font16Key: END_GAME_UI_IMAGES_113C[3],
  }
}

/** `D2Client.dll 0x6FAF34B1` (`0xc8`): disconnect-error baseline bottom Y. */
export const DISCONNECT_ERROR_Y_113C = 200

/** `D2Client.dll 0x6FAF34A4` (`0x28`): single-line Font 3 (`font42`) horizontal margin (`w < viewW - 40`). */
export const DISCONNECT_ERROR_SINGLE_LINE_MARGIN_113C = 40

/** `D2Client.dll 0x6FAF34D9` (`0x258`): wrapped Font 2 (`font30`) maximum line width. */
export const DISCONNECT_ERROR_WRAP_WIDTH_113C = 600

/**
 * Port of `D2Client.dll 0x6FAF3420` (`DrawDisconnectError`) typography and placement:
 * - Measures the message in Font 3 (`font42`). If `w < viewWidth - 40` (`0x6faf34a4..0x6faf34a9`),
 *   draws a single centered line at `yBottom = 200` in color `0` (white).
 * - Otherwise switches to Font 2 (`font30`), wraps to `600` px (`0x258`), and draws each line `i`
 *   centered at `yBottom = 200 + 2 * i * font30LineHeight` (`0x6faf3511..0x6faf3516`) in color `0`.
 */
export function computeDisconnectErrorLayout113c(
  message: string,
  viewWidth: number,
  measureWidth: (text: string, font: 'font42' | 'font30') => number,
  wrapFont30: (text: string, maxWidth: number) => readonly string[],
  font30LineHeight: number,
): DisconnectErrorLayout113c {
  const fullW = measureWidth(message, 'font42')
  if (fullW < viewWidth - DISCONNECT_ERROR_SINGLE_LINE_MARGIN_113C) {
    return {
      font: 'font42',
      color: 0,
      lines: [
        {
          text: message,
          x: (viewWidth - fullW) >> 1,
          yBottom: DISCONNECT_ERROR_Y_113C,
        },
      ],
    }
  }
  const wrapped = wrapFont30(message, DISCONNECT_ERROR_WRAP_WIDTH_113C)
  const lines: DisconnectErrorLine113c[] = []
  for (let i = 0; i < wrapped.length; i++) {
    const line = wrapped[i]!
    const lw = measureWidth(line, 'font30')
    lines.push({
      text: line,
      x: (viewWidth - lw) >> 1,
      yBottom: DISCONNECT_ERROR_Y_113C + 2 * i * font30LineHeight,
    })
  }
  return { font: 'font30', color: 0, lines }
}

/**
 * Stage 1 (main-menu / connecting / popup modal) static UI sprites awaited before `ready = true`.
 * All remaining entries in `STATIC_UI_IMAGES` load in Stage 2 immediately after initial boot.
 */
export const PRIMARY_FRONTEND_UI_IMAGES: readonly string[] = [
  'bg-main-menu.png',
  'logo-main-black.png',
  'logo-main-fire.png',
  'btn-wide.png',
  'btn-wide02.png',
  'btn-3wide.png',
  'btn-short.png',
  'btn-medium.png',
  'btn-popup-small.png',
  'popup-340x224.png',
  'popup-okcancel.png',
]

/** Stage 1 bitmap font atlases (`[font, colorIndex]`) used on `main_menu`, `bnet_connecting`, and popups. */
export const PRIMARY_FRONTEND_FONT_ATLASES: readonly (readonly [string, FrontendColorIndex])[] = [
  ['fontexocet10', 0],
  ['fontridiculous', 0],
  ['font16', 0],
  ['font16', 1],
  ['font16', 4],
  ['font24', 4],
  ['fontformal12', 0],
  ['fontformal12', 1],
]

export const STATIC_UI_IMAGES = [
  'bg-main-menu.png',
  'bg-char-create.png',
  'bg-char-select.png',
  'bg-waiting-room.png',
  'popup-340x224.png',
  'popup-okcancel.png',
  'difficulty-levels.png',
  'terms-of-use-bg.png',
  'scrollbar.png',
  'btn-popup-small.png',
  'create-game-bg.png',
  'join-game-bg.png',
  'charselectbox.png',
  'realmselect.png',
  'btn-realm-thin.png',
  'btn-wide.png',
  'btn-3wide.png',
  'btn-wide02.png',
  'btn-medium.png',
  'btn-short.png',
  'btn-tall.png',
  'textbox.png',
  'clickbox.png',
  'joingameclickbox.png',
  'radiobutton.png',
  'gembutton.png',
  'btn-chatleft.png',
  'btn-chatrighttop.png',
  'btn-chatright.png',
  'btn-game.png',
  'btn-create-cancel.png',
  'btn-create-game.png',
  'grey-level-box.png',
  'logo-main-black.png',
  'logo-main-fire.png',
  'logo-bnet-black.png',
  'logo-bnet-fire.png',
  'campfire/fire-strip.png',
  'loading-door-strip.png',
  ...END_GAME_UI_IMAGES_113C,
] as const

/**
 * Front-end stages whose rendering is driven by the 25Hz flow tick — DCC anim
 * strips (burning logo, campfires, hero avatars, door loading) or tick-driven
 * status text. Only these need a redraw whenever `globalTick` advances;
 * static form screens (login, terms of use, ...) do not.
 */
export const TICK_ANIMATED_STAGES: ReadonlySet<string> = new Set([
  'main_menu',
  'bnet_connecting',
  'char_select',
  'char_create',
  'bnet_lobby',
  'door_loading',
  'in_game',
  'disconnect_error',
])

/**
 * On-demand menu rendering: the front-end canvas used to repaint the whole
 * 800x600 scene on every `requestAnimationFrame` (~61/s measured) even though
 * the fastest visual change is the 25Hz flow tick, and idle menus are fully
 * static. A frame is drawn only when something the scene depends on changed:
 * - any stage transition (`stage`),
 * - any input (keys/clicks/wheel — `inputVersion`),
 * - mouse movement (hover states + software cursor),
 * - the caret blink phase (`Math.floor(nowMs / 250)`, mirrors the draw at the
 *   `activeInput` caret),
 * - a flow tick, but only on tick-animated stages,
 * - a 250ms heartbeat catching async state writes done outside the renderer
 *   (lobby game lists, chat lines, realm status text).
 */
export function shouldRenderMenuFrame(
  prev: MenuFrameDirtySignal | null,
  next: MenuFrameDirtySignal,
  nowMs: number,
  lastRenderMs: number | null,
  heartbeatMs = 250,
): boolean {
  if (prev === null) return true
  if (next.stage !== prev.stage) return true
  if (next.inputVersion !== prev.inputVersion) return true
  if (next.mouseX !== prev.mouseX || next.mouseY !== prev.mouseY) return true
  if (next.blinkPhase !== prev.blinkPhase) return true
  if (next.stageAnimates && next.tick !== prev.tick) return true
  if (lastRenderMs === null || nowMs - lastRenderMs >= heartbeatMs) return true
  return false
}

/**
 * `#2037` Single Player `char_select` "record this game" checkbox hit box (800x600 frontend space).
 * Sits in the empty strip between the roster frame and the bottom button row.
 */
export const SINGLE_PLAYER_RECORD_CHECKBOX = { x: 240, y: 548, w: 150, h: 20 } as const
