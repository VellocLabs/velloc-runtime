/**
 * The one status a session shows wherever its run state is drawn: the session
 * list row, the transcript's run-status row and the floating scroll button
 * (F-17). Derived from what the runtime publishes per session; never from the
 * reasoning stream.
 */
import type { NexusSessionActivity, NexusTurnEnding } from '../bridge/protocol/ui'
import { useSyncExternalStore } from 'react'
import {
  sessionStatusOf,
  subscribeSessionStatuses,
  type SessionStatusEntry,
} from './sessionStatusStore'

/**
 * - `thinking`: a model request is in flight, from submit until its reply arrives.
 * - `tools`: the reply's tool calls execute, or other work (a background
 *   task, a busy CLI) keeps the session running.
 * - `awaiting`: halted on the person; wins, as a permission ask keeps its tool in flight.
 * - `paused`: stopped with nothing pending, and Continue would resume it.
 */
export type SessionRunStatus = 'thinking' | 'tools' | 'awaiting' | 'paused'

export type SessionRunStatusInput = {
  running?: boolean
  needsAnswer?: boolean
  /**
   * Derive the run activity without letting a halt on the person stand in for
   * it; the session row draws the halt as its own mark.
   */
  ignoreHalt?: boolean
  activity?: NexusSessionActivity
  ending?: NexusTurnEnding
  /** The open session's own resumability; absent, a stopped ending stands for it. */
  resumable?: boolean
}

/** Null when the session is done or idle: the caller shows no status. */
export function sessionRunStatusOf(input: SessionRunStatusInput): SessionRunStatus | null {
  if (input.needsAnswer && !input.ignoreHalt) return 'awaiting'
  const activity = input.activity
  if (activity) return activity.kind === 'tool' ? 'tools' : 'thinking'
  if (input.running) return 'tools'
  const resumable = input.resumable ?? input.ending === 'stopped'
  return resumable ? 'paused' : null
}

type KnownRunState = Pick<
  SessionRunStatusInput,
  'running' | 'needsAnswer' | 'resumable' | 'ignoreHalt'
>

function statusFrom(entry: SessionStatusEntry | undefined, known: KnownRunState | undefined) {
  // A run the caller sees before the published list does is a turn that has
  // just been submitted: its request is what is in flight.
  const justSubmitted = !!known?.running && !entry?.running
  return sessionRunStatusOf({
    running: known?.running || entry?.running,
    needsAnswer: known?.needsAnswer || entry?.needsAnswer,
    ignoreHalt: known?.ignoreHalt,
    activity: entry?.activity ?? (justSubmitted ? { kind: 'responding' } : undefined),
    ending: entry?.ending,
    resumable: known?.resumable,
  })
}

/**
 * The status of one session, re-rendering only when the status itself changes.
 * `known` describes the same session and adds what the caller already holds: a
 * `running` / `needsAnswer` it sees first, and the open session's exact
 * resumability.
 */
export function useSessionRunStatus(
  sessionId: string | null | undefined,
  known?: KnownRunState,
): SessionRunStatus | null {
  const snapshot = () => statusFrom(sessionId ? sessionStatusOf(sessionId) : undefined, known)
  return useSyncExternalStore(subscribeSessionStatuses, snapshot, snapshot)
}

/**
 * A collapsed parent row stands in for its subtree: a halt anywhere below is
 * `awaiting`, and descendants running while the parent itself is not read as
 * `tools`, since the aggregate does not say what they are doing.
 */
export function collapsedRowStatus(
  own: SessionRunStatus | null,
  below: { running: boolean; needsAnswer: boolean },
): SessionRunStatus | null {
  if (own === 'awaiting' || below.needsAnswer) return 'awaiting'
  if (own === 'thinking' || own === 'tools') return own
  if (below.running) return 'tools'
  return own
}
