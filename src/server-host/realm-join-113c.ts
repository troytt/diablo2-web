/**
 * Closed-realm (`bGameType = 0`, host callback table registered) join rules of `D2Game.dll` 1.13c.
 *
 * Pure host-side helpers used by `D2gsKernelBridge113c` when it is driven by a realm host
 * (`realmHost` option). Each helper mirrors one routine of the original binary; evidence is in
 * `kb/network/d2game-realm-host-interface-113c.md` (sections 4 and 5).
 */

/** 64-bit `FILETIME` split into its two little-endian dwords. */
export interface RealmFileTime113c {
  readonly lo: number
  readonly hi: number
}

/** Result of the realm host's `FindPlayerToken` callback (table slot `+0x18`, site `0x6FC4A820`). */
export interface D2gsRealmPlayerToken113c {
  /** Account name, stored at `pClient + 0x1D` (at most 15 characters). */
  readonly accountName: string
  /** Opaque host value stored at `pClient + 0x60`; must be echoed when the save is delivered. */
  readonly playerData: number
}

/** Arguments of the realm host's `EnterGame` callback (slot `+0x14`, site `0x6FC4DB95`). */
export interface D2gsRealmEnterGameInfo113c {
  readonly gameId: number
  readonly charName: string
  readonly charClass: number
  readonly level: number
  /** Character status word (`pClient + 0x0A`): `0x04` hardcore, `0x20` expansion, `0x40` ladder. */
  readonly status: number
}

/** Arguments of the realm host's `LeaveGame` callback (slot `+0x04`, sites `0x6FC6BB75` / `0x6FC6BCB5`). */
export interface D2gsRealmLeaveGameInfo113c {
  readonly gameId: number
  readonly clientId: number
  readonly charName: string
  readonly accountName: string
  /** `0` when the client left before a player unit existed (`0x6FC6BCB5`). */
  readonly charClass: number
  readonly level: number
  readonly experience: number
  readonly status: number
  readonly playerData: number
  /** `pClient + 0x178`: the character was requested from the host and has to be unlocked. */
  readonly locked: boolean
  /** `pClient + 0x190`: the player-info value given with the save. */
  readonly playerInfo: RealmFileTime113c
}

/** Arguments of the realm host's `SaveDatabaseCharacter` callback (slot `+0x0C`, site `0x6FC742EE`). */
export interface D2gsRealmSaveCharInfo113c {
  /** Per-client game data dword (`pClient + 0x68` / `pTimestamp`). */
  readonly gameData: number
  readonly charName: string
  readonly accountName: string
  /** Wire save payload including the leading 2-byte little-endian total-length prefix (`size + 2`). */
  readonly prefixedBytes: Uint8Array
  /** Stripped `.d2s` image (`prefixedBytes.slice(2)`). */
  readonly d2sBytes: Uint8Array
  /** Opaque host value stored at `pClient + 0x60` (`dwPlayerData`). */
  readonly playerData: number
}

/** Arguments of the realm host's `SaveUnchanged` callback (slot `+0x38`, site `0x6FC74258`). */
export interface D2gsRealmSaveUnchangedInfo113c {
  /** Per-client game data dword (`pClient + 0x68` / `pTimestamp`). */
  readonly gameData: number
  readonly charName: string
  readonly accountName: string
}

/** Arguments of the realm host's `CloseGame` callback (slot `+0x00`, site `0x6FC4CEB2`). */
export interface D2gsRealmCloseGameInfo113c {
  readonly gameId: number
  /** `'D2XP'` (`0x44325850`) for expansion games, `'D2DV'` (`0x44324456`) for classic games. */
  readonly gameTag: 0x44325850 | 0x44324456
  /** Total players entered (`pGame + 0x90`). */
  readonly totalEnter: number
  /** Game lifetime in whole seconds (`trunc(dwGameFrame / 25)`). */
  readonly lifeSeconds: number
}

/** Arguments of the realm host's `UnlockDatabaseCharacter` callback (slot `+0x20`, site `0x6FC4BBC8`). */
export interface D2gsRealmUnlockCharInfo113c {
  /** Game data dword from `pGame + 0x20` (`setGameData()` return value). */
  readonly gameData: number
  readonly charName: string
  readonly accountName: string
}

