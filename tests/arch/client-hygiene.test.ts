import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '../..')
const SRC_DIR = resolve(ROOT_DIR, 'src')
const CLIENT_DIR = resolve(SRC_DIR, 'client')
const NETPROTO_DIR = resolve(SRC_DIR, 'netproto')
const PLUGINS_DIR = resolve(ROOT_DIR, 'plugins')
const PUBLIC_DIR = resolve(ROOT_DIR, 'public')

const MAX_CLIENT_FILE_LOC = 1200
const GENERATED_CLIENT_FILE_SUFFIXES = ['.generated.ts', '-meta.ts', '.gen.ts'] as const

const ALLOWED_CLIENT_TYPE_SCCS: readonly (readonly string[])[] = [
  [
    'src/client/guide/level-graph.gen.ts',
    'src/client/guide/level-links.ts',
  ],
  [
    'src/client/plugin-host/api.ts',
    'src/client/plugin-host/mod-menu-text.ts',
    'src/client/plugin-host/plugin-config-store.ts',
    'src/client/plugin-host/plugin-host.ts',
    'src/client/plugin-host/plugin-menu-model.ts',
    'src/client/plugin-host/types.ts',
  ],
  [
    'src/client/settings/client-settings.ts',
    'src/client/settings/graphics-quality.ts',
  ],
]

const FORBIDDEN_CLIENT_LAYER_EDGES: Readonly<Record<string, ReadonlySet<string>>> = {
  world: new Set([
    'render',
    'scene',
    'ui',
    'ui-model',
    'input',
    'frontend',
    'toolbar',
    'session',
    'plugin-host',
    'guide',
    'multibox',
  ]),
  'ui-model': new Set(['ui', 'render', 'scene', 'frontend', 'toolbar', 'audio', 'input']),
  map: new Set(['scene', 'ui', 'multibox', 'frontend']),
  render: new Set(['ui', 'scene', 'frontend', 'toolbar']),
  scene: new Set(['ui', 'frontend', 'guide']),
  automap: new Set(['ui']),
  audio: new Set(['world']),
}

const ALLOWED_CLIENT_LOC_OVER_1200: Readonly<Record<string, number>> = {
  'src/client/audio/audio-runtime-113c.ts': 1467,
  'src/client/audio/music-streamer.ts': 1666,
  'src/client/automap/automap-view.ts': 1598,
  'src/client/guide/autopilot.ts': 1277,
  'src/client/render/character-skin-cache.ts': 1801,
  'src/client/scene/entity-art-loader.ts': 1557,
  'src/client/session/session-level-navigation.ts': 1541,
  'src/client/session/session-render-builder.ts': 1528,
  'src/client/session/single-player-d2s-editor.ts': 1501,
  'src/client/ui/d2r-ui-service.ts': 1656,
  'src/client/ui/font.ts': 1874,
  'src/client/ui/hotkeys.ts': 1820,
  'src/client/ui/panels/escape-monster-tooltip.ts': 1852,
  'src/client/ui/panels/hireling-panel.ts': 1401,
  'src/client/ui/panels/npc-dialog-menu.ts': 1824,
  'src/client/ui/single-player-save-modal.ts': 1551,
  'src/client/ui/skill-tree-panel.ts': 1486,
  'src/client/ui/world-panels-context.ts': 1274,
  'src/client/view/scene-source.ts': 1949,
  'src/client/world/client-unit.ts': 1495,
  'src/client/world/derived-stats.ts': 1573,
  'src/client/world/skill-targeting-113c.ts': 1501,
  'src/client/world/stat-engine.ts': 1714,
  'src/client/world/world-quest-fx.ts': 1314,
}

const ALLOWED_CLIENT_COLON_ANY: Readonly<Record<string, number>> = {
  'src/client/ui/character-sheet/character-sheet-context.ts': 1,
  'src/client/ui/dom-overlay.ts': 1,
  'src/client/ui/world-panels.ts': 2,
  'src/client/world/events/index.ts': 1,
}

interface ModuleEdge {
  readonly spec: string
  readonly isTypeOnly: boolean
}

