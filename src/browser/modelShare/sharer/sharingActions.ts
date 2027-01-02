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
import { isDisplayText, readAsks, type ShareAsk } from '../invite/inviteBody'
import { writeInvite, type InviteLinks } from '../invite/inviteCode'
import { SHARE_NAME_MAX, type ModelShareOfferRow, type ShareTier } from '../wire'
import type { InsightPersonDay } from '../../../models/usage/requestLogInsights'
import { readRateText } from '../bill/price'
import {
  changePerson, changeShare, createShare, deleteShare, invitedBy, markSeen, pauseComputer, pauseShare, removeComputer, removePerson, replaceDevice, restartShare,
  shareOf, type Change, type PersonEdit, type ShareContext, type ShareDraft,
} from './people'
import { choiceProblem, modelsFrom, priceOf, withPrices, type ModelChoice, type ModelSource } from './sharedModels'
import { identityOf, type SharedModel, type ShareInvite, type ShareState } from './shareState'
import { PEOPLE_LIMIT_MAX } from './limits'
import { MICROS_PER_UNIT, dayStartOf } from './spending'
import { USAGE_DAYS, type SharedUsageRow } from './usageRows'

export type SharingActionPorts = {
  state(): ShareState
  change<T>(step: (state: ShareState, ctx: ShareContext) => Change<T>): Promise<Change<T>>
  models: ModelSource
  /** The models of one share as its people see them. */
  offered(share: string): readonly ModelShareOfferRow[]
  /** Reads the shared models' facts again after one was changed. */
  refresh(): Promise<void>
  /** Of this sharer's key, base64url. */
  fingerprint: string
  /** Puts text on the computer's clipboard; false when that could not be done. */
  copy(text: string): Promise<boolean>
  /** Dials the relay again now. */
  retryRelay(): void
  /** The usage log's rows of shared requests from `from` on, by local day. */
  usage(from: number): Promise<readonly InsightPersonDay[]>
  now(): number
  /** The person gave this name with a new share. */
  onName?(name: string): void
}

type Dict = Record<string, unknown>
type Refused = { ok: false; reason: string }

function fields(payload: unknown, keys: readonly string[]): Dict {
  const known = typeof payload === 'object' && payload !== null && !Array.isArray(payload) &&
    Object.keys(payload).every(key => keys.includes(key))
  if (!known) throw wireError('bad_payload', `wants an object with only: ${keys.join(', ')}`)
  return payload as Dict
}

type Kind = 'string' | 'number' | 'boolean'
const DRAFT_KINDS = {
  label: 'string', places: 'number', tier: 'string', dailyAllowance: 'number', sharingEnds: 'number',
  effortCapped: 'boolean', windowLimit: 'number', totalLimit: 'number', spotCount: 'number',
} as const satisfies Record<Exclude<keyof ShareDraft, 'asks' | 'approval'>, Kind>
const TIERS: readonly unknown[] = ['light', 'regular', 'generous', 'custom'] satisfies ShareTier[]

function readModels(value: unknown): ModelChoice[] {
  if (!Array.isArray(value)) throw wireError('bad_payload', 'models is a list')
  return value.map((one: unknown) => {
    const { providerId, modelId, highestTier } = fields(one, ['providerId', 'modelId', 'highestTier'])
    if (typeof providerId !== 'string' || typeof modelId !== 'string' || (highestTier !== null && typeof highestTier !== 'string')) {
      throw wireError('bad_payload', 'not a model of a share')
    }
    return { providerId, modelId, highestTier }
  })
}

