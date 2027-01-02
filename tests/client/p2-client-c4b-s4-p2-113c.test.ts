/**
 * Permanent v1.13c parity regression suite for Wave C4b (`cli-s4` P2 rollup, issue #2199).
 *
 * Each cluster appends its own `describe(...)` block with discriminating behavioral
 * assertions prefixed by the finding's DLL VA.
 */
import { describe, expect, it, vi } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeDc6 } from '../../src/common/formats/dc6.ts'
import { decodeDcc } from '../../src/common/formats/dcc.ts'
import { decodeDt1 } from '../../src/common/formats/dt1.ts'
import { FormatError, InvalidFieldError } from '../../src/common/formats/reader.ts'
import { CelError } from '../../src/common/formats/sprite.ts'
import {
  DEFAULT_AMAZON_APPEARANCE,
  SorceressLayerCompositor,
  VALID_ITEM_PALETTE_TRANSFORMS,
  isValidItemPaletteTransform,
  type CharLayerAssetLoader,
} from '../../src/common/units/char-appearance.ts'
import { dc6ToDccFile } from '../../src/common/units/monster-art.ts'
import { getInvTransRowTable, getInvTransTable } from '../../src/common/items/item-palette-dyer.ts'
import { COLOR_CODES } from '../../src/common/items/gems-data.ts'
import { PALETTE_SHIFT_FILES } from '../../src/baker/packers/pack-char-so-layers.ts'
import { MpqArchive } from '../../src/common/mpq/archive.ts'
import { fileSource } from '../../src/baker/io/file-source.ts'
import { MountedArchives } from '../../src/common/mpq/mount.ts'
import {
  DEFAULT_SFX_PACK_CACHE_MAX_BYTES_113C,
  SfxChunkLoader,
} from '../../src/client/audio/sfx-chunk-loader.ts'
import {
  SFX_PACK_HEADER_VERSION_113C,
  SFX_PACKS_113C,
  getSfxPackMeta113c,
} from '../../src/common/audio/sfx-pack-index-113c.ts'
import { SharedAssetPool } from '../../src/client/multibox/shared-asset-pool.ts'
import {
  AudioRuntime113c,
  GLOBAL_EXIT_FADE_OUT_MS_113C,
} from '../../src/client/audio/audio-runtime-113c.ts'
import {
  MusicStreamer,
  type MusicAudioElementLike,
} from '../../src/client/audio/music-streamer.ts'
import {
  SoundRecords113c,
  unitSoundPosition113c,
  type SoundRecordRowInput113c,
  type SoundVoiceBackend,
} from '../../src/client/audio/sound-records-113c.ts'
import { SOUNDS_113C } from '../../src/common/audio/sounds-113c.ts'
import { footstepCircularDistance113c } from '../../src/client/audio/footstep-113c.ts'
import { SkillSoundController113c } from '../../src/common/audio/skill-sounds-113c.ts'
import { D2Rng } from '../../src/common/rng/d2-rng.ts'
import { OnlineSession, type GameDisconnectErrorEvent } from '../../src/client/session/online-session.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { drainWorldSoundRequests } from '../../src/client/session/session-event-processor.ts'
import type { CharSummary } from '../../src/netproto/domain/lobby.ts'
import { CANONICAL_LEVEL_LIGHTING } from '../../src/common/world/levels-meta.ts'
import { buildIsoMapScene } from '../../src/common/world/d2map.ts'
import type { Ds1 } from '../../src/common/formats/ds1.ts'
import type { Dt1 } from '../../src/common/formats/dt1.ts'
import { PeriodOfDay } from '../../src/common/world/environment.ts'
import {
  DT1_MATERIAL_WATER,
  FLOOR_TILE_HALF_WIDTH,
  FLOOR_TILE_SKIP_FLAGS_113C,
  WeatherController,
  floorClipRect113c,
  type WeatherFloorTile,
} from '../../src/client/weather/weather-controller.ts'
import {
  rasterizeWeatherLineSpans,
  rasterizeWeatherLines,
} from '../../src/client/weather/weather-raster.ts'
import { loadWeatherManifest } from './weather-golden-scenes.ts'
import {
  WeatherScenePass,
  type WeatherDrawTarget,
} from '../../src/client/weather/weather-render-pass.ts'
import { SoundEnviron113c } from '../../src/client/audio/sound-environ-113c.ts'
import {
  ClientWorldSceneSource,
  FLOOR_EDGE_STAMP_COUNT_113C,
  ROOF_WALL_LAYER_COUNT_113C,
  actDefaultFloorTileSpec113c,
  floorEdgeMargins113c,
  resolveWallLayer113c,
  shouldApplyFloorFilter113c,
  shouldDrawFloorEdges113c,
} from '../../src/client/view/scene-source.ts'
import { SpriteRenderer, type AtlasHandle } from '../../src/client/render/renderer.ts'
import type { LevelDrawItem, LevelView } from '../../src/client/map/level-view.ts'
import {
  computeClassicGameCompletion113c,
  computeGameCompletion113c,
} from '../../src/client/session/game-completion-113c.ts'
import { stitchClassicEndgame640x480 } from '../../src/baker/packers/pack-frontend-ui.ts'
import {
  DISCONNECT_ERROR_FRAMES_113C,
  createInitialFlowState,
  returnToLoginAfterSessionLoss,
} from '../../src/client/frontend/flow-state.ts'
import {
  DISCONNECT_ERROR_SINGLE_LINE_MARGIN_113C,
  DISCONNECT_ERROR_WRAP_WIDTH_113C,
  DISCONNECT_ERROR_Y_113C,
  END_GAME_CLASSIC_LAYOUT_113C,
  END_GAME_CLASSIC_UI_IMAGES_113C,
  END_GAME_UI_IMAGES_113C,
  FrontendRenderer,
  computeDisconnectErrorLayout113c,
  getEndGameAssets113c,
  getEndGameLayout113c,
  type FrontendManifest,
} from '../../src/client/frontend/frontend-renderer.ts'
import { createSettingsStore } from '../../src/client/settings/settings-store.ts'
import { createD2OnlineFlow } from '../../src/netproto/index.ts'
import { FakeClock } from '../../src/netproto/core/clock.ts'
import { createFakeRealm } from '../netproto/fake-realm-servers.ts'
import type { SpriteSheet } from '../../src/common/formats/sprite.ts'
import {
  UNIT_COUNT_113C,
  getEffectiveClassId113c,
  getEffectiveUnitType113c,
  resolveEffectiveUnitGfx113c,
} from '../../src/common/units/unit-transform-mode-113c.ts'
import {
  CHAR_COF_BOXES_113C,
  MONSTER_COF_BOXES_113C,
  cofBoxToHitBox113c,
  getMonsterCofHitBox113c,
  getPlayerCofHitBox113c,
} from '../../src/common/units/cof-boxes-113c.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { buildSceneDrawables, resolveUnitToken } from '../../src/client/view/unit-drawables.ts'
import {
  drawSceneUnitDrawable,
  renderSceneSourceFrame,
  shouldDrawUnitShadow113c,
} from '../../src/client/scene/world-renderer.ts'
import { resolveSndUnitIdentity113c } from '../../src/client/audio/footstep-113c.ts'
import {
  applyClientMonsterChangeClassOverlays113c,
  initClientMonsterSpecialTrajectory0x6FB570C0,
} from '../../src/client/world/monster-overlays-113c.ts'
import { extractD2sCharacterFlagsWord0x6FB5C530 } from '../../src/client/world/world-event-applier.ts'
import { decodeD2gsS2cPacket } from '../../src/netproto/d2gs/registry.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'
import {
  FPS_OVERLAY_LAYOUT_113C,
  renderChatOverlay,
  renderHudFrame,
  renderOverheadSpeechBubbles,
} from '../../src/client/ui/hud-world-overlays.ts'
import { getGameLang, setGameLang } from '../../src/client/i18n/lang.ts'
import {
  ENDGAME_COUNTDOWN_COLOR_ID_113C,
  ENDGAME_COUNTDOWN_DEFER_THRESHOLD_SEC_113C,
  ENDGAME_COUNTDOWN_DIABLO_KILL_SEC_113C,
  ENDGAME_COUNTDOWN_DRAW_Y_113C,
  ENDGAME_COUNTDOWN_FONT_ID_113C,
  ENDGAME_COUNTDOWN_TBL_ID_113C,
  QuestLogState,
  computeVisibleEndgameCountdownSec113c,
  formatEndgameCountdownText113c,
} from '../../src/client/world/quest-log-state.ts'
import {
  DIABLO_KILL_ENDGAME_COUNTDOWN_SEC,
  QuestFxLight,
} from '../../src/client/world/quest-fx-light.ts'
import {
  COMPELLING_ORB_MONSTER_CLASS,
  DURANCE_STAIRS_OBJECT_CLASS,
  ORB_MIST_SONG_DURATION_TICKS,
  ORB_MIST_SONG_SOUND,
} from '../../src/client/world/quest-fx-compelling-orb-113c.ts'
import {
  DURIEL_MONSTER_CLASS,
  HORADRIC_ORIFICE_OBJECT_CLASS,
  HORADRIC_ORIFICE_OVERLAY,
  HORADRIC_QUEST_MUSIC_DURATION_TICKS,
  HORADRIC_QUEST_MUSIC_SOUND,
  createZeroTraj3d113c,
  getTraj3dScreenX113c,
  getTraj3dScreenY113c,
  getTraj3dScreenZ113c,
  setTraj3dPosition113c,
  stepTraj3dZ,
} from '../../src/client/world/quest-fx-horadric-113c.ts'
import {
  DEN_OF_EVIL_LIGHT_COLLISION_MASK_113C,
  DIABLO_MONSTER_CLASS_113C,
} from '../../src/client/world/world-quest-fx.ts'
import {
  LOB_DEFAULT_AZ,
  initBallisticLobTraj3d113c,
  lobTraj3d,
} from '../../src/client/world/missile-lob-113c.ts'
import { d2Rand } from '../../src/common/drlg/light-grid.ts'
import {
  VIEWPORT_800x600,
  screenToSubTile,
  subTileToScreen,
  unitScreenPixelDistSq113c,
  unwarpPerspectiveScreenPoint113c,
} from '../../src/client/view/viewport-profile.ts'
import { CommandMapper, ViewportCamera } from '../../src/client/input/command-mapper.ts'
import {
  FPS_SKIP_WINDOW_MS_113C,
  FpsCounter113c,
  videoModeLabel113c,
} from '../../src/client/render/fps-counter-113c.ts'
import { FONT_BASELINE_OFFSET } from '../../src/client/ui/font.ts'
import {
  getGoldInvKey113c,
  getGoldStackTier113c,
  resolveItemSpriteKey,
  resolveItemSpriteRect,
} from '../../src/client/ui/inventory.ts'
import {
  drawResolvedItemIcon,
  type UiItemOverlayDrawArgs,
} from '../../src/client/ui/item-icon-renderer.ts'
import { CursorController } from '../../src/client/ui/cursor.ts'
import {
  OVERHEAD_BUBBLE_SIGN_TABLE_113C,
  resolveOverheadBubbleOverlap113c,
  type OverheadSpeechRect113c,
} from '../../src/common/chat/chat-113c.ts'
import {
  ARREAT_SUMMIT_LEVEL_ID,
  ArcaneStarfield113c,
  ArreatClouds113c,
  CLOUD_TINT_113C,
} from '../../src/client/scene/backdrop-113c.ts'
import { BackdropScenePass } from '../../src/client/scene/backdrop-pass.ts'
import type { BackdropManifestData } from '../../src/common/pack-contract/backdrop-manifest.ts'
import {
  WAYPOINT_BUTTON_CLICK_SOUND_ID_113C,
  WAYPOINT_CLOSE_BTN_BOUNDS_113C,
  WAYPOINT_ROW_HIT_HEIGHT_113C,
  WAYPOINT_ROW_HIT_X_MAX_113C,
  WAYPOINT_ROW_HIT_X_MIN_113C,
  WAYPOINT_TAB_SWITCH_SOUND_ID_113C,
  hitTestWaypointActTab113c,
  isInsideWaypointRowHit113c,
} from '../../src/client/ui/panels/panel-layout-constants.ts'
import {
  ACT_WAYPOINTS,
  getWaypointRowOffsetY,
} from '../../src/client/ui/panels/quest-waypoint-data.ts'

interface SynthDc6Frame {
  readonly flipped: number
  readonly width: number
  readonly height: number
  readonly offsetX?: number
  readonly offsetY?: number
  readonly stream: readonly number[]
}

function buildDc6(opts: {
  version?: number
  flags?: number
  encoding?: number
  frames: readonly SynthDc6Frame[]
  pointerOrder?: readonly number[]
}): Uint8Array {
  const version = opts.version ?? 6
  const flags = opts.flags ?? 1
  const encoding = opts.encoding ?? 0
  const storedFrames = opts.frames
  const pointerCount = opts.pointerOrder ? opts.pointerOrder.length : storedFrames.length
  const headerSize = 24 + pointerCount * 4
  const offsets: number[] = []
  let cursor = headerSize
  for (const f of storedFrames) {
    offsets.push(cursor)
    cursor += 32 + f.stream.length + 3
  }
  const out = new Uint8Array(cursor)
  const dv = new DataView(out.buffer)
  dv.setInt32(0x00, version, true)
  dv.setUint32(0x04, flags, true)
  dv.setUint32(0x08, encoding, true)
  dv.setUint32(0x0c, 0xeeeeeeee, true)
  dv.setInt32(0x10, 1, true)
  dv.setInt32(0x14, pointerCount, true)
  for (let i = 0; i < pointerCount; i += 1) {
    const slot = opts.pointerOrder ? opts.pointerOrder[i]! : i
    dv.setUint32(24 + i * 4, offsets[slot]!, true)
  }
  for (let i = 0; i < storedFrames.length; i += 1) {
    const f = storedFrames[i]!
    const at = offsets[i]!
    dv.setUint32(at + 0x00, f.flipped, true)
    dv.setInt32(at + 0x04, f.width, true)
    dv.setInt32(at + 0x08, f.height, true)
    dv.setInt32(at + 0x0c, f.offsetX ?? 0, true)
    dv.setInt32(at + 0x10, f.offsetY ?? 0, true)
    dv.setUint32(at + 0x14, 0, true)
    dv.setUint32(at + 0x18, 0, true)
    dv.setUint32(at + 0x1c, f.stream.length, true)
    for (let k = 0; k < f.stream.length; k += 1) {
      out[at + 32 + k] = f.stream[k]!
    }
  }
  return out
}

class BitWriter {
  private readonly bits: number[] = []

  get length(): number {
    return this.bits.length
  }

  writeBits(value: number, count: number): void {
    for (let i = 0; i < count; i += 1) {
      this.bits.push((value >>> i) & 1)
    }
  }

  writeSignedBits(value: number, count: number): void {
    this.writeBits(value, count)
  }

  alignToByte(): void {
    while ((this.bits.length & 7) !== 0) {
      this.bits.push(0)
    }
  }

  writeBytes(bytes: readonly number[]): void {
    for (const b of bytes) {
      this.writeBits(b, 8)
    }
  }

  append(other: BitWriter): void {
    for (const bit of other.bits) {
      this.bits.push(bit)
    }
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8))
    for (let i = 0; i < this.bits.length; i += 1) {
      if (this.bits[i] !== 0) {
        out[i >>> 3] = (out[i >>> 3] ?? 0) | (1 << (i & 7))
      }
    }
    return out
  }
}

interface SynthDccFrameHeader {
  readonly width: number
  readonly height: number
  readonly offsetX: number
  readonly offsetY: number
  readonly optionalBytes?: number
  readonly bottomUp?: number
}

function buildDcc(opts: {
  compressionFlags: number
  optWidthIdx?: number
  frames: readonly SynthDccFrameHeader[]
  optionalPayload?: readonly number[]
  paletteEntries: readonly number[]
  equalCells?: BitWriter
  pixelMask?: BitWriter
  encodingType?: BitWriter
  rawPixelCodes?: BitWriter
  pixelCodes?: BitWriter
}): Uint8Array {
  const w = new BitWriter()
  // File header (15 bytes) + 1 direction offset (4 bytes) = 19 bytes.
  w.writeBits(0x74, 8) // signature
  w.writeBits(6, 8) // version
  w.writeBits(1, 8) // directions
  w.writeBits(opts.frames.length, 32) // framesPerDirection
  w.writeBits(1, 32) // serialized
  w.writeBits(0, 32) // totalSizeCoded (unused by decoder)
  w.writeBits(19, 32) // direction 0 byte offset

  // Direction header
  w.writeBits(0, 32) // outSizeCoded
  w.writeBits(opts.compressionFlags, 2)
  w.writeBits(0, 4) // variable0 width = 0
  w.writeBits(5, 4) // width = 8 bits
  w.writeBits(5, 4) // height = 8 bits
  w.writeBits(5, 4) // xOffset = 8 bits signed
  w.writeBits(5, 4) // yOffset = 8 bits signed
  const optWidthIdx = opts.optWidthIdx ?? 0
  const widthTable = [0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 20, 24, 26, 28, 30, 32]
  const optBits = widthTable[optWidthIdx]!
  w.writeBits(optWidthIdx, 4) // optionalData width
  w.writeBits(0, 4) // codedBytes width = 0

  let totalOpt = 0
  for (const f of opts.frames) {
    w.writeBits(f.width, 8)
    w.writeBits(f.height, 8)
    w.writeSignedBits(f.offsetX, 8)
    w.writeSignedBits(f.offsetY, 8)
    const opt = f.optionalBytes ?? 0
    if (optBits > 0) w.writeBits(opt, optBits)
    totalOpt += opt
    w.writeBits(f.bottomUp ?? 0, 1)
  }

  if (totalOpt > 0) {
    w.alignToByte()
    const payload = opts.optionalPayload ?? new Array<number>(totalOpt).fill(0xaa)
    w.writeBytes(payload)
  }

  const eq = opts.equalCells ?? new BitWriter()
  const pm = opts.pixelMask ?? new BitWriter()
  const et = opts.encodingType ?? new BitWriter()
  const rp = opts.rawPixelCodes ?? new BitWriter()
  const pc = opts.pixelCodes ?? new BitWriter()

  if ((opts.compressionFlags & 0x2) !== 0) w.writeBits(eq.length, 20)
  w.writeBits(pm.length, 20)
  if ((opts.compressionFlags & 0x1) !== 0) {
    w.writeBits(et.length, 20)
    w.writeBits(rp.length, 20)
  }

  const palSet = new Set(opts.paletteEntries)
  for (let i = 0; i < 256; i += 1) {
    w.writeBits(palSet.has(i) ? 1 : 0, 1)
  }

  w.append(eq)
  w.append(pm)
  w.append(et)
  w.append(rp)
  w.append(pc)
  return w.toUint8Array()
}

function buildSingleBlockDt1(opts: {
  tileWidth?: number
  tileHeight?: number
  blockFormat: number
  blockLength?: number
  reservedAt0x0C?: number
  fileOffset: number
  blockBytes: readonly number[]
  headerScratchAtFileOffset?: readonly number[]
}): Uint8Array {
  const tileWidth = opts.tileWidth ?? 32
  const tileHeight = opts.tileHeight ?? 32
  const tileStart = 276
  const blockHeaderPtr = tileStart + 96
  const dataStart = blockHeaderPtr + 20
  const totalLen = Math.max(dataStart + opts.blockBytes.length, opts.fileOffset + opts.blockBytes.length)
  const out = new Uint8Array(totalLen)
  const dv = new DataView(out.buffer)

  dv.setInt32(0, 7, true) // versionMajor
  dv.setInt32(4, 6, true) // versionMinor
  if (opts.headerScratchAtFileOffset) {
    for (let i = 0; i < opts.headerScratchAtFileOffset.length; i += 1) {
      out[opts.fileOffset + i] = opts.headerScratchAtFileOffset[i]!
    }
  }
  dv.setInt32(268, 1, true) // tileCount
  dv.setInt32(272, tileStart, true) // tileDataStart

  // Tile record (96 bytes)
  dv.setInt32(tileStart + 8, tileHeight, true)
  dv.setInt32(tileStart + 12, tileWidth, true)
  dv.setInt32(tileStart + 72, blockHeaderPtr, true)
  const blockLength = opts.blockLength ?? opts.blockBytes.length
  dv.setInt32(tileStart + 76, 20 + blockLength, true)
  dv.setInt32(tileStart + 80, 1, true)

  // Block header (20 bytes)
  dv.setInt16(blockHeaderPtr + 0, 0, true) // x
  dv.setInt16(blockHeaderPtr + 2, 0, true) // y
  out[blockHeaderPtr + 6] = 0 // gridX
  out[blockHeaderPtr + 7] = 0 // gridY
  dv.setUint16(blockHeaderPtr + 8, opts.blockFormat, true)
  dv.setUint16(blockHeaderPtr + 10, blockLength, true)
  dv.setUint16(blockHeaderPtr + 12, opts.reservedAt0x0C ?? 0, true)
  dv.setInt32(blockHeaderPtr + 16, opts.fileOffset, true)

  for (let i = 0; i < opts.blockBytes.length; i += 1) {
    out[dataStart + i] = opts.blockBytes[i]!
  }
  return out
}

