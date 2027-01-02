/**
 * Shared monster/hireling state, life, and modifier helpers for world event handlers.
 */

import { resolveMonsterCmdLifePct } from '../../../netproto/index.ts'
import { resolveTblKey } from '../../../common/data/canonical-tbl-strings.ts'
import { advanceD2SeedWords } from '../../../common/rng/d2-rng.ts'
import { monsterLight113c } from '../../../common/units/light-sources-113c.ts'
import {
  FIXED_UNIQUE_BOSS_HCIDX_SET,
  rollUniqueMonsterNameKeys,
} from '../../../common/units/monsters-data.ts'
import {
  MONSTATS_113C_ROWS,
  SUPERUNIQUES_113C_ROWS,
} from '../../../common/units/monstats-113c-data.ts'
import { computeEffectiveMercenaryStats } from '../derived-stats.ts'
import type { ClientUnit } from '../client-unit.ts'
import { DEAD_MERC_NAME_ID_NONE, type ClientWorldInternal } from '../world-skill-state-tables.ts'

/** `D2Common.#11104` (`0x6fd6a2d0`): returns true iff monster `classId` is one of the 5 hireling classes (0x10f, 0x152, 0x167, 0x230, 0x231). */

export function isHirelingMonsterClassId113c(classId: number): boolean {
  return classId === 0x10f || classId === 0x152 || classId === 0x167 || classId === 0x230 || classId === 0x231
}

/**
 * `D2Client.dll 0x6fafe14d..0x6fafe19a` (monster cmd `0x13` from `0x0C`/`0x0D`/`0x0F`):
 * passes bit 7 of `rawLife` to `0x6facfca0` (`monsterData17` bit 0), and writes
 * `STAT_HITPOINTS (6) = (low7 > 1 ? low7 + 1 : low7) << 8` ONLY when `low7 !== 0` (never kills on 0).
 */
export function applyMonsterNoFhrHit0x6FAFE14D(
  world: ClientWorldInternal,
  unit: ClientUnit,
  npcUnit: NonNullable<ReturnType<ClientWorldInternal['npcMotion']['getUnit']>>,
  hitClassByte: number,
  rawLifeByte: number,
): void {
  const rawLife = rawLifeByte & 0xff
  // D2Client.dll 0x6fafe14d..0x6fafe1a0: s[0] = hitClass ([ebx]), s[1] = rawLife ([ebx+0x4]).
  world.npcMotion.executeCmd0x6FAFDC70(npcUnit, 0x13, [hitClassByte & 0xff, rawLife, 0, 0, 0, 0, 0])
  world.syncClientUnitFromNpcMotion(npcUnit)
  const low7 = rawLife & 0x7f
  if (low7 > 0) {
    const scaled = low7 > 1 ? low7 + 1 : low7
    unit.stats.set(6 /* STAT_HITPOINTS */, scaled << 8, 0)
  }
}

/**
 * Resolve monster life (`0..128`, or `undefined` when the command does not write `STAT_HITPOINTS`)
 * from a full 7-dword `0x6FAFDC70` argument block:
 * - `0x6D` NPCStop (`0x6fb5f32e`): implicit `cmd=0x07` from unmasked `s[2]`
 * - `0x06` GH / `0x07` NU / `0x08` DT / `0x09` DD: from `s[2]`
 * - `0x13` non-FHR hit (`0x6fafe16c`): from `s[1]` low 7 bits (`> 1 ? v + 1 : v`, `0 -> undefined`)
 * - `0x14` KB (`0x6fafe1e6`): from unmasked `s[5]` (`1..128`, `0 -> undefined`)
 */
