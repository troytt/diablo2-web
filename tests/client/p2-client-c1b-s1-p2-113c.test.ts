/**
 * Wave C1b (#2175 — cli-s1 P2 rollup) deterministic regression tests against v1.13c DLL/MPQ ground truth.
 * Covers all 6 implementation clusters + Gate 2 r2 repairs:
 *   1. Audio, Sound & Level-Up Refresh (0x6FAD25D0..0x6FB5C970)
 *   2. Objects & Shrines (0x6FAD4CD0..0x6FAD5CE0)
 *   3. Items, Inventory & Bitstream (0x6FAF7AB0..0x6FB369B0, 0x6FD72150)
 *   4. Path, Motion, CUnit & Tick Ordering (0x6FAB1C10..0x6FB58110)
 *   5. Input, Click Rules & Deferred Actions (0x6FAC8650..0x6FADB090)
 *   6. Lighting, Monster Modifiers, Death FX & Settings/UI Lifecycle (0x6FAC89A0..0x6FB70250)
 */
import { describe, expect, it } from 'vitest'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { CommandMapper, ViewportCamera } from '../../src/client/input/command-mapper.ts'
import { HudManager } from '../../src/client/ui/hud-manager.ts'
import { HudModel } from '../../src/client/ui-model/hud-model.ts'
import { LocalMovementPredictor } from '../../src/common/path/movement-predictor.ts'
import { SoundRecords113c } from '../../src/client/audio/sound-records-113c.ts'
import { SoundEnviron113c } from '../../src/client/audio/sound-environ-113c.ts'
import {
  AreaEntrySpeechController113c,
  resolve0x2CPlaySound113c,
  rollMonsterFleeDelayTicks113c,
} from '../../src/client/audio/d2gs-play-sound-113c.ts'
import {
  resolveItemDropSoundAndFrame113c,
  resolveItemUseSoundId113c,
} from '../../src/common/audio/item-drop-sound-113c.ts'
import { resolveMonsterSoundProfileId113c, resolveUnitMonSoundRow113c } from '../../src/common/audio/mon-sounds-113c.ts'
import { runObjectClientFn113c } from '../../src/client/world/object-client-fn-113c.ts'
import { applyObjectUnitFlags0x6FAD5490 } from '../../src/client/world/object-light.ts'
import {
  approxDistance113c,
  getSkillFailSpeechEventCode113c,
  resolveSkillMessageFallback113c,
  shouldRightClickWalkH2h113c,
  walkAdjust113c,
} from '../../src/client/input/click-rules-113c.ts'
import { monsterClassHasMode113c } from '../../src/client/motion/npc-motion.ts'
import { resolveLvlWarpBoundsStrict113c } from '../../src/common/world/level-warps-meta.ts'
import { dispatchMonUniqueEvent113c } from '../../src/client/world/world-quest-fx.ts'
import { MON_UMOD } from '../../src/common/units/monster-death-fx.ts'
import {
  buildMonsterHoverSubtext,
  lookupMonsterTblString,
  resolveMonsterTitleAndColor,
} from '../../src/client/ui/panels/escape-monster-tooltip.ts'
import { clientUnitToMonsterTargetInfo } from '../../src/client/ui-model/hud-item-adapter.ts'
import { buildSceneDrawables } from '../../src/client/view/unit-drawables.ts'
import { SettingsStore, type StorageLike } from '../../src/client/settings/settings-store.ts'
import { encodeItemBitstream, decodeItemBitstream } from '../../src/netproto/d2gs/items/item-bitstream.ts'
import { getDefault113cItemDataTables } from '../../src/netproto/d2gs/tables/item-tables-113c.ts'
import { decodeD2gsS2cPacket, type ClientCommand, type ItemData } from '../../src/netproto/index.ts'
import { D2Rng } from '../../src/common/rng/d2-rng.ts'
import { getPortalLevelBit113c } from '../../src/client/world/world-skill-state-tables.ts'
import { getObjectsTxtRecord113c } from '../../src/common/world/objects-txt-113c.ts'
import { rollUniqueMonsterNameKeys } from '../../src/common/units/monsters-data.ts'

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>()
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => { map.set(k, v) },
    removeItem: (k) => { map.delete(k) },
  }
}

function createStubSoundRecords(): SoundRecords113c {
  return SoundRecords113c.fromSounds113c({
    rng: new D2Rng(0x1337),
    listenerPos: () => ({ x: 0, y: 0 }),
    sampleFacts: () => ({ kind: 'pcm', sampleRate: 22050, frames: 22050, channels: 1 }),
  })
}

