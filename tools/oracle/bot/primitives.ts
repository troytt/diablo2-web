/**
 * Reusable C2S-Only Multi-Act Bot Goal Primitives (`[K8a-1]` / `#2067`).
 *
 * Strict Engineering Invariants:
 * 1. **Read-Only Observation**: Inspects world/inventory state exclusively via `kernel-observer.ts`
 *    (zero memory writes, zero RNG mutation, zero lazy room allocation, zero VA hits).
 * 2. **C2S-Only Actions**: Emits exclusively legal 1.13c C2S packets via `c2s-encoders.ts` and
 *    `BotDriver` methods.
 * 3. **Exact 1.13c Packet Ordering (C6 & C9)**:
 *    - `transmuteInCube`: moves ingredients (`0x19 -> 0x2A`), opens Cube (`0x20`), transmutes
 *      (`0x4F 0x18`), extracts outputs from `invPage=3` to `invPage=0` (`0x19 -> 0x18`) **WHILE
 *      the Cube is still open** (`C2S 0x19` rejects `invPage !== 0` once `bInteract === 0`), and
 *      closes Cube (`0x4F 0x17`) **LAST**.
 *    - `placeHoradricStaffInOrifice`: walks adjacent with empty cursor, emits `C2S 0x13` on
 *      `Obj 152` **FIRST** (`ACT2Q6_OperateHoradricOrificeObject`, mode `0 -> 1` + `S2C 0x58`),
 *      then picks `hst` (`0x19`) and sends `C2S 0x44 (2, orificeObjId, staffGuid, 3)`.
 *    - `interactWithNpcService`: walks adjacent with empty cursor -> `0x13` -> `0x2F` -> optional
 *      `0x31` scrolls -> optional `0x19` cursor pickup **WHILE NPC dialog is open** -> optional
 *      `0x38` -> `0x30` close -> optional `C2S 0x48` (`ClearPlayerIntro`) after Act transition.
 *    - `useRedOrSpecialPortal`: emits optional `C2S 0x48` (`ClearPlayerIntro`) after crossing an
 *      Act boundary (`S2C 0x61`) so `pPlayerData + 0x4C` (`bBusy`) is cleared.
 */

import { getDefault113cItemDataTables } from '../../../src/netproto/index.ts'
import type { LocalKernelD2gsAdapter113c } from '../../../src/server-host/index.ts'
import type {
  EngageMonstersOptions,
  EngageResult,
  ExploreLevelOptions,
  ExploreResult,
  TalkToNpcOptions,
  WalkResult,
  WalkToOptions,
} from './bot-driver.ts'
import {
  C2S_BODY_LOC_RIGHT_ARM,
  C2S_INV_PAGE_CUBE,
  C2S_INV_PAGE_INVENTORY,
  C2S_ORIFICE_SUBACTION_INSERT,
  C2S_TRADE_BUTTON_CLOSE_CUBE,
  C2S_TRADE_BUTTON_TRANSMUTE_CUBE,
  C2S_UNIT_TYPE_MONSTER,
  C2S_UNIT_TYPE_OBJECT,
  encodeC2sClearPlayerIntro,
  encodeC2sEquipCursorItem,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sPlaceCursorInContainer,
  encodeC2sStaffInOrifice,
  encodeC2sSwapCursorWithBodyItem,
  encodeC2sTradeButton,
  encodeInteractWithEntity,
  encodeNpcCancel,
  encodeNpcMenuRequest,
  encodePickupInventoryToCursor,
  encodeUseInventoryItem,
} from './c2s-encoders.ts'
import {
  readActiveUnits,
  readGeneratedLevelRooms,
  readPlayerInventoryItems,
  type ObservedActiveUnits,
  type ObservedInventoryItem,
  type ObservedMonster,
  type ObservedObject,
  type ObservedPlayerState,
  type ObservedPoint,
  type ObservedRoom2,
} from './kernel-observer.ts'
import { chebyshevDist, distSq } from './pathfinder.ts'

const INVENTORY_COLS = 10
const INVENTORY_ROWS = 4

/** Canonical 1.13c Act 2 Horadric Orifice & Duriel's Lair object class IDs (`Objects.txt`). */
export const HORADRIC_ORIFICE_CLASS_ID = 152 as const
export const DURIEL_LAIR_PORTAL_CLASS_ID = 100 as const

/** Canonical 1.13c Act 5 destructible monster-typed obstacle class IDs (`MonStats.txt`). */
export const ACT5_DESTRUCTIBLE_CLASS_IDS = {
  PRISON_DOOR: 434,
  BARRICADE_TOWER: 435,
} as const

/**
 * Minimal structural driver context satisfied directly by `BotDriver` (and by deterministic
 * unit-test mocks without mutating any kernel state).
 */
export interface BotPrimitiveContext {
  readonly adapter: LocalKernelD2gsAdapter113c
  readonly frame: number
  readonly maxFrames: number
  readonly currentAreaId: number
  observePlayer(): ObservedPlayerState
  sendC2S(packetBytes: Uint8Array): void
  stepFrames(count: number, stopWhen?: () => boolean): number
  walkTo(targetX: number, targetY: number, options?: WalkToOptions): WalkResult
  engageMonsters(options?: EngageMonstersOptions): EngageResult
  exploreCurrentLevel(options?: ExploreLevelOptions): ExploreResult
  talkToNpc(npcClassId: number, options?: TalkToNpcOptions): boolean
  /** Optional read-only observation hooks for deterministic unit testing (default to `kernel-observer.ts`). */
  readonly observeInventoryItems?: (() => readonly ObservedInventoryItem[]) | undefined
  readonly observeActiveUnits?: (() => ObservedActiveUnits) | undefined
  readonly observeGeneratedLevelRooms?: ((levelId: number) => readonly ObservedRoom2[]) | undefined
  readonly getItemGridSize?:
    | ((code: string) => { readonly invWidth: number; readonly invHeight: number })
    | undefined
}

function remainingBudget(ctx: BotPrimitiveContext, endFrame: number): number {
  return Math.max(0, Math.min(ctx.maxFrames, endFrame) - ctx.frame)
}

function safeStep(
  ctx: BotPrimitiveContext,
  frames: number,
  endFrame: number,
  stopWhen?: () => boolean,
): number {
  const capped = Math.min(Math.max(0, frames | 0), remainingBudget(ctx, endFrame))
  if (capped <= 0) return 0
  return ctx.stepFrames(capped, stopWhen)
}

function getInventory(ctx: BotPrimitiveContext): readonly ObservedInventoryItem[] {
  if (ctx.observeInventoryItems !== undefined) {
    return ctx.observeInventoryItems()
  }
  return readPlayerInventoryItems(ctx.adapter)
}

function getActiveUnits(ctx: BotPrimitiveContext): ObservedActiveUnits {
  if (ctx.observeActiveUnits !== undefined) {
    return ctx.observeActiveUnits()
  }
  return readActiveUnits(ctx.adapter)
}

function getLevelRoom2s(ctx: BotPrimitiveContext, levelId: number): readonly ObservedRoom2[] {
  if (ctx.observeGeneratedLevelRooms !== undefined) {
    return ctx.observeGeneratedLevelRooms(levelId)
  }
  return readGeneratedLevelRooms(ctx.adapter, levelId)
}

