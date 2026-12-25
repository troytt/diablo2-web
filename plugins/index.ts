/**
 * Built-in plugins registry (`plugins/index.ts`).
 *
 * Includes 15 gameplay & QoL plugins and the grouped searchable ModMenu
 * contributed by David-Rodden (https://github.com/David-Rodden/diablo2-browser).
 * Special thanks to David-Rodden for contributing these plugins!
 * 特别感谢 David-Rodden 贡献这 15 款实用插件与分组搜索插件菜单！
 */

import type { D2WebPlugin, MenuLayout } from '../src/client/plugin-host/api.ts'
import { autoCombatPlugin } from './auto-combat/index.ts'
import { autoGoldPickupPlugin } from './auto-gold-pickup/index.ts'
import { automapRevealPlugin } from './automap-reveal/index.ts'
import { autoPotionPlugin } from './auto-potion/index.ts'
import { beltRefillPlugin } from './belt-refill/index.ts'
import { characterSkinsPlugin } from './character-skins/index.ts'
import { d2rHdUiPlugin } from './d2r-hd-ui/index.ts'
import { d2rHdAssetsPlugin } from './d2r-hd-assets/index.ts'
import { dragInteractPlugin } from './drag-interact/index.ts'
import { dropTrackerPlugin } from './drop-tracker/index.ts'
import { experienceBarPlugin } from './experience-bar/index.ts'
import { extendedViewportsPlugin } from './extended-viewports/index.ts'
import { groundItemBeamPlugin } from './ground-item-beam/index.ts'
import { hudEnhancementsPlugin } from './hud-enhancements/index.ts'
import { itemForgePlugin } from './item-forge/index.ts'
import { itemInfoPlugin } from './item-info/index.ts'
import { killStatsPlugin } from './kill-stats/index.ts'
import { lootAlertsPlugin } from './loot-alerts/index.ts'
import { lowLifeWarningPlugin } from './low-life-warning/index.ts'
import { monsterResistsPlugin } from './monster-resists/index.ts'
import { nextGamePlugin } from './next-game/index.ts'
import { pathGuidePlugin } from './path-guide/index.ts'
import { quickCastPlugin } from './quick-cast/index.ts'
import { runTimerPlugin } from './run-timer/index.ts'
import { stashDepositAllPlugin } from './stash-deposit-all/index.ts'
import { townPortalKeyPlugin } from './town-portal-key/index.ts'
import { tradeHallPlugin } from './trade-hall/index.ts'
import { upgradeHintsPlugin } from './upgrade-hints/index.ts'

export const BUILTIN_PLUGINS: readonly D2WebPlugin[] = [
  killStatsPlugin,
  dropTrackerPlugin,
  automapRevealPlugin,
  extendedViewportsPlugin,
  hudEnhancementsPlugin,
  characterSkinsPlugin,
  d2rHdUiPlugin,
  d2rHdAssetsPlugin,
  groundItemBeamPlugin,
  quickCastPlugin,
  nextGamePlugin,
  tradeHallPlugin,
  dragInteractPlugin,
  stashDepositAllPlugin,
  experienceBarPlugin,
  autoGoldPickupPlugin,
  autoCombatPlugin,
  autoPotionPlugin,
  beltRefillPlugin,
  townPortalKeyPlugin,
  lowLifeWarningPlugin,
  upgradeHintsPlugin,
  pathGuidePlugin,
  itemInfoPlugin,
  itemForgePlugin,
  lootAlertsPlugin,
  monsterResistsPlugin,
  runTimerPlugin,
]

