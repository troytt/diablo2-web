import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SILENT_SOUND_VOICES, SoundRecords113c } from '../../src/client/audio/sound-records-113c.ts'
import { SoundEnviron113c } from '../../src/client/audio/sound-environ-113c.ts'
import {
  clearPreloadMissEntries,
  getPreloadMissEntries,
  reportPreloadMiss,
  resolvePreloadMiss,
} from '../../src/client/config/missing-art.ts'
import { FlowField } from '../../src/client/guide/flow-field.ts'
import { LogicClock } from '../../src/client/loop/logic-clock.ts'
import { MotionSmoothing } from '../../src/client/loop/motion-smoothing.ts'
import { SceneMotionSmoother } from '../../src/client/loop/scene-motion-smoothing.ts'
import { MultiInstanceManager } from '../../src/client/multibox/multi-instance-manager.ts'
import type { StageContainerRefs } from '../../src/client/multibox/stage-container.ts'
import {
  emitterStaticSignatureHash,
  type LightEmitterInput,
  type LightingInputs,
} from '../../src/client/scene/lighting-presets.ts'
import { SettingsStore } from '../../src/client/settings/settings-store.ts'
import { TOOLBAR_QQ_ICON_SVG } from '../../src/client/toolbar/toolbar-constants.ts'
import type { ToolbarContext, ToolbarSnapshot } from '../../src/client/toolbar/toolbar-context.ts'
import { syncToolbarDom } from '../../src/client/toolbar/toolbar-sync.ts'
import { getViewportProfile } from '../../src/client/view/viewport-profile.ts'
import type { ClientSceneWorldAdapter } from '../../src/client/view/scene-source.ts'
import type { RenderableUnitInput } from '../../src/client/view/unit-drawables.ts'
import type { PlayAppController } from '../../src/client/app/app-types.ts'
import { ClientUnit } from '../../src/client/world/client-unit.ts'
import { ClientWorld } from '../../src/client/world/client-world.ts'
import { UnitMap } from '../../src/client/world/world-skill-state-tables.ts'
import type { CollisionGrid } from '../../src/common/world/d2map.ts'
import type { UnitTypeName } from '../../src/netproto/index.ts'
import { makeTestRow, pcm, RecordingVoices, step } from '../audio/sound-records-test-helpers.ts'

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly data = new Map<string, string>()
  getItem(key: string): string | null {
    return this.data.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.data.set(key, value)
  }
  removeItem(key: string): void {
    this.data.delete(key)
  }
}

function makeUnit(unitType: UnitTypeName, id: number): ClientUnit {
  return new ClientUnit({
    unitType,
    id,
    classId: 1,
    name: `${unitType}-${String(id)}`,
    x: 10,
    y: 10,
  })
}

class CountingDomNode {
  readonly tagName: string
  readonly children: CountingDomNode[] = []
  readonly style: Record<string, string> = {}
  readonly dataset: Record<string, string> = {}
  readonly classList = {
    add: (...tokens: string[]) => {
      const existing = this._className ? this._className.split(' ') : []
      for (const t of tokens) {
        if (t && !existing.includes(t)) existing.push(t)
      }
      this._className = existing.join(' ')
    },
    remove: (...tokens: string[]) => {
      const existing = this._className ? this._className.split(' ') : []
      this._className = existing.filter((t) => !tokens.includes(t)).join(' ')
    },
    contains: (token: string) => this._className.split(' ').includes(token),
  }
  parentNode: CountingDomNode | null = null
  id = ''
  type = ''
  width = 0
  height = 0
  private _text = ''
  private _html = ''
  private _className = ''
  private _title = ''
  private _hidden = false
  private _disabled = false
  private _value = ''
  private readonly attrs = new Map<string, string>()

