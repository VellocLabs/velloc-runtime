import { isReplyRow } from '../../sessions/sessionSummary'
import type { Message } from '../../runtime/RuntimeTypes'

/**
 * Counts a transcript's reply rows (`isReplyRow`), reading only the rows
 * appended since the last call while the earlier ones are unchanged; a
 * shortened or replaced transcript (a clear) is counted afresh.
 */
export class ReplyCounter {
  private rows: readonly Message[] | null = null
  private seen = 0
  private lastRow: Message | undefined
  private count = 0

  countOf(rows: readonly Message[]): number {
    const sameHead =
      rows === this.rows &&
      rows.length >= this.seen &&
      (this.seen === 0 || rows[this.seen - 1] === this.lastRow)
    if (!sameHead) {
      this.rows = rows
      this.seen = 0
      this.count = 0
    }
    for (let i = this.seen; i < rows.length; i++) {
      if (isReplyRow(rows[i])) this.count++
    }
    this.seen = rows.length
    this.lastRow = rows[rows.length - 1]
    return this.count
  }
}
