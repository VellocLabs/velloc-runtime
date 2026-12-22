/**
 * Contract: the props rewrites a `ui.render` hook may return on the sites with
 * an engine drawing (F-25): each site's check against the props it raised. A
 * refusal names why; the engine then draws the original. Pure.
 */

import type {
  AssistantMessageRenderProps,
  CommandOutputRenderProps,
  EngineRewrite,
  PromptHintRenderProps,
  RenderInput,
  RenderSite,
  ToolGroupRenderProps,
  ToolResultRenderProps,
  ToolUseRenderProps,
  UserMessageRenderProps,
} from './modRender'
import { placeholderRewrite, readOnlyPropsRewrite, type PlaceholderRenderProps } from './modSurfaceSites'
import { agentRowRewrite, type AgentRowRenderProps } from './agentRowSite'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Velloc's bound on a `UserMessage`, `AssistantMessage` or `CommandOutput` rewrite's `text`:
 *  "a rewrite is printable, bounded text" names no number. A prompt as
 *  typed, or a command's output, may be longer than a Text's 10000. */
export const USER_MESSAGE_REWRITE_MAX_CHARS = 100_000

type RewriteCheck = { ok: true; rewrite?: EngineRewrite } | { ok: false; reason: string }

/** A rewritten `text` against the raised one: unchanged is no rewrite. */
function textRewrite(raised: string, text: unknown): RewriteCheck {
  if (typeof text !== 'string') return { ok: false, reason: 'text is not a string' }
  if (text === raised) return { ok: true }
  if (text.length > USER_MESSAGE_REWRITE_MAX_CHARS) {
    return { ok: false, reason: `text is longer than ${USER_MESSAGE_REWRITE_MAX_CHARS} characters` }
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return { ok: false, reason: 'text holds a control character' }
  return { ok: true, rewrite: { text } }
}

/**
 * The props a `UserMessage` core received, against the ones the engine
 * raised: "`origin`, `task` and `from` … are read-only; a rewrite of `text`
 * draws in the row alone", and `isExpanded` is read-only. "A rewrite of the
 * props is validated by the component, an invalid one draws the original":
 * a refusal names why. `rewrite` is absent when `text` is unchanged.
 */
export function userMessageRewrite(
  raised: UserMessageRenderProps,
  arrived: unknown,
): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (key !== 'text' && key !== 'origin' && key !== 'isExpanded') {
      return { ok: false, reason: `UserMessage takes no prop named "${key}"` }
    }
  }
  if (JSON.stringify(arrived.origin) !== JSON.stringify(raised.origin)) {
    return { ok: false, reason: 'origin is read-only' }
  }
  if (arrived.isExpanded !== raised.isExpanded) return { ok: false, reason: 'isExpanded is read-only' }
  return textRewrite(raised.text, arrived.text)
}

/**
 * The props an `AssistantMessage` core received, against the raised ones:
 * "a rewrite changes the drawing and leaves the stored message alone" — of
 * `text`; `isFirstOfReply` is the block's place in the reply and read-only,
 * and no other prop is taken. `rewrite` is absent when `text` is unchanged.
 */
export function assistantMessageRewrite(
  raised: AssistantMessageRenderProps,
  arrived: unknown,
): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (key !== 'text' && key !== 'isFirstOfReply') {
      return { ok: false, reason: `AssistantMessage takes no prop named "${key}"` }
    }
  }
  if (arrived.isFirstOfReply !== raised.isFirstOfReply) return { ok: false, reason: 'isFirstOfReply is read-only' }
  return textRewrite(raised.text, arrived.text)
}

/**
 * The props a `CommandOutput` core received, against the raised ones:
 * `command` "read-only: a rewrite carries it on as received; one that
 * changes or drops it is refused and the engine draws its own row"; `args`
 * and `isErrored` read-only; "a rewrite of `text` draws there and the
 * stored row keeps what the model reads". `rewrite` is absent when `text`
 * is unchanged.
 */
export function commandOutputRewrite(
  raised: CommandOutputRenderProps,
  arrived: unknown,
): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (key !== 'command' && key !== 'args' && key !== 'text' && key !== 'isErrored') {
      return { ok: false, reason: `CommandOutput takes no prop named "${key}"` }
    }
  }
  if (arrived.command !== raised.command) return { ok: false, reason: 'command is read-only' }
  if (arrived.args !== raised.args) return { ok: false, reason: 'args is read-only' }
  if (arrived.isErrored !== raised.isErrored) return { ok: false, reason: 'isErrored is read-only' }
  return textRewrite(raised.text, arrived.text)
}