describe('Cluster A — D2CMP Codecs & Tiles', () => {
  describe('D2CMP:0x6FE21890 DC6 RLE draw (#10015)', () => {
    it('[0x6FE21890] steps nFlip=1 frames top-down, sets flipped flag, and preserves top-down anchor in dc6ToDccFile', () => {
      // Stream row 0: [11, 22], row 1: [33, 44]
      const stream = [2, 11, 22, 0x80, 2, 33, 44, 0x80]
      const flippedSheet = decodeDc6(
        buildDc6({ frames: [{ flipped: 1, width: 2, height: 2, offsetX: 3, offsetY: 10, stream }] }),
      )
      const normalSheet = decodeDc6(
        buildDc6({ frames: [{ flipped: 0, width: 2, height: 2, offsetX: 3, offsetY: 10, stream }] }),
      )

      const flippedFrame = flippedSheet.groups[0]!.frames[0]!
      const normalFrame = normalSheet.groups[0]!.frames[0]!
      expect(flippedFrame.flipped).toBe(true)
      expect(normalFrame.flipped).toBe(false)
      // nFlip=1: first scanline lands at y=0 (top-down)
      expect(Array.from(flippedFrame.indices)).toEqual([11, 22, 33, 44])
      // nFlip=0: first scanline lands at y=1 (bottom-up)
      expect(Array.from(normalFrame.indices)).toEqual([33, 44, 11, 22])

      // Verify dc6ToDccFile consumes flipped for box.top (offsetY vs offsetY - height + 1)
      const flippedDcc = dc6ToDccFile(flippedSheet, 1, 1)
      const normalDcc = dc6ToDccFile(normalSheet, 1, 1)
      expect(flippedDcc.directions[0]!.box.top).toBe(10)
      expect(flippedDcc.directions[0]!.frames[0]!.bottomUp).toBe(true)
      expect(normalDcc.directions[0]!.box.top).toBe(9)
      expect(normalDcc.directions[0]!.frames[0]!.bottomUp).toBe(false)
    })

    it('[0x6FE21890] emits literal palette index 0 verbatim with mask=1 while leaving skipped runs mask=0', () => {
      // 3x1 frame: transparent skip 1 (0x81), literal 2 bytes [0, 77], EOL (0x80)
      const sheet = decodeDc6(
        buildDc6({ frames: [{ flipped: 0, width: 3, height: 1, stream: [0x81, 2, 0, 77, 0x80] }] }),
      )
      const frame = sheet.groups[0]!.frames[0]!
      expect(Array.from(frame.indices)).toEqual([0, 0, 77])
      expect(Array.from(frame.mask)).toEqual([0, 1, 1])
    })

    const hasD2Data = existsSync(join('samples', 'd2', 'd2data.mpq'))
    it.skipIf(!hasD2Data)('[0x6FE21890] decodes real inv1x1.DC6 (nFlip=1, 50 frames) top-down with first RLE row at y=0', async () => {
      const mounts = new MountedArchives()
      for (const name of ['d2data.mpq', 'd2exp.mpq', 'Patch_D2.mpq']) {
        const p = join('samples', 'd2', name)
        if (existsSync(p)) mounts.add(name, await MpqArchive.open(await fileSource(p)))
      }
      const bytes = await mounts.read('data\\global\\items\\inv1x1.DC6')
      const sheet = decodeDc6(bytes)
      expect(sheet.groups[0]!.frames.length).toBe(50)
      const f0 = sheet.groups[0]!.frames[0]!
      expect(f0.flipped).toBe(true)
      expect(f0.width).toBe(28)
      expect(f0.height).toBe(28)
      // Frame 0 first RLE scanline in inv1x1.DC6 is: 0x88 (skip 8), 0x08 (8 literals: 1b 33 2f 45 49 4f 45 33), 0x80
      expect(Array.from(f0.indices.subarray(8, 16))).toEqual([0x1b, 0x33, 0x2f, 0x45, 0x49, 0x4f, 0x45, 0x33])
      expect(Array.from(f0.mask.subarray(0, 8))).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
      expect(Array.from(f0.mask.subarray(8, 16))).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    })
  })

  describe('D2CMP:0x6FE21AC0 DC6 header validator (#10006)', () => {
    const validFrame: SynthDc6Frame = { flipped: 0, width: 1, height: 1, stream: [1, 42, 0x80] }

    it('[0x6FE21AC0] rejects version != 6, flags missing bit 0, and flags setting bit 2', () => {
      expect(() => decodeDc6(buildDc6({ version: 5, flags: 1, frames: [validFrame] }))).toThrow(InvalidFieldError)
      expect(() => decodeDc6(buildDc6({ version: 7, flags: 1, frames: [validFrame] }))).toThrow(InvalidFieldError)
      expect(() => decodeDc6(buildDc6({ version: 6, flags: 0, frames: [validFrame] }))).toThrow(InvalidFieldError)
      expect(() => decodeDc6(buildDc6({ version: 6, flags: 5, frames: [validFrame] }))).toThrow(InvalidFieldError)
      expect(() => decodeDc6(buildDc6({ version: 6, flags: 4, frames: [validFrame] }))).toThrow(FormatError)
    })

    it('[0x6FE21AC0] decodes shared/deduplicated and non-monotonic frame pointers via each frame nLength', () => {
      const fA: SynthDc6Frame = { flipped: 0, width: 2, height: 1, stream: [2, 10, 20, 0x80] }
      const fB: SynthDc6Frame = { flipped: 0, width: 2, height: 1, stream: [2, 30, 40, 0x80] }

      // Reversed pointers: pointers[0] > pointers[1]
      const reversed = decodeDc6(buildDc6({ frames: [fA, fB], pointerOrder: [1, 0] }))
      expect(Array.from(reversed.groups[0]!.frames[0]!.indices)).toEqual([30, 40])
      expect(Array.from(reversed.groups[0]!.frames[1]!.indices)).toEqual([10, 20])

      // Shared pointers: pointers[0] === pointers[1]
      const shared = decodeDc6(buildDc6({ frames: [fA], pointerOrder: [0, 0] }))
      expect(Array.from(shared.groups[0]!.frames[0]!.indices)).toEqual([10, 20])
      expect(Array.from(shared.groups[0]!.frames[1]!.indices)).toEqual([10, 20])
      expect(shared.groups[0]!.frames[0]!.index).toBe(0)
      expect(shared.groups[0]!.frames[1]!.index).toBe(1)
    })
  })

  describe('D2CMP:0x6FE240A0 DCC direction decompressor', () => {
    it('[0x6FE240A0] copies overlapping forward-shifted equal cells through a 5x5 temp buffer without clobbering', () => {
      // Palette entries [10, 20, 30, 40] -> dense [0, 1, 2, 3].
      // Displacements 1,1,1,0 => entry.value = [40, 30, 20, 10] (bits=2).
      const eq = new BitWriter()
      eq.writeBits(1, 1) // frame 1 reuses slot 0
      const pc = new BitWriter()
      pc.writeBits(1, 4)
      pc.writeBits(1, 4)
      pc.writeBits(1, 4)
      pc.writeBits(0, 4)
      // Frame 0 pixels (2x2): [40, 30, 20, 10] -> codes 0, 1, 2, 3
      pc.writeBits(0, 2)
      pc.writeBits(1, 2)
      pc.writeBits(2, 2)
      pc.writeBits(3, 2)

      const dcc = decodeDcc(
        buildDcc({
          compressionFlags: 0x2,
          frames: [
            { width: 2, height: 2, offsetX: 0, offsetY: 1 },
            { width: 2, height: 2, offsetX: 1, offsetY: 2 },
          ],
          paletteEntries: [10, 20, 30, 40],
          equalCells: eq,
          pixelCodes: pc,
        }),
      )

      const dir = dcc.directions[0]!
      expect(dir.box).toEqual({ left: 0, top: 0, width: 3, height: 3 })
      // Without temp buffer, pixel (2,2) would read clobbered scratch[1,1]=40 instead of 10.
      expect(Array.from(dir.frames[1]!.frame.indices)).toEqual([
        0, 0, 0,
        0, 40, 30,
        0, 20, 10,
      ])
    })

    it('[0x6FE240A0] handles optionalData width > 0 with zero total (no align) and non-zero total (align + skip)', () => {
      const make2x1Codes = (): BitWriter => {
        const pc = new BitWriter()
        pc.writeBits(1, 4) // dense 1 (20)
        pc.writeBits(0, 4) // stop -> entry.value = [20, 10, 10, 10], bits=1
        pc.writeBits(0, 1) // 20
        pc.writeBits(1, 1) // 10
        return pc
      }

      // Case 1: optWidthIdx=3 (4 bits), both frames declare 0 optional bytes; bit cursor is NOT byte-aligned.
      const zeroOpt = decodeDcc(
        buildDcc({
          compressionFlags: 0,
          optWidthIdx: 3,
          frames: [
            { width: 2, height: 1, offsetX: 0, offsetY: 0, optionalBytes: 0 },
          ],
          paletteEntries: [10, 20],
          pixelCodes: make2x1Codes(),
        }),
      )
      expect(Array.from(zeroOpt.directions[0]!.frames[0]!.frame.indices)).toEqual([20, 10])

      // Case 2: optWidthIdx=3 (4 bits), frame declares 3 optional bytes after byte alignment.
      const withOpt = decodeDcc(
        buildDcc({
          compressionFlags: 0,
          optWidthIdx: 3,
          frames: [
            { width: 2, height: 1, offsetX: 0, offsetY: 0, optionalBytes: 3 },
          ],
          optionalPayload: [0xde, 0xad, 0xbe],
          paletteEntries: [10, 20],
          pixelCodes: make2x1Codes(),
        }),
      )
      expect(Array.from(withOpt.directions[0]!.frames[0]!.frame.indices)).toEqual([20, 10])

      // Case 3: declared optionalData exceeds buffer bounds -> CelError.
      const truncated = withOpt ? buildDcc({
        compressionFlags: 0,
        optWidthIdx: 3,
        frames: [{ width: 2, height: 1, offsetX: 0, offsetY: 0, optionalBytes: 15 }],
        optionalPayload: [0x01],
        paletteEntries: [10, 20],
        pixelCodes: make2x1Codes(),
      }).subarray(0, 30) : new Uint8Array(0)
      expect(() => decodeDcc(truncated)).toThrow(CelError)
    })

    it('[0x6FE240A0] anchors bottomUp=1 frames at offsetY without mirroring rows in place', () => {
      const pc = new BitWriter()
      pc.writeBits(1, 4)
      pc.writeBits(1, 4)
      pc.writeBits(1, 4)
      pc.writeBits(0, 4)
      pc.writeBits(0, 2) // row 0 left = 40
      pc.writeBits(1, 2) // row 0 right = 30
      pc.writeBits(2, 2) // row 1 left = 20
      pc.writeBits(3, 2) // row 1 right = 10

      const dcc = decodeDcc(
        buildDcc({
          compressionFlags: 0,
          frames: [{ width: 2, height: 2, offsetX: 5, offsetY: 10, bottomUp: 1 }],
          paletteEntries: [10, 20, 30, 40],
          pixelCodes: pc,
        }),
      )
      const dir = dcc.directions[0]!
      expect(dir.box).toEqual({ left: 5, top: 10, width: 2, height: 2 })
      expect(dir.frames[0]!.bottomUp).toBe(true)
      expect(Array.from(dir.frames[0]!.frame.indices)).toEqual([40, 30, 20, 10])
    })

    it('[0x6FE240A0] skips 0x0 empty frames without throwing or consuming cell state', () => {
      const eq = new BitWriter()
      eq.writeBits(1, 1) // frame 2 reuses frame 0's slot 0 (frame 1 is empty and skipped)
      const pc = new BitWriter()
      pc.writeBits(1, 4)
      pc.writeBits(0, 4)
      pc.writeBits(0, 1)
      pc.writeBits(1, 1)

      const mixed = decodeDcc(
        buildDcc({
          compressionFlags: 0x2,
          frames: [
            { width: 2, height: 1, offsetX: 0, offsetY: 0 },
            { width: 0, height: 0, offsetX: 0, offsetY: 0 },
            { width: 2, height: 1, offsetX: 0, offsetY: 0 },
          ],
          paletteEntries: [10, 20],
          equalCells: eq,
          pixelCodes: pc,
        }),
      )
      const dir = mixed.directions[0]!
      expect(dir.frames.length).toBe(3)
      expect(Array.from(dir.frames[0]!.frame.indices)).toEqual([20, 10])
      expect(dir.frames[1]!.width).toBe(0)
      expect(dir.frames[1]!.height).toBe(0)
      expect(Array.from(dir.frames[1]!.frame.indices)).toEqual([0, 0])
      expect(Array.from(dir.frames[2]!.frame.indices)).toEqual([20, 10])

      // All-empty single-frame direction succeeds with 0x0 box
      const onlyEmpty = decodeDcc(
        buildDcc({
          compressionFlags: 0,
          frames: [{ width: 0, height: 0, offsetX: 2, offsetY: 3 }],
          paletteEntries: [10],
        }),
      )
      expect(onlyEmpty.directions[0]!.box).toEqual({ left: 2, top: 3, width: 0, height: 0 })
      expect(onlyEmpty.directions[0]!.frames[0]!.frame.indices.length).toBe(0)
    })

    it('[0x6FE240A0] wraps pixel displacement sum mod 256 before stop check against lastPixel', () => {
      const pc = new BitWriter()
      // First displacement: 1 => lastPixel = 1 (palette[1] = 20)
      pc.writeBits(1, 4)
      // Second displacement chain: 17 * 15 + 1 = 256 => (1 + 256) & 0xff = 1 === lastPixel -> STOP
      for (let i = 0; i < 17; i += 1) {
        pc.writeBits(15, 4)
      }
      pc.writeBits(1, 4)
      // Resulting entry.value = [20, 10, 10, 10] (bits=1). Pixels: 0, 1, 1, 0 -> [20, 10, 10, 20].
      pc.writeBits(0, 1)
      pc.writeBits(1, 1)
      pc.writeBits(1, 1)
      pc.writeBits(0, 1)

      const dcc = decodeDcc(
        buildDcc({
          compressionFlags: 0,
          frames: [{ width: 2, height: 2, offsetX: 0, offsetY: 1 }],
          paletteEntries: [10, 20, 30],
          pixelCodes: pc,
        }),
      )
      expect(Array.from(dcc.directions[0]!.frames[0]!.frame.indices)).toEqual([20, 10, 10, 20])
    })
  })

  describe('D2CMP:0x6FE24EC0 item palette-shift LUT getter (#10091)', () => {
    it('[0x6FE24EC0] returns null for transforms 0, 3, 4, 9, negative, and non-integers even when present in manifest', async () => {
      const tableSize = 21 * 256
      const metaBin = new Uint8Array(10 * tableSize)
      const palettes: Record<number, [number, number]> = {}
      for (let t = 0; t <= 9; t += 1) {
        const base = t * tableSize
        palettes[t] = [base, tableSize]
        metaBin.fill(0x50 + t, base, base + tableSize)
      }
      const loader: CharLayerAssetLoader = {
        loadJson: async () => ({
          schema: 1,
          metaFile: 'meta.bin',
          cofs: {},
          palettes,
          animClips: {},
          layers: {},
        }),
        loadBin: async () => metaBin,
      }
      const compositor = new SorceressLayerCompositor(loader, 'am')
      await compositor.composite(DEFAULT_AMAZON_APPEARANCE, [])

      for (const bad of [-1, 0, 3, 4, 9, 10, 1.5, Number.NaN]) {
        expect(isValidItemPaletteTransform(bad)).toBe(false)
        expect(compositor.getPaletteRemap(bad, 'lred')).toBeNull()
        expect(compositor.getPaletteRemap(bad, 'whit')).toBeNull()
        expect(getInvTransTable(bad)).toBeNull()
        expect(getInvTransRowTable(bad, 'lred')).toBeNull()
      }

      for (const good of VALID_ITEM_PALETTE_TRANSFORMS) {
        expect(isValidItemPaletteTransform(good)).toBe(true)
        const lutFirst = compositor.getPaletteRemap(good, COLOR_CODES[0]!)
        const lutLast = compositor.getPaletteRemap(good, COLOR_CODES[20]!)
        expect(lutFirst).not.toBeNull()
        expect(lutLast).not.toBeNull()
        expect(lutFirst!.length).toBe(256)
        expect(lutFirst![0]).toBe(0x50 + good)
        expect(lutLast![0]).toBe(0x50 + good)
        expect(getInvTransRowTable(good, 'lred')?.length).toBe(256)
      }

      // Invalid color code / null rejected
      expect(compositor.getPaletteRemap(1, 'invalid')).toBeNull()
      expect(compositor.getPaletteRemap(1, null)).toBeNull()

      // Baker PALETTE_SHIFT_FILES stays in lockstep with D2CMP.#10091 ({1,2,5,6,7,8})
      const bakerKeys = Object.keys(PALETTE_SHIFT_FILES)
        .map(k => Number(k))
        .sort((a, b) => a - b)
      expect(bakerKeys).toEqual([1, 2, 5, 6, 7, 8])
      expect(PALETTE_SHIFT_FILES[3]).toBeUndefined()
      expect(PALETTE_SHIFT_FILES[4]).toBeUndefined()
    })
  })

  describe('D2CMP:0x6FE25D10 DT1 v7 deserialization (#10093)', () => {
    it('[0x6FE25D10] reads block format and length as unsigned 16-bit and ignores reserved padding at +0x0C..+0x0D', () => {
      // Single RLE block: skip 0, count 2, pixels [0x55, 0x66]
      const dt1 = decodeDt1(
        buildSingleBlockDt1({
          blockFormat: 0x8002, // high bit set -> must decode as unsigned 32770, not -32766
          reservedAt0x0C: 0xbeef, // non-zero padding at +0x0C..+0x0D must not be folded into length
          fileOffset: 20, // relative to blockHeaderPointer (right after 20-byte block header)
          blockBytes: [0, 2, 0x55, 0x66],
        }),
      )
      expect(dt1.warnings).toEqual([])
      const block = dt1.tiles[0]!.blocks[0]!
      expect(block.format).toBe(0x8002)
      expect(block.pixels[0]).toBe(0x55)
      expect(block.pixels[1]).toBe(0x66)
    })

    it('[0x6FE25D10] does not fall back to absolute fileOffset when a relative block decodes to all-zero pixels', () => {
      // Relative block at blockHeaderPtr + 20 is [0, 0, 0, 0] (valid all-transparent RLE).
      // Plant valid non-zero RLE bytes [0, 2, 0x77, 0x88] at absolute file offset 20 (inside the 260-byte header).
      const dt1 = decodeDt1(
        buildSingleBlockDt1({
          blockFormat: 0,
          fileOffset: 20,
          blockBytes: [0, 0, 0, 0],
          headerScratchAtFileOffset: [0, 2, 0x77, 0x88],
        }),
      )
      const pixels = dt1.tiles[0]!.blocks[0]!.pixels
      let nonZero = 0
      for (let i = 0; i < pixels.length; i += 1) {
        if (pixels[i] !== 0) nonZero += 1
      }
      expect(nonZero).toBe(0)
    })
  })
})

function buildSyntheticSfxPack(packId: string): Uint8Array {
  const meta = getSfxPackMeta113c(packId)
  if (meta === undefined) {
    throw new Error(`Unknown SFX pack ${packId}`)
  }
  const bytes = new Uint8Array(meta.bytes)
  bytes[0] = 0x44 // 'D'
  bytes[1] = 0x32 // '2'
  bytes[2] = 0x53 // 'S'
  bytes[3] = 0x50 // 'P'
  const dv = new DataView(bytes.buffer)
  dv.setUint32(4, SFX_PACK_HEADER_VERSION_113C, true)
  dv.setUint32(8, meta.chunkCount, true)
  return bytes
}

interface InlineMusicElement extends MusicAudioElementLike {
  readyState: number
  paused: boolean
  readonly seekAttempts: number[]
  readonly srcLoads: string[]
  listenerCount(type: string): number
  emit(type: string): void
}

function makeInlineMusicElement(initialReadyState: number): InlineMusicElement {
  let currentSrc = ''
  let currentTimeVal = 0
  let pausedVal = true
  let readyStateVal = initialReadyState
  const listeners = new Map<string, Set<(ev?: unknown) => void>>()
  const seekAttempts: number[] = []
  const srcLoads: string[] = []
  return {
    get src(): string {
      return currentSrc
    },
    set src(v: string) {
      currentSrc = v
      currentTimeVal = 0
      srcLoads.push(v)
    },
    loop: false,
    preload: 'auto',
    volume: 1,
    muted: false,
    get readyState(): number {
      return readyStateVal
    },
    set readyState(v: number) {
      readyStateVal = v
    },
    get currentTime(): number {
      return currentTimeVal
    },
    set currentTime(sec: number) {
      seekAttempts.push(sec)
      if (readyStateVal === 0) {
        const err = new Error('InvalidStateError: HAVE_NOTHING')
        err.name = 'InvalidStateError'
        throw err
      }
      currentTimeVal = sec
    },
    duration: 300,
    get paused(): boolean {
      return pausedVal
    },
    set paused(v: boolean) {
      pausedVal = v
    },
    play(): Promise<void> {
      pausedVal = false
      return Promise.resolve()
    },
    pause(): void {
      pausedVal = true
    },
    addEventListener(type: string, cb: (ev?: unknown) => void): void {
      let set = listeners.get(type)
      if (!set) {
        set = new Set()
        listeners.set(type, set)
      }
      set.add(cb)
    },
    removeEventListener(type: string, cb: (ev?: unknown) => void): void {
      listeners.get(type)?.delete(cb)
    },
    seekAttempts,
    srcLoads,
    listenerCount(type: string): number {
      return listeners.get(type)?.size ?? 0
    },
    emit(type: string): void {
      const set = listeners.get(type)
      if (!set) return
      for (const cb of [...set]) {
        cb()
      }
    },
  }
}

interface GainOp {
  readonly op: string
  readonly value: number
  readonly time: number
}

interface InlineAudioContextHarness {
  readonly Ctor: new () => AudioContext
  readonly instances: {
    currentTime: number
    state: AudioContextState
    closed: boolean
    readonly gainNodes: {
      readonly gain: { value: number; readonly ops: GainOp[] }
    }[]
    readonly sources: {
      readonly stopCalls: number[]
      readonly started: boolean
      disconnected: boolean
      onended: ((ev?: unknown) => void) | null
    }[]
  }[]
}

function createInlineAudioContextHarness(): InlineAudioContextHarness {
  const instances: InlineAudioContextHarness['instances'] = []
  class InlineAudioContext {
    currentTime = 0
    sampleRate = 48_000
    state: AudioContextState = 'running'
    closed = false
    readonly destination = { connect: () => {}, disconnect: () => {} }
    readonly gainNodes: {
      readonly gain: { value: number; readonly ops: GainOp[] }
    }[] = []
    readonly sources: {
      readonly stopCalls: number[]
      started: boolean
      disconnected: boolean
      onended: ((ev?: unknown) => void) | null
    }[] = []

    constructor() {
      instances.push(this)
    }

    createGain(): unknown {
      const ops: GainOp[] = []
      const gain = {
        value: 1,
        ops,
        cancelScheduledValues(time: number): void {
          ops.push({ op: 'cancelScheduledValues', value: gain.value, time })
        },
        setValueAtTime(value: number, time: number): void {
          gain.value = value
          ops.push({ op: 'setValueAtTime', value, time })
        },
        linearRampToValueAtTime(value: number, time: number): void {
          gain.value = value
          ops.push({ op: 'linearRampToValueAtTime', value, time })
        },
      }
      const node = {
        gain,
        connect: () => node,
        disconnect: () => {},
      }
      this.gainNodes.push(node)
      return node
    }

    createChannelMerger(): unknown {
      const node = { connect: () => node, disconnect: () => {} }
      return node
    }

    createBufferSource(): unknown {
      const rec = {
        buffer: null as unknown,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        onended: null as ((ev?: unknown) => void) | null,
        started: false,
        disconnected: false,
        stopCalls: [] as number[],
        connect: () => rec,
        disconnect: () => {
          rec.disconnected = true
        },
        start: () => {
          rec.started = true
        },
        stop: (when = 0) => {
          rec.stopCalls.push(when)
        },
      }
      this.sources.push(rec)
      return rec
    }

    createMediaElementSource(): unknown {
      const node = { connect: () => node, disconnect: () => {} }
      return node
    }

    resume(): Promise<void> {
      this.state = 'running'
      return Promise.resolve()
    }

    close(): Promise<void> {
      this.closed = true
      this.state = 'closed'
      return Promise.resolve()
    }
  }
  return { Ctor: InlineAudioContext as unknown as new () => AudioContext, instances }
}

function makeTestSoundRow(
  id: number,
  overrides: Partial<SoundRecordRowInput113c> = {},
): SoundRecordRowInput113c {
  return {
    id,
    sound: `test_${String(id)}`,
    fileName: `test_${String(id)}.wav`,
    volume: 200,
    groupSize: 1,
    groupBase: id,
    loop: false,
    fadeIn: 0,
    fadeOut: 0,
    duration: 0,
    reverb: false,
    falloff: 0,
    cache: true,
    asyncOnly: false,
    priority: 100,
    solo: false,
    nBlocks: 0,
    ...overrides,
  }
}

function makeRecordingVoiceBackend(): {
  readonly backend: SoundVoiceBackend
  readonly started: { readonly voice: number; readonly id: number }[]
  readonly gains: { readonly voice: number; readonly left: number; readonly right: number }[]
  readonly stopped: number[]
} {
  const started: { readonly voice: number; readonly id: number }[] = []
  const gains: { readonly voice: number; readonly left: number; readonly right: number }[] = []
  const stopped: number[] = []
  return {
    backend: {
      start(voice, id) {
        started.push({ voice, id })
      },
      setGains(voice, left, right) {
        gains.push({ voice, left, right })
      },
      stop(voice) {
        stopped.push(voice)
      },
    },
    started,
    gains,
    stopped,
  }
}

function makeClassicChar(overrides: Partial<CharSummary> = {}): CharSummary {
  return {
    name: 'DiabloSlayer',
    charClass: 4,
    level: 30,
    hardcore: false,
    dead: false,
    expansion: false,
    ladder: false,
    act: 4,
    difficulty: 0,
    progression: 3,
    expiresAt: 0,
    equipmentGraphics: new Uint8Array(9),
    rawStatString: new Uint8Array(33),
    ...overrides,
  }
}

