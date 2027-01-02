import { appraiseItem, isTwoHanded, slotOf, TIER_RANK, type Appraisal, type AppraisalContext } from '../../common/items/loot-appraisal.ts'
import { appraisalContextOf } from '../../common/items/loot-context.ts'
import { onlineItemDataToUiInventoryItem } from '../../common/items/item-bridge.ts'
import type { ItemData } from '../../netproto/index.ts'
import type { HudModel } from '../ui-model/hud-model.ts'
import { depositItemsToStash, waitFor } from '../ui-model/stash-deposit.ts'
import type { HudManager } from '../ui/hud-manager.ts'
import type { ClientWorld } from '../world/client-world.ts'
import { freeSpots, planRoom, type JudgedItem, type RoomPlan } from './auto-loot.ts'

export interface InventoryCareConfig {
  readonly makeRoom: boolean
  readonly sellJunk: boolean
  readonly stashValuables: boolean
}

export interface InventoryCareHost {
  readonly world: ClientWorld
  readonly hudManager: HudManager
  readonly hudModel: HudModel | null
}

const INVENTORY_BUFFER = 0
const RESTORE_WINDOW_MS = 2500
const GEAR_KINDS = new Set(['magic', 'rare', 'set', 'unique', 'jewel', 'base', 'normal'])
const FUTURE_UPGRADE = 'Better'
const STASHED_KINDS = new Set<Appraisal['kind']>(['rune', 'gem', 'jewel', 'unique', 'set', 'rare', 'base'])

const nameOf = (item: ItemData) => onlineItemDataToUiInventoryItem(item).name || item.code.trim()
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

interface PendingCursorRestore {
  readonly itemId: number
  readonly x: number
  readonly y: number
  readonly selfId: number
  readonly untilMs: number
}

export class InventoryCare {
  private _config: InventoryCareConfig | null = null
  readonly discarded = new Set<number>()
  private job: Promise<unknown> | null = null
  private generation = 0
  private pendingRestore: PendingCursorRestore | null = null
  private readonly appraisals = new WeakMap<ItemData, { readonly context: AppraisalContext; readonly appraisal: Appraisal }>()
  private visited: 'vendor' | 'stash' | null = null

  constructor(private readonly host: InventoryCareHost) {}

  get config(): InventoryCareConfig | null {
    return this._config
  }

  set config(next: InventoryCareConfig | null) {
    const prev = this._config
    this._config = next
    if (
      next === null ||
      (prev !== null &&
        ((prev.makeRoom && !next.makeRoom) ||
          (prev.sellJunk && !next.sellJunk) ||
          (prev.stashValuables && !next.stashValuables)))
    ) {
      this.cancel()
    }
  }

  get busy(): boolean {
    return this.job !== null
  }

  cancel(): void {
    this.generation += 1
  }

  reset(): void {
    this.cancel()
    this.visited = null
    this.discarded.clear()
    this.pendingRestore = null
  }

  private hasCursorItem(): boolean {
    return this.host.world.containers.cursor !== null || this.host.hudManager.inventory?.cursorItem != null
  }

  private restoreIfHolding(itemId: number, x: number, y: number): boolean {
    if (this.host.world.containers.cursor?.id !== itemId) return false
    this.host.hudModel?.placeCursorItem(itemId, x, y, INVENTORY_BUFFER)
    if (this.pendingRestore?.itemId === itemId) this.pendingRestore = null
    return true
  }

  private armPendingRestore(itemId: number, x: number, y: number, selfId: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    this.pendingRestore = { itemId, x, y, selfId, untilMs: performance.now() + RESTORE_WINDOW_MS }
  }

  private flushPendingRestore(): boolean {
    const pending = this.pendingRestore
    if (pending === null) return false
    const { world } = this.host
    if (world.isDead || world.selfId !== pending.selfId || performance.now() > pending.untilMs) {
      this.pendingRestore = null
      return false
    }
    if (world.containers.cursor?.id === pending.itemId) {
      this.restoreIfHolding(pending.itemId, pending.x, pending.y)
      return true
    }
    return false
  }

  appraise(item: ItemData): Appraisal {
    const context = appraisalContextOf(this.host.world)
    const hit = this.appraisals.get(item)
    if (hit?.context === context) return hit.appraisal
    const appraisal = appraiseItem(item, context)
    this.appraisals.set(item, { context, appraisal })
    return appraisal
  }

  roomFor(item: ItemData): RoomPlan | null {
    const judged: JudgedItem[] = [...this.host.world.containers.inventory.values()].map((owned) => ({ ...owned, appraisal: this.appraise(owned) }))
    const plan = planRoom(judged, item.invWidth, item.invHeight, this.appraise(item), true)
    return plan?.kind === 'fits' || this.config?.makeRoom === true ? plan : null
  }

