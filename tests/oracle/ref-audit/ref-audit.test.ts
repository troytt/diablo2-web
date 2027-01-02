import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const TOOLS_DIR = join(REPO_ROOT, 'tools', 'oracle', 'ref-audit');
const PIN_FILE = join(TOOLS_DIR, 'PINNED_REF.json');
const BUILD_INDEX_PY = join(TOOLS_DIR, 'build_ref_index.py');
const MATCH_PY = join(TOOLS_DIR, 'match_113c_to_ref.py');
const QUERY_PY = join(TOOLS_DIR, 'query_ref.py');
const SCHEMA_PY = join(TOOLS_DIR, 'audit_report_schema.py');

const SCN_TEXT = 0x60000020; // CNT_CODE | MEM_EXECUTE | MEM_READ
const SCN_RDATA = 0x40000040; // CNT_INITIALIZED_DATA | MEM_READ
const SCN_RELOC = 0x42000040; // CNT_INITIALIZED_DATA | MEM_READ | MEM_DISCARDABLE

interface PeSectionSpec {
  readonly name: string;
  readonly rva: number;
  readonly data: Buffer;
  readonly characteristics: number;
  readonly virtualSize?: number | undefined;
}

interface CmdResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

function alignUp(value: number, alignment: number): number {
  return (value + alignment - 1) & ~(alignment - 1);
}

function buildPe32(
  imageBase: number,
  sections: readonly PeSectionSpec[],
  opts?: { readonly exportDir?: { readonly rva: number; readonly size: number } },
): Buffer {
  const sectionAlign = 0x1000;
  const fileAlign = 0x200;
  const peOffset = 0x80;
  const optHeaderSize = 224;
  const secTableOffset = peOffset + 4 + 20 + optHeaderSize; // 0x178
  const sizeOfHeaders = alignUp(secTableOffset + sections.length * 40, fileAlign); // 0x200 for <= 3 sections

  let cursor = sizeOfHeaders;
  let sizeOfCode = 0;
  let sizeOfInitData = 0;
  let sizeOfImage = sectionAlign;

  const placed = sections.map((sec) => {
    const rawSize = Math.max(fileAlign, alignUp(sec.data.length, fileAlign));
    const rawOffset = cursor;
    cursor += rawSize;
    const vsize = sec.virtualSize ?? sec.data.length;
    if ((sec.characteristics & 0x20000000) !== 0) {
      sizeOfCode += rawSize;
    } else {
      sizeOfInitData += rawSize;
    }
    const secEnd = alignUp(sec.rva + Math.max(vsize, rawSize), sectionAlign);
    if (secEnd > sizeOfImage) sizeOfImage = secEnd;
    return { sec, rawOffset, rawSize, vsize };
  });

  const buf = Buffer.alloc(cursor, 0);

  // DOS header
  buf.write('MZ', 0, 'ascii');
  buf.writeUInt32LE(peOffset, 0x3c);

  // PE signature + COFF FileHeader
  buf.write('PE\0\0', peOffset, 'ascii');
  const coff = peOffset + 4;
  buf.writeUInt16LE(0x014c, coff + 0); // Machine = i386
  buf.writeUInt16LE(sections.length, coff + 2);
  buf.writeUInt16LE(optHeaderSize, coff + 16);
  buf.writeUInt16LE(0x2102, coff + 18); // EXECUTABLE_IMAGE | 32BIT_MACHINE | DLL

  // OptionalHeader32 (224 bytes)
  const opt = coff + 20;
  const firstCode = sections.find((s) => (s.characteristics & 0x20000000) !== 0);
  const firstData = sections.find((s) => (s.characteristics & 0x20000000) === 0);
  buf.writeUInt16LE(0x010b, opt + 0); // Magic = PE32
  buf.writeUInt32LE(sizeOfCode >>> 0, opt + 4);
  buf.writeUInt32LE(sizeOfInitData >>> 0, opt + 8);
  buf.writeUInt32LE((firstCode?.rva ?? 0x1000) >>> 0, opt + 16); // AddressOfEntryPoint
  buf.writeUInt32LE((firstCode?.rva ?? 0x1000) >>> 0, opt + 20); // BaseOfCode
  buf.writeUInt32LE((firstData?.rva ?? 0x2000) >>> 0, opt + 24); // BaseOfData
  buf.writeUInt32LE(imageBase >>> 0, opt + 28); // ImageBase
  buf.writeUInt32LE(sectionAlign, opt + 32);
  buf.writeUInt32LE(fileAlign, opt + 36);
  buf.writeUInt16LE(4, opt + 40); // MajorOSVersion
  buf.writeUInt16LE(4, opt + 48); // MajorSubsystemVersion
  buf.writeUInt32LE(sizeOfImage >>> 0, opt + 56);
  buf.writeUInt32LE(sizeOfHeaders >>> 0, opt + 60);
  buf.writeUInt16LE(3, opt + 68); // Subsystem = CUI
  buf.writeUInt32LE(16, opt + 92); // NumberOfRvaAndSizes
  if (opts?.exportDir) {
    buf.writeUInt32LE(opts.exportDir.rva >>> 0, opt + 96);
    buf.writeUInt32LE(opts.exportDir.size >>> 0, opt + 100);
  }

  // Section headers + raw data
  for (let i = 0; i < placed.length; i++) {
    const entry = placed[i]!;
    const hdr = secTableOffset + i * 40;
    buf.write(entry.sec.name.slice(0, 8), hdr, 'ascii');
    buf.writeUInt32LE(entry.vsize >>> 0, hdr + 8);
    buf.writeUInt32LE(entry.sec.rva >>> 0, hdr + 12);
    buf.writeUInt32LE(entry.rawSize >>> 0, hdr + 16);
    buf.writeUInt32LE(entry.rawOffset >>> 0, hdr + 20);
    buf.writeUInt32LE(entry.sec.characteristics >>> 0, hdr + 36);
    entry.sec.data.copy(buf, entry.rawOffset);
  }

  return buf;
}

function u32Bytes(val: number): number[] {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(val >>> 0, 0);
  return [b[0]!, b[1]!, b[2]!, b[3]!];
}

function i32Bytes(val: number): number[] {
  const b = Buffer.alloc(4);
  b.writeInt32LE(val | 0, 0);
  return [b[0]!, b[1]!, b[2]!, b[3]!];
}

function x86PushImm32(val: number): number[] {
  return [0x68, ...u32Bytes(val)];
}

function x86MovRegImm32(reg: 'eax' | 'ecx' | 'edx' | 'ebx' | 'esi' | 'edi', val: number): number[] {
  const opMap = { eax: 0xb8, ecx: 0xb9, edx: 0xba, ebx: 0xbb, esi: 0xbe, edi: 0xbf } as const;
  return [opMap[reg], ...u32Bytes(val)];
}

function x86CallRel32(curVa: number, targetVa: number): number[] {
  return [0xe8, ...i32Bytes(targetVa - (curVa + 5))];
}

function x86JmpRel32(curVa: number, targetVa: number): number[] {
  return [0xe9, ...i32Bytes(targetVa - (curVa + 5))];
}

function x86JmpTableEax4(tableVa: number): number[] {
  return [0xff, 0x24, 0x85, ...u32Bytes(tableVa)];
}

function x86MovDsImm32(addrVa: number, imm: number): number[] {
  return [0xc7, 0x05, ...u32Bytes(addrVa), ...u32Bytes(imm)];
}

function writeText(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function writeJson(filePath: string, value: unknown): void {
  writeText(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function writeBin(filePath: string, data: Buffer): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, data);
}

function writeCodeAt(buf: Buffer, textBaseVa: number, va: number, bytes: readonly number[]): void {
  const off = va - textBaseVa;
  for (let i = 0; i < bytes.length; i++) {
    buf[off + i] = bytes[i]! & 0xff;
  }
}

function writeCStringAt(buf: Buffer, baseVa: number, va: number, text: string): number {
  const off = va - baseVa;
  const encoded = Buffer.from(text, 'ascii');
  encoded.copy(buf, off);
  buf[off + encoded.length] = 0;
  return va;
}

function lineOf(content: string, needle: string): number {
  const lines = content.split('\n');
  const idx = lines.findIndex((line) => line.includes(needle));
  if (idx < 0) throw new Error(`Needle not found in synthetic fixture: ${needle}`);
  return idx + 1;
}

let rootTmp = '';
let missingExternalDir = '';

function cleanEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Prevent any implicit fallback to real external directories or host env denylist.
  env['REDIVIVUS_DIR'] = join(missingExternalDir, 'no-ref');
  env['D2_DATA_DIR'] = join(missingExternalDir, 'no-d2-data');
  delete env['REF_AUDIT_PII_DENYLIST'];
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      env[k] = v;
    }
  }
  return env;
}

