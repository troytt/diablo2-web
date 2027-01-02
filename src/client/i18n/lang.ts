/**
 * Centralized language detection & runtime state (`CHI` / `'zh'` vs `ENG` / `'en'`)
 * for Diablo II v1.13c web port (Issue #503).
 */

import {
  isCanonicalTblLangHydrated,
  resolveTblKey,
} from '../../common/data/canonical-tbl-strings.ts'
import {
  D2LANG_NOT_XLATED_SUFFIX,
  lookupTbl113c,
  setDefaultTblLang,
  setDefaultTblLangProvider,
  toGameLang,
  toTblLang,
  type GameLang,
  type TblLang,
} from '../../common/formats/tbl.ts'

export { D2LANG_NOT_XLATED_SUFFIX, lookupTbl113c, toGameLang, toTblLang, type GameLang, type TblLang }

export function lookupTbl(key: string, lang: TblLang = getTblLang()): string | undefined {
  return resolveTblKey(key, lang)
}

/**
 * Packed tbl string for `key`; throws when the key is not in the packed canonical dictionary,
 * or returns `"<key> -not xlated call ken w"` (`D2Lang.dll` `#10010` `0x6FC0A7B0` / `0x6FC09FB0`)
 * when `options.fallback113c` is enabled.
 */
export function requireTbl(
  key: string,
  lang: TblLang,
  options?: { readonly fallback113c?: boolean },
): string {
  if (key === '') return ''
  const v = resolveTblKey(key, lang)
  if (v === undefined) {
    if (!isCanonicalTblLangHydrated(lang)) {
      const other: TblLang = lang === 'ENG' ? 'CHI' : 'ENG'
      if (isCanonicalTblLangHydrated(other)) {
        const otherVal = resolveTblKey(key, other)
        if (otherVal !== undefined) return otherVal
      }
      return options?.fallback113c ? `${key}${D2LANG_NOT_XLATED_SUFFIX}` : ''
    }
    if (options?.fallback113c) return `${key}${D2LANG_NOT_XLATED_SUFFIX}`
    throw new Error(`tbl key "${key}" is not packed (src/baker/packers/pack-canonical-tbl.ts)`)
  }
  return v
}

let overrideLang: GameLang | null = null
const listeners = new Set<(lang: TblLang) => void>()
const gameLangListeners = new Set<(lang: GameLang) => void>()

setDefaultTblLangProvider(
  () => getTblLang(),
  (tbl) => {
    overrideLang = tbl === 'ENG' ? 'en' : 'zh'
  },
)

/**
 * Default language for entry pages without an explicit language suffix (`acts.html`, `arena.html`,
 * `index.html`) or unrecognized paths, preserving backward compatibility with Chinese (`CHI` / `'zh'`)
 * per Issue #503 & Issue #712.
 */
export const DEFAULT_GAME_LANG: GameLang = 'zh'
export const DEFAULT_TBL_LANG: TblLang = 'CHI'

/** Canonical HTML entry pages that resolve to English (`ENG` / `'en'`). */
export const ENGLISH_ENTRY_PAGES = [
  'acts-en.html',
  'arena-en.html',
  'bnet.html',
  'play-en.html',
] as const

/**
 * Canonical HTML entry pages that resolve to Chinese (`CHI` / `'zh'`), including
 * backward-compatible unsuffixed pages (`acts.html`, `arena.html`, `index.html`).
 */
export const CHINESE_ENTRY_PAGES = [
  'acts-zh.html',
  'arena-zh.html',
  'acts.html',
  'arena.html',
  'index.html',
] as const

/**
 * Resolve `GameLang` from a URL pathname if it matches a known HTML entry page:
 * - `acts-en.html`, `arena-en.html`, `bnet.html`, `play-en.html` -> `'en'` (`ENG`)
 * - `acts-zh.html`, `arena-zh.html`, `acts.html`, `arena.html`, `index.html` -> `'zh'` (`CHI`)
 * - Any other pathname -> `null` (caller falls back to query param / localStorage / `<html lang>` / `DEFAULT_GAME_LANG`)
 */
