/**
 * `#2071` (`[K8a-5]`) regression tests for the `D2Game:0x6FC4CA20`
 * (`GAME_StepActEnvironmentCycles113c`) parity fix uncovered during the Act 2 Group `A2G3`
 * Tainted Sun (`a2q3`) real-1.13c-DLL sweep
 * (`kb/quests/d2game-a2q3-tainted-sun-eclipse-env-0x53-113c.md`):
 *
 * 1. When Act 2 (`pGame->pAct[1]`) has an active Tainted Sun eclipse (`pEnv->bEclipse = 1`)
 *    and `ENV_StepCycle113c` fires, `GAME_StepActEnvironmentCycles113c` sends Act 2's own
 *    `ENV_GetCycleState` (`[0x53, u32 nCycleIdx, u32 dwTicks, u8 bEclipse=1]`) strictly to
 *    in-game clients with `pClient->nAct (+0x1AC) === 1` — never overwriting with `pAct[0]`
 *    or checking bogus `pClient + 0x16D`.
 * 2. Clients in Act 1 (`pClient->nAct === 0`) do not receive Act 2's eclipse `S2C 0x53`
 *    packet, and receive Act 1's own `S2C 0x53` (`bEclipse = 0`) when `pAct[0]` steps.
 * 3. Clients without a resolved player unit (`pUnit === 0`) do not receive `S2C 0x53`.
 */

import { describe, expect, it } from 'vitest'

import { ENV_InitEclipseEnvironment113c } from '../../../src/d2kern-113c/common/env.ts'
import { GAME_StepActEnvironmentCycles113c } from '../../../src/d2kern-113c/game/boot-init-gap-a-113c.ts'
import { SparseMemory113c } from '../../../src/d2kern-113c/mem/sparse-memory.ts'

function allocActWithEnv(m: SparseMemory113c, bEclipse: number): {
  readonly pAct: number
  readonly pEnv: number
} {
  const pAct = m.alloc(0x80)
  const pEnv = m.alloc(0x80)
  m.setU32(pAct + 0x04, pEnv)
  // dwCycleIndex (+0x00) = 2 (normal row 2: 0..160), nTimeOfDay (+0x04) = 0, dwTicks (+0x08) = 100,
  // dwCyclePeriod (+0x28) = 1, bEclipse (+0x30) = bEclipse, nPrevDegrees (+0x34) = 0.
  // Advancing dwTicks by +1 -> 101 (<= 160), |101 - 0| > 16 => ENV_StepCycle returns 1 without wrapping.
  m.setU32(pEnv + 0x00, 2)
  m.setU32(pEnv + 0x04, 0)
  m.setU32(pEnv + 0x08, 100)
  m.setU32(pEnv + 0x28, 1)
  m.setU32(pEnv + 0x30, bEclipse)
  m.setU32(pEnv + 0x34, 0)
  return { pAct, pEnv }
}

function allocClient(
  m: SparseMemory113c,
  opts: {
    readonly nAct: number
    readonly dwClientState: number
    readonly pUnit: number
    readonly wrongByte16d?: number
  },
): {
  readonly pClient: number
  readonly pQueue: number
} {
  const pClient = m.alloc(0x500)
  const pQueue = m.alloc(0x208)
  m.setU32(pClient + 0x04, opts.dwClientState)
  m.setU8(pClient + 0x16d, opts.wrongByte16d ?? 0)
  m.setU32(pClient + 0x174, opts.pUnit)
  m.setU8(pClient + 0x1ac, opts.nAct)
  m.setU32(pClient + 0x1b8, pQueue)
  m.setU32(pClient + 0x1bc, pQueue)
  // Bit 0 of pClient + 0x3D4 tells 0x6FC4CA20 to use pClient + 0x174 directly as pUnit.
  m.setU8(pClient + 0x3d4, 1)
  return { pClient, pQueue }
}

function readQueuedPackets(m: SparseMemory113c, pQueue: number): Uint8Array[] {
  const len = m.u32(pQueue + 0x00) >>> 0
  if (len === 0) return []
  const raw = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    raw[i] = m.u8((pQueue + 0x04 + i) >>> 0)
  }
  const out: Uint8Array[] = []
  for (let off = 0; off + 10 <= raw.length; off += 10) {
    out.push(raw.slice(off, off + 10))
  }
  return out
}