describe('Cluster B — D2ClientSound & D2Sound', () => {
  describe('D2Client:0x6FB0DD50 FreeSoundBuffer (SfxChunkLoader raw pack budget & eviction)', () => {
    it('[0x6FB0DD50] enforces LRU byte cap on packCache, refreshes on hit, and keeps default budget at 5 MiB across all packs', async () => {
      expect(DEFAULT_SFX_PACK_CACHE_MAX_BYTES_113C).toBe(0x500000)

      // Pick three smallest real packs to exercise tight LRU eviction and touch-refresh deterministically.
      const small = [...SFX_PACKS_113C]
        .filter((p) => p.bytes >= 1000 && p.bytes <= 200_000)
        .sort((a, b) => a.bytes - b.bytes)
      const p0 = small[0]! // sfx-skills-common (~8.5 KB)
      const p1 = small[1]! // sfx-skills-pal-2 (~17 KB)
      const p2 = small[2]! // sfx-skills-sor-2 (~42 KB)
      const cap = p0.bytes + p1.bytes + Math.floor(p2.bytes / 2)
      const fetches: string[] = []
      const loader = new SfxChunkLoader({
        maxPackCacheBytes: cap,
        fetchPack: async (packId) => {
          fetches.push(packId)
          return buildSyntheticSfxPack(packId)
        },
      })

      await loader.loadPackBytes(p0.packId)
      await loader.loadPackBytes(p1.packId)
      expect(loader.cachedPackBytes).toBe(p0.bytes + p1.bytes)
      expect(loader.hasCachedPack(p0.packId)).toBe(true)
      expect(loader.hasCachedPack(p1.packId)).toBe(true)

      // Touch p0 so p1 becomes LRU.
      await loader.loadPackBytes(p0.packId)
      expect(fetches).toEqual([p0.packId, p1.packId])

      // Loading p2 exceeds cap (p0 + p1 + p2 > cap), so p1 is evicted first; p0 + p2 <= cap stays!
      await loader.loadPackBytes(p2.packId)
      expect(loader.cachedPackBytes).toBeLessThanOrEqual(cap)
      expect(loader.hasCachedPack(p1.packId)).toBe(false)
      expect(loader.hasCachedPack(p0.packId)).toBe(p0.bytes + p2.bytes <= cap)
      expect(loader.hasCachedPack(p2.packId)).toBe(true)

      // Single pack larger than cap is returned to caller without exceeding budget.
      const huge = SFX_PACKS_113C.find((p) => p.bytes > cap)!
      const hugeBytes = await loader.loadPackBytes(huge.packId)
      expect(hugeBytes.byteLength).toBe(huge.bytes)
      expect(loader.hasCachedPack(huge.packId)).toBe(false)
      expect(loader.cachedPackBytes).toBeLessThanOrEqual(cap)

      // freePack decrements cachedPackBytes and clearPacks empties packCache.
      const beforeFree = loader.cachedPackBytes
      expect(loader.freePack(p2.packId)).toBe(true)
      expect(loader.freePack(p2.packId)).toBe(false)
      expect(loader.cachedPackBytes).toBe(beforeFree - p2.bytes)
      loader.clearPacks()
      expect(loader.cachedPackBytes).toBe(0)
      expect(loader.cachedPackCount).toBe(0)

      // Default 5 MiB budget stays strictly bounded when loading all 27 packs (~9.01 MiB total).
      const defaultLoader = new SfxChunkLoader({
        fetchPack: async (packId) => buildSyntheticSfxPack(packId),
      })
      for (const meta of SFX_PACKS_113C) {
        await defaultLoader.loadPackBytes(meta.packId)
        expect(defaultLoader.cachedPackBytes).toBeLessThanOrEqual(DEFAULT_SFX_PACK_CACHE_MAX_BYTES_113C)
      }
      expect(defaultLoader.cachedPackCount).toBeLessThan(SFX_PACKS_113C.length)
    })

    it('[0x6FB0DD50] freePack during an in-flight fetch skips caching only that pack, and SharedAssetPool.clear disposes shared loader', async () => {
      const small = [...SFX_PACKS_113C]
        .filter((p) => p.bytes <= 200_000)
        .sort((a, b) => a.bytes - b.bytes)
      const pA = small[0]!
      const pB = small[1]!
      let resolveA!: (b: Uint8Array) => void
      let resolveB!: (b: Uint8Array) => void
      const loader = new SfxChunkLoader({
        fetchPack: (packId) =>
          new Promise<Uint8Array>((resolve) => {
            if (packId === pA.packId) resolveA = resolve
            else resolveB = resolve
          }),
      })
      const reqA = loader.loadPackBytes(pA.packId)
      const reqB = loader.loadPackBytes(pB.packId)
      expect(loader.freePack(pA.packId)).toBe(true)
      resolveA(buildSyntheticSfxPack(pA.packId))
      resolveB(buildSyntheticSfxPack(pB.packId))
      await Promise.all([reqA, reqB])
      expect(loader.hasCachedPack(pA.packId)).toBe(false)
      expect(loader.hasCachedPack(pB.packId)).toBe(true)
      expect(loader.cachedPackBytes).toBe(pB.bytes)

      // SharedAssetPool.clear() calls dispose() on its shared loader.
      const pool = new SharedAssetPool()
      const shared = pool.getSharedSfxChunkLoader({
        fetchPack: async (packId) => buildSyntheticSfxPack(packId),
      })
      await shared.loadPackBytes(pA.packId)
      expect(shared.cachedPackBytes).toBe(pA.bytes)
      pool.clear()
      expect(shared.cachedPackBytes).toBe(0)
      expect(shared.cachedPackCount).toBe(0)
    })

    it('[0x6FB0DD50] loadSoundBuffer skips caching stale decodes after clear/dispose and does not delete a newer in-flight entry', async () => {
      const soundId = 3
      const makeFakeBuf = (length: number): AudioBuffer =>
        ({ length, numberOfChannels: 1, sampleRate: 22050, duration: length / 22050 }) as unknown as AudioBuffer

      // (a) Stale decodeAudioData resolving after dispose() does not re-insert into bufferLru or cachedBytes.
      let resolveStale!: (b: AudioBuffer) => void
      let notifyDecodeStarted!: () => void
      const decodeStarted = new Promise<void>((r) => {
        notifyDecodeStarted = r
      })
      const ctxA = {
        decodeAudioData: () => {
          notifyDecodeStarted()
          return new Promise<AudioBuffer>((resolve) => {
            resolveStale = resolve
          })
        },
      } as unknown as BaseAudioContext
      const loaderA = new SfxChunkLoader({
        fetchPack: async (packId) => buildSyntheticSfxPack(packId),
      })
      expect(loaderA.getEntry(soundId)).not.toBeNull()
      const p1 = loaderA.loadSoundBuffer(soundId, ctxA)
      await decodeStarted
      loaderA.dispose()
      expect(loaderA.getCachedBuffer(soundId)).toBeUndefined()
      resolveStale(makeFakeBuf(111))
      await p1
      expect(loaderA.getCachedBuffer(soundId)).toBeUndefined()
      expect((loaderA as unknown as { cachedBytes: number }).cachedBytes).toBe(0)
      expect((loaderA as unknown as { inFlightDecodes: Map<number, unknown> }).inFlightDecodes.size).toBe(0)

      // (b) Stale decode resolving after clear() + overlapping newer loadSoundBuffer(id)
      // neither poisons cache nor removes the newer in-flight tracking entry.
      const resolvers: Array<(b: AudioBuffer) => void> = []
      const startedResolvers: Array<() => void> = []
      const waitDecode = (idx: number) =>
        new Promise<void>((r) => {
          startedResolvers[idx] = r
        })
      const d0 = waitDecode(0)
      const d1 = waitDecode(1)
      let decodeCalls = 0
      const ctxB = {
        decodeAudioData: () => {
          const idx = decodeCalls
          decodeCalls += 1
          startedResolvers[idx]?.()
          return new Promise<AudioBuffer>((resolve) => {
            resolvers[idx] = resolve
          })
        },
      } as unknown as BaseAudioContext
      const loaderB = new SfxChunkLoader({
        fetchPack: async (packId) => buildSyntheticSfxPack(packId),
      })
      const q1 = loaderB.loadSoundBuffer(soundId, ctxB)
      await d0
      loaderB.clear()
      const q2 = loaderB.loadSoundBuffer(soundId, ctxB)
      await d1
      expect(decodeCalls).toBe(2)

      resolvers[0]!(makeFakeBuf(111))
      await q1
      expect(loaderB.getCachedBuffer(soundId)).toBeUndefined()
      expect((loaderB as unknown as { cachedBytes: number }).cachedBytes).toBe(0)
      expect((loaderB as unknown as { inFlightDecodes: Map<number, unknown> }).inFlightDecodes.size).toBe(1)

      // A third concurrent request must coalesce onto q2 rather than launching a duplicate decode.
      const q3 = loaderB.loadSoundBuffer(soundId, ctxB)
      await Promise.resolve()
      expect(decodeCalls).toBe(2)

      resolvers[1]!(makeFakeBuf(222))
      const [r2, r3] = await Promise.all([q2, q3])
      expect(r2?.length).toBe(222)
      expect(r3?.length).toBe(222)
      expect(loaderB.getCachedBuffer(soundId)?.length).toBe(222)
      expect((loaderB as unknown as { inFlightDecodes: Map<number, unknown> }).inFlightDecodes.size).toBe(0)
    })
  })

  describe('D2Client:0x6FB0EF90 SoundGameInit (MusicReset clears 28-entry resumeBlockFrames)', () => {
    it('[0x6FB0EF90] gameInit clears stale music resumeBlockFrames so a new game restarts at frame 0', () => {
      const rt = new AudioRuntime113c({ rng: new D2Rng(1, 2) })
      rt.gameInit()
      rt.musicStreamer.onEnterArea(1) // Rogue Encampment -> 4673 (music_town_1)
      const [deckA, deckB] = rt.musicStreamer.getDecks()
      const active = !deckA.paused ? deckA : deckB
      active.currentTime = 1.0
      // Trigger resume-block scan (> 125 ticks -> 126 ticks) to record block1 (3002253).
      for (let i = 0; i < 126; i += 1) {
        rt.musicStreamer.soundTick()
      }
      expect(rt.musicStreamer.getResumeBlockFrames(4673)).toBe(3002253)

      rt.gameExit(true)
      rt.gameInit()
      expect(rt.musicStreamer.getResumeBlockFrames(4673)).toBe(0)
      expect(rt.musicStreamer.currentTrackId).toBe(0)

      rt.musicStreamer.onEnterArea(1)
      const [dA2, dB2] = rt.musicStreamer.getDecks()
      const active2 = !dA2.paused ? dA2 : dB2
      expect(active2.currentTime).toBe(0)
    })
  })

  describe('D2Client:0x6FB37F30 UnitSoundPosition (no sub-tile Math.round quantization)', () => {
    it('[0x6FB37F30] preserves fractional sub-tile coordinates across online-session, drainWorldSoundRequests, AudioRuntime, and SkillSoundController', () => {
      // Expected 1.13c client coords: listener (100, 100), unit (100.25, 100) -> x32 delta = 8 -> cx=+4, cy=+2 -> (4, 4, 640).
      expect(unitSoundPosition113c({ x: 100.25, y: 100 }, { x: 100, y: 100 }, 0)).toEqual({
        x: 4,
        y: 4,
        z: 640,
      })

      // 1. OnlineSession listenerPos keeps fractional predictor/self coords.
      const session = new OnlineSession()
      const sessionInternals = session as unknown as {
        predictor: { setPosition(x: number, y: number): void }
        audioRuntime: AudioRuntime113c
      }
      sessionInternals.predictor.setPosition(100.25, 100.5)
      expect(sessionInternals.audioRuntime.records.getListenerPosition()).toEqual({
        x: 100.25,
        y: 100.5,
      })

      // 2. session-event-processor drainWorldSoundRequests passes unrounded listener and unit coords.
      const world = new ClientWorld()
      world.self.x = 100
      world.self.y = 100
      world.pushSoundRequest({ soundId: 4, x: 100.25, y: 100 })
      const playedCalls: { x: number | undefined; y: number | undefined }[] = []
      drainWorldSoundRequests({
        world,
        resolveTargetUnitWorldPos: () => null,
        audioRuntime: {
          playSound: (_id: number, opts?: { x?: number; y?: number }) => {
            playedCalls.push({ x: opts?.x, y: opts?.y })
            return 1
          },
        } as unknown as AudioRuntime113c,
      })
      expect(playedCalls).toEqual([{ x: 4, y: 4 }])

      // 3. AudioRuntime113c.drainWorldRequests preserves fractional req.x/req.y on synthesized unit refs.
      const rt = new AudioRuntime113c({
        rng: new D2Rng(3, 4),
        listenerPos: () => ({ x: 100, y: 100 }),
      })
      const [handle] = rt.drainWorldRequests([
        { soundId: 4, unitId: 77, unitType: 'monster', x: 100.25, y: 100 },
      ])
      expect(handle).toBeGreaterThan(0)
      const rec = rt.records.record(handle!)
      expect(rec?.x).toBe(4)
      expect(rec?.y).toBe(4)

      // 4. SkillSoundController113c.onSkillCastStart preserves fractional worldX/worldY on resolvedUnit.
      const skillUnits: { x: number | undefined; y: number | undefined }[] = []
      const skillCtrl = new SkillSoundController113c({
        playSoundById: (_sid, opts) => {
          if (opts?.unit) skillUnits.push({ x: opts.unit.x, y: opts.unit.y })
          return 1
        },
      })
      // Skill 8 (Inner Sight) has stsound=2241; unitId synthesizes resolvedUnit with worldX/worldY.
      skillCtrl.onSkillCastStart({ skillId: 8, unitId: 9, worldX: 100.25, worldY: 100.75 })
      expect(skillUnits.length).toBeGreaterThan(0)
      expect(skillUnits[0]).toEqual({ x: 100.25, y: 100.75 })
    })
  })

  describe('D2Client:0x6FB38770 StopEventsExcept (raw groupBase comparison & keepId2)', () => {
    it('[0x6FB38770] compares raw row.groupBase against keepId1/keepId2 without normalizing nested group 138->134', () => {
      const store = SoundRecords113c.fromSounds113c({
        rng: new D2Rng(5, 6),
        listenerPos: () => ({ x: 0, y: 0 }),
        sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
      })
      // Verify table facts: 135..138 have groupBase=134; 139..140 have groupBase=138; 143 has groupBase=143.
      expect(SOUNDS_113C[135]!.groupBase).toBe(134)
      expect(SOUNDS_113C[138]!.groupBase).toBe(134)
      expect(SOUNDS_113C[139]!.groupBase).toBe(138)
      expect(SOUNDS_113C[140]!.groupBase).toBe(138)

      const h135 = store.play(135, { a2: 1 })
      const h138 = store.play(138, { a2: 1 })
      const h139 = store.play(139, { a2: 1 })
      const h140 = store.play(140, { a2: 1 })
      const h143 = store.play(143, { a2: 1 })
      const h64 = store.play(64, { a2: 1 }) // outside 72..201
      store.update()

      store.stopEventsExcept113c(138, 143)
      expect(store.record(h139)?.stop).toBe(false)
      expect(store.record(h140)?.stop).toBe(false)
      expect(store.record(h143)?.stop).toBe(false)
      expect(store.record(h135)?.stop).toBe(true)
      expect(store.record(h138)?.stop).toBe(true)
      expect(store.record(h64)?.stop).toBe(false)

      // Sibling StopAmbienceExcept (0x6FB38810, range 52..71) also compares raw groupBase without normalizing args.
      const ambStore = new SoundRecords113c({
        rows: [
          makeTestSoundRow(55, { groupBase: 54, groupSize: 2 }),
          makeTestSoundRow(56, { groupBase: 55, groupSize: 1 }),
          makeTestSoundRow(57, { groupBase: 57, groupSize: 1 }),
        ],
        sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
      })
      const a55 = ambStore.play(55, { a2: 1 })
      const a56 = ambStore.play(56, { a2: 1 })
      const a57 = ambStore.play(57, { a2: 1 })
      ambStore.update()
      ambStore.stopAmbienceExcept113c(55, 0)
      expect(ambStore.record(a55)?.stop).toBe(true)
      expect(ambStore.record(a56)?.stop).toBe(false)
      expect(ambStore.record(a57)?.stop).toBe(true)
    })
  })

  describe('D2Client:0x6FB388B0 StopMusic (preserve in-progress fade-out & apply FadeOut)', () => {
    it('[0x6FB388B0] fadeOutBgm does not reset or extend an active fade-out, and AudioRuntime.stopMusic applies FadeOut', () => {
      const elements: InlineMusicElement[] = []
      const streamer = new MusicStreamer({
        createAudioElement: () => {
          const el = makeInlineMusicElement(4)
          elements.push(el)
          return el
        },
        getMasterVolume: () => 1,
        getMusicVolume: () => 1,
        isMuted: () => false,
      })
      // 4673 (music_town_1) has fadeOut = 125 ticks.
      streamer.playTrack(4673)
      const deckA = elements[0]!
      expect(deckA.paused).toBe(false)

      streamer.fadeOutBgm(false)
      streamer.tick(80)
      expect(deckA.paused).toBe(false)
      const gainAt80 = deckA.volume

      // Calling fadeOutBgm(false) again must NOT reset elapsedTicks=0 for another 125 ticks.
      streamer.fadeOutBgm(false)
      streamer.tick(45) // 80 + 45 === 125 -> fade finishes exactly now!
      expect(deckA.paused).toBe(true)
      expect(deckA.volume).toBe(0)
      expect(gainAt80).toBeGreaterThan(0)

      // AudioRuntime113c.stopMusic() applies FadeOut (non-immediate) and also stops music records 4657..4684.
      const rt = new AudioRuntime113c({ rng: new D2Rng(7, 8) })
      rt.gameInit()
      rt.musicStreamer.playTrack(4673)
      const [dA, dB] = rt.musicStreamer.getDecks()
      const playingDeck = !dA.paused ? dA : dB
      const recMusic = rt.records.play(4673, { a2: 1 })
      rt.stopMusic()
      expect(rt.records.record(recMusic)?.stop).toBe(true)
      expect(playingDeck.paused).toBe(false) // still fading out over 125 ticks
      rt.musicStreamer.tick(125)
      expect(playingDeck.paused).toBe(true)
    })
  })

  describe('D2Client:0x6FB38A70 PlaySound (no D9 pre-roll, no volume->a2=2 coercion, no eager start)', () => {
    it('[0x6FB38A70] keeps a2 independent of volume, allocates pending state without eager start, and never double-rolls RNG on D9 groups', () => {
      // 1. No eager start when constructed without `rows` (new SoundRecords113c vs fromSounds113c).
      const vb = makeRecordingVoiceBackend()
      const noRows = new SoundRecords113c({
        voices: vb.backend,
        rng: new D2Rng(11, 12),
        sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
      })
      const hPending = noRows.play(4)
      expect(hPending).toBeGreaterThan(0)
      expect(noRows.record(hPending)?.state).toBe(0)
      expect(vb.started.length).toBe(0)
      noRows.update()
      expect(noRows.record(hPending)?.state).toBe(1)
      expect(vb.started.length).toBe(1)

      // 2. Passing options.volume does NOT coerce a2=2 (FadeIn still runs; only explicit a2:2 suppresses it).
      const fadeStore = new SoundRecords113c({
        rows: [
          makeTestSoundRow(10, { fadeIn: 10, volume: 200 }),
          makeTestSoundRow(11, { fadeIn: 10, volume: 200 }),
        ],
        sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
      })
      const hFade = fadeStore.play(10, { volume: 128 })
      fadeStore.update()
      expect(fadeStore.record(hFade)?.fading).toBe(true)
      expect(fadeStore.record(hFade)?.vol).toBe(0) // zeroed at StartSound for FadeIn -> 128

      const hSkip = fadeStore.play(11, { volume: 128, a2: 2 })
      fadeStore.update()
      expect(fadeStore.record(hSkip)?.fading).toBe(false)
      expect(fadeStore.record(hSkip)?.vol).toBe(128)

      // 3. D9 unshipped leader (3371 is in D9_UNSHIPPED_SOUND_IDS_SET_113C) with shipped sibling 3372:
      // play() allocates pending handle without touching RNG; update() draws RNG only once.
      const unavail: number[] = []
      const rng = new D2Rng(1, 0)
      const beforeLo = rng.low
      const beforeHi = rng.high
      const d9Store = new SoundRecords113c({
        rows: [
          makeTestSoundRow(3371, { groupSize: 2, groupBase: 3371, volume: 200 }),
          makeTestSoundRow(3372, { groupSize: 1, groupBase: 3371, volume: 200 }),
        ],
        rng,
        sampleFacts: (id) =>
          id === 3372 ? { kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 } : undefined,
        onUnavailable: (id) => unavail.push(id),
      })
      const hD9 = d9Store.play(3371)
      expect(hD9).toBeGreaterThan(0)
      expect(d9Store.record(hD9)?.state).toBe(0)
      expect(rng.low).toBe(beforeLo)
      expect(rng.high).toBe(beforeHi)

      // Advance reference RNG once for pickVariant(3371) with g=2 (1 rand(3) + 1 rand(2)).
      const refRng = new D2Rng(1, 0)
      const avoidDrop = refRng.rand(3) === 0
      const expectedPick = 3371 + refRng.rand(2)
      expect(typeof avoidDrop).toBe('boolean')
      d9Store.update()
      expect(rng.low).toBe(refRng.low)
      expect(rng.high).toBe(refRng.high)
      if (expectedPick === 3371) {
        expect(unavail).toEqual([3371])
        expect(d9Store.record(hD9)).toBeUndefined()
      } else {
        expect(d9Store.record(hD9)?.id).toBe(3372)
      }
    })
  })

  describe('D2Client:0x6FB38C20 DetachUnitFromSound (first-match removal & forceStop)', () => {
    it('[0x6FB38C20] removes only the first matching unit entry per detach and honors forceStop on one-shots', () => {
      const store = new SoundRecords113c({
        rows: [
          makeTestSoundRow(20, { loop: true, compound: -1 }),
          makeTestSoundRow(21, { loop: false, compound: -1 }),
          makeTestSoundRow(22, { loop: true, compound: -1 }),
        ],
        listenerPos: () => ({ x: 0, y: 0 }),
        sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
      })
      const unit = { unitType: 'monster' as const, id: 50, x: 1, y: 0 }

      // Compound reuse attaches `unit` twice to the same record.
      const hLoop1 = store.play(20, { unit })
      const hLoop2 = store.play(20, { unit })
      expect(hLoop2).toBe(hLoop1)
      store.update()
      expect(store.record(hLoop1)?.units).toHaveLength(2)

      // First detachUnitFromSound removes only ONE reference; loop stays active.
      expect(store.detachUnitFromSound(hLoop1, unit, false)).toBe(true)
      expect(store.record(hLoop1)?.units).toHaveLength(1)
      expect(store.record(hLoop1)?.stop).toBe(false)

      // Second detachUnitFromSound removes last reference; loop stops.
      expect(store.detachUnitFromSound(hLoop1, unit, false)).toBe(true)
      expect(store.record(hLoop1)?.units).toHaveLength(0)
      expect(store.record(hLoop1)?.stop).toBe(true)

      // One-shot: forceStop=false lets it finish; forceStop=true stops it.
      const hShot1 = store.play(21, { unit })
      store.play(21, { unit })
      store.update()
      expect(store.stopUnitSound(unit, 21, false)).toBe(1)
      expect(store.record(hShot1)?.units).toHaveLength(1)
      expect(store.stopUnitSound(unit, 21, false)).toBe(1)
      expect(store.record(hShot1)?.units).toHaveLength(0)
      expect(store.record(hShot1)?.stop).toBe(false)

      store.update()
      const hShot2 = store.play(21, { unit: { unitType: 'monster', id: 51, x: 1, y: 0 } })
      store.update()
      expect(store.stopUnitSound({ unitType: 'monster', id: 51, x: 1, y: 0 }, 21, true)).toBe(1)
      expect(store.record(hShot2)?.stop).toBe(true)

      // stopUnitLoopSounds removes only one attachment per call; detachUnitSounds removes all (0x6FAD3120).
      const hLoopA = store.play(22, { unit })
      store.play(22, { unit })
      store.update()
      expect(store.stopUnitLoopSounds(unit)).toBe(1)
      expect(store.record(hLoopA)?.units).toHaveLength(1)
      expect(store.record(hLoopA)?.stop).toBe(false)
      store.play(22, { unit }) // back to 2 attachments
      expect(store.detachUnitSounds(unit, false)).toBe(1)
      expect(store.record(hLoopA)?.units).toHaveLength(0)
      expect(store.record(hLoopA)?.stop).toBe(true)
    })
  })

  describe('D2Client:0x6FB395D0 CircularFrameDistance (pow2 AND vs non-pow2 idiv)', () => {
    it('[0x6FB395D0] uses bitwise AND for power-of-2 stepLen and signed remainder for non-pow2 on negative inputs', () => {
      // Pow2 (8): (-7 & 7) = 1, (7 & 7) = 7 -> min(|6|, |-2|, |-14|) = 2 (unconditional % gave 6).
      expect(footstepCircularDistance113c(-7, 7, 8)).toBe(2)
      expect(footstepCircularDistance113c(7, -7, 8)).toBe(2)
      expect(footstepCircularDistance113c(-1, 0, 16)).toBe(1)
      expect(footstepCircularDistance113c(-8, 0, 8)).toBe(0)

      // Non-pow2 (6): (-7 % 6) = -1, (5 % 6) = 5 -> min(|6|, |0|, |-12|) = 0 (matches cdq/idiv).
      expect(footstepCircularDistance113c(-7, 5, 6)).toBe(0)
      expect(footstepCircularDistance113c(-1, 2, 6)).toBe(3)
      // Non-negative sanity
      expect(footstepCircularDistance113c(1, 7, 8)).toBe(2)
      expect(footstepCircularDistance113c(5, 3, 0)).toBe(0)
    })
  })

  describe('D2Client:0x6FB399A0 ExitGamePlayCutScene (audio teardown, [0x6fbbf2f4] & Classic endgame)', () => {
    it('[0x6FB399A0] tears down audio & resets resume markers, clears expansionDiabloCompleted, and leaves on Classic Act 4 end', () => {
      const session = new OnlineSession()
      session.hudManager.resize(800, 600)
      const internals = session as unknown as {
        charactersValue: readonly CharSummary[]
        selectedCharValue: string | null
        audioRuntime: AudioRuntime113c
        leaveGame: () => Promise<void>
      }
      const classicChar = makeClassicChar()
      internals.charactersValue = [classicChar]
      internals.selectedCharValue = classicChar.name
      let leaveCalls = 0
      internals.leaveGame = async () => {
        leaveCalls += 1
      }
      session.world.difficulty = 0
      session.handleServerEvent({ type: 'LoadAct', act: 0, mapSeed: 0x1234, areaId: 1 })
      session.handleServerEvent({
        type: 'UnitAssign',
        isSelf: true,
        unit: { unitType: 0, id: 1, classId: 4, name: classicChar.name, x: 5000, y: 5000 },
      })

      // Seed active music with a non-zero resume marker, an active sound record, clock > 0, and expansionDiabloCompleted.
      const rt = internals.audioRuntime
      rt.musicStreamer.playTrack(4673)
      const [dA, dB] = rt.musicStreamer.getDecks()
      const activeDeck = !dA.paused ? dA : dB
      activeDeck.currentTime = 1.0
      for (let i = 0; i < 126; i += 1) rt.musicStreamer.soundTick()
      expect(rt.musicStreamer.getResumeBlockFrames(4673)).toBeGreaterThan(0)
      rt.records.play(4)
      rt.soundTick(10)
      const clockBefore = rt.records.now
      session.world.questLog.expansionDiabloCompleted = true

      // Mid-game cutscene (act 2): tears down audio + clears resume markers & expansionDiabloCompleted, sends 0x48, stays in game.
      session.handleServerEvent({ type: 'CanGoToAct', act: 2 })
      expect(rt.musicStreamer.currentTrackId).toBe(0)
      expect(rt.musicStreamer.getResumeBlockFrames(4673)).toBe(0)
      expect(rt.records.records()).toHaveLength(0)
      expect(rt.records.now).toBe(clockBefore)
      expect(session.world.questLog.expansionDiabloCompleted).toBe(false)
      expect(session.getSentCommands().filter((c) => c.type === 'CancelController')).toHaveLength(1)
      expect(leaveCalls).toBe(0)

      // Classic Act 4 endgame: [0x6fbbf2f0] set + CanGoToAct(5) -> clears flag and calls leaveGame() without expansion completeGame.
      session.world.questLog.classicEndgameCompleted = true
      session.world.questLog.classicEndgameTitleFlag = true
      session.handleServerEvent({ type: 'CanGoToAct', act: 5 })
      expect(session.world.questLog.classicEndgameCompleted).toBe(false)
      expect(leaveCalls).toBe(1)
    })
  })

  describe('D2Sound:0x6F9B66F0 OpenStream #10039 (deferred seek on readyState === 0)', () => {
    it('[0x6F9B66F0] defers non-zero seek until loadedmetadata when readyState===0, seeks synchronously when readyState>=1, and cleans up stale listeners', () => {
      const elements: InlineMusicElement[] = []
      const streamer = new MusicStreamer({
        createAudioElement: () => {
          const el = makeInlineMusicElement(0)
          elements.push(el)
          return el
        },
        getMasterVolume: () => 1,
        getMusicVolume: () => 1,
        isMuted: () => false,
      })
      const deckA = elements[0]!
      const deckB = elements[1]!
      const expectedSec = 3002253 / 22050 // town1 (4673) block1

      // 1. readyState === 0: no synchronous seek attempt (no InvalidStateError), seek applied on loadedmetadata.
      streamer.playLevelMusic(1, 1)
      expect(deckA.seekAttempts).toEqual([])
      expect(deckA.currentTime).toBe(0)
      expect(deckA.listenerCount('loadedmetadata')).toBe(1)
      expect(deckA.listenerCount('error')).toBe(1)
      deckA.readyState = 1
      deckA.emit('loadedmetadata')
      expect(deckA.currentTime).toBeCloseTo(expectedSec, 6)
      expect(deckA.listenerCount('loadedmetadata')).toBe(0)
      expect(deckA.listenerCount('error')).toBe(0)

      // 2. readyState >= 1: seek runs synchronously without attaching loadedmetadata listener.
      deckB.readyState = 1
      const wildSec = 3457024 / 22050 // wild (4679) block1
      streamer.playLevelMusic(2, 1)
      expect(deckB.currentTime).toBeCloseTo(wildSec, 6)
      expect(deckB.listenerCount('loadedmetadata')).toBe(0)

      // 3. stop() before loadedmetadata removes listeners and prevents stale seek.
      streamer.stop()
      deckA.readyState = 0
      streamer.playTrack(4673, { blockIndex: 1 })
      expect(deckA.listenerCount('loadedmetadata')).toBe(1)
      streamer.stop()
      expect(deckA.listenerCount('loadedmetadata')).toBe(0)
      expect(deckA.listenerCount('error')).toBe(0)
      deckA.readyState = 1
      deckA.emit('loadedmetadata')
      expect(deckA.currentTime).toBe(0)

      // 4. error before loadedmetadata removes both listeners.
      deckA.readyState = 0
      streamer.playTrack(4673, { blockIndex: 1 })
      expect(deckA.listenerCount('loadedmetadata')).toBe(1)
      deckA.emit('error')
      expect(deckA.listenerCount('loadedmetadata')).toBe(0)
      expect(deckA.listenerCount('error')).toBe(0)

      // 5. Reassigning a paused deck (and swapping away before loadedmetadata) removes stale listeners.
      deckA.readyState = 0
      deckB.readyState = 0
      streamer.playTrack(4673, { blockIndex: 1 })
      deckA.paused = true
      streamer.playTrack(4679, { blockIndex: 1 })
      expect(deckA.listenerCount('loadedmetadata')).toBe(0)
      expect(deckB.listenerCount('loadedmetadata')).toBe(1)
      deckB.readyState = 1
      deckB.emit('loadedmetadata')
      expect(deckB.currentTime).toBeCloseTo(wildSec, 6)
    })

    it('[0x6F9B66F0] ignores a pre-captured stale loadedmetadata callback after stop/swap and preserves deferred seek across NotAllowedError + unlock', async () => {
      const elements: InlineMusicElement[] = []
      const streamer = new MusicStreamer({
        createAudioElement: () => {
          const el = makeInlineMusicElement(0)
          elements.push(el)
          return el
        },
        getMasterVolume: () => 1,
        getMusicVolume: () => 1,
        isMuted: () => false,
      })
      const deckA = elements[0]!
      const captured: Array<(ev?: unknown) => void> = []
      const origAdd = deckA.addEventListener.bind(deckA)
      deckA.addEventListener = (type, cb) => {
        if (type === 'loadedmetadata') captured.push(cb)
        origAdd(type, cb)
      }
      const townSec = 3002253 / 22050 // town1 (4673) block1

      // 1. Capture loadedmetadata callback, stop(), swap to another track on deckA, then fire stale callback.
      streamer.playTrack(4673, { blockIndex: 1 })
      expect(captured).toHaveLength(1)
      const staleAfterStop = captured[0]!
      streamer.stop()
      deckA.readyState = 1
      streamer.playTrack(4679, { blockIndex: 0 })
      deckA.currentTime = 12.5
      staleAfterStop()
      expect(deckA.currentTime).toBe(12.5)

      // 2. Same trackId with bumped seekToken (re-starting deckA on block 0): stale block-1 callback must be ignored.
      streamer.stop()
      deckA.readyState = 0
      streamer.playTrack(4673, { blockIndex: 1 })
      expect(captured).toHaveLength(2)
      const staleSameTrack = captured[1]!
      deckA.paused = true
      deckA.readyState = 1
      streamer.playTrack(4673, { blockIndex: 0 })
      deckA.currentTime = 7.25
      staleSameTrack()
      expect(deckA.currentTime).toBe(7.25)

      // 3. NotAllowedError holds the deck without clearing the pending deferred seek; unlock() resumes and applies it.
      streamer.stop()
      deckA.readyState = 0
      const origPlay = deckA.play.bind(deckA)
      let blockNext = true
      let playCalls = 0
      deckA.play = () => {
        playCalls += 1
        if (blockNext) {
          blockNext = false
          const err = new Error('Autoplay blocked')
          err.name = 'NotAllowedError'
          return Promise.reject(err)
        }
        return origPlay()
      }
      streamer.playTrack(4673, { blockIndex: 1 })
      await Promise.resolve()
      await Promise.resolve()
      expect(playCalls).toBe(1)
      expect(deckA.listenerCount('loadedmetadata')).toBe(1)

      streamer.unlock()
      await Promise.resolve()
      await Promise.resolve()
      expect(playCalls).toBe(2)
      expect(deckA.paused).toBe(false)
      expect(deckA.listenerCount('loadedmetadata')).toBe(1)

      deckA.readyState = 1
      deckA.emit('loadedmetadata')
      expect(deckA.currentTime).toBeCloseTo(townSec, 6)
      expect(deckA.listenerCount('loadedmetadata')).toBe(0)
    })
  })

  describe('D2Sound:0x6F9B7510 FadeOutGlobalVolume #10023 (180 ms masterGain ramp on gameExit)', () => {
    it('[0x6F9B7510] ramps masterGain linearly to 0 over 180 ms, defers WebAudio source stop, restores after completion, and cancels on gameInit/dispose', async () => {
      expect(GLOBAL_EXIT_FADE_OUT_MS_113C).toBe(180)
      const harness = createInlineAudioContextHarness()
      const g = globalThis as { AudioContext?: unknown; Audio?: unknown }
      const prevCtx = g.AudioContext
      const prevAudio = g.Audio
      const createdDecks: InlineMusicElement[] = []
      class InlineAudioCtor {
        constructor() {
          const el = makeInlineMusicElement(4)
          createdDecks.push(el)
          return el as unknown as InlineAudioCtor
        }
      }
      g.AudioContext = harness.Ctor
      g.Audio = InlineAudioCtor
      vi.useFakeTimers()
      try {
        const fakeBuf = { numberOfChannels: 1, length: 4800, sampleRate: 48000, duration: 0.1 } as unknown as AudioBuffer
        const sharedLoader = new SfxChunkLoader({
          fetchPack: async (packId) => buildSyntheticSfxPack(packId),
        })
        await sharedLoader.loadPackBytes('sfx-skills-common')
        sharedLoader.getCachedBuffer = (id: number) => (id === 4 ? fakeBuf : undefined)
        const rt = new AudioRuntime113c({ rng: new D2Rng(9, 10), loader: sharedLoader })
        rt.unlock()
        const ctx = harness.instances[0]!
        const masterGain = ctx.gainNodes[0]!
        rt.gameInit()
        ctx.currentTime = 2.0

        rt.playUi(4)
        rt.soundTick(0)
        rt.musicStreamer.playTrack(4673)
        expect(ctx.sources).toHaveLength(1)
        const bgmDeck = createdDecks.find((d) => !d.paused)!
        masterGain.gain.ops.length = 0

        // gameExit schedules 180 ms linear ramp from 1 -> 0 and stops SFX source at t + 0.18.
        rt.gameExit()
        expect(rt.records.records()).toHaveLength(0)
        expect(rt.musicStreamer.currentTrackId).toBe(0)
        expect(bgmDeck.paused).toBe(false) // still feeding masterGain through ramp
        expect(ctx.sources[0]!.stopCalls).toEqual([2.18])
        expect(masterGain.gain.ops).toContainEqual({ op: 'setValueAtTime', value: 1, time: 2.0 })
        expect(masterGain.gain.ops).toContainEqual({ op: 'linearRampToValueAtTime', value: 0, time: 2.18 })

        // Advancing 180 ms halts the deferred BGM deck and restores masterGain to 1 (#10061(255)).
        vi.advanceTimersByTime(180)
        expect(bgmDeck.paused).toBe(true)
        expect(masterGain.gain.value).toBe(1)

        // gameInit during an active fade cancels timer, flushes deferred voice, and restores masterGain to 1.
        rt.gameInit()
        ctx.currentTime = 5.0
        rt.playUi(4)
        rt.soundTick(0)
        rt.gameExit()
        expect(ctx.sources[1]!.stopCalls).toEqual([5.18])
        rt.gameInit()
        expect(ctx.sources[1]!.stopCalls).toEqual([5.18, 0])
        expect(masterGain.gain.value).toBe(1)

        // dispose() exits immediately without scheduling a fade ramp and does NOT dispose an injected loader.
        masterGain.gain.ops.length = 0
        rt.dispose()
        expect(ctx.closed).toBe(true)
        expect(masterGain.gain.ops.some((o) => o.op === 'linearRampToValueAtTime')).toBe(false)
        expect(sharedLoader.hasCachedPack('sfx-skills-common')).toBe(true)

        // An owned loader IS disposed on dispose().
        const ownedRt = new AudioRuntime113c({ rng: new D2Rng(13, 14) })
        const ownedInternals = ownedRt as unknown as {
          loader: { fetchPackFn: (id: string) => Promise<Uint8Array> }
        }
        ownedInternals.loader.fetchPackFn = async (id) => buildSyntheticSfxPack(id)
        await ownedRt.loader.loadPackBytes('sfx-skills-common')
        expect(ownedRt.loader.hasCachedPack('sfx-skills-common')).toBe(true)
        ownedRt.dispose()
        expect(ownedRt.loader.hasCachedPack('sfx-skills-common')).toBe(false)
      } finally {
        vi.useRealTimers()
        if (prevCtx === undefined) delete g.AudioContext
        else g.AudioContext = prevCtx
        if (prevAudio === undefined) delete g.Audio
        else g.Audio = prevAudio
      }
    })
  })
})

