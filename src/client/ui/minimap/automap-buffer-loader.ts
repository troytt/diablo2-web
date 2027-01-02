import { AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C, resolveAutomapLayerId113c } from '../../../common/world/automap-metadata.ts'
import { AUTOMAP_UI_MANIFEST } from '../../../common/items/baked-ui-meta.ts'
import type { AutomapCell } from '../../../common/formats/automap-table.ts'
import type {
  AutomapLoadedLayerResult113c,
  AutomapMapIndexHeader113c,
  AutomapPersistedCellRecord113c,
  AutomapPersistedLayerData113c,
  AutomapPersistenceStorage113c,
  MinimapContext,
  MinimapLevel,
} from './minimap-context.ts'
import { automapPixelToCellCoords } from './automap-constants.ts'
import { getWorldExploredSet, isAutomapCellRevealed, packWorldCell, seenFor } from './minimap-reveal.ts'

/** `D2Client.dll 0x6FB0F520`: 24-byte `.map` index header magic (`0x0C`) and 4-slot `nInitSeed` ring buffer. */
export const AUTOMAP_MAP_INDEX_MAGIC_113C = 0x0c

export const AUTOMAP_MAP_INDEX_SLOTS_113C = 4

export const AUTOMAP_MAP_INDEX_BYTES_113C = 0x18

export const AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C = 0x190

/** `D2Client.dll 0x6FB11150..0x6FB111C3`: 32-byte (8 DWORD) `D2AutomapFileEntryStrc` header. */
export const AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C = 0x20

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function encodeBytesBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let bin = ''
    for (let i = 0; i < bytes.length; i += 1) {
      bin += String.fromCharCode(bytes[i]!)
    }
    return btoa(bin)
  }
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const has1 = i + 1 < bytes.length
    const has2 = i + 2 < bytes.length
    const b1 = has1 ? bytes[i + 1]! : 0
    const b2 = has2 ? bytes[i + 2]! : 0
    const n = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_CHARS[(n >>> 18) & 63]!
    out += BASE64_CHARS[(n >>> 12) & 63]!
    out += has1 ? BASE64_CHARS[(n >>> 6) & 63]! : '='
    out += has2 ? BASE64_CHARS[n & 63]! : '='
  }
  return out
}

function decodeBytesBase64(encoded: string): Uint8Array | null {
  try {
    if (typeof atob === 'function') {
      const bin = atob(encoded)
      const out = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i += 1) {
        out[i] = bin.charCodeAt(i) & 0xff
      }
      return out
    }
    const clean = encoded.replace(/[\r\n\s]+/g, '')
    if (clean.length % 4 !== 0) return null
    const out: number[] = []
    for (let i = 0; i < clean.length; i += 4) {
      const c0 = BASE64_CHARS.indexOf(clean[i]!)
      const c1 = BASE64_CHARS.indexOf(clean[i + 1]!)
      const c2 = clean[i + 2] === '=' ? -1 : BASE64_CHARS.indexOf(clean[i + 2]!)
      const c3 = clean[i + 3] === '=' ? -1 : BASE64_CHARS.indexOf(clean[i + 3]!)
      if (c0 < 0 || c1 < 0 || (clean[i + 2] !== '=' && c2 < 0) || (clean[i + 3] !== '=' && c3 < 0)) {
        return null
      }
      const n = (c0 << 18) | (c1 << 12) | ((c2 < 0 ? 0 : c2) << 6) | (c3 < 0 ? 0 : c3)
      out.push((n >>> 16) & 0xff)
      if (c2 >= 0) out.push((n >>> 8) & 0xff)
      if (c3 >= 0) out.push(n & 0xff)
    }
    return new Uint8Array(out)
  } catch {
    return null
  }
}

/** Encode the 24-byte (`0x18`) `.map` index header (`D2Client.dll 0x6FB0F3E0`). */
export function encodeAutomapMapIndex113c(header: AutomapMapIndexHeader113c): Uint8Array {
  const buf = new Uint8Array(AUTOMAP_MAP_INDEX_BYTES_113C)
  const view = new DataView(buf.buffer)
  view.setUint32(0x00, header.magic >>> 0, true)
  view.setUint32(0x04, (header.nextSlot & 3) >>> 0, true)
  for (let i = 0; i < AUTOMAP_MAP_INDEX_SLOTS_113C; i += 1) {
    view.setUint32(0x08 + i * 4, (header.seeds[i] ?? 0) >>> 0, true)
  }
  return buf
}