  textWrites = 0
  htmlWrites = 0
  classWrites = 0
  titleWrites = 0
  hiddenWrites = 0
  disabledWrites = 0
  valueWrites = 0
  attrWrites = 0

  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase()
  }

  get textContent(): string {
    return this._text
  }
  set textContent(v: string | null) {
    this.textWrites += 1
    this._text = v ?? ''
  }

  get innerHTML(): string {
    return this._html
  }
  set innerHTML(v: string) {
    this.htmlWrites += 1
    this._html = v
    if (v === '') this.children.length = 0
  }

  get className(): string {
    return this._className
  }
  set className(v: string) {
    this.classWrites += 1
    this._className = v
  }

  get title(): string {
    return this._title
  }
  set title(v: string) {
    this.titleWrites += 1
    this._title = v
  }

  get hidden(): boolean {
    return this._hidden
  }
  set hidden(v: boolean) {
    this.hiddenWrites += 1
    this._hidden = v
  }

  get disabled(): boolean {
    return this._disabled
  }
  set disabled(v: boolean) {
    this.disabledWrites += 1
    this._disabled = v
  }

  get value(): string {
    return this._value
  }
  set value(v: string) {
    this.valueWrites += 1
    this._value = v
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }
  setAttribute(name: string, value: string): void {
    this.attrWrites += 1
    this.attrs.set(name, value)
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }
  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }
  appendChild(child: CountingDomNode): CountingDomNode {
    child.parentNode = this
    this.children.push(child)
    return child
  }
  removeChild(child: CountingDomNode): CountingDomNode {
    const idx = this.children.indexOf(child)
    if (idx >= 0) this.children.splice(idx, 1)
    child.parentNode = null
    return child
  }
  remove(): void {
    this.parentNode?.removeChild(this)
  }
  addEventListener(): void {}
  removeEventListener(): void {}
  querySelector(): null {
    return null
  }
}

