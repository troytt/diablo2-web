/**
 * Regression suite for 1.13c `D2Client.dll 0x6FAD5660` (`ObjectAnimUpdate`) `FrameCnt0 === 0` parity,
 * Act 3 Sewers Level 1 -> Level 2 (`366` sewer stairs, `367` sewer lever), and `D2Common.#10594`
 * (`0x6FD81051`) fixed-point coordinate truncation parity.
 *
 * Root causes verified against 1.13c DLL disassembly:
 * 1. `D2Client.dll 0x6FAD5660 @ 0x6FAD56DE` (`cmp eax, 1; jne 0x6FAD5887`): ONLY `mode === 1` (`OP`)
 *    auto-transitions to `mode === 2` (`ON`). Non-door objects with `FrameCnt0 === 0` spawned in `mode === 0`
 *    (`366` sewer stairs, `367` sewer lever, `239` body, `160..162` fire, etc.) MUST stay in `mode === 0`.
 *    Auto-promoting `mode 0 -> 2` caused `367` (`Selectable0=1, Selectable2=0`) to become unclickable and
 *    `366` (`Selectable0=0, Selectable2=1`) to look open while still `mode === 0` on D2GS (`OperateFn 44`
 *    at `D2Game.dll 0x6FD095E0` silently ignores `C2S 0x13` unless server `dwAnimMode === 2`).
 * 2. `D2Common.dll #10594` (`0x6FD81051` / `0x6FD8107A`) reads the integer high-16 word of 16.16 fixed-point
 *    `DynamicPath` coordinates (`Math.trunc`), not `Math.round`, avoiding 1-subtile outer-corner false positives.
 */

import { describe, expect, it } from 'vitest'
import { CommandMapper } from '../../src/client/input/command-mapper.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { tickObjectAnimWithEffects113c } from '../../src/client/world/object-light.ts'
import {
  isObjectInInteractRange113c,
  isObjectSelectableInMode,
  resolveObjectDisplayName,
} from '../../src/common/world/objects-meta.ts'
import {
  OBJECTS_TXT_113C,
  getObjectsTxtRecord113c,
} from '../../src/common/world/objects-txt-113c.ts'
import {
  decode0x0ESetObjectState,
  decode0x51AssignObject,
} from '../../src/netproto/d2gs/s2c/units.ts'

function packet0x51(id: number, classId: number, x: number, y: number, mode: number): Uint8Array {
  const pkt = new Uint8Array(14)
  const view = new DataView(pkt.buffer)
  pkt[0] = 0x51
  pkt[1] = 2
  view.setUint32(2, id, true)
  view.setUint16(6, classId, true)
  view.setUint16(8, x, true)
  view.setUint16(10, y, true)
  pkt[12] = mode
  return pkt
}

function packet0x0E(id: number, eventCode: number, flag: number, mode: number): Uint8Array {
  const pkt = new Uint8Array(12)
  const view = new DataView(pkt.buffer)
  pkt[0] = 0x0e
  pkt[1] = 2
  view.setUint32(2, id, true)
  pkt[6] = eventCode
  pkt[7] = flag
  view.setUint32(8, mode, true)
  return pkt
}

