/**
 * Single-Player `.d2s` Save Inspection, Binary Renaming, Checksum Repair, and `.zip` Archive Helpers
 * (`src/client/session/single-player-d2s.ts`).
 *
 * Pure browser/headless-safe module (zero DOM globals, zero Node builtins).
 * Strictly supports Diablo II v1.10–1.14d (`v96`) `.d2s` files — both full saves (`>= 765 B`)
 * and 335-byte (`0x14F`) freshly created character header saves (`isD2sNewCharacterHeader113c`).
 */

import { buildStoreZipArchive, extractZipArchive } from '../../common/formats/zip-reader.ts'
import {
  D2S_HEADER_SIZE_113C,
  D2S_MAGIC,
  D2S_VERSION,
  isD2sNewCharacterHeader113c,
  readD2sNewCharacterHeader113c,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sChecksum,
  type CharClassId,
} from '../../netproto/index.ts'
import { isValidCharacterName } from '../frontend/flow-state.ts'

/** Maximum single `.d2s` file size accepted for upload (256 KiB; real 1.13c saves are 0.3–12 KiB). */
export const MAX_D2S_UPLOAD_BYTES = 256 * 1024

/** Maximum `.zip` save archive size accepted for upload (8 MiB). */
export const MAX_D2S_ZIP_UPLOAD_BYTES = 8 * 1024 * 1024

export interface BilingualMessage {
  readonly zh: string
  readonly en: string
}

export interface D2sSavePreview {
  readonly name: string
  readonly classId: CharClassId
  readonly level: number
  readonly isExpansion: boolean
  readonly isHardcore: boolean
  readonly isDead: boolean
  readonly progression: number
  readonly activeDifficulty: 0 | 1 | 2
  readonly activeAct: 0 | 1 | 2 | 3 | 4
  readonly itemCount: number
  readonly byteLength: number
  readonly isHeaderOnly: boolean
  readonly sourceFileName?: string | undefined
}

export type D2sInspectErrorCode =
  | 'empty'
  | 'too_large'
  | 'too_short'
  | 'invalid_magic'
  | 'unsupported_version_d2r'
  | 'unsupported_version_legacy'
  | 'unsupported_version'
  | 'size_mismatch'
  | 'invalid_name'
  | 'invalid_class'
  | 'corrupt_payload'

export type D2sInspectResult =
  | {
      readonly ok: true
      readonly kind: 'valid'
      readonly preview: D2sSavePreview
      readonly bytes: Uint8Array
    }
  | {
      readonly ok: false
      readonly kind: 'checksum_repairable'
      readonly preview: D2sSavePreview
      readonly repairedBytes: Uint8Array
      readonly storedChecksum: number
      readonly computedChecksum: number
      readonly message: BilingualMessage
    }
  | {
      readonly ok: false
      readonly kind: 'invalid'
      readonly code: D2sInspectErrorCode
      readonly message: BilingualMessage
      readonly detail?: string | undefined
    }

export interface UploadedD2sCandidate {
  readonly fileName: string
  readonly bytes: Uint8Array
}

export interface ExtractUploadedD2sResult {
  readonly entries: readonly UploadedD2sCandidate[]
  readonly errors: readonly { readonly fileName: string; readonly message: BilingualMessage }[]
}

