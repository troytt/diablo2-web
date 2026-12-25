#!/usr/bin/env npx tsx
/**
 * Tier 2 Single-Player Protocol Opcodes — Deterministic Real-DLL Out-of-Frame Recording Harness
 * (`group: 'K9-LONG'`, `s2cOutOfFrame: true`):
 *
 * Covers all 6 single-player F3+ reachable S2C opcodes not previously captured in committed
 * manifest play recordings (with zero synthetic cheats, `boundHotkeys = 0`, and start-act
 * `.d2s 0x7701` welcome-back bits `= 0` so F2 `s2cPre` stays inside `KNOWN_DLL_PRE_OPCODES`):
 *
 * 1. `k9-t2-s2c-0x8f-0x91-ping-welcome` (`t2-proto-welcome-0x91.d2s`, `d=0`, `seed=12345`):
 *    - Injects a 13-byte Queue-0 `C2S 0x6D` Ping on kernel frame 11 -> 33-byte `S2C 0x8F` Pong
 *      (`D2Game:0x6FC6A780`) in F12 `s2cPre`.
 *    - Uses Act 1 WP (`L1 -> L40` Lut Gholein) with `.d2s 0x7701` Normal welcome-back bits 8 & 9
 *      (`176:Atma`, `177:Drognan` per `D2Game:0x6FD27E50`) -> 26-byte `S2C 0x91` SetNPCTalk
 *      (`D2Game:0x6FC55B60 -> 0x6FC54C70`).
 * 2. `k9-t2-s2c-0x62-npc-close` (Act 2 Lv40 Sorceress from `a2g1-a2q1-radament`, `d=0`, `seed=12346`):
 *    - Opens NPC interaction (`C2S 0x13` + `C2S 0x2F`, without `C2S 0x30`) with Jerhyn (`201`,
 *      `uid=2`) in `L40` Lut Gholein, then runs north across the town gate into `L41` Rocky Waste.
 *    - `ACT2Q4` level-change handler (`D2Game:0x6FCE92F3`) calls `0x6FC68410`
 *      (`MONSTER_CloseAllNpcInteractionsAndNotify`), emitting 7-byte `S2C 0x62` EndNpcInteract
 *      (`[62, 01, 02 00 00 00, pad]`; uninitialized stack pad byte `+6` proved in
 *      `kb/network/d2game-s2c-62-end-npc-interact-padding-113c.md`).
 * 3. `k9-t2-s2c-0x9a-skill-proc-loc` (`t2-proto-paladin-0x9a.d2s`, `d=0`, `seed=12345`):
 *    - Derived cleanly from `k6s2c-act1-paladin.d2s` (`level=40`, `stat 13 exp=19,235,251` — 1 XP
 *      below Lv41 `19,235,252`, welcome bits cleared to `0`, timestamp `0`, checksum recomputed).
 *    - Walks into Blood Moor and defeats monsters so natural level-up triggers
 *      `item_skillonlevelup` -> 17-byte `S2C 0x9A` SkillTriggeredOnLocation (`D2Game:0x6FC9ADF0`).
 * 4. `k9-t2-s2c-0xa2-merc-expword` (`k6s2c-nm-sorc.d2s`, `d=1`, `seed=12345`):
 *    - Uses coherent Lv40 Sorceress (`exp=18,000,000`) with hired Lv35 Act 1 Rogue merc
 *      (`type=1, exp=4,630,500`, zero cheats).
 *    - Defeats Nightmare Blood Moor monsters with Fire Ball -> merc XP delta `3,334` (`0x0D06`,
 *      inside `[255, 65534]`) -> 8-byte `S2C 0xA2` MercExpWord (`D2Game:0x6FCABB10`).
 * 5. `k9-t2-s2c-0x6a-block-target` (`t2-proto-barb-0x6a.d2s`, `d=1`, `seed=12346`):
 *    - Derived cleanly from `k6s4-barb-corpses-throw-procs.d2s` (coherent Lv40 Barbarian,
 *      `exp=18,000,000`, `stat 14 gold=250,000` within Lv40 cap `400,000`, NM Act 1 active,
 *      `boundHotkeys=0`, `welcome=0`, timestamp `0`, checksum recomputed).
 *    - Hires an Act 1 Rogue merc from Kashya (150), warps to Nightmare Jail Level 1 (`L29`),
 *      casts Battle Orders (`149`) + Shout (`138`), and casts Barbarian `Taunt` (`Skill #137`,
 *      9-frame action delay) on `22:fallen4` (`uid=31`) at F341 so `Taunt` lands on F350 — the
 *      exact same frame the Rogue's arrow is blocked (`D2Game:0x6FCAF070` executes Missile events
 *      `0x6FCAE9A0` BEFORE Player events `0x6FCAECC0`: arrow block sets `mode=6`, `dwFlags|=1`,
 *      `pTargetUnit=0` via `0x6FC5AFD8 -> 0x6FCFCF20 -> 0x6FCFD0D4`; same-frame `Taunt`
 *      `0x6FC49000` sets `pTargetUnit=pPlayer` via `0x6FC4921B -> D2Common.#11129 (0x6FD80E80)`
 *      without changing mode -> end-of-frame `0x6FD135C0 @ 0x6FD13978 -> 0x6FCAC160` emits
 *      12-byte `S2C 0x6A` `6a1f00000012000100000000`, zero uninitialized padding bytes).
 *
 * Usage:
 *   env -u ORACLE_PREFIX -u ORACLE_DISPLAY ORACLE_BUILD="$OB" \
 *     npx tsx tools/oracle/record-k9-t2-protocol-opcodes.ts \
 *     [--only ping-welcome|npc-close|skill-proc-loc|merc-expword|block-target] \
 *     [--no-oracle] [--allow-diverged] [--scratch-out <dir>]
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createMapServiceAreaLevelSource } from '../../src/client/map/map-service-area-source.ts'
import {
  bytesToHex,
  hexToBytes,
  type LocalAreaBootstrapResolver,
} from '../../src/netproto/index.ts'
import {
  LocalKernelD2gsAdapter113c,
  PlayRecorder113c,
  exportPlayRecording113c,
  parsePlayRecordingBundle113c,
  playRecordingBase64ToBytes,
  type PlayRecordingBundle113c,
} from '../../src/server-host/index.ts'
import { createAreaBootstrapResolver } from '../../src/server-host/area-bootstrap.ts'
import { loadMapServiceFromDir } from '../lib/node-map-loader.ts'
import {
  BotDriver,
  C2S_UNIT_TYPE_MONSTER,
  encodeHireMercenary,
  encodeInteractWithEntity,
  encodeNpcCancel,
  encodeNpcInit,
  encodeRightSkillOnLocation,
  encodeRightSkillOnUnit,
  encodeSelectSkill,
  readActiveUnits,
} from './bot/index.ts'
import { importPlayRecording } from './import-play-recording.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '../..')
const TILES_DIR = resolve(REPO_ROOT, 'public/act-packs/tiles')
const K9_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/saves/k9')
const K6_S2C_DIR = resolve(REPO_ROOT, 'tools/oracle/k6-s2c/scenarios')
const K6_S2C_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/k6-s2c/saves')
const K6_S4_SAVES_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/k6-s4/saves')
const BOT_REC_DIR = resolve(REPO_ROOT, 'tests/fixtures/oracle/play/bot-recordings')

const DEFAULT_SEED = 12345
const A2_JERHYN_SEED = 12346
const BARB_0X6A_SEED = 12346
const BARB_0X6A_WP = 29 // Nightmare Jail Level 1 (22:fallen4 blocks arrows cleanly)
const BARB_0X6A_GOLD = 250_000
const BARB_0X6A_TAUNT_CAST_FRAME = 341
const BARB_0X6A_TAUNT_TARGET_UID = 31
const Q0_PING_HEX = `6d${'00'.repeat(12)}` // 13B Queue-0 C2S 0x6D Ping (D2Game:0x6FC6A780)
const PALADIN_LV40_NEAR_LV41_EXP = 19_235_251 // Lv40=[17,270,791..19,235,251], Lv41=19,235,252

/** v1.13c `ItemStatCost.txt` `CSvBits` for `.d2s` `gf` player stat IDs `0..15`. */
const D2S_GF_CSVBITS: Readonly<Record<number, number>> = {
  0: 10,
  1: 10,
  2: 10,
  3: 10,
  4: 10,
  5: 8,
  6: 21,
  7: 21,
  8: 21,
  9: 21,
  10: 21,
  11: 21,
  12: 7,
  13: 32,
  14: 25,
  15: 25,
}