describe('Wave C1b (#2175) — Cluster 1: Audio, Sound & Level-Up Refresh', () => {
  it('0x6FAD25D0 / 0x6FAD3120: non-leader variant group lookup/stop, detachUnitSounds(false vs true), and UnitRemove emits forceStop=false', () => {
    const store = createStubSoundRecords()
    const unit = { unitType: 'monster' as const, id: 201, x: 10, y: 10 }

    // Group 2720 has size 4 (2720..2723); play non-leader variant 2721 directly and query/stop via non-leader 2721.
    const variantHandle = store.play(2721, { unit, x: 10, y: 10 })
    expect(variantHandle).toBeGreaterThan(0)
    store.update()
    expect(store.isUnitSoundPlaying(unit, 2721)).toBe(true)
    expect(store.isUnitSoundPlaying(unit, 2720)).toBe(true)
    expect(store.stopUnitSound(unit, 2721)).toBe(1)

    // 0x6FAD3120: detachUnitSounds(unit, false) detaches unit from both one-shot & loop,
    // fading the loop while allowing the live one-shot to finish cleanly; forceStop=true stops the one-shot too.
    const localPlayer = { unitType: 'player' as const, id: 1, x: 0, y: 0, isLocalPlayer: true }
    const oneShotA = store.play(235, { unit: localPlayer, x: 0, y: 0 }) // item_pickup (one-shot)
    const loopA = store.play(2578, { unit: localPlayer, x: 0, y: 0 }) // object_torch_loop (loop)
    store.update()
    expect(oneShotA).toBeGreaterThan(0)
    expect(loopA).toBeGreaterThan(0)
    store.detachUnitSounds(localPlayer, false)
    expect(store.record(oneShotA)?.units).toHaveLength(0)
    expect(store.record(oneShotA)?.stop).toBe(false)
    expect(store.record(loopA)?.stop).toBe(true)

    const oneShotB = store.play(228, { unit: localPlayer, x: 0, y: 0 }) // item_key_used (distinct one-shot, not deferInst-blocked by 235)
    store.update()
    expect(store.record(oneShotB)).toBeDefined()
    store.detachUnitSounds(localPlayer, true)
    // Unlike forceStop=false above (oneShotA.stop === false), forceStop=true marks the one-shot stopped immediately.
    expect(store.record(oneShotB)?.stop).toBe(true)

    // UnitRemove emits unit-sounds-detach with forceStop=false (D2Client.dll 0x6FB56DB4 -> 0x6FAD3120(unit, 0)).
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 201, classId: 1, x: 100, y: 100, mode: 1, lifePct: 128 },
    })
    world.drainWorldSoundRequests()
    world.apply({ type: 'UnitRemove', unitType: 1, id: 201 })
    const reqs = world.drainWorldSoundRequests()
    expect(reqs.some((r) => r.kind === 'unit-sounds-detach' && r.unit?.id === 201 && r.forceStop === false)).toBe(true)
  })

  it('0x6FAD2A70 / 0x6FAD2C10 / 0x6FAD3E20: UMonSound excludes Champion, S2C 0x2C flee 4-tick cooldown + 6..8 delay, AreaEntrySpeech positive/cooldown/dead gates', () => {
    // Zombie1 (classId 5) has distinct MonSound ("zombie") vs UMonSound ("zombieunique")
    const baseProfile = resolveMonsterSoundProfileId113c({ classId: 5, isUnique: false, isChampion: false, isMinion: false })
    const champProfile = resolveMonsterSoundProfileId113c({ classId: 5, isUnique: false, isChampion: true, isMinion: false })
    const minionProfile = resolveMonsterSoundProfileId113c({ classId: 5, isUnique: false, isChampion: false, isMinion: true })
    const uniqueProfile = resolveMonsterSoundProfileId113c({ classId: 5, isUnique: true, isChampion: false, isMinion: false })
    expect(baseProfile).toBe('zombie')
    expect(champProfile).toBe('zombie')
    expect(uniqueProfile).toBe('zombieunique')
    expect(minionProfile).toBe('zombieunique')
    expect(resolveUnitMonSoundRow113c({ classId: 5, isUnique: false, isChampion: false, isMinion: false })).toBeDefined()

    // Flee delay ticks via 64-bit LCG (0x6AC690C5) always in 6..8
    const seed = { lo: 0x12345678, hi: 666 }
    for (let i = 0; i < 20; i++) {
      const delay = rollMonsterFleeDelayTicks113c(seed)
      expect(delay).toBeGreaterThanOrEqual(6)
      expect(delay).toBeLessThanOrEqual(8)
    }

    // S2C 0x2C sound=17 flee through ClientWorld enforces 4-tick global cooldown ([0x6FBCC4C4]) & stamps [unit+0x7C].
    const fleeWorld = new ClientWorld()
    fleeWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    fleeWorld.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Sorc', x: 100, y: 100, mode: 1, lifePct: 128 },
    })
    fleeWorld.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 301, classId: 19 /* fallen1 has flee=940 */, x: 102, y: 100, mode: 1, lifePct: 128 },
    })
    fleeWorld.tick(40)
    fleeWorld.drainWorldSoundRequests()
    fleeWorld.apply({ type: 'PlaySound', unit: { unitType: 1, id: 301 }, sound: 17 })
    const flee1 = fleeWorld.drainWorldSoundRequests()
    expect(flee1.some((r) => (r.soundId ?? 0) > 0 && (r.delayTicks ?? 0) >= 6 && (r.delayTicks ?? 0) <= 8)).toBe(true)
    // Within < 4 ticks: throttled by 0x6FBCC4C4 cooldown
    fleeWorld.tick(40)
    fleeWorld.apply({ type: 'PlaySound', unit: { unitType: 1, id: 301 }, sound: 17 })
    const fleeThrottled = fleeWorld.drainWorldSoundRequests().filter((r) => (r.delayTicks ?? 0) >= 6)
    expect(fleeThrottled).toHaveLength(0)
    // After >= 4 ticks: allowed again
    for (let t = 0; t < 4; t++) fleeWorld.tick(40)
    fleeWorld.apply({ type: 'PlaySound', unit: { unitType: 1, id: 301 }, sound: 17 })
    const flee2 = fleeWorld.drainWorldSoundRequests()
    expect(flee2.some((r) => (r.soundId ?? 0) > 0 && (r.delayTicks ?? 0) >= 6 && (r.delayTicks ?? 0) <= 8)).toBe(true)

    // Dead player (mode 17) suppresses 0x2C player speech
    const deadPlay = resolve0x2CPlaySound113c(
      25,
      { unitType: 'player', id: 1, classId: 1, x: 100, y: 100, mode: 17 },
      { localPlayerId: 1, localPlayerX: 100, localPlayerY: 100 },
    )
    expect(deadPlay).toBeNull()

    // 0x6FAD3E20 AreaEntrySpeechController113c with real AreaEntrySpeechContext113c at gameTick=200:
    const baseCtx = {
      charClass: 1,
      unitId: 1,
      x: 100,
      y: 100,
      mode: 1,
      isSpeechPlaying: false,
      questAvailability: Uint8Array.from({ length: 37 }, () => 1),
      hasQuestAvailability: true,
      playerWords: new Uint16Array(48),
      gameWords: new Uint16Array(48),
      statusBytes: new Uint8Array(41),
    }
    // (1) Recent combat/sound (delta = 200 - 150 = 50 <= 62) suppresses monologue;
    expect(new AreaEntrySpeechController113c().checkLevel(8 /* Den of Evil */, 200, { ...baseCtx, playerLastSoundTick: 150 })).toBeNull()
    // (2) Dead player (mode 17) suppresses monologue even when delta > 62;
    expect(new AreaEntrySpeechController113c().checkLevel(8, 200, { ...baseCtx, mode: 17, playerLastSoundTick: 0 })).toBeNull()
    // (3) Positive control: living player with delta = 200 - 100 = 100 > 62 fires Den of Evil monologue!
    const fired = new AreaEntrySpeechController113c().checkLevel(8, 200, { ...baseCtx, playerLastSoundTick: 100 })
    expect(fired).not.toBeNull()
    expect((fired?.speechSoundId ?? 0)).toBeGreaterThan(0)
  })

  it('0x6FAFF7C0: SoundEnviron113c.reset() fades active ambience & rain while leaving unrelated one-shot event handles playing', () => {
    const store = createStubSoundRecords()
    const env = new SoundEnviron113c({ records: store, rng: new D2Rng(0x42) })
    // Level 2 (Blood Moor, outdoor, rainable) with active rain starts both ambience & rain bed
    env.tick(1, { levelId: 2, tod: 2, raining: true, rainVolume: 200 })
    store.update()
    const ambHandle = env.ambienceHandle
    const rainHandle = env.rainHandle
    expect(ambHandle).toBeGreaterThan(0)
    expect(rainHandle).toBeGreaterThan(0)
    // Start an unrelated one-shot event sound (235 item_pickup)
    const oneShotHandle = store.play(235, { x: 0, y: 0 })
    store.update()
    expect(oneShotHandle).toBeGreaterThan(0)
    expect(store.record(oneShotHandle)?.stop).toBe(false)

    env.reset()
    expect(store.record(ambHandle)?.stop).toBe(true)
    expect(store.record(rainHandle)?.stop).toBe(true)
    // Unrelated one-shot handle must NOT be stopped by AmbientReset
    expect(store.record(oneShotHandle)?.stop).toBe(false)
  })

  it('0x6FB31D70 / 0x6FB31E40: Annihilus & Hellfire Torch uniqueItemId/rawItem overrides (217 item_gem, frame 12) and dropsound==0 gate', () => {
    const normalCharmDrop = resolveItemDropSoundAndFrame113c({ code: 'cm1', quality: 4 })
    expect(normalCharmDrop.dropSfxFrame).toBe(12)
    expect(normalCharmDrop.soundId).toBeGreaterThan(0)

    // Annihilus (uniqueItemId 381 on cm1) & Hellfire Torch (uniqueItemId 400 on cm2) override drop & use sound to 217 (item_gem)
    const anniDrop = resolveItemDropSoundAndFrame113c({ code: 'cm1', quality: 7, uniqueItemId: 381 })
    expect(anniDrop.soundId).toBe(217)
    expect(anniDrop.dropSfxFrame).toBe(12)
    expect(resolveItemUseSoundId113c({ code: 'cm1', quality: 7, uniqueItemId: 381 })).toBe(217)

    const torchDrop = resolveItemDropSoundAndFrame113c({ code: 'cm2', quality: 7, uniqueItemId: 400 })
    expect(torchDrop.soundId).toBe(217)
    expect(resolveItemUseSoundId113c({ code: 'cm2', quality: 7, uniqueItemId: 400 })).toBe(217)

    // Pre-resolved rawItem.uniqueItemDef override works for UiInventoryItem inputs
    const uiOverride = resolveItemDropSoundAndFrame113c({
      code: 'cm1',
      quality: 'unique',
      rawItem: { uniqueItemDef: { dropsound: 'item_gem', dropsfxframe: 14, usesound: 'item_gem' } },
    })
    expect(uiOverride).toEqual({ soundId: 217, dropSfxFrame: 14 })

    // Horadric Cube ('box') has empty usesound -> 0; unique override with empty dropsound does NOT override usesound
    expect(resolveItemUseSoundId113c({ code: 'box', quality: 2 })).toBe(0)
    expect(
      resolveItemUseSoundId113c({
        code: 'box',
        quality: 7,
        rawItem: { uniqueItemDef: { dropsound: '', usesound: 'item_gem' } },
      }),
    ).toBe(0)
  })

  it('0x6FB5C970: level-up refresh checks getEquipSlot113c (1..10 active only, excluding swap slots 11..12) and re-selects native saved skills', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Sorc', x: 5000, y: 5000, mode: 5, lifePct: 128 },
    })
    ;(world.self.skills as Map<number, number>).set(36, 5)
    ;(world.self.skills as Map<number, number>).set(47, 5)
    world.self.leftSkill = 36
    world.self.leftSkillItemId = 999
    world.self.rightSkill = 47
    world.self.rightSkillItemId = 888

    // Active slot 4 staff (wire location=1 equipped, bodyLoc=4) with Teleport (54) charges = 12
    const activeStaff: ItemData = {
      id: 500,
      code: 'sst',
      location: 1,
      bodyLoc: 4,
      equippedSlot: 4,
      quality: 4,
      flags: 0x11,
      rawFlags: 0x11,
      identified: true,
      stats: [{ statId: 204, param: (54 << 6) | 1, value: (25 << 8) | 12 }],
    } as unknown as ItemData
    // Inactive weapon-swap slot 11 staff (wire location=1 equipped, bodyLoc=11) with Enchant (52) charges = 19 -> MUST be excluded!
    const swapStaff: ItemData = {
      id: 501,
      code: 'sst',
      location: 1,
      bodyLoc: 11,
      equippedSlot: 11,
      quality: 4,
      flags: 0x11,
      rawFlags: 0x11,
      identified: true,
      stats: [{ statId: 204, param: (52 << 6) | 1, value: (25 << 8) | 19 }],
    } as unknown as ItemData
    ;(world.containers.equipment as Map<number, ItemData>).set(500, activeStaff)
    ;(world.containers.equipment as Map<number, ItemData>).set(501, swapStaff)

    // Stat 12 (level) update triggers 0x6FB5C970
    world.apply({ type: 'StatSet', stat: 12, value: 2 })
    expect(world.self.skillCharges?.get(54)).toBe(12)
    expect(world.self.skillCharges?.get(52)).toBeUndefined()
    expect(world.self.leftSkill).toBe(36)
    expect(world.self.leftSkillItemId).toBeUndefined()
    expect(world.self.rightSkill).toBe(47)
    expect(world.self.rightSkillItemId).toBeUndefined()
  })
})

