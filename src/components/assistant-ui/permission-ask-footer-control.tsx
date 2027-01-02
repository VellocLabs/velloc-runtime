import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MutableRefObject } from 'react'
import { ShieldAlertIcon, ShieldOffIcon } from 'lucide-react'
import { useT } from '@/browser/webview/i18n'
import { useUnsavedEditsGate } from '@/glic/unsavedEditsGate'
import {
  usePermissionAsk,
  type ApprovalPick,
} from './permission-ask-context'
import { ModNoticeLine } from './mod-ui'
import { TabHandBackAsk } from './tab-hand-back-ask'
import { PermissionAskCauses } from './permission-ask-causes'
import { shellRulesLabel } from '@/permissions/shellRuleSuggestions'
import { shellDontAskOffer, type ShellDontAskOffer } from '@/permissions/shellAskOffer'
import { SandboxOverrideDetails } from '@/browser/webview/shellSandbox/SandboxOverrideDetails'
import { sandboxOverrideOf } from '@/browser/webview/shellSandbox/shellSandboxView'
import { GuardOverrideDetails, guardOverrideOf } from '@/browser/webview/shellGuard/GuardOverrideDetails'

type NoteSide = 'allow' | 'deny'
const NOTE_SIDES: readonly NoteSide[] = ['allow', 'deny']

/** True while an input method is still composing the key's text. */
const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229
const plainKey = (e: KeyboardEvent) => !e.altKey && !e.ctrlKey && !e.metaKey

/**
 * Permission ask control in the composer footer, for THIS session's pending permission
 * only. The `data-slot` names (`permission-banner`, `permission-*` buttons) stay stable
 * because the e2e specs key on them.
 */
export function PermissionAskFooterControl() {
  const { pending } = usePermissionAsk()
  const heldAction = useRef<string | null>(null)
  if (!pending) return null
  if (pending.request.reason === 'tabHandBack') return <TabHandBackAsk key={pending.toolCallId} />
  // Keyed by the ask: a note, an edited rule or a busy state never carries
  // over to the next one.
  return <PendingAsk key={pending.toolCallId} heldAction={heldAction} />
}

/**
 * One ask. `heldAction` names the action button that had the focus when the
 * previous ask went away; the same action takes it here unless the focus has
 * moved somewhere else since.
 */