interface ParsedModuleInfo {
  readonly rel: string
  readonly abs: string
  readonly text: string
  readonly sf: ts.SourceFile
  readonly edges: readonly ModuleEdge[]
}

interface HygieneFindings {
  readonly asAny: readonly string[]
  readonly recordStringAny: readonly string[]
  readonly midFileImports: readonly string[]
  readonly colonAny: readonly string[]
}

function toPosix(p: string): string {
  return p.replace(/\\/g, '/')
}

function collectFiles(dir: string, predicate: (name: string) => boolean): string[] {
  const results: string[] = []
  let entries: string[] = []
  try {
    entries = readdirSync(dir)
  } catch {
    return results
  }
  for (const name of entries) {
    const full = resolve(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      results.push(...collectFiles(full, predicate))
    } else if (predicate(name)) {
      results.push(full)
    }
  }
  return results.sort()
}

function countPosixLines(text: string): number {
  const lines = text.split('\n')
  return text.endsWith('\n') ? lines.length - 1 : lines.length
}

function isGeneratedClientFile(rel: string): boolean {
  return GENERATED_CLIENT_FILE_SUFFIXES.some((suffix) => rel.endsWith(suffix))
}

function clientSubdir(rel: string): string {
  const parts = rel.split('/')
  return parts.length > 3 ? (parts[2] ?? '<root>') : '<root>'
}

function isImportMetaUrl(node: ts.Expression): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'url' &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    node.expression.name.text === 'meta'
  )
}

function extractModuleEdges(sf: ts.SourceFile, text: string): ModuleEdge[] {
  const edges: ModuleEdge[] = []

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text
      const clause = stmt.importClause
      if (!clause) {
        edges.push({ spec, isTypeOnly: false })
        continue
      }
      if (clause.isTypeOnly) {
        edges.push({ spec, isTypeOnly: true })
        continue
      }
      let hasValue = clause.name !== undefined
      let hasType = false
      const bindings = clause.namedBindings
      if (bindings) {
        if (ts.isNamespaceImport(bindings)) {
          hasValue = true
        } else if (ts.isNamedImports(bindings)) {
          if (bindings.elements.length === 0 && !hasValue) {
            hasValue = true
          }
          for (const el of bindings.elements) {
            if (el.isTypeOnly) hasType = true
            else hasValue = true
          }
        }
      }
      if (hasValue) edges.push({ spec, isTypeOnly: false })
      if (hasType) edges.push({ spec, isTypeOnly: true })
    } else if (ts.isImportEqualsDeclaration(stmt)) {
      if (
        ts.isExternalModuleReference(stmt.moduleReference) &&
        ts.isStringLiteral(stmt.moduleReference.expression)
      ) {
        edges.push({ spec: stmt.moduleReference.expression.text, isTypeOnly: Boolean(stmt.isTypeOnly) })
      }
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier !== undefined &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      const spec = stmt.moduleSpecifier.text
      if (stmt.isTypeOnly) {
        edges.push({ spec, isTypeOnly: true })
        continue
      }
      const clause = stmt.exportClause
      if (!clause || ts.isNamespaceExport(clause)) {
        edges.push({ spec, isTypeOnly: false })
      } else if (ts.isNamedExports(clause)) {
        let hasValue = false
        let hasType = false
        for (const el of clause.elements) {
          if (el.isTypeOnly) hasType = true
          else hasValue = true
        }
        if (hasValue) edges.push({ spec, isTypeOnly: false })
        if (hasType) edges.push({ spec, isTypeOnly: true })
      }
    }
  }

  const needDeepScan =
    text.includes('import(') ||
    text.includes('import (') ||
    text.includes('import.meta.url')

  if (needDeepScan) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0]
        if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
          edges.push({ spec: arg.text, isTypeOnly: false })
        }
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      ) {
        edges.push({ spec: node.argument.literal.text, isTypeOnly: true })
      } else if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'URL' &&
        node.arguments !== undefined &&
        node.arguments.length >= 2
      ) {
        const arg0 = node.arguments[0]
        const arg1 = node.arguments[1]
        if (
          arg0 &&
          arg1 &&
          (ts.isStringLiteral(arg0) || ts.isNoSubstitutionTemplateLiteral(arg0)) &&
          isImportMetaUrl(arg1)
        ) {
          edges.push({ spec: arg0.text, isTypeOnly: false })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  return edges
}

function extractModuleEdgesFromSource(fileName: string, text: string): ModuleEdge[] {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  return extractModuleEdges(sf, text)
}

function extractHtmlEdges(htmlFileName: string, html: string): ModuleEdge[] {
  const edges: ModuleEdge[] = []
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = scriptRe.exec(html)) !== null) {
    const attrs = match[1] ?? ''
    const body = match[2] ?? ''
    const srcMatch = /\bsrc=["']([^"']+)["']/.exec(attrs)
    if (srcMatch?.[1]) {
      edges.push({ spec: srcMatch[1], isTypeOnly: false })
    }
    if (body.trim().length > 0 && /\btype=["']module["']/.test(attrs)) {
      edges.push(...extractModuleEdgesFromSource(`${htmlFileName}#inline.ts`, body))
    }
  }
  return edges
}