/** Velloc's bound on a `ToolUse` rewrite's `input` or `output`, and on a
 *  `ToolResult`'s `output`, as JSON. */
export const TOOL_USE_REWRITE_MAX_CHARS = 100_000

/** A rewritten value against the raised one, compared as JSON: unchanged
 *  is no rewrite; one JSON cannot carry, or over the bound, is refused. */
function jsonRewrite(
  name: 'input' | 'output',
  raised: unknown,
  arrived: unknown,
): { ok: true; changed: boolean } | { ok: false; reason: string } {
  let json: string | undefined
  try {
    json = JSON.stringify(arrived)
  } catch {
    return { ok: false, reason: `${name} is not plain data` }
  }
  if (json === undefined) return { ok: false, reason: `${name} is not plain data` }
  if (json === JSON.stringify(raised)) return { ok: true, changed: false }
  if (json.length > TOOL_USE_REWRITE_MAX_CHARS) {
    return { ok: false, reason: `${name} is longer than ${TOOL_USE_REWRITE_MAX_CHARS} characters as JSON` }
  }
  return { ok: true, changed: true }
}

/**
 * The props a `ToolUse` core received, against the raised ones:
 * `tool_use_id` is read-only; Velloc draws a rewritten `input` (the row's
 * label and arguments) and `output` (its result) and holds the rest
 * read-only — the tool the row draws and its state (`isRunning`,
 * `isErrored`, `isInterrupted`) are the call's (F-25). An
 * `output` while the call runs is refused: it has none to rewrite.
 */
export function toolUseRewrite(raised: ToolUseRenderProps, arrived: unknown): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (!['tool_use_id', 'tool', 'input', 'isRunning', 'isErrored', 'isInterrupted', 'output'].includes(key)) {
      return { ok: false, reason: `ToolUse takes no prop named "${key}"` }
    }
  }
  for (const key of ['tool_use_id', 'tool', 'isRunning', 'isErrored', 'isInterrupted'] as const) {
    if (arrived[key] !== raised[key]) return { ok: false, reason: `${key} is read-only` }
  }
  const rewrite: { input?: unknown; output?: unknown } = {}
  const input = jsonRewrite('input', raised.input, arrived.input)
  if (!input.ok) return input
  if (input.changed) rewrite.input = arrived.input
  if (raised.output === undefined) {
    if (arrived.output !== undefined) return { ok: false, reason: 'output is absent while the call runs' }
  } else {
    const output = jsonRewrite('output', raised.output, arrived.output)
    if (!output.ok) return output
    if (output.changed) rewrite.output = arrived.output
  }
  return Object.keys(rewrite).length > 0 ? { ok: true, rewrite } : { ok: true }
}

/**
 * The props a `ToolResult` core received, against the raised ones: "a rewrite
 * is drawn" of `output`; `tool_use_id`, `tool` and `isErrored` are read-only.
 * There is no output schema to check a rewrite against (F-25):
 * it is checked as JSON, as a `ToolUse`'s.
 */
export function toolResultRewrite(raised: ToolResultRenderProps, arrived: unknown): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (!['tool_use_id', 'tool', 'output', 'isErrored'].includes(key)) {
      return { ok: false, reason: `ToolResult takes no prop named "${key}"` }
    }
  }
  for (const key of ['tool_use_id', 'tool', 'isErrored'] as const) {
    if (arrived[key] !== raised[key]) return { ok: false, reason: `${key} is read-only` }
  }
  const output = jsonRewrite('output', raised.output, arrived.output)
  if (!output.ok) return output
  return output.changed ? { ok: true, rewrite: { output: arrived.output } } : { ok: true }
}

/**
 * The props a `ToolGroup` core received, against the raised ones:
 * `isExpanded` is "the one prop of the three a rewrite changes on the
 * screen"; `calls` and `isActive` are read-only.
 */
