import { useEffect, useState, type KeyboardEvent } from 'react'
import { ShieldAlertIcon } from 'lucide-react'
import { useT } from '@/browser/webview/i18n'
import { useUnsavedEditsGate } from '@/glic/unsavedEditsGate'
import {
  usePermissionAsk,
  type ApprovalPick,
} from './permission-ask-context'
import { ModNoticeLine } from './mod-ui'
import { shellRulesLabel } from '@/permissions/shellRuleSuggestions'
import { shellDontAskOffer, type ShellDontAskOffer } from '@/permissions/shellAskOffer'

/**
 * Permission ask control in the composer footer, for THIS session's pending permission
 * only. The `data-slot` names (`permission-banner`, `permission-*` buttons) stay stable
 * because the e2e specs key on them.
 */
export function PermissionAskFooterControl() {
  const t = useT()
  const { pending, resolve, canAllowFolder, canAllowReadFolder, canAlwaysAllow = true, canAcceptEdits } = usePermissionAsk()
  const [busy, setBusy] = useState(false)
  // Tab-to-amend feedback (spec 5-10-3): free-text the user types to steer
  // the model alongside their allow/deny decision. Empty = no feedback.
  const [feedback, setFeedback] = useState('')
  // A shell ask expands an allow or deny note only on Tab, and keeps a note
  // per action; blurring an empty one collapses it (F-13).
  const [notes, setNotes] = useState({ allow: '', deny: '' })
  const [amend, setAmend] = useState<'allow' | 'deny' | null>(null)
  // The prefix the user edited for "allow and don't ask again", per ask.
  const [editedRule, setEditedRule] = useState<{ id: string; text: string } | null>(null)
  const askId = pending?.toolCallId
  useUnsavedEditsGate(
    Boolean(pending) &&
      (feedback.trim() !== '' || notes.allow.trim() !== '' || notes.deny.trim() !== ''),
  )
  useEffect(() => {
    setBusy(false)
    setFeedback('')
    setNotes({ allow: '', deny: '' })
    setAmend(null)
    setEditedRule(null)
  }, [askId])

  if (!pending) return null
  const { request, origin } = pending

  const act = async (decision: ApprovalPick, note?: string, ruleText?: string) => {
    if (busy) return
    setBusy(true)
    try {
      const noteText = note?.trim() || undefined
      if (ruleText === undefined) await resolve?.(decision, noteText)
      else await resolve?.(decision, noteText, ruleText)
      setFeedback('')
      setNotes({ allow: '', deny: '' })
      setAmend(null)
    } finally {
      setBusy(false)
    }
  }

  const alwaysRules = request.suggestedRules ?? (request.suggestedRule ? [request.suggestedRule] : [])
  const alwaysTarget = shellRulesLabel(alwaysRules)
  const shell = request.shell
  const dontAsk: ShellDontAskOffer | null = shell
    ? shellDontAskOffer(request.toolName, alwaysRules, canAlwaysAllow)
    : null
  const ruleDraft =
    dontAsk?.kind === 'editable'
      ? editedRule?.id === pending.toolCallId
        ? editedRule.text
        : dontAsk.prefill
      : ''
  const shellNote = (side: 'allow' | 'deny') => (amend === side ? notes[side] : undefined)
  const note = amend ? notes[amend] : ''
  const amendOnTab = (side: 'allow' | 'deny') => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault()
      setAmend(side)
    }
  }
  const updateNote = (value: string) => {
    if (amend) setNotes(current => ({ ...current, [amend]: value }))
  }
  const collapseEmpty = () => {
    if (note.trim() === '') setAmend(null)
  }
  const applyAllTarget = dontAsk?.kind === 'apply-all' ? shellRulesLabel(dontAsk.rules) : null
  const applyAllText =
    applyAllTarget !== null ? t('permission.alwaysAllowFor', { rules: applyAllTarget }) : null

  // Split the translated template on `{tool}` so the tool name keeps its styled
  // <code> box while the surrounding words honor the locale's word order.
  const [allowBefore, allowAfter] = t('permission.allowToRun').split('{tool}')

  if (shell) {
    const folderOffer = canAllowFolder
      ? {
          slot: 'permission-allow-folder',
          label: t('permission.allowFolderForSession'),
          pick: 'allow-folder' as const,
        }
      : canAllowReadFolder
        ? {
            slot: 'permission-allow-read-folder',
            label: t('permission.allowReadFolder'),
            pick: 'allow-read-folder' as const,
          }
        : null
    return (
      <div
        data-slot="permission-banner"
        data-tool-name={request.toolName}
        data-shell="true"
        data-attention-source="permission"
        data-origin-kind={origin?.kind}
        data-origin-name={origin?.name}
        className="flex w-full flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-sm"
        onKeyDown={e => {
          // Esc declines without a reason even when a note was typed; the
          // handler sees keys from the ask's own controls (F-13).
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            void act('deny')
          }
        }}
      >
        <div className="flex items-center gap-2">
          <ShieldAlertIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />
          <span className="font-medium text-warning-emphasis">
            {allowBefore}
            <code className="rounded bg-warning/20 px-1">{request.toolName}</code>
            {allowAfter}
          </span>
        </div>
        {origin ? (
          <div data-slot="permission-origin" className="truncate text-xs text-muted-foreground">
            {t('permission.startedBy', { name: origin.name })}
          </div>
        ) : null}
        {request.reason === 'repository-config' ? (
          <div data-slot="permission-reason" className="text-xs text-muted-foreground">
            {t('permission.reasonRepositoryConfig')}
          </div>
        ) : null}
        {shell.description ? (
          <div data-slot="permission-description" className="text-xs text-muted-foreground">
            {shell.description}
          </div>
        ) : null}
        <pre
          data-slot="permission-command"
          className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-background/70 px-3 py-2 font-mono text-xs"
        >
          {shell.command}
        </pre>
        {/* A mod's line under this dialog (F-25 `$.ui.notice`). */}
        <ModNoticeLine toolUseId={pending.toolCallId} />
        {amend ? (
          <input
            type="text"
            data-slot="permission-feedback"
            aria-label={
              amend === 'allow'
                ? t('permission.feedbackAllowPlaceholder')
                : t('permission.feedbackPlaceholder')
            }
            autoFocus
            value={note}
            disabled={busy}
            onChange={e => updateNote(e.target.value)}
            onBlur={collapseEmpty}
            placeholder={
              amend === 'allow'
                ? t('permission.feedbackAllowPlaceholder')
                : t('permission.feedbackPlaceholder')
            }
            className="w-full rounded-md border bg-background px-2 py-1 text-xs outline-none focus-visible:focus-ring-inset disabled:opacity-50"
          />
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-slot="permission-allow-once"
            disabled={busy}
            onKeyDown={amendOnTab('allow')}
            onClick={() => act('allow-once', shellNote('allow'))}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {t('permission.allowOnce')}
          </button>
          {dontAsk?.kind === 'editable' ? (
            <span className="flex max-w-full flex-wrap items-center gap-1">
              <input
                type="text"
                data-slot="permission-allow-rule"
                aria-label={t('permission.alwaysAllowRule')}
                value={ruleDraft}
                disabled={busy}
                onChange={e => setEditedRule({ id: pending.toolCallId, text: e.target.value })}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    void act('allow-always', shellNote('allow'), ruleDraft)
                  }
                }}
                className="w-56 rounded-md border bg-background px-2 py-1 font-mono text-xs outline-none focus-visible:focus-ring-inset disabled:opacity-50"
              />
              <button
                type="button"
                data-slot="permission-allow-always"
                disabled={busy}
                onClick={() => act('allow-always', shellNote('allow'), ruleDraft)}
                className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {t('permission.alwaysAllow')}
              </button>
            </span>
          ) : applyAllText ? (
            <button
              type="button"
              data-slot="permission-allow-always"
              disabled={busy}
              onClick={() => act('allow-always', shellNote('allow'))}
              title={applyAllText}
              className="max-w-full truncate rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {applyAllText}
            </button>
          ) : null}
          <button
            type="button"
            data-slot="permission-deny"
            disabled={busy}
            onKeyDown={amendOnTab('deny')}
            onClick={() => act('deny', shellNote('deny'))}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {t('permission.deny')}
          </button>
          {folderOffer ? (
            <button
              type="button"
              data-slot={folderOffer.slot}
              disabled={busy}
              onClick={() => act(folderOffer.pick, shellNote('allow'))}
              className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
            >
              {folderOffer.label}
            </button>
          ) : null}
          {amend ? null : (
            <span className="text-xs text-muted-foreground">{t('permission.tabToAmend')}</span>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      data-slot="permission-banner"
      data-tool-name={request.toolName}
      // The session is HALTED on this control, so it is what an attention
      // reveal scrolls to and focuses (see webview/attentionSource.ts).
      data-attention-source="permission"
      data-origin-kind={origin?.kind}
      data-origin-name={origin?.name}
      // Full width so its edges align with the composer, like the plan-approval control;
      // amber/warning scheme.
      className="flex w-full flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-sm"
    >
      <div className="flex items-center gap-2">
        <ShieldAlertIcon
          className="size-4 shrink-0 text-warning"
          aria-hidden="true"
        />
        <span className="font-medium text-warning-emphasis">
          {allowBefore}
          <code className="rounded bg-warning/20 px-1">
            {request.toolName}
          </code>
          {allowAfter}
        </span>
      </div>
      {origin ? (
        <div data-slot="permission-origin" className="truncate text-xs text-muted-foreground">
          {t('permission.startedBy', { name: origin.name })}
        </div>
      ) : null}
      {request.reason === 'repository-config' ? (
        <div data-slot="permission-reason" className="text-xs text-muted-foreground">
          {t('permission.reasonRepositoryConfig')}
        </div>
      ) : null}
      {/* A mod's line under this dialog (F-25 `$.ui.notice`). */}
      <ModNoticeLine toolUseId={pending.toolCallId} />
      {request.summary ? (
        <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-md bg-background/70 px-3 py-2 font-mono text-xs">
          {request.summary}
        </pre>
      ) : null}
      {/* Tab-to-amend feedback (spec 5-10-3): optional note to steer the
          model. Sent alongside whichever allow/deny button the user clicks. */}
      <input
        type="text"
        data-slot="permission-feedback"
        value={feedback}
        disabled={busy}
        onChange={e => setFeedback(e.target.value)}
        placeholder={t('permission.feedbackPlaceholder')}
        className="w-full rounded-md border bg-background px-2 py-1 text-xs outline-none focus-visible:focus-ring-inset disabled:opacity-50"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-slot="permission-deny"
          disabled={busy}
          onClick={() => act('deny', feedback)}
          className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
        >
          {t('permission.deny')}
        </button>
        {canAllowFolder ? (
          <button
            type="button"
            data-slot="permission-allow-folder"
            disabled={busy}
            onClick={() => act('allow-folder', feedback)}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {t('permission.allowFolderForSession')}
          </button>
        ) : null}
        {canAcceptEdits ? (
          <button
            type="button"
            data-slot="permission-accept-edits"
            disabled={busy}
            onClick={() => act('accept-edits', feedback)}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {t('permission.acceptEditsForSession')}
          </button>
        ) : null}
        {canAllowReadFolder ? (
          <button
            type="button"
            data-slot="permission-allow-read-folder"
            disabled={busy}
            onClick={() => act('allow-read-folder', feedback)}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {t('permission.allowReadFolder')}
          </button>
        ) : null}
        <button
          type="button"
          data-slot="permission-allow-once"
          disabled={busy}
          onClick={() => act('allow-once', feedback)}
          className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
        >
          {t('permission.allowOnce')}
        </button>
        {canAlwaysAllow ? (
          <button
            type="button"
            data-slot="permission-allow-always"
            disabled={busy}
            onClick={() => act('allow-always', feedback)}
            title={alwaysTarget ?? undefined}
            className="max-w-full truncate rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          >
            {alwaysTarget ? t('permission.alwaysAllowFor', { rules: alwaysTarget }) : t('permission.alwaysAllow')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
