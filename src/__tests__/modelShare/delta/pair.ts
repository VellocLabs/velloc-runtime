import { requestHash } from '../../../browser/modelShare/delta/requestDelta'
import { createRequestBases, type RequestBases, type RequestBasesLimits } from '../../../browser/modelShare/delta/requestBases'
import { createSharedSource } from '../../../browser/modelShare/consumer/sharedSource'
import type { SharedProviderRecord } from '../../../browser/modelShare/consumer/sharedProviders'
import type { LiveConnection, ReplyTaker, SharerConnection } from '../../../browser/modelShare/consumer/sharerConnection'
import type { SharedFailure } from '../../../browser/modelShare/consumer/failures'
import { SHARE_REQUEST_LIMITS, createShareRequests, type ShareRequestLimits, type ShareRequests } from '../../../browser/modelShare/sharer/shareRequests'
import { readShareRequest } from '../../../browser/modelShare/sharer/requestReader'
import type { ShareState } from '../../../browser/modelShare/sharer/shareState'
import { RuntimeRequestError } from '../../../browser/runtimeClient/RuntimeConnection'
import type { WireError } from '../../../browser/runtimeProtocol'
import type { BridgeModelRequestPayload } from '../../../browser/bridge/protocol/nexus_llm'
import { NOW, credential, facts, fakeProvider, freshState, mint, shared, sharedModel, sourceOf, usageDelta, type FakeProvider } from '../sharer/fixtures'

export type Conversation = Pick<BridgeModelRequestPayload, 'messages' | 'tools' | 'systemPrompt' | 'maxOutputTokens'> & { thinkingTier?: string }

/** As it goes out, under an id of its own. */
export const enveloped = (request: unknown): { id: string; request: unknown } => ({ id: mint(16), request })

/** What one request took on the wire and what came of it. */
export type Sent = {
  /** One entry per message to the sharer. */
  how: ('whole' | 'change' | 'piece')[]
  /** Bytes of the JSON of all of them. */
  bytes: number
  /** Bytes of the request as a whole. */
  wholeBytes: number
  payloads: Record<string, unknown>[]
  failure: SharedFailure | null
  /** Whether the sharer's provider got the request exactly as a whole one would have reached it. */
  exact: boolean
}

export type Pair = {
  send(conversation: Conversation, signal?: AbortSignal): Promise<Sent>
  state: ShareState
  credentialId: string
  provider: FakeProvider
  /** Replaces the sharer's side, as turning sharing off and on does. */
  restart(): Promise<void>
  requests(): ShareRequests
  ownBases: RequestBases
  /** Stands between the two; answers instead of the sharer when it returns something. */
  between: ((payload: Record<string, unknown>, pass: () => Promise<unknown>) => Promise<unknown>) | null
  rows: number
  clock: { ms: number }
}

const text = (value: unknown): string => JSON.stringify(value)
export const bytesOf = (value: unknown): number => new TextEncoder().encode(text(value)).byteLength
export const hashOf = (value: unknown): Promise<string> => requestHash(new TextEncoder().encode(text(value)))

