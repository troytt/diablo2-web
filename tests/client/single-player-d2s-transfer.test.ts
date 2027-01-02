import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  D2S_CHECKSUM_OFFSET,
  D2S_MAGIC,
  extractCharSummaryFromD2s,
  isD2sNewCharacterHeader113c,
  readD2sSave113c,
  verifyD2sChecksum,
  writeD2sChecksum,
  type GameServerAdapter,
} from '../../src/netproto/index.ts'
import { buildStoreZipArchive } from '../../src/common/formats/zip-reader.ts'
import {
  charSummaryToRosterCharacter,
  createInitialFlowState,
  enterCharCreate,
  isValidCharacterName,
} from '../../src/client/frontend/flow-state.ts'
import {
  FrontendRenderer,
  type FrontendManifest,
} from '../../src/client/frontend/frontend-renderer.ts'
import { OnlineSession } from '../../src/client/session/online-session.ts'
import {
  MAX_D2S_UPLOAD_BYTES,
  extractD2sEntriesFromUploadedFiles,
  inspectD2sBytes,
  packD2sSavesAsZip,
  patchD2sCharacterName,
  sanitizeD2sDownloadFilename,
  suggestUniqueD2sRename,
} from '../../src/client/session/single-player-d2s.ts'
import {
  LocalLobbyProvider,
  loadLocalLoopbackImpl,
} from '../../src/server-host/loopback-adapter.ts'

beforeAll(async () => {
  await loadLocalLoopbackImpl()
}, 30_000)

function collectD2sFixtures(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      collectD2sFixtures(full, out)
    } else if (name.endsWith('.d2s')) {
      out.push(full)
    }
  }
  return out.sort()
}

function createMinimalManifest(): FrontendManifest {
  return {
    baseWidth: 800,
    baseHeight: 600,
    assets: {},
    fonts: {},
    animStrips: {},
    strings: {
      en: {
        createNewCharacter: 'CREATE NEW CHARACTER',
        convertToExpansion: 'CONVERT TO EXPANSION',
        deleteCharacter: 'DELETE CHARACTER',
        exit: 'EXIT',
        ok: 'OK',
      },
    },
  } as unknown as FrontendManifest
}

