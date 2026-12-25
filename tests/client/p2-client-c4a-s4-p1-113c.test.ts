/**
 * Permanent v1.13c parity regression suite for Wave C4a (`cli-s4` P1: #2194, #2195, #2196, #2197, #2198).
 *
 * Covers all 37/37 findings with genuine behavioral assertions against live runtime modules:
 * - #2198 (3): D2Client 0x6FAB1AF0, 0x6FAD1B10, 0x6FB4D310
 * - #2195 (1): D2CMP 0x6FE22480
 * - #2196 (10): D2Client 0x6FB01650, 0x6FB01E80, 0x6FB19660, 0x6FB1A550, 0x6FB1AA30,
 *               0x6FB1B300, 0x6FB1BA90, 0x6FB2A5D0, 0x6FB3AD30, 0x6FB77FB0
 * - #2197 (6): D2Client 0x6FAF2BD0, 0x6FAF3870, 0x6FAF5570, 0x6FAF5660, 0x6FB30450, 0x6FB6E350
 * - #2194 (17): D2Client 0x6FB0CF90, 0x6FB0D1D0 (x2), 0x6FB0D7A0, 0x6FB0EBC0, 0x6FB0F020,
 *               0x6FB37BD0, 0x6FB380E0, 0x6FB38A70, 0x6FB38BA0, 0x6FB38DD0 (x2),
 *               D2Sound 0x6F9B67F0, 0x6F9B6980, 0x6F9B6CE0, 0x6F9B6E20, 0x6F9B9B30
 */
import { describe, expect, it, vi } from 'vitest'
import { D2Rng } from '../../src/common/rng/d2-rng.ts'
import { SOUNDS_113C } from '../../src/common/audio/sounds-113c.ts'
import { SOUND_ENVIRON_113C } from '../../src/common/audio/sound-environ-113c.ts'
import { SFX_PACKS_113C } from '../../src/common/audio/sfx-pack-index-113c.ts'
import { createSkillSoundController113c } from '../../src/common/audio/skill-sounds-113c.ts'
import { OBJECTS_TXT_113C } from '../../src/common/world/objects-txt-113c.ts'
import { getPlayerCofHitBox113c } from '../../src/common/units/cof-boxes-113c.ts'
import {
  PLAYER_MODE_TOKENS_113C,
  getEffectiveAnimMode113c,
  monsterToPlayerMode113c,
  playerToMonsterMode113c,
} from '../../src/common/units/unit-transform-mode-113c.ts'
import {
  decode0x5BPlayerInGame,
  decode0x7ASummonAction,
} from '../../src/netproto/index.ts'
import { decode0x8CRelationshipUpdate } from '../../src/netproto/d2gs/s2c/party.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import {
  OVERLAY_BONEARMOR_BACK,
  OVERLAY_BONEARMOR_CAST,
  OVERLAY_BONEARMOR_FRONT,
  OVERLAY_BONEARMOR_NULL1,
  createOverlayFromTxtRow113c,
  removeUnitOverlay113c,
  syncBoneArmorOverlays113c,
} from '../../src/client/world/bone-armor-overlays-113c.ts'
import {
  TRAJ_FIXED_SHIFT,
  stepTraj3dZ,
  type Traj3dZ,
} from '../../src/client/world/quest-fx-horadric-113c.ts'
import {
  buildSceneDrawables,
  isUnitDrawUnder113c,
  type SceneUnitDrawable,
} from '../../src/client/view/unit-drawables.ts'
import {
  computeUnitShadowQuad,
  drawSceneMissileDrawable,
  drawSceneUnitDrawable,
  drawUnitPerspectiveShadow,
  renderSceneSourceFrame,
  shouldDrawUnitShadow113c,
} from '../../src/client/scene/world-renderer.ts'
import { isPetHostileToLocal0x6FAD1B10 } from '../../src/client/world/world-event-applier.ts'
import { isWorldSubTileCollisionMaskBlocked } from '../../src/client/session/session-level-navigation.ts'
import {
  CommandMapper,
  SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C,
  ViewportCamera,
  isClosedDoorSeparatingPlayerAndUnit113c,
} from '../../src/client/input/command-mapper.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { AutomapView } from '../../src/client/automap/automap-view.ts'
import { Minimap } from '../../src/client/ui/minimap.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { OVERLAY_TXT_ROWS } from '../../src/client/render/overlay-txt-rows.ts'
import { updateScreenShakeSound113c } from '../../src/client/world/world-quest-fx.ts'
import { createDefaultKeyBindings } from '../../src/client/settings/key-bindings.ts'
import {
  computeClassicGameCompletion113c,
  packCharacterFlagsWord113c,
} from '../../src/client/session/game-completion-113c.ts'
import {
  SoundRecords113c,
  channelOutput113c,
  computeSoundOcclusion113c,
  type SoundVoiceBackend,
} from '../../src/client/audio/sound-records-113c.ts'
import {
  WebAudioSoundVoices,
  computeEaxWetReverbGain113c,
} from '../../src/client/audio/sound-voices-webaudio.ts'
import {
  SoundEnviron113c,
  isLevelRainable113c,
  scaleSoundEnvironEaxPreset113c,
} from '../../src/client/audio/sound-environ-113c.ts'
import {
  MusicStreamer,
  type MusicAudioElementLike,
} from '../../src/client/audio/music-streamer.ts'
import {
  SpeechStreamer,
  type SpeechAudioElementLike,
} from '../../src/client/audio/speech-streamer.ts'
import { AudioRuntime113c } from '../../src/client/audio/audio-runtime-113c.ts'
import { SfxChunkLoader } from '../../src/client/audio/sfx-chunk-loader.ts'
import {
  DEFAULT_CLIENT_SETTINGS,
  createDefaultClientSettings,
  parseClientSettingsJson,
  sanitizeClientSettings,
} from '../../src/client/settings/client-settings.ts'
import { createSettingsStore } from '../../src/client/settings/settings-store.ts'
import {
  FakeAudioContext,
  FakeHTMLAudioElement,
  FakePackServer,
  flushAsync,
  installFakeAudioContext,
} from '../audio/e2e/webaudio-fake.ts'
import { buildIsoMapScene } from '../../src/common/world/d2map.ts'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeFakeMusicElement(): MusicAudioElementLike & {
  playCalls: number
  pauseCalls: number
  seekHistory: number[]
  triggerEnded: () => void
} {
  let paused = true
  let ct = 0
  const listeners = new Map<string, Array<() => void>>()
  const el = {
    src: '',
    loop: false,
    preload: 'auto',
    volume: 1,
    muted: false,
    duration: 300,
    playCalls: 0,
    pauseCalls: 0,
    seekHistory: [] as number[],
    get currentTime() {
      return ct
    },
    set currentTime(v: number) {
      ct = v
      el.seekHistory.push(v)
    },
    get paused() {
      return paused
    },
    play() {
      paused = false
      el.playCalls += 1
      return Promise.resolve()
    },
    pause() {
      paused = true
      el.pauseCalls += 1
    },
    advance(dtSec: number) {
      if (!paused) ct += dtSec
    },
    addEventListener(type: string, cb: () => void) {
      const arr = listeners.get(type) ?? []
      arr.push(cb)
      listeners.set(type, arr)
    },
    removeEventListener(type: string, cb: () => void) {
      const arr = listeners.get(type)
      if (!arr) return
      const idx = arr.indexOf(cb)
      if (idx >= 0) arr.splice(idx, 1)
    },
    triggerEnded() {
      for (const cb of [...(listeners.get('ended') ?? [])]) cb()
    },
  }
  return el
}

function makeFakeSpeechElement(url: string): SpeechAudioElementLike & {
  paused: boolean
  playCalls: number
  pauseCalls: number
} {
  const el = {
    src: url,
    loop: false,
    volume: 1,
    currentTime: 0,
    paused: true,
    playCalls: 0,
    pauseCalls: 0,
    play() {
      el.paused = false
      el.playCalls += 1
      return Promise.resolve()
    },
    pause() {
      el.paused = true
      el.pauseCalls += 1
    },
    onended: null as (() => void) | null,
    onerror: null as (() => void) | null,
  }
  return el
}

function encode0x5BPacket(opts: {
  unitId: number
  charClass: number
  name: string
  level: number
  partyId: number
  relation: number
}): Uint8Array {
  const buf = new Uint8Array(36)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x5b
  dv.setUint16(1, 36, true)
  dv.setUint32(3, opts.unitId, true)
  buf[7] = opts.charClass
  for (let i = 0; i < Math.min(opts.name.length, 15); i += 1) {
    buf[8 + i] = opts.name.charCodeAt(i)
  }
  dv.setUint16(24, opts.level, true)
  dv.setUint16(26, opts.partyId, true)
  dv.setUint32(28, opts.relation, true)
  return buf
}

function encode0x7APacket(opts: {
  action: number
  petType: number
  classId: number
  ownerId: number
  mercId: number
}): Uint8Array {
  const buf = new Uint8Array(13)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x7a
  buf[1] = opts.action & 0xff
  buf[2] = opts.petType & 0xff
  dv.setUint16(3, opts.classId, true)
  dv.setUint32(5, opts.ownerId >>> 0, true)
  dv.setUint32(9, opts.mercId >>> 0, true)
  return buf
}

function encode0x8CPacket(unitId: number, otherId: number, relation: number): Uint8Array {
  const buf = new Uint8Array(11)
  const dv = new DataView(buf.buffer)
  buf[0] = 0x8c
  dv.setUint32(1, unitId >>> 0, true)
  dv.setUint32(5, otherId >>> 0, true)
  dv.setUint16(9, relation & 0xffff, true)
  return buf
}

// ===========================================================================
// Issue #2198 (3 findings)
// ===========================================================================