/** Decode a 24-byte `.map` index header; returns `null` if truncated or magic != `0x0C` (`0x6FB0F51B..0x6FB0F534`). */
export function decodeAutomapMapIndex113c(bytes: Uint8Array | null): AutomapMapIndexHeader113c | null {
  if (!bytes || bytes.byteLength !== AUTOMAP_MAP_INDEX_BYTES_113C) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magic = view.getUint32(0x00, true)
  if (magic !== AUTOMAP_MAP_INDEX_MAGIC_113C) return null
  const nextSlot = view.getUint32(0x04, true) & 3
  const seeds: [number, number, number, number] = [
    view.getUint32(0x08, true),
    view.getUint32(0x0c, true),
    view.getUint32(0x10, true),
    view.getUint32(0x14, true),
  ]
  return { magic, nextSlot, seeds }
}

/**
 * Open or rotate the 4-slot `.map` seed ring buffer for `(charName, initSeed)` per `D2Client.dll 0x6FB0F3E0`:
 * - Invalid/missing `.map` resets to `{ magic: 0x0C, nextSlot: 1, seeds: [initSeed, 0, 0, 0] }`,
 *   deletes all 4 `.ma0..ma3` cache files (`0x6FB0F560..0x6FB0F58D`), and returns `slot = 0`.
 * - Existing matching seed reuses its slot without deleting `.ma{slot}` (`0x6FB0F5F0..0x6FB0F5FF`).
 * - New seed evicts `slot = nextSlot`, advances `nextSlot = (slot + 1) & 3`, deletes old `.ma{slot}`
 *   (`0x6FB0F601..0x6FB0F643`), persists updated `.map`, and returns `slot`.
 */
export function openAutomapSeedSlot113c(
  storage: AutomapPersistenceStorage113c,
  charName: string,
  initSeed: number,
): { readonly slot: number; readonly header: AutomapMapIndexHeader113c; readonly deletedSlots: readonly number[] } {
  const safeName = charName.trim() || 'default'
  const seedU32 = initSeed >>> 0
  const mapKey = `d2_automap_file:${safeName}.map`
  const slotKey = (s: number): string => `d2_automap_file:${safeName}.ma${s}`
  const raw = storage.getItem(mapKey)
  const existing = raw ? decodeAutomapMapIndex113c(decodeBytesBase64(raw)) : null
  const deletedSlots: number[] = []

  if (!existing) {
    const header: AutomapMapIndexHeader113c = {
      magic: AUTOMAP_MAP_INDEX_MAGIC_113C,
      nextSlot: 1,
      seeds: [seedU32, 0, 0, 0],
    }
    for (let s = 0; s < AUTOMAP_MAP_INDEX_SLOTS_113C; s += 1) {
      storage.removeItem(slotKey(s))
      deletedSlots.push(s)
    }
    storage.setItem(mapKey, encodeBytesBase64(encodeAutomapMapIndex113c(header)))
    return { slot: 0, header, deletedSlots }
  }

  for (let s = 0; s < AUTOMAP_MAP_INDEX_SLOTS_113C; s += 1) {
    if (existing.seeds[s] === seedU32) {
      return { slot: s, header: existing, deletedSlots }
    }
  }

  const slot = existing.nextSlot & 3
  const nextSlot = (slot + 1) & 3
  const nextSeeds: [number, number, number, number] = [
    existing.seeds[0],
    existing.seeds[1],
    existing.seeds[2],
    existing.seeds[3],
  ]
  nextSeeds[slot] = seedU32
  storage.removeItem(slotKey(slot))
  deletedSlots.push(slot)
  const header: AutomapMapIndexHeader113c = {
    magic: AUTOMAP_MAP_INDEX_MAGIC_113C,
    nextSlot,
    seeds: nextSeeds,
  }
  storage.setItem(mapKey, encodeBytesBase64(encodeAutomapMapIndex113c(header)))
  return { slot, header, deletedSlots }
}

