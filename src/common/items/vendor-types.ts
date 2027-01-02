/**
 * Shared vendor tab and grid layout identifiers used by client UI panels.
 */

export type VendorTabKey = 'armor' | 'weapons1' | 'weapons2' | 'misc'
export type VendorTabId = VendorTabKey

export const VENDOR_TAB_KEYS: readonly VendorTabKey[] = [
  'armor',
  'weapons1',
  'weapons2',
  'misc',
] as const

export const VENDOR_GRID_WIDTH = 10
export const VENDOR_GRID_HEIGHT = 10
