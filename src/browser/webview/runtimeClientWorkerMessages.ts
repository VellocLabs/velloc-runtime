import type { Message } from '../../runtime/RuntimeTypes'
import { SESSION_OPEN_FORBIDDEN } from '../runtimeClient/workerTransportOverConnection'
import {
  getBootDiagnosticTraceId,
  installSessionTracer,
} from '../../utils/sessionTrace'
import { isTraceLogUrlFlagEnabled } from '../../utils/traceLogGate'
import { TRANSCRIPT_READ_FAILED } from '../worker/workerProtocol'
import type { BrowserRuntimeClient } from './BrowserRuntimeClient'
import { endsOpen } from './browserRuntimeClientState'
import type { BrowserWorkerClientInboundMessage } from './sharedWorkerTransport'
import { routeWorkerDebugLog } from './workerDebugLog'

/** How many transcript reads in a row may fail before the page shows the error. */
const TRANSCRIPT_READ_ATTEMPTS = 3

/**
 * Reads the transcript unless a read is under way or has failed for good: the answers go to every client
 * of the session, and two of them must not keep each other reading.
 */
function readOnce(client: BrowserRuntimeClient): void {
  if (client.isReadingTranscript() || client.state.transcriptReadError) return
  void client.requestMessages()
}

/** Whether `message` shows that the runtime has acted on the page's last send. */
function answersSend(message: BrowserWorkerClientInboundMessage): boolean {
  switch (message.type) {
    case 'worker.stream':
    case 'worker.streamGap':
    case 'worker.completed':
      return true
    case 'worker.error':
      return message.payload?.code !== TRANSCRIPT_READ_FAILED
    case 'worker.uiReady':
    case 'worker.ready':
    case 'worker.state':
      return message.payload.isBusy
    default:
      return false
  }
}

/**
 * Applies one inbound worker message to its session client: state, waiters,
 * the parked-input tracker and the detail caches. Hot: every stream event
 * passes through here.
 */