export function resolveMonsterNpcLifeFromArgs113c(
  opcode: number | undefined,
  cmd: number,
  s: readonly (number | null)[],
): number | undefined {
  if (opcode === 0x6d) {
    return typeof s[2] === 'number' ? resolveMonsterCmdLifePct(0x07, s[2]) : undefined
  }
  if (cmd === 0x06 || cmd === 0x07 || cmd === 0x08 || cmd === 0x09) {
    return typeof s[2] === 'number' ? resolveMonsterCmdLifePct(cmd, s[2]) : undefined
  }
  if (cmd === 0x13) {
    return typeof s[1] === 'number' ? resolveMonsterCmdLifePct(0x06, s[1]) : undefined
  }
  if (cmd === 0x14) {
    const raw = typeof s[5] === 'number' ? s[5] & 0xff : 0
    return raw > 0 ? Math.min(128, raw) : undefined
  }
  return undefined
}

/**
 * Mirror an explicit `0x6FAFDC70` monster life update into `unit.stats` stat 6 (`life << 8`,
 * `D2Common.#10887`) for non-roster-merc monsters and into `_merc`/`_pets` roster entries
 * (keeping `syncMercStat6FromLifePct` authoritative for the player's own roster merc).
 */
export function syncMonsterLifeStat6AndRoster113c(
  world: ClientWorldInternal,
  unit: ClientUnit,
  lifePct: number | undefined,
  isDead: boolean,
  opts?: {
    readonly reviveRosterFlags?: boolean
    readonly skipMercStat6?: boolean
    readonly skipRosterLife?: boolean
    readonly skipStat6?: boolean
  },
): void {
  const isOwnRosterMerc = world.isOwnRosterMercUnitId(unit.id)
  if (isDead || lifePct === 0) {
    if (!opts?.skipStat6 && !isOwnRosterMerc) {
      unit.stats.set(6 /* STAT_HITPOINTS */, 0, 0)
    }
    if (world._merc && unit.id === world._merc.mercId) {
      world._merc.isDead = true
      world._merc.lifePct = 0
      world._merc.lifePctScale = 128
      syncMercStat6FromLifePct(world, unit, 0, 128)
    }
    const pet = world._pets.get(unit.id)
    if (pet) {
      pet.isDead = true
      pet.lifePct = 0
      pet.lifePctScale = 128
    }
    return
  }
  if (lifePct !== undefined && lifePct > 0) {
    if (!opts?.skipStat6 && !isOwnRosterMerc) {
      unit.stats.set(6 /* STAT_HITPOINTS */, lifePct << 8, 0)
    }
    if (!opts?.skipRosterLife) {
      if (world._merc && unit.id === world._merc.mercId) {
        world._merc.lifePct = lifePct
        world._merc.lifePctScale = 128
        if (opts?.reviveRosterFlags && world._deadMercNameId === DEAD_MERC_NAME_ID_NONE) {
          world._merc.isDead = false
        }
        if (!opts?.skipMercStat6) {
          syncMercStat6FromLifePct(world, unit, lifePct, 128)
        }
      }
      const pet = world._pets.get(unit.id)
      if (pet) {
        pet.lifePct = lifePct
        pet.lifePctScale = 128
        if (opts?.reviveRosterFlags) {
          pet.isDead = false
        }
      }
    }
  }
}

/**
 * `D2Client.dll 0x6FAFD160` (`InitMonsterUnit` / `0x6FAFD610` `ChangeClass`):
 * Seeds the 6 difficulty resistances (`stats 36, 37, 39, 41, 43, 45`), the monster's 8 `MonStats.txt`
 * skills (with difficulty bonus levels: NM +3, Hell +7 per 0x6FAFD450), and fixed initial facing overrides
 * (`0x6FAFD532..0x6FAFD59C`: `baseId 96 -> 7`, `classId 351 -> 24`, `353 -> 40`, `352/357/344 -> 0`).
 */
