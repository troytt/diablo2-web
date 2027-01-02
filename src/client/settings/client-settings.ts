import { detectInitialLang, type GameLang } from '../i18n/lang.ts'
import { isLocalRealmHost } from '../../netproto/index.ts'
import { Sgd2FreeResPresentation } from '../../common/ui/pd2-sgd2freeres.ts'
import {
  DEFAULT_GRAPHICS_QUALITY,
  normalizeGraphicsQuality,
  type GraphicsQuality,
} from './graphics-quality.ts'
import {
  CONTRAST_DEFAULT_113C,
  GAMMA_DEFAULT_113C,
  normalizeContrast113c,
  normalizeGamma113c,
} from '../../common/gfx/gamma-contrast-113c.ts'
import {
  createDefaultKeyBindings,
  DEFAULT_KEY_BINDINGS,
  sanitizeKeyBindings,
  type KeyBindingsConfig,
} from './key-bindings.ts'

export {
  assignKeyBinding,
  clearKeyBindingSlot,
  cloneKeyBindings,
  CONTROL_ACTION_DEFINITIONS,
  CONTROL_ACTION_IDS,
  createDefaultKeyBindings,
  DEFAULT_KEY_BINDINGS,
  formatKeyBindingCode,
  loadKeyBindingsFromDefaultKeyBinary113c,
  matchesKeyBinding,
  normalizeKeyEventToBindingCode,
  sanitizeKeyBindings,
  type ControlActionDefinition,
  type ControlActionId,
  type KeyBindingsConfig,
  type KeyBindingSlot,
} from './key-bindings.ts'

export const SETTINGS_STORAGE_KEY = 'd2web.settings.v1'
export const DEFAULT_SERVER_HOST = 'www.laiseek.xyz'

export type ClientLightingPreset =
  | 'auto'
  | 'noon'
  | 'dusk'
  | 'night'
  | 'torch'
  | 'cold'
  | 'fullbright'

export type AutomapRevealMode = 'off' | 'level' | 'act'
/**
 * The in-game resolutions of PD2's `SGD2FreeResolution.json` (`pd2-sgd2freeres.ts`); `1280x960` and
 * `1424x800` exist only there. All of them are valid settings ({@link VALID_VIEWPORT_RESOLUTIONS}).
 */
export type ViewportResolution =
  | '640x480'
  | '800x600'
  | '1024x768'
  | '1068x600'
  | '1280x720'
  | '1280x960'
  | '1424x800'
/**
 * NOT 1.13c: forced precipitation set by the `weather-override` plugin. `'off'` is the vanilla
 * 1.13c weather; the host reverts to it when no plugin claims the setting.
 */
export type WeatherOverrideSetting = 'off' | 'rain' | 'snow'
/**
 * The 1.13c "Light Quality" video option (D2Client registry value at 0x6fb851f8): 0 low, 1 medium, 2 high. It caps
 * the light grid mode (0x6fb58800) and gates missile lights (0x6fb63647). Issue #830; default high (SPEC §11 Q7).
 */
export type LightQualitySetting = 0 | 1 | 2
/** In-game world render-rate cap: `60` = 60 FPS cap, `30` = 30 FPS cap, `0` = native (uncapped). */
export type WorldRenderFps = 0 | 30 | 60
export type HudLayoutMode = 'auto' | 'classic' | 'compact-d2r'
export type MobileJoystickMode = 'floating' | 'fixed'
export type SkillWheelBankMode = 'toggle' | 'hold'
export type MultiboxAudioFocusPolicy = 'focus-only' | 'all'
export type OnlineTransportMode = 'realm-api' | 'legacy-bncs'

export interface HudEnhancementsConfig {
  readonly showBasePlusBonusStats: boolean
  readonly showBasePlusBonusSkills: boolean
  readonly showStatGainTooltips: boolean
  readonly showWeaponDamageFormula: boolean
  readonly showAdvancedStatsButton: boolean
  readonly showRuneNumbers: boolean
  readonly showItemStatRanges: boolean
}

export interface AutomapRadarConfig {
  readonly automapShowMonsters: boolean
  readonly automapShowShrines: boolean
  readonly automapShowWaypoints?: boolean
}

/** 1.13c D2sound.#10042 (`0x6F9B9B30`) Sound Mixer mode (`0` = 2D, `1` = 3D DS3D, `2` = 3D EAX). */
export type SoundMode113c = 0 | 1 | 2

/** 1.13c D2sound.#10042 (`0x6F9B9B30`) NPC Speech mode (`0` = audioOnly, `1` = textOnly, `2` = audioAndText). */
export type ClientNpcSpeechMode = 'audioAndText' | 'audioOnly' | 'textOnly'

export interface GroundItemEnhancementsConfig {
  readonly showUniqueSetBeams: boolean
  readonly alwaysShowUniqueSetLabels: boolean
}

