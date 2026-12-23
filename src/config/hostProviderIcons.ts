/**
 * The brand marks and names the HOST ships per provider (its catalog rows'
 * `iconSvg` and `label`), for readers that have no catalog of their own. Published, not fetched:
 * plain host-owned data, replaced wholesale and read synchronously. Empty =
 * "not known yet", never "no mark".
 */
import type { BrowserLlmCatalog } from '../browser/bridge/protocol/nexus_llm'

let marks = new Map<string, string>()
let names = new Map<string, string>()
const nameListeners = new Set<() => void>()

/** Adopt a host catalog's marks and names. A null or empty catalog is ignored (the broker was not ready). */
export function publishHostProviderIcons(catalog: BrowserLlmCatalog | null | undefined): void {
  if (!catalog || catalog.providers.length === 0) return
  const next = new Map<string, string>()
  const nextNames = new Map<string, string>()
  for (const provider of catalog.providers) {
    if (typeof provider.iconSvg === 'string' && provider.iconSvg !== '') next.set(provider.id, provider.iconSvg)
    if (provider.label) nextNames.set(provider.id, provider.label)
  }
  marks = next
  const renamed = nextNames.size !== names.size || [...nextNames].some(([id, name]) => names.get(id) !== name)
  names = nextNames
  if (renamed) for (const listener of nameListeners) listener()
}

/** The name the host's catalog row of `providerId` carries; undefined when none is known. */
export function hostProviderName(providerId: string): string | undefined {
  return names.get(providerId)
}

/** Called after a published catalog changed a name; returns the unsubscribe. */
export function onHostProviderNamesChanged(listener: () => void): () => void {
  nameListeners.add(listener)
  return () => nameListeners.delete(listener)
}

/** The SVG text the host's catalog row of `providerId` carries; undefined when none is known. */
export function hostProviderIconSvg(providerId: string): string | undefined {
  return marks.get(providerId)
}

/** Test seam: drop everything published so far. */
export function resetHostProviderIcons(): void {
  marks = new Map()
  names = new Map()
}
