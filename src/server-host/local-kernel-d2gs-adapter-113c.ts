/**
 * @file src/server-host/local-kernel-d2gs-adapter-113c.ts
 * `[K5]` Single-Player `d2kern-113c` runtime `GameServerAdapter` (`LocalKernelD2gsAdapter113c`).
 *
 * Bridges the live Single-Player client (`OnlineSession` / `play.html`) directly to `src/server/`
 * through `D2gsKernelBridge113c` + a real `D2gsSession` + `D2gsAdapter` over an in-memory `ByteStream`
 * (`MemoryStream` pair) using 1.13c `[0xAF, 0x01]` + `Fog.#10223` Huffman wire framing.
 *
 * Strictly isomorphic & deterministic:
 * - Zero DOM globals, zero Node built-ins, zero `Math.random()` or wall-clock calls.
 * - Imports `src/netproto/index.ts` and `src/server/**` one-way (leaving `src/server/**` 100% pure).
 */

import { hasLoadedU32_113c } from '../server/common/fog-linker-113c.ts'
import { DATATBLS_CheckMonStats2FlagInline113c } from '../server/common/inline-helpers.ts'
import {
  SKILLS_GetLeftSkillFromSkillList113c,
  SKILLS_GetSkillById113c,
  SKILLS_GetSkillIdFromSkill113c,
  SKILLS_GetSkillLevel113c,
} from '../server/common/skills.ts'
import { STATLIST_GetUnitBaseStat113c } from '../server/common/statlist.ts'
import { D2SkillListStrc, D2UnitStrc } from '../server/mem/layout.generated.ts'
import {
  getCharStatsBaseFromBin113c,
  type CharClassCode113c,
} from '../server/tables/monster-datatbls-113c.ts'
import { isWaypointObjectClassIdInMem113c } from '../server/tables/phase2d-datatbls-113c.ts'
import {
  TypedEmitter,
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  getDefault113cItemDataTables,
  readD2sSave113c,
  writeD2sSave113c,
  type ByteStream,
  type CharClassId,
  type ClientCommand,
  type CloseReason,
  type D2gsAdapter,
  type D2gsSession,
  type D2sCharacterData,
  type GameServerAdapter,
  type GameServerStats,
  type ItemData,
  type ItemDataTables,
  type LocalAreaBootstrap,
  type LocalAreaBootstrapResolver,
  type LocalAreaLevelSource,
  type LocalDrlgBundleData,
  type MemoryStream,
  type ServerEvent,
  type PacketTap,
} from '../netproto/index.ts'
import {
  D2GS_KERNEL_FRAME_MS_113C,
  D2gsKernelBridge113c,
  SERVER_ONLY_NPC_SPAWNER_OBJECT_IDS_113C,
  WAYPOINT_AREA_IDS_113C,
  areaIdToActIdx113c,
  requireClassSkillBase113c,
  requireTownAreaForAct113c,
  requireValidCharClassId113c,
  requireValidDifficulty113c,
  type D2gsBridgeClientHandle113c,
} from './d2gs-kernel-bridge-113c.ts'
import type { D2gsRealmHost113c } from './realm-join-113c.ts'

const MAX_KERNEL_CATCHUP_FRAMES = 5
const FIXED_ONE_113C = 256

const CLASS_CODE_TO_ID_113C: Readonly<Record<string, CharClassId>> = {
  ama: 0,
  amazon: 0,
  sor: 1,
  sorceress: 1,
  nec: 2,
  necromancer: 2,
  pal: 3,
  paladin: 3,
  bar: 4,
  barbarian: 4,
  dru: 5,
  druid: 5,
  ass: 6,
  asn: 6,
  assassin: 6,
}

function resolveCharClassId113c(
  raw: CharClassId | CharClassCode113c | number | string | undefined,
): CharClassId {
  if (raw === undefined) return 0
  if (typeof raw === 'number') {
    return requireValidCharClassId113c(raw)
  }
  const trimmed = raw.trim().toLowerCase()
  const mapped = CLASS_CODE_TO_ID_113C[trimmed]
  if (mapped !== undefined) return mapped
  if (/^[0-6]$/.test(trimmed)) {
    return Number(trimmed) as CharClassId
  }
  throw new RangeError(`Invalid 1.13c character class specifier: "${raw}"`)
}

function isWaypointUnlockedInRawD2s(
  waypointsRaw: Uint8Array | undefined,
  difficulty: 0 | 1 | 2,
  areaId: number,
): boolean {
  const wpIdx = WAYPOINT_AREA_IDS_113C.indexOf(areaId)
  if (wpIdx < 0) return false
  if (waypointsRaw === undefined || waypointsRaw.byteLength < 80) {
    return wpIdx === 0
  }
  const byteIdx = 8 + difficulty * 24 + 2 + (wpIdx >> 3)
  const bitMask = 1 << (wpIdx & 7)
  return byteIdx < waypointsRaw.byteLength && (waypointsRaw[byteIdx]! & bitMask) !== 0
}

/**
 * Structural sink for the `#2037` Single-Player play recorder. Declared here (instead of importing
 * the recorder module) so the adapter keeps a bridge-only import graph. Implementations must be
 * passive: they may only copy what they are handed.
 */
export interface LocalKernelPlayRecorderSink113c extends PacketTap {
  begin(init: {
    readonly charName: string
    readonly charClass: number
    readonly difficulty: 0 | 1 | 2
    readonly mapSeed: number
    readonly playersX: number
    readonly areaId: number
    readonly d2s: Uint8Array
  }): void
  markHandshakeComplete(): void
  recordC2s(frame: number, queue: 0 | 1, packetBytes: Uint8Array, paused: boolean): void
}