function resolveItemGridSize(
  ctx: BotPrimitiveContext,
  code: string,
): { readonly invWidth: number; readonly invHeight: number } {
  if (ctx.getItemGridSize !== undefined) {
    return ctx.getItemGridSize(code)
  }
  const trimmed = code.trim()
  const tables = ctx.adapter?.bridge?.tables ?? getDefault113cItemDataTables()
  const meta = tables.getItemBaseMeta(trimmed)
  return {
    invWidth: meta !== undefined ? meta.invWidth : 1,
    invHeight: meta !== undefined ? meta.invHeight : 1,
  }
}

/**
 * Pure deterministic 10x4 inventory grid slot finder over `ObservedInventoryItem.{gridX, gridY}`.
 * Scans row-major (`y` asc, then `x` asc) and returns the first non-overlapping cell or `null`.
 */
export function findFreeInventoryGridSlot(
  items: readonly ObservedInventoryItem[],
  itemCode: string,
  getItemSize: (code: string) => { readonly invWidth: number; readonly invHeight: number },
): { readonly x: number; readonly y: number } | null {
  const { invWidth, invHeight } = getItemSize(itemCode)
  const w = Math.max(1, invWidth | 0)
  const h = Math.max(1, invHeight | 0)
  if (w > INVENTORY_COLS || h > INVENTORY_ROWS) return null

  const occupied = new Uint8Array(INVENTORY_COLS * INVENTORY_ROWS)
  for (let i = 0; i < items.length; i++) {
    const it = items[i]!
    if (!it.isInventory) continue
    const size = getItemSize(it.code)
    const iw = Math.max(1, size.invWidth | 0)
    const ih = Math.max(1, size.invHeight | 0)
    for (let dy = 0; dy < ih; dy++) {
      for (let dx = 0; dx < iw; dx++) {
        const cx = (it.gridX | 0) + dx
        const cy = (it.gridY | 0) + dy
        if (cx >= 0 && cx < INVENTORY_COLS && cy >= 0 && cy < INVENTORY_ROWS) {
          occupied[cy * INVENTORY_COLS + cx] = 1
        }
      }
    }
  }

  for (let y = 0; y <= INVENTORY_ROWS - h; y++) {
    for (let x = 0; x <= INVENTORY_COLS - w; x++) {
      let fits = true
      for (let dy = 0; dy < h && fits; dy++) {
        for (let dx = 0; dx < w; dx++) {
          if (occupied[(y + dy) * INVENTORY_COLS + (x + dx)] !== 0) {
            fits = false
            break
          }
        }
      }
      if (fits) {
        return { x, y }
      }
    }
  }
  return null
}

function findObjectInArea(
  ctx: BotPrimitiveContext,
  areaId: number,
  matcher: (o: ObservedObject) => boolean,
): ObservedObject | undefined {
  const plr = ctx.observePlayer()
  const matches = getActiveUnits(ctx).objects.filter(
    (o) => o.levelId === areaId && matcher(o),
  )
  if (matches.length === 0) return undefined
  matches.sort(
    (a, b) =>
      distSq(plr.x, plr.y, a.x, a.y) - distSq(plr.x, plr.y, b.x, b.y) ||
      a.unitId - b.unitId,
  )
  return matches[0]
}

function walkToObjectPresetIfUnloaded(
  ctx: BotPrimitiveContext,
  areaId: number,
  classId: number,
  endFrame: number,
  findLoaded: () => ObservedObject | undefined,
): ObservedObject | undefined {
  const loadedNow = findLoaded()
  if (loadedNow !== undefined || remainingBudget(ctx, endFrame) <= 0) {
    return loadedNow
  }
  const room2s = getLevelRoom2s(ctx, areaId)
  for (let i = 0; i < room2s.length; i++) {
    const pre = room2s[i]!.presets.find(
      (p) => p.unitType === C2S_UNIT_TYPE_OBJECT && p.classId === (classId | 0),
    )
    if (pre !== undefined) {
      const budget = Math.max(0, remainingBudget(ctx, endFrame) - 20)
      if (budget > 0) {
        ctx.walkTo(pre.x, pre.y, {
          arrivalRadius: 5,
          maxFrames: budget,
          stopWhen: () => {
            const found = findLoaded()
            if (found === undefined) return false
            const pNow = ctx.observePlayer()
            return chebyshevDist(pNow.x, pNow.y, found.x, found.y) <= 12
          },
        })
      }
      break
    }
  }
  return findLoaded()
}

export interface TransmuteInCubeOptions {
  readonly maxFrames?: number | undefined
  readonly expectedOutputCodes?: readonly string[] | undefined
  readonly extractOutputsToInventory?: boolean | undefined
  readonly waitFramesAfterTransmute?: number | undefined
}

export interface TransmuteInCubeResult {
  readonly ok: boolean
  readonly cubeUnitId: number | null
  readonly insertedIngredientUnitIds: readonly number[]
  readonly extractedOutputItems: readonly {
    readonly unitId: number
    readonly code: string
    readonly gridX: number
    readonly gridY: number
  }[]
  readonly framesUsed: number
}

/**
 * Deterministically transmute ingredients inside the Horadric Cube (`box`) strictly obeying 1.13c
 * C6 packet ordering:
 * 1. Move each ingredient from inventory (`invPage=0`) into `box` (`C2S 0x19` -> `C2S 0x2A`).
 * 2. Open Cube via `C2S 0x20` (`UseInventoryItem` on `box`).
 * 3. Emit `C2S 0x4F (0x18)` (Transmute) and wait for output item(s) / portal (`Obj 60`).
 * 4. **WHILE Cube is still open** (`bInteract === 1`), extract output item(s) from Cube
 *    (`invPage=3`) back into free 10x4 inventory slots (`C2S 0x19` -> `C2S 0x18 invPage=0`).
 * 5. Emit **`C2S 0x4F (0x17)` (Close Cube) LAST**.
 */
