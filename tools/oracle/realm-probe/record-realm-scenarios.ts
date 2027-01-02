#!/usr/bin/env node
/**
 * Record deterministic closed-realm oracle scenarios against the unmodified 1.13c DLLs
 * (via `tools/oracle/realm-probe/run-realm-probe.sh` + `d2gsprobe.c`, WITHOUT `d2server.ini`).
 *
 * Usage:
 *   npx tsx tools/oracle/realm-probe/record-realm-scenarios.ts [--only=<id1,id2>] [--generate-saves]
 *
 * Environment:
 *   D2_ORACLE_ROOT          default: ~/.local/opt/d2oracle
 *   D2_DATA_DIR             default: ~/d2-data
 *   REALM_PROBE_PREFIX      default: ~/.cache/d2oracle-runs/realm-probe-pfx
 *   REALM_PROBE_SCRATCH_DIR default: <os.tmpdir()>/d2-realm-probe-rec
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  D2gsS2cFramer,
  decodeD2gsItemPacket,
  decodeGfStatSection,
  decodePacket,
  encodeGfStatSection,
  getDefault113cItemDataTables,
  readD2s,
  resolveFramedS2cPacketSize,
  verifyD2sChecksum,
  writeD2sChecksum,
} from '../../../src/netproto/index.ts'
import {
  C2S_INV_PAGE_TRADE,
  C2S_PARTY_ACTION_ACCEPT_INVITE,
  C2S_PARTY_ACTION_INVITE,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE,
  C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER,
  C2S_TRADE_BUTTON_OFFER_GOLD,
  C2S_UNIT_TYPE_PLAYER,
  encodeAddStatPoint,
  encodeC2sPlaceCursorInBuffer,
  encodeC2sTradeButton,
  encodeC2sTradeButtonGold,
  encodeDropPlayerGold,
  encodeInteractWithEntity,
  encodePartyAction,
  encodePickupInventoryToCursor,
} from '../bot/index.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..', '..', '..')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const OUT_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/realm')
const OUT_SAVES_DIR = resolve(OUT_DIR, 'saves')
const RUN_SCRIPT = resolve(HERE, 'run-realm-probe.sh')
const GSCLIENT_PY = resolve(HERE, 'gsclient.py')

const DEFAULT_SEED = 0x12345678
const DEFAULT_PLAYER_DATA = 0x50524f42
const DEFAULT_PLAYER_INFO = { hi: 0x01d00000, lo: 0x4d41524b } as const

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex')
}

function fromHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, 'hex'))
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms)
  })
}

function patchD2sIdentityAndStatus(
  baseBytes: Uint8Array,
  charName: string,
  statusByte: number,
  overrideHitpointsFixed?: number,
): Uint8Array {
  let out = new Uint8Array(baseBytes)
  // Patch 16-byte ASCII name at offset 0x14..0x23
  for (let i = 0; i < 16; i++) {
    out[0x14 + i] = i < charName.length ? charName.charCodeAt(i) & 0xff : 0
  }
  // Patch status byte at offset 0x24
  out[0x24] = statusByte & 0xff

  if (overrideHitpointsFixed !== undefined) {
    // Locate "gf" at 0x2fd (765) and "if" right after the stat bitstream
    const gfOff = 765
    if (out[gfOff] !== 0x67 || out[gfOff + 1] !== 0x66) {
      throw new Error(`Expected 'gf' marker at offset ${gfOff}`)
    }
    const decoded = decodeGfStatSection(out, gfOff)
    const ifOff = decoded.nextOffset
    if (out[ifOff] !== 0x69 || out[ifOff + 1] !== 0x66) {
      throw new Error(`Expected 'if' marker at offset ${ifOff}`)
    }
    const a = decoded.attributes
    const newGf = encodeGfStatSection({
      strength: a.strength,
      energy: a.energy,
      dexterity: a.dexterity,
      vitality: a.vitality,
      statPts: a.statPts,
      skillPts: a.skillPts,
      hitpointsFixed: overrideHitpointsFixed,
      maxHpFixed: a.maxHpFixed,
      manaFixed: a.manaFixed,
      maxManaFixed: a.maxManaFixed,
      staminaFixed: a.staminaFixed,
      maxStaminaFixed: a.maxStaminaFixed,
      level: a.level,
      experience: a.experience,
      gold: a.gold,
      goldBank: a.goldBank,
    })
    const tail = out.subarray(ifOff)
    const rebuilt = new Uint8Array(gfOff + newGf.byteLength + tail.byteLength)
    rebuilt.set(out.subarray(0, gfOff), 0)
    rebuilt.set(newGf, gfOff)
    rebuilt.set(tail, gfOff + newGf.byteLength)
    // Update file size at offset 0x08..0x0B
    const dv = new DataView(rebuilt.buffer, rebuilt.byteOffset, rebuilt.byteLength)
    dv.setUint32(0x08, rebuilt.byteLength, true)
    out = rebuilt
  }

  writeD2sChecksum(out)
  if (!verifyD2sChecksum(out)) {
    throw new Error(`Checksum verification failed for ${charName}.d2s`)
  }
  return out
}

function generateStarterSaves(): void {
  mkdirSync(OUT_SAVES_DIR, { recursive: true })
  const sorcBase = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-mp-sorc-host.d2s')))
  const palBase = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-mp-pal-guest.d2s')))
  const hcBase = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-long-hardcore-sp.d2s')))

  const files: Array<{ readonly name: string; readonly bytes: Uint8Array }> = [
    { name: 'RealmHero.d2s', bytes: patchD2sIdentityAndStatus(sorcBase, 'RealmHero', 0x20) },
    { name: 'RealmMate.d2s', bytes: patchD2sIdentityAndStatus(palBase, 'RealmMate', 0x20) },
    { name: 'LadderHero.d2s', bytes: patchD2sIdentityAndStatus(sorcBase, 'LadderHero', 0x60) },
    // 1 HP (256 in 8-bit fixed-point) for deterministic 1-hit Blood Moor death
    { name: 'HcHero.d2s', bytes: patchD2sIdentityAndStatus(hcBase, 'HcHero', 0x24, 256) },
    { name: 'ScHero.d2s', bytes: patchD2sIdentityAndStatus(hcBase, 'ScHero', 0x20, 256) },
  ]

  for (const item of files) {
    const target = join(OUT_SAVES_DIR, item.name)
    writeFileSync(target, item.bytes)
    const parsed = readD2s(item.bytes)
    console.log(
      `[save] ${item.name} len=${item.bytes.byteLength} status=0x${parsed.statusFlags.toString(16)} ` +
        `cls=${parsed.classId} lvl=${parsed.level} hp=${parsed.attributes.hitpointsFixed / 256} ` +
        `gold=${parsed.attributes.gold} statPts=${parsed.attributes.statPts} sha=${sha256Hex(item.bytes).slice(0, 12)}`,
    )
  }
}

interface FramedPacketRecord {
  readonly opcode: number
  readonly opcodeHex: string
  readonly len: number
  readonly hex: string
}

function splitUncompressedS2cChunk(chunk: Uint8Array): FramedPacketRecord[] {
  const out: FramedPacketRecord[] = []
  let off = 0
  while (off < chunk.byteLength) {
    const slice = chunk.subarray(off)
    const pktLen = resolveFramedS2cPacketSize(slice)
    if (pktLen === null || pktLen <= 0 || off + pktLen > chunk.byteLength) {
      // Unrecognized trailing bytes; keep raw remainder so nothing is ever lost.
      const op = slice[0]!
      out.push({
        opcode: op,
        opcodeHex: `0x${op.toString(16).padStart(2, '0')}`,
        len: slice.byteLength,
        hex: toHex(slice),
      })
      break
    }
    const pkt = slice.subarray(0, pktLen)
    const op = pkt[0]!
    out.push({
      opcode: op,
      opcodeHex: `0x${op.toString(16).padStart(2, '0')}`,
      len: pktLen,
      hex: toHex(pkt),
    })
    off += pktLen
  }
  return out
}

function decodeRawClientS2cBin(binPath: string): FramedPacketRecord[] {
  const buf = readFileSync(binPath)
  const framer = new D2gsS2cFramer()
  const packets: FramedPacketRecord[] = []
  let off = 0
  while (off + 12 <= buf.length) {
    const length = buf.readUInt32LE(off + 8)
    const chunk = buf.subarray(off + 12, off + 12 + length)
    off += 12 + length
    for (const pkt of framer.push(new Uint8Array(chunk))) {
      packets.push({
        opcode: pkt.packetId,
        opcodeHex: `0x${pkt.packetId.toString(16).padStart(2, '0')}`,
        len: pkt.bytes.byteLength,
        hex: toHex(pkt.bytes),
      })
    }
  }
  return packets
}

interface ClientSpec {
  readonly charName: string
  readonly accountName: string
  readonly classId: number
  readonly token: number
  readonly holdSec: number
  readonly mode: 'leave' | 'drop'
  readonly delaySec?: number
  readonly extras?: string
  readonly actions?: string
  readonly bloodMoorDeathBot?: {
    readonly waitAfterDeathSec: number
    readonly leaveAfterDeath: boolean
  }
  readonly mpTradeBot?: {
    readonly role: 'initiator' | 'responder'
    readonly offerItemCode: string
    readonly offerGold: number
  }
  readonly mpPartyRejoinBot?: {
    readonly role: 'host' | 'guest_first' | 'guest_rejoin'
  }
}

interface ScenarioSpec {
  readonly id: string
  readonly description: string
  readonly serveSec: number
  readonly flags: number
  readonly seed?: number
  readonly season?: { readonly hi: number; readonly lo: number }
  readonly playerInfo?: { readonly hi: number; readonly lo: number }
  readonly rejectToken?: number
  readonly persistSaves?: boolean
  readonly probeOpts?: readonly string[]
  readonly clients: readonly ClientSpec[]
}

function encodeC2s68(token: number, gameId: number, classId: number, charName: string): Uint8Array {
  const buf = Buffer.alloc(37)
  buf[0] = 0x68
  buf.writeUInt32LE(token >>> 0, 1)
  buf.writeUInt16LE(gameId & 0xffff, 5)
  buf[7] = classId & 0xff
  buf.writeUInt32LE(0x0d, 8)
  buf.writeUInt32LE(0xed5dcc50, 12)
  buf.writeUInt32LE(0x91a519b6, 16)
  buf[20] = 0
  buf.write(charName, 21, 16, 'ascii')
  return new Uint8Array(buf)
}

function encodeC2sRun(x: number, y: number): Uint8Array {
  const buf = Buffer.alloc(5)
  buf[0] = 0x03
  buf.writeUInt16LE(x & 0xffff, 1)
  buf.writeUInt16LE(y & 0xffff, 3)
  return new Uint8Array(buf)
}

/**
 * Interactive TCP D2GS bot that joins Rogue Encampment (Area 1), walks out the town exit
 * into Blood Moor (Area 2), runs directly to the nearest hostile monster, and waits to die.
 * Records the exact raw compressed S2C stream in the same `(f64, u32, bytes)` format as gsclient.py.
 */
