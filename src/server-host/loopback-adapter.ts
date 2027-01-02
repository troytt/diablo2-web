/**
 * In-Memory Single-Player `LocalLobbyProvider` & `d2kern-113c` Session Factory
 * (`src/server-host/loopback-adapter.ts`).
 *
 * Implements `LobbyProvider` and local server session hooks from `src/netproto/index.ts`
 * exclusively over `LocalKernelD2gsAdapter113c` (`d2kern-113c` + D2GS ByteStream bridge).
 * Strictly isomorphic: zero DOM globals, zero Node built-ins, zero `Math.random()` or wall-clock calls.
 */

import { D2Rng } from '../common/rng/d2-rng.ts'
import { CANONICAL_CHARSTATS, type CharacterClassCode } from '../common/units/classes.ts'
import {
  TypedEmitter,
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables,
  isD2sNewCharacterHeader113c,
  readD2sNewCharacterHeader113c,
  readD2sSave113c,
  registerLocalLobbyProvider,
  registerLocalServerFactory,
  writeD2sSave113c,
  type CharClassId,
  type CharCreateSpec,
  type CharSummary,
  type CharacterManageResult,
  type ChatEvent,
  type D2sItemInput,
  type GameCreateSpec,
  type GameDifficulty,
  type GameInfoDetail,
  type GameSummary,
  type JoinGameForm,
  type ListGamesOptions,
  type LobbyEnterGameTarget,
  type LobbyProvider,
  type LocalAreaLevelSource,
  type LocalDrlgBundleData,
  type LocalServerSessionHandle,
  type LocalServerSessionRequest,
  type SinglePlayerBackendMode,
  type UnitId,
} from '../netproto/index.ts'
import type { CreateLocalKernelAdapterOptions113c } from './loopback-adapter-impl.ts'
import type {
  LocalKernelD2gsAdapter113c,
  LocalKernelD2gsAdapterOptions113c,
} from './local-kernel-d2gs-adapter-113c.ts'
import type {
  LaunchWorkerKernelAdapterOptions113c,
  WorkerInitDispatchInfo113c,
} from './loopback-worker-launcher.ts'
import type {
  LocalKernelAdapter113c,
  WorkerKernelD2gsAdapter113c,
  WorkerPortLike,
} from './worker-kernel-adapter-113c.ts'

export type {
  CreateLocalKernelAdapterOptions113c,
  LocalKernelAdapter113c,
  LocalKernelD2gsAdapterOptions113c,
  SinglePlayerBackendMode,
  WorkerKernelD2gsAdapter113c,
  WorkerPortLike,
}

type LoopbackAdapterImplModule = typeof import('./loopback-adapter-impl.ts')
type LoopbackWorkerLauncherModule = typeof import('./loopback-worker-launcher.ts')

let implModulePromise: Promise<LoopbackAdapterImplModule> | null = null
let loadedImplModule: LoopbackAdapterImplModule | null = null
let workerLauncherPromise: Promise<LoopbackWorkerLauncherModule> | null = null

interface DedicatedWorkerCtorLike {
  new (url: string, options?: { readonly type?: 'module'; readonly name?: string }): WorkerPortLike
}

function getGlobalWorkerCtor(): DedicatedWorkerCtorLike | null {
  const g = globalThis as { readonly Worker?: unknown }
  return typeof g.Worker === 'function' ? (g.Worker as DedicatedWorkerCtorLike) : null
}

/**
 * Lazily imports the heavy `d2kern-113c` loopback implementation (`loopback-adapter-impl.ts` ->
 * `src/server/**`) on demand so initial and online `play.html` loads avoid downloading or parsing
 * the Single-Player 1.13c kernel.
 */
export function loadLocalLoopbackImpl(): Promise<LoopbackAdapterImplModule> {
  if (implModulePromise === null) {
    implModulePromise = import('./loopback-adapter-impl.ts').then(
      (mod) => {
        loadedImplModule = mod
        return mod
      },
      (err: unknown) => {
        implModulePromise = null
        throw err
      },
    )
  }
  return implModulePromise
}

/**
 * Lazily imports only the lightweight worker launcher (`loopback-worker-launcher.ts` ->
 * `worker-kernel-adapter-113c.ts`) without pulling the in-thread 1.13c kernel onto the main thread.
 */
export function loadLocalWorkerLauncher(): Promise<LoopbackWorkerLauncherModule> {
  if (workerLauncherPromise === null) {
    workerLauncherPromise = import('./loopback-worker-launcher.ts').then(
      (mod) => mod,
      (err: unknown) => {
        workerLauncherPromise = null
        throw err
      },
    )
  }
  return workerLauncherPromise
}

export const SERVER_FRAME_MS = 40
export const MAX_CATCHUP_FRAMES = 5

const FIXED_ONE = 256

function assertSupportedBackend(backend: unknown): 'd2kern-113c' {
  if (backend !== undefined && backend !== 'd2kern-113c') {
    throw new Error(
      `Unsupported Single-Player backend "${String(backend)}": only "d2kern-113c" is supported`,
    )
  }
  return 'd2kern-113c'
}