describe('1.13c FrameCnt0=0 object mode parity (Act 3 Sewers 366/367 + full 573-object sweep)', () => {
  it('1. full sweep across all 573 Objects.txt rows: no FrameCnt0=0 non-door object auto-promotes out of mode 0', () => {
    const frameCnt0ZeroNonDoors: number[] = []
    for (let id = 0; id < OBJECTS_TXT_113C.length; id++) {
      const rec = getObjectsTxtRecord113c(id)
      if (rec.isDoor === 0 && rec.frameCnt[0] === 0) {
        frameCnt0ZeroNonDoors.push(id)
        const unit = new ClientUnit({ unitType: 2, id: 1000 + id, classId: id, x: 5000, y: 5000, mode: 0 })
        for (let tick = 1; tick <= 50; tick++) {
          const res = tickObjectAnimWithEffects113c(unit, rec, 1000 + tick * 40)
          expect(res.transitionedToMode2, `classId=${id} (${rec.name}) must not auto-promote from mode 0`).toBe(false)
          expect(unit.mode, `classId=${id} (${rec.name}) must remain mode 0 at tick ${tick}`).toBe(0)
        }
      }
    }
    expect(frameCnt0ZeroNonDoors).toEqual([
      0, 59, 60, 61, 76, 131, 160, 161, 162, 239, 321, 366, 367, 565, 566, 567,
    ])
  })

  it('2. Act 3 Sewers closed-quest flow: 367 lever stays clickable in mode 0, 366 stairs stay closed until S2C 0x0E mode 1 -> 2', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 2, mapSeed: 0x12345678, areaId: 92 })
    world.apply(decode0x51AssignObject(packet0x51(234, 366, 12590, 5390, 0)))
    world.apply(decode0x51AssignObject(packet0x51(229, 367, 12590, 5398, 0)))

    // Step 50 game ticks (2 seconds at 25 Hz) while unoperated
    for (let tick = 1; tick <= 50; tick++) {
      world.tick(40)
    }

    const stairs = world.getUnit('object', 234)!
    const lever = world.getUnit('object', 229)!
    expect(stairs.mode).toBe(0)
    expect(lever.mode).toBe(0)
    expect(isObjectSelectableInMode(366, stairs.mode)).toBe(false)
    expect(isObjectSelectableInMode(367, lever.mode)).toBe(true)
    expect(resolveObjectDisplayName(367, lever.mode)?.nameZh).toBe('下水道拉柄')
    expect(resolveObjectDisplayName(366, stairs.mode)).toBeUndefined()

    // Player pulls lever -> D2GS OperateFn 45 sends S2C 0x0E (367 -> mode 1), drained on next tick
    world.apply(decode0x0ESetObjectState(packet0x0E(229, 3, 0, 1)))
    world.tick(40)
    expect(lever.mode).toBe(1)
    expect(isObjectSelectableInMode(367, lever.mode)).toBe(false)

    // Advance 45 ticks for lever OP -> ON (FrameCnt1=32, FrameDelta1=256)
    for (let tick = 1; tick <= 45; tick++) {
      world.tick(40)
    }
    expect(lever.mode).toBe(2)
    expect(isObjectSelectableInMode(367, lever.mode)).toBe(false)
    expect((lever.flags & 0x02) === 0).toBe(true)

    // D2GS ACT3Q3 timer opens Sewer Stairs 366 -> S2C 0x0E (mode 1), drained on next tick
    world.apply(decode0x0ESetObjectState(packet0x0E(234, 3, 0, 1)))
    world.tick(40)
    expect(stairs.mode).toBe(1)

    // Advance 45 ticks for stairs OP -> ON (FrameCnt1=20, FrameDelta1=150 -> ~34 ticks)
    for (let tick = 1; tick <= 45; tick++) {
      world.tick(40)
    }
    expect(stairs.mode).toBe(2)
    expect(isObjectSelectableInMode(366, stairs.mode)).toBe(true)
    expect((stairs.flags & 0x02) !== 0).toBe(true)
    expect(resolveObjectDisplayName(366, stairs.mode)?.nameZh).toBe('下水道樓梯')
  })

  it('3. class 239 (body, FrameCnt0=0, CycleAnim0=1, Selectable0=1) remains clickable in mode 0 and transitions 1 -> 2 when looted', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 1, mapSeed: 0x22222222, areaId: 41 })
    world.apply(decode0x51AssignObject(packet0x51(501, 239, 5100, 5100, 0)))

    for (let tick = 1; tick <= 50; tick++) {
      world.tick(40)
    }
    const body = world.getUnit('object', 501)!
    expect(body.mode).toBe(0)
    expect(isObjectSelectableInMode(239, body.mode)).toBe(true)

    world.apply(decode0x0ESetObjectState(packet0x0E(501, 3, 0, 1)))
    for (let tick = 1; tick <= 20; tick++) {
      world.tick(40)
    }
    expect(body.mode).toBe(2)
    expect(isObjectSelectableInMode(239, body.mode)).toBe(false)
  })

  it('4. Red Portals 565 & 566 spawned in mode 1 (D2Game 0x6FC7D8C9 / 0x6FCDB14A) cleanly transition 1 -> 2', () => {
    for (const classId of [565, 566]) {
      const unit = new ClientUnit({ unitType: 2, id: 700 + classId, classId, x: 5000, y: 5000, mode: 1 })
      const rec = getObjectsTxtRecord113c(classId)
      let transitioned = false
      for (let tick = 1; tick <= 45; tick++) {
        if (tickObjectAnimWithEffects113c(unit, rec, 1000 + tick * 40).transitionedToMode2) {
          transitioned = true
          break
        }
      }
      expect(transitioned, `portal ${classId} must transition 1 -> 2`).toBe(true)
      expect(unit.mode).toBe(2)
      expect(isObjectSelectableInMode(classId, unit.mode)).toBe(true)
    }
  })

  it('5. D2Common.#10594 (0x6FD81051) truncation parity prevents outer-corner false positives on 5x5 objects like 366', () => {
    // 366 (Sewer Stairs): sizeX=5, sizeY=5 at (12590, 5390) => minX=12588, minY=5388.
    // Standing at (12586.65, 5395.21): Math.trunc -> (12586, 5395) is the cut outer corner
    // (ux = minX - 2 = 12586, uy = minY + 5 + 2 = 5395 -> rejected by D2Common #10594).
    // Math.round would wrongly yield (12587, 5395) and send C2S 0x13 too early.
    expect(isObjectInInteractRange113c(12586.65, 5395.21, 2, 12590, 5390, 366)).toBe(false)
    expect(isObjectInInteractRange113c(12587.01, 5395.01, 2, 12590, 5390, 366)).toBe(true)
    expect(isObjectInInteractRange113c(12586.99, 5394.99, 2, 12590, 5390, 366)).toBe(true)

    const world = new ClientWorld()
    world.apply(decode0x51AssignObject(packet0x51(234, 366, 12590, 5390, 2)))
    const mapper = new CommandMapper({ world })
    const stairs = world.getUnit('object', 234)!
    expect(mapper.isWithinInteractionMeleeRange(12586.65, 5395.21, stairs)).toBe(false)
    expect(mapper.isWithinInteractionMeleeRange(12587.01, 5395.01, stairs)).toBe(true)
  })
})
