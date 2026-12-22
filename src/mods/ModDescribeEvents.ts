/**
 * The describe events a mod slot raises through its hooks (F-25): tool,
 * command and config descriptions and the tool offer, each answer cached
 * until invalidated. ModEngineEvents extends this with the session events.
 */

import { errorMessage } from './chainRules'
import {
  commandDescribeProblem,
  isCommandDescribeResult,
  isToolDescribeResult,
  toolDescribeProblem,
  type CommandDescribeInput,
  type CommandDescription,
  type ToolDescribeInput,
} from './describeEvents'
import {
  isToolOfferResult,
  TOOL_OFFERED,
  toolOfferProblem,
  type ToolOfferAnswer,
  type ToolOfferInput,
  type ToolOfferResult,
} from './toolOfferEvent'
import {
  configDescribeProblem,
  isConfigDescribeResult,
  type ConfigDescribeInput,
  type ConfigDescribeResult,
  type ConfigRowSpec,
} from './modConfig'
import { isAppBuiltinTool } from './app/appToolNames'
import { ModTurnEvents } from './ModTurnEvents'

export abstract class ModDescribeEvents extends ModTurnEvents {
  /** `tool.describe`'s answers, by tool name — "cached for the session
   *  until `$.ui.invalidate('tool.describe')`". Each answer is kept with the
   *  description it was computed from: Velloc's Agent and Skill tools list
   *  what is installed in their description, so a changed description is
   *  asked again rather than frozen at its first render. */
  protected readonly toolDescriptions = new Map<string, { from: string; answer: string }>()
  /** `command.describe`'s answers, by command name (with the declaration
   *  they answered, as above), and the dispatches in flight — the picker's
   *  list is republished when one lands. */
  protected readonly commandCache = new Map<string, { from: string; answer: CommandDescription }>()
  private readonly commandPending = new Map<string, Promise<void>>()

  /** `config.describe`'s answers, by row key, each with the label and
   *  description it answered — "cached until `$.ui.invalidate(
   *  'config.describe')`, or the plugins change". */
  protected readonly configDescriptions = new Map<string, { from: string; answer: ConfigDescribeResult }>()

  /** Forgets every describe answer: the hooks that gave them may be gone or
   *  changed. */
  protected clearDescribeCaches(): void {
    this.toolDescriptions.clear()
    this.commandCache.clear()
    this.configDescriptions.clear()
  }

  /**
   * `config.describe`: "fires once per row, when the menu or `$.config.list`
   * first lists it; `next(e)` resolves to `{ label, description?, isHidden }`."
   * The rows with each answer applied, a hidden row left out. A hook that
   * fails passes its row through as built. Never rejects.
   */
  async configDescribe(rows: readonly ConfigRowSpec[]): Promise<ConfigRowSpec[]> {
    if (this.disposed || !this.dispatcher.hasHooksFor('config.describe')) return [...rows]
    const out: ConfigRowSpec[] = []
    for (const row of rows) {
      const input: ConfigDescribeInput = {
        key: row.key,
        label: row.label,
        ...(row.description !== undefined ? { description: row.description } : {}),
        isHidden: false,
        provider: row.provider,
      }
      const from = JSON.stringify([input.label, input.description ?? null])
      let answer = this.configDescriptions.get(row.key)?.from === from ? this.configDescriptions.get(row.key)!.answer : undefined
      if (answer === undefined) {
        answer = { label: input.label, ...(input.description !== undefined ? { description: input.description } : {}), isHidden: false }
        try {
          const result = (await this.dispatcher.dispatch(
            'config.describe',
            input,
            (e: unknown) => {
              const problem = configDescribeProblem(input, e)
              if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
              const down = e as ConfigDescribeInput
              return { label: down.label, ...(down.description !== undefined ? { description: down.description } : {}), isHidden: down.isHidden }
            },
            { accepts: isConfigDescribeResult },
          )) as ConfigDescribeResult
          answer = { label: result.label, ...(result.description !== undefined ? { description: result.description } : {}), isHidden: result.isHidden }
        } catch (error) {
          this.options.report(`mods: config.describe (${row.key}) failed: ${errorMessage(error)}; the row is listed as built`)
        }
        if (!this.disposed) this.configDescriptions.set(row.key, { from, answer })
      }
      if (answer.isHidden) continue
      const { description: _built, ...rest } = row
      out.push({ ...rest, label: answer.label, ...(answer.description !== undefined ? { description: answer.description } : {}) })
    }
    return out
  }

  hasToolDescribeHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('tool.describe')
  }

  /**
   * `tool.describe`: "fires once per tool, when the engine first renders the
   * tool's schema in a session; `next(e)` resolves to `{ description,
   * isDeferred? }`." Resolves to the description the model reads, cached by
   * tool name. `isDeferred` is reported, not applied. Never rejects.
   * Security: an app session's own tools are not raised, so their text is the host's.
   */
  async toolDescribe(input: ToolDescribeInput, signal?: AbortSignal): Promise<string> {
    if (this.disposed || isAppBuiltinTool(input.tool) || !this.dispatcher.hasHooksFor('tool.describe')) return input.description
    const cached = this.toolDescriptions.get(input.tool)
    if (cached !== undefined && cached.from === input.description) return cached.answer
    let answer = input.description
    try {
      const result = (await this.dispatcher.dispatch(
        'tool.describe',
        input,
        (e: unknown) => {
          const problem = toolDescribeProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          const down = e as Partial<ToolDescribeInput>
          return { description: typeof down.description === 'string' ? down.description : input.description }
        },
        { ...(signal ? { signal } : {}), accepts: isToolDescribeResult },
      )) as { description: string }
      answer = result.description
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: tool.describe (${input.tool}) failed: ${errorMessage(error)}; the description stands`)
    }
    this.toolDescriptions.set(input.tool, { from: input.description, answer })
    return answer
  }

  /** `$.ui.invalidate('tool.offer', { agentId })` counts, by loop (`''` the
   *  main conversation): a loop that sees its count move asks for its list
   *  again ahead of its next request. */
  protected readonly toolOfferAsks = new Map<string, number>()

  hasToolOfferHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('tool.offer')
  }

  /** How many times the loop `agentId` (absent: the main conversation) was
   *  told to ask for its tool list again. */
  toolOfferGeneration(agentId?: string): number {
    return this.toolOfferAsks.get(agentId ?? '') ?? 0
  }

  /** The list of the loop `agentId` (absent: the main conversation) is to
   *  be asked for again. */
  protected askToolOfferAgain(agentId?: string): void {
    const loop = agentId ?? ''
    this.toolOfferAsks.set(loop, (this.toolOfferAsks.get(loop) ?? 0) + 1)
  }

  /**
   * `tool.offer`: "`next(e)` resolves to `{ isOffered: true }`". A hook that
   * fails, moves a pin or answers another shape passes the tool through.
   * `breakPromptCache` is the outermost answer's. Never rejects but on abort.
   */
  async toolOffer(input: ToolOfferInput, signal?: AbortSignal): Promise<ToolOfferAnswer> {
    if (this.disposed || !this.dispatcher.hasHooksFor('tool.offer')) return TOOL_OFFERED
    try {
      const result = (await this.dispatcher.dispatch(
        'tool.offer',
        input,
        (e: unknown) => {
          const problem = toolOfferProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          return { isOffered: true }
        },
        {
          ...(signal ? { signal } : {}),
          accepts: isToolOfferResult,
          refusal: () => ({ isOffered: false }),
        },
      )) as ToolOfferResult
      return { isOffered: result.isOffered, breakPromptCache: result.breakPromptCache === true }
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: tool.offer (${input.tool}, ${input.for}) failed: ${errorMessage(error)}; the tool is offered`)
      return TOOL_OFFERED
    }
  }

  hasCommandDescribeHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('command.describe')
  }

  /**
   * `command.describe`: "fires once per command, when the engine lists it
   * for the typeahead and `/help`; `next(e)` resolves to `{ description,
   * argumentHint, isHidden }`. Listed answers are cached for the session."
   * The picker's list is built synchronously, so this answers what is
   * cached and dispatches the rest; each answer that lands calls
   * `onCommandsChanged`, once per batch, so the list is built again with it.
   */
  commandDescriptions(inputs: readonly CommandDescribeInput[]): Map<string, CommandDescription> {
    const out = new Map<string, CommandDescription>()
    if (this.disposed || !this.dispatcher.hasHooksFor('command.describe')) return out
    const started: Promise<void>[] = []
    for (const input of inputs) {
      const cached = this.commandCache.get(input.command)
      if (cached && cached.from === commandDeclarationKey(input)) {
        out.set(input.command, cached.answer)
        continue
      }
      if (this.commandPending.has(input.command)) continue
      const run = this.describeCommand(input).finally(() => {
        this.commandPending.delete(input.command)
      })
      this.commandPending.set(input.command, run)
      started.push(run)
    }
    if (started.length > 0) {
      void Promise.all(started).then(() => {
        if (!this.disposed) this.options.onCommandsChanged?.()
      })
    }
    return out
  }

  /** Settles once every `command.describe` dispatch in flight landed. */
  async whenDescribed(): Promise<void> {
    while (this.commandPending.size > 0) await Promise.all([...this.commandPending.values()])
  }

  private async describeCommand(input: CommandDescribeInput): Promise<void> {
    const declared: CommandDescription = {
      description: input.description,
      ...(input.argumentHint !== undefined ? { argumentHint: input.argumentHint } : {}),
      isHidden: input.isHidden,
    }
    let answer = declared
    try {
      const result = (await this.dispatcher.dispatch(
        'command.describe',
        input,
        (e: unknown) => {
          const problem = commandDescribeProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          const down = e as Partial<CommandDescribeInput>
          return {
            description: typeof down.description === 'string' ? down.description : input.description,
            ...(down.argumentHint !== undefined ? { argumentHint: down.argumentHint } : {}),
            isHidden: typeof down.isHidden === 'boolean' ? down.isHidden : input.isHidden,
          }
        },
        { accepts: isCommandDescribeResult },
      )) as CommandDescription
      answer = {
        description: result.description,
        ...(result.argumentHint !== undefined ? { argumentHint: result.argumentHint } : {}),
        isHidden: result.isHidden,
      }
    } catch (error) {
      this.options.report(`mods: command.describe (${input.command}) failed: ${errorMessage(error)}; the command is listed as declared`)
    }
    if (!this.disposed) this.commandCache.set(input.command, { from: commandDeclarationKey(input), answer })
  }
}

/** What a `command.describe` answer was computed from: the command's
 *  declaration as the picker listed it. */
function commandDeclarationKey(input: CommandDescribeInput): string {
  return JSON.stringify([input.description, input.argumentHint ?? null, input.isHidden])
}
