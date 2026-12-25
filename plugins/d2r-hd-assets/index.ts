/**
 * Diablo II: Resurrected HD Skill VFX Plugin (`plugins/d2r-hd-assets/index.ts`).
 *
 * Bridges the decoupled `ctx.d2rVfx` PopcornFX v2 runtime module for all 7 classic
 * player classes and Act 1–5 monsters, elite affixes, SuperUniques, and Act Bosses.
 *
 * - Default disabled (`defaultEnabled: false`): zero network requests and zero GPU memory when off.
 * - `d2rVfx` (`public/d2r-vfx/`): native PopcornFX v2 skill, missile, overlay, and boss/monster VFX.
 * - Static 2D UI & icons live in the separate `d2r-hd-ui` plugin (`public/d2r-ui/`).
 * - Disabling immediately releases all GPU/CPU caches and restores 100% vanilla 1.13c graphics.
 */

import type {
  D2rVfxQualityPreset,
  D2WebPlugin,
  PluginContext,
  PluginInstance,
  PluginStatus,
} from '../../src/client/plugin-host/api.ts'

const D2R_SETTING_KEYS = new Set<string>([
  'skillVfxEnabled',
  'vfxBloomEnabled',
  'vfxLightsEnabled',
  'qualityPreset',
])

export function createD2rHdAssetsPlugin(): D2WebPlugin {
  return {
    id: 'd2r-hd-assets',
    name: {
      zh: '暗黑2重制版高清技能特效 (D2R VFX)',
      en: 'Diablo II: Resurrected HD Skill VFX',
    },
    description: {
      zh: '非 1.13c 高清视觉增强：通过原生 PopcornFX v2 管线呈现全部 7 大职业与 Act 1–5 怪物、精英及关底 Boss 的技能、投射物、光环、诅咒、战吼与状态特效。角色、怪物与场景保持经典 2D，静态 UI 与图标位于独立的 d2r-hd-ui 插件。默认关闭，关闭后立即恢复原版 1.13c。',
      en: 'Non-1.13c HD visual upgrade powered by a native PopcornFX v2 pipeline covering all 7 player classes and Act 1–5 monsters, elites, and Act Bosses (casts, missiles, summons/traps, auras, curses, warcries, and overlays). Units and terrain stay classic 2D; static UI & icons live in d2r-hd-ui. Off by default with instant vanilla 1.13c restore.',
    },
    defaultEnabled: false,
    settings: [
      {
        kind: 'boolean',
        key: 'skillVfxEnabled',
        label: {
          zh: '启用高清技能与法术特效（全职业与 Act 1–5 怪物）',
          en: 'Enable HD Skill VFX (All 7 Classes & Act 1–5 Monsters)',
        },
        default: true,
      },
      {
        kind: 'boolean',
        key: 'vfxBloomEnabled',
        label: { zh: '技能特效 HDR 泛光 (Bloom)', en: 'VFX HDR Bloom' },
        default: true,
        shownWhen: [{ key: 'skillVfxEnabled', is: [true] }],
      },
      {
        kind: 'boolean',
        key: 'vfxLightsEnabled',
        label: { zh: '技能特效动态光源', en: 'VFX Dynamic Lights' },
        default: true,
        shownWhen: [{ key: 'skillVfxEnabled', is: [true] }],
      },
      {
        kind: 'select',
        key: 'qualityPreset',
        label: { zh: '渲染画质预设', en: 'Quality Preset' },
        default: 'auto',
        options: [
          { value: 'auto', label: { zh: '自动（高分屏 2×）', en: 'Auto (2x on HiDPI)' } },
          { value: '2x', label: { zh: '高清 2×', en: 'High (2x)' } },
          { value: '1x', label: { zh: '标准 1×', en: 'Standard (1x)' } },
        ],
      },
    ],
    activate(ctx: PluginContext): PluginInstance {
      const readBool = (key: string): boolean => ctx.settings.get(key) !== false
      const readQualityPreset = (): D2rVfxQualityPreset => {
        const raw = ctx.settings.get('qualityPreset')
        return raw === '1x' || raw === '2x' ? raw : 'auto'
      }

      const applyFromSettings = (): void => {
        const skillVfxEnabled = readBool('skillVfxEnabled')
        const qualityPreset = readQualityPreset()

        ctx.d2rVfx.setConfig({
          enabled: skillVfxEnabled,
          qualityPreset,
          bloomEnabled: readBool('vfxBloomEnabled'),
          lightsEnabled: readBool('vfxLightsEnabled'),
        })
      }

      applyFromSettings()
      if (ctx.d2rVfx.getConfig().enabled) {
        void ctx.d2rVfx.ensureCatalogLoaded()
      }

      const unsubSettings = ctx.settings.subscribe((key) => {
        if (!D2R_SETTING_KEYS.has(key)) return
        applyFromSettings()
        if (ctx.d2rVfx.getConfig().enabled) {
          void ctx.d2rVfx.ensureCatalogLoaded()
        }
        ctx.notifyStatusChanged()
      })

      const unsubVfx = ctx.d2rVfx.subscribe(() => {
        ctx.notifyStatusChanged()
      })

      const getStatus = (): PluginStatus => {
        const vs = ctx.d2rVfx.getCatalogStatus()
        const vfxOn = ctx.d2rVfx.getConfig().enabled

        if (!vfxOn) {
          return {
            level: 'ok',
            text: { zh: '已启用（技能特效已关闭）', en: 'Enabled (skill VFX off)' },
          }
        }
        if (vs.state === 'error') {
          return {
            level: 'warn',
            text: {
              zh: `D2R 特效清单加载失败（${vs.error ?? 'error'}）`,
              en: `D2R VFX catalog failed to load (${vs.error ?? 'error'})`,
            },
          }
        }
        if (vs.failedAssets > 0) {
          return {
            level: 'warn',
            text: {
              zh: `部分 D2R 特效资源加载失败（${vs.failedAssets} 项）`,
              en: `Some D2R VFX assets failed to load (${vs.failedAssets})`,
            },
          }
        }
        if (vs.state === 'loading' || vs.state === 'idle') {
          return {
            level: 'ok',
            text: {
              zh: '正在加载 D2R 技能特效清单…',
              en: 'Loading D2R skill VFX catalog…',
            },
          }
        }
        return {
          level: 'ok',
          text: {
            zh: `已启用：特效包 ${vs.loadedPacks}/${vs.availablePacks}`,
            en: `Active: VFX packs ${vs.loadedPacks}/${vs.availablePacks}`,
          },
        }
      }

      return {
        getStatus,
        deactivate(): void {
          unsubSettings()
          unsubVfx()
          ctx.d2rVfx.resetToVanilla()
        },
      }
    },
  }
}

export const d2rHdAssetsPlugin: D2WebPlugin = createD2rHdAssetsPlugin()
export default d2rHdAssetsPlugin
