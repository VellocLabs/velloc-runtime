/**
 * The calls the write guard could not hold (F-45 G7, G23): which facts count,
 * once per session and reason, and the `shellGuard/unguarded` topic scoped
 * to a connection's sessions.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { TopicBroker } from '../../browser/runtimeHub/TopicBroker'
import { registerShellGuardUnguardedTopic } from '../../browser/runtimeHub/shellGuardUnguardedTopic'
import type { ConnectionInfo } from '../../browser/runtimeHub/types'
import {
  UNGUARDED_REASON_LIMIT,
  UNGUARDED_SESSION_LIMIT,
  noteUnguardedCall,
  onUnguardedChange,
  resetUnguardedCallsForTest,
  unguardedReason,
  unguardedState,
} from '../../shellGuard/guardUnguarded'
import {
  SHELL_GUARD_UNGUARDED_TOPIC,
  readUnguardedState,
  unguardedStateFor,
} from '../../shellGuard/guardUnguardedProtocol'

const facts = (applied: boolean, reason = '') => ({ applied, reason, refused: [], refusedCount: 0 })

afterEach(() => resetUnguardedCallsForTest())

describe('unguardedReason', () => {
  it('names a call that ran without the guard, and a child it could not follow', () => {
    expect(unguardedReason(facts(false, 'dll-missing'))).toBe('dll-missing')
    expect(unguardedReason(facts(false, 'unsupported'))).toBe('unsupported')
    expect(unguardedReason(facts(false))).toBe('unknown')
    expect(unguardedReason(facts(true, 'child-inject-failed'))).toBe('child-inject-failed')
  })

  it('says nothing for a guarded call or a call with no facts', () => {
    expect(unguardedReason(facts(true))).toBeNull()
    expect(unguardedReason(null)).toBeNull()
  })

  it('does not pass on a reason that is not an id', () => {
    expect(unguardedReason(facts(false, '<b>bad</b>'))).toBe('unknown')
  })
})

describe('noteUnguardedCall', () => {
  it('keeps each reason once per session and tells listeners only of new ones', () => {
    let heard = 0
    const stop = onUnguardedChange(() => heard++)
    noteUnguardedCall('s1', facts(false, 'dll-missing'))
    noteUnguardedCall('s1', facts(false, 'dll-missing'))
    noteUnguardedCall('s1', facts(true, 'child-inject-failed'))
    noteUnguardedCall('s2', facts(false, 'dll-missing'))
    noteUnguardedCall('s2', facts(true))
    noteUnguardedCall(undefined, facts(false, 'setup-failed'))
    stop()
    expect(unguardedState()).toEqual({
      sessions: { s1: ['dll-missing', 'child-inject-failed'], s2: ['dll-missing'] },
    })
    expect(heard).toBe(3)
  })

  it('drops the session least recently active, not the one first noted', () => {
    noteUnguardedCall('main', facts(false, 'dll-missing'))
    for (let i = 0; i < UNGUARDED_SESSION_LIMIT - 1; i++) noteUnguardedCall(`s${i}`, facts(false, 'dll-missing'))
    noteUnguardedCall('main', facts(false, 'dll-missing'))
    noteUnguardedCall('late', facts(false, 'dll-missing'))
    const ids = Object.keys(unguardedState().sessions)
    expect(ids).toContain('main')
    expect(ids).not.toContain('s0')
    expect(ids).toHaveLength(UNGUARDED_SESSION_LIMIT)
  })

  it('caps the reasons a session keeps', () => {
    for (let i = 0; i < UNGUARDED_REASON_LIMIT + 3; i++) noteUnguardedCall('s', facts(false, `r${i}`))
    expect(unguardedState().sessions.s).toHaveLength(UNGUARDED_REASON_LIMIT)
  })
})

describe('shellGuard/unguarded topic', () => {
  const conn = (sessions: 'all' | string[]) =>
    ({ connectionId: 'c', clientId: 'c', kind: 'cli', scope: { mode: 'observe', sessions }, transport: 'message-port' }) as ConnectionInfo

  it('reads the published state defensively', () => {
    expect(readUnguardedState({ sessions: { a: ['dll-missing', 3, 'no spaces'] } })).toEqual({
      sessions: { a: ['dll-missing'] },
    })
    expect(readUnguardedState(null)).toBeNull()
    expect(readUnguardedState({ sessions: [] })).toBeNull()
  })

  it('shows a connection only the sessions in its scope', () => {
    const state = { sessions: { a: ['dll-missing'], b: ['unsupported'] } }
    expect(unguardedStateFor(state, 'all')).toEqual(state)
    expect(unguardedStateFor(state, ['b'])).toEqual({ sessions: { b: ['unsupported'] } })
  })

  it('publishes each new reason to a subscriber', async () => {
    const broker = new TopicBroker()
    const reg = registerShellGuardUnguardedTopic(broker)
    const events: unknown[] = []
    broker.subscribe(
      { conn: conn(['s1']), send: evt => events.push((evt as unknown as { payload: unknown }).payload), bufferedBytes: () => 0 },
      SHELL_GUARD_UNGUARDED_TOPIC,
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    noteUnguardedCall('s1', facts(false, 'inject-failed'))
    noteUnguardedCall('s9', facts(false, 'inject-failed'))
    await new Promise(resolve => setTimeout(resolve, 0))
    reg.dispose()
    expect(events.at(-1)).toEqual({ sessions: { s1: ['inject-failed'] } })
    expect(JSON.stringify(events)).not.toContain('s9')
  })
})
