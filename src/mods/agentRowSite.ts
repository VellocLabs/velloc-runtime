/**
 * Contract: `ui.render` for `AgentRow` (F-25), a background agent's row in the
 * session's Background tasks card. The runtime fills the props from the
 * session's agent list, `requestId` the agent's id; the client sends only the
 * columns it measured. Every prop is read-only but `label`, `body` and
 * `isHidden`. Pure.
 */

import type { ModAgentInfo } from './modAgents'
import type { AgentRowRewrite } from './modRender'

/** `RenderPropsOf['AgentRow']`: the agent as `$.agent.list()` gives it, the
 *  words its row shows (`label`), every listed agent's id (`rowIds`), the
 *  columns the row's body has where the client measured them, the text that
 *  stands for the whole body (`body`), and whether the row is left out. */
export type AgentRowRenderProps = ModAgentInfo & {
  label: string
  rowIds: string[]
  columns?: number
  body?: string
  isHidden: boolean
}

/** Velloc's bounds on a rewritten `label` and `body`. */
export const AGENT_ROW_LABEL_MAX_CHARS = 1_000
export const AGENT_ROW_BODY_MAX_CHARS = 10_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * The props of `agentId`'s row, from the session's agent list; undefined when
 * the list holds no such agent. `asked` is what the client sent: its measured
 * `columns`, kept when it is a whole number of at least 1.
 */
export function agentRowPropsOf(
  agents: readonly ModAgentInfo[],
  agentId: string,
  asked: unknown,
): AgentRowRenderProps | undefined {
  const agent = agents.find(each => each.id === agentId)
  if (!agent) return undefined
  const columns = isRecord(asked) ? asked.columns : undefined
  return {
    ...agent,
    label: agent.description,
    rowIds: agents.map(each => each.id),
    ...(typeof columns === 'number' && Number.isInteger(columns) && columns >= 1 && columns <= 10_000 ? { columns } : {}),
    isHidden: false,
  }
}

const WRITABLE: ReadonlySet<string> = new Set(['label', 'body', 'isHidden'])

/** Whether two plain-data values are equal, object keys in any order. */
function sameData(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((each, i) => sameData(each, b[i]))
  }
  if (!isRecord(a) || !isRecord(b)) return false
  const keys = Object.keys(a).filter(key => a[key] !== undefined)
  if (keys.length !== Object.keys(b).filter(key => b[key] !== undefined).length) return false
  return keys.every(key => sameData(a[key], b[key]))
}

/**
 * Text a `body` draws as: an OSC 8 link keeps its text, every other escape
 * sequence and control character but a line break and a tab is dropped.
 */
export function agentRowBodyText(body: string): string {
  let out = ''
  for (let i = 0; i < body.length; i += 1) {
    const code = body.charCodeAt(i)
    if (code === 0x1b) {
      const kind = body[i + 1]
      if (kind === '[') {
        let end = i + 2
        while (end < body.length && !(body.charCodeAt(end) >= 0x40 && body.charCodeAt(end) <= 0x7e)) end += 1
        if (end < body.length) i = end
      } else if (kind === ']') {
        let end = i + 2
        while (end < body.length && body[end] !== '\x07' && !(body[end] === '\x1b' && body[end + 1] === '\\')) end += 1
        if (end < body.length) i = body[end] === '\x1b' ? end + 1 : end
      } else if (kind !== undefined && kind >= '@' && kind <= '_') {
        i += 1
      }
      continue
    }
    if (code === 0x7f || (code < 0x20 && code !== 0x09 && code !== 0x0a)) continue
    out += body[i]
  }
  return out
}

type RowRewriteCheck = { ok: true; rewrite?: AgentRowRewrite } | { ok: false; reason: string }

/**
 * The props an `AgentRow` core received, against the raised ones: `label`,
 * `body` and `isHidden` alone may change. `rewrite` holds what changed, and
 * is absent when nothing did; a `body` is carried as the text it draws.
 */
export function agentRowRewrite(raised: AgentRowRenderProps, arrived: unknown): RowRewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  const raisedRecord = raised as unknown as Record<string, unknown>
  const keys = new Set([...Object.keys(raisedRecord), ...Object.keys(arrived)])
  for (const key of keys) {
    if (WRITABLE.has(key)) continue
    if (!sameData(raisedRecord[key], arrived[key])) return { ok: false, reason: `${key} is read-only` }
  }
  const rewrite: AgentRowRewrite = {}
  if (arrived.label !== raised.label) {
    if (typeof arrived.label !== 'string') return { ok: false, reason: 'label is not a string' }
    if (arrived.label.length > AGENT_ROW_LABEL_MAX_CHARS) {
      return { ok: false, reason: `label is longer than ${AGENT_ROW_LABEL_MAX_CHARS} characters` }
    }
    rewrite.label = arrived.label
  }
  if (arrived.body !== undefined && arrived.body !== raised.body) {
    if (typeof arrived.body !== 'string') return { ok: false, reason: 'body is not a string' }
    if (arrived.body.length > AGENT_ROW_BODY_MAX_CHARS) {
      return { ok: false, reason: `body is longer than ${AGENT_ROW_BODY_MAX_CHARS} characters` }
    }
    rewrite.body = agentRowBodyText(arrived.body)
  }
  if (arrived.isHidden !== raised.isHidden) {
    if (typeof arrived.isHidden !== 'boolean') return { ok: false, reason: 'isHidden is not a boolean' }
    rewrite.isHidden = arrived.isHidden
  }
  return Object.keys(rewrite).length > 0 ? { ok: true, rewrite } : { ok: true }
}

/** Whether a row rewritten so is left out: `isHidden`, or a `body` of `""`. */
export function isAgentRowHidden(rewrite: AgentRowRewrite | undefined): boolean {
  return rewrite?.isHidden === true || rewrite?.body === ''
}
