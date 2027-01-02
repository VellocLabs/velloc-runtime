// Teammates, child sessions, proposals, chapters and the session family of the session manager.
import { snapshotNeedsAnswer, snapshotTakesNoTurn } from '../../utils/sessionNeedsAnswer'
import { SUBMIT_PRIORITY } from './submitPriority'
import {
  setParentSelectionGetter,
  setParentPermissionModeGetter,
} from '../../sessions/childSessionSpawner'
import { ProposalBoard, notifyProposalsChanged } from '../../sessions/proposalBoard'
import { ChapterBook, notifyChaptersChanged } from '../../sessions/chapterBook'
import { setSessionEnvironmentReader } from '../../sessions/sessionEnvironment'
import { joinRuntimePath } from '../../utils/runtimePaths'
import type { SessionWorkerInboundMessage } from './sharedWorkerProtocol'
import type { BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import { coerceSessionMode, type SessionMode } from '../../permissions/sessionModes'
import { setSubAgentSpawner, type SubAgentSpawnParams } from '../../team/subAgentSpawner'
import { setSubAgentController } from '../../team/subAgentController'
import { setTeamMessenger } from '../../team/teamMessenger'
import { TeamCoordinator } from './TeamCoordinator'
import { ChildSessionCoordinator } from './ChildSessionCoordinator'
import { SessionFamilyCoordinator } from './SessionFamilyCoordinator'
import { modSlotFor } from '../../mods/modSlotRegistry'
import { isSubAgentSessionId } from './taskProjection'
import type { SharedWorkerSessionManager } from './SharedWorkerSessionManager'

export function createTeams(manager: SharedWorkerSessionManager): TeamCoordinator {
  return new TeamCoordinator({
    getInitTemplate: () => manager.lastInitTemplate,
    prepareWorkerStorage: (sessionId, payload, spawnerSessionId) =>
      manager.storageCoordinator.prepareWorkerStorage(
        sessionId,
        payload,
        spawnerSessionId,
      ),
    createWorker: (sessionId, backend) =>
      manager.workerFactory.create(sessionId, backend),
    registerSessionEntry: (sessionId, worker, instanceId, identity) => {
      manager.registerSessionEntry(sessionId, {
        worker,
        instanceId,
        background: true,
        // Carried from the spawn, not left to the persisted summary:
        // the sidebar filter and the tab strip both key on
        // `spawnerSessionId` and read the LIVE entry first, so without
        // this the child shows up as an ordinary top-level thread with
        // no tab until (or unless) an fs-summary refresh lands.
        ...(identity.spawnerSessionId
          ? { spawnerSessionId: identity.spawnerSessionId }
          : {}),
        teammateName: identity.teammateName,
        ...(identity.templateType
          ? { templateType: identity.templateType }
          : {}),
        ...(identity.projectRoot
          ? { projectRoot: identity.projectRoot }
          : {}),
        ...(identity.scratchpadSessionId ? { scratchpadSessionId: identity.scratchpadSessionId } : {}),
      })
    },
    getSessionWorker: sessionId => manager.sessions.get(sessionId)?.worker,
    disposeManagedSession: (sessionId, opts) =>
      manager.listMutations.disposeManagedSession(sessionId, opts),
    notifySessionUpserted: sessionId => manager.notifySessionUpserted(sessionId),
    markSessionShutdown: (sessionId, shutdownAt, opts) =>
      manager.markSessionShutdown(sessionId, shutdownAt, opts),
    broadcastSessionRemoved: sessionId => {
      const removedMessage = {
        type: 'session.removed' as const,
        payload: { sessionId },
      }
      for (const p of manager.getSubscribersFor(sessionId)) {
        p.postMessage(removedMessage)
      }
    },
    enqueueMailboxTurn: (sessionId, prompt) => {
      const session = manager.sessions.get(sessionId)
      // No live entry, nothing took it: the coordinator keeps the frame
      // unread rather than acking a delivery that did not happen.
      if (!session) return false
      session.worker.enqueueSubmit(
        {
          type: 'worker.submitMessage',
          sessionId,
          payload: { prompt },
        } as SessionWorkerInboundMessage,
        SUBMIT_PRIORITY.mailbox,
      )
      return true
    },
    getDirectBridgeTransport: () => manager.bridgeRouter.getDirectTransport(),
    getSessionDirectory: sessionId => {
      const dir = manager.groupedStorage?.projectRouteOf(sessionId)
      return dir ? joinRuntimePath(dir, sessionId) : null
    },
    isSessionBusy: sessionId =>
      manager.sessions.get(sessionId)?.worker.isBusy() ?? false,
    sessionNeedsAnswer: sessionId => {
      const session = manager.sessions.get(sessionId)
      return session
        ? snapshotTakesNoTurn(session.worker.getSnapshot())
        : false
    },
    isDeliverySuppressed: sessionId => manager.taskDelivery.isSuppressed(sessionId),
    // Same source as the sub-agent host's: the LEAD's own per-runtime
    // snapshot, falling back to its worker's live report when a spawn
    // races its `worker.ready`.
    getOwnerGlobals: spawnerSessionId => {
      const leadSession = manager.sessions.get(spawnerSessionId)
      return (
        leadSession?.runtimeGlobals ??
        leadSession?.worker.getRuntimeGlobals?.()
      )
    },
    getSessionTrust: sessionId => manager.getSessionTrust(sessionId),
    // The lead's trust is read live at delivery; "live" means this read,
    // not the one made at boot.
    refreshSessionTrust: () => manager.refreshProviderTrust(),
    getFinalAssistantText: sessionId =>
      manager.sessions.get(sessionId)?.worker.getFinalAssistantText?.() ?? '',
    getFinalAssistantMessageUuid: sessionId =>
      manager.sessions.get(sessionId)?.worker.getFinalAssistantMessageUuid?.(),
    // The lead's own binding seeds the child's project / template — the
    // same source the sub-agent host hands `SubAgentCoordinator`.
    getParentSessionBinding: spawnerSessionId =>
      manager.getSessionBinding(spawnerSessionId),
    tracer: manager.tracer,
  })
}

export function createChildSessions(manager: SharedWorkerSessionManager): ChildSessionCoordinator {
  const getParentModelSelection = (sessionId: string): BrowserLlmSelection | null =>
    manager.sessions.get(sessionId)?.worker.getSnapshot().currentSelection ?? null
  const getParentPermissionMode = (sessionId: string): SessionMode | null => {
    const worker = manager.sessions.get(sessionId)?.worker
    if (!worker) return null
    const mode = worker.getPermissionMode
      ? worker.getPermissionMode()
      : worker.getSnapshot().currentPermissionMode
    return mode ? coerceSessionMode(mode) : null
  }
  setParentSelectionGetter(getParentModelSelection)
  setParentPermissionModeGetter(getParentPermissionMode)
  return new ChildSessionCoordinator({
    getInitTemplate: () => manager.lastInitTemplate,
    getParentModelSelection,
    getParentPermissionMode,
    // A child is routed by its own project, never nested under its parent.
    prepareWorkerStorage: (sessionId, payload) =>
      manager.storageCoordinator.prepareWorkerStorage(sessionId, payload),
    createWorker: (sessionId, backend) => manager.workerFactory.create(sessionId, backend),
    registerSessionEntry: (sessionId, worker, instanceId, binding) => {
      manager.registerSessionEntry(sessionId, {
        worker,
        instanceId,
        background: true,
        ...(binding.templateType ? { templateType: binding.templateType } : {}),
        ...(binding.projectRoot ? { projectRoot: binding.projectRoot } : {}),
      })
    },
    getSessionWorker: sessionId => manager.sessions.get(sessionId)?.worker,
    disposeManagedSession: (sessionId, opts) => manager.listMutations.disposeManagedSession(sessionId, opts),
    notifySessionUpserted: sessionId => manager.notifySessionUpserted(sessionId),
    getParentSessionBinding: parentSessionId => manager.getSessionBinding(parentSessionId),
    familyNamesOf: parentSessionId => manager.familyNamesOf(parentSessionId),
    isTrustedProjectFolder: path => manager.isTrustedProjectFolder(path),
    writeChildMeta: (sessionId, meta) =>
      manager.writeSessionBundle({
        sessionId,
        entries: [],
        meta,
        toolDetails: [],
        projectRoot: meta.metadata.projectRoot,
        templateType: meta.metadata.templateType,
      }),
    patchSessionMeta: (sessionId, patch) => manager.patchSessionRecord(sessionId, patch, { touch: true }),
    setStartState: (sessionId, state) => {
      if (state) manager.startStates.set(sessionId, state)
      else manager.startStates.delete(sessionId)
      manager.childReports.noteSession(sessionId)
    },
    submitFirstTurn: (sessionId, prompt) => {
      const session = manager.sessions.get(sessionId)
      if (!session) return false
      session.worker.enqueueSubmit(
        {
          type: 'worker.submitMessage',
          sessionId,
          payload: { prompt },
        } as SessionWorkerInboundMessage,
        SUBMIT_PRIORITY.user,
      )
      return true
    },
    recordChildReport: (parentSessionId, report) =>
      manager.recordChildReport(parentSessionId, report),
    planModelFork: parentSessionId => manager.bundles.planModelFork(parentSessionId),
    forkForChild: (parentSessionId, cutUuid, patch, title, resolvePermissionMode) =>
      manager.bundles.forkForChild(parentSessionId, cutUuid, patch, title, resolvePermissionMode),
    tracer: manager.tracer,
  })
}

export function createProposals(manager: SharedWorkerSessionManager): ProposalBoard {
  return new ProposalBoard({
    storage: {
      read: sessionId => manager.metaRecords.readChildProposals(sessionId),
      write: (sessionId, childProposals) => manager.metaRecords.writeChildProposals(sessionId, childProposals),
    },
    onChange: sessionId => notifyProposalsChanged(sessionId),
  })
}

export function createChapters(manager: SharedWorkerSessionManager): ChapterBook {
  return new ChapterBook({
    storage: {
      read: sessionId => manager.metaRecords.readChapterMarks(sessionId),
      write: (sessionId, chapterMarks) => manager.metaRecords.writeChapterMarks(sessionId, chapterMarks),
      entries: sessionId => manager.metaRecords.readChapterEntries(sessionId),
    },
    onChange: sessionId => notifyChaptersChanged(sessionId),
  })
}

export function wireFamilyLeaves(manager: SharedWorkerSessionManager): void {
  setSessionEnvironmentReader(sessionId => manager.readSessionEnvironment(sessionId))
  // Register the background sub-agent spawner (worker-hosted Agent tool) on
  // the same leaf pattern — the Agent tool reaches it via getSubAgentSpawner()
  // without importing this manager. See team/subAgentSpawner.ts.
  setSubAgentSpawner((params: SubAgentSpawnParams) =>
    manager.spawnSubAgentSession(params),
  )
  // Register the background sub-agent CONTROL surface (G1/G3/G4) on the same
  // leaf pattern — the TaskStop / TaskOutput / AgentResume tools reach it via
  // getSubAgentController(). See team/subAgentController.ts.
  setSubAgentController({
    getSnapshot: (id) => manager.getSubAgentSnapshot(id),
    waitForCompletion: (id, timeoutMs, signal) =>
      manager.waitForSubAgentCompletion(id, timeoutMs, signal),
    stop: (id) => manager.stopSubAgent(id),
    resume: (id, prompt) => manager.resumeSubAgent(id, prompt),
    list: (spawnerSessionId) => manager.listSubAgents(spawnerSessionId),
    acknowledgeResult: (id) => manager.acknowledgeSubAgentResult(id),
    holdResult: (id) => manager.taskControl.holdResult(id),
  })
  // Register the team messenger (Phases D/E) — SendMessage / Shutdown
  // tools reach the mailbox + teammate lifecycle through this leaf.
  setTeamMessenger({
    deliver: (args) => manager.teams.deliver(args),
    shutdownMember: (args) => manager.teams.shutdownMember(args),
    listMembers: (headSessionId) => manager.teams.listTeammatesOf(headSessionId),
  })
}

export function createFamily(manager: SharedWorkerSessionManager): SessionFamilyCoordinator {
  return new SessionFamilyCoordinator({
    allSessionIds: () => {
      const ids = new Set<string>([...manager.sessions.keys(), ...manager.fsSummaries.keys()])
      return [...ids].filter(id => !isSubAgentSessionId(id))
    },
    summaryOf: sessionId => manager.fsSummaries.peek(sessionId),
    cardOf: sessionId => manager.buildSessionInfo(sessionId),
    readMeta: async sessionId => (await manager.storage?.readSessionMeta(sessionId)) ?? null,
    patchMeta: (sessionId, patch) => manager.patchSessionRecord(sessionId, patch),
    loadTranscript: async sessionId => (await manager.storage?.load(sessionId)) ?? null,
    isLive: sessionId => manager.sessions.has(sessionId),
    isBusy: sessionId => manager.sessions.get(sessionId)?.worker.isBusy() ?? false,
    isStarting: sessionId => manager.startStates.get(sessionId)?.state === 'starting',
    needsAnswer: sessionId => {
      const session = manager.sessions.get(sessionId)
      return session ? snapshotNeedsAnswer(session.worker.getSnapshot()) : false
    },
    isRecordUnreadable: sessionId =>
      manager.sessions.get(sessionId)?.worker.getSnapshot().recordUnreadable === true,
    isDeliverySuppressed: sessionId => manager.taskDelivery.isSuppressed(sessionId),
    hasLiveWork: sessionId => manager.archiveSettler.hasLiveWorkFor(sessionId),
    hasQueuedInput: sessionId =>
      manager.taskDelivery.hasPending(sessionId) || manager.teams.hasQueuedFrames(sessionId),
    enqueueTurn: (sessionId, prompt) => {
      const session = manager.sessions.get(sessionId)
      if (!session) return false
      session.worker.enqueueSubmit(
        {
          type: 'worker.submitMessage',
          sessionId,
          payload: { prompt },
        } as SessionWorkerInboundMessage,
        SUBMIT_PRIORITY.mailbox,
      )
      return true
    },
    interrupt: (sessionId, by) => manager.interruptSessionTurn(sessionId, by),
    stopForArchive: sessionId => manager.archiveSettler.stopSessionForArchive(sessionId),
    settleWorktree: (sessionId, archived) => manager.archiveSettler.settleArchivedWorktree(sessionId, archived),
    // Security: the prompt is the fixed built-in command, submitted as the
    // session's own input so it runs as a command; a peer message never would.
    clearConversation: sessionId => {
      const session = manager.sessions.get(sessionId)
      if (!session) return
      manager.frameRouter.deliverSessionFrame(session, {
        type: 'worker.submitMessage',
        sessionId,
        payload: { prompt: '/clear' },
      } as SessionWorkerInboundMessage, null)
    },
    trustOf: sessionId => manager.getSessionTrust(sessionId),
    tracer: manager.tracer,
    raiseDetach: (callerSessionId, input) => {
      const slot = modSlotFor(callerSessionId)
      return slot?.lineageDetach && slot.hasLineageDetachHooks?.() ? slot.lineageDetach(input) : null
    },
  })
}
