import { describe, expect, it } from 'vitest'
import { HELPER_CHUNK_NAME, resolveHelperChunk, resolvePackageChunk } from '../../vite/helperChunks'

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
      .toBe('vendor-modelcontextprotocol-sdk')
    expect(resolvePackageChunk('/w/node_modules/radix-ui/node_modules/@radix-ui/react-avatar/dist/index.mjs'))
      .toBe('vendor-radix-ui-react-avatar')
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
