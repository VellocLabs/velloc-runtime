import { afterEach, describe, expect, it } from 'vitest'
import {
  providerStateOf,
  recordProviderVerdict,
  resetProviderHealthLedger,
} from '../models/drivers/providerHealthLedger'
import {
  classifyProviderConnectivityIssue,
  ProviderApiError,
  shouldRetryProviderConnectivityIssue,
} from '../utils/providerConnectivity'

// A model request whose host bridge port went away while it was pending (P-3).
const DROPPED = [
  'provider_error: transport_disposed: DirectPortBridgeTransport was replaced by a newer host port while request was pending',
  'provider_error: transport_disposed: DirectPortBridgeTransport was disposed while request was pending',
  'transport_disposed: DirectPortBridgeTransport is retired',
]

describe('a model request the host bridge dropped', () => {
  afterEach(() => resetProviderHealthLedger())

  it.each(DROPPED)('%s is a retryable network failure of that request', message => {
    const issue = classifyProviderConnectivityIssue(new ProviderApiError(message))
    expect(issue).toMatchObject({ kind: 'network', scope: 'request', retryable: true })
    expect(shouldRetryProviderConnectivityIssue(issue)).toBe(true)
  })

  it('leaves the model it was sent to usable', () => {
    const now = Date.UTC(2026, 11, 1, 12)
    const issue = classifyProviderConnectivityIssue(new ProviderApiError(DROPPED[0]!))!
    recordProviderVerdict('acme', 'acme-1', issue, now)
    expect(providerStateOf('acme', now).models['acme-1']).toBeUndefined()
  })

  it('a provider refusal that only mentions a transport stays unclassified', () => {
    expect(classifyProviderConnectivityIssue(new ProviderApiError('provider_error: unknown transport mode'))).toBeNull()
  })

  it('a provider answer that echoes the code keeps its own verdict', () => {
    const refused = classifyProviderConnectivityIssue(
      new ProviderApiError('invalid request: messages[3] mentions transport_disposed: in its text', { httpStatus: 400 }),
    )
    expect(refused).toMatchObject({ kind: 'configuration', retryable: false })
    const failed = classifyProviderConnectivityIssue(
      new ProviderApiError('transport_disposed: echoed by an upstream proxy', { httpStatus: 502 }),
    )
    expect(failed).toMatchObject({ kind: 'service', scope: 'provider' })
  })
})
