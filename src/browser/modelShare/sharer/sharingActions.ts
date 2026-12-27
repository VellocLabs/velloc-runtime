/**
 * Contract: what this person's own desktop can ask of the running sharer's
 * half (F-47): the `modelSharing.*` actions besides the switch. Each answers
 * `{ ok: true, ... }`, or `{ ok: false, reason }` for a change that was
 * refused; a payload of another shape is the protocol error `bad_payload`.
 *
 * Security: every one of them needs the `full` scope, checked before it gets
 * here. An invite link lets whoever holds it join, so it is answered to the
 * caller only and never published or logged.
 */
import { wireError } from '../../runtimeProtocol'
import { base64UrlDecode } from '../base64url'
import { sha256 } from '../channel/handshake'
import { isDisplayText } from '../invite/inviteBody'
import { writeInvite, type InviteLinks } from '../invite/inviteCode'
import { SHARE_NAME_MAX, type ModelShareOfferRow, type ShareTier } from '../wire'
import type { InsightPersonDay } from '../../../models/usage/requestLogInsights'
import {
  approve, cancelInvite, changeInvite, createInvite, decline, hide, isOpen, markSeen, rename, renewInvite, replaceDevice, revoke,
  setAllowance, setPaused, setPeopleLimit, setSharingEnds, setSpotCount, type Change, type InviteDraft, type InviteEdit, type ShareContext,
} from './people'
import { editSharedModel, type ModelSource, type SharedModelEdit } from './sharedModels'
import { DAILY_ALLOWANCE_MAX, identityOf, type ShareInvite, type ShareState } from './shareState'
import { MICROS_PER_UNIT, dayStartOf, restartCumulative } from './spending'

export type SharingActionPorts = {
  state(): ShareState
  change<T>(step: (state: ShareState, ctx: ShareContext) => Change<T>): Promise<Change<T>>
  models: ModelSource
  offered(): readonly ModelShareOfferRow[]
  /** Reads the shared models' facts again after one was changed. */
  refresh(): Promise<void>
  longTermPublic: CryptoKey
  /** Dials the relay again now. */
  retryRelay(): void
  /** The usage log's rows of shared requests from `from` on, by local day. */
  usage(from: number): Promise<readonly InsightPersonDay[]>
  now(): number
}

/** One person's use of one model on one day; `person` is null for someone no longer known here. */
export type SharedUsageRow = {
  person: string | null
  name: string | null
  /** Epoch ms of the day's first instant, and of the last request in it. */
  day: number
  lastMs: number
  modelName: string
  /** Without the cancelled ones. */
  requests: number
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number }
  /** Hundredths of a US cent. */
  cost: number
}
export const USAGE_DAYS = [1, 7, 30] as const

type Dict = Record<string, unknown>
type Refused = { ok: false; reason: string }

function fields(payload: unknown, keys: readonly string[]): Dict {
  const known = typeof payload === 'object' && payload !== null && !Array.isArray(payload) &&
    Object.keys(payload).every(key => keys.includes(key))
  if (!known) throw wireError('bad_payload', `wants an object with only: ${keys.join(', ')}`)
  return payload as Dict
}

const isLimit = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= DAILY_ALLOWANCE_MAX

export type SharingRules = Partial<
  Pick<ShareState, 'sharerName' | 'effortCapped' | 'totalDailyLimit' | 'cumulativeLimit' | 'peopleLimit' | 'spotCount'>
>
const RULE_KEYS = ['sharerName', 'effortCapped', 'totalDailyLimit', 'cumulativeLimit', 'peopleLimit', 'spotCount'] as const

