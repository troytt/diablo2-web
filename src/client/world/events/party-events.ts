/**
 * `Party` roster, relation, and hostility event handler.
 */

import {
  DEAD_MERC_NAME_ID_NONE,
  sortRosterMap0x6FB4DA70,
  type ClientWorldInternal,
  type PartyMemberState,
  type RosterPetState,
} from '../world-skill-state-tables.ts'
import type { PartyEventInput } from './event-types.ts'
import {
  findRosterEntry0x6FB4D630,
  getDirectedRelationFlags0x6FAFFD90,
} from './shared-unit-helpers.ts'

/**
 * 1.13c `D2Client.dll 0x6fad1b90 -> 0x6fb4dc60`: returns true when `ownerId` is hostile to `selfId`
 * (null `gpPlayer` at `0x6fad1bb7..0x6fad1bef` -> hostile; own pet -> friendly;
 * same non-0xFFFF party -> friendly; otherwise checks directed bit `0x08` on `selfId -> ownerId`).
 */
function isOwnerHostileToSelf0x6FB4DC60(
  world: ClientWorldInternal,
  selfId: number,
  ownerId: number,
): boolean {
  if (selfId === 0) return true
  if (ownerId === selfId) return false
  const selfRoster = findRosterEntry0x6FB4D630(world, selfId)
  const ownerRoster = findRosterEntry0x6FB4D630(world, ownerId)
  if (!selfRoster || !ownerRoster) return true
  if (
    selfRoster.partyId !== undefined &&
    selfRoster.partyId !== 0xffff &&
    selfRoster.partyId === ownerRoster.partyId
  ) {
    return false
  }
  return (getDirectedRelationFlags0x6FAFFD90(world, selfRoster.unitId, ownerRoster.unitId) & 0x08) !== 0
}

/**
 * 1.13c `D2Client.dll 0x6fb4da70` (`Roster_SortList`): resorts `world._party` Map order and bumps `_rosterSortSeq`.
 */
function sortRoster0x6FB4DA70(world: ClientWorldInternal): void {
  if (typeof world.sortRoster0x6FB4DA70 === 'function') {
    world.sortRoster0x6FB4DA70()
    return
  }
  const hasSelf = world.selfId !== 0 || world._controlledUnit !== null
  const effectiveSelfId = hasSelf ? (world.selfId >>> 0) : 0xffffffff
  const localPartyId = hasSelf ? ((findRosterEntry0x6FB4D630(world, effectiveSelfId)?.partyId ?? 0xffff) & 0xffff) : 0xffff
  sortRosterMap0x6FB4DA70(world._party, effectiveSelfId, localPartyId, world.arenaFlags ?? 0)
  world._rosterSortSeq++
}

/**
 * 1.13c `D2Client.dll 0x6fad1cc0` (called by `S2C 0x75 -> 0x6fb4e3b4`): unconditionally refreshes
 * base (`gfx+0x34`, `0x6fad1d17`) and active (`gfx+0x38`, `0x6fad1d21`) palette indices and draw flags
 * for all roster pets with `petType === 4` (`PetType.txt` row 4 = `skeleton`).
 */
function refreshPetType4Hostility0x6FAD1CC0(world: ClientWorldInternal): void {
  for (const pet of world._pets.values() as Iterable<RosterPetState>) {
    if (pet.petType !== 4) continue
    const unit = world.getUnit('monster', pet.unitId)
    if (!unit) continue
    const hostile = isOwnerHostileToSelf0x6FB4DC60(world, world.selfId, pet.ownerId)
    const drawFriendly = hostile ? 0 : 1
    unit.basePaletteIndex = drawFriendly
    unit.paletteIndex = drawFriendly
    unit.petBaseDrawFriendly = drawFriendly
    unit.petDrawFriendly = drawFriendly
    unit.petHostile = hostile
  }
  world._petHostilityRefreshSeq++
}

/**
 * 1.13c `D2Client.dll 0x6fad1b10` (`RosterPets_IsPetHostileToLocal`):
 * Resolves `unitId` in `world._pets` (`g_pPetList`, `0x6FBCC4D4`) to `ownerId` (`0xFFFFFFFF` if absent).
 * Returns `true` (hostile) when `ownerId === 0xFFFFFFFF`; otherwise checks directed `owner -> local`
 * hostility bit `0x08` via `0x6faffd90(ownerId, localId, 0x08)`.
 */