// ---------------------------------------------------------------------------
// Deterministic `.d2s` Helpers (zero timestamp + canonical rotate-add checksum)
// ---------------------------------------------------------------------------

function zeroTimestampAndRechecksumD2s(raw: Uint8Array): Uint8Array {
  const out = new Uint8Array(raw)
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  dv.setUint32(0x30, 0, true)
  dv.setUint32(0x0c, 0, true)
  let chk = 0
  for (let i = 0; i < out.length; i++) {
    const carry = (chk >>> 31) & 1
    chk = (((chk << 1) >>> 0) + out[i]! + carry) >>> 0
  }
  dv.setUint32(0x0c, chk, true)
  return out
}

function patchD2sWelcomeBackBits(
  raw: Uint8Array,
  difficulty: 0 | 1 | 2,
  mask8: readonly [number, number, number, number, number, number, number, number],
): Uint8Array {
  const out = new Uint8Array(raw)
  let npcOff = -1
  for (let i = 0x250; i < Math.min(out.length - 0x34, 0x340); i++) {
    if (
      out[i] === 0x01 &&
      out[i + 1] === 0x77 &&
      out[i + 2] === 0x34 &&
      out[i + 3] === 0x00
    ) {
      npcOff = i
      break
    }
  }
  if (npcOff < 0) {
    throw new Error('Could not locate .d2s 0x7701 NPC intro/welcome section')
  }
  // Layout: +0x00 magic (01 77), +0x02 size (34 00), +0x04..+0x1B intro[3*8], +0x1C..+0x33 welcome[3*8]
  const base = npcOff + 0x1c + difficulty * 8
  for (let i = 0; i < 8; i++) {
    out[base + i] = mask8[i]! & 0xff
  }
  return zeroTimestampAndRechecksumD2s(out)
}

