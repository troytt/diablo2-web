/**
 * Pure closed-realm character lifecycle & 1.13c starter `.d2s` builder service
 * (`src/server-host/realm/character-service.ts`).
 *
 * Uses `validateRealmCharName_6FC4A110_113c` (exact `D2Game.dll 0x6FC4A110` rule),
 * canonical 1.13c `CharStats.txt` attributes/vitals and starter equipment matching
 * `loopback-adapter.ts`, and the pure `.d2s` v96 codec from `src/netproto/index.ts`.
 * Strictly isomorphic and deterministic: zero Node/DOM globals, all time/entropy injected.
 */

import { D2Rng } from '../../common/rng/d2-rng.ts'
import { CANONICAL_CHARSTATS, type CharacterClassCode } from '../../common/units/classes.ts'
import {
  D2S_MAGIC,
  D2S_VERSION,
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  writeD2sSave113c,
  type CharClassId,
  type CharSummary,
  type D2sDecodedCharacterSave,
  type D2sItemInput,
  type ItemDataTables,
  type UnitId,
} from '../../netproto/index.ts'
import { validateRealmCharName_6FC4A110_113c } from '../realm-join-113c.ts'
import type { SessionService } from './session-service.ts'
import {
  RealmDomainError,
  canonicalRealmKey,
  charSummaryToJson,
  encodeBytesBase64Url,
  jsonToCharSummary,
  unixSecondsToWindowsFileTime,
  type AcquireCharLockInput,
  type CharacterLockInfo,
  type CharacterLockStore,
  type CharacterStore,
  type CreateCharacterStoreOptions,
  type RealmBackupInfo,
  type RealmCharacterMeta,
  type RealmCharacterRecord,
  type RealmCharacterSummaryJson,
  type RealmClock,
  type RealmRandom,
  type RealmSaveReason,
  type SaveCharacterD2sResult,
  type StaleLockRecoveryEntry,
  type TransitionCharLockInput,
} from './storage-types.ts'

export const DEFAULT_MAX_CHARS_PER_ACCOUNT = 8
export const MAX_REALM_D2S_BYTES = 32_768
const FIXED_ONE = 256

interface StarterEquippedGearSpec {
  readonly code: string
  readonly bodyLoc: number
  readonly maxDurability: number
  readonly quantity?: number | undefined
  readonly minDefense?: number | undefined
  readonly maxDefense?: number | undefined
  readonly singleSkillId?: number | undefined
}

const CLASS_ID_TO_CODE: readonly CharacterClassCode[] = [
  'ama',
  'sor',
  'nec',
  'pal',
  'bar',
  'dru',
  'ass',
] as const

function getStarterRightSkill113c(classId: CharClassId): number {
  if (classId === 1) return 36 // Sorceress: Fire Bolt
  if (classId === 2) return 70 // Necromancer: Raise Skeleton
  return 0
}

