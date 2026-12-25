import { describe, expect, it } from 'vitest'
import {
  HELPER_CHUNK_NAME,
  resolveHelperChunk,
  resolvePackageChunk,
  resolveThirdPartyChunk,
} from '../../vite/helperChunks'

describe('resolveHelperChunk', () => {
  it('pins the bundler helpers to one chunk', () => {
    expect(resolveHelperChunk('\0commonjsHelpers.js')).toBe(HELPER_CHUNK_NAME)
    expect(resolveHelperChunk('\0vite/preload-helper.js')).toBe(HELPER_CHUNK_NAME)
    expect(resolveHelperChunk('\0__vite-browser-external?commonjs-proxy')).toBe(HELPER_CHUNK_NAME)
    expect(resolveHelperChunk('\0__vite-browser-external:fs')).toBe(HELPER_CHUNK_NAME)
  })

  it('leaves app virtual modules and ordinary files alone', () => {
    expect(resolveHelperChunk('\0virtual:bundled-template-registry')).toBeUndefined()
    expect(resolveHelperChunk('\0vite/modulepreload-polyfill.js')).toBeUndefined()
    expect(resolveHelperChunk('/w/nexus_web/src/commonjsHelpers.js')).toBeUndefined()
  })
})

describe('resolvePackageChunk', () => {
  it('names a chunk after the package', () => {
    expect(resolvePackageChunk('/w/nexus_web/node_modules/clsx/dist/clsx.mjs')).toBe('vendor-pkg-clsx')
    expect(resolvePackageChunk('C:\\w\\nexus_web\\node_modules\\luxon\\build\\node\\luxon.js')).toBe('vendor-pkg-luxon')
  })

  it('joins a scoped name and uses the innermost node_modules', () => {
    expect(resolvePackageChunk('/w/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js'))
      .toBe('vendor-pkg-modelcontextprotocol~sdk')
    expect(resolvePackageChunk('/w/node_modules/radix-ui/node_modules/@radix-ui/react-avatar/dist/index.mjs'))
      .toBe('vendor-pkg-radix-ui~react-avatar')
  })

  it('gives every package its own name, apart from scoped spellings and the helper chunk', () => {
    expect(resolvePackageChunk('/w/node_modules/@a/b/index.js')).toBe('vendor-pkg-a~b')
    expect(resolvePackageChunk('/w/node_modules/a-b/index.js')).toBe('vendor-pkg-a-b')
    expect(resolvePackageChunk('/w/node_modules/helpers/index.js')).toBe('vendor-pkg-helpers')
    expect(resolvePackageChunk('/w/node_modules/helpers-pkg/index.js')).toBe('vendor-pkg-helpers-pkg')
    expect(resolvePackageChunk('/w/node_modules/helpers/index.js')).not.toBe(HELPER_CHUNK_NAME)
  })

  it('puts CommonJS wrappers with their package', () => {
    expect(resolvePackageChunk('\0/w/node_modules/cron-parser/lib/parser.js?commonjs-es-import'))
      .toBe('vendor-pkg-cron-parser')
    expect(resolvePackageChunk('/w/node_modules/luxon/build/node/luxon.js?commonjs-exports'))
      .toBe('vendor-pkg-luxon')
  })

  it('leaves app sources alone', () => {
    expect(resolvePackageChunk('/w/nexus_web/src/toolkit/run/toolPermissionGate.ts')).toBeUndefined()
  })

  describe('a package manifest', () => {
    const MANIFEST = '/w/node_modules/typescript/package.json'
    const graphOf = (importers: string[], dynamicImporters: string[] = []) => ({
      getModuleIds: () => [MANIFEST][Symbol.iterator](),
      getModuleInfo: (id: string) => (id === MANIFEST
        ? { isEntry: false, importers, dynamicImporters, importedIds: [], dynamicallyImportedIds: [] }
        : null),
    })

    it('stays with its reader when only app code reads it', () => {
      expect(resolvePackageChunk(MANIFEST, graphOf(['/w/nexus_web/src/mods/modCompiler.ts']))).toBeUndefined()
      expect(resolvePackageChunk(MANIFEST, graphOf(['C:\\w\\nexus_web\\src\\a.ts'], ['/w/nexus_web/src/b.ts'])))
        .toBeUndefined()
      expect(resolvePackageChunk(MANIFEST, graphOf([], ['/w/nexus_web/src/a.ts']))).toBeUndefined()
    })

    it('goes with the package when a third-party module reads it too', () => {
      const own = '/w/node_modules/typescript/lib/typescript.js'
      expect(resolvePackageChunk(MANIFEST, graphOf(['/w/nexus_web/src/a.ts', own]))).toBe('vendor-pkg-typescript')
      expect(resolvePackageChunk(MANIFEST, graphOf([`\0${own}?commonjs-es-import`]))).toBe('vendor-pkg-typescript')
      expect(resolvePackageChunk(MANIFEST, graphOf(['/w/nexus_web/src/a.ts', '/w/node_modules/other/index.js'])))
        .toBe('vendor-pkg-typescript')
      expect(resolvePackageChunk(MANIFEST, graphOf([`\0${MANIFEST}?commonjs-proxy`]))).toBe('vendor-pkg-typescript')
    })

    it('goes with the package without a graph, without importers, or when unknown to the graph', () => {
      expect(resolvePackageChunk(MANIFEST)).toBe('vendor-pkg-typescript')
      expect(resolvePackageChunk(MANIFEST, graphOf([]))).toBe('vendor-pkg-typescript')
      expect(resolvePackageChunk('/w/node_modules/luxon/package.json', graphOf(['/w/src/a.ts'])))
        .toBe('vendor-pkg-luxon')
    })

    it('is the file at the package root only', () => {
      const outside = graphOf(['/w/nexus_web/src/a.ts'])
      const nested = '/w/node_modules/typescript/lib/package.json'
      expect(resolvePackageChunk(nested, { ...outside, getModuleInfo: () => outside.getModuleInfo(MANIFEST) }))
        .toBe('vendor-pkg-typescript')
      const scoped = '/w/node_modules/@a/b/package.json'
      expect(resolvePackageChunk(scoped, { ...outside, getModuleInfo: () => outside.getModuleInfo(MANIFEST) }))
        .toBeUndefined()
      expect(resolvePackageChunk('/w/node_modules/@a/package.json', { ...outside, getModuleInfo: () => outside.getModuleInfo(MANIFEST) }))
        .toBe('vendor-pkg-a~package.json')
    })
  })
})