export interface LocalKernelD2gsAdapterOptions113c {
  readonly charName?: string | undefined
  readonly playerName?: string | undefined
  readonly name?: string | undefined
  readonly classId?: CharClassId | CharClassCode113c | number | string | undefined
  readonly charClass?: CharClassId | CharClassCode113c | number | string | undefined
  readonly level?: number | undefined
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly gameType?: 0 | 1 | 2 | 3 | undefined
  /** Closed-realm host, forwarded to `D2gsKernelBridge113c` (`realmHost`); implies `gameType: 0`. */
  readonly realmHost?: D2gsRealmHost113c | undefined
  readonly mapSeed?: number | undefined
  readonly seed?: number | undefined
  readonly areaId?: number | undefined
  readonly x?: number | undefined
  readonly y?: number | undefined
  readonly playersX?: number | undefined
  readonly onPlayersXChange?: ((playersX: number) => void) | undefined
  readonly allowPause?: boolean | undefined
  readonly d2s?: Uint8Array | undefined
  readonly d2sBytes?: Uint8Array | undefined
  readonly onAutoSave?: ((d2sBytes: Uint8Array) => void) | undefined
  readonly areaLevelSource?: LocalAreaLevelSource | undefined
  readonly resolveAreaBootstrap?: LocalAreaBootstrapResolver | undefined
  readonly requestAreaBootstrapAsync?:
    | ((req: Parameters<LocalAreaBootstrapResolver>[0]) => boolean)
    | undefined
  readonly drlgBundleData?: LocalDrlgBundleData | undefined
  readonly tables?: ItemDataTables | undefined
  /**
   * Retain S2C packets in `bridge.uncompressedOutbox` / `bridge.wireOutbox` until drained
   * (`default false` to avoid unbounded memory growth in live Single-Player sessions).
   */
  readonly captureOutboxes?: boolean | undefined
  /**
   * Override loopback wire framing (`default 'compressed'` when `playRecorder` is attached so
   * `.d2cap` recordings stay wire-identical to 1.13c, otherwise `'uncompressed'`).
   */
  readonly wireFormat?: 'compressed' | 'uncompressed' | undefined
  /**
   * Optional `#2037` play recorder. When provided, the whole game is passively recorded from
   * frame `0` (initial `.d2s`, boot parameters, frame-stamped C2S, bidirectional `.d2cap`).
   * Omitted by default: no recording and no recording overhead.
   */
  readonly playRecorder?: LocalKernelPlayRecorderSink113c | undefined
}

interface KernelBridgeInitCallbacks113c {
  readonly onAreaChange: (nextAct: 0 | 1 | 2 | 3 | 4) => void
  readonly onPlayersXChange: (nextPlayersX: number) => void
  readonly isPaused: () => boolean
}

interface KernelBridgeInitState113c {
  readonly bridge: D2gsKernelBridge113c
  readonly baseD2sParsed: D2sCharacterData | null
  readonly rawD2s: Uint8Array | undefined
  readonly charName: string
  readonly charClass: CharClassId
  readonly difficulty: 0 | 1 | 2
  readonly mapSeed: number
  readonly activeAct: 0 | 1 | 2 | 3 | 4
  readonly targetAreaId: number
  readonly initialPlayersX: number
  readonly allowPause: boolean
  readonly wireFormat: 'compressed' | 'uncompressed'
  readonly playRecorder: LocalKernelPlayRecorderSink113c | null
  readonly resolver: LocalAreaBootstrapResolver | undefined
}