describe('[#2071] D2Game:0x6FC4CA20 GAME_StepActEnvironmentCycles113c per-act S2C 0x53 parity', () => {
  it('sends Act 2 eclipse S2C 0x53 (bEclipse=1) to nAct=1 clients and Act 1 non-eclipse S2C 0x53 (bEclipse=0) to nAct=0 clients', () => {
    const m = new SparseMemory113c()
    m.setU32(0x6fde9e1c, 0)
    const pGame = m.alloc(0x2000)

    const act0 = allocActWithEnv(m, 0)
    const act1 = allocActWithEnv(m, 0)
    // Activate Act 2 eclipse via real D2Common:0x6FD87CA0, then arm a step threshold.
    ENV_InitEclipseEnvironment113c(m, act1.pAct)
    m.setU32(act1.pEnv + 0x00, 1)
    m.setU32(act1.pEnv + 0x08, 0)
    m.setU32(act1.pEnv + 0x28, 1)
    // Force a cycle transition on next tick: nPrevDegrees = 100 -> |1 - 100| = 99 > 16.
    m.setU32(act1.pEnv + 0x34, 100)

    m.setU32(pGame + 0xbc + 0 * 4, act0.pAct)
    m.setU32(pGame + 0xbc + 1 * 4, act1.pAct)

    const pUnitAct1 = m.alloc(0x100)
    const pUnitAct2 = m.alloc(0x100)

    // Act 1 client intentionally sets bogus pClient + 0x16D = 1 to verify 0x6FC4CA20 ignores it.
    const clAct1 = allocClient(m, {
      nAct: 0,
      dwClientState: 4,
      pUnit: pUnitAct1,
      wrongByte16d: 1,
    })
    // Act 2 client intentionally leaves pClient + 0x16D = 0 and sets real pClient + 0x1AC = 1.
    const clAct2 = allocClient(m, {
      nAct: 1,
      dwClientState: 4,
      pUnit: pUnitAct2,
      wrongByte16d: 0,
    })
    // Act 2 client with no resolved pUnit must not receive S2C 0x53.
    const clNoUnit = allocClient(m, {
      nAct: 1,
      dwClientState: 4,
      pUnit: 0,
    })

    m.setU32(clAct1.pClient + 0x4a8, clAct2.pClient)
    m.setU32(clAct2.pClient + 0x4a8, clNoUnit.pClient)
    m.setU32(pGame + 0x88, clAct1.pClient)

    GAME_StepActEnvironmentCycles113c(m, pGame)

    const pktsAct1 = readQueuedPackets(m, clAct1.pQueue)
    const pktsAct2 = readQueuedPackets(m, clAct2.pQueue)
    const pktsNoUnit = readQueuedPackets(m, clNoUnit.pQueue)

    expect(pktsAct1).toHaveLength(1)
    expect(pktsAct1[0]![0]).toBe(0x53)
    expect(pktsAct1[0]![9]).toBe(0)

    expect(pktsAct2).toHaveLength(1)
    expect(pktsAct2[0]![0]).toBe(0x53)
    expect(pktsAct2[0]![9]).toBe(1)
    // Verify Act 2 payload carries Act 2's own dwTicks (1), not Act 1's (101).
    const act2Ticks =
      (pktsAct2[0]![5]! |
        (pktsAct2[0]![6]! << 8) |
        (pktsAct2[0]![7]! << 16) |
        (pktsAct2[0]![8]! << 24)) >>>
      0
    const act1Ticks =
      (pktsAct1[0]![5]! |
        (pktsAct1[0]![6]! << 8) |
        (pktsAct1[0]![7]! << 16) |
        (pktsAct1[0]![8]! << 24)) >>>
      0
    expect(act2Ticks).toBe(1)
    expect(act1Ticks).toBe(101)

    expect(pktsNoUnit).toHaveLength(0)
  })

  it('does not leak Act 2 eclipse S2C 0x53 to clients in another act when only Act 2 steps', () => {
    const m = new SparseMemory113c()
    m.setU32(0x6fde9e1c, 0)
    const pGame = m.alloc(0x2000)

    // Act 1 exists with bEclipse=0 but does NOT step (nPrevDegrees matches dwTicks/period).
    const act0 = allocActWithEnv(m, 0)
    m.setU32(act0.pEnv + 0x34, 101)

    // Act 2 has eclipse active and DOES step.
    const act1 = allocActWithEnv(m, 1)
    m.setU32(act1.pEnv + 0x00, 1)
    m.setU32(act1.pEnv + 0x08, 0)
    m.setU32(act1.pEnv + 0x28, 1)
    m.setU32(act1.pEnv + 0x34, 100)

    m.setU32(pGame + 0xbc + 0 * 4, act0.pAct)
    m.setU32(pGame + 0xbc + 1 * 4, act1.pAct)

    const pUnit0 = m.alloc(0x100)
    const pUnit1 = m.alloc(0x100)
    const clAct1 = allocClient(m, { nAct: 0, dwClientState: 4, pUnit: pUnit0 })
    const clAct2 = allocClient(m, { nAct: 1, dwClientState: 4, pUnit: pUnit1 })
    const clLoading = allocClient(m, { nAct: 1, dwClientState: 2, pUnit: pUnit1 })

    m.setU32(clAct1.pClient + 0x4a8, clAct2.pClient)
    m.setU32(clAct2.pClient + 0x4a8, clLoading.pClient)
    m.setU32(pGame + 0x88, clAct1.pClient)

    GAME_StepActEnvironmentCycles113c(m, pGame)

    expect(readQueuedPackets(m, clAct1.pQueue)).toHaveLength(0)
    expect(readQueuedPackets(m, clLoading.pQueue)).toHaveLength(0)

    const pktsAct2 = readQueuedPackets(m, clAct2.pQueue)
    expect(pktsAct2).toHaveLength(1)
    expect(Array.from(pktsAct2[0]!)).toEqual([0x53, 1, 0, 0, 0, 1, 0, 0, 0, 1])
  })
})
