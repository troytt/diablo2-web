import type { HoveredPartyControl, HudPartyMemberView, WorldPanelsContext } from '../../world-panels-context.ts'
import type { D2FontRenderer, D2ColorCode } from '../../font.ts'
import type { UiInventoryItem } from '../../inventory.ts'
import { lookupTbl, requireTbl, type TblLang } from '../../../i18n/lang.ts'
import { CANONICAL_LEVEL_LIGHTING } from '../../../../common/world/levels-meta.ts'
import { CANONICAL_WAYPOINT_CHI_TBL_SUPPLEMENT, CANONICAL_WAYPOINT_ENG_TBL_SUPPLEMENT } from '../quest-waypoint-data.ts'
import { compareRosterMembers0x6FB4D440 } from '../../../world/world-skill-state-tables.ts'

/**
 * Diablo II v1.13c Party Screen (`D2Client.dll` `PARTY_DrawPartyScreen` @ `0x6fb27250`) layout constants.
 * Relative to panel origin `(ox, oy)` (`(80, 60)` in 800x600 dock space, `(0, 0)` in 640x480):
 * - Background (`data/global/ui/MENU/party.dc6` -> `public/ui/party-bg.png`): `320x432` at `(ox, oy)`
 * - Close button (`0x6fb26050` & `0x6fb27278`, `buysellbtn.dc6` frames 10/11): `(ox + 278, oy + 389)`, `32x32` (`[ox+0x116..0x136, oy+0x185..0x1a5]`)
 * - Local player header (`0x6fb260f0`): name centered in `[ox + 20..ox + 191]` at `oy + 31` (`0x1F`), font downscaled on `len+1` (`<=11` Font16, `12..13` Font8, `>=14` Font6); `y = 35..65` is reserved for hover tooltips (`0x6fb25d30` / `0x6fb263c0` mutual Hostility & HC Corpse-Loot banner)
 * - Top "Leave Party" button (`0x6fb255d0`, `partybuttons.dc6` 53x20): `(ox + 227, oy + 15)` (`bottom = oy + 35`), Font8 green label at `oy + 33`
 * - Other player rows (`0x6fb26790` & `0x6fb269e0`): up to 7 rows, first `rowY = oy + 90` (`0x5a`), stride `38` (`0x26`)
 *   - Name (`0x6fb25780`): `ox + 36` (`0x24`), `rowY - 2`, max width `95px` (`0x5f`) in party / `135px` (`0x87`) unpartied
 *   - Class (`0x6fb24ed0`): `ox + 36`, `rowY + 12` (`0x0c`)
 *   - Level (`0x6fb258c0`): localized TBL `#0x0D28` + `#0x0F9D` + `#0x0F9B` + `"%2u"` at `ox + 266` (`0x10a`), `rowY + 12`
 *   - Area (`0x6fb254a0`): area name at `ox + 126` (`0x7e`), `rowY + 12` (max width `140px` / `0x8c`, preserving trailing char on truncation; no embedded life bar)
 *   - Separator bar (`0x6fb253d0` / `0x6fb25030`): `partybar.dc6[0]` (`255x4`) at `ox + 12` (`0x0c`) + `partybar.dc6[1]` (`46x4`) at `ox + 267` (`0x10b`), `y = oy + 67 + i * 38`
 *   - Row controls (`0x6fb269e0` / `0x6fb261c0`, bottom-anchored at `rowY`):
 *     - Hostile (`partyboxes.dc6` frame 4 peaceful / 6 hostile, `19x19`): `ox + 14` (`0x0e`)
 *     - Main Party Button (`partybuttons.dc6` `53x20`): `ox + 190` (`0xbe`)
 *     - Loot (`partyboxes.dc6` frames 12/14, `19x19`): `ox + 245` (`0xf5`)
 *     - Squelch / Mute (`partyboxes.dc6` frames 0/2, `19x19`): `ox + 266` (`0x10a`)
 *     - Ignore / Ear (`partyboxes.dc6` frames 8/10, `19x19`): `ox + 287` (`0x11f`)
 */
export const PARTY_SCREEN_LAYOUT = {
  width: 320,
  height: 432,
  closeBtn: { relX: 278, relY: 389, w: 32, h: 32 },
  header: { centerX: 105, minRelX: 20, maxRelX: 191, nameRelY: 31, levelClassRelY: 48 },
  leaveBtn: { relX: 227, relY: 15, bottomRelY: 35, w: 53, h: 20 },
  row: {
    firstRelY: 90,
    strideY: 38,
    maxRows: 7,
    nameRelX: 36,
    nameMaxWidthInParty: 95,
    nameMaxWidthUnpartied: 135,
    subLineOffsetY: 12,
    classRelX: 36,
    areaRelX: 126,
    areaMaxWidth: 140,
    levelRelX: 266,
    lifeBarRelX: 139,
    lifeBarOffsetY: -10,
    lifeBarW: 46,
    lifeBarH: 4,
    separatorBaseRelY: 67,
    separatorLeftRelX: 12,
    separatorLeftW: 255,
    separatorRightRelX: 267,
    separatorRightW: 46,
    separatorH: 4,
    hostileRelX: 14,
    partyBtnRelX: 190,
    partyBtnW: 53,
    partyBtnH: 20,
    lootRelX: 245,
    muteRelX: 266,
    ignoreRelX: 287,
    boxSize: 19,
  },
} as const

export const PARTY_CLASS_TBL_KEYS: Readonly<Record<string | number, string>> = {
  0: 'partycharama',
  1: 'partycharsor',
  2: 'partycharnec',
  3: 'partycharpal',
  4: 'partycharbar',
  5: 'partychardru',
  6: 'partycharass',
  ama: 'partycharama',
  amazon: 'partycharama',
  sor: 'partycharsor',
  sorceress: 'partycharsor',
  nec: 'partycharnec',
  necromancer: 'partycharnec',
  pal: 'partycharpal',
  paladin: 'partycharpal',
  bar: 'partycharbar',
  barbarian: 'partycharbar',
  dru: 'partychardru',
  druid: 'partychardru',
  ass: 'partycharass',
  asn: 'partycharass',
  assassin: 'partycharass',
}

/**
 * Resolve localized character class name for Party Screen (`0x6fb24e50` / `0x6fb24ed0`, `.tbl` `0x103a..0x103e` + LoD).
 */
export function resolvePartyClassName(
  classIdOrCode: number | string | null | undefined,
  lang: TblLang = 'ENG',
): string {
  const key =
    typeof classIdOrCode === 'number'
      ? (PARTY_CLASS_TBL_KEYS[classIdOrCode] ?? 'partycharsor')
      : typeof classIdOrCode === 'string'
        ? (PARTY_CLASS_TBL_KEYS[classIdOrCode.trim().toLowerCase()] ?? 'partycharsor')
        : 'partycharsor'
  return requireTbl(key, lang)
}

/**
 * Resolve localized area name for Party Screen (`0x6fb254a0` -> `D2Common_10014(areaId)` -> `.tbl`).
 */