export function resolveLangFromPathname(pathname: string): GameLang | null {
  const path = (pathname || '').toLowerCase()
  for (const page of ENGLISH_ENTRY_PAGES) {
    if (path === page || path.endsWith(`/${page}`)) {
      return 'en'
    }
  }
  for (const page of CHINESE_ENTRY_PAGES) {
    if (page === 'index.html') {
      if (path === 'index.html' || path === '/index.html') {
        return 'zh'
      }
      continue
    }
    if (path === page || path.endsWith(`/${page}`)) {
      return 'zh'
    }
  }
  return null
}

/**
 * Detect `TblLang` (`'CHI'` | `'ENG'`) from a URL string using deterministic precedence:
 * 1. Explicit `?lang=` query parameter (`en`/`eng`/`english` -> `'ENG'`; `zh`/`chi`/`zh-cn`/`cn`/`chinese` -> `'CHI'`).
 * 2. Known HTML entry-page filename via `resolveLangFromPathname` (`acts-en.html` -> `'ENG'`, `acts-zh.html` / `acts.html` -> `'CHI'`).
 * 3. Backward-compatible default `DEFAULT_TBL_LANG` (`'CHI'`) when an explicit URL string is provided without a recognized language suffix.
 * 4. Runtime `detectInitialLang()` when called with no URL argument.
 */
export function detectLangFromUrl(urlStr?: string): TblLang {
  if (typeof urlStr === 'string' && urlStr.trim() !== '') {
    const u = new URL(urlStr, 'http://localhost')
    const q = u.searchParams.get('lang')?.trim().toLowerCase()
    if (q === 'en' || q === 'eng' || q === 'english') return 'ENG'
    if (q === 'zh' || q === 'chi' || q === 'zh-cn' || q === 'cn' || q === 'chinese') return 'CHI'
    const fromPath = resolveLangFromPathname(u.pathname)
    if (fromPath !== null) {
      return fromPath === 'en' ? 'ENG' : 'CHI'
    }
    return DEFAULT_TBL_LANG
  }
  return detectInitialLang() === 'en' ? 'ENG' : 'CHI'
}

export interface DetectLangOptions {
  readonly preferStoredSetting?: boolean | undefined
}