/** Arguments of the realm host's `UpdateCharacterLadder` callback (slot `+0x28`, sites `0x6FC4C8F8` / `0x6FC4CA07`). */
export interface D2gsRealmLadderUpdateInfo113c {
  readonly charName: string
  readonly charClass: number
  readonly level: number
  readonly experience: number
  /** Character status word (`pClient + 0x0A`). */
  readonly status: number
  /** `pClient + 0x190`: player-info `FILETIME` supplied with the save. */
  readonly playerInfo: RealmFileTime113c
}

/** Arguments of the realm host's `UpdateGameInformation` level-up callback (slot `+0x2C`, site `0x6FD0B260+`). */
export interface D2gsRealmLevelUpInfo113c {
  readonly gameId: number
  readonly charName: string
  readonly charClass: number
  readonly level: number
}

/**
 * Realm host callbacks. The names follow the callback table of `D2Game.dll` (`[0x6FD31C3C]`).
 * All of them are invoked synchronously from `feedC2SPacket` / `stepFrame` / host bridge methods.
 */
export interface D2gsRealmHost113c {
  /**
   * Slot `+0x34`. Called during realm game creation (`#10044`); the returned dword is stored at
   * `pGame + 0x20` (`dwGameData`). Defaults to `0`.
   */
  setGameData?(): number
  /**
   * Slot `+0x18`. Called for `C2S 0x68` after the packet's own checks passed. Returning `null`
   * leaves the logon unanswered (the engine returns without sending anything).
   */
  findPlayerToken(charName: string, token: number, gameId: number): D2gsRealmPlayerToken113c | null
  /**
   * Slot `+0x08`. The client has been attached and has received `S2C 0x01` + `S2C 0x00`; the host
   * must answer with `D2gsKernelBridge113c.deliverRealmCharacter` (immediately or later).
   */
  getDatabaseCharacter(clientId: number, charName: string, accountName: string): void
  /**
   * Slot `+0x0C`. Called when a character's serialized `.d2s` changed compared to the cached copy
   * on `pClient + 0x17C` / `+0x18C`.
   */
  saveDatabaseCharacter?(info: D2gsRealmSaveCharInfo113c): void
  /**
   * Slot `+0x38`. Called instead of `saveDatabaseCharacter` when the regenerated `.d2s` matches
   * the cached copy byte-for-byte (ignoring volatile header fields `+0x0C/+0x30/+0x34/+0xAB`).
   */
  saveUnchanged?(info: D2gsRealmSaveUnchangedInfo113c): void
  /**
   * Slot `+0x20`. Called when client allocation fails after `findPlayerToken` succeeded (`0x6FC4BBC8`).
   */
  unlockDatabaseCharacter?(info: D2gsRealmUnlockCharInfo113c): void
  /**
   * Slot `+0x28`. Called during save-all passes in ladder games (`pGame + 0x74 != 0`).
   */
  updateCharacterLadder?(info: D2gsRealmLadderUpdateInfo113c): void
  /**
   * Slot `+0x2C`. Called when a player levels up (`PLAYER_LevelUp_6FD0B090`).
   */
  updateGameInformation?(info: D2gsRealmLevelUpInfo113c): void
  /**
   * Slot `+0x54`: ladder season start. A character flagged ladder (`0x40`) counts as a ladder
   * character only when its player-info `FILETIME` is strictly later than this value
   * (`0x6FD0BB23..0x6FD0BB55`). Defaults to `{ lo: 0, hi: 0 }`.
   */
  getLadderSeasonStart?(): RealmFileTime113c
  /** Slot `+0x14`. */
  enterGame?(info: D2gsRealmEnterGameInfo113c): void
  /** Slot `+0x04`. */
  leaveGame?(info: D2gsRealmLeaveGameInfo113c): void
  /** Slot `+0x00`. Called when the game closes (`0x6FC4CEB2`). */
  closeGame?(info: D2gsRealmCloseGameInfo113c): void
}

/** Character delivered by the realm host (`D2Game.#10035`, `0x6FC4D3B0`). */
export interface D2gsRealmCharacterDelivery113c {
  /** Complete `.d2s` image, or `null` to reject the client (`bReject` / zero total size). */
  readonly save: Uint8Array | null
  /** Must equal the `playerData` returned by `findPlayerToken` (checked at `0x6FC4D44B`). */
  readonly playerData: number
  /** Stored at `pClient + 0x190` / `+0x194`; compared against the ladder season start. */
  readonly playerInfo: RealmFileTime113c
}

