/**
 * Pure 1.13c monster `.tbl` string lookup and `wMonUModStrTable` mapping shared by
 * `ui-model/` and `ui/`.
 */

import { CANONICAL_CHI_TBL_DICT, CANONICAL_ENG_TBL_DICT } from '../data/canonical-tbl-strings.ts'

/**
 * Resolve a `.tbl` string key in `CANONICAL_ENG_TBL_DICT` or `CANONICAL_CHI_TBL_DICT`
 * (falling back from CHI to ENG when a key is expansion-only).
 */
export function lookupMonsterTblString(key: string, locale: 'en' | 'zh' = 'en'): string | undefined {
  if (!key) return undefined
  if (locale === 'zh') {
    return CANONICAL_CHI_TBL_DICT[key] ?? CANONICAL_ENG_TBL_DICT[key]
  }
  return CANONICAL_ENG_TBL_DICT[key]
}

/**
 * Complete `wMonUModStrTable` (`D2Client.dll` `.data:0x6FBA9F88`) lookup map
 * covering all 14 displayed `MonUMod.txt` IDs (`5..9, 17, 18, 24..30`),
 * canonical names, `.tbl` keys (`3205..3218`), and `MonUMod.txt` short names.
 */
export const MONSTER_UMOD_TBL_KEYS: Readonly<Record<string, { readonly tblKey: string; readonly label: string }>> = {
  '5': { tblKey: 'uniquextrastrong', label: 'Extra Strong' },
  strong: { tblKey: 'uniquextrastrong', label: 'Extra Strong' },
  uniquextrastrong: { tblKey: 'uniquextrastrong', label: 'Extra Strong' },
  '6': { tblKey: 'uniqueextrafast', label: 'Extra Fast' },
  fast: { tblKey: 'uniqueextrafast', label: 'Extra Fast' },
  uniqueextrafast: { tblKey: 'uniqueextrafast', label: 'Extra Fast' },
  '7': { tblKey: 'uniquecursed', label: 'Cursed' },
  cursed: { tblKey: 'uniquecursed', label: 'Cursed' },
  curse: { tblKey: 'uniquecursed', label: 'Cursed' },
  uniquecursed: { tblKey: 'uniquecursed', label: 'Cursed' },
  '8': { tblKey: 'uniquemagicresistance', label: 'Magic Resistant' },
  magicresistant: { tblKey: 'uniquemagicresistance', label: 'Magic Resistant' },
  resist: { tblKey: 'uniquemagicresistance', label: 'Magic Resistant' },
  uniquemagicresistance: { tblKey: 'uniquemagicresistance', label: 'Magic Resistant' },
  '9': { tblKey: 'uniquefireenchanted', label: 'Fire Enchanted' },
  fireenchant: { tblKey: 'uniquefireenchanted', label: 'Fire Enchanted' },
  fire: { tblKey: 'uniquefireenchanted', label: 'Fire Enchanted' },
  uniquefireenchanted: { tblKey: 'uniquefireenchanted', label: 'Fire Enchanted' },
  '17': { tblKey: 'monsteruniqueprop2', label: 'Lightning Enchanted' },
  lightenchant: { tblKey: 'monsteruniqueprop2', label: 'Lightning Enchanted' },
  lightning: { tblKey: 'monsteruniqueprop2', label: 'Lightning Enchanted' },
  monsteruniqueprop2: { tblKey: 'monsteruniqueprop2', label: 'Lightning Enchanted' },
  '18': { tblKey: 'monsteruniqueprop1', label: 'Cold Enchanted' },
  coldenchant: { tblKey: 'monsteruniqueprop1', label: 'Cold Enchanted' },
  cold: { tblKey: 'monsteruniqueprop1', label: 'Cold Enchanted' },
  monsteruniqueprop1: { tblKey: 'monsteruniqueprop1', label: 'Cold Enchanted' },
  '24': { tblKey: 'monsteruniqueprop8', label: 'Thief' },
  thief: { tblKey: 'monsteruniqueprop8', label: 'Thief' },
  monsteruniqueprop8: { tblKey: 'monsteruniqueprop8', label: 'Thief' },
  '25': { tblKey: 'monsteruniqueprop3', label: 'Mana Burn' },
  manahit: { tblKey: 'monsteruniqueprop3', label: 'Mana Burn' },
  mana: { tblKey: 'monsteruniqueprop3', label: 'Mana Burn' },
  monsteruniqueprop3: { tblKey: 'monsteruniqueprop3', label: 'Mana Burn' },
  '26': { tblKey: 'monsteruniqueprop5', label: 'Teleportation' },
  teleport: { tblKey: 'monsteruniqueprop5', label: 'Teleportation' },
  monsteruniqueprop5: { tblKey: 'monsteruniqueprop5', label: 'Teleportation' },
  '27': { tblKey: 'monsteruniqueprop4', label: 'Spectral Hit' },
  spectralhit: { tblKey: 'monsteruniqueprop4', label: 'Spectral Hit' },
  spectral: { tblKey: 'monsteruniqueprop4', label: 'Spectral Hit' },
  monsteruniqueprop4: { tblKey: 'monsteruniqueprop4', label: 'Spectral Hit' },
  '28': { tblKey: 'monsteruniqueprop6', label: 'Stone Skin' },
  stoneskin: { tblKey: 'monsteruniqueprop6', label: 'Stone Skin' },
  monsteruniqueprop6: { tblKey: 'monsteruniqueprop6', label: 'Stone Skin' },
  '29': { tblKey: 'monsteruniqueprop7', label: 'Multiple Shots' },
  multishot: { tblKey: 'monsteruniqueprop7', label: 'Multiple Shots' },
  multi: { tblKey: 'monsteruniqueprop7', label: 'Multiple Shots' },
  monsteruniqueprop7: { tblKey: 'monsteruniqueprop7', label: 'Multiple Shots' },
  '30': { tblKey: 'monsteruniqueprop9', label: 'Aura Enchanted' },
  aura: { tblKey: 'monsteruniqueprop9', label: 'Aura Enchanted' },
  monsteruniqueprop9: { tblKey: 'monsteruniqueprop9', label: 'Aura Enchanted' },
}