async function runBloodMoorDeathBot(
  client: ClientSpec,
  gameId: number,
  outBinPath: string,
): Promise<void> {
  if (client.delaySec !== undefined && client.delaySec > 0) {
    await sleepMs(Math.round(client.delaySec * 1000))
  }
  const botCfg = client.bloodMoorDeathBot!
  const t0 = Date.now()
  const rawChunks: Buffer[] = []
  const framer = new D2gsS2cFramer()

  // Town / non-hostile NPC classIds in Act 1 Rogue Encampment (includes 152 Rogue Town Guard, chickens/cows)
  const isTownOrCritterNpc = (cls: number): boolean =>
    (cls >= 146 && cls <= 160) || (cls >= 175 && cls <= 210) || (cls >= 244 && cls <= 272)

  let playerUnitId = 0
  let playerX = 0
  let playerY = 0
  let saw02 = false
  let sent6b = false
  let enteredGame = false
  let inBloodMoor = false
  let isDead = false
  let diedAtMs = 0
  let socketClosed = false

  interface RoomTile {
    readonly subX: number
    readonly subY: number
    readonly areaId: number
  }
  interface MonsterPos {
    readonly unitId: number
    readonly classId: number
    x: number
    y: number
  }
  const roomTiles: RoomTile[] = []
  const monsters = new Map<number, MonsterPos>()

  const sock = await new Promise<ReturnType<typeof createConnection>>((resolveSock, rejectSock) => {
    const deadline = Date.now() + 10000
    const tryConnect = (): void => {
      const s = createConnection({ host: '127.0.0.1', port: 4000 })
      s.once('connect', () => {
        resolveSock(s)
      })
      s.once('error', (err) => {
        s.destroy()
        if (Date.now() >= deadline) {
          rejectSock(err)
        } else {
          setTimeout(tryConnect, 100)
        }
      })
    }
    tryConnect()
  })

  const sendRaw = (bytes: Uint8Array): void => {
    if (!socketClosed) {
      sock.write(bytes)
    }
  }

  sock.on('data', (chunk: Buffer) => {
    const dtSec = (Date.now() - t0) / 1000
    const hdr = Buffer.alloc(12)
    hdr.writeDoubleLE(dtSec, 0)
    hdr.writeUInt32LE(chunk.byteLength, 8)
    rawChunks.push(hdr, Buffer.from(chunk))

    for (const pkt of framer.push(new Uint8Array(chunk))) {
      const op = pkt.packetId
      const b = pkt.bytes
      if (op === 0x02) {
        saw02 = true
      } else if (op === 0x59 && b.byteLength >= 26) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        const nameBytes = b.subarray(6, 22)
        const nul = nameBytes.indexOf(0)
        const assignName = Buffer.from(nul >= 0 ? nameBytes.subarray(0, nul) : nameBytes).toString('ascii')
        if (assignName === client.charName) {
          playerUnitId = dv.getUint32(1, true)
          const sx = dv.getUint16(22, true)
          const sy = dv.getUint16(24, true)
          if (sx > 0 && sy > 0) {
            playerX = sx
            playerY = sy
          }
          enteredGame = true
        }
      } else if (op === 0x15 && b.byteLength >= 10) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        if (b[1] === 0 && dv.getUint32(2, true) === playerUnitId) {
          playerX = dv.getUint16(6, true)
          playerY = dv.getUint16(8, true)
        }
      } else if (op === 0x96) {
        const dec = decodePacket(b, 'S2C')
        if (dec.ok && dec.event !== undefined && dec.event.type === 'WalkVerify') {
          playerX = dec.event.x
          playerY = dec.event.y
        }
      } else if (op === 0x07 && b.byteLength >= 6) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        const tx = dv.getUint16(1, true)
        const ty = dv.getUint16(3, true)
        const areaId = b[5]!
        roomTiles.push({ subX: tx * 5 + 2, subY: ty * 5 + 2, areaId })
        if (areaId === 2) inBloodMoor = true
      } else if (op === 0xac && b.byteLength >= 12) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        const uid = dv.getUint32(1, true)
        const cls = dv.getUint16(5, true)
        const mx = dv.getUint16(7, true)
        const my = dv.getUint16(9, true)
        if (!isTownOrCritterNpc(cls)) {
          monsters.set(uid, { unitId: uid, classId: cls, x: mx, y: my })
        }
      } else if ((op === 0x67 || op === 0x68 || op === 0x6d) && b.byteLength >= 10) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        const uid = dv.getUint32(1, true)
        const mon = monsters.get(uid)
        if (mon !== undefined) {
          if (op === 0x6d) {
            mon.x = dv.getUint16(5, true)
            mon.y = dv.getUint16(7, true)
          } else {
            mon.x = dv.getUint16(6, true)
            mon.y = dv.getUint16(8, true)
          }
        }
      } else if (op === 0x95 || op === 0x18) {
        const dec = decodePacket(b, 'S2C')
        if (dec.ok && dec.event !== undefined && 'hp' in dec.event) {
          const hpVal = Number((dec.event as { readonly hp?: number }).hp ?? 1)
          if (enteredGame && hpVal === 0 && !isDead) {
            isDead = true
            diedAtMs = Date.now()
            console.log(
              `[bot ${client.charName}] detected death via S2C 0x${op.toString(16)} hp=0 at (${playerX},${playerY})`,
            )
          }
        }
      } else if (op === 0x5a && b.byteLength >= 2) {
        const msgType = b[1]!
        if (msgType === 0x06 && !isDead) {
          isDead = true
          diedAtMs = Date.now()
          console.log(`[bot ${client.charName}] detected death via S2C 0x5A type=6 at (${playerX},${playerY})`)
        }
      } else if (op === 0x8e && b.byteLength >= 10) {
        // S2C 0x8E CorpseAssign (b[1] === 1 means corpse created for player)
        if (b[1] === 1 && !isDead) {
          isDead = true
          diedAtMs = Date.now()
          console.log(`[bot ${client.charName}] detected death via S2C 0x8E corpse assign at (${playerX},${playerY})`)
        }
      }
    }
  })

  sock.on('close', () => {
    socketClosed = true
  })
  sock.on('error', () => {
    socketClosed = true
  })

  await sleepMs(300)
  sendRaw(encodeC2s68(client.token, gameId, client.classId, client.charName))

  // Wait for S2C 0x02
  const wait02End = Date.now() + 5000
  while (!saw02 && !socketClosed && Date.now() < wait02End) {
    await sleepMs(25)
  }
  if (!saw02 || socketClosed) {
    throw new Error(`[bot ${client.charName}] never received S2C 0x02`)
  }
  sendRaw(new Uint8Array([0x6b]))
  sent6b = true

  // Wait for S2C 0x59 AssignPlayer + 0x15 position
  const wait59End = Date.now() + 4000
  while ((!enteredGame || playerX === 0) && !socketClosed && Date.now() < wait59End) {
    await sleepMs(25)
  }
  if (!enteredGame) {
    throw new Error(`[bot ${client.charName}] never received S2C 0x59 (sent6b=${String(sent6b)})`)
  }
  await sleepMs(400)
  console.log(
    `[bot ${client.charName}] entered at (${playerX},${playerY}), roomTiles=${roomTiles.length}, hostileMonsters=${monsters.size}`,
  )

  // Time-paced Rogue Encampment exit waypoints for seed 0x12345678: <=15-subtile hops so
  // D2Game pathfinder accepts every C2S 0x03, skirting campfire (5817,4457) and Rogue guard (5824,4509).
  const timedWaypoints: ReadonlyArray<{ readonly atSec: number; readonly x: number; readonly y: number }> = [
    { atSec: 0.2, x: 5826, y: 4454 },
    { atSec: 1.5, x: 5824, y: 4469 },
    { atSec: 2.7, x: 5822, y: 4485 },
    { atSec: 3.9, x: 5818, y: 4500 },
    { atSec: 5.1, x: 5818, y: 4514 },
    { atSec: 6.3, x: 5818, y: 4528 },
    { atSec: 7.5, x: 5815, y: 4542 },
    { atSec: 8.7, x: 5815, y: 4556 },
  ]
  let wpIdx = 0
  let lastChaseAtMs = Date.now()
  let lastChaseX = -1
  let lastChaseY = -1

  const startNavMs = Date.now()
  const loopEnd = startNavMs + Math.round(client.holdSec * 1000)
  let stepIdx = 0
  let lastPingAt = startNavMs
  let pingTick = 1000

  while (!socketClosed && Date.now() < loopEnd) {
    const now = Date.now()
    const navSec = (now - startNavMs) / 1000
    if (now - lastPingAt >= 5000) {
      lastPingAt = now
      pingTick += 5000
      const pingBuf = Buffer.alloc(13)
      pingBuf[0] = 0x6d
      pingBuf.writeUInt32LE(pingTick, 1)
      sendRaw(new Uint8Array(pingBuf))
    }

    if (isDead) {
      if (now - diedAtMs >= Math.round(botCfg.waitAfterDeathSec * 1000)) {
        break
      }
      await sleepMs(100)
      continue
    }

    // Priority 1: once any hostile Blood Moor monster is spotted, run directly to it (<=14 subtile hops)!
    let nearestMon: MonsterPos | null = null
    let bestDist = Infinity
    for (const mon of monsters.values()) {
      const dx = mon.x - playerX
      const dy = mon.y - playerY
      const d = dx * dx + dy * dy
      if (d < bestDist) {
        bestDist = d
        nearestMon = mon
      }
    }

    if (nearestMon !== null) {
      const dx = nearestMon.x - playerX
      const dy = nearestMon.y - playerY
      const dist = Math.hypot(dx, dy)
      const movedFromLast = Math.hypot(nearestMon.x - lastChaseX, nearestMon.y - lastChaseY)
      if (now - lastChaseAtMs >= 900 && (dist > 3 || movedFromLast >= 2)) {
        lastChaseAtMs = now
        const step = Math.min(dist, 14)
        const tx = dist > 3 ? Math.round(playerX + (dx / dist) * step) : nearestMon.x
        const ty = dist > 3 ? Math.round(playerY + (dy / dist) * step) : nearestMon.y
        lastChaseX = tx
        lastChaseY = ty
        sendRaw(encodeC2sRun(tx, ty))
        console.log(
          `[bot ${client.charName}] t=${navSec.toFixed(1)}s chasing mon uid=${nearestMon.unitId} cls=${nearestMon.classId} (${nearestMon.x},${nearestMon.y}) -> (${tx},${ty}) cur=(${playerX},${playerY})`,
        )
      }
    } else if (wpIdx < timedWaypoints.length && navSec >= timedWaypoints[wpIdx]!.atSec) {
      const wp = timedWaypoints[wpIdx]!
      wpIdx++
      lastChaseAtMs = now
      sendRaw(encodeC2sRun(wp.x, wp.y))
      console.log(
        `[bot ${client.charName}] t=${navSec.toFixed(1)}s wp#${wpIdx} -> (${wp.x},${wp.y}) cur=(${playerX},${playerY}) inBloodMoor=${String(inBloodMoor)}`,
      )
    } else if (wpIdx >= timedWaypoints.length && now - lastChaseAtMs >= 1500) {
      lastChaseAtMs = now
      const tx = 5815
      const ty = Math.min(playerY + 14, 4620)
      sendRaw(encodeC2sRun(tx, ty))
      console.log(
        `[bot ${client.charName}] t=${navSec.toFixed(1)}s explore -> (${tx},${ty}) cur=(${playerX},${playerY}) monsters=${monsters.size}`,
      )
    }

    stepIdx++
    await sleepMs(150)
  }

  if (!socketClosed && botCfg.leaveAfterDeath) {
    sendRaw(new Uint8Array([0x69]))
    await sleepMs(1500)
  }
  sock.end()
  sock.destroy()
  writeFileSync(outBinPath, Buffer.concat(rawChunks))
  if (!isDead) {
    throw new Error(
      `[bot ${client.charName}] did not die within ${client.holdSec}s ` +
        `(final pos=(${playerX},${playerY}), monsters=${monsters.size}, area2=${roomTiles.filter((r) => r.areaId === 2).length})`,
    )
  }
}

