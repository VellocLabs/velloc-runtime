/** Runs an `agent` hook through the injected verifier sub-agent runner. */

import { fillPromptArgs } from '../utils/promptArgs'
import { buildHookInput } from './hookInput'
import { parseHookVerdict } from './hookVerdict'
import type { AgentHook } from './hookTypes'
import type { ExecuteHooksParams, HookOutcome } from './runHooks'

// Agent-hook verifier system prompt: a multi-turn agent inspects the codebase /
// conversation, then returns a tiny JSON verdict. Nexus parses the verdict
// from the fork's final text (there is no structured-output tool), so the contract is spelled out
// the same way `prompt` hooks ask for it.
const HOOK_AGENT_SYSTEM_PROMPT = `You are verifying a hook condition in Nexus. Use the available tools to inspect the codebase and conversation as needed to decide whether the condition is met. Be efficient — use as few steps as possible.

When done, respond with ONLY a JSON object matching one of:
1. If the condition is met: {"ok": true}
2. If the condition is not met: {"ok": false, "reason": "why it is not met"}`

/**
 * Execute an `agent` hook by running a forked multi-turn verifier sub-agent.
 * It substitutes the hook-input JSON into the
 * hook's prompt (`$ARGUMENTS`), run a sub-agent under a verifier system prompt
 * that can use tools, and map its `{ok, reason}` verdict → block on `ok: false`.
 * Without a runner (no fork dispatch — tests / mock host) it falls back to
 * `not_implemented`, the same graceful degradation as `prompt`/`command` hooks.
 */
export async function executeAgentHook(
  hook: AgentHook,
  params: ExecuteHooksParams,
  signal: AbortSignal,
): Promise<HookOutcome> {
  const runner = params.agentRunner
  if (!runner) {
    return { status: 'not_implemented', hookType: 'agent' }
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
  const userPrompt = fillPromptArgs(hook.prompt, JSON.stringify(hookInput))

  let text: string
  try {
    text = await runner({
      prompt: userPrompt,
      systemPrompt: HOOK_AGENT_SYSTEM_PROMPT,
      model: hook.model,
      signal,
    })
  } catch (e) {
    if (signal.aborted) {
      const reason = signal.reason
      if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
        return { status: 'timeout', error: 'Agent hook timed out' }
      }
      return { status: 'aborted' }
    }
    const message = e instanceof Error ? e.message : String(e)
    return { status: 'non_blocking_error', error: `[agent hook] ${message}` }
  }

  if (signal.aborted) {
    const reason = signal.reason
    if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
      return { status: 'timeout', error: 'Agent hook timed out' }
    }
    return { status: 'aborted' }
  }

  const verdict = parseHookVerdict(text)
  if (!verdict) {
    // No parseable verdict (verifier finished without emitting JSON). We
    // surface it as a non-blocking error so it's visible without wedging the operation.
    return {
      status: 'non_blocking_error',
      error: `[agent hook] no verdict: ${text.trim().slice(0, 200)}`,
    }
  }
  if (!verdict.ok) {
    return {
      status: 'block',
      error: `Agent hook condition was not met: ${verdict.reason ?? 'no reason given'}`,
    }
  }
  return { status: 'pass' }
}