export function resolvePartyAreaName(areaId: number | null | undefined, lang: TblLang = 'ENG'): string {
  if (typeof areaId !== 'number' || !Number.isFinite(areaId) || areaId <= 0) return ''
  const meta = CANONICAL_LEVEL_LIGHTING[areaId]
  if (!meta || !meta.levelName) return ''
  const key = meta.levelName
  if (lang === 'CHI') {
    return lookupTbl(key, 'CHI') ?? CANONICAL_WAYPOINT_CHI_TBL_SUPPLEMENT[key] ?? key
  }
  return lookupTbl(key, 'ENG') ?? CANONICAL_WAYPOINT_ENG_TBL_SUPPLEMENT[key] ?? key
}

/**
 * Truncate party screen text with `...` to fit within `maxWidth` pixels (`D2Client.dll` `0x6fb25780` & `0x6fb254a0`).
 */
export function truncatePartyTextWithEllipsis(
  text: string,
  maxWidth: number,
  font: Pick<D2FontRenderer, 'measureText'>,
  fontName: 'font6' | 'font8' | 'font16' = 'font6',
): string {
  if (!text || maxWidth <= 0) return ''
  if (font.measureText(text, fontName) <= maxWidth) return text
  const ellipsis = '...'
  const ellipsisW = font.measureText(ellipsis, fontName)
  let sliceLen = text.length - 1
  while (sliceLen > 1 && font.measureText(text.slice(0, sliceLen), fontName) + ellipsisW > maxWidth) {
    sliceLen--
  }
  return `${text.slice(0, Math.max(1, sliceLen))}${ellipsis}`
}

/**
 * Truncate Party screen area name when width > `0x8C` (`140px`) per `D2Client.dll 0x6FB254A0`
 * (`0x6FB254ED..0x6FB25593`): builds `"...."` (`0x6FB84CA0`), replaces its 4th dot with the
 * original string's final character (`mov WORD PTR [esp+0x1e], bp` so e.g. closing `')'` or last
 * digit is preserved), trims the prefix until `measure(prefix) <= 0x8B - measure(suffix)`, and
 * appends `suffix`.
 */
export function truncatePartyAreaName113c(
  text: string,
  maxWidth: number,
  font: Pick<D2FontRenderer, 'measureText'>,
  fontName: 'font6' | 'font8' | 'font16' = 'font6',
): string {
  if (!text || maxWidth <= 0) return ''
  if (font.measureText(text, fontName) <= maxWidth) return text
  const lastChar = text[text.length - 1] ?? '.'
  const suffix = `...${lastChar}`
  const suffixW = font.measureText(suffix, fontName)
  const limit = Math.max(0, maxWidth - 1 - suffixW)
  let sliceLen = text.length - 1
  while (sliceLen > 0 && font.measureText(text.slice(0, sliceLen), fontName) > limit) {
    sliceLen--
  }
  return `${text.slice(0, Math.max(0, sliceLen))}${suffix}`
}

/**
 * Resolve canonical D2GS 0x5E party action code (`D2Client.dll` party roster panel):
 * - `0x06`: Invite player to party (`0` / `'none'` / `0x06`)
 * - `0x07`: Cancel party invite sent by us (`1` / `'invited'` / `'invited_by_me'` / `0x07`)
 * - `0x08`: Accept party invite sent to us (`2` / `'invited_me'` / `'invited_by'` / `0x08`)
 * - `0x09`: Leave current party (`3` / `'in_party'` / `'party'` / `0x09`)
 *
 * Throws an explicit Error on null/undefined member or unknown/missing relationship/partyState
 * instead of silently returning `0x06`.
 */
export function resolvePartyActionCode(
  member:
    | {
        readonly relationship?: number | string | undefined
        readonly partyState?: number | string | undefined
        readonly partyId?: number | undefined
      }
    | null
    | undefined,
): 0x06 | 0x07 | 0x08 | 0x09 {
  if (!member || typeof member !== 'object') {
    throw new Error('resolvePartyActionCode requires a valid party member descriptor')
  }
  const state = member.partyState !== undefined ? member.partyState : member.relationship
  if (state === 0x06 || state === 0 || state === 1 || state === 'none' || state === 'hostile') {
    return 0x06
  }
  if (state === 0x07 || state === 4 || state === 'invited' || state === 'invited_by_me') {
    return 0x07
  }
  if (state === 0x08 || state === 2 || state === 'invited_me' || state === 'invited_by') {
    return 0x08
  }
  if (state === 0x09 || state === 3 || state === 'in_party' || state === 'party') {
    return 0x09
  }
  throw new Error(`resolvePartyActionCode: unrecognized party relationship/state ${JSON.stringify(state)}`)
}

/**
 * Determine whether a roster entry belongs to the local player's party (`D2Client.dll` `0x6fb25780`).
 */
export function isMemberInLocalPartyImpl(this: WorldPanelsContext, member: HudPartyMemberView | null | undefined): boolean {
  if (!member || typeof member !== 'object') return false
  const state = member.partyState !== undefined ? member.partyState : member.relationship
  if (state === 0x09 || state === 3 || state === 'in_party' || state === 'party') return true
  if (state === 1 && member.relationship === 'in_party') return true
  if (
    typeof this.localPartyId === 'number' &&
    this.localPartyId >= 0 &&
    this.localPartyId !== 0xffff &&
    member.partyId === this.localPartyId
  ) {
    return true
  }
  return false
}

/**
 * Determine whether a roster entry is in any active party (`partyId !== 0xffff`; `0` is a valid party ID,
 * `D2Client.dll 0x6fb4e5ae`). Per `D2Client.dll 0x6FB26850..0x6FB2686D -> 0x6FB25690`, a party with
 * `count <= 1` roster members is treated as unpartied (`0xFFFF`) so a lone remaining member after
 * another player leaves via hostile displays the Invite button instead of `"In a party"`.
 */
export function isMemberInAnyPartyImpl(this: WorldPanelsContext, member: HudPartyMemberView | null | undefined): boolean {
  if (this.isMemberInLocalParty(member)) return true
  const pid = Number(member?.partyId ?? 0xffff)
  if (!Number.isFinite(pid) || pid < 0 || pid === 0xffff) return false
  let count = this.localPartyId === pid ? 1 : 0
  const members: readonly HudPartyMemberView[] = this.partyMembers ?? []
  for (const m of members) {
    if (Number(m?.partyId ?? 0xffff) === pid) count += 1
  }
  return count > 1
}

/**
 * Determine whether the local player is currently in an active party (`D2Client.dll` `0x6FB255D0`).
 * `0x6FB25611..0x6FB25616`: requires `localPartyId != 0xFFFF` (including valid `0`) AND `partyCount > 1`
 * (at least one other roster member shares the local party).
 */
