/**
 * A live session's reply count (F-17): assistant rows with text, counted as
 * the transcript grows, recounted when it is rewritten, and carried on the
 * sessions summary so a change alone is broadcast.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReplyCounter } from '../browser/worker/replyCounter'
import { SessionFeedPublisher, type FeedSessionView, type SessionFeedHost } from '../browser/worker/SessionFeedPublisher'
import { TaskRegistry } from '../browser/worker/TaskRegistry'
import type { NexusSessionsSummaryPayload } from '../browser/bridge/protocol/ui'
import type { Message } from '../runtime/RuntimeTypes'

afterEach(() => vi.useRealTimers())

const user = (text: string) => ({ type: 'user', message: { role: 'user', content: text } }) as unknown as Message
const toolResult = () =>
  ({ type: 'user', toolUseResult: {}, message: { role: 'user', content: [{ type: 'tool_result' }] } }) as unknown as Message
const assistant = (...content: Array<Record<string, unknown>>) =>
  ({ type: 'assistant', message: { role: 'assistant', content } }) as unknown as Message
const text = (t: string) => ({ type: 'text', text: t })
const toolUse = () => ({ type: 'tool_use', id: 't', name: 'Read', input: {} })

describe('ReplyCounter', () => {
  it('counts assistant rows with text, not tool-only, blank or user rows', () => {
    const rows = [
      user('go'),
      assistant(text('Looking.'), toolUse()),
      toolResult(),
      assistant(toolUse()),
      toolResult(),
      assistant(text('   ')),
      assistant({ type: 'thinking', thinking: 'hm' }),
      assistant(text('Done.')),
    ]
    expect(new ReplyCounter().countOf(rows)).toBe(2)
  })

  it('counts rows appended to the same transcript, and recounts a rewritten one', () => {
    const counter = new ReplyCounter()
    const rows: Message[] = [user('go'), assistant(text('One.'))]
    expect(counter.countOf(rows)).toBe(1)
    rows.push(assistant(text('Two.')), assistant(text('Three.')))
    expect(counter.countOf(rows)).toBe(3)
    // Cleared to a summary row: counted afresh, lower.
    rows.splice(0, rows.length, assistant(text('Summary.')))
    expect(counter.countOf(rows)).toBe(1)
    expect(counter.countOf([user('new')])).toBe(0)
  })
})

function feedRig(entries: Map<string, FeedSessionView>) {
  const posted: NexusSessionsSummaryPayload[] = []
  const host: SessionFeedHost = {
    getSessionEntry: id => entries.get(id),
    sessionEntries: () => entries.entries(),
    getSubscribersFor: () => [],
    getListSubscribers: () => [{ postMessage: (m: { payload: NexusSessionsSummaryPayload }) => posted.push(m.payload) }],
    isViewed: () => false,
    notifyTurnEnd: () => {},
    getFsSummaries: () => ({ keys: () => new Map().keys(), peek: () => undefined }),
    routineTasks: () => [],
    recoveredRunJsRows: () => new Map<string, never[]>().entries(),
    recoveredBashRows: () => new Map<string, never[]>().entries(),
    recoveredSuperShellRows: () => new Map<string, never[]>().entries(),
  }
  return { feed: new SessionFeedPublisher(new TaskRegistry(), host), posted }
}

const live = (replies?: number): FeedSessionView => ({
  worker: { getPhase: () => ({ kind: 'idle' }) as never },
  model: null,
  counters: { tool: 0, toolFail: 0, mcp: 0, mcpFail: 0 },
  needsAnswer: false,
  ...(replies !== undefined ? { replies } : {}),
})

describe('the sessions summary carries the reply count', () => {
  it('rides a live row when known, and a change alone is broadcast', () => {
    vi.useFakeTimers()
    const entries = new Map([['s', live()]])
    const { feed, posted } = feedRig(entries)
    expect(feed.buildSummaryPayload().sessions[0]!.replies).toBeUndefined()
    entries.set('s', live(2))
    feed.scheduleSummary()
    vi.advanceTimersByTime(200)
    entries.set('s', live(3))
    feed.scheduleSummary()
    vi.advanceTimersByTime(200)
    feed.scheduleSummary()
    vi.advanceTimersByTime(200)
    expect(posted.map(p => p.sessions[0]!.replies)).toEqual([2, 3])
  })
})
