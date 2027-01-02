/**
 * Security: model speeds on the runtime protocol. The `models/speed` topic is `observe` (figures
 * only); `modelSpeed.refresh` is `observe` too: it reads the local usage log, at most every few minutes.
 */
import type { TopicId } from '../runtimeProtocol'
import { wireError } from '../runtimeProtocol'
import type { BrowserBridgeTransport } from '../bridge/browserBridgeProtocol'
import { MODEL_SPEED_CAPABILITY, MODEL_SPEED_TOPIC } from '../../models/usage/modelSpeed'
import { modelSpeedState, onModelSpeeds, refreshModelSpeeds } from '../../models/usage/modelSpeedService'
import { scopeAllows, type CapabilityRegistry } from './CapabilityRegistry'
import type { TopicBroker } from './TopicBroker'
import type { SnapshotPage, TopicProvider } from './types'

export function registerModelSpeedCapability(
  registry: CapabilityRegistry,
  broker: TopicBroker,
  transport: () => BrowserBridgeTransport | null,
): void {
  onModelSpeeds(state => broker.publish(MODEL_SPEED_TOPIC as TopicId, state, { type: 'state' }))
  broker.registerProvider(modelSpeedTopicProvider())
  registry.registerCapability({
    cap: MODEL_SPEED_CAPABILITY,
    actions: {
      refresh: { scope: 'observe' },
    },
    handle: async request => {
      if (request.route.act !== 'refresh') {
        throw wireError('unknown_route', `modelSpeed has no action '${request.route.act}'`)
      }
      if (!transport()) throw wireError('host_unavailable', 'modelSpeed.refresh: no host transport')
      await refreshModelSpeeds(() => transport()!)
      return null
    },
  })
}

function modelSpeedTopicProvider(): TopicProvider {
  return {
    matches: (id: TopicId) => id === MODEL_SPEED_TOPIC,
    authorize: (_id, conn) => scopeAllows(conn.scope.mode, 'observe'),
    async *snapshot(): AsyncIterable<SnapshotPage> {
      yield { payload: modelSpeedState(), type: 'state' }
    },
  }
}