export function seedMonsterInitStatsAndSkills0x6FAFD160(
  world: ClientWorldInternal,
  unit: ClientUnit,
  applyFacingOverrides: boolean,
): void {
  const monRow = MONSTATS_113C_ROWS[unit.classId]
  if (!monRow) return
  const diffIdx = Math.max(0, Math.min(2, world.difficulty | 0)) as 0 | 1 | 2
  unit.stats.set(36, monRow.resDm[diffIdx] ?? 0, 0)
  unit.stats.set(37, monRow.resMa[diffIdx] ?? 0, 0)
  unit.stats.set(39, monRow.resFi[diffIdx] ?? 0, 0)
  unit.stats.set(41, monRow.resLi[diffIdx] ?? 0, 0)
  unit.stats.set(43, monRow.resCo[diffIdx] ?? 0, 0)
  unit.stats.set(45, monRow.resPo[diffIdx] ?? 0, 0)
  if (!unit.monsterSkills) {
    unit.monsterSkills = new Map()
  } else {
    unit.monsterSkills.clear()
  }
  const diffSkillBonus = diffIdx === 2 ? 7 : diffIdx === 1 ? 3 : 0
  for (const sk of monRow.skills) {
    if (sk.skillId > 0) {
      unit.monsterSkills.set(sk.skillId, {
        level: Math.max(1, sk.level + diffSkillBonus),
        mode: sk.mode === 'S1' ? 8 : sk.mode === 'S2' ? 9 : sk.mode === 'S3' ? 10 : sk.mode === 'S4' ? 11 : sk.mode === 'SC' ? 7 : 4,
      })
    }
  }
  if (applyFacingOverrides) {
    if (unit.classId === 351) {
      unit.setDirection(24)
    } else if (unit.classId === 353) {
      unit.setDirection(40)
    } else if (unit.classId === 352 || unit.classId === 357 || unit.classId === 344) {
      unit.setDirection(0)
    } else if (
      unit.classId === 96 ||
      monRow.baseId === 'mummy1' ||
      unit.classId === 301 ||
      monRow.baseId === 'vilechild1'
    ) {
      unit.setDirection(7)
    }
  }
}

/**
 * `D2Client.dll 0x6fb32fb6..0x6fb32fd3 -> 0x6faf7ab0`:
 * When a sold item awaiting removal (`[0x6fbc978e]!=0 && [0x6fbc9781]==1 && itemId==[0x6fbc9786]`) is freed
 * (via `S2C 0x42 ClearCursor` or item removal `0x6faf7cd0/7d00/7d30`), clears the pending flag and sets
 * `[0x6fbc974f]`:
 *   - No prior abort/desync, or `now - [0x6fbd2301] > 1000 ms` -> `now + 100 ms` (`0x64`)
 *   - Recent abort/desync (`[0x6fbd2305] > 0` and `elapsed <= 1000 ms`) -> `now + (min([0x6fbd2305], 10) + 30) * 500 ms`
 * Note: `[0x6fbd2301]` / `[0x6fbd2305]` are written ONLY by aborted/desynced tx paths (`0x6faf71b6`/`0x6faf8542`),
 * NOT by normal sends (`0x6faf7039` writes `[0x6fbd2309]`).
 */
/** Resolves the local player's active mercenary unit ID (`0` if none is assigned). */

export function resolveOwnMercId113c(world: ClientWorldInternal): number {
  if (world._merc && world._merc.mercId > 0) {
    return world._merc.mercId
  }
  if (world.selfId !== 0) {
    for (const pet of world._pets.values()) {
      if (pet.petType === 7 && pet.ownerId === world.selfId && pet.unitId > 0) {
        return pet.unitId
      }
    }
  }
  return 0
}

/** Default MonUMod list executed before the 9 unit slots (`D2Client.dll 0x6fb86d2c..0x6fb86d3c`). */

const DEFAULT_MON_UMODS_0x6FB86D2C = [1, 2, 3, 4] as const

/** Champion title prefix map matching `D2Client.dll 0x6fb86d64` (uMod -> TBL string key / fallback). */

