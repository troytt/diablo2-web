/**
 * HUD Command Actions (`src/client/ui-model/hud-command-actions.ts`).
 *
 * Implements `HudCommandSink` and NPC, inventory, belt, waypoint, quest, party, and artisan
 * command dispatchers operating on `HudModel` context.
 *
 * Zero imports from `src/netproto/{bncs,mcp,d2gs,crypto}/**` — consumes only `src/netproto/index.ts`.
 */

export type { HudCommandSink } from '../ui/hud-manager.ts'
export type { PendingSkillBatch } from './hud-model-context.ts'

export * from './actions/actions-shared.ts'
export * from './actions/actions-inventory-belt.ts'
export * from './actions/actions-trade-party.ts'
export * from './actions/actions-artisan.ts'
export * from './actions/actions-npc-vendor.ts'
