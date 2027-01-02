/**
 * Diablo II v1.13c Bone Armor (#68, `States.txt` row 14 `bonearmor`) orbiting bone-shield overlays.
 *
 * Ground truth (D2Client.dll 1.13c, ImageBase 0x6FAB0000):
 * - `States.txt` bonearmor: `nooverlays=1`, `setfunc=6`, `remfunc=3`, overlay1..4 = bonearmor_front (#141),
 *   bonearmor_back (#142), bonearmor_null1 (#143), bonearmor_null2 (#144), castoverlay = bonearmor_cast (#140).
 *   `nooverlays` keeps the generic state-overlay path from drawing them; the set function owns them.
 * - StateSetFunc table `0x6FB92678` (indexed by the States.txt `setfunc` value), entry [6] = `0x6FB23230`:
 *   1. reads the state's stat list: `cur = STAT bonearmor (132)`, `max = STAT bonearmormax (133)`
 *      (ItemStatCost.txt; both `Send Bits = 32`, sent with S2C 0xA8 / 0xAA) and the previous bone count
 *      `old = STAT shortparam1 (355)`;
 *   2. `n = 3; if (cur < max/3) n = 2; if (cur < 2*(max/3)) n--` (max/3 = signed `imul 0x55555556`), and
 *      stores `n` back into stat 355;
 *   3. `n > old`: runs remfunc[3] `0x6FB22A50` (removes cast/front/back/null overlays), then creates
 *      bonearmor_null1 as an overlay of type 7 when `n >= 3`, bonearmor_null2 as type 7 when `n >= 2`, and
 *      bonearmor_cast as type 4 with follow-ups (bonearmor_front, bonearmor_back);
 *   4. `n < old`: removes `old - n` (bonearmor_front, bonearmor_back) pairs (`0x6FB227F0` → `0x6FB19660`).
 * - Overlay completion switch `0x6FB1C1D7` (table `0x6FB1C384`): type 4 (`0x6FB1C26F`) replaces itself by its
 *   two follow-ups as looping type 3 overlays; type 7 (`0x6FB1C337`) replaces itself by bonearmor_cast type 4
 *   with follow-ups (bonearmor_front, bonearmor_back). The null rows (Frames=2, AnimRate 4 / 2) are therefore
 *   8- and 16-tick delays, giving the 3 bone pairs a 0 / 8 / 16 frame phase offset in the 24-frame orbit.
 * - Overlay.txt rows 0x8C..0x8E are created without replacing an existing overlay of the same index
 *   (`OVERLAY_INDICES_NOT_REPLACED`), so up to three front/back pairs coexist.
 */
import type { ItemStat } from '../../netproto/index.ts'
import { OVERLAY_TXT_ROWS } from '../../common/data/overlay-txt-rows.ts'
import { STATE_OVERLAY_ROW_BY_ID_113C } from './state-cast-overlay-113c.ts'
import type { ClientUnit, ClientUnitOverlay, ClientUnitOverlayChainStep } from './client-unit.ts'

export const STATE_BONEARMOR = 14
export const STATE_CYCLONEARMOR = 151
export const STAT_BONEARMOR = 132
export const STAT_BONEARMORMAX = 133
export const STAT_SHORTPARAM1 = 355

export const OVERLAY_BONEARMOR_CAST = 140
export const OVERLAY_BONEARMOR_FRONT = 141
export const OVERLAY_BONEARMOR_BACK = 142
export const OVERLAY_BONEARMOR_NULL1 = 143
export const OVERLAY_BONEARMOR_NULL2 = 144

export const OVERLAY_CYCLONEARMOR_1_FRONT = 207
export const OVERLAY_CYCLONEARMOR_1_BACK = 208
export const OVERLAY_CYCLONEARMOR_2_FRONT = 209
export const OVERLAY_CYCLONEARMOR_2_BACK = 210
export const OVERLAY_CYCLONEARMOR_3_FRONT = 211
export const OVERLAY_CYCLONEARMOR_3_BACK = 212

const BONEARMOR_OVERLAY_INDICES = [
  OVERLAY_BONEARMOR_CAST,
  OVERLAY_BONEARMOR_FRONT,
  OVERLAY_BONEARMOR_BACK,
  OVERLAY_BONEARMOR_NULL1,
  OVERLAY_BONEARMOR_NULL2,
] as const

