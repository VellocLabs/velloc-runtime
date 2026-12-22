/**
 * The engine's session events a mod slot raises through its hooks (F-25):
 * session messages, mentions, agents and child sessions, skills, the session's
 * load and compaction. Each raise checks the slot is live, dispatches the chain
 * and validates its answer; a failing chain falls back to the engine's own
 * behaviour. ModUiSurface extends this with the slot's UI.
 */

import type { DispatchContext } from './modTypes'
import { skillPromptInputProblem, type SkillPromptInput } from './toolCallEvent'
import { errorMessage } from './chainRules'
import {
  droppedContextProblem,
  isPromptMentionResult,
  mentionInputProblem,
  mentionReadOf,
  settlementOf,
  type PromptMentionCore,
  type PromptMentionInput,
  type PromptMentionRead,
  type PromptMentionSettlement,
} from './promptMentionEvent'
import type { StoredRow } from './sessionAppendEvent'
import {
  compactInputProblem,
  isSessionCompactResult,
  rowsOf,
  sessionMessagesOf,
  tokensBeforeOf,
  type SessionCompactCore,
  type SessionCompactInput,
  type SessionCompactOutcome,
  type SessionCompactSettlement,
  type SessionCompactTrigger,
  type ModTranscriptEntry,
} from './sessionCompactEvent'
import {
  isAgentOfferResult,
  isAgentSpawnResult,
  spawnDecisionOf,
  spawnInputProblem,
  type AgentOfferInput,
  type AgentSpawnInput,
  type AgentSpawnSettlement,
} from './agentEvents'
import {
  isLineageDetachResult,
  isSessionProposeResult,
  isSessionReportResult,
  isSessionSpawnResult,
  isSessionWakeResult,
  lineageDetachInputProblem,
  sessionProposeInputProblem,
  sessionProposeRewriteOf,
  sessionReportInputProblem,
  sessionSpawnInputProblem,
  sessionSpawnRewriteOf,
  sessionWakeInputProblem,
  type LineageDetachInput,
  type LineageDetachSettlement,
  type SessionProposeCore,
  type SessionProposeInput,
  type SessionProposeSettlement,
  type SessionReportInput,
  type SessionReportSettlement,
  type SessionSpawnCore,
  type SessionSpawnInput,
  type SessionSpawnLaunched,
  type SessionSpawnSettlement,
  type SessionWakeInput,
  type SessionWakeSettlement,
} from './sessionFamilyEvents'
import {
  isSessionReceiveResult,
  isSessionSendResult,
  receiveInputProblem,
  sendInputProblem,
  type SessionReceiveInput,
  type SessionReceiveSettlement,
  type SessionSendCore,
  type SessionSendInput,
  type SessionSendResult,
} from './sessionMessageEvents'
import {
  isSessionLoadResult,
  pinnedLoadInput,
  type SessionLoadCore,
  type SessionLoadInput,
  type SessionLoadResult,
} from './sessionLoadEvent'
import { ModDescribeEvents } from './ModDescribeEvents'
import { isRecord } from './ModTurnEvents'

