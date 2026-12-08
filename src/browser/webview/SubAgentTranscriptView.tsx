/**
 * Read-only sub-agent transcript for the Background Tasks detail view: user
 * turns as bubbles, assistant text as markdown, each tool call as a row that
 * expands to its input and result (F-2).
 */
import { useState, type ReactNode } from 'react'
import { ChevronRightIcon, XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { StaticMarkdown } from '@/components/assistant-ui/static-markdown'
import type {
  NexusTaskTranscriptCall,
  NexusTaskTranscriptEntry,
} from '../bridge/protocol/ui'
import { useT } from './i18n'

/** A disclosure row: a `>` chevron that turns down when open; closed by default. */
export function TranscriptDisclosure({
  label,
  testId,
  children,
}: {
  label: ReactNode
  testId?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div data-testid={testId} data-open={open ? 'true' : 'false'}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 items-center gap-1 rounded px-0.5 py-0.5 text-left hover:bg-highlight"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-90',
          )}
        />
        {label}
      </button>
      {open ? <div className="mt-1 pl-4">{children}</div> : null}
    </div>
  )
}

const PRE =
  'max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/50 p-1.5 font-mono text-[11px] leading-4 text-foreground/90'

/** One-line preview of a call's input: its first string field, else the JSON. */
function inputSummary(input: string): string {
  try {
    const parsed = JSON.parse(input) as unknown
    if (parsed && typeof parsed === 'object') {
      for (const v of Object.values(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v.trim()) return v.trim().split('\n')[0]
      }
    }
  } catch {
    // Not JSON: show the text itself.
  }
  return input.replace(/\s+/g, ' ').trim()
}

function ToolCallRow({ call }: { call: NexusTaskTranscriptCall }) {
  const t = useT()
  const summary = inputSummary(call.input)
  if (!call.input && call.result === undefined) {
    return (
      <div
        data-testid="subagent-transcript-tool"
        className="px-0.5 py-0.5 pl-5 text-xs font-medium text-foreground"
      >
        {call.name}
      </div>
    )
  }
  return (
    <TranscriptDisclosure
      testId="subagent-transcript-tool"
      label={
        <span className="flex min-w-0 items-center gap-1.5 text-xs">
          <span className="shrink-0 font-medium text-foreground">{call.name}</span>
          {summary ? (
            <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
              {summary}
            </span>
          ) : null}
          {call.isError ? (
            <XIcon
              aria-label={t('backgroundTasks.toolFailed')}
              className="size-3.5 shrink-0 text-destructive"
            />
          ) : null}
        </span>
      }
    >
      {call.input ? (
        <div className="mb-1">
          <p className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {t('backgroundTasks.toolInput')}
          </p>
          <pre className={PRE}>{call.input}</pre>
        </div>
      ) : null}
      {call.result !== undefined ? (
        <div>
          <p className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {t('backgroundTasks.toolResult')}
          </p>
          <pre className={cn(PRE, call.isError && 'text-destructive')}>
            {call.result}
          </pre>
        </div>
      ) : null}
    </TranscriptDisclosure>
  )
}

export function SubAgentTranscriptView({
  entries,
}: {
  entries: readonly NexusTaskTranscriptEntry[]
}) {
  return (
    <ol className="flex flex-col gap-3" data-testid="subagent-transcript">
      {entries.map((entry, i) =>
        entry.role === 'user' ? (
          <li key={i} className="flex justify-end" data-role="user">
            <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-lg bg-muted px-2.5 py-1.5 text-xs text-foreground">
              {entry.text}
            </div>
          </li>
        ) : (
          <li key={i} className="flex flex-col gap-1 text-xs" data-role="assistant">
            {entry.text ? <StaticMarkdown content={entry.text} /> : null}
            {(entry.calls ?? entry.tools.map((name) => ({ name, input: '' }))).map(
              (call, j) => (
                <ToolCallRow key={j} call={call} />
              ),
            )}
          </li>
        ),
      )}
    </ol>
  )
}
