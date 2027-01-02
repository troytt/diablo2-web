/**
 * Object `ClientFn` per-tick overlay/sound/animation stepping (`src/client/world/sim/object-client-step.ts`).
 */

import { CANONICAL_113C_OBJECTS } from '../../../common/world/objects-meta.ts'
import type { ObjectsTxtRecord113c } from '../../../common/world/objects-txt-113c.ts'
import { removeUnitOverlay113c } from '../bone-armor-overlays-113c.ts'
import { type ClientUnit, makeUnitKey } from '../client-unit.ts'
import { unitDistance113c } from '../nec-poison-bone-113c.ts'
import { CLIENTFN_NPCALERT_OVERLAY, runObjectClientFn113c } from '../object-client-fn-113c.ts'
import { resetObjectAnim } from '../object-light.ts'
import { updateObjectModeSound113c } from '../object-sound-113c.ts'
import type { ClientWorldInternal } from '../world-skill-state-tables.ts'

/** Overlay.txt row names the ClientFn handlers attach (row 72 = `npcalert`). */
const CLIENTFN_OVERLAY_TOKENS: Readonly<Record<number, string>> = { [CLIENTFN_NPCALERT_OVERLAY]: 'npcalert' }

/**
 * Run one object's Objects.txt ClientFn (0x6fad4680) for the 25 Hz frame and apply its effects.
 *
 * @returns `'removed'` when the handler removed the unit, `'suppressModeSound'` when ClientFn returned 0 (skipping 0x6FAD37E0 only), else `'ok'`.
 */
export function runObjectClientFnStep(
  this: ClientWorldInternal,
  unit: ClientUnit,
  record: ObjectsTxtRecord113c,
  nowMs: number,
): 'ok' | 'removed' | 'suppressModeSound' {
  const effects = runObjectClientFn113c(unit, record.clientFn, {
    nowMs,
    record,
    // D2Common #10522 between the object (Objects.txt SizeX; the generated meta omits a 0) and the local player
    // (size 2).
    distanceToLocalPlayer: () =>
      unitDistance113c(unit.x, unit.y, CANONICAL_113C_OBJECTS[unit.classId]?.sizeX ?? 0, this._self.x, this._self.y, 2),
    getQuestBit: (questId: number, bit: number) => {
      const qWord = this._quests[questId] ?? this._gameQuestLog[questId] ?? 0
      return (qWord & (1 << bit)) !== 0
    },
    canInterruptPlayer: () => {
      const selfUnit = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
      if (!selfUnit) return true
      if (selfUnit.mode === 1 || selfUnit.mode === 5) return true
      return selfUnit.castState === undefined
    },
  })
  for (const effect of effects) {
    switch (effect.kind) {
      case 'setMode':
        // The handler already wrote unit.mode; restart the mode's animation (#10595 / #11090).
        unit.modeStartedAtMs = nowMs
        unit.animStartedAtMs = nowMs
        unit.modeElapsedMs = 0
        unit.modeUntilMs = undefined
        unit.modeDurationMs = undefined
        unit.animStepSpeed256 = undefined
        unit.animEffRate = undefined
        if (Number.isInteger(unit.mode) && unit.mode >= 0 && unit.mode < record.lit.length) {
          resetObjectAnim(unit, record)
        }
        break
      case 'addOverlay': {
        const token = CLIENTFN_OVERLAY_TOKENS[effect.overlay]!
        if (!unit.overlays.some((o) => o.token === token)) this.attachUnitOverlay(unit, token, true)
        break
      }
      case 'removeOverlay': {
        const token = CLIENTFN_OVERLAY_TOKENS[effect.overlay]!
        // 0x6fb19660: remove only the first matching overlay node (incl. chained follow-ups).
        removeUnitOverlay113c(unit, token)
        break
      }
      case 'removeUnit':
        this.apply({ type: 'UnitRemove', unitType: 2, id: unit.id })
        return 'removed'
      case 'playSound':
        this.pushSoundRequest({
          soundId: effect.soundId,
          unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
          x: unit.x,
          y: unit.y,
        })
        break
      case 'modeSound':
        for (const snd of updateObjectModeSound113c(unit, record)) {
          this.pushSoundRequest({
            ...(snd.kind !== undefined ? { kind: snd.kind } : {}),
            ...(snd.soundId > 0 ? { soundId: snd.soundId } : {}),
            unit: { unitType: 'object', id: unit.id, x: unit.x, y: unit.y },
            x: unit.x,
            y: unit.y,
            ...(snd.delayTicks !== undefined ? { delayTicks: snd.delayTicks } : {}),
          })
        }
        break
      case 'autoInteractQuest39': {
        // 0x6FAD61F0: stop local player path (#10159), clear active cast/target, queue object interact (2, objId).
        const selfPlayer = this.selfId !== 0 ? this.getUnit('player', this.selfId) : undefined
        if (selfPlayer) {
          selfPlayer.moving = false
          selfPlayer.moveMode = 'stop'
          selfPlayer.targetX = selfPlayer.x
          selfPlayer.targetY = selfPlayer.y
          selfPlayer.targetUnit = undefined
          this.clearUnitCastState(selfPlayer)
          this._self.moving = false
          this._self.targetX = selfPlayer.x
          this._self.targetY = selfPlayer.y
        }
        this._pendingQuestObjectInteract = {
          objectId: unit.id,
          classId: unit.classId,
          mode: unit.mode,
          sentAtMs: this.resolveEventNowMs(),
        }
        this.updateObjectCollisionFootprint(unit)
        break
      }
      case 'suppressModeSound':
        // 0x6FAD4EC3 / 0x6FAD4F90 / 0x6FAD5030: ClientFn 4/5/6 returns 0 to suppress caller 0x6FAD37E0 replay only.
        return 'suppressModeSound'
      case 'harrogathZooAmbient': {
        // 0x6FAD5D30 -> 0x6FACE070: spawn 2..4 client-only chickens (classId 0x95 = 149, dwFlags |= 0x200000).
        const spawnCount = Math.max(2, Math.min(4, effect.count))
        for (let ci = 0; ci < spawnCount; ci++) {
          const cid = 0x76000000 + ((unit.id * 16 + ci) & 0x00ffffff)
          if (!this._units.has(makeUnitKey('monster', cid))) {
            const cx = unit.x + (ci % 2 === 0 ? 1 : -1) * (1 + Math.floor(ci / 2))
            const cy = unit.y + (ci < 2 ? 1 : -1)
            this.apply({
              type: 'UnitAssign',
              unit: { unitType: 'monster', id: cid, classId: 149, x: cx, y: cy, mode: 1, lifePct: 128 },
            })
            const spawnedChicken = this._units.get(makeUnitKey('monster', cid))
            if (spawnedChicken) {
              spawnedChicken.flags = (spawnedChicken.flags | 0x200000) >>> 0
            }
          }
        }
        break
      }
    }
  }
  return 'ok'
}