export abstract class ModEngineEvents extends ModDescribeEvents {
  hasSessionSendHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.send')
  }

  /**
   * `session.send`: "fires when a plain-text message is about to leave this
   * conversation for another agent or session. Rewrite `text` or readdress
   * `to` with `next`; `{ isDelivered: false, reason }` without `next` refuses
   * it. `next(e)` resolves queued." `core` delivers what the chain hands
   * down and answers what the messenger said. A chain that fails sends as
   * typed. Never rejects.
   */
  async sessionSend(
    input: SessionSendInput,
    core: SessionSendCore,
    signal?: AbortSignal,
    /** A plugin's own `$.session.send`: who raised it, and the hook to skip. */
    context?: DispatchContext,
  ): Promise<SessionSendResult> {
    const own = (): Promise<SessionSendResult> | SessionSendResult => core({ to: input.to, text: input.text })
    if (this.disposed || !this.dispatcher.hasHooksFor('session.send')) return own()
    let ran: SessionSendResult | undefined
    try {
      const result = (await this.dispatcher.dispatch(
        'session.send',
        input,
        async (e: unknown) => {
          const problem = sendInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          const down = e as SessionSendInput
          ran = await core({ to: down.to, text: down.text })
          return ran
        },
        { ...(signal ? { signal } : {}), ...(context ? { context } : {}), accepts: isSessionSendResult },
      )) as SessionSendResult
      if (ran) return ran
      // Answered without next: a refusal, or a hook claiming a delivery it
      // did not make — the latter is a refusal too, since nothing was sent.
      return result.isDelivered === false ? result : { isDelivered: false, reason: 'a hook answered without sending' }
    } catch (error) {
      // Delivered is delivered, aborted or not: reported as a failure, the
      // model would send it again.
      if (ran) return ran
      if (signal?.aborted) throw error
      this.options.report(`mods: session.send (${input.to}) failed: ${errorMessage(error)}; the message is sent as typed`)
      return own()
    }
  }

  hasSessionReceiveHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.receive')
  }

  /**
   * `session.receive`: "fires when a delivery reaches the session, before it
   * is queued; `{ text }`. Rewrite with `next({ ...e, text })`, or return
   * `{ consumed: reason }` to take it: nothing is queued, shown or read by
   * the model." Resolves to the text to queue, or the consumption. A chain
   * that fails queues the delivery as it arrived. Never rejects.
   */
  async sessionReceive(input: SessionReceiveInput, signal?: AbortSignal): Promise<SessionReceiveSettlement> {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.receive')) return { text: input.text }
    let handed: string | undefined
    try {
      const result = (await this.dispatcher.dispatch(
        'session.receive',
        input,
        (e: unknown) => {
          const problem = receiveInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          handed = (e as SessionReceiveInput).text
          return { text: handed }
        },
        { ...(signal ? { signal } : {}), accepts: isSessionReceiveResult },
      )) as { text?: string; consumed?: string }
      if (typeof result.consumed === 'string') {
        this.options.report(`mods: session.receive (${input.origin.kind}) consumed by a hook: ${result.consumed}`)
        return { consumed: result.consumed }
      }
      return { text: handed ?? input.text }
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(
        `mods: session.receive (${input.origin.kind}) failed: ${errorMessage(error)}; the delivery is queued as it arrived`,
      )
      return { text: input.text }
    }
  }

  hasPromptMentionHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('prompt.mention')
  }

  /**
   * `prompt.mention`: one file a prompt names after an `@`, before it is read.
   * `core` reads it once; a second `next` settles with the first read. An
   * answer may add `context`, reread another `path`, or `{ deny }`. A chain
   * that fails settles on the read as if no hook were there. Never rejects
   * but on abort.
   */
  async promptMention(
    input: PromptMentionInput,
    core: PromptMentionCore,
    signal?: AbortSignal,
  ): Promise<PromptMentionSettlement> {
    let read: Promise<PromptMentionRead> | undefined
    const readOnce = (e: PromptMentionInput) => (read ??= core(mentionReadOf(e)))
    const settle = async () => settlementOf(await readOnce(input))
    if (this.disposed || !this.dispatcher.hasHooksFor('prompt.mention')) return settle()
    // What the innermost settled link answered: the `next` the next answer is
    // checked against.
    let beneath: unknown
    try {
      const result = await this.dispatcher.dispatch(
        'prompt.mention',
        input,
        async (e: unknown) => {
          const problem = mentionInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          const got = await readOnce({ ...input, ...(e as PromptMentionInput) })
          beneath = 'deny' in got ? { deny: got.deny } : { type: got.type }
          return beneath
        },
        {
          ...(signal ? { signal } : {}),
          accepts: result => {
            if (!isPromptMentionResult(result) || droppedContextProblem(result, beneath) !== null) return false
            beneath = result
            return true
          },
        },
      )
      const settled = settlementOf(result)
      if ('deny' in settled) this.options.report(`mods: prompt.mention (${input.mention}) denied: ${settled.deny}`)
      return settled
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: prompt.mention (${input.mention}) failed: ${errorMessage(error)}; the file is read as mentioned`)
      return settle()
    }
  }

  hasAgentOfferHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('agent.offer')
  }

  /**
   * `agent.offer`: "fires when the engine offers an agent type to the model,
   * in the agent listing and again at dispatch; `next(e)` resolves to
   * `{ isOffered: true }`. Return `{ isOffered: false }` to keep the type out
   * of the listing and refuse its dispatch. A hook that fails passes it
   * through." Resolves to whether the agent is offered. Never rejects.
   */
  async agentOffer(input: AgentOfferInput, signal?: AbortSignal): Promise<boolean> {
    if (this.disposed || !this.dispatcher.hasHooksFor('agent.offer')) return true
    try {
      const result = (await this.dispatcher.dispatch('agent.offer', input, () => ({ isOffered: true }), {
        ...(signal ? { signal } : {}),
        accepts: isAgentOfferResult,
        refusal: () => ({ isOffered: false }),
      })) as { isOffered: boolean }
      return result.isOffered
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: agent.offer (${input.agent}) failed: ${errorMessage(error)}; the agent is offered`)
      return true
    }
  }

  hasAgentSpawnHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('agent.spawn')
  }

  /**
   * `agent.spawn`: resolves to the decision the tool runs with (the model as the
   * chain answered) or a deny. A chain that fails spawns as decided. Never rejects.
   */
  async agentSpawn(
    input: AgentSpawnInput,
    core: (e: AgentSpawnInput) => Promise<{ model: string }> | { model: string },
    signal?: AbortSignal,
  ): Promise<AgentSpawnSettlement> {
    if (this.disposed || !this.dispatcher.hasHooksFor('agent.spawn')) return spawnDecisionOf(input)
    let handed: AgentSpawnInput | undefined
    /** What core answered, if it ran: relayed unchanged it is the engine's
     *  own choice, which the tool makes again from the input — so it is not
     *  handed back as a model to run on: the tool reads its `model` as a
     *  tier, not a resolved id. */
    let coreModel: string | undefined
    try {
      const result = (await this.dispatcher.dispatch(
        'agent.spawn',
        input,
        async (e: unknown) => {
          const problem = spawnInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          handed = { ...input, ...(e as Partial<AgentSpawnInput>) }
          const answered = await core(handed)
          coreModel = answered.model
          return answered
        },
        { ...(signal ? { signal } : {}), accepts: isAgentSpawnResult, refusal: reason => ({ deny: reason }) },
      )) as { deny?: string; model?: string }
      if (typeof result.deny === 'string') return { deny: result.deny }
      if (input.resume) {
        // A resume continues a recorded run: a hook can only refuse it.
        if (handed && JSON.stringify(spawnDecisionOf(handed)) !== JSON.stringify(spawnDecisionOf(input))) {
          this.options.report(`mods: agent.spawn rewrote the resume of ${input.resume.agentId}; a resume runs as recorded, the rewrite is ignored`)
        }
        return spawnDecisionOf(input)
      }
      const decision = spawnDecisionOf(handed ?? input)
      // The model the chain answered is the one the subagent runs on: a
      // hook's own alias resolves like the tool's parameter.
      return typeof result.model === 'string' && result.model !== '' && result.model !== coreModel
        ? { ...decision, model: result.model }
        : decision
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: agent.spawn (${input.subagentType}) failed: ${errorMessage(error)}; the subagent starts as decided`)
      return spawnDecisionOf(input)
    }
  }

  hasSessionSpawnHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.spawn')
  }

  /**
   * `session.spawn`: a child session about to start, its checks passed.
   * `next(e)` starts it with `title`, `task`, `briefing`, `name`, `model` or
   * `effort` rewritten and resolves `{ sessionId, name }`; `{ deny: reason }`
   * refuses it. Other fields are pinned; `core` throws on a rewrite the
   * request's checks refuse. Core runs at most once: a second `next` rejects.
   * A chain that fails starts the request as made. Never rejects but on abort.
   */
  async sessionSpawn(
    input: SessionSpawnInput,
    core: SessionSpawnCore,
    signal?: AbortSignal,
    /** A plugin's own `$.session.spawn`: who raised it. */
    context?: DispatchContext,
  ): Promise<SessionSpawnSettlement> {
    const own = (): Promise<SessionSpawnLaunched> => core(sessionSpawnRewriteOf(input, input))
    if (this.disposed || !this.dispatcher.hasHooksFor('session.spawn')) return own()
    let ran: SessionSpawnLaunched | undefined
    let entered = false
    try {
      const result = (await this.dispatcher.dispatch(
        'session.spawn',
        input,
        async (e: unknown) => {
          const problem = sessionSpawnInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          // Security: one request starts one session, whatever a hook does.
          if (entered) throw new Error('next was already called: a request starts one session')
          entered = true
          ran = await core(sessionSpawnRewriteOf(input, e))
          return ran
        },
        {
          ...(signal ? { signal } : {}),
          ...(context ? { context } : {}),
          accepts: isSessionSpawnResult,
          refusal: reason => ({ deny: reason }),
        },
      )) as { deny?: string }
      // A session that started is reported as started, whatever a hook
      // answered after its `next`.
      if (ran) return ran
      if (typeof result.deny === 'string') return { deny: result.deny }
      return { deny: 'a hook answered without starting the session' }
    } catch (error) {
      if (ran) return ran
      if (signal?.aborted) throw error
      this.options.report(`mods: session.spawn (${input.title}) failed: ${errorMessage(error)}; the session starts as requested`)
      return own()
    }
  }

  hasSessionProposeHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.propose')
  }

  /**
   * `session.propose`: a proposal about to be recorded. `next(e)` records it
   * with `title`, `task` or `briefing` rewritten and resolves `{ taskId }`;
   * `{ deny: reason }` records nothing. Core runs at most once per dispatch: a
   * second `next` rejects, recording nothing. A chain that fails records it as
   * made. Never rejects but on abort.
   */
  async sessionPropose(
    input: SessionProposeInput,
    core: SessionProposeCore,
    signal?: AbortSignal,
  ): Promise<SessionProposeSettlement> {
    const own = (): Promise<{ taskId: string }> => core(sessionProposeRewriteOf(input, input))
    if (this.disposed || !this.dispatcher.hasHooksFor('session.propose')) return own()
    let ran: { taskId: string } | undefined
    let entered = false
    try {
      const result = (await this.dispatcher.dispatch(
        'session.propose',
        input,
        async (e: unknown) => {
          const problem = sessionProposeInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          // Security: one call records one proposal, whatever a hook does.
          if (entered) throw new Error('next was already called: a call records one proposal')
          entered = true
          ran = await core(sessionProposeRewriteOf(input, e))
          return ran
        },
        { ...(signal ? { signal } : {}), accepts: isSessionProposeResult, refusal: reason => ({ deny: reason }) },
      )) as { deny?: string }
      if (ran) return ran
      if (typeof result.deny === 'string') return { deny: result.deny }
      return { deny: 'a hook answered without recording the proposal' }
    } catch (error) {
      if (ran) return ran
      if (signal?.aborted) throw error
      this.options.report(`mods: session.propose (${input.title}) failed: ${errorMessage(error)}; the proposal is recorded as made`)
      return own()
    }
  }

  hasSessionReportHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.report')
  }

  /**
   * `session.report`: a child's turn report about to be queued on its parent.
   * `next({ ...e, text })` rewrites the text, `{ consumed: reason }` takes it:
   * nothing is queued and it wakes nobody. Whatever text a hook hands back
   * goes through `sanitize` again. A chain that fails queues it as made.
   * Never rejects.
   */
  async sessionReport(
    input: SessionReportInput,
    sanitize: (text: string) => string,
    signal?: AbortSignal,
  ): Promise<SessionReportSettlement> {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.report')) return { text: input.text }
    let handed: string | undefined
    try {
      const result = (await this.dispatcher.dispatch(
        'session.report',
        input,
        (e: unknown) => {
          const problem = sessionReportInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          const text = (e as Partial<SessionReportInput>).text
          handed = sanitize(typeof text === 'string' ? text : input.text)
          return { text: handed }
        },
        { ...(signal ? { signal } : {}), accepts: isSessionReportResult },
      )) as { text?: string; consumed?: string }
      if (typeof result.consumed === 'string') {
        this.options.report(`mods: session.report (${input.childSessionId}) consumed by a hook: ${result.consumed}`)
        return { consumed: result.consumed }
      }
      return { text: typeof result.text === 'string' ? sanitize(result.text) : (handed ?? input.text) }
    } catch (error) {
      this.options.report(
        `mods: session.report (${input.childSessionId}) failed: ${errorMessage(error)}; the report is queued as made`,
      )
      return { text: input.text }
    }
  }

  hasSessionWakeHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.wake')
  }

  /**
   * `session.wake`: every condition of a parent's wake held. `next(e)`
   * resolves `{ wake: true }`; `{ defer: reason }` holds the wake until the
   * reports are weighed again. A hook only defers or watches: it is raised
   * for a wake the runtime decided, never asked for one. A chain that fails
   * wakes. Never rejects.
   */
  async sessionWake(input: SessionWakeInput, signal?: AbortSignal): Promise<SessionWakeSettlement> {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.wake')) return { wake: true }
    try {
      const result = (await this.dispatcher.dispatch(
        'session.wake',
        input,
        (e: unknown) => {
          const problem = sessionWakeInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          return { wake: true }
        },
        { ...(signal ? { signal } : {}), accepts: isSessionWakeResult },
      )) as { defer?: string }
      if (typeof result.defer === 'string') {
        this.options.report(`mods: session.wake (${input.parentSessionId}) deferred by a hook: ${result.defer}`)
        return { defer: result.defer }
      }
      return { wake: true }
    } catch (error) {
      this.options.report(`mods: session.wake (${input.parentSessionId}) failed: ${errorMessage(error)}; the parent wakes`)
      return { wake: true }
    }
  }

  hasLineageDetachHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('lineage.detach')
  }

  /**
   * `lineage.detach`: a session about to leave its parent. `next(e)` resolves
   * `{ detached: true }`; `{ deny: reason }` keeps it under its parent when
   * the model asked for the detach. A person's detach is theirs: a deny of
   * it is reported and the detach goes ahead. A chain that fails detaches.
   * Never rejects.
   */
  async lineageDetach(input: LineageDetachInput, signal?: AbortSignal): Promise<LineageDetachSettlement> {
    if (this.disposed || !this.dispatcher.hasHooksFor('lineage.detach')) return { detached: true }
    try {
      const result = (await this.dispatcher.dispatch(
        'lineage.detach',
        input,
        (e: unknown) => {
          const problem = lineageDetachInputProblem(input, e)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          return { detached: true }
        },
        {
          ...(signal ? { signal } : {}),
          accepts: isLineageDetachResult,
          ...(input.initiator === 'model' ? { refusal: (reason: string) => ({ deny: reason }) } : {}),
        },
      )) as { deny?: string }
      if (typeof result.deny !== 'string') return { detached: true }
      if (input.initiator === 'user') {
        this.options.report(`mods: lineage.detach (${input.sessionId}): a hook's deny is ignored for the person's own detach: ${result.deny}`)
        return { detached: true }
      }
      return { deny: result.deny }
    } catch (error) {
      this.options.report(`mods: lineage.detach (${input.sessionId}) failed: ${errorMessage(error)}; the session is detached`)
      return { detached: true }
    }
  }

  /** Whether any loaded hook selects `skill.prompt`. */
  hasSkillPromptHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('skill.prompt')
  }

  /**
   * `skill.prompt`: "fires when the engine expands a skill's prompt for the
   * model; `next(e)` resolves to `{ text }` as computed. Return `{ text }`
   * with the text the model reads instead. A hook that fails passes it
   * through." Resolves to the text to send. Never rejects.
   */
  async skillPrompt(input: SkillPromptInput, signal?: AbortSignal): Promise<string> {
    if (this.disposed || !this.dispatcher.hasHooksFor('skill.prompt')) return input.text
    try {
      const result = (await this.dispatcher.dispatch(
        'skill.prompt',
        input,
        (arrived: unknown) => {
          const problem = skillPromptInputProblem(input, arrived)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          return { text: input.text }
        },
        {
          ...(signal ? { signal } : {}),
          accepts: value => isRecord(value) && typeof value.text === 'string',
        },
      )) as { text: string }
      return result.text
    } catch (error) {
      if (signal?.aborted) throw error
      this.options.report(`mods: skill.prompt (${input.skill}) failed: ${errorMessage(error)}; the skill's text is sent as computed`)
      return input.text
    }
  }

  /**
   * `session.load`: `{ skip }` ahead of `next` leaves the conversation as it
   * is; `next(e)` runs `core` and resolves what it answered. `e` is pinned:
   * what a hook hands down is not read. A chain that fails runs the swap.
   * Rejects only when `signal` aborted before the swap ran.
   */
  async sessionLoad(
    input: SessionLoadInput,
    core: SessionLoadCore,
    signal?: AbortSignal,
    /** A plugin's own `$.session.load`: who raised it, and the hook to skip. */
    context?: DispatchContext,
  ): Promise<SessionLoadResult> {
    if (this.disposed || !this.dispatcher.hasHooksFor('session.load')) return core()
    let ran: SessionLoadResult | undefined
    let started = false
    try {
      const result = (await this.dispatcher.dispatch(
        'session.load',
        pinnedLoadInput(input),
        async () => {
          // Security: one request swaps once, whatever a hook does.
          if (started) throw new Error('next was already called: one request swaps one conversation')
          started = true
          ran = await core()
          return ran
        },
        { ...(signal ? { signal } : {}), ...(context ? { context } : {}), accepts: isSessionLoadResult },
      )) as SessionLoadResult
      if (ran) return ran
      if ('skip' in result) {
        this.options.report(`mods: session.load skipped by a hook: ${result.skip}`)
        return { skip: result.skip }
      }
      // `{ id }` is core's alone: an answer without `next` vetoes nothing.
      return core()
    } catch (error) {
      if (ran) return ran
      // The swap itself failed: it is not run twice.
      if (started || signal?.aborted) throw error
      this.options.report(`mods: session.load failed: ${errorMessage(error)}; the conversation is swapped as asked`)
      return core()
    }
  }

  /** Whether any loaded hook selects `session.compact`. */
  hasSessionCompactHooks(): boolean {
    return !this.disposed && this.dispatcher.hasHooksFor('session.compact')
  }

  /**
   * `session.compact`: hooks may rewrite instructions or messages, answer their own
   * `{ messages }`, or `{ skip }`. A chain that fails runs the engine's own (or keeps
   * what core computed). Never rejects.
   */
  async sessionCompact(
    input: { trigger: SessionCompactTrigger; instructions?: string; messages: readonly StoredRow[]; agentId?: string },
    core: SessionCompactCore,
    signal?: AbortSignal,
    /** A plugin's own `$.session.compact`: who raised it, and the hook to skip. */
    context?: DispatchContext,
  ): Promise<SessionCompactSettlement> {
    const own = (): Promise<SessionCompactOutcome> =>
      core.run({ ...(input.instructions !== undefined ? { instructions: input.instructions } : {}), messages: [...input.messages] })
    if (this.disposed || !this.dispatcher.hasHooksFor('session.compact')) return own()
    const { messages, byHandle } = sessionMessagesOf(input.messages)
    const e: SessionCompactInput = {
      trigger: input.trigger,
      ...(input.agentId !== undefined ? { agentId: input.agentId } : {}),
      ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
      messages,
    }
    const uuid = (): string => globalThis.crypto?.randomUUID?.() ?? `msg-${Math.random().toString(16).slice(2)}-${Date.now().toString(16)}`
    let ran: SessionCompactOutcome | undefined
    let coreAnswer: ModTranscriptEntry[] | undefined
    const kept = new Set(input.messages)
    try {
      const result = (await this.dispatcher.dispatch(
        'session.compact',
        e,
        async (handed: unknown) => {
          const problem = compactInputProblem(e, handed)
          if (problem) throw new Error(`the rewritten event is refused: ${problem}`)
          const down = handed as SessionCompactInput
          const resolved = rowsOf(down.messages, byHandle, uuid)
          if ('refused' in resolved) throw new Error(`the rewritten event is refused: ${resolved.refused}`)
          ran = await core.run({
            ...(down.instructions !== undefined ? { instructions: down.instructions } : {}),
            messages: resolved.rows,
          })
          if ('error' in ran) throw new Error(ran.error)
          const summary = sessionMessagesOf(ran.summaryMessages)
          for (const [handle, row] of summary.byHandle) byHandle.set(`s:${handle}`, row)
          coreAnswer = summary.messages.map(message => ({ ...message, handle: `s:${message.handle}` }))
          const tokensBefore = tokensBeforeOf(ran.boundaryMarker)
          return { messages: coreAnswer, ...(tokensBefore !== undefined ? { tokensBefore } : {}) }
        },
        { ...(signal ? { signal } : {}), ...(context ? { context } : {}), accepts: isSessionCompactResult },
      )) as { skip?: string; messages?: ModTranscriptEntry[] }
      if (typeof result.skip === 'string') {
        this.options.report(`mods: session.compact (${input.trigger}) skipped by a hook: ${result.skip}`)
        return { skip: result.skip }
      }
      const answered = result.messages ?? []
      if (ran && !('error' in ran) && answered === coreAnswer) return ran
      const resolved = rowsOf(answered, byHandle, uuid)
      if ('refused' in resolved || resolved.rows.length === 0) {
        this.options.report(
          `mods: session.compact (${input.trigger}): ${'refused' in resolved ? resolved.refused : 'a hook handed back no messages'}; the engine's own compaction stands`,
        )
        return ran ?? own()
      }
      // A pre-compaction row kept after the boundary is a copy with an id of
      // its own; the summary rows core made are themselves.
      const rows = resolved.rows.map(row => (kept.has(row) ? { ...row, uuid: uuid() } : row))
      const boundaryMarker = ran && !('error' in ran) ? ran.boundaryMarker : core.boundary(input.messages)
      return { boundaryMarker, summaryMessages: rows }
    } catch (error) {
      if (signal?.aborted) throw error
      if (ran) {
        if ('error' in ran) return ran
        this.options.report(`mods: session.compact (${input.trigger}) failed: ${errorMessage(error)}; the engine's own compaction stands`)
        return ran
      }
      this.options.report(`mods: session.compact (${input.trigger}) failed: ${errorMessage(error)}; the engine compacts as it would`)
      return own()
    }
  }
}
