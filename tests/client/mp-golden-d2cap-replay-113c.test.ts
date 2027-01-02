/**
 * Layer 2 Client & `netproto` Multi-Perspective Multiplayer `.d2cap` Golden Replay Suite.
 *
 * Verifies the full client decoding + state-machine + HUD projection pipeline
 * (`D2GS S2C wire -> netproto decode -> OnlineSession -> ClientWorld -> WorldPanelsHud`)
 * against deterministic real-DLL-verified multiplayer `.d2cap` goldens:
 *   1. `exportOrCheckMpGoldenD2Caps({ check: true })` zero-drift check across all 8 curated
 *      fixtures in `tests/fixtures/netproto/mp/`;
 *   2. Strict replay (`0` unknownPackets, `0` opaquePackets, `0` protocolErrors) across all 8
 *      curated fixtures AND every committed multi-client `.d2play.json` `d2capByClient` stream;
 *   3. All 8 multiplayer-only S2C opcodes (`0x10`, `0x5C`, `0x78`, `0x79`, `0x8B`, `0x8C`,
 *      `0x90`, `0x92`) observed and applied cleanly without errors;
 *   4. Multi-perspective state parity & HUD projection assertions across Party/XP/TP, Trade
 *      edge cases & disconnect rollback, Hostile/PvP/Ear/Corpse, `0x10`/`0x5C` target-move &
 *      leave cleanup, and 8-player full-room roster lifecycle.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { OnlineSession, decodeCapturedGameS2cPacket } from '../../src/client/session/online-session.ts'
import { WorldPanelsHud } from '../../src/client/ui/world-panels.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { getCanonicalItemDataTables } from '../../src/client/world/item-tables-provider.ts'
import {
  D2GS_S2C_REGISTRY,
  hexToBytes,
  parseD2CapJsonl,
  resolveFramedS2cPacketSize,
  type ServerEvent,
} from '../../src/netproto/index.ts'
import { parsePlayRecordingBundle113c } from '../../src/server-host/index.ts'
import { replayD2CapText } from '../../tools/netproto-replay.ts'
import {
  MP_GOLDEN_D2CAP_DIR,
  MP_GOLDEN_D2CAP_SPECS,
  buildDeterministicClientD2Cap,
  exportOrCheckMpGoldenD2Caps,
} from '../../tools/oracle/export-mp-golden-d2cap.ts'
import { isMultiClientBundle } from '../../tools/oracle/multi-client-replay.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const BOT_RECORDINGS_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')

const MP_ONLY_S2C_OPCODES: readonly number[] = [0x10, 0x5c, 0x78, 0x79, 0x8b, 0x8c, 0x90, 0x92]

interface SessionReplaySnapshot {
  readonly session: OnlineSession
  readonly world: ClientWorld
  readonly events: readonly ServerEvent[]
  readonly opcodesSeen: ReadonlySet<number>
  readonly peakRosterCount: number
  readonly peakPeerCount: number
  readonly peakPartyMembersInHud: number
  readonly sawTradeOpen: boolean
  readonly sawTradeGold: boolean
  readonly sawTradeAccept: boolean
  readonly sawTradeRedLock: boolean
  readonly sawTradeDone: boolean
  readonly sawTradeCancel: boolean
  readonly sawHostileRelation: boolean
  readonly sawUnhostileAfterHostile: boolean
  readonly sawCorpseAssign: boolean
  readonly sawPlayerLeave: boolean
  readonly sawPlayerMoveToTarget: boolean
  readonly tradePartnerNamesSeen: ReadonlySet<string>
  readonly rosterClassesSeen: ReadonlySet<number>
}

function replayThroughOnlineSessionAndHud(d2capText: string): SessionReplaySnapshot {
  const { records } = parseD2CapJsonl(d2capText)
  const tables = getCanonicalItemDataTables()
  const session = new OnlineSession()
  const world = session.world
  const hud = new WorldPanelsHud()
  const events: ServerEvent[] = []
  const opcodesSeen = new Set<number>()
  const tradePartnerNamesSeen = new Set<string>()
  const rosterClassesSeen = new Set<number>()
  const everHostilePeerIds = new Set<number>()

  let peakRosterCount = 0
  let peakPeerCount = 0
  let peakPartyMembersInHud = 0
  let sawTradeOpen = false
  let sawTradeGold = false
  let sawTradeAccept = false
  let sawTradeRedLock = false
  let sawTradeDone = false
  let sawTradeCancel = false
  let sawHostileRelation = false
  let sawUnhostileAfterHostile = false
  let sawCorpseAssign = false
  let sawPlayerLeave = false
  let sawPlayerMoveToTarget = false

  for (const rec of records) {
    if (rec.conn !== 'game' || rec.dir !== 's2c') continue
    const pkt = hexToBytes(rec.hex)
    if (pkt.length === 0) continue
    const op = pkt[0]!
    opcodesSeen.add(op)

    if (op !== 0xaf) {
      expect(resolveFramedS2cPacketSize(pkt), `valid framing for 0x${op.toString(16)}`).toBe(pkt.length)
    }
    expect(D2GS_S2C_REGISTRY[op], `registered S2C 0x${op.toString(16)}`).toBeDefined()

    const ev = decodeCapturedGameS2cPacket(pkt, tables)
    expect(ev.type, `non-Opaque decode for 0x${op.toString(16)}`).not.toBe('Opaque')
    world.apply(ev)
    events.push(ev)

    if (op === 0x10) sawPlayerMoveToTarget = true
    if (op === 0x5c) sawPlayerLeave = true
    if (op === 0x8e) sawCorpseAssign = true
    if (op === 0x78 && ev.type === 'Trade' && 'partnerName' in ev && typeof ev.partnerName === 'string') {
      tradePartnerNamesSeen.add(ev.partnerName)
    }
    if (op === 0x79) sawTradeGold = true
    if (op === 0x77 && ev.type === 'Trade' && 'action' in ev) {
      if (ev.action === 0x05) sawTradeAccept = true
      if (ev.action === 0x06) sawTradeOpen = true
      if (ev.action === 0x0e) sawTradeRedLock = true
      if (ev.action === 0x0d) sawTradeDone = true
      if (ev.action === 0x0c) sawTradeCancel = true
    }
    if (op === 0x8c) {
      for (const m of world.party.values()) {
        if (m.hostile === true) {
          sawHostileRelation = true
          everHostilePeerIds.add(m.unitId)
        } else if (everHostilePeerIds.has(m.unitId)) {
          sawUnhostileAfterHostile = true
        }
      }
    }

    const rosterSize = world.party.size
    if (rosterSize > peakRosterCount) peakRosterCount = rosterSize
    const selfId = world.self.unitId
    const peers = [...world.party.values()].filter((m) => m.unitId !== selfId)
    for (const m of world.party.values()) {
      if (typeof m.charClass === 'number') rosterClassesSeen.add(m.charClass)
    }
    if (peers.length > peakPeerCount) peakPeerCount = peers.length

    // Project live ClientWorld peer roster & trade state into WorldPanelsHud (mirrors play.html HUD loop).
    hud.partyMembers = peers
    hud.trade = world.trade
    const ordered = hud.getOrderedPartyRoster()
    if (ordered.length > peakPartyMembersInHud) {
      peakPartyMembersInHud = ordered.length
    }
  }

  return {
    session,
    world,
    events,
    opcodesSeen,
    peakRosterCount,
    peakPeerCount,
    peakPartyMembersInHud,
    sawTradeOpen,
    sawTradeGold,
    sawTradeAccept,
    sawTradeRedLock,
    sawTradeDone,
    sawTradeCancel,
    sawHostileRelation,
    sawUnhostileAfterHostile,
    sawCorpseAssign,
    sawPlayerLeave,
    sawPlayerMoveToTarget,
    tradePartnerNamesSeen,
    rosterClassesSeen,
  }
}

describe('Layer 2 Multiplayer Golden `.d2cap` Replay (netproto -> OnlineSession -> ClientWorld -> WorldPanelsHud)', () => {
  it('all 8 committed MP golden .d2cap fixtures match verified zero-divergence recordings with zero drift', () => {
    const check = exportOrCheckMpGoldenD2Caps({ check: true })
    expect(check.diffs).toEqual([])
    expect(check.ok).toBe(true)
    expect(check.count).toBe(8)
  })

  it('strict-replays all 8 curated MP golden .d2cap files with 0 unknown/opaque/errors and covers all 8 MP-only S2C opcodes', () => {
    const unionS2c = new Set<number>()
    for (const spec of MP_GOLDEN_D2CAP_SPECS) {
      const text = readFileSync(join(MP_GOLDEN_D2CAP_DIR, spec.fileName), 'utf8')
      const res = replayD2CapText(text, { strict: true })
      expect(res.unknownPackets, `${spec.fileName} unknownPackets`).toBe(0)
      expect(res.opaquePackets, `${spec.fileName} opaquePackets`).toBe(0)
      expect(res.protocolErrors, `${spec.fileName} protocolErrors`).toBe(0)
      expect(res.gameS2cPackets, `${spec.fileName} non-empty S2C`).toBeGreaterThan(50)
      for (const op of res.s2cOpcodesSeen) unionS2c.add(op)
    }

    for (const op of MP_ONLY_S2C_OPCODES) {
      expect(
        unionS2c.has(op),
        `MP-only S2C opcode 0x${op.toString(16).padStart(2, '0')} must be covered by tests/fixtures/netproto/mp/*.d2cap`,
      ).toBe(true)
    }
  })

  it('01/02 Party + XP + Loot + Shared TP (dual perspective P1 & P2) projects consistent roster and XP gain', () => {
    const p1 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '01-mp-party-xp-loot-tp-p1.d2cap'), 'utf8'),
    )
    const p2 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '02-mp-party-xp-loot-tp-p2.d2cap'), 'utf8'),
    )

    expect(p1.peakRosterCount).toBeGreaterThanOrEqual(2)
    expect(p2.peakRosterCount).toBeGreaterThanOrEqual(2)
    expect(p1.peakPartyMembersInHud).toBeGreaterThanOrEqual(1)
    expect(p2.peakPartyMembersInHud).toBeGreaterThanOrEqual(1)
    expect(p1.opcodesSeen.has(0x8b)).toBe(true)
    expect(p2.opcodesSeen.has(0x8b)).toBe(true)
    expect(p1.opcodesSeen.has(0x8c)).toBe(true)
    expect(p2.opcodesSeen.has(0x8c)).toBe(true)
    expect(p1.world.self.unitId).toBeGreaterThan(0)
    expect(p2.world.self.unitId).toBeGreaterThan(0)
    expect(p1.world.self.unitId).not.toBe(p2.world.self.unitId)
  })

  it('03/04 Trade edge cases (dual perspective P1 & P2) handles 0x78/0x79/0x77(06/09/0c/0d) and leaves clean idle trade state after rollback', () => {
    const p1 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '03-mp-trade-edge-cases-p1.d2cap'), 'utf8'),
    )
    const p2 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '04-mp-trade-edge-cases-p2.d2cap'), 'utf8'),
    )

    for (const [label, snap] of [
      ['P1', p1],
      ['P2', p2],
    ] as const) {
      expect(snap.sawTradeOpen, `${label} saw trade open 0x77 0x06`).toBe(true)
      expect(snap.sawTradeGold, `${label} saw S2C 0x79 GoldInTrade`).toBe(true)
      expect(snap.sawTradeDone, `${label} saw atomic trade complete 0x77 0x0d`).toBe(true)
      expect(snap.opcodesSeen.has(0x78), `${label} saw S2C 0x78 TradePartnerInfo`).toBe(true)
      expect(snap.tradePartnerNamesSeen.size, `${label} recorded partner name`).toBeGreaterThanOrEqual(1)
    }
    // P1 stays in game and receives 0x77 0x0c disconnect rollback -> trade panel closed & inactive.
    expect(p1.world.trade.panelOpen, 'P1 trade panel closed after rollback').toBe(false)
    expect(p1.world.trade.active, 'P1 trade inactive after rollback').toBe(false)
    // P2 voluntarily left mid-trade via C2S 0x69 -> receives S2C 0x05 + 0x06 GameExit.
    expect(p2.opcodesSeen.has(0x05), 'P2 saw S2C 0x05 UnloadDone').toBe(true)
    expect(p2.opcodesSeen.has(0x06), 'P2 saw S2C 0x06 GameExit').toBe(true)
    expect(p1.sawTradeAccept && p2.sawTradeAccept, 'trade green-check 0x77 0x05 seen on both peers').toBe(true)
    expect(p1.sawTradeRedLock && p2.sawTradeRedLock, 'offer-change red-lock 0x77 0x0e seen on both peers').toBe(true)
    expect(p1.sawTradeCancel || p2.sawTradeCancel, 'mid-trade disconnect rollback 0x77 0x0c seen').toBe(true)
    expect(p1.sawPlayerLeave, 'P1 received S2C 0x5C when P2 disconnected mid-trade').toBe(true)
  })

  it('05/06 Hostile + PvP + Ear + Corpse (dual perspective P1 & P2) transitions hostile -> unhostile -> hostile -> corpse cleanly', () => {
    const p1 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '05-mp-hostile-pvp-ear-p1.d2cap'), 'utf8'),
    )
    const p2 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '06-mp-hostile-pvp-ear-p2.d2cap'), 'utf8'),
    )

    expect(p1.sawHostileRelation).toBe(true)
    expect(p2.sawHostileRelation).toBe(true)
    expect(p1.sawUnhostileAfterHostile || p2.sawUnhostileAfterHostile).toBe(true)
    expect(p1.sawCorpseAssign || p2.sawCorpseAssign).toBe(true)
    expect(p1.opcodesSeen.has(0x8c)).toBe(true)
    expect(p2.opcodesSeen.has(0x8c)).toBe(true)
  })

  it('07 MoveToTarget (0x10) & PlayerLeaveGame (0x5C) removes departed peer cleanly from ClientWorld roster and WorldPanelsHud', () => {
    const p1 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '07-mp-move-target-leave-0x10-0x5c-p1.d2cap'), 'utf8'),
    )

    expect(p1.sawPlayerMoveToTarget).toBe(true)
    expect(p1.sawPlayerLeave).toBe(true)
    expect(p1.peakPeerCount).toBe(1)

    const hud = new WorldPanelsHud()
    hud.partyMembers = [...p1.world.party.values()].filter((m) => m.unitId !== p1.world.self.unitId)
    const finalPeers = hud.getOrderedPartyRoster()
    expect(finalPeers.length).toBe(0)
  })

  it('08 8-player full room reaches 7 peers (all 7 1.13c classes) in WorldPanelsHud and shrinks cleanly on staggered 0x5C leaves', () => {
    const p1 = replayThroughOnlineSessionAndHud(
      readFileSync(join(MP_GOLDEN_D2CAP_DIR, '08-mp-8p-full-room-p1.d2cap'), 'utf8'),
    )

    expect(p1.peakRosterCount).toBe(8)
    expect(p1.peakPeerCount).toBe(7)
    expect(p1.peakPartyMembersInHud).toBe(7)
    expect(p1.rosterClassesSeen.size).toBe(7)
    expect(p1.sawPlayerLeave).toBe(true)

    const hud = new WorldPanelsHud()
    hud.partyMembers = [...p1.world.party.values()].filter((m) => m.unitId !== p1.world.self.unitId)
    const remainingPeers = hud.getOrderedPartyRoster()
    expect(remainingPeers.length).toBeLessThan(7)
  })

  it('strict-replays every client perspective across all committed multi-client .d2play.json bundles with 0 protocol errors', () => {
    const files = readdirSync(BOT_RECORDINGS_DIR)
      .filter((f) => f.endsWith('.d2play.json'))
      .sort()
    let mpBundleCount = 0
    let perspectiveStreams = 0

    for (const file of files) {
      const bundle = parsePlayRecordingBundle113c(
        JSON.parse(readFileSync(join(BOT_RECORDINGS_DIR, file), 'utf8')),
      )
      if (!isMultiClientBundle(bundle)) continue
      mpBundleCount++

      const clientIds =
        bundle.d2capByClient !== undefined
          ? Object.keys(bundle.d2capByClient)
              .map((k) => Number(k))
              .sort((a, b) => a - b)
          : [1]
      for (const cid of clientIds) {
        const capText = buildDeterministicClientD2Cap(bundle, cid)
        const res = replayD2CapText(capText, { strict: true })
        expect(res.unknownPackets, `${bundle.scenario.name} cid=${cid} unknown`).toBe(0)
        expect(res.opaquePackets, `${bundle.scenario.name} cid=${cid} opaque`).toBe(0)
        expect(res.protocolErrors, `${bundle.scenario.name} cid=${cid} errors`).toBe(0)
        perspectiveStreams++
      }
    }

    expect(mpBundleCount).toBeGreaterThanOrEqual(19)
    expect(perspectiveStreams).toBeGreaterThanOrEqual(50)
  })
})
