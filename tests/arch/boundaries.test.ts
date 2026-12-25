import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'
import { describe, expect, it } from 'vitest'
import viteConfig from '../../vite.config.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = resolve(__dirname, '../..')
const SRC_DIR = resolve(ROOT_DIR, 'src')
const PLUGINS_DIR = resolve(ROOT_DIR, 'plugins')
const TOOLS_DIR = resolve(ROOT_DIR, 'tools')
const REALM_SERVER_DIR = resolve(ROOT_DIR, 'realm-server')
const ALLOWED_REALM_SERVER_PACKAGES = new Set<string>(['ws'])

const CANONICAL_MODULES = ['baker', 'client', 'common', 'netproto', 'server', 'server-host'] as const
const LEGACY_HTML_FILES = ['acts.html', 'acts-zh.html', 'acts-en.html', 'bnet.html', 'stats.html'] as const
const ALLOWED_SERVER_TOP_ENTRIES = [
  'README.md',
  'common',
  'game',
  'index.ts',
  'mem',
  'net',
  'prng.ts',
  'tables',
  'va-trace-113c.ts',
] as const
const RETIRED_SERVER_SUBPATHS = [
  'ai',
  'combat',
  'engine',
  'engine.ts',
  'items',
  'loopback-adapter.ts',
  'net/aoi.ts',
  'net/party.ts',
  'net/session.ts',
  'net/trade-manager-113c.ts',
  'room-host.ts',
  'route2',
  'save',
  'scene',
  'skills',
  'world',
] as const

const ALLOWED_MODULE_TARGETS: Record<string, ReadonlySet<string>> = {
  common: new Set(['common']),
  netproto: new Set(['netproto']),
  server: new Set(['server']),
  'server-host': new Set(['common', 'netproto', 'server', 'server-host']),
  client: new Set(['common', 'netproto', 'client']),
  baker: new Set(['common', 'baker']),
}

function collectTsFiles(dir: string): string[] {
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
      results.push(...collectTsFiles(full))
    } else if (name.endsWith('.ts')) {
      results.push(full)
    }
  }
  return results
}

function collectAllFiles(dir: string): string[] {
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
      results.push(...collectAllFiles(full))
    } else {
      results.push(full)
    }
  }
  return results
}

function listPluginIds(): string[] {
  if (!existsSync(PLUGINS_DIR)) return []
  return readdirSync(PLUGINS_DIR)
    .filter((name) => statSync(resolve(PLUGINS_DIR, name)).isDirectory())
    .sort()
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '')
}

function stripCommentsAndStrings(source: string): string {
  return stripComments(source).replace(
    /"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'/g,
    '""',
  )
}