function runPython(
  scriptPath: string,
  args: readonly string[],
  extraEnv?: Record<string, string>,
): CmdResult {
  const res = spawnSync('python3', [scriptPath, ...args], {
    cwd: rootTmp,
    env: cleanEnv(extraEnv),
    encoding: 'utf8',
    timeout: 30_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function runHarness(name: string, pythonSource: string): Record<string, unknown> {
  const harnessPath = join(rootTmp, 'harnesses', `${name}.py`);
  writeText(harnessPath, pythonSource);
  const res = runPython(harnessPath, []);
  expect(res.status, `Harness ${name} failed:\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`).toBe(0);
  return JSON.parse(res.stdout) as Record<string, unknown>;
}

beforeAll(() => {
  rootTmp = mkdtempSync(join(tmpdir(), 'd2w-ref-audit-'));
  missingExternalDir = join(rootTmp, '__absent_external__');
});

afterAll(() => {
  if (rootTmp && existsSync(rootTmp)) {
    rmSync(rootTmp, { recursive: true, force: true });
  }
});

// ============================================================================
// Group 1: pe_util.py — PE32, objdump caching, path/ns helpers, x86 features
// ============================================================================
describe('Group 1: pe_util.py', () => {
  it('parses synthetic PE32, maps sections/tables/trampolines, resolves DLLs case-insensitively, normalizes paths & namespaces, caches/invalidates objdump, and extracts x86 features', () => {
    const dir = join(rootTmp, 'g1');
    const dllDir = join(dir, 'dlls');
    const imageBase = 0x10000000;
    const textVa = imageBase + 0x1000;
    const rdataVa = imageBase + 0x2000;
    const relocVa = imageBase + 0x3000;

    const text = Buffer.alloc(0x200, 0xcc);
    const rdata = Buffer.alloc(0x200, 0x00);
    const reloc = Buffer.alloc(0x200, 0x00);

    // .rdata strings (incl. raw PE backslashes before T and a: \Town\a1q2.cpp)
    const strMonAi = writeCStringAt(rdata, rdataVa, rdataVa + 0x00, '..\\Source\\D2Game\\MONSTER\\MonsterAI.cpp');
    const strTownA1Q2 = writeCStringAt(rdata, rdataVa, rdataVa + 0x40, 'd:\\diablo2\\Diablo2\\Source\\D2Game/Town/a1q2.cpp');
    const strWinSkipZero = writeCStringAt(rdata, rdataVa, rdataVa + 0x80, '..\\Source\\D2Game\\Skills\\SkillCalc.cpp');
    const strDiag = writeCStringAt(rdata, rdataVa, rdataVa + 0xb0, 'DiagTokenAlpha');
    const strShort = writeCStringAt(rdata, rdataVa, rdataVa + 0xc4, 'Hi');
    const strNonPrint = rdataVa + 0xc8;
    Buffer.from([0x41, 0x01, 0x42, 0x00]).copy(rdata, 0xc8);

    // Dispatch table at rdataVa + 0x100: 2 rows, stride 16, ptrOffsets [4, 8, 12]
    const dispVa = rdataVa + 0x100;
    rdata.writeUInt32LE(0x00000001, 0x100 + 0);
    rdata.writeUInt32LE(0x00000000, 0x100 + 4);
    rdata.writeUInt32LE(textVa + 0x00, 0x100 + 8);
    rdata.writeUInt32LE(textVa + 0x80, 0x100 + 12);
    rdata.writeUInt32LE(0x00000002, 0x110 + 0);
    rdata.writeUInt32LE(textVa + 0x90, 0x110 + 4);
    rdata.writeUInt32LE(0x00000000, 0x110 + 8);
    rdata.writeUInt32LE(0x00000000, 0x110 + 12);

    // SCmd table at rdataVa + 0x140: 3 rows of 12-byte <IiI (incl. signed -1)
    const scmdVa = rdataVa + 0x140;
    rdata.writeUInt32LE(textVa + 0x80, 0x140 + 0);
    rdata.writeInt32LE(1, 0x140 + 4);
    rdata.writeUInt32LE(0, 0x140 + 8);
    rdata.writeUInt32LE(textVa + 0x80, 0x14c + 0);
    rdata.writeInt32LE(-1, 0x14c + 4);
    rdata.writeUInt32LE(textVa + 0x90, 0x14c + 8);
    rdata.writeUInt32LE(0, 0x158 + 0);
    rdata.writeInt32LE(4, 0x158 + 4);
    rdata.writeUInt32LE(0, 0x158 + 8);

    // Jump table address in .rdata for switch hint
    const jmpTblVa = rdataVa + 0x180;

    // Function at textVa + 0x00: exercises reversed-push, zero-skip, Fog __fastcall, constants, call, switch
    const fnCallTarget = textVa + 0x90;
    const fnBytes: number[] = [];
    const cur = (): number => textVa + fnBytes.length;
    // 1. Live-style reversed push: push 0x0; push 0x229; push <MonsterAI.cpp>
    fnBytes.push(0x6a, 0x00);
    fnBytes.push(...x86PushImm32(0x229));
    fnBytes.push(...x86PushImm32(strMonAi));
    fnBytes.push(...x86CallRel32(cur(), fnCallTarget));
    // 2. Fog __fastcall no-space comma: mov edx,0x65; mov ecx,<Town/a1q2.cpp>
    fnBytes.push(...x86MovRegImm32('edx', 0x65));
    fnBytes.push(...x86MovRegImm32('ecx', strTownA1Q2));
    fnBytes.push(...x86CallRel32(cur(), fnCallTarget));
    // 3. Reversed push with push 0x0 immediately before string (must skip 0 and take 0x14d at -2)
    fnBytes.push(...x86PushImm32(0x14d));
    fnBytes.push(0x6a, 0x00);
    fnBytes.push(...x86PushImm32(strWinSkipZero));
    // 4. Non-source diagnostic string
    fnBytes.push(...x86PushImm32(strDiag));
    // 5. Nontrivial & filtered constants
    fnBytes.push(...x86MovRegImm32('eax', 0x12345)); // keep
    fnBytes.push(...x86PushImm32(0x100)); // 256 -> keep
    fnBytes.push(...x86PushImm32(0xff)); // 255 -> filter
    fnBytes.push(...x86PushImm32(0xffffffff)); // -1 -> filter
    fnBytes.push(...x86PushImm32(0xbb40e64e)); // DEFAULT_SECURITY_COOKIE -> filter
    fnBytes.push(...x86MovRegImm32('ebx', textVa + 0x80)); // mapped VA -> filter
    fnBytes.push(...x86MovRegImm32('esi', rdataVa + 0x100)); // mapped VA -> filter
    // 6. Indirect switch jump (displacement inside [...] must NOT leak into constants)
    fnBytes.push(...x86JmpTableEax4(jmpTblVa));
    fnBytes.push(0xc3);
    writeCodeAt(text, textVa, textVa, fnBytes);

    // Trampoline & ret helpers
    const retVa = textVa + 0x80;
    writeCodeAt(text, textVa, retVa, [0xc3]);

    const target1Va = textVa + 0x90;
    writeCodeAt(text, textVa, target1Va, [...x86MovRegImm32('eax', 0x777), 0xc3]);

    const target2Va = textVa + 0xa0;
    writeCodeAt(text, textVa, target2Va, [...x86MovRegImm32('eax', 0x888), 0xc3]);

    // 56 8b f0 e8 <rel32> -> target1Va
    const trampCallVa = textVa + 0xb0;
    writeCodeAt(text, textVa, trampCallVa, [
      0x56,
      0x8b,
      0xf0,
      ...x86CallRel32(trampCallVa + 3, target1Va),
      0xc3,
    ]);

    // e9 <rel32> -> target2Va
    const trampJmpVa = textVa + 0xc0;
    writeCodeAt(text, textVa, trampJmpVa, x86JmpRel32(trampJmpVa, target2Va));

    // c7 05 e8 20 00 10 01 00 00 00 (contains 0xe8 inside disp32, MUST return None!)
    const nonTrampC7Va = textVa + 0xd0;
    writeCodeAt(text, textVa, nonTrampC7Va, [...x86MovDsImm32(rdataVa + 0xe8, 1), 0xc3]);

    // e9 jumping outside code section (into .rdata) -> MUST return None
    const badTrampDataVa = textVa + 0xe0;
    writeCodeAt(text, textVa, badTrampDataVa, x86JmpRel32(badTrampDataVa, rdataVa));

    const peBuf = buildPe32(imageBase, [
      { name: '.text', rva: 0x1000, data: text, characteristics: SCN_TEXT, virtualSize: 0x180 },
      { name: '.rdata', rva: 0x2000, data: rdata, characteristics: SCN_RDATA, virtualSize: 0x200 },
      { name: '.reloc', rva: 0x3000, data: reloc, characteristics: SCN_RELOC, virtualSize: 0x200 },
    ]);
    const dllPath = join(dllDir, 'D2sound.dll');
    writeBin(dllPath, peBuf);

    // Second PE for cache invalidation test (strictly different file size + different immediate 0x99999)
    const textV2 = Buffer.alloc(0x600, 0xcc);
    writeCodeAt(textV2, textVa, textVa, [...x86MovRegImm32('eax', 0x99999), 0xc3]);
    const peBufV2 = buildPe32(imageBase, [
      { name: '.text', rva: 0x1000, data: textV2, characteristics: SCN_TEXT, virtualSize: 0x500 },
      { name: '.rdata', rva: 0x2000, data: rdata, characteristics: SCN_RDATA, virtualSize: 0x200 },
    ]);
    expect(peBufV2.length).not.toBe(peBuf.length);
    const dllPathV2 = join(dir, 'v2.dll');
    writeBin(dllPathV2, peBufV2);

    // Same-size modified PE (different opcode 0x55555, matched against peBufV2 size)
    const textV3 = Buffer.alloc(0x600, 0xcc);
    writeCodeAt(textV3, textVa, textVa, [...x86MovRegImm32('eax', 0x55555), 0xc3]);
    const peBufV3 = buildPe32(imageBase, [
      { name: '.text', rva: 0x1000, data: textV3, characteristics: SCN_TEXT, virtualSize: 0x500 },
      { name: '.rdata', rva: 0x2000, data: rdata, characteristics: SCN_RDATA, virtualSize: 0x200 },
    ]);
    expect(peBufV3.length).toBe(peBufV2.length);
    const dllPathV3 = join(dir, 'v3.dll');
    writeBin(dllPathV3, peBufV3);

    const badPePath = join(dir, 'bad.dll');
    writeText(badPePath, 'NOT_A_PE_FILE');

    const cachePath = join(dir, 'cache', 'D2sound.dll.asm');

    const result = runHarness(
      'test_pe_util',
      `
import json, os, sys
from pathlib import Path
sys.path.insert(0, ${JSON.stringify(TOOLS_DIR)})
import pe_util

dll_dir = Path(${JSON.stringify(dllDir)})
resolved = pe_util.resolve_dll_path(dll_dir, "D2Sound.dll")

missing_file_err = False
try:
    pe_util.resolve_dll_path(dll_dir, "NoSuch.dll")
except FileNotFoundError:
    missing_file_err = True

missing_dir_err = False
try:
    pe_util.resolve_dll_path(dll_dir / "absent", "D2Game.dll")
except FileNotFoundError:
    missing_dir_err = True

bad_pe_err = False
try:
    pe_util.PeImage(Path(${JSON.stringify(badPePath)}))
except ValueError:
    bad_pe_err = True

pe = pe_util.PeImage(resolved)
disp = pe.read_dispatch_table(${dispVa}, 16, 2, [4, 8, 12])
scmd = pe.read_scmd_table(${scmdVa}, 3)

# Disassemble + cache + invalidation
cache_path = Path(${JSON.stringify(cachePath)})
insns1 = pe_util.disassemble_dll_once(resolved, cache_path=cache_path)
meta_line1 = cache_path.read_text(encoding="utf-8").splitlines()[0]
meta1 = json.loads(meta_line1.removeprefix("# meta:").strip())

fn_slice = pe_util.slice_function_insns(insns1, ${textVa}, ${fnBytes.length})
feats = pe_util.extract_x86_features(fn_slice, pe)

# Verify 2-col and 3-col objdump parsing + comment skipping
parsed_mixed = pe_util.parse_objdump_text(
    '# meta: {"path": "x", "size": 1, "mtime_ns": 1}\\n'
    '10001000:\\t6a 00                \\tpush   0x0 # trailing\\n'
    '10001002:\\tmov    edx,0x65 <sym>\\n'
)

# Cache invalidation 1: change DLL size while pinning identical mtime_ns
orig_st = resolved.stat()
cache_dll = Path(${JSON.stringify(join(dir, 'mutable.dll'))})
cache_dll.write_bytes(resolved.read_bytes())
os.utime(cache_dll, ns=(orig_st.st_atime_ns, orig_st.st_mtime_ns))
mut_cache = Path(${JSON.stringify(join(dir, 'cache', 'mutable.asm'))})
pe_util.disassemble_dll_once(cache_dll, cache_path=mut_cache)
cache_dll.write_bytes(Path(${JSON.stringify(dllPathV2)}).read_bytes())
os.utime(cache_dll, ns=(orig_st.st_atime_ns, orig_st.st_mtime_ns))
insns_v2 = pe_util.disassemble_dll_once(cache_dll, cache_path=mut_cache)

# Cache invalidation 2: same size, different content + newer mtime_ns
cache_dll.write_bytes(Path(${JSON.stringify(dllPathV3)}).read_bytes())
os.utime(cache_dll, ns=(orig_st.st_atime_ns, orig_st.st_mtime_ns + 5_000_000))
insns_v3 = pe_util.disassemble_dll_once(cache_dll, cache_path=mut_cache)

out = {
    "resolvedName": resolved.name,
    "missingFileErr": missing_file_err,
    "missingDirErr": missing_dir_err,
    "badPeErr": bad_pe_err,
    "imageBase": pe.image_base,
    "sectionNames": [s.name for s in pe.sections],
    "vaOffText": pe.va_to_offset(${textVa}),
    "vaOffTextPastVsize": pe.va_to_offset(${textVa + 0x190}),
    "vaOffUnmapped": pe.va_to_offset(0x00401000),
    "inCodeText": pe.in_code_section(${textVa}),
    "inCodeRdata": pe.in_code_section(${rdataVa}),
    "inCodeReloc": pe.in_code_section(${relocVa}),
    "inDataRdata": pe.in_data_section(${rdataVa}),
    "inDataText": pe.in_data_section(${textVa}),
    "inDataReloc": pe.in_data_section(${relocVa}),
    "cstrMonAi": pe.read_cstring(${strMonAi}),
    "cstrShortMin4": pe.read_cstring(${strShort}, min_len=4),
    "cstrNonPrint": pe.read_cstring(${strNonPrint}),
    "cstrUnmapped": pe.read_cstring(0x00401000),
    "disp": [{str(k): v for k, v in r.items()} for r in disp],
    "scmd": [list(t) for t in scmd],
    "isRetTrue": pe.is_single_byte_ret(${retVa}),
    "isRetFalse": pe.is_single_byte_ret(${target1Va}),
    "isRetZero": pe.is_single_byte_ret(0),
    "brCall": pe.resolve_branch_target(${trampCallVa}),
    "brJmp": pe.resolve_branch_target(${trampJmpVa}),
    "brRet": pe.resolve_branch_target(${retVa}),
    "brC7": pe.resolve_branch_target(${nonTrampC7Va}),
    "brData": pe.resolve_branch_target(${badTrampDataVa}),
    "normPaths": [
        pe_util.norm_source_path(r"..\\Source\\D2Game\\MONSTER\\MonsterAI.cpp"),
        pe_util.norm_source_path(r".\\MONSTER\\MonsterAI.cpp"),
        pe_util.norm_source_path(r"d:\\diablo2\\Diablo2\\Source\\D2Game/MONSTER/MonsterAI.cpp"),
        pe_util.norm_source_path(r"..\\..\\Source\\D2Game\\MONSTER\\MonsterAI.cpp"),
        pe_util.norm_source_path(r"SOURCE\\D2HELL\\Src\\Archive.cpp"),
        pe_util.norm_source_path(r"..\\Source\\D2Game\\Town\\a1q2.cpp"),
    ],
    "collapseNs": [
        pe_util.collapse_dup_ns("D2Game::Monsters::Monsters::Umod"),
        pe_util.collapse_dup_ns("A::B::B::B::C"),
        pe_util.collapse_dup_ns("A::B::A"),
        pe_util.collapse_dup_ns(""),
    ],
    "metaLineStarts": meta_line1.startswith("# meta:"),
    "metaKeys": sorted(meta1.keys()),
    "metaSize": meta1["size"],
    "actualSize": orig_st.st_size,
    "parsedMixed": [list(x) for x in parsed_mixed],
    "feats": {
        "strings": feats["strings"],
        "sourceAssertions": [list(x) for x in feats["sourceAssertions"]],
        "constants": feats["constants"],
        "callCount": feats["callCount"],
        "switchHintCount": feats["switchHintCount"],
    },
    "v2FirstInsn": insns_v2[0][1] if insns_v2 else "",
    "v3FirstInsn": insns_v3[0][1] if insns_v3 else "",
}
print(json.dumps(out))
`,
    );

    expect(result['resolvedName']).toBe('D2sound.dll');
    expect(result['missingFileErr']).toBe(true);
    expect(result['missingDirErr']).toBe(true);
    expect(result['badPeErr']).toBe(true);
    expect(result['imageBase']).toBe(imageBase);
    expect(result['sectionNames']).toEqual(['.text', '.rdata', '.reloc']);

    expect(result['vaOffText']).toBe(0x200);
    expect(result['vaOffTextPastVsize']).toBeNull();
    expect(result['vaOffUnmapped']).toBeNull();

    expect(result['inCodeText']).toBe(true);
    expect(result['inCodeRdata']).toBe(false);
    expect(result['inCodeReloc']).toBe(false);
    expect(result['inDataRdata']).toBe(true);
    expect(result['inDataText']).toBe(false);
    expect(result['inDataReloc']).toBe(false);

    expect(result['cstrMonAi']).toBe('..\\Source\\D2Game\\MONSTER\\MonsterAI.cpp');
    expect(result['cstrShortMin4']).toBeNull();
    expect(result['cstrNonPrint']).toBeNull();
    expect(result['cstrUnmapped']).toBeNull();

    expect(result['disp']).toEqual([
      { '4': 0, '8': textVa, '12': retVa },
      { '4': target1Va, '8': 0, '12': 0 },
    ]);
    expect(result['scmd']).toEqual([
      [retVa, 1, 0],
      [retVa, -1, target1Va],
      [0, 4, 0],
    ]);

    expect(result['isRetTrue']).toBe(true);
    expect(result['isRetFalse']).toBe(false);
    expect(result['isRetZero']).toBe(false);

    expect(result['brCall']).toBe(target1Va);
    expect(result['brJmp']).toBe(target2Va);
    expect(result['brRet']).toBeNull();
    expect(result['brC7']).toBeNull();
    expect(result['brData']).toBeNull();

    expect(result['normPaths']).toEqual([
      'monster/monsterai.cpp',
      'monster/monsterai.cpp',
      'monster/monsterai.cpp',
      'monster/monsterai.cpp',
      'src/archive.cpp',
      'town/a1q2.cpp',
    ]);

    expect(result['collapseNs']).toEqual([
      'D2Game::Monsters::Umod',
      'A::B::C',
      'A::B::A',
      '',
    ]);

    expect(result['metaLineStarts']).toBe(true);
    expect(result['metaKeys']).toEqual(['mtime_ns', 'path', 'size']);
    expect(result['metaSize']).toBe(result['actualSize']);

    expect(result['parsedMixed']).toEqual([
      [0x10001000, 'push 0x0'],
      [0x10001002, 'mov edx,0x65'],
    ]);

    const feats = result['feats'] as {
      strings: string[];
      sourceAssertions: Array<[string, number]>;
      constants: number[];
      callCount: number;
      switchHintCount: number;
    };
    expect(feats.sourceAssertions).toEqual([
      ['monster/monsterai.cpp', 0x229],
      ['skills/skillcalc.cpp', 0x14d],
      ['town/a1q2.cpp', 0x65],
    ]);
    expect(feats.strings).toContain('diagtokenalpha');
    expect(feats.strings).toContain('monster/monsterai.cpp');
    expect(feats.strings).toContain('town/a1q2.cpp');
    expect(feats.constants).toContain(0x12345);
    expect(feats.constants).toContain(0x100);
    for (const filtered of [0, 0x65, 0xff, 0xffffffff, 0xbb40e64e, retVa, dispVa, jmpTblVa, target1Va]) {
      expect(feats.constants, `constant 0x${filtered.toString(16)} should be filtered`).not.toContain(filtered);
    }
    expect(feats.callCount).toBe(2);
    expect(feats.switchHintCount).toBe(1);

    expect(String(result['v2FirstInsn']).toLowerCase()).toContain('99999');
    expect(String(result['v3FirstInsn']).toLowerCase()).toContain('55555');
  });
});

// ============================================================================
// Group 2: build_ref_index.py — L0 indexer
// ============================================================================
describe('Group 2: build_ref_index.py', () => {
  let refDir = '';
  let indexJson: {
    schema: string;
    pinnedCommit: string;
    modules: string[];
    filesWithoutMap: string[];
    functions: Record<string, {
      module: string;
      address: string;
      name: string;
      namespace: string;
      qualifiedName: string;
      file: string;
      startLine: number | null;
      endLine: number | null;
      paramStorage: unknown[];
      usedTypes: string[];
      calledFunctions: string[];
      referencedFunctions: string[];
      ambiguousCallees: string[];
      strings: string[];
      sourceAssertions: Array<[string, number]>;
      constants: number[];
      switchCases: number[];
    }>;
    dispatchTables: Record<string, {
      guard: string;
      file: string;
      count: number;
      pointerOffsets: number[];
      baseAddressOverride?: string | null;
      countOverride?: number | null;
      prefixMatchWithZeroTail?: boolean;
      rows: Array<{ index: number; fields: Record<string, string | null> }>;
    }>;
    scmdTable: Array<{
      opcode: number;
      opcodeHex: string;
      name: string;
      expectedSize: number | null;
      handler: string | null;
      unitHandler: string | null;
      tsvName: string;
      tsvEvidence: string;
      isSystem: boolean;
      tableConflict: boolean;
    }>;
    structSizes: Record<string, number>;
  };

  let itemStatsInlineSrc = '';
  let unitsInlineSrc = '';
  let movedUniqueInlineSrc = '';
  let aiUtilSrc = '';
  let scmdSrc = '';
  let monstersSrc = '';
  let actualHead = '';

  beforeAll(() => {
    const dir = join(rootTmp, 'g2');
    refDir = join(dir, 'ref');
    mkdirSync(refDir, { recursive: true });

    // Initialize git repo with a commit SHA guaranteed != PINNED_REF.json pinnedCommit
    const gitEnv = cleanEnv({
      GIT_AUTHOR_NAME: 'troytt',
      GIT_AUTHOR_EMAIL: 'troytt@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'troytt',
      GIT_COMMITTER_EMAIL: 'troytt@users.noreply.github.com',
    });
    spawnSync('git', ['init', '-q'], { cwd: refDir, env: gitEnv });
    spawnSync('git', ['commit', '-q', '--allow-empty', '-m', 'synthetic ref'], {
      cwd: refDir,
      env: gitEnv,
    });
    actualHead = (spawnSync('git', ['rev-parse', 'HEAD'], { cwd: refDir, encoding: 'utf8' }).stdout ?? '').trim();

    // --- D2Common: 4-step definedIn resolution ---
    itemStatsInlineSrc = [
      'namespace D2Common::DATATBLS::ItemStats {',
      '#ifndef D2_DEFINED_INLINE_00410010',
      '__attribute__((noinline)) inline int __fastcall StatLookup(int id) {',
      '  return id + 0x200;',
      '}',
      '#endif',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Common/DataTbls/ItemStats.inline.h'), itemStatsInlineSrc);

    movedUniqueInlineSrc = [
      'namespace D2Common::Skills {',
      'inline int __fastcall MovedSkillInline(int s) {',
      '  return s * 2;',
      '}',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Common/Skills/MovedUnique.inline.h'), movedUniqueInlineSrc);

    writeText(
      join(refDir, 'Source/D2Common/DataTbls/ItemStats.cpp'),
      'namespace D2Common::DATATBLS::ItemStats {\n// inline header only\n}\n',
    );
    writeJson(join(refDir, 'Source/D2Common/DataTbls/ItemStats.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Common/DataTbls/ItemStats.cpp',
      functions: [
        {
          name: 'StatLookup',
          address: '00410010',
          lines: [{ line: 1, address: '00410010' }],
          namespace: 'D2Common::DATATBLS::ItemStats',
          definedIn: 'D2Common/DATATBLS/ItemStats.inline.h', // step (a): missing Source/ + DATATBLS casing
        },
        {
          name: 'MovedSkillInline',
          address: '00410020',
          lines: [{ line: 1, address: '00410020' }],
          namespace: 'D2Common::Skills',
          definedIn: 'D2Common/OldDir/MovedUnique.inline.h', // step (c): unique (module, basename)
        },
      ],
    });

    unitsInlineSrc = [
      'namespace D2Common::Units {',
      'inline int __fastcall UnitGetKind(void * u) {',
      '  return u != nullptr ? 1 : 0;',
      '}',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Common/Units/Units.inline.h'), unitsInlineSrc);

    const unitsCppSrc = [
      'namespace D2Common::Units {',
      'int FallbackInCpp() {',
      '  return 7;',
      '}',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Common/Units/Units.cpp'), unitsCppSrc);
    writeJson(join(refDir, 'Source/D2Common/Units/Units.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Common/Units/Units.cpp',
      functions: [
        {
          name: 'UnitGetKind',
          address: '00410030',
          lines: [{ line: 1, address: '00410030' }],
          namespace: 'D2Common::Units',
          definedIn: 'D2Common/Units.inline.h', // step (b): moved subdir -> sibling of Units.cpp.map
        },
        {
          name: 'FallbackInCpp',
          address: '00410040',
          lines: [{ line: 1, address: '00410040' }],
          namespace: 'D2Common::Units',
          definedIn: 'D2Common/Missing/Gone.inline.h', // step (d): fallback to own .cpp
        },
      ],
    });

    // --- D2Headers: balanced-paren static_assert ---
    writeText(
      join(refDir, 'Source/D2Headers/SynthTypes.h'),
      [
        'struct Foo { int a[4]; };',
        'struct Bar { char b[11]; };',
        'struct Baz { int c[6]; };',
        'static_assert(sizeof(void*) != 4 || sizeof(::Foo) == 0x10 && sizeof(Bar) == 11, "32-bit layout");',
        'static_assert(sizeof(struct Baz) == 24);',
        'static_assert(sizeof(Foo) != sizeof(Bar));',
        'static_assert(sizeof(Foo) == sizeof(Foo));',
        'static_assert(sizeof(ARR) / sizeof(ARR[0]) == 9);',
        '',
      ].join('\n'),
    );

    // --- D2Game: mid-file namespace switch, #if-split header, callbacks, assertions, fn-local static table ---
    aiUtilSrc = [
      '#include "ShouldSkip/HeaderLit.h"',
      'namespace D2Game {',
      'void __fastcall MyCallback(void * pUnit, int arg) {',
      '  (void)pUnit;',
      '  (void)arg;',
      '}',
      '}',
      'namespace D2Game::Monster::AI::Alpha {',
      'int __fastcall CanSwitchAi(void * pUnit) {',
      '  return pUnit ? 1 : 0;',
      '}',
      'void __fastcall DupHelper() {',
      '}',
      '}',
      'namespace D2Game::Monster::AI::Beta {',
      'int __fastcall CanSwitchAi(void * pUnit) {',
      '  return pUnit ? 2 : 0;',
      '}',
      'void __fastcall DupHelper() {',
      '}',
      '}',
      'namespace D2Game::Monster::AI {',
      'void __fastcall VoidCalledFn() {}',
      'void __fastcall ShadowedLocal() {}',
      'void __fastcall ShadowedParam() {}',
      'void __fastcall AddrTakenCb() {}',
      '',
      'int __fastcall CheckAdjUnit(',
      '    ::SGAMEDATA * pGame,',
      '    int nMode)',
      '#if defined(SYNTH_ALT)',
      '#else',
      '#endif',
      '{',
      '  const char * trap = "brace } in string";',
      '  /* brace } in block comment */',
      '  return pGame && trap ? nMode : 0;',
      '}',
      '',
      'int __fastcall CallerFn(::SGAMEDATA * pGame, int ShadowedParam) {',
      '  int ShadowedLocal = 0x1234;',
      '  int smallVal = 42;',
      '  unsigned cookie = 0xBB40E64E;',
      '  unsigned neg = 0xFFFFFFFF;',
      '  (void)VoidCalledFn();',
      '  ConsumeVal(ShadowedLocal);',
      '  ConsumeVal(ShadowedParam);',
      '  Alpha::CanSwitchAi(pGame);',
      '  DupHelper();',
      '  UnindexedExternalFogHelper();',
      '  RunForEach(pGame, (pfnCb)MyCallback);',
      '  RegisterHook(&AddrTakenCb);',
      '  D2_FREE_POOL_AT(pGame, nullptr, ".\\\\MONSTER\\\\MonsterAI.cpp", 0x229);',
      '  CheckItemFlag(pGame, 4, 0x9c2, ".\\\\GAME\\\\SCmd.cpp");',
      '  const char * tag = "SynthDiagMarker";',
      '  switch (smallVal) {',
      '    case 0x10:',
      '    case 20:',
      '      return (int)(cookie ^ neg ^ (unsigned)(tag != nullptr));',
      '  }',
      '  return 0;',
      '}',
      '',
      'void __fastcall ForEach(int idx) {',
      '  static D2ForEachRow MonsterAiForEachTable[2] = {',
      '    {',
      '      /* .value = */ 0x1,',
      '      /* .pCallBack = */ nullptr',
      '    },',
      '    {',
      '      /* .value = */ 0x2,',
      '      /* .pCallBack = */ (fpMonsterAiForEach)&D2Game::Monster::AI::Alpha::CanSwitchAi',
      '    },',
      '  }; D2_STATIC_GUARD(MonsterAiForEachTable, "D2Game::Monster::AI::ForEach::MonsterAiForEachTable");',
      '  (void)idx;',
      '}',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Game/Monster/Ai/AiUtil.cpp'), aiUtilSrc);
    writeJson(join(refDir, 'Source/D2Game/Monster/Ai/AiUtil.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Game/Monster/Ai/AiUtil.cpp',
      functions: [
        { name: 'MyCallback', address: '00500010', lines: [{ line: 1, address: '00500010' }], namespace: 'D2Game' },
        { name: 'CanSwitchAi', address: '00500020', lines: [{ line: 1, address: '00500020' }], namespace: 'D2Game::Monster::AI::Alpha' },
        { name: 'DupHelper', address: '00500024', lines: [{ line: 1, address: '00500024' }], namespace: 'D2Game::Monster::AI::Alpha' },
        { name: 'CanSwitchAi', address: '00500030', lines: [{ line: 1, address: '00500030' }], namespace: 'D2Game::Monster::AI::Beta' },
        { name: 'DupHelper', address: '00500034', lines: [{ line: 1, address: '00500034' }], namespace: 'D2Game::Monster::AI::Beta' },
        { name: 'VoidCalledFn', address: '00500040', lines: [{ line: 1, address: '00500040' }], namespace: 'D2Game::Monster::AI' },
        { name: 'ShadowedLocal', address: '00500044', lines: [{ line: 1, address: '00500044' }], namespace: 'D2Game::Monster::AI' },
        { name: 'ShadowedParam', address: '00500048', lines: [{ line: 1, address: '00500048' }], namespace: 'D2Game::Monster::AI' },
        { name: 'AddrTakenCb', address: '0050004c', lines: [{ line: 1, address: '0050004c' }], namespace: 'D2Game::Monster::AI' },
        {
          name: 'CheckAdjUnit',
          address: '00500050',
          lines: [{ line: 1, address: '00500050' }],
          namespace: 'D2Game::Monster::AI',
          paramStorage: [['pGame', 'ECX:4'], ['nMode', 'EDX:4']],
        },
        {
          name: 'CallerFn',
          address: '00500100',
          lines: [{ line: 1, address: '00500100' }],
          namespace: 'D2Game::Monster::AI',
          calledFunctions: [
            'CallerFn', // self-loop -> MUST be stripped
            'CanSwitchAi', // disambiguated via Alpha::CanSwitchAi
            'DupHelper', // ambiguous (>= 2 candidates)
            'UnindexedExternalFogHelper', // 0 hits -> NOT in ambiguousCallees
          ],
          usedTypes: ['SGAMEDATA'],
          paramStorage: [['pGame', 'ECX:4'], ['ShadowedParam', 'EDX:4']],
        },
        {
          name: 'ForEach',
          address: '00500200',
          lines: [{ line: 1, address: '00500200' }],
          namespace: 'D2Game::Monster::AI',
        },
      ],
    });

    // --- D2Game/Monster/Monsters.cpp: doubled consecutive namespace segment collapse ---
    monstersSrc = [
      'namespace D2Game::Monsters::Umod {',
      'void __fastcall SynthUmodInit(void * u) {',
      '  (void)u;',
      '}',
      'fpUmodInit aUmodInitTable[2] = {',
      '  nullptr,',
      '  (fpUmodInit)&D2Game::Monsters::Monsters::Umod::SynthUmodInit,',
      '}; D2_GLOBAL_GUARD(aUmodInitTable, "D2Game::Monsters::Umod::aUmodInitTable");',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Game/Monster/Monsters.cpp'), monstersSrc);
    writeJson(join(refDir, 'Source/D2Game/Monster/Monsters.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Game/Monster/Monsters.cpp',
      functions: [
        {
          name: 'SynthUmodInit',
          address: '00500300',
          lines: [{ line: 1, address: '00500300' }],
          namespace: 'D2Game::Monsters::Monsters::Umod', // doubled consecutive segment
        },
      ],
    });

    // --- Source/globals/D2Game.cpp: duplicate pTimerMethods + nested fpFunctionExByType + trailing static_assert ---
    writeText(
      join(refDir, 'Source/globals/D2Game.cpp'),
      [
        'namespace D2Game::GAME::Event::Dispatch::Player {',
        'D2TimerTypeMethodsExStrc pTimerMethods = {',
        '  /* .fpFunctionExByType = */ {',
        '    (fpTimerEx)&D2Game::Player::WrongDecoyHandler,',
        '    nullptr,',
        '  }',
        '}; D2_GLOBAL_GUARD(pTimerMethods, "D2Game::GAME::Event::Dispatch::Player::pTimerMethods");',
        '}',
        'namespace D2Game::GAME::Event::Dispatch::Monster {',
        'D2TimerTypeMethodsExStrc pTimerMethods = {',
        '  /* .fpFunctionExByType = */ {',
        '    (fpTimerEx)&D2Game::Monsters::DispatchUModEvent,',
        '    nullptr,',
        '    &D2Game::Monster::MonsterMode::OnModeUpdate,',
        '  }',
        '}; D2_GLOBAL_GUARD(pTimerMethods, "D2Game::GAME::Event::Dispatch::Monster::pTimerMethods"); static_assert(1 == 1, "trailing");',
        '}',
        '',
      ].join('\n'),
    );

    // --- D2Game/Skills/SkillItem.cpp: ITEMSPELLFUNCS vs ITEMSPELLFUNCS_SIZE ---
    writeText(
      join(refDir, 'Source/D2Game/Skills/SkillItem.cpp'),
      [
        'namespace D2Game::SKILLS::SkillItem {',
        'static D2ItemSpellStrc ITEMSPELLFUNCS[2] = {',
        '  { /* .pSpellInit = */ nullptr, /* .pSpellDestroy = */ nullptr },',
        '  { /* .pSpellInit = */ &D2Game::SKILLS::SkillItem::InitSpell, /* .pSpellDestroy = */ nullptr }',
        '}; D2_STATIC_GUARD(ITEMSPELLFUNCS, "ITEMSPELLFUNCS");',
        'static int ITEMSPELLFUNCS_SIZE[] = { 99 }; D2_STATIC_GUARD(ITEMSPELLFUNCS_SIZE, "ITEMSPELLFUNCS_SIZE");',
        '}',
        '',
      ].join('\n'),
    );
    writeJson(join(refDir, 'Source/D2Game/Skills/SkillItem.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Game/Skills/SkillItem.cpp',
      functions: [],
    });

    // --- D2Game/Skills/SkillsServer.cpp: ITEMSTATCOST_ITEMEVENTFUNC (itemEventCallbacksTable) ---
    writeText(
      join(refDir, 'Source/D2Game/Skills/SkillsServer.cpp'),
      [
        'namespace D2Game::SKILLS::SkillsServer {',
        'static void* SKILLSRVSTFUNCS[1] = { nullptr }; D2_STATIC_GUARD(SKILLSRVSTFUNCS, "SKILLSRVSTFUNCS");',
        'static void* SKILLSRVDOFUNCS[1] = { nullptr }; D2_STATIC_GUARD(SKILLSRVDOFUNCS, "SKILLSRVDOFUNCS");',
        'void D2SetAuraEvent() {',
        '  static void* ITEMSTATCOST_ITEMEVENTFUNC[2] = {',
        '    nullptr,',
        '    &D2Game::SKILLS::SkillsServer::OnSynthItemEvent,',
        '  }; D2_STATIC_GUARD(ITEMSTATCOST_ITEMEVENTFUNC, "D2Game::SKILLS::SkillsServer::D2SetAuraEvent::ITEMSTATCOST_ITEMEVENTFUNC");',
        '}',
        '}',
        '',
      ].join('\n'),
    );
    writeJson(join(refDir, 'Source/D2Game/Skills/SkillsServer.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Game/Skills/SkillsServer.cpp',
      functions: [],
    });

    // --- D2Client: SCmd.cpp (3-field table, SCmdConnectionState, no-cc GetSkillsCount, mid-file ns switch) ---
    scmdSrc = [
      'namespace D2Client::GAME::SCmd {',
      'void __fastcall ReceiveIgnoreShared3(void * p) { (void)p; }',
      'void __fastcall SCmdUnitVar(void * u, void * p) { (void)u; (void)p; }',
      'void __fastcall SCmdDirectTwo(void * p) { (void)p; }',
      'int GetSkillsCount() {',
      '  return 42;',
      '}',
      'static void sDownloadSave(char * pBytes) {',
      '  (void)pBytes;',
      '}',
      'static void HandleConnRefused(unsigned char * pBytes) {',
      '  (void)pBytes;',
      '}',
      'static D2SCmdEntry NET_D2GS_CLIENT_INCOMING[] = {',
      '  /* [0x00] SCMD_INIT */ {',
      '    /* .fpIncomingHandler = */ &D2Client::GAME::SCmd::ReceiveIgnoreShared3,',
      '    /* .nExpectedSize = */ 0x1,',
      '    /* .fpIncomingHandlerUnit = */ nullptr',
      '  },',
      '  /* [0x01] SCMD_UNIT_VAR */ {',
      '    /* .fpIncomingHandler = */ &D2Client::GAME::SCmd::ReceiveIgnoreShared3,',
      '    /* .nExpectedSize = */ -0x1,',
      '    /* .fpIncomingHandlerUnit = */ (fpUnit)&D2Client::GAME::SCmd::SCmdUnitVar',
      '  },',
      '  /* [0x02] SCMD_COMMENT_MISMATCH */ {',
      '    /* .fpIncomingHandler = */ &D2Client::GAME::SCmd::SCmdDirectTwo,',
      '    /* .nExpectedSize = */ 0x9,',
      '    /* .fpIncomingHandlerUnit = */ nullptr',
      '  },',
      '  /* [0x03] */ {',
      '    /* .fpIncomingHandler = */ nullptr,',
      '    /* .nExpectedSize = */ 0x4,',
      '    /* .fpIncomingHandlerUnit = */ nullptr',
      '  },',
      '  /* [0x09] SCMD_WRONG_IDX */ {',
      '    /* .fpIncomingHandler = */ &D2Client::GAME::SCmd::SCmdDirectTwo,',
      '    /* .nExpectedSize = */ 0x2,',
      '    /* .fpIncomingHandlerUnit = */ nullptr',
      '  },',
      '  {',
      '    /* .fpIncomingHandler = */ &D2Client::GAME::SCmd::SCmdDirectTwo,',
      '    /* .nExpectedSize = */ 0x3,',
      '    /* .fpIncomingHandlerUnit = */ nullptr',
      '  },',
      '  /* [0x06] SCMD_MISSING_TSV */ {',
      '    /* .fpIncomingHandler = */ &D2Client::GAME::SCmd::SCmdDirectTwo,',
      '    /* .nExpectedSize = */ 0x5,',
      '    /* .fpIncomingHandlerUnit = */ nullptr',
      '  }',
      '}; D2_STATIC_GUARD(NET_D2GS_CLIENT_INCOMING, "NET_D2GS_CLIENT_INCOMING"); static_assert(1 == 1, "scmd");',
      'void __fastcall SCmdConnectionState(unsigned char * pBytes, unsigned int nSize) {',
      '  if (nSize == 0xffffffff) return;',
      '  switch (*pBytes) {',
      '    case 0xaf:',
      '      gConnected = 1;',
      '      return;',
      '    case 0xb0:',
      '      gConnected = 0;',
      '      return;',
      '    case 0xb3:',
      '      sDownloadSave((char*)pBytes);',
      '      return;',
      '    case 0xb4:',
      '      HandleConnRefused(pBytes);',
      '      return;',
      '  }',
      '}',
      '}',
      'namespace D2Game::Save {',
      'int SaveChunkHelper(int n) {',
      '  return n + 1;',
      '}',
      '}',
      '',
    ].join('\n');
    writeText(join(refDir, 'Source/D2Client/Game/SCmd.cpp'), scmdSrc);
    writeJson(join(refDir, 'Source/D2Client/Game/SCmd.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Client/Game/SCmd.cpp',
      functions: [
        { name: 'ReceiveIgnoreShared3', address: '00450010', lines: [{ line: 1, address: '00450010' }], namespace: 'D2Client::GAME::SCmd' },
        { name: 'SCmdUnitVar', address: '00450020', lines: [{ line: 1, address: '00450020' }], namespace: 'D2Client::GAME::SCmd' },
        { name: 'SCmdDirectTwo', address: '00450030', lines: [{ line: 1, address: '00450030' }], namespace: 'D2Client::GAME::SCmd' },
        // Optional keys intentionally omitted (no calledFunctions, no usedTypes, no paramStorage)
        { name: 'GetSkillsCount', address: '00450040', lines: [{ line: 1, address: '00450040' }], namespace: 'D2Client::GAME::SCmd' },
        { name: 'sDownloadSave', address: '00450050', lines: [{ line: 1, address: '00450050' }], namespace: 'D2Client::GAME::SCmd' },
        { name: 'HandleConnRefused', address: '00450060', lines: [{ line: 1, address: '00450060' }], namespace: 'D2Client::GAME::SCmd' },
        { name: 'SCmdConnectionState', address: '00450070', lines: [{ line: 1, address: '00450070' }], namespace: 'D2Client::GAME::SCmd' },
        { name: 'SaveChunkHelper', address: '00450080', lines: [{ line: 1, address: '00450080' }], namespace: 'D2Game::Save' },
      ],
    });

    // Source file WITHOUT .cpp.map -> must be listed in filesWithoutMap[]
    writeText(join(refDir, 'Source/D2Client/Warden/NoMapSample.cpp'), 'void noop() {}\n');

    // docs/packet-ids.tsv with # comments and blank line
    writeText(
      join(refDir, 'docs/packet-ids.tsv'),
      [
        '# Packet ID cross-reference table',
        '#   indented comment line',
        '',
        'direction\tid\tname\tsource\tagrees\tevidence',
        'server\t0x00\tSCMD_INIT\tD2R\tyes\tinit done',
        'server\t0x01\tSCMD_UNIT_VAR\tD2R\tyes\tunit varlen',
        'server\t0x02\tSCMD_TSV_DIFFERENT\tD2R\tyes\tmismatch test',
        'server\t0x03\t\tnone\tn/a\tunnamed null slot',
        'server\t0x04\tSCMD_WRONG_IDX\tD2R\tyes\tindex mismatch test',
        'server\t0x05\tSCMD_NO_COMMENT\tD2R\tyes\tno row header comment',
        'server\t0xAF\tD2SRVSYS_CONNECT\tD2R\tyes\tconnect flag',
        'server\t0xB0\tD2SRVSYS_DISCONNECT\tD2R\tyes\tdisconnect flag',
        'server\t0xB1\t\tnone\tn/a\tno case',
        'server\t0xB2\tD2SRVSYS_JOIN\tD2R\tyes\tno case',
        'server\t0xB3\tD2SRVSYS_OPENSAVE\tD2R\tyes\tsDownloadSave',
        'server\t0xB4\tD2SRVSYS_ERROR\tD2R\tyes\tHandleConnRefused',
        'client\t0x00\tCCMD_IGNORED\tD2R\tyes\tmust not appear in scmdTable',
        '',
      ].join('\n'),
    );

    const outPath = join(dir, 'ref-index.json');
    const ok = runPython(BUILD_INDEX_PY, [
      '--ref-dir',
      refDir,
      '--out',
      outPath,
      '--pin-file',
      PIN_FILE,
      '--modules',
      'D2Game,D2Common,D2Client',
      '--allow-unpinned',
    ]);
    expect(ok.status, `build_ref_index failed:\n${ok.stderr}`).toBe(0);
    indexJson = JSON.parse(readFileSync(outPath, 'utf8')) as typeof indexJson;
  });

  it('rejects unpinned git SHA with exit 2 unless --allow-unpinned is given', () => {
    const outPath = join(rootTmp, 'g2', 'should-not-exist.json');
    const res = runPython(BUILD_INDEX_PY, [
      '--ref-dir',
      refDir,
      '--out',
      outPath,
      '--pin-file',
      PIN_FILE,
      '--modules',
      'D2Game',
    ]);
    expect(res.status).toBe(2);
    expect(existsSync(outPath)).toBe(false);
    expect(indexJson.schema).toBe('d2w-ref-index-v1');
    expect([actualHead, 'unpinned']).toContain(indexJson.pinnedCommit);
  });

  it('resolves 4-step definedIn, handles omitted optional .cpp.map keys, and populates filesWithoutMap', () => {
    expect(indexJson.filesWithoutMap).toEqual(['Source/D2Client/Warden/NoMapSample.cpp']);

    const statLookup = indexJson.functions['D2Common:00410010']!;
    expect(statLookup.file).toBe('Source/D2Common/DataTbls/ItemStats.inline.h');
    expect(statLookup.startLine).toBe(lineOf(itemStatsInlineSrc, 'StatLookup'));
    expect(statLookup.endLine).toBe(lineOf(itemStatsInlineSrc, 'return id + 0x200;') + 1);

    const movedUnique = indexJson.functions['D2Common:00410020']!;
    expect(movedUnique.file).toBe('Source/D2Common/Skills/MovedUnique.inline.h');
    expect(movedUnique.startLine).toBe(lineOf(movedUniqueInlineSrc, 'MovedSkillInline'));

    const unitKind = indexJson.functions['D2Common:00410030']!;
    expect(unitKind.file).toBe('Source/D2Common/Units/Units.inline.h');
    expect(unitKind.startLine).toBe(lineOf(unitsInlineSrc, 'UnitGetKind'));

    const fallback = indexJson.functions['D2Common:00410040']!;
    expect(fallback.file).toBe('Source/D2Common/Units/Units.cpp');
    expect(fallback.startLine).toBe(2);
    expect(fallback.endLine).toBe(4);

    // Optional .cpp.map fields default cleanly
    const getSkills = indexJson.functions['D2Client:00450040']!;
    expect(getSkills.calledFunctions).toEqual([]);
    expect(getSkills.usedTypes).toEqual([]);
    expect(getSkills.paramStorage).toEqual([]);
  });

  it('locates no-calling-convention fns, #if-split headers, mid-file namespace switches, and collapses doubled namespace segments', () => {
    const getSkills = indexJson.functions['D2Client:00450040']!;
    expect(getSkills.startLine).toBe(lineOf(scmdSrc, 'int GetSkillsCount()'));
    expect(getSkills.endLine).toBe(lineOf(scmdSrc, 'return 42;') + 1);

    const saveChunk = indexJson.functions['D2Client:00450080']!;
    expect(saveChunk.namespace).toBe('D2Game::Save');
    expect(saveChunk.startLine).toBe(lineOf(scmdSrc, 'int SaveChunkHelper('));
    expect(saveChunk.endLine).toBe(lineOf(scmdSrc, 'return n + 1;') + 1);

    const checkAdj = indexJson.functions['D2Game:00500050']!;
    expect(checkAdj.startLine).toBe(lineOf(aiUtilSrc, 'CheckAdjUnit('));
    expect(checkAdj.endLine).toBe(lineOf(aiUtilSrc, 'return pGame && trap ? nMode : 0;') + 1);

    const umod = indexJson.functions['D2Game:00500300']!;
    expect(umod.namespace).toBe('D2Game::Monsters::Umod');
    expect(umod.qualifiedName).toBe('D2Game::Monsters::Umod::SynthUmodInit');
    expect(umod.startLine).toBe(lineOf(monstersSrc, 'SynthUmodInit(void * u)'));
  });

  it('strips self-loops, disambiguates qualified calls, tracks >=2 ambiguousCallees only, extracts bare-casted callbacks while excluding direct calls and shadowed vars, and extracts both assertion orders + structSizes', () => {
    const caller = indexJson.functions['D2Game:00500100']!;
    // Self-loop removed; Alpha::CanSwitchAi resolved (not Beta)
    expect(caller.calledFunctions).not.toContain('D2Game:00500100');
    expect(caller.calledFunctions).toContain('D2Game:00500020');
    expect(caller.calledFunctions).not.toContain('D2Game:00500030');

    // Only >= 2 candidate DupHelper is ambiguous; 0-hit external is NOT
    expect(caller.ambiguousCallees).toEqual(['DupHelper']);

    // Bare-casted (pfnCb)MyCallback & &AddrTakenCb captured; (void)VoidCalledFn() & shadowed local/param excluded
    expect(caller.referencedFunctions).toContain('D2Game:00500010');
    expect(caller.referencedFunctions).toContain('D2Game:0050004c');
    expect(caller.referencedFunctions).not.toContain('D2Game:00500040');
    expect(caller.referencedFunctions).not.toContain('D2Game:00500044');
    expect(caller.referencedFunctions).not.toContain('D2Game:00500048');

    // Both forward & reversed sourceAssertions
    expect(caller.sourceAssertions).toEqual([
      ['game/scmd.cpp', 0x9c2],
      ['monster/monsterai.cpp', 0x229],
    ]);
    expect(caller.strings).toContain('synthdiagmarker');
    expect(caller.strings.some((s) => s.includes('shouldskip'))).toBe(false);
    expect(caller.constants).toContain(0x1234);
    expect(caller.constants).not.toContain(42);
    expect(caller.constants).not.toContain(0xbb40e64e);
    expect(caller.constants).not.toContain(0xffffffff);
    expect(caller.switchCases).toEqual([16, 20]);

    // Balanced-paren static_assert sizeof extraction
    expect(indexJson.structSizes['Foo']).toBe(0x10);
    expect(indexJson.structSizes['Bar']).toBe(11);
    expect(indexJson.structSizes['Baz']).toBe(24);
    expect(indexJson.structSizes['void']).toBeUndefined();
    expect(indexJson.structSizes['ARR']).toBeUndefined();
  });

  it('parses 2-arg D2_GLOBAL_GUARD/D2_STATIC_GUARD (duplicate pTimerMethods, nested fpFunctionExByType, trailing static_assert, fn-local static table with casts, exact ITEMSPELLFUNCS guard)', () => {
    const monEvt = indexJson.dispatchTables['monsterEventFunctionsTable']!;
    expect(monEvt.count).toBe(3);
    expect(monEvt.rows).toEqual([
      { index: 0, fields: { '0': 'D2Game::Monsters::DispatchUModEvent' } },
      { index: 1, fields: { '0': null } },
      { index: 2, fields: { '0': 'D2Game::Monster::MonsterMode::OnModeUpdate' } },
    ]);

    const scanMode = indexJson.dispatchTables['monAiScanModeTable']!;
    expect(scanMode.pointerOffsets).toEqual([4]);
    expect(scanMode.baseAddressOverride).toBeNull();
    expect(scanMode.countOverride).toBeNull();
    expect(scanMode.prefixMatchWithZeroTail).toBe(true);
    expect(scanMode.rows).toEqual([
      { index: 0, fields: { '4': null } },
      { index: 1, fields: { '4': 'D2Game::Monster::AI::Alpha::CanSwitchAi' } },
    ]);

    const umodTbl = indexJson.dispatchTables['monUModTable']!;
    expect(umodTbl.rows[1]?.fields['0']).toBe('D2Game::Monsters::Umod::SynthUmodInit');

    const spellTbl = indexJson.dispatchTables['itemPSpellTable']!;
    expect(spellTbl.count).toBe(2);
    expect(spellTbl.baseAddressOverride).toBeNull();
    expect(spellTbl.countOverride).toBeNull();
    expect(spellTbl.prefixMatchWithZeroTail).toBe(false);
    expect(spellTbl.rows[1]?.fields).toEqual({
      '0': 'D2Game::SKILLS::SkillItem::InitSpell',
      '4': null,
    });

    const itemEvtTbl = indexJson.dispatchTables['itemEventCallbacksTable']!;
    expect(itemEvtTbl.count).toBe(2);
    expect(itemEvtTbl.pointerOffsets).toEqual([0]);
    expect(itemEvtTbl.baseAddressOverride).toBeNull();
    expect(itemEvtTbl.countOverride).toBeNull();
    expect(itemEvtTbl.prefixMatchWithZeroTail).toBe(false);
    expect(itemEvtTbl.rows).toEqual([
      { index: 0, fields: { '0': null } },
      { index: 1, fields: { '0': 'D2Game::SKILLS::SkillsServer::OnSynthItemEvent' } },
    ]);
  });

  it('parses 3-field SCmd table (-0x1, unitHandler), SCmdConnectionState 0xAF..0xB4, #-comment TSV, and sets tableConflict accurately', () => {
    const byOp = new Map(indexJson.scmdTable.map((r) => [r.opcode, r]));

    expect(byOp.get(0x00)).toMatchObject({
      opcodeHex: '0x00',
      name: 'SCMD_INIT',
      expectedSize: 1,
      handler: 'D2Client::GAME::SCmd::ReceiveIgnoreShared3',
      unitHandler: null,
      isSystem: false,
      tableConflict: false,
    });
    expect(byOp.get(0x01)).toMatchObject({
      opcodeHex: '0x01',
      expectedSize: -1,
      handler: 'D2Client::GAME::SCmd::ReceiveIgnoreShared3',
      unitHandler: 'D2Client::GAME::SCmd::SCmdUnitVar',
      isSystem: false,
      tableConflict: false,
    });
    expect(byOp.get(0x02)?.tableConflict).toBe(true); // comment name != tsvName
    expect(byOp.get(0x03)).toMatchObject({
      expectedSize: 4,
      handler: null,
      unitHandler: null,
      tableConflict: false,
    });
    expect(byOp.get(0x04)?.tableConflict).toBe(true); // comment [0x09] != row index 0x04
    expect(byOp.get(0x05)).toMatchObject({
      name: 'SCMD_NO_COMMENT',
      tsvName: 'SCMD_NO_COMMENT',
      tableConflict: false,
    });
    expect(byOp.get(0x06)?.tableConflict).toBe(true); // missing from TSV

    // System opcodes 0xAF..0xB4 from SCmdConnectionState
    expect(byOp.get(0xaf)).toMatchObject({
      opcodeHex: '0xAF',
      expectedSize: null,
      handler: 'D2Client::GAME::SCmd::SCmdConnectionState',
      unitHandler: null,
      isSystem: true,
      tableConflict: false,
    });
    expect(byOp.get(0xb0)?.handler).toBe('D2Client::GAME::SCmd::SCmdConnectionState');
    expect(byOp.get(0xb1)?.handler).toBeNull();
    expect(byOp.get(0xb2)?.handler).toBeNull();
    expect(byOp.get(0xb3)).toMatchObject({
      handler: 'D2Client::GAME::SCmd::sDownloadSave',
      isSystem: true,
      tableConflict: false,
    });
    expect(byOp.get(0xb4)).toMatchObject({
      handler: 'D2Client::GAME::SCmd::HandleConnRefused',
      isSystem: true,
      tableConflict: false,
    });
  });
});

// ============================================================================
// Group 3: match_113c_to_ref.py — L1 server alignment + client S2C 2-hop
// ============================================================================
describe('Group 3: match_113c_to_ref.py', () => {
  interface MatchEntry {
    module: string;
    va: string;
    confidence: string;
    score: number;
    signals: string[];
    matchKey: string | null;
    refLines: [number, number] | null;
    flags: string[];
    inPilot: boolean;
    isCallerContext: boolean;
  }

  let srvDir = '';
  let srvRepo = '';
  let srvDllDir = '';
  let srvRefIndex: Record<string, unknown>;
  let srvMatch: {
    schema: string;
    scope: string;
    summary: Record<string, unknown>;
    entries: MatchEntry[];
  };

  const G_BASE = 0x6fc20000;
  const G_TEXT = G_BASE + 0x1000;
  const G_RDATA = G_BASE + 0x2000;
  const VA_UNREF_ONLY = G_TEXT + 0x00;
  const VA_UNREF_SHARED = G_TEXT + 0x20;
  const VA_CALLER_CB = G_TEXT + 0x40;
  const VA_CALLER_INL = G_TEXT + 0x60;
  const VA_DUAL_SLOT = G_TEXT + 0x80;
  const VA_DEPR_ONLY = G_TEXT + 0xa0;
  const VA_PASSIVE_INIT = G_TEXT + 0xc0;
  const VA_PASSIVE_DONE = G_TEXT + 0xe0;
  const VA_MISSILE_SUB = G_TEXT + 0x100;
  const VA_CB_27B = G_TEXT + 0x120;
  const VA_INL_48B = G_TEXT + 0x140;
  const VA_S2_ASSERT = G_TEXT + 0x180;
  const VA_S2_STRING = G_TEXT + 0x1c0;
  const VA_S5_NAME = G_TEXT + 0x200;
  const VA_S4S5_NAME = G_TEXT + 0x220;
  const VA_SHIFTED_FN = G_TEXT + 0x240;
  const VA_ITEM_EVENT = G_TEXT + 0x260;

  function hex8(va: number): string {
    return `0x${(va >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
  }

  function edgeKey(mod: string, va: number): string {
    return `${mod}:${(va >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
  }

  beforeAll(() => {
    srvDir = join(rootTmp, 'g3-server');
    srvRepo = join(srvDir, 'repo');
    srvDllDir = join(srvDir, 'dlls');

    const text = Buffer.alloc(0x400, 0xcc);
    const rdata = Buffer.alloc(0x2000, 0x00);

    // Populate simple code bodies for all manifest functions
    for (const va of [
      VA_UNREF_ONLY,
      VA_UNREF_SHARED,
      VA_CALLER_CB,
      VA_CALLER_INL,
      VA_DUAL_SLOT,
      VA_DEPR_ONLY,
      VA_PASSIVE_INIT,
      VA_PASSIVE_DONE,
      VA_MISSILE_SUB,
      VA_S5_NAME,
      VA_SHIFTED_FN,
      VA_ITEM_EVENT,
    ]) {
      writeCodeAt(text, G_TEXT, va, [0x90, 0xc3]);
    }
    // 27-byte callback & 48-byte inlined helper
    writeCodeAt(text, G_TEXT, VA_CB_27B, [...Array<number>(26).fill(0x90), 0xc3]);
    writeCodeAt(text, G_TEXT, VA_INL_48B, [...Array<number>(47).fill(0x90), 0xc3]);

    // S2 unique assertion string & non-source string
    const strAssertVa = writeCStringAt(rdata, G_RDATA, G_RDATA + 0x1000, '..\\Source\\D2Game\\MONSTER\\MonsterAI.cpp');
    const strUniqueVa = writeCStringAt(rdata, G_RDATA, G_RDATA + 0x1040, 'UniqueRareDiagnosticKey99');
    writeCodeAt(text, G_TEXT, VA_S2_ASSERT, [
      0x6a,
      0x00,
      ...x86PushImm32(0x229),
      ...x86PushImm32(strAssertVa),
      0xc3,
    ]);
    writeCodeAt(text, G_TEXT, VA_S2_STRING, [...x86PushImm32(strUniqueVa), 0xc3]);
    // S4 + S5 (no S1/S2/S3): nontrivial constant 0x7654321
    writeCodeAt(text, G_TEXT, VA_S4S5_NAME, [...x86MovRegImm32('eax', 0x7654321), 0xc3]);

    // gpMonsterAiFunctionTable @ G_RDATA + 0x0000 (148 rows * 16B = 0x940)
    const genTblVa = G_RDATA + 0x0000;
    const setAiRow = (baseOff: number, row: number, fnVa: number): void => {
      rdata.writeUInt32LE(row, baseOff + row * 16 + 0);
      rdata.writeUInt32LE(fnVa >>> 0, baseOff + row * 16 + 8);
    };
    setAiRow(0x0000, 0, VA_UNREF_ONLY);
    setAiRow(0x0000, 46, VA_UNREF_ONLY);
    setAiRow(0x0000, 83, VA_UNREF_ONLY);
    setAiRow(0x0000, 10, VA_UNREF_SHARED); // active row!
    setAiRow(0x0000, 143, VA_UNREF_SHARED); // unreferenced row, shared with active!
    setAiRow(0x0000, 58, VA_CALLER_CB);
    setAiRow(0x0000, 59, VA_CALLER_INL);
    setAiRow(0x0000, 60, VA_DUAL_SLOT); // deprecated + hireling[5]!
    setAiRow(0x0000, 62, VA_DEPR_ONLY); // deprecated only

    // gpHirelingAndPetAiFunctionTable @ G_RDATA + 0x0A00 (8 rows * 16B)
    const hireTblVa = G_RDATA + 0x0a00;
    setAiRow(0x0a00, 5, VA_DUAL_SLOT);

    // itemPSpellTable @ G_RDATA + 0x0B00 (4 rows * 8B; exact base/count, zero tail beyond ref's 3 rows)
    const spellTblVa = G_RDATA + 0x0b00;
    // row 0: (0, 0)
    // row 1: (VA_PASSIVE_INIT, VA_PASSIVE_DONE)
    rdata.writeUInt32LE(VA_PASSIVE_INIT >>> 0, 0x0b08);
    rdata.writeUInt32LE(VA_PASSIVE_DONE >>> 0, 0x0b0c);
    // row 2: (0, 0), row 3: (0, 0) -> zero tail beyond ref's 3 rows!

    // monAiScanModeTable @ G_RDATA + 0x0B40 (3 rows * 8B; +0 is enum int, +4 is fn ptr)
    const scanModeTblVa = G_RDATA + 0x0b40;
    rdata.writeUInt32LE(1, 0x0b40); // enum at +0 (not a fn ptr; pointerOffsets=[4])
    rdata.writeUInt32LE(0, 0x0b44);
    rdata.writeUInt32LE(2, 0x0b48);
    rdata.writeUInt32LE(VA_MISSILE_SUB >>> 0, 0x0b4c);
    rdata.writeUInt32LE(0, 0x0b50); // row 2 zero tail
    rdata.writeUInt32LE(0, 0x0b54);

    // itemEventCallbacksTable @ G_RDATA + 0x0B60 (2 rows * 4B; exact length match, no overrides)
    const itemEvtTblVa = G_RDATA + 0x0b60;
    rdata.writeUInt32LE(0, 0x0b60);
    rdata.writeUInt32LE(VA_ITEM_EVENT >>> 0, 0x0b64);

    // syntheticShiftedTable @ G_RDATA + 0x0B80 (4 rows * 8B; JSON deliberately shifted +4B, count=2, enum col +0!)
    // Callback placed at row 2 (>= json count 2) with prefixMatchWithZeroTail=false so ignoring countOverride also fails.
    const shiftedTblVa = G_RDATA + 0x0b80;
    rdata.writeUInt32LE(3, 0x0b80); // row 0: enum +0, null +4
    rdata.writeUInt32LE(0, 0x0b84);
    rdata.writeUInt32LE(1, 0x0b88); // row 1: enum +0, null +4
    rdata.writeUInt32LE(0, 0x0b8c);
    rdata.writeUInt32LE(2, 0x0b90); // row 2: enum +0, VA_SHIFTED_FN +4 (requires countOverride >= 3!)
    rdata.writeUInt32LE(VA_SHIFTED_FN >>> 0, 0x0b94);
    // row 3: (0, 0)

    // ONLY write D2Game.dll (intentionally NO D2Common.dll to test lazy loading!)
    writeBin(
      join(srvDllDir, 'D2Game.dll'),
      buildPe32(G_BASE, [
        { name: '.text', rva: 0x1000, data: text, characteristics: SCN_TEXT },
        { name: '.rdata', rva: 0x2000, data: rdata, characteristics: SCN_RDATA },
      ]),
    );

    const makeManifestFn = (
      va: number,
      name: string,
      size: number,
      callers: string[] = [],
      callees: string[] = [],
    ) => ({
      module: 'D2Game',
      va: hex8(va),
      name,
      size,
      kernFile: 'src/server/game/synth-113c.ts',
      tsSymbol: `${name}_113c`,
      status: 'diff-verified',
      callers,
      callees,
    });

    writeJson(join(srvRepo, 'tools/oracle/callgraph/manifest-113c.json'), {
      version: '1.13c',
      generatedAt: '2026-01-01',
      pruned: 0,
      summary: {},
      functions: [
        makeManifestFn(VA_UNREF_ONLY, 'MONAI_UnrefOnly', 16),
        makeManifestFn(VA_UNREF_SHARED, 'MONAI_UnrefShared', 16),
        makeManifestFn(VA_CALLER_CB, 'MONAI_CallerWithCb', 32, [], [edgeKey('D2Game', VA_CB_27B)]),
        makeManifestFn(VA_CALLER_INL, 'MONAI_CallerOfInlined', 32, [], [edgeKey('D2Game', VA_INL_48B)]),
        makeManifestFn(VA_DUAL_SLOT, 'MONAI_DualSlotRogue', 32),
        makeManifestFn(VA_DEPR_ONLY, 'MONAI_DeprecatedOnly', 32),
        makeManifestFn(VA_PASSIVE_INIT, 'SKILLS_PassiveAuraInit', 32),
        makeManifestFn(VA_PASSIVE_DONE, 'SKILLS_PassiveDone', 32),
        makeManifestFn(VA_MISSILE_SUB, 'AI_MissileSubCb', 32),
        makeManifestFn(VA_CB_27B, 'SUB_Opaque27B', 27, [edgeKey('D2Game', VA_CALLER_CB)]),
        makeManifestFn(VA_INL_48B, 'SUB_InlinedHelper48B', 48, [edgeKey('D2Game', VA_CALLER_INL)]),
        makeManifestFn(VA_S2_ASSERT, 'SUB_AssertAnchor', 32),
        makeManifestFn(VA_S2_STRING, 'SUB_StringAnchor', 16),
        makeManifestFn(VA_S5_NAME, 'MONAI_CrystalVortexPulse_6FC21200', 16),
        makeManifestFn(VA_S4S5_NAME, 'MONAI_ObsidianCometBurst_6FC21220', 16),
        makeManifestFn(VA_SHIFTED_FN, 'SYNTH_ShiftedOverrideCb', 32),
        makeManifestFn(VA_ITEM_EVENT, 'ITEMEVENT_SynthCb', 32),
      ],
    });

    writeJson(join(srvRepo, 'tools/oracle/callgraph/dispatch-tables-113c.json'), {
      version: '1.13c',
      modules: {},
      rootEntryPoints: [],
      pruned_roots_and_funcs: {},
      dispatchTables: [
        {
          name: 'gpMonsterAiFunctionTable',
          module: 'D2Game',
          baseAddress: hex8(genTblVa),
          stride: 16,
          count: 148,
          pointerOffsets: [4, 8, 12],
        },
        {
          name: 'gpHirelingAndPetAiFunctionTable',
          module: 'D2Game',
          baseAddress: hex8(hireTblVa),
          stride: 16,
          count: 8,
          pointerOffsets: [4, 8, 12],
        },
        {
          name: 'itemPSpellTable',
          module: 'D2Game',
          baseAddress: hex8(spellTblVa),
          stride: 8,
          count: 4,
          pointerOffsets: [0, 4],
        },
        {
          name: 'monAiScanModeTable',
          module: 'D2Game',
          baseAddress: hex8(scanModeTblVa),
          stride: 8,
          count: 3,
          pointerOffsets: [4],
        },
        {
          name: 'itemEventCallbacksTable',
          module: 'D2Game',
          baseAddress: hex8(itemEvtTblVa),
          stride: 4,
          count: 2,
          pointerOffsets: [0],
        },
        {
          // Deliberately shifted +4B, truncated count=2, and extra enum column +0; ref-index exercises generic overrides!
          name: 'syntheticShiftedTable',
          module: 'D2Game',
          baseAddress: hex8(shiftedTblVa + 4),
          stride: 8,
          count: 2,
          pointerOffsets: [0, 4],
        },
      ],
    });

    // Note: VA_CALLER_INL is intentionally omitted from scenario-unreached so inPilot=false (checks isCallerContext retention!)
    const pilotVas = [
      VA_UNREF_ONLY,
      VA_UNREF_SHARED,
      VA_CALLER_CB,
      VA_DUAL_SLOT,
      VA_DEPR_ONLY,
      VA_PASSIVE_INIT,
      VA_PASSIVE_DONE,
      VA_MISSILE_SUB,
      VA_CB_27B,
      VA_INL_48B,
      VA_S2_ASSERT,
      VA_S2_STRING,
      VA_S5_NAME,
      VA_S4S5_NAME,
      VA_SHIFTED_FN,
      VA_ITEM_EVENT,
    ];
    writeJson(join(srvRepo, 'docs/oracle/k6-coverage/scenario-unreached.json'), {
      schema: 'd2w-k6-scenario-unreached-v1',
      entries: pilotVas.map((va) => ({
        module: 'D2Game',
        va: hex8(va),
        name: `FN_${hex8(va)}`,
        size: 32,
        subsystem: 'MonAI',
        category: 'sp_unreached_monster_ai_or_umod',
        structural: false,
        reason: 'synthetic',
        evidence: 'synthetic',
      })),
    });

    writeText(
      join(srvRepo, 'tools/oracle/report-parity-metrics.ts'),
      'export const DEPRECATED_MONAI_IDS_113C = [60, 62, 75, 82, 87, 88, 103, 132] as const\n',
    );

    const makeRefFn = (
      addr: string,
      ns: string,
      name: string,
      opts: {
        startLine?: number | null;
        endLine?: number | null;
        calledFunctions?: string[];
        referencedFunctions?: string[];
        strings?: string[];
        sourceAssertions?: Array<[string, number]>;
        constants?: number[];
      } = {},
    ) => ({
      module: 'D2Game',
      address: addr,
      name,
      namespace: ns,
      qualifiedName: `${ns}::${name}`,
      file: 'Source/D2Game/Monster/Synth.cpp',
      startLine: opts.startLine === undefined ? 10 : opts.startLine,
      endLine: opts.endLine === undefined ? 30 : opts.endLine,
      paramStorage: [],
      usedTypes: [],
      calledFunctions: opts.calledFunctions ?? [],
      referencedFunctions: opts.referencedFunctions ?? [],
      ambiguousCallees: [],
      strings: opts.strings ?? [],
      sourceAssertions: opts.sourceAssertions ?? [],
      constants: opts.constants ?? [],
      switchCases: [],
    });

    const genRows = Array.from({ length: 148 }, (_, index) => {
      let fn8: string | null = null;
      if (index === 0 || index === 46 || index === 83) fn8 = 'D2Game::AI::RefUnrefOnly';
      if (index === 10 || index === 143) fn8 = 'D2Game::AI::RefUnrefShared';
      if (index === 58) fn8 = 'D2Game::AI::RefCallerWithCb';
      if (index === 59) fn8 = 'D2Game::AI::RefCallerOfInlined';
      if (index === 60) fn8 = 'D2Game::AI::RefDualSlot';
      if (index === 62) fn8 = 'D2Game::AI::RefDeprOnly';
      return { index, fields: { '4': null, '8': fn8, '12': null } };
    });
    const hireRows = Array.from({ length: 8 }, (_, index) => ({
      index,
      fields: { '4': null, '8': index === 5 ? 'D2Game::AI::RefDualSlot' : null, '12': null },
    }));

    srvRefIndex = {
      schema: 'd2w-ref-index-v1',
      pinnedCommit: 'unpinned',
      modules: ['D2Game'],
      filesWithoutMap: [],
      functions: {
        'D2Game:00500001': makeRefFn('00500001', 'D2Game::AI', 'RefUnrefOnly'),
        'D2Game:00500002': makeRefFn('00500002', 'D2Game::AI', 'RefUnrefShared'),
        'D2Game:00500003': makeRefFn('00500003', 'D2Game::AI', 'RefCallerWithCb', {
          referencedFunctions: ['D2Game:00500010'], // bare-casted callback ONLY here!
        }),
        'D2Game:00500004': makeRefFn('00500004', 'D2Game::AI', 'RefCallerOfInlined'),
        'D2Game:00500005': makeRefFn('00500005', 'D2Game::AI', 'RefDualSlot'),
        'D2Game:00500006': makeRefFn('00500006', 'D2Game::AI', 'RefDeprOnly'),
        'D2Game:00500007': makeRefFn('00500007', 'D2Game::Skills', 'RefPassiveAuraInit'),
        'D2Game:00500008': makeRefFn('00500008', 'D2Game::Skills', 'RefPassiveDone', {
          startLine: null,
          endLine: null, // verify refLines emitted as null, never [null, null]
        }),
        'D2Game:00500009': makeRefFn('00500009', 'D2Game::AI', 'RefMissileSub'),
        'D2Game:00500010': makeRefFn('00500010', 'D2Game::AI', 'FlagIfDeadOrNull'),
        'D2Game:00500011': makeRefFn('00500011', 'D2Game::AI', 'RefAssertTarget', {
          strings: ['monster/monsterai.cpp'],
          sourceAssertions: [['monster/monsterai.cpp', 0x229]],
        }),
        'D2Game:00500012': makeRefFn('00500012', 'D2Game::AI', 'RefStringTarget', {
          strings: ['uniquerarediagnostickey99'],
        }),
        'D2Game:00500013': makeRefFn('00500013', 'D2Game::AI', 'CrystalVortexPulse'),
        'D2Game:00500014': makeRefFn('00500014', 'D2Game::AI', 'ObsidianCometBurst', {
          constants: [0x7654321],
        }),
        'D2Game:00500015': makeRefFn('00500015', 'D2Game::Synth', 'RefShiftedOverrideCb'),
        'D2Game:00500016': makeRefFn('00500016', 'D2Game::Skills', 'RefItemEventCb'),
      },
      dispatchTables: {
        gpMonsterAiFunctionTable: {
          guard: 'D2Game::Monster::AI::GetAiFuncFromTable::arrGeneralAiList',
          file: 'Source/D2Game/Monster/Ai/AiThink.cpp',
          count: 148,
          pointerOffsets: [4, 8, 12],
          baseAddressOverride: null,
          countOverride: null,
          prefixMatchWithZeroTail: false,
          rows: genRows,
        },
        gpHirelingAndPetAiFunctionTable: {
          guard: 'D2Game::Monster::AI::GetAiFuncFromTable::arrSpecialStateAiList',
          file: 'Source/D2Game/Monster/Ai/AiThink.cpp',
          count: 8,
          pointerOffsets: [4, 8, 12],
          baseAddressOverride: null,
          countOverride: null,
          prefixMatchWithZeroTail: false,
          rows: hireRows,
        },
        itemPSpellTable: {
          guard: 'ITEMSPELLFUNCS',
          file: 'Source/D2Game/Skills/SkillItem.cpp',
          count: 3,
          pointerOffsets: [0, 4],
          baseAddressOverride: null,
          countOverride: null,
          prefixMatchWithZeroTail: true,
          rows: [
            { index: 0, fields: { '0': null, '4': null } },
            { index: 1, fields: { '0': 'D2Game::Skills::RefPassiveAuraInit', '4': 'D2Game::Skills::RefPassiveDone' } },
            { index: 2, fields: { '0': null, '4': null } },
          ],
        },
        monAiScanModeTable: {
          guard: 'D2Game::Monster::AI::ForEach::MonsterAiForEachTable',
          file: 'Source/D2Game/Monster/Ai/AiUtil.cpp',
          count: 2,
          pointerOffsets: [4],
          baseAddressOverride: null,
          countOverride: null,
          prefixMatchWithZeroTail: true,
          rows: [
            { index: 0, fields: { '4': null } },
            { index: 1, fields: { '4': 'D2Game::AI::RefMissileSub' } },
          ],
        },
        itemEventCallbacksTable: {
          guard: 'D2Game::SKILLS::SkillsServer::D2SetAuraEvent::ITEMSTATCOST_ITEMEVENTFUNC',
          file: 'Source/D2Game/Skills/SkillsServer.cpp',
          count: 2,
          pointerOffsets: [0],
          baseAddressOverride: null,
          countOverride: null,
          prefixMatchWithZeroTail: false,
          rows: [
            { index: 0, fields: { '0': null } },
            { index: 1, fields: { '0': 'D2Game::Skills::RefItemEventCb' } },
          ],
        },
        syntheticShiftedTable: {
          guard: 'SYNTH_SHIFTED_TABLE',
          file: 'Source/D2Game/Monster/Synth.cpp',
          count: 4,
          pointerOffsets: [4],
          baseAddressOverride: hex8(shiftedTblVa),
          countOverride: 4,
          prefixMatchWithZeroTail: false,
          rows: [
            { index: 0, fields: { '4': null } },
            { index: 1, fields: { '4': null } },
            { index: 2, fields: { '4': 'D2Game::Synth::RefShiftedOverrideCb' } },
            { index: 3, fields: { '4': null } },
          ],
        },
      },
      scmdTable: [],
      structSizes: {},
    };

    const idxPath = join(srvDir, 'ref-index.json');
    const outDir = join(srvDir, 'out');
    writeJson(idxPath, srvRefIndex);

    const res = runPython(MATCH_PY, [
      '--index',
      idxPath,
      '--d2-data',
      srvDllDir,
      '--repo-root',
      srvRepo,
      '--out-dir',
      outDir,
      '--scope',
      'pilot',
      '--skip-client',
      '--pin-file',
      PIN_FILE,
    ]);
    expect(res.status, `match_113c_to_ref server failed:\n${res.stderr}`).toBe(0);
    srvMatch = JSON.parse(readFileSync(join(outDir, 'match-113c-114d.json'), 'utf8')) as typeof srvMatch;
  });

  it('aligns S1 overrides/zero-tail, S2 assertions/strings, S3 callback via referencedFunctions without inlined_candidate, flags inlined/dual-slot/deprecated/unreferenced, caps S5/S4+S5 <= 79, and skips absent D2Common.dll', () => {
    expect(srvMatch.schema).toBe('d2w-ref-match-v1');
    const byVa = new Map(srvMatch.entries.map((e) => [e.va, e]));

    // S1 itemPSpellTable (exact base/count, no overrides) + prefixMatchWithZeroTail
    const pInit = byVa.get(hex8(VA_PASSIVE_INIT))!;
    expect(pInit).toMatchObject({ confidence: 'exact', score: 100, matchKey: 'D2Game:00500007' });
    expect(pInit.flags).toContain('known_113d_114d_area');

    const pDone = byVa.get(hex8(VA_PASSIVE_DONE))!;
    expect(pDone).toMatchObject({ confidence: 'exact', score: 100, matchKey: 'D2Game:00500008', refLines: null });

    // S1 monAiScanModeTable (pointerOffsets=[4] ignoring enum +0) + prefixMatchWithZeroTail
    const scanSub = byVa.get(hex8(VA_MISSILE_SUB))!;
    expect(scanSub).toMatchObject({ confidence: 'exact', score: 100, matchKey: 'D2Game:00500009' });

    // S1 itemEventCallbacksTable (exact count match, no overrides, prefixMatchWithZeroTail=false)
    const itemEvt = byVa.get(hex8(VA_ITEM_EVENT))!;
    expect(itemEvt).toMatchObject({ confidence: 'exact', score: 100, matchKey: 'D2Game:00500016' });

    // S1 generic baseAddressOverride + countOverride + pointerOffsets override + zero-tail
    const shifted = byVa.get(hex8(VA_SHIFTED_FN))!;
    expect(shifted).toMatchObject({ confidence: 'exact', score: 100, matchKey: 'D2Game:00500015' });

    // S2 unique source assertion & non-source string
    const s2a = byVa.get(hex8(VA_S2_ASSERT))!;
    expect(s2a).toMatchObject({ confidence: 'exact', score: 95, matchKey: 'D2Game:00500011' });
    expect(s2a.signals.some((s) => s.startsWith('S2:'))).toBe(true);

    const s2s = byVa.get(hex8(VA_S2_STRING))!;
    expect(s2s).toMatchObject({ confidence: 'exact', score: 95, matchKey: 'D2Game:00500012' });

    // S3 via referencedFunctions[] aligns 27B callback WITHOUT inlined_candidate
    const cb27 = byVa.get(hex8(VA_CB_27B))!;
    expect(cb27.matchKey).toBe('D2Game:00500010');
    expect(cb27.confidence).toBe('high');
    expect(cb27.score).toBeGreaterThanOrEqual(80);
    expect(cb27.flags).not.toContain('inlined_candidate');

    // Unreferenced <= 80B helper GETS inlined_candidate AND --scope pilot retains its anchored caller!
    const inl48 = byVa.get(hex8(VA_INL_48B))!;
    expect(inl48.flags).toContain('inlined_candidate');
    const callerInl = byVa.get(hex8(VA_CALLER_INL));
    expect(callerInl, 'anchored caller of inlined_candidate must be retained in pilot scope').toBeDefined();
    expect(callerInl?.inPilot).toBe(false);
    expect(callerInl?.isCallerContext).toBe(true);
    expect(callerInl?.matchKey).toBe('D2Game:00500004');

    // Dual-slot & deprecated flags
    const dual = byVa.get(hex8(VA_DUAL_SLOT))!;
    expect(dual.flags).toContain('deprecated_113c_monai');
    expect(dual.flags).toContain('dual_slot_requires_check');

    const deprOnly = byVa.get(hex8(VA_DEPR_ONLY))!;
    expect(deprOnly.flags).toContain('deprecated_113c_monai');
    expect(deprOnly.flags).not.toContain('dual_slot_requires_check');

    // Unreferenced {0, 46, 83, 143} vs shared with active row 10
    const unrefOnly = byVa.get(hex8(VA_UNREF_ONLY))!;
    expect(unrefOnly.flags).toContain('unreferenced_113c_monai');

    const unrefShared = byVa.get(hex8(VA_UNREF_SHARED))!;
    expect(unrefShared.flags).not.toContain('unreferenced_113c_monai');
    expect(unrefShared.signals.filter((s) => s.startsWith('S1:gpMonsterAiFunctionTable')).length).toBe(2);

    // S5-only and S4+S5 without S1/S2/S3 strictly capped <= 79 (<= medium)
    const s5 = byVa.get(hex8(VA_S5_NAME))!;
    expect(s5.score).toBeLessThanOrEqual(79);
    expect(['medium', 'ambiguous', 'unmatched']).toContain(s5.confidence);

    const s4s5 = byVa.get(hex8(VA_S4S5_NAME))!;
    expect(s4s5.score).toBeLessThanOrEqual(79);
    expect(['medium', 'ambiguous', 'unmatched']).toContain(s4s5.confidence);
  });

  it('fails closed with exit 2 on S1 null-mask mismatch > 5% and on non-zero excess tail', () => {
    // (a) Null-mask mismatch > 5%: flip 1 of 6 slots (16.7%) in itemPSpellTable
    const badMask = structuredClone(srvRefIndex) as {
      dispatchTables: { itemPSpellTable: { count: number; rows: Array<{ index: number; fields: Record<string, string | null> }> } };
    };
    badMask.dispatchTables.itemPSpellTable.rows[0]!.fields['0'] = 'D2Game::Skills::RefPassiveAuraInit';
    const maskPath = join(srvDir, 'bad-mask.json');
    writeJson(maskPath, badMask);
    const rMask = runPython(MATCH_PY, [
      '--index',
      maskPath,
      '--d2-data',
      srvDllDir,
      '--repo-root',
      srvRepo,
      '--out-dir',
      join(srvDir, 'out-bad-mask'),
      '--skip-client',
      '--no-disasm-cache',
      '--pin-file',
      PIN_FILE,
    ]);
    expect(rMask.status).toBe(2);

    // (b) Non-zero excess tail: truncate ref rows to 1 so 1.13c row 1 (non-zero) falls in excess tail
    const badTail = structuredClone(srvRefIndex) as {
      dispatchTables: { itemPSpellTable: { count: number; rows: Array<{ index: number; fields: Record<string, string | null> }> } };
    };
    badTail.dispatchTables.itemPSpellTable.count = 1;
    badTail.dispatchTables.itemPSpellTable.rows = [{ index: 0, fields: { '0': null, '4': null } }];
    const tailPath = join(srvDir, 'bad-tail.json');
    writeJson(tailPath, badTail);
    const rTail = runPython(MATCH_PY, [
      '--index',
      tailPath,
      '--d2-data',
      srvDllDir,
      '--repo-root',
      srvRepo,
      '--out-dir',
      join(srvDir, 'out-bad-tail'),
      '--skip-client',
      '--no-disasm-cache',
      '--pin-file',
      PIN_FILE,
    ]);
    expect(rTail.status).toBe(2);
  });

  it('classifies client 12B <IiI S2C handlers, flags sizeConflict, resolves system trampolines, runs 2-hop TS scanner, and fails closed on s2c-sizes.ts mismatch', () => {
    const dir = join(rootTmp, 'g3-client');
    const repo = join(dir, 'repo');
    const dllDir = join(dir, 'dlls');

    const C_BASE = 0x6fab0000;
    const C_TEXT = C_BASE + 0x1000;
    const C_RDATA = C_BASE + 0x2000;
    const N_BASE = 0x6fbf0000;
    const N_TEXT = N_BASE + 0x1000;
    const N_RDATA = N_BASE + 0x2000;

    const cText = Buffer.alloc(0x400, 0xcc);
    const cRdata = Buffer.alloc(0x600, 0x00);

    const sharedNoop = C_TEXT + 0x00;
    const fnDirect01 = C_TEXT + 0x10;
    const fnRet02 = C_TEXT + 0x20;
    const fnUnit03 = C_TEXT + 0x30;
    const fnUnitRet04 = C_TEXT + 0x40;
    const fnDirect05 = C_TEXT + 0x50;
    const fnDirect06 = C_TEXT + 0x60;
    const fnDirect07 = C_TEXT + 0x70;
    const fnUnit08 = C_TEXT + 0x80;

    const sysAf = C_TEXT + 0x100;
    const sysB0 = C_TEXT + 0x110;
    const sysRetB1B2 = C_TEXT + 0x120;
    const sysTrampB3 = C_TEXT + 0x130;
    const sysTrampB4 = C_TEXT + 0x140;
    const sysTargetB3 = C_TEXT + 0x200;
    const sysTargetB4 = C_TEXT + 0x220;

    writeCodeAt(cText, C_TEXT, sharedNoop, [0xc3]);
    writeCodeAt(cText, C_TEXT, fnDirect01, [...x86MovRegImm32('eax', 1), 0xc3]);
    writeCodeAt(cText, C_TEXT, fnRet02, [0xc3]);
    writeCodeAt(cText, C_TEXT, fnUnit03, [...x86MovRegImm32('eax', 3), 0xc3]);
    writeCodeAt(cText, C_TEXT, fnUnitRet04, [0xc3]);
    writeCodeAt(cText, C_TEXT, fnDirect05, [...x86MovRegImm32('eax', 5), 0xc3]);
    writeCodeAt(cText, C_TEXT, fnDirect06, [...x86MovRegImm32('eax', 6), 0xc3]);
    writeCodeAt(cText, C_TEXT, fnDirect07, [...x86MovRegImm32('eax', 7), 0xc3]);
    writeCodeAt(cText, C_TEXT, fnUnit08, [...x86MovRegImm32('eax', 8), 0xc3]);

    writeCodeAt(cText, C_TEXT, sysAf, [...x86MovDsImm32(C_RDATA + 0x400, 1), 0xc3]);
    writeCodeAt(cText, C_TEXT, sysB0, [...x86MovDsImm32(C_RDATA + 0x400, 0), 0xc3]);
    writeCodeAt(cText, C_TEXT, sysRetB1B2, [0xc3]);
    writeCodeAt(cText, C_TEXT, sysTrampB3, [0x56, 0x8b, 0xf0, ...x86CallRel32(sysTrampB3 + 3, sysTargetB3), 0xc3]);
    writeCodeAt(cText, C_TEXT, sysTrampB4, x86JmpRel32(sysTrampB4, sysTargetB4));
    writeCodeAt(cText, C_TEXT, sysTargetB3, [...x86MovRegImm32('eax', 0xb3), 0xc3]);
    writeCodeAt(cText, C_TEXT, sysTargetB4, [...x86MovRegImm32('eax', 0xb4), 0xc3]);

    const rows10: Array<[number, number, number, number]> = [
      // [handlerVa, d2clientExpectedSize, unitHandlerVa, d2netSize]
      [sharedNoop, 1, 0, 1], // 0x00 shared noop
      [fnDirect01, 8, 0, 8], // 0x01 direct + arrow wrapper
      [fnRet02, 26, 0, 26], // 0x02 dedicated 0xC3 noop
      [sharedNoop, 9, fnUnit03, 9], // 0x03 unit + alias + inline return type braces
      [sharedNoop, 1, fnUnitRet04, 1], // 0x04 unit + 0xC3 ret (stays unit, isNoop113c=true)
      [fnDirect05, 7, 0, 7], // 0x05 direct + stacked fallthrough with 0x04
      [fnDirect06, 7, 0, 7], // 0x06 direct + rare switch fallthrough -> default ProtocolSync + ev.opcode===0x06
      [fnDirect07, 5, 0, 5], // 0x07 direct + rare switch ProtocolSync
      [sharedNoop, -1, fnUnit08, 0], // 0x08 unit + sizeConflict (0 vs -1)
      [0, 4, 0, 0], // 0x09 null + sizeConflict (0 vs 4)
    ];

    rows10.forEach(([h, sz, uh], i) => {
      cRdata.writeUInt32LE(h >>> 0, i * 12 + 0);
      cRdata.writeInt32LE(sz, i * 12 + 4);
      cRdata.writeUInt32LE(uh >>> 0, i * 12 + 8);
    });

    const sysJumpVa = C_RDATA + 0x200;
    [sysAf, sysB0, sysRetB1B2, sysRetB1B2, sysTrampB3, sysTrampB4].forEach((jt, i) => {
      cRdata.writeUInt32LE(jt >>> 0, 0x200 + i * 4);
    });

    writeBin(
      join(dllDir, 'D2Client.dll'),
      buildPe32(C_BASE, [
        { name: '.text', rva: 0x1000, data: cText, characteristics: SCN_TEXT },
        { name: '.rdata', rva: 0x2000, data: cRdata, characteristics: SCN_RDATA },
      ]),
    );

    const nText = Buffer.alloc(0x200, 0xcc);
    const nRdata = Buffer.alloc(0x400, 0x00); // 181 * 4 = 724 bytes
    rows10.forEach(([, , , d2netSz], i) => nRdata.writeInt32LE(d2netSz, i * 4));
    const sysSizes = [-1, 1, 0, 53, -1, 5];
    sysSizes.forEach((sz, i) => nRdata.writeInt32LE(sz, (0xaf + i) * 4));

    writeBin(
      join(dllDir, 'D2Net.dll'),
      buildPe32(N_BASE, [
        { name: '.text', rva: 0x1000, data: nText, characteristics: SCN_TEXT },
        { name: '.rdata', rva: 0x2000, data: nRdata, characteristics: SCN_RDATA },
      ]),
    );

    // Matching s2c-sizes.ts
    const s2cSizesPath = join(repo, 'src/netproto/d2gs/tables/s2c-sizes.ts');
    const makeSizesTs = (overrideSize0?: number): string =>
      [
        'export const D2CLIENT_S2C_HANDLERS = [',
        ...rows10.map(
          ([h, sz, uh], i) =>
            `  { opcode: 0x${i.toString(16).padStart(2, '0')}, handlerVa: 0x${(h >>> 0).toString(16).padStart(8, '0')}, expectedSize: ${i === 0 && overrideSize0 !== undefined ? overrideSize0 : sz}, unitHandlerVa: 0x${(uh >>> 0).toString(16).padStart(8, '0')} },`,
        ),
        '] as const',
        '',
      ].join('\n');
    writeText(s2cSizesPath, makeSizesTs());

    // Synthetic TS S2C decoders + registry
    writeText(
      join(repo, 'src/netproto/d2gs/s2c/session.ts'),
      "export function decode0x00Loading(pkt: Uint8Array) { void pkt; return { type: 'GameLoading' } }\n",
    );
    writeText(
      join(repo, 'src/netproto/d2gs/s2c/chat.ts'),
      "export function decode0x01Chat(pkt: Uint8Array, enc?: string) { void pkt; void enc; return { type: 'ChatMsg' } }\n",
    );
    writeText(
      join(repo, 'src/netproto/d2gs/s2c/npc.ts'),
      [
        'export function decode0x03SetNpcTalk(pkt: Uint8Array): ServerEvent & {',
        "  readonly type: 'Npc' | 'NpcMenu'",
        "  readonly kind: 'menu'",
        '} {',
        '  void pkt',
        '  return {',
        "    type: 'Npc',",
        "    kind: 'menu',",
        '  }',
        '}',
        'export const decode0x03NpcMenu = decode0x03SetNpcTalk',
        '',
      ].join('\n'),
    );
    writeText(
      join(repo, 'src/netproto/d2gs/s2c/misc.ts'),
      [
        'export function decodeRare113cS2cPacket(pkt: Uint8Array) {',
        '  const op = pkt[0]!',
        '  switch (op) {',
        '    case 0x02:',
        "      return { type: 'UnloadAct' }",
        '    case 0x04:',
        '    case 0x05:',
        "      return { type: 'StackedRare' }",
        '    case 0x07:',
        "      return { type: 'ProtocolSync', opcode: op }",
        '    case 0xaf:',
        "      return { type: 'GameLoading' }",
        '    case 0x06:',
        '    default:',
        "      return { type: 'ProtocolSync', opcode: op }",
        '  }',
        '}',
        '',
      ].join('\n'),
    );
    writeText(
      join(repo, 'src/netproto/d2gs/registry.ts'),
      [
        "import { decode0x00Loading } from './s2c/session.ts'",
        "import { decode0x01Chat } from './s2c/chat.ts'",
        "import { decode0x03NpcMenu } from './s2c/npc.ts'",
        "import { decodeRare113cS2cPacket } from './s2c/misc.ts'",
        '',
        'export const D2GS_S2C_REGISTRY = {',
        "  0x00: { opcode: 0x00, name: 'GameLoading', d2ClientHandlerVa: '0x6fab1000', decode: decode0x00Loading },",
        "  0x01: { opcode: 0x01, name: 'ChatMessage', d2ClientHandlerVa: '0x6fab1010', decode: (pkt, ctx) => decode0x01Chat(pkt, ctx.encoding) },",
        "  0x02: { opcode: 0x02, name: 'UnloadAct', d2ClientHandlerVa: '0x6fab1020', decode: decodeRare113cS2cPacket },",
        "  0x03: { opcode: 0x03, name: 'NpcMenu', d2ClientHandlerVa: '0x6fab1030', decode: decode0x03NpcMenu },",
        "  0x04: { opcode: 0x04, name: 'StackedA', d2ClientHandlerVa: '0x6fab1040', decode: decodeRare113cS2cPacket },",
        "  0x05: { opcode: 0x05, name: 'StackedB', d2ClientHandlerVa: '0x6fab1050', decode: decodeRare113cS2cPacket },",
        "  0x06: { opcode: 0x06, name: 'RareSync6', d2ClientHandlerVa: '0x6fab1060', decode: decodeRare113cS2cPacket },",
        "  0x07: { opcode: 0x07, name: 'RareSync7', d2ClientHandlerVa: '0x6fab1070', decode: decodeRare113cS2cPacket },",
        "  0xaf: { opcode: 0xaf, name: 'ConnectAck', d2ClientHandlerVa: '0x6fab1100', decode: decodeRare113cS2cPacket },",
        '} as const',
        '',
      ].join('\n'),
    );

    const sessionProcSrc = [
      'export function processSessionEvent(ev: { type: string }) {',
      "  if (ev.type === 'ChatMsg') return 1",
      "  if (ev.type === 'Npc') return 2",
      '  return 0',
      '}',
      '',
    ].join('\n');
    writeText(join(repo, 'src/client/session/session-event-processor.ts'), sessionProcSrc);

    const worldApplySrc = [
      'export function applyWorldEvent(ev: { type: string; opcode?: number }) {',
      '  switch (ev.type) {',
      "    case 'UnloadAct':",
      '      return 1',
      "    case 'Npc':",
      '      return 2',
      "    case 'ProtocolSync': {",
      '      if (ev.opcode === 0x06) {',
      '        return 6',
      '      }',
      '      return 0',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n');
    writeText(join(repo, 'src/client/world/world-event-applier.ts'), worldApplySrc);

    const makeCliFn = (addr: string, name: string, startLine: number, endLine: number) => ({
      module: 'D2Client',
      address: addr,
      name,
      namespace: 'D2Client::GAME::SCmd',
      qualifiedName: `D2Client::GAME::SCmd::${name}`,
      file: 'Source/D2Client/Game/SCmd.cpp',
      startLine,
      endLine,
      paramStorage: [],
      usedTypes: [],
      calledFunctions: [],
      referencedFunctions: [],
      ambiguousCallees: [],
      strings: [],
      sourceAssertions: [],
      constants: [],
      switchCases: [],
    });

    const ns = 'D2Client::GAME::SCmd';
    const refIdxPath = join(dir, 'ref-index.json');
    writeJson(refIdxPath, {
      schema: 'd2w-ref-index-v1',
      pinnedCommit: 'unpinned',
      modules: ['D2Client'],
      filesWithoutMap: [],
      functions: {
        'D2Client:00450000': makeCliFn('00450000', 'ReceiveIgnoreShared3', 10, 12),
        'D2Client:00450001': makeCliFn('00450001', 'SCmdChat', 20, 30),
        'D2Client:00450002': makeCliFn('00450002', 'SCmdIgnoreRet', 35, 37),
        'D2Client:00450003': makeCliFn('00450003', 'SCmdUnitThree', 50, 62),
        'D2Client:00450004': makeCliFn('00450004', 'SCmdUnitRetFour', 70, 72),
        'D2Client:00450005': makeCliFn('00450005', 'SCmdFive', 80, 90),
        'D2Client:00450006': makeCliFn('00450006', 'SCmdSix', 100, 115),
        'D2Client:00450007': makeCliFn('00450007', 'SCmdSeven', 120, 130),
        'D2Client:00450008': makeCliFn('00450008', 'SCmdUnitEight', 140, 155),
        'D2Client:004500af': makeCliFn('004500af', 'SCmdConnectionState', 200, 220),
        'D2Client:004500b3': makeCliFn('004500b3', 'sDownloadSave', 230, 240),
        'D2Client:004500b4': makeCliFn('004500b4', 'HandleConnRefused', 250, 260),
      },
      dispatchTables: {},
      scmdTable: [
        { opcode: 0x00, opcodeHex: '0x00', name: 'SCMD_00', expectedSize: 1, handler: `${ns}::ReceiveIgnoreShared3`, unitHandler: null, tsvName: 'SCMD_00', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x01, opcodeHex: '0x01', name: 'SCMD_01', expectedSize: 8, handler: `${ns}::SCmdChat`, unitHandler: null, tsvName: 'SCMD_01', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x02, opcodeHex: '0x02', name: 'SCMD_02', expectedSize: 26, handler: `${ns}::SCmdIgnoreRet`, unitHandler: null, tsvName: 'SCMD_02', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x03, opcodeHex: '0x03', name: 'SCMD_03', expectedSize: 9, handler: `${ns}::ReceiveIgnoreShared3`, unitHandler: `${ns}::SCmdUnitThree`, tsvName: 'SCMD_03', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x04, opcodeHex: '0x04', name: 'SCMD_04', expectedSize: 1, handler: `${ns}::ReceiveIgnoreShared3`, unitHandler: `${ns}::SCmdUnitRetFour`, tsvName: 'SCMD_04', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x05, opcodeHex: '0x05', name: 'SCMD_05', expectedSize: 7, handler: `${ns}::SCmdFive`, unitHandler: null, tsvName: 'SCMD_05', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x06, opcodeHex: '0x06', name: 'SCMD_06', expectedSize: 7, handler: `${ns}::SCmdSix`, unitHandler: null, tsvName: 'SCMD_06', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x07, opcodeHex: '0x07', name: 'SCMD_07', expectedSize: 5, handler: `${ns}::SCmdSeven`, unitHandler: null, tsvName: 'SCMD_07', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x08, opcodeHex: '0x08', name: 'SCMD_08', expectedSize: -1, handler: `${ns}::ReceiveIgnoreShared3`, unitHandler: `${ns}::SCmdUnitEight`, tsvName: 'SCMD_08', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0x09, opcodeHex: '0x09', name: '', expectedSize: 4, handler: null, unitHandler: null, tsvName: '', tsvEvidence: '', isSystem: false, tableConflict: false },
        { opcode: 0xaf, opcodeHex: '0xAF', name: 'SYS_AF', expectedSize: null, handler: `${ns}::SCmdConnectionState`, unitHandler: null, tsvName: 'SYS_AF', tsvEvidence: '', isSystem: true, tableConflict: false },
        { opcode: 0xb0, opcodeHex: '0xB0', name: 'SYS_B0', expectedSize: null, handler: `${ns}::SCmdConnectionState`, unitHandler: null, tsvName: 'SYS_B0', tsvEvidence: '', isSystem: true, tableConflict: false },
        { opcode: 0xb1, opcodeHex: '0xB1', name: '', expectedSize: null, handler: null, unitHandler: null, tsvName: '', tsvEvidence: '', isSystem: true, tableConflict: false },
        { opcode: 0xb2, opcodeHex: '0xB2', name: 'SYS_B2', expectedSize: null, handler: null, unitHandler: null, tsvName: 'SYS_B2', tsvEvidence: '', isSystem: true, tableConflict: false },
        { opcode: 0xb3, opcodeHex: '0xB3', name: 'SYS_B3', expectedSize: null, handler: `${ns}::sDownloadSave`, unitHandler: null, tsvName: 'SYS_B3', tsvEvidence: '', isSystem: true, tableConflict: false },
        { opcode: 0xb4, opcodeHex: '0xB4', name: 'SYS_B4', expectedSize: null, handler: `${ns}::HandleConnRefused`, unitHandler: null, tsvName: 'SYS_B4', tsvEvidence: '', isSystem: true, tableConflict: false },
      ],
      structSizes: {},
    });

    const layoutPath = join(dir, 'client-layout.json');
    writeJson(layoutPath, {
      d2netS2cVa: hex8(N_RDATA),
      d2netCount: 181,
      d2clientTableVa: hex8(C_RDATA),
      d2clientCount: 10,
      sharedNoopVa: hex8(sharedNoop),
      sysJumpTableVa: hex8(sysJumpVa),
      sysStartOpcode: 0xaf,
      sysCount: 6,
    });

    const outDir = join(dir, 'out');
    const res = runPython(MATCH_PY, [
      '--index',
      refIdxPath,
      '--d2-data',
      dllDir,
      '--repo-root',
      repo,
      '--out-dir',
      outDir,
      '--skip-server',
      '--client-layout',
      layoutPath,
      '--pin-file',
      PIN_FILE,
    ]);
    expect(res.status, `match_113c_to_ref client failed:\n${res.stderr}`).toBe(0);

    const scmd = JSON.parse(readFileSync(join(outDir, 'scmd-0x00-0xb4.json'), 'utf8')) as {
      schema: string;
      summary: {
        total: number;
        byHandlerKind: Record<string, number>;
        sharedNoopCount: number;
        inRegistry: number;
        viaRareSwitch: number;
        sizeConflicts: string[];
        refConflicts: string[];
      };
      entries: Array<{
        opcode: number;
        opcodeHex: string;
        handlerKind: string;
        isNoop113c: boolean;
        handlerVa: string | null;
        unitHandlerVa: string | null;
        sizeConflict: boolean;
        refConflict: boolean;
        refLines: [number, number] | null;
        inRegistry: boolean;
        decoderFn: string | null;
        viaRareSwitch: boolean;
        eventTypes: string[];
        sharedEventType: boolean;
        clientConsumers: string[];
      }>;
    };

    expect(scmd.schema).toBe('d2w-scmd-map-v1');
    expect(scmd.summary.total).toBe(16);
    expect(scmd.summary.byHandlerKind).toEqual({
      direct: 4,
      unit: 3,
      noop: 2,
      null: 1,
      system: 6,
    });
    expect(scmd.summary.sharedNoopCount).toBe(1);
    expect(scmd.summary.inRegistry).toBe(9);
    expect(scmd.summary.viaRareSwitch).toBe(6);
    expect(scmd.summary.sizeConflicts).toEqual(['0x08', '0x09']);
    expect(scmd.summary.refConflicts).toEqual([]);

    const byOp = new Map(scmd.entries.map((e) => [e.opcode, e]));

    expect(byOp.get(0x00)).toMatchObject({
      handlerKind: 'noop',
      isNoop113c: true,
      eventTypes: ['GameLoading'],
      sharedEventType: true,
    });
    // Arrow-wrapped decoder + .type === 'ChatMsg' consumer
    const e01 = byOp.get(0x01)!;
    expect(e01).toMatchObject({
      handlerKind: 'direct',
      isNoop113c: false,
      decoderFn: 'decode0x01Chat',
      eventTypes: ['ChatMsg'],
      sharedEventType: false,
    });
    expect(e01.clientConsumers).toContain(
      `src/client/session/session-event-processor.ts:${lineOf(sessionProcSrc, "ev.type === 'ChatMsg'")}`,
    );

    // Dedicated 0xC3 ret noop + rare switch + case 'UnloadAct': consumer
    const e02 = byOp.get(0x02)!;
    expect(e02).toMatchObject({
      handlerKind: 'noop',
      isNoop113c: true,
      viaRareSwitch: true,
      eventTypes: ['UnloadAct'],
      sharedEventType: false,
    });
    expect(e02.clientConsumers).toContain(
      `src/client/world/world-event-applier.ts:${lineOf(worldApplySrc, "case 'UnloadAct':")}`,
    );

    // Unit handler -> refLines points to SCmdUnitThree [50, 62] (NOT ReceiveIgnoreShared3 [10, 12]),
    // export const alias + inline return-type braces skipped -> ['Npc'] only, both case and .type === consumers
    const e03 = byOp.get(0x03)!;
    expect(e03).toMatchObject({
      handlerKind: 'unit',
      isNoop113c: false,
      unitHandlerVa: hex8(fnUnit03),
      refLines: [50, 62],
      eventTypes: ['Npc'],
    });
    expect(e03.clientConsumers).toContain(
      `src/client/world/world-event-applier.ts:${lineOf(worldApplySrc, "case 'Npc':")}`,
    );
    expect(e03.clientConsumers).toContain(
      `src/client/session/session-event-processor.ts:${lineOf(sessionProcSrc, "ev.type === 'Npc'")}`,
    );

    // 0xC3 unit handler stays handlerKind='unit' with isNoop113c=true + stacked fallthrough case 0x04 / 0x05
    expect(byOp.get(0x04)).toMatchObject({
      handlerKind: 'unit',
      isNoop113c: true,
      viaRareSwitch: true,
      eventTypes: ['StackedRare'],
      sharedEventType: true,
    });
    expect(byOp.get(0x05)).toMatchObject({
      handlerKind: 'direct',
      viaRareSwitch: true,
      eventTypes: ['StackedRare'],
      sharedEventType: true,
    });

    // Stacked fallthrough into default ProtocolSync + ev.opcode === 0x06 consumer
    const e06 = byOp.get(0x06)!;
    expect(e06).toMatchObject({
      viaRareSwitch: true,
      eventTypes: ['ProtocolSync'],
      sharedEventType: true,
    });
    expect(e06.clientConsumers).toContain(
      `src/client/world/world-event-applier.ts:${lineOf(worldApplySrc, 'ev.opcode === 0x06')}`,
    );

    // Size conflicts (0 vs -1, 0 vs 4) separate from refConflict
    expect(byOp.get(0x08)).toMatchObject({ handlerKind: 'unit', sizeConflict: true, refConflict: false, inRegistry: false });
    expect(byOp.get(0x09)).toMatchObject({ handlerKind: 'null', isNoop113c: true, handlerVa: null, unitHandlerVa: null, sizeConflict: true, refConflict: false });

    // System jump table 0xAF..0xB4 trampoline resolution
    expect(byOp.get(0xaf)).toMatchObject({ handlerKind: 'system', isNoop113c: false, handlerVa: hex8(sysAf), eventTypes: ['GameLoading'], sharedEventType: true });
    expect(byOp.get(0xb0)).toMatchObject({ handlerKind: 'system', isNoop113c: false, handlerVa: hex8(sysB0) });
    expect(byOp.get(0xb1)).toMatchObject({ handlerKind: 'system', isNoop113c: true, handlerVa: hex8(sysRetB1B2) });
    expect(byOp.get(0xb2)).toMatchObject({ handlerKind: 'system', isNoop113c: true, handlerVa: hex8(sysRetB1B2) });
    expect(byOp.get(0xb3)).toMatchObject({ handlerKind: 'system', isNoop113c: false, handlerVa: hex8(sysTargetB3) });
    expect(byOp.get(0xb4)).toMatchObject({ handlerKind: 'system', isNoop113c: false, handlerVa: hex8(sysTargetB4) });

    // Cross-check fail-closed when s2c-sizes.ts disagrees with PE
    writeText(s2cSizesPath, makeSizesTs(99));
    const badSizes = runPython(MATCH_PY, [
      '--index',
      refIdxPath,
      '--d2-data',
      dllDir,
      '--repo-root',
      repo,
      '--out-dir',
      join(dir, 'out-bad-sizes'),
      '--skip-server',
      '--client-layout',
      layoutPath,
      '--pin-file',
      PIN_FILE,
    ]);
    expect(badSizes.status).toBe(2);
  });
});

// ============================================================================
// Group 4: query_ref.py — read-only dossier queries + .cache/ write guard
// ============================================================================
describe('Group 4: query_ref.py', () => {
  let qDir = '';
  let tmpRepo = '';
  let outsideDir = '';
  let refDir = '';
  let srvDlls = '';
  let cliDlls = '';
  let matchInCache = '';
  let matchOutside = '';
  let scmdInCache = '';
  let indexPath = '';

  beforeAll(() => {
    qDir = join(rootTmp, 'g4');
    tmpRepo = join(qDir, 'repo');
    outsideDir = join(qDir, 'outside');
    refDir = join(qDir, 'ref');
    srvDlls = join(qDir, 'srv-dlls'); // ONLY D2Game + D2Common (NO D2Client!)
    cliDlls = join(qDir, 'cli-dlls'); // ONLY D2Client (NO D2Game!)
    mkdirSync(join(tmpRepo, '.cache/ref-audit'), { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    // Synthetic D2Game.dll
    const gText = Buffer.alloc(0x200, 0xcc);
    writeCodeAt(gText, 0x6fc21000, 0x6fc21000, [...x86MovRegImm32('eax', 0x1111), 0xc3]); // canary / caller
    writeCodeAt(gText, 0x6fc21000, 0x6fc21020, [...x86MovRegImm32('eax', 0x2222), 0xc3]); // same-mod callee
    writeCodeAt(gText, 0x6fc21000, 0x6fc21040, [...x86MovRegImm32('eax', 0x3333), 0xc3]); // inlined_candidate
    writeBin(
      join(srvDlls, 'D2Game.dll'),
      buildPe32(0x6fc20000, [
        { name: '.text', rva: 0x1000, data: gText, characteristics: SCN_TEXT },
      ]),
    );

    // Synthetic D2Common.dll (VA 0x6FD803E0 -> ImageBase 0x6FD7F000, .text RVA 0x1000 => VA 0x6FD80000)
    const comText = Buffer.alloc(0x400, 0xcc);
    writeCodeAt(comText, 0x6fd80000, 0x6fd803e0, [...x86MovRegImm32('edx', 0x4444), 0xc3]);
    writeBin(
      join(srvDlls, 'D2Common.dll'),
      buildPe32(0x6fd7f000, [
        { name: '.text', rva: 0x1000, data: comText, characteristics: SCN_TEXT },
      ]),
    );

    // Synthetic D2Client.dll
    const cText = Buffer.alloc(0x200, 0xcc);
    writeCodeAt(cText, 0x6fab1000, 0x6fab1000, [0xc3]); // shared noop
    writeCodeAt(cText, 0x6fab1000, 0x6fab1030, [...x86MovRegImm32('eax', 0xcafe), 0xc3]); // unitHandler
    writeBin(
      join(cliDlls, 'D2Client.dll'),
      buildPe32(0x6fab0000, [
        { name: '.text', rva: 0x1000, data: cText, characteristics: SCN_TEXT },
      ]),
    );

    // Synthetic ref C++ files with distinct body markers
    writeText(
      join(refDir, 'Source/D2Game/Monster/Ai.cpp'),
      [
        'void RefCanaryCaller() {',
        '  // MARKER_CANARY_CALLER_BODY',
        '}',
        'void RefGameCallee() {',
        '  // MARKER_GAME_CALLEE_BODY',
        '}',
        '',
      ].join('\n'),
    );
    writeText(
      join(refDir, 'Source/D2Common/Units.cpp'),
      [
        'int RefCommonCallee() {',
        '  // MARKER_COMMON_CALLEE_BODY',
        '  return 1;',
        '}',
        '',
      ].join('\n'),
    );
    writeText(
      join(refDir, 'Source/D2Client/Game/SCmd.cpp'),
      [
        'void ReceiveIgnoreShared3() {',
        '  // MARKER_IGNORE_SHARED_NOOP_DO_NOT_SHOW',
        '}',
        'void SCmdUnitChange() {',
        '  // MARKER_UNIT_CHANGE_REAL_HANDLER',
        '}',
        '',
      ].join('\n'),
    );

    const matchObj = {
      schema: 'd2w-ref-match-v1',
      scope: 'pilot',
      summary: { total: 4, pilotTotal: 2, byConfidence: {}, pilotByConfidence: {}, s1Tables: {} },
      entries: [
        {
          module: 'D2Game',
          va: '0x6FC21000',
          name113c: 'MONAI_CanaryCaller',
          size: 6,
          kernFile: 'src/server/game/canary.ts',
          tsSymbol: 'MONAI_CanaryCaller_113c',
          inPilot: true,
          isCanary: true,
          isCalleeOfCanary: false,
          isCallerContext: true,
          isUnreached: false,
          structural: false,
          subsystem: 'MonAI',
          confidence: 'exact',
          score: 100,
          signals: ['S1:gpMonsterAiFunctionTable[58]+8'],
          matchKey: 'D2Game:00500001',
          refFile: 'Source/D2Game/Monster/Ai.cpp',
          refLines: [1, 3],
          refQualifiedName: 'D2Game::AI::RefCanaryCaller',
          candidates: [],
          flags: [],
          callers: [],
          callees: ['D2Game:6FC21020', 'D2Common:6FD803E0'],
        },
        {
          module: 'D2Game',
          va: '0x6FC21020',
          name113c: 'AI_GameCallee',
          size: 6,
          kernFile: 'src/server/game/callee.ts',
          tsSymbol: 'AI_GameCallee_113c',
          inPilot: false,
          isCanary: false,
          isCalleeOfCanary: true,
          isCallerContext: false,
          isUnreached: false,
          structural: false,
          subsystem: 'MonAI',
          confidence: 'exact',
          score: 95,
          signals: ['S2:assert'],
          matchKey: 'D2Game:00500002',
          refFile: 'Source/D2Game/Monster/Ai.cpp',
          refLines: [4, 6],
          refQualifiedName: 'D2Game::AI::RefGameCallee',
          candidates: [],
          flags: [],
          callers: ['D2Game:6FC21000'],
          callees: [],
        },
        {
          module: 'D2Game',
          va: '0x6FC21040',
          name113c: 'AI_InlinedTiny',
          size: 6,
          kernFile: 'src/server/game/inlined.ts',
          tsSymbol: 'AI_InlinedTiny_113c',
          inPilot: true,
          isCanary: false,
          isCalleeOfCanary: false,
          isCallerContext: false,
          isUnreached: true,
          structural: false,
          subsystem: 'MonAI',
          confidence: 'unmatched',
          score: 0,
          signals: [],
          matchKey: null,
          refFile: null,
          refLines: null,
          refQualifiedName: null,
          candidates: [],
          flags: ['inlined_candidate'],
          callers: ['D2Game:6FC21000'],
          callees: [],
        },
        {
          module: 'D2Common',
          va: '0x6FD803E0',
          name113c: 'UNITS_CommonCallee',
          size: 6,
          kernFile: 'src/server/common/units.ts',
          tsSymbol: 'UNITS_CommonCallee_113c',
          inPilot: false,
          isCanary: false,
          isCalleeOfCanary: true,
          isCallerContext: false,
          isUnreached: false,
          structural: false,
          subsystem: 'Units',
          confidence: 'exact',
          score: 95,
          signals: ['S2:string'],
          matchKey: 'D2Common:00410001',
          refFile: 'Source/D2Common/Units.cpp',
          refLines: [1, 4],
          refQualifiedName: 'D2Common::Units::RefCommonCallee',
          candidates: [],
          flags: [],
          callers: ['D2Game:6FC21000'],
          callees: [],
        },
      ],
    };

    const scmdObj = {
      schema: 'd2w-scmd-map-v1',
      summary: { total: 2, byHandlerKind: { unit: 1, noop: 1 }, sharedNoopCount: 1, inRegistry: 1, viaRareSwitch: 0, sizeConflicts: [], refConflicts: [] },
      entries: [
        {
          opcode: 0x00,
          opcodeHex: '0x00',
          d2netSize: 1,
          d2clientExpectedSize: 1,
          sizeConflict: false,
          refExpectedSize: 1,
          refConflict: false,
          handlerVa: '0x6FAB1000',
          unitHandlerVa: null,
          isNoop113c: true,
          handlerKind: 'noop',
          refHandler: 'D2Client::GAME::SCmd::ReceiveIgnoreShared3',
          refUnitHandler: null,
          refFile: 'Source/D2Client/Game/SCmd.cpp',
          refLines: [1, 3],
          refTsvName: 'SCMD_INIT',
          inRegistry: false,
          registryName: null,
          decoderFile: null,
          decoderFn: null,
          viaRareSwitch: false,
          eventTypes: [],
          sharedEventType: false,
          clientConsumers: [],
        },
        {
          opcode: 0x0c,
          opcodeHex: '0x0C',
          d2netSize: 9,
          d2clientExpectedSize: 9,
          sizeConflict: false,
          refExpectedSize: 9,
          refConflict: false,
          handlerVa: '0x6FAB1000',
          unitHandlerVa: '0x6FAB1030',
          isNoop113c: false,
          handlerKind: 'unit',
          refHandler: 'D2Client::GAME::SCmd::ReceiveIgnoreShared3',
          refUnitHandler: 'D2Client::GAME::SCmd::SCmdUnitChange',
          refFile: 'Source/D2Client/Game/SCmd.cpp',
          refLines: [4, 6],
          refTsvName: 'SCMD_UNITCHANGE',
          inRegistry: true,
          registryName: 'UnitChange',
          decoderFile: 'src/netproto/d2gs/s2c/unit.ts',
          decoderFn: 'decode0x0C',
          viaRareSwitch: false,
          eventTypes: ['UnitChange'],
          sharedEventType: false,
          clientConsumers: ['src/client/world/world-event-applier.ts:10'],
        },
        {
          opcode: 0x0f,
          opcodeHex: '0x0F',
          d2netSize: 0,
          d2clientExpectedSize: 4,
          sizeConflict: true,
          refExpectedSize: 4,
          refConflict: false,
          handlerVa: null,
          unitHandlerVa: null,
          isNoop113c: true,
          handlerKind: 'null',
          refHandler: null,
          refUnitHandler: null,
          refFile: null,
          refLines: null,
          refTsvName: '',
          inRegistry: false,
          registryName: null,
          decoderFile: null,
          decoderFn: null,
          viaRareSwitch: false,
          eventTypes: [],
          sharedEventType: false,
          clientConsumers: [],
        },
      ],
    };

    const idxObj = {
      schema: 'd2w-ref-index-v1',
      pinnedCommit: 'unpinned',
      modules: ['D2Game', 'D2Common', 'D2Client'],
      filesWithoutMap: [],
      functions: {
        'D2Client:00450000': {
          module: 'D2Client',
          address: '00450000',
          name: 'ReceiveIgnoreShared3',
          namespace: 'D2Client::GAME::SCmd',
          qualifiedName: 'D2Client::GAME::SCmd::ReceiveIgnoreShared3',
          file: 'Source/D2Client/Game/SCmd.cpp',
          startLine: 1,
          endLine: 3,
        },
        'D2Client:0045000c': {
          module: 'D2Client',
          address: '0045000c',
          name: 'SCmdUnitChange',
          namespace: 'D2Client::GAME::SCmd',
          qualifiedName: 'D2Client::GAME::SCmd::SCmdUnitChange',
          file: 'Source/D2Client/Game/SCmd.cpp',
          startLine: 4,
          endLine: 6,
        },
      },
      dispatchTables: {},
      scmdTable: [],
      structSizes: {},
    };

    matchInCache = join(tmpRepo, '.cache/ref-audit/match-113c-114d.json');
    matchOutside = join(outsideDir, 'match-outside.json');
    scmdInCache = join(tmpRepo, '.cache/ref-audit/scmd-0x00-0xb4.json');
    indexPath = join(tmpRepo, '.cache/ref-audit/ref-index-114d.json');
    writeJson(matchInCache, matchObj);
    writeJson(matchOutside, matchObj);
    writeJson(scmdInCache, scmdObj);
    writeJson(indexPath, idxObj);
  });

  it('prints --va dossier with objdump, ref slice, flags, inlined_candidate caller context, and --include-callees (incl. D2Common:6FD803E0) without requiring --scmd or D2Client.dll', () => {
    // 1. inlined_candidate auto-includes aligned caller context
    const rInl = runPython(QUERY_PY, [
      '--match',
      matchInCache,
      '--scmd',
      join(qDir, 'nonexistent-scmd.json'), // must NOT be loaded for --va
      '--ref-dir',
      refDir,
      '--d2-data',
      srvDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--va',
      '0x6FC21040',
    ]);
    expect(rInl.status, rInl.stderr).toBe(0);
    expect(rInl.stdout).toContain('0x6FC21040');
    expect(rInl.stdout).toContain('AI_InlinedTiny_113c');
    expect(rInl.stdout).toContain('inlined_candidate');
    expect(rInl.stdout.toLowerCase()).toContain('3333');
    expect(rInl.stdout).toContain('RefCanaryCaller');
    expect(rInl.stdout).toContain('MARKER_CANARY_CALLER_BODY');

    // 2. --include-callees expands same-module and cross-module D2Common:6FD803E0
    const rCal = runPython(QUERY_PY, [
      '--match',
      matchInCache,
      '--ref-dir',
      refDir,
      '--d2-data',
      srvDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--va',
      '0x6FC21000',
      '--include-callees',
    ]);
    expect(rCal.status, rCal.stderr).toBe(0);
    expect(rCal.stdout).toContain('MARKER_CANARY_CALLER_BODY');
    expect(rCal.stdout).toContain('MARKER_GAME_CALLEE_BODY');
    expect(rCal.stdout).toContain('MARKER_COMMON_CALLEE_BODY');
    expect(rCal.stdout.toLowerCase()).toContain('1111');
    expect(rCal.stdout.toLowerCase()).toContain('2222');
    expect(rCal.stdout.toLowerCase()).toContain('4444');
    expect(rCal.stdout).toContain('1.14d');

    // 3. Direct module-prefixed query (both with and without 0x)
    const rMod = runPython(QUERY_PY, [
      '--match',
      matchInCache,
      '--ref-dir',
      refDir,
      '--d2-data',
      srvDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--va',
      'd2common:6fd803e0',
    ]);
    expect(rMod.status, rMod.stderr).toBe(0);
    expect(rMod.stdout).toContain('MARKER_COMMON_CALLEE_BODY');

    // 4. Missing VA exits 2
    const rMiss = runPython(QUERY_PY, [
      '--match',
      matchInCache,
      '--ref-dir',
      refDir,
      '--d2-data',
      srvDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--va',
      '0x6FFFFFFF',
    ]);
    expect(rMiss.status).toBe(2);
  });

  it('prints --s2c dossier for unit opcode using refUnitHandler and unitHandlerVa (not ReceiveIgnoreShared3) without requiring --match or D2Game.dll', () => {
    const r = runPython(QUERY_PY, [
      '--scmd',
      scmdInCache,
      '--match',
      join(qDir, 'nonexistent-match.json'), // must NOT be loaded for --s2c
      '--index',
      indexPath,
      '--ref-dir',
      refDir,
      '--d2-data',
      cliDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--s2c',
      '0x0C',
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('SCmdUnitChange');
    expect(r.stdout).toContain('MARKER_UNIT_CHANGE_REAL_HANDLER');
    expect(r.stdout).not.toContain('MARKER_IGNORE_SHARED_NOOP_DO_NOT_SHOW');
    expect(r.stdout.toLowerCase()).toContain('cafe');
    expect(r.stdout).toContain('0x6FAB1030');
  });

  it('enforces fail-closed .cache/ write guard (docs/leak, .cache-evil, traversal, symlink) and avoids writing disasm cache outside .cache/', () => {
    const symTarget = join(outsideDir, 'symtarget');
    mkdirSync(symTarget, { recursive: true });
    const symLink = join(tmpRepo, '.cache', 'escape-link');
    symlinkSync(symTarget, symLink);

    const blockedTargets = [
      { flag: '--export-pilot-server', out: join(tmpRepo, 'docs/leak'), probe: join(tmpRepo, 'docs') },
      { flag: '--export-pilot-server', out: join(tmpRepo, '.cache-evil/x'), probe: join(tmpRepo, '.cache-evil') },
      { flag: '--export-pilot-server', out: join(tmpRepo, '.cache/../docs-trav/x'), probe: join(tmpRepo, 'docs-trav') },
      { flag: '--export-pilot-server', out: join(symLink, 'sub'), probe: join(symTarget, 'sub') },
      { flag: '--export-pilot-client', out: join(tmpRepo, 'kb/leak-cli'), probe: join(tmpRepo, 'kb') },
    ] as const;

    for (const tc of blockedTargets) {
      const res = runPython(QUERY_PY, [
        '--match',
        matchInCache,
        '--scmd',
        scmdInCache,
        '--ref-dir',
        refDir,
        '--d2-data',
        tc.flag === '--export-pilot-server' ? srvDlls : cliDlls,
        '--repo-root',
        tmpRepo,
        '--pin-file',
        PIN_FILE,
        tc.flag,
        tc.out,
      ]);
      expect(res.status, `expected exit 2 for ${tc.out}`).toBe(2);
      expect(existsSync(tc.out), `must not create ${tc.out}`).toBe(false);
      expect(existsSync(tc.probe), `must not create parent ${tc.probe}`).toBe(false);
    }

    // Writing outside .cache/ succeeds ONLY with --allow-outside-cache, and disasm cache is NOT written outside .cache/
    const allowedSrv = join(outsideDir, 'exported-server');
    const rOk = runPython(QUERY_PY, [
      '--match',
      matchOutside, // outside .cache/ -> must disassemble in memory, never create outsideDir/disasm/
      '--ref-dir',
      refDir,
      '--d2-data',
      srvDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--export-pilot-server',
      allowedSrv,
      '--include-callees',
      '--allow-outside-cache',
    ]);
    expect(rOk.status, rOk.stderr).toBe(0);
    expect(existsSync(join(allowedSrv, '00-index.md'))).toBe(true);
    expect(existsSync(join(outsideDir, 'disasm'))).toBe(false);

    // Client export with --allow-outside-cache keeps noop compact (no C++ body expansion)
    const allowedCli = join(outsideDir, 'exported-client');
    const rCli = runPython(QUERY_PY, [
      '--scmd',
      scmdInCache,
      '--ref-dir',
      refDir,
      '--d2-data',
      cliDlls,
      '--repo-root',
      tmpRepo,
      '--pin-file',
      PIN_FILE,
      '--export-pilot-client',
      allowedCli,
      '--allow-outside-cache',
    ]);
    expect(rCli.status, rCli.stderr).toBe(0);
    expect(existsSync(join(allowedCli, '00-index.md'))).toBe(true);
    const block0 = readFileSync(join(allowedCli, '0x00-0x0F.md'), 'utf8');
    expect(block0).toContain('MARKER_UNIT_CHANGE_REAL_HANDLER');
    expect(block0).not.toContain('MARKER_IGNORE_SHARED_NOOP_DO_NOT_SHOW');
  });
});

// ============================================================================
// Group 5: audit_report_schema.py — arbitration, PII, clean-room, ROI, drafts
// ============================================================================
describe('Group 5: audit_report_schema.py', () => {
  interface RoiMetric {
    numerator: number | null;
    denominator: number | null;
    value: number | null;
    status: string;
  }
  interface RoiSummary {
    activeSpTargets: number;
    overallVerdict: string;
    sizeConflictCount: number;
    metrics: Record<string, RoiMetric>;
  }

  let sDir = '';
  let denyFile = '';
  let counter = 0;

  const VALID_PROOF = '6fc21000: __fastcall ecx=pGame; cmp eax, 0x10; jle 0x6fc21020; ret';

  function makeSrvMatchEntry(va: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      module: 'D2Game',
      va,
      name113c: `FN_${va}`,
      size: 64,
      kernFile: 'src/server/game/synth-113c.ts',
      tsSymbol: `FN_${va}_113c`,
      inPilot: true,
      isCanary: false,
      isCalleeOfCanary: false,
      isCallerContext: false,
      isUnreached: true,
      structural: false,
      subsystem: 'MonAI',
      confidence: 'exact',
      score: 100,
      signals: ['S1:tbl[0]+0'],
      matchKey: 'D2Game:00500001',
      refFile: 'Source/D2Game/Monster/Synth.cpp',
      refLines: [1, 10],
      refQualifiedName: 'D2Game::AI::Synth',
      candidates: [],
      flags: [],
      callers: [],
      callees: [],
      ...overrides,
    };
  }

  function makeScmdEntry(opcode: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const hex = `0x${opcode.toString(16).toUpperCase().padStart(2, '0')}`;
    return {
      opcode,
      opcodeHex: hex,
      d2netSize: 4,
      d2clientExpectedSize: 4,
      sizeConflict: false,
      refExpectedSize: 4,
      refConflict: false,
      handlerVa: '0x6FAB1010',
      unitHandlerVa: null,
      isNoop113c: false,
      handlerKind: 'direct',
      refHandler: 'D2Client::GAME::SCmd::SynthHandler',
      refUnitHandler: null,
      refFile: 'Source/D2Client/Game/SCmd.cpp',
      refLines: [1, 10],
      refTsvName: `SCMD_${hex}`,
      inRegistry: true,
      registryName: `Pkt_${hex}`,
      decoderFile: 'src/netproto/d2gs/s2c/misc.ts',
      decoderFn: 'decodeSynth',
      viaRareSwitch: false,
      eventTypes: ['SynthEvent'],
      sharedEventType: false,
      clientConsumers: ['src/client/world/world-event-applier.ts:1'],
      ...overrides,
    };
  }

  function makeFinding(
    id: string,
    track: 'server' | 'client',
    target: string,
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id,
      track,
      target,
      refAnchor: `REF_ANCHOR_SECRET_MARKER_XYZ redivivus@7accf83 Source/D2Game/Monster/Synth.cpp:1-10 (1.14d)`,
      diablo2WebFiles: [track === 'server' ? 'src/server/game/synth-113c.ts:10-20' : 'src/netproto/d2gs/s2c/npc.ts:15'],
      verdict: 'equivalent',
      secondaryTags: [],
      severity: 'info',
      summary: 'Matches local v1.13c DLL logic at 0x6FCC80C0@D2Game.dll.',
      dll113cEvidence: {
        dll: track === 'server' ? 'D2Game.dll' : 'D2Client.dll',
        va: track === 'server' ? '0x6FCC80C0' : '0x6FAB1010',
        objdumpProof: VALID_PROOF,
      },
      runtimeVerification: 'static_only',
      t3TriggerHint: null,
      disposition: 'no_action',
      giteaIssue: null,
      ...overrides,
    };
  }

  function wrapFindings(
    track: 'server' | 'client',
    findings: readonly Record<string, unknown>[],
    phase2Candidates: readonly unknown[] = [],
  ): Record<string, unknown> {
    return {
      schema: 'd2w-ref-audit-findings-v1',
      track,
      findings,
      phase2Candidates,
    };
  }

  function runCase(opts: {
    serverFindings?: unknown;
    clientFindings?: unknown;
    matchEntries?: readonly Record<string, unknown>[];
    scmdEntries?: readonly Record<string, unknown>[];
    checkOnly?: boolean;
    writeOutputs?: boolean;
    piiFile?: string;
    elapsed?: string;
    extraEnv?: Record<string, string>;
  }): { res: CmdResult; reportPath: string; issuesPath: string } {
    const caseDir = join(sDir, `c${++counter}`);
    const args: string[] = ['--repo-root', caseDir];
    if (opts.serverFindings !== undefined) {
      const p = join(caseDir, 'srv.json');
      writeJson(p, opts.serverFindings);
      args.push('--server-findings', p);
    }
    if (opts.clientFindings !== undefined) {
      const p = join(caseDir, 'cli.json');
      writeJson(p, opts.clientFindings);
      args.push('--client-findings', p);
    }
    if (opts.matchEntries !== undefined) {
      const p = join(caseDir, 'match.json');
      writeJson(p, { schema: 'd2w-ref-match-v1', scope: 'pilot', summary: {}, entries: opts.matchEntries });
      args.push('--match', p);
    }
    if (opts.scmdEntries !== undefined) {
      const p = join(caseDir, 'scmd.json');
      writeJson(p, { schema: 'd2w-scmd-map-v1', summary: {}, entries: opts.scmdEntries });
      args.push('--scmd', p);
    }
    if (opts.piiFile !== undefined) {
      args.push('--pii-denylist-file', opts.piiFile);
    }
    if (opts.elapsed !== undefined) {
      args.push('--elapsed', opts.elapsed);
    }
    const reportPath = join(caseDir, 'out', 'pilot-roi-report.md');
    const issuesPath = join(caseDir, 'out', 'gitea-issue-drafts.json');
    if (opts.writeOutputs) {
      args.push('--out-report', reportPath, '--out-issues', issuesPath);
    }
    if (opts.checkOnly) {
      args.push('--check-only');
    }
    return { res: runPython(SCHEMA_PY, args, opts.extraEnv), reportPath, issuesPath };
  }

  function parseRoiSummary(reportMd: string): RoiSummary {
    const m = /<!--\s*roi-summary:\s*(\{[^\n]+\})\s*-->/.exec(reportMd);
    expect(m, `Missing single-line <!-- roi-summary: {...} --> in report:\n${reportMd}`).not.toBeNull();
    return JSON.parse(m![1]!) as RoiSummary;
  }

  beforeAll(() => {
    sDir = join(rootTmp, 'g5');
    denyFile = join(sDir, 'fictional-denylist.txt');
    writeText(denyFile, '# fictional test denylist\n\nsecret_token_fixture\n');
  });

  it('accepts valid 1:N findings, normalizes D2Common:0x6FD803E0 & D2Game: prefix, allows bare __fastcall and 0x6FCC80C0@D2Game.dll, accepts bare list, and enforces unique-target & canary-callee coverage', () => {
    const matchEntries = [
      makeSrvMatchEntry('0x6FCC80C0', { isCanary: true, isUnreached: false }),
      makeSrvMatchEntry('0x6FC21000', { isUnreached: true }),
      makeSrvMatchEntry('0x6FD803E0', { module: 'D2Common', inPilot: false, isCalleeOfCanary: true, isUnreached: false }),
      makeSrvMatchEntry('0x6FC21090', { inPilot: false, isCallerContext: true, isUnreached: false }), // context only
    ];
    const validFindings = [
      // 1:N (two findings for 0x6FCC80C0)
      makeFinding('SRV-0x6FCC80C0-01', 'server', '0x6FCC80C0', {
        verdict: 'confirmed_113c_bug',
        severity: 'P1',
        disposition: 'deferred_phase2',
        groupKey: 'canary-mode',
        secondaryTags: ['missing_side_effect', 'class_of_bug_sweep'],
      }),
      makeFinding('SRV-0x6FCC80C0-02', 'server', '0x6FCC80C0', {
        verdict: 'equivalent',
        secondaryTags: ['naming_or_comment_drift'],
      }),
      // D2Game: prefix stripped + uppercased
      makeFinding('SRV-0x6FC21000-01', 'server', 'd2game:6fc21000', {
        t3TriggerHint: 'C2S walk near monster in Cold Plains',
      }),
      // Cross-module D2Common callee normalized to D2Common:0x6FD803E0
      makeFinding('SRV-0x6FCC80C0-callee-01', 'server', 'd2common:6fd803e0', {
        isCallee: true,
        parentTarget: '0x6FCC80C0',
        verdict: 'confirmed_113c_gap',
        severity: 'P1',
        disposition: 'gitea_issue_created',
        giteaIssue: 2150,
        groupKey: 'common-helper',
        dll113cEvidence: { dll: 'D2Common.dll', va: '0x6FD803E0', objdumpProof: VALID_PROOF },
      }),
    ];

    const ok = runCase({
      serverFindings: wrapFindings('server', validFindings),
      matchEntries,
      writeOutputs: true,
      piiFile: denyFile,
    });
    expect(ok.res.status, ok.res.stderr).toBe(0);
    const roi = parseRoiSummary(readFileSync(ok.reportPath, 'utf8'));
    expect(roi.overallVerdict).toBe('Incomplete');
    expect(roi.metrics['client_s2c_completeness']?.status).toBe('N/A');
    const drafts = JSON.parse(readFileSync(ok.issuesPath, 'utf8')) as {
      drafts: Array<{ dedupKey: string; targets: string[]; existingIssue: number | null }>;
    };
    const commonDraft = drafts.drafts.find((d) => d.dedupKey === 'ref-audit:server:p0p1:common-helper');
    expect(commonDraft?.targets).toEqual(['D2Common:0x6FD803E0']);
    expect(commonDraft?.existingIssue).toBe(2150);

    // Bare top-level list also accepted
    const bareOk = runCase({ serverFindings: validFindings, matchEntries, checkOnly: true });
    expect(bareOk.res.status, bareOk.res.stderr).toBe(0);

    // Missing core target 0x6FC21000 fails even though 2 findings exist for 0x6FCC80C0
    const missCore = runCase({
      serverFindings: wrapFindings('server', validFindings.filter((f) => f['id'] !== 'SRV-0x6FC21000-01')),
      matchEntries,
      checkOnly: true,
    });
    expect(missCore.res.status).toBe(1);

    // Missing isCalleeOfCanary target fails exit 1
    const missCallee = runCase({
      serverFindings: wrapFindings('server', validFindings.filter((f) => f['id'] !== 'SRV-0x6FCC80C0-callee-01')),
      matchEntries,
      checkOnly: true,
    });
    expect(missCallee.res.status).toBe(1);

    // Unflagged unknown extra server target fails exit 1
    const extraUnknown = runCase({
      serverFindings: wrapFindings('server', [...validFindings, makeFinding('SRV-EXTRA-01', 'server', '0x6FC29990')]),
      matchEntries,
      checkOnly: true,
    });
    expect(extraUnknown.res.status).toBe(1);

    // Malformed bare server target without 0x fails exit 1
    const badTarget = runCase({
      serverFindings: wrapFindings('server', [
        ...validFindings.filter((f) => f['id'] !== 'SRV-0x6FC21000-01'),
        makeFinding('SRV-BAD-01', 'server', '6FC21000'),
      ]),
      matchEntries,
      checkOnly: true,
    });
    expect(badTarget.res.status).toBe(1);
  });

  it('enforces arbitration proof gate, actionability, giteaIssue integrity, dual_slot_checked, cross-file duplicate id, secondaryTags, 4-DLL enum, and writes no partial outputs on failure', () => {
    const baseMatch = [makeSrvMatchEntry('0x6FC39740', { flags: ['deprecated_113c_monai', 'dual_slot_requires_check'] })];

    const invalidCases: Array<[string, Record<string, unknown>]> = [
      ['bug null evidence', { verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'deferred_phase2', secondaryTags: ['dual_slot_checked'], dll113cEvidence: null }],
      ['bug short proof (<20)', { verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'deferred_phase2', secondaryTags: ['dual_slot_checked'], dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC39740', objdumpProof: '   6fc39740: ret   ' } }],
      ['version_delta null evidence', { verdict: 'version_delta_113d_114d', severity: 'info', disposition: 'no_action', secondaryTags: ['dual_slot_checked'], dll113cEvidence: null }],
      ['version_delta short proof (<20)', { verdict: 'version_delta_113d_114d', severity: 'info', disposition: 'no_action', secondaryTags: ['dual_slot_checked'], dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC39740', objdumpProof: 'short proof 123' } }],
      ['gap severity=info', { verdict: 'confirmed_113c_gap', severity: 'info', disposition: 'deferred_phase2', secondaryTags: ['dual_slot_checked'] }],
      ['gap disposition=no_action', { verdict: 'confirmed_113c_gap', severity: 'P2', disposition: 'no_action', secondaryTags: ['dual_slot_checked'] }],
      ['gitea_issue_created null', { verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'gitea_issue_created', giteaIssue: null, secondaryTags: ['dual_slot_checked'] }],
      ['gitea_issue_created bool', { verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'gitea_issue_created', giteaIssue: true, secondaryTags: ['dual_slot_checked'] }],
      ['missing dual_slot_checked tag', { verdict: 'deprecated_or_unreachable', secondaryTags: [] }],
      ['invalid secondaryTags format', { verdict: 'equivalent', secondaryTags: ['dual_slot_checked', 'Bad-Tag'] }],
      ['unknown DLL outside 4-DLL enum', { verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'deferred_phase2', secondaryTags: ['dual_slot_checked'], dll113cEvidence: { dll: 'D2Win.dll', va: '0x6FC39740', objdumpProof: VALID_PROOF } }],
    ];

    for (const [label, overrides] of invalidCases) {
      const { res, reportPath, issuesPath } = runCase({
        serverFindings: wrapFindings('server', [makeFinding('SRV-1', 'server', '0x6FC39740', overrides)]),
        matchEntries: baseMatch,
        writeOutputs: true,
      });
      expect(res.status, `case "${label}" must fail with exit 1`).toBe(1);
      expect(existsSync(reportPath), `case "${label}" must not write partial report`).toBe(false);
      expect(existsSync(issuesPath), `case "${label}" must not write partial issues`).toBe(false);
    }

    // D2Net.dll and D2Client.dll accepted in 4-DLL enum
    const netOk = runCase({
      clientFindings: wrapFindings('client', [
        makeFinding('CLI-1', 'client', 'S2C:0x00', {
          dll113cEvidence: { dll: 'D2Net.dll', va: '0x6FBFA900', objdumpProof: VALID_PROOF },
        }),
      ]),
      scmdEntries: [makeScmdEntry(0x00)],
      checkOnly: true,
    });
    expect(netOk.res.status, netOk.res.stderr).toBe(0);

    // Cross-file duplicate id fails exit 1
    const dupId = runCase({
      serverFindings: wrapFindings('server', [makeFinding('DUP-ID-01', 'server', '0x6FC39740', { secondaryTags: ['dual_slot_checked'] })]),
      clientFindings: wrapFindings('client', [makeFinding('DUP-ID-01', 'client', 'S2C:0x00')]),
      matchEntries: baseMatch,
      scmdEntries: [makeScmdEntry(0x00)],
      checkOnly: true,
    });
    expect(dupId.res.status).toBe(1);
  });

  it('catches fictional PII patterns and --pii-denylist-file terms while allowing 0x6FCC80C0@D2Game.dll', () => {
    const matchEntries = [makeSrvMatchEntry('0x6FC21000', { isUnreached: false })];
    const piiPayloads: Array<[string, string]> = [
      ['unix home path', 'See /home/exampleuser/x for trace'],
      ['corp home path', 'Stored at /usr/local/corp/home/alice/tmp'],
      ['windows users path', 'Copied from C:\\Users\\bob\\file.txt'],
      ['email address', 'Contact alice@example.com for details'],
      ['external denylist term', 'Leaked SECRET_TOKEN_FIXTURE here'],
    ];

    for (const [label, summary] of piiPayloads) {
      const { res } = runCase({
        serverFindings: wrapFindings('server', [makeFinding('SRV-PII', 'server', '0x6FC21000', { summary })]),
        matchEntries,
        piiFile: denyFile,
        checkOnly: true,
      });
      expect(res.status, `PII case "${label}" must exit 1`).toBe(1);
    }

    // Explicit missing --pii-denylist-file fails closed (exit 1)
    const missingDeny = runCase({
      serverFindings: wrapFindings('server', [makeFinding('SRV-OK', 'server', '0x6FC21000')]),
      matchEntries,
      piiFile: join(sDir, 'does-not-exist-denylist.txt'),
      checkOnly: true,
    });
    expect(missingDeny.res.status).toBe(1);

    // Binary VA@DLL citation must NOT be false-flagged as email PII
    const binaryCiteOk = runCase({
      serverFindings: wrapFindings('server', [
        makeFinding('SRV-OK', 'server', '0x6FC21000', {
          summary: 'Verified 0x6FCC80C0@D2Game.dll and 0x6FB5DFD0@D2Client.dll cleanly.',
        }),
      ]),
      matchEntries,
      piiFile: denyFile,
      checkOnly: true,
    });
    expect(binaryCiteOk.res.status, binaryCiteOk.res.stderr).toBe(0);
  });

  it('catches all 9 clean-room patterns and Gitea 1.13c-only non-1.13c references even under --check-only while allowing bare __fastcall in objdumpProof', () => {
    const matchEntries = [makeSrvMatchEntry('0x6FC21000', { isUnreached: false })];
    const cleanRoomPayloads: Array<[string, string]> = [
      ['static_assert(', 'Confirmed via static_assert(sizeof(X) == 4) in header'],
      ['D2_NEW_POOL_AT(', 'Uses D2_NEW_POOL_AT(pool, 1, "a.cpp", 10)'],
      ['D2_ALLOC_POOL_AT(', 'Uses D2_ALLOC_POOL_AT(pool, 16, "a.cpp", 10)'],
      ['D2_FREE_POOL_AT(', 'Uses D2_FREE_POOL_AT(pool, ptr, "a.cpp", 10)'],
      ['D2_STATIC_GUARD(', 'Marked by D2_STATIC_GUARD(arr, "Ns::arr")'],
      ['D2_GLOBAL_GUARD(', 'Marked by D2_GLOBAL_GUARD(tbl, "Ns::tbl")'],
      ['ghidra-mcp banner', 'Header says Auto-generated by ghidra-mcp tool'],
      ['1.14d mac comment', 'Note // 1.14d mac: different register'],
      ['multiline __fastcall def', 'void __fastcall Ns::Foo(int a)\n{\n  return;\n}'],
    ];

    for (const [label, summary] of cleanRoomPayloads) {
      const { res } = runCase({
        serverFindings: wrapFindings('server', [makeFinding('SRV-CR', 'server', '0x6FC21000', { summary })]),
        matchEntries,
        checkOnly: true,
      });
      expect(res.status, `clean-room pattern "${label}" must exit 1 under --check-only`).toBe(1);
    }

    // Also caught inside objdumpProof
    const proofLeak = runCase({
      serverFindings: wrapFindings('server', [
        makeFinding('SRV-CR-P', 'server', '0x6FC21000', {
          dll113cEvidence: {
            dll: 'D2Game.dll',
            va: '0x6FC21000',
            objdumpProof: 'D2_STATIC_GUARD_BSS(foo, "bar") padding to twenty',
          },
        }),
      ]),
      matchEntries,
      checkOnly: true,
    });
    expect(proofLeak.res.status).toBe(1);

    // Gitea 1.13c-only gate catches non-1.13c references in confirmed finding summary even under --check-only!
    const giteaLeaks = [
      'Confirmed in redivivus analysis of handler',
      'Per jaenster repository notes',
      'Differs from 1.14d implementation',
      'Changed in 1.13d patch notes',
      'See Source/D2Game/Monster/AiThink4.cpp for details',
      'Listed inside SCmd.cpp.map table',
    ];
    for (const badSummary of giteaLeaks) {
      const { res } = runCase({
        serverFindings: wrapFindings('server', [
          makeFinding('SRV-GL', 'server', '0x6FC21000', {
            verdict: 'confirmed_113c_bug',
            severity: 'P1',
            disposition: 'deferred_phase2',
            summary: badSummary,
          }),
        ]),
        matchEntries,
        checkOnly: true,
      });
      expect(res.status, `Gitea 1.13c-only gate must reject "${badSummary}" under --check-only`).toBe(1);
    }

    // Bare __fastcall in objdumpProof passes cleanly
    const bareCc = runCase({
      serverFindings: wrapFindings('server', [
        makeFinding('SRV-CC-OK', 'server', '0x6FC21000', {
          verdict: 'confirmed_113c_bug',
          severity: 'P1',
          disposition: 'deferred_phase2',
          summary: 'Missing mode speed byte assignment verified in D2Game.dll 0x6FC21000.',
          dll113cEvidence: {
            dll: 'D2Game.dll',
            va: '0x6FC21000',
            objdumpProof: '6fc21000: __fastcall (ecx=pGame, edx=pUnit) mov byte ptr [esp+0x35], bl; ret',
          },
        }),
      ]),
      matchEntries,
      checkOnly: true,
    });
    expect(bareCc.res.status, bareCc.res.stderr).toBe(0);
  });

  it('computes all 5 ROI formulas accurately across Go, Conditional (15.5% & 74.5% continuous boundaries), No-Go, activeSpTargets dual-slot retention, and activeSpTargets==0 N/A', () => {
    // --- Case A: Exact Go boundaries (0.85, 0.98, 0.15, 5, 0.75) + dual-slot retained vs excluded ---
    const buildGoFixture = (dualSlotReachable: boolean) => {
      const matchEntries: Record<string, unknown>[] = [];
      const srvFindings: Record<string, unknown>[] = [];
      for (let i = 0; i < 20; i++) {
        const va = `0x6FC2${(0x1000 + i * 0x10).toString(16).toUpperCase()}`;
        const confidence = i < 17 ? 'exact' : 'medium'; // 17/20 = 0.85 -> Go
        // activeSpTargets design:
        // i=0,1,2: normal unreached SP (all 3 have t3TriggerHint)
        // i=3: dual-slot deprecated (no hint; retained iff reachable => activeSpTargets=4 [3/4=0.75 Go] else 3 [3/3=1.0])
        // i=4: deprecated-only (excluded)
        // i=5: unreferenced-only (excluded)
        // i=6: structural + unreferenced (excluded ONLY in structural)
        // i=7..19: isUnreached=false
        let isUnreached = false;
        let structural = false;
        let flags: string[] = [];
        let secondaryTags: string[] = [];
        let hint: string | null = null;
        if (i <= 2) {
          isUnreached = true;
          hint = `Pure C2S trigger path ${i}`;
        } else if (i === 3) {
          isUnreached = true;
          flags = ['deprecated_113c_monai', 'dual_slot_requires_check'];
          secondaryTags = ['dual_slot_checked'];
          hint = '   '; // whitespace-only -> NOT counted
        } else if (i === 4) {
          isUnreached = true;
          flags = ['deprecated_113c_monai'];
        } else if (i === 5) {
          isUnreached = true;
          flags = ['unreferenced_113c_monai'];
        } else if (i === 6) {
          isUnreached = true;
          structural = true;
          flags = ['unreferenced_113c_monai'];
        }
        matchEntries.push(makeSrvMatchEntry(va, { confidence, isUnreached, structural, flags }));

        // Verdicts across 20 server targets:
        // i=0..4 -> confirmed P1 (5 unique, unless i=3 unreachable -> shift to i=5)
        // Make i=3 equivalent (reachable) or deprecated_or_unreachable (unreachable)
        // Put 5 P1 bugs on i=7..11, 12 P2 gaps on i=0..2, 4..6, 12..17 (total 17 bug+gap), 3 vd on i=18..19 + client 0x00 => 3/20 = 0.15 Go!
        let verdict = 'equivalent';
        let severity = 'info';
        let disposition = 'no_action';
        if (i === 3) {
          verdict = dualSlotReachable ? 'equivalent' : 'deprecated_or_unreachable';
        } else if (i >= 7 && i <= 11) {
          verdict = 'confirmed_113c_bug';
          severity = 'P1';
          disposition = 'deferred_phase2';
        } else if (i <= 2 || (i >= 4 && i <= 6) || (i >= 12 && i <= 17)) {
          verdict = 'confirmed_113c_gap';
          severity = 'P2';
          disposition = 'deferred_phase2';
        } else {
          verdict = 'version_delta_113d_114d';
        }
        srvFindings.push(
          makeFinding(`SRV-GO-${i}`, 'server', va, {
            verdict,
            severity,
            disposition,
            secondaryTags,
            t3TriggerHint: hint,
          }),
        );
      }
      // 50 client entries: 49 valid + 1 refConflict=true => 49/50 = 0.98 Go; 1 of the 49 has sizeConflict=true
      const scmdEntries = Array.from({ length: 50 }, (_, op) =>
        makeScmdEntry(op, { refConflict: op === 49, sizeConflict: op === 1 }),
      );
      const cliFindings = Array.from({ length: 50 }, (_, op) =>
        makeFinding(`CLI-GO-${op}`, 'client', `S2C:0x${op.toString(16).toUpperCase().padStart(2, '0')}`, {
          verdict: op === 0 ? 'version_delta_113d_114d' : 'equivalent',
        }),
      );
      return { matchEntries, srvFindings, scmdEntries, cliFindings };
    };

    const goA = buildGoFixture(true);
    const runGoA = runCase({
      serverFindings: wrapFindings('server', goA.srvFindings, ['Deep UI subsystem']),
      clientFindings: wrapFindings('client', goA.cliFindings),
      matchEntries: goA.matchEntries,
      scmdEntries: goA.scmdEntries,
      elapsed: '12m 34s',
      writeOutputs: true,
    });
    expect(runGoA.res.status, runGoA.res.stderr).toBe(0);
    const reportA = readFileSync(runGoA.reportPath, 'utf8');
    expect(reportA).toContain('**Overall Verdict:** Go');
    expect(reportA).toContain('12m 34s');
    expect(reportA).toContain('48/50'); // transparent not refConflict and not sizeConflict side-note
    const roiA = parseRoiSummary(reportA);
    expect(roiA.overallVerdict).toBe('Go');
    expect(roiA.activeSpTargets).toBe(4);
    expect(roiA.sizeConflictCount).toBe(1);
    expect(roiA.metrics['server_l1_auto_match']).toMatchObject({ numerator: 17, denominator: 20, status: 'Go' });
    expect(roiA.metrics['client_s2c_completeness']).toMatchObject({ numerator: 49, denominator: 50, status: 'Go' });
    expect(roiA.metrics['version_delta_fp_rate']).toMatchObject({ numerator: 3, denominator: 20, status: 'Go' });
    expect(roiA.metrics['actionable_p0_p1']).toMatchObject({ numerator: 5, denominator: null, status: 'Go', value: 5 });
    expect(roiA.metrics['t3_trigger_hint_yield']).toMatchObject({ numerator: 3, denominator: 4, status: 'Go' });

    // Dual-slot unreachable => excluded from activeSpTargets (4 -> 3)
    const goUnreach = buildGoFixture(false);
    const runGoUnreach = runCase({
      serverFindings: wrapFindings('server', goUnreach.srvFindings),
      clientFindings: wrapFindings('client', goUnreach.cliFindings),
      matchEntries: goUnreach.matchEntries,
      scmdEntries: goUnreach.scmdEntries,
      writeOutputs: true,
    });
    expect(runGoUnreach.res.status, runGoUnreach.res.stderr).toBe(0);
    const roiUnreach = parseRoiSummary(readFileSync(runGoUnreach.reportPath, 'utf8'));
    expect(roiUnreach.activeSpTargets).toBe(3);
    expect(roiUnreach.metrics['t3_trigger_hint_yield']).toMatchObject({ numerator: 3, denominator: 3, status: 'Go' });

    // --- Case B: Continuous boundaries (84.5%, 97%, 15.5%, 3, 74.5%) => all Conditional ---
    const condMatch: Record<string, unknown>[] = [];
    const condSrv: Record<string, unknown>[] = [];
    for (let i = 0; i < 200; i++) {
      const va = `0x6FC3${(0x0000 + i * 0x10).toString(16).toUpperCase().padStart(4, '0')}`;
      condMatch.push(makeSrvMatchEntry(va, { confidence: i < 169 ? 'high' : 'unmatched', isUnreached: true }));
      const isP1 = i < 3;
      const isP2 = i >= 3 && i < 169;
      condSrv.push(
        makeFinding(`SRV-C-${i}`, 'server', va, {
          verdict: isP1 ? 'confirmed_113c_bug' : isP2 ? 'confirmed_113c_gap' : 'version_delta_113d_114d',
          severity: isP1 ? 'P1' : isP2 ? 'P2' : 'info',
          disposition: isP1 || isP2 ? 'deferred_phase2' : 'no_action',
          t3TriggerHint: i < 149 ? 'Walk and trigger via C2S' : null,
        }),
      );
    }
    const condScmd = Array.from({ length: 100 }, (_, op) => makeScmdEntry(op, { refConflict: op >= 97 }));
    const condCli = Array.from({ length: 100 }, (_, op) =>
      makeFinding(`CLI-C-${op}`, 'client', `S2C:0x${op.toString(16).toUpperCase().padStart(2, '0')}`),
    );
    const runCond = runCase({
      serverFindings: wrapFindings('server', condSrv),
      clientFindings: wrapFindings('client', condCli),
      matchEntries: condMatch,
      scmdEntries: condScmd,
      writeOutputs: true,
    });
    expect(runCond.res.status, runCond.res.stderr).toBe(0);
    const roiCond = parseRoiSummary(readFileSync(runCond.reportPath, 'utf8'));
    expect(roiCond.overallVerdict).toBe('Conditional');
    expect(roiCond.metrics['server_l1_auto_match']?.status).toBe('Conditional'); // 169/200 = 84.5%
    expect(roiCond.metrics['client_s2c_completeness']?.status).toBe('Conditional'); // 97/100 = 97.0%
    expect(roiCond.metrics['version_delta_fp_rate']?.status).toBe('Conditional'); // 31/200 = 15.5%
    expect(roiCond.metrics['version_delta_fp_rate']?.value).toBeCloseTo(0.155, 4);
    expect(roiCond.metrics['actionable_p0_p1']?.status).toBe('Conditional'); // 3
    expect(roiCond.metrics['t3_trigger_hint_yield']?.status).toBe('Conditional'); // 149/200 = 74.5%
    expect(roiCond.metrics['t3_trigger_hint_yield']?.value).toBeCloseTo(0.745, 4);

    // --- Case C: No-Go (>= 2 metrics No-Go) ---
    const ngMatch = Array.from({ length: 10 }, (_, i) =>
      makeSrvMatchEntry(`0x6FC400${i}0`, { confidence: i < 5 ? 'exact' : 'unmatched', isUnreached: i < 5 }),
    );
    const ngSrv = Array.from({ length: 10 }, (_, i) =>
      makeFinding(`SRV-NG-${i}`, 'server', `0x6FC400${i}0`, {
        verdict: i === 0 ? 'confirmed_113c_bug' : i <= 2 ? 'version_delta_113d_114d' : 'equivalent',
        severity: i === 0 ? 'P1' : 'info',
        disposition: i === 0 ? 'deferred_phase2' : 'no_action',
        t3TriggerHint: i === 0 ? 'trigger' : null,
      }),
    );
    const ngScmd = Array.from({ length: 10 }, (_, op) => makeScmdEntry(op, { refConflict: op >= 8 }));
    const ngCli = Array.from({ length: 10 }, (_, op) =>
      makeFinding(`CLI-NG-${op}`, 'client', `S2C:0x0${op}`),
    );
    const runNg = runCase({
      serverFindings: wrapFindings('server', ngSrv),
      clientFindings: wrapFindings('client', ngCli),
      matchEntries: ngMatch,
      scmdEntries: ngScmd,
      writeOutputs: true,
    });
    expect(runNg.res.status, runNg.res.stderr).toBe(0);
    const roiNg = parseRoiSummary(readFileSync(runNg.reportPath, 'utf8'));
    expect(roiNg.overallVerdict).toBe('No-Go');
    expect(roiNg.metrics['server_l1_auto_match']?.status).toBe('No-Go');
    expect(roiNg.metrics['client_s2c_completeness']?.status).toBe('No-Go');
    expect(roiNg.metrics['version_delta_fp_rate']?.status).toBe('No-Go');
    expect(roiNg.metrics['actionable_p0_p1']?.status).toBe('No-Go');
    expect(roiNg.metrics['t3_trigger_hint_yield']?.status).toBe('No-Go');

    // --- Case D: activeSpTargets == 0 -> Metric 5 N/A (no div-by-zero), overall Incomplete ---
    const emptySp = runCase({
      serverFindings: wrapFindings('server', [makeFinding('SRV-Z', 'server', '0x6FC50000')]),
      clientFindings: wrapFindings('client', [makeFinding('CLI-Z', 'client', 'S2C:0x00')]),
      matchEntries: [makeSrvMatchEntry('0x6FC50000', { isUnreached: false })],
      scmdEntries: [makeScmdEntry(0x00)],
      writeOutputs: true,
    });
    expect(emptySp.res.status, emptySp.res.stderr).toBe(0);
    const roiEmpty = parseRoiSummary(readFileSync(emptySp.reportPath, 'utf8'));
    expect(roiEmpty.activeSpTargets).toBe(0);
    expect(roiEmpty.metrics['t3_trigger_hint_yield']?.status).toBe('N/A');
    expect(roiEmpty.overallVerdict).toBe('Incomplete');
  });

  it('generates gitea-issue-drafts.json with P0/P1 clustering, P2 rollups, existingIssue, fixed_in_pilot exclusion, mutually exclusive comment2126 (or null when server omitted), conflict rejection, and zero leaks', () => {
    const matchEntries = [
      makeSrvMatchEntry('0x6FC60000', { isUnreached: true, subsystem: 'MonAI' }), // P1 existingIssue=2201
      makeSrvMatchEntry('0x6FC60010', { isUnreached: false, isCanary: true, subsystem: 'MonAI' }), // P0 fixed_in_pilot (excluded!)
      makeSrvMatchEntry('0x6FC60020', { isUnreached: true, subsystem: 'Combat/SUnitDmg' }), // P2 rollup
      makeSrvMatchEntry('0x6FC60030', { isUnreached: true, structural: true, flags: ['unreferenced_113c_monai'] }), // structural ONLY
      makeSrvMatchEntry('0x6FC60040', { isUnreached: true, flags: ['unreferenced_113c_monai'] }), // unreferenced
      makeSrvMatchEntry('0x6FC60050', { isUnreached: true, flags: ['deprecated_113c_monai'] }), // deprecated
    ];
    const srvFindings = [
      makeFinding('SRV-D1', 'server', '0x6FC60000', {
        verdict: 'confirmed_113c_bug',
        severity: 'P1',
        disposition: 'gitea_issue_created',
        giteaIssue: 2201,
        groupKey: 'monai-target',
        t3TriggerHint: 'Approach unit in Act 1',
      }),
      makeFinding('SRV-D2', 'server', '0x6FC60010', {
        verdict: 'confirmed_113c_bug',
        severity: 'P0',
        disposition: 'fixed_in_pilot',
        fixedCommit: 'deadbeef',
        groupKey: 'canary-fixed',
      }),
      makeFinding('SRV-D3', 'server', '0x6FC60020', {
        verdict: 'confirmed_113c_gap',
        severity: 'P2',
        disposition: 'deferred_phase2',
        t3TriggerHint: 'Trigger melee hit',
      }),
      makeFinding('SRV-D4', 'server', '0x6FC60030', { verdict: 'deprecated_or_unreachable' }),
      makeFinding('SRV-D5', 'server', '0x6FC60040', { verdict: 'deprecated_or_unreachable' }),
      makeFinding('SRV-D6', 'server', '0x6FC60050', { verdict: 'deprecated_or_unreachable' }),
    ];

    const scmdEntries = [0x01, 0x02, 0x03, 0x04].map((op) => makeScmdEntry(op));
    const cliFindings = [
      makeFinding('CLI-D1', 'client', 'S2C:0x01', {
        verdict: 'confirmed_113c_bug',
        severity: 'P1',
        disposition: 'deferred_phase2',
        groupKey: 's2c-npc-interaction',
      }),
      makeFinding('CLI-D2', 'client', 'S2C:0x02', {
        verdict: 'confirmed_113c_gap',
        severity: 'P0',
        disposition: 'deferred_phase2',
        groupKey: 's2c-npc-interaction', // same cluster -> elevated to P0!
      }),
      makeFinding('CLI-D3', 'client', 'S2C:0x03', {
        verdict: 'confirmed_113c_gap',
        severity: 'P2',
        disposition: 'deferred_phase2',
        groupKey: 'layer-a',
      }),
      makeFinding('CLI-D4', 'client', 'S2C:0x04', {
        verdict: 'confirmed_113c_bug',
        severity: 'P2',
        disposition: 'deferred_phase2',
        groupKey: 'layer-b', // still rolled up into single client p2-rollup!
      }),
    ];

    const dual = runCase({
      serverFindings: wrapFindings('server', srvFindings),
      clientFindings: wrapFindings('client', cliFindings),
      matchEntries,
      scmdEntries,
      writeOutputs: true,
    });
    expect(dual.res.status, dual.res.stderr).toBe(0);

    const rawDrafts = readFileSync(dual.issuesPath, 'utf8');
    const reportMd = readFileSync(dual.reportPath, 'utf8');
    expect(reportMd).toContain('deadbeef');

    // Zero refAnchor / non-1.13c / C++ leak anywhere in gitea-issue-drafts.json
    expect(rawDrafts).not.toContain('REF_ANCHOR_SECRET_MARKER_XYZ');
    expect(rawDrafts).not.toMatch(/\bredivivus\b|\bjaenster\b|\b1\.14[a-d]\b|\b1\.13d\b|\.cpp\.map\b|Source\/D2/i);
    expect(rawDrafts).not.toMatch(/D2_(?:STATIC|GLOBAL)_GUARD|D2_(?:NEW|ALLOC|FREE)_POOL_AT|static_assert\s*\(/);

    const draftsDoc = JSON.parse(rawDrafts) as {
      schema: string;
      drafts: Array<{
        dedupKey: string;
        kind: string;
        track: string;
        severity: string;
        findingIds: string[];
        targets: string[];
        existingIssue: number | null;
        body: string;
      }>;
      comment2126: {
        issueNumber: number;
        activeSpTotal: number;
        coveredVas: string[];
        excludedVas: { structural: string[]; deprecated: string[]; unreferenced: string[] };
        body: string;
      } | null;
    };

    expect(draftsDoc.schema).toBe('d2w-gitea-drafts-v1');
    // Sorted by (severity_rank, track, dedupKey): P0 client, P1 server, P2 client, P2 server (fixed_in_pilot excluded!)
    expect(draftsDoc.drafts.map((d) => d.dedupKey)).toEqual([
      'ref-audit:client:p0p1:s2c-npc-interaction',
      'ref-audit:server:p0p1:monai-target',
      'ref-audit:client:p2-rollup',
      'ref-audit:server:p2-rollup',
    ]);
    expect(draftsDoc.drafts[0]).toMatchObject({
      kind: 'p0p1_cluster',
      severity: 'P0',
      existingIssue: null,
    });
    expect([...draftsDoc.drafts[0]!.findingIds].sort()).toEqual(['CLI-D1', 'CLI-D2']);
    expect(draftsDoc.drafts[0]!.body).toContain('<!-- dedupKey: ref-audit:client:p0p1:s2c-npc-interaction -->');

    expect(draftsDoc.drafts[1]).toMatchObject({
      kind: 'p0p1_cluster',
      severity: 'P1',
      existingIssue: 2201,
    });
    expect(draftsDoc.drafts[2]).toMatchObject({ kind: 'p2_rollup', severity: 'P2' });
    expect([...draftsDoc.drafts[2]!.findingIds].sort()).toEqual(['CLI-D3', 'CLI-D4']);
    expect(draftsDoc.drafts[3]).toMatchObject({ kind: 'p2_rollup', severity: 'P2', findingIds: ['SRV-D3'] });

    // comment2126 mutually exclusive excludedVas + dedupKey marker
    expect(draftsDoc.comment2126).not.toBeNull();
    expect(draftsDoc.comment2126!.issueNumber).toBe(2126);
    expect(draftsDoc.comment2126!.activeSpTotal).toBe(2);
    expect([...draftsDoc.comment2126!.coveredVas].sort()).toEqual(['0x6FC60000', '0x6FC60020']);
    expect(draftsDoc.comment2126!.excludedVas.structural).toEqual(['0x6FC60030']);
    expect(draftsDoc.comment2126!.excludedVas.unreferenced).toEqual(['0x6FC60040']); // 0x6FC60030 NOT duplicated!
    expect(draftsDoc.comment2126!.excludedVas.deprecated).toEqual(['0x6FC60050']);
    expect(draftsDoc.comment2126!.body).toContain('<!-- dedupKey: ref-audit:comment:2126 -->');

    // Client-only run emits comment2126: null
    const cliOnly = runCase({
      clientFindings: wrapFindings('client', cliFindings),
      scmdEntries,
      writeOutputs: true,
    });
    expect(cliOnly.res.status, cliOnly.res.stderr).toBe(0);
    const cliDrafts = JSON.parse(readFileSync(cliOnly.issuesPath, 'utf8')) as { comment2126: unknown };
    expect(cliDrafts.comment2126).toBeNull();

    // Conflicting giteaIssue numbers in the same P0/P1 cluster fails exit 1
    const conflictCluster = runCase({
      clientFindings: wrapFindings('client', [
        makeFinding('CLI-X1', 'client', 'S2C:0x01', {
          verdict: 'confirmed_113c_bug',
          severity: 'P1',
          disposition: 'gitea_issue_created',
          giteaIssue: 2201,
          groupKey: 'same-cluster',
        }),
        makeFinding('CLI-X2', 'client', 'S2C:0x02', {
          verdict: 'confirmed_113c_bug',
          severity: 'P1',
          disposition: 'gitea_issue_created',
          giteaIssue: 2202,
          groupKey: 'same-cluster',
        }),
      ]),
      scmdEntries: [makeScmdEntry(0x01), makeScmdEntry(0x02)],
      checkOnly: true,
    });
    expect(conflictCluster.res.status).toBe(1);
  });
});

// ============================================================================
// G6: Phase 2 dual-track extensions (read_exports, assertion index,
//     clientDispatchTables, --s3-rounds, --match-client-anchors,
//     --export-server-stage, --client-va, --export-client-stage, --mode phase2)
// ============================================================================

describe('G6: Phase 2 ref-audit toolchain extensions', () => {
  function buildExportRdata(
    rdataRva: number,
    ordinalBase: number,
    slots: ReadonlyArray<
      | { readonly kind: 'empty' }
      | { readonly kind: 'forward'; readonly target: string }
      | { readonly kind: 'fn'; readonly rva: number; readonly name?: string }
    >,
  ): { readonly data: Buffer; readonly expRva: number; readonly expSize: number } {
    const buf = Buffer.alloc(0x800, 0);
    // Reserve [0x000..0x200) for IMAGE_EXPORT_DIRECTORY + tables + forward strings
    const expOff = 0x000;
    const expRva = rdataRva + expOff;
    const addrOff = 0x040;
    const namedEntries: Array<{ idx: number; name: string }> = [];
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i]!;
      if (s.kind === 'fn' && s.name) namedEntries.push({ idx: i, name: s.name });
    }
    const namePtrOff = addrOff + slots.length * 4;
    const nameOrdOff = namePtrOff + namedEntries.length * 4;
    let strOff = alignUp(nameOrdOff + namedEntries.length * 2, 4);

    // Write AddressOfFunctions
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i]!;
      if (s.kind === 'empty') {
        buf.writeUInt32LE(0, addrOff + i * 4);
      } else if (s.kind === 'forward') {
        const fwdRva = rdataRva + strOff;
        const enc = Buffer.from(s.target, 'ascii');
        enc.copy(buf, strOff);
        buf[strOff + enc.length] = 0;
        strOff += enc.length + 1;
        buf.writeUInt32LE(fwdRva >>> 0, addrOff + i * 4);
      } else {
        buf.writeUInt32LE(s.rva >>> 0, addrOff + i * 4);
      }
    }

    // Write AddressOfNames + AddressOfNameOrdinals
    for (let ni = 0; ni < namedEntries.length; ni++) {
      const ne = namedEntries[ni]!;
      const nRva = rdataRva + strOff;
      const enc = Buffer.from(ne.name, 'ascii');
      enc.copy(buf, strOff);
      buf[strOff + enc.length] = 0;
      strOff += enc.length + 1;
      buf.writeUInt32LE(nRva >>> 0, namePtrOff + ni * 4);
      buf.writeUInt16LE(ne.idx, nameOrdOff + ni * 2);
    }

    const expSize = alignUp(Math.max(0x40, strOff), 16);
    buf.writeUInt32LE(ordinalBase >>> 0, expOff + 16);
    buf.writeUInt32LE(slots.length >>> 0, expOff + 20);
    buf.writeUInt32LE(namedEntries.length >>> 0, expOff + 24);
    buf.writeUInt32LE((rdataRva + addrOff) >>> 0, expOff + 28);
    buf.writeUInt32LE((rdataRva + namePtrOff) >>> 0, expOff + 32);
    buf.writeUInt32LE((rdataRva + nameOrdOff) >>> 0, expOff + 36);
    return { data: buf, expRva, expSize };
  }

  it('PeImage.read_exports parses named/ordinal exports, skips empty/forwarded slots, and handles missing export dir; find_string_and_assertion_hits maps hits per function', () => {
    const dir = join(rootTmp, 'g6-pe');
    const BASE = 0x6f9b0000;
    const TEXT = BASE + 0x1000;
    const RDATA = BASE + 0x2000;

    const text = Buffer.alloc(0x200, 0xcc);
    const { data: rdata, expRva, expSize } = buildExportRdata(0x2000, 10000, [
      { kind: 'fn', rva: 0x1000, name: 'PlayVoice' }, // ord 10000, named
      { kind: 'empty' }, // ord 10001, skipped
      { kind: 'forward', target: 'FOG.#10042' }, // ord 10002, forwarded, skipped
      { kind: 'fn', rva: 0x1040 }, // ord 10003, ordinal-only
    ]);
    const srcVa = writeCStringAt(rdata, RDATA, RDATA + 0x400, '..\\Source\\D2Sound\\SndMix.cpp');
    const msgVa = writeCStringAt(rdata, RDATA, RDATA + 0x440, 'UniqueAudioMixerInitFailure');

    // fn0 @ TEXT+0x00: assertion (sndmix.cpp, 123) + calls fn1 @ TEXT+0x40
    writeCodeAt(text, TEXT, TEXT + 0x00, [
      ...x86PushImm32(123),
      ...x86PushImm32(srcVa),
      ...x86CallRel32(TEXT + 10, TEXT + 0x40),
      0xc3,
    ]);
    // fn1 @ TEXT+0x40 (after int3 padding): unique string
    writeCodeAt(text, TEXT, TEXT + 0x40, [...x86PushImm32(msgVa), 0xc3]);

    // Also verify fall-through NOP/LEA padding AND `jmp <next>; lea ecx,[ecx+0x0]` loop alignment
    // do NOT split a function or misattribute an assertion (only int3 / real terminator+pad does).
    const loopSrcVa = writeCStringAt(rdata, RDATA, RDATA + 0x480, '..\\Source\\D2Sound\\SndLoop.cpp');
    // fn2 @ TEXT+0x80:
    //   0x80: xor eax,eax (2B: 33 c0)
    //   0x82: nop (1B: 90)                           -- fall-through NOP (must NOT split!)
    //   0x83: lea ecx,[ecx+0x0] (3B: 8d 49 00)       -- fall-through LEA pad (must NOT split!)
    //   0x86: jmp TEXT+0x90 (2B: eb 08)              -- MSVC loop header jump over pad
    //   0x88: lea esp,[esp+0x0] (4B: 8d 64 24 00)    -- aligned pad
    //   0x8c: nop; nop; mov edi,edi (4B: 90 90 8b ff)-- aligned pad incl. mov edi,edi
    //   0x90: push 456; push loopSrcVa; ret          -- MUST attribute to TEXT+0x80, not 0x86/0x8e/0x90!
    writeCodeAt(text, TEXT, TEXT + 0x80, [
      0x33, 0xc0,
      0x90,
      0x8d, 0x49, 0x00,
      0xeb, 0x08,
      0x8d, 0x64, 0x24, 0x00,
      0x90, 0x90, 0x8b, 0xff,
      ...x86PushImm32(456),
      ...x86PushImm32(loopSrcVa),
      0xc3,
    ]);
    // fn3 @ TEXT+0xA0 preceded by ret + nop padding (real inter-function gap, must split!)
    // fn2 ends at 0x90 + 5 + 5 + 1 = 0x9B; put 5 NOPs at 0x9B..0x9F, fn3 at 0xA0
    writeCodeAt(text, TEXT, TEXT + 0x9b, [0x90, 0x90, 0x90, 0x90, 0x90, 0x55, 0x5d, 0xc3]);

    const withExp = join(dir, 'with-exp.dll');
    const noExp = join(dir, 'no-exp.dll');
    writeBin(
      withExp,
      buildPe32(
        BASE,
        [
          { name: '.text', rva: 0x1000, data: text, characteristics: SCN_TEXT },
          { name: '.rdata', rva: 0x2000, data: rdata, characteristics: SCN_RDATA },
        ],
        { exportDir: { rva: expRva, size: expSize } },
      ),
    );
    writeBin(
      noExp,
      buildPe32(BASE, [{ name: '.text', rva: 0x1000, data: text, characteristics: SCN_TEXT }]),
    );

    const out = runHarness(
      'g6-pe-exports',
      [
        'import json, sys',
        `sys.path.insert(0, ${JSON.stringify(TOOLS_DIR)})`,
        'import pe_util',
        `pe1 = pe_util.PeImage(${JSON.stringify(withExp)})`,
        `pe2 = pe_util.PeImage(${JSON.stringify(noExp)})`,
        'exps1 = pe1.read_exports()',
        'exps2 = pe2.read_exports()',
        `insns = pe_util.disassemble_dll_once(${JSON.stringify(withExp)})`,
        'hits = pe_util.find_string_and_assertion_hits(insns, pe1)',
        'print(json.dumps({',
        '  "exps1": exps1,',
        '  "exps2": exps2,',
        '  "assertions": {f"{k[0]}:{k[1]}": v for k, v in hits["assertions"].items()},',
        '  "strings": hits["strings"],',
        '  "sourceFiles": hits["sourceFiles"],',
        '  "funcStarts": hits["funcStarts"],',
        '}))',
      ].join('\n'),
    ) as {
      exps1: Array<[number, number, string]>;
      exps2: Array<[number, number, string]>;
      assertions: Record<string, number[]>;
      strings: Record<string, number[]>;
      sourceFiles: string[];
      funcStarts: number[];
    };

    expect(out.exps1).toEqual([
      [10000, TEXT + 0x00, 'PlayVoice'],
      [10003, TEXT + 0x40, ''],
    ]);
    expect(out.exps2).toEqual([]);
    expect(out.sourceFiles).toEqual(['sndloop.cpp', 'sndmix.cpp']);
    expect(out.assertions['sndmix.cpp:123']).toEqual([TEXT + 0x00]);
    expect(out.assertions['sndloop.cpp:456']).toEqual([TEXT + 0x80]);
    expect(out.strings['uniqueaudiomixerinitfailure']).toEqual([TEXT + 0x40]);
    // Mid-function padding sites must NOT split fn2; post-ret NOP gap MUST split fn3.
    expect(out.funcStarts).toContain(TEXT + 0x80);
    expect(out.funcStarts).not.toContain(TEXT + 0x83);
    expect(out.funcStarts).not.toContain(TEXT + 0x86);
    expect(out.funcStarts).not.toContain(TEXT + 0x8e);
    expect(out.funcStarts).not.toContain(TEXT + 0x90);
    expect(out.funcStarts).toContain(TEXT + 0xa0);
  });

  it('build_ref_index extracts clientDispatchTables + fpFunctionByType + D2Common S1 hints; match_113c_to_ref emits phase2/client-anchors-113c.json and respects --s3-rounds', () => {
    const dir = join(rootTmp, 'g6-anchors');
    const refDir = join(dir, 'ref');
    const dllDir = join(dir, 'dlls');
    const repoDir = join(dir, 'repo');
    const outDir = join(dir, 'out');

    // Synthetic ref-dir with D2Client SKILLCLTSTFUNCS + D2Common PATHTYPEFUNC + D2Game fpFunctionByType
    writeText(
      join(refDir, 'Source/D2Client/Skills/Skills.cpp'),
      [
        'namespace D2Client::SKILLS::Skills {',
        'void CltStFireBolt() {}',
        'void sCastSkillClient() {',
        '  static void* SKILLCLTSTFUNCS[2] = { nullptr, &D2Client::SKILLS::Skills::CltStFireBolt };',
        '  D2_STATIC_GUARD(SKILLCLTSTFUNCS, "D2Client::SKILLS::Skills::sCastSkillClient::SKILLCLTSTFUNCS");',
        '}',
        '}',
      ].join('\n'),
    );
    writeJson(join(refDir, 'Source/D2Client/Skills/Skills.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Client/Skills/Skills.cpp',
      functions: [
        {
          name: 'CltStFireBolt',
          address: '00610010',
          lines: [{ line: 2, address: '00610010' }],
          namespace: 'D2Client::SKILLS::Skills',
        },
      ],
    });
    writeText(
      join(refDir, 'Source/D2Common/Path/Path.cpp'),
      [
        'namespace D2Common::PATH::DynamicPath {',
        'void FindAStar() {}',
        'void CalcPath() {',
        '  static void* PATHTYPEFUNC[2] = { nullptr, &D2Common::PATH::DynamicPath::FindAStar };',
        '  D2_STATIC_GUARD(PATHTYPEFUNC, "D2Common::PATH::DynamicPath::CalcPath::PATHTYPEFUNC");',
        '}',
        '}',
      ].join('\n'),
    );
    writeJson(join(refDir, 'Source/D2Common/Path/Path.cpp.map'), {
      source: 'synthetic',
      version: 2,
      file: 'Source/D2Common/Path/Path.cpp',
      functions: [
        {
          name: 'FindAStar',
          address: '00710010',
          lines: [{ line: 2, address: '00710010' }],
          namespace: 'D2Common::PATH::DynamicPath',
        },
      ],
    });
    writeText(
      join(refDir, 'Source/globals/D2Game.cpp'),
      [
        'namespace D2Game::GAME::Event::Dispatch {',
        'D2TimerTypeMethodsStrc pTimerMethods = {',
        '  /* .fpFunctionByType = */ { nullptr, &D2Game::ITEMS::Replenish }',
        '}; D2_GLOBAL_GUARD(pTimerMethods, "D2Game::GAME::Event::Dispatch::pTimerMethods");',
        '}',
      ].join('\n'),
    );

    const builtIdxPath = join(dir, 'built-ref-index.json');
    const bRes = runPython(BUILD_INDEX_PY, [
      '--ref-dir',
      refDir,
      '--out',
      builtIdxPath,
      '--pin-file',
      PIN_FILE,
      '--modules',
      'D2Game,D2Common,D2Client',
      '--allow-unpinned',
    ]);
    expect(bRes.status, `build_ref_index failed:\n${bRes.stderr}`).toBe(0);
    const builtIdx = JSON.parse(readFileSync(builtIdxPath, 'utf8')) as {
      dispatchTables: Record<string, { module?: string; count: number; countOverride: number | null }>;
      clientDispatchTables: Record<string, { module?: string; baseAddress113c: string; count113c: number; count: number }>;
    };
    expect(builtIdx.dispatchTables['pathMovementTypeTable']).toMatchObject({ module: 'D2Common', count: 2 });
    expect(builtIdx.dispatchTables['unitTimerTypeHandlers']).toMatchObject({ module: 'D2Game', countOverride: 15 });
    expect(builtIdx.clientDispatchTables['skillCltStFuncTable']).toMatchObject({
      module: 'D2Client',
      baseAddress113c: '0x6FB8E928',
      count113c: 70,
      count: 2,
    });

    // Build synthetic D2Client.dll + D2sound.dll (lowercase 's') + D2Lang.dll + kb/ doc
    const CLI_BASE = 0x6fab0000;
    const CLI_TEXT = CLI_BASE + 0x1000;
    const CLI_RDATA = CLI_BASE + 0x2000;
    const cliText = Buffer.alloc(0x200, 0xcc);
    const cliRdata = Buffer.alloc(0x400, 0);
    const cliAssertStr = writeCStringAt(cliRdata, CLI_RDATA, CLI_RDATA + 0x100, '..\\Source\\D2Client\\UI\\Hud.cpp');
    // Handler @ CLI_TEXT+0x00 (dispatch slot [1]);
    // Assert fn @ CLI_TEXT+0x20 with mid-function call site @ 0x22 + assertion @ 0x27 (kb/ cites 0x22!)
    writeCodeAt(cliText, CLI_TEXT, CLI_TEXT + 0x00, [0x90, 0xc3]);
    writeCodeAt(cliText, CLI_TEXT, CLI_TEXT + 0x20, [
      0x33, 0xc0, // 0x20: xor eax, eax (real entry)
      ...x86CallRel32(CLI_TEXT + 0x22, CLI_TEXT + 0x00), // 0x22: mid-function kb/ VA!
      ...x86PushImm32(77), // 0x27
      ...x86PushImm32(cliAssertStr), // 0x2c
      0xc3, // 0x31
    ]);
    // Client dispatch table @ CLI_RDATA+0x00: [0]=0, [1]=CLI_TEXT+0x00
    cliRdata.writeUInt32LE(0, 0x00);
    cliRdata.writeUInt32LE(CLI_TEXT >>> 0, 0x04);
    writeBin(
      join(dllDir, 'D2Client.dll'),
      buildPe32(CLI_BASE, [
        { name: '.text', rva: 0x1000, data: cliText, characteristics: SCN_TEXT },
        { name: '.rdata', rva: 0x2000, data: cliRdata, characteristics: SCN_RDATA },
      ]),
    );

    const SND_BASE = 0x6f9b0000;
    const SND_TEXT = SND_BASE + 0x1000;
    const sndText = Buffer.alloc(0x100, 0xcc);
    const sndExp = buildExportRdata(0x2000, 10000, [{ kind: 'fn', rva: 0x1010, name: 'SndSetVolume' }]);
    const sndStr = writeCStringAt(sndExp.data, SND_BASE + 0x2000, SND_BASE + 0x2400, 'UniqueDirectSoundInitTag');
    writeCodeAt(sndText, SND_TEXT, SND_TEXT + 0x10, [...x86PushImm32(sndStr), 0xc3]);
    writeBin(
      join(dllDir, 'D2sound.dll'),
      buildPe32(
        SND_BASE,
        [
          { name: '.text', rva: 0x1000, data: sndText, characteristics: SCN_TEXT },
          { name: '.rdata', rva: 0x2000, data: sndExp.data, characteristics: SCN_RDATA },
        ],
        { exportDir: { rva: sndExp.expRva, size: sndExp.expSize } },
      ),
    );

    // Include a mid-function kb/ call-site VA (0x6FAB1022) to prove kb/ VAs stay indexed without poisoning funcStarts!
    writeText(join(repoDir, 'kb/ui/synth-hud.md'), '# HUD\nDispatches `0x6FAB1020`, calls at `0x6FAB1022`, and `0x6F9B1010`.\n');

    const ancIdxPath = join(dir, 'anc-ref-index.json');
    writeJson(ancIdxPath, {
      schema: 'd2w-ref-index-v1',
      pinnedCommit: 'unpinned',
      modules: ['D2Client', 'D2Sound'],
      filesWithoutMap: [],
      functions: {
        'D2Client:00610010': {
          module: 'D2Client',
          address: '00610010',
          name: 'CltStFireBolt',
          namespace: 'D2Client::SKILLS::Skills',
          qualifiedName: 'D2Client::SKILLS::Skills::CltStFireBolt',
          file: 'Source/D2Client/Skills/Skills.cpp',
          startLine: 2,
          endLine: 2,
          strings: [],
          sourceAssertions: [],
        },
        'D2Client:00610020': {
          module: 'D2Client',
          address: '00610020',
          name: 'DrawSynthHud',
          namespace: 'D2Client::UI::Hud',
          qualifiedName: 'D2Client::UI::Hud::DrawSynthHud',
          file: 'Source/D2Client/UI/Hud.cpp',
          startLine: 10,
          endLine: 20,
          strings: ['ui/hud.cpp'],
          sourceAssertions: [['ui/hud.cpp', 77]],
        },
        'D2Sound:00510010': {
          module: 'D2Sound',
          address: '00510010',
          name: 'SndSetVolume',
          namespace: 'D2Sound',
          qualifiedName: 'D2Sound::SndSetVolume',
          file: 'Source/D2Sound/Snd.cpp',
          startLine: 5,
          endLine: 12,
          strings: ['uniquedirectsoundinittag'],
          sourceAssertions: [],
        },
      },
      dispatchTables: {},
      clientDispatchTables: {
        skillCltStFuncTable: {
          module: 'D2Client',
          baseAddress113c: '0x6FAB2000',
          stride: 4,
          count113c: 2,
          pointerOffsets: [0],
          prefixMatchWithZeroTail: false,
          count: 2,
          rows: [
            { index: 0, fields: { '0': null } },
            { index: 1, fields: { '0': 'D2Client::SKILLS::Skills::CltStFireBolt' } },
          ],
        },
      },
      scmdTable: [],
      structSizes: {},
    });

    const mRes = runPython(MATCH_PY, [
      '--index',
      ancIdxPath,
      '--d2-data',
      dllDir,
      '--repo-root',
      repoDir,
      '--out-dir',
      outDir,
      '--skip-server',
      '--skip-client',
      '--match-client-anchors',
      '--s3-rounds',
      '8',
      '--no-disasm-cache',
      '--pin-file',
      PIN_FILE,
    ]);
    expect(mRes.status, `match --match-client-anchors failed:\n${mRes.stderr}`).toBe(0);
    const anchorsPath = join(outDir, 'phase2/client-anchors-113c.json');
    const ancDoc = JSON.parse(readFileSync(anchorsPath, 'utf8')) as {
      schema: string;
      summary: { totals: Record<string, number>; dispatchTables: Record<string, { mismatches: number; uniqueNonZeroVas: number }> };
      modules: Record<string, { funcStarts: string[]; kbVas: Record<string, string[]> }>;
      byTarget: Record<string, { matchSignal?: string; refQualifiedName?: string; exportOrdinal?: number; kbDocs?: string[] }>;
    };
    expect(ancDoc.schema).toBe('d2w-client-anchors-v1');
    expect(ancDoc.summary.dispatchTables['skillCltStFuncTable']).toMatchObject({ mismatches: 0, uniqueNonZeroVas: 1 });
    expect(ancDoc.summary.totals['assertionMatches']).toBe(1);
    expect(ancDoc.summary.totals['stringMatches']).toBe(1);
    expect(ancDoc.summary.totals['exportsTotal']).toBe(1);
    expect(ancDoc.summary.totals['kbTextVas']).toBe(3);
    // Mid-function kb/ VA 0x6FAB1022 MUST remain in kbVas & byTarget, MUST NOT enter funcStarts or steal assertion!
    expect(ancDoc.modules['D2Client']!.kbVas['0x6FAB1022']).toEqual(['kb/ui/synth-hud.md']);
    expect(ancDoc.byTarget['D2Client:0x6FAB1022']?.kbDocs).toEqual(['kb/ui/synth-hud.md']);
    expect(ancDoc.modules['D2Client']!.funcStarts).not.toContain('0x6FAB1022');
    expect(ancDoc.byTarget['D2Client:0x6FAB1000']).toMatchObject({
      matchSignal: 'S1:skillCltStFuncTable[1]',
      refQualifiedName: 'D2Client::SKILLS::Skills::CltStFireBolt',
    });
    expect(ancDoc.byTarget['D2Client:0x6FAB1020']).toMatchObject({
      matchSignal: 'S2:assert',
      refQualifiedName: 'D2Client::UI::Hud::DrawSynthHud',
      kbDocs: ['kb/ui/synth-hud.md'],
    });
    expect(ancDoc.byTarget['D2Sound:0x6F9B1010']).toMatchObject({
      exportOrdinal: 10000,
      matchSignal: 'S2:str',
      refQualifiedName: 'D2Sound::SndSetVolume',
    });

    // Verify --client-va D2Client:0x6FAB1020 is NOT truncated at mid-function kb/ VA 0x6FAB1022
    const qNotTrunc = runPython(QUERY_PY, [
      '--client-va',
      'D2Client:0x6FAB1020',
      '--client-anchors',
      anchorsPath,
      '--d2-data',
      dllDir,
      '--repo-root',
      repoDir,
      '--pin-file',
      PIN_FILE,
      '--no-disasm-cache',
    ]);
    expect(qNotTrunc.status, qNotTrunc.stderr).toBe(0);
    expect(qNotTrunc.stdout).toContain('6fab1022:');
    expect(qNotTrunc.stdout).toContain('6fab1031: ret');

    // Verify --s3-rounds actually flows into server match summary (without --skip-server)
    const s3Dir = join(dir, 's3-rounds');
    const s3Repo = join(s3Dir, 'repo');
    const s3Dlls = join(s3Dir, 'dlls');
    const s3Out = join(s3Dir, 'out');
    const s3Code = Buffer.alloc(0x40, 0xcc);
    writeCodeAt(s3Code, 0x6fc21000, 0x6fc21000, [0x90, 0xc3]);
    writeBin(join(s3Dlls, 'D2Game.dll'), buildPe32(0x6fc20000, [{ name: '.text', rva: 0x1000, data: s3Code, characteristics: SCN_TEXT }]));
    writeJson(join(s3Repo, 'tools/oracle/callgraph/manifest-113c.json'), {
      functions: [{ module: 'D2Game', va: '0x6FC21000', name: 'FN_S3', size: 2, callers: [], callees: [] }],
    });
    writeJson(join(s3Repo, 'tools/oracle/callgraph/dispatch-tables-113c.json'), { dispatchTables: [] });
    writeJson(join(s3Repo, 'docs/oracle/k6-coverage/scenario-unreached.json'), { entries: [] });
    const s3Res = runPython(MATCH_PY, [
      '--index',
      ancIdxPath,
      '--d2-data',
      s3Dlls,
      '--repo-root',
      s3Repo,
      '--out-dir',
      s3Out,
      '--scope',
      'all',
      '--s3-rounds',
      '8',
      '--skip-client',
      '--no-disasm-cache',
      '--pin-file',
      PIN_FILE,
    ]);
    expect(s3Res.status, s3Res.stderr).toBe(0);
    const s3Match = JSON.parse(readFileSync(join(s3Out, 'match-113c-114d.json'), 'utf8')) as {
      summary: { s3RoundsConfigured: number; s3RoundsExecuted: number };
    };
    expect(s3Match.summary.s3RoundsConfigured).toBe(8);
    expect(s3Match.summary.s3RoundsExecuted).toBe(1); // stops early at fixpoint when promoted==0
  });

  it('query_ref supports --export-server-stage (frozen manifest incl. isUnreached=false + kernLine + .cache guard), --client-va (D2Sound/D2Win/D2CMP/D2Lang/D2gfx), and --export-client-stage', () => {
    const dir = join(rootTmp, 'g6-query');
    const repo = join(dir, 'repo');
    const dllDir = join(dir, 'dlls');
    const refDir = join(dir, 'ref');
    mkdirSync(join(repo, '.cache'), { recursive: true });

    // Create minimal PE32 for D2Game + all 5 secondary DLLs (note lowercase D2sound.dll!)
    const dllSpecs: Array<[string, string, number]> = [
      ['D2Game', 'D2Game.dll', 0x6fc20000],
      ['D2Sound', 'D2sound.dll', 0x6f9b0000],
      ['D2Win', 'D2Win.dll', 0x6f8e0000],
      ['D2CMP', 'D2CMP.dll', 0x6fe10000],
      ['D2Lang', 'D2Lang.dll', 0x6fc00000],
      ['D2gfx', 'D2gfx.dll', 0x6fa80000],
    ];
    for (const [, fname, base] of dllSpecs) {
      const code = Buffer.alloc(0x80, 0xcc);
      // Include `jmp <next>; lea ecx,[ecx+0x0]` loop alignment in D2Sound to verify slice_handler doesn't truncate!
      if (fname === 'D2sound.dll') {
        writeCodeAt(code, base + 0x1000, base + 0x1000, [
          0x33, 0xc0,       // +0x00: xor eax, eax
          0xeb, 0x03,       // +0x02: jmp +0x07
          0x8d, 0x49, 0x00, // +0x04: lea ecx, [ecx+0x0]
          0x40,             // +0x07: inc eax (must NOT be truncated!)
          0xc3,             // +0x08: ret
        ]);
      } else {
        writeCodeAt(code, base + 0x1000, base + 0x1000, [0x33, 0xc0, 0xc3]); // xor eax, eax; ret
      }
      writeBin(join(dllDir, fname), buildPe32(base, [{ name: '.text', rva: 0x1000, data: code, characteristics: SCN_TEXT }]));
    }

    writeText(
      join(repo, 'src/server/game/synth-stage.ts'),
      '// header\n// line 2\nexport function SYNTH_NowReached_113c(): number { return 0; }\n',
    );
    writeText(join(refDir, 'Source/D2Sound/Snd.cpp'), 'void SndStub() {\n  return;\n}\n');

    const matchPath = join(repo, '.cache/match-113c-114d.json');
    writeJson(matchPath, {
      schema: 'd2w-ref-match-v1',
      scope: 'all',
      summary: {},
      entries: [
        {
          module: 'D2Game',
          va: '0x6FC21000',
          size: 3,
          name113c: 'SYNTH_NowReached',
          kernFile: 'src/server/game/synth-stage.ts',
          tsSymbol: 'SYNTH_NowReached_113c',
          isUnreached: false, // e.g. transitioned to T3-executed post-D1c!
          structural: false,
          subsystem: '',
          confidence: 'exact',
          score: 100,
          signals: ['S1:test'],
          matchKey: null,
          refFile: null,
          refLines: null,
          refQualifiedName: null,
          candidates: [],
          flags: [],
          callers: [],
          callees: [],
        },
      ],
    });

    const stageManifest = join(dir, 'd2-server-manifest.json');
    writeJson(stageManifest, {
      schema: 'd2w-phase2-server-manifest-v1',
      entries: [
        {
          target: 'D2Game:0x6FC21000',
          stage: 1,
          module: 'D2Game',
          va: '0x6FC21000',
          subsystem: 'Party/Player/Client',
          structural: false,
          isMultiplayerBlindspot: true,
        },
        {
          target: 'D2Game:0x6FC29990',
          stage: 2,
          module: 'D2Game',
          va: '0x6FC29990',
          subsystem: 'Missiles',
        },
      ],
    });

    // (a) .cache/ write guard blocks export outside repo/.cache
    const blockedSrv = runPython(QUERY_PY, [
      '--match',
      matchPath,
      '--d2-data',
      dllDir,
      '--ref-dir',
      refDir,
      '--repo-root',
      repo,
      '--pin-file',
      PIN_FILE,
      '--export-server-stage',
      join(dir, 'outside-srv'),
      '--stage-manifest',
      stageManifest,
      '--stage',
      '1',
    ]);
    expect(blockedSrv.status).toBe(2);

    // (b) Export stage 1 inside repo/.cache works even with isUnreached=false & locates TS line 3
    const srvOut = join(repo, '.cache/wp-s1');
    const okSrv = runPython(QUERY_PY, [
      '--match',
      matchPath,
      '--d2-data',
      dllDir,
      '--ref-dir',
      refDir,
      '--repo-root',
      repo,
      '--pin-file',
      PIN_FILE,
      '--no-disasm-cache',
      '--export-server-stage',
      srvOut,
      '--stage-manifest',
      stageManifest,
      '--stage',
      '1',
      '--batch-size',
      '10',
    ]);
    expect(okSrv.status, okSrv.stderr).toBe(0);
    const srvIdx = JSON.parse(readFileSync(join(srvOut, '00-index.json'), 'utf8')) as {
      totalTargets: number;
      mp54Count: number;
      entries: Array<{ target: string; kernLine: number | null; isUnreachedNow: boolean; batchFile: string }>;
    };
    expect(srvIdx.totalTargets).toBe(1);
    expect(srvIdx.mp54Count).toBe(1);
    expect(srvIdx.entries[0]).toMatchObject({
      target: 'D2Game:0x6FC21000',
      kernLine: 3,
      isUnreachedNow: false,
    });
    expect(readFileSync(join(srvOut, srvIdx.entries[0]!.batchFile), 'utf8')).toContain('synth-stage.ts:3');

    // (c) --client-va works across D2Sound (lowercase D2sound.dll), D2Win, D2CMP, D2Lang, D2gfx
    const anchorsPath = join(repo, '.cache/client-anchors.json');
    writeJson(anchorsPath, {
      schema: 'd2w-client-anchors-v1',
      modules: {},
      byTarget: {
        'D2Sound:0x6F9B1000': {
          module: 'D2Sound',
          dll: 'D2sound.dll',
          va: '0x6F9B1000',
          sources: ['export', 'kb'],
          exportOrdinal: 10000,
          refQualifiedName: 'D2Sound::SndStub',
          refFile: 'Source/D2Sound/Snd.cpp',
          refLines: [1, 3],
          matchSignal: 'S2:str',
          kbDocs: ['kb/audio/snd.md'],
        },
      },
    });
    for (const [mod, fname, base] of dllSpecs.slice(1)) {
      const vaHex = `0x${(base + 0x1000).toString(16).toUpperCase()}`;
      const cRes = runPython(QUERY_PY, [
        '--client-va',
        `${mod.toLowerCase()}:${vaHex}`,
        '--client-anchors',
        anchorsPath,
        '--d2-data',
        dllDir,
        '--ref-dir',
        refDir,
        '--repo-root',
        repo,
        '--pin-file',
        PIN_FILE,
        '--no-disasm-cache',
      ]);
      expect(cRes.status, `--client-va ${mod}:${vaHex} failed:\n${cRes.stderr}`).toBe(0);
      expect(cRes.stdout).toContain(`${mod}:${vaHex}`);
      expect(cRes.stdout).toContain(`\`${fname}\``);
      expect(cRes.stdout).toContain('xor');
      if (mod === 'D2Sound') {
        expect(cRes.stdout).toContain('6f9b1007: inc eax'); // past `jmp +0x07; lea ecx,[ecx+0x0]`
        expect(cRes.stdout).toContain('D2Sound::SndStub');
        expect(cRes.stdout).toContain('kb/audio/snd.md');
        expect(cRes.stdout).toContain('1.14d secondary reference');
      }
    }

    // (d) --export-client-stage enforces .cache/ guard & emits batched workpack + 00-index.json
    const cliTargets = join(dir, 'cli-s4-targets.json');
    writeJson(cliTargets, {
      name: 'Client Stage 4 Synth',
      targets: [
        { target: 'D2Sound:0x6F9B1000', groupId: 'C4-audio', source: 'export', tsFiles: ['src/client/audio/sfx.ts'] },
        { target: 'D2gfx:0x6FA81000', groupId: 'C4-gfx', source: 'export', tsFiles: ['src/client/render/gfx.ts'] },
      ],
    });
    const blockedCli = runPython(QUERY_PY, [
      '--export-client-stage',
      join(dir, 'outside-cli'),
      '--targets-file',
      cliTargets,
      '--d2-data',
      dllDir,
      '--ref-dir',
      refDir,
      '--repo-root',
      repo,
      '--pin-file',
      PIN_FILE,
    ]);
    expect(blockedCli.status).toBe(2);

    const cliOut = join(repo, '.cache/wp-cli-s4');
    const okCli = runPython(QUERY_PY, [
      '--export-client-stage',
      cliOut,
      '--targets-file',
      cliTargets,
      '--client-anchors',
      anchorsPath,
      '--d2-data',
      dllDir,
      '--ref-dir',
      refDir,
      '--repo-root',
      repo,
      '--pin-file',
      PIN_FILE,
      '--no-disasm-cache',
    ]);
    expect(okCli.status, okCli.stderr).toBe(0);
    const cliIdx = JSON.parse(readFileSync(join(cliOut, '00-index.json'), 'utf8')) as {
      totalTargets: number;
      matchedTargets: number;
      batches: Array<{ file: string }>;
    };
    expect(cliIdx.totalTargets).toBe(2);
    expect(cliIdx.matchedTargets).toBe(1);
    expect(cliIdx.batches.length).toBe(2);
  });

  it('audit_report_schema --mode phase2 enforces all 5 overrides while default --mode pilot keeps strict 4-DLL and disposition contracts', () => {
    const dir = join(rootTmp, 'g6-schema');
    const deny = join(dir, 'deny.txt');
    writeText(deny, 'forbidden_fixture_tok\n');
    const PROOF = '0x6F9B1000: 8b 41 04 mov eax, [ecx+0x4]; cmp eax, 0x32; jge 0x6F9B1020';

    const mkF = (
      id: string,
      track: 'server' | 'client',
      target: string,
      ov: Record<string, unknown> = {},
    ) => ({
      id,
      track,
      target,
      refAnchor: 'Synth::Anchor',
      diablo2WebFiles: [track === 'server' ? 'src/server/game/a.ts' : 'src/client/audio/a.ts'],
      verdict: 'equivalent',
      secondaryTags: [],
      severity: 'info',
      summary: 'Clean v1.13c verified summary text',
      dll113cEvidence: null,
      runtimeVerification: 'static_only',
      t3TriggerHint: null,
      disposition: 'no_action',
      giteaIssue: null,
      ...ov,
    });

    // (1) Server phase2: manifest dict w/ --stage 1, D2Game: prefix normalized, inPilot=0 allowed,
    //     fixed_in_phase2 excluded from drafts + in fixed table (with & without optional giteaIssue),
    //     comment2126 suppressed by default, dual_slot_requires_check enforced on expected_server!
    const srvManifest = join(dir, 'srv-manifest.json');
    writeJson(srvManifest, {
      entries: [
        { target: 'D2Game:0x6FC49BA0', stage: 1 },
        { target: 'D2Common:0x6FD803E0', stage: 1 },
        { target: 'D2Game:0x6FC39740', stage: 1 },
        { target: 'D2Game:0x6FC99999', stage: 2 },
      ],
    });
    const zeroPilotMatch = join(dir, 'match-zero-pilot.json');
    writeJson(zeroPilotMatch, {
      entries: [
        { module: 'D2Game', va: '0x6FC49BA0', inPilot: false, subsystem: 'Party/Player/Client', flags: [] },
        { module: 'D2Common', va: '0x6FD803E0', inPilot: false, subsystem: 'D2Common', flags: [] },
        { module: 'D2Game', va: '0x6FC39740', inPilot: false, subsystem: 'Party/Player/Client', flags: ['dual_slot_requires_check'] },
      ],
    });
    const srvFindingsPath = join(dir, 'srv-findings.json');
    writeJson(srvFindingsPath, {
      schema: 'd2w-ref-audit-findings-v1',
      track: 'server',
      findings: [
        mkF('S-1', 'server', '0x6FC49BA0', {
          verdict: 'confirmed_113c_bug',
          severity: 'P0',
          disposition: 'fixed_in_phase2',
          fixedCommit: '1234abcd',
          giteaIssue: 2301,
          dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC49BA0', objdumpProof: PROOF },
          runtimeVerification: 'wine_trace_repro',
        }),
        mkF('S-2', 'server', 'd2common:0x6fd803e0', {
          verdict: 'confirmed_113c_gap',
          severity: 'P1',
          disposition: 'fixed_in_phase2',
          fixedCommit: '5678ef01',
          giteaIssue: 2302,
          dll113cEvidence: { dll: 'D2Common.dll', va: '0x6FD803E0', objdumpProof: PROOF },
          runtimeVerification: 'unit_test',
        }),
        mkF('S-3', 'server', 'D2Game:0x6FC39740', {
          verdict: 'confirmed_113c_gap',
          severity: 'P2',
          disposition: 'deferred_phase2',
          secondaryTags: ['dual_slot_checked'],
          dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC39740', objdumpProof: PROOF },
        }),
      ],
    });
    const srvRpt = join(dir, 'out/srv.md');
    const srvDrf = join(dir, 'out/srv-drafts.json');
    const rSrv = runPython(SCHEMA_PY, [
      '--mode',
      'phase2',
      '--stage',
      '1',
      '--stage-tag',
      'srv-s1',
      '--server-findings',
      srvFindingsPath,
      '--expected-server-targets',
      srvManifest,
      '--match',
      zeroPilotMatch,
      '--pii-denylist-file',
      deny,
      '--out-report',
      srvRpt,
      '--out-issues',
      srvDrf,
    ]);
    expect(rSrv.status, rSrv.stderr).toBe(0);
    const srvDrafts = JSON.parse(readFileSync(srvDrf, 'utf8')) as {
      comment2126: unknown;
      drafts: Array<{ dedupKey: string; findingIds: string[] }>;
    };
    expect(srvDrafts.comment2126).toBeNull();
    expect(srvDrafts.drafts).toHaveLength(1); // S-1 & S-2 fixed_in_phase2 excluded!
    expect(srvDrafts.drafts[0]).toMatchObject({
      dedupKey: 'ref-audit:p2:srv-s1:p2-rollup',
      findingIds: ['S-3'],
    });
    const srvMd = readFileSync(srvRpt, 'utf8');
    expect(srvMd).toContain('## Fixed in Phase 2 (2)');
    expect(srvMd).toContain('1234abcd');
    expect(srvMd).toContain('#2301');
    const p2SumMatch = /<!-- phase2-summary: (\{[^\n]+\}) -->/.exec(srvMd);
    expect(p2SumMatch).not.toBeNull();
    expect(JSON.parse(p2SumMatch![1]!) as Record<string, unknown>).toMatchObject({
      total_expected: 3,
      audited_unique: 3,
      fixed_in_phase2: 2,
      fixed_in_phase2_p0: 1,
      open_new_p0: 0,
    });

    // (1b) dual_slot_requires_check fails when dual_slot_checked omitted on expected_server non-pilot target
    const srvNoDual = join(dir, 'srv-no-dual.json');
    writeJson(srvNoDual, [
      mkF('S-1', 'server', '0x6FC49BA0'),
      mkF('S-2', 'server', 'D2Common:0x6FD803E0'),
      mkF('S-3', 'server', '0x6FC39740'), // missing dual_slot_checked!
    ]);
    expect(
      runPython(SCHEMA_PY, [
        '--mode', 'phase2', '--stage', '1',
        '--server-findings', srvNoDual, '--expected-server-targets', srvManifest,
        '--match', zeroPilotMatch, '--check-only',
      ]).status,
    ).toBe(1);

    // (1c) fixed_in_phase2 requires BOTH non-empty fixedCommit AND positive-int giteaIssue;
    //      default --mode pilot rejects fixed_in_phase2.
    const badFixed = join(dir, 'bad-fixed.json');
    const oneExp = join(dir, 'one-exp.json');
    writeJson(oneExp, ['D2Game:0x6FC49BA0']);
    writeJson(badFixed, [
      mkF('S-BF', 'server', '0x6FC49BA0', {
        verdict: 'confirmed_113c_bug', severity: 'P0', disposition: 'fixed_in_phase2', giteaIssue: 2310,
        dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC49BA0', objdumpProof: PROOF },
      }),
    ]);
    const rBadCommit = runPython(SCHEMA_PY, ['--mode', 'phase2', '--server-findings', badFixed, '--expected-server-targets', oneExp, '--check-only']);
    expect(rBadCommit.status).toBe(1);
    expect(rBadCommit.stderr).toContain('fixedCommit');

    const badFixedNullIssue = join(dir, 'bad-fixed-null-issue.json');
    writeJson(badFixedNullIssue, [
      mkF('S-BFN', 'server', '0x6FC49BA0', {
        verdict: 'confirmed_113c_bug', severity: 'P0', disposition: 'fixed_in_phase2', fixedCommit: 'abc1234', giteaIssue: null,
        dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC49BA0', objdumpProof: PROOF },
      }),
    ]);
    const rNullIssue = runPython(SCHEMA_PY, ['--mode', 'phase2', '--server-findings', badFixedNullIssue, '--expected-server-targets', oneExp, '--check-only']);
    expect(rNullIssue.status).toBe(1);
    expect(rNullIssue.stderr).toContain('giteaIssue');

    const badFixedZeroIssue = join(dir, 'bad-fixed-zero-issue.json');
    writeJson(badFixedZeroIssue, [
      mkF('S-BFZ', 'server', '0x6FC49BA0', {
        verdict: 'confirmed_113c_bug', severity: 'P0', disposition: 'fixed_in_phase2', fixedCommit: 'abc1234', giteaIssue: 0,
        dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC49BA0', objdumpProof: PROOF },
      }),
    ]);
    const rZeroIssue = runPython(SCHEMA_PY, ['--mode', 'phase2', '--server-findings', badFixedZeroIssue, '--expected-server-targets', oneExp, '--check-only']);
    expect(rZeroIssue.status).toBe(1);
    expect(rZeroIssue.stderr).toContain('giteaIssue');

    const badPilotDisp = join(dir, 'bad-pilot-disp.json');
    const pilotMatch = join(dir, 'pilot-match.json');
    writeJson(pilotMatch, { entries: [{ module: 'D2Game', va: '0x6FC49BA0', inPilot: true, flags: [] }] });
    writeJson(badPilotDisp, [
      mkF('S-BP', 'server', '0x6FC49BA0', {
        verdict: 'confirmed_113c_bug', severity: 'P0', disposition: 'fixed_in_phase2', fixedCommit: 'abc1234', giteaIssue: 2311,
        dll113cEvidence: { dll: 'D2Game.dll', va: '0x6FC49BA0', objdumpProof: PROOF },
      }),
    ]);
    expect(runPython(SCHEMA_PY, ['--server-findings', badPilotDisp, '--match', pilotMatch, '--check-only']).status).toBe(1);

    // (1d) --emit-comment-2126 re-enables comment2126 in phase2 mode
    const srvDrf2 = join(dir, 'out/srv-drafts-2126.json');
    const r2126 = runPython(SCHEMA_PY, [
      '--mode', 'phase2', '--stage', '1', '--emit-comment-2126',
      '--server-findings', srvFindingsPath, '--expected-server-targets', srvManifest,
      '--match', zeroPilotMatch, '--out-issues', srvDrf2,
    ]);
    expect(r2126.status, r2126.stderr).toBe(0);
    expect((JSON.parse(readFileSync(srvDrf2, 'utf8')) as { comment2126: unknown }).comment2126).not.toBeNull();

    // (2) Client phase2: all 6 client DLL targets + S2C:0xXX, D2Sound.dll -> D2sound.dll canon, no --scmd needed
    const cliExp = join(dir, 'cli-exp.json');
    writeJson(cliExp, {
      targets: [
        { target: 'D2Win:0x6F8E1000' },
        { target: 'D2Sound:0x6F9B1000' },
        { target: 'D2CMP:0x6FE11000' },
        { target: 'D2Lang:0x6FC01000' },
        { target: 'D2gfx:0x6FA81000' },
        { target: 'S2C:0x0C' },
      ],
    });
    const cliFindings = join(dir, 'cli-findings.json');
    writeJson(cliFindings, [
      mkF('C-1', 'client', 'd2win:0x6f8e1000', {
        verdict: 'confirmed_113c_bug', severity: 'P0', disposition: 'deferred_phase2',
        diablo2WebFiles: ['src/client/ui/panel.ts'],
        dll113cEvidence: { dll: 'D2Win.dll', va: '0x6F8E1000', objdumpProof: PROOF },
      }),
      mkF('C-2', 'client', 'd2sound:0x6f9b1000', {
        verdict: 'confirmed_113c_gap', severity: 'P1', disposition: 'deferred_phase2',
        diablo2WebFiles: ['src/client/audio/mixer.ts'],
        dll113cEvidence: { dll: 'D2Sound.dll', va: '0x6F9B1000', objdumpProof: PROOF },
      }),
      mkF('C-3', 'client', 'D2CMP:0x6FE11000', {
        dll113cEvidence: { dll: 'D2CMP.dll', va: '0x6FE11000', objdumpProof: PROOF },
      }),
      mkF('C-4', 'client', 'D2Lang:0x6FC01000', {
        dll113cEvidence: { dll: 'D2Lang.dll', va: '0x6FC01000', objdumpProof: PROOF },
      }),
      mkF('C-5', 'client', 'D2gfx:0x6FA81000', {
        dll113cEvidence: { dll: 'D2gfx.dll', va: '0x6FA81000', objdumpProof: PROOF },
      }),
      mkF('C-6', 'client', 'S2C:0x0c'),
    ]);
    const cliRpt = join(dir, 'out/cli.md');
    const cliDrf = join(dir, 'out/cli-drafts.json');
    const rCli = runPython(SCHEMA_PY, [
      '--mode', 'phase2', '--stage-tag', 'cli-s2',
      '--client-findings', cliFindings, '--expected-client-targets', cliExp,
      '--pii-denylist-file', deny, '--out-report', cliRpt, '--out-issues', cliDrf,
    ]);
    expect(rCli.status, rCli.stderr).toBe(0);
    const cliDrafts = JSON.parse(readFileSync(cliDrf, 'utf8')) as {
      drafts: Array<{ dedupKey: string; body: string }>;
    };
    const sndDraft = cliDrafts.drafts.find((d) => d.dedupKey === 'ref-audit:p2:cli-s2:p0p1:sound');
    expect(sndDraft).toBeDefined();
    expect(sndDraft!.body).toContain('`D2sound.dll`');
    expect(sndDraft!.body).not.toContain('D2Sound.dll');
    const cliSum = JSON.parse(/<!-- phase2-summary: (\{[^\n]+\}) -->/.exec(readFileSync(cliRpt, 'utf8'))![1]!) as {
      open_new_p0: number;
      audited_unique: number;
    };
    expect(cliSum.open_new_p0).toBe(1);
    expect(cliSum.audited_unique).toBe(6);

    // (3) Fail-closed checks in phase2: missing target, PII, clean-room leak, short objdumpProof, and pilot STILL rejects D2Win.dll
    const oneCliExp = join(dir, 'one-cli-exp.json');
    writeJson(oneCliExp, ['D2Win:0x6F8E1000']);
    const twoCliExp = join(dir, 'two-cli-exp.json');
    writeJson(twoCliExp, ['D2Win:0x6F8E1000', 'D2Win:0x6F8E2000']);
    const dupExp = join(dir, 'dup-exp.json');
    writeJson(dupExp, ['D2Game:0x6FC49BA0', '0x6FC49BA0']); // cross-form dup!
    const okOneSrv = join(dir, 'ok-one-srv.json');
    writeJson(okOneSrv, [mkF('S-OK', 'server', '0x6FC49BA0')]);
    const okOneCli = join(dir, 'ok-one-cli.json');
    writeJson(okOneCli, [mkF('C-OK', 'client', 'D2Win:0x6F8E1000')]);
    expect(runPython(SCHEMA_PY, ['--mode', 'phase2', '--client-findings', okOneCli, '--expected-client-targets', twoCliExp, '--check-only']).status).toBe(1);
    const rDupExp = runPython(SCHEMA_PY, ['--mode', 'phase2', '--server-findings', okOneSrv, '--expected-server-targets', dupExp, '--check-only']);
    expect(rDupExp.status).toBe(1);
    expect(rDupExp.stderr.toLowerCase()).toContain('duplicate');

    const piiCli = join(dir, 'pii-cli.json');
    writeJson(piiCli, [mkF('C-PII', 'client', 'D2Win:0x6F8E1000', { summary: 'contains forbidden_fixture_tok here' })]);
    expect(runPython(SCHEMA_PY, ['--mode', 'phase2', '--client-findings', piiCli, '--expected-client-targets', oneCliExp, '--pii-denylist-file', deny, '--check-only']).status).toBe(1);

    const leakCli = join(dir, 'leak-cli.json');
    writeJson(leakCli, [mkF('C-LEAK', 'client', 'D2Win:0x6F8E1000', { summary: 'uses D2_STATIC_GUARD(x) macro' })]);
    expect(runPython(SCHEMA_PY, ['--mode', 'phase2', '--client-findings', leakCli, '--expected-client-targets', oneCliExp, '--check-only']).status).toBe(1);

    const shortProof = join(dir, 'short-proof.json');
    writeJson(shortProof, [
      mkF('C-SP', 'client', 'D2Win:0x6F8E1000', {
        verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'deferred_phase2',
        dll113cEvidence: { dll: 'D2Win.dll', va: '0x6F8E1000', objdumpProof: 'too short' },
      }),
    ]);
    expect(runPython(SCHEMA_PY, ['--mode', 'phase2', '--client-findings', shortProof, '--expected-client-targets', oneCliExp, '--check-only']).status).toBe(1);

    // Default --mode pilot STILL rejects D2Win.dll
    const pilotD2Win = join(dir, 'pilot-d2win.json');
    const scmdOne = join(dir, 'scmd-one.json');
    writeJson(scmdOne, { entries: [{ opcode: 0x0c, handlerKind: 'direct', refConflict: false, sizeConflict: false }] });
    writeJson(pilotD2Win, [
      mkF('C-PDW', 'client', 'S2C:0x0C', {
        verdict: 'confirmed_113c_bug', severity: 'P1', disposition: 'deferred_phase2',
        dll113cEvidence: { dll: 'D2Win.dll', va: '0x6F8E1000', objdumpProof: PROOF },
      }),
    ]);
    expect(runPython(SCHEMA_PY, ['--client-findings', pilotD2Win, '--scmd', scmdOne, '--check-only']).status).toBe(1);
  });
});