describe('resolveThirdPartyChunk', () => {
  const named = (id: string) => (id.includes('/node_modules/react/') ? 'vendor-react' : undefined)
  const studioOnly = (id: string) => id.includes('/node_modules/studio-lib/')
  const resolve = (id: string) => resolveThirdPartyChunk(id, named, studioOnly)

  it('prefers a named group over the package chunk', () => {
    expect(resolve('/w/node_modules/react/index.js')).toBe('vendor-react')
    expect(resolve('/w/node_modules/clsx/dist/clsx.mjs')).toBe('vendor-pkg-clsx')
  })

  it('leaves a studio-only package to Rollup', () => {
    expect(resolve('/w/node_modules/studio-lib/index.js')).toBeUndefined()
  })

  it('pins helpers even when only the studio reaches them', () => {
    expect(resolveThirdPartyChunk('\0commonjsHelpers.js', named, () => true)).toBe(HELPER_CHUNK_NAME)
  })

  it('leaves app sources alone', () => {
    expect(resolve('/w/nexus_web/src/main.tsx')).toBeUndefined()
  })

  it('hands the graph to the package rule', () => {
    const manifest = '/w/node_modules/clsx/package.json'
    const graph = {
      getModuleIds: () => [manifest][Symbol.iterator](),
      getModuleInfo: () => ({
        isEntry: false,
        importers: ['/w/nexus_web/src/main.tsx'],
        dynamicImporters: [],
        importedIds: [],
        dynamicallyImportedIds: [],
      }),
    }
    expect(resolveThirdPartyChunk(manifest, named, studioOnly, graph)).toBeUndefined()
    expect(resolveThirdPartyChunk(manifest, named, studioOnly)).toBe('vendor-pkg-clsx')
  })
})
