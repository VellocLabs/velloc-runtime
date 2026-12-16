import type { Message } from '../runtime/RuntimeTypes'

/** The rows from the last compaction on. */
export function liveWindowRows(rows: readonly Message[]): readonly Message[] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as { type?: unknown; subtype?: unknown }
    if (row.type === 'system' && row.subtype === 'compact_boundary') return rows.slice(i)
  }
  return rows
}