export interface ClientSettings
  extends HudEnhancementsConfig,
    AutomapRadarConfig,
    GroundItemEnhancementsConfig {
  readonly version: 1
  readonly serverHost: string // default: 'www.laiseek.xyz'
  /**
   * Online multiplayer transport: `'legacy-bncs'` (default; PvPGN BNCS/MCP via `/d2net`) or
   * `'realm-api'` (requires the modern realm API server to be deployed).
   */
  readonly onlineTransport?: OnlineTransportMode | undefined
  readonly lang: 'zh' | 'en' // default: detected from URL/browser or 'zh'
  readonly lightingPreset: ClientLightingPreset
  readonly lightQuality: LightQualitySetting // default: 2
  /** 1.13c Gamma option (`55..255`, default `155` = `0x9B`, `D2gfx.dll` `0x6FA8AF2F` / `D2Client.dll` `0x6FB148A5`). */
  readonly gamma?: number | undefined
  /** 1.13c Contrast option (`0..100`, default `100` = `0x64`, `D2gfx.dll` `0x6FA8AF02` / `D2Client.dll` `0x6FB14820`). */
  readonly contrast?: number | undefined
  readonly automapReveal: AutomapRevealMode
  readonly automapShowWaypoints: boolean
  readonly viewport: ViewportResolution
  /** In-game world render-rate cap: 60 (60 FPS cap), 30 (30 FPS cap), or 0 (native / uncapped display refresh). */
  readonly worldRenderFps: WorldRenderFps
  /** Graphics quality preset (port-only performance mode): 'high' (default) | 'medium' | 'low'. */
  readonly graphicsQuality: GraphicsQuality
  readonly weatherOverride: WeatherOverrideSetting // default: 'off'
  readonly audioMuted: boolean // default: false
  /** 1.13c D2sound.#10042 (`0x6F9B9B30`) Master Volume (`[0x6F9C64A4]` default `100` -> `1.0`). */
  readonly masterVolume: number // default: 1.0 (0..1)
  /** 1.13c D2sound.#10042 (`0x6F9B9B30`) Music Volume (`[0x6F9C64A8]` default `50` -> `0.5`). */
  readonly musicVolume?: number | undefined // default: 0.5 (0..1)
  /** 1.13c D2sound.#10042 (`0x6F9B9B30`) Sound Mixer (`[0x6F9C64A0]` default `0`, `0..2`). */
  readonly soundMode?: SoundMode113c | undefined
  /** 1.13c D2sound.#10042 (`0x6F9B9B30`) Positional Bias (`[0x6F9C64AC]` default `50`, `0..100`). */
  readonly positionalBias?: number | undefined
  /** 1.13c D2sound.#10042 (`0x6F9B9B30`) NPC Speech (`[0x6F9C64B0]` default `2` = `'audioAndText'`). */
  readonly npcSpeech?: ClientNpcSpeechMode | undefined
  /** 1.13c D2sound.#10042 (`0x6F9B9B30`) Options Music (`[0x6F9C64B4]` default `1` = `true`). */
  readonly optionsMusic?: boolean | undefined
  readonly alwaysShowStatRanges: boolean // default: true
  readonly showItemLevel: boolean // default: true
  readonly showSocketCount: boolean // default: true
  readonly showEtherealTag: boolean // default: true
  readonly extraItemContext: boolean // default: true
  readonly keyBindings: KeyBindingsConfig
  readonly hudLayoutMode?: HudLayoutMode | undefined
  readonly mobileJoystickMode?: MobileJoystickMode | undefined
  readonly mobileJoystickAnchorRx?: number | undefined
  readonly mobileJoystickAnchorRy?: number | undefined
  readonly skillWheelBankMode?: SkillWheelBankMode | undefined
  readonly mobileAutoPickupGoldAndPotions?: boolean | undefined
  readonly mobileHapticsEnabled?: boolean | undefined
  /** Single-Tab multi-instance (multibox) architecture (#1362): disabled by default, manually enabled in config. */
  readonly multiboxEnabled?: boolean | undefined
  /** Audio focus policy across multibox instances (#1363): 'focus-only' (default) or 'all'. */
  readonly multiboxAudioFocusPolicy?: MultiboxAudioFocusPolicy | undefined
  /** Whether background survival alert sounds are enabled when non-focused instances take damage (#1363). */
  readonly multiboxAlertSoundEnabled?: boolean | undefined
  /** 1.13c D2Client `0x6FB6F964` / `0x6FB7035A` ("Always Run" persisted across game sessions). */
  readonly alwaysRun?: boolean | undefined
  /** 1.13c D2Client `0x6FB6F935` ("PopupHireling" persisted pref; true suppresses merc tip `[0x6FBCC29C]`). */
  readonly popupHirelingDisabled?: boolean | undefined
  /** 1.13c D2Client `0x6FAD7E9C` ("Show HP Text" `[0x6FBCC4B0]` persisted across sessions). */
  readonly showHpText?: boolean | undefined
  /** 1.13c D2Client `0x6FAD7EC4` ("Show MP Text" `[0x6FBCC4B4]` persisted across sessions). */
  readonly showMpText?: boolean | undefined
  /** 1.13c D2Client `0x6FB108D0` ("AutoMap Centers" persisted across sessions). */
  readonly automapCenter?: boolean | undefined
}

export const VALID_LIGHTING_PRESETS: readonly ClientLightingPreset[] = [
  'auto',
  'noon',
  'dusk',
  'night',
  'torch',
  'cold',
  'fullbright',
] as const

export const VALID_AUTOMAP_REVEAL_MODES: readonly AutomapRevealMode[] = [
  'off',
  'level',
  'act',
] as const

/** Every settable viewport: PD2 `SGD2FreeResolution.json` `Ingame Resolutions`, in file order. */
export const VALID_VIEWPORT_RESOLUTIONS: readonly ViewportResolution[] = [
  '640x480',
  '800x600',
  '1024x768',
  '1068x600',
  '1280x720',
  '1280x960',
  '1424x800',
] as const

function requireViewportResolution(id: string, where: string): ViewportResolution {
  if (!(VALID_VIEWPORT_RESOLUTIONS as readonly string[]).includes(id)) {
    throw new Error(`${where}: ${id} is not a registered viewport resolution`)
  }
  return id as ViewportResolution
}

/**
 * The client's default viewport: the PD2 SGD2FreeRes default (`Ingame Resolution Mode` 3 -> `1068x600`).
 * D2 1.13c's `800x600` is {@link defaultViewportResolution}('113c') and is never picked implicitly.
 */
export const DEFAULT_VIEWPORT_RESOLUTION: ViewportResolution = requireViewportResolution(
  new Sgd2FreeResPresentation().defaultResolutionId(),
  'SGD2FreeRes default resolution',
)