export function transmuteInCube(
  ctx: BotPrimitiveContext,
  ingredientCodes: readonly string[],
  options: TransmuteInCubeOptions = {},
): TransmuteInCubeResult {
  const startFrame = ctx.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 200
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, budget | 0))
  const waitAfterTransmute =
    options.waitFramesAfterTransmute !== undefined ? options.waitFramesAfterTransmute : 6
  const extractOutputs = options.extractOutputsToInventory !== false
  const insertedIngredientUnitIds: number[] = []
  const extractedOutputItems: {
    readonly unitId: number
    readonly code: string
    readonly gridX: number
    readonly gridY: number
  }[] = []

  if (remainingBudget(ctx, endFrame) < 6) {
    return {
      ok: false,
      cubeUnitId: null,
      insertedIngredientUnitIds,
      extractedOutputItems,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const initialPlr = ctx.observePlayer()
  if (initialPlr.cursorItemUnitId !== 0) {
    return {
      ok: false,
      cubeUnitId: null,
      insertedIngredientUnitIds,
      extractedOutputItems,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const initialInv = getInventory(ctx)
  const cube = initialInv.find((it) => it.isInventory && it.code.trim() === 'box')
  if (cube === undefined) {
    return {
      ok: false,
      cubeUnitId: null,
      insertedIngredientUnitIds,
      extractedOutputItems,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Step 1: Move each requested ingredient from inventory (`invPage=0`) into the Horadric Cube (`box`)
  // via `C2S 0x19` -> `C2S 0x2A`, skipping any ingredient already sitting inside `invPage=3`.
  const reservedCubeUnitIds = new Set<number>()
  for (let i = 0; i < ingredientCodes.length; i++) {
    if (remainingBudget(ctx, endFrame) < 6) {
      return {
        ok: false,
        cubeUnitId: cube.unitId,
        insertedIngredientUnitIds,
        extractedOutputItems,
        framesUsed: ctx.frame - startFrame,
      }
    }
    const wantCode = ingredientCodes[i]!.trim()
    const curInv = getInventory(ctx)
    const alreadyInCube = curInv.find(
      (it) =>
        !it.isCursor &&
        it.animMode === 0 &&
        it.invPage === C2S_INV_PAGE_CUBE &&
        it.code.trim() === wantCode &&
        !reservedCubeUnitIds.has(it.unitId),
    )
    if (alreadyInCube !== undefined) {
      reservedCubeUnitIds.add(alreadyInCube.unitId)
      continue
    }

    const invItem = curInv.find(
      (it) => it.isInventory && it.code.trim() === wantCode,
    )
    if (invItem === undefined) {
      return {
        ok: false,
        cubeUnitId: cube.unitId,
        insertedIngredientUnitIds,
        extractedOutputItems,
        framesUsed: ctx.frame - startFrame,
      }
    }

    ctx.sendC2S(encodePickupInventoryToCursor(invItem.unitId))
    safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === invItem.unitId)
    if (ctx.observePlayer().cursorItemUnitId !== invItem.unitId || remainingBudget(ctx, endFrame) < 4) {
      return {
        ok: false,
        cubeUnitId: cube.unitId,
        insertedIngredientUnitIds,
        extractedOutputItems,
        framesUsed: ctx.frame - startFrame,
      }
    }

    ctx.sendC2S(encodeC2sPlaceCursorInContainer(invItem.unitId, cube.unitId))
    safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === 0)
    if (ctx.observePlayer().cursorItemUnitId !== 0) {
      return {
        ok: false,
        cubeUnitId: cube.unitId,
        insertedIngredientUnitIds,
        extractedOutputItems,
        framesUsed: ctx.frame - startFrame,
      }
    }
    insertedIngredientUnitIds.push(invItem.unitId)
    reservedCubeUnitIds.add(invItem.unitId)
  }

  if (remainingBudget(ctx, endFrame) < 4) {
    return {
      ok: false,
      cubeUnitId: cube.unitId,
      insertedIngredientUnitIds,
      extractedOutputItems,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Step 2: Open Horadric Cube UI via `C2S 0x20` (`UseInventoryItem` on `box`).
  const plrForOpen = ctx.observePlayer()
  ctx.sendC2S(encodeUseInventoryItem(cube.unitId, plrForOpen.x, plrForOpen.y))
  safeStep(ctx, 2, endFrame)

  let ok = false
  try {
    // Step 3: Emit `C2S 0x4F (0x18)` (Transmute) and wait for result.
    if (remainingBudget(ctx, endFrame) >= 2) {
      ctx.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_TRANSMUTE_CUBE))
      safeStep(ctx, waitAfterTransmute, endFrame)
      ok = true
    }

    // Step 4 (C6): Extract output item(s) from Cube (`invPage=3`) back to inventory (`invPage=0`)
    // WHILE the Cube is STILL OPEN (`bInteract === 1`), BEFORE sending `C2S 0x4F (0x17)`!
    if (ok && extractOutputs) {
      const expectedSet =
        options.expectedOutputCodes !== undefined
          ? new Set(options.expectedOutputCodes.map((c) => c.trim()))
          : undefined
      const postInv = getInventory(ctx)
      const cubeItems = postInv.filter((it) => {
        if (it.isCursor || it.animMode !== 0 || it.invPage !== C2S_INV_PAGE_CUBE) return false
        if (expectedSet !== undefined) return expectedSet.has(it.code.trim())
        return true
      })

      for (let i = 0; i < cubeItems.length; i++) {
        if (remainingBudget(ctx, endFrame) < 4) {
          ok = false
          break
        }
        const outItem = cubeItems[i]!
        const slot = findFreeInventoryGridSlot(
          getInventory(ctx),
          outItem.code,
          (code) => resolveItemGridSize(ctx, code),
        )
        if (slot === null) {
          ok = false
          break
        }

        ctx.sendC2S(encodePickupInventoryToCursor(outItem.unitId))
        safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === outItem.unitId)
        if (ctx.observePlayer().cursorItemUnitId !== outItem.unitId || remainingBudget(ctx, endFrame) < 2) {
          ok = false
          break
        }

        ctx.sendC2S(
          encodeC2sPlaceCursorInBuffer(outItem.unitId, slot.x, slot.y, C2S_INV_PAGE_INVENTORY),
        )
        safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === 0)
        if (ctx.observePlayer().cursorItemUnitId !== 0) {
          ok = false
          break
        }
        extractedOutputItems.push({
          unitId: outItem.unitId,
          code: outItem.code.trim(),
          gridX: slot.x,
          gridY: slot.y,
        })
      }

      if (expectedSet !== undefined) {
        const finalInv = getInventory(ctx)
        for (const reqCode of expectedSet) {
          const present =
            extractedOutputItems.some((e) => e.code === reqCode) ||
            finalInv.some((it) => it.isInventory && it.code.trim() === reqCode)
          if (!present) {
            ok = false
            break
          }
        }
      }
    }
  } finally {
    // Step 5 (C6): Always emit `C2S 0x4F (0x17)` (Close Cube) LAST.
    if (ctx.frame < ctx.maxFrames) {
      ctx.sendC2S(encodeC2sTradeButton(C2S_TRADE_BUTTON_CLOSE_CUBE))
      safeStep(ctx, 2, ctx.maxFrames)
    }
  }

  return {
    ok,
    cubeUnitId: cube.unitId,
    insertedIngredientUnitIds,
    extractedOutputItems,
    framesUsed: ctx.frame - startFrame,
  }
}

export interface PlaceHoradricStaffOptions {
  readonly maxFrames?: number | undefined
  readonly subAction?: number | undefined
  readonly waitFramesAfterInsert?: number | undefined
}

export interface PlaceHoradricStaffResult {
  readonly ok: boolean
  readonly orificeUnitId: number
  readonly staffItemGuid: number
  readonly portalOpened: boolean
  readonly framesUsed: number
}

/**
 * Place the Horadric Staff (`hst`) into the Act 2 Horadric Orifice (`Obj 152`) strictly obeying
 * C6 packet ordering:
 * 1. Walk adjacent to `Obj 152` with an empty cursor.
 * 2. Emit **`C2S 0x13` on `Obj 152` FIRST** (`ACT2Q6_OperateHoradricOrificeObject`, `S2C 0x58` +
 *    mode `0 -> 1`).
 * 3. Pick `hst` onto cursor (`C2S 0x19`) and emit **`C2S 0x44 (2, orificeObjId, staffGuid, 3)`**.
 * 4. Wait for staff consumption / `Obj 100` (Duriel's Lair) portal opening.
 */
export function placeHoradricStaffInOrifice(
  ctx: BotPrimitiveContext,
  orificeObjId: number,
  staffItemGuid: number,
  options: PlaceHoradricStaffOptions = {},
): PlaceHoradricStaffResult {
  const startFrame = ctx.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 450
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, budget | 0))
  const subAction =
    options.subAction !== undefined ? options.subAction : C2S_ORIFICE_SUBACTION_INSERT
  const waitAfterInsert =
    options.waitFramesAfterInsert !== undefined ? options.waitFramesAfterInsert : 30
  const startArea = ctx.currentAreaId

  const findOrifice = (): ObservedObject | undefined => {
    if (orificeObjId > 0) {
      return getActiveUnits(ctx).objects.find((o) => o.unitId === (orificeObjId >>> 0))
    }
    return findObjectInArea(ctx, startArea, (o) => o.classId === HORADRIC_ORIFICE_CLASS_ID)
  }

  let orifice = findOrifice()
  if (orifice === undefined) {
    orifice = walkToObjectPresetIfUnloaded(
      ctx,
      startArea,
      HORADRIC_ORIFICE_CLASS_ID,
      endFrame,
      findOrifice,
    )
  }
  if (orifice === undefined || remainingBudget(ctx, endFrame) < 6) {
    return {
      ok: false,
      orificeUnitId: orificeObjId >>> 0,
      staffItemGuid: staffItemGuid >>> 0,
      portalOpened: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Must approach and emit `C2S 0x13` with an empty cursor (`PLAYER_IsBusyWithCursorOrNpcInteract === 0`).
  if (ctx.observePlayer().cursorItemUnitId !== 0) {
    return {
      ok: false,
      orificeUnitId: orifice.unitId,
      staffItemGuid: staffItemGuid >>> 0,
      portalOpened: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const walkBudget = Math.max(0, remainingBudget(ctx, endFrame) - 25)
  if (walkBudget > 0) {
    ctx.walkTo(orifice.x, orifice.y, {
      arrivalRadius: 3,
      maxFrames: walkBudget,
    })
  }
  const pAfterWalk = ctx.observePlayer()
  if (
    remainingBudget(ctx, endFrame) < 6 ||
    chebyshevDist(pAfterWalk.x, pAfterWalk.y, orifice.x, orifice.y) > 6
  ) {
    return {
      ok: false,
      orificeUnitId: orifice.unitId,
      staffItemGuid: staffItemGuid >>> 0,
      portalOpened: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Resolve Horadric Staff item GUID (`staffItemGuid` or lookup `hst` in inventory).
  const invBefore = getInventory(ctx)
  const resolvedStaff =
    staffItemGuid > 0
      ? invBefore.find((it) => it.unitId === (staffItemGuid >>> 0))
      : invBefore.find((it) => it.isInventory && it.code.trim() === 'hst')
  if (resolvedStaff === undefined) {
    return {
      ok: false,
      orificeUnitId: orifice.unitId,
      staffItemGuid: staffItemGuid >>> 0,
      portalOpened: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Step 1 (C6): Emit `C2S 0x13` on `Obj 152` FIRST (triggers `S2C 0x58` + orifice mode `0 -> 1`).
  const orificeId = orifice.unitId
  ctx.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, orificeId))
  safeStep(ctx, 6, endFrame, () => {
    const fresh = getActiveUnits(ctx).objects.find((o) => o.unitId === orificeId)
    return (fresh !== undefined && fresh.animMode !== 0) || ctx.observePlayer().isInteracting
  })

  if (remainingBudget(ctx, endFrame) < 4) {
    return {
      ok: false,
      orificeUnitId: orificeId,
      staffItemGuid: resolvedStaff.unitId,
      portalOpened: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Step 2: Pick Horadric Staff (`hst`) onto cursor via `C2S 0x19`.
  ctx.sendC2S(encodePickupInventoryToCursor(resolvedStaff.unitId))
  safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === resolvedStaff.unitId)
  if (
    ctx.observePlayer().cursorItemUnitId !== resolvedStaff.unitId ||
    remainingBudget(ctx, endFrame) < 2
  ) {
    return {
      ok: false,
      orificeUnitId: orificeId,
      staffItemGuid: resolvedStaff.unitId,
      portalOpened: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Step 3: Emit `C2S 0x44 (2, orificeObjId, staffItemGuid, subAction=3)`.
  ctx.sendC2S(encodeC2sStaffInOrifice(orificeId, resolvedStaff.unitId, subAction))

  const hasDurielPortal = (): boolean =>
    getActiveUnits(ctx).objects.some(
      (o) => o.levelId === startArea && o.classId === DURIEL_LAIR_PORTAL_CLASS_ID,
    )

  safeStep(ctx, waitAfterInsert, endFrame, () => hasDurielPortal())
  const portalOpened = hasDurielPortal()
  const staffStillPresent = getInventory(ctx).some((it) => it.unitId === resolvedStaff.unitId)

  return {
    ok: portalOpened || !staffStillPresent,
    orificeUnitId: orificeId,
    staffItemGuid: resolvedStaff.unitId,
    portalOpened,
    framesUsed: ctx.frame - startFrame,
  }
}

export interface EquipQuestWeaponAndOperateOptions {
  readonly bodyLoc?: number | undefined
  readonly maxFrames?: number | undefined
  readonly waitFramesBetweenClicks?: number | undefined
  readonly restoreOriginalWeapon?: boolean | undefined
  readonly waitForFinalMode?: number | undefined
}

export interface EquipQuestWeaponAndOperateResult {
  readonly ok: boolean
  readonly clicksSent: number
  readonly questWeaponUnitId: number | null
  readonly restoredOriginalWeapon: boolean
  readonly framesUsed: number
}

/**
 * Swap/equip a quest weapon (`qf2` Khalim's Will or `hfh` Hellforge Hammer) into `bodyLoc=4`
 * (`C2S 0x19` -> `C2S 0x1D`/`0x1A`), walk adjacent to `objectClassId`, emit `requiredClicks` x
 * `C2S 0x13` (`2x` `Obj 404` Compelling Orb, `3x` `Obj 376` Hellforge), and restore the original
 * weapon if saved.
 */
export function equipQuestWeaponAndOperateObject(
  ctx: BotPrimitiveContext,
  weaponCode: string,
  objectClassId: number,
  requiredClicks: number,
  options: EquipQuestWeaponAndOperateOptions = {},
): EquipQuestWeaponAndOperateResult {
  const startFrame = ctx.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 450
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, budget | 0))
  const bodyLoc = options.bodyLoc !== undefined ? options.bodyLoc : C2S_BODY_LOC_RIGHT_ARM
  const waitBetweenClicks =
    options.waitFramesBetweenClicks !== undefined ? options.waitFramesBetweenClicks : 8
  const shouldRestore = options.restoreOriginalWeapon !== false
  const trimmedCode = weaponCode.trim()
  const clicksGoal = Math.max(1, requiredClicks | 0)
  const startArea = ctx.currentAreaId

  let clicksSent = 0
  let restoredOriginalWeapon = false

  if (remainingBudget(ctx, endFrame) < 6 || ctx.observePlayer().cursorItemUnitId !== 0) {
    return {
      ok: false,
      clicksSent,
      questWeaponUnitId: null,
      restoredOriginalWeapon,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const invStart = getInventory(ctx)
  const equippedAtSlot = invStart.find((it) => it.isEquipped && it.bodyLoc === bodyLoc)
  let savedOriginalUnitId: number | null = null
  let questWeaponUnitId: number | null = null

  if (equippedAtSlot !== undefined && equippedAtSlot.code.trim() === trimmedCode) {
    questWeaponUnitId = equippedAtSlot.unitId
  } else {
    const questItem = invStart.find((it) => it.isInventory && it.code.trim() === trimmedCode)
    if (questItem === undefined) {
      return {
        ok: false,
        clicksSent,
        questWeaponUnitId: null,
        restoredOriginalWeapon,
        framesUsed: ctx.frame - startFrame,
      }
    }
    questWeaponUnitId = questItem.unitId

    // Pick quest weapon onto cursor (`C2S 0x19`).
    ctx.sendC2S(encodePickupInventoryToCursor(questItem.unitId))
    safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === questItem.unitId)
    if (ctx.observePlayer().cursorItemUnitId !== questItem.unitId) {
      return {
        ok: false,
        clicksSent,
        questWeaponUnitId,
        restoredOriginalWeapon,
        framesUsed: ctx.frame - startFrame,
      }
    }

    if (equippedAtSlot !== undefined) {
      savedOriginalUnitId = equippedAtSlot.unitId
      // Swap cursor quest weapon with equipped weapon (`C2S 0x1D`).
      ctx.sendC2S(encodeC2sSwapCursorWithBodyItem(questItem.unitId, bodyLoc))
      safeStep(
        ctx,
        3,
        endFrame,
        () => ctx.observePlayer().cursorItemUnitId === equippedAtSlot.unitId,
      )
      if (ctx.observePlayer().cursorItemUnitId !== equippedAtSlot.unitId) {
        return {
          ok: false,
          clicksSent,
          questWeaponUnitId,
          restoredOriginalWeapon,
          framesUsed: ctx.frame - startFrame,
        }
      }
      // Stow displaced original weapon into a free 10x4 inventory slot (`C2S 0x18`).
      const stowSlot = findFreeInventoryGridSlot(
        getInventory(ctx),
        equippedAtSlot.code,
        (code) => resolveItemGridSize(ctx, code),
      )
      if (stowSlot === null || remainingBudget(ctx, endFrame) < 4) {
        return {
          ok: false,
          clicksSent,
          questWeaponUnitId,
          restoredOriginalWeapon,
          framesUsed: ctx.frame - startFrame,
        }
      }
      ctx.sendC2S(
        encodeC2sPlaceCursorInBuffer(
          equippedAtSlot.unitId,
          stowSlot.x,
          stowSlot.y,
          C2S_INV_PAGE_INVENTORY,
        ),
      )
      safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === 0)
      if (ctx.observePlayer().cursorItemUnitId !== 0) {
        return {
          ok: false,
          clicksSent,
          questWeaponUnitId,
          restoredOriginalWeapon,
          framesUsed: ctx.frame - startFrame,
        }
      }
    } else {
      // Equip quest weapon into empty `bodyLoc` (`C2S 0x1A`).
      ctx.sendC2S(encodeC2sEquipCursorItem(questItem.unitId, bodyLoc))
      safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === 0)
      if (ctx.observePlayer().cursorItemUnitId !== 0) {
        return {
          ok: false,
          clicksSent,
          questWeaponUnitId,
          restoredOriginalWeapon,
          framesUsed: ctx.frame - startFrame,
        }
      }
    }
  }

  let operatedOk = false
  try {
    const findTargetObj = (): ObservedObject | undefined =>
      findObjectInArea(ctx, startArea, (o) => o.classId === (objectClassId | 0))

    let obj = findTargetObj()
    if (obj === undefined) {
      obj = walkToObjectPresetIfUnloaded(ctx, startArea, objectClassId, endFrame, findTargetObj)
    }

    if (obj !== undefined && remainingBudget(ctx, endFrame) > 0) {
      const walkBudget = Math.max(0, remainingBudget(ctx, endFrame) - clicksGoal * 4 - 10)
      if (walkBudget > 0) {
        ctx.walkTo(obj.x, obj.y, {
          arrivalRadius: 3,
          maxFrames: walkBudget,
        })
      }
      const pAfterWalk = ctx.observePlayer()
      if (chebyshevDist(pAfterWalk.x, pAfterWalk.y, obj.x, obj.y) <= 5) {
        const objId = obj.unitId
        for (let click = 0; click < clicksGoal; click++) {
          if (remainingBudget(ctx, endFrame) < 2) break
          ctx.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, objId))
          clicksSent++
          safeStep(ctx, waitBetweenClicks, endFrame)
        }
        if (options.waitForFinalMode !== undefined) {
          const fresh = getActiveUnits(ctx).objects.find((o) => o.unitId === objId)
          operatedOk =
            clicksSent === clicksGoal &&
            fresh !== undefined &&
            fresh.animMode === options.waitForFinalMode
        } else {
          operatedOk = clicksSent === clicksGoal
        }
      }
    }
  } finally {
    // Restore original weapon to `bodyLoc` if we displaced it earlier.
    if (
      shouldRestore &&
      savedOriginalUnitId !== null &&
      ctx.observePlayer().cursorItemUnitId === 0 &&
      ctx.frame + 6 <= ctx.maxFrames
    ) {
      const postInv = getInventory(ctx)
      const savedInInv = postInv.find(
        (it) => it.isInventory && it.unitId === savedOriginalUnitId,
      )
      if (savedInInv !== undefined) {
        ctx.sendC2S(encodePickupInventoryToCursor(savedOriginalUnitId))
        safeStep(ctx, 3, ctx.maxFrames, () => ctx.observePlayer().cursorItemUnitId === savedOriginalUnitId)
        if (ctx.observePlayer().cursorItemUnitId === savedOriginalUnitId) {
          const curEquipped = getInventory(ctx).find((it) => it.isEquipped && it.bodyLoc === bodyLoc)
          if (curEquipped !== undefined) {
            ctx.sendC2S(encodeC2sSwapCursorWithBodyItem(savedOriginalUnitId, bodyLoc))
            safeStep(
              ctx,
              3,
              ctx.maxFrames,
              () => ctx.observePlayer().cursorItemUnitId === curEquipped.unitId,
            )
            if (ctx.observePlayer().cursorItemUnitId === curEquipped.unitId) {
              const slot = findFreeInventoryGridSlot(
                getInventory(ctx),
                curEquipped.code,
                (code) => resolveItemGridSize(ctx, code),
              )
              if (slot !== null && ctx.frame + 2 <= ctx.maxFrames) {
                ctx.sendC2S(
                  encodeC2sPlaceCursorInBuffer(
                    curEquipped.unitId,
                    slot.x,
                    slot.y,
                    C2S_INV_PAGE_INVENTORY,
                  ),
                )
                safeStep(ctx, 3, ctx.maxFrames, () => ctx.observePlayer().cursorItemUnitId === 0)
              }
            }
          } else {
            ctx.sendC2S(encodeC2sEquipCursorItem(savedOriginalUnitId, bodyLoc))
            safeStep(ctx, 3, ctx.maxFrames, () => ctx.observePlayer().cursorItemUnitId === 0)
          }
          restoredOriginalWeapon = getInventory(ctx).some(
            (it) => it.isEquipped && it.bodyLoc === bodyLoc && it.unitId === savedOriginalUnitId,
          )
        }
      }
    }
  }

  return {
    ok: operatedOk,
    clicksSent,
    questWeaponUnitId,
    restoredOriginalWeapon,
    framesUsed: ctx.frame - startFrame,
  }
}

export interface UseRedOrSpecialPortalOptions {
  readonly maxFrames?: number | undefined
  readonly clearIntroAfterActChange?: boolean | undefined
  readonly interactAttempts?: number | undefined
}

export interface UseRedOrSpecialPortalResult {
  readonly ok: boolean
  readonly portalUnitId: number | null
  readonly startAreaId: number
  readonly finalAreaId: number
  readonly clearedPlayerIntro: boolean
  readonly framesUsed: number
}

/**
 * Walk to a red or special portal object (`Obj 60, 100, 298, 342, 563, 565, 566`), emit
 * `C2S 0x13`, wait for area transition to `expectedDestAreaId`, and optionally emit `C2S 0x48`
 * (`ClearPlayerIntro`) after crossing an Act boundary (C9).
 */
export function useRedOrSpecialPortal(
  ctx: BotPrimitiveContext,
  portalClassId: number,
  expectedDestAreaId: number,
  options: UseRedOrSpecialPortalOptions = {},
): UseRedOrSpecialPortalResult {
  const startFrame = ctx.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 450
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, budget | 0))
  const maxAttempts = options.interactAttempts !== undefined ? options.interactAttempts : 3
  const startAreaId = ctx.currentAreaId
  const destArea = expectedDestAreaId | 0

  if (destArea > 0 && startAreaId === destArea) {
    return {
      ok: true,
      portalUnitId: null,
      startAreaId,
      finalAreaId: startAreaId,
      clearedPlayerIntro: false,
      framesUsed: 0,
    }
  }

  const findPortal = (): ObservedObject | undefined => {
    const exactDest =
      destArea > 0
        ? findObjectInArea(
            ctx,
            startAreaId,
            (o) => o.classId === (portalClassId | 0) && o.portalDestLevelId === destArea,
          )
        : undefined
    if (exactDest !== undefined) return exactDest
    return findObjectInArea(ctx, startAreaId, (o) => o.classId === (portalClassId | 0))
  }

  let portal = findPortal()
  if (portal === undefined) {
    portal = walkToObjectPresetIfUnloaded(ctx, startAreaId, portalClassId, endFrame, findPortal)
  }
  if (portal === undefined || remainingBudget(ctx, endFrame) < 2) {
    return {
      ok: false,
      portalUnitId: null,
      startAreaId,
      finalAreaId: ctx.currentAreaId,
      clearedPlayerIntro: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Respect 5,000ms server portal cooldown (`pPlayerData+0x160`) before clicking portal.
  const plrBefore = ctx.observePlayer()
  if (plrBefore.portalCooldownRemainingMs > 0) {
    const waitFrames = Math.ceil(plrBefore.portalCooldownRemainingMs / 40) + 2
    safeStep(ctx, waitFrames, endFrame)
  }
  if (
    remainingBudget(ctx, endFrame) < 2 ||
    ctx.observePlayer().portalCooldownRemainingMs > 0
  ) {
    return {
      ok: false,
      portalUnitId: portal.unitId,
      startAreaId,
      finalAreaId: ctx.currentAreaId,
      clearedPlayerIntro: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const walkBudget = Math.max(0, remainingBudget(ctx, endFrame) - 40)
  if (walkBudget > 0) {
    ctx.walkTo(portal.x, portal.y, {
      arrivalRadius: 2,
      maxFrames: walkBudget,
    })
  }
  const pAfterWalk = ctx.observePlayer()
  if (chebyshevDist(pAfterWalk.x, pAfterWalk.y, portal.x, portal.y) > 6) {
    return {
      ok: false,
      portalUnitId: portal.unitId,
      startAreaId,
      finalAreaId: ctx.currentAreaId,
      clearedPlayerIntro: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const isArrived = (): boolean =>
    destArea > 0 ? ctx.currentAreaId === destArea : ctx.currentAreaId !== startAreaId

  const portalId = portal.unitId
  for (let attempt = 0; attempt < maxAttempts && remainingBudget(ctx, endFrame) > 0; attempt++) {
    ctx.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_OBJECT, portalId))
    safeStep(ctx, 20, endFrame, isArrived)
    if (isArrived()) break
  }

  const arrived = isArrived()
  let clearedPlayerIntro = false
  if (arrived && options.clearIntroAfterActChange === true && ctx.frame < ctx.maxFrames) {
    ctx.sendC2S(encodeC2sClearPlayerIntro())
    safeStep(ctx, 2, ctx.maxFrames)
    clearedPlayerIntro = true
  }

  return {
    ok: arrived,
    portalUnitId: portalId,
    startAreaId,
    finalAreaId: ctx.currentAreaId,
    clearedPlayerIntro,
    framesUsed: ctx.frame - startFrame,
  }
}

export interface StepMultiWaveTriggerOptions {
  readonly searchRadius?: number | undefined
  readonly skillId?: number | undefined
  readonly maxTotalFrames?: number | undefined
  readonly engageMaxFramesPerWave?: number | undefined
  readonly stopWhen?: (() => boolean) | undefined
}

export interface StepMultiWaveTriggerResult {
  readonly ok: boolean
  readonly wavesCleared: number
  readonly totalKills: number
  readonly stoppedByCondition: boolean
  readonly framesUsed: number
}

/**
 * Wait for and clear sequential hostile waves around `anchorPos` (e.g., `L131` Throne of
 * Destruction 5 Baal waves, `L78` Gidbinn 7-tick spawn).
 *
 * Strictly ignores non-killable units (`isKillable === false`, such as `543:baalthrone` and
 * `545:baaltaunt`) and friendly/NPC units so the bot never deadlocks attacking an invulnerable unit.
 */
export function stepMultiWaveTrigger(
  ctx: BotPrimitiveContext,
  anchorPos: ObservedPoint,
  totalWaves: number,
  maxWaitFramesPerWave: number,
  options: StepMultiWaveTriggerOptions = {},
): StepMultiWaveTriggerResult {
  const startFrame = ctx.frame
  const wavesGoal = Math.max(1, totalWaves | 0)
  const waitPerWave = Math.max(1, maxWaitFramesPerWave | 0)
  const engagePerWave =
    options.engageMaxFramesPerWave !== undefined ? options.engageMaxFramesPerWave : 400
  const maxTotal =
    options.maxTotalFrames !== undefined
      ? options.maxTotalFrames
      : wavesGoal * (waitPerWave + engagePerWave) + 120
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, maxTotal | 0))
  const searchRadius = options.searchRadius !== undefined ? options.searchRadius : 36
  const searchRadiusSq = searchRadius * searchRadius
  const levelId = ctx.currentAreaId

  let wavesCleared = 0
  let totalKills = 0
  let stoppedByCondition = false

  const findKillableHostiles = (): readonly ObservedMonster[] => {
    const units = getActiveUnits(ctx)
    return units.monsters.filter(
      (m) =>
        m.levelId === levelId &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc &&
        distSq(anchorPos.x, anchorPos.y, m.x, m.y) <= searchRadiusSq,
    )
  }

  // Walk to anchor position first.
  const plrStart = ctx.observePlayer()
  if (chebyshevDist(plrStart.x, plrStart.y, anchorPos.x, anchorPos.y) > 4 && remainingBudget(ctx, endFrame) > 0) {
    ctx.walkTo(anchorPos.x, anchorPos.y, {
      arrivalRadius: 4,
      maxFrames: Math.min(180, remainingBudget(ctx, endFrame)),
      stopWhen: options.stopWhen,
    })
  }

  for (let w = 0; w < wavesGoal && remainingBudget(ctx, endFrame) > 0; w++) {
    if (options.stopWhen !== undefined && options.stopWhen()) {
      stoppedByCondition = true
      break
    }

    if (findKillableHostiles().length === 0) {
      safeStep(ctx, waitPerWave, endFrame, () => {
        if (options.stopWhen !== undefined && options.stopWhen()) return true
        return findKillableHostiles().length > 0
      })
    }

    if (options.stopWhen !== undefined && options.stopWhen()) {
      stoppedByCondition = true
      break
    }

    const waveMonsters = findKillableHostiles()
    if (waveMonsters.length === 0) {
      break
    }

    const waveTargetClasses = Array.from(new Set(waveMonsters.map((m) => m.classId))).sort(
      (a, b) => a - b,
    )
    const fight = ctx.engageMonsters({
      levelId,
      searchRadius,
      skillId: options.skillId,
      targetClassIds: waveTargetClasses,
      maxFrames: Math.min(engagePerWave, remainingBudget(ctx, endFrame)),
      stopWhen: () => {
        if (options.stopWhen !== undefined && options.stopWhen()) return true
        return findKillableHostiles().length === 0
      },
    })
    totalKills += fight.killedCount

    if (options.stopWhen !== undefined && options.stopWhen()) {
      stoppedByCondition = true
      if (findKillableHostiles().length === 0) {
        wavesCleared++
      }
      break
    }

    if (findKillableHostiles().length === 0) {
      wavesCleared++
    } else {
      break
    }

    // Re-center near anchor between waves so proximity-triggered waves spawn reliably.
    if (w + 1 < wavesGoal && remainingBudget(ctx, endFrame) > 0) {
      const pNow = ctx.observePlayer()
      if (chebyshevDist(pNow.x, pNow.y, anchorPos.x, anchorPos.y) > 10) {
        ctx.walkTo(anchorPos.x, anchorPos.y, {
          arrivalRadius: 4,
          maxFrames: Math.min(80, remainingBudget(ctx, endFrame)),
          stopWhen: () => {
            if (options.stopWhen !== undefined && options.stopWhen()) return true
            return findKillableHostiles().length > 0
          },
        })
      }
    }
  }

  return {
    ok: stoppedByCondition || wavesCleared >= wavesGoal,
    wavesCleared,
    totalKills,
    stoppedByCondition,
    framesUsed: ctx.frame - startFrame,
  }
}

export interface InteractWithNpcServiceOptions {
  readonly scrollIds?: readonly number[] | undefined
  readonly serviceMenuOption?: number | undefined
  readonly cursorItemCode?: string | undefined
  readonly cursorItemUnitId?: number | undefined
  readonly closeAfter?: boolean | undefined
  readonly clearIntroAfterActChange?: boolean | undefined
  readonly maxFrames?: number | undefined
}

export interface InteractWithNpcServiceResult {
  readonly ok: boolean
  readonly npcUnitId: number | null
  readonly cursorItemUnitId: number | null
  readonly transitionedArea: boolean
  readonly clearedPlayerIntro: boolean
  readonly framesUsed: number
}

/**
 * Interact with a town/quest NPC service (Meshif/Tyrael Act travel, quest scrolls, Larzuk socket,
 * Anya personalize, Charsi imbue) in strict 1.13c C6 & C9 packet order:
 * 1. Walk adjacent with empty cursor -> `C2S 0x13` -> `C2S 0x2F`.
 * 2. Optional `C2S 0x31` quest scrolls.
 * 3. Optional `C2S 0x19` cursor item pickup **WHILE NPC dialog is open**.
 * 4. Optional `C2S 0x38 (serviceMenuOption, npcGuid, cursorItemGuid)`.
 * 5. `C2S 0x30` close (if still interacting in the starting area).
 * 6. Optional `C2S 0x48` (`ClearPlayerIntro`) after Act transition.
 */
export function interactWithNpcService(
  ctx: BotPrimitiveContext,
  npcClassId: number,
  options: InteractWithNpcServiceOptions = {},
): InteractWithNpcServiceResult {
  const startFrame = ctx.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 320
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, budget | 0))
  const startAreaId = ctx.currentAreaId
  const startAct = ctx.observePlayer().act
  const needsCursorItem =
    options.cursorItemUnitId !== undefined || options.cursorItemCode !== undefined

  // C6: C2S 0x13 rejects if cursor already holds an item (`PLAYER_IsBusyWithCursorOrNpcInteract`).
  if (remainingBudget(ctx, endFrame) < 4 || ctx.observePlayer().cursorItemUnitId !== 0) {
    return {
      ok: false,
      npcUnitId: null,
      cursorItemUnitId: null,
      transitionedArea: false,
      clearedPlayerIntro: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  // Step 1 & 2: Walk -> `C2S 0x13` -> `C2S 0x2F` -> optional `C2S 0x31` scrolls, keeping dialog open.
  const openBudget = Math.max(0, remainingBudget(ctx, endFrame) - 20)
  const opened = ctx.talkToNpc(npcClassId, {
    scrollIds: options.scrollIds,
    closeAfter: false,
    maxFrames: openBudget > 0 ? openBudget : remainingBudget(ctx, endFrame),
  })
  if (!opened) {
    return {
      ok: false,
      npcUnitId: null,
      cursorItemUnitId: null,
      transitionedArea: ctx.currentAreaId !== startAreaId,
      clearedPlayerIntro: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const plrOpen = ctx.observePlayer()
  const matchedNpc = getActiveUnits(ctx).npcs.find(
    (n) =>
      n.classId === (npcClassId | 0) &&
      n.levelId === plrOpen.areaId &&
      (plrOpen.interactUnitId === 0 || n.unitId === plrOpen.interactUnitId),
  )
  const npcUnitId =
    plrOpen.isInteracting && plrOpen.interactUnitId !== 0
      ? plrOpen.interactUnitId
      : matchedNpc !== undefined
        ? matchedNpc.unitId
        : null

  if (npcUnitId === null) {
    return {
      ok: false,
      npcUnitId: null,
      cursorItemUnitId: null,
      transitionedArea: ctx.currentAreaId !== startAreaId,
      clearedPlayerIntro: false,
      framesUsed: ctx.frame - startFrame,
    }
  }

  let pickedCursorUid: number | null = null
  let ok = true
  try {
    // Step 3 (C6): Pick cursor item via `C2S 0x19` WHILE NPC dialog is open.
    if (needsCursorItem) {
      const inv = getInventory(ctx)
      const targetItem = inv.find((it) => {
        if (!it.isInventory) return false
        if (options.cursorItemUnitId !== undefined) {
          return it.unitId === (options.cursorItemUnitId >>> 0)
        }
        return it.code.trim() === options.cursorItemCode!.trim()
      })
      if (targetItem === undefined || remainingBudget(ctx, endFrame) < 4) {
        ok = false
      } else {
        ctx.sendC2S(encodePickupInventoryToCursor(targetItem.unitId))
        safeStep(ctx, 3, endFrame, () => ctx.observePlayer().cursorItemUnitId === targetItem.unitId)
        if (ctx.observePlayer().cursorItemUnitId === targetItem.unitId) {
          pickedCursorUid = targetItem.unitId
        } else {
          ok = false
        }
      }
    }

    // Step 4: Optional NPC service menu request (`C2S 0x38`).
    if (ok && options.serviceMenuOption !== undefined) {
      if (remainingBudget(ctx, endFrame) < 2) {
        ok = false
      } else {
        ctx.sendC2S(
          encodeNpcMenuRequest(
            options.serviceMenuOption,
            npcUnitId,
            pickedCursorUid !== null ? pickedCursorUid : 0,
          ),
        )
        safeStep(ctx, 8, endFrame, () => ctx.currentAreaId !== startAreaId)
      }
    }
  } finally {
    // Step 5: Close NPC dialog (`C2S 0x30`) if still interacting in the starting area.
    if (options.closeAfter !== false && ctx.frame < ctx.maxFrames) {
      const pAfter = ctx.observePlayer()
      if (pAfter.isInteracting && pAfter.areaId === startAreaId) {
        ctx.sendC2S(encodeNpcCancel(npcUnitId, C2S_UNIT_TYPE_MONSTER))
        safeStep(ctx, 2, ctx.maxFrames)
      }
    }
  }

  // Step 6 (C9): Clear `pPlayerData+0x4C` (`bBusy`) after an Act transition via `C2S 0x48`.
  const plrFinal = ctx.observePlayer()
  const transitionedArea = ctx.currentAreaId !== startAreaId || plrFinal.act !== startAct
  let clearedPlayerIntro = false
  if (
    ok &&
    options.clearIntroAfterActChange === true &&
    transitionedArea &&
    ctx.frame < ctx.maxFrames
  ) {
    ctx.sendC2S(encodeC2sClearPlayerIntro())
    safeStep(ctx, 2, ctx.maxFrames)
    clearedPlayerIntro = true
  }

  return {
    ok,
    npcUnitId,
    cursorItemUnitId: pickedCursorUid,
    transitionedArea,
    clearedPlayerIntro,
    framesUsed: ctx.frame - startFrame,
  }
}

export interface DestroyBarricadeOptions {
  readonly maxFrames?: number | undefined
  readonly searchRadius?: number | undefined
  readonly skillId?: number | undefined
  readonly maxTargets?: number | undefined
  readonly exploreIfNoneVisible?: boolean | undefined
}

export interface DestroyBarricadeResult {
  readonly ok: boolean
  readonly destroyedCount: number
  readonly destroyedUnitIds: readonly number[]
  readonly remainingVisibleCount: number
  readonly framesUsed: number
}

/**
 * Explicitly locate and destroy Act 5 monster-typed destructibles (`434:prisondoor`,
 * `435:barricadetower`, `isKillable && align === 0`) via genuine C2S attack/skill packets.
 */
export function destroyBarricadeOrPrisonDoor(
  ctx: BotPrimitiveContext,
  targetClassIds: readonly number[] = [
    ACT5_DESTRUCTIBLE_CLASS_IDS.PRISON_DOOR,
    ACT5_DESTRUCTIBLE_CLASS_IDS.BARRICADE_TOWER,
  ],
  options: DestroyBarricadeOptions = {},
): DestroyBarricadeResult {
  const startFrame = ctx.frame
  const budget = options.maxFrames !== undefined ? options.maxFrames : 450
  const endFrame = Math.min(ctx.maxFrames, startFrame + Math.max(0, budget | 0))
  const searchRadius = options.searchRadius !== undefined ? options.searchRadius : 48
  const levelId = ctx.currentAreaId

  if (targetClassIds.length === 0 || remainingBudget(ctx, endFrame) <= 0) {
    return {
      ok: false,
      destroyedCount: 0,
      destroyedUnitIds: [],
      remainingVisibleCount: 0,
      framesUsed: 0,
    }
  }

  const targetSet = new Set<number>(targetClassIds.map((c) => c | 0))
  const findVisibleTargets = (): readonly ObservedMonster[] =>
    getActiveUnits(ctx).monsters.filter(
      (m) =>
        m.levelId === levelId &&
        targetSet.has(m.classId) &&
        m.isHostile &&
        m.isKillable &&
        !m.isDead &&
        !m.isNpc,
    )

  // If no barricade/prison door is loaded yet, walk to the nearest Room2 preset for `targetClassIds`.
  if (findVisibleTargets().length === 0 && remainingBudget(ctx, endFrame) > 0) {
    const plr = ctx.observePlayer()
    const room2s = getLevelRoom2s(ctx, levelId)
    let bestPreset: ObservedPoint | null = null
    let bestD = Number.MAX_SAFE_INTEGER
    for (let i = 0; i < room2s.length; i++) {
      const presets = room2s[i]!.presets
      for (let j = 0; j < presets.length; j++) {
        const pre = presets[j]!
        if (pre.unitType === C2S_UNIT_TYPE_MONSTER && targetSet.has(pre.classId)) {
          const d = distSq(plr.x, plr.y, pre.x, pre.y)
          if (d < bestD) {
            bestD = d
            bestPreset = { x: pre.x, y: pre.y }
          }
        }
      }
    }
    if (bestPreset !== null) {
      ctx.walkTo(bestPreset.x, bestPreset.y, {
        arrivalRadius: 6,
        maxFrames: Math.min(200, remainingBudget(ctx, endFrame)),
        stopWhen: () => findVisibleTargets().length > 0,
      })
    } else if (options.exploreIfNoneVisible === true) {
      ctx.exploreCurrentLevel({
        engageMonsters: false,
        maxFrames: Math.min(250, remainingBudget(ctx, endFrame)),
        stopWhen: () => findVisibleTargets().length > 0,
      })
    }
  }

  if (findVisibleTargets().length === 0 || remainingBudget(ctx, endFrame) <= 0) {
    const rem = findVisibleTargets().length
    return {
      ok: false,
      destroyedCount: 0,
      destroyedUnitIds: [],
      remainingVisibleCount: rem,
      framesUsed: ctx.frame - startFrame,
    }
  }

  const fight = ctx.engageMonsters({
    levelId,
    searchRadius,
    skillId: options.skillId,
    targetClassIds,
    priorityClassIds: targetClassIds,
    maxKills: options.maxTargets,
    maxFrames: remainingBudget(ctx, endFrame),
  })
  const remaining = findVisibleTargets().length

  return {
    ok: fight.killedCount > 0 && (options.maxTargets !== undefined ? fight.killedCount >= options.maxTargets : remaining === 0),
    destroyedCount: fight.killedCount,
    destroyedUnitIds: fight.killedUnitIds,
    remainingVisibleCount: remaining,
    framesUsed: ctx.frame - startFrame,
  }
}
