import { resolveOverheadBubbleText113c } from '../../common/chat/chat-113c.ts'
import {
  layoutGroundItemLabels,
  resolveGroundItemMetadata,
  type GroundItemLabelBox,
  type GroundItemLabelInput,
} from '../../common/items/ground-items.ts'
import { formatPersonalizedItemName113c } from '../../common/items/item-bridge.ts'
import { resolvePlayerClassTokenForUnit, shouldMinionSkinApply } from '../../common/units/character-skin.ts'
import { getMonsterKindByClassId } from '../../common/units/monsters-data.ts'
import { getNpcDisplayNameByHcIdx, getNpcPixHeight113c, isTownNpcHcIdx } from '../../common/units/npc-table.ts'
import { getLevelNames } from '../../common/world/level-names-zh.ts'
import { isObjectSelectableInMode, resolveObjectDisplayName } from '../../common/world/objects-meta.ts'
import { OBJECTS_TXT_113C } from '../../common/world/objects-txt-113c.ts'
import { getTblLang, lookupTbl } from '../i18n/lang.ts'
import { getGlobalCharacterSkinService } from '../render/character-skin-cache.ts'
import type { D2ColorCode } from '../ui/font.ts'
import type { GroundItemBeamDescriptor, HudManager } from '../ui/hud-manager.ts'
import type { SceneFrameSnapshot } from '../view/scene-source.ts'
import { HIRELING_CLASS_IDS, resolveGroundItemLootBeamQuality } from './automap-markers.ts'
import { resolveGroundItemRawCode, type SceneGroundItemBeam } from './ground-item-beam-pass.ts'
import type { LegacySceneRenderContextFields, SceneSourceRenderContext } from './scene-context.ts'
import { capGroundItemLabels } from './vfx-budget.ts'

const FONT16_LABEL_WIDTH_CACHE = new WeakMap<object, Map<string, number>>()

const FONT16_LABEL_WIDTH_MAX = 2048

function measureFont16LabelWidthCached(
  font: { measureText(text: string, fontName: 'font16'): number },
  labelText: string,
): number {
  let byText = FONT16_LABEL_WIDTH_CACHE.get(font)
  if (byText === undefined) {
    byText = new Map<string, number>()
    FONT16_LABEL_WIDTH_CACHE.set(font, byText)
  }
  const hit = byText.get(labelText)
  if (hit !== undefined) return hit
  const width = font.measureText(labelText, 'font16') + 8
  if (byText.size >= FONT16_LABEL_WIDTH_MAX) {
    const oldest = byText.keys().next().value
    if (oldest !== undefined) byText.delete(oldest)
  }
  byText.set(labelText, width)
  return width
}

interface CachedHudLabelLayout {
  readonly vpW: number
  readonly vpH: number
  readonly sig: string
  readonly boxes: readonly GroundItemLabelBox[]
}

const HUD_LABEL_LAYOUT_CACHE = new WeakMap<object, CachedHudLabelLayout>()
const scratchPrecollectedBeamQuality = new Map<number, 'unique' | 'set'>()

function syncHudGroundItemBeams(
  hudManager: HudManager,
  next: readonly SceneGroundItemBeam[],
): void {
  if (next.length === 0) {
    if (hudManager.groundItemBeams.length !== 0) {
      hudManager.groundItemBeams = []
    }
    return
  }
  const prev = hudManager.groundItemBeams
  if (prev.length === next.length) {
    let same = true
    for (let i = 0; i < next.length; i += 1) {
      const a = prev[i]!
      const b = next[i]!
      if (
        a.id !== b.id ||
        a.quality !== b.quality ||
        a.screenX !== b.screenX ||
        a.screenY !== b.screenY ||
        a.isHovered !== b.isHovered
      ) {
        same = false
        break
      }
    }
    if (same) return
  }
  const copy: GroundItemBeamDescriptor[] = new Array(next.length)
  for (let i = 0; i < next.length; i += 1) {
    const b = next[i]!
    copy[i] = {
      id: b.id,
      quality: b.quality,
      screenX: b.screenX,
      screenY: b.screenY,
      isHovered: b.isHovered,
    }
  }
  hudManager.groundItemBeams = copy
}