describe('Single-Player .d2s Save Upload & Download (v1.13c)', () => {
  const oracleRoot = join(process.cwd(), 'tests', 'fixtures', 'oracle')
  const fixturePaths = collectD2sFixtures(oracleRoot)

  it('imports, materializes (335B header + full), exports, and parses avatars for all 75 real 1.13c .d2s fixtures', async () => {
    expect(fixturePaths.length).toBeGreaterThanOrEqual(75)
    let headerOnlyCount = 0
    let fullCount = 0

    for (const filePath of fixturePaths) {
      const raw = new Uint8Array(readFileSync(filePath))
      const inspected = inspectD2sBytes(raw, filePath)
      expect(inspected.ok, `Expected valid .d2s for ${filePath}`).toBe(true)
      if (!inspected.ok) continue

      if (inspected.preview.isHeaderOnly) headerOnlyCount++
      else fullCount++

      const lobby = new LocalLobbyProvider({ defaultMapSeed: 0x12345678 })
      const imported = await lobby.importCharacterD2s(inspected.bytes)
      expect(imported.ok).toBe(true)
      expect(imported.character).toBeDefined()

      const exported = await lobby.exportCharacterD2s(inspected.preview.name)
      expect(exported).not.toBeNull()
      expect(verifyD2sChecksum(exported!)).toBe(true)

      // Full saves remain bit-for-bit lossless on import -> export
      if (!isD2sNewCharacterHeader113c(raw)) {
        expect(exported).toEqual(raw)
      }

      const decoded = readD2sSave113c(exported!)
      expect(decoded.name).toBe(inspected.preview.name)
      const summary = extractCharSummaryFromD2s(exported!)
      const rosterChar = charSummaryToRosterCharacter(summary)
      expect(rosterChar.name).toBe(inspected.preview.name)
      expect(rosterChar.level).toBeGreaterThanOrEqual(1)
      expect(rosterChar.level).toBeLessThanOrEqual(99)
    }

    expect(headerOnlyCount).toBeGreaterThan(0)
    expect(fullCount).toBeGreaterThan(0)

    // Verify authentic equipped appearance bytes (0x88..0xA7) map into rawStatString for char_select
    const amazonBytes = new Uint8Array(
      readFileSync(join(oracleRoot, 'saves', 'a1-amazon-l1.d2s')),
    )
    const amaSummary = extractCharSummaryFromD2s(amazonBytes)
    const amaRoster = charSummaryToRosterCharacter(amaSummary)
    expect(amaRoster.avatarDesc?.hasEquippedComponents).toBe(true)
    expect(amaRoster.avatarDesc?.rawComponentCodes[5]).toBe(0x1b)
    expect(amaRoster.avatarDesc?.rawComponentCodes[7]).toBe(0x4f)
  })

  it('produces explicit diagnostics for corrupt, oversized, D2R v97/v99, and legacy v92 files, and supports checksum repair', async () => {
    expect(inspectD2sBytes(new Uint8Array(0))).toMatchObject({ ok: false, code: 'empty' })
    expect(inspectD2sBytes(new Uint8Array(MAX_D2S_UPLOAD_BYTES + 1))).toMatchObject({
      ok: false,
      code: 'too_large',
    })
    expect(inspectD2sBytes(new Uint8Array(10))).toMatchObject({ ok: false, code: 'too_short' })

    const badMagic = new Uint8Array(800)
    expect(inspectD2sBytes(badMagic)).toMatchObject({ ok: false, code: 'invalid_magic' })

    const d2rSave = new Uint8Array(800)
    const d2rView = new DataView(d2rSave.buffer)
    d2rView.setUint32(0x00, D2S_MAGIC, true)
    d2rView.setUint32(0x04, 99, true)
    const d2rRes = inspectD2sBytes(d2rSave, 'd2r.d2s')
    expect(d2rRes).toMatchObject({ ok: false, code: 'unsupported_version_d2r' })
    if (!d2rRes.ok && d2rRes.kind === 'invalid') {
      expect(d2rRes.message.en).toContain('D2R')
      expect(d2rRes.message.zh).toContain('D2R')
    }

    const legacySave = new Uint8Array(800)
    const legacyView = new DataView(legacySave.buffer)
    legacyView.setUint32(0x00, D2S_MAGIC, true)
    legacyView.setUint32(0x04, 92, true)
    expect(inspectD2sBytes(legacySave, 'old109.d2s')).toMatchObject({
      ok: false,
      code: 'unsupported_version_legacy',
    })

    // Corrupt checksum on a real full save -> detected as checksum_repairable & repair imports cleanly
    const realFull = new Uint8Array(
      readFileSync(join(oracleRoot, 'saves', 'a1-amazon-l1.d2s')),
    )
    const badFull = new Uint8Array(realFull)
    badFull[D2S_CHECKSUM_OFFSET] ^= 0xff
    const repairedFullRes = inspectD2sBytes(badFull, 'edited.d2s')
    expect(repairedFullRes.ok).toBe(false)
    expect(repairedFullRes.kind).toBe('checksum_repairable')
    if (!repairedFullRes.ok && repairedFullRes.kind === 'checksum_repairable') {
      expect(verifyD2sChecksum(repairedFullRes.repairedBytes)).toBe(true)
      expect(repairedFullRes.repairedBytes).toEqual(realFull)
    }

    // Corrupt checksum on a 335-byte header-only save -> also repairable
    const realHdr = new Uint8Array(
      readFileSync(join(oracleRoot, 'k6-s2', 'saves', 'k6s2-sorceress-skills.d2s')),
    )
    const badHdr = new Uint8Array(realHdr)
    badHdr[D2S_CHECKSUM_OFFSET + 1] ^= 0x5a
    const repairedHdrRes = inspectD2sBytes(badHdr, 'fresh.d2s')
    expect(repairedHdrRes.kind).toBe('checksum_repairable')
    if (!repairedHdrRes.ok && repairedHdrRes.kind === 'checksum_repairable') {
      expect(repairedHdrRes.preview.isHeaderOnly).toBe(true)
      const lobby = new LocalLobbyProvider()
      const imp = await lobby.importCharacterD2s(repairedHdrRes.repairedBytes)
      expect(imp.ok).toBe(true)
    }
  })

  it('losslessly renames character in-place (0x14..0x23 + checksum) and generates valid unique renames', () => {
    const realFull = new Uint8Array(
      readFileSync(join(oracleRoot, 'saves', 'a1-amazon-l1.d2s')),
    )
    const renamed = patchD2sCharacterName(realFull, 'Valkyrie')
    expect(verifyD2sChecksum(renamed)).toBe(true)
    expect(readD2sSave113c(renamed).name).toBe('Valkyrie')

    // Every byte outside checksum (0x0C..0x0F) and name (0x14..0x23) stays bit-for-bit identical
    for (let i = 0; i < realFull.byteLength; i++) {
      if (i >= 0x0c && i < 0x10) continue
      if (i >= 0x14 && i < 0x24) continue
      expect(renamed[i]).toBe(realFull[i])
    }

    expect(() => patchD2sCharacterName(realFull, 'Bad123')).toThrow()
    expect(() => patchD2sCharacterName(realFull, 'A')).toThrow()
    expect(() => patchD2sCharacterName(realFull, '-Leading')).toThrow()

    const used = new Set(['oracle', 'oraclealt', 'oraclecopy'])
    const suggestion = suggestUniqueD2sRename('Oracle', used)
    expect(isValidCharacterName(suggestion)).toBe(true)
    expect(used.has(suggestion.toLowerCase())).toBe(false)

    expect(sanitizeD2sDownloadFilename('Oracle')).toBe('Oracle.d2s')
    expect(sanitizeD2sDownloadFilename('My/Bad:Name')).toBe('My_Bad_Name.d2s')
  })

  it('packs and extracts multi-character .zip save archives while ignoring macOS metadata entries', async () => {
    const amaBytes = new Uint8Array(
      readFileSync(join(oracleRoot, 'saves', 'a1-amazon-l1.d2s')),
    )
    const palBytes = patchD2sCharacterName(
      new Uint8Array(readFileSync(join(oracleRoot, 'k6-s2c', 'saves', 'k6s2c-act1-paladin.d2s'))),
      'Crusader',
    )

    const zipBytes = packD2sSavesAsZip([
      { name: 'Oracle', bytes: amaBytes },
      { name: 'Crusader', bytes: palBytes },
    ])
    const extracted = await extractD2sEntriesFromUploadedFiles([
      { name: 'backup.zip', bytes: zipBytes },
    ])
    expect(extracted.errors).toEqual([])
    expect(extracted.entries).toHaveLength(2)
    expect(extracted.entries[0]!.bytes).toEqual(amaBytes)
    expect(extracted.entries[1]!.bytes).toEqual(palBytes)

    // ZIP containing macOS junk + non-d2s + valid d2s
    const noisyZip = buildStoreZipArchive([
      { path: '__MACOSX/._Oracle.d2s', bytes: new Uint8Array([1, 2, 3]) },
      { path: 'saves/._Crusader.d2s', bytes: new Uint8Array([4, 5, 6]) },
      { path: 'saves/readme.txt', bytes: new TextEncoder().encode('hello') },
      { path: 'saves/Oracle.d2s', bytes: amaBytes },
    ])
    const noisyExtracted = await extractD2sEntriesFromUploadedFiles([
      { name: 'noisy.zip', bytes: noisyZip },
    ])
    expect(noisyExtracted.errors).toEqual([])
    expect(noisyExtracted.entries).toHaveLength(1)
    expect(noisyExtracted.entries[0]!.bytes).toEqual(amaBytes)
  })

  it('exports live in-game .d2s mid-session on d2kern-113c with newly acquired items and re-imports cleanly', async () => {
    const lobby = new LocalLobbyProvider({ backend: 'd2kern-113c', defaultMapSeed: 0x42424242 })
    const starter = new Uint8Array(
      readFileSync(join(oracleRoot, 'saves', 'a1-amazon-l1.d2s')),
    )
    const renamedStarter = patchD2sCharacterName(starter, 'LiveHero')
    await lobby.importCharacterD2s(renamedStarter)

    const adapter = await lobby.enterKernelGame({ charName: 'LiveHero', difficulty: 0 })
    const session = new OnlineSession()
    const chars = await lobby.listCharacters()
    session.attachGameServer(adapter, {
      localCharacter: {
        characters: chars,
        selectedName: 'LiveHero',
        writeProgression: (n, p) => lobby.writeCharacterProgression(n, p),
      },
    })
    for (let i = 0; i < 6; i++) session.tick(40, i * 40)

    // Drop a Unique Harlequin Crest (uap) near player and pick it up
    const dropped = session.spawnSinglePlayerGroundItem({
      code: 'uap',
      quality: 7,
      uniqueItemId: 249,
      ilvl: 85,
      identified: true,
    })
    for (let i = 0; i < 4; i++) session.tick(40, (6 + i) * 40)
    session.sendCommand({ type: 'ItemPickup', itemId: dropped.itemId, toCursor: false })
    for (let i = 0; i < 8; i++) session.tick(40, (10 + i) * 40)

    // Live export WITHOUT leaving the game
    const liveBytes = session.exportSinglePlayerD2s()
    expect(verifyD2sChecksum(liveBytes)).toBe(true)
    const liveDecoded = readD2sSave113c(liveBytes)
    expect(liveDecoded.name).toBe('LiveHero')
    expect(liveDecoded.items.some((it) => it.code.trim() === 'uap' && it.quality === 7)).toBe(true)

    // Re-import exported live bytes into a completely fresh lobby & verify persistence
    const lobby2 = new LocalLobbyProvider({ backend: 'd2kern-113c' })
    const reimported = await lobby2.importCharacterD2s(liveBytes)
    expect(reimported.ok).toBe(true)
    const exportedBack = await lobby2.exportCharacterD2s('LiveHero')
    expect(exportedBack).toEqual(liveBytes)

    await session.leaveGame()
  })

  it('strictly blocks exportSinglePlayerD2s outside SP and hides canvas import/export buttons in Battle.net or when SP is disabled', () => {
    const session = new OnlineSession()
    expect(() => session.exportSinglePlayerD2s()).toThrow(/Single Player/i)

    // Attach a mock remote online adapter (no localCharacter context, no exportD2s)
    const remoteAdapter: GameServerAdapter = {
      state: 'ingame',
      send: () => undefined,
      onEvent: () => () => undefined,
      onClose: () => () => undefined,
      leave: () => undefined,
      stats: { unknownPackets: 0, opaquePackets: 0, rttMs: 32, bytesIn: 0, bytesOut: 0 },
    }
    session.attachGameServer(remoteAdapter)
    expect(() => session.exportSinglePlayerD2s()).toThrow(/Single Player/i)

    // Frontend canvas button gating checks
    const makeRenderer = (state: ReturnType<typeof createInitialFlowState>) => {
      const fakeCanvas = {
        getContext: () => ({ imageSmoothingEnabled: false }),
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      } as unknown as HTMLCanvasElement
      const r = new FrontendRenderer(fakeCanvas, state)
      r.manifest = createMinimalManifest()
      r.ready = true
      return r
    }

    const onOpenMgr = vi.fn()
    const onExportChar = vi.fn()

    // 1. Battle.net mode: ZERO import/export buttons on char_create or char_select
    const bnetState = createInitialFlowState()
    bnetState.singlePlayerEnabled = true
    bnetState.playMode = 'bnet'
    enterCharCreate(bnetState)
    const bnetRenderer = makeRenderer(bnetState)
    bnetRenderer.setAsyncHandlers({
      onOpenSinglePlayerSaveManager: onOpenMgr,
      onExportSinglePlayerCharacter: onExportChar,
    })
    expect(bnetRenderer.getActiveButtons().some((b) => b.id.includes('d2s'))).toBe(false)
    bnetState.stage = 'char_select'
    expect(bnetRenderer.getActiveButtons().some((b) => b.id.includes('d2s'))).toBe(false)

    // 2. Single-player disabled by deployment switch: ZERO import/export buttons
    const disabledSpState = createInitialFlowState()
    disabledSpState.singlePlayerEnabled = false
    disabledSpState.playMode = 'single'
    enterCharCreate(disabledSpState)
    const disabledRenderer = makeRenderer(disabledSpState)
    disabledRenderer.setAsyncHandlers({
      onOpenSinglePlayerSaveManager: onOpenMgr,
      onExportSinglePlayerCharacter: onExportChar,
    })
    expect(disabledRenderer.getActiveButtons().some((b) => b.id.includes('d2s'))).toBe(false)

    // 3. Single-player enabled & playMode='single': buttons shown and wired cleanly
    const spState = createInitialFlowState()
    spState.singlePlayerEnabled = true
    spState.playMode = 'single'
    enterCharCreate(spState)
    const spRenderer = makeRenderer(spState)
    spRenderer.setAsyncHandlers({
      onOpenSinglePlayerSaveManager: onOpenMgr,
      onExportSinglePlayerCharacter: onExportChar,
    })
    const createImportBtn = spRenderer
      .getActiveButtons()
      .find((b) => b.id === 'char_create_import_d2s')
    expect(createImportBtn).toBeDefined()
    createImportBtn?.onClick()
    expect(onOpenMgr).toHaveBeenCalledTimes(1)

    spState.stage = 'char_select'
    const selectImportBtn = spRenderer
      .getActiveButtons()
      .find((b) => b.id === 'char_select_import_d2s')
    const selectExportBtnEmpty = spRenderer
      .getActiveButtons()
      .find((b) => b.id === 'char_select_export_d2s')
    expect(selectImportBtn).toBeDefined()
    expect(selectExportBtnEmpty?.disabled).toBe(true)

    const amaBytes = new Uint8Array(
      readFileSync(join(oracleRoot, 'saves', 'a1-amazon-l1.d2s')),
    )
    spState.roster = [charSummaryToRosterCharacter(extractCharSummaryFromD2s(amaBytes))]
    spState.selectedSlotIndex = 0
    const selectExportBtn = spRenderer
      .getActiveButtons()
      .find((b) => b.id === 'char_select_export_d2s')
    expect(selectExportBtn?.disabled).toBe(false)
    selectExportBtn?.onClick()
    expect(onExportChar).toHaveBeenCalledWith(spState, 'Oracle')
  })

  it('rejects a corrupt checksum payload that still fails structural parsing after recomputing checksum', () => {
    const garbage = new Uint8Array(900)
    const v = new DataView(garbage.buffer)
    v.setUint32(0x00, D2S_MAGIC, true)
    v.setUint32(0x04, 96, true)
    v.setUint32(0x08, 900, true)
    writeD2sChecksum(garbage)
    garbage[D2S_CHECKSUM_OFFSET] ^= 0x01
    const res = inspectD2sBytes(garbage, 'garbage.d2s')
    expect(res.ok).toBe(false)
    expect(res.kind).toBe('invalid')
  })
})