export function detectInitialLang(options?: DetectLangOptions): GameLang {
  if (typeof window !== 'undefined' && window.location) {
    const params = new URLSearchParams(window.location.search || '')
    const q = params.get('lang')?.trim().toLowerCase()
    if (q === 'en' || q === 'eng' || q === 'english') return 'en'
    if (q === 'zh' || q === 'chi' || q === 'zh-cn' || q === 'cn' || q === 'chinese') return 'zh'

    const path = (window.location.pathname || '').toLowerCase()
    const fromPath = resolveLangFromPathname(path)
    if (fromPath !== null) {
      return fromPath
    }
    if (
      options?.preferStoredSetting === true ||
      path === 'play.html' ||
      path.endsWith('/play.html') ||
      path === 'drops.html' ||
      path.endsWith('/drops.html') ||
      path === 'stats.html' ||
      path.endsWith('/stats.html') ||
      path.endsWith('/index.html')
    ) {
      try {
        const raw = window.localStorage?.getItem('d2web.settings.v1')
        if (raw) {
          const parsed = JSON.parse(raw) as { lang?: unknown }
          if (parsed && (parsed.lang === 'en' || parsed.lang === 'zh')) {
            return parsed.lang
          }
        }
      } catch {
        // Ignore storage access errors in sandboxed contexts
      }
    }
  } else if (options?.preferStoredSetting === true && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      const ls = (globalThis as { localStorage?: { getItem?: (k: string) => string | null } }).localStorage
      const raw = ls?.getItem?.('d2web.settings.v1')
      if (raw) {
        const parsed = JSON.parse(raw) as { lang?: unknown }
        if (parsed && (parsed.lang === 'en' || parsed.lang === 'zh')) {
          return parsed.lang
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }
  if (typeof document !== 'undefined' && document.documentElement?.lang) {
    const docLang = document.documentElement.lang.trim().toLowerCase()
    if (docLang.startsWith('en')) return 'en'
    if (docLang.startsWith('zh')) return 'zh'
  }
  return DEFAULT_GAME_LANG
}

export function getGameLang(): GameLang {
  return overrideLang ?? detectInitialLang()
}

export function getLang(): GameLang {
  return getGameLang()
}

export function getCurrentLang(): GameLang {
  return getGameLang()
}

export function getTblLang(): TblLang {
  return getGameLang() === 'en' ? 'ENG' : 'CHI'
}

export function isEn(): boolean {
  return getGameLang() === 'en'
}

export function isEnglish(): boolean {
  return getGameLang() === 'en'
}

export function hasExplicitLangContext(): boolean {
  return overrideLang !== null || typeof window !== 'undefined' || typeof document !== 'undefined'
}

function notifyListeners(): void {
  const gameLang = getGameLang()
  const tbl = gameLang === 'en' ? 'ENG' : 'CHI'
  setDefaultTblLang(tbl)
  const errors: unknown[] = []
  for (const fn of [...listeners]) {
    try {
      fn(tbl)
    } catch (err) {
      errors.push(err)
    }
  }
  for (const fn of [...gameLangListeners]) {
    try {
      fn(gameLang)
    } catch (err) {
      errors.push(err)
    }
  }
  if (errors.length === 1) {
    throw errors[0]
  }
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      `${errors.length} language change listeners failed during notifyListeners`,
    )
  }
}

export function setGameLang(lang: GameLang | TblLang | null): void {
  if (lang === null) {
    overrideLang = null
    notifyListeners()
    return
  }
  overrideLang = toGameLang(lang)
  notifyListeners()
}

export function setLang(lang: GameLang | TblLang | null): void {
  setGameLang(lang)
}

export function setCurrentLang(lang: GameLang | TblLang | null): void {
  setGameLang(lang)
}

export function setTblLang(lang: TblLang | GameLang | null): void {
  setGameLang(lang)
}

export function initLangFromBrowser(options?: DetectLangOptions): TblLang {
  overrideLang = detectInitialLang(options)
  notifyListeners()
  return getTblLang()
}

