/**
 * Diablo II 1.13c Skills.txt Animation Mode Mapping & SequenceTbls.cpp Player Sequences.
 *
 * Maps every 1.13c skill ID to its player animation mode (PlrMode.txt, from Skills.txt anim),
 * monster animation mode (MonMode.txt, from Skills.txt monanim), sequence transition (seqtrans),
 * sequence table index (seqnum 1..23), and sequence hold input (seqinput).
 *
 * Parity Ground Truth:
 * - D2Common.dll / Skills.txt columns anim, monanim, seqtrans, seqnum, seqinput.
 * - D2Common/src/DataTbls/SequenceTbls.cpp gPlayerWeaponsSequenceTable[1..23].
 * - PlrMode: A1=7, A2=8, BL=9, SC=10, TH=11, KK=12, S1=13, S2=14, S3=15, S4=16, SQ=18.
 * - MonMode: A1=4, A2=5, BL=6, SC=7, S1=8, S2=9, S3=10, S4=11, OP=14.
 */

export interface SkillAnimModeEntry {
  readonly playerMode: number
  readonly monsterMode: number
  readonly anim: string
  readonly monanim: string
  readonly seqTrans: string
  readonly seqNum: number
  readonly seqInput: number
}

export interface PlayerSequenceFrameRecord {
  readonly mode: number
  readonly frame: number
  readonly dir: number
  readonly event: number
}

export interface ResolvedSkillSequenceFrame {
  readonly clipKey: string
  readonly mode: number
  readonly frameIndex: number
  readonly sequenceFrame: number
  readonly totalSequenceFrames: number
  readonly dir?: number | undefined
  readonly event: number
  readonly done: boolean
}

const PLR_MODE_NUM_TO_CLIP_KEY: Readonly<Record<number, string>> = Object.freeze({
  0: "dt",
  1: "nu",
  2: "wl",
  3: "rn",
  4: "gh",
  5: "tn",
  6: "tw",
  7: "a1",
  8: "a2",
  9: "bl",
  10: "sc",
  11: "th",
  12: "kk",
  13: "s1",
  14: "s2",
  15: "s3",
  16: "s4",
  17: "dd",
  18: "a1",
  19: "gh",
})

export interface SkillAnimModesPayload {
  readonly modes: Readonly<Record<string, SkillAnimModeEntry>>
  readonly sequences: Readonly<Record<string, Readonly<Record<string, readonly PlayerSequenceFrameRecord[]>>>>
}

const canonicalSkillAnimModesBacking: Record<number, SkillAnimModeEntry> = {}
const playerSequencesBacking: Record<number, Readonly<Record<string, readonly PlayerSequenceFrameRecord[]>>> = {}
let skillAnimModesHydrated = false

export const CANONICAL_SKILL_ANIM_MODES: Readonly<Record<number, SkillAnimModeEntry>> =
  canonicalSkillAnimModesBacking

export const PLAYER_SEQUENCES_113C: Readonly<
  Record<number, Readonly<Record<string, readonly PlayerSequenceFrameRecord[]>>>
> = playerSequencesBacking

export function isSkillAnimModesHydrated(): boolean {
  return skillAnimModesHydrated
}

export function hydrateSkillAnimModes(payload: SkillAnimModesPayload): void {
  for (const key of Object.keys(canonicalSkillAnimModesBacking)) {
    delete canonicalSkillAnimModesBacking[Number(key)]
  }
  for (const [key, value] of Object.entries(payload.modes)) {
    canonicalSkillAnimModesBacking[Number(key)] = value
  }
  for (const key of Object.keys(playerSequencesBacking)) {
    delete playerSequencesBacking[Number(key)]
  }
  for (const [key, value] of Object.entries(payload.sequences)) {
    playerSequencesBacking[Number(key)] = value
  }
  skillAnimModesHydrated = true
}

/**
 * Resolves the 1.13c sequence sub-mode and frame index for a sequence skill
 * (DATATBLS_GetSeqRecordFromUnit + DATATBLS_ComputeSequenceAnimation in SequenceTbls.cpp).
 */
