import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { afterFrameDrawn } from './afterFrameDrawn'
import { useConversationLayoutQuiet } from './conversationLayoutQuiet'
import { loadingSkeletonState, subscribeLoadingSkeleton } from './loadingSkeletonPresence'
import type { BrowserRuntimeClientState } from './BrowserRuntimeClient'
import type { LocalSessionEntry } from './useSessionManager'
import { signalFirstScreen } from '../boot/firstScreenSignal'
import { shouldDismissBootWelcome } from './assistantUiAdapter'
import { REVEAL_SETTLE_CAP_MS } from './revealSettle'
import { getBootDiagnosticTraceId, installSessionTracer } from '../../utils/sessionTrace'

/**
 * How long the ready signal waits for the shown session once the page is connected to the runtime.
 * After it the app opens, and the session's own place shows its loading or error view.
 */
export const SESSION_WAIT_LIMIT_MS = 25_000

export type GuestReadySignalInput = {
  activeState: BrowserRuntimeClientState
  threadWelcomeUnmounted: boolean
  bodyHydrated: boolean
  activeSessionId: string
  sessions: readonly LocalSessionEntry[]
  /** The runtime has answered with its session list: only the shown session is still missing. */
  runtimeConnected: boolean
  /** The frame has its first values (`revealSettled`). */
  frameSettled: boolean
  onGuestFullyReady?: () => void
}