function initKernelBridgeState113c(
  options: LocalKernelD2gsAdapterOptions113c,
  callbacks: KernelBridgeInitCallbacks113c,
): KernelBridgeInitState113c {
  const rawD2s = options.d2s !== undefined ? options.d2s : options.d2sBytes
  const parsedD2s = rawD2s !== undefined ? readD2sSave113c(rawD2s) : null
  const allowPause = options.allowPause !== false
  const playRecorder = options.playRecorder !== undefined ? options.playRecorder : null

  const charName =
    options.charName !== undefined
      ? options.charName
      : options.playerName !== undefined
        ? options.playerName
        : options.name !== undefined
          ? options.name
          : parsedD2s !== null
            ? parsedD2s.name
            : 'Hero'

  const rawClass =
    options.classId !== undefined
      ? options.classId
      : options.charClass !== undefined
        ? options.charClass
        : parsedD2s !== null
          ? parsedD2s.charClass
          : 0
  const charClass = resolveCharClassId113c(rawClass)

  const difficulty: 0 | 1 | 2 = requireValidDifficulty113c(
    options.difficulty !== undefined
      ? options.difficulty
      : parsedD2s !== null
        ? parsedD2s.activeDifficulty
        : 0,
  )

  const rawSeed =
    options.mapSeed !== undefined
      ? options.mapSeed
      : options.seed !== undefined
        ? options.seed
        : parsedD2s !== null && parsedD2s.mapSeed !== 0
          ? parsedD2s.mapSeed
          : 0x12345678
  const mapSeed = (rawSeed >>> 0) || 1

  const initialPlayersX =
    options.playersX !== undefined
      ? Math.max(1, Math.min(8, Math.floor(Number(options.playersX) || 1)))
      : 1

  const defaultAct = parsedD2s !== null ? parsedD2s.activeAct : 0
  const defaultTownArea = requireTownAreaForAct113c(defaultAct)
  const targetAreaId = options.areaId !== undefined ? options.areaId : defaultTownArea
  const actIdx = areaIdToActIdx113c(targetAreaId)

  if (options.resolveAreaBootstrap === undefined && options.areaLevelSource !== undefined) {
    throw new Error('Kernel D2GS adapter requires resolveAreaBootstrap when areaLevelSource is provided')
  }
  const resolver = options.resolveAreaBootstrap

  const rawBootstrap =
    resolver !== undefined
      ? resolver({
          act: actIdx + 1,
          areaId: targetAreaId,
          mapSeed,
          difficulty,
        })
      : null
  const bootstrap: LocalAreaBootstrap | null =
    rawBootstrap !== undefined && rawBootstrap !== null ? rawBootstrap : null

  const roomSubW =
    bootstrap !== null && bootstrap.subWidth !== undefined && bootstrap.subWidth > 0
      ? bootstrap.subWidth
      : 80
  const roomSubH =
    bootstrap !== null && bootstrap.subHeight !== undefined && bootstrap.subHeight > 0
      ? bootstrap.subHeight
      : 80
  const defaultOriginX =
    options.x !== undefined ? Math.max(0, options.x - (roomSubW >> 1)) : 5000
  const defaultOriginY =
    options.y !== undefined ? Math.max(0, options.y - (roomSubH >> 1)) : 5000
  const roomSubX =
    bootstrap !== null
      ? bootstrap.originX !== undefined
        ? bootstrap.originX
        : Math.max(0, bootstrap.spawnX - (roomSubW >> 1))
      : defaultOriginX
  const roomSubY =
    bootstrap !== null
      ? bootstrap.originY !== undefined
        ? bootstrap.originY
        : Math.max(0, bootstrap.spawnY - (roomSubH >> 1))
      : defaultOriginY
  const spawnX =
    options.x !== undefined
      ? options.x
      : bootstrap !== null
        ? bootstrap.spawnX
        : roomSubX + (roomSubW >> 1)
  const spawnY =
    options.y !== undefined
      ? options.y
      : bootstrap !== null
        ? bootstrap.spawnY
        : roomSubY + (roomSubH >> 1)

  const collisionMaskAt =
    bootstrap !== null
      ? (sx: number, sy: number): number => {
          const lx = (sx | 0) - roomSubX
          const ly = (sy | 0) - roomSubY
          if (lx < 0 || ly < 0 || lx >= roomSubW || ly >= roomSubH) {
            return 0x0001
          }
          if (
            bootstrap.collision !== undefined &&
            bootstrap.originX !== undefined &&
            bootstrap.originY !== undefined
          ) {
            return bootstrap.collision[ly * roomSubW + lx]! & 0xffff
          }
          return bootstrap.isWalkable(targetAreaId, sx, sy) ? 0x0000 : 0x0001
        }
      : undefined

  const statusFlags = parsedD2s !== null ? parsedD2s.statusFlags : 0x20
  const isExpansion = (statusFlags & 0x20) !== 0
  const isHardcore = (statusFlags & 0x04) !== 0
  const isLadder = (statusFlags & 0x40) !== 0

  let initialPlayerStats: Record<number, number> | undefined
  if (parsedD2s !== null) {
    const a = parsedD2s.attributes
    initialPlayerStats = {
      0: a.strength,
      1: a.energy,
      2: a.dexterity,
      3: a.vitality,
      4: a.statPts,
      5: a.skillPts,
      6: a.hitpointsFixed,
      7: a.maxHpFixed,
      8: a.manaFixed,
      9: a.maxManaFixed,
      10: a.staminaFixed,
      11: a.maxStaminaFixed,
      12: options.level !== undefined ? options.level : a.level,
      13: a.experience,
      14: a.gold,
      15: a.goldBank,
    }
  } else if (options.level !== undefined) {
    initialPlayerStats = { 12: options.level }
  }

  const leftSkill =
    parsedD2s !== null && parsedD2s.leftSkill !== undefined ? parsedD2s.leftSkill : 0
  const rightSkill =
    parsedD2s !== null && parsedD2s.rightSkill !== undefined ? parsedD2s.rightSkill : 0

  let initialSkillLevels: Record<number, number> | undefined
  if (parsedD2s !== null) {
    const classBase = requireClassSkillBase113c(charClass)
    initialSkillLevels = {}
    const count = Math.min(30, parsedD2s.skillLevels.length)
    for (let i = 0; i < count; i++) {
      initialSkillLevels[classBase + i] = parsedD2s.skillLevels[i]!
    }
  }

  const drlgBundleData =
    options.drlgBundleData !== undefined ? options.drlgBundleData : bootstrap?.drlgBundleData
  const passExplicitSpawn =
    drlgBundleData === undefined || options.x !== undefined || options.y !== undefined
  const captureOutboxes = options.captureOutboxes === true
  const wireFormat =
    options.wireFormat !== undefined
      ? options.wireFormat
      : playRecorder !== null
        ? 'compressed'
        : 'uncompressed'

  const bridge = new D2gsKernelBridge113c({
    captureOutboxes,
    initSeed: mapSeed,
    objectSeed: ((mapSeed ^ 0x9e3779b9) >>> 0) || 1,
    difficulty,
    ...(options.gameType !== undefined ? { gameType: options.gameType } : {}),
    ...(options.realmHost !== undefined ? { realmHost: options.realmHost } : {}),
    expansion: isExpansion,
    hardcore: isHardcore,
    ladder: isLadder,
    initialStatusFlags: statusFlags,
    initialProgression: parsedD2s !== null ? parsedD2s.progression : 0,
    act: actIdx,
    areaId: targetAreaId,
    roomSubtileX: roomSubX,
    roomSubtileY: roomSubY,
    roomSubtileWidth: roomSubW,
    roomSubtileHeight: roomSubH,
    ...(passExplicitSpawn ? { spawnX, spawnY } : {}),
    collisionMaskAt,
    ...(drlgBundleData !== undefined ? { drlgBundleData } : {}),
    ...(bootstrap !== null ? { extraRevealedRooms: bootstrap.rooms } : {}),
    ...(initialPlayerStats !== undefined ? { initialPlayerStats } : {}),
    ...(initialSkillLevels !== undefined ? { initialSkillLevels } : {}),
    ...(parsedD2s !== null ? { initialHotkeys: parsedD2s.hotkeys } : {}),
    ...(parsedD2s !== null ? { initialItems: parsedD2s.items } : {}),
    ...(parsedD2s !== null && parsedD2s.corpseItems.length > 0
      ? {
          initialCorpseItems: parsedD2s.corpseItems,
          ...(parsedD2s.corpseX !== undefined ? { initialCorpseX: parsedD2s.corpseX } : {}),
          ...(parsedD2s.corpseY !== undefined ? { initialCorpseY: parsedD2s.corpseY } : {}),
        }
      : {}),
    ...(parsedD2s !== null
      ? {
          initialMerc: {
            flags:
              rawD2s !== undefined && rawD2s.byteLength >= 0xbf
                ? new DataView(rawD2s.buffer, rawD2s.byteOffset, rawD2s.byteLength).getUint32(
                    0xaf,
                    true,
                  ) >>> 0
                : (((parsedD2s.merc.flags & 0xffff) << 16) >>> 0),
            dead: parsedD2s.merc.dead,
            seed: parsedD2s.merc.seed,
            nameId: parsedD2s.merc.nameId,
            typeId: parsedD2s.merc.typeId,
            experience: parsedD2s.merc.experience,
          },
          ...(parsedD2s.mercItems.length > 0 ? { initialMercItems: parsedD2s.mercItems } : {}),
        }
      : {}),
    ...(parsedD2s !== null && parsedD2s.ironGolem !== null
      ? { initialIronGolem: parsedD2s.ironGolem }
      : {}),
    ...(parsedD2s !== null && parsedD2s.questsRaw !== undefined
      ? { initialQuestData: parsedD2s.questsRaw }
      : {}),
    ...(parsedD2s !== null && parsedD2s.waypointsRaw !== undefined
      ? { initialWaypointData: parsedD2s.waypointsRaw }
      : {}),
    ...(parsedD2s !== null && parsedD2s.npcIntro.byteLength === 52
      ? { initialNpcIntroData: parsedD2s.npcIntro }
      : {}),
    ...(resolver !== undefined ? { resolveAreaBootstrap: resolver } : {}),
    ...(options.requestAreaBootstrapAsync !== undefined
      ? { requestAreaBootstrapAsync: options.requestAreaBootstrapAsync }
      : {}),
    onAreaChange: (_nextAreaId, nextAct) => {
      callbacks.onAreaChange(nextAct)
    },
    initialPlayersX,
    onPlayersXChange: (next) => {
      callbacks.onPlayersXChange(next)
    },
    initialLeftSkill: leftSkill,
    initialRightSkill: rightSkill,
    ...(parsedD2s !== null
      ? {
          initialWeaponSet: parsedD2s.activeWeapon === 1 ? (1 as const) : (0 as const),
          initialAltLeftSkill: parsedD2s.altLeftSkill ?? 0,
          initialAltRightSkill: parsedD2s.altRightSkill ?? 0,
        }
      : {}),
    tables: options.tables !== undefined ? options.tables : getDefault113cItemDataTables(),
    ...(playRecorder !== null
      ? {
          onC2sPacket: (frame: number, queue: 0 | 1, packetBytes: Uint8Array) => {
            playRecorder.recordC2s(frame, queue, packetBytes, callbacks.isPaused())
          },
        }
      : {}),
  })

  // Populate DRLG preset NPCs/monsters & town objects into SparseMemory113c prior to client handshake
  // ONLY in single-room sandbox mode; when full kernel DRLG is active, `GAME_UpdateActRooms113c`
  // populates all preset NPCs, objects, and random monsters natively from DS1/DT1 bundles.
  if (bootstrap !== null && !bridge.hasFullDrlg) {
    for (let i = 0; i < bootstrap.monsters.length; i++) {
      const mon = bootstrap.monsters[i]!
      if (DATATBLS_CheckMonStats2FlagInline113c(bridge.m, mon.classId, 13) !== 0) continue
      bridge.createKernelMonsterInRoom({
        classId: mon.classId,
        x: mon.x,
        y: mon.y,
        animMode: 1,
      })
    }
    const isInitialWpUnlocked = isWaypointUnlockedInRawD2s(
      parsedD2s?.waypointsRaw,
      difficulty,
      targetAreaId,
    )
    for (let i = 0; i < bootstrap.objects.length; i++) {
      const obj = bootstrap.objects[i]!
      if (SERVER_ONLY_NPC_SPAWNER_OBJECT_IDS_113C.has(obj.classId)) continue
      const isWp =
        obj.isWaypoint === true || isWaypointObjectClassIdInMem113c(bridge.m, obj.classId)
      const mode = isWp
        ? isInitialWpUnlocked
          ? 2
          : 0
        : obj.mode !== undefined
          ? obj.mode
          : 0
      bridge.spawnObjectInRoom({
        classId: obj.classId,
        x: obj.x,
        y: obj.y,
        mode,
      })
    }
  }

  return {
    bridge,
    baseD2sParsed: parsedD2s,
    rawD2s,
    charName,
    charClass,
    difficulty,
    mapSeed,
    activeAct: actIdx,
    targetAreaId,
    initialPlayersX,
    allowPause,
    wireFormat,
    playRecorder,
    resolver,
  }
}