const CLASS_CODE_TO_ID: Record<string, CharClassId> = {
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

const CLASS_ID_TO_CODE: Record<number, CharacterClassCode> = {
  0: 'ama',
  1: 'sor',
  2: 'nec',
  3: 'pal',
  4: 'bar',
  5: 'dru',
  6: 'ass',
}

/**
 * 1.13c `CharStats.txt` `StartSkill` (`D2Game.dll` `0x6fc58090..0x6fc58170`):
 * Sorceress (`1`) starts with `Fire Bolt` (`36`) on right-click and `+1 to Fire Bolt` on `sst`;
 * Necromancer (`2`) starts with `Raise Skeleton` (`70`) on right-click and `+1 to Raise Skeleton` on `wnd`.
 */
const STARTER_RIGHT_SKILL_BY_CLASS_113C: Readonly<Record<CharClassId, number>> = {
  0: 0,
  1: 36,
  2: 70,
  3: 0,
  4: 0,
  5: 0,
  6: 0,
}

interface StarterEquippedGearSpec113c {
  readonly code: string
  readonly bodyLoc: number
  readonly maxDurability: number
  readonly quantity?: number | undefined
  readonly minDefense?: number | undefined
  readonly maxDefense?: number | undefined
  readonly singleSkillId?: number | undefined
}

const STARTER_EQUIPPED_BY_CLASS_113C: Readonly<
  Record<CharClassId, readonly StarterEquippedGearSpec113c[]>
> = {
  0: [
    { code: 'jav', bodyLoc: 4, maxDurability: 2, quantity: 60 },
    { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
  ],
  1: [{ code: 'sst', bodyLoc: 4, maxDurability: 20, singleSkillId: 36 }],
  2: [{ code: 'wnd', bodyLoc: 4, maxDurability: 15, singleSkillId: 70 }],
  3: [
    { code: 'ssd', bodyLoc: 4, maxDurability: 24 },
    { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
  ],
  4: [
    { code: 'hax', bodyLoc: 4, maxDurability: 28 },
    { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
  ],
  5: [
    { code: 'clb', bodyLoc: 4, maxDurability: 24 },
    { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
  ],
  6: [
    { code: 'ktr', bodyLoc: 4, maxDurability: 48 },
    { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
  ],
}

/**
 * Builds canonical 1.13c `CharStats.txt` (`item1..item5`) starter equipment, belt potions (`4 × hp1`),
 * and scrolls (`tsc`, `isc`) encoded for `.d2s` v96 (`version: 101`).
 */
function buildStarterCharacterItems113c(
  classId: CharClassId,
  rngSeed: number,
): readonly D2sItemInput[] {
  const rng = new D2Rng(rngSeed >>> 0 || 1)
  const items: D2sItemInput[] = []
  let nextId = 1

  for (const eq of STARTER_EQUIPPED_BY_CLASS_113C[classId] ?? STARTER_EQUIPPED_BY_CLASS_113C[0]) {
    const id = nextId++ as UnitId
    const guid = (rng.rand(0x7fffffff) || id) >>> 0
    const defense =
      eq.minDefense !== undefined && eq.maxDefense !== undefined
        ? eq.minDefense + rng.rand(eq.maxDefense - eq.minDefense + 1)
        : undefined
    items.push({
      id,
      itemId: id,
      guid,
      code: eq.code,
      rawCode: eq.code.padEnd(4, ' ').slice(0, 4),
      version: 101,
      location: 1,
      container: 'equipment',
      bodyLoc: eq.bodyLoc,
      equippedSlot: eq.bodyLoc,
      storePage: 0,
      storagePage: 0,
      x: 0,
      y: 0,
      gridX: 0,
      gridY: 0,
      ilvl: 1,
      quality: 2,
      compact: false,
      simple: false,
      identified: true,
      equipped: true,
      starterItem: true,
      maxDurability: eq.maxDurability,
      curDurability: eq.maxDurability,
      durability: eq.maxDurability,
      ...(defense !== undefined ? { defense } : {}),
      ...(eq.quantity !== undefined ? { quantity: eq.quantity } : {}),
      stats:
        eq.singleSkillId !== undefined
          ? [{ statId: 107, param: eq.singleSkillId, value: 1 }]
          : [],
    })
  }

  for (let beltSlot = 0; beltSlot < 4; beltSlot++) {
    const id = nextId++ as UnitId
    items.push({
      id,
      itemId: id,
      code: 'hp1',
      rawCode: 'hp1 ',
      version: 101,
      location: 2,
      container: 'belt',
      bodyLoc: 0,
      equippedSlot: 0,
      storePage: 0,
      storagePage: 0,
      x: beltSlot,
      y: 0,
      gridX: beltSlot,
      gridY: 0,
      quality: 2,
      compact: true,
      simple: true,
      identified: true,
      starterItem: true,
      stats: [],
    })
  }

  const starterScrolls: readonly { readonly code: string; readonly x: number }[] = [
    { code: 'tsc', x: 0 },
    { code: 'isc', x: 1 },
  ]
  for (const sc of starterScrolls) {
    const id = nextId++ as UnitId
    items.push({
      id,
      itemId: id,
      code: sc.code,
      rawCode: sc.code.padEnd(4, ' ').slice(0, 4),
      version: 101,
      location: 0,
      container: 'inventory',
      bodyLoc: 0,
      equippedSlot: 0,
      storePage: 1,
      storagePage: 1,
      x: sc.x,
      y: 0,
      gridX: sc.x,
      gridY: 0,
      quality: 2,
      compact: true,
      simple: true,
      identified: true,
      starterItem: true,
      stats: [],
    })
  }

  return items
}

function resolveClassId(raw: CharClassId | CharacterClassCode | number | string | undefined): CharClassId {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 && raw <= 6) {
    return raw as CharClassId
  }
  if (typeof raw === 'string') {
    const mapped = CLASS_CODE_TO_ID[raw.trim().toLowerCase()]
    if (mapped !== undefined) return mapped
    const num = Number(raw)
    if (Number.isInteger(num) && num >= 0 && num <= 6) return num as CharClassId
  }
  return 0
}

function resolveDifficultyNum(diff: GameDifficulty | number | undefined): 0 | 1 | 2 {
  if (diff === 'hell' || diff === 2) return 2
  if (diff === 'nightmare' || diff === 1) return 1
  return 0
}

export interface LocalLobbyProviderOptions {
  readonly initialSaves?: Readonly<Record<string, Uint8Array>> | ReadonlyMap<string, Uint8Array> | undefined
  readonly defaultMapSeed?: number | undefined
  readonly seed?: number | undefined
  readonly seedGenerator?: ((previousSeed?: number) => number) | undefined
  readonly registry?: unknown
  readonly backend?: SinglePlayerBackendMode | undefined
  /** Default worker-offload mode passed to `enterGame()` when the target omits `useWorker`. */
  readonly useWorker?: boolean | undefined
  /** Optional custom worker port factory (primarily for unit tests). */
  readonly workerFactory?: (() => WorkerPortLike | Promise<WorkerPortLike>) | undefined
}

/**
 * Generates a non-zero 32-bit map seed according to Diablo II v1.13c single-player map reset rules.
 *
 * In Diablo II 1.13c:
 * - Single-player characters persist their mapSeed in the `.d2s` header at offset 0xAB.
 * - When continuing a game in the same difficulty, the existing mapSeed is preserved, keeping
 *   the dungeon layouts and shrines identical across game sessions.
 * - When switching difficulty or when the existing mapSeed is 0, 1.13c resets the map layout
 *   by drawing a fresh 32-bit random seed using system entropy / PRNG (`Fog.10086`),
 *   guaranteeing a non-zero seed distinct from the previous seed.
 * - There is no deterministic hash formula, and no magic constants like 0x9e3779b9 or 0x13579bdf.
 *
 * @param previousSeed - Previous seed value to avoid collision with.
 * @param rng - Optional D2Rng instance (e.g. for deterministic unit testing).
 * @returns Non-zero 32-bit unsigned integer map seed.
 */
const defaultMapSeedRng = new D2Rng(0x6fd5f2a9)

export function generateD2sMapSeed(previousSeed?: number, rng?: D2Rng): number {
  const prev = previousSeed !== undefined ? (previousSeed >>> 0) : 0
  if (rng) {
    let s = (rng.nextUint32() >>> 0) || 1
    let guard = 0
    while ((s === prev || s === 0) && guard++ < 32) {
      s = (rng.nextUint32() >>> 0) || 1
    }
    return s || 1
  }

  for (let attempt = 0; attempt < 32; attempt++) {
    let s = 0
    if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
      const buf = new Uint32Array(1)
      globalThis.crypto.getRandomValues(buf)
      s = buf[0] >>> 0
    } else {
      s = defaultMapSeedRng.nextUint32() >>> 0
    }
    if (s !== 0 && s !== prev) {
      return s
    }
  }

  const fallback = defaultMapSeedRng.nextUint32() >>> 0
  return fallback !== prev && fallback !== 0 ? fallback : ((prev + 1) >>> 0) || 1
}

export class LocalLobbyProvider implements LobbyProvider {
  readonly mode = 'single' as const
  private readonly saves = new Map<string, Uint8Array>()
  private readonly gamesList: GameSummary[] = []
  private readonly chatEmitter = new TypedEmitter<ChatEvent>()
  private readonly defaultMapSeed: number | undefined
  private readonly seedGenerator: ((previousSeed?: number) => number) | undefined
  private readonly rng: D2Rng
  private selectedCharName: string | undefined
  private persistedPlayersX: number | undefined = undefined
  private lastAreaLevelSource: LocalAreaLevelSource | undefined = undefined
  private backendMode: SinglePlayerBackendMode = 'd2kern-113c'
  private useWorkerMode: boolean | undefined
  private readonly workerFactory: (() => WorkerPortLike | Promise<WorkerPortLike>) | undefined
  private prewarmedWorker: WorkerPortLike | null = null
  private prewarmedWorkerErrorListener:
    | ((event: { readonly message?: string; readonly error?: unknown }) => void)
    | null = null

  getBackend(): SinglePlayerBackendMode {
    return this.backendMode
  }

  setBackend(mode: SinglePlayerBackendMode): void {
    this.backendMode = assertSupportedBackend(mode)
  }

  getUseWorker(): boolean | undefined {
    return this.useWorkerMode
  }

  setUseWorker(enabled: boolean | undefined): void {
    this.useWorkerMode = enabled
    if (enabled === false) {
      this.disposePrewarmedWorker()
    }
  }

  /**
   * Pre-imports the lightweight worker launcher chunk and (when using the default browser `Worker`)
   * spawns a single standby idle kernel worker so worker boot overlaps character selection.
   * Never call during initial page boot before the user enters Single Player.
   */
  prewarmWorker(): void {
    if (this.useWorkerMode === false) return
    const WorkerCtor = this.workerFactory === undefined ? getGlobalWorkerCtor() : null
    if (this.workerFactory === undefined && WorkerCtor === null) return
    void loadLocalWorkerLauncher().catch(() => undefined)
    if (WorkerCtor === null || this.prewarmedWorker !== null) return
    try {
      const worker = new WorkerCtor('./d2kern-loopback-worker.js', {
        type: 'module',
        name: 'd2kern-113c-loopback',
      })
      const onStandbyError = (): void => {
        if (this.prewarmedWorker === worker) {
          this.disposePrewarmedWorker()
        }
      }
      worker.addEventListener('error', onStandbyError)
      this.prewarmedWorker = worker
      this.prewarmedWorkerErrorListener = onStandbyError
      worker.postMessage({ type: 'prewarm' })
    } catch {
      // Ignore pre-warm errors; enterGame reports or falls back normally.
    }
  }

  /** Terminates any unclaimed standby worker (e.g. leaving Single Player, `?spWorker=0`, or dispose). */
  disposePrewarmedWorker(): void {
    const worker = this.prewarmedWorker
    const onErr = this.prewarmedWorkerErrorListener
    this.prewarmedWorker = null
    this.prewarmedWorkerErrorListener = null
    if (worker !== null) {
      if (onErr !== null) {
        worker.removeEventListener('error', onErr)
      }
      try {
        worker.terminate()
      } catch {
        // Ignore teardown errors on already-terminated standby workers.
      }
    }
  }

  private takePrewarmedWorker(): WorkerPortLike | null {
    const worker = this.prewarmedWorker
    const onErr = this.prewarmedWorkerErrorListener
    this.prewarmedWorker = null
    this.prewarmedWorkerErrorListener = null
    if (worker !== null && onErr !== null) {
      worker.removeEventListener('error', onErr)
    }
    return worker
  }

  getPersistedPlayersX(): number | undefined {
    return this.persistedPlayersX
  }

  setPersistedPlayersX(value: number | undefined): void {
    if (value === undefined) {
      this.persistedPlayersX = undefined
      return
    }
    this.persistedPlayersX = Math.max(1, Math.min(8, Math.floor(Number(value) || 1)))
  }

  constructor(options: LocalLobbyProviderOptions = {}) {
    this.backendMode = assertSupportedBackend(options.backend)
    this.useWorkerMode = options.useWorker
    this.workerFactory = options.workerFactory
    const configuredSeed = options.defaultMapSeed ?? options.seed
    this.defaultMapSeed = configuredSeed !== undefined ? (configuredSeed >>> 0) || 1 : undefined
    this.seedGenerator = options.seedGenerator
    this.rng = new D2Rng(
      this.defaultMapSeed !== undefined
        ? this.defaultMapSeed
        : generateD2sMapSeed(0),
    )
    if (options.initialSaves) {
      const entries =
        options.initialSaves instanceof Map
          ? options.initialSaves.entries()
          : Object.entries(options.initialSaves)
      for (const [name, bytes] of entries) {
        if (bytes instanceof Uint8Array) {
          this.saves.set(name, new Uint8Array(bytes))
        }
      }
    }
  }

  private generateNextMapSeed(previousSeed?: number): number {
    if (this.seedGenerator) {
      return (this.seedGenerator(previousSeed) >>> 0) || 1
    }
    return generateD2sMapSeed(previousSeed, this.rng)
  }

  private findCanonicalKey(name: string): string | undefined {
    const target = name.trim().toLowerCase()
    for (const key of this.saves.keys()) {
      if (key.toLowerCase() === target) return key
    }
    return undefined
  }

  private toLobbyCharSummary(bytes: Uint8Array, canonicalName?: string): CharSummary {
    const summary = extractCharSummaryFromD2s(bytes)
    return {
      ...summary,
      ...(canonicalName ? { name: canonicalName } : {}),
      classId: CLASS_ID_TO_CODE[summary.charClass] ?? 'ama',
    }
  }

  async listCharacters(): Promise<readonly CharSummary[]> {
    const out: CharSummary[] = []
    for (const [name, bytes] of this.saves.entries()) {
      out.push(this.toLobbyCharSummary(bytes, name))
    }
    return out
  }

  async createCharacter(
    spec:
      | CharCreateSpec
      | {
          readonly name: string
          readonly classId?: CharClassId | CharacterClassCode | number | string | undefined
          readonly charClass?: CharClassId | CharacterClassCode | number | string | undefined
          readonly hardcore?: boolean | undefined
          readonly expansion?: boolean | undefined
          readonly ladder?: boolean | undefined
        },
  ): Promise<CharSummary> {
    const trimmed = spec.name.trim()
    if (!trimmed) {
      throw new Error('LocalLobbyProvider.createCharacter: character name must not be empty')
    }
    if (this.findCanonicalKey(trimmed) !== undefined) {
      throw new Error(`LocalLobbyProvider.createCharacter: character "${trimmed}" already exists`)
    }

    const classId = resolveClassId(
      'classId' in spec && spec.classId !== undefined ? spec.classId : spec.charClass,
    )
    const classCode = CLASS_ID_TO_CODE[classId] ?? 'ama'
    const base = CANONICAL_CHARSTATS[classCode]
    const statusFlags =
      (spec.expansion === false ? 0x00 : 0x20) |
      (spec.hardcore ? 0x04 : 0x00) |
      (spec.ladder ? 0x40 : 0x00)

    const initialMapSeed = this.defaultMapSeed ?? this.generateNextMapSeed(0)
    const starterRightSkill = STARTER_RIGHT_SKILL_BY_CLASS_113C[classId] ?? 0
    const starterItems = buildStarterCharacterItems113c(classId, initialMapSeed)

    const d2sBytes = writeD2sSave113c(
      {
        name: trimmed,
        classId,
        level: 1,
        statusFlags,
        progression: 0,
        activeWeapon: 0,
        timestampSec: 0,
        leftSkill: 0,
        rightSkill: starterRightSkill,
        altLeftSkill: 0,
        altRightSkill: 0,
        activeDifficulty: 0,
        activeAct: 0,
        mapSeed: initialMapSeed,
        questsRaw: createDefaultQuestData(),
        waypointsRaw: createDefaultWaypointData(),
        npcIntro: createDefaultNpcIntroData(),
        attributes: {
          strength: base.baseAttributes.strength,
          energy: base.baseAttributes.energy,
          dexterity: base.baseAttributes.dexterity,
          vitality: base.baseAttributes.vitality,
          statPts: 0,
          newSkills: 0,
          hitpointsFixed: base.baseVitals.life * FIXED_ONE,
          maxHpFixed: base.baseVitals.life * FIXED_ONE,
          manaFixed: base.baseVitals.mana * FIXED_ONE,
          maxManaFixed: base.baseVitals.mana * FIXED_ONE,
          staminaFixed: base.baseVitals.stamina * FIXED_ONE,
          maxStaminaFixed: base.baseVitals.stamina * FIXED_ONE,
          level: 1,
          experience: 0,
          gold: 0,
          goldBank: 0,
        },
        skills: new Uint8Array(30),
        items: starterItems,
        corpseItems: [],
        ironGolem: null,
      },
      getDefault113cItemDataTables(),
    )

    this.saves.set(trimmed, d2sBytes)
    this.selectedCharName = trimmed
    return this.toLobbyCharSummary(d2sBytes)
  }

  async deleteCharacter(name: string): Promise<boolean> {
    const key = this.findCanonicalKey(name)
    if (key !== undefined) {
      this.saves.delete(key)
      if (this.selectedCharName?.toLowerCase() === key.toLowerCase()) {
        this.selectedCharName = undefined
      }
      return true
    }
    return false
  }

  async convertCharacterToExpansion(name: string): Promise<readonly CharSummary[]> {
    const key = this.findCanonicalKey(name)
    if (key !== undefined) {
      const bytes = this.saves.get(key)
      if (bytes) {
        const parsed = readD2sSave113c(bytes)
        const updated = writeD2sSave113c(
          {
            ...parsed,
            statusFlags: (parsed.statusFlags | 0x20) & 0xff,
          },
          getDefault113cItemDataTables(),
        )
        this.saves.set(key, updated)
      }
    }
    return this.listCharacters()
  }

  async selectCharacter(name: string): Promise<void> {
    const key = this.findCanonicalKey(name)
    if (key === undefined) {
      throw new Error(`LocalLobbyProvider.selectCharacter: unknown character "${name}"`)
    }
    this.selectedCharName = key
  }

  getCharacterD2s(name: string): Uint8Array | undefined {
    const key = this.findCanonicalKey(name)
    if (key === undefined) return undefined
    const bytes = this.saves.get(key)
    return bytes ? new Uint8Array(bytes) : undefined
  }

  async exportCharacterD2s(name: string): Promise<Uint8Array | null> {
    return this.getCharacterD2s(name) ?? null
  }

  /**
   * Persist a game-completion progression (D2Client `0x6faf52fd`, packed save flags bits 8..12 = `.d2s`
   * header byte `+0x25`) into the stored save of `name`. Synchronous so `OnlineSession.leaveGame` can
   * finish the write before the frontend re-reads the character list.
   */
  writeCharacterProgression(name: string, progression: number): CharSummary {
    if (!Number.isInteger(progression) || progression < 0 || progression > 0x1f) {
      throw new Error(
        `LocalLobbyProvider.writeCharacterProgression: progression ${progression} is not a 5-bit value`,
      )
    }
    const key = this.findCanonicalKey(name)
    if (key === undefined) {
      throw new Error(`LocalLobbyProvider.writeCharacterProgression: unknown character "${name}"`)
    }
    const parsed = readD2sSave113c(this.saves.get(key)!)
    const nextProgression = Math.max(parsed.progression ?? 0, progression)
    const bytes = writeD2sSave113c(
      { ...parsed, progression: nextProgression },
      getDefault113cItemDataTables(),
    )
    this.saves.set(key, new Uint8Array(bytes))
    return this.toLobbyCharSummary(bytes, key)
  }

  private normalizeImportedD2sBytes(d2sBytes: Uint8Array): {
    readonly name: string
    readonly bytes: Uint8Array
  } {
    if (isD2sNewCharacterHeader113c(d2sBytes)) {
      const hdr = readD2sNewCharacterHeader113c(d2sBytes)
      const trimmedName = hdr.name.trim()
      if (!trimmedName) {
        throw new Error('LocalLobbyProvider.importCharacterD2s: .d2s header has empty character name')
      }
      if (!Number.isInteger(hdr.classId) || hdr.classId < 0 || hdr.classId > 6) {
        throw new Error(
          `LocalLobbyProvider.importCharacterD2s: invalid classId ${String(hdr.classId)}`,
        )
      }
      const view = new DataView(d2sBytes.buffer, d2sBytes.byteOffset, d2sBytes.byteLength)
      const classCode = CLASS_ID_TO_CODE[hdr.classId] ?? 'ama'
      const base = CANONICAL_CHARSTATS[classCode]
      const initialMapSeed =
        hdr.mapSeed !== 0
          ? hdr.mapSeed >>> 0
          : (this.defaultMapSeed ?? this.generateNextMapSeed(0))
      const starterRightSkill = STARTER_RIGHT_SKILL_BY_CLASS_113C[hdr.classId] ?? 0
      const starterItems = buildStarterCharacterItems113c(hdr.classId, initialMapSeed)
      const createdTimestamp = view.getUint32(0x2c, true) >>> 0
      const lastPlayedTimestamp = view.getUint32(0x30, true) >>> 0
      const appearance = d2sBytes.slice(0x88, 0xa8)
      const difficultyLocation = d2sBytes.slice(0xa8, 0xab)
      const hasActiveDiff =
        ((difficultyLocation[0]! | difficultyLocation[1]! | difficultyLocation[2]!) & 0x80) !== 0
      const materialized = writeD2sSave113c(
        {
          name: trimmedName,
          classId: hdr.classId,
          level: Math.max(1, Math.min(99, hdr.level || 1)),
          statusFlags: hdr.statusFlags & 0xff,
          progression: hdr.progression & 0x1f,
          activeWeapon: view.getUint32(0x10, true) !== 0 ? 1 : 0,
          createdTimestamp,
          lastPlayedTimestamp,
          leftSkill: 0,
          rightSkill: starterRightSkill,
          altLeftSkill: 0,
          altRightSkill: 0,
          appearance,
          ...(hasActiveDiff ? { difficultyLocation } : { activeDifficulty: 0, activeAct: 0 }),
          mapSeed: initialMapSeed,
          questsRaw: createDefaultQuestData(),
          waypointsRaw: createDefaultWaypointData(),
          npcIntro: createDefaultNpcIntroData(),
          attributes: {
            strength: base.baseAttributes.strength,
            energy: base.baseAttributes.energy,
            dexterity: base.baseAttributes.dexterity,
            vitality: base.baseAttributes.vitality,
            statPts: 0,
            newSkills: 0,
            hitpointsFixed: base.baseVitals.life * FIXED_ONE,
            maxHpFixed: base.baseVitals.life * FIXED_ONE,
            manaFixed: base.baseVitals.mana * FIXED_ONE,
            maxManaFixed: base.baseVitals.mana * FIXED_ONE,
            staminaFixed: base.baseVitals.stamina * FIXED_ONE,
            maxStaminaFixed: base.baseVitals.stamina * FIXED_ONE,
            level: Math.max(1, Math.min(99, hdr.level || 1)),
            experience: 0,
            gold: 0,
            goldBank: 0,
          },
          skills: new Uint8Array(30),
          items: starterItems,
          corpseItems: [],
          ironGolem: null,
        },
        getDefault113cItemDataTables(),
      )
      return { name: trimmedName, bytes: materialized }
    }
    const parsed = readD2sSave113c(d2sBytes)
    const trimmedName = parsed.name.trim()
    if (!trimmedName) {
      throw new Error('LocalLobbyProvider.importCharacterD2s: .d2s has empty character name')
    }
    return { name: trimmedName, bytes: new Uint8Array(d2sBytes) }
  }

  putCharacterD2s(name: string, d2sBytes: Uint8Array): CharSummary {
    const normalized = this.normalizeImportedD2sBytes(d2sBytes)
    const canonicalName = name.trim() || normalized.name
    const existingKey = this.findCanonicalKey(canonicalName)
    if (existingKey !== undefined && existingKey !== canonicalName) {
      this.saves.delete(existingKey)
    }
    this.saves.set(canonicalName, normalized.bytes)
    this.selectedCharName = canonicalName
    return this.toLobbyCharSummary(normalized.bytes, canonicalName)
  }

  async importCharacterD2s(d2sBytes: Uint8Array): Promise<CharacterManageResult> {
    const normalized = this.normalizeImportedD2sBytes(d2sBytes)
    const summary = this.putCharacterD2s(normalized.name, normalized.bytes)
    const allChars: CharSummary[] = []
    for (const [charName, b] of this.saves.entries()) {
      allChars.push(this.toLobbyCharSummary(b, charName))
    }
    return {
      ok: true,
      character: summary,
      characters: allChars,
    }
  }

  private async prepareEnterGameOptions(
    target?:
      | { readonly mode: 'create'; readonly spec: GameCreateSpec }
      | { readonly mode: 'join'; readonly name: string; readonly password?: string | undefined }
      | { readonly mode: 'single'; readonly difficulty?: 0 | 1 | 2 | undefined }
      | (LobbyEnterGameTarget & {
          readonly drlgBundleData?: LocalDrlgBundleData | undefined
          readonly onWorkerInitDispatched?: ((info: WorkerInitDispatchInfo113c) => void) | undefined
        }),
  ): Promise<LaunchWorkerKernelAdapterOptions113c> {
    const requestedBackend =
      target !== undefined && 'backend' in target && target.backend !== undefined
        ? target.backend
        : this.backendMode
    assertSupportedBackend(requestedBackend)

    if (target && 'd2sBytes' in target && target.d2sBytes instanceof Uint8Array) {
      const normalized = this.normalizeImportedD2sBytes(target.d2sBytes)
      this.putCharacterD2s(normalized.name, normalized.bytes)
    }

    const rawName =
      (target && 'charName' in target && target.charName) ||
      (target && 'charSummary' in target && target.charSummary?.name) ||
      this.selectedCharName
    if (!rawName) {
      throw new Error('LocalLobbyProvider.enterGame: no character specified or selected')
    }

    let key = this.findCanonicalKey(rawName)
    if (key === undefined) {
      await this.createCharacter({ name: rawName, classId: 0 })
      key = this.findCanonicalKey(rawName)!
    }

    let d2sBytes = this.saves.get(key)!
    const parsed = readD2sSave113c(d2sBytes)

    const rawDifficulty =
      target && 'difficulty' in target && target.difficulty !== undefined
        ? target.difficulty
        : target && 'spec' in target && target.spec?.difficulty !== undefined
          ? target.spec.difficulty
          : parsed.activeDifficulty
    const requestedDifficulty = resolveDifficultyNum(rawDifficulty)

    let effectiveSeed =
      target && 'mapSeed' in target && target.mapSeed !== undefined && target.mapSeed !== 0
        ? (target.mapSeed >>> 0)
        : (parsed.mapSeed >>> 0)

    if (
      (target === undefined || !('mapSeed' in target) || target.mapSeed === undefined) &&
      (requestedDifficulty !== parsed.activeDifficulty || effectiveSeed === 0)
    ) {
      effectiveSeed = this.generateNextMapSeed(parsed.mapSeed)
    }

    if (
      requestedDifficulty !== parsed.activeDifficulty ||
      effectiveSeed !== (parsed.mapSeed >>> 0)
    ) {
      const targetDifficultyAct = Math.min(
        4,
        (parsed.difficultyLocation?.[requestedDifficulty] ?? 0) & 0x07,
      ) as 0 | 1 | 2 | 3 | 4
      d2sBytes = writeD2sSave113c(
        {
          ...parsed,
          activeDifficulty: requestedDifficulty,
          activeAct:
            requestedDifficulty !== parsed.activeDifficulty
              ? targetDifficultyAct
              : parsed.activeAct,
          mapSeed: effectiveSeed,
        },
        getDefault113cItemDataTables(),
      )
      this.saves.set(key, new Uint8Array(d2sBytes))
    }

    if (target && 'playersX' in target && target.playersX !== undefined) {
      this.setPersistedPlayersX(target.playersX)
    } else if (target && 'spec' in target && target.spec?.playersX !== undefined) {
      this.setPersistedPlayersX(target.spec.playersX)
    }

    if (target && 'areaLevelSource' in target && target.areaLevelSource !== undefined) {
      this.lastAreaLevelSource = target.areaLevelSource
    }
    const areaLevelSource =
      (target && 'areaLevelSource' in target ? target.areaLevelSource : undefined) ??
      this.lastAreaLevelSource

    const drlgBundleData =
      target !== undefined && 'drlgBundleData' in target ? target.drlgBundleData : undefined
    const onWorkerInitDispatched =
      target !== undefined && 'onWorkerInitDispatched' in target
        ? target.onWorkerInitDispatched
        : undefined

    const recordPlay = target !== undefined && 'recordPlay' in target && target.recordPlay === true
    const useWorker =
      target !== undefined && 'useWorker' in target && target.useWorker !== undefined
        ? target.useWorker
        : this.useWorkerMode
    const saveKey = key

    return {
      charName: saveKey,
      d2s: d2sBytes,
      difficulty: requestedDifficulty,
      mapSeed: effectiveSeed,
      playersX: this.persistedPlayersX,
      recordPlay,
      ...(areaLevelSource !== undefined ? { areaLevelSource } : {}),
      ...(drlgBundleData !== undefined ? { drlgBundleData } : {}),
      ...(onWorkerInitDispatched !== undefined ? { onWorkerInitDispatched } : {}),
      ...(useWorker !== undefined ? { useWorker } : {}),
      ...(this.workerFactory !== undefined ? { workerFactory: this.workerFactory } : {}),
      onPlayersXChange: (nextPlayersX) => {
        this.persistedPlayersX = nextPlayersX
      },
      onAutoSave: (updatedBytes) => {
        this.saves.set(saveKey, new Uint8Array(updatedBytes))
      },
    }
  }

  async enterKernelGame(
    target?:
      | { readonly mode: 'create'; readonly spec: GameCreateSpec }
      | { readonly mode: 'join'; readonly name: string; readonly password?: string | undefined }
      | { readonly mode: 'single'; readonly difficulty?: 0 | 1 | 2 | undefined }
      | LobbyEnterGameTarget,
  ): Promise<LocalKernelD2gsAdapter113c> {
    const opts = await this.prepareEnterGameOptions(target)
    const impl = await loadLocalLoopbackImpl()
    return impl.createLocalKernelAdapterInThread113c({ ...opts, useWorker: false })
  }

  async enterGame(
    target?:
      | { readonly mode: 'create'; readonly spec: GameCreateSpec }
      | { readonly mode: 'join'; readonly name: string; readonly password?: string | undefined }
      | { readonly mode: 'single'; readonly difficulty?: 0 | 1 | 2 | undefined }
      | (LobbyEnterGameTarget & {
          readonly drlgBundleData?: LocalDrlgBundleData | undefined
          readonly onWorkerInitDispatched?: ((info: WorkerInitDispatchInfo113c) => void) | undefined
        }),
  ): Promise<LocalKernelAdapter113c> {
    const opts = await this.prepareEnterGameOptions(target)
    const hasWorker = opts.workerFactory !== undefined || getGlobalWorkerCtor() !== null
    const shouldUseWorker = opts.recordPlay !== true && opts.useWorker !== false && hasWorker
    if (shouldUseWorker) {
      if (opts.workerFactory === undefined) {
        // Overlap default worker spawn with fetching the launcher chunk if not already pre-warmed.
        this.prewarmWorker()
      } else {
        this.disposePrewarmedWorker()
      }
      let launcher: LoopbackWorkerLauncherModule
      try {
        launcher = await loadLocalWorkerLauncher()
      } catch (err) {
        this.disposePrewarmedWorker()
        throw err
      }
      if (opts.workerFactory === undefined) {
        const standby = this.takePrewarmedWorker()
        if (standby !== null) {
          let consumed = false
          return await launcher.launchWorkerKernelAdapter113c({
            ...opts,
            workerFactory: () => {
              if (consumed) {
                throw new Error('Pre-warmed kernel worker has already been consumed')
              }
              consumed = true
              return standby
            },
          })
        }
      }
      return await launcher.launchWorkerKernelAdapter113c(opts)
    }
    this.disposePrewarmedWorker()
    const impl = await loadLocalLoopbackImpl()
    return await impl.createLocalKernelAdapter113c(opts)
  }

  async enterSinglePlayerGame(
    charNameOrOptions?:
      | string
      | {
          readonly backend?: SinglePlayerBackendMode | undefined
          readonly charName?: string | undefined
          readonly difficulty?: 0 | 1 | 2 | undefined
          readonly mapSeed?: number | undefined
          readonly playersX?: number | undefined
          readonly useWorker?: boolean | undefined
        },
  ): Promise<LocalKernelAdapter113c> {
    if (typeof charNameOrOptions === 'string') {
      return this.enterGame({ charName: charNameOrOptions })
    }
    return this.enterGame(charNameOrOptions)
  }

  async leaveGame(): Promise<void> {
    // Handled by adapter.leave() / adapter.close()
  }

  async listGames(_filter?: string | ListGamesOptions, _opts?: ListGamesOptions): Promise<readonly GameSummary[]> {
    return this.gamesList
  }

  async getGames(): Promise<readonly GameSummary[]> {
    return this.gamesList
  }

  async createGame(
    spec: Omit<GameCreateSpec, 'difficulty'> & { readonly difficulty?: GameDifficulty | undefined },
  ): Promise<LobbyEnterGameTarget & { readonly ok: boolean }> {
    const diffNum = resolveDifficultyNum(spec.difficulty)
    if (spec.playersX !== undefined) {
      this.setPersistedPlayersX(spec.playersX)
    }
    this.gamesList.push({
      name: spec.name,
      description: spec.description ?? '',
      playerCount: 1,
      index: this.gamesList.length,
      status: 0,
    })
    return {
      ok: true,
      mode: 'single',
      gameHash: this.defaultMapSeed ?? this.generateNextMapSeed(0),
      gameToken: 1,
      gameName: spec.name,
      name: spec.name,
      difficulty: diffNum,
      playersX: this.persistedPlayersX,
    }
  }

  async joinGame(formOrName: JoinGameForm | string, _password?: string): Promise<LobbyEnterGameTarget> {
    const name = typeof formOrName === 'string' ? formOrName : formOrName.name
    return {
      mode: 'single',
      gameHash: this.defaultMapSeed ?? this.generateNextMapSeed(0),
      gameToken: 1,
      gameName: name,
      name,
      playersX: this.persistedPlayersX,
    }
  }

  async getGameInfo(name: string): Promise<GameInfoDetail> {
    return {
      name,
      status: 0,
      uptimeSec: 0,
      maxPlayers: 1,
      levelDiff: 99,
      players: [],
    }
  }

  async enterChat(): Promise<{ readonly channel: string }> {
    return { channel: 'Single Player' }
  }

  async sendChat(text: string): Promise<void> {
    this.chatEmitter.emit({
      eventId: 0x05,
      kind: 'talk',
      userFlags: 0,
      ping: 0,
      username: this.selectedCharName ?? 'LocalHero',
      text,
    })
  }

  onChatEvent(cb: (ev: ChatEvent) => void): () => void {
    return this.chatEmitter.on(cb)
  }

  async close(): Promise<void> {
    this.disposePrewarmedWorker()
  }
}

export async function createLocalLoopbackSessionAsync(
  req: LocalServerSessionRequest = {},
): Promise<LocalServerSessionHandle & { readonly gameAdapter: LocalKernelD2gsAdapter113c }> {
  const impl = await loadLocalLoopbackImpl()
  return impl.createLocalLoopbackSession(req)
}

export function registerDefaultLocalServerHooks(
  options?: LocalLobbyProviderOptions,
): LocalLobbyProvider {
  const provider = new LocalLobbyProvider(options)
  registerLocalLobbyProvider(() => provider)
  registerLocalServerFactory((req) => {
    if (loadedImplModule === null) {
      throw new Error(
        'Local loopback kernel module is not loaded yet; call `await loadLocalLoopbackImpl()` ' +
          '(or enter a game via `LocalLobbyProvider.enterGame()`, or import `createLocalLoopbackSession` ' +
          'from `src/server-host/loopback-adapter-impl.ts`) first.',
      )
    }
    return loadedImplModule.createLocalLoopbackSession(req)
  })
  return provider
}

// Auto-register default local server hooks on module import
registerDefaultLocalServerHooks()