const CYCLONEARMOR_FRONT_INDICES = [
  OVERLAY_CYCLONEARMOR_1_FRONT,
  OVERLAY_CYCLONEARMOR_2_FRONT,
  OVERLAY_CYCLONEARMOR_3_FRONT,
] as const

const OVERLAY_INDEX_BY_TOKEN: ReadonlyMap<string, number> = new Map(
  OVERLAY_TXT_ROWS.map((row, idx) => [row.name.trim().toLowerCase(), idx] as const),
)

/** Emulates the per-unit STAT shortparam1 (355) bone counter of the bonearmor stat list. */
const boneCountByUnit = new WeakMap<ClientUnit, number>()
/** Emulates the per-unit STAT shortparam1 (355) tier counter of the cyclonearmor stat list (`0x6FB23000`). */
const cycloneCountByUnit = new WeakMap<ClientUnit, number>()

function overlayRow(index: number) {
  const row = OVERLAY_TXT_ROWS[index]
  if (row === undefined) {
    throw new Error(`Overlay.txt row ${String(index)} missing from overlay.bin`)
  }
  return row
}

function overlayToken(index: number): string {
  return overlayRow(index).name.trim().toLowerCase()
}

/** `0x6FB23230` bone count from the remaining / maximum absorb (8.8 fixed point; only the ratio matters). */
export function computeBoneArmorOverlayCount113c(cur: number, max: number): 1 | 2 | 3 {
  const third = Math.trunc(max / 3)
  let n = cur < third ? 2 : 3
  if (cur < third * 2) n -= 1
  return n as 1 | 2 | 3
}

function readStateStat(stats: readonly ItemStat[] | undefined, statId: number): number {
  if (stats === undefined) return 0
  for (const s of stats) {
    if (s.statId === statId && (s.param ?? 0) === 0) return s.value
  }
  return 0
}

/** Creates a unit overlay from its Overlay.txt row (fields as `attachServerOverlayImpl`). */
export function createOverlayFromTxtRow113c(
  overlayId: number,
  overlayIndex: number,
  loop: boolean,
  onExpire?: readonly ClientUnitOverlayChainStep[],
  overlayType?: number,
): ClientUnitOverlay {
  const row = overlayRow(overlayIndex)
  const resolvedType =
    overlayType ??
    (onExpire !== undefined && onExpire.length > 0
      ? overlayIndex === OVERLAY_BONEARMOR_NULL1 || overlayIndex === OVERLAY_BONEARMOR_NULL2
        ? 7
        : 4
      : undefined)
  return {
    overlayId,
    token: row.name.trim().toLowerCase(),
    frame: 0,
    totalFrames: row.frames,
    animRate: row.animRate,
    loop,
    blendMode: row.trans,
    xOffset: row.xOffset,
    yOffset: row.yOffset,
    preDraw: row.preDraw !== 0,
    startedAtMs: Date.now(),
    ageTicks: 0,
    maxTicks: row.animRate > 0 ? Math.ceil((row.frames * 16) / row.animRate) : Number.POSITIVE_INFINITY,
    lightRadius: row.radius,
    lightColor: [row.red, row.green, row.blue] as const,
    ...(onExpire !== undefined && onExpire.length > 0 ? { onExpire } : {}),
    ...(resolvedType !== undefined ? { overlayType: resolvedType } : {}),
  }
}

const FRONT_BACK_LOOP: readonly ClientUnitOverlayChainStep[] = Object.freeze([
  { overlayIndex: OVERLAY_BONEARMOR_FRONT, loop: true },
  { overlayIndex: OVERLAY_BONEARMOR_BACK, loop: true },
])

/** Type 4: bonearmor_cast, then front/back as looping overlays. */
const CAST_THEN_FRONT_BACK: ClientUnitOverlayChainStep = Object.freeze({
  overlayIndex: OVERLAY_BONEARMOR_CAST,
  loop: false,
  onExpire: FRONT_BACK_LOOP,
  overlayType: 4,
})

