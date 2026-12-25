import { describe, expect, it } from 'vitest'
import {
  RUNTIME_BODY_CHUNK,
  RUNTIME_BODY_LAZY_CHUNKS,
  runtimeBodyChunkGuardPlugin,
  staticChainToLazyChunk,
  type BundleEntry,
} from '../../vite/runtimeBodyChunkGuard'

const chunk = (name: string, imports: string[] = []): [string, BundleEntry] =>
  [`assets/${name}-hash.js`, { type: 'chunk', name, fileName: `assets/${name}-hash.js`, imports }]
const file = (name: string) => `assets/${name}-hash.js`
const LAZY = ['vendor-pkg-typescript']

describe('staticChainToLazyChunk', () => {
  it('finds no chain when the body reaches the lazy chunk through import() only', () => {
    const bundle = Object.fromEntries([
      chunk('agentRuntime.sharedworker'),
      chunk('agentRuntimeBody', [file('vendor-pkg-zod')]),
      chunk('vendor-pkg-zod'),
      chunk('vendor-pkg-typescript'),
    ])
    expect(staticChainToLazyChunk(bundle, 'agentRuntimeBody', LAZY)).toBeNull()
  })

  it('names the chain of a direct static import', () => {
    const bundle = Object.fromEntries([
      chunk('agentRuntimeBody', [file('vendor-pkg-zod'), file('vendor-pkg-typescript')]),
      chunk('vendor-pkg-zod'),
      chunk('vendor-pkg-typescript'),
    ])
    expect(staticChainToLazyChunk(bundle, 'agentRuntimeBody', LAZY))
      .toEqual(['agentRuntimeBody', 'vendor-pkg-typescript'])
  })

  it('follows static imports through other chunks, and survives a cycle', () => {
    const bundle = Object.fromEntries([
      chunk('agentRuntimeBody', [file('shared')]),
      chunk('shared', [file('agentRuntimeBody'), file('vendor-pkg-typescript')]),
      chunk('vendor-pkg-typescript'),
    ])
    expect(staticChainToLazyChunk(bundle, 'agentRuntimeBody', LAZY))
      .toEqual(['agentRuntimeBody', 'shared', 'vendor-pkg-typescript'])
  })

  it('ignores assets, imports of files outside the bundle, and a bundle without the body', () => {
    const asset: [string, BundleEntry] = ['assets/vendor-pkg-typescript.css', {
      type: 'asset',
      name: 'vendor-pkg-typescript',
      fileName: 'assets/vendor-pkg-typescript.css',
    }]
    const withAsset = Object.fromEntries([
      chunk('agentRuntimeBody', ['assets/vendor-pkg-typescript.css', 'assets/elsewhere.js']),
      asset,
    ])
    expect(staticChainToLazyChunk(withAsset, 'agentRuntimeBody', LAZY)).toBeNull()
    const otherWorker = Object.fromEntries([
      chunk('markdownWorker', [file('vendor-pkg-typescript')]),
      chunk('vendor-pkg-typescript'),
    ])
    expect(staticChainToLazyChunk(otherWorker, 'agentRuntimeBody', LAZY)).toBeNull()
  })
})

describe('runtimeBodyChunkGuardPlugin', () => {
  const run = (bundle: Record<string, BundleEntry>): string | null => {
    const hook = runtimeBodyChunkGuardPlugin().generateBundle as {
      handler(this: { error(message: string): never }, options: unknown, bundle: unknown): void
    }
    try {
      hook.handler.call({ error(message: string) { throw new Error(message) } }, {}, bundle)
      return null
    } catch (error) {
      return (error as Error).message
    }
  }

  it('guards the compiler chunk on the runtime body', () => {
    expect(RUNTIME_BODY_CHUNK).toBe('agentRuntimeBody')
    expect(RUNTIME_BODY_LAZY_CHUNKS).toContain('vendor-pkg-typescript')
  })

  it('fails the build on a static chain and names it', () => {
    const message = run(Object.fromEntries([
      chunk('agentRuntimeBody', [file('vendor-pkg-typescript')]),
      chunk('vendor-pkg-typescript'),
    ]))
    expect(message).toContain('agentRuntimeBody -> vendor-pkg-typescript')
  })

  it('passes a build whose body loads it lazily', () => {
    expect(run(Object.fromEntries([chunk('agentRuntimeBody'), chunk('vendor-pkg-typescript')]))).toBeNull()
  })
})