function extractImportSpecifiers(source: string): string[] {
  const stripped = stripComments(source)
  const specs: string[] = []
  const fromRe = /(?:import|export)\s+(?:type\s+)?(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g
  const dynRe = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  let m: RegExpExecArray | null
  while ((m = fromRe.exec(stripped)) !== null) {
    if (m[1]) specs.push(m[1])
  }
  while ((m = dynRe.exec(stripped)) !== null) {
    if (m[1]) specs.push(m[1])
  }
  return specs
}

function checkNoDynamicImportBypasses(files: readonly string[]): string[] {
  const dynamicViolations: string[] = []
  for (const file of files) {
    const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
    const text = readFileSync(file, 'utf8')
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword
      ) {
        const arg = node.arguments[0]
        if (!arg || !ts.isStringLiteral(arg)) {
          dynamicViolations.push(`${relFile}: non-literal dynamic import(${arg?.getText(sf) ?? ''})`)
        }
      }
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'Function'
      ) {
        const callText = node.getText(sf)
        if (callText.includes('import(')) {
          dynamicViolations.push(`${relFile}: new Function dynamic import bypass (${callText})`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return dynamicViolations
}

describe('Architectural Boundaries & 5-Module + Plugin + Realm-Server Isolation (Rules 1–13 — Zero Whitelist Exceptions)', () => {
  it('Rule 1: src/ contains ONLY the 6 canonical module directories (baker, client, common, netproto, server, server-host)', () => {
    const entries = readdirSync(SRC_DIR).sort()
    expect(entries).toEqual([...CANONICAL_MODULES].sort())
    for (const entry of entries) {
      expect(statSync(resolve(SRC_DIR, entry)).isDirectory()).toBe(true)
    }
  })

  it('Rule 2: enforces strict acyclic module dependency DAG across common, netproto, server (hermetically sealed 1.13c kernel), server-host, client, and baker (0 exceptions)', () => {
    const violations: string[] = []
    for (const modName of CANONICAL_MODULES) {
      const files = collectTsFiles(resolve(SRC_DIR, modName))
      expect(files.length).toBeGreaterThan(0)
      for (const file of files) {
        const relFile = relative(ROOT_DIR, file)
        const specs = extractImportSpecifiers(readFileSync(file, 'utf8'))
        for (const spec of specs) {
          if (!spec.startsWith('.')) continue
          const targetAbs = resolve(dirname(file), spec)
          const targetRel = relative(ROOT_DIR, targetAbs).replace(/\\/g, '/')
          if (targetRel.startsWith('src/')) {
            const targetMod = targetRel.split('/')[1] ?? ''
            if (!ALLOWED_MODULE_TARGETS[modName]?.has(targetMod)) {
              violations.push(`${relFile} (${modName}) -> ${targetRel} (${targetMod})`)
            }
          } else {
            violations.push(`${relFile} (${modName}) imports outside src/: ${targetRel}`)
          }
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('Rule 3: common, netproto, server, server-host, and client never import node:* builtins or Node globals (0 exceptions)', () => {
    const browserAndSimModules = ['common', 'netproto', 'server', 'server-host', 'client'] as const
    const violations: string[] = []
    for (const modName of browserAndSimModules) {
      for (const file of collectTsFiles(resolve(SRC_DIR, modName))) {
        const relFile = relative(ROOT_DIR, file)
        const source = readFileSync(file, 'utf8')
        for (const spec of extractImportSpecifiers(source)) {
          if (spec.startsWith('node:') || spec === 'fs' || spec === 'path' || spec === 'child_process') {
            violations.push(`${relFile}: forbidden Node import '${spec}'`)
          }
        }
        const stripped = stripComments(source)
        if (/\bnode:(?:fs|path|url|crypto|zlib|child_process|net|os|http|https|sqlite)\b/.test(stripped)) {
          violations.push(`${relFile}: contains node:* string literal`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('Rule 4: common, netproto, server, and server-host are strictly deterministic (zero Math.random, Date.now, performance.now) and zero DOM globals (0 exceptions)', () => {
    const pureModules = ['common', 'netproto', 'server', 'server-host'] as const
    const violations: string[] = []
    for (const modName of pureModules) {
      for (const file of collectTsFiles(resolve(SRC_DIR, modName))) {
        const relFile = relative(ROOT_DIR, file)
        const stripped = stripCommentsAndStrings(readFileSync(file, 'utf8'))
        if (/\bMath\.random\s*\(/.test(stripped)) {
          violations.push(`${relFile}: forbidden Math.random()`)
        }
        if (modName !== 'netproto' && /\b(?:Date\.now|performance\.now)\s*\(/.test(stripped)) {
          violations.push(`${relFile}: forbidden wall-clock call Date.now()/performance.now()`)
        }
        if (
          /\b(?:window|document|localStorage|HTMLCanvasElement|WebGL2RenderingContext|WebGLRenderingContext|AudioContext)\b/.test(stripped)
        ) {
          violations.push(`${relFile}: forbidden DOM global reference`)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('Rule 5: baker never references DOM globals and never imports client, server, or netproto (0 exceptions)', () => {
    const violations: string[] = []
    for (const file of collectTsFiles(resolve(SRC_DIR, 'baker'))) {
      const relFile = relative(ROOT_DIR, file)
      const stripped = stripCommentsAndStrings(readFileSync(file, 'utf8'))
      if (/\b(?:window|document|localStorage|HTMLCanvasElement|WebGL2RenderingContext|AudioContext)\b/.test(stripped)) {
        violations.push(`${relFile}: forbidden DOM global in baker`)
      }
    }
    expect(violations).toEqual([])
  })

  it('Rule 6: every import from src/{common,server,server-host,client,baker}/** and tools/** into src/netproto/ resolves specifically to src/netproto/index.ts', () => {
    const netprotoDir = resolve(SRC_DIR, 'netproto')
    const netprotoIndex = resolve(netprotoDir, 'index.ts')
    const violations: string[] = []
    const filesToCheck = [
      ...(['common', 'server', 'server-host', 'client', 'baker'] as const).flatMap((m) =>
        collectTsFiles(resolve(SRC_DIR, m)),
      ),
      ...collectTsFiles(TOOLS_DIR),
    ]
    for (const file of filesToCheck) {
      const relFile = relative(ROOT_DIR, file)
      for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
        if (!spec.startsWith('.')) continue
        const target = resolve(dirname(file), spec)
        if (target === netprotoDir || target.startsWith(netprotoDir + '/')) {
          const resolvedTarget = target.endsWith('.ts') ? target : `${target}.ts`
          if (resolvedTarget !== netprotoIndex && target !== netprotoDir) {
            violations.push(`${relFile}: imports netproto internal '${spec}' (must import src/netproto/index.ts)`)
          }
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('Rule 7: root HTML entry files are solely index.html (Sanctuary homepage) and play.html (game client composing /src/client/main.ts + /plugins/index.ts), and all 5 legacy prototype HTML files remain deleted', () => {
    const rootHtmlFiles = readdirSync(ROOT_DIR)
      .filter((f) => f.endsWith('.html'))
      .sort()
    expect(rootHtmlFiles).toEqual(['index.html', 'play.html'])
    expect(existsSync(resolve(ROOT_DIR, 'public/home.html'))).toBe(false)

    // 1. index.html is the lightweight Sanctuary Web Portal homepage (no WebGL game engine imports)
    const indexHtml = readFileSync(resolve(ROOT_DIR, 'index.html'), 'utf8')
    expect(indexHtml).toContain('D2Exocet')
    expect(indexHtml).toContain('D2Formal436')
    expect(indexHtml).toContain('href="/play.html"')
    expect(indexHtml).toContain('href="/musicbox.html"')
    expect(indexHtml).not.toContain('/src/client/main.ts')
    expect(indexHtml).not.toContain('/plugins/index.ts')

    // 2. play.html is the game client entry composing /src/server-host/loopback-adapter.ts, /src/client/main.ts, and /plugins/index.ts
    expect(existsSync(resolve(ROOT_DIR, 'play.html'))).toBe(true)
    const playHtml = readFileSync(resolve(ROOT_DIR, 'play.html'), 'utf8')
    expect(playHtml).toContain('/src/server-host/loopback-adapter.ts')
    expect(playHtml).not.toContain('/src/server/')
    expect(playHtml).not.toContain('/src/d2kern-113c/')
    expect(playHtml).toContain('/src/client/main.ts')
    expect(playHtml).toContain('/plugins/index.ts')
    expect(playHtml).toContain('D2Exocet')
    expect(playHtml).toContain('D2Formal436')

    const moduleScriptBlocks = [...playHtml.matchAll(/<script\b[^>]*type=["']module["'][^>]*>([\s\S]*?)<\/script>/gi)]
      .map((m) => m[1] ?? '')
    const inlineImports = moduleScriptBlocks.flatMap((block) => extractImportSpecifiers(block))
    expect(inlineImports).toEqual(['/src/client/main.ts', '/plugins/index.ts'])

    const viteCfg = readFileSync(resolve(ROOT_DIR, 'vite.config.ts'), 'utf8')
    expect(viteCfg).toContain('index.html')
    expect(viteCfg).toContain('play.html')

    for (const legacyHtml of LEGACY_HTML_FILES) {
      expect(existsSync(resolve(ROOT_DIR, legacyHtml))).toBe(false)
      expect(viteCfg).not.toContain(legacyHtml)
    }
  })

  it('Rule 8: src/** contains zero .test.ts/.spec.ts files, zero non-literal dynamic import(...) calls, and zero new Function("...import(...") bypasses', () => {
    const allSrcFiles = collectTsFiles(SRC_DIR)
    const testFilesInSrc = allSrcFiles
      .map((f) => relative(ROOT_DIR, f))
      .filter((f) => f.endsWith('.test.ts') || f.endsWith('.spec.ts') || f.includes('__tests__'))
    expect(testFilesInSrc).toEqual([])

    expect(checkNoDynamicImportBypasses(allSrcFiles)).toEqual([])
  })

  it('Rule 9: plugins/ isolation & core agnosticism (strict import whitelist, zero node:*/tests/dynamic-import in plugins/**, zero plugins/ or kill-stats references in src/**)', () => {
    const pluginIds = listPluginIds()
    expect(pluginIds.length).toBeGreaterThan(0)
    expect(pluginIds).toContain('kill-stats')

    const pluginsIndexFile = resolve(PLUGINS_DIR, 'index.ts')
    expect(existsSync(pluginsIndexFile)).toBe(true)

    const importViolations: string[] = []

    // 1. plugins/index.ts may only import ./<id>/index.ts and src/client/plugin-host/api.ts
    const allowedIndexTargets = new Set<string>([
      'src/client/plugin-host/api.ts',
      ...pluginIds.map((id) => `plugins/${id}/index.ts`),
    ])
    for (const spec of extractImportSpecifiers(readFileSync(pluginsIndexFile, 'utf8'))) {
      if (!spec.startsWith('.')) {
        importViolations.push(`plugins/index.ts: non-relative import '${spec}'`)
        continue
      }
      const targetAbs = resolve(PLUGINS_DIR, spec)
      const targetRel = relative(ROOT_DIR, targetAbs).replace(/\\/g, '/')
      const resolvedRel = targetRel.endsWith('.ts') ? targetRel : `${targetRel}.ts`
      if (!allowedIndexTargets.has(resolvedRel)) {
        importViolations.push(
          `plugins/index.ts: forbidden import '${spec}' -> '${resolvedRel}' (allowed: ./<id>/index.ts or src/client/plugin-host/api.ts)`,
        )
      }
    }

    // 2. plugins/<id>/** may only import within plugins/<id>/**, src/common/**, src/netproto/index.ts, and src/client/plugin-host/api.ts
    for (const pluginId of pluginIds) {
      const pluginDir = resolve(PLUGINS_DIR, pluginId)
      const pluginTsFiles = collectTsFiles(pluginDir)
      expect(pluginTsFiles.length, `plugins/${pluginId} must contain .ts files`).toBeGreaterThan(0)

      for (const file of pluginTsFiles) {
        const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
        for (const spec of extractImportSpecifiers(readFileSync(file, 'utf8'))) {
          if (!spec.startsWith('.')) {
            importViolations.push(`${relFile}: non-relative or package import '${spec}'`)
            continue
          }
          const targetAbs = resolve(dirname(file), spec)
          const targetRel = relative(ROOT_DIR, targetAbs).replace(/\\/g, '/')
          const resolvedRel = targetRel.endsWith('.ts') ? targetRel : `${targetRel}.ts`

          const isSamePlugin = resolvedRel.startsWith(`plugins/${pluginId}/`)
          const isCommon = resolvedRel.startsWith('src/common/')
          const isNetprotoIndex = resolvedRel === 'src/netproto/index.ts'
          const isPluginHostApi = resolvedRel === 'src/client/plugin-host/api.ts'

          if (!isSamePlugin && !isCommon && !isNetprotoIndex && !isPluginHostApi) {
            importViolations.push(`${relFile}: forbidden import '${spec}' -> '${resolvedRel}'`)
          }
        }
      }
    }
    expect(importViolations).toEqual([])

    // 3. plugins/** contains zero node:* imports, zero .test.ts/.spec.ts files, and zero non-literal dynamic import(...) calls
    const allPluginFiles = collectAllFiles(PLUGINS_DIR)
    const testFilesInPlugins = allPluginFiles
      .map((f) => relative(ROOT_DIR, f).replace(/\\/g, '/'))
      .filter((f) => f.endsWith('.test.ts') || f.endsWith('.spec.ts') || f.includes('__tests__'))
    expect(testFilesInPlugins).toEqual([])

    const allPluginTsFiles = collectTsFiles(PLUGINS_DIR)
    const nodeViolations: string[] = []
    for (const file of allPluginTsFiles) {
      const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
      const source = readFileSync(file, 'utf8')
      for (const spec of extractImportSpecifiers(source)) {
        if (
          spec.startsWith('node:') ||
          spec === 'fs' ||
          spec === 'path' ||
          spec === 'child_process' ||
          spec === 'url' ||
          spec === 'crypto'
        ) {
          nodeViolations.push(`${relFile}: forbidden Node import '${spec}'`)
        }
      }
      const stripped = stripComments(source)
      if (/\bnode:(?:fs|path|url|crypto|zlib|child_process|net|os|http|https)\b/.test(stripped)) {
        nodeViolations.push(`${relFile}: contains node:* string literal`)
      }
      if (stripped.includes('d2web.settings.v1')) {
        nodeViolations.push(
          `${relFile}: forbidden direct access to 'd2web.settings.v1' (use ctx.lang or bootPluginPage instead)`,
        )
      }
    }
    expect(nodeViolations).toEqual([])
    expect(checkNoDynamicImportBypasses(allPluginTsFiles)).toEqual([])

    // 4. src/** contains zero imports or string literal references to plugins/ or 'kill-stats' (or any specific plugin ID)
    const pluginIdSet = new Set(pluginIds)
    const coreAgnosticismViolations: string[] = []
    for (const file of collectTsFiles(SRC_DIR)) {
      const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
      const text = readFileSync(file, 'utf8')
      for (const spec of extractImportSpecifiers(text)) {
        if (spec.includes('plugins') || spec.includes('kill-stats')) {
          coreAgnosticismViolations.push(`${relFile}: forbidden import specifier '${spec}'`)
        }
      }
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      const checkLiteral = (val: string) => {
        if (val.includes('plugins/') || val.includes('kill-stats') || pluginIdSet.has(val)) {
          coreAgnosticismViolations.push(
            `${relFile}: forbidden plugin reference in string literal ${JSON.stringify(val)}`,
          )
        }
      }
      const visit = (node: ts.Node) => {
        if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
          checkLiteral(node.text)
        } else if (ts.isTemplateExpression(node)) {
          checkLiteral(node.head.text)
          for (const span of node.templateSpans) {
            checkLiteral(span.literal.text)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
    }
    expect(coreAgnosticismViolations).toEqual([])
  })

  it('Rule 10: every plugins/<id>/index.html declares local D2Exocet & D2Formal436 @font-face rules, contains zero http(s):// URLs, references only /plugins/<id>/... module scripts, and is auto-included in vite.config.ts build inputs', () => {
    const pluginIds = listPluginIds()
    const rawInput = (viteConfig.build?.rollupOptions?.input ?? {}) as Record<string, string>
    expect(rawInput.index).toBe(resolve(ROOT_DIR, 'index.html'))
    expect(rawInput.play).toBe(resolve(ROOT_DIR, 'play.html'))
    expect('stats' in rawInput).toBe(false)

    const discoveredHtmlPages: string[] = []
    for (const pluginId of pluginIds) {
      const htmlPath = resolve(PLUGINS_DIR, pluginId, 'index.html')
      if (!existsSync(htmlPath)) continue
      discoveredHtmlPages.push(pluginId)

      const relHtml = relative(ROOT_DIR, htmlPath).replace(/\\/g, '/')
      const html = readFileSync(htmlPath, 'utf8')

      // Local D2Exocet & D2Formal436 @font-face declarations
      expect(html, `${relHtml} must declare D2Exocet @font-face`).toMatch(
        /font-family:\s*['"]D2Exocet['"]/,
      )
      expect(html, `${relHtml} must reference /ui/fonts/D2Exocet.ttf`).toMatch(
        /url\(['"]\/ui\/fonts\/D2Exocet\.ttf['"]\)/,
      )
      expect(html, `${relHtml} must declare D2Formal436 @font-face`).toMatch(
        /font-family:\s*['"]D2Formal436['"]/,
      )
      expect(html, `${relHtml} must reference /ui/fonts/D2Formal436\.ttf`).toMatch(
        /url\(['"]\/ui\/fonts\/D2Formal436\.ttf['"]\)/,
      )

      // Zero external http:// or https:// URLs
      expect(html, `${relHtml} must not contain http://`).not.toContain('http://')
      expect(html, `${relHtml} must not contain https://`).not.toContain('https://')

      // References only /plugins/<id>/... module scripts
      const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
      expect(scriptTags.length, `${relHtml} must contain at least one <script> tag`).toBeGreaterThan(0)
      for (const [, attrs = '', body = ''] of scriptTags) {
        expect(attrs, `${relHtml} script must be type="module"`).toMatch(/\btype=["']module["']/)
        const srcMatch = /\bsrc=["']([^"']+)["']/.exec(attrs)
        expect(srcMatch, `${relHtml} module script must have a src attribute`).not.toBeNull()
        const srcAttr = srcMatch![1]!
        expect(
          srcAttr.startsWith(`/plugins/${pluginId}/`),
          `${relHtml} script src '${srcAttr}' must start with '/plugins/${pluginId}/'`,
        ).toBe(true)
        expect(
          existsSync(resolve(ROOT_DIR, srcAttr.slice(1))),
          `${relHtml} script target '${srcAttr}' must exist on disk`,
        ).toBe(true)
        expect(body.trim(), `${relHtml} external module script must have empty body`).toBe('')
      }

      // Automatically included in vite.config.ts rollupOptions.input as plugin-<id>
      expect(rawInput[`plugin-${pluginId}`]).toBe(htmlPath)
    }

    expect(discoveredHtmlPages.length).toBeGreaterThan(0)
    expect(discoveredHtmlPages).toContain('kill-stats')
  })

  it('Rule 11: src/d2kern-113c and all retired legacy src/server/ subpaths remain permanently deleted, and src/server/ top-level entries match the pure 1.13c kernel whitelist', () => {
    const oldKernDir = resolve(SRC_DIR, 'd2kern-113c')
    expect(existsSync(oldKernDir), 'old src/d2kern-113c/ must remain deleted').toBe(false)
    expect(existsSync(`${oldKernDir}.bak`)).toBe(false)
    expect(existsSync(`${oldKernDir}.old`)).toBe(false)

    const serverDir = resolve(SRC_DIR, 'server')
    expect(existsSync(serverDir), 'pure kernel src/server/ must exist').toBe(true)
    expect(existsSync(`${serverDir}.bak`)).toBe(false)
    expect(existsSync(`${serverDir}.old`)).toBe(false)
    expect(readdirSync(serverDir).sort()).toEqual([...ALLOWED_SERVER_TOP_ENTRIES])

    for (const subpath of RETIRED_SERVER_SUBPATHS) {
      const targetPath = resolve(serverDir, subpath)
      expect(existsSync(targetPath), `retired legacy src/server/${subpath} must remain deleted`).toBe(false)
      expect(existsSync(`${targetPath}.bak`)).toBe(false)
      expect(existsSync(`${targetPath}.old`)).toBe(false)
    }
  })

  it('Rule 12: src/server/** (pure 1.13c kernel) has zero .sort()/.toSorted() calls and zero d2kern-113c/, server-host/, or retired legacy src/server/* path strings or imports (raw text incl. comments, 0 exceptions)', () => {
    // Detector self-check (negative + positive controls): the rule must fire on known-bad snippets and
    // must not fire on benign pure-kernel identifiers/headers, so a broken regex cannot turn this rule into a no-op.
    expect(findKernPurityViolations113c('x.ts', 'a.sort((p, q) => p - q)').length).toBe(1)
    expect(findKernPurityViolations113c('x.ts', 'const b = a.toSorted()').length).toBe(1)
    expect(findKernPurityViolations113c('x.ts', 'xs . sort ()').length).toBe(1)
    expect(findKernPurityViolations113c('x.ts', 'const o = arr["sort"]').length).toBe(1)
    expect(findKernPurityViolations113c('x.ts', "import { y } from '../../d2kern-113c/game/y.ts'").length).toBeGreaterThan(0)
    expect(findKernPurityViolations113c('x.ts', '// see src/d2kern-113c/game/x.ts').length).toBeGreaterThan(0)
    expect(findKernPurityViolations113c('x.ts', "import { h } from '../../server-host/loopback-adapter.ts'").length).toBeGreaterThan(0)
    expect(findKernPurityViolations113c('x.ts', '// see src/server-host/d2gs-kernel-bridge-113c.ts').length).toBeGreaterThan(0)
    expect(findKernPurityViolations113c('x.ts', "const m = await import('../../server/engine/x.ts')").length).toBeGreaterThan(0)
    expect(findKernPurityViolations113c('x.ts', '// see src/server/engine for the old path').length).toBe(1)
    expect(findKernPurityViolations113c('x.ts', '// see src/server/skills/foo.ts or src/server/items/bar.ts').length).toBe(1)
    expect(findKernPurityViolations113c('x.ts', '// @file src/server/game/c2s-dispatch-113c.ts').length).toBe(0)
    expect(findKernPurityViolations113c('x.ts', 'const sorted = 1; resort(); x.sortKey; serverMode = 1').length).toBe(0)
    expect(findKernPurityViolations113c('x.ts', '// server-mode wire framing, bucket is sorted descending').length).toBe(0)

    const kernFiles = collectTsFiles(resolve(SRC_DIR, 'server'))
    expect(kernFiles.length).toBeGreaterThan(150)
    const violations = kernFiles.flatMap((f) =>
      findKernPurityViolations113c(relative(ROOT_DIR, f).replace(/\\/g, '/'), readFileSync(f, 'utf8')),
    )
    expect(violations).toEqual([])
  })

  it('Rule 13: realm-server/** (AST-audited) may ONLY import node:*, approved external packages (ws), src/server-host/index.ts, src/netproto/index.ts, or relative .ts paths within realm-server/**; strictly erasable TS; src/** and plugins/** never import realm-server/**; zero tests or dynamic import bypasses', () => {
    expect(existsSync(REALM_SERVER_DIR), 'realm-server/ directory must exist').toBe(true)
    const realmSourceExts = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs'] as const
    const allRealmFiles = collectAllFiles(REALM_SERVER_DIR)
    const realmCodeFiles = allRealmFiles.filter((f) => realmSourceExts.some((ext) => f.endsWith(ext)))
    expect(realmCodeFiles.length).toBeGreaterThan(0)

    const paramPropKinds = new Set<ts.SyntaxKind>([
      ts.SyntaxKind.PublicKeyword,
      ts.SyntaxKind.PrivateKeyword,
      ts.SyntaxKind.ProtectedKeyword,
      ts.SyntaxKind.ReadonlyKeyword,
    ])

    const inspectAstImports = (
      file: string,
      checkErasable: boolean,
    ): { readonly specifiers: string[]; readonly extraViolations: string[] } => {
      const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
      const text = readFileSync(file, 'utf8')
      const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
      const specifiers: string[] = []
      const extraViolations: string[] = []
      const visit = (node: ts.Node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
          specifiers.push(node.moduleSpecifier.text)
        } else if (
          ts.isExportDeclaration(node) &&
          node.moduleSpecifier !== undefined &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifiers.push(node.moduleSpecifier.text)
        } else if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword
        ) {
          // Handles both 1-arg `import(spec)` and 2-arg `import(spec, { with: ... })`
          const firstArg = node.arguments[0]
          if (firstArg !== undefined && ts.isStringLiteral(firstArg)) {
            specifiers.push(firstArg.text)
          } else {
            extraViolations.push(
              `${relFile}: non-literal dynamic import(${firstArg?.getText(sf) ?? ''})`,
            )
          }
        } else if (
          ts.isImportTypeNode(node) &&
          ts.isLiteralTypeNode(node.argument) &&
          ts.isStringLiteral(node.argument.literal)
        ) {
          specifiers.push(node.argument.literal.text)
        } else if (ts.isImportEqualsDeclaration(node)) {
          if (
            ts.isExternalModuleReference(node.moduleReference) &&
            ts.isStringLiteral(node.moduleReference.expression)
          ) {
            specifiers.push(node.moduleReference.expression.text)
          }
          if (checkErasable) {
            extraViolations.push(`${relFile}: non-erasable import= declaration`)
          }
        }
        if (checkErasable) {
          if (ts.isEnumDeclaration(node)) {
            extraViolations.push(`${relFile}: non-erasable enum '${node.name.text}'`)
          } else if (ts.isModuleDeclaration(node)) {
            extraViolations.push(`${relFile}: non-erasable namespace/module '${node.name.getText(sf)}'`)
          } else if (ts.isExportAssignment(node) && node.isExportEquals) {
            extraViolations.push(`${relFile}: non-erasable export= assignment`)
          } else if (
            ts.isParameter(node) &&
            node.modifiers !== undefined &&
            node.modifiers.some((mod) => paramPropKinds.has(mod.kind))
          ) {
            extraViolations.push(
              `${relFile}: non-erasable constructor parameter property '${node.name.getText(sf)}'`,
            )
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
      return { specifiers, extraViolations }
    }

    const violations: string[] = []
    for (const file of realmCodeFiles) {
      const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
      const { specifiers, extraViolations } = inspectAstImports(file, true)
      violations.push(...extraViolations)
      for (const spec of specifiers) {
        if (spec.startsWith('node:') || ALLOWED_REALM_SERVER_PACKAGES.has(spec)) {
          continue
        }
        if (!spec.startsWith('.')) {
          violations.push(`${relFile}: unapproved external import '${spec}'`)
          continue
        }
        if (!spec.endsWith('.ts')) {
          violations.push(`${relFile}: relative import '${spec}' must include explicit '.ts' extension`)
          continue
        }
        const targetAbs = resolve(dirname(file), spec)
        const targetRel = relative(ROOT_DIR, targetAbs).replace(/\\/g, '/')
        const isWithinRealmServer = targetRel.startsWith('realm-server/')
        const isServerHostBarrel = targetRel === 'src/server-host/index.ts'
        const isNetprotoBarrel = targetRel === 'src/netproto/index.ts'
        if (!isWithinRealmServer && !isServerHostBarrel && !isNetprotoBarrel) {
          violations.push(
            `${relFile}: forbidden import '${spec}' -> '${targetRel}' (allowed: realm-server/**/*.ts, src/server-host/index.ts, src/netproto/index.ts, node:*, ws)`,
          )
        }
      }
    }

    // Strict one-way dependency: src/** and plugins/** must NEVER import realm-server/** (AST scan).
    for (const file of [...collectTsFiles(SRC_DIR), ...collectTsFiles(PLUGINS_DIR)]) {
      const relFile = relative(ROOT_DIR, file).replace(/\\/g, '/')
      const { specifiers } = inspectAstImports(file, false)
      for (const spec of specifiers) {
        if (spec.includes('realm-server')) {
          violations.push(`${relFile}: forbidden import specifier referencing realm-server '${spec}'`)
          continue
        }
        if (!spec.startsWith('.')) continue
        const targetRel = relative(ROOT_DIR, resolve(dirname(file), spec)).replace(/\\/g, '/')
        if (targetRel === 'realm-server' || targetRel.startsWith('realm-server/')) {
          violations.push(`${relFile}: forbidden import into realm-server ('${spec}' -> '${targetRel}')`)
        }
      }
    }

    expect(violations).toEqual([])

    const testFilesInRealm = allRealmFiles
      .map((f) => relative(ROOT_DIR, f).replace(/\\/g, '/'))
      .filter((f) => f.endsWith('.test.ts') || f.endsWith('.spec.ts') || f.includes('__tests__'))
    expect(testFilesInRealm).toEqual([])
    expect(checkNoDynamicImportBypasses(realmCodeFiles)).toEqual([])
  })
})

const RETIRED_LEGACY_SERVER_PATH_RE =
  /(?:^|[^A-Za-z0-9_])(?:src\/)?server\/(?:engine|skills|ai|items|combat|world|save|route2|scene)(?:\/|\.ts\b|\b)|(?:^|[^A-Za-z0-9_])(?:src\/)?server\/(?:loopback-adapter\.ts|room-host\.ts|net\/(?:aoi|party|session|trade-manager-113c)\.ts)\b/

function findKernPurityViolations113c(relFile: string, source: string): string[] {
  const v: string[] = []
  if (/\.\s*(?:sort|toSorted)\s*\(/.test(source)) v.push(`${relFile}: forbidden .sort()/.toSorted()`)
  if (/\[\s*['"`](?:sort|toSorted)['"`]\s*\]/.test(source)) v.push(`${relFile}: forbidden ['sort'] access`)
  if (/(?:^|[^A-Za-z0-9_])(?:src\/d2kern-113c\b|d2kern-113c\/)/.test(source)) {
    v.push(`${relFile}: stale d2kern-113c path string`)
  }
  if (/(?:^|[^A-Za-z0-9_])(?:src\/server-host\b|server-host\/)/.test(source)) {
    v.push(`${relFile}: forbidden server-host path string`)
  }
  if (RETIRED_LEGACY_SERVER_PATH_RE.test(source)) {
    v.push(`${relFile}: retired legacy src/server/* path string`)
  }
  for (const spec of extractImportSpecifiers(source)) {
    if (/(^|\/)d2kern-113c(\/|$)/.test(spec)) v.push(`${relFile}: import '${spec}' into d2kern-113c`)
    if (/(^|\/)server-host(\/|$)/.test(spec)) v.push(`${relFile}: import '${spec}' into server-host`)
    if (RETIRED_LEGACY_SERVER_PATH_RE.test(spec)) v.push(`${relFile}: import '${spec}' into retired legacy server`)
  }
  return v
}

