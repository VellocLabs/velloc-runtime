import type { BrowserLlmSelection } from '../bridge/browserBridgeProtocol'
import type { AgentRuntimeWorkerSnapshot } from '../worker/workerProtocol'
import { createConfiguredModelCatalog, isSelectionEnabled } from './modelCatalog'

/**
 * What a composer submit is allowed to do, given the session's current state.
 *
 * `send` is the only outcome that reaches the runtime; every other outcome is a
 * refusal the caller must pair with a composer-text restore, because
 * `composer.send()` has already cleared the composer by the time `onNew` runs.
 */
export type ComposerSendGateDecision =
  | { kind: 'send' }
  /** Snapshot hasn't arrived — we can't tell whether a provider is configured. */
  | { kind: 'not-ready' }
  /** This thread isn't the one the submit callbacks are bound to. */
  | { kind: 'wrong-session' }
  /** Halted on a permission / plan approval; a message can't unblock it. */
  | { kind: 'awaiting-confirm' }
  /** The session must be bound to a project folder before it can send. */
  | { kind: 'needs-project-folder' }
  /** The pinned model is gone but the catalog still has a usable default. */
  | { kind: 'adopt-default'; selection: BrowserLlmSelection }
  /** No usable provider at all: the first step of the session's setup. */
  | { kind: 'provider-missing' }
  /** The model catalog has not loaded yet; see `isComposerSendDecidable`. */
  | { kind: 'awaiting-catalog' }

/**
 * Whether a send can be decided now. False while the session's first snapshot
 * or its model catalog has not arrived: the composer keeps the text and sends
 * when this turns true (`composerSendHold`). False too for a thread that is
 * not the one the submit callbacks are bound to: a send it kept would be
 * refused after the box was emptied.
 */
export function isComposerSendDecidable(params: {
  snapshot: AgentRuntimeWorkerSnapshot | null | undefined
  activeSessionId?: string
}): boolean {
  const { kind } = resolveComposerSendGate({ ...params, canAdoptDefault: false })
  return kind !== 'not-ready' && kind !== 'awaiting-catalog' && kind !== 'wrong-session'
}

/** The thread's snapshot belongs to a session the submit callbacks are not bound to. */
export function isOtherSessionsThread(params: {
  snapshot: AgentRuntimeWorkerSnapshot | null | undefined
  activeSessionId?: string
}): boolean {
  return resolveComposerSendGate({ ...params, canAdoptDefault: false }).kind === 'wrong-session'
}

/**
 * Whether a queued approval halts this session's own turn. An ask relayed from a
 * sub-agent or teammate (`origin` set) waits here without one (F-13).
 */
export function holdsOwnTurn(queue: AgentRuntimeWorkerSnapshot['approvalQueue']): boolean {
  return queue?.some(entry => entry.origin === undefined) ?? false
}

/** Whether a session has a model to send to; `provider-missing` when nothing usable is connected. */
export type ModelStanding = Extract<
  ComposerSendGateDecision,
  { kind: 'send' | 'awaiting-catalog' | 'adopt-default' | 'provider-missing' }
>

export function modelStanding(
  snapshot: Pick<AgentRuntimeWorkerSnapshot, 'modelCatalog' | 'modelCatalogLoadEnded' | 'currentSelection'>,
  canAdoptDefault: boolean,
): ModelStanding {
  // A loaded catalog lists every registered provider, so `null` means it has
  // not arrived yet: no grounds yet to say a provider is missing. A load that
  // ended without one leaves the answer to the runtime.
  if (snapshot.modelCatalog == null) {
    return snapshot.modelCatalogLoadEnded ? { kind: 'send' } : { kind: 'awaiting-catalog' }
  }
  // A provider the catalog does not list at all is not registered yet (a
  // provider mod still booting): the send goes to the runtime, which keeps the
  // session's model. Only a listed provider that is disabled or lacks the
  // model is grounds to switch.
  const selected = snapshot.currentSelection
  if (selected && !snapshot.modelCatalog.providers.some(p => p.id === selected.providerId)) {
    return { kind: 'send' }
  }
  const catalog = createConfiguredModelCatalog(snapshot.modelCatalog)
  if (isSelectionEnabled(catalog, selected)) return { kind: 'send' }
  // The configured catalog keeps a `defaultSelection` only when it is usable, so
  // its presence tells a model that went away from nothing being connected.
  const fallback = catalog?.defaultSelection
  return fallback && canAdoptDefault ? { kind: 'adopt-default', selection: fallback } : { kind: 'provider-missing' }
}

/**
 * Pure send gate: first a model, then the folder. `wrong-session` guards against validating THIS thread's snapshot while
 * the shell's submit callbacks target the ACTIVE session's client.
 */
export function resolveComposerSendGate(params: {
  snapshot: AgentRuntimeWorkerSnapshot | null | undefined
  activeSessionId?: string
  canAdoptDefault: boolean
}): ComposerSendGateDecision {
  const { snapshot, activeSessionId, canAdoptDefault } = params
  if (!snapshot) return { kind: 'not-ready' }
  if (activeSessionId != null && snapshot.sessionId !== activeSessionId) {
    return { kind: 'wrong-session' }
  }
  if (holdsOwnTurn(snapshot.approvalQueue)) {
    return { kind: 'awaiting-confirm' }
  }
  const model = modelStanding(snapshot, canAdoptDefault)
  if (model.kind === 'awaiting-catalog' || model.kind === 'provider-missing') return model
  return snapshot.needsProjectFolder ? { kind: 'needs-project-folder' } : model
}