/** Applies all of `rules` or none. */
export function changeRules(state: ShareState, rules: SharingRules): Change {
  const { sharerName, effortCapped, totalDailyLimit, cumulativeLimit, peopleLimit, spotCount } = rules
  if (sharerName !== undefined && !isDisplayText(sharerName, SHARE_NAME_MAX)) return { ok: false, reason: 'bad_value' }
  if (effortCapped !== undefined && typeof effortCapped !== 'boolean') return { ok: false, reason: 'bad_value' }
  for (const limit of [totalDailyLimit, cumulativeLimit]) {
    if (limit !== undefined && !isLimit(limit)) return { ok: false, reason: 'bad_value' }
  }
  let next: ShareState = {
    ...state,
    ...(sharerName !== undefined ? { sharerName } : {}),
    ...(effortCapped !== undefined ? { effortCapped } : {}),
    ...(totalDailyLimit !== undefined ? { totalDailyLimit } : {}),
    ...(cumulativeLimit !== undefined ? { cumulativeLimit } : {}),
  }
  for (const [value, set] of [[peopleLimit, setPeopleLimit], [spotCount, setSpotCount]] as const) {
    if (value === undefined) continue
    const changed = set(next, value)
    if (!changed.ok) return changed
    next = changed.state
  }
  return { ok: true, state: next, value: null }
}

const TIERS: readonly unknown[] = ['light', 'regular', 'generous', 'custom'] satisfies ShareTier[]
const DRAFT_KEYS = ['label', 'places', 'needsApproval', 'tier', 'dailyAllowance', 'sharingEnds']

function readDraft(payload: unknown): InviteDraft {
  const { label, places, needsApproval, tier, dailyAllowance, sharingEnds } = fields(payload, DRAFT_KEYS)
  const wellFormed = typeof label === 'string' && typeof places === 'number' && typeof needsApproval === 'boolean' &&
    TIERS.includes(tier) && typeof dailyAllowance === 'number' && typeof sharingEnds === 'number'
  if (!wellFormed) throw wireError('bad_payload', 'not an invite draft')
  return { label, places, needsApproval, tier: tier as ShareTier, dailyAllowance, sharingEnds }
}

const INVITE_NAMES_MAX = 8
const INVITE_NAME_LENGTH = 80

/** The link for `invite`, as `state` stands now. The sharer needs a name first. */
export async function inviteLinks(
  state: ShareState,
  invite: ShareInvite,
  models: readonly ModelShareOfferRow[],
  longTermPublic: CryptoKey,
): Promise<InviteLinks> {
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', longTermPublic))
  return writeInvite({
    room: await sha256(base64UrlDecode(state.hostToken)!),
    inviteId: base64UrlDecode(invite.id)!,
    knock: base64UrlDecode(invite.knock)!,
    sharerFingerprint: await sha256(publicKey),
    redeemCode: base64UrlDecode(invite.redeemCode)!,
    snapshot: {
      sharerName: state.sharerName,
      modelNames: models.map(model => model.displayName).filter(name => isDisplayText(name, INVITE_NAME_LENGTH)).slice(0, INVITE_NAMES_MAX),
      modelCount: models.length,
      dailyAllowance: invite.dailyAllowance,
      useBy: invite.useBy,
      sharingEnds: invite.sharingEnds,
      places: invite.places,
      needsApproval: invite.needsApproval,
    },
  })
}

export type PersonEdit = { name?: string; tier?: ShareTier; dailyAllowance?: number; sharingEnds?: number }

/** Applies all of `edit` or none. An amount and its tier go together. */
export function changePerson(state: ShareState, now: number, id: string, edit: PersonEdit): Change {
  const { name, tier, dailyAllowance, sharingEnds } = edit
  let next: Change = state.credentials.some(credential => credential.id === id)
    ? { ok: true, state, value: null }
    : { ok: false, reason: 'not_found' }
  if (name !== undefined && next.ok) next = rename(next.state, id, name)
  if (tier !== undefined && dailyAllowance !== undefined && next.ok) next = setAllowance(next.state, id, tier, dailyAllowance)
  if (sharingEnds !== undefined && next.ok) next = setSharingEnds(next.state, now, id, sharingEnds)
  return next
}

