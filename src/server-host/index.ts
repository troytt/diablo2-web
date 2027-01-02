/**
 * Public Barrel Exports of `src/server-host/index.ts`.
 *
 * Pure `d2kern-113c` host/transport boundary: D2GS ByteStream kernel bridge, local adapter,
 * play recorder/replay, Pandemonium/World Event re-export, thinned area bootstrap, Single-Player
 * `LocalLobbyProvider` / loopback session factory, and direct `.d2s` codec re-exports from
 * `src/netproto/index.ts`. Pure 1.13c kernel lives in `src/server/**` (zero retired legacy server imports).
 */

export * from './d2gs-kernel-bridge-113c.ts'
export type { DrlgBundleData113c } from './d2gs-kernel-bridge-113c.ts'
export * from './realm-join-113c.ts'
export * from './realm/index.ts'
export * from './local-kernel-d2gs-adapter-113c.ts'
export * from './play-recorder-113c.ts'
export * from './play-recording-replay-113c.ts'
export * from './pandemonium-world-event-113c.ts'
export * from './room-controls/index.ts'
export * from './loopback-adapter.ts'
export {
  createLocalKernelAdapter113c,
  createLocalKernelAdapterInThread113c,
  createLocalKernelSession113c,
  createLocalLoopbackSession,
} from './loopback-adapter-impl.ts'
export {
  WorkerKernelD2gsAdapter113c,
  type MainToWorkerKernelMessage113c,
  type SerializedAreaLevelGeometry113c,
  type WorkerGlobalScopeLike,
  type WorkerKernelBridgeSummary113c,
  type WorkerKernelD2gsAdapterOptions113c,
  type WorkerToMainKernelMessage113c,
} from './worker-kernel-adapter-113c.ts'

// Deterministic seed-loop clock registration hook (`D2Common:0x6FD86760`); live wall-clock
// providers must be constructed in outer host entrypoints rather than deterministic layers.
export {
  registerSeedLoopClockProvider113c,
  type SeedLoopClockProvider113c,
  type SeedLoopClockSample113c,
} from '../server/common/drlg/drlg-grid.ts'

// Explicit named re-exports from ./area-bootstrap.ts (`TOWN_AREA_IDS_113C` is already exported
// with the identical set by ./d2gs-kernel-bridge-113c.ts).
export {
  LANDING_SEARCH_RADIUS,
  buildAreaBootstrap,
  createActSpawnLocator,
  createAreaBootstrapResolver,
  findStandableNear,
  isLevelSubTileWalkable,
  isStandableSubTile,
  resolvePresetObject113c,
  resolvePresetPortalDestArea113c,
  type AreaLevelGeometry,
  type AreaLevelPresetUnit,
  type AreaLevelRequest,
  type AreaLevelSource,
  type AreaLevelWarp,
} from './area-bootstrap.ts'

// Direct `.d2s` v96 codec re-exports from `src/netproto/index.ts`.
export {
  D2S_ATTR_BITS,
  D2S_CHECKSUM_OFFSET,
  D2S_HEADER_SIZE_113C,
  D2S_MAGIC,
  D2S_VERSION,
  computeD2sChecksum,
  createDefaultNpcIntroData,
  createDefaultQuestData,
  createDefaultWaypointData,
  d2sChecksum,
  decodeGfStatSection,
  encodeGfStatSection,
  extractCharSummaryFromD2s,
  getDefault113cItemDataTables as getServerItemDataTables,
  isD2sNewCharacterHeader113c,
  readD2s,
  readD2sNewCharacterHeader113c,
  readD2sSave,
  readD2sSave113c,
  readItemListSection,
  tryReadD2sSave113c,
  verifyD2sChecksum,
  writeD2s,
  writeD2sChecksum,
  writeD2sSave,
  writeD2sSave113c,
  writeItemListSection,
  type D2sAttributes,
  type D2sAttributesInput,
  type D2sCharacterData,
  type D2sCharacterSave,
  type D2sDecodedAttributes,
  type D2sDecodedCharacterSave,
  type D2sDecodedMercData,
  type D2sItemInput,
  type D2sMercData,
  type D2sMercenaryHeader,
  type D2sNewCharacterHeader113c,
  type D2sReadErrorCode113c,
  type D2sSavedItem,
  type TryReadD2sSaveResult113c,
} from '../netproto/index.ts'

export {
  hydrateCanonicalDropData,
  isCanonicalDropDataHydrated,
  type CanonicalDropDataPayload,
} from '../common/data/canonical-drop-data.ts'

export {
  hydrateMonstats113cData,
  isMonstats113cDataHydrated,
  type MonStats113cDataPayload,
} from '../common/units/monstats-113c-data.ts'