/** Default viewport for a data mode; `'113c'` must be asked for explicitly. */
export function defaultViewportResolution(mode: 'pd2' | '113c' = 'pd2'): ViewportResolution {
  return requireViewportResolution(
    new Sgd2FreeResPresentation(undefined, mode).defaultResolutionId(),
    `${mode} default resolution`,
  )
}

export const VALID_WEATHER_OVERRIDES: readonly WeatherOverrideSetting[] = ['off', 'rain', 'snow'] as const
export const VALID_HUD_LAYOUT_MODES: readonly HudLayoutMode[] = [
  'auto',
  'classic',
  'compact-d2r',
] as const
export const VALID_MOBILE_JOYSTICK_MODES: readonly MobileJoystickMode[] = [
  'floating',
  'fixed',
] as const

// Production runs the PvPGN BNCS/MCP servers behind `/d2net/*`; the modern realm API
// (`/api/v1/*`, `/ws/*`) is not deployed yet, so the live client must default to legacy-bncs.
export const DEFAULT_ONLINE_TRANSPORT: OnlineTransportMode = 'legacy-bncs'
export const DEFAULT_LIGHT_QUALITY: LightQualitySetting = 2
export const DEFAULT_GAMMA_113C: number = GAMMA_DEFAULT_113C
export const DEFAULT_CONTRAST_113C: number = CONTRAST_DEFAULT_113C
export const DEFAULT_AUDIO_MUTED = false
/** 1.13c D2sound.#10042 (`0x6F9B9B30`): `[0x6F9C64A4] = 0x64` (`100` -> `1.0`). */
export const DEFAULT_MASTER_VOLUME = 1.0
/** 1.13c D2sound.#10042 (`0x6F9B9B30`): `[0x6F9C64A8] = 0x32` (`50` -> `0.5`). */
export const DEFAULT_MUSIC_VOLUME = 0.5
/** 1.13c D2sound.#10042 (`0x6F9B9B30`): `[0x6F9C64A0] = 0` (`2D`). */
export const DEFAULT_SOUND_MODE: SoundMode113c = 0
/** 1.13c D2sound.#10042 (`0x6F9B9B30`): `[0x6F9C64AC] = 0x32` (`50`). */
export const DEFAULT_POSITIONAL_BIAS = 50
/** 1.13c D2sound.#10042 (`0x6F9B9B30`): `[0x6F9C64B0] = 2` (`audioAndText`). */
export const DEFAULT_NPC_SPEECH_MODE_113C: ClientNpcSpeechMode = 'audioAndText'
/** 1.13c D2sound.#10042 (`0x6F9B9B30`): `[0x6F9C64B4] = 1` (`true`). */
export const DEFAULT_OPTIONS_MUSIC = true
export const DEFAULT_HUD_LAYOUT_MODE: HudLayoutMode = 'auto'
export const DEFAULT_MOBILE_JOYSTICK_MODE: MobileJoystickMode = 'floating'
export const DEFAULT_SKILL_WHEEL_BANK_MODE: SkillWheelBankMode = 'toggle'
export const DEFAULT_MULTIBOX_ENABLED = false
export const DEFAULT_MULTIBOX_AUDIO_FOCUS_POLICY: MultiboxAudioFocusPolicy = 'focus-only'
export const DEFAULT_MULTIBOX_ALERT_SOUND_ENABLED = true