/** What both a person and an unused invite can be changed to; `nameKey` is what the name is called. */
function readEdit(payload: unknown, nameKey: 'name' | 'label'): Dict & { id: string } {
  const edit = fields(payload, ['id', nameKey, 'tier', 'dailyAllowance', 'sharingEnds'])
  const has = (key: string, type: string): boolean => edit[key] === undefined || typeof edit[key] === type
  const wellFormed = typeof edit.id === 'string' && has(nameKey, 'string') && has('dailyAllowance', 'number') &&
    has('sharingEnds', 'number') && (edit.tier === undefined || TIERS.includes(edit.tier)) &&
    (edit.tier === undefined) === (edit.dailyAllowance === undefined)
  if (!wellFormed) throw wireError('bad_payload', 'not a change of one person or invite')
  return edit as Dict & { id: string }
}

function readId(payload: unknown, more: Record<string, 'boolean' | 'number'> = {}, optional = false): Dict & { id: string } {
  const read = fields(payload, ['id', ...Object.keys(more)])
  const wellFormed = typeof read.id === 'string' &&
    Object.entries(more).every(([key, type]) => typeof read[key] === type || (optional && read[key] === undefined))
  if (!wellFormed) throw wireError('bad_payload', `wants an id${Object.keys(more).map(key => ` and ${key}`).join('')}`)
  return read as Dict & { id: string }
}