function PendingAsk({ heldAction }: { heldAction: MutableRefObject<string | null> }) {
  const t = useT()
  const { pending, resolve, canAllowFolder, canAllowReadFolder, canAlwaysAllow = true, canAcceptEdits } = usePermissionAsk()
  const [busy, setBusy] = useState(false)
  // Tab-to-amend feedback (spec 5-10-3): free-text the user types to steer
  // the model alongside their allow/deny decision. Empty = no feedback.
  const [feedback, setFeedback] = useState('')
  // A shell ask opens an allow or deny note on Tab and keeps a note per
  // action; a note stays open while it has text or the focus (F-13).
  const [notes, setNotes] = useState({ allow: '', deny: '' })
  const [amend, setAmend] = useState<NoteSide | null>(null)
  // The prefix the user edited for "allow and don't ask again".
  const [editedRule, setEditedRule] = useState<string | null>(null)
  const noteInputs = useRef<Record<NoteSide, HTMLInputElement | null>>({ allow: null, deny: null })
  const noteButtons = useRef<Record<NoteSide, HTMLButtonElement | null>>({ allow: null, deny: null })
  const banner = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const root = banner.current
    const held = heldAction.current
    heldAction.current = null
    const active = document.activeElement
    if (root && held && (!active || active === document.body)) {
      for (const button of root.querySelectorAll('button')) {
        if (button.getAttribute('data-slot') === held) {
          button.focus()
          break
        }
      }
    }
    return () => {
      const focused = document.activeElement
      heldAction.current =
        root && focused instanceof HTMLButtonElement && root.contains(focused)
          ? focused.getAttribute('data-slot')
          : null
    }
  }, [heldAction])
  useUnsavedEditsGate(
    Boolean(pending) &&
      (feedback.trim() !== '' ||
        notes.allow.trim() !== '' ||
        notes.deny.trim() !== '' ||
        editedRule !== null),
  )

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
  const ruleDraft = dontAsk?.kind === 'editable' ? (editedRule ?? dontAsk.prefill) : ''
  const noteOpen = (side: NoteSide) => amend === side || notes[side].trim() !== ''
  // Tab on Allow once or Deny goes to that action's note, opening it first.
  const amendOnTab = (side: NoteSide) => (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'Tab' || e.shiftKey || !plainKey(e)) return
    e.preventDefault()
    if (noteOpen(side)) noteInputs.current[side]?.focus()
    setAmend(side)
  }
  const onNoteKey = (side: NoteSide) => (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e) || !plainKey(e)) return
    if (e.key === 'Enter') {
      e.preventDefault()
      void act(side === 'allow' ? 'allow-once' : 'deny', notes[side])
    } else if (e.key === 'Tab') {
      // Focus returns to the note's action; a forward Tab then continues
      // from there, so the note never holds the keyboard.
      noteButtons.current[side]?.focus()
      if (e.shiftKey) e.preventDefault()
    }
  }
  const applyAllTarget = dontAsk?.kind === 'apply-all' ? shellRulesLabel(dontAsk.rules) : null
  const applyAllText =
    applyAllTarget !== null ? t('permission.alwaysAllowFor', { rules: applyAllTarget }) : null

  // Split the translated template on `{tool}` so the tool name keeps its styled
  // <code> box while the surrounding words honor the locale's word order.
  const sandboxOverride = sandboxOverrideOf(request)
  const guardOverride = guardOverrideOf(request)
  const overrideReason = sandboxOverride ? 'sandboxOverride' : guardOverride ? 'guardOverride' : undefined
  const [allowBefore, allowAfter] = t(
    sandboxOverride ? 'shellSandbox.ask.title' : guardOverride ? 'shellGuard.ask.title' : 'permission.allowToRun',
  ).split('{tool}')

  if (shell) {
    const folderOffer = guardOverride
      ? null
      : canAllowFolder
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
        ref={banner}
        data-slot="permission-banner"
        data-tool-name={request.toolName}
        data-shell="true"
        data-reason={overrideReason}
        data-attention-source="permission"
        data-origin-kind={origin?.kind}
        data-origin-name={origin?.name}
        className="flex w-full flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1.5 text-sm"
        onKeyDown={e => {
          // Esc declines without a reason even when a note was typed; the
          // handler sees keys from the ask's own controls (F-13).
          if (e.key === 'Escape' && !composing(e)) {
            e.preventDefault()
            e.stopPropagation()
            void act('deny')
          }
        }}
      >
        <div className="flex items-center gap-2">
          {overrideReason ? (
            <ShieldOffIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <ShieldAlertIcon className="size-4 shrink-0 text-warning" aria-hidden="true" />
          )}
          <span className="font-medium text-warning-emphasis">
            {allowBefore}
            <code className="rounded bg-warning/20 px-1">{request.toolName}</code>
            {allowAfter}
          </span>
        </div>
        {sandboxOverride ? <SandboxOverrideDetails details={sandboxOverride} /> : null}
        {guardOverride ? <GuardOverrideDetails details={guardOverride} /> : null}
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
        <PermissionAskCauses causes={request.causes} />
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
        {NOTE_SIDES.filter(noteOpen).map(side => {
          const label =
            side === 'allow'
              ? t('permission.feedbackAllowPlaceholder')
              : t('permission.feedbackPlaceholder')
          return (
            <input
              key={side}
              ref={el => {
                noteInputs.current[side] = el
              }}
              type="text"
              // Reached by Tab on its action, so it stays out of the tab order.
              tabIndex={-1}
              data-slot="permission-feedback"
              data-note-for={side}
              aria-label={label}
              autoFocus={amend === side}
              value={notes[side]}
              disabled={busy}
              onChange={e => setNotes(current => ({ ...current, [side]: e.target.value }))}
              onKeyDown={onNoteKey(side)}
              onBlur={() => setAmend(current => (current === side ? null : current))}
              placeholder={label}
              className="w-full rounded-md border bg-background px-2 py-1 text-xs outline-none focus-visible:focus-ring-inset disabled:opacity-50"
            />
          )
        })}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-slot="permission-allow-once"
            ref={el => {
              noteButtons.current.allow = el
            }}
            disabled={busy}
            onKeyDown={amendOnTab('allow')}
            onClick={() => act('allow-once', notes.allow)}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {guardOverride ? t('shellGuard.ask.runOnce') : t('permission.allowOnce')}
          </button>
          {guardOverride?.folder ? (
            <>
              <button
                type="button"
                data-slot="permission-allow-guard-folder"
                disabled={busy}
                onClick={() => act('allow-guard-folder', notes.allow)}
                className="rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {t('shellGuard.ask.allowFolderSession')}
              </button>
              <button
                type="button"
                data-slot="permission-allow-guard-folder-always"
                disabled={busy}
                onClick={() => act('allow-guard-folder-always', notes.allow)}
                className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
              >
                {t('shellGuard.ask.allowFolderAlways')}
              </button>
            </>
          ) : null}
          {guardOverride ? null : dontAsk?.kind === 'editable' ? (
            <span className="flex max-w-full flex-wrap items-center gap-1">
              <input
                type="text"
                data-slot="permission-allow-rule"
                aria-label={t('permission.alwaysAllowRule')}
                value={ruleDraft}
                disabled={busy}
                onChange={e => setEditedRule(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !composing(e)) {
                    e.preventDefault()
                    void act('allow-always', notes.allow, ruleDraft)
                  }
                }}
                className="w-56 rounded-md border bg-background px-2 py-1 font-mono text-xs outline-none focus-visible:focus-ring-inset disabled:opacity-50"
              />
              <button
                type="button"
                data-slot="permission-allow-always"
                disabled={busy}
                onClick={() => act('allow-always', notes.allow, ruleDraft)}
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
              onClick={() => act('allow-always', notes.allow)}
              title={applyAllText}
              className="max-w-full truncate rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
            >
              {applyAllText}
            </button>
          ) : null}
          <button
            type="button"
            data-slot="permission-deny"
            ref={el => {
              noteButtons.current.deny = el
            }}
            disabled={busy}
            onKeyDown={amendOnTab('deny')}
            onClick={() => act('deny', notes.deny)}
            className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
          >
            {t('permission.deny')}
          </button>
          {folderOffer ? (
            <button
              type="button"
              data-slot={folderOffer.slot}
              disabled={busy}
              onClick={() => act(folderOffer.pick, notes.allow)}
              className="rounded-md border px-3 py-1 text-xs font-medium hover:bg-highlight disabled:opacity-50"
            >
              {folderOffer.label}
            </button>
          ) : null}
          {NOTE_SIDES.some(noteOpen) ? null : (
            <span className="text-xs text-muted-foreground">{t('permission.tabToAmend')}</span>
          )}
        </div>
      </div>
    )
  }

  return (
    <div
      ref={banner}
      data-slot="permission-banner"
      data-tool-name={request.toolName}
      // The session is HALTED on this control, so it is what an attention
      // reveal scrolls to and focuses (see webview/attentionSource.ts).
      data-attention-source="permission"
      data-origin-kind={origin?.kind}
      data-origin-name={origin?.name}
      data-reason={sandboxOverride ? 'sandboxOverride' : undefined}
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
      {sandboxOverride ? <SandboxOverrideDetails details={sandboxOverride} /> : null}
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
      <PermissionAskCauses causes={request.causes} />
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
