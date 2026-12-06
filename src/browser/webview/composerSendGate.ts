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
  /** A code session must bind a real project folder before it can send. */
  | { kind: 'needs-project-folder' }
  /** The pinned model is gone but the catalog still has a usable default. */
  | { kind: 'adopt-default'; selection: BrowserLlmSelection }
  /** No usable provider at all — the set-up-a-provider dialog. */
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

/**
 * Pure send gate. `wrong-session` guards against validating THIS thread's snapshot while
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
  if (snapshot.needsProjectFolder) return { kind: 'needs-project-folder' }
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
  if (!isSelectionEnabled(catalog, snapshot.currentSelection)) {
    // `createConfiguredModelCatalog` only keeps `defaultSelection` when it
    // resolves to an ENABLED provider+model, so its presence distinguishes
    // "this session's pinned model went away but providers are fine" (adopt
    // the default + pop the picker so the user can change it) from "no usable
    // provider at all" (the set-up-a-provider dialog). Without the split, a
    // stale pinned model re-opened the provider dialog on every send even
    // after settings were configured — an endless loop, because opening
    // settings can never fix a stale per-session pin.
    const fallback = catalog?.defaultSelection
    if (fallback && canAdoptDefault) {
      return { kind: 'adopt-default', selection: fallback }
    }
    return { kind: 'provider-missing' }
  }
  return { kind: 'send' }
}
