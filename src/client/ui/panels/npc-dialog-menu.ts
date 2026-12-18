import type { WorldPanelsHud } from '../world-panels.ts'
import { D2FontRenderer, type D2FontName } from '../font.ts'
import { containsCjkChars113c, wordWrap113c } from '../../../common/ui/d2lang-text-113c.ts'
import { lookupTbl, requireTbl, type TblLang } from '../../i18n/lang.ts'
import { type TownNpcServiceDescriptor, TOWN_NPC_DESCRIPTORS, NPC_CANONICAL_GOSSIP_KEYS, getTownNpcDescriptorByName, getLocalizedNpcName, getLocalizedNpcGreetings, getLocalizedNpcGossip, resolveNpcDialogueTblText, parseNpcSpeechScrollRate113c, npcSpeechScrollPixels113c, NPC_SPEECH_LINE_HEIGHT_113C } from '../../../common/units/npc-table.ts'
import { CANONICAL_NPC_MSG_ID_TO_TBL_KEY, isNpcIntroMessageId, resolveQuestTitleKeyForMsgId } from '../../../common/data/canonical-npc-dialog-table.ts'
import { CANONICAL_QUEST_TBL_STRINGS, CANONICAL_QUESTS_BY_ACT } from '../../../common/data/canonical-quest-data.ts'
import { NPC_MENU_HEADER_STEP_Y, NPC_MENU_OPTION_STEP_Y, NPC_MENU_PAD_W, NPC_MENU_PAD_H, NPC_MENU_VIEWPORT_MIN_X, NPC_MENU_VIEWPORT_MIN_Y, NPC_MENU_VIEWPORT_BOTTOM_BAR_H, NPC_MENU_HIT_PAD_X, NPC_MENU_HIT_TOP_OFFSET, NPC_MENU_HIT_BOTTOM_OFFSET, STONE_BOX_BG_FILL, NPC_SPEECH_BOX_W, NPC_SPEECH_BOX_H, STANDALONE_SPEECH_BOX_H, STANDALONE_SPEECH_TOP_Y, STANDALONE_SPEECH_QUEST_OFFSET_Y, NPC_SPEECH_MIN_X, NPC_SPEECH_MIN_Y, NPC_SPEECH_BOTTOM_PAD_Y, NPC_SPEECH_LEADING_BLANK_LINES, withNpcSpeechLeadLines, computeNpcMenuAnchor } from './panel-layout-constants.ts'
import {
  doesNpcOwnGossipStringId113c,
  doesNpcOwnIntroStringId113c,
  isForeignNpcTalkStringId113c,
  resolveNpcGossipStringId113c,
  resolveNpcGossipTblKey113c,
  resolveNpcGreetingSoundId113c,
  resolveNpcIntroStringId113c,
  resolveNpcIntroTblKey113c,
  resolveNpcSpeechSoundId113c,
} from '../../../common/audio/npc-speech-113c.ts'

export type NpcMenuActionId =
  | 'talk'
  | 'talk_intro'
  | 'introduction'
  | 'talk_gossip'
  | 'gossip'
  | 'talk_quest'
  | `talk_quest:${number}`
  | 'talk_back'
  | 'trade'
  | 'trade_repair'
  | 'gamble'
  | 'identify'
  | 'hire'
  | 'resurrect'
  | 'travel_east'
  | 'travel_west'
  | 'travel_harrogath'
  | 'imbue'
  | 'add_sockets'
  | 'personalize'
  | 'respec'
  | 'confirm_respec'
  | 'cancel'

export interface NpcMenuOption {
  readonly id: NpcMenuActionId
  readonly strIdx?: number
  readonly label: string
  readonly labelZh: string
  readonly labelEn: string
}

export interface NpcTalkQuestTopic {
  readonly stringId: number
  readonly menu?: number | undefined
  readonly label?: string | undefined
  readonly labelZh?: string | undefined
  readonly labelEn?: string | undefined
  readonly text?: string | undefined
  readonly textZh?: string | undefined
  readonly textEn?: string | undefined
}

/** `D2Client.dll 0x6FAFA603..0x6FAFA68E`: Kashya, Greiz, Asheara, Tyrael (Act 4), Qual-Kehk. */
export const RESURRECT_NPC_CLASS_IDS_113C: ReadonlySet<number> = new Set([0x96, 0xc6, 0xfc, 0x16f, 0x203])

export interface NpcMenuContext {
  readonly hasUnidentifiedItems?: boolean | undefined
  readonly unidentifiedItemCount?: number | undefined
  readonly hasMerc?: boolean | undefined
  readonly hasDeadMercenary?: boolean | undefined
  readonly deadMercenaryReviveCost?: number | undefined
  readonly deadMercenaryName?: string | undefined
  readonly includeQuestRewards?: boolean | undefined
  readonly legacyTradeId?: boolean | undefined
  readonly playerLevel?: number | undefined
  readonly playerClass?: number | undefined
  readonly act?: number | undefined
  readonly suppressGreeting?: boolean | undefined
  readonly returnGreeting?: boolean | undefined
  readonly questFlags?: ArrayLike<number> | undefined
  readonly questMessages?: readonly NpcTalkQuestTopic[] | undefined
  readonly introPlayed?: boolean | undefined
  readonly canGoToAct?: ((act: number) => boolean) | ReadonlySet<number> | ArrayLike<number | boolean> | undefined
  /** Expansion game (S2C 0x01 GameFlags; D2Client `0x6fbc9854`). Gates Tyrael's Travel to Harrogath. */
  readonly expansion?: boolean | undefined
  /** Game difficulty (`0 = Normal, 1 = Nightmare, 2 = Hell`; D2Client `[0x6FBCC390]`). Gates Akara Respec fallback (`0x6FAF8F48`). */
  readonly difficulty?: 0 | 1 | 2 | undefined
  readonly respecAvailable?: boolean | undefined
  readonly npcScreenX?: number | undefined
  readonly npcScreenY?: number | undefined
  readonly onCancel?: (() => void) | undefined
}

/**
 * `D2Client.dll 0x6FAF6E00 -> 0x6FAF6910`:
 * Initializes per-game randomized gossip starting indices across all town NPCs using
 * Diablo II's 64-bit LCG (`seed = lo * 0x6AC690C5 + hi`, returning `lo % gossipCount`).
 * Called once per game when entering a game/mapSeed and reset on game exit (`[0x6FBC9662] = 0`).
 */
export function initNpcGossipRotation113c(
  cursorMap: Map<number, number>,
  seedLo: number,
  seedHi = 0,
): void {
  cursorMap.clear()
  let lo = BigInt(seedLo >>> 0)
  let hi = BigInt(seedHi >>> 0)
  if (lo === 0n && hi === 0n) {
    lo = 1n
  }
  const MULT = 0x6ac690c5n
  const MASK32 = 0xffffffffn
  for (const desc of TOWN_NPC_DESCRIPTORS) {
    const pool = NPC_CANONICAL_GOSSIP_KEYS[desc.npcTxtKey.toLowerCase()]
    const count = pool?.length ?? 0
    if (count <= 1) {
      cursorMap.set(desc.hcIdx, 0)
      continue
    }
    const prod = lo * MULT + hi
    lo = prod & MASK32
    hi = (prod >> 32n) & MASK32
    cursorMap.set(desc.hcIdx, Number(lo % BigInt(count)))
  }
}

/**
 * `D2Client.dll 0x6FAF8C67 / 0x6FAF9C80 / 0x6FAFA270 / 0x6FAFA2F0`:
 * Resolves the stone menu header line:
 * - Talk submenu (`0x6FAFA270` / `0x6FAFA2F0`): TBL `0x0D35` (`TalkMenu` = `"talk"` / `"交談"`)
 * - Respec confirm submenu (`0x6FAF9C80` <- `0x6FAFA2A0`): TBL `0x2BA0` (`ResetStatSkillPoints`)
 * - Primary menu (`0x6FAF8C67`): localized NPC name
 */
export function resolveNpcMenuHeaderText113c(menu: NpcMenuState, lang: TblLang): string {
  if (menu.submenu === 'talk') {
    return requireTbl('TalkMenu', lang)
  }
  if (menu.submenu === 'respec') {
    return requireTbl('ResetStatSkillPoints', lang)
  }
  return menu.descriptor
    ? getLocalizedNpcName(menu.descriptor, lang)
    : getLocalizedNpcName(menu.npcName, lang)
}

/**
 * D2Client.dll `0x6FB1EC90` (`NPCMENU_OpenTalkSubmenu`):
 * Builds the 2-level `Talk` stone submenu options:
 * - `talk_intro` (`Introduction` / `介紹`, strIdx `3399` / `3386`)
 * - `talk_gossip` (`Gossip` / `閒聊`, strIdx `3395` / `3387`)
 * - Active dynamic quest dialogue topics from `S2C 0x27 NPCInfo` (`menu === 1 || menu === 2`)
 * - `cancel` (`cancel` / `取消`, strIdx `4142`, returns to the primary NPC menu)
 */
export function buildNpcTalkSubmenuOptions(
  descriptor: TownNpcServiceDescriptor,
  context?: NpcMenuContext,
): readonly NpcMenuOption[] {
  const opts: NpcMenuOption[] = []
  const introZh = lookupTbl('Introduction', 'CHI') ?? lookupTbl('introduction', 'CHI') ?? '介紹'
  const introEn = lookupTbl('Introduction', 'ENG') ?? lookupTbl('introduction', 'ENG') ?? 'Introduction'
  opts.push({
    id: 'talk_intro',
    strIdx: 3399,
    label: introEn,
    labelZh: introZh,
    labelEn: introEn,
  })

  const gossipZh = lookupTbl('Gossip', 'CHI') ?? lookupTbl('gossip', 'CHI') ?? '閒聊'
  const gossipEn = lookupTbl('Gossip', 'ENG') ?? lookupTbl('gossip', 'ENG') ?? 'Gossip'
  opts.push({
    id: 'talk_gossip',
    strIdx: 3395,
    label: gossipEn,
    labelZh: gossipZh,
    labelEn: gossipEn,
  })

  if (context?.questMessages && context.questMessages.length > 0) {
    const actQuests = CANONICAL_QUESTS_BY_ACT[descriptor.actIndex + 1] ?? []
    const seenStringIds = new Set<number>()
    for (const qm of context.questMessages) {
      if (!qm || !(qm.stringId > 0)) continue
      if (qm.menu !== undefined && qm.menu !== 0 && qm.menu !== 1 && qm.menu !== 2) continue
      if (isNpcIntroMessageId(qm.stringId)) continue
      if (isForeignNpcTalkStringId113c(descriptor.hcIdx, qm.stringId, context.act ?? descriptor.actIndex)) continue
      if (seenStringIds.has(qm.stringId)) continue
      const titleKey = resolveQuestTitleKeyForMsgId(qm.stringId)
      if (qm.menu !== undefined && titleKey === undefined && !qm.label && !qm.labelZh && !qm.labelEn) continue
      seenStringIds.add(qm.stringId)
      const titleEntry = titleKey ? CANONICAL_QUEST_TBL_STRINGS[titleKey] : undefined
      const matchedQuest = titleKey
        ? actQuests.find((q) => q.titleKey === titleKey) ?? actQuests[0]
        : actQuests[qm.stringId >= 0 && qm.stringId < actQuests.length ? qm.stringId : 0]
      const labelZh =
        qm.labelZh ??
        qm.label ??
        (titleKey ? lookupTbl(titleKey, 'CHI') ?? titleEntry?.zh : undefined) ??
        lookupTbl(`string#${qm.stringId}`, 'CHI') ??
        matchedQuest?.titleZh ??
        `任務 #${qm.stringId}`
      const labelEn =
        qm.labelEn ??
        qm.label ??
        (titleKey ? lookupTbl(titleKey, 'ENG') ?? titleEntry?.en : undefined) ??
        lookupTbl(`string#${qm.stringId}`, 'ENG') ??
        matchedQuest?.titleEn ??
        `Quest #${qm.stringId}`
      opts.push({
        id: `talk_quest:${qm.stringId}`,
        strIdx: qm.stringId,
        label: labelEn,
        labelZh,
        labelEn,
      })
    }
  }

  opts.push({
    id: 'cancel',
    strIdx: 4142,
    label: requireTbl('lowercasecancel', 'ENG'),
    labelZh: requireTbl('lowercasecancel', 'CHI'),
    labelEn: requireTbl('lowercasecancel', 'ENG'),
  })
  return opts
}