/** Type-7 delay overlays (`D2Client 0x6FB23383`/`0x6FB233A3`): never match follow-ups in `0x6FB196CB..0x6FB196DF`. */
const TYPE7_DELAY_OVERLAY_TOKENS_113C = new Set<string>(['bonearmor_null1', 'bonearmor_null2'])

/**
 * `D2Client.dll 0x6FB19660` (`RemoveOverlayById(pUnit, overlayId)`):
 * Removes the FIRST overlay whose row index matches `overlayId` OR which is strictly a type-4 (`LOOPEX`) /
 * type-9 (`AURAEX`) overlay whose follow-up (`onExpire` step or `castForStateId` `overlay1/2`) matches `overlayId`.
 * Type-7 delayed spawners (`bonearmor_null1`/`null2`) are NEVER matched on follow-up lookup (`0x6FB196CB..0x6FB196DF`).
 */
export function removeOverlayById0x6FB19660(unit: ClientUnit, overlayId: number): boolean {
  if (!Number.isInteger(overlayId) || overlayId < 0 || overlayId >= OVERLAY_TXT_ROWS.length) {
    return false
  }
  const targetToken = OVERLAY_TXT_ROWS[overlayId]!.name.trim().toLowerCase()
  const idx = unit.overlays.findIndex((o) => {
    const oToken = o.token.trim().toLowerCase()
    if (oToken === targetToken) return true
    // 0x6FB196CB..0x6FB196DF: ONLY type 4 (`LOOPEX`) and type 9 (`AURAEX`) inspect follow-ups (`+0x08`/`+0x0C`).
    // Type 7 (`bonearmor_null1` #143 / `bonearmor_null2` #144) MUST NOT match follow-ups.
    const isFollowupType =
      o.overlayType === 4 ||
      o.overlayType === 9 ||
      (o.overlayType === undefined &&
        (o.castForStateId !== undefined ||
          (!TYPE7_DELAY_OVERLAY_TOKENS_113C.has(oToken) &&
            o.onExpire !== undefined &&
            o.onExpire.length > 0)))
    if (!isFollowupType) return false
    if (o.onExpire && o.onExpire.length > 0) {
      const visited = new Set<ClientUnitOverlayChainStep>()
      for (const step of o.onExpire) {
        if (visited.has(step)) continue
        visited.add(step)
        if (step.overlayIndex === overlayId) return true
      }
    }
    // Type 4 / Type 9 state `castoverlay` (`0x6FB22C80`): follow-ups are States.txt `overlay1` (+0x08) / `overlay2` (+0x0C).
    if (o.castForStateId !== undefined) {
      const stateRow = STATE_OVERLAY_ROW_BY_ID_113C.get(o.castForStateId)
      if (stateRow) {
        const ov1 = stateRow.overlays[0]?.trim().toLowerCase()
        const ov2 = stateRow.overlays[1]?.trim().toLowerCase()
        if (ov1 === targetToken || ov2 === targetToken) return true
      }
    }
    return false
  })
  if (idx < 0) return false
  unit.overlays = unit.overlays.filter((_, i) => i !== idx)
  return true
}

/**
 * `D2Client.dll 0x6FB19660` (`RemoveUnitOverlay`) wrapper accepting either Overlay.txt row index or token name.
 * Delegates to {@link removeOverlayById0x6FB19660} so all callers share strict type-4/9 follow-up semantics.
 */
export function removeUnitOverlay113c(
  unit: ClientUnit,
  tokenOrIndex: string | number,
): boolean {
  if (typeof tokenOrIndex === 'number') {
    return removeOverlayById0x6FB19660(unit, tokenOrIndex)
  }
  const idx = OVERLAY_INDEX_BY_TOKEN.get(tokenOrIndex.trim().toLowerCase())
  if (idx === undefined) return false
  return removeOverlayById0x6FB19660(unit, idx)
}

/**
 * `D2Client.dll 0x6FB227F0` (`RemoveOverlayVariants(pUnit, baseOverlayId)`):
 * Returns immediately on `< 0`, fetches `oneOfN = D2Common.#10799(baseOverlayId)` (`Overlay.txt 1ofN`, >= 1),
 * and calls `0x6FB19660` (`removeOverlayById0x6FB19660`) for `i = 0 .. oneOfN - 1`.
 */