function patchD2sGfStat(raw: Uint8Array, targetStatId: number, newValue: number): Uint8Array {
  const out = new Uint8Array(raw)
  let gfOff = -1
  for (let i = 0x250; i < out.length - 2; i++) {
    if (out[i] === 0x67 && out[i + 1] === 0x66) {
      gfOff = i
      break
    }
  }
  if (gfOff < 0) {
    throw new Error('Could not locate .d2s gf attribute section')
  }
  let bitPos = 0
  const readBits = (width: number): number => {
    let acc = 0
    for (let i = 0; i < width; i++) {
      const bit = (out[gfOff + 2 + (bitPos >>> 3)]! >>> (bitPos & 7)) & 1
      acc = (acc | (bit << i)) >>> 0
      bitPos++
    }
    return acc
  }
  const writeBits = (startBit: number, width: number, value: number): void => {
    for (let i = 0; i < width; i++) {
      const p = startBit + i
      const byteIdx = gfOff + 2 + (p >>> 3)
      if (((value >>> i) & 1) !== 0) {
        out[byteIdx] = (out[byteIdx]! | (1 << (p & 7))) & 0xff
      } else {
        out[byteIdx] = (out[byteIdx]! & ~(1 << (p & 7))) & 0xff
      }
    }
  }
  while (true) {
    const statId = readBits(9)
    if (statId === 0x1ff) break
    const width = D2S_GF_CSVBITS[statId]
    if (width === undefined) {
      throw new Error(`Unsupported .d2s gf statId ${statId}`)
    }
    const startBit = bitPos
    readBits(width)
    if (statId === targetStatId) {
      writeBits(startBit, width, newValue >>> 0)
      return zeroTimestampAndRechecksumD2s(out)
    }
  }
  throw new Error(`Stat ${targetStatId} not found in .d2s gf section`)
}

function upsertD2sGfStatAndDiff(
  raw: Uint8Array,
  targetStatId: number,
  newValue: number,
  activeDiff: 0 | 1 | 2,
  activeAct: number,
): Uint8Array {
  const b = new Uint8Array(raw)
  b[0xa8] = 0
  b[0xa9] = 0
  b[0xaa] = 0
  b[0xa8 + activeDiff] = 0x80 | (activeAct & 7)
  let gfOff = -1
  for (let i = 0x250; i < b.length - 2; i++) {
    if (b[i] === 0x67 && b[i + 1] === 0x66) {
      gfOff = i
      break
    }
  }
  if (gfOff < 0) throw new Error('Could not locate .d2s gf section')
  let ifOff = -1
  for (let i = gfOff + 2; i < b.length - 2; i++) {
    if (b[i] === 0x69 && b[i + 1] === 0x66) {
      ifOff = i
      break
    }
  }
  if (ifOff < 0) throw new Error('Could not locate .d2s if section after gf')
  const bits: number[] = []
  for (let i = gfOff + 2; i < ifOff; i++) {
    for (let k = 0; k < 8; k++) bits.push((b[i]! >>> k) & 1)
  }
  let pos = 0
  const rb = (n: number): number => {
    let v = 0
    for (let k = 0; k < n; k++) v = (v | ((bits[pos++] ?? 0) << k)) >>> 0
    return v
  }
  const stats: Array<[number, number]> = []
  while (pos + 9 <= bits.length) {
    const id = rb(9)
    if (id === 0x1ff) break
    const w = D2S_GF_CSVBITS[id]
    if (w === undefined) throw new Error(`Unsupported .d2s gf statId ${id}`)
    stats.push([id, rb(w)])
  }
  const existing = stats.findIndex(([id]) => id === targetStatId)
  if (existing >= 0) {
    stats[existing] = [targetStatId, newValue >>> 0]
  } else {
    stats.push([targetStatId, newValue >>> 0])
    stats.sort((x, y) => x[0] - y[0])
  }
  const outBits: number[] = []
  const wb = (v: number, n: number): void => {
    for (let k = 0; k < n; k++) outBits.push((v >>> k) & 1)
  }
  for (const [id, v] of stats) {
    const w = D2S_GF_CSVBITS[id]!
    wb(id, 9)
    wb(v, w)
  }
  wb(0x1ff, 9)
  while (outBits.length % 8 !== 0) outBits.push(0)
  const statBytes = new Uint8Array(outBits.length / 8)
  for (let i = 0; i < statBytes.length; i++) {
    for (let k = 0; k < 8; k++) statBytes[i] = (statBytes[i]! | (outBits[i * 8 + k]! << k)) & 0xff
  }
  const out = new Uint8Array(gfOff + 2 + statBytes.length + (b.length - ifOff))
  out.set(b.subarray(0, gfOff + 2), 0)
  out.set(statBytes, gfOff + 2)
  out.set(b.subarray(ifOff), gfOff + 2 + statBytes.length)
  new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(0x08, out.length, true)
  return zeroTimestampAndRechecksumD2s(out)
}