/**
 * Internal join error -> wire code carried by `S2C 0xB4` (`D2Game:0x6FD19F68`, translated at
 * `0x6FD0DD59`; an out-of-range internal code uses index `1`).
 */
export const REALM_JOIN_ERROR_WIRE_CODES_6FD19F68_113C: readonly number[] = [
  0x00, 0x0e, 0x09, 0x0e, 0x09, 0x0e, 0x0e, 0x01, 0x18, 0x17, 0x15, 0x14, 0x13, 0x11, 0x12, 0x02,
  0x03, 0x0b, 0x04, 0x05, 0x07, 0x08, 0x0a, 0x0a, 0x0e, 0x1a, 0x19,
]

export function translateJoinErrorToWire_6FD0DD59_113c(internalCode: number): number {
  const idx =
    Number.isInteger(internalCode) &&
    internalCode >= 0 &&
    internalCode < REALM_JOIN_ERROR_WIRE_CODES_6FD19F68_113C.length
      ? internalCode
      : 1
  return REALM_JOIN_ERROR_WIRE_CODES_6FD19F68_113C[idx]!
}

/** `KERNEL32.CompareFileTime`: `-1`, `0` or `1` for an unsigned 64-bit comparison. */
export function compareFileTime113c(a: RealmFileTime113c, b: RealmFileTime113c): -1 | 0 | 1 {
  const aHi = a.hi >>> 0
  const bHi = b.hi >>> 0
  if (aHi !== bHi) return aHi < bHi ? -1 : 1
  const aLo = a.lo >>> 0
  const bLo = b.lo >>> 0
  if (aLo !== bLo) return aLo < bLo ? -1 : 1
  return 0
}

export interface RealmStatusCheckInput113c {
  /** `.d2s` status word (`save + 0x24`): flags in the low byte, progression in bits `8..12`. */
  readonly statusWord: number
  /** `pGame + 0x70`. */
  readonly gameExpansion: boolean
  /** `pGame + 0x74`. */
  readonly gameLadder: boolean
  /** Bit `0x800` of the game's arena flags (`[[pGame + 0x1D28] + 8]`). */
  readonly gameHardcore: boolean
  /** `pGame + 0x6D`. */
  readonly difficulty: number
  /**
   * `true` when a host callback table is registered (`[0x6FD31C40]`); enables the ladder checks.
   * Without it a ladder flag on the character is ignored by this routine.
   */
  readonly realm: boolean
  /** `pClient + 0x190` (realm only). */
  readonly playerInfo: RealmFileTime113c
  /** Value produced by callback slot `+0x54` (realm only). */
  readonly ladderSeasonStart: RealmFileTime113c
}

/**
 * `D2Game:0x6FD0BAF0` - validates a character's status word against the game it is joining.
 * Returns the internal error code (`0` = accepted); translate with
 * `translateJoinErrorToWire_6FD0DD59_113c` before sending `S2C 0xB4`.
 */
export function validateCharacterStatusForGame_6FD0BAF0_113c(
  input: RealmStatusCheckInput113c,
): number {
  const status = input.statusWord & 0xffff
  const charExpansion = (status & 0x20) !== 0
  if (charExpansion) {
    if (!input.gameExpansion) return 0x08
  } else if (input.gameExpansion) {
    return 0x09
  }
  if (input.realm) {
    const ladderChar =
      (status & 0x40) !== 0 && compareFileTime113c(input.playerInfo, input.ladderSeasonStart) > 0
    if (ladderChar) {
      if (!input.gameLadder) return 0x19
    } else if (input.gameLadder) {
      return 0x1a
    }
  }
  if ((status & 0x04) !== 0) {
    if ((status & 0x08) !== 0) return 0x0a
    if (!input.gameHardcore) return 0x0b
  } else if (input.gameHardcore) {
    return 0x0c
  }
  const progression = (status >>> 8) & 0x1f
  if (input.difficulty > 1) {
    const ok = charExpansion ? progression >= 0x0a : progression >= 8
    if (!ok) return 0x0e
  } else if (input.difficulty > 0) {
    const ok = charExpansion ? progression >= 5 : progression >= 4
    if (!ok) return 0x0d
  }
  return 0
}