export function isLocalPlayerInPartyImpl(this: WorldPanelsContext): boolean {
  const selfPid =
    typeof this.localPartyId === 'number' &&
    Number.isFinite(this.localPartyId) &&
    this.localPartyId >= 0 &&
    this.localPartyId !== 0xffff
      ? this.localPartyId
      : 0xffff
  let count = selfPid !== 0xffff ? 1 : 0
  for (const m of this.partyMembers) {
    if (!m || typeof m !== 'object') continue
    if (m.isSelf || (this.localPlayerId > 0 && Number(m.unitId ?? m.playerId ?? 0) === this.localPlayerId)) {
      continue
    }
    if (this.isMemberInLocalParty(m)) {
      count += 1
      if (count > 1 || selfPid === 0xffff) return true
    }
  }
  return count > 1
}

/**
 * Return up to 7 other players grouped by party (`D2Client.dll` `0x6fb26790`):
 * 1. Members in local player's party (`'local'`)
 * 2. Members in other parties (`'party:<partyId>'`)
 * 3. Unpartied players (`'none'`)
 */
export function getOrderedPartyRosterImpl(this: WorldPanelsContext): Array<{ member: HudPartyMemberView; groupKey: string }> {
  const localGroup: Array<{ member: HudPartyMemberView; groupKey: string }> = []
  const otherPartyGroups = new Map<number, Array<{ member: HudPartyMemberView; groupKey: string }>>()
  const unpartiedGroup: Array<{ member: HudPartyMemberView; groupKey: string }> = []

  for (const member of this.partyMembers) {
    if (!member || typeof member !== 'object') continue
    if (this.isMemberInLocalParty(member)) {
      localGroup.push({ member, groupKey: 'local' })
    } else if (this.isMemberInAnyParty(member)) {
      const pid = Number(member.partyId)
      const groupKey = `party:${pid}`
      let list = otherPartyGroups.get(pid)
      if (!list) {
        list = []
        otherPartyGroups.set(pid, list)
      }
      list.push({ member, groupKey })
    } else {
      unpartiedGroup.push({ member, groupKey: 'none' })
    }
  }

  const arenaFlags = this.arenaFlags ?? 0
  const sortBucket = (list: Array<{ member: HudPartyMemberView; groupKey: string }>): void => {
    list.sort((a, b) => compareRosterMembers0x6FB4D440(a.member, b.member, arenaFlags))
  }
  sortBucket(localGroup)
  const sortedOtherPids = Array.from(otherPartyGroups.keys()).sort((a, b) => (a & 0xffff) - (b & 0xffff))
  const ordered: Array<{ member: HudPartyMemberView; groupKey: string }> = [...localGroup]
  for (const pid of sortedOtherPids) {
    const list = otherPartyGroups.get(pid)!
    sortBucket(list)
    ordered.push(...list)
  }
  sortBucket(unpartiedGroup)
  ordered.push(...unpartiedGroup)
  return ordered.slice(0, PARTY_SCREEN_LAYOUT.row.maxRows)
}

/**
 * Hit-test Party Screen controls (`D2Client.dll` `0x6fb261c0` & `0x6fb26b20`).
 */
export function hitTestPartyControlImpl(this: WorldPanelsContext, mx: number, my: number, ox: number, oy: number): HoveredPartyControl | null {
  const L = PARTY_SCREEN_LAYOUT
  // 1. Close button (`[ox + 278..ox + 310, oy + 389..oy + 421]`)
  if (
    mx >= ox + L.closeBtn.relX &&
    mx <= ox + L.closeBtn.relX + L.closeBtn.w &&
    my >= oy + L.closeBtn.relY &&
    my <= oy + L.closeBtn.relY + L.closeBtn.h
  ) {
    return {
      kind: 'close',
      centerX: ox + L.closeBtn.relX + Math.trunc(L.closeBtn.w / 2),
      anchorY: oy + L.closeBtn.relY,
    }
  }

  // 2. Top "Leave Party" button (`[ox + 227..ox + 280, oy + 15..oy + 35]`)
  if (
    this.isLocalPlayerInParty() &&
    mx >= ox + L.leaveBtn.relX &&
    mx <= ox + L.leaveBtn.relX + L.leaveBtn.w &&
    my >= oy + L.leaveBtn.relY &&
    my <= oy + L.leaveBtn.bottomRelY
  ) {
    return {
      kind: 'leave',
      centerX: ox + L.leaveBtn.relX + Math.trunc(L.leaveBtn.w / 2),
      anchorY: oy + L.leaveBtn.relY,
    }
  }

  // 3. Roster row buttons (`rowY = oy + 90 + i * 38`)
  const rows = this.getOrderedPartyRoster()
  for (let i = 0; i < rows.length; i++) {
    const { member } = rows[i]!
    const rowY = oy + L.row.firstRelY + i * L.row.strideY
    if (my < rowY - 22 || my > rowY + 16) continue

    // Hostile Button (`ox + 14..ox + 33`, y = `rowY - 13..rowY + 7` per `0x6FB26A36`)
    if (mx >= ox + L.row.hostileRelX && mx <= ox + L.row.hostileRelX + L.row.boxSize) {
      return {
        kind: 'hostile',
        rowIndex: i,
        member,
        centerX: ox + L.row.hostileRelX + Math.trunc(L.row.boxSize / 2),
        anchorY: oy + 50,
      }
    }

    // Player Name hover rect (`0x6FB26BA0..0x6FB26BC8`: `[ox + 0x24..ox + 0x8C, rowY - 13..rowY + 13]`)
    if (mx >= ox + 0x24 && mx <= ox + 0x8c && my >= rowY - 13 && my <= rowY + 13) {
      return {
        kind: 'name',
        rowIndex: i,
        member,
        centerX: ox + 0x58,
        anchorY: oy + 50,
      }
    }

    // Main Party Button (`ox + 190..ox + 243`) — only interactive when member is not already in a party
    if (
      mx >= ox + L.row.partyBtnRelX &&
      mx <= ox + L.row.partyBtnRelX + L.row.partyBtnW &&
      !this.isMemberInAnyParty(member)
    ) {
      return {
        kind: 'partyBtn',
        rowIndex: i,
        member,
        centerX: ox + L.row.partyBtnRelX + Math.trunc(L.row.partyBtnW / 2),
        anchorY: oy + 50,
      }
    }

    // Loot Button (`ox + 245..ox + 264`): strictly gated on Hardcore (`[pGameInfo+0x1EB] & 4`, `0x6FB26268`)
    if (
      Boolean(this.isHardcore) &&
      mx >= ox + L.row.lootRelX &&
      mx <= ox + L.row.lootRelX + L.row.boxSize
    ) {
      return {
        kind: 'loot',
        rowIndex: i,
        member,
        centerX: ox + L.row.lootRelX + Math.trunc(L.row.boxSize / 2),
        anchorY: oy + 50,
      }
    }

    // Type=3 Mute / Hear-You Button (`ox + 266..ox + 285`, relation bit 0x2, `0x6FB26A8C`)
    if (mx >= ox + L.row.muteRelX && mx <= ox + L.row.muteRelX + L.row.boxSize) {
      return {
        kind: 'mute',
        rowIndex: i,
        member,
        centerX: ox + L.row.muteRelX + Math.trunc(L.row.boxSize / 2),
        anchorY: oy + 50,
      }
    }

    // Type=4 Chat Squelch Button (`ox + 287..ox + 306`, relation bit 0x4, `0x6FB26ABD`)
    if (mx >= ox + L.row.ignoreRelX && mx <= ox + L.row.ignoreRelX + L.row.boxSize) {
      return {
        kind: 'ignore',
        rowIndex: i,
        member,
        centerX: ox + L.row.ignoreRelX + Math.trunc(L.row.boxSize / 2),
        anchorY: oy + 50,
      }
    }
  }

  return null
}

