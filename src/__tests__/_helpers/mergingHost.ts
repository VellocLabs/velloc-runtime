import type { BrowserBridgeTransport } from '../../browser/bridge/browserBridgeProtocol'
import type { NexusProviderConfig } from '../../settings/settingsTypes'

/** One request as it left the host. */
export type SentRequest = { entry: string; url: string; key?: string; headers: Record<string, string> }
type Answer = { status: number; body?: string }

export const sealed = (text: string) => `NEXUSENC1:${Buffer.from(text).toString('base64')}`
export const opened = (value: string | undefined) =>
  value?.startsWith('NEXUSENC1:') ? Buffer.from(value.slice(10), 'base64').toString() : value

/**
 * The host as far as provider connections go: a publish is merged entry by entry
 * (a string left out is kept, `''` clears it; a named secret likewise; user agent and
 * declared hosts left out are dropped), a removed provider stays, and a raw
 * request gets its credential and its allowed hosts from the entry it names.
 */
export function mergingHost(answer: (request: SentRequest) => Answer | Promise<Answer>) {
  const entries: Record<string, NexusProviderConfig> = {}
  const sent: SentRequest[] = []
  const publishes: Array<Record<string, NexusProviderConfig>> = []
  /** Runs before a publish is merged; throwing refuses it. */
  let onPublish: (count: number, configs: Record<string, NexusProviderConfig>) => void | Promise<void> = () => {}

  const publish = async (configs: Record<string, NexusProviderConfig>) => {
    publishes.push(structuredClone(configs))
    await onPublish(publishes.length, configs)
    for (const [id, incoming] of Object.entries(configs)) {
      const before = entries[id] ?? {}
      const next: NexusProviderConfig = { ...before, userAgent: incoming.userAgent, declaredHosts: incoming.declaredHosts }
      for (const field of ['apiKey', 'baseUrl'] as const) {
        const value = incoming[field]
        if (value === '') delete next[field]
        else if (value !== undefined) next[field] = value
      }
      const secrets = { ...before.secrets }
      for (const [name, value] of Object.entries(incoming.secrets ?? {})) {
        if (value === '') delete secrets[name]
        else secrets[name] = value
      }
      next.secrets = secrets
      entries[id] = next
    }
  }

  const siteOf = (host: string) => host.split('.').slice(-2).join('.')
  const bodies = new Map<string, string>()
  const refuse = (code: string, message: string) => ({ ok: false as const, error: { code, message } })
  const open = async (payload: { providerId: string; url: string; headers?: Record<string, string>; streamId: string }) => {
    const entry = entries[payload.providerId]
    if (!entry) return refuse('PROVIDER_UNKNOWN', `Unknown provider: ${payload.providerId}`)
    const url = new URL(payload.url)
    const allowed = entry.baseUrl && siteOf(new URL(entry.baseUrl).hostname) === siteOf(url.hostname)
    if (!allowed && !entry.declaredHosts?.includes(url.hostname)) {
      return refuse('TARGET_NOT_ALLOWED', `${url.hostname} is not a host of ${payload.providerId}`)
    }
    const headers: Record<string, string> = {}
    for (const [name, value] of Object.entries(payload.headers ?? {})) {
      const wanted = /\{\{secret:([^}]+)\}\}/.exec(value)?.[1]
      const secret = wanted && opened(wanted === 'api_key' ? entry.apiKey : entry.secrets?.[wanted])
      if (wanted && !secret) return refuse('SECRET_UNAVAILABLE', `${payload.providerId} has no ${wanted}`)
      headers[name.toLowerCase()] = secret ? value.replace(/\{\{secret:[^}]+\}\}/, secret) : value
    }
    if ('host' in headers) return refuse('INVALID_ARGS', 'the Host header is not a caller\'s to set')
    const request: SentRequest = {
      entry: payload.providerId,
      url: payload.url,
      headers,
      ...(entry.apiKey ? { key: opened(entry.apiKey)! } : {}),
    }
    sent.push(request)
    const { status, body = '{}' } = await answer(request)
    bodies.set(payload.streamId, body)
    return { ok: true as const, result: { streamId: payload.streamId, status, statusText: '', finalUrl: payload.url, headers: {} } }
  }

  const transport = {
    request: async ({ route, payload }: { route: { action: string }; payload: never }) => {
      switch (route.action) {
        case 'publishProviderConfigs':
          await publish((payload as { configs: Record<string, NexusProviderConfig> }).configs)
          return { ok: true, result: {} }
        case 'encryptSecret':
          return { ok: true, result: { value: sealed((payload as { plaintext: string }).plaintext) } }
        case 'rawStreamOpen':
          return open(payload)
        case 'rawStreamRead': {
          const { streamId } = payload as { streamId: string }
          const body = bodies.get(streamId) ?? ''
          bodies.delete(streamId)
          return { ok: true, result: { done: true, chunk: new TextEncoder().encode(body) } }
        }
        default:
          return { ok: true, result: {} }
      }
    },
    subscribeEvents: () => () => {},
  } as unknown as BrowserBridgeTransport

  return {
    entries, sent, publishes, publish, transport,
    beforePublish: (hook: typeof onPublish) => { onPublish = hook },
  }
}