function makeClusterCLevelView(
  areaId: number,
  floors: readonly LevelDrawItem[],
  cellsX = 4,
  cellsY = 4,
): LevelView {
  const subW = cellsX * 5
  const subH = cellsY * 5
  return {
    id: areaId,
    areaId,
    levelId: areaId,
    act: 0,
    seed: 1,
    difficulty: 0,
    originX: 0,
    originY: 0,
    subOriginX: 0,
    subOriginY: 0,
    width: subW,
    height: subH,
    subWidth: subW,
    subHeight: subH,
    tileOriginX: 0,
    tileOriginY: 0,
    tileWidth: cellsX - 1,
    tileHeight: cellsY - 1,
    cellsX,
    cellsY,
    gridWidth: subW,
    gridHeight: subH,
    isoOriginX: subH * 16,
    isoOriginY: 0,
    collision: new Uint16Array(subW * subH),
    collisionMasks: new Uint16Array(subW * subH),
    blocked: new Uint8Array(subW * subH),
    walkable: new Uint8Array(subW * subH).fill(1),
    floors,
    shadows: [],
    walls: [],
    roofs: [],
    entrances: [],
    warps: [],
    landmarks: [],
    rooms: [
      {
        index: 0,
        areaId,
        tileX: 0,
        tileY: 0,
        tileW: cellsX,
        tileH: cellsY,
        localTileX: 0,
        localTileY: 0,
        subX: 0,
        subY: 0,
        subW,
        subH,
        worldSubX: 0,
        worldSubY: 0,
        revealed: true,
      },
    ],
    spawnX: 5,
    spawnY: 5,
    automap: { layerId: 1, levelTypeId: 1, floors: [], walls: [], objects: [], extras: [] },
  } as unknown as LevelView
}

function makeClusterCFrontendRenderer() {
  const frontendDir = join(process.cwd(), 'public', 'ui', 'frontend')
  const manifest = JSON.parse(readFileSync(join(frontendDir, 'manifest.json'), 'utf8')) as FrontendManifest
  const fontMetas = JSON.parse(readFileSync(join(frontendDir, 'fonts', 'metrics.json'), 'utf8'))
  const draws: Array<{ key: string; sx: number; sy: number; dx: number; dy: number }> = []
  const fills: Array<{ style: string; x: number; y: number; w: number; h: number }> = []
  const fakeCtx = {
    imageSmoothingEnabled: false,
    fillStyle: '',
    clearRect: () => {},
    save: () => {},
    restore: () => {},
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ style: String(this.fillStyle), x, y, w, h })
    },
    drawImage: (img: { id: string }, sx: number, sy: number, _sw?: number, _sh?: number, dx?: number, dy?: number) => {
      draws.push({
        key: img.id,
        sx: dx === undefined ? 0 : sx,
        sy: dy === undefined ? 0 : sy,
        dx: dx ?? sx,
        dy: dy ?? sy,
      })
    },
  }
  const canvas = {
    getContext: () => fakeCtx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLCanvasElement
  const state = createInitialFlowState()
  const renderer = new FrontendRenderer(canvas, state)
  renderer.manifest = manifest
  renderer.fontMetas = fontMetas
  renderer.ready = true
  return { renderer, state, draws, fills, fontMetas }
}

describe('Cluster C — Weather, Frontend & Disconnect', () => {
  describe('D2Client:0x6FAC3CE0 DrawFloorTile (rcFloorClip & dwFlags 0x408)', () => {
    it('[0x6FAC3CE0] uses half-open rcFloorClip [-80, -80, W+80, H-47) (2D) / [-125, -110, W+110, H-47) (persp) and skips tileFlags & 0x408', () => {
      expect(FLOOR_TILE_SKIP_FLAGS_113C).toBe(0x408)
      expect(floorClipRect113c(800, 600, false)).toEqual({ xmin: -80, ymin: -80, xmax: 880, ymax: 553 })
      expect(floorClipRect113c(800, 600, true)).toEqual({ xmin: -125, ymin: -110, xmax: 910, ymax: 553 })

      const c = new WeatherController({ rng: new D2Rng(1, 2) })
      c.setAssets(loadWeatherManifest())
      c.onGameInit()
      c.onLoadAct(1)
      c.setOverride('rain')
      const floorPass = vi.spyOn(c.sim, 'floorPass')
      const originX = 100
      const originY = 200
      const tile = (sx: number, sy: number, extra: Partial<WeatherFloorTile> = {}): WeatherFloorTile => ({
        worldX: originX + sx - FLOOR_TILE_HALF_WIDTH,
        worldY: originY + sy,
        type: 0,
        materialFlags: DT1_MATERIAL_WATER,
        ...extra,
      })
      c.beginFrame({
        levelId: 1,
        tick: 1,
        camX: originX + 400,
        camY: originY + 300,
        width: 800,
        height: 600,
        period: PeriodOfDay.Day,
        worldDrawn: true,
        fps: 25,
        floorTiles: [
          tile(-80, -80),
          tile(-81, 0),
          tile(879, 552),
          tile(880, 0),
          tile(0, -81),
          tile(0, 553),
          tile(10, 10, { tileFlags: 0x008, type: undefined, materialFlags: undefined }),
          tile(20, 20, { tileFlags: 0x400, type: undefined, materialFlags: undefined }),
          tile(30, 30, { tileFlags: 0x408, type: undefined, materialFlags: undefined }),
          tile(40, 40, { tileFlags: 0x100 }),
        ],
      })
      expect(floorPass).toHaveBeenCalledTimes(1)
      const visible = floorPass.mock.calls[0]![0]
      expect(visible.map((t) => [t.sx, t.sy])).toEqual([
        [-80, -80],
        [879, 552],
        [40, 40],
      ])
    })

    it('[0x6FAC3CE0] buildIsoMapScene skips drawing floor tiles with tileFlags & 0x400 while stamping collision', () => {
      const dt1 = decodeDt1(
        buildSingleBlockDt1({
          blockFormat: 1,
          fileOffset: 20,
          blockBytes: new Array<number>(256).fill(1),
          tileWidth: 160,
          tileHeight: -80,
        }),
      ) as Dt1
      const ds1: Ds1 = {
        version: 18,
        width: 1,
        height: 1,
        act: 1,
        substitutionType: 0,
        wallLayers: 0,
        floorLayers: 1,
        objects: [],
        npcPathOffset: null,
        cells: [
          [
            {
              walls: [],
              floors: [
                {
                  prop1: 1,
                  sequence: 0,
                  style: 0,
                  unknown1: 0,
                  unknown2: 0,
                  hidden: false,
                  unwalkable: true,
                  collisionFlags: 0x01,
                  tileFlags: (1 << 14) | 0x400,
                },
              ],
              shadows: [],
              substitutions: [],
              dt1Mask: 1,
            },
          ],
        ],
      }
      const scene = buildIsoMapScene(ds1, [dt1], 0)
      expect(scene.floors).toHaveLength(0)
      expect(scene.blocked[0]).toBe(1)
    })
  })

  describe('D2Client:0x6FAC4050 DrawFloors (DrawEdges, FloorFilter, layer passes)', () => {
    it('[0x6FAC4050] matches retail Levels.bin DrawEdges (22 levels) and FloorFilter (6 zero levels) across all 136 levels', () => {
      const drawEdgesIds: number[] = []
      const floorFilterOffIds: number[] = []
      for (let id = 1; id <= 136; id += 1) {
        const def = CANONICAL_LEVEL_LIGHTING[id]!
        if (def.drawEdges) drawEdgesIds.push(id)
        if (!def.floorFilter) floorFilterOffIds.push(id)
        expect(shouldApplyFloorFilter113c(id, 1)).toBe(def.floorFilter)
        expect(shouldApplyFloorFilter113c(id, 2)).toBe(false)
      }
      expect(drawEdgesIds).toEqual([
        2, 3, 4, 5, 6, 7, 17, 38,
        40, 41, 42, 43, 44, 45, 46,
        79, 80, 81, 82, 83,
        134, 136,
      ])
      expect(floorFilterOffIds).toEqual([110, 111, 112, 117, 120, 121])
      expect(floorEdgeMargins113c(false)).toEqual({ min: 30, max: 25 })
      expect(floorEdgeMargins113c(true)).toEqual({ min: 33, max: 23 })
      expect(FLOOR_EDGE_STAMP_COUNT_113C).toBe(3)
      expect(actDefaultFloorTileSpec113c(1)).toEqual({ style: 0, sequence: 0 })
      expect(actDefaultFloorTileSpec113c(2)).toEqual({ style: 0, sequence: 1 })
      expect(actDefaultFloorTileSpec113c(3)).toEqual({ style: 29, sequence: 12 })
      expect(actDefaultFloorTileSpec113c(4)).toBeNull()
      expect(actDefaultFloorTileSpec113c(5)).toBeNull()

      expect(shouldDrawFloorEdges113c(2, 0, 800, 600)).toBe(true)
      expect(shouldDrawFloorEdges113c(2, 1, 800, 600)).toBe(false)
      expect(shouldDrawFloorEdges113c(2, 2, 800, 600)).toBe(false)
      expect(shouldDrawFloorEdges113c(2, 3, 800, 600)).toBe(false)
      expect(shouldDrawFloorEdges113c(2, 0, 640, 480)).toBe(false)
      expect(shouldDrawFloorEdges113c(1, 0, 800, 600)).toBe(false)
    })

    it('[0x6FAC4050] emits layer-1 floors before layer-2, gates 800x600 edge-fill on panelMode == 0 and DrawEdges, and toggles RGBA GL_LINEAR/GL_NEAREST', () => {
      const mkFloor = (
        cellX: number,
        cellY: number,
        floorLayer: number,
        style: number,
        sequence: number,
        tileFlags?: number,
      ): LevelDrawItem =>
        ({
          x: (cellX - cellY) * 80 + 320,
          y: (cellX + cellY) * 40,
          cellX,
          cellY,
          library: 0,
          tile: style * 10 + sequence,
          frameIndex: style * 10 + sequence,
          type: 0,
          style,
          sequence,
          floorLayer,
          ...(tileFlags !== undefined ? { tileFlags } : {}),
          dt1Path: 'test.dt1',
          placement: { act: 1, page: 0, x: 0, y: 0, width: 160, height: 80 },
          blockCount: 1,
        }) as unknown as LevelDrawItem

      const lv = makeClusterCLevelView(2, [
        mkFloor(0, 0, 2, 5, 5),
        mkFloor(0, 0, 1, 0, 0),
        mkFloor(1, 0, 1, 0, 0, (1 << 14) | 0x400),
      ])
      const srcClosed = new ClientWorldSceneSource(
        () => ({
          tick: 1,
          actId: 1,
          levelId: 2,
          playerSubX: 2,
          playerSubY: 2,
          leftPanelOpen: false,
          rightPanelOpen: false,
          ambient: null,
          levelView: lv,
          neighbourLevelViews: [],
          units: [],
        }),
        '800x600',
      )
      const snap = srcClosed.buildFrameSnapshot(0)
      expect(snap.floorQuads[0]!.cellX).toBe(0)
      expect(snap.floorQuads[0]!.floorFilter).toBe(true)
      expect(snap.floorQuads[1]!.cellX).toBe(0)
      expect(snap.floorQuads[1]!.floorFilter).toBe(false)
      expect(snap.floorQuads.some((q) => q.cellX === 1 && q.cellY === 0)).toBe(false)
      const sortCells = (qs: ReadonlyArray<{ readonly cellX: number; readonly cellY: number }>): Array<readonly [number, number]> =>
        qs.map((q) => [q.cellX, q.cellY] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1])
      const edgeQuads = snap.floorQuads.filter((q) => q.cellX < 0 || q.cellY < 0 || q.cellX >= 4 || q.cellY >= 4)
      // min=(0,0), max=(0,0), pCell=(0,0): negX -> (-1, 0..-2), negY -> (0..-2, -1); posX/posY fall inside [0..3].
      expect(sortCells(edgeQuads)).toEqual([
        [-2, -1],
        [-1, -2],
        [-1, -1],
        [-1, 0],
        [0, -1],
      ])
      expect(edgeQuads.every((q) => q.floorFilter === true)).toBe(true)

      // All 4 borders triggered with asymmetric player cell (2, 1) on a 4x4 grid (0x6FAC434A..0x6FAC43BA):
      // negX: (-1, 1 - 0..2), posX: (4, 1 + 0..2), negY: (2 - 0..2, -1), posY: (2 + 0..2, 4).
      const lvAllEdges = makeClusterCLevelView(
        2,
        [mkFloor(0, 0, 1, 0, 0), mkFloor(3, 3, 1, 0, 0)],
        4,
        4,
      )
      const srcAllEdges = new ClientWorldSceneSource(
        () => ({
          tick: 1,
          actId: 1,
          levelId: 2,
          playerSubX: 10,
          playerSubY: 5,
          leftPanelOpen: false,
          rightPanelOpen: false,
          ambient: null,
          levelView: lvAllEdges,
          neighbourLevelViews: [],
          units: [],
        }),
        '800x600',
      )
      const allEdgeQuads = srcAllEdges
        .buildFrameSnapshot(0)
        .floorQuads.filter((q) => q.cellX < 0 || q.cellY < 0 || q.cellX >= 4 || q.cellY >= 4)
      expect(sortCells(allEdgeQuads)).toEqual([
        [-1, -1],
        [-1, 0],
        [-1, 1],
        [0, -1],
        [1, -1],
        [2, -1],
        [2, 4],
        [3, 4],
        [4, 1],
        [4, 2],
        [4, 3],
        [4, 4],
      ])
      expect(allEdgeQuads.every((q) => q.floorFilter === true)).toBe(true)

      const srcPanel = new ClientWorldSceneSource(
        () => ({
          tick: 1,
          actId: 1,
          levelId: 2,
          playerSubX: 2,
          playerSubY: 2,
          leftPanelOpen: true,
          rightPanelOpen: false,
          ambient: null,
          levelView: lv,
          neighbourLevelViews: [],
          units: [],
        }),
        '800x600',
      )
      const snapPanel = srcPanel.buildFrameSnapshot(0)
      expect(
        snapPanel.floorQuads.filter((q) => q.cellX < 0 || q.cellY < 0 || q.cellX >= 4 || q.cellY >= 4),
      ).toHaveLength(0)

      // SpriteRenderer.applyAtlasFilter toggles GL_LINEAR / GL_NEAREST on RGBA only, never indexed R8.
      const texOps: Array<{ tex: WebGLTexture | null; pname: number; param: number }> = []
      let flushes = 0
      const fakeGl = {
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        LINEAR: 0x2601,
        NEAREST: 0x2600,
        bound: null as WebGLTexture | null,
        bindTexture(_target: number, tex: WebGLTexture | null) {
          this.bound = tex
        },
        texParameteri(_target: number, pname: number, param: number) {
          texOps.push({ tex: this.bound, pname, param })
        },
      }
      const stub = {
        gl: fakeGl,
        linearFilteredTextures: new WeakSet<WebGLTexture>(),
        flush: () => {
          flushes += 1
        },
        bindTextureOnCurrentUnit: (tex: WebGLTexture) => {
          fakeGl.bindTexture(fakeGl.TEXTURE_2D, tex)
        },
      }
      const apply = (
        SpriteRenderer.prototype as unknown as {
          applyAtlasFilter(this: typeof stub, page: AtlasHandle, floorFilter: boolean | undefined): void
        }
      ).applyAtlasFilter
      const rgbaTex = { id: 'rgba' } as unknown as WebGLTexture
      const idxTex = { id: 'idx' } as unknown as WebGLTexture
      const rgbaPage: AtlasHandle = { texture: rgbaTex, width: 64, height: 64, indexed: false }
      const idxPage: AtlasHandle = { texture: idxTex, width: 64, height: 64, indexed: true }
      apply.call(stub, idxPage, true)
      expect(texOps).toHaveLength(0)
      apply.call(stub, rgbaPage, true)
      expect(flushes).toBe(1)
      expect(texOps.map((o) => o.param)).toEqual([fakeGl.LINEAR, fakeGl.LINEAR])
      apply.call(stub, rgbaPage, true)
      expect(flushes).toBe(1)
      apply.call(stub, rgbaPage, false)
      expect(flushes).toBe(2)
      expect(texOps.slice(2).map((o) => o.param)).toEqual([fakeGl.NEAREST, fakeGl.NEAREST])
    })
  })

  describe('D2Client:0x6FAF2C70 / 0x6FAF3710 / 0x6FAF3A70 DrawCongratz (Classic vs Expansion)', () => {
    it('[0x6FAF2C70] tags expansion flag on GameCompletion113c and places Classic title at y=277 vs Expansion y=357', () => {
      const exp = computeGameCompletion113c(0, {
        name: 'Ares',
        charClass: 4,
        hardcore: false,
        expansion: true,
        progression: 0,
      })
      const cls = computeClassicGameCompletion113c(0, {
        name: 'Ares',
        charClass: 4,
        hardcore: false,
        expansion: false,
        progression: 0,
      })
      expect(exp.expansion).toBe(true)
      expect(cls.expansion).toBe(false)
      expect(cls.titleLine).toBe('Sir Ares')
      expect(getEndGameLayout113c(false).nameBottom).toBe(187)
      expect(getEndGameLayout113c(false).titleBottom).toBe(277)
      expect(getEndGameLayout113c(true).nameBottom).toBe(187)
      expect(getEndGameLayout113c(true).titleBottom).toBe(357)
    })

    it('[0x6FAF3710] draws Classic static text rows 62 / 107 (#5099) / 232 (plus offsetY=60) and omits #5099 in Expansion', () => {
      const clsLayout = getEndGameLayout113c(false)
      const expLayout = getEndGameLayout113c(true)
      expect(clsLayout).toEqual(END_GAME_CLASSIC_LAYOUT_113C)
      expect([clsLayout.congratsBottom, clsLayout.vanquishedBottom, clsLayout.knownAsBottom]).toEqual([62, 107, 232])
      expect([expLayout.congratsBottom, expLayout.vanquishedBottom, expLayout.knownAsBottom]).toEqual([100, null, 272])

      const { renderer, state, draws, fills, fontMetas } = makeClusterCFrontendRenderer()
      for (const key of END_GAME_CLASSIC_UI_IMAGES_113C) {
        renderer.images.set(key, { id: key, width: 640, height: 480 } as unknown as HTMLImageElement)
      }
      state.stage = 'end_game'
      state.endGame = { nameLine: 'Ares', titleLine: 'Sir Ares', expansion: false, pressed: false }
      renderer.render(0)

      expect(fills[0]).toEqual({ style: '#000000', x: 0, y: 0, w: 800, h: 600 })
      expect(draws[0]).toEqual({ key: 'endgame/endgame.png', sx: 0, sy: 0, dx: 80, dy: 60 })
      const h42 = fontMetas.font42.glyphs[65].frameH as number
      const goldRows = [...new Set(draws.filter((d) => d.key === 'endgame/classic-font42-c4.png').map((d) => d.dy))]
      expect(goldRows).toEqual([60 + 62 - h42, 60 + 107 - h42, 60 + 187 - h42, 60 + 232 - h42, 60 + 277 - h42])
    })

    it('[0x6FAF3A70] stitches 8-frame Classic endgame.dc6 with bottom 479 (frames 2/3) vs 480 (frames 6/7), centers OK hitbox, and fails fast if assets missing', () => {
      const dims: Array<readonly [number, number]> = [
        [256, 256], [64, 256], [256, 224], [64, 224],
        [256, 256], [64, 256], [256, 224], [64, 224],
      ]
      const frames = dims.map(([width, height], idx) => {
        const indices = new Uint8Array(width * height).fill(idx + 1)
        const mask = new Uint8Array(width * height).fill(1)
        return { width, height, offsetX: 0, offsetY: 0, indices, mask }
      })
      const sheet = { groups: [{ frames }] } as unknown as SpriteSheet
      const stitched = stitchClassicEndgame640x480(sheet)
      expect(stitched.length).toBe(640 * 480)
      const px = (x: number, y: number) => stitched[y * 640 + x]
      expect(px(0, 0)).toBe(1)
      expect(px(256, 0)).toBe(2)
      expect(px(0, 254)).toBe(1)
      expect(px(0, 255)).toBe(3)
      expect(px(0, 478)).toBe(3)
      expect(px(0, 479)).toBe(0)
      expect(px(256, 255)).toBe(4)
      expect(px(256, 479)).toBe(0)
      expect(px(320, 0)).toBe(5)
      expect(px(576, 0)).toBe(6)
      expect(px(320, 255)).toBe(5)
      expect(px(320, 256)).toBe(7)
      expect(px(320, 479)).toBe(7)
      expect(px(576, 256)).toBe(8)
      expect(px(576, 479)).toBe(8)

      expect(getEndGameAssets113c(false).bgKey).toBe('endgame/endgame.png')
      expect(getEndGameAssets113c(true).bgKey).toBe('endgame/endgame2.png')

      // Missing Classic assets must throw (never silently fall back to endgame2.png).
      const missing = makeClusterCFrontendRenderer()
      for (const key of END_GAME_UI_IMAGES_113C) {
        missing.renderer.images.set(key, { id: key, width: 800, height: 600 } as unknown as HTMLImageElement)
      }
      missing.state.stage = 'end_game'
      missing.state.endGame = { nameLine: 'Ares', titleLine: 'Sir Ares', expansion: false, pressed: false }
      expect(() => missing.renderer.render(0)).toThrow(/endgame\/endgame\.png/)

      // Classic OK hitbox is offset by (80, 60) -> x in [352..448], y in [428..460].
      const h = makeClusterCFrontendRenderer()
      for (const key of END_GAME_CLASSIC_UI_IMAGES_113C) {
        h.renderer.images.set(key, { id: key, width: 640, height: 480 } as unknown as HTMLImageElement)
      }
      h.state.stage = 'end_game'
      h.state.endGame = { nameLine: 'Ares', titleLine: 'Sir Ares', expansion: false, pressed: false }
      let done = 0
      h.renderer.onEndGameDone = () => {
        done += 1
      }
      h.renderer.handleMouseDown(400, 500) // expansion-only Y, outside Classic [428..460]
      expect(h.state.endGame.pressed).toBe(false)
      h.renderer.handleMouseDown(400, 444)
      expect(h.state.endGame.pressed).toBe(true)
      h.renderer.handleMouseUp(400, 444)
      expect(done).toBe(1)
    })
  })

  describe('D2Client:0x6FAF3420 DrawDisconnectError & 0x6FAF3A40 modal loop', () => {
    it('[0x6FAF3420] selects font42 when w < viewW - 40 else font30 wrapped to 600px at 200 + 2*i*lineHeight, and counts down 600 frames ignoring input', () => {
      expect(DISCONNECT_ERROR_Y_113C).toBe(200)
      expect(DISCONNECT_ERROR_SINGLE_LINE_MARGIN_113C).toBe(40)
      expect(DISCONNECT_ERROR_WRAP_WIDTH_113C).toBe(600)
      expect(DISCONNECT_ERROR_FRAMES_113C).toBe(600)

      const short = computeDisconnectErrorLayout113c(
        'Short',
        800,
        () => 759,
        () => ['Short'],
        30,
      )
      expect(short).toEqual({ font: 'font42', color: 0, lines: [{ text: 'Short', x: 20, yBottom: 200 }] })

      const wrapped = computeDisconnectErrorLayout113c(
        'Boundary 760',
        800,
        (text, font) => (font === 'font42' ? 760 : text.length * 10),
        (_text, maxW) => {
          expect(maxW).toBe(600)
          return ['LineOne', 'LineTwo', 'L3']
        },
        30,
      )
      expect(wrapped).toEqual({
        font: 'font30',
        color: 0,
        lines: [
          { text: 'LineOne', x: 365, yBottom: 200 },
          { text: 'LineTwo', x: 365, yBottom: 260 },
          { text: 'L3', x: 390, yBottom: 320 },
        ],
      })

      const { renderer, state, fills } = makeClusterCFrontendRenderer()
      for (const key of ['fonts/font42-c0.png', 'fonts/font30-c0.png']) {
        renderer.images.set(key, { id: key, width: 256, height: 256 } as unknown as HTMLImageElement)
      }
      state.stage = 'disconnect_error'
      state.disconnectError = {
        errorCode: 7,
        stringId: 5357,
        message: 'Your connection has been interrupted',
        remainingFrames: 3,
        returnTarget: 'lobby',
      }
      let prevented = false
      renderer.handleKeyDown({
        key: 'Escape',
        repeat: false,
        preventDefault: () => {
          prevented = true
        },
      } as unknown as KeyboardEvent)
      renderer.handleMouseDown(400, 300)
      renderer.handleMouseUp(400, 300)
      expect(prevented).toBe(true)
      expect(state.disconnectError.remainingFrames).toBe(3)

      const finished: number[] = []
      renderer.onDisconnectErrorDone = (_st, err) => finished.push(err.errorCode)
      renderer.render(0)
      expect(state.disconnectError?.remainingFrames).toBe(2)
      expect(fills[0]).toEqual({ style: '#000000', x: 0, y: 0, w: 800, h: 600 })
      expect(finished).toHaveLength(0)
      renderer.render(0) // same timestamp/tick still draws & decrements
      expect(state.disconnectError?.remainingFrames).toBe(1)
      expect(finished).toHaveLength(0)
      renderer.render(0)
      expect(state.disconnectError).toBeNull()
      expect(finished).toEqual([7])

      state.disconnectError = {
        errorCode: 7,
        stringId: 5357,
        message: 'x',
        remainingFrames: 10,
        returnTarget: 'lobby',
      }
      returnToLoginAfterSessionLoss(state, 'lost')
      expect(state.disconnectError).toBeNull()
    })
  })

  describe('D2Client:0x6FAF3550 SetDisconnectError', () => {
    it('[0x6FAF3550] keeps BNCS/MCP alive on D2GS drop, closes automap/panels, guards re-entry & endgame, clamps >=29 to 9, and forwards 0xB4 errorCode', async () => {
      const realm = createFakeRealm({ characters: 1 })
      const clock = new FakeClock(1000)
      const minimap = {
        visible: true,
        closeSinglePlayerMapSession113c: vi.fn(),
      }
      const session = new OnlineSession({
        settingsStore: createSettingsStore(),
        flowFactory: (cfg) => createD2OnlineFlow({ ...cfg, resolver: realm.resolver, clock }),
        minimap: minimap as unknown as import('../../src/client/ui/minimap.ts').Minimap,
      })
      const gameErrors: GameDisconnectErrorEvent[] = []
      const lost: string[] = []
      session.onGameDisconnectError((ev) => gameErrors.push(ev))
      session.onSessionLost((ev) => lost.push(ev.reason))

      await session.login({ username: 'u', password: 'p' })
      await session.selectCharacter('d2webbot_sorc')
      await session.enterGame({ mode: 'create', spec: { name: 'g1', difficulty: 0 } })
      minimap.visible = true

      // S2C 0xB4 reason 17 -> errorCode 20; Expansion overrides 5364 -> 21794.
      session.handleServerEvent({ type: 'GameLogout', reason: 17 })
      expect(lost).toHaveLength(0)
      expect(minimap.visible).toBe(false)
      expect(session.phase).toBe('lobby')
      expect(gameErrors).toHaveLength(1)
      expect(gameErrors[0]).toMatchObject({
        errorCode: 20,
        stringId: 21794,
        remainingFrames: 600,
        returnToLobby: true,
      })
      expect(realm.latest('bnet').client.isClosed).toBe(false)
      expect(realm.latest('realm').client.isClosed).toBe(false)

      // Re-entry guard: second SetDisconnectError while active is ignored.
      const internal = session as unknown as {
        handleUnexpectedDisconnect(r: string, c: 'error', u: boolean, code: number): void
      }
      internal.handleUnexpectedDisconnect('second', 'error', false, 5)
      expect(gameErrors).toHaveLength(1)
      session.clearDisconnectError()
      expect(session.disconnectError).toBeNull()

      // Out-of-range errorCode (>= 29 and < 0) clamps to 9 (string #5372).
      await session.enterGame({ mode: 'join', name: 'g1' })
      internal.handleUnexpectedDisconnect('oob', 'error', false, 29)
      expect(gameErrors[1]).toMatchObject({ errorCode: 9, stringId: 5372, returnToLobby: true })
      session.clearDisconnectError()

      await session.enterGame({ mode: 'join', name: 'g1' })
      internal.handleUnexpectedDisconnect('neg', 'error', false, -3)
      expect(gameErrors[2]).toMatchObject({ errorCode: 9, stringId: 5372, returnToLobby: true })
      session.clearDisconnectError()

      // Classic endgame flag ([0x6FBCC388]) suppresses D2GS disconnect error and session loss.
      await session.enterGame({ mode: 'join', name: 'g1' })
      session.world.questLog.classicEndgameTitleFlag = true
      realm.latest('game').server.close()
      for (let i = 0; i < 10; i += 1) await Promise.resolve()
      expect(gameErrors).toHaveLength(3)
      expect(lost).toHaveLength(0)
      expect(session.takeGameCompletion()?.expansion).toBe(false)

      // BNCS loss during game followed by D2GS drop triggers full onSessionLost (pendingLost).
      session.world.questLog.classicEndgameTitleFlag = false
      await session.enterGame({ mode: 'join', name: 'g1' })
      realm.latest('bnet').server.close()
      expect(lost).toHaveLength(0)
      realm.latest('game').server.close()
      expect(lost).toHaveLength(1)
      expect(gameErrors).toHaveLength(3)
    })
  })

  describe('D2Client:0x6FB2FE80 Weather_DrawParticles (D2gfx #10047 LowQuality)', () => {
    it('[0x6FB2FE80] skips particle spans/lines when lowQuality is true while keeping lightning flash intact', () => {
      const c = new WeatherController({ rng: new D2Rng(3, 4) })
      c.setAssets(loadWeatherManifest())
      c.onGameInit()
      c.setOverride('rain')
      c.onLoadAct(1)
      let lowQ = true
      const pass = new WeatherScenePass({
        controller: c,
        period: () => PeriodOfDay.Day,
        panel: () => 0,
        worldDrawn: () => true,
        fps: () => 25,
        lowQuality: () => lowQ,
      })
      const target: WeatherDrawTarget & { draws: number; solids: number } = {
        draws: 0,
        solids: 0,
        addIndexedAtlas: (_i, width, height) => ({ texture: {} as WebGLTexture, width, height, indexed: true }),
        draw() {
          this.draws += 1
        },
        drawSolid() {
          this.solids += 1
        },
      }
      // Step several ticks to spawn active rain particles.
      for (let t = 1; t <= 10; t += 1) {
        pass.beginFrame({ levelId: 1, tick: t, camX: 400, camY: 300, width: 800, height: 600, floorTiles: [] })
      }
      let spansHigh = 0
      let spansLow = 0
      let pxHigh = 0
      let pxLow = 0
      rasterizeWeatherLineSpans(c.sim, 800, 600, 0, () => {
        spansHigh += 1
      }, false)
      rasterizeWeatherLineSpans(c.sim, 800, 600, 0, () => {
        spansLow += 1
      }, true)
      rasterizeWeatherLines(c.sim, 800, 600, 0, () => {
        pxHigh += 1
      }, false)
      rasterizeWeatherLines(c.sim, 800, 600, 0, () => {
        pxLow += 1
      }, true)
      expect(spansHigh).toBeGreaterThan(0)
      expect(pxHigh).toBeGreaterThan(0)
      expect(spansLow).toBe(0)
      expect(pxLow).toBe(0)
      target.draws = 0
      target.solids = 0
      c.forceLightning()
      pass.beginFrame({ levelId: 1, tick: 11, camX: 400, camY: 300, width: 800, height: 600, floorTiles: [] })
      pass.drawLines(target)
      expect(target.solids).toBeGreaterThan(0) // lightning flash NOT gated by lowQuality
      target.solids = 0
      pass.beginFrame({ levelId: 1, tick: 12, camX: 400, camY: 300, width: 800, height: 600, floorTiles: [] })
      pass.drawLines(target)
      expect(target.solids).toBe(0)
      lowQ = false
      pass.beginFrame({ levelId: 1, tick: 13, camX: 400, camY: 300, width: 800, height: 600, floorTiles: [] })
      pass.drawLines(target)
      expect(target.solids).toBeGreaterThan(0)
    })
  })

  describe('D2Client:0x6FB305A0 Weather_DrawOverlay (unconditional thunder & per-frame lightning)', () => {
    it('[0x6FB305A0] fires thunder and consumes 3 RNG draws indoors and while snowing, and drives lightning on every rendered frame (incl. tick 0)', () => {
      const { backend } = makeRecordingVoiceBackend()
      const rng = new D2Rng(0x1234, 0x5678)
      const records = new SoundRecords113c({
        rng,
        voices: backend,
        listenerPos: () => ({ x: 0, y: 0 }),
        sampleFacts: () => ({ kind: 'pcm', channels: 1, sampleRate: 22050, frames: 22050 }),
      })
      const env = new SoundEnviron113c({ records, rng })

      // Indoors (level 8, Den of Evil)
      env.setLevel(8, 2)
      const seedBeforeIndoor = rng.getSeed()
      const hIndoor = env.triggerThunder()
      expect(hIndoor).toBeGreaterThan(0)
      expect(rng.getSeed()).not.toEqual(seedBeforeIndoor)

      // Snowing (Act 5)
      env.setLevel(111, 2)
      env.setSnowing(true)
      const seedBeforeSnow = rng.getSeed()
      const hSnow = env.triggerThunder()
      expect(hSnow).toBeGreaterThan(0)
      expect(rng.getSeed()).not.toEqual(seedBeforeSnow)
      const thunderCount = records.records().filter((r) => r.id >= 202 && r.id <= 204).length
      expect(thunderCount).toBe(2)

      // Per-rendered-frame driveLightning on tick 0
      const wc = new WeatherController({ rng: new D2Rng(7, 0x5eed) })
      wc.setAssets(loadWeatherManifest())
      wc.onGameInit()
      wc.onLoadAct(1)
      wc.forceLightning()
      wc.beginFrame({
        levelId: 1,
        tick: 0,
        camX: 400,
        camY: 300,
        width: 800,
        height: 600,
        period: PeriodOfDay.Day,
        worldDrawn: true,
        fps: 25,
        floorTiles: [],
      })
      expect(wc.lightningFrame).toEqual({ flash: true })
      wc.beginFrame({
        levelId: 1,
        tick: 0,
        camX: 400,
        camY: 300,
        width: 800,
        height: 600,
        period: PeriodOfDay.Day,
        worldDrawn: true,
        fps: 25,
        floorTiles: [],
      })
      expect(wc.lightningFrame).toEqual({ flash: false })
    })
  })
})

