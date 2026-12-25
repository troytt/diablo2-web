import { describe, expect, it } from 'vitest'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import { ClientWorldSceneSource } from '../../src/client/view/scene-source.ts'
import { worldToScreen } from '../../src/client/view/viewport-profile.ts'

const ZERO_SIZED_LVLWARP_IDS = [19, 50, 60, 61, 64, 79, 80] as const

function createSessionInSewers(playerX = 12826, playerY = 5030) {
  const session = new OnlineSession()
  session.handleServerEvent({
    type: 'MapReveal',
    areaId: 92,
  } as never)
  session.handleServerEvent({
    type: 'UnitAssign',
    isSelf: true,
    unit: {
      unitType: 0,
      id: 1,
      classId: 3,
      name: 'Paladin',
      x: playerX,
      y: playerY,
      mode: 1,
    } as never,
  })
  session.predictor.setPosition(playerX, playerY)
  session.camera.snapTo(playerX, playerY)
  return { session }
}

describe('Strict LvlWarp bounds in session-render-builder and scene-source (1.13c 0x6FB557E0)', () => {
  it('marks all 7 zero-sized LvlWarp.txt entries and unknown warp IDs unselectable without fabricated hitboxes', () => {
    for (const warpId of [...ZERO_SIZED_LVLWARP_IDS, 99999]) {
      const { session } = createSessionInSewers(12826, 5030)
      try {
        session.handleServerEvent({
          type: 'UnitAssign',
          unit: { unitType: 5, id: 400 + (warpId % 1000), classId: warpId, warpId, x: 12830, y: 5030 } as never,
        })
        const renderable = session
          .buildRenderableUnits()
          .find((u) => u.kind === 'warp' && u.warpId === warpId)
        expect(renderable).toBeDefined()
        expect(renderable?.radiusX).toBe(0)
        expect(renderable?.radiusY).toBe(0)
        expect(renderable?.hitBox).toBeUndefined()
        expect(renderable?.isSel).toBe(false)
        expect(renderable?.noSel).toBe(true)

        const snap = session.sceneSource.buildFrameSnapshot()
        const drawable = snap.entities.unitDrawables.find(
          (u) => u.unitKind === 'warp' && u.warpId === warpId,
        )
        expect(drawable).toBeDefined()
        const pt = worldToScreen(
          drawable!.worldX,
          drawable!.worldY,
          snap.playerWorld.x,
          snap.playerWorld.y,
          snap.viewportProfile,
        )
        expect(session.sceneSource.pickUnitAtScreen(pt.x, pt.y)).toBeNull()
      } finally {
        session.destroy()
      }
    }
  })

  it('picks open Act 3 Sewer Stairs (366) over co-located zero-sized warp 60 and rejects closed stairs or pulled lever (367)', () => {
    const { session } = createSessionInSewers(12826, 5030)
    try {
      session.handleServerEvent({
        type: 'UnitAssign',
        unit: { unitType: 5, id: 2, classId: 60, warpId: 60, x: 12830, y: 5030 } as never,
      })
      session.handleServerEvent({
        type: 'UnitAssign',
        unit: { unitType: 2, id: 25, classId: 366, x: 12830, y: 5030, mode: 0 } as never,
      })
      session.handleServerEvent({
        type: 'UnitAssign',
        unit: { unitType: 2, id: 30, classId: 367, x: 12838, y: 5030, mode: 2 } as never,
      })

      const snapClosed = session.sceneSource.buildFrameSnapshot()
      const stairsClosed = snapClosed.entities.unitDrawables.find(
        (u) => u.unitKind === 'object' && u.id === 25,
      )
      expect(stairsClosed).toBeDefined()
      const stairsPt = worldToScreen(
        stairsClosed!.worldX,
        stairsClosed!.worldY,
        snapClosed.playerWorld.x,
        snapClosed.playerWorld.y,
        snapClosed.viewportProfile,
      )
      expect(session.sceneSource.pickUnitAtScreen(stairsPt.x, stairsPt.y)).toBeNull()

      // Open Sewer Stairs (mode 2) — warp 60 must not intercept the anchor click
      session.handleServerEvent({
        type: 'UnitMode',
        unitType: 'object',
        id: 25,
        mode: 2,
      } as never)
      const snapOpen = session.sceneSource.buildFrameSnapshot()
      const stairsOpen = snapOpen.entities.unitDrawables.find(
        (u) => u.unitKind === 'object' && u.id === 25,
      )
      expect(stairsOpen).toBeDefined()
      const stairsOpenPt = worldToScreen(
        stairsOpen!.worldX,
        stairsOpen!.worldY,
        snapOpen.playerWorld.x,
        snapOpen.playerWorld.y,
        snapOpen.viewportProfile,
      )
      const pickedOpen = session.sceneSource.pickUnitAtScreen(stairsOpenPt.x, stairsOpenPt.y)
      expect(pickedOpen?.unitKind).toBe('object')
      expect(pickedOpen?.id).toBe(25)

      const clickPt = session.camera.subtileToScreen(12830, 5030)
      const record = session.commandMapper.handlePointerDown(clickPt.x, clickPt.y, 0, 1000)
      session.commandMapper.handlePointerUp(0)
      expect(record?.command).toEqual({
        type: 'Interact',
        target: { unitType: 2, id: 25 },
      })

      // Pulled Sewer Lever (367, mode 2, Selectable2=0) is unselectable
      const leverPt = session.camera.subtileToScreen(12838, 5030)
      expect(session.commandMapper.resolvePointerTarget(leverPt.x, leverPt.y).hoveredUnit?.id).not.toBe(30)
    } finally {
      session.destroy()
    }
  })

  it('does not fall back to radial distance when an explicit zero-sized hitBox is supplied to ClientWorldSceneSource', () => {
    const source = new ClientWorldSceneSource((() => ({
      tick: 1,
      levelId: 92,
      playerSubX: 100,
      playerSubY: 100,
      playerUnitId: 1,
      ambient: null,
      levelView: null,
      tileAtlas: null,
      units: [
        {
          id: 77,
          kind: 'warp',
          classId: 60,
          warpId: 60,
          name: 'Act 3 Sewer Down',
          x: 102,
          y: 100,
          mode: 0,
          direction: 0,
          hitBox: { left: 0, top: 0, width: 0, height: 0 },
          isHovered: false,
        },
      ],
    })) as never)
    const snap = source.buildFrameSnapshot()
    const drawable = snap.entities.unitDrawables.find((u) => u.id === 77)
    expect(drawable).toBeDefined()
    const pt = worldToScreen(
      drawable!.worldX,
      drawable!.worldY,
      snap.playerWorld.x,
      snap.playerWorld.y,
      snap.viewportProfile,
    )
    expect(source.pickUnitAtScreen(pt.x, pt.y)).toBeNull()
  })
})