export function renderSceneHudPass(
  ctx: SceneSourceRenderContext,
  hudManager: HudManager,
  snapshot: SceneFrameSnapshot,
  hudNowMs: number,
  camX: number,
  camY: number,
  precollectedBeams?: readonly SceneGroundItemBeam[],
): void {
  const vpW = snapshot.viewportProfile.width
  const vpH = snapshot.viewportProfile.height
  const showAll = hudManager.showGroundLabels
  const groundEnhancements =
    typeof hudManager.getGroundItemEnhancements === 'function'
      ? hudManager.getGroundItemEnhancements()
      : { showUniqueSetBeams: false, alwaysShowUniqueSetLabels: false }
  const showBeams = groundEnhancements.showUniqueSetBeams
  const alwaysShowUniqueSetLabels = groundEnhancements.alwaysShowUniqueSetLabels
  const isEn = getTblLang() === 'ENG'
  const labelInputs: GroundItemLabelInput[] = []
  const hasPrecollectedBeams = precollectedBeams !== undefined
  const groundItemBeams: GroundItemBeamDescriptor[] | null = hasPrecollectedBeams ? null : []
  scratchPrecollectedBeamQuality.clear()
  if (precollectedBeams !== undefined && precollectedBeams.length > 0) {
    for (let i = 0; i < precollectedBeams.length; i += 1) {
      const b = precollectedBeams[i]!
      scratchPrecollectedBeamQuality.set(b.id, b.quality)
    }
  }
  const overheadBubbles: Array<{
    readonly unitType: string
    readonly unitId: number
    readonly text: string
    readonly color: number
    readonly screenX: number
    readonly screenY: number
  }> = []
  let hoveredNpcLabel: {
    readonly text: string
    readonly screenX: number
    readonly screenY: number
    readonly color?: D2ColorCode
    readonly hpRatio128?: number
    readonly category?: 'npc' | 'object' | 'player' | 'merc' | 'decoy' | 'warp'
  } | null = null
  const externalHoveredId = (ctx as SceneSourceRenderContext & LegacySceneRenderContextFields).hoveredUnit?.id
  // D2Client.dll 0x6FB70D30..0x6FB70D46: suppress unit-under-mouse drawing when borderType == 3 (both side panels open).
  const bothSidePanelsOpen = Boolean(
    hudManager.leftPanel !== 'none' && hudManager.rightPanel !== 'none',
  )

  for (const u of snapshot.entities.unitDrawables) {
    if (u.overheadText && !u.isCorpse) {
      const resolvedOverhead = resolveOverheadBubbleText113c(
        u.overheadText,
        u.unitKind,
        isEn ? 'ENG' : 'CHI',
      )
      const bothPanelsOpenForOverhead =
        hudManager.leftPanel !== 'none' && hudManager.rightPanel !== 'none'
      if (resolvedOverhead && !bothPanelsOpenForOverhead) {
        const screenX = Math.round(u.worldX - camX + vpW / 2)
        // D2Client.dll 0x6FB2DC4C (-30 = -0x1E for players) & 0x6FB2DAEC (-10 = -0x0A for monsters/objects).
        const yOffset = u.unitKind === 'player' ? -30 : -10
        const screenY = Math.round(u.worldY - camY + vpH / 2) + yOffset
        overheadBubbles.push({
          unitType: u.unitKind,
          unitId: u.unitId,
          text: resolvedOverhead,
          color: u.overheadColor ?? 0,
          screenX,
          screenY,
        })
      }
    }
    const isUnitHovered =
      !bothSidePanelsOpen &&
      (u.isHovered || (externalHoveredId !== undefined && u.unitId === externalHoveredId))
    if (isUnitHovered) {
      const mk = u.unitKind === 'monster' ? getMonsterKindByClassId(u.classId) : undefined
      const isDummyMonster =
        u.unitKind === 'monster' &&
        !isTownNpcHcIdx(u.classId) &&
        (mk?.nameKey?.toLowerCase() === 'dummy' ||
          u.name === 'Dummy' ||
          u.name === 'An Evil Force' ||
          u.name === '一股邪恶力量' ||
          u.name === '一股邪惡力量' ||
          u.nameZh === '一股邪恶力量' ||
          u.nameZh === '一股邪惡力量')
      const isMercUnit = u.unitKind === 'monster' && ((((u.flags ?? 0) & 0x200) !== 0) || HIRELING_CLASS_IDS.has(u.classId))
      const isShadowUnit = u.unitKind === 'monster' && (u.classId === 0x1a1 || u.classId === 0x1a2)
      const isDecoyUnit = u.unitKind === 'monster' && u.classId === 0x164
      if (u.unitKind === 'player' && !u.isLocalPlayer) {
        // D2Client.dll 0x6FB70E38..0x6FB70E88 -> 0x6FB70450: remote player (or corpse) overhead name + HP bar at y - 72.
        const tblLang = isEn ? 'ENG' : 'CHI'
        const baseName = u.name ?? ''
        if (baseName) {
          const screenX = Math.round(u.worldX - camX + vpW / 2)
          const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
          if (u.isCorpse || u.mode === 17) {
            const corpseWord = lookupTbl('string#2315', tblLang) ?? (isEn ? 'Corpse' : '屍體')
            const label = formatPersonalizedItemName113c(baseName, corpseWord, tblLang)
            hoveredNpcLabel = { text: label, screenX, screenY, color: 'red', hpRatio128: 0, category: 'player' }
          } else {
            const hpPct = Math.max(0, Math.min(100, Math.trunc((u.lifePct * 100) / 128)))
            hoveredNpcLabel = {
              text: baseName,
              screenX,
              screenY,
              color: u.isHostile ? 'red' : 'white',
              hpRatio128: Math.trunc((hpPct * 128) / 100),
              category: 'player',
            }
          }
        }
      } else if (isShadowUnit || (isMercUnit && !u.isCorpse)) {
        // D2Client.dll 0x6FB70EBF..0x6FB70FBE -> 0x6FB707C0: Shadow Warrior/Master (417/418) & merc (UNITFLAG_ISMERC 0x200) overhead bar at y - 72.
        const tblLang = isEn ? 'ENG' : 'CHI'
        const resolvedMkName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) : undefined
        const label =
          (isEn ? (u.name || resolvedMkName || u.nameZh) : (u.nameZh || resolvedMkName || u.name)) ?? ''
        if (label) {
          const screenX = Math.round(u.worldX - camX + vpW / 2)
          const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
          hoveredNpcLabel = {
            text: label,
            screenX,
            screenY,
            color: 'white',
            hpRatio128: Math.max(0, Math.min(128, Math.trunc(u.lifePct))),
            category: 'merc',
          }
        }
      } else if (isDecoyUnit && !u.isCorpse && u.mode !== 0 && u.mode !== 12 && u.ownerId) {
        // D2Client.dll 0x6FB70EEB..0x6FB70F3B -> 0x6FB70390: Amazon Decoy (356) disguised as owner player overhead bar.
        const ownerEnt = snapshot.entities.unitDrawables.find(
          (p) => p.unitKind === 'player' && p.unitId === u.ownerId,
        )
        if (ownerEnt?.name) {
          const screenX = Math.round(u.worldX - camX + vpW / 2)
          const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
          hoveredNpcLabel = {
            text: ownerEnt.name,
            screenX,
            screenY,
            color: ownerEnt.isHostile ? 'red' : 'white',
            hpRatio128: Math.max(0, Math.min(128, Math.trunc(ownerEnt.lifePct))),
            category: 'decoy',
          }
        }
      } else if (
        u.unitKind === 'monster' &&
        !u.isCorpse &&
        !isDummyMonster &&
        (u.isNpc || isTownNpcHcIdx(u.classId) || mk?.interact)
      ) {
        const tblLang = isEn ? 'ENG' : 'CHI'
        const resolvedMkName = mk?.nameKey ? lookupTbl(mk.nameKey, tblLang) : undefined
        const npcText =
          getNpcDisplayNameByHcIdx(u.classId, tblLang) ??
          (isEn
            ? (u.name || resolvedMkName || u.nameZh)
            : (u.nameZh || resolvedMkName || u.name)) ??
          ''
        if (
          npcText &&
          npcText !== 'Dummy' &&
          npcText !== 'An Evil Force' &&
          npcText !== '一股邪恶力量' &&
          npcText !== '一股邪惡力量'
        ) {
          // D2Client.dll 0x6FB70E16 baseline (`worldY + 8`) minus unsigned byte `MonStats2.bin +0x0D` (`pixHeight`, `0x6FB70CA0..0x6FB70CA4`).
          const screenX = Math.round(u.worldX - camX + vpW / 2)
          const screenY = Math.round(u.worldY + 8 - getNpcPixHeight113c(u.classId) - camY + vpH / 2)
          hoveredNpcLabel = { text: npcText, screenX, screenY, category: 'npc' }
        }
      } else if (
        u.unitKind === 'monster' &&
        !u.isCorpse &&
        u.ownerType === 'player' &&
        typeof u.ownerId === 'number' &&
        u.ownerId > 0
      ) {
        const skinService = ctx.characterSkinService ?? getGlobalCharacterSkinService()
        const skinCfg = skinService.getConfig()
        const hasRevive =
          u.states === undefined
            ? false
            : u.states instanceof Set
              ? u.states.has(96)
              : Array.isArray(u.states)
                ? u.states.includes(96)
                : [...u.states].includes(96)
        const localPlayerEnt = snapshot.entities.unitDrawables.find(
          (p) => p.unitKind === 'player' && p.isLocalPlayer === true,
        )
        const resolvedLocalPlayerId = ctx.activePlayerUnitId ?? localPlayerEnt?.unitId
        const ownerPlayerEnt = snapshot.entities.unitDrawables.find(
          (p) => p.unitKind === 'player' && p.unitId === u.ownerId,
        )
        const ownerCls =
          (ownerPlayerEnt
            ? resolvePlayerClassTokenForUnit(ownerPlayerEnt.classId, ownerPlayerEnt.token)
            : null) ??
          ctx.playerClassByUnitId?.get(u.ownerId) ??
          (resolvedLocalPlayerId !== undefined && u.ownerId === resolvedLocalPlayerId
            ? (ctx.localPlayerClassToken ?? null)
            : null)
        const mMatch = shouldMinionSkinApply({
          config: skinCfg,
          monsterClassId: u.classId,
          ownerType: u.ownerType,
          ownerId: u.ownerId,
          localPlayerId: resolvedLocalPlayerId,
          ownerClassToken: ownerCls,
          isRevive: hasRevive,
        })
        if (mMatch) {
          const mSpec = skinService.getSelectedMinionSpec(mMatch.ownerClassToken, mMatch.minionKey)
          if (mSpec) {
            const screenX = Math.round(u.worldX - camX + vpW / 2)
            const screenY = Math.round(u.worldY - 72 - camY + vpH / 2)
            hoveredNpcLabel = { text: isEn ? mSpec.name.en : mSpec.name.zh, screenX, screenY, category: 'merc' }
          }
        }
      } else if (
        u.unitKind === 'object' &&
        u.isSel !== false &&
        u.noSel !== true &&
        isObjectSelectableInMode(u.classId, u.mode)
      ) {
        const objRec = OBJECTS_TXT_113C[u.classId]
        const subClass = objRec?.subClass ?? 0
        // D2Client.dll 0x6FB71148 (`test al, al; js`): SubClass & 0x80 suppresses object hover label.
        if ((subClass & 0x80) === 0) {
          const fallbackObjNames =
            (!isEn && !u.nameZh) || (isEn && !u.name)
              ? resolveObjectDisplayName(u.classId, u.mode, undefined, undefined, snapshot.levelId)
              : undefined
          let objText =
            (isEn
              ? (u.name || fallbackObjNames?.name || u.nameZh || fallbackObjNames?.nameZh)
              : (u.nameZh || fallbackObjNames?.nameZh || u.name || fallbackObjNames?.name)) ?? ''
          // D2Client.dll 0x6FB71150..0x6FB711FC: SubClass & 0x40 (Waypoint) concatenates
          // `TBL 0xF9B` (" ", #3995) + `TBL 0xF9E` ("\n", #3998) + `<CurrentLevelName>`.
          if ((subClass & 0x40) !== 0 && objText && snapshot.levelId > 0) {
            const lvlNames = getLevelNames(snapshot.levelId)
            const curLvlName = isEn ? lvlNames.nameEn : lvlNames.nameZh
            if (curLvlName && curLvlName !== 'Unknown Area' && !objText.includes(curLvlName)) {
              objText = `${objText} \n${curLvlName}`
            }
          }
          if (objText) {
            // D2Client.dll 0x6FB71045 -> D2Common.#11059 (`Objects.txt NameOffset`, +0x168).
            const nameOffset = objRec ? objRec.nameOffset : -56
            const screenX = Math.round(u.worldX - camX + vpW / 2)
            const screenY = Math.round(u.worldY + 8 + nameOffset - camY + vpH / 2)
            hoveredNpcLabel = { text: objText, screenX, screenY, color: 'white', category: 'object' }
          }
        }
      } else if (u.unitKind === 'warp' || u.unitKind === 'tile') {
        // D2Client.dll 0x6FB70D5A..0x6FB70D6E: cull UNIT_WARP when distance > 100 (0x64) sub-tiles.
        // Compare level-local `playerLocalSubTile` against level-local `u.subX`/`u.subY`.
        const pSubX = snapshot.playerLocalSubTile.x
        const pSubY = snapshot.playerLocalSubTile.y
        const wSubX = u.subX ?? pSubX
        const wSubY = u.subY ?? pSubY
        const warpDist = Math.hypot(wSubX - pSubX, wSubY - pSubY)
        if (warpDist <= 100) {
          const tblLang = isEn ? 'ENG' : 'CHI'
          let warpText = (isEn ? (u.name || u.nameZh) : (u.nameZh || u.name)) ?? ''
          // D2Client.dll 0x6FB712AD..0x6FB712EC: destLevel == 8 (Den of Evil) switches 0x13DE (5086) vs 0x13DD (5085) by g_QuestAvail[1].
          if (u.toLevelId === 8) {
            const denAvail = ctx.denQuestAvailable ?? true
            warpText = lookupTbl(denAvail ? 'string#5086' : 'string#5085', tblLang) ?? warpText
          }
          if (warpText) {
            // D2Client.dll 0x6FB7125B..0x6FB71284: center at SelectX + (SelectDX >>> 1), SelectY + (SelectDY >>> 1).
            const offsetX = u.hitBox ? u.hitBox.left + (u.hitBox.width >>> 1) : 0
            const offsetY = u.hitBox ? u.hitBox.top + (u.hitBox.height >>> 1) : -40
            const screenX = Math.round(u.worldX + offsetX - camX + vpW / 2)
            const screenY = Math.round(u.worldY + 8 + offsetY - camY + vpH / 2)
            hoveredNpcLabel = { text: warpText, screenX, screenY, color: 'white', category: 'warp' }
          }
        }
      }
    }
    if (u.unitKind !== 'item') continue
    // D2Client.dll 0x6fb328a5 / 0x6fb327c0: airborne items (ITEMMODE_DROPPING === 5)
    // suppress hover and Alt ground labels until they land in mode 3 (ITEMMODE_ON_GROUND).
    if (u.mode === 5) continue
    const itemScreenX = Math.round(u.worldX - camX + vpW / 2)
    const itemScreenY = Math.round(u.worldY - camY + vpH / 2)
    if (
      itemScreenX < -60 ||
      itemScreenX > vpW + 60 ||
      itemScreenY < -20 ||
      itemScreenY > vpH + 160
    ) {
      continue
    }
    if (!isUnitHovered && !showAll && !showBeams && !alwaysShowUniqueSetLabels) {
      continue
    }
    const rawCode = hasPrecollectedBeams ? '' : resolveGroundItemRawCode(u)
    const lootBeamQuality = hasPrecollectedBeams
      ? (scratchPrecollectedBeamQuality.get(u.unitId) ?? null)
      : showBeams || alwaysShowUniqueSetLabels
        ? resolveGroundItemLootBeamQuality(u, rawCode)
        : null
    if (groundItemBeams !== null && showBeams && lootBeamQuality !== null) {
      groundItemBeams.push({
        id: u.unitId,
        quality: lootBeamQuality,
        screenX: itemScreenX,
        screenY: itemScreenY,
        isHovered: isUnitHovered,
      })
    }
    const forceUniqueSetLabel = alwaysShowUniqueSetLabels && lootBeamQuality !== null
    if (!isUnitHovered && ((!showAll && !forceUniqueSetLabel) || hudManager.hidesGroundItem(u.unitId))) continue
    const screenX = itemScreenX
    // D2Client.dll 0x6FB6FECF (`sub ecx, 0x10`): ground item labels lift 16px above item worldY.
    const screenY = Math.round(u.worldY - 16 - camY + vpH / 2)
    if (screenX < -60 || screenX > vpW + 60 || screenY < -10 || screenY > vpH + 20) {
      continue
    }
    const itemCode = hasPrecollectedBeams ? resolveGroundItemRawCode(u) : rawCode
    const meta =
      !u.itemColor || (!u.name && !u.nameZh)
        ? resolveGroundItemMetadata(
            {
              code: itemCode,
              ...(u.itemQuality !== undefined ? { quality: u.itemQuality } : {}),
              ...(u.goldAmount !== undefined ? { goldAmount: u.goldAmount } : {}),
              ...(u.name !== undefined ? { name: u.name } : {}),
              ...(u.ethereal !== undefined ? { ethereal: u.ethereal } : {}),
              ...(u.sockets !== undefined ? { sockets: u.sockets } : {}),
            },
            u.goldAmount,
          )
        : undefined
    const labelText = isEn
      ? (u.name || meta?.labelEn || itemCode || `Item #${u.unitId}`)
      : (u.nameZh || meta?.labelZh || u.name || meta?.labelEn || itemCode || `Item #${u.unitId}`)
    const color =
      u.itemColor ||
      meta?.color ||
      (lootBeamQuality === 'unique'
        ? '#c4a060'
        : lootBeamQuality === 'set'
          ? '#00fc00'
          : '#ffffff')
    const measuredW =
      measureFont16LabelWidthCached(hudManager.font, labelText) +
      hudManager.groundLabelBadgesWidth(u.unitId)
    const labelHeight =
      typeof hudManager.font.getBlockHeight113c === 'function'
        ? hudManager.font.getBlockHeight113c(1, 'font16', isEn ? 'ENG' : 'CHI')
        : isEn
          ? 16
          : 14
    labelInputs.push({
      id: u.unitId,
      text: labelText,
      label: labelText,
      color,
      screenX,
      screenY,
      width: measuredW,
      height: labelHeight,
      isHovered: isUnitHovered,
    })
  }
  scratchPrecollectedBeamQuality.clear()
  // D2Client.dll 0x6FB09087: hard 32-label cap (`cmp ebp, 0x20`), further bounded by graphics quality preset.
  const effectiveLabelCap = Math.min(32, ctx.groundLabelMax ?? 32)
  const cappedLabelInputs = capGroundItemLabels(
    labelInputs,
    effectiveLabelCap,
    vpW / 2,
    vpH / 2,
  )
  hudManager.overheadSpeechBubbles = overheadBubbles
  hudManager.hoveredNpcLabel = hoveredNpcLabel
  if (precollectedBeams !== undefined) {
    syncHudGroundItemBeams(hudManager, precollectedBeams)
  } else {
    hudManager.groundItemBeams = groundItemBeams!
  }
  if (cappedLabelInputs.length === 0) {
    hudManager.groundItemLabelBoxes = []
  } else {
    const leftPanelOpen = hudManager.leftPanel !== 'none'
    const rightPanelOpen = hudManager.rightPanel !== 'none'
    const sigParts: string[] = new Array(cappedLabelInputs.length + 1)
    sigParts[0] = `${leftPanelOpen ? 1 : 0}:${rightPanelOpen ? 1 : 0}`
    for (let i = 0; i < cappedLabelInputs.length; i += 1) {
      const li = cappedLabelInputs[i]!
      sigParts[i + 1] = `${li.id}:${li.screenX},${li.screenY},${li.width}:${li.color}:${li.text}:${li.isHovered ? 1 : 0}`
    }
    const layoutSig = sigParts.join(';')
    const cachedLayout = HUD_LABEL_LAYOUT_CACHE.get(hudManager)
    if (
      cachedLayout !== undefined &&
      cachedLayout.vpW === vpW &&
      cachedLayout.vpH === vpH &&
      cachedLayout.sig === layoutSig
    ) {
      hudManager.groundItemLabelBoxes = cachedLayout.boxes
    } else {
      const boxes = layoutGroundItemLabels(cappedLabelInputs, vpW, vpH, {
        leftPanelOpen,
        rightPanelOpen,
        maxLabels: effectiveLabelCap,
      })
      HUD_LABEL_LAYOUT_CACHE.set(hudManager, { vpW, vpH, sig: layoutSig, boxes })
      hudManager.groundItemLabelBoxes = boxes
    }
  }
  hudManager.render(hudNowMs)
}