export function resolveSkillSequenceFrame(
  skillId: number,
  weaponClass = "hth",
  elapsedTicks = 0,
  stepSpeed256 = 256,
): ResolvedSkillSequenceFrame | null {
  const entry = CANONICAL_SKILL_ANIM_MODES[skillId]
  // 1.13c D2Common UNITS_SetAnimStartFrame (0x6FD8368F: cmp esi, 0x12):
  // Only PLRMODE_SEQUENCE (mode 18 / anim === 'SQ') initializes sequence tables.
  // Non-SQ skills with leftover seqnum in Skills.txt (#123 Conviction, #223 Werewolf, #228 Werebear)
  // have anim === 'SC' (mode 10) and must NOT run sequence tables.
  if (
    !entry ||
    (entry.playerMode !== 18 && entry.anim !== "SQ") ||
    !entry.seqNum ||
    entry.seqNum <= 0
  ) {
    return null
  }
  const seqByWeapon = PLAYER_SEQUENCES_113C[entry.seqNum]
  if (!seqByWeapon) {
    return null
  }
  const normalizedWClass = (weaponClass || "hth").trim().toLowerCase()
  const frames =
    seqByWeapon[normalizedWClass] && seqByWeapon[normalizedWClass]!.length > 0
      ? seqByWeapon[normalizedWClass]!
      : seqByWeapon["hth"]
  if (!frames || frames.length === 0) {
    return null
  }
  const safeTicks = Math.max(0, Number.isFinite(elapsedTicks) ? elapsedTicks : 0)
  const safeSpeed = Math.max(
    1,
    Number.isFinite(stepSpeed256) && stepSpeed256 > 0 ? Math.trunc(stepSpeed256) : 256,
  )
  const rawSeqFrame = Math.floor((safeTicks * safeSpeed) / 256)
  // 1.13c SequenceTbls.cpp: continuous channeling sequence skills (#41 Inferno seqInput=10, #230 Arctic Blast seqInput=10)
  // hold on the outstretched channeling event frame while active instead of playing wind-down frames 11..14.
  const isContinuousChannelSeq = entry.seqInput > 0 && (skillId === 41 || skillId === 230)
  let done = rawSeqFrame >= frames.length
  let sequenceFrame = Math.max(0, Math.min(frames.length - 1, rawSeqFrame))
  if (skillId === 151 && frames.length > 3) {
    // 1.13c D2Client.dll SKILLS_CltDo45_Whirlwind (0x6FB76583: D2Common_10356(pUnit, 3); dwFrameCount = 0x500):
    // After the 3 startup frames (0..2), Whirlwind loops the 5 spinning sequence frames (3..7) continuously.
    if (rawSeqFrame >= frames.length) {
      sequenceFrame = 3 + ((rawSeqFrame - 3) % (frames.length - 3))
      done = false
    }
  } else if (isContinuousChannelSeq) {
    let holdSeqIdx = -1
    for (let i = 0; i < frames.length; i++) {
      if (frames[i]!.event === 1) {
        holdSeqIdx = i
        break
      }
    }
    if (holdSeqIdx < 0) {
      holdSeqIdx = Math.min(frames.length - 1, Math.max(0, entry.seqInput))
    }
    if (rawSeqFrame >= holdSeqIdx) {
      sequenceFrame = holdSeqIdx
      done = false
    }
  }
  const rec = frames[sequenceFrame]!
  const clipKey = PLR_MODE_NUM_TO_CLIP_KEY[rec.mode] ?? "a1"
  return {
    clipKey,
    mode: rec.mode,
    frameIndex: rec.frame,
    sequenceFrame,
    totalSequenceFrames: frames.length,
    dir: rec.dir,
    event: rec.event,
    done,
  }
}

/**
 * Resolves the 1.13c animation mode entry for a skill cast by player or monster.
 */
export function getSkillAnimModes(skillId: number): SkillAnimModeEntry {
  const entry = CANONICAL_SKILL_ANIM_MODES[skillId]
  if (entry) {
    return entry
  }
  return {
    playerMode: 10,
    monsterMode: 7,
    anim: "SC",
    monanim: "XX",
    seqTrans: "SC",
    seqNum: 0,
    seqInput: 0,
  }
}

/**
 * Resolves the lowercase character clip mode ("a1", "a2", "sc", "th", "kk", "s1".."s4", "rn", "bl")
 * for a player skill cast, expanding SQ (18) skills via 1.13c SequenceTbls.cpp.
 * Never returns "gh" (Get-Hit) for any skill cast.
 */
export function getSkillPlayerClipMode(
  skillId: number,
  weaponClass = "hth",
  elapsedTicks = 0,
  stepSpeed256 = 256,
): string {
  const entry = CANONICAL_SKILL_ANIM_MODES[skillId]
  if (!entry) {
    return skillId === 0 ? "a1" : "sc"
  }
  if (entry.playerMode === 18 || entry.anim === "SQ") {
    const seq = resolveSkillSequenceFrame(skillId, weaponClass, elapsedTicks, stepSpeed256)
    if (seq) {
      return seq.clipKey
    }
    const trans = (entry.seqTrans || "A1").toLowerCase()
    return trans !== "sq" && trans !== "gh" ? trans : "a1"
  }
  return PLR_MODE_NUM_TO_CLIP_KEY[entry.playerMode] ?? "sc"
}