interface KernelD2sExportContext113c {
  readonly bridge: D2gsKernelBridge113c
  readonly handle: D2gsBridgeClientHandle113c
  readonly baseD2sParsed: D2sCharacterData | null
  readonly charName: string
  readonly charClass: CharClassId
  readonly difficulty: 0 | 1 | 2
  readonly mapSeed: number
  readonly closed: boolean
  readonly savedD2sBytes: Uint8Array | undefined
}

function serializeKernelPlayerD2s113c(ctx: KernelD2sExportContext113c): {
  readonly bytes: Uint8Array
  readonly liveAct?: 0 | 1 | 2 | 3 | 4 | undefined
} {
  if (ctx.savedD2sBytes !== undefined && ctx.closed) {
    return { bytes: ctx.savedD2sBytes }
  }
  const rawPlayer = ctx.handle.getPlayerPtr()
  const pClient = ctx.handle.pClient >>> 0
  const pGame = ctx.bridge.pGame >>> 0
  const m = ctx.bridge.m
  // Guard against post-disconnect export (e.g. Hardcore `C2S 0x41` permadeath disconnect via
  // `CLIENTS_RemoveClientFromGameAndFree_6FC6B7F0_113c` unlinks `pClient` from `pGame+0x88`
  // and frees `pPlayer` after saving at `0x6FC6B835..0x6FC6B847`).
  const clientLinked = pClient === 0 || pGame === 0 || ctx.bridge.isClientLinkedInGame(pClient)
  const pPlayer =
    clientLinked &&
    rawPlayer !== 0 &&
    hasLoadedU32_113c(m, rawPlayer) &&
    (m.u32(rawPlayer) >>> 0) === 0
      ? rawPlayer
      : 0
  if (ctx.savedD2sBytes !== undefined && pPlayer === 0) {
    return { bytes: ctx.savedD2sBytes }
  }
  const fallbackBase = getCharStatsBaseFromBin113c(ctx.charClass)

  const readStat = (statId: number, fallback: number): number =>
    pPlayer !== 0 ? STATLIST_GetUnitBaseStat113c(m, pPlayer, statId, 0) | 0 : fallback

  const base = ctx.baseD2sParsed
  const baseAttr = base !== null ? base.attributes : null

  let liveLeftSkill = base !== null && base.leftSkill !== undefined ? base.leftSkill : 0
  let liveRightSkill = base !== null && base.rightSkill !== undefined ? base.rightSkill : 0
  if (pPlayer !== 0) {
    const pSkillsList = m.get(pPlayer, D2UnitStrc.pSkills) >>> 0
    if (pSkillsList !== 0) {
      const pLeft = SKILLS_GetLeftSkillFromSkillList113c(m, pSkillsList) >>> 0
      if (pLeft !== 0) {
        const skId = SKILLS_GetSkillIdFromSkill113c(m, pLeft, 0, 0) | 0
        if (skId >= 0) liveLeftSkill = skId
      }
      const pRight = m.get(pSkillsList, D2SkillListStrc.pRightSkill) >>> 0
      if (pRight !== 0) {
        const skId = SKILLS_GetSkillIdFromSkill113c(m, pRight, 0, 0) | 0
        if (skId >= 0) liveRightSkill = skId
      }
    }
  }

  const classSkillBase = requireClassSkillBase113c(ctx.charClass)
  const liveSkills = new Uint8Array(30)
  for (let i = 0; i < 30; i++) {
    if (pPlayer !== 0) {
      const pSk = SKILLS_GetSkillById113c(m, pPlayer, classSkillBase + i, -1) >>> 0
      liveSkills[i] =
        pSk !== 0
          ? Math.max(0, Math.min(255, SKILLS_GetSkillLevel113c(m, pPlayer, pSk, 0) | 0))
          : 0
    } else if (base !== null && i < base.skillLevels.length) {
      liveSkills[i] = base.skillLevels[i]!
    }
  }

  const liveHotkeys: number[] = []
  for (let slot = 0; slot < 16; slot++) {
    if (pClient !== 0) {
      const slotAddr = (pClient + slot * 8) >>> 0
      const wSkillId = m.u16((slotAddr + 0x3dc) >>> 0) & 0xffff
      const bLeft = m.u8((slotAddr + 0x3de) >>> 0) & 0x01
      liveHotkeys.push(
        wSkillId === 0xffff
          ? 0xffff
          : (((wSkillId & 0x7fff) | (bLeft !== 0 ? 0x8000 : 0)) >>> 0),
      )
    } else {
      liveHotkeys.push(
        base !== null && slot < base.hotkeys.length ? base.hotkeys[slot]! >>> 0 : 0xffff,
      )
    }
  }

  const liveAct = ctx.bridge.currentAct

  const baseQuests =
    base !== null && base.questsRaw !== undefined && base.questsRaw.byteLength >= 298
      ? base.questsRaw
      : createDefaultQuestData()
  const liveQuestsRaw = new Uint8Array(298)
  liveQuestsRaw.set(baseQuests.subarray(0, 298))
  if (pPlayer !== 0) {
    const liveQuestSlice = ctx.bridge.getPlayerQuestDataBytes(
      ctx.handle.clientId,
      ctx.difficulty,
    )
    liveQuestsRaw.set(liveQuestSlice, 10 + ctx.difficulty * 96)
  }

  const baseWaypoints =
    base !== null && base.waypointsRaw !== undefined && base.waypointsRaw.byteLength >= 80
      ? base.waypointsRaw
      : createDefaultWaypointData()
  const liveWaypointsRaw = new Uint8Array(80)
  liveWaypointsRaw.set(baseWaypoints.subarray(0, 80))
  if (pPlayer !== 0) {
    const liveWpSlice = ctx.bridge.getPlayerWaypointDataBytes(
      ctx.handle.clientId,
      ctx.difficulty,
    )
    liveWaypointsRaw.set(liveWpSlice, 8 + ctx.difficulty * 24)
  }

  let liveDifficultyLocation: Uint8Array | undefined
  if (
    base !== null &&
    base.difficultyLocation !== undefined &&
    base.difficultyLocation.byteLength >= 3
  ) {
    liveDifficultyLocation = new Uint8Array(3)
    for (let d = 0; d < 3; d++) {
      liveDifficultyLocation[d] = base.difficultyLocation[d]! & 0x7f
    }
    liveDifficultyLocation[ctx.difficulty] = 0x80 | (liveAct & 0x07)
  }

  const swapState =
    pPlayer !== 0
      ? ctx.bridge.getPlayerWeaponSwapState(ctx.handle.clientId)
      : { activeWeapon: 0 as const, altLeftSkill: 0, altRightSkill: 0 }
  const liveItems =
    pPlayer !== 0
      ? ctx.bridge.getPlayerOwnedItems(ctx.handle.clientId)
      : base !== null
        ? base.items
        : []

  const liveCorpseState =
    pPlayer !== 0 ? ctx.bridge.getPlayerCorpseExportState(ctx.handle.clientId) : null
  const liveMercState =
    pPlayer !== 0 ? ctx.bridge.getPlayerMercExportState(ctx.handle.clientId) : null
  const liveIronGolem =
    pPlayer !== 0
      ? ctx.bridge.getPlayerIronGolemExportItem(ctx.handle.clientId)
      : base !== null && base.ironGolem !== undefined
        ? base.ironGolem
        : null

  // Read live `wClientFlags` (`pClient + 0x0A`) and OR `pGame + 0x70` (expansion `0x20`) /
  // `pGame + 0x74` (ladder `0x40`), matching `PLAYERSAVE_WriteSaveHeader335_6FD0C470_113c`
  // (`D2Game:0x6FD0C53A..0x6FD0C55E`).
  let liveFlags16 =
    pClient !== 0
      ? m.u16((pClient + 0x0a) >>> 0) & 0xffff
      : (((base !== null ? base.statusFlags : 0x20) & 0xff) |
          (((base !== null ? base.progression : 0) & 0x1f) << 8)) &
        0xffff
  if (ctx.bridge.pGame !== 0) {
    if (m.u32((ctx.bridge.pGame + 0x70) >>> 0) !== 0) liveFlags16 |= 0x20
    if (m.u32((ctx.bridge.pGame + 0x74) >>> 0) !== 0) liveFlags16 |= 0x40
  }
  const liveStatusFlags = liveFlags16 & 0xff
  const liveProgression = (liveFlags16 >>> 8) & 0x1f

  const bytes = writeD2sSave113c(
    {
      name: ctx.charName,
      classId: ctx.charClass,
      level: Math.max(1, readStat(12, base !== null ? base.level : 1)),
      statusFlags: liveStatusFlags,
      progression: liveProgression,
      activeWeapon:
        pPlayer !== 0 ? swapState.activeWeapon : base !== null ? base.activeWeapon : 0,
      timestampSec: base !== null ? base.timestampSec : 0,
      ...(base !== null ? { createdTimestamp: base.createdTimestamp } : {}),
      ...(base !== null ? { lastPlayedTimestamp: base.lastPlayedTimestamp } : {}),
      hotkeys: liveHotkeys,
      leftSkill: liveLeftSkill,
      rightSkill: liveRightSkill,
      altLeftSkill:
        pPlayer !== 0
          ? swapState.altLeftSkill
          : base !== null && base.altLeftSkill !== undefined
            ? base.altLeftSkill
            : 0,
      altRightSkill:
        pPlayer !== 0
          ? swapState.altRightSkill
          : base !== null && base.altRightSkill !== undefined
            ? base.altRightSkill
            : 0,
      ...(base !== null ? { appearance: base.appearance } : {}),
      ...(liveDifficultyLocation !== undefined ? { difficultyLocation: liveDifficultyLocation } : {}),
      activeDifficulty: ctx.difficulty,
      activeAct: liveAct,
      mapSeed: ctx.mapSeed,
      ...(liveMercState !== null
        ? {
            merc: liveMercState.merc,
            mercItems: liveMercState.mercItems,
          }
        : base !== null
          ? { merc: base.merc, mercItems: base.mercItems }
          : {}),
      questsRaw: liveQuestsRaw,
      waypointsRaw: liveWaypointsRaw,
      npcIntro:
        pPlayer !== 0
          ? ctx.bridge.getPlayerNpcIntroBytes(ctx.handle.clientId)
          : base !== null && base.npcIntro !== undefined
            ? base.npcIntro
            : createDefaultNpcIntroData(),
      attributes: {
        strength: readStat(0, baseAttr !== null ? baseAttr.strength : fallbackBase.strength),
        energy: readStat(1, baseAttr !== null ? baseAttr.energy : fallbackBase.energy),
        dexterity: readStat(2, baseAttr !== null ? baseAttr.dexterity : fallbackBase.dexterity),
        vitality: readStat(3, baseAttr !== null ? baseAttr.vitality : fallbackBase.vitality),
        statPts: Math.max(0, readStat(4, baseAttr !== null ? baseAttr.statPts : 0)),
        newSkills: Math.max(
          0,
          readStat(
            5,
            baseAttr !== null
              ? baseAttr.newSkills !== undefined
                ? baseAttr.newSkills
                : baseAttr.skillPts
              : 0,
          ),
        ),
        hitpointsFixed: Math.max(
          FIXED_ONE_113C,
          readStat(
            6,
            baseAttr !== null ? baseAttr.hitpointsFixed : fallbackBase.baseLife * FIXED_ONE_113C,
          ),
        ),
        maxHpFixed: Math.max(
          FIXED_ONE_113C,
          readStat(
            7,
            baseAttr !== null ? baseAttr.maxHpFixed : fallbackBase.baseLife * FIXED_ONE_113C,
          ),
        ),
        manaFixed: Math.max(
          0,
          readStat(
            8,
            baseAttr !== null ? baseAttr.manaFixed : fallbackBase.baseMana * FIXED_ONE_113C,
          ),
        ),
        maxManaFixed: Math.max(
          0,
          readStat(
            9,
            baseAttr !== null ? baseAttr.maxManaFixed : fallbackBase.baseMana * FIXED_ONE_113C,
          ),
        ),
        staminaFixed: Math.max(
          0,
          readStat(
            10,
            baseAttr !== null ? baseAttr.staminaFixed : fallbackBase.stamina * FIXED_ONE_113C,
          ),
        ),
        maxStaminaFixed: Math.max(
          0,
          readStat(
            11,
            baseAttr !== null ? baseAttr.maxStaminaFixed : fallbackBase.stamina * FIXED_ONE_113C,
          ),
        ),
        level: Math.max(
          1,
          readStat(12, baseAttr !== null ? baseAttr.level : base !== null ? base.level : 1),
        ),
        experience: Math.max(0, readStat(13, baseAttr !== null ? baseAttr.experience : 0)),
        gold: Math.max(0, readStat(14, baseAttr !== null ? baseAttr.gold : 0)),
        goldBank: Math.max(0, readStat(15, baseAttr !== null ? baseAttr.goldBank : 0)),
      },
      skills: liveSkills,
      items: liveItems,
      corpseItems:
        liveCorpseState !== null
          ? liveCorpseState.items
          : base !== null && base.corpseItems !== undefined
            ? base.corpseItems
            : [],
      ...(liveCorpseState !== null
        ? {
            ...(liveCorpseState.x !== undefined ? { corpseX: liveCorpseState.x } : {}),
            ...(liveCorpseState.y !== undefined ? { corpseY: liveCorpseState.y } : {}),
          }
        : {
            ...(base !== null && base.corpseX !== undefined ? { corpseX: base.corpseX } : {}),
            ...(base !== null && base.corpseY !== undefined ? { corpseY: base.corpseY } : {}),
          }),
      ironGolem: liveIronGolem,
    },
    getDefault113cItemDataTables(),
  )
  return { bytes, liveAct }
}