const VALID_UPLOAD_NAME_RE = /^[\x21-\x7e]{1,15}$/
const FORBIDDEN_FILENAME_CHARS_RE = /[\\/:*?"<>|]/

function isAcceptableImportedCharName(rawName: string): boolean {
  const trimmed = rawName.trim()
  if (trimmed.length < 1 || trimmed.length > 15) return false
  if (!VALID_UPLOAD_NAME_RE.test(trimmed)) return false
  if (FORBIDDEN_FILENAME_CHARS_RE.test(trimmed)) return false
  return true
}

function readHeaderDifficultyAct(buf: Uint8Array): {
  readonly activeDifficulty: 0 | 1 | 2
  readonly activeAct: 0 | 1 | 2 | 3 | 4
} {
  for (let d = 0; d < 3; d++) {
    const b = buf[0xa8 + d]!
    if ((b & 0x80) !== 0) {
      return {
        activeDifficulty: d as 0 | 1 | 2,
        activeAct: Math.min(4, b & 0x07) as 0 | 1 | 2 | 3 | 4,
      }
    }
  }
  return { activeDifficulty: 0, activeAct: 0 }
}

function parseValidatedD2sPreview(
  bytes: Uint8Array,
  sourceFileName?: string,
): { readonly ok: true; readonly preview: D2sSavePreview } | {
  readonly ok: false
  readonly code: D2sInspectErrorCode
  readonly message: BilingualMessage
  readonly detail?: string | undefined
} {
  if (isD2sNewCharacterHeader113c(bytes)) {
    try {
      const hdr = readD2sNewCharacterHeader113c(bytes)
      if (!isAcceptableImportedCharName(hdr.name)) {
        return {
          ok: false,
          code: 'invalid_name',
          message: {
            zh: `存档内的角色名 "${hdr.name}" 不合法（需为 1–15 个可见 ASCII 字符）`,
            en: `Invalid embedded character name "${hdr.name}" (expected 1–15 printable ASCII chars)`,
          },
        }
      }
      if (!Number.isInteger(hdr.classId) || hdr.classId < 0 || hdr.classId > 6) {
        return {
          ok: false,
          code: 'invalid_class',
          message: {
            zh: `存档内的职业编号无效 (${String(hdr.classId)})`,
            en: `Invalid character class ID (${String(hdr.classId)})`,
          },
        }
      }
      const { activeDifficulty, activeAct } = readHeaderDifficultyAct(bytes)
      return {
        ok: true,
        preview: {
          name: hdr.name.trim(),
          classId: hdr.classId,
          level: Math.max(1, Math.min(99, Math.trunc(hdr.level || 1))),
          isExpansion: (hdr.statusFlags & 0x20) !== 0,
          isHardcore: (hdr.statusFlags & 0x04) !== 0,
          isDead: (hdr.statusFlags & 0x08) !== 0,
          progression: hdr.progression & 0x1f,
          activeDifficulty,
          activeAct,
          itemCount: 0,
          byteLength: bytes.byteLength,
          isHeaderOnly: true,
          ...(sourceFileName !== undefined ? { sourceFileName } : {}),
        },
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      return {
        ok: false,
        code: 'corrupt_payload',
        message: {
          zh: `335 字节新建角色头存档解析失败：${detail}`,
          en: `Failed to parse 335-byte new character header save: ${detail}`,
        },
        detail,
      }
    }
  }

  try {
    const parsed = readD2sSave113c(bytes)
    if (!isAcceptableImportedCharName(parsed.name)) {
      return {
        ok: false,
        code: 'invalid_name',
        message: {
          zh: `存档内的角色名 "${parsed.name}" 不合法（需为 1–15 个可见 ASCII 字符）`,
          en: `Invalid embedded character name "${parsed.name}" (expected 1–15 printable ASCII chars)`,
        },
      }
    }
    if (!Number.isInteger(parsed.classId) || parsed.classId < 0 || parsed.classId > 6) {
      return {
        ok: false,
        code: 'invalid_class',
        message: {
          zh: `存档内的职业编号无效 (${String(parsed.classId)})`,
          en: `Invalid character class ID (${String(parsed.classId)})`,
        },
      }
    }
    return {
      ok: true,
      preview: {
        name: parsed.name.trim(),
        classId: parsed.classId,
        level: Math.max(1, Math.min(99, Math.trunc(parsed.level || 1))),
        isExpansion: parsed.isExpansion,
        isHardcore: parsed.isHardcore,
        isDead: parsed.isDead,
        progression: parsed.progression & 0x1f,
        activeDifficulty: parsed.activeDifficulty,
        activeAct: parsed.activeAct,
        itemCount: parsed.items.length,
        byteLength: bytes.byteLength,
        isHeaderOnly: false,
        ...(sourceFileName !== undefined ? { sourceFileName } : {}),
      },
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      code: 'corrupt_payload',
      message: {
        zh: `存档数据结构解析失败（可能已损坏或非 1.13c 标准格式）：${detail}`,
        en: `Failed to parse .d2s payload (corrupted or non-1.13c format): ${detail}`,
      },
      detail,
    }
  }
}

/**
 * Thoroughly inspects a raw `.d2s` binary buffer without mutating the input.
 * Supports full 1.13c v96 saves (`>= 765 B`) and 335-byte newly created header-only saves,
 * gives explicit version diagnostics (e.g. D2R v97–99 vs legacy v71–92), and distinguishes
 * repairable checksum mismatches from genuinely corrupted files.
 */
export function inspectD2sBytes(
  rawBytes: Uint8Array,
  sourceFileName?: string,
): D2sInspectResult {
  if (rawBytes.byteLength === 0) {
    return {
      ok: false,
      kind: 'invalid',
      code: 'empty',
      message: {
        zh: '文件为空，无法作为 .d2s 存档导入',
        en: 'File is empty and cannot be imported as a .d2s save',
      },
    }
  }
  if (rawBytes.byteLength > MAX_D2S_UPLOAD_BYTES) {
    return {
      ok: false,
      kind: 'invalid',
      code: 'too_large',
      message: {
        zh: `文件体积过大（${Math.ceil(rawBytes.byteLength / 1024)} KB），标准 .d2s 存档上限为 ${Math.floor(MAX_D2S_UPLOAD_BYTES / 1024)} KB`,
        en: `File is too large (${Math.ceil(rawBytes.byteLength / 1024)} KB); maximum .d2s size is ${Math.floor(MAX_D2S_UPLOAD_BYTES / 1024)} KB`,
      },
    }
  }
  if (rawBytes.byteLength < 16) {
    return {
      ok: false,
      kind: 'invalid',
      code: 'too_short',
      message: {
        zh: `文件过短（仅 ${rawBytes.byteLength} 字节），不是有效的 .d2s 存档`,
        en: `File is too short (${rawBytes.byteLength} bytes) to be a valid .d2s save`,
      },
    }
  }

  const copy = new Uint8Array(rawBytes)
  const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength)

  const magic = view.getUint32(0x00, true) >>> 0
  if (magic !== D2S_MAGIC) {
    return {
      ok: false,
      kind: 'invalid',
      code: 'invalid_magic',
      message: {
        zh: `文件头魔数无效（0x${magic.toString(16).padStart(8, '0')}），请选择原版暗黑 2 .d2s 存档`,
        en: `Invalid .d2s header magic (0x${magic.toString(16).padStart(8, '0')}); expected a Diablo II .d2s file`,
      },
    }
  }

  const version = view.getUint32(0x04, true) >>> 0
  if (version !== D2S_VERSION) {
    if (version >= 97 && version <= 105) {
      return {
        ok: false,
        kind: 'invalid',
        code: 'unsupported_version_d2r',
        message: {
          zh: `不支持暗黑 2 重制版 (D2R) 存档（版本 v${version}）；当前仅支持经典原版 v1.10–1.14d（v${D2S_VERSION}）`,
          en: `Diablo II: Resurrected (D2R) save (v${version}) is not supported; only classic v1.10–1.14d (v${D2S_VERSION}) saves are supported`,
        },
      }
    }
    if (version < D2S_VERSION) {
      return {
        ok: false,
        kind: 'invalid',
        code: 'unsupported_version_legacy',
        message: {
          zh: `不支持旧版暗黑 2 存档（版本 v${version}）；当前仅支持 v1.10–1.14d（v${D2S_VERSION}）`,
          en: `Legacy Diablo II save (v${version}) is not supported; only v1.10–1.14d (v${D2S_VERSION}) saves are supported`,
        },
      }
    }
    return {
      ok: false,
      kind: 'invalid',
      code: 'unsupported_version',
      message: {
        zh: `不支持的 .d2s 版本号（v${version}，仅支持 v${D2S_VERSION}）`,
        en: `Unsupported .d2s version (v${version}; expected v${D2S_VERSION})`,
      },
    }
  }

  if (copy.byteLength !== D2S_HEADER_SIZE_113C && copy.byteLength < 0x2fd) {
    return {
      ok: false,
      kind: 'invalid',
      code: 'too_short',
      message: {
        zh: `存档长度不足（${copy.byteLength} 字节，需为 335 字节新建头或 >= 765 字节完整存档）`,
        en: `.d2s file is truncated (${copy.byteLength} bytes; expected 335-byte new header or >= 765 bytes)`,
      },
    }
  }

  const headerFileSize = view.getUint32(0x08, true) >>> 0
  if (headerFileSize !== copy.byteLength) {
    return {
      ok: false,
      kind: 'invalid',
      code: 'size_mismatch',
      message: {
        zh: `存档头声明大小（${headerFileSize} 字节）与实际文件大小（${copy.byteLength} 字节）不一致`,
        en: `.d2s header file size (${headerFileSize} B) does not match actual size (${copy.byteLength} B)`,
      },
    }
  }

  if (!verifyD2sChecksum(copy)) {
    const storedChecksum = view.getUint32(0x0c, true) >>> 0
    const repaired = new Uint8Array(copy)
    const computedChecksum = writeD2sChecksum(repaired) >>> 0
    const repairedParse = parseValidatedD2sPreview(repaired, sourceFileName)
    if (repairedParse.ok) {
      return {
        ok: false,
        kind: 'checksum_repairable',
        preview: repairedParse.preview,
        repairedBytes: repaired,
        storedChecksum,
        computedChecksum,
        message: {
          zh: `存档校验和不匹配（文件值 0x${storedChecksum.toString(16).padStart(8, '0')}，应为 0x${computedChecksum.toString(16).padStart(8, '0')}），常见于第三方修改器保存；可点击「修复校验和并导入」`,
          en: `.d2s checksum mismatch (stored 0x${storedChecksum.toString(16).padStart(8, '0')}, expected 0x${computedChecksum.toString(16).padStart(8, '0')}), common with save editors; click "Fix Checksum & Import" to repair`,
        },
      }
    }
    return {
      ok: false,
      kind: 'invalid',
      code: repairedParse.code,
      message: repairedParse.message,
      ...(repairedParse.detail !== undefined ? { detail: repairedParse.detail } : {}),
    }
  }

  const parsed = parseValidatedD2sPreview(copy, sourceFileName)
  if (!parsed.ok) {
    return {
      ok: false,
      kind: 'invalid',
      code: parsed.code,
      message: parsed.message,
      ...(parsed.detail !== undefined ? { detail: parsed.detail } : {}),
    }
  }

  return {
    ok: true,
    kind: 'valid',
    preview: parsed.preview,
    bytes: copy,
  }
}

/**
 * Losslessly renames a validated 1.13c `.d2s` binary by patching offset `0x14..0x23` (16-byte
 * NUL-padded ASCII character name) on a fresh copy and recalculating the 32-bit rotating checksum
 * at offset `0x0C`, leaving all items, quests, waypoints, merc, and appearance bytes untouched.
 */
export function patchD2sCharacterName(bytes: Uint8Array, nextName: string): Uint8Array {
  const trimmed = nextName.trim()
  if (!isValidCharacterName(trimmed)) {
    throw new Error(
      `Invalid 1.13c character name "${nextName}" (2–15 letters, at most one '-' or '_', must start and end with a letter)`,
    )
  }
  if (bytes.byteLength < 0x24) {
    throw new Error(`.d2s buffer too short to patch character name (${bytes.byteLength} bytes)`)
  }
  const out = new Uint8Array(bytes)
  out.fill(0, 0x14, 0x24)
  for (let i = 0; i < trimmed.length; i++) {
    out[0x14 + i] = trimmed.charCodeAt(i) & 0x7f
  }
  writeD2sChecksum(out)
  return out
}

/**
 * Generates a valid 1.13c character name (`isValidCharacterName === true`) derived from `baseName`
 * that does not collide case-insensitively with any entry in `existingLowerNames`.
 */
export function suggestUniqueD2sRename(
  baseName: string,
  existingLowerNames: ReadonlySet<string>,
): string {
  const lettersOnly = baseName.replace(/[^A-Za-z]/g, '')
  const stem = lettersOnly.length >= 2 ? lettersOnly : 'Hero'
  const suffixes = [
    'Alt',
    'Copy',
    'New',
    'A',
    'B',
    'C',
    'D',
    'E',
    'F',
    'G',
    'H',
    'I',
    'J',
    'K',
    'L',
    'M',
    'N',
    'P',
    'Q',
    'R',
    'S',
    'T',
    'U',
    'V',
    'W',
    'X',
    'Y',
    'Z',
  ]
  for (const suffix of suffixes) {
    const maxStemLen = Math.max(1, 15 - suffix.length)
    const candidate = `${stem.slice(0, maxStemLen)}${suffix}`
    if (isValidCharacterName(candidate) && !existingLowerNames.has(candidate.toLowerCase())) {
      return candidate
    }
  }
  for (let i = 0; i < 26; i++) {
    for (let j = 0; j < 26; j++) {
      const tag = `${String.fromCharCode(65 + i)}${String.fromCharCode(97 + j)}`
      const candidate = `${stem.slice(0, 13)}${tag}`
      if (isValidCharacterName(candidate) && !existingLowerNames.has(candidate.toLowerCase())) {
        return candidate
      }
    }
  }
  return 'ImportedHero'
}

/**
 * Sanitizes a character name into a safe `<CharName>.d2s` download filename.
 */
export function sanitizeD2sDownloadFilename(charName: string): string {
  const cleaned = charName
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\.+$/g, '')
  const base = cleaned.length > 0 ? cleaned.slice(0, 32) : 'character'
  return base.toLowerCase().endsWith('.d2s') ? base : `${base}.d2s`
}

