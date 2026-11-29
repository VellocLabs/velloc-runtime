/**
 * What every compaction forgets, automatic or typed: the read ledger and the
 * rule files already brought in. Both describe rows the summary replaced, so
 * a file read after the compaction is read in full again and a path-scoped
 * rule that matches it is brought in again (F-11).
 */
import type { ReadFileLedger } from '../runtime/RuntimeTypes'

export type CompactionForgetHolders = {
  readonly fileReadLedger: ReadFileLedger
  readonly nestedMemoryPathsSeen?: Set<string>
}

/** Empties both holders in place and returns a copy of the read ledger as it
 *  was, for reading recent files back after the summary. */
export function forgetReadsAtCompaction(holders: CompactionForgetHolders): ReadFileLedger {
  const readsBefore = new Map(holders.fileReadLedger)
  holders.nestedMemoryPathsSeen?.clear()
  holders.fileReadLedger.clear?.()
  return readsBefore
}