/**
 * Tyrael (hcIdx 367) "Travel to Harrogath" gate, 1.13c D2Client.dll.
 *
 * The NPC-menu quest table at `0x6fba2330` (9 records of `{npc, questId, bit, wantSet, fn}`, count at
 * `0x6fba23e4`, walked by `0x6faf5cc0` from `0x6fafa5db`) holds `{367, 28, 0, 1, 0x6faf9000}`: the callback
 * runs only when D2Common #10174 `QUESTRECORD_GetQuestState(playerQuestRecord, 28, 0)` is set.
 * `0x6faf9000` then appends the item (string `0x58d2` "travel to harrogath") only when the client
 * expansion-game flag `0x6fbc9854` is non-zero.
 *
 * Quest 28 bit 0 is written by D2Game.dll `0x6fcdb5e0` only in an expansion game (`pGame+0x70`), with the
 * player in Act 4, after Terror's End (quest 26, bit 0 or bit 13) is done. Neither Hell's Forge (quest 27)
 * nor S2C 0x61 participates.
 */
function isTyraelHarrogathTravelUnlocked(q: ArrayLike<number>, expansion: boolean | undefined): boolean {
  if (expansion === false) return false
  return ((q[28] ?? 0) & 1) !== 0
}

export function buildNpcMenuOptions(
  descriptor: TownNpcServiceDescriptor,
  context?: NpcMenuContext,
): readonly NpcMenuOption[] {
  const opts: NpcMenuOption[] = []

  // D2Client.dll 0x6fba3ba0: Halbu (257) and Jamella (405) have no "talk" option in their static menu table.
  if (descriptor.canTalk !== false) {
    opts.push({
      id: 'talk',
      strIdx: 3381,
      label: requireTbl('TalkMenu', 'CHI'),
      labelZh: requireTbl('TalkMenu', 'CHI'),
      labelEn: requireTbl('TalkMenu', 'ENG'),
    })
  }

  const pushHireAndResurrect = (): void => {
    // Hire (static in g_NpcMenuTable per D2Client.dll 0x6FB1EC00, gated at 0x6faf8e83):
    if (descriptor.canHire) {
      let allowHire = true
      if (descriptor.hcIdx === 150 && context?.questFlags && context.questFlags.length > 0) {
        // D2Client.dll 0x6FAFA635..0x6FAFA648 -> 0x6FAFA210 + quest table 0x6FBA2330[2] (150, q2, bit 0, want 1):
        // Kashya Hire (0x0D45) is enabled strictly by A1Q2 bit 0 (completed) or playerLevel >= 8
        // (bit 1 reward-pending does NOT unlock Hire, and live/dead merc state is not checked).
        allowHire =
          ((context.questFlags[2] ?? 0) & 1) !== 0 ||
          (context.playerLevel !== undefined && context.playerLevel >= 8)
      } else if (descriptor.hcIdx === 515 && context?.questFlags && context.questFlags.length > 0) {
        allowHire = ((context.questFlags[36] ?? 0) & 1) !== 0
      }
      if (allowHire) {
        opts.push({
          id: 'hire',
          strIdx: 3397,
          label: requireTbl('NPCMenuHire', 'CHI'),
          labelZh: requireTbl('NPCMenuHire', 'CHI'),
          labelEn: requireTbl('NPCMenuHire', 'ENG'),
        })
      }
    }

    // Resurrect (D2Client.dll 0x6FAFA603..0x6FAFA6A2 -> 0x6FAFA060): for MonStats ids 0x96, 0xC6,
    // 0xFC, 0x16F and 0x203 the entry is requested with the single flag `[0x6FBA23E8] != 0xFFFF`
    // (a dead mercenary is on record), and 0x6FAFA070 adds it only in an expansion game
    // (`[0x6FBC9854] != 0`). No quest state, level or other NPC id takes part.
    if (
      RESURRECT_NPC_CLASS_IDS_113C.has(descriptor.hcIdx) &&
      context?.hasDeadMercenary &&
      context.expansion === true
    ) {
      const cost = context.deadMercenaryReviveCost ?? 0
      const name = context.deadMercenaryName
      const labelZh = name ? `復活 ${name}：${cost}` : `復活傭兵 (${cost})`
      const labelEn = name ? `Resurrect ${name}: ${cost}` : `Resurrect (${cost})`
      opts.push({
        id: 'resurrect',
        strIdx: 22696,
        label: labelZh,
        labelZh,
        labelEn,
      })
    }
  }

  // D2Client.dll 0x6fba3ba0 entry #12: Asheara (hcIdx = 252) orders ['talk', 'hire', 'trade', 'cancel'].
  if (descriptor.hireBeforeTrade) {
    pushHireAndResurrect()
  }

  // D2Client.dll 0x6FBA3BA0 (static rows 41 Anya(512) and 42 Nihlathak(514)) + 0x6FBA2330:
  // Trade and Gamble are unconditional static menu entries on town Anya (512) and Nihlathak (514)
  // (neither row appears in the 9-entry quest-gate table 0x6FBA2330).
  if (descriptor.canTrade) {
    if (descriptor.canRepair) {
      opts.push({
        id: context?.legacyTradeId ? 'trade' : 'trade_repair',
        strIdx: 3334,
        label: requireTbl('NPCMenuTradeRepair', 'CHI'),
        labelZh: requireTbl('NPCMenuTradeRepair', 'CHI'),
        labelEn: requireTbl('NPCMenuTradeRepair', 'ENG'),
      })
    } else {
      opts.push({
        id: 'trade',
        strIdx: 3396,
        label: requireTbl('NPCMenuTrade', 'CHI'),
        labelZh: requireTbl('NPCMenuTrade', 'CHI'),
        labelEn: requireTbl('NPCMenuTrade', 'ENG'),
      })
    }
  }
  if (descriptor.canGamble) {
    opts.push({
      id: 'gamble',
      strIdx: 3398,
      label: requireTbl('gamble', 'CHI'),
      labelZh: requireTbl('gamble', 'CHI'),
      labelEn: requireTbl('gamble', 'ENG'),
    })
  }

  // Identify Items (D2Client.dll 0x6FB1EC00 + 0x6faf8e3a):
  // Static 'identify' option for Deckard Cain across all acts.
  // Gated on having unidentified items in inventory or cube per 1.13c Cain identify.
  // When A1Q3 (`questFlags[4]`) is neither completed (`bit 0`) nor reward-pending (`bit 1`),
  // Cain charges 100 gold per unidentified item (`NPCIdentify2`, strIdx = 3384).
  if (descriptor.canIdentify) {
    const hasUnid =
      context?.unidentifiedItemCount !== undefined
        ? context.unidentifiedItemCount > 0
        : context?.hasUnidentifiedItems !== false
    if (hasUnid) {
      const chargeFee =
        Boolean(context?.questFlags && context.questFlags.length > 0) &&
        ((context!.questFlags![4] ?? 0) & 3) === 0
      if (chargeFee) {
        // D2Client.dll 0x6FAF8E72..0x6FAF8EC5: fee = 100 * unidentified item count (`imul edi,edi,0x64`).
        // Callers that pass only the boolean keep the single-item figure.
        const cost = 100 * (context?.unidentifiedItemCount ?? 1)
        const prefixZh = lookupTbl('NPCIdentify2', 'CHI') ?? '辨視物品：'
        const prefixEn = lookupTbl('NPCIdentify2', 'ENG') ?? 'Identify Items: '
        const labelZh = `${prefixZh}${cost}`
        const labelEn = `${prefixEn}${cost}`
        opts.push({
          id: 'identify',
          strIdx: 3384,
          label: labelZh,
          labelZh,
          labelEn,
        })
      } else {
        opts.push({
          id: 'identify',
          strIdx: 3385,
          label: requireTbl('NPCIdentify1', 'CHI'),
          labelZh: requireTbl('NPCIdentify1', 'CHI'),
          labelEn: requireTbl('NPCIdentify1', 'ENG'),
        })
      }
    }
  }

  if (!descriptor.hireBeforeTrade) {
    pushHireAndResurrect()
  }

  // Travel actions (static in g_NpcMenuTable per D2Client.dll 0x6FB1EC00, gated strictly by player quest bits;
  // S2C 0x61 PlayCutscene at 0x6FB5F940 only plays a cinematic and never grants act-travel permission):
  for (const travelAct of descriptor.travelActions ?? []) {
    let allowTravel = true
    if (context?.questFlags !== undefined && context.questFlags.length > 0) {
      const q = context.questFlags
      if (travelAct === 'travel_east') {
        if (descriptor.hcIdx === 210 || descriptor.npcTxtKey === 'meshif1') {
          // Act 2 -> Act 3 (Meshif Sail East): requires A2Q6 completed (q[14] & 1)
          allowTravel = ((q[14] ?? 0) & 1) !== 0
        } else {
          // Act 1 -> Act 2 (Warriv Go East): requires A1Q6 completed (q[6] & 1)
          allowTravel = ((q[6] ?? 0) & 1) !== 0
        }
      } else if (travelAct === 'travel_harrogath') {
        allowTravel = isTyraelHarrogathTravelUnlocked(q, context.expansion)
      }
    } else if (context?.canGoToAct !== undefined) {
      if (travelAct === 'travel_east' || travelAct === 'travel_harrogath') {
        // No quest record: the 1.13c gate reads only the player quest record (never S2C 0x61), so forward
        // act-travel options stay absent until questFlags confirm completion.
        allowTravel = false
      }
    }

    if (!allowTravel) continue

    if (travelAct === 'travel_east') {
      if (descriptor.hcIdx === 210 || descriptor.npcTxtKey === 'meshif1') {
        const tblKey = 'MeshifMenuEast'
        opts.push({
          id: 'travel_east',
          strIdx: 3386,
          label: requireTbl(tblKey, 'CHI'),
          labelZh: requireTbl(tblKey, 'CHI'),
          labelEn: requireTbl(tblKey, 'ENG'),
        })
      } else {
        const tblKey = 'WarrivMenu1b'
        opts.push({
          id: 'travel_east',
          strIdx: 3386,
          label: requireTbl(tblKey, 'CHI'),
          labelZh: requireTbl(tblKey, 'CHI'),
          labelEn: requireTbl(tblKey, 'ENG'),
        })
      }
    } else if (travelAct === 'travel_west') {
      if (descriptor.hcIdx === 264 || descriptor.npcTxtKey === 'meshif2' || descriptor.hcIdx === 258) {
        const tblKey = 'MeshifMenuWest'
        opts.push({
          id: 'travel_west',
          strIdx: 3387,
          label: requireTbl(tblKey, 'CHI'),
          labelZh: requireTbl(tblKey, 'CHI'),
          labelEn: requireTbl(tblKey, 'ENG'),
        })
      } else {
        const tblKey = 'WarrivMenu1c'
        opts.push({
          id: 'travel_west',
          strIdx: 3387,
          label: requireTbl(tblKey, 'CHI'),
          labelZh: requireTbl(tblKey, 'CHI'),
          labelEn: requireTbl(tblKey, 'ENG'),
        })
      }
    } else if (travelAct === 'travel_harrogath') {
      const tblKey = 'Travel To Harrogath'
      opts.push({
        id: 'travel_harrogath',
        strIdx: 20013,
        label: requireTbl(tblKey, 'CHI'),
        labelZh: requireTbl(tblKey, 'CHI'),
        labelEn: requireTbl(tblKey, 'ENG'),
      })
    }
  }

  // Quest rewards (imbue, add_sockets, personalize):
  if (context?.includeQuestRewards !== false) {
    for (const rewardAct of descriptor.questRewardActions ?? []) {
      let allowReward = true
      if (context?.questFlags && context.questFlags.length > 0) {
        const q = context.questFlags
        if (rewardAct === 'imbue') {
          // D2Client.dll 0x6faf8b60: Charsi Imbue checks ONLY A1Q5 (`q[3]` bit 1 set, bit 0 clear, level >= 8).
          const allowLvl = context.playerLevel === undefined || context.playerLevel >= 8
          allowReward =
            allowLvl &&
            ((q[3] ?? 0) & 2) !== 0 &&
            ((q[3] ?? 0) & 1) === 0
        } else if (rewardAct === 'add_sockets') {
          allowReward = ((q[35] ?? 0) & 2) !== 0 && ((q[35] ?? 0) & 1) === 0
        } else if (rewardAct === 'personalize') {
          // D2Client.dll 0x6fba2330 row 6 (512 Anya -> 0x6fafbde0): checks ONLY A5Q4 (`q[38]` bit 1 set, bit 0 clear).
          allowReward = ((q[38] ?? 0) & 2) !== 0 && ((q[38] ?? 0) & 1) === 0
        }
      }
      if (allowReward) {
        if (rewardAct === 'imbue') {
          const tblKey = 'strImbue'
          opts.push({
            id: 'imbue',
            strIdx: 3389,
            label: requireTbl(tblKey, 'CHI'),
            labelZh: requireTbl(tblKey, 'CHI'),
            labelEn: requireTbl(tblKey, 'ENG'),
          })
        } else if (rewardAct === 'add_sockets') {
          const tblKey = 'ItemExpSocket'
          opts.push({
            id: 'add_sockets',
            strIdx: 20015,
            label: requireTbl(tblKey, 'CHI'),
            labelZh: requireTbl(tblKey, 'CHI'),
            labelEn: requireTbl(tblKey, 'ENG'),
          })
        } else if (rewardAct === 'personalize') {
          const tblKey = 'NpcPersonalize'
          opts.push({
            id: 'personalize',
            strIdx: 20014,
            label: requireTbl(tblKey, 'CHI'),
            labelZh: requireTbl(tblKey, 'CHI'),
            labelEn: requireTbl(tblKey, 'ENG'),
          })
        }
      }
    }
  }

  // Respec: Akara (TBL 0x2BA0 = 11168, D2Client.dll 0x6FAFA3A0 + 0x6FAF8F18..0x6FAF8F64)
  if (descriptor.npcTxtKey === 'akara' || descriptor.hcIdx === 148) {
    let allowRespec = true
    if (context?.respecAvailable !== undefined) {
      allowRespec = context.respecAvailable
    } else if (context?.questFlags && context.questFlags.length > 0) {
      const q = context.questFlags
      // D2Client.dll 0x6FBA2330[4]: Akara = quest 1, bit 0, wantSet 1 (0x6FAFA3A0).
      // D2Client.dll 0x6FAF8F18..0x6FAF8F64:
      // - Hide if quest 41 (0x29) bit 0 is set (`q41 & 1 !== 0`).
      // - Show if quest 41 bit 1 is set (`q41 & 2 !== 0`), OR if difficulty == 2 (Hell) && `(q41 & 2) === 0`.
      const q1 = q[1] ?? 0
      const q41 = q[41] ?? 0
      const difficulty = context.difficulty ?? 0
      allowRespec = (q1 & 1) !== 0 && (q41 & 1) === 0 && (((q41 & 2) !== 0) || difficulty === 2)
    }
    if (allowRespec) {
      const tblKey = 'ResetStatSkillPoints'
      opts.push({
        id: 'respec',
        strIdx: 0x2ba0,
        label: requireTbl(tblKey, 'CHI'),
        labelZh: requireTbl(tblKey, 'CHI'),
        labelEn: requireTbl(tblKey, 'ENG'),
      })
    }
  }

  opts.push({
    id: 'cancel',
    strIdx: 4142,
    label: requireTbl('lowercasecancel', 'CHI'),
    labelZh: requireTbl('lowercasecancel', 'CHI'),
    labelEn: requireTbl('lowercasecancel', 'ENG'),
  })
  return opts
}