export async function handleWorkerMessage(
  client: BrowserRuntimeClient,
  message: BrowserWorkerClientInboundMessage,
): Promise<void> {
  if (answersSend(message)) client.parkedInput.noteTurnStartAnswered()
  switch (message.type) {
    case 'worker.pendingMessageUpdated':
    case 'worker.injectMessagesUpdated':
    case 'worker.injectMessagesLanded':
    case 'worker.injectMessageRemoved':
    case 'worker.injectMessagesCleared':
    case 'worker.promptReturned':
    case 'worker.pendingMessageCleared':
      client.parkedInput.handleMessage(message)
      return

    case 'worker.uiReady': {
      // UI-ready split: provisional boot snapshot — the persisted
      // transcript is read (the worker pushes it as `worker.messages`
      // right behind this event; do NOT requestMessages here, the pull
      // route parks on init), but MCP connect + engine build are still
      // running. Render now; `worker.ready` follows as the commit barrier.
      // A real (initialized) snapshot always wins — ignore a stale replay.
      if (client.state.snapshot?.initialized) return
      client.state = {
        ...client.state,
        status: message.payload.isBusy ? 'submitting' : 'ready',
        snapshot: message.payload,
        openFailed: false,
      }
      // start()/reinit callers unblock here — the session is renderable
      // and a submit is safe (it parks worker-side until the engine
      // lands). The boot startSpan stays open: it measures to the REAL
      // worker.ready.
      client.resolveReadyWaiters(message.payload)
      client.emitState()
      return
    }

    case 'worker.ready': {
      // Boot narration — opt-in via the debug URL flags, like the
      // `[NexusTrace][GuestBoot]` lines in nexusBoot.
      if (isTraceLogUrlFlagEnabled()) {
        console.info('[HostedToolsWorker] ready', {
          toolCount: message.payload.toolNames.length,
          toolNames: message.payload.toolNames,
        })
      }
      const tracer = installSessionTracer({ context: 'ui' })
      if (client.startSpan) {
        tracer.event('ui.worker.ready.recv', {
          traceId: client.startSpan.traceId,
          parentSpanId: client.startSpan.spanId,
          attrs: {
            sessionId: client.initPayload.sessionId,
            messageCount: message.payload.messageCount,
          },
        })
        client.startSpan.end({
          messageCount: message.payload.messageCount,
        })
        client.startSpan = null
      } else {
        tracer.event('ui.worker.ready.recv', {
          attrs: {
            sessionId: client.initPayload.sessionId,
            messageCount: message.payload.messageCount,
          },
        })
      }
      // The session-switch flow is over — clear the tracer's
      // currentTraceContext so subsequent React commits + state
      // updates (typing in the composer, idle re-renders) don't
      // pile into this trace and inflate it indefinitely.
      tracer.setCurrentTraceContext(undefined)
      // Derive status from the snapshot's isBusy, exactly like the
      // `worker.state` handler. A re-attach to a session whose worker is
      // STILL running (the SharedWorker reuse branch replies `worker.ready`
      // with a live snapshot where isBusy===true) must surface as
      // 'submitting' — hardcoding 'ready' here made the composer editable
      // for an in-flight turn after an LRU eviction + switch-back.
      client.state = {
        ...client.state,
        status: message.payload.isBusy ? 'submitting' : 'ready',
        snapshot: message.payload,
        openFailed: false,
      }
      client.resolveReadyWaiters(message.payload)
      client.emitState()
      if (client.catchUpPullPending) {
        client.catchUpPullPending = false
        void client.requestMessages()
      }
      return
    }

    case 'worker.stream':
      client.state = {
        ...client.state,
        status: 'submitting',
        liveEvents: [...client.state.liveEvents, message.payload.event],
      }
      client.cachedExternalState = null
      client.emitStreamState()
      return

    case 'worker.streamGap': {
      // A stream with a hole cannot be rebuilt (a missing
      // `content_block_start` misplaces every later delta), so the current
      // turn's partial events go. Events before `liveEventsTurnStart` belong
      // to finished turns and stay until their reconcile lands; the bubble
      // stays too. The in-flight message reappears when it persists.
      const turnStart = client.state.liveEventsTurnStart ?? 0
      if (client.state.liveEvents.length <= turnStart) return
      client.state = {
        ...client.state,
        liveEvents: client.state.liveEvents.slice(0, turnStart),
      }
      client.emitState()
      return
    }

    case 'worker.completed':
      // Keep pendingPrompt / pendingPromptId populated until the next
      // worker.messages fills in the persisted transcript. Clearing them
      // here would briefly strip the turn anchor used by the adapter to
      // mint stable assistant-message ids, which would remount the live
      // assistant component mid-transition (visible as a conversation-wide
      // flash once a TodoWrite plan finishes).
      client.state = {
        ...client.state,
        status: 'ready',
        snapshot: {
          ...message.payload,
          isBusy: false,
        },
      }
      client.emitState()
      void client.requestMessages()
      return

    case 'worker.state':
      if (!message.payload.isBusy && !message.payload.isStopping) {
        client.interruptRequested = false
      }
      // A session that did not open still answers with its bare state, which is no sign of an open.
      // Only whether a turn runs is taken from it.
      if (client.state.openFailed && !message.payload.initialized && !message.payload.uiReady) {
        const { isBusy, isStopping } = message.payload
        const { snapshot } = client.state
        client.resolveStateWaiters(message.payload)
        if (snapshot && (snapshot.isBusy !== isBusy || snapshot.isStopping !== isStopping)) {
          client.state = { ...client.state, snapshot: { ...snapshot, isBusy, isStopping } }
          client.emitState()
        }
        return
      }
      client.state = {
        ...client.state,
        openFailed: false,
        snapshot: message.payload,
        status: message.payload.isBusy ? 'submitting' : 'ready',
        ...client.parkedInput.restoreParkedInputFromSnapshot(message.payload),
      }
      client.resolveStateWaiters(message.payload)
      client.emitState()
      return

    case 'worker.messages': {
      const sinceOrdinal = message.payload.sinceOrdinal
      const isDelta =
        sinceOrdinal !== undefined && sinceOrdinal > 0
      // Rows past a gap are not the conversation: another client's read, answered to all.
      if (isDelta && sinceOrdinal > client.state.transcriptMessages.length) {
        readOnce(client)
        return
      }
      client.failedTranscriptReads = 0
      if (client.state.transcriptReadError) {
        const isReadError = client.state.lastError?.code === TRANSCRIPT_READ_FAILED
        client.state = {
          ...client.state,
          transcriptReadError: null,
          ...(isReadError ? { lastError: null } : {}),
          ...(isReadError && client.state.status === 'error' ? { status: 'ready' as const } : {}),
        }
      }
      let mergedMessages: Message[]
      if (isDelta) {
        const existing = client.state.transcriptMessages
        mergedMessages =
          sinceOrdinal >= existing.length
            ? [...existing, ...message.payload.messages]
            : [
                ...existing.slice(0, sinceOrdinal),
                ...message.payload.messages,
              ]
      } else {
        mergedMessages = message.payload.messages
      }
      // Diagnostic: emit tracer event so transcriptMessages
      // arrival shows up alongside other boot.* events in the
      // single boot diagnostic trace the user copies from the
      // overlay.
      installSessionTracer({ context: 'ui' }).event(
        'boot.workerMessages.received',
        {
          traceId: getBootDiagnosticTraceId(),
          attrs: {
            sessionId: client.initPayload.sessionId,
            sinceOrdinal: sinceOrdinal ?? null,
            incoming: message.payload.messages.length,
            merged: mergedMessages.length,
          },
        },
      )
      // Boot instrumentation. First-ever workerMessages arrival is one
      // of the key sub-phase boundaries inside ms_react_mount_to_ready
      // — captured here so the boot.guestReady.signaled event can
      // attribute time across snapshot-arrived → messages-arrived →
      // transcript-merged → assistant-ui-rendered.
      const bootMarks = (globalThis as {
        __nexusBootMarks?: Record<string, number>
      }).__nexusBootMarks ?? {}
      if (bootMarks.firstWorkerMessagesReceivedMs == null) {
        bootMarks.firstWorkerMessagesReceivedMs = Date.now()
        ;(globalThis as {
          __nexusBootMarks?: Record<string, number>
        }).__nexusBootMarks = bootMarks
      }
      client.lastKnownOrdinal = mergedMessages.length
      if (client.catchUpPullPending && !isDelta) {
        client.catchUpPullPending = false
        void client.requestMessages()
      }
      // Preserve the in-flight turn's pending prompt + live stream while a
      // turn is still live (`submitting`) OR has just failed (`error`): in
      // both cases the reconcile fetch must not blank the partial content
      // the user is looking at. Any other state (idle/ready) clears them,
      // but for the bubble of a send the runtime has not acted on yet.
      const turnLive =
        client.state.status === 'submitting' || client.state.status === 'error'
      // Drop the bubble once the transcript carries the persisted message, whatever the status:
      // `pendingPrompt !== null` also feeds the composer's busy gate.
      const bubblePersisted =
        client.state.pendingPromptId !== null &&
        mergedMessages.some(
          m => (m as { uuid?: string }).uuid === client.state.pendingPromptId,
        )
      const keepBubble =
        (turnLive || client.parkedInput.isTurnStartUnanswered(client.state.pendingPromptId)) && !bubblePersisted
      client.parkedInput.forgetTurnStartSend(mergedMessages)
      // Pre-split live events (a finished turn kept on screen only until
      // its reconcile landed — see `liveEventsTurnStart`) are persisted by
      // construction (the engine persists each message BEFORE yielding it),
      // so this fetch carries them; drop them or they'd render a second
      // time after the transcript copy.
      const liveTurnStart = client.state.liveEventsTurnStart ?? 0
      const keptLiveEvents = !turnLive
        ? []
        : liveTurnStart > 0
          ? client.state.liveEvents.slice(liveTurnStart)
          : client.state.liveEvents
      client.state = {
        ...client.state,
        transcriptMessages: mergedMessages,
        liveEvents: keptLiveEvents,
        liveEventsTurnStart: 0,
        // The pre-split bubble's persisted copy has been in the engine's
        // list since its turn STARTED — long before the consume that armed
        // this slot — so this fetch (or an earlier one already merged)
        // carries it. Drop the optimistic copy alongside the pre-split
        // events it belongs with.
        preSplitPrompt: null,
        preSplitPromptId: null,
        pendingPrompt: keepBubble ? client.state.pendingPrompt : null,
        pendingPromptId: keepBubble ? client.state.pendingPromptId : null,
        injectBubbles: client.parkedInput.pruneInjectBubbles(
          client.state.injectBubbles ?? [],
          mergedMessages,
        ),
      }
      client.resolveMessagesWaiters(mergedMessages)
      client.emitState()
      return
    }

    case 'worker.toolCallDetail':
      client.detailRequests?.resolveToolCallDetailWaiters(
        message.payload.toolCallId,
        message.payload.detail,
      )
      return

    case 'worker.turnDiffHistory':
      // History changed → any cached per-turn detail may be stale (the
      // current turn can grow); drop it so the next expand re-fetches.
      client.detailRequests?.clearTurnDiffDetailCache()
      client.state = {
        ...client.state,
        turnDiffHistory: message.payload.turns,
      }
      client.emitState()
      return

    case 'worker.agentChanges':
      client.state = { ...client.state, agentChanges: message.payload.agents }
      client.emitState()
      return

    case 'worker.sessionChangeFigures':
      client.state = {
        ...client.state,
        sessionChangeFigures: message.payload.figures,
      }
      client.emitState()
      return

    case 'worker.turnDiffDetail':
      client.detailRequests?.resolveTurnDiffDetailWaiters(
        message.payload.turnIndex,
        message.payload.files,
      )
      return

    case 'worker.skillBody':
      client.detailRequests?.resolveSkillBodyWaiters(
        message.payload.name,
        message.payload.result,
      )
      return

    case 'worker.contextPanel':
      client.detailRequests?.resolveContextPanelWaiter(
        message.payload.requestId,
        message.payload.figures,
      )
      return

    case 'worker.debugLog':
      routeWorkerDebugLog(message.payload)
      return

    case 'worker.error':
      // The manager refused worker.init because this session's persisted
      // marker says shutdown — the boot-active shutdown tab. Degrade to the
      // read-only transcript load instead of an error banner. Same for a
      // connection whose grant cannot open a session (an `observe` client):
      // it can read the transcript, and waiting for a snapshot would pin the
      // boot splash forever.
      if (
        message.payload?.code === 'session_shutdown' ||
        message.payload?.code === SESSION_OPEN_FORBIDDEN
      ) {
        client.shutdownInitRefused = true
        const waiters = [...client.shutdownWaiters]
        client.shutdownWaiters = []
        for (const w of waiters) w()
        return
      }
      // Only the read failed: a turn in flight goes on.
      if (message.payload?.code === TRANSCRIPT_READ_FAILED) {
        // Another client's read, answered to all, or one the connection asked for.
        if (!client.isReadingTranscript()) {
          readOnce(client)
          return
        }
        client.failedTranscriptReads += 1
        if (client.failedTranscriptReads < TRANSCRIPT_READ_ATTEMPTS) {
          void client.requestMessages()
          return
        }
        const { status, lastError, snapshot } = client.state
        client.state = {
          ...client.state,
          status: status === 'submitting' || !snapshot ? status : 'error',
          // A failed turn's own error stays the one shown.
          lastError: status === 'error' && lastError ? lastError : message.payload,
          transcriptReadError: message.payload,
        }
        client.resolveMessagesWaiters(client.state.transcriptMessages)
        client.emitState()
        return
      }
      client.state = {
        ...client.state,
        status: 'error',
        lastError: message.payload,
        openFailed: client.state.openFailed ||
          ((message.payload?.isOpen === true || endsOpen(message.payload?.code)) && !client.state.snapshot?.initialized),
        // Preserve pendingPrompt + liveEvents: the failed turn's partial
        // content (user message, streamed assistant text, tool calls) must
        // stay visible alongside the error banner. Clearing them here made
        // the entire current turn vanish from the thread (the user saw only
        // the previous conversation). The pendingPrompt dedup guard in
        // combineThreadMessages prevents a double-render if the engine also
        // persisted the prompt before failing.
      }
      client.emitState()
      // Reconcile the transcript after a failed turn too: the engine may already hold the user
      // message, and an empty thread with messageCount > 0 would wedge the loading skeleton.
      void client.requestMessages()
      return
  }
}