describe('Wave C4a #2198 — Transform Modes, Pet Hostility, Roster Init (1.13c)', () => {
  it('CLI-S4-D2CLIENT-0x6FAB1AF0-01: playerToMonsterMode / monsterToPlayerMode / getEffectiveAnimMode match D2Common #10175 + #10350 with Werewolf 430, fallback chains, live seq mode & ownerWeaponClass', () => {
    // Authentic Werewolf (`wolf`, MonStats hcIdx = 430, code '40'): PlrMode -> MonMode remapping
    expect(playerToMonsterMode113c(7, 430)).toBe(4) // PLRMODE_ATTACK1 -> MONMODE_ATTACK1 (A1)
    expect(playerToMonsterMode113c(8, 430)).toBe(5) // PLRMODE_ATTACK2 -> MONMODE_ATTACK2 (A2)
    expect(playerToMonsterMode113c(3, 430)).toBe(15) // PLRMODE_RUN -> MONMODE_RUN (RN)
    // MonStats2.txt `wolf` (430) has mDD=0 -> DD falls back to NU(1); mS2=0 -> S2 falls back to S1(8)!
    expect(playerToMonsterMode113c(17, 430)).toBe(1) // PLRMODE_DEAD -> MONMODE_DEAD(12) -> NU(1)
    expect(playerToMonsterMode113c(14, 430)).toBe(8) // PLRMODE_S2 -> MONMODE_S2(9) -> S1(8)
    // Vampire (`vampire5`, hcIdx 135) has mDD=1 -> PLRMODE_DEAD(17) stays MONMODE_DEAD(12)!
    expect(playerToMonsterMode113c(17, 135)).toBe(12)

    // MonStats2 mode fallback chain (`0x6FD9F844`/`0x6FD9F85C`): Vampire (hcIdx 135) has mRN=0, mBL=0, mA2=0
    expect(playerToMonsterMode113c(3, 135)).toBe(2) // PLRMODE_RUN(3) -> RN(15) -> WL(2) fallback
    expect(playerToMonsterMode113c(9, 135)).toBe(3) // PLRMODE_BLOCK(9) -> BL(6) -> GH(3) fallback
    expect(playerToMonsterMode113c(8, 135)).toBe(4) // PLRMODE_ATTACK2(8) -> A2(5) -> A1(4) fallback

    // Monster -> Player mode remap: Assassin gfxclass=6 MONMODE_ATTACK1(4) -> PLRMODE_KICK(12 = 'kk')
    expect(PLAYER_MODE_TOKENS_113C[12]).toBe('kk')
    expect(monsterToPlayerMode113c(4, 6)).toBe(12)
    // Amazon gfxclass=0 MONMODE_ATTACK1(4) -> PLRMODE_ATTACK1(7 = 'a1')
    expect(monsterToPlayerMode113c(4, 0)).toBe(7)

    // Active sequence mode overrides base mode (`D2Common.#10175`) — both explicit and derived from castState
    expect(
      getEffectiveAnimMode113c({
        unitType: 'player',
        mode: 1,
        activeSeqMode: 16,
      }).mode,
    ).toBe(16)
    const seqPlr = new ClientUnit({ unitType: 'player', id: 1, classId: 0, x: 5000, y: 5000, mode: 18 })
    const boxDefaultNu = getPlayerCofHitBox113c(0, 1, 'hth')
    seqPlr.castState = {
      skillId: 10, // Jab (`SQ`, seqNum=1, emits A1 = mode 7 at tick 0)
      skillLevel: 1,
      targetX: 5001,
      targetY: 5000,
      mode: 18,
      startedAtMs: 0,
      untilMs: 500,
      durationMs: 500,
      elapsedMs: 0,
      stepSpeed256: 256,
    }
    expect(seqPlr.getHitBox()).toEqual(getPlayerCofHitBox113c(0, 7, 'hth'))
    expect(seqPlr.getHitBox()).not.toEqual(boxDefaultNu)

    // Live `ownerWeaponClass` wired from `world._containers.equipment` onto player-owned clone (Valkyrie 357)
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'BowAma', x: 5000, y: 5000 })
    world.apply({
      type: 'ItemAction',
      action: 0x06,
      container: 'equipment',
      item: {
        id: 101,
        code: 'sbw', // Short Bow -> 'bow'
        name: 'Short Bow',
        category: 'weapon',
        quality: 2,
        location: 1,
        bodyLoc: 4, // right arm
        x: 0,
        y: 0,
        gridX: 0,
        gridY: 0,
        width: 2,
        height: 3,
        identified: true,
        socketed: false,
        ethereal: false,
      },
    } as never)
    world.apply(
      decode0x7ASummonAction(
        encode0x7APacket({ action: 1, petType: 2, classId: 357, ownerId: 1, mercId: 555 }),
      ),
    )
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 555, classId: 357, x: 5002, y: 5002, mode: 1 },
    })
    expect(world.monsters.get(555)?.ownerWeaponClass).toBe('bow')

    // R3-B1: activeSeqMode lifecycle clear & mode===18/14 consumer guard (`D2Common.#10175` 0x6FD7F1B0):
    // Casting Jab (#10, mode=18) sets activeSeqMode=7 during cast; clearUnitCastState & UnitMove clear it
    // back to undefined, and non-sequence modes ignore any stale activeSeqMode in getHitBox() & rendering!
    const seqWorld = new ClientWorld()
    seqWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    seqWorld.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'JabAma', x: 5000, y: 5000 })
    const jabAma = seqWorld.getUnit('player', 1)!
    const nuHitBox = jabAma.getHitBox()
    seqWorld.apply({
      type: 'SkillCast',
      caster: { unitType: 'player', id: 1 },
      skillId: 10, // Jab (PLRMODE_SEQUENCE = 18, step 0 = A1 mode 7)
      skillLevel: 1,
      target: { x: 5002, y: 5000 },
    } as never)
    expect(jabAma.mode).toBe(18)
    expect(jabAma.activeSeqMode).toBe(7)
    expect(jabAma.getHitBox()).toEqual(getPlayerCofHitBox113c(0, 7, 'hth'))

    // Clear cast state -> activeSeqMode MUST reset to undefined and hitbox returns to NU!
    seqWorld.clearUnitCastState(jabAma)
    expect(jabAma.activeSeqMode).toBeUndefined()
    expect(jabAma.mode).toBe(1)
    expect(jabAma.getHitBox()).toEqual(nuHitBox)

    // Defense-in-depth: even if activeSeqMode is stale while mode !== 18, getHitBox() & mesh-skin
    // player rendering MUST gate on mode === 18 (and mesh-skin mode === 18 keeps multi-frame 'sq'!)
    jabAma.activeSeqMode = 7
    expect(jabAma.getHitBox()).toEqual(nuHitBox)

    // Mesh-skin non-morphed player in mode=18 with activeSeqMode=7 MUST still run the 'sq' sequence branch
    // (passing sequenceProgress * durationMs with rate=undefined), while mode=1 with stale activeSeqMode=7
    // MUST render 'nu' loop (ignoring stale activeSeqMode when mode !== 18)!
    const recordedPlays: Array<{
      clipName: string
      mode: string
      timeMs?: number | undefined
      rate?: number | undefined
    }> = []
    const meshRuntime = {
      meshRenderer: {
        beginFrame() {},
        drawImpostor: () => null,
      },
      animator: {
        prune() {},
        play(spec: { clip: { name: string }; mode: string; timeMs?: number; rate?: number }) {
          recordedPlays.push({ clipName: spec.clip.name, mode: spec.mode, timeMs: spec.timeMs, rate: spec.rate })
          return { pose: {}, dir64: 0 }
        },
      },
    }
    const meshSkinService = {
      getConfig: () => ({ enabled: true, scope: 'all', morphPolicy: 'vanilla-morph' }),
      getSelectedSkinId: () => 'test-skin',
      peekSelectedManifest: () => ({ format: 'mesh' }),
      getMeshSkinRuntime: () => meshRuntime,
      getMeshSkinUnit: () => ({
        spec: { pxPerUnit: 32 },
        model: {},
        clips: {
          a1: { clip: { name: 'a1', durationMs: 400 }, meta: {} },
          nu: { clip: { name: 'nu', durationMs: 400 }, meta: {} },
        },
      }),
      getMeshSkinMorphUnit: () => null,
    }
    const baseMeshUnit = {
      drawableKind: 'unit',
      unitKind: 'player',
      id: 1,
      unitId: 1,
      isLocalPlayer: true,
      classId: 0,
      token: 'am',
      castState: { skillId: 10, startedAtMs: 0, stepSpeed256: 256 },
      animStartedAtMs: 0,
      animStepSpeed256: 256,
      subX: 5000,
      subY: 5000,
      worldX: 0,
      worldY: 0,
      sortY: 0,
      direction: 0,
      frame: 0,
      isCorpse: false,
      overlays: [],
    }
    const meshCtx = {
      characterSkinService: meshSkinService,
      activePlayerUnitId: 1,
      localPlayerClassToken: 'am',
    }
    drawSceneUnitDrawable(
      { drawQuad() {}, draw() {} } as never,
      { ...baseMeshUnit, mode: 18, activeSeqMode: 7 } as unknown as SceneUnitDrawable,
      meshCtx as never,
      160, // tick 4 into Jab sequence -> sequenceProgress > 0
      1,
    )
    expect(recordedPlays).toHaveLength(1)
    expect(recordedPlays[0]!.clipName).toBe('a1')
    expect(recordedPlays[0]!.mode).toBe('oneshot')
    expect(recordedPlays[0]!.rate).toBeUndefined()
    expect(recordedPlays[0]!.timeMs).toBeGreaterThan(0)

    recordedPlays.length = 0
    drawSceneUnitDrawable(
      { drawQuad() {}, draw() {} } as never,
      { ...baseMeshUnit, mode: 1, activeSeqMode: 7 } as unknown as SceneUnitDrawable,
      meshCtx as never,
      200,
      1,
    )
    expect(recordedPlays).toHaveLength(1)
    expect(recordedPlays[0]!.clipName).toBe('nu')
    expect(recordedPlays[0]!.mode).toBe('loop')
  })

  it('CLI-S4-D2CLIENT-0x6FAD1B10-01: RosterPets_IsPetHostileToLocal uses directed owner->local bit 0x08 and 0xFFFFFFFF fallback, refreshing monster palette', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'LocalAma', x: 5000, y: 5000 })
    world.apply(
      decode0x5BPlayerInGame(
        encode0x5BPacket({ unitId: 1, charClass: 0, name: 'LocalAma', level: 50, partyId: 0xffff, relation: 0 }),
      ),
    )
    world.apply(
      decode0x5BPlayerInGame(
        encode0x5BPacket({ unitId: 2, charClass: 2, name: 'RivalNec', level: 50, partyId: 0xffff, relation: 0 }),
      ),
    )
    // Assign RivalNec's skeleton pet (unitId 500, classId 363) via real wire 0x7A + UnitAssign
    world.apply(
      decode0x7ASummonAction(
        encode0x7APacket({ action: 1, petType: 3, classId: 363, ownerId: 2, mercId: 500 }),
      ),
    )
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 500, classId: 363, x: 5011, y: 5011, mode: 1 },
    })

    // Initially neutral (not hostile)
    expect(world.isPetHostileToLocal0x6FAD1B10(500)).toBe(false)
    const paletteNeutral = world.monsters.get(500)!.paletteIndex

    // Directed hostility via real wire 0x8C: owner (2) hostile to local (1) with bit 0x08
    world.apply(decode0x8CRelationshipUpdate(encode0x8CPacket(2, 1, 0x08)))
    expect(world.isPetHostileToLocal0x6FAD1B10(500)).toBe(true)
    expect(world.monsters.get(500)!.paletteIndex).not.toBe(paletteNeutral)

    // Unknown pet (not in _pets -> ownerId 0xFFFFFFFF fallback) -> hostile per 0x6FAD1B10
    expect(world.isPetHostileToLocal0x6FAD1B10(99999)).toBe(true)

    // Ownerless pet (ownerId = 0) MUST NOT be treated as friendly when selfId = 0
    const worldNoSelf = new ClientWorld()
    worldNoSelf.apply(
      decode0x7ASummonAction(
        encode0x7APacket({ action: 1, petType: 3, classId: 363, ownerId: 0, mercId: 601 }),
      ),
    )
    expect(worldNoSelf.isPetHostileToLocal0x6FAD1B10(601)).toBe(true)

    // Fallback helper in world-event-applier.ts (without world.isPetHostileToLocal0x6FAD1B10 method)
    // enforces the exact same ownerId === 0 / selfId === 0 guard!
    const fallbackWorld = {
      selfId: 0,
      _pets: new Map([[602, { unitId: 602, ownerId: 0, classId: 363 }]]),
      _playerRelations: new Map(),
    }
    expect(isPetHostileToLocal0x6FAD1B10(fallbackWorld as never, 602)).toBe(true)
  })

  it('CLI-S4-D2CLIENT-0x6FB4D310-01: Roster::InitFields stores wire relation verbatim on S2C 0x5B without synthesizing partyState=1 from partyId', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    const decoded = decode0x5BPlayerInGame(
      encode0x5BPacket({
        unitId: 42,
        charClass: 3,
        name: 'PaladinJoe',
        level: 85,
        partyId: 7,
        relation: 0,
      }),
    )
    world.apply(decoded)
    const entry = world.party.get(42)
    expect(entry).toBeDefined()
    expect(entry!.partyId).toBe(7)
    // Wire relation=0 MUST remain 0 (not synthesized to 1 just because partyId != 0xFFFF)
    expect(entry!.partyState).toBe(0)

    // Explicit nameSuffix formats displayName when displayName is omitted
    world.apply({
      type: 'Party',
      kind: 'join',
      source: 0x5b,
      unitId: 43,
      charClass: 1,
      charName: 'SorcJane',
      nameSuffix: 'Order',
      charLevel: 90,
      partyId: 0xffff,
      relation: 2,
    } as never)
    const entry2 = world.party.get(43)
    expect(entry2!.partyState).toBe(2)
    expect(entry2!.displayName).toContain('SorcJane')
    expect(entry2!.displayName).toContain('Order')
  })
})

// ===========================================================================
// Issue #2195 (1 finding)
// ===========================================================================

describe('Wave C4a #2195 — D2CMP #10072 Foot-Pivoted Unit Ground Shadow (1.13c)', () => {
  it('CLI-S4-D2CMP-0x6FE22480-01: pivots shadow on unitWorldY with Math.trunc(offsetY/2) and height >>> 1', () => {
    // Positive offsetY: drawY=100, height=81, unitWorldY=172 -> offsetY=+9 -> halfOffY=+4, shadowHeight=40
    const qPos = computeUnitShadowQuad(200, 100, 48, 81, 172)
    expect(qPos.blX).toBe(204)
    expect(qPos.blY).toBe(176)
    expect(qPos.brX).toBe(252)
    expect(qPos.brY).toBe(176)
    expect(qPos.tlY).toBe(136)
    expect(qPos.tlX).toBe(164)

    // Negative offsetY: drawY=100, height=80, unitWorldY=189 -> offsetY=-9 -> halfOffY=-4 (trunc toward 0, NOT -5!)
    const qNeg = computeUnitShadowQuad(200, 100, 48, 80, 189)
    expect(qNeg.blX).toBe(196)
    expect(qNeg.blY).toBe(185)
    expect(qNeg.tlX).toBe(156)
    expect(qNeg.tlY).toBe(145)
  })
})

// ===========================================================================
// Issue #2196 (10 findings)
// ===========================================================================