/**
 * Build localized 1- or 2-line hover tooltip strings for Party Screen controls (`D2Client.dll` `0x6fb25d30` & `0x6fb26b20`).
 */
export function resolvePartyHoverTooltipLinesImpl(this: WorldPanelsContext, ctrl: HoveredPartyControl): string[] {
  if (ctrl.kind === 'close') {
    return [requireTbl('close', this.lang)]
  }
  if (ctrl.kind === 'leave') {
    return [requireTbl('strParty24', this.lang)]
  }
  if (ctrl.kind === 'name') {
    // D2Client.dll 0x6FB263C0 (`0x6FB92658..0x6FB92677`): gender-aware (classes 0/1/6 female)
    // 2x2 hostile relation line, plus 2x2 Hardcore loot-permission line when `[pGameInfo+0x1EB] & 4`.
    const m = ctrl.member
    if (!m) return []
    const mName = String(m.displayName ?? m.name ?? m.charName ?? '')
    const cls = Number(m.charClass ?? m.classId ?? -1)
    const female = cls === 0 || cls === 1 || cls === 6
    const selfHostile = Boolean(m.hostile) ? 1 : 0
    const incHostile = Boolean(m.incomingHostile) ? 1 : 0
    const hostileIdx = incHostile + selfHostile * 2
    // 0x6FB92658 (male) / 0x6FB92660 (female): [0x2783, 0x277F/80, 0x2781/82, 0x277E]
    // Note: patchstring.tbl literally keys 0x2781 as `"Party 15"` (with a space).
    const hostileKeys = female
      ? (['Party17', 'Party14', 'Party16', 'Party12'] as const)
      : (['Party17', 'Party13', 'Party 15', 'Party12'] as const)
    const fmt = (key: string, same: boolean): string => {
      const tmpl = requireTbl(key, this.lang)
      return !same && tmpl.includes('%s') ? tmpl.replace('%s', mName) : tmpl
    }
    const lines = [fmt(hostileKeys[hostileIdx]!, selfHostile === incHostile)]
    if (Boolean(this.isHardcore)) {
      const selfLoot = Boolean(m.lootPermit ?? m.lootAllowed ?? m.lootPermitted) ? 1 : 0
      const incLoot = Boolean(m.incomingLootPermit) ? 1 : 0
      const lootIdx = incLoot + selfLoot * 2
      // 0x6FB92668 (male) / 0x6FB92670 (female): [0x2789, 0x2787/88, 0x2785/86, 0x2784]
      const lootKeys = female
        ? (['Party23', 'Party22', 'Party20', 'Party18'] as const)
        : (['Party23', 'Party21', 'Party19', 'Party18'] as const)
      lines.push(fmt(lootKeys[lootIdx]!, selfLoot === incLoot))
    }
    return lines
  }
  if (ctrl.kind === 'hostile') {
    // D2Client.dll 0x6FB26D3F..0x6FB26F3A:
    // 1. Missing self roster, selfLevel < 9, or targetLevel < 9 -> 0x101A / 0x101B (string#4122 / #4123).
    // 2. Not in town -> 0x1019 (string#4121).
    // 3. Currently hostile (0x6FB4DD20 != 0) -> 0x100C / 0x100D (string#4108 / #4109).
    // 4. Peaceful -> 0x100A / 0x100B (string#4106 / #4107).
    const selfLvl = this.partySelfLevel
    const targetLvl = Number(ctrl.member?.level ?? ctrl.member?.charLevel ?? 0)
    if (selfLvl === undefined || selfLvl < 9 || targetLvl < 9) {
      return [requireTbl('string#4122', this.lang), requireTbl('string#4123', this.lang)]
    }
    if (!this.isInTown) {
      return [requireTbl('string#4121', this.lang)]
    }
    if (Boolean(ctrl.member?.hostile)) {
      return [requireTbl('string#4108', this.lang), requireTbl('string#4109', this.lang)]
    }
    return [requireTbl('string#4106', this.lang), requireTbl('string#4107', this.lang)]
  }
  if (ctrl.kind === 'partyBtn') {
    const code = this.resolvePartyActionCode(ctrl.member)
    if (code === 0x08) {
      return [requireTbl('strParty3', this.lang), requireTbl('strParty4', this.lang)]
    }
    if (code === 0x07) {
      return [requireTbl('strParty5', this.lang), requireTbl('strParty6', this.lang)]
    }
    return [requireTbl('strParty1', this.lang), requireTbl('strParty2', this.lang)]
  }
  if (ctrl.kind === 'loot') {
    if (!Boolean(this.isHardcore)) return []
    const allowed = Boolean(ctrl.member?.lootPermit ?? ctrl.member?.lootAllowed ?? ctrl.member?.lootPermitted)
    if (allowed) {
      return [requireTbl('string#4112', this.lang), requireTbl('string#4113', this.lang)]
    }
    return [requireTbl('string#4110', this.lang), requireTbl('string#4111', this.lang)]
  }
  // D2Client.dll 0x6FB26B20:
  // type=3 at x=266 ('mute', relation bit 0x2): 2-line hear-you tooltips (#0x1012/13 & #0x1014/15 = strParty15..18)
  // type=4 at x=287 ('ignore', relation bit 0x4): 1-line squelch tooltips (#0x1016/17 = strParty19/22)
  if (ctrl.kind === 'mute') {
    const muted = Boolean(ctrl.member?.muted)
    if (muted) {
      return [requireTbl('strParty15', this.lang), requireTbl('strParty16', this.lang)]
    }
    return [requireTbl('strParty17', this.lang), requireTbl('strParty18', this.lang)]
  }
  const squelched = Boolean(ctrl.member?.squelched ?? ctrl.member?.ignored ?? ctrl.member?.deafened)
  if (squelched) {
    return [requireTbl('strParty22', this.lang)]
  }
  return [requireTbl('strParty19', this.lang)]
}

/**
 * Handle mouse click inside the 1.13c Party Screen (`D2Client.dll` `0x6fb261c0`).
 */
