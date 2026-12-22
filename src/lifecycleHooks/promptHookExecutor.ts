/** Runs a `prompt` hook through the injected one-shot model runner. */

import { fillPromptArgs } from '../utils/promptArgs'
import { buildHookInput } from './hookInput'
import { parseHookVerdict } from './hookVerdict'
import type { PromptHook } from './hookTypes'
import type { ExecuteHooksParams, HookOutcome } from './runHooks'

// Prompt-hook system prompt: the model must answer with a tiny JSON verdict.
const HOOK_PROMPT_SYSTEM_PROMPT = [
  `You are evaluating a hook in Nexus.

Your response must be a JSON object matching one of the following schemas:
1. If the condition is met, return: {"ok": true}
2. If the condition is not met, return: {"ok": false, "reason": "Reason for why it is not met"}`,
]

/**
 * Execute a `prompt` hook by running a one-shot fast-model evaluation: build
 * the hook-input JSON, substitute it into
 * the hook's prompt (`$ARGUMENTS`), ask the model for a `{ok, reason}` verdict,
 * and map `ok: false` → block. Without a runner (no model dispatch — tests /
 * mock host) it falls back to `not_implemented`.
 */
export async function executePromptHook(
  hook: PromptHook,
  params: ExecuteHooksParams,
  signal: AbortSignal,
): Promise<HookOutcome> {
  const runner = params.promptRunner
  if (!runner) {
    return { status: 'not_implemented', hookType: 'prompt' }
  }

  const ctx = params.hookInput ?? {}
  const hookInput = buildHookInput({
    event: params.event,
    sessionId: params.sessionId,
    cwd: ctx.cwd ?? ctx.projectRoot ?? '.',
    transcriptPath: ctx.transcriptPath,
    permissionMode: ctx.permissionMode,
    toolName: params.subject || undefined,
    toolInput: ctx.toolInput,
    toolResponse: ctx.toolResponse,
    toolUseId: ctx.toolUseId,
    prompt: ctx.prompt,
    stopHookActive: ctx.stopHookActive,
    agentType: ctx.agentType,
    model: ctx.model,
    message: ctx.message,
    title: ctx.title,
    errorDetails: ctx.errorDetails,
    finalReplyText: ctx.finalReplyText,
    alwaysAllowOffers: ctx.alwaysAllowOffers,
    foldGuidance: ctx.foldGuidance,
    compactSummary: ctx.compactSummary,
  })
  // The hook input JSON fills `$ARGUMENTS`, or is appended when the prompt
  // has no placeholder.
  const userPrompt = fillPromptArgs(hook.prompt, JSON.stringify(hookInput))

  let text: string
  try {
    text = await runner({
      prompt: userPrompt,
      systemPrompt: HOOK_PROMPT_SYSTEM_PROMPT,
      model: hook.model,
      signal,
    })
  } catch (e) {
    if (signal.aborted) {
      const reason = signal.reason
      if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
        return { status: 'timeout', error: 'Prompt hook timed out' }
      }
      return { status: 'aborted' }
    }
    const message = e instanceof Error ? e.message : String(e)
    return { status: 'non_blocking_error', error: `[prompt hook] ${message}` }
  }

  if (signal.aborted) {
    const reason = signal.reason
    if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
      return { status: 'timeout', error: 'Prompt hook timed out' }
    }
    return { status: 'aborted' }
  }

  const verdict = parseHookVerdict(text)
  if (!verdict) {
    return {
      status: 'non_blocking_error',
      error: `[prompt hook] invalid model verdict: ${text.trim().slice(0, 200)}`,
    }
  }
  if (!verdict.ok) {
    return {
      status: 'block',
      error: `Prompt hook condition was not met: ${verdict.reason ?? 'no reason given'}`,
    }
  }
  return { status: 'pass' }
}
