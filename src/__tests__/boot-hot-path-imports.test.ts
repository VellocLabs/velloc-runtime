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

describe('worker body chunk (F-31, F-10, F-15, F-25)', () => {
  const WORKER_BODY = join(SRC, 'browser', 'worker', 'agentRuntimeBody.ts')
  const TERMINAL_SERVICE = join(SRC, 'terminal', 'TerminalService.ts')
  const MCP_POOL = join(SRC, 'mcp', 'pool.ts')
  const MCP_WORKER_SERVERS = join(SRC, 'mcp', 'workerServers.ts')
  const MCP_TRANSPORTS = join(SRC, 'mcp', 'primitiveTransports.ts')
  const CRON_LOADER = join(SRC, 'routines', 'cronLoader.ts')
  const MOD_VALIDATE_TOOL = join(SRC, 'toolkit', 'builtin', 'modValidate.ts')
  const MOD_TEST_TOOL = join(SRC, 'toolkit', 'builtin', 'modTest.ts')
  const SCREEN_MIRROR = join(SRC, 'terminal', 'screenMirror.ts')
  const MCP_CLIENT = join(SRC, 'mcp', 'client.ts')
  const CRON_EXPRESSION = join(SRC, 'routines', 'cronExpression.ts')
  const MOD_COMPILER = join(SRC, 'mods', 'modCompiler.ts')
  const MOD_VALIDATE = join(SRC, 'mods', 'modValidate.ts')
  const MOD_TEST_RUNNER = join(SRC, 'mods', 'testKit', 'modTestRunner.ts')
  const bodyClosure = staticClosure([WORKER_BODY])

  it.each([
    TERMINAL_SERVICE,
    MCP_POOL,
    MCP_WORKER_SERVERS,
    MCP_TRANSPORTS,
    CRON_LOADER,
    MOD_VALIDATE_TOOL,
    MOD_TEST_TOOL,
  ])('reaches %s statically', file => {
    // Without these edges the assertions below test nothing.
    expect(bodyClosure.has(file)).toBe(true)
  })

  it.each([
    SCREEN_MIRROR,
    MCP_CLIENT,
    CRON_EXPRESSION,
    MOD_COMPILER,
    MOD_VALIDATE,
    MOD_TEST_RUNNER,
  ])('keeps %s off the static graph', file => {
    expect(
      bodyClosure.has(file),
      `${rel(file)} is reachable from the worker body through STATIC imports, so it and `
      + 'the packages it imports load with every worker start. Reach it through import() '
      + 'at its first use. Chain: '
      + staticImportPath(WORKER_BODY, file).join(' -> '),
    ).toBe(false)
  })

  it.each([
    [TERMINAL_SERVICE, "import('./screenMirror')"],
    [MCP_POOL, "import('./client')"],
    [MCP_WORKER_SERVERS, "import('./client')"],
    [MCP_WORKER_SERVERS, "import('@modelcontextprotocol/sdk/types.js')"],
    [CRON_LOADER, "import('./cronExpression')"],
    [MOD_VALIDATE_TOOL, "import('../../mods/modValidate')"],
    [MOD_TEST_TOOL, "import('../../mods/testKit/modTestRunner')"],
  ])('%s loads its cold module with import()', (file, call) => {
    expect(stripComments(read(file)).replaceAll(`typeof ${call}`, '')).toContain(call)
  })

  // The source walk does not follow package specifiers, and one static import
  // of any file of a package loads that package's whole chunk.
  it.each(['typescript', '@modelcontextprotocol/sdk', 'cron-parser', 'luxon'])(
    'imports nothing from %s statically',
    name => {
      const edges = [...bodyClosure].flatMap(file =>
        staticImports(file)
          .filter(specifier => specifier === name || specifier.startsWith(`${name}/`))
          .map(specifier => `${rel(file)} -> ${specifier}`))
      expect(edges).toEqual([])
    },
  )

  it('reads the compiler version without importing the compiler (F-25)', () => {
    // The manifest is the one static read: the chunk rule keeps it with its
    // reader, so a session that loads this module does not load the compiler.
    expect(
      staticImports(MOD_COMPILER).filter(specifier => specifier === 'typescript' || specifier.startsWith('typescript/')),
    ).toEqual(['typescript/package.json'])
    expect(stripComments(read(MOD_COMPILER))).toContain("import('typescript')")
  })
})