export function toolGroupRewrite(raised: ToolGroupRenderProps, arrived: unknown): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (!['calls', 'isActive', 'isExpanded'].includes(key)) {
      return { ok: false, reason: `ToolGroup takes no prop named "${key}"` }
    }
  }
  let calls: string | undefined
  try {
    calls = JSON.stringify(arrived.calls)
  } catch {
    calls = undefined
  }
  if (calls !== JSON.stringify(raised.calls)) return { ok: false, reason: 'calls is read-only' }
  if (arrived.isActive !== raised.isActive) return { ok: false, reason: 'isActive is read-only' }
  if (typeof arrived.isExpanded !== 'boolean') return { ok: false, reason: 'isExpanded is not a boolean' }
  return arrived.isExpanded === raised.isExpanded
    ? { ok: true }
    : { ok: true, rewrite: { isExpanded: arrived.isExpanded } }
}

/** Velloc's bound on a `PromptHint` rewrite's `hint` and on its `tail`: the
 *  line is one row, cut where the room ends. */
export const PROMPT_HINT_REWRITE_MAX_CHARS = 1_000

/** One line of a `PromptHint`'s text: a string, bounded, with no control
 *  character — a line break included, as the line is one row. */
function hintLineRefusal(name: 'hint' | 'tail', value: unknown): string | undefined {
  if (typeof value !== 'string') return `${name} is not a string`
  if (value.length > PROMPT_HINT_REWRITE_MAX_CHARS) {
    return `${name} is longer than ${PROMPT_HINT_REWRITE_MAX_CHARS} characters`
  }
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(value)) return `${name} holds a control character`
  return undefined
}

/**
 * The props a `PromptHint` core received, against the raised ones: "a hook
 * rewrites `hint`, drawn in the line's place, sets `tail` to add to the line
 * as the engine draws it … `isDraft` and `isWorking` say what the line is
 * for" — read-only. `rewrite` is absent when `hint` is unchanged and no
 * `tail` was set; present, it carries `hint` always, so the client draws the
 * line it names.
 */
export function promptHintRewrite(raised: PromptHintRenderProps, arrived: unknown): RewriteCheck {
  if (arrived === undefined) return { ok: true }
  if (!isRecord(arrived)) return { ok: false, reason: 'the props are not an object' }
  for (const key of Object.keys(arrived)) {
    if (key !== 'isDraft' && key !== 'isWorking' && key !== 'hint' && key !== 'tail') {
      return { ok: false, reason: `PromptHint takes no prop named "${key}"` }
    }
  }
  if (arrived.isDraft !== raised.isDraft) return { ok: false, reason: 'isDraft is read-only' }
  if (arrived.isWorking !== raised.isWorking) return { ok: false, reason: 'isWorking is read-only' }
  const hintRefused = hintLineRefusal('hint', arrived.hint)
  if (hintRefused !== undefined) return { ok: false, reason: hintRefused }
  const hint = arrived.hint as string
  if (arrived.tail === undefined || arrived.tail === '') {
    return hint === raised.hint ? { ok: true } : { ok: true, rewrite: { hint } }
  }
  const tailRefused = hintLineRefusal('tail', arrived.tail)
  if (tailRefused !== undefined) return { ok: false, reason: tailRefused }
  return { ok: true, rewrite: { hint, tail: arrived.tail as string } }
}

/** The sites whose engine drawing a props rewrite changes, and each one's
 *  check. */
export function engineRewriteOf(
  component: RenderSite,
  raised: RenderInput['props'],
  arrived: unknown,
): RewriteCheck | undefined {
  if (component === 'UserMessage') return userMessageRewrite(raised as UserMessageRenderProps, arrived)
  if (component === 'AssistantMessage') return assistantMessageRewrite(raised as AssistantMessageRenderProps, arrived)
  if (component === 'CommandOutput') return commandOutputRewrite(raised as CommandOutputRenderProps, arrived)
  if (component === 'ToolUse') return toolUseRewrite(raised as ToolUseRenderProps, arrived)
  if (component === 'ToolResult') return toolResultRewrite(raised as ToolResultRenderProps, arrived)
  if (component === 'ToolGroup') return toolGroupRewrite(raised as ToolGroupRenderProps, arrived)
  if (component === 'PromptHint') return promptHintRewrite(raised as PromptHintRenderProps, arrived)
  if (component === 'Placeholder') return placeholderRewrite(raised as PlaceholderRenderProps, arrived)
  if (component === 'ContextMenu' || component === 'CommandRow') return readOnlyPropsRewrite(component, raised, arrived)
  if (component === 'AgentRow') return agentRowRewrite(raised as AgentRowRenderProps, arrived)
  return undefined
}