/**
 * Exact v1.13c `Levels.txt` `Layer` column (`D2Common.#10749(levelId)->+0x08`, `Id = 0..136`, max Layer = `99`).
 * Eliminates `% 100` collisions across all 136 v1.13c levels (`Level 100 -> 74`, `Level 101 -> 75`, `Level 103 -> 77`,
 * `Level 109 -> 79`, `Level 131 -> 98`, `Level 132 -> 99`, `Level 136 -> 25`).
 */

/**
 * Append one explored automap layer record into a `.ma0..ma3` binary blob (`D2Client.dll 0x6FB11140`),
 * preserving the 100-entry (`0x190`-byte) layer offset table and linked `nextEntryOffset` (`+0x00`) chain.
 *
 * Exact on-disk 32-byte `D2AutomapFileEntryStrc` (`D2Client.dll 0x6FB10629..0x6FB1069C` & `0x6FB11F37..0x6FB11FE5`):
 * - `+0x00`: `nextEntryOffset`
 * - `+0x04`: `layerNo`
 * - `+0x08`: `fSaved`
 * - `+0x0C`: `mapType`
 * - `+0x10`: `floorsBytes`
 * - `+0x14`: `wallsBytes`
 * - `+0x18`: `objectsBytes`
 * - `+0x1C`: `extrasBytes`
 */
export function saveAutomapLayerToBuffer113c(
  existingBuf: Uint8Array | null,
  layer: AutomapPersistedLayerData113c,
): Uint8Array {
  const layerNo = Math.trunc(layer.layerNo)
  const totalRecords =
    layer.floors.length + layer.walls.length + layer.objects.length + layer.extras.length
  const baseBuf =
    existingBuf && existingBuf.byteLength >= AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C
      ? existingBuf
      : new Uint8Array(AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C)
  if (layerNo < 0 || layerNo >= AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C || totalRecords === 0) {
    return baseBuf
  }
  const floorsBytes = layer.floors.length * 6
  const wallsBytes = layer.walls.length * 6
  const objectsBytes = layer.objects.length * 6
  const extrasBytes = layer.extras.length * 6
  const entryBytes =
    AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C + floorsBytes + wallsBytes + objectsBytes + extrasBytes
  const writeOffset = baseBuf.byteLength
  const out = new Uint8Array(writeOffset + entryBytes)
  out.set(baseBuf, 0)
  const view = new DataView(out.buffer)

  // Update 100-entry offset table or link at end of existing chain for `layerNo` (`0x6FB105B3..0x6FB105F8`, `+0x00`).
  const firstOffset = view.getUint32(layerNo * 4, true)
  if (firstOffset === 0) {
    view.setUint32(layerNo * 4, writeOffset >>> 0, true)
  } else {
    const visitedOffsets = new Set<number>()
    let cursor = firstOffset
    let guard = 0
    while (
      cursor >= AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C &&
      cursor + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C <= writeOffset &&
      guard < 1024 &&
      !visitedOffsets.has(cursor)
    ) {
      visitedOffsets.add(cursor)
      const next = view.getUint32(cursor + 0x00, true)
      if (next === 0) {
        view.setUint32(cursor + 0x00, writeOffset >>> 0, true)
        break
      }
      if (visitedOffsets.has(next)) {
        break
      }
      cursor = next
      guard += 1
    }
  }

  // Write 32-byte D2AutomapFileEntryStrc header (`D2Client.dll 0x6FB10629..0x6FB1069C`)
  view.setUint32(writeOffset + 0x00, 0, true)
  view.setUint32(writeOffset + 0x04, layerNo >>> 0, true)
  view.setUint32(writeOffset + 0x08, (layer.fSaved & 3) >>> 0, true)
  view.setUint32(writeOffset + 0x0c, layer.mapType >>> 0, true)
  view.setUint32(writeOffset + 0x10, floorsBytes >>> 0, true)
  view.setUint32(writeOffset + 0x14, wallsBytes >>> 0, true)
  view.setUint32(writeOffset + 0x18, objectsBytes >>> 0, true)
  view.setUint32(writeOffset + 0x1c, extrasBytes >>> 0, true)

  let pos = writeOffset + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C
  const writeSection = (cells: readonly AutomapPersistedCellRecord113c[]): void => {
    for (let i = 0; i < cells.length; i += 1) {
      const c = cells[i]!
      view.setUint16(pos, c.cellNo & 0xffff, true)
      view.setUint16(pos + 2, c.xPixel & 0xffff, true)
      view.setUint16(pos + 4, c.yPixel & 0xffff, true)
      pos += 6
    }
  }
  writeSection(layer.floors)
  writeSection(layer.walls)
  writeSection(layer.objects)
  writeSection(layer.extras)
  return out
}