export const BOXPIECES_FRAME_W = 14
export const BOXPIECES_FRAME_H = 15

export interface NpcDialogLayout {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
  readonly headerY: number
  readonly optionYs: readonly number[]
}

/**
 * D2Client.dll `0x6fb53580` (`DIALOG_Layout` in `dialog.cpp`):
 * - Uses `font16` (`D2Win_SetFont(1)`)
 * - Line 0 (NPC Name Header): `lineStepY = 21` (`0x15`), `selectable = false`
 * - Lines 1..N (Menu Options): `lineStepY = 15` (`0x0f`), `selectable = true`
 * - `width = maxLineWidth + 20` (`0x14`), `height = totalStepY + 15` (`0x0f`)
 * - `left = anchorX - trunc(width / 2)`, `top = anchorY - 21`
 * - Clamped to viewport (`left ∈ [10, viewportWidth - width]`, `top ∈ [10, viewportHeight - height - 48]`)
 */
export function computeNpcDialogLayout(
  npcName: string,
  options: readonly NpcMenuOption[],
  anchorX: number,
  anchorY: number,
  font: Pick<D2FontRenderer, 'measureText'> | null | undefined,
  lang: TblLang = 'CHI',
  viewportWidth = 800,
  viewportHeight = 600,
): NpcDialogLayout {
  if (!font || typeof font.measureText !== 'function') {
    throw new Error('computeNpcDialogLayout requires a valid D2FontRenderer instance (missing font)')
  }
  const measure = (text: string): number => font.measureText(text, 'font16')

  let maxLineWidth = measure(npcName)
  for (const opt of options) {
    const w = measure(lang === 'ENG' ? opt.labelEn : opt.labelZh)
    if (w > maxLineWidth) maxLineWidth = w
  }

  const headerStepY = NPC_MENU_HEADER_STEP_Y
  const optionStepY = NPC_MENU_OPTION_STEP_Y
  const totalStepY = headerStepY + options.length * optionStepY

  const width = maxLineWidth + NPC_MENU_PAD_W
  const height = totalStepY + NPC_MENU_PAD_H

  let left = Math.trunc(anchorX) - Math.trunc(width / 2)
  let top = Math.trunc(anchorY) - headerStepY

  if (left + width > viewportWidth - NPC_MENU_VIEWPORT_MIN_X) {
    left = viewportWidth - width
  }
  if (top + height > viewportHeight - (NPC_MENU_VIEWPORT_MIN_Y + NPC_MENU_VIEWPORT_BOTTOM_BAR_H)) {
    top = viewportHeight - height - NPC_MENU_VIEWPORT_BOTTOM_BAR_H
  }
  if (left < NPC_MENU_VIEWPORT_MIN_X) left = NPC_MENU_VIEWPORT_MIN_X
  if (top < NPC_MENU_VIEWPORT_MIN_Y) top = NPC_MENU_VIEWPORT_MIN_Y

  const headerY = top + headerStepY
  const optionYs = options.map((_, idx) => top + headerStepY + (idx + 1) * optionStepY)

  return {
    left,
    top,
    width,
    height,
    headerY,
    optionYs,
  }
}

/**
 * D2Client.dll `0x6fb534b0` (`DIALOG_GetLineAtPoint` in `dialog.cpp`):
 * Open-interval hit-testing for selectable options:
 * `mouseX > left + 15 && mouseX < left + width - 15 && mouseY > rowY - 11 && mouseY < rowY + 4`
 */
export function hitTestNpcDialogOption(
  layout: NpcDialogLayout,
  logicalX: number,
  logicalY: number,
): number | null {
  if (
    logicalX <= layout.left + NPC_MENU_HIT_PAD_X ||
    logicalX >= layout.left + layout.width - NPC_MENU_HIT_PAD_X
  ) {
    return null
  }
  for (let i = 0; i < layout.optionYs.length; i++) {
    const rowY = layout.optionYs[i]!
    if (logicalY > rowY - NPC_MENU_HIT_TOP_OFFSET && logicalY < rowY + NPC_MENU_HIT_BOTTOM_OFFSET) {
      return i
    }
  }
  return null
}