export const PLUGIN_MENU_LAYOUT: MenuLayout = {
  groupOf: {
    'auto-combat': 'combat',
    'auto-potion': 'combat',
    'belt-refill': 'combat',
    'town-portal-key': 'combat',
    'low-life-warning': 'combat',
    'quick-cast': 'combat',
    'drag-interact': 'combat',
    'monster-resists': 'combat',
    'item-info': 'loot',
    'item-forge': 'loot',
    'loot-alerts': 'loot',
    'upgrade-hints': 'loot',
    'ground-item-beam': 'loot',
    'auto-gold-pickup': 'loot',
    'stash-deposit-all': 'loot',
    'path-guide': 'map',
    'automap-reveal': 'map',
    'kill-stats': 'tracking',
    'drop-tracker': 'tracking',
    'run-timer': 'tracking',
    'experience-bar': 'tracking',
    'hud-enhancements': 'interface',
    'character-skins': 'interface',
    'd2r-hd-ui': 'interface',
    'd2r-hd-assets': 'interface',
    'extended-viewports': 'interface',
    'next-game': 'interface',
    'trade-hall': 'interface',
  },
  plain: {
    'path-guide': {
      description: {
        zh: '告诉你当前任务下一步去哪：地面和小地图上画出路线，会用你已有的小站，并给路上的门和任务物件描边。（作者：David-Rodden，感谢贡献！）',
        en: 'Shows where to go next for your current quest. The route is drawn on the ground and the minimap, it uses the waypoints you have, and doors and quest objects along the way get an outline. (Author: David-Rodden — Special thanks for contributing!)',
      },
    },
    'automap-reveal': {
      name: { zh: '地图全开', en: 'Map Reveal' },
      description: {
        zh: '揭开本层或整幕的小地图，放大小站图标，标出附近的怪物和神龛，还能换光照和天气。',
        en: 'Reveals the automap for this level or the whole act, makes waypoint icons easier to spot, and marks nearby monsters and shrines. You can also change the lighting and weather.',
      },
      settings: {
        mode: { zh: '揭开范围', en: 'Reveal' },
        lightingPreset: { zh: '光照', en: 'Lighting' },
        weatherOverride: { zh: '天气', en: 'Weather' },
        showMonsters: { zh: '标出附近怪物', en: 'Mark nearby monsters' },
        showShrines: { zh: '标出神龛和类型', en: 'Mark shrines and their type' },
        showWaypoints: { zh: '放大小站图标', en: 'Bigger waypoint icons' },
      },
    },
    'ground-item-beam': {
      name: { zh: '掉落光柱', en: 'Loot Beams' },
      description: {
        zh: '暗金和套装物品落地时冒出一道光柱，名字一直显示，点名字就能捡。',
        en: 'Unique and set items get a beam of light when they drop, and their names stay on screen so you can click them to pick up.',
      },
      settings: {
        showUniqueSetBeams: { zh: '暗金和套装显示光柱', en: 'Beams on unique and set items' },
        alwaysShowUniqueSetLabels: { zh: '名字一直显示', en: 'Keep their names on screen' },
      },
    },
    'hud-enhancements': {
      name: { zh: '角色面板增强', en: 'Character Sheet Extras' },
      description: {
        zh: '属性和技能点按“基础+加成”显示，悬停属性时显示再加一点的效果，悬停伤害时显示怎么算出来的，支持高级属性、符文序号以及套装/暗金/符文之语变量范围显示。',
        en: 'Shows stats and skill points as base + bonus, what one more point in a stat gets you, how your damage numbers are worked out, plus advanced stats, rune numbers, and variable stat ranges on Set/Unique/Runeword gear.',
      },
      settings: {
        showBasePlusBonusStats: { zh: '属性显示 基础+加成', en: 'Stats as base + bonus' },
        showStatGainTooltips: { zh: '悬停属性显示加一点的效果', en: 'What +1 point gives, on hover' },
        showBasePlusBonusSkills: { zh: '技能点显示 基础+加成', en: 'Skill points as base + bonus' },
        showWeaponDamageFormula: { zh: '悬停伤害显示算法', en: 'Damage formula on hover' },
        showAdvancedStatsButton: { zh: '角色面板显示高级属性页按钮', en: 'Advanced stats button on character sheet' },
        showRuneNumbers: { zh: '符文名称显示序号 (#1~#33)', en: 'Show rune numbers (#1~#33)' },
        showItemStatRanges: { zh: '套装/暗金/符文之语显示变量范围 [最小-最大]', en: 'Show variable stat ranges [min-max] on Set/Unique/Runeword gear' },
      },
    },
    'quick-cast': {
      name: { zh: '快捷施法', en: 'Quick Cast' },
      description: {
        zh: '按下绑定的技能快捷键时直接在鼠标处施放，而不是只切换技能。绑定方法和原版一样：按 S 打开技能列表，悬停技能后按 F1-F8。城里不能放技能、冷却等规则照旧。',
        en: 'A bound skill hotkey casts the skill at your cursor instead of only switching to it. Bind keys the usual way: press S, hover a skill, press F1-F8. Town and cooldown rules still apply.',
      },
    },
    'next-game': {
      name: { zh: '下一局 (+1)', en: 'Next Game (+1)' },
      description: {
        zh: '工具栏多一个“+1”按钮：退出当前游戏，进入房间名尾号加一的新游戏，不用回大厅，直接出现在本幕城镇。',
        en: 'Adds a +1 button to the toolbar. It leaves this game and joins the next one (same name, number plus one) without the trip back to the lobby, so you land straight in town.',
      },
    },
    'kill-stats': {
      description: {
        zh: '按账号和角色记下普通、噩梦、地狱的击杀数，首领和超级精英单独计。',
        en: 'Counts your kills per account and character on Normal, Nightmare and Hell, with bosses and super uniques counted separately.',
      },
    },
    'drop-tracker': {
      description: {
        zh: '记下掉落的每件套装、暗金和符文（r01-r33），有单独的统计页，可以导出 JSON。',
        en: 'Logs every set item, unique and rune (r01-r33) that drops, with its own stats page and a JSON export.',
      },
    },
    'extended-viewports': {
      name: { zh: '画面尺寸', en: 'Screen Size' },
      description: {
        zh: '从 PD2 的分辨率列表里选更大或更宽的画面（默认 1068×600），和工具栏里的设置是同一个。',
        en: 'Pick a bigger or wider view from the PD2 resolution list (1068×600 by default). It is the same setting as the one in the toolbar.',
      },
      settings: { viewport: { zh: '画面尺寸', en: 'View size' } },
    },
    'item-forge': {
      name: { zh: '单机物品工坊', en: 'Single-Player Item Forge' },
      description: {
        zh: '仅限单机模式：可任意构造暗金、套装、符文之语与自定义属性/官方词缀/凹槽镶嵌物品，实时预览原版浮窗并直接掉落在角色脚下地面。',
        en: 'Single-Player only: construct Unique, Set, Runeword, or custom items with official affixes, custom stats, and socket fillers, preview the authentic tooltip, and drop straight to the ground.',
      },
      settings: {
        showFloatingButton: { zh: '游戏内显示工坊快捷按钮', en: 'Show floating forge button in-game' },
        showToolbarShortcut: { zh: '顶部工具栏显示物品工坊入口', en: 'Show Item Forge shortcut in toolbar' },
      },
    },
    'd2r-hd-ui': {
      name: { zh: '暗黑2重制版高清界面与图标 (D2R HD UI)', en: 'Diablo II: Resurrected HD UI & Icons' },
      description: {
        zh: '把全部静态界面与图标换成暗黑2重制版高清资源（物品/技能图标、横向技能树、底部 HUD、血蓝球、光标、头像、任务图标、全部面板及登录前界面）。纯 2D 零显存开销，默认关闭，关掉立刻恢复原版 1.13c，与 3D 模型/特效插件完全独立。',
        en: 'Replaces all static UI and icons with Diablo II: Resurrected HD art (item/skill icons, horizontal skill tree, bottom HUD, globes, cursors, portraits, quest icons, all panels, and pre-game frontend). Pure 2D with zero VRAM cost, off by default, instant vanilla 1.13c restore, independent from 3D models & VFX.',
      },
      settings: {
        itemIconsEnabled: { zh: '4× 高清物品图标', en: '4x HD item icons' },
        skillIconsEnabled: { zh: '高清技能图标', en: 'HD skill icons' },
        skillPanelEnabled: { zh: '重制版横向技能树面板', en: 'D2R skill tree panel' },
        hudEnabled: { zh: '底部控制栏、血蓝球与边框', en: 'Bottom HUD, globes & borders' },
        panelsEnabled: { zh: '全部游戏内面板与菜单', en: 'All in-game panels & menus' },
        cursorsEnabled: { zh: '重制版高清光标', en: 'D2R HD cursors' },
        portraitsEnabled: { zh: '高清头像与任务图标', en: 'HD portraits & quest icons' },
        frontendEnabled: { zh: '登录/主菜单/选人/大厅界面', en: 'Pre-game frontend & lobby UI' },
        automapEnabled: { zh: '高清小地图', en: 'HD automap' },
      },
    },
    'd2r-hd-assets': {
      name: { zh: '暗黑2重制版高清技能特效 (D2R VFX)', en: 'Diablo II: Resurrected HD Skill VFX' },
      description: {
        zh: '把全部 7 大职业与 Act 1–5 怪物、精英及关底 Boss 的技能与法术特效替换为暗黑2重制版高清粒子特效（静态 UI 与图标位于独立的 d2r-hd-ui 插件）。角色、怪物与地形保持经典 2D；默认关闭不占流量与显存，关闭立刻恢复原版 1.13c。',
        en: 'Replaces skill and spell VFX across all 7 player classes and Act 1–5 monsters, elites, and Act Bosses with Diablo II: Resurrected HD particle effects (static UI and icons live in the separate d2r-hd-ui plugin). Characters, monsters, and terrain stay classic 2D. Off by default with zero network or GPU cost; turning it off restores plain 1.13c immediately.',
      },
      settings: {
        skillVfxEnabled: { zh: '高清技能与法术特效（全职业与 Act 1–5 怪物）', en: 'HD skill VFX (all classes & Act 1–5 monsters)' },
        vfxBloomEnabled: { zh: '技能特效 HDR 泛光', en: 'VFX HDR bloom' },
        vfxLightsEnabled: { zh: '技能特效动态光源', en: 'VFX dynamic lights' },
        qualityPreset: { zh: '画质预设', en: 'Quality preset' },
      },
    },
  },
}
