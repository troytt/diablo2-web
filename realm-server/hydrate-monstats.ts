/**
 * Synchronously hydrates the externalized `monstats-113c-data.json` and
 * `canonical-drop-data.json` tables for standalone Node `realm-server` processes
 * and OS `node:worker_threads` game shards.
 *
 * Strictly erasable TypeScript (Boundary Rule 13).
 */

import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  hydrateCanonicalDropData,
  hydrateMonstats113cData,
  isCanonicalDropDataHydrated,
  isMonstats113cDataHydrated,
  type CanonicalDropDataPayload,
  type MonStats113cDataPayload,
} from '../src/server-host/index.ts'

const moduleDir = dirname(fileURLToPath(import.meta.url))
const monstatsJsonPath = resolve(moduleDir, '../src/common/units/monstats-113c-data.json')
const dropDataJsonPath = resolve(moduleDir, '../src/common/data/canonical-drop-data.json')

export function ensureRealmMonstatsHydrated(): void {
  if (!isCanonicalDropDataHydrated()) {
    const dropPayload = JSON.parse(
      readFileSync(dropDataJsonPath, 'utf8'),
    ) as CanonicalDropDataPayload
    hydrateCanonicalDropData(dropPayload)
  }
  if (!isMonstats113cDataHydrated()) {
    const payload = JSON.parse(readFileSync(monstatsJsonPath, 'utf8')) as MonStats113cDataPayload
    hydrateMonstats113cData(payload)
  }
}

ensureRealmMonstatsHydrated()