interface InteractiveTcpSession {
  readonly sendRaw: (bytes: Uint8Array) => void
  readonly closeAndWrite: () => void
  readonly getUnitId: () => number
  readonly getPos: () => { readonly x: number; readonly y: number }
  readonly getItemUnitId: (code: string) => number
  readonly hasTradeButton: (code: number) => boolean
  readonly hasSawLeaveUnitId: (uid: number) => boolean
  readonly isClosed: () => boolean
}

async function openInteractiveRealmClient(
  client: ClientSpec,
  gameId: number,
  outBinPath: string,
): Promise<InteractiveTcpSession> {
  const t0 = Date.now()
  const rawChunks: Buffer[] = []
  const framer = new D2gsS2cFramer()
  const tables = getDefault113cItemDataTables()

  let playerUnitId = 0
  let playerX = 0
  let playerY = 0
  let saw02 = false
  let enteredGame = false
  let socketClosed = false
  const itemUnitByCode = new Map<string, number>()
  const seenTradeButtons = new Set<number>()
  const seenLeaveUnitIds = new Set<number>()

  const sock = await new Promise<ReturnType<typeof createConnection>>((resolveSock, rejectSock) => {
    const deadline = Date.now() + 10000
    const tryConnect = (): void => {
      const s = createConnection({ host: '127.0.0.1', port: 4000 })
      s.once('connect', () => resolveSock(s))
      s.once('error', (err) => {
        s.destroy()
        if (Date.now() >= deadline) rejectSock(err)
        else setTimeout(tryConnect, 100)
      })
    }
    tryConnect()
  })

  const sendRaw = (bytes: Uint8Array): void => {
    if (!socketClosed) sock.write(bytes)
  }

  sock.on('data', (chunk: Buffer) => {
    const dtSec = (Date.now() - t0) / 1000
    const hdr = Buffer.alloc(12)
    hdr.writeDoubleLE(dtSec, 0)
    hdr.writeUInt32LE(chunk.byteLength, 8)
    rawChunks.push(hdr, Buffer.from(chunk))

    for (const pkt of framer.push(new Uint8Array(chunk))) {
      const op = pkt.packetId
      const b = pkt.bytes
      if (op === 0x02) {
        saw02 = true
      } else if (op === 0x59 && b.byteLength >= 26) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        const nameBytes = b.subarray(6, 22)
        const nul = nameBytes.indexOf(0)
        const assignName = Buffer.from(nul >= 0 ? nameBytes.subarray(0, nul) : nameBytes).toString('ascii')
        if (assignName === client.charName) {
          playerUnitId = dv.getUint32(1, true)
          const sx = dv.getUint16(22, true)
          const sy = dv.getUint16(24, true)
          if (sx > 0 && sy > 0) {
            playerX = sx
            playerY = sy
          }
          enteredGame = true
        }
      } else if (op === 0x15 && b.byteLength >= 10) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        if (b[1] === 0 && dv.getUint32(2, true) === playerUnitId) {
          playerX = dv.getUint16(6, true)
          playerY = dv.getUint16(8, true)
        }
      } else if (op === 0x9c || op === 0x9d) {
        try {
          const item = decodeD2gsItemPacket(b, tables)
          const code = item.code.trim()
          if (code.length > 0 && (item.action === 0 || item.action === 4)) {
            itemUnitByCode.set(code, item.id >>> 0)
          }
        } catch {
          // Ignore unrelated item bitstreams
        }
      } else if (op === 0x77 && b.byteLength >= 2) {
        seenTradeButtons.add(b[1]!)
      } else if (op === 0x5c && b.byteLength >= 5) {
        const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
        seenLeaveUnitIds.add(dv.getUint32(1, true))
      }
    }
  })

  sock.on('close', () => {
    socketClosed = true
  })
  sock.on('error', () => {
    socketClosed = true
  })

  await sleepMs(250)
  sendRaw(encodeC2s68(client.token, gameId, client.classId, client.charName))
  const wait02End = Date.now() + 5000
  while (!saw02 && !socketClosed && Date.now() < wait02End) {
    await sleepMs(25)
  }
  if (!saw02 || socketClosed) {
    throw new Error(`[mp-bot ${client.charName}] never received S2C 0x02`)
  }
  sendRaw(new Uint8Array([0x6b]))
  const wait59End = Date.now() + 5000
  while ((!enteredGame || playerUnitId === 0) && !socketClosed && Date.now() < wait59End) {
    await sleepMs(25)
  }
  if (!enteredGame || playerUnitId === 0) {
    throw new Error(`[mp-bot ${client.charName}] never received S2C 0x59`)
  }
  await sleepMs(350)

  return {
    sendRaw,
    closeAndWrite: () => {
      sock.end()
      sock.destroy()
      writeFileSync(outBinPath, Buffer.concat(rawChunks))
    },
    getUnitId: () => playerUnitId,
    getPos: () => ({ x: playerX, y: playerY }),
    getItemUnitId: (code: string) => itemUnitByCode.get(code) ?? 0,
    hasTradeButton: (code: number) => seenTradeButtons.has(code),
    hasSawLeaveUnitId: (uid: number) => seenLeaveUnitIds.has(uid),
    isClosed: () => socketClosed,
  }
}