const CHAMPION_TITLE_BY_UMOD_0x6FB86D64: Readonly<Record<number, { readonly key: string; readonly fallback: string }>> = {
  16: { key: 'Champion', fallback: 'Champion' },
  36: { key: 'champghostlyX', fallback: 'Ghostly' },
  37: { key: 'champfanaticX', fallback: 'Fanatic' },
  38: { key: 'champpossessedX', fallback: 'Possessed' },
  39: { key: 'champberserkX', fallback: 'Berserker' },
}

/**
 * 1.13c `D2Client.dll 0x6fad0f20` (called by `S2C 0x57` at `0x6fb5d624` and monster init `0x6fafd428`/`0x6fafd8a4`):
 * When `unit` is a monster and `aUMods[0] !== 0` (`0x6fad0f3a`), executes client modifier callbacks from
 * dispatch table `0x6fbaa340` for the default list `{1, 2, 3, 4}` (`0x6fb86d2c`) followed by all 9 slots
 * `aUMods[0..8]`, passing `isUnique = (fTypeFlag >> 3) & 1`, then refreshes the monster colormap/palette.
 */
export function applyMonsterModifierEffects0x6FAD0F20(
  world: ClientWorldInternal,
  unit: ClientUnit,
  slots: readonly number[],
): void {
  if (unit.unitType !== 'monster') return
  if ((slots[0] ?? 0) === 0) return
  // Read dedicated pMonsterData+0x16 rank booleans (never unit.flags bits 0x02/0x04 which
  // overlap pUnit+0xC4 UNITFLAG_SELECTABLE=0x02 and UNITFLAG_ATTACKABLE=0x04).
  const isUnique = unit.isUnique === true
  const isChampion = unit.isChampion === true
  const isSuperUnique = unit.isSuperUnique === true

  const stepSeedByte = (): number => advanceD2SeedWords(unit.seed) & 0xff

  const runCallback = (uMod: number): void => {
    switch (uMod) {
      // 0x6fad0620: monster unique / champion / superunique name synthesis
      case 1:
      case 12:
      case 16:
      case 36:
      case 37:
      case 38:
      case 39: {
        if (!isUnique) return
        const tblLang: 'ENG' | 'CHI' = world.lang === 'ENG' ? 'ENG' : 'CHI'
        const formatTemplate = (tpl: string, args: readonly string[]): string =>
          tpl.replace(/%([0-2])/g, (_, d) => args[Number(d)] ?? '')
        const monRow =
          unit.classId >= 0 && unit.classId < MONSTATS_113C_ROWS.length
            ? MONSTATS_113C_ROWS[unit.classId]
            : undefined
        if (isSuperUnique) {
          const suIdx = unit.superUniqueId ?? -1
          const su =
            suIdx >= 0 && suIdx < SUPERUNIQUES_113C_ROWS.length
              ? SUPERUNIQUES_113C_ROWS[suIdx]
              : undefined
          if (su?.name) {
            unit.name = resolveTblKey(su.name, tblLang) ?? su.name
          } else {
            // 0x6FAD069F: SuperUnique wNameStr == 0 fallback 0x1506 ("an evil force")
            unit.name = resolveTblKey('dummy', tblLang) ?? (tblLang === 'CHI' ? '邪恶力量' : 'an evil force')
          }
          return
        }
        if (isChampion) {
          // 0x6fad075e..0x6fad07a0: loop checks ebx=0..3 ({16,36,37,38}); unmatched exits at ebx=4 (uMod 39 = Berserker, 0x2b4f).
          const entry = CHAMPION_TITLE_BY_UMOD_0x6FB86D64[uMod] ?? CHAMPION_TITLE_BY_UMOD_0x6FB86D64[39]!
          const prefix = resolveTblKey(entry.key, tblLang) ?? entry.fallback
          const baseName = monRow ? (resolveTblKey(monRow.nameStr, tblLang) ?? monRow.nameStr) : ''
          const champTpl = resolveTblKey('ChampFormatX', tblLang) ?? '%0 %1'
          unit.name = baseName
            ? (champTpl.includes('%0') && champTpl.includes('%1')
                ? formatTemplate(champTpl, [prefix, baseName])
                : `${prefix} ${baseName}`)
            : prefix
          return
        }
        // Non-champion unique: D2Common.#10614(unit.seed, nameSeed) at 0x6fad071b
        const seed16 = (unit.nameSeed ?? 0) & 0xffff
        unit.seed.lo = seed16 >>> 0
        unit.seed.hi = 666
        if (uMod === 12) {
          unit.name = resolveTblKey('Bloodraven', tblLang) ?? 'Blood Raven'
          return
        }
        if (FIXED_UNIQUE_BOSS_HCIDX_SET.has(unit.classId)) {
          if (monRow?.nameStr) {
            unit.name = resolveTblKey(monRow.nameStr, tblLang) ?? monRow.nameStr
          }
          return
        }
        const keys = rollUniqueMonsterNameKeys(seed16)
        if (keys.length > 0) {
          const parts = keys.map((k) => resolveTblKey(k, tblLang) ?? k).filter((s) => s.length > 0)
          if (parts.length >= 3) {
            const tpl2 = resolveTblKey('Monster2Format', tblLang) ?? '%0 %1 %2'
            unit.name = tpl2.includes('%0') ? formatTemplate(tpl2, parts) : `${parts[0]} ${parts[1]} ${parts[2]}`
          } else if (parts.length === 2) {
            const tpl1 = resolveTblKey('Monster1Format', tblLang) ?? '%0 %1'
            unit.name = tpl1.includes('%0') ? formatTemplate(tpl1, parts) : `${parts[0]} ${parts[1]}`
          } else if (parts.length === 1) {
            unit.name = parts[0]!
          }
        }
        return
      }
      // 0x6fad0510: recreate unit light (radius 7; champions draw B, G, R via 3 LCG steps, others MonStats2 RGB)
      case 3: {
        if (!isUnique) return
        // 0x6fad0520..0x6fad052c: free and clear prior light ([edi+0x64] = 0) before recreating.
        unit.monsterLight = undefined
        if (isChampion) {
          const b = stepSeedByte()
          const g = stepSeedByte()
          const r = stepSeedByte()
          unit.monsterLight = { radius: 7, r, g, b }
        } else if (
          Number.isInteger(unit.classId) &&
          unit.classId >= 0 &&
          unit.classId < MONSTATS_113C_ROWS.length
        ) {
          try {
            const [, r, g, b] = monsterLight113c(unit.classId)
            unit.monsterLight = { radius: 7, r, g, b }
          } catch {
            // 0x6fad05b8..0x6fad05ba: null MonStats2 row -> skip light creation without throwing.
          }
        }
        return
      }
      // 0x6facf9b0: client-side resistance & Stone Skin defense updates (exact 2-immunity cap)
      case 8:
      case 9:
      case 17:
      case 18:
      case 23:
      case 25:
      case 27:
      case 28: {
        if (!isUnique) return
        // 0x6facf9c6..0x6facf9dd: Stone Skin (28) doubles stat 31 (armorclass) before the immunity check.
        if (uMod === 28) {
          const curAc = unit.stats.getBase(31) | 0
          unit.stats.set(31, (curAc << 1) | 0, 0)
        }
        let fire = unit.stats.getBase(39) | 0 // 0x27
        let light = unit.stats.getBase(41) | 0 // 0x29
        let cold = unit.stats.getBase(43) | 0 // 0x2B
        const poison = unit.stats.getBase(45) | 0 // 0x2D
        const phys = unit.stats.getBase(36) | 0 // 0x24
        const magic = unit.stats.getBase(37) | 0 // 0x25
        let immunities =
          (fire >= 100 ? 1 : 0) +
          (light >= 100 ? 1 : 0) +
          (cold >= 100 ? 1 : 0) +
          (poison >= 100 ? 1 : 0) +
          (phys >= 100 ? 1 : 0) +
          (magic >= 100 ? 1 : 0)
        if (immunities >= 2) return
        if (uMod === 8) {
          if (cold < 100) {
            cold = (cold + 40) | 0
            unit.stats.set(43, cold, 0)
            if (cold >= 100) immunities++
          }
          if (immunities < 2 && fire < 100) {
            fire = (fire + 40) | 0
            unit.stats.set(39, fire, 0)
            if (fire >= 100) immunities++
          }
          if (immunities < 2 && light < 100) {
            light = (light + 40) | 0
            unit.stats.set(41, light, 0)
          }
        } else if (uMod === 9) {
          unit.stats.set(39, (fire + 75) | 0, 0)
        } else if (uMod === 18) {
          unit.stats.set(43, (cold + 75) | 0, 0)
        } else if (uMod === 17) {
          unit.stats.set(41, (light + 75) | 0, 0)
        } else if (uMod === 23) {
          unit.stats.set(45, (poison + 75) | 0, 0)
        } else if (uMod === 25) {
          unit.stats.set(37, (magic + 20) | 0, 0)
        } else if (uMod === 27) {
          if (cold < 75) {
            cold = (cold + 20) | 0
            unit.stats.set(43, cold, 0)
            if (cold >= 100) immunities++
          }
          if (immunities < 2 && fire < 75) {
            fire = (fire + 20) | 0
            unit.stats.set(39, fire, 0)
            if (fire >= 100) immunities++
          }
          if (immunities < 2 && light < 75) {
            light = (light + 20) | 0
            unit.stats.set(41, light, 0)
          }
        } else if (uMod === 28) {
          unit.stats.set(36, (phys + 50) | 0, 0)
        }
        return
      }
      // 0x6facfc80: zero pMonsterData+0x18 (runs regardless of isUnique)
      case 11:
        unit.monsterData18 = 0
        return
      // 0x6facfc40: D2Common.#10302(unit, 0xB8 MonTeleport, 1, 1) + #10630 + #10368(pSkill, 4)
      case 26: {
        if (!isUnique) return
        if (!unit.monsterSkills) {
          unit.monsterSkills = new Map()
        }
        unit.monsterSkills.set(0xb8, { level: 1, mode: 4 })
        const npcUnit = world.npcMotion.getUnit(unit.id)
        if (npcUnit) {
          npcUnit.monsterSkills = unit.monsterSkills
        }
        return
      }
      default:
        return
    }
  }

  for (const defMod of DEFAULT_MON_UMODS_0x6FB86D2C) {
    runCallback(defMod)
  }
  for (let i = 0; i < 9; i++) {
    const m = (slots[i] ?? 0) & 0xff
    if (m !== 0) runCallback(m)
  }

  if (
    typeof world.initMonsterPaletteIndex === 'function' &&
    Number.isInteger(unit.classId) &&
    unit.classId >= 0 &&
    unit.classId < MONSTATS_113C_ROWS.length
  ) {
    try {
      world.initMonsterPaletteIndex(unit)
    } catch {
      // Unknown MonStats/MonStats2 classId or missing palette table: never throw on live S2C ingest.
    }
  }
  unit.componentRefreshSeq++
  unit.modifierEffectsSeq++
  if (typeof world.invalidatePlayerLightCache === 'function') {
    world.invalidatePlayerLightCache()
  }
}