function getStarterEquippedGear113c(classId: CharClassId): readonly StarterEquippedGearSpec[] {
  switch (classId) {
    case 0: // Amazon
      return [
        { code: 'jav', bodyLoc: 4, maxDurability: 2, quantity: 60 },
        { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
      ]
    case 1: // Sorceress
      return [{ code: 'sst', bodyLoc: 4, maxDurability: 20, singleSkillId: 36 }]
    case 2: // Necromancer
      return [{ code: 'wnd', bodyLoc: 4, maxDurability: 15, singleSkillId: 70 }]
    case 3: // Paladin
      return [
        { code: 'ssd', bodyLoc: 4, maxDurability: 24 },
        { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
      ]
    case 4: // Barbarian
      return [
        { code: 'hax', bodyLoc: 4, maxDurability: 28 },
        { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
      ]
    case 5: // Druid
      return [
        { code: 'clb', bodyLoc: 4, maxDurability: 24 },
        { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
      ]
    case 6: // Assassin
      return [
        { code: 'ktr', bodyLoc: 4, maxDurability: 48 },
        { code: 'buc', bodyLoc: 5, maxDurability: 12, minDefense: 4, maxDefense: 6 },
      ]
  }
}

function buildStarterItems113c(classId: CharClassId, rngSeed: number): readonly D2sItemInput[] {
  const rng = new D2Rng((rngSeed >>> 0) || 1)
  const items: D2sItemInput[] = []
  let nextId = 1

  for (const eq of getStarterEquippedGear113c(classId)) {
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

/**
 * Validates that raw bytes represent a well-formed 1.13c v96 `.d2s` save (magic `0xAA55AA55`,
 * version `0x60`, exact file size, valid rotating checksum, valid sections and item base codes).
 * Throws `RealmDomainError('CORRUPT_SAVE', ...)` on any mismatch.
 */
export function validateRealmD2sBytes(
  d2sBytes: Uint8Array,
  tables: ItemDataTables = getDefault113cItemDataTables(),
  maxBytes = MAX_REALM_D2S_BYTES,
): D2sDecodedCharacterSave {
  if (!(d2sBytes instanceof Uint8Array) || d2sBytes.byteLength < 0x2fd) {
    const len = d2sBytes instanceof Uint8Array ? d2sBytes.byteLength : 0
    throw new RealmDomainError(
      'CORRUPT_SAVE',
      `Invalid .d2s save size: ${len} bytes (minimum 765)`,
      400,
    )
  }
  if (d2sBytes.byteLength > maxBytes) {
    throw new RealmDomainError(
      'CORRUPT_SAVE',
      `Invalid .d2s save size: ${d2sBytes.byteLength} bytes (maximum ${maxBytes})`,
      400,
    )
  }
  const view = new DataView(d2sBytes.buffer, d2sBytes.byteOffset, d2sBytes.byteLength)
  const magic = view.getUint32(0x00, true) >>> 0
  if (magic !== D2S_MAGIC) {
    throw new RealmDomainError(
      'CORRUPT_SAVE',
      `Invalid .d2s magic 0x${magic.toString(16)} (expected 0xaa55aa55)`,
      400,
    )
  }
  const version = view.getUint32(0x04, true) >>> 0
  if (version !== D2S_VERSION) {
    throw new RealmDomainError(
      'CORRUPT_SAVE',
      `Unsupported .d2s version ${version} (expected ${D2S_VERSION})`,
      400,
    )
  }
  if (!verifyD2sChecksum(d2sBytes)) {
    throw new RealmDomainError('CORRUPT_SAVE', 'Invalid .d2s rotating checksum', 400)
  }
  const parsed = tryReadD2sSave113c(d2sBytes, tables)
  if (!parsed.ok) {
    throw new RealmDomainError('CORRUPT_SAVE', parsed.reason, 400)
  }
  return parsed.save
}

export interface BuildStarterRealmD2sInput {
  readonly name: string
  readonly classId: CharClassId
  readonly expansion: boolean
  readonly hardcore: boolean
  readonly ladder: boolean
  readonly mapSeed: number
  readonly timestampSec: number
  readonly tables?: ItemDataTables | undefined
}

/**
 * Builds a complete, validated Level-1 1.13c v96 `.d2s` save for any of the 56 combinations
 * (`7 classes × {Classic, Expansion} × {SC, HC} × {Ladder, Non-Ladder}`).
 */
export function buildStarterRealmD2s113c(input: BuildStarterRealmD2sInput): Uint8Array {
  const tables = input.tables ?? getDefault113cItemDataTables()
  const classCode = CLASS_ID_TO_CODE[input.classId]
  if (classCode === undefined) {
    throw new RealmDomainError(
      'INVALID_CHARACTER_CLASS',
      `Invalid character classId ${String(input.classId)} (expected 0..6)`,
      400,
    )
  }
  const base = CANONICAL_CHARSTATS[classCode]
  const statusFlags =
    (input.expansion ? 0x20 : 0x00) |
    (input.hardcore ? 0x04 : 0x00) |
    (input.ladder ? 0x40 : 0x00)
  const safeSeed = (input.mapSeed >>> 0) || 1
  const ts = input.timestampSec >>> 0
  const starterItems = buildStarterItems113c(input.classId, safeSeed)
  const rightSkill = getStarterRightSkill113c(input.classId)

  const bytes = writeD2sSave113c(
    {
      name: input.name,
      classId: input.classId,
      level: 1,
      statusFlags,
      progression: 0,
      activeWeapon: 0,
      createdTimestamp: ts,
      lastPlayedTimestamp: ts,
      timestampSec: ts,
      leftSkill: 0,
      rightSkill,
      altLeftSkill: 0,
      altRightSkill: 0,
      activeDifficulty: 0,
      activeAct: 0,
      mapSeed: safeSeed,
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
    tables,
  )

  validateRealmD2sBytes(bytes, tables)
  return bytes
}

// ─── Pure In-Memory Stores (Tests & Embedded Use) ────────────────────────────

interface StoredMemoryBackup {
  readonly info: RealmBackupInfo
  readonly bytes: Uint8Array
}

export class InMemoryCharacterStore implements CharacterStore {
  private readonly records = new Map<string, RealmCharacterRecord>()
  private readonly backups = new Map<string, StoredMemoryBackup[]>()
  private readonly maxBackupsPerChar: number
  private readonly tables: ItemDataTables
  private backupSeq = 0

  constructor(options?: { readonly maxBackupsPerChar?: number | undefined; readonly tables?: ItemDataTables | undefined }) {
    this.maxBackupsPerChar = options?.maxBackupsPerChar ?? 20
    this.tables = options?.tables ?? getDefault113cItemDataTables()
  }

  async listByAccount(accountName: string): Promise<readonly RealmCharacterMeta[]> {
    const acctKey = canonicalRealmKey(accountName)
    const out: RealmCharacterMeta[] = []
    for (const rec of this.records.values()) {
      if (canonicalRealmKey(rec.meta.accountName) === acctKey) {
        out.push(rec.meta)
      }
    }
    return out.sort((a, b) => {
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      const ak = a.charName.toLowerCase()
      const bk = b.charName.toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
  }

  async listAll(): Promise<readonly RealmCharacterMeta[]> {
    return Array.from(this.records.values())
      .map((r) => r.meta)
      .sort((a, b) => {
        const ak = a.charName.toLowerCase()
        const bk = b.charName.toLowerCase()
        return ak < bk ? -1 : ak > bk ? 1 : 0
      })
  }

  async get(charName: string): Promise<RealmCharacterRecord | null> {
    const rec = this.records.get(canonicalRealmKey(charName))
    if (rec === undefined) return null
    return { meta: rec.meta, d2sBytes: rec.d2sBytes.slice() }
  }

  async getMeta(charName: string): Promise<RealmCharacterMeta | null> {
    return this.records.get(canonicalRealmKey(charName))?.meta ?? null
  }

  async create(
    meta: RealmCharacterMeta,
    d2sBytes: Uint8Array,
    options?: CreateCharacterStoreOptions,
  ): Promise<RealmCharacterRecord> {
    validateRealmD2sBytes(d2sBytes, this.tables)
    const charKey = canonicalRealmKey(meta.charName)
    if (this.records.has(charKey)) {
      throw new RealmDomainError(
        'CHARACTER_ALREADY_EXISTS',
        `Character "${meta.charName}" already exists`,
        409,
      )
    }
    if (options?.maxCharsPerAccount !== undefined) {
      // Count synchronously without awaiting to avoid any TOCTOU gap.
      const acctKey = canonicalRealmKey(meta.accountName)
      let ownedCount = 0
      for (const rec of this.records.values()) {
        if (canonicalRealmKey(rec.meta.accountName) === acctKey) ownedCount++
      }
      if (ownedCount >= options.maxCharsPerAccount) {
        throw new RealmDomainError(
          'CHARACTER_LIMIT_REACHED',
          `Account "${meta.accountName}" reached character limit (${options.maxCharsPerAccount})`,
          409,
        )
      }
    }
    const copy = d2sBytes.slice()
    this.records.set(charKey, { meta, d2sBytes: copy })
    return { meta, d2sBytes: copy.slice() }
  }

  private pushBackup(charName: string, prevBytes: Uint8Array, reason: string, ts: number): string {
    const charKey = canonicalRealmKey(charName)
    const seq = ++this.backupSeq
    const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'save'
    const versionId = `${String(Math.max(0, Math.trunc(ts))).padStart(15, '0')}-${String(seq).padStart(6, '0')}-${safeReason}.d2s`
    let ring = this.backups.get(charKey)
    if (ring === undefined) {
      ring = []
      this.backups.set(charKey, ring)
    }
    ring.push({
      info: {
        versionId,
        charName,
        timestampMs: ts,
        seq,
        reason: safeReason,
        sizeBytes: prevBytes.byteLength,
      },
      bytes: prevBytes.slice(),
    })
    while (ring.length > this.maxBackupsPerChar) {
      ring.shift()
    }
    return versionId
  }

  async saveD2s(
    charName: string,
    d2sBytes: Uint8Array,
    summary: RealmCharacterSummaryJson,
    reason: RealmSaveReason,
    updatedAt: number,
  ): Promise<SaveCharacterD2sResult> {
    validateRealmD2sBytes(d2sBytes, this.tables)
    const charKey = canonicalRealmKey(charName)
    const existing = this.records.get(charKey)
    if (existing === undefined) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    const backupVersionId =
      this.maxBackupsPerChar > 0
        ? this.pushBackup(existing.meta.charName, existing.d2sBytes, reason, updatedAt)
        : null
    const nextMeta: RealmCharacterMeta = {
      ...existing.meta,
      updatedAt,
      summary,
    }
    this.records.set(charKey, { meta: nextMeta, d2sBytes: d2sBytes.slice() })
    return { meta: nextMeta, backupVersionId }
  }

  async updateMeta(meta: RealmCharacterMeta): Promise<RealmCharacterMeta> {
    const charKey = canonicalRealmKey(meta.charName)
    const existing = this.records.get(charKey)
    if (existing === undefined) {
      throw new RealmDomainError(
        'CHARACTER_NOT_FOUND',
        `Character "${meta.charName}" not found`,
        404,
      )
    }
    this.records.set(charKey, { meta, d2sBytes: existing.d2sBytes })
    return meta
  }

  async touchSelectedAt(
    charName: string,
    accountName: string,
    selectedAt: number,
  ): Promise<RealmCharacterMeta> {
    const charKey = canonicalRealmKey(charName)
    const existing = this.records.get(charKey)
    if (existing === undefined) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    if (canonicalRealmKey(existing.meta.accountName) !== canonicalRealmKey(accountName)) {
      throw new RealmDomainError(
        'FORBIDDEN',
        `Character "${charName}" does not belong to account "${accountName}"`,
        403,
      )
    }
    const updated: RealmCharacterMeta = { ...existing.meta, selectedAt }
    this.records.set(charKey, { meta: updated, d2sBytes: existing.d2sBytes })
    return updated
  }

  async delete(charName: string): Promise<boolean> {
    const charKey = canonicalRealmKey(charName)
    const deleted = this.records.delete(charKey)
    this.backups.delete(charKey)
    return deleted
  }

  async listBackups(charName: string): Promise<readonly RealmBackupInfo[]> {
    const ring = this.backups.get(canonicalRealmKey(charName)) ?? []
    return ring
      .map((entry) => entry.info)
      .sort((a, b) => (b.timestampMs !== a.timestampMs ? b.timestampMs - a.timestampMs : b.seq - a.seq))
  }

  async readBackup(charName: string, versionId: string): Promise<Uint8Array> {
    const ring = this.backups.get(canonicalRealmKey(charName)) ?? []
    const found = ring.find((entry) => entry.info.versionId === versionId)
    if (found === undefined) {
      throw new RealmDomainError(
        'BACKUP_NOT_FOUND',
        `Backup "${versionId}" not found for character "${charName}"`,
        404,
      )
    }
    return found.bytes.slice()
  }

  async restoreBackup(
    charName: string,
    versionId: string,
    restoredAt: number,
  ): Promise<SaveCharacterD2sResult> {
    const bytes = await this.readBackup(charName, versionId)
    validateRealmD2sBytes(bytes, this.tables)
    const summary = charSummaryToJson(extractCharSummaryFromD2s(bytes, this.tables))
    return this.saveD2s(charName, bytes, summary, 'pre_rollback', restoredAt)
  }
}

export class InMemoryCharacterLockStore implements CharacterLockStore {
  private readonly locks = new Map<string, CharacterLockInfo>()

  async getCharLock(charName: string): Promise<CharacterLockInfo | null> {
    return this.locks.get(canonicalRealmKey(charName)) ?? null
  }

  async acquireCharLock(
    charName: string,
    input: AcquireCharLockInput,
  ): Promise<CharacterLockInfo> {
    const key = canonicalRealmKey(charName)
    if (this.locks.has(key)) {
      throw new RealmDomainError(
        'CHARACTER_LOCKED',
        `Character "${charName}" is currently locked`,
        409,
      )
    }
    const owner = input.owner ?? (input.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')
    const info: CharacterLockInfo = {
      charName,
      accountName: input.accountName,
      state: input.state,
      owner,
      bootId: input.bootId,
      lockToken: input.lockToken,
      acquiredAt: input.acquiredAt,
      ...(input.gameId !== undefined ? { gameId: input.gameId } : {}),
      ...(input.workerId !== undefined ? { workerId: input.workerId } : {}),
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    }
    this.locks.set(key, info)
    return info
  }

  async transitionCharLock(
    charName: string,
    expectedToken: string,
    nextState: TransitionCharLockInput,
  ): Promise<CharacterLockInfo> {
    const key = canonicalRealmKey(charName)
    const existing = this.locks.get(key)
    if (existing === undefined || existing.lockToken !== expectedToken) {
      throw new RealmDomainError(
        'LOCK_TOKEN_MISMATCH',
        `Cannot transition lock for "${charName}": lock missing or token mismatch`,
        409,
      )
    }
    const owner =
      nextState.owner ?? (nextState.state === 'admin_maintenance' ? 'admin_maintenance' : 'game')
    const nextToken = nextState.lockToken ?? existing.lockToken
    const enteringMaintenance = nextState.state === 'admin_maintenance'
    let nextPendingHold: boolean | undefined
    let nextHoldToken: string | undefined
    if (!enteringMaintenance) {
      if (nextState.pendingAdminHold === true) {
        const candidateHold = nextState.adminHoldToken ?? existing.adminHoldToken
        if (
          typeof candidateHold !== 'string' ||
          candidateHold.trim().length === 0 ||
          candidateHold === nextToken
        ) {
          throw new RealmDomainError(
            'BAD_REQUEST',
            'pendingAdminHold requires a non-empty adminHoldToken distinct from lockToken',
            400,
          )
        }
        nextPendingHold = true
        nextHoldToken = candidateHold
      } else if (nextState.pendingAdminHold === undefined && existing.pendingAdminHold === true) {
        nextPendingHold = true
        nextHoldToken = existing.adminHoldToken
      }
    }
    const updated: CharacterLockInfo = {
      charName: existing.charName,
      accountName: existing.accountName,
      state: nextState.state,
      owner,
      bootId: existing.bootId,
      lockToken: nextToken,
      acquiredAt: nextState.acquiredAt ?? existing.acquiredAt,
      ...(nextState.gameId !== undefined
        ? { gameId: nextState.gameId }
        : !enteringMaintenance && existing.gameId !== undefined
          ? { gameId: existing.gameId }
          : {}),
      ...(nextState.workerId !== undefined
        ? { workerId: nextState.workerId }
        : !enteringMaintenance && existing.workerId !== undefined
          ? { workerId: existing.workerId }
          : {}),
      ...(nextState.expiresAt !== undefined ? { expiresAt: nextState.expiresAt } : {}),
      ...(nextPendingHold === true ? { pendingAdminHold: true } : {}),
      ...(nextPendingHold === true && nextHoldToken !== undefined
        ? { adminHoldToken: nextHoldToken }
        : {}),
    }
    this.locks.set(key, updated)
    return updated
  }

  async setPendingAdminHold(
    charName: string,
    pending: boolean,
    adminHoldToken?: string,
  ): Promise<CharacterLockInfo> {
    const key = canonicalRealmKey(charName)
    const existing = this.locks.get(key)
    if (existing === undefined) {
      throw new RealmDomainError(
        'LOCK_TOKEN_MISMATCH',
        `Cannot set admin hold: "${charName}" is not locked`,
        409,
      )
    }
    if (pending) {
      if (typeof adminHoldToken !== 'string' || adminHoldToken.trim().length === 0) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'Arming pendingAdminHold requires a non-empty adminHoldToken',
          400,
        )
      }
      if (adminHoldToken === existing.lockToken) {
        throw new RealmDomainError(
          'BAD_REQUEST',
          'adminHoldToken must be distinct from the active lockToken',
          400,
        )
      }
      if (existing.state === 'admin_maintenance') {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${charName}" is already in admin_maintenance`,
          409,
        )
      }
      if (
        existing.pendingAdminHold === true &&
        existing.adminHoldToken !== undefined &&
        existing.adminHoldToken !== adminHoldToken
      ) {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${charName}" already has a pending admin maintenance hold`,
          409,
        )
      }
    } else if (
      existing.adminHoldToken !== undefined &&
      adminHoldToken !== existing.adminHoldToken
    ) {
      throw new RealmDomainError(
        'LOCK_TOKEN_MISMATCH',
        `Cannot cancel admin hold for "${charName}": adminHoldToken mismatch`,
        409,
      )
    }
    const updated: CharacterLockInfo = {
      charName: existing.charName,
      accountName: existing.accountName,
      state: existing.state,
      owner: existing.owner,
      bootId: existing.bootId,
      lockToken: existing.lockToken,
      acquiredAt: existing.acquiredAt,
      ...(existing.gameId !== undefined ? { gameId: existing.gameId } : {}),
      ...(existing.workerId !== undefined ? { workerId: existing.workerId } : {}),
      ...(existing.expiresAt !== undefined ? { expiresAt: existing.expiresAt } : {}),
      ...(pending && adminHoldToken !== undefined
        ? { pendingAdminHold: true, adminHoldToken }
        : {}),
    }
    this.locks.set(key, updated)
    return updated
  }

  async releaseCharLock(charName: string, ownerToken: string): Promise<boolean> {
    const key = canonicalRealmKey(charName)
    const existing = this.locks.get(key)
    if (existing === undefined) return false
    if (existing.lockToken !== ownerToken) {
      throw new RealmDomainError(
        'LOCK_TOKEN_MISMATCH',
        `Cannot release lock for "${charName}": token mismatch`,
        409,
      )
    }
    if (existing.pendingAdminHold === true && existing.state !== 'admin_maintenance') {
      if (
        typeof existing.adminHoldToken !== 'string' ||
        existing.adminHoldToken.trim().length === 0 ||
        existing.adminHoldToken === existing.lockToken
      ) {
        throw new RealmDomainError(
          'STORAGE_ERROR',
          `Cannot hand off lock for "${charName}": missing distinct adminHoldToken`,
          500,
        )
      }
      const held: CharacterLockInfo = {
        charName: existing.charName,
        accountName: existing.accountName,
        state: 'admin_maintenance',
        owner: 'admin_maintenance',
        bootId: existing.bootId,
        lockToken: existing.adminHoldToken,
        acquiredAt: existing.acquiredAt,
      }
      this.locks.set(key, held)
      return false
    }
    this.locks.delete(key)
    return true
  }

  async listLocks(): Promise<readonly CharacterLockInfo[]> {
    return Array.from(this.locks.values()).sort((a, b) => {
      const ak = a.charName.toLowerCase()
      const bk = b.charName.toLowerCase()
      return ak < bk ? -1 : ak > bk ? 1 : 0
    })
  }

  async recoverStaleLocks(currentProcessBootId: string): Promise<readonly StaleLockRecoveryEntry[]> {
    const recovered: StaleLockRecoveryEntry[] = []
    for (const [key, info] of this.locks.entries()) {
      if (info.bootId !== currentProcessBootId) {
        this.locks.delete(key)
        recovered.push({
          charName: info.charName,
          oldBootId: info.bootId,
          state: info.state,
          ...(info.gameId !== undefined ? { gameId: info.gameId } : {}),
          acquiredAt: info.acquiredAt,
          d2sValid: true,
          warning: `Recovered stale lock for "${info.charName}" from boot "${info.bootId}"`,
        })
      }
    }
    return recovered
  }
}

// ─── CharacterService ────────────────────────────────────────────────────────

export interface CharacterServiceOptions {
  readonly characters: CharacterStore
  readonly locks: CharacterLockStore
  readonly clock: RealmClock
  readonly random: RealmRandom
  readonly bootId?: string | undefined
  readonly maxCharsPerAccount?: number | undefined
  /**
   * Optional strict Classic rule rejecting Druid (`5`) and Assassin (`6`) when `expansion === false`.
   * Defaults to `false` so all 56 class × mode starter `.d2s` combinations are supported.
   */
  readonly enforceClassicClassRestriction?: boolean | undefined
  readonly tables?: ItemDataTables | undefined
  readonly sessions?: SessionService | undefined
}

export interface CreateRealmCharacterInput {
  readonly name: string
  readonly classId: CharClassId
  readonly expansion?: boolean | undefined
  readonly hardcore?: boolean | undefined
  readonly ladder?: boolean | undefined
}

export interface CharacterSummaryView {
  readonly meta: RealmCharacterMeta
  readonly summary: CharSummary
  readonly summaryJson: RealmCharacterSummaryJson
}

export interface CharacterFullView extends CharacterSummaryView {
  readonly d2sBytes: Uint8Array
}

export interface ImportCharacterD2sOptions {
  readonly adminLockToken?: string | undefined
  readonly reason?: RealmSaveReason | undefined
  readonly allowNameMismatch?: boolean | undefined
}

export class CharacterService {
  private readonly characters: CharacterStore
  private readonly locks: CharacterLockStore
  private readonly clock: RealmClock
  private readonly random: RealmRandom
  private readonly bootId: string
  private readonly maxCharsPerAccount: number
  private readonly enforceClassicClassRestriction: boolean
  private readonly tables: ItemDataTables
  private readonly sessions?: SessionService | undefined

  constructor(options: CharacterServiceOptions) {
    this.characters = options.characters
    this.locks = options.locks
    this.clock = options.clock
    this.random = options.random
    this.bootId = options.bootId ?? 'realm-service'
    this.maxCharsPerAccount = options.maxCharsPerAccount ?? DEFAULT_MAX_CHARS_PER_ACCOUNT
    this.enforceClassicClassRestriction = options.enforceClassicClassRestriction ?? false
    this.tables = options.tables ?? getDefault113cItemDataTables()
    this.sessions = options.sessions
  }

  private nextMapSeed(): number {
    const raw = this.random.randomBytes(4)
    const view = new DataView(raw.buffer, raw.byteOffset, 4)
    return (view.getUint32(0, true) >>> 0) || 1
  }

  private nextLockToken(): string {
    return encodeBytesBase64Url(this.random.randomBytes(16))
  }

  private async withMaintenanceLock<T>(
    charName: string,
    accountName: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const token = this.nextLockToken()
    await this.locks.acquireCharLock(charName, {
      accountName,
      state: 'admin_maintenance',
      owner: 'admin_maintenance',
      bootId: this.bootId,
      lockToken: token,
      acquiredAt: this.clock.nowMs(),
    })
    try {
      return await fn()
    } finally {
      await this.locks.releaseCharLock(charName, token)
    }
  }

  private toView(meta: RealmCharacterMeta): CharacterSummaryView {
    return {
      meta,
      summary: jsonToCharSummary(meta.summary),
      summaryJson: meta.summary,
    }
  }

  /** Creates a new Level-1 1.13c character with validated starter `.d2s` and atomic cap check. */
  async createCharacter(
    accountName: string,
    spec: CreateRealmCharacterInput,
  ): Promise<CharacterFullView> {
    const name = typeof spec.name === 'string' ? spec.name : ''
    if (!validateRealmCharName_6FC4A110_113c(name)) {
      throw new RealmDomainError(
        'INVALID_CHARACTER_NAME',
        'Character name must be 1–15 ASCII letters with at most one internal separator (\', -, _)',
        400,
      )
    }
    const rawClass = spec.classId
    if (typeof rawClass !== 'number' || !Number.isInteger(rawClass) || rawClass < 0 || rawClass > 6) {
      throw new RealmDomainError(
        'INVALID_CHARACTER_CLASS',
        `Invalid character class ${String(rawClass)} (expected 0..6)`,
        400,
      )
    }
    const expansion = spec.expansion !== false
    const hardcore = spec.hardcore === true
    const ladder = spec.ladder === true
    if (this.enforceClassicClassRestriction && !expansion && rawClass >= 5) {
      throw new RealmDomainError(
        'INVALID_CHARACTER_CLASS',
        'Druid and Assassin require Expansion mode',
        400,
      )
    }

    const nowMs = this.clock.nowMs()
    const timestampSec = Math.floor(nowMs / 1000) >>> 0
    const d2sBytes = buildStarterRealmD2s113c({
      name,
      classId: rawClass,
      expansion,
      hardcore,
      ladder,
      mapSeed: this.nextMapSeed(),
      timestampSec,
      tables: this.tables,
    })
    const summary = extractCharSummaryFromD2s(d2sBytes, this.tables)
    const summaryJson = charSummaryToJson(summary)
    const meta: RealmCharacterMeta = {
      charName: name,
      accountName,
      createdAt: nowMs,
      updatedAt: nowMs,
      playerInfoFileTime: unixSecondsToWindowsFileTime(timestampSec),
      summary: summaryJson,
    }
    const created = await this.characters.create(meta, d2sBytes, {
      maxCharsPerAccount: this.maxCharsPerAccount,
    })
    return {
      meta: created.meta,
      summary,
      summaryJson,
      d2sBytes: created.d2sBytes,
    }
  }

  /** Lists all characters belonging to `accountName` with both binary and JSON summaries. */
  async listCharacters(accountName: string): Promise<readonly CharacterSummaryView[]> {
    const metas = await this.characters.listByAccount(accountName)
    return metas.map((m) => this.toView(m))
  }

  /** Loads a character record and raw `.d2s` save by name (case-insensitive). */
  async getCharacter(charName: string): Promise<CharacterFullView | null> {
    const rec = await this.characters.get(charName)
    if (rec === null) return null
    const summary = extractCharSummaryFromD2s(rec.d2sBytes, this.tables)
    return {
      meta: rec.meta,
      summary,
      summaryJson: charSummaryToJson(summary),
      d2sBytes: rec.d2sBytes,
    }
  }

  /** Loads character summary metadata without requiring full `.d2s` decode. */
  async getCharacterSummary(charName: string): Promise<CharacterSummaryView | null> {
    const meta = await this.characters.getMeta(charName)
    if (meta === null) return null
    return this.toView(meta)
  }

  /** Selects a character owned by `accountName` atomically without clobbering concurrent saves. */
  async selectCharacter(
    accountName: string,
    charName: string,
    sessionToken?: string,
  ): Promise<CharacterSummaryView> {
    const nowMs = this.clock.nowMs()
    let updated: RealmCharacterMeta
    if (this.characters.touchSelectedAt !== undefined) {
      updated = await this.characters.touchSelectedAt(charName, accountName, nowMs)
    } else {
      const existing = await this.characters.getMeta(charName)
      if (existing === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      if (canonicalRealmKey(existing.accountName) !== canonicalRealmKey(accountName)) {
        throw new RealmDomainError(
          'FORBIDDEN',
          `Character "${charName}" does not belong to account "${accountName}"`,
          403,
        )
      }
      updated = await this.characters.updateMeta({ ...existing, selectedAt: nowMs })
    }
    if (this.sessions !== undefined && sessionToken !== undefined) {
      await this.sessions.setSelectedCharacter(sessionToken, updated.charName)
    }
    return this.toView(updated)
  }

  /** Deletes a character owned by `accountName`; rejects with `CHARACTER_LOCKED` if locked. */
  async deleteCharacter(accountName: string, charName: string): Promise<boolean> {
    const existing = await this.characters.getMeta(charName)
    if (existing === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    if (canonicalRealmKey(existing.accountName) !== canonicalRealmKey(accountName)) {
      throw new RealmDomainError(
        'FORBIDDEN',
        `Character "${charName}" does not belong to account "${accountName}"`,
        403,
      )
    }
    return this.withMaintenanceLock(existing.charName, existing.accountName, async () => {
      // Re-verify existence & ownership under exclusive maintenance lock to prevent TOCTOU.
      const current = await this.characters.getMeta(existing.charName)
      if (current === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      if (canonicalRealmKey(current.accountName) !== canonicalRealmKey(accountName)) {
        throw new RealmDomainError(
          'FORBIDDEN',
          `Character "${charName}" does not belong to account "${accountName}"`,
          403,
        )
      }
      return this.characters.delete(current.charName)
    })
  }

  /**
   * Upgrades a Classic character to Expansion (`statusFlags |= 0x20`, adding `'jf'` and `'kf'`
   * Expansion tail sections and rewriting header `fileSize` + rotating checksum).
   * Rejects if locked (`CHARACTER_LOCKED`) or already Expansion (`CHARACTER_ALREADY_EXPANSION`).
   */
  async upgradeCharacter(accountName: string, charName: string): Promise<CharacterFullView> {
    const existingMeta = await this.characters.getMeta(charName)
    if (existingMeta === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    if (canonicalRealmKey(existingMeta.accountName) !== canonicalRealmKey(accountName)) {
      throw new RealmDomainError(
        'FORBIDDEN',
        `Character "${charName}" does not belong to account "${accountName}"`,
        403,
      )
    }
    return this.withMaintenanceLock(existingMeta.charName, existingMeta.accountName, async () => {
      const record = await this.characters.get(existingMeta.charName)
      if (record === null) {
        throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
      }
      if (canonicalRealmKey(record.meta.accountName) !== canonicalRealmKey(accountName)) {
        throw new RealmDomainError(
          'FORBIDDEN',
          `Character "${charName}" does not belong to account "${accountName}"`,
          403,
        )
      }
      const decoded = validateRealmD2sBytes(record.d2sBytes, this.tables)
      if ((decoded.statusFlags & 0x20) !== 0) {
        throw new RealmDomainError(
          'CHARACTER_ALREADY_EXPANSION',
          `Character "${record.meta.charName}" is already an Expansion character`,
          409,
        )
      }
      const nowMs = this.clock.nowMs()
      const nextStatus = (decoded.statusFlags | 0x20) & 0xff
      const upgradedBytes = writeD2sSave113c(
        {
          ...decoded,
          statusFlags: nextStatus,
          isExpansion: true,
          lastPlayedTimestamp: Math.floor(nowMs / 1000) >>> 0,
        },
        this.tables,
      )
      validateRealmD2sBytes(upgradedBytes, this.tables)
      const summary = extractCharSummaryFromD2s(upgradedBytes, this.tables)
      const summaryJson = charSummaryToJson(summary)
      const saved = await this.characters.saveD2s(
        record.meta.charName,
        upgradedBytes,
        summaryJson,
        'upgrade',
        nowMs,
      )
      return {
        meta: saved.meta,
        summary,
        summaryJson,
        d2sBytes: upgradedBytes,
      }
    })
  }

  /** Exports raw `.d2s` bytes for a character (throws `CHARACTER_NOT_FOUND` if missing). */
  async exportD2s(charName: string): Promise<RealmCharacterRecord> {
    const rec = await this.characters.get(charName)
    if (rec === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    return rec
  }

  /**
   * Validates and imports a replacement `.d2s` save for an existing character.
   * Rejects with `CHARACTER_LOCKED` unless the caller holds the active `admin_maintenance` lock
   * (`options.adminLockToken`) or the character is unlocked (in which case a maintenance lock is
   * acquired for the duration of the write).
   */
  async importD2s(
    charName: string,
    d2sBytes: Uint8Array,
    options?: ImportCharacterD2sOptions,
  ): Promise<CharacterSummaryView & { readonly backupVersionId: string | null }> {
    const existing = await this.characters.getMeta(charName)
    if (existing === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    const decoded = validateRealmD2sBytes(d2sBytes, this.tables)
    if (
      options?.allowNameMismatch !== true &&
      canonicalRealmKey(decoded.name) !== canonicalRealmKey(existing.charName)
    ) {
      throw new RealmDomainError(
        'BAD_REQUEST',
        `.d2s embedded character name "${decoded.name}" does not match target "${existing.charName}"`,
        400,
      )
    }

    const performWrite = async (): Promise<
      CharacterSummaryView & { readonly backupVersionId: string | null }
    > => {
      const summary = extractCharSummaryFromD2s(d2sBytes, this.tables)
      const summaryJson = charSummaryToJson(summary)
      const res = await this.characters.saveD2s(
        existing.charName,
        d2sBytes,
        summaryJson,
        options?.reason ?? 'admin_import',
        this.clock.nowMs(),
      )
      return {
        meta: res.meta,
        summary,
        summaryJson,
        backupVersionId: res.backupVersionId,
      }
    }

    if (options?.adminLockToken !== undefined) {
      const activeLock = await this.locks.getCharLock(existing.charName)
      if (
        activeLock === null ||
        activeLock.state !== 'admin_maintenance' ||
        activeLock.lockToken !== options.adminLockToken
      ) {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${existing.charName}" requires matching active admin_maintenance lock`,
          409,
        )
      }
      return performWrite()
    }

    return this.withMaintenanceLock(existing.charName, existing.accountName, performWrite)
  }

  /** Lists rotated backup snapshots (newest first) for a character. */
  async listBackups(charName: string): Promise<readonly RealmBackupInfo[]> {
    return this.characters.listBackups(charName)
  }

  /**
   * Rolls back a character's live `.d2s` save to a retained backup snapshot under exclusive
   * `admin_maintenance` lock (either caller-held `adminLockToken` or freshly acquired/released).
   */
  async restoreBackup(
    charName: string,
    versionId: string,
    adminLockToken?: string,
  ): Promise<CharacterSummaryView & { readonly backupVersionId: string | null }> {
    const existing = await this.characters.getMeta(charName)
    if (existing === null) {
      throw new RealmDomainError('CHARACTER_NOT_FOUND', `Character "${charName}" not found`, 404)
    }
    const performRestore = async (): Promise<
      CharacterSummaryView & { readonly backupVersionId: string | null }
    > => {
      const res = await this.characters.restoreBackup(
        existing.charName,
        versionId,
        this.clock.nowMs(),
      )
      return {
        meta: res.meta,
        summary: jsonToCharSummary(res.meta.summary),
        summaryJson: res.meta.summary,
        backupVersionId: res.backupVersionId,
      }
    }
    if (adminLockToken !== undefined) {
      const activeLock = await this.locks.getCharLock(existing.charName)
      if (
        activeLock === null ||
        activeLock.state !== 'admin_maintenance' ||
        activeLock.lockToken !== adminLockToken
      ) {
        throw new RealmDomainError(
          'CHARACTER_LOCKED',
          `Character "${existing.charName}" requires matching active admin_maintenance lock`,
          409,
        )
      }
      return performRestore()
    }
    return this.withMaintenanceLock(existing.charName, existing.accountName, performRestore)
  }
}
