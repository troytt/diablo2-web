/**
 * Loads and validates the real-DLL-proven F1..F2 pre-boot exemption registry
 * (`docs/oracle/k6-coverage/preboot-f1-f2-exemptions.json`) for all 34 [K6] scenarios
 * (`k6`, `k6-s2`, `k6-s3`, `k6-s2c`, `k6-s4`).
 *
 * Invariant enforced at runtime:
 * - Every exempted VA for a scenario MUST exist in `<scenario>.coverage.ndjson.gz` with
 *   `firstFrame <= bootFrame` (2), proving it ran only during pre-boot F1..F2 setup before
 *   `snap-f002.ndjson.gz` was captured and never during stepped frames F3..lastGoldenFrame.
 * - Zero stepped F3+ runtime gaps (`d2CommonUnexemptedGap === 0 && d2GameUnexemptedGap === 0`)
 *   are permitted across all 34 scenarios.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Coverage113c } from '../kern-replay/gap-report.ts'
import { REPO_ROOT_113C, manifestKey113c } from '../kern-replay/replay-113c.ts'

export interface K6PrebootScenarioEntry113c {
  readonly suite: 'k6' | 'k6-s2' | 'k6-s3' | 'k6-s2c' | 'k6-s4'
  readonly frames: number
  readonly d2CommonPrebootOnlyVas: readonly string[]
  readonly d2GamePrebootOnlyVas: readonly string[]
}

export interface K6PrebootExemptionsFile113c {
  readonly schema: 'd2kern-113c-k6-preboot-exemptions-v1'
  readonly bootFrame: number
  readonly policy: string
  readonly scenarios: Readonly<Record<string, K6PrebootScenarioEntry113c>>
  readonly vaMetadata: Readonly<Record<string, { readonly symbol: string; readonly reason: string }>>
}

export interface K6SteppedRuntimeExecSummary113c {
  readonly d2CommonDll: number
  readonly d2GameDll: number
  readonly d2CommonSteppedDll: number
  readonly d2GameSteppedDll: number
  readonly d2CommonTs: number
  readonly d2GameTs: number
  readonly d2CommonRawGap: number
  readonly d2GameRawGap: number
  readonly d2CommonUnexemptedGap: number
  readonly d2GameUnexemptedGap: number
  readonly d2CommonPrebootExemptedGap: number
  readonly d2GamePrebootExemptedGap: number
  readonly missingSteppedD2CommonVas: readonly string[]
  readonly missingSteppedD2GameVas: readonly string[]
  readonly missingPrebootD2CommonVas: readonly string[]
  readonly missingPrebootD2GameVas: readonly string[]
}

export const K6_PREBOOT_EXEMPTIONS_PATH_113C = join(
  REPO_ROOT_113C,
  'docs/oracle/k6-coverage/preboot-f1-f2-exemptions.json',
)

export const K6_PREBOOT_EXEMPTIONS_FREEZE_113C = {
  schema: 'd2kern-113c-k6-preboot-exemptions-v1',
  bootFrame: 2,
  scenarioCount: 34,
  totalEntryCount: 1008,
  d2CommonEntryCount: 591,
  d2GameEntryCount: 417,
  uniqueVaCount: 194,
  uniqueD2CommonVaCount: 131,
  uniqueD2GameVaCount: 63,
  vaMetadataCount: 194,
  rawSha256: '1e049b00b4be3a0fea31a0fade1ae360c41ddbce49b0d6e70646ad92b99a5090',
  canonicalSha256: 'ab710ffa40c6b0e400db3eac9193729290f841152651d9ae5fb37a2077c54f60',
} as const

export interface K6PrebootExemptionsFreezeReport113c {
  readonly schema: string
  readonly bootFrame: number
  readonly scenarioCount: number
  readonly totalEntryCount: number
  readonly d2CommonEntryCount: number
  readonly d2GameEntryCount: number
  readonly uniqueVaCount: number
  readonly uniqueD2CommonVaCount: number
  readonly uniqueD2GameVaCount: number
  readonly vaMetadataCount: number
  readonly rawSha256: string
  readonly canonicalSha256: string
}

export function canonicalizeJson113c(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson113c(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const k of keys) {
    const v = obj[k]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(k)}:${canonicalizeJson113c(v)}`)
  }
  return `{${parts.join(',')}}`
}

export function verifyK6PrebootExemptionsFreeze113c(
  rawJsonText: string,
): K6PrebootExemptionsFreezeReport113c {
  const rawSha256 = createHash('sha256').update(rawJsonText, 'utf8').digest('hex')
  const parsed = JSON.parse(rawJsonText) as Partial<K6PrebootExemptionsFile113c>
  const canonicalSha256 = createHash('sha256').update(canonicalizeJson113c(parsed), 'utf8').digest('hex')

  if (parsed.schema !== K6_PREBOOT_EXEMPTIONS_FREEZE_113C.schema) {
    throw new Error(
      `Preboot exemptions freeze violation: schema=${String(parsed.schema)} != ${K6_PREBOOT_EXEMPTIONS_FREEZE_113C.schema}`,
    )
  }
  if (parsed.bootFrame !== K6_PREBOOT_EXEMPTIONS_FREEZE_113C.bootFrame) {
    throw new Error(
      `Preboot exemptions freeze violation: bootFrame=${String(parsed.bootFrame)} != ${K6_PREBOOT_EXEMPTIONS_FREEZE_113C.bootFrame}`,
    )
  }
  if (!parsed.scenarios || typeof parsed.scenarios !== 'object' || Array.isArray(parsed.scenarios)) {
    throw new Error('Preboot exemptions freeze violation: missing scenarios object')
  }
  if (!parsed.vaMetadata || typeof parsed.vaMetadata !== 'object' || Array.isArray(parsed.vaMetadata)) {
    throw new Error('Preboot exemptions freeze violation: missing vaMetadata object')
  }

  const scenarioEntries = Object.entries(parsed.scenarios)
  const scenarioCount = scenarioEntries.length
  let d2CommonEntryCount = 0
  let d2GameEntryCount = 0
  const uniqueD2CommonVas = new Set<string>()
  const uniqueD2GameVas = new Set<string>()

  for (const [scenarioName, entry] of scenarioEntries) {
    if (!entry || !Array.isArray(entry.d2CommonPrebootOnlyVas) || !Array.isArray(entry.d2GamePrebootOnlyVas)) {
      throw new Error(`Preboot exemptions freeze violation: malformed scenario '${scenarioName}'`)
    }
    const seenC = new Set<string>()
    for (const va of entry.d2CommonPrebootOnlyVas) {
      if (typeof va !== 'string' || !va.startsWith('D2Common:')) {
        throw new Error(`Preboot exemptions freeze violation: invalid D2Common VA '${String(va)}' in '${scenarioName}'`)
      }
      if (seenC.has(va)) {
        throw new Error(`Preboot exemptions freeze violation: duplicate D2Common VA '${va}' in '${scenarioName}'`)
      }
      seenC.add(va)
      uniqueD2CommonVas.add(va)
      d2CommonEntryCount++
    }

    const seenG = new Set<string>()
    for (const va of entry.d2GamePrebootOnlyVas) {
      if (typeof va !== 'string' || !va.startsWith('D2Game:')) {
        throw new Error(`Preboot exemptions freeze violation: invalid D2Game VA '${String(va)}' in '${scenarioName}'`)
      }
      if (seenG.has(va)) {
        throw new Error(`Preboot exemptions freeze violation: duplicate D2Game VA '${va}' in '${scenarioName}'`)
      }
      seenG.add(va)
      uniqueD2GameVas.add(va)
      d2GameEntryCount++
    }
  }

  const totalEntryCount = d2CommonEntryCount + d2GameEntryCount
  const uniqueVas = new Set<string>([...uniqueD2CommonVas, ...uniqueD2GameVas])
  const vaMetadataEntries = Object.entries(parsed.vaMetadata)
  const vaMetadataCount = vaMetadataEntries.length

  for (const va of uniqueVas) {
    const meta = parsed.vaMetadata[va]
    if (!meta || typeof meta.symbol !== 'string' || meta.symbol.length === 0 || typeof meta.reason !== 'string' || meta.reason.length === 0) {
      throw new Error(`Preboot exemptions freeze violation: missing or invalid vaMetadata for '${va}'`)
    }
  }
  for (const [va] of vaMetadataEntries) {
    if (!uniqueVas.has(va)) {
      throw new Error(`Preboot exemptions freeze violation: unused extra vaMetadata key '${va}'`)
    }
  }

  const f = K6_PREBOOT_EXEMPTIONS_FREEZE_113C
  if (scenarioCount !== f.scenarioCount) {
    throw new Error(`Preboot exemptions freeze violation: scenarioCount=${scenarioCount} != ${f.scenarioCount}`)
  }
  if (d2CommonEntryCount !== f.d2CommonEntryCount) {
    throw new Error(`Preboot exemptions freeze violation: d2CommonEntryCount=${d2CommonEntryCount} != ${f.d2CommonEntryCount}`)
  }
  if (d2GameEntryCount !== f.d2GameEntryCount) {
    throw new Error(`Preboot exemptions freeze violation: d2GameEntryCount=${d2GameEntryCount} != ${f.d2GameEntryCount}`)
  }
  if (totalEntryCount !== f.totalEntryCount) {
    throw new Error(`Preboot exemptions freeze violation: totalEntryCount=${totalEntryCount} != ${f.totalEntryCount}`)
  }
  if (uniqueD2CommonVas.size !== f.uniqueD2CommonVaCount) {
    throw new Error(`Preboot exemptions freeze violation: uniqueD2CommonVaCount=${uniqueD2CommonVas.size} != ${f.uniqueD2CommonVaCount}`)
  }
  if (uniqueD2GameVas.size !== f.uniqueD2GameVaCount) {
    throw new Error(`Preboot exemptions freeze violation: uniqueD2GameVaCount=${uniqueD2GameVas.size} != ${f.uniqueD2GameVaCount}`)
  }
  if (uniqueVas.size !== f.uniqueVaCount) {
    throw new Error(`Preboot exemptions freeze violation: uniqueVaCount=${uniqueVas.size} != ${f.uniqueVaCount}`)
  }
  if (vaMetadataCount !== f.vaMetadataCount) {
    throw new Error(`Preboot exemptions freeze violation: vaMetadataCount=${vaMetadataCount} != ${f.vaMetadataCount}`)
  }
  if (canonicalSha256 !== f.canonicalSha256) {
    throw new Error(
      `Preboot exemptions freeze violation: canonicalSha256=${canonicalSha256} != ${f.canonicalSha256}`,
    )
  }
  if (rawSha256 !== f.rawSha256) {
    throw new Error(
      `Preboot exemptions freeze violation: rawSha256=${rawSha256} != ${f.rawSha256}`,
    )
  }

  return {
    schema: parsed.schema,
    bootFrame: parsed.bootFrame,
    scenarioCount,
    totalEntryCount,
    d2CommonEntryCount,
    d2GameEntryCount,
    uniqueVaCount: uniqueVas.size,
    uniqueD2CommonVaCount: uniqueD2CommonVas.size,
    uniqueD2GameVaCount: uniqueD2GameVas.size,
    vaMetadataCount,
    rawSha256,
    canonicalSha256,
  }
}

let cachedExemptions113c: K6PrebootExemptionsFile113c | null = null

export function loadK6PrebootExemptions113c(): K6PrebootExemptionsFile113c {
  if (cachedExemptions113c === null) {
    const raw = readFileSync(K6_PREBOOT_EXEMPTIONS_PATH_113C, 'utf8')
    verifyK6PrebootExemptionsFreeze113c(raw)
    cachedExemptions113c = JSON.parse(raw) as K6PrebootExemptionsFile113c
  }
  return cachedExemptions113c
}

export function computeK6SteppedRuntimeExecSummary113c(
  scenarioName: string,
  cov: Coverage113c,
  tsExecutedVas: readonly string[],
  bootFrame = 2,
): K6SteppedRuntimeExecSummary113c {
  const reg = loadK6PrebootExemptions113c()
  const entry = reg.scenarios[scenarioName]
  if (entry === undefined) {
    throw new Error(`Missing scenario '${scenarioName}' in ${K6_PREBOOT_EXEMPTIONS_PATH_113C}`)
  }
  if (reg.bootFrame !== bootFrame) {
    throw new Error(`Exemption bootFrame mismatch: file=${reg.bootFrame}, caller=${bootFrame}`)
  }

  const firstFrameByKey = new Map<string, number>()
  let d2CommonDll = 0
  let d2GameDll = 0
  for (const h of cov.hits) {
    const key = manifestKey113c(h.module, h.va)
    firstFrameByKey.set(key, h.firstFrame)
    if (h.module === 'D2Common') d2CommonDll++
    else if (h.module === 'D2Game') d2GameDll++
  }

  const exemptCommon = new Set<string>()
  for (const va of entry.d2CommonPrebootOnlyVas) {
    const ff = firstFrameByKey.get(va)
    if (ff === undefined) {
      throw new Error(`${scenarioName}: exempted preboot VA ${va} not found in coverage`)
    }
    if (ff > bootFrame) {
      throw new Error(`${scenarioName}: illegal exemption for stepped VA ${va} (firstFrame=${ff} > ${bootFrame})`)
    }
    if (reg.vaMetadata[va] === undefined) {
      throw new Error(`${scenarioName}: exempted VA ${va} missing vaMetadata reason`)
    }
    exemptCommon.add(va)
  }

  const exemptGame = new Set<string>()
  for (const va of entry.d2GamePrebootOnlyVas) {
    const ff = firstFrameByKey.get(va)
    if (ff === undefined) {
      throw new Error(`${scenarioName}: exempted preboot VA ${va} not found in coverage`)
    }
    if (ff > bootFrame) {
      throw new Error(`${scenarioName}: illegal exemption for stepped VA ${va} (firstFrame=${ff} > ${bootFrame})`)
    }
    if (reg.vaMetadata[va] === undefined) {
      throw new Error(`${scenarioName}: exempted VA ${va} missing vaMetadata reason`)
    }
    exemptGame.add(va)
  }

  const tsSet = new Set(tsExecutedVas)
  let d2CommonTs = 0
  let d2GameTs = 0
  for (const k of tsSet) {
    if (k.startsWith('D2Common:')) d2CommonTs++
    else if (k.startsWith('D2Game:')) d2GameTs++
  }

  const missingSteppedD2CommonVas: string[] = []
  const missingSteppedD2GameVas: string[] = []
  const missingPrebootD2CommonVas: string[] = []
  const missingPrebootD2GameVas: string[] = []

  for (const h of cov.hits) {
    const key = manifestKey113c(h.module, h.va)
    if (tsSet.has(key)) continue
    if (h.module === 'D2Common') {
      if (exemptCommon.has(key)) missingPrebootD2CommonVas.push(key)
      else missingSteppedD2CommonVas.push(key)
    } else if (h.module === 'D2Game') {
      if (exemptGame.has(key)) missingPrebootD2GameVas.push(key)
      else missingSteppedD2GameVas.push(key)
    }
  }

  missingSteppedD2CommonVas.sort()
  missingSteppedD2GameVas.sort()
  missingPrebootD2CommonVas.sort()
  missingPrebootD2GameVas.sort()

  return {
    d2CommonDll,
    d2GameDll,
    d2CommonSteppedDll: d2CommonDll - exemptCommon.size,
    d2GameSteppedDll: d2GameDll - exemptGame.size,
    d2CommonTs,
    d2GameTs,
    d2CommonRawGap: missingSteppedD2CommonVas.length + missingPrebootD2CommonVas.length,
    d2GameRawGap: missingSteppedD2GameVas.length + missingPrebootD2GameVas.length,
    d2CommonUnexemptedGap: missingSteppedD2CommonVas.length,
    d2GameUnexemptedGap: missingSteppedD2GameVas.length,
    d2CommonPrebootExemptedGap: missingPrebootD2CommonVas.length,
    d2GamePrebootExemptedGap: missingPrebootD2GameVas.length,
    missingSteppedD2CommonVas,
    missingSteppedD2GameVas,
    missingPrebootD2CommonVas,
    missingPrebootD2GameVas,
  }
}
