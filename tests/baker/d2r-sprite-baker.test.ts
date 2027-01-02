import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { validateD2rHdItemIconsManifest } from '../../src/common/ui/d2r-ui-assets.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const BAKE_ICONS_PY = join(REPO_ROOT, 'tools/d2r-baker/bake_d2r_icons.py')
const BOOTSTRAP_SH = join(REPO_ROOT, 'tools/d2r-baker/bootstrap_native.sh')

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

/**
 * Builds a synthetic D2R SpA1 (40-byte header + raw RGBA8 payload) `.sprite` binary.
 */
function buildSyntheticSpA1RgbaSprite(
  width: number,
  height: number,
  rgba: readonly [number, number, number, number],
): Buffer {
  const header = Buffer.alloc(40, 0)
  header.write('SpA1', 0, 4, 'ascii')
  header.writeUInt16LE(31, 4) // version
  header.writeUInt16LE(width, 6) // tile_w
  header.writeUInt32LE(width, 8) // width
  header.writeUInt32LE(height, 12) // height
  header.writeUInt32LE(0, 16) // unk1
  header.writeUInt32LE(1, 20) // frames
  header.writeUInt32LE(0, 24) // unk2
  header.writeUInt32LE(0, 28) // unk3
  header.writeUInt32LE(0, 32) // format_or_flags (0 = RGBA8)
  header.writeUInt32LE(0, 36) // unk4

  const payload = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    const off = i * 4
    payload[off] = rgba[0]
    payload[off + 1] = rgba[1]
    payload[off + 2] = rgba[2]
    payload[off + 3] = rgba[3]
  }
  return Buffer.concat([header, payload])
}

function writeSpriteFixture(root: string, relPath: string, data: Buffer): void {
  const fullPath = join(root, relPath)
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, data)
}

interface DecodedWebpProbe {
  width: number
  height: number
  pixels: Record<string, [number, number, number, number]>
}

function probeWebpPixels(
  webpPath: string,
  coords: ReadonlyArray<readonly [number, number]>,
): DecodedWebpProbe {
  const script = `
import json, sys
from PIL import Image

img = Image.open(sys.argv[1]).convert('RGBA')
coords = json.loads(sys.argv[2])
pixels = {}
for x, y in coords:
    r, g, b, a = img.getpixel((x, y))
    pixels[f"{x},{y}"] = [r, g, b, a]
print(json.dumps({"width": img.width, "height": img.height, "pixels": pixels}))
`
  const out = execFileSync('python3', ['-c', script, webpPath, JSON.stringify(coords)], {
    encoding: 'utf8',
  })
  return JSON.parse(out) as DecodedWebpProbe
}

