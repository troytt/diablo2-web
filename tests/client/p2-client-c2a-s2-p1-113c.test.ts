/**
 * Wave C2a (cli-s2 P1) regression tests. Every expectation cites the v1.13c DLL VA or MPQ file it was
 * checked against. Only behaviour that was re-verified against the binary / MPQ in this wave is covered here.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getFreezeShatterMissiles,
  getShatterDeathMissileIds113c,
} from '../../src/common/units/monster-death-fx.ts'
import { MONSTATS_113C_ROWS } from '../../src/common/units/monstats-113c-data.ts'
import { MISSILE_CLASS_ID_TO_KEY } from '../../src/common/skills/missiles-data.ts'
import {
  layoutGroundItemLabels,
  resolveGroundLabelOverlapPass113c,
} from '../../src/common/items/ground-items.ts'
import {
  IN_GAME_BNCS_CHAT_EVENT_HANDLER_113C,
  bncsUserAccountPart113c,
  bncsUserCharacterName113c,
  colorize113c,
  formatChatPacket0x26,
  isWhisperTargetInGameRoster113c,
  stripColorEscapes113c,
  formatInGameBncsChatEvent113c,
  isPrintableChar113c,
  overheadSpeechByteLength113c,
  overheadSpeechDurationFrames113c,
  overheadSpeechTtlMs113c,
  parseInGameChatInput,
  sanitizePrintableText113c,
} from '../../src/common/chat/chat-113c.ts'
import { FONT_TBL_NHEIGHT_113C } from '../../src/client/ui/font.ts'
import { chanceToBlock } from '../../src/client/ui-model/combat-stats.ts'
import {
  PORTRAIT_STRIP_FIRST_FRAME_X_113C,
  PORTRAIT_STRIP_STRIDE_113C,
  getMercPortraitFrameX113c,
  getPortraitStripPartyAllies113c,
  hasVisibleTopLeftPortraits,
} from '../../src/client/ui/hud-world-overlays.ts'
import {
  checkItemCanEquipToHireling113c,
  hirelingPassesItemClassRestriction113c,
  resolveHirelingSlotPreviewTint113c,
} from '../../src/common/items/hireling-equip-preview-113c.ts'
import { buildHirelingSlotPreviewInput } from '../../src/client/ui/panels/hireling-panel.ts'
import {
  computeCursorItemGridPlacement,
  resolveCursorFootprintPreview113c,
  resolveGridItemTintIndex113c,
} from '../../src/client/ui/inventory.ts'
import { itemNeedsRepair113c, getCanonicalTransactionCostTables } from '../../src/common/items/transaction-cost.ts'
import { itemToTransactionCostInput } from '../../src/client/ui-model/transaction-cost-input.ts'
import { buildNpcMenuOptions, RESURRECT_NPC_CLASS_IDS_113C } from '../../src/client/ui/panels/npc-dialog-menu.ts'
import { getTownNpcDescriptorByHcIdx } from '../../src/common/units/npc-table.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'
import type { ClientCommand } from '../../src/netproto/index.ts'
import { checkHostileToggle113c } from '../../src/client/ui-model/hud-command-actions.ts'
import { encodeC2sHostile } from '../../src/netproto/d2gs/c2s/party.ts'

describe('C2a #2180 CLI-S2-D2Client-0x6FAFBEC0-01: shatter-on-death missiles', () => {
  it('spawns 0x10F + MonStats2.Height then 0x113 for every MonStats row (0x6FAFBF4A..0x6FAFBF8A)', () => {
    expect(MONSTATS_113C_ROWS.length).toBe(734)
    for (const row of MONSTATS_113C_ROWS) {
      expect(getShatterDeathMissileIds113c(row.hcIdx, new Set([1]))).toEqual([0x10f + row.height, 0x113])
    }
    expect(MISSILE_CLASS_ID_TO_KEY[0x10f + 1]).toBe('icebreaksmall')
    expect(MISSILE_CLASS_ID_TO_KEY[0x10f + 2]).toBe('icebreakmedium')
    expect(MISSILE_CLASS_ID_TO_KEY[0x10f + 3]).toBe('icebreaklarge')
    expect(MISSILE_CLASS_ID_TO_KEY[0x113]).toBe('icebreaksmoke')
    const medium = MONSTATS_113C_ROWS.find(r => r.height === 2)!
    expect(getFreezeShatterMissiles(medium.hcIdx)).toEqual(['icebreakmedium', 'icebreaksmoke'])
  })

  it('uberminion (#184) without freeze (#1) spawns 0x1AB then 0x1AA and no ice (0x6FAFBEDD..0x6FAFBF38)', () => {
    expect(getShatterDeathMissileIds113c(1, new Set([184]))).toEqual([0x1ab, 0x1aa])
    expect(getShatterDeathMissileIds113c(1, new Set([184, 107]))).toEqual([0x1ab, 0x1aa])
    expect(getShatterDeathMissileIds113c(1, new Set([184, 1]))).toEqual([0x10f + 3, 0x113])
    expect(getShatterDeathMissileIds113c(1, new Set([107]))).toEqual([0x10f + 3, 0x113])
  })

  it('returns nothing for a class id without a MonStats row', () => {
    expect(getShatterDeathMissileIds113c(-1)).toEqual([])
    expect(getShatterDeathMissileIds113c(734)).toEqual([])
  })
})

describe('C2a #2178 CLI-S2-D2Client-0x6FB08FB0-01: ground label resolver 0x6FB08DE0', () => {
  const rect = (left: number, top: number, w = 96, h = 18) => ({ left, top, right: left + w, bottom: top + h })

  it('clamps to the band before testing overlap (0x6FB08DF8..0x6FB08E50)', () => {
    const a = rect(-10, 100)
    expect(resolveGroundLabelOverlapPass113c(a, [], 0, 0, 800, 600)).toBe(true)
    // left < minX: right += minX - left, left = 6 (0x6FB08E03 writes the literal 6)
    expect(a).toEqual({ left: 6, top: 100, right: 96, bottom: 118 })

    const b = rect(100, 2)
    resolveGroundLabelOverlapPass113c(b, [], 0, 0, 800, 600)
    expect(b).toEqual({ left: 100, top: 6, right: 196, bottom: 24 })

    const c = rect(750, 100)
    resolveGroundLabelOverlapPass113c(c, [], 0, 0, 800, 600)
    // right >= maxX: shift left by right - maxX + 1
    expect(c).toEqual({ left: 703, top: 100, right: 799, bottom: 118 })

    const d = rect(100, 560)
    resolveGroundLabelOverlapPass113c(d, [], 0, 0, 800, 600)
    // bottom >= screenH - 48: shift up by bottom - (screenH - 48)
    expect(d).toEqual({ left: 100, top: 534, right: 196, bottom: 552 })
  })

  it('passes 0..6 move up by o.top - bottom - 3; passes 7..11 move right by o.right - left + 1', () => {
    const placed = [rect(352, 282)]
    const v = rect(362, 282)
    expect(resolveGroundLabelOverlapPass113c(v, placed, 6, 0, 800, 600)).toBe(false)
    expect(v).toEqual({ left: 362, top: 261, right: 458, bottom: 279 })
    expect(resolveGroundLabelOverlapPass113c(v, placed, 6, 0, 800, 600)).toBe(true)

    const h = rect(362, 282)
    expect(resolveGroundLabelOverlapPass113c(h, placed, 7, 0, 800, 600)).toBe(false)
    expect(h).toEqual({ left: 449, top: 282, right: 545, bottom: 300 })
  })

  it('uses the inclusive overlap test (0x6FB08E90..0x6FB08EC0)', () => {
    const placed = [rect(100, 100)]
    // touching edges count as overlap: left == o.right
    expect(resolveGroundLabelOverlapPass113c(rect(196, 100), placed, 0, 0, 800, 600)).toBe(false)
    expect(resolveGroundLabelOverlapPass113c(rect(197, 100), placed, 0, 0, 800, 600)).toBe(true)
  })

  it('restricts the band by open side panel and drops anchors outside it (0x6FB0916A..0x6FB091C8)', () => {
    const mk = (id: number, screenX: number, screenY = 300) => ({ id, text: `L${id}`, screenX, screenY, width: 96, height: 18 })
    // right panel open: maxX = W/2 - 32 = 368
    const right = layoutGroundItemLabels([mk(1, 200), mk(2, 369), mk(3, 368)], 800, 600, { rightPanelOpen: true })
    expect(right.map(b => b.id)).toEqual([1, 3])
    for (const b of right) expect(b.x + b.width).toBeLessThanOrEqual(368)
    // left panel open: minX = W/2 = 400. Anchor 399 is outside the band. Anchor 400 passes the anchor test
    // but its box starts at 352 < minX, so the resolver rewrites left to the literal 6 (0x6FB08E03) and the
    // caller then drops it (left < minX at 0x6FB0926C). Anchor 448 gives left == minX and is kept.
    const left = layoutGroundItemLabels([mk(1, 399), mk(2, 400), mk(3, 600), mk(4, 448, 200)], 800, 600, {
      leftPanelOpen: true,
    })
    expect(left.map(b => b.id)).toEqual([3, 4])
    expect(left.find(b => b.id === 4)!.x).toBe(400)
    // anchor Y must lie in [-8, screenH - 16]
    const ys = layoutGroundItemLabels([mk(1, 100, -9), mk(2, 300, -8), mk(3, 500, 584), mk(4, 700, 585)], 800, 600)
    expect(ys.map(b => b.id)).toEqual([2, 3])
  })

  it('caps the layout at 32 labels (0x6FB09087)', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({
      id: i + 1,
      text: 'x',
      screenX: 20 + (i % 20) * 38,
      screenY: 100 + Math.floor(i / 20) * 40,
      width: 30,
      height: 18,
    }))
    expect(layoutGroundItemLabels(many, 800, 600)).toHaveLength(32)
  })
})

describe('C2a #2177 CLI-S2-D2WIN-0x6F8F1880-01: IsPrintableChar', () => {
  it('matches the bitmask at D2Win.dll 0x6F8FC5C0 and rejects 0xFF (0x6F8F188C)', () => {
    const mask = [0x00000000, 0xffffffff, 0xffffffff, 0x7fffffff, 0x00060000, 0xffffffff, 0xffffffff, 0xffffffff]
    for (let code = 0; code < 0x100; code += 1) {
      const expected = code !== 0xff && ((mask[code >>> 5]! >>> (code & 31)) & 1) === 1
      expect(isPrintableChar113c(code)).toBe(expected)
    }
    expect(isPrintableChar113c(0x1f)).toBe(false)
    expect(isPrintableChar113c(0x20)).toBe(true)
    expect(isPrintableChar113c(0x7e)).toBe(true)
    expect(isPrintableChar113c(0x7f)).toBe(false)
    expect(isPrintableChar113c(0x91)).toBe(true)
    expect(isPrintableChar113c(0x92)).toBe(true)
    expect(isPrintableChar113c(0x93)).toBe(false)
    expect(isPrintableChar113c(0xa0)).toBe(true)
    expect(isPrintableChar113c(0xfe)).toBe(true)
    expect(isPrintableChar113c(0xff)).toBe(false)
  })

  it('strips the colour-escape sentinel and control characters from typed text', () => {
    expect(sanitizePrintableText113c('a\u00ffc1red\u0007b')).toBe('ac1redb')
  })
})

describe('C2a #2177 CLI-S2-D2WIN-0x6F8F1E60-01: font .tbl header byte 10', () => {
  it('matches d2data.mpq data\\local\\font\\latin\\<font>.tbl byte 10', () => {
    // D2Win.dll 0x6F8FC588 full 14-slot font table verified against d2data.mpq data\local\font\latin\*.tbl byte 10
    expect(FONT_TBL_NHEIGHT_113C).toEqual({
      font6: 7,
      font8: 14,
      fontexocet8: 13,
      fontexocet10: 10,
      fontformal10: 15,
      fontformal11: 16,
      fontformal12: 20,
      fontingamechat: 15,
      font16: 10,
      font24: 15,
      font30: 19,
      font42: 27,
      fontridiculous: 7,
      reallythelastsucker: 7,
    })
  })
})

describe('C2a #2176 CLI-S2-D2CLIENT-0x6FB6C760-01: block chance', () => {
  it('Classic shield block skips the dexterity term and caps at 75 (D2Common.dll 0x6FD81E4D..0x6FD81E8E)', () => {
    const base = { hasShield: true, isDualClaw: false, shieldBlock: 20, blockFactor: 25, toBlock: 10, dexterity: 15, clvl: 50 }
    // Expansion: (55 * (15 - 15)) / (2 * 50) = 0
    expect(chanceToBlock({ ...base, isExpansion: true })).toBe(0)
    // Classic: the raw sum, no (dex - 15) / (2 * clvl) scaling
    expect(chanceToBlock({ ...base, isExpansion: false })).toBe(55)
    expect(chanceToBlock({ ...base, shieldBlock: 60, isExpansion: false })).toBe(75)
  })
})

describe('C2a #2178 CLI-S2-D2Client-0x6FB0BA90-01: party portrait strip', () => {
  const hud = (localPartyId: number, partyMembers: any[], extra: any = {}) =>
    ({ worldPanels: { localPartyId }, partyMembers, leftPanel: 'none', showPartyPortraits: true, ...extra }) as any

  it('draws only roster members sharing the local partyId, never self, never when local partyId is 0xFFFF', () => {
    const members = [
      { unitId: 1, partyId: 3, isSelf: true },
      { unitId: 2, partyId: 3 },
      { unitId: 3, partyId: 5 },
      { unitId: 4, partyId: 0xffff },
    ]
    expect(getPortraitStripPartyAllies113c(hud(3, members)).map((m: any) => m.unitId)).toEqual([2])
    // 0x6FB0BAEC: local partyId == 0xFFFF -> nothing, even if others are partied with each other
    expect(getPortraitStripPartyAllies113c(hud(0xffff, members))).toEqual([])
    expect(hasVisibleTopLeftPortraits(hud(0xffff, members))).toBe(false)
    expect(hasVisibleTopLeftPortraits(hud(3, members))).toBe(true)
  })

  it('starts at nX = 0x0F and advances 0x38 per party portrait before the mercenary (0x6FB0C817, 0x6FB0C991, 0x6FB0C9A7)', () => {
    expect(PORTRAIT_STRIP_FIRST_FRAME_X_113C + 1).toBe(0x0f)
    expect(PORTRAIT_STRIP_STRIDE_113C).toBe(0x38)
    expect(getMercPortraitFrameX113c(hud(0xffff, []))).toBe(14)
    expect(getMercPortraitFrameX113c(hud(3, [{ unitId: 2, partyId: 3 }, { unitId: 5, partyId: 3 }]))).toBe(14 + 2 * 0x38)
  })
})

describe('C2a #2178 CLI-S2-D2Client-0x6FB3E8E0-01: mercenary slot cursor-item preview', () => {
  const base = {
    expansion: true,
    identified: true,
    broken: false,
    twoHanded: false,
    meetsRequirements: true,
  }
  const can = (mercClassId: number, typeCodes: string[], extra: object = {}) =>
    checkItemCanEquipToHireling113c({ ...base, mercClassId, typeCodes, ...extra })

  it('0x6FB3C766..0x6FB3C7B1: Classic, unidentified and broken items are rejected before any type test', () => {
    expect(can(0x10f, ['bow'])).toBe(true)
    expect(can(0x10f, ['bow'], { expansion: false })).toBe(false)
    expect(can(0x10f, ['bow'], { identified: false })).toBe(false)
    expect(can(0x10f, ['bow'], { broken: true })).toBe(false)
  })

  it('0x6FB3C7B3..0x6FB3C7D0: body armor (3) and helm (0x25) pass for every mercenary class', () => {
    for (const cls of [0x10f, 0x152, 0x167, 0x230, 0x231, 0]) {
      expect(can(cls, ['tors'])).toBe(true)
      expect(can(cls, ['helm'])).toBe(true)
      expect(can(cls, ['boot'])).toBe(false)
    }
  })

  it('0x6FB3C7E3..0x6FB3C89E: per-class weapon types', () => {
    // 0x10F: bow (0x1B) only
    expect(can(0x10f, ['bow'])).toBe(true)
    expect(can(0x10f, ['xbow'])).toBe(false)
    expect(can(0x10f, ['spea'])).toBe(false)
    // 0x152: spear (0x21) or polearm (0x22)
    expect(can(0x152, ['spea'])).toBe(true)
    expect(can(0x152, ['pole'])).toBe(true)
    expect(can(0x152, ['swor'])).toBe(false)
    // 0x167: shield (2); sword (0x1E) only when D2Common #10326 (2handed) is 0
    expect(can(0x167, ['shie'])).toBe(true)
    expect(can(0x167, ['swor'])).toBe(true)
    expect(can(0x167, ['swor'], { twoHanded: true })).toBe(false)
    // 0x230: axe (0x1C) when not 2handed, or primal helm (0x47)
    expect(can(0x230, ['axe'])).toBe(true)
    expect(can(0x230, ['axe'], { twoHanded: true })).toBe(false)
    expect(can(0x230, ['swor'])).toBe(false)
    expect(can(0x230, ['phlm'])).toBe(true)
    // 0x231: sword (any handedness) or primal helm
    expect(can(0x231, ['swor'], { twoHanded: true })).toBe(true)
    expect(can(0x231, ['axe'])).toBe(false)
    expect(can(0x231, ['phlm'])).toBe(true)
    // primal helm is not accepted by the other classes through this clause
    expect(can(0x167, ['phlm'])).toBe(true) // phlm isA helm in ItemTypes.txt (Equiv1), accepted at 0x6FB3C7BF
  })

  it('0x6FB3C83F..0x6FB3C856: a type match still needs the requirements', () => {
    expect(can(0x152, ['pole'], { meetsRequirements: false })).toBe(false)
  })

  it('0x6FB3E969..0x6FB3E9E5: red unless body location, filter and requirements all pass', () => {
    const input = { ...base, mercClassId: 0x152, typeCodes: ['pole'], bodyLocMatches: true }
    expect(resolveHirelingSlotPreviewTint113c(input)).toBe('green')
    expect(resolveHirelingSlotPreviewTint113c({ ...input, bodyLocMatches: false })).toBe('red')
    expect(resolveHirelingSlotPreviewTint113c({ ...input, typeCodes: ['swor'] })).toBe('red')
    expect(resolveHirelingSlotPreviewTint113c({ ...input, meetsRequirements: false })).toBe('red')
  })

  it('D2Common #10244 class clause (0x6FD77028..0x6FD77062): only Barbarian items on classes 0x230..0x231', () => {
    expect(hirelingPassesItemClassRestriction113c(undefined, 0x10f)).toBe(true)
    expect(hirelingPassesItemClassRestriction113c('bar', 0x230)).toBe(true)
    expect(hirelingPassesItemClassRestriction113c('bar', 0x231)).toBe(true)
    expect(hirelingPassesItemClassRestriction113c('bar', 0x167)).toBe(false)
    expect(hirelingPassesItemClassRestriction113c('ama', 0x10f)).toBe(false)
  })

  it('builds the inputs from real Weapons.txt / Armor.txt rows', () => {
    const ctx = (mercClassId: number) => ({
      expansion: true,
      mercClassId,
      mercReqCtx: { level: 99, str: 500, dex: 500 },
    })
    const item = (code: string, extra: object = {}) => ({ code, invWidth: 1, invHeight: 1, identified: true, ...extra }) as any
    const tint = (code: string, bodyLoc: 1 | 3 | 4 | 5, cls: number, extra: object = {}) =>
      resolveHirelingSlotPreviewTint113c(buildHirelingSlotPreviewInput(item(code, extra), bodyLoc, ctx(cls)))
    // Weapons.txt `hal` (type pole) on the Act 2 mercenary: weapon hands only
    expect(tint('hal', 4, 0x152)).toBe('green')
    expect(tint('hal', 1, 0x152)).toBe('red')
    expect(tint('hal', 4, 0x10f)).toBe('red')
    // Weapons.txt `2hs` (type swor, 2handed 1): Act 3 no, class 0x231 yes
    expect(tint('2hs', 4, 0x167)).toBe('red')
    expect(tint('2hs', 4, 0x231)).toBe('green')
    // Armor.txt `cap` (type helm): head only
    expect(tint('cap', 1, 0x10f)).toBe('green')
    expect(tint('cap', 3, 0x10f)).toBe('red')
    // unidentified
    expect(tint('cap', 1, 0x10f, { identified: false })).toBe('red')
    // requirements against the mercenary
    expect(
      resolveHirelingSlotPreviewTint113c(
        buildHirelingSlotPreviewInput(item('hal', { reqStr: 62 }), 4, {
          expansion: true,
          mercClassId: 0x152,
          mercReqCtx: { level: 99, str: 10, dex: 500 },
        }),
      ),
    ).toBe('red')
    // Classic
    expect(
      resolveHirelingSlotPreviewTint113c(
        buildHirelingSlotPreviewInput(item('hal'), 4, { ...ctx(0x152), expansion: false }),
      ),
    ).toBe('red')
  })
})

describe('C2a #2178 CLI-S2-D2Client-0x6FB458A0-01: grid item tint and held-item footprint', () => {
  const player = { level: 10, str: 50, dex: 50 }
  const item = (extra: object = {}) => ({ code: 'cap', invWidth: 2, invHeight: 2, identified: true, ...extra }) as any

  it('0x6FB459F7..0x6FB45A35: hovered item is index 1 only with an empty cursor (0x6FB44729 clears the hover while holding)', () => {
    expect(resolveGridItemTintIndex113c(item(), player, { isHovered: true, hasCursorItem: false })).toBe(1)
    expect(resolveGridItemTintIndex113c(item(), player, { isHovered: true, hasCursorItem: true })).toBe(2)
    // hovered wins over the requirement colour (the branch at 0x6FB459FE is taken first)
    expect(resolveGridItemTintIndex113c(item({ reqStr: 99 }), player, { isHovered: true })).toBe(1)
  })

  it('0x6FB45AB8..0x6FB45B25: requirements -> 0, then unidentified -> 4, else 2', () => {
    expect(resolveGridItemTintIndex113c(item(), player)).toBe(2)
    expect(resolveGridItemTintIndex113c(item({ reqStr: 99 }), player)).toBe(0)
    expect(resolveGridItemTintIndex113c(item({ identified: false }), player)).toBe(4)
    expect(resolveGridItemTintIndex113c(item({ identified: false, reqStr: 99 }), player)).toBe(0)
  })

  it('0x6FB3E513..0x6FB3E5E5: free cell -> 1 over the footprint, one overlap -> 3 over that item, more -> 0', () => {
    const origin = { x: 0, y: 0, cols: 10, rows: 4, cellPx: 29 }
    const held = { invWidth: 2, invHeight: 2, code: 'cap' }
    const a = { item: { invWidth: 1, invHeight: 3, code: 'ssd' } as any, col: 4, row: 0 }
    const b = { item: { invWidth: 1, invHeight: 1, code: 'rin' } as any, col: 5, row: 1 }
    const at = (x: number, y: number, placed: any[]) =>
      resolveCursorFootprintPreview113c(computeCursorItemGridPlacement(x, y, origin, held, placed), held)
    expect(at(40, 40, [])).toEqual({ tint: 1, col: 0, row: 0, w: 2, h: 2 })
    // footprint cols 4..5, rows 0..1 touches only `a`: yellow over `a`'s own 1x3 cells
    expect(at(29 * 5, 29, [a])).toEqual({ tint: 3, col: 4, row: 0, w: 1, h: 3 })
    expect(at(29 * 5, 29, [a, b])).toEqual({ tint: 0, col: 4, row: 0, w: 2, h: 2 })
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FAF6230-01: repair price eligibility (0x6FAF5B40)', () => {
  const tables = getCanonicalTransactionCostTables()
  const raw = (extra: object) =>
    ({
      id: 1,
      version: 101,
      quality: 2,
      identified: true,
      ethereal: false,
      starterItem: false,
      isEar: false,
      simple: false,
      rawFlags: 0,
      stats: [],
      runewordStats: [],
      ...extra,
    }) as any
  const needs = (extra: object) => itemNeedsRepair113c(itemToTransactionCostInput(raw(extra), [], 3), tables)

  it('0x6FAF5B5A..0x6FAF5B7F: durability below maximum', () => {
    expect(needs({ code: 'ssd', maxDurability: 24, curDurability: 10 })).toBe(true)
    expect(needs({ code: 'ssd', maxDurability: 24, curDurability: 24 })).toBe(false)
  })

  it('0x6FAF5B87..0x6FAF5BA5: stackable below the stack limit, at full durability', () => {
    expect(needs({ code: 'jav', quantity: 1 })).toBe(true)
    expect(needs({ code: 'jav', quantity: 511 })).toBe(false)
  })

  it('0x6FAF5BA7..0x6FAF5BBC: a charged skill below its maximum, at full durability', () => {
    const charged = (cur: number, max: number) => [{ statId: 204, param: (54 << 6) | 1, value: (max << 8) | cur }]
    expect(needs({ code: 'sst', maxDurability: 20, curDurability: 20, stats: charged(5, 20) })).toBe(true)
    expect(needs({ code: 'sst', maxDurability: 20, curDurability: 20, stats: charged(20, 20) })).toBe(false)
  })

  it('D2Common #10087 (0x6FD770A7..0x6FD770BF): unidentified or ethereal items are never repairable', () => {
    expect(needs({ code: 'ssd', maxDurability: 24, curDurability: 10, identified: false })).toBe(false)
    expect(needs({ code: 'ssd', maxDurability: 24, curDurability: 10, ethereal: true })).toBe(false)
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FAFA4F0-01: NPC menu Resurrect gate and Cain fee', () => {
  const ids = (hcIdx: number, ctx: object) =>
    buildNpcMenuOptions(getTownNpcDescriptorByHcIdx(hcIdx)!, ctx as any).map(o => o.id)

  it('0x6FAFA603..0x6FAFA68E: exactly MonStats 0x96, 0xC6, 0xFC, 0x16F, 0x203', () => {
    expect([...RESURRECT_NPC_CLASS_IDS_113C].sort((a, b) => a - b)).toEqual([150, 198, 252, 367, 515])
  })

  it('0x6FAFA621 / 0x6FAFA070: Resurrect needs only a dead mercenary on record and an expansion game', () => {
    for (const hcIdx of RESURRECT_NPC_CLASS_IDS_113C) {
      // no quest progress at all, level 1
      const noQuests = { questFlags: new Array(41).fill(0), playerLevel: 1 }
      expect(ids(hcIdx, { ...noQuests, hasDeadMercenary: true, expansion: true })).toContain('resurrect')
      expect(ids(hcIdx, { ...noQuests, hasDeadMercenary: false, expansion: true })).not.toContain('resurrect')
      expect(ids(hcIdx, { ...noQuests, hasDeadMercenary: true, expansion: false })).not.toContain('resurrect')
    }
  })

  it('0x6FAF8EC2: Cain identify fee is 100 * unidentified item count', () => {
    const cain = getTownNpcDescriptorByHcIdx(265)!
    const label = (count: number) =>
      buildNpcMenuOptions(cain, { questFlags: new Array(41).fill(0), unidentifiedItemCount: count } as any).find(
        o => o.id === 'identify',
      )?.labelEn
    expect(label(1)).toMatch(/100$/)
    expect(label(3)).toMatch(/300$/)
    expect(label(0)).toBeUndefined()
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FB1FCE0-01: in-game Battle.net chat events', () => {
  it('byte table 0x6FB1FFE4 (23 entries) as stored in D2Client.dll', () => {
    expect(IN_GAME_BNCS_CHAT_EVENT_HANDLER_113C).toEqual([
      0, 0, 0, 1, 0, 1, 0, 2, 0, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0, 0, 0,
    ])
  })

  it('0x6FB1EB70 / 0x6FB1EBB0: character and account parts of the user string', () => {
    expect(bncsUserCharacterName113c('Hero*acct')).toBe('Hero')
    expect(bncsUserCharacterName113c('*acct')).toBe('*acct')
    expect(bncsUserCharacterName113c('acct')).toBe('acct')
    expect(bncsUserAccountPart113c('Hero*acct')).toBe('acct')
    expect(bncsUserAccountPart113c('acct')).toBe('acct')
    expect(bncsUserAccountPart113c('Hero*')).toBe('Hero*')
  })

  it('handler 1 (ids 4, 6, 10): TBL 0x14D4 / 0x14D5 with "%s (*%s)" sender, colour 2', () => {
    expect(formatInGameBncsChatEvent113c(0x04, 'Hero*acct', 'hi', 'ENG')).toEqual({
      text: 'From Hero (*acct): hi',
      color: 2,
    })
    // EID_BROADCAST shares the whisper handler (table entry 6 -> 1)
    expect(formatInGameBncsChatEvent113c(0x06, 'Admin', 'restart soon', 'ENG')).toEqual({
      text: 'From Admin (*Admin): restart soon',
      color: 2,
    })
    // id 10 selects TBL 0x14D5 (0x6FB1FE9E..0x6FB1FEC7)
    expect(formatInGameBncsChatEvent113c(0x0a, 'Hero*acct', 'hi', 'ENG')).toEqual({
      text: 'Sent to Hero (*acct): hi',
      color: 2,
    })
    // user string starting with '*': the name alone (0x6FB1FDDD..0x6FB1FE2B -> 0x6FB1FE59)
    expect(formatInGameBncsChatEvent113c(0x04, '*acct', 'hi', 'ENG')?.text).toBe('From *acct: hi')
  })

  it('handler 2 (ids 8, 11..20 and anything outside 1..23): "<BattleNet>: " + text, colour 3', () => {
    for (const id of [8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 0, 24, 255]) {
      expect(formatInGameBncsChatEvent113c(id, 'x', 'Server online.', 'ENG')).toEqual({
        text: '<BattleNet>: Server online.',
        color: 3,
      })
    }
    // 0x6FB1FF74..0x6FB1FF99: the whole line is cut to 0x153 characters
    const long = formatInGameBncsChatEvent113c(0x12, '', 'a'.repeat(400), 'ENG')!
    expect(long.text.length).toBe(0x153)
    expect(long.text.startsWith('<BattleNet>: aaa')).toBe(true)
  })

  it('handler 0 (ids 1, 2, 3, 5, 7, 9, 21, 22, 23): nothing is shown in game', () => {
    for (const id of [1, 2, 3, 5, 7, 9, 21, 22, 23]) {
      expect(formatInGameBncsChatEvent113c(id, 'Peer', 'hello', 'ENG')).toBeNull()
    }
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FB207F0-01: chat input prefixes', () => {
  it('prefix table 0x6FB9285C: "@" is the whisper shorthand, "%" is ordinary text', () => {
    expect(parseInGameChatInput('@Cain stay awhile')).toEqual({ kind: 'whisper', target: 'Cain', text: 'stay awhile' })
    expect(parseInGameChatInput('%Cain stay awhile')).toEqual({ kind: 'say', text: '%Cain stay awhile' })
    expect(parseInGameChatInput('!hello')).toEqual({ kind: 'overhead', text: 'hello' })
  })
})

describe('C2a #2178 CLI-S2-D2Client-0x6FB4F830-01 / 0x6FB4FF70-01: item-accept confirm and open', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function setup(): { world: ClientWorld; hud: HudManager; model: HudModel; sent: ClientCommand[]; sounds: number[] } {
    const world = new ClientWorld()
    const hud = new HudManager()
    const sent: ClientCommand[] = []
    const sounds: number[] = []
    const model = new HudModel({
      world,
      hudManager: hud,
      onCommand: (cmd: ClientCommand) => sent.push(cmd),
      playUiSound: (id: number) => sounds.push(id),
    })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 7, classId: 1, name: 'Hero', x: 5000, y: 5000 },
    })
    return { world, hud, model, sent, sounds }
  }

  it('0x6FB4FF7E / 0x6FB4FFED: opening the artisan window sets state 1 and inventory mode 0x13', () => {
    const { world, model } = setup()
    expect(world.itemAcceptState).toBe(0)
    model.openArtisanWindow('add_sockets', 55)
    expect(world.itemAcceptState).toBe(1)
    expect(world.inventoryMode).toBe(0x13)
  })

  it('mode 1 (0x6FB4F926 -> 0x6FAF5FB0): sound 2, C2S 0x38, state 3, window and item untouched', () => {
    const { world, hud, model, sent, sounds } = setup()
    model.openArtisanWindow('add_sockets', 55)
    const slotItem = { id: '99', code: 'cap', name: 'Cap' }
    ;(hud.worldPanels as any).questRewardItem = slotItem
    sent.length = 0
    sounds.length = 0
    model.confirmQuestReward(99, 55)
    expect(sounds).toEqual([2])
    expect(sent).toEqual([{ type: 'NpcEntityAction', action: 0, npcId: 55, complement: 99 }])
    expect(world.itemAcceptState).toBe(3)
    expect(world.npcInteraction.window).toBe('add_sockets')
    expect(hud.leftPanel).toBe('add_sockets')
    expect((hud.worldPanels as any).questRewardItem).toBe(slotItem)
    expect(hud.worldPanels.itemAcceptWaiting).toBe(true)
    // 0x6FB4F83E: only state 2 confirms; a second press in state 3 sends nothing.
    model.confirmQuestReward(99, 55)
    expect(sent.length).toBe(1)
    expect(sounds).toEqual([2])
  })

  it('S2C 0x58 action 4 (0x6FB5027B): back to state 2, wait popup gone, window still open', () => {
    const { world, hud, model } = setup()
    model.openArtisanWindow('imbue', 55)
    model.confirmQuestReward(99, 55)
    expect(hud.worldPanels.itemAcceptWaiting).toBe(true)
    world.apply({ type: 'OpenUi', unitType: 0, unitId: 0, uiId: 4, extra: 0 })
    expect(world.itemAcceptState).toBe(2)
    expect(hud.worldPanels.itemAcceptWaiting).toBe(false)
    expect(hud.leftPanel).toBe('imbue')
  })

  it('mode 0 (0x6FB4F8DC..0x6FB4F917): 17-byte C2S 0x44 fields {player, object, item, 3}', () => {
    const { world, model, sent } = setup()
    world.apply({ type: 'OpenUi', unitType: 2, unitId: 42, uiId: 0, extra: 0 })
    model.openArtisanWindow('orifice', 42)
    sent.length = 0
    model.confirmQuestReward(99, 42)
    expect(sent).toEqual([
      { type: 'StaffInOrifice', orificeObjectId: 42, staffItemId: 99, state: 3, playerUnitId: 7 },
    ])
    expect(world.itemAcceptState).toBe(3)
    expect(world.npcInteraction.window).toBe('orifice')
  })

  it('state 3 swallows slot, confirm and close clicks (0x6FB50364..0x6FB5038E, 0x6FB4FD78)', () => {
    const wp = new WorldPanelsHud()
    wp.activePanel = 'imbue'
    const item = { id: '5', code: 'cap', name: 'Cap', kind: 'armor', allowedSlots: ['head'] } as any
    wp.questRewardItem = item
    wp.itemAcceptWaiting = true
    let closed = false
    let confirmed = false
    const cbs = {
      inventory: { cursorItem: null },
      onClose: () => {
        closed = true
      },
      onConfirmQuestReward: () => {
        confirmed = true
      },
    } as any
    const now = vi.spyOn(performance, 'now')
    let t = 10_000
    for (const [x, y] of [
      [167, 160],
      [138, 240],
      [193, 240],
    ] as const) {
      t += 1000
      now.mockReturnValue(t)
      expect(wp.handleActiveLeftPanelClick('imbue', x, y, false, false, cbs)).toBe(true)
      wp.releaseCloseButton(x, y, x, y)
    }
    expect(closed).toBe(false)
    expect(confirmed).toBe(false)
    expect(wp.questRewardItem).toBe(item)
    expect(cbs.inventory.cursorItem).toBeNull()
  })

  it('0x6FB5034C..0x6FB5035F: a click less than 0x190 ms after the last accepted one is dropped', () => {
    const wp = new WorldPanelsHud()
    wp.activePanel = 'orifice'
    const staff = { id: '7', code: 'hst', name: 'Horadric Staff', invWidth: 1, invHeight: 4 } as any
    const inventory = { cursorItem: staff as unknown }
    const cbs = { inventory } as any
    const now = vi.spyOn(performance, 'now')
    now.mockReturnValue(50_000)
    wp.itemAcceptClickStampMs = 50_000
    now.mockReturnValue(50_399)
    expect(wp.handleActiveLeftPanelClick('orifice', 167, 160, false, false, cbs)).toBe(true)
    expect(wp.questRewardItem).toBeNull()
    now.mockReturnValue(50_400)
    expect(wp.handleActiveLeftPanelClick('orifice', 167, 160, false, false, cbs)).toBe(true)
    expect(wp.questRewardItem).toBe(staff)
    expect(wp.itemAcceptClickStampMs).toBe(50_400)
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FB2B470-01: overhead message lifetime (D2Common #10454)', () => {
  it('0x6FD682A1..0x6FD682D5: min(len, 0xFE) * 8 + 0x7D frames, cut at 0xFF', () => {
    expect(overheadSpeechDurationFrames113c(1)).toBe(133)
    expect(overheadSpeechDurationFrames113c(10)).toBe(205)
    expect(overheadSpeechDurationFrames113c(254)).toBe(2157)
    expect(overheadSpeechDurationFrames113c(255)).toBe(2157)
    expect(overheadSpeechDurationFrames113c(4000)).toBe(2157)
    expect(overheadSpeechTtlMs113c(1)).toBe(133 * 40)
    expect(overheadSpeechByteLength113c('Follow me!')).toBe(10)
  })

  it('S2C 0x26 type 5 (0x6FB2B4B0..0x6FB2B4B9): expiry follows the text length, per unit', () => {
    const world = new ClientWorld()
    for (const id of [1, 2]) {
      world.apply({ type: 'UnitAssign', unit: { unitType: 'player', id, classId: 1, name: `P${id}`, x: 10, y: 10 } })
    }
    const say = (id: number, text: string): void => {
      world.apply(
        { type: 'Chat', kind: 'overhead', eventType: 0x05, unit: { unitType: 0, id }, from: `P${id}`, text, color: 0 },
        1_000,
      )
    }
    say(1, 'a')
    say(2, 'x'.repeat(40))
    expect(world.getUnit('player', 1)?.overheadExpireMs).toBe(1_000 + 133 * 40)
    expect(world.getUnit('player', 2)?.overheadExpireMs).toBe(1_000 + (40 * 8 + 125) * 40)
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FB20500-01: /msg-family whisper routing', () => {
  it('0x6FB2062B: roster name compare ignores case; a miss means Battle.net', () => {
    expect(isWhisperTargetInGameRoster113c('paladin', ['Sorc', 'Paladin'])).toBe(true)
    expect(isWhisperTargetInGameRoster113c('Paladin2', ['Sorc', 'Paladin'])).toBe(false)
    expect(isWhisperTargetInGameRoster113c('x', [])).toBe(false)
  })

  it('0x6FB20652 / 0x6FB20684: parser keeps the command literal and caps the message at 0xFF', () => {
    const parsed = parseInGameChatInput(`/M Bob ${'y'.repeat(300)}`)
    expect(parsed.kind).toBe('whisper')
    if (parsed.kind !== 'whisper') return
    expect(parsed.command).toBe('/m')
    expect(parsed.text.length).toBe(0xff)
    // The "@name" shorthand is not handled by 0x6FB20500 and carries no command.
    const at = parseInGameChatInput('@Bob hi')
    expect(at.kind === 'whisper' && at.command === undefined).toBe(true)
  })
})

describe('C2a #2180 CLI-S2-D2Client-0x6FB2F780-01: S2C 0x26 layout, colours and squelch gate', () => {
  it('0x6FB6F5F0 / 0x6FB6E760: colour prefix and colour strip', () => {
    expect(colorize113c('', 4)).toBe('')
    expect(colorize113c('ab', 4)).toBe('\xffc4ab')
    expect(stripColorEscapes113c('\xffc0a\xffc1b\xffc0c')).toBe('abc')
    expect(stripColorEscapes113c('a\xffc')).toBe('a\xffc')
  })

  it('type 1 (0x6FB2F9ED..0x6FB2FB28): pkt[3] 0 / 1 shows the message alone', () => {
    for (const unitType of [0, 1]) {
      expect(formatChatPacket0x26({ chatType: 1, senderName: 'Ama', message: 'hi', unitType }, 'ENG').text).toBe('hi')
    }
  })

  it('type 1, pkt[3] >= 2: name in colour 4, TBL 0x0FD0 + message in colour 0, only for 0 < len < 16', () => {
    expect(formatChatPacket0x26({ chatType: 1, senderName: 'Ama', message: 'hi', unitType: 2 }, 'ENG').text).toBe(
      '\xffc4Ama\xffc0: hi',
    )
    expect(formatChatPacket0x26({ chatType: 1, senderName: '', message: 'hi', unitType: 2 }, 'ENG').text).toBe('hi')
    expect(
      formatChatPacket0x26({ chatType: 1, senderName: 'x'.repeat(16), message: 'hi', unitType: 2 }, 'ENG').text,
    ).toBe('hi')
  })

  it('types 2 and 6 are always colour 2 (0x6FB2F991 / 0x6FB2F9C9 / 0x6FB2F8EA)', () => {
    expect(formatChatPacket0x26({ chatType: 2, color: 0, senderName: 'N', message: 'm' }, 'ENG').color).toBe(2)
    expect(formatChatPacket0x26({ chatType: 6, color: 9, senderName: 'N', message: 'm' }, 'ENG').color).toBe(2)
  })

  it('world: wire whisper with pkt[8] = 0 is still colour 2; wire say keeps pkt[8]', () => {
    const world = new ClientWorld()
    world.apply({
      type: 'Chat',
      kind: 'whisper',
      eventType: 0x02,
      unit: { unitType: 2, id: 0 },
      from: 'Necro',
      text: 'psst',
      color: 0,
    })
    world.apply({ type: 'Chat', kind: 'say', eventType: 0x01, unit: { unitType: 2, id: 0 }, from: 'Ama', text: 'hi', color: 0 })
    const log = world.chatLog
    expect(log[log.length - 2]?.color).toBe(2)
    expect(log[log.length - 1]?.text).toMatch(/^\xffc4Ama\xffc0.+hi$/)
    expect(log[log.length - 1]?.color).toBe(0)
  })

  it('squelch gate (0x6FB2F78E..0x6FB2F7AB) needs pkt[3] == 0 and also drops type 4', () => {
    const world = new ClientWorld()
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 1, classId: 1, name: 'Me', x: 1, y: 1 } })
    world.apply({ type: 'Party', kind: 'roster', unitId: 2, charName: 'Spam', charClass: 3, charLevel: 30, areaId: 1 } as any)
    world.setPlayerSquelched(2, true)
    const before = world.chatLog.length
    // pkt[3] == 0, sender id 2 in the roster and squelched: dropped for type 1 and type 4.
    world.apply({ type: 'Chat', kind: 'say', eventType: 0x01, unit: { unitType: 0, id: 2 }, from: 'Spam', text: 'a', color: 0 })
    world.apply({ type: 'Chat', kind: 'system', eventType: 0x04, unit: { unitType: 0, id: 2 }, from: 'Spam', text: 'b', color: 0 })
    expect(world.chatLog.length).toBe(before)
    // pkt[3] == 2: the gate is skipped (0x6FB2F793).
    world.apply({ type: 'Chat', kind: 'say', eventType: 0x01, unit: { unitType: 2, id: 2 }, from: 'Spam', text: 'c', color: 0 })
    expect(world.chatLog.length).toBe(before + 1)
  })
})

describe('C2a #2178 party-screen hostile toggle (0x6FB27746..0x6FB2777A, 0x6FB4E520)', () => {
  const ok = { selfLevel: 9, inTown: true, targetLevel: 9, alreadyHostile: false }

  it('passes with own level 9, in town, target level 9', () => {
    expect(checkHostileToggle113c(ok)).toBeNull()
  })

  it('0x6FB2774B: no local roster entry -> refused', () => {
    expect(checkHostileToggle113c({ ...ok, selfLevel: undefined })).toBe('no-self-roster')
  })

  it('0x6FB27753..0x6FB2775A: own level below 9 -> refused', () => {
    expect(checkHostileToggle113c({ ...ok, selfLevel: 8 })).toBe('self-level')
  })

  it('0x6FB27764..0x6FB2777A: local player not in a town room -> refused', () => {
    expect(checkHostileToggle113c({ ...ok, inTown: false })).toBe('not-in-town')
  })

  it('0x6FB4E532: no target roster entry -> refused', () => {
    expect(checkHostileToggle113c({ ...ok, targetLevel: undefined })).toBe('no-target')
  })

  it('0x6FB4E575..0x6FB4E57A: target level below 9 -> refused', () => {
    expect(checkHostileToggle113c({ ...ok, targetLevel: 8 })).toBe('target-level')
  })

  it('0x6FB4E56D..0x6FB4E573: an already hostile target may be un-hostiled below level 9', () => {
    expect(checkHostileToggle113c({ ...ok, targetLevel: 3, alreadyHostile: true })).toBeNull()
  })

  it('0x6FAC4850: C2S 0x5D is 7 bytes {0x5D, 4, state, target id}', () => {
    expect([...encodeC2sHostile(0x01020304, true, 4)]).toEqual([0x5d, 4, 1, 4, 3, 2, 1])
    expect([...encodeC2sHostile(2, false, 4)]).toEqual([0x5d, 4, 0, 2, 0, 0, 0])
  })

  function setupWorld(selfLevel: number, targetLevel: number, areaId: number) {
    const world = new ClientWorld()
    const sent: ClientCommand[] = []
    const model = new HudModel({ world, onCommand: (cmd: ClientCommand) => sent.push(cmd) })
    world.apply({ type: 'LoadAct', act: 0, mapId: 1, areaId, townLevelId: 1 } as any)
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Me', x: 5000, y: 5000 },
    })
    world.apply({ type: 'Party', kind: 'roster', unitId: 1, charName: 'Me', charClass: 1, charLevel: selfLevel, areaId } as any)
    world.apply({ type: 'Party', kind: 'roster', unitId: 2, charName: 'Foe', charClass: 3, charLevel: targetLevel, areaId } as any)
    return { world, model, sent }
  }

  it('model: toggles relation bit 8 locally (0x6FB4DCC0) and sends {4, new state}', () => {
    const { world, model, sent } = setupWorld(20, 20, 1)
    expect(world.areaId).toBe(1)
    expect(model.setHostile(2, true)).toBe(true)
    expect(world.testPlayerRelationBit(1, 2, 0x08)).toBe(true)
    expect(model.setHostile(2, true)).toBe(true)
    expect(world.testPlayerRelationBit(1, 2, 0x08)).toBe(false)
    expect(sent).toEqual([
      { type: 'Hostile', targetPlayerId: 2, hostile: true, button: 4 },
      { type: 'Hostile', targetPlayerId: 2, hostile: false, button: 4 },
    ])
  })

  it('model: refused outside town, below level 9 on either side, or without a target entry', () => {
    for (const [selfLevel, targetLevel, areaId, target] of [
      [20, 20, 2, 2],
      [8, 20, 1, 2],
      [20, 8, 1, 2],
      [20, 20, 1, 3],
    ] as const) {
      const { world, model, sent } = setupWorld(selfLevel, targetLevel, areaId)
      expect(model.setHostile(target, true)).toBe(false)
      expect(sent).toEqual([])
      expect(world.testPlayerRelationBit(1, target, 0x08)).toBe(false)
    }
  })
})

describe('C2a finding 44 - D2Client 0x6FB2BFB0 speech scroll rate and scroller step', () => {
  it('reads the rate from TBL line 0: atoi for ASCII, 8 for a non-ASCII line (0x6FB2C0E0..0x6FB2C138)', async () => {
    const { parseNpcSpeechScrollRate113c, NPC_SPEECH_LINE_HEIGHT_113C, npcSpeechScrollPixels113c } =
      await import('../../src/common/units/npc-table.ts')
    expect(parseNpcSpeechScrollRate113c('33\nGreetings, stranger.')).toBe(33)
    expect(parseNpcSpeechScrollRate113c(' 41\nline')).toBe(41)
    // atoi stops at the first non-digit; a non-numeric ASCII line 0 gives 0 (no scroll).
    expect(parseNpcSpeechScrollRate113c('Greetings\nline')).toBe(0)
    expect(parseNpcSpeechScrollRate113c('12abc\nline')).toBe(12)
    // 0x6FB2C0E0: any UTF-16 unit >= 0x80 in line 0 -> constant 8 (0x6FB2C138).
    expect(parseNpcSpeechScrollRate113c('\u4f60\u597d\nline')).toBe(8)
    // 0x6FB2C11A stores a WORD.
    expect(parseNpcSpeechScrollRate113c('65569\nline')).toBe(33)
    // 0x6FB2BCDF: 0x4800 >> 10.
    expect(NPC_SPEECH_LINE_HEIGHT_113C).toBe(18)
    // 0x6FB2BB9A..0x6FB2BBE8: ((elapsed >> 2) * rate) >> 10.
    expect(npcSpeechScrollPixels113c(1000, 33)).toBe((250 * 33) >> 10)
    expect(npcSpeechScrollPixels113c(3, 33)).toBe(0)
    expect(npcSpeechScrollPixels113c(10_000, 0)).toBe(0)
    expect(npcSpeechScrollPixels113c(10_000, 33)).toBe(80)
  })

  it('carries the TBL rate of the opened speech and scrolls from the start tick', async () => {
    const { resolveNpcDialogueTblText, parseNpcSpeechScrollRate113c, npcSpeechScrollPixels113c } =
      await import('../../src/common/units/npc-table.ts')
    const akara = getTownNpcDescriptorByHcIdx(148)!
    const raw = resolveNpcDialogueTblText('AkaraIntroGossip1', { lang: 'ENG', raw: true })!
    const rate = parseNpcSpeechScrollRate113c(raw)
    expect(/^\d+\n/.test(raw)).toBe(true)
    expect(rate).toBe(Number.parseInt(raw, 10))
    expect(rate).toBeGreaterThan(0)

    const wp = new WorldPanelsHud()
    wp.setLanguage('ENG')
    wp.openNpcMenu(akara, 400, 300, 1)
    wp.openNpcSpeech(akara, undefined, 'intro')
    expect(wp.npcSpeech?.scrollRate).toBe(rate)

    let nowMs = 5000
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
    try {
      const ctx = {
        save: () => {}, restore: () => {}, beginPath: () => {}, rect: () => {}, clip: () => {},
        fillRect: () => {}, strokeRect: () => {}, drawImage: () => {},
      } as unknown as CanvasRenderingContext2D
      const font = { measureText: (t: string) => t.length * 6, drawText: () => {} } as any
      const img = { complete: true, naturalWidth: 64, width: 64, height: 64 } as HTMLImageElement
      wp.drawNpcMenu(ctx, font, { boxPiecesImg: img }, 800, 600)
      expect(wp.npcSpeech?.scrollY).toBe(0)
      nowMs += 4000
      wp.drawNpcMenu(ctx, font, { boxPiecesImg: img }, 800, 600)
      const max = wp.npcSpeech!.maxScrollY!
      expect(wp.npcSpeech?.scrollY).toBe(Math.min(max, npcSpeechScrollPixels113c(4000, rate)))
      // Not accumulated per frame: a second draw at the same tick leaves the offset unchanged.
      wp.drawNpcMenu(ctx, font, { boxPiecesImg: img }, 800, 600)
      expect(wp.npcSpeech?.scrollY).toBe(Math.min(max, npcSpeechScrollPixels113c(4000, rate)))
    } finally {
      spy.mockRestore()
    }
  })
})

describe('C2a finding 45 - D2Client 0x6FB2C8F0 standalone object banner', () => {
  it('lifetime, size and position follow 0x6FB2C988..0x6FB2C9D9 / 0x6FB2BF60', async () => {
    const {
      standaloneBannerLifetimeMs113c,
      computeStandaloneBannerLayout113c,
      isStandaloneBannerDrawn113c,
    } = await import('../../src/common/chat/chat-113c.ts')
    // (wcslen + 0x19) * 0xC8
    expect(standaloneBannerLifetimeMs113c('abcde')).toBe((5 + 25) * 200)
    const measure = (s: string) => s.length * 6
    const layout = computeStandaloneBannerLayout113c('The Horadric Malus', measure)!
    expect(layout.lines.length).toBe(1)
    // w = widest + 0x14, h = lines * 0xF + 6
    expect(layout.width).toBe(18 * 6 + 20)
    expect(layout.height).toBe(15 + 6)
    // x = 0x140 - (w >> 1), y = 0x64 - (h >> 2)
    expect(layout.x).toBe(320 - (layout.width >> 1))
    expect(layout.y).toBe(100 - (layout.height >> 2))
    // wrapped at 180 px
    const long = computeStandaloneBannerLayout113c('aaaa bbbb cccc dddd eeee ffff gggg hhhh iiii jjjj', measure)!
    expect(long.lines.length).toBeGreaterThan(1)
    for (const l of long.lines) expect(l.width).toBeLessThanOrEqual(180)
    expect(computeStandaloneBannerLayout113c('', measure)).toBeNull()

    // 0x6FB2BAD0 gate
    expect(isStandaloneBannerDrawn113c(layout, 0, 800, 600)).toBe(true)
    expect(isStandaloneBannerDrawn113c(layout, 3, 800, 600)).toBe(false)
    // x = 256: left of 800/2 - 10 -> visible with the right panel open, hidden with the left panel open.
    expect(isStandaloneBannerDrawn113c(layout, 1, 800, 600)).toBe(true)
    expect(isStandaloneBannerDrawn113c(layout, 2, 800, 600)).toBe(false)
    expect(isStandaloneBannerDrawn113c({ x: 420, y: 90, height: 21 }, 2, 800, 600)).toBe(true)
    expect(isStandaloneBannerDrawn113c({ x: 420, y: 90, height: 21 }, 1, 800, 600)).toBe(false)
    expect(isStandaloneBannerDrawn113c({ x: 100, y: 580, height: 21 }, 0, 800, 600)).toBe(false)
  })

  it('the HUD draws the banner until its expiry and re-arms on a new raise', async () => {
    const { renderStandaloneObjectBanner } = await import('../../src/client/ui/hud-world-overlays.ts')
    const { standaloneBannerLifetimeMs113c } = await import('../../src/common/chat/chat-113c.ts')
    const drawn: string[] = []
    const hud = {
      standaloneObjectBanner: { seq: 1, text: 'The Horadric Malus' },
      standaloneObjectBannerShownSeq: 0,
      standaloneObjectBannerExpireAtMs: 0,
      font: {
        measureText: (s: string) => s.length * 6,
        drawText: (_c: unknown, t: string) => drawn.push(t),
      },
      viewportProfile: { width: 800, height: 600 },
      leftPanel: 'none',
      rightPanel: 'none',
      lang: 'ENG',
    } as any
    const ctx = { save: () => {}, restore: () => {}, fillRect: () => {}, fillStyle: '' } as any
    const life = standaloneBannerLifetimeMs113c('The Horadric Malus')
    renderStandaloneObjectBanner(hud, ctx, 1000)
    expect(drawn).toEqual(['The Horadric Malus'])
    expect(hud.standaloneObjectBannerExpireAtMs).toBe(1000 + life)
    renderStandaloneObjectBanner(hud, ctx, 1000 + life)
    expect(drawn.length).toBe(2)
    renderStandaloneObjectBanner(hud, ctx, 1000 + life + 1)
    expect(drawn.length).toBe(2)
    hud.standaloneObjectBanner = { seq: 2, text: 'The Horadric Malus' }
    renderStandaloneObjectBanner(hud, ctx, 1000 + life + 1)
    expect(drawn.length).toBe(3)
    hud.leftPanel = 'char'
    hud.rightPanel = 'inv'
    renderStandaloneObjectBanner(hud, ctx, 1000 + life + 2)
    expect(drawn.length).toBe(3)
  })
})

describe('C2a finding 47 - D2Client 0x6FACDA90 quest selection for an act tab', () => {
  it('clears all five highlights on reset even when the act itself has none (0x6FACDC84..0x6FACDCA7)', async () => {
    const { QuestLogState } = await import('../../src/client/world/quest-log-state.ts')
    const q = new QuestLogState()
    q.highlights[2] = 4
    expect(q.selectForActTab(0, true, () => 1)).toBe(1)
    expect(Array.from(q.highlights)).toEqual([-1, -1, -1, -1, -1])
    q.highlights[2] = 4
    expect(q.selectForActTab(0, false, () => 1)).toBe(1)
    expect(q.highlights[2]).toBe(4)
    // highlight path still selects and clears (0x6FACDB3E..0x6FACDB78)
    expect(q.selectForActTab(2, true)).toBe(4)
    expect(Array.from(q.highlights)).toEqual([-1, -1, -1, -1, -1])
  })

  it('prefers the slot remembered for the act over the first active quest (0x6FACDC6C..0x6FACDC7F)', async () => {
    const { QuestLogState } = await import('../../src/client/world/quest-log-state.ts')
    const q = new QuestLogState()
    expect(Array.from(q.rememberedSelection)).toEqual([-1, -1, -1, -1, -1])
    expect(q.selectActTab(1, () => 0)).toBe(0)
    q.rememberSelection(1, 3)
    expect(q.selectActTab(0, () => 2)).toBe(2)
    expect(q.selectActTab(1, () => 0)).toBe(3)
    // a highlight still wins over the remembered slot
    q.highlights[1] = 5
    expect(q.selectActTab(1, () => 0)).toBe(5)
    q.reset()
    expect(Array.from(q.rememberedSelection)).toEqual([-1, -1, -1, -1, -1])
  })

  it('returns -1 for act index 4 in a non-expansion game without touching highlights (0x6FACDAAC..0x6FACDAC7)', async () => {
    const { QuestLogState } = await import('../../src/client/world/quest-log-state.ts')
    const q = new QuestLogState()
    q.expansion = false
    q.highlights[4] = 2
    q.highlights[0] = 1
    expect(q.selectForActTab(4, true, () => 3)).toBe(-1)
    expect(q.highlights[4]).toBe(2)
    expect(q.highlights[0]).toBe(1)
    q.expansion = true
    expect(q.selectForActTab(4, true, () => 3)).toBe(2)
  })
})

describe('Batch A: Objects.txt metadata, Quest Log (#47–#50), Automap (#51–#54), Skill Tree (#55–#57), HUD (#58, #60–#62, #64)', () => {
  it('Objects.txt 1.13c exports SubClass (+0x167) and NameOffset (+0x168) (#64)', async () => {
    const { OBJECTS_TXT_113C } = await import('../../src/common/world/objects-txt-113c.ts')
    // Class 119 = Act 1 Rogue Encampment Waypoint (SubClass 0x40 = waypoint)
    expect(((OBJECTS_TXT_113C[119]?.subClass ?? 0) & 0x40) !== 0).toBe(true)
    expect(typeof OBJECTS_TXT_113C[267]?.nameOffset).toBe('number')
    expect(OBJECTS_TXT_113C.length).toBe(573)
  })

  it('Quest Log act-tab hit-test & unlock records match 0x6FACCA60 / 0x6FACF0D0 (#48, #50)', async () => {
    const {
      hitTestQuestActTab113c,
      isQuestActTabUnlocked113c,
      clampQuestActTab113c,
      QUEST_ACT_TAB_UNLOCK_FIDX_113C,
    } = await import('../../src/client/world/quest-log-state.ts')
    expect(Array.from(QUEST_ACT_TAB_UNLOCK_FIDX_113C)).toEqual([null, 7, 15, 23, 26])
    // Expansion: stride 64 (0..64 -> tab 0, 65..128 -> tab 1, ..., 257..319 -> tab 4), relY 0..27
    expect(hitTestQuestActTab113c(0, 0, true)).toBe(0)
    expect(hitTestQuestActTab113c(64, 27, true)).toBe(0)
    expect(hitTestQuestActTab113c(65, 27, true)).toBe(1)
    expect(hitTestQuestActTab113c(319, 10, true)).toBe(4)
    expect(hitTestQuestActTab113c(320, 10, true)).toBe(-1)
    expect(hitTestQuestActTab113c(10, 28, true)).toBe(-1)
    // Classic: stride 80 (0..80 -> tab 0, 81..160 -> tab 1, ..., max 4 tabs)
    expect(hitTestQuestActTab113c(80, 0, false)).toBe(0)
    expect(hitTestQuestActTab113c(81, 0, false)).toBe(1)
    expect(hitTestQuestActTab113c(319, 0, false)).toBe(3)
    const flags = new Uint16Array(41)
    expect(isQuestActTabUnlocked113c(0, flags, true)).toBe(true)
    expect(isQuestActTabUnlocked113c(1, flags, true)).toBe(false)
    flags[7] = 1
    expect(isQuestActTabUnlocked113c(1, flags, true)).toBe(true)
    expect(clampQuestActTab113c(4, flags, true)).toBe(1)
    flags[15] = 1
    flags[23] = 1
    flags[26] = 1
    expect(isQuestActTabUnlocked113c(4, flags, false)).toBe(false)
    expect(clampQuestActTab113c(4, flags, false)).toBe(3)
    expect(clampQuestActTab113c(4, flags, true)).toBe(4)
  })

  it('Automap mini viewport top-right (0x6FB0FA40) and top-left portraitState gating (#51)', async () => {
    const { computeAutomapViewport } = await import('../../src/client/ui/minimap.ts')
    const tr = computeAutomapViewport(800, 600, true, false, false, 0, 0, 0, 0)
    expect({ x: tr.x, y: tr.y, w: tr.width, h: tr.height, clipLeft: tr.clipLeft }).toEqual({
      x: 533,
      y: 78,
      w: 266,
      h: 200,
      clipLeft: 525,
    })
    const tlPortrait = computeAutomapViewport(800, 600, true, false, false, 0, 0, 1, 0)
    expect({ x: tlPortrait.x, y: tlPortrait.y }).toEqual({ x: 0, y: 96 })
    const tlNoPortrait = computeAutomapViewport(800, 600, true, false, false, 0, 0, 1, 2)
    expect({ x: tlNoPortrait.x, y: tlNoPortrait.y }).toEqual({ x: 0, y: 0 })
    const full = computeAutomapViewport(800, 600, false)
    expect({ clipLeft: full.clipLeft, clipTop: full.clipTop }).toEqual({ clipLeft: -16, clipTop: -16 })
  })

  it('Automap monster classification skips UNITFLAG_21 and colors non-party summons/decoys (#52, #53)', async () => {
    const { classifyAutomapMonsterMarker } = await import('../../src/client/scene/world-renderer.ts')
    const base = {
      classId: 271,
      worldX: 0,
      worldY: 0,
      mode: 1,
      lifePct: 128,
      isCorpse: false,
      flags: 0x200000,
      ownerType: 'player' as const,
      ownerId: 10,
      name: 'Merc',
    }
    expect(classifyAutomapMonsterMarker(base, false, true, 10)).toBeNull()
    // D2Client.dll 0x6FB1161D..0x6FB11653: transformed summon coloring requires state 0x25 (37).
    const decoy = { ...base, classId: 356, flags: 0, ownerId: 20, states: new Set([0x25]) }
    const marker = classifyAutomapMonsterMarker(decoy, false, true, 10, new Set([10]), new Map([[20, 'Rival']]))
    expect(marker?.kind).toBe('nonPartyPlayer')
    expect(marker?.name).toBe('Rival')
  })

  it('Skill tree icon states, socket fonts, remaining-points color & ACT1/pal.pl2 shifts (#55–#57)', async () => {
    const { SkillTreePanel, remapSkillIconPixelToTextShift } = await import('../../src/client/ui/skill-tree-panel.ts')
    // Non-zero shift tables 1 (red), 3 (blue), 4 (gold), 5 (gray) produce distinct tints for bright white
    const r = remapSkillIconPixelToTextShift(1, 244, 244, 244)
    const b = remapSkillIconPixelToTextShift(3, 244, 244, 244)
    const g = remapSkillIconPixelToTextShift(4, 244, 244, 244)
    expect(r[0]).toBeGreaterThan(r[1])
    expect(b[2]).toBeGreaterThan(b[0])
    expect(g[0]).toBeGreaterThan(g[2])
    // font16 for <= 9, fontformal10 with xShift -4 for > 9; negative bonus -> red
    expect(SkillTreePanel.formatSkillSocketLabel(9, 0)).toEqual({ text: '9', font: 'font16', color: 'white', xShift: 0 })
    expect(SkillTreePanel.formatSkillSocketLabel(10, 0)).toEqual({ text: '10', font: 'fontformal10', color: 'white', xShift: -4 })
    expect(SkillTreePanel.formatSkillSocketLabel(5, -2)).toEqual({ text: '3', font: 'font16', color: 'red', xShift: 0 })
    // 0-hard-point staffmod undims at unspent == 0 with shade 3
    const p = new SkillTreePanel('sor')
    p.characterLevel = 1
    p.unspentSkillPoints = 0
    p.bonusLevels.set(36, 2)
    expect(p.resolveSkillIconState113c(36)).toEqual({ btnState: 0, shade: 3 })
  })

  it('Belt cursor preview tint & draw constants match 0x6FAD8DC0 (#60)', async () => {
    const {
      resolveBeltCursorPreviewTint113c,
      BELT_TINT_RED_113C,
      BELT_TINT_GREEN_113C,
      BELT_TINT_YELLOW_113C,
    } = await import('../../src/client/ui/belt.ts')
    expect(BELT_TINT_RED_113C).toBe('rgba(128, 0, 0, 0.25)')
    expect(BELT_TINT_GREEN_113C).toBe('rgba(0, 128, 0, 0.25)')
    expect(BELT_TINT_YELLOW_113C).toBe('rgba(128, 128, 0, 0.25)')
    // B-B1: real UiInventoryItem shapes WITHOUT explicit `beltable: true` (must pass object, not string code).
    expect(resolveBeltCursorPreviewTint113c({ code: 'hp1' }, null)).toBe('green')
    expect(resolveBeltCursorPreviewTint113c({ code: 'tsc' }, null)).toBe('green')
    expect(resolveBeltCursorPreviewTint113c({ code: 'isc' }, null)).toBe('green')
    expect(resolveBeltCursorPreviewTint113c({ code: 'hp1' }, { code: 'mp1' } as never)).toBe('yellow')
    expect(resolveBeltCursorPreviewTint113c({ code: 'swd' }, null)).toBe('red')
    expect(resolveBeltCursorPreviewTint113c({ code: 'hp1', beltable: false }, null)).toBe('red')
  })
})

describe('Batch B: Party-screen hostile toggle, local party leave, relation bits, tooltips & pressed state (#24–#27)', () => {
  async function setupPartyWorld(selfLevel: number, targetLevel: number, areaId: number, partyId = 0xffff) {
    const world = new ClientWorld()
    const sent: any[] = []
    const model = new HudModel({ world, onCommand: (cmd: any) => sent.push(cmd) })
    world.apply({ type: 'LoadAct', act: 0, mapId: 1, areaId, townLevelId: 1 } as any)
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Me', x: 5000, y: 5000 },
    })
    world.apply({ type: 'Party', kind: 'roster', unitId: 1, charName: 'Me', charClass: 1, charLevel: selfLevel, partyId, areaId } as any)
    world.apply({ type: 'Party', kind: 'roster', unitId: 2, charName: 'Foe', charClass: 3, charLevel: targetLevel, partyId, areaId } as any)
    sent.length = 0
    return { world, model, sent }
  }

  it('guards self-targeting across buttons 1..4 without flipping bits or emitting C2S 0x5D', async () => {
    const { world, model, sent } = await setupPartyWorld(20, 20, 1)
    for (const btn of [1, 2, 3, 4]) {
      expect(model.setHostile(1, true, btn)).toBe(false)
    }
    expect(world.getPlayerRelationFlags(1, 1)).toBe(0)
    expect(sent).toEqual([])
  })

  it('declaring hostile on a same-party teammate leaves party locally with no extra C2S 0x5E (0x6FB4E5C7 -> 0x6FB4E120)', async () => {
    const { world, model, sent } = await setupPartyWorld(20, 20, 1, 7)
    expect(model.setHostile(2, true, 4)).toBe(true)
    expect(world.party.get(1)?.partyId).toBe(0xffff)
    expect(world.party.get(1)?.partyState).toBe(1)
    expect(sent).toEqual([{ type: 'Hostile', targetPlayerId: 2, hostile: true, button: 4 }])
  })

  it('loot (1), mute (2), squelch (3) toggle local relation bits 0x01/0x02/0x04 and mirror onto roster (0x6FB4DFD0/DF30/DE90)', async () => {
    const { world, model, sent } = await setupPartyWorld(20, 20, 1)
    // D2Client.dll 0x6FB273D9: loot (button 1) is gated on Hardcore ([pGameInfo+0x1EB] & 4).
    world.hardcore = true
    expect(model.setHostile(2, true, 1)).toBe(true)
    expect(world.testPlayerRelationBit(1, 2, 0x01)).toBe(true)
    expect(world.party.get(2)?.lootPermit).toBe(true)
    expect(model.setHostile(2, true, 2)).toBe(true)
    expect(world.testPlayerRelationBit(1, 2, 0x02)).toBe(true)
    expect(world.party.get(2)?.muted).toBe(true)
    expect(model.setHostile(2, true, 3)).toBe(true)
    expect(world.testPlayerRelationBit(1, 2, 0x04)).toBe(true)
    expect(world.party.get(2)?.squelched).toBe(true)
    // Toggling off clears the local bit even if caller passes true
    expect(model.setHostile(2, true, 2)).toBe(true)
    expect(world.testPlayerRelationBit(1, 2, 0x02)).toBe(false)
    expect(world.party.get(2)?.muted).toBe(false)
    expect(sent.map((c) => [c.button, c.hostile])).toEqual([[1, true], [2, true], [3, true], [2, false]])
  })

  it('hostile hover tooltips match 0x6FB26D3F..0x6FB26F3A and pressedPartyButton latches & clears on release (#24, #27)', async () => {
    const { WorldPanelsHud } = await import('../../src/client/ui/world-panels.ts')
    const { PARTY_SCREEN_LAYOUT } = await import('../../src/client/ui/panels/party-trade-panel.ts')
    const wp = new WorldPanelsHud()
    wp.setLanguage('ENG')
    const member = { unitId: 2, name: 'Foe', charClass: 3, level: 20, partyId: 0xffff, hostile: false }
    const ctrl = { kind: 'hostile' as const, rowIndex: 0, member, centerX: 100, anchorY: 110 }
    wp.partySelfLevel = 8
    wp.isInTown = true
    expect(wp.resolvePartyHoverTooltipLines(ctrl)).toHaveLength(2) // string#4122, #4123
    wp.partySelfLevel = 20
    wp.isInTown = false
    const outOfTown = wp.resolvePartyHoverTooltipLines(ctrl)
    expect(outOfTown).toHaveLength(1) // string#4121
    wp.isInTown = true
    const peaceful = wp.resolvePartyHoverTooltipLines(ctrl)
    expect(peaceful).toHaveLength(2) // string#4106, #4107
    member.hostile = true
    const hostile = wp.resolvePartyHoverTooltipLines(ctrl)
    expect(hostile).toHaveLength(2) // string#4108, #4109
    expect(hostile).not.toEqual(peaceful)

    wp.partyMembers = [member]
    wp.activePanel = 'party'
    wp.handleLeftDockClick('party', 80 + PARTY_SCREEN_LAYOUT.row.hostileRelX + 5, 60 + PARTY_SCREEN_LAYOUT.row.firstRelY - 5, {
      onClose: () => {},
      onSetHostile: () => {},
    } as never)
    expect(wp.pressedPartyButton).toEqual({ kind: 'hostile', rowIndex: 0 })
    wp.releaseCloseButton(0, 0, 0, 0)
    expect(wp.pressedPartyButton).toBeNull()
  })
})

describe('C2a Batch C: partial findings closure (#3,#4,#7,#11,#12,#15,#22,#23,#29,#32,#38,#42,#63,#65)', () => {
  it('#3/#4/#7: Lightning Bolt mastery/lightning-only adds, SrcDam-before-skillPhys256, and damblue/damred color precedence', async () => {
    const { computeCombatStats } = await import('../../src/client/ui-model/combat-stats.ts')
    const baseSkill = {
      id: 0,
      level: 1,
      weapSel: 0,
      kick: false,
      srcDam: 128,
      itypeA1: '',
      itypeA1IsThrown: false,
      range: 'h2h' as const,
      toHitPercent: 0,
      damagePercent: 0,
      skillPhysical256: { min: 0, max: 0 },
      spellDamage: null,
    }
    const makeArm = (code: string, throwable: boolean, minDam: number, maxDam: number) => ({
      weapon: {
        code,
        minDam,
        maxDam,
        twoHandMinDam: 0,
        twoHandMaxDam: 0,
        minMisDam: throwable ? minDam : 0,
        maxMisDam: throwable ? maxDam : 0,
        strBonus: 0,
        dexBonus: 0,
        twoHanded: false,
        oneOrTwoHanded: false,
        throwable,
        weaponClass: throwable ? '1ht' : '1hs',
      },
      component: 5,
      ethereal: false,
      canBeEquipped: true,
      isType: (t: string) =>
        t === 'weap' || (throwable ? t === 'thro' || t === 'jave' : t === 'mele' || t === 'swor'),
      localRaw: () => 0,
    })
    const makeInput = (
      statsPairs: [number, number][],
      colorFlags: string[],
      leftSkillOverrides: Record<string, unknown>,
      rightArm: ReturnType<typeof makeArm>,
      extra: Record<string, unknown> = {},
    ) => {
      const stats = new Map<number, number>(statsPairs)
      const flags = new Set<string>(colorFlags)
      return {
        charClass: 'ama' as const,
        clvl: 30,
        toHitFactor: 0,
        strength: 0,
        dexterity: 0,
        dexterityWithoutStates: 0,
        lists: [{ kind: 'item' as const, get: (id: number) => stats.get(id) ?? 0 }],
        rightArm,
        leftArm: null,
        primaryArm: 'right' as const,
        boots: null,
        masteries: [],
        isDamageRelated: () => false,
        hasStateColorFlag: (f: string) => flags.has(f),
        leftSkill: { ...baseSkill, ...leftSkillOverrides },
        rightSkill: baseSkill,
        ...extra,
      }
    }
    // #3 (0x6FAE08C0): Lightning Bolt multiplies Throwing Mastery (stat 346/345) AFTER base ED (50% then 100% -> 3x, not 2.5x),
    // adds ONLY lightning gear (50/51), excludes fire gear (48/49), scales by srcDam/128, and color stays yellow even with damred.
    const lb = computeCombatStats(makeInput(
      [[48, 50], [49, 50], [50, 10], [51, 20]],
      ['damred'],
      { id: 20, range: 'rng', itypeA1: 'thro', itypeA1IsThrown: true, srcDam: 96, damagePercent: 50, skillElemType: 'ltng', skillElemMin: 1, skillElemMax: 40 },
      makeArm('jav', true, 100, 102),
      { masteries: [{ statId: 345, itemType: 'thro', value: 100 }, { statId: 346, itemType: 'thro', value: 100 }] },
    ) as never)
    expect(lb.left.damage.lightMin).toBe(233)
    expect(lb.left.damage.lightMax).toBe(284)
    expect(lb.left.damage.fireMin).toBe(0)
    expect(lb.left.damageColor).toBe('yellow')

    // #7 (0x6FAE4C00): SrcDam (64/128 = 50%) scales weapon phys (100 -> 50) BEFORE adding skillPhysical256 (+20 -> 70)
    const sd = computeCombatStats(makeInput(
      [[57, 256], [58, 256], [59, 25]],
      ['damblue'],
      { id: 24, srcDam: 64, skillPhysical256: { min: 20 * 256, max: 20 * 256 } },
      makeArm('ssd', false, 100, 100),
    ) as never)
    expect(sd.left.damage.physMin).toBe(70)
    expect(sd.left.damage.physMax).toBe(70)
    // 0x6FAE11F1: damblue overrides green poison; 0x6FAE1202: damred overrides damblue
    expect(sd.left.damageColor).toBe('blue')
    const sdGreen = computeCombatStats(makeInput(
      [[57, 256], [58, 256], [59, 25]],
      [],
      { id: 24 },
      makeArm('ssd', false, 100, 100),
    ) as never)
    expect(sdGreen.left.damageColor).toBe('green')
    const sdRed = computeCombatStats(makeInput(
      [[57, 256], [58, 256], [59, 25]],
      ['damblue', 'damred'],
      { id: 24 },
      makeArm('ssd', false, 100, 100),
    ) as never)
    expect(sdRed.left.damageColor).toBe('red')

    // #4 (0x6FAE0B40): dual-wield skill (#260 Dragon Claw) scales weapon phys by srcDam/128 before
    // adding skillPhysical256, and seeds color from skillElemType when bAddSkillElem = 1.
    const claw = makeArm('ktr', false, 100, 100)
    claw.isType = (t: string) => t === 'weap' || t === 'mele' || t === 'h2h'
    claw.weapon.weaponClass = 'ht1'
    const dwFire = computeCombatStats(makeInput(
      [],
      [],
      { id: 260, srcDam: 64, weapSel: 3, skillElemType: 'fire', skillElemMin: 15, skillElemMax: 25, skillPhysical256: { min: 10 * 256, max: 10 * 256 } },
      claw,
      { charClass: 'ass', leftArm: { ...claw, component: 6 }, isDamageRelated: (s: number) => s === 21 || s === 22 },
    ) as never)
    expect(dwFire.left.damage.physMin).toBe(60)
    expect(dwFire.left.secondaryDamage?.physMin).toBe(60)
    expect(dwFire.left.damageColor).toBe('red')
  })

  it('#11: SkillHotkeysHud draws gold (textRgb[4]) for aura tint 4 and red (textRgb[1]) for unusable tint 1 (0x6FAEDA60 / 0x6FDA23CF)', async () => {
    const { SkillHotkeysHud } = await import('../../src/client/ui/hotkeys.ts')
    const hud = new SkillHotkeysHud()
    hud.inTown = true
    hud.rightSkillId = 98 // Might (aura, code 6 -> tint 4)
    expect(hud.getSkillIconTint113c(98)).toBe(4)
    const fills: string[] = []
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      fillRect(this: { fillStyle: string }) { fills.push(this.fillStyle) },
      strokeRect() {},
      drawImage() {},
    } as unknown as CanvasRenderingContext2D
    const font = { measureText: () => 10, drawText() {} } as never
    ;(hud as unknown as { drawSkillButton: (...a: unknown[]) => void }).drawSkillButton(ctx, 0, 0, 'right', 98, null, font)
    expect(fills).toContain('rgba(199, 179, 119, 0.5)')
    fills.length = 0
    ;(hud as unknown as { drawSkillButton: (...a: unknown[]) => void }).drawSkillButton(ctx, 0, 0, 'right', 36, null, font) // Fire Bolt in town -> 1
    expect(fills).toContain('rgba(255, 77, 77, 0.5)')
  })

  it('#12: character sheet hover monster tracker defaults to 0x13 (Fallen), checks isAtt/inert, and scales via MonStats/MonLvl (0x6FB01A2A / 0x6FB6C520)', async () => {
    const {
      CharacterSheetPanel,
      DEFAULT_LAST_MONSTER_CLASS_ID_113C,
      computeMonsterHoverCombatStats113c,
      shouldTrackDefenseMonster113c,
      shouldTrackHoveredMonster113c,
    } = await import('../../src/client/ui/character-sheet.ts')
    expect(DEFAULT_LAST_MONSTER_CLASS_ID_113C).toBe(19)
    expect(shouldTrackHoveredMonster113c(19)).toBe(true) // fallen1
    expect(shouldTrackHoveredMonster113c(148)).toBe(false) // Akara NPC
    expect(shouldTrackDefenseMonster113c(19)).toBe(true)
    const expNm = computeMonsterHoverCombatStats113c(19, 1, { expansion: true })!
    const classicNm = computeMonsterHoverCombatStats113c(19, 1, { expansion: false })!
    expect(expNm.attackRating).toBeGreaterThan(0)
    expect(classicNm.attackRating).toBe(Math.trunc((expNm.attackRating * 10) / 15))

    const sheet = new CharacterSheetPanel()
    sheet.lang = 'ENG'
    sheet.attrs.level = 1
    sheet.attrs.defense = 10
    sheet.hoveredElement = 'defense'
    const lines = sheet.formatVanillaHoverTooltipLines().join(' ')
    expect(lines).toContain('Fallen')
    expect(lines).not.toContain('level 1 monster')
  })

  it('#15: decodeTbl defaults to UTF-8 (D2Lang.dll 0x6FC0A130)', async () => {
    const { decodeTbl } = await import('../../src/common/formats/tbl.ts')
    const { encodeTbl } = await import('../../src/baker/io/tbl-writer.ts')
    const raw = encodeTbl([{ key: 'k', value: 'Café 測試' }])
    expect(decodeTbl(raw).dict.get('k')).toBe('Café 測試')
  })

  it('#22: TradeOk (0x04) sets tradeState = 7 and ignores clicks while acceptDisabled or already 7 (0x6FB09600)', async () => {
    const { clickButtonImpl } = await import('../../src/client/ui-model/hud-command-actions.ts')
    const world = new ClientWorld()
    const trade = world.trade as { active: boolean; panelOpen: boolean; tradeState: number; acceptDisabled: boolean }
    trade.active = true
    trade.panelOpen = true
    trade.tradeState = 3
    const sent: ClientCommand[] = []
    const model = new HudModel({ world, onCommand: (c) => sent.push(c) })
    trade.acceptDisabled = true
    clickButtonImpl(model, 0x04, 0)
    expect(sent).toHaveLength(0)
    expect(world.trade.tradeState).toBe(3)
    trade.acceptDisabled = false
    clickButtonImpl(model, 0x04, 100)
    expect(world.trade.tradeState).toBe(7)
    expect(sent).toHaveLength(1)
    clickButtonImpl(model, 0x04, 100)
    expect(sent).toHaveLength(1)
  })

  it('#23: merc portrait cursor-item click checks identified/broken (0x56), potion (0x54), and hireling equip (0x55) (0x6FB0BCD0)', async () => {
    const { canFeedOrEquipCursorItemOnMerc113c } = await import('../../src/client/ui/hud-input-router.ts')
    expect(canFeedOrEquipCursorItemOnMerc113c({ id: '1', code: 'qui', identified: false } as never, 338)).toEqual({
      allowed: false, reason: 'unidentified_or_broken', speechId: 0x56,
    })
    expect(canFeedOrEquipCursorItemOnMerc113c({ id: '2', code: 'qui', identified: true, rawFlags: 0x100 } as never, 338)).toEqual({
      allowed: false, reason: 'unidentified_or_broken', speechId: 0x56,
    })
    expect(canFeedOrEquipCursorItemOnMerc113c({ id: '3', code: 'hp1', identified: true } as never, 338)).toEqual({
      allowed: true, action: 'potion', speechId: 0x54,
    })
    expect(canFeedOrEquipCursorItemOnMerc113c({ id: '4', code: 'sbw', identified: true } as never, 338)).toEqual({
      allowed: false, reason: 'cannot_equip', speechId: 0x55,
    })
    expect(canFeedOrEquipCursorItemOnMerc113c({ id: '5', code: 'sbw', identified: true } as never, 271)).toEqual({
      allowed: true, action: 'equip',
    })
  })

  it('#29: grid item tint flags (0x04, 0x4100, state2, uninterruptable, quest 0x6FB3C370), Classic 6x4 stash, cube yellow & stale cell', async () => {
    const { getStashGridOrigin113c } = await import('../../src/client/ui/panels/panel-layout-constants.ts')
    expect(getStashGridOrigin113c(false)).toMatchObject({ cols: 6, rows: 4, y: 203 })
    expect(getStashGridOrigin113c(true)).toMatchObject({ cols: 6, rows: 8 })
    const p = { level: 99, str: 500, dex: 500 } as never
    expect(resolveGridItemTintIndex113c({ id: '1', code: 'cap', identified: true, rawFlags: 0x04 } as never, p)).toBe(0)
    expect(resolveGridItemTintIndex113c({ id: '2', code: 'cap', identified: true, rawFlags: 0x4000 } as never, p)).toBe(0)
    expect(resolveGridItemTintIndex113c({ id: '3', code: 'cap', identified: true } as never, p, { itemState2: true })).toBe(0)
    expect(resolveGridItemTintIndex113c({ id: '4', code: 'cap', identified: true } as never, p, { uninterruptableState: true })).toBe(0)
    const q = new Uint16Array(42)
    expect(resolveGridItemTintIndex113c({ id: '5', code: 'ass', identified: true } as never, p, { questFlags: q })).toBe(0)
    q[9] = 1 << 5
    expect(resolveGridItemTintIndex113c({ id: '5', code: 'ass', identified: true } as never, p, { questFlags: q })).toBe(2)
    expect(resolveGridItemTintIndex113c({ id: '6', code: 'tr2', identified: true } as never, p, { questFlags: q })).toBe(0)
    q[37] = 1 << 8
    expect(resolveGridItemTintIndex113c({ id: '6', code: 'tr2', identified: true } as never, p, { questFlags: q })).toBe(2)
    q[37] = (1 << 8) | (1 << 7)
    expect(resolveGridItemTintIndex113c({ id: '6', code: 'tr2', identified: true } as never, p, { questFlags: q })).toBe(0)
    const cubeOverlap = {
      inBounds: true, col: 0, row: 0,
      overlaps: [{ col: 0, row: 0, item: { id: 'c', code: 'box', invWidth: 2, invHeight: 2 } as never }],
    }
    expect(resolveCursorFootprintPreview113c(cubeOverlap as never, { invWidth: 1, invHeight: 1 }, null, { swapRejected: true })?.tint).toBe(3)
    const oob = { inBounds: false, col: 9, row: 3, overlaps: [] }
    const prev = { inBounds: true, col: 8, row: 2, overlaps: [] }
    expect(resolveCursorFootprintPreview113c(oob as never, { invWidth: 2, invHeight: 2 }, prev as never)).toEqual({ tint: 1, col: 8, row: 2, w: 2, h: 2 })
  })

  it('#32: openArtisanWindowImpl closes NPC menu first (0x6FAFBD4D), keeps npcSpeech, and auto-cancels when blocked (0x6FB501B5)', async () => {
    const { openArtisanWindowImpl } = await import('../../src/client/ui-model/hud-command-actions.ts')
    const world = new ClientWorld()
    world.selfId = 7
    const sent: ClientCommand[] = []
    const hud = new HudManager()
    const model = new HudModel({ world, hudManager: hud, onCommand: (c) => sent.push(c) })
    ;(hud.worldPanels as { npcSpeech: unknown }).npcSpeech = { text: 'talking' }
    openArtisanWindowImpl(model, 'imbue', 55)
    expect(hud.leftPanel).toBe('none')
    expect((hud.worldPanels as { npcSpeech: unknown }).npcSpeech).not.toBeNull()
    expect(sent).toEqual([{ type: 'NpcCancel', target: { unitType: 1, id: 55 }, npcId: 55 }])
    sent.length = 0
    ;(hud.worldPanels as { npcSpeech: unknown }).npcSpeech = null
    ;(hud.worldPanels as { npcMenu: unknown }).npcMenu = { npcId: 55 }
    openArtisanWindowImpl(model, 'orifice', 99)
    expect(hud.leftPanel).toBe('none')
    expect(sent[0]).toMatchObject({ type: 'StaffInOrifice', orificeObjectId: 99, staffItemId: 0, state: 2 })
  })

  it('#38: Kashya Hire ignores hasMerc/hasDeadMercenary (0x6FAFA635), NPC menu refuses during speech (0x6FAFA6DE) and consumes welcome-back (0x6FAFA802)', async () => {
    const kashya = getTownNpcDescriptorByHcIdx(150)!
    const akara = getTownNpcDescriptorByHcIdx(148)!
    const q = new Uint16Array(42)
    expect(buildNpcMenuOptions(kashya, { questFlags: q, playerLevel: 3, hasMerc: true, hasDeadMercenary: true }).map((o) => o.id)).not.toContain('hire')
    expect(buildNpcMenuOptions(kashya, { questFlags: q, playerLevel: 8 }).map((o) => o.id)).toContain('hire')

    // Speech refusal (0x6FAFA6DE -> 0x6FAFA7B2): across 2 consecutive syncs while npcSpeech is active,
    // emits NpcCancel once, emits NO auto-intro QuestMessage, and never opens npcMenu.
    const w = new ClientWorld()
    const h = new HudManager()
    const sent: any[] = []
    const m = new HudModel({ world: w, hudManager: h, onCommand: (c: any) => sent.push(c) })
    w.apply({ type: 'LoadAct', act: 0, mapId: 1, areaId: 1, townLevelId: 1 } as any)
    w.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 1, classId: 1, name: 'H', x: 100, y: 100 } } as any)
    w.apply({ type: 'UnitAssign', unit: { unitType: 'monster', id: 10, classId: 148, name: 'Akara', x: 102, y: 100, isNpc: true } } as any)
    m.syncFromWorld()
    sent.length = 0
    ;(h.worldPanels as any).npcSpeech = { text: 'already talking' }
    ;(w as any)._npcInteraction = { ...w.npcInteraction, active: true, npcId: 10, npcClassId: 148, window: 'none', activeWindow: 'none' }
    m.syncFromWorld()
    expect(sent.map((c) => c.type)).toEqual(['NpcCancel'])
    expect(h.worldPanels.npcMenu).toBeNull()
    sent.length = 0
    // Even if npcInteraction were still populated on a 2nd sync while still talking, npcMenu stays closed.
    ;(w as any)._npcInteraction = { ...w.npcInteraction, active: true, npcId: 10, npcClassId: 148, window: 'none', activeWindow: 'none' }
    m.syncFromWorld()
    expect(sent).toEqual([])
    expect(h.worldPanels.npcMenu).toBeNull()

    // S2C 0x91 (0x6FAF5E10) populates _npcWelcomeBackFlags; leaving town does not.
    w.onPlayerRoomChanged0x6FACBE90(1)
    w.onPlayerRoomChanged0x6FACBE90(2)
    expect(w._npcWelcomeBackFlags.has(148)).toBe(false)
    w.onPlayerRoomChanged0x6FACBE90(1)
    w.apply({ type: 'Npc', kind: 'setTalk', act: 0, npcFlags: [148, 0xffff] } as any)
    expect(w._npcWelcomeBackFlags.has(148)).toBe(true)

    // Opening Akara consumes _npcWelcomeBackFlags (+0x12) and sends 3-byte C2S 0x4D PlayNpcMessage once.
    ;(h.worldPanels as any).npcSpeech = null
    ;(w as any)._npcInteraction = { ...w.npcInteraction, npcId: null, window: 'none', activeWindow: 'none' }
    m.syncFromWorld()
    sent.length = 0
    ;(w as any)._npcInteraction = { ...w.npcInteraction, active: true, npcId: 10, npcClassId: 148, window: 'none', activeWindow: 'none' }
    m.syncFromWorld()
    expect(w._npcWelcomeBackFlags.has(148)).toBe(false)
    expect(sent).toContainEqual({ type: 'PlayNpcMessage', classId: 148 })

    // openNpcMenuImpl preserves hasMerc and respecAvailable (`B-I3`).
    const { openNpcMenuImpl } = await import('../../src/client/ui/panels/npc-dialog-menu.ts')
    openNpcMenuImpl.call(h.worldPanels, akara, 400, 300, 10, {
      hasMerc: true,
      respecAvailable: true,
      expansion: true,
    })
    expect((h.worldPanels.npcMenu as any)?.options?.some((o: any) => o.id === 'respec')).toBe(true)
  })

  it('#42: chat parser gates @ and / in SP (gameType=0), /players in BN (gameType=3), splits /fps vs /framerate, and handles bare soundchaosdebug', () => {
    expect(parseInGameChatInput('@Alice hi', null, 0)).toEqual({ kind: 'say', text: '@Alice hi' })
    expect(parseInGameChatInput('/w Alice hi', null, 0)).toEqual({ kind: 'say', text: '/w Alice hi' })
    expect(parseInGameChatInput('/players 5', null, 0)).toEqual({ kind: 'local_players', count: 5, valid: true })
    expect(parseInGameChatInput('/players 5', null, 3)).toEqual({ kind: 'bncs_command', command: '/players 5' })
    expect(parseInGameChatInput('/fps')).toEqual({ kind: 'local_fps', mode: 'compact' })
    expect(parseInGameChatInput('/framerate')).toEqual({ kind: 'local_fps', mode: 'full' })
    expect(parseInGameChatInput('soundchaosdebug')).toEqual({ kind: 'local_soundchaosdebug' })
  })

  it('#63: 13-id gold boss list, Demon-before-Undead, and corpse hover bar (0x6FB70850 / 0x6FACFDD0)', async () => {
    const { GOLD_BOSS_HCIDX_113C, buildMonsterHoverSubtext, computeMonsterLifebarLayout, resolveMonsterTitleAndColor } =
      await import('../../src/client/ui/panels/escape-monster-tooltip.ts')
    expect([...GOLD_BOSS_HCIDX_113C].sort((a, b) => a - b)).toEqual([211, 229, 242, 243, 333, 544, 570, 704, 705, 706, 707, 708, 709])
    expect(resolveMonsterTitleAndColor({ name: 'Duriel', hcIdx: 211, hp: 100, maxHp: 100, rank: 'normal' }, 'en').titleColor).toBe('gold')
    expect(buildMonsterHoverSubtext({ name: 'Hybrid', hp: 10, maxHp: 10, isDemon: true, isUndead: true }, 'en').line1).toBe('Demon')
    const corpseTitle = resolveMonsterTitleAndColor({ name: 'Fallen', hp: 0, maxHp: 10, isCorpse: true }, 'en')
    expect(corpseTitle.titleColor).toBe('red')
    expect(corpseTitle.displayName.toLowerCase()).toContain('corpse')
    expect(buildMonsterHoverSubtext({ name: 'Fallen', hp: 0, maxHp: 10, isCorpse: true, isDemon: true }, 'en').line1).toBe('')
    expect(computeMonsterLifebarLayout(800, false, false, 80, 0, 10, true).visible).toBe(true)
  })

  it('#65: decideUiOpen113c pre-matrix gates and Escape-while-dead mode === 17 + Hardcore leaveGame (0x6FB71A80)', async () => {
    const { SCROLLING_TEXT_ALLOWED_UIS_113C, UI_113C, decideUiOpen113c } = await import('../../src/client/ui/ui-policy-113c.ts')
    expect([...SCROLLING_TEXT_ALLOWED_UIS_113C].sort((a, b) => a - b)).toEqual([0x06, 0x07, 0x0a, 0x11, 0x13])
    expect(decideUiOpen113c([], UI_113C.chat, { popupActive: true }).allowed).toBe(false)
    expect(decideUiOpen113c([UI_113C.messageLog], UI_113C.chat, { popupActive: true }).allowed).toBe(true)
    expect(decideUiOpen113c([], UI_113C.gameMenu, { blockedUntilMs: 500, nowMs: 400 }).allowed).toBe(false)
    expect(decideUiOpen113c([], UI_113C.gameMenu, { playerMode: 17, isHardcore: true })).toEqual({
      allowed: false, close: [], cancelNpc: false, triggerResurrect: true, leaveGame: true,
    })
    expect(decideUiOpen113c([], UI_113C.inventory, { speechActive: true }).allowed).toBe(false)
    expect(decideUiOpen113c([], UI_113C.automap, { speechActive: true }).allowed).toBe(true)

    const { handleHudKeyDown } = await import('../../src/client/ui/hud-input-router.ts')
    const hud = new HudManager()
    let resurrected = 0
    let left = 0
    ;(hud as { commandSink: unknown }).commandSink = { resurrect: () => { resurrected++ } }
    hud.onEscapeMenuAction = (a) => { if (a === 'saveAndExit') left++ }
    hud.isDead = true
    hud.selfMode = 0 // PLRMODE_DEATH (not 17)
    handleHudKeyDown(hud, 'Escape')
    expect(resurrected).toBe(0)
    hud.selfMode = 17
    hud.isHardcore = true
    handleHudKeyDown(hud, 'Escape')
    expect(resurrected).toBe(1)
    expect(left).toBe(1)
  })
})

describe('C2a Batch D: implemented_unverified verification & fixes (#1,#2,#5,#6,#8,#9,#10,#13,#14,#16,#17,#20,#30,#33,#34,#36,#59)', () => {
  it('#1/#2/#5/#8: AR gating, Smite clamp/stat18, Hunger -75% phys only, and dual-wield 259/269/274 bAddSkillElem=0', async () => {
    const { doesSkillUseAttackRating } = await import('../../src/client/ui/character-sheet.ts')
    expect(doesSkillUseAttackRating(0)).toBe(true) // Attack (0x6FADFD30 jump table 0x6FAE0260)
    expect(doesSkillUseAttackRating(36)).toBe(false) // Fire Bolt (spell, no AR)
    expect(doesSkillUseAttackRating(97)).toBe(false) // Smite (never misses)

    const { computeCombatStats } = await import('../../src/client/ui-model/combat-stats.ts')
    const baseSkill = {
      id: 0,
      level: 1,
      srcDam: 128,
      weapSel: 0,
      range: 'h2h' as const,
      toHitPercent: 0,
      damagePercent: 0,
      skillPhysical256: { min: 0, max: 0 },
      spellDamage: null,
    }
    const baseInput = {
      charClass: 'pal' as const,
      clvl: 30,
      toHitFactor: 0,
      strength: 0,
      dexterity: 0,
      dexterityWithoutStates: 0,
      lists: [] as { kind: 'item'; get: (id: number) => number }[],
      rightArm: null,
      leftArm: null,
      primaryArm: null,
      boots: null,
      masteries: [],
      isDamageRelated: (s: number) => s === 21 || s === 22,
      hasStateColorFlag: () => false,
      leftSkill: baseSkill,
      rightSkill: baseSkill,
    }

    // #2 (0x6FAE05D0): Smite clamps ED at -90 (0x6FAE074B), adds stat18/17 before /100, and min >= max -> max = min + 1 (0x6FADF0A0)
    const smite = computeCombatStats({
      ...baseInput,
      lists: [{ kind: 'item', get: (id: number) => (id === 25 ? -200 : id === 18 ? 50 : 0) }],
      shield: { minDam: 100, maxDam: 100, strBonus: 0, dexBonus: 0 },
      leftSkill: { ...baseSkill, id: 97, damagePercent: 0 },
    } as never)
    // baseEd = max(-90, -200) = -90; min = 100 + trunc((-9000 + 50)/100) = 11; max = 10 -> bumped to 12
    expect(smite.left.damage.physMin).toBe(11)
    expect(smite.left.damage.physMax).toBe(12)

    // #5 (0x6FAE2E20): Hunger scales phys by phys + trunc(phys * -75 / 100) (= 25%), leaves gear elemental unreduced
    const club = {
      weapon: {
        code: 'clb', minDam: 100, maxDam: 200, twoHandMinDam: 0, twoHandMaxDam: 0,
        minMisDam: 0, maxMisDam: 0, strBonus: 0, dexBonus: 0, twoHanded: false,
        oneOrTwoHanded: false, throwable: false, weaponClass: '1hs',
      },
      component: 5, ethereal: false, canBeEquipped: true,
      isType: (t: string) => t === 'weap' || t === 'mele' || t === 'club',
      localRaw: () => 0,
    }
    const hunger = computeCombatStats({
      ...baseInput,
      charClass: 'dru',
      lists: [{ kind: 'item', get: (id: number) => (id === 48 ? 20 : id === 49 ? 30 : 0) }],
      rightArm: club,
      primaryArm: 'right',
      leftSkill: { ...baseSkill, id: 242 },
    } as never)
    expect(hunger.left.damage.physMin).toBe(25)
    expect(hunger.left.damage.physMax).toBe(50)
    expect(hunger.left.damage.fireMin).toBe(20)
    expect(hunger.left.damage.fireMax).toBe(30)

    // #8 (0x6FAE53A0 / 0x6FAE5420 push 0): dual-wield #259/#269/#274 suppresses skill elemental damage
    const claw = {
      ...club,
      weapon: { ...club.weapon, code: 'ktr', minDam: 50, maxDam: 60, weaponClass: 'ht1' },
      isType: (t: string) => t === 'weap' || t === 'mele' || t === 'h2h',
    }
    const fof = computeCombatStats({
      ...baseInput,
      charClass: 'ass',
      rightArm: claw,
      leftArm: { ...claw, component: 6 },
      primaryArm: 'right',
      leftSkill: { ...baseSkill, id: 259, skillElemType: 'fire', skillElemMin: 40, skillElemMax: 50 },
    } as never)
    expect(fof.left.damage.fireMin).toBe(0)
    expect(fof.left.damage.fireMax).toBe(0)
    expect(fof.left.damageColor).toBe('white')
  })

  it('#6: SkillTreePanel.formatSkillTooltipLines and drawSkillTooltip forward canAllocate & hasAnyHardSkillPoints (0x6FB2899C / 0x6FADC8C0)', async () => {
    const { SkillTreePanel } = await import('../../src/client/ui/skill-tree-panel.ts')
    const panel = new SkillTreePanel('sor')
    panel.lang = 'ENG'
    panel.characterLevel = 1
    // Fire Bolt (36) reqlevel 1, 0 hard points, 0 skill points -> locked/unlearned
    const vm = panel.getTooltipViewModel(36)!
    expect(vm).not.toBeNull()
    const noHard = SkillTreePanel.formatSkillTooltipLines(vm, 'ENG', false, {
      canAllocate: false,
      hasAnyHardSkillPoints: false,
    }).map((l) => l.text).join('\n')
    const hasHard = SkillTreePanel.formatSkillTooltipLines(vm, 'ENG', false, {
      canAllocate: false,
      hasAnyHardSkillPoints: true,
    }).map((l) => l.text).join('\n')
    expect(noHard.length).toBeGreaterThan(hasHard.length) // StrSkill119 only emitted when no hard points invested

    // Live drawSkillTooltip path forwards btnState !== -1 and hasAnyHardSkillPoints
    const drawn: string[] = []
    panel.hoveredSkill = { skillId: 36, tab: 0, row: 0, col: 1 } as never
    panel.hardPoints.set(36, 0)
    const fakeCtx = { fillStyle: '', strokeStyle: '', lineWidth: 1, fillRect() {}, strokeRect() {} } as unknown as CanvasRenderingContext2D
    const fakeFont = {
      measureText: (t: string) => t.length * 8,
      drawText: (_c: unknown, t: string) => { drawn.push(t) },
    } as never
    panel.drawSkillTooltip(fakeCtx, fakeFont)
    expect(drawn.join('\n')).toBe(noHard)
    drawn.length = 0
    panel.hardPoints.set(37, 1) // Warmth has 1 hard point -> suppresses StrSkill119
    panel.drawSkillTooltip(fakeCtx, fakeFont)
    expect(drawn.join('\n')).toBe(hasHard)
  })

  it('#9/#10: hotkey activation and cycling preserve unavailable bindings (0x6FAED5B0 / 0x6FAED6D0)', async () => {
    const { SkillHotkeysHud } = await import('../../src/client/ui/hotkeys.ts')
    const hud = new SkillHotkeysHud()
    hud.availableSkills = [
      { skillId: 36, name: 'Fire Bolt', canLeft: true, canRight: true, level: 1 },
      { skillId: 54, name: 'Teleport', canLeft: false, canRight: true, level: 1, itemId: 77, charges: 0 },
      { skillId: 47, name: 'Fire Ball', canLeft: true, canRight: true, level: 1 },
    ] as never
    hud.bindHotkey('F1', 'right', 36)
    hud.bindHotkey('F2', 'right', 54, 77)
    hud.bindHotkey('F3', 'right', 47)
    hud.rightSkillId = 36
    hud.lastSelectedSlot = 0

    // Triggering 0-charge F2 returns null WITHOUT deleting the binding (0x6FAED65B)
    expect(hud.triggerFunctionKey('F2')).toBeNull()
    expect(hud.bindings.get('F2')).toMatchObject({ side: 'right', skillId: 54, itemId: 77 })

    // Cycling forward skips unavailable F2 and selects F3 without deleting F2 (0x6FAED6D0)
    const next = hud.cycleBoundSkills(1)
    expect(next).toMatchObject({ side: 'right', skillId: 47, slot: 2 })
    expect(hud.bindings.get('F2')).toMatchObject({ side: 'right', skillId: 54, itemId: 77 })
  })

  it('#13: resistance color keeps blue when capped, gold only when uncapped-buffed/base, red when negative (0x6FB6D929)', async () => {
    const { resolveResistanceValueColor } = await import('../../src/client/ui/character-sheet.ts')
    expect(resolveResistanceValueColor(-10, 75, -10)).toBe('red')
    expect(resolveResistanceValueColor(50, 75, 70)).toBe('red')
    expect(resolveResistanceValueColor(75, 75, 50)).toBe('blue')
    expect(resolveResistanceValueColor(75, 75, 75)).toBe('gold')
    expect(resolveResistanceValueColor(40, 75, 40)).toBe('white')
  })

  it('#14: formatPersonalizedItemName113c matches POL format and case-sensitive UTF-16 checks (D2Lang.dll 0x6FC08740)', async () => {
    const { formatPersonalizedItemName113c } = await import('../../src/common/items/item-bridge.ts')
    expect(formatPersonalizedItemName113c('Charsi', 'Shako', 0)).toBe("Charsi's Shako")
    expect(formatPersonalizedItemName113c('Chris', 'Shako', 0)).toBe("Chris' Shako")
    // Case-sensitive: uppercase 'S' / 'Z' / 'A' do NOT match lowercase literals (0x6FC08610 / 0x6FC084F7)
    expect(formatPersonalizedItemName113c('CHRIS', 'Shako', 0)).toBe("CHRIS's Shako")
    expect(formatPersonalizedItemName113c('Hero', 'Shako', 1)).toBe('Shako de Hero')
    expect(formatPersonalizedItemName113c('Fritz', 'Shako', 2)).toBe("Fritz' Shako")
    expect(formatPersonalizedItemName113c('FRITZ', 'Shako', 2)).toBe('FRITZs Shako')
    expect(formatPersonalizedItemName113c('anne', 'Shako', 3)).toBe("Shako d'anne")
    expect(formatPersonalizedItemName113c('Anne', 'Shako', 3)).toBe('Shako de Anne')
    expect(formatPersonalizedItemName113c('Hero', 'Shako', 5)).toBe('Shako di Hero')
    // POL (lang 10, 0x6FC08995..0x6FC08A7B): no space before '(' AND trailing space
    expect(formatPersonalizedItemName113c('Hero', 'Shako', 10)).toBe('Shako(Hero) ')
    expect(formatPersonalizedItemName113c('Hero', 'Shako', 'CHI')).toBe('(Hero) Shako')
    expect(formatPersonalizedItemName113c('LongOwnerName', 'Shako', 0, 10)).toBe('Shako')
  })

  it('#16/#17: parseMcpAvatarStatstring preserves 3-bit colorTransform and dual-wield wclass table (D2Win 0x6F8EB810 / 0x6F8EC2A5)', async () => {
    const { parseMcpAvatarStatstring } = await import('../../src/common/units/char-appearance.ts')
    const makeStat = (rh: number, lh: number, rhColorRaw = 0xff) => {
      const b = new Uint8Array(25).fill(0xff)
      b[0] = 0x84
      b[1] = 0x80
      b[2 + 5] = rh
      b[2 + 6] = lh
      b[14 + 5] = rhColorRaw
      return b
    }
    // rawColor = 0x46 -> decoded = 0x45 -> transform = 2 (0x45 >> 5), colorIdx = 5 (0x45 & 0x1f)
    const barbSs = parseMcpAvatarStatstring(makeStat(4, 4, 0x46), 'ba')
    expect(barbSs.weaponClass).toBe('1ss')
    const rhLayer = barbSs.equippedLayers.find((l) => l.component === 'RH')!
    expect(rhLayer.colorTransform).toBe(2)
    expect(rhLayer.colorIndex).toBe(5)
    expect(parseMcpAvatarStatstring(makeStat(4, 25), 'ba').weaponClass).toBe('1js')
    expect(parseMcpAvatarStatstring(makeStat(25, 4), 'ba').weaponClass).toBe('1st')
    expect(parseMcpAvatarStatstring(makeStat(25, 25), 'ba').weaponClass).toBe('1jt')
    expect(parseMcpAvatarStatstring(makeStat(43, 43), 'as').weaponClass).toBe('ht1')
  })

  it('#20: drawMonsterTargetBarImpl draws D2Win RGB(92,0,0)@0.5 health fill and black@0.75 remainder (0x6F8F34A3)', async () => {
    const { drawMonsterTargetBarImpl } = await import('../../src/client/ui/panels/escape-monster-tooltip.ts')
    const hud = new HudManager()
    hud.worldPanels.lang = 'ENG'
    const rects: { fill: string; w: number }[] = []
    const ctx = {
      fillStyle: '',
      fillRect(this: { fillStyle: string }, _x: number, _y: number, w: number) {
        rects.push({ fill: this.fillStyle, w })
      },
    } as unknown as CanvasRenderingContext2D
    const font = { measureText: () => 80, drawText() {} } as never
    drawMonsterTargetBarImpl.call(hud.worldPanels, ctx, { name: 'Fallen', hp: 50, maxHp: 100 } as never, font, {
      canvasWidth: 800,
      locale: 'en',
    })
    expect(rects.map((r) => r.fill)).toEqual(['rgba(92, 0, 0, 0.5)', 'rgba(0, 0, 0, 0.75)'])
    expect(rects[0]!.w).toBeGreaterThan(0)
    expect(rects[1]!.w).toBeGreaterThan(0)
  })

  it('#30/#33/#36: showCubePanel guards & world sync rollback, Alt+F4 exemption, and showItems policy gate', async () => {
    const hud = new HudManager()
    ;(hud.worldPanels as { npcSpeech: unknown }).npcSpeech = { text: 'busy' }
    expect(hud.showCubePanel()).toBe(false)
    ;(hud.worldPanels as { npcSpeech: unknown }).npcSpeech = null
    hud.isDead = true
    expect(hud.showCubePanel()).toBe(false)
    hud.isDead = false
    const world = new ClientWorld()
    world.selfId = 1
    const model = new HudModel({ world, hudManager: hud, onCommand: () => {} })
    ;(hud.worldPanels as { npcSpeech: unknown }).npcSpeech = { text: 'busy' }
    ;(world.npcInteraction as { cubeOpen: boolean }).cubeOpen = true
    model.syncFromWorld()
    expect(world.npcInteraction.cubeOpen).toBe(false)

    // #33: Alt+F4 is exempted in handleHudKeyDown (0x6FAE8C12)
    const { handleHudKeyDown } = await import('../../src/client/ui/hud-input-router.ts')
    let prevented = false
    handleHudKeyDown(hud, { key: 'F4', altKey: true, preventDefault: () => { prevented = true } } as never)
    expect(prevented).toBe(false)

    // #36: UI_113C.showItems blocked during speech (0x6FAEB230)
    const { UI_113C, decideUiOpen113c } = await import('../../src/client/ui/ui-policy-113c.ts')
    expect(decideUiOpen113c([], UI_113C.showItems, { speechActive: true }).allowed).toBe(false)
    expect(decideUiOpen113c([], UI_113C.showItems).allowed).toBe(true)
  })

  it('#34: swapWeaponsImpl gates vendor/trade/stash, expansion, clientExpansion (Fog.#10227), and plays sound 1 before C2S 0x60', async () => {
    const { swapWeaponsImpl } = await import('../../src/client/ui-model/hud-command-actions.ts')
    const events: string[] = []
    const world = new ClientWorld()
    world.expansion = true
    world.clientExpansion = true
    const hud = new HudManager()
    hud.onPlayUiSound = (id) => events.push(`sound:${id}`)
    const model = new HudModel({ world, hudManager: hud, onCommand: (c) => events.push(`cmd:${c.type}`) })

    for (const panel of ['vendor', 'trade', 'stash'] as const) {
      hud.leftPanel = panel
      swapWeaponsImpl(model)
    }
    hud.leftPanel = 'none'
    world.expansion = false
    swapWeaponsImpl(model)
    world.expansion = true
    world.clientExpansion = false
    swapWeaponsImpl(model)
    expect(events).toEqual([])

    world.clientExpansion = true
    swapWeaponsImpl(model)
    expect(events).toEqual(['sound:1', 'cmd:SwapWeapons'])
  })

  it('#59: drawSkillButton draws gold hotkey at (x+34,y+13) and blue charges at (x+4,y+47) only when > 0 (0x6FAD8BC0 / 0x6FAED3C0)', async () => {
    const { SkillHotkeysHud } = await import('../../src/client/ui/hotkeys.ts')
    const hud = new SkillHotkeysHud()
    hud.inTown = true
    expect(hud.getSkillIconTint113c(36)).toBe(1) // Fire Bolt not usable in town
    hud.inTown = false
    hud.bindHotkey('F1', 'right', 54, 9)
    const texts: { text: string; x: number; y: number; color?: string | undefined }[] = []
    const ctx = { fillStyle: '', strokeStyle: '', lineWidth: 1, fillRect() {}, strokeRect() {}, drawImage() {} } as unknown as CanvasRenderingContext2D
    const font = {
      measureText: () => 10,
      drawText: (_c: unknown, text: string, x: number, y: number, opts?: { color?: string }) => {
        texts.push({ text, x, y, color: opts?.color })
      },
    } as never
    const draw = (hud as unknown as { drawSkillButton: (...a: unknown[]) => void }).drawSkillButton.bind(hud)
    draw(ctx, 100, 200, 'right', 54, null, font, false, 0, { skillId: 54, itemId: 9, charges: 12 })
    expect(texts).toContainEqual({ text: 'F1', x: 134, y: 213, color: 'gold' })
    expect(texts).toContainEqual({ text: '12', x: 104, y: 247, color: 'blue' })
    texts.length = 0
    draw(ctx, 100, 200, 'right', 54, null, font, false, 0, { skillId: 54, itemId: 9, charges: 0 })
    expect(texts.some((t) => t.text === '0')).toBe(false)
  })
})

describe('C2a Gate 2 r2 regression suite', () => {
  it('A-B1: party out-of-town 0x1019 tooltip draws red at oy+55, squelch at oy+55, and name hover shows 0x6FB263C0 gender/HC relation lines', async () => {
    const { WorldPanelsHud } = await import('../../src/client/ui/world-panels.ts')
    const { drawPartyPanelImpl } = await import('../../src/client/ui/panels/party-trade-panel.ts')
    const wp = new WorldPanelsHud()
    wp.setLanguage('ENG')
    const member = {
      unitId: 2,
      name: 'Alice',
      charClass: 1, // female (Sorceress)
      level: 20,
      partyId: 0xffff,
      relationship: 'none' as const,
      hostile: true,
      incomingHostile: false,
      lootPermit: true,
      incomingLootPermit: false,
    }
    wp.partyMembers = [member as any]
    wp.isInTown = false
    wp.partySelfLevel = 20
    ;(wp as any).isHardcore = true
    const calls: { text: string; x: number; y: number; color?: string; align?: string }[] = []
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      save() {},
      restore() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
    } as unknown as CanvasRenderingContext2D
    const font = {
      measureText: (t: string) => t.length * 6,
      drawText: (_c: unknown, text: string, x: number, y: number, opts?: { color?: string; align?: string }) => {
        calls.push({ text, x, y, ...(opts?.color !== undefined ? { color: opts.color } : {}), ...(opts?.align !== undefined ? { align: opts.align } : {}) })
      },
    } as never

    wp.hoveredPartyControl = { kind: 'hostile', rowIndex: 0, member: member as any, centerX: 100, anchorY: 100 }
    drawPartyPanelImpl.call(wp, ctx, 80, 60, font, {})
    const oot = calls.find((c) => c.text.toLowerCase().includes('town'))
    expect(oot?.color).toBe('red')
    expect(oot?.y).toBe(60 + 55)

    calls.length = 0
    wp.hoveredPartyControl = { kind: 'ignore', rowIndex: 0, member: member as any, centerX: 100, anchorY: 100 }
    drawPartyPanelImpl.call(wp, ctx, 80, 60, font, {})
    expect(calls.some((c) => c.y === 60 + 55)).toBe(true)

    calls.length = 0
    wp.hoveredPartyControl = { kind: 'name', rowIndex: 0, member: member as any, centerX: 100, anchorY: 100 }
    drawPartyPanelImpl.call(wp, ctx, 80, 60, font, {})
    const relLine = calls.find((c) => c.y === 60 + 50 && c.x === 80 + 41)
    const lootLine = calls.find((c) => c.y === 60 + 65 && c.x === 80 + 41)
    expect(relLine?.color).toBe('orange')
    expect(relLine?.text).toContain('Alice')
    expect(relLine?.text).toContain('her')
    expect(lootLine?.color).toBe('yellow')
    expect(lootLine?.text).toBeTruthy()
  })

  it('A-B2 & A-I1: negative resistance with blue flag renders red (0x6FB6D95B); Attack AR uses 0xFE1 (string#4065)', async () => {
    const { CharacterSheetPanel } = await import('../../src/client/ui/character-sheet.ts')
    const panel = new CharacterSheetPanel()
    panel.lang = 'ENG'
    const drawn: { text: string; color?: string }[] = []
    panel.visible = true
    panel.attrs.coldRes = -70
    panel.attrs.coldResColor = 'blue'
    panel.attrs.leftSkillId = 0
    panel.attrs.leftSkillName = 'Attack'
    panel.attrs.rightSkillId = 106
    panel.attrs.rightSkillName = 'Zeal'
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      save() {},
      restore() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
    } as unknown as CanvasRenderingContext2D
    const font = {
      measureText: () => 20,
      drawText: (_c: unknown, text: string, _x: number, _y: number, opts?: { color?: string }) => {
        drawn.push({ text, ...(opts?.color !== undefined ? { color: opts.color } : {}) })
      },
    } as never
    panel.draw(
      ctx,
      { hp: 50, maxHp: 100, mana: 30, maxMana: 60, stamina: 50, maxStamina: 100, leftSkillDmg: '1-2', rightSkillDmg: '3-4' },
      { borderLeftImg: null, charSheetImg: null, buySellBtnImg: null, levelBtnImg: null, questLastImg: null },
      font,
      true,
    )
    expect(drawn.find((d) => d.text === '-70')?.color).toBe('red')
    expect(drawn.some((d) => d.text === 'Rating')).toBe(true)
    expect(drawn.some((d) => d.text === 'Attack Rating')).toBe(true)
  })

  it('A-I1 label split: empty and whitespace-only segments of the per-skill AR label are dropped (0x6FAE001B..0x6FAE0045)', async () => {
    const { CharacterSheetPanel } = await import('../../src/client/ui/character-sheet.ts')
    const drawArLabels = (leftSkillName: string, rightSkillName: string): string[] => {
      const panel = new CharacterSheetPanel()
      panel.lang = 'ENG'
      panel.visible = true
      panel.attrs.leftSkillId = 0
      panel.attrs.leftSkillName = leftSkillName
      panel.attrs.rightSkillId = 106
      panel.attrs.rightSkillName = rightSkillName
      const drawn: string[] = []
      const ctx = {
        fillStyle: '',
        strokeStyle: '',
        globalAlpha: 1,
        save() {},
        restore() {},
        fillRect() {},
        strokeRect() {},
        drawImage() {},
      } as unknown as CanvasRenderingContext2D
      const font = {
        measureText: () => 20,
        drawText: (_c: unknown, text: string) => {
          drawn.push(text)
        },
      } as never
      panel.draw(
        ctx,
        { hp: 50, maxHp: 100, mana: 30, maxMana: 60, stamina: 50, maxStamina: 100, leftSkillDmg: '1-2', rightSkillDmg: '3-4' },
        { borderLeftImg: null, charSheetImg: null, buySellBtnImg: null, levelBtnImg: null, questLastImg: null },
        font,
        true,
      )
      return drawn
    }
    // Baseline: `%s\nRating` (0xFE1) and `%s\nAttack Rating` (0xFDF) each yield exactly two label lines.
    const base = drawArLabels('Attack', 'Zeal')
    const count = (drawn: string[], text: string): number => drawn.filter((t) => t === text).length
    const baseRating = count(base, 'Rating')
    const baseAttackRating = count(base, 'Attack Rating')
    expect(baseRating).toBe(1)
    expect(baseAttackRating).toBe(1)
    // Whitespace-only middle segment (left) and empty middle segments (right): the second label line is
    // still the template tail, not the blank segment.
    const blanks = drawArLabels('Attack\n   ', 'Zeal\n\n')
    expect(count(blanks, 'Rating')).toBe(1)
    expect(count(blanks, 'Attack Rating')).toBe(1)
    expect(count(blanks, 'Attack')).toBe(1)
    expect(count(blanks, 'Zeal')).toBe(1)
    expect(blanks.filter((t) => t.trim().length === 0)).toEqual(base.filter((t) => t.trim().length === 0))
    // Whitespace-only leading segment: the template tail moves up to line 1 and no blank line 2 is drawn.
    const leading = drawArLabels(' ', ' \n ')
    expect(count(leading, 'Rating')).toBe(1)
    expect(count(leading, 'Attack Rating')).toBe(1)
    expect(leading.filter((t) => t.trim().length === 0 && t !== ' ' && t !== ' \n ')).toEqual(
      base.filter((t) => t.trim().length === 0),
    )
  })

  it('A-B3: Classic stash origin 6x4 y=203, footprint preview forwards lastValidPlacement/swapRejected, and tint options work', async () => {
    const { getStashGridOrigin113c } = await import('../../src/client/ui/panels/panel-layout-constants.ts')
    const {
      GRID_ITEM_BG_RED,
      drawCursorFootprintPreview113c,
      isGridCursorSwapRejected113c,
      resolveGridItemBackgroundFill,
    } = await import('../../src/client/ui/inventory.ts')
    expect(getStashGridOrigin113c(false)).toMatchObject({ cols: 6, rows: 4, y: 203 })
    expect(getStashGridOrigin113c(true)).toMatchObject({ cols: 6, rows: 8 })
    const fills: string[] = []
    const ctxObj = {
      fillStyle: '',
      fillRect() {
        fills.push(String(ctxObj.fillStyle))
      },
      save() {},
      restore() {},
    }
    const ctx = ctxObj as unknown as CanvasRenderingContext2D
    const origin = { x: 100, y: 100, cols: 4, rows: 4, cellPx: 29 }
    const placed = [{ col: 0, row: 0, item: { id: 1, invWidth: 1, invHeight: 1, code: 'hp1' } }] as never
    const rejected = drawCursorFootprintPreview113c(
      ctx,
      { x: 110, y: 110 },
      origin,
      { invWidth: 1, invHeight: 1, code: 'mp1' },
      placed,
      null,
      { swapRejected: true },
    )
    expect(rejected?.tint).toBe(0) // red when non-cube swap is rejected
    const cubePlaced = [{ col: 0, row: 0, item: { id: 2, invWidth: 2, invHeight: 2, code: 'box' } }] as never
    const cubeSwap = drawCursorFootprintPreview113c(
      ctx,
      { x: 110, y: 110 },
      origin,
      { invWidth: 1, invHeight: 1, code: 'mp1' },
      cubePlaced,
      null,
      { swapRejected: true },
    )
    expect(cubeSwap?.tint).toBe(3) // yellow over Horadric Cube even when swapRejected
    // A-R2-I4: D2Common.#10967 (0x6fd6f040) / cube nesting rejects placing 'box' inside cube grid (red, tint 0)
    expect(isGridCursorSwapRejected113c('cube', { code: 'box' })).toBe(true)
    expect(isGridCursorSwapRejected113c('inv', { code: 'box' })).toBe(false)
    const boxInCube = drawCursorFootprintPreview113c(
      ctx,
      { x: 110, y: 110 },
      origin,
      { invWidth: 2, invHeight: 2, code: 'box' },
      [],
      null,
      { container: 'cube' },
    )
    expect(boxInCube?.tint).toBe(0)
    // A-R2-I5 / A-B3: drawCursorFootprintPreview113c retains lastValidPlacement when overhanging right/bottom edge
    let savedPlacement: any = null
    const firstValid = drawCursorFootprintPreview113c(
      ctx,
      { x: 100 + 2 * 29 + 14, y: 100 + 2 * 29 + 14 },
      origin,
      { invWidth: 2, invHeight: 2, code: 'cap' },
      [],
      null,
      { container: 'inv', onValidPlacement: (p) => { savedPlacement = p } },
    )
    expect(firstValid).toMatchObject({ tint: 1 })
    expect(savedPlacement?.inBounds).toBe(true)
    const overhang = drawCursorFootprintPreview113c(
      ctx,
      { x: 100 + 4 * 29 - 1, y: 100 + 4 * 29 - 1 },
      origin,
      { invWidth: 2, invHeight: 2, code: 'cap' },
      [],
      savedPlacement,
      { container: 'inv' },
    )
    expect(overhang).toMatchObject({ tint: 1, col: savedPlacement.col, row: savedPlacement.row })
    expect(fills.length).toBeGreaterThan(0)
    // A-R2-I5: exact GRID_ITEM_BG_RED for both uninterruptableState and itemState2 independently
    expect(
      resolveGridItemBackgroundFill(
        { id: 3, code: 'hp1', name: 'Minor Healing Potion', invWidth: 1, invHeight: 1 } as never,
        { level: 1, strength: 10, dexterity: 10 } as never,
        { isHovered: false, hasCursorItem: false, uninterruptableState: true, itemState2: false },
      ),
    ).toBe(GRID_ITEM_BG_RED)
    expect(
      resolveGridItemBackgroundFill(
        { id: 3, code: 'hp1', name: 'Minor Healing Potion', invWidth: 1, invHeight: 1 } as never,
        { level: 1, strength: 10, dexterity: 10 } as never,
        { isHovered: false, hasCursorItem: false, uninterruptableState: false, itemState2: true },
      ),
    ).toBe(GRID_ITEM_BG_RED)
  })

  it('A-B4, A-I2 & Ch-M1: gear elemental colors (0x6FB869B4), Lightning Bolt unarmed/raw/min>=max, Hunger odd-damage 26..27', async () => {
    const { computeCombatStats } = await import('../../src/client/ui-model/combat-stats.ts')
    const baseSkill = {
      id: 0,
      level: 1,
      weapSel: 0,
      kick: false,
      srcDam: 128,
      itypeA1: '',
      itypeA1IsThrown: false,
      range: 'h2h' as const,
      toHitPercent: 0,
      damagePercent: 0,
      skillPhysical256: { min: 0, max: 0 },
      spellDamage: null,
    }
    const makeArm = (throwable: boolean, minDam: number, maxDam: number) => ({
      weapon: {
        code: throwable ? 'jav' : 'ssd',
        minDam,
        maxDam,
        twoHandMinDam: 0,
        twoHandMaxDam: 0,
        minMisDam: throwable ? minDam : 0,
        maxMisDam: throwable ? maxDam : 0,
        strBonus: 0,
        dexBonus: 0,
        twoHanded: false,
        oneOrTwoHanded: false,
        throwable,
        weaponClass: throwable ? '1ht' : '1hs',
      },
      component: 5,
      ethereal: false,
      canBeEquipped: true,
      isType: (t: string) => t === 'weap' || (throwable ? t === 'thro' || t === 'jave' : t === 'mele' || t === 'swor'),
      localRaw: () => 0,
    })
    const makeIn = (pairs: [number, number][], skillOver: Record<string, unknown>, arm: ReturnType<typeof makeArm> | null) => {
      const m = new Map(pairs)
      return {
        charClass: 'ama' as const,
        clvl: 30,
        toHitFactor: 0,
        strength: 0,
        dexterity: 0,
        dexterityWithoutStates: 0,
        lists: [{ kind: 'item' as const, get: (id: number) => m.get(id) ?? 0 }],
        rightArm: arm,
        leftArm: null,
        primaryArm: 'right' as const,
        boots: null,
        masteries: [],
        isDamageRelated: () => false,
        hasStateColorFlag: () => false,
        leftSkill: { ...baseSkill, ...skillOver },
        rightSkill: baseSkill,
      }
    }
    // A-B4: fire -> red, ltng -> yellow, cold -> blue, magic -> blue
    expect(computeCombatStats(makeIn([[48, 2], [49, 5]], {}, makeArm(false, 10, 20)) as never).left.damageColor).toBe('red')
    expect(computeCombatStats(makeIn([[50, 1], [51, 8]], {}, makeArm(false, 10, 20)) as never).left.damageColor).toBe('yellow')
    expect(computeCombatStats(makeIn([[54, 1], [55, 3]], {}, makeArm(false, 10, 20)) as never).left.damageColor).toBe('blue')
    expect(computeCombatStats(makeIn([[52, 1], [53, 3]], {}, makeArm(false, 10, 20)) as never).left.damageColor).toBe('blue')
    // A-I2: Lightning Bolt (#20) unarmed -> no damage; with throwable ignores stat 111 & 330, enforces max >= min + 1
    const lbUnarmed = computeCombatStats(makeIn([], { id: 20, range: 'rng', itypeA1: 'thro', itypeA1IsThrown: true }, makeArm(false, 10, 20)) as never)
    expect(lbUnarmed.left.damageText).toBe('--')
    const lb1 = computeCombatStats(makeIn([[50, 5], [51, 5], [111, 50], [330, 500]], { id: 20, range: 'rng', itypeA1: 'thro', itypeA1IsThrown: true, skillElemType: 'ltng', skillElemMin: 1, skillElemMax: 1 }, makeArm(true, 10, 10)) as never)
    const lbNo111 = computeCombatStats(makeIn([[50, 5], [51, 5]], { id: 20, range: 'rng', itypeA1: 'thro', itypeA1IsThrown: true, skillElemType: 'ltng', skillElemMin: 1, skillElemMax: 1 }, makeArm(true, 10, 10)) as never)
    expect(lb1.left.damage.lightMin).toBe(lbNo111.left.damage.lightMin)
    expect(lb1.left.damage.lightMax).toBe(lbNo111.left.damage.lightMax)
    expect(lb1.left.damage.lightMax).toBe(lb1.left.damage.lightMin + 1)
    // Ch-M1: Hunger (#242) odd 101..103 -> 26..27
    const hunger = computeCombatStats(makeIn([], { id: 242, damagePercent: 0 }, makeArm(false, 101, 103)) as never)
    expect(hunger.left.damageText).toBe('26-27')
  })

  it('A-B5, A-B6, Ch-B1, Ch-M2 & Ch-M6: 2-player hostile leave, Mute isolation from whisper/squelch, S2C 0x8C clear, setHostile guards', async () => {
    const { PARTY_SCREEN_LAYOUT } = await import('../../src/client/ui/panels/party-trade-panel.ts')
    const world = new ClientWorld()
    const hud = new HudManager()
    const sent: any[] = []
    const model = new HudModel({ world, hudManager: hud, onCommand: (c: any) => sent.push(c) })
    world.apply({ type: 'LoadAct', act: 0, mapId: 1, areaId: 1, townLevelId: 1 } as any)
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 1, classId: 1, name: 'Me', x: 100, y: 100 } } as any)
    world.apply({ type: 'Party', kind: 'roster', unitId: 1, charName: 'Me', charClass: 1, charLevel: 20, partyId: 7, partyState: 1, areaId: 1 } as any)
    world.apply({ type: 'Party', kind: 'roster', unitId: 2, charName: 'Bob', charClass: 3, charLevel: 20, partyId: 7, partyState: 1, areaId: 1 } as any)
    model.syncFromWorld()

    // Ch-M2: Softcore button=1 & missing roster 999 rejected
    world.hardcore = false
    expect(model.setHostile(2, true, 1)).toBe(false)
    expect(model.setHostile(999, true, 2)).toBe(false)
    expect(sent).toEqual([])

    // A-B6 / Ch-B1: clicking Mute (btn 2) does NOT flip isPlayerIgnored or squelched or drop whisper
    hud.worldPanels.activePanel = 'party'
    hud.worldPanels.handlePartyPanelClick(80 + PARTY_SCREEN_LAYOUT.row.muteRelX + 5, PARTY_SCREEN_LAYOUT.row.firstRelY - 5, 80, 0)
    model.syncFromWorld()
    expect(hud.worldPanels.partyMembers.find((m) => m.unitId === 2)?.muted).toBe(true)
    expect(world.isPlayerIgnored(2)).toBe(false)
    expect(hud.worldPanels.partyMembers.find((m) => m.unitId === 2)?.squelched).toBe(false)
    world.apply({ type: 'Chat', kind: 'whisper', chatType: 2, rawUnitType: 0, sender: 'Bob', text: 'hi', unit: { unitType: 0, id: 2 } } as any)
    expect(world.chatLog.some((e) => e.text.includes('hi'))).toBe(true)
    world.apply({ type: 'Party', kind: 'relationship', source: 0x8c, unitId: 1, otherId: 2, relation: 0x00 } as any)
    model.syncFromWorld()
    const bobAfterClear = hud.worldPanels.partyMembers.find((m) => m.unitId === 2)
    expect(bobAfterClear?.muted).toBe(false)
    expect(world.isPlayerIgnored(2)).toBe(false)

    // A-B5: hostile leave in 2-player party -> Bob is alone (count=1), NOT in a party; explicit 0xffff preserved
    model.setHostile(2, true, 4)
    model.syncFromWorld()
    const bobUi = hud.worldPanels.partyMembers.find((m) => m.unitId === 2)!
    expect(hud.worldPanels.isMemberInAnyParty(bobUi)).toBe(false)
    world.apply({ type: 'Party', kind: 'roster', unitId: 3, charName: 'Solo', charClass: 2, charLevel: 20, partyId: 0xffff, partyState: 1, areaId: 1 } as any)
    model.syncFromWorld()
    expect(hud.worldPanels.partyMembers.find((m) => m.unitId === 3)?.partyId).toBe(0xffff)
  })

  it('A-I3, A-I4, A-I5, A-I6, A-I8 & Ch-M4: aura tint, Classic def scaling, mode 0 life clamp, uniform avatar 0->8, merc reqs, 0x200000', async () => {
    const { SkillHotkeysHud } = await import('../../src/client/ui/hotkeys.ts')
    const { computeMonsterHoverCombatStats113c } = await import('../../src/client/ui/character-sheet.ts')
    const { buildAvatarSpecFromStatstring } = await import('../../src/client/frontend/avatar-compositor.ts')
    const { canFeedOrEquipCursorItemOnMerc113c, handleHudMouseDown } = await import('../../src/client/ui/hud-input-router.ts')
    const { syncHoveredMonsterTargetImpl } = await import('../../src/client/ui-model/hud-world-sync.ts')

    // A-I3: aura (98 Might) stays gold (4) even while on cooldown outside town
    const hk = new SkillHotkeysHud()
    const now = performance.now()
    hk.inTown = false
    hk.setSkillCooldown(98, 5000, now)
    hk.setSkillCooldown(36, 5000, now)
    expect(hk.getSkillIconTint113c(98, undefined, now)).toBe(4)
    expect(hk.getSkillIconTint113c(36, undefined, now)).toBe(1)

    // A-I4 / A-R2-I5: Classic NM monster defense is exact trunc(def * 10 / 12) relative to LoD
    const classicNm = computeMonsterHoverCombatStats113c(19, 1, { expansion: false, ladder: false, gameType: 0 })!
    const lodNm = computeMonsterHoverCombatStats113c(19, 1, { expansion: true, ladder: false, gameType: 0 })!
    expect(classicNm.defense).toBe(Math.trunc((lodNm.defense * 10) / 12))

    // A-I5: mode 0 (PLRMODE_DEATH) still clamps fractional/0 alive life to 1; only mode 17 stays 0
    const w = new ClientWorld()
    const h = new HudManager()
    const m = new HudModel({ world: w, hudManager: h, onCommand: () => {} })
    w.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 1, classId: 1, name: 'H', x: 100, y: 100, mode: 0 } } as any)
    w.self.life = 0
    w.self.maxLife = 100
    w.self.stats.set(7, 100 << 8)
    m.syncFromWorld()
    expect(h.hp).toBe(1)
    w.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 1, classId: 1, name: 'H', x: 100, y: 100, mode: 17 } } as any)
    w.self.mode = 17
    w.self.life = 0
    m.syncFromWorld()
    expect(h.hp).toBe(0)

    // Ch-M4: syncHoveredMonsterTargetImpl rejects UNITFLAG_21 (0x200000)
    w.apply({ type: 'UnitAssign', unit: { unitType: 'monster', id: 77, classId: 19, name: 'ClientFallen', x: 102, y: 100, flags: 0x200000 } } as any)
    ;(m as any).hoveredMonsterId = 77
    syncHoveredMonsterTargetImpl(m)
    expect(h.targetMonster).toBeNull()

    // A-I4 / A-R2-I5: hovering a valid monster immediately refreshes hud.charSheet.attrs; resetTrackedMonsters resets to 0x13
    w.apply({ type: 'UnitAssign', unit: { unitType: 'monster', id: 78, classId: 0, name: 'Skeleton', x: 103, y: 100, lifePct: 128, flags: 0 } } as any)
    ;(m as any).hoveredMonsterId = 78
    syncHoveredMonsterTargetImpl(m)
    expect(h.charSheet.attrs.lastMonsterClassId).toBe(0)
    expect(h.charSheet.attrs.lastDefenseMonsterClassId).toBe(0)
    const skelStats = computeMonsterHoverCombatStats113c(0, w.difficulty, { expansion: w.expansion !== false, ladder: Boolean(w.ladder), gameType: w.gameType })!
    expect(h.charSheet.attrs.lastMonsterDefense).toBe(skelStats.defense)
    m.resetTrackedMonsters()
    expect((m as any).lastHoveredMonsterClassId).toBe(0x13)
    expect((m as any).lastDefenseMonsterClassId).toBe(0x13)

    // A-I6: encodedTransform 0 -> 8 uniformly on hd/rh/lh/sh/tr
    const spec = buildAvatarSpecFromStatstring('SO', {
      weaponClass: '1hs',
      components: { HD: 'cap', TR: 'lit', LG: 'lit', RA: 'lit', LA: 'lit', RH: 'ssd', LH: 'nil', SH: 'nil', S1: 'lit', S2: 'lit' },
      equippedLayers: [
        { component: 'HD', token: 'cap', colorCode: 'red', colorTransform: 0 },
        { component: 'TR', token: 'lit', colorCode: 'red', colorTransform: 0 },
        { component: 'RH', token: 'ssd', colorCode: 'red', colorTransform: 0 },
        { component: 'LG', token: 'lit', colorCode: 'red', colorTransform: 3 },
      ],
    } as never)
    expect(spec.layers.hd.transform).toBe(8)
    expect(spec.layers.tr.transform).toBe(8)
    expect(spec.layers.rh.transform).toBe(8)
    expect(spec.layers.lg.transform).toBe(0)

    // A-I8: merc portrait drop unmet requirements returns unmet_requirements with no speechId 0x55
    const check = canFeedOrEquipCursorItemOnMerc113c(
      { id: 5, code: 'cap', name: 'Cap', type: 'helm', invWidth: 2, invHeight: 2 } as never,
      271,
      { meetsRequirements: false },
    )
    expect(check).toEqual({ allowed: false, reason: 'unmet_requirements' })
    // A-R2-I5 / A-I8: live handleHudMouseDown on merc portrait with unmet requirements neither equips nor emits speech 0x55
    const mercHud = new HudManager()
    mercHud.merc = { unitId: 50, classId: 271, level: 1, str: 10, dex: 10, isDead: false } as any
    mercHud.inventory.cursorItem = { id: 6, code: 'fhl', name: 'Full Helm', type: 'helm', invWidth: 2, invHeight: 2, reqStr: 99, reqLvl: 1 } as never
    let mercEquipCalls = 0
    const mercSpeeches: number[] = []
    ;(mercHud as any).onMercEquipSlotClick = () => { mercEquipCalls += 1 }
    ;(mercHud as any).onMercSpeech = (id: number) => { mercSpeeches.push(id) }
    handleHudMouseDown(mercHud, { button: 0, _logicalX: 20, _logicalY: 30, preventDefault() {}, stopPropagation() {} } as any)
    expect(mercEquipCalls).toBe(0)
    expect(mercSpeeches).toEqual([])
  })

  it('A-I9, A-I10, Ch-B4, B-I1 & Ch-B2: Orifice cancel reset, repeat/showItems gating, getOpenUiIds113c, dead-Escape, state-3 lock', async () => {
    const { handleHudKeyDown } = await import('../../src/client/ui/hud-input-router.ts')
    const { UI_113C } = await import('../../src/client/ui/ui-policy-113c.ts')
    const world = new ClientWorld()
    const hud = new HudManager()
    const sent: any[] = []
    const model = new HudModel({ world, hudManager: hud, onCommand: (c: any) => sent.push(c) })
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 7, classId: 1, name: 'Hero', x: 100, y: 100 } } as any)

    // A-I9 / A-R2-I5: StaffInOrifice state 2 clears both itemAcceptState and inventoryMode
    ;(world as any)._itemAcceptState = 1
    ;(world as any)._inventoryMode = 0x13
    world.noteOutgoingCommand({ type: 'StaffInOrifice', orificeObjectId: 50, staffItemId: 0, state: 2, playerUnitId: 7 })
    expect(world.itemAcceptState).toBe(0)
    expect(world.inventoryMode).toBe(0)

    // A-R2-I3 / A-R2-I5: blocked artisan open applies earlier decision.close (skillSpeedBar 0x03, questAlert 0x11)
    // before aborting on stash (0x19) refusal, sends NpcCancel with npcId, and clears itemAcceptState/inventoryMode
    ;(world as any)._itemAcceptState = 1
    ;(world as any)._inventoryMode = 0x13
    hud.hotkeys.openPopup = 'right'
    hud.questAlert = { alertVisible: true } as any
    hud.leftPanel = 'stash'
    sent.length = 0
    model.openArtisanWindow('imbue', 55)
    expect(hud.hotkeys.openPopup).toBeNull()
    expect(hud.questAlert?.alertVisible).toBe(false)
    expect(hud.leftPanel).toBe('stash')
    expect(sent).toContainEqual(expect.objectContaining({ type: 'NpcCancel', npcId: 55 }))
    expect(world.itemAcceptState).toBe(0)
    expect(world.inventoryMode).toBe(0)
    hud.leftPanel = 'none'

    // A-I10 & Ch-B4: repeated unbound key does not preventDefault; Alt while dead does not showGroundLabels
    let prevented = false
    handleHudKeyDown(hud, { key: 'x', code: 'KeyX', repeat: true, preventDefault: () => { prevented = true } } as any)
    expect(prevented).toBe(false)
    hud.isDead = true
    hud.selfMode = 17
    hud.showGroundLabels = false
    handleHudKeyDown(hud, { key: 'Alt', code: 'AltLeft', altKey: true } as any)
    expect(hud.showGroundLabels).toBe(false)

    // B-I1: dead Escape with selfMode=undefined or 0 does NOT resurrect; mode 17 obeys 100 ms guard
    let resCount = 0
    ;(hud as any).triggerResurrect = () => { resCount += 1 }
    hud.selfMode = undefined
    handleHudKeyDown(hud, { key: 'Escape', code: 'Escape' } as any)
    expect(resCount).toBe(0)
    hud.selfMode = 0
    hud.leftPanel = 'none'
    handleHudKeyDown(hud, { key: 'Escape', code: 'Escape' } as any)
    expect(resCount).toBe(0)
    hud.selfMode = 17
    hud.armUiReopenGuard113c(performance.now() + 5000)
    handleHudKeyDown(hud, { key: 'Escape', code: 'Escape' } as any)
    expect(resCount).toBe(0)
    hud.uiReopenGuardUntilMs = -Infinity
    handleHudKeyDown(hud, { key: 'Escape', code: 'Escape' } as any)
    expect(resCount).toBe(1)

    // B-I1: getOpenUiIds113c includes 0x05/0x0A/0x0D/0x11 and separates npcSpeech from npcMenu
    hud.isDead = false
    hud.selfMode = 1
    hud.chatInputOpen = true
    hud.automapOpen = true
    hud.showGroundLabels = true
    hud.questAlert = { alertVisible: true, hasUnseen: true } as any
    ;(hud.worldPanels as any).npcSpeech = { text: 'hi' }
    hud.worldPanels.npcMenu = null
    const ids = hud.getOpenUiIds113c()
    expect(ids).toContain(UI_113C.chat)
    expect(ids).toContain(UI_113C.automap)
    expect(ids).toContain(UI_113C.showItems)
    expect(ids).toContain(UI_113C.questAlert)
    expect(ids).not.toContain(UI_113C.npcMenu)
    expect(hud.toggleHelpOverlay()).toBe(false)
    expect(hud.toggleEscapeMenu()).toBe(false)
    ;(hud.worldPanels as any).npcSpeech = null
    hud.chatInputOpen = false

    // Ch-B2: Item-Accept state 3 swallows Escape and Space without closing or sending NpcCancel
    model.openArtisanWindow('imbue', 55)
    sent.length = 0
    model.confirmQuestReward(99, 55)
    expect(world.itemAcceptState).toBe(3)
    handleHudKeyDown(hud, { key: 'Escape', code: 'Escape' } as any)
    expect(hud.leftPanel).toBe('imbue')
    expect(world.itemAcceptState).toBe(3)
    expect(sent.some((c) => c.type === 'NpcCancel')).toBe(false)
    handleHudKeyDown(hud, { key: ' ', code: 'Space' } as any)
    expect(hud.leftPanel).toBe('imbue')
    expect(sent.some((c) => c.type === 'NpcCancel')).toBe(false)
  })

  it('B-I2, B-I4, B-I5, B-I6, B-I7, B-I8, B-I9, B-I10, B-I11, B-I12, Ch-B5 & Ch-M3: Shard B closure checks', async () => {
    const { GOLD_BOSS_HCIDX_113C, buildMonsterHoverSubtext, resolveMonsterTitleAndColor } = await import('../../src/client/ui/panels/escape-monster-tooltip.ts')
    const { clientUnitToMonsterTargetInfo } = await import('../../src/client/ui-model/hud-item-adapter.ts')
    const { syncHoveredMonsterTargetImpl } = await import('../../src/client/ui-model/hud-world-sync.ts')
    const { getNpcPixHeight113c } = await import('../../src/common/units/npc-table.ts')
    const { renderChatOverlay, renderHudFrame } = await import('../../src/client/ui/hud-world-overlays.ts')
    const { submitSessionChatInput } = await import('../../src/client/session/session-event-processor.ts')
    const { AudioRuntime113c } = await import('../../src/client/audio/audio-runtime-113c.ts')
    const { classifyAutomapMonsterMarker, resolveDynamicAutomapObjectCell113c, syncDynamicAutomapObjectCells113c } = await import('../../src/client/scene/world-renderer.ts')
    const { SkillTreePanel } = await import('../../src/client/ui/skill-tree-panel.ts')
    const { allocateSkillImpl } = await import('../../src/client/ui-model/hud-command-actions.ts')
    const { VitalStatSmoother113c } = await import('../../src/client/ui/globes.ts')
    const { CLASSIC_QUEST_TAB_LAYOUT } = await import('../../src/client/ui/panels/panel-layout-constants.ts')
    const { drawLeftDockPanelImpl } = await import('../../src/client/ui/panels/left-dock-renderer.ts')

    // B-I2 / B-R2-I2 / Ch-R2-I1: live clientUnitToMonsterTargetInfo + syncHoveredMonsterTargetImpl
    // D2Client.dll 0x6FB70A6E..0x6FB70B21: only the 13 GOLD_BOSS_HCIDX_113C IDs render gold with flags=0;
    // Putrid Defilers 546..550, baalcrabstairs 559, and unflagged Andariel 156 stay white; 156 with 0x08 is gold.
    const bossWorld = new ClientWorld()
    const bossHud = new HudManager()
    const bossModel = new HudModel({ world: bossWorld, hudManager: bossHud, onCommand: () => {} })
    for (const whiteBossId of [156, 250, 256, 267, 365, 526, 546, 547, 548, 549, 550, 559]) {
      bossWorld.apply({ type: 'UnitAssign', unit: { unitType: 'monster', id: 1000 + whiteBossId, classId: whiteBossId, x: 100, y: 100, mode: 1, lifePct: 128, flags: 0 } } as any)
      const u = bossWorld.getUnit('monster', 1000 + whiteBossId)!
      const info = clientUnitToMonsterTargetInfo(u, 0)
      expect(resolveMonsterTitleAndColor(info, 'en').titleColor).toBe('white')
      expect(buildMonsterHoverSubtext(info, 'en').line1Colored.includes('ÿc4')).toBe(false)
      ;(bossModel as any).hoveredMonsterId = 1000 + whiteBossId
      syncHoveredMonsterTargetImpl(bossModel)
      if (whiteBossId === 559) {
        // MonStats.txt: baalcrabstairs (559) has killable=0, skipped by hover bar at 0x6FB708A3.
        expect(bossHud.targetMonster).toBeNull()
      } else {
        expect(bossHud.targetMonster).not.toBeNull()
        expect(resolveMonsterTitleAndColor(bossHud.targetMonster!, 'en').titleColor).toBe('white')
      }
    }
    bossWorld.apply({ type: 'UnitAssign', unit: { unitType: 'monster', id: 2156, classId: 156, x: 100, y: 100, mode: 1, lifePct: 128, flags: 0x08 } } as any)
    expect(resolveMonsterTitleAndColor(clientUnitToMonsterTargetInfo(bossWorld.getUnit('monster', 2156)!, 0), 'en').titleColor).toBe('gold')
    for (const goldBossId of GOLD_BOSS_HCIDX_113C) {
      bossWorld.apply({ type: 'UnitAssign', unit: { unitType: 'monster', id: 3000 + goldBossId, classId: goldBossId, x: 100, y: 100, mode: 1, lifePct: 128, flags: 0 } } as any)
      expect(resolveMonsterTitleAndColor(clientUnitToMonsterTargetInfo(bossWorld.getUnit('monster', 3000 + goldBossId)!, 0), 'en').titleColor).toBe('gold')
    }
    expect(buildMonsterHoverSubtext({ name: 'Fallen', hp: 10, maxHp: 10, rank: 'minion', isDemon: true }, 'en').line1).toBe('Demon Minion')
    expect(buildMonsterHoverSubtext({ name: 'Fallen', hp: 10, maxHp: 10, rank: 'normal', isDemon: true, subType: 'Raises Fallen' }, 'en').line1).toBe('Demon Raises Fallen')
    expect(getNpcPixHeight113c(148)).toBe(80)
    expect(getNpcPixHeight113c(152)).toBe(96)
    expect(getNpcPixHeight113c(408)).toBe(128)
    expect(getNpcPixHeight113c(251)).toBe(144)

    // B-I4: /framerate while compact toggles OFF (0x6FB0A5E0); compact vs full overlay differs; soundchaosdebug toggles
    const hud = new HudManager()
    const world = new ClientWorld()
    const sent: any[] = []
    const host: any = {
      world,
      hudManager: hud,
      hudModel: { syncFromWorld() {} },
      persistedPlayersCount: null,
      appliedPersistedPlayersForGame: false,
      chatInputHistory: [],
      chatInputHistoryIndex: 0,
      dispatchCommand: (c: any) => sent.push(c),
    }
    hud.showFps = true
    hud.fpsMode = 'compact'
    submitSessionChatInput(host, '/framerate', 1000)
    expect(hud.showFps).toBe(false)
    submitSessionChatInput(host, '/framerate', 2000)
    expect(hud.showFps).toBe(true)
    expect(hud.fpsMode).toBe('full')
    const fpsLines: string[] = []
    const fakeFont = {
      measureText: () => 20,
      drawText: (_c: unknown, t: string) => { fpsLines.push(t) },
    }
    ;(hud as any).font = fakeFont
    renderChatOverlay(hud, {} as never, 800, 2000)
    expect(fpsLines.some((l) => l.includes('Skip'))).toBe(true)
    expect(fpsLines.some((l) => l.includes('Video:'))).toBe(true)
    expect(fpsLines.some((l) => l.startsWith('GFX Memory->'))).toBe(true)
    fpsLines.length = 0
    hud.fpsMode = 'compact'
    renderChatOverlay(hud, {} as never, 800, 2000)
    // D2Client.dll 0x6FB0AA21..0x6FB0ABD8: both /fps and /framerate render the top-row trio
    // (`%d FPS  %d Skip`, `Ping: %d`, `Video: %s`); only /framerate (`full`) emits extended rows.
    expect(fpsLines).toEqual(['0 FPS  0 Skip', 'Ping: 0', 'Video: WebGL2'])

    // B-R2-I3: soundchaosdebug fires strictly on gameTick % 3 === 0 in 0xB76..0x1230 (2934..4656),
    // and toggle-off stops only speech records + speechStreamer (leaving unrelated SFX untouched).
    const audio = new AudioRuntime113c()
    const playedChaos: number[] = []
    const origPlayById = (audio as any).playBySoundId.bind(audio)
    ;(audio as any).playBySoundId = (id: number) => {
      playedChaos.push(id)
      return origPlayById(id)
    }
    expect(audio.toggleSoundChaosDebug()).toBe(true)
    audio.soundTick(0)
    audio.soundTick(1)
    audio.soundTick(2)
    audio.soundTick(3)
    expect(playedChaos).toHaveLength(2)
    for (const id of playedChaos) {
      expect(id).toBeGreaterThanOrEqual(0x0b76)
      expect(id).toBeLessThanOrEqual(0x1230)
    }
    const records = (audio as any).records
    const sfxRec = { id: 10, state: 1, stop: false, fading: false }
    const speechRec = { id: 0x0c00, state: 1, stop: false, fading: false }
    const origStopWithFade = records.stopWithFade.bind(records)
    const stoppedIds: number[] = []
    records.stopWithFade = (r: { id: number; stop: boolean }) => {
      stoppedIds.push(r.id)
      r.stop = true
      return origStopWithFade(r)
    }
    records.active.push(sfxRec, speechRec)
    let stopSpeechCalls = 0
    const origStopSpeech = audio.stopSpeech.bind(audio)
    audio.stopSpeech = () => {
      stopSpeechCalls += 1
      origStopSpeech()
    }
    expect(audio.toggleSoundChaosDebug()).toBe(false)
    expect(stoppedIds).toEqual([0x0c00])
    expect(sfxRec.stop).toBe(false)
    expect(speechRec.stop).toBe(true)
    expect(stopSpeechCalls).toBe(1)

    // B-I5 / Ch-R2-M2: foreign pet (classId 338 Act 2 merc, not Dummy 271) fails closed without partyMemberIds;
    // Decoy requires state 0x25; allied 0x25 -> ownPet
    const pet = { classId: 338, worldX: 0, worldY: 0, mode: 1, lifePct: 128, isCorpse: false, flags: 0, ownerType: 'player' as const, ownerId: 20, name: 'M' }
    expect(classifyAutomapMonsterMarker(pet, false, true, 10)).toBeNull()
    expect(classifyAutomapMonsterMarker({ ...pet, classId: 356 }, false, true, 10, new Set([10]))).toBeNull()
    expect(classifyAutomapMonsterMarker({ ...pet, classId: 356, states: new Set([0x25]) }, false, true, 10, new Set([10, 20]))?.kind).toBe('ownPet')

    // B-I5: AutomapView skips corpse when owner or localId is undefined
    const { AutomapView } = await import('../../src/client/automap/automap-view.ts')
    const av = new AutomapView()
    const snap = av.buildSnapshot([
      { kind: 'player', id: 99, mode: 17, x: 10, y: 10, isLocalPlayer: false, name: 'UnknownCorpse' },
    ] as never)
    expect(snap.entityDots).toEqual([])

    // B-I6: HudManager autoMapPos / showPartyPortraits mapping -> computeAutomapViewport
    const { computeAutomapViewport } = await import('../../src/client/ui/minimap.ts')
    hud.autoMapPos = 1
    hud.showPartyPortraits = true
    expect(computeAutomapViewport(800, 600, true, false, false, 0, 0, hud.autoMapPos, hud.showPartyPortraits ? 0 : 2)).toMatchObject({ vpX: 0, vpY: 0x60 })
    hud.showPartyPortraits = false
    expect(computeAutomapViewport(800, 600, true, false, false, 0, 0, hud.autoMapPos, hud.showPartyPortraits ? 0 : 2)).toMatchObject({ vpX: 0, vpY: 0 })

    // B-I7 / Ch-R2-I2: Sewer Stairs (366) dynamic automap reveal on mode 2 in non-town levelId 80
    expect(resolveDynamicAutomapObjectCell113c(366, 0, 80, 100, 100)).toBeNull()
    const revealed = resolveDynamicAutomapObjectCell113c(366, 2, 80, 100, 100)
    expect(revealed?.cellNo).toBe(223)
    expect(resolveDynamicAutomapObjectCell113c(366, 2, 80, 100, 100, [revealed!])).toBeNull()
    const objects: any[] = []
    let invalidations = 0
    const stairsUnits = [{ unitKind: 'object', classId: 366, mode: 2, subX: 100, subY: 100 }]
    expect(syncDynamicAutomapObjectCells113c(stairsUnits, 80, objects, () => { invalidations += 1 })).toBe(1)
    expect(syncDynamicAutomapObjectCells113c(stairsUnits, 80, objects, () => { invalidations += 1 })).toBe(0)
    expect(invalidations).toBe(1)
    expect(objects[0]).toMatchObject({ cellNo: 223, cellX: 20, cellY: 20 })
    const { Minimap } = await import('../../src/client/ui/minimap.ts')
    const mm = new Minimap()
    const seen = new Uint8Array(64 * 64)
    seen[20 * 64 + 20] = 1
    const kLevel = { cellsX: 64, cellsY: 64, preRevealTown: false } as any
    expect((mm as any).isAutomapCellRevealed(kLevel, seen, objects[0])).toBe(true)
    expect((mm as any).isAutomapCellRevealed(kLevel, seen, { ...objects[0], preRevealed: undefined })).toBe(true)

    // B-I8: pendingAllocationLock set on allocateSkillImpl, cleared on S2C 0x21; socket label left-aligned
    const model = new HudModel({ world, hudManager: hud, onCommand: (c: any) => sent.push(c) })
    world.apply({ type: 'UnitAssign', isSelf: true, unit: { unitType: 'player', id: 1, classId: 1, name: 'S', x: 10, y: 10 } } as any)
    allocateSkillImpl(model, 36, 1)
    expect(hud.skillTree.pendingAllocationLock).toBe(true)
    world.apply({ type: 'SkillList', source: 0x21, unitId: 1, unitType: 0, skills: [{ skillId: 36, baseLevel: 1, level: 1, bonus: 0 }] } as any)
    model.syncFromWorld()
    expect(hud.skillTree.pendingAllocationLock).toBe(false)
    expect(hud.simFrame).toBe(world.frameCount) // B-I9

    const aligns: string[] = []
    const stp = new SkillTreePanel('sor')
    stp.visible = true
    const fbNode = stp.getSkillTree().find((n) => n.skillId === 36)!
    stp.activeTab = fbNode.tab
    stp.hardPoints.set(36, 2)
    stp.showBasePlusBonusSkills = false
    const stCtx = { save() {}, restore() {}, fillRect() {}, drawImage() {}, fillStyle: '', globalAlpha: 1 } as unknown as CanvasRenderingContext2D
    stp.draw(stCtx, { borderRightImg: null, skillTabsImg: null, buySellBtnImg: null } as never, {
      measureText: () => 8,
      drawText: (_c: unknown, text: string, _x: number, _y: number, opts?: { align?: string }) => {
        if (text === '2' && opts?.align) aligns.push(opts.align)
      },
    } as never)
    expect(aligns).toContain('left')

    // B-I9 & Ch-M3: VitalStatSmoother113c unsupported statId -> 0, resetVitalSmoothers clears state
    const smoother = new VitalStatSmoother113c()
    expect(smoother.sample(99 as never, 500, 1000, 5)).toBe(0)
    hud.globes.smoother.sample(6, 25600, 25600, 5)
    hud.resetVitalSmoothers()
    expect(hud.globes.smoother.sample(6, 12800, 25600, 6)).toBe(12800)

    // B-I10 / Ch-R2-M1: syncBeltHotkeyLabels reflects configured keybindings; unbound slot -> '' in ENG and CHI
    const baseKb = hud.getActiveKeyBindings()
    hud.configureEscapeMenuSettings({
      getSettings: () => ({
        keyBindings: {
          ...baseKb,
          useBeltSlot1: { primary: 'KeyQ', secondary: null },
          useBeltSlot2: { primary: null, secondary: null },
        },
      }),
    })
    expect(hud.beltHotkeyLabels[0]).toBe('Q')
    expect(hud.beltHotkeyLabels[1]).toBe('')
    hud.setLang('CHI')
    hud.syncBeltHotkeyLabels()
    expect(hud.beltHotkeyLabels[1]).toBe('')
    hud.setLang('ENG')

    // B-I11 & A-I7: npcSpeech suppresses only 'npc'/'object', not 'player'/'warp'; non-overlapping HP bar; multi-line waypoint
    const labelCalls: { text: string }[] = []
    const rectFills: string[] = []
    const ovNoop = (): void => {}
    const ovBase: Record<string, unknown> = {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      fillRect() { rectFills.push(String(ovBase.fillStyle)) },
      measureText: () => ({ width: 20 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
      // Explicit no-op stubs for every other 2D-context member renderHudFrame reads in this scenario.
      // A member missing from this list is `undefined`, so a new context call fails the test loudly.
      arc: ovNoop,
      beginPath: ovNoop,
      clearRect: ovNoop,
      clip: ovNoop,
      closePath: ovNoop,
      drawImage: ovNoop,
      fill: ovNoop,
      fillText: ovNoop,
      lineTo: ovNoop,
      moveTo: ovNoop,
      rect: ovNoop,
      resetTransform: ovNoop,
      restore: ovNoop,
      rotate: ovNoop,
      save: ovNoop,
      scale: ovNoop,
      setLineDash: ovNoop,
      setTransform: ovNoop,
      stroke: ovNoop,
      strokeRect: ovNoop,
      strokeText: ovNoop,
      transform: ovNoop,
      translate: ovNoop,
    }
    const ovCtx = ovBase as unknown as CanvasRenderingContext2D
    const ovHud = new HudManager()
    ovHud.enableIdleThrottle = false
    ovHud.tradeHallMode = true
    ;(ovHud.worldPanels as any).drawNpcMenu = () => {}
    ;(ovHud.worldPanels as any).drawNpcSpeech = () => {}
    ;(ovHud as any).ctx = ovCtx
    ;(ovHud as any).font = {
      measureText: (t: string) => t.length * 6,
      drawText: (_c: unknown, text: string) => { labelCalls.push({ text }) },
    }
    ;(ovHud.worldPanels as any).npcSpeech = { text: 'talking' }
    ovHud.hoveredNpcLabel = { text: 'Akara', screenX: 200, screenY: 200, category: 'npc' }
    renderHudFrame(ovHud, 1000)
    expect(labelCalls.some((l) => l.text === 'Akara')).toBe(false)
    labelCalls.length = 0
    rectFills.length = 0
    ovHud.hoveredNpcLabel = { text: 'Rival', screenX: 200, screenY: 200, hpRatio128: 64, category: 'player' }
    renderHudFrame(ovHud, 1001)
    expect(labelCalls.some((l) => l.text === 'Rival')).toBe(true)
    expect(rectFills).toContain('rgba(92, 0, 0, 0.5)')
    expect(rectFills).not.toContain('rgba(130, 20, 20, 0.78)')
    labelCalls.length = 0
    ;(ovHud.worldPanels as any).npcSpeech = null
    ovHud.hoveredNpcLabel = { text: 'Waypoint \nRogue Encampment', screenX: 200, screenY: 200, category: 'object' }
    renderHudFrame(ovHud, 1002)
    expect(labelCalls.map((l) => l.text)).toContain('Waypoint ')
    expect(labelCalls.map((l) => l.text)).toContain('Rogue Encampment')

    // B-I12: Classic quest tabs use 78x30 questTabsClassicImg when loaded, fallback 63x31 otherwise
    expect(CLASSIC_QUEST_TAB_LAYOUT).toMatchObject({ frameWidth: 78, height: 30, offsets: [0x05, 0x52, 0x9f, 0xec] })
    const wp = hud.worldPanels
    wp.gameExpansion = false
    const drawWidths: number[] = []
    const qCtx = {
      fillStyle: '',
      save() {},
      restore() {},
      fillRect() {},
      drawImage: (_img: unknown, _sx?: number, _sy?: number, sw?: number) => {
        if (typeof sw === 'number') drawWidths.push(sw)
      },
    } as unknown as CanvasRenderingContext2D
    const dummyImg = { complete: true, naturalWidth: 624, naturalHeight: 30, width: 624, height: 30 } as HTMLImageElement
    drawLeftDockPanelImpl.call(wp, qCtx, 'quest', {
      questTabsImg: dummyImg,
      questTabsClassicImg: dummyImg,
      questsAtlasImg: dummyImg,
      questSocketsImg: dummyImg,
      questLastImg: dummyImg,
    } as never, fakeFont as never)
    expect(drawWidths).toContain(78)
    drawWidths.length = 0
    drawLeftDockPanelImpl.call(wp, qCtx, 'quest', {
      questTabsImg: dummyImg,
      questTabsClassicImg: null,
      questsAtlasImg: dummyImg,
      questSocketsImg: dummyImg,
      questLastImg: dummyImg,
    } as never, fakeFont as never)
    expect(drawWidths).toContain(63)

    // Ch-B5: BNCS whisper formatting works without throwing
    expect(formatInGameBncsChatEvent113c(0x04, 'Hero*acct', 'hello', 'ENG')).toMatchObject({ color: 2 })
    expect(formatInGameBncsChatEvent113c(0x0a, 'Hero*acct', 'hello', 'ENG')).toMatchObject({ color: 2 })
  })

  it('A-R2-I1, A-R2-I2, B-R2-I1 & Ch-R2-M3: pendingTradeModal popup, tracked monster reset on game init/clear, chat policy open/close, nowMs guard', async () => {
    const { UI_113C } = await import('../../src/client/ui/ui-policy-113c.ts')
    const { OnlineSession } = await import('../../src/client/session/online-session.ts')

    // A-R2-I1 & B-R2-I1: trade.pendingModal sets popupActive, blocking chat unless messageLog (0x18) is open
    const hud = new HudManager()
    expect(hud.getUiOpenContext113c(5000).popupActive).toBe(false)
    hud.trade = { pendingModal: 'wait' }
    expect(hud.getUiOpenContext113c(5000).popupActive).toBe(true)
    expect(hud.requestOpenChatInput113c(5000)).toBe(false)
    hud.leftPanel = 'msg'
    expect(hud.requestOpenChatInput113c(5000)).toBe(true)
    hud.leftPanel = 'none'
    hud.trade = { pendingModal: 'request' }
    expect(hud.getUiOpenContext113c(5000).popupActive).toBe(true)
    expect(hud.requestOpenChatInput113c(5000)).toBe(false)
    hud.trade = null
    ;(hud.worldPanels as any).npcSpeech = { text: 'hello' }
    expect(hud.requestOpenChatInput113c(5000)).toBe(false)
    ;(hud.worldPanels as any).npcSpeech = null
    // 100 ms reopen guard honored with caller-supplied nowMs
    hud.armUiReopenGuard113c(5000)
    expect(hud.requestOpenChatInput113c(5050)).toBe(false)
    expect(hud.requestOpenChatInput113c(5100)).toBe(true)
    // Policy close of UI_113C.chat clears chatInputOpen + chatInputText and triggers onCloseChatInput
    let closeCalls = 0
    hud.onCloseChatInput = () => { closeCalls += 1 }
    hud.chatInputOpen = true
    hud.chatInputText = 'draft'
    hud.applyUiPolicyClosesForExternal113c([UI_113C.chat])
    expect(hud.chatInputOpen).toBe(false)
    expect(hud.chatInputText).toBe('')
    expect(closeCalls).toBe(1)

    // A-R2-I2: OnlineSession resetForGameInit & clearActiveGameWorldState & hud-world-sync frame wrap reset tracked monsters
    const world = new ClientWorld()
    const model = new HudModel({ world, hudManager: hud, onCommand: () => {} })
    const makeFakeSession = () => ({
      world,
      hudManager: hud,
      hudModel: model,
      commandMapper: { resetInputState() {}, assists: { resetForNewGame() {} } },
      settingsStore: { get: () => ({}) },
      weather: { onGameInit() {} },
      audioRuntime: { gameInit() {} },
      questFx: { resetForNewGame() {} },
      knownAreaIds: new Set<number>([1]),
      c2sDedupe: { reset() {} },
      restoreWhisperTargetsToWorld() {},
      syncAudioSkillPacks() {},
      predictor: { setPosition() {} },
      interpolator: { clear() {} },
    })
    ;(model as any).lastHoveredMonsterClassId = 42
    ;(model as any).lastDefenseMonsterClassId = 42
    hud.soundChaosDebug = true
    ;(OnlineSession.prototype as any).resetForGameInit.call(makeFakeSession())
    expect((model as any).lastHoveredMonsterClassId).toBe(0x13)
    expect((model as any).lastDefenseMonsterClassId).toBe(0x13)
    expect(hud.soundChaosDebug).toBe(false)

    ;(model as any).lastHoveredMonsterClassId = 99
    ;(model as any).lastDefenseMonsterClassId = 99
    hud.soundChaosDebug = true
    ;(OnlineSession.prototype as any).clearActiveGameWorldState.call(makeFakeSession())
    expect((model as any).lastHoveredMonsterClassId).toBe(0x13)
    expect((model as any).lastDefenseMonsterClassId).toBe(0x13)
    expect(hud.soundChaosDebug).toBe(false)

    ;(model as any).lastHoveredMonsterClassId = 55
    hud.simFrame = 120
    ;(world as any).frameCount = 0
    model.syncFromWorld()
    expect((model as any).lastHoveredMonsterClassId).toBe(0x13)

    // Ch-R2-M3: CommandMapper passes caller nowMs into isChatOrMenuOpenBlocked113c
    const { CommandMapper } = await import('../../src/client/input/command-mapper.ts')
    let toggledChat = 0
    let openedEsc = 0
    hud.armUiReopenGuard113c(10000)
    const mapper = new CommandMapper({
      world,
      hudManager: hud,
      sendCommand: () => {},
      onToggleChatInput: () => { toggledChat += 1 },
      onEscapeMenu: () => { openedEsc += 1 },
    } as any)
    mapper.handleKeyDown({ key: 'Enter', code: 'Enter', preventDefault() {} } as any, 10050)
    mapper.handleKeyDown({ key: 'Escape', code: 'Escape', preventDefault() {} } as any, 10050)
    expect(toggledChat).toBe(0)
    expect(openedEsc).toBe(0)
  })

  it('R3-I1 & R3-I2: renderSceneSourceFrame uses level-local sub-tiles on shifted DRLG levels for Sewer Stairs (366) and warp hover distance', async () => {
    const { ClientWorldSceneSource } = await import('../../src/client/view/scene-source.ts')
    const { renderSceneSourceFrame } = await import('../../src/client/scene/world-renderer.ts')
    const { getTblLang, lookupTbl } = await import('../../src/client/i18n/lang.ts')

    // R3-I1 (#54, D2Client.dll 0x6FB11D91..0x6FB11DFB): ClientWorldSceneSource shifts units by
    // subOrigin (5000, 5000) -> local (100, 100); renderSceneSourceFrame must NOT subtract it again.
    const makeLevelView = (areaId: number, act: number, subOriginX: number, subOriginY: number): any => ({
      key: `l${areaId}`,
      areaId,
      levelId: areaId,
      act,
      subOriginX,
      subOriginY,
      originX: subOriginX,
      originY: subOriginY,
      tileOriginX: Math.trunc(subOriginX / 5),
      tileOriginY: Math.trunc(subOriginY / 5),
      isoOriginX: 2000,
      isoOriginY: 1000,
      width: 64,
      height: 64,
      cellsX: 64,
      cellsY: 64,
      floors: [],
      shadows: [],
      lowerWalls: [],
      upperWalls: [],
      roofs: [],
      walls: [],
      rooms: [],
      walkGrid: null,
      automap: { floors: [], walls: [], objects: [], extras: [] },
      markers: [],
    })
    const kurastView = makeLevelView(80, 2, 5000, 5000)
    const stairsSource = new ClientWorldSceneSource((() => ({
      tick: 1,
      actId: 3,
      levelId: 80,
      levelView: kurastView,
      neighbourLevelViews: [],
      playerSubX: 5100,
      playerSubY: 5100,
      playerUnitId: 1,
      leftPanelOpen: false,
      rightPanelOpen: false,
      units: [
        { id: 1, kind: 'player', classId: 1, x: 5100, y: 5100, mode: 5, lifePct: 128, isLocalPlayer: true, name: 'Me' },
        { id: 50, kind: 'object', classId: 366, x: 5100, y: 5100, mode: 2, lifePct: 0, name: 'Sewers' },
      ],
    })) as any)
    const runStairsFrame = (automapObjects: any[]): number => {
      let invalidations = 0
      // Explicit no-op stubs for every renderer member renderSceneSourceFrame reads in this scenario.
      const stubRenderer = {
        pixelScale: 1,
        begin() {},
        end() {},
        flush() {},
        setLighting() {},
      }
      renderSceneSourceFrame({
        source: stairsSource,
        renderer: stubRenderer,
        minimap: {
          visible: true,
          autoMapPos: 0,
          lastRenderStats: { warpLabels: [] },
          reveal() {},
          draw() {},
          invalidateSpatialIndex() { invalidations += 1 },
        },
        automapView: {
          getMode: () => 'fog',
          syncActiveLevel() {},
          getCurrentAreaId: () => 80,
          buildMinimapLevel: () => ({
            areaId: 80,
            originX: 2000,
            originY: 1000,
            cellsX: 64,
            cellsY: 64,
            automap: { floors: [], walls: [], objects: automapObjects, extras: [] },
          }),
        },
      } as any)
      return invalidations
    }
    const dynamicObjects: any[] = []
    expect(runStairsFrame(dynamicObjects)).toBe(1)
    expect(dynamicObjects).toHaveLength(1)
    expect(dynamicObjects[0]).toMatchObject({
      cellNo: 223,
      cellX: 20,
      cellY: 20,
      xPixel: 1,
      yPixel: 157,
      preRevealed: true,
    })
    // Second frame deduplicates against the inserted entry
    expect(runStairsFrame(dynamicObjects)).toBe(0)
    expect(dynamicObjects).toHaveLength(1)
    // Deduplicates against a pre-existing static automap entry at the local position
    const staticObjects: any[] = [{ cellNo: 223, cellX: 20, cellY: 20, xPixel: 1, yPixel: 157 }]
    expect(runStairsFrame(staticObjects)).toBe(0)
    expect(staticObjects).toHaveLength(1)

    // R3-I2 (#64, D2Client.dll 0x6FB70D5A..0x6FB70D6E): warpDist compares playerLocalSubTile against
    // level-local u.subX/u.subY so shifted DRLG levels do not cull nearby warp hover labels.
    const bloodMoorView = makeLevelView(2, 0, 4900, 4900)
    let warpWorldX = 4952
    let warpWorldY = 4950
    let warpId = 70
    const innerWarpSource = new ClientWorldSceneSource((() => ({
      tick: 2,
      actId: 1,
      levelId: 2,
      levelView: bloodMoorView,
      neighbourLevelViews: [],
      playerSubX: 4950,
      playerSubY: 4950,
      playerUnitId: 1,
      leftPanelOpen: false,
      rightPanelOpen: false,
      units: [
        { id: 1, kind: 'player', classId: 1, x: 4950, y: 4950, mode: 5, lifePct: 128, isLocalPlayer: true, name: 'Me' },
        { id: warpId, kind: 'warp', classId: 0, toLevelId: 8, x: warpWorldX, y: warpWorldY, mode: 0, lifePct: 0, isHovered: true, name: 'Den of Evil' },
      ],
    })) as any)
    const warpHud = new HudManager()
    warpHud.render = () => {}
    const expectedDenLabel = lookupTbl('string#5086', getTblLang()) ?? 'Den of Evil'
    renderSceneSourceFrame({
      source: innerWarpSource,
      hudManager: warpHud,
      denQuestAvailable: true,
    } as any)
    expect(warpHud.hoveredNpcLabel).toMatchObject({ category: 'warp', text: expectedDenLabel })

    // Far warp (local delta (80, 80), hypot ~ 113.1 > 100) kept past frustum cull is still culled by warpDist
    warpId = 71
    warpWorldX = 5030
    warpWorldY = 5030
    const wideWarpSource = {
      getLevelView: () => innerWarpSource.getLevelView(),
      buildFrameSnapshot: () => innerWarpSource.buildFrameSnapshot(2500),
      buildLightingInputs: (p: any) => innerWarpSource.buildLightingInputs(p),
    }
    const farSnap = renderSceneSourceFrame({
      source: wideWarpSource,
      hudManager: warpHud,
      denQuestAvailable: true,
    } as any)
    expect(farSnap.entities.unitDrawables.some((u) => u.unitId === 71)).toBe(true)
    expect(warpHud.hoveredNpcLabel).toBeNull()
  })

  it('R5-I1: rapid party -> escapeMenu toggle succeeds via direct toggle (0x6FB16200) while keyboard Escape open still obeys 100 ms guard (0x6FB1599C) and close bypasses it (0x6FAEC892)', async () => {
    const { CommandMapper } = await import('../../src/client/input/command-mapper.ts')
    const { createControlBarReleaseCallbacks } = await import('../../src/client/ui/hud-input-router.ts')
    const world = new ClientWorld()
    const hud = new HudManager()
    const model = new HudModel({ world, hudManager: hud, onCommand: () => {} })

    // Synchronous loop matching verify-browser-multires-e2e.ts:801-811: closing 'party' arms the
    // 100 ms 0x6FBAAD50 guard (0x6FAEC0EA / 0x6FB724FF), and immediately toggling 'escapeMenu'
    // through direct togglePanel / mini-panel Menu button (0x6FB16200) still opens it.
    const toggled: string[] = []
    for (const p of ['inventory', 'character', 'skillTree', 'questLog', 'party', 'escapeMenu']) {
      const before = Boolean((model.getSnapshot().panels as Record<string, boolean>)[p])
      model.togglePanel(p)
      const after = Boolean((model.getSnapshot().panels as Record<string, boolean>)[p])
      if (after !== before) toggled.push(p)
      if ((model.getSnapshot().panels as Record<string, boolean>)[p]) {
        model.togglePanel(p)
      }
    }
    expect(toggled).toEqual(['inventory', 'character', 'skillTree', 'questLog', 'party', 'escapeMenu'])
    expect(hud.worldPanels.escapeMenuOpen).toBe(false)

    // Keyboard Escape (0x6FAEC880 -> 0x6FB1599C) is STILL blocked for 100 ms after closing Party
    const t0 = performance.now()
    hud.toggleLeftPanel('party')
    hud.toggleLeftPanel('party')
    expect(hud.leftPanel).toBe('none')
    expect(hud.isChatOrMenuOpenBlocked113c(t0 + 20)).toBe(true)
    const mapper = new CommandMapper({
      world,
      hudManager: hud,
      hudModel: model,
      sendCommand: () => {},
    } as any)
    mapper.handleKeyDown({ key: 'Escape', code: 'Escape', preventDefault() {} } as any, t0 + 20)
    expect(hud.worldPanels.escapeMenuOpen).toBe(false)

    // Mini-panel Menu button (0x6FB16200..0x6FB1622B) opens immediately even during the 100 ms guard,
    // re-arms the guard, and pressing Escape while gameMenu is ALREADY open closes it immediately (0x6FAEC892 -> 0x6FB156B0)
    const cbs = createControlBarReleaseCallbacks(hud)
    cbs.onMiniPanelAction('menu')
    expect(hud.worldPanels.escapeMenuOpen).toBe(true)
    expect(hud.isChatOrMenuOpenBlocked113c(performance.now() + 10)).toBe(true)
    mapper.handleKeyDown({ key: 'Escape', code: 'Escape', preventDefault() {} } as any, performance.now() + 10)
    expect(hud.worldPanels.escapeMenuOpen).toBe(false)

    // npcSpeech STILL blocks toggleEscapeMenu() (0x6FB15A12)
    ;(hud.worldPanels as any).npcSpeech = { text: 'stay awhile' }
    expect(hud.toggleEscapeMenu()).toBe(false)
    ;(hud.worldPanels as any).npcSpeech = null
  })
})
