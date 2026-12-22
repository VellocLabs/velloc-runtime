/** On-demand detail reads of an `AgentRuntimeWorker`: tool-call detail, turn diffs, bundled skill bodies, context-panel figures. */

import type { ContextPanelFigures } from '../../engine/contextPanel'
import type { AgentRuntimeWorker } from './AgentRuntimeWorker'
import type { AgentWorkerInboundMessage } from './workerProtocol'
import { resolveBundledSkillBody } from '../../skillLibrary/builtinSkillBody'

/** `worker.getToolCallDetail`. */
export async function onGetToolCallDetail(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.getToolCallDetail' }>,
): Promise<void> {
  // The transcript service is bound to the early transcript at the
  // provisional publish, so a visible tool call resolves before the build.
  await this.waitForDisplay()
  const detail = await this.scopeTranscript.getToolCallDetail(message.payload.toolCallId)
  this.emit({
    type: 'worker.toolCallDetail',
    payload: {
      toolCallId: message.payload.toolCallId,
      detail,
    },
  })
  return
}

/** `worker.getTurnDiffDetail`. */
export async function onGetTurnDiffDetail(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.getTurnDiffDetail' }>,
): Promise<void> {
  // Same display-tier read as getToolCallDetail above.
  await this.waitForDisplay()
  // A turn's hunks, fetched lazily by the UI on expand.
  // Sentinel turnIndex 0 (real turns are 1-based): the WHOLE-SESSION
  // snapshot diff of a fileSnapshots session — the WorkspaceDiff
  // card's file jump reads it; null for sessions without a recorder.
  const turnIndex = message.payload.turnIndex
  const files =
    turnIndex === 0
      ? await this.scopeTranscript.getSessionSnapshotDiff()
      : await this.scopeTranscript.getTurnFiles(turnIndex)
  this.emit({
    type: 'worker.turnDiffDetail',
    payload: { turnIndex, files },
  })
  return
}

/** `worker.getTurnDiffHistory`. */
export async function onGetTurnDiffHistory(
  this: AgentRuntimeWorker,
): Promise<void> {
  // A view that lists the history asks for it; computed on this first
  // need when the open was served from the stored digest. A display
  // read: served from the early transcript before the build (F-32).
  await this.waitForDisplay()
  if (!(await this.scopeTranscript.ensureTurnDiffHistory())) {
    this.scopeTranscript.emitComputedIfCurrent()
  }
  return
}

/** `worker.getSkillBody`. */
export async function onGetSkillBody(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.getSkillBody' }>,
): Promise<void> {
  // Bundled-skill body for the Skills tab (synthetic `bundled:<name>`
  // path — no SKILL.md to read). Park on init like getToolCallDetail:
  // the bundled registry is populated during the runtime build
  // (`installStockSkills` via loadLocalPromptCommands), so answering
  // earlier would report every skill `not_found`.
  await this.waitForInit()
  const name = message.payload.name
  this.emit({
    type: 'worker.skillBody',
    payload: {
      name,
      // No bound session (init failed) → the invoked-store lookup for
      // '' simply misses; static bodies still resolve.
      result: resolveBundledSkillBody(
        name,
        this.boundSessionId ?? '',
        this.runtime?.options.templateType,
      ),
    },
  })
  return
}

/** `worker.getContextPanel`. */
export async function onGetContextPanel(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.getContextPanel' }>,
): Promise<void> {
  const { requestId } = message.payload
  let figures: ContextPanelFigures | null = null
  await this.runWithRuntime(
    async runtime => {
      const engine = runtime.engine
      const model = engine.getCurrentModel()
      if (!model || model === 'inherit') return
      figures = await engine.measureContextPanel(model).catch(() => null)
    },
    { onMissing: 'ignore' },
  )
  this.emit({ type: 'worker.contextPanel', payload: { requestId, figures } })
  return
}
