/**
 * Contract: the panel in which a person accepts what another person shares
 * (F-47). An invite is read and shown here without connecting to anyone; the
 * sharer is contacted, and a place of the invite is used, only once *Accept and
 * start* is pressed.
 *
 * Security: that takes a tick at the privacy text, for the invite on screen.
 * The tick is what allows sessions to run tools unasked on this sharer's
 * replies. What the invite asks for beyond the system takes a tick of its own.
 */
import { InfoIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

import { needsAgreement, type AddOutcome, type InvitePreview } from '../../modelShare/consumer/sharedProvidersState'
import { isDisplayText } from '../../modelShare/invite/inviteBody'
import { shortSystemText, systemText, thisComputer } from '../../modelShare/thisComputer'
import { SHARE_NAME_MAX } from '../../modelShare/wire'
import { halfOf } from '../../modelShare/sharer/limits'
import { waitingText } from '../account/accountTexts'
import { SignInButtons, WaitingHelp } from '../account/SignInParts'
import { askAccount, useAccount } from '../account/useAccount'
import { shownComposer } from '../connectModel'
import { useLocale, useT } from '../i18n'
import type { MessageKey } from '../i18n/messages/en'
import { DirectSwitch } from '../modelSharing/DirectSwitch'
import { Fold, useNow } from '../modelSharing/parts'
import { usePreferredName } from '../modelSharing/proposedName'
import { day, listed, money } from '../modelSharing/sharingFormat'
import type { ModelSharingConnection } from '../modelSharing/useModelSharing'
import { holdArrivingInvite, sameInvite, type ArrivedInvite } from './arrivingInvite'
import { AskedInfo } from './facts'
import { InviteField, useInviteReading } from './InviteField'
import { PANEL_FOLD, PrivacyCard } from './PrivacyCard'
import { inviteProblem, mayWorkLater, refusalText } from './sharedTexts'
import { StartOverButton } from './StartOverButton'
import { askSharedProviders } from './useSharedProviders'

export type Added = Extract<AddOutcome, { ok: true }> & { sharerName: string }
type Readable = Extract<InvitePreview, { ok: true }>
/**
 * What came of a press; it is about that text and that account only. `isFinal`: this invite will not work here.
 * `isFull`: it has no place, but would let in one more computer of somebody who has one.
 */
type Refused = { text: string; userId: string | null; said: string; isFinal: boolean; isFull: boolean; isKeyLost: boolean }

/** Longest name a provider can be given here. */
const PROVIDER_NAME_MAX = 100

export function AddSharedProvider({
  conn,
  isNameTaken,
  labelOf,
  arrived,
  onCancel,
  onAdded,
}: {
  conn: ModelSharingConnection
  isNameTaken: (name: string) => boolean
  /** What the provider with this id is called. */
  labelOf: (id: string) => string | undefined
  /** The invite of the link that opened this dialog. */
  arrived?: ArrivedInvite
  /** `isUnused`: the invite could still be accepted later. */
  onCancel: (isUnused: boolean) => void
  onAdded: (added: Added) => void
}) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const reading = useInviteReading(conn, arrived?.text)
  const { text, setText, preview, again } = reading
  const userId = useAccount()?.state.account?.id ?? null
  // Another account is another key here, which can have a place at this sharer already.
  const readAs = useRef(userId)
  useEffect(() => {
    if (readAs.current === userId) return
    readAs.current = userId
    again()
  }, [userId, again])
  const typed = useRef(text)
  typed.current = text
  useEffect(() => {
    if (arrived && !sameInvite(arrived.text, typed.current)) setText(arrived.text)
  }, [arrived, setText])
  const [contacting, setContacting] = useState(false)
  const [direct, setDirect] = useState(true)
  const [lastRefused, setRefused] = useState<Refused | null>(null)
  const refused = lastRefused?.text === text && lastRefused.userId === userId ? lastRefused : null
  /** The invite the privacy text was ticked for, and the user id it named. */
  const [riskTaken, setRiskTaken] = useState('')
  const accepted = riskTaken !== '' && riskTaken === `${userId ?? ''} ${text}`
  /** The invite whose sharer may have what it asks for. */
  const [infoFor, setInfoFor] = useState('')
  const infoAgreed = infoFor !== '' && infoFor === text
  const title = useRef<HTMLHeadingElement>(null)
  const ownBox = useRef<HTMLInputElement>(null)
  const whyId = useId()
  const names = useNames(preview?.ok ? preview : null, isNameTaken, contacting)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => (contacting ? holdArrivingInvite() : undefined), [contacting])

  const words = { t, locale, now }
  const readable = preview?.ok ? preview : null
  const asksMet = readable !== null && readable.cannotTell.length === 0 && (infoAgreed || !needsAgreement(readable.asks))
  // The provider being added is listed before the answer is here, under this very name.
  const nameProblem = !contacting && names.provider.trim() !== '' && isNameTaken(names.provider)
    ? t('settings.models.providerNameExists', { name: names.provider.trim() })
    : null
  const system = readable?.asks.includes('system') ? thisComputer() : null
  const own = names.own.trim()
  const ownProblem = own === ''
    ? names.ownAsked ? t('settings.models.shared.yourNameRequired') : null
    : isDisplayText(own, SHARE_NAME_MAX) ? null : t('settings.models.shared.yourNameTooLong')

  const add = async (): Promise<void> => {
    if (!readable || contacting || nameProblem || !accepted || !asksMet || refused?.isFinal) return
    if (!isDisplayText(own, SHARE_NAME_MAX)) {
      names.askOwn()
      ownBox.current?.focus()
      return
    }
    const { sharerName, nameNeeded } = readable
    setContacting(true)
    setRefused(null)
    const outcome = await askSharedProviders<AddOutcome>(conn, 'add', {
      text,
      displayName: names.provider.trim() || names.unnamed,
      name: own,
      riskAccepted: true,
      infoAgreed,
      ...(direct ? {} : { direct }),
    }).catch(() => null)
    if (!mounted.current) return
    setContacting(false)
    if (outcome?.ok) return onAdded({ ...outcome, sharerName })
    setRefused({
      text,
      userId,
      said: outcome ? refusalText(outcome, { name: sharerName, severalPlaces: nameNeeded }, words) : t('modelSharing.actionFailed'),
      isFinal: outcome !== null && !mayWorkLater(outcome.refusal),
      isFull: outcome?.refusal === 'no_places_left',
      isKeyLost: outcome?.refusal === 'key_unreadable',
    })
  }

  const unreadable = preview && !preview.ok
    ? inviteProblem(preview, preview.providerId === undefined ? undefined : labelOf(preview.providerId), words)
    : null
  const fromLink = arrived !== undefined && sameInvite(arrived.text, text)
  const linkProblem = refused?.said ?? (fromLink ? (reading.failed ? t('modelSharing.actionFailed') : unreadable) : null)
  const isKeyLost = refused?.isKeyLost === true || (preview !== null && !preview.ok && preview.problem === 'key_unreadable')
  const startOver = isKeyLost ? (
    <StartOverButton
      conn={conn}
      onDone={() => {
        setRefused(null)
        reading.again()
      }}
    />
  ) : null
  /** Nothing is left to decide: this invite cannot be used. */
  const isOver = refused?.isFinal === true || (fromLink && unreadable !== null)
  /** Which tick is still to be made: it may be out of view. */
  const missing: MessageKey | null = !readable || readable.cannotTell.length > 0 ? null
    : !asksMet ? 'sharedInvite.asksNeeded'
    : accepted ? null : 'sharedInvite.tickNeeded'
  const origin = t(arrived?.fromClipboard ? 'sharedInvite.fromClipboard' : 'sharedInvite.fromLink')
  const cancel = () => onCancel(!isOver)
  return (
    <Dialog open onOpenChange={open => { if (!open && !contacting) cancel() }}>
      <DialogContent
        data-testid="shared-add-dialog"
        data-takes-invite=""
        hasCloseButton={false}
        overlayClassName="bg-black/38"
        className="block max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-[480px] overflow-y-auto rounded-2xl p-0 text-body"
        onInteractOutside={event => event.preventDefault()}
        onOpenAutoFocus={event => {
          // Nobody pressed anything here yet when a link opened it: Enter is to do nothing.
          if (!arrived) return
          event.preventDefault()
          title.current?.focus()
        }}
        onCloseAutoFocus={event => {
          const box = shownComposer()
          if (!box) return
          event.preventDefault()
          box.focus()
        }}
      >
        <form
          className="flex flex-col gap-3.5 px-[22px] pt-[22px]"
          onSubmit={event => {
            event.preventDefault()
            void add()
          }}
        >
          <div className="flex items-center gap-3">
            {readable ? (
              <span aria-hidden="true" className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-[17px] text-primary-foreground">
                {initialOf(readable.sharerName)}
              </span>
            ) : null}
            <div className="min-w-0">
              <DialogTitle ref={title} tabIndex={-1} className="font-semibold text-lg leading-6 outline-none [overflow-wrap:anywhere]" data-testid="shared-add-title">
                {readable ? t('sharedInvite.title', { name: readable.sharerName })
                  : t(fromLink ? 'settings.models.shared.linkUnavailableTitle' : 'settings.models.shared.addTitle')}
              </DialogTitle>
              <DialogDescription className="text-xs leading-[17px]">
                {fromLink ? origin : t('settings.models.shared.inviteHint')}
              </DialogDescription>
            </div>
          </div>
          {fromLink ? null : <InviteField reading={reading} hint="" problem={unreadable} disabled={contacting} autoFocus />}
          {linkProblem ? null : startOver}
          {arrived ? <Announced key={arrived.seq} text={origin} /> : null}
          {readable ? <Facts preview={readable} now={now} isSignedIn={userId !== null} canSignIn={!isOver && !contacting} /> : null}
          {linkProblem ? (
            <div role="alert" className="flex items-start gap-2 rounded-[10px] bg-destructive/10 px-3 py-2 text-destructive" data-testid="shared-invite-problem">
              <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <div>{linkProblem}</div>
            </div>
          ) : null}
          {linkProblem ? startOver : null}
          {readable && !readable.isFixed && userId === null && refused?.isFull ? <SignInHere offer={t('sharedInvite.signInToJoin')} /> : null}
          {readable && !isOver ? (
            <>
              <OwnName
                inputRef={ownBox}
                value={names.own}
                hint={<SeenHint name={readable.sharerName} userId={userId} system={system && shortSystemText(system)} />}
                problem={ownProblem}
                disabled={contacting}
                onChange={names.setOwn}
              />
              <AskedInfo
                name={readable.sharerName}
                asks={readable.asks}
                cannotTell={readable.cannotTell}
                agreed={infoAgreed}
                disabled={contacting}
                onAgree={yes => setInfoFor(yes ? text : '')}
              />
              <PrivacyCard
                name={readable.sharerName}
                userId={userId}
                system={system && systemText(system)}
                accepted={accepted}
                disabled={contacting}
                onAccept={yes => setRiskTaken(yes ? `${userId ?? ''} ${text}` : '')}
              />
              <Fold title={t('sharedInvite.moreOptions')} testId="shared-more-open" className={PANEL_FOLD}>
                <div className="flex flex-col gap-3 pb-1">
                  <LabelledBox
                    label={t('sharedInvite.shownName')}
                    value={names.provider}
                    placeholder={names.unnamed}
                    maxLength={PROVIDER_NAME_MAX}
                    problem={nameProblem}
                    disabled={contacting}
                    onChange={names.setProvider}
                    testId="shared-provider-name"
                  />
                  <DirectSwitch
                    on={direct}
                    hint={t('sharedInvite.directHint', { name: readable.sharerName })}
                    disabled={contacting}
                    onChange={setDirect}
                  />
                </div>
              </Fold>
            </>
          ) : null}
          <div className="sticky bottom-0 -mx-[22px] flex flex-col gap-2 bg-background px-[22px] pb-4">
            <div aria-hidden="true" className="mb-0.5 h-px w-full bg-border" />
            <span id={whyId} role="status" className="text-muted-foreground text-xs leading-[17px] empty:-mt-2" data-testid="shared-add-missing">
              {!readable || isOver ? null
                : contacting ? t('settings.models.shared.contacting', { name: readable.sharerName })
                : missing ? t(missing, { name: readable.sharerName }) : null}
            </span>
            <div className="flex items-stretch justify-end gap-2">
              {isOver ? (
                // The key keeps it apart from the button it replaces: only a new one takes the focus.
                <Button key="close" type="button" size="sm" className={FOOT_BUTTON} autoFocus onClick={cancel} data-testid="shared-add-close">
                  {t('settings.models.shared.linkClose')}
                </Button>
              ) : (
                <>
                  <Button type="button" variant="outline" size="sm" className={FOOT_BUTTON} disabled={contacting} onClick={cancel} data-testid="shared-add-cancel">
                    {t('sharedInvite.notNow')}
                  </Button>
                  <Button
                    type="submit"
                    size="sm"
                    className={FOOT_BUTTON}
                    disabled={!accepted || !asksMet || contacting || nameProblem !== null}
                    aria-describedby={whyId}
                    data-testid="shared-add-confirm"
                  >
                    {t(refused ? 'thread.tryAgain' : 'sharedInvite.accept')}
                  </Button>
                </>
              )}
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const FOOT_BUTTON = 'h-auto min-h-8 min-w-0 whitespace-normal rounded-lg px-3 py-1.5 text-body shadow-none'

/** The first letter of a name, or its first sign where it has no letter. */
const initialOf = (name: string): string => (Array.from(name.trim())[0] ?? '').toLocaleUpperCase()

/** Read out once: a live region says only what changes in it, so the text comes after it. */
function Announced({ text }: { text: string }) {
  const [said, setSaid] = useState('')
  useEffect(() => setSaid(text), [text])
  return <p role="status" className="sr-only" data-testid="shared-link-announced">{said}</p>
}

/** The sharer's name, or with a number after it when a provider is called that already. */
function freeName(name: string, isTaken: (name: string) => boolean): string {
  let free = name
  for (let count = 2; isTaken(free); count += 1) free = `${name} ${count}`
  return free
}

/** The provider's name, proposed for the invite that was read, and the person's own. */
function useNames(readable: Readable | null, isNameTaken: (name: string) => boolean, adding: boolean) {
  const [provider, setProvider] = useState('')
  const preferred = usePreferredName()
  const [own, setOwn] = useState<string | null>(null)
  const [ownAsked, setOwnAsked] = useState(false)
  const sharerName = readable?.sharerName
  const taken = useRef(isNameTaken)
  taken.current = isNameTaken
  /** What it is called when the box is left empty; kept while it is added, as it is listed under this name by then. */
  const unnamed = useRef('')
  if (!adding) unnamed.current = sharerName ? freeName(sharerName, isNameTaken) : ''
  useEffect(() => setProvider(sharerName ? freeName(sharerName, taken.current) : ''), [sharerName])
  return { provider, setProvider, unnamed: unnamed.current, own: own ?? preferred, setOwn, ownAsked, askOwn: () => setOwnAsked(true) }
}

/** A box under its label; what is wrong with it takes the place of the hint. */
function LabelledBox({ label, hint, problem, testId, inputRef, isStrong = false, onChange, ...box }: {
  label: string
  hint?: ReactNode
  value: string
  placeholder?: string
  maxLength?: number
  problem: string | null
  disabled: boolean
  inputRef?: Ref<HTMLInputElement>
  isStrong?: boolean
  onChange: (value: string) => void
  testId: string
}) {
  const id = useId()
  const about = problem ?? hint
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={isStrong ? 'font-semibold' : undefined}>{label}</label>
      <Input
        id={id}
        ref={inputRef}
        autoComplete="off"
        className="h-[34px] rounded-lg px-2.5 text-sm shadow-none"
        aria-invalid={problem !== null}
        aria-describedby={about ? `${id}-about` : undefined}
        onChange={event => onChange(event.target.value)}
        data-testid={testId}
        {...box}
      />
      {about ? (
        <p id={`${id}-about`} role={problem ? 'alert' : undefined} className={problem ? 'text-destructive text-xs leading-[17px]' : 'text-muted-foreground text-xs leading-[17px]'}>
          {about}
        </p>
      ) : null}
    </div>
  )
}

