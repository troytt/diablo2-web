/**
 * ServerEvent State Machine Dispatcher & Outgoing Command Applier (`src/client/world/world-event-applier.ts`).
 *
 * Thin compatibility facade re-exporting all public entry points from `./events/index.ts`.
 */

export {
  applyUnitModeImmediateImpl,
  applyWorldEventImpl,
  clearRevivedCorpseMarks113c,
  executeCharsiImbueImpl,
  extractD2sCharacterFlagsWord0x6FB5C530,
  isPetHostileToLocal0x6FAD1B10,
  noteOutgoingCommandImpl,
  recalcUnitEquipment0x6FB32FE0,
} from './events/index.ts'
