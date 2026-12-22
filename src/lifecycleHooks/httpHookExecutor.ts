/** Runs an `http` hook through the injected bridge POST runner. */

import { holdsHostPlaceholder } from '../browser/bridge/hostPlaceholders'
import { buildHookInput } from './hookInput'
import { ENV_NAME } from './hookHttpRunner'
import { hookJsonToDecision, readHookReply } from './hookOutput'
import type { HttpHook } from './hookTypes'
import type { ExecuteHooksParams, HookOutcome } from './runHooks'

/** CR, LF and NUL stripped, so an env value
 *  cannot inject a second header. */
function scrubHeaderText(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\r\n\x00]/g, '')
}

const ENV_REFERENCE = /\$\{([A-Z_][A-Z0-9_]*)\}|\$([A-Z_][A-Z0-9_]*)/g

/** The names a header value references, as `$NAME` / `${NAME}`. */
function envReferencesOf(value: string): string[] {
  return [...value.matchAll(ENV_REFERENCE)].map(match => (match[1] ?? match[2])!)
}

/** A reference to a listed name is its value, any
 *  other reference is ''; the result sanitized. */
function expandListedVars(
  value: string,
  allowed: ReadonlySet<string>,
  env: Readonly<Record<string, string>>,
): string {
  return scrubHeaderText(
    value.replace(ENV_REFERENCE, (_, braced: string | undefined, unbraced: string | undefined) => {
      const name = (braced ?? unbraced)!
      return allowed.has(name) ? (env[name] ?? '') : ''
    }),
  )
}

function timedOutOrAborted(signal: AbortSignal, url: string): HookOutcome {
  const reason = signal.reason
  if (reason instanceof Error && reason.name === 'TimeoutAbortError') {
    return { status: 'timeout', error: `HTTP hook timed out: ${url}` }
  }
  return { status: 'aborted' }
}

/** Settle with `promise`, or with an abort as soon as `signal` fires: the
 *  bridge request cannot be torn down once sent, the hook is released. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

/**
 * Execute an `http` hook: POST the input JSON. Headers get `$NAME` / `${NAME}`
 * for `allowedEnvVars` names only (others ''), CR / LF / NUL stripped. Non-2xx,
 * a request error or a non-object body is non-blocking; an empty body passes;
 * the JSON decides like command stdout.
 */
export async function executeHttpHook(
  hook: HttpHook,
  params: ExecuteHooksParams,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<HookOutcome> {
  const runner = params.httpRunner
  if (!runner) {
    return { status: 'not_implemented', hookType: 'http' }
  }

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (hook.headers) {
      const allowed = new Set((hook.allowedEnvVars ?? []).filter(name => ENV_NAME.test(name)))
      const wanted = [
        ...new Set(Object.values(hook.headers).flatMap(envReferencesOf).filter(name => allowed.has(name))),
      ]
      const env = wanted.length > 0 ? await untilAborted(runner.readEnv(wanted), signal) : {}
      for (const [name, value] of Object.entries(hook.headers)) {
        headers[name] = expandListedVars(value, allowed, env)
      }
    }
    const placeholder = Object.entries(headers).find(([, value]) => holdsHostPlaceholder(value))
    if (placeholder) {
      return {
        status: 'non_blocking_error',
        error: `HTTP hook ${hook.url}: header ${placeholder[0]} holds a host placeholder, which a hook cannot send`,
      }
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

    const response = await untilAborted(
      runner.post({ url: hook.url, body: JSON.stringify(hookInput), headers, timeoutMs, signal }),
      signal,
    )
    if (response.status < 200 || response.status > 299) {
      return { status: 'non_blocking_error', error: `HTTP ${response.status} from ${hook.url}` }
    }
    const body = response.body.trim()
    if (body === '') return { status: 'pass' }
    const json = readHookReply(body)
    if (!json) {
      const shown = body.length > 200 ? `${body.slice(0, 200)}…` : body
      return {
        status: 'non_blocking_error',
        error: `HTTP hook must return JSON, but got non-JSON response body: ${shown}`,
      }
    }
    const decision = hookJsonToDecision(json)
    if (decision.kind === 'block') {
      return { status: 'block', error: decision.reason }
    }
    return {
      status: 'pass',
      additionalContext: decision.additionalContext,
      systemMessage: decision.systemMessage,
      ...(decision.permissionRequest ? { permissionRequest: decision.permissionRequest } : {}),
    }
  } catch (e) {
    if (signal.aborted) return timedOutOrAborted(signal, hook.url)
    const message = e instanceof Error ? e.message : String(e)
    return { status: 'non_blocking_error', error: `HTTP hook ${hook.url}: ${message}` }
  }
}
