/**
 * Per-`(Memory113c, pGame)` callback registry for `D2Game.dll` v1.13c realm engine callbacks
 * dispatched through `[0x6FD31C3C]` (`+0x04`, `+0x0C`, `+0x14`, `+0x28`, `+0x2C`, `+0x38`).
 *
 * Pure registry helper: performs zero memory reads/writes and zero VA trace hits.
 */
import type { Memory113c } from '../mem/sparse-memory.ts'

export interface RealmKernelCallbacks113c {
  readonly onInitGameData34?: (m: Memory113c, nZero: number) => number
  readonly onSavePlayerData0C?: (
    m: Memory113c,
    pTimestamp: number,
    szCharNamePtr: number,
    szAccountNamePtr: number,
    pPacketBuf: number,
    nTotalSize: number,
    dwPlayerData: number,
  ) => void
  readonly onSaveUnchanged38?: (
    m: Memory113c,
    pTimestamp: number,
    szCharNamePtr: number,
    szAccountNamePtr: number,
  ) => void
  readonly onEnterGame14?: (
    m: Memory113c,
    wGameId: number,
    szCharNamePtr: number,
    dwClassId: number,
    dwLevel: number,
    wStatus: number,
  ) => void
  readonly onLeaveGame04?: (
    m: Memory113c,
    pfnLeaveGame: number,
    pField68: number,
    wGameId: number,
    dwClassId: number,
    dwBaseLevel: number,
    dwBaseExpLo: number,
    dwBaseExpHi: number,
    wClientFlags0A: number,
    szCharNamePtr: number,
    szPortraitDescPtr: number,
    dwField178: number,
    szAccountNamePtr: number,
    dwField60: number,
    pField190: number,
  ) => void
  readonly onUpdateLadder28?: (
    m: Memory113c,
    szCharNamePtr: number,
    dwClassId: number,
    dwLevel: number,
    dwExp: number,
    nZero: number,
    wClientFlag0A: number,
    pField190: number,
  ) => void
  readonly onLevelUp2C?: (
    m: Memory113c,
    pfnCallback: number,
    wGameId: number,
    pPlayerNamePtr: number,
    nClass: number,
    nNewLevel: number,
  ) => void
}

const realmKernelCallbacksByMem113c = new WeakMap<
  Memory113c,
  Map<number, RealmKernelCallbacks113c>
>()

export function registerRealmKernelCallbacks113c(
  m: Memory113c,
  pGame: number,
  hooks: RealmKernelCallbacks113c | null,
): void {
  const gameKey = pGame >>> 0
  if (gameKey === 0) return
  let byGame = realmKernelCallbacksByMem113c.get(m)
  if (hooks === null) {
    if (byGame !== undefined) {
      byGame.delete(gameKey)
      if (byGame.size === 0) {
        realmKernelCallbacksByMem113c.delete(m)
      }
    }
    return
  }
  if (byGame === undefined) {
    byGame = new Map()
    realmKernelCallbacksByMem113c.set(m, byGame)
  }
  byGame.set(gameKey, hooks)
}

export function getRealmKernelCallbacks113c(
  m: Memory113c,
  pGame: number,
): RealmKernelCallbacks113c | undefined {
  const gameKey = pGame >>> 0
  if (gameKey === 0) return undefined
  return realmKernelCallbacksByMem113c.get(m)?.get(gameKey)
}