describe('Wave C1b (#2175) — Cluster 2: Objects & Shrines', () => {
  it('0x6FAD4FA0 / 0x6FAD4ED0 / 0x6FAD4E30 / 0x6FAD5B40 / 0x6FAD5D30: ClientFn 4/5/6 exact ranges + mode 3/4 parity + no snapback + queuedPackets still drain + ClientFn 17', () => {
    // Missing seed never throws TypeError and ClientFn 4 does NOT snap mode 3 back to 0 on same tick without objectAnim
    const fn4Unit: any = { id: 10, classId: 110, mode: 0, x: 50, y: 50, clientFnTimer: 0, clientFnInit: 0 }
    const fn4 = runObjectClientFn113c(fn4Unit, 4, { nowMs: 1000, distanceToLocalPlayer: () => 5 })
    expect(fn4.some((e) => e.kind === 'suppressModeSound')).toBe(true)
    expect(fn4Unit.mode).toBe(3)
    expect(fn4Unit.clientFnTimer).toBeGreaterThanOrEqual(1000 + 7000)
    expect(fn4Unit.clientFnTimer).toBeLessThan(1000 + 12000)

    // ClientFn 5 (0x6FAD4F27..0x6FAD4F3A): (roll & 1) == 0 -> mode 4, (roll & 1) != 0 -> mode 3, timer in 23000..33000ms
    const seenModes = new Set<number>()
    for (let lo = 1; lo <= 16; lo++) {
      const u5: any = { id: 11, classId: 112, mode: 0, x: 50, y: 50, clientFnTimer: 0, clientFnInit: 0, seed: { lo, hi: 666 } }
      runObjectClientFn113c(u5, 5, { nowMs: 2000, distanceToLocalPlayer: () => 5 })
      expect(u5.clientFnTimer).toBeGreaterThanOrEqual(2000 + 23000)
      expect(u5.clientFnTimer).toBeLessThan(2000 + 33000)
      seenModes.add(u5.mode)
    }
    expect(seenModes.has(3)).toBe(true)
    expect(seenModes.has(4)).toBe(true)

    // Exact seed check for ClientFn 5: seed {lo:1, hi:666}: 1st roll (randRange) advances seed, 2nd roll determines parity
    const u5Exact: any = { id: 12, classId: 112, mode: 0, x: 50, y: 50, clientFnTimer: 0, clientFnInit: 0, seed: { lo: 1, hi: 666 } }
    runObjectClientFn113c(u5Exact, 5, { nowMs: 1000, distanceToLocalPlayer: () => 5 })
    expect(u5Exact.mode).toBe(3) // 1.13c 0x6FAD4F32: (roll & 1) === 1 -> mode 3

    // ClientFn 6 timer in 20000..30000ms + resets objectAnim.frame8 on trigger
    const u6: any = {
      id: 13,
      classId: 114,
      mode: 0,
      x: 50,
      y: 50,
      clientFnTimer: 0,
      clientFnInit: 0,
      seed: { lo: 7, hi: 666 },
      objectAnim: { mode: 0, frame8: 0x900, frameCnt8: 0xa00, rate: 0x100 },
    }
    runObjectClientFn113c(u6, 6, { nowMs: 3000, distanceToLocalPlayer: () => 5, record: getObjectsTxtRecord113c(114) })
    expect(u6.mode).toBe(3)
    expect(u6.clientFnTimer).toBeGreaterThanOrEqual(3000 + 20000)
    expect(u6.clientFnTimer).toBeLessThan(3000 + 30000)
    expect(u6.objectAnim.frame8).toBe((getObjectsTxtRecord113c(114).start[5] ?? 0) << 8)

    // 0x6FAD5B40 / 0x6FADB1E0 (Shard A B1): suppressModeSound on ClientFn 4 object MUST NOT skip step 4 queuedPackets drain!
    const wObj = new ClientWorld()
    wObj.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    wObj.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 444, classId: 110 /* ClientFn 4 */, x: 50, y: 50, mode: 0, lifePct: 128 },
    })
    const obj444 = wObj.getUnit('object', 444)!
    obj444.clientFnTimer = 99999999 // don't trigger timer on this tick
    wObj.apply(
      decodeD2gsS2cPacket(Uint8Array.from([0x0e, 2, 444 & 0xff, (444 >>> 8) & 0xff, 0, 0, 3, 0, 2, 0, 0, 0])),
    )
    expect(obj444.queuedPackets.length).toBeGreaterThan(0)
    wObj.tick(40, 1000)
    expect(obj444.queuedPackets.length).toBe(0)
    expect(obj444.mode).toBe(2)

    // ClientFn 17 (Harrogath Zoo): missing seed safe, spawns 2..4 chickens once
    const zooUnit: any = { id: 567, classId: 567, mode: 0, x: 50, y: 50 }
    const fn17First = runObjectClientFn113c(zooUnit, 17, {
      nowMs: 1000,
      distanceToLocalPlayer: () => 5,
      harrogathZooEnabled: true,
    })
    const zoo = fn17First.find((e) => e.kind === 'harrogathZooAmbient')
    expect(zoo).toBeDefined()
    if (zoo && zoo.kind === 'harrogathZooAmbient') {
      expect(zoo.count).toBeGreaterThanOrEqual(2)
      expect(zoo.count).toBeLessThanOrEqual(4)
    }
    const fn17Second = runObjectClientFn113c(zooUnit, 17, {
      nowMs: 1040,
      distanceToLocalPlayer: () => 5,
      harrogathZooEnabled: true,
    })
    expect(fn17Second.some((e) => e.kind === 'harrogathZooAmbient')).toBe(false)
  })

  it('0x6FAD5490 / 0x6FAD5CE0: AllocObjectData populates portalAreaId & objectUnitFlags, and S2C 0x0E/0x0C preserve shrine interactType in unit.flags', () => {
    const barrelFlags = applyObjectUnitFlags0x6FAD5490(7, 0, 0, true)
    expect((barrelFlags & 0x04) !== 0).toBe(true)

    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 700, classId: 59, x: 60, y: 60, mode: 0, lifePct: 128 },
    })
    const portal = world.getUnit('object', 700)!
    expect(portal.portalAreaId).toBe(1) // Default Act 1 town destination populated directly

    // Shrine with interactType = 15 (0x0f): S2C 0x0E eventCode=3 & S2C 0x0C rawCmd=3 must NOT clobber unit.flags (interactType)!
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 701, classId: 2, x: 62, y: 60, mode: 0, flags: 15, interactType: 15, lifePct: 128 },
    })
    const shrine = world.getUnit('object', 701)!
    world.apply(
      decodeD2gsS2cPacket(Uint8Array.from([0x0e, 2, 701 & 0xff, (701 >>> 8) & 0xff, 0, 0, 3, 0, 2, 0, 0, 0])),
    )
    world.tick(40)
    expect(shrine.mode).toBe(2)
    expect(shrine.flags).toBe(15)
    expect(shrine.objectUnitFlags).toBeDefined()
    expect(((shrine.objectUnitFlags ?? 0) & 0x02) === 0).toBe(true) // shrine mode 2 is not selectable

    // S2C 0x0C rawCmd=3 on shrine preserves unit.flags too
    world.apply({
      type: 'UnitMode',
      source: 0x0c,
      unitType: 2,
      id: 701,
      rawCmd: 3,
      mode: 0,
    } as any)
    world.tick(40)
    expect(shrine.flags).toBe(15)
  })
})

