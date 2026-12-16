/**
 * One composer hint (F-46): whether the turn that just ended gets one, the
 * request that asks for it, and what is shown. The request is a continuation
 * of the conversation's last request (`QueryModelCallParams.continues`): that
 * request again, with the turn's reply and one asking message appended, so it
 * is served from the provider's prompt cache of the conversation.
 */
import type { Message } from '../runtime/RuntimeTypes'
import type {
  QueryModelCallParams,
  QueryRuntimeDeps,
  QueryStopHookParams,
  TurnEndVerdict,
} from '../runtime/interfaces/QueryRuntimeDeps'
import { isAssistantMessage, isSystemMessage } from '../runtime/VercelModelConstants'
import { createGeneratedUserMessage } from '../messages/messageFactories'
import { extractAssistantText } from '../models/fastModelCall'
import { providerRouterBoundsFor } from '../models/drivers/providerRouter'
import { CONVERSATION_CALLER, forgetSessionRequests, type WitnessedRequest } from '../engine/turn/requestWitness'
import { composerHintBoard, type ComposerHintBoard } from './hintBoard'
import { HINT_MAX_CHARS, HINT_REQUEST_TEXT, acceptHintText } from './hintText'

/** The caller tag of a hint request. */
export const COMPOSER_HINT_CALLER = 'composer_hint'

/** Replies the conversation must hold before a hint is worth asking for. */
export const HINT_MIN_REPLIES = 2

/**
 * Input tokens of the last reply billed at the full rate, above which the
 * provider is taken not to be caching the conversation.
 */
export const HINT_COLD_INPUT_TOKENS = 10_000

/** Why a turn got no hint request. */
export type HintSkip =
  | 'not_conversation'
  | 'turn_goes_on'
  | 'cancelled'
  | 'no_request'
  | 'request_moved'
  | 'routed_provider'
  | 'no_reply'
  | 'failed_reply'
  | 'few_replies'
  | 'plan_mode'
  | 'closing_question'
  | 'cold_cache'

type Marked = { isApiErrorMessage?: unknown; apiError?: unknown; uuid?: unknown }

const isFailedReply = (row: Message): boolean => {
  const marked = row as Marked
  return marked.isApiErrorMessage === true || typeof marked.apiError === 'string'
}

const uuidOf = (row: Message | undefined): unknown => (row as Marked | undefined)?.uuid

const modelOf = (row: Message): string | undefined => {
  const model = (row as { message?: { model?: unknown } }).message?.model
  return typeof model === 'string' && model !== '' ? model : undefined
}

function uncachedInputOf(row: Message): number {
  const usage = (row as { message?: { usage?: Record<string, unknown> } }).message?.usage
  const input = usage?.input_tokens
  return typeof input === 'number' && Number.isFinite(input) ? input : 0
}

export type HintGateInput = {
  params: QueryStopHookParams
  verdict: TurnEndVerdict
  /** The conversation's last request, when one was kept. */
  witness: WitnessedRequest | undefined
  /** The turn left a closing question with its own reply buttons. */
  closingQuestion: boolean
}

/**
 * Why the turn that ended gets no hint, or null when it gets one. A hint is
 * asked only for the session's own conversation, at a turn that really ended
 * with a reply to the request that was kept, sent to a provider that is not a
 * router, in a conversation with at least `HINT_MIN_REPLIES` replies,
 * outside plan mode, when no closing question waits, and when the last
 * reply's usage shows the provider cached its input.
 */