/** What the sharer sees, on one line: a long name is cut, and what stands beside it stays readable. */
function SeenHint({ name, userId, system }: { name: string; userId: string | null; system: string | null }) {
  const t = useT()
  const mark = '\u0000'
  const isKnown = userId !== null
  const text = system
    ? t('sharedInvite.nameAndSystemHint', { name: mark, system: isKnown ? `${t('sharedInvite.userId')} · ${system}` : system })
    : t(isKnown ? 'sharedInvite.nameAndIdHint' : 'sharedInvite.nameHint', { name: mark })
  const [before = '', after = ''] = text.split(mark)
  return (
    <span className="flex whitespace-pre" title={text.replace(mark, () => name)} data-testid="shared-seen-hint">
      {before ? <span className="shrink-0">{before}</span> : null}
      <span className={cn('shrink-[1000] truncate', name.length > 8 ? 'min-w-[4ch]' : 'shrink-0')}>{name}</span>
      <span className="min-w-0 overflow-hidden text-ellipsis">{after}</span>
    </span>
  )
}

function OwnName(props: { inputRef: Ref<HTMLInputElement>; value: string; hint: ReactNode; problem: string | null; disabled: boolean; onChange: (name: string) => void }) {
  const t = useT()
  return <LabelledBox label={t('settings.models.shared.yourNameLabel')} isStrong testId="shared-your-name" {...props} />
}