describe('Cluster D — Roster, Unit Effective Type/Class & Save', () => {
  const u16le = (v: number): [number, number] => [v & 0xff, (v >>> 8) & 0xff]
  const u32le = (v: number): [number, number, number, number] => [
    v & 0xff,
    (v >>> 8) & 0xff,
    (v >>> 16) & 0xff,
    (v >>> 24) & 0xff,
  ]
  const pkt5B = (
    unitId: number,
    charClass: number,
    name: string,
    level: number,
    partyId: number,
    relation = 0,
    clanTag = '',
  ): Uint8Array => {
    const nameBytes = new Uint8Array(16)
    for (let i = 0; i < Math.min(15, name.length); i++) nameBytes[i] = name.charCodeAt(i)
    const tagBytes = new Uint8Array(clanTag.length + 1)
    for (let i = 0; i < clanTag.length; i++) tagBytes[i] = clanTag.charCodeAt(i)
    // 34-byte fixed header + trailing NUL-terminated clanTag & empty second suffix
    const totalLen = 34 + tagBytes.length + 1
    const out = new Uint8Array(totalLen)
    out[0] = 0x5b
    out[1] = totalLen & 0xff
    out[2] = (totalLen >>> 8) & 0xff
    out.set(u32le(unitId), 3)
    out[7] = charClass & 0xff
    out.set(nameBytes, 8)
    out.set(u16le(level), 24)
    out.set(u16le(partyId), 26)
    // @0x1C unused u16, @0x1E relation u16, @0x20 word44 u16
    out.set(u16le(relation), 30)
    out.set(tagBytes, 34)
    return out
  }
  const pkt65 = (unitId: number, kills: number): Uint8Array =>
    Uint8Array.from([0x65, ...u32le(unitId), ...u16le(kills & 0xffff)])
  const pkt75 = (unitId: number, partyId: number, level: number, partyFlags: number): Uint8Array =>
    Uint8Array.from([0x75, ...u32le(unitId), ...u16le(partyId), ...u16le(level), ...u16le(partyFlags), ...u16le(partyFlags)])
  const pkt7A = (action: number, petType: number, classId: number, ownerId: number, petId: number): Uint8Array =>
    Uint8Array.from([0x7a, action & 0xff, petType & 0xff, ...u16le(classId), ...u32le(ownerId), ...u32le(petId)])
  const pkt7F = (isPlayer: number, lifePct: number, unitId: number, areaId: number): Uint8Array =>
    Uint8Array.from([0x7f, isPlayer & 0xff, ...u16le(lifePct), ...u32le(unitId), ...u16le(areaId)])
  const pkt81 = (
    petType: number,
    classId: number,
    ownerId: number,
    mercId: number,
    seed: number,
    nameDword: number,
  ): Uint8Array =>
    Uint8Array.from([0x81, petType & 0xff, ...u16le(classId), ...u32le(ownerId), ...u32le(mercId), ...u32le(seed), ...u32le(nameDword)])
  const pkt8C = (unitId: number, otherId: number, flags: number): Uint8Array =>
    Uint8Array.from([0x8c, ...u32le(unitId), ...u32le(otherId), ...u16le(flags)])
  const pkt8D = (unitId: number, partyId: number): Uint8Array =>
    Uint8Array.from([0x8d, ...u32le(unitId), ...u16le(partyId)])
  const pkt8E = (assign: number, ownerId: number, corpseId: number): Uint8Array =>
    Uint8Array.from([0x8e, assign & 0xff, ...u32le(ownerId), ...u32le(corpseId)])
  const pkt9B = (nameId: number, cost: number): Uint8Array =>
    Uint8Array.from([0x9b, ...u16le(nameId), ...u16le(cost), 0, 0])
  const pktB3 = (isFirst: number, totalSize: number, chunk: Uint8Array): Uint8Array => {
    const out = new Uint8Array(7 + chunk.byteLength)
    out[0] = 0xb3
    out[1] = chunk.byteLength & 0xff
    out[2] = isFirst & 0xff
    out.set(u32le(totalSize), 3)
    out.set(chunk, 7)
    return out
  }

  it('[0x6FAB1A80] resolves NULL->6, gates transforms on unitType {0,1,3} and active disguise states, and falls back dead Valkyrie/Shadow to VK/K9', () => {
    expect(getEffectiveUnitType113c(null)).toBe(UNIT_COUNT_113C)
    expect(getEffectiveUnitType113c(undefined)).toBe(6)

    // Object (2), item (4), and tile (5) ignore transform states per D2Common.#10350 (0x6FDA0240..0x6FDA024F)
    expect(getEffectiveUnitType113c({ unitType: 'object', classId: 1, states: [139] })).toBe(2)
    expect(getEffectiveUnitType113c({ unitType: 'item', classId: 1, states: [93] })).toBe(4)
    expect(getEffectiveUnitType113c({ unitType: 'tile', classId: 1, states: [119] })).toBe(5)
    // Missile (3) IS transformed per 0x6FDA024C
    expect(getEffectiveUnitType113c({ unitType: 'missile', classId: 10, states: [139] })).toBe(1)

    // Player <-> monster & monster <-> player
    expect(getEffectiveUnitType113c({ unitType: 'player', classId: 5 })).toBe(0)
    expect(getEffectiveUnitType113c({ unitType: 'player', classId: 5, states: [139] })).toBe(1)
    expect(getEffectiveUnitType113c({ unitType: 'monster', classId: 357 })).toBe(1)
    expect(getEffectiveUnitType113c({ unitType: 'monster', classId: 357, states: [93] })).toBe(0)
    expect(getEffectiveUnitType113c({ unitType: 'monster', classId: 5, states: [119] })).toBe(0)

    // Dead Valkyrie (357, state 93 cleared) and Shadow Warrior (417, state 119 cleared) fall back to VK/K9
    expect(
      resolveUnitToken({ id: 1, kind: 'monster', classId: 357, x: 0, y: 0, mode: 12, isCorpse: true } as any),
    ).toBe('VK')
    expect(
      resolveUnitToken({ id: 2, kind: 'monster', classId: 417, x: 0, y: 0, mode: 12, isCorpse: true } as any),
    ).toBe('K9')
    expect(
      resolveUnitToken({ id: 3, kind: 'monster', classId: 357, x: 0, y: 0, mode: 1, states: [93] } as any),
    ).toBe('AM')
    expect(
      resolveUnitToken({ id: 4, kind: 'monster', classId: 417, x: 0, y: 0, mode: 1, states: [119] } as any),
    ).toBe('AI')
    // Non-hardcoded monster (zombie 5) with state 93 switches to AM
    expect(
      resolveUnitToken({ id: 5, kind: 'monster', classId: 5, x: 0, y: 0, mode: 1, states: [93] } as any),
    ).toBe('AM')

    // COF hitboxes use monster VK/K9 when disguise state is absent, and AM/AI when active
    expect(getMonsterCofHitBox113c(357, 12)).toEqual(cofBoxToHitBox113c(MONSTER_COF_BOXES_113C['vkddhth']!))
    expect(getMonsterCofHitBox113c(417, 12)).toEqual(cofBoxToHitBox113c(MONSTER_COF_BOXES_113C['k9ddhth']!))
    expect(getMonsterCofHitBox113c(357, 1, 'hth', undefined, undefined, [93])).toEqual(
      cofBoxToHitBox113c(CHAR_COF_BOXES_113C['amnuhth']!),
    )
    expect(getMonsterCofHitBox113c(417, 4, 'hth', undefined, undefined, [119])).toEqual(
      cofBoxToHitBox113c(CHAR_COF_BOXES_113C['aikkhth']!),
    )

    const valk = new ClientUnit({ unitType: 'monster', id: 10, classId: 357, x: 10, y: 10, mode: 12 })
    expect(valk.getHitBox()).toEqual(cofBoxToHitBox113c(MONSTER_COF_BOXES_113C['vkddhth']!))
    valk.mode = 1
    valk.states.add(93)
    expect(valk.getHitBox()).toEqual(cofBoxToHitBox113c(CHAR_COF_BOXES_113C['amnuhth']!))

    // drawSceneUnitDrawable routes via charArt strictly when disguise state is active, else monsterArt
    const drawnAtlases: string[] = []
    const frame = { width: 32, height: 32, anchorX: -16, anchorY: -32, u0: 0, v0: 0, u1: 1, v1: 1 } as any
    const charArt = { handle: 'CHAR_AM', directions: 1, groups: [[frame]], clips: { nu: { group: 0, directions: 1, speed: 16, loop: true } } } as any
    const monArt = { handle: 'MON_VK', token: 'VK', directions: 1, groups: [[frame]], clips: { dd: { group: 0, directions: 1, speed: 16, loop: false }, nu: { group: 0, directions: 1, speed: 16, loop: true } } } as any
    const renderer = {
      drawQuad: () => {},
      draw: (_f: any, _x: number, _y: number, opts: any) => {
        drawnAtlases.push(String(opts?.atlas))
      },
    } as any
    const ctx = {
      source: {},
      lightingPreset: 'outdoor-day',
      characterArtByToken: new Map([['am', charArt]]),
      monsterArtMap: new Map([['hcidx:357', monArt]]),
    } as any
    const baseDrawable = {
      drawableKind: 'unit',
      unitKind: 'monster',
      id: 10,
      unitId: 10,
      classId: 357,
      token: 'VK',
      mode: 1,
      direction: 0,
      frame: 0,
      worldX: 0,
      worldY: 0,
      sortY: 0,
      subX: 0,
      subY: 0,
      lifePct: 100,
      isHovered: false,
      isCorpse: false,
      tintColor: null,
      overlays: [],
    } as any
    drawSceneUnitDrawable(renderer, { ...baseDrawable, states: [93] }, ctx, 0, 1)
    drawSceneUnitDrawable(renderer, { ...baseDrawable, states: [] }, ctx, 0, 1)
    expect(drawnAtlases).toEqual(['CHAR_AM', 'MON_VK'])
  })

  it('[0x6FAB1B50] resolves NULL->-1, all 7 states.bin gfxclass rows in ascending order, sound 176->135, and effective monster art classId', () => {
    expect(getEffectiveClassId113c(null)).toBe(-1)
    expect(getEffectiveClassId113c(undefined)).toBe(-1)
    expect(getEffectiveClassId113c({ unitType: 'player', classId: 2 })).toBe(2)

    const cases: readonly [number, number][] = [
      [63, 0],
      [93, 0],
      [119, 6],
      [139, 430],
      [140, 431],
      [176, 135],
      [177, 212],
    ]
    for (const [stateId, expectedClass] of cases) {
      expect(getEffectiveClassId113c({ unitType: 'player', classId: 5, states: [stateId] })).toBe(expectedClass)
    }
    // Ascending scan priority: 63 beats 139, 139 beats 176, 176 beats 177
    expect(getEffectiveClassId113c({ unitType: 'player', classId: 5, states: [177, 139] })).toBe(430)
    expect(getEffectiveClassId113c({ unitType: 'monster', classId: 5, states: [140, 119] })).toBe(6)
    expect(resolveEffectiveUnitGfx113c({ unitType: 'object', classId: 42, states: [139] })).toMatchObject({
      unitType: 'object',
      classId: 42,
      transformed: false,
    })

    // Sound identity uses states.bin[176].gfxclass = 135 (vampire5) rather than 131
    expect(
      resolveSndUnitIdentity113c({ unitType: 'player', classId: 2, mode: 2, states: new Set([176]) }),
    ).toEqual({ unitType: 'monster', classId: 135, mode: 2, transformed: true })

    // Monster morphed to wolf (139 -> 430) resolves token '40', COF box '40', and monster art for hcidx:430
    expect(resolveUnitToken({ id: 9, kind: 'monster', classId: 5, x: 0, y: 0, mode: 1, states: [139] } as any)).toBe('40')
    const morphedMon = new ClientUnit({ unitType: 'monster', id: 9, classId: 5, x: 0, y: 0, mode: 1 })
    morphedMon.states.add(139)
    expect(morphedMon.getHitBox()).toEqual(cofBoxToHitBox113c(MONSTER_COF_BOXES_113C['40nuhth']!))
    expect(getPlayerCofHitBox113c(5, 1, 'hth', undefined, undefined, [140])).toEqual(
      cofBoxToHitBox113c(MONSTER_COF_BOXES_113C['tgnuhth']!),
    )
    expect(shouldDrawUnitShadow113c({ unitKind: 'monster', classId: 5, mode: 1, token: 'ZM', states: [93], isCorpse: false } as any)).toBe(true)

    const drawn: string[] = []
    const frame = { width: 32, height: 32, anchorX: -16, anchorY: -32, u0: 0, v0: 0, u1: 1, v1: 1 } as any
    const wolfArt = { handle: 'MON_430', token: '40', directions: 1, groups: [[frame]], clips: { nu: { group: 0, directions: 1, speed: 16, loop: true } } } as any
    const zombieArt = { handle: 'MON_5', token: 'ZM', directions: 1, groups: [[frame]], clips: { nu: { group: 0, directions: 1, speed: 16, loop: true } } } as any
    drawSceneUnitDrawable(
      { drawQuad: () => {}, draw: (_f: any, _x: number, _y: number, o: any) => drawn.push(String(o?.atlas)) } as any,
      {
        drawableKind: 'unit',
        unitKind: 'monster',
        id: 9,
        unitId: 9,
        classId: 5,
        token: 'MON_5',
        mode: 1,
        direction: 0,
        frame: 0,
        worldX: 0,
        worldY: 0,
        sortY: 0,
        subX: 0,
        subY: 0,
        lifePct: 100,
        isHovered: false,
        isCorpse: false,
        tintColor: null,
        overlays: [],
        states: [139],
      } as any,
      {
        source: {},
        lightingPreset: 'outdoor-day',
        monsterArtMap: new Map([
          ['hcidx:5', zombieArt],
          ['hcidx:430', wolfArt],
        ]),
      } as any,
      0,
      1,
    )
    expect(drawn).toEqual(['MON_430'])
  })

  it('[0x6FAD1840] S2C 0x9B MercReviveCost preserves the dead local hireling roster node retained by 0x7A(action=0)', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000, mode: 1 }, isSelf: true })
    world.selfId = 1

    // Assign local hireling (100), remote hireling (200), and local skeleton (300)
    world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 1, 100, 0x1111, 5)))
    world.apply(decodeD2gsS2cPacket(pkt7F(0, 42, 100, 1)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 7, 271, 2, 200)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 4, 363, 1, 300)))

    // 0x7A(action=0) retains local hireling with isDead=true and lifePct=42, deletes remote merc & skeleton
    world.apply(decodeD2gsS2cPacket(pkt7A(0, 0, 0, 0, 100)))
    world.apply(decodeD2gsS2cPacket(pkt7A(0, 0, 0, 0, 200)))
    world.apply(decodeD2gsS2cPacket(pkt7A(0, 0, 0, 0, 300)))
    expect(world.pets.get(100)).toMatchObject({ unitId: 100, isDead: true, lifePct: 42 })
    expect(world.pets.has(200)).toBe(false)
    expect(world.pets.has(300)).toBe(false)

    // S2C 0x9B must NOT delete the retained dead local hireling node from _pets
    world.apply(decodeD2gsS2cPacket(pkt9B(5, 15000)))
    expect(world.pets.has(100)).toBe(true)
    expect(world.pets.get(100)).toMatchObject({ unitId: 100, isDead: true, lifePct: 42 })
    expect(world.isOwnRosterMercUnitId(100)).toBe(true)
    expect(world.hasDeadMercenary).toBe(true)
    expect(world.merc?.reviveCost).toBe(15000)
    expect(world.merc?.isDead).toBe(true)
  })

  it('[0x6FAD18C0] wire S2C 0x81 registers petType=7 mercId=0 without clearing gear and preserves scale-100 lifePct on existing node', () => {
    const world = new ClientWorld()
    world.selfId = 1
    // Assign merc 50 first so merc container accepts equipped gear
    world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 1, 50, 0x2222, 3)))
    world.apply({
      type: 'ItemEvent',
      action: 0x06,
      container: 'merc',
      item: {
        itemId: 9001,
        id: 9001,
        action: 0x06,
        version: 101,
        location: 1,
        code: 'cap',
        name: 'Cap',
        bodyLoc: 1,
        equippedSlot: 1,
        x: 0,
        y: 0,
        gridX: 0,
        gridY: 0,
        flags: 0x10,
        rawFlags: 0x10,
        compact: false,
        ownerType: 1,
        ownerId: 50,
        container: 'merc',
      } as any,
    })
    expect(world.containers.merc.has(9001)).toBe(true)

    // Wire 0x81 with petType=7 and mercId=0 inserts dwUnitId=0 at lifePct=100 (scale 100) and preserves merc gear
    world.apply(decodeD2gsS2cPacket(pkt81(7, 338, 1, 0, 0x2222, 3)))
    expect(world.pets.get(0)).toMatchObject({
      unitId: 0,
      ownerId: 1,
      petType: 7,
      classId: 338,
      lifePct: 100,
      lifePctScale: 100,
      isDead: false,
    })
    expect(world.merc).not.toBeNull()
    expect(world.merc?.mercId).toBe(0)
    expect(world.merc?.lifePct).toBe(100)
    expect(world.merc?.lifePctScale).toBe(100)
    expect(world.containers.merc.has(9001)).toBe(true)

    // Update existing hireling (lifePct=42, scale 100) via wire 0x81 without spawned monster unit -> keeps 42 (not 128!)
    world.apply(decodeD2gsS2cPacket(pkt81(7, 271, 1, 77, 0x3333, 9)))
    world.apply(decodeD2gsS2cPacket(pkt7F(0, 42, 77, 1)))
    world.apply(decodeD2gsS2cPacket(pkt81(7, 271, 1, 77, 0x3333, 9)))
    expect(world.pets.get(77)?.lifePct).toBe(42)
    expect(world.merc?.lifePct).toBe(42)
    expect(world.merc?.lifePctScale).toBe(100)

    // Legacy synthetic event without source: 0x81 still clears merc on mercId=0
    world.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 0 } as any)
    expect(world.merc).toBeNull()
    expect(world.pets.has(77)).toBe(false)
  })

  it('[0x6FAD1BF0] S2C 0x8C refreshes basePaletteIndex & paletteIndex on 363/364 only when matching base, preserves overridden active palette, and clears on changeclass', () => {
    const world = new ClientWorld()
    world.selfId = 1
    world.apply(decodeD2gsS2cPacket(pkt5B(1, 0, 'Self', 50, 0xffff)))
    world.apply(decodeD2gsS2cPacket(pkt5B(2, 2, 'Necro', 50, 0xffff)))
    world.apply(decodeD2gsS2cPacket(pkt5B(3, 1, 'Other', 50, 0xffff)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 4, 363, 2, 1001)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 5, 364, 2, 1002)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 3, 291, 2, 1003)))
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1001, classId: 363, x: 5000, y: 5000, mode: 1 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1002, classId: 364, x: 5002, y: 5000, mode: 1 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 1003, classId: 291, x: 5004, y: 5000, mode: 1 } })

    const skel = world.getUnit('monster', 1001)!
    const mage = world.getUnit('monster', 1002)!
    const golem = world.getUnit('monster', 1003)!
    expect(skel.paletteIndex).toBe(1)
    expect(skel.basePaletteIndex).toBe(1)
    expect(mage.paletteIndex).toBe(1)
    const golemPal0 = golem.paletteIndex

    // Override mage active palette so it diverges from basePaletteIndex (5 !== 1)
    mage.paletteIndex = 5

    // 2 -> 3 hostile does NOT affect self=1
    world.apply(decodeD2gsS2cPacket(pkt8C(2, 3, 0x08)))
    expect(skel.paletteIndex).toBe(1)
    expect(mage.basePaletteIndex).toBe(1)

    // 2 -> 1 hostile flips skel (1->0), preserves mage active palette=5 & unset petDrawFriendly while updating base->0, skips golem
    world.apply(decodeD2gsS2cPacket(pkt8C(2, 1, 0x08)))
    expect(skel.paletteIndex).toBe(0)
    expect(skel.basePaletteIndex).toBe(0)
    expect(mage.paletteIndex).toBe(5)
    expect(mage.basePaletteIndex).toBe(0)
    expect(mage.petDrawFriendly).toBeUndefined()
    expect(mage.petBaseDrawFriendly).toBe(0)
    expect(golem.paletteIndex).toBe(golemPal0)

    // changeclass (#142) clears both paletteIndex and basePaletteIndex
    applyClientMonsterChangeClassOverlays113c(skel, 364, () => 1)
    expect(skel.paletteIndex).toBeUndefined()
    expect(skel.basePaletteIndex).toBeUndefined()
  })

  it('[0x6FAD1CC0] S2C 0x75 unconditionally writes both basePaletteIndex and paletteIndex on petType=4 skeletons', () => {
    const world = new ClientWorld()
    world.selfId = 1
    world.apply(decodeD2gsS2cPacket(pkt5B(1, 0, 'Self', 50, 0xffff)))
    world.apply(decodeD2gsS2cPacket(pkt5B(2, 2, 'Necro', 50, 2)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 4, 363, 2, 2001)))
    world.apply(decodeD2gsS2cPacket(pkt7A(1, 3, 291, 2, 2002)))
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 2001, classId: 363, x: 5000, y: 5000, mode: 1 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 1, id: 2002, classId: 291, x: 5002, y: 5000, mode: 1 } })
    world.apply(decodeD2gsS2cPacket(pkt8C(1, 2, 0x08))) // self -> 2 hostile

    const skel = world.getUnit('monster', 2001)!
    const golem = world.getUnit('monster', 2002)!
    // Diverge active palette from base (5 !== 1); 0x6FAD1CC0 overwrites BOTH unconditionally
    skel.paletteIndex = 5
    skel.basePaletteIndex = 1
    const golemPal0 = golem.paletteIndex

    world.apply(decodeD2gsS2cPacket(pkt75(2, 2, 51, 1)))
    expect(skel.basePaletteIndex).toBe(0)
    expect(skel.paletteIndex).toBe(0)
    expect(golem.paletteIndex).toBe(golemPal0)

    // Self joins party 2 -> friendly (1) unconditionally
    skel.paletteIndex = 7
    world.apply(decodeD2gsS2cPacket(pkt75(1, 2, 50, 1)))
    expect(skel.basePaletteIndex).toBe(1)
    expect(skel.paletteIndex).toBe(1)
  })

  it('[0x6FB4D850] resolves roster+0x66 displayName (incl. clan tag, corpse GUID, unitId 0) across world, HUD, party rows, and render labels', () => {
    const world = new ClientWorld()
    world.selfId = 1
    world.apply(decodeD2gsS2cPacket(pkt5B(1, 0, 'Hero', 30, 0xffff, 0, 'CLN')))
    world.apply(decodeD2gsS2cPacket(pkt5B(0, 1, 'Zero', 20, 0xffff, 0, 'Z')))
    world.apply(decodeD2gsS2cPacket(pkt5B(2, 4, 'Barb', 40, 0xffff, 0, '')))
    world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 9001)))
    world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 1, classId: 0, name: 'Hero', x: 5000, y: 5000, mode: 1 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 9001, classId: 0, name: '', x: 5002, y: 5000, mode: 17 } })
    world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 99, classId: 2, name: 'Unrostered', x: 5004, y: 5000, mode: 1 } })

    expect(world.getPlayerDisplayName(1)).toBe('Hero {CLN}')
    expect(world.getPlayerDisplayName(9001)).toBe('Hero {CLN}') // corpse GUID via 0x6FB4D630
    expect(world.getPlayerDisplayName(0)).toBe('Zero {Z}') // unitId 0 valid
    expect(world.getPlayerDisplayName(2)).toBe('Barb')
    expect(world.getPlayerDisplayName(99)).toBe('Unrostered') // D2Common.#10920 fallback
    expect(world.getPlayerDisplayName(0xffffffff)).toBeUndefined()

    // HUD sync populates localPlayerName and member rows with displayName (and retains unitId=0)
    const hud = new HudManager()
    const model = new HudModel({ world, hudManager: hud })
    model.syncFromWorld()
    expect(hud.worldPanels.localPlayerName).toBe('Hero {CLN}')
    const zeroRow = hud.worldPanels.partyMembers.find((m: any) => m.unitId === 0)
    expect(zeroRow?.name).toBe('Zero {Z}')
    expect(zeroRow?.displayName).toBe('Zero {Z}')
    expect(zeroRow?.charName).toBe('Zero')

    // OnlineSession.buildRenderableUnits emits displayName for self and player corpse
    const session = new OnlineSession()
    session.world.selfId = 1
    session.world.apply(decodeD2gsS2cPacket(pkt5B(1, 0, 'Hero', 30, 0xffff, 0, 'CLN')))
    session.world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 9001)))
    session.world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 1, classId: 0, name: 'Hero', x: 5000, y: 5000, mode: 1 } })
    session.world.apply({ type: 'UnitAssign', unit: { unitType: 0, id: 9001, classId: 0, name: 'Hero', x: 5002, y: 5000, mode: 17 } })
    const renderables = session.buildRenderableUnits()
    expect(renderables.find((u) => u.kind === 'player' && u.id === 1)?.name).toBe('Hero {CLN}')
    expect(renderables.find((u) => u.kind === 'player' && u.id === 9001)?.name).toBe('Hero {CLN}')
  })

  it('[0x6FB4DA70] sorts roster Map and party panel by self, local party, ascending u16 partyId, and bytewise name asc or signed killCount desc', () => {
    const world = new ClientWorld()
    world.selfId = 10
    world.apply(decodeD2gsS2cPacket(pkt5B(1, 0, 'Zed', 10, 5)))
    world.apply(decodeD2gsS2cPacket(pkt5B(2, 0, 'Amy', 10, 5)))
    world.apply(decodeD2gsS2cPacket(pkt5B(3, 0, 'Bob', 10, 2)))
    world.apply(decodeD2gsS2cPacket(pkt5B(4, 0, 'Dan', 10, 0xffff)))
    world.apply(decodeD2gsS2cPacket(pkt5B(5, 0, 'Cal', 10, 0xffff)))
    world.apply(decodeD2gsS2cPacket(pkt5B(10, 0, 'Self', 10, 0xffff)))
    expect(Array.from(world.party.values()).map((m) => m.charName)).toEqual([
      'Self',
      'Bob',
      'Amy',
      'Zed',
      'Cal',
      'Dan',
    ])

    // Self joins party 5 -> party 5 promoted ahead of party 2, with Self first inside party 5
    world.apply(decodeD2gsS2cPacket(pkt8D(10, 5)))
    expect(Array.from(world.party.values()).map((m) => m.charName)).toEqual([
      'Self',
      'Amy',
      'Zed',
      'Bob',
      'Cal',
      'Dan',
    ])

    // Leave party via hostile resorts roster back to unpartied tail with Self at list head
    world.leaveLocalPartyOnHostile113c()
    expect(Array.from(world.party.values()).map((m) => m.charName)).toEqual([
      'Self',
      'Bob',
      'Amy',
      'Zed',
      'Cal',
      'Dan',
    ])

    // arenaFlags & 0x02 switches in-bucket sort to signed killCount desc; S2C 0x65 accepts unitId 0 & corpse GUID
    world.arenaFlags = 0x02
    world.apply(decodeD2gsS2cPacket(pkt5B(0, 1, 'Zero', 10, 5)))
    world.apply(decodeD2gsS2cPacket(pkt8E(1, 1, 7777)))
    const seqBefore = world.rosterSortSeq
    world.apply(decodeD2gsS2cPacket(pkt65(0, 12))) // Zero: +12
    world.apply(decodeD2gsS2cPacket(pkt65(7777, 0xfffe))) // Zed via corpse GUID: -2
    world.apply(decodeD2gsS2cPacket(pkt65(2, 3))) // Amy: +3
    expect(world.rosterSortSeq).toBe(seqBefore + 3)
    expect(world.party.get(1)?.killCount).toBe(-2)
    expect(Array.from(world.party.values()).map((m) => m.charName)).toEqual([
      'Self',
      'Bob',
      'Zero',
      'Amy',
      'Zed',
      'Cal',
      'Dan',
    ])

    // WorldPanelsHud.getOrderedPartyRoster sorts directly even when partyMembers is unsorted
    const wp = new WorldPanelsHud()
    wp.localPartyId = 0xffff
    wp.arenaFlags = 0
    wp.partyMembers = [
      { unitId: 1, charName: 'Zed', partyId: 5, killCount: 1 },
      { unitId: 2, charName: 'amy', partyId: 5, killCount: 9 },
      { unitId: 3, charName: 'Bob', partyId: 2, killCount: 0 },
      { unitId: 4, charName: 'Ace', partyId: 2, killCount: 0 },
    ]
    // ASCII bytewise: 'Z' (90) < 'a' (97); party 2 before party 5
    expect(wp.getOrderedPartyRoster().map((r) => r.member.charName)).toEqual(['Ace', 'Bob', 'Zed', 'amy'])
    wp.arenaFlags = 0x02
    // D2Client:0x6FB4D160 (cmp; jg): strictly descending signed killCount, preserving input order on ties (no name tie-break)
    expect(wp.getOrderedPartyRoster().map((r) => r.member.charName)).toEqual(['Bob', 'Ace', 'amy', 'Zed'])
  })

  it('[0x6FB5C530] extracts u16 flags word (+0x24 / +0x18), updates questLog + cached CharSummary, and invokes onSaveCharacterD2s only on valid .d2s', () => {
    const makeD2s = (version: number, size: number, flagsWord: number): Uint8Array => {
      const buf = new Uint8Array(size)
      const dv = new DataView(buf.buffer)
      dv.setUint32(0, 0xaa55aa55, true)
      dv.setUint32(4, version, true)
      dv.setUint16(version <= 0x5b ? 0x18 : 0x24, flagsWord & 0xffff, true)
      return buf
    }

    // Direct validation boundary checks (0x82 for <= 0x5B, 0x14F for > 0x5B)
    expect(extractD2sCharacterFlagsWord0x6FB5C530(makeD2s(0x5b, 0x81, 0x0404))).toBeNull()
    expect(extractD2sCharacterFlagsWord0x6FB5C530(makeD2s(0x5b, 0x82, 0x0404))).toBe(0x0404)
    expect(extractD2sCharacterFlagsWord0x6FB5C530(makeD2s(0x60, 0x14e, 0x0a24))).toBeNull()
    expect(extractD2sCharacterFlagsWord0x6FB5C530(makeD2s(0x60, 0x14f, 0x0a24))).toBe(0x0a24)

    const saved: Array<{ name: string; size: number; flagsWord: number }> = []
    const session = new OnlineSession({
      onSaveCharacterD2s: (charName, bytes, flagsWord) => {
        saved.push({ name: charName, size: bytes.byteLength, flagsWord })
      },
    })
    const cachedChar: CharSummary = {
      name: 'Hero',
      charClass: 0,
      level: 40,
      hardcore: false,
      dead: false,
      expansion: false,
      ladder: false,
      act: 1,
      difficulty: 0,
      progression: 0,
      expiresAt: 0,
      equipmentGraphics: new Uint8Array(9),
      rawStatString: new Uint8Array(33),
    }
    session.attachGameServer(
      {
        state: 'ingame',
        onEvent: () => () => {},
        onClose: () => () => {},
        send: () => {},
        sendCommand: () => {},
        tick: () => {},
        leave: () => {},
        stats: { unknownPackets: 0, opaquePackets: 0, rttMs: 0, bytesIn: 0, bytesOut: 0 },
      } as any,
      {
        localCharacter: {
          characters: [cachedChar],
          selectedName: 'Hero',
          writeProgression: () => {},
        },
      },
    )

    // Stream valid v0x60 save (flags 0x0a24: hardcore=0x04, expansion=0x20, progression=10)
    const saveV60 = makeD2s(0x60, 0x160, 0x0a24)
    session.handleServerEvent(decodeD2gsS2cPacket(pktB3(1, saveV60.length, saveV60.subarray(0, 200))))
    expect(saved).toHaveLength(0)
    session.handleServerEvent(decodeD2gsS2cPacket(pktB3(0, saveV60.length, saveV60.subarray(200))))
    expect(session.world.questLog.classicEndgameTitleBits).toBe(0x0a24)
    expect(saved).toEqual([{ name: 'Hero', size: 0x160, flagsWord: 0x0a24 }])
    expect(session.getSnapshot().characters.find((c) => c.name === 'Hero')).toMatchObject({
      hardcore: true,
      dead: false,
      expansion: true,
      progression: 10,
    })

    // Stream valid legacy v0x5B save (flags 0x040c at +0x18: hardcore=0x04, dead=0x08, progression=4)
    const saveV5B = makeD2s(0x5b, 0x82, 0x040c)
    session.handleServerEvent(decodeD2gsS2cPacket(pktB3(1, saveV5B.length, saveV5B)))
    expect(session.world.questLog.classicEndgameTitleBits).toBe(0x040c)
    expect(saved).toHaveLength(2)
    expect(saved[1]).toEqual({ name: 'Hero', size: 0x82, flagsWord: 0x040c })
    expect(session.getSnapshot().characters.find((c) => c.name === 'Hero')).toMatchObject({
      hardcore: true,
      dead: true,
      expansion: false,
      progression: 4,
    })

    // Invalid magic payload does NOT overwrite classicEndgameTitleBits or invoke sink
    const bad = makeD2s(0x60, 0x160, 0x1f64)
    bad[0] = 0x00
    session.handleServerEvent(decodeD2gsS2cPacket(pktB3(1, 0x80, bad.subarray(0, 0x80))))
    expect(session.world.questLog.classicEndgameTitleBits).toBe(0x040c)
    expect(saved).toHaveLength(2)
  })
})