export function hintSkipReason(input: HintGateInput): HintSkip | null {
  const { params, verdict, witness } = input
  const ctx = params.toolUseContext
  if (params.querySource !== CONVERSATION_CALLER || ctx.agentId) return 'not_conversation'
  if (verdict.preventContinuation || verdict.blockerRows.length > 0) return 'turn_goes_on'
  if (ctx.cancelSource.signal.aborted) return 'cancelled'
  if (!witness) return 'no_request'
  const sent = witness.params.messages
  if (sent.length !== params.messages.length || uuidOf(sent.at(-1)) !== uuidOf(params.messages.at(-1))) {
    return 'request_moved'
  }
  // A router may serve the continuation from another target, whose cache never saw the conversation.
  const { providerId } = witness.params
  if (providerId && providerRouterBoundsFor(providerId)) return 'routed_provider'
  const replies = params.assistantMessages.filter(isAssistantMessage)
  if (replies.length === 0) return 'no_reply'
  // A reply from a backup model answered another request than the one kept.
  const keptModel = witness.sent.payload.model
  if (typeof keptModel === 'string' && replies.some(reply => modelOf(reply) !== undefined && modelOf(reply) !== keptModel)) {
    return 'request_moved'
  }
  if (replies.some(isFailedReply)) return 'failed_reply'
  if (!replies.some(reply => (extractAssistantText(reply) ?? '').trim() !== '')) return 'no_reply'
  const earlier = sent.filter(row => isAssistantMessage(row) && !isFailedReply(row)).length
  if (earlier + 1 < HINT_MIN_REPLIES) return 'few_replies'
  if (ctx.readAppState().permissionRules.mode === 'plan') return 'plan_mode'
  if (input.closingQuestion) return 'closing_question'
  if (uncachedInputOf(replies.at(-1)!) > HINT_COLD_INPUT_TOKENS) return 'cold_cache'
  return null
}

/** The call that asks for the hint: the kept request continued by the reply and the asking message. */
export function hintRequestOf(
  witness: WitnessedRequest,
  replies: readonly Message[],
  cancelSource: AbortController,
): QueryModelCallParams {
  const request: QueryModelCallParams = {
    ...witness.params,
    messages: [...replies, createGeneratedUserMessage(HINT_REQUEST_TEXT, { isMeta: true })],
    querySource: COMPOSER_HINT_CALLER,
    continues: witness.sent,
    callContext: { ...witness.params.callContext, cancelSource },
  }
  // The continuation is no step of the turn: no mod hook, no id of the turn's, no reselection.
  delete request.modStep
  delete request.rowUuid
  delete request.superseded
  return request
}

const inFlight = new Map<string, AbortController>()

/** Give up the session's hint request, if one is on its way. */
export function cancelComposerHint(sessionId: string): void {
  const running = inFlight.get(sessionId)
  if (!running) return
  inFlight.delete(sessionId)
  running.abort()
}

/**
 * The person sent `prompt`: a request on its way is given up and the shown
 * hint is settled. A slash command is no answer to the conversation: the hint
 * stays up and is not counted.
 */
export function personWroteOverHint(sessionId: string, prompt: unknown): void {
  if (typeof prompt === 'string' && prompt.trimStart().startsWith('/')) return
  cancelComposerHint(sessionId)
  composerHintBoard.personWrote(sessionId, prompt)
}

/** The session is gone: drop its request, its hint and its kept request. */
export function forgetComposerHint(sessionId: string): void {
  cancelComposerHint(sessionId)
  composerHintBoard.forget(sessionId)
  forgetSessionRequests(sessionId)
}

export type HintRunInput = {
  sessionId: string
  witness: WitnessedRequest
  replies: readonly Message[]
  callModel: QueryRuntimeDeps['callModel']
  board?: ComposerHintBoard
}

/**
 * Ask for the hint and show it. Resolves to the shown line, or null when the
 * request was given up, failed, or answered with nothing usable. A newer
 * request for the session replaces this one. The answer's tool calls, if any,
 * are never run.
 */
export async function runComposerHint(input: HintRunInput): Promise<string | null> {
  const { sessionId, callModel } = input
  const board = input.board ?? composerHintBoard
  cancelComposerHint(sessionId)
  const cancel = new AbortController()
  inFlight.set(sessionId, cancel)
  let answer = ''
  try {
    for await (const row of callModel(hintRequestOf(input.witness, input.replies, cancel))) {
      if (cancel.signal.aborted) return null
      // A system row is word of a retry: a hint is not worth the wait.
      if (isSystemMessage(row) || (isAssistantMessage(row) && isFailedReply(row))) {
        cancel.abort()
        return null
      }
      if (!isAssistantMessage(row)) continue
      const text = extractAssistantText(row)
      if (text) answer = text
      if (answer.length > HINT_MAX_CHARS * 4) {
        cancel.abort()
        return null
      }
    }
    if (cancel.signal.aborted) return null
    const line = acceptHintText(answer)
    if (line !== null) board.show(sessionId, line)
    return line
  } finally {
    if (inFlight.get(sessionId) === cancel) inFlight.delete(sessionId)
  }
}
