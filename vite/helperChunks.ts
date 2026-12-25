import { normalizeModuleId, type ModuleGraph } from './studioChunks'

/**
 * Keeps third-party and bundler-generated code out of app chunks. Left to
 * Rollup, a module shared by a library chunk and app code lands in whichever
 * app chunk first needs it; the library chunk then imports that app chunk and
 * takes a new content hash on every unrelated app edit (F-33).
 */

/** The chunk every bundler helper module goes to. */
export const HELPER_CHUNK_NAME = 'vendor-helpers'

const HELPER_MODULE_SUFFIXES = [
  'commonjsHelpers.js',
  'vite/preload-helper.js',
]

/**
 * `HELPER_CHUNK_NAME` for a bundler helper: the CommonJS interop helpers, the
 * preload helper, and the browser-external stand-ins for Node built-ins.
 */
export function resolveHelperChunk(id: string): string | undefined {
  const normalized = normalizeModuleId(id)
  if (!normalized.startsWith('\0')) return undefined
  if (HELPER_MODULE_SUFFIXES.some(suffix => normalized.endsWith(suffix))) {
    return HELPER_CHUNK_NAME
  }
  return normalized.startsWith('\0__vite-browser-external') ? HELPER_CHUNK_NAME : undefined
}

/**
 * `vendor-pkg-<package>` for a module under node_modules, else undefined. A
 * scoped name joins its two parts with `~`, which npm names cannot contain, so
 * `@a/b` and `a-b` keep separate chunks. The `pkg-` namespace keeps a package
 * named `helpers` out of `HELPER_CHUNK_NAME` and cannot be produced twice, so
 * the mapping from package to chunk name is injective. Query suffixes and the
 * `\0` marker of CommonJS wrapper modules are ignored, so a package and its
 * wrappers share one chunk.
 *
 * With `graph`, a package's manifest that only code outside the package reads
 * gets no chunk (`isManifestReadFromOutside`).
 */
export function resolvePackageChunk(id: string, graph?: ModuleGraph): string | undefined {
  const normalized = normalizeModuleId(id).replace(/^\0+/, '').split('?')[0] ?? ''
  const marker = '/node_modules/'
  const at = normalized.lastIndexOf(marker)
  if (at < 0) return undefined
  const parts = normalized.slice(at + marker.length).split('/')
  const scoped = parts[0]?.startsWith('@') === true
  const name = scoped ? `${parts[0]!.slice(1)}~${parts[1] ?? ''}` : parts[0]
  if (!name) return undefined
  const packageRoot = `${normalized.slice(0, at + marker.length)}${parts.slice(0, scoped ? 2 : 1).join('/')}/`
  if (graph && isManifestReadFromOutside(id, normalized, packageRoot, graph)) return undefined
  return `vendor-pkg-${name}`
}

/**
 * True for a package's own `package.json` whose every importer lies outside
 * the package. Such a manifest stays with the code that reads it: in the
 * package's chunk, a static read of one field (a version) would make the
 * reader load the whole package, however lazily it imports the package itself.
 */
function isManifestReadFromOutside(
  id: string,
  normalized: string,
  packageRoot: string,
  graph: ModuleGraph,
): boolean {
  if (normalized !== `${packageRoot}package.json`) return false
  const info = graph.getModuleInfo(id)
  if (!info) return false
  const importers = [...info.importers, ...info.dynamicImporters]
  return importers.length > 0
    && importers.every(importer => !normalizeModuleId(importer).replace(/^\0+/, '').startsWith(packageRoot))
}

/**
 * The page build's chunk rule: a bundler helper goes to `HELPER_CHUNK_NAME`;
 * a third-party module goes to its named group (`namedGroup`) or else to
 * `vendor-<package>`, unless only the studio reaches it (F-1), when Rollup
 * places it. `graph` is passed on to `resolvePackageChunk`.
 */
export function resolveThirdPartyChunk(
  id: string,
  namedGroup: (id: string) => string | undefined,
  reachedOnlyByStudio: (id: string) => boolean,
  graph?: ModuleGraph,
): string | undefined {
  const helper = resolveHelperChunk(id)
  if (helper) return helper
  const chunk = namedGroup(id) ?? resolvePackageChunk(id, graph)
  if (chunk && reachedOnlyByStudio(id)) return undefined
  return chunk
}
