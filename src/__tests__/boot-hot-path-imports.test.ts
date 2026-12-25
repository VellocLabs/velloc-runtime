import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  read,
  rel,
  SRC,
  staticClosure,
  staticImportPath,
  staticImports,
  stripComments,
} from './_helpers/staticImportGraph'

/**
 * What the boot keeps off its static graph. The entry chunk (`glic/main.tsx`)
 * runs before the host handshake, so the host tool definitions load through
 * `import()` from `nexusBoot.ts`. The shell (`MultiSessionShell`) renders the
 * launchers and welcome pages from `templateCatalog.ts` and must not pull in
 * `templateRegistry`, whose bundled data carries every template body.
 */

const ENTRY = join(SRC, 'glic', 'main.tsx')
const NEXUS_BOOT = join(SRC, 'browser', 'boot', 'nexusBoot.ts')
const SHELL = join(SRC, 'browser', 'webview', 'MultiSessionShell.tsx')
const HOST_TOOLS = join(SRC, 'toolkit', 'builtin', 'host', 'index.ts')
const HOST_BROWSER_TOOLS = join(SRC, 'toolkit', 'builtin', 'host', 'browser.ts')
const TEMPLATE_REGISTRY = join(SRC, 'prompting', 'templateRegistry.ts')
const TEMPLATE_CATALOG = join(SRC, 'prompting', 'templateCatalog.ts')

describe('entry chunk', () => {
  const entryClosure = staticClosure([ENTRY])

  it('reaches nexusBoot statically', () => {
    // Without this edge the assertions below test nothing.
    expect(entryClosure.has(NEXUS_BOOT)).toBe(true)
  })

  it.each([HOST_TOOLS, HOST_BROWSER_TOOLS])('keeps %s off the static graph', file => {
    expect(
      entryClosure.has(file),
      `${rel(file)} is reachable from glic/main.tsx through STATIC imports, so the `
      + 'bundler puts the host tool definitions back into the entry chunk. Reach '
      + 'them through the import() in nexusBoot.ts instead. Chain: '
      + staticImportPath(ENTRY, file).join(' -> '),
    ).toBe(false)
  })

  it('loads the host tool definitions with import()', () => {
    expect(stripComments(read(NEXUS_BOOT))).toContain(
      "import('../../toolkit/builtin/host')",
    )
  })
})

describe('shell chunk', () => {
  const shellClosure = staticClosure([SHELL])

  it('renders launchers and welcome pages from the template catalog', () => {
    expect(shellClosure.has(TEMPLATE_CATALOG)).toBe(true)
  })

  it('keeps the template registry off the static graph', () => {
    expect(
      shellClosure.has(TEMPLATE_REGISTRY),
      `${rel(TEMPLATE_REGISTRY)} is reachable from MultiSessionShell through STATIC `
      + 'imports, so every bundled template body ships in the shell chunk. Read '
      + 'launchers and welcome pages from prompting/templateCatalog.ts instead. Chain: '
      + staticImportPath(SHELL, TEMPLATE_REGISTRY).join(' -> '),
    ).toBe(false)
  })

  it('reads the template catalog without the template registry data', () => {
    const source = stripComments(read(TEMPLATE_CATALOG))
    expect(source).toContain("from 'virtual:bundled-template-catalog'")
    expect(source).not.toContain('virtual:bundled-template-registry')
  })
})

describe('plugin UI contributions (F-25)', () => {
  const MOD_ICON = join(SRC, 'browser', 'webview', 'mods', 'ModIcon.tsx')
  const CONTRIBUTIONS_HOST = join(SRC, 'mods', 'ui', 'contributionsHost.ts')
  const PLUGIN_TEMPLATE_SESSION = join(SRC, 'mods', 'ui', 'pluginTemplateSession.ts')
  const entryClosure = staticClosure([ENTRY])
  const shellClosure = staticClosure([SHELL])

  it.each([MOD_ICON, CONTRIBUTIONS_HOST, PLUGIN_TEMPLATE_SESSION])('keeps %s off the entry and shell graphs', file => {
    for (const [from, closure] of [[ENTRY, entryClosure], [SHELL, shellClosure]] as const) {
      expect(
        closure.has(file),
        `${rel(file)} is reachable from ${rel(from)} through STATIC imports: the bundled launchers `
        + 'would wait on plugin code. Chain: ' + staticImportPath(from, file).join(' -> '),
      ).toBe(false)
    }
  })

  it('loads the plugin icon module with import() once a contribution arrives', () => {
    expect(stripComments(read(join(SRC, 'browser', 'webview', 'mods', 'modContributionsView.ts')))).toContain(
      "import('./ModIcon')",
    )
  })
})

describe('worker body chunk (F-31, F-10)', () => {
  const WORKER_BODY = join(SRC, 'browser', 'worker', 'agentRuntimeBody.ts')
  const TERMINAL_SERVICE = join(SRC, 'terminal', 'TerminalService.ts')
  const MCP_POOL = join(SRC, 'mcp', 'pool.ts')
  const MCP_WORKER_SERVERS = join(SRC, 'mcp', 'workerServers.ts')
  const SCREEN_MIRROR = join(SRC, 'terminal', 'screenMirror.ts')
  const MCP_CLIENT = join(SRC, 'mcp', 'client.ts')
  const bodyClosure = staticClosure([WORKER_BODY])

  it.each([TERMINAL_SERVICE, MCP_POOL, MCP_WORKER_SERVERS])('reaches %s statically', file => {
    // Without these edges the assertions below test nothing.
    expect(bodyClosure.has(file)).toBe(true)
  })

  it.each([SCREEN_MIRROR, MCP_CLIENT])('keeps %s off the static graph', file => {
    expect(
      bodyClosure.has(file),
      `${rel(file)} is reachable from the worker body through STATIC imports, so the `
      + 'xterm screen model or the MCP client (SDK and schema validator) loads with every '
      + 'worker start. Reach it through import() at its first use. Chain: '
      + staticImportPath(WORKER_BODY, file).join(' -> '),
    ).toBe(false)
  })

  it.each([
    [TERMINAL_SERVICE, "import('./screenMirror')"],
    [MCP_POOL, "import('./client')"],
    [MCP_WORKER_SERVERS, "import('./client')"],
  ])('%s loads its cold module with import()', (file, call) => {
    expect(stripComments(read(file)).replaceAll(`typeof ${call}`, '')).toContain(call)
  })

  it('reads the compiler version without importing the compiler (F-25)', () => {
    const MOD_COMPILER = join(SRC, 'mods', 'modCompiler.ts')
    // Without this edge the assertion below tests nothing.
    expect(bodyClosure.has(MOD_COMPILER)).toBe(true)
    const compilerImports = [...bodyClosure].flatMap(file =>
      staticImports(file)
        .filter(specifier => specifier === 'typescript' || specifier.startsWith('typescript/'))
        .map(specifier => `${rel(file)} -> ${specifier}`))
    // The manifest is the one static read: the chunk rule keeps it with its
    // reader. Any other edge loads the compiler with every worker start.
    expect(compilerImports).toEqual(['src/mods/modCompiler.ts -> typescript/package.json'])
    expect(stripComments(read(MOD_COMPILER))).toContain("import('typescript')")
  })
})