/**
 * `D2Game:0x6FC4A110` (jump table `0x6FC4A15C`, class table `0x6FC4A16C..0x6FC4A1E6`):
 * validates a closed-realm character name before `FindPlayerToken`.
 *
 * Exact binary rules (default `maxLen = 16`, i.e. 1..15 ASCII characters plus NUL terminator):
 * - length `1..(maxLen - 1)` ASCII bytes (must hit NUL strictly before index `maxLen`);
 * - allowed letters: `A-Z` (`0x41..0x5A`), `a-z` (`0x61..0x7A`);
 * - allowed separators: `'` (`0x27`), `-` (`0x2D`), `_` (`0x5F`) — at most ONE in the entire name,
 *   never as the first character and never as the last character;
 * - digits (`0-9`), spaces, high bytes (`>= 0x80`), NUL bytes, and all other punctuation are rejected.
 */
export function validateRealmCharName_6FC4A110_113c(name: string, maxLen = 16): boolean {
  if (!Number.isInteger(maxLen) || maxLen <= 1) return false
  const len = name.length
  if (len === 0 || len >= maxLen) return false
  let sepSeen = false
  for (let i = 0; i < len; i++) {
    const ch = name.charCodeAt(i)
    if ((ch >= 0x41 && ch <= 0x5a) || (ch >= 0x61 && ch <= 0x7a)) {
      continue
    }
    if (ch === 0x27 || ch === 0x2d || ch === 0x5f) {
      if (sepSeen || i === 0 || i === len - 1) return false
      sepSeen = true
      continue
    }
    return false
  }
  return true
}

/** Empty-game linger limit in milliseconds (`D2Game.#10024` `0x6FC4DFB6`: `0x493E0` = 5 min). */
export const REALM_EMPTY_GAME_LINGER_MS = 300_000
/** Exclusive lower frame bound for instant empty-game close (`D2Game.#10024` `0x6FC4DFC3`: `0x5DC` = 60 s). */
export const REALM_EMPTY_GAME_INSTANT_CLOSE_MIN_FRAME = 1500
/** Exclusive upper frame bound for instant empty-game close (`D2Game.#10024` `0x6FC4DFCA`: `0x1D4C` = 5 min). */
export const REALM_EMPTY_GAME_INSTANT_CLOSE_MAX_FRAME = 7500

/**
 * `D2Game.#10024` (`0x6FC4DF92..0x6FC4DFE1`) empty-game lifetime rule:
 * - While `nClients !== 0`, resets `emptySinceMs` to `0` and keeps the game open.
 * - While `nClients === 0`, stamps `emptySinceMs = nowMs` if currently `0`, then closes when
 *   `(nowMs - emptySinceMs) > 300_000` (unsigned) OR `1500 < dwGameFrame < 7500` (signed).
 */
export function shouldCloseEmptyRealmGame_10024_113c(
  nClients: number,
  dwGameFrame: number,
  emptySinceMs: number,
  nowMs: number,
): { readonly close: boolean; readonly nextEmptySinceMs: number } {
  if ((nClients | 0) !== 0) {
    return { close: false, nextEmptySinceMs: 0 }
  }
  const nextEmptySinceMs = emptySinceMs === 0 ? nowMs : emptySinceMs
  let elapsedMs: number
  if (nowMs >= nextEmptySinceMs) {
    elapsedMs = nowMs - nextEmptySinceMs
  } else if (
    nowMs >= 0 &&
    nowMs <= 0xffffffff &&
    nextEmptySinceMs >= 0 &&
    nextEmptySinceMs <= 0xffffffff
  ) {
    // 32-bit `GetTickCount()` wraparound (`sub eax, edx; cmp eax, 0x493e0; ja`).
    elapsedMs = ((nowMs >>> 0) - (nextEmptySinceMs >>> 0)) >>> 0
  } else {
    elapsedMs = 0
  }
  if (elapsedMs > REALM_EMPTY_GAME_LINGER_MS) {
    return { close: true, nextEmptySinceMs }
  }
  const frame = dwGameFrame | 0
  if (
    frame > REALM_EMPTY_GAME_INSTANT_CLOSE_MIN_FRAME &&
    frame < REALM_EMPTY_GAME_INSTANT_CLOSE_MAX_FRAME
  ) {
    return { close: true, nextEmptySinceMs }
  }
  return { close: false, nextEmptySinceMs }
}