interface MpTradeCoordState {
  p1Id: number
  p2Id: number
  p2Pos: { readonly x: number; readonly y: number }
  p1Offered: boolean
  p2Offered: boolean
  p1Accepted: boolean
  tradeCompleted: boolean
}

interface MpPartyRejoinCoordState {
  hostId: number
  guestFirstId: number
  guestInvited1: boolean
  guestAccepted1: boolean
  guestFirstLeft: boolean
  guestRejoinId: number
  guestInvited2: boolean
  guestRejoinLeft: boolean
}

async function waitUntilCond(cond: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await sleepMs(30)
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`)
}

async function runMpTradeBot(
  client: ClientSpec,
  gameId: number,
  outBinPath: string,
  coord: MpTradeCoordState,
): Promise<void> {
  if (client.delaySec !== undefined && client.delaySec > 0) {
    await sleepMs(Math.round(client.delaySec * 1000))
  }
  const cfg = client.mpTradeBot!
  const sess = await openInteractiveRealmClient(client, gameId, outBinPath)
  try {
    if (cfg.role === 'initiator') {
      coord.p1Id = sess.getUnitId()
      await waitUntilCond(() => coord.p2Id !== 0 && coord.p2Pos.x > 0, 8000, 'responder join')
      // C2S 0x13 on a player unit automatically walks to the target in Rogue Encampment and requests trade.
      sess.sendRaw(encodeInteractWithEntity(C2S_UNIT_TYPE_PLAYER, coord.p2Id))
      await waitUntilCond(() => sess.hasTradeButton(0x06), 7000, 'initiator trade open (0x77 0x06)')
      const itemUid = sess.getItemUnitId(cfg.offerItemCode)
      if (itemUid === 0) throw new Error(`initiator missing ${cfg.offerItemCode} in inventory`)
      sess.sendRaw(encodePickupInventoryToCursor(itemUid))
      await sleepMs(250)
      sess.sendRaw(encodeC2sPlaceCursorInBuffer(itemUid, 0, 0, C2S_INV_PAGE_TRADE))
      await sleepMs(250)
      if (cfg.offerGold > 0) {
        sess.sendRaw(encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, cfg.offerGold))
        await sleepMs(250)
      }
      coord.p1Offered = true
      await waitUntilCond(() => coord.p2Offered, 6000, 'responder offer ready')
      await sleepMs(300)
      sess.sendRaw(encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
      coord.p1Accepted = true
      await waitUntilCond(() => sess.hasTradeButton(0x0d), 6000, 'initiator trade complete (0x77 0x0d)')
      coord.tradeCompleted = true
      await sleepMs(400)
      sess.sendRaw(new Uint8Array([0x69]))
      await sleepMs(1000)
    } else {
      coord.p2Id = sess.getUnitId()
      coord.p2Pos = sess.getPos()
      await waitUntilCond(() => sess.hasTradeButton(0x01), 8000, 'responder trade request (0x77 0x01)')
      sess.sendRaw(encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_INVITE))
      await waitUntilCond(() => sess.hasTradeButton(0x06), 6000, 'responder trade open (0x77 0x06)')
      const itemUid = sess.getItemUnitId(cfg.offerItemCode)
      if (itemUid === 0) throw new Error(`responder missing ${cfg.offerItemCode} in inventory`)
      sess.sendRaw(encodePickupInventoryToCursor(itemUid))
      await sleepMs(250)
      sess.sendRaw(encodeC2sPlaceCursorInBuffer(itemUid, 0, 0, C2S_INV_PAGE_TRADE))
      await sleepMs(250)
      if (cfg.offerGold > 0) {
        sess.sendRaw(encodeC2sTradeButtonGold(C2S_TRADE_BUTTON_OFFER_GOLD, cfg.offerGold))
        await sleepMs(250)
      }
      coord.p2Offered = true
      await waitUntilCond(() => coord.p1Accepted, 6000, 'initiator accept')
      await sleepMs(250)
      sess.sendRaw(encodeC2sTradeButton(C2S_TRADE_BUTTON_ACCEPT_TRADE_OFFER))
      await waitUntilCond(() => sess.hasTradeButton(0x0d), 6000, 'responder trade complete (0x77 0x0d)')
      await sleepMs(550)
      sess.sendRaw(new Uint8Array([0x69]))
      await sleepMs(1000)
    }
  } finally {
    sess.closeAndWrite()
  }
}

async function runMpPartyRejoinBot(
  client: ClientSpec,
  gameId: number,
  outBinPath: string,
  coord: MpPartyRejoinCoordState,
): Promise<void> {
  const cfg = client.mpPartyRejoinBot!
  if (cfg.role === 'guest_rejoin') {
    await waitUntilCond(() => coord.guestFirstLeft, 12000, 'guest_first leave complete')
    await sleepMs(1200)
  } else if (client.delaySec !== undefined && client.delaySec > 0) {
    await sleepMs(Math.round(client.delaySec * 1000))
  }
  const sess = await openInteractiveRealmClient(client, gameId, outBinPath)
  try {
    if (cfg.role === 'host') {
      coord.hostId = sess.getUnitId()
      await waitUntilCond(() => coord.guestFirstId !== 0, 8000, 'guest_first join')
      sess.sendRaw(encodePartyAction(C2S_PARTY_ACTION_INVITE, coord.guestFirstId))
      coord.guestInvited1 = true
      await waitUntilCond(
        () => sess.hasSawLeaveUnitId(coord.guestFirstId),
        10000,
        'host observes S2C 0x5C for guest_first',
      )
      await waitUntilCond(() => coord.guestRejoinId !== 0, 10000, 'guest_rejoin enter')
      await sleepMs(300)
      sess.sendRaw(encodePartyAction(C2S_PARTY_ACTION_INVITE, coord.guestRejoinId))
      coord.guestInvited2 = true
      await waitUntilCond(() => coord.guestRejoinLeft, 10000, 'guest_rejoin leave')
      await sleepMs(400)
      sess.sendRaw(new Uint8Array([0x69]))
      await sleepMs(1000)
    } else if (cfg.role === 'guest_first') {
      coord.guestFirstId = sess.getUnitId()
      await waitUntilCond(() => coord.guestInvited1 && coord.hostId !== 0, 8000, 'host invite #1')
      await sleepMs(200)
      sess.sendRaw(encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, coord.hostId))
      coord.guestAccepted1 = true
      await sleepMs(300)
      // Mutate state so SaveDatabaseCharacter fires and persists updated .d2s (str+1, gold-1).
      sess.sendRaw(encodeAddStatPoint(0, 1))
      await sleepMs(200)
      sess.sendRaw(encodeDropPlayerGold(coord.guestFirstId, 1))
      await sleepMs(350)
      sess.sendRaw(new Uint8Array([0x69]))
      await sleepMs(900)
      coord.guestFirstLeft = true
    } else {
      coord.guestRejoinId = sess.getUnitId()
      await waitUntilCond(() => coord.guestInvited2 && coord.hostId !== 0, 8000, 'host invite #2')
      await sleepMs(200)
      sess.sendRaw(encodePartyAction(C2S_PARTY_ACTION_ACCEPT_INVITE, coord.hostId))
      await sleepMs(400)
      sess.sendRaw(new Uint8Array([0x69]))
      await sleepMs(900)
      coord.guestRejoinLeft = true
    }
  } finally {
    sess.closeAndWrite()
  }
}

function spawnGsClient(
  client: ClientSpec,
  gameId: number,
  outBinPath: string,
  outMetaPath: string,
): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const args: string[] = [
      GSCLIENT_PY,
      client.charName,
      String(client.classId),
      String(gameId),
      `0x${client.token.toString(16)}`,
      String(client.holdSec),
      outBinPath,
      client.mode,
    ]
    if (client.extras !== undefined && client.extras.length > 0) {
      args.push(client.extras)
    }
    if (client.delaySec !== undefined && client.delaySec > 0) {
      args.push(`--delay=${client.delaySec}`)
    }
    if (client.actions !== undefined && client.actions.length > 0) {
      args.push(`--actions=${client.actions}`)
    }
    args.push(`--out-meta=${outMetaPath}`)

    const child = spawn('python3', args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString()
    })
    child.on('exit', (code) => {
      if (code === 0) {
        resolvePromise()
      } else {
        rejectPromise(new Error(`gsclient.py(${client.charName}) exited ${String(code)}: ${stderr}`))
      }
    })
    child.on('error', rejectPromise)
  })
}

async function waitForFile(filePath: string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      const txt = readFileSync(filePath, 'utf8').trim()
      if (txt.length > 0) return txt
    }
    await sleepMs(100)
  }
  throw new Error(`Timed out waiting for ${filePath}`)
}

async function recordScenario(spec: ScenarioSpec, scratchRoot: string): Promise<void> {
  console.log(`\n=== Recording scenario: ${spec.id} ===`)
  const pfx = process.env.REALM_PROBE_PREFIX ?? join(homedir(), '.cache', 'd2oracle-runs', 'realm-probe-pfx')
  const readyFile = join(pfx, 'drive_c', 'D2', 'probe', 'ready.txt')
  if (existsSync(readyFile)) rmSync(readyFile, { force: true })

  const runDir = mkdtempSync(join(scratchRoot, `${spec.id}-`))
  const probeOutDir = join(runDir, 'probe-out')
  mkdirSync(probeOutDir, { recursive: true })

  // Build CLI opts for d2gsprobe.exe
  const seed = spec.seed ?? DEFAULT_SEED
  const season = spec.season ?? { hi: 0, lo: 0 }
  const playerInfo = spec.playerInfo ?? DEFAULT_PLAYER_INFO
  const probeArgs: string[] = [
    'serve',
    String(spec.serveSec),
    `0x${spec.flags.toString(16).padStart(8, '0')}`,
    `seed=0x${seed.toString(16).padStart(8, '0')}`,
    `season=0x${season.hi.toString(16).padStart(8, '0')}:0x${season.lo.toString(16).padStart(8, '0')}`,
    `playerInfo=0x${playerInfo.hi.toString(16).padStart(8, '0')}:0x${playerInfo.lo.toString(16).padStart(8, '0')}`,
  ]
  if (spec.rejectToken !== undefined) {
    probeArgs.push(`rejectToken=0x${spec.rejectToken.toString(16)}`)
  }
  const acctEntries: string[] = []
  const accountsByChar: Record<string, string> = {}
  for (const c of spec.clients) {
    acctEntries.push(`${c.charName}:${c.accountName}`)
    accountsByChar[c.charName] = c.accountName
  }
  if (acctEntries.length > 0) {
    probeArgs.push(`acctmap=${acctEntries.join(';')}`)
  }
  if (spec.persistSaves === true) {
    probeArgs.push('persistSaves')
  }
  if (spec.probeOpts !== undefined) {
    for (const o of spec.probeOpts) probeArgs.push(o)
  }

  // Strictly unset REALM_PROBE_INI so stock 1.13c runs WITHOUT d2server.ini / marsgod patches!
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.REALM_PROBE_INI
  env.REALM_PROBE_SAVES = OUT_SAVES_DIR
  env.REALM_PROBE_OUT_DIR = probeOutDir
  env.REALM_PROBE_PREFIX = pfx
  env.D2_ORACLE_ROOT = process.env.D2_ORACLE_ROOT ?? join(homedir(), '.local', 'opt', 'd2oracle')
  env.D2_DATA_DIR = process.env.D2_DATA_DIR ?? join(homedir(), 'd2-data')

  const serverChild: ChildProcess = spawn('bash', [RUN_SCRIPT, ...probeArgs], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let serverStderr = ''
  serverChild.stderr?.on('data', (d: Buffer) => {
    serverStderr += d.toString()
  })
  const serverDone = new Promise<number>((resolveExit, rejectExit) => {
    serverChild.on('exit', (code) => resolveExit(code ?? -1))
    serverChild.on('error', rejectExit)
  })

  // Wait for d2gsprobe.exe to write ready.txt after D2GSNewEmptyGame
  const readyTxt = await waitForFile(readyFile, 45000)
  const gameIdMatch = /^READY\s+(\d+)/.exec(readyTxt)
  const gameId = gameIdMatch !== null ? Number(gameIdMatch[1]) : 1

  // Launch all clients
  const tradeCoord: MpTradeCoordState = {
    p1Id: 0,
    p2Id: 0,
    p2Pos: { x: 0, y: 0 },
    p1Offered: false,
    p2Offered: false,
    p1Accepted: false,
    tradeCompleted: false,
  }
  const partyRejoinCoord: MpPartyRejoinCoordState = {
    hostId: 0,
    guestFirstId: 0,
    guestInvited1: false,
    guestAccepted1: false,
    guestFirstLeft: false,
    guestRejoinId: 0,
    guestInvited2: false,
    guestRejoinLeft: false,
  }
  const clientRuns: Array<{
    readonly spec: ClientSpec
    readonly binPath: string
    readonly metaPath: string
    readonly promise: Promise<void>
  }> = []
  for (let i = 0; i < spec.clients.length; i++) {
    const c = spec.clients[i]!
    const binPath = join(runDir, `c${i}-${c.charName}.s2c.bin`)
    const metaPath = join(runDir, `c${i}-${c.charName}.meta.json`)
    const p =
      c.bloodMoorDeathBot !== undefined
        ? runBloodMoorDeathBot(c, gameId, binPath)
        : c.mpTradeBot !== undefined
          ? runMpTradeBot(c, gameId, binPath, tradeCoord)
          : c.mpPartyRejoinBot !== undefined
            ? runMpPartyRejoinBot(c, gameId, binPath, partyRejoinCoord)
            : spawnGsClient(c, gameId, binPath, metaPath)
    clientRuns.push({ spec: c, binPath, metaPath, promise: p })
  }

  try {
    await Promise.all(clientRuns.map((r) => r.promise))
  } catch (err) {
    serverChild.kill('SIGTERM')
    await serverDone
    throw err
  }
  const serverCode = await serverDone
  if (serverCode !== 0) {
    throw new Error(`run-realm-probe.sh exited ${serverCode} for ${spec.id}: ${serverStderr}`)
  }

  // Parse probe trace.ndjson
  const tracePath = join(probeOutDir, 'trace.ndjson')
  const rawLines = readFileSync(tracePath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  const records = rawLines.map((line) => JSON.parse(line) as Record<string, unknown>)
  const gameCreated = records.find((r) => r.kind === 'game_created')
  if (gameCreated === undefined) {
    throw new Error(`Missing game_created record in trace.ndjson for ${spec.id}`)
  }

  // Map charName -> ordered clientIds from GetDatabaseCharacter callbacks (supports same-char rejoin!)
  const clientIdsByChar = new Map<string, number[]>()
  const pushCharCid = (cn: string, cid: number): void => {
    if (cn.length === 0 || cid <= 0) return
    let arr = clientIdsByChar.get(cn)
    if (arr === undefined) {
      arr = []
      clientIdsByChar.set(cn, arr)
    }
    if (!arr.includes(cid)) arr.push(cid)
  }
  for (const rec of records) {
    if (rec.kind === 'eng_cb' && rec.name === 'GetDatabaseCharacter') {
      const args = rec.args as Record<string, unknown>
      pushCharCid(String(args.char ?? ''), Number(args.clientId ?? 0))
    }
  }
  // Fallback from c2s_recv 0x68 if GetDatabaseCharacter never fired (e.g. rejected token)
  for (const rec of records) {
    if (rec.kind === 'c2s_recv') {
      const hex = String(rec.hex ?? '')
      if (hex.startsWith('68') && hex.length >= 74) {
        const b = fromHex(hex)
        const nameSlice = b.subarray(21, 37)
        let end = nameSlice.indexOf(0)
        if (end < 0) end = nameSlice.length
        const cn = Buffer.from(nameSlice.subarray(0, end)).toString('ascii')
        pushCharCid(cn, Number(rec.clientId ?? 0))
      }
    }
  }

  // Build structured timeline, callbacks, saves, and S2C streams
  const timeline: Array<Record<string, unknown>> = []
  const expectedCallbacks: Array<Record<string, unknown>> = []
  const expectedSaves: Array<Record<string, unknown>> = []
  const serverSendsByClient = new Map<
    number,
    Array<{ readonly frame: number; readonly queue: number; readonly packets: FramedPacketRecord[] }>
  >()

  let maxFrame = 0
  let seq = 0
  for (const rec of records) {
    const frame = Number(rec.frame ?? 0)
    if (frame > maxFrame) maxFrame = frame
    const kind = String(rec.kind)
    if (kind === 'game_created') continue

    if (kind === 's2c_send') {
      const cid = Number(rec.clientId)
      const queue = Number(rec.queue)
      const ret = Number(rec.ret ?? 0)
      if (ret <= 0) continue
      const bytes = fromHex(String(rec.hex))
      const packets = splitUncompressedS2cChunk(bytes)
      let list = serverSendsByClient.get(cid)
      if (list === undefined) {
        list = []
        serverSendsByClient.set(cid, list)
      }
      list.push({ frame, queue, packets })
      timeline.push({ seq: seq++, frame, kind, clientId: cid, queue, packetCount: packets.length })
    } else if (kind === 'eng_cb') {
      const cbEntry = {
        frame,
        slot: String(rec.slot),
        slotIndex: Number(rec.slotIndex),
        name: String(rec.name),
        ret: String(rec.ret),
        args: rec.args,
      }
      expectedCallbacks.push(cbEntry)
      timeline.push({ seq: seq++, ...cbEntry, kind })
    } else if (kind === 'save_dump') {
      const fileName = String(rec.file)
      const saveBinPath = join(probeOutDir, fileName)
      const rawSave = new Uint8Array(readFileSync(saveBinPath))
      const dv = new DataView(rawSave.buffer, rawSave.byteOffset, rawSave.byteLength)
      const prefixLen = rawSave.byteLength >= 2 ? dv.getUint16(0, true) : 0
      const d2sBytes = rawSave.subarray(2)
      const checksumOk = d2sBytes.byteLength >= 765 ? verifyD2sChecksum(d2sBytes) : false
      let parsedSummary: Record<string, unknown> | null = null
      if (checksumOk) {
        const parsed = readD2s(d2sBytes)
        parsedSummary = {
          name: parsed.name,
          classId: parsed.classId,
          level: parsed.level,
          statusFlags: parsed.statusFlags,
          statusHex: `0x${parsed.statusFlags.toString(16).padStart(2, '0')}`,
          isDead: (parsed.statusFlags & 0x08) !== 0,
          isHardcore: (parsed.statusFlags & 0x04) !== 0,
          gold: parsed.attributes.gold,
          strength: parsed.attributes.strength,
          statPts: parsed.attributes.statPts,
          hitpointsFixed: parsed.attributes.hitpointsFixed,
        }
      }
      const saveRec = {
        frame,
        seq: Number(rec.seq),
        char: String(rec.char),
        acct: String(rec.acct),
        size: rawSave.byteLength,
        prefixLen,
        d2sSize: d2sBytes.byteLength,
        checksumValid: checksumOk,
        sha256: sha256Hex(rawSave),
        d2sSha256: sha256Hex(d2sBytes),
        playerData: String(rec.playerData),
        prefixedHex: toHex(rawSave),
        d2sHex: toHex(d2sBytes),
        parsed: parsedSummary,
      }
      expectedSaves.push(saveRec)
      timeline.push({
        seq: seq++,
        frame,
        kind,
        saveSeq: saveRec.seq,
        char: saveRec.char,
        size: saveRec.size,
        sha256: saveRec.sha256,
      })
    } else {
      timeline.push({ seq: seq++, ...rec })
    }
  }

  // Decode client wire captures & cross-verify against server-side s2c_send
  const expectedS2cByClient: Record<string, unknown> = {}
  const clientsOut: Array<Record<string, unknown>> = []

  const charConnCursor = new Map<string, number>()
  for (const cr of clientRuns) {
    const c = cr.spec
    const cursor = charConnCursor.get(c.charName) ?? 0
    charConnCursor.set(c.charName, cursor + 1)
    const cid = clientIdsByChar.get(c.charName)?.[cursor] ?? 0
    const saveBytes = new Uint8Array(readFileSync(join(OUT_SAVES_DIR, `${c.charName}.d2s`)))
    clientsOut.push({
      charName: c.charName,
      accountName: c.accountName,
      classId: c.classId,
      token: c.token,
      clientId: cid,
      saveFile: `saves/${c.charName}.d2s`,
      saveSha256: sha256Hex(saveBytes),
      saveSize: saveBytes.byteLength,
    })

    const wirePackets = existsSync(cr.binPath) ? decodeRawClientS2cBin(cr.binPath) : []
    const serverSends = serverSendsByClient.get(cid) ?? []
    const serverFlat: FramedPacketRecord[] = []
    for (const s of serverSends) {
      for (const p of s.packets) serverFlat.push(p)
    }

    // Cross-check: wire packets minus leading D2Net accept `0xAF 01` should match serverFlat
    // (note: if the client closes early or gets dropped while buffered packets are in flight,
    // serverFlat may have trailing packets sent right as TCP closes — record exact comparison!).
    const wireWithoutAf =
      wirePackets.length > 0 && wirePackets[0]!.opcode === 0xaf
        ? wirePackets.slice(1)
        : wirePackets
    const serverBytes = serverFlat.reduce((acc, p) => acc + p.len, 0)
    const wireBytes = wirePackets.reduce((acc, p) => acc + p.len, 0)
    const wireNoAfBytes = wireWithoutAf.reduce((acc, p) => acc + p.len, 0)
    let matchedPrefixCount = 0
    const minLen = Math.min(serverFlat.length, wireWithoutAf.length)
    for (let i = 0; i < minLen; i++) {
      if (serverFlat[i]!.hex === wireWithoutAf[i]!.hex) {
        matchedPrefixCount++
      } else {
        break
      }
    }

    const histogram: Record<string, number> = {}
    for (const p of serverFlat) {
      histogram[p.opcodeHex] = (histogram[p.opcodeHex] ?? 0) + 1
    }

    expectedS2cByClient[String(cid)] = {
      charName: c.charName,
      serverSends,
      serverPackets: serverFlat,
      clientWirePackets: wirePackets,
      serverUncompressedByteLength: serverBytes,
      clientWireByteLength: wireBytes,
      clientWireWithoutAfByteLength: wireNoAfBytes,
      serverVsWireExactMatch:
        serverFlat.length === wireWithoutAf.length && matchedPrefixCount === serverFlat.length,
      serverVsWireMatchedPrefixCount: matchedPrefixCount,
      opcodeHistogram: histogram,
    }
  }

  const callbackNames = expectedCallbacks.map((cb) => String(cb.name))
  const saveDbCount = callbackNames.filter((n) => n === 'SaveDatabaseCharacter').length
  const saveUnchangedCount = callbackNames.filter((n) => n === 'SaveUnchanged').length
  const ladderCount = callbackNames.filter((n) => n === 'UpdateCharacterLadder').length

  const fixture = {
    schemaVersion: 1,
    scenarioId: spec.id,
    description: spec.description,
    recordedWith: {
      stock113c: true,
      d2serverIni: false,
    },
    game: {
      gameId: Number(gameCreated.gameId),
      gameName: String(gameCreated.gameName),
      gamePass: String(gameCreated.gamePass),
      gameDesc: String(gameCreated.gameDesc),
      flags: Number(gameCreated.flags),
      flagsHex: String(gameCreated.flagsHex),
      arenaFlags: Number(gameCreated.arenaFlags),
      arenaFlagsHex: String(gameCreated.arenaFlagsHex),
      gameType: Number(gameCreated.gameType),
      templateBytes: gameCreated.templateBytes,
      difficulty: Number(gameCreated.difficulty),
      expansion: Number(gameCreated.expansion) !== 0,
      ladder: Number(gameCreated.ladder) !== 0,
      hardcore: (Number(gameCreated.flags) & 0x0800) !== 0,
      itemFormat: Number(gameCreated.itemFormat),
      gameData: Number(gameCreated.gameData),
      gameDataHex: String(gameCreated.gameDataHex),
      initSeed: Number(gameCreated.initSeed),
      initSeedHex: String(gameCreated.initSeedHex),
      objectSeed: Number(gameCreated.objectSeed),
      objectSeedHex: String(gameCreated.objectSeedHex),
      seedFixed: Number(gameCreated.seedFixed),
      gameSeedLo: Number(gameCreated.gameSeedLo),
      gameSeedHi: Number(gameCreated.gameSeedHi),
      monRegSeed: Number(gameCreated.monRegSeed),
    },
    hostConfig: {
      seasonStart: { lo: season.lo, hi: season.hi },
      playerInfo: { lo: playerInfo.lo, hi: playerInfo.hi },
      playerData: DEFAULT_PLAYER_DATA,
      rejectToken: spec.rejectToken ?? null,
      ...(spec.persistSaves === true ? { persistSaves: true } : {}),
      accountsByChar,
    },
    clients: clientsOut,
    timeline,
    expectedCallbacks,
    expectedS2cByClient,
    expectedSaves,
    summary: {
      totalFrames: maxFrame,
      callbackNames,
      saveDatabaseCharacterCount: saveDbCount,
      saveUnchangedCount,
      updateCharacterLadderCount: ladderCount,
    },
  }

  mkdirSync(OUT_DIR, { recursive: true })
  const outPath = join(OUT_DIR, `${spec.id}.json`)
  writeFileSync(outPath, `${JSON.stringify(fixture, null, 2)}\n`)
  console.log(
    `[ok] ${spec.id} -> frames=${maxFrame} cbs=[${callbackNames.join(', ')}] ` +
      `saves=${saveDbCount} unchanged=${saveUnchangedCount} ladder=${ladderCount}`,
  )
}

const SCENARIOS: readonly ScenarioSpec[] = [
  {
    id: 'first-player-empty-game',
    description: 'First player joins empty Exp SC NL realm game via 0x68 -> #10035 -> 0x6B and holds 2s.',
    serveSec: 4,
    flags: 0x00100004,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 8.0,
        mode: 'drop',
        extras: 'noping',
      },
    ],
  },
  {
    id: 'second-player-join',
    description: 'Client 1 joins empty Exp SC NL realm game, then staggered Client 2 joins occupied game; both sync roster (5A, 5B) with ordered EnterGame x2.',
    serveSec: 6,
    flags: 0x00100004,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 10.0,
        mode: 'drop',
        extras: 'noping',
      },
      {
        charName: 'RealmMate',
        accountName: 'TestAcctTwo',
        classId: 3,
        token: 0x5678,
        delaySec: 1.5,
        holdSec: 10.0,
        mode: 'drop',
        extras: 'noping',
      },
    ],
  },
  {
    id: 'leave-modified',
    description: 'Client 1 joins, drops 1 gold (C2S 0x50) and spends 1 strength stat point (C2S 0x3A), then sends C2S 0x69 -> SaveDatabaseCharacter (+0x0C) with 2B length prefix + LeaveGame (+0x04).',
    serveSec: 7,
    flags: 0x00100004,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 3.0,
        mode: 'leave',
        extras: 'noping',
        actions: '1.0:500100000001000000,1.4:3a0000',
      },
    ],
  },
  {
    id: 'leave-unchanged',
    description: 'Client 1 joins, performs no state-mutating actions, sends C2S 0x69 -> SaveUnchanged (+0x38), ZERO SaveDatabaseCharacter (+0x0C), LeaveGame (+0x04).',
    serveSec: 6,
    flags: 0x00100004,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 2.0,
        mode: 'leave',
        extras: 'noping',
      },
    ],
  },
  {
    id: 'kick-player',
    description: 'Client 1 & Client 2 enter; Client 2 spends 1 str (3a0000) so save commits; host invokes D2GSRemoveClientFromGame(RealmMate) -> Client 1 receives S2C 0x5A type 0 + S2C 0x5C + S2C 0x0A, SaveDatabaseCharacter fires for kicked RealmMate, SaveUnchanged fires for remaining RealmHero, LeaveGame fires for kicked RealmMate.',
    serveSec: 7,
    flags: 0x00100004,
    probeOpts: ['kick=RealmMate@4.5'],
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 10.0,
        mode: 'drop',
        extras: 'noping',
      },
      {
        charName: 'RealmMate',
        accountName: 'TestAcctTwo',
        classId: 3,
        token: 0x5678,
        delaySec: 1.5,
        holdSec: 10.0,
        mode: 'drop',
        extras: 'noping',
        actions: '0.8:3a0000',
      },
    ],
  },
  {
    id: 'end-all-games',
    description: 'Client 1 enters Exp SC NL game (drops 1 gold so save commits); host invokes D2GSEndAllGames() -> S2C B0, SaveDatabaseCharacter (bSaveMerc=1), S2C 06, LeaveGame (+0x04), CloseGame (+0x00).',
    serveSec: 6,
    flags: 0x00100004,
    probeOpts: ['endall@3.5'],
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 5.5,
        mode: 'drop',
        extras: 'noping',
        actions: '1.0:500100000001000000',
      },
    ],
  },
  {
    id: 'end-all-games-ladder',
    description: 'Ladder control for Scenario 6: LadderHero enters Exp SC Ladder game (0x00300004), drops 1 gold, host calls D2GSEndAllGames() (#10006) to record exact +0x28 UpdateCharacterLadder observation.',
    serveSec: 6,
    flags: 0x00300004,
    probeOpts: ['endall@3.5'],
    clients: [
      {
        charName: 'LadderHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 5.5,
        mode: 'drop',
        extras: 'noping',
        actions: '1.0:500100000001000000',
      },
    ],
  },
  {
    id: 'reject-ladder-in-nonladder',
    description: 'Ladder char (status 0x60, fresh playerInfo > seasonStart) attempts to join non-ladder game (0x00100004) -> S2C 0xB4 1A 00 00 00, zeroed LeaveGame, NO EnterGame.',
    serveSec: 5,
    flags: 0x00100004,
    clients: [
      {
        charName: 'LadderHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 2.0,
        mode: 'drop',
        extras: 'noping',
      },
    ],
  },
  {
    id: 'reject-nonladder-in-ladder',
    description: 'Non-ladder char (status 0x20) attempts to join ladder game (0x00300004) -> S2C 0xB4 19 00 00 00, zeroed LeaveGame, NO EnterGame.',
    serveSec: 5,
    flags: 0x00300004,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 2.0,
        mode: 'drop',
        extras: 'noping',
      },
    ],
  },
  {
    id: 'reject-ladder-expired-season',
    description: 'Ladder char (status 0x60) with playerInfo <= seasonStart (+0x54) attempts to join ladder game (0x00300004) -> stock 0x6FD0BB55 demotes to non-ladder -> S2C 0xB4 19 00 00 00, zeroed LeaveGame, NO EnterGame.',
    serveSec: 5,
    flags: 0x00300004,
    season: { hi: 0x01c00000, lo: 0x00000000 },
    playerInfo: { hi: 0x01b00000, lo: 0x00000000 },
    clients: [
      {
        charName: 'LadderHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 2.0,
        mode: 'drop',
        extras: 'noping',
      },
    ],
  },
  {
    id: 'hardcore-death-save',
    description: 'Hardcore char (status 0x24, 1 HP) walks into Blood Moor and is killed by a monster -> immediate SaveDatabaseCharacter (+0x0C) on death frame with status & 0x08 dead bit set, followed 2s later by C2S 0x69 leave.',
    serveSec: 22,
    flags: 0x00100804,
    clients: [
      {
        charName: 'HcHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 18.0,
        mode: 'leave',
        bloodMoorDeathBot: {
          waitAfterDeathSec: 2.0,
          leaveAfterDeath: true,
        },
      },
    ],
  },
  {
    id: 'softcore-death-control',
    description: 'Softcore control for Scenario 10: identical 1-HP char (status 0x20) killed in Blood Moor on same seed -> ZERO immediate SaveDatabaseCharacter (+0x0C) on death frame; saves only on subsequent C2S 0x69 leave.',
    serveSec: 22,
    flags: 0x00100004,
    clients: [
      {
        charName: 'ScHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 18.0,
        mode: 'leave',
        bloodMoorDeathBot: {
          waitAfterDeathSec: 2.0,
          leaveAfterDeath: true,
        },
      },
    ],
  },
  {
    id: 'mp-trade-and-save',
    description: 'Closed-realm 2-client atomic item+gold trade (RealmHero r01+250g <-> RealmMate r02+100g) followed by dual C2S 0x69 leave -> SaveDatabaseCharacter x2 with exact item & gold conservation.',
    serveSec: 12,
    flags: 0x00100004,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 10.0,
        mode: 'leave',
        mpTradeBot: {
          role: 'initiator',
          offerItemCode: 'r01',
          offerGold: 250,
        },
      },
      {
        charName: 'RealmMate',
        accountName: 'TestAcctTwo',
        classId: 3,
        token: 0x5678,
        delaySec: 1.0,
        holdSec: 10.0,
        mode: 'leave',
        mpTradeBot: {
          role: 'responder',
          offerItemCode: 'r02',
          offerGold: 100,
        },
      },
    ],
  },
  {
    id: 'mp-party-leave-rejoin',
    description: 'Closed-realm 2-client party + state mutation + C2S 0x69 leave (S2C 0x5C + SaveDatabaseCharacter persisted) + same-room rejoin with saved .d2s (FindPlayerToken x3, GetDatabaseCharacter x3, EnterGame x3).',
    serveSec: 15,
    flags: 0x00100004,
    persistSaves: true,
    clients: [
      {
        charName: 'RealmHero',
        accountName: 'TestAcct',
        classId: 1,
        token: 0x1234,
        holdSec: 13.0,
        mode: 'leave',
        mpPartyRejoinBot: { role: 'host' },
      },
      {
        charName: 'RealmMate',
        accountName: 'TestAcctTwo',
        classId: 3,
        token: 0x5678,
        delaySec: 1.0,
        holdSec: 6.0,
        mode: 'leave',
        mpPartyRejoinBot: { role: 'guest_first' },
      },
      {
        charName: 'RealmMate',
        accountName: 'TestAcctTwo',
        classId: 3,
        token: 0x5679,
        holdSec: 6.0,
        mode: 'leave',
        mpPartyRejoinBot: { role: 'guest_rejoin' },
      },
    ],
  },
]

function writeManifest(): void {
  const entries: Array<Record<string, unknown>> = []
  for (const spec of SCENARIOS) {
    const filePath = join(OUT_DIR, `${spec.id}.json`)
    if (!existsSync(filePath)) continue
    const raw = readFileSync(filePath)
    const parsed = JSON.parse(raw.toString('utf8')) as {
      readonly scenarioId: string
      readonly description: string
      readonly game: { readonly flagsHex: string; readonly initSeedHex: string; readonly objectSeedHex: string }
      readonly summary: Record<string, unknown>
    }
    entries.push({
      id: parsed.scenarioId,
      file: `${parsed.scenarioId}.json`,
      sha256: sha256Hex(new Uint8Array(raw)),
      description: parsed.description,
      flagsHex: parsed.game.flagsHex,
      initSeedHex: parsed.game.initSeedHex,
      objectSeedHex: parsed.game.objectSeedHex,
      summary: parsed.summary,
    })
  }
  const manifest = {
    schemaVersion: 1,
    stock113c: true,
    d2serverIni: false,
    savesDir: 'saves',
    scenarios: entries,
  }
  writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  console.log(`[manifest] wrote ${entries.length} scenarios to tests/fixtures/oracle/realm/manifest.json`)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let onlyIds: Set<string> | null = null
  let genOnly = false
  let manifestOnly = false
  for (const a of args) {
    if (a.startsWith('--only=')) {
      const list = a
        .slice('--only='.length)
        .split(',')
        .map((x) => x.trim())
        .filter((x) => x.length > 0)
      onlyIds = new Set<string>(list)
    } else if (a === '--generate-saves') {
      genOnly = true
    } else if (a === '--manifest-only') {
      manifestOnly = true
    }
  }

  if (manifestOnly) {
    writeManifest()
    return
  }

  generateStarterSaves()
  if (genOnly) return

  const scratchRoot = process.env.REALM_PROBE_SCRATCH_DIR ?? join(tmpdir(), 'd2-realm-probe-rec')
  mkdirSync(scratchRoot, { recursive: true })

  for (const spec of SCENARIOS) {
    if (onlyIds !== null && !onlyIds.has(spec.id)) continue
    await recordScenario(spec, scratchRoot)
  }
  writeManifest()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