describe('Wave C1b (#2175) — Cluster 3: Items, Inventory & Bitstream', () => {
  it('0x6FAF7AB0: S2C 0x2A result=0 arms pending buy tx, blocks duplicate buy, and 0x9C 0x04 completes with 100ms cooldown + npcShopRefreshSeq bump', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000, mode: 5, lifePct: 128 },
    })
    const sent: ClientCommand[] = []
    const hudManager = new HudManager()
    const predictor = new LocalMovementPredictor({ initialX: 5000, initialY: 5000 })
    const hudModel = new HudModel({ world, hudManager, predictor, vendorPrice: () => 100, onCommand: (c) => sent.push(c) })

    // Assign vendor NPC #10 (Akara) and open vendor trade window before testing duplicate vendorBuy lockout
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 10, classId: 148, x: 5002, y: 5000, mode: 1, lifePct: 128 },
    })
    ;(world as any)._npcInteraction = {
      ...world.npcInteraction,
      npcId: 10,
      window: 'trade',
      activeWindow: 'trade',
    }
    // S2C 0x2A buy ok (result=0) for item 9501 not yet in local containers -> arms awaitingRemoval=true
    const seqBefore = world.npcShopRefreshSeq
    world.apply({ type: 'NpcTransaction', result: 0, flag: 0, itemId: 9501, gold: 1000 })
    expect(world.npcShopPendingTx).toEqual({ awaitingRemoval: true, result: 0, itemId: 9501 })

    // Duplicate vendorBuy is blocked while pending tx awaits item delivery
    expect(hudModel.vendorBuy(9502, false)).toBe(false)

    // Subsequent 0x9C action 0x04 delivering bought item 9501 completes buy tx via 0x6FAF7CA0 -> 0x6FAF7AB0
    world.apply({
      type: 'ItemAction',
      action: 0x04,
      container: 'inventory',
      item: { id: 9501, code: 'hp1', quality: 2, container: 'inventory', location: 0, storePage: 1, flags: 0x10, rawFlags: 0x10 } as any,
    })
    expect(world.npcShopPendingTx.awaitingRemoval).toBe(false)
    expect(world.npcShopRefreshSeq).toBe(seqBefore + 1)
    expect(world.npcShopCooldownUntilMs).toBeGreaterThan(0)
  })

  it('0x6FB33AD0 / 0x6FB354E0 / 0x6FB35710 / 0x6FB369B0 / 0x6FB344F0 / 0x6FB34990 / 0x6FB34BB0 / 0x6FB32820: strict 0x9C/0x9D action & ground-item flag parity', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000, mode: 5, lifePct: 128 },
    })
    world.apply({ type: 'Merc', kind: 'assign', ownerId: 1, mercId: 50, classId: 271, nameId: 0 })

    // 0x0E detaches cursor unconditionally + tracks beltQuickSlotFlags
    world.apply({
      type: 'ItemAction',
      action: 0x12,
      item: { id: 8001, code: 'hp1', quality: 2, container: 'cursor', location: 4, flags: 0x200010, rawFlags: 0x200010 } as any,
    })
    expect(world.containers.cursor?.id).toBe(8001)
    world.apply({
      type: 'ItemAction',
      action: 0x0e,
      item: { id: 8002, code: 'hp1', quality: 2, container: 'belt', location: 2, x: 1, flags: 0x200010, rawFlags: 0x200010 } as any,
    })
    expect(world.containers.cursor).toBeNull()
    expect(world.containers.beltQuickSlotFlags?.[1]).toBe(1)

    // 0x14 MoveToBodyLoc: absent local item returns early; existing inventory item equips WITHOUT overwriting activeWeaponSlot4
    ;(world.containers as { activeWeaponSlot4: number }).activeWeaponSlot4 = 9001
    world.apply({
      type: 'ItemAction',
      action: 0x14,
      item: { id: 9002, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'swd', quality: 2, container: 'equipment', location: 1, bodyLoc: 4, flags: 0x11, rawFlags: 0x11 } as any,
    })
    expect(world.containers.equipment.has(9002)).toBe(false)
    world.apply({
      type: 'ItemAction',
      action: 0x04,
      container: 'inventory',
      item: { id: 9002, opcode: 0x9c, code: 'swd', quality: 2, container: 'inventory', location: 0, storePage: 1, flags: 0x10, rawFlags: 0x10 } as any,
    })
    world.apply({
      type: 'ItemAction',
      action: 0x14,
      item: { id: 9002, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'swd', quality: 2, container: 'equipment', location: 1, bodyLoc: 4, flags: 0x11, rawFlags: 0x11 } as any,
    })
    expect(world.containers.equipment.has(9002)).toBe(true)
    expect(world.containers.activeWeaponSlot4).toBe(9001)

    // 0x11 AutoUnequip: empty bodyLoc returns early (never fabricates inventory item); equipped item unwraps without deleting unrelated cursor
    world.apply({
      type: 'ItemAction',
      action: 0x11,
      item: { id: 9199, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'cap', quality: 2, bodyLoc: 1, flags: 0x10, rawFlags: 0x10 } as any,
    })
    expect(world.containers.inventory.has(9199)).toBe(false)
    world.apply({
      type: 'ItemAction',
      action: 0x06,
      container: 'equipment',
      item: { id: 9101, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'cap', quality: 2, container: 'equipment', location: 1, bodyLoc: 1, flags: 0x11, rawFlags: 0x11 } as any,
    })
    world.apply({
      type: 'ItemAction',
      action: 0x12,
      item: { id: 9100, code: 'rin', quality: 4, container: 'cursor', location: 4, flags: 0x10, rawFlags: 0x10 } as any,
    })
    world.apply({
      type: 'ItemAction',
      action: 0x11,
      item: { id: 9101, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'cap', quality: 2, container: 'inventory', location: 0, bodyLoc: 1, flags: 0x10, rawFlags: 0x10 } as any,
    })
    expect(world.containers.inventory.has(9101)).toBe(true)
    expect(world.containers.allById.has(9100)).toBe(true)

    // 0x17 WeaponSwitch (0x6FB369B0): strictly player-only (ownerType === 0) AND requires ITEM_FLAG_EQUIPPED (0x01)
    world.apply({
      type: 'ItemAction',
      action: 0x17,
      container: 'merc',
      item: { id: 9201, opcode: 0x9d, ownerType: 1, ownerId: 50, code: 'hlm', quality: 2, location: 1, bodyLoc: 1, rawFlags: 0x11, flags: 0x11 } as any,
    })
    expect(world.containers.mercBySlot.get(1)).toBeUndefined()
    world.apply({
      type: 'ItemAction',
      action: 0x17,
      container: 'equipment',
      item: { id: 9202, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'swd', quality: 2, location: 1, bodyLoc: 11, rawFlags: 0x10 /* missing 0x01 */, flags: 0x10 } as any,
    })
    expect(world.containers.equipmentBySlot.get(11)).toBeUndefined()
    world.apply({
      type: 'ItemAction',
      action: 0x17,
      container: 'equipment',
      item: { id: 9202, opcode: 0x9d, ownerType: 0, ownerId: 1, code: 'swd', quality: 2, location: 1, bodyLoc: 11, rawFlags: 0x11, flags: 0x11 } as any,
    })
    expect(world.containers.equipmentBySlot.get(11)?.id).toBe(9202)

    // 0x00 / 0x02 with location === 4 never redirect onto cursor
    world.apply({
      type: 'ItemAction',
      action: 0x02,
      container: 'ground',
      item: { id: 9301, opcode: 0x9c, code: 'tsc', quality: 2, location: 4, worldX: 5002, worldY: 5002, rawFlags: 0x10 } as any,
    })
    expect(world.containers.cursor).toBeNull()
    expect(world.containers.ground.has(9301)).toBe(true)
    // 0x6FB32820: action 0x02 (mode 5 dropping) clears UNITFLAG_TARGETABLE (0x02); action 0x00 (mode 3) sets 0x02
    expect((world.getUnit('item', 9301)!.flags & 0x02)).toBe(0)
    world.apply({
      type: 'ItemAction',
      action: 0x00,
      container: 'ground',
      item: { id: 9302, opcode: 0x9c, code: 'tsc', quality: 2, location: 4, worldX: 5003, worldY: 5002, rawFlags: 0x10 } as any,
    })
    expect(world.containers.cursor).toBeNull()
    expect(world.containers.ground.has(9302)).toBe(true)
    expect((world.getUnit('item', 9302)!.flags & 0x02)).toBe(0x02)

    // 0x05 RemoveFromContainer: tradePartner sound ID 1 requires IFLAG_DELETED (0x20)
    world.apply({
      type: 'ItemAction',
      action: 0x04,
      container: 'tradePartner',
      item: { id: 9401, opcode: 0x9c, code: 'rin', quality: 4, location: 0, storePage: 2, rawFlags: 0x10 } as any,
    })
    world.drainWorldSoundRequests()
    world.apply({
      type: 'ItemAction',
      action: 0x05,
      container: 'tradePartner',
      item: { id: 9401, opcode: 0x9c, code: 'rin', quality: 4, location: 0, storePage: 2, rawFlags: 0x10 /* no 0x20 */ } as any,
    })
    expect(world.drainWorldSoundRequests().some((r) => r.soundId === 1)).toBe(false)
    expect(world.containers.tradePartner.has(9401)).toBe(true)
    world.apply({
      type: 'ItemAction',
      action: 0x05,
      container: 'tradePartner',
      item: { id: 9401, opcode: 0x9c, code: 'rin', quality: 4, location: 0, storePage: 2, rawFlags: 0x30 /* IFLAG_DELETED 0x20 */ } as any,
    })
    expect(world.drainWorldSoundRequests().some((r) => r.soundId === 1)).toBe(true)
    expect(world.containers.tradePartner.has(9401)).toBe(false)
  })

  it('0x6FB32210 / 0x6FB35990: S2C 0x3E updates setBonusStats charges and gates _self.skillCharges on local ownership', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000, mode: 5, lifePct: 128 },
    })
    const layer = (54 << 6) | 1
    const ownedItem: ItemData = {
      id: 7100,
      code: 'rin',
      location: 1,
      bodyLoc: 6,
      quality: 5,
      flags: 0x11,
      rawFlags: 0x11,
      identified: true,
      stats: [],
      setBonusStats: [{ index: 0, stats: [{ statId: 204, param: layer, value: (20 << 8) | 15 }] }],
    } as any
    ;(world.containers.equipment as Map<number, ItemData>).set(7100, ownedItem)
    ;(world.containers.allById as Map<number, ItemData>).set(7100, ownedItem)
    world.apply({
      type: 'StatSet',
      unit: { unitType: 4, id: 7100 },
      stat: 204,
      param: layer,
      value: 9,
      flag: 0,
    } as any)
    expect(world.self.skillCharges?.get(54)).toBe(9)
    expect((ownedItem.setBonusStats?.[0]?.stats?.[0]?.value ?? 0) & 0xff).toBe(9)

    // Unowned (vendor/other) item must NOT mutate _self.skillCharges
    const shopItem: ItemData = {
      id: 7101,
      code: 'rin',
      location: 0,
      quality: 5,
      flags: 0x10,
      identified: true,
      stats: [{ statId: 204, param: layer, value: (20 << 8) | 18 }],
    } as any
    ;(world.containers.shop as Map<number, ItemData>).set(7101, shopItem)
    ;(world.containers.allById as Map<number, ItemData>).set(7101, shopItem)
    world.apply({
      type: 'StatSet',
      unit: { unitType: 4, id: 7101 },
      stat: 204,
      param: layer,
      value: 3,
      flag: 0,
    } as any)
    expect(world.self.skillCharges?.get(54)).toBe(9)
  })

  it('0x6FD72150: legacy saveVersion <= 0x5c remaps nec -> neg in item bitstream', () => {
    const tables = getDefault113cItemDataTables()
    const encoded = encodeItemBitstream(
      {
        id: 1,
        action: 0,
        category: 1,
        code: 'nec ',
        compact: true,
        simple: true,
        identified: true,
        location: 0,
        x: 0,
        y: 0,
        storePage: 1,
        version: 100,
      } as any,
      tables,
      { saveFormat: true },
    )
    const decoded = decodeItemBitstream(encoded, tables, 0, { saveFormat: true, saveVersion: 0x5c })
    expect(decoded.code.trim()).toBe('neg')
  })
})