describe('Wave C4a #2196 — World Renderer, Overlays, Shadows, Shake, Trajectory & Hover/Search (1.13c)', () => {
  it('CLI-S4-D2CLIENT-0x6FB01650-01: SearchEnemyNear=1 uses radius 9 for Iron Golem metal items, all 6 living skills, and corpses with non-matching unit re-center', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 2, name: 'Nec', x: 5000, y: 5000 })

    // Ground metal item (Short Sword `ssd`) at dist 8 and non-metal potion (`hp1`) at dist 2
    world.apply({
      type: 'ItemAction',
      action: 0,
      item: {
        id: 700,
        code: 'ssd',
        name: 'Short Sword',
        category: 'weapon',
        quality: 2,
        location: 'ground',
        x: 5008,
        y: 5000,
        gridX: 0,
        gridY: 0,
        width: 1,
        height: 3,
        identified: true,
        socketed: false,
        ethereal: false,
      },
    } as never)
    world.apply({
      type: 'ItemAction',
      action: 0,
      item: {
        id: 701,
        code: 'hp1',
        name: 'Minor Healing Potion',
        category: 'misc',
        quality: 2,
        location: 'ground',
        x: 5002,
        y: 5000,
        gridX: 0,
        gridY: 0,
        width: 1,
        height: 1,
        identified: true,
        socketed: false,
        ethereal: false,
      },
    } as never)

    // Living hostile monster at dist 8 (beyond legacy radius 4, inside 1.13c radius 9)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 800, classId: 19, x: 5008, y: 5000, mode: 1 },
    })
    // Dead monster corpse at dist 9 and another at dist 10
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 801, classId: 19, x: 5009, y: 5000, mode: 12 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 802, classId: 19, x: 5010, y: 5000, mode: 12 },
    })

    const camera = new ViewportCamera(800, 600)
    const mapper = new CommandMapper({ world, camera })

    // (a) Iron Golem (#90): finds metal sword at dist 8, skips non-metal potion at dist 2
    const metal = mapper.findNearestValidMetalItemForIronGolem(5000, 5000)
    expect(metal?.id).toBe(700)

    // (b) Living SearchEnemyNear=1: ALL 6 skills (#86, #88, #121, #137, #253, #275) find monster at dist 8 (radius 9)
    for (const sid of [86, 88, 121, 137, 253, 275]) {
      expect(SEARCH_ENEMY_NEAR_LIVING_SKILL_IDS_113C.has(sid)).toBe(true)
      const found = mapper.findNearestMonsterForTargetableOnlySkill(5000, 5000, sid)
      expect(found?.id).toBe(800)
    }

    // (c) Corpse search uses exact D2Common.#10080 octagonal distance (< 10 = radius 9):
    //     offset (8,4) -> dSq=80<=81 but oct=10 (REJECTED); offset (9,1) -> dSq=82>81 but oct=9 (ACCEPTED)
    expect(mapper.findNearestValidCorpseForSkill(5000, 5000, 70)?.id).toBe(801)
    expect(mapper.findNearestValidCorpseForSkill(5020, 5000, 70)).toBeNull()
    const living800 = world.monsters.get(800)!
    const recentered = mapper.findNearestValidCorpseForSkill(5050, 5050, 70, world, 9, living800)
    expect(recentered?.id).toBe(801)

    const octWorld = new ClientWorld()
    octWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    octWorld.apply({ type: 'AssignPlayer', unitId: 1, classId: 2, name: 'Nec', x: 5000, y: 5000 })
    octWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 201, classId: 19, x: 5008, y: 5004, mode: 1 }, // oct=10 -> reject
    })
    octWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 202, classId: 19, x: 5009, y: 5001, mode: 1 }, // oct=9 -> accept
    })
    octWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 301, classId: 19, x: 5008, y: 5004, mode: 12 }, // oct=10 -> reject
    })
    octWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 302, classId: 19, x: 5009, y: 5001, mode: 12 }, // oct=9 -> accept
    })
    const octMapper = new CommandMapper({ world: octWorld, camera })
    expect(octMapper.findNearestMonsterForTargetableOnlySkill(5000, 5000, 121)?.id).toBe(202)
    expect(octMapper.findNearestValidCorpseForSkill(5000, 5000, 70)?.id).toBe(302)
    // Remove 202 & 302 -> (8,4) MUST be rejected by octagonal distance!
    octWorld.apply({ type: 'UnitRemove', unitType: 'monster', id: 202 })
    octWorld.apply({ type: 'UnitRemove', unitType: 'monster', id: 302 })
    expect(octMapper.findNearestMonsterForTargetableOnlySkill(5000, 5000, 121)).toBeNull()
    expect(octMapper.findNearestValidCorpseForSkill(5000, 5000, 70)).toBeNull()
  })

  it('CLI-S4-D2CLIENT-0x6FB01E80-01: live findUnitAtScreenPoint closed-door occlusion priority, 500ms warp debounce, and sticky hover under overlapping monster', () => {
    // 1. Unit-level closed door helper (IsDoor=1, orientation=2 -> separates along X)
    const doorClosed = new ClientUnit({ unitType: 'object', id: 900, classId: 13, x: 5005, y: 5000, mode: 0 })
    const doorOpen = new ClientUnit({ unitType: 'object', id: 901, classId: 13, x: 5005, y: 5000, mode: 2 })
    const monsterBehind = new ClientUnit({ unitType: 'monster', id: 902, classId: 19, x: 5010, y: 5000, mode: 1 })
    const monsterInFront = new ClientUnit({ unitType: 'monster', id: 903, classId: 19, x: 5002, y: 5000, mode: 1 })

    expect(OBJECTS_TXT_113C[13]?.isDoor).toBe(1)
    expect(isClosedDoorSeparatingPlayerAndUnit113c(doorClosed, monsterBehind, 5000, 5000)).toBe(true)
    expect(isClosedDoorSeparatingPlayerAndUnit113c(doorClosed, monsterInFront, 5000, 5000)).toBe(false)
    expect(isClosedDoorSeparatingPlayerAndUnit113c(doorOpen, monsterBehind, 5000, 5000)).toBe(false)

    // 2. Live findUnitAtScreenPoint: closed door beats higher-priority monster behind it; opening door lets monster win
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 5000, y: 5000 })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 920, classId: 13, x: 5002, y: 5000, mode: 0 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 921, classId: 19, x: 5003, y: 5000, mode: 1 },
    })
    const camera = new ViewportCamera(800, 600)
    camera.snapTo(5000, 5000)
    const mapper = new CommandMapper({ world, camera })
    const doorU = world.getUnit('object', 920)!
    const doorSp = camera.subtileToScreen(doorU.x, doorU.y)
    expect(mapper.findUnitAtScreenPoint(doorSp.x, doorSp.y - 16, 1000)?.id).toBe(920)
    doorU.mode = 2 // Open the door -> monster behind it now wins selection!
    expect(mapper.findUnitAtScreenPoint(doorSp.x, doorSp.y - 16, 1040)?.id).toBe(921)

    // 3. 500ms warp-tile hover debounce on room/area change (`0x6FB01F13..0x6FB01F28`)
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 3 })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'tile', id: 930, classId: 2, warpId: 2, x: 5002, y: 5002, mode: 0 },
    })
    const warpU = world.getUnit('tile', 930)!
    const warpSp = camera.subtileToScreen(warpU.x, warpU.y)
    // First query after area change arms 500ms debounce at t=2000 -> warp rejected until t >= 2500
    expect(mapper.findUnitAtScreenPoint(warpSp.x, warpSp.y - 10, 2000)).toBeNull()
    expect(mapper.findUnitAtScreenPoint(warpSp.x, warpSp.y - 10, 2200)).toBeNull()
    expect(mapper.findUnitAtScreenPoint(warpSp.x, warpSp.y - 10, 2501)?.id).toBe(930)

    // 4. Universal sticky hover for object even when a higher-priority monster walks over the exact same spot
    const stickyWorld = new ClientWorld()
    stickyWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    stickyWorld.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 5000, y: 5000 })
    stickyWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 910, classId: 119, x: 5002, y: 5002, mode: 0 },
    })
    const stickyMapper = new CommandMapper({ world: stickyWorld, camera })
    const obj = stickyWorld.getUnit('object', 910)!
    const sp = camera.subtileToScreen(obj.x, obj.y)
    const firstHover = stickyMapper.findUnitAtScreenPoint(sp.x, sp.y - 10, 3000)
    expect(firstHover?.id).toBe(910)
    stickyMapper.setHoveredUnit(firstHover)
    // Spawn a higher-priority living monster at the exact same coordinates
    stickyWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 911, classId: 19, x: 5002, y: 5002, mode: 1 },
    })
    // Sticky hover keeps object 910 selected while pointer remains inside its hit-box
    expect(stickyMapper.findUnitAtScreenPoint(sp.x, sp.y - 10, 3040)?.id).toBe(910)
  })

  it('CLI-S4-D2CLIENT-0x6FB19660-01: RemoveUnitOverlay removes ONLY first matching node, preserves type-7 bonearmor delay chains (1 bone per charge), and survives cyclic onExpire without stack overflow', () => {
    const unit = new ClientUnit({ unitType: 'player', id: 1, classId: 2, x: 5000, y: 5000, mode: 1 })
    let nextId = 1
    const ov1 = createOverlayFromTxtRow113c(nextId++, OVERLAY_BONEARMOR_FRONT, true)
    const ov2 = createOverlayFromTxtRow113c(nextId++, OVERLAY_BONEARMOR_FRONT, true)
    unit.overlays.push(ov1, ov2)

    // Removing OVERLAY_BONEARMOR_FRONT stops after the FIRST match (leaving 1 copy intact!)
    expect(removeUnitOverlay113c(unit, OVERLAY_BONEARMOR_FRONT)).toBe(true)
    expect(unit.overlays).toHaveLength(1)
    expect(unit.overlays[0]!.overlayId).toBe(ov2.overlayId)

    // Real Bone Armor state stats (STATE_BONEARMOR=14, STAT_BONEARMOR=132, STAT_BONEARMORMAX=133):
    // Casting at full absorb (100/100 -> n=3) attaches [null1, null2, cast].
    // Losing 1 bone charge (n=3 -> 2, 50/100) removes ONLY `bonearmor_cast` (type 4 with immediate front/back)
    // and MUST NOT recurse into type-7 delay chains `null1`/`null2` -> exactly 2 bones remain!
    unit.overlays.length = 0
    unit.states.add(14)
    unit.stats.setStateStats(14, [
      { statId: 132, param: 0, value: 100 },
      { statId: 133, param: 0, value: 100 },
    ])
    syncBoneArmorOverlays113c(unit, () => nextId++)
    expect(unit.overlays).toHaveLength(3)
    expect(unit.overlays.map((o) => o.token)).toEqual(['bonearmor_null1', 'bonearmor_null2', 'bonearmor_cast'])

    unit.stats.setStateStats(14, [
      { statId: 132, param: 0, value: 50 },
      { statId: 133, param: 0, value: 100 },
    ]) // 50/100 -> n = 2 (lost 1 charge)
    syncBoneArmorOverlays113c(unit, () => nextId++)
    expect(unit.overlays).toHaveLength(2)
    expect(unit.overlays.map((o) => o.token)).toEqual(['bonearmor_null1', 'bonearmor_null2'])

    // Cyclic onExpire graph MUST NOT stack-overflow (`RangeError`)
    const stepA: { overlayIndex: number; loop: boolean; onExpire?: unknown[] } = {
      overlayIndex: OVERLAY_BONEARMOR_CAST,
      loop: false,
    }
    const stepB: { overlayIndex: number; loop: boolean; onExpire?: unknown[] } = {
      overlayIndex: OVERLAY_BONEARMOR_NULL1,
      loop: false,
      onExpire: [stepA],
    }
    stepA.onExpire = [stepB]
    unit.overlays = [
      {
        ...createOverlayFromTxtRow113c(nextId++, OVERLAY_BONEARMOR_CAST, false),
        onExpire: [stepA as never],
      },
    ]
    expect(() => removeUnitOverlay113c(unit, 5)).not.toThrow()
    expect(removeUnitOverlay113c(unit, 5)).toBe(false)
  })

  it('CLI-S4-D2CLIENT-0x6FB1A550-01: IsUnitInsideBounds remaps PlrMode -> MonMode for morphed Druid Werewolf/Werebear COF hit boxes', () => {
    // Werewolf (`40`): PlrMode 7 (A1) -> MonMode 4 (`40a1hth`), NOT `40schth`
    const wwA1 = getPlayerCofHitBox113c(5, 7, 'hth', '40')
    expect(wwA1.left).toBe(-91 - 16)
    expect(wwA1.left + wwA1.width).toBe(90 + 16)

    // Werewolf PlrMode 8 (A2) -> MonMode 5 (`40a2hth`), NOT `40s1hth`
    const wwA2 = getPlayerCofHitBox113c(5, 8, 'hth', '40')
    expect(wwA2.left).toBe(-80 - 16)
    expect(wwA2.left + wwA2.width).toBe(83 + 16)

    // ClientUnit.getHitBox integrates morph state 139 (Werewolf) automatically
    const druid = new ClientUnit({ unitType: 'player', id: 10, classId: 5, x: 5000, y: 5000, mode: 7 })
    druid.states.add(139)
    expect(druid.getHitBox()).toEqual(wwA1)
  })

  it('CLI-S4-D2CLIENT-0x6FB1AA30-01 & CLI-S4-D2CLIENT-0x6FB1BA90-01: object/item/missile shadow gating & altitude trunc(-altitude/2) offset', () => {
    const solidObjId = OBJECTS_TXT_113C.findIndex((r) => r && r.draw === 1 && r.blocksLight?.[0] === 1)
    expect(solidObjId).toBeGreaterThan(0)
    const flatObjId = OBJECTS_TXT_113C.findIndex((r) => r && r.draw === 1 && r.blocksLight?.[0] === 0)
    expect(flatObjId).toBeGreaterThan(0)

    const solidObj = {
      drawableKind: 'unit',
      unitKind: 'object',
      id: 1,
      unitId: 1,
      classId: solidObjId,
      token: 'sh',
      mode: 0,
      worldX: 100,
      worldY: 200,
      sortY: 200,
      direction: 0,
      frame: 0,
      subX: 0,
      subY: 0,
      isCorpse: false,
      flags: 0,
    } as unknown as SceneUnitDrawable
    const flatObj: SceneUnitDrawable = { ...solidObj, id: 2, classId: flatObjId }
    const groundItem: SceneUnitDrawable = { ...solidObj, unitKind: 'item', id: 3, classId: 0, mode: 3, flags: 0 }
    const hiddenItem: SceneUnitDrawable = { ...groundItem, id: 4, flags: 0x20 }

    expect(shouldDrawUnitShadow113c(solidObj)).toBe(true)
    expect(shouldDrawUnitShadow113c(flatObj)).toBe(false)
    expect(shouldDrawUnitShadow113c(groundItem)).toBe(true)
    expect(shouldDrawUnitShadow113c(hiddenItem)).toBe(false)

    // Altitude shadow shift: trunc(-altitude / 2) shifts BOTH X and Y; NaN altitude safely clamps to 0
    const calls: Array<{ x0: number; y0: number; x2: number; y2: number }> = []
    const fakeRenderer = {
      drawQuad(_frame: unknown, x0: number, y0: number, _x1: number, _y1: number, x2: number, y2: number) {
        calls.push({ x0, y0, x2, y2 })
      },
      draw() {},
    }
    const frame = { x: 0, y: 0, width: 40, height: 60 }
    drawUnitPerspectiveShadow(fakeRenderer as never, frame, 100, 140, {} as never, undefined, undefined, 200, 0)
    drawUnitPerspectiveShadow(fakeRenderer as never, frame, 100, 140, {} as never, undefined, undefined, 200, 20)
    drawUnitPerspectiveShadow(fakeRenderer as never, frame, 100, 140, {} as never, undefined, undefined, 200, Number.NaN)
    expect(calls).toHaveLength(3)
    expect(calls[1]!.x2 - calls[0]!.x2).toBe(-10)
    expect(calls[1]!.y2 - calls[0]!.y2).toBe(-10)
    expect(Number.isFinite(calls[2]!.x0)).toBe(true)
    expect(calls[2]!.x2).toBe(calls[0]!.x2)

    // Missile with UNITFLAG_NOSHADOW (`0x20`) skips ground shadow (`0x6FB1AA3A`)
    const missileQuadBefore = calls.length
    const fakeMissileArt = {
      handle: {} as never,
      meta: { framesPerDir: 1, directions: 1, fps: 16, blendMode: 'normal', trans: 0 },
      frames: [frame],
    }
    drawSceneMissileDrawable(
      fakeRenderer as never,
      {
        drawableKind: 'missile',
        id: 1,
        classId: 1,
        missileKey: 'arrow',
        worldX: 100,
        worldY: 200,
        sortY: 200,
        subX: 0,
        subY: 0,
        direction: 0,
        frame: 0,
        totalFrames: 1,
        blendMode: 'normal',
        flags: 0x20,
      } as never,
      { missileArtMap: new Map([['arrow', fakeMissileArt]]) } as never,
      1000,
    )
    expect(calls.length).toBe(missileQuadBefore)
  })

  it('CLI-S4-D2CLIENT-0x6FB1B300-01: MonStats2 NOOVLY blocks ALL overlays, aura cycling uses fixed 50-tick (0x32) period, Classic gates version>=100, exclusive jitter, and 0x9e stacks', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 3, name: 'Pal', x: 5000, y: 5000 })
    // Bone Wall (hcIdx 344) has MonStats2 NOOVLY = 1
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 300, classId: 344, x: 5004, y: 5004, mode: 1 },
    })
    const boneWall = world.monsters.get(300)!
    boneWall.states.add(28) // Conviction aura state
    world.attachUnitOverlay(boneWall, 'death_sentry', true)

    // Give Paladin TWO distinct aura states: 28 (Conviction -> convictionfront/convictionback)
    // and 33 (Might -> aura_might_front/aura_might_back). Fixed 50-tick (`0x32`) dwell per aura!
    const pal = world.getUnit('player', 1)!
    pal.states.add(28)
    pal.states.add(33)

    const sceneT0 = buildSceneDrawables({ units: [pal, boneWall], tick: 0 })
    const sceneT49 = buildSceneDrawables({ units: [pal, boneWall], tick: 49 })
    const sceneT50 = buildSceneDrawables({ units: [pal, boneWall], tick: 50 })
    const sceneT100 = buildSceneDrawables({ units: [pal, boneWall], tick: 100 })

    // Bone Wall (NOOVLY=1) MUST have ZERO state or cast overlays (even death_sentry!)
    expect(sceneT0.overlayDrawables.filter((d) => d.ownerUnitId === 300)).toHaveLength(0)

    const tokensOf = (s: ReturnType<typeof buildSceneDrawables>) =>
      s.overlayDrawables.filter((d) => d.ownerUnitId === 1).map((d) => d.token)
    // Tick 0..49 -> Conviction ONLY (non-empty!); Tick 50..99 -> Might ONLY; Tick 100 -> wraps to Conviction!
    expect(tokensOf(sceneT0).length).toBeGreaterThan(0)
    expect(tokensOf(sceneT0).every((t) => t.startsWith('conviction'))).toBe(true)
    expect(tokensOf(sceneT49).every((t) => t.startsWith('conviction'))).toBe(true)
    expect(tokensOf(sceneT50).length).toBeGreaterThan(0)
    expect(tokensOf(sceneT50).every((t) => t.startsWith('aura_might'))).toBe(true)
    expect(tokensOf(sceneT100).every((t) => t.startsWith('conviction'))).toBe(true)

    // Classic expansion overlay gate (`0x6FB1B33C..0x6FB1B34A`): version >= 100 skipped when expansion=false!
    const expOvIdx = OVERLAY_TXT_ROWS.findIndex((r) => (r.version ?? 0) >= 100 && r.filename !== '' && r.filename !== 'null')
    const classicOvIdx = OVERLAY_TXT_ROWS.findIndex((r) => (r.version ?? 0) === 0 && r.filename !== '' && r.filename !== 'null')
    expect(expOvIdx).toBeGreaterThan(0)
    expect(classicOvIdx).toBeGreaterThan(0)
    const classicWorld = new ClientWorld()
    classicWorld.expansion = false
    classicWorld.clientExpansion = false
    const classicPlr = new ClientUnit({ unitType: 'player', id: 2, classId: 3, x: 5000, y: 5000, mode: 1 })
    expect(classicWorld.attachServerOverlay(classicPlr, expOvIdx)).toBeUndefined()
    expect(classicPlr.overlays).toHaveLength(0)
    expect(classicWorld.attachServerOverlay(classicPlr, classicOvIdx)).toBeDefined()
    expect(classicPlr.overlays).toHaveLength(1)

    // Exclusive jitter bounds (`0x6FB1B53E..0x6FB1B578`): [0, jitter - 1], NEVER inclusive jitter!
    // Sample 500 draws without mutating builtin `Math` (p_fail <= 4 * (3/4)^500 ≈ 1.4e-62).
    // `classicOvIdx` is the first v0 Overlay.txt row (not in `OVERLAY_INDICES_NOT_REPLACED`
    // `{0x8c, 0x8d, 0x8e, 0x9e}`), so each call replaces the prior overlay in place.
    const baseRow = OVERLAY_TXT_ROWS[classicOvIdx]!
    const attachableWorld = world as unknown as {
      attachServerOverlay(
        u: ClientUnit,
        idx: number,
        opts?: { startFrameJitter?: number; animRateJitter?: number },
      ): { frame: number; animRate: number } | undefined
    }
    let allDefined = true
    let minFrame = Number.POSITIVE_INFINITY
    let maxFrame = Number.NEGATIVE_INFINITY
    let minAnimRate = Number.POSITIVE_INFINITY
    let maxAnimRate = Number.NEGATIVE_INFINITY
    for (let i = 0; i < 500; i += 1) {
      const jittered = attachableWorld.attachServerOverlay(pal, classicOvIdx, {
        startFrameJitter: 4,
        animRateJitter: 4,
      })
      if (jittered === undefined) {
        allDefined = false
        break
      }
      if (jittered.frame < minFrame) minFrame = jittered.frame
      if (jittered.frame > maxFrame) maxFrame = jittered.frame
      if (jittered.animRate < minAnimRate) minAnimRate = jittered.animRate
      if (jittered.animRate > maxAnimRate) maxAnimRate = jittered.animRate
    }
    expect(allDefined).toBe(true)
    expect(minFrame).toBe(0)
    expect(maxFrame).toBe(Math.min(Math.max(1, baseRow.frames), 4) - 1)
    expect(minAnimRate).toBe(baseRow.animRate)
    expect(maxAnimRate).toBe(baseRow.animRate + 3)

    // Server overlay 0x9E (`handofgod`) stacks instead of replacing prior instances
    world.attachServerOverlay(pal, 0x9e)
    world.attachServerOverlay(pal, 0x9e)
    const hogCount = pal.overlays.filter((o) => o.overlayId === 0x9e || o.token === 'handofgod').length
    expect(hogCount).toBeGreaterThanOrEqual(2)
  })

  it('CLI-S4-D2CLIENT-0x6FB2A5D0-01: draw-under classification honors UNFLATDEAD, flat objects, flags 0x10000/0x100000, separate draw-under pass, and wall dwFlags 0x1c000', () => {
    const flatCorpse = {
      drawableKind: 'unit',
      unitKind: 'monster',
      id: 1,
      unitId: 1,
      classId: 19, // Fallen (UNFLATDEAD = 0)
      token: 'fa',
      mode: 12,
      worldX: 100,
      worldY: 205,
      sortY: 205,
      direction: 0,
      frame: 0,
      subX: 0,
      subY: 0,
      isCorpse: true,
    } as unknown as SceneUnitDrawable
    const unflatCorpse: SceneUnitDrawable = {
      ...flatCorpse,
      id: 2,
      classId: 228, // MonStats2 UNFLATDEAD = 1
      isCorpse: true,
    }
    const drawUnderFlagged: SceneUnitDrawable = {
      ...flatCorpse,
      id: 3,
      mode: 1,
      isCorpse: false,
      flags: 0x100000,
    }
    expect(isUnitDrawUnder113c(flatCorpse)).toBe(true)
    expect(isUnitDrawUnder113c(unflatCorpse)).toBe(false)
    expect(isUnitDrawUnder113c(drawUnderFlagged)).toBe(true)

    // Cross-cell draw-under pass (`0x6FB4F270`) BEFORE Pass-3 standing units (`0x6FB4EE90`),
    // AND same-cell standing-unit overlay tie-breaking (postDraw never overdraws front-row player,
    // preDraw never sorts behind corpses)
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 50, y: 50 }) // cellDepth 20, standing
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 50, classId: 19, x: 55, y: 50, mode: 12 }, // cellDepth 21, draw-under corpse
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 51, classId: 19, x: 49, y: 49, mode: 1 }, // cellDepth 19/back-row standing
    })
    const backMon = world.getUnit('monster', 51)!
    backMon.states.add(9) // Amplify Damage (postDraw curse overlay on back-row monster)
    const frontPlr = world.getUnit('player', 1)!
    frontPlr.states.add(33) // Might aura (preDraw/postDraw on front-row standing player)
    const scene = buildSceneDrawables({
      units: [frontPlr, world.getUnit('monster', 50)!, backMon],
      tick: 0,
    })
    const idxCorpse = scene.sortedDrawables.findIndex(
      (d) => d.drawableKind === 'unit' && d.unitKind === 'monster' && d.id === 50,
    )
    const idxBackMon = scene.sortedDrawables.findIndex(
      (d) => d.drawableKind === 'unit' && d.unitKind === 'monster' && d.id === 51,
    )
    const idxBackPost = scene.sortedDrawables.findIndex(
      (d) => d.drawableKind === 'overlay' && d.ownerUnitId === 51 && !d.preDraw,
    )
    const idxPlayer = scene.sortedDrawables.findIndex(
      (d) => d.drawableKind === 'unit' && d.unitKind === 'player' && d.id === 1,
    )
    const idxPlayerPre = scene.sortedDrawables.findIndex(
      (d) => d.drawableKind === 'overlay' && d.ownerUnitId === 1 && d.preDraw === true,
    )
    expect(idxCorpse).toBeGreaterThanOrEqual(0)
    // Corpse in higher cellDepth=21 STILL draws BEFORE standing backMon (cellDepth=19) and frontPlr (cellDepth=20)!
    expect(idxCorpse).toBeLessThan(idxBackMon)
    expect(idxCorpse).toBeLessThan(idxPlayer)
    // Back-row monster's postDraw overlay draws BEFORE front-row standing player (never overdrawing player!)
    expect(idxBackPost).toBeGreaterThan(idxBackMon)
    expect(idxBackPost).toBeLessThan(idxPlayer)
    // Standing player's preDraw aura draws AFTER corpse and right BEFORE player!
    expect(idxPlayerPre).toBeGreaterThan(idxCorpse)
    expect(idxPlayerPre).toBeLessThan(idxPlayer)

    // Pass-2.5 draw-under vs Pass-3 wall interleaving (`renderSceneSourceFrame`):
    // Standing player (cellDepth=20, sortY=800) behind upper wall (cellDepth=20, sortY=816) +
    // draw-under ground item (cellDepth=20, sortY=832) MUST draw ["ITEM", "PLAYER", "WALL"]!
    const drawLog: string[] = []
    const passRenderer = {
      begin() {},
      end() {},
      flush() {},
      setUnitLight() {},
      setLighting() {},
      setBlendMode() {},
      draw(_f: unknown, _x: number, _y: number, opts?: { atlas?: { tag?: string } }) {
        if (opts?.atlas?.tag) drawLog.push(opts.atlas.tag)
      },
      drawQuad() {},
      drawRect() {},
      drawText() {},
      drawLine() {},
    }
    const wallQuad = {
      cellX: 10,
      cellY: 10,
      act: 1,
      sortY: 816,
      worldX: 0,
      worldY: 816,
      placement: { page: 0, x: 0, y: 0, width: 32, height: 32 },
      type: 1,
    }
    const itemEnt = {
      drawableKind: 'unit',
      unitKind: 'item',
      id: 900,
      unitId: 900,
      classId: 1,
      code: 'gld',
      token: 'gld',
      mode: 3,
      subX: 52,
      subY: 52,
      worldX: 0,
      worldY: 832,
      sortY: 832,
      direction: 0,
      frame: 0,
      isCorpse: false,
      overlays: [],
    }
    const plrEnt = {
      drawableKind: 'unit',
      unitKind: 'player',
      id: 1,
      unitId: 1,
      isLocalPlayer: true,
      classId: 0,
      token: 'am',
      mode: 1,
      subX: 50,
      subY: 50,
      worldX: 0,
      worldY: 800,
      sortY: 800,
      direction: 0,
      frame: 0,
      isCorpse: false,
      overlays: [],
    }
    const frameSnapshot = {
      tick: 1,
      worldReady: true,
      actId: 1,
      levelId: 1,
      viewportProfile: { width: 800, height: 600 },
      camera: { x: 0, y: 816, zoom: 1 },
      playerWorld: { x: 0, y: 800 },
      playerSubTile: { x: 50, y: 50 },
      playerLocalSubTile: { x: 50, y: 50 },
      cameraTopLeft: { x: -400, y: 516 },
      floorQuads: [],
      shadowQuads: [],
      lowerWallQuads: [],
      upperWallQuads: [wallQuad],
      roofQuads: [],
      entities: {
        unitDrawables: [itemEnt, plrEnt],
        missileDrawables: [],
        overlayDrawables: [],
        sortedDrawables: [itemEnt, plrEnt],
        pointLights: [],
        lightEmitters: [],
      },
    }
    renderSceneSourceFrame({
      source: { buildFrameSnapshot: () => frameSnapshot, getLevelView: () => null },
      renderer: passRenderer as never,
      tileGpuCache: { ensureActPalette() {}, getPageHandle: () => ({ tag: 'WALL' }) },
      itemsAtlasHandle: { tag: 'ITEM' },
      characterArtByToken: new Map([
        [
          'am',
          {
            handle: { tag: 'PLAYER', indexed: false },
            directions: 1,
            groups: [[{ x: 0, y: 0, width: 32, height: 32, anchorX: -16, anchorY: -32 }]],
            clips: { nu: { group: 0, directions: 1, speed: 256, loop: true } },
          },
        ],
      ]),
    } as never)
    // Primary draw order MUST be ITEM (Pass-2.5 draw-under) -> PLAYER (Pass-3 standing, sortY=800) -> WALL (Pass-3 wall, sortY=816)!
    const firstIdxItem = drawLog.indexOf('ITEM')
    const firstIdxPlayer = drawLog.indexOf('PLAYER')
    const firstIdxWall = drawLog.indexOf('WALL')
    expect(firstIdxItem).toBeGreaterThanOrEqual(0)
    expect(firstIdxPlayer).toBeGreaterThan(firstIdxItem)
    expect(firstIdxWall).toBeGreaterThan(firstIdxPlayer)

    // Wall tile with (dwFlags & 0x1c000) == 0 routes to floor/shadow list instead of walls list
    const fakeDt1 = {
      version: 7,
      tiles: [
        {
          direction: 0,
          roofHeight: 0,
          sound: 0,
          animated: false,
          height: -80,
          width: 160,
          type: 1,
          style: 1,
          sequence: 0,
          rarity: 1,
          subTileFlags: Array.from({ length: 25 }, () => ({ raw: 0 })),
          blocks: [],
          bitmapWidth: 160,
          bitmapHeight: 80,
          minBlockY: -80,
          pixels: new Uint8Array(160 * 80),
        },
      ],
    }
    const fakeDs1 = {
      version: 18,
      width: 2,
      height: 1,
      act: 1,
      files: [],
      cells: [
        [
          {
            floors: [],
            walls: [
              { prop1: 1, type: 1, style: 1, sequence: 0, hidden: false, tileFlags: 0x0000 }, // (dwFlags & 0x1c000) === 0 -> shadows
            ],
            shadows: [],
          },
          {
            floors: [],
            walls: [
              { prop1: 1, type: 1, style: 1, sequence: 0, hidden: false, tileFlags: 0x4000 }, // (dwFlags & 0x1c000) !== 0 -> walls
            ],
            shadows: [],
          },
        ],
      ],
      objects: [],
      paths: [],
    }
    const built = buildIsoMapScene(fakeDs1 as never, [fakeDt1 as never])
    expect(built.shadows).toHaveLength(1)
    expect(built.walls).toHaveLength(1)
  })

  it('CLI-S4-D2CLIENT-0x6FB3AD30-01: UpdateScreenShakeSound slews quake loop 0x1C4 volume by +-6/frame and only stops at 0', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 5000, y: 5000 })
    // Start shake at fixed base timestamp (sustain=120ms -> 3 frames at 40ms/frame)
    let tMs = 10_000
    world.tick(0, tMs)
    world.startScreenShake(120, 20, 0, 0)

    const vols: number[] = []
    let stopTick = -1
    const collect = (t: number) => {
      for (const r of world.drainWorldSoundRequests()) {
        if (r.soundId === 0x1c4) {
          if (r.kind === 'unit-sound-stop') stopTick = t
          if (typeof r.volume === 'number') vols.push(r.volume)
        }
      }
    }
    collect(0)
    for (let t = 1; t <= 12; t += 1) {
      tMs += 40
      world.tick(40, tMs)
      collect(t)
    }
    expect(vols.slice(0, 5)).toEqual([6, 12, 18, 12, 6])
    expect(stopTick).toBeGreaterThanOrEqual(5)

    // NaN amplitude guard: inactive + NaN emits nothing; active (vol=6) + NaN decays to 0 and stops cleanly
    const nanWorld = new ClientWorld()
    nanWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    nanWorld.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 5000, y: 5000 })
    nanWorld.drainWorldSoundRequests()
    updateScreenShakeSound113c.call(nanWorld as never, Number.NaN)
    expect(nanWorld.drainWorldSoundRequests().filter((r) => r.soundId === 0x1c4)).toHaveLength(0)
    updateScreenShakeSound113c.call(nanWorld as never, 20) // vol -> 6
    nanWorld.drainWorldSoundRequests()
    updateScreenShakeSound113c.call(nanWorld as never, Number.NaN) // vol 6 -> 0 -> stop!
    expect(
      nanWorld.drainWorldSoundRequests().some((r) => r.soundId === 0x1c4 && r.kind === 'unit-sound-stop'),
    ).toBe(true)
  })

  it('CLI-S4-D2CLIENT-0x6FB77FB0-01: UNIT_Step3DTrajectory supports (x,y,z) 21.11 fixed-point, isometric output, flag 0x02 countdown, flag 0x04 bounce, and flag 0x10 owner attach', () => {
    // 1. Flag 0x04 damped bounce (`vz = trunc(vz * restitutionPct / -100)`)
    const bounceTraj: Traj3dZ = {
      x: 10 << TRAJ_FIXED_SHIFT,
      y: 2 << TRAJ_FIXED_SHIFT,
      z: 2 << TRAJ_FIXED_SHIFT,
      vx: 4 << TRAJ_FIXED_SHIFT,
      vy: 0,
      vz: -(6 << TRAJ_FIXED_SHIFT),
      ax: 0,
      ay: 0,
      az: -(1 << TRAJ_FIXED_SHIFT),
      targetZ: 0,
      rising: false,
      stopped: false,
      bounce: true,
      bouncesRemaining: 1,
      restitutionPct: 50,
    }
    stepTraj3dZ(bounceTraj)
    expect(bounceTraj.stopped).toBe(false)
    expect(bounceTraj.z).toBe(0)
    expect(bounceTraj.vz).toBe(Math.trunc((-(7 << TRAJ_FIXED_SHIFT) * 50) / -100))
    expect(bounceTraj.bouncesRemaining).toBe(0)
    // Isometric projection output (+0x34, +0x38, +0x3c)
    expect(bounceTraj.screenOffsetX).toBe((14 - 2) >> 1)
    expect(bounceTraj.screenOffsetY).toBe((14 + 2) >> 2)
    expect(bounceTraj.screenOffsetZ).toBeCloseTo(0, 5)

    // Next step rises above ground -> screenOffsetZ is negative altitude
    stepTraj3dZ(bounceTraj)
    expect(bounceTraj.screenOffsetZ).toBeLessThan(0)

    // 2. Flag 0x02 ballistic countdown stops and zeros x, y when ballisticFrames reaches 0
    const cdTraj: Traj3dZ = {
      x: 100 << TRAJ_FIXED_SHIFT,
      y: 50 << TRAJ_FIXED_SHIFT,
      z: 20 << TRAJ_FIXED_SHIFT,
      vx: 1 << TRAJ_FIXED_SHIFT,
      vy: 1 << TRAJ_FIXED_SHIFT,
      vz: 0,
      az: 0,
      targetZ: -999,
      rising: false,
      stopped: false,
      ballisticCountdown: true,
      ballisticFrames: 1,
    }
    stepTraj3dZ(cdTraj)
    expect(cdTraj.stopped).toBe(false)
    expect(cdTraj.ballisticFrames).toBe(0)
    stepTraj3dZ(cdTraj)
    expect(cdTraj.stopped).toBe(true)
    expect(cdTraj.x).toBe(0)
    expect(cdTraj.y).toBe(0)

    // 3. Flag 0x10 owner component attach skips ground stop and uses ownerOffsetX/Y
    const ownTraj: Traj3dZ = {
      z: 0,
      vz: -1024,
      az: 0,
      targetZ: 10,
      rising: false,
      stopped: false,
      ownerComponentAttach: true,
      ownerOffsetX: 24,
      ownerOffsetY: -12,
    }
    stepTraj3dZ(ownTraj)
    expect(ownTraj.stopped).toBe(false)
    expect(ownTraj.screenOffsetX).toBe(24)
    expect(ownTraj.screenOffsetY).toBe(-12)
  })
})