function makeClusterEFakeCanvasCtx() {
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
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
  }
  return ctx
}

describe('Cluster E — Quest FX, Shake & 3D Trajectory', () => {
  it('[0x6FB021A0] arms endgame countdown once, ignores <= 0, formats TBL 5097 at y=375 in fontingamechat/yellow, and preserves countdownSec on CanGoToAct', () => {
    expect(ENDGAME_COUNTDOWN_TBL_ID_113C).toBe(0x13e9)
    expect(ENDGAME_COUNTDOWN_DRAW_Y_113C).toBe(0x177)
    expect(ENDGAME_COUNTDOWN_FONT_ID_113C).toBe(0x0d)
    expect(ENDGAME_COUNTDOWN_COLOR_ID_113C).toBe(0x09)

    const ql = new QuestLogState()
    expect(ql.armEndgameCountdownOnce113c(0, 1000)).toBe(false)
    expect(ql.armEndgameCountdownOnce113c(-5, 1000)).toBe(false)
    expect(ql.armEndgameCountdownOnce113c(10, Number.NaN)).toBe(false)
    expect(ql.armEndgameCountdownOnce113c(10, Number.POSITIVE_INFINITY)).toBe(false)
    expect(ql.armEndgameCountdownOnce113c(Number.NaN, 1000)).toBe(false)
    expect(ql.armEndgameCountdownOnce113c(Number.POSITIVE_INFINITY, 1000)).toBe(false)
    expect(ql.endgameCountdownDeadlineSec).toBe(0)

    expect(ql.armEndgameCountdownOnce113c(15, 1000)).toBe(true)
    expect(ql.endgameCountdownDeadlineSec).toBe(1015)
    expect(ql.endgameCountdownSec).toBe(15)
    // Once armed ([0x6FBCC2E8] != 0), a second 0x6FB021A0 call is a no-op
    expect(ql.armEndgameCountdownOnce113c(90, 1005)).toBe(false)
    expect(ql.endgameCountdownDeadlineSec).toBe(1015)
    expect(ql.endgameCountdownSec).toBe(15)

    expect(computeVisibleEndgameCountdownSec113c(1015, 1000)).toBe(15)
    expect(computeVisibleEndgameCountdownSec113c(1015, 1015)).toBe(0)
    expect(computeVisibleEndgameCountdownSec113c(1015, 1020)).toBe(0)
    expect(computeVisibleEndgameCountdownSec113c(1015, Number.NaN)).toBe(0)
    expect(computeVisibleEndgameCountdownSec113c(Number.NaN, 1000)).toBe(0)
    expect(computeVisibleEndgameCountdownSec113c(Number.POSITIVE_INFINITY, 1000)).toBe(0)
    expect(computeVisibleEndgameCountdownSec113c(1015, Number.NEGATIVE_INFINITY)).toBe(0)
    expect(formatEndgameCountdownText113c(42, 'ENG')).toBe('42 Seconds Until Game Ends')

    // 0x6FB02D90 HUD banner draw: font 0x0D (fontingamechat), color 0x09 (yellow), centered at y = 375
    const prevLang = getGameLang()
    setGameLang('en')
    try {
      const hud = new HudManager()
      const ctx = makeClusterEFakeCanvasCtx()
      ;(hud as any).hudCanvas = {
        clientWidth: 800,
        clientHeight: 600,
        width: 800,
        height: 600,
        style: {},
        getContext: () => ctx,
      }
      ;(hud as any).ctx = ctx
      ;(hud as any).enableIdleThrottle = false
      ;(hud as any).viewportProfile = { ...hud.viewportProfile, width: 800, height: 600 }
      const drawn: Array<{ text: string; x: number; y: number; opts: any }> = []
      const drawSpy = vi.spyOn(hud.font, 'drawText').mockImplementation((_c, text, x, y, opts) => {
        drawn.push({ text, x, y, opts })
      })
      const nowSec = Math.floor(Date.now() / 1000)
      hud.syncEndgameQuestState113c({
        countdownDeadlineSec: nowSec + 42,
        countdownSec: 90,
        classicEndgameCompleted: false,
        classicEndgameTitleFlag: false,
        classicEndgameTitleBits: 0,
        expansionDiabloCompleted: false,
        baalQuestCompletedFlag: false,
      })
      renderHudFrame(hud, 500)
      drawSpy.mockRestore()
      const banner = drawn.find((d) => d.text.includes('Seconds Until Game Ends'))
      expect(banner).toBeDefined()
      expect(banner!.text).toMatch(/^(41|42) Seconds Until Game Ends$/)
      expect(banner!.x).toBe(400)
      expect(banner!.y).toBe(375)
      expect(banner!.opts).toMatchObject({
        font: 'fontingamechat',
        color: 'yellow',
        align: 'center',
        lang: 'ENG',
      })
    } finally {
      setGameLang(prevLang)
    }

    // CanGoToAct sync after expansion Diablo completion preserves countdownSec (not deadline)
    const session = new OnlineSession()
    session.world.questLog.armEndgameCountdownOnce113c(90, 2000)
    session.world.questLog.expansionDiabloCompleted = true
    session.handleServerEvent({ type: 'CanGoToAct', act: 5, cutsceneId: 5 } as any)
    expect(session.hudManager.endgameQuestState113c.countdownDeadlineSec).toBe(2090)
    expect(session.hudManager.endgameQuestState113c.countdownSec).toBe(90)
    expect(session.hudManager.endgameQuestState113c.expansionDiabloCompleted).toBe(false)
  })

  it('[0x6FB02420] SpecialQuestEvent 13 unconditionally overwrites deadline to now + 90s before clearing Act 4 red countdown', () => {
    expect(DIABLO_KILL_ENDGAME_COUNTDOWN_SEC).toBe(90)
    expect(ENDGAME_COUNTDOWN_DIABLO_KILL_SEC_113C).toBe(90)

    const fx = new QuestFxLight()
    const order: string[] = []
    fx.onSpecialQuestEvent(13, {
      findStoneAlpha: () => null,
      armEndgameCountdown: (dur) => {
        order.push(`arm:${dur}:red=${(fx as any).act4RedCountdown}`)
      },
    })
    expect(order).toEqual(['arm:90:red=-1'])
    expect((fx as any).act4RedCountdown).toBe(0)

    const session = new OnlineSession()
    ;(session.world as any)._worldClockMs = 5_000_000
    // Pre-arm a shorter 5s deadline via 0x6FB021A0 (5005)
    session.world.questLog.armEndgameCountdownOnce113c(5, 5000)
    expect(session.world.questLog.endgameCountdownDeadlineSec).toBe(5005)

    // S2C 0x89 event 13 MUST unconditionally overwrite 5005 -> 5090
    session.handleServerEvent(decodeD2gsS2cPacket(new Uint8Array([0x89, 13])))
    expect(session.world.questLog.endgameCountdownDeadlineSec).toBe(5090)
    expect(session.world.questLog.endgameCountdownSec).toBe(90)
    expect(session.hudManager.endgameQuestState113c.countdownDeadlineSec).toBe(5090)
    expect(session.hudManager.endgameQuestState113c.countdownSec).toBe(90)
  })

  it('[0x6FB02600] records Diablo MonUMod-22 mode-0 death unitId and defers banner while mode != 12 and deadline - 70 > now', () => {
    expect(ENDGAME_COUNTDOWN_DEFER_THRESHOLD_SEC_113C).toBe(70)

    const session = new OnlineSession()
    const world = session.world
    expect(world.questLog.diabloDeathUnitId).toBe(-1)

    // Non-MonUMod-22 Diablo and dead-assigned (mode 12) Diablo must NOT record diabloDeathUnitId
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 2431, classId: 243, x: 7790, y: 5290, mode: 1, bossMods: [] },
    } as any)
    world.apply({ type: 'UnitMode', unitType: 'monster', id: 2431, mode: 0, lifePct: 0 } as any)
    expect(world.questLog.diabloDeathUnitId).toBe(-1)

    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 2432, classId: 243, x: 7792, y: 5292, mode: 12, bossMods: [22] },
    } as any)
    expect(world.questLog.diabloDeathUnitId).toBe(-1)

    // Real Diablo with MonUMod 22 transitioning to mode 0 (dying) records unitId 2433, spawns no missile
    const missilesBefore = world.getUnitsByType('missile').length
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 2433, classId: 243, x: 7795, y: 5295, mode: 1, bossMods: [22] },
    } as any)
    world.apply({ type: 'UnitMode', unitType: 'monster', id: 2433, mode: 0, lifePct: 0 } as any)
    expect(world.questLog.diabloDeathUnitId).toBe(2433)
    expect(world.getUnitsByType('missile').length).toBe(missilesBefore)

    // Arm 90s countdown at t=1000 (deadline=1090). Deferred strictly when deadline - 70 (1020) > now.
    world.questLog.setEndgameCountdownUnconditional113c(90, 1000)
    session.hudModel.syncFromWorld()
    expect(session.hudManager.endgameQuestState113c.diabloDeathUnitId).toBe(2433)
    expect(session.hudManager.endgameQuestState113c.diabloStillDying).toBe(true)
    expect(session.hudManager.getEndgameCountdownRemainingSec113c(1005)).toBe(0)
    expect(session.hudManager.getEndgameCountdownRemainingSec113c(1019)).toBe(0)
    expect(session.hudManager.getEndgameCountdownRemainingSec113c(1020)).toBe(70)

    // Transition Diablo mode 0 -> 12 (MONMODE_DEAD): banner immediately visible even at rem = 85
    world.apply({ type: 'UnitMode', unitType: 'monster', id: 2433, mode: 12, lifePct: 0 } as any)
    session.hudModel.syncFromWorld()
    expect(session.hudManager.endgameQuestState113c.diabloStillDying).toBe(false)
    expect(session.hudManager.getEndgameCountdownRemainingSec113c(1005)).toBe(85)

    // Re-arm and test UnitRemove clears diabloStillDying
    world.apply({ type: 'UnitMode', unitType: 'monster', id: 2433, mode: 0, lifePct: 0 } as any)
    session.hudModel.syncFromWorld()
    expect(session.hudManager.getEndgameCountdownRemainingSec113c(1005)).toBe(0)
    world.apply({ type: 'UnitRemove', unitType: 'monster', id: 2433 } as any)
    session.hudModel.syncFromWorld()
    expect(session.hudManager.endgameQuestState113c.diabloStillDying).toBe(false)
    expect(session.hudManager.getEndgameCountdownRemainingSec113c(1005)).toBe(85)

    // null/undefined records -1; reset restores -1
    world.questLog.recordDiabloDeathUnitId113c(null)
    expect(world.questLog.diabloDeathUnitId).toBe(-1)
    world.questLog.recordDiabloDeathUnitId113c(999)
    world.questLog.reset()
    expect(world.questLog.diabloDeathUnitId).toBe(-1)
  })

  it('[0x6FB030D0] pushes Compelling Orb stinger 4687 (350 ticks, resumeBlock=false) before spawn and writes stairs.id to cltCountdown only when stairs 386 exist', () => {
    expect(ORB_MIST_SONG_SOUND).toBe(4687)
    expect(ORB_MIST_SONG_DURATION_TICKS).toBe(350)

    const world = new ClientWorld()
    world.setCollisionChecker(() => false)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 777, classId: DURANCE_STAIRS_OBJECT_CLASS, x: 5012, y: 5994, mode: 0 },
    } as any)
    world.setNearRoomObjectFinder((_x, _y, classId) =>
      world.getUnitsByType('object').find((o) => o.classId === classId) ?? null,
    )
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 3660, classId: COMPELLING_ORB_MONSTER_CLASS, x: 5000, y: 6000, mode: 1, bossMods: [22] },
    } as any)
    world.drainWorldSoundRequests()

    const order: string[] = []
    const origPush = (world as any).pushSoundRequest.bind(world)
    vi.spyOn(world as any, 'pushSoundRequest').mockImplementation((req: any) => {
      if (req.stingerSoundId === 4687) order.push('stinger')
      return origPush(req)
    })
    const origSpawn = world.spawnMissileByKey.bind(world)
    vi.spyOn(world, 'spawnMissileByKey').mockImplementation((...args: Parameters<typeof world.spawnMissileByKey>) => {
      if (args[0] === 'orbmist') order.push('spawn')
      return origSpawn(...args)
    })

    world.apply({ type: 'UnitMode', unitType: 'monster', id: 3660, mode: 0, lifePct: 0 } as any)
    expect(order).toEqual(['stinger', 'spawn'])
    const sounds = world.drainWorldSoundRequests()
    expect(sounds.filter((s: any) => s.stingerSoundId === 4687)).toEqual([
      expect.objectContaining({
        stingerSoundId: 4687,
        stingerDelayTicks: 0,
        stingerDurationTicks: 350,
        resumeBlock: false,
      }),
    ])
    const mist = world.getUnitsByType('missile').find((m) => m.missileKey === 'orbmist')!
    expect(mist.cltCountdown).toBe(777)

    // Without stairs 386: no stinger, fallback target (x - 15, y - 15), cltCountdown unset
    const worldNoStairs = new ClientWorld()
    worldNoStairs.setCollisionChecker(() => false)
    worldNoStairs.setNearRoomObjectFinder(() => null)
    worldNoStairs.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 3661, classId: COMPELLING_ORB_MONSTER_CLASS, x: 5000, y: 6000, mode: 1, bossMods: [22] },
    } as any)
    worldNoStairs.drainWorldSoundRequests()
    worldNoStairs.apply({ type: 'UnitMode', unitType: 'monster', id: 3661, mode: 0, lifePct: 0 } as any)
    const noStairSounds = worldNoStairs.drainWorldSoundRequests()
    expect(noStairSounds.filter((s: any) => s.stingerSoundId === 4687)).toHaveLength(0)
    const mist2 = worldNoStairs.getUnitsByType('missile').find((m) => m.missileKey === 'orbmist')!
    expect([mist2.targetX, mist2.targetY]).toEqual([4985, 5985])
    expect(mist2.cltCountdown).toBeUndefined()
  })

  it('[0x6FB033F0] SpecialQuestEvent 12 sets act4Red everywhere, and in level 108 spawns diablo appears (372) + preloads Diablo (243)', () => {
    expect(DIABLO_MONSTER_CLASS_113C).toBe(243)

    // Outside Chaos Sanctuary (level 107): act4Red set, no missile 372, no preload
    const outSession = new OnlineSession()
    outSession.world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sorc', x: 7790, y: 5290 })
    ;(outSession.world as any).areaId = 107
    outSession.world.drainMonsterPreloadRequests()
    outSession.handleServerEvent(decodeD2gsS2cPacket(new Uint8Array([0x89, 12])))
    expect((outSession as any).questFx.act4Red).toBe(true)
    expect(outSession.world.getUnitsByType('missile').filter((m) => m.classId === 372)).toHaveLength(0)
    expect(outSession.world.drainMonsterPreloadRequests()).toEqual([])

    // Inside Chaos Sanctuary (level 108): spawns missile 372 and queues Diablo (243) preload
    const csSession = new OnlineSession()
    csSession.world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sorc', x: 7790, y: 5290 })
    ;(csSession.world as any).areaId = 108
    csSession.world.drainMonsterPreloadRequests()
    csSession.handleServerEvent(decodeD2gsS2cPacket(new Uint8Array([0x89, 12])))
    expect((csSession as any).questFx.act4Red).toBe(true)
    expect(csSession.world.getUnitsByType('missile').filter((m) => m.classId === 372)).toHaveLength(1)
    expect(csSession.world.drainMonsterPreloadRequests()).toContain(243)
  })

  it('[0x6FB03450] Horadric Staff show pushes stinger 4690 (725 ticks, resumeBlock=true) once before spawn, queues Duriel (211) preload, and clears on reset', () => {
    expect(HORADRIC_QUEST_MUSIC_SOUND).toBe(4690)
    expect(HORADRIC_QUEST_MUSIC_DURATION_TICKS).toBe(725)
    expect(DURIEL_MONSTER_CLASS).toBe(211)

    const session = new OnlineSession()
    const world = session.world
    world.setCollisionChecker(() => false)
    world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sorc', x: 300, y: 400 })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 1520, classId: HORADRIC_ORIFICE_OBJECT_CLASS, x: 302, y: 402, mode: 1 },
    } as any)
    vi.spyOn(session as any, 'findObjectNearLocalPlayer').mockImplementation((classId: unknown) =>
      world.getUnitsByType('object').find((o) => o.classId === classId) ?? null,
    )
    world.drainWorldSoundRequests()
    world.drainMonsterPreloadRequests()

    const order: string[] = []
    const pushedStingers: any[] = []
    const origPush = (world as any).pushSoundRequest.bind(world)
    vi.spyOn(world as any, 'pushSoundRequest').mockImplementation((req: any) => {
      if (req.stingerSoundId === 4690) {
        order.push('stinger')
        pushedStingers.push(req)
      }
      return origPush(req)
    })
    const origSpawn = world.spawnMissileByKey.bind(world)
    vi.spyOn(world, 'spawnMissileByKey').mockImplementation((...args: Parameters<typeof world.spawnMissileByKey>) => {
      if (args[0] === 'horadricstaff') order.push('spawn')
      return origSpawn(...args)
    })

    session.handleServerEvent(decodeD2gsS2cPacket(new Uint8Array([0x89, 3])))
    expect(order).toEqual(['stinger', 'spawn'])
    expect(pushedStingers).toEqual([
      expect.objectContaining({
        stingerSoundId: 4690,
        stingerDelayTicks: 0,
        stingerDurationTicks: 725,
        resumeBlock: true,
      }),
    ])
    expect(world.getUnitsByType('missile').filter((m) => m.classId === 338)).toHaveLength(1)
    const orifice = world.getUnit('object', 1520)!
    expect(HORADRIC_ORIFICE_OVERLAY).toBe(181)
    expect(orifice.overlays.map((o) => o.token)).toContain('light_jet')
    expect(world.drainMonsterPreloadRequests()).toContain(211)

    // ClientWorld.reset() clears pending monster preload requests
    world.spawnHoradricStaffAtOrifice(orifice)
    world.reset()
    expect(world.drainMonsterPreloadRequests()).toEqual([])
  })

  it('[0x6FB03550] Den of Evil lights check collision mask 0x05 (rejecting 0x01/0x04, allowing 0x0008/0x0800) and draw from gpPlayer.seed twice per attempt', () => {
    expect(DEN_OF_EVIL_LIGHT_COLLISION_MASK_113C).toBe(0x05)

    const world = new ClientWorld()
    world.apply({ type: 'PlayerAssign', unitId: 7, charClass: 1, name: 'Sorc', x: 100, y: 200 })
    const player = world.getUnit('player', 7)!
    player.seed.lo = 0x13572468
    player.seed.hi = 666
    const refSeed = { lo: player.seed.lo, hi: player.seed.hi }

    const expected: Array<[number, number]> = []
    for (let i = 0; i < 6; i++) {
      expected.push([100 + d2Rand(refSeed, 40), 200 + d2Rand(refSeed, 40)])
    }
    const [b0, b1, ok0, ok1, ok2] = expected as [
      [number, number],
      [number, number],
      [number, number],
      [number, number],
      [number, number],
    ]
    const seenMasks: number[] = []
    world.setCollisionMaskChecker((x, y, mask) => {
      seenMasks.push(mask)
      let cellBits = 0
      if (x === b0[0] && y === b0[1]) cellBits = 0x01 // wall
      else if (x === b1[0] && y === b1[1]) cellBits = 0x04 // missile-only barrier
      else if (x === ok0[0] && y === ok0[1]) cellBits = 0x0008 // unrelated bit -> allowed
      else if (x === ok1[0] && y === ok1[1]) cellBits = 0x0800 // unrelated bit -> allowed
      return (cellBits & mask) !== 0
    })

    const spawned = world.spawnDenOfEvilLightsInRoom(100, 200, 40, 40)
    expect(spawned).toHaveLength(3)
    expect(seenMasks.every((m) => m === 0x05)).toBe(true)
    expect(spawned.map((u) => [u.x, u.y])).toEqual([ok0, ok1, ok2])

    // Verify player.seed advanced strictly 5 * 2 = 10 times (NOT polluted by missileSeed)
    const after5 = { lo: 0x13572468, hi: 666 }
    for (let i = 0; i < 5; i++) {
      d2Rand(after5, 40)
      d2Rand(after5, 40)
    }
    expect(player.seed).toEqual(after5)
  })

  it('[0x6FB3AFD0] decays 0x1C4 by -6/frame when inactive/expired and passes raw amp=0 (no soundAmp=1 override) during ramp-up', () => {
    const world = new ClientWorld() as any
    world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sorc', x: 100, y: 100 })
    world.drainWorldSoundRequests()

    // Inactive frame with an active shake loop at vol=18 decays 18 -> 12 -> 6 -> 0 (stop)
    world._screenShake = {
      active: false,
      startMs: 0,
      rampUpMs: 0,
      sustainMs: 0,
      rampDownMs: 0,
      amplitude: 0,
      offsetX: 0,
      offsetY: 0,
    }
    world._screenShakeSoundActive = true
    world._screenShakeSoundVol = 18
    world._screenShakeSoundUnitId = 1

    const vols: Array<number | 'stop'> = []
    for (let i = 0; i < 3; i++) {
      world.updateScreenShake()
      const reqs = world.drainWorldSoundRequests() as any[]
      const r = reqs.find((x) => x.soundId === 0x1c4)
      vols.push(r.kind === 'unit-sound-stop' ? 'stop' : r.volume)
    }
    expect(vols).toEqual([12, 6, 'stop'])

    // Ramp-up with raw amp=0 while a prior shake loop is active at vol=18 must pass raw 0 (NOT 1 -> targetVol=12)
    world._screenShakeSoundActive = true
    world._screenShakeSoundVol = 18
    world._screenShakeSoundUnitId = 1
    world._simTimeMs = 1000
    world.startScreenShake(1000, 10, 2000, 0) // calls updateScreenShake() immediately; dt=0 -> amp=0
    const rampVols: Array<number | 'stop'> = []
    const takeShakeEvt = (): number | 'stop' => {
      const reqs = world.drainWorldSoundRequests() as any[]
      const r = reqs.find((x) => x.soundId === 0x1c4)
      expect(r).toBeDefined()
      return r.kind === 'unit-sound-stop' ? 'stop' : r.volume
    }
    rampVols.push(takeShakeEvt())
    world.updateScreenShake()
    rampVols.push(takeShakeEvt())
    world.updateScreenShake()
    rampVols.push(takeShakeEvt())
    // With raw amp=0: targetVol=0, so 18 -> 12 -> 6 -> stop (with old soundAmp=1 bug it stuck at 12, 12, 12)
    expect(rampVols).toEqual([12, 6, 'stop'])
  })

  it('[0x6FB77C80] initBallisticLobTraj3d113c preserves non-zero az and bounce params, zeroes x/y/vx/vy, clamps frames, and computes 32-bit vz', () => {
    const traj = createZeroTraj3d113c()
    traj.x = 12345
    traj.y = -6789
    traj.vx = 500
    traj.vy = -400
    traj.az = -0x2000
    traj.bounce = true
    traj.bouncesRemaining = 3
    traj.restitutionPct = 60

    const ret = initBallisticLobTraj3d113c(traj, 10.9, 30)
    expect(ret).toBe(traj)
    expect(traj.ballisticCountdown).toBe(true)
    expect(traj.ballisticFrames).toBe(10)
    expect(traj.x).toBe(0)
    expect(traj.y).toBe(0)
    expect(traj.vx).toBe(0)
    expect(traj.vy).toBe(0)
    expect(traj.z).toBe(30 << 11)
    expect(traj.az).toBe(-0x2000) // preserved!
    expect(traj.bounce).toBe(true)
    expect(traj.bouncesRemaining).toBe(3)
    expect(traj.restitutionPct).toBe(60)
    const expectedVz = (((-(30 << 11) - ((Math.imul(100, -0x2000) / 2) | 0)) | 0) / 10) | 0
    expect(traj.vz).toBe(expectedVz)

    // az=0 defaults to LOB_DEFAULT_AZ (-0x1000) and frames < 1 clamps to 1
    const zeroAz = lobTraj3d(0, 10, 0)
    expect(zeroAz.az).toBe(LOB_DEFAULT_AZ)
    expect(zeroAz.ballisticFrames).toBe(1)
    expect(zeroAz.ballisticCountdown).toBe(true)

    // spawnMissileByKey forwards custom lobAz (stepped once on create per 0x6FB635F5)
    const world = new ClientWorld()
    world.setCollisionChecker(() => false)
    const m = world.spawnMissileByKey('explosivepotion', 100, 100, 110, 100, {
      lob: true,
      lobHeight: 30,
      lobAz: -0x2800,
    })
    expect(m.traj3d?.az).toBe(-0x2800)
    expect(m.traj3d?.ballisticCountdown).toBe(true)
  })

  it('[0x6FB77E30] setTraj3dPosition113c writes 21.11 fixed-point axes, wires boneprison/izualghost/tyrael3 traj3d, and steps non-missile traj3d on tick', () => {
    setTraj3dPosition113c(null, 1, 2, 3)
    setTraj3dPosition113c(undefined, 1, 2, 3)

    const t = createZeroTraj3d113c()
    t.vx = 11
    t.vz = -22
    t.az = -0x1000
    t.rising = true
    t.screenOffsetX = 99
    setTraj3dPosition113c(t, -32, 32, -55)
    expect(t.x).toBe(-65536)
    expect(t.y).toBe(65536)
    expect(t.z).toBe(-55 << 11)
    expect(t.vx).toBe(11)
    expect(t.vz).toBe(-22)
    expect(t.az).toBe(-0x1000)
    expect(t.rising).toBe(true)
    expect(t.screenOffsetX).toBe(99)

    const bp2 = new ClientUnit({ unitType: 'monster', id: 341, classId: 341, x: 50, y: 50, mode: 1 })
    initClientMonsterSpecialTrajectory0x6FB570C0(bp2)
    expect(bp2.traj3d?.x).toBe(-32 << 11)
    expect(bp2.traj3d?.y).toBe(32 << 11)
    expect(bp2.traj3d?.stopped).toBe(true)
    expect(bp2.traj3d?.screenOffsetX).toBe(-32)
    expect(bp2.traj3d?.screenOffsetY).toBe(0)

    const world = new ClientWorld()
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 4060, classId: 406, x: 100, y: 100, mode: 1 },
    } as any)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 5210, classId: 521, x: 105, y: 105, mode: 1 },
    } as any)
    const iz = world.getUnit('monster', 4060)!
    const tyr = world.getUnit('monster', 5210)!
    expect(iz.traj3d?.z).toBe(-55 << 11)
    expect(iz.altitude).toBe(-55)
    expect(tyr.traj3d?.z).toBe(300 << 11)
    expect(tyr.altitude).toBe(300)

    world.tick(40)
    expect(iz.altitude).toBe(-54)
    expect(iz.traj3d?.z).toBe(-54 << 11)
    expect(tyr.altitude).toBe(298)
    expect(tyr.traj3d?.z).toBe(298 << 11)
  })

  it('[0x6FB77F40] exposes projected screen offsets, applies them to non-missile drawables + overlays (keeping sortY), and shifts ClientUnit.getHitBox()', () => {
    expect(getTraj3dScreenX113c(null)).toBe(0)
    expect(getTraj3dScreenY113c(null)).toBe(0)
    expect(getTraj3dScreenZ113c(null)).toBe(0)

    const t = createZeroTraj3d113c()
    setTraj3dPosition113c(t, 32, 32, 40)
    t.rising = true
    t.targetZ = 100
    // Before stepTraj3dZ, cached screen offsets are unset -> 0
    expect(getTraj3dScreenX113c(t)).toBe(0)
    expect(getTraj3dScreenY113c(t)).toBe(0)
    expect(getTraj3dScreenZ113c(t)).toBe(0)
    stepTraj3dZ(t)
    // (32 - 32) >> 1 = 0, (32 + 32) >> 2 = 16, -(40) = -40
    expect(getTraj3dScreenX113c(t)).toBe(0)
    expect(getTraj3dScreenY113c(t)).toBe(16)
    expect(getTraj3dScreenZ113c(t)).toBe(-40)

    // Non-missile unit (boneprison2 class 341: (-32, 32) -> (-32, 0), boneprison3 class 342: (32, 32) -> (0, 16))
    const session = new OnlineSession()
    session.world.apply({ type: 'PlayerAssign', unitId: 1, charClass: 1, name: 'Sorc', x: 100, y: 100 })
    session.world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 3410, classId: 341, x: 100, y: 100, mode: 1 },
    } as any)
    session.world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 3420, classId: 342, x: 100, y: 100, mode: 1 },
    } as any)
    // Monster 5 (zombie, no NOOVLY flag) with a 3D trajectory + attached overlay verifies overlayDrawables offset
    session.world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 5005, classId: 5, x: 100, y: 100, mode: 1 },
    } as any)
    const zombie = session.world.getUnit('monster', 5005)!
    const zTraj = createZeroTraj3d113c()
    setTraj3dPosition113c(zTraj, 32, 32, 0)
    zTraj.screenOffsetX = -10
    zTraj.screenOffsetY = 16
    zTraj.screenOffsetZ = 0
    zTraj.stopped = true
    zombie.traj3d = zTraj
    session.world.attachServerOverlay(zombie, HORADRIC_ORIFICE_OVERLAY)

    const renderUnits = session.buildRenderableUnits()
    const ru2 = renderUnits.find((u) => u.kind === 'monster' && u.id === 3410)!
    expect(ru2.trajScreenOffsetX).toBe(-32)
    expect(ru2.trajScreenOffsetY).toBeUndefined() // 0 omitted
    const ru3 = renderUnits.find((u) => u.kind === 'monster' && u.id === 3420)!
    expect(ru3.trajScreenOffsetX).toBeUndefined() // 0 omitted
    expect(ru3.trajScreenOffsetY).toBe(16)
    const ruZ = renderUnits.find((u) => u.kind === 'monster' && u.id === 5005)!
    expect(ruZ.trajScreenOffsetX).toBe(-10)
    expect(ruZ.trajScreenOffsetY).toBe(16)

    const baseResult = buildSceneDrawables([
      { ...ru2, trajScreenOffsetX: undefined, trajScreenOffsetY: undefined },
      { ...ru3, trajScreenOffsetX: undefined, trajScreenOffsetY: undefined },
      { ...ruZ, trajScreenOffsetX: undefined, trajScreenOffsetY: undefined },
    ])
    const offResult = buildSceneDrawables([ru2, ru3, ruZ])
    const baseUnit2 = baseResult.unitDrawables.find((d) => d.id === 3410)!
    const offUnit2 = offResult.unitDrawables.find((d) => d.id === 3410)!
    expect(offUnit2.worldX).toBe(baseUnit2.worldX - 32)
    expect(offUnit2.worldY).toBe(baseUnit2.worldY)
    expect(offUnit2.sortY).toBe(baseUnit2.sortY)
    const baseUnit3 = baseResult.unitDrawables.find((d) => d.id === 3420)!
    const offUnit3 = offResult.unitDrawables.find((d) => d.id === 3420)!
    expect(offUnit3.worldX).toBe(baseUnit3.worldX)
    expect(offUnit3.worldY).toBe(baseUnit3.worldY + 16)
    expect(offUnit3.sortY).toBe(baseUnit3.sortY)
    const baseOv = baseResult.overlayDrawables[0]
    const offOv = offResult.overlayDrawables[0]
    expect(baseOv).toBeDefined()
    expect(offOv).toBeDefined()
    expect(offOv!.worldX).toBe(baseOv!.worldX - 10)
    expect(offOv!.worldY).toBe(baseOv!.worldY + 16)
    expect(offOv!.sortY).toBe(baseOv!.sortY)

    // ClientUnit.getHitBox() shifts left by screenX and top by screenY + screenZ, preserving width/height
    const unit = new ClientUnit({ unitType: 'monster', id: 88, classId: 5, x: 0, y: 0, mode: 1 })
    const baseBox = unit.getHitBox()
    const ht = createZeroTraj3d113c()
    setTraj3dPosition113c(ht, 32, 32, 40)
    ht.screenOffsetX = -10
    ht.screenOffsetY = 16
    ht.screenOffsetZ = -40
    unit.traj3d = ht
    const shifted = unit.getHitBox()
    expect(shifted).toEqual({
      left: baseBox.left - 10,
      top: baseBox.top + 16 - 40,
      width: baseBox.width,
      height: baseBox.height,
    })
  })
})

