/**
 * The composer hint on the native hook tier (F-46). At the start of a turn of
 * the session's own conversation the switch is read, an unfinished hint
 * request is given up and a shown hint comes down; while the switch is on the
 * conversation's last request is kept until the turn ends. When such a turn
 * ends, the kept request is taken and the hint is asked for in the background.
 */
import type { NativeHookRegistration } from '../toolkit/nativeHooks'
import { NATIVE_EVENTS, type RowsGatherEvent, type TurnEndEvent } from '../toolkit/nativeHookEvents'
import type { TurnEndVerdict } from '../runtime/interfaces/QueryRuntimeDeps'
import type { TurnEnvironment } from '../engine/turnEnvironment'
import {
  CONVERSATION_CALLER,
  watchSessionRequests,
  watchesSessionRequests,
  takeWitnessedRequest,
} from '../engine/turn/requestWitness'
import { turnBoard } from '../sessions/turnBoard'
import { composerHintBoard } from './hintBoard'
import { cancelComposerHint, hintSkipReason, runComposerHint } from './hintRun'
import { readComposerHintEnabled } from './hintSwitch'

export const COMPOSER_HINT_MODULE = 'composerHint'

async function prepareTurn(e: unknown, live: unknown, next: (e: unknown) => Promise<unknown>): Promise<unknown> {
  const rows = await next(e)
  const { stage } = e as RowsGatherEvent
  const env = live as Partial<TurnEnvironment> | undefined
  if (stage !== 'turnStart' || !env?.ctx || env.ctx.agentId || env.input?.turnCaller !== CONVERSATION_CALLER) return rows
  const { sessionId, homeDir, fsOperations } = env.ctx.options ?? {}
  if (!sessionId) return rows
  cancelComposerHint(sessionId)
  composerHintBoard.clear(sessionId)
  let enabled = false
  if (homeDir && fsOperations) {
    try {
      enabled = await readComposerHintEnabled(homeDir, fsOperations)
    } catch {
      // Settings that cannot be read leave the hint off for this turn.
    }
  }
  watchSessionRequests(sessionId, enabled)
  return rows
}

async function askAfterTurn(e: unknown, _live: unknown, next: (e: unknown) => Promise<unknown>): Promise<unknown> {
  const verdict = (await next(e)) as TurnEndVerdict
  const { params, logEvent } = e as TurnEndEvent
  const options = params.toolUseContext.options
  const sessionId = options?.sessionId
  const callModel = options?.callModel
  if (!sessionId || !callModel || !watchesSessionRequests(sessionId)) return verdict
  const witness = takeWitnessedRequest(sessionId)
  const skip = hintSkipReason({
    params,
    verdict,
    witness,
    closingQuestion: Boolean(turnBoard.read(sessionId).closing?.question),
  })
  if (skip !== null || !witness) {
    logEvent('nexus_composer_hint_skipped', { sessionId, reason: skip })
    return verdict
  }
  if (!composerHintBoard.takeTurn(sessionId)) {
    logEvent('nexus_composer_hint_skipped', { sessionId, reason: 'resting' })
    return verdict
  }
  void runComposerHint({ sessionId, witness, replies: params.assistantMessages, callModel, logEvent }).catch(error => {
    logEvent('nexus_composer_hint_failed', {
      sessionId,
      message: error instanceof Error ? error.message : String(error),
    })
  })
  return verdict
}

export function composerHintHooks(): NativeHookRegistration[] {
  // A hint is an extra: its failure never fails the turn.
  const base = { module: COMPOSER_HINT_MODULE, onError: 'skip' } as const
  return [
    { ...base, event: NATIVE_EVENTS.rowsGather, scope: 'all', around: prepareTurn },
    { ...base, event: NATIVE_EVENTS.turnEnd, scope: 'main', around: askAfterTurn },
  ]
}