/**
 * Single-Player `GameServerAdapter` backed by `D2gsKernelBridge113c` (`src/server/`) +
 * `D2gsSession` + `D2gsAdapter` over an in-memory `ByteStream` (`MemoryStream` pair).
 */
export class LocalKernelD2gsAdapter113c implements GameServerAdapter {
  readonly kind = 'd2kern-113c' as const
  readonly bridge: D2gsKernelBridge113c
  readonly d2gsAdapter: D2gsAdapter
  readonly session: D2gsSession
  readonly clientStream: MemoryStream
  readonly serverStream: MemoryStream
  readonly handle: D2gsBridgeClientHandle113c
  readonly playerUnitId: number

  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private readonly onAutoSave: ((d2sBytes: Uint8Array) => void) | undefined
  private readonly onPlayersXChange: ((playersX: number) => void) | undefined
  private readonly allowPause: boolean
  private readonly baseD2sParsed: D2sCharacterData | null
  private readonly charName: string
  private readonly charClass: CharClassId
  private readonly difficulty: 0 | 1 | 2
  readonly mapSeed: number
  private activeAct: 0 | 1 | 2 | 3 | 4

  private closed = false
  private paused = false
  private playersXValue: number
  private accumMs = 0
  private savedD2sBytes: Uint8Array | undefined
  private readonly unsubBeforeClientFree: () => void
  /** `#2037` play recorder attached at construction, or `null` when this game is not recorded. */
  readonly playRecorder: LocalKernelPlayRecorderSink113c | null
  /** Area bootstrap resolver this game was booted with (needed to replay a recording of it). */
  readonly areaBootstrapResolver: LocalAreaBootstrapResolver | undefined