function assertCleanHotkeys(raw: Uint8Array, label: string): void {
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  for (let i = 0; i < 16; i++) {
    const slot = dv.getUint32(0x38 + i * 4, true)
    if (slot !== 0xffff) {
      throw new Error(`${label}: hotkey slot ${i} is bound (0x${slot.toString(16)}), expected 0xFFFF`)
    }
  }
}

function writeAuthorSave(filename: string, bytes: Uint8Array): Uint8Array {
  assertCleanHotkeys(bytes, filename)
  mkdirSync(K9_SAVES_DIR, { recursive: true })
  writeFileSync(join(K9_SAVES_DIR, filename), bytes)
  return bytes
}

function collectF3Opcodes(
  adapter: LocalKernelD2gsAdapter113c,
  watch: ReadonlySet<string>,
): { readonly hits: Array<{ readonly frame: number; readonly hex: string }>; readonly unsub: () => void } {
  const hits: Array<{ readonly frame: number; readonly hex: string }> = []
  const unsub = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    if (pkt.frame < 3) return
    const hex = bytesToHex(pkt.bytes)
    if (watch.has(hex.slice(0, 2))) {
      hits.push({ frame: pkt.frame, hex })
    }
  })
  return { hits, unsub }
}

// ---------------------------------------------------------------------------
// 1. k9-t2-s2c-0x8f-0x91-ping-welcome (S2C 0x8F Pong + S2C 0x91 SetNPCTalk)
// ---------------------------------------------------------------------------

function recordPingWelcome(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const tag = 'k9-t2-s2c-0x8f-0x91-ping-welcome'
  const base = new Uint8Array(readFileSync(join(K9_SAVES_DIR, 'k9-core-merc-a1-a3.d2s')))
  // Keep Act 1 welcome bits (bits 1..6) = 0 so F2 join stays inside KNOWN_DLL_PRE_OPCODES.
  // Set Act 2 Normal welcome-back bits 8 (176:Atma) & 9 (177:Drognan) -> byte +1 = 0x03.
  const d2s = writeAuthorSave(
    't2-proto-welcome-0x91.d2s',
    patchD2sWelcomeBackBits(base, 0, [0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]),
  )

  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'Oracle',
    d2s,
    difficulty: 0,
    mapSeed: DEFAULT_SEED,
    playersX: 1,
    resolveAreaBootstrap,
    playRecorder: new PlayRecorder113c(),
  })
  const { hits, unsub } = collectF3Opcodes(adapter, new Set(['8f', '91']))
  try {
    const driver = new BotDriver(adapter)
    // Advance to kernel frame 11, then feed 13B Queue-0 C2S 0x6D Ping (emits S2C 0x8F in F12 s2cPre).
    driver.stepFrames(9)
    if (adapter.bridge.frame !== 11) {
      throw new Error(`[${tag}] expected frame 11 before ping, got ${adapter.bridge.frame}`)
    }
    if (!adapter.bridge.feedC2SPacket(adapter.handle.clientId, hexToBytes(Q0_PING_HEX))) {
      throw new Error(`[${tag}] Queue-0 C2S 0x6D Ping rejected at frame 11`)
    }
    driver.stepFrames(2)

    // Use Act 1 waypoint to warp L1 -> L40 (Lut Gholein) -> triggers S2C 0x91 (Act 1, Atma + Drognan).
    driver.useWaypoint(40)
    driver.stepFrames(10)

    const p = driver.observePlayer()
    if (p.areaId !== 40) {
      throw new Error(`[${tag}] expected areaId 40 after WP, got ${p.areaId}`)
    }
    const has8f = hits.some((h) => h.hex.startsWith('8f'))
    const has91 = hits.some((h) => h.hex.startsWith('91'))
    if (!has8f || !has91) {
      throw new Error(`[${tag}] missing expected opcode(s): hits=${JSON.stringify(hits)}`)
    }
    console.log(`[${tag}] frames=${adapter.bridge.frame} area=${p.areaId} hits=${JSON.stringify(hits)}`)
    return exportPlayRecording113c(adapter, {
      name: tag,
      description:
        'Tier 2 SP protocol parity: Queue-0 C2S 0x6D Ping (13B) -> S2C 0x8F Pong (33B, D2Game:0x6FC6A780) in F12 s2cPre + Act 1->Act 2 WP (L1->L40) with .d2s 0x7701 welcome-back bits 8..9 (Atma, Drognan) -> S2C 0x91 SetNPCTalk (26B, D2Game:0x6FC55B60)',
    })
  } finally {
    unsub()
  }
}

// ---------------------------------------------------------------------------
// 2. k9-t2-s2c-0x62-npc-close (S2C 0x62 EndNpcInteract)
// ---------------------------------------------------------------------------

