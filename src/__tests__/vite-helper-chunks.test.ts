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
    expect(resolvePackageChunk('/w/nexus_web/node_modules/clsx/dist/clsx.mjs')).toBe('vendor-clsx')
    expect(resolvePackageChunk('C:\\w\\nexus_web\\node_modules\\luxon\\build\\node\\luxon.js')).toBe('vendor-luxon')
  })

  it('joins a scoped name and uses the innermost node_modules', () => {
    expect(resolvePackageChunk('/w/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js'))
      .toBe('vendor-modelcontextprotocol~sdk')
    expect(resolvePackageChunk('/w/node_modules/radix-ui/node_modules/@radix-ui/react-avatar/dist/index.mjs'))
      .toBe('vendor-radix-ui~react-avatar')
  })

  it('keeps a scoped name apart from an unscoped one and a package off the helper chunk', () => {
    expect(resolvePackageChunk('/w/node_modules/@a/b/index.js')).toBe('vendor-a~b')
    expect(resolvePackageChunk('/w/node_modules/a-b/index.js')).toBe('vendor-a-b')
    expect(resolvePackageChunk('/w/node_modules/helpers/index.js')).toBe(`${HELPER_CHUNK_NAME}-pkg`)
  })

  it('puts CommonJS wrappers with their package', () => {
    expect(resolvePackageChunk('\0/w/node_modules/cron-parser/lib/parser.js?commonjs-es-import'))
      .toBe('vendor-cron-parser')
    expect(resolvePackageChunk('/w/node_modules/luxon/build/node/luxon.js?commonjs-exports'))
      .toBe('vendor-luxon')
  })

  it('leaves app sources alone', () => {
    expect(resolvePackageChunk('/w/nexus_web/src/toolkit/run/toolPermissionGate.ts')).toBeUndefined()
  })
})

describe('resolveThirdPartyChunk', () => {
  const named = (id: string) => (id.includes('/node_modules/react/') ? 'vendor-react' : undefined)
  const studioOnly = (id: string) => id.includes('/node_modules/studio-lib/')
  const resolve = (id: string) => resolveThirdPartyChunk(id, named, studioOnly)

  it('prefers a named group over the package chunk', () => {
    expect(resolve('/w/node_modules/react/index.js')).toBe('vendor-react')
    expect(resolve('/w/node_modules/clsx/dist/clsx.mjs')).toBe('vendor-clsx')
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
})
