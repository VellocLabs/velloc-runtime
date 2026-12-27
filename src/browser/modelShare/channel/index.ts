/** Contract: the public surface of the model sharing channel (F-47). */
export { openConsumerChannel } from './consumerChannel'
export type { ConsumerChannel, ConsumerChannelInit, ConsumerIdentity } from './consumerChannel'
export { acceptSharerChannel } from './sharerChannel'
export type { PeerSecret, ProvenPeer, SharerChannel, SharerChannelInit } from './sharerChannel'
export {
  CLOSE_HANDSHAKE_FAILED,
  CLOSE_INFLATE_LIMIT,
  CLOSE_RECORD_UNREADABLE,
  CLOSE_VERSION_UNSUPPORTED,
  ChannelFailure,
} from './secureSocket'
export type { ChannelOptions } from './secureSocket'
export { MODE_CREDENTIAL, MODE_REDEEM } from './handshake'
export type { ChannelMode } from './handshake'