export function removeOverlayVariants0x6FB227F0(unit: ClientUnit, baseOverlayId: number): number {
  if (!Number.isInteger(baseOverlayId) || baseOverlayId < 0 || baseOverlayId >= OVERLAY_TXT_ROWS.length) {
    return 0
  }
  const oneOfN = Math.max(1, OVERLAY_TXT_ROWS[baseOverlayId]?.oneOfN || 1)
  let removed = 0
  for (let i = 0; i < oneOfN; i++) {
    if (removeOverlayById0x6FB19660(unit, baseOverlayId + i)) {
      removed++
    }
  }
  return removed
}

/** Convenience lookup wrapper around {@link removeOverlayVariants0x6FB227F0} by Overlay.txt name. */
export function removeOverlayVariantsByName0x6FB227F0(unit: ClientUnit, token: string): number {
  const idx = OVERLAY_INDEX_BY_TOKEN.get(token.trim().toLowerCase())
  if (idx === undefined) return 0
  return removeOverlayVariants0x6FB227F0(unit, idx)
}

/** remfunc[3] `0x6FB22A50` body: drops every bonearmor cast/front/back/null overlay of the unit. */
function removeBoneArmorOverlays(unit: ClientUnit): void {
  const tokens = new Set(BONEARMOR_OVERLAY_INDICES.map(overlayToken))
  unit.overlays = unit.overlays.filter((o) => !tokens.has(o.token))
}

/** State 14 ended (remfunc[3]): removes the bone overlays and the stat-355 bone counter with the stat list. */
export function clearBoneArmorOverlays113c(unit: ClientUnit): void {
  removeBoneArmorOverlays(unit)
  boneCountByUnit.delete(unit)
}

/** Returns the cached `shortparam1` (stat 355) bone tier (`1..3`) or `0` if unset. */
export function getBoneArmorShortParam1_113c(unit: ClientUnit): number {
  return boneCountByUnit.get(unit) ?? readStateStat(unit.stats.getStateStats(STATE_BONEARMOR), STAT_SHORTPARAM1)
}

/** Returns the cached `shortparam1` (stat 355) cyclone armor tier (`1..3`) or `0` if unset. */
export function getCycloneArmorShortParam1_113c(unit: ClientUnit): number {
  return cycloneCountByUnit.get(unit) ?? readStateStat(unit.stats.getStateStats(STATE_CYCLONEARMOR), STAT_SHORTPARAM1)
}

/**
 * StateSetFunc[6] `0x6FB23230` for `bonearmor` (state 14): keeps 1..3 orbiting bone pairs in step with the
 * remaining absorb. `nextOverlayId` allocates client overlay ids.
 */
export function syncBoneArmorOverlays113c(unit: ClientUnit, nextOverlayId: () => number): void {
  // 0x6FB2326C..0x6FB23273: D2Common.#10871(unit, 14) -> `test ebx, ebx; je ret` (no-op without attached statlist).
  if (!unit.stats.hasStateStatList(STATE_BONEARMOR)) return
  const stats = unit.stats.getStateStats(STATE_BONEARMOR)
  const cur = readStateStat(stats, STAT_BONEARMOR)
  const max = readStateStat(stats, STAT_BONEARMORMAX)
  const n = computeBoneArmorOverlayCount113c(cur, max)
  const old = boneCountByUnit.get(unit) ?? readStateStat(stats, STAT_SHORTPARAM1)
  boneCountByUnit.set(unit, n)
  if (n > old) {
    removeBoneArmorOverlays(unit)
    const added: ClientUnitOverlay[] = []
    if (n >= 3) {
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_BONEARMOR_NULL1, false, [CAST_THEN_FRONT_BACK], 7))
    }
    if (n >= 2) {
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_BONEARMOR_NULL2, false, [CAST_THEN_FRONT_BACK], 7))
    }
    added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_BONEARMOR_CAST, false, FRONT_BACK_LOOP, 4))
    unit.overlays = [...unit.overlays, ...added]
  } else if (n < old) {
    for (let i = old - n; i > 0; i--) {
      removeOverlayVariants0x6FB227F0(unit, OVERLAY_BONEARMOR_FRONT)
      removeOverlayVariants0x6FB227F0(unit, OVERLAY_BONEARMOR_BACK)
    }
  }
}

