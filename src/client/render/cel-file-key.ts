/**
 * 1.13c `Missiles.txt` `CelFile` / `Overlay.txt` `Filename` art keys.
 *
 * The tables name DCCs with backslash paths relative to `data\global\missiles` / `data\global\overlays`
 * (`expansion\FireTraumaMissile`, `Expansion\ShockField`), while the baker (`pack-missiles` / `pack-overlays`)
 * writes `meta.celFile` with forward slashes (`expansion/FireTraumaMissile`). The game resolves the file
 * case-insensitively through the MPQ, so every art-map registration and lookup must go through the same key:
 * lowercase, `\` -> `/` (Issue #1043).
 */
const normalizedCelKeyCache = new Map<string, string>()
const celArtKeyCache = new Map<string, string>()

export function normalizeCelFileKey(celFile: string): string {
  const cached = normalizedCelKeyCache.get(celFile)
  if (cached !== undefined) return cached
  const normalized = celFile.trim().replace(/\\/g, '/').toLowerCase()
  normalizedCelKeyCache.set(celFile, normalized)
  return normalized
}

/**
 * Art-map key of a DCC. Kept in its own `cel:` namespace so a CelFile can never collide with a missile / overlay
 * row name (Missiles.txt `handofgod` draws `LightningBolt`, while the row `lightningbolt` draws `LightningStrike`).
 */
export function celFileArtKey(celFile: string): string {
  const cached = celArtKeyCache.get(celFile)
  if (cached !== undefined) return cached
  const key = `cel:${normalizeCelFileKey(celFile)}`
  celArtKeyCache.set(celFile, key)
  return key
}

/** `CelFile` / `Filename` values that name no sprite (the row draws nothing). */
export function isNullCelFile(celFile: string | undefined): boolean {
  if (celFile === undefined) return true
  const key = normalizeCelFileKey(celFile)
  return key === '' || key === 'null'
}

/**
 * Resolves the baked atlas of a `Missiles.txt` row strictly by its `CelFile` (the DCC the game draws).
 * The normalised `CelFile` key is tried first; a missile-name key is only accepted when its atlas was baked
 * from the same DCC, so an atlas registered under a row name but baked from another row's art is never used
 * as a substitute.
 */
export function resolveArtByCelFile<A extends { readonly meta: { readonly celFile?: string | undefined } }>(
  map: ReadonlyMap<string, A> | undefined,
  missileKey: string,
  celFile: string,
): A | undefined {
  if (map === undefined) return undefined
  const celKey = normalizeCelFileKey(celFile)
  if (celKey === '' || celKey === 'null') return undefined
  let artKey = celArtKeyCache.get(celFile)
  if (artKey === undefined) {
    artKey = `cel:${celKey}`
    celArtKeyCache.set(celFile, artKey)
  }
  const byCel = map.get(artKey)
  if (byCel !== undefined) return byCel
  const direct = map.get(missileKey)
  const directCel = direct?.meta.celFile
  if (direct !== undefined && directCel !== undefined && normalizeCelFileKey(directCel) === celKey) return direct
  const lower = missileKey.toLowerCase()
  if (lower !== missileKey) {
    const byLower = map.get(lower)
    const lowerCel = byLower?.meta.celFile
    if (byLower !== undefined && lowerCel !== undefined && normalizeCelFileKey(lowerCel) === celKey) return byLower
  }
  return undefined
}