/** What a share is made with, beside `also`; with `whole` nothing but `asks`, which is then nothing, and `approval` may be missing. */
function readShare(payload: unknown, also: 'id' | 'sharerName', whole: boolean) {
  const { models, asks: wanted, approval, ...given } = fields(payload, [also, 'models', 'asks', 'approval', ...Object.keys(DRAFT_KINDS)])
  const kinds = Object.entries({ [also]: 'string', ...DRAFT_KINDS })
  const wellFormed = kinds.every(([key, kind]) => typeof given[key] === kind || (!whole && key !== also && given[key] === undefined)) &&
    (given.tier === undefined || TIERS.includes(given.tier)) && !(whole && models === undefined)
  const asks = wanted === undefined ? (whole ? [] : undefined) : readAsks(wanted)
  if (!wellFormed || asks === null || (approval !== undefined && typeof approval !== 'boolean')) throw wireError('bad_payload', 'not a share')
  const { [also]: about, ...draft } = given
  return { about: about as string, draft: { ...draft, ...(asks ? { asks } : {}), ...(approval !== undefined ? { approval } : {}) } as Partial<ShareDraft>, models: models === undefined ? null : readModels(models) }
}

/** Longer than any invite with its sentence. */
const COPY_MAX = 8_192
const INVITE_NAMES_MAX = 8
const INVITE_NAME_LENGTH = 80

/** The link for `invite`, as `state` stands now. `isFixed`: its allowance is not halved for who is not signed in; `isBudget`: it never begins anew. */
export async function inviteLinks(
  state: ShareState,
  invite: ShareInvite,
  models: readonly ModelShareOfferRow[],
  asks: readonly ShareAsk[],
  fingerprint: string,
  isFixed = false,
  isBudget = false,
): Promise<InviteLinks> {
  return writeInvite({
    room: await sha256(base64UrlDecode(state.hostToken)!),
    inviteId: base64UrlDecode(invite.id)!,
    knock: base64UrlDecode(invite.knock)!,
    sharerFingerprint: base64UrlDecode(fingerprint)!,
    redeemCode: base64UrlDecode(invite.redeemCode)!,
    snapshot: {
      sharerName: state.sharerName,
      modelNames: models.map(model => model.displayName).filter(name => isDisplayText(name, INVITE_NAME_LENGTH)).slice(0, INVITE_NAMES_MAX),
      modelCount: models.length,
      dailyAllowance: invite.start,
      useBy: invite.useBy,
      sharingEnds: invite.sharingEnds,
      // A share can have more over its whole life than a link may say, which is how many it can hold at once.
      places: Math.min(invite.places, PEOPLE_LIMIT_MAX),
      asks,
      ...(isFixed ? { isFixed: true as const } : {}),
      ...(isBudget ? { isBudget: true as const } : {}),
    },
  })
}

function readId(payload: unknown, more: Record<string, Kind> = {}): Dict & { id: string } {
  const read = fields(payload, ['id', ...Object.keys(more)])
  const wellFormed = typeof read.id === 'string' && Object.entries(more).every(([key, type]) => typeof read[key] === type)
  if (!wellFormed) throw wireError('bad_payload', `wants an id${Object.keys(more).map(key => ` and ${key}`).join('')}`)
  return read as Dict & { id: string }
}

const EDIT_KINDS = { name: 'string', allowance: 'number', extraToday: 'number', added: 'number', paused: 'boolean', approved: 'boolean' } as const satisfies Record<keyof PersonEdit, Kind>

function readPersonEdit(payload: unknown): { id: string; edit: PersonEdit } {
  const { id, ...edit } = fields(payload, ['id', ...Object.keys(EDIT_KINDS)])
  const wellFormed = typeof id === 'string' && Object.entries(EDIT_KINDS).every(([key, kind]) =>
    edit[key] === undefined || typeof edit[key] === kind || (key === 'allowance' && edit[key] === null))
  if (!wellFormed) throw wireError('bad_payload', 'wants an id and what is to change about that person')
  return { id, edit }
}