function resolveLocalImport(fromAbs: string, spec: string): string | null {
  if (!spec) return null
  const cleanSpec = (spec.split('?')[0] ?? '').split('#')[0] ?? ''
  let base: string
  if (cleanSpec.startsWith('.')) {
    base = resolve(dirname(fromAbs), cleanSpec)
  } else if (cleanSpec.startsWith('/')) {
    base = resolve(ROOT_DIR, cleanSpec.slice(1))
  } else {
    return null
  }
  const candidates: string[] = [base]
  if (base.endsWith('.js')) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.d.ts`)
  } else if (base.endsWith('.mjs')) {
    candidates.push(`${base.slice(0, -4)}.mts`)
  } else if (!extname(base)) {
    candidates.push(
      `${base}.ts`,
      `${base}.d.ts`,
      `${base}.js`,
      resolve(base, 'index.ts'),
      resolve(base, 'index.js'),
    )
  }
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return toPosix(relative(ROOT_DIR, candidate))
    }
  }
  return null
}

function findTarjanSccs(
  nodes: readonly string[],
  adj: ReadonlyMap<string, ReadonlySet<string>>,
): string[][] {
  let nextIndex = 0
  const stack: string[] = []
  const onStack = new Set<string>()
  const indices = new Map<string, number>()
  const lowlink = new Map<string, number>()
  const nodeSet = new Set(nodes)
  const sccs: string[][] = []

  const strongConnect = (v: string): void => {
    indices.set(v, nextIndex)
    lowlink.set(v, nextIndex)
    nextIndex += 1
    stack.push(v)
    onStack.add(v)

    const neighbors = adj.get(v)
    if (neighbors) {
      for (const w of neighbors) {
        if (!nodeSet.has(w)) continue
        if (!indices.has(w)) {
          strongConnect(w)
          lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!))
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!))
        }
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = []
      while (true) {
        const w = stack.pop()!
        onStack.delete(w)
        comp.push(w)
        if (w === v) break
      }
      if (comp.length > 1) {
        comp.sort()
        sccs.push(comp)
      } else if (neighbors?.has(v)) {
        sccs.push(comp)
      }
    }
  }

  for (const node of [...nodes].sort()) {
    if (!indices.has(node)) strongConnect(node)
  }
  sccs.sort((a, b) => a.join('\0').localeCompare(b.join('\0')))
  return sccs
}

function checkTypeSccRatchet(
  actualSccs: readonly (readonly string[])[],
  allowlist: readonly (readonly string[])[],
): string[] {
  const canonicalize = (scc: readonly string[]): string => [...scc].sort().join(' | ')
  const actualSet = new Set(actualSccs.map(canonicalize))
  const allowedSet = new Set(allowlist.map(canonicalize))
  const violations: string[] = []
  for (const key of [...actualSet].sort()) {
    if (!allowedSet.has(key)) {
      violations.push(`new or expanded import cycle: [${key}]`)
    }
  }
  for (const key of [...allowedSet].sort()) {
    if (!actualSet.has(key)) {
      violations.push(`resolved or changed SCC still listed in allowlist (remove it): [${key}]`)
    }
  }
  return violations
}

function findLayeringViolations(
  valueAdj: ReadonlyMap<string, ReadonlySet<string>>,
  forbidden: Readonly<Record<string, ReadonlySet<string>>>,
): string[] {
  const violations: string[] = []
  for (const [src, targets] of [...valueAdj.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!src.startsWith('src/client/')) continue
    const srcLayer = clientSubdir(src)
    const blocked = forbidden[srcLayer]
    if (!blocked) continue
    for (const dst of [...targets].sort()) {
      if (!dst.startsWith('src/client/')) continue
      const dstLayer = clientSubdir(dst)
      if (blocked.has(dstLayer)) {
        violations.push(`${src} (${srcLayer}) -> ${dst} (${dstLayer})`)
      }
    }
  }
  return violations
}

function checkLocAllowlist(
  locByFile: ReadonlyMap<string, number>,
  maxLoc: number,
  allowlist: Readonly<Record<string, number>>,
): string[] {
  const violations: string[] = []
  for (const [rel, loc] of [...locByFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const cap = allowlist[rel]
    if (cap === undefined) {
      if (loc > maxLoc) {
        violations.push(`${rel}: ${loc} LOC exceeds ${maxLoc} LOC ceiling`)
      }
    } else if (loc > cap) {
      violations.push(`${rel}: ${loc} LOC exceeds shrink-only cap ${cap}`)
    } else if (loc <= maxLoc) {
      violations.push(`${rel}: ${loc} LOC is now <= ${maxLoc}; remove from allowlist`)
    }
  }
  for (const rel of Object.keys(allowlist).sort()) {
    if (!locByFile.has(rel)) {
      violations.push(`${rel}: listed in LOC allowlist but file no longer exists; remove it`)
    }
  }
  return violations
}

function checkCountRatchet(
  countsByFile: ReadonlyMap<string, number>,
  allowlist: Readonly<Record<string, number>>,
  label: string,
): string[] {
  const violations: string[] = []
  for (const [rel, count] of [...countsByFile.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const cap = allowlist[rel]
    if (cap === undefined) {
      if (count > 0) {
        violations.push(`${rel}: ${count} ${label} (unlisted; expected 0)`)
      }
    } else if (count > cap) {
      violations.push(`${rel}: ${count} ${label} exceeds shrink-only cap ${cap}`)
    } else if (count === 0) {
      violations.push(`${rel}: 0 ${label}; remove from allowlist`)
    }
  }
  for (const rel of Object.keys(allowlist).sort()) {
    if (!countsByFile.has(rel)) {
      violations.push(`${rel}: listed in ${label} allowlist but file no longer exists; remove it`)
    }
  }
  return violations
}

function findReachable(
  roots: readonly string[],
  adj: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const seen = new Set<string>()
  const queue: string[] = []
  for (const root of roots) {
    if (!seen.has(root)) {
      seen.add(root)
      queue.push(root)
    }
  }
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i]!
    const neighbors = adj.get(cur)
    if (!neighbors) continue
    for (const next of neighbors) {
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

function inspectFileHygiene(rel: string, text: string, existingSf?: ts.SourceFile): HygieneFindings {
  const sf = existingSf ?? ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const asAny: string[] = []
  const recordStringAny: string[] = []
  const midFileImports: string[] = []
  const colonAny: string[] = []

  const lineOf = (node: ts.Node): number => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1

  let seenNonImport = false
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) || ts.isImportEqualsDeclaration(stmt)) {
      if (seenNonImport) {
        midFileImports.push(`${rel}:${lineOf(stmt)}`)
      }
    } else if (!ts.isEmptyStatement(stmt)) {
      seenNonImport = true
    }
  }

  if (text.includes('any')) {
    const visit = (node: ts.Node): void => {
      if (ts.isAsExpression(node) && node.type.kind === ts.SyntaxKind.AnyKeyword) {
        asAny.push(`${rel}:${lineOf(node)}`)
      } else if (
        ts.isTypeReferenceNode(node) &&
        ts.isIdentifier(node.typeName) &&
        node.typeName.text === 'Record' &&
        node.typeArguments !== undefined &&
        node.typeArguments.length === 2 &&
        node.typeArguments[0]?.kind === ts.SyntaxKind.StringKeyword &&
        node.typeArguments[1]?.kind === ts.SyntaxKind.AnyKeyword
      ) {
        recordStringAny.push(`${rel}:${lineOf(node)}`)
      }
      if (
        (ts.isParameter(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isPropertySignature(node) ||
          ts.isVariableDeclaration(node) ||
          ts.isIndexSignatureDeclaration(node)) &&
        node.type?.kind === ts.SyntaxKind.AnyKeyword
      ) {
        colonAny.push(`${rel}:${lineOf(node.type)}`)
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }

  return { asAny, recordStringAny, midFileImports, colonAny }
}

function findShowcaseIncludes(include: readonly unknown[] | undefined): string[] {
  if (!include) return []
  const violations: string[] = []
  for (const entry of include) {
    if (typeof entry === 'string' && entry.toLowerCase().includes('showcase')) {
      violations.push(entry)
    }
  }
  return violations
}

function findShowcaseShadowFiles(publicEntries: readonly string[]): string[] {
  return publicEntries.filter((name) => name.endsWith('-showcase.html')).sort()
}

function parseModuleFile(abs: string): ParsedModuleInfo {
  const rel = toPosix(relative(ROOT_DIR, abs))
  const text = readFileSync(abs, 'utf8')
  const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)
  const edges = extractModuleEdges(sf, text)
  return { rel, abs, text, sf, edges }
}

let cachedGraph: {
  readonly clientModules: readonly ParsedModuleInfo[]
  readonly netprotoModules: readonly ParsedModuleInfo[]
  readonly pluginModules: readonly ParsedModuleInfo[]
  readonly allAdj: ReadonlyMap<string, ReadonlySet<string>>
  readonly valueAdj: ReadonlyMap<string, ReadonlySet<string>>
} | null = null

function getWorkspaceGraph() {
  if (cachedGraph) return cachedGraph
  const clientModules = collectFiles(CLIENT_DIR, (n) => n.endsWith('.ts')).map(parseModuleFile)
  const netprotoModules = collectFiles(NETPROTO_DIR, (n) => n.endsWith('.ts')).map(parseModuleFile)
  const pluginModules = collectFiles(PLUGINS_DIR, (n) => n.endsWith('.ts')).map(parseModuleFile)

  const allAdj = new Map<string, Set<string>>()
  const valueAdj = new Map<string, Set<string>>()
  const ensureNode = (rel: string): void => {
    if (!allAdj.has(rel)) allAdj.set(rel, new Set())
    if (!valueAdj.has(rel)) valueAdj.set(rel, new Set())
  }

  for (const mod of [...clientModules, ...netprotoModules, ...pluginModules]) {
    ensureNode(mod.rel)
    for (const edge of mod.edges) {
      const targetRel = resolveLocalImport(mod.abs, edge.spec)
      if (!targetRel) continue
      allAdj.get(mod.rel)!.add(targetRel)
      if (!edge.isTypeOnly) {
        valueAdj.get(mod.rel)!.add(targetRel)
      }
    }
  }

  const htmlRoots = [
    resolve(ROOT_DIR, 'play.html'),
    resolve(ROOT_DIR, 'index.html'),
    resolve(PUBLIC_DIR, 'musicbox.html'),
    ...collectFiles(PLUGINS_DIR, (n) => n.endsWith('.html')),
  ]
  for (const htmlAbs of htmlRoots) {
    if (!existsSync(htmlAbs)) continue
    const htmlRel = toPosix(relative(ROOT_DIR, htmlAbs))
    ensureNode(htmlRel)
    const htmlText = readFileSync(htmlAbs, 'utf8')
    for (const edge of extractHtmlEdges(htmlRel, htmlText)) {
      const targetRel = resolveLocalImport(htmlAbs, edge.spec)
      if (!targetRel) continue
      allAdj.get(htmlRel)!.add(targetRel)
      if (!edge.isTypeOnly) {
        valueAdj.get(htmlRel)!.add(targetRel)
      }
    }
  }

  cachedGraph = { clientModules, netprotoModules, pluginModules, allAdj, valueAdj }
  return cachedGraph
}

describe('Client Hygiene & Modularity Guardrails (Rules 14–19)', () => {
  it('Rule 14: zero circular value imports in src/client/** and src/netproto/**, and exact shrink-only allowlist for type-inclusive SCCs', () => {
    const { clientModules, netprotoModules, allAdj, valueAdj } = getWorkspaceGraph()
    const clientNodes = clientModules.map((m) => m.rel)
    const netprotoNodes = netprotoModules.map((m) => m.rel)
    expect(clientNodes.length).toBeGreaterThan(100)
    expect(netprotoNodes.length).toBeGreaterThan(0)

    expect(findTarjanSccs(clientNodes, valueAdj)).toEqual([])
    expect(findTarjanSccs(netprotoNodes, valueAdj)).toEqual([])
    expect(findTarjanSccs([...clientNodes, ...netprotoNodes], valueAdj)).toEqual([])

    const actualTypeSccs = findTarjanSccs(clientNodes, allAdj)
    expect(checkTypeSccRatchet(actualTypeSccs, ALLOWED_CLIENT_TYPE_SCCS)).toEqual([])
  })

  it('Rule 15: enforces client internal layering DAG (no forbidden upward value imports)', () => {
    const { valueAdj } = getWorkspaceGraph()
    expect(findLayeringViolations(valueAdj, FORBIDDEN_CLIENT_LAYER_EDGES)).toEqual([])
  })

  it('Rule 16: enforces 1,200 LOC ceiling on hand-written src/client/**/*.ts with exact shrink-only allowlist', () => {
    const { clientModules } = getWorkspaceGraph()
    const locByFile = new Map<string, number>()
    for (const mod of clientModules) {
      if (isGeneratedClientFile(mod.rel)) continue
      locByFile.set(mod.rel, countPosixLines(mod.text))
    }
    expect(locByFile.size).toBeGreaterThan(100)
    expect(checkLocAllowlist(locByFile, MAX_CLIENT_FILE_LOC, ALLOWED_CLIENT_LOC_OVER_1200)).toEqual([])
  })

  it('Rule 17: zero dead files in src/client/** (100% reachable from client HTML entries, plugins/**, and sw.ts)', () => {
    const { clientModules, pluginModules, allAdj } = getWorkspaceGraph()
    const roots = [
      'play.html',
      'index.html',
      'public/musicbox.html',
      'src/client/sw/sw.ts',
      ...pluginModules.map((m) => m.rel),
      ...collectFiles(PLUGINS_DIR, (n) => n.endsWith('.html')).map((abs) =>
        toPosix(relative(ROOT_DIR, abs)),
      ),
    ]
    const reachable = findReachable(roots, allAdj)
    const unreachable = clientModules.map((m) => m.rel).filter((rel) => !reachable.has(rel)).sort()
    expect(unreachable).toEqual([])
  })

  it('Rule 18: zero as-any, zero Record<string, any>, zero mid-file imports, and exact shrink-only colonAny ratchet in src/client/**', () => {
    const { clientModules } = getWorkspaceGraph()
    const asAny: string[] = []
    const recordStringAny: string[] = []
    const midFileImports: string[] = []
    const colonAnyCounts = new Map<string, number>()

    for (const mod of clientModules) {
      const findings = inspectFileHygiene(mod.rel, mod.text, mod.sf)
      asAny.push(...findings.asAny)
      recordStringAny.push(...findings.recordStringAny)
      midFileImports.push(...findings.midFileImports)
      colonAnyCounts.set(mod.rel, findings.colonAny.length)
    }

    expect(asAny).toEqual([])
    expect(recordStringAny).toEqual([])
    expect(midFileImports).toEqual([])
    expect(checkCountRatchet(colonAnyCounts, ALLOWED_CLIENT_COLON_ANY, 'colonAny')).toEqual([])
  })

  it('Rule 19: tsconfig.client.json excludes showcase entries and public/ contains no *-showcase.html shadow files', () => {
    const tsconfigPath = resolve(ROOT_DIR, 'tsconfig.client.json')
    const parsed = ts.readConfigFile(tsconfigPath, (p) => readFileSync(p, 'utf8'))
    expect(parsed.error).toBeUndefined()
    const cfg = parsed.config as { readonly include?: readonly unknown[] }
    expect(Array.isArray(cfg.include)).toBe(true)
    expect(findShowcaseIncludes(cfg.include)).toEqual([])

    const publicEntries = existsSync(PUBLIC_DIR) ? readdirSync(PUBLIC_DIR) : []
    expect(findShowcaseShadowFiles(publicEntries)).toEqual([])
  })

  it('self-check: pure rule helpers catch synthetic violations and accept clean inputs (Rules 14–19)', () => {
    // Rule 14: edge classification, Tarjan SCC, and shrink-only SCC ratchet
    const edges = extractModuleEdgesFromSource(
      'sample.ts',
      [
        "import type { A } from './type-only.ts'",
        "import { type B } from './inline-type.ts'",
        "import { type C, val } from './mixed.ts'",
        "import './side-effect.ts'",
        "export type { D } from './reexport-type.ts'",
        "export { type E } from './reexport-inline-type.ts'",
        "export { fn } from './reexport-val.ts'",
        "const dyn = () => import('./dyn.ts')",
        "const u = new URL('./worker.ts', import.meta.url)",
      ].join('\n'),
    )
    const valSpecs = new Set(edges.filter((e) => !e.isTypeOnly).map((e) => e.spec))
    const typeSpecs = new Set(edges.filter((e) => e.isTypeOnly).map((e) => e.spec))
    expect(valSpecs).toEqual(new Set(['./mixed.ts', './side-effect.ts', './reexport-val.ts', './dyn.ts', './worker.ts']))
    expect(typeSpecs).toEqual(new Set(['./type-only.ts', './inline-type.ts', './mixed.ts', './reexport-type.ts', './reexport-inline-type.ts']))

    const cyclicAdj = new Map<string, Set<string>>([
      ['a.ts', new Set(['b.ts'])],
      ['b.ts', new Set(['a.ts'])],
      ['c.ts', new Set()],
    ])
    expect(findTarjanSccs(['a.ts', 'b.ts', 'c.ts'], cyclicAdj)).toEqual([['a.ts', 'b.ts']])
    const selfLoopAdj = new Map<string, Set<string>>([['s.ts', new Set(['s.ts'])]])
    expect(findTarjanSccs(['s.ts'], selfLoopAdj)).toEqual([['s.ts']])
    const acyclicAdj = new Map<string, Set<string>>([
      ['a.ts', new Set(['b.ts'])],
      ['b.ts', new Set()],
    ])
    expect(findTarjanSccs(['a.ts', 'b.ts'], acyclicAdj)).toEqual([])
    expect(checkTypeSccRatchet([['a.ts', 'b.ts']], [['a.ts', 'b.ts']])).toEqual([])
    expect(checkTypeSccRatchet([['a.ts', 'b.ts']], [])).toHaveLength(1)
    expect(checkTypeSccRatchet([], [['a.ts', 'b.ts']])).toHaveLength(1)

    // Rule 15: client layering DAG
    const badLayerAdj = new Map<string, Set<string>>([
      ['src/client/world/foo.ts', new Set(['src/client/ui/bar.ts'])],
      ['src/client/audio/sfx.ts', new Set(['src/client/world/foo.ts'])],
    ])
    expect(findLayeringViolations(badLayerAdj, FORBIDDEN_CLIENT_LAYER_EDGES)).toHaveLength(2)
    const okLayerAdj = new Map<string, Set<string>>([
      ['src/client/ui/bar.ts', new Set(['src/client/world/foo.ts'])],
      ['src/client/world/foo.ts', new Set(['src/client/audio/sfx.ts'])],
    ])
    expect(findLayeringViolations(okLayerAdj, FORBIDDEN_CLIENT_LAYER_EDGES)).toEqual([])

    // Rule 16: LOC ceiling & shrink-only allowlist
    expect(countPosixLines('a\nb\n')).toBe(2)
    expect(countPosixLines('a\nb')).toBe(2)
    expect(isGeneratedClientFile('src/client/render/missiles-meta.ts')).toBe(true)
    expect(isGeneratedClientFile('src/client/guide/level-graph.gen.ts')).toBe(true)
    expect(isGeneratedClientFile('src/client/foo.generated.ts')).toBe(true)
    expect(isGeneratedClientFile('src/client/foo.ts')).toBe(false)
    const allowLoc = { 'keep.ts': 1400, 'shrank.ts': 1300, 'grew.ts': 1300, 'gone.ts': 1250 }
    const locMap = new Map<string, number>([
      ['ok.ts', 1200],
      ['unlisted-big.ts', 1201],
      ['keep.ts', 1350],
      ['shrank.ts', 1200],
      ['grew.ts', 1301],
    ])
    expect(checkLocAllowlist(locMap, 1200, allowLoc)).toHaveLength(4)
    expect(checkLocAllowlist(new Map([['ok.ts', 1200], ['keep.ts', 1400]]), 1200, { 'keep.ts': 1400 })).toEqual([])

    // Rule 17: reachability
    const reachAdj = new Map<string, Set<string>>([
      ['play.html', new Set(['src/client/main.ts'])],
      ['src/client/main.ts', new Set(['src/client/ctx.ts'])],
      ['src/client/dead.ts', new Set()],
    ])
    const reached = findReachable(['play.html'], reachAdj)
    expect(reached.has('src/client/ctx.ts')).toBe(true)
    expect(reached.has('src/client/dead.ts')).toBe(false)

    // Rule 18: as any, Record<string, any>, mid-file import, colonAny ratchet
    const dirty = inspectFileHygiene(
      'dirty.ts',
      [
        "import { a } from './a.ts'",
        'const x = a as any',
        'type M = Record<string, any>',
        'function f(p: any) { return p }',
        "import { b } from './b.ts'",
      ].join('\n'),
    )
    expect(dirty.asAny).toHaveLength(1)
    expect(dirty.recordStringAny).toHaveLength(1)
    expect(dirty.colonAny).toHaveLength(1)
    expect(dirty.midFileImports).toHaveLength(1)

    const clean = inspectFileHygiene(
      'clean.ts',
      [
        "import { a } from './a.ts'",
        "import type { B } from './b.ts'",
        'export type { B }',
        '// comment mentioning as any and Record<string, any> and x: any',
        'const x = a as unknown',
        'type M = Record<string, unknown>',
        'function f(p: unknown) { return p }',
      ].join('\n'),
    )
    expect(clean.asAny).toEqual([])
    expect(clean.recordStringAny).toEqual([])
    expect(clean.colonAny).toEqual([])
    expect(clean.midFileImports).toEqual([])
    expect(checkCountRatchet(new Map([['a.ts', 1]]), { 'a.ts': 1 }, 'colonAny')).toEqual([])
    expect(checkCountRatchet(new Map([['a.ts', 2], ['b.ts', 1]]), { 'a.ts': 1, 'gone.ts': 1 }, 'colonAny')).toHaveLength(3)
    expect(checkCountRatchet(new Map([['a.ts', 0]]), { 'a.ts': 1 }, 'colonAny')).toHaveLength(1)

    // Rule 19: showcase isolation
    expect(findShowcaseIncludes(['src/client/**/*.ts', 'showcase/**/*.ts'])).toEqual(['showcase/**/*.ts'])
    expect(findShowcaseIncludes(['src/client/**/*.ts'])).toEqual([])
    expect(findShowcaseShadowFiles(['musicbox.html', 'foo-showcase.html'])).toEqual(['foo-showcase.html'])
    expect(findShowcaseShadowFiles(['musicbox.html'])).toEqual([])
  })
})
