/**
 * HUD World Synchronization (`src/client/ui-model/hud-world-sync.ts`).
 *
 * Synchronizes `ClientWorld` state into `HudManager` (`syncFromWorldImpl`, `syncNpcInteractionImpl`,
 * `refreshHoveredItemsImpl`, `decoratePlayerItemPricesImpl`, fast-path monster & vitals updates,
 * auto-party handling, and quest flag application).
 *
 * Zero imports from `src/netproto/{bncs,mcp,d2gs,crypto}/**` — consumes only `src/netproto/index.ts`.
 */

import type { HudManager } from '../ui/hud-manager.ts'
import type { HudModelContext } from './hud-model-context.ts'
import { syncCharacterSheet } from './sync/sync-character-sheet-a.ts'
import {
  evaluateAndSyncPrimaryContainers,
  syncBeltAndCursorContainers,
  syncStashAndCubeContainers,
} from './sync/sync-containers.ts'
import { syncInitAndVitals } from './sync/sync-fast-path.ts'
import { syncDeathMercPetsAndParty } from './sync/sync-party-minions.ts'
import { syncPendingCursorAssign, syncSkillsAndHotkeys } from './sync/sync-skills-and-cursor.ts'
import { syncSocialTradeAndWorld } from './sync/sync-social-trade-world.ts'

export { flushDeferredCombatStatsForAttrs, NPC_STATE_CLOSED } from './sync/sync-shared.ts'
export {
  applyQuestEventToPlayerQuestsImpl,
  handleAutoPartyEventImpl,
  isFastPathMercOrPetEventImpl,
  isFastPathMonsterEventImpl,
  isFastPathVitalsEventImpl,
  syncMercAndPetsFromWorldImpl,
  syncVitalsFromWorldImpl,
} from './sync/sync-fast-path.ts'
export {
  CHAINED_AUTO_NPC_SPEECH_113C,
  decoratePlayerItemPricesImpl,
  resolveChainedNpcSpeechId113c,
  resolveNpcScreenPositionImpl,
  STANDALONE_SPEECH_CLOSE_ACK_IDS_113C,
  syncNpcInteractionImpl,
} from './sync/sync-npc-interaction.ts'
export { refreshHoveredItemsImpl, syncHoveredMonsterTargetImpl } from './sync/sync-hover-target.ts'

export function syncFromWorldImpl(model: HudModelContext, hud: HudManager): void {
  syncInitAndVitals(model, hud)
  const self = model.world.self
  const stats = self.stats
  const containers = evaluateAndSyncPrimaryContainers(model, hud, self)
  const attrs = hud.charSheet.attrs
  const dirtyCombat = syncCharacterSheet(model, hud, self, stats, attrs, containers.containersDirty)
  if (dirtyCombat !== null) {
    syncSkillsAndHotkeys(model, hud, self, stats, attrs, containers.containersDirty, dirtyCombat)
  }
  syncStashAndCubeContainers(model, hud, containers.containersDirty)
  syncPendingCursorAssign(model, hud)
  syncBeltAndCursorContainers(model, hud, containers)
  const partyCount = syncDeathMercPetsAndParty(
    model,
    hud,
    containers.containersDirty,
    containers.containersRev,
  )
  syncSocialTradeAndWorld(model, hud, self, containers, partyCount)

  // 7. Target monster plaque
  model.syncHoveredMonsterTarget()

  // 8. NPC menu / store / stash panels and S2C 0x2A replies.
  model.syncNpcInteraction(hud)

  // 9. Refresh hovered items AFTER syncNpcInteraction so vendor-decorated player prices
  // (`sellCost`, `sellPrice`, `repairCost`) and vendor shop items (`buyCost`) are preserved.
  model.refreshHoveredItems(hud)

  hud.syncPublishedState()
}