/**
 * D2Client.dll `0x6fb53840` (`DIALOG_Draw`) + `0x6fb6e4c0` (`DATA\GLOBAL\UI\menu\boxpieces.dc6`):
 * - Draws translucent black background fill at `(left + 1, top, width - 2, height - 2)`
 * - Tiles the 22 `14x15` carved stone pieces from `boxpieces.dc6`:
 *   - Top edge: frames `2..7` (`(esi % 6) + 2`) at `x = left + 12 .. right - 14` step `12`, `y = top + 12`
 *   - Bottom edge: frames `16..21` (`(esi % 6) + 16`) at `x = left + 13 .. right - 14` step `12`, `y = bottom + 10`
 *   - Left edge: frames `10..12` (`(esi % 3) + 10`) at `x = left - 4`, `y = top + 22 .. bottom - 2` step `12`
 *   - Right edge: frames `13..15` (`(esi % 3) + 13`) at `x = right - 7`, `y = top + 24 .. bottom - 2` step `12`
 *   - Corners: frame `0` `(left, top + 12)`, frame `1` `(right - 12, top + 12)`,
 *     frame `8` `(left, bottom + 1)`, frame `9` `(right - 12, bottom + 1)`
 * - Each `14x15` DC6 cell passed `(nXpos, nYpos)` to `D2GFX_DrawCellContext` is blitted with top-left `(nXpos, nYpos - 15)`.
 */
export function drawStoneBoxFrame(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  width: number,
  height: number,
  boxPiecesImg: HTMLImageElement | null | undefined,
  fillBg = true,
): void {
  if (!boxPiecesImg) {
    throw new Error('Missing required baked UI asset boxpieces.png (DATA\\GLOBAL\\UI\\menu\\boxpieces.dc6)')
  }

  if (fillBg) {
    ctx.fillStyle = STONE_BOX_BG_FILL
    ctx.fillRect(left + 1, top, Math.max(0, width - 2), Math.max(0, height - 2))
  }

  const right = left + width
  const bottom = top + height
  const drawPiece = (frameIdx: number, x: number, y: number): void => {
    ctx.drawImage(
      boxPiecesImg,
      frameIdx * BOXPIECES_FRAME_W,
      0,
      BOXPIECES_FRAME_W,
      BOXPIECES_FRAME_H,
      x,
      y - BOXPIECES_FRAME_H,
      BOXPIECES_FRAME_W,
      BOXPIECES_FRAME_H,
    )
  }

  let esi = 0
  for (let x = left + 12; x < right - 13; x += 12) {
    esi++
    drawPiece((esi % 6) + 2, x, top + 12)
  }
  for (let x = left + 13; x < right - 13; x += 12) {
    esi++
    drawPiece((esi % 6) + 16, x, bottom + 10)
  }
  for (let y = top + 22; y < bottom - 1; y += 12) {
    esi++
    drawPiece((esi % 3) + 10, left - 4, y)
  }
  for (let y = top + 24; y < bottom - 1; y += 12) {
    esi++
    drawPiece((esi % 3) + 13, right - 7, y)
  }
  drawPiece(0, left, top + 12)
  drawPiece(1, right - 12, top + 12)
  drawPiece(8, left, bottom + 1)
  drawPiece(9, right - 12, bottom + 1)
}
/**
 * Wraps multi-paragraph speech text for NpcTextBox rendering (`D2Win!#10059` `0x6F8F2410` + `D2Lang!#10027` `0x6FC08630`).
 */
export function wrapSpeechText(
  font: (Pick<D2FontRenderer, 'measureText'> & Partial<Pick<D2FontRenderer, 'measureTextPartial113c'>>) | null | undefined,
  text: string,
  maxW: number,
  fontName: D2FontName = 'fontformal12',
): string[] {
  const trimmedText = text.replace(/(?:\r?\n)+$/, '')
  const isCjk = /\p{Script=Han}/u.test(trimmedText) || containsCjkChars113c(trimmedText)
  const cleanedText = isCjk ? trimmedText : trimmedText.replace(/([^\r\n])\r?\n(?=[^\r\n])/g, '$1 ')
  const paragraphs = cleanedText.split(/\r?\n/)
  const allLines: string[] = []

  const measurePartial = (str: string, maxChars: number): number => {
    if (!font) return Math.min(str.length, maxChars) * (fontName === 'fontformal12' ? 7 : 6)
    if (typeof font.measureTextPartial113c === 'function') {
      return font.measureTextPartial113c(str, maxChars, fontName)
    }
    return font.measureText(str.slice(0, maxChars), fontName)
  }

  for (const p of paragraphs) {
    if (!p.trim()) {
      allLines.push('')
      continue
    }
    const wrapped = wordWrap113c(p, maxW, measurePartial, isCjk ? 'CHI' : 'ENG')
    for (const ln of wrapped) allLines.push(ln)
  }
  return allLines
}

export interface NpcMenuState {
  /** Server unit id of the NPC (from `NpcInit`); `null` for menus opened without a server unit. */
  npcId: number | null
  npcUnitId?: number | undefined
  npcName: string
  x: number
  y: number
  dialogLines: readonly string[]
  talking: boolean
  // 'respec': Akara confirm submenu (D2Client.dll 0x6fafa2a0 -> 0x6faf9c80), kept across per-frame menu sync.
  submenu?: 'main' | 'talk' | 'respec' | undefined
  primaryOptions?: readonly NpcMenuOption[] | undefined
  questMessages?: readonly NpcTalkQuestTopic[] | undefined
  returnToSubmenu?: 'main' | 'talk' | 'respec' | undefined
  descriptor?: TownNpcServiceDescriptor | undefined
  options?: readonly NpcMenuOption[] | undefined
  hoveredOptionIdx?: number | null | undefined
  context?: NpcMenuContext | undefined
}

export interface NpcSpeechState {
  npcId: number
  descriptor?: TownNpcServiceDescriptor | undefined
  title: string
  npcName: string
  text: string
  lines: readonly string[]
  topic: 'intro' | 'gossip' | 'quest'
  stringId?: number | undefined
  gossipIndex?: number | undefined
  scrollY?: number | undefined
  maxScrollY?: number | undefined
  lastScrollTimeMs?: number | undefined
  autoScroll?: boolean | undefined
  /** D2Client.dll 0x6FB2C11A / 0x6FB2C138: per-speech scroll rate word parsed from TBL line 0. */
  scrollRate?: number | undefined
  /** `D2Client.dll 0x6FB2D200`: standalone scroll mode (`0` = object scroll at y=12; `1` = quest-log replay at left-dock `(ox, oy+261)`). */
  standaloneMode?: 0 | 1 | undefined
  onClose?: (() => void) | undefined
}

/**
 * `D2Client.dll 0x6FB2D200`: resolves scrolling speech box rect `(bx, by, boxW, boxH)`.
 * - Standalone speech (`!npcMenu && speech`): `325 x 112` (`0x145 x 0x70`) anchored at
 *   mode 0: `x = Math.trunc((vw - 325) / 2), y = 12 (0x0C)`;
 *   mode 1 (quest-log replay): `x = dockOx, y = dockOy + 261 (0x105)`.
 * - NPC talking dialog (`npcMenu?.talking`): `325 x 240` anchored to NPC menu position.
 */
export function computeNpcSpeechBoxRect113c(
  npcMenu: NpcMenuState | null,
  speech: NpcSpeechState | null,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number; w: number; h: number; isStandalone: boolean } {
  const isStandalone = !npcMenu && speech !== null
  if (isStandalone) {
    const boxW = NPC_SPEECH_BOX_W
    const boxH = STANDALONE_SPEECH_BOX_H
    if (speech.standaloneMode === 1) {
      const dockOx = viewportWidth <= 640 ? 0 : Math.floor((viewportWidth - 800) / 2) + 80
      const dockOy = viewportHeight <= 480 ? 0 : Math.floor((viewportHeight - 600) / 2) + 60
      return { x: dockOx, y: dockOy + STANDALONE_SPEECH_QUEST_OFFSET_Y, w: boxW, h: boxH, isStandalone: true }
    }
    return {
      x: Math.trunc((viewportWidth - boxW) / 2),
      y: STANDALONE_SPEECH_TOP_Y,
      w: boxW,
      h: boxH,
      isStandalone: true,
    }
  }
  const anchorX = npcMenu?.x ?? Math.round(viewportWidth / 2)
  const anchorY = npcMenu?.y ?? Math.round(viewportHeight / 2) - 80
  const boxW = NPC_SPEECH_BOX_W
  const boxH = NPC_SPEECH_BOX_H
  const bx = Math.max(
    NPC_SPEECH_MIN_X,
    Math.min(viewportWidth - boxW - NPC_SPEECH_MIN_X, Math.round(anchorX - boxW / 2)),
  )
  const by = Math.max(
    NPC_SPEECH_MIN_Y,
    Math.min(viewportHeight - NPC_SPEECH_BOTTOM_PAD_Y - boxH, Math.round(anchorY - boxH / 2)),
  )
  return { x: bx, y: by, w: boxW, h: boxH, isStandalone: false }
}
/**
 * Scroll rate of a speech from its unstripped TBL string (D2Client.dll 0x6FB2BFB0). A speech with no
 * TBL string has no rate line; the binary has no such speech, and 0 (no automatic scroll) is used.
 */