// Contract: calls `onGuestFullyReady` at most once per mount, after the shown session's content has
// painted and the frame has settled, or `REVEAL_SETTLE_CAP_MS` after the content without it,
// or `SESSION_WAIT_LIMIT_MS` after `runtimeConnected` or the session's error, whatever the session's state;
// then once `afterFrameDrawn` ends its wait: a frame holding that content is drawn, its cap passes,
// or the page is hidden.
export function useGuestReadySignal({
  activeState,
  threadWelcomeUnmounted,
  bodyHydrated,
  activeSessionId,
  sessions,
  runtimeConnected,
  frameSettled,
  onGuestFullyReady,
}: GuestReadySignalInput): void {
  const guestReadyFiredRef = useRef(false)
  // The callback current when the drawn frame comes, and the wait to drop on unmount.
  const onReadyRef = useRef(onGuestFullyReady)
  useLayoutEffect(() => {
    onReadyRef.current = onGuestFullyReady
  })
  const cancelFrameWaitRef = useRef<(() => void) | null>(null)
  useEffect(() => () => cancelFrameWaitRef.current?.(), [])
  const [settleWaitOver, setSettleWaitOver] = useState(false)
  // The status / snapshot preconditions belong to `shouldDismissBootWelcome` alone.
  const sessionShown = shouldDismissBootWelcome(activeState, {
    threadWelcomeUnmounted,
    bodyHydrated,
  })
  const [sessionWaitOver, setSessionWaitOver] = useState(false)
  // A connection lost before its first list leaves only the session's error to count from.
  const waitingForSession =
    (runtimeConnected || activeState.status === 'error') && !sessionShown && !sessionWaitOver
  useEffect(() => {
    if (!waitingForSession || guestReadyFiredRef.current) return
    const timer = setTimeout(() => setSessionWaitOver(true), SESSION_WAIT_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [waitingForSession])
  const contentShown = sessionShown || sessionWaitOver
  // A conversation back on its loading page after it first showed is not content to hand over
  // to: the capped wait below also waits for that page to go.
  const skeletonNow = useSyncExternalStore(subscribeLoadingSkeleton, () =>
    loadingSkeletonState(activeSessionId),
  )
  // The conversation lays out and scrolls into place after its first message paints.
  const layoutQuiet = useConversationLayoutQuiet(contentShown && skeletonNow !== true, activeSessionId)
  const waitingForFrame =
    contentShown && !sessionWaitOver &&
    !(frameSettled && layoutQuiet && skeletonNow !== true) && !settleWaitOver
  useEffect(() => {
    if (!waitingForFrame || guestReadyFiredRef.current) return
    const timer = setTimeout(() => setSettleWaitOver(true), REVEAL_SETTLE_CAP_MS)
    return () => clearTimeout(timer)
  }, [waitingForFrame])
  useEffect(() => {
    if (guestReadyFiredRef.current) return
    if (!contentShown || waitingForFrame) return

    guestReadyFiredRef.current = true
    if (sessionWaitOver) {
      console.warn(`[boot] opened without the shown session after ${SESSION_WAIT_LIMIT_MS} ms: ${activeSessionId} is ${activeState.status}`)
    }
    if (typeof window !== 'undefined') signalFirstScreen(window)
    // E2e seam (a one-shot global write): record the active session's state at the instant
    // the host boot splash is dismissed, read after the boot completes.
    ;(globalThis as { __NEXUS_E2E_BOOT_DISMISS__?: unknown }).__NEXUS_E2E_BOOT_DISMISS__ = {
      status: activeState.status,
      initialized: activeState.snapshot?.initialized ?? null,
      // UI-ready split: with the provisional dismiss the snapshot at hand-off
      // is EXPECTED to be uninitialized-but-uiReady (the MCP connect + engine
      // build are still running). The e2e asserts initialized OR uiReady —
      // never the bare pre-runtime snapshot.
      uiReady: activeState.snapshot?.uiReady ?? null,
      messageCount: activeState.snapshot?.messageCount ?? null,
      transcriptLength: activeState.transcriptMessages.length,
      threadWelcomeUnmounted,
      bodyHydrated,
      frameSettled,
      layoutQuiet,
      sessionWaitOver,
    }
    // Boot instrumentation: absolute marks from earlier layers (C++ and JS) combined into
    // per-transition sub-deltas in one trace event.
    const marks = (globalThis as { __nexusBootMarks?: Record<string, number> })
      .__nexusBootMarks ?? {}
    const signalAtMs = Date.now()
    const cppStart = marks.nexusViewContainerFirstCreatedMs ?? null
    const cppLoadUrl = marks.loadInitialUrlReturnedMs ?? null
    const cppGlicNav = marks.glicNavigationCommittedMs ?? null
    // chrome://glic intermediate marks, passed via URL search params on the webview navigation.
    const glicMainStarted = marks.glicMainStartedMs ?? null
    const webviewSrcSet = marks.webviewSrcSetMs ?? null
    const html = marks.htmlParsedMs ?? null
    const dcl = marks.domContentLoadedMs ?? null
    const reactModule = marks.reactModuleStartMs ?? null
    const transportReady = marks.transportReadyMs ?? null
    const reactImported = marks.reactImportResolvedMs ?? null
    const reactDomImported = marks.reactDomImportResolvedMs ?? null
    const createRootDone = marks.createRootDoneMs ?? null
    const shellImported = marks.shellImportResolvedMs ?? null
    const renderStart = marks.renderCallStartMs ?? null
    const renderReturned = marks.renderCallReturnedMs ?? null
    const twMount = marks.threadWelcomeMountedMs ?? null
    const snapshotReady = marks.workerSnapshotReadyMs ?? null
    const firstMsgs = marks.firstWorkerMessagesReceivedMs ?? null
    const transcriptMerged = marks.transcriptMergedMs ?? null
    // When the conversation first replaced the loading skeleton of an attached
    // session; threadWelcomeFirstUnmountedMs also catches the transient unmount
    // before the snapshot is loaded.
    const twUnmount = marks.threadWelcomeRealUnmountedMs ?? null
    // Keep the "first" unmount available for diagnostic purposes (so we
    // can see if the transient unmount happened at all and when).
    const twFirstUnmount = marks.threadWelcomeFirstUnmountedMs ?? null
    // Direction B3: subdivide ms_merged_to_unmount (~1087 ms) across
    // assistant-ui's render pipeline. Marks captured in:
    //   AssistantUiThread.tsx (useMemo for `messages`)
    //   components/assistant-ui/thread.tsx (Thread + first-message useEffect)
    const transcriptConvertStart = marks.transcriptConvertStartMs ?? null
    const transcriptConvertEnd = marks.transcriptConvertEndMs ?? null
    const transcriptConvertResultLength =
      marks.transcriptConvertResultLength ?? null
    const auiThreadFirstCommit = marks.auiThreadFirstCommitMs ?? null
    const auiThreadCommitCount = marks.auiThreadCommitCount ?? null
    const firstMessageRenderProp = marks.firstMessageRenderPropMs ?? null
    const lastMessageRenderProp = marks.lastMessageRenderPropMs ?? null
    const firstMessageMounted = marks.firstMessageMountedMs ?? null
    const firstMessageRole =
      (marks as { firstMessageMountedRole?: string })
        .firstMessageMountedRole ?? null
    const delta = (a: number | null, b: number | null) =>
      a != null && b != null ? a - b : null
    installSessionTracer({ context: 'ui' }).event('boot.guestReady.signaled', {
      traceId: getBootDiagnosticTraceId(),
      attrs: {
        sessionId: activeSessionId,
        sessionsCount: sessions.length,
        transcriptLength: activeState.transcriptMessages.length,
        threadWelcomeUnmounted,
        snapshotMessageCount: activeState.snapshot?.messageCount ?? null,
        // Absolute marks (ms since Unix epoch).
        nexusViewContainerFirstCreatedMs: cppStart,
        loadInitialUrlReturnedMs: cppLoadUrl,
        glicNavigationCommittedMs: cppGlicNav,
        glicMainStartedMs: glicMainStarted,
        webviewSrcSetMs: webviewSrcSet,
        htmlParsedMs: html,
        domContentLoadedMs: dcl,
        reactModuleStartMs: reactModule,
        transportReadyMs: transportReady,
        reactImportResolvedMs: reactImported,
        reactDomImportResolvedMs: reactDomImported,
        createRootDoneMs: createRootDone,
        shellImportResolvedMs: shellImported,
        renderCallStartMs: renderStart,
        renderCallReturnedMs: renderReturned,
        threadWelcomeMountedMs: twMount,
        workerSnapshotReadyMs: snapshotReady,
        firstWorkerMessagesReceivedMs: firstMsgs,
        transcriptMergedMs: transcriptMerged,
        threadWelcomeRealUnmountedMs: twUnmount,
        threadWelcomeFirstUnmountedMs: twFirstUnmount,
        // Direction B3 absolute marks.
        transcriptConvertStartMs: transcriptConvertStart,
        transcriptConvertEndMs: transcriptConvertEnd,
        transcriptConvertResultLength,
        auiThreadFirstCommitMs: auiThreadFirstCommit,
        auiThreadCommitCount,
        firstMessageRenderPropMs: firstMessageRenderProp,
        lastMessageRenderPropMs: lastMessageRenderProp,
        firstMessageMountedMs: firstMessageMounted,
        firstMessageRole,
        signalAtMs,
        bootTimingsRoundTripMs: marks.bootTimingsRoundTripMs ?? null,
        // Macro deltas — same as before, for at-a-glance.
        ms_pre_react_layer: delta(html, cppStart),
        ms_bundle_parse: delta(reactModule, html),
        ms_react_init: delta(transportReady, reactModule),
        ms_react_mount_to_ready: delta(signalAtMs, transportReady),
        ms_total_observable_boot: delta(signalAtMs, cppStart),
        // Fine-grained sub-deltas (pre-React layer).
        ms_cpp_setup: delta(cppLoadUrl, cppStart),
        ms_glic_load: delta(cppGlicNav, cppLoadUrl),
        ms_inner_webview_spawn_and_fetch: delta(html, cppGlicNav),
        // Subdivide ms_inner_webview_spawn_and_fetch: glic page parse + script start; glic JS
        // top-level work before navigating; Chromium guest spawn + Vite serve.
        ms_glic_committed_to_main_script:
          delta(glicMainStarted, cppGlicNav),
        ms_main_script_to_webview_src:
          delta(webviewSrcSet, glicMainStarted),
        ms_webview_src_to_html_parsed:
          delta(html, webviewSrcSet),
        ms_html_parse_to_module: delta(reactModule, html),
        ms_module_to_dcl: delta(dcl, reactModule),
        // Fine-grained sub-deltas — Direction B (React mount → ready).
        ms_mount_to_first_paint: delta(twMount, transportReady),
        // Sub-deltas inside ms_mount_to_first_paint (5 segments):
        ms_transport_to_react_import:
          delta(reactImported, transportReady),
        ms_react_to_reactdom_import:
          delta(reactDomImported, reactImported),
        ms_reactdom_to_create_root:
          delta(createRootDone, reactDomImported),
        ms_create_root_to_shell_import:
          delta(shellImported, createRootDone),
        ms_shell_import_to_render_start:
          delta(renderStart, shellImported),
        ms_render_call_duration:
          delta(renderReturned, renderStart),
        ms_render_returned_to_first_paint:
          delta(twMount, renderReturned),
        ms_first_paint_to_snapshot: delta(snapshotReady, twMount),
        ms_snapshot_to_messages: delta(firstMsgs, snapshotReady),
        ms_messages_to_merged: delta(transcriptMerged, firstMsgs),
        ms_merged_to_unmount: delta(twUnmount, transcriptMerged),
        ms_unmount_to_signal: delta(signalAtMs, twUnmount),
        // Direction B3 — subdivide ms_merged_to_unmount across assistant-ui's
        // pipeline. Note: transcriptConvertStartMs is captured during render
        // (inside useMemo), while transcriptMergedMs is captured in a useEffect
        // AFTER the commit that produced the merged transcript — so
        // ms_merged_to_convert_start can be NEGATIVE (convert ran first within
        // the same render cycle) by ~ a few ms. That's expected; the absolute
        // value is the post-commit→post-effect lag for that render cycle.
        ms_merged_to_convert_start:
          delta(transcriptConvertStart, transcriptMerged),
        ms_convert_duration:
          delta(transcriptConvertEnd, transcriptConvertStart),
        ms_convert_to_aui_committed:
          delta(auiThreadFirstCommit, transcriptConvertEnd),
        ms_aui_committed_to_first_message:
          delta(firstMessageMounted, auiThreadFirstCommit),
        // Inside ms_aui_committed_to_first_message: split into the gap
        // assistant-ui takes to start iterating its message list (store
        // propagation + render kickoff), the iteration time itself
        // (rendering 65 message subtrees), and the post-iteration
        // commit + paint + effect-queue tail.
        ms_aui_committed_to_render_prop:
          delta(firstMessageRenderProp, auiThreadFirstCommit),
        ms_render_prop_iteration:
          delta(lastMessageRenderProp, firstMessageRenderProp),
        ms_render_prop_to_first_message_mount:
          delta(firstMessageMounted, lastMessageRenderProp),
        ms_first_message_to_unmount:
          delta(twUnmount, firstMessageMounted),
      },
    })
    // The hand-over shows the page as drawn, so the frame with this content must be drawn first.
    cancelFrameWaitRef.current = afterFrameDrawn(end => {
      // E2e seam: what let the hand-over go: a drawn frame, the cap, or a hidden page.
      const seam = (globalThis as { __NEXUS_E2E_BOOT_DISMISS__?: Record<string, unknown> })
        .__NEXUS_E2E_BOOT_DISMISS__
      if (seam) seam.handOverAfter = end
      onReadyRef.current?.()
    })
  }, [
    sessions.length,
    activeState.status,
    activeState.snapshot,
    activeState.transcriptMessages.length,
    activeSessionId,
    threadWelcomeUnmounted,
    bodyHydrated,
    contentShown,
    waitingForFrame,
    frameSettled,
    sessionWaitOver,
    onGuestFullyReady,
  ])
  // E2e seam: the session the page opened without has come, so a test may act on it.
  useEffect(() => {
    const seam = (globalThis as { __NEXUS_E2E_BOOT_DISMISS__?: Record<string, unknown> }).__NEXUS_E2E_BOOT_DISMISS__
    if (sessionWaitOver && sessionShown && seam) seam.sessionCameLate = true
  }, [sessionWaitOver, sessionShown])
}