export function handlePartyPanelClickImpl(
  this: WorldPanelsContext,
  mx: number,
  my: number,
  ox: number,
  oy: number,
  callbacks?: {
    onClose?: (() => void) | undefined
    onPartyAction?: ((action: number, targetPlayerId: number) => void) | undefined
    onSetHostile?: ((targetPlayerId: number, hostile: boolean, button?: number) => void) | undefined
    onSquelchToggle?: ((targetPlayerId: number, squelched: boolean) => void) | undefined
    onIgnoreToggle?: ((targetPlayerId: number, ignored: boolean) => void) | undefined
    inventory?: { cursorItem: UiInventoryItem | null } | undefined
  },
): boolean {
  const L = PARTY_SCREEN_LAYOUT
  const pw = L.width

  // 1. Close button (`[ox + 278..ox + 310, oy + 389..oy + 421]` or legacy top-right/bottom-right)
  const isCloseBtn =
    (mx >= ox + L.closeBtn.relX &&
      mx <= ox + L.closeBtn.relX + L.closeBtn.w &&
      my >= oy + L.closeBtn.relY &&
      my <= oy + L.closeBtn.relY + L.closeBtn.h) ||
    (mx >= ox + pw - 28 && mx <= ox + pw - 8 && my >= oy + 8 && my <= oy + 28) ||
    (my >= oy + 380 && my <= oy + 422 && (mx >= ox + 260 || mx <= ox + 58))
  if (isCloseBtn) {
    return this.latchCloseButton(
      'party',
      'dock',
      (x, y) =>
        (x >= ox + L.closeBtn.relX &&
          x <= ox + L.closeBtn.relX + L.closeBtn.w &&
          y >= oy + L.closeBtn.relY &&
          y <= oy + L.closeBtn.relY + L.closeBtn.h) ||
        (x >= ox + pw - 28 && x <= ox + pw - 8 && y >= oy + 8 && y <= oy + 28) ||
        (y >= oy + 380 && y <= oy + 422 && (x >= ox + 260 || x <= ox + 58)),
      () => {
        this._activePanel = 'none'
        ;(callbacks?.onClose ?? this.onCloseActivePanel ?? this.onCloseNpcPanel)?.()
      },
    )
  }

  // 2. Top "Leave Party" button (`0x6fb255d0`: `[ox + 227..ox + 280, oy + 15..oy + 35]`)
  if (
    this.isLocalPlayerInParty() &&
    mx >= ox + L.leaveBtn.relX &&
    mx <= ox + L.leaveBtn.relX + L.leaveBtn.w &&
    my >= oy + L.leaveBtn.relY &&
    my <= oy + L.leaveBtn.bottomRelY
  ) {
    this.pressedPartyButton = { kind: 'leave' }
    const firstMemberId = Number(
      this.partyMembers[0]?.unitId ?? this.partyMembers[0]?.playerId ?? 0,
    )
    const targetId = this.localPlayerId > 0 ? this.localPlayerId : firstMemberId || 1
    ;(callbacks?.onPartyAction ?? this.onPartyActionClick ?? this.onPartyAction)?.(0x09, targetId)
    return true
  }

  // 3. Roster rows (`rowY = oy + 90 + i * 38`)
  const rows = this.getOrderedPartyRoster()
  for (let i = 0; i < rows.length; i++) {
    const { member } = rows[i]!
    const rowY = oy + L.row.firstRelY + i * L.row.strideY
    if (my < rowY - 22 || my > rowY + 16) continue

    const targetId = Number(member?.unitId ?? member?.playerId ?? 0)
    if (targetId <= 0) return true

    // 3a. Hostile box (`ox + 14..ox + 33`), button type 1 (D2Client.dll 0x6FB27746..0x6FB27783 ->
    //     0x6FB273BD -> 0x6FB4E520). The gates (own level >= 9, in town, target level >= 9 unless already
    //     hostile) are applied by the command sink; the binary toggles, so the flag passed is only the
    //     state the click is asking for.
    if (mx >= ox + L.row.hostileRelX && mx <= ox + L.row.hostileRelX + L.row.boxSize) {
      const selfLvl = this.partySelfLevel
      const targetLvl = Number(member?.level ?? member?.charLevel ?? 0)
      if (this.isInTown && selfLvl !== undefined && selfLvl >= 9 && (targetLvl >= 9 || Boolean(member?.hostile))) {
        this.pressedPartyButton = { kind: 'hostile', rowIndex: i }
      }
      ;(
        callbacks?.onSetHostile ??
        this.onHostileToggleClick ??
        this.onSetHostile ??
        this.onHostile
      )?.(targetId, !Boolean(member?.hostile), 4)
      return true
    }

    // 3b. Main Party Button (`ox + 190..ox + 243`): Invite (0x06), Cancel (0x07), Accept (0x08)
    if (mx >= ox + L.row.partyBtnRelX && mx <= ox + L.row.partyBtnRelX + L.row.partyBtnW) {
      if (!this.isMemberInAnyParty(member)) {
        this.pressedPartyButton = { kind: 'partyBtn', rowIndex: i }
        const action = this.resolvePartyActionCode(member)
        ;(callbacks?.onPartyAction ?? this.onPartyActionClick ?? this.onPartyAction)?.(
          action,
          targetId,
        )
      }
      return true
    }

    // 3c. Loot Button (`ox + 245..ox + 264`): strictly Hardcore only (`[pGameInfo+0x1EB] & 4`, `0x6FB26268`)
    if (
      Boolean(this.isHardcore) &&
      mx >= ox + L.row.lootRelX &&
      mx <= ox + L.row.lootRelX + L.row.boxSize
    ) {
      this.pressedPartyButton = { kind: 'loot', rowIndex: i }
      const currentlyAllowed = Boolean(
        member?.lootPermit ?? member?.lootAllowed ?? member?.lootPermitted,
      )
      const nextAllowed = !currentlyAllowed
      member.lootPermit = nextAllowed
      member.lootAllowed = nextAllowed
      member.lootPermitted = nextAllowed
      ;(
        callbacks?.onSetHostile ??
        this.onHostileToggleClick ??
        this.onSetHostile ??
        this.onHostile
        // C2S 0x5D byte 1 = 1 for loot (D2Client.dll 0x6FB273D4..0x6FB273E8 -> 0x6FB4DFD0, ebx = 1).
      )?.(targetId, nextAllowed, 1)
      return true
    }

    // 3d. Type=3 Mute / Hear-You Button (`ox + 266..ox + 285`, relation bit 0x2, `0x6FB26A8C`)
    // D2Client.dll 0x6FB273FF..0x6FB27401 -> 0x6FB4DF30 toggles ONLY relation bit 0x02 (allow this
    // player to hear you) and sends C2S 0x5D {2, new state, target}; it must NOT call onIgnoreToggle
    // (which inserts into `_ignoredPlayerIds` and blocks incoming whispers).
    if (mx >= ox + L.row.muteRelX && mx <= ox + L.row.muteRelX + L.row.boxSize) {
      this.pressedPartyButton = { kind: 'mute', rowIndex: i }
      const nextMuted = !Boolean(member?.muted)
      ;(
        callbacks?.onSetHostile ??
        this.onHostileToggleClick ??
        this.onSetHostile ??
        this.onHostile
      )?.(targetId, nextMuted, 2)
      return true
    }

    // 3e. Type=4 Chat Squelch Button (`ox + 287..ox + 306`, relation bit 0x4, `0x6FB26ABD`)
    if (mx >= ox + L.row.ignoreRelX && mx <= ox + L.row.ignoreRelX + L.row.boxSize) {
      this.pressedPartyButton = { kind: 'ignore', rowIndex: i }
      const nextSquelched = !Boolean(member?.squelched ?? member?.ignored ?? member?.deafened)
      member.squelched = nextSquelched
      member.ignored = nextSquelched
      member.deafened = nextSquelched
      ;(callbacks?.onSquelchToggle ?? this.onSquelchToggle)?.(targetId, nextSquelched)
      // D2Client.dll 0x6FB27418..0x6FB2741B -> 0x6FB4DE90: C2S 0x5D {3, new state of flag 0x04, target}.
      ;(
        callbacks?.onSetHostile ??
        this.onHostileToggleClick ??
        this.onSetHostile ??
        this.onHostile
      )?.(targetId, nextSquelched, 3)
      return true
    }
  }

  return true
}