export function createSharingActions(ports: SharingActionPorts): (action: string, payload: unknown) => Promise<unknown> {
  const outcome = <T extends object | null>(changed: Change<T>): ({ ok: true } & object) | Refused =>
    changed.ok ? { ok: true, ...(changed.value ?? {}) } : { ok: false, reason: changed.reason }

  const linksFor = async (invite: ShareInvite): Promise<object> => ({
    ok: true,
    inviteId: invite.id,
    useBy: invite.useBy,
    ...(await inviteLinks(ports.state(), invite, ports.offered(), ports.longTermPublic)),
  })
  const nameNeeded = (): Refused | null => (ports.state().sharerName === '' ? { ok: false, reason: 'name_needed' } : null)

  const seconds = (): number => Math.floor(ports.now() / 1000)
  const linked = async (made: Change<ShareInvite>): Promise<object> => (made.ok ? linksFor(made.value) : outcome(made))

  const usage = async (days: number): Promise<SharedUsageRow[]> => {
    const rows = await ports.usage(dayStartOf(ports.now(), days - 1))
    const names = new Map<string, string>()
    for (const { provider, model } of rows) {
      const key = JSON.stringify([provider, model])
      if (!names.has(key)) names.set(key, (await ports.models.find(provider, model))?.displayName ?? model)
    }
    const people = new Map(ports.state().credentials.map(credential => [identityOf(credential), credential]))
    return rows.map(row => {
      const person = people.get(row.person)
      return {
        person: person?.id ?? null,
        name: person?.name ?? null,
        day: row.start,
        lastMs: row.lastMs,
        modelName: names.get(JSON.stringify([row.provider, row.model]))!,
        requests: row.requests - row.aborted,
        tokens: { input: row.inputTokens, output: row.outputTokens, cacheRead: row.cacheReadTokens, cacheWrite: row.cacheWriteTokens },
        cost: Math.round(row.costMicros / MICROS_PER_UNIT),
      }
    })
  }

  return async (action, payload) => {
    switch (action) {
      case 'listModels': {
        fields(payload ?? {}, [])
        const edits = ports.state().models
        return {
          models: (await ports.models.list()).map(facts => {
            const edit = edits.find(model => model.providerId === facts.providerId && model.modelId === facts.modelId)
            return {
              ...facts,
              shared: edit?.shared ?? false,
              ownPrice: edit?.ownPrice ?? null,
              defaultPrice: edit?.defaultPrice ?? null,
              highestTier: edit?.highestTier ?? null,
            }
          }),
          medianPrice: await ports.models.medianPrice(),
        }
      }
      case 'setModel': {
        const edit = fields(payload, ['providerId', 'modelId', 'shared', 'ownPrice', 'highestTier'])
        const wellFormed = typeof edit.providerId === 'string' && typeof edit.modelId === 'string' &&
          (edit.shared === undefined || typeof edit.shared === 'boolean') &&
          (edit.highestTier === undefined || edit.highestTier === null || typeof edit.highestTier === 'string') &&
          (edit.ownPrice === undefined || typeof edit.ownPrice === 'object')
        if (!wellFormed) throw wireError('bad_payload', 'not a change of one model')
        const wanted = edit as SharedModelEdit
        const facts = await ports.models.find(wanted.providerId, wanted.modelId)
        const median = wanted.shared ? await ports.models.medianPrice() : null
        const changed = await ports.change((state, ctx) => editSharedModel(state, ctx, wanted, facts, median))
        if (changed.ok) await ports.refresh()
        return outcome(changed)
      }
      case 'setRules': {
        const rules = fields(payload, RULE_KEYS) as SharingRules
        return outcome(await ports.change(state => changeRules(state, rules)))
      }
      case 'createInvite': {
        const draft = readDraft(payload)
        const refused = nameNeeded()
        if (refused) return refused
        const made = await ports.change((state, ctx) => createInvite(state, ctx, draft))
        return linked(made)
      }
      case 'changeInvite': {
        const { id, ...edit } = readEdit(payload, 'label')
        return outcome(await ports.change(state => changeInvite(state, seconds(), id, edit as InviteEdit)))
      }
      case 'cancelInvite': {
        const { id } = readId(payload)
        return outcome(await ports.change(state => cancelInvite(state, id)))
      }
      case 'renewInvite': {
        const { id, sharingEnds } = readId(payload, { sharingEnds: 'number' }, true)
        return nameNeeded() ?? linked(await ports.change((state, ctx) => renewInvite(state, ctx, id, sharingEnds as number | undefined)))
      }
      case 'inviteAgain': {
        const { id, sharingEnds } = readId(payload, { sharingEnds: 'number' }, true)
        return nameNeeded() ?? linked(await ports.change((state, ctx) => replaceDevice(state, ctx, id, sharingEnds as number | undefined)))
      }
      case 'pausePerson': {
        const { id, paused } = readId(payload, { paused: 'boolean' })
        return outcome(await ports.change(state => setPaused(state, id, paused as boolean)))
      }
      case 'changePerson': {
        const { id, ...edit } = readEdit(payload, 'name')
        return outcome(await ports.change(state => changePerson(state, seconds(), id, edit as PersonEdit)))
      }
      case 'answerPerson': {
        const { id, allow } = readId(payload, { allow: 'boolean' })
        return outcome(await ports.change(state => (allow ? approve(state, id) : decline(state, seconds(), id))))
      }
      case 'stopPerson': {
        const { id } = readId(payload)
        return outcome(await ports.change(state => revoke(state, seconds(), id)))
      }
      case 'hidePerson': {
        const { id } = readId(payload)
        return outcome(await ports.change(state => hide(state, seconds(), id)))
      }
      case 'markSeen': {
        fields(payload ?? {}, [])
        return outcome(await ports.change(state => ({ ok: true, state: markSeen(state), value: null })))
      }
      case 'retryRelay': {
        fields(payload ?? {}, [])
        ports.retryRelay()
        return { ok: true }
      }
      case 'usage': {
        const { days } = fields(payload, ['days'])
        if (!(USAGE_DAYS as readonly unknown[]).includes(days)) throw wireError('bad_payload', `days is one of ${USAGE_DAYS.join(', ')}`)
        return { rows: await usage(days as number) }
      }
      case 'inviteLink': {
        const { inviteId } = fields(payload, ['inviteId'])
        const invite = ports.state().invites.find(({ id }) => id === inviteId)
        if (!invite) return { ok: false, reason: 'not_found' }
        if (!isOpen(invite, Math.floor(ports.now() / 1000)) || invite.used >= invite.places) return { ok: false, reason: 'wrong_state' }
        return nameNeeded() ?? linksFor(invite)
      }
      case 'restartCumulative': {
        fields(payload ?? {}, [])
        return outcome(await ports.change(state => ({ ok: true, state: restartCumulative(state, ports.now()), value: null })))
      }
      default:
        throw wireError('unknown_route', `modelSharing has no action '${action}'`)
    }
  }
}