export function onTblLangChange(listener: (lang: TblLang) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function onLangChange(listener: (lang: GameLang) => void): () => void {
  gameLangListeners.add(listener)
  return () => {
    gameLangListeners.delete(listener)
  }
}

export const onGameLangChange = onLangChange

export type ToolbarI18nKey =
  | 'toolbar.status.disconnected'
  | 'toolbar.status.connecting'
  | 'toolbar.status.bncs'
  | 'toolbar.status.mcp'
  | 'toolbar.status.d2gs'
  | 'toolbar.status.local'
  | 'toolbar.status.error'
  | 'toolbar.server.label'
  | 'toolbar.server.placeholder'
  | 'toolbar.server.apply'
  | 'toolbar.server.confirmReconnect'
  | 'toolbar.lang.label'
  | 'toolbar.lang.toggle'
  | 'toolbar.lang.zh'
  | 'toolbar.lang.en'
  | 'toolbar.refresh.title'
  | 'toolbar.lighting.label'
  | 'toolbar.automap.label'
  | 'toolbar.automap.off'
  | 'toolbar.automap.level'
  | 'toolbar.automap.act'
  | 'toolbar.viewport.label'
  | 'toolbar.plugins.open'
  | 'toolbar.config.open'
  | 'toolbar.config.title'
  | 'toolbar.config.subtitle'
  | 'toolbar.config.close'
  | 'toolbar.config.displayMode'
  | 'toolbar.config.fps'
  | 'toolbar.config.graphics'
  | 'toolbar.config.graphics.high'
  | 'toolbar.config.graphics.medium'
  | 'toolbar.config.graphics.low'
  | 'toolbar.config.graphics.lowHint'
  | 'toolbar.config.volume'
  | 'toolbar.config.mute'
  | 'toolbar.config.muted'
  | 'toolbar.config.cache'
  | 'toolbar.config.multibox'
  | 'toolbar.config.multiboxOff'
  | 'toolbar.config.multiboxOn'
  | 'toolbar.config.multiboxAlertOn'
  | 'toolbar.config.multiboxAlertOff'
  | 'toolbar.config.hudLayout'
  | 'toolbar.config.hudLayout.auto'
  | 'toolbar.config.hudLayout.classic'
  | 'toolbar.config.hudLayout.compact-d2r'
  | 'toolbar.config.joystickMode'
  | 'toolbar.config.joystickMode.floating'
  | 'toolbar.config.joystickMode.fixed'
  | 'toolbar.bug.open'
  | 'toolbar.bug.title'
  | 'toolbar.bug.subtitle'
  | 'toolbar.bug.close'
  | 'toolbar.bug.titleLabel'
  | 'toolbar.bug.titlePlaceholder'
  | 'toolbar.bug.categoryLabel'
  | 'toolbar.bug.category.gameplay'
  | 'toolbar.bug.category.render'
  | 'toolbar.bug.category.ui'
  | 'toolbar.bug.category.audio'
  | 'toolbar.bug.category.network'
  | 'toolbar.bug.category.other'
  | 'toolbar.bug.descLabel'
  | 'toolbar.bug.descPlaceholder'
  | 'toolbar.bug.cancel'
  | 'toolbar.bug.submit'
  | 'toolbar.bug.submitting'
  | 'toolbar.bug.errorEmpty'
  | 'toolbar.bug.saved'
  | 'toolbar.bug.errorFailed'
  | 'toolbar.cache.clear'
  | 'toolbar.fullscreen.enter'
  | 'toolbar.fullscreen.exit'
  | 'toolbar.fullscreen.failed'
  | 'toolbar.cache.cleared'
  | 'toolbar.diag.quotaExceeded'
  | 'toolbar.diag.tlsError'
  | 'toolbar.diag.bareIpHttps'
  | 'toolbar.qq.label'
  | 'toolbar.qq.copied'
  | 'toolbar.qq.title'

export const TOOLBAR_I18N: Readonly<Record<ToolbarI18nKey, { readonly zh: string; readonly en: string }>> = {
  'toolbar.status.disconnected': { zh: '未连接', en: 'Offline' },
  'toolbar.status.connecting': { zh: '连接中...', en: 'Connecting...' },
  'toolbar.status.bncs': { zh: '战网大厅 (BNCS)', en: 'Lobby (BNCS)' },
  'toolbar.status.mcp': { zh: '角色选择 (MCP)', en: 'Characters (MCP)' },
  'toolbar.status.d2gs': { zh: '游戏中 (D2GS)', en: 'In-Game (D2GS)' },
  'toolbar.status.local': { zh: '单机游戏', en: 'Single Player' },
  'toolbar.status.error': { zh: '连接异常', en: 'Conn Error' },
  'toolbar.server.label': { zh: '战网服务器', en: 'Battle.net Server' },
  'toolbar.server.placeholder': { zh: 'www.laiseek.xyz', en: 'www.laiseek.xyz' },
  'toolbar.server.apply': { zh: '连接', en: 'Apply' },
  'toolbar.server.confirmReconnect': {
    zh: '当前正在联机会话中，修改服务器地址将断开当前连接并重连，是否继续？',
    en: 'Changing server host while connected will disconnect the current session and reconnect. Continue?',
  },
  'toolbar.lang.label': { zh: '语言', en: 'Lang' },
  'toolbar.lang.toggle': { zh: '切换语言 (中 / EN)', en: 'Switch Language (ZH / EN)' },
  'toolbar.lang.zh': { zh: '中', en: '中' },
  'toolbar.lang.en': { zh: 'EN', en: 'EN' },
  'toolbar.refresh.title': {
    zh: '刷新前端显示与同步位置',
    en: 'Refresh Display & Resync Position',
  },
  'toolbar.lighting.label': { zh: '光照', en: 'Light' },
  'toolbar.automap.label': { zh: '全图', en: 'Map' },
  'toolbar.automap.off': { zh: '关闭', en: 'Off' },
  'toolbar.automap.level': { zh: '本层', en: 'Level' },
  'toolbar.automap.act': { zh: '全幕', en: 'Act' },
  'toolbar.viewport.label': { zh: '分辨率', en: 'Resolution' },
  'toolbar.plugins.open': { zh: '插件', en: 'Plugins' },
  'toolbar.config.open': { zh: '配置', en: 'Settings' },
  'toolbar.config.title': { zh: '游戏配置', en: 'Game Settings' },
  'toolbar.config.subtitle': {
    zh: '调整全屏/窗口显示、分辨率、帧率、战网服务器、音量及资源缓存。',
    en: 'Configure display mode, resolution, frame rate, battle.net server, volume, and asset cache.',
  },
  'toolbar.config.close': { zh: '关闭 (ESC)', en: 'Close (ESC)' },
  'toolbar.config.displayMode': { zh: '全屏 / 窗口', en: 'Display Mode' },
  'toolbar.config.fps': { zh: '渲染帧率 (FPS)', en: 'Frame Rate (FPS)' },
  'toolbar.config.graphics': { zh: '画质', en: 'Graphics Quality' },
  'toolbar.config.graphics.high': { zh: '高', en: 'High' },
  'toolbar.config.graphics.medium': { zh: '中', en: 'Medium' },
  'toolbar.config.graphics.low': { zh: '低（性能模式）', en: 'Low (Performance Mode)' },
  'toolbar.config.graphics.lowHint': {
    zh: '性能模式下固定 30 FPS',
    en: 'Performance mode locks 30 FPS',
  },
  'toolbar.config.volume': { zh: '音量', en: 'Volume' },
  'toolbar.config.mute': { zh: '静音', en: 'Mute' },
  'toolbar.config.muted': { zh: '已静音', en: 'Muted' },
  'toolbar.config.cache': { zh: '资源缓存', en: 'Asset Cache' },
  'toolbar.config.multibox': { zh: '单 Tab 多开', en: 'Single-Tab Multibox' },
  'toolbar.config.multiboxOff': { zh: '已关闭 (单实例)', en: 'Off (Single)' },
  'toolbar.config.multiboxOn': { zh: '已开启 (多实例)', en: 'Enabled (Multibox)' },
  'toolbar.config.multiboxAlertOn': { zh: '后台受击音: 开', en: 'Bg Alert: On' },
  'toolbar.config.multiboxAlertOff': { zh: '后台受击音: 关', en: 'Bg Alert: Off' },
  'toolbar.config.hudLayout': { zh: '触控界面', en: 'Touch HUD' },
  'toolbar.config.hudLayout.auto': { zh: '自动 (按设备检测)', en: 'Auto (Detect Device)' },
  'toolbar.config.hudLayout.classic': { zh: '关闭 (经典 PC 界面)', en: 'Off (Classic PC HUD)' },
  'toolbar.config.hudLayout.compact-d2r': { zh: '紧凑 D2R (强制开启触控)', en: 'Compact D2R (Force Touch)' },
  'toolbar.config.joystickMode': { zh: '左摇杆模式', en: 'Left Joystick' },
  'toolbar.config.joystickMode.floating': { zh: '浮动 (随落点移动)', en: 'Floating (Follow Touch)' },
  'toolbar.config.joystickMode.fixed': { zh: '固定 (锁定当前位置)', en: 'Fixed (Lock Position)' },
  'toolbar.bug.open': { zh: '汇报 Bug', en: 'Report Bug' },
  'toolbar.bug.title': { zh: '汇报 Bug', en: 'Report a Bug' },
  'toolbar.bug.subtitle': {
    zh: '提交游戏中遇到的问题与复现步骤，报告将保存到服务器。',
    en: 'Submit an issue encountered in-game. Reports are saved to the server.',
  },
  'toolbar.bug.close': { zh: '关闭 (ESC)', en: 'Close (ESC)' },
  'toolbar.bug.titleLabel': { zh: '问题简述', en: 'Summary' },
  'toolbar.bug.titlePlaceholder': {
    zh: '简要描述问题（例如：某技能释放异常、卡地形等）',
    en: 'Brief summary of the issue...',
  },
  'toolbar.bug.categoryLabel': { zh: '问题分类', en: 'Category' },
  'toolbar.bug.category.gameplay': { zh: '游戏逻辑 / 技能 / 战斗', en: 'Gameplay / Skills / Combat' },
  'toolbar.bug.category.render': { zh: '画面 / 贴图 / 动画渲染', en: 'Graphics / Rendering' },
  'toolbar.bug.category.ui': { zh: '界面 / 面板 / 交互', en: 'UI / Panels / Input' },
  'toolbar.bug.category.audio': { zh: '音效 / 音乐 / 语音', en: 'Audio / Music / Speech' },
  'toolbar.bug.category.network': { zh: '联机 / 掉线 / 延迟', en: 'Network / Multiplayer' },
  'toolbar.bug.category.other': { zh: '其他问题', en: 'Other' },
  'toolbar.bug.descLabel': { zh: '详细描述与复现步骤', en: 'Description & Steps to Reproduce' },
  'toolbar.bug.descPlaceholder': {
    zh: '请填写复现步骤、角色职业、所在场景/关卡等详细信息...',
    en: 'Steps to reproduce, character class, act/level, etc...',
  },
  'toolbar.bug.cancel': { zh: '取消', en: 'Cancel' },
  'toolbar.bug.submit': { zh: '提交 Bug', en: 'Submit Bug' },
  'toolbar.bug.submitting': { zh: '正在保存...', en: 'Saving...' },
  'toolbar.bug.errorEmpty': {
    zh: '请填写问题标题与详细描述后再提交。',
    en: 'Please fill in both summary and description before submitting.',
  },
  'toolbar.bug.saved': {
    zh: 'Bug 报告已保存到服务器！',
    en: 'Bug report saved to server!',
  },
  'toolbar.bug.errorFailed': {
    zh: '保存失败',
    en: 'Failed to save bug report',
  },
  'toolbar.cache.clear': { zh: '清除缓存', en: 'Clear Cache' },
  'toolbar.fullscreen.enter': { zh: '全屏', en: 'Fullscreen' },
  'toolbar.fullscreen.exit': { zh: '退出全屏', en: 'Exit Fullscreen' },
  'toolbar.fullscreen.failed': { zh: '全屏失败', en: 'Fullscreen failed' },
  'toolbar.cache.cleared': { zh: '已清缓存', en: 'Cleared' },
  'toolbar.diag.quotaExceeded': {
    zh: '单 IP 桥接配额已满（上限 5 个并发连接），请关闭多余标签页后重试。',
    en: 'Bridge connection quota reached (max 5 connections per IP). Close extra tabs and retry.',
  },
  'toolbar.diag.tlsError': {
    zh: 'WSS TLS 握手失败：请确保使用有效的域名（如 www.laiseek.xyz）而非裸 IP。',
    en: 'WSS TLS handshake failed: ensure serverHost uses a valid TLS hostname (e.g. www.laiseek.xyz).',
  },
  'toolbar.diag.bareIpHttps': {
    zh: 'HTTPS 页面下无法对裸 IP 发起安全 WSS 连接，请使用域名（如 www.laiseek.xyz）。',
    en: 'Cannot open WSS to a bare IP address from an HTTPS page. Use a TLS hostname (e.g. www.laiseek.xyz).',
  },
  'toolbar.qq.label': { zh: 'QQ群: 754468203', en: 'QQ Group: 754468203' },
  'toolbar.qq.copied': { zh: '已复制群号', en: 'Copied!' },
  'toolbar.qq.title': { zh: '点击复制 QQ 群号 (754468203)', en: 'Click to copy QQ group (754468203)' },
}

export function tToolbar(key: ToolbarI18nKey, lang: GameLang = getGameLang()): string {
  const entry = TOOLBAR_I18N[key]
  return lang === 'en' ? entry.en : entry.zh
}

export type QuestQolI18nKey =
  | 'quest.orifice.wrongDifficulty'
  | 'quest.orifice.uncombinedPieces'
  | 'quest.orifice.missingStaff'
  | 'quest.compellingOrb.wrongDifficulty'
  | 'quest.compellingOrb.equipRequired'
  | 'quest.compellingOrb.missingWill'
  | 'quest.hellforge.alreadyCompleted'
  | 'quest.hellforge.soulstoneWrongDifficulty'
  | 'quest.hellforge.missingSoulstone'
  | 'quest.hellforge.hammerWrongDifficulty'
  | 'quest.hellforge.equipHammerRequired'
  | 'quest.hellforge.missingHammer'
  | 'quest.cairnStones.wrongDifficulty'
  | 'quest.cairnStones.undecipheredScroll'
  | 'quest.cairnStones.missingScroll'
  | 'quest.cube.wrongDifficulty'
  | 'quest.tooltip.difficulty.normal'
  | 'quest.tooltip.difficulty.nightmare'
  | 'quest.tooltip.difficulty.hell'

const QUEST_QOL_I18N: Record<QuestQolI18nKey, { readonly zh: string; readonly en: string }> = {
  'quest.orifice.wrongDifficulty': {
    zh: '这根赫拉迪克法杖属于低难度，需在当前难度重新合成（国王之杖 + 蝮蛇护身符）。',
    en: 'This Horadric Staff is from an earlier difficulty; transmute a new one here (Staff of Kings + Amulet of the Viper).',
  },
  'quest.orifice.uncombinedPieces': {
    zh: '请先用赫拉迪克方块将国王之杖与蝮蛇护身符合成赫拉迪克法杖。',
    en: 'Transmute the Staff of Kings and Amulet of the Viper in the Horadric Cube to create the Horadric Staff first.',
  },
  'quest.orifice.missingStaff': {
    zh: '你需要携带赫拉迪克法杖（国王之杖 + 蝮蛇护身符合成）。',
    en: 'You need the Horadric Staff (transmute Staff of Kings + Amulet of the Viper).',
  },
  'quest.compellingOrb.wrongDifficulty': {
    zh: '这把克林姆的意志属于低难度，需在当前难度重新合成（连枷 + 眼球 + 心脏 + 大脑）。',
    en: "This Khalim's Will is from an earlier difficulty; transmute a new one here (Flail + Eye + Heart + Brain).",
  },
  'quest.compellingOrb.equipRequired': {
    zh: '请先将克林姆的意志装备在当前主手武器栏，再敲击强制之球。',
    en: "Equip Khalim's Will in your active weapon slot before striking the Compelling Orb.",
  },
  'quest.compellingOrb.missingWill': {
    zh: '你需要装备克林姆的意志才能摧毁强制之球（连枷 + 眼球 + 心脏 + 大脑合成）。',
    en: "You must wield Khalim's Will to smash the Compelling Orb (transmute Flail + Eye + Heart + Brain).",
  },
  'quest.hellforge.alreadyCompleted': {
    zh: '你已完成当前难度的地狱熔炉任务。',
    en: "You have already completed the Hell's Forge quest in this difficulty.",
  },
  'quest.hellforge.soulstoneWrongDifficulty': {
    zh: '这块墨菲斯托的灵魂之石属于低难度，请找凯恩领取当前难度的灵魂之石。',
    en: "This Mephisto's Soulstone is from an earlier difficulty; speak to Cain for one from this difficulty.",
  },
  'quest.hellforge.missingSoulstone': {
    zh: '你需要携带墨菲斯托的灵魂之石（若遗失可找凯恩重新领取）。',
    en: "You need Mephisto's Soulstone (speak to Deckard Cain if you lost it).",
  },
  'quest.hellforge.hammerWrongDifficulty': {
    zh: '这把地狱熔炉铁锤属于低难度，需击败当前难度的铁匠海法斯特获取。',
    en: 'This Hellforge Hammer is from an earlier difficulty; defeat Hephasto the Armorer in this difficulty.',
  },
  'quest.hellforge.equipHammerRequired': {
    zh: '请先将地狱熔炉铁锤装备在当前主手武器栏，再敲击地狱熔炉。',
    en: 'Equip the Hellforge Hammer in your active weapon slot before striking the Hellforge.',
  },
  'quest.hellforge.missingHammer': {
    zh: '你需要装备地狱熔炉铁锤才能敲碎灵魂之石。',
    en: "You must wield the Hellforge Hammer to smash Mephisto's Soulstone.",
  },
  'quest.cairnStones.wrongDifficulty': {
    zh: '这份凯恩之石卷轴属于低难度，需在当前难度获取艾尼弗斯卷轴并找阿卡拉解读。',
    en: 'This Scroll of Inifuss is from an earlier difficulty; obtain a new one in the Dark Wood and have Akara decipher it.',
  },
  'quest.cairnStones.undecipheredScroll': {
    zh: '请先回城找阿卡拉解读艾尼弗斯卷轴，再按卷轴顺序触碰凯恩之石。',
    en: 'Have Akara decipher the Scroll of Inifuss first, then touch the Cairn Stones in order.',
  },
  'quest.cairnStones.missingScroll': {
    zh: '你需要先在黑暗森林找到艾尼弗斯之树取得卷轴，并找阿卡拉解读。',
    en: 'Find the Scroll of Inifuss at the Tree of Inifuss in the Dark Wood and have Akara decipher it first.',
  },
  'quest.cube.wrongDifficulty': {
    zh: '赫拉迪克方块中的任务物品属于低难度，无法在当前难度合成。',
    en: 'A quest item in the Horadric Cube is from an earlier difficulty and cannot be transmuted here.',
  },
  'quest.tooltip.difficulty.normal': { zh: '普通', en: 'Normal' },
  'quest.tooltip.difficulty.nightmare': { zh: '噩梦', en: 'Nightmare' },
  'quest.tooltip.difficulty.hell': { zh: '地狱', en: 'Hell' },
}

export function tQuestQol(key: QuestQolI18nKey, lang: GameLang = getGameLang()): string {
  const entry = QUEST_QOL_I18N[key]
  return lang === 'en' ? entry.en : entry.zh
}

export function formatQuestItemDifficultyTooltipLine(
  itemDifficulty: 0 | 1 | 2,
  mismatch: boolean,
  lang: GameLang = getGameLang(),
): string {
  const diffKey: QuestQolI18nKey =
    itemDifficulty === 2
      ? 'quest.tooltip.difficulty.hell'
      : itemDifficulty === 1
        ? 'quest.tooltip.difficulty.nightmare'
        : 'quest.tooltip.difficulty.normal'
  const diffLabel = tQuestQol(diffKey, lang)
  if (lang === 'en') {
    return mismatch
      ? `Quest Difficulty: ${diffLabel} (Unusable Here)`
      : `Quest Difficulty: ${diffLabel}`
  }
  return mismatch
    ? `任务难度: ${diffLabel} (当前难度不可用)`
    : `任务难度: ${diffLabel}`
}