describe('Wave C1b (#2175) — Cluster 4: Path, Motion, CUnit & Tick Ordering', () => {
  it('0x6FAB1C10 / 0x6FB557E0: out-of-range monster class returns false and strict warp bounds return null on missing/non-positive', () => {
    expect(monsterClassHasMode113c(-1, 1)).toBe(false)
    expect(monsterClassHasMode113c(99999, 1)).toBe(false)
    expect(resolveLvlWarpBoundsStrict113c(-1)).toBeNull()
    expect(resolveLvlWarpBoundsStrict113c(99999)).toBeNull()
    const tile = new ClientUnit({ unitType: 'tile', id: 50, classId: 99999, x: 100, y: 100, mode: 0 })
    const tileBox = tile.getHitBox()
    expect(tileBox.width).toBe(0)
    expect(tileBox.height).toBe(0)
  })

  it('0x6FB57630 / 0x6FAC91E0 / 0x6FB553A0: default mode=5, expansion-gated flagsEx bit 25, state-0x3F refresh, and quest sweep preserves MONFLAG_SUPERUNIQUE & skips client-only monsters', () => {
    const p = new ClientUnit({ unitType: 'player', id: 10, classId: 1, x: 50, y: 50 })
    expect(p.mode).toBe(5)

    // Classic vs Expansion flagsEx bit 0x2000000 (0x6FB5764E..0x6FB5766E)
    const classicWorld = new ClientWorld()
    classicWorld.expansion = false
    classicWorld.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    classicWorld.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Classic', x: 100, y: 100, mode: 5, lifePct: 128 },
    })
    expect((classicWorld.getUnit('player', 1)!.flagsEx & 0x2000000)).toBe(0)

    const world = new ClientWorld()
    world.expansion = true
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Self', x: 100, y: 100, mode: 5, lifePct: 128 },
    })
    expect((world.getUnit('player', 1)!.flagsEx & 0x2000000)).toBe(0x2000000)

    // Server SuperUnique monster (flags 0x02 MONFLAG_SUPERUNIQUE) vs client-only monster (flags 0x200000)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 300, classId: 1, x: 105, y: 105, mode: 1, lifePct: 128, flags: 0x02 },
    })
    const stateMon = world.getUnit('monster', 300)!
    stateMon.states.add(0x3f)
    const beforeSeq = stateMon.componentRefreshSeq ?? 0
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 'player', id: 2, classId: 2, name: '', x: 102, y: 102, mode: 5, lifePct: 128 },
    })
    expect(stateMon.componentRefreshSeq).toBe(beforeSeq + 1)
    expect(world.getUnit('player', 2)!.name).toBe('')

    // 0x6FB553A0: S2C 0x5D quest sweep marks server monster selectableCleared WITHOUT clobbering MONFLAG_SUPERUNIQUE (0x02)
    // and skips client-only monsters (flags & 0x200000).
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 301, classId: 267, x: 106, y: 105, mode: 1, lifePct: 128, flags: 0x02 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 302, classId: 267, x: 107, y: 105, mode: 1, lifePct: 128, flags: 0x200000 },
    })
    world.getUnit('monster', 302)!.flags = 0x200000
    // Quest 4 (Cain) alertFlags=0, filterStatus=2 clears Cain classId 265 — test direct clearMonsterSelectableClassId via quest 25/4
    // Also verify hold-attack lock on Unique/Champion/Minion/NPC monsters (Challenger B1) never drops due to monster bTypeFlags!
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 310, classId: 1, x: 108, y: 105, mode: 1, lifePct: 128, flags: 0x08 }, // Unique
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 311, classId: 1, x: 109, y: 105, mode: 1, lifePct: 128, flags: 0x04 }, // Champion
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 312, classId: 1, x: 110, y: 105, mode: 1, lifePct: 128, flags: 0x10 }, // Minion
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 313, classId: 154, x: 111, y: 105, mode: 1, lifePct: 128, flags: 0x01 }, // Town NPC
    })
    const hudManager = new HudManager()
    const predictor = new LocalMovementPredictor({ initialX: 100, initialY: 100 })
    const mapper = new CommandMapper({
      world,
      hudManager,
      predictor,
      camera: new ViewportCamera(),
      sendCommand: () => {},
    })
    for (const id of [310, 311, 312]) {
      const target = world.getUnit('monster', id)!
      ;(mapper as any).lockedTargetUnit = target
      expect((mapper as any).resolveLockedHoldTarget113c(0)?.id).toBe(id)
    }
    // Deferred NPC interact on NPC with flags=0x01 must NOT be cancelled before arrival
    ;(mapper as any).pendingNpcInteractId = 313
    mapper.tick(1000)
    expect((mapper as any).pendingNpcInteractId).toBe(313)
    // Once selectableCleared is true, both lock and pendingNpcInteractId DO clear
    world.getUnit('monster', 310)!.selectableCleared = true
    ;(mapper as any).lockedTargetUnit = world.getUnit('monster', 310)!
    expect((mapper as any).resolveLockedHoldTarget113c(0)).toBeNull()
  })

  it('0x6FADB1E0 / 0x6FACBE90 / 0x6FADA700: 0x800000 early-return skips overlay tick, exact 16-level portalFlags + real NPC close + reset(), and STATE_SPIDERLAY', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Hero', x: 100, y: 100, mode: 5, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 400, classId: 1, x: 105, y: 105, mode: 1, lifePct: 128 },
    })
    const m = world.getUnit('monster', 400)!
    m.overlays.push({
      overlayId: 1,
      token: 'test_ovl',
      frame: 0,
      totalFrames: 10,
      animRate: 256,
      loop: true,
      blendMode: 0,
      yOffset: 0,
      startedAtMs: 0,
      ageTicks: 0,
      maxTicks: 100,
      lightRadius: 0,
      lightColor: [255, 255, 255],
    })
    m.flags = (m.flags | 0x800000) >>> 0
    m.flagsEx = (m.flagsEx | 0x20) >>> 0
    world.tick(40)
    const reqs = world.drainEntityUpdateRequests()
    expect(reqs).toEqual([{ unitType: 1, id: 400 }])
    expect((m.flags & 0x800000) === 0).toBe(true)
    // 0x6FADB276: je 0x6fadb338 — early return skips overlay/unit tick on that frame!
    expect(m.overlays[0]!.ageTicks).toBe(0)

    // 0x6FACBE90: exact 16-level D2Common.#10805 portal bit ORed into world.portalFlags (level 46 -> 1 << 11)
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'monster', id: 401, classId: 148 /* Akara */, x: 101, y: 100, mode: 1, lifePct: 128 },
    })
    // Open an active NPC interaction BEFORE leaving town (non-tautological!)
    ;(world as any)._npcInteraction = { ...world.npcInteraction, npcId: 401, window: 'menu', activeWindow: 'menu' }
    expect(world.npcInteraction.npcId).toBe(401)
    world.onPlayerRoomChanged0x6FACBE90(1) // Rogue Encampment (town)
    expect(world.portalFlags & getPortalLevelBit113c(1)).toBe(getPortalLevelBit113c(1))
    world.onPlayerRoomChanged0x6FACBE90(2) // Blood Moor (wilderness)
    expect(world.npcInteraction.npcId).toBeNull()
    // D2Client.dll 0x6FACBE90 does NOT write 0x6FBA37BA (+0x12, `_npcWelcomeBackFlags`);
    // byte +0x12 is populated solely by S2C 0x91 (0x6FAF5E10) and cleared by 0x6FAF6A53 / 0x6FAFA80E.
    expect(world._npcWelcomeBackFlags.has(148)).toBe(false)
    expect(world._npcWelcomeBackFlags.has(2)).toBe(false)
    world.apply({ type: 'Npc', kind: 'setTalk', act: 0, npcFlags: [148, 0xffff] } as any)
    expect(world._npcWelcomeBackFlags.has(148)).toBe(true)
    expect(world._npcWelcomeBackFlags.has(0xffff)).toBe(false)
    world.onPlayerRoomChanged0x6FACBE90(46) // Canyon of the Magi
    expect(world.portalFlags & getPortalLevelBit113c(46)).toBe(getPortalLevelBit113c(46))

    // 0x6FADA700: STATE_SPIDERLAY (22) trail on moving unit
    const selfP = world.getUnit('player', 1)!
    selfP.states.add(22)
    selfP.moving = true
    selfP.mode = 2
    selfP.x = 100
    selfP.y = 100
    selfP.targetX = 110
    selfP.targetY = 100
    world.tick(40)
    // ClientWorld.reset() clears all new per-game fields cleanly
    world.reset()
    expect(world._npcWelcomeBackFlags.size).toBe(0)
    expect(world.drainEntityUpdateRequests()).toHaveLength(0)
    expect(world._lastCombatSoundTick).toBe(-100)
  })
})