function recordNpcClose0x62(resolveAreaBootstrap: LocalAreaBootstrapResolver): PlayRecordingBundle113c {
  const tag = 'k9-t2-s2c-0x62-npc-close'
  const a2Base = parsePlayRecordingBundle113c(
    JSON.parse(readFileSync(join(BOT_REC_DIR, 'a2g1-a2q1-radament.d2play.json'), 'utf8')),
  )
  const d2s = playRecordingBase64ToBytes(a2Base.d2sBase64)
  assertCleanHotkeys(d2s, tag)

  const adapter = new LocalKernelD2gsAdapter113c({
    charName: a2Base.scenario.charName,
    d2s,
    difficulty: 0,
    mapSeed: A2_JERHYN_SEED,
    playersX: 1,
    resolveAreaBootstrap,
    playRecorder: new PlayRecorder113c(),
  })
  const { hits, unsub } = collectF3Opcodes(adapter, new Set(['62', '27']))
  try {
    const driver = new BotDriver(adapter)
    driver.stepFrames(2)
    const jerhyn = readActiveUnits(adapter).monsters.find((u) => u.classId === 201)
    if (jerhyn === undefined) {
      throw new Error(`[${tag}] Jerhyn (201) not found in L40 spawn neighborhood`)
    }
    // Open NPC interaction (C2S 0x13 + C2S 0x2F) and leave it open (no C2S 0x30).
    driver.walkTo(jerhyn.x, jerhyn.y, { maxFrames: 60 })
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, jerhyn.unitId))
    driver.stepFrames(2)
    driver.sendC2S(encodeNpcInit(jerhyn.unitId))
    driver.stepFrames(2)
    if (!hits.some((h) => h.hex.startsWith('27'))) {
      throw new Error(`[${tag}] expected S2C 0x27 after opening Jerhyn interaction`)
    }

    // Run north through Lut Gholein town gate into L41 Rocky Waste (C2S 0x03 keeps interaction
    // open, triggering ACT2Q4 level-change callback 0x6FCE92F3 -> 0x6FC68410 -> S2C 0x62).
    const northGateHops: readonly (readonly [number, number])[] = [
      [5125, 5150],
      [5095, 5120],
      [5095, 5060],
      [5095, 5025],
      [5095, 5005],
      [5095, 4990],
    ]
    for (const [gx, gy] of northGateHops) {
      driver.walkTo(gx, gy, { maxFrames: 180 })
      if (driver.observePlayer().areaId !== 40) break
    }
    driver.stepFrames(8)

    const hits62 = hits.filter((h) => h.hex.startsWith('62'))
    if (hits62.length === 0) {
      throw new Error(
        `[${tag}] expected S2C 0x62 on L40->L41 transition, area=${driver.observePlayer().areaId}`,
      )
    }
    console.log(
      `[${tag}] frames=${adapter.bridge.frame} area=${driver.observePlayer().areaId} hits62=${JSON.stringify(hits62)}`,
    )
    return exportPlayRecording113c(adapter, {
      name: tag,
      description:
        'Tier 2 SP protocol parity: open NPC interaction with Jerhyn (201, C2S 0x13+0x2F without 0x30) in L40 Lut Gholein, then run north into L41 Rocky Waste -> ACT2Q4 0x6FCE92F3 -> MONSTER_CloseAllNpcInteractionsAndNotify (0x6FC68410) -> S2C 0x62 EndNpcInteract (7B)',
    })
  } finally {
    unsub()
  }
}

// ---------------------------------------------------------------------------
// 3. k9-t2-s2c-0x9a-skill-proc-loc (S2C 0x9A SkillTriggeredOnLocation)
// ---------------------------------------------------------------------------

interface K6ScenarioJson {
  readonly seed: number
  readonly difficulty: 0 | 1 | 2
  readonly frames: number
  readonly inputs: readonly { readonly frame: number; readonly c2s: string }[]
}

function recordSkillProcLoc0x9a(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const tag = 'k9-t2-s2c-0x9a-skill-proc-loc'
  const base = new Uint8Array(readFileSync(join(K6_S2C_SAVES_DIR, 'k6s2c-act1-paladin.d2s')))
  // Coherent Lv40 Paladin (1 XP below Lv41) with Act 1 welcome bits zeroed so F2 s2cPre stays clean.
  const withExp = patchD2sGfStat(base, 13, PALADIN_LV40_NEAR_LV41_EXP)
  const d2s = writeAuthorSave(
    't2-proto-paladin-0x9a.d2s',
    patchD2sWelcomeBackBits(withExp, 0, [0, 0, 0, 0, 0, 0, 0, 0]),
  )
  const sc = JSON.parse(
    readFileSync(join(K6_S2C_DIR, 'k6s2c-act1-repair-merc-intro.json'), 'utf8'),
  ) as K6ScenarioJson
  // Omit C2S 0x35 RepairAll (requires oracleSetGold in original K6 scenario; unneeded for 0x9A).
  const inputs = sc.inputs.filter((inp) => !inp.c2s.toLowerCase().startsWith('35'))

  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'Oracle',
    d2s,
    difficulty: 0,
    mapSeed: sc.seed,
    playersX: 1,
    resolveAreaBootstrap,
    playRecorder: new PlayRecorder113c(),
  })
  const { hits, unsub } = collectF3Opcodes(adapter, new Set(['9a']))
  try {
    const cid = adapter.handle.clientId
    let cursor = 0
    let stopFrame = sc.frames
    while (adapter.bridge.frame < stopFrame) {
      const f = adapter.bridge.frame
      while (cursor < inputs.length && inputs[cursor]!.frame === f) {
        adapter.bridge.feedC2SPacket(cid, hexToBytes(inputs[cursor]!.c2s))
        cursor++
      }
      adapter.bridge.stepFrame()
      if (hits.length > 0 && stopFrame === sc.frames) {
        stopFrame = Math.min(sc.frames, adapter.bridge.frame + 15)
      }
    }
    if (hits.length === 0) {
      throw new Error(`[${tag}] expected S2C 0x9A on Lv40->41 combat level-up proc`)
    }
    console.log(`[${tag}] frames=${adapter.bridge.frame} hits=${JSON.stringify(hits)}`)
    return exportPlayRecording113c(adapter, {
      name: tag,
      description:
        'Tier 2 SP protocol parity: Lv40 Paladin (exp=19,235,251 baked cleanly into .d2s, zero cheats) fights Blood Moor monsters -> natural Lv41 level-up triggers item_skillonlevelup -> S2C 0x9A SkillTriggeredOnLocation (17B, D2Game:0x6FC9ADF0)',
    })
  } finally {
    unsub()
  }
}