  makeRoom(plan: RoomPlan, incoming: ItemData): void {
    if (plan.kind === 'fits' || this.config?.makeRoom !== true || this.host.world.isDead || this.hasCursorItem()) return
    const gen = this.generation
    const { areaId, selfId } = this.host.world
    const canContinue = (): boolean =>
      this.generation === gen &&
      this.config?.makeRoom === true &&
      !this.host.world.isDead &&
      this.host.world.areaId === areaId &&
      this.host.world.selfId === selfId
    this.run(async () => {
      if (plan.kind === 'move') return this.moveItem(plan.itemId, plan.x, plan.y, canContinue, selfId)
      const dropped: string[] = []
      for (const itemId of plan.itemIds) {
        if (!canContinue() || this.hasCursorItem()) break
        const item = this.host.world.containers.inventory.get(itemId)
        if (item === undefined || !(await this.dropItem(itemId, canContinue, selfId))) break
        this.discarded.add(itemId)
        dropped.push(nameOf(item))
      }
      if (dropped.length > 0) this.toast(`Made room for ${nameOf(incoming)}`, `Dropped ${dropped.join(', ')}`, 'tan')
    })
  }

  tick(): void {
    if (this.flushPendingRestore()) return
    if (this.host.world.isDead) {
      if (this.busy) this.cancel()
      this.visited = null
      return
    }
    const panel = this.host.hudManager.leftPanel
    const visit = panel === 'vendor' || panel === 'stash' ? panel : null
    if (visit === null) this.visited = null
    if (visit === null || visit === this.visited || this.busy || this.config === null || this.hasCursorItem()) return
    this.visited = visit
    if (visit === 'vendor' && this.config.sellJunk) this.run(() => this.sellJunk())
    if (visit === 'stash' && this.config.stashValuables) this.run(() => this.stashValuables())
  }

  private run(task: () => Promise<unknown>): void {
    if (this.job !== null) return
    this.job = task()
      .catch(() => undefined)
      .finally(() => {
        this.job = null
      })
  }

  private inventoryWhere(test: (appraisal: Appraisal) => boolean): ItemData[] {
    return [...this.host.world.containers.inventory.values()].filter((item) => test(this.appraise(item)))
  }

  private async sellJunk(): Promise<void> {
    const { world, hudModel, hudManager } = this.host
    if (hudModel === null) return
    const gen = this.generation
    const { areaId, selfId } = world
    const canContinue = (): boolean =>
      this.generation === gen &&
      this.config?.sellJunk === true &&
      hudManager.leftPanel === 'vendor' &&
      !world.isDead &&
      !this.hasCursorItem() &&
      world.areaId === areaId &&
      world.selfId === selfId
    const goldBefore = world.self.gold
    let sold = 0
    for (const item of [...this.junk, ...this.clutter]) {
      if (!canContinue() || !hudModel.vendorSell(item.id) || !(await waitFor(() => !world.containers.inventory.has(item.id), undefined, () => !canContinue()))) break
      sold++
    }
    if (sold > 0) this.toast(`Sold ${plural(sold, 'junk item')}`, `+${Math.max(0, world.self.gold - goldBefore).toLocaleString('en-US')} gold`, 'gold')
  }

  get stashable(): ItemData[] {
    return this.inventoryWhere((appraisal) => !appraisal.locked && appraisal.upgradeSlot === undefined && STASHED_KINDS.has(appraisal.kind) && TIER_RANK[appraisal.tier] >= TIER_RANK.good)
  }

  get clutter(): ItemData[] {
    return this.inventoryWhere((appraisal) => !appraisal.locked && appraisal.tier === 'keep' && GEAR_KINDS.has(appraisal.kind) && !appraisal.reason.startsWith(FUTURE_UPGRADE)).filter((item) => item.identified)
  }

  get upgrades(): ItemData[] {
    return this.inventoryWhere((appraisal) => !appraisal.locked && appraisal.upgradeSlot !== undefined).filter((item) => item.identified)
  }

  private async freeOffhand(item: ItemData, canContinue: () => boolean): Promise<boolean> {
    const { world, hudModel } = this.host
    const shield = [...world.containers.equipment.values()].find((equipped) => slotOf(equipped) === 'weapon2')
    if (!isTwoHanded(item) || shield === undefined) return true
    if (!canContinue() || this.hasCursorItem()) return false
    const spot = freeSpots([...world.containers.inventory.values()], shield.invWidth, shield.invHeight)[0]
    if (hudModel === null || spot === undefined) return false
    hudModel.unequipItem('weapon2')
    const picked = await waitFor(() => world.containers.cursor?.id === shield.id, undefined, () => !canContinue())
    if (!picked || !canContinue()) {
      if (world.containers.cursor?.id === shield.id) hudModel.equipItem(shield.id, 'weapon2')
      return false
    }
    hudModel.placeCursorItem(shield.id, spot.x, spot.y, INVENTORY_BUFFER)
    const placed = await waitFor(() => world.containers.cursor === null, undefined, () => !canContinue())
    if (!placed && world.containers.cursor?.id === shield.id) {
      hudModel.equipItem(shield.id, 'weapon2')
    }
    return placed
  }

