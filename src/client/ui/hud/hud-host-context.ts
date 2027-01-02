/**
 * Pure type-only host context extending `HudContext` for extracted `HudManager`
 * helpers (`hud-init.ts`, `hud-panel-coordinator.ts`, `hud-upgrade-verdict.ts`).
 *
 * Leaf module: never imports `../hud-manager.ts` and emits zero runtime code.
 */

import type { BuildProfile, UpgradeVerdict } from '../../../common/items/item-comparison.ts'
import type { CharacterClassCode } from '../../../common/units/classes.ts'
import type { ItemData } from '../../../netproto/index.ts'
import type { GameLang, TblLang } from '../../i18n/lang.ts'
import type { ViewportResolution } from '../../settings/client-settings.ts'
import type { ViewportProfile } from '../../view/viewport-profile.ts'
import type { EndgameQuestHudState113c } from '../../world/quest-log-state.ts'
import type { ItemInfoConfig } from '../ground-item-info.ts'
import type { HudContext, HudCommandSink, LeftPanelType } from '../hud-context.ts'
import type { UiInventoryItem } from '../inventory.ts'
import type { ItemBadge } from '../item-badges.ts'

export interface GroundLabelBadgeCacheEntry {
  markersKey: string
  upgradeHints: boolean
  labelDetails: boolean
  badges: readonly ItemBadge[]
}

export interface HudHostContext extends HudContext {
  /** @internal */
  _leftPanel: LeftPanelType
  /** @internal */
  _rightPanel: 'none' | 'inv' | 'skill'
  /** @internal */
  _commandSink: HudCommandSink | null
  /** @internal */
  _lang: TblLang
  /** @internal */
  inputFocused: boolean
  automapOpen: boolean
  isMultiplayerGame113c: boolean
  portraitUiOpen113c: boolean
  itemInfo: ItemInfoConfig | null
  upgradeHints: boolean
  resolveGroundItem: ((unitId: number) => ItemData | undefined) | null
  resolveBuild: (() => BuildProfile) | null
  /** @internal */
  readonly groundUiItems: WeakMap<ItemData, UiInventoryItem>
  /** @internal */
  upgradeVerdicts: Map<UiInventoryItem, UpgradeVerdict | null>
  /** @internal */
  upgradeMarkersKey: string
  /** @internal */
  readonly groundLabelBadgeCache: WeakMap<ItemData, GroundLabelBadgeCacheEntry>
  questLogClosedAtMs: number
  uiReopenGuardUntilMs: number
  onDismissHirelingPopup: (() => void) | null
  endgameQuestState113c: EndgameQuestHudState113c

  /** @internal */
  bindEvents(): void
  /** @internal */
  applyUiPolicyCloses113c(close: readonly number[], closeLeft: boolean): void
  /** @internal */
  groundUiItem(data: ItemData): UiInventoryItem
  setCharacterClass(classCode: CharacterClassCode): void
  setLang(lang: GameLang | TblLang): void
  hideQuestAlert113c(): void
  releaseReplacedServerPanel113c(incoming: Exclude<LeftPanelType, 'none'>): void
  setRightPanelRaw(kind: 'inv' | 'skill'): void
  isSelfDeadUiLocked113c(): boolean
  resetVitalSmoothers(): void
  syncBeltHotkeyLabels(): void
  setViewportProfile(profileOrId: ViewportProfile | ViewportResolution): ViewportProfile
  logicalToClient(logicalX: number, logicalY: number): { x: number; y: number }
  setInputFocused(focused: boolean): void
  upgradeVerdictFor(item: UiInventoryItem): UpgradeVerdict | null
}