describe('Cluster F — Draw, Render, Wall Fade, Backdrop, Input & UI Panels', () => {
  function makeCommandMapperHarness() {
    const world = new ClientWorld()
    const hudManager = new HudManager()
    const sent: unknown[] = []
    const hudModel = new HudModel({
      world,
      hudManager,
      onCommand: (cmd) => sent.push(cmd),
    })
    hudManager.commandSink = hudModel
    const camera = new ViewportCamera(VIEWPORT_800x600)
    camera.snapTo(5000, 5000)
    const mapper = new CommandMapper({
      world,
      hudManager,
      hudModel,
      camera,
      sendCommand: (cmd) => sent.push(cmd),
    })
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 0x12345678, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: {
        unitType: 0,
        id: 1,
        classId: 1,
        name: 'Hero',
        x: 5000,
        y: 5000,
        mode: 1,
        lifePct: 128,
      },
    })
    return { world, hudManager, hudModel, camera, mapper, sent }
  }

  function makeSyntheticWallDt1(tiles: ReadonlyArray<{ type: number; style: number; sequence: number; roofHeight?: number }>): Dt1 {
    const subTileFlags = new Uint8Array(25)
    return {
      versionMajor: 7,
      versionMinor: 6,
      tiles: tiles.map((t) => ({
        direction: 0,
        roofHeight: t.roofHeight ?? 0,
        sound: 0,
        animated: false,
        height: -80,
        width: 160,
        type: t.type,
        style: t.style,
        sequence: t.sequence,
        rarity: 1,
        subTileFlags,
        blocks: [{ x: 0, y: 0, format: 1, pixels: new Uint8Array(256).fill(1) }],
      })),
    } as unknown as Dt1
  }

  function makeWallCellEntry(type: number, style: number, sequence: number, tileFlags?: number) {
    return {
      prop1: 1,
      sequence,
      style,
      type,
      unknown1: 0,
      unknown2: 0,
      hidden: false,
      unwalkable: false,
      collisionFlags: 0,
      ...(tileFlags !== undefined ? { tileFlags } : {}),
    }
  }

  it('[0x6FAC3A00] DrawRoofs draws roofs in outer 4-pass wallLayer order (1..4), skips layer 0, and skips dwFlags & 0x408', () => {
    expect(ROOF_WALL_LAYER_COUNT_113C).toBe(4)
    expect(resolveWallLayer113c({ tileFlags: 3 << 14 })).toBe(3)
    expect(resolveWallLayer113c({ tileFlags: 0 })).toBe(0)
    expect(resolveWallLayer113c({})).toBe(1)

    const dt1 = makeSyntheticWallDt1([
      { type: 15, style: 0, sequence: 1, roofHeight: 64 },
      { type: 15, style: 0, sequence: 2, roofHeight: 64 },
      { type: 15, style: 0, sequence: 3, roofHeight: 64 },
      { type: 15, style: 0, sequence: 4, roofHeight: 64 },
    ])
    const ds1: Ds1 = {
      version: 18,
      width: 2,
      height: 1,
      act: 1,
      substitutionType: 0,
      wallLayers: 4,
      floorLayers: 0,
      objects: [],
      npcPathOffset: null,
      cells: [
        [
          {
            // Cell (0,0) has layer 4 roof and layer 2 roof (in reverse input order).
            walls: [
              makeWallCellEntry(15, 0, 4, 4 << 14),
              makeWallCellEntry(15, 0, 2, 2 << 14),
            ],
            floors: [],
            shadows: [],
            substitutions: [],
            dt1Mask: 1,
          },
          {
            // Cell (1,0) is nearer (cellX+cellY=1) but carries layer 1 and layer 3 roofs.
            walls: [
              makeWallCellEntry(15, 0, 3, 3 << 14),
              makeWallCellEntry(15, 0, 1, 1 << 14),
            ],
            floors: [],
            shadows: [],
            substitutions: [],
            dt1Mask: 1,
          },
        ],
      ],
    }
    const scene = buildIsoMapScene(ds1, [dt1], 0)
    expect(scene.roofs.map((r) => r.wallLayer)).toEqual([1, 2, 3, 4])
    expect(scene.roofs.map((r) => r.tileFlags)).toEqual([1 << 14, 2 << 14, 3 << 14, 4 << 14])

    // renderSceneSourceFrame enforces outer wall-layer passes 1..4 even on an unsorted snapshot,
    // skips layer 0 and skips dwFlags & 0x408 (0x400 hidden-pop and 0x008).
    const drawnPages: number[] = []
    const mkRoofQuad = (page: number, cellX: number, wallLayer?: number, tileFlags?: number) => ({
      cellX,
      cellY: 0,
      act: 1,
      sortY: cellX * 40,
      worldX: 0,
      worldY: 0,
      type: 15,
      roofHeight: 64,
      ...(wallLayer !== undefined ? { wallLayer } : {}),
      ...(tileFlags !== undefined ? { tileFlags } : {}),
      placement: { page, x: 0, y: 0, width: 160, height: 80 },
    })
    const snapshot = {
      tick: 1,
      worldReady: true,
      actId: 1,
      levelId: 1,
      viewportProfile: VIEWPORT_800x600,
      camera: { x: 0, y: 0, zoom: 1 },
      playerWorld: { x: 0, y: 0 },
      playerSubTile: { x: 0, y: 0 },
      playerLocalSubTile: { x: 0, y: 0 },
      cameraTopLeft: { x: -400, y: -300 },
      floorQuads: [],
      shadowQuads: [],
      lowerWallQuads: [],
      upperWallQuads: [],
      roofQuads: [
        mkRoofQuad(40, 0, 4, 4 << 14),
        mkRoofQuad(20, 0, undefined, 2 << 14),
        mkRoofQuad(99, 0, 1, (1 << 14) | 0x400),
        mkRoofQuad(98, 0, 1, (1 << 14) | 0x008),
        mkRoofQuad(97, 0, undefined, 0), // layer 0: skipped
        mkRoofQuad(10, 5, 1, 1 << 14), // nearer cell, layer 1 must still draw first
        mkRoofQuad(30, 0, 3, 3 << 14), // layer 3 draws once (no triple-blend)
      ],
      entities: {
        unitDrawables: [],
        missileDrawables: [],
        overlayDrawables: [],
        sortedDrawables: [],
        pointLights: [],
        lightEmitters: [],
      },
    }
    const renderer = {
      begin() {},
      end() {},
      flush() {},
      setUnitLight() {},
      setLighting() {},
      setBlendMode() {},
      draw(_f: unknown, _x: number, _y: number, opts?: { atlas?: { page?: number } }) {
        if (opts?.atlas?.page !== undefined) drawnPages.push(opts.atlas.page)
      },
    }
    renderSceneSourceFrame({
      source: { buildFrameSnapshot: () => snapshot, getLevelView: () => null },
      lightingPreset: 'classic',
      renderer: renderer as never,
      tileGpuCache: { ensureActPalette() {}, getPageHandle: (_act: number, page: number) => ({ page }) },
    } as never)
    expect(drawnPages).toEqual([10, 20, 30, 40])

    // D2Client.dll 0x6FAC3B26..0x6FAC3B2F: visible pop fade clears only 0x400, still skipping 0x008.
    drawnPages.length = 0
    const popSnapshot = {
      ...snapshot,
      levelId: 2,
      playerLocalSubTile: { x: 50, y: 50 }, // outside pop box [0, 10) x [0, 10) -> visible: true
      pops: [{ index: 1, subIndex: 7, box: { x: 0, y: 0, width: 2, height: 2 } }],
      roofQuads: [
        { ...mkRoofQuad(51, 0, 1, (1 << 14) | 0x400), style: 7 }, // 0x400 cleared -> drawn
        { ...mkRoofQuad(52, 0, 1, (1 << 14) | 0x008), style: 7 }, // 0x008 persists -> skipped
        { ...mkRoofQuad(53, 0, 1, (1 << 14) | 0x408), style: 7 }, // 0x008 persists -> skipped
      ],
    }
    renderSceneSourceFrame({
      source: { buildFrameSnapshot: () => popSnapshot, getLevelView: () => null },
      lightingPreset: 'classic',
      renderer: renderer as never,
      tileGpuCache: { ensureActPalette() {}, getPageHandle: (_act: number, page: number) => ({ page }) },
    } as never)
    expect(drawnPages).toEqual([51])
  })

  it('[0x6FB010B0] breaks equal-priority hover ties by squared isometric screen-pixel distance, not sub-tile Euclidean distance', () => {
    // NW-SE (dx=3, dy=-3): sub-tile dist^2 = 18, px = 6*16 = 96, py = 0 -> 9216.
    // NE-SW (dx=3, dy=3):  sub-tile dist^2 = 18, px = 0, py = 6*8 = 48 -> 2304 (4:1 ratio).
    expect(unitScreenPixelDistSq113c(5003, 4997, 5000, 5000)).toBe(9216)
    expect(unitScreenPixelDistSq113c(5003, 5003, 5000, 5000)).toBe(2304)
    // Monster A (5002, 4998): sub-tile dist^2 = 8 (closer in sub-tiles!), screen dist^2 = (64)^2 = 4096.
    // Monster B (5003, 5003): sub-tile dist^2 = 18 (farther in sub-tiles!), screen dist^2 = (48)^2 = 2304.
    expect(unitScreenPixelDistSq113c(5002, 4998, 5000, 5000)).toBe(4096)

    const { world, hudManager, hudModel, sent } = makeCommandMapperHarness()
    // Project both monsters to the exact same screen pixel so only the tie-break separates them.
    const sameSpotCamera = {
      subX: 5000,
      subY: 5000,
      viewportProfile: VIEWPORT_800x600,
      subtileToScreen: () => ({ x: 400, y: 300 }),
      screenToSubtile: () => ({ x: 5002, y: 5002 }),
      snapTo() {},
      update() {},
      resize() {},
    }
    const mapper = new CommandMapper({
      world,
      hudManager,
      hudModel,
      camera: sameSpotCamera,
      sendCommand: (cmd) => sent.push(cmd),
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 101, classId: 0, name: 'SubtileCloser', x: 5002, y: 4998, mode: 1, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 102, classId: 0, name: 'ScreenCloser', x: 5003, y: 5003, mode: 1, lifePct: 128 },
    })
    const picked = mapper.resolvePointerTarget(400, 300).hoveredUnit
    expect(picked?.id).toBe(102)
  })

  it('[0x6FB010F0] applies active screen shake offset and perspective unwarp consistently between subTileToScreen and screenToSubTile', () => {
    const pt = subTileToScreen(5010, 4995, 5000, 5000, VIEWPORT_800x600, 200, 17, -11)
    const ptNoShake = subTileToScreen(5010, 4995, 5000, 5000, VIEWPORT_800x600, 200, 0, 0)
    expect(pt.x).toBe(ptNoShake.x - 17)
    expect(pt.y).toBe(ptNoShake.y + 11)

    const back = screenToSubTile(pt.x, pt.y, 5000, 5000, VIEWPORT_800x600, 200, 17, -11)
    expect(back.x).toBeCloseTo(5010, 6)
    expect(back.y).toBeCloseTo(4995, 6)

    // Perspective unwarp (0x6FB010F5..0x6FB01148): y' = y - trunc(y/40), x' = x + trunc((40 - trunc(y'/4))*(x - 400)/400).
    // At (600, 80, 800): y' = 80 - 2 = 78; trunc(78/4) = 19; (40 - 19) * 200 / 400 = 10.5 -> 10; x' = 610.
    expect(unwarpPerspectiveScreenPoint113c(600, 80, 800)).toEqual({ x: 610, y: 78 })
    expect(unwarpPerspectiveScreenPoint113c(400, 120, 800)).toEqual({ x: 400, y: 117 })
    expect(unwarpPerspectiveScreenPoint113c(200, 80, 0)).toEqual({ x: 200, y: 80 })
    const perspBack = screenToSubTile(600, 80, 5000, 5000, VIEWPORT_800x600, 0, 0, 0, true)
    const directBack = screenToSubTile(610, 78, 5000, 5000, VIEWPORT_800x600, 0, 0, 0, false)
    expect(perspBack).toEqual(directBack)

    // CommandMapper syncs world.screenShake into ViewportCamera during hit-testing.
    const { world, camera, mapper } = makeCommandMapperHarness()
    const shake = world.screenShake as unknown as { offsetX: number; offsetY: number }
    shake.offsetX = 48
    shake.offsetY = -24
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 1, id: 201, classId: 0, name: 'Shaken', x: 5006, y: 5000, mode: 1, lifePct: 128 },
    })
    const drawnAt = subTileToScreen(5006, 5000, 5000, 5000, VIEWPORT_800x600, 0, 48, -24)
    const hit = mapper.resolvePointerTarget(drawnAt.x, drawnAt.y).hoveredUnit
    expect(camera.shakeOffsetX).toBe(48)
    expect(camera.shakeOffsetY).toBe(-24)
    expect(hit?.id).toBe(201)
  })

  it('[0x6FB01A80] GetSelectedUnit clears selectionLocked & lockedTargetUnit when HitTest fails, while preserving empty-ground hold lock', () => {
    const cases: Array<{ label: string; invalidate: (u: ClientUnit, world: ClientWorld) => void }> = [
      { label: 'hidden', invalidate: (u) => { u.hidden = true } },
      { label: 'clientNoDraw', invalidate: (u) => { u.clientNoDraw = true } },
      { label: 'submerged/targetableCleared', invalidate: (u) => { u.unitTargetFlags = 0 } },
      { label: 'sandLeaperJump', invalidate: (u) => { u.classId = 80; u.mode = 14 } },
      { label: 'removed', invalidate: (u, w) => { w.apply({ type: 'UnitRemove', unitType: 1, id: u.id }) } },
    ]
    for (const tc of cases) {
      const { world, camera, mapper } = makeCommandMapperHarness()
      world.apply({
        type: 'UnitAssign',
        unit: { unitType: 1, id: 300, classId: 0, name: 'Fallen', x: 5005, y: 5000, mode: 1, lifePct: 128 },
      })
      const pos = camera.subtileToScreen(5005, 5000)
      mapper.handlePointerDown(pos.x, pos.y, 0, 1000)
      expect((mapper as unknown as { selectionLocked: boolean }).selectionLocked, tc.label).toBe(true)
      const unit = world.getUnit('monster', 300)!
      tc.invalidate(unit, world)
      mapper.tick(2000)
      expect((mapper as unknown as { selectionLocked: boolean }).selectionLocked, tc.label).toBe(false)
      expect((mapper as unknown as { lockedTargetUnit: unknown }).lockedTargetUnit, tc.label).toBeNull()
    }

    // Empty-ground hold lock stays latched when no unit is locked (`0x6FB01A80..0x6FB01A87`).
    const { camera, mapper } = makeCommandMapperHarness()
    const ground = camera.subtileToScreen(5008, 5000)
    mapper.handlePointerDown(ground.x, ground.y, 0, 1000)
    expect((mapper as unknown as { selectionLocked: boolean }).selectionLocked).toBe(true)
    expect((mapper as unknown as { lockedTargetUnit: unknown }).lockedTargetUnit).toBeNull()
    mapper.tick(2000)
    expect((mapper as unknown as { selectionLocked: boolean }).selectionLocked).toBe(true)
  })

  it('[0x6FB0A9A0] FpsCounter113c averages skipped frames over 3000 ms, maps all 7 video modes, and renders /fps & /framerate at 1.13c coordinates', () => {
    expect(FPS_SKIP_WINDOW_MS_113C).toBe(3000)
    expect(videoModeLabel113c(1)).toBe('Software')
    expect(videoModeLabel113c(2)).toBe('Software')
    expect(videoModeLabel113c(3)).toBe('DirectDraw')
    expect(videoModeLabel113c(4)).toBe('Glide')
    expect(videoModeLabel113c(5)).toBe('OpenGL')
    expect(videoModeLabel113c(6)).toBe('Direct3D')
    expect(videoModeLabel113c(7)).toBe('RAVE')
    expect(videoModeLabel113c(0)).toBe('Unknown')
    expect(videoModeLabel113c(99)).toBe('Unknown')

    const counter = new FpsCounter113c()
    counter.frame(0)
    counter.recordSkippedFrames(7)
    counter.recordSkippedFrames(3) // total 10 -> trunc(10/3) = 3
    counter.frame(3000) // strict `>` 3000: not rolled yet
    expect(counter.skip).toBe(0)
    counter.frame(3001)
    expect(counter.skip).toBe(3)
    counter.recordSkippedFrames(2) // trunc(2/3) = 0
    counter.frame(6002)
    expect(counter.skip).toBe(0)

    const hud = new HudManager()
    hud.showFps = true
    hud.currentFps = 25
    hud.skippedFps = 3
    hud.pingMs = 42
    hud.videoMode = 'WebGL2'
    hud.fpsExtendedStats = {
      gfxMemory: 111,
      cofMemory: 12,
      cofMemoryMax: 24,
      spriteCacheMemory: 34,
      spriteCacheMemoryMax: 68,
      asyncFiles: 5,
      celDataCacheMemory: 78,
      celDataCacheMemoryMax: 90,
    }
    const calls: Array<{ text: string; x: number; y: number; align?: string | undefined }> = []
    ;(hud as unknown as { font: unknown }).font = {
      measureText: () => 20,
      drawText: (_c: unknown, text: string, x: number, y: number, opts?: { align?: string }) => {
        calls.push({ text, x, y, align: opts?.align })
      },
    }
    const shift = FONT_BASELINE_OFFSET.font16
    hud.fpsMode = 'compact'
    renderChatOverlay(hud, {} as never, 1280, 1000)
    expect(calls).toEqual([
      { text: '25 FPS  3 Skip', x: FPS_OVERLAY_LAYOUT_113C.fpsX, y: 2 + shift, align: 'left' },
      { text: 'Ping: 42', x: FPS_OVERLAY_LAYOUT_113C.pingX, y: 2 + shift, align: 'left' },
      { text: 'Video: WebGL2', x: FPS_OVERLAY_LAYOUT_113C.videoX, y: 2 + shift, align: 'left' },
    ])

    calls.length = 0
    hud.fpsMode = 'full'
    renderChatOverlay(hud, {} as never, 1280, 1000)
    expect(calls).toHaveLength(8)
    expect(calls.slice(3)).toEqual([
      { text: 'GFX Memory->111', x: 10, y: 0x78 + shift, align: 'left' },
      { text: 'COF Memory->12 of 24', x: 10, y: 0x84 + shift, align: 'left' },
      { text: 'Sprite Cache Memory->34 of 68', x: 10, y: 0x90 + shift, align: 'left' },
      { text: 'Async Files->5', x: 10, y: 0x9c + shift, align: 'left' },
      { text: 'CelData Cache Memory->78 of 90', x: 10, y: 0xa8 + shift, align: 'left' },
    ])
  })

  it('[0x6FB17FD0] D2TextSlid_Draw renders pressed arrow frames, auto-repeats on counter % 10 != 0, highlights selected entry, resolves per-entry font, and uses 14*line + 2*entry spacing', () => {
    const wp = new WorldPanelsHud()
    wp.viewportWidth = 800
    wp.viewportHeight = 600
    wp.messageLogSelectable = true
    wp.messageLogSelectedIndex = 0
    wp.messageLogDefaultFont = 'fontingamechat'
    wp.messageLogEntrySpacing = 2
    // Entry 0 wraps to 2 lines; Entry 1 stays 1 line with explicit font 1 (font16); Entry 2 uses 0x0e (default).
    wp.messageLogEntries = [
      { text: 'ALPHA_LINE '.repeat(12).trim(), color: 0 },
      { text: 'BETA_SECOND', color: 0, font: 1 },
      { text: 'GAMMA_DEFAULT', color: 4, font: 0x0e },
    ]
    const drawnTexts: Array<{ text: string; y: number; color?: string | undefined; font?: string | undefined }> = []
    const drawnFrames: number[] = []
    const fakeFont = {
      measureText: (s: string) => s.length * 10,
      drawText: (_c: unknown, text: string, _x: number, y: number, opts?: { color?: string; font?: string }) => {
        drawnTexts.push({ text, y, color: opts?.color, font: opts?.font })
      },
    }
    const textSlidImg = { complete: true, naturalWidth: 168, naturalHeight: 13 } as unknown as HTMLImageElement
    const fakeCtx = {
      fillStyle: '',
      strokeStyle: '',
      fillRect() {},
      strokeRect() {},
      save() {},
      restore() {},
      drawImage: (_img: unknown, sx: number) => {
        drawnFrames.push(sx / 12)
      },
    } as unknown as CanvasRenderingContext2D

    wp.renderActiveLeftPanel(fakeCtx, 'msg', fakeFont as never, { boxPiecesImg: null, textSlidImg }, 800, 600)
    // Normal up=9, down=8.
    expect(drawnFrames[0]).toBe(9)
    expect(drawnFrames.includes(8)).toBe(true)

    const beta = drawnTexts.find((d) => d.text === 'BETA_SECOND')!
    const gamma = drawnTexts.find((d) => d.text === 'GAMMA_DEFAULT')!
    const alphaLines = drawnTexts.filter((d) => d.text.includes('ALPHA_LINE'))
    expect(alphaLines.length).toBeGreaterThanOrEqual(2)
    expect(alphaLines.every((d) => d.color === 'blue')).toBe(true)
    expect(alphaLines[1]!.y - alphaLines[0]!.y).toBe(14)
    expect(beta.y - alphaLines[alphaLines.length - 1]!.y).toBe(16) // 14 line + 2 entry spacing
    expect(beta.font).toBe('font16')
    expect(gamma.font).toBe('fontingamechat')

    // Click up arrow with enough entries to scroll; verify pressed frame 11 and auto-repeat skips counter=10.
    wp.messageLogEntries = Array.from({ length: 60 }, (_, i) => ({ text: `Line ${i}`, color: 0 }))
    wp.messageLogScrollOffset = 0
    // frameW = 780, boxX = 5, sliderX = 767, sliderTopY = 68.
    wp.handleActiveLeftPanelClick('msg', 770, 72)
    expect(wp.messageLogPressedArrow).toBe('up')
    expect(wp.messageLogScrollOffset).toBe(1)

    const deltas: number[] = []
    for (let tick = 1; tick <= 12; tick += 1) {
      drawnFrames.length = 0
      const before = wp.messageLogScrollOffset
      wp.renderActiveLeftPanel(fakeCtx, 'msg', fakeFont as never, { boxPiecesImg: null, textSlidImg }, 800, 600)
      expect(drawnFrames[0]).toBe(11)
      deltas.push(wp.messageLogScrollOffset - before)
    }
    expect(deltas).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1, 1])

    wp.releaseCloseButton(0, 0, 0, 0)
    expect(wp.messageLogPressedArrow).toBeNull()
    expect(wp.messageLogRepeatCounter).toBe(0)
  })

  it('[0x6FB1B5A0] selects 4-tier gold inventory sprite keys when packed, falls back to invgld, and draws active UI item overlays centered on icon & cursor', () => {
    expect(getGoldStackTier113c(0)).toBe(0)
    expect(getGoldStackTier113c(99)).toBe(0)
    expect(getGoldStackTier113c(100)).toBe(1)
    expect(getGoldStackTier113c(499)).toBe(1)
    expect(getGoldStackTier113c(500)).toBe(2)
    expect(getGoldStackTier113c(4999)).toBe(2)
    expect(getGoldStackTier113c(5000)).toBe(3)
    expect(getGoldInvKey113c(500)).toBe('invgld_2')

    const r0 = { x: 0, y: 0, w: 28, h: 28 }
    const r2 = { x: 56, y: 0, w: 28, h: 28 }
    const r3 = { x: 84, y: 0, w: 28, h: 28 }
    const rBase = { x: 112, y: 0, w: 28, h: 28 }
    const tiered = { invgld: rBase, invgld_0: r0, invgld_2: r2, invgld_3: r3 }
    expect(resolveItemSpriteKey({ code: 'gld', amount: 50 }, tiered)?.baseKey).toBe('invgld_0')
    expect(resolveItemSpriteKey({ code: 'gld', amount: 250 }, tiered)?.baseKey).toBe('invgld') // tier 1 missing -> base
    expect(resolveItemSpriteKey({ code: 'gld', amount: 500 }, tiered)?.baseKey).toBe('invgld_2')
    expect(resolveItemSpriteRect({ isGold: true, quantity: 9999 }, tiered)).toEqual(r3)
    expect(resolveItemSpriteRect({ code: 'gld', amount: 9999 }, { invgld: rBase })).toEqual(rBase)

    const overlayCalls: UiItemOverlayDrawArgs[] = []
    const fakeCtx = {
      globalAlpha: 1,
      save() {},
      restore() {},
      drawImage() {},
    } as unknown as CanvasRenderingContext2D
    const fakeAtlas = {} as unknown as CanvasImageSource
    const drawn = drawResolvedItemIcon(
      fakeCtx,
      { baseKey: 'invgld', overlays: [{ token: 'itemgleam', frameIndex: 2 }] },
      100,
      200,
      28,
      56,
      fakeAtlas,
      { x: 0, y: 0, w: 28, h: 56 },
      null,
      { overlayRenderer: (a) => overlayCalls.push(a), nowMs: 1000 },
    )
    expect(drawn).toBe(true)
    expect(overlayCalls).toHaveLength(1)
    expect(overlayCalls[0]).toMatchObject({ token: 'itemgleam', frameIndex: 2, centerX: 114, centerY: 228 })

    overlayCalls.length = 0
    const cursor = new CursorController()
    cursor.mouseX = 300
    cursor.mouseY = 400
    cursor.render(fakeCtx, null, 1000, {
      atlas: fakeAtlas,
      rect: { x: 0, y: 0, w: 28, h: 56 },
      overlays: [{ token: 'itemgleam', frameIndex: 1 }],
      overlayRenderer: (a) => overlayCalls.push(a),
    })
    expect(overlayCalls).toHaveLength(1)
    expect(overlayCalls[0]).toMatchObject({ token: 'itemgleam', frameIndex: 1, centerX: 300, centerY: 400 })
  })

  it('[0x6FB2A340] orders stacked upper and lower walls on the same cell ascending by (dwFlags >> 14) & 7', () => {
    const dt1 = makeSyntheticWallDt1([
      { type: 1, style: 0, sequence: 1 },
      { type: 1, style: 0, sequence: 2 },
      { type: 1, style: 0, sequence: 3 },
      { type: 16, style: 0, sequence: 1 },
      { type: 16, style: 0, sequence: 2 },
    ])
    const ds1: Ds1 = {
      version: 18,
      width: 1,
      height: 1,
      act: 1,
      substitutionType: 0,
      wallLayers: 5,
      floorLayers: 0,
      objects: [],
      npcPathOffset: null,
      cells: [
        [
          {
            walls: [
              makeWallCellEntry(1, 0, 3, 3 << 14),
              makeWallCellEntry(1, 0, 1, 1 << 14),
              makeWallCellEntry(1, 0, 2, 2 << 14),
              makeWallCellEntry(16, 0, 2, 2 << 14),
              makeWallCellEntry(16, 0, 1, 1 << 14),
            ],
            floors: [],
            shadows: [],
            substitutions: [],
            dt1Mask: 1,
          },
        ],
      ],
    }
    const scene = buildIsoMapScene(ds1, [dt1], 0)
    expect(scene.walls.filter((w) => !w.isLowerWall).map((w) => w.wallLayer)).toEqual([1, 2, 3])
    expect(scene.walls.filter((w) => w.isLowerWall === true).map((w) => w.wallLayer)).toEqual([1, 2])

    const mkWall = (tile: number, type: number, isLowerWall: boolean, wallLayer: number): LevelDrawItem =>
      ({
        x: 320,
        y: 0,
        cellX: 1,
        cellY: 1,
        library: 0,
        tile,
        frameIndex: tile,
        type,
        wallLayer,
        tileFlags: wallLayer << 14,
        ...(isLowerWall ? { isLowerWall: true } : {}),
        dt1Path: 'test.dt1',
        placement: { act: 1, page: 0, x: 0, y: 0, width: 160, height: 80 },
        blockCount: 1,
      }) as unknown as LevelDrawItem
    const baseLv = makeClusterCLevelView(1, [])
    const lv = {
      ...baseLv,
      walls: [
        mkWall(10, 1, false, 4),
        mkWall(11, 1, false, 1),
        mkWall(12, 1, false, 3),
        mkWall(20, 16, true, 3),
        mkWall(21, 16, true, 1),
      ],
    }
    const src = new ClientWorldSceneSource(
      () => ({
        tick: 1,
        actId: 1,
        levelId: 1,
        playerSubX: 5,
        playerSubY: 5,
        leftPanelOpen: false,
        rightPanelOpen: false,
        ambient: null,
        levelView: lv,
        neighbourLevelViews: [],
        units: [],
      }),
      '800x600',
    )
    const snap = src.buildFrameSnapshot(0)
    expect(snap.upperWallQuads.map((q) => q.wallLayer)).toEqual([1, 3, 4])
    expect(snap.lowerWallQuads.map((q) => q.wallLayer)).toEqual([1, 3])
  })

  it('[0x6FB2AF20] overhead bubble de-overlapper enforces 16-slot cap, bounded 2D 400x280 search, and drops the 17th bubble without stretching fillRect', () => {
    expect(OVERHEAD_BUBBLE_SIGN_TABLE_113C).toEqual([1, 1, -1, 1, 1, -1, -1, -1])

    const placed: OverheadSpeechRect113c[] = []
    const r1 = resolveOverheadBubbleOverlap113c({ x: 10, y: 10, width: 40, height: 20 }, placed, 800, 600)!
    expect(r1).toMatchObject({ x: 10, y: 10, width: 40, height: 20 })
    // Colliding candidate: first offset (+50, +35) -> (60, 45) with 400x280 fits in 800x600 and does not overlap (10..50, 10..30).
    const r2 = resolveOverheadBubbleOverlap113c({ x: 10, y: 10, width: 40, height: 20 }, placed, 800, 600)!
    expect(r2).toMatchObject({ x: 60, y: 45, width: 400, height: 280 })
    // Positive (+50, +35) clips 400x280 past right edge on 460x360; sign table index 2 (-1) hits (10, 25).
    const p2: OverheadSpeechRect113c[] = []
    resolveOverheadBubbleOverlap113c({ x: 60, y: 60, width: 40, height: 20 }, p2, 460, 360)
    const unplaceable = resolveOverheadBubbleOverlap113c({ x: 60, y: 60, width: 40, height: 20 }, p2, 460, 360)
    expect(unplaceable).toBeNull()

    // 17 non-overlapping bubbles in renderOverheadSpeechBubbles: only 16 drawn; shifted bubble keeps layout.boxW/H.
    const hud = new HudManager()
    ;(hud as unknown as { font: unknown }).font = {
      measureText: (s: string) => s.length * 6,
      drawText() {},
    }
    hud.overheadSpeechBubbles = Array.from({ length: 17 }, (_, i) => ({
      unitKey: `player:${i + 1}`,
      text: 'Hi',
      screenX: 40 + (i % 6) * 120,
      screenY: 100 + Math.floor(i / 6) * 150,
    }))
    const rects: Array<{ x: number; y: number; w: number; h: number }> = []
    const fakeCtx = {
      canvas: { width: 800, height: 600 },
      fillStyle: '',
      save() {},
      restore() {},
      fillRect: (x: number, y: number, w: number, h: number) => rects.push({ x, y, w, h }),
    } as unknown as CanvasRenderingContext2D
    renderOverheadSpeechBubbles(hud, fakeCtx, 1000)
    expect(rects).toHaveLength(16)

    // Shifted colliding bubble must draw at layout.boxW/H (not stretched to 400x280).
    rects.length = 0
    hud.overheadSpeechBubbles = [
      { unitKey: 'player:1', text: 'Hi', screenX: 40, screenY: 100 },
      { unitKey: 'player:2', text: 'Hi', screenX: 40, screenY: 100 },
    ]
    renderOverheadSpeechBubbles(hud, fakeCtx, 1000)
    expect(rects).toHaveLength(2)
    expect(rects[1]!.w).toBe(rects[0]!.w)
    expect(rects[1]!.h).toBe(rects[0]!.h)
  })

  it('[0x6FB3A6C0] Arreat Summit applies CLOUD_TINT_113C, steps clouds on first tick with live width, skips when gameExiting, and ArcaneStarfield uses live size', () => {
    expect(CLOUD_TINT_113C).toEqual([221 / 255, 221 / 255, 221 / 255, 1])

    const frame = (w: number, h: number) => ({ w, h, ox: 0, oy: 0, ax: 0, ay: 0 })
    const assets: BackdropManifestData = {
      palettes: Array.from({ length: 5 }, () => new Uint8Array(768)),
      cels: {
        summit01: Array.from({ length: 12 }, () => frame(256, 256)),
        cloud01: [frame(256, 128), frame(256, 128)],
      },
      atlas: { width: 512, height: 512, indices: new Uint8Array(512 * 512) },
    }
    const drawCalls: Array<{ blendMode?: string | undefined; tint?: readonly number[] | undefined }> = []
    const target = {
      addIndexedAtlas: () => ({ id: 1 }) as unknown as AtlasHandle,
      drawSolid() {},
      draw: (_r: unknown, _x: number, _y: number, opts?: { blendMode?: string; tint?: readonly number[] }) => {
        drawCalls.push({ blendMode: opts?.blendMode, tint: opts?.tint })
      },
    }
    const seed = () => ({ lo: 42, hi: 666 })
    const pass = new BackdropScenePass(() => assets, seed)
    const expectedClouds = new ArreatClouds113c(seed(), 800)
    expectedClouds.step(800) // 0x6FB3AB2E..0x6FB3AB50 steps immediately on first rendered tick

    const baseFrame = {
      levelId: ARREAT_SUMMIT_LEVEL_ID,
      actId: 5,
      tick: 1,
      nowMs: 100,
      originX: 0,
      originY: 0,
      width: 800,
      height: 600,
      playerX: 100,
      playerY: 100,
    }
    pass.draw(target as never, baseFrame)
    const cloudDraws = drawCalls.filter((c) => c.blendMode === 'additive')
    expect(cloudDraws).toHaveLength(20) // 10 clouds x 2 frames
    expect(cloudDraws.every((c) => c.tint?.[0] === CLOUD_TINT_113C[0] && c.tint?.[3] === 1)).toBe(true)
    const internalClouds = (pass as unknown as { clouds: ArreatClouds113c }).clouds
    expect(internalClouds.clouds.map((c) => c.x16)).toEqual(expectedClouds.clouds.map((c) => c.x16))

    // Live resize width drives cloud wrap limit.
    const c0 = internalClouds.clouds[0]!
    c0.x16 = (1280 + 0x170) * 16 - c0.speed + 1
    internalClouds.step(1280)
    expect(c0.x16).toBe(-0x1700)

    // gameExiting skips Arreat Summit completely.
    drawCalls.length = 0
    pass.draw(target as never, { ...baseFrame, tick: 2, gameExiting: true })
    expect(drawCalls).toHaveLength(0)

    // Sibling: ArcaneStarfield113c respawns using live (width, height).
    const sf = new ArcaneStarfield113c({ lo: 7, hi: 666 }, 800, 600, new Uint8Array(768))
    sf.stars[0]!.x = 0
    sf.stars[0]!.speed = -5
    sf.step(100, 1280, 720)
    expect(sf.stars[0]!.x).toBeGreaterThanOrEqual(1279)
    expect(sf.stars[0]!.x).toBeLessThanOrEqual(1286)
  })

  it('[0x6FB5A4E0] waypoint panel enforces exact tab/close/row bounds and plays sound 6 on tab switch and sound 4 on close or unlocked non-current row press', () => {
    expect(WAYPOINT_TAB_SWITCH_SOUND_ID_113C).toBe(6)
    expect(WAYPOINT_BUTTON_CLICK_SOUND_ID_113C).toBe(4)
    expect(WAYPOINT_CLOSE_BTN_BOUNDS_113C).toEqual({ relX0: 273, relX1: 308, relY0: 387, relY1: 420 })
    expect(WAYPOINT_ROW_HIT_X_MIN_113C).toBe(17)
    expect(WAYPOINT_ROW_HIT_X_MAX_113C).toBe(297)
    expect(WAYPOINT_ROW_HIT_HEIGHT_113C).toBe(30)

    // Tabs: inclusive [0..320] x [0..30], 5x64 Expansion / 4x80 Classic.
    expect(hitTestWaypointActTab113c(0, 0, true)).toBe(0)
    expect(hitTestWaypointActTab113c(63, 30, true)).toBe(0)
    expect(hitTestWaypointActTab113c(64, 15, true)).toBe(1)
    expect(hitTestWaypointActTab113c(320, 30, true)).toBe(4)
    expect(hitTestWaypointActTab113c(321, 15, true)).toBe(-1)
    expect(hitTestWaypointActTab113c(64, 31, true)).toBe(-1)
    expect(hitTestWaypointActTab113c(79, 10, false)).toBe(0)
    expect(hitTestWaypointActTab113c(80, 10, false)).toBe(1)
    expect(hitTestWaypointActTab113c(320, 10, false)).toBe(3)

    // Rows: strict open interval (17, 297) x (rowY, rowY + 30).
    expect(isInsideWaypointRowHit113c(17, 70, 60)).toBe(false)
    expect(isInsideWaypointRowHit113c(18, 61, 60)).toBe(true)
    expect(isInsideWaypointRowHit113c(296, 89, 60)).toBe(true)
    expect(isInsideWaypointRowHit113c(297, 70, 60)).toBe(false)
    expect(isInsideWaypointRowHit113c(100, 60, 60)).toBe(false)
    expect(isInsideWaypointRowHit113c(100, 90, 60)).toBe(false)

    const wp = new WorldPanelsHud()
    wp.setCurrentLevel(1) // Rogue Encampment (current waypoint)
    wp.setWaypointUnlocked(ACT_WAYPOINTS[1]![0]!.waypointId, true) // row 0: current
    wp.setWaypointUnlocked(ACT_WAYPOINTS[1]![1]!.waypointId, true) // row 1: unlocked non-current
    wp.setWaypointUnlocked(ACT_WAYPOINTS[2]![0]!.waypointId, true) // unlock Act 2 tab
    const sounds: number[] = []
    let closed = 0
    const cbs = {
      onClose: () => { closed += 1 },
      onWaypointTeleport: () => {},
      onPlayUiSound: (id: number) => sounds.push(id),
    }
    const ox = 80
    const oy = 60

    // Clicking already-selected Act 1 tab plays NO sound; switching to Act 2 plays sound 6.
    wp.handleLeftDockClick('waypoint', ox + 10, oy + 10, cbs)
    expect(sounds).toEqual([])
    wp.handleLeftDockClick('waypoint', ox + 70, oy + 10, cbs)
    expect(sounds).toEqual([6])
    wp.handleLeftDockClick('waypoint', ox + 10, oy + 10, cbs)
    expect(sounds).toEqual([6, 6])

    // Current row (0) and locked row (2) play NO sound; unlocked non-current row (1) plays sound 4.
    sounds.length = 0
    wp.handleLeftDockClick('waypoint', ox + 50, oy + getWaypointRowOffsetY(0) + 10, cbs)
    wp.handleLeftDockClick('waypoint', ox + 50, oy + getWaypointRowOffsetY(2) + 10, cbs)
    expect(sounds).toEqual([])
    wp.handleLeftDockClick('waypoint', ox + 50, oy + getWaypointRowOffsetY(1) + 10, cbs)
    expect(sounds).toEqual([4])

    // Close button inclusive bounds [273, 308] x [387, 420]: outside misses, edge plays sound 4 & closes on release.
    sounds.length = 0
    wp.handleLeftDockClick('waypoint', ox + 272, oy + 387, cbs)
    expect(sounds).toEqual([])
    wp.handleLeftDockClick('waypoint', ox + 273, oy + 387, cbs)
    expect(sounds).toEqual([4])
    expect(closed).toBe(0)
    expect(wp.releaseCloseButton(ox + 308, oy + 420, ox + 308, oy + 420)).toBe(true)
    expect(closed).toBe(1)
  })
})
