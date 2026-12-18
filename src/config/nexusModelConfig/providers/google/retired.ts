import type { RetiredModel } from '../../providerDefinition'

/** Shut-down and deprecated google models and the model a stored pick of
 *  each moves to: the one the API itself answers the old id with. */
export const GOOGLE_RETIRED_MODELS: readonly RetiredModel[] = [
  {
    ids: /^gemini-3-pro-preview(?:-[\w-]+)?$/,
    entries: ['gemini-*-pro@3-preview'],
    successor: { id: 'gemini-4-carbon', family: 'gemini-*-carbon', version: '4' },
  },
  {
    ids: /^gemini-3(?:\.1)?-flash-lite-preview(?:-[\w-]+)?$/,
    entries: ['gemini-*-flash-lite@3.1-preview', 'gemini-*-flash-lite@3-preview'],
    successor: { id: 'gemini-3.1-flash-lite', family: 'gemini-*-flash-lite', version: '3.1' },
  },
  {
    ids: /^gemini-4-argon$/,
    entries: ['gemini-*-argon@4', 'gemini-*-argon@latest'],
    successor: { id: 'gemini-4-carbon', family: 'gemini-*-carbon', version: '4' },
  },
  {
    ids: /^gemini-2\.5-pro(?:-preview(?:-[\w-]+)?)?$/,
    entries: ['gemini-*-pro@2.5', 'gemini-*-pro@latest'],
    successor: { id: 'gemini-3.8-flash', family: 'gemini-*-flash', version: '3.8' },
  },
  {
    ids: /^gemini-3\.7-flash$/,
    entries: ['gemini-*-flash@3.7'],
    successor: { id: 'gemini-3.8-flash', family: 'gemini-*-flash', version: '3.8' },
  },
  {
    ids: /^gemini-3\.5-flash$/,
    entries: ['gemini-*-flash@3.5'],
    successor: { id: 'gemini-3.6-flash', family: 'gemini-*-flash', version: '3.6' },
  },
  {
    ids: /^gemini-2\.5-flash(?:-preview(?:-[\w-]+)?)?$/,
    entries: ['gemini-*-flash@2.5'],
    successor: { id: 'gemini-3.5-flash-lite', family: 'gemini-*-flash-lite', version: '3.5' },
  },
]