describe('D2R HD sprite baker pipeline (Task 11)', () => {
  it('bakes loose SpA1 RGBA sprites into validated items-hd.json and lossless WebP pages with 2px gutters', () => {
    const d2rDir = makeTempDir('d2r-loose-')
    const outDir = makeTempDir('d2r-out-')

    writeSpriteFixture(
      d2rDir,
      'data/hd/global/ui/items/invcap.sprite',
      buildSyntheticSpA1RgbaSprite(112, 112, [220, 40, 60, 255]),
    )
    writeSpriteFixture(
      d2rDir,
      'data/hd/global/ui/items/invsbr.sprite',
      buildSyntheticSpA1RgbaSprite(112, 336, [40, 180, 90, 255]),
    )
    writeSpriteFixture(
      d2rDir,
      'data/hd/global/ui/items/unique/invuap.sprite',
      buildSyntheticSpA1RgbaSprite(112, 112, [240, 200, 50, 255]),
    )
    writeSpriteFixture(
      d2rDir,
      'data/hd/global/ui/panel/gemsocket.sprite',
      buildSyntheticSpA1RgbaSprite(56, 56, [80, 120, 230, 200]),
    )

    const mapPath = join(d2rDir, 'icon-map.json')
    writeFileSync(
      mapPath,
      JSON.stringify({
        cap: 'invcap',
        sbr: 'invsbr',
        uap_unique: { source: 'unique/invuap', precolored: true },
      }),
    )

    const proc = spawnSync(
      'python3',
      [
        BAKE_ICONS_PY,
        '--d2r-dir',
        d2rDir,
        '--out',
        outDir,
        '--page-size',
        '2048',
        '--quality',
        '100',
        '--map-json',
        mapPath,
      ],
      { encoding: 'utf8' },
    )
    expect(proc.status, proc.stderr).toBe(0)

    const manifestPath = join(outDir, 'items-hd.json')
    expect(existsSync(manifestPath)).toBe(true)
    const rawManifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const manifest = validateD2rHdItemIconsManifest(rawManifest)

    expect(manifest.pages.length).toBe(1)
    expect(manifest.pages[0]!.file).toBe('page-0.webp')
    expect(manifest.pages[0]!.width).toBeLessThanOrEqual(2048)
    expect(manifest.pages[0]!.height).toBeLessThanOrEqual(2048)

    expect(manifest.rects.invcap).toMatchObject({ page: 0, w: 112, h: 112 })
    expect(manifest.rects.invcap?.precolored).not.toBe(true)
    expect(manifest.rects.invsbr).toMatchObject({ page: 0, w: 112, h: 336 })
    expect(manifest.rects.invuap).toMatchObject({ page: 0, w: 112, h: 112, precolored: true })
    expect(manifest.rects.gemsocket).toMatchObject({ page: 0, w: 56, h: 56 })
    expect(manifest.rects.cap).toEqual(manifest.rects.invcap)
    expect(manifest.rects.sbr).toEqual(manifest.rects.invsbr)
    expect(manifest.rects.uap_unique).toMatchObject({ page: 0, w: 112, h: 112, precolored: true })

    const page0Path = join(outDir, manifest.pages[0]!.file)
    expect(existsSync(page0Path)).toBe(true)

    const cap = manifest.rects.invcap!
    const sbr = manifest.rects.invsbr!
    const uap = manifest.rects.invuap!
    const gem = manifest.rects.gemsocket!

    const probed = probeWebpPixels(page0Path, [
      [cap.x, cap.y],
      [cap.x + cap.w - 1, cap.y + cap.h - 1],
      [cap.x + cap.w, cap.y], // 2px transparent gutter to the right of invcap
      [sbr.x, sbr.y],
      [uap.x, uap.y],
      [gem.x, gem.y],
    ])
    expect(probed.width).toBe(manifest.pages[0]!.width)
    expect(probed.height).toBe(manifest.pages[0]!.height)
    expect(probed.pixels[`${cap.x},${cap.y}`]).toEqual([220, 40, 60, 255])
    expect(probed.pixels[`${cap.x + cap.w - 1},${cap.y + cap.h - 1}`]).toEqual([220, 40, 60, 255])
    expect(probed.pixels[`${cap.x + cap.w},${cap.y}`]).toEqual([0, 0, 0, 0])
    expect(probed.pixels[`${sbr.x},${sbr.y}`]).toEqual([40, 180, 90, 255])
    expect(probed.pixels[`${uap.x},${uap.y}`]).toEqual([240, 200, 50, 255])
    expect(probed.pixels[`${gem.x},${gem.y}`]).toEqual([80, 120, 230, 200])
  })

  it('paginates across multiple WebP sheets when --page-size 256 is exceeded', () => {
    const d2rDir = makeTempDir('d2r-page-')
    const outDir = makeTempDir('d2r-page-out-')

    // Each 112x112 icon + 2px gutter => 2x2 icons occupy 226x226 <= 256; 5th icon forces page-1.webp
    for (let i = 0; i < 5; i++) {
      writeSpriteFixture(
        d2rDir,
        `data/hd/global/ui/items/item_${i}.sprite`,
        buildSyntheticSpA1RgbaSprite(112, 112, [20 + i * 40, 80, 160, 255]),
      )
    }

    const proc = spawnSync(
      'python3',
      [
        BAKE_ICONS_PY,
        '--d2r-dir',
        d2rDir,
        '--out',
        outDir,
        '--page-size',
        '256',
        '--quality',
        '92',
      ],
      { encoding: 'utf8' },
    )
    expect(proc.status, proc.stderr).toBe(0)

    const manifest = validateD2rHdItemIconsManifest(
      JSON.parse(readFileSync(join(outDir, 'items-hd.json'), 'utf8')),
    )
    expect(manifest.pages.length).toBe(2)
    expect(manifest.pages[0]!.file).toBe('page-0.webp')
    expect(manifest.pages[1]!.file).toBe('page-1.webp')
    for (const page of manifest.pages) {
      expect(page.width).toBeLessThanOrEqual(256)
      expect(page.height).toBeLessThanOrEqual(256)
      expect(existsSync(join(outDir, page.file))).toBe(true)
    }
    const pagesUsed = new Set(Object.values(manifest.rects).map((r) => r.page))
    expect(pagesUsed).toEqual(new Set([0, 1]))
  })

  it('fails fast with non-zero exit code on corrupt .sprite magic', () => {
    const d2rDir = makeTempDir('d2r-bad-')
    const outDir = makeTempDir('d2r-bad-out-')

    const corrupt = Buffer.alloc(64, 0xaa)
    corrupt.write('NOPE', 0, 4, 'ascii')
    writeSpriteFixture(d2rDir, 'data/hd/global/ui/items/broken.sprite', corrupt)

    const proc = spawnSync(
      'python3',
      [BAKE_ICONS_PY, '--d2r-dir', d2rDir, '--out', outDir],
      { encoding: 'utf8' },
    )
    expect(proc.status).not.toBe(0)
    expect(proc.stderr).toMatch(/SpA1|magic/i)
  })

  it('supports D2rDataSource missing-layout error and SpA1 encode/decode round-trip in Python', () => {
    const emptyDir = makeTempDir('d2r-empty-')
    const pyCheck = `
import io, sys
from pathlib import Path
from PIL import Image
sys.path.insert(0, sys.argv[1])
from d2r_source import D2rDataSource
from d2r_sprite import encode_d2r_sprite_rgba, decode_d2r_sprite

try:
    D2rDataSource(sys.argv[2])
    raise AssertionError("Expected FileNotFoundError")
except FileNotFoundError as exc:
    msg = str(exc)
    assert "loose" in msg.lower() and "casc" in msg.lower(), msg

img = Image.new("RGBA", (16, 12), (12, 34, 56, 78))
blob = encode_d2r_sprite_rgba(img)
assert blob[:4] == b"SpA1"
decoded = decode_d2r_sprite(blob)
assert decoded.mode == "RGBA" and decoded.size == (16, 12)
assert decoded.getpixel((5, 7)) == (12, 34, 56, 78)
`
    const proc = spawnSync(
      'python3',
      ['-c', pyCheck, join(REPO_ROOT, 'tools/d2r-baker'), emptyDir],
      { encoding: 'utf8' },
    )
    expect(proc.status, proc.stderr).toBe(0)
  })

  it('bootstrap_native.sh --check reports native helper statuses without network failure', () => {
    const proc = spawnSync('bash', [BOOTSTRAP_SH, '--check'], { encoding: 'utf8' })
    expect(proc.status, proc.stderr).toBe(0)
    expect(proc.stdout).toContain('casc_extract')
    expect(proc.stdout).toContain('bcdec_cli')
    expect(proc.stdout).toContain('gr2_dump')
    expect(proc.stdout).toContain('meshopt_cli')
  })

  it('decodes SpA1 BC1/DXT1 and BC3/DXT5 payloads and supports <root>/hd + mock CASC allowlist', () => {
    const tmpBase = makeTempDir('d2r-adv-')
    const pyCheck = `
import json, os, stat, struct, sys
from pathlib import Path
sys.path.insert(0, sys.argv[1])
from d2r_source import D2rDataSource
from d2r_sprite import decode_d2r_sprite, SPA1_HEADER_STRUCT, SPA1_MAGIC

base = Path(sys.argv[2])

# 1) BC1 4x4 pure red block: c0=0xF800 (red), c1=0x0000, bits=0 -> all pixels (255, 0, 0, 255)
bc1_block = struct.pack("<HHI", 0xF800, 0x0000, 0)
bc1_hdr = SPA1_HEADER_STRUCT.pack(SPA1_MAGIC, 31, 4, 4, 4, 0, 1, 0, 0, 0, 0)
img_bc1 = decode_d2r_sprite(bc1_hdr + bc1_block)
assert img_bc1.size == (4, 4) and img_bc1.getpixel((2, 3)) == (255, 0, 0, 255), img_bc1.getpixel((2, 3))

# 2) BC3/DXT5 4x4 block: alpha0=128, alpha1=128, 6 zero bytes; color c0=0x07E0 (green)
bc3_block = struct.pack("<BB6sHHI", 128, 128, b"\\x00" * 6, 0x07E0, 0x0000, 0)
bc3_hdr = SPA1_HEADER_STRUCT.pack(SPA1_MAGIC, 31, 4, 4, 4, 0, 1, 0, 0, 0, 0)
img_bc3 = decode_d2r_sprite(bc3_hdr + bc3_block)
assert img_bc3.size == (4, 4) and img_bc3.getpixel((1, 1)) == (0, 255, 0, 128), img_bc3.getpixel((1, 1))

# 3) Loose <root>/hd layout + read_json
hd_root = base / "hd_only"
(hd_root / "hd" / "global").mkdir(parents=True)
(hd_root / "hd" / "global" / "meta.json").write_text('{"ok": true}', encoding="utf-8")
src_hd = D2rDataSource(hd_root)
assert src_hd.mode == "loose"
assert src_hd.exists("data/hd/global/meta.json")
assert src_hd.read_json("data/hd/global/meta.json") == {"ok": True}

# 4) CASC layout with mock casc_extract script & allowlist enforcement
casc_root = base / "casc_root"
(casc_root / "Data" / "data").mkdir(parents=True)
mock_bin = base / "mock_casc_extract.sh"
mock_bin.write_text("""#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == "--list" ]]; then
  echo "data/hd/global/ui/items/test.json"
  echo "secrets/private.txt"
elif [[ "$1" == "--extract" ]]; then
  mkdir -p "$(dirname "$4")"
  printf '{"extracted": true}' > "$4"
fi
""", encoding="utf-8")
mock_bin.chmod(mock_bin.stat().st_mode | stat.S_IEXEC)
src_casc = D2rDataSource(casc_root, casc_extract_bin=mock_bin, cache_dir=base / "cache")
assert src_casc.mode == "casc"
assert src_casc.list_prefix("data/hd") == ["data/hd/global/ui/items/test.json"]
assert src_casc.read_json("data/hd/global/ui/items/test.json") == {"extracted": True}
try:
    src_casc.read_bytes("secrets/private.txt")
    raise AssertionError("Expected PermissionError for non-allowlisted path")
except PermissionError:
    pass
`
    const proc = spawnSync(
      'python3',
      ['-c', pyCheck, join(REPO_ROOT, 'tools/d2r-baker'), tmpBase],
      { encoding: 'utf8' },
    )
    expect(proc.status, proc.stderr).toBe(0)
  })
})