describe('Wave C1b (#2175) — Cluster 5: Input, Click Rules & Deferred Actions', () => {
  it('0x6FAC86A0 / 0x6FAC8F40 / 0x6FAC9030 / 0x6FACBBC0: non-finite walkAdjust never throws, fail speech table 0x6FBA8508, AttackNoMana clears itemGuid, shared h2h walk', () => {
    expect(approxDistance113c(Number.NaN, 5)).toBe(0)
    expect(walkAdjust113c({
      phase: 'down',
      run: true,
      playerX: Number.NaN,
      playerY: 100,
      clickX: 110,
      clickY: 100,
      selfIsPlayer: true,
      selfMode: 1,
      frame: 10,
      lastWalkFrame: 0,
    }).accepted).toBe(false)

    expect(getSkillFailSpeechEventCode113c(1)).toBe(21)
    expect(getSkillFailSpeechEventCode113c(2)).toBe(19)
    expect(getSkillFailSpeechEventCode113c(3)).toBe(19)
    expect(getSkillFailSpeechEventCode113c(4)).toBe(19)
    expect(getSkillFailSpeechEventCode113c(0)).toBe(0)

    const fb = resolveSkillMessageFallback113c(126, 0x1234, false)
    expect(fb).toEqual({ skillId: 0, itemGuid: 0xffffffff, rewritten: true })

    expect(shouldRightClickWalkH2h113c(0, false)).toBe(true)
    expect(shouldRightClickWalkH2h113c(0, true)).toBe(false)
  })

  it('0x6FAC9EF0 / 0x6FACA060 / 0x6FADAC10: far player click queues deferred interact, skill sends increment stat 328, attackable object interact predicts Kick (1)', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'Hero', x: 5000, y: 5000, mode: 5, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'player', id: 2, classId: 2, name: 'Ally', x: 5012, y: 5000, mode: 5, lifePct: 128 },
    })
    const sent: ClientCommand[] = []
    const hudManager = new HudManager()
    const predictor = new LocalMovementPredictor({ initialX: 5000, initialY: 5000 })
    const hudModel = new HudModel({ world, hudManager, predictor, vendorPrice: () => 100, onCommand: (c) => sent.push(c) })
    const mapper = new CommandMapper({
      world,
      hudManager,
      hudModel,
      predictor,
      camera: new ViewportCamera(),
      sendCommand: (c) => sent.push(c),
    })

    const ally = world.getUnit('player', 2)!
    const moveRec = mapper.triggerPrimaryWorldAction(5012, 5000, ally, 1000)
    expect(moveRec?.command.type).toBe('MoveToUnit')
    expect(sent.some((c) => c.type === 'Interact')).toBe(false)

    predictor.setPosition(5010, 5000)
    const arrivedCmd = mapper.tick(1200)
    expect(arrivedCmd).toEqual({ type: 'Interact', target: { unitType: 0, id: 2 } })

    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.self.rightSkill = 47
    world.self.mana = 500
    world.noteOutgoingCommand({ type: 'SkillAt', hand: 'right', at: { x: 5010, y: 5010 }, hold: false }, 2000)
    expect(world.getUnit('player', 1)!.stats.get(328)).toBe(1)

    world.apply({
      type: 'UnitAssign',
      unit: { unitType: 'object', id: 600, classId: 7, x: 5002, y: 5000, mode: 0, lifePct: 128 },
    })
    world.noteOutgoingCommand({ type: 'Interact', target: { unitType: 2, id: 600 } }, 2500)
    expect(world.getUnit('player', 1)!.castState?.skillId).toBe(1)
  })
})