export function createSharingActions(ports: SharingActionPorts): (action: string, payload: unknown) => Promise<unknown> {
  const outcome = <T extends object | null>(changed: Change<T>): ({ ok: true } & object) | Refused =>
    changed.ok ? { ok: true, ...(changed.value ?? {}) } : { ok: false, reason: changed.reason }

  const linksFor = async (made: Change<ShareInvite>): Promise<object> => {
    if (!made.ok) return outcome(made)
    const invite = made.value
    const state = ports.state()
    const person = state.credentials.find(({ id }) => id === invite.forCredential)
    const share = person?.share ?? invite.id
    const own = person?.ownStart ?? null
    return {
      ok: true,
      inviteId: invite.id,
      useBy: invite.useBy,
      ...(await inviteLinks(
        state, own === null ? invite : { ...invite, start: own }, ports.offered(share), shareOf(state, share)?.asks ?? [], ports.fingerprint,
        // The whole of the link's stays theirs too, once their account is known.
        own !== null || !!person?.user,
        shareOf(state, share)?.balance.period === 'none',
      )),
    }
  }
  const seconds = (): number => Math.floor(ports.now() / 1000)

  const usage = async (days: number): Promise<SharedUsageRow[]> => {
    // A router's refused tries are sends of their own: nobody used the model there.
    const rows = (await ports.usage(dayStartOf(ports.now(), days - 1))).filter(
      row => row.requests > row.aborted + row.unanswered || row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens > 0,
    )
    const names = new Map<string, string>()
    for (const { provider, model } of rows) {
      const key = JSON.stringify([provider, model])
      if (!names.has(key)) names.set(key, (await ports.models.find(provider, model))?.displayName ?? model)
    }
    const { credentials } = ports.state()
    const computers = new Map(credentials.map(credential => [identityOf(credential), credential]))
    const listed = new Set(credentials.filter(({ hidden }) => !hidden).map(({ person }) => person))
    const merged = new Map<string, SharedUsageRow & { micros: number }>()
    for (const row of rows) {
      const computer = computers.get(row.person)
      const person = computer?.person ?? null
      const rate = readRateText(row.rate)
      const modelName = names.get(JSON.stringify([row.provider, row.model]))!
      const key = JSON.stringify([person, row.start, modelName, rate])
      const same = merged.get(key)
      const micros = (same?.micros ?? 0) + row.costMicros
      const { input = 0, output = 0, cacheRead = 0, cacheWrite = 0 } = same?.tokens ?? {}
      merged.set(key, {
        person,
        name: computer?.name ?? null,
        removed: person === null || !listed.has(person),
        day: row.start,
        lastMs: Math.max(same?.lastMs ?? 0, row.lastMs),
        modelName,
        requests: (same?.requests ?? 0) + row.requests - row.aborted - row.unanswered,
        tokens: {
          input: input + row.inputTokens, output: output + row.outputTokens,
          cacheRead: cacheRead + row.cacheReadTokens, cacheWrite: cacheWrite + row.cacheWriteTokens,
        },
        cost: Math.round(micros / MICROS_PER_UNIT),
        rate,
        micros,
      })
    }
    return Array.from(merged.values(), ({ micros: _micros, ...row }) => row)
  }

  return async (action, payload) => {
    switch (action) {
      case 'listModels': {
        const { share } = fields(payload ?? {}, ['share'])
        if (share !== undefined && typeof share !== 'string') throw wireError('bad_payload', 'share is an id')
        const listed = await ports.models.list()
        // What the share holds is told too when this person no longer picks it, so that it can be taken out.
        const held = share === undefined ? [] : shareOf(ports.state(), share)?.models ?? []
        const unlisted = await Promise.all(held
          .filter(model => !listed.some(({ providerId, modelId }) => providerId === model.providerId && modelId === model.modelId))
          .map(model => ports.models.find(model.providerId, model.modelId)))
        return { models: [...listed, ...unlisted.filter(facts => facts !== null)].map(facts => ({
          ...facts, price: priceOf(facts, held.find(({ providerId, modelId }) => providerId === facts.providerId && modelId === facts.modelId)),
        })) }
      }
      case 'createShare': {
        const { period = 'day', ...given } = typeof payload === 'object' && payload !== null ? (payload as Dict) : {}
        if (period !== 'day' && period !== 'none') throw wireError('bad_payload', 'period is day or none')
        const { about: sharerName, draft, models } = readShare(given, 'sharerName', true)
        if (!isDisplayText(sharerName, SHARE_NAME_MAX)) return { ok: false, reason: 'bad_value' }
        const problem = await choiceProblem(ports.models, models!, [])
        if (problem) return { ok: false, reason: problem }
        const priced = await withPrices(ports.models, models!)
        const made = await ports.change((state, ctx) =>
          createShare({ ...state, sharerName }, ctx, { ...(draft as ShareDraft), period }, modelsFrom(ctx, priced, [])))
        // The link names the models, so what they are has to be known first.
        if (made.ok) {
          ports.onName?.(sharerName)
          await ports.refresh()
        }
        return linksFor(made)
      }
      case 'changeShare': {
        const { about: id, draft, models } = readShare(payload, 'id', false)
        const held = (state: ShareState): readonly SharedModel[] => shareOf(state, id)?.models ?? []
        const problem = models && (await choiceProblem(ports.models, models, held(ports.state())))
        if (problem) return { ok: false, reason: problem }
        const priced = models && (await withPrices(ports.models, models))
        const changed = await ports.change((state, ctx) =>
          changeShare(state, ctx, id, { ...draft, ...(priced ? { models: modelsFrom(ctx, priced, held(state)) } : {}) }))
        if (changed.ok) await ports.refresh()
        return outcome(changed)
      }
      case 'pauseShare': {
        const { id, paused } = readId(payload, { paused: 'boolean' })
        return outcome(await ports.change(state => pauseShare(state, id, paused as boolean)))
      }
      case 'restartShare': {
        const { id } = readId(payload)
        return outcome(await ports.change(state => restartShare(state, seconds(), id)))
      }
      case 'deleteShare': {
        const { id } = readId(payload)
        return outcome(await ports.change(state => deleteShare(state, seconds(), id)))
      }
      case 'inviteLink': {
        const { id } = readId(payload)
        return linksFor(await ports.change((state, ctx) => invitedBy(state, ctx, id)))
      }
      case 'inviteAgain': {
        const { id } = readId(payload)
        return linksFor(await ports.change((state, ctx) => replaceDevice(state, ctx, id)))
      }
      case 'changePerson': {
        const { id, edit } = readPersonEdit(payload)
        return outcome(await ports.change((state, ctx) => changePerson(state, ctx, id, edit)))
      }
      case 'removePerson': {
        const { id } = readId(payload)
        return outcome(await ports.change((state, ctx) => removePerson(state, ctx, id)))
      }
      case 'pauseComputer': {
        const { id, paused } = readId(payload, { paused: 'boolean' })
        return outcome(await ports.change((state, ctx) => pauseComputer(state, ctx, id, paused as boolean)))
      }
      case 'removeComputer': {
        const { id } = readId(payload)
        return outcome(await ports.change((state, ctx) => removeComputer(state, ctx, id)))
      }
      case 'markSeen': {
        fields(payload ?? {}, [])
        return outcome(await ports.change(state => ({ ok: true, state: markSeen(state), value: null })))
      }
      case 'setDirect': {
        const { on } = fields(payload, ['on'])
        if (typeof on !== 'boolean') throw wireError('bad_payload', 'on is true or false')
        return outcome(await ports.change(state => ({ ok: true, state: { ...state, direct: on }, value: null })))
      }
      case 'retryRelay': {
        fields(payload ?? {}, [])
        ports.retryRelay()
        return { ok: true }
      }
      case 'copyText': {
        const { text } = fields(payload, ['text'])
        if (typeof text !== 'string' || text === '' || text.length > COPY_MAX) throw wireError('bad_payload', 'wants a text')
        return { ok: true, copied: await ports.copy(text) }
      }
      case 'usage': {
        const { days } = fields(payload, ['days'])
        if (!(USAGE_DAYS as readonly unknown[]).includes(days)) throw wireError('bad_payload', `days is one of ${USAGE_DAYS.join(', ')}`)
        return { rows: await usage(days as number) }
      }
      default:
        throw wireError('unknown_route', `modelSharing has no action '${action}'`)
    }
  }
}