  constructor(options: LocalKernelD2gsAdapterOptions113c = {}) {
    this.onAutoSave = options.onAutoSave
    this.onPlayersXChange = options.onPlayersXChange

    const init = initKernelBridgeState113c(options, {
      onAreaChange: (nextAct) => {
        this.activeAct = nextAct
      },
      onPlayersXChange: (next) => {
        this.playersXValue = next
        if (this.onPlayersXChange !== undefined) {
          this.onPlayersXChange(next)
        }
      },
      isPaused: () => this.paused,
    })

    const { rawD2s, targetAreaId, initialPlayersX, wireFormat, playRecorder } = init
    this.baseD2sParsed = init.baseD2sParsed
    this.allowPause = init.allowPause
    this.playRecorder = playRecorder
    this.charName = init.charName
    this.charClass = init.charClass
    this.difficulty = init.difficulty
    this.mapSeed = init.mapSeed
    this.playersXValue = initialPlayersX
    this.activeAct = init.activeAct
    this.areaBootstrapResolver = init.resolver
    this.bridge = init.bridge

    const connected = this.bridge.connectD2gsAdapter({
      logon: {
        gameHash: this.mapSeed,
        gameToken: 1,
        charClass: this.charClass,
        versionByte: 0x0d,
        charName: this.charName,
      },
      tables: this.bridge.tables,
      wireFormat,
      ...(playRecorder !== null ? { tap: playRecorder } : {}),
    })

    this.d2gsAdapter = connected.adapter
    this.session = connected.session
    this.clientStream = connected.clientStream
    this.serverStream = connected.serverStream
    this.handle = connected.handle
    this.playerUnitId = connected.handle.getPlayerUnitId()
    // Matches `D2Game:0x6FC4D114 -> 0x6FC6B835..0x6FC6B847 -> 0x6FC4C910`: capture the live
    // character `.d2s` snapshot right before `0x6FC6B7F0` unlinks `pClient` and frees `pPlayer`
    // (e.g. Hardcore `C2S 0x41` permadeath disconnect after party corpse looting).
    this.unsubBeforeClientFree = this.bridge.onBeforeClientFree((clientId) => {
      if (clientId === this.handle.clientId && !this.closed) {
        this.exportD2s()
      }
    })

    this.d2gsAdapter.onClose((reason) => {
      if (!this.closed) {
        this.closed = true
        this.closeEmitter.emit(reason)
      }
    })

    if (playRecorder !== null) {
      let initialD2s = rawD2s
      if (initialD2s === undefined) {
        // No source save: snapshot the freshly booted character without leaving a trace in
        // `lastSavedD2s`.
        initialD2s = this.exportD2s()
        this.savedD2sBytes = undefined
      }
      playRecorder.begin({
        charName: this.charName,
        charClass: this.charClass,
        difficulty: this.difficulty,
        mapSeed: this.mapSeed,
        playersX: initialPlayersX,
        areaId: targetAreaId,
        d2s: initialD2s,
      })
      playRecorder.markHandshakeComplete()
    }
    // The `D2gsSession` logon exchange (`0x68`, `0x6B` and its logon ping) is over: from here on
    // Queue 0 packets are dispatched per tick, as `D2Game.#10040` does.
    this.bridge.markClientLogonComplete(this.handle.clientId)
  }