export function createDefaultClientSettings(defaultLang?: GameLang): ClientSettings {
  return {
    version: 1,
    serverHost: DEFAULT_SERVER_HOST,
    onlineTransport: DEFAULT_ONLINE_TRANSPORT,
    lang: defaultLang ?? detectInitialLang(),
    lightingPreset: 'auto',
    lightQuality: DEFAULT_LIGHT_QUALITY,
    gamma: DEFAULT_GAMMA_113C,
    contrast: DEFAULT_CONTRAST_113C,
    automapReveal: 'off',
    automapShowMonsters: false,
    automapShowShrines: false,
    automapShowWaypoints: false,
    viewport: DEFAULT_VIEWPORT_RESOLUTION,
    worldRenderFps: 60,
    graphicsQuality: DEFAULT_GRAPHICS_QUALITY,
    showBasePlusBonusStats: false,
    showBasePlusBonusSkills: false,
    showStatGainTooltips: false,
    showWeaponDamageFormula: false,
    showAdvancedStatsButton: false,
    showUniqueSetBeams: false,
    alwaysShowUniqueSetLabels: false,
    weatherOverride: 'off',
    audioMuted: DEFAULT_AUDIO_MUTED,
    masterVolume: DEFAULT_MASTER_VOLUME,
    musicVolume: DEFAULT_MUSIC_VOLUME,
    soundMode: DEFAULT_SOUND_MODE,
    positionalBias: DEFAULT_POSITIONAL_BIAS,
    npcSpeech: DEFAULT_NPC_SPEECH_MODE_113C,
    optionsMusic: DEFAULT_OPTIONS_MUSIC,
    alwaysShowStatRanges: true,
    showItemLevel: true,
    showSocketCount: true,
    showEtherealTag: true,
    showRuneNumbers: false,
    showItemStatRanges: false,
    extraItemContext: true,
    keyBindings: createDefaultKeyBindings(),
    hudLayoutMode: DEFAULT_HUD_LAYOUT_MODE,
    mobileJoystickMode: DEFAULT_MOBILE_JOYSTICK_MODE,
    skillWheelBankMode: DEFAULT_SKILL_WHEEL_BANK_MODE,
    multiboxEnabled: DEFAULT_MULTIBOX_ENABLED,
    multiboxAudioFocusPolicy: DEFAULT_MULTIBOX_AUDIO_FOCUS_POLICY,
    multiboxAlertSoundEnabled: DEFAULT_MULTIBOX_ALERT_SOUND_ENABLED,
    alwaysRun: true,
    popupHirelingDisabled: false,
    showHpText: false,
    showMpText: false,
    automapCenter: true,
  }
}

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  version: 1,
  serverHost: DEFAULT_SERVER_HOST,
  onlineTransport: DEFAULT_ONLINE_TRANSPORT,
  lang: 'zh',
  lightingPreset: 'auto',
  lightQuality: DEFAULT_LIGHT_QUALITY,
  automapReveal: 'off',
  automapShowMonsters: false,
  automapShowShrines: false,
  automapShowWaypoints: false,
  viewport: DEFAULT_VIEWPORT_RESOLUTION,
  worldRenderFps: 60,
  graphicsQuality: DEFAULT_GRAPHICS_QUALITY,
  showBasePlusBonusStats: false,
  showBasePlusBonusSkills: false,
  showStatGainTooltips: false,
  showWeaponDamageFormula: false,
  showAdvancedStatsButton: false,
  showItemStatRanges: false,
  showUniqueSetBeams: false,
  alwaysShowUniqueSetLabels: false,
  weatherOverride: 'off',
  audioMuted: DEFAULT_AUDIO_MUTED,
  masterVolume: DEFAULT_MASTER_VOLUME,
  musicVolume: DEFAULT_MUSIC_VOLUME,
  soundMode: DEFAULT_SOUND_MODE,
  positionalBias: DEFAULT_POSITIONAL_BIAS,
  npcSpeech: DEFAULT_NPC_SPEECH_MODE_113C,
  optionsMusic: DEFAULT_OPTIONS_MUSIC,
  alwaysShowStatRanges: true,
  showItemLevel: true,
  showSocketCount: true,
  showEtherealTag: true,
  showRuneNumbers: false,
  extraItemContext: true,
  keyBindings: DEFAULT_KEY_BINDINGS,
  hudLayoutMode: DEFAULT_HUD_LAYOUT_MODE,
  mobileJoystickMode: DEFAULT_MOBILE_JOYSTICK_MODE,
  skillWheelBankMode: DEFAULT_SKILL_WHEEL_BANK_MODE,
  multiboxEnabled: DEFAULT_MULTIBOX_ENABLED,
  multiboxAudioFocusPolicy: DEFAULT_MULTIBOX_AUDIO_FOCUS_POLICY,
  multiboxAlertSoundEnabled: DEFAULT_MULTIBOX_ALERT_SOUND_ENABLED,
  alwaysRun: true,
  popupHirelingDisabled: false,
  showHpText: false,
  showMpText: false,
  automapCenter: true,
}

export type ServerHostValidationErrorReason =
  | 'empty'
  | 'bare_ip_on_https'
  | 'invalid_format'
  | 'invalid_port'

export interface ServerHostValidationResult {
  readonly valid: boolean
  readonly normalizedHost: string
  readonly reason?: ServerHostValidationErrorReason | undefined
  readonly errorMessage?: string | undefined
  readonly errorMessageZh?: string | undefined
}

const IPV4_REGEX = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/
const HOSTNAME_LABEL_REGEX = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/

export function isBareIpv4(hostWithoutPort: string): boolean {
  const m = IPV4_REGEX.exec(hostWithoutPort)
  if (!m) return false
  for (let i = 1; i <= 4; i++) {
    const octet = Number(m[i])
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) {
      return false
    }
  }
  return true
}

export function isBareIpv6(hostWithoutPort: string): boolean {
  const unwrapped =
    hostWithoutPort.startsWith('[') && hostWithoutPort.endsWith(']')
      ? hostWithoutPort.slice(1, -1)
      : hostWithoutPort
  if (!unwrapped.includes(':')) return false
  return /^[0-9a-fA-F:]+$/.test(unwrapped)
}

export function isBareIpAddress(hostWithoutPort: string): boolean {
  return isBareIpv4(hostWithoutPort) || isBareIpv6(hostWithoutPort)
}

/**
 * Validate and normalize a user-supplied `serverHost` value.
 * Rejects bare IPv4/IPv6 addresses when the page is served over `https:` because
 * `wss://<ip>/ws/*` fails browser TLS certificate SAN verification.
 */
