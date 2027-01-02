/**
 * Which sessions this channel shows: a bundled type the channel's launcher catalog does not list is
 * hidden, as is a plugin type (`<plugin>:<key>`, F-25) no plugin in effect offers now (off, gone, or
 * waiting for its provider), and a teammate follows its lead. UI only: nothing is deleted or stopped.
 * Untyped sessions are always shown; so is every plugin type until the first contributions snapshot.
 */
import { getLauncherMeta } from '../../prompting/templateCatalog'
import { isPluginTemplateId } from '../../mods/ui/uiManifest'
import type { ModContributionsState } from '../runtimeProtocol/modContributions'
import { getContributionsSnapshot } from './mods/modContributionsView'
import { pinnedFirst } from './sessionPinning'

/** The fields the rule reads — satisfied by both `SessionListItem` and
 *  `LocalSessionEntry`. */
export type VisibilityEntry = {
  sessionId: string
  templateType?: string
  spawnerSessionId?: string
}

/**
 * Whether this channel shows sessions of `templateType`. A plugin type is shown while some plugin in
 * effect contributes it. `contributions` null means no snapshot has been taken yet (the runtime
 * withholds it until the first plugin scan is judged): nothing is known, so every plugin type is shown.
 */
export function isSessionTypeOffered(
  templateType: string | undefined,
  contributions: ModContributionsState | null = getContributionsSnapshot(),
): boolean {
  if (templateType === undefined) return true
  if (isPluginTemplateId(templateType)) {
    if (contributions === null) return true
    return contributions.templates.some(template => template.type === templateType)
  }
  return getLauncherMeta(templateType) !== undefined
}

/**
 * False when another install of the plugin than the one the session belongs to offers its type now: the
 * runtime refuses to open it. True while the session's owner, or what is offered, is not known.
 */
export function isSessionOfCurrentInstall(
  entry: { templateType?: string; templateOwner?: string },
  contributions: ModContributionsState | null = getContributionsSnapshot(),
): boolean {
  if (entry.templateOwner === undefined) return true
  const offered = contributions?.templates.find(template => template.type === entry.templateType)
  return offered === undefined || offered.owner === entry.templateOwner
}

/**
 * The ids this channel hides: sessions of an unlisted type, plus teammates of a hidden lead. A teammate
 * is judged by its lead, or by its own type when the lead is not in `entries`.
 */
export function hiddenSessionIds(
  entries: readonly VisibilityEntry[],
  contributions: ModContributionsState | null = getContributionsSnapshot(),
): ReadonlySet<string> {
  const byId = new Map(entries.map(entry => [entry.sessionId, entry] as const))
  const hidden = new Set<string>()
  for (const entry of entries) {
    const lead = entry.spawnerSessionId ? byId.get(entry.spawnerSessionId) : undefined
    const judged = lead ?? entry
    if (!isSessionTypeOffered(judged.templateType, contributions)) hidden.add(entry.sessionId)
  }
  return hidden
}

/** `ids` minus the hidden ones — the same set object when nothing is hidden,
 *  so memoised consumers see no change. */
export function withoutHidden(
  ids: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
): ReadonlySet<string> {
  if (hidden.size === 0) return ids
  return new Set([...ids].filter(id => !hidden.has(id)))
}

/** `map` minus the hidden session ids among its keys — the same map object
 *  when nothing is hidden. */
export function withoutHiddenKeys<V>(
  map: ReadonlyMap<string, V>,
  hidden: ReadonlySet<string>,
): ReadonlyMap<string, V> {
  if (hidden.size === 0) return map
  return new Map([...map].filter(([id]) => !hidden.has(id)))
}

/**
 * The session to land on when the one on screen is hidden: the first entry
 * (callers pass the list in activity order) that is neither hidden nor a
 * teammate. `undefined` when there is none — the caller creates a session.
 */
export function pickVisibleSession<T extends VisibilityEntry>(
  entries: readonly T[],
  hidden: ReadonlySet<string>,
): T | undefined {
  return entries.find(
    entry => !entry.spawnerSessionId && !hidden.has(entry.sessionId),
  )
}

/**
 * The session to land on when `deletedId` is deleted while on screen: the row
 * after it in the sidebar's order, else the row before it. `rowOrders` are row
 * id lists in display order, tried in turn: the first that holds `deletedId`
 * and another listed row decides. Past them the order is pinned first, then
 * `entries`' order. `entries` still contains `deletedId`. `undefined` when no
 * other row exists — the caller creates a session.
 */
export function pickNeighborSession<T extends VisibilityEntry & { pinned?: boolean }>(
  entries: readonly T[],
  deletedId: string,
  hidden: ReadonlySet<string>,
  rowOrders: readonly (readonly string[])[] = [],
): T | undefined {
  const listed = entries.filter(
    entry => !entry.spawnerSessionId && !hidden.has(entry.sessionId),
  )
  const byId = new Map(listed.map(entry => [entry.sessionId, entry]))
  const fallback = pinnedFirst(listed)
  const candidates = [
    ...rowOrders.map(order => order.flatMap(id => byId.get(id) ?? [])),
    fallback,
  ]
  for (const rows of candidates) {
    const index = rows.findIndex(entry => entry.sessionId === deletedId)
    if (index < 0 || rows.length < 2) continue
    return rows[index + 1] ?? rows[index - 1]
  }
  return fallback.find(entry => entry.sessionId !== deletedId)
}
