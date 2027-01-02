/**
 * Protocol-neutral `ServerEvent` discriminated union (PROJECT.md § Interface Contracts).
 */

import type {
  Hand,
  ItemContainer,
  ItemData,
  ItemStat,
  Pt,
  SkillLevel,
  UnitRef,
  UnitSnapshot,
  UnitType,
} from './ids.ts'

/**
 * The `int s[7]` a D2Client 1.13c NPC unit handler (S2C 0x67..0x6D) builds before calling
 * `0x6FADA750` → monster command function `0x6FAFDC70`, plus the server position it hands to the
 * drift check `0x6FADA1B0` first. `s[6]` is `null` where the original leaves that stack slot
 * uninitialised (0x6A / 0x6C).
 */
export interface NpcCommandArgs {
  readonly opcode: 0x67 | 0x68 | 0x69 | 0x6a | 0x6b | 0x6c | 0x6d
  /** Monster command 0..0x1D (cmd → mode table 0x6FB82E68); 0x6D always issues 7. */
  readonly cmd: number
  readonly s: readonly [number, number, number, number, number, number, number | null]
  /** `(x, y)` passed to 0x6FADA1B0 before the command (0x68 / 0x6B / 0x6C / 0x6D only). */
  readonly driftCheckAt?: Pt | null | undefined
}

export type NpcCommandPayload113c = NpcCommandArgs

/** One state of an S2C 0xAA AddUnitState packet (D2Client 0x6fb5db90, loop 0x6fb5dbd7-0x6fb5dd14). */
export interface StateSetEntry {
  readonly state: number
  /** The stats after the state's `hasStats` bit; absent when the bit is clear. */
  readonly stats?: readonly ItemStat[] | undefined
  /** The stats ended with the 0x1ff terminator (or there were none), so the set function ran (0x6fb5dcfa). */
  readonly complete: boolean
}