  get playerId(): number {
    return this.playerUnitId
  }

  get tickCount(): number {
    return this.bridge.frame
  }

  connect(): void {
    // Handshake already completed during construction; early S2C events flush on first onEvent().
  }

  get state(): 'loading' | 'ingame' | 'inGame' | 'closed' {
    if (this.closed) return 'closed'
    return this.d2gsAdapter.state
  }

  get lastSavedD2s(): Uint8Array | undefined {
    return this.savedD2sBytes
  }

  get stats(): GameServerStats {
    return this.d2gsAdapter.stats
  }

  getStats(): GameServerStats {
    return this.d2gsAdapter.stats
  }

  onEvent(cb: (ev: ServerEvent) => void): () => void {
    return this.d2gsAdapter.onEvent(cb)
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    return this.closeEmitter.on(cb)
  }

  send(cmd: ClientCommand): void {
    if (this.closed) return
    if (cmd.type === 'LeaveGame') {
      this.leave()
      return
    }
    if (cmd.type === 'PauseGame') {
      this.setPaused(cmd.paused)
      return
    }
    this.d2gsAdapter.send(cmd)
  }

  sendCommand(cmd: ClientCommand): void {
    this.send(cmd)
  }

  stepFrame(): number {
    if (this.closed) return this.bridge.frame
    if (this.paused) {
      this.bridge.pumpInboundQueues()
      return this.bridge.frame
    }
    return this.bridge.stepFrame()
  }

  stepFrames(count: number): number {
    if (this.closed || !Number.isFinite(count) || count <= 0) {
      return this.bridge.frame
    }
    const n = Math.floor(count)
    for (let i = 0; i < n; i++) {
      this.stepFrame()
    }
    return this.bridge.frame
  }

  stepByMs(dtMs: number = D2GS_KERNEL_FRAME_MS_113C): number {
    if (this.closed) return 0
    if (this.paused) {
      this.accumMs = 0
      this.bridge.pumpInboundQueues()
      return 0
    }
    const clampedDt = Math.max(
      0,
      Math.min(
        Number.isFinite(dtMs) ? dtMs : D2GS_KERNEL_FRAME_MS_113C,
        MAX_KERNEL_CATCHUP_FRAMES * D2GS_KERNEL_FRAME_MS_113C,
      ),
    )
    this.accumMs += clampedDt
    let steps = 0
    while (this.accumMs >= D2GS_KERNEL_FRAME_MS_113C && steps < MAX_KERNEL_CATCHUP_FRAMES) {
      this.accumMs -= D2GS_KERNEL_FRAME_MS_113C
      this.bridge.stepFrame()
      steps++
    }
    return steps
  }

  tick(dtMs: number = D2GS_KERNEL_FRAME_MS_113C): number {
    return this.stepByMs(dtMs)
  }

  setPaused(paused: boolean): void {
    if (!this.allowPause) return
    this.paused = Boolean(paused)
    if (this.paused) {
      this.accumMs = 0
    }
  }

  isPaused(): boolean {
    return this.paused
  }

  getPlayersX(): number {
    return this.bridge.getPlayersX()
  }

  setPlayersX(value: number): number {
    return this.bridge.setPlayersX(value)
  }

  spawnGroundItem(item: Partial<ItemData> & { readonly code: string }): ItemData {
    if (this.closed) {
      throw new Error('Cannot spawn ground item on a closed Single Player session')
    }
    return this.bridge.spawnGroundItemNearPlayer(item, this.handle.clientId)
  }

  exportD2s(): Uint8Array {
    const result = serializeKernelPlayerD2s113c({
      bridge: this.bridge,
      handle: this.handle,
      baseD2sParsed: this.baseD2sParsed,
      charName: this.charName,
      charClass: this.charClass,
      difficulty: this.difficulty,
      mapSeed: this.mapSeed,
      closed: this.closed,
      savedD2sBytes: this.savedD2sBytes,
    })
    if (result.liveAct !== undefined) {
      this.activeAct = result.liveAct
    }
    this.savedD2sBytes = result.bytes
    return result.bytes
  }

  leave(): void {
    if (this.closed) return
    try {
      const saved = this.exportD2s()
      if (this.onAutoSave !== undefined) {
        this.onAutoSave(saved)
      }
    } finally {
      this.closed = true
      this.unsubBeforeClientFree()
      this.accumMs = 0
      this.d2gsAdapter.leave()
      // No further tick will run: dispatch the queued `0x69 LeaveGame` with a frame-less pump (as
      // the paused path does) so the kernel still unlinks the client and answers `0x06`.
      this.bridge.pumpInboundQueues()
      this.handle.close()
      this.closeEmitter.emit({ kind: 'local' })
    }
  }

  close(): void {
    this.leave()
  }
}