// ===========================================================================
// Issue #2197 (6 findings)
// ===========================================================================

describe('Wave C4a #2197 — Classic Endgame, ClearScreen, CloseCancelableUI, Music Override & Snow Rain Gate (1.13c)', () => {
  it('CLI-S4-D2CLIENT-0x6FAF2BD0-01: Classic endgame computes Classic progression (4/8/12), title (Sir/Dame/Lord/Baron), packs WORD [+0x1EB], and completes safely via OnlineSession.leaveGame()', async () => {
    const normal = computeClassicGameCompletion113c(0, {
      name: 'Arthur',
      charClass: 3, // Paladin (male)
      hardcore: false,
      expansion: false,
      progression: 0,
    })
    expect(normal.showVictoryScreen).toBe(true)
    expect(normal.newProgression).toBe(4)
    expect(normal.titleLine).toBe('Sir Arthur')

    const hcHell = computeClassicGameCompletion113c(2, {
      name: 'Boudica',
      charClass: 0, // Amazon (female)
      hardcore: true,
      expansion: false,
      progression: 8,
    })
    expect(hcHell.newProgression).toBe(12)
    expect(hcHell.titleLine).toBe('Queen Boudica')

    const packed = packCharacterFlagsWord113c({ hardcore: true, expansion: false, progression: 12 })
    expect((packed >> 8) & 0x1f).toBe(12)
    expect(packed & 0x04).toBe(0x04)
    expect(packed & 0x20).toBe(0)

    // OnlineSession end-to-end Classic endgame path + OOB difficulty guard in leaveGame()
    const session = new OnlineSession()
    session.world.expansion = false
    session.world.difficulty = 0
    session.world.apply({ type: 'LoadAct', act: 3, mapSeed: 1, areaId: 108 })
    session.world.apply({ type: 'AssignPlayer', unitId: 1, classId: 3, name: 'Arthur', x: 7790, y: 5290 })
    session.world.apply({
      type: 'QuestState',
      kind: 'status',
      source: 0x5d,
      questStatus: { questId: 23, alertFlags: 2, filterStatus: 0, extra: 0 },
    } as never)
    expect(session.world.questLog.classicEndgameTitleFlag).toBe(true)
    await session.leaveGame()
    const completion = session.takeGameCompletion()
    expect(completion).not.toBeNull()
    expect(completion!.showVictoryScreen).toBe(true)
    expect(completion!.titleLine).toBe('Sir Arthur')

    // OOB difficulty (3) with classicEndgameTitleFlag=true MUST NOT throw or abort leaveGame() cleanup
    session.world.questLog.classicEndgameTitleFlag = true
    session.world.difficulty = 3 as 0
    await expect(session.leaveGame()).resolves.toBeUndefined()
    expect(session.world.questLog.classicEndgameTitleFlag).toBe(false)
  })

  it('CLI-S4-D2CLIENT-0x6FAF3870-01 & CLI-S4-D2CLIENT-0x6FB6E350-01: ClearScreen, CloseCancelableUI, automapOpen/minimap.visible independence, itemAcceptWaiting lockout & minimap viewport centering', () => {
    let automapCentered = 0
    let automapClosed = 0
    const minimap = new Minimap()
    minimap.visible = true
    const hud = new HudManager(null, {
      onClearScreenAutomapCenter: () => {
        automapCentered += 1
        minimap.resetAutomapCenter113c(false, 800, 600, 100, 50)
      },
      onCloseAutomap: () => {
        automapClosed += 1
        minimap.visible = false
      },
    })
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 5000, y: 5000 })
    const automap = new AutomapView()
    const sentCommands: unknown[] = []
    const model = new HudModel({
      world,
      hudManager: hud,
      automap,
      getAutomapVisible: () => minimap.visible,
      onCommand: (cmd) => sentCommands.push(cmd),
    })

    // 1. hud.automapOpen tracks minimap.visible, NEVER automap.getMode() ('off' vs 'level')!
    automap.setMode('off')
    minimap.visible = true
    model.syncFromWorld()
    expect(hud.automapOpen).toBe(true)

    // With reveal plugin mode = 'level', closing Automap via closeAllPanels({ closeAutomap: true })
    // calls onCloseAutomap ONCE and stays closed across subsequent syncFromWorld() ticks!
    automap.setMode('level')
    automapClosed = 0
    expect(model.closeAllPanels({ closeAutomap: true })).toBe(true)
    expect(automapClosed).toBe(1)
    expect(minimap.visible).toBe(false)
    expect(hud.automapOpen).toBe(false)
    model.syncFromWorld()
    expect(hud.automapOpen).toBe(false)

    // 2. ClearScreen (Space key, 0x6FAF3870): 2-phase clear + real minimap viewport centering
    minimap.visible = true
    minimap.bMinimap = true
    hud.automapOpen = true
    hud.toggleRightPanel('inv')
    hud.toggleHelpOverlay()
    hud.chatInputOpen = true
    hud.showGroundLabels = true
    expect(hud.closeAllPanels({ closeAutomap: false })).toBe(true)
    expect(hud.rightPanel).toBe('none')
    expect(hud.helpOverlayOpen).toBe(false)
    expect(hud.chatInputOpen).toBe(false)
    expect(hud.showGroundLabels).toBe(false)
    expect(minimap.visible).toBe(true)

    // Phase 1 closes open panel (`char`) and returns early WITHOUT centering/closing automap
    hud.toggleLeftPanel('char')
    automapCentered = 0
    automapClosed = 0
    hud.handleKeyDown({ key: ' ', code: 'Space' })
    expect(hud.leftPanel).toBe('none')
    expect(automapCentered).toBe(0)
    expect(automapClosed).toBe(0)

    // Phase 2 centers minimap using viewport dims (trunc(800/3)-100-16=150, trunc(600/3)-50-16=134) & closes automap
    hud.handleKeyDown({ key: ' ', code: 'Space' })
    expect(automapCentered).toBe(1)
    expect(automapClosed).toBe(1)
    expect(minimap.panX).toBe(Math.trunc(800 / 3) - 100 - 16)
    expect(minimap.panY).toBe(Math.trunc(600 / 3) - 50 - 16)
    expect(minimap.visible).toBe(false)

    // 3. itemAcceptWaiting state-3 lockout (`D2Client 0x6FB4FD70..0x6FB4FD82`) blocks BOTH HudModel & CommandMapper!
    minimap.visible = true
    hud.automapOpen = true
    ;(hud.worldPanels as { itemAcceptWaiting?: boolean }).itemAcceptWaiting = true
    ;(world.npcInteraction as { npcId: number | null }).npcId = 77
    sentCommands.length = 0
    expect(model.closeAllPanels({ closeAutomap: true })).toBe(false)
    expect(sentCommands).toHaveLength(0)
    expect(hud.automapOpen).toBe(true)

    const mapper = new CommandMapper({ world, camera: new ViewportCamera(800, 600), hudManager: hud, hudModel: model, automapView: automap })
    const centerBefore = automapCentered
    mapper.handleKeyDown({ key: ' ', code: 'Space', preventDefault: () => {} })
    expect(automapCentered).toBe(centerBefore)
    expect(hud.automapOpen).toBe(true)

    // 4. AutoMapCenter = false & custom rebound clearScreen keybinding
    ;(hud.worldPanels as { itemAcceptWaiting?: boolean }).itemAcceptWaiting = false
    minimap.setAutoMapCenter(false)
    minimap.panX = 42
    minimap.panY = -17
    const customKb = createDefaultKeyBindings()
    customKb.questLog = { primary: null, secondary: null }
    customKb.clearScreen = { primary: 'KeyQ', secondary: null }
    hud.getActiveKeyBindings = () => customKb
    hud.handleKeyDown({ key: 'q', code: 'KeyQ' })
    expect(minimap.panX).toBe(42)
    expect(minimap.panY).toBe(-17)
    expect(minimap.visible).toBe(false)
  })

  it('CLI-S4-D2CLIENT-0x6FAF5570-01 & CLI-S4-D2CLIENT-0x6FAF5660-01: StartSongOverride (explicit ebx resume block, delayed speech + dead suppression) & MusicTick (level-only stamp, early return, >125 scan, unmute restart)', () => {
    const decks: ReturnType<typeof makeFakeMusicElement>[] = []
    let dead = false
    let muted = false
    const firedSpeech: number[] = []
    const streamer = new MusicStreamer({
      createAudioElement: () => {
        const el = makeFakeMusicElement()
        decks.push(el)
        return el
      },
      isPlayerDead: () => dead,
      isMuted: () => muted,
      onOverrideSpeech: (id) => firedSpeech.push(id),
    })

    // Enter Act 1 Wilderness (level 2 -> 4679 music_wilderness, nBlocks=2)
    streamer.onEnterArea(2)
    expect(streamer.currentTrackId).toBe(4679)
    const wildDeck = decks.find((d) => !d.paused)!
    wildDeck.currentTime = 1.0

    // Resume scan is STRICTLY > 125 ticks (i.e. 126 ticks, NOT 125!)
    for (let i = 0; i < 125; i += 1) streamer.soundTick()
    expect(streamer.getResumeBlockFrames(4679)).toBe(0)
    streamer.soundTick() // tick 126 -> scans!
    expect(streamer.getResumeBlockFrames(4679)).toBeGreaterThan(0)

    // StartSongOverride with explicit ebx=0 clears resumeBlock to 0, schedules delayed stinger & speech
    streamer.playQuestStinger(4685, {
      delayTicks: 5,
      durationTicks: 20,
      resumeBlock: 0,
      speechId: 3499,
      speechDelayTicks: 10,
      enableSpeech: true,
    })
    expect(streamer.getResumeBlockFrames(4679)).toBe(0)
    for (let i = 0; i < 9; i += 1) streamer.soundTick()
    expect(firedSpeech).toEqual([])
    streamer.soundTick() // tick 10 -> fires override speech while alive!
    expect(firedSpeech).toEqual([3499])

    // While dead, delayed override speech is suppressed (0x6FAF57EF)
    dead = true
    streamer.playQuestStinger(4691, {
      delayTicks: 0,
      durationTicks: 10,
      resumeBlock: 1,
      speechId: 3500,
      speechDelayTicks: 3,
      enableSpeech: true,
    })
    for (let i = 0; i < 10; i += 1) streamer.soundTick()
    expect(firedSpeech).toEqual([3499]) // 3500 suppressed because player dead!
    // After override expires at tick 10, BGM 4679 resumes automatically!
    expect(streamer.currentTrackId).toBe(4679)

    // Unmute auto-restart loop (`0x6FAF5849..0x6FAF58A8`): muting fades/stops (fadeOut=100 ticks), unmuting restarts inGameSongId
    muted = true
    for (let i = 0; i < 150; i += 1) streamer.soundTick()
    expect(decks.every((d) => d.paused)).toBe(true)
    muted = false
    streamer.soundTick()
    expect(decks.some((d) => !d.paused)).toBe(true)
    expect(streamer.currentTrackId).toBe(4679)

    // Level-change-only roomStampTick: entering level 1 (town, 4673) starts 75-tick debounce;
    // re-calling onEnterArea(1) mid-debounce must NOT reset the timer!
    streamer.onEnterArea(1)
    for (let i = 0; i < 50; i += 1) streamer.soundTick()
    streamer.onEnterArea(1) // same level -> MUST NOT reset roomStampTick
    for (let i = 0; i < 25; i += 1) streamer.soundTick()
    expect(streamer.currentTrackId).toBe(4673)

    // Silence override (`soundId = 0`) stops an already-playing quest stinger immediately!
    streamer.playQuestStinger(4685, { durationTicks: 475 })
    streamer.tick(5)
    expect(streamer.currentTrackId).toBe(4685)
    streamer.playQuestStinger(0, { durationTicks: 100 })
    streamer.tick(1)
    expect(streamer.currentTrackId).toBe(0)

    // MusicStreamer.soundTick(gameTick) ignores duplicate gameTick === lastSyncedGameTick!
    const dupDecks: ReturnType<typeof makeFakeMusicElement>[] = []
    const dupStreamer = new MusicStreamer({
      createAudioElement: () => {
        const el = makeFakeMusicElement()
        dupDecks.push(el)
        return el
      },
      getMusicVolume: () => 0.5,
      isMuted: () => false,
    })
    dupStreamer.soundTick(10)
    const tickAfterFirst10 = (dupStreamer as unknown as { currentTick: number }).currentTick
    dupStreamer.soundTick(10)
    dupStreamer.soundTick(10)
    expect((dupStreamer as unknown as { currentTick: number }).currentTick).toBe(tickAfterFirst10)
    dupStreamer.soundTick(13)
    expect((dupStreamer as unknown as { currentTick: number }).currentTick).toBe(tickAfterFirst10 + 3)
  })

  it('CLI-S4-D2CLIENT-0x6FB30450-01: Weather_IsRainingForAudio checks gbSnow first, suppresses rain when snowing, and SoundEnviron113c.reset() clears snowing', () => {
    // Act 1 Blood Moor (level 2): rainable when !snowing, NOT rainable when snowing!
    expect(isLevelRainable113c(2, false)).toBe(true)
    expect(isLevelRainable113c(2, true)).toBe(false)

    // SoundEnviron113c must NOT start rain sound (64) when snow=true even if raining=true
    const records = SoundRecords113c.fromSounds113c({
      rng: new D2Rng(42),
      master: () => 100,
    })
    const env = new SoundEnviron113c({ records, rng: new D2Rng(42) })
    env.enterLevel(2, 0)
    env.tick(1, { raining: true, snow: true })
    expect(records.records().some((r) => r.id === 64)).toBe(false)
    env.tick(2, { raining: true, snow: false })
    expect(records.records().some((r) => r.id === 64)).toBe(true)

    // Leaving snow zone & calling reset() MUST clear snowing back to false
    env.setSnowing(true)
    env.enterLevel(109)
    env.tick(3)
    expect(env.snowing).toBe(true)
    env.reset()
    expect(env.snowing).toBe(false)
    expect(env.lastAppliedEaxEnvIndex).toBe(-1)
  })
})

