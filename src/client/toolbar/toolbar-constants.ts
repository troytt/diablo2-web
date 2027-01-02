/**
 * Shared toolbar constants and inline SVG icon markup.
 */

import type { BugReportCategory } from './toolbar-context.ts'

export const BUG_REPORT_CATEGORIES: readonly BugReportCategory[] = [
  'gameplay',
  'render',
  'network',
  'audio',
  'ui',
  'other',
] as const

export const TOOLBAR_QQ_GROUP = '754468203'

export const TOOLBAR_QQ_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M2.5 4.5A2 2 0 0 1 4.5 2.5h7A2 2 0 0 1 13.5 4.5v5A2 2 0 0 1 11.5 11.5H6.5l-3 2.5V4.5Z"/><path d="M5.5 6.5h5M5.5 9h3"/></svg>'

export const TOOLBAR_PLUGINS_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="currentColor" focusable="false" aria-hidden="true"><path d="M4 5h1.5v-.5a1.5 1.5 0 0 1 3 0V5H10a1 1 0 0 1 1 1v1.5h.5a1.5 1.5 0 0 1 0 3H11V12a1 1 0 0 1-1 1H8.5v-.4a1.5 1.5 0 0 0-3 0V13H4a1 1 0 0 1-1-1v-1.5h.4a1.5 1.5 0 0 0 0-3H3V6a1 1 0 0 1 1-1Z"/></svg>'

export const TOOLBAR_REFRESH_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 0 1-9.39 3.89L2.5 10.5"/><path d="M2.5 13.5v-3h3"/><path d="M2.5 8a5.5 5.5 0 0 1 9.39-3.89L13.5 5.5"/><path d="M13.5 2.5v3h-3"/></svg>'

export const TOOLBAR_LANG_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2a9.5 9.5 0 0 1 2.6 6A9.5 9.5 0 0 1 8 14a9.5 9.5 0 0 1-2.6-6A9.5 9.5 0 0 1 8 2Z"/></svg>'

export const TOOLBAR_CONFIG_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/></svg>'

export const TOOLBAR_BUG_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><rect x="5" y="5" width="6" height="7.5" rx="3"/><path d="M6.2 5V3.8a1.8 1.8 0 0 1 3.6 0V5M2.5 6.5L5 7.2M13.5 6.5L11 7.2M2 9.2h3M11 9.2h3M2.5 12l2.5-.8M13.5 12L11 11.2"/></svg>'

export const TOOLBAR_FULLSCREEN_ENTER_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" focusable="false" aria-hidden="true"><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4"/></svg>'

export const TOOLBAR_FULLSCREEN_EXIT_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" focusable="false" aria-hidden="true"><path d="M6 2v4H2M14 6h-4V2M10 14v-4h4M2 10h4v4"/></svg>'

export const TOOLBAR_CACHE_CLEAR_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M3 4h10M6 4V2.5h4V4M4.5 4l.6 9.5h5.8L11.5 4"/></svg>'

export const TOOLBAR_VOLUME_ON_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M2.5 6.2h2.6L8.5 3.5v9l-3.4-2.7H2.5v-3.6Z"/><path d="M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4"/></svg>'

export const TOOLBAR_VOLUME_MUTE_ICON_SVG =
  '<svg class="d2-toolbar__icon-svg" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" focusable="false" aria-hidden="true"><path d="M2.5 6.2h2.6L8.5 3.5v9l-3.4-2.7H2.5v-3.6Z"/><path d="M11 6l3 4M14 6l-3 4"/></svg>'
