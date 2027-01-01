/** `$.usage.query({ from, to, by, project?, tzOffsetMinutes?, order?, limit?, offset?, reads? })` of an app's background module or script: the usage log, summed (F-27, F-40). */

/**
 * Security: what a module may read is fixed by the host, never by the module.
 * A router's settings app reads the `hour`, `day`, `switch` and `request`
 * groupings of the requests made through that router alone, and never a
 * project. Any other app of a plugin in the person's own plugins folder, or
 * one installed from Velloc's built-in marketplace, reads every grouping
 * across all routers, including those that carry project roots, file paths
 * and session titles. Any other app is refused.
 */

import { INSIGHT_BY, rankingOf, SEND_BY } from '../../models/usage/requestLogInsights'
import type { KeptName } from '../../models/usage/displayNames'
import type { RequestLogQuery, RequestLogQueryResult } from '../../models/usage/requestLogStore'
import type { CurrentHostPort } from '../../models/usage/requestLogWriter'
import type { SettingsAppBinding } from './appProviderCalls'
import { isFsTransportFailure } from '../../utils/fsTransportFailure'
import type { SessionFacts } from '../../browser/storage/SqliteSessionMetaStore'

/** The groupings with no path, project root or agent id in them. */
export const USAGE_ROUTER_BY: readonly string[] = Object.freeze([...SEND_BY])
/** Every grouping but the two about the people models are shared with (F-47), which no app is given. */
export const USAGE_ALL_BY: readonly string[] = Object.freeze([...USAGE_ROUTER_BY, ...INSIGHT_BY.filter(by => by !== 'person' && by !== 'person_day')])

const named = (name: string, message: string): Error => {
  const error = new Error(message)
  error.name = name
  return error
}

const notAllowed = (message: string): Error => named('NotAllowedError', message)

export const USAGE_METHODS: readonly string[] = Object.freeze(['query'])

/** What the host lets one module read: one router's requests, or everything. */
export type UsageGrant = { router: string } | { all: true }

/** The grant of a module from its ref; null: `$.usage` is refused. */
export function usageGrantOf(settingsFor: SettingsAppBinding | undefined, builtin: boolean | undefined): UsageGrant | null {
  if (builtin === true) return { all: true }
  if (settingsFor?.router) return { router: settingsFor.providerId }
  return null
}

/** Why the module may not call `$.usage.<method>`, or null. */
export function refuseUsageCall(method: string, grant: UsageGrant | null): string | null {
  if (!grant) {
    return "$.usage is open to a router's settings app and to the apps of plugins in your own plugins folder or Velloc's built-in marketplace, and this app is none of them"
  }
  if (!USAGE_METHODS.includes(method)) return `$.usage.${method} does not exist — $.usage offers ${USAGE_METHODS.join(', ')}`
  return null
}

/** Reads the query as the module passed it, under its grant; throws a `TypeError` for a malformed one, `NotAllowedError` for one outside the grant. */
export function readUsageQuery(value: unknown, grant: UsageGrant): RequestLogQuery {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('$.usage.query({ from, to, by }): expected an object')
  }
  const { from, to, by, project, tzOffsetMinutes, order, limit, offset, reads } = value as Record<string, unknown>
  if (typeof from !== 'number' || typeof to !== 'number') throw new TypeError('$.usage.query: from and to must be times in epoch milliseconds')
  if (typeof by !== 'string' || !USAGE_ALL_BY.includes(by)) throw new TypeError(`$.usage.query: by must be one of ${USAGE_ALL_BY.join(', ')}`)
  if (tzOffsetMinutes !== undefined && typeof tzOffsetMinutes !== 'number') throw new TypeError('$.usage.query: tzOffsetMinutes must be a number of minutes')
  if (project !== undefined && (typeof project !== 'string' || project === '')) throw new TypeError('$.usage.query: project must be a project root path')
  rankingOf(by, { order, limit, offset, reads })
  if ('router' in grant) {
    if (!USAGE_ROUTER_BY.includes(by)) {
      throw notAllowed(`$.usage.query: a settings app reads by ${USAGE_ROUTER_BY.join(', ')} only`)
    }
    if (project !== undefined) throw notAllowed('$.usage.query: a settings app reads no project')
  }
  return {
    from,
    to,
    by: by as RequestLogQuery['by'],
    ...(tzOffsetMinutes !== undefined ? { tzOffsetMinutes } : {}),
    ...(project !== undefined ? { project: project as string } : {}),
    ...(order !== undefined ? { order: order as RequestLogQuery['order'] } : {}),
    ...(limit !== undefined ? { limit: limit as number } : {}),
    ...(offset !== undefined ? { offset: offset as number } : {}),
    ...(reads !== undefined ? { reads: reads as number } : {}),
    // The router comes from the grant, whatever the module passed.
    ...('router' in grant ? { router: grant.router } : {}),
  }
}

function unavailable(code?: string): Error {
  return named('NotSupportedError', `$.usage.query: the usage log is not available${code ? ` (${code})` : ''}`)
}

/**
 * The usage log's read through the host's current port, with the names of the
 * providers and models it answers. The module is loaded only with the background runtime.
 */
export async function runtimeAppUsage(
  query: RequestLogQuery,
  port: CurrentHostPort,
): Promise<RequestLogQueryResult> {
  const [{ keepDisplayNames, readRequestLog, readSessionFacts, RequestLogUnavailableError }, { carriesModels, withDisplayNames }] = await Promise.all([
    import('../../models/usage/requestLogWriter'),
    import('../../models/usage/displayNames'),
  ])
  const { answer, kept } = await readRequestLog(port, async log => {
    const answer = await log.query(query)
    if (!carriesModels(answer.by)) return { answer, kept: [] }
    const kept = await log.keptNames().catch((error: unknown): KeptName[] => {
      // The figures are answered without the kept names; a port that ended is waited out with them.
      if (isFsTransportFailure(error)) throw error
      return []
    })
    return { answer, kept }
  }).catch((error: unknown) => {
    if (error instanceof RequestLogUnavailableError) throw unavailable(error.code)
    throw error
  })
  const transport = port()
  if (carriesModels(answer.by)) {
    const named = withDisplayNames(answer, kept)
    keepDisplayNames(named.learned, transport ?? undefined)
    return named.answer
  }
  if (answer.by !== 'session' || !transport) return answer
  return withSessionFacts(answer, await readSessionFacts(answer.sessions.map(row => row.sessionId), transport))
}

/** A `session` answer with each session's title, project and type filled from `facts`; a field missing there stays absent. */
export function withSessionFacts(answer: Extract<RequestLogQueryResult, { by: 'session' }>, facts: ReadonlyMap<string, SessionFacts>): RequestLogQueryResult {
  return {
    ...answer,
    sessions: answer.sessions.map(row => ({ ...row, ...facts.get(row.sessionId) })),
  }
}

/** Serves one call; `read` absent, or answering nothing: the log is unavailable. */
export async function serveUsageCall(
  grant: UsageGrant | null,
  method: string,
  args: readonly unknown[],
  read: ((query: RequestLogQuery) => Promise<RequestLogQueryResult | undefined>) | undefined,
): Promise<RequestLogQueryResult> {
  const refused = refuseUsageCall(method, grant)
  if (refused || !grant) throw notAllowed(refused ?? '$.usage is refused')
  const query = readUsageQuery(args[0], grant)
  const answer = await read?.(query)
  if (!answer) throw unavailable()
  return answer
}
