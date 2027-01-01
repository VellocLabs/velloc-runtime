import type { RetiredModel } from '../../providerDefinition'

/** Kimi Code models that left the plan and the model a stored pick of each
 *  moves to (the vendor's named replacement). */
export const KIMI_RETIRED_MODELS: readonly RetiredModel[] = [
  {
    ids: /^k3(?:-256k)?$/,
    entries: ['k*@3', 'k*@latest', 'k*-256k@3', 'k*-256k@latest'],
    successor: { id: 'k3.1-pro', family: 'k*-pro', version: '3.1' },
  },
  {
    ids: /^kimi-for-coding(?:-highspeed)?$/,
    entries: ['kimi-for-coding@latest', 'kimi-for-coding-highspeed@latest'],
    successor: { id: 'k3.2-flash', family: 'k*-flash', version: '3.2' },
  },
]
