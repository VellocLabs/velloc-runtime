import type { BrowserBridgeTransport } from '../../../browser/bridge/browserBridgeProtocol'
import type { BridgeModelRequestPayload } from '../../../browser/bridge/protocol/nexus_llm'
import { base64UrlEncode } from '../../../browser/modelShare/base64url'
import { changePerson, createShare, type Change, type ShareContext, type ShareDraft } from '../../../browser/modelShare/sharer/people'
import type { ModelSource, SharableModel } from '../../../browser/modelShare/sharer/sharedModels'
import type { ShareFiles } from '../../../browser/modelShare/sharer/shareStore'
import { DEFAULT_PRICE, dayEndOf } from '../../../browser/modelShare/sharer/spending'
import type { BalanceTerms } from '../../../browser/modelShare/space/settings'
import { NO_SHARE_INFO } from '../../../browser/modelShare/wire'
import { emptyShareState, type ShareCredential, type SharedModel, type ShareInvite, type ShareState } from '../../../browser/modelShare/sharer/shareState'

export const NOW = 1_800_000_000
export const DAY = 24 * 3600

let minted = 0
/** Distinct, well-formed ids in a fixed order. */
export function mint(byteLength: number): string {
  minted += 1
  const bytes = new Uint8Array(byteLength)
  new DataView(bytes.buffer).setUint32(0, minted)
  return base64UrlEncode(bytes)
}

export const at = (now: number): ShareContext => ({ now, random: mint })
/** Unix seconds of the local midnight that ends the day `now` is in. */
export const midnightAfter = (now: number): number => dayEndOf(now * 1000) / 1000

/** Shaped like a device key; not a point on the curve. */
export const deviceKeyText = (seed: number): string => base64UrlEncode(new Uint8Array(65).fill(seed))

type Draft = ShareDraft & { period?: BalanceTerms['period'] }
export const draft = (patch: Partial<Draft> = {}): Draft => ({
  label: 'Ada',
  places: 1,
  tier: 'regular',
  dailyAllowance: 30_000,
  sharingEnds: 0,
  asks: [],
  effortCapped: true,
  windowLimit: 400_000,
  totalLimit: 500_000,
  spotCount: 8,
  ...patch,
})

export async function freshState(patch: Partial<ShareState> = {}): Promise<ShareState> {
  return { ...emptyShareState({ hostToken: mint(32), keyFingerprint: mint(32) }), sharerName: 'Sam', ...patch }
}

export function must<T>(change: Change<T>): { state: ShareState; value: T } {
  if (!change.ok) throw new Error(`refused: ${change.reason}`)
  return change
}

/** `state` with one more share. */
export const shared = (
  state: ShareState,
  patch: Partial<Draft> = {},
  models: readonly SharedModel[] = [sharedModel()],
  now = NOW,
): { state: ShareState; value: ShareInvite } => must(createShare(state, at(now), { ...draft(), ...patch }, models))

/** One change of one person, as the sharer makes it. */
export const setPaused = (state: ShareState, id: string, paused: boolean): Change => changePerson(state, at(NOW), id, { paused })
export const rename = (state: ShareState, id: string, name: string): Change => changePerson(state, at(NOW), id, { name })

/** Someone signed in who joined, and has no computer that a test connects with. */
export const credential = (share: string, patch: Partial<ShareCredential> = {}, id = patch.id ?? mint(16)): ShareCredential => ({
  id, person: id, user: { id: `user-${id}`, checkedAt: NOW }, computerPaused: false, kind: 'invite', inviteId: share, joinedBy: mint(16), knownLink: null, replacedLink: null, share, name: 'Ada', deviceKey: null, knock: null, tier: 'regular',
  start: 30_000, ownStart: null, added: null, budget: null, total: 0, sharingEnds: 0, status: 'active', paused: false, joinedAt: NOW, endedAt: 0,
  nameTyped: false, ownName: null, info: NO_SHARE_INFO, infoTakenBack: false, isNew: false, redeemedAt: NOW, lastUsedAt: 0, hidden: false, ledger: null, billLost: false, closedBills: [], ...patch,
})

export type MemoryFiles = ShareFiles & { stored: Uint8Array | null; aside: Uint8Array | null; writes: number; failing: boolean; writeMs: number }