export function isPetHostileToLocal0x6FAD1B10(world: ClientWorldInternal, unitId: number): boolean {
  if (typeof world.isPetHostileToLocal0x6FAD1B10 === 'function') {
    return world.isPetHostileToLocal0x6FAD1B10(unitId)
  }
  const pet = (world._pets as Map<number, RosterPetState>).get(unitId >>> 0)
  const ownerId = pet !== undefined ? (pet.ownerId >>> 0) : 0xffffffff
  if (ownerId === 0xffffffff || ownerId === 0) {
    return true
  }
  const selfId = world.selfId >>> 0
  if (selfId !== 0 && ownerId === selfId) {
    return false
  }
  return (getDirectedRelationFlags0x6FAFFD90(world, ownerId, selfId) & 0x08) !== 0
}

/**
 * 1.13c `D2Client.dll 0x6fad1bf0` (called by `S2C 0x8C` when `otherId === gpPlayer->dwUnitId`):
 * refreshes friendly/hostile draw flags and palette indices (`gfx+0x34/+0x38`) for `ownerId`'s
 * necroskeleton (363) / necromage (364) pets using `0x6fad1b10` (`0x6faffd90(ownerId, selfId, 0x08)`).
 */
function refreshOwnerSkeletonHostility0x6FAD1BF0(world: ClientWorldInternal, ownerId: number): void {
  const owner = ownerId >>> 0
  for (const pet of world._pets.values() as Iterable<RosterPetState>) {
    if ((pet.ownerId >>> 0) !== owner) continue
    if (pet.classId !== 363 && pet.classId !== 364) continue
    const unit = world.getUnit('monster', pet.unitId)
    if (!unit) continue
    const hostile = isPetHostileToLocal0x6FAD1B10(world, pet.unitId)
    const drawFriendly = hostile ? 0 : 1
    // 0x6fad1c4d..0x6fad1c7c -> 0x6fb55920: update active palette/flag only when matching prior base, then update base.
    const oldBase = unit.basePaletteIndex
    const oldActive = unit.paletteIndex
    const activeMatchesBase =
      oldBase !== undefined
        ? oldActive === oldBase
        : unit.petBaseDrawFriendly === undefined || unit.petDrawFriendly === unit.petBaseDrawFriendly
    if (oldBase === undefined || oldActive === oldBase) {
      unit.paletteIndex = drawFriendly
    }
    unit.basePaletteIndex = drawFriendly
    if (activeMatchesBase) {
      unit.petDrawFriendly = drawFriendly
    }
    unit.petBaseDrawFriendly = drawFriendly
    unit.petHostile = hostile
  }
  world._petHostilityRefreshSeq++
}