/**
 * Raw-stream server-side host for `D2gsKernelBridge113c` + `.d2s` lifecycle, intended for
 * off-thread Web Worker hosting where `D2gsSession` + `D2gsAdapter` live on the remote endpoint.
 */
export class LocalKernelStreamHost113c {
  readonly bridge: D2gsKernelBridge113c
  readonly handle: D2gsBridgeClientHandle113c
  readonly mapSeed: number

  private readonly closeEmitter = new TypedEmitter<CloseReason>()
  private readonly onAutoSave: ((d2sBytes: Uint8Array) => void) | undefined
  private readonly onPlayersXChange: ((playersX: number) => void) | undefined
  private readonly allowPause: boolean
  private readonly baseD2sParsed: D2sCharacterData | null
  private readonly charName: string
  private readonly charClass: CharClassId
  private readonly difficulty: 0 | 1 | 2
  private readonly unsubBeforeClientFree: () => void
  private readonly unsubStreamClose: () => void

  private closed = false
  private paused = false
  private accumMs = 0
  private savedD2sBytes: Uint8Array | undefined

  constructor(options: LocalKernelD2gsAdapterOptions113c, serverStream: ByteStream) {
    this.onAutoSave = options.onAutoSave
    this.onPlayersXChange = options.onPlayersXChange

    const init = initKernelBridgeState113c(options, {
      onAreaChange: () => {},
      onPlayersXChange: (next) => {
        if (this.onPlayersXChange !== undefined) {
          this.onPlayersXChange(next)
        }
      },
      isPaused: () => this.paused,
    })

    this.bridge = init.bridge
    this.baseD2sParsed = init.baseD2sParsed
    this.allowPause = init.allowPause
    this.charName = init.charName
    this.charClass = init.charClass
    this.difficulty = init.difficulty
    this.mapSeed = init.mapSeed

    this.handle = this.bridge.attachClientStream(serverStream, {
      defaultCharName: this.charName,
      defaultCharClass: this.charClass,
      wireFormat: init.wireFormat,
    })

    this.unsubBeforeClientFree = this.bridge.onBeforeClientFree((clientId) => {
      if (clientId === this.handle.clientId && !this.closed) {
        const saved = this.exportD2s()
        if (this.onAutoSave !== undefined) {
          this.onAutoSave(saved)
        }
      }
    })

    this.unsubStreamClose = serverStream.onClose((reason) => {
      if (!this.closed) {
        this.closed = true
        this.unsubBeforeClientFree()
        this.closeEmitter.emit(reason)
      }
    })

    if (init.wireFormat === 'uncompressed') {
      serverStream.write(new Uint8Array([0xaf, 0x00]))
    }
  }

  get playerUnitId(): number {
    return this.handle.getPlayerUnitId()
  }

  get tickCount(): number {
    return this.bridge.frame
  }

  get hasFullDrlg(): boolean {
    return this.bridge.hasFullDrlg
  }

  get lastSavedD2s(): Uint8Array | undefined {
    return this.savedD2sBytes
  }

  onClose(cb: (reason: CloseReason) => void): () => void {
    return this.closeEmitter.on(cb)
  }

  markLogonComplete(): void {
    if (!this.closed) {
      this.bridge.markClientLogonComplete(this.handle.clientId)
    }
  }

  resumePendingAreaWarp(destAreaId: number): number {
    return this.closed ? 0 : this.bridge.resumePendingAreaWarp(destAreaId)
  }

  pumpInboundQueues(): void {
    if (!this.closed) {
      this.bridge.pumpInboundQueues()
    }
  }

  stepFrame(): number {
    if (this.closed) return this.bridge.frame
    if (this.paused) {
      this.bridge.pumpInboundQueues()
      return this.bridge.frame
    }
    return this.bridge.stepFrame()
  }

  stepFrames(count: number): number {
    if (this.closed || !Number.isFinite(count) || count <= 0) {
      return this.bridge.frame
    }
    const n = Math.floor(count)
    for (let i = 0; i < n; i++) {
      this.stepFrame()
    }
    return this.bridge.frame
  }

  stepByMs(dtMs: number = D2GS_KERNEL_FRAME_MS_113C): number {
    if (this.closed) return 0
    if (this.paused) {
      this.accumMs = 0
      this.bridge.pumpInboundQueues()
      return 0
    }
    const clampedDt = Math.max(
      0,
      Math.min(
        Number.isFinite(dtMs) ? dtMs : D2GS_KERNEL_FRAME_MS_113C,
        MAX_KERNEL_CATCHUP_FRAMES * D2GS_KERNEL_FRAME_MS_113C,
      ),
    )
    this.accumMs += clampedDt
    let steps = 0
    while (this.accumMs >= D2GS_KERNEL_FRAME_MS_113C && steps < MAX_KERNEL_CATCHUP_FRAMES) {
      this.accumMs -= D2GS_KERNEL_FRAME_MS_113C
      this.bridge.stepFrame()
      steps++
    }
    return steps
  }

  setPaused(paused: boolean): void {
    if (!this.allowPause) return
    this.paused = Boolean(paused)
    if (this.paused) {
      this.accumMs = 0
    }
  }

  isPaused(): boolean {
    return this.paused
  }

  getPlayersX(): number {
    return this.bridge.getPlayersX()
  }

  setPlayersX(value: number): number {
    return this.bridge.setPlayersX(value)
  }

  spawnGroundItem(item: Partial<ItemData> & { readonly code: string }): ItemData {
    if (this.closed) {
      throw new Error('Cannot spawn ground item on a closed Single Player session')
    }
    return this.bridge.spawnGroundItemNearPlayer(item, this.handle.clientId)
  }

  exportD2s(): Uint8Array {
    const result = serializeKernelPlayerD2s113c({
      bridge: this.bridge,
      handle: this.handle,
      baseD2sParsed: this.baseD2sParsed,
      charName: this.charName,
      charClass: this.charClass,
      difficulty: this.difficulty,
      mapSeed: this.mapSeed,
      closed: this.closed,
      savedD2sBytes: this.savedD2sBytes,
    })
    this.savedD2sBytes = result.bytes
    return result.bytes
  }

  leave(): void {
    if (this.closed) return
    try {
      const saved = this.exportD2s()
      if (this.onAutoSave !== undefined) {
        this.onAutoSave(saved)
      }
    } finally {
      this.closed = true
      this.unsubBeforeClientFree()
      this.unsubStreamClose()
      this.accumMs = 0
      this.bridge.pumpInboundQueues()
      this.handle.close()
      this.closeEmitter.emit({ kind: 'local' })
    }
  }
}