function isZipMagic(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)
  )
}

/**
 * Expands a list of uploaded files (`.d2s` files and/or `.zip` save archives) into individual
 * `.d2s` byte candidates while skipping macOS metadata entries (`__MACOSX/`, `._*`).
 */
export async function extractD2sEntriesFromUploadedFiles(
  files: readonly { readonly name: string; readonly bytes: Uint8Array }[],
): Promise<ExtractUploadedD2sResult> {
  const entries: UploadedD2sCandidate[] = []
  const errors: { readonly fileName: string; readonly message: BilingualMessage }[] = []

  for (const file of files) {
    const lower = file.name.toLowerCase()
    const treatAsZip = lower.endsWith('.zip') || (!lower.endsWith('.d2s') && isZipMagic(file.bytes))
    if (treatAsZip) {
      if (file.bytes.byteLength > MAX_D2S_ZIP_UPLOAD_BYTES) {
        errors.push({
          fileName: file.name,
          message: {
            zh: `压缩包过大（上限 ${Math.floor(MAX_D2S_ZIP_UPLOAD_BYTES / (1024 * 1024))} MB）`,
            en: `ZIP archive is too large (max ${Math.floor(MAX_D2S_ZIP_UPLOAD_BYTES / (1024 * 1024))} MB)`,
          },
        })
        continue
      }
      try {
        const archiveFiles = await extractZipArchive(file.bytes)
        let foundInZip = 0
        for (const [entryPath, entryBytes] of archiveFiles.entries()) {
          const normalized = entryPath.replace(/\\/g, '/')
          const baseName = normalized.split('/').pop() ?? normalized
          if (normalized.startsWith('__MACOSX/') || baseName.startsWith('._')) continue
          if (!baseName.toLowerCase().endsWith('.d2s')) continue
          entries.push({ fileName: `${file.name}/${baseName}`, bytes: entryBytes })
          foundInZip++
        }
        if (foundInZip === 0) {
          errors.push({
            fileName: file.name,
            message: {
              zh: '压缩包内未找到任何 .d2s 存档文件',
              en: 'No .d2s save files found inside ZIP archive',
            },
          })
        }
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err)
        errors.push({
          fileName: file.name,
          message: {
            zh: `ZIP 压缩包解压失败：${detail}`,
            en: `Failed to read ZIP archive: ${detail}`,
          },
        })
      }
      continue
    }

    entries.push({ fileName: file.name, bytes: file.bytes })
  }

  return { entries, errors }
}

/**
 * Packages multiple Single-Player `.d2s` saves into a deterministic uncompressed `.zip` archive.
 */
export function packD2sSavesAsZip(
  saves: readonly { readonly name: string; readonly bytes: Uint8Array }[],
): Uint8Array {
  const usedPaths = new Set<string>()
  const zipEntries: { readonly path: string; readonly bytes: Uint8Array }[] = []
  for (const save of saves) {
    let filename = sanitizeD2sDownloadFilename(save.name)
    let dedupeIdx = 2
    while (usedPaths.has(filename.toLowerCase())) {
      const stem = filename.replace(/\.d2s$/i, '')
      filename = `${stem}_${dedupeIdx++}.d2s`
    }
    usedPaths.add(filename.toLowerCase())
    zipEntries.push({ path: filename, bytes: save.bytes })
  }
  return buildStoreZipArchive(zipEntries)
}