export function handleParty(world: ClientWorldInternal, ev: PartyEventInput): void {
  // S2C 0x66: the 1.13c client handler (D2Client.dll 0x6fb5c040) is a bare `ret`; the packet changes nothing.
  if (ev.source === 0x66) {
    return
  }
  const rawUnitId = ev.unitId ?? ev.playerId ?? ev.subjectId
  const rawOtherId = ev.otherId ?? ev.objectId
  const rawRel = ev.relation ?? ev.state ?? ev.relations

  // S2C 0x75 PlayerPartyInfo (D2Client.dll 0x6fb5d870 -> 0x6fb4e380):
  // Update existing non-corpse roster entry's partyId (only 0xFFFF = unpartied; 0 is valid),
  // charLevel, and partyFlags (unconditional DWORD[roster+0x30]), then refresh petType==4 hostility
  // (0x6fad1cc0) and roster sort/UI (0x6fb4da70 / 0x6fb272e0).
  if (ev.source === 0x75) {
    const targetId = (rawUnitId ?? 0) >>> 0
    const member = findRosterEntry0x6FB4D630(world, targetId)
    // 0x6fb4e389..0x6fb4e399: ignore missing roster entries AND corpse GUIDs in roster+0x38.
    if (!member || member.corpseIds?.includes(targetId) || world._corpses.has(targetId)) {
      return
    }
    const partyId = (ev.partyId ?? 0xffff) & 0xffff
    const charLevel = (ev.charLevel ?? 0) & 0xffff
    const partyFlags = (ev.partyFlags ?? rawRel ?? 0) & 0xffff
    world._party.set(member.unitId, {
      ...member,
      partyId,
      charLevel,
      partyState: partyFlags,
      relation: partyFlags,
    })
    refreshPetType4Hostility0x6FAD1CC0(world)
    sortRoster0x6FB4DA70(world)
    return
  }

  // S2C 0x7F PartyMemberState for pets / hirelings (isPlayer === 0, D2Client.dll 0x6fad1950):
  // Requires pet membership in g_pPetList (`_pets`), saves u16 areaId (+0x10) and u16 life (+0x1C),
  // and ONLY when `pet.petType === 7` (hireling) recalculates world monster stat 6 as
  // `trunc(maxLife * life / 100)` via D2Common.#10913 / #10887.
  if (ev.kind === 'memberState' && (ev.isPlayer === false || ev.relation === 0)) {
    const targetId = (rawUnitId ?? 0) >>> 0
    const pet = rawUnitId !== undefined ? world._pets.get(targetId) : undefined
    if (!pet) {
      return
    }
    if (ev.areaId !== undefined) {
      pet.areaId = ev.areaId & 0xffff
    }
    const pct100 = ev.lifePct !== undefined ? ev.lifePct & 0xffff : undefined
    if (pct100 !== undefined) {
      pet.lifePct = pct100
      pet.lifePctScale = 100
      pet.isDead = pct100 <= 0
    }
    if (pet.petType === 7) {
      const isOwnMerc = Boolean(
        world._merc &&
          world._merc.mercId === targetId &&
          world.selfId !== 0 &&
          pet.ownerId === world.selfId,
      )
      if (isOwnMerc) {
        if (ev.areaId !== undefined) {
          world._merc!.areaId = ev.areaId & 0xffff
        }
        if (pct100 !== undefined) {
          world._merc!.lifePct = pct100
          world._merc!.lifePctScale = 100
          world._merc!.isDead = pct100 <= 0 || world._deadMercNameId !== DEAD_MERC_NAME_ID_NONE
        }
      }
      const unit = world.getUnit('monster', targetId)
      if (unit && pct100 !== undefined) {
        // 0x6fad19c8..0x6fad19e7: D2Common.#10913(unit, 0) -> imul life -> signed /100 -> #10887(unit, 6, val, 0).
        const maxLife = unit.stats.has(7)
          ? unit.stats.get(7) | 0
          : isOwnMerc && world._merc!.stats.has(7)
            ? world._merc!.stats.get(7)! | 0
            : 0
        const newHp = Math.trunc(Math.imul(maxLife, pct100 | 0) / 100) | 0
        unit.stats.set(6, newHp, 0)
        if (isOwnMerc) {
          world._merc!.stats.set(6, newHp)
        }
        unit.lifePct =
          pct100 <= 0 ? 0 : Math.min(128, Math.max(1, Math.round((pct100 * 128) / 100)))
      }
    }
    return
  }

  // S2C 0x7F PartyMemberState for players (isPlayer !== 0, D2Client.dll 0x6fb5d836..0x6fb5d854):
  // Returns if roster entry is absent; writes ONLY lifePct (+0x14) and areaId (+0x24) verbatim,
  // then resorts roster (0x6fb5d84d -> 0x6fb4da70) and refreshes party UI (0x6fb272e0).
  if (ev.source === 0x7f) {
    const member = findRosterEntry0x6FB4D630(world, (rawUnitId ?? 0) >>> 0)
    if (!member) {
      return
    }
    const lifePct = ev.lifePct !== undefined ? ev.lifePct & 0xffff : member.lifePct
    const areaId = ev.areaId !== undefined ? ev.areaId & 0xffff : member.areaId
    world._party.set(member.unitId, {
      ...member,
      ...(lifePct !== undefined ? { lifePct } : {}),
      ...(areaId !== undefined ? { areaId, levelId: areaId } : {}),
    })
    sortRoster0x6FB4DA70(world)
    return
  }

  // S2C 0x8B PlayerPartyRelation (D2Client.dll 0x6fb5d800):
  // Returns if roster entry is absent; unconditionally writes full u8@5 into DWORD[roster+0x30]
  // (partyState) with no range clamp and NEVER touches relation bitmask / lootPermit / hostile / squelched.
  if (ev.source === 0x8b) {
    const member = findRosterEntry0x6FB4D630(world, (rawUnitId ?? 0) >>> 0)
    if (!member) {
      return
    }
    const stateByte = (rawRel ?? 0) & 0xff
    world._party.set(member.unitId, {
      ...member,
      partyState: stateByte,
      relation: stateByte,
    })
    return
  }

  // S2C 0x8C RelationshipUpdate (D2Client.dll 0x6fb5d7b0 -> 0x6faffe20 / 0x6faffd10 / 0x6fad1bf0):
  // Maintains directed relation table `unitId -> otherId -> u16 flags` (ignoring unitId == otherId)
  // on existing roster entries only. Verified bitmask (0x6faffd90 xrefs):
  //   0x01 = allow corpse loot (0x6fb4dc43), 0x04 = chat squelch (0x6fb2d1b6), 0x08 = hostile (0x6fb4e570).
  if (ev.source === 0x8c) {
    const srcRaw = (rawUnitId ?? 0) >>> 0
    const otherId = (rawOtherId ?? 0) >>> 0
    const flags16 = (rawRel ?? 0) & 0xffff
    const srcMember = findRosterEntry0x6FB4D630(world, srcRaw)
    if (!srcMember) {
      return
    }
    if (srcRaw !== otherId && srcMember.unitId !== otherId) {
      let outgoing = world._playerRelations.get(srcMember.unitId)
      if (!outgoing) {
        outgoing = new Map<number, number>()
        world._playerRelations.set(srcMember.unitId, outgoing)
      }
      outgoing.set(otherId, flags16)
      // Mirror only local player's outgoing flags (self -> otherId) onto otherId's PartyMemberState;
      // incoming (A -> self) and third-party (A -> B) edges stay isolated in `_playerRelations`.
      if (world.selfId !== 0 && srcMember.unitId === world.selfId) {
        const lootPermit = (flags16 & 0x01) !== 0
        const muted = (flags16 & 0x02) !== 0
        const squelched = (flags16 & 0x04) !== 0
        const hostile = (flags16 & 0x08) !== 0
        const dstMember = world._party.get(otherId)
        if (squelched) {
          world._squelchedPlayerIds.add(otherId)
          if (dstMember?.charName) {
            world._squelchedPlayerNames.add(dstMember.charName.toLowerCase())
          }
        } else {
          world._squelchedPlayerIds.delete(otherId)
          if (dstMember?.charName) {
            world._squelchedPlayerNames.delete(dstMember.charName.toLowerCase())
          }
        }
        if (flags16 === 0) {
          world._ignoredPlayerIds.delete(otherId)
          if (dstMember?.charName) {
            world._ignoredPlayerNames.delete(dstMember.charName.toLowerCase())
          }
        }
        if (dstMember) {
          world._party.set(otherId, {
            ...dstMember,
            relation: flags16,
            lootPermit,
            muted,
            squelched,
            ...(flags16 === 0 ? { ignored: false } : {}),
            hostile,
          })
        }
      }
    }
    // 0x6fb5d7df..0x6fb5d7f5: when otherId == gpPlayer->dwUnitId, refresh owner's skeletons (363/364).
    if (world.selfId !== 0 && otherId === world.selfId) {
      refreshOwnerSkeletonHostility0x6FAD1BF0(world, srcRaw)
    }
    return
  }

  // S2C 0x5B PlayerInGame (D2Client.dll 0x6fb5d8f0 -> 0x6fb4e3d0 -> 0x6fb4d310 / 0x6fb4d3b0):
  // 1. Rejects 0xFFFFFFFF (`0x6fb4e3d6: cmp ebx, 0xffffffff`).
  // 2. Searches active roster `[0x6fbcbc14]` by `unitId == id || strcmp(name, charName) == 0` (`0x6fb4d3b0`)
  //    and reuses entry in-place (re-keying if unitId changed for the same charName).
  // 3. Otherwise recycles from detached roster list `[0x6fbcbc18]` (populated by 0x8E before 0x5B).
  // 4. Writes roster+0x20 (level), +0x22 (partyId; ONLY 0xFFFF is NO_PARTY, 0 is valid), +0x30 (relation),
  //    +0x44 (rosterWord44), +0x46 (nameSuffix / displayName "%s {%s}"), +0x4A (nameSuffix2), and sorts roster.
  if (ev.source === 0x5b) {
    const joinId = (rawUnitId ?? 0) >>> 0
    if (joinId === 0xffffffff) {
      return
    }
    let existing: PartyMemberState | undefined = world._party.get(joinId)
    let matchedOldId: number | undefined
    if (!existing && ev.charName) {
      for (const [entryId, entry] of world._party.entries()) {
        if (entry.charName === ev.charName) {
          existing = entry
          matchedOldId = entryId
          break
        }
      }
    }
    if (matchedOldId !== undefined && matchedOldId !== joinId) {
      world._party.delete(matchedOldId)
      // D2Client.dll 0x6fb4d3b0 -> 0x6fb4d310 updates node->dwUnitId in-place, preserving roster+0x34 (relations)
      // and roster+0x38 (corpses) on the reused node.
      for (const [corpseId, ownerId] of [...world._corpses.entries()]) {
        if (ownerId === matchedOldId) {
          world._corpses.set(corpseId, joinId)
        }
      }
      const oldOutgoing = world._playerRelations.get(matchedOldId)
      if (oldOutgoing) {
        world._playerRelations.delete(matchedOldId)
        const dstOutgoing = world._playerRelations.get(joinId) ?? new Map<number, number>()
        for (const [targetId, flags] of oldOutgoing.entries()) {
          if (targetId !== joinId && !dstOutgoing.has(targetId)) {
            dstOutgoing.set(targetId, flags)
          }
        }
        if (dstOutgoing.size > 0) {
          world._playerRelations.set(joinId, dstOutgoing)
        }
      }
      for (const [srcId, edges] of world._playerRelations.entries()) {
        const oldFlags = edges.get(matchedOldId)
        if (oldFlags !== undefined) {
          edges.delete(matchedOldId)
          if (srcId !== joinId && !edges.has(joinId)) {
            edges.set(joinId, oldFlags)
          }
        }
      }
      if (world._squelchedPlayerIds.delete(matchedOldId)) {
        world._squelchedPlayerIds.add(joinId)
      }
      if (world._ignoredPlayerIds.delete(matchedOldId)) {
        world._ignoredPlayerIds.add(joinId)
      }
    }
    if (!existing) {
      const detached = world._detachedParty.get(joinId)
      if (detached) {
        existing = detached
        world._detachedParty.delete(joinId)
      } else if (ev.charName) {
        for (const [detId, detEntry] of world._detachedParty.entries()) {
          if (detEntry.charName === ev.charName) {
            existing = detEntry
            world._detachedParty.delete(detId)
            break
          }
        }
      }
    }
    const selfOutgoingFlags =
      world.selfId !== 0 ? getDirectedRelationFlags0x6FAFFD90(world, world.selfId, joinId) : 0
    const prev: PartyMemberState = existing
      ? { ...existing, unitId: joinId }
      : {
          unitId: joinId,
          partyState: 0,
          hostile: (selfOutgoingFlags & 0x08) !== 0,
          lootPermit: (selfOutgoingFlags & 0x01) !== 0,
        }
    const partyId = (ev.partyId ?? prev.partyId ?? 0xffff) & 0xffff
    const rel16 = (rawRel ?? 0) & 0xffff
    // D2Client.dll 0x6FB4D356 (`mov DWORD PTR [eax+0x30], ecx`): store wire relation (`rel16`) verbatim
    // into `partyState` (`[roster+0x30]`), matching S2C 0x75 and 0x8B. Never synthesize `1` from `partyId !== 0xFFFF`.
    const partyState = rawRel !== undefined ? rel16 : (prev.partyState ?? 0)
    const resolvedCharName = ev.charName ?? prev.charName
    const resolvedNameSuffix = ev.nameSuffix !== undefined ? ev.nameSuffix : prev.nameSuffix
    // D2Client.dll 0x6FB4D37C..0x6FB4D3A8: `*szClanTag ? sprintf('%s {%s}', name, clanTag) : strcpy(name)`.
    const resolvedDisplayName =
      ev.displayName !== undefined
        ? ev.displayName
        : resolvedCharName !== undefined
          ? resolvedNameSuffix
            ? `${resolvedCharName} {${resolvedNameSuffix}}`
            : resolvedCharName
          : prev.displayName
    const squelched =
      Boolean(prev.squelched) ||
      world._squelchedPlayerIds.has(joinId) ||
      (resolvedCharName ? world._squelchedPlayerNames.has(resolvedCharName.toLowerCase()) : false)
    const ignored =
      Boolean(prev.ignored) ||
      world._ignoredPlayerIds.has(joinId) ||
      (resolvedCharName ? world._ignoredPlayerNames.has(resolvedCharName.toLowerCase()) : false)
    world._party.set(joinId, {
      ...prev,
      unitId: joinId,
      ...(resolvedCharName !== undefined ? { charName: resolvedCharName } : {}),
      ...(ev.charClass !== undefined ? { charClass: ev.charClass } : {}),
      ...(ev.charLevel !== undefined ? { charLevel: ev.charLevel } : {}),
      partyId,
      ...(rawRel !== undefined ? { relation: rel16 } : {}),
      ...(resolvedDisplayName !== undefined ? { displayName: resolvedDisplayName } : {}),
      ...(resolvedNameSuffix !== undefined ? { nameSuffix: resolvedNameSuffix } : {}),
      ...(ev.nameSuffix2 !== undefined ? { nameSuffix2: ev.nameSuffix2 } : {}),
      ...(ev.rosterWord44 !== undefined ? { rosterWord44: ev.rosterWord44 } : {}),
      partyState,
      hostile: prev.hostile ?? (selfOutgoingFlags & 0x08) !== 0,
      lootPermit: prev.lootPermit ?? (selfOutgoingFlags & 0x01) !== 0,
      muted: prev.muted ?? (selfOutgoingFlags & 0x02) !== 0,
      squelched: Boolean(squelched),
      ignored: Boolean(ignored),
    })
    sortRoster0x6FB4DA70(world)
    return
  }

  // Helper for S2C 0x5C PlayerLeftGame (`D2Client.dll 0x6fb5d8e0 -> 0x6fb4e280`) and legacy untagged leave events:
  // Rejects only 0xFFFFFFFF (`0x6fb4e282`), removes roster + detached entries, frees roster+0x34 relations and
  // roster+0x38 corpses, and unconditionally resorts roster (`0x6fb4e2c6 / 0x6fb4e36b -> 0x6fb4da70`).
  const removePlayerFromRoster0x6FB4E280 = (rawLeaveId: number): void => {
    const leaveId = rawLeaveId >>> 0
    if (leaveId === 0xffffffff) {
      return
    }
    const departing = world._party.get(leaveId)
    world._party.delete(leaveId)
    world._detachedParty.delete(leaveId)
    // D2Client.dll 0x6fb4e2f0..0x6fb4e324: free roster+0x34 relation list.
    world._playerRelations.delete(leaveId)
    for (const edges of world._playerRelations.values()) {
      edges.delete(leaveId)
    }
    // D2Client.dll 0x6fb4e327..0x6fb4e34e: free roster+0x38 corpse list for departing player.
    for (const [corpseId, ownerId] of [...world._corpses.entries()]) {
      if (ownerId === leaveId) {
        world._corpses.delete(corpseId)
      }
    }
    world._squelchedPlayerIds.delete(leaveId)
    if (departing?.charName) {
      world._squelchedPlayerNames.delete(departing.charName.toLowerCase())
    }
    // D2Client.dll 0x6fb4e2c6 / 0x6fb4e36b: resort roster (0x6fb4da70) even if absent.
    sortRoster0x6FB4DA70(world)
  }

  // Dedicated S2C 0x5C PlayerLeftGame branch (above `if (id !== 0)` and `id === this.selfId` guards).
  if (ev.source === 0x5c) {
    removePlayerFromRoster0x6FB4E280(rawUnitId ?? 0)
    return
  }

  // S2C 0x8D AssignPlayerToParty (D2Client.dll 0x6fb5d780):
  // Looks up existing roster entry via 0x6fb4d630; returns immediately on NULL (no phantom entry).
  // Writes ONLY WORD [roster+0x22] = partyId (0xFFFF = no-party; 0 is a valid party ID!),
  // NEVER overwrites [roster+0x30] (`partyState`), then resorts roster (0x6fb4da70) & refreshes UI.
  if (ev.source === 0x8d) {
    const targetId = (rawUnitId ?? 0) >>> 0
    const member = findRosterEntry0x6FB4D630(world, targetId)
    if (!member) {
      return
    }
    const partyId = (ev.partyId ?? 0xffff) & 0xffff
    world._party.set(member.unitId, {
      ...member,
      partyId,
    })
    sortRoster0x6FB4DA70(world)
    return
  }

  // S2C 0x90 PartyMemberMapPos (D2Client.dll 0x6fb5d220):
  // Looks up existing roster entry via 0x6fb4d630; returns immediately on NULL (0x6fb5d231 je) without
  // creating a phantom roster entry. Updates ONLY roster+0x28/+0x2C (x/y) and never forces partyState.
  if (ev.source === 0x90 || ev.kind === 'memberPos') {
    const targetId = (rawUnitId ?? 0) >>> 0
    const member = findRosterEntry0x6FB4D630(world, targetId)
    if (!member) {
      return
    }
    const rawX = ev.at?.x ?? ev.x
    const rawY = ev.at?.y ?? ev.y
    if (rawX !== undefined && rawY !== undefined) {
      const x = Number(rawX) | 0
      const y = Number(rawY) | 0
      world._party.set(member.unitId, {
        ...member,
        at: { x, y },
        x,
        y,
      })
    }
    return
  }

  // S2C 0x65 PlayerKillCount (D2Client.dll 0x6fb5d890): hoisted above `if (id !== 0)` so unitId === 0
  // and corpse GUIDs resolve via 0x6fb4d630. Stores sign-extended 16-bit kill count into roster+0x18
  // (0x6fb5d8a1..0x6fb5d8c3) and unconditionally calls 0x6fb4da70 (`Roster_SortList`, 0x6fb5d8b5/0x6fb5d8c6).
  if (ev.source === 0x65) {
    const member = findRosterEntry0x6FB4D630(world, (rawUnitId ?? 0) >>> 0)
    if (member && ev.killCount !== undefined) {
      const signedKills = (ev.killCount << 16) >> 16
      world._party.set(member.unitId, { ...member, killCount: signedKills })
      sortRoster0x6FB4DA70(world)
    }
    return
  }

  const id =
    world.selfId !== 0 && rawUnitId === world.selfId && rawOtherId !== undefined
      ? rawOtherId
      : (rawUnitId ?? rawOtherId ?? 0)
  if (id !== 0) {
    if (
      world.selfId !== 0 &&
      id === world.selfId &&
      !ev.charName &&
      !world._party.has(id) &&
      (ev.kind !== 'roster' || ev.partyId === undefined || ev.partyId === 0xffff)
    ) {
      return
    }
    // Legacy synthetic untagged leave event with partyId === 0xffff and no source/level/relation.
    // 0x5B PlayerInGame, 0x75 PlayerPartyInfo, and 0x8D AssignPlayerToParty also send partyId === 0xffff when unpartied and must NEVER delete the roster entry (#965).
    const isLegacyPlayerLeftGame =
      ev.kind === 'roster' &&
      ev.partyId === 0xffff &&
      !ev.charName &&
      ev.source === undefined &&
      ev.charLevel === undefined &&
      ev.relation === undefined
    if (isLegacyPlayerLeftGame) {
      removePlayerFromRoster0x6FB4E280(id)
      return
    }
    const prevEntry = world._party.get(id)
    const isNewEntry = prevEntry === undefined
    const selfOutgoingFlags =
      world.selfId !== 0 ? getDirectedRelationFlags0x6FAFFD90(world, world.selfId, id) : 0
    const prev: PartyMemberState = prevEntry ?? {
      unitId: id,
      partyState: 0,
      hostile: (selfOutgoingFlags & 0x08) !== 0,
      lootPermit: (selfOutgoingFlags & 0x01) !== 0,
    }

    let partyState = prev.partyState ?? 0
    // Preserve outgoing 0x8C hostility (self -> id bit 0x08) across subsequent 0x5B / 0x8D / 0x90 updates.
    const hostile = prev.hostile ?? (selfOutgoingFlags & 0x08) !== 0
    let lootPermit = prev.lootPermit ?? (selfOutgoingFlags & 0x01) !== 0
    let nextPartyId = ev.partyId ?? prev.partyId

    const explicitPartyState = (ev as { partyState?: number | string }).partyState
    if (typeof explicitPartyState === 'number') {
      partyState = explicitPartyState
    } else if (explicitPartyState === 'invited_me' || explicitPartyState === 'invited_by') {
      partyState = 2
    } else if (explicitPartyState === 'invited') {
      partyState = 4
    } else if (explicitPartyState === 'in_party' || explicitPartyState === 'partied') {
      partyState = 1
    } else if (explicitPartyState === 'none') {
      partyState = 0
    } else if (ev.kind === 'roster') {
      if (rawRel !== undefined) {
        const inPartyHi = (rawRel >>> 16) & 0xffff
        const relLo = rawRel & 0xffff
        if (inPartyHi >= 1 && inPartyHi <= 4) {
          partyState = inPartyHi
        } else if ((ev.partyId === undefined || ev.partyId === 0xffff) && relLo >= 1 && relLo <= 4) {
          partyState = relLo
        } else if (ev.partyId !== undefined) {
          partyState = ev.partyId !== 0xffff ? 1 : 0
        }
      } else if (ev.partyId !== undefined) {
        partyState = ev.partyId !== 0xffff ? 1 : 0
      } else if (isNewEntry && prev.partyId === undefined) {
        // Issue #909 R4.3: local/test roster entries without explicit partyId default to partied
        nextPartyId = 1
        partyState = 1
      }
    } else if (ev.kind === 'relation' && rawRel !== undefined) {
      if ((rawOtherId === undefined || ev.subKind === 'partyState') && rawRel <= 4) {
        partyState = rawRel
      }
      if ((rawRel & 0x04) !== 0 || (rawOtherId !== undefined && rawRel === 1)) {
        lootPermit = true
      } else if (rawOtherId !== undefined) {
        lootPermit = false
      }
    } else if (ev.kind === 'memberState' && partyState === 0) {
      // 0x7F (isPlayer !== false) is only sent for members in our party (#965); 0x90/memberPos returns above.
      partyState = 1
    }

    const playerUnit = world.getUnit('player', id)
    const fallbackName =
      id === world.selfId ? world._self.name || playerUnit?.name : playerUnit?.name
    const fallbackClass =
      id === world.selfId
        ? world._self.charClass
        : playerUnit && playerUnit.classId >= 0 && playerUnit.classId <= 6
          ? playerUnit.classId
          : undefined
    const statLevel = playerUnit?.stats.get(12)
    const fallbackLevel =
      id === world.selfId
        ? world._self.level > 0
          ? world._self.level
          : statLevel
        : statLevel !== undefined && statLevel > 0
          ? statLevel
          : undefined

    let nextAreaId = ev.areaId ?? ev.levelId ?? prev.areaId
    const nextAt =
      ev.at ??
      (ev.x !== undefined && ev.y !== undefined ? { x: Number(ev.x), y: Number(ev.y) } : prev.at)
    if (!nextAreaId || nextAreaId === 0) {
      const posX = nextAt?.x ?? playerUnit?.x ?? 0
      const posY = nextAt?.y ?? playerUnit?.y ?? 0
      if (posX > 0 || posY > 0) {
        const roomArea = world.resolveAreaFromRevealedRooms(posX, posY)
        if (roomArea > 0) {
          nextAreaId = roomArea
        }
      }
      if ((!nextAreaId || nextAreaId === 0) && playerUnit && world.areaId > 0) {
        nextAreaId = world.areaId
      }
    }

    const resolvedCharName = ev.charName ?? prev.charName ?? (fallbackName ? fallbackName : undefined)
    const resolvedCharClass = ev.charClass ?? prev.charClass ?? fallbackClass ?? undefined
    const resolvedCharLevel = ev.charLevel ?? prev.charLevel ?? fallbackLevel
    const squelched =
      Boolean(prev.squelched) ||
      world._squelchedPlayerIds.has(id) ||
      (resolvedCharName ? world._squelchedPlayerNames.has(resolvedCharName.toLowerCase()) : false)
    const ignored =
      Boolean(prev.ignored) ||
      world._ignoredPlayerIds.has(id) ||
      (resolvedCharName ? world._ignoredPlayerNames.has(resolvedCharName.toLowerCase()) : false)

    if (ev.lifePct !== undefined && playerUnit) {
      if (playerUnit.mode === 0 || playerUnit.mode === 17 || ev.lifePct <= 0) {
        playerUnit.lifePct = 0
      } else {
        playerUnit.lifePct = Math.min(128, Math.max(1, Math.round((ev.lifePct * 128) / 100)))
      }
    }
    world._party.set(id, {
      ...prev,
      ...(resolvedCharName !== undefined ? { charName: resolvedCharName } : {}),
      ...(resolvedCharClass !== undefined ? { charClass: resolvedCharClass } : {}),
      ...(resolvedCharLevel !== undefined ? { charLevel: resolvedCharLevel } : {}),
      ...(nextPartyId !== undefined ? { partyId: nextPartyId } : {}),
      ...(rawRel !== undefined && ev.kind !== 'memberState' ? { relation: rawRel } : {}),
      ...(ev.lifePct !== undefined ? { lifePct: ev.lifePct } : {}),
      ...(ev.displayName !== undefined ? { displayName: ev.displayName } : {}),
      ...(ev.nameSuffix !== undefined ? { nameSuffix: ev.nameSuffix } : {}),
      ...(ev.nameSuffix2 !== undefined ? { nameSuffix2: ev.nameSuffix2 } : {}),
      ...(ev.rosterWord44 !== undefined ? { rosterWord44: ev.rosterWord44 } : {}),
      ...(nextAreaId !== undefined ? { areaId: nextAreaId, levelId: nextAreaId } : {}),
      ...(nextAt !== undefined ? { at: nextAt, x: nextAt.x, y: nextAt.y } : {}),
      partyState,
      hostile,
      lootPermit,
      squelched: Boolean(squelched),
      ignored: Boolean(ignored),
    })
  }
}
