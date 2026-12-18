import type { ProviderDefinition } from '../../providerDefinition'
import { MINIMAX_PROVIDER_MODEL_CONFIG } from './config'
import { parseMinimaxVersion } from './versions'

export const MINIMAX_PROVIDER: ProviderDefinition = {
  config: MINIMAX_PROVIDER_MODEL_CONFIG,
  versions: parseMinimaxVersion,
}
