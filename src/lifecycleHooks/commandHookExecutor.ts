/** Runs a `command` hook through the injected shell runner (F-7). */

import { CODEX_PLUGIN_ROOT_ENV } from '../pluginHost/codexPluginFormat'
import { buildHookInput } from './hookInput'
import { hookJsonToDecision, readHookReply } from './hookOutput'
import type { LifecycleEventName, ShellHookSpec } from './hookTypes'
import type { ExecuteHooksParams, HookOutcome } from './runHooks'

/**
 * For which events does a successful (exit 0) command hook's plain stdout
 * become additional context for the model? Stdout on
 * `UserPromptSubmit` / `SessionStart` is injected as context, whereas for
 * other events (e.g. `PostToolUse`) exit-0 stdout is transcript-only. The
 * structured `additionalContext` JSON field works for every event regardless.
 */
function stdoutIsContext(event: LifecycleEventName): boolean {
  return event === 'UserPromptSubmit' || event === 'SessionStart'
}

/** Expand `${VAR}` literals in a hook command for every exported var in
 *  `env` (CLAUDE_PROJECT_DIR, CLAUDE_PLUGIN_ROOT, PLUGIN_ROOT), via split/join. */
function expandHookVars(command: string, env: Record<string, string>): string {
  let out = command
  for (const [key, value] of Object.entries(env)) {
    out = out.split(`\${${key}}`).join(value)
  }
  return out
}

export async function executeCommandHook(
  hook: ShellHookSpec,
  params: ExecuteHooksParams,
  skillRoot: string | undefined,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<HookOutcome> {
  const runner = params.commandRunner
  if (!runner) {
    return { status: 'not_implemented', hookType: 'command' }
  }

  const ctx = params.hookInput ?? {}
  const projectDir = ctx.projectRoot ?? ctx.cwd
  const env: Record<string, string> = {}
  if (projectDir) env.CLAUDE_PROJECT_DIR = projectDir
  if (skillRoot) env.CLAUDE_PLUGIN_ROOT = skillRoot
  // The plugin folder again, under the name Codex-format plugins use (F-14).
  if (skillRoot) env[CODEX_PLUGIN_ROOT_ENV] = skillRoot

  const hookInput = buildHookInput({
    event: params.event,
    sessionId: params.sessionId,
    cwd: ctx.cwd ?? projectDir ?? '.',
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
  const stdin = `${JSON.stringify(hookInput)}\n`

  let result
  try {
    result = await runner({
      // Expand `${CLAUDE_PLUGIN_ROOT}` / `${CLAUDE_PROJECT_DIR}` literals in
      // the command. The vars are also exported into the
      // env, but literal expansion lets a hook use them where the shell
      // wouldn't expand a variable (e.g. as a bare path prefix).
      command: expandHookVars(hook.command, env),
      shell: hook.shell,
      stdin,
      env,
      timeoutMs,
    })
  } catch (e) {
    if (signal.aborted) {
      const reason = signal.reason
      if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
        return { status: 'timeout', error: `Hook command timed out: ${hook.command}` }
      }
      return { status: 'aborted' }
    }
    // Infrastructure failure (unsupported shell, bridge error). Non-blocking
    // so a misconfigured hook can't wedge the model.
    const message = e instanceof Error ? e.message : String(e)
    return { status: 'non_blocking_error', error: `[${hook.command}] ${message}` }
  }

  if (signal.aborted) {
    const reason = signal.reason
    if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
      return { status: 'timeout', error: `Hook command timed out: ${hook.command}` }
    }
    return { status: 'aborted' }
  }

  // Structured JSON decision takes precedence over the exit code.
  const json = readHookReply(result.stdout)
  if (json) {
    const decision = hookJsonToDecision(json)
    if (decision.kind === 'block') {
      return { status: 'block', error: decision.reason }
    }
    // Carry the hook's injected context / user note onto the pass outcome
    // so `fireLifecycleEvent` can aggregate and the integration site can feed it
    // into the conversation (additionalContext / systemMessage).
    return {
      status: 'pass',
      additionalContext: decision.additionalContext,
      systemMessage: decision.systemMessage,
      ...(decision.permissionRequest ? { permissionRequest: decision.permissionRequest } : {}),
    }
  }

  // Exit-code protocol.
  if (result.exitCode === 0) {
    // For UserPromptSubmit / SessionStart, plain stdout on success is
    // additional context; for other events it's
    // transcript-only and we pass with no injected context.
    const text = result.stdout.trim()
    if (text && stdoutIsContext(params.event)) {
      return { status: 'pass', additionalContext: text }
    }
    return { status: 'pass' }
  }
  if (result.exitCode === 2) {
    const text = result.stdout.trim() || 'No output'
    return { status: 'block', error: `[${hook.command}]: ${text}` }
  }
  return {
    status: 'non_blocking_error',
    error: `[${hook.command}] exited ${result.exitCode}: ${result.stdout.trim()}`,
  }
}