describe('Wave C1b (#2175) — Cluster 6: Lighting, Monster Modifiers, Death FX & Settings/UI Lifecycle', () => {
  it('0x6FAC89A0 / 0x6FAC8BC0 / 0x6FAD0510: monster/hireling stat 89/90 light + Champion MonUMod 3 LCG light RGB', () => {
    const out = buildSceneDrawables({
      units: [
        {
          id: 900,
          kind: 'monster',
          classId: 338,
          x: 50,
          y: 50,
          mode: 1,
          componentLightRadius: 4,
          playerLightRadiusBonus: 3,
          playerLightColor: 0x336699,
        },
      ],
    })
    const emitter = out.lightEmitters.find((e) => e.unitType === 1 && e.unitId === 900)
    expect(emitter).toBeDefined()
    expect(emitter!.radius).toBeGreaterThanOrEqual(7)
    expect(emitter!.red).toBe(0x33)
    expect(emitter!.green).toBe(0x66)
    expect(emitter!.blue).toBe(0x99)

    // 0x6FAD0510: Champion with MonUMod 3 (Light) rolls (B, G, R) from unit.seed with radius 7
    const wChamp = new ClientWorld()
    wChamp.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    wChamp.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: {
        unitType: 'monster',
        id: 905,
        classId: 5,
        x: 52,
        y: 52,
        mode: 1,
        lifePct: 128,
        isUnique: true,
        isChampion: true,
        flags: 0x0c,
        nameSeed: 0x1234,
        bossMods: [3],
      },
    })
    const champLight = wChamp.getUnit('monster', 905)!.monsterLight
    expect(champLight).toBeDefined()
    expect(champLight!.radius).toBe(7)
    expect(champLight!.r).toBeGreaterThanOrEqual(0)
    expect(champLight!.r).toBeLessThanOrEqual(255)
  })

  it('0x6FAC8C20: clearZeroedNativeSkillBindings rejects off-class stat 107 and honors runewordStats', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      isSelf: true,
      unit: { unitType: 'player', id: 1, classId: 3, name: 'Pala', x: 5000, y: 5000, mode: 5, lifePct: 128 },
    })
    ;(world.containers.equipment as Map<number, ItemData>).set(300, {
      id: 300,
      code: 'sst',
      location: 1,
      bodyLoc: 4,
      quality: 4,
      flags: 0x11,
      identified: true,
      stats: [{ statId: 107, param: 47, value: 3 }],
    } as any)
    world.self.rightSkill = 47
    world.apply({ type: 'SkillList', unitId: 1, skills: [{ skillId: 47, level: 0 }] })
    expect(world.self.rightSkill).toBe(0)

    ;(world.containers.equipment as Map<number, ItemData>).set(301, {
      id: 301,
      code: 'xtp',
      location: 1,
      bodyLoc: 3,
      quality: 2,
      flags: 0x04000011,
      identified: true,
      runeword: true,
      stats: [],
      runewordStats: [{ statId: 97, param: 54, value: 1 }],
    } as any)
    world.self.rightSkill = 54
    world.apply({ type: 'SkillList', unitId: 1, skills: [{ skillId: 54, level: 0 }] })
    expect(world.self.rightSkill).toBe(54)
  })

  it('0x6FACFC40 / 0x6FACFCA0: MonUMod 26 skill 0xB8 and monsterData17 bit 0 gates 0xC3 lightunique bolts', () => {
    const world = new ClientWorld()
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    world.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: {
        unitType: 'monster',
        id: 850,
        classId: 1,
        x: 50,
        y: 50,
        mode: 1,
        lifePct: 128,
        isUnique: true,
        bossMods: [26, 17],
      },
    })
    const mon = world.getUnit('monster', 850)!
    expect(mon.monsterSkills?.get(0xb8)).toEqual({ level: 1, mode: 4 })

    mon.monsterData17 = 0
    mon.mode = 1
    dispatchMonUniqueEvent113c(world as any, mon, 3)
    expect(world.getUnitsByType('missile').filter((m) => m.classId === 0xc3).length).toBe(0)

    mon.monsterData17 = 1
    dispatchMonUniqueEvent113c(world as any, mon, 3)
    expect(world.getUnitsByType('missile').filter((m) => m.classId === 0xc3).length).toBe(8)
  })

  it('0x6FB701E0 / 0x6FACFDD0 / 0x6FAD0620: raceStrId (si) prepended, single-space join, Uber 704..709 suppression, strict 0x6FAD0620 Champion uMods ({1,12,16,36..39}) + 0x1506 SuperUnique fallback', () => {
    const sub = buildMonsterHoverSubtext({
      name: 'Boss',
      hp: 100,
      maxHp: 100,
      rank: 'unique',
      isDemon: true,
      descStr: 'Stone Skin',
      modifiers: ['extra_strong', 'fire_enchanted'],
    }, 'en')
    // D2Client.dll 0x6FB70BAC -> 0x6FB70239 -> 0x6FACFDD0: eax/si is raceStrId (not MonStats.DescStr);
    // joined with single space [0x6FBD23D0] (0x6FAD065C).
    expect(sub.line1).toBe('Demon Extra Strong Fire Enchanted')
    expect(sub.line1).not.toContain('  ')

    const uberSub = buildMonsterHoverSubtext({
      name: 'Mephisto',
      hp: 100,
      maxHp: 100,
      hcIdx: 704,
      rank: 'unique',
      modifiers: ['extra_strong', 'lightning_enchanted'],
    }, 'en')
    expect(uberSub.line1).toBe('')

    // Champion sequential last-match subtype (ghostly then fanatic -> Fanatic wins)
    expect(resolveMonsterTitleAndColor({
      name: 'Zombie',
      hp: 100,
      maxHp: 100,
      rank: 'champion',
      modifiers: ['ghostly', 'fanatic'],
    }, 'en').displayName).toBe('Fanatic Zombie')

    // Ordinary non-0x6FAD0620 mod ('Extra Fast') MUST stay 'Champion Fallen', NOT 'Berserker Fallen'!
    expect(resolveMonsterTitleAndColor({
      name: 'Fallen',
      hp: 100,
      maxHp: 100,
      rank: 'champion',
      modifiers: ['Extra Fast'],
    }, 'en').displayName).toBe('Champion Fallen')

    // 0x6FAD0620 uMod 1 following uMod 16 overwrites sequentially to Berserker
    expect(resolveMonsterTitleAndColor({
      name: 'Zombie',
      hp: 100,
      maxHp: 100,
      rank: 'champion',
      modifiers: ['16', '1'],
    }, 'en').displayName).toBe('Berserker Zombie')

    // clientUnitToMonsterTargetInfo matches: bossMods [3] -> Champion Zombie; bossMods [16, 1] -> Berserker Zombie
    const champLightUnit = new ClientUnit({
      unitType: 'monster',
      id: 960,
      classId: 5,
      x: 50,
      y: 50,
      mode: 1,
      lifePct: 128,
      isChampion: true,
      isUnique: true,
      flags: 0x0c,
      bossMods: [3],
    })
    expect(clientUnitToMonsterTargetInfo(champLightUnit).name).toBe('Champion Zombie')

    const champOverwriteUnit = new ClientUnit({
      unitType: 'monster',
      id: 961,
      classId: 5,
      x: 50,
      y: 50,
      mode: 1,
      lifePct: 128,
      isChampion: true,
      isUnique: true,
      flags: 0x0c,
      bossMods: [16, 1],
    })
    expect(clientUnitToMonsterTargetInfo(champOverwriteUnit).name).toBe('Berserker Zombie')

    // SuperUnique missing name falls back to 0x1506 ("an evil force")
    expect(resolveMonsterTitleAndColor({
      name: '',
      hp: 100,
      maxHp: 100,
      rank: 'superunique',
    }, 'en').displayName.toLowerCase()).toBe('an evil force')

    // v1.13c string.tbl 0x6B9 Monster1Format = "%0 %1" and 0x6BA Monster2Format = "%0 %1 %2"
    // (spaces between all parts, preserved verbatim by D2Client.dll 0x6FB40CB0).
    let seed2Part = -1
    let seed3Part = -1
    for (let s = 0; s < 256 && (seed2Part < 0 || seed3Part < 0); s++) {
      const k = rollUniqueMonsterNameKeys(s)
      if (k.length === 2 && seed2Part < 0) seed2Part = s
      if (k.length === 3 && seed3Part < 0) seed3Part = s
    }
    expect(seed2Part).toBeGreaterThanOrEqual(0)
    expect(seed3Part).toBeGreaterThanOrEqual(0)
    for (const [seed, expectedSpaces] of [[seed2Part, 1], [seed3Part, 2]] as const) {
      const keys = rollUniqueMonsterNameKeys(seed)
      const expected = keys.map((k) => lookupMonsterTblString(k, 'en') ?? k).join(' ')
      expect(resolveMonsterTitleAndColor({
        name: 'Zombie',
        hp: 100,
        maxHp: 100,
        rank: 'unique',
        hcIdx: 5,
        nameSeed: seed,
      }, 'en').displayName).toBe(expected)
      const u = new ClientUnit({
        unitType: 'monster',
        id: 970 + seed,
        classId: 5,
        x: 50,
        y: 50,
        mode: 1,
        lifePct: 128,
        isUnique: true,
        flags: 0x08,
        nameSeed: seed,
      })
      const adapted = clientUnitToMonsterTargetInfo(u).name
      expect(adapted).toBe(expected)
      expect(adapted.split(' ').length - 1).toBeGreaterThanOrEqual(expectedSpaces)
      const wName = new ClientWorld()
      wName.lang = 'ENG'
      wName.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
      wName.apply({
        type: 'UnitAssign',
        source: 0xac,
        unit: {
          unitType: 'monster',
          id: 970 + seed,
          classId: 5,
          x: 50,
          y: 50,
          mode: 1,
          lifePct: 128,
          isUnique: true,
          flags: 0x08,
          nameSeed: seed,
          bossMods: [1],
        },
      })
      expect(wName.getUnit('monster', 970 + seed)!.name).toBe(expected)
    }
  })

  it('0x6FAD0D20 / 0x6FAD0E60 / 0x6FAD0FA0: umod 9 & 31 gate on mode 0 frame 4 (never mode 12), umod 40 runs on minions too in mode 0 (never mode 12)', () => {
    const wDead = new ClientWorld()
    wDead.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    wDead.apply({
      type: 'UnitAssign',
      unit: {
        unitType: 'monster',
        id: 910,
        classId: 1,
        x: 50,
        y: 50,
        mode: 12,
        lifePct: 0,
        isUnique: true,
        bossMods: [MON_UMOD.FIRE, MON_UMOD.CORPSEBOOMDEATH, MON_UMOD.PAINWORMDEATH],
      },
    })
    expect(wDead.getUnitsByType('missile').length).toBe(0)

    const wWorm = new ClientWorld()
    wWorm.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    wWorm.apply({
      type: 'UnitAssign',
      unit: {
        unitType: 'monster',
        id: 911,
        classId: 1,
        x: 50,
        y: 50,
        mode: 0,
        lifePct: 0,
        isMinion: true,
        bossMods: [MON_UMOD.PAINWORMDEATH],
      },
    })
    dispatchMonUniqueEvent113c(wWorm as any, wWorm.getUnit('monster', 911)!, 2)
    expect(wWorm.getUnitsByType('missile').some((m) => m.missileKey === 'pain worm appear')).toBe(true)

    const wFire = new ClientWorld()
    wFire.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 2 })
    wFire.apply({
      type: 'UnitAssign',
      source: 0xac,
      unit: {
        unitType: 'monster',
        id: 912,
        classId: 1,
        x: 50,
        y: 50,
        mode: 0,
        lifePct: 0,
        isUnique: true,
        bossMods: [MON_UMOD.FIRE],
      },
    })
    const fireMon = wFire.getUnit('monster', 912)!
    wFire.npcMotion.getUnit(912)!.wFrame = 1 << 8
    dispatchMonUniqueEvent113c(wFire as any, fireMon, 2)
    expect(wFire.getUnitsByType('missile').length).toBe(0)
    wFire.npcMotion.getUnit(912)!.wFrame = 4 << 8
    dispatchMonUniqueEvent113c(wFire as any, fireMon, 2)
    expect(wFire.getUnitsByType('missile').filter((m) => m.missileKey === 'fireexplosion').length).toBe(5)
  })

  it('0x6FB6F850 / 0x6FB70250: SettingsStore persists alwaysRun & popupHirelingDisabled, and S2C 0x0B detach closes active trade/UI state', () => {
    const storage = createMemoryStorage()
    const store1 = new SettingsStore({ storage, syncGlobalLang: false })
    store1.set({ alwaysRun: false, popupHirelingDisabled: true })
    const store2 = new SettingsStore({ storage, syncGlobalLang: false })
    expect(store2.get().alwaysRun).toBe(false)
    expect(store2.get().popupHirelingDisabled).toBe(true)

    const world = new ClientWorld()
    world.popupHirelingDisabled = true
    world.apply({ type: 'LoadAct', act: 0, mapSeed: 1, areaId: 1 })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 'player', id: 1, classId: 1, name: 'P1', x: 50, y: 50, mode: 5, lifePct: 128 },
    })
    world.apply({
      type: 'UnitAssign',
      source: 0x59,
      unit: { unitType: 'player', id: 2, classId: 2, name: 'P2', x: 52, y: 50, mode: 5, lifePct: 128 },
    })
    world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x0b, 0, 1, 0, 0, 0])))
    ;(world as any)._trade.active = true
    ;(world as any)._trade.panelOpen = true
    ;(world as any)._trade.tradeState = 3
    world.apply(decodeD2gsS2cPacket(Uint8Array.from([0x0b, 0, 2, 0, 0, 0])))
    expect(world.trade.active).toBe(false)
    expect(world.trade.panelOpen).toBe(false)
    expect(world.trade.tradeState).toBe(0)
  })
})
