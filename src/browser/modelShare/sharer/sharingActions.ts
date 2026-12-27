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
import { createInvite, isOpen, setPeopleLimit, setSpotCount, type Change, type InviteDraft, type ShareContext } from './people'
import { editSharedModel, type ModelSource, type SharedModelEdit } from './sharedModels'
import { DAILY_ALLOWANCE_MAX, type ShareInvite, type ShareState } from './shareState'
import { restartCumulative } from './spending'

export type SharingActionPorts = {
  state(): ShareState
  change<T>(step: (state: ShareState, ctx: ShareContext) => Change<T>): Promise<Change<T>>
  models: ModelSource
  offered(): readonly ModelShareOfferRow[]
  /** Reads the shared models' facts again after one was changed. */
  refresh(): Promise<void>
  longTermPublic: CryptoKey
  now(): number
}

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
        return made.ok ? linksFor(made.value) : outcome(made)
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