export function normalizeMonsterHpStatValue(v: number | undefined): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined
  return v > 4096 ? Math.floor(v / 256) : Math.floor(v)
}

function syncMercStat6FromLifePct(
  world: ClientWorldInternal,
  mercUnit: ClientUnit | undefined,
  pct: number,
  scale: 100 | 128,
): void {
  const merc = world._merc
  if (!merc) return
  const hasMercStat6 = merc.stats.has(6)
  const hasUnitStat6 = mercUnit ? mercUnit.stats.has(6) : false
  if (!hasMercStat6 && !hasUnitStat6) return
  if (pct <= 0) {
    merc.stats.delete(6)
    mercUnit?.stats.delete(6)
    return
  }
  const rawHp = normalizeMonsterHpStatValue(merc.stats.get(6) ?? mercUnit?.stats.get(6))
  const rawMaxHp =
    normalizeMonsterHpStatValue(merc.stats.get(7) ?? mercUnit?.stats.get(7)) ??
    computeEffectiveMercenaryStats(world)?.maxHp
  if (
    rawHp !== undefined &&
    rawMaxHp !== undefined &&
    rawMaxHp > 0 &&
    Math.min(scale, Math.max(1, Math.round((rawHp * scale) / rawMaxHp))) === Math.round(pct)
  ) {
    return
  }
  merc.stats.delete(6)
  mercUnit?.stats.delete(6)
}

