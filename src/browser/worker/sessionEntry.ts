// One live session the manager holds: its worker, ports and synchronous projections.
import type { SessionWaitingFor } from '../../utils/sessionNeedsAnswer'
import type { BrowserConversationStore, BrowserSessionCounters } from '../../sessions/sessionStore'
import type { ChapterMark } from '../../sessions/chapterMarks'
import type { AgentRuntimeWorkerHandle } from './AgentRuntimeWorkerHandle'
import type { BrowserLlmSelection } from '../bridge/protocol/nexus_llm'
import type { OwnerRuntimeGlobals } from './taskTypes'

export type SessionEntry = {
  worker: AgentRuntimeWorkerHandle
  /** Unique token per worker instance. Stale events from a disposed
   *  worker carry the old instanceId and are dropped by handleWorkerEmit. */
  instanceId: string
  ports: Set<MessagePort>
  /** True for the sessions no user is looking at — background sub-agents,
   *  teammates, headless routine runs. They own a real worker and a real
   *  entry, but get no status baseline at bind: that is for a session a client
   *  shows (see `bindSessionRuntime`). Set at registration rather than
   *  inferred from `ports.size`, which is transiently 0 for a UI session whose
   *  panel detached and would misclassify its re-bind. */
  background?: boolean
  // Set after `bindSessionRuntime` lands; the counter-persist write path.
  conversationStore?: BrowserConversationStore
  // Being built anew from a record that can be read again: a write waits for
  // the new store, which may have read `meta.json` already.
  isReopening?: boolean
  // A rename that arrived while the runtime existed but its store was not
  // bound yet (the `createAgentRuntime` window — MCP connect sits in it).
  // Applied through the store at bind, BEFORE the backfill write, so that
  // write cannot overwrite `meta.json` from a store that never saw the title.
  // Only the bound store writes `meta.json` while a runtime is bound; a
  // manager-side write here would be a lost-update race against it.
  pendingRename?: string
  // A pin/unpin that arrived in the same pre-bind window; written with the
  // identity patch at bind, for the same reason as `pendingRename`.
  pendingPinned?: boolean
  // A chapter-mark list written in the same pre-bind window (the whole list);
  // written with the identity patch at bind (F-37).
  pendingChapterMarks?: ChapterMark[]
  // Persisted to `meta.json` at bind so the sidebar icon/title survive
  // reload.
  templateType?: string
  // From the init payload only (never the sandbox fallback) — keeping unbound
  // sessions promptable. Persisted at bind so resume re-binds the folder.
  projectRoot?: string
  // The session whose scratchpad this one uses, when not its own (F-13).
  scratchpadSessionId?: string
  // Teammate identity from the init payload (see SessionInitEntry).
  spawnerSessionId?: string
  teammateName?: string
  // Synchronous projections; the store is the disk-of-record. Execution
  // state (phase, retry, stopRequested) lives on the Worker / delivery queue.
  model: BrowserLlmSelection | null
  counters: BrowserSessionCounters
  needsAnswer: boolean
  // What the halting control waits on the person for, while one does (F-25).
  waitingFor?: SessionWaitingFor
  // The last terminal reason a full snapshot carried: the summary's turn ending (F-36).
  lastTerminalReason?: string
  // When that turn ended, and the first sentence of the reply it ended on (F-36).
  lastTerminalAt?: number
  lastReply?: string
  // How many replies with text the transcript holds, read at each full snapshot (F-17).
  replies?: number
  // Init failed → the next worker.init must re-dispatch instead of reusing a
  // runtime-less worker (P-1).
  initFailed?: boolean
  // Rebind revision: only the NEWEST ready commits pointers/stub deletion
  // (P-1).
  rebindOperationId?: number
  // Per-runtime globals snapshot captured at worker.ready — the sub-agent
  // ownerGlobals restore source; never re-read from the shared process slot.
  runtimeGlobals?: OwnerRuntimeGlobals
}

/**
 * Writes through the session's bound store. A write that a rebuild from the record cut short goes to the store
 * that replaces it. Rejects when nothing was written.
 */
export async function writeThroughStore(
  entry: SessionEntry,
  write: (store: BrowserConversationStore) => Promise<unknown>,
): Promise<void> {
  const store = entry.conversationStore!
  try {
    await write(store)
  } catch (error) {
    await reopening(entry)
    if (!entry.conversationStore || entry.conversationStore === store) throw error
    await write(entry.conversationStore)
  }
}

/** Settles once the session is not being built anew from its record; at once for any other. */
export async function reopening(entry: SessionEntry | undefined): Promise<void> {
  if (entry?.isReopening && !entry.conversationStore) await entry.worker.waitForInit?.()
}