/** Signs in from here, with the invite left as it is. Nothing where nobody can sign in. */
function SignInHere({ offer }: { offer: string }) {
  const t = useT()
  const account = useAccount()
  const [open, setOpen] = useState(false)
  if (!account) return null
  const { source, state: { attempt } } = account
  return (
    <div className="flex flex-col gap-2.5 rounded-[10px] bg-muted/60 px-3 py-2" data-testid="shared-sign-in">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <span className={attempt ? 'font-semibold' : undefined}>
          {attempt ? waitingText(attempt, t) : offer}
        </span>
        {attempt ? (
          <Button type="button" variant="outline" size="xs" onClick={() => void askAccount(source.conn, 'cancel')} data-testid="shared-sign-in-cancel">
            {t('account.cancel')}
          </Button>
        ) : open ? null : (
          <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)} data-testid="shared-sign-in-open">
            {t('account.signIn')}
          </Button>
        )}
      </div>
      {attempt ? <WaitingHelp key={attempt.id} source={source} attempt={attempt} /> : open ? <div className="pb-1"><SignInButtons source={source} /></div> : null}
    </div>
  )
}

function Facts({ preview, now, isSignedIn, canSignIn }: { preview: Readable; now: number; isSignedIn: boolean; canSignIn: boolean }) {
  const t = useT()
  const locale = useLocale()
  const names = listed(preview.modelNames, t)
  const more = preview.modelCount - preview.modelNames.length
  return (
    <>
      <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm" data-testid="shared-preview">
        <Fact label={t('settings.models.shared.previewModels')}>
          {more > 0 ? t('settings.models.shared.previewMoreModels', { names, count: more }) : names}
        </Fact>
        <Fact label={t('sharedInvite.allowance')}>
          {isSignedIn || preview.isFixed
            ? t(preview.isBudget ? 'settings.models.shared.budgetAmount' : 'settings.models.shared.allowanceAmount', { amount: money(preview.perDay, locale) })
            : t(preview.isBudget ? 'sharedInvite.budgetHalf' : 'sharedInvite.allowanceHalf', { amount: money(halfOf(preview.perDay), locale) })}
        </Fact>
        {preview.sharingEnds > 0 ? (
          <Fact label={t('settings.models.shared.previewEnds')}>{day(preview.sharingEnds, now, locale)}</Fact>
        ) : null}
        <Fact label={t('sharedInvite.acceptBy')}>
          {t('sharedInvite.acceptByValue', { date: day(preview.useBy, now, locale) })}
        </Fact>
      </dl>
      <p className="-mt-2 text-muted-foreground text-xs leading-[17px]">{t('sharedInvite.factsNote')}</p>
      {!isSignedIn && !preview.isFixed && canSignIn ? <SignInHere offer={t(preview.isBudget ? 'sharedInvite.signInForBudget' : 'sharedInvite.signInForAll', { amount: money(preview.perDay, locale) })} /> : null}
    </>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  )
}
