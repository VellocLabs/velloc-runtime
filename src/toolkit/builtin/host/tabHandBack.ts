import type { PendingApproval, ToolUseConfirmDecision, ToolUseConfirmResolution } from '../../../runtime/RuntimeTypes'
import type { BrowserTaskControlResult } from '../../../runtime/interfaces/PlatformCapabilities'
import { hostServesPrimitive } from '../../../models/drivers/hostPrimitives'
import { snapshotTurnForCall } from '../../../utils/turnDiffs'
import type { ToolCallContext } from '../../toolCallContext'

/** The host's code for an action refused because the user has the tab. */
export const TASK_PAUSED_CODE = 23

/** How often an open card looks for the tab having been given back on the tab itself. */
const HELD_POLL_MS = 1000

/** Tools that only look at the page: run again once the tab is back. */
const OBSERVING_TOOLS: ReadonlySet<string> = new Set([
  'BrowserScreenshot',
  'BrowserReadPage',
  'BrowserFindText',
])

export const TAB_KEPT_RESULT =
  'The user has taken over the browser tab and is not handing it back yet, so this call did not run. ' +
  'Do not call the browser tools again in this turn: tell the user what is left to do in the browser and end the turn.'

export const TAB_GIVEN_BACK_RESULT =
  'The user had taken over the browser tab and has now handed it back. This action was not completed, and the page may ' +
  'have changed in the meantime. Take a fresh BrowserScreenshot or BrowserReadPage first, then decide what is still needed.'

export type TabHandBackCall = {
  toolName: string
  input: Record<string, unknown>
  toolCallId: string
  assistantMessage: PendingApproval['assistantMessage']
  context: ToolCallContext
  /** Sends the call to the host (again). */
  run: () => Promise<unknown>
  /** The host's own data inside a raw answer. */
  dataOf: (raw: unknown) => unknown
}

/** `text` is the whole result; `raw` is a host answer to render as usual. */
export type TabHandBackOutcome = { raw: unknown } | { text: string }

type Answer = ToolUseConfirmResolution['behavior']

// By the host's session: the card that is open, and the turn the user last kept the tab in.
const openAsks = new Map<string, Promise<Answer>>()
const keptInTurn = new Map<string, string>()

function refusedAsPaused(data: unknown): boolean {
  return (
    !!data &&
    typeof data === 'object' &&
    (data as { ok?: unknown }).ok === false &&
    (data as { error_code?: unknown }).error_code === TASK_PAUSED_CODE
  )
}

function turnKeyOf(context: ToolCallContext): string {
  const turn = snapshotTurnForCall(context)
  return `${turn.seq}:${turn.uuid ?? ''}`
}

/** Resolves with an allow once the tab is no longer the user's; with null when `stop` aborts. */
async function givenBackOnTheTab(
  control: () => Promise<BrowserTaskControlResult>,
  stop: AbortSignal,
): Promise<ToolUseConfirmDecision | null> {
  while (!stop.aborted) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, HELD_POLL_MS)
      function done() {
        clearTimeout(timer)
        stop.removeEventListener('abort', done)
        resolve()
      }
      stop.addEventListener('abort', done, { once: true })
    })
    if (stop.aborted) return null
    try {
      if (!(await control()).held) return { behavior: 'allow', decidedBy: 'host' }
    } catch {
      // Looked at again next time.
    }
  }
  return null
}

/**
 * Contract: runs one browser tool call. When the user has the tab, a card in
 * the conversation waits for as long as they need; once they hand the tab
 * back (on the card or on the tab) an observing call runs again, and an action
 * answers that the page must be looked at first. Calls of one session share
 * one card, and a turn in which the user kept the tab shows no second one.
 * Without a person to ask, or on a host that cannot hand the tab back, the
 * host's answer stands.
 */
export async function runWithTabHandBack(call: TabHandBackCall): Promise<TabHandBackOutcome> {
  const { context } = call
  for (;;) {
    const raw = await call.run()
    const sessionId = context.options.sessionId || undefined
    const key = sessionId ?? ''
    if (!refusedAsPaused(call.dataOf(raw))) {
      keptInTurn.delete(key)
      return { raw }
    }

    const taskControl = context.platformCapabilities.browser?.taskControl
    const ask = context.requestToolUseConfirm
    if (!ask || !taskControl || !hostServesPrimitive('browser.taskControl')) return { raw }
    if (context.readAppState().permissionRules.suppressAsks) return { raw }

    const turn = turnKeyOf(context)
    if (keptInTurn.get(key) === turn) return { text: TAB_KEPT_RESULT }

    let open = openAsks.get(key)
    if (!open) {
      open = askForTab(call, ask, giveBack => taskControl({ sessionId, giveBack })).finally(() => openAsks.delete(key))
      openAsks.set(key, open)
    }
    const answer = await open
    if (answer === 'abort') return { raw }
    if (answer === 'reject') {
      keptInTurn.set(key, turn)
      return { text: TAB_KEPT_RESULT }
    }
    if (!OBSERVING_TOOLS.has(call.toolName)) return { text: TAB_GIVEN_BACK_RESULT }
  }
}

async function askForTab(
  call: TabHandBackCall,
  ask: NonNullable<ToolCallContext['requestToolUseConfirm']>,
  control: (giveBack: boolean) => Promise<BrowserTaskControlResult>,
): Promise<Answer> {
  const closed = new AbortController()
  try {
    const resolution = await ask(
      {
        assistantMessage: call.assistantMessage,
        toolName: call.toolName,
        description: call.toolName,
        input: call.input,
        approvalCallId: call.toolCallId,
        permissionResult: { behavior: 'ask', reason: 'tabHandBack', allowRulesOffered: false },
        askedAtMs: Date.now(),
      },
      { decided: givenBackOnTheTab(() => control(false), closed.signal) },
    )
    if (resolution.behavior === 'allow' && resolution.decidedBy !== 'host' && (await control(true)).held) return 'abort'
    // The card takes no words: a refusal with some came from where nobody could be asked.
    if (resolution.behavior === 'reject' && resolution.feedback) return 'abort'
    return resolution.behavior
  } finally {
    closed.abort()
  }
}