// ---------------------------------------------------------------------------
// 4. k9-t2-s2c-0xa2-merc-expword (S2C 0xA2 MercExpWord)
// ---------------------------------------------------------------------------

function recordMercExpWord0xa2(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const tag = 'k9-t2-s2c-0xa2-merc-expword'
  const base = new Uint8Array(readFileSync(join(K6_S2C_SAVES_DIR, 'k6s2c-nm-sorc.d2s')))
  // Already coherent Lv40 Sorc (exp=18,000,000) + hired Lv35 Rogue merc (type=1, exp=4,630,500),
  // boundHotkeys=0, welcome=0. Reuse unmodified (zero oracleSetExp).
  assertCleanHotkeys(base, tag)
  const sc = JSON.parse(
    readFileSync(join(K6_S2C_DIR, 'k6s2c-nm-merc-expword.json'), 'utf8'),
  ) as K6ScenarioJson

  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'Oracle',
    d2s: base,
    difficulty: 1,
    mapSeed: sc.seed,
    playersX: 1,
    resolveAreaBootstrap,
    playRecorder: new PlayRecorder113c(),
  })
  const { hits, unsub } = collectF3Opcodes(adapter, new Set(['a2']))
  try {
    const cid = adapter.handle.clientId
    let cursor = 0
    const targetFrames = 320
    while (adapter.bridge.frame < targetFrames) {
      const f = adapter.bridge.frame
      while (cursor < sc.inputs.length && sc.inputs[cursor]!.frame === f) {
        adapter.bridge.feedC2SPacket(cid, hexToBytes(sc.inputs[cursor]!.c2s))
        cursor++
      }
      adapter.bridge.stepFrame()
    }
    if (hits.length === 0) {
      throw new Error(`[${tag}] expected S2C 0xA2 on Nightmare Blood Moor kills`)
    }
    console.log(`[${tag}] frames=${adapter.bridge.frame} hits=${JSON.stringify(hits)}`)
    return exportPlayRecording113c(adapter, {
      name: tag,
      description:
        'Tier 2 SP protocol parity: Nightmare (d=1) coherent Lv40 Sorceress (exp=18M) with Lv35 Act 1 Rogue merc (zero cheats) kills NM Blood Moor monsters with Fire Ball -> merc XP delta 3,334 (0x0D06 in [255,65534]) -> S2C 0xA2 MercExpWord (8B, D2Game:0x6FCABB10)',
    })
  } finally {
    unsub()
  }
}

// ---------------------------------------------------------------------------
// 5. k9-t2-s2c-0x6a-block-target (S2C 0x6A NPCAction — mode=6 block + target)
// ---------------------------------------------------------------------------