export function validateServerHost(
  rawHost: string,
  pageProtocol: string = typeof window !== 'undefined' && window.location
    ? window.location.protocol
    : 'https:',
): ServerHostValidationResult {
  if (typeof rawHost !== 'string') {
    return {
      valid: false,
      normalizedHost: '',
      reason: 'empty',
      errorMessage: 'Server host must not be empty.',
      errorMessageZh: '服务器地址不能为空。',
    }
  }

  let cleaned = rawHost.trim()
  if (cleaned === '') {
    return {
      valid: false,
      normalizedHost: '',
      reason: 'empty',
      errorMessage: 'Server host must not be empty.',
      errorMessageZh: '服务器地址不能为空。',
    }
  }

  // Strip optional scheme prefix if user pasted full URL
  cleaned = cleaned.replace(/^(?:wss?|https?):\/\//i, '')
  // Strip any path/query/hash suffix
  const slashIdx = cleaned.search(/[/?#]/)
  if (slashIdx >= 0) {
    cleaned = cleaned.slice(0, slashIdx)
  }
  cleaned = cleaned.trim()

  if (cleaned === '' || /\s/.test(cleaned)) {
    return {
      valid: false,
      normalizedHost: '',
      reason: 'invalid_format',
      errorMessage: 'Invalid server hostname format.',
      errorMessageZh: '服务器域名格式无效。',
    }
  }

  let hostPart = cleaned
  let portPart: string | undefined

  if (cleaned.startsWith('[')) {
    const closeBracket = cleaned.indexOf(']')
    if (closeBracket < 0) {
      return {
        valid: false,
        normalizedHost: '',
        reason: 'invalid_format',
        errorMessage: 'Invalid IPv6 bracket syntax.',
        errorMessageZh: 'IPv6 地址括号格式无效。',
      }
    }
    hostPart = cleaned.slice(0, closeBracket + 1)
    const rest = cleaned.slice(closeBracket + 1)
    if (rest.startsWith(':')) {
      portPart = rest.slice(1)
    } else if (rest !== '') {
      return {
        valid: false,
        normalizedHost: '',
        reason: 'invalid_format',
        errorMessage: 'Unexpected characters after IPv6 address.',
        errorMessageZh: 'IPv6 地址后包含无效字符。',
      }
    }
  } else {
    const firstColon = cleaned.indexOf(':')
    const lastColon = cleaned.lastIndexOf(':')
    if (firstColon !== -1 && firstColon === lastColon) {
      hostPart = cleaned.slice(0, firstColon)
      portPart = cleaned.slice(firstColon + 1)
    } else if (firstColon !== lastColon) {
      // Unbracketed IPv6 literal
      hostPart = cleaned
    }
  }

  if (portPart !== undefined) {
    if (!/^\d+$/.test(portPart)) {
      return {
        valid: false,
        normalizedHost: '',
        reason: 'invalid_port',
        errorMessage: `Invalid port "${portPart}": must be an integer between 1 and 65535.`,
        errorMessageZh: `端口 "${portPart}" 无效：必须为 1 到 65535 之间的整数。`,
      }
    }
    const portNum = Number(portPart)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return {
        valid: false,
        normalizedHost: '',
        reason: 'invalid_port',
        errorMessage: `Port ${portPart} is out of range (1..65535).`,
        errorMessageZh: `端口 ${portPart} 超出有效范围 (1..65535)。`,
      }
    }
  }

  const isIp = isBareIpAddress(hostPart)
  const normProto = (pageProtocol || 'https:').trim().toLowerCase()
  const isHttps = normProto === 'https:' || normProto === 'https' || normProto === 'wss:' || normProto === 'wss'

  if (isIp && isHttps) {
    return {
      valid: false,
      normalizedHost: '',
      reason: 'bare_ip_on_https',
      errorMessage:
        `Cannot connect to bare IP "${hostPart}" from an HTTPS page: WSS TLS requires a domain name with a valid certificate (use "${DEFAULT_SERVER_HOST}").`,
      errorMessageZh:
        `HTTPS 页面下无法对裸 IP "${hostPart}" 发起安全 WSS 连接：TLS 证书校验要求使用有效域名（请使用 "${DEFAULT_SERVER_HOST}"）。`,
    }
  }

  if (!isIp) {
    const labels = hostPart.split('.')
    if (labels.some((label) => label.length === 0 || !HOSTNAME_LABEL_REGEX.test(label))) {
      return {
        valid: false,
        normalizedHost: '',
        reason: 'invalid_format',
        errorMessage: `Invalid hostname "${hostPart}". Expected a valid domain such as ${DEFAULT_SERVER_HOST}.`,
        errorMessageZh: `域名 "${hostPart}" 格式无效，请输入有效域名（如 ${DEFAULT_SERVER_HOST}）。`,
      }
    }
  }

  const normalizedHostPart = hostPart.toLowerCase()
  const normalizedHost =
    portPart !== undefined ? `${normalizedHostPart}:${portPart}` : normalizedHostPart

  return {
    valid: true,
    normalizedHost,
  }
}

export function normalizeOnlineTransport(
  value: unknown,
  fallback: OnlineTransportMode = DEFAULT_ONLINE_TRANSPORT,
): OnlineTransportMode {
  if (typeof value !== 'string') return fallback
  const clean = value.trim().toLowerCase()
  if (clean === 'realm-api' || clean === 'legacy-bncs') {
    return clean
  }
  return fallback
}

export interface PageLocationLike {
  readonly protocol: string
  readonly host: string
  readonly origin: string
}

/**
 * Strictly validate an optional `?realmUrl=` query override to prevent open-origin credential
 * redirection and `http:` TLS downgrade:
 * - Only `http:` and `https:` schemes with non-null origin and no embedded `username`/`password`.
 * - `http:` is permitted ONLY when both the target host is loopback AND the page itself is `http:`.
 * - Target origin must match `pageLocation.origin`, OR both target and page must be loopback hosts.
 */
export function parseSafeRealmUrlQueryParam(
  rawUrl: string | null | undefined,
  pageLocation: PageLocationLike,
): string | undefined {
  if (typeof rawUrl !== 'string') return undefined
  const trimmed = rawUrl.trim()
  if (!trimmed) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  if (parsed.username !== '' || parsed.password !== '') return undefined
  if (!parsed.origin || parsed.origin === 'null' || !parsed.host) return undefined

  const targetIsLoopback = isLocalRealmHost(parsed.host)
  const pageIsLoopback = isLocalRealmHost(pageLocation.host)
  const pageProtocol = pageLocation.protocol.trim().toLowerCase()

  if (parsed.protocol === 'http:' && (!targetIsLoopback || pageProtocol !== 'http:')) {
    return undefined
  }
  const isSameOrigin = parsed.origin === pageLocation.origin
  if (!isSameOrigin && !(targetIsLoopback && pageIsLoopback)) {
    return undefined
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${cleanPath}`
}

export function normalizeClientLightingPreset(value: unknown): ClientLightingPreset {
  if (typeof value !== 'string') return 'auto'
  const clean = value.trim().toLowerCase()
  if ((VALID_LIGHTING_PRESETS as readonly string[]).includes(clean)) {
    return clean as ClientLightingPreset
  }
  if (clean === 'sunset' || clean === 'morning') return 'dusk'
  if (clean === 'cave' || clean === 'hell') return 'torch'
  if (clean === 'eclipse') return 'cold'
  if (clean === 'off' || clean === 'none' || clean === 'false' || clean === '0') return 'fullbright'
  return 'auto'
}

export function normalizeAutomapReveal(value: unknown): AutomapRevealMode {
  if (typeof value !== 'string') return 'off'
  const clean = value.trim().toLowerCase()
  if ((VALID_AUTOMAP_REVEAL_MODES as readonly string[]).includes(clean)) {
    return clean as AutomapRevealMode
  }
  return 'off'
}

/** Anything that is not a registered id falls back to the PD2 default {@link DEFAULT_VIEWPORT_RESOLUTION}. */
export function normalizeViewportResolution(value: unknown): ViewportResolution {
  if (typeof value !== 'string') return DEFAULT_VIEWPORT_RESOLUTION
  const clean = value.trim().toLowerCase()
  for (const id of VALID_VIEWPORT_RESOLUTIONS) {
    if (clean === id) return id
  }
  // Bare width shorthand (`'1068'`), only for widths registered once (`'1280'` is 1280x720 and 1280x960).
  const byWidth = VALID_VIEWPORT_RESOLUTIONS.filter((id) => clean === id.slice(0, id.indexOf('x')))
  if (byWidth.length === 1) return byWidth[0]!
  return DEFAULT_VIEWPORT_RESOLUTION
}

/** Anything but a known override id is the vanilla 1.13c weather (`'off'`). */
export function normalizeWeatherOverride(value: unknown): WeatherOverrideSetting {
  if (typeof value !== 'string') return 'off'
  const clean = value.trim().toLowerCase()
  if ((VALID_WEATHER_OVERRIDES as readonly string[]).includes(clean)) {
    return clean as WeatherOverrideSetting
  }
  return 'off'
}

/** The stored world render-rate cap: 0 (native/uncapped), 30, or 60. */
export function normalizeWorldRenderFps(value: unknown, fallback: WorldRenderFps = 60): WorldRenderFps {
  return value === 0 || value === 30 || value === 60 ? value : fallback
}

/** The stored Light Quality: 0, 1 or 2 (numbers or their decimal strings); anything else is the default. */
export function normalizeLightQuality(value: unknown, fallback: LightQualitySetting = DEFAULT_LIGHT_QUALITY): LightQualitySetting {
  const n = typeof value === 'string' && /^\s*[012]\s*$/.test(value) ? Number(value) : value
  return n === 0 || n === 1 || n === 2 ? n : fallback
}

export function normalizeHudLayoutMode(
  value: unknown,
  fallback: HudLayoutMode = DEFAULT_HUD_LAYOUT_MODE,
): HudLayoutMode {
  if (typeof value !== 'string') return fallback
  const clean = value.trim().toLowerCase()
  if ((VALID_HUD_LAYOUT_MODES as readonly string[]).includes(clean)) {
    return clean as HudLayoutMode
  }
  return fallback
}

export function normalizeMobileJoystickMode(
  value: unknown,
  fallback: MobileJoystickMode = DEFAULT_MOBILE_JOYSTICK_MODE,
): MobileJoystickMode {
  if (typeof value !== 'string') return fallback
  const clean = value.trim().toLowerCase()
  if ((VALID_MOBILE_JOYSTICK_MODES as readonly string[]).includes(clean)) {
    return clean as MobileJoystickMode
  }
  return fallback
}

export function normalizeJoystickAnchorRatio(
  value: unknown,
  min: number,
  max: number,
): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const clamped = Math.max(min, Math.min(max, value))
  return Math.round(clamped * 10000) / 10000
}

/**
 * Sanitize an arbitrary input value into a strictly valid `ClientSettings` object.
 * Never throws; strips unknown fields and replaces corrupt fields with defaults.
 */
export function sanitizeClientSettings(
  raw: unknown,
  options?: {
    readonly defaultLang?: GameLang | undefined
    readonly pageProtocol?: string | undefined
  },
): ClientSettings {
  const defaults = createDefaultClientSettings(options?.defaultLang)
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults
  }

  const rec = raw as Record<string, unknown>

  let serverHost = defaults.serverHost
  if (typeof rec.serverHost === 'string') {
    const check = validateServerHost(rec.serverHost, options?.pageProtocol ?? 'https:')
    if (check.valid && check.normalizedHost !== 'wzsc.hbscit.com') {
      serverHost = check.normalizedHost
    }
  }

  const onlineTransport = normalizeOnlineTransport(
    rec.onlineTransport,
    defaults.onlineTransport ?? DEFAULT_ONLINE_TRANSPORT,
  )

  let lang: GameLang = defaults.lang
  if (rec.lang === 'en' || rec.lang === 'zh') {
    lang = rec.lang
  } else if (typeof rec.lang === 'string') {
    const norm = rec.lang.trim().toLowerCase()
    if (norm === 'eng' || norm === 'english') lang = 'en'
    else if (norm === 'chi' || norm === 'zh-cn' || norm === 'cn') lang = 'zh'
  }

  const lightingPreset =
    rec.lightingPreset !== undefined
      ? normalizeClientLightingPreset(rec.lightingPreset)
      : defaults.lightingPreset

  const lightQuality = normalizeLightQuality(rec.lightQuality, defaults.lightQuality)
  const gamma = normalizeGamma113c(rec.gamma, defaults.gamma ?? DEFAULT_GAMMA_113C)
  const contrast = normalizeContrast113c(rec.contrast, defaults.contrast ?? DEFAULT_CONTRAST_113C)

  const automapReveal =
    rec.automapReveal !== undefined
      ? normalizeAutomapReveal(rec.automapReveal)
      : defaults.automapReveal

  const automapShowMonsters =
    typeof rec.automapShowMonsters === 'boolean'
      ? rec.automapShowMonsters
      : defaults.automapShowMonsters

  const automapShowShrines =
    typeof rec.automapShowShrines === 'boolean'
      ? rec.automapShowShrines
      : defaults.automapShowShrines

  const automapShowWaypoints =
    typeof rec.automapShowWaypoints === 'boolean'
      ? rec.automapShowWaypoints
      : defaults.automapShowWaypoints

  const viewport =
    rec.viewport !== undefined
      ? normalizeViewportResolution(rec.viewport)
      : defaults.viewport

  const worldRenderFps: WorldRenderFps = normalizeWorldRenderFps(rec.worldRenderFps, defaults.worldRenderFps)

  const graphicsQuality: GraphicsQuality =
    rec.graphicsQuality !== undefined ? normalizeGraphicsQuality(rec.graphicsQuality) : defaults.graphicsQuality

  const showBasePlusBonusStats =
    typeof rec.showBasePlusBonusStats === 'boolean'
      ? rec.showBasePlusBonusStats
      : defaults.showBasePlusBonusStats

  const showBasePlusBonusSkills =
    typeof rec.showBasePlusBonusSkills === 'boolean'
      ? rec.showBasePlusBonusSkills
      : defaults.showBasePlusBonusSkills

  const showStatGainTooltips =
    typeof rec.showStatGainTooltips === 'boolean'
      ? rec.showStatGainTooltips
      : defaults.showStatGainTooltips

  const showWeaponDamageFormula =
    typeof rec.showWeaponDamageFormula === 'boolean'
      ? rec.showWeaponDamageFormula
      : defaults.showWeaponDamageFormula

  const showAdvancedStatsButton =
    typeof rec.showAdvancedStatsButton === 'boolean'
      ? rec.showAdvancedStatsButton
      : defaults.showAdvancedStatsButton

  const showUniqueSetBeams =
    typeof rec.showUniqueSetBeams === 'boolean'
      ? rec.showUniqueSetBeams
      : defaults.showUniqueSetBeams

  const alwaysShowUniqueSetLabels =
    typeof rec.alwaysShowUniqueSetLabels === 'boolean'
      ? rec.alwaysShowUniqueSetLabels
      : defaults.alwaysShowUniqueSetLabels

  const weatherOverride =
    rec.weatherOverride !== undefined
      ? normalizeWeatherOverride(rec.weatherOverride)
      : defaults.weatherOverride

  const audioMuted =
    typeof rec.audioMuted === 'boolean' ? rec.audioMuted : defaults.audioMuted

  const masterVolume =
    typeof rec.masterVolume === 'number' && Number.isFinite(rec.masterVolume)
      ? Math.max(0, Math.min(1, rec.masterVolume))
      : defaults.masterVolume

  const musicVolume =
    typeof rec.musicVolume === 'number' && Number.isFinite(rec.musicVolume)
      ? Math.max(0, Math.min(1, rec.musicVolume))
      : (defaults.musicVolume ?? DEFAULT_MUSIC_VOLUME)

  const soundMode: SoundMode113c =
    rec.soundMode === 0 || rec.soundMode === 1 || rec.soundMode === 2
      ? rec.soundMode
      : (defaults.soundMode ?? DEFAULT_SOUND_MODE)

  const positionalBias =
    typeof rec.positionalBias === 'number' && Number.isFinite(rec.positionalBias)
      ? Math.max(0, Math.min(100, Math.trunc(rec.positionalBias)))
      : (defaults.positionalBias ?? DEFAULT_POSITIONAL_BIAS)

  const npcSpeech: ClientNpcSpeechMode =
    rec.npcSpeech === 'audioAndText' || rec.npcSpeech === 'audioOnly' || rec.npcSpeech === 'textOnly'
      ? rec.npcSpeech
      : rec.npcSpeech === 0
        ? 'audioOnly'
        : rec.npcSpeech === 1
          ? 'textOnly'
          : rec.npcSpeech === 2
            ? 'audioAndText'
            : (defaults.npcSpeech ?? DEFAULT_NPC_SPEECH_MODE_113C)

  const optionsMusic =
    typeof rec.optionsMusic === 'boolean'
      ? rec.optionsMusic
      : (defaults.optionsMusic ?? DEFAULT_OPTIONS_MUSIC)

  const alwaysShowStatRanges =
    typeof rec.alwaysShowStatRanges === 'boolean' ? rec.alwaysShowStatRanges : defaults.alwaysShowStatRanges
  const showItemLevel =
    typeof rec.showItemLevel === 'boolean' ? rec.showItemLevel : defaults.showItemLevel
  const showSocketCount =
    typeof rec.showSocketCount === 'boolean' ? rec.showSocketCount : defaults.showSocketCount
  const showEtherealTag =
    typeof rec.showEtherealTag === 'boolean' ? rec.showEtherealTag : defaults.showEtherealTag
  const showRuneNumbers =
    typeof rec.showRuneNumbers === 'boolean' ? rec.showRuneNumbers : defaults.showRuneNumbers
  const showItemStatRanges =
    typeof rec.showItemStatRanges === 'boolean' ? rec.showItemStatRanges : defaults.showItemStatRanges
  const extraItemContext =
    typeof rec.extraItemContext === 'boolean' ? rec.extraItemContext : defaults.extraItemContext
  const keyBindings = sanitizeKeyBindings(rec.keyBindings)
  const hudLayoutMode: HudLayoutMode = normalizeHudLayoutMode(
    rec.hudLayoutMode,
    defaults.hudLayoutMode ?? DEFAULT_HUD_LAYOUT_MODE,
  )
  const mobileJoystickMode: MobileJoystickMode = normalizeMobileJoystickMode(
    rec.mobileJoystickMode,
    defaults.mobileJoystickMode ?? DEFAULT_MOBILE_JOYSTICK_MODE,
  )
  const mobileJoystickAnchorRx = normalizeJoystickAnchorRatio(rec.mobileJoystickAnchorRx, 0.02, 0.45)
  const mobileJoystickAnchorRy = normalizeJoystickAnchorRatio(rec.mobileJoystickAnchorRy, 0.25, 0.95)
  const skillWheelBankMode: SkillWheelBankMode =
    rec.skillWheelBankMode === 'toggle' || rec.skillWheelBankMode === 'hold'
      ? rec.skillWheelBankMode
      : (defaults.skillWheelBankMode ?? DEFAULT_SKILL_WHEEL_BANK_MODE)
  const mobileAutoPickupGoldAndPotions: boolean | undefined =
    typeof rec.mobileAutoPickupGoldAndPotions === 'boolean'
      ? rec.mobileAutoPickupGoldAndPotions
      : undefined
  const mobileHapticsEnabled: boolean | undefined =
    typeof rec.mobileHapticsEnabled === 'boolean'
      ? rec.mobileHapticsEnabled
      : undefined
  const multiboxEnabled: boolean =
    typeof rec.multiboxEnabled === 'boolean' ? rec.multiboxEnabled : DEFAULT_MULTIBOX_ENABLED
  const multiboxAudioFocusPolicy: MultiboxAudioFocusPolicy =
    rec.multiboxAudioFocusPolicy === 'all' || rec.multiboxAudioFocusPolicy === 'focus-only'
      ? rec.multiboxAudioFocusPolicy
      : DEFAULT_MULTIBOX_AUDIO_FOCUS_POLICY
  const multiboxAlertSoundEnabled: boolean =
    typeof rec.multiboxAlertSoundEnabled === 'boolean'
      ? rec.multiboxAlertSoundEnabled
      : DEFAULT_MULTIBOX_ALERT_SOUND_ENABLED
  const alwaysRun: boolean =
    typeof rec.alwaysRun === 'boolean' ? rec.alwaysRun : (defaults.alwaysRun ?? true)
  const popupHirelingDisabled: boolean =
    typeof rec.popupHirelingDisabled === 'boolean'
      ? rec.popupHirelingDisabled
      : (defaults.popupHirelingDisabled ?? false)
  const showHpText: boolean =
    typeof rec.showHpText === 'boolean' ? rec.showHpText : (defaults.showHpText ?? false)
  const showMpText: boolean =
    typeof rec.showMpText === 'boolean' ? rec.showMpText : (defaults.showMpText ?? false)
  const automapCenter: boolean =
    typeof rec.automapCenter === 'boolean' ? rec.automapCenter : (defaults.automapCenter ?? true)

  return {
    version: 1,
    serverHost,
    onlineTransport,
    lang,
    lightingPreset,
    lightQuality,
    gamma,
    contrast,
    automapReveal,
    automapShowMonsters,
    automapShowShrines,
    automapShowWaypoints,
    viewport,
    worldRenderFps,
    graphicsQuality,
    showBasePlusBonusStats,
    showBasePlusBonusSkills,
    showStatGainTooltips,
    showWeaponDamageFormula,
    showAdvancedStatsButton,
    showUniqueSetBeams,
    alwaysShowUniqueSetLabels,
    weatherOverride,
    audioMuted,
    masterVolume,
    musicVolume,
    soundMode,
    positionalBias,
    npcSpeech,
    optionsMusic,
    alwaysShowStatRanges,
    showItemLevel,
    showSocketCount,
    showEtherealTag,
    showRuneNumbers,
    showItemStatRanges,
    extraItemContext,
    keyBindings,
    hudLayoutMode,
    mobileJoystickMode,
    ...(mobileJoystickAnchorRx !== undefined && mobileJoystickAnchorRy !== undefined
      ? { mobileJoystickAnchorRx, mobileJoystickAnchorRy }
      : {}),
    multiboxEnabled,
    multiboxAudioFocusPolicy,
    multiboxAlertSoundEnabled,
    alwaysRun,
    popupHirelingDisabled,
    showHpText,
    showMpText,
    automapCenter,
    ...(skillWheelBankMode !== undefined ? { skillWheelBankMode } : {}),
    ...(mobileAutoPickupGoldAndPotions !== undefined ? { mobileAutoPickupGoldAndPotions } : {}),
    ...(mobileHapticsEnabled !== undefined ? { mobileHapticsEnabled } : {}),
  }
}

export function parseClientSettingsJson(
  jsonStr: string | null | undefined,
  options?: {
    readonly defaultLang?: GameLang | undefined
    readonly pageProtocol?: string | undefined
  },
): ClientSettings {
  if (typeof jsonStr !== 'string' || jsonStr.trim() === '') {
    return createDefaultClientSettings(options?.defaultLang)
  }
  try {
    let parsed: unknown = JSON.parse(jsonStr)
    // 2026-12-16 hotfix: the previous default persisted `onlineTransport: 'realm-api'` into
    // every visitor's localStorage before the realm API server existed, which broke Battle.net
    // login (GET/POST /api/v1/* -> 404). While the deployment default is legacy-bncs, migrate
    // that auto-written value back to the default; an explicitly requested transport still wins.
    if (
      DEFAULT_ONLINE_TRANSPORT !== 'realm-api' &&
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).onlineTransport === 'realm-api'
    ) {
      parsed = { ...(parsed as Record<string, unknown>), onlineTransport: undefined }
    }
    return sanitizeClientSettings(parsed, options)
  } catch {
    return createDefaultClientSettings(options?.defaultLang)
  }
}
