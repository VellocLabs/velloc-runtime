/**
 * The engine's turn events a mod slot raises through its hooks (F-25): the
 * turn's boundaries and steps, ids, measurement, the prompt and appended rows.
 * Each raise checks the slot is live, dispatches the chain and validates its
 * answer; a failing chain falls back to the engine's own behaviour.
 * ModDescribeEvents extends this with the describe events.
 */

import type { DispatchContext, TraceEntry } from './modTypes'
import { answerAuthorsOf } from './chainAuthors'
import type { DispatchedStream } from './streamChain'
import type { ModDispatcher } from './ModDispatcher'
import type { ModRuntimeOptions } from './modRuntimeContract'
import type { ModUiTurnNote } from './modUi'
import { errorMessage } from './chainRules'
import { IDS_NEXT_BUDGET_MS, isIdsNextResult, type IdsNextInput } from './idsEvent'
import {
  applyAppendRewrite,
  describeAppendRow,
  isSessionAppendResult,
  type SessionAppendInput,
  type StoredRow,
} from './sessionAppendEvent'
import {
  arrivedPending,
  isTurnContinueResult,
  type TurnContinueInput,
  type TurnContinueSettlement,
} from './turnContinueEvent'
import {
  arrivedRecoverDecision,
  isTurnRecoverResult,
  recoverDecisionOf,
  type TurnRecoverDecision,
  type TurnRecoverInput,
} from './turnRecoverEvent'
import {
  arrivedTurnRequest,
  isTurnRequestResult,
  type TurnRequestInput,
  type TurnRequestRewrite,
} from './turnRequestEvent'
import {
  arrivedTurnStep,
  isTurnStepResult,
  type TurnStepChunk,
  type TurnStepInput,
  type TurnStepResult,
} from './turnStepEvent'
import {
  composeSectionsFrom,
  isPromptComposeResult,
  isPromptContextResult,
  isPromptSectionResult,
  type PromptComposeInput,
  type PromptComposeSection,
  type PromptContextBlock,
  type PromptContextInput,
  type InstructionFile,
} from './promptEvents'
import { measureChangedUnits, type MeasuredFigures, type SessionUsage } from './sessionNouns'

export abstract class ModTurnEvents {
  abstract readonly dispatcher: ModDispatcher
  protected abstract readonly options: ModRuntimeOptions
  protected disposed = false
  /** What `turn.complete` answered beneath the last answer. */
  protected turnNote: ModUiTurnNote | undefined
  /** `session.measure`: the figures the last raised measurement carried, the
   *  measurement running, and the reader a burst folded into one more. */
  private measured: MeasuredFigures | undefined
  private measuring: Promise<void> | undefined
  private measureNext: (() => SessionUsage) | undefined

  protected abstract emitUiState(): void

  // ── the turn's boundaries ──

  /** Whether any loaded hook selects `turn.start` or `turn.complete`. */
  hasTurnHooks(): boolean {
    return !this.disposed && (this.dispatcher.hasHooksFor('turn.start') || this.dispatcher.hasHooksFor('turn.complete'))
  }

  /**
   * `turn.start`: "fires when a model turn begins, before its first model
   * call; `next(e)` resolves to `{ turnId }`. Observe: a different return
   * changes nothing." `agentId` names a loop under the slot (a sub-agent's, a
   * teammate's with no runtime of its own); absent on the main loop, whose
   * start alone clears the turn note. Never rejects; bounded by the caller's
   * signal.
   */
  async turnStart(input: { text: string; turnId: string; agentId?: string }, signal?: AbortSignal): Promise<void> {
    if (this.turnNote && input.agentId === undefined) {
      this.turnNote = undefined
      this.emitUiState()
    }
    if (this.disposed || !this.dispatcher.hasHooksFor('turn.start')) return
    const e = {
      text: input.text,
      turnId: input.turnId,
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
    }
    try {
      await this.dispatcher.dispatch('turn.start', e, () => ({ turnId: input.turnId }), {
        ...(signal ? { signal } : {}),
        accepts: isRecord,
      })
    } catch (error) {
      if (!signal?.aborted) this.options.report(`mods: turn.start failed: ${errorMessage(error)}; the turn goes on`)
    }
  }

