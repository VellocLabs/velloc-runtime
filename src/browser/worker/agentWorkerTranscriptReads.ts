/** Transcript reads of an `AgentRuntimeWorker`: the whole transcript and the rows since an ordinal. */

import type { AgentRuntimeWorker } from './AgentRuntimeWorker'
import type { AgentWorkerInboundMessage } from './workerProtocol'
import { sanitizeMessageForUi } from '../../utils/toolCallDetails'
import { withTranscriptLines } from './transcriptLineStamp'

/** `worker.getMessages`. */
export async function onGetMessages(
  this: AgentRuntimeWorker,
): Promise<void> {
  // Served from the early transcript read while the build is pending (F-32).
  await this.waitForDisplay()
  this.emit({
    type: 'worker.messages',
    payload: {
      messages: await withTranscriptLines(
        this.displayTranscriptRows().map(sanitizeMessageForUi),
        this.displayConversationStore(),
      ),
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
  await this.waitForDisplay()
  const allMessages = this.displayTranscriptRows()
  const sinceOrdinal = message.payload.sinceOrdinal
  // Stamped like the full read above: a delta row without its
  // transcript line is one a search jump cannot land on.
  const deltaMessages = await withTranscriptLines(
    allMessages.slice(sinceOrdinal).map(sanitizeMessageForUi),
    this.displayConversationStore(),
  )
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
