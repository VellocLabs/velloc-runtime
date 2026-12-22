/** A trace's records grouped by `traceId`, and its Markdown table. */

import { getProductName } from '../branding/productName'
import type { TraceRecord } from './sessionTrace'

export type TraceGroup = {
  traceId: string
  records: TraceRecord[]
  startMs: number
  endMs: number
}

/**
 * Render a trace as a Markdown table the user can paste back into chat.
 * Columns mirror `formatTraceTable` so it's the same shape as the
 * `__nexusTrace.dumpAll()` console.table output.
 */
export function formatTraceAsMarkdown(group: TraceGroup): string {
  const records = group.records.slice().sort((a, b) => a.startMs - b.startMs)
  const t0 = group.startMs
  const totalMs = group.endMs - group.startMs

  const headerLines = [
    `# ${getProductName()} trace ${group.traceId}`,
    `${records.length} spans · total ${totalMs.toFixed(1)} ms`,
    '',
    '| ctx | name | offset (ms) | duration (ms) | parent | attrs |',
    '|-----|------|-------------|---------------|--------|-------|',
  ]
  const rowLines = records.map(r => {
    const offset = (r.startMs - t0).toFixed(2)
    const dur = r.durationMs === undefined ? '·' : r.durationMs.toFixed(2)
    const attrs = r.attrs
      ? '`' + escapePipes(JSON.stringify(r.attrs)) + '`'
      : ''
    const parent = r.parentSpanId?.slice(0, 8) ?? ''
    return `| ${r.context} | \`${escapePipes(r.name)}\` | ${offset} | ${dur} | ${parent} | ${attrs} |`
  })
  return [...headerLines, ...rowLines, ''].join('\n')
}

function escapePipes(s: string): string {
  return s.replace(/\|/g, '\\|')
}