/**
 * Draw the authentic Diablo II v1.13c Party Screen (`D2Client.dll` `PARTY_DrawPartyScreen` @ `0x6fb27250`).
 */
export function drawPartyPanelImpl(
  this: WorldPanelsContext,
  ctx: CanvasRenderingContext2D,
  ox: number,
  oy: number,
  fontRenderer?: D2FontRenderer | null,
  assets?: {
    partyBgImg?: HTMLImageElement | null | undefined
    partyButtonsImg?: HTMLImageElement | null | undefined
    partyBoxesImg?: HTMLImageElement | null | undefined
    partyBarImg?: HTMLImageElement | null | undefined
    buySellBtnImg?: HTMLImageElement | null | undefined
  },
): void {
  const font = fontRenderer ?? this.font ?? this.defaultFont
  const L = PARTY_SCREEN_LAYOUT

  // 1. Panel backdrop + `data/global/ui/MENU/party.dc6` (`public/ui/party-bg.png`, 320x432) at `(ox, oy)`
  ctx.fillStyle = 'rgba(12, 10, 8, 0.92)'
  ctx.fillRect(ox, oy, L.width, L.height)
  const partyBgImg =
    assets && 'partyBgImg' in assets ? assets.partyBgImg : this.getPartyBgImage()
  if (partyBgImg) {
    ctx.drawImage(partyBgImg, ox, oy)
  }

  const partyButtonsImg =
    assets && assets.partyButtonsImg !== undefined
      ? assets.partyButtonsImg
      : this.getPartyButtonsImage()
  const partyBoxesImg =
    assets && assets.partyBoxesImg !== undefined
      ? assets.partyBoxesImg
      : this.getPartyBoxesImage()
  const partyBarImg =
    assets && assets.partyBarImg !== undefined ? assets.partyBarImg : this.getPartyBarImage()
  const buySellBtnImg =
    assets && assets.buySellBtnImg !== undefined
      ? assets.buySellBtnImg
      : this.getBuySellBtnImage()

  // 2. Close `[X]` button (`0x6fb26050` & `0x6fb27278`, `buysellbtn.dc6` frame 10/11 at `ox + 278, oy + 389`)
  if (buySellBtnImg) {
    const closeFrame =
      this.pressedCloseKind === 'party' || this.pressedCloseKind === 'active' ? 11 : 10
    ctx.drawImage(
      buySellBtnImg,
      closeFrame * 32,
      0,
      32,
      32,
      ox + L.closeBtn.relX,
      oy + L.closeBtn.relY,
      L.closeBtn.w,
      L.closeBtn.h,
    )
  }

  // 3. Local player header (`D2Client.dll 0x6FB260F0`):
  // Centered in `[ox + 20..ox + 191]` at baseline `oy + 0x1F` (31) in white, dynamically downscaling
  // font by `(nameLen + 1)`: `<= 11` -> Font16, `12..13` -> Font8, `>= 14` -> Font6 (`0x6FB26128..0x6FB2613B`).
  // No level/class subtitle is drawn (`y = 35..65` is reserved for hover tooltips `0x6FB25D30`/`0x6FB263C0`).
  const localName = this.localPlayerName || (this.lang === 'CHI' ? '英雄' : 'Hero')
  const nameLenPlusOne = localName.length + 1
  const headerFont: 'font16' | 'font8' | 'font6' =
    nameLenPlusOne <= 11 ? 'font16' : nameLenPlusOne < 14 ? 'font8' : 'font6'
  font.drawText(ctx, localName, ox + L.header.centerX, oy + L.header.nameRelY, {
    font: headerFont,
    color: 'white',
    align: 'center',
  })

  // 4. Top "Leave Party" button (`0x6FB255D0`: `partybuttons.dc6` 53x20 at `ox + 227, oy + 15`,
  // Font8 green label `#0x1038` centered in `[ox+227..ox+281]` at `y = oy + 33`).
  if (this.isLocalPlayerInParty()) {
    const isLeavePressed = this.pressedPartyButton?.kind === 'leave'
    if (partyButtonsImg) {
      ctx.drawImage(
        partyButtonsImg,
        (isLeavePressed ? 1 : 0) * L.leaveBtn.w,
        0,
        L.leaveBtn.w,
        L.leaveBtn.h,
        ox + L.leaveBtn.relX,
        oy + L.leaveBtn.relY,
        L.leaveBtn.w,
        L.leaveBtn.h,
      )
    }
    const leaveLabel = requireTbl('Leave', this.lang)
    font.drawText(
      ctx,
      leaveLabel,
      ox + L.leaveBtn.relX + Math.trunc(L.leaveBtn.w / 2) + (isLeavePressed ? -2 : 0),
      oy + 33 + (isLeavePressed ? 2 : 0),
      {
        font: 'font8',
        color: 'green',
        align: 'center',
      },
    )
  }

  // 5. Other player rows (`0x6fb26790` & `0x6fb269e0`): `rowY = oy + 90 + i * 38`
  const rowFont = this.lang === 'CHI' ? 'font8' : 'font6'
  const rows = this.getOrderedPartyRoster()
  for (let i = 0; i < rows.length; i++) {
    const { member, groupKey } = rows[i]!
    const rowY = oy + L.row.firstRelY + i * L.row.strideY

    // 5a. Group separator bar (`0x6FB253D0` / `0x6FB25030`): drawn iff previous group != current group
    // AND previous group is an active party (`groupKey !== 'none'`, where singleton partyIds have already
    // been collapsed to `'none'` via `groupCount > 1` at `0x6FB25441`).
    if (i > 0 && rows[i - 1]!.groupKey !== groupKey && rows[i - 1]!.groupKey !== 'none') {
      const sepY = oy + L.row.separatorBaseRelY + i * L.row.strideY
      if (partyBarImg) {
        ctx.drawImage(
          partyBarImg,
          0,
          0,
          L.row.separatorLeftW,
          L.row.separatorH,
          ox + L.row.separatorLeftRelX,
          sepY - L.row.separatorH,
          L.row.separatorLeftW,
          L.row.separatorH,
        )
        ctx.drawImage(
          partyBarImg,
          L.row.separatorLeftW,
          0,
          L.row.separatorRightW,
          L.row.separatorH,
          ox + L.row.separatorRightRelX,
          sepY - L.row.separatorH,
          L.row.separatorRightW,
          L.row.separatorH,
        )
      } else {
        ctx.fillStyle = '#6c5838'
        ctx.fillRect(
          ox + L.row.separatorLeftRelX,
          sepY - L.row.separatorH,
          L.row.separatorLeftW + L.row.separatorRightW,
          2,
        )
      }
    }

    const inSameParty = this.isMemberInLocalParty(member)
    const inAnyParty = this.isMemberInAnyParty(member)
    const memberPartyId = Number(member.partyId ?? 0xffff)
    let partyMemberCount = 0
    if (memberPartyId !== 0xffff && Number.isFinite(memberPartyId)) {
      if (this.localPartyId === memberPartyId) partyMemberCount += 1
      for (const r of rows) {
        if (Number(r.member?.partyId ?? 0xffff) === memberPartyId) partyMemberCount += 1
      }
    }
    const isHostile = Boolean(member.hostile)
    // D2Client.dll 0x6FB26880..0x6FB268FA:
    // - partyMemberCount > 1 && partyId != 0xFFFF: green (2) if same party, else orange (8).
    // - incomingHostile (member -> self relation bit 8, 0x6FB268B8..0x6FB268FA) overrides to red (1).
    const isRowHostile =
      member.incomingHostile !== undefined ? Boolean(member.incomingHostile) : isHostile
    const rowColor: D2ColorCode = isRowHostile
      ? 'red'
      // D2Client.dll 0x6FB26896: unpartied `0xFFFF` stays white; green requires same party with `count > 1`.
      : inSameParty && partyMemberCount > 1
        ? 'green'
        : inAnyParty && partyMemberCount > 1
          ? 'orange'
          : 'white'

    // 5b. Player Name (`0x6FB25780`: drawn at `ox + 0x24`, `rowY - 2` at `0x6FB25895: sub eax, 2`)
    const rawName = String(
      member.displayName ?? member.name ?? member.charName ?? `Player #${member.unitId ?? member.playerId ?? i + 1}`,
    )
    const maxNameW = inAnyParty ? L.row.nameMaxWidthInParty : L.row.nameMaxWidthUnpartied
    const displayName = truncatePartyTextWithEllipsis(rawName, maxNameW, font, rowFont)
    font.drawText(ctx, displayName, ox + L.row.nameRelX, rowY - 2, {
      font: rowFont,
      color: rowColor,
      align: 'left',
    })

    // 5c. Class (`0x6fb24ed0`) & Level (`0x6FB258C0`: TBL #0x0D28 'Level' + #0x0F9D ':' + #0x0F9B ' ' + '%2u')
    const mClassStr = resolvePartyClassName(
      member.charClass ?? member.classId ?? member.classCode ?? 1,
      this.lang,
    )
    font.drawText(ctx, mClassStr, ox + L.row.classRelX, rowY + L.row.subLineOffsetY, {
      font: rowFont,
      color: rowColor,
      align: 'left',
    })
    const mLevel = Math.max(1, Number(member.level ?? member.charLevel ?? 1))
    const lvlReadout = `${requireTbl('Level', this.lang)}${requireTbl('colon', this.lang)}${requireTbl('space', this.lang)}${String(mLevel).padStart(2, ' ')}`
    font.drawText(
      ctx,
      lvlReadout,
      ox + L.row.levelRelX,
      rowY + L.row.subLineOffsetY,
      {
        font: rowFont,
        color: rowColor,
        align: 'left',
      },
    )

    // 5d. Same-Party Area Name (`0x6FB254A0`: row color, preserves trailing char on >140px truncation, no life bar)
    if (inSameParty) {
      const areaStr = resolvePartyAreaName(
        Number(member.areaId ?? member.levelId ?? 0),
        this.lang,
      )
      if (areaStr) {
        const displayArea = truncatePartyAreaName113c(
          areaStr,
          L.row.areaMaxWidth,
          font,
          rowFont,
        )
        font.drawText(ctx, displayArea, ox + L.row.areaRelX, rowY + L.row.subLineOffsetY, {
          font: rowFont,
          color: rowColor,
          align: 'left',
        })
      }
    }

    // 5e. Row Controls (`0x6fb261c0` & `0x6fb269e0`):
    // (1) Hostile box (`partyboxes.dc6` frame 4 peaceful / 6 hostile + 1 pressed at `ox + 14, rowY + 7 - boxSize`)
    // 0x6FB27788..0x6FB27791 adds 2 to the button frame once the toggle went through: 4 peaceful, 6 hostile.
    const isHostilePressed =
      this.pressedPartyButton?.kind === 'hostile' && this.pressedPartyButton?.rowIndex === i
    const hostileFrame = (isHostile ? 6 : 4) + (isHostilePressed ? 1 : 0)
    const hostileDrawY = rowY + 7 - L.row.boxSize
    if (partyBoxesImg) {
      ctx.drawImage(
        partyBoxesImg,
        hostileFrame * L.row.boxSize,
        0,
        L.row.boxSize,
        L.row.boxSize,
        ox + L.row.hostileRelX,
        hostileDrawY,
        L.row.boxSize,
        L.row.boxSize,
      )
    }

    // Disable mask (0x6FB262C0..0x6FB2638A): drawn when the local player has no room or D2Common #10057 is 0
    // for it (0x6FB262CE..0x6FB262E4), or the row level [+0xBD] is below 9 without relation bit 8
    // (0x6FB262E9..0x6FB26337), or the first roster entry (the local player) is below level 9
    // (0x6FB2633C..0x6FB2634C). It is a filled rectangle in RGB(255, 0, 0) (0x6FB26352..0x6FB2635B), 0x14 wide
    // and high, draw mode 1 (0x6FB26371..0x6FB2638A). Draw mode 1 is 50% alpha (`0x80/0x100 = 0.5` in
    // D2Direct3D.dll 0x6F886B90 and `alphaBlend[1]` in D2Gdi.dll 0x6F8762FE).
    const selfRosterLevel = this.partySelfLevel
    const memberLevel = Number(member.level ?? member.charLevel ?? 0)
    if (
      !this.isInTown ||
      selfRosterLevel === undefined ||
      selfRosterLevel < 9 ||
      (memberLevel < 9 && !isHostile)
    ) {
      ctx.fillStyle = 'rgba(255, 0, 0, 0.5)'
      ctx.fillRect(ox + L.row.hostileRelX, hostileDrawY, 0x14, 0x14)
    }

    // (2) Main Party Button / Status (`0x6FB25690`: 'In your party' green at ox+155, 'In a party' orange at ox+175, 'Accept' white)
    const actionCode = this.resolvePartyActionCode(member)
    const btnCenterX = ox + L.row.partyBtnRelX + Math.trunc(L.row.partyBtnW / 2)
    if (inSameParty) {
      font.drawText(ctx, requireTbl('string#4148', this.lang), ox + 155, rowY - 5, {
        font: rowFont,
        color: 'green',
        align: 'left',
      })
    } else if (inAnyParty) {
      font.drawText(ctx, requireTbl('string#4149', this.lang), ox + 175, rowY - 5, {
        font: rowFont,
        color: 'orange',
        align: 'left',
      })
    } else {
      const isBtnPressed =
        this.pressedPartyButton?.kind === 'partyBtn' && this.pressedPartyButton?.rowIndex === i
      if (partyButtonsImg) {
        ctx.drawImage(
          partyButtonsImg,
          (isBtnPressed ? 1 : 0) * L.row.partyBtnW,
          0,
          L.row.partyBtnW,
          L.row.partyBtnH,
          ox + L.row.partyBtnRelX,
          rowY - L.row.partyBtnH,
          L.row.partyBtnW,
          L.row.partyBtnH,
        )
      }
      const btnLabel =
        actionCode === 0x08
          ? requireTbl('Accept', this.lang)
          : actionCode === 0x07
            ? requireTbl('cancel', this.lang)
            : requireTbl('Invite', this.lang)
      font.drawText(
        ctx,
        btnLabel,
        btnCenterX + (isBtnPressed ? -2 : 0),
        rowY - 5 + (isBtnPressed ? 2 : 0),
        {
          font: rowFont,
          color: 'white',
          align: 'center',
        },
      )
    }

    // (3) Loot box (`partyboxes.dc6` frame 12..15 at `ox + 245`): strictly Hardcore only (`0x6FB26268`)
    if (Boolean(this.isHardcore)) {
      const lootAllowed = Boolean(
        member.lootPermit ?? member.lootAllowed ?? member.lootPermitted,
      )
      const isLootPressed =
        this.pressedPartyButton?.kind === 'loot' && this.pressedPartyButton?.rowIndex === i
      const lootFrame = (lootAllowed ? 14 : 12) + (isLootPressed ? 1 : 0)
      if (partyBoxesImg) {
        ctx.drawImage(
          partyBoxesImg,
          lootFrame * L.row.boxSize,
          0,
          L.row.boxSize,
          L.row.boxSize,
          ox + L.row.lootRelX,
          rowY - L.row.boxSize,
          L.row.boxSize,
          L.row.boxSize,
        )
      }
    }

    // (4) Type=3 Mute / Hear-You box (`partyboxes.dc6` frame 0/2 + pressed at `ox + 266`, relation bit 0x2)
    const muted = Boolean(member.muted)
    const isMutePressed =
      this.pressedPartyButton?.kind === 'mute' && this.pressedPartyButton?.rowIndex === i
    const muteFrame = (muted ? 2 : 0) + (isMutePressed ? 1 : 0)
    if (partyBoxesImg) {
      ctx.drawImage(
        partyBoxesImg,
        muteFrame * L.row.boxSize,
        0,
        L.row.boxSize,
        L.row.boxSize,
        ox + L.row.muteRelX,
        rowY - L.row.boxSize,
        L.row.boxSize,
        L.row.boxSize,
      )
    }

    // (5) Type=4 Chat Squelch box (`partyboxes.dc6` frame 8/10 + pressed at `ox + 287`, relation bit 0x4)
    const squelched = Boolean(member.squelched ?? member.ignored ?? member.deafened)
    const isSquelchPressed =
      this.pressedPartyButton?.kind === 'ignore' && this.pressedPartyButton?.rowIndex === i
    const squelchFrame = (squelched ? 10 : 8) + (isSquelchPressed ? 1 : 0)
    if (partyBoxesImg) {
      ctx.drawImage(
        partyBoxesImg,
        squelchFrame * L.row.boxSize,
        0,
        L.row.boxSize,
        L.row.boxSize,
        ox + L.row.ignoreRelX,
        rowY - L.row.boxSize,
        L.row.boxSize,
        L.row.boxSize,
      )
    }
  }

  // 6. Hover Tooltips (`0x6fb26b20` / `0x6fb263c0`):
  if (this.hoveredPartyControl !== null) {
    const ctrl = this.hoveredPartyControl
    const lines = this.resolvePartyHoverTooltipLines(ctrl)
    if (lines.length > 0) {
      if (ctrl.kind === 'name') {
        // D2Client.dll 0x6FB2668E..0x6FB26772: mode-2 black rect at (ox+0x24, oy+0x23), h=0x10 (SC) / 0x1E (HC);
        // line 0 at (ox+0x29, oy+0x32) color white/orange(selfHostile)/red(incomingHostile);
        // line 1 at (ox+0x29, oy+0x41) color white/yellow(selfLoot)/gold(incomingLoot).
        const m = ctrl.member
        const line0Color: D2ColorCode = Boolean(m?.incomingHostile)
          ? 'red'
          : Boolean(m?.hostile)
            ? 'orange'
            : 'white'
        const line1Color: D2ColorCode = Boolean(m?.incomingLootPermit)
          ? 'gold'
          : Boolean(m?.lootPermit ?? m?.lootAllowed ?? m?.lootPermitted)
            ? 'yellow'
            : 'white'
        const maxW = Math.max(...lines.map((l) => font.measureText(l, rowFont))) + 10
        const rectH = lines.length > 1 ? 30 : 16
        ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
        ctx.fillRect(ox + 36, oy + 35, maxW, rectH)
        font.drawText(ctx, lines[0]!, ox + 41, oy + 50, { font: rowFont, color: line0Color, align: 'left' })
        if (lines[1]) {
          font.drawText(ctx, lines[1]!, ox + 41, oy + 65, { font: rowFont, color: line1Color, align: 'left' })
        }
      } else {
        // D2Client.dll 0x6FB25D30 / 0x6FB25220:
        // - Single-line centered tooltips (Leave `#0x1018` at `ox + 213`, out-of-town hostile `#0x1019`,
        //   single-line squelch `#0x1016/17`) use 1-line box `y = oy + 0x2A (42), h = 0x0F (15)` and text at `oy + 55`.
        // - 2-line tooltips use `y = oy + 35, h = 30`; row party-button tooltips (`0x6FB25E9A`) center at `ox + 0xDA (218)`.
        const isOutOfTownHostile = ctrl.kind === 'hostile' && lines.length === 1
        const isSingleLineSquelch = ctrl.kind === 'ignore' && lines.length === 1
        const isLeaveBtn = ctrl.kind === 'leave'
        const isSingleLineBanner = lines.length === 1
        const bannerColor: D2ColorCode = isOutOfTownHostile ? 'red' : 'white'
        const baseY = isOutOfTownHostile || isSingleLineSquelch || isLeaveBtn ? oy + 55 : oy + 50
        const headerCenterX = isLeaveBtn
          ? ox + 213
          : ctrl.kind === 'partyBtn'
            ? ox + 218
            : ox + Math.trunc(L.width / 2)
        const bannerW = Math.max(...lines.map((l) => font.measureText(l, rowFont))) + 10
        const boxY = isSingleLineBanner ? oy + 42 : oy + 35
        const boxH = isSingleLineBanner ? 15 : 30
        ctx.fillStyle = 'rgba(0, 0, 0, 0.75)'
        ctx.fillRect(Math.round(headerCenterX - bannerW / 2), boxY, bannerW, boxH)
        for (let li = 0; li < lines.length; li++) {
          font.drawText(ctx, lines[li]!, headerCenterX, baseY + li * 15, {
            font: rowFont,
            color: bannerColor,
            align: 'center',
          })
        }
      }
    }
  }
}