/**
 * 1.13c `D2Client.dll` (`0x6FB5C560` / `0x6FB5CE00` / `0x6FB22530` -> `D2Common #10819`):
 * Synchronizes active monster states (`STATE_FREEZE = 1`, `STATE_COLD = 11`, `STATE_HOLYWINDCOLD = 44`,
 * `STATE_DECREPIFY = 60`, ...) and state-list speed stats (`stat 67` `velocitypercent`, `stat 68`
 * `attackrate`, `stat 69` `other_animrate`, `stat 93/96/99/102/105`) onto `NpcMotionUnit` and
 * recalculates `wAnimSpeed` and `dwVelocity` via `#10819`.
 */
export function syncMonsterNpcMotionState113c(world: ClientWorldInternal, unit: ClientUnit): void {
  if (unit.unitType !== 'monster') return
  const npcUnit = world.npcMotion.getUnit(unit.id)
  if (!npcUnit) return
  npcUnit.states.clear()
  for (const st of unit.states.values()) {
    npcUnit.states.add(st)
  }
  const base67 = unit.stats.has(67) ? unit.stats.getBase(67) : (unit.velocityPercent ?? 75) + npcUnit.assignDelta67
  const base68 = unit.stats.has(68) ? unit.stats.getBase(68) : 100 + npcUnit.assignDelta68
  const base69 = unit.stats.has(69) ? unit.stats.getBase(69) : 100 + npcUnit.assignDelta69
  let delta67 = unit.stats.get(67) - unit.stats.getBase(67)
  let delta68 = unit.stats.get(68) - unit.stats.getBase(68)
  let delta69 = unit.stats.get(69) - unit.stats.getBase(69)
  if (unit.states.has(11) && unit.stats.getStateStats(11) === undefined) {
    delta67 -= 50
    delta68 -= 50
    delta69 -= 50
  }
  if (unit.states.has(44) && unit.stats.getStateStats(44) === undefined) {
    delta67 -= 35
    delta68 -= 35
    delta69 -= 35
  }
  if (unit.states.has(60) && unit.stats.getStateStats(60) === undefined) {
    delta67 -= 50
    delta68 -= 50
    delta69 -= 50
  }
  npcUnit.stat67 = base67 + delta67
  npcUnit.stat68 = base68 + delta68
  npcUnit.stat69 = base69 + delta69
  npcUnit.stat93 = unit.stats.get(93) + npcUnit.assignDelta93
  npcUnit.stat96 = unit.stats.get(96) + npcUnit.assignDelta96
  npcUnit.stat99 = unit.stats.get(99) + npcUnit.assignDelta99
  npcUnit.stat102 = unit.stats.get(102) + npcUnit.assignDelta102
  npcUnit.stat105 = unit.stats.get(105) + npcUnit.assignDelta105
  world.npcMotion.updateAnimRateAndVelocity10819(npcUnit)
  if (npcUnit.wAnimSpeed > 0) {
    unit.animStepSpeed256 = npcUnit.wAnimSpeed
  }
}