function speechScrollRateFromRaw113c(rawTblText: string | undefined): number {
  return rawTblText === undefined ? 0 : parseNpcSpeechScrollRate113c(rawTblText)
}
function speechMaxScrollY(lineCount: number): number {
  return Math.max(0, lineCount * NPC_SPEECH_LINE_HEIGHT_113C - (NPC_SPEECH_BOX_H - 60))
}
export function setLanguageImpl(this: WorldPanelsHud, lang: 'en' | 'zh' | 'ENG' | 'CHI'): void {
  if (lang === 'en' || lang === 'ENG') {
    this.language = 'en'
    this.lang = 'ENG'
  } else {
    this.language = 'zh'
    this.lang = 'CHI'
  }
  if (this._npcSpeech && this._npcSpeech.descriptor) {
    const desc = this._npcSpeech.descriptor
    const msgIdTblKey =
      this._npcSpeech.stringId !== undefined && this._npcSpeech.stringId > 0
        ? CANONICAL_NPC_MSG_ID_TO_TBL_KEY[this._npcSpeech.stringId]
        : undefined
    const questText =
      this._npcSpeech.topic === 'quest' && this._npcSpeech.stringId && this._npcSpeech.stringId > 0
        ? resolveNpcDialogueTblText(desc, {
            topic: 'quest',
            questStringId: this._npcSpeech.stringId,
            lang: this.lang,
          })
        : msgIdTblKey
          ? resolveNpcDialogueTblText(msgIdTblKey, { lang: this.lang })
          : undefined
    const lines = questText
      ? questText.split('\n')
      : this._npcSpeech.topic === 'gossip'
        ? getLocalizedNpcGossip(desc, this.lang, this._npcSpeech.gossipIndex ?? 0)
        : getLocalizedNpcGreetings(desc, this.lang)
    const rawTbl =
      this._npcSpeech.topic === 'quest' && this._npcSpeech.stringId && this._npcSpeech.stringId > 0
        ? resolveNpcDialogueTblText(desc, {
            topic: 'quest',
            questStringId: this._npcSpeech.stringId,
            lang: this.lang,
            raw: true,
          })
        : msgIdTblKey
          ? resolveNpcDialogueTblText(msgIdTblKey, { lang: this.lang, raw: true })
          : resolveNpcDialogueTblText(desc, {
              topic: this._npcSpeech.topic === 'gossip' ? 'gossip' : 'intro',
              gossipIndex: this._npcSpeech.gossipIndex ?? 0,
              lang: this.lang,
              raw: true,
            })
    this._npcSpeech.scrollRate = speechScrollRateFromRaw113c(rawTbl)
    const title = getLocalizedNpcName(desc, this.lang)
    this._npcSpeech.title = title
    this._npcSpeech.npcName = title
    this._npcSpeech.lines = withNpcSpeechLeadLines(lines)
    this._npcSpeech.text = lines.join('\n')
    this._npcSpeech.scrollY = 0
    this._npcSpeech.lastScrollTimeMs = undefined
  }
  if (this.npcMenu?.descriptor) {
    this.npcMenu.npcName = getLocalizedNpcName(this.npcMenu.descriptor, this.lang)
    this.npcMenu.dialogLines = getLocalizedNpcGreetings(this.npcMenu.descriptor, this.lang)
  }
}
export function openNpcSpeechImpl(
  this: WorldPanelsHud,
  descriptor: TownNpcServiceDescriptor,
  textOverride?: string,
  topic: 'intro' | 'gossip' | 'quest' = 'intro',
  stringId?: number,
  onClose?: () => void,
): void {
  this._speechOpenedDuringAction = true
  const effectiveAct = this._npcMenu?.context?.act ?? descriptor.actIndex
  const effectivePlayerClass = this._npcMenu?.context?.playerClass
  const validCallerStringId =
    stringId !== undefined &&
    stringId >= 0 &&
    !isForeignNpcTalkStringId113c(descriptor.hcIdx, stringId, effectiveAct) &&
    (topic !== 'intro' || doesNpcOwnIntroStringId113c(descriptor.hcIdx, stringId, effectiveAct)) &&
    (topic !== 'gossip' || doesNpcOwnGossipStringId113c(descriptor.hcIdx, stringId, effectiveAct))
      ? stringId
      : undefined
  const effectiveTopic: 'intro' | 'gossip' | 'quest' =
    topic === 'quest' && validCallerStringId === undefined && textOverride === undefined
      ? 'intro'
      : topic
  const gossipIndex =
    effectiveTopic === 'gossip' ? (this._npcGossipCursor.get(descriptor.hcIdx) ?? 0) : undefined
  const effectiveStringId =
    validCallerStringId ??
    (effectiveTopic === 'intro'
      ? resolveNpcIntroStringId113c(descriptor.hcIdx, effectiveAct, effectivePlayerClass)
      : effectiveTopic === 'gossip'
        ? resolveNpcGossipStringId113c(descriptor.hcIdx, {
            act: effectiveAct,
            playerClass: effectivePlayerClass,
            gossipIndex,
          })
        : undefined)
  const introTblKey =
    effectiveTopic === 'intro'
      ? validCallerStringId !== undefined &&
        validCallerStringId > 0 &&
        !(validCallerStringId === 1 && descriptor.hcIdx === 155 && effectivePlayerClass !== 3)
        ? CANONICAL_NPC_MSG_ID_TO_TBL_KEY[validCallerStringId]
        : resolveNpcIntroTblKey113c(
            descriptor.hcIdx,
            effectiveAct,
            effectivePlayerClass,
            descriptor.npcTxtKey,
          )
      : undefined
  const gossipTblKey =
    effectiveTopic === 'gossip'
      ? (validCallerStringId !== undefined && validCallerStringId > 0
          ? CANONICAL_NPC_MSG_ID_TO_TBL_KEY[validCallerStringId]
          : undefined) ??
        resolveNpcGossipTblKey113c(descriptor.hcIdx, {
          act: effectiveAct,
          playerClass: effectivePlayerClass,
          gossipIndex,
          fallbackNpcTxtKey: descriptor.npcTxtKey,
        })
      : undefined
  const sanitizedTextOverride =
    stringId !== undefined && validCallerStringId === undefined ? undefined : textOverride
  const resolvedOverride =
    sanitizedTextOverride ??
    (effectiveTopic === 'quest' && validCallerStringId !== undefined && validCallerStringId > 0
      ? resolveNpcDialogueTblText(descriptor, {
          topic: 'quest',
          questStringId: validCallerStringId,
          lang: this.lang,
        })
      : effectiveTopic === 'intro' && introTblKey
        ? resolveNpcDialogueTblText(introTblKey, { lang: this.lang })
        : effectiveTopic === 'gossip' && gossipTblKey
          ? resolveNpcDialogueTblText(gossipTblKey, { lang: this.lang })
          : undefined)
  const rawTblForRate =
    effectiveTopic === 'quest' && validCallerStringId !== undefined && validCallerStringId > 0
      ? resolveNpcDialogueTblText(descriptor, {
          topic: 'quest',
          questStringId: validCallerStringId,
          lang: this.lang,
          raw: true,
        })
      : effectiveTopic === 'intro' && introTblKey
        ? resolveNpcDialogueTblText(introTblKey, { lang: this.lang, raw: true })
        : effectiveTopic === 'gossip' && gossipTblKey
          ? resolveNpcDialogueTblText(gossipTblKey, { lang: this.lang, raw: true })
          : sanitizedTextOverride !== undefined
            ? undefined
            : resolveNpcDialogueTblText(descriptor, {
                topic: effectiveTopic === 'gossip' ? 'gossip' : 'intro',
                gossipIndex: gossipIndex ?? 0,
                lang: this.lang,
                raw: true,
              })
  // A caller-supplied override is already-stripped body text, not a TBL string: its first line is
  // not a rate line, so it is never parsed as one.
  const scrollRate = speechScrollRateFromRaw113c(rawTblForRate)
  const bodyLines = resolvedOverride
    ? resolvedOverride.split('\n')
    : effectiveTopic === 'gossip'
      ? getLocalizedNpcGossip(descriptor, this.lang, gossipIndex ?? 0)
      : getLocalizedNpcGreetings(descriptor, this.lang)
  // Leading blank lines give the auto-scroll headroom so line 0 is not pushed past the
  // top clip edge moments after the speech opens; `text` stays the pure body text.
  const lines = withNpcSpeechLeadLines(bodyLines)
  const text = resolvedOverride ?? bodyLines.join('\n')
  const title = getLocalizedNpcName(descriptor, this.lang)
  const npcId =
    this._npcMenu?.npcUnitId ??
    this._npcMenu?.npcId ??
    (this as any).activeNpcId ??
    0
  const maxScrollY = speechMaxScrollY(lines.length)
  this._npcSpeech = {
    npcId,
    descriptor,
    title,
    npcName: title,
    text,
    lines,
    topic: effectiveTopic,
    stringId: effectiveStringId,
    gossipIndex,
    scrollY: 0,
    maxScrollY,
    lastScrollTimeMs: undefined,
    autoScroll: true,
    scrollRate,
    onClose,
  }
  if (this._npcMenu) {
    this._npcMenu.talking = true
  }
  const speechSoundId = resolveNpcSpeechSoundId113c({
    stringId: effectiveStringId,
    hcIdx: descriptor.hcIdx,
    npcTxtKey: descriptor.npcTxtKey,
    topic: effectiveTopic,
    act: effectiveAct,
    playerClass: effectivePlayerClass,
    gossipIndex,
  })
  if (speechSoundId > 0) {
    this.onPlayNpcSpeech?.(speechSoundId)
  }
}
export function openStandaloneSpeechImpl(
  this: WorldPanelsHud,
  title: string,
  bodyText: string,
  options?: { stringId?: number; tblKey?: string; mode?: 0 | 1; onClose?: () => void },
): void {
  this._speechOpenedDuringAction = true
  const cleanText = bodyText.replace(/^\d+\r?\n/, '').trim()
  const lines = cleanText.split(/\r?\n/)
  const maxScrollY = Math.max(0, lines.length * NPC_SPEECH_LINE_HEIGHT_113C - (STANDALONE_SPEECH_BOX_H - 24))
  const standaloneTblKey =
    options?.tblKey ??
    (options?.stringId !== undefined && options.stringId > 0
      ? CANONICAL_NPC_MSG_ID_TO_TBL_KEY[options.stringId]
      : undefined)
  const scrollRate = speechScrollRateFromRaw113c(
    (standaloneTblKey
      ? resolveNpcDialogueTblText(standaloneTblKey, { lang: this.lang, raw: true })
      : undefined) ?? bodyText,
  )
  this._npcSpeech = {
    npcId: 0,
    title,
    npcName: title,
    text: cleanText,
    lines,
    topic: 'quest',
    stringId: options?.stringId,
    scrollY: 0,
    maxScrollY,
    lastScrollTimeMs: undefined,
    autoScroll: true,
    scrollRate,
    standaloneMode: options?.mode ?? 0,
    onClose: options?.onClose,
  }
  if (this._npcMenu) {
    this._npcMenu.talking = true
  }
  if (options?.stringId !== undefined || options?.tblKey !== undefined) {
    const speechSoundId = resolveNpcSpeechSoundId113c({
      stringId: options?.stringId,
      tblKey: options?.tblKey,
      topic: 'quest',
    })
    if (speechSoundId > 0) {
      this.onPlayNpcSpeech?.(speechSoundId)
    }
  }
}
export function closeNpcSpeechImpl(this: WorldPanelsHud): void {
  const onClose = this._npcSpeech?.onClose
  this._npcSpeech = null
  if (this._npcMenu) {
    this._npcMenu.talking = false
    if (this._npcMenu.descriptor) {
      const effectiveCtx =
        this._npcMenu.context ?? {
          questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
          canGoToAct: (this as any).canGoToAct,
        }
      this._npcMenu.primaryOptions = this.buildNpcMenuOptions(
        this._npcMenu.descriptor,
        effectiveCtx,
      )
    }
    if (this._npcMenu.returnToSubmenu === 'talk' && this._npcMenu.descriptor) {
      this._npcMenu.submenu = 'talk'
      this._npcMenu.options = this.buildNpcTalkSubmenuOptions(this._npcMenu.descriptor, {
        questMessages: this._npcMenu.questMessages,
      })
    } else if (this._npcMenu.primaryOptions) {
      this._npcMenu.options = this._npcMenu.primaryOptions
    }
  }
  this.onCloseNpcSpeech?.()
  onClose?.()
}
export function handleNpcSpeechWheelImpl(this: WorldPanelsHud, deltaY: number): boolean {
  if ((!this.npcMenu?.talking && (this.npcMenu !== null || !this._npcSpeech)) || !this._npcSpeech) return false
  const scrollStep = 24
  const dir = deltaY > 0 ? 1 : -1
  this._npcSpeech.autoScroll = false
  const current = this._npcSpeech.scrollY ?? 0
  const maxScroll =
    this._npcSpeech.maxScrollY ||
    Math.max(0, (this._npcSpeech.lines.length ?? 0) * NPC_SPEECH_LINE_HEIGHT_113C - (NPC_SPEECH_BOX_H - 62))
  this._npcSpeech.scrollY = Math.max(0, Math.min(maxScroll, current + dir * scrollStep))
  return true
}
export function handleNpcSpeechKeyDownImpl(this: WorldPanelsHud, key: string): boolean {
  if ((!this.npcMenu?.talking && (this.npcMenu !== null || !this._npcSpeech)) || !this._npcSpeech) return false
  if (key === 'ArrowDown' || key === 'Down') {
    this._npcSpeech.autoScroll = false
    const current = this._npcSpeech.scrollY ?? 0
    const maxScroll =
      this._npcSpeech.maxScrollY ||
      Math.max(0, (this._npcSpeech.lines.length ?? 0) * NPC_SPEECH_LINE_HEIGHT_113C - (NPC_SPEECH_BOX_H - 62))
    this._npcSpeech.scrollY = Math.max(0, Math.min(maxScroll, current + 24))
    return true
  }
  if (key === 'ArrowUp' || key === 'Up') {
    this._npcSpeech.autoScroll = false
    const current = this._npcSpeech.scrollY ?? 0
    this._npcSpeech.scrollY = Math.max(0, current - 24)
    return true
  }
  if (
    key === 'Escape' ||
    key === 'Esc' ||
    key === ' ' ||
    key === 'Space' ||
    key === 'Spacebar' ||
    key === 'Enter'
  ) {
    this.closeNpcSpeech()
    return true
  }
  return false
}
export function openNpcMenuImpl(
  this: WorldPanelsHud,
  arg0: number | TownNpcServiceDescriptor,
  arg1?: TownNpcServiceDescriptor | number,
  arg2?: number | NpcMenuContext | readonly NpcTalkQuestTopic[],
  arg3?: number | null,
  arg4?: NpcMenuContext | readonly NpcTalkQuestTopic[],
): void {
  let descriptor: TownNpcServiceDescriptor
  let screenX = 400
  let screenY = 220
  let hasExplicitCoords = false
  let npcId: number | null = null
  let context: NpcMenuContext | undefined

  const normalizeCtx = (
    val: NpcMenuContext | readonly NpcTalkQuestTopic[] | undefined,
  ): NpcMenuContext | undefined => {
    if (!val) return undefined
    if (Array.isArray(val)) return { questMessages: val }
    return val as NpcMenuContext
  }

  if (typeof arg0 === 'number') {
    npcId = arg0
    descriptor = arg1 as TownNpcServiceDescriptor
    if (typeof arg2 === 'number') {
      screenX = arg2
      hasExplicitCoords = true
      if (typeof arg3 === 'number') {
        screenY = arg3
      }
      context = normalizeCtx(arg4)
    } else if (arg2 && typeof arg2 === 'object') {
      context = normalizeCtx(arg2)
    }
  } else {
    descriptor = arg0
    if (typeof arg1 === 'number') {
      screenX = arg1
      hasExplicitCoords = true
    }
    if (typeof arg2 === 'number') {
      screenY = arg2
      hasExplicitCoords = true
    }
    if (typeof arg3 === 'number' || arg3 === null) npcId = arg3
    context = normalizeCtx(arg4)
  }

  let resolvedPos: { x: number; y: number } | null | undefined = null
  if (context?.npcScreenX !== undefined && context?.npcScreenY !== undefined) {
    const anchor = computeNpcMenuAnchor(context.npcScreenX, context.npcScreenY)
    screenX = anchor.x
    screenY = anchor.y
    hasExplicitCoords = true
  } else if (!hasExplicitCoords && npcId !== null) {
    resolvedPos = this.resolveNpcScreenPosition?.(npcId) ?? this.npcScreenPositions.get(npcId) ?? null
    if (resolvedPos) {
      const anchor = computeNpcMenuAnchor(resolvedPos.x, resolvedPos.y)
      screenX = anchor.x
      screenY = anchor.y
    }
  }

  const effectiveContext: NpcMenuContext = {
    hasUnidentifiedItems:
      context?.hasUnidentifiedItems ??
      (context?.unidentifiedItemCount !== undefined ? context.unidentifiedItemCount > 0 : undefined),
    unidentifiedItemCount: context?.unidentifiedItemCount,
    hasMerc: context?.hasMerc,
    hasDeadMercenary: context?.hasDeadMercenary ?? this.hasDeadMercenary ?? (this.merc ? !this.merc.alive : false),
    deadMercenaryReviveCost:
      context?.deadMercenaryReviveCost ?? this.deadMercenaryReviveCost ?? this.merc?.reviveCost ?? 0,
    deadMercenaryName: context?.deadMercenaryName,
    includeQuestRewards: context?.includeQuestRewards,
    legacyTradeId: context?.legacyTradeId,
    playerLevel: context?.playerLevel,
    playerClass: context?.playerClass,
    act: context?.act ?? descriptor.actIndex,
    suppressGreeting: context?.suppressGreeting,
    returnGreeting: context?.returnGreeting,
    questFlags: context?.questFlags ?? (this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined),
    questMessages: context?.questMessages,
    introPlayed: context?.introPlayed,
    canGoToAct: context?.canGoToAct ?? (this as any).canGoToAct,
    expansion: context?.expansion ?? this.gameExpansion,
    difficulty: context?.difficulty,
    respecAvailable: context?.respecAvailable,
  }
  const primaryOptions = this.buildNpcMenuOptions(descriptor, effectiveContext)
  const resolvedUnitId = npcId ?? 0
  const existing = this._npcMenu
  const isSameNpcSession = Boolean(
    existing &&
      existing.npcId === npcId &&
      (npcId !== null || existing.descriptor?.hcIdx === descriptor.hcIdx),
  )
  const isSameOpenMenu = Boolean(isSameNpcSession && !existing?.talking)
  const options = primaryOptions
  const preservedHoverIdx = isSameOpenMenu && existing?.submenu !== 'talk'
    ? Math.min(Math.max(0, existing!.hoveredOptionIdx ?? 0), Math.max(0, options.length - 1))
    : 0
  const finalX = isSameOpenMenu && !hasExplicitCoords && !resolvedPos ? existing!.x : Math.round(screenX)
  const finalY = isSameOpenMenu && !hasExplicitCoords && !resolvedPos ? existing!.y : Math.round(screenY)

  if (!isSameNpcSession) {
    // D2Client.dll 0x6FAFAB1B / 0x6FAF6830: opening a fresh NPC interaction clears any stale
    // transaction error (`[0x6FBC975B]`) or confirmation (`[0x6FBC9757]`) modal from a prior NPC.
    this.npcTransactionErrorModal = null
    this.dismissNpcConfirmDialogs()
  }

  // D2Client.dll 0x6fb53829 -> 0x6fb53370: first selectable line (option index 0) is selected on open,
  // while in-place re-sync of an already-open NPC menu preserves the player's hovered option index (#665).
  this.npcMenu = {
    npcId,
    npcUnitId: resolvedUnitId,
    npcName: getLocalizedNpcName(descriptor, this.lang),
    x: finalX,
    y: finalY,
    dialogLines: getLocalizedNpcGreetings(descriptor, this.lang),
    talking: this._npcSpeech !== null,
    submenu: 'main',
    primaryOptions,
    questMessages: effectiveContext.questMessages ?? existing?.questMessages,
    descriptor,
    options,
    hoveredOptionIdx: preservedHoverIdx,
    context: effectiveContext,
  }

  // D2Client.dll 0x6fb4cce0 (`NPC_PlayGreetingSound` via `0x6fb4cad0`):
  // Play short NPC greeting sound when opening a new NPC stone menu session (unless suppressed by auto-pop speech).
  if (!isSameNpcSession && !this._npcSpeech && !effectiveContext.suppressGreeting) {
    const greetingSoundId = resolveNpcGreetingSoundId113c(descriptor.hcIdx, {
      mode: effectiveContext.returnGreeting ? 2 : 0,
    })
    if (greetingSoundId > 0) {
      this.onPlayNpcSpeech?.(greetingSoundId)
    }
  }
}
export function openNpcMenuByNameImpl(this: WorldPanelsHud, name: string, screenX = 400, screenY = 220): boolean {
  const desc = getTownNpcDescriptorByName(name)
  if (!desc) return false
  this.openNpcMenu(desc, screenX, screenY, null, {
    includeQuestRewards: false,
    legacyTradeId: true,
  })
  return true
}
export function clickNpcMenuOptionImpl(this: WorldPanelsHud, optionId: string, context?: NpcMenuContext): boolean {
  const menu = this._npcMenu
  if (!menu || !menu.descriptor) return false
  const desc = menu.descriptor
  const npcUnitId = menu.npcUnitId ?? menu.npcId ?? this.activeNpcId ?? 0
  if (npcUnitId > 0) this.activeNpcId = npcUnitId

  if (
    optionId === 'talk_intro' ||
    optionId === 'introduction' ||
    optionId === 'talk_gossip' ||
    optionId === 'gossip' ||
    optionId === 'talk_quest' ||
    optionId.startsWith('talk_quest:')
  ) {
    const isIntro = optionId === 'talk_intro' || optionId === 'introduction'
    const isGossip = optionId === 'talk_gossip' || optionId === 'gossip'
    const topic: 'intro' | 'gossip' | 'quest' = isIntro ? 'intro' : isGossip ? 'gossip' : 'quest'
    const questStringId = optionId.startsWith('talk_quest:')
      ? Number.parseInt(optionId.slice('talk_quest:'.length), 10) || 0
      : 2
    let overrideText: string | undefined
    if (topic === 'quest') {
      const qMsg = (context?.questMessages ?? menu.questMessages)?.find((m) => m.stringId === questStringId)
      if (qMsg) {
        overrideText = this.lang === 'ENG' ? (qMsg.textEn ?? qMsg.text) : (qMsg.textZh ?? qMsg.text)
      }
      if (!overrideText && questStringId > 0) {
        overrideText = resolveNpcDialogueTblText(desc, {
          topic: 'quest',
          questStringId,
          lang: this.lang,
        })
      }
      if (!overrideText && qMsg) {
        overrideText = this.lang === 'ENG' ? qMsg.labelEn : qMsg.labelZh
      }
      if (!overrideText && desc.questLines) {
        const firstQuestLine = Object.values(desc.questLines)[0]
        if (firstQuestLine) {
          overrideText = resolveNpcDialogueTblText(firstQuestLine, { lang: this.lang }) ?? firstQuestLine
        }
      }
    }
    const hadOnNpcMenuAction = Boolean(this.onNpcMenuAction)
    menu.returnToSubmenu = menu.submenu ?? 'talk'
    this.openNpcSpeech(desc, overrideText, topic, topic === 'quest' ? questStringId : undefined)
    if (isGossip) {
      this._npcGossipCursor.set(desc.hcIdx, (this._npcGossipCursor.get(desc.hcIdx) ?? 0) + 1)
    }
    this.onNpcMenuAction?.(optionId as NpcMenuActionId, npcUnitId, desc)
    if (!hadOnNpcMenuAction) {
      if (isIntro || isGossip) {
        if (this.onPlayNpcMessage) {
          this.onPlayNpcMessage(desc.hcIdx, npcUnitId)
        } else {
          this.onQuestMessage?.(npcUnitId, isIntro ? 0 : 1)
        }
      } else {
        this.onQuestMessage?.(npcUnitId, questStringId)
      }
    }
    return true
  }

  if (optionId === 'talk_back') {
    this.closeNpcSpeech()
    this.onNpcMenuAction?.('talk_back', npcUnitId, desc)
    return true
  }

  if (
    optionId === 'cancel' &&
    (menu.submenu === 'talk' || menu.submenu === 'respec') &&
    !menu.talking
  ) {
    const effectiveCtx =
      context ??
      menu.context ?? {
        questFlags: this.serverQuestFlags.length > 0 ? this.serverQuestFlags : undefined,
        canGoToAct: (this as any).canGoToAct,
      }
    const primaryOpts = this.buildNpcMenuOptions(desc, effectiveCtx)
    menu.primaryOptions = primaryOpts
    menu.submenu = 'main'
    menu.returnToSubmenu = undefined
    menu.options = primaryOpts
    menu.hoveredOptionIdx = 0
    return true
  }

  const hasMenuFilterContext = Boolean(
    context &&
      (context.hasUnidentifiedItems !== undefined ||
        context.unidentifiedItemCount !== undefined ||
        context.hasDeadMercenary !== undefined ||
        context.hasMerc !== undefined ||
        context.expansion !== undefined ||
        context.respecAvailable !== undefined ||
        context.includeQuestRewards !== undefined ||
        context.questFlags !== undefined ||
        context.questMessages !== undefined),
  )
  const opts =
    menu.submenu === 'respec'
      ? (menu.options ?? [])
      : hasMenuFilterContext
        ? menu.submenu === 'talk'
          ? this.buildNpcTalkSubmenuOptions(desc, context)
          : this.buildNpcMenuOptions(desc, context)
        : (menu.options ?? [])
  const opt = opts.find(
    o =>
      o.id === optionId ||
      (optionId === 'trade' && o.id === 'trade_repair') ||
      (optionId === 'trade_repair' && o.id === 'trade') ||
      (optionId === 'resurrect_merc' && o.id === 'resurrect'),
  )
  if (!opt) return false

  if (opt.id === 'talk') {
    // D2Client.dll 0x6FAFA2F0 -> 0x6FAF9D80(0x0D35): clicking 'talk' closes the main menu and opens
    // ONLY the Talk topic submenu without eagerly allocating scrolling speech ([0x6FBC3A68] stays NULL).
    const talkCtx: NpcMenuContext = {
      ...menu.context,
      ...context,
      questMessages: context?.questMessages ?? menu.questMessages,
    }
    const talkOptions = this.buildNpcTalkSubmenuOptions(desc, talkCtx)
    menu.primaryOptions = menu.primaryOptions ?? menu.options
    menu.questMessages = talkCtx.questMessages
    menu.submenu = 'talk'
    menu.options = talkOptions
    menu.hoveredOptionIdx = 0
    menu.talking = false

    const hadOnNpcMenuAction = Boolean(this.onNpcMenuAction)
    this.onNpcMenuAction?.('talk', npcUnitId, desc)
    if (!hadOnNpcMenuAction) {
      this.onQuestMessage?.(npcUnitId, 0)
    }
    return true
  }

  this._speechOpenedDuringAction = false
  const hadOnNpcMenuAction = Boolean(this.onNpcMenuAction)
  this.onNpcMenuAction?.(opt.id, npcUnitId, desc)

  if (opt.id === 'cancel') {
    this._npcMenu = null
    this._npcSpeech = null
    context?.onCancel?.()
    return true
  }

  if (opt.id === 'hire') {
    this._hireOriginNpc = {
      descriptor: desc,
      x: menu.x,
      y: menu.y,
      npcId: npcUnitId,
      context: menu.context,
    }
    this._npcMenu = null
    this._activePanel = 'hire'
    this.hireSelectedIndex = -1
    this.hireHoveredIndex = null
    this.hireScrollOffset = 0
    this.replaceMercConfirmOpen = false
    this.pendingHireCandidate = null
    if (!hadOnNpcMenuAction) {
      this.onNpcEntityAction?.(3, npcUnitId, 0)
    }
    return true
  }

  if (opt.id === 'resurrect') {
    this._npcMenu = null
    if (!hadOnNpcMenuAction) {
      this.onResurrectMerc?.(npcUnitId)
      this.onNpcCancel?.(npcUnitId)
    }
    return true
  }

  if (opt.id === 'travel_east' || opt.id === 'travel_west' || opt.id === 'travel_harrogath') {
    this._npcMenu = null
    if (!hadOnNpcMenuAction) {
      const destArea =
        opt.id === 'travel_harrogath'
          ? 109
          : opt.id === 'travel_east'
            ? (desc.actIndex === 0 || desc.hcIdx === 155 ? 40 : 75)
            : (desc.actIndex === 1 || desc.hcIdx === 175 ? 1 : 40)
      // D2Client.dll 0x6faf8150 -> 0x6faf7b20: send NpcCancel (0x30) before EntityAction (0x38)
      this.onNpcCancel?.(npcUnitId)
      this.onNpcEntityAction?.(0, npcUnitId, destArea)
    }
    return true
  }

  if (opt.id === 'imbue' || opt.id === 'add_sockets' || opt.id === 'personalize') {
    if (!hadOnNpcMenuAction) {
      this._npcMenu = null
      this._activePanel = opt.id
    }
    return true
  }

  if (opt.id === 'identify') {
    this._npcMenu = null
    this.onIdentifyAll?.(npcUnitId, desc)
    return true
  }

  if (opt.id === 'respec') {
    // D2Client.dll 0x6FAFA2A0 -> 0x6FAF9C80(0x2BA0): header line is 0x2BA0 (ResetStatSkillPoints) in gold;
    // option 0 is 0x0D49 ('ok', callback 0x6FAF90D0), option 1 is 0x0D48 ('cancel', callback 0x6FAF9200).
    this._npcMenu = {
      ...menu,
      submenu: 'respec',
      options: [
        {
          id: 'confirm_respec',
          strIdx: 0x0d49,
          label: requireTbl('ok', this.lang),
          labelZh: requireTbl('ok', 'CHI'),
          labelEn: requireTbl('ok', 'ENG'),
        },
        {
          id: 'cancel',
          strIdx: 0x0d48,
          label: requireTbl('lowercasecancel', this.lang),
          labelZh: requireTbl('lowercasecancel', 'CHI'),
          labelEn: requireTbl('lowercasecancel', 'ENG'),
        },
      ],
      hoveredOptionIdx: 0,
    }
    return true
  }

  if (opt.id === 'confirm_respec') {
    this._npcMenu = null
    if (!hadOnNpcMenuAction) {
      // D2Client.dll 0x6faf90d0: C2S 0x30 NpcCancel (0x6faf8150) first, then C2S 0x38 action 0 / complement 0.
      this.onNpcCancel?.(npcUnitId)
      this.onNpcEntityAction?.(0, npcUnitId, 0)
    }
    return true
  }

  if (opt.id === 'trade' || opt.id === 'trade_repair' || opt.id === 'gamble') {
    this._npcMenu = null
    this._activePanel = 'vendor'
    return true
  }

  return true
}
export function getNpcMenuLayoutImpl(
  this: WorldPanelsHud,
  font?: Pick<D2FontRenderer, 'measureText'> | null,
  viewportWidth: number = this.viewportWidth,
  viewportHeight: number = this.viewportHeight,
): NpcDialogLayout | null {
  if (!this.npcMenu) return null
  const opts = this.npcMenu.options ?? [
    { id: 'talk', strIdx: 3381, label: '交談', labelZh: '交談', labelEn: 'talk' },
    { id: 'cancel', strIdx: 4142, label: '取消', labelZh: '取消', labelEn: 'cancel' },
  ]
  const headerName = resolveNpcMenuHeaderText113c(this.npcMenu, this.lang)
  const resolvedFont = font === undefined ? this.defaultFont : font
  return computeNpcDialogLayout(
    headerName,
    opts,
    this.npcMenu.x,
    this.npcMenu.y,
    resolvedFont,
    this.lang,
    viewportWidth,
    viewportHeight,
  )
}
export function isPointInNpcMenuImpl(
  this: WorldPanelsHud,
  logicalX: number,
  logicalY: number,
  font?: Pick<D2FontRenderer, 'measureText'> | null,
  viewportWidth: number = this.viewportWidth,
  viewportHeight: number = this.viewportHeight,
): boolean {
  if (!this.npcMenu && !this._npcSpeech) return false
  if (this.npcMenu?.talking || (!this.npcMenu && this._npcSpeech !== null)) {
    const rect = computeNpcSpeechBoxRect113c(this.npcMenu, this._npcSpeech, viewportWidth, viewportHeight)
    return (
      logicalX >= rect.x &&
      logicalX <= rect.x + rect.w &&
      logicalY >= rect.y &&
      logicalY <= rect.y + rect.h
    )
  }
  if (!this.npcMenu) return false
  const layout = this.getNpcMenuLayout(font, viewportWidth, viewportHeight)
  if (!layout) return false
  return (
    logicalX >= layout.left &&
    logicalX <= layout.left + layout.width &&
    logicalY >= layout.top &&
    logicalY <= layout.top + layout.height
  )
}
export function handleNpcMenuMoveImpl(
  this: WorldPanelsHud,
  logicalX: number,
  logicalY: number,
  font?: Pick<D2FontRenderer, 'measureText'> | null,
  viewportWidth: number = this.viewportWidth,
  viewportHeight: number = this.viewportHeight,
): void {
  if (!this.npcMenu || this.npcMenu.talking) return
  const layout = this.getNpcMenuLayout(font, viewportWidth, viewportHeight)
  if (!layout) return
  // D2Client.dll 0x6fb533c0 -> 0x6fb534b0: update selected option when cursor hits a selectable line;
  // when cursor is outside selectable lines (0x6fb533de: je 0x6fb53402), keep existing selection.
  const hitIdx = hitTestNpcDialogOption(layout, logicalX, logicalY)
  if (hitIdx !== null) {
    this.npcMenu.hoveredOptionIdx = hitIdx
  }
}
export function handleNpcMenuClickImpl(
  this: WorldPanelsHud,
  logicalX: number,
  logicalY: number,
  callbacks: {
    onOpenVendor: (descriptor: TownNpcServiceDescriptor, mode: 'trade' | 'gamble') => void
    onIdentifyAll: (descriptor: TownNpcServiceDescriptor) => void
    /** Menu dismissed (`cancel` option or click outside): the caller sends `NpcCancel` (0x30). */
    onCancel: () => void
  },
  font?: Pick<D2FontRenderer, 'measureText'> | null,
  viewportWidth: number = this.viewportWidth,
  viewportHeight: number = this.viewportHeight,
): boolean {
  if (!this.npcMenu && !this._npcSpeech) return false
  if (this.npcMenu?.talking || (!this.npcMenu && this._npcSpeech !== null)) {
    this.closeNpcSpeech()
    return true
  }
  if (!this.npcMenu) return false

  const opts = this.npcMenu.options ?? [
    { id: 'talk', strIdx: 3381, label: '交談', labelZh: '交談', labelEn: 'talk' },
    { id: 'cancel', strIdx: 4142, label: '取消', labelZh: '取消', labelEn: 'cancel' },
  ]
  const headerName = resolveNpcMenuHeaderText113c(this.npcMenu, this.lang)
  const resolvedFont = font === undefined ? this.defaultFont : font
  const layout = computeNpcDialogLayout(
    headerName,
    opts,
    this.npcMenu.x,
    this.npcMenu.y,
    resolvedFont,
    this.lang,
    viewportWidth,
    viewportHeight,
  )

  if (
    logicalX < layout.left ||
    logicalX > layout.left + layout.width ||
    logicalY < layout.top ||
    logicalY > layout.top + layout.height
  ) {
    this.npcMenu = null
    this._npcSpeech = null
    this.onCloseNpcSpeech?.()
    callbacks.onCancel()
    return true
  }

  const hitIdx = hitTestNpcDialogOption(layout, logicalX, logicalY)
  if (hitIdx !== null) {
    this.npcMenu.hoveredOptionIdx = hitIdx
    const opt = opts[hitIdx]!
    const desc = this.npcMenu.descriptor
    if (opt.id === 'talk') {
      this.clickNpcMenuOption('talk')
    } else if ((opt.id === 'trade' || opt.id === 'trade_repair') && desc) {
      this.npcMenu = null
      callbacks.onOpenVendor(desc, 'trade')
    } else if (opt.id === 'gamble' && desc) {
      this.npcMenu = null
      callbacks.onOpenVendor(desc, 'gamble')
    } else if (opt.id === 'identify' && desc) {
      this.npcMenu = null
      callbacks.onIdentifyAll(desc)
    } else if (opt.id === 'cancel') {
      if (this.npcMenu.submenu === 'talk' || this.npcMenu.submenu === 'respec') {
        this.clickNpcMenuOption('cancel')
      } else {
        this.npcMenu = null
        this._npcSpeech = null
        this.onCloseNpcSpeech?.()
        callbacks.onCancel()
      }
    } else {
      this.clickNpcMenuOption(opt.id)
    }
    return true
  }
  return true
}
/**
 * Draw Town NPC Stone Interaction Menu (`dialog.cpp` `0x6fb53840` + `npcmenu.cpp` `0x6faf8c50` + `boxpieces.dc6` `0x6fb6e4c0`).
 */