/**
 * Load and validate explored layer cells from a `.ma0..ma3` binary blob (`D2Client.dll 0x6FB11E70`):
 * - Reads the 100-entry (`0x190`-byte) offset table and walks the linked `D2AutomapFileEntryStrc` chain (`+0x00`) with cycle protection.
 * - Stages all 4 sections per entry atomically so invalid entries leak 0 partial cells.
 * - Validates `floors`/`walls`/`objects` cell indices against `frameCounts[0]` (`MaxiMap` frame count)
 *   and `extras` against `frameCounts[fSaved]` (slot `0..3` frame count), invalidating out-of-range entries.
 * - Validates `entry.mapType === currentMapType` (`0x6FB121BA`) before restoring `objects`.
 */
export function loadAutomapLayerFromBuffer113c(
  buf: Uint8Array | null,
  layerNo: number,
  currentMapType: number,
  frameCounts: readonly [number, number, number, number] = [
    AUTOMAP_UI_MANIFEST.atlases.MaxiMap.frameCount,
    AUTOMAP_UI_MANIFEST.atlases.Act2Map.frameCount,
    AUTOMAP_UI_MANIFEST.atlases.Act4Map.frameCount,
    AUTOMAP_UI_MANIFEST.atlases.ExTnMap.frameCount,
  ],
): AutomapLoadedLayerResult113c {
  const result: AutomapLoadedLayerResult113c = {
    layerNo: Math.trunc(layerNo),
    floors: [],
    walls: [],
    objects: [],
    extras: [],
    invalidatedEntries: 0,
    skippedObjectEntries: 0,
  }
  const targetLayer = Math.trunc(layerNo)
  if (
    !buf ||
    buf.byteLength < AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C ||
    targetLayer < 0 ||
    targetLayer >= AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C
  ) {
    return result
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let offset = view.getUint32(targetLayer * 4, true)
  const visitedOffsets = new Set<number>()
  let guard = 0
  const expectedMapType = currentMapType >>> 0
  const maxBaseFrames = frameCounts[0]
  let invalidatedEntries = 0
  let skippedObjectEntries = 0

  while (
    offset >= AUTOMAP_LAYER_OFFSET_TABLE_BYTES_113C &&
    offset + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C <= buf.byteLength &&
    guard < 1024
  ) {
    if (visitedOffsets.has(offset)) break
    visitedOffsets.add(offset)
    guard += 1
    // Exact D2Client.dll 0x6FB11F37..0x6FB11FE5 32-byte header layout
    const nextOffset = view.getUint32(offset + 0x00, true)
    const entryLayer = view.getUint32(offset + 0x04, true)
    const fSaved = view.getUint32(offset + 0x08, true)
    const entryMapType = view.getUint32(offset + 0x0c, true)
    const floorsBytes = view.getUint32(offset + 0x10, true)
    const wallsBytes = view.getUint32(offset + 0x14, true)
    const objectsBytes = view.getUint32(offset + 0x18, true)
    const extrasBytes = view.getUint32(offset + 0x1c, true)
    if (entryLayer !== targetLayer) {
      invalidatedEntries += 1
      break
    }
    const payloadStart = offset + AUTOMAP_FILE_ENTRY_HEADER_BYTES_113C
    const totalPayload = floorsBytes + wallsBytes + objectsBytes + extrasBytes
    if (
      floorsBytes % 6 !== 0 ||
      wallsBytes % 6 !== 0 ||
      objectsBytes % 6 !== 0 ||
      extrasBytes % 6 !== 0 ||
      payloadStart + totalPayload > buf.byteLength
    ) {
      invalidatedEntries += 1
      break
    }

    const readValidatedSection = (
      start: number,
      byteLen: number,
      maxFrames: number,
    ): AutomapPersistedCellRecord113c[] | null => {
      const count = byteLen / 6
      const staging: AutomapPersistedCellRecord113c[] = []
      for (let i = 0; i < count; i += 1) {
        const base = start + i * 6
        const cellNo = view.getInt16(base, true)
        if (cellNo < 0 || cellNo >= maxFrames) {
          return null
        }
        const xPixel = view.getInt16(base + 2, true)
        const yPixel = view.getInt16(base + 4, true)
        staging.push({ cellNo, xPixel, yPixel })
      }
      return staging
    }

    let cursor = payloadStart
    let entryFloors: AutomapPersistedCellRecord113c[] = []
    let entryWalls: AutomapPersistedCellRecord113c[] = []
    let entryObjects: AutomapPersistedCellRecord113c[] = []
    let entryExtras: AutomapPersistedCellRecord113c[] = []
    let entrySkippedObjects = false
    let entryInvalid = false

    if (floorsBytes > 0) {
      const parsed = readValidatedSection(cursor, floorsBytes, maxBaseFrames)
      if (!parsed) {
        entryInvalid = true
      } else {
        entryFloors = parsed
      }
      cursor += floorsBytes
    }
    if (!entryInvalid && wallsBytes > 0) {
      const parsed = readValidatedSection(cursor, wallsBytes, maxBaseFrames)
      if (!parsed) {
        entryInvalid = true
      } else {
        entryWalls = parsed
      }
      cursor += wallsBytes
    }
    if (!entryInvalid && objectsBytes > 0) {
      if (entryMapType !== expectedMapType) {
        entrySkippedObjects = true
      } else {
        const parsed = readValidatedSection(cursor, objectsBytes, maxBaseFrames)
        if (!parsed) {
          entryInvalid = true
        } else {
          entryObjects = parsed
        }
      }
      cursor += objectsBytes
    }
    if (!entryInvalid && extrasBytes > 0) {
      const extraLimit = fSaved >= 0 && fSaved <= 3 ? frameCounts[fSaved]! : 0
      const parsed = readValidatedSection(cursor, extrasBytes, extraLimit)
      if (!parsed) {
        entryInvalid = true
      } else {
        entryExtras = parsed
      }
    }

    if (entryInvalid) {
      invalidatedEntries += 1
      offset = nextOffset
      continue
    }
    if (entrySkippedObjects) {
      skippedObjectEntries += 1
    }
    for (let i = 0; i < entryFloors.length; i += 1) result.floors.push(entryFloors[i]!)
    for (let i = 0; i < entryWalls.length; i += 1) result.walls.push(entryWalls[i]!)
    for (let i = 0; i < entryObjects.length; i += 1) result.objects.push(entryObjects[i]!)
    for (let i = 0; i < entryExtras.length; i += 1) result.extras.push(entryExtras[i]!)
    offset = nextOffset
  }

  return {
    layerNo: result.layerNo,
    floors: result.floors,
    walls: result.walls,
    objects: result.objects,
    extras: result.extras,
    invalidatedEntries,
    skippedObjectEntries,
  }
}

export function resolveLayerNo113c(level: MinimapLevel, explicitLayerNo?: number): number {
  if (explicitLayerNo !== undefined) return Math.trunc(explicitLayerNo)
  if (level.automapLayerId !== undefined) return Math.trunc(level.automapLayerId)
  if (level.levelId !== undefined && level.levelId > 0) {
    return resolveAutomapLayerId113c(level.levelId)
  }
  return 0
}

function getSavedCellKeysForLayer(mm: MinimapContext, layerNo: number): Set<string> | null {
  const sess = mm.spMapSession
  if (!sess) return null
  let set = sess.savedCellKeysByLayer.get(layerNo)
  if (!set) {
    set = new Set<string>()
    sess.savedCellKeysByLayer.set(layerNo, set)
  }
  return set
}

function makeSavedCellKey(
  section: 0 | 1 | 2 | 3,
  cellNo: number,
  xPixel: number,
  yPixel: number,
): string {
  return `${section}:${cellNo & 0xffff}:${xPixel & 0xffff}:${yPixel & 0xffff}`
}

/**
 * Open a single-player `.map` / `.ma0..ma3` explored-automap persistence session (`D2Client.dll 0x6FB0F3E0`).
 */
export function openSinglePlayerMapSession113c(
  mm: MinimapContext,
  charName: string,
  initSeed: number,
  mapType = 0,
  storage?: AutomapPersistenceStorage113c,
): { readonly slot: number; readonly header: AutomapMapIndexHeader113c; readonly deletedSlots: readonly number[] } | null {
  const backend =
    storage ??
    (typeof localStorage !== 'undefined' ? (localStorage as AutomapPersistenceStorage113c) : null)
  if (!backend) return null
  const safeName = charName.trim() || 'default'
  const seedU32 = initSeed >>> 0
  const mapTypeU32 = mapType >>> 0
  // Same-session act transition (`LoadAct` with identical character/seed/mapType/storage):
  // preserve `savedCellKeysByLayer` and `loadedLayers` so returning to a visited act never
  // duplicates `.maN` cells.
  if (
    mm.spMapSession &&
    mm.spMapSession.charName === safeName &&
    mm.spMapSession.initSeed === seedU32 &&
    mm.spMapSession.mapType === mapTypeU32 &&
    mm.spMapSession.storage === backend
  ) {
    return {
      slot: mm.spMapSession.slot,
      header: mm.spMapSession.header,
      deletedSlots: [],
    }
  }
  if (mm.spMapSession) {
    mm.closeSinglePlayerMapSession113c()
  } else {
    mm.lastDrawnLevel = null
    mm.lastLevelKey = null
  }
  const opened = openAutomapSeedSlot113c(backend, safeName, seedU32)
  mm.spMapSession = {
    charName: safeName,
    initSeed: seedU32,
    mapType: mapTypeU32,
    slot: opened.slot,
    header: opened.header,
    storage: backend,
    loadedLayers: new Set<number>(),
    savedCellKeysByLayer: new Map<number, Set<string>>(),
  }
  return opened
}

/** Close the active single-player automap persistence session, flushing the last drawn layer first. */
export function closeSinglePlayerMapSession113c(mm: MinimapContext): void {
  if (mm.spMapSession && mm.lastDrawnLevel) {
    mm.saveCurrentLayerToMapFile113c(mm.lastDrawnLevel)
  }
  mm.spMapSession = null
  mm.lastDrawnLevel = null
  mm.lastLevelKey = null
}

/**
 * Serialize newly explored (`fSaved == 0`) cells of `level` into the active character's `.ma0..ma3`
 * cache (`D2Client.dll 0x6FB11140` / `0x6FB0F36F`), marking written cells saved so repeated saves
 * write only newly explored deltas with zero duplicate growth.
 */
export function saveCurrentLayerToMapFile113c(mm: MinimapContext, level: MinimapLevel, explicitLayerNo?: number): boolean {
  const sess = mm.spMapSession
  if (!sess) return false
  const layerNo = resolveLayerNo113c(level, explicitLayerNo)
  if (layerNo < 0 || layerNo >= AUTOMAP_LAYER_OFFSET_TABLE_COUNT_113C) return false
  const savedSet = getSavedCellKeysForLayer(mm, layerNo)!
  const seen = seenFor(mm, level)
  const worldSet =
    level.layerKey !== undefined ? mm.exploredWorldTilesByLayer.get(level.layerKey) : undefined
  const pendingSavedKeys: string[] = []
  const collect = (section: 0 | 1 | 2 | 3, cells: readonly AutomapCell[]): AutomapPersistedCellRecord113c[] => {
    const out: AutomapPersistedCellRecord113c[] = []
    for (let i = 0; i < cells.length; i += 1) {
      const c = cells[i]!
      if (isAutomapCellRevealed(mm, level, seen, c, worldSet)) {
        const key = makeSavedCellKey(section, c.cellNo, c.xPixel, c.yPixel)
        if (savedSet.has(key)) continue
        savedSet.add(key)
        pendingSavedKeys.push(key)
        out.push({ cellNo: c.cellNo, xPixel: c.xPixel, yPixel: c.yPixel })
      }
    }
    return out
  }
  const floors = collect(0, level.automap.floors)
  const walls = collect(1, level.automap.walls)
  const objects = collect(2, level.automap.objects)
  const extras = collect(3, level.automap.extras)
  if (floors.length + walls.length + objects.length + extras.length === 0) return false
  const fSaved = level.automap.extras[0]?.fSaved ?? (level.levelId === 40 ? 1 : level.levelId === 103 ? 2 : level.levelId === 109 ? 3 : 0)
  const slotKey = `d2_automap_file:${sess.charName}.ma${sess.slot}`
  const prevRaw = sess.storage.getItem(slotKey)
  const prevBytes = prevRaw ? decodeBytesBase64(prevRaw) : null
  const nextBytes = saveAutomapLayerToBuffer113c(prevBytes, {
    layerNo,
    fSaved,
    mapType: sess.mapType,
    floors,
    walls,
    objects,
    extras,
  })
  try {
    sess.storage.setItem(slotKey, encodeBytesBase64(nextBytes))
  } catch {
    // Storage failure: roll back newly marked keys so a later save can retry.
    for (let i = 0; i < pendingSavedKeys.length; i += 1) {
      savedSet.delete(pendingSavedKeys[i]!)
    }
    return false
  }
  return true
}

/**
 * Reload and validate explored cells for `level` from `.ma0..ma3` (`D2Client.dll 0x6FB11E70`),
 * marking restored tile coordinates in `explored` / `exploredWorldTilesByLayer` and flagging
 * loaded cells as saved (`fSaved = 1`, `0x6FB12086`).
 */
export function loadLayerFromMapFile113c(
  mm: MinimapContext,
  level: MinimapLevel,
  explicitLayerNo?: number,
  frameCounts?: readonly [number, number, number, number],
): AutomapLoadedLayerResult113c | null {
  const sess = mm.spMapSession
  if (!sess) return null
  const layerNo = resolveLayerNo113c(level, explicitLayerNo)
  const savedSet = getSavedCellKeysForLayer(mm, layerNo)
  const slotKey = `d2_automap_file:${sess.charName}.ma${sess.slot}`
  const raw = sess.storage.getItem(slotKey)
  const bytes = raw ? decodeBytesBase64(raw) : null
  const loaded = loadAutomapLayerFromBuffer113c(bytes, layerNo, sess.mapType, frameCounts)
  const seen = seenFor(mm, level)
  const tileOriginX = level.tileOriginX ?? 0
  const tileOriginY = level.tileOriginY ?? 0
  const worldSet =
    level.layerKey !== undefined ? getWorldExploredSet(mm, level.layerKey) : null
  const markSection = (section: 0 | 1 | 2 | 3, cells: readonly AutomapPersistedCellRecord113c[]): void => {
    for (let i = 0; i < cells.length; i += 1) {
      const c = cells[i]!
      savedSet?.add(makeSavedCellKey(section, c.cellNo, c.xPixel, c.yPixel))
      const { cellX, cellY } = automapPixelToCellCoords(c.xPixel, c.yPixel)
      const localX = cellX - tileOriginX
      const localY = cellY - tileOriginY
      if (localX >= 0 && localX < level.cellsX && localY >= 0 && localY < level.cellsY) {
        seen[localY * level.cellsX + localX] = 1
      }
      if (worldSet !== null) {
        worldSet.add(packWorldCell(cellX, cellY))
      }
    }
  }
  markSection(0, loaded.floors)
  markSection(1, loaded.walls)
  markSection(2, loaded.objects)
  markSection(3, loaded.extras)
  sess.loadedLayers.add(layerNo)
  return loaded
}