export function memoryFiles(stored: unknown = null): MemoryFiles {
  const files: MemoryFiles = {
    stored: stored === null ? null : new TextEncoder().encode(typeof stored === 'string' ? stored : JSON.stringify(stored)),
    aside: null,
    writes: 0,
    failing: false,
    writeMs: 0,
    read: async () => files.stored,
    async write(bytes) {
      if (files.writeMs > 0) await new Promise(resolve => setTimeout(resolve, files.writeMs))
      if (files.failing) throw new Error('disk full')
      files.writes += 1
      files.stored = bytes
    },
    async setAside(bytes) {
      files.aside = bytes
    },
  }
  return files
}

export const storedJson = (files: MemoryFiles): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(files.stored!)) as Record<string, unknown>

/** A model at $1 in, $2 out and $0.1 cached per million tokens, so a cost in millionths is easy to work out. */
export const facts = (patch: Partial<SharableModel> = {}): SharableModel => ({
  providerId: 'acme',
  providerLabel: 'Acme',
  modelId: 'acme-large-2031',
  displayName: 'Acme Large',
  contextLength: 200_000,
  maxOutputTokens: 32_000,
  defaultOutputTokens: 8_000,
  thinkingTiers: ['low', 'medium', 'high'],
  defaultThinkingTier: 'medium',
  tools: true,
  images: true,
  pdfs: false,
  listPrice: { input: 1, output: 2, cacheRead: 0.1 },
  local: false,
  router: false,
  oneAtATime: false,
  ...patch,
})

export const sharedModel = (patch: Partial<SharedModel> = {}): SharedModel => ({
  row: mint(16),
  providerId: 'acme',
  modelId: 'acme-large-2031',
  highestTier: null,
  price: null,
  ...patch,
})

export const sourceOf = (...models: SharableModel[]): ModelSource => ({
  list: async () => models,
  find: async (providerId, modelId) =>
    models.find(model => model.providerId === providerId && model.modelId === modelId) ?? null,
  membersOf: async () => new Set(),
  lacksPrices: async () => false,
  priceAt: async () => DEFAULT_PRICE,
  hasProvider: () => true,
  onProvidersChanged: () => () => undefined,
  onModelsChanged: () => () => undefined,
})

export type ProviderCall = {
  payload: BridgeModelRequestPayload
  cancelled: boolean
  /** Gives the reply's next chunks; `done` ends it. */
  push(chunks: object[], done?: boolean): void
}

export type FakeProvider = { via: BrowserBridgeTransport; calls: ProviderCall[]; failing: false | 'no_key' | 'no_host' }

/** The runtime's model path with a provider that answers what a test pushes. A read waits until there is something. */
export function fakeProvider(): FakeProvider {
  type Answer = { chunks: object[]; done: boolean }
  const waiting = new Map<string, { answers: Answer[]; wake: (() => void) | null; call: ProviderCall }>()
  const provider: FakeProvider = {
    calls: [],
    failing: false,
    via: {
      async request(request: { route: { action: string }; payload: unknown }) {
        const { action } = request.route
        if (action === 'streamStart') {
          if (provider.failing === 'no_key') return { ok: false, error: { code: 'bridge_error', message: 'stored_secret_unusable: acme key sk-secret missing' } }
          if (provider.failing) return { ok: false, error: { code: 'disconnected', message: 'the host went away' } }
          const streamId = `up${waiting.size + 1}`
          const entry = { answers: [] as Answer[], wake: null as (() => void) | null, call: null as unknown as ProviderCall }
          entry.call = {
            payload: request.payload as BridgeModelRequestPayload,
            cancelled: false,
            push(chunks, done = false) {
              entry.answers.push({ chunks, done })
              entry.wake?.()
            },
          }
          waiting.set(streamId, entry)
          provider.calls.push(entry.call)
          return { ok: true, result: { streamId } }
        }
        const entry = waiting.get((request.payload as { streamId: string }).streamId)!
        if (action === 'streamCancel') {
          entry.call.cancelled = true
          return { ok: true, result: { ok: true } }
        }
        if (entry.answers.length === 0) await new Promise<void>(resolve => { entry.wake = resolve })
        return { ok: true, result: entry.answers.shift()! }
      },
    } as unknown as BrowserBridgeTransport,
  }
  return provider
}

export const textDelta = (text: string): object => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })
export const usageDelta = (input: number, output: number, cacheRead = 0): object => ({
  type: 'message_delta',
  delta: { stop_reason: 'end_turn' },
  usage: { input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead },
})