  async wearUpgrades(): Promise<number> {
    const { world, hudModel } = this.host
    if (hudModel === null || world.isDead || this.hasCursorItem()) return 0
    const gen = this.generation
    const { areaId, selfId } = world
    const canContinue = (): boolean =>
      this.generation === gen && !world.isDead && world.areaId === areaId && world.selfId === selfId
    let worn = 0
    for (const item of this.upgrades) {
      const slot = this.appraise(item).upgradeSlot
      if (!canContinue() || this.hasCursorItem() || slot === undefined || !(await this.freeOffhand(item, canContinue))) break
      const orig = world.containers.inventory.get(item.id)
      if (!orig) break
      const origX = orig.gridX
      const origY = orig.gridY
      const current = [...world.containers.equipment.values()].find((equipped) => slotOf(equipped) === slot)
      hudModel.pickupItemToCursor(item.id)
      const picked = await waitFor(() => world.containers.cursor?.id === item.id, undefined, () => !canContinue())
      if (!picked || !canContinue()) {
        if (!this.restoreIfHolding(item.id, origX, origY)) this.armPendingRestore(item.id, origX, origY, selfId)
        break
      }
      if (current) hudModel.swapEquipItem(item.id, slot)
      else hudModel.equipItem(item.id, slot)
      if (!(await waitFor(() => world.containers.cursor?.id !== item.id, undefined, () => !canContinue()))) {
        this.restoreIfHolding(item.id, origX, origY)
        break
      }
      const old = world.containers.cursor
      const spot = old && freeSpots(world.containers.inventory.values(), old.invWidth, old.invHeight)[0]
      if (old && spot) hudModel.placeCursorItem(old.id, spot.x, spot.y, INVENTORY_BUFFER)
      else if (old && canContinue()) hudModel.dropItem(old.id)
      if (!(await waitFor(() => world.containers.cursor === null))) break
      worn++
    }
    if (worn > 0) this.toast(`Equipped ${plural(worn, 'upgrade')}`, '', 'green')
    return worn
  }

  get junk(): ItemData[] {
    return this.inventoryWhere((appraisal) => appraisal.tier === 'junk' && !appraisal.locked)
  }

  private async stashValuables(): Promise<void> {
    const { world, hudModel, hudManager } = this.host
    if (hudModel === null || this.hasCursorItem()) return
    const gen = this.generation
    const { areaId, selfId } = world
    const valuables = this.stashable
    const moved = await depositItemsToStash(
      hudModel,
      valuables,
      () =>
        this.generation === gen &&
        this.config?.stashValuables === true &&
        hudManager.leftPanel === 'stash' &&
        world.areaId === areaId &&
        world.selfId === selfId,
      {
        onInFlightPickupAbort: (item) => this.armPendingRestore(item.id, item.gridX, item.gridY, selfId),
      },
    )
    if (moved > 0) this.toast(`Stashed ${plural(moved, 'valuable')}`, valuables.slice(0, moved).map(nameOf).join(', '), 'green')
  }

  private async moveItem(itemId: number, x: number, y: number, canContinue: () => boolean, selfId: number): Promise<boolean> {
    const { world, hudModel } = this.host
    if (hudModel === null || !canContinue() || this.hasCursorItem()) return false
    const orig = world.containers.inventory.get(itemId)
    if (!orig) return false
    const origX = orig.gridX
    const origY = orig.gridY
    hudModel.pickupItemToCursor(itemId)
    const picked = await waitFor(() => world.containers.cursor?.id === itemId, undefined, () => !canContinue())
    if (!picked || !canContinue()) {
      if (!this.restoreIfHolding(itemId, origX, origY)) this.armPendingRestore(itemId, origX, origY, selfId)
      return false
    }
    hudModel.placeCursorItem(itemId, x, y, INVENTORY_BUFFER)
    const placed = await waitFor(
      () => {
        const stored = world.containers.inventory.get(itemId)
        return stored?.gridX === x && stored?.gridY === y && world.containers.cursor === null
      },
      undefined,
      () => !canContinue(),
    )
    if (!placed) this.restoreIfHolding(itemId, origX, origY)
    return placed
  }

  private async dropItem(itemId: number, canContinue: () => boolean, selfId: number): Promise<boolean> {
    const { world, hudModel } = this.host
    if (hudModel === null || !canContinue() || this.hasCursorItem()) return false
    const orig = world.containers.inventory.get(itemId)
    if (!orig) return false
    const origX = orig.gridX
    const origY = orig.gridY
    hudModel.pickupItemToCursor(itemId)
    const picked = await waitFor(() => world.containers.cursor?.id === itemId, undefined, () => !canContinue())
    if (!picked || !canContinue()) {
      if (!this.restoreIfHolding(itemId, origX, origY)) this.armPendingRestore(itemId, origX, origY, selfId)
      return false
    }
    hudModel.dropItem(itemId)
    const dropped = await waitFor(
      () => world.containers.cursor === null && !world.containers.inventory.has(itemId),
      undefined,
      () => !canContinue(),
    )
    if (!dropped) this.restoreIfHolding(itemId, origX, origY)
    return dropped
  }

  private toast(title: string, detail: string, color: 'tan' | 'gold' | 'green'): void {
    this.host.hudManager.toasts.push({ title, detail, color }, performance.now())
  }
}