// ===========================================================================
// Issue #2194 (17 findings)
// ===========================================================================

describe('Wave C4a #2194 — D2Client/D2Sound Audio Parity (17 Findings, 1.13c)', () => {
  it('CLI-S4-D2CLIENT-0x6FB0CF90-01: full EAX preset cache key, positive eaxReverb boost, initial lastEaxEnvIdx=-1, soundMode==2 gate, and Speech EAX routing', () => {
    const uninstall = installFakeAudioContext()
    try {
      const ctx = new FakeAudioContext()
      const master = ctx.createGain()
      const voices = new WebAudioSoundVoices(
        () => ({ ctx: ctx as unknown as AudioContext, node: master as unknown as GainNode }),
        () => undefined,
      )

      // 1. Positive eaxReverb boost preserved (NOT clamped to 0 dB!)
      const positiveRow = SOUND_ENVIRON_113C.find((r) => r.eaxReverb > 0)!
      expect(positiveRow.eaxReverb).toBeGreaterThan(0)
      const wetGainBoosted = computeEaxWetReverbGain113c(scaleSoundEnvironEaxPreset113c(positiveRow))
      const wetGainZero = computeEaxWetReverbGain113c({
        ...scaleSoundEnvironEaxPreset113c(positiveRow),
        eaxReverb: 0,
      })
      expect(wetGainBoosted).toBeGreaterThan(wetGainZero)

      // 2. setEaxPreset does NOT silently flip 3D mode when soundMode == 0 (2D)
      voices.set3DSoundEnabled(false)
      voices.setEaxPreset(scaleSoundEnvironEaxPreset113c(SOUND_ENVIRON_113C[4]!), 4)
      expect(voices.is3DSoundEnabled()).toBe(false)

      // 3. Full EAX IR cache key distinguishes zones sharing the same eaxEnviron with distinct decay times
      voices.set3DSoundEnabled(true)
      const sharedRows = SOUND_ENVIRON_113C.filter((r) => r.eaxEnviron === 5)
      expect(sharedRows.length).toBeGreaterThanOrEqual(2)
      const rowA = sharedRows[0]!
      const rowB = sharedRows.find((r) => r.eaxDecayTime !== rowA.eaxDecayTime)!
      voices.setEaxPreset(scaleSoundEnvironEaxPreset113c(rowA), rowA.index)
      const convA = voices.getActiveReverbConvolver() as unknown as { buffer: unknown }
      const bufA = convA.buffer
      voices.setEaxPreset(scaleSoundEnvironEaxPreset113c(rowB), rowB.index)
      const convB = voices.getActiveReverbConvolver() as unknown as { buffer: unknown }
      expect(bufA).not.toBeNull()
      expect(convB.buffer).not.toBe(bufA)

      // 4. SoundEnviron113c initializes lastEaxEnvIdx = -1 so initial env 0 applies!
      const appliedEnvs: number[] = []
      const records = SoundRecords113c.fromSounds113c({
        rng: new D2Rng(1),
        soundMode: () => 2,
      })
      const origSetEax = records.setEaxPreset.bind(records)
      records.setEaxPreset = (preset, envIdx = 0) => {
        appliedEnvs.push(envIdx)
        origSetEax(preset, envIdx)
      }
      const environ = new SoundEnviron113c({ records, rng: new D2Rng(1), soundMode: () => 2 })
      expect(environ.lastAppliedEaxEnvIndex).toBe(-1)
      environ.applySoundEnvironEax113c(0)
      expect(appliedEnvs).toEqual([0])
      expect(environ.lastAppliedEaxEnvIndex).toBe(0)

      // 5. SpeechStreamer routes Reverb=1 speech to EAX reverb bus when soundMode===2,
      //    and sets reverbActive=false if createMediaElementSource throws (never fabricating true!).
      const speechStreamer = new SpeechStreamer({
        createAudioElement: (url) => new FakeHTMLAudioElement(url) as unknown as SpeechAudioElementLike,
        getReverbBus: () => ({
          ctx: ctx as unknown as AudioContext,
          output: master as unknown as AudioNode,
          convolver: voices.getActiveReverbConvolver(),
        }),
      })
      expect(SOUNDS_113C[3499]!.reverb).toBe(true)
      expect(speechStreamer.play(3499)).toBe(true)
      expect(speechStreamer.isReverbSendActive()).toBe(true)

      const failingSpeechStreamer = new SpeechStreamer({
        createAudioElement: (url) => makeFakeSpeechElement(url), // plain object -> createMediaElementSource throws
        getReverbBus: () => ({
          ctx: ctx as unknown as AudioContext,
          output: master as unknown as AudioNode,
          convolver: voices.getActiveReverbConvolver(),
        }),
      })
      expect(failingSpeechStreamer.play(3499)).toBe(true)
      expect(failingSpeechStreamer.isReverbSendActive()).toBe(false)
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB0D1D0-01 & CLI-S4-D2SOUND-0x6F9B6CE0-01 & CLI-S4-D2SOUND-0x6F9B6E20-01: occlusion scales both 2D volume and EAX2 dry+wet paths (Reverb=0 and Reverb=1)', () => {
    // 1. 2D SetVolume (#10008): occlusion=0.5 multiplies scaled volume by 0.5x before dsMb
    const baseIn = {
      vol: 255,
      volume: 255,
      master: 100,
      pauseDuck: 100,
      soloDuck: 100,
      pauseExempt: false,
      soloRow: false,
      x: 0,
      y: 0,
      z: 640,
      minDist: 400,
      maxDist: 1000,
      stereoChannel: false,
    }
    const unocc = channelOutput113c({ ...baseIn, occlusion: 0 })
    const occ = channelOutput113c({ ...baseIn, occlusion: 0.5 })
    expect(unocc.left).toBeGreaterThan(0)
    expect(occ.left).toBeLessThan(unocc.left)
    expect(occ.left).toBeCloseTo(unocc.left * 0.5, 1)

    // 2. UpdateChannel pushes #10051 SetOcclusion into voices before SetGains
    const occlusionCalls: Array<{ voice: number; occ: number }> = []
    const stubVoices: SoundVoiceBackend = {
      start: () => {},
      setGains: () => {},
      setOcclusion: (voice, o) => occlusionCalls.push({ voice, occ: o }),
      stop: () => {},
    }
    const records = SoundRecords113c.fromSounds113c({
      rng: new D2Rng(7),
      voices: stubVoices,
      listenerPos: () => ({ x: 5000, y: 5000 }),
      isLineOfSightBlocked: () => true,
      sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
    })
    const h = records.play(4, { unit: { unitType: 'monster', id: 5, x: 5002, y: 5002 } })
    expect(h).toBeGreaterThan(0)
    records.update()
    expect(occlusionCalls.some((c) => c.occ === 0.5)).toBe(true)

    // 3. EAX2 (`soundMode == 2`) WebAudioSoundVoices attenuates DRY `leftGain`/`rightGain` by (1 - occ)
    //    for BOTH Reverb=0 (soundId=21) AND Reverb=1 (soundId=29) without double-squaring wet send!
    const uninstall = installFakeAudioContext()
    try {
      const ctx = new FakeAudioContext()
      const master = ctx.createGain()
      const buf = ctx.createBuffer(1, 22050, 22050)
      const voices = new WebAudioSoundVoices(
        () => ({ ctx: ctx as unknown as AudioContext, node: master as unknown as GainNode }),
        () => ({ buffer: buf as unknown as AudioBuffer, sourceSampleRate: 22050 }),
      )
      voices.set3DSoundEnabled(true)
      voices.setEaxPreset(scaleSoundEnvironEaxPreset113c(SOUND_ENVIRON_113C[4]!), 4)

      // Reverb=0 sound (soundId=21) behind wall (occ=0.5) MUST be attenuated 0.5x on dry leftGain/rightGain
      expect(SOUNDS_113C[21]!.reverb).toBe(false)
      voices.start(1, 21, false, 0, 0)
      voices.setGains(1, 0.8, 0.6)
      expect(voices.getActiveVoiceDryGains(1)).toEqual({ left: 0.8, right: 0.6 })
      voices.setOcclusion(1, 0.5)
      expect(voices.getActiveVoiceDryGains(1)).toEqual({ left: 0.4, right: 0.3 })

      // Reverb=1 sound (soundId=29) behind wall (occ=0.5) attenuates dry gains 0.5x (feeding downstream merger -> reverbSend)
      expect(SOUNDS_113C[29]!.reverb).toBe(true)
      voices.setReverbMix(2, 1)
      voices.start(2, 29, false, 0, 0)
      voices.setOcclusion(2, 0.5)
      voices.setGains(2, 0.8, 0.8)
      expect(voices.getActiveVoiceDryGains(2)).toEqual({ left: 0.4, right: 0.4 })
      expect(voices.isVoiceReverbActive(2)).toBe(true)

      voices.stop(1)
      voices.stop(2)
      expect(voices.getTrackedMapSizes().voiceOcclusion).toBe(0)
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB0D1D0-02: channelOutput113c applies Music Vol row scaling and exact D2Client 0x6FB0D345/0x6FB0D392 Positional Bias', () => {
    const baseIn = {
      vol: 255,
      volume: 255,
      master: 100,
      pauseDuck: 100,
      soloDuck: 100,
      pauseExempt: true,
      soloRow: false,
      x: 0,
      y: 0,
      z: 640,
      minDist: 1000,
      maxDist: 2000,
      stereoChannel: true,
    }
    // 1. Music Vol scaling: row byte +0x53 != 0 scales vol = tdiv(musicVol * vol, 100)
    const musicHalf = channelOutput113c({ ...baseIn, musicVol: 50, musicVolRow: true })
    const musicFull = channelOutput113c({ ...baseIn, musicVol: 100, musicVolRow: true })
    expect(musicFull.left).toBeGreaterThan(0)
    expect(musicHalf.left).toBeLessThan(musicFull.left)
    expect(musicHalf.left).toBeCloseTo(musicFull.left * 0.5, 1)

    // 2. Exact Positional Bias (`0x6FB0D345..0x6FB0D3D4`):
    //    - delta > 0 (bias=100 -> delta=+33): attenuates ALL active channels (incl. 3D at x=100,y=0) -> v = 87!
    //    - delta < 0 (bias=0 -> delta=-33): attenuates ALL non-stereo channels in mode 1/2 (incl. at x=0,y=0) -> v = 87!
    const bias100On3d = channelOutput113c({
      ...baseIn,
      stereoChannel: false,
      x: 100,
      y: 0,
      soundMode: 1,
      is3DChannel: true,
      positionalBias: 100,
    })
    expect(bias100On3d.v).toBe(87)
    const bias0AtOriginNonStereo = channelOutput113c({
      ...baseIn,
      stereoChannel: false,
      x: 0,
      y: 0,
      soundMode: 1,
      positionalBias: 0,
    })
    expect(bias0AtOriginNonStereo.v).toBe(87)
    const bias0StereoUnaffected = channelOutput113c({
      ...baseIn,
      stereoChannel: true,
      soundMode: 1,
      positionalBias: 0,
    })
    expect(bias0StereoUnaffected.v).toBe(255)
  })

  it('CLI-S4-D2CLIENT-0x6FB0D7A0-01 & CLI-S4-D2SOUND-0x6F9B67F0-01: nBlocks==1 looped SFX sets source.loopStart = Block1 / rate and voices start muted at gain 0', () => {
    const uninstall = installFakeAudioContext()
    try {
      const ctx = new FakeAudioContext()
      const master = ctx.createGain()
      const sampleRate = 22050
      const row39 = SOUNDS_113C[39]! // quest_horadric_staff_spin: nBlocks=1, block1=25280
      expect(row39.nBlocks).toBe(1)
      expect(row39.block1).toBeGreaterThan(0)
      const buf = ctx.createBuffer(1, 66150, sampleRate)
      const voices = new WebAudioSoundVoices(
        () => ({ ctx: ctx as unknown as AudioContext, node: master as unknown as GainNode }),
        () => ({ buffer: buf as unknown as AudioBuffer, sourceSampleRate: sampleRate }),
      )

      voices.start(1, 39, true, 0, row39.block1)
      const srcs = ctx.nodes.filter((n) => n.kind === 'AudioBufferSourceNode')
      expect(srcs.length).toBeGreaterThan(0)
      const src = srcs[0]! as unknown as { loop: boolean; loopStart: number; loopEnd: number }
      expect(src.loop).toBe(true)
      expect(src.loopStart).toBeCloseTo(row39.block1 / sampleRate, 4)
      expect(src.loopEnd).toBeCloseTo(buf.duration, 4)

      // Initial voice gains are 0 (preventing full-scale click before UpdateChannel -> setGains)
      const voiceGains = ctx.nodes.filter((n) => n.kind === 'GainNode').slice(1) as unknown as Array<{
        gain: { value: number }
      }>
      expect(voiceGains.some((g) => g.gain.value === 0)).toBe(true)
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB0EBC0-01: LoadSoundFile loads ONLY the single rolled variant independently (no Promise.all sibling cancellation)', async () => {
    const uninstall = installFakeAudioContext()
    try {
      const server = new FakePackServer(SFX_PACKS_113C)
      const loader = new SfxChunkLoader({
        fetchPack: server.fetchPack,
        getContext: () => (FakeAudioContext.instances.at(-1) as unknown as BaseAudioContext | undefined) ?? null,
      })
      const loadSpy = vi.spyOn(loader, 'loadSoundBuffer')
      const rt = new AudioRuntime113c({
        rng: new D2Rng(12345),
        listenerPos: () => ({ x: 5000, y: 5000 }),
        loader,
      })
      rt.unlock()

      // Sound 917 (`fallen_flee_1`) has groupSize = 6 (917..922)
      expect(SOUNDS_113C[917]!.groupSize).toBeGreaterThan(1)
      const h = rt.playSound(917, { local: true })
      expect(h).toBeGreaterThan(0)
      await flushAsync()
      expect(loadSpy).toHaveBeenCalledTimes(1)

      // Compound-coalesce race: a playing compound group sound MUST coalesce without launching
      // a second async load or stopping the already-playing record!
      const compoundRow = SOUNDS_113C.find((r) => r && r.compound !== 0 && r.groupSize > 1 && r.volume > 0 && !r.stream)!
      expect(compoundRow).toBeDefined()
      loadSpy.mockClear()
      const hComp1 = rt.playSound(compoundRow.id, { local: true })
      expect(hComp1).toBeGreaterThan(0)
      await flushAsync()
      rt.soundTick(1)
      expect(rt.records.record(hComp1)?.state).toBe(1)
      const loadCallsBefore = loadSpy.mock.calls.length
      const hComp2 = rt.playSound(compoundRow.id, { local: true })
      expect(hComp2).toBe(hComp1)
      await flushAsync()
      expect(loadSpy.mock.calls.length).toBe(loadCallsBefore)
      expect(rt.records.record(hComp1)?.stop).toBe(false)
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB0F020-01: SoundTick drains decodedPendingQueue without starving on inFlightAsyncCount, sorts DESCENDING by priority, and executes in 1.13c order', async () => {
    const uninstall = installFakeAudioContext()
    try {
      const server = new FakePackServer(SFX_PACKS_113C)
      let releaseSlow: (() => void) | null = null
      const loader = new SfxChunkLoader({
        fetchPack: async (packId, url) => {
          if (packId === 'sfx-core-3') {
            await new Promise<void>((r) => {
              releaseSlow = r
            })
          }
          return server.fetchPack(packId, url)
        },
        getContext: () => (FakeAudioContext.instances.at(-1) as unknown as BaseAudioContext | undefined) ?? null,
      })
      const rt = new AudioRuntime113c({
        rng: new D2Rng(77),
        listenerPos: () => ({ x: 5000, y: 5000 }),
        loader,
      })
      rt.unlock()

      const hFast = rt.playSound(4, { local: true })
      const hSlow = rt.playSound(917, { local: true })
      expect(hFast).toBeGreaterThan(0)
      expect(hSlow).toBeGreaterThan(0)

      await flushAsync()
      rt.soundTick(1)
      expect(rt.records.record(hFast)?.asyncPending).toBe(false)
      expect(rt.records.record(hFast)?.state).toBe(1)

      const q = (rt as unknown as {
        decodedPendingQueue: Array<{ handle: number; priority: number }>
        drainDecodedPendingQueue113c: () => void
      })
      const released: number[] = []
      const origReady = rt.records.setAsyncReady.bind(rt.records)
      rt.records.setAsyncReady = (handle: number) => {
        released.push(handle)
        origReady(handle)
      }
      for (let i = 1; i <= 15; i += 1) {
        q.decodedPendingQueue.push({ handle: i, priority: i * 10 })
      }
      q.drainDecodedPendingQueue113c()
      expect(released).toHaveLength(12)
      expect(released[0]).toBe(15)
      expect(released[11]).toBe(4)

      const finishSlow = releaseSlow as (() => void) | null
      finishSlow?.()
      await flushAsync()
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB37BD0-01: SpeechStreamer supports concurrent multi-unit speech, real StereoPannerNode pan, delayTicks + live textOnly toggle, local ducking & unpositioned no-panner', () => {
    const uninstall = installFakeAudioContext()
    try {
      const ctx = new FakeAudioContext()
      const master = ctx.createGain()
      const created: FakeHTMLAudioElement[] = []
      let npcAudioDisabled = false
      const records = SoundRecords113c.fromSounds113c({
        rng: new D2Rng(5),
        paused: () => true,
      })
      for (let i = 0; i < 6; i += 1) {
        records.update()
        records.endTick()
      }
      expect(records.pauseDuck).toBeLessThan(100)

      const streamer = new SpeechStreamer({
        records,
        listenerPos: () => ({ x: 5000, y: 5000 }),
        isNpcAudioDisabled: () => npcAudioDisabled,
        createAudioElement: (url) => {
          const el = new FakeHTMLAudioElement(url)
          created.push(el)
          return el as unknown as SpeechAudioElementLike
        },
        getReverbBus: () => ({
          ctx: ctx as unknown as AudioContext,
          output: master as unknown as AudioNode,
          convolver: null,
        }),
      })

      // 1. Two different attached units speak CONCURRENTLY without cutting each other off!
      const npcUnit = { unitType: 'monster' as const, id: 10, x: 5002, y: 5000 }
      const remotePlayer = { unitType: 'player' as const, id: 2, x: 4998, y: 5000, isLocalPlayer: false }
      expect(streamer.play(3499, { unit: npcUnit })).toBe(true)
      expect(streamer.play(2934, { unit: remotePlayer })).toBe(true)
      expect(streamer.activeStreamCount).toBe(2)
      expect(created[0]!.paused).toBe(false)
      expect(created[1]!.paused).toBe(false)

      // 2. Real FakeHTMLAudioElement creates a genuine StereoPannerNode with non-zero pan value!
      const out = streamer.getActiveChannelOutput()
      expect(out).not.toBeNull()
      expect(out!.left).not.toBe(out!.right)
      expect(streamer.getActivePannerValue()).not.toBeNull()
      expect(streamer.getActivePannerValue()).not.toBe(0)

      // 3. delayTicks queues speech and respects live `npcSpeech = 'textOnly'` toggle on NPC dialog!
      const countBeforeDelay = created.length
      expect(streamer.play(3488, { unit: { unitType: 'monster', id: 11, x: 5001, y: 5001 }, delayTicks: 6 })).toBe(true)
      expect(streamer.play(3499, { npcDialog: true, delayTicks: 5 })).toBe(true)
      npcAudioDisabled = true
      streamer.applySettings() // purges pending npcDialog speech; leaves non-dialog unit speech!
      streamer.tick(5)
      expect(created.length).toBe(countBeforeDelay)
      streamer.tick(1)
      expect(created.length).toBe(countBeforeDelay + 1)

      // 4. Unpositioned non-local speech skips unnecessary StereoPannerNode allocation; local speech applies pauseDuck
      npcAudioDisabled = false
      streamer.stop()
      expect(streamer.play(2934, { local: false })).toBe(true)
      expect(streamer.hasActivePannerNode()).toBe(false)
      streamer.stop()
      expect(streamer.play(2934, { local: true })).toBe(true)
      const localEl = created[created.length - 1]!
      expect(localEl.volume).toBeLessThan(1)
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB380E0-01 & CLI-S4-D2SOUND-0x6F9B6980-01: voice maps have zero leak across play/stop, focusMuted early returns, null output bus, and async rejections', async () => {
    const uninstall = installFakeAudioContext()
    try {
      const ctx = new FakeAudioContext()
      const master = ctx.createGain()
      const buf = ctx.createBuffer(1, 4410, 22050)
      let outputEnabled = true
      const voices = new WebAudioSoundVoices(
        () => (outputEnabled ? { ctx: ctx as unknown as AudioContext, node: master as unknown as GainNode } : null),
        () => ({ buffer: buf as unknown as AudioBuffer, sourceSampleRate: 22050 }),
      )
      voices.set3DSoundEnabled(true)
      const records = SoundRecords113c.fromSounds113c({
        rng: new D2Rng(9),
        voices,
        soundMode: () => 2,
        sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 4410, channels: 1 }),
      })

      for (let i = 0; i < 40; i += 1) {
        const h = records.play(4, { local: true })
        records.update()
        records.stop(h)
        records.update()
        records.endTick()
      }
      expect(records.getVoiceReverbMixMapSize()).toBe(0)
      expect(voices.getTrackedMapSizes()).toEqual({
        voices: 0,
        lastGains: 0,
        pendingTokens: 0,
        voiceReverbMix: 0,
        voiceOcclusion: 0,
      })

      // Early-return paths (`focusMuted` & `getOutput() === null`) MUST NOT leak voiceReverbMix/voiceOcclusion!
      voices.setFocusMuted(true)
      for (let v = 1; v <= 10; v += 1) {
        voices.setReverbMix(v, 1)
        voices.setOcclusion(v, 0.5)
        voices.start(v, 4, false, 0, 0)
      }
      expect(voices.getTrackedMapSizes()).toEqual({
        voices: 0,
        lastGains: 0,
        pendingTokens: 0,
        voiceReverbMix: 0,
        voiceOcclusion: 0,
      })
      voices.setFocusMuted(false)
      outputEnabled = false
      for (let v = 11; v <= 20; v += 1) {
        voices.setReverbMix(v, 1)
        voices.setOcclusion(v, 0.5)
        voices.start(v, 4, false, 0, 0)
      }
      expect(voices.getTrackedMapSizes()).toEqual({
        voices: 0,
        lastGains: 0,
        pendingTokens: 0,
        voiceReverbMix: 0,
        voiceOcclusion: 0,
      })

      // Async loadBuffer rejection MUST clean up lastGains, pendingTokens, voiceReverbMix, voiceOcclusion!
      const rejectVoices = new WebAudioSoundVoices(
        () => ({ ctx: ctx as unknown as AudioContext, node: master as unknown as GainNode }),
        () => undefined,
        () => Promise.reject(new Error('decode failed')),
      )
      for (let v = 1; v <= 10; v += 1) {
        rejectVoices.setReverbMix(v, 1)
        rejectVoices.setOcclusion(v, 0.5)
        rejectVoices.start(v, 4, false, 0, 0)
        rejectVoices.setGains(v, 0.5, 0.5)
      }
      await flushAsync()
      expect(rejectVoices.getTrackedMapSizes()).toEqual({
        voices: 0,
        lastGains: 0,
        pendingTokens: 0,
        voiceReverbMix: 0,
        voiceOcclusion: 0,
      })
    } finally {
      uninstall()
    }
  })

  it('CLI-S4-D2CLIENT-0x6FB38A70-01 & CLI-S4-D2CLIENT-0x6FB38DD0-01: OnlineSession LOS tests COLLIDE_VISIBLE (0x0002) over full ray > 64 subtiles, and SoundUpdate ramps occlusion only when row.tracking', () => {
    const thunderRow = SOUNDS_113C[202]!
    expect(thunderRow.groupBase).toBe(0xca)
    expect(computeSoundOcclusion113c(thunderRow, null, true, false)).toBe(0.5)
    expect(computeSoundOcclusion113c(thunderRow, null, false, false)).toBe(0)

    const falloff4Row = SOUNDS_113C.find((r) => r && r.falloff === 4)!
    expect(computeSoundOcclusion113c(falloff4Row, { unitType: 'monster', id: 1 }, true, true)).toBe(0)

    // OnlineSession LOS callback checks COLLIDE_VISIBLE (`0x0002`), NOT missile barrier (`0x0804`),
    // and traces full rays beyond 64 subtiles (e.g. player at x=5, wall at x=80, monster at x=90)!
    const w = 100
    const h = 20
    const collision = new Uint16Array(w * h)
    collision[5 * w + 40] = 0x0804 // missile barrier + door ONLY (no COLLIDE_VISIBLE 0x0002)
    collision[5 * w + 80] = 0x0002 // COLLIDE_VISIBLE wall at distance 75 (> 64!)
    const fakeLevelView = {
      areaId: 2,
      subOriginX: 0,
      subOriginY: 0,
      subWidth: w,
      subHeight: h,
      collision,
    }
    const losSession = new OnlineSession()
    ;(losSession as unknown as { levelView: unknown }).levelView = fakeLevelView
    losSession.world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    losSession.world.apply({ type: 'AssignPlayer', unitId: 1, classId: 0, name: 'Ama', x: 5, y: 5 })
    const losRecords = losSession.audioRuntime.records
    // Monster at (60, 5): crosses x=40 (0x0804 only, NO 0x0002) -> MUST NOT occlude (0)
    const hGrate = losRecords.play(39, { unit: { unitType: 'monster', id: 10, x: 60, y: 5 } })
    expect(losRecords.record(hGrate)?.occlusion).toBe(0)
    // Monster at (90, 5): crosses x=80 (0x0002 at dist 75 > 64) -> MUST occlude (0.5)!
    const hWall = losRecords.play(39, { unit: { unitType: 'monster', id: 11, x: 90, y: 5 } })
    expect(losRecords.record(hWall)?.occlusion).toBe(0.5)

    // R3-B2: Non-finite coords (Infinity) and cross-map unpositioned (0,0) coords MUST NOT hang or burn 15k lookups!
    let losMaskCalls = 0
    const origMaskCheck = losSession.world.isSubTileCollisionMaskBlocked.bind(losSession.world)
    vi.spyOn(losSession.world, 'isSubTileCollisionMaskBlocked').mockImplementation((sx, sy, m) => {
      losMaskCalls += 1
      return origMaskCheck(sx, sy, m)
    })
    const losCb = (losRecords as unknown as {
      isLosBlockedOf?: (u: { unitType?: string; id?: number; x?: number; y?: number }) => boolean
    }).isLosBlockedOf!
    expect(typeof losCb).toBe('function')
    expect(losCb({ unitType: 'monster', id: 12, x: Infinity, y: 0 })).toBe(false)
    expect(losMaskCalls).toBe(0)
    expect(losCb({ unitType: 'monster', id: 13, x: 15000, y: 15000 })).toBe(false)
    expect(losMaskCalls).toBe(0)

    // R3-I1: isWorldSubTileCollisionMaskBlocked checks activeView when in-bounds and falls through to
    // neighbor LevelView when out-of-bounds of activeView!
    const activeCol = new Uint16Array(50 * 50)
    activeCol[25 * 50 + 25] = 0x0002
    const neighborCol = new Uint16Array(50 * 50)
    neighborCol[25 * 50 + 10] = 0x0002 // world (60, 25) in neighbor origin (50, 0)
    const activeView = { areaId: 1, subOriginX: 0, subOriginY: 0, subWidth: 50, subHeight: 50, collision: activeCol }
    const neighborView = { areaId: 2, subOriginX: 50, subOriginY: 0, subWidth: 50, subHeight: 50, collision: neighborCol }
    let neighborLookups = 0
    const navHost = {
      levelView: undefined,
      resolveCollisionLevelView: () => activeView,
      getCandidateAreaIds: () => [1, 2],
      mapService: {
        findAllLevelViewsAtWorldSubTile: (sx: number, sy: number) => {
          neighborLookups += 1
          return sx >= 50 && sx < 100 && sy >= 0 && sy < 50 ? [neighborView] : [activeView, neighborView]
        },
      },
    }
    expect(isWorldSubTileCollisionMaskBlocked(navHost as never, 60, 25, 0x0002)).toBe(true)
    expect(neighborLookups).toBeGreaterThan(0)
    expect(isWorldSubTileCollisionMaskBlocked(navHost as never, 61, 25, 0x0002)).toBe(false)
    // In-bounds wall in activeView (25,25) stays blocked (overlapping neighbor cannot falsely unblock it)
    expect(isWorldSubTileCollisionMaskBlocked(navHost as never, 25, 25, 0x0002)).toBe(true)

    // Tracking ramp (`0x6FB38F7B`): tracking=true row (39) ramps ±0.05/tick; tracking=false row does NOT ramp!
    let blocked = true
    const records = SoundRecords113c.fromSounds113c({
      rng: new D2Rng(11),
      listenerPos: () => ({ x: 5000, y: 5000 }),
      isLineOfSightBlocked: () => blocked,
      sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 66150, channels: 1 }),
    })
    const unit = { unitType: 'monster' as const, id: 77, x: 5002, y: 5002 }
    expect(SOUNDS_113C[39]!.tracking).toBe(true)
    const hTrack = records.play(39, { unit })
    expect(records.record(hTrack)?.occlusion).toBe(0.5)
    const nonTrackRow = SOUNDS_113C.find((r) => r && !r.tracking && r.falloff !== 4 && r.volume > 0 && !r.stream && r.id > 10)!
    const hNoTrack = records.play(nonTrackRow.id, { unit })
    expect(records.record(hNoTrack)?.occlusion).toBe(0.5)

    blocked = false
    records.update()
    expect(records.record(hTrack)!.occlusion).toBeCloseTo(0.45, 5)
    expect(records.record(hNoTrack)!.occlusion).toBeCloseTo(0.5, 5) // tracking=false stays unchanged
    records.endTick()
    for (let i = 0; i < 9; i += 1) {
      records.update()
      records.endTick()
    }
    expect(records.record(hTrack)!.occlusion).toBeCloseTo(0.0, 5)
  })

  it('CLI-S4-D2CLIENT-0x6FB38BA0-01: SkillSoundController113c prefers listener-relative (x, y) over raw absolute (worldX, worldY) so real-map missile/skill sounds are never culled', () => {
    const records = SoundRecords113c.fromSounds113c({
      rng: new D2Rng(13),
      listenerPos: () => ({ x: 5000, y: 5000 }),
    })
    const ctrl = createSkillSoundController113c({ records })

    const h = ctrl.onMissileSpawn({
      entityId: 999,
      missileId: 13,
      worldX: 5005,
      worldY: 5005,
      x: 32,
      y: 16,
    })
    expect(h).toBeGreaterThan(0)
    const rec = records.record(h)!
    expect(rec.x).toBe(32)
    expect(rec.y).toBe(16)
    expect(rec.dist2).toBe(32 * 32 + 16 * 16)

    expect(ctrl.onMissileTick({ entityId: 999, worldX: 5010, worldY: 5010, x: 48, y: 24 })).toBe(true)
    const moved = records.record(h)!
    expect(moved.x).toBe(48)
    expect(moved.y).toBe(24)
    expect(moved.dist2).toBe(48 * 48 + 24 * 24)
  })

  it('CLI-S4-D2CLIENT-0x6FB38DD0-02: SoundUpdate gates musicRange (4657..4684) records on musicVolume > 0 while keeping SFX active', () => {
    let musicVol = 50
    const records = SoundRecords113c.fromSounds113c({
      rng: new D2Rng(15),
      master: () => 100,
      musicVolume: () => musicVol,
      sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 220500, channels: 2 }),
    })
    const hBgm = records.play(4673, { local: true })
    const hSfx = records.play(4, { local: true })
    records.update()
    expect(records.record(hBgm)?.state).toBe(1)
    expect(records.record(hSfx)?.state).toBe(1)

    musicVol = 0
    records.endTick()
    records.update()
    expect(records.record(hBgm)?.channel).toBe(-1)
    expect(records.record(hSfx)?.state).toBe(1)
  })

  it('CLI-S4-D2SOUND-0x6F9B9B30-01: persists & wires all 6 D2sound #10042 sound options with exact 1.13c defaults', () => {
    const defaults = createDefaultClientSettings()
    for (const obj of [defaults, DEFAULT_CLIENT_SETTINGS]) {
      expect(obj.soundMode).toBe(0)
      expect(obj.masterVolume).toBe(1.0)
      expect(obj.musicVolume).toBe(0.5)
      expect(obj.positionalBias).toBe(50)
      expect(obj.npcSpeech).toBe('audioAndText')
      expect(obj.optionsMusic).toBe(true)
    }

    const custom = sanitizeClientSettings({
      ...defaults,
      soundMode: 2,
      masterVolume: 0.75,
      musicVolume: 0.25,
      positionalBias: 80,
      npcSpeech: 'textOnly',
      optionsMusic: false,
    })
    const parsed = parseClientSettingsJson(JSON.stringify(custom))
    expect(parsed.soundMode).toBe(2)
    expect(parsed.masterVolume).toBe(0.75)
    expect(parsed.musicVolume).toBe(0.25)
    expect(parsed.positionalBias).toBe(80)
    expect(parsed.npcSpeech).toBe('textOnly')
    expect(parsed.optionsMusic).toBe(false)

    const mem = new Map<string, string>()
    const store = createSettingsStore({
      storage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v) },
      syncGlobalLang: false,
    })
    const changedKeys: string[][] = []
    store.subscribe((_n, _p, keys) => changedKeys.push([...keys]))
    store.set({ musicVolume: 0.3 })
    store.set({ soundMode: 2 })
    store.set({ positionalBias: 20 })
    store.set({ npcSpeech: 'textOnly' })
    store.set({ optionsMusic: false })
    expect(changedKeys).toEqual([
      ['musicVolume'],
      ['soundMode'],
      ['positionalBias'],
      ['npcSpeech'],
      ['optionsMusic'],
    ])

    const rt = new AudioRuntime113c({
      rng: new D2Rng(21),
      listenerPos: () => ({ x: 0, y: 0 }),
      settings: {
        masterVolume: () => store.get().masterVolume,
        muted: () => store.get().audioMuted,
        musicVolume: () => store.get().musicVolume ?? 0.5,
        soundMode: () => store.get().soundMode ?? 0,
        positionalBias: () => store.get().positionalBias ?? 50,
        npcSpeech: () => store.get().npcSpeech ?? 'audioAndText',
        optionsMusic: () => store.get().optionsMusic ?? true,
      },
    })
    rt.applySettings()
    expect(rt.getSoundMode()).toBe(2)
    expect(rt.playOptionsMusic()).toBe(false)
    expect(rt.playTitleMusic()).toBe(false)
    // npcSpeech='textOnly' blocks NPC dialog speech (`npcDialog: true`), while boss taunt (`Solo=1`, non-dialog) still plays!
    expect(rt.playSpeech(3499, { npcDialog: true })).toBe(false)
    expect(rt.playSpeech(4650)).toBe(true)

    // npcSpeech='audioOnly' suppresses NPC dialog text box rendering (`0x6FB2BBF3`) while audio plays
    const hud = new HudManager(null)
    hud.worldPanels.escapeMenuFallbackSettings.npcSpeech = 'audioOnly'
    ;(hud.worldPanels as { npcSpeech: unknown }).npcSpeech = {
      npcId: 10,
      title: 'Akara',
      npcName: 'Akara',
      text: 'Greetings!',
      lines: ['Greetings!'],
      topic: 'intro',
      scrollY: 0,
      maxScrollY: 0,
      autoScroll: false,
      scrollRate: 1,
    }
    const drawnTexts: string[] = []
    hud.worldPanels.render(
      {
        fillStyle: '',
        strokeStyle: '',
        fillRect() {},
        strokeRect() {},
        fillText(t: string) {
          drawnTexts.push(t)
        },
      } as never,
      {} as never,
    )
    expect(drawnTexts).not.toContain('Greetings!')
  })
})