/** Both ends of the request path, joined by JSON as the channel does it. The provider answers every request at once. */
export async function pairOf(limits: Partial<ShareRequestLimits> = {}, ownLimits?: RequestBasesLimits): Promise<Pair> {
  const model = sharedModel()
  const clock = { ms: NOW * 1000 }
  const share = shared(await freshState(), { dailyAllowance: 100_000_000, totalLimit: 100_000_000 }, [model])
  const person = credential(share.value.id, { start: 100_000_000 })
  const state = { ...share.state, credentials: [person] }
  const takers = new Map<string, ReplyTaker>()
  const make = (): ShareRequests => createShareRequests({
    state: () => pair.state,
    credential: id => pair.state.credentials.find(row => row.id === id),
    apply: async step => { pair.state = step(pair.state) },
    keep: async step => { pair.state = step(pair.state) },
    identify: async () => undefined,
    fingerprint: mint(32),
    models: sourceOf(facts()),
    send: () => pair.provider.via,
    record: () => void (pair.rows += 1),
    takeSpot: () => true,
    endReply: () => undefined,
    providerAnswered: () => undefined,
    endAccess: () => undefined,
    replyPath: () => ({
      relayed: false,
      isBehind: () => false,
      push: part => takers.get(part.id)?.part(JSON.parse(text(part))),
    }),
    now: () => clock.ms,
    log: () => undefined,
  }, { ...SHARE_REQUEST_LIMITS, perMinute: 1000, gatherMs: 0, ...limits })
  let sharer!: ShareRequests
  let sent: Sent
  let failure: SharedFailure | null = null
  const caller = { connectionId: 'c', credentialId: person.id, signal: new AbortController().signal }

  const live: LiveConnection = {
    way: 'relay',
    async request(action, payload, { signal }) {
      const whole = JSON.parse(text(payload)) as Record<string, unknown>
      if (action !== 'streamStart') return sharer.cancel(caller, whole)
      const received = whole.request as Record<string, unknown>
      sent.how.push('piece' in received ? 'piece' : 'diff' in received ? 'change' : 'whole')
      sent.bytes += bytesOf(received)
      sent.payloads.push(received)
      const before = pair.provider.calls.length
      const pass = async (): Promise<unknown> => {
        try {
          return JSON.parse(text(await sharer.start(caller, whole)))
        } catch (error) {
          throw new RuntimeRequestError(error as WireError, 'modelShare.streamStart')
        }
      }
      const gone = new Promise<never>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new RuntimeRequestError({ code: 'cancelled', message: 'aborted' } as WireError, 'modelShare.streamStart')))
      })
      const answer = await Promise.race([pair.between ? pair.between(received, pass) : pass(), gone])
      for (const call of pair.provider.calls.slice(before)) call.push([usageDelta(1, 1)], true)
      return answer
    },
    onReply(id, taker) {
      takers.set(id, taker)
      return () => void takers.delete(id)
    },
    ping: async () => true,
    ensureAlive: async () => undefined,
    offer: new Promise(() => undefined),
    failureOf: error => (error instanceof RuntimeRequestError && error.code === 'bad_payload' ? 'version_mismatch' : 'sharer_offline'),
  }
  const connection: SharerConnection = { heldMs: () => 0, use: task => task(live, false), hold: () => undefined, leaveDirect: () => undefined, close: () => undefined }
  const pair: Pair = {
    state, credentialId: person.id, provider: fakeProvider(), rows: 0, clock, between: null,
    ownBases: createRequestBases(ownLimits),
    requests: () => sharer,
    async restart() {
      await sharer.dispose()
      sharer = make()
    },
    async send(conversation, signal = new AbortController().signal) {
      sent = { how: [], bytes: 0, wholeBytes: 0, payloads: [], failure: null, exact: false }
      let whole: unknown
      const before = pair.provider.calls.length
      await source.run({ providerId: 'shared.1', model: model.row, ...conversation } as never, model.row, {
        signal,
        checkOutgoing: body => { whole = JSON.parse(new TextDecoder().decode(body)) },
        answered: () => undefined,
        push: () => undefined,
      })
      const got = pair.provider.calls.slice(before)
      const wanted = readShareRequest(whole)!
      const { messages, tools, systemPrompt } = got.at(-1)?.payload ?? {}
      const exact = got.length === 1 &&
        text([messages, tools ?? [], systemPrompt ?? []]) === text([wanted.messages, wanted.tools, wanted.system])
      return { ...sent, wholeBytes: bytesOf(whole), failure, exact }
    },
  }
  const source = createSharedSource({
    record: () => ({ credentialId: person.id, offer: null }) as unknown as SharedProviderRecord,
    nameOf: () => 'Sam',
    connection: () => connection,
    bases: pair.ownBases,
    bills: {
      begin: () => ({ id: mint(16), sent: () => undefined, got: () => undefined, over: () => undefined, refused: () => undefined }),
      offered: () => undefined,
      toSend: async () => undefined,
      take: async () => undefined,
      isDisputed: () => false,
      accept: () => undefined,
      dispose: () => undefined,
    },
    ended: (_id, reason) => { failure = reason },
  })
  sharer = make()
  return pair
}