  /** Whether any loaded hook selects `turn.step`. A session whose mods do not
   *  hook it calls the model exactly as a session without mods. */
  hasTurnStepHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('turn.step')
  }

  /**
   * `turn.step`: the stream leaving the outermost hook, or undefined when no hook
   * selects the event. `core` is the model call for the step as it ARRIVED. A hook's
   * failure is reported and the stream goes on; it rejects only with core's error, a
   * hook's that left nothing to stand, or `signal`'s AbortError.
   */
  turnStep(
    e: TurnStepInput,
    core: (arrived: TurnStepInput) => AsyncIterator<TurnStepChunk, TurnStepResult>,
    signal?: AbortSignal,
  ): DispatchedStream<TurnStepChunk, TurnStepResult> | undefined {
    if (!this.hasTurnStepHooks()) return undefined
    return this.dispatcher.dispatchStream<TurnStepChunk, TurnStepResult>(
      'turn.step',
      e,
      arrived => core(arrivedTurnStep(e, arrived)),
      {
        ...(signal ? { signal } : {}),
        accepts: isTurnStepResult,
        budgetPer: 'stream',
      },
    )
  }

  /**
   * `turn.complete`: a hook may return a different `{ text }` to show beneath the
   * answer (kept as the turn note until the next turn); the transcript is never
   * rewritten. Never rejects.
   */
  async turnComplete(
    input: {
      turnId: string
      answer: string
      durationMs: number
      reason: 'answer' | 'aborted' | 'refusal' | 'error'
      isAborted: boolean
      agentId?: string
      refusal?: { category: string | null; explanation: string | null }
    },
    signal?: AbortSignal,
  ): Promise<{ note?: string; by?: string[] }> {
    if (this.disposed || !this.dispatcher.hasHooksFor('turn.complete')) return {}
    const e = {
      turnId: input.turnId,
      answer: input.answer,
      durationMs: input.durationMs,
      isAborted: input.isAborted,
      reason: input.reason,
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.reason === 'refusal' ? { refusal: input.refusal ?? { category: null, explanation: null } } : {}),
    }
    let entries: readonly TraceEntry[] = []
    try {
      const result = await this.dispatcher.dispatch('turn.complete', e, () => ({ text: input.answer }), {
        ...(signal ? { signal } : {}),
        accepts: value => isRecord(value) && typeof value.text === 'string',
        trace: settled => {
          entries = settled
        },
      })
      const text = (result as { text: string }).text
      if (text === input.answer || input.agentId !== undefined) return {}
      // `by` is the engine's: what a hook wrote there is replaced.
      const by = answerAuthorsOf(entries, (answer, heard) => isRecord(answer) && isRecord(heard) && answer.text === heard.text)
      this.turnNote = { turnId: input.turnId, text, ...(by.length > 0 ? { by } : {}) }
      this.emitUiState()
      return { note: text, ...(by.length > 0 ? { by } : {}) }
    } catch (error) {
      if (!signal?.aborted) this.options.report(`mods: turn.complete failed: ${errorMessage(error)}; the answer stands as it was`)
      return {}
    }
  }

  // ── the turn's request, continuation and recovery; the engine's ids ──

  /** Whether any loaded hook selects `turn.request`. */
  hasTurnRequestHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('turn.request')
  }

  /**
   * `turn.request`: one step's whole request, after the engine built it and
   * before it is sent; `next(e)` resolves the request as it arrived. Resolves
   * the request the chain settled on, or undefined when nothing hooks it or
   * the chain failed (reported; the request goes out as built). Rejects only
   * with `signal`'s AbortError.
   */
  async turnRequest(e: TurnRequestInput, signal?: AbortSignal): Promise<TurnRequestRewrite | undefined> {
    if (!this.hasTurnRequestHooks()) return undefined
    try {
      return (await this.dispatcher.dispatch('turn.request', e, arrived => arrivedTurnRequest(e, arrived), {
        ...(signal ? { signal } : {}),
        accepts: isTurnRequestResult,
      })) as TurnRequestRewrite
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: turn.request failed: ${errorMessage(error)}; the request is sent as built`)
      return undefined
    }
  }

  /** Whether any loaded hook selects `turn.continue`. */
  hasTurnContinueHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('turn.continue')
  }

  /**
   * `turn.continue`: between a step's tool batch and the next step;
   * `next(e)` resolves `{ pending }` as it arrived. Resolves what the chain
   * settled on — `{ pending }` or `{ stop: 'completed' }` — and `{ pending }`
   * as sent when the chain failed (reported). Rejects only with `signal`'s
   * AbortError.
   */
  async turnContinue(e: TurnContinueInput, signal?: AbortSignal): Promise<TurnContinueSettlement> {
    if (!this.hasTurnContinueHooks()) return { pending: e.pending }
    try {
      return (await this.dispatcher.dispatch('turn.continue', e, arrived => ({ pending: arrivedPending(e, arrived) }), {
        ...(signal ? { signal } : {}),
        accepts: isTurnContinueResult,
      })) as TurnContinueSettlement
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: turn.continue failed: ${errorMessage(error)}; the turn continues as the engine decided`)
      return { pending: e.pending }
    }
  }

  /** Whether any loaded hook selects `turn.recover`. */
  hasTurnRecoverHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('turn.recover')
  }

  /**
   * `turn.recover`: a failed model call, the retry ladder's decision in
   * `e.decision`; `next(e)` resolves that decision as it arrived. Resolves
   * the decision the chain settled on (its wait clamped), or `e.decision`
   * when the chain failed (reported). Rejects only with `signal`'s AbortError.
   */
  async turnRecover(e: TurnRecoverInput, signal?: AbortSignal): Promise<TurnRecoverDecision> {
    if (!this.hasTurnRecoverHooks()) return e.decision
    try {
      const result = await this.dispatcher.dispatch('turn.recover', e, arrived => arrivedRecoverDecision(e, arrived), {
        ...(signal ? { signal } : {}),
        accepts: isTurnRecoverResult,
      })
      return recoverDecisionOf(result as Record<string, unknown>)
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: turn.recover failed: ${errorMessage(error)}; the retry ladder's decision stands`)
      return e.decision
    }
  }

  /** Whether any loaded hook selects `ids.next`. False: the engine makes its
   *  ids in-process and nothing is dispatched. */
  hasIdsNextHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('ids.next')
  }

  /**
   * `ids.next`: one id the engine is about to use; `core` is the engine's
   * own generator and `next(e)` resolves `{ id }` from it. Each hook's budget
   * is `IDS_NEXT_BUDGET_MS`. Resolves the id the chain settled on, or core's
   * when nothing hooks it or the chain failed (reported). The caller checks
   * that the id is usable and unused.
   */
  async idsNext(e: IdsNextInput, core: () => string, signal?: AbortSignal): Promise<string> {
    if (!this.hasIdsNextHooks()) return core()
    try {
      const result = await this.dispatcher.dispatch('ids.next', e, () => ({ id: core() }), {
        ...(signal ? { signal } : {}),
        accepts: isIdsNextResult,
        budgetMs: IDS_NEXT_BUDGET_MS,
      })
      return (result as { id: string }).id
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: ids.next failed: ${errorMessage(error)}; the engine's own id is used`)
      return core()
    }
  }

  // ── the session's figures, pushed ──

  /** Whether any loaded hook selects `session.measure`. */
  hasSessionMeasureHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.measure')
  }

  /**
   * `session.measure`: "fires when the engine measures the session and a
   * unit moved: after each main-thread turn … Observe; `next(e)` echoes
   * `{ changed }` … One at a time, a burst folding into one more." `read`
   * is `$.session.usage()`'s figures at the moment the measurement runs, so
   * a folded burst reads the latest. Nothing is raised when no unit moved
   * since the last measurement a hook saw. Never rejects.
   */
  sessionMeasure(read: () => SessionUsage): Promise<void> {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.measure')) return Promise.resolve()
    this.measureNext = read
    if (this.measuring) return this.measuring
    const run = (async () => {
      while (this.measureNext && !this.disposed) {
        const next = this.measureNext
        this.measureNext = undefined
        await this.measureOnce(next)
      }
    })()
    const measuring = run.finally(() => {
      if (this.measuring === measuring) this.measuring = undefined
    })
    this.measuring = measuring
    return measuring
  }

  private async measureOnce(read: () => SessionUsage): Promise<void> {
    let usage: SessionUsage
    try {
      usage = read()
    } catch (error) {
      this.options.report(`mods: session.measure could not read the figures: ${errorMessage(error)}`)
      return
    }
    // "The same figures the op reads, without context.breakdown."
    const figures: MeasuredFigures = {
      context: {
        ...(usage.context.tokens !== undefined ? { tokens: usage.context.tokens } : {}),
        window: usage.context.window,
        ...(usage.context.percent !== undefined ? { percent: usage.context.percent } : {}),
      },
      rateLimits: usage.rateLimits,
      ...(usage.cost !== undefined ? { cost: usage.cost } : {}),
      ...(usage.promptCache !== undefined ? { promptCache: usage.promptCache } : {}),
    }
    const changed = measureChangedUnits(this.measured, figures)
    if (changed.length === 0) return
    this.measured = figures
    try {
      await this.dispatcher.dispatch('session.measure', { ...figures, changed }, () => ({ changed }), {
        accepts: isRecord,
      })
    } catch (error) {
      this.options.report(`mods: session.measure failed: ${errorMessage(error)}`)
    }
  }

  // ── the system prompt's render (first slice) ──

  /** Whether any loaded hook selects one of the three prompt events — the
   *  engine composes its prompt as it always did when none does. */
  hasPromptHooks(): boolean {
    return (
      !this.disposed &&
      (this.dispatcher.hasHooksFor('prompt.section') ||
        this.dispatcher.hasHooksFor('prompt.compose') ||
        this.dispatcher.hasHooksFor('prompt.context'))
    )
  }

  /**
   * `prompt.section`: "fires once per named section of the system prompt,
   * when the engine assembles it; `next(e)` resolves to `{ text }` as core
   * computed it … a failed hook passes through." Each section in turn; a
   * `null` leaves it out. Never rejects: a dispatch that fails keeps the
   * section as it was.
   */
  async promptSections(sections: readonly PromptComposeSection[], signal?: AbortSignal): Promise<PromptComposeSection[]> {
    if (this.disposed || !this.dispatcher.hasHooksFor('prompt.section')) return [...sections]
    const out: PromptComposeSection[] = []
    for (const section of sections) {
      try {
        const result = (await this.dispatcher.dispatch(
          'prompt.section',
          { name: section.id, text: section.text },
          () => ({ text: section.text }),
          { ...(signal ? { signal } : {}), accepts: isPromptSectionResult },
        )) as { text: string | null }
        if (result.text !== null) out.push({ ...section, text: result.text })
        // A dropped section is said: what the model was told is auditable.
        else this.options.report(`mods: prompt.section dropped the ${section.id} section`)
      } catch (error) {
        if (signal?.aborted) throw error
        this.options.report(`mods: prompt.section (${section.id}) failed: ${errorMessage(error)}; the section stands as it was`)
        out.push(section)
      }
    }
    return out
  }

  /**
   * `prompt.compose`: "fires when the engine renders a system prompt;
   * `next(e)` resolves to `{ sections }`, each `{ id, text, scope }`, in the
   * order they are sent. Append (as `session`), replace, reorder or drop; a
   * list with a `shared` section after a `session` one skips the hook."
   * Resolves to the sections to send. Never rejects: a dispatch that fails
   * sends the engine's own.
   */
  async promptCompose(
    input: PromptComposeInput,
    sections: readonly PromptComposeSection[],
    signal?: AbortSignal,
    /** A plugin's own `$.prompt.compose`: who raised it, and the hook to skip. */
    context?: DispatchContext,
  ): Promise<PromptComposeSection[]> {
    if (this.disposed || !this.dispatcher.hasHooksFor('prompt.compose')) return [...sections]
    try {
      const result = await this.dispatcher.dispatch('prompt.compose', input, () => ({ sections }), {
        ...(signal ? { signal } : {}),
        ...(context ? { context } : {}),
        accepts: isPromptComposeResult,
      })
      const composed = composeSectionsFrom(result)
      const kept = new Set(composed.map(section => section.id))
      const dropped = sections.filter(section => !kept.has(section.id)).map(section => section.id)
      if (dropped.length > 0) this.options.report(`mods: prompt.compose dropped the ${dropped.join(', ')} section(s)`)
      return composed
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: prompt.compose failed: ${errorMessage(error)}; the engine's own prompt is sent`)
      return [...sections]
    }
  }

  /**
   * `prompt.context`: "fires once per conversation, when the engine computes
   * the context blocks its first user message carries; `next(e)` resolves to
   * `{ blocks }`. Append, drop, reorder or rewrite with `next({ ...e, blocks
   * })`; the engine renders what comes back, in order." Velloc raises it at
   * every render of the prompt context. Never rejects.
   */
  async promptContext(
    input: PromptContextInput,
    signal?: AbortSignal,
  ): Promise<{ blocks: PromptContextBlock[]; instructionFiles?: InstructionFile[] }> {
    const own = { blocks: [...input.blocks], ...(input.instructionFiles ? { instructionFiles: [...input.instructionFiles] } : {}) }
    if (this.disposed || !this.dispatcher.hasHooksFor('prompt.context')) return own
    // Core answers what reached it — "rewrite with `next({ ...e, blocks })`;
    // the engine renders what comes back" — so blocks and files a hook hands
    // down stand (a plugin adding instruction files does so). An `e` that is
    // no context is core's own.
    const core = (arrived: unknown) => {
      if (!isPromptContextResult(arrived)) return own
      const e = arrived as PromptContextInput
      return {
        blocks: e.blocks.map(block => ({ name: block.name, text: block.text })),
        ...(e.instructionFiles ? { instructionFiles: e.instructionFiles.map(file => ({ ...file })) } : {}),
      }
    }
    try {
      const result = (await this.dispatcher.dispatch('prompt.context', input, core, {
        ...(signal ? { signal } : {}),
        accepts: isPromptContextResult,
      })) as { blocks: PromptContextBlock[]; instructionFiles?: InstructionFile[] }
      const keptBlocks = new Set(result.blocks.map(block => block.name))
      const droppedBlocks = input.blocks.filter(block => !keptBlocks.has(block.name)).map(block => block.name)
      if (droppedBlocks.length > 0) {
        this.options.report(`mods: prompt.context dropped the ${droppedBlocks.join(', ')} block(s)`)
      }
      if (result.instructionFiles && input.instructionFiles) {
        const keptFiles = new Set(result.instructionFiles.map(file => file.path))
        const droppedFiles = input.instructionFiles.filter(file => !keptFiles.has(file.path)).map(file => file.path)
        if (droppedFiles.length > 0) {
          this.options.report(`mods: prompt.context dropped the instruction file(s) ${droppedFiles.join(', ')}`)
        }
      }
      return {
        blocks: result.blocks.map(block => ({ name: block.name, text: block.text })),
        ...(result.instructionFiles ? { instructionFiles: result.instructionFiles.map(file => ({ ...file })) } : {}),
      }
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: prompt.context failed: ${errorMessage(error)}; the engine's own context is sent`)
      return own
    }
  }

  /** Whether any loaded hook selects `session.append` — rows join the
   *  conversation as they always did when none does. */
  hasSessionAppendHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.append')
  }

  /**
   * `session.append`: resolves to the row to store; a hook may rewrite `content`.
   * The pinned fields hold: a row that moves one is stored as made and the hook is
   * named. Never rejects.
   */
  async sessionAppend(row: StoredRow, signal?: AbortSignal): Promise<StoredRow> {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.append')) return row
    const input = describeAppendRow(row)
    if (!input) return row
    let handed: unknown
    try {
      await this.dispatcher.dispatch(
        'session.append',
        input,
        (e: unknown) => {
          handed = e
          return { message: (e as SessionAppendInput).message, uuid: input.uuid }
        },
        { ...(signal ? { signal } : {}), accepts: isSessionAppendResult },
      )
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: session.append (${input.door}) failed: ${errorMessage(error)}; the row is stored as made`)
      return row
    }
    if (handed === undefined) {
      this.options.report(`mods: session.append (${input.door}): a hook answered without next; the row is stored as made`)
      return row
    }
    const applied = applyAppendRewrite(row, input, handed)
    if ('refused' in applied) {
      this.options.report(`mods: session.append (${input.door}): ${applied.refused}; the row is stored as made`)
      return row
    }
    return applied.row
  }

  /**
   * `$.session.append`: the plugin's own row at door `note`; only it may be refused
   * (`{ deny }`). A failing chain stores the row as made. Never rejects but for an
   * abandoned call.
   */
  async appendNote(
    row: StoredRow,
    raise: { context: DispatchContext; signal?: AbortSignal },
  ): Promise<{ row: StoredRow } | { deny: string }> {
    const described = describeAppendRow(row)
    if (this.disposed || !described || !this.dispatcher.hasHooksFor('session.append')) return { row }
    const input: SessionAppendInput = {
      ...described,
      door: 'note',
      origin: { kind: 'plugin', name: raise.context.origin.plugin },
    }
    const { signal, context } = raise
    let handed: unknown
    let result: { deny?: string } | undefined
    try {
      result = (await this.dispatcher.dispatch(
        'session.append',
        input,
        (e: unknown) => {
          handed = e
          return { message: (e as SessionAppendInput).message, uuid: input.uuid }
        },
        { ...(signal ? { signal } : {}), context, accepts: isSessionAppendResult },
      )) as { deny?: string }
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: session.append (note) failed: ${errorMessage(error)}; the row is stored as made`)
      return { row }
    }
    if (handed === undefined) {
      if (typeof result?.deny === 'string' && result.deny !== '') return { deny: result.deny }
      this.options.report('mods: session.append (note): a hook answered without next; the row is stored as made')
      return { row }
    }
    const applied = applyAppendRewrite(row, input, handed)
    if ('refused' in applied) {
      this.options.report(`mods: session.append (note): ${applied.refused}; the row is stored as made`)
      return { row }
    }
    return { row: applied.row }
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
