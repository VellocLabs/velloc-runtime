/** Transcript reads of an `AgentRuntimeWorker`: the whole transcript and the rows since an ordinal. */

import type { AgentRuntimeWorker } from './AgentRuntimeWorker'
import type { AgentWorkerInboundMessage } from './workerProtocol'
import type { Message } from '../../runtime/RuntimeTypes'
import { sanitizeMessageForUi } from '../../utils/toolCallDetails'
import { withTranscriptLines } from './transcriptLineStamp'

/** Waits before a failed read is tried again; after the last one its error is the answer. */
const READ_RETRY_DELAYS_MS = [250, 1_000]

/** The display rows from `from` on, with their transcript lines when those can be had. */
async function readRows(worker: AgentRuntimeWorker, from: number): Promise<Message[]> {
  for (let attempt = 0; ; attempt++) {
    // Served from the early transcript read while the build is pending (F-32).
    await worker.waitForDisplay()
    try {
      const rows = worker.displayTranscriptRows().slice(from).map(sanitizeMessageForUi)
      return await withTranscriptLines(rows, worker.displayConversationStore()).catch(() => rows)
    } catch (error) {
      const delay = READ_RETRY_DELAYS_MS[attempt]
      if (delay === undefined) throw error
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }
}

/** `worker.getMessages`. */
export async function onGetMessages(
  this: AgentRuntimeWorker,
): Promise<void> {
  this.emit({
    type: 'worker.messages',
    payload: {
      messages: await readRows(this, 0),
    },
  })
  // Bring the change history up to date AFTER the (boot-critical)
  // transcript emit — never blocks it; an opened session is served
  // from its stored digest when that still holds.
  void this.scopeTranscript.refreshTurnDiffHistory()
  return
}

/** `worker.getMessagesSince`. */
export async function onGetMessagesSince(
  this: AgentRuntimeWorker,
  message: Extract<AgentWorkerInboundMessage, { type: 'worker.getMessagesSince' }>,
): Promise<void> {
  const sinceOrdinal = message.payload.sinceOrdinal
  // Stamped like the full read above: a delta row without its
  // transcript line is one a search jump cannot land on.
  const deltaMessages = await readRows(this, sinceOrdinal)
  this.emit({
    type: 'worker.messages',
    payload: {
      messages: deltaMessages,
      sinceOrdinal,
    },
  })
  void this.scopeTranscript.refreshTurnDiffHistory()
  return
}