/**
 * `D2Client.dll 0x6FB229A0` (`statesRemFuncTable[5]` for `cyclonearmor` state 151):
 * Removes BOTH `overlay[k]` AND `overlay[k]+1` for `k = 0, 1, 2` via `0x6FB227F0` (all 6 front + back overlays).
 */
export function removeCycloneArmorOverlays0x6FB229A0(unit: ClientUnit): void {
  for (const frontId of CYCLONEARMOR_FRONT_INDICES) {
    removeOverlayVariants0x6FB227F0(unit, frontId)
    removeOverlayVariants0x6FB227F0(unit, frontId + 1)
  }
}

/** State 151 ended (`remfunc[5]` `0x6FB229A0`): drops all 6 front+back overlays and clears cached tier. */
export function clearCycloneArmorOverlays113c(unit: ClientUnit): void {
  removeCycloneArmorOverlays0x6FB229A0(unit)
  cycloneCountByUnit.delete(unit)
}

/**
 * `D2Client.dll 0x6FB23000` (`statesSetFuncTable[8]` for `cyclonearmor` state 151, `nooverlays=1`, `noclear=1`):
 * 1. Fetches state 151's statlist via `D2Common.#10871`; returns with no overlays if absent (`0x6FB23044`).
 * 2. Reads `cur = stat 132 (param 0)`, `max = stat 133 (param 0)`, `old = stat 355 (param 0)` strictly from state 151.
 * 3. Computes `third = trunc(max / 3)`, `n = 3 - (cur < third) - (cur < 2 * third)`, stores `n` in `shortparam1` (355).
 * 4. On `n > old`: runs `0x6FB229A0` and creates paired looping overlays `(overlay[k], overlay[k]+1)` for `k = 2, 1, 0` (`n >= k+1`).
 * 5. On `n <= old`: drops upper pairs via `0x6FB227F0` (`k=2` when `n <= 2`, `k=1` when `n <= 1`), preserving surviving pairs' animation phase.
 */
export function syncCycloneArmorOverlays113c(unit: ClientUnit, nextOverlayId: () => number): void {
  if (!unit.stats.hasStateStatList(STATE_CYCLONEARMOR)) return
  const stats = unit.stats.getStateStats(STATE_CYCLONEARMOR)
  const cur = readStateStat(stats, STAT_BONEARMOR)
  const max = readStateStat(stats, STAT_BONEARMORMAX)
  const old = cycloneCountByUnit.get(unit) ?? readStateStat(stats, STAT_SHORTPARAM1)
  const n = computeBoneArmorOverlayCount113c(cur, max)
  cycloneCountByUnit.set(unit, n)
  if (n > old) {
    removeCycloneArmorOverlays0x6FB229A0(unit)
    const added: ClientUnitOverlay[] = []
    if (n >= 3) {
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_CYCLONEARMOR_3_FRONT, true))
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_CYCLONEARMOR_3_BACK, true))
    }
    if (n >= 2) {
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_CYCLONEARMOR_2_FRONT, true))
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_CYCLONEARMOR_2_BACK, true))
    }
    if (n >= 1) {
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_CYCLONEARMOR_1_FRONT, true))
      added.push(createOverlayFromTxtRow113c(nextOverlayId(), OVERLAY_CYCLONEARMOR_1_BACK, true))
    }
    unit.overlays = [...unit.overlays, ...added]
  } else {
    if (n <= 2) {
      removeOverlayVariants0x6FB227F0(unit, OVERLAY_CYCLONEARMOR_3_FRONT)
      removeOverlayVariants0x6FB227F0(unit, OVERLAY_CYCLONEARMOR_3_BACK)
    }
    if (n <= 1) {
      removeOverlayVariants0x6FB227F0(unit, OVERLAY_CYCLONEARMOR_2_FRONT)
      removeOverlayVariants0x6FB227F0(unit, OVERLAY_CYCLONEARMOR_2_BACK)
    }
  }
}