describe('Perf wave 2 — live rAF & scene CPU regressions', () => {
  describe('missing-art activePreloadMissCount', () => {
    beforeEach(() => clearPreloadMissEntries())
    afterEach(() => clearPreloadMissEntries())

    it('resolves active misses, early-returns once active count hits zero, and resets on clear', () => {
      reportPreloadMiss('monster', 'mon_1')
      reportPreloadMiss('monster', 'mon_1')
      reportPreloadMiss('object', 'obj_2')
      expect(getPreloadMissEntries()).toHaveLength(2)
      expect(getPreloadMissEntries()[0]!.framesLoading).toBe(2)

      resolvePreloadMiss('monster', 'mon_1')
      expect(getPreloadMissEntries()[0]!.resolvedAt).toBeTypeOf('number')
      expect(getPreloadMissEntries()[1]!.resolvedAt).toBeUndefined()

      resolvePreloadMiss('object', 'obj_2')
      expect(getPreloadMissEntries()[1]!.resolvedAt).toBeTypeOf('number')

      // Once activePreloadMissCount === 0, resolvePreloadMiss skips `.trim()` completely.
      const spyId = {
        trim: vi.fn(() => 'should-not-run'),
      } as unknown as string
      resolvePreloadMiss('monster', spyId)
      expect((spyId as unknown as { trim: ReturnType<typeof vi.fn> }).trim).not.toHaveBeenCalled()

      // Clear resets both registry and active counter; subsequent report/resolve works again.
      clearPreloadMissEntries()
      reportPreloadMiss('monster', 'mon_3')
      resolvePreloadMiss('monster', 'mon_3')
      expect(getPreloadMissEntries()).toHaveLength(1)
      expect(getPreloadMissEntries()[0]!.resolvedAt).toBeTypeOf('number')
    })
  })

  describe('lighting-presets emitterStaticSignatureHash', () => {
    const emptyCollision: CollisionGrid = {
      originX: 0,
      originY: 0,
      gridWidth: 16,
      collisionMasks: new Uint16Array(16 * 16),
    } as unknown as CollisionGrid

    const baseEmitter = (overrides: Partial<LightEmitterInput> = {}): LightEmitterInput => ({
      unitType: 2,
      unitId: 100,
      slot: 'unit',
      lightType: 2,
      x8: 80,
      y8: 96,
      radius: 8,
      targetRadius: 8,
      red: 255,
      green: 200,
      blue: 120,
      ...overrides,
    })

    const baseInputs = (overrides: Partial<LightingInputs> = {}): LightingInputs => ({
      preset: 'auto',
      levelId: 1,
      collisionGrid: emptyCollision,
      playerSubTile: { x: 10, y: 10 },
      playerUnitId: 1,
      lightEmitters: [baseEmitter()],
      tick: 1,
      ambient: null,
      ...overrides,
    })

    const sigTuple = (inputs: LightingInputs): readonly [number, number, number] => {
      const h = emitterStaticSignatureHash(inputs)
      return [h.h1, h.h2, h.count] as const
    }

    it('is deterministic for equal inputs and sensitive to every tracked field', () => {
      const allocA = {}
      const allocB = {}
      const ref = sigTuple(baseInputs())
      expect(sigTuple(baseInputs())).toEqual(ref)
      expect(sigTuple(baseInputs({ playerUnitId: undefined }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ playerUnitId: 2 }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ playerSubTile: { x: 11, y: 10 } }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ playerLightRadiusBonus: 3 }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ playerLightColor: 0x00ff00 }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [] }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [baseEmitter({ unitId: 101 })] }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [baseEmitter({ slot: 'ov:1' })] }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [baseEmitter({ x8: 81 })] }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [baseEmitter({ radius: 9 })] }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [baseEmitter({ targetRadius: 12 })] }))).not.toEqual(ref)
      expect(sigTuple(baseInputs({ lightEmitters: [baseEmitter({ red: 254 })] }))).not.toEqual(ref)
      expect(
        sigTuple(baseInputs({ lightEmitters: [baseEmitter({ allocation: allocA })] })),
      ).not.toEqual(
        sigTuple(baseInputs({ lightEmitters: [baseEmitter({ allocation: allocB })] })),
      )
      // Order matters and distinct slot boundaries do not collide.
      const order1 = sigTuple(
        baseInputs({
          lightEmitters: [
            baseEmitter({ unitId: 1, slot: 'a' }),
            baseEmitter({ unitId: 2, slot: 'bc' }),
          ],
        }),
      )
      const order2 = sigTuple(
        baseInputs({
          lightEmitters: [
            baseEmitter({ unitId: 1, slot: 'ab' }),
            baseEmitter({ unitId: 2, slot: 'c' }),
          ],
        }),
      )
      expect(order1).not.toEqual(order2)
    })
  })

  describe('SceneMotionSmoother packed numeric keys', () => {
    it('tracks identical numeric IDs independently across unit kinds and honors snappedUnitKeys', () => {
      const clock = new LogicClock(0)
      const smoother = new SceneMotionSmoother(new MotionSmoothing(), clock)

      const makeState = (
        tick: number,
        units: readonly RenderableUnitInput[],
        snappedUnitKeys?: ReadonlySet<string>,
      ): ClientSceneWorldAdapter => ({
        tick,
        levelId: 1,
        playerUnitId: 1,
        playerSubX: 50,
        playerSubY: 50,
        ambient: null,
        units,
        ...(snappedUnitKeys !== undefined ? { snappedUnitKeys } : {}),
      })

      const u = (kind: RenderableUnitInput['kind'], id: number, x: number, y: number): RenderableUnitInput => ({
        kind,
        id,
        classId: 1,
        x,
        y,
      })

      // Tick 1: initial snap for four kinds sharing id=7 (plus large uint32 id).
      smoother.beginFrame(0)
      smoother.apply(
        makeState(1, [
          u('player', 7, 10, 10),
          u('monster', 7, 20, 20),
          u('missile', 7, 30, 30),
          u('object', 0xffffffff, 40, 40),
        ]),
      )

      // Tick 2 at alpha = 0.5 (20 ms into the 40 ms tick): snap monster:7 only.
      clock.reset(0)
      smoother.beginFrame(20)
      const res = smoother.apply(
        makeState(
          2,
          [
            u('player', 7, 14, 10),
            u('monster', 7, 24, 20),
            u('missile', 7, 36, 30),
            u('object', 0xffffffff, 44, 40),
          ],
          new Set(['monster:7']),
        ),
      )
      const out = Array.from(res.units)
      expect(out[0]!.x).toBeCloseTo(12, 5)
      expect(out[1]!.x).toBeCloseTo(24, 5)
      expect(out[2]!.x).toBeCloseTo(33, 5)
      expect(out[3]!.x).toBeCloseTo(42, 5)
    })
  })

  describe('UnitMap numeric ID index', () => {
    it('preserves prefix precedence on set, overwrite, delete, and clear', () => {
      const map = new UnitMap()
      const tile = makeUnit('tile', 42)
      const item = makeUnit('item', 42)
      const missile = makeUnit('missile', 42)
      const obj = makeUnit('object', 42)
      const mon = makeUnit('monster', 42)
      const plr = makeUnit('player', 42)
      const plr2 = makeUnit('player', 42)

      expect(map.has(42)).toBe(false)
      expect(map.get(42)).toBeUndefined()

      map.set('tile:42', tile)
      expect(map.get(42)).toBe(tile)
      map.set('item:42', item)
      expect(map.get(42)).toBe(item)
      map.set('missile:42', missile)
      expect(map.get(42)).toBe(missile)
      map.set('object:42', obj)
      expect(map.get(42)).toBe(obj)
      map.set('monster:42', mon)
      expect(map.get(42)).toBe(mon)
      map.set('player:42', plr)
      expect(map.get(42)).toBe(plr)
      expect(map.get('42')).toBe(plr)
      expect(map.has(42)).toBe(true)

      // Overwrite winner.
      map.set('player:42', plr2)
      expect(map.get(42)).toBe(plr2)

      // Delete lower-precedence key keeps current winner.
      map.delete('object:42')
      expect(map.get(42)).toBe(plr2)

      // Delete winners in descending precedence order.
      map.delete('player:42')
      expect(map.get(42)).toBe(mon)
      map.delete('monster:42')
      expect(map.get(42)).toBe(missile)
      map.delete('missile:42')
      expect(map.get(42)).toBe(item)
      map.delete('item:42')
      expect(map.get(42)).toBe(tile)
      map.delete('tile:42')
      expect(map.get(42)).toBeUndefined()
      expect(map.has(42)).toBe(false)

      // Clear wipes the numeric index.
      map.set('monster:99', makeUnit('monster', 99))
      expect(map.has(99)).toBe(true)
      map.clear()
      expect(map.has(99)).toBe(false)
      expect(map.get(99)).toBeUndefined()
    })
  })

  describe('SoundRecords113c.record and hasActive', () => {
    it('looks up handles directly without calling records() and reports active presence', () => {
      const voices = new RecordingVoices()
      const rec = new SoundRecords113c({
        rows: [makeTestRow({ id: 7, loop: true }), makeTestRow({ id: 8, loop: true })],
        voices,
        sampleFacts: () => pcm(50, 1),
      })
      const h1 = rec.play(7)
      const h2 = rec.play(8)
      step(rec)

      const recordsSpy = vi.spyOn(rec, 'records')
      expect(rec.hasActive(0)).toBe(false)
      expect(rec.hasActive(999)).toBe(false)
      expect(rec.hasActive(h1)).toBe(true)
      expect(rec.hasActive(h2)).toBe(true)
      const view = rec.record(h2)
      expect(view?.handle).toBe(h2)
      expect(view?.id).toBe(8)
      expect(rec.record(999)).toBeUndefined()
      expect(recordsSpy).not.toHaveBeenCalled()

      rec.stopImmediate(h1)
      step(rec)
      expect(rec.hasActive(h1)).toBe(false)
      expect(rec.record(h1)).toBeUndefined()

      // SoundEnviron113c uses hasActive when pruning fading handles.
      const envRecords = SoundRecords113c.fromSounds113c({
        voices: SILENT_SOUND_VOICES,
        sampleFacts: () => pcm(50, 1),
      })
      const liveHandle = envRecords.play(52)
      step(envRecords)
      const env = new SoundEnviron113c({ records: envRecords })
      const hasActiveSpy = vi.spyOn(envRecords, 'hasActive')
      const envRecordsSpy = vi.spyOn(envRecords, 'records')
      ;(env as unknown as { fadingAmbienceHandles: number[] }).fadingAmbienceHandles = [99999, liveHandle]
      env.setLevel(1)
      env.tick(1)
      expect(hasActiveSpy).toHaveBeenCalled()
      expect(envRecordsSpy).not.toHaveBeenCalled()
    })
  })

  describe('FlowField lineOfSight parity', () => {
    it('matches the reference sampled segment check across clear, blocked, degenerate, and offset grids', () => {
      const w = 12
      const h = 12
      const walkable = new Uint8Array(w * h).fill(1)
      walkable[6 * w + 6] = 0
      const ox = 100
      const oy = 200
      const field = new FlowField(
        { walkable, subWidth: w, subHeight: h, subOriginX: ox, subOriginY: oy },
        ox + 3,
        oy + 3,
      )
      expect(field.lineOfSight({ x: ox + 2, y: oy + 2 }, { x: ox + 9, y: oy + 2 })).toBe(true)
      expect(field.lineOfSight({ x: ox + 2, y: oy + 2 }, { x: ox + 9, y: oy + 9 })).toBe(false)
      expect(field.lineOfSight({ x: ox + 2, y: oy + 2 }, { x: ox + 2, y: oy + 2 })).toBe(true)
      expect(field.lineOfSight({ x: ox + 6, y: oy + 6 }, { x: ox + 6, y: oy + 6 })).toBe(false)
      expect(field.lineOfSight({ x: ox + 2, y: oy + 2 }, { x: ox + 6, y: oy + 6 })).toBe(false)
    })
  })

  describe('toolbar-sync dirty guards', () => {
    it('avoids redundant DOM writes on unchanged sync and skips closed modal updates until changed or opened', () => {
      const store = new SettingsStore({ storage: new MemoryStorage(), defaultLang: 'en', syncGlobalLang: false })
      const rootEl = new CountingDomNode('div')
      const statusDotEl = new CountingDomNode('span')
      const statusTextEl = new CountingDomNode('span')
      const qqBtnEl = new CountingDomNode('button')
      const qqBtnIconEl = new CountingDomNode('span')
      const configOverlayEl = new CountingDomNode('div')
      const configTitleEl = new CountingDomNode('h2')
      const bugOverlayEl = new CountingDomNode('div')
      const bugTitleEl = new CountingDomNode('h2')

      let statusLabel = 'Connected'
      const ctx = {
        store,
        submitBugReportFn: async () => ({ ok: true, id: '1' }),
        callbacks: {},
        connection: { phase: 'd2gs' as const, rttMs: 25 },
        allowedViewports: ['800x600' as const],
        isMobileEnvironment: false,
        serverInputValue: '',
        serverInputValid: true,
        cacheUsageBytes: 0,
        cacheClearedFlash: false,
        pluginsReady: true,
        pluginsHasWarning: false,
        pluginsMenuOpen: false,
        configModalOpen: false,
        bugModalOpen: false,
        bugSubmitting: false,
        bugStatusState: { kind: 'none' as const, message: '' },
        qqCopiedTimeoutId: null,
        contributions: new Map(),
        fullscreen: null,
        rootEl: rootEl as unknown as HTMLElement,
        statusDotEl: statusDotEl as unknown as HTMLElement,
        statusTextEl: statusTextEl as unknown as HTMLElement,
        qqBtnEl: qqBtnEl as unknown as HTMLElement,
        qqBtnIconEl: qqBtnIconEl as unknown as HTMLElement,
        configOverlayEl: configOverlayEl as unknown as HTMLElement,
        configTitleEl: configTitleEl as unknown as HTMLElement,
        bugOverlayEl: bugOverlayEl as unknown as HTMLElement,
        bugTitleEl: bugTitleEl as unknown as HTMLElement,
        getSnapshot: (): ToolbarSnapshot => ({
          connection: { phase: 'd2gs', rttMs: 25 },
          settings: store.get(),
          viewportProfile: getViewportProfile('800x600'),
          allowedViewports: ['800x600'],
          statusLabel,
          rttLabel: '25ms',
          diagnosticBannerText: null,
          serverInputValue: '',
          serverInputValid: true,
          configModalOpen: ctx.configModalOpen,
          bugModalOpen: ctx.bugModalOpen,
        }),
      } as unknown as ToolbarContext

      syncToolbarDom(ctx)
      expect(qqBtnIconEl.innerHTML).toBe(TOOLBAR_QQ_ICON_SVG)
      expect(qqBtnIconEl.dataset.svgKey).toBe('qq')
      expect(configOverlayEl.hidden).toBe(true)
      expect(bugOverlayEl.hidden).toBe(true)

      const snapshotWrites = () => ({
        dotClass: statusDotEl.classWrites,
        statusText: statusTextEl.textWrites,
        qqHtml: qqBtnIconEl.htmlWrites,
        qqAttr: qqBtnEl.attrWrites,
        cfgHidden: configOverlayEl.hiddenWrites,
        cfgTitle: configTitleEl.textWrites,
        bugTitle: bugTitleEl.textWrites,
      })
      const afterFirst = snapshotWrites()

      // Second identical sync: zero DOM writes anywhere.
      syncToolbarDom(ctx)
      expect(snapshotWrites()).toEqual(afterFirst)

      // Unrelated toolbar label change writes only statusText, leaving SVG and closed modals untouched.
      statusLabel = 'In Game'
      syncToolbarDom(ctx)
      const afterStatus = snapshotWrites()
      expect(afterStatus.statusText).toBe(afterFirst.statusText + 1)
      expect(afterStatus.qqHtml).toBe(afterFirst.qqHtml)
      expect(afterStatus.cfgHidden).toBe(afterFirst.cfgHidden)
      expect(afterStatus.cfgTitle).toBe(afterFirst.cfgTitle)
      expect(afterStatus.bugTitle).toBe(afterFirst.bugTitle)

      // Opening the config modal reveals overlay and syncs any drifted title text.
      configTitleEl.textContent = 'stale'
      const staleWrites = configTitleEl.textWrites
      ctx.configModalOpen = true
      syncToolbarDom(ctx)
      expect(configOverlayEl.hidden).toBe(false)
      expect(configTitleEl.textWrites).toBe(staleWrites + 1)
    })
  })

  describe('MultiInstanceManager lazy monitor timer', () => {
    const savedDoc = (globalThis as { document?: unknown }).document

    beforeEach(() => {
      vi.useFakeTimers()
      const body = new CountingDomNode('body')
      ;(globalThis as { document?: unknown }).document = {
        body,
        createElement: (tag: string) => new CountingDomNode(tag),
        getElementById: () => null,
      }
    })

    afterEach(() => {
      vi.useRealTimers()
      if (savedDoc === undefined) {
        delete (globalThis as { document?: unknown }).document
      } else {
        ;(globalThis as { document?: unknown }).document = savedDoc
      }
    })

    const makeStageRefs = (slotId: number): StageContainerRefs =>
      ({
        slotId,
        setVisible: () => {},
        destroy: () => {},
      }) as unknown as StageContainerRefs

    const makeController = (slotId: number): PlayAppController =>
      ({
        slotId,
        isInGameView: () => false,
        flowState: { stage: 'main_menu', roster: [], selectedSlotIndex: 0 },
        session: {
          phase: 'disconnected',
          selectedChar: '',
          pingMs: null,
          disconnect: async () => {},
          world: { self: { life: 0, maxLife: 0, level: 1 } },
          audioRuntime: {
            setFocusMuted: () => {},
            isFocusMuted: () => false,
            playBackgroundAlertCue: () => {},
            dispose: () => {},
          },
        },
        setInstanceFocused: () => {},
        dispose: () => {},
      }) as unknown as PlayAppController

    it('runs the 10 Hz monitor timer only while multiboxEnabled or slots.size > 1 and guards hidden writes', async () => {
      const store = new SettingsStore({ storage: new MemoryStorage(), syncGlobalLang: false })
      const slotEl = new CountingDomNode('div')
      const workspaceEl = new CountingDomNode('main')
      const manager = new MultiInstanceManager({
        settingsStore: store,
        workspaceEl: workspaceEl as unknown as HTMLElement,
        multiboxSlotEl: slotEl as unknown as HTMLElement,
        initialController: makeController(1),
        initialStageRefs: makeStageRefs(1),
        createControllerForSlot: async (id) => makeController(id),
      })

      expect(vi.getTimerCount()).toBe(0)
      expect(slotEl.hidden).toBe(true)
      const initialHiddenWrites = slotEl.hiddenWrites

      // Re-setting unrelated setting must not rewrite unchanged hidden property or start timer.
      store.set({ masterVolume: 0.5 })
      expect(slotEl.hiddenWrites).toBe(initialHiddenWrites)
      expect(vi.getTimerCount()).toBe(0)

      // Enabling multibox starts the 10 Hz monitor timer.
      manager.setMultiboxEnabled(true)
      expect(vi.getTimerCount()).toBe(1)

      // Disabling multibox with only 1 slot stops the timer.
      manager.setMultiboxEnabled(false)
      expect(vi.getTimerCount()).toBe(0)

      // Creating a second slot starts the timer even while multiboxEnabled is false.
      await manager.createSlot(2)
      expect(manager.getSlotCount()).toBe(2)
      expect(vi.getTimerCount()).toBe(1)

      // Closing back to 1 slot stops the timer again.
      await manager.closeSlot(2)
      expect(manager.getSlotCount()).toBe(1)
      expect(vi.getTimerCount()).toBe(0)

      // Dispose clears active timer.
      manager.setMultiboxEnabled(true)
      expect(vi.getTimerCount()).toBe(1)
      manager.dispose()
      expect(vi.getTimerCount()).toBe(0)
    })
  })

  describe('ClientWorld.drainMonsterPreloadRequests', () => {
    it('returns the same shared frozen empty array when empty and drains pending requests', () => {
      const world = new ClientWorld()
      const first = world.drainMonsterPreloadRequests()
      const second = world.drainMonsterPreloadRequests()
      expect(first).toEqual([])
      expect(first).toBe(second)
      expect(Object.isFrozen(first)).toBe(true)

      world.requestMonsterPreload(272)
      expect(world.drainMonsterPreloadRequests()).toEqual([272])
      expect(world.drainMonsterPreloadRequests()).toBe(first)
    })
  })
})