function recordBlockTarget0x6a(
  resolveAreaBootstrap: LocalAreaBootstrapResolver,
): PlayRecordingBundle113c {
  const tag = 'k9-t2-s2c-0x6a-block-target'
  const base = new Uint8Array(
    readFileSync(join(K6_S4_SAVES_DIR, 'k6s4-barb-corpses-throw-procs.d2s')),
  )
  // Coherent Lv40 Barbarian (exp=18,000,000, gold=250,000 <= Lv40 cap 400,000, NM Act 1 active,
  // boundHotkeys=0, welcome=0, no pre-hired merc).
  const d2s = writeAuthorSave(
    't2-proto-barb-0x6a.d2s',
    upsertD2sGfStatAndDiff(base, 14, BARB_0X6A_GOLD, 1, 0),
  )

  const adapter = new LocalKernelD2gsAdapter113c({
    charName: 'Oracle',
    d2s,
    difficulty: 1,
    mapSeed: BARB_0X6A_SEED,
    playersX: 1,
    resolveAreaBootstrap,
    playRecorder: new PlayRecorder113c(),
  })
  let mercId = 0
  const unsubMerc = adapter.bridge.onUncompressedS2CPacket((pkt) => {
    if (pkt.bytes[0] === 0x4e && mercId === 0) {
      mercId = pkt.bytes[1]! | (pkt.bytes[2]! << 8)
    }
  })
  const { hits, unsub } = collectF3Opcodes(adapter, new Set(['6a']))
  try {
    const driver = new BotDriver(adapter)
    driver.stepFrames(2)

    // Hire Act 1 Rogue merc from Kashya (150 -> merc 271): arrows collide in Phase 1 Missile
    // events (0x6FCAF070 -> 0x6FCAE9A0) BEFORE Phase 2 Player events (0x6FCAECC0).
    const kashya = readActiveUnits(adapter).monsters.find((u) => u.classId === 150)
    if (kashya === undefined) {
      throw new Error(`[${tag}] Kashya (150) not found in L1`)
    }
    driver.walkTo(kashya.x, kashya.y, { maxFrames: 80 })
    driver.sendC2S(encodeInteractWithEntity(C2S_UNIT_TYPE_MONSTER, kashya.unitId))
    driver.stepFrames(2)
    driver.sendC2S(encodeNpcInit(kashya.unitId))
    driver.stepFrames(2)
    const reqMercList = new Uint8Array(13)
    const reqDv = new DataView(reqMercList.buffer)
    reqMercList[0] = 0x38
    reqDv.setUint32(1, 3, true)
    reqDv.setUint32(5, kashya.unitId, true)
    driver.sendC2S(reqMercList)
    driver.stepFrames(2)
    if (mercId === 0) {
      throw new Error(`[${tag}] did not receive S2C 0x4E merc list from Kashya`)
    }
    driver.sendC2S(encodeHireMercenary(kashya.unitId, mercId))
    driver.stepFrames(2)
    driver.sendC2S(encodeNpcCancel(kashya.unitId))
    driver.stepFrames(1)

    const merc = readActiveUnits(adapter).monsters.find((u) => u.classId === 271)
    if (merc === undefined) {
      throw new Error(`[${tag}] Act 1 Rogue merc (271) not hired`)
    }

    // Warp to Nightmare Jail Level 1 (L29), buff Battle Orders (149) + Shout (138), then select
    // Barbarian Taunt (Skill #137, SrvDo 0x6FC49000 -> D2Common.#11129 @ 0x6FC4921B).
    driver.useWaypoint(BARB_0X6A_WP)
    driver.sendC2S(encodeSelectSkill('right', 149))
    driver.stepFrames(1)
    {
      const pl = driver.observePlayer()
      driver.sendC2S(encodeRightSkillOnLocation(pl.x, pl.y))
      driver.stepFrames(14)
    }
    driver.sendC2S(encodeSelectSkill('right', 138))
    driver.stepFrames(1)
    {
      const pl = driver.observePlayer()
      driver.sendC2S(encodeRightSkillOnLocation(pl.x, pl.y))
      driver.stepFrames(14)
    }
    driver.sendC2S(encodeSelectSkill('right', 137))
    driver.stepFrames(1)

    // Cast Taunt (actionFrame=+9) at F341 so 0x6FC49000 executes on F350 right after the Rogue's
    // arrow triggers MONMODE_BLOCK (mode=6, dwFlags|=1) on 22:fallen4 (uid=31).
    let didCast = false
    const origSend = driver.sendC2S.bind(driver)
    driver.sendC2S = (pkt: Uint8Array) => {
      if (didCast) return
      origSend(pkt)
    }
    const origStep = adapter.bridge.stepFrame.bind(adapter.bridge)
    adapter.bridge.stepFrame = () => {
      if (!didCast && adapter.bridge.frame === BARB_0X6A_TAUNT_CAST_FRAME) {
        origSend(encodeRightSkillOnUnit(C2S_UNIT_TYPE_MONSTER, BARB_0X6A_TAUNT_TARGET_UID))
        didCast = true
      }
      return origStep()
    }

    const blockers = new Set([
      0, 1, 2, 3, 4, 19, 20, 21, 22, 23, 58, 59, 60, 61, 62, 238, 239, 240, 241, 242, 310, 311,
      312,
    ])
    const exploreDirs: readonly (readonly [number, number])[] = [
      [-22, 0],
      [0, 22],
      [22, 0],
      [0, -22],
    ]
    for (let s = 0; s < 35; s++) {
      const u = readActiveUnits(adapter)
      const pl = driver.observePlayer()
      if (pl.hp < 100) break
      const pref = u.monsters.filter(
        (mo) =>
          mo.unitId !== merc.unitId &&
          mo.classId !== 271 &&
          mo.animMode !== 0 &&
          mo.animMode !== 12 &&
          blockers.has(mo.classId),
      )
      if (pref.length > 0) {
        pref.sort((a, b) => Math.hypot(a.x - pl.x, a.y - pl.y) - Math.hypot(b.x - pl.x, b.y - pl.y))
        const target = pref[0]!
        const dist = Math.hypot(target.x - pl.x, target.y - pl.y)
        if (dist > 14) {
          driver.walkTo(target.x, target.y, { maxFrames: 20 })
        } else if (dist < 4) {
          const dx = pl.x - target.x
          const dy = pl.y - target.y
          const len = Math.max(1, Math.hypot(dx, dy))
          driver.walkTo(Math.round(pl.x + (dx / len) * 10), Math.round(pl.y + (dy / len) * 10), {
            maxFrames: 18,
          })
        } else {
          driver.stepFrames(18)
        }
      } else {
        const [dx, dy] = exploreDirs[Math.floor(s / 5) % exploreDirs.length]!
        driver.walkTo(pl.x + dx, pl.y + dy, { maxFrames: 25 })
      }
      if (adapter.bridge.frame > BARB_0X6A_TAUNT_CAST_FRAME + 20) break
    }
    adapter.bridge.stepFrame = origStep
    driver.sendC2S = origSend

    if (hits.length === 0) {
      throw new Error(`[${tag}] expected S2C 0x6A when Taunt lands on same frame as arrow block`)
    }
    console.log(`[${tag}] frames=${adapter.bridge.frame} hits=${JSON.stringify(hits)}`)
    return exportPlayRecording113c(adapter, {
      name: tag,
      description:
        'Tier 2 SP protocol parity: Nightmare Jail Level 1 (d=1, seed=12346) — Act 1 Rogue merc arrow blocked by 22:fallen4 (uid=31) in Phase 1 Missile events (0x6FCAF070->0x6FCAE9A0->0x6FC5AFD8->0x6FCFD0D4: mode=6, dwFlags|=1) + Barbarian Taunt (0x6FC49000->D2Common.#11129 0x6FD80E80) in Phase 2 Player events (0x6FCAECC0) on exact same frame F350 -> end-of-frame 0x6FD135C0@0x6FD13978->0x6FCAC160 emits 12B S2C 0x6A NPCAction (6a1f00000012000100000000)',
    })
  } finally {
    unsub()
    unsubMerc()
  }
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

type JobKey = 'ping-welcome' | 'npc-close' | 'skill-proc-loc' | 'merc-expword' | 'block-target'

const VALID_KEYS: readonly JobKey[] = [
  'ping-welcome',
  'npc-close',
  'skill-proc-loc',
  'merc-expword',
  'block-target',
]

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let only: JobKey | undefined
  let runOracle = true
  let allowDiverged = false
  let scratchOutDir: string | undefined

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--only' && args[i + 1] !== undefined) {
      const val = args[++i]!
      if (!(VALID_KEYS as readonly string[]).includes(val)) {
        throw new Error(`Invalid --only value "${val}" (expected ${VALID_KEYS.join('|')})`)
      }
      only = val as JobKey
    } else if (arg === '--no-oracle') {
      runOracle = false
    } else if (arg === '--allow-diverged') {
      allowDiverged = true
    } else if (arg === '--scratch-out' && args[i + 1] !== undefined) {
      scratchOutDir = resolve(args[++i]!)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }

  const mapService = await loadMapServiceFromDir(TILES_DIR)
  const resolveAreaBootstrap = createAreaBootstrapResolver(
    createMapServiceAreaLevelSource(mapService),
  )

  const jobs: readonly {
    readonly key: JobKey
    readonly name: string
    readonly run: () => PlayRecordingBundle113c
  }[] = [
    {
      key: 'ping-welcome',
      name: 'k9-t2-s2c-0x8f-0x91-ping-welcome',
      run: () => recordPingWelcome(resolveAreaBootstrap),
    },
    {
      key: 'npc-close',
      name: 'k9-t2-s2c-0x62-npc-close',
      run: () => recordNpcClose0x62(resolveAreaBootstrap),
    },
    {
      key: 'skill-proc-loc',
      name: 'k9-t2-s2c-0x9a-skill-proc-loc',
      run: () => recordSkillProcLoc0x9a(resolveAreaBootstrap),
    },
    {
      key: 'merc-expword',
      name: 'k9-t2-s2c-0xa2-merc-expword',
      run: () => recordMercExpWord0xa2(resolveAreaBootstrap),
    },
    {
      key: 'block-target',
      name: 'k9-t2-s2c-0x6a-block-target',
      run: () => recordBlockTarget0x6a(resolveAreaBootstrap),
    },
  ]

  const selected = only !== undefined ? jobs.filter((j) => j.key === only) : jobs
  const workDir = mkdtempSync(join(tmpdir(), 'k9-t2-proto-'))
  try {
    for (const job of selected) {
      console.log(`\n=== Recording ${job.name} ===`)
      const bundle = job.run()
      const bundlePath = join(workDir, `${job.name}.d2play.json`)
      writeFileSync(bundlePath, JSON.stringify(bundle), 'utf8')
      const outDir = scratchOutDir !== undefined ? join(scratchOutDir, job.name) : join(workDir, `out-${job.name}`)
      if (scratchOutDir !== undefined) mkdirSync(outDir, { recursive: true })
      const imported = await importPlayRecording({
        bundlePath,
        outDir,
        name: job.name,
        tilesDir: TILES_DIR,
        verifyTs: true,
        oracle: runOracle,
        allowDiverged,
        ...(runOracle && scratchOutDir === undefined
          ? {
              bot: true,
              issue: 2109,
              cellId: job.name,
              group: 'K9-LONG',
              frozenAt: 'k9-t2-protocol-opcodes',
            }
          : {}),
      })
      console.log(
        `[done] ${job.name}: frames=${imported.frames} inputs=${imported.inputs} trace=${imported.oracleTracePath ?? 'none'}`,
      )
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

main().catch((err: unknown) => {
  console.error(
    '[record-k9-t2-protocol-opcodes] ERROR:',
    err instanceof Error ? (err.stack ?? err.message) : String(err),
  )
  process.exitCode = 1
})
