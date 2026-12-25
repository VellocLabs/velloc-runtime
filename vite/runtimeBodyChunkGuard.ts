import type { Plugin } from 'vite'

/** The chunk that holds the runtime body, loaded at every runtime start. */
export const RUNTIME_BODY_CHUNK = 'agentRuntimeBody'

/**
 * Chunks the runtime body may reach through `import()` only (F-33): each is
 * large and needed by few sessions.
 */
export const RUNTIME_BODY_LAZY_CHUNKS: readonly string[] = [
  'vendor-pkg-typescript',
  'vendor-pkg-modelcontextprotocol~sdk',
  'vendor-pkg-ajv',
  'vendor-pkg-cron-parser',
  'vendor-pkg-luxon',
]

export type BundleEntry = {
  type: string
  name?: string
  fileName: string
  imports?: readonly string[]
}

/**
 * The static import chain from the chunk named `rootName` to the first chunk
 * named in `lazyNames`, as chunk names, root first; null when no such chain
 * exists or the bundle has no chunk named `rootName`. `imports` are the file
 * names a chunk imports statically.
 */
export function staticChainToLazyChunk(
  bundle: Record<string, BundleEntry>,
  rootName: string,
  lazyNames: readonly string[],
): string[] | null {
  const chunks = Object.values(bundle).filter(entry => entry.type === 'chunk')
  const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
  const root = chunks.find(chunk => chunk.name === rootName)
  if (!root) return null
  const parent = new Map<string, string | null>([[root.fileName, null]])
  const queue = [root.fileName]
  while (queue.length > 0) {
    const file = queue.shift() as string
    const chunk = byFile.get(file)
    if (!chunk) continue
    if (file !== root.fileName && lazyNames.includes(chunk.name ?? '')) {
      const chain: string[] = []
      for (let at: string | null = file; at; at = parent.get(at) ?? null) {
        chain.unshift(byFile.get(at)?.name ?? at)
      }
      return chain
    }
    for (const next of chunk.imports ?? []) {
      if (!parent.has(next)) {
        parent.set(next, file)
        queue.push(next)
      }
    }
  }
  return null
}

/**
 * For `worker.plugins`: fails the build of the runtime worker when its body
 * loads a lazy chunk with a static import.
 */
export function runtimeBodyChunkGuardPlugin(): Plugin {
  return {
    name: 'velloc-runtime-body-chunk-guard',
    apply: 'build',
    generateBundle: { order: 'post', handler(_options, bundle) {
      const chain = staticChainToLazyChunk(bundle, RUNTIME_BODY_CHUNK, RUNTIME_BODY_LAZY_CHUNKS)
      if (chain) {
        this.error(
          `The runtime body loads ${chain[chain.length - 1]} with every start: ${chain.join(' -> ')}. `
          + 'Reach it through import() at its first use.',
        )
      }
    } },
  }
}