export type ServerEvent =
  | { readonly type: 'GameLoading' }
  | {
      /** S2C 0x02 GameLogonSuccess (1B, D2Client.dll 0x6fb5c4f0): triggers C2S 0x6B & increments counters; never sets loading. */
      readonly type: 'GameLogonSuccess'
    }
  | {
      /**
       * S2C 0xAF CompressionInfo (variable `pkt[1] === 0 ? 2 : pkt[1] + 1`, D2Net.dll 0x6fbf68db,
       * D2Client.dll 0x6fb5d450 -> 0x6fb5d46a): sets `[0x6fbcc39c] = 1` (D2GS connected); never sets loading.
       */
      readonly type: 'CompressionInfo'
      readonly compressionMode: number
      readonly payload?: Uint8Array | undefined
    }
  | { readonly type: 'UnloadAct' }
  | {
      readonly type: 'GameLogonAck'
      readonly playerUnitId: number
      readonly mapSeed: number
      readonly difficulty: 0 | 1 | 2
      readonly act?: number | undefined
      readonly areaId?: number | undefined
    }
  | {
      readonly type: 'PlayerAssign'
      readonly unitId: number
      readonly classId?: number | undefined
      readonly charClass?: number | undefined
      readonly charName?: string | undefined
      readonly name?: string | undefined
      readonly x: number
      readonly y: number
      readonly areaId?: number | undefined
    }
  | {
      readonly type: 'ProtocolSync'
      readonly opcode: number
      readonly byteLength: number
      /** Raw wire bytes preserved for lossless roundtrip of no-op opcodes (e.g. S2C 0x66 Ignore6). */
      readonly raw?: Uint8Array | undefined
      readonly entries?:
        | readonly {
            readonly unitType: UnitType
            readonly id: number
            readonly x: number
            readonly y: number
          }[]
        | undefined
      readonly monsterEnchant?:
        | {
            readonly monsterId: number
            readonly unitType: number
            readonly nameSeed: number
            readonly bossMods: readonly number[]
            readonly champion: boolean
            /** Unread byte @11 preserved when non-zero for lossless roundtrip (`D2Client 0x6fb5d560`). */
            readonly unusedByte11?: number | undefined
            /** Raw u16LE @12 preserved when outside `{0, 1}` for lossless roundtrip (`D2Client 0x6fb5d57c`). */
            readonly rawChampion?: number | undefined
          }
        | undefined
      /** S2C 0x93 PlayerSkillBonus (8B, D2Client.dll 0x6fb5d3d0 -> 0x6fb50c40): u32 playerId@1, signed delta@5 (b>0x80?b-0x100:b), u8 elemType@6 (0=all), u8 skillPageMode@7 (0..2=>page 1..3, 4=all). */
      readonly playerSkillUpdate?:
        | {
            readonly playerId: number
            readonly value: number
            readonly skillGroup: number
            readonly mode: number
          }
        | undefined
      /** S2C 0x62 / 0x92 target unit (raw wire type). */
      readonly unit?: { readonly rawUnitType: number; readonly id: number } | undefined
      /** S2C 0x5F dword @1 written to pPlayerData+0x2C (D2Common #10073 `SetPlayerPortalFlags`). */
      readonly portalFlags?: number | undefined
      /** Backward-compatible alias of `portalFlags` (`pPlayerData+0x2C`). */
      readonly playerData2C?: number | undefined
      /** S2C 0x98 (D2Client.dll 0x6fafc3c0): value written to the monster's pMonsterData+0x40. */
      readonly evilHut?: { readonly monsterId: number; readonly value: number } | undefined
      /**
       * S2C 0xA6 UpdateRunewordTable (varlen u16@2, D2Client.dll 0x6fb5bf20 -> D2Common.#10005 0x6fdc0ff0):
       * `[0xA6, u8 subType@1, u16LE packetLen@2, u16LE recordIndex@4, u8[0x120] recordBytes@6...]`.
       * When `subType === 0`, copies 0x120-byte `Runes.txt` record into runtime table slot `recordIndex`.
       */
      readonly runewordUpdate?:
        | {
            readonly subType: number
            readonly packetLen: number
            readonly recordIndex: number
            readonly recordBytes: Uint8Array
            /** Preserved raw frame when `pkt.byteLength < 6` for lossless roundtrip without throwing. */
            readonly shortRaw?: Uint8Array | undefined
          }
        | undefined
    }
  | {
      readonly type: 'MonsterSpecial'
      readonly classId: number
    }
  | {
      readonly type: 'CreateMissile'
      readonly missileId?: number | undefined
      readonly missileClassId: number
      readonly at: Pt
      readonly target: Pt
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly targetX?: number | undefined
      readonly targetY?: number | undefined
      readonly skillId?: number | undefined
      readonly level: number
      readonly owner?: UnitRef | undefined
      readonly ownerType?: UnitType | undefined
      /** Raw S2C 0x73 `@0x19` owner type byte passed verbatim to D2Common #10069 (may be `> 5` / no owner). */
      readonly rawOwnerType?: number | undefined
      readonly ownerId?: number | undefined
      /** S2C 0x73 `0x40000021` vs `0x40000001`: true iff both `targetX` and `targetY` were non-zero (`0x6fb5ef3a..0x6fb5ef4c`). */
      readonly hasTarget?: boolean | undefined
      readonly unk?: number | undefined
      /**
       * S2C 0x73 `@0x17`: missile data `+0x10` frame countdown (D2Common #10737 / #10970); elapsed frames are
       * `range - remainingFrames` (D2Common 0x6FDBA240). Absent for locally simulated missiles (#1655, #1664).
       */
      readonly remainingFrames?: number | undefined
      /** S2C 0x73 `@0x1F`: stat 0x148 `pierce_idx`, applied by D2Client only when non-zero (0x6fb5ef6b). */
      readonly pierceIdx?: number | undefined
      readonly areaId?: number | undefined
    }
  | {
      readonly type: 'GameFlags'
      readonly difficulty: 0 | 1 | 2
      readonly hardcore: boolean
      readonly expansion: boolean
      readonly ladder: boolean
      /** S2C 0x01 `@2`: D2Game arena flags (create flags & 0x3179C7); 0x800 = hardcore game. */
      readonly arenaFlags?: number | undefined
    }
  | {
      readonly type: 'LoadAct'
      readonly act: number
      readonly mapSeed: number
      readonly areaId: number
      readonly objectSeed?: number | undefined
    }
  | {
      /**
       * S2C 0x53 (D2Client 0x6fb5e9c0): the server's act environment clock, applied with
       * D2Common #10358 `InitializeEnvironment(pAct, playerRoom, cycleIndex, ticks, eclipse)`.
       */
      readonly type: 'EnvironmentSync'
      /** Environment cycle row 0..5 (D2DrlgEnvironmentStrc +0x00). */
      readonly cycleIndex: number
      /** Signed tick counter (D2DrlgEnvironmentStrc +0x08). */
      readonly ticks: number
      /** Tainted Sun eclipse flag (D2DrlgEnvironmentStrc +0x30). */
      readonly eclipse: boolean
    }
  | { readonly type: 'LoadComplete' }
  | { readonly type: 'UnloadComplete' }
  | { readonly type: 'GameLogout'; readonly reason?: number | undefined }
  | {
      /** S2C 0x61 PlayCutscene (2B, D2Client.dll 0x6fb5f940 -> 0x6fb399a0): plays cinematic 0..7, never grants act travel. */
      readonly type: 'CanGoToAct'
      readonly act: number
      /** Canonical alias of `pkt[1]` cinematic table index (`0x6fb91314[0..7]`). */
      readonly cutsceneId?: number | undefined
    }
  | {
      readonly type: 'OpenUi'
      /**
       * Set only by the offline server's own UI events. S2C 0x58 carries no unit type (D2Client 0x6fb50250
       * reads only the id, action and extra), so wire-decoded events leave it undefined (#1659).
       */
      readonly unitType?: number | undefined
      readonly unitId: number
      readonly uiId: number
      readonly extra?: number | undefined
    }
  | {
      readonly type: 'RoomReveal'
      readonly areaId: number
      readonly tileX: number
      readonly tileY: number
      readonly tileW?: number | undefined
      readonly tileH?: number | undefined
      readonly roomSeed?: number | undefined
    }
  | {
      readonly type: 'RoomHide'
      readonly areaId: number
      readonly tileX: number
      readonly tileY: number
    }
  | {
      readonly type: 'UnitAssign'
      readonly unit: UnitSnapshot
      readonly unitType?: UnitType | undefined
      readonly unitId?: number | undefined
      readonly classId?: number | any
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly areaId?: number | undefined
      readonly name?: string | undefined
      readonly isSelf?: boolean | undefined
      /** Originating S2C opcode when wire-decoded (e.g. `0xac` for AssignNPC). */
      readonly source?: 0x09 | 0x0b | 0x51 | 0x59 | 0xac | undefined
    }
  | {
      readonly type: 'UnitRemove'
      readonly unitType: UnitType
      readonly id: number
      readonly unitId?: number | undefined
      readonly areaId?: number | undefined
    }
  | {
      readonly type: 'WalkVerify'
      readonly stamina: number
      readonly x: number
      readonly y: number
      readonly vx: number
      readonly vy: number
    }
  | {
      readonly type: 'UnitMove'
      readonly unitType: UnitType
      readonly id: number
      readonly unitId?: number | undefined
      readonly mode: 'walk' | 'run' | 'knockback' | 'stop'
      readonly from?: Pt | undefined
      readonly to: Pt
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly currentX?: number | undefined
      readonly currentY?: number | undefined
      readonly targetX?: number | undefined
      readonly targetY?: number | undefined
      readonly moveType?: number | undefined
      /** S2C 0x0F `pkt[11]` (`msg[2]` = `nHitClass`, `D2Client.dll 0x6fb5f51b`). */
      readonly hitClass?: number | undefined
      /** Originating S2C opcode when wire-decoded (e.g. `0x0f`, `0x10`, `0x67`, `0x68`, `0x6d`). */
      readonly source?: 0x0f | 0x10 | 0x67 | 0x68 | 0x6d | undefined
      /** S2C 0x10 raw wire `pkt[7]` (`msg[0]`) passed verbatim into `D2Client.dll 0x6fada750`. */
      readonly rawTargetType?: number | undefined
      /** S2C 0x10 raw wire `u32@8` (`msg[1]`) passed verbatim into `D2Client.dll 0x6fada750`. */
      readonly rawTargetId?: number | undefined
      readonly areaId?: number | undefined
      readonly target?: UnitRef | undefined
      readonly velocityPercent?: number | undefined
      readonly pathType?: number | undefined
      /** Monster NPC packets 0x67 / 0x68 / 0x6D. */
      readonly npc?: NpcCommandArgs | undefined
    }
  | {
      readonly type: 'UnitReassign'
      readonly unitType: UnitType
      readonly id: number
      readonly unitId?: number | undefined
      readonly at: Pt
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly areaId?: number | undefined
      readonly snap: boolean
    }
  | {
      readonly type: 'UnitStatUpdate'
      readonly unitType: UnitType
      readonly unitId: number
      readonly statId?: number | undefined
      readonly value?: number | undefined
      readonly stats?: Readonly<Record<string, number>> | undefined
      readonly areaId?: number | undefined
    }
  | {
      readonly type: 'UnitState'
      readonly unitType: UnitType
      readonly unitId: number
      readonly state: number | string
      readonly active: boolean
      readonly mode?: number | undefined
      readonly areaId?: number | undefined
    }
  | {
      readonly type: 'SkillUpdate'
      readonly unitId: number
      readonly skillId: number
      readonly level: number
      readonly bonus?: number | undefined
    }
  | {
      readonly type: 'UnitMode'
      readonly unitType: UnitType
      readonly id: number
      readonly mode?: number | undefined
      readonly at?: Pt | undefined
      readonly hitClass?: number | undefined
      readonly lifePct?: number | undefined
      /**
       * S2C 0x0C raw unmasked `pkt[8]` (`D2Client.dll 0x6fb5f61b -> 0x6fafe15b`): bit 7 (`0x80`) feeds
       * `0x6facfca0` (`pMonsterData+0x17` bit 0); low 7 bits (`& 0x7f`) carry life (0 skips stat 6 without killing).
       */
      readonly rawLife?: number | undefined
      /** S2C 0x0C / 0x0D wire `pkt[6]` (`nMessageType` passed to `D2Client.dll 0x6fada750`). */
      readonly rawCmd?: number | undefined
      /** Originating S2C opcode when wire-decoded (e.g. `0x0c`, `0x0d`). */
      readonly source?: 0x0c | 0x0d | 0x0e | 0x69 | 0x6a | 0x6b | 0x6c | undefined
      /** Monster NPC packets 0x69 / 0x6A / 0x6B / 0x6C. */
      readonly npc?: NpcCommandArgs | undefined
      /**
       * S2C 0x0E only: `pkt[6]`, the object event of ObjectEvent 0x6fad5ce0 (3 = set mode and light,
       * 0x15 = operate fx without a mode change, anything else fatal). Absent for every other producer.
       */
      readonly eventCode?: number | undefined
      /** S2C 0x0E only: `pkt[7]` (door path for doors, player id for event 0x15). */
      readonly eventFlag?: number | undefined
    }
  | {
      /**
       * S2C 0x11 (D2Client 0x6FB5DAA0): put Overlay.txt record `overlayIndex` on unit (`rawUnitType`, `id`).
       * Never changes mode / HP / death / position. `rawUnitType` is the wire byte (6 = no unit).
       */
      readonly type: 'UnitOverlay'
      readonly rawUnitType: number
      readonly id: number
      readonly overlayIndex: number
    }
  | {
      /**
       * S2C 0x76 (D2Client 0x6FB5D370): find unit (`rawUnitType`, `id`) and free its overhead hover message
       * (unit+0xA4, D2Common #10422 CHAT_FreeHoverMsg). Sent by D2Game `sub_6FCC5FA0` when a unit's hover
       * text expired or was freed (e.g. at death, `sub_6FC63E80`). Never changes mode / HP / ISDEAD.
       * `rawUnitType` is the wire byte (6 / id 0xFFFFFFFF = no unit).
       */
      readonly type: 'UnitHoverTextClear'
      readonly rawUnitType: number
      readonly id: number
    }
  | {
      readonly type: 'CorpseAssign'
      /** Wire opcode distinguishing 0x74 PlayerCorpseAssign (`0x6fb5def0`) from 0x8E CorpseAssign (`0x6fb5d130`). */
      readonly source?: 0x74 | 0x8e | undefined
      readonly assign: number
      readonly ownerId: number
      readonly corpseId: number
    }
  | {
      readonly type: 'SkillCast'
      readonly caster: UnitRef
      readonly skill: number
      readonly skillId?: number | undefined
      readonly level: number
      readonly target: UnitRef | Pt
      readonly at?: Pt | undefined
      readonly owner?: UnitRef | undefined
      /**
       * S2C 0x99 / 0x9A triggered skill: D2Client.dll 0x6fb5f0f0 / 0x6fb5f090 run the skill do-function at once
       * (0x6fb79030) without a unit command, so the caster never enters a cast mode.
       */
      readonly triggered?: boolean | undefined
      /**
       * Trailing `u16LE` word: `@14..15` on `0x99`/`0x4C`, `@15..16` on `0x9A`/`0x4D`.
       * Passed verbatim by `0x99`/`0x9A` into `D2Client.dll 0x6fb79030 -> 0x6fb52c90` (`ClientDo` item-effect/target-origin flag);
       * preserved when non-zero on `0x4C`/`0x4D` for lossless wire roundtrip.
       */
      readonly param?: number | undefined
      /**
       * Unread upper 16 bits (`u16LE @8..9`) of the 32-bit skill slot on S2C `0x9A` (`0x6fb5f0cd` reads
       * `movzx ecx, word [edi+6]`), preserved when non-zero for lossless wire roundtrip.
       */
      readonly rawSkillHighWord?: number | undefined
    }
  | {
      /**
       * S2C 0xA3 (24 B, D2Client 0x6FB5EFB0; serializer D2Game 0x6FCABA90): run Skills.txt row `skill`'s
       * client function `cltprgfunc1` for caster → target (0x6FB51B10). Thunder Storm strikes use it
       * (fn #84 → ForceLightning). Unit types are the raw wire bytes: the handler looks units up
       * without a type range check (0x6FB54E20).
       */
      readonly type: 'UnitSkillEvent'
      /** `@1`: stored at caster+0x28 when a target unit exists (0x6FB51B10); meaning not analysed. */
      readonly flag: number
      /** `@2` i16 Skills.txt row. */
      readonly skill: number
      /** `@4` i16 skill level. */
      readonly level: number
      /** `@6` u8 type, `@7` u32 id. */
      readonly caster: { readonly rawUnitType: number; readonly id: number }
      /** `@11` u8 type, `@12` u32 id. */
      readonly target: { readonly rawUnitType: number; readonly id: number }
      /** `@16` / `@20` u32 path X / Y, used only without a target unit (0 for Thunder Storm). */
      readonly x: number
      readonly y: number
    }
  | {
      readonly type: 'StatSet'
      readonly source?: 0x19 | 0x1d | 0x1e | 0x1f | 0x20 | 0x3e | undefined
      readonly stat: number
      readonly value: number
      readonly param?: number | undefined
      readonly flag?: number | undefined
      readonly unit?: UnitRef | undefined
    }
  | {
      readonly type: 'LifeMana'
      readonly life: number
      readonly mana: number
      readonly stamina: number
      readonly lifeRegen?: number | undefined
      readonly manaRegen?: number | undefined
      readonly at?: Pt | undefined
      readonly vx?: number | undefined
      readonly vy?: number | undefined
    }
  | {
      readonly type: 'Experience'
      readonly value: number
      readonly isDelta?: boolean | undefined
    }
  | {
      readonly type: 'StateSet'
      readonly unit: UnitRef
      /** The (first) state set. */
      readonly state: number
      /** Its stats (the first state's for 0xAA). */
      readonly stats?: readonly ItemStat[] | undefined
      /** S2C packet that carried the state: 0xA5, 0xA7, 0xA8 or 0xAA (absent for synthetic events). */
      readonly origin?: 0xa5 | 0xa7 | 0xa8 | 0xaa | undefined
      /**
       * 0xA8: the stat list ended with the 0x1ff terminator, so D2Client 0x6fb5dd70 reached the state
       * set-function dispatch 0x6fb22530 (0x6fb5dea3); a bail-out (unknown stat, Send Bits 0, exhausted
       * bits) skips it.
       */
      readonly complete?: boolean | undefined
      /**
       * 0xAA: every state of the packet in order (D2Client 0x6fb5db90 sets each one, 0x6fb5dc03). A state
       * whose stats bailed out is `complete: false` and ends the packet (0x6fb5db90 returns).
       */
      readonly states?: readonly StateSetEntry[] | undefined
    }
  | {
      readonly type: 'StateEnd'
      readonly unit: UnitRef
      readonly state: number
    }
  | {
      /** 0xA5 StateSkillEffect / ForceStopSkill (8B, D2Client.dll 0x6fb5f7f0 -> 0x6fadb4c0 / 0x6fb76450 / 0x6fb77290 + #10945(0x12)). */
      readonly type: 'StateSkillEffect'
      readonly unit: UnitRef
      readonly skillId: number
    }
  | {
      readonly type: 'ItemEvent'
      readonly action: number | string
      readonly item?: ItemData | any
      readonly itemId?: number | any
      readonly code?: string | undefined
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly container: ItemContainer
      readonly quality?: number | undefined
      readonly quantity?: number | undefined
      readonly itemLevel?: number | undefined
      readonly identified?: boolean | undefined
      readonly rawBytes?: Uint8Array | undefined
      readonly ownerId?: number | undefined
      readonly bodyLoc?: number | undefined
      readonly areaId?: number | undefined
      readonly at?: Pt | undefined
    }
  | {
      /**
       * 0x97 WeaponSwitch (1B, header only; D2Client.dll 0x6fb5bf50, D2Game.dll 0x6fc3fb60).
       * Flips only the local weapon tab (`[0x6fbcbc94] ^= 1`) when both client expansion
       * (`Fog.#10227`) and game-flags expansion (`[0x6fbc9854]`) are non-zero.
       * Moved items arrive separately as 0x9D action 0x17 and skills as 0x23 (#765).
       */
      readonly type: 'WeaponSwitch'
    }
  | {
      /** 0x42 ClearCursor (6B, D2Client.dll 0x6fb5db70 -> 0x6fb32f50). */
      readonly type: 'CursorClear'
      readonly unitType: UnitType
      readonly id: number
    }
  | {
      /**
       * 0x7C UseSpecialItem (6B, D2Client.dll 0x6fb5d2a0 -> 0x6fb31aa0):
       * Looks up any existing client unit `(unitType 0..5, id)` via `0x6fb54e20`; if temporary
       * state `0x36` (54, uninterruptable) StatList exists (`D2Common.#10871`), clears and frees it
       * (`#10945`/`#11111`/`#11108`) and refreshes anim/velocity (`#10819`, skipping unit types >= 4).
       */
      readonly type: 'UseSpecialItem'
      readonly unitType: UnitType
      readonly id: number
    }
  | {
      /**
       * 0x7D SetItemState (18B, D2Client.dll 0x6fb5e1f0 -> 0x6fb34df0; D2Game.dll 0x6fc3efc0).
       * Wire: `[0x7D, u8 ownerType, u32 ownerId, u32 itemId, u32 flag, u32 enabled]`.
       * Looks up item in table[4] and owner `(ownerType, ownerId)` via `0x6fb54e20` (returning on miss).
       * Only handles `0x100` (IFLAG_BROKEN = enabled, detach component/stats) and `0x200` (clear
       * IFLAG_BROKEN, restore component/stats), then recalculates owner equipment (`0x6fb32fe0`).
       */
      readonly type: 'ItemFlagUpdate'
      readonly ownerType: number
      readonly ownerId: number
      readonly itemId: number
      readonly flag: number
      readonly enabled: number
      /**
       * 0x40 (D2Client.dll 0x6fb5d340 -> 0x6fb321b0): D2Common.#10977(item, flag, enabled) with raw flag,
       * unlike 0x7D which only maps IFLAG_BROKEN (0x100) / IFLAG_REPAIRED (0x200).
       */
      readonly direct?: boolean | undefined
    }
  | {
      /**
       * 0x47 RefreshUnitItems1 / 0x48 RefreshUnitItems2 (11B, D2Client.dll 0x6fb5e2b0 / 0x6fb5e260;
       * D2Game.dll 0x6fcaaec0 / 0x6fcaae60).
       * Wire: `[op, u8 unitType@1, u8 subParam@2, u32LE unitId@3, u32LE value@7]`.
       * Client reads `(u8@1, u32@3)` for `0x6fb54e20` and calls `0x6fb32fe0` (equipped-item recalc).
       * Bytes `@2` and `@7..10` are unread by the client and retained for lossless wire roundtrip.
       */
      readonly type: 'ItemRelate'
      readonly opcode: 0x47 | 0x48
      /** Validated wire unit type (`0..5`) from `@1`, or `undefined` when outside `0..5`. */
      readonly unitType?: UnitType | undefined
      /** Raw wire unit type byte at `@1` (`shr edx, 8; movzx edx, dl`). */
      readonly rawUnitType?: number | undefined
      /** Raw unread byte at `@2` (`D2Game 0x6fcaae7f` arg for `0x48`, `0` for `0x47`). */
      readonly subParam?: number | undefined
      /** Host unit ID (`u32LE@3`, player or hireling passed to `0x6fb54e20`). */
      readonly unitId?: number | undefined
      /** Legacy `u16LE@1` view (`rawUnitType | (subParam << 8)`). */
      readonly param: number
      /** Legacy alias of `unitId` (`u32LE@3`). */
      readonly itemId: number
      /** Unread trailing `u32LE@7` preserved for lossless encoder roundtrip. */
      readonly value: number
    }
  | {
      /**
       * S2C 0x3F AssignCursorItem (8B, D2Client.dll 0x6fb5f910 -> 0x6fb36a40):
       * - `skillId === 0xFFFF && icon === 0xFF`: cancel cursor targeting mode (clears `ITEM_FLAG_TARGETING` 0x4 + state 0x36).
       * - `skillId === 0xFFFF && icon !== 0xFF`: activate cursor mode 6 with `icon` and set `ITEM_FLAG_TARGETING` 0x4.
       * - `skillId !== 0xFFFF`: activate cursor mode 6 with `icon` without modifying `ITEM_FLAG_TARGETING`.
       * Inventory auto-opens only for `icon` in `{0, 2}` (`0x6FBA9E94` / `0x6FBA9E98`).
       */
      readonly type: 'CursorItemAssign'
      readonly icon: number
      readonly itemId: number
      readonly skillId: number
    }
  | {
      readonly type: 'SkillList'
      readonly source?: 0x21 | 0x22 | 0x94 | undefined
      readonly unitId: number
      readonly unitType?: UnitType | undefined
      readonly flag?: number | undefined
      readonly skills: readonly SkillLevel[]
      /** S2C 0x22 (`D2Client.dll 0x6fb5c800`) native skill quantity `[pSkill+0x30]`. */
      readonly isSkillStatus?: boolean | undefined
      readonly quantity?: number | undefined
      /** S2C 0x22 `@0xB != 0` (state 7 `playerbody`): D2Client 0x6fb5c800 ignores the packet (#1654). */
      readonly playerBodySkip?: boolean | undefined
    }
  | {
      readonly type: 'ActiveSkill'
      readonly source?: 0x23 | 0x7b | undefined
      readonly unitId: number
      readonly hand: Hand
      readonly skill: number
      readonly itemId?: number | undefined
      readonly slot?: number | undefined
      readonly isHotkey?: boolean | undefined
      /** Raw S2C 0x7B u16LE @2 preserved when non-canonical (bits 12..14 or unbound !== 0xFFFF) for lossless roundtrip. */
      readonly rawSkillWord?: number | undefined
    }
  | {
      readonly type: 'Npc'
      readonly kind: 'info' | 'menu' | 'heal' | 'setTalk' | 'assign' | 'wantsInteract'
      readonly npcId?: number | undefined
      readonly unitId?: number | undefined
      readonly unitType?: number | undefined
      readonly count?: number | undefined
      readonly classId?: number | undefined
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly messages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
      readonly allMessages?: readonly { readonly menu: number; readonly stringId: number }[] | undefined
      readonly act?: number | undefined
      readonly npcFlags?: readonly number[] | undefined
      readonly result?: number | undefined
      readonly raw?: Uint8Array | undefined
    }
  | {
      readonly type: 'NpcInfo'
      readonly kind?: 'info' | undefined
      readonly unitType?: number | undefined
      readonly unitId?: number | undefined
      readonly npcId?: number | undefined
      readonly count?: number | undefined
      readonly messages?: readonly any[] | undefined
      readonly allMessages?: readonly any[] | undefined
      readonly raw?: Uint8Array | undefined
    }
  | {
      /** 0x2A NPCTransaction result (D2Game 0x6fcaac90). `itemId` 0xFFFFFFFF = none. */
      readonly type: 'NpcTransaction'
      readonly result: number
      readonly flag: number
      readonly itemId: number
      /** Server's stat 14 at send time; informational only (the client uses stat 14 updates). */
      readonly gold: number
    }
  | {
      readonly type: 'WaypointMenu'
      readonly unitId: number
      readonly open: readonly number[]
      /** Raw u16LE header at pkt[5..6] (`D2Common.#10979`: 0x0102 keeps mask, 0x0000/0x0101 resets mask; else invalid). */
      readonly header?: number | undefined
      /** True iff `header` is one of `{0x0102, 0x0000, 0x0101}` accepted by `D2Common.#10979` (`0x6fdb7d81`). */
      readonly headerValid?: boolean | undefined
      /** Raw 14-byte waypoint mask at pkt[7..20] preserved for lossless encoder roundtrip. */
      readonly rawMaskBytes?: Uint8Array | undefined
    }
  | {
      readonly type: 'QuestState'
      readonly kind?:
        | 'log'
        | 'update'
        | 'item'
        | 'player'
        | 'history'
        | 'status'
        | 'availability'
        | 'special'
        | undefined
      readonly source?: 0x28 | 0x29 | 0x50 | 0x52 | 0x5d | 0x5e | 0x89 | undefined
      readonly quests: Uint16Array
      readonly flags?: readonly number[] | undefined
      readonly updateType?: number | undefined
      readonly unitId?: number | undefined
      readonly timer?: number | undefined
      readonly historyBytes?: Uint8Array | undefined
      readonly statusBytes?: Uint8Array | undefined
      readonly availabilityBytes?: Uint8Array | undefined
      readonly questStatus?: {
        readonly questId: number
        readonly alertFlags: number
        readonly filterStatus: number
        /** Signed 16-bit integer (`movsx eax, WORD PTR [ecx+0x4]` in `0x6face160`). */
        readonly extra: number
      } | undefined
      readonly specialEventId?: number | undefined
    }
  | {
      readonly type: 'Party'
      readonly kind: 'roster' | 'relation' | 'memberState' | 'memberPos'
      readonly action?: 'join' | 'leave' | 'update' | undefined
      readonly source?: 0x5b | 0x5c | 0x65 | 0x66 | 0x75 | 0x7f | 0x8b | 0x8c | 0x8d | 0x90 | undefined
      readonly unitId?: number | undefined
      readonly playerId?: number | undefined
      readonly otherId?: number | undefined
      readonly partyId?: number | undefined
      readonly relation?: number | undefined
      readonly lifePct?: number | undefined
      readonly areaId?: number | undefined
      readonly at?: Pt | undefined
      readonly charName?: string | undefined
      readonly charClass?: number | undefined
      readonly charLevel?: number | undefined
      readonly isPlayer?: boolean | undefined
      readonly inParty?: boolean | undefined
      /** S2C 0x75 PlayerPartyInfo u16 @0xB (`DWORD [roster+0x30]`, D2Client.dll 0x6fb5d870 -> 0x6fb4e380). */
      readonly partyFlags?: number | undefined
      /** S2C 0x65 signed kill count (D2Client.dll 0x6fb5d890). */
      readonly killCount?: number | undefined
      /** S2C 0x5B u16 @0x20 (roster+0x44, D2Client.dll 0x6fb4d359). */
      readonly rosterWord44?: number | undefined
      /** S2C 0x5B strings @0x22 (roster+0x46 / +0x4A). */
      readonly nameSuffix?: string | undefined
      readonly nameSuffix2?: string | undefined
      /** S2C 0x5B roster display name: `"%s {%s}"` when `nameSuffix` is non-empty (0x6fb4d388). */
      readonly displayName?: string | undefined
      readonly members?:
        | readonly {
            readonly playerUnitId: number
            readonly charName: string
            readonly classId: number
            readonly level: number
            readonly areaId: number
            readonly partyId: number
          }[]
        | undefined
    }
  | {
      readonly type: 'Trade'
      /** Originating S2C opcode (`0x77` ButtonActions, `0x78` TradePartnerInfo, `0x79` GoldInTrade). */
      readonly source?: 0x77 | 0x78 | 0x79 | undefined
      readonly action: number
      readonly partnerId?: number | undefined
      readonly partnerName?: string | undefined
      readonly gold?: number | undefined
    }
  | {
      readonly type: 'Chat'
      readonly kind: 'say' | 'whisper' | 'overhead' | 'system' | 'event' | 'ignored'
      readonly from?: string | undefined
      readonly speaker?: string | undefined
      readonly unit?: UnitRef | undefined
      /** Raw S2C 0x26 wire unitType @3 preserved when outside 0..5 for lossless roundtrip. */
      readonly rawUnitType?: number | undefined
      /** Raw S2C 0x26 wire unitId @4 preserved when `rawUnitType` is outside 0..5 for lossless roundtrip. */
      readonly rawUnitId?: number | undefined
      readonly text: string
      readonly color?: number | undefined
      readonly locale?: number | undefined
      readonly eventType?: number | undefined
      readonly arg?: number | undefined
      readonly subType?: number | undefined
      readonly name1?: string | undefined
      readonly name2?: string | undefined
      /** S2C 0x5A raw u16LE @0x18 (SuperUnique table index for event 0x06 subType 1, D2Client.dll 0x6fb2e4c1). */
      readonly name2Word?: number | undefined
    }
  | {
      readonly type: 'PlaySound'
      readonly unit?: UnitRef | undefined
      readonly sound: number
    }
  | {
      readonly type: 'Merc'
      readonly kind: 'assign' | 'hireList' | 'stat' | 'exp'
      /** Originating S2C opcode (e.g. 0x81 generic pet param assign vs 0x7A summon action). */
      readonly source?: 0x4e | 0x4f | 0x7a | 0x81 | 0x9b | 0x9e | 0x9f | 0xa0 | 0xa1 | 0xa2 | undefined
      readonly ownerId?: number | undefined
      readonly mercId?: number | undefined
      readonly classId?: number | undefined
      readonly nameId?: number | undefined
      /** S2C 0x81 full u32LE @0x10 copied to `pet+0x28` (D2Client.dll 0x6fb5eba0 -> 0x6fad1dc2). */
      readonly nameDword?: number | undefined
      readonly seed?: number | undefined
      readonly stat?: number | undefined
      readonly value?: number | undefined
      readonly isSummonAction?: boolean | undefined
      readonly summonAction?: number | undefined
      readonly petType?: number | undefined
    }
  | {
      readonly type: 'Portal'
      /** Originating S2C opcode (`0x60` TownPortalState, `0x82` PortalOwnership). */
      readonly source?: 0x60 | 0x82 | undefined
      readonly portalId?: number | any
      readonly ownerName?: string | undefined
      readonly ownerId?: number | undefined
      /** Destination level ID (present on `0x60 TownPortalState`; absent on `0x82 PortalOwnership`). */
      readonly areaId?: number | undefined
      readonly destAreaId?: number | undefined
      readonly x?: number | undefined
      readonly y?: number | undefined
      readonly localId: number
      readonly remoteId?: number | undefined
      readonly flags?: number | undefined
    }
  | {
      readonly type: 'Pong'
      readonly rttMs: number
      readonly tickCount: number
    }
  | {
      readonly type: 'Warden'
      readonly payload: Uint8Array
    }
  | {
      readonly type: 'SaveChunk'
      readonly isFirst: boolean
      readonly totalSize: number
      readonly chunk: Uint8Array
    }
  | {
      readonly type: 'Opaque'
      readonly proto: string
      readonly id: number
      readonly raw: Uint8Array
    }