export function drawNpcMenuImpl(
  this: WorldPanelsHud,
  ctx: CanvasRenderingContext2D,
  font: D2FontRenderer,
  assets?: {
    boxPiecesImg?: HTMLImageElement | null
    focus16Img?: HTMLImageElement | null
  },
  viewportWidth: number = this.viewportWidth,
  viewportHeight: number = this.viewportHeight,
): void {
  if (!this.npcMenu && !this._npcSpeech) return
  const boxPiecesImg = this.assertValidUiImage(
    assets && 'boxPiecesImg' in assets ? assets.boxPiecesImg : this.getBoxPiecesImage(),
    'boxPiecesImg',
  )
  if (this.npcMenu?.talking || (!this.npcMenu && this._npcSpeech !== null)) {
    // D2Client.dll 0x6FB14250 (`ApplyNpcSpeechOption`) & 0x6FB2BBF3..0x6FB2BE28 (`[0x6fbc3ab6]`):
    // When `npcSpeech === 'audioOnly'`, suppress the NPC dialog text scroll box while audio plays.
    const npcSpeechMode =
      this.getEscapeMenuSettings?.().npcSpeech ?? this.escapeMenuFallbackSettings.npcSpeech
    if (npcSpeechMode === 'audioOnly' && this._npcSpeech?.standaloneMode === undefined) {
      return
    }
    const talkHeaderName = this.npcMenu
      ? this.npcMenu.descriptor
        ? getLocalizedNpcName(this.npcMenu.descriptor, this.lang)
        : getLocalizedNpcName(this.npcMenu.npcName, this.lang)
      : (this._npcSpeech?.title ?? '')
    const speechRect = computeNpcSpeechBoxRect113c(this.npcMenu, this._npcSpeech, viewportWidth, viewportHeight)
    const boxW = speechRect.w
    const boxH = speechRect.h
    const bx = speechRect.x
    const by = speechRect.y

    drawStoneBoxFrame(ctx, bx, by, boxW, boxH, boxPiecesImg)

    if (talkHeaderName) {
      font.drawText(ctx, talkHeaderName, bx + Math.trunc(boxW / 2), by + 24, {
        font: 'font16',
        color: 'gold',
        align: 'center',
      })
    }

    const dialogLines = this._npcSpeech?.lines
      ? this._npcSpeech.lines
      : this.npcMenu?.descriptor
        ? getLocalizedNpcGreetings(this.npcMenu.descriptor, this.lang)
        : (this.npcMenu?.dialogLines ?? [])
    const bodyText = dialogLines.join('\n')
    // D2Client.dll 0x6fb2bcbd: left/right text margin is 0x10 (16px) inside 0x145 (325px) box.
    const textW = boxW - 32
    const hasHeader = Boolean(talkHeaderName)
    const textH = hasHeader ? boxH - 64 : boxH - 20
    const textX = bx + 16
    const textY = hasHeader ? by + 44 : by + 10
    // D2Client.dll 0x6FB2BCDF..0x6FB2BCEA: one speech line is 0x4800 >> 10 = 18 px.
    const lineH = NPC_SPEECH_LINE_HEIGHT_113C
    // D2FontRenderer.drawText treats y as the alphabetic baseline (glyph ascent = 12px, descent = 2px).
    // Offset baseline by 13px from lineTop so Line 0 renders at [textY + 1, textY + 15] inside clip rect.
    const baselineOffset = 13

    // D2Client.dll 0x6FB2BB75 / 0x6FB2C6DB / 0x6FB2D2BE / 0x6FB2D526: SetFont(8) = FontFormal11
    const wrappedLines = wrapSpeechText(font, bodyText, textW, 'fontformal11')
    const totalTextH = wrappedLines.length * lineH
    const maxScrollY = Math.max(0, totalTextH - textH)

    if (this._npcSpeech) {
      this._npcSpeech.maxScrollY = maxScrollY
      if (this._npcSpeech.scrollY === undefined) {
        this._npcSpeech.scrollY = 0
        this._npcSpeech.autoScroll = true
      }

      // D2Client.dll 0x6FB2BB86..0x6FB2BB93: the first drawn frame only latches the start tick.
      // Later frames recompute the offset from the start tick (0x6FB2BB9A..0x6FB2BBE8); it is not
      // accumulated per frame. `lastScrollTimeMs` holds that start tick (+0x1E).
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      if (this._npcSpeech.lastScrollTimeMs === undefined) {
        this._npcSpeech.lastScrollTimeMs = now
      } else if (this._npcSpeech.autoScroll) {
        const px = npcSpeechScrollPixels113c(
          now - this._npcSpeech.lastScrollTimeMs,
          this._npcSpeech.scrollRate ?? 0,
        )
        this._npcSpeech.scrollY = Math.min(maxScrollY, px)
      }
    }

    const scrollY = this._npcSpeech?.scrollY ?? 0

    ctx.save()
    ctx.beginPath()
    ctx.rect(textX, textY, textW, textH)
    ctx.clip()

    for (let i = 0; i < wrappedLines.length; i++) {
      const lineTop = textY + i * lineH - scrollY
      // Only draw lines whose glyphs fit inside the inner box without being sliced at top/bottom borders
      if (lineTop >= textY - 3 && lineTop + lineH <= textY + textH + 2) {
        if (typeof font.drawClippedText113c === 'function') {
          font.drawClippedText113c(
            ctx,
            wrappedLines[i]!,
            textX,
            lineTop + baselineOffset,
            { x: textX, y: textY, w: textW, h: textH },
            {
              font: 'fontformal11',
              color: 'white',
              lang: this.lang,
            },
          )
        } else {
          font.drawText(ctx, wrappedLines[i]!, textX, lineTop + baselineOffset, {
            font: 'fontformal11',
            color: 'white',
          })
        }
      }
    }
    ctx.restore()
    return
  }
  if (!this.npcMenu) return

  const headerName = resolveNpcMenuHeaderText113c(this.npcMenu, this.lang)
  const opts = this.npcMenu.options ?? [
    { id: 'talk', strIdx: 3381, label: '交談', labelZh: '交談', labelEn: 'talk' },
    { id: 'cancel', strIdx: 4142, label: '取消', labelZh: '取消', labelEn: 'cancel' },
  ]
  const layout = computeNpcDialogLayout(
    headerName,
    opts,
    this.npcMenu.x,
    this.npcMenu.y,
    font,
    this.lang,
    viewportWidth,
    viewportHeight,
  )

  // 1. D2Client.dll 0x6fb53890 + 0x6fb6e4c0: dark translucent fill + carved stone boxpieces.dc6 border
  drawStoneBoxFrame(ctx, layout.left, layout.top, layout.width, layout.height, boxPiecesImg)

  const centerX = layout.left + Math.trunc(layout.width / 2)

  // 2. D2Client.dll 0x6faf8c67 + 0x6fb53912: Line 0 NPC Name Header in Font16 Gold (color = 4, step = 21)
  font.drawText(ctx, headerName, centerX, layout.headerY, {
    font: 'font16',
    color: 'gold',
    align: 'center',
  })

  // 3. D2Client.dll 0x6faf8f81 + 0x6fb53988..0x6fb53a05: Options in Font16, Blue ('blue', 3) when selected else White ('white', 0)
  const selectedIdx = this.npcMenu.hoveredOptionIdx ?? 0
  for (let i = 0; i < opts.length; i++) {
    const opt = opts[i]!
    const rowY = layout.optionYs[i]!
    const selected = selectedIdx === i
    font.drawText(ctx, this.lang === 'ENG' ? opt.labelEn : opt.labelZh, centerX, rowY, {
      font: 'font16',
      color: selected ? 'blue' : 'white',
      align: 'center',
    })
  }
}
